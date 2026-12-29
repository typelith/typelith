//! Nodes that a value moves (`style={{ translateY: value }}`): UI hit testing finds them where the last frame shows them.
use super::*;
use crate::transport::{Config, Transaction, Transport};
use crate::wire::BindProp;
use crate::ui::{hit_test::{UiHitTree, SHIFTS}, producer::Producer, scene::group_id, tree::Ui};

const WIDTH: u32 = 0;
const HEIGHT: u32 = 1;
const LEFT: u32 = 2;
const TOP: u32 = 3;
const POSITION: u32 = 9;
const OVERFLOW_X: u32 = 34;
const OVERFLOW_Y: u32 = 35;

struct Scene { ui: Ui, t: Transport, c: Comp, p: Producer, root: i64, tx: Transaction, binds: Vec<(i64, u32, u32)> }
impl Scene {
    fn new() -> Self {
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut s = Self { ui, t, c, p: Producer::new(root), root, tx: Transaction::new(), binds: vec![] };
        s.style(root, &[(WIDTH, 200.), (HEIGHT, 200.)]);
        s
    }
    fn style(&mut self, h: i64, style: &[(u32, f64)]) {
        for &(prop, value) in style { self.ui.set_style_value(h, prop as _, 1, value as _); }
    }
    /// An absolute box at [x, y, w, h] of `parent`.
    fn at(&mut self, parent: i64, [x, y, w, h]: [f64; 4]) -> i64 {
        let node = self.ui.create_element(1);
        self.ui.insert(parent, node, 0);
        self.style(node, &[(POSITION, 2.), (LEFT, x), (TOP, y), (WIDTH, w), (HEIGHT, h)]);
        node
    }
    fn value(&mut self, vid: u32, value: f64) { self.tx.value_create(vid, 0, value).unwrap(); }
    fn set(&mut self, vid: u32, value: f64) { self.tx.value_set(vid, 0, value).unwrap(); }
    /// What `valueBindNode` does.
    fn bind(&mut self, h: i64, axis: usize, vid: u32) {
        self.ui.bind_move(h, axis, vid);
        self.binds.push((h, [Prop::X, Prop::Y][axis], vid));
    }
    fn frame(&mut self, dt: f64) {
        self.ui.layout(self.root, 200., 200.);
        self.t.commit(&mut self.tx).unwrap();
        let mut tx = self.p.generate_presented(&mut self.ui, Some(&self.t)).tx;
        for (h, prop, vid) in self.binds.drain(..) { tx.value_bind(group_id(h as u32), prop, vid).unwrap(); }
        self.t.commit(&mut tx).unwrap();
        self.c.frame(dt);
    }
    fn tree(&self) -> UiHitTree<'_> { UiHitTree { ui: &self.ui, transport: Some(&self.t), root: self.root } }
    fn pick(&self, x: f64, y: f64) -> i64 { self.tree().pick(x, y) }
    fn place(&self, h: i64) -> [f64; 2] { self.tree().absolute_position(self.ui.index(h), 0) }
    /// Where the frame shows it.
    fn seen(&self, h: i64) -> [f64; 2] { let p = self.t.presented(group_id(h as u32)).unwrap(); [p.x, p.y].map(f64::from) }
    /// The shifts a hit test at (x, y) asked for.
    fn shifts(&self, x: f64, y: f64) -> u32 { SHIFTS.set(0); self.pick(x, y); SHIFTS.get() }
}

#[test]
fn a_moved_node_and_what_is_in_it_are_hit_where_they_are_shown() {
    let mut s = Scene::new();
    let (root, panel) = (s.root, s.at(s.root, [10., 10., 40., 40.]));
    let button = s.at(panel, [10., 10., 20., 20.]);
    s.value(10, 0.);
    s.value(11, 0.);
    s.bind(panel, 0, 10);
    s.bind(panel, 1, 11);
    s.frame(0.);
    assert_eq!([s.pick(15., 15.), s.pick(25., 25.)], [panel, button]);
    s.set(10, 100.);
    s.set(11, 80.);
    s.frame(0.);
    assert_eq!([s.pick(15., 15.), s.pick(25., 25.)], [root, root], "where it was");
    assert_eq!([s.pick(115., 95.), s.pick(125., 105.)], [panel, button]);
    assert_eq!([s.place(panel), s.place(button)], [s.seen(panel), s.seen(button)]);
    assert_eq!(s.tree().touch(125., 105.), button);
}

