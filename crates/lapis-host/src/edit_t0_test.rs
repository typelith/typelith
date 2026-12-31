//! What the tests of the input methods do with a [`SurfaceTextInput`]: open a field or a document in it, look at its text and at what it
//! tells the UI worker.
use crate::session::{self, WindowHostEndpoint};
use crate::text_edit::{self, TextInputHandler};
use lapis_edit::core::{EditCore, FieldConfig};
use lapis_edit::ios::Traits;
use lapis_edit::rich::{Intent, Leaf, Rules};
use lapis_edit::surface::MainEditState;
use parking_lot::Mutex;
use std::sync::Arc;

#[path = "../../lapis-edit/tests/support/mirror.rs"]
mod mirror;
use mirror::dom_events;

pub(crate) use crate::text_edit::{host_traits, SurfaceTextInput as Real};

pub(crate) fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

impl Real {
    fn of(state: MainEditState) -> Arc<Real> {
        Arc::new(Real { main: Arc::new(Mutex::new(state)) })
    }
    pub(crate) fn new(text: &str, attrs: &[(&str, &str)], multiline: bool) -> Arc<Real> {
        let traits = Traits::from_attrs(attrs, multiline);
        let mut core = EditCore::new(FieldConfig { multiline, secure: traits.secure, read_only: false });
        core.set_value(&utf16(text));
        let mut t0 = MainEditState::default();
        let sid = t0.platform.open(core);
        t0.activate(sid);
        t0.set_traits(sid, traits);
        t0.surface.take_effects();
        Self::of(t0)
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
        Self::of(t0)
    }
    /// What a document tells its editor.
    pub(crate) fn intents(&self) -> Vec<Intent> {
        self.write(|t| {
            let sid = t.surface.active;
            let (s, c) = t.editable(sid).unwrap();
            s.poll(c).map_or(vec![], |b| b.intents.into_iter().map(|(_, i)| i).collect())
        })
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

/// A document takes the keys it is bound to before the input method and the field commands, and its editor hears of them at once.
#[test]
fn a_document_takes_the_keys_it_is_bound_to() {
    use lapis_edit::keymap::CTRL;
    let key = |c: char| c as u32;
    let enter = 0x110000;
    let real = Real::document("ab");
    real.write(|t| {
        let sid = t.surface.active;
        t.editable(sid).unwrap().0.rules.keys.extend([(("Enter".to_owned(), 0), false), (("k".to_owned(), CTRL), true)]);
    });
    in_session(&real, |session| {
        let h = text_edit::handler().unwrap();
        for (id, mods, base, bound) in [
            (enter, 0, 0, Some(("Enter", ""))),
            // no command of a field has it, so it is for the document
            (key('b'), CTRL, key('b'), Some(("b", ""))),
            // a key without a Latin name is told by its place
            (key('и'), CTRL, key('b'), Some(("и", "KeyB"))),
            // left to the field commands, by the document and by itself
            (key('k'), CTRL, key('k'), None),
            (key('a'), CTRL, key('a'), None),
            (key('a'), 0, key('a'), None),
        ] {
            session.take_frame_request();
            assert_eq!(h.binds(id, mods, base), bound.is_some(), "{id:x}");
            assert!(!session.take_frame_request());
            assert_eq!(h.surface_binding(id, mods, base), bound.is_some(), "{id:x}");
            assert_eq!(session.take_frame_request(), bound.is_some(), "{id:x}");
            let told: Vec<_> = real.intents().into_iter().map(|i| match i {
                Intent::Key { key, code, mods } => (key, code, mods),
                other => panic!("{other:?}"),
            }).collect();
            assert_eq!(told, Vec::from_iter(bound.map(|(key, code)| (key.to_owned(), code.to_owned(), mods))));
        }
        h.set_marked_text(&utf16("ni"), (2, 0), (text_edit::NOT_FOUND, 0));
        real.intents();
        assert!(!h.surface_binding(enter, 0, 0), "the input method has it while it composes");
        assert!(real.intents().is_empty());
        assert_eq!(real.text(), "niab");
    });
    let field = Real::new("ab", &[], false);
    assert!(!field.binds(enter, 0, 0) && !field.binds(key('b'), CTRL, key('b')));
}
