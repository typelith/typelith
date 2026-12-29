//! The iOS `UITextInput` bridge: each session has a transparent UIKit session view (`LapisIOSEditView`), and every `UITextInput` method of it
//! reaches here through the Rust interface (`IosTextInputHandler` in `lapis-host`). On Main (the UIKit main thread) it reads and writes **only**
//! that session's [`EditCore`] and geometry snapshot, answers at once, and never calls TS.
//!
//! Differences from macOS ([`crate::surface`]):
//! - **Sessions are addressed by view**: besides the active session that owns the keyboard there are resident sessions of an autofill group
//!   and read-only sessions for static text. Every UIKit call carries the view's session id; an unknown id (view closed) is answered as "no session".
//! - **T1 and Main are two threads**: T1 → Main messages (rewrites, set selection, commands) are not applied on T1. They go into
//!   [`IosState::inbox`], and Main's [`pump`] delivers them on the main thread wrapped in `inputDelegate`'s `textWillChange / DidChange` and
//!   `selectionWillChange / DidChange` (Flutter #99652). Edits the system starts (keyboard, autocorrect, gestures) do **not** call will/did (UIKit convention).
//! - **View lifetime** is an effect ([`IosEffect`]): open the view, become first responder, close it. Main runs them in the pump so that the new
//!   view becomes first responder before the old one is removed (Flutter #180842, CMP-10404).
//! - **Coordinates**: the session view's frame is the field's full unclipped text layout, so view coordinates = field-local geometry coordinates and
//!   geometry queries need no transform. Placement follows the text slot T0 publishes each frame ([`Slot`]); Main moves the view inside the
//!   `CATransaction` that presents the same frame ([`layout_for_slot`]).
//!
//! This layer is pure logic (`#![forbid(unsafe_code)]`, testable headless): clamping and grapheme alignment of positions and ranges, foreign
//! `UITextPosition`s (Japanese keyboards pass positions of other classes, Flutter F-ios:2127), the single-line Enter action, the residency policy of
//! autofill groups, keyboard notification filtering and animation curves.

use crate::core::ClauseStyle;
use crate::clipboard::Clipboard;
use crate::core::{Direction, EditCore, FieldConfig, Granularity};
use crate::geometry::{Rect, SelRect, TextGeometry};
use crate::keymap::{self, Command, Outcome};
use crate::surface::{MainEditState, MENU_COPY, MENU_CUT, MENU_PASTE, MENU_REDO, MENU_SELECT_ALL, MENU_UNDO};
use crate::op::Origin;
use crate::platform::{msg_sid, Msg};
use crate::seg;
use crate::selection::Affinity;
use std::collections::{BTreeMap, VecDeque};
use std::ops::Range;
use parking_lot::Mutex;

/// The "invalid position" code on the Rust interface: passed when the UIKit side's `downcast_ref::<LapisTextPosition>` fails (a foreign `UITextPosition`) or it is `nil`.
pub const POS_INVALID: i64 = -1;

/// The four `inputDelegate` notifications.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notify {
    TextWill,
    TextDid,
    SelectionWill,
    SelectionDid,
}

impl Notify {
    pub fn code(self) -> u32 {
        match self {
            Notify::TextWill => 1,
            Notify::TextDid => 2,
            Notify::SelectionWill => 3,
            Notify::SelectionDid => 4,
        }
    }
}

/// Kind of a session view.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum ViewKind {
    /// The input that owns the keyboard (`UITextInteraction(.editable)`)
    #[default]
    Editable,
    /// A field of an autofill group without focus: stays in the hierarchy, not interactive, never first responder; text the system fills in is recorded as `origin = Autofill`
    Resident,
    /// Read-only session for static text: `UITextInteraction(.nonEditable)`, no keyboard (empty `inputView`), only selection and copy
    Static,
}

impl ViewKind {
    pub fn code(self) -> u32 {
        match self {
            ViewKind::Editable => 1,
            ViewKind::Resident => 2,
            ViewKind::Static => 3,
        }
    }
}

/// View lifetime and miscellaneous UIKit calls (Main runs them in the pump, outside the lock).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum IosEffect {
    /// Create a session view (placed in the scroll-following container)
    Open { sid: u64, kind: ViewKind },
    /// Make the view first responder (keyboard appears)
    Focus { sid: u64 },
    /// Remove the view; `after_keyboard`: wait for the keyboard to hide first (autofill group, flutter#182661 timing; removed at once if there is a new first responder)
    Close { sid: u64, after_keyboard: bool },
    /// Keyboard traits changed: `reloadInputViews`
    Traits { sid: u64 },
    /// The composition changed: UIKit hides the caret, so asynchronously remove and re-add `UITextInteraction` and reactivate selection display (CMP `didUpdateMarkedRange`)
    MarkedChanged { sid: u64 },
    /// Enter on a single-line field ("\n" in `shouldChangeText`, hardware keyboard Enter): handed to TS as an Enter keydown (`enterKeyHint` action, form submit)
    Return { sid: u64 },
}

impl IosEffect {
    fn order(&self) -> u8 {
        match self {
            IosEffect::Open { .. } => 0,
            IosEffect::Focus { .. } => 1,
            IosEffect::Traits { .. } | IosEffect::MarkedChanged { .. } | IosEffect::Return { .. } => 2,
            IosEffect::Close { .. } => 3,
        }
    }
}

// ───────── Keyboard traits ─────────

/// `UIKeyboardType` values (UIKit raw values).
pub mod keyboard_type {
    pub const DEFAULT: u32 = 0;
    pub const URL: u32 = 3;
    pub const NUMBER_PAD: u32 = 4;
    pub const PHONE_PAD: u32 = 5;
    pub const EMAIL: u32 = 7;
    pub const DECIMAL_PAD: u32 = 8;
    pub const WEB_SEARCH: u32 = 10;
    pub const ASCII_CAPABLE_NUMBER_PAD: u32 = 11;
}

/// `UIReturnKeyType` values.
pub mod return_key {
    pub const DEFAULT: u32 = 0;
    pub const GO: u32 = 1;
    pub const NEXT: u32 = 4;
    pub const SEARCH: u32 = 6;
    pub const SEND: u32 = 7;
    pub const DONE: u32 = 9;
}

/// `UITextContentType` numbers (mapped to constants on the UIKit side; 0 = unset).
pub mod content_type {
    pub const NONE: u32 = 0;
    pub const USERNAME: u32 = 1;
    pub const PASSWORD: u32 = 2;
    pub const NEW_PASSWORD: u32 = 3;
    pub const ONE_TIME_CODE: u32 = 4;
    pub const EMAIL: u32 = 5;
    pub const TELEPHONE: u32 = 6;
    pub const NAME: u32 = 7;
    pub const URL: u32 = 8;
    pub const POSTAL_CODE: u32 = 9;
    pub const STREET_ADDRESS: u32 = 10;
    pub const CREDIT_CARD: u32 = 11;
    pub const GIVEN_NAME: u32 = 12;
    pub const FAMILY_NAME: u32 = 13;
    pub const ADDRESS_CITY: u32 = 14;
    pub const COUNTRY: u32 = 15;
    pub const ORGANIZATION: u32 = 16;
    pub const NICKNAME: u32 = 17;
}

/// Keyboard traits of one field on iOS (derived from the TS `type` / `inputMode` / `enterKeyHint` / `autoComplete` / `autoCapitalize` /
/// `autoCorrect` / `spellCheck` / `passwordRules`, [`Traits::from_attrs`]). Numbers are UIKit enum raw values.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Traits {
    pub keyboard_type: u32,
    pub return_key: u32,
    /// `UITextAutocapitalizationType`: 0 none, 1 words, 2 sentences, 3 allCharacters
    pub autocapitalization: u32,
    /// `UITextAutocorrectionType` / `UITextSpellCheckingType` / smart quotes / dashes / insert-delete: 0 default, 1 no, 2 yes
    pub autocorrection: u32,
    pub spell_checking: u32,
    pub smart_quotes: u32,
    pub smart_dashes: u32,
    pub smart_insert_delete: u32,
    pub secure: bool,
    pub multiline: bool,
    pub content_type: u32,
    /// The `UITextInputPasswordRules` descriptor (`passwordrules` syntax)
    pub password_rules: String,
    /// Autofill group (empty = none)
    pub group: String,
}

/// Flag bits used by the traits encoding.
pub const TRAIT_SECURE: u32 = 1;
pub const TRAIT_MULTILINE: u32 = 2;