#[test]
fn moves_in_moves_add_up_and_reach_outside_the_boxes_around_them() {
    let mut s = Scene::new();
    let outer = s.at(s.root, [0., 0., 50., 50.]);
    let plain = s.ui.create_element(1);
    s.ui.insert(outer, plain, 0);
    s.style(plain, &[(WIDTH, 50.), (HEIGHT, 50.)]);
    let inner = s.ui.create_element(1);
    s.ui.insert(plain, inner, 0);
    s.style(inner, &[(WIDTH, 20.), (HEIGHT, 20.)]);
    s.value(10, 30.);
    s.value(11, 100.);
    s.bind(outer, 0, 10);
    s.bind(inner, 1, 11);
    s.frame(0.);
    assert_eq!(s.seen(inner), [30., 100.]);
    assert_eq!(s.place(inner), [30., 100.]);
    assert_eq!([s.pick(35., 105.), s.pick(35., 5.), s.pick(35., 125.)], [inner, plain, s.root]);
    // A subtree takes its moves along when it goes elsewhere.
    let other = s.at(s.root, [100., 0., 10., 10.]);
    s.ui.insert(other, plain, 0);
    s.frame(0.);
    assert_eq!(s.seen(inner), [100., 100.]);
    assert_eq!([s.pick(105., 105.), s.pick(35., 105.)], [inner, s.root]);
    assert_eq!([outer, other].map(|h| s.ui.moves(s.ui.index(h)).unwrap().below), [0, 1]);
}

#[test]
fn a_parent_that_clips_cuts_off_what_moved_out_of_it() {
    let mut s = Scene::new();
    let clip = s.at(s.root, [0., 0., 50., 50.]);
    s.style(clip, &[(OVERFLOW_X, 2.), (OVERFLOW_Y, 2.)]);
    let inner = s.at(clip, [0., 0., 20., 20.]);
    s.value(10, 40.);
    s.bind(inner, 1, 10);
    s.frame(0.);
    assert_eq!([s.pick(5., 45.), s.pick(5., 55.), s.pick(5., 5.)], [inner, s.root, clip]);
}

#[test]
fn a_node_that_stays_while_its_scroller_scrolls_is_hit_where_it_stays() {
    let mut s = Scene::new();
    let scroller = s.at(s.root, [0., 0., 100., 100.]);
    s.style(scroller, &[(OVERFLOW_Y, 1.)]);
    let content = s.ui.create_element(1);
    s.ui.insert(scroller, content, 0);
    s.style(content, &[(WIDTH, 100.), (HEIGHT, 400.)]);
    let bar = s.at(scroller, [90., 0., 10., 100.]);
    s.value(10, 0.);
    s.bind(bar, 1, 10);
    s.frame(0.);
    s.tx.value_bind(group_id(scroller as u32), Prop::ScrollY, 10).unwrap();
    s.set(10, 150.);
    s.frame(0.);
    s.frame(0.);
    assert_eq!((s.seen(bar), s.place(bar)), ([90., 0.], [90., 0.]));
    assert_eq!([s.pick(95., 5.), s.pick(95., 95.), s.pick(50., 95.)], [bar, bar, content]);
}

#[test]
fn in_the_middle_of_an_animation_it_is_hit_where_that_frame_shows_it() {
    let mut s = Scene::new();
    let panel = s.at(s.root, [0., 0., 20., 20.]);
    s.value(10, 0.);
    s.bind(panel, 0, 10);
    s.frame(0.);
    s.tx.value_animate(10, ValueAnimRec { target: 160., motion: crate::ui::motion_params::curve(160., 0.25, 0.1, 0.25, 1.), ..Default::default() }).unwrap();
    s.frame(0.);
    let mut between = 0;
    for _ in 0..12 {
        s.c.frame(16.);
        let x = s.seen(panel)[0];
        between += u32::from(x > 1. && x < 159.);
        assert!((s.place(panel)[0] - x).abs() < 0.01, "{} is shown at {x}", s.place(panel)[0]);
        assert_eq!(s.pick(x + 10., 10.), panel);
        assert_eq!(s.pick(x + 21., 10.), s.root);
    }
    assert!(between > 3);
    assert_eq!(s.seen(panel)[0], 160.);
}

