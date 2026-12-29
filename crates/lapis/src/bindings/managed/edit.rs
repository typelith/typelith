//! Single-leaf surface state, platform callbacks and layout. The edit commands
//! are decoded at the UiCommit barrier. Never hold Main across a platform call.
//! On iOS ([`super::edit_ios`]) the `UITextInput` methods of the UIKit session view reach the same Main through `IosTextInputHandler`. Platform Main and the UI worker (T1)
//! are two threads there: T1 → Main messages go into Main's inbox and the main-thread pump delivers them wrapped in `inputDelegate` will/did. The session view lifecycle, the parked sessions of
//! autofill groups, read-only static text sessions and the keyboard are here too.
use lapis_edit::core::ClauseStyle;
use super::LapisCompositor;
use lapis_edit::clipboard::Clipboard;
use lapis_edit::core::{EditCore, FieldConfig};
use lapis_edit::filter::FilterSet;
use lapis_edit::geometry::{Dir, LineGeom, ParaGeom, TextGeometry};
use lapis_edit::keymap::{self, Command, Outcome};
use lapis_edit::surface::{Effect, KeyInfo, Route, MainEditState};
use lapis_edit::op::Origin;
use lapis_edit::platform::{EditSnapshot, Msg};
use lapis_edit::protocol::{DeltaBatch, Rewrite, SetSel};
use lapis_edit::selection::{Affinity, Selection};
use lapis_edit::{seg, utf16};
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use parking_lot::Mutex;

#[path = "commands.rs"]
mod commands;

#[derive(Default)]
pub(crate) struct EditHost {
    /// Main: the session (after EditCore is handed over) and the Main → T1 / T1 → Main queues; shared by real platform callbacks and T1.
    pub(super) main: Arc<Mutex<MainEditState>>,
    pub(super) paint: crate::compositor::editable::PaintSource,
    pub(super) appearance: Vec<crate::segments::protocol::EditCommand>,
    pub(super) atoms: std::collections::HashSet<i64>,
    /// Where in the frame's changes each document surface's geometry was made.
    pub(super) laid: std::collections::HashMap<u64, (u64, usize)>,
    fields: HashMap<i64, Field>,
    /// The last batches brought back when a session closes (delivered before Main's queue).
    ready: VecDeque<DeltaBatch>,
    /// Registered with lapis-host as the Main implementation of a real platform.
    registered: bool,
    /// In-memory clipboard (without a real platform: headless, tests).
    pub(super) memory: lapis_edit::clipboard::MemoryClipboard,
    /// Pending overlay layers: appended to the end of the transaction at the next scene generation.
    pub(super) layers: Vec<(u32, crate::wire::EditLayerRec, Vec<crate::wire::EditRect>)>,
    /// Registered with lapis-host as the iOS Main implementation (T1 → Main messages go to the inbox and the main-thread pump).
    pub(super) ios: bool,
    /// Autofill groups.
    groups: lapis_edit::ios::Groups,
    /// A field lost focus and stays parked: at the next poll check whether the group still has focus, and remove the whole group if not.
    group_check: bool,
}

/// Run platform calls after the lock is released.
pub(super) fn run_effects(effects: Vec<Effect>) {
    for e in effects {
        match e {
            Effect::InvalidateCoordinates => lapis_host::text_edit::invalidate_character_coordinates(),
            Effect::DiscardMarkedText => lapis_host::text_edit::discard_marked_text(),
        }
    }
}

/// Never hold Main across a platform call. A cut may delete only the selection the platform accepted.
#[derive(Default)]
struct SystemClipboard {
    read: Option<Vec<u16>>,
    wrote: Option<Vec<u16>>,
    cut: Option<bool>,
}

impl Clipboard for SystemClipboard {
    fn read_text(&mut self) -> Option<Vec<u16>> {
        self.read.take()
    }
    fn write_text(&mut self, text: &[u16]) -> bool {
        if let Some(accepted) = self.cut { return accepted; }
        self.wrote = Some(text.to_vec());
        true
    }
}

impl SystemClipboard {
    fn run<R>(
        main: &Mutex<MainEditState>,
        sid: Option<u64>,
        cmd: Option<&Command>,
        apply: impl FnOnce(&mut MainEditState, &mut Self) -> R,
    ) -> R {
        let mut cb = Self::default();
        if cmd == Some(&Command::Paste) { cb.read = lapis_host::text_edit::pasteboard_read(); }
        let mut t = main.lock();
        if cmd == Some(&Command::Cut) {
            cb.cut = Some(false);
            let id = sid.unwrap_or(t.surface.active);
            // An explicit session goes straight to the field command. An active document can delegate cut to TS.
            if let Some(s) = t.platform.session(id).filter(|s| {
                !s.core.config().read_only && (sid.is_some() || s.surface.document().is_none_or(|d| d.local_cut()))
            }) {
                let text = s.core.copy_text(None);
                if !text.is_empty() {
                    let target = (s.core.rev(), s.core.selection());
                    drop(t);
                    let accepted = lapis_host::text_edit::pasteboard_write(&text);
                    t = main.lock();
                    cb.cut = Some(accepted && sid.unwrap_or(t.surface.active) == id
                        && t.platform.core(id).is_some_and(|c| (c.rev(), c.selection()) == target));
                }
            }
        }
        let news = t.news();
        let out = apply(&mut t, &mut cb);
        let heard = t.news() == news;
        let effects = t.surface.take_effects();
        drop(t);
        if !heard { lapis_host::session::current().wake(); }
        run_effects(effects);
        if let Some(text) = cb.wrote { lapis_host::text_edit::pasteboard_write(&text); }
        out
    }
}

/// Transfer only the owned input to Main. No guard survives the dispatch
/// or any callback into UIKit/AppKit. Headless mode executes inline.
pub(super) fn on_editor<R: Send + 'static>(state: &Arc<Mutex<MainEditState>>, op: impl FnOnce(&mut MainEditState) -> R + Send + 'static) -> R {
    let state = state.clone();
    lapis_host::text_edit::handoff(move || op(&mut state.lock()))
}

/// iOS: T1 → Main messages go to the inbox and a pump is scheduled on the main thread (delivery there is wrapped in will/did).
fn ios_send(main: &Mutex<MainEditState>, msg: Msg) {
    main.lock().ios.enqueue(msg);
    super::edit_ios::schedule(main);
}

/// Run one edit command on Main (clipboard by platform: the system clipboard on a real platform, otherwise the in-memory one).
fn editor_command(main: &Arc<Mutex<MainEditState>>, memory: &mut lapis_edit::clipboard::MemoryClipboard, sid: u64, cmd: &Command) -> Outcome {
    if lapis_host::text_edit::has_ios_platform() {
        if main.lock().ios_view(sid).is_none() { return Outcome::Unhandled; }
        // iOS: executed in the main-thread pump (wrapped in will/did); the result comes back with a delta batch.
        ios_send(main, Msg::Command { sid, cmd: cmd.clone() });
        return Outcome::Handled;
    }
    if lapis_host::text_edit::has_platform() {
        let main = main.clone();
        let cmd = cmd.clone();
        let (out, eff) = lapis_host::text_edit::handoff(move || {
            SystemClipboard::run(&main, Some(sid), Some(&cmd), |t, cb| t.dispatch(|platform| platform.command_with(sid, &cmd, cb)))
        });
        run_effects(eff);
        out
    } else {
        main.lock().platform.command_with(sid, cmd, memory)
    }
}

/// Every write of a platform to the text goes through here. It may be no input event (a candidate that is clicked, dictation, a
/// menu), and a window at rest looks for nothing by itself: a change that TS has to hear of asks for a frame.
pub(super) fn change<R>(main: &Mutex<MainEditState>, f: impl FnOnce(&mut MainEditState) -> R) -> R {
    let (r, heard) = {
        let mut t = main.lock();
        let news = t.news();
        (f(&mut t), t.news() == news)
    };
    if !heard { lapis_host::session::current().wake(); }
    r
}

/// macOS with a window: safe implementation of `NSTextInputClient` (called through lapis-host, on Platform Main).
pub(crate) struct SurfaceTextInput {
    pub(super) main: Arc<Mutex<MainEditState>>,
}

impl SurfaceTextInput {
    fn edit(&self, intent: Option<keymap::EditIntent>, text: &[u16], in_text: Option<bool>) -> bool {
        let cmd = intent.and_then(|i| i.command());
        let apply = move |t: &mut MainEditState, cb: &mut SystemClipboard, text: &[u16]| match (intent, in_text) {
            (Some(i), Some(key)) => t.key_edit(i, text, key, Some(cb)),
            _ => t.apply_command(intent.and_then(|i| i.command()), Some(cb)),
        };
        #[cfg(target_os = "linux")]
        if cmd == Some(Command::Paste) {
            let (sid, active) = self.read(|t| (t.surface.active, t.active()));
            if active != 1 { return active == 2; }
            let input = Self { main: self.main.clone() };
            return lapis_host::text_edit::paste(sid, move |read| input.write(|t| {
                t.surface.active == sid && apply(t, &mut SystemClipboard { read, ..Default::default() }, &[])
            }));
        }
        SystemClipboard::run(&self.main, None, cmd.as_ref(), |t, cb| apply(t, cb, text))
    }
    fn read<R>(&self, f: impl FnOnce(&MainEditState) -> R) -> R {
        f(&self.main.lock())
    }
    fn write<R>(&self, f: impl FnOnce(&mut MainEditState) -> R) -> R {
        let (r, eff) = change(&self.main, |t| { let r = f(t); (r, t.surface.take_effects()) });
        run_effects(eff);
        r
    }
}

fn clamp32(v: u64) -> u32 {
    v.min(u32::MAX as u64) as u32
}

fn rect4f(r: lapis_edit::Rect) -> [f64; 4] {
    [r.x as f64, r.y as f64, r.w as f64, r.h as f64]
}

