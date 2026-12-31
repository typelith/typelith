//! Paths on the compositor thread. Headless, CPU reference backend: pixels drawn by UploadPath / SetPath,
//! trim Animate / Keyframes / value bindings advancing frame by frame on the compositor (a of AnimationEnd = property number), KeepStart, the group still drawing after ReleasePath,
//! AnimateColor on the Fill / Stroke slots.
use super::*;

use crate::transport::{Config, Transaction, Transport};

const DT: f64 = 1000.0 / 60.0;
const ROOT: u32 = 1;
const NODE: u32 = 2;
const RED: u32 = 0xff0000ff;
const BLUE: u32 = 0x0000ffff;

fn scene() -> (Transport, Comp) {
    let t = Transport::new(Config { width: 100, height: 100, max_slots: 64, ..Config::default() }).unwrap();
    let c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(100, 100)));
    (t, c)
}
fn commit(t: &mut Transport, f: impl FnOnce(&mut Transaction)) {
    let mut tx = Transaction::new();
    f(&mut tx);
    t.commit(&mut tx).unwrap();
}
/// Root (white 100 × 100) + an 80 × 80 group at (10, 10).
fn base(tx: &mut Transaction) {
    for (id, parent, rect) in [(ROOT, 0, [0., 0., 100., 100.]), (NODE, ROOT, [10., 10., 80., 80.])] {
        tx.create(id).unwrap();
        if parent != 0 {
            tx.insert(id, parent, 0).unwrap();
        }
        tx.set_box(id, BoxRec { x: rect[0], y: rect[1], w: rect[2], h: rect[3], opacity: 1., ..Default::default() }).unwrap();
    }
    tx.set_root(ROOT).unwrap();
    tx.set_paint(ROOT, PaintRec { background: 0xffffffff, ..Default::default() }).unwrap();
}
fn upload(tx: &mut Transaction, id: u32, d: &str) {
    let (p, err) = lapis_path::PathData::parse(d);
    assert!(err.is_none());
    let (verbs, points) = p.to_raw();
    tx.upload_path(id, &verbs, &points).unwrap();
}
fn set(fill: Option<u32>, stroke: Option<(u32, f32)>, start: f32, end: f32, flags: u32) -> SetPathRec {
    let mut f = flags;
    if fill.is_some() {
        f |= PathFlag::HasFill;
    }
    if stroke.is_some() {
        f |= PathFlag::HasStroke;
    }
    SetPathRec {
        path: 1,
        flags: f,
        fill: fill.unwrap_or(0),
        stroke: stroke.map_or(0, |s| s.0),
        strokeWidth: stroke.map_or(1.0, |s| s.1),
        miterLimit: 4.0,
        capJoin: 0,
        start,
        end,
        m0: 1.0,
        m3: 1.0,
        ..Default::default()
    }
}
/// Pixel (x, y) as 0xRRGGBBAA.
fn px(c: &mut Comp, x: i32, y: i32) -> u32 {
    let v = c.backend.read_back()[(y * 100 + x) as usize];
    let [r, g, b, a] = v.to_le_bytes();
    u32::from_be_bytes([r, g, b, a])
}
fn events(t: &mut Transport) -> Vec<Event> {
    let mut out = vec![];
    while let Some(e) = t.poll() {
        out.push(e);
    }
    out
}

/// A ring (group local coordinates, center (40, 40), radius 30, clockwise from the top).
const RING: &str = "M40 10 A30 30 0 0 1 40 70 A30 30 0 0 1 40 10 Z";

#[test]
fn fill_and_stroke_are_drawn_where_the_geometry_is() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, "M10 10 H70 V70 H10 Z");
        tx.set_path(NODE, set(Some(RED), Some((BLUE, 4.0)), 0.0, 1.0, 0), &[]).unwrap();
    });
    c.frame(DT);
    // Fill inside, stroke on the edge (above the fill), white outside.
    assert_eq!(px(&mut c, 50, 50), RED);
    assert_eq!(px(&mut c, 20, 50), BLUE);
    assert_eq!(px(&mut c, 15, 50), 0xffffffff);
    // Remove the path: draws nothing.
    commit(&mut t, |tx| tx.set_path(NODE, SetPathRec { path: 0, ..Default::default() }, &[]).unwrap());
    c.frame(DT);
    assert_eq!(px(&mut c, 50, 50), 0xffffffff);
}

#[test]
fn evenodd_leaves_the_overlap_empty() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, "M0 0 H60 V60 H0 Z M20 20 H40 V40 H20 Z");
        tx.set_path(NODE, set(Some(RED), None, 0.0, 1.0, PathFlag::EvenOdd), &[]).unwrap();
    });
    c.frame(DT);
    assert_eq!(px(&mut c, 15, 15), RED);
    assert_eq!(px(&mut c, 40, 40), 0xffffffff, "evenodd hole");
    commit(&mut t, |tx| tx.set_path(NODE, set(Some(RED), None, 0.0, 1.0, 0), &[]).unwrap());
    c.frame(DT);
    assert_eq!(px(&mut c, 40, 40), RED, "nonzero: same winding fills the inner square");
}

