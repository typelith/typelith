//! Overlays that change side and their arrows: what T0 draws, what it reports to the UI thread, and that UI hit testing agrees.
use super::*;
use crate::transport::{Config, Transaction, Transport};
use crate::ui::{extras::Anchor, hit_test::UiHitTree, producer::Producer, tree::Ui};

const FLIP_SHIFT: u32 = AnchorFlag::Flip | AnchorFlag::Shift;

fn scene() -> (Transport, Comp) {
    let t = Transport::new(Config { width: 200, height: 200, max_slots: 16, ..Config::default() }).unwrap();
    let c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
    (t, c)
}
fn node(tx: &mut Transaction, id: u32, parent: u32, rect: [f32; 4]) {
    tx.create(id).unwrap();
    if parent != 0 { tx.insert(id, parent, 0).unwrap(); }
    tx.set_box(id, BoxRec { x: rect[0], y: rect[1], w: rect[2], h: rect[3], opacity: 1., ..Default::default() }).unwrap();
}
fn position(t: &Transport, id: u32) -> [f32; 2] {
    let p = t.presented(id).unwrap();
    [p.x, p.y]
}
/// The AnchorSide events since the last call: (overlay, side).
fn sides(t: &mut Transport) -> Vec<(u32, f64)> {
    std::iter::from_fn(|| t.poll()).filter(|e| e.kind == CompositorEventKind::AnchorSide).map(|e| (e.id, e.a)).collect()
}
/// A target (4) in a scroller (3), an overlay (2, radius 4) above it and an 8 × 8 arrow (5) in the overlay.
fn overlay(t: &mut Transport, c: &mut Comp) {
    let mut tx = Transaction::new();
    node(&mut tx, 1, 0, [0., 0., 200., 200.]);
    tx.set_root(1).unwrap();
    node(&mut tx, 3, 1, [0., 0., 200., 200.]);
    node(&mut tx, 4, 3, [60., 100., 40., 20.]);
    tx.scrollable(3, ScrollRec { contentW: 200., contentH: 600., ..Default::default() }).unwrap();
    node(&mut tx, 2, 1, [0., 0., 60., 40.]);
    tx.set_paint(2, PaintRec { background: 0xff0000ff, radius: 4., ..Default::default() }).unwrap();
    node(&mut tx, 5, 2, [0., 0., 8., 8.]);
    // side 1 (above), align 1 (center)
    tx.anchor(2, AnchorRec { anchor: 4, mode: 1 | 1 << 2 | FLIP_SHIFT, gap: 4., pad: 8., ..Default::default() }).unwrap();
    tx.anchor(5, AnchorRec { anchor: 2, mode: AnchorFlag::Arrow, ..Default::default() }).unwrap();
    t.commit(&mut tx).unwrap();
    c.frame(0.);
}
fn scroll(t: &mut Transport, c: &mut Comp, y: f32) {
    let mut tx = Transaction::new();
    tx.animate(3, AnimateRec { prop: Prop::ScrollY, target: y, ..Default::default() }).unwrap();
    t.commit(&mut tx).unwrap();
    c.frame(0.);
}

#[test]
fn the_side_is_reported_first_and_on_each_change_and_the_arrow_moves_in_the_same_frame() {
    let (mut t, mut c) = scene();
    overlay(&mut t, &mut c);
    assert_eq!((position(&t, 2), position(&t, 5)), ([50., 56.], [76., 92.]));
    assert_eq!(sides(&mut t), [(2, 1.)]);
    // Scrolling without a flip says nothing.
    scroll(&mut t, &mut c, 40.);
    assert_eq!((position(&t, 2), position(&t, 5)), ([50., 16.], [76., 52.]));
    assert_eq!(sides(&mut t), []);
    // Room above is 20 - 4 - 8 = 8 < 40: below, with the arrow on the other edge in the same frame.
    scroll(&mut t, &mut c, 80.);
    assert_eq!((position(&t, 2), position(&t, 5)), ([50., 44.], [76., 40.]));
    assert_eq!(sides(&mut t), [(2, 0.)]);
    c.frame(16.);
    assert_eq!(sides(&mut t), []);
    scroll(&mut t, &mut c, 0.);
    assert_eq!(sides(&mut t), [(2, 1.)]);
}

#[test]
fn an_arrow_follows_the_scale_of_its_overlay_and_the_device() {
    let (mut t, mut c) = scene();
    c.resize_surface(400., 400., 2.).unwrap();
    overlay(&mut t, &mut c);
    assert_eq!((position(&t, 2), position(&t, 5)), ([50., 56.], [76., 92.]));
    let mut tx = Transaction::new();
    for prop in [Prop::ScaleX, Prop::ScaleY] {
        tx.animate(2, AnimateRec { prop, target: 0.5, ..Default::default() }).unwrap();
    }
    t.commit(&mut tx).unwrap();
    c.frame(0.);
    // The overlay is drawn at half size around its center (80, 76); its lower edge is y = 86 and the arrow is 4 × 4.
    assert_eq!((position(&t, 2), position(&t, 5)), ([65., 66.], [78., 84.]));
}

