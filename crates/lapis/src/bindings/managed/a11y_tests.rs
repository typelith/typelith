//! What a screen reader's adapter gets, applied to the tree the adapters keep. AccessKit panics on an update that does not fit it, and in
//! the callback of an adapter that ends the program.
use super::super::LapisCompositor;
use crate::ui::semantics::{Geometry, Record, Semantics, F_MODAL};
use crate::{a11y, bindings::compositor::Session, transport::Config, ui::scene::group_id, ui::tree::Ui, wire::*};
use accesskit::{NodeId, Role, TreeId};
use lapis_host::a11y::{A11yHost, Delivery, MirrorTree};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

#[derive(Default)]
struct Reader {
    tree: Option<accesskit_consumer::Tree>,
    known: lapis_host::a11y::Known,
    now: f64,
}
impl Reader {
    /// The adapter takes what there is, `ms` after the last time.
    fn take(&mut self, ms: f64) {
        self.now += ms;
        for d in a11y::host().take(self.now) {
            if let Delivery::Update(u) = d {
                // what the adapters are kept from has to be none of these
                assert_eq!(self.known.admit(&u, self.now), lapis_host::a11y::Verdict::Apply);
                self.tree.project(u);
            }
        }
    }
    fn has(&self, id: NodeId) -> bool {
        self.tree.as_ref().unwrap().state().node_by_tree_local_id(id, TreeId::ROOT).is_some()
    }
}

fn record(id: i64, role: Role, children: &[i64]) -> Record {
    Record { id, role, children: children.to_vec(), ..Default::default() }
}

/// A list scrolls, and the page without it comes before the reader was told of the last offset: the correction of the scroll positions
/// has to leave out a list that is no longer in the tree, whether it was removed or is only hidden (while it leaves, say).
#[test]
fn a_list_that_goes_while_it_scrolls_is_not_corrected() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    for removed in [true, false] {
        let mut host = LapisCompositor::new();
        let config = Config { width: 16, height: 16, max_slots: 64, ..Config::default() };
        let mut session = Session::prepare_for(config, host.host.clone()).unwrap();
        session.begin().unwrap();
        host.session = Some(session);
        let _scope = host.enter_host();
        a11y::host().activate();
        let (root, list) = (host.ui.create_element(1), host.ui.create_element(1));
        for size in [0, 1] { host.ui.set_style_value(list, size, 1, 16.); }
        host.ui.insert(root, list, 0);
        host.begin_scene(root as f64).unwrap();
        host.ui.layout(root, 16., 16.);
        let mut reader = Reader::default();
        host.apply_semantics(true, root, root, vec![], vec![record(root, Role::Window, &[list]), record(list, Role::ScrollView, &[])]);
        assert!(host.a11y_commit(0.));
        reader.take(0.);
        let id = host.a11y.sem.as_ref().unwrap().node_id(list);
        assert!(reader.has(id));
        host.generate_scene().unwrap();
        host.tx.scrollable(group_id(list as u32), ScrollRec { contentW: 16., contentH: 200., ..Default::default() }).unwrap();
        host.tx.animate(group_id(list as u32), AnimateRec { prop: Prop::ScrollY, target: 80., ..Default::default() }).unwrap();
        host.commit().unwrap();
        host.step(16.).unwrap();
        assert!(a11y::watching());
        host.apply_semantics(false, root, root, vec![list], vec![record(root, Role::Window, &[])]);
        if removed { host.ui.remove(list); }
        host.ui.layout(root, 16., 16.);
        assert!(host.a11y_commit(0.));
        for _ in 0..3 { reader.take(1000.); }
        assert!(!reader.has(id) && !a11y::watching(), "removed: {removed}");
        host.shut_down();
    }
}