#[test]
fn trim_animates_on_the_compositor_and_ends_with_animation_end() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, RING);
        tx.set_path(NODE, set(None, Some((BLUE, 6.0)), 0.0, 0.25, 0), &[]).unwrap();
    });
    c.frame(DT);
    events(&mut t);
    // A quarter turn: present top right (near (10 + 61, 10 + 19)), absent on the left.
    let left = (10 + 10, 10 + 40);
    assert_eq!(px(&mut c, left.0, left.1), 0xffffffff);
    // The end is at 3 o'clock ((70, 40)): nothing at bottom right (half past 4) or bottom.
    assert_ne!(px(&mut c, 10 + 70, 10 + 40 - 4), 0xffffffff);
    assert_eq!(px(&mut c, 10 + 61, 10 + 61), 0xffffffff, "4:30 is past strokeEnd 0.25");
    assert_eq!(px(&mut c, 10 + 40, 10 + 70), 0xffffffff, "the bottom is past strokeEnd 0.25");
    assert_ne!(px(&mut c, 10 + 61, 10 + 19), 0xffffffff);
    commit(&mut t, |tx| {
        let m = Motion { kind: MotionKind::Curve, duration: 100.0, p0: 0.0, p1: 0.0, p2: 1.0, p3: 1.0 };
        tx.animate(NODE, AnimateRec { prop: Prop::StrokeEnd, target: 1.0, motion: m, ..Default::default() }).unwrap();
    });
    let mut drawn_at = None;
    for f in 0..10 {
        c.frame(DT);
        if drawn_at.is_none() && px(&mut c, left.0, left.1) != 0xffffffff {
            drawn_at = Some(f);
        }
    }
    // Linear 100 ms: the left side (3/4 of the arc length) is drawn around frame 5 (83 ms); the full turn after that.
    let f = drawn_at.expect("the trim reaches the left side");
    assert!((3..=6).contains(&f), "drawn at frame {f}");
    let ends: Vec<f64> = events(&mut t).iter().filter(|e| e.kind == CompositorEventKind::AnimationEnd && e.id == NODE).map(|e| e.a).collect();
    assert_eq!(ends, vec![Prop::StrokeEnd as f64]);
}

#[test]
fn keyframes_and_value_binding_drive_the_trim_and_keep_trim_protects_it() {
    let (mut t, mut c) = scene();
    const V: u32 = 6 | 1 << 24;
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, RING);
        tx.set_path(NODE, set(None, Some((BLUE, 6.0)), 0.0, 1.0, 0), &[]).unwrap();
        // StrokeEnd keyframes are multiplicative: one play from 1 → 0, stopping at the end (Forwards).
        let keys = [LoopKey { offset: 0.0, value: 1.0, x1: 0.0, y1: 0.0, x2: 1.0, y2: 1.0 }, LoopKey { offset: 1.0, value: 0.0, x1: 0.0, y1: 0.0, x2: 1.0, y2: 1.0 }];
        tx.keyframes(NODE, KeyframesRec { prop: Prop::StrokeEnd, period: 50.0, iterations: 1.0, fill: KeyFill::Forwards, ..Default::default() }, &keys).unwrap();
    });
    for _ in 0..6 {
        c.frame(DT);
    }
    // Finished at 0: draws nothing.
    assert_eq!(px(&mut c, 10 + 61, 10 + 19), 0xffffffff);
    // Value binding: StrokeStart bound to V; a SetPath with KeepStart does not change it.
    commit(&mut t, |tx| {
        tx.keyframes(NODE, KeyframesRec { prop: Prop::StrokeEnd, ..Default::default() }, &[]).unwrap();
        tx.value_create(V, 0, 0.5).unwrap();
        tx.value_bind(NODE, Prop::StrokeStart, V).unwrap();
    });
    c.frame(DT);
    // [0.5, 1]: the left half is there, the top right is not.
    assert_eq!(px(&mut c, 10 + 61, 10 + 19), 0xffffffff);
    assert_ne!(px(&mut c, 10 + 10, 10 + 40), 0xffffffff);
    commit(&mut t, |tx| tx.set_path(NODE, set(None, Some((BLUE, 6.0)), 0.0, 1.0, PathFlag::KeepStart), &[]).unwrap());
    c.frame(DT);
    assert_eq!(px(&mut c, 10 + 61, 10 + 19), 0xffffffff, "KeepStart leaves the bound start alone");
}

#[test]
fn released_path_stays_drawn_while_a_group_uses_it_and_fill_color_transitions() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, "M10 10 H70 V70 H10 Z");
        tx.set_path(NODE, set(Some(RED), None, 0.0, 1.0, 0), &[]).unwrap();
        tx.release_path(1).unwrap();
    });
    c.frame(DT);
    assert_eq!(px(&mut c, 50, 50), RED);
    // transition-colors: with anim = Colors in SetPath the color travels in premultiplied OKLab.
    commit(&mut t, |tx| {
        let mut r = set(Some(BLUE), None, 0.0, 1.0, 0);
        r.anim = PaintAnim::Colors;
        r.motion = Motion { kind: MotionKind::Curve, duration: 100.0, p0: 0.0, p1: 0.0, p2: 1.0, p3: 1.0 };
        tx.set_path(NODE, r, &[]).unwrap();
    });
    c.frame(DT);
    let mid = px(&mut c, 50, 50);
    assert!(mid != RED && mid != BLUE, "mid-transition {mid:08x}");
    for _ in 0..8 {
        c.frame(DT);
    }
    assert_eq!(px(&mut c, 50, 50), BLUE);
    // AnimateColor on the Fill slot.
    commit(&mut t, |tx| {
        let m = Motion { kind: MotionKind::None, ..Default::default() };
        tx.animate_color(NODE, AnimColorRec { slot: ColorSlot::Fill, target: RED, motion: m, ..Default::default() }).unwrap();
    });
    c.frame(DT);
    assert_eq!(px(&mut c, 50, 50), RED);
    assert_eq!(c.debug_paint(NODE, ColorSlot::Fill), RED as f64);
}