#[test]
fn a_node_that_is_not_painted_has_moved_as_well() {
    // Below an element without opacity nothing is painted, and the rows of the nodes there are of an older frame, or empty.
    let mut s = Scene::new();
    let faded = s.at(s.root, [0., 0., 100., 100.]);
    let inner = s.at(faded, [0., 0., 20., 20.]);
    s.value(10, 50.);
    s.value(11, 0.);
    s.bind(inner, 0, 10);
    s.frame(0.);
    assert_eq!(s.t.presented(group_id(inner as u32)).unwrap().flags & 1, 1);
    s.tx.value_bind(group_id(faded as u32), Prop::Opacity, 11).unwrap();
    s.set(10, 70.);
    s.frame(0.);
    s.frame(0.);
    let row = |h: i64| s.t.presented(group_id(h as u32)).unwrap();
    assert_eq!((row(faded).flags & 1, row(faded).opacity), (1, 0.), "the element itself has its row");
    assert_eq!(row(inner).flags & 1, 0, "what is in it does not");
    assert_eq!((s.place(inner), s.pick(75., 5.)), ([70., 0.], inner));
}

#[test]
fn an_unbound_or_removed_node_leaves_no_mark() {
    let mut s = Scene::new();
    let panel = s.at(s.root, [0., 0., 100., 100.]);
    let [a, b] = [0., 40.].map(|x| s.at(panel, [x, 0., 20., 20.]));
    s.value(10, 50.);
    for (h, axis) in [(a, 0), (a, 1), (b, 1)] { s.bind(h, axis, 10); }
    s.frame(0.);
    assert_eq!([s.pick(65., 55.), s.pick(45., 55.)], [a, b]);
    s.bind(a, 0, 0);
    s.frame(0.);
    assert_eq!(s.seen(a), s.place(a));
    assert_eq!(s.ui.moves.len(), 4, "a is still bound along the other axis");
    assert_eq!(s.pick(5., 55.), a);
    s.bind(a, 1, 0);
    s.frame(0.);
    assert_eq!(s.seen(a), s.place(a));
    assert_eq!((s.pick(5., 5.), s.place(a)), (a, [0., 0.]));
    s.ui.remove(b);
    s.frame(0.);
    assert!(s.ui.moves.is_empty());
    assert_eq!([s.root, panel, a].map(|h| s.ui.flags_of(s.ui.index(h)) & crate::ui::tree::F_MOVES), [0; 3]);
    // Its slot is taken by another node, which nothing has moved.
    let next = s.at(panel, [40., 0., 20., 20.]);
    s.frame(0.);
    assert_eq!(s.pick(45., 5.), next);
}

/// A value that is taken off a node's opacity, scale, rotation or color leaves it as its style has it.
#[test]
fn an_unbound_look_goes_back_to_the_style() {
    let mut s = Scene::new();
    let a = s.at(s.root, [0., 0., 20., 20.]);
    s.frame(0.);
    let look = |s: &Scene| {
        let p = s.t.presented(group_id(a as u32)).unwrap();
        let turned = s.c.nodes[s.c.lookup(group_id(a as u32)) as usize].value(Prop::Rotate);
        [p.opacity as f64, p.scaleX as f64, p.scaleY as f64, turned, s.c.debug_paint(group_id(a as u32), 0)]
    };
    let still = look(&s);
    s.value(10, 0.5);
    s.value(11, f64::from(0xff0000ffu32));
    let props = [(Prop::Opacity, 10), (Prop::ScaleX, 10), (Prop::ScaleY, 10), (Prop::Rotate, 10), (BindProp::ColorBase, 11)];
    for (prop, vid) in props { s.binds.push((a, prop, vid)); }
    s.frame(0.);
    s.frame(0.);
    assert_eq!(look(&s), [0.5, 0.5, 0.5, 0.5, f64::from(0xff0000ffu32)]);
    // What `valueBindNode` does with 0.
    for (prop, _) in props {
        s.ui.unbound(a);
        s.binds.push((a, prop, 0));
    }
    s.frame(0.);
    s.frame(0.);
    assert_eq!(look(&s), still);
}