/// A window with a reader: a frame lays out, tells the reader, then draws, as `beginFrame` does.
struct Page { host: LapisCompositor, reader: Reader, root: i64, now: f64, updates: usize, asked: usize }
impl Page {
    fn new() -> Self {
        let mut host = LapisCompositor::new();
        let config = Config { width: 200, height: 200, max_slots: 64, ..Config::default() };
        let mut session = Session::prepare_for(config, host.host.clone()).unwrap();
        session.begin().unwrap();
        host.session = Some(session);
        let root = host.ui.create_element(1);
        Self { host, reader: Reader::default(), root, now: 0., updates: 0, asked: 0 }
    }
    /// An absolute box [x, y, w, h] in `parent`.
    fn at(&mut self, parent: i64, rect: [f64; 4]) -> i64 {
        let h = self.host.ui.create_element(1);
        for (prop, v) in [(9, 2.), (2, rect[0]), (3, rect[1]), (0, rect[2]), (1, rect[3])] { self.host.ui.set_style_value(h, prop, 1, v); }
        self.host.ui.insert(parent, h, 0);
        h
    }
    fn frame(&mut self) {
        self.host.ui.layout(self.root, 200., 200.);
        self.host.host.take_frame_request();
        self.updates += usize::from(self.host.a11y_commit(self.now));
        self.asked += usize::from(self.host.host.take_frame_request());
        self.reader.take(0.);
        self.host.generate_scene().unwrap();
        self.host.commit().unwrap();
        self.host.step(16.).unwrap();
        self.now += 16.;
    }
    /// Where the reader has the element.
    fn place(&self, h: i64) -> [f64; 2] {
        let id = self.host.a11y.sem.as_ref().unwrap().node_id(h);
        let b = self.reader.tree.as_ref().unwrap().state().node_by_tree_local_id(id, TreeId::ROOT).unwrap().bounding_box().unwrap();
        [b.x0, b.y0]
    }
    /// Updates and frames asked for in 40 frames without a change.
    fn idle(&mut self) -> [usize; 2] {
        (self.updates, self.asked) = (0, 0);
        for _ in 0..40 { self.frame(); }
        [self.updates, self.asked]
    }
}

/// The compositor moves a panel by a value, with a button in it and an overlay that follows the button. Nothing else changes in the
/// window, and the reader has them where they are: a few times a second on the way, and exactly once they rest.
#[test]
fn what_the_compositor_moves_is_where_it_is_shown_for_the_reader() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut p = Page::new();
    let shared = p.host.host.clone();
    let _scope = lapis_host::session::enter(shared);
    a11y::host().activate();
    let root = p.root;
    p.host.begin_scene(root as f64).unwrap();
    let panel = p.at(root, [10., 10., 60., 40.]);
    let button = p.at(panel, [5., 5., 20., 10.]);
    let overlay = p.at(root, [0., 0., 30., 10.]);
    p.host.ui.set_anchor(overlay, crate::ui::extras::Anchor { handle: button as u64, gap: 4., ..Default::default() }).unwrap();
    let y = p.host.value_create(0., 0.).unwrap();
    p.host.value_bind_node(panel as f64, f64::from(Prop::Y), y);
    p.host.apply_semantics(true, root, root, vec![], vec![record(root, Role::Window, &[panel, overlay]),
        record(panel, Role::Group, &[button]), record(button, Role::Button, &[]), record(overlay, Role::Tooltip, &[])]);
    for _ in 0..4 { p.frame(); }
    let start = [panel, button, overlay].map(|h| p.place(h)[1]);
    assert_eq!(start, [10., 15., 29.]);

    // It rests: no update, and no frame is asked for.
    assert_eq!(p.idle(), [0, 0]);

    // 640 ms on the way
    for i in 1..=40 {
        p.host.value_set(y, f64::from(i) * 2., false);
        p.frame();
    }
    assert!((2..=4).contains(&p.updates), "{} updates", p.updates);
    assert!(p.place(button)[1] > start[1] + 20., "the reader hears of it on the way");
    p.asked = 0;
    p.frame();
    assert_eq!(p.asked, 1, "the frame that finds it at rest has to come");
    for _ in 0..2 { p.frame(); }
    assert_eq!([panel, button, overlay].map(|h| p.place(h)[1]), start.map(|y| y + 80.));
    assert_eq!(p.idle(), [0, 0]);

    // Bound to nothing, it is where the layout has it.
    p.host.value_bind_node(panel as f64, f64::from(Prop::Y), 0.);
    for _ in 0..4 { p.frame(); }
    let bound = p.host.ui.moves(p.host.ui.index(panel)).is_some();
    assert_eq!((bound, p.place(button)[1]), (false, 15.));
    p.host.shut_down();
}

/// A client of the inspector reads the records and nobody the updates: none waits, and nothing is kept once the client left. The
/// screen reader that comes later gets the whole tree.
#[cfg(lith_inspect)]
#[test]
fn updates_wait_for_a_screen_reader_only() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut p = Page::new();
    let _scope = lapis_host::session::enter(p.host.host.clone());
    let root = p.root;
    p.host.begin_scene(root as f64).unwrap();
    let list = p.at(root, [0., 0., 50., 50.]);
    let page = |p: &mut Page| {
        p.host.apply_semantics(true, root, root, vec![], vec![record(root, Role::Window, &[list]), record(list, Role::ScrollView, &[])]);
        p.host.a11y_commit(0.)
    };
    assert!(!p.host.a11y_wanted());
    a11y::host().inspect(true);
    assert!(p.host.a11y_wanted() && page(&mut p) && a11y::watching());
    a11y::host().announce("saved".into(), false);
    assert!(a11y::host().take(0.).is_empty());
    a11y::host().inspect(false);
    assert!(!p.host.a11y_wanted() && p.host.a11y.sem.is_none() && !a11y::watching());
    a11y::host().activate();
    assert!(p.host.a11y_wanted() && page(&mut p));
    assert!(matches!(&a11y::host().take(0.)[..], [Delivery::Update(u)] if u.tree.is_some()));
    p.host.shut_down();
}