#[test]
fn dashes_leave_gaps() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, "M0 40 H80");
        tx.set_path(NODE, set(None, Some((BLUE, 4.0)), 0.0, 1.0, 0), &[10.0, 10.0]).unwrap();
    });
    c.frame(DT);
    // Group from (10, 10): the line is at y = 50; [0, 10) drawn, [10, 20) empty.
    assert_ne!(px(&mut c, 15, 50), 0xffffffff);
    assert_eq!(px(&mut c, 25, 50), 0xffffffff);
    assert_ne!(px(&mut c, 35, 50), 0xffffffff);
}

// ───────── Gradients, clipPath, culling and merging of large paths ─────────

fn gradient(tx: &mut Transaction, id: u32, kind: u32, units: u32, p: [f32; 6], stops: &[(f32, u32)]) {
    let r = GradientRec { kind, units, spread: 0, p0: p[0], p1: p[1], p2: p[2], p3: p[3], p4: p[4], p5: p[5], ..Default::default() };
    let words: Vec<u32> = stops.iter().flat_map(|&(o, c)| [o.to_bits(), c]).collect();
    tx.upload_gradient(id, r, &words).unwrap();
}

#[test]
fn gradient_fill_follows_the_object_bounding_box() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, "M10 10 H70 V70 H10 Z");
        // Vertical: red top, blue bottom (objectBoundingBox: 0..1 of the path bounds).
        gradient(tx, 7, GradientKind::Linear, 1, [0.0, 0.0, 0.0, 1.0, 0.0, 0.0], &[(0.0, RED), (1.0, BLUE)]);
        let mut r = set(Some(7 << 8 | 255), None, 0.0, 1.0, PathFlag::FillGradient);
        r.path = 1;
        tx.set_path(NODE, r, &[]).unwrap();
    });
    c.frame(DT);
    // Group at (10, 10), path from (20, 20) to (80, 80): near red at the top, near blue at the bottom, half each in the middle.
    let top = px(&mut c, 50, 21);
    let bottom = px(&mut c, 50, 78);
    let mid = px(&mut c, 50, 50);
    assert!(top >> 24 > 0xf0 && (top >> 8) & 255 < 0x10, "{top:08x}");
    assert!(bottom >> 24 < 0x10 && (bottom >> 8) & 255 > 0xf0, "{bottom:08x}");
    assert!((mid >> 24).abs_diff(0x80) <= 3 && ((mid >> 8) & 255).abs_diff(0x80) <= 3, "{mid:08x}");
    // Opacity (low 8 bits) multiplies the gradient.
    commit(&mut t, |tx| {
        let r = set(Some(7 << 8), None, 0.0, 1.0, PathFlag::FillGradient);
        tx.set_path(NODE, r, &[]).unwrap();
    });
    c.frame(DT);
    assert_eq!(px(&mut c, 50, 50), 0xffffffff, "fillOpacity 0: not drawn");
    // After ReleaseGradient the group still draws (it holds its own).
    commit(&mut t, |tx| {
        tx.release_gradient(7).unwrap();
        tx.set_path(NODE, set(Some(7 << 8 | 255), None, 0.0, 1.0, PathFlag::FillGradient), &[]).unwrap();
    });
    c.frame(DT);
    assert_eq!(px(&mut c, 50, 50), mid);
}

#[test]
fn radial_gradient_is_centered_in_user_space() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, "M0 0 H80 V80 H0 Z");
        gradient(tx, 3, GradientKind::Radial, 0, [40.0, 40.0, 40.0, 40.0, 40.0, 0.0], &[(0.0, RED), (1.0, BLUE)]);
        tx.set_path(NODE, set(Some(3 << 8 | 255), None, 0.0, 1.0, PathFlag::FillGradient), &[]).unwrap();
    });
    c.frame(DT);
    assert!(px(&mut c, 50, 50) >> 24 > 0xf0, "center red");
    assert_eq!(px(&mut c, 12, 12), BLUE, "corners pad to the last stop");
    // Points on the same radius have the same color.
    // Pixel centers are at +0.5: (69, y) and (30, y) are both 19.5 from the circle center (device (50, 50)).
    assert_eq!(px(&mut c, 69, 50), px(&mut c, 30, 50));
    assert_eq!(px(&mut c, 50, 69), px(&mut c, 50, 30));
}