#[test]
fn an_exiting_overlay_keeps_its_arrow_and_reports_nothing() {
    let (mut t, mut c) = scene();
    overlay(&mut t, &mut c);
    sides(&mut t);
    let motion = Motion { kind: MotionKind::Curve, duration: 100., p0: 0., p1: 0., p2: 1., p3: 1. };
    let mut tx = Transaction::new();
    tx.remove(2, RemoveRec { opacity: 0., scale: 1., motion, ..Default::default() }).unwrap();
    t.commit(&mut tx).unwrap();
    c.frame(10.);
    let arrow = c.nodes.iter().find(|n| n.id == 5).expect("the arrow is still drawn");
    assert_eq!([arrow.sx, arrow.sy], [76., 92.]);
    scroll(&mut t, &mut c, 80.);
    assert_eq!(sides(&mut t), []);
}

#[test]
fn ui_hit_testing_places_the_arrow_and_a_rectangle_target_as_presented() {
    let (mut t, mut c) = scene();
    let mut ui = Ui::default();
    let root = ui.create_element(1);
    let [context, overlay, arrow] = std::array::from_fn(|_| ui.create_element(1));
    ui.insert(root, context, 0);
    ui.insert(root, overlay, 0);
    ui.insert(overlay, arrow, 0);
    for (node, size) in [(root, [200., 200.]), (context, [40., 20.]), (overlay, [60., 40.]), (arrow, [8., 8.])] {
        ui.set_style_value(node, 0, 1, size[0]);
        ui.set_style_value(node, 1, 1, size[1]);
    }
    // position: absolute
    for node in [overlay, arrow] { ui.set_style_value(node, 9, 1, 2.); }
    let placement = FLIP_SHIFT | AnchorFlag::Rect;
    ui.set_anchor(overlay, Anchor { handle: context as u64, placement, gap: 4., padding: 8., rect: [30., 170., 10., 10.] }).unwrap();
    ui.set_anchor(arrow, Anchor { handle: overlay as u64, placement: AnchorFlag::Arrow, ..Anchor::default() }).unwrap();
    ui.layout(root, 200., 200.);
    // Before the first frame, from the layout alone: flipped above the rectangle.
    let hit = UiHitTree { ui: &ui, transport: Some(&t), root };
    assert_eq!(hit.side(ui.index(overlay)), Some(1));
    let layout = [overlay, arrow].map(|n| hit.absolute_position(ui.index(n), 0));
    assert_eq!(layout, [[30., 126.], [31., 162.]]);
    let mut producer = Producer::new(root);
    t.commit(&mut producer.generate(&mut ui).tx).unwrap();
    c.frame(0.);
    let presented = [overlay, arrow].map(|n| position(&t, crate::ui::scene::group_id(n as u32)).map(f64::from));
    assert_eq!(presented, layout);
    let hit = UiHitTree { ui: &ui, transport: Some(&t), root };
    assert_eq!(hit.pick(35., 168.), arrow, "the half of the arrow outside its overlay");
    assert_eq!(hit.pick(80., 130.), overlay);
}

/// Lay out and update the limit of a fit overlay like the frame loop does; returns the overlay's height.
fn fit_frame(ui: &mut Ui, t: &Transport, root: i64, overlay: i64) -> f64 {
    ui.layout(root, 200., 200.);
    let id = ui.index(overlay);
    for first in [true, false] {
        let (rooms, limit) = UiHitTree { ui, transport: Some(t), root }.fit(id).unwrap();
        if !ui.fit(id, rooms, limit, first) { break; }
        ui.layout(root, 200., 200.);
    }
    ui.box_at(id, 3)
}