#[test]
fn a_removed_subtree_takes_only_its_own_moves_away() {
    let mut s = Scene::new();
    let panel = s.at(s.root, [0., 0., 100., 100.]);
    let gone = s.at(panel, [0., 0., 10., 10.]);
    let within = s.at(gone, [0., 0., 10., 10.]);
    let deep = s.at(within, [0., 0., 10., 10.]);
    let kept = s.at(panel, [20., 0., 10., 10.]);
    s.value(10, 120.);
    s.value(11, 30.);
    s.value(12, 40.);
    for (h, vid) in [(panel, 11), (within, 10), (deep, 12), (kept, 10)] { s.bind(h, 1, vid); }
    s.frame(0.);
    let below = |s: &Scene, h: i64| s.ui.moves(s.ui.index(h)).map(|m| m.below);
    assert_eq!([s.root, panel, gone, within, deep].map(|h| below(&s, h)), [Some(4), Some(3), Some(2), Some(1), Some(0)]);
    assert_eq!([s.pick(5., 195.), s.pick(5., 155.), s.pick(25., 155.)], [deep, within, kept]);
    s.ui.remove(gone);
    s.frame(0.);
    assert_eq!([s.root, panel, kept].map(|h| below(&s, h)), [Some(2), Some(1), Some(0)]);
    assert_eq!(s.ui.moves.len(), 3);
    assert_eq!([s.pick(5., 155.), s.pick(25., 155.), s.pick(5., 35.)], [s.root, kept, panel]);
}

#[test]
fn nested_sticky_scrollers_are_placed_once_per_query() {
    for depth in [12_u32, 24] {
        let mut s = Scene::new();
        s.style(s.root, &[(OVERFLOW_Y, 1.)]);
        let mut parent = s.root;
        for level in 1..=depth {
            let size = 200. - 4. * f64::from(level);
            parent = s.at(parent, [0., 2., size, size]);
            s.style(parent, &[(POSITION, 3.), (OVERFLOW_Y, 1.)]);
            // Without a presented value each position reads a zero shift.
            s.bind(parent, 1, 10);
        }
        s.ui.layout(s.root, 200., 200.);
        let tree = UiHitTree { transport: None, ..s.tree() };
        let y = 2. * f64::from(depth);
        SHIFTS.set(0);
        assert_eq!(tree.pick(5., y + 1.), parent);
        assert!((depth..=8 * depth * depth).contains(&SHIFTS.get()), "{depth} levels took {} shifts", SHIFTS.get());
        SHIFTS.set(0);
        assert_eq!(tree.in_frame(|| tree.absolute_position(s.ui.index(parent), 0)), [0., y]);
        assert!((depth..=8 * depth * depth).contains(&SHIFTS.get()), "{depth} levels took {} shifts", SHIFTS.get());
    }
}

#[test]
fn only_moved_nodes_ask_for_values() {
    let mut s = Scene::new();
    let list = s.at(s.root, [0., 0., 100., 200.]);
    let rows: Vec<i64> = (0..200).map(|i| s.at(list, [0., f64::from(i), 100., 1.])).collect();
    s.frame(0.);
    assert_eq!((s.shifts(50., 150.5), s.pick(50., 150.5)), (0, rows[150]), "nothing is bound");
    let panel = s.at(s.root, [100., 0., 100., 200.]);
    let moved = s.at(panel, [0., 0., 20., 20.]);
    s.value(10, 50.);
    s.bind(moved, 1, 10);
    s.frame(0.);
    assert_eq!(s.pick(50., 150.5), rows[150]);
    assert_eq!(s.shifts(50., 150.5), 2, "the moved node, as a child and as itself; the 200 rows and those around it nothing");
    assert_eq!(s.pick(105., 55.), moved);
    s.bind(moved, 1, 0);
    s.frame(0.);
    assert_eq!(s.shifts(105., 5.), 0, "nothing is bound any more");
}
