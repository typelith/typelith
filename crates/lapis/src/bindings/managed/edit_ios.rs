//! iOS host of text editing: the `UITextInput` methods of the UIKit session view (`LapisIOSEditView`) go through
//! lapis-host's Rust interface (`IosTextInputHandler`) to [`IosTextInput`], reading and writing the [`MainEditState`] behind one lock on Platform Main (lapis-edit `ios`).
//!
//! On iOS Platform Main and the UI worker (T1) are two threads: T1 → Main messages are not applied on T1 but go into Main's inbox, and a pump is scheduled on the main thread
//! through the platform interface ([`schedule`]); the pump delivers them wrapped in `inputDelegate` will/did. The lock is never held across a UIKit call: UIKit may re-enter in will (dictation),
//! and clipboard writes and view effects run after the lock is released.
use lapis_edit::core::ClauseStyle;
use lapis_edit::clipboard::Clipboard;
use lapis_edit::geometry::Rect;
use lapis_edit::ios::{self, IosEffect, LayoutDir, Notify, Slot, UiKit};
use lapis_edit::surface::MainEditState;
use lapis_edit::selection::Affinity;
use lapis_host::text_edit::{self as te, LithTextTraits, IOS_POS_INVALID};
use std::cell::RefCell;
use std::sync::Arc;
use parking_lot::Mutex;


fn rect4(r: Rect) -> [f64; 4] {
    [r.x as f64, r.y as f64, r.w as f64, r.h as f64]
}

/// After the UI worker changed Main's inbox or views: schedule the pump on the main thread if needed (once per round).
pub(crate) fn schedule(main: &Mutex<MainEditState>) {
    let want = main.lock().ios.want_pump();
    if want {
        te::ios_schedule_pump();
    }
}

/// Encoding of view effects (op / arg of `IosPlatform::effect`).
fn effect_code(e: &IosEffect) -> (u64, u32, u32) {
    match *e {
        IosEffect::Open { sid, kind } => (sid, 1, kind.code()),
        IosEffect::Focus { sid } => (sid, 2, 0),
        IosEffect::Close { sid, after_keyboard } => (sid, 3, u32::from(after_keyboard)),
        IosEffect::Traits { sid } => (sid, 4, 0),
        IosEffect::MarkedChanged { sid } => (sid, 5, 0),
        IosEffect::Return { sid } => (sid, 6, 0),
    }
}

/// Calls into the UIKit view, outside the lock.
struct PlatformKit;

impl UiKit for PlatformKit {
    fn notify(&self, sid: u64, n: Notify) {
        te::ios_notify(sid, n.code());
    }
    fn effect(&self, e: &IosEffect) {
        let (sid, op, arg) = effect_code(e);
        te::ios_effect(sid, op, arg);
    }
}

/// For clipboard commands from TS inside the pump: on iOS a programmatic paste does not read the system clipboard (only the system's paste entry reads it,
/// which avoids the "Allow Paste" prompt); writes run after the lock is released.
#[derive(Default)]
struct DeferredPasteboard {
    wrote: RefCell<Option<Vec<u16>>>,
    read: Option<Vec<u16>>,
}

impl Clipboard for DeferredPasteboard {
    fn read_text(&mut self) -> Option<Vec<u16>> {
        self.read.take()
    }
    fn write_text(&mut self, text: &[u16]) -> bool {
        *self.wrote.borrow_mut() = Some(text.to_vec());
        true // UIKit's void callback runs after the lock is released.
    }
}

impl DeferredPasteboard {
    fn finish(self) {
        if let Some(t) = self.wrote.into_inner() {
            te::pasteboard_write(&t);
        }
    }
}

/// Safe implementation of iOS `UITextInput` (called through lapis-host, on Platform Main).
pub(crate) struct IosTextInput {
    pub(crate) main: Arc<Mutex<MainEditState>>,
}

