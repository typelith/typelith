//! A fixed node in a box that clips: it is drawn and dragged where the window shows it, outside the box (BoxFlag::Fixed).
use super::*;
use crate::transport::{Config, Transaction, Transport};

const BOX: u32 = 2;
const INNER: u32 = 3;
const FIXED_NODE: u32 = 4;
const PLAIN: u32 = 5;
const VX: u32 = 6 | 1 << 24;
const RED: u32 = 0xff0000ff;
const GREEN: u32 = 0x00ff00ff;

/// A clipping box of 50 × 50 at `at` in a white window of 200 × 200, a second one in it, and in that one a red fixed node at (140, 10)
/// and a green one that is not, both 40 × 30. The green one lies outside the boxes.
fn scene(at: [f32; 2], radius: f32) -> (Transport, Comp) {
    let mut t = Transport::new(Config { width: 200, height: 200, max_slots: 16, ..Config::default() }).unwrap();
    let mut c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
    let mut tx = Transaction::new();
    tx.value_create(VX, 0, 0.).unwrap();
    for (id, parent, [x, y, w, h], flags, background) in [
        (1, 0, [0., 0., 200., 200.], 0, 0xffffffff),
        (BOX, 1, [at[0], at[1], 50., 50.], BoxFlag::Clip, 0),
        (INNER, BOX, [0., 0., 50., 50.], BoxFlag::Clip, 0),
        (FIXED_NODE, INNER, [140., 10., 40., 30.], BoxFlag::Fixed, RED),
        (PLAIN, INNER, [60., 60., 40., 30.], 0, GREEN),
    ] {
        tx.create(id).unwrap();
        if parent == 0 { tx.set_root(id).unwrap(); } else { tx.insert(id, parent, 0).unwrap(); }
        tx.set_box(id, BoxRec { x, y, w, h, flags, opacity: 1., ..Default::default() }).unwrap();
        let radius = if flags & BoxFlag::Clip != 0 { radius } else { 0. };
        tx.set_paint(id, PaintRec { background, radius, ..Default::default() }).unwrap();
    }
    tx.value_bind(FIXED_NODE, Prop::X, VX).unwrap();
    let none = f32::NAN;
    let drag = GestureRec { kind: GestureKind::Drag, vx: VX, minX: none, maxX: none, minY: none, maxY: none, minScale: none, maxScale: none, ..Default::default() };
    tx.bind_gesture(FIXED_NODE, drag, &[]).unwrap();
    t.commit(&mut tx).unwrap();
    c.frame(16.);
    (t, c)
}

/// The box in the window, with round corners (two layers of them), and out of the window.
const SHAPES: [([f32; 2], f32); 4] = [([0., 30.], 0.), ([0., 30.], 12.), ([0., -80.], 0.), ([0., -80.], 12.)];

#[test]
fn a_fixed_node_is_drawn_outside_the_boxes_that_clip() {
    for (at, radius) in SHAPES {
        let (_t, mut c) = scene(at, radius);
        let mut pixel = |x: usize, y: usize| c.backend.read_back()[y * 200 + x].to_le_bytes();
        assert_eq!(pixel(160, 25), [255, 0, 0, 255], "{at:?} {radius}");
        let green = [at[0] + 80., at[1] + 75.];
        if green[1] >= 0. {
            assert_eq!(pixel(green[0] as usize, green[1] as usize), [255; 4], "{at:?} {radius}: the other one stays clipped");
        }
    }
}

#[test]
fn a_fixed_node_is_dragged_outside_the_boxes_that_clip() {
    for (at, radius) in SHAPES {
        let (mut t, mut c) = scene(at, radius);
        let green = [f64::from(at[0]) + 80., f64::from(at[1]) + 75.];
        assert_ne!(c.gesture_hit(c.root, green[0], green[1], 0), c.lookup(PLAIN), "{at:?} {radius}");
        for (phase, x, time) in [(PointerPhase::Down, 150., 0.), (PointerPhase::Move, 130., 16.), (PointerPhase::Up, 130., 32.)] {
            assert!(t.input(Input { kind: InputKind::Pointer, id: 0, phase, press: 1, time, dx: x, dy: 20. }));
            c.frame(16.);
        }
        assert_eq!(t.presented(FIXED_NODE).unwrap().x, 120., "{at:?} {radius}");
        let mut kinds = vec![];
        while let Some(e) = t.poll() { if e.id == FIXED_NODE { kinds.push(e.kind); } }
        assert!(kinds.contains(&CompositorEventKind::GestureStart) && kinds.contains(&CompositorEventKind::GestureEnd), "{at:?} {radius}: {kinds:?}");
    }
}

#[test]
fn rounded_and_bordered_clip_excludes_clipped_corners_while_keeping_fixed_descendants() {
    use crate::ui::{hit_test::UiHitTree, producer::Producer, tree::Ui};
    let mut ui = Ui::default();
    let root = ui.create_element(1);
    let clip_box = ui.create_element(1);
    let inner_btn = ui.create_element(1);
    let fixed_btn = ui.create_element(1);
    ui.insert(root, clip_box, 0);
    ui.insert(clip_box, inner_btn, 0);
    ui.insert(clip_box, fixed_btn, 0);
    for (n, w, h) in [(root, 200., 200.), (clip_box, 100., 100.), (inner_btn, 100., 100.), (fixed_btn, 20., 20.)] {
        ui.set_style_value(n, 0, 1, w);
        ui.set_style_value(n, 1, 1, h);
    }
    // overflowX/Y: hidden (34, 35 => 2), borderWidth: 10 (39), borderRadius: 50 (40)
    ui.set_style_value(clip_box, 34, 1, 2.);
    ui.set_style_value(clip_box, 35, 1, 2.);
    ui.set_style_value(clip_box, 39, 1, 10.);
    ui.set_style_value(clip_box, 40, 1, 50.);
    // position: fixed (9 => 4) at left: 120 (2), top: 120 (3) — completely outside clip_box!
    ui.set_style_value(fixed_btn, 9, 1, 4.);
    ui.set_style_value(fixed_btn, 2, 1, 120.);
    ui.set_style_value(fixed_btn, 3, 1, 120.);
    ui.layout(root, 200., 200.);

    // Outside rounded inner border of clip_box (e.g. (80, 15): distance 46.1 > inner radius 40, < outer radius 50):
    // inner_btn is clipped, clip_box itself still owns its box.
    let tree = UiHitTree { ui: &ui, transport: None, root };
    assert_eq!(tree.pick(80., 15.), clip_box, "T1 clips inner_btn outside rounded inner border");
    assert_eq!(tree.pick(50., 50.), inner_btn, "T1 hits inner_btn inside rounded inner border");
    assert_eq!(tree.pick(125., 125.), fixed_btn, "T1 still hits fixed descendant outside ancestor clip");

    let mut t = Transport::new(Config { width: 200, height: 200, max_slots: 16, ..Config::default() }).unwrap();
    let mut c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
    let mut tx = Producer::new(root).generate(&mut ui).tx;
    t.commit(&mut tx).unwrap();
    c.frame(0.);
    let gid = |h: i64| c.lookup(crate::ui::scene::group_id(h as u32));
    assert_eq!(c.gesture_hit(c.root, 80., 15., 0), gid(clip_box), "T0 clips inner_btn outside rounded inner border");
    assert_eq!(c.gesture_hit(c.root, 50., 50., 0), gid(inner_btn), "T0 hits inner_btn inside rounded inner border");
    assert_eq!(c.gesture_hit(c.root, 125., 125., 0), gid(fixed_btn), "T0 still hits fixed descendant outside ancestor clip");
}