#[test]
fn clip_path_cuts_the_group_and_its_subtree() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        // Group background red, child blue; clipped to a circle of radius 30 at (40, 40) in the group.
        tx.set_paint(NODE, PaintRec { background: RED, ..Default::default() }).unwrap();
        tx.create(3).unwrap();
        tx.insert(3, NODE, 0).unwrap();
        tx.set_box(3, BoxRec { x: 40.0, y: 0.0, w: 40.0, h: 80.0, opacity: 1., ..Default::default() }).unwrap();
        tx.set_paint(3, PaintRec { background: BLUE, ..Default::default() }).unwrap();
        upload(tx, 9, RING);
        tx.set_clip(NODE, ClipRec { path: 9, m0: 1.0, m3: 1.0, ..Default::default() }).unwrap();
    });
    c.frame(DT);
    assert_eq!(px(&mut c, 30, 50), RED, "inside the circle: the group's background");
    assert_eq!(px(&mut c, 70, 50), BLUE, "inside the circle: the child");
    assert_eq!(px(&mut c, 12, 12), 0xffffffff, "outside the circle: cut");
    assert_eq!(px(&mut c, 88, 88), 0xffffffff, "the child is cut too");
    // Antialiasing on the edge: the row y = 55 of the group goes from outside white to partially covered pixels to red.
    let row: Vec<u32> = (10..40).map(|x| px(&mut c, x, 65)).collect();
    assert!(row.iter().any(|&p| p != RED && p != 0xffffffff), "antialiased edge {row:08x?}");
    // Remove the clip.
    commit(&mut t, |tx| tx.set_clip(NODE, ClipRec { path: 0, ..Default::default() }).unwrap());
    c.frame(DT);
    assert_eq!(px(&mut c, 12, 12), RED);
}

/// Without room for its mask a clipped group is drawn without the clip, as one that is too large is: what can be pressed is seen.
#[test]
fn a_clipped_group_is_drawn_when_the_masks_have_no_room() {
    let (mut t, mut c) = scene();
    c.list.limit_paths(100);
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 9, RING);
        // The first of two groups takes the room
        for (id, x, color) in [(3, 0., RED), (4, 40., BLUE)] {
            tx.create(id).unwrap();
            tx.insert(id, NODE, 0).unwrap();
            tx.set_box(id, BoxRec { x, y: 0., w: 40., h: 80., opacity: 1., ..Default::default() }).unwrap();
            tx.set_paint(id, PaintRec { background: color, ..Default::default() }).unwrap();
            tx.set_clip(id, ClipRec { path: 9, m0: 1.0, m3: 1.0, ..Default::default() }).unwrap();
        }
    });
    c.frame(DT);
    assert_eq!([px(&mut c, 40, 50), px(&mut c, 11, 11)], [RED, 0xffffffff], "clipped");
    assert_eq!([px(&mut c, 80, 50), px(&mut c, 52, 12)], [BLUE; 2], "not clipped");
}

#[test]
fn large_paths_are_culled_and_merged_without_changing_visible_pixels() {
    // A zigzag of ten thousand segments, mostly off screen; stroke (no trim / dashes) and fill are both culled by the visible area, and the picture equals the same line with only the visible part.
    let mut d = String::from("M-5000 50");
    for i in 1..10000 {
        d += &format!(" L{} {}", -5000 + i, 50 + (i % 7) * 3);
    }
    let draw = |d: &str, fill: bool| {
        let (mut t, mut c) = scene();
        commit(&mut t, |tx| {
            base(tx);
            upload(tx, 1, d);
            let r = if fill { set(Some(RED), None, 0.0, 1.0, 0) } else { set(None, Some((BLUE, 2.0)), 0.0, 1.0, 0) };
            tx.set_path(NODE, r, &[]).unwrap();
        });
        c.frame(DT);
        let fb = c.backend.read_back().to_vec();
        (c, fb)
    };
    let (c_big, big) = draw(&d, false);
    let pb = c_big.nodes.iter().find_map(|n| n.path.as_ref()).unwrap();
    assert!(pb.culled_points().is_some_and(|n| n < 400), "culled to the visible region: {:?}", pb.culled_points());
    // Only the visible segment (same points, off-screen ones cut).
    let mut small = String::from("M-200 50");
    for i in 4801..5300 {
        small += &format!(" L{} {}", -5000 + i, 50 + (i % 7) * 3);
    }
    let (_, want) = draw(&small, false);
    assert_eq!(big, want, "culled stroke draws the same visible pixels");
    let (_, big_fill) = draw(&(d.clone() + " L5000 -9000 L-5000 -9000 Z"), true);
    assert!(big_fill.iter().any(|p| *p != 0xffffffff));
}