impl Traits {
    /// Derives traits from TS attributes (`attrs` are (name, value) pairs; names as on `<Input>`). Rules:
    /// - `type`: password → secure entry (no autocorrect, spell check or smart punctuation; avoids the iOS 17 password field flicker flutter#165637);
    ///   email / tel / url / number / search pick the matching keyboard; `inputMode` overrides `type` for the keyboard (like HTML).
    /// - `enterKeyHint` → `returnKeyType`; unset means default for multiline and done for single line.
    /// - `autoComplete` (HTML autocomplete token) → `textContentType`; `current-password` implies secure entry, `new-password` carries
    ///   `passwordRules`; `one-time-code` gives the verification code type (taken from SMS by the system and filled in once via `setText:`, Flutter #176872).
    /// - `autoCapitalize` / `autoCorrect` / `spellCheck` as in HTML; email, url, username, password and codes default to no capitalization or correction.
    pub fn from_attrs(attrs: &[(&str, &str)], multiline: bool) -> Traits {
        let get = |k: &str| attrs.iter().rev().find(|(n, _)| *n == k).map(|(_, v)| *v);
        let ty = get("type").unwrap_or("text").to_ascii_lowercase();
        let ac = get("autoComplete").unwrap_or("").to_ascii_lowercase();
        // autocomplete may have a section-* / shipping / billing prefix; take the last token
        let token = ac.split_whitespace().last().unwrap_or("").to_string();
        let content = match token.as_str() {
            "username" => content_type::USERNAME,
            "current-password" => content_type::PASSWORD,
            "new-password" => content_type::NEW_PASSWORD,
            "one-time-code" => content_type::ONE_TIME_CODE,
            "email" => content_type::EMAIL,
            "tel" | "tel-national" => content_type::TELEPHONE,
            "name" => content_type::NAME,
            "given-name" => content_type::GIVEN_NAME,
            "family-name" => content_type::FAMILY_NAME,
            "nickname" => content_type::NICKNAME,
            "url" => content_type::URL,
            "postal-code" => content_type::POSTAL_CODE,
            "street-address" | "address-line1" => content_type::STREET_ADDRESS,
            "address-level2" => content_type::ADDRESS_CITY,
            "country-name" | "country" => content_type::COUNTRY,
            "organization" => content_type::ORGANIZATION,
            "cc-number" => content_type::CREDIT_CARD,
            _ if ty == "password" => content_type::PASSWORD,
            _ => content_type::NONE,
        };
        let secure = ty == "password" || matches!(content, content_type::PASSWORD | content_type::NEW_PASSWORD);
        let mode = get("inputMode").map(|m| m.to_ascii_lowercase());
        let keyboard = match mode.as_deref().unwrap_or(match ty.as_str() {
            "email" => "email",
            "tel" => "tel",
            "url" => "url",
            "number" => "decimal",
            "search" => "search",
            _ => "text",
        }) {
            "email" => keyboard_type::EMAIL,
            "tel" => keyboard_type::PHONE_PAD,
            "url" => keyboard_type::URL,
            "numeric" => keyboard_type::ASCII_CAPABLE_NUMBER_PAD,
            "decimal" => keyboard_type::DECIMAL_PAD,
            "search" => keyboard_type::WEB_SEARCH,
            _ if content == content_type::ONE_TIME_CODE => keyboard_type::ASCII_CAPABLE_NUMBER_PAD,
            _ => keyboard_type::DEFAULT,
        };
        let return_key = match get("enterKeyHint").map(|h| h.to_ascii_lowercase()).as_deref() {
            Some("go") => return_key::GO,
            Some("next") => return_key::NEXT,
            Some("search") => return_key::SEARCH,
            Some("send") => return_key::SEND,
            Some("done") => return_key::DONE,
            Some("enter") => return_key::DEFAULT,
            _ if multiline => return_key::DEFAULT,
            _ if ty == "search" => return_key::SEARCH,
            _ => return_key::DONE,
        };
        // Machine-read text (address, account, code, password): no capitalization or correction by default (as Safari does for type=email / url)
        let machine = secure
            || matches!(keyboard, keyboard_type::EMAIL | keyboard_type::URL | keyboard_type::ASCII_CAPABLE_NUMBER_PAD | keyboard_type::NUMBER_PAD | keyboard_type::DECIMAL_PAD | keyboard_type::PHONE_PAD)
            || matches!(content, content_type::USERNAME | content_type::ONE_TIME_CODE | content_type::EMAIL | content_type::URL);
        let autocapitalization = match get("autoCapitalize").map(|v| v.to_ascii_lowercase()).as_deref() {
            Some("off") | Some("none") => 0,
            Some("words") => 1,
            Some("characters") => 3,
            Some("on") | Some("sentences") => 2,
            _ if machine => 0,
            _ => 2,
        };
        let yes_no = |v: Option<&str>, machine_default: u32| match v.map(|s| s.to_ascii_lowercase()).as_deref() {
            Some("true") | Some("on") | Some("") => 2,
            Some("false") | Some("off") => 1,
            _ if machine => machine_default,
            _ => 0,
        };
        let autocorrection = if secure { 1 } else { yes_no(get("autoCorrect"), 1) };
        let spell_checking = if secure { 1 } else { yes_no(get("spellCheck"), 1) };
        let smart = if machine { 1 } else { 0 };
        Traits {
            keyboard_type: keyboard,
            return_key,
            autocapitalization,
            autocorrection,
            spell_checking,
            smart_quotes: smart,
            smart_dashes: smart,
            smart_insert_delete: smart,
            secure,
            multiline,
            content_type: content,
            password_rules: if content == content_type::NEW_PASSWORD { get("passwordRules").unwrap_or("").to_string() } else { String::new() },
            group: get("autofillGroup").unwrap_or("").to_string(),
        }
    }
    /// Encoding: `\u{1f}` separates name and value, `\u{1e}` separates attributes (same as the filter rule encoding; `editTraits` T1 → Main).
    pub fn parse_attrs(spec: &str) -> Vec<(String, String)> {
        spec.split('\u{1e}')
            .filter(|s| !s.is_empty())
            .map(|kv| match kv.split_once('\u{1f}') {
                Some((k, v)) => (k.to_string(), v.to_string()),
                None => (kv.to_string(), String::new()),
            })
            .collect()
    }
    pub fn flags(&self) -> u32 {
        let mut f = 0;
        if self.secure {
            f |= TRAIT_SECURE;
        }
        if self.multiline {
            f |= TRAIT_MULTILINE;
        }
        f
    }
}

// ───────── T0 text slot and view placement ─────────

/// The slot T0 publishes each frame: transform to window, visible clip and caret (window coordinates, points) for the field with a session (the group with the EditLayer Session bit).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Slot {
    pub seq: u64,
    /// Group number (the group owning the geometry's coordinate space; T1's `edit_decorate` records which session it belongs to)
    pub group: u32,
    pub visible: bool,
    /// Field-local → window: x' = a·x + tx, y' = d·y + ty (translation and scale only)
    pub a: f32,
    pub d: f32,
    pub tx: f32,
    pub ty: f32,
    pub clip: Rect,
    pub caret: Rect,
}

/// How the session view is placed: a container (non-scrollable `UIScrollView`, frame = visible clip of the field in the window), the view frame
/// inside it (= the geometry's content box, unclipped), and the container's `contentOffset` (follows Lapis's presented scroll). While scaled (animating) the view carries a transform (`scale`).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct ViewLayout {
    pub container: Rect,
    pub view: Rect,
    pub offset: (f32, f32),
    pub scale: (f32, f32),
    pub hidden: bool,
}

/// Computes the placement from the slot and the geometry content box: view coordinates = field-local (view bounds origin = content box origin), so queries need no transform.
pub fn layout_for_slot(slot: &Slot, content: Rect) -> ViewLayout {
    if !slot.visible || slot.clip.w <= 0.0 || slot.clip.h <= 0.0 {
        return ViewLayout { hidden: true, scale: (1.0, 1.0), ..Default::default() };
    }
    let (a, d) = (if slot.a > 0.0 { slot.a } else { 1.0 }, if slot.d > 0.0 { slot.d } else { 1.0 });
    // Position of the content box in the window
    let wx = slot.tx + a * content.x;
    let wy = slot.ty + d * content.y;
    // The view sits at (0, 0) of the container's content and contentOffset moves it into place: offset = clip origin − content box origin
    ViewLayout {
        container: slot.clip,
        view: Rect::new(0.0, 0.0, content.w * a, content.h * d),
        offset: (slot.clip.x - wx, slot.clip.y - wy),
        scale: (a, d),
        hidden: false,
    }
}

/// The field's full unclipped text layout (the view frame): union of the content box and all lines (a single-line field's text may be wider than the field).
pub fn text_extent(g: &TextGeometry) -> Rect {
    let c = g.content;
    let (mut x1, mut y1) = (c.x + c.w, c.y + c.h);
    for p in g.paragraphs.iter() {
        for l in p.lines.iter() {
            x1 = x1.max(c.x + l.x + l.width);
            y1 = y1.max(c.y + p.top + l.top + l.height);
        }
    }
    Rect::new(c.x, c.y, (x1 - c.x).max(0.0), (y1 - c.y).max(0.0))
}

// ───────── Autofill groups ─────────

/// Residency policy of a group: when any field of the group gets focus, every field in it has a session and view. Moving focus within the group destroys
/// nothing; when focus leaves it (an outside field focuses, or after blur T1 does not focus a member in the same turn) the whole group is removed (after the keyboard hides).
#[derive(Clone, Debug, Default)]
pub struct Groups {
    /// Group name → members (field nodes, in mount order)
    members: BTreeMap<String, Vec<i64>>,
    /// Field → group name
    of: BTreeMap<i64, String>,
}

/// What to do when a field is focused.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GroupPlan {
    /// Fields that need a resident session (other group members without a session)
    pub resident: Vec<i64>,
}

impl Groups {
    /// The group of a field (on mount and trait change); empty name = none.
    pub fn set(&mut self, node: i64, group: &str) {
        self.remove(node);
        if group.is_empty() {
            return;
        }
        self.members.entry(group.to_string()).or_default().push(node);
        self.of.insert(node, group.to_string());
    }
    /// Field unmount.
    pub fn remove(&mut self, node: i64) {
        if let Some(g) = self.of.remove(&node) {
            if let Some(m) = self.members.get_mut(&g) {
                m.retain(|&n| n != node);
                if m.is_empty() {
                    self.members.remove(&g);
                }
            }
        }
    }
    pub fn group_of(&self, node: i64) -> Option<&str> {
        self.of.get(&node).map(String::as_str)
    }
    pub fn members(&self, group: &str) -> &[i64] {
        self.members.get(group).map_or(&[], Vec::as_slice)
    }
    /// Focusing `node`: open resident sessions for other members for which `has_session` is false.
    pub fn plan_focus(&self, node: i64, has_session: impl Fn(i64) -> bool) -> GroupPlan {
        let Some(g) = self.of.get(&node) else {
            return GroupPlan::default();
        };
        GroupPlan { resident: self.members(g).iter().copied().filter(|&n| n != node && !has_session(n)).collect() }
    }
}

// ───────── Main's iOS state ─────────

/// One session view.
#[derive(Clone, Debug, Default)]
pub struct IosView {
    pub kind: ViewKind,
}

/// Immutable layout staged by T1. Only the active edge is visible to UIKit,
/// and only after Main has accepted the presented generation.
#[derive(Debug, Clone)]
pub struct EditPresentation {
    pub sid: u64,
    pub group: u32,
    pub geometry: std::sync::Arc<TextGeometry>,
}

impl EditPresentation {
    pub fn layout(&self, slot: &Slot) -> Option<(u64, ViewLayout)> {
        (self.group != 0 && slot.group == self.group)
            .then(|| (self.sid, layout_for_slot(slot, text_extent(&self.geometry))))
    }
}

/// iOS state on Main ([`MainEditState::ios`]).
#[derive(Debug, Default)]
pub struct IosState {
    /// T1 → Main messages waiting for Main's pump to deliver them on the main thread (wrapped in will/did)
    pub inbox: VecDeque<Msg>,
    /// Sessions whose focus the system took away (phone call, hide-keyboard button): T1 decides whether to blur
    pub resigned: VecDeque<u64>,
    /// Text the system filled into resident sessions (autofill): T1 takes it and syncs the field value (TS has no mirror of these sessions)
    pub changed: VecDeque<u64>,
    /// The slot T0 published last
    pub slot: Slot,
    pub prepared: Option<EditPresentation>,
    /// The pump is already scheduled on the main thread (T1 does not schedule it again)
    pub pump_scheduled: bool,
    notifying: bool,
    effects: Vec<IosEffect>,
}

impl IosState {
    /// Takes the pending view effects, ordered "open → become first responder → misc → close" (the new view becomes first responder before the old one is removed).
    pub fn take_effects(&mut self) -> Vec<IosEffect> {
        // A synchronous UIKit mutation in will/did can generate effects.
        // The outer transaction owns their delivery after SelectionDid.
        if self.notifying { return Vec::new(); }
        let mut e = std::mem::take(&mut self.effects);
        e.sort_by_key(IosEffect::order);
        e
    }
    pub fn push_effect(&mut self, e: IosEffect) {
        if !self.effects.contains(&e) {
            self.effects.push(e);
        }
    }
    /// Enqueue only. Messages and view effects share one want_pump, which the caller claims before dispatching.
    pub fn enqueue(&mut self, m: Msg) {
        self.inbox.push_back(m);
    }
    /// Main has work (messages or view effects) and no pump is scheduled.
    pub fn want_pump(&mut self) -> bool {
        if self.pump_scheduled || (self.inbox.is_empty() && self.effects.is_empty()) {
            return false;
        }
        self.pump_scheduled = true;
        true
    }
}