const FLAVOR: keymap::KeyFlavor = if cfg!(target_vendor = "apple") { keymap::KeyFlavor::Apple } else { keymap::KeyFlavor::Other };
/// The `key` and `code` of a key that the document handles itself, in TS. `base`: what command shortcuts match.
fn delegated(t: &MainEditState, id: u32, mods: u32, base: u32) -> Option<(String, String)> {
    let s = t.platform.session(t.surface.active).and_then(|s| s.surface.document())?;
    if id == 0 { return None; }
    let key = match char::from_u32(id) {
        Some(c) => c.to_string(),
        None => (*lapis_host::NAMED_KEYS.get(id.wrapping_sub(0x110000) as usize)?).to_owned(),
    };
    // `base` is what shortcuts match, not the key's place (a German Z sits at KeyY): only a key with no Latin name has a code.
    let code = char::from_u32(base).filter(|c| c.is_ascii_lowercase() && !key.is_ascii()).map_or_else(String::new, |c| format!("Key{}", c.to_ascii_uppercase()));
    let name = keymap::latin_key(&key, &code, mods);
    let shortcut = if cfg!(target_vendor = "apple") { keymap::META } else { keymap::CTRL };
    let delegate = match s.rules.key(name, mods) {
        Some(local) => !local,
        None => mods & shortcut != 0 && !matches!(keymap::command_for_key(name, mods, FLAVOR),
            Some(Command::Move { .. } | Command::Delete { .. } | Command::Paste | Command::Copy | Command::Cut | Command::SelectAll)),
    };
    delegate.then_some((key, code))
}
impl lapis_host::text_edit::TextInputHandler for SurfaceTextInput {
    edit_forward!(active() -> u32 => read.active);
    edit_forward!(has_marked_text() -> bool => read.has_marked_text);
    edit_forward!(marked_range() -> (u64, u64) => read.marked_range);
    edit_forward!(selected_range() -> (u64, u64) => read.selected_range);
    edit_forward!(text_len() -> u64 => read.text_len);
    edit_forward!(substring(loc: u64, len: u64) -> Option<(Vec<u16>, (u64, u64))> => read.attributed_substring);
    fn set_marked_text(&self, text: &[u16], sel: (u64, u64), repl: (u64, u64)) {
        self.write(|t| t.set_marked_text(text, sel.0, sel.1, repl.0, repl.1));
    }
    fn insert_text(&self, text: &[u16], repl: (u64, u64)) {
        self.write(|t| t.insert_text(text, repl.0, repl.1));
    }
    #[cfg(any(windows, target_os = "linux"))]
    fn tsf_write(&self, sid: u64, before: &[u16], a: u32, b: u32, edit: lapis_host::text_edit::TsfEdit<'_>) -> bool {
        use lapis_host::text_edit::TsfEdit;
        self.write(|t| {
            if t.surface.active != sid || t.active() != 1 || t.platform.core(sid).is_none_or(|c| c.config().secure || c.text() != before) { return false; }
            match edit {
                TsfEdit::Select => return t.set_selected_range(a, b),
                TsfEdit::Preedit(text) => t.replace_preedit(a, b, text),
                TsfEdit::Insert(text) => t.insert_text(text, a.into(), (b - a).into()),
            }
            true
        })
    }
    #[cfg(any(windows, target_os = "macos"))]
    fn set_marked_clauses(&self, text: &[u16], sel: (u64, u64), repl: (u64, u64), clauses: &[(u32, u32, ClauseStyle)]) {
        self.write(|t| t.set_marked_text_clauses(text, sel, repl, clauses));
    }
    #[cfg(any(windows, target_os = "linux"))]
    edit_forward!(replace_preedit(start: u32, end: u32, text: &[u16]) => write.replace_preedit);
    #[cfg(windows)]
    edit_forward!(resize_preedit(start: u32, end: u32) -> bool => write.resize_preedit);
    #[cfg(windows)]
    fn style_preedit(&self, clauses: &[(u32, u32, ClauseStyle)]) {
        self.write(|t| t.style_preedit(clauses));
    }
    edit_forward!(unmark_text() => write.unmark_text);
    edit_forward!(finish_composing() => write.finish_composing);
    fn set_selected_range(&self, anchor: u64, focus: u64) -> bool {
        self.write(|t| t.set_selected_range(clamp32(anchor), clamp32(focus)))
    }
    fn mark_existing(&self, loc: u64, len: u64) -> bool {
        self.write(|t| t.mark_existing(clamp32(loc), clamp32(loc.saturating_add(len))))
    }
    fn delete_surrounding(&self, before: u64, after: u64) -> bool {
        self.write(|t| t.delete_surrounding(clamp32(before), clamp32(after)))
    }
    fn intent(&self, intent: Option<lapis_edit::keymap::EditIntent>) -> bool {
        self.edit(intent, &[], None)
    }
    fn key_edit(&self, intent: lapis_edit::keymap::EditIntent, text: &[u16], in_text: bool) -> bool {
        self.edit(Some(intent), text, Some(in_text))
    }
    fn first_rect(&self, loc: u64, len: u64) -> Option<([f64; 4], (u64, u64))> {
        self.read(|t| t.first_rect(loc, len)).map(|(r, a)| (rect4f(r), a))
    }
    fn character_index(&self, x: f64, y: f64) -> u64 {
        self.read(|t| t.character_index_for_point(x as f32, y as f32))
    }
    fn visible_rect(&self) -> Option<[f64; 4]> {
        self.read(|t| (t.active() != 0).then(|| rect4f(t.visible_rect())))
    }
    fn caret_rect(&self) -> Option<[f64; 4]> {
        self.read(|t| t.caret_rect()).map(rect4f)
    }
    fn binds(&self, id: u32, mods: u32, base: u32) -> bool {
        self.read(|t| delegated(t, id, mods, base).is_some())
    }
    fn surface_binding(&self, id: u32, mods: u32, base: u32) -> bool {
        self.write(|t| {
            if t.has_marked_text() { return false; }
            delegated(t, id, mods, base).is_some_and(|(key, code)| t.surface_key(&key, &code, mods, FLAVOR))
        })
    }
    fn press_at(&self, x: f64, y: f64, first: bool) -> bool {
        self.write(|t| t.press_at(x as f32, y as f32, first))
    }
    fn take_typed(&self) -> bool {
        self.write(|t| {
            let sid = t.surface.active;
            t.editable(sid).is_some_and(|(s, _)| s.take_typed())
        })
    }
    fn take_unsettled(&self) -> bool {
        self.write(|t| {
            let sid = t.surface.active;
            t.editable(sid).is_some_and(|(s, _)| s.take_unsettled())
        })
    }
    fn route(&self, flags: u32, base: u32, after_ts: bool) -> u32 {
        use lapis_host::text_edit::*;
        let k = KeyInfo {
            printable: flags & KEY_PRINTABLE != 0,
            shift: flags & KEY_SHIFT != 0,
            non_text: flags & MOD_NON_TEXT != 0,
            word: flags & MOD_WORD != 0,
            shortcut: flags & MOD_SHORTCUT != 0,
            func: flags & KEY_FN != 0,
            ime_source: flags & KEY_IME_SOURCE != 0,
            queued: flags & KEY_QUEUED != 0,
            base: char::from_u32(base).filter(|&c| c != '\0').map(|c| c.to_ascii_lowercase()),
        };
        let r = self.read(|t| if after_ts { t.route_after_ts(&k) } else { t.route(&k) });
        match r {
            Route::Ts => ROUTE_TS,
            Route::Ime => ROUTE_IME,
            Route::AskTs => ROUTE_ASK_TS,
            Route::Command(sel) => ROUTE_COMMAND + COMMANDS.iter().position(|c| *c == sel).expect("shortcut in command table") as u32,
        }
    }
    edit_forward!(begin_key() => write.begin_key);
    edit_forward!(end_key() -> u32 => write.end_key);
    fn menu_state(&self) -> u32 {
        let has = lapis_host::text_edit::pasteboard_has_text();
        self.read(|t| t.menu_state(has))
    }
    fn window_key(&self, key: bool) {
        self.write(|t| t.surface.window_key = key);
        lapis_host::session::current().set_window_key(key);
    }
    fn take_key_reply(&self) -> Option<(u64, bool)> {
        self.write(|t| t.surface.replies.pop_front())
    }
    fn traits(&self) -> Option<lapis_host::text_edit::LithTextTraits> {
        self.read(|t| (t.active() != 0).then(|| t.active_traits().map(host_traits)).flatten())
    }
    #[cfg(windows)]
    fn selection_backward(&self) -> bool {
        self.read(|t| t.platform.core(t.surface.active).is_some_and(|c| c.selection().focus < c.selection().anchor))
    }
    #[cfg(any(windows, target_os = "android"))]
    fn text_revision(&self) -> u64 {
        self.read(|t| t.platform.core(t.surface.active).map_or(0, |c| c.rev()))
    }
    fn active_session(&self) -> u64 {
        self.read(|t| t.surface.active)
    }
}

/// Keyboard traits → lapis-host's C shape (shared by the iOS session view and Android's `EditorInfo`).
pub(super) fn host_traits(tr: &lapis_edit::ios::Traits) -> lapis_host::text_edit::LithTextTraits {
    lapis_host::text_edit::LithTextTraits {
        keyboard_type: tr.keyboard_type,
        return_key: tr.return_key,
        autocapitalization: tr.autocapitalization,
        autocorrection: tr.autocorrection,
        spell_checking: tr.spell_checking,
        smart_quotes: tr.smart_quotes,
        smart_dashes: tr.smart_dashes,
        smart_insert_delete: tr.smart_insert_delete,
        content_type: tr.content_type,
        flags: tr.flags(),
    }
}


struct Field {
    /// On the UI worker without a session; on the virtual platform (None) during one.
    core: Option<EditCore>,
    sid: u64,
    /// Text node showing the value.
    text: i64,
    secure: bool,
    geometry: Option<Arc<TextGeometry>>,
    /// Keyboard trait attributes (`type`, `inputMode`, `enterKeyHint`, `autoComplete` …, `SEC_EDIT_CFG`).
    attrs: Vec<(String, String)>,
    multiline: bool,
    scroll_x: f32,
    /// Of a focused text area: the caret and the height it was last brought into view with. While both stay, the user may scroll away.
    seen: Option<(lapis_edit::Rect, f64)>,
    drag: Option<u32>,
    /// TS closed the session, but session and view stay on Main as a parked session of an autofill group.
    parked: bool,
    /// The overlay layer last sent (group id, record, rects): not resent if unchanged.
    layer: Option<(u32, crate::wire::EditLayerRec, Vec<crate::wire::EditRect>)>,
}

fn opt_range(a: f64, b: f64) -> Option<std::ops::Range<u32>> {
    (a >= 0.0 && b >= a).then_some(a as u32..b as u32)
}

