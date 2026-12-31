//! Shared synchronous editing on Platform Main for desktop and mobile surfaces. Each native callback reads the active
//! session and its geometry synchronously, without waiting for TS.
//!
//! This layer is pure logic (`#![forbid(unsafe_code)]`, testable headless): NSRange and `NSNotFound` conversion, offset clamping, field-local ↔ window coordinates,
//! the `doCommandBySelector:` command table, key routing (following GPUI `handle_key_event`), context menu enabled state. The ObjC glue
//! (`lapis-host/native/macos.m`) only converts types; screen coordinates and the y flip are done there (window coordinates here are points with a top-left origin).
//!
//! Platform calls to make after an AppKit callback (`invalidateCharacterCoordinates`, `discardMarkedText`, writing the system clipboard) are recorded as [`Effect`]s and run by the caller
//! **after releasing the lock**: these calls can make AppKit call back into us synchronously (re-entry), and calling them under the lock deadlocks.

use crate::core::ClauseStyle;
use crate::clipboard::Clipboard;
use crate::core::{EditCore, Marked};
use crate::geometry::{FieldTransform, Rect};
use crate::keymap::{ Command, EditIntent, Outcome};
use crate::op::Origin;
use crate::platform::VirtualPlatform;
use crate::selection::Selection;
use std::ops::Range;

/// AppKit's `NSNotFound` (`NSIntegerMax`, 64 bit).
pub const NS_NOT_FOUND: u64 = i64::MAX as u64;

/// What TS has to hear of, as [`MainEditState::news`] saw it.
#[derive(PartialEq)]
pub struct News {
    sid: u64,
    /// Of the active session: the revision of its text, its selection, its composition, and what a document has queued.
    active: Option<(u64, Selection, Option<Marked>, Option<(bool, usize)>)>,
    unread: usize,
    resigned: usize,
    changed: usize,
}

/// Platform calls the glue runs after releasing the lock.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Effect {
    /// `[inputContext invalidateCharacterCoordinates]`: geometry or transform changed (the candidate window follows)
    InvalidateCoordinates,
    /// `[inputContext discardMarkedText]`: TS force-ended a composition (rewrite with force, session close); make the input method drop its composition state
    DiscardMarkedText,
}

/// Main state besides the sessions: the active session, field-to-window transform (`FieldTransform`), key bindings snapshot, static selection text (menu "Copy").
#[derive(Debug, Default)]
pub struct SurfaceEditState {
    pub queries: std::cell::Cell<u64>,
    /// The session that owns the keyboard (0: no input focused; also the first responder on iOS)
    pub active: u64,
    /// Active field local coordinates (the geometry's space) → window coordinates (top-left origin, points)
    pub transform: FieldTransform,
    /// An `onKeyDown` listener is on the focus path (T1 writes, Main reads): keys first make a serialized round trip to TS
    pub ts_keydown: bool,
    /// Static selection text published by T1 (without a session, T1 handles context menu "Copy" and Cmd+C; used here only for menu enabled state and menu actions)
    pub static_copy: Vec<u16>,
    /// The window is the key window (no caret drawn when it loses keyboard focus)
    pub window_key: bool,
    /// A command the input method handed back in this key press was not handled by the editing core (given to TS as a plain keydown, like GPUI's `do_command_handled`)
    pub unhandled: bool,
    /// The editing core handled a command or text in this key press (keydown sent to TS is marked "handled by platform", not cancelable)
    pub handled: bool,
    /// TS replies to "ask TS first" keys (token, handled); the glue takes them at the next event pump
    pub replies: std::collections::VecDeque<(u64, bool)>,
    effects: Vec<Effect>,
}

/// Main: the virtual platform (sessions and queues) plus the macOS and iOS state ([`crate::ios`]). `crates/lapis` puts it behind one lock, shared by
/// T1's managed interface and Main's C ABI. A process uses the state of only one platform.
#[derive(Default)]
pub struct MainEditState {
    pub platform: VirtualPlatform,
    pub surface: SurfaceEditState,
    pub ios: crate::ios::IosState,
}

/// Attributes of a key press (read from `NSEvent` by the glue).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct KeyInfo {
    /// Has a printable character (`characters` non-empty, not a control character, not in the function key private use area)
    pub printable: bool,
    pub shift: bool,
    pub non_text: bool,
    pub word: bool,
    pub shortcut: bool,
    pub func: bool,
    /// The current input source is a composing input method (`kTISTypeKeyboardInputMode` and not ASCII-capable, as GPUI `is_ime_input_source_active`)
    pub ime_source: bool,
    /// Keys are still waiting for a TS reply (serial queue non-empty: later keys line up behind)
    pub queued: bool,
    /// The character without modifiers (first of `charactersIgnoringModifiers`, lowercased), for looking up Cmd shortcuts
    pub base: Option<char>,
}

/// Where a key goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    /// Not text input (no active session): pushed to TS's input queue as usual
    Ts,
    /// Given to the input method (`[inputContext handleEvent:]`); TS later receives a non-cancelable keydown
    Ime,
    /// Ask TS first, asynchronously (serial queue); give it to the input method if the reply is "unhandled"
    AskTs,
    /// An editing command among Cmd shortcuts (copy, cut, paste, select all, undo, redo): run the edit intent directly
    Command(EditIntent),
}