/// Position: UTF-16 offset + affinity (`LapisTextPosition`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Pos {
    pub offset: u32,
    pub affinity: Affinity,
}

/// `UITextLayoutDirection` / `UITextStorageDirection`: the glue converts the UIKit raw values (right 2, left 3, up 4, down 5) to this.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LayoutDir {
    Right,
    Left,
    Up,
    Down,
}

impl LayoutDir {
    fn logical(self, rtl: bool) -> Self {
        match (self, rtl) {
            (Self::Left, true) => Self::Right,
            (Self::Right, true) => Self::Left,
            _ => self,
        }
    }

    /// UIKit raw values: `UITextLayoutDirection` right 2, left 3, up 4, down 5; `UITextStorageDirection` forward 0, backward 1.
    pub fn from_uikit(v: i64) -> Option<LayoutDir> {
        Some(match v {
            2 | 0 => LayoutDir::Right,
            3 | 1 => LayoutDir::Left,
            4 => LayoutDir::Up,
            5 => LayoutDir::Down,
            _ => return None,
        })
    }
}

fn is_atom_offset(g: &TextGeometry, pos: u32) -> bool {
    let i = g.runs.partition_point(|r| r.para_off + r.len <= pos);
    g.runs
        .get(i)
        .is_some_and(|r| pos >= r.para_off && matches!(r.kind, crate::geometry::RunKind::Atomic { .. }))
}

/// Converts a Rust-interface position to a text offset: invalid (foreign position, nil) → None; out of range clamps to [0, len].
pub fn pos_in(p: i64, len: u32) -> Option<u32> {
    if p < 0 {
        return None;
    }
    Some((p.min(len as i64)) as u32)
}

/// Range: either end invalid → None; reversed ends are swapped (`textRange(from:to:)` allows it, CJK keyboards #58750).
pub fn range_in(s: i64, e: i64, len: u32) -> Option<Range<u32>> {
    let (a, b) = (pos_in(s, len)?, pos_in(e, len)?);
    Some(a.min(b)..a.max(b))
}

/// One rect of `selectionRects(for:)` (fields of the `UITextSelectionRect` subclass).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct IosSelRect {
    pub rect: Rect,
    pub contains_start: bool,
    pub contains_end: bool,
    /// `NSWritingDirection`: 0 natural / LTR (only LTR is supported)
    pub writing_direction: i32,
}

impl From<SelRect> for IosSelRect {
    fn from(r: SelRect) -> Self {
        IosSelRect { rect: r.rect, contains_start: r.is_start, contains_end: r.is_end, writing_direction: i32::from(r.dir == crate::geometry::Dir::Rtl) }
    }
}

/// Read snapshot of a session (one call for UIKit: `hasText`, `selectedTextRange`, `markedTextRange`, `endOfDocument`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct IosSnapshot {
    pub revision: u64,
    pub len: u32,
    pub sel_start: u32,
    pub sel_end: u32,
    pub marked: Option<(u32, u32)>,
    pub affinity: Affinity,
    pub kind: Option<ViewKind>,
    pub read_only: bool,
}

impl MainEditState {
    fn ios_core(&self, sid: u64) -> Option<&EditCore> {
        if sid == 0 || !self.ios_view(sid).is_some() {
            return None;
        }
        self.platform.core(sid)
    }
    fn ios_kind(&self, sid: u64) -> Option<ViewKind> {
        self.ios_view(sid).map(|v| v.kind)
    }
    /// A system-initiated edit: do one thing on the session's core and batch it (no will/did). Edits on a resident view record `origin = Autofill`.
    /// When the composition appears, disappears or changes, the glue reactivates the caret display.
    fn ios_edit<T>(&mut self, sid: u64, f: impl FnOnce(&mut EditCore, Origin) -> T) -> Option<T> {
        let kind = self.ios_kind(sid)?;
        // A read-only session accepts only selection. A rich text view that lost the keyboard may still get UIKit calls: the document belongs to the editor, and changing it across leaves here would panic.
        if kind == ViewKind::Static || (self.is_surface(sid) && sid != self.surface.active) {
            return None;
        }
        let origin = if kind == ViewKind::Resident { Origin::Autofill } else { Origin::Ime };
        let change = self.platform.with(sid, |c| c.observe(|core| f(core, origin)))?;
        if change.range_changed {
            self.ios.push_effect(IosEffect::MarkedChanged { sid });
        }
        if kind == ViewKind::Resident && change.revised && !self.ios.changed.contains(&sid) {
            self.ios.changed.push_back(sid);
        }
        Some(change.result)
    }

    /// A rich surface's UIKit edit is the same operation the other IMEs make on the active session (leaf
    /// boundaries, pairs, SSoT intents); only the marked-range effect is iOS's. Plain fields keep `ios_edit`.
    fn ios_rich(&mut self, sid: u64, op: impl FnOnce(&mut Self)) -> bool {
        if sid == 0 || sid != self.surface.active || !self.is_surface(sid) || self.ios_kind(sid) != Some(ViewKind::Editable) {
            return false;
        }
        let before = self.platform.core(sid).and_then(|c| c.marked_range());
        op(self);
        if self.platform.core(sid).and_then(|c| c.marked_range()) != before {
            self.ios.push_effect(IosEffect::MarkedChanged { sid });
        }
        true
    }

    // ───────── Session and view (T1 → Main) ─────────

    /// Opens a session view (the session is already open in `platform`). `Editable` becomes the active session: it becomes first responder first and
    /// the old active view is removed afterwards (ordered within one pump turn).
    pub fn ios_open(&mut self, sid: u64, kind: ViewKind, traits: Traits) {
        let Some(session) = self.platform.sessions.get_mut(sid) else { return };
        let existed = session.view.is_some();
        session.view = Some(IosView { kind });
        session.traits = traits;
        if !existed {
            self.ios.push_effect(IosEffect::Open { sid, kind });
        } else {
            self.ios.push_effect(IosEffect::Traits { sid });
        }
        if kind == ViewKind::Editable {
            self.surface.active = sid;
            self.ios.push_effect(IosEffect::Focus { sid });
        }
    }
    /// Closes a session view. Views of an autofill group (`after_keyboard`) are removed after the keyboard hides. The caller closes the session itself in `platform` (the EditCore moves back to T1).
    pub fn ios_close(&mut self, sid: u64, after_keyboard: bool) {
        if self.platform.sessions.get_mut(sid).and_then(|s| s.view.take()).is_none() {
            return;
        }
        if self.surface.active == sid {
            self.surface.active = 0;
        }
        if self.ios.prepared.as_ref().is_some_and(|p| p.sid == sid) {
            self.ios.prepared = None;
        }
        self.ios.inbox.retain(|m| msg_sid(m) != sid);
        self.ios.resigned.retain(|&s| s != sid);
        self.ios.changed.retain(|&s| s != sid);
        self.ios.push_effect(IosEffect::Close { sid, after_keyboard });
    }
    /// The active session loses focus but stays resident (focus moving within an autofill group): the view stays in the hierarchy, no longer first responder.
    pub fn ios_park(&mut self, sid: u64) {
        if let Some(v) = self.view_mut(sid) {
            v.kind = ViewKind::Resident;
            // The view re-reads its kind: no more touches, no editable interaction
            self.ios.push_effect(IosEffect::Traits { sid });
        }
        if self.surface.active == sid {
            self.surface.active = 0;
        }
    }
    /// Traits changed (an attribute change on T1).
    pub fn ios_set_traits(&mut self, sid: u64, traits: Traits) {
        if let Some(s) = self.platform.sessions.get_mut(sid).filter(|s| s.view.is_some()) {
            if s.traits != traits {
                s.traits = traits;
                self.ios.push_effect(IosEffect::Traits { sid });
            }
        }
    }
    pub fn ios_traits(&self, sid: u64) -> Option<&Traits> {
        self.platform.session(sid).filter(|s| s.view.is_some()).map(|s| &s.traits)
    }
    pub fn ios_view(&self, sid: u64) -> Option<&IosView> {
        self.platform.session(sid)?.view.as_ref()
    }
    fn view_mut(&mut self, sid: u64) -> Option<&mut IosView> {
        self.platform.sessions.get_mut(sid)?.view.as_mut()
    }

    // ───────── UIResponder ─────────

    /// `canBecomeFirstResponder` / `becomeFirstResponder`: only the active session. A closing view is blocked by `closing` in `ios_text_input.m` itself (CMP-9828: the edit menu kept becoming first responder and the keyboard would not hide).
    /// A read-only session may too (the edit menu needs a first responder); it has no keyboard.
    pub fn ios_can_become_first_responder(&self, sid: u64) -> bool {
        match self.ios_view(sid) {
            Some(v) if v.kind == ViewKind::Static => true,
            Some(v) if v.kind == ViewKind::Editable => self.surface.active == sid && self.platform.core(sid).is_some(),
            _ => false,
        }
    }
    /// `resignFirstResponder`: records when the system takes focus away (active session; `ios_text_input.m` does not report it when we close the view) so T1 can decide to blur.
    pub fn ios_resigned(&mut self, sid: u64) {
        if sid != 0 && self.surface.active == sid && self.ios_view(sid).is_some() && !self.ios.resigned.contains(&sid) {
            self.ios.resigned.push_back(sid);
        }
    }

    // ───────── UITextInput: reads ─────────

    pub fn ios_snapshot(&self, sid: u64) -> Option<IosSnapshot> {
        let c = self.ios_core(sid)?;
        let s = c.selection();
        Some(IosSnapshot {
            revision: c.text_revision(),
            len: c.len(),
            sel_start: s.start(),
            sel_end: s.end(),
            marked: c.marked_range().map(|m| (m.start, m.end)),
            affinity: s.affinity,
            kind: match self.ios_kind(sid) {
                Some(ViewKind::Editable) if c.config().read_only => Some(ViewKind::Static),
                kind => kind,
            },
            read_only: c.config().read_only || self.ios_kind(sid) == Some(ViewKind::Static),
        })
    }
    /// `text(in:)`: cut to the text range (invalid range → None).
    pub fn ios_text_in_range(&self, sid: u64, s: i64, e: i64) -> Option<Vec<u16>> {
        let c = self.ios_core(sid)?;
        let r = range_in(s, e, c.len())?;
        Some(c.substring(r))
    }

    // ───────── UIKeyInput and UITextInput: modifications (system initiated, no will/did) ─────────

    fn ios_return(&mut self, sid: u64) {
        if self.ios_core(sid).is_some_and(EditCore::has_marked_text) {
            self.ios_unmark_text(sid);
        } else {
            self.ios.push_effect(IosEffect::Return { sid });
        }
    }

    pub fn ios_navigation(&mut self, sid: u64, key: &str, mods: u32) -> bool {
        if self.surface.active != sid {
            return false;
        }
        let Some(cmd @ (Command::Move { .. } | Command::Cancel)) =
            keymap::command_for_key(key, mods, keymap::KeyFlavor::Apple) else {
            return false;
        };
        self.ios_edit(sid, |c, _| keymap::apply(c, &cmd, &mut crate::clipboard::MemoryClipboard::default())) == Some(Outcome::Handled)
    }