/// Double-click word selection: on a device the platform tokenizer (macOS CFStringTokenizer, dictionary-based, Chinese by word); headless and reference use ICU4X rules (deterministic).
/// Falls back to the rules when the platform result does not contain pos or falls on whitespace.
fn word_at(t: &[u16], pos: u32) -> (u32, u32) {
    if let Some((a, b)) = lapis_host::text_edit::platform_word_range(t, pos as usize) {
        let (a, b) = (a as u32, b as u32);
        if a < b && a <= pos && pos <= b {
            let r = EditCore::align_range_in(t, a..b);
            return (r.start, r.end);
        }
    }
    seg::word_at(t, pos)
}

pub(super) fn rect4(r: lapis_edit::Rect) -> [f64; 4] {
    [r.x as f64, r.y as f64, r.w as f64, r.h as f64]
}

impl EditHost {
    pub(super) fn reset_platform(&mut self) {
        self.ios = false;
        self.registered = false;
    }
    /// Field text state read by semantics assembly: geometry, display text, selection. A password field gives only the length (the plain text never leaves here).
    pub(super) fn a11y_text(&self, node: i64) -> Option<crate::ui::semantics_text::FieldText> {
        let f = self.fields.get(&node)?;
        let geometry = f.geometry.clone()?;
        let state = self.snapshot(node)?;
        let sel = state.selection;
        let text = if f.secure { vec![0; state.text.len()] } else { state.text.to_vec() };
        Some(crate::ui::semantics_text::FieldText { geometry, text, secure: f.secure, text_node: f.text, anchor: sel.anchor, focus: sel.focus })
    }
    pub(super) fn a11y_key(&self, node: i64) -> Option<(u64, u64, u32, u32, usize)> {
        let g = self.fields.get(&node)?.geometry.as_ref()?;
        let state = self.snapshot(node)?;
        Some((g.layout_seq, g.text_rev, state.selection.anchor, state.selection.focus, state.text.len()))
    }
    fn snapshot(&self, node: i64) -> Option<Arc<EditSnapshot>> {
        let fld = self.fields.get(&node)?;
        match &fld.core {
            Some(c) => Some(Arc::new(EditSnapshot::capture(c, None))),
            None => self.main.lock().platform.snapshot(fld.sid),
        }
    }
    fn with_core_mut<R: Send + 'static>(&mut self, node: i64, f: impl FnOnce(&mut EditCore) -> R + Send + 'static) -> Option<R> {
        let fld = self.fields.get_mut(&node)?;
        let sid = fld.sid;
        match &mut fld.core {
            Some(c) => Some(f(c)),
            None => on_editor(&self.main, move |t| {
                let result = t.platform.core_mut(sid).map(f);
                t.platform.publish_snapshot(sid);
                result
            }),
        }
    }
    /// T1 → Main message; when it force-ends a composition, notify the input method (after releasing the lock). On iOS it goes to the inbox and the main-thread pump delivers it.
    fn send(&mut self, msg: Msg) {
        if self.ios {
            ios_send(&self.main, msg);
            return;
        }
        let (_, eff) = on_editor(&self.main, move |t| t.dispatch(|platform| platform.send(msg)));
        run_effects(eff);
    }
    /// Input entry of the virtual platform (headless, tests): do one thing on the session core and batch it.
    fn with_session(&mut self, sid: u64, f: impl FnOnce(&mut EditCore)) {
        if !self.registered { self.main.lock().platform.with(sid, f); }
    }
}

/// Segments of the composition underline: (range, style, gap at both ends). When the platform gives clauses (macOS `NSMarkedClauseSegment`, iOS underline attributes of `setAttributedMarkedText`,
/// Android spans) that agree with the composition range, draw by clause: raw thin, converted dashed, target thick.
fn underline_segments(marked: std::ops::Range<u32>, clauses: Option<&(std::ops::Range<u32>, Vec<(std::ops::Range<u32>, ClauseStyle)>)>) -> Vec<(std::ops::Range<u32>, ClauseStyle, bool)> {
    match clauses {
        Some((range, cs)) if *range == marked && !cs.is_empty() => cs
            .iter()
            .filter(|(r, _)| r.start < r.end)
            .map(|(r, cur)| ((marked.start + r.start).min(marked.end)..(marked.start + r.end).min(marked.end), *cur, cs.len() > 1))
            .filter(|(r, _, _)| r.start < r.end)
            .collect(),
        _ => vec![(marked, ClauseStyle::TargetConverted, false)],
    }
}

/// Whether the first line reads from right to left.
fn from_right(g: &TextGeometry) -> bool {
    g.paragraphs.first().and_then(|p| p.lines.first()).is_some_and(|l| l.dir == Dir::Rtl)
}

/// Password field: geometry is computed on the displayed dots (one glyph per grapheme cluster) and offsets are mapped back to cluster boundaries of the real text; an empty value has one empty line (at the placeholder start).
fn remap(mut g: TextGeometry, display_len: u32, value: &[u16], secure: bool) -> TextGeometry {
    let first_line = |g: &TextGeometry| g.paragraphs.first().and_then(|p| p.lines.first().cloned());
    if value.is_empty() {
        if let Some(l) = first_line(&g) {
            // The placeholder's own first letter is where the caret goes: the right end of one that reads from the right.
            let x = if l.dir == Dir::Rtl { l.x + l.width } else { l.x };
            let line = LineGeom { start: 0, end: 0, x, width: 0.0, visual: Box::default(), clusters: Box::new([]), ..l };
            g.paragraphs = vec![Arc::new(ParaGeom { start: 0, len: 0, top: 0.0, lines: vec![line].into() })].into();
        }
        return g;
    }
    if !secure || display_len == 0 {
        return g;
    }
    let vb = seg::grapheme_boundaries(value);
    let map = |k: u32| vb.get(k as usize).copied().unwrap_or(value.len() as u32);
    let paras: Vec<Arc<ParaGeom>> = g
        .paragraphs
        .iter()
        .map(|p| {
            let lines: Vec<LineGeom> = p
                .lines
                .iter()
                .map(|l| {
                    let (s, e) = (map(p.start + l.start), map(p.start + l.end));
                    let clusters = l.clusters.iter().map(|c| {
                        let a = map(p.start + l.start + c.off);
                        let b = map(p.start + l.start + c.off + c.len);
                        lapis_edit::Cluster { off: a - s, len: b - a, x: c.x, w: c.w }
                    });
                    LineGeom { start: s - map(p.start), end: e - map(p.start), clusters: clusters.collect::<Vec<_>>().into(), ..l.clone() }
                })
                .collect();
            Arc::new(ParaGeom { start: map(p.start), len: map(p.start + p.len) - map(p.start), top: p.top, lines: lines.into() })
        })
        .collect();
    g.paragraphs = paras.into();
    g
}

impl LapisCompositor {
    /// Field unmount: close its session first.
    pub fn edit_detach(&mut self, node: f64) {
        let _scope = self.enter_host();
        self.edit.groups.remove(node as i64);
        if let Some(f) = self.edit.fields.remove(&(node as i64)) {
            if f.sid != 0 {
                let eff = on_editor(&self.edit.main, move |t| {
                    t.deactivate(f.sid);
                    // iOS: the view goes with the session (an autofill group member unmounting waits for the keyboard to hide; flutter#182661 timing).
                    t.ios_close(f.sid, f.parked);
                    t.platform.close(f.sid);
                    t.surface.take_effects()
                });
                run_effects(eff);
                if self.edit.ios {
                    super::edit_ios::schedule(&self.edit.main);
                }
            }
        }
    }
    /// Programmatic value change without a session: no filtering, no events, undo stack cleared. With a session returns false (use a rewrite).
    fn edit_set_value(&mut self, node: f64, value: &[u16]) -> bool {
        let _scope = self.enter_host();
        match self.edit.fields.get_mut(&(node as i64)) {
            Some(Field { core: Some(c), .. }) => {
                c.set_value(value);
                c.take_batch();
                true
            }
            Some(Field { core: None, sid, parked: true, .. }) if self.edit.ios => {
                // Parked session of an iOS autofill group (TS has no mirror of it): a programmatic whole replacement, delivered on the main thread wrapped in will/did.
                let sid = *sid;
                let r = self.edit.main.lock().platform.snapshot(sid).map(|c| Rewrite { sid, base_rev: c.rev, range: 0..c.text.len() as u32, text: value.to_vec(), sel: None, force: true });
                match r {
                    Some(r) => {
                        ios_send(&self.edit.main, Msg::Rewrite(r));
                        true
                    }
                    None => false,
                }
            }
            _ => false,
        }
    }
    /// Set the selection without a session (EditCore on the UI worker); returns the aligned [anchor, focus].
    pub fn edit_select(&mut self, node: f64, anchor: f64, focus: f64) -> Vec<f64> {
        let _scope = self.enter_host();
        match self.edit.fields.get_mut(&(node as i64)) {
            Some(Field { core: Some(c), .. }) => {
                c.set_selection(anchor.max(0.0) as u32, focus.max(0.0) as u32, Affinity::Downstream, Origin::Program);
                c.take_batch();
                let s = c.selection();
                vec![s.anchor as f64, s.focus as f64]
            }
            _ => vec![],
        }
    }
    /// Focus: hand EditCore over to the platform and open a session; returns the session id.
    pub fn edit_open(&mut self, node: f64) -> f64 {
        let _scope = self.enter_host();
        // An iOS host registered the session view platform interface: take the iOS path from the first focus (TS asks editPlatform only after editOpen).
        if !self.edit.ios && lapis_host::text_edit::has_ios_platform() {
            self.edit_platform();
        }
        if self.edit.ios {
            return self.edit.ios_open(node as i64) as f64;
        }
        let traits = self.edit.ios_traits_of(node as i64);
        let Some(f) = self.edit.fields.get_mut(&(node as i64)) else {
            return 0.0;
        };
        if f.sid != 0 {
            let sid = f.sid;
            if self.edit.main.lock().platform.core(sid).is_some_and(|c| !c.config().read_only) {
                lapis_host::text_edit::request_show();
            }
            return sid as f64;
        }
        let Some(core) = f.core.take() else {
            return 0.0;
        };
        let editable = !core.config().read_only;
        let geometry = f.geometry.clone();
        let leaf = f.text;
        let (sid, eff) = on_editor(&self.edit.main, move |t| {
            let sid = t.platform.open_field(core, node as i64, leaf);
            if let (Some(g), Some(c)) = (geometry, t.platform.core_mut(sid)) {
                c.set_geometry(g);
            }
            t.activate(sid);
            t.set_traits(sid, traits);
            (sid, t.surface.take_effects())
        });
        f.sid = sid;
        run_effects(eff);
        if sid != 0 && editable {
            lapis_host::text_edit::request_show();
        }
        f.sid as f64
    }
    /// Advance the virtual platform one frame (deliver due T1 → Main messages).
    pub fn edit_tick(&mut self, time_ms: f64) {
        let _scope = self.enter_host();
        if self.edit.registered {
            self.edit.main.lock().platform.set_clock(time_ms);
            return;
        }
        let (_, eff) = self.edit.main.lock().dispatch(|platform| {
            platform.set_time(time_ms);
            platform.tick();
        });
        run_effects(eff);
    }
    // ───────── Real platforms (macOS) ─────────

