//! The text input handler of a window: it edits the state that `crates/lapis` shares with it. Never hold the state across a platform
//! call.
use super::TextInputHandler;
use lapis_edit::clipboard::Clipboard;
#[cfg(any(windows, target_os = "macos", test))]
use lapis_edit::core::ClauseStyle;
use lapis_edit::keymap::{self, Command, Outcome};
use lapis_edit::surface::{Effect, KeyInfo, MainEditState, News, Route};
use parking_lot::{Mutex, MutexGuard};
use std::sync::Arc;

/// Run platform calls after the lock is released.
pub fn run_effects(effects: Vec<Effect>) {
    for e in effects {
        match e {
            Effect::InvalidateCoordinates => super::invalidate_character_coordinates(),
            Effect::DiscardMarkedText => super::discard_marked_text(),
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
        if cmd == Some(&Command::Paste) { cb.read = super::pasteboard_read(); }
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
                    let accepted = super::pasteboard_write(&text);
                    t = main.lock();
                    cb.cut = Some(accepted && sid.unwrap_or(t.surface.active) == id
                        && t.platform.core(id).is_some_and(|c| (c.rev(), c.selection()) == target));
                }
            }
        }
        let news = t.news();
        let out = apply(&mut t, &mut cb);
        let effects = t.surface.take_effects();
        tell(t, news);
        run_effects(effects);
        if let Some(text) = cb.wrote { super::pasteboard_write(&text); }
        out
    }
}

/// Runs an edit command on the session `sid` with the clipboard of the system. The caller runs the effects.
pub fn system_command(main: &Mutex<MainEditState>, sid: u64, cmd: &Command) -> (Outcome, Vec<Effect>) {
    SystemClipboard::run(main, Some(sid), Some(cmd), |t, cb| t.dispatch(|platform| platform.command_with(sid, cmd, cb)))
}

/// Every write of a platform to the text goes through here. It may be no input event (a candidate that is clicked, dictation, a
/// menu), and a window at rest looks for nothing by itself: a change that TS has to hear of asks for a frame.
pub fn change<R>(main: &Mutex<MainEditState>, f: impl FnOnce(&mut MainEditState) -> R) -> R {
    let mut t = main.lock();
    let before = t.news();
    let r = f(&mut t);
    tell(t, before);
    r
}

/// Unlocks the state and asks for a frame if there is news since `before`. Not inlined: every method that writes would have a copy.
#[inline(never)]
fn tell(t: MutexGuard<'_, MainEditState>, before: News) {
    let heard = t.news() == before;
    drop(t);
    if !heard { crate::session::current().wake(); }
}

/// The text input of a window that is no iOS session view: the input methods of every other platform edit the active field or
/// document through it, on Platform Main.
pub struct SurfaceTextInput {
    pub main: Arc<Mutex<MainEditState>>,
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
            return super::paste(sid, move |read| input.write(|t| {
                t.surface.active == sid && apply(t, &mut SystemClipboard { read, ..Default::default() }, &[])
            }));
        }
        SystemClipboard::run(&self.main, None, cmd.as_ref(), |t, cb| apply(t, cb, text))
    }
    pub fn read<R>(&self, f: impl FnOnce(&MainEditState) -> R) -> R {
        f(&self.main.lock())
    }
    pub fn write<R>(&self, f: impl FnOnce(&mut MainEditState) -> R) -> R {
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
        None => (*crate::NAMED_KEYS.get(id.wrapping_sub(0x110000) as usize)?).to_owned(),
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
impl TextInputHandler for SurfaceTextInput {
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
    fn tsf_write(&self, sid: u64, before: &[u16], a: u32, b: u32, edit: super::TsfEdit<'_>) -> bool {
        use super::TsfEdit;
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
    #[cfg(any(windows, target_os = "macos", test))]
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
        use super::*;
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
        let has = super::pasteboard_has_text();
        self.read(|t| t.menu_state(has))
    }
    fn window_key(&self, key: bool) {
        self.write(|t| t.surface.window_key = key);
        crate::session::current().set_window_key(key);
    }
    fn take_key_reply(&self) -> Option<(u64, bool)> {
        self.write(|t| t.surface.replies.pop_front())
    }
    fn traits(&self) -> Option<super::LithTextTraits> {
        self.read(|t| (t.active() != 0).then(|| t.active_traits().map(host_traits)).flatten())
    }
    #[cfg(any(windows, test))]
    fn selection_backward(&self) -> bool {
        self.read(|t| t.platform.core(t.surface.active).is_some_and(|c| c.selection().focus < c.selection().anchor))
    }
    #[cfg(any(windows, target_os = "android", test))]
    fn text_revision(&self) -> u64 {
        self.read(|t| t.platform.core(t.surface.active).map_or(0, |c| c.rev()))
    }
    fn active_session(&self) -> u64 {
        self.read(|t| t.surface.active)
    }
}

/// Keyboard traits → lapis-host's C shape (shared by the iOS session view and Android's `EditorInfo`).
pub fn host_traits(tr: &lapis_edit::ios::Traits) -> super::LithTextTraits {
    super::LithTextTraits {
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