struct Rng(u64);
impl Rng {
    fn next(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n as u64) as usize
    }
}

struct Offsets<'a>(&'a HashMap<i64, [f64; 2]>);
impl Geometry for Offsets<'_> {
    fn scroll(&self, h: i64) -> [f64; 2] { self.0.get(&h).copied().unwrap_or_default() }
    fn presented(&self, _: i64) -> Option<[f64; 2]> { None }
}

/// The records of what is shown below `h`, as TS has them: a hidden element is left out with all it holds.
fn records(ui: &Ui, h: i64, roles: &HashMap<i64, (Role, u32)>, hidden: &HashSet<i64>, out: &mut HashMap<i64, Record>) {
    let mut children = vec![];
    let mut slot = ui.link(1, ui.index(h));
    while slot != 0 {
        let child = ui.handle_of(slot);
        if !hidden.contains(&child) {
            children.push(child);
            records(ui, child, roles, hidden, out);
        }
        slot = ui.link(3, slot);
    }
    let (role, flags) = roles[&h];
    out.insert(h, Record { flags, ..record(h, role, &children) });
}

/// Elements that move, hide, go, scroll and change what they are, in any order, with a reader that comes now and then: every update fits.
#[test]
fn any_change_of_the_page_fits_the_tree_of_the_reader() {
    for seed in 1..=60u64 {
        let _scope = lapis_host::session::enter(Arc::default());
        a11y::host().activate();
        let mut rng = Rng(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let (mut all, mut roles) = (vec![root], HashMap::from([(root, (Role::Window, 0))]));
        let (mut hidden, mut offsets, mut sent) = (HashSet::new(), HashMap::new(), HashMap::new());
        let (mut semantics, mut reader) = (Semantics::new(), Reader::default());
        for _ in 0..150 {
            let h = all[rng.next(all.len())];
            match rng.next(8) {
                0 | 1 if all.len() < 24 => {
                    let new = ui.create_element(1);
                    // absolute, now and then fixed: the tree of the reader has such a box elsewhere
                    ui.set_style_value(new, 9, 1, [1., 2., 4.][rng.next(3)]);
                    ui.insert(h, new, 0);
                    roles.insert(new, ([Role::GenericContainer, Role::ScrollView, Role::Button][rng.next(3)], [0, 0, F_MODAL][rng.next(3)]));
                    all.push(new);
                }
                2 if h != root => {
                    let to = all[rng.next(all.len())];
                    let mut above = ui.index(to);
                    while above != 0 && above != ui.index(h) { above = ui.link(0, above); }
                    if above == 0 { ui.insert(to, h, 0); }
                }
                3 if h != root => {
                    ui.remove(h);
                    all.retain(|&h| ui.valid(h));
                }
                4 if h != root => if !hidden.remove(&h) { hidden.insert(h); },
                5 if h != root => { roles.insert(h, ([Role::GenericContainer, Role::ScrollView][rng.next(2)], 0)); }
                _ => { offsets.insert(h, [0., rng.next(50) as f64]); }
            }
            ui.layout(root, 100., 100.);
            if rng.next(4) != 0 {
                let mut now = HashMap::new();
                records(&ui, root, &roles, &hidden, &mut now);
                let gone: Vec<i64> = sent.keys().filter(|h| !now.contains_key(h)).copied().collect();
                let changed: Vec<Record> = now.values().filter(|r| sent.get(&r.id) != Some(*r)).cloned().collect();
                semantics.apply(sent.is_empty(), root, h, &gone, changed);
                sent = now;
            }
            // What T1 knows of the scrolling is behind what is on screen
            if let Some(out) = semantics.assemble(&ui, &Offsets(&offsets), 1., true) { a11y::host().push(out); }
            if rng.next(2) == 0 { offsets.insert(all[rng.next(all.len())], [0., rng.next(50) as f64]); }
            a11y::publish_scrolls(|h| offsets.get(&(h as i64)).copied());
            if rng.next(3) != 0 { reader.take(60.); }
        }
    }
}