    /// With a real platform (macOS with a window, glue registered the platform interface): register Main with lapis-host's Rust interface and return true. Text input then goes through
    /// `NSTextInputClient` straight to Main and TS no longer calls the virtual platform entry; otherwise (headless, tests, other platforms) returns false.
    pub fn edit_platform(&mut self) -> bool {
        let _scope = self.enter_host();
        if lapis_host::text_edit::has_ios_platform() {
            if !self.edit.ios {
                lapis_host::text_edit::set_ios_handler(Some(Arc::new(super::edit_ios::IosTextInput { main: self.edit.main.clone() })));
                self.edit.ios = true;
                self.edit.registered = true;
            }
            return true;
        }
        if !lapis_host::text_edit::has_platform() {
            return false;
        }
        if !self.edit.registered {
            lapis_host::text_edit::set_handler(Some(Arc::new(SurfaceTextInput { main: self.edit.main.clone() })));
            self.edit.registered = true;
        }
        true
    }
    /// TS's reply to a "ask TS first" key (the token comes from the keydown input record); the main thread takes it after waking and gives unhandled keys to the input method.
    pub fn edit_key_reply(&mut self, token: f64, handled: bool) {
        let _scope = self.enter_host();
        self.edit.main.lock().surface.replies.push_back((token.max(0.0) as u64, handled));
        lapis_host::text_edit::answer(token.max(0.0) as u64);
    }
    /// Hardware keyboard / edit commands: returns whether the edit core handled it (Tab, single-line Enter and Esc without composition go back to TS).
    pub fn edit_key(&mut self, sid: f64, key: &str, mods: f64) -> bool {
        let _scope = self.enter_host();
        let flavor = self.edit.main.lock().platform.flavor;
        let Some(cmd) = keymap::command_for_key(key, mods as u32, flavor) else {
            return false;
        };
        editor_command(&self.edit.main, &mut self.edit.memory, sid as u64, &cmd) == Outcome::Handled
    }
    /// A screen reader's SetValue inside a session (accessibility hook, origin = A11y): whole replacement, filtered as usual, on the undo stack, sends beforeinput / input.
    /// Returns false when read-only or there is no such session.
    fn edit_a11y_replace(&mut self, sid: u64, text: &str, selection: bool) -> bool {
        let _scope = self.enter_host();
        let t = utf16(text);
        if self.edit.ios && !selection {
            if self.edit.main.lock().platform.snapshot(sid).is_none_or(|s| s.read_only) {
                return false;
            }
            self.edit.send(Msg::SetValue { sid, text: t });
            return true;
        }
        on_editor(&self.edit.main, move |state| {
            let Some(c) = state.platform.core(sid) else { return false };
            let span = if selection { c.selection().range() } else { 0..c.len() };
            state.a11y_replace(sid, span, &t)
        })
    }
    // ───────── Geometry ─────────

    fn field_geometry(&mut self, node: i64, state: &EditSnapshot) {
        let Some(f) = self.edit.fields.get_mut(&node) else { return };
        let Some((g, display)) = self.ui.text_geometry(f.text) else { return };
        let mut g = remap(g, display.len() as u32, &state.text, f.secure);
        g.owner = node;
        g.text_rev = state.rev;
        g.follow(f.geometry.as_deref(), true);
        let g = Arc::new(g);
        f.geometry = Some(g.clone());
        if !self.edit.ios || f.sid == 0 {
            self.edit.with_core_mut(node, move |c| c.set_geometry(g));
        }
    }

    /// What the caret needs beside a placeholder: its own width and a device pixel, or it covers the first letter. The system
    /// draws the one of iOS.
    fn placeholder_gap(&self, row: crate::segments::protocol::EditCommand, state: &EditSnapshot) -> f32 {
        let shown = !self.edit.ios && state.text.is_empty()
            && self.edit.fields.get(&(row.target as i64)).is_some_and(|f| !self.ui.text(f.text).is_empty());
        if shown { row.end as f32 * crate::compositor::editable::CARET_GAP } else { 0. }
    }

    /// The placeholder stands where what is typed will stand, and the caret goes into the padding before it. Only what the padding
    /// lacks of `gap` moves the text: to the right, or to the left when it reads from the right.
    fn placeholder_shift(&self, node: i64, x: f32, gap: f32, [left, right]: [f32; 2]) -> f32 {
        let Some(g) = self.edit.fields.get(&node).and_then(|f| f.geometry.as_ref()).filter(|_| gap > 0.) else { return 0. };
        let first = x + g.caret_rect(0, Affinity::Downstream).x;
        if from_right(g) {
            (right - first - gap).min(0.)
        } else {
            (gap - (first - left)).max(0.)
        }
    }

    fn field_layer(&mut self, row: crate::segments::protocol::EditCommand, wrapper: i64,
        focused: bool, state: &EditSnapshot) -> Option<lapis_edit::Rect> {
        use crate::wire::{EditLayerFlag, EditLayerRec, EditRect};
        let n = row.target as i64;
        let (s, e) = (state.selection.start(), state.selection.end());
        let gap = self.placeholder_gap(row, state);
        let want = focused || s < e || gap > 0.;
        if want { self.field_geometry(n, state); }
        let f = self.edit.fields.get(&n)?;
        let gid = crate::ui::scene::group_id(wrapper as u32);
        let sid = f.sid;
        let system_draws = focused && self.edit.ios && self.edit.main.lock().ios_view(sid).is_some();
        if system_draws {
            self.edit.main.lock().ios.prepared = f.geometry.clone().map(|geometry|
                lapis_edit::ios::EditPresentation { sid, group: gid, geometry });
        }
        let mut rects: Vec<EditRect> = vec![];
        let mut nsel = 0;
        let mut caret_rect: Option<lapis_edit::Rect> = None;
        if let (true, Some(g)) = (want, f.geometry.as_ref()) {
            if s < e && !system_draws {
                for r in g.selection_rects(s..e) {
                    rects.push(EditRect { x: r.rect.x, y: r.rect.y, w: r.rect.w, h: r.rect.h });
                }
                nsel = rects.len() as u32;
            }
            // Keep the active edge visible even when UIKit paints selection
            // handles or the caret blink phase is currently off.
            if focused {
                caret_rect = Some(g.caret_rect(state.selection.focus, Affinity::Downstream));
            }
            if let Some((marked, _)) = &state.marked {
                for (range, style, gap) in underline_segments(marked.clone(), state.marked.as_ref()) {
                    for r in g.selection_rects(range) {
                        let (x, w) = if gap { (r.rect.x + 1.0, (r.rect.w - 2.0).max(1.0)) } else { (r.rect.x, r.rect.w) };
                        let h = if style == ClauseStyle::TargetConverted { 2.0 } else { 1.0 };
                        let y = r.rect.y + r.rect.h - h;
                        if style == ClauseStyle::Converted {
                            // Keep the wire format and compositor transforms identical to solid runs.
                            for dash in 0..(w / 5.0).ceil() as usize {
                                let offset = dash as f32 * 5.0;
                                rects.push(EditRect { x: x + offset, y, w: (w - offset).min(3.0), h });
                            }
                        } else {
                            rects.push(EditRect { x, y, w, h });
                        }
                    }
                }
            }
        }
        let blink = if focused { lapis_host::text_edit::blink_period() } else { None };
        let mut flags = 0;
        if focused {
            flags |= EditLayerFlag::Focused;
        }
        let paint_caret = caret_rect.is_some() && row.flags == 1 && s == e && !state.hide_caret && !system_draws;
        if paint_caret {
            flags |= EditLayerFlag::Caret;
            if blink.is_some() {
                flags |= EditLayerFlag::Blink;
            }
        }
        let c = caret_rect.unwrap_or_default();
        // A device pixel is half the caret's width.
        let before = if gap > 0. && f.geometry.as_ref().is_some_and(|g| from_right(g)) { row.end as f32 * -0.5 } else { gap };
        let (on, off) = blink.unwrap_or((0.0, 0.0));
        let mut rec = EditLayerRec {
            flags,
            nsel,
            nmark: rects.len() as u32 - nsel,
            selColor: row.head as u32,
            inactiveColor: row.start as u32,
            caretColor: row.anchor as u32,
            caretX: c.x - before,
            caretY: c.y,
            caretW: row.end as f32,
            caretH: c.h,
            blinkOn: on as f32,
            blinkOff: off as f32,
            ..Default::default()
        };
        if system_draws {
            rec.session(sid, state.rev, f.geometry.as_deref());
        }
        let same = |a: &(u32, EditLayerRec, Vec<EditRect>)| {
            a.0 == gid && a.2.len() == rects.len() && a.2.iter().zip(&rects).all(|(x, y)| (x.x, x.y, x.w, x.h) == (y.x, y.y, y.w, y.h)) && {
                let (p, q) = (&a.1, &rec);
                (p.sessionID, p.revision, p.layoutSeq, p.extent) == (q.sessionID, q.revision, q.layoutSeq, q.extent)
                    && (p.flags, p.nsel, p.nmark, p.selColor, p.inactiveColor, p.caretColor) == (q.flags, q.nsel, q.nmark, q.selColor, q.inactiveColor, q.caretColor)
                    && (p.caretX, p.caretY, p.caretW, p.caretH, p.blinkOn, p.blinkOff) == (q.caretX, q.caretY, q.caretW, q.caretH, q.blinkOn, q.blinkOff)
            }
        };
        let empty = rects.is_empty() && !paint_caret && !system_draws;
        let f = self.edit.fields.get_mut(&n).expect("edit field remains registered during layer update");
        let changed = match &f.layer {
            Some(old) => !same(old),
            None => !empty,
        };
        if changed {
            // The group changed (the field rebuilt its wrapper): remove from the old group first.
            if let Some(old) = &f.layer {
                if old.0 != gid {
                    self.edit.layers.push((old.0, EditLayerRec::default(), vec![]));
                }
            }
            self.edit.layers.push((gid, rec, rects.clone()));
            f.layer = if empty { None } else { Some((gid, rec, rects)) };
        }
        caret_rect
    }

}
#[lith::methods]
impl LapisCompositor {
    /// Selection layer of static text: selection rects [x, y, w, h]* (group local coordinates) on the group `parent` that holds the paragraph geometry, color 0xRRGGBBAA;
    /// an empty array removes it. The UI worker calls it only on change (TS compares signatures).
    pub fn edit_static_layer(&mut self, parent: f64, rects: Vec<f64>, color: f64) {
        use crate::wire::{EditLayerFlag, EditLayerRec, EditRect};
        let rs: Vec<EditRect> = rects.as_chunks::<4>().0.iter().map(|c| EditRect { x: c[0] as f32, y: c[1] as f32, w: c[2] as f32, h: c[3] as f32 }).collect();
        let rec = EditLayerRec { flags: EditLayerFlag::Focused, nsel: rs.len() as u32, selColor: color as u32, inactiveColor: color as u32, ..Default::default() };
        self.edit.layers.push((crate::ui::scene::group_id(parent as i64 as u32), rec, rs));
    }