// Menu and button state bits ([`MainEditState::menu_state`]; MENU_FIELD: the menu is the input's, else static text's, with only "Copy")
// and the answers of [`MainEditState::end_key`].
include!("surface_wire.gen.rs");

/// NSRange → text range. `NSNotFound` gives None; otherwise clamped to `[0, len]` (EditCore does grapheme alignment).
pub fn ns_range(loc: u64, len: u64, text_len: u32) -> Option<Range<u32>> {
    if loc >= NS_NOT_FOUND || loc > u32::MAX as u64 {
        return None;
    }
    let s = (loc as u32).min(text_len);
    let e = (loc.saturating_add(len).min(u32::MAX as u64) as u32).min(text_len).max(s);
    Some(s..e)
}

fn to_ns(r: &Range<u32>) -> (u64, u64) {
    (r.start as u64, (r.end - r.start) as u64)
}

impl SurfaceEditState {
    /// Takes the pending platform calls (the caller runs them after releasing the lock).
    pub fn take_effects(&mut self) -> Vec<Effect> {
        std::mem::take(&mut self.effects)
    }
    pub fn push_effect(&mut self, e: Effect) {
        if !self.effects.contains(&e) {
            self.effects.push(e);
        }
    }
}

impl MainEditState {
    pub fn new() -> Self {
        Self::default()
    }
    /// Differs after a change that TS has to hear of: of the active session, of any other one (the system fills in a password),
    /// or that the system took the keyboard away.
    pub fn news(&self) -> News {
        let active = self.platform.session(self.surface.active).map(|s| (s.core.rev(), s.core.selection(), s.core.marked().cloned(), s.surface.document().map(|d| d.queued())));
        News { sid: self.surface.active, active, unread: self.platform.unread(), resigned: self.ios.resigned.len(), changed: self.ios.changed.len() }
    }
    fn core(&self) -> Option<&EditCore> {
        match self.surface.active {
            0 => None,
            sid => self.platform.core(sid),
        }
    }
    /// Active session: 1 editable, 2 read-only; 0 none.
    pub fn active(&self) -> u32 {
        match self.core() {
            None => 0,
            Some(c) if c.config().read_only => 2,
            Some(_) => 1,
        }
    }
    /// Does one thing on the active session (batched into the Main → T1 queue, like the virtual platform's `with`).
    fn edit<T>(&mut self, f: impl FnOnce(&mut EditCore) -> T) -> Option<T> {
        let sid = self.surface.active;
        if sid == 0 {
            return None;
        }
        let change = self.platform.with(sid, |c| c.observe(f))?;
        self.surface.handled = true;
        if change.composing_changed {
            self.surface.push_effect(Effect::InvalidateCoordinates);
        }
        Some(change.result)
    }

    // ───────── Sessions (T1 → Main) ─────────

    /// Focus: this session owns the keyboard.
    pub fn activate(&mut self, sid: u64) {
        // The document that had the keyboard hears of it later, and then it is not the active one any more: its composition ends here.
        if self.surface.active != sid && self.has_marked_text() {
            if self.is_surface(self.surface.active) { self.unmark_text(); }
            self.surface.push_effect(Effect::DiscardMarkedText);
        }
        self.surface.active = sid;
        self.surface.transform = FieldTransform::default();
        self.surface.push_effect(Effect::InvalidateCoordinates);
    }
    /// The keyboard traits of the session with the keyboard (Android's `EditorInfo` reads them).
    pub fn active_traits(&self) -> Option<&crate::ios::Traits> {
        self.platform.session(self.surface.active).map(|s| &s.traits)
    }
    pub fn set_traits(&mut self, sid: u64, traits: crate::ios::Traits) {
        if let Some(s) = self.platform.sessions.get_mut(sid) {
            s.traits = traits;
        }
    }
    /// Blur / session close: when composing, make the input method drop its state (closing the EditCore commits the composition, like browser blur).
    pub fn deactivate(&mut self, sid: u64) {
        if self.surface.active != sid {
            return;
        }
        if self.platform.core(sid).is_some_and(|c| c.has_marked_text()) {
            self.surface.push_effect(Effect::DiscardMarkedText);
        }
        self.surface.active = 0;
    }
    /// Field-to-window transform published by T0 / T1; on change, make the input method query coordinates again.
    pub fn set_transform(&mut self, sid: u64, t: FieldTransform) {
        if self.surface.active != sid || self.surface.transform == t {
            return;
        }
        self.surface.transform = t;
        self.surface.push_effect(Effect::InvalidateCoordinates);
    }
    /// Collect effects while locked. The platform runs them after dropping the editor lock.
    pub fn dispatch<T>(&mut self, f: impl FnOnce(&mut VirtualPlatform) -> T) -> (T, Vec<Effect>) {
        let (had, rev) = (self.has_marked_text(), self.core().map(|c| c.rev()));
        let result = f(&mut self.platform);
        self.after_message(had);
        // The input method hears at once that the program changed the text or the caret, not with the next frame: a letter that
        // it takes in between, it takes for the old text (Android: a space before it, after a suggestion).
        if self.core().map(|c| c.rev()) != rev {
            self.surface.push_effect(Effect::InvalidateCoordinates);
        }
        (result, self.surface.take_effects())
    }

    /// A change of a document that is not the input method's own: a press, a selection, a commit of the app.
    pub fn program<T>(&mut self, f: impl FnOnce(&mut Self) -> T) -> T {
        let had = self.has_marked_text();
        let result = f(self);
        self.after_message(had);
        result
    }