    /// `insertText(_:)`: with a composition, replaces the whole composition (Flutter #59541). "\n" on a single-line field (hardware Enter) is not inserted; TS gets it as Enter.
    pub fn ios_insert_text(&mut self, sid: u64, text: &[u16]) {
        if self.ios_rich(sid, |t| t.insert_text(text, crate::surface::NS_NOT_FOUND, 0)) {
            return;
        }
        if self.ios_should_change_text(sid, text) {
            self.ios_edit(sid, |c, o| c.insert(text, None, o));
        }
    }
    /// `deleteBackward()`: while composing, deletes only inside the composition (ends it when empty); otherwise by grapheme cluster, except that combining marks (Thai, Hindi) lose only the last code point, as the system does.
    pub fn ios_delete_backward(&mut self, sid: u64) {
        if self.ios_rich(sid, |t| { t.do_command("deleteBackward:", None); }) {
            return;
        }
        self.ios_edit(sid, |c, o| c.delete(Direction::Backward, Granularity::Character, if o == Origin::Autofill { o } else { Origin::Key }));
    }
    /// `replace(_:withText:)` (autocorrect, text replacement, Japanese reconversion): commits the composition first, then replaces (like `UITextField`: composition
    /// cleared, caret after the replacement). Does nothing for an invalid range (foreign position).
    pub fn ios_replace(&mut self, sid: u64, s: i64, e: i64, text: &[u16]) {
        let Some(c) = self.ios_core(sid) else {
            return;
        };
        let Some(r) = range_in(s, e, c.len()) else {
            return;
        };
        if self.ios_rich(sid, |t| t.insert_text(text, r.start.into(), r.len() as u64)) {
            return;
        }
        self.ios_edit(sid, |c, o| c.replace(r, text, o));
    }
    /// Setter of `selectedTextRange` (system interaction: tap, handle drag, space bar cursor).
    pub fn ios_set_selected_range(&mut self, sid: u64, s: i64, e: i64, affinity: Affinity) {
        let Some(c) = self.ios_core(sid) else {
            return;
        };
        let Some(r) = range_in(s, e, c.len()) else {
            return;
        };
        self.ios_selection(sid, |c| c.set_selection(r.start, r.end, affinity, Origin::Pointer));
    }

    // Selection and menu actions are also available on static views.
    fn ios_selection<T>(&mut self, sid: u64, action: impl FnOnce(&mut EditCore) -> T) -> Option<T> {
        let change = self.platform.with(sid, |c| c.observe(action))?;
        if change.range_changed {
            self.ios.push_effect(IosEffect::MarkedChanged { sid });
        }
        Some(change.result)
    }
    /// `setMarkedText(_:selectedRange:)` / `setAttributedMarkedText(_:selectedRange:)` (iOS 17 inline prediction): replaces the composition if any, else the
    /// current selection (like `UITextField`). `clauses` are the underline style segments (relative to the composition start, (start, end, style)); empty = one segment.
    pub fn ios_set_marked_text(&mut self, sid: u64, text: &[u16], sel_loc: u64, sel_len: u64, clauses: &[(u32, u32, ClauseStyle)]) {
        let none = (crate::surface::NS_NOT_FOUND, 0);
        if self.ios_rich(sid, |t| t.set_marked_text_clauses(text, (sel_loc, sel_len), none, clauses)) {
            return;
        }
        self.ios_edit(sid, |c, _| c.platform_preedit(text, (sel_loc, sel_len), None, clauses, u32::MAX));
    }
    /// `unmarkText()`: commits the composition as it is.
    pub fn ios_unmark_text(&mut self, sid: u64) {
        if self.ios_rich(sid, |t| t.unmark_text()) {
            return;
        }
        self.ios_edit(sid, |c, _| c.unmark());
    }
    /// `setText(_:)` (one-time code autofill, Flutter #176872): replaces the whole text; the same value is not inserted again.
    pub fn ios_set_text(&mut self, sid: u64, text: &[u16]) {
        // Autofill fills a field. It does not replace a document.
        if self.is_surface(sid) { return; }
        self.ios_edit(sid, |c, _| c.set_text(text, Origin::Autofill));
    }
    /// `shouldChangeText(in:replacementText:)`: "\n" on a single-line field returns false and TS gets it as Enter (the `enterKeyHint` action); otherwise true.
    /// Synchronous filter rules run inside `EditCore`; nothing is rejected here in advance.
    pub fn ios_should_change_text(&mut self, sid: u64, text: &[u16]) -> bool {
        let Some(c) = self.ios_core(sid) else {
            return false;
        };
        if self.ios_kind(sid) == Some(ViewKind::Static) || c.config().read_only {
            return false;
        }
        if !c.config().multiline && (text == [10] || text == [13]) {
            self.ios_return(sid);
            return false;
        }
        true
    }

    // ───────── Positions ─────────

    /// `position(from:offset:)`: offset in UTF-16 code units (same unit as `offsetFromPosition:toPosition:` and `UITextInputStringTokenizer`;
    /// a result inside a grapheme cluster aligns in the direction of movement; nil when out of range).
    pub fn ios_position_from(&self, sid: u64, pos: i64, offset: i64) -> Option<u32> {
        let c = self.ios_core(sid)?;
        let len = c.len();
        let p = pos_in(pos, len)? as i64;
        let target = p.checked_add(offset)?;
        if target < 0 || target > len as i64 {
            return None;
        }
        let bias = match offset.cmp(&0) {
            std::cmp::Ordering::Greater => seg::Bias::Forward,
            std::cmp::Ordering::Less => seg::Bias::Backward,
            std::cmp::Ordering::Equal => seg::Bias::Nearest,
        };
        Some(seg::align(&c.text(), target as u32, bias))
    }
    pub fn ios_rtl(&self, sid: u64, pos: i64) -> bool {
        self.ios_core(sid).is_some_and(|c| c.rtl_at(pos.max(0) as u32))
    }
    /// `position(from:in:offset:)`: left/right by grapheme cluster; up/down by geometry lines (no sticky column: the system asks from the position every time).
    /// Without geometry matching the text, up/down go to hard line start/end.
    pub fn ios_position_in_direction(&self, sid: u64, pos: i64, dir: LayoutDir, offset: i64) -> Option<u32> {
        let c = self.ios_core(sid)?;
        let len = c.len();
        let p = pos_in(pos, len)?;
        let distance = offset.checked_abs()?;
        let dir = match (offset < 0, dir) {
            (false, _) => dir,
            (true, LayoutDir::Right) => LayoutDir::Left,
            (true, LayoutDir::Left) => LayoutDir::Right,
            (true, LayoutDir::Up) => LayoutDir::Down,
            (true, LayoutDir::Down) => LayoutDir::Up,
        };
        match dir.logical(c.rtl_at(p)) {
            LayoutDir::Right => c.offset_graphemes(p, distance).or(Some(len)),
            LayoutDir::Left => c.offset_graphemes(p, -distance).or(Some(0)),
            LayoutDir::Up | LayoutDir::Down => {
                let n = distance.min(i32::MAX as i64) as i32;
                let lines = if dir == LayoutDir::Up { -n } else { n };
                match c.current_geometry() {
                    Some(g) => Some(g.vertical(p, c.selection().affinity, None, lines).0.min(len)),
                    _ => {
                        let t = c.text();
                        let (s, e) = seg::hard_line(&t, p);
                        Some(if lines < 0 { s } else { e })
                    }
                }
            }
        }
    }
    /// `position(within:farthestIn:)`: the position in the range farthest in a direction.
    pub fn ios_position_within(&self, sid: u64, s: i64, e: i64, dir: LayoutDir) -> Option<u32> {
        let c = self.ios_core(sid)?;
        let r = range_in(s, e, c.len())?;
        Some(match dir.logical(c.rtl_at(r.start)) {
            LayoutDir::Left | LayoutDir::Up => r.start,
            LayoutDir::Right | LayoutDir::Down => r.end,
        })
    }
    /// `characterRange(byExtending:in:)`: extends from a position to a grapheme cluster (left/right) or a line (up/down).
    pub fn ios_character_range_by_extending(&self, sid: u64, pos: i64, dir: LayoutDir) -> Option<Range<u32>> {
        let c = self.ios_core(sid)?;
        let p = pos_in(pos, c.len())?;
        let t = c.text();
        Some(match dir.logical(c.rtl_at(p)) {
            LayoutDir::Right => p..seg::next_grapheme(&t, p),
            LayoutDir::Left => seg::prev_grapheme(&t, p)..p,
            LayoutDir::Up => {
                let q = self.ios_position_in_direction(sid, p as i64, LayoutDir::Up, 1).unwrap_or(p);
                q.min(p)..p
            }
            LayoutDir::Down => {
                let q = self.ios_position_in_direction(sid, p as i64, LayoutDir::Down, 1).unwrap_or(p);
                p..q.max(p)
            }
        })
    }

    // ───────── Geometry (view coordinates = field-local) ─────────

    /// `firstRect(for:)`: the rect of range on its first line (estimated when geometry is a frame behind). None without geometry (UIKit side returns `.null`).
    pub fn ios_first_rect(&self, sid: u64, s: i64, e: i64) -> Option<Rect> {
        let c = self.ios_core(sid)?;
        let r = range_in(s, e, c.len())?;
        c.first_rect(r).map(|(rect, _)| rect)
    }
    /// `caretRect(for:)`: a caret of width 2 (the system draws the caret and loupe from it).
    pub fn ios_caret_rect(&self, sid: u64, pos: i64) -> Option<Rect> {
        let c = self.ios_core(sid)?;
        let p = pos_in(pos, c.len())?;
        let mut r = c.caret_rect(p)?;
        r.w = 2.0;
        r.x -= 1.0;
        Some(r)
    }
    /// `selectionRects(for:)`: split by line, marking first and last (`containsStart / containsEnd` of `UITextSelectionRect`). A foreign position
    /// (Japanese keyboard switching, Flutter F-ios:2127) gives an empty array.
    pub fn ios_selection_rects(&self, sid: u64, s: i64, e: i64) -> Vec<IosSelRect> {
        let Some(c) = self.ios_core(sid) else {
            return vec![];
        };
        let Some(r) = range_in(s, e, c.len()) else {
            return vec![];
        };
        if r.is_empty() {
            // Empty range: a rect one caret wide (iOS 17+ queries the current word character by character, Flutter #128406; it must not be empty)
            return self.ios_caret_rect(sid, r.start as i64).map(|rect| vec![IosSelRect { rect, contains_start: true, contains_end: true, writing_direction: i32::from(c.rtl_at(r.start)) }]).unwrap_or_default();
        }
        c.selection_rects(r).into_iter().map(IosSelRect::from).collect()
    }
    /// `closestPosition(to:)` / `closestPosition(to:within:)`: nearest grapheme boundary (clamped into the range with within).
    pub fn ios_closest_position(&self, sid: u64, x: f32, y: f32, within: Option<(i64, i64)>) -> Option<Pos> {
        let c = self.ios_core(sid)?;
        let (p, a) = c.closest_position(x, y)?;
        let p = match within {
            Some((s, e)) => {
                let r = range_in(s, e, c.len())?;
                p.clamp(r.start, r.end)
            }
            None => p,
        };
        Some(Pos { offset: p, affinity: a })
    }
    /// `characterRange(at:)`: the grapheme under the point (None outside the text or on an inline atomic component).
    pub fn ios_character_range_at(&self, sid: u64, x: f32, y: f32) -> Option<Range<u32>> {
        let c = self.ios_core(sid)?;
        let g = c.current_geometry()?;
        let r = g.character_range_at(x, y)?;
        (!(self.is_surface(sid) && is_atom_offset(g, r.start))).then_some(r)
    }