    // ───────── Static text (same geometry) ─────────

    /// Selection rects of the paragraph containing a text node (paragraph offsets; coordinates local to the parent of the paragraph's first node).
    pub fn text_selection_rects(&mut self, text: f64, start: f64, end: f64) -> Vec<f64> {
        match self.ui.text_geometry(text as i64) {
            Some((g, _)) => g.selection_rects(start.max(0.0) as u32..end.max(start).max(0.0) as u32).into_iter().flat_map(|r| rect4(r.rect)).collect(),
            None => vec![],
        }
    }
    /// Paragraph offset nearest to the point in the paragraph containing a text node (the point is local to the parent of the paragraph's first node).
    #[lith::fast]
    pub fn text_closest(&mut self, text: f64, x: f64, y: f64) -> f64 {
        match self.ui.text_geometry(text as i64) {
            Some((g, _)) => g.closest_position(x as f32, y as f32).0 as f64,
            None => 0.0,
        }
    }
    /// Paragraph text (display text) and the fragment [node, start, end]* of each text node (for copying and word selection).
    pub fn text_runs(&mut self, text: f64) -> Vec<f64> {
        match self.ui.text_geometry(text as i64) {
            Some((g, _)) => g.runs.iter().flat_map(|r| {
                let node = if let lapis_edit::RunKind::Text { node, .. } = r.kind { node } else { 0 };
                [node as f64, r.para_off as f64, (r.para_off + r.len) as f64]
            }).collect(),
            None => vec![],
        }
    }
    pub fn text_paragraph(&mut self, text: f64) -> String {
        self.ui.text_geometry(text as i64).map(|(_, units)| String::from_utf16_lossy(&units)).unwrap_or_default()
    }
    pub fn text_word_at(&mut self, text: f64, pos: f64) -> Vec<f64> {
        let _scope = self.enter_host();
        match self.ui.text_geometry(text as i64) {
            Some((_, units)) => {
                let (a, b) = word_at(&units, (pos.max(0.0) as u32).min(units.len() as u32));
                vec![a as f64, b as f64]
            }
            None => vec![],
        }
    }

    // ───────── Clipboard (plain text only; an in-process fake clipboard when headless) ─────────

    pub fn clipboard_read_text(&mut self) -> String {
        let _scope = self.enter_host();
        let t = if lapis_host::text_edit::has_platform() {
            lapis_host::text_edit::handoff(lapis_host::text_edit::pasteboard_read)
        } else {
            self.edit.memory.read_text()
        };
        t.map(|t| String::from_utf16_lossy(&t)).unwrap_or_default()
    }
}
impl LapisCompositor {
    pub fn clipboard_write_text(&mut self, text: &str) -> bool {
        let _scope = self.enter_host();
        let units = utf16(text);
        if lapis_host::text_edit::has_platform() {
            lapis_host::text_edit::handoff(move || lapis_host::text_edit::pasteboard_write(&units))
        } else {
            self.edit.memory.write_text(&units)
        }
    }
}

// ───────── iOS session views, autofill groups, read-only static text sessions ─────────

impl EditHost {
    /// Field mount: create the EditCore (on the UI worker).
    fn attach(&mut self, node: i64, text: i64, multiline: bool) {
        let core = EditCore::new(FieldConfig { multiline, secure: false, read_only: false });
        self.fields.insert(node, Field { core: Some(core), sid: 0, text, secure: false, geometry: None, layer: None, attrs: vec![], multiline, parked: false, scroll_x: 0., seen: None, drag: None });
    }
    /// Blur: commit the composition and move the last deltas back with EditCore (the batch is delivered at the next editPoll). Members of an iOS autofill group stay parked.
    fn close(&mut self, node: i64) {
        if self.ios && self.ios_park(node) {
            return;
        }
        let Some(f) = self.fields.get_mut(&node) else {
            return;
        };
        if f.sid == 0 {
            return;
        }
        let sid = f.sid;
        let (closed, eff) = on_editor(&self.main, move |t| {
            t.deactivate(sid);
            t.ios_close(sid, false);
            (t.platform.close(sid), t.surface.take_effects())
        });
        run_effects(eff);
        if let Some((core, batches)) = closed {
            f.core = Some(core);
            self.ready.extend(batches);
        }
        f.sid = 0;
        f.parked = false;
        if self.ios {
            super::edit_ios::schedule(&self.main);
        }
    }
    /// Keyboard traits and autofill group of a field (SEC_EDIT_CFG).
    pub(super) fn set_traits(&mut self, node: i64, attrs: Vec<(String, String)>) {
        let Some(f) = self.fields.get_mut(&node) else {
            return;
        };
        f.attrs = attrs;
        let sid = f.sid;
        let traits = self.ios_traits_of(node);
        self.groups.set(node, &traits.group);
        if sid != 0 && self.ios {
            on_editor(&self.main, move |t| t.ios_set_traits(sid, traits));
            super::edit_ios::schedule(&self.main);
        } else if sid != 0 {
            // The active session's traits (Android's EditorInfo); the platform restarts its input on the next sync.
            let eff = on_editor(&self.main, move |t| {
                if t.surface.active == sid {
                    t.set_traits(sid, traits);
                    t.surface.push_effect(lapis_edit::surface::Effect::InvalidateCoordinates);
                }
                t.surface.take_effects()
            });
            run_effects(eff);
        }
    }
    /// Session ids → field nodes.
    fn nodes_of(&self, sids: &[u64]) -> Vec<f64> {
        sids.iter().filter_map(|&s| self.fields.iter().find(|(_, f)| f.sid == s).map(|(&n, _)| n as f64)).collect()
    }
    /// Keyboard traits of a field (derived from `SEC_EDIT_CFG` attributes; lapis-edit `ios::Traits::from_attrs`).
    fn ios_traits_of(&self, node: i64) -> lapis_edit::ios::Traits {
        match self.fields.get(&node) {
            Some(f) => {
                let refs: Vec<(&str, &str)> = f.attrs.iter().map(|(a, b)| (a.as_str(), b.as_str())).collect();
                lapis_edit::ios::Traits::from_attrs(&refs, f.multiline)
            }
            None => Default::default(),
        }
    }
    /// Hand the field's EditCore to Main and open a session (if there is none); returns the session id.
    fn ios_session(&mut self, node: i64) -> u64 {
        let Some(f) = self.fields.get_mut(&node) else {
            return 0;
        };
        if f.sid != 0 {
            return f.sid;
        }
        let Some(core) = f.core.take() else {
            return 0;
        };
        let leaf = f.text;
        let sid = on_editor(&self.main, move |t| t.platform.open_field(core, node, leaf));
        f.sid = sid;
        sid
    }
    /// iOS focus: open the session and an editable session view (becomes first responder); in an autofill group, open parked sessions and views for the other members.
    /// A field that already has a parked session (focus moving within the group) keeps its view.
    fn ios_open(&mut self, node: i64) -> u64 {
        let sid = self.ios_session(node);
        if sid == 0 {
            return 0;
        }
        let traits = self.ios_traits_of(node);
        if let Some(f) = self.fields.get_mut(&node) {
            f.parked = false;
        }
        on_editor(&self.main, move |t| t.ios_open(sid, lapis_edit::ios::ViewKind::Editable, traits));
        let plan = {
            let fields = &self.fields;
            self.groups.plan_focus(node, |n| fields.get(&n).is_some_and(|f| f.sid != 0))
        };
        for other in plan.resident {
            let rs = self.ios_session(other);
            if rs == 0 {
                continue;
            }
            let traits = self.ios_traits_of(other);
            if let Some(f) = self.fields.get_mut(&other) {
                f.parked = true;
            }
            on_editor(&self.main, move |t| t.ios_open(rs, lapis_edit::ios::ViewKind::Resident, traits));
        }
        super::edit_ios::schedule(&self.main);
        sid
    }
    /// iOS blur: a field in an autofill group keeps session and view parked (focus may move to another field of the group at once) and returns true; the next poll removes the whole group if none has focus.
    fn ios_park(&mut self, node: i64) -> bool {
        if self.groups.group_of(node).is_none() {
            return false;
        }
        let Some(f) = self.fields.get_mut(&node) else {
            return false;
        };
        if f.sid == 0 {
            return false;
        }
        f.parked = true;
        let sid = f.sid;
        on_editor(&self.main, move |t| t.ios_park(sid));
        super::edit_ios::schedule(&self.main);
        self.group_check = true;
        true
    }
    /// The group no longer has focus (no member was focused this round after the blur): close its parked sessions (EditCore returns to the UI worker) and remove the views after the keyboard hides (flutter#182661).
    fn ios_check_groups(&mut self) {
        self.group_check = false;
        let active = self.main.lock().surface.active;
        let focused_group = self.fields.iter().find(|(_, f)| f.sid != 0 && f.sid == active).and_then(|(&n, _)| self.groups.group_of(n).map(str::to_string));
        let parked: Vec<i64> = self.fields.iter().filter(|(_, f)| f.parked && f.sid != 0).map(|(&n, _)| n).collect();
        for node in parked {
            if focused_group.is_some() && self.groups.group_of(node).map(str::to_string) == focused_group {
                continue;
            }
            let Some(f) = self.fields.get_mut(&node) else {
                continue;
            };
            let sid = f.sid;
            let closed = on_editor(&self.main, move |t| {
                t.ios_close(sid, true);
                t.platform.close(sid)
            });
            if let Some((core, batches)) = closed {
                f.core = Some(core);
                self.ready.extend(batches);
            }
            f.sid = 0;
            f.parked = false;
        }
        super::edit_ios::schedule(&self.main);
    }
}