    /// After delivering a T1 → Main message: notify the input method when it force-ended a composition (rewrite with force).
    pub fn after_message(&mut self, had_marked: bool) {
        let now = self.core().is_some_and(|c| c.has_marked_text());
        if had_marked && !now {
            self.surface.push_effect(Effect::DiscardMarkedText);
        }
        if had_marked != now {
            self.surface.push_effect(Effect::InvalidateCoordinates);
        }
    }

    // ───────── NSTextInputClient: reads ─────────

    pub fn has_marked_text(&self) -> bool {
        self.surface.queries.set(self.surface.queries.get()+1);
        self.core().is_some_and(|c| c.has_marked_text())
    }
    /// `markedRange`: `{NSNotFound, 0}` without a composition.
    pub fn marked_range(&self) -> (u64, u64) {
        self.surface.queries.set(self.surface.queries.get()+1);
        match self.core().and_then(|c| c.marked_range()) {
            Some(r) => to_ns(&r),
            None => (NS_NOT_FOUND, 0),
        }
    }
    /// `selectedRange`: `{NSNotFound, 0}` without a session.
    pub fn selected_range(&self) -> (u64, u64) {
        self.surface.queries.set(self.surface.queries.get()+1);
        match self.core() {
            Some(c) => to_ns(&c.selection().range()),
            None => (NS_NOT_FOUND, 0),
        }
    }
    /// UTF-16 length of the current session's text (O(1), no copy); 0 without a session.
    pub fn text_len(&self) -> u64 {
        self.surface.queries.set(self.surface.queries.get() + 1);
        self.core().map_or(0, |c| u64::from(c.len()))
    }
    /// `attributedSubstringForProposedRange:actualRange:`: the text clipped to the text range and the actual range; None for an empty range or without a session. A password field gives no plain text (dots).
    pub fn attributed_substring(&self, loc: u64, len: u64) -> Option<(Vec<u16>, (u64, u64))> {
        self.surface.queries.set(self.surface.queries.get()+1);
        let c = self.core()?;
        let r = ns_range(loc, len, c.len())?;
        if r.is_empty() {
            return None;
        }
        let s = if c.config().secure { vec![0x2022; r.len()] } else { c.substring(r.clone()) };
        Some((s, to_ns(&r)))
    }
    /// `firstRectForCharacterRange:actualRange:`: the rect of range on its first line (window coordinates, top-left origin) and the actual range.
    /// `NSNotFound` uses the current selection. Without geometry, gives the field origin in the window (the candidate window at least lands on the field, not the screen's bottom left).
    pub fn first_rect(&self, loc: u64, len: u64) -> Option<(Rect, (u64, u64))> {
        self.surface.queries.set(self.surface.queries.get()+1);
        let c = self.core()?;
        let r = ns_range(loc, len, c.len()).unwrap_or_else(|| c.selection().range());
        let t = &self.surface.transform;
        match c.first_rect(r.clone()) {
            Some((rect, actual)) => Some((t.to_window_rect(&rect), to_ns(&actual))),
            None => {
                let (x, y) = t.to_window.apply(0.0, 0.0);
                Some((Rect::new(x, y, 0.0, 0.0), to_ns(&r)))
            }
        }
    }
    /// `characterIndexForPoint:` (window coordinates, top-left origin): inverse transform to field-local, then `closest_position`; `NSNotFound` when the point is outside the field's visible area or there is no geometry.
    pub fn character_index_for_point(&self, x: f32, y: f32) -> u64 {
        self.surface.queries.set(self.surface.queries.get()+1);
        let Some(c) = self.core() else {
            return NS_NOT_FOUND;
        };
        let t = &self.surface.transform;
        if t.visible && (x < t.clip.x || y < t.clip.y || x > t.clip.right() || y > t.clip.bottom()) {
            return NS_NOT_FOUND;
        }
        let Some((lx, ly)) = t.to_local(x, y) else {
            return NS_NOT_FOUND;
        };
        match c.closest_position(lx, ly) {
            Some((p, _)) => p as u64,
            None => NS_NOT_FOUND,
        }
    }
    /// `documentVisibleRect` (macOS 14): the field's visible clip (window coordinates).
    pub fn visible_rect(&self) -> Rect {
        self.surface.transform.clip
    }
    /// Rect of the caret (window coordinates; for `unionRectInVisibleSelectedRange` and the system input indicator).
    pub fn caret_rect(&self) -> Option<Rect> {
        self.surface.queries.set(self.surface.queries.get()+1);
        let c = self.core()?;
        let r = c.caret_rect(c.selection().focus)?;
        Some(self.surface.transform.to_window_rect(&r))
    }

    // ───────── NSTextInputClient: modifications ─────────