    /// Whether view-local `(x, y)` hits `sid`'s editable text surface rather than an embedded interactive widget,
    /// gutter control, table resize handle, or atomic node (`Flaw I1`).
    pub fn ios_hit(&self, sid: u64, x: f32, y: f32) -> bool {
        let Some(c) = self.ios_core(sid) else {
            return false;
        };
        if self.ios_kind(sid) == Some(ViewKind::Resident) || !x.is_finite() || !y.is_finite() {
            return false;
        }
        if !self.is_surface(sid) {
            return true;
        }
        let sel = c.selection();
        if !sel.is_collapsed() {
            for r in self.ios_selection_rects(sid, sel.start() as i64, sel.end() as i64) {
                if r.contains_start {
                    let sx = if r.writing_direction != 0 { r.rect.right() } else { r.rect.x };
                    if x >= sx - 18.0 && x <= sx + 18.0 && y >= r.rect.y - 18.0 && y <= r.rect.bottom() + 6.0 {
                        return true;
                    }
                }
                if r.contains_end {
                    let ex = if r.writing_direction != 0 { r.rect.x } else { r.rect.right() };
                    if x >= ex - 18.0 && x <= ex + 18.0 && y >= r.rect.y - 6.0 && y <= r.rect.bottom() + 18.0 {
                        return true;
                    }
                }
            }
        }
        let Some(g) = c.geometry() else {
            return false;
        };
        let block_atom = |p: &crate::geometry::ParaGeom| {
            p.len == 1
                && p.lines.len() == 1
                && p.lines[0].clusters.len() == 1
                && is_atom_offset(g, p.start)
        };
        for p in g.paragraphs.iter() {
            if block_atom(p) {
                let top = g.content.y + p.top;
                if y >= top && y <= top + p.height() {
                    return false;
                }
                continue;
            }
            for l in p.lines.iter() {
                let top = g.content.y + p.top + l.top;
                if y < top || y > top + l.height {
                    continue;
                }
                if l.clusters.iter().any(|cl| {
                    if !is_atom_offset(g, p.start + l.start + cl.off) {
                        return false;
                    }
                    let x0 = g.content.x + l.x_at(l.start + cl.off);
                    let x1 = g.content.x + l.x_at(l.start + cl.off + cl.len);
                    x >= x0.min(x1) && x <= x0.max(x1)
                }) {
                    return false;
                }
            }
        }
        for p in g.paragraphs.iter() {
            if block_atom(p) || p.lines.is_empty() {
                continue;
            }
            let p_left = g.content.x + p.lines[0].x;
            let mut multi_col = false;
            let mut next_col_left: Option<f32> = None;
            for other in g.paragraphs.iter() {
                if std::ptr::eq(other, p) || block_atom(other) || (other.top - p.top).abs() >= 1.0 {
                    continue;
                }
                multi_col = true;
                if let Some(first) = other.lines.first() {
                    let ox = g.content.x + first.x;
                    if ox > p_left {
                        next_col_left = Some(next_col_left.map_or(ox, |cur| cur.min(ox)));
                    }
                }
            }
            for l in p.lines.iter() {
                let top = g.content.y + p.top + l.top;
                if y < top || y > top + l.height {
                    continue;
                }
                let left = g.content.x + l.x;
                let right = match next_col_left {
                    Some(nx) => (nx - 16.0).max(left + l.width),
                    None if multi_col => (g.content.x + g.content.w - 4.0).max(left + l.width),
                    None => (g.content.x + g.content.w).max(left + l.width),
                };
                if x >= left && x <= right {
                    return true;
                }
            }
        }
        false
    }

    // ───────── Edit menu (UIResponderStandardEditActions) ─────────

    /// `canPerformAction(_:withSender:)`: by EditCore state (same as the macOS context menu); read-only sessions have only copy and select all.
    /// Rich text uses the same `menu_state`: undo/redo looks at the editor's history.
    pub fn ios_can_perform(&self, sid: u64, action: &str, clipboard_has_text: bool) -> bool {
        let Some(c) = self.ios_core(sid) else {
            return false;
        };
        let sel = !c.selection().is_collapsed();
        let secure = c.config().secure;
        let ro = c.config().read_only || self.ios_kind(sid) == Some(ViewKind::Static);
        let select_all = !c.is_empty() && !(c.selection().start() == 0 && c.selection().end() == c.len());
        if self.surface.active == sid && self.is_surface(sid) && action != "select:" {
            let item = match action {
                "cut:" | "delete:" => MENU_CUT,
                "copy:" => MENU_COPY,
                "paste:" => MENU_PASTE,
                "selectAll:" if select_all => MENU_SELECT_ALL,
                "undo:" => MENU_UNDO,
                "redo:" => MENU_REDO,
                _ => 0,
            };
            return self.menu_state(clipboard_has_text) & item != 0;
        }
        match action {
            "cut:" => sel && !secure && !ro,
            "copy:" => sel && !secure,
            "paste:" => !ro && clipboard_has_text,
            "delete:" => sel && !ro,
            "select:" => !sel && !c.is_empty(),
            "selectAll:" => select_all,
            "undo:" => !ro && c.can_undo(),
            "redo:" => !ro && c.can_redo(),
            _ => false,
        }
    }
    /// Edit menu actions (`cut:` / `copy:` / `paste:` / `select:` / `selectAll:` / `delete:` / `undo:` / `redo:`): system initiated (the user picked the menu item),
    /// no will/did. Returns true if handled. Rich text goes through `rich_command`: structural edits go to the editor, not directly to EditCore.
    pub fn ios_perform(&mut self, sid: u64, action: &str, clipboard: &mut dyn Clipboard) -> bool {
        if !self.ios_can_perform(sid, action, true) && action != "paste:" {
            return false;
        }
        let ro = self.ios_core(sid).is_none_or(|c| c.config().read_only) || self.ios_kind(sid) == Some(ViewKind::Static);
        let cmd = match action {
            "cut:" => Command::Cut,
            "copy:" => Command::Copy,
            "paste:" if !ro => Command::Paste,
            "selectAll:" => Command::SelectAll,
            "undo:" => Command::Undo,
            "redo:" => Command::Redo,
            "delete:" => Command::Delete { dir: Direction::Backward, gran: Granularity::Character },
            "select:" => {
                return self.ios_selection(sid, |c| c.select_word_at(c.selection().focus, Origin::Pointer)).is_some();
            }
            _ => return false,
        };
        if ro && !matches!(cmd, Command::Copy | Command::SelectAll) {
            return false;
        }
        if self.is_surface(sid) {
            let mut done = false;
            self.ios_rich(sid, |t| done = t.rich_command(&cmd, Some(clipboard)));
            return done;
        }
        self.ios_selection(sid, |core| keymap::apply(core, &cmd, clipboard)) == Some(Outcome::Handled)
    }

    /// Main atomically validates the session, current edit revision, group
    /// and layout revision before making new caret queries see this geometry.
    pub fn ios_accept(&mut self, sid: u64, revision: u64, layout_seq: u64, slot: Slot) -> bool {
        let Some(view) = self.ios_view(sid) else { return false };
        if view.kind == ViewKind::Resident || (self.surface.active != sid && view.kind != ViewKind::Static) {
            return false;
        }
        let Some(plan) = &self.ios.prepared else { return false };
        let g = &plan.geometry;
        if plan.sid != sid || plan.group != slot.group || g.layout_seq != layout_seq || g.text_rev != revision {
            return false;
        }
        let Some(core) = self.platform.core_mut(sid) else { return false };
        if core.rev() != revision {
            return false;
        }
        core.set_geometry(g.clone());
        self.ios.slot = slot;
        true
    }
}

// ───────── Main's pump (main thread) ─────────

/// UIKit calls the pump makes outside the lock (ARC Objective-C).
pub trait UiKit {
    /// `inputDelegate` notification (of the session view)
    fn notify(&self, sid: u64, n: Notify);
    /// View effect
    fn effect(&self, e: &IosEffect);
}


/// What a program message will change (decides will/did; conservative: notify if it might).
fn affects(m: &Msg) -> (bool, bool) {
    match m {
        Msg::Rewrite(_) | Msg::SetValue { .. } => (true, true),
        Msg::SetSel(_) => (false, true),
        Msg::Command { cmd, .. } => match cmd {
            Command::Move { .. } | Command::SelectAll | Command::Copy => (false, true),
            _ => (true, true),
        },
        Msg::Ack { .. } | Msg::Geometry { .. } => (false, false),
    }
}

/// Main's pump (main thread, queued with `DispatchQueue.main.async`): delivers T1's messages in order, each wrapped in `inputDelegate` will/did, then runs
/// view effects. The lock is never held across a UIKit call: UIKit may re-enter inside will (the dictation controller flushes in `textWillChange` and calls
/// `insertText:`, Flutter #84419); the re-entrant edit applies first and the program rewrite is then transformed over it by rev. `clipboard` serves clipboard commands from TS.
#[must_use = "true requires another main-queue turn"]
pub fn pump(main: &Mutex<MainEditState>, kit: &dyn UiKit, clipboard: &mut dyn Clipboard) -> bool {
    // Keep the reservation across reentrant UIKit calls and the last dequeue.
    {
        let mut t = main.lock();
        if t.ios.notifying { return false; }
        t.ios.notifying = true;
        t.ios.pump_scheduled = true;
    }
    for _ in 0..4096 {
        let next = {
            let mut t = main.lock();
            let m = t.ios.inbox.pop_front();
            m.map(|m| {
                let sid = msg_sid(&m);
                let visible = t.ios_view(sid).is_some();
                (m, sid, visible)
            })
        };
        let Some((m, sid, has_view)) = next else {
            break;
        };
        let (text, sel) = if has_view { affects(&m) } else { (false, false) };
        if sel {
            kit.notify(sid, Notify::SelectionWill);
        }
        if text {
            kit.notify(sid, Notify::TextWill);
        }
        {
            let mut t = main.lock();
            let had = t.platform.core(sid).map(|c| c.marked_range());
            match m {
                _ if !has_view || !t.ios_view(sid).is_some() => {}
                Msg::Command { sid, .. } => {
                    t.platform.with(sid, |core| core.deliver(m, clipboard));
                }
                other => t.platform.send(other),
            }
            if has_view && t.platform.core(sid).map(|c| c.marked_range()) != had {
                t.ios.push_effect(IosEffect::MarkedChanged { sid });
            }
        }
        if text {
            kit.notify(sid, Notify::TextDid);
        }
        if sel {
            kit.notify(sid, Notify::SelectionDid);
        }
    }
    let effects = {
        let mut t = main.lock();
        t.ios.notifying = false;
        t.ios.take_effects()
    };
    for e in &effects {
        kit.effect(e);
    }
    // Atomically hand the wake back to T1 or reserve a continuation for the tail.
    let mut t = main.lock();
    t.ios.pump_scheduled = false;
    t.ios.want_pump()
}