#[cfg(all(test, any(windows, target_os = "linux")))]
#[test]
fn tsf_writes_require_the_same_field_and_text() {
    use lapis_host::text_edit::{TextInputHandler, TsfEdit};
    let app = LapisCompositor::new();
    let _scope = app.enter_host();
    let input = SurfaceTextInput { main: app.edit.main.clone() };
    let before = utf16("abc");
    let open = || {
        let mut core = EditCore::default();
        core.set_value(&before);
        core.select_all();
        let mut t = input.main.lock();
        let sid = t.platform.open(core);
        t.activate(sid);
        sid
    };
    let a = open();
    let b = open();
    let word = utf16("字");
    for edit in [TsfEdit::Insert(&word), TsfEdit::Preedit(&word), TsfEdit::Select] {
        assert!(!input.tsf_write(a, &before, 1, 2, edit));
    }
    assert!(!input.tsf_write(b, &utf16("axc"), 1, 2, TsfEdit::Insert(&word)));
    for sid in [a, b] {
        let t = input.main.lock();
        let core = t.platform.core(sid).unwrap();
        assert_eq!(core.text(), before);
        assert_eq!(core.selection().range(), 0..3);
        assert!(!core.has_marked_text());
    }
    assert!(input.tsf_write(b, &before, 1, 2, TsfEdit::Insert(&word)));
    assert_eq!(input.main.lock().platform.core(b).unwrap().text_string(), "a字c");
}

/// Nothing else brings it to TS: the window rests, and no key was pressed.
#[test]
fn a_change_of_the_text_by_the_platform_asks_a_window_at_rest_for_a_frame() {
    use lapis_edit::rich::Leaf;
    use lapis_host::text_edit::{EditIntent, TextInputHandler, NOT_FOUND};
    let app = LapisCompositor::new();
    let _scope = app.enter_host();
    let input = SurfaceTextInput { main: app.edit.main.clone() };
    let caret = (NOT_FOUND, 0);
    for document in [false, true] {
        {
            let mut t = input.main.lock();
            let leaf = Leaf { id: 1, block: 1, text: Some(utf16("ab")), line_break: false };
            let sid = if document { t.open_surface(vec![leaf], Default::default()).unwrap() } else {
                let mut core = EditCore::default();
                core.set_value(&utf16("ab"));
                t.platform.open_main(core)
            };
            t.activate(sid);
        }
        let asked = |what: &str, n: usize, f: &dyn Fn()| {
            app.host.take_frame_request();
            f();
            assert_eq!(usize::from(app.host.take_frame_request()), n, "{what}, document {document}");
        };
        asked("inserted", 1, &|| input.insert_text(&utf16("x"), caret));
        asked("marked", 1, &|| input.set_marked_text(&utf16("ni"), (2, 0), caret));
        asked("marked again, with another caret", 1, &|| input.set_marked_text(&utf16("ni"), (1, 0), caret));
        asked("committed", 1, &|| input.insert_text(&utf16("你"), caret));
        asked("marked", 1, &|| input.set_marked_text(&utf16("ni"), (2, 0), caret));
        asked("unmarked", 1, &|| input.unmark_text());
        asked("a menu: select all", 1, &|| assert!(input.intent(Some(EditIntent::SelectAll))));
        asked("deleted", 1, &|| assert!(input.intent(Some(EditIntent::DeleteBackward))));
        if !document {
            use lapis_edit::core::ClauseStyle::Converted;
            input.set_marked_text(&utf16("ni"), (2, 0), caret);
            let sid = input.active_session();
            asked("the marked text looks different", 1, &|| input.write(|t| t.style_preedit(&[(0, 2, Converted)])));
            assert_eq!(input.main.lock().platform.snapshot(sid).unwrap().marked.as_ref().unwrap().1, [(0..2, Converted)]);
            input.unmark_text();
        }
        // Questions, and what changes nothing.
        asked("asked", 0, &|| { input.take_typed(); input.take_key_reply(); input.begin_key(); input.end_key(); input.selected_range(); });
    }
}

#[test]
fn a_refused_system_write_preserves_the_field_and_selection() {
    use lapis_host::text_edit::{EditIntent, TextInputHandler};
    let app = LapisCompositor::new();
    let _scope = app.enter_host();
    let input = SurfaceTextInput { main: app.edit.main.clone() };
    let mut core = EditCore::default();
    core.set_value(&utf16("paragraph"));
    core.select_all();
    let sid = input.main.lock().platform.open(core);
    input.main.lock().activate(sid);
    // A platform callback racing disconnection gets false from pasteboard_write.
    assert!(input.intent(Some(EditIntent::Cut)));
    let t = input.main.lock();
    let core = t.platform.core(sid).unwrap();
    assert_eq!(core.text_string(), "paragraph");
    assert_eq!(core.selection().range(), 0..9);
}

#[cfg(test)]
mod ios_host_tests {
    //! The UI worker side on iOS (no UIKit: the platform interface is not registered and tests call the pump directly).
    use super::*;
    use lapis_edit::ios::ViewKind;

    #[test]
    fn dsk4_system_caret_still_reports_focus_geometry() {
        let mut app = LapisCompositor::new();
        app.edit = host(1);
        app.edit.ios_open(1);
        let g = lapis_edit::geometry::monospace(&utf16("123456"), 10., 20., &[]);
        app.edit.fields.get_mut(&1).unwrap().geometry = Some(Arc::new(g));
        for (anchor, caret) in [(5., true), (5., false), (1., false)] {
            let mut state = EditSnapshot::capture(&EditCore::new(FieldConfig::default()), None);
            state.selection = Selection::new(anchor as u32, 5);
            let row = crate::segments::protocol::EditCommand { target: 1., flags: if caret { 1 } else { 2 }, end: 2., ..Default::default() };
            let rect = rect4(app.field_layer(row, 1, true, &state).unwrap());
            assert_eq!(rect, [50., 0., 0., 20.]);
            let flags = app.edit.layers.last().unwrap().1.flags;
            assert_eq!(flags & crate::wire::EditLayerFlag::Caret, 0);
            assert_ne!(flags & crate::wire::EditLayerFlag::Session, 0);
        }
    }

    #[test]
    fn underline_segments_follow_platform_clauses() {
        use ClauseStyle::*;
        assert_eq!(underline_segments(2..6, None), vec![(2..6, TargetConverted, false)]);
        let one = (2..6, vec![(0..4, TargetConverted)]);
        assert_eq!(underline_segments(2..6, Some(&one)), vec![(2..6, TargetConverted, false)]);
        let two = (2..6, vec![(0..2, TargetConverted), (2..4, Raw)]);
        assert_eq!(underline_segments(2..6, Some(&two)), vec![(2..4, TargetConverted, true), (4..6, Raw, true)]);
        // Clauses belonging to another composition range (the caller omits them on rev mismatch; here the range differs): one segment.
        assert_eq!(underline_segments(2..5, Some(&two)), vec![(2..5, TargetConverted, false)]);
        let raw = (2..6, vec![(0..4, Raw)]);
        assert_eq!(underline_segments(2..6, Some(&raw)), vec![(2..6, Raw, false)]);
        let converted = (2..6, vec![(0..4, Converted)]);
        assert_eq!(underline_segments(2..6, Some(&converted)), vec![(2..6, Converted, false)]);
    }

    fn host(n: i64) -> EditHost {
        let mut h = EditHost { ios: true, ..Default::default() };
        for k in 1..=n {
            h.attach(k, 0, false);
        }
        h
    }
    fn value(h: &EditHost, node: i64) -> String {
        h.snapshot(node).map(|s| String::from_utf16_lossy(&s.text)).unwrap_or_default()
    }

    #[test]
    fn groups_park_members_and_tear_down_when_focus_leaves() {
        let mut h = host(3);
        h.set_traits(1, lapis_edit::ios::Traits::parse_attrs("autoComplete\u{1f}username\u{1e}autofillGroup\u{1f}login"));
        h.set_traits(2, lapis_edit::ios::Traits::parse_attrs("type\u{1f}password\u{1e}autofillGroup\u{1f}login"));
        let a = h.ios_open(1);
        let b = h.fields[&2].sid;
        assert!(a != 0 && b != 0, "the other member got a resident session");
        {
            let t = h.main.lock();
            assert_eq!(t.ios_view(a).unwrap().kind, ViewKind::Editable);
            assert_eq!(t.ios_view(b).unwrap().kind, ViewKind::Resident);
            assert!(t.ios_traits(b).unwrap().secure);
        }
        // Focus moves within the group: the blurred field stays parked and the new focus reuses the parked view.
        h.close(1);
        assert_eq!(h.ios_open(2), b);
        h.ios_check_groups();
        assert_eq!(h.fields[&1].sid, a, "still resident while the group has focus");
        // Focus leaves the group: the whole group is removed, EditCore returns to the UI worker, views go after the keyboard hides.
        h.close(2);
        h.ios_open(3);
        assert!(h.group_check);
        h.ios_check_groups();
        assert_eq!((h.fields[&1].sid, h.fields[&2].sid), (0, 0));
        assert!(h.fields[&1].core.is_some() && h.fields[&2].core.is_some());
        let mut t = h.main.lock();
        assert!(t.ios_view(a).is_none() && t.ios_view(b).is_none());
        let effects = t.ios.take_effects();
        assert!(effects.contains(&lapis_edit::ios::IosEffect::Close { sid: a, after_keyboard: true }));
        assert!(effects.contains(&lapis_edit::ios::IosEffect::Close { sid: b, after_keyboard: true }));
    }