    /// `setMarkedText:selectedRange:replacementRange:`: `replacementRange` may appear without a composition (press-and-hold accents, emoji panel).
    pub fn set_marked_text(&mut self, text: &[u16], sel_loc: u64, sel_len: u64, repl_loc: u64, repl_len: u64) {
        self.set_marked_text_clauses(text, (sel_loc, sel_len), (repl_loc, repl_len), &[]);
    }
    /// AppKit / IMM32 clauses are relative to the preedit, even for explicit replacement ranges.
    pub fn set_marked_text_clauses(&mut self, text: &[u16], sel: (u64, u64), repl: (u64, u64), clauses: &[(u32, u32, ClauseStyle)]) {
        let repl = ns_range(repl.0, repl.1, self.core().map_or(0, |c| c.len()));
        let mut repl = self.written(repl);
        if !text.is_empty() && !self.preedit_place(text, &mut repl) { return; }
        if self.rich_insert(text, repl.clone(), true) { return; }
        self.edit(|c| c.platform_preedit(text, sel, repl, clauses, text.len() as u32));
    }
    /// `insertText:replacementRange:`: with a composition, replaces the whole composition (commit). Text made only of control characters (AppKit sends it for Ctrl plus an unbound key)
    /// is not inserted and is recorded as unhandled: the key goes to TS (same reason GPUI skips Ctrl keys).
    pub fn insert_text(&mut self, text: &[u16], repl_loc: u64, repl_len: u64) {
        let text_len = self.core().map_or(0, |c| c.len());
        let repl = ns_range(repl_loc, repl_len, text_len);
        let repl = self.written(repl);
        if self.rich_insert(text, repl.clone(), false) { return; }
        let control = !text.is_empty() && text.iter().all(|&u| u < 0x20 || u == 0x7f);
        if control && !self.has_marked_text() {
            self.surface.unhandled = true;
            return;
        }
        self.edit(|c| c.insert(text, repl, Origin::Ime));
    }
    /// `unmarkText`: commits the composition as it is.
    pub fn unmark_text(&mut self) {
        self.edit(|c| c.unmark());
    }
    /// `finishComposingText`: ends composing, moving neither text nor selection.
    pub fn finish_composing(&mut self) {
        self.edit(|c| c.finish_composing());
    }
    /// What a key does to the text: `text` for `InsertText`, else the command. Text that was in the field before an input method
    /// marked it is no preedit: it stays, and the key acts at the caret. `in_text`: so is every composition of this platform
    /// (Android). Any other preedit is replaced by the key's text.
    pub fn key_edit(&mut self, intent: EditIntent, text: &[u16], in_text: bool, clipboard: Option<&mut dyn Clipboard>) -> bool {
        if self.core().is_some_and(|c| c.has_marked_text() && (in_text || c.marks_existing())) {
            let (handled, unhandled) = (self.surface.handled, self.surface.unhandled);
            self.finish_composing();
            // The key itself has not done anything yet.
            (self.surface.handled, self.surface.unhandled) = (handled, unhandled);
        }
        if intent == EditIntent::InsertText {
            self.insert_text(text, NS_NOT_FOUND, 0);
            return true;
        }
        self.apply_command(intent.command(), clipboard)
    }
    /// The input method sets the selection (Android `InputConnection.setSelection`): origin = Ime; selecting outside the composition commits it first (like clicking elsewhere).
    pub fn set_selected_range(&mut self, anchor: u32, focus: u32) -> bool {
        self.edit(|c| c.set_selection(anchor, focus, crate::Affinity::Downstream, Origin::Ime)).is_some()
    }
    pub fn replace_preedit(&mut self, start: u32, end: u32, text: &[u16]) {
        let mut range = self.written(Some(start..end));
        if !self.preedit_place(text, &mut range) || self.rich_insert(text, range.clone(), true) { return; }
        self.edit(|c| {
            let range = range.or_else(|| c.marked_range()).unwrap_or(start..end);
            c.replace_preedit(range, text)
        });
    }
    /// False: not one leaf of a rich surface has the range. The composition stays as it is.
    pub fn resize_preedit(&mut self, start: u32, end: u32) -> bool {
        self.can_mark(start..end) && self.edit(|c| c.resize_preedit(start..end)).is_some()
    }
    pub fn style_preedit(&mut self, clauses: &[(u32, u32, ClauseStyle)]) {
        self.edit(|c| c.set_marked_clauses(clauses.iter().map(|&(a, b, style)| (a..b, style)).collect()));
        // No batch tells of it: the text is the same.
        self.platform.publish_snapshot(self.surface.active);
    }
    /// Android `setComposingRegion`: marks existing text as the composition (text unchanged, EditCore `mark_existing`).
    pub fn mark_existing(&mut self, start: u32, end: u32) -> bool {
        self.can_mark(start..end) && self.edit(|c| c.mark_existing(start..end)).is_some()
    }
    fn can_mark(&mut self, r: Range<u32>) -> bool {
        self.editable(self.surface.active).is_none_or(|(s, c)| s.accepts(c, EditCore::align_range_in(&c.text(), r)))
    }
    /// Android `deleteSurroundingText`: deletes some code units before and after the selection (commits first, EditCore `delete_surrounding`).
    pub fn delete_surrounding(&mut self, before: u32, after: u32) -> bool {
        if self.has_marked_text() { self.unmark_text(); }
        if let Some((s, c)) = self.editable(self.surface.active).filter(|(_, c)| !c.config().read_only) {
            let (before, after) = c.surrounding(before, after);
            if !s.accepts(c, before.start..after.end) {
                for r in [after, before] {
                    if !r.is_empty() { s.before_at("deleteSurroundingText", None, r); }
                }
                return true;
            }
        }
        self.edit(|c| c.delete_surrounding(before, after)).is_some()
    }
    /// `doCommandBySelector:` (the command table): true if the editing core handled it; unknown selectors, `insertNewline:` on a single line, `insertTab:` and
    /// `cancelOperation:` without a composition return false, and the key goes to TS (default Enter action, focus movement, Esc closing overlays).
    pub fn do_command(&mut self, selector: &str, clipboard: Option<&mut dyn Clipboard>) -> bool {
        self.apply_command(Command::from_selector(selector), clipboard)
    }