// The recorder's settle test sees a finite animation and an exit as motion and an infinite loop as none.
#[test]
fn motion_counts_finite_animation_and_ignores_loops() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, RING);
        tx.set_path(NODE, set(None, Some((BLUE, 6.0)), 0.0, 1.0, 0), &[]).unwrap();
    });
    c.frame(DT);
    assert!(!c.in_motion(), "nothing is moving");
    commit(&mut t, |tx| {
        let m = Motion { kind: MotionKind::Curve, duration: 100.0, p0: 0.0, p1: 0.0, p2: 1.0, p3: 1.0 };
        tx.animate(NODE, AnimateRec { prop: Prop::StrokeEnd, target: 0.5, motion: m, ..Default::default() }).unwrap();
    });
    c.frame(DT);
    assert!(c.in_motion(), "a 100 ms animation is in flight");
    for _ in 0..12 {
        c.frame(DT);
    }
    assert!(!c.in_motion(), "it finished");
    // iterations 0 is an infinite loop: never motion.
    commit(&mut t, |tx| {
        let keys = [LoopKey { offset: 0.0, value: 1.0, x1: 0.0, y1: 0.0, x2: 1.0, y2: 1.0 }, LoopKey { offset: 1.0, value: 0.0, x1: 0.0, y1: 0.0, x2: 1.0, y2: 1.0 }];
        tx.keyframes(NODE, KeyframesRec { prop: Prop::StrokeEnd, period: 50.0, iterations: 0.0, ..Default::default() }, &keys).unwrap();
    });
    for _ in 0..6 {
        c.frame(DT);
    }
    assert!(!c.in_motion(), "an infinite loop does not count");
}

#[test]
fn vector_hit_routes_pointer_gesture_and_wheel_through_the_same_geometry() {
    use crate::ui::{hit_test::UiHitTree, producer::Producer, scene::group_id, tree::{K_PATH, Ui}};
    let (mut t, mut c) = scene();
    let mut ui = Ui::default();
    let root = ui.create_element(1);
    let path = ui.create_element(K_PATH as i32);
    ui.insert(root, path, 0);
    ui.set_style_value(path, 0, 1, 100.);
    ui.set_style_value(path, 1, 1, 100.);
    assert_eq!(ui.set_path_data(path, Some("M0 0 H100 L0 100 Z")), None);
    assert_eq!(ui.set_clip_path(path, Some("M50 0 L100 50 L50 100 L0 50 Z"), false), None);
    ui.layout(root, 100., 100.);
    let mut tx = Transaction::new();
    Producer::new(root).prepare(&mut ui, Some(&t), &mut tx, false).unwrap();
    ui.paths.prepare(&mut tx, &ui.path_inputs(), &ui.clip_inputs()).unwrap();
    let id = group_id(path as u32);
    tx.scrollable(id, ScrollRec { contentW: 100., contentH: 200., ..Default::default() }).unwrap();
    t.commit(&mut tx).unwrap();
    c.frame(DT);
    let pointer = UiHitTree { ui: &ui, transport: Some(&t), root };
    // Along the diagonal: inside both, outside only the diamond, outside only the triangle.
    let hits = [35., 10., 65.].map(|p| (
        pointer.pick(p, p) == path,
        c.gesture_hit(c.root, p, p, 0) == c.lookup(id),
        c.wheel_at(p, p, 0., 1.) == id,
    ));
    assert_eq!(hits, [(true, true, true), (false, false, false), (false, false, false)]);
}

#[test]
fn vector_hit_rotated_svg_group_clips_descendants_and_passes_through_gaps() {
    use crate::ui::{hit_test::UiHitTree, producer::Producer, scene::group_id, tree::{K_SHAPE, K_SVG, Ui}};
    let (mut t, mut c) = scene();
    let mut ui = Ui::default();
    let svg = ui.create_element(K_SVG as i32);
    let group = ui.create_element(K_SHAPE as i32);
    let shape = ui.create_element(K_SHAPE as i32);
    ui.insert(svg, group, 0);
    ui.insert(group, shape, 0);
    ui.set_path_attrs(svg, &[]);
    let mut attrs = [f64::NAN; 30];
    attrs[24..].copy_from_slice(&[0., 1., -1., 0., 100., 0.]);
    ui.set_path_attrs(group, &attrs);
    assert_eq!(ui.set_clip_path(group, Some("M0 0 H50 V100 H0 Z"), false), None);
    assert_eq!(ui.set_path_data(shape, Some("M0 0 H100 L0 100 Z")), None);
    ui.layout(svg, 100., 100.);
    let mut tx = Transaction::new();
    Producer::new(svg).prepare(&mut ui, Some(&t), &mut tx, false).unwrap();
    ui.paths.prepare(&mut tx, &ui.path_inputs(), &ui.clip_inputs()).unwrap();
    t.commit(&mut tx).unwrap();
    c.frame(DT);
    let pointer = UiHitTree { ui: &ui, transport: Some(&t), root: svg };
    // The rotated clip admits y < 50 and the rotated triangle covers x > y.
    for (x, y, target) in [(80., 30., shape), (80., 70., svg), (20., 30., svg)] {
        assert_eq!(pointer.pick(x, y), target);
        assert_eq!(c.gesture_hit(c.root, x, y, 0), c.lookup(group_id(target as u32)));
    }
}