#[test]
fn a_fit_overlay_is_limited_on_opening_and_waits_for_the_target_to_stop() {
    use crate::ui::environment::Insets;
    use lapis_host::metrics::{KeyboardTransition, MetricsSnapshot};
    let (mut t, mut c) = scene();
    let mut ui = Ui::default();
    let root = ui.create_element(1);
    let [context, overlay, content] = std::array::from_fn(|_| ui.create_element(1));
    ui.insert(root, context, 0);
    ui.insert(root, overlay, 0);
    ui.insert(overlay, content, 0);
    ui.set_style_value(content, 1, 1, 300.);
    ui.set_style_value(overlay, 0, 1, 60.);
    ui.set_style_value(overlay, 9, 1, 2.);
    let placement = FLIP_SHIFT | AnchorFlag::Rect | AnchorFlag::Fit;
    let aim = |ui: &mut Ui, y: f32| {
        ui.set_anchor(overlay, Anchor { handle: context as u64, placement, gap: 4., padding: 8., rect: [30., y, 10., 10.] }).unwrap();
    };
    let side = |ui: &Ui, t: &Transport| UiHitTree { ui, transport: Some(t), root }.side(ui.index(overlay));
    aim(&mut ui, 120.);
    // 58 below, 108 above; the second layout of the first frame has the limit.
    assert_eq!(fit_frame(&mut ui, &t, root, overlay), 108.);
    assert_eq!(side(&ui, &t), Some(1));
    let passes = ui.layout_passes;
    // The target moves (98 above): nothing changes until it stands still, then once. The side is the longer one throughout.
    for y in [116., 112., 110.] {
        aim(&mut ui, y);
        assert_eq!(fit_frame(&mut ui, &t, root, overlay), 108.);
        assert_eq!(side(&ui, &t), Some(1));
    }
    assert_eq!(ui.layout_passes, passes + 3, "one call per frame, none for the limit");
    assert_eq!(fit_frame(&mut ui, &t, root, overlay), 98.);
    // Another room altogether (the keyboard) does not wait: 40 is 28 above and 138 below, 78 of it over the keyboard.
    aim(&mut ui, 40.);
    fit_frame(&mut ui, &t, root, overlay);
    assert_eq!(fit_frame(&mut ui, &t, root, overlay), 138.);
    ui.set_insets(Insets { keyboard: 60., ..Default::default() });
    assert_eq!(fit_frame(&mut ui, &t, root, overlay), 78.);
    assert_eq!(side(&ui, &t), Some(0));
    // The author's own maximum holds: px, and a percentage of the parent.
    ui.set_style_value(overlay, 13, 1, 40.);
    assert_eq!(fit_frame(&mut ui, &t, root, overlay), 40.);
    ui.set_style_value(overlay, 13, 2, 50.);
    assert_eq!(fit_frame(&mut ui, &t, root, overlay), 78.);
    ui.set_style_value(overlay, 13, 2, 30.);
    assert_eq!(fit_frame(&mut ui, &t, root, overlay), 60.);
    // T0 places it over the keyboard like UI hit testing: 60 fits below 90 without it (88 left), not with it.
    aim(&mut ui, 90.);
    fit_frame(&mut ui, &t, root, overlay);
    fit_frame(&mut ui, &t, root, overlay);
    let layout = UiHitTree { ui: &ui, transport: None, root }.absolute_position(ui.index(overlay), 0);
    assert_eq!(layout, [30., 26.]);
    let mut tx = Producer::new(root).generate(&mut ui).tx;
    tx.layout = Some(MetricsSnapshot { seq: 2, width: 200., height: 200., scale: 1.,
        keyboard: KeyboardTransition { transition_id: 1, target_bottom: 60., ..Default::default() }, ..Default::default() });
    t.commit(&mut tx).unwrap();
    c.frame(0.);
    assert_eq!(position(&t, crate::ui::scene::group_id(overlay as u32)), [30., 26.]);
    // Without `fit` the limit is gone.
    ui.set_anchor(overlay, Anchor::default()).unwrap();
    ui.set_style_value(overlay, 13, 0, 0.);
    ui.layout(root, 200., 200.);
    assert_eq!(ui.box_at(ui.index(overlay), 3), 300.);
}

#[test]
fn deeply_nested_sticky_scrollers_project_and_hit_test_in_linear_time() {
    let mut t = Transport::new(Config { width: 200, height: 200, max_slots: 128, ..Config::default() }).unwrap();
    let mut c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
    let mut ui = Ui::default();
    let root = ui.create_element(1);
    ui.set_style_value(root, 0, 1, 200.);
    ui.set_style_value(root, 1, 1, 200.);
    let mut parent = root;
    let mut deepest = root;
    for _ in 0..48 {
        let scroller = ui.create_element(1);
        ui.insert(parent, scroller, 0);
        ui.set_style_value(scroller, 0, 1, 180.);
        ui.set_style_value(scroller, 1, 1, 180.);
        // position: sticky (3), top: 1px (prop 14), overflow-y: auto (1, prop 35)
        ui.set_style_value(scroller, 9, 1, 3.);
        ui.set_style_value(scroller, 14, 1, 1.);
        ui.set_style_value(scroller, 35, 1, 1.);
        parent = scroller;
        deepest = scroller;
    }
    ui.layout(root, 200., 200.);
    assert_eq!(UiHitTree { ui: &ui, transport: None, root }.pick(90., 90.), deepest);
    let mut tx = Producer::new(root).generate(&mut ui).tx;
    t.commit(&mut tx).unwrap();
    c.frame(0.);
    assert_eq!(c.gesture_hit(c.root, 90., 90., 0), c.lookup(crate::ui::scene::group_id(deepest as u32)));
}