impl IosTextInput {
    fn read<R>(&self, f: impl FnOnce(&MainEditState) -> R) -> R {
        f(&self.main.lock())
    }
    /// A system-initiated change: afterwards run this round's view effects outside the lock (caret workaround on composition change, single-line Enter).
    fn write<R>(&self, f: impl FnOnce(&mut MainEditState) -> R) -> R {
        let (r, effects) = super::edit::change(&self.main, |t| { let r = f(t); (r, t.ios.take_effects()) });
        for e in &effects {
            PlatformKit.effect(e);
        }
        r
    }
}

fn dir(v: i64) -> Option<LayoutDir> {
    LayoutDir::from_uikit(v)
}

fn opt_pos(p: Option<u32>) -> i64 {
    p.map_or(IOS_POS_INVALID, i64::from)
}

impl te::IosTextInputHandler for IosTextInput {
    fn active(&self) -> u64 {
        self.read(|t| t.surface.active)
    }
    fn snapshot(&self, sid: u64) -> Option<te::LithEditSnapshot> {
        self.read(|t| t.ios_snapshot(sid)).map(|s| {
            let (ms, me) = s.marked.map_or((-1, -1), |(a, b)| (i64::from(a), i64::from(b)));
            te::LithEditSnapshot {
                version: 1, size: std::mem::size_of::<te::LithEditSnapshot>() as u32, revision: s.revision,
                length: s.len.into(), selection_start: s.sel_start.into(), selection_end: s.sel_end.into(),
                marked_start: ms, marked_end: me, affinity: s.affinity.code().into(),
                kind: s.kind.map_or(0, |k| k.code().into()), read_only: s.read_only.into(),
            }
        })
    }
    edit_forward!(text_in_range(sid: u64, s: i64, e: i64) -> Option<Vec<u16>> => read.ios_text_in_range);
    fn take_typed(&self, sid: u64) -> bool {
        self.write(|t| t.editable(sid).is_some_and(|(s, _)| s.take_typed()))
    }
    fn has_typed(&self, sid: u64) -> bool {
        self.write(|t| t.editable(sid).is_some_and(|(s, _)| s.has_typed()))
    }
    fn keep_range(&self, sid: u64, s: i64, e: i64, first: bool) -> bool {
        self.write(|t| t.keep_range(sid, s, e, first))
    }
    fn select_kept(&self, sid: u64, affinity: u32) {
        self.write(|t| t.select_kept(sid, Affinity::from_code(affinity)));
    }
    fn take_unsettled(&self, sid: u64) -> bool {
        self.write(|t| t.editable(sid).is_some_and(|(s, _)| s.take_unsettled()))
    }
    edit_forward!(insert_text(sid: u64, text: &[u16]) => write.ios_insert_text);
    edit_forward!(delete_backward(sid: u64) => write.ios_delete_backward);
    edit_forward!(replace(sid: u64, s: i64, e: i64, text: &[u16]) => write.ios_replace);
    fn set_selected_range(&self, sid: u64, s: i64, e: i64, affinity: u32) {
        self.write(|t| t.ios_set_selected_range(sid, s, e, Affinity::from_code(affinity)));
    }
    fn set_marked_text(&self, sid: u64, text: &[u16], sel_loc: u64, sel_len: u64, clauses: &[(u32, u32, ClauseStyle)]) {
        self.write(|t| t.ios_set_marked_text(sid, text, sel_loc, sel_len, clauses));
    }
    edit_forward!(unmark_text(sid: u64) => write.ios_unmark_text);
    edit_forward!(set_text(sid: u64, text: &[u16]) => write.ios_set_text);
    edit_forward!(navigation(sid: u64, key: &str, mods: u32) -> bool => write.ios_navigation);
    edit_forward!(should_change_text(sid: u64, text: &[u16]) -> bool => write.ios_should_change_text);
    edit_forward!(rtl(sid: u64, pos: i64) -> bool => read.ios_rtl);
    fn position(&self, sid: u64, pos: i64, d: i64, offset: i64) -> i64 {
        self.read(|t| match dir(d) {
            _ if d < 0 => opt_pos(t.ios_position_from(sid, pos, offset)),
            Some(d) => opt_pos(t.ios_position_in_direction(sid, pos, d, offset)),
            None => IOS_POS_INVALID,
        })
    }
    fn position_within(&self, sid: u64, s: i64, e: i64, d: i64) -> i64 {
        self.read(|t| dir(d).and_then(|d| t.ios_position_within(sid, s, e, d))).map_or(IOS_POS_INVALID, i64::from)
    }
    fn extend(&self, sid: u64, pos: i64, d: i64) -> Option<(i64, i64)> {
        self.read(|t| dir(d).and_then(|d| t.ios_character_range_by_extending(sid, pos, d))).map(|r| (i64::from(r.start), i64::from(r.end)))
    }
    fn first_rect(&self, sid: u64, s: i64, e: i64) -> Option<[f64; 4]> {
        self.read(|t| t.ios_first_rect(sid, s, e)).map(rect4)
    }
    fn caret_rect(&self, sid: u64, pos: i64) -> Option<[f64; 4]> {
        self.read(|t| t.ios_caret_rect(sid, pos)).map(rect4)
    }
    fn selection_rects(&self, sid: u64, s: i64, e: i64) -> Vec<[f64; 6]> {
        self.read(|t| t.ios_selection_rects(sid, s, e))
            .into_iter()
            .map(|r| {
                let flags = u8::from(r.contains_start) | (u8::from(r.contains_end) << 1);
                let [x, y, w, h] = rect4(r.rect);
                [x, y, w, h, f64::from(flags), f64::from(r.writing_direction)]
            })
            .collect()
    }
    fn closest(&self, sid: u64, x: f64, y: f64, within: Option<(i64, i64)>) -> Option<(i64, u32)> {
        self.read(|t| t.ios_closest_position(sid, x as f32, y as f32, within)).map(|p| (i64::from(p.offset), p.affinity.code()))
    }
    fn character_range_at(&self, sid: u64, x: f64, y: f64) -> Option<(i64, i64)> {
        self.read(|t| t.ios_character_range_at(sid, x as f32, y as f32)).map(|r| (i64::from(r.start), i64::from(r.end)))
    }
    fn hit(&self, sid: u64, x: f64, y: f64) -> bool {
        self.read(|t| t.ios_hit(sid, x as f32, y as f32))
    }
    edit_forward!(can_perform(sid: u64, action: &str, has_strings: bool) -> bool => read.ios_can_perform);
    fn perform(&self, sid: u64, action: &str, paste: Option<Vec<u16>>) -> bool {
        if action == "paste:" && paste.is_none() {
            return false;
        }
        let mut cb = DeferredPasteboard { read: paste, ..Default::default() };
        let done = self.write(|t| t.ios_perform(sid, action, &mut cb));
        cb.finish();
        done
    }
    edit_forward!(can_become_first_responder(sid: u64) -> bool => read.ios_can_become_first_responder);
    edit_forward!(resigned(sid: u64) => write.ios_resigned);
    fn traits(&self, sid: u64) -> Option<LithTextTraits> {
        self.read(|t| t.ios_traits(sid).map(super::edit::host_traits))
    }
    fn password_rules(&self, sid: u64) -> Vec<u16> {
        self.read(|t| t.ios_traits(sid).map(|tr| tr.password_rules.encode_utf16().collect()).unwrap_or_default())
    }
    fn pump(&self) {
        let mut cb = DeferredPasteboard::default();
        let news = self.main.lock().news();
        let again = ios::pump(&self.main, &PlatformKit, &mut cb);
        // TS sent it in a frame that is over by now.
        if self.main.lock().news() != news { lapis_host::session::current().wake(); }
        cb.finish();
        if again {
            te::ios_schedule_pump();
        }
    }
    fn layout(&self, s: &te::LithEditSlot) -> Option<[f64; 13]> {
        let [x, y, w, h] = s.extent.map(|x| x as f32);
        let l = ios::layout_for_slot(&slot(s), Rect::new(x, y, w, h));
        let [cx, cy, cw, ch] = rect4(l.container);
        let [_, _, vw, vh] = rect4(l.view);
        let values = [cx, cy, cw, ch, s.extent[0], s.extent[1], vw, vh, l.offset.0 as f64,
            l.offset.1 as f64, l.scale.0 as f64, l.scale.1 as f64, f64::from(u8::from(l.hidden))];
        values.iter().all(|v| v.is_finite()).then_some(values)
    }