#[test]
fn vector_hit_updates_stroke_slop_mode_and_removed_geometry() {
    use crate::ui::{hit_test::UiHitTree, producer::Producer, scene::group_id, tree::{K_PATH, Ui}};
    let (mut t, mut c) = scene();
    let mut ui = Ui::default();
    let root = ui.create_element(1);
    let path = ui.create_element(K_PATH as i32);
    ui.insert(root, path, 0);
    ui.set_style_value(path, 0, 1, 100.);
    ui.set_style_value(path, 1, 1, 100.);
    assert_eq!(ui.set_path_data(path, Some("M0 50 H100")), None);
    let mut producer = Producer::new(root);
    let mut hits = vec![];
    for (mode, slop, clear) in [(2., 0., false), (2., 6., false), (4., 6., false), (3., 6., false), (2., 6., true)] {
        let mut attrs = [f64::NAN; 23];
        attrs[18] = 0.5;
        attrs[21] = mode;
        attrs[22] = slop;
        ui.set_path_attrs(path, &attrs);
        if clear { ui.set_path_data(path, None); }
        ui.layout(root, 100., 100.);
        let mut tx = Transaction::new();
        let (next, _) = producer.prepare(&mut ui, Some(&t), &mut tx, false).unwrap();
        let delta = ui.paths.prepare(&mut tx, &ui.path_inputs(), &ui.clip_inputs()).unwrap();
        t.commit(&mut tx).unwrap();
        next.commit_baseline(&mut producer, &mut ui);
        ui.paths.acknowledge(delta);
        c.frame(DT);
        let pointer = UiHitTree { ui: &ui, transport: Some(&t), root };
        hits.push([25., 75.].map(|x| (
            pointer.pick(x, 55.) == path,
            c.gesture_hit(c.root, x, 55., 0) == c.lookup(group_id(path as u32)),
        )));
    }
    let yes = (true, true);
    let no = (false, false);
    assert_eq!(hits, [[no, no], [yes, no], [no, no], [yes, yes], [no, no]]);
}

/// A box with rounded corners and a border on some sides only is a curve that goes on to where it ends, not four straight lines cut by
/// the outline: the spinner (a circle without its top side), and a side of its own width.
#[test]
fn the_border_of_a_rounded_box_follows_its_curve_without_one_side() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        tx.set_box(NODE, BoxRec { x: 10., y: 10., w: 40., h: 40., opacity: 1., ..Default::default() }).unwrap();
        tx.set_paint(NODE, PaintRec { radius: 20., borderWidth: 4., borderColor: RED, borderRight: 4., borderBottom: 4., borderLeft: 4., ..Default::default() }).unwrap();
    });
    c.frame(0.0);
    let at = |c: &mut Comp, degrees: f32, radius: f32| {
        let (sin, cos) = degrees.to_radians().sin_cos();
        px(c, (30. + radius * cos).floor() as i32, (30. + radius * sin).floor() as i32)
    };
    for degrees in (0..=180).step_by(5) {
        assert_eq!(at(&mut c, degrees as f32, 18.), RED, "the line at {degrees}");
        assert_eq!(at(&mut c, degrees as f32, 14.), 0xffffffff, "inside at {degrees}");
    }
    assert_eq!(px(&mut c, 30, 12), 0xffffffff, "no line on top");
}

/// A line thinner than a pixel is drawn a pixel wide and paler. Only the paleness changes with its width, and it has to.
#[test]
fn a_thin_line_changes_with_its_width() {
    let drawn = |t: &mut Transport, c: &mut Comp, width: f32| {
        commit(t, |tx| tx.set_path(NODE, set(None, Some((0xff, width)), 0.0, 1.0, 0), &[]).unwrap());
        c.frame(DT);
        px(c, 50, 20)
    };
    let new = || {
        let (mut t, c) = scene();
        commit(&mut t, |tx| {
            base(tx);
            upload(tx, 1, "M0 10.5 H80");
        });
        (t, c)
    };
    let (mut t, mut c) = new();
    for (width, grey) in [(0.25, 0xbf), (0.75, 0x40), (1.0, 0), (0.25, 0xbf)] {
        let (mut t1, mut c1) = new();
        let v = drawn(&mut t, &mut c, width);
        assert_eq!(v, drawn(&mut t1, &mut c1, width), "width {width}");
        assert!((v >> 24).abs_diff(grey) <= 1, "width {width}: {v:08x}");
    }
}

/// A trim value that is taken off while another stays bound leaves that end of the path as the path says.
#[test]
fn an_unbound_trim_end_goes_back_while_the_other_stays_bound() {
    let (mut t, mut c) = scene();
    const V: u32 = 6 | 1 << 24;
    commit(&mut t, |tx| {
        base(tx);
        upload(tx, 1, RING);
        tx.value_create(V, 0, 0.25).unwrap();
        tx.set_path(NODE, set(None, Some((BLUE, 6.0)), 0.0, 1.0, PathFlag::KeepStart | PathFlag::KeepEnd), &[]).unwrap();
        tx.value_bind(NODE, Prop::StrokeStart, V).unwrap();
        tx.value_bind(NODE, Prop::StrokeEnd, V).unwrap();
    });
    c.frame(DT);
    let trim = |c: &Comp| [Prop::StrokeStart, Prop::StrokeEnd].map(|p| c.nodes[c.lookup(NODE) as usize].value(p));
    assert_eq!(trim(&c), [0.25, 0.25]);
    // What the UI sends when `strokeStart` is no longer a value: the path again, then the unbinding.
    commit(&mut t, |tx| {
        tx.set_path(NODE, set(None, Some((BLUE, 6.0)), 0.0, 1.0, PathFlag::KeepEnd), &[]).unwrap();
        tx.value_bind(NODE, Prop::StrokeStart, 0).unwrap();
    });
    c.frame(DT);
    assert_eq!(trim(&c), [0.0, 0.25]);
}

