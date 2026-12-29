//! lapis's synchronous text input in miniature for host tests: a real lapis-edit `MainEditState` behind [`TextInputHandler`], shared by the Android and Windows IME
//! tests.
use lapis_edit::core::ClauseStyle;
use crate::session::{self, WindowHostEndpoint};
use crate::text_edit::{self, LithTextTraits, TextInputHandler};
use lapis_edit::clipboard::MemoryClipboard;
use lapis_edit::core::{EditCore, FieldConfig};
use lapis_edit::ios::Traits;
use lapis_edit::surface::{Effect, KeyInfo, Route, MainEditState};
use lapis_edit::platform::dom_events;
use lapis_edit::rich::{Intent, Leaf, Rules};
use std::sync::Arc;
use parking_lot::Mutex;

pub(crate) fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

pub(crate) fn host_traits(tr: &Traits) -> LithTextTraits {
    LithTextTraits {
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

/// lapis's synchronous text input in miniature: a lapis-edit `MainEditState` holding the session's `EditCore`, its platform effects run
/// after the lock (as `SurfaceTextInput` does), the keyboard traits from the field's attributes.
pub(crate) struct Real {
    t0: Mutex<MainEditState>,
    clipboard: Mutex<MemoryClipboard>,
}

impl Real {
    pub(crate) fn new(text: &str, attrs: &[(&str, &str)], multiline: bool) -> Arc<Real> {
        let traits = Traits::from_attrs(attrs, multiline);
        let mut core = EditCore::new(FieldConfig { multiline, secure: traits.secure, read_only: false });
        core.set_value(&utf16(text));
        let mut t0 = MainEditState::default();
        let sid = t0.platform.open(core);
        t0.activate(sid);
        t0.set_traits(sid, traits);
        t0.surface.take_effects();
        Arc::new(Real { t0: Mutex::new(t0), clipboard: Mutex::default() })
    }
    /// A document of one leaf (1), whose text belongs to its editor.
    pub(crate) fn document(text: &str) -> Arc<Real> {
        Self::paragraphs(&[text])
    }
    /// A document of paragraphs, each of one leaf (1, 2, …).
    pub(crate) fn paragraphs(texts: &[&str]) -> Arc<Real> {
        let mut t0 = MainEditState::default();
        let leaf = |(i, text): (i64, &&str)| Leaf { id: i, block: i, text: Some(utf16(text)), line_break: false };
        let sid = t0.open_surface((1..).zip(texts).map(leaf).collect(), Rules { ssot: true, ..Default::default() }).unwrap();
        t0.activate(sid);
        t0.surface.take_effects();
        Arc::new(Real { t0: Mutex::new(t0), clipboard: Mutex::default() })
    }
    /// What a document tells its editor.
    pub(crate) fn intents(&self) -> Vec<Intent> {
        self.write(|t| {
            let sid = t.surface.active;
            let (s, c) = t.editable(sid).unwrap();
            s.poll(c).map_or(vec![], |b| b.intents.into_iter().map(|(_, i)| i).collect())
        })
    }
    pub(crate) fn read<R>(&self, f: impl FnOnce(&MainEditState) -> R) -> R {
        f(&self.t0.lock())
    }
    pub(crate) fn write<R>(&self, f: impl FnOnce(&mut MainEditState) -> R) -> R {
        let (r, effects) = {
            let mut t = self.t0.lock();
            let r = f(&mut t);
            (r, t.surface.take_effects())
        };
        for e in effects {
            match e {
                Effect::InvalidateCoordinates => text_edit::invalidate_character_coordinates(),
                Effect::DiscardMarkedText => text_edit::discard_marked_text(),
            }
        }
        r
    }
    pub(crate) fn text(&self) -> String {
        self.read(|t| t.platform.core(t.surface.active).map(|c| c.text_string()).unwrap_or_default())
    }
    pub(crate) fn sel(&self) -> (u32, u32) {
        self.read(|t| t.platform.core(t.surface.active).map(|c| (c.selection().start(), c.selection().end())).unwrap())
    }
    /// The selection from its anchor to its focus.
    pub(crate) fn directed(&self) -> (u32, u32) {
        self.read(|t| t.platform.core(t.surface.active).map(|c| (c.selection().anchor, c.selection().focus)).unwrap())
    }
    /// The DOM events of the batches T0 queued for T1 (the edit delta queue TS polls).
    pub(crate) fn events(&self) -> Vec<String> {
        self.write(|t| {
            let mut out = vec![];
            while let Some(b) = t.platform.poll() {
                for op in &b.ops {
                    out.extend(dom_events(op, ""));
                }
            }
            out
        })
    }
    /// A monospace layout of the current text (10 points per unit, 20-point lines).
    pub(crate) fn layout(&self) {
        self.write(|t| {
            let sid = t.surface.active;
            let c = t.platform.core_mut(sid).unwrap();
            let mut g = lapis_edit::geometry::monospace(&c.text(), 10.0, 20.0, &[]);
            g.text_rev = c.rev();
            c.set_geometry(Arc::new(g));
        });
    }
    pub(crate) fn set_read_only(&self) {
        self.write(|t| {
            let sid = t.surface.active;
            let c = t.platform.core_mut(sid).unwrap();
            c.set_config(FieldConfig { read_only: true, ..*c.config() });
        });
    }
}

impl TextInputHandler for Real {
    fn active(&self) -> u32 {
        self.read(|t| t.active())
    }
    fn has_marked_text(&self) -> bool {
        self.read(|t| t.has_marked_text())
    }
    fn marked_range(&self) -> (u64, u64) {
        self.read(|t| t.marked_range())
    }
    fn selected_range(&self) -> (u64, u64) {
        self.read(|t| t.selected_range())
    }
    fn text_len(&self) -> u64 {
        self.read(|t| t.text_len())
    }
    fn substring(&self, loc: u64, len: u64) -> Option<(Vec<u16>, (u64, u64))> {
        self.read(|t| t.attributed_substring(loc, len))
    }
    fn set_marked_text(&self, text: &[u16], sel: (u64, u64), repl: (u64, u64)) {
        self.write(|t| t.set_marked_text(text, sel.0, sel.1, repl.0, repl.1));
    }
    fn insert_text(&self, text: &[u16], repl: (u64, u64)) {
        self.write(|t| t.insert_text(text, repl.0, repl.1));
    }
    fn set_marked_clauses(&self, text: &[u16], sel: (u64, u64), repl: (u64, u64), clauses: &[(u32, u32, ClauseStyle)]) {
        self.write(|t| t.set_marked_text_clauses(text, sel, repl, clauses));
    }
    #[cfg(any(windows, target_os = "linux"))]
    fn replace_preedit(&self, start: u32, end: u32, text: &[u16]) {
        self.write(|t| t.replace_preedit(start, end, text));
    }
    #[cfg(windows)]
    fn style_preedit(&self, clauses: &[(u32, u32, ClauseStyle)]) {
        self.write(|t| t.style_preedit(clauses));
    }
    #[cfg(windows)]
    fn resize_preedit(&self, start: u32, end: u32) -> bool {
        self.write(|t| t.resize_preedit(start, end))
    }
    fn unmark_text(&self) {
        self.write(|t| t.unmark_text());
    }
    fn take_typed(&self) -> bool {
        self.write(|t| { let sid = t.surface.active; t.editable(sid).is_some_and(|(s, _)| s.take_typed()) })
    }
    fn take_unsettled(&self) -> bool {
        self.write(|t| { let sid = t.surface.active; t.editable(sid).is_some_and(|(s, _)| s.take_unsettled()) })
    }
    fn finish_composing(&self) {
        self.write(|t| t.finish_composing());
    }
    fn key_edit(&self, intent: lapis_edit::keymap::EditIntent, text: &[u16], in_text: bool) -> bool {
        let mut cb = self.clipboard.lock();
        self.write(|t| t.key_edit(intent, text, in_text, Some(&mut *cb)))
    }
    fn set_selected_range(&self, anchor: u64, focus: u64) -> bool {
        self.write(|t| t.set_selected_range(anchor as u32, focus as u32))
    }
    fn mark_existing(&self, loc: u64, len: u64) -> bool {
        self.write(|t| t.mark_existing(loc as u32, (loc + len) as u32))
    }
    fn delete_surrounding(&self, before: u64, after: u64) -> bool {
        self.write(|t| t.delete_surrounding(before as u32, after as u32))
    }
    fn intent(&self, intent: Option<lapis_edit::keymap::EditIntent>) -> bool {
        let mut cb = self.clipboard.lock();
        self.write(|t| t.apply_command(intent.and_then(|i| i.command()), Some(&mut *cb)))
    }
    fn first_rect(&self, loc: u64, len: u64) -> Option<([f64; 4], (u64, u64))> {
        self.read(|t| t.first_rect(loc, len)).map(|(r, a)| ([r.x as f64, r.y as f64, r.w as f64, r.h as f64], a))
    }
    fn character_index(&self, x: f64, y: f64) -> u64 {
        self.read(|t| t.character_index_for_point(x as f32, y as f32))
    }
    fn visible_rect(&self) -> Option<[f64; 4]> {
        None
    }
    fn caret_rect(&self) -> Option<[f64; 4]> {
        self.read(|t| t.caret_rect()).map(|r| [r.x as f64, r.y as f64, r.w as f64, r.h as f64])
    }
    fn route(&self, flags: u32, base: u32, after_ts: bool) -> u32 {
        use crate::text_edit::*;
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
        match self.read(|t| if after_ts { t.route_after_ts(&k) } else { t.route(&k) }) {
            Route::Ts => ROUTE_TS,
            Route::Ime => ROUTE_IME,
            Route::AskTs => ROUTE_ASK_TS,
            Route::Command(sel) => ROUTE_COMMAND + COMMANDS.iter().position(|c| *c == sel).expect("shortcut in command table") as u32,
        }
    }
    fn begin_key(&self) {
        self.write(|t| t.begin_key());
    }
    fn end_key(&self) -> u32 {
        self.write(|t| t.end_key())
    }
    fn menu_state(&self) -> u32 {
        self.read(|t| t.menu_state(false))
    }
    fn window_key(&self, _: bool) {}
    fn take_key_reply(&self) -> Option<(u64, bool)> {
        self.write(|t| t.surface.replies.pop_front())
    }
    fn traits(&self) -> Option<LithTextTraits> {
        self.read(|t| (t.active() != 0).then(|| t.active_traits().map(host_traits)).flatten())
    }
    fn selection_backward(&self) -> bool {
        self.read(|t| t.platform.core(t.surface.active).is_some_and(|c| c.selection().focus < c.selection().anchor))
    }
    fn text_revision(&self) -> u64 {
        self.read(|t| t.platform.core(t.surface.active).map_or(0, |c| c.rev()))
    }
    fn active_session(&self) -> u64 {
        self.read(|t| t.surface.active)
    }
}

/// `f` inside a fresh session whose synchronous input handler is `real`.
pub(crate) fn in_session<R>(real: &Arc<Real>, f: impl FnOnce(&Arc<WindowHostEndpoint>) -> R) -> R {
    let session = Arc::new(WindowHostEndpoint::default());
    session::with(&session, || {
        text_edit::set_handler(Some(real.clone()));
        f(&session)
    })
}

#[test]
fn nested_surfaces_isolate_composition_password_and_pending_geometry() {
    use text_edit::{handler, publish_slot, slot, Candidate, LithEditSlot, NOT_FOUND};
    let a = Real::new("", &[], false);
    let b = Real::new("", &[("type", "password")], false);
    let selection = (NOT_FOUND, 0);
    in_session(&a, |first| {
        let pending = Candidate::begin();
        handler().unwrap().set_marked_text(&utf16("nihao"), (5, 0), selection);
        publish_slot(LithEditSlot { sid: a.active_session(), tx: 11., ..Default::default() });
        in_session(&b, |_| {
            assert_eq!(slot(), LithEditSlot::default());
            let h = handler().unwrap();
            assert_ne!(h.traits().unwrap().flags & 1, 0);
            h.insert_text(&utf16("secret"), selection);
            publish_slot(LithEditSlot { sid: b.active_session(), tx: 22., ..Default::default() });
            session::with(first, || {
                assert_eq!(slot().tx, 11.);
                assert_eq!(a.text(), "nihao");
                assert_eq!(handler().unwrap().marked_range(), (0, 5));
                handler().unwrap().insert_text(&utf16("你好"), selection);
            });
            assert_eq!(slot().tx, 22.);
            assert_eq!(b.text(), "secret");
            assert!(!h.has_marked_text());
            b.write(|t| t.deactivate(t.surface.active));
            assert_eq!(h.active(), 0);
        });
        pending.submit();
        assert_eq!(slot().tx, 11.);
        assert_eq!(a.text(), "你好");
        assert!(!a.has_marked_text());
        assert_eq!(a.active(), 1);
    });
}