    #[test]
    fn resident_autofill_reaches_t1_and_program_values_go_through_the_pump() {
        let mut h = host(2);
        h.set_traits(1, lapis_edit::ios::Traits::parse_attrs("autofillGroup\u{1f}g"));
        h.set_traits(2, lapis_edit::ios::Traits::parse_attrs("autofillGroup\u{1f}g"));
        h.ios_open(1);
        let b = h.fields[&2].sid;
        h.main.lock().ios_insert_text(b, &utf16("pw"));
        let changed: Vec<u64> = h.main.lock().ios.changed.drain(..).collect();
        assert_eq!(h.nodes_of(&changed), vec![2.0]);
        assert_eq!(value(&h, 2), "pw");
        // A programmatic change (the parked branch of edit_set_value) goes to the inbox and applies after the main-thread pump.
        let r = h.main.lock().platform.core(b).map(|c| Rewrite { sid: b, base_rev: c.rev(), range: 0..c.len(), text: utf16("x"), sel: None, force: true }).unwrap();
        ios_send(&h.main, Msg::Rewrite(r));
        assert_eq!(value(&h, 2), "pw");
        let ios = super::super::edit_ios::IosTextInput { main: h.main.clone() };
        lapis_host::text_edit::IosTextInputHandler::pump(&ios);
        assert_eq!(value(&h, 2), "x");
        // The system takes focus away.
        let a = h.fields[&1].sid;
        h.main.lock().ios_resigned(a);
        let resigned: Vec<u64> = h.main.lock().ios.resigned.drain(..).collect();
        assert_eq!(h.nodes_of(&resigned), vec![1.0]);
    }
}

/// Exercise the real NSTextInputClient on process Main, with no display.
#[cfg(target_os = "macos")]
#[doc(hidden)]
pub fn mac_text_protocol() {
    use lapis_edit::geometry::monospace;
    let main = Arc::new(Mutex::new(MainEditState::new()));
    {
        let mut t = main.lock();
        let mut core = EditCore::new(FieldConfig { multiline: false, secure: false, read_only: false });
        core.set_geometry(Arc::new(monospace(&[], 10.0, 20.0, &[])));
        let sid = t.platform.open(core);
        t.activate(sid);
        let tr = lapis_edit::FieldTransform { to_window: lapis_edit::Affine2::translate(100.0, 40.0), clip: lapis_edit::Rect::new(100.0, 40.0, 300.0, 20.0), visible: true, ..Default::default() };
        t.set_transform(sid, tr);
        t.surface.take_effects();
    }
    lapis_host::text_edit::set_handler(Some(Arc::new(SurfaceTextInput { main: main.clone() })));
    let out = lapis_host::apple_window::text_input_selftest();
    lapis_host::text_edit::set_handler(None);
    // Geometry one frame behind (not laid out again after composing): estimated; the view has no window, so screen coordinates = view coordinates (bottom-left origin, height 100).
    let want = [
        "conforms 1",
        "marked 2 2 has 1",
        "firstRect 120 40 20 20 actual 2 2",
        // Click positioning only uses published geometry (here the empty text before typing; the UI worker has not laid out again): lands at 0; with new geometry see the surface script in lapis-edit.
        "charIndex 0",
        "substring ab你 actual 0 3 font 1",
        "after moveLeft 3 0",
        "cmd-a 0 4",
        "cmd-ф at 0 0 4",
        "cmd-q at 0 0 0",
        "cmd-a at 12 0 4",
        "menu Undo+ Redo- Cut+ Copy+ Paste- Select All+ ",
        "newline result 2",
        "unmarked 1",
    ];
    let lines: Vec<&str> = out.lines().collect();
    assert_eq!(lines, want, "{out}");
    let t = main.lock();
    // Cmd+A selects all, composing "k" replaces the whole selection, unmarkText commits.
    assert_eq!(t.platform.core(t.surface.active).unwrap().text_string(), "k");
}

impl LapisCompositor {
    pub(super) fn configure_field(&mut self, node: i64, flags: u32, set: FilterSet) -> Result<(), String> {
        let (multiline, secure, read_only) = (flags & 1 != 0, flags & 2 != 0, flags & 4 != 0);
        if !self.edit.fields.contains_key(&node) { return Err("lapis: not a text field".into()); }
        if let Some(f) = self.edit.fields.get_mut(&node) {
            f.secure = secure;
        }
        self.edit
            .with_core_mut(node, move |core| {
                core.set_config(FieldConfig { multiline, secure, read_only });
                core.set_filters(set);
            })
            .ok_or_else(|| "lapis: not a text field".to_string())
    }
 }

impl EditHost {
    pub(super) fn poll(&mut self) -> Option<DeltaBatch> {
        if self.group_check { self.ios_check_groups(); }
        self.ready.pop_front().or_else(|| self.main.lock().platform.poll())
    }
}

/// The Linux text input path (lapis-host's key router and text-input-v3 batches) against the real T0.
#[cfg(all(test, target_os = "linux"))]
mod linux_text_input {
    use super::*;
    use crate::wire::EditLayerFlag;
    use lapis_edit::geometry::monospace;

    #[test]
    fn a_focused_field_of_a_window_blinks_its_caret() {
        let mut app = LapisCompositor::new();
        let _scope = app.enter_host();
        let text = app.ui.create_text(utf16("123"));
        app.edit.attach(1, text, false);
        app.edit.fields.get_mut(&1).unwrap().geometry = Some(Arc::new(monospace(&utf16("123"), 10., 20., &[])));
        let mut core = EditCore::default();
        core.set_value(&utf16("123"));
        let state = EditSnapshot::capture(&core, None);
        let row = crate::segments::protocol::EditCommand { target: 1., flags: 1, end: 2., ..Default::default() };
        let mut layer = |focused| {
            app.field_layer(row, 1, focused, &state);
            let r = app.edit.layers.last().unwrap().1;
            (r.flags & (EditLayerFlag::Caret | EditLayerFlag::Blink), r.blinkOn, r.blinkOff)
        };
        assert_eq!(layer(true), (EditLayerFlag::Caret, 0., 0.), "headless: frames do not depend on the time");
        let sim = lapis_host::linux::TextInputSim::install();
        assert_eq!(layer(true), (EditLayerFlag::Caret | EditLayerFlag::Blink, 500., 500.));
        assert_eq!(layer(false).1, 0.);
        drop(sim);
    }

    #[test]
    fn keys_and_ime_batches_edit_the_active_session() {
        let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
        lapis_host::session::with(&session, || {
            let t0 = Arc::new(Mutex::new(MainEditState::new()));
            let sid = {
                let mut t = t0.lock();
                let mut core = EditCore::new(FieldConfig { multiline: false, secure: false, read_only: false });
                core.set_geometry(Arc::new(monospace(&[], 10.0, 20.0, &[])));
                let sid = t.platform.open(core);
                t.activate(sid);
                t.surface.take_effects();
                sid
            };
            let sim = lapis_host::linux::TextInputSim::install();
            assert!(lapis_host::text_edit::has_platform());
            lapis_host::text_edit::set_handler(Some(Arc::new(SurfaceTextInput { main: t0.clone() })));
            let text = || t0.lock().platform.core(sid).unwrap().text_string();
            // The UI thread's part: it takes the input, and answers the barriers (kind 29) that later keys wait for.
            let flags = || {
                let inputs = lapis_host::linux::drain_inputs();
                if let Some(e) = inputs.iter().rfind(|e| e.kind == 29) { lapis_host::text_edit::answer(e.a as u64); }
                inputs.into_iter().filter(|e| e.kind == 20).map(|e| (e.id, e.seq)).collect::<Vec<_>>()
            };

            sim.key('a' as u32, 0);
            sim.key('B' as u32, 1);
            assert_eq!(text(), "aB");
            assert_eq!(flags(), vec![('a' as u64, 0x100), ('B' as u64, 1 | 0x100)], "platform keys: no TS default");
            // Pinyin through zwp_text_input_v3: preedit, then the chosen candidate.
            sim.ime_done(Some(("ni", 2, 2)), None, None);
            assert_eq!(text(), "aBni");
            assert!(t0.lock().has_marked_text());
            sim.ime_done(None, Some("你"), None);
            assert_eq!(text(), "aB你");
            assert!(!t0.lock().has_marked_text());
            // Backspace, Ctrl+A (command), typing replaces the selection; Enter in a single-line field goes to TS.
            sim.key(0x110002, 0);
            assert_eq!(text(), "aB");
            sim.key('a' as u32, 2);
            sim.key('x' as u32, 0);
            assert_eq!(text(), "x");
            sim.key(0x110000, 0);
            assert_eq!(flags(), vec![(0x110002, 0x100), ('a' as u64, 2 | 0x100), ('x' as u64, 0x100), (0x110000, 0)]);
            // delete_surrounding_text in UTF-8 bytes, then commit.
            sim.ime_done(None, Some("中文"), None);
            sim.ime_done(None, Some("!"), Some((3, 0)));
            assert_eq!(text(), "x中!");
            // Asked keys (onKeyDown on the focus path): TS gets KEY_ASK with a token; an unhandled reply types the key.
            t0.lock().surface.ts_keydown = true;
            sim.key('q' as u32, 0);
            let asked: Vec<_> = lapis_host::linux::drain_inputs().into_iter().filter(|e| e.kind == 20).collect();
            assert_eq!(asked[0].seq, 0x200);
            assert_eq!(text(), "x中!");
            t0.lock().surface.replies.push_back((asked[0].a as u64, false));
            lapis_host::text_edit::wake_key_replies();
            assert_eq!(text(), "x中!q");
            lapis_host::text_edit::set_handler(None);
            drop(sim);
            assert!(!lapis_host::text_edit::has_platform());
        });
    }
}

#[cfg(target_os = "macos")]
#[doc(hidden)]
pub fn mac_editable_window() {
    use lapis_edit::rich::{Leaf,Intent};
    let main = Arc::new(Mutex::new(MainEditState::new()));
    let sid = {
        let mut t = main.lock();
        let sid = t.open_surface(vec![Leaf{id:1,block:1,text:Some(vec![]),line_break:false},Leaf{id:2,block:2,text:Some(utf16("文")),line_break:false}],Default::default()).unwrap();
        t.activate(sid);
        let (s,c)=t.editable(sid).unwrap();
        s.layout(c,lapis_edit::geometry::monospace(&c.text(),10.,20.,&[]));
        sid
    };
    lapis_host::text_edit::set_handler(Some(Arc::new(SurfaceTextInput{main:main.clone()})));
    let visible=lapis_host::apple_window::editable_window();
    lapis_host::text_edit::set_handler(None);
    assert!(visible);
    let mut t=main.lock();
    let (s,c)=t.editable(sid).unwrap();
    assert_eq!(c.text_string(),"你\n文");
    let b=s.poll(c).unwrap();
    assert!(matches!(b.intents.as_slice(),[(_,Intent::BeforeInput{input_type:"insertParagraph",..})]));
}