/// What the children of a turned group draw outside its box is turned with it, not cut off.
#[test]
fn a_turned_group_keeps_what_its_children_draw_outside_it() {
    type Style = fn(&mut Transaction);
    let cases: [(&str, [f32; 4], Style, (i32, i32)); 4] = [
        ("translated", [0., 0., 20., 20.], |tx| tx.animate(3, AnimateRec { prop: Prop::X, target: 30., ..Default::default() }).unwrap(), (50, 80)),
        ("scaled", [0., 0., 20., 20.], |tx| tx.animate(3, AnimateRec { prop: Prop::ScaleX, target: 3., ..Default::default() }).unwrap(), (50, 25)),
        ("turned", [0., 8., 60., 4.], |tx| tx.animate(3, AnimateRec { prop: Prop::Rotate, target: 90., ..Default::default() }).unwrap(), (75, 70)),
        ("shadowed", [0., 0., 20., 20.], |tx| tx.set_paint(3, PaintRec { background: RED, shadowColor: RED, shadowY: 30., ..Default::default() }).unwrap(), (20, 50)),
    ];
    for (name, [x, y, w, h], style, at) in cases {
        let (mut t, mut c) = scene();
        commit(&mut t, |tx| {
            base(tx);
            tx.set_box(NODE, BoxRec { x: 40., y: 40., w: 20., h: 20., opacity: 1., ..Default::default() }).unwrap();
            tx.animate(NODE, AnimateRec { prop: Prop::Rotate, target: 90., ..Default::default() }).unwrap();
            tx.create(3).unwrap();
            tx.insert(3, NODE, 0).unwrap();
            tx.set_box(3, BoxRec { x, y, w, h, opacity: 1., ..Default::default() }).unwrap();
            tx.set_paint(3, PaintRec { background: RED, ..Default::default() }).unwrap();
            style(tx);
        });
        c.frame(DT);
        assert_eq!(px(&mut c, at.0, at.1), RED, "{name}");
    }
}

/// A box longer than a layer can be is still turned: only what is seen has to fit into the layer.
#[test]
fn a_box_longer_than_a_layer_is_still_turned() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        tx.set_box(NODE, BoxRec { x: -2950., y: 45., w: 6000., h: 10., opacity: 1., ..Default::default() }).unwrap();
        tx.set_paint(NODE, PaintRec { background: RED, ..Default::default() }).unwrap();
        tx.animate(NODE, AnimateRec { prop: Prop::Rotate, target: 90., ..Default::default() }).unwrap();
    });
    c.frame(DT);
    assert_eq!(px(&mut c, 50, 10), RED, "upright");
    assert_eq!(px(&mut c, 10, 50), 0xffffffff, "no longer flat");
}

/// An element on its way out stays where it was among its parent's children: inside the parent's clip, below the siblings that
/// are painted after it, and it scrolls with them.
#[test]
fn an_exiting_element_is_painted_where_it_was() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        tx.set_box(NODE, BoxRec { x: 20., y: 20., w: 40., h: 40., opacity: 1., ..Default::default() }).unwrap();
        tx.scrollable(NODE, ScrollRec { contentW: 40., contentH: 100., ..Default::default() }).unwrap();
        // 3 reaches 10 below its parent; 4, painted after it, covers its right half.
        for (id, rect, color) in [(3, [0., 30., 20., 20.], RED), (4, [10., 30., 10., 20.], BLUE)] {
            tx.create(id).unwrap();
            tx.insert(id, NODE, 0).unwrap();
            tx.set_box(id, BoxRec { x: rect[0], y: rect[1], w: rect[2], h: rect[3], opacity: 1., ..Default::default() }).unwrap();
            tx.set_paint(id, PaintRec { background: color, ..Default::default() }).unwrap();
        }
    });
    c.frame(DT);
    commit(&mut t, |tx| {
        let motion = Motion { kind: MotionKind::Curve, duration: 1000., p2: 1., p3: 1., ..Default::default() };
        tx.remove(3, RemoveRec { dx: 0.01, scale: 1., opacity: 1., motion, ..Default::default() }).unwrap();
    });
    c.frame(DT);
    assert_eq!(px(&mut c, 25, 55), RED, "still there");
    assert_eq!(px(&mut c, 25, 65), 0xffffffff, "clipped by its parent");
    assert_eq!(px(&mut c, 35, 55), BLUE, "below the sibling after it");
    commit(&mut t, |tx| tx.animate(NODE, AnimateRec { prop: Prop::ScrollY, target: 10., ..Default::default() }).unwrap());
    c.frame(DT);
    assert_eq!(px(&mut c, 25, 45), RED, "scrolls with its siblings");
}