    pub fn apply_command(&mut self, command: Option<Command>, clipboard: Option<&mut dyn Clipboard>) -> bool {
        let sid = self.surface.active;
        if sid == 0 {
            self.surface.unhandled = true;
            return false;
        }
        let Some(cmd) = command else {
            self.surface.unhandled = true;
            return false;
        };
        let had = self.has_marked_text();
        let out = if self.is_surface(sid) {
            if self.rich_command(&cmd, clipboard) { Outcome::Handled } else { Outcome::Unhandled }
        } else { match clipboard {
            Some(cb) => self.platform.command_with(sid, &cmd, cb),
            None => self.platform.command(sid, &cmd),
        }
        };
        if had != self.has_marked_text() {
            self.surface.push_effect(Effect::InvalidateCoordinates);
        }
        match out {
            Outcome::Handled => {
                self.surface.handled = true;
                true
            }
            Outcome::Unhandled => {
                self.surface.unhandled = true;
                false
            }
        }
    }

    // ───────── Keys ─────────

    /// Start of one keyDown: clears the previous key's "handled / unhandled" marks.
    pub fn begin_key(&mut self) {
        self.surface.handled = false;
        self.surface.unhandled = false;
    }
    /// Result of one keyDown: 0 nothing done (the key goes to TS as a plain keydown); 1 the editing core handled it (TS gets a non-cancelable keydown, no default action);
    /// 2 the input method handed back a command it did not want and the editing core did not handle (given to TS as a plain keydown).
    pub fn end_key(&mut self) -> u32 {
        if self.surface.unhandled && !self.surface.handled {
            END_KEY_UNHANDLED
        } else if self.surface.handled {
            END_KEY_HANDLED
        } else {
            END_KEY_NONE
        }
    }

    /// Key routing (following GPUI `handle_key_event`):
    /// 1. Composing, or a printable key (without Ctrl / Fn / Cmd) under a composing input source → input method.
    /// 2. `onKeyDown` on the focus path (or the queue already holds keys waiting for a reply) → ask TS first.
    /// 3. Cmd shortcuts: clipboard / select all / undo redo run directly; Cmd plus a non-printable key (Cmd+←) goes to the input method to produce a selector; other Cmd shortcuts go to TS (app shortcuts,
    ///    not to the input method, else Cmd+` is swallowed on non-QWERTY layouts).
    /// 4. Everything else → input method (press-and-hold accents are handled by the system on this path).
    pub fn route(&self, k: &KeyInfo) -> Route {
        if self.active() == 0 {
            return Route::Ts;
        }
        let composing = self.has_marked_text();
        if composing || (k.ime_source && k.printable && !k.non_text && !k.func && !k.shortcut) {
            return Route::Ime;
        }
        if !self.is_surface(self.surface.active) && (self.surface.ts_keydown || k.queued) {
            return Route::AskTs;
        }
        self.route_after_ts(k)
    }
    /// Destination after TS replies "unhandled" (or without a listener).
    pub fn route_after_ts(&self, k: &KeyInfo) -> Route {
        if self.active() == 0 {
            return Route::Ts;
        }
        if k.shortcut {
            let sel = match k.base {
                Some('c') if !k.shift => Some(EditIntent::Copy),
                Some('x') if !k.shift => Some(EditIntent::Cut),
                Some('v') => Some(EditIntent::Paste),
                Some('a') if !k.shift => Some(EditIntent::SelectAll),
                Some('z') if k.shift => Some(EditIntent::Redo),
                Some('z') => Some(EditIntent::Undo),
                _ => None,
            };
            return match sel {
                Some(s) => Route::Command(s),
                None if !k.printable => Route::Ime,
                None => Route::Ts,
            };
        }
        Route::Ime
    }

    /// Enabled state of the context menu (native `NSMenu`): with a session, by EditCore (cut / copy need a selection and no password field; cut and paste need editable);
    /// without one, only "Copy" for static text.
    pub fn menu_state(&self, clipboard_has_text: bool) -> u32 {
        match self.core() {
            Some(c) => {
                let surface = self.platform.session(self.surface.active).and_then(|s| s.surface.document());
                let has_node = surface.is_some_and(|ed| ed.node.is_some());
                let sel = !c.selection().is_collapsed() || has_node;
                let (secure, ro) = (c.config().secure, c.config().read_only);
                let mut m = MENU_FIELD;
                if sel && !secure && !ro {
                    m |= MENU_CUT;
                }
                if sel && !secure {
                    m |= MENU_COPY;
                }
                if !ro && clipboard_has_text {
                    m |= MENU_PASTE;
                }
                if !c.is_empty() {
                    m |= MENU_SELECT_ALL;
                }
                let (undo, redo) = surface
                    .map_or_else(|| (c.can_undo(), c.can_redo()), |ed| (ed.can_undo, ed.can_redo));
                if undo {
                    m |= MENU_UNDO;
                }
                if redo {
                    m |= MENU_REDO;
                }
                m
            }
            None if !self.surface.static_copy.is_empty() => MENU_COPY,
            None => 0,
        }
    }
}

// ───────── Accessibility hooks (full screen reader editing is not implemented) ─────────