/// The config given to `EditCore` when a session opens (single/multiline, secure entry, read-only from the traits).
pub fn config_for(traits: &Traits, read_only: bool) -> FieldConfig {
    FieldConfig { multiline: traits.multiline, secure: traits.secure, read_only }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clipboard::MemoryClipboard;
    use crate::geometry::monospace;
    use crate::protocol::Rewrite;
    use crate::utf16;
    use std::cell::RefCell;
    use std::sync::Arc;

    fn open(text: &str, kind: ViewKind, traits: Traits) -> (MainEditState, u64) {
        let mut t = MainEditState::new();
        let mut core = EditCore::new(config_for(&traits, false));
        core.set_value(&utf16(text));
        core.take_batch();
        let sid = t.platform.open(core);
        t.ios_open(sid, kind, traits);
        (t, sid)
    }
    fn geometry(t: &mut MainEditState, sid: u64) {
        let c = t.platform.core_mut(sid).unwrap();
        let mut g = monospace(&c.text(), 10.0, 20.0, &[]);
        g.text_rev = c.rev();
        c.set_geometry(Arc::new(g));
    }
    fn text(t: &MainEditState, sid: u64) -> String {
        t.platform.core(sid).unwrap().text_string()
    }

    #[test]
    fn traits_follow_html_attributes() {
        let pw = Traits::from_attrs(&[("type", "password"), ("autoComplete", "current-password")], false);
        assert!(pw.secure);
        assert_eq!((pw.content_type, pw.autocorrection, pw.spell_checking, pw.autocapitalization), (content_type::PASSWORD, 1, 1, 0));
        let np = Traits::from_attrs(&[("autoComplete", "section-a new-password"), ("passwordRules", "minlength: 8;")], false);
        assert!(np.secure);
        assert_eq!((np.content_type, np.password_rules.as_str()), (content_type::NEW_PASSWORD, "minlength: 8;"));
        let otp = Traits::from_attrs(&[("autoComplete", "one-time-code")], false);
        assert_eq!((otp.keyboard_type, otp.content_type, otp.autocorrection), (keyboard_type::ASCII_CAPABLE_NUMBER_PAD, content_type::ONE_TIME_CODE, 1));
        let email = Traits::from_attrs(&[("type", "email"), ("enterKeyHint", "next")], false);
        assert_eq!((email.keyboard_type, email.return_key, email.autocapitalization), (keyboard_type::EMAIL, return_key::NEXT, 0));
        // inputMode overrides type
        assert_eq!(Traits::from_attrs(&[("type", "text"), ("inputMode", "numeric")], false).keyboard_type, keyboard_type::ASCII_CAPABLE_NUMBER_PAD);
        // Single line defaults to done, multiline to return; explicit autoCorrect / autoCapitalize
        let plain = Traits::from_attrs(&[], false);
        assert_eq!((plain.return_key, plain.autocapitalization, plain.autocorrection), (return_key::DONE, 2, 0));
        let area = Traits::from_attrs(&[("autoCorrect", "false"), ("autoCapitalize", "words")], true);
        assert_eq!((area.return_key, area.autocorrection, area.autocapitalization, area.flags()), (return_key::DEFAULT, 1, 1, TRAIT_MULTILINE));
        let parsed = Traits::parse_attrs("type\u{1f}password\u{1e}autofillGroup\u{1f}login");
        let refs: Vec<(&str, &str)> = parsed.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
        assert_eq!(Traits::from_attrs(&refs, false).group, "login");
    }

    #[test]
    fn dsk4_otp_is_idempotent_and_return_respects_traits() {
        let (mut t, sid) = open("12", ViewKind::Editable, Traits::default());
        let otp = utf16("123456");
        t.ios_set_text(sid, &otp);
        let installed = t.ios_snapshot(sid).unwrap();
        t.ios_set_text(sid, &otp);
        assert_eq!(text(&t, sid), "123456");
        assert_eq!(t.ios_snapshot(sid).unwrap().revision, installed.revision);
        assert_eq!(t.platform.poll().unwrap().ops.len(), 1);
        assert!(t.platform.poll().is_none());
        t.platform.core_mut(sid).unwrap().set_config(FieldConfig { read_only: true, ..Default::default() });
        t.ios_set_text(sid, &utf16("654321"));
        assert_eq!(text(&t, sid), "123456");
        assert_eq!(t.ios_snapshot(sid).unwrap().kind, Some(ViewKind::Static));
        assert!(!t.ios_should_change_text(sid, &[10]));

        let (mut t, sid) = open("a", ViewKind::Editable, Traits { multiline: true, ..Default::default() });
        t.ios.take_effects();
        assert!(t.ios_should_change_text(sid, &[10]));
        t.ios_insert_text(sid, &[10]);
        assert_eq!(text(&t, sid), "a\n");
        assert!(t.ios.take_effects().is_empty());
    }

    #[test]
    fn dsk4_navigation_and_return_settle_only_the_ime() {
        let (mut t, sid) = open("a😀b", ViewKind::Editable, Traits::default());
        t.ios.take_effects();
        assert!(t.ios_navigation(sid, "ArrowLeft", 0));
        assert!(t.ios_navigation(sid, "ArrowLeft", 0));
        assert_eq!(t.ios_snapshot(sid).unwrap().sel_start, 1);
        assert!(!t.ios_navigation(sid, "x", 0));
        t.ios_set_marked_text(sid, &utf16("ni"), 2, 0, &[]);
        assert!(t.ios_navigation(sid, "Escape", 0));
        assert_eq!(text(&t, sid), "a😀b");
        t.ios_set_marked_text(sid, &utf16("你"), 1, 0, &[]);
        assert!(!t.ios_should_change_text(sid, &[10]));
        assert_eq!(text(&t, sid), "a你😀b");
        assert!(t.ios_snapshot(sid).unwrap().marked.is_none());
        assert_eq!(t.ios.take_effects(), [IosEffect::MarkedChanged { sid }]);
    }

    #[test]
    fn rtl_visual_movement_preserves_logical_storage_offsets() {
        let (t, sid) = open("...שָלום", ViewKind::Editable, Traits::default());
        assert!(t.ios_rtl(sid, 3));
        assert_eq!(t.ios_position_in_direction(sid, 3, LayoutDir::Left, 1), Some(5));
        assert_eq!(t.ios_position_in_direction(sid, 5, LayoutDir::Right, 1), Some(3));
        assert_eq!(t.ios_position_from(sid, 3, 1), Some(5));
        assert_eq!(t.ios_position_within(sid, 3, 7, LayoutDir::Left), Some(7));
    }

    #[test]
    fn dsk4_extreme_movement_does_not_wrap() {
        let (t, sid) = open("a😀b", ViewKind::Editable, Traits::default());
        assert_eq!(t.ios_position_from(sid, 1, i64::MAX), None);
        for dir in [LayoutDir::Right, LayoutDir::Left, LayoutDir::Up, LayoutDir::Down] {
            assert_eq!(t.ios_position_in_direction(sid, 1, dir, i64::MIN), None);
        }
        // a negative offset goes the other way
        assert_eq!(t.ios_position_in_direction(sid, 3, LayoutDir::Right, -1), t.ios_position_in_direction(sid, 3, LayoutDir::Left, 1));
    }

    #[test]
    fn dsk4_disjoint_rewrites_rebase_cancel_and_undo() {
        for cancel in [true, false] {
            let (mut t, sid) = open("abc", ViewKind::Editable, Traits::default());
            t.ios_set_marked_text(sid, &utf16("ni"), 2, 0, &[]);
            for (range, text) in [(0..1, "ABC"), (7..7, "!")] {
                let core = t.platform.core_mut(sid).unwrap();
                let r = Rewrite { sid, base_rev: core.rev(), range, text: utf16(text), sel: None, force: false };
                assert!(matches!(core.apply_rewrite(r), crate::RewriteStatus::Applied(_)));
            }
            let core = t.platform.core_mut(sid).unwrap();
            assert_eq!(core.marked_range(), Some(5..7));
            if cancel {
                core.discard_marked();
            } else {
                core.insert(&utf16("你"), None, Origin::Ime);
                assert_eq!(core.text_string(), "ABCbc你!");
                core.undo();
            }
            assert_eq!(core.text_string(), "ABCbc!");
            assert_eq!(core.selection().focus, 5);
        }
    }

    #[test]
    fn foreign_positions_and_out_of_range_indices_never_panic() {
        let (mut t, sid) = open("a😀b", ViewKind::Editable, Traits::default());
        // A Japanese keyboard passes a UITextPosition of another class: the UIKit side passes POS_INVALID
        assert_eq!(t.ios_selection_rects(sid, POS_INVALID, 2), vec![]);
        assert_eq!(t.ios_text_in_range(sid, 0, POS_INVALID), None);
        assert_eq!(t.ios_position_from(sid, POS_INVALID, 1), None);
        t.ios_replace(sid, POS_INVALID, 1, &utf16("x"));
        assert_eq!(text(&t, sid), "a😀b");
        // Out of range clamps, a reversed range is swapped
        assert_eq!(t.ios_text_in_range(sid, 99, 1), Some(utf16("😀b")));
        // Walk by grapheme cluster: an emoji is one step, surrogate pairs are not split
        assert_eq!(t.ios_position_from(sid, 1, 1), Some(3));
        assert_eq!(t.ios_position_from(sid, 3, -1), Some(1));
        assert_eq!(t.ios_position_from(sid, 4, 1), None);
        assert_eq!(t.ios_position_from(sid, 0, -1), None);
        assert_eq!(t.ios_position_in_direction(sid, 0, LayoutDir::Left, 1), Some(0));
        assert_eq!(t.ios_character_range_by_extending(sid, 1, LayoutDir::Right), Some(1..3));
        // Unknown session (view closed): no session
        assert_eq!(t.ios_snapshot(sid + 7), None);
        t.ios_set_selected_range(sid, 2, 2, Affinity::Downstream);
        assert_eq!(t.ios_snapshot(sid).unwrap().sel_start, 1, "aligned outward/nearest to a grapheme boundary");

        // UTF-16 offset round-trips with offsetFromPosition / UITextInputStringTokenizer across ZWJ clusters
        let (mut zwj, zsid) = open("a👨‍👩‍👧 汉字", ViewKind::Editable, Traits::default());
        assert_eq!(zwj.ios_position_from(zsid, 0, 10), Some(10), "UTF-16 index after 8-unit ZWJ emoji and space");
        assert_eq!(zwj.ios_position_from(zsid, 10, -9), Some(1));
        assert_eq!(zwj.ios_position_from(zsid, 1, 1), Some(9), "+1 inside ZWJ cluster snaps forward");
        assert_eq!(zwj.ios_position_from(zsid, 9, -1), Some(1), "-1 inside ZWJ cluster snaps backward");
        assert_eq!(zwj.ios_position_in_direction(zsid, 0, LayoutDir::Right, 2), Some(9), "directional walk remains grapheme-based");
        zwj.ios_set_marked_text(zsid, &utf16("nihao"), crate::surface::NS_NOT_FOUND, 0, &[]);
        assert_eq!(zwj.ios_snapshot(zsid).unwrap().sel_start, 17, "NSNotFound marked selection defaults to end of preedit (12 + 5)");
    }

    #[test]
    fn geometry_queries_are_in_view_coordinates() {
        let (mut t, sid) = open("hello\nworld", ViewKind::Editable, Traits { multiline: true, ..Default::default() });
        geometry(&mut t, sid);
        assert_eq!(t.ios_first_rect(sid, 1, 3), Some(Rect::new(10.0, 0.0, 20.0, 20.0)));
        assert_eq!(t.ios_caret_rect(sid, 6), Some(Rect::new(-1.0, 20.0, 2.0, 20.0)));
        let rects = t.ios_selection_rects(sid, 3, 8);
        assert_eq!(rects.len(), 2);
        assert!(rects[0].contains_start && !rects[0].contains_end && rects[1].contains_end);
        // An empty range gives one caret rect (iOS 17 queries character by character)
        assert_eq!(t.ios_selection_rects(sid, 2, 2).len(), 1);
        assert_eq!(t.ios_closest_position(sid, 31.0, 25.0, None), Some(Pos { offset: 9, affinity: Affinity::Downstream }));
        assert_eq!(t.ios_closest_position(sid, 31.0, 25.0, Some((0, 7))).unwrap().offset, 7);
        assert_eq!(t.ios_character_range_at(sid, 15.0, 5.0), Some(1..2));
        assert_eq!(t.ios_position_in_direction(sid, 2, LayoutDir::Down, 1), Some(8));
        assert_eq!(t.ios_position_in_direction(sid, 8, LayoutDir::Up, 1), Some(2));
    }

    #[test]
    fn single_line_return_goes_to_ts_and_is_not_inserted() {
        let (mut t, sid) = open("ab", ViewKind::Editable, Traits::default());
        t.ios.take_effects();
        assert!(!t.ios_should_change_text(sid, &[10]));
        t.ios_insert_text(sid, &[10]);
        assert_eq!(text(&t, sid), "ab");
        assert_eq!(t.ios.take_effects(), vec![IosEffect::Return { sid }]);
        assert!(t.ios_should_change_text(sid, &utf16("x")));
    }

    #[test]
    fn focus_moves_new_first_responder_before_removing_the_old_view() {
        let (mut t, a) = open("", ViewKind::Editable, Traits::default());
        t.ios.take_effects();
        // T1 closes the old session and opens the new one in the same turn: the pump makes the new view first responder first
        t.ios_close(a, false);
        let b = t.platform.open(EditCore::default());
        t.ios_open(b, ViewKind::Editable, Traits::default());
        assert_eq!(t.ios.take_effects(), vec![IosEffect::Open { sid: b, kind: ViewKind::Editable }, IosEffect::Focus { sid: b }, IosEffect::Close { sid: a, after_keyboard: false }]);
        assert!(t.ios_can_become_first_responder(b));
        assert!(!t.ios_can_become_first_responder(a));
        // A view we close resigning first responder is not "the system took focus"; only the active view being taken is recorded
        t.ios_resigned(a);
        assert!(t.ios.resigned.is_empty());
        t.ios_resigned(b);
        assert_eq!(t.ios.resigned.iter().copied().collect::<Vec<_>>(), vec![b]);
    }

    #[test]
    fn resident_views_record_autofill_and_static_views_only_select() {
        let (mut t, user) = open("", ViewKind::Resident, Traits::default());
        assert!(!t.ios_can_become_first_responder(user));
        t.ios_insert_text(user, &utf16("me@example.com"));
        let b = t.platform.poll().unwrap();
        assert!(b.ops.iter().all(|o| o.origin == Origin::Autofill));
        assert_eq!(t.ios.changed.iter().copied().collect::<Vec<_>>(), vec![user]);
        let (mut s, st) = open("static text", ViewKind::Static, Traits::default());
        s.ios_insert_text(st, &utf16("x"));
        assert!(!s.ios_should_change_text(st, &utf16("x")));
        s.ios_set_selected_range(st, 0, 6, Affinity::Downstream);
        assert_eq!(s.ios_text_in_range(st, 0, 6), Some(utf16("static")));
        assert!(s.ios_can_perform(st, "copy:", true));
        assert!(!s.ios_can_perform(st, "cut:", true) && !s.ios_can_perform(st, "paste:", true));
        let mut cb = MemoryClipboard::default();
        assert!(s.ios_perform(st, "copy:", &mut cb));
        assert!(!s.ios_perform(st, "paste:", &mut cb));
        assert_eq!(cb.read_text(), Some(utf16("static")));
        assert_eq!(s.platform.core(st).unwrap().text_string(), "static text");
        assert!(s.ios_can_become_first_responder(st));
    }

    #[test]
    fn groups_keep_members_resident() {
        let mut g = Groups::default();
        g.set(1, "login");
        g.set(2, "login");
        g.set(3, "");
        assert_eq!(g.plan_focus(1, |_| false).resident, vec![2]);
        assert_eq!(g.plan_focus(2, |n| n == 1).resident, Vec::<i64>::new());
        assert_eq!(g.plan_focus(3, |_| false), GroupPlan::default());
        g.remove(2);
        assert_eq!(g.members("login"), &[1]);
        g.remove(1);
        assert!(g.members("login").is_empty());
    }

    #[test]
    fn slot_layout_follows_scroll_and_clip() {
        let (mut t, sid) = open("hello", ViewKind::Editable, Traits::default());
        geometry(&mut t, sid);
        let g = t.platform.core(sid).unwrap().geometry().unwrap();
        let plan = EditPresentation { sid, group: 42, geometry: g.clone() };
        let slot = Slot { seq: 3, group: 42, visible: true, a: 1.0, d: 1.0, tx: 100.0, ty: 300.0, clip: Rect::new(100.0, 300.0, 30.0, 20.0), caret: Rect::default() };
        let (s, l) = plan.layout(&slot).unwrap();
        assert_eq!(s, sid);
        // Content box 50×20; only 30 of the field's width is visible: container = clip, view = full content, contentOffset follows
        assert_eq!((l.container, l.view, l.offset, l.hidden), (Rect::new(100.0, 300.0, 30.0, 20.0), Rect::new(0.0, 0.0, 50.0, 20.0), (0.0, 0.0), false));
        // A single-line field scrolled horizontally by 20 (field-local origin moved left)
        let scrolled = Slot { tx: 80.0, ..slot };
        assert_eq!(plan.layout(&scrolled).unwrap().1.offset, (20.0, 0.0));
        assert!(plan.layout(&Slot { visible: false, ..slot }).unwrap().1.hidden);
        assert_eq!(plan.layout(&Slot { group: 7, ..slot }), None);
    }

    /// A fake UIKit that records the call order; with `reenter`, re-entrantly inserts text in textWillChange (dictation flush, Flutter #84419).
    struct Kit<'a> {
        main: &'a Mutex<MainEditState>,
        log: RefCell<Vec<String>>,
        reenter: bool,
    }
    impl UiKit for Kit<'_> {
        fn notify(&self, sid: u64, n: Notify) {
            self.log.borrow_mut().push(format!("{n:?}"));
            if self.reenter && n == Notify::TextWill {
                // The pump does not hold the lock: re-entry does not deadlock
                self.main.lock().ios_insert_text(sid, &utf16("!"));
            }
        }
        fn effect(&self, e: &IosEffect) {
            self.log.borrow_mut().push(format!("{e:?}"));
        }
    }

    #[test]
    fn first_enqueue_leaves_the_wake_for_the_scheduler() {
        let mut t = MainEditState::new();
        t.ios.enqueue(Msg::Ack { sid: 1, rev: 0 });
        assert!(t.ios.want_pump());
        assert!(!t.ios.want_pump());
    }

    #[test]
    fn pump_rearms_only_for_remaining_work() {
        for count in [4096, 4097] {
            let main = Mutex::new(MainEditState::new());
            for _ in 0..count {
                main.lock().ios.enqueue(Msg::Ack { sid: 1, rev: 0 });
            }
            let kit = Kit { main: &main, log: RefCell::default(), reenter: false };
            let mut cb = MemoryClipboard::default();
            assert!(main.lock().ios.want_pump());
            assert_eq!(pump(&main, &kit, &mut cb), count > 4096);
            assert_eq!(main.lock().ios.pump_scheduled, count > 4096);
            if count > 4096 {
                assert!(!pump(&main, &kit, &mut cb));
            }
            let t = main.lock();
            assert!(!t.ios.pump_scheduled && t.ios.inbox.is_empty());
        }
    }

    #[test]
    fn last_notification_can_enqueue_without_losing_or_duplicating_a_wake() {
        struct Reenter<'a>(&'a Mutex<MainEditState>);
        impl UiKit for Reenter<'_> {
            fn notify(&self, sid: u64, n: Notify) {
                if n == Notify::TextDid {
                    let mut t = self.0.lock();
                    t.ios.enqueue(Msg::Command { sid, cmd: Command::SelectAll });
                    assert!(!t.ios.want_pump(), "the active turn owns the wake");
                }
            }
            fn effect(&self, _: &IosEffect) {}
        }
        let (mut t, sid) = open("old", ViewKind::Editable, Traits::default());
        t.ios.take_effects();
        let rev = t.platform.core(sid).unwrap().rev();
        for _ in 0..4095 {
            t.ios.enqueue(Msg::Ack { sid, rev });
        }
        t.ios.enqueue(Msg::Rewrite(Rewrite { sid, base_rev: rev, range: 0..3, text: utf16("new"), sel: None, force: false }));
        assert!(t.ios.want_pump());
        let main = Mutex::new(t);
        let mut cb = MemoryClipboard::default();
        assert!(pump(&main, &Reenter(&main), &mut cb));
        assert_eq!(text(&main.lock(), sid), "new");
        assert!(!main.lock().ios.want_pump());
        assert!(!pump(&main, &Reenter(&main), &mut cb));
        let t = main.lock();
        let selected = t.ios_snapshot(sid).unwrap();
        assert_eq!((selected.sel_start, selected.sel_end), (0, 3));
        assert!(!t.ios.pump_scheduled);
    }

    #[test]
    fn program_rewrites_are_wrapped_in_will_did_and_survive_reentry() {
        let (t, sid) = open("abc", ViewKind::Editable, Traits::default());
        let main = Mutex::new(t);
        {
            let mut t = main.lock();
            t.ios.take_effects();
            let rev = t.platform.core(sid).unwrap().rev();
            t.ios.enqueue(Msg::Rewrite(Rewrite { sid, base_rev: rev, range: 0..1, text: utf16("A"), sel: None, force: false }));
            assert!(t.ios.want_pump());
            // A pump is already scheduled: do not schedule another
            t.ios.enqueue(Msg::Ack { sid, rev });
            assert!(!t.ios.want_pump());
        }
        let kit = Kit { main: &main, log: RefCell::new(vec![]), reenter: true };
        let mut cb = MemoryClipboard::default();
        assert!(!pump(&main, &kit, &mut cb));
        assert_eq!(kit.log.borrow().as_slice(), ["SelectionWill", "TextWill", "TextDid", "SelectionDid"]);
        // The "!" dictation inserted inside will (a user edit) applies first and the program rewrite is transformed over it
        assert_eq!(text(&main.lock(), sid), "Abc!");
        assert!(!main.lock().ios.pump_scheduled);
    }

    #[test]
    fn dsk4_invalidated_during_will_pairs_did_before_close() {
        struct Closing<'a>(&'a Mutex<MainEditState>, RefCell<Vec<Notify>>);
        impl UiKit for Closing<'_> {
            fn notify(&self, sid: u64, n: Notify) {
                self.1.borrow_mut().push(n);
                if n == Notify::TextWill {
                    let mut state = self.0.lock();
                    state.ios_close(sid, false);
                    assert!(state.ios.take_effects().is_empty());
                }
            }
            fn effect(&self, effect: &IosEffect) {
                assert!(matches!(effect, IosEffect::Close { .. }));
                assert_eq!(self.1.borrow().last(), Some(&Notify::SelectionDid));
            }
        }
        let (mut t, sid) = open("old", ViewKind::Editable, Traits::default());
        t.ios.take_effects();
        t.ios.enqueue(Msg::SetValue { sid, text: utf16("new") });
        let main = Mutex::new(t);
        let kit = Closing(&main, RefCell::default());
        assert!(!pump(&main, &kit, &mut MemoryClipboard::default()));
        assert_eq!(kit.1.borrow().as_slice(), [Notify::SelectionWill, Notify::TextWill, Notify::TextDid, Notify::SelectionDid]);
        assert_eq!(text(&main.lock(), sid), "old");
    }

    #[test]
    fn messages_for_closed_views_are_dropped_and_effects_run_after_messages() {
        let (t, sid) = open("x", ViewKind::Editable, Traits::default());
        let main = Mutex::new(t);
        {
            let mut t = main.lock();
            t.ios.take_effects();
            let rev = t.platform.core(sid).unwrap().rev();
            t.ios.enqueue(Msg::Rewrite(Rewrite { sid, base_rev: rev, range: 0..1, text: utf16("y"), sel: None, force: false }));
            t.ios_close(sid, false);
        }
        let kit = Kit { main: &main, log: RefCell::new(vec![]), reenter: false };
        assert!(!pump(&main, &kit, &mut MemoryClipboard::default()));
        assert_eq!(kit.log.borrow().as_slice(), [format!("{:?}", IosEffect::Close { sid, after_keyboard: false })]);
        assert_eq!(text(&main.lock(), sid), "x");
    }

    #[test]
    fn forced_rewrite_during_composition_reactivates_the_caret() {
        let (t, sid) = open("", ViewKind::Editable, Traits::default());
        let main = Mutex::new(t);
        {
            let mut t = main.lock();
            t.ios_set_marked_text(sid, &utf16("にほ"), 2, 0, &[(0, 1, ClauseStyle::TargetConverted), (1, 2, ClauseStyle::Raw)]);
            assert_eq!(t.ios_core(sid).unwrap().marked().unwrap().clauses, [(0..1, ClauseStyle::TargetConverted), (1..2, ClauseStyle::Raw)]);
            assert_eq!(t.ios.take_effects().last(), Some(&IosEffect::MarkedChanged { sid }));
            let rev = t.platform.core(sid).unwrap().rev();
            t.ios.enqueue(Msg::Rewrite(Rewrite { sid, base_rev: rev, range: 0..2, text: vec![], sel: None, force: true }));
        }
        let kit = Kit { main: &main, log: RefCell::new(vec![]), reenter: false };
        assert!(!pump(&main, &kit, &mut MemoryClipboard::default()));
        let log = kit.log.borrow();
        assert_eq!(log.last().unwrap(), &format!("{:?}", IosEffect::MarkedChanged { sid }));
        assert_eq!(text(&main.lock(), sid), "");
        assert!(main.lock().ios_snapshot(sid).unwrap().marked.is_none());
    }

    #[test]
    fn rich_surface_hit_passes_through_embedded_controls_gutters_atoms_and_table_handles() {
        use crate::geometry::{Cluster, Dir, LineGeom, ParaGeom};
        use crate::rich::{Leaf, Rules};

        // Plain fields accept any point inside their clip container.
        let (mut plain, plain_sid) = open("abc", ViewKind::Editable, Traits::default());
        geometry(&mut plain, plain_sid);
        assert!(plain.ios_hit(plain_sid, 2.0, 5.0));
        assert!(plain.ios_hit(plain_sid, 200.0, 5.0));

        // Rich surface with:
        // 1) Indented todo/fold item ("todo", x >= 28, checkbox gutter in [0, 28))
        // 2) Inline image atom (0xfffc at [60, 140]) inside second paragraph ("ab" + img + "cd")
        // 3) Block Mermaid atom (0xfffc at y = [56, 136])
        // 4) Two-column table row at y = [148, 176]: col 0 at x = 12, col 1 at x = 212 (resize bar around x = 200)
        let mut t = MainEditState::new();
        let leaves = vec![
            Leaf { id: 1, block: 10, text: Some(utf16("todo")), line_break: false },
            Leaf { id: 2, block: 20, text: Some(utf16("ab")), line_break: false },
            Leaf { id: 3, block: 20, text: None, line_break: false },
            Leaf { id: 4, block: 20, text: Some(utf16("cd")), line_break: false },
            Leaf { id: 5, block: 30, text: None, line_break: false },
            Leaf { id: 6, block: 40, text: Some(utf16("c1")), line_break: false },
            Leaf { id: 7, block: 41, text: Some(utf16("c2")), line_break: false },
        ];
        let sid = t.open_surface(leaves, Rules::default()).unwrap();
        t.activate(sid);
        t.ios_open(sid, ViewKind::Editable, Traits { multiline: true, ..Default::default() });

        let line = |start, end, x, width, height, clusters: Vec<Cluster>| LineGeom {
            start, end, top: 0.0, baseline: height * 0.8, height, x, width,
            dir: Dir::Ltr, visual: Box::default(), clusters: clusters.into(),
        };
        let clusters_4 = (0..4).map(|k| Cluster { off: k, len: 1, x: k as f32 * 10.0, w: 10.0 }).collect();
        let p_todo = Arc::new(ParaGeom {
            start: 0, len: 4, top: 0.0,
            lines: vec![line(0, 4, 28.0, 40.0, 24.0, clusters_4)].into(),
        });
        let p_inline = Arc::new(ParaGeom {
            start: 5, len: 5, top: 28.0,
            lines: vec![line(0, 5, 0.0, 160.0, 24.0, vec![
                Cluster { off: 0, len: 1, x: 0.0, w: 10.0 },
                Cluster { off: 1, len: 1, x: 10.0, w: 10.0 },
                Cluster { off: 2, len: 1, x: 60.0, w: 80.0 }, // inline image atom (offset 7)
                Cluster { off: 3, len: 1, x: 140.0, w: 10.0 },
                Cluster { off: 4, len: 1, x: 150.0, w: 10.0 },
            ])].into(),
        });
        let p_block_atom = Arc::new(ParaGeom {
            start: 11, len: 1, top: 56.0,
            lines: vec![line(0, 1, 0.0, 400.0, 80.0, vec![Cluster { off: 0, len: 1, x: 0.0, w: 400.0 }])].into(),
        });
        let two_chars = || vec![Cluster { off: 0, len: 1, x: 0.0, w: 10.0 }, Cluster { off: 1, len: 1, x: 10.0, w: 10.0 }];
        let p_col0 = Arc::new(ParaGeom {
            start: 13, len: 2, top: 148.0,
            lines: vec![line(0, 2, 12.0, 20.0, 28.0, two_chars())].into(),
        });
        let p_col1 = Arc::new(ParaGeom {
            start: 16, len: 2, top: 148.0,
            lines: vec![line(0, 2, 212.0, 20.0, 28.0, two_chars())].into(),
        });

        {
            let (s, c) = t.editable(sid).unwrap();
            let mut g = TextGeometry::empty(1);
            g.content = Rect::new(0.0, 0.0, 400.0, 200.0);
            g.paragraphs = vec![p_todo, p_inline, p_block_atom, p_col0, p_col1].into();
            s.layout(c, g);
        }

        // 1. Todo checkbox / fold toggle left gutter passes through; todo text line hits editor.
        assert!(!t.ios_hit(sid, 12.0, 12.0), "todo checkbox in left gutter passes through");
        assert!(t.ios_hit(sid, 35.0, 12.0), "todo text hits editor");
        assert!(t.ios_hit(sid, 250.0, 12.0), "trailing space on todo text line hits editor");

        // 2. Inline image atom (including its left/right resize handles at 60 and 140) passes through.
        assert!(t.ios_hit(sid, 5.0, 36.0), "text before inline image hits editor");
        assert!(!t.ios_hit(sid, 60.0, 36.0), "left image resize handle passes through");
        assert!(!t.ios_hit(sid, 100.0, 36.0), "inline image body passes through");
        assert!(!t.ios_hit(sid, 140.0, 36.0), "right image resize handle passes through");
        assert_eq!(t.ios_character_range_at(sid, 100.0, 36.0), None, "atom is not a UITextInput character");
        assert!(t.ios_hit(sid, 145.0, 36.0), "text after inline image hits editor");

        // 3. Block atom (Mermaid / Math / EmptyFold) passes through.
        assert!(!t.ios_hit(sid, 50.0, 90.0), "block atom passes through");
        assert_eq!(t.ios_character_range_at(sid, 50.0, 90.0), None);

        // 4. Table handles & column resize border pass through; cell text and cell interior hit editor.
        assert!(!t.ios_hit(sid, 4.0, 160.0), "table left row grip passes through");
        assert!(!t.ios_hit(sid, 40.0, 142.0), "table top column grip passes through");
        assert!(t.ios_hit(sid, 20.0, 160.0), "col 0 text hits editor");
        assert!(t.ios_hit(sid, 120.0, 160.0), "col 0 interior hits editor");
        assert!(!t.ios_hit(sid, 200.0, 160.0), "inter-column resize separator passes through");
        assert!(t.ios_hit(sid, 220.0, 160.0), "col 1 text hits editor");
        assert!(!t.ios_hit(sid, 398.0, 160.0), "rightmost table border / add-col bar passes through");
        assert!(!t.ios_hit(sid, 120.0, 184.0), "below-table add-row bar passes through");

        // 5. Active selection grabber handle lollipops remain grabbable even when overhanging gutter/gaps.
        t.ios_set_selected_range(sid, 0, 4, Affinity::Downstream);
        assert!(t.ios_hit(sid, 20.0, 4.0), "start selection handle overhanging todo gutter stays grabbable");
    }
}