fn slow_remove(t: &mut Transport, id: u32) {
    commit(t, |tx| {
        let motion = Motion { kind: MotionKind::Curve, duration: 1000., p2: 1., p3: 1., ..Default::default() };
        tx.remove(id, RemoveRec { dx: 0.01, scale: 1., opacity: 1., motion, ..Default::default() }).unwrap();
    });
}
fn painted(tx: &mut Transaction, id: u32, parent: u32, [x, y, w, h]: [f32; 4], color: u32, flags: u32) {
    tx.create(id).unwrap();
    tx.insert(id, parent, 0).unwrap();
    tx.set_box(id, BoxRec { x, y, w, h, flags, opacity: 1., ..Default::default() }).unwrap();
    tx.set_paint(id, PaintRec { background: color, ..Default::default() }).unwrap();
}

/// A turned layer takes the size of what is seen of it, however far its children reach.
#[test]
fn a_turned_layer_is_no_larger_than_what_is_seen() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        tx.set_box(NODE, BoxRec { x: 40., y: 40., w: 20., h: 20., opacity: 1., ..Default::default() }).unwrap();
        tx.animate(NODE, AnimateRec { prop: Prop::Rotate, target: 90., ..Default::default() }).unwrap();
        painted(tx, 3, NODE, [3000., 3000., 20., 20.], RED, 0);
    });
    c.frame(DT);
    c.list.begin(100, 100);
    c.clip = ClipState::new(100, 100);
    c.render(c.root, 0., 0., 1., 1., 1.);
    let sizes: Vec<_> = c.list.finish(0).passes.iter().filter_map(|p| match p.target {
        Some(lapis_gpu::Target::Layer { width, height, .. }) => Some((width, height)),
        _ => None,
    }).collect();
    assert_eq!(sizes.len(), 1);
    assert!(sizes[0].0 <= 110 && sizes[0].1 <= 110, "{sizes:?}");
}

/// A fixed element that leaves is not hidden by the clip of the parent it left, as it was not while it was there.
#[test]
fn an_exiting_fixed_element_is_not_clipped() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        tx.set_box(NODE, BoxRec { x: 0., y: 0., w: 0., h: 0., flags: BoxFlag::Clip, opacity: 1., ..Default::default() }).unwrap();
        painted(tx, 3, NODE, [40., 40., 20., 20.], RED, BoxFlag::Fixed);
    });
    c.frame(DT);
    assert_eq!(px(&mut c, 50, 50), RED);
    slow_remove(&mut t, 3);
    c.frame(DT);
    assert_eq!(px(&mut c, 50, 50), RED);
}

/// The sibling an exiting element is painted before may go at once; the element stays below the siblings that were after it.
#[test]
fn an_exiting_element_keeps_its_place_when_the_next_sibling_goes() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        painted(tx, 3, NODE, [20., 20., 40., 40.], RED, 0);
        painted(tx, 4, NODE, [0., 0., 10., 10.], RED, 0);
        painted(tx, 5, NODE, [40., 20., 20., 40.], BLUE, 0);
    });
    c.frame(DT);
    slow_remove(&mut t, 3);
    commit(&mut t, |tx| tx.remove(4, RemoveRec::default()).unwrap());
    c.frame(DT);
    assert_eq!(px(&mut c, 30, 30), RED);
    assert_eq!(px(&mut c, 50, 30), BLUE);
}

/// What leaves a turned group is still drawn where it reaches outside the group.
#[test]
fn an_exiting_child_of_a_turned_group_is_not_cut() {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        base(tx);
        tx.set_box(NODE, BoxRec { x: 40., y: 40., w: 20., h: 20., opacity: 1., ..Default::default() }).unwrap();
        tx.animate(NODE, AnimateRec { prop: Prop::Rotate, target: 90., ..Default::default() }).unwrap();
        painted(tx, 3, NODE, [30., 0., 20., 20.], RED, 0);
    });
    c.frame(DT);
    slow_remove(&mut t, 3);
    c.frame(DT);
    assert_eq!(px(&mut c, 50, 80), RED);
}

/// A glyph too large for the atlas is still drawn, enlarged.
#[test]
fn a_huge_glyph_is_drawn() {
    let (mut t, mut c) = scene();
    commit(&mut t, base);
    c.frame(DT);
    for size in [500., 1200., 5000.] {
        c.list.begin(8000, 8000);
        c.clip = ClipState::new(8000, 8000);
        c.glyph(crate::atlas::glyph_of('H' as u32), 0., 6000., size, RED, 1., false);
        let tallest = c.list.finish(0).passes.iter().flat_map(|p| p.monos.iter()).map(|m| m.bounds.h).fold(0., f32::max);
        assert!(tallest > size / 2., "{size}: {tallest}");
    }
}

/// A glyph that fits nowhere has an empty entry, and one that only finds the atlas full is drawn after a reset.
#[test]
fn a_glyph_larger_than_the_atlas_is_empty_and_a_full_atlas_starts_again() {
    let (mut t, mut c) = scene();
    commit(&mut t, base);
    c.frame(DT);
    let h = crate::atlas::glyph_of('H' as u32);
    let too_large = crate::atlas::ATLAS as u32 * 2 * 4;
    assert_eq!((c.glyph_entry(h, too_large, false).w, c.glyph_entry(h, too_large, true).w), (0, 0));
    let resets = c.atlas.dirty_since(0, 0).0;
    for size in 600..620 {
        assert!(c.glyph_entry(h, size * 4, false).w > 0, "{size}");
    }
    assert!(c.atlas.dirty_since(0, 0).0 > resets);
}