impl MainEditState {
    /// Screen reader set / insert / delete: a replacement with origin = A11y (filtered as usual, pushed to the undo stack, fires beforeinput / input).
    pub fn a11y_replace(&mut self, sid: u64, range: Range<u32>, text: &[u16]) -> bool {
        if self.platform.core(sid).is_none_or(|c| c.config().read_only) {
            return false;
        }
        self.platform.with(sid, |c| c.replace(range, text, Origin::A11y)).is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clipboard::MemoryClipboard;
    use crate::core::FieldConfig;
    use crate::geometry::{monospace, Affine2};
    use crate::utf16;
    use std::sync::Arc;

    fn open(text: &str) -> MainEditState {
        let mut t = MainEditState::new();
        let mut core = EditCore::new(FieldConfig { multiline: false, secure: false, read_only: false });
        core.set_value(&utf16(text));
        core.set_selection(text.len() as u32, text.len() as u32, crate::Affinity::Downstream, Origin::Program);
        core.take_batch();
        let sid = t.platform.open(core);
        t.activate(sid);
        t.surface.take_effects();
        t
    }
    fn geometry(t: &mut MainEditState) {
        let sid = t.surface.active;
        let c = t.platform.core_mut(sid).unwrap();
        let mut g = monospace(&c.text(), 10.0, 20.0, &[]);
        g.text_rev = c.rev();
        c.set_geometry(Arc::new(g));
    }

    #[test]
    fn ranges_clamp_and_not_found() {
        assert_eq!(ns_range(NS_NOT_FOUND, 0, 5), None);
        assert_eq!(ns_range(2, 99, 5), Some(2..5));
        assert_eq!(ns_range(9, 1, 5), Some(5..5));
        assert_eq!(ns_range(u64::MAX - 1, 3, 5), None);
        let t = open("abc");
        assert_eq!(t.selected_range(), (3, 0));
        assert_eq!(t.marked_range(), (NS_NOT_FOUND, 0));
        assert!(!t.has_marked_text());
        let none = MainEditState::new();
        assert_eq!(none.selected_range(), (NS_NOT_FOUND, 0));
        assert_eq!(none.active(), 0);
    }

    #[test]
    fn what_the_program_writes_is_told_at_once() {
        use crate::{platform::Msg, protocol::Rewrite};
        let mut t = open("hello");
        let clear = Rewrite { sid: t.surface.active, base_rev: t.core().unwrap().rev(), range: 0..5, text: vec![], sel: None, force: false };
        t.surface.take_effects();
        let (_, told) = t.dispatch(|p| p.send(Msg::Rewrite(clear)));
        assert_eq!((t.core().unwrap().text_string().as_str(), told), ("", vec![Effect::InvalidateCoordinates]));
        assert_eq!(t.dispatch(|_| ()).1, vec![]);
    }
    #[test]
    fn pinyin_then_first_rect_and_hit_test_in_window_coordinates() {
        let mut t = open("ab");
        geometry(&mut t);
        t.set_transform(t.surface.active, FieldTransform { to_window: Affine2::translate(100.0, 50.0), clip: Rect::new(100.0, 50.0, 200.0, 20.0), visible: true, ..Default::default() });
        assert_eq!(t.surface.take_effects(), vec![Effect::InvalidateCoordinates]);
        t.begin_key();
        t.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
        assert_eq!(t.end_key(), 1);
        assert_eq!(t.marked_range(), (2, 2));
        assert_eq!(t.selected_range(), (4, 0));
        assert_eq!(t.surface.take_effects(), vec![Effect::InvalidateCoordinates]);
        // Geometry is a frame behind (not re-laid out after composing): estimated, still on the field
        let (r, actual) = t.first_rect(2, 2).unwrap();
        assert_eq!((r.x, r.y, r.h), (120.0, 50.0, 20.0));
        assert_eq!(actual, (2, 2));
        geometry(&mut t);
        let (r, actual) = t.first_rect(NS_NOT_FOUND, 0).unwrap();
        assert_eq!((r.x, r.y, r.w, r.h, actual), (140.0, 50.0, 0.0, 20.0, (4, 0)));
        assert_eq!(t.character_index_for_point(121.0, 55.0), 2);
        assert_eq!(t.character_index_for_point(10.0, 10.0), NS_NOT_FOUND);
        assert_eq!(t.attributed_substring(1, 2), Some((utf16("bn"), (1, 2))));
        assert_eq!(t.attributed_substring(3, 100), Some((utf16("i"), (3, 1))));
        assert_eq!(t.attributed_substring(4, 0), None);
        t.insert_text(&utf16("你"), NS_NOT_FOUND, 0);
        assert_eq!(t.platform.core(t.surface.active).unwrap().text_string(), "ab你");
        assert!(!t.has_marked_text());
    }

    #[test]
    fn press_and_hold_replaces_the_previous_character() {
        // Press and hold e: the system inserts e, then replaces it with é via replacementRange (no composition)
        let mut t = open("");
        t.insert_text(&utf16("e"), NS_NOT_FOUND, 0);
        t.set_marked_text(&utf16("é"), 1, 0, 0, 1);
        assert_eq!(t.marked_range(), (0, 1));
        t.insert_text(&utf16("é"), 0, 1);
        let c = t.platform.core(t.surface.active).unwrap();
        assert_eq!((c.text_string(), c.selection().focus), ("é".to_string(), 1));
    }

    /// What the glue learns of a key that the input method took.
    #[test]
    fn end_key_tells_a_key_that_did_nothing_from_an_inserted_character() {
        let mut t = open("");
        t.begin_key();
        assert_eq!(t.end_key(), END_KEY_NONE);
        t.begin_key();
        t.insert_text(&utf16("a"), NS_NOT_FOUND, 0);
        assert_eq!(t.end_key(), END_KEY_HANDLED);
    }

    #[test]
    fn commands_and_unhandled_keys() {
        let mut t = open("hello");
        let mut cb = MemoryClipboard::default();
        t.begin_key();
        assert!(t.do_command("moveWordLeftAndModifySelection:", Some(&mut cb)));
        assert_eq!(t.end_key(), 1);
        assert_eq!(t.selected_range(), (0, 5));
        assert!(t.do_command("copy:", Some(&mut cb)));
        assert_eq!(cb.read_text(), Some(utf16("hello")));
        // Single-line Enter, Tab, Esc without composition, unknown selector: handed to TS
        for sel in ["insertNewline:", "insertTab:", "cancelOperation:", "noop:"] {
            t.begin_key();
            assert!(!t.do_command(sel, Some(&mut cb)), "{sel}");
            assert_eq!(t.end_key(), 2, "{sel}");
        }
        // Ctrl plus an unbound key: AppKit sends a control character, not inserted
        t.begin_key();
        t.insert_text(&[0x07], NS_NOT_FOUND, 0);
        assert_eq!(t.end_key(), 2);
        assert_eq!(t.platform.core(t.surface.active).unwrap().text_string(), "hello");
        // Esc while composing: cancels the composition (handled)
        t.set_marked_text(&utf16("x"), 1, 0, NS_NOT_FOUND, 0);
        t.begin_key();
        assert!(t.do_command("cancelOperation:", Some(&mut cb)));
        assert!(!t.has_marked_text());
    }

    /// Android `setComposingRegion`, TSF reconversion: the marked word was typed long ago, a key does not replace it.
    #[test]
    fn a_key_keeps_text_that_was_only_marked() {
        let core = |t: &MainEditState| {
            let c = t.platform.core(t.surface.active).unwrap();
            (c.text_string(), c.selection().start(), c.selection().end(), c.has_marked_text())
        };
        for in_text in [false, true] {
            let mut t = open("say hello");
            t.mark_existing(4, 9);
            assert!(t.key_edit(EditIntent::InsertText, &utf16("!"), in_text, None));
            assert_eq!(core(&t), ("say hello!".into(), 10, 10, false));
            t.set_selected_range(6, 6);
            t.mark_existing(4, 9);
            t.key_edit(EditIntent::DeleteBackward, &[], in_text, None);
            assert_eq!(core(&t), ("say hllo!".into(), 5, 5, false));
            t.set_selected_range(4, 6);
            t.mark_existing(4, 8);
            t.key_edit(EditIntent::InsertText, &utf16("J"), in_text, None);
            assert_eq!(core(&t), ("say Jlo!".into(), 5, 5, false), "a selection is replaced, the rest of the word is not");
            // The key did nothing itself: the app gets it.
            t.mark_existing(4, 7);
            t.begin_key();
            assert!(!t.key_edit(EditIntent::InsertNewline, &[], in_text, None));
            assert_eq!((t.end_key(), t.has_marked_text()), (2, false));
        }
    }

    /// Preedit belongs to the input method, except on a platform that composes in the text.
    #[test]
    fn a_key_replaces_a_preedit_only_where_it_is_not_text() {
        for (in_text, text) in [(false, "a!b"), (true, "ani!b")] {
            let mut t = open("ab");
            t.set_selected_range(1, 1);
            t.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
            t.key_edit(EditIntent::InsertText, &utf16("!"), in_text, None);
            assert_eq!(t.platform.core(t.surface.active).unwrap().text_string(), text);
            assert!(!t.has_marked_text());
        }
        // A reconverted word is the input method's from its first change on.
        let mut t = open("東京");
        t.mark_existing(0, 2);
        t.replace_preedit(0, 2, &utf16("とうきょう"));
        t.key_edit(EditIntent::InsertText, &utf16("!"), false, None);
        assert_eq!(t.platform.core(t.surface.active).unwrap().text_string(), "!");
    }

    #[test]
    fn routing_follows_zed() {
        let mut t = open("x");
        let printable = KeyInfo { printable: true, base: Some('a'), ..Default::default() };
        assert_eq!(t.route(&printable), Route::Ime);
        let ime = KeyInfo { ime_source: true, ..printable };
        assert_eq!(t.route(&ime), Route::Ime);
        let cmd_c = KeyInfo { shortcut: true, base: Some('c'), ..printable };
        assert_eq!(t.route(&cmd_c), Route::Command(EditIntent::Copy));
        // With Shift these are the app's shortcuts; Shift+V stays paste.
        for (base, want) in [('c', Route::Ts), ('x', Route::Ts), ('a', Route::Ts), ('v', Route::Command(EditIntent::Paste))] {
            assert_eq!(t.route(&KeyInfo { shortcut: true, shift: true, base: Some(base), ..printable }), want, "{base}");
        }
        assert_eq!(t.route(&KeyInfo { shortcut: true, shift: true, base: Some('z'), ..printable }), Route::Command(EditIntent::Redo));
        assert_eq!(t.route(&KeyInfo { shortcut: true, base: Some('`'), ..printable }), Route::Ts);
        assert_eq!(t.route(&KeyInfo { shortcut: true, printable: false, base: None, ..Default::default() }), Route::Ime);
        // Under a composing input source, Cmd keys are not given to the input method
        assert_eq!(t.route(&KeyInfo { ime_source: true, ..cmd_c }), Route::Command(EditIntent::Copy));
        // With an onKeyDown listener: ask TS first; while composing, still the input method first
        t.surface.ts_keydown = true;
        assert_eq!(t.route(&printable), Route::AskTs);
        assert_eq!(t.route_after_ts(&printable), Route::Ime);
        t.set_marked_text(&utf16("k"), 1, 0, NS_NOT_FOUND, 0);
        assert_eq!(t.route(&printable), Route::Ime);
        // Keys still queued: line up behind
        t.surface.ts_keydown = false;
        t.unmark_text();
        assert_eq!(t.route(&KeyInfo { queued: true, ..printable }), Route::AskTs);
        // No session
        t.deactivate(t.surface.active);
        assert_eq!(t.route(&printable), Route::Ts);
    }

    #[test]
    fn menu_state_and_secure_fields() {
        let mut t = open("pw");
        assert_eq!(t.menu_state(true), MENU_FIELD | MENU_PASTE | MENU_SELECT_ALL);
        t.do_command("selectAll:", None);
        assert_eq!(t.menu_state(false) & (MENU_CUT | MENU_COPY), MENU_CUT | MENU_COPY);
        let sid = t.surface.active;
        t.platform.core_mut(sid).unwrap().set_config(FieldConfig { multiline: false, secure: true, read_only: false });
        assert_eq!(t.menu_state(false) & (MENU_CUT | MENU_COPY), 0);
        assert_eq!(t.attributed_substring(0, 2), Some((vec![0x2022, 0x2022], (0, 2))));
        t.deactivate(sid);
        assert_eq!(t.menu_state(true), 0);
        t.surface.static_copy = utf16("static");
        assert_eq!(t.menu_state(true), MENU_COPY);
    }

    #[test]
    fn accessibility_hooks_edit_with_the_a11y_origin_and_mask_passwords() {
        let mut t = open("abc");
        let sid = t.surface.active;
        t.platform.with(sid, |c| c.set_selection(0, 1, crate::Affinity::Downstream, Origin::A11y)).unwrap();
        assert!(t.a11y_replace(sid, 0..1, &utf16("X")));
        let c = t.platform.core(sid).unwrap();
        let s = c.selection();
        assert_eq!((c.text_string(), (s.start(), s.end()), !c.config().read_only), ("Xbc".to_string(), (1, 1), true));
        let b = t.platform.poll().unwrap();
        assert!(b.ops.iter().all(|o| o.origin == Origin::A11y));
        t.platform.core_mut(sid).unwrap().set_config(FieldConfig { multiline: false, secure: true, read_only: true });
        assert_eq!(t.attributed_substring(0, 3).unwrap().0, vec![0x2022; 3]);
        assert!(!t.a11y_replace(sid, 0..1, &utf16("Y")));
    }

    #[test]
    fn another_field_taking_the_keyboard_ends_the_composition_of_a_document() {
        let mut t = MainEditState::new();
        let leaf = crate::rich::Leaf { id: 7, block: 8, text: Some(vec![]), line_break: false };
        let sid = t.open_surface(vec![leaf], crate::rich::Rules::default()).unwrap();
        t.activate(sid);
        t.set_marked_text(&utf16("ka"), 2, 0, NS_NOT_FOUND, 0);
        t.surface.take_effects();
        let title = t.platform.open(EditCore::new(FieldConfig::default()));
        t.activate(title);
        assert!(t.surface.take_effects().contains(&Effect::DiscardMarkedText));
        let core = t.editable(sid).unwrap().1;
        assert_eq!((core.text_string(), core.has_marked_text()), ("ka".to_string(), false));
    }

    #[test]
    fn a_press_elsewhere_in_a_document_tells_the_input_method_that_its_composition_is_over() {
        let mut t = MainEditState::new();
        let leaf = crate::rich::Leaf { id: 7, block: 8, text: Some(utf16("ab")), line_break: false };
        let sid = t.open_surface(vec![leaf], crate::rich::Rules::default()).unwrap();
        t.activate(sid);
        t.set_marked_text(&utf16("ka"), 2, 0, NS_NOT_FOUND, 0);
        t.surface.take_effects();
        let at = |offset| crate::rich::Point { leaf: 7, offset };
        let press = |t: &mut MainEditState, offset| t.program(|t| {
            let (s, c) = t.editable(sid).unwrap();
            s.select(c, s.rev(), crate::rich::SurfaceSelection::Text { anchor: at(offset), head: at(offset) })
        });
        assert!(press(&mut t, 4));
        assert_eq!((t.has_marked_text(), t.surface.take_effects().contains(&Effect::DiscardMarkedText)), (false, true));
        assert!(press(&mut t, 0));
        assert!(!t.surface.take_effects().contains(&Effect::DiscardMarkedText), "there was no composition");
    }

    #[test]
    fn closing_with_marked_text_discards_the_ime_state() {
        let mut t = open("");
        t.set_marked_text(&utf16("ka"), 2, 0, NS_NOT_FOUND, 0);
        t.surface.take_effects();
        let sid = t.surface.active;
        t.deactivate(sid);
        assert_eq!(t.surface.take_effects(), vec![Effect::DiscardMarkedText]);
        assert_eq!(t.active(), 0);
    }
}