impl LapisCompositor {
    /// Last stage of layout. Taffy's saved box is always unscrolled, even
    /// when its cache skipped this subtree. Move just the drawing group.
    pub(super) fn finish_edit_layout(&mut self) {
        for i in 0..self.edit.appearance.len() {
            let mut row = self.edit.appearance[i];
            let node = row.target as i64;
            if !self.ui.valid(node) { continue; }
            if row.flags & 3 == 0 {
                self.surface_layout(row.base_revision, row.target, row.anchor, row.head, row.end, row.flags & 4 != 0);
                continue;
            }
            let Some(f) = self.edit.fields.get(&node) else { continue };
            if !self.ui.valid(f.text) { continue; }
            let wrapper = self.ui.parent(f.text);
            if wrapper == 0 { continue; }
            let focused = f.sid != 0 && !f.parked;
            let multiline = f.multiline;
            let sid = f.sid;
            let Some(state) = self.edit.snapshot(node) else { continue };
            match self.ui.caret_color(node) {
                // `caret-color: transparent`: no caret; the lines under marked text keep their colour.
                Some(own) if own & 255 == 0 => row.flags &= !1,
                Some(own) => row.anchor = own as f64,
                None => {}
            }
            let caret = self.field_layer(row, wrapper, focused, &state);
            let slot = self.ui.need(wrapper);
            let Some(t) = self.ui.taffy.nodes.get(slot as usize) else { continue };
            let mut b = t.bx;
            let gap = self.placeholder_gap(row, &state);
            let [_, border, _, left] = crate::ui::style::border_sides(self.ui.style(node));
            let right = self.ui.node_box(node)[2] as f32 - border;
            b[0] += self.placeholder_shift(node, b[0], gap, [left, right]);
            let f = self.edit.fields.get_mut(&node).unwrap();
            if !multiline {
                f.scroll_x = match (caret, f.geometry.as_ref()) {
                    // The caret of a placeholder is outside the text, which has moved for it already.
                    (Some(caret), Some(g)) if gap == 0. => {
                        let end = g.caret_rect(state.text.len() as u32, Affinity::Downstream).x;
                        // The caret stands in the right padding as far as there is one.
                        let room = b[2].min(right - b[0] - row.end as f32).max(0.);
                        f.scroll_x.max(caret.x - room).min(caret.x).min(end - room).max(0.)
                    }
                    _ => 0.,
                };
                b[0] -= f.scroll_x;
            }
            self.ui.write_box(slot, b);
            if multiline { self.show_caret(node, wrapper, caret); }
            if focused { self.publish_transform(sid, node, wrapper); }
        }
    }

    /// Scrolls a text area just as far as its caret takes. The first and the last line come with the padding beside them.
    fn show_caret(&mut self, node: i64, wrapper: i64, caret: Option<lapis_edit::Rect>) {
        let height = self.ui.node_box(node)[3];
        let now = caret.map(|c| (c, height));
        let f = self.edit.fields.get_mut(&node).unwrap();
        if f.seen == now { return; }
        f.seen = now;
        let Some(caret) = caret else { return };
        let s = self.ui.style(node);
        let border = crate::ui::style::border_sides(s);
        let (above, below) = (f64::from(s.pad_t), f64::from(s.pad_b));
        let view = height - f64::from(border[0] + border[2]);
        let top = self.ui.node_box(wrapper)[1] - f64::from(border[0]) + f64::from(caret.y);
        let bottom = top + f64::from(caret.h);
        let at = self.scroll_value(node as f64, 1.);
        // Upwards last: of a box lower than one line the top is seen.
        let to = at.max(bottom + below - view).min(top - above).max(0.);
        if (to - at).abs() > 0.01 { self.scroll_to(node as f64, 0., to, 2., false, false); }
    }

    pub(super) fn focus_surface(&mut self, sid: f64, active: bool) {
        self.surface_focus(sid, active);
        if active && self.edit.main.lock().editable(sid as u64).is_some_and(|(_, c)| !c.config().read_only) {
            let _scope = self.enter_host();
            lapis_host::text_edit::request_show();
        }
    }

    pub(super) fn surface_pointer(&mut self, row: crate::segments::protocol::EditCommand) -> bool {
        let node = row.target as i64;
        if !self.ui.valid(node) { return false; }
        let extend = row.flags & 2 != 0;
        let press = row.end as u32 == 0;
        if row.flags & 1 == 0 {
            let [x, y] = self.origin_of(node);
            let sid = row.base_revision as u64;
            let editable = {
                let mut main = self.edit.main.lock();
                main.press_comes(sid, row.anchor as f32, row.head as f32);
                press && main.editable(sid).is_some_and(|(_, c)| !c.config().read_only)
            };
            let ok = self.surface_select_at(row.base_revision, row.anchor - x as f64, row.head - y as f64, row.start, extend);
            if editable {
                let _scope = self.enter_host();
                lapis_host::text_edit::request_show();
            }
            return ok;
        }
        let Some(f) = self.edit.fields.get(&node) else { return false };
        let sid = f.sid;
        let wrapper = self.ui.parent(f.text);
        if sid == 0 || wrapper == 0 { return false; }
        let [x, y] = self.origin_of(wrapper);
        let Some(state) = self.edit.snapshot(node) else { return false };
        if press && !state.read_only {
            let _scope = self.enter_host();
            lapis_host::text_edit::request_show();
        }
        self.field_geometry(node, &state);
        let f = self.edit.fields.get_mut(&node).unwrap();
        let pos = f.geometry.as_ref().map_or(0, |g| g.closest_position(row.anchor as f32 - x, row.head as f32 - y).0);
        let (a, b) = match row.end as u32 {
            2 => { f.drag = None; return true; }
            1 => if let Some(a) = f.drag { (a, pos) } else { return false },
            _ if extend => { f.drag = Some(state.selection.anchor); (state.selection.anchor, pos) }
            _ if row.start >= 2. => {
                f.drag = None;
                if row.start >= 3. { seg::hard_line(&state.text, pos) } else { word_at(&state.text, pos) }
            }
            _ => { f.drag = Some(pos); (pos, pos) }
        };
        self.edit.send(Msg::SetSel(SetSel { sid, base_rev: row.base_revision as u64, sel: Selection::new(a, b), origin: Origin::Pointer }));
        true
    }
}

#[cfg(test)]
mod show_ticket_tests {
    use super::*;
    use crate::segments::protocol::{EditCommand, EditKind, OpenKind};

    #[test]
    fn focus_and_pointer_press_bump_show_ticket_only_for_editable_sessions() {
        let mut app = LapisCompositor::new();
        let ticket = |app: &LapisCompositor| {
            let _scope = app.enter_host();
            lapis_host::text_edit::show_ticket()
        };
        assert_eq!(ticket(&app), 0);

        // Plain editable <Input>: Open bumps once; pointer press (end == 0) bumps; drag (1) and up (2) do not.
        let field = app.ui.create_element(7);
        let wrapper = app.ui.create_element(1);
        let text = app.ui.create_text(utf16("hello"));
        app.ui.insert(field, wrapper, 0);
        app.ui.insert(wrapper, text, 0);
        app.root = field;
        app.edit.attach(field, text, false);
        let sid = app.edit_open(field as f64);
        assert!(sid > 0.0);
        assert_eq!(ticket(&app), 1);

        let ptr = |kind: f64| EditCommand { target: field as f64, flags: 1, base_revision: 0., end: kind, ..Default::default() };
        assert!(app.surface_pointer(ptr(0.)));
        assert_eq!(ticket(&app), 2);
        assert!(app.surface_pointer(ptr(1.)));
        assert!(app.surface_pointer(ptr(2.)));
        assert_eq!(ticket(&app), 2);

        // Read-only field does not bump show_ticket on pointer press or re-open.
        app.configure_field(field, 4, FilterSet::default()).unwrap();
        assert!(app.surface_pointer(ptr(0.)));
        assert_eq!(ticket(&app), 2);

        // Rich EditableSurfaceSession: editable Focus(true) and Pointer(kind == 0) bump; Focus(false) and read-only surface do not.
        let doc = app.ui.create_element(1);
        let p = app.ui.create_element(2);
        let leaf = app.ui.create_text(utf16("body"));
        app.ui.insert(doc, p, 0);
        app.ui.insert(p, leaf, 0);
        let doc_sid = app.surface_open(doc as f64, false);
        assert_eq!(ticket(&app), 2, "opening an unfocused surface does not raise the keyboard yet");
        app.apply_edits(vec![(EditKind::Focus, EditCommand { target: doc_sid, flags: 1, ..Default::default() }, String::new(), vec![])]).unwrap();
        assert_eq!(ticket(&app), 3);
        app.apply_edits(vec![(EditKind::Focus, EditCommand { target: doc_sid, flags: 0, ..Default::default() }, String::new(), vec![])]).unwrap();
        assert_eq!(ticket(&app), 3);
        app.apply_edits(vec![(EditKind::Focus, EditCommand { target: doc_sid, flags: 1, ..Default::default() }, String::new(), vec![])]).unwrap();
        assert_eq!(ticket(&app), 4);
        app.surface_pointer(EditCommand { target: doc as f64, flags: 0, base_revision: doc_sid, end: 0., ..Default::default() });
        assert_eq!(ticket(&app), 5);
        app.surface_pointer(EditCommand { target: doc as f64, flags: 0, base_revision: doc_sid, end: 1., ..Default::default() });
        assert_eq!(ticket(&app), 5);

        let ro_doc = app.ui.create_element(1);
        let ro_sid = app.surface_open(ro_doc as f64, true);
        app.apply_edits(vec![(EditKind::Focus, EditCommand { target: ro_sid, flags: OpenKind::Field as u32, ..Default::default() }, String::new(), vec![])]).unwrap();
        app.surface_pointer(EditCommand { target: ro_doc as f64, flags: 0, base_revision: ro_sid, end: 0., ..Default::default() });
        assert_eq!(ticket(&app), 5);
    }
}