    fn accept(&self, s: &te::LithEditSlot) -> bool {
        self.main.lock().ios_accept(s.sid, s.revision, s.layout_seq, slot(s))
    }
}

fn slot(s: &te::LithEditSlot) -> Slot {
    Slot {
        seq: s.seq, group: s.group, visible: s.visible != 0,
        a: s.a as f32, d: s.d as f32, tx: s.tx as f32, ty: s.ty as f32,
        clip: Rect::new(s.clip[0] as f32, s.clip[1] as f32, s.clip[2] as f32, s.clip[3] as f32),
        caret: Rect::new(s.caret[0] as f32, s.caret[1] as f32, s.caret[2] as f32, s.caret[3] as f32),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lapis_edit::core::EditCore;
    use lapis_edit::ios::{Traits, ViewKind};
    use lapis_edit::protocol::Rewrite;
    use lapis_edit::platform::Msg;
    use lapis_edit::utf16;
    use lapis_host::text_edit::IosTextInputHandler;

    /// ED-10: the frame that shows a focused document places the system's view over it, also when only the focus or the
    /// selection changed since the last layout.
    #[test]
    fn a_document_has_a_place_for_the_system_view() {
        use crate::compositor::editable::{Root, Surfaces};
        use crate::edit_layer::EditLayers;
        use crate::wire::{EditLayerFlag, EditLayerRec};
        use lapis_edit::{geometry::monospace, rich::Leaf};
        let mut t = MainEditState::new();
        let leaves = [1, 2].map(|id| Leaf { id, block: id, text: Some(utf16("ab")), line_break: false }).to_vec();
        let sid = t.open_surface(leaves, Default::default()).unwrap();
        let (s, c) = t.editable(sid).unwrap();
        s.layout(c, monospace(&c.text(), 8., 20., &[]));
        let main = Arc::new(Mutex::new(t));
        let h = IosTextInput { main: main.clone() };
        let mut surfaces = Surfaces { main: Some(main.clone()), ..Default::default() };
        surfaces.roots.insert(sid, Root { group: 10, layer: EditLayerRec { caretW: 1., ..Default::default() }, ..Default::default() });
        let mut layers = EditLayers::default();
        let mut frame = 0;
        let mut draw = |clip: [i32; 4]| {
            frame += 1;
            for p in surfaces.sample(frame) {
                if p.layer.flags & EditLayerFlag::Focused != 0 {
                    assert_eq!(p.layer.flags & (EditLayerFlag::Caret | EditLayerFlag::Blink), 0, "the system draws the caret");
                    assert_eq!(p.layer.nsel, 0, "and the selection");
                }
                layers.set(1, &p.layer, &p.rects, 0.);
            }
            layers.begin_frame();
            layers.publish(1, 100., 50., 2., 2., clip, 2.);
            layers.end_frame();
            te::slot()
        };
        let window = [0, 0, 400, 400];
        lapis_host::session::with(&Arc::new(lapis_host::session::WindowHostEndpoint::default()), || {
            assert_eq!(draw(window).sid, 0, "nothing has the focus");
            {
                let mut t = main.lock();
                t.activate(sid);
                t.ios_open(sid, ViewKind::Editable, Traits::default());
            }
            let s = draw(window);
            assert_eq!((s.sid, s.group, s.visible, s.extent), (sid, 10, 1, [0., 0., 16., 40.]));
            assert!(h.accept(&s));
            assert_eq!(h.layout(&s).unwrap()[12], 0., "shown");
            assert_eq!(h.caret_rect(sid, 4).unwrap()[..2], [7., 20.]);
            // A long press selects a word: the text and its layout are the same.
            h.set_selected_range(sid, 3, 5, 1);
            let selected = draw(window);
            assert!(selected.revision > s.revision && selected.layout_seq == s.layout_seq);
            assert!(h.accept(&selected));
            // Scrolled out of sight.
            assert_eq!(draw([0, 0, 0, 0]).visible, 0);
            // The focus goes to nothing.
            {
                let mut t = main.lock();
                t.deactivate(sid);
                t.ios_close(sid, false);
            }
            assert_eq!(draw(window).sid, 0);
        });
    }

    #[test]
    fn dsk4_present_only_matching_geometry_and_revision() {
        let mut t = MainEditState::new();
        let sid = t.platform.open_main(EditCore::default());
        t.ios_open(sid, ViewKind::Editable, Traits::default());
        let before = t.platform.snapshot(sid).unwrap();
        t.ios_insert_text(sid, &utf16("abc"));
        let after = t.platform.snapshot(sid).unwrap();
        assert_eq!((&*before.text, &*after.text), (&[][..], &utf16("abc")[..]));
        let mut g = lapis_edit::geometry::monospace(&after.text, 10., 20., &[]);
        g.text_rev = after.rev;
        g.layout_seq = 7;
        g.content.x = 2.;
        t.ios.prepared = Some(ios::EditPresentation { sid, group: 10, geometry: Arc::new(g) });
        let h = IosTextInput { main: Arc::new(Mutex::new(t)) };
        let s = te::LithEditSlot {
            sid, group: 10, seq: 23, revision: after.rev, layout_seq: 7, visible: 1,
            a: 2., d: 2., tx: 5., ty: 10., extent: [2., 0., 30., 20.],
            clip: [10., 10., 50., 20.], ..Default::default()
        };
        let layout = h.layout(&s).unwrap();
        assert_eq!(layout, [10., 10., 50., 20., 2., 0., 60., 40., 1., 0., 2., 2., 0.]);
        assert!(!h.accept(&te::LithEditSlot { layout_seq: 8, ..s }));
        assert!(!h.accept(&te::LithEditSlot { group: 11, ..s }));
        assert!(!h.accept(&te::LithEditSlot { sid: sid + 1, ..s }));
        assert_eq!(h.main.lock().ios.slot.seq, 0);
        assert!(h.accept(&s));
        assert_eq!(h.caret_rect(sid, 2).unwrap()[0], 21.);
        h.set_selected_range(sid, 0, 0, 1);
        assert_eq!(h.snapshot(sid).unwrap().revision, after.rev);
        assert_eq!(h.layout(&s), Some(layout));
        assert!(!h.accept(&te::LithEditSlot { seq: 24, ..s }));
        assert_eq!(h.main.lock().ios.slot.seq, 23);
        assert!(h.main.lock().platform.snapshot(sid).unwrap().rev > after.rev);
    }

    /// The system draws the caret of a field, so a window at rest has no frame of its own that would bring a change to TS.
    #[test]
    fn a_change_of_the_text_by_the_system_asks_a_window_at_rest_for_a_frame() {
        let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
        lapis_host::session::with(&session, || {
            let main = Arc::new(Mutex::new(MainEditState::new()));
            let open = |kind| {
                let mut t = main.lock();
                let sid = t.platform.open_main(EditCore::default());
                t.ios_open(sid, kind, Traits::default());
                sid
            };
            let (sid, resident) = (open(ViewKind::Editable), open(ViewKind::Resident));
            main.lock().activate(sid);
            let h = IosTextInput { main: main.clone() };
            let asked = |what: &str, n: usize, f: &dyn Fn()| {
                session.take_frame_request();
                f();
                assert_eq!(usize::from(session.take_frame_request()), n, "{what}");
            };
            asked("typed", 1, &|| h.insert_text(sid, &utf16("abc")));
            asked("deleted", 1, &|| h.delete_backward(sid));
            asked("marked", 1, &|| h.set_marked_text(sid, &utf16("ni"), 2, 0, &[]));
            asked("unmarked", 1, &|| h.unmark_text(sid));
            asked("a handle was dragged", 1, &|| h.set_selected_range(sid, 0, 2, 1));
            asked("a menu: cut", 1, &|| assert!(h.perform(sid, "cut:", None)));
            asked("a menu: paste", 1, &|| assert!(h.perform(sid, "paste:", Some(utf16("xy")))));
            asked("filled in without the keyboard", 1, &|| h.insert_text(resident, &utf16("secret")));
            asked("the keyboard was dismissed", 1, &|| h.resigned(sid));
            let program = |msg: Msg| { main.lock().ios.enqueue(msg); h.pump(); };
            let rev = || main.lock().platform.core(sid).unwrap().rev();
            asked("the program's text", 1, &|| program(Msg::Rewrite(Rewrite { sid, base_rev: rev(), range: 0..1, text: utf16("H"), sel: None, force: false })));
            asked("the program's command", 1, &|| program(Msg::Command { sid, cmd: lapis_edit::keymap::Command::SelectAll }));
            // Answers of TS, questions, and what changes nothing: one frame must not lead to the next.
            asked("acknowledged", 0, &|| program(Msg::Ack { sid, rev: rev() }));
            asked("nothing to deliver", 0, &|| h.pump());
            asked("asked", 0, &|| { h.snapshot(sid); h.take_typed(sid); h.has_typed(sid); h.take_unsettled(sid); h.accept(&te::LithEditSlot::default()); });
        });
    }

    #[test]
    fn handler_answers_from_the_main_snapshot_and_encodes_effects() {
        let main = Arc::new(Mutex::new(MainEditState::new()));
        let sid = {
            let mut t = main.lock();
            let sid = t.platform.open(EditCore::default());
            t.ios_open(sid, ViewKind::Editable, Traits::from_attrs(&[("type", "email")], false));
            t.ios.take_effects();
            sid
        };
        let h = IosTextInput { main: main.clone() };
        assert_eq!(h.active(), sid);
        // UIKit already established hasStrings. Validation must work with no body provider.
        assert!(h.can_perform(sid, "paste:", true));
        assert!(!h.can_perform(sid, "paste:", false));
        assert!(!h.perform(sid, "paste:", None));
        assert!(h.perform(sid, "paste:", Some(utf16("hé"))));
        h.insert_text(sid, &utf16("llo"));
        assert_eq!(h.snapshot(sid), Some(te::LithEditSnapshot {
            version: 1, size: 80, revision: 2, length: 5, selection_start: 5, selection_end: 5,
            marked_start: -1, marked_end: -1, affinity: 1, kind: 1, read_only: 0,
        }));
        assert_eq!(h.text_in_range(sid, 1, 3), Some(utf16("él")));
        assert_eq!(h.position(sid, 0, -1, 2), 2);
        assert_eq!(h.position(sid, IOS_POS_INVALID, 2, 1), IOS_POS_INVALID);
        assert_eq!(h.position(sid, 0, 2, 1), 1, "right");
        assert_eq!(h.position_within(sid, 1, 4, 3), 1, "left → start");
        assert_eq!(h.traits(sid).map(|t| t.keyboard_type), Some(7));
        assert!(h.can_become_first_responder(sid));
        h.set_marked_text(sid, &utf16("k"), 1, 0, &[]);
        let s = h.snapshot(sid).unwrap();
        assert_eq!([s.marked_start, s.marked_end], [5, 6]);
        assert_eq!(effect_code(&IosEffect::Close { sid: 9, after_keyboard: true }), (9, 3, 1));
        assert_eq!(effect_code(&IosEffect::Open { sid: 9, kind: ViewKind::Static }), (9, 1, 3));
        // Without a registered UIKit platform interface the pump only delivers in Rust (headless).
        {
            let mut t = main.lock();
            let rev = t.platform.core(sid).unwrap().rev();
            t.ios.enqueue(Msg::Rewrite(Rewrite { sid, base_rev: rev, range: 0..1, text: utf16("H"), sel: None, force: false }));
        }
        h.pump();
        assert_eq!(main.lock().platform.core(sid).unwrap().text_string(), "Héllok");
        assert!(h.hit(sid, 4.0, 4.0));
        assert!(!h.hit(sid + 99, 4.0, 4.0));
    }
}
