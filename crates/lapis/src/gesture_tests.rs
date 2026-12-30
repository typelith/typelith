//! Compositor gesture recognition, two layers:
//! - the recognizer alone ([`Gestures`] + value table, without Comp): release plans (snap, origin, back to edge, momentum), out-of-bounds elasticity, veto order, pinch;
//! - headless stepping of Comp: press → the presented position has changed on the very frame that crosses the threshold (0 frames); horizontal / vertical arbitration (a row's drag="x" against an outer vertical scroller);
//!   values restore after a veto; disable / enable; continuous velocity after release; TS set dropped while held and interrupting a rebound; deleting a node releases values.
//!
//! Physics after release uses only anim.rs channels (libm), so two runs of the same input give bit-identical values.
use super::*;

use crate::compositor::Comp;
use crate::transport::{Config, Transaction, Transport};

const DT: f64 = 1000.0 / 60.0;
const VX: u32 = 6 | 1 << 24;
const VY: u32 = 7 | 1 << 24;
const VS: u32 = 8 | 1 << 24;
const VR: u32 = 9 | 1 << 24;

// ───────── Recognizer (without Comp) ─────────

fn rec(flags: u32, f: impl FnOnce(&mut GestureRec)) -> GestureRec {
    let mut r = GestureRec {
        kind: GestureKind::Drag,
        flags,
        vx: VX,
        vy: VY,
        minX: f32::NAN,
        maxX: f32::NAN,
        minY: f32::NAN,
        maxY: f32::NAN,
        minScale: f32::NAN,
        maxScale: f32::NAN,
        ..GestureRec::default()
    };
    f(&mut r);
    r
}

fn table() -> ValueTable {
    let mut v = ValueTable::new(64);
    for vid in [VX, VY, VS, VR] {
        assert!(v.create(vid, 0, 0.0));
    }
    v
}

#[test]
fn release_plans_snap_origin_edges_and_momentum() {
    // Drawer: y in [100, 500], snap points 100 / 300 / 500, with momentum.
    let sheet = Binding::from_rec(&rec(GestureFlag::AxisY | GestureFlag::Momentum | GestureFlag::Elastic, |r| {
        r.minY = 100.0;
        r.maxY = 500.0;
        r.elastic = 0.5;
    }), &[100.0, 300.0, 500.0]);
    // Slow release: nearest snap point.
    assert_eq!(sheet.plan(1, 380.0, 0.0), Plan::Spring { target: 300.0, v0: 0.0 });
    assert_eq!(sheet.plan(1, 420.0, 0.0), Plan::Spring { target: 500.0, v0: 0.0 });
    // Flick up: the momentum rest point (380 − 1500·0.4995…) passes 100; clamped into range it snaps to 100 with continuous velocity.
    match sheet.plan(1, 380.0, -1500.0) {
        Plan::Spring { target, v0 } => assert_eq!((target, v0), (100.0, -1500.0)),
        p => panic!("{p:?}"),
    }
    // Return to origin takes precedence over everything.
    let card = Binding::from_rec(&rec(GestureFlag::SnapToOrigin | GestureFlag::Momentum, |_| {}), &[]);
    assert_eq!(card.plan(0, 42.0, 900.0), Plan::Spring { target: 0.0, v0: 900.0 });
    // Released out of bounds (pulled elastically): back to the edge.
    let row = Binding::from_rec(&rec(GestureFlag::AxisX | GestureFlag::Elastic | GestureFlag::Momentum, |r| {
        r.minX = -240.0;
        r.maxX = 0.0;
        r.elastic = 0.2;
    }), &[]);
    assert_eq!(row.plan(0, 12.0, 300.0), Plan::Spring { target: 0.0, v0: 300.0 });
    // Momentum inside the range: rest point still inside → decay; would overshoot → spring to the edge with the velocity.
    assert_eq!(row.plan(0, -100.0, -100.0), Plan::Decay { v0: -100.0 });
    assert_eq!(row.plan(0, -100.0, -2000.0), Plan::Spring { target: -240.0, v0: -2000.0 });
    // No momentum, no snapping, inside the range: stay; too small a velocity is not momentum either.
    let plain = Binding::from_rec(&rec(0, |_| {}), &[]);
    assert_eq!(plain.plan(0, 5.0, 800.0), Plan::Rest);
    assert_eq!(row.plan(0, -100.0, 4.0), Plan::Rest);
}

#[test]
fn elastic_and_hard_constraints() {
    let soft = Binding::from_rec(&rec(GestureFlag::Elastic, |r| {
        r.minX = 0.0;
        r.maxX = 100.0;
        r.elastic = 0.5;
    }), &[]);
    assert_eq!(soft.constrain(0, 50.0), 50.0);
    assert_eq!(soft.constrain(0, 140.0), 120.0);
    assert_eq!(soft.constrain(0, -40.0), -20.0);
    // No Elastic bit: hard bounds (the elastic field is ignored).
    let hard = Binding::from_rec(&rec(0, |r| {
        r.minX = 0.0;
        r.maxX = 100.0;
        r.elastic = 0.5;
    }), &[]);
    assert_eq!(hard.constrain(0, 140.0), 100.0);
    // NaN = unbounded.
    assert_eq!(hard.constrain(1, -1e6), -1e6);
    // min > max: treated as a single point.
    let point = Binding::from_rec(&rec(0, |r| {
        r.minX = 10.0;
        r.maxX = -10.0;
    }), &[]);
    assert_eq!(point.constrain(0, 50.0), 10.0);
}

/// Recognizer alone: node 7 is a freely draggable card and the only candidate.
fn drag_one(values: &mut ValueTable, g: &mut Gestures, flags: u32) {
    g.bind(values, 7, Binding::from_rec(&rec(flags, |_| {}), &[]));
    g.down(values, 0, 1, 10.0, 10.0, 0.0, vec![Cand::Drag(7)]);
}

/// The table both recognizers run (TS: packages/lapis/test/ui/gestures.test.mjs). Each case drives the real
/// recognizer: press, one move by (dx, dy), then a started drag (accept), a rejected candidate (reject) or neither (wait).
#[test]
fn drag_recognition_matches_the_shared_table() {
    let doc: serde_json::Value = serde_json::from_str(include_str!("../../../packages/lapis/test/fixtures/gesture-cases.json")).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert!(cases.len() >= 40);
    for (k, case) in cases.iter().enumerate() {
        let num = |f: &str| case[f].as_f64().unwrap();
        let axis = match case["axis"].as_str().unwrap() { "x" => GestureFlag::AxisX, "y" => GestureFlag::AxisY, _ => 0 };
        let lock = if case["directionLock"].as_bool().unwrap() { GestureFlag::DirectionLock } else { 0 };
        let (dx, dy) = (num("dx"), num("dy"));
        let mut v = table();
        let mut g = Gestures::default();
        g.bind(&mut v, 7, Binding::from_rec(&rec(axis | lock, |r| r.threshold = num("threshold") as f32), &[]));
        g.down(&mut v, 0, 1, 10.0, 10.0, 0.0, vec![Cand::Drag(7)]);
        g.moved(&mut v, 0, 10.0 + dx, 10.0 + dy, 16.0);
        let started = g.out.iter().any(|o| matches!(o, Out::Start { node: 7, .. }));
        let rejected = g.seqs.first().is_some_and(|s| s.rejected.first() == Some(&true));
        let got = if started { "accept" } else if rejected { "reject" } else { "wait" };
        assert_eq!(got, case["expect"].as_str().unwrap(), "case {k}: {case}");
        assert_eq!(drag_decision(if axis == 0 { 3 } else { axis }, num("threshold"), dx, dy), match got {
            "accept" => DragDecision::Accept, "reject" => DragDecision::Reject, _ => DragDecision::Wait,
        }, "case {k}: the pure rule");
    }
}

/// 13-41: caught past a bound (shown compressed), a card goes on from where it is shown.
#[test]
fn a_card_caught_past_a_bound_does_not_jump_back() {
    let mut v = table();
    let mut g = Gestures::default();
    v.set(VX, 140.0, 0);
    g.bind(&mut v, 7, Binding::from_rec(&rec(GestureFlag::AxisX | GestureFlag::Elastic, |r| {
        r.minX = 0.0;
        r.maxX = 100.0;
        r.elastic = 0.5;
    }), &[]));
    g.down(&mut v, 0, 1, 10.0, 10.0, 0.0, vec![Cand::Drag(7)]);
    g.moved(&mut v, 0, 18.0, 10.0, 16.0);
    assert_eq!(v.value(VX), Some(144.0));
}

#[test]
fn threshold_then_full_offset_and_direction_lock() {
    let mut v = table();
    let mut g = Gestures::default();
    drag_one(&mut v, &mut g, GestureFlag::DirectionLock);
    // 7 px: threshold (8) not crossed, values unchanged, no start.
    g.moved(&mut v, 0, 17.0, 10.0, 16.0);
    assert_eq!(v.value(VX), Some(0.0));
    assert!(g.out.is_empty());
    // Past the threshold: the value includes the whole displacement since the press at once; direction locked horizontal, y not written.
    g.moved(&mut v, 0, 22.0, 13.0, 32.0);
    assert_eq!(g.out, vec![Out::TapCancel { pointer: 0, press: 1 }, Out::Start { node: 7, kind: GestureKind::Drag, a: 0.0, b: 0.0 }]);
    assert_eq!((v.value(VX), v.value(VY)), (Some(12.0), Some(0.0)));
    g.moved(&mut v, 0, 30.0, 40.0, 48.0);
    assert_eq!((v.value(VX), v.value(VY)), (Some(20.0), Some(0.0)));
    assert_eq!(v.writer(VX), Some(Writer::User { source: 7, held: true }));
    assert_eq!(v.writer(VY), Some(Writer::None));
}

#[test]
fn arbitration_inner_first_by_direction() {
    let mut v = table();
    let mut g = Gestures::default();
    // A row (node 5) drags horizontally; the outer one (node 9) scrolls vertically.
    g.bind(&mut v, 5, Binding::from_rec(&rec(GestureFlag::AxisX, |_| {}), &[]));
    let cands = vec![Cand::Drag(5), Cand::Scroll { node: 9, axes: 2 }];
    // Diagonal, mainly vertical: the row gives up and the scroller takes over (Begin carries the whole displacement; the offset delta is opposite to the finger).
    g.down(&mut v, 0, 1, 50.0, 50.0, 0.0, cands.clone());
    g.moved(&mut v, 0, 53.0, 40.0, 16.0);
    assert_eq!(g.out.pop(), Some(Out::Wheel { node: 9, dx: 0.0, dy: 10.0, phase: WheelPhase::Begin, time: 16.0, release: None }));
    assert_eq!(g.out.pop(), Some(Out::TapCancel { pointer: 0, press: 1 }));
    assert_eq!(v.value(VX), Some(0.0));
    g.moved(&mut v, 0, 60.0, 30.0, 32.0);
    assert_eq!(g.out.pop(), Some(Out::Wheel { node: 9, dx: 0.0, dy: 10.0, phase: WheelPhase::Update, time: 32.0, release: None }));
    g.up(&mut v, 0, 60.0, 30.0, 48.0, false);
    assert!(matches!(g.out.pop(), Some(Out::Wheel {
        node: 9, dx: 0.0, dy: 0.0, phase: WheelPhase::End, time: 48.0, release: Some([0., vy])
    }) if (vy - 625.).abs() < 1e-8));
    // Mainly horizontal: the row takes it and the scroller gets nothing.
    g.down(&mut v, 0, 2, 50.0, 50.0, 100.0, cands);
    g.moved(&mut v, 0, 40.0, 53.0, 116.0);
    assert_eq!(g.out, vec![Out::TapCancel { pointer: 0, press: 2 }, Out::Start { node: 5, kind: GestureKind::Drag, a: 0.0, b: 0.0 }]);
    assert_eq!(v.value(VX), Some(-10.0));
}

#[test]
fn veto_before_and_after_the_press_reaches_the_compositor() {
    let mut v = table();
    let mut g = Gestures::default();
    g.bind(&mut v, 7, Binding::from_rec(&rec(0, |_| {}), &[]));
    // In a window: the press reaches the compositor first and the UI worker's veto arrives after dragging started → values return to the start, GestureEnd carries cancelled.
    g.down(&mut v, 0, 1, 0.0, 0.0, 0.0, vec![Cand::Drag(7)]);
    g.moved(&mut v, 0, 30.0, 0.0, 16.0);
    assert_eq!(v.value(VX), Some(30.0));
    g.out.clear();
    g.ctl(&mut v, 7, GestureAction::Cancel, 1);
    assert_eq!(v.value(VX), Some(0.0));
    assert!(matches!(g.out[..], [Out::End { node: 7, cancelled: true, .. }]));
    assert_eq!(v.writer(VX), Some(Writer::User { source: 7, held: false }));
    g.moved(&mut v, 0, 60.0, 0.0, 32.0);
    assert_eq!(v.value(VX), Some(0.0), "the vetoed sequence ignores the rest");
    g.up(&mut v, 0, 60.0, 0.0, 48.0, false);
    // Headless stepping: the veto (transaction) applies before the press (input) → remembered, and the press is no candidate.
    g.out.clear();
    g.ctl(&mut v, 7, GestureAction::Cancel, 2);
    g.down(&mut v, 0, 2, 0.0, 0.0, 100.0, vec![Cand::Drag(7)]);
    g.moved(&mut v, 0, 30.0, 0.0, 116.0);
    assert_eq!(v.value(VX), Some(0.0));
    assert!(g.out.is_empty());
    g.up(&mut v, 0, 30.0, 0.0, 132.0, false);
    // An old veto (a press already past) does not affect the next one.
    g.ctl(&mut v, 7, GestureAction::Cancel, 1);
    g.down(&mut v, 0, 3, 0.0, 0.0, 200.0, vec![Cand::Drag(7)]);
    g.moved(&mut v, 0, 30.0, 0.0, 216.0);
    assert_eq!(v.value(VX), Some(30.0));
}

#[test]
fn disarm_and_arm() {
    let mut v = table();
    let mut g = Gestures::default();
    g.bind(&mut v, 7, Binding::from_rec(&rec(GestureFlag::Disarmed, |_| {}), &[]));
    g.down(&mut v, 0, 1, 0.0, 0.0, 0.0, vec![Cand::Drag(7)]);
    g.moved(&mut v, 0, 30.0, 0.0, 16.0);
    g.up(&mut v, 0, 30.0, 0.0, 32.0, false);
    assert_eq!(v.value(VX), Some(0.0));
    g.ctl(&mut v, 7, GestureAction::Arm, 0);
    g.down(&mut v, 0, 2, 0.0, 0.0, 100.0, vec![Cand::Drag(7)]);
    g.moved(&mut v, 0, 30.0, 0.0, 116.0);
    assert_eq!(v.value(VX), Some(30.0));
}

#[test]
fn pinch_scales_by_distance_and_rotates_by_angle() {
    let mut v = table();
    v.set(VS, 1.0, 0);
    let mut g = Gestures::default();
    g.bind(&mut v, 7, Binding::from_rec(&rec(0, |r| {
        r.kind = GestureKind::Pinch;
        r.vx = VS;
        r.vy = VR;
        r.minScale = 0.5;
        r.maxScale = 3.0;
    }), &[]));
    v.step_values(0.0, 0.0);
    g.down(&mut v, 0, 1, 100.0, 100.0, 0.0, vec![Cand::Pinch(7)]);
    g.down(&mut v, 1, 2, 140.0, 100.0, 0.0, vec![Cand::Pinch(7)]);
    assert_eq!(g.out, vec![Out::TapCancel { pointer: 0, press: 1 }, Out::TapCancel { pointer: 1, press: 2 }, Out::Start { node: 7, kind: GestureKind::Pinch, a: 1.0, b: 0.0 }]);
    // Second finger moves to (100, 180): distance 40 → 80 (twice), direction 0° → 90°.
    g.moved(&mut v, 1, 100.0, 180.0, 16.0);
    assert_eq!(v.value(VS), Some(2.0));
    assert!((v.value(VR).unwrap() - 90.0).abs() < 1e-9);
    // Clamped to [0.5, 3].
    g.moved(&mut v, 1, 100.0, 300.0, 32.0);
    assert_eq!(v.value(VS), Some(3.0));
    // No jump across ±180°: turn to 180° and a bit further.
    g.moved(&mut v, 1, 59.0, 99.0, 48.0);
    assert!(v.value(VR).unwrap() > 180.0);
    let scale = v.value(VS);
    g.out.clear();
    g.up(&mut v, 0, 100.0, 100.0, 64.0, false);
    assert!(matches!(g.out[..], [Out::End { node: 7, kind: GestureKind::Pinch, cancelled: false, .. }]));
    assert_eq!(v.writer(VS), Some(Writer::User { source: 7, held: false }));
    // The remaining finger no longer drags.
    g.moved(&mut v, 1, 0.0, 0.0, 80.0);
    assert_eq!(v.value(VS), scale);
}

/// Rebound after release: two runs of the same input are bit-identical; the velocity of the first frame after release continues the finger's.
#[test]
fn release_is_deterministic_and_velocity_continuous() {
    let run = || {
        let mut v = table();
        let mut g = Gestures::default();
        drag_one(&mut v, &mut g, GestureFlag::SnapToOrigin);
        let mut t = 0.0;
        for i in 1..=6 {
            t += DT;
            g.moved(&mut v, 0, 10.0 + 15.0 * i as f64, 10.0, t);
            v.step_values(t, DT / 1000.0);
        }
        g.up(&mut v, 0, 100.0, 10.0, t, false);
        let mut out = vec![(v.value(VX).unwrap(), v.velocity(VX).unwrap())];
        for _ in 0..40 {
            t += DT;
            v.step_values(t, DT / 1000.0);
            v.evaluate(DT / 1000.0);
            v.finish(|_, _| {});
            out.push((v.value(VX).unwrap(), v.velocity(VX).unwrap()));
        }
        out
    };
    let a = run();
    let b = run();
    assert_eq!(a.iter().map(|p| (p.0.to_bits(), p.1.to_bits())).collect::<Vec<_>>(), b.iter().map(|p| (p.0.to_bits(), p.1.to_bits())).collect::<Vec<_>>());
    // The finger moves about 15 px / frame = 900 px/s to the right; that is the velocity at release (not 0).
    assert!((a[0].1 - 900.0).abs() < 1.0, "release velocity {}", a[0].1);
    // The first frame still goes right (continuous velocity), then back to the origin.
    assert!(a[1].0 > a[0].0);
    assert!(a.last().unwrap().0.abs() < 0.01);
}

#[test]
fn stale_pointer_releases_without_momentum() {
    let mut v = table();
    let mut g = Gestures::default();
    drag_one(&mut v, &mut g, GestureFlag::Momentum);
    g.moved(&mut v, 0, 60.0, 10.0, 16.0);
    g.out.clear();
    // Rest 200 ms before release: velocity 0, stays.
    g.up(&mut v, 0, 60.0, 10.0, 216.0, false);
    assert_eq!(g.out, vec![Out::End { node: 7, kind: GestureKind::Drag, a: 0.0, b: 0.0, cancelled: false }]);
    v.step_values(232.0, DT / 1000.0);
    assert_eq!(v.value(VX), Some(50.0));
}

// ───────── Headless stepping of Comp ─────────

const ROOT: u32 = 1;
const CARD: u32 = 2;
const LIST: u32 = 3;
const ROW: u32 = 4;

fn scene() -> (Transport, Comp) {
    let t = Transport::new(Config { width: 300, height: 300, max_slots: 64, ..Config::default() }).unwrap();
    let c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(300, 300)));
    (t, c)
}
fn node(tx: &mut Transaction, id: u32, parent: u32, rect: [f32; 4]) {
    tx.create(id).unwrap();
    if parent != 0 {
        tx.insert(id, parent, 0).unwrap();
    }
    tx.set_box(id, BoxRec { x: rect[0], y: rect[1], w: rect[2], h: rect[3], opacity: 1., ..Default::default() }).unwrap();
}
fn commit(t: &mut Transport, f: impl FnOnce(&mut Transaction)) {
    let mut tx = Transaction::new();
    f(&mut tx);
    t.commit(&mut tx).unwrap();
}
fn ptr(t: &mut Transport, phase: u32, pointer: u32, press: u32, x: f64, y: f64, time: f64) {
    assert!(t.input(Input { kind: InputKind::Pointer, id: pointer, phase, press, time, dx: x, dy: y }));
}
fn events(t: &mut Transport) -> Vec<Event> {
    let mut out = vec![];
    while let Some(e) = t.poll() {
        out.push(e);
    }
    out
}
fn gestures(t: &mut Transport) -> Vec<(u32, u32, u32)> {
    events(t).into_iter().filter(|e| e.kind == CompositorEventKind::GestureStart || e.kind == CompositorEventKind::GestureEnd).map(|e| (e.kind, e.id, e.frame)).collect()
}
fn px(t: &Transport, id: u32) -> f32 {
    t.presented(id).map_or(f32::NAN, |p| p.x)
}

/// Root 300×300; a 40×40 card at (50, 50), x / y bound to VX / VY, free drag, returns to origin on release.
fn card(flags: u32) -> (Transport, Comp) {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        tx.value_create(VX, 0, 0.0).unwrap();
        tx.value_create(VY, 0, 0.0).unwrap();
        node(tx, ROOT, 0, [0., 0., 300., 300.]);
        tx.set_root(ROOT).unwrap();
        node(tx, CARD, ROOT, [50., 50., 40., 40.]);
        tx.value_bind(CARD, Prop::X, VX).unwrap();
        tx.value_bind(CARD, Prop::Y, VY).unwrap();
        tx.bind_gesture(CARD, rec(flags, |_| {}), &[]).unwrap();
    });
    c.frame(DT);
    (t, c)
}

#[test]
fn the_frame_that_crosses_the_threshold_already_shows_the_drag() {
    let (mut t, mut c) = card(GestureFlag::SnapToOrigin);
    assert_eq!(px(&t, CARD), 50.0);
    ptr(&mut t, PointerPhase::Down, 0, 1, 60.0, 60.0, 0.0);
    c.frame(DT);
    assert_eq!(px(&t, CARD), 50.0, "a press alone does not move it (a tap)");
    ptr(&mut t, PointerPhase::Move, 0, 1, 64.0, 60.0, DT);
    c.frame(DT);
    assert_eq!(px(&t, CARD), 50.0, "under the threshold");
    ptr(&mut t, PointerPhase::Move, 0, 1, 80.0, 70.0, 2.0 * DT);
    c.frame(DT);
    assert_eq!((px(&t, CARD), t.presented(CARD).unwrap().y), (70.0, 60.0), "0 frames: this frame shows the whole offset");
    assert_eq!(gestures(&mut t), vec![(CompositorEventKind::GestureStart, CARD, GestureKind::Drag)]);
    // One sample per frame; the presented position is in the same frame as the pointer.
    for i in 1..=5 {
        ptr(&mut t, PointerPhase::Move, 0, 1, 80.0 + 10.0 * i as f64, 70.0, (2 + i) as f64 * DT);
        c.frame(DT);
        assert_eq!(px(&t, CARD), 70.0 + 10.0 * i as f32);
    }
    ptr(&mut t, PointerPhase::Up, 0, 1, 130.0, 70.0, 8.0 * DT);
    c.frame(DT);
    let ev = gestures(&mut t);
    assert_eq!(ev, vec![(CompositorEventKind::GestureEnd, CARD, GestureKind::Drag)]);
    // The return-to-origin spring finishes on the compositor.
    for _ in 0..90 {
        c.frame(DT);
    }
    assert!((px(&t, CARD) - 50.0).abs() < 0.01, "back at the origin: {}", px(&t, CARD));
}

#[test]
fn hold_is_exclusive_and_ts_interrupts_the_release() {
    let (mut t, mut c) = card(GestureFlag::SnapToOrigin);
    ptr(&mut t, PointerPhase::Down, 0, 1, 60.0, 60.0, 0.0);
    ptr(&mut t, PointerPhase::Move, 0, 1, 100.0, 60.0, DT);
    c.frame(DT);
    // TS set is dropped while held.
    commit(&mut t, |tx| tx.value_set(VX, 0, 5.0).unwrap());
    c.frame(DT);
    assert_eq!(c.debug_value(VX), 40.0);
    ptr(&mut t, PointerPhase::Up, 0, 1, 100.0, 60.0, 2.0 * DT);
    // The finger is still going right at release (about 1900 px/s): the spring first goes right with that velocity, then returns.
    c.frame(DT);
    assert!(c.debug_value(VX) > 40.0, "velocity carries over: {}", c.debug_value(VX));
    for _ in 0..12 {
        c.frame(DT);
    }
    assert!(c.debug_value(VX) < 40.0 && c.debug_value(VX) > 0.0, "springing back: {}", c.debug_value(VX));
    // A TS write during the rebound interrupts it.
    commit(&mut t, |tx| tx.value_set(VX, 0, 5.0).unwrap());
    c.frame(DT);
    c.frame(DT);
    assert_eq!(c.debug_value(VX), 5.0);
    assert_eq!(c.values.writer(VX), Some(Writer::Ts));
}

#[test]
fn a_press_catches_the_release_spring() {
    let (mut t, mut c) = card(GestureFlag::SnapToOrigin);
    ptr(&mut t, PointerPhase::Down, 0, 1, 60.0, 60.0, 0.0);
    ptr(&mut t, PointerPhase::Move, 0, 1, 160.0, 60.0, DT);
    c.frame(DT);
    ptr(&mut t, PointerPhase::Up, 0, 1, 160.0, 60.0, 10.0 * DT);
    c.frame(DT);
    for _ in 0..3 {
        c.frame(DT);
    }
    let mid = c.debug_value(VX);
    assert!(mid > 0.0 && mid < 100.0);
    // Press on the rebounding card (its box moves with the value): it stops on the spot.
    let at = 50.0 + mid + 5.0;
    ptr(&mut t, PointerPhase::Down, 0, 2, at, 60.0, 20.0 * DT);
    c.frame(DT);
    let held = c.debug_value(VX);
    c.frame(DT);
    c.frame(DT);
    assert_eq!(c.debug_value(VX), held, "caught");
    // Release without dragging: returns to origin as usual.
    ptr(&mut t, PointerPhase::Up, 0, 2, at, 60.0, 23.0 * DT);
    for _ in 0..90 {
        c.frame(DT);
    }
    assert!(c.debug_value(VX).abs() < 0.01);
}

#[test]
fn ui_veto_reverts_and_a_pending_veto_skips_the_press() {
    let (mut t, mut c) = card(0);
    ptr(&mut t, PointerPhase::Down, 0, 1, 60.0, 60.0, 0.0);
    ptr(&mut t, PointerPhase::Move, 0, 1, 100.0, 60.0, DT);
    c.frame(DT);
    assert_eq!(px(&t, CARD), 90.0);
    events(&mut t);
    // The UI worker's hit is outside the card's subtree (an overlay covers it): veto.
    commit(&mut t, |tx| tx.gesture_ctl(CARD, GestureAction::Cancel, 1).unwrap());
    c.frame(DT);
    assert_eq!(px(&t, CARD), 50.0, "back where it started");
    assert_eq!(gestures(&mut t), vec![(CompositorEventKind::GestureEnd, CARD, GestureKind::Drag | 256)]);
    ptr(&mut t, PointerPhase::Up, 0, 1, 100.0, 60.0, 2.0 * DT);
    c.frame(DT);
    // Headless: the veto applies before the press.
    commit(&mut t, |tx| tx.gesture_ctl(CARD, GestureAction::Cancel, 2).unwrap());
    ptr(&mut t, PointerPhase::Down, 0, 2, 60.0, 60.0, 3.0 * DT);
    ptr(&mut t, PointerPhase::Move, 0, 2, 100.0, 60.0, 4.0 * DT);
    c.frame(DT);
    assert_eq!(px(&t, CARD), 50.0);
    assert!(gestures(&mut t).is_empty());
}

#[test]
fn disarmed_gestures_and_misses_do_not_start() {
    let (mut t, mut c) = card(0);
    // Press outside the card.
    ptr(&mut t, PointerPhase::Down, 0, 1, 200.0, 200.0, 0.0);
    ptr(&mut t, PointerPhase::Move, 0, 1, 240.0, 200.0, DT);
    ptr(&mut t, PointerPhase::Up, 0, 1, 240.0, 200.0, 2.0 * DT);
    c.frame(DT);
    assert_eq!(px(&t, CARD), 50.0);
    commit(&mut t, |tx| tx.gesture_ctl(CARD, GestureAction::Disarm, 0).unwrap());
    ptr(&mut t, PointerPhase::Down, 0, 2, 60.0, 60.0, 3.0 * DT);
    ptr(&mut t, PointerPhase::Move, 0, 2, 100.0, 60.0, 4.0 * DT);
    ptr(&mut t, PointerPhase::Up, 0, 2, 100.0, 60.0, 5.0 * DT);
    c.frame(DT);
    assert_eq!(px(&t, CARD), 50.0);
    commit(&mut t, |tx| tx.gesture_ctl(CARD, GestureAction::Arm, 0).unwrap());
    ptr(&mut t, PointerPhase::Down, 0, 3, 60.0, 60.0, 6.0 * DT);
    ptr(&mut t, PointerPhase::Move, 0, 3, 100.0, 60.0, 7.0 * DT);
    c.frame(DT);
    assert_eq!(px(&t, CARD), 90.0);
}

#[test]
fn removing_the_node_mid_drag_lets_go_of_the_values() {
    let (mut t, mut c) = card(0);
    ptr(&mut t, PointerPhase::Down, 0, 1, 60.0, 60.0, 0.0);
    ptr(&mut t, PointerPhase::Move, 0, 1, 100.0, 60.0, DT);
    c.frame(DT);
    commit(&mut t, |tx| tx.remove(CARD, RemoveRec::default()).unwrap());
    c.frame(DT);
    assert!(matches!(c.values.writer(VX), Some(Writer::User { held: false, .. })), "{:?}", c.values.writer(VX));
    // TS can write again.
    commit(&mut t, |tx| tx.value_set(VX, 0, 7.0).unwrap());
    c.frame(DT);
    assert_eq!(c.debug_value(VX), 7.0);
    ptr(&mut t, PointerPhase::Move, 0, 1, 140.0, 60.0, 3.0 * DT);
    ptr(&mut t, PointerPhase::Up, 0, 1, 140.0, 60.0, 4.0 * DT);
    c.frame(DT);
    assert_eq!(c.debug_value(VX), 7.0);
}

/// One horizontally draggable row (swipe) in a vertical list (LIST, 100×100, content 400 high): a vertical touch drag scrolls the list, a horizontal one drags the row; a vertical mouse drag does nothing.
fn list() -> (Transport, Comp) {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        tx.value_create(VX, 0, 0.0).unwrap();
        node(tx, ROOT, 0, [0., 0., 300., 300.]);
        tx.set_root(ROOT).unwrap();
        node(tx, LIST, ROOT, [0., 0., 100., 100.]);
        tx.scrollable(LIST, ScrollRec { contentW: 100., contentH: 400., ..Default::default() }).unwrap();
        node(tx, ROW, LIST, [0., 0., 100., 40.]);
        tx.value_bind(ROW, Prop::X, VX).unwrap();
        tx.bind_gesture(ROW, rec(GestureFlag::AxisX, |r| {
            r.minX = -80.0;
            r.maxX = 0.0;
        }), &[0.0, -80.0]).unwrap();
    });
    c.frame(DT);
    (t, c)
}
fn sy(t: &Transport, id: u32) -> f32 {
    t.presented(id).map_or(f32::NAN, |p| p.scrollY)
}

#[test]
fn a_row_drag_inside_a_scroll_view_is_arbitrated_by_axis() {
    let touch = PointerFlag::Touch;
    let (mut t, mut c) = list();
    // Touch, vertical: the list scrolls (content follows the finger up), the row does not move.
    ptr(&mut t, PointerPhase::Down | touch, 1, 1, 50.0, 30.0, 0.0);
    ptr(&mut t, PointerPhase::Move | touch, 1, 1, 52.0, 10.0, DT);
    c.frame(DT);
    assert_eq!((sy(&t, LIST), c.debug_value(VX)), (20.0, 0.0));
    ptr(&mut t, PointerPhase::Move | touch, 1, 1, 60.0, 0.0, 2.0 * DT);
    c.frame(DT);
    assert_eq!((sy(&t, LIST), c.debug_value(VX)), (30.0, 0.0), "locked to the vertical axis");
    ptr(&mut t, PointerPhase::Up | touch, 1, 1, 60.0, 0.0, 3.0 * DT);
    c.frame(DT);
    assert!(gestures(&mut t).is_empty());
    // Scroll back to the top and wait for momentum to stop.
    commit(&mut t, |tx| tx.animate(LIST, AnimateRec { prop: Prop::ScrollY, target: 0.0, ..Default::default() }).unwrap());
    for _ in 0..60 {
        c.frame(DT);
    }
    assert_eq!(sy(&t, LIST), 0.0);
    // Touch, horizontal: the row takes it (elastic 0 = hard bounds [-80, 0]), the list does not scroll.
    ptr(&mut t, PointerPhase::Down | touch, 1, 2, 50.0, 20.0, 100.0 * DT);
    ptr(&mut t, PointerPhase::Move | touch, 1, 2, 20.0, 24.0, 101.0 * DT);
    c.frame(DT);
    assert_eq!((sy(&t, LIST), c.debug_value(VX)), (0.0, -30.0));
    assert_eq!(gestures(&mut t), vec![(CompositorEventKind::GestureStart, ROW, GestureKind::Drag)]);
    ptr(&mut t, PointerPhase::Move | touch, 1, 2, -100.0, 24.0, 102.0 * DT);
    c.frame(DT);
    assert_eq!(c.debug_value(VX), -80.0);
    // Release snaps to −80.
    ptr(&mut t, PointerPhase::Up | touch, 1, 2, -100.0, 24.0, 110.0 * DT);
    for _ in 0..60 {
        c.frame(DT);
    }
    assert_eq!(c.debug_value(VX), -80.0);
    // Vertical mouse drag: a scroll container is not a mouse candidate, nothing moves.
    ptr(&mut t, PointerPhase::Down, 0, 3, 50.0, 30.0, 200.0 * DT);
    ptr(&mut t, PointerPhase::Move, 0, 3, 50.0, 0.0, 201.0 * DT);
    ptr(&mut t, PointerPhase::Up, 0, 3, 50.0, 0.0, 202.0 * DT);
    c.frame(DT);
    assert_eq!((sy(&t, LIST), c.debug_value(VX)), (0.0, -80.0));
}

/// A probe that only writes down what the platform sent, and takes what is right of x = 100 away from the program.
#[derive(Default)]
struct Seen(parking_lot::Mutex<Vec<(u32, f64, f64)>>);
impl crate::probe::SessionProbe for Seen {
    fn frame(&self, _: &mut Comp) -> bool { false }
    fn wants_pixels(&self, _: bool) -> bool { false }
    fn drawn(&self, _: &mut Comp, _: bool) {}
    fn presented(&self, _: &mut Comp, _: bool) {}
    fn frame_time(&self, _: f64) {}
    fn pointer(&self, phase: u32, x: f64, y: f64) -> bool { self.0.lock().push((phase, x, y)); x > 100. }
    fn key(&self, kind: u32, id: u64, _: u32) { self.0.lock().push((kind, id as f64, 0.)); }
}

#[test]
fn a_probe_sees_touches_in_order_and_can_keep_them() {
    use lapis_host::input::{LithPointerSample, lith_platform_pointer};
    let _session = lapis_host::session::enter(Default::default());
    let (mut t, mut c) = scene();
    let seen = std::sync::Arc::new(Seen::default());
    c.probe = Some(seen.clone());
    let told = |t: &mut Transport| std::iter::from_fn(|| t.poll()).filter(|e| matches!(e.kind, 17 | 18)).count();
    told(&mut t);
    for (x, reaches) in [(3., 2), (103., 0)] {
        for phase in [17, 18] {
            lith_platform_pointer(LithPointerSample {
                phase, flags: 1, pointer_id: 7, press_seq: 1, x_pt: x, y_pt: 4., ..Default::default()
            });
        }
        crate::platform::drain_input(&mut c);
        assert_eq!(*std::mem::take(&mut *seen.0.lock()), [(PointerPhase::Down, f64::from(x), 4.), (PointerPhase::Up, f64::from(x), 4.)]);
        assert_eq!(told(&mut t), reaches);
    }
}

#[test]
fn touch_scroll_released_after_holding_still_has_no_inertia() {
    let mut v = table();
    let mut g = Gestures::default();
    g.down(&mut v, 1, 1, 50.0, 50.0, 0.0, vec![Cand::Scroll { node: 9, axes: 2 }]);
    g.moved(&mut v, 1, 50.0, 30.0, 16.0);
    g.out.clear();
    // Release right after moving: End carries the velocity fitted from the touch samples.
    g.up(&mut v, 1, 50.0, 30.0, 32.0, false);
    assert!(matches!(g.out[..], [Out::Wheel {
        node: 9, dx: 0.0, dy: 0.0, phase: WheelPhase::End, time: 32.0, release: Some([0., vy])
    }] if (vy - 1250.).abs() < 1e-8));
    // Release after resting 200 ms: End gives velocity 0 explicitly, without faking a Begin.
    g.out.clear();
    g.down(&mut v, 1, 2, 50.0, 50.0, 100.0, vec![Cand::Scroll { node: 9, axes: 2 }]);
    g.moved(&mut v, 1, 50.0, 30.0, 116.0);
    g.out.clear();
    g.up(&mut v, 1, 50.0, 30.0, 316.0, false);
    assert_eq!(g.out, vec![
        Out::Wheel { node: 9, dx: 0.0, dy: 0.0, phase: WheelPhase::End, time: 316.0, release: Some([0.; 2]) },
    ]);
}

#[test]
fn malformed_bindings_do_not_panic() {
    let mut v = table();
    let mut g = Gestures::default();
    // A nonexistent value id counts as not written; when both are nonexistent nothing is bound.
    g.bind(&mut v, 7, Binding::from_rec(&rec(0, |r| {
        r.vx = 99 | 1 << 24;
        r.vy = 0;
    }), &[]));
    assert!(g.binding(7, GestureKind::Drag).is_some_and(|b| b.vids == [0, 0]));
    g.down(&mut v, 0, 1, 0.0, 0.0, 0.0, vec![Cand::Drag(7), Cand::Drag(8), Cand::Pinch(7)]);
    g.moved(&mut v, 0, 50.0, 0.0, 16.0);
    g.up(&mut v, 0, 50.0, 0.0, 32.0, true);
    // Move / lift without a press, unknown action.
    g.moved(&mut v, 3, 1.0, 1.0, 40.0);
    g.up(&mut v, 3, 1.0, 1.0, 48.0, false);
    g.ctl(&mut v, 7, 99, 0);
    // NaN / ∞ parameters.
    let b = Binding::from_rec(&rec(GestureFlag::Elastic | GestureFlag::Momentum, |r| {
        r.threshold = f32::NAN;
        r.elastic = f32::INFINITY;
        r.friction = 2.0;
    }), &[f32::NAN, 5.0]);
    assert_eq!((b.threshold, b.elastic, b.snaps.clone()), (DEFAULT_THRESHOLD, 0.0, vec![5.0]));
    assert!(b.friction > 0.0 && b.friction < 1.0);
}

#[test]
fn cancel_never_recognizes_a_final_coordinate_or_releases_velocity() {
    let mut v = table();
    let mut g = Gestures::default();
    drag_one(&mut v, &mut g, GestureFlag::Momentum);
    g.up(&mut v, 0, 100.0, 10.0, DT, true);
    assert_eq!(g.out, [Out::TapCancel { pointer: 0, press: 1 }]);
    assert!(g.seqs.is_empty());
    drag_one(&mut v, &mut g, GestureFlag::Momentum);
    g.moved(&mut v, 0, 40.0, 10.0, DT);
    g.out.clear();
    g.down(&mut v, 0, 2, 100.0, 10.0, 2.0 * DT, vec![]);
    assert_eq!(v.value(VX), Some(0.0));
    assert_eq!(g.out, [Out::End { node: 7, kind: GestureKind::Drag, a: 0.0, b: 0.0, cancelled: true }]);
}

#[test]
fn cancel_stops_a_moving_list_at_the_last_real_sample() {
    for phase in [PointerPhase::Cancel, PointerPhase::Up] {
        let (mut t, mut c) = list();
        for (i, (p, y)) in [(PointerPhase::Down, 30.), (PointerPhase::Move, 20.), (PointerPhase::Move, 10.), (phase, 10.)].into_iter().enumerate() {
            ptr(&mut t, p | PointerFlag::Touch, 1, 1, 50., y, i as f64 * DT);
            c.frame(DT);
        }
        for _ in 0..10 {
            c.frame(DT);
        }
        if phase == PointerPhase::Cancel {
            assert_eq!(sy(&t, LIST), 20.);
        } else {
            assert!(sy(&t, LIST) > 20.);
        }
    }
}

#[test]
fn cancelling_one_pinch_contact_restores_both_axes_and_ends_once() {
    let mut v = table();
    let mut g = Gestures::default();
    v.set(VS, 1.0, 0);
    v.step_values(0.0, 0.0);
    g.bind(&mut v, 7, Binding::from_rec(&rec(0, |r| {
        r.kind = GestureKind::Pinch;
        r.vx = VS;
        r.vy = VR;
    }), &[]));
    g.down(&mut v, 0, 1, 0., 0., 0., vec![Cand::Pinch(7)]);
    g.down(&mut v, 1, 2, 40., 0., 0., vec![Cand::Pinch(7)]);
    g.moved(&mut v, 1, 0., 80., DT);
    assert_eq!(v.value(VS), Some(2.0));
    g.out.clear();
    g.up(&mut v, 1, 0., 80., 2. * DT, true);
    g.up(&mut v, 0, 0., 0., 3. * DT, false);
    assert_eq!((v.value(VS), v.value(VR)), (Some(1.), Some(0.)));
    assert_eq!(g.out, [Out::End { node: 7, kind: GestureKind::Pinch, a: 0., b: 0., cancelled: true }]);
}

/// Pinch binding of a card: scale → VS, rotate → VR (Prop::Rotate, degrees), no TS callback.
fn pinch_card() -> (Transport, Comp) {
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        tx.value_create(VS, 0, 1.0).unwrap();
        tx.value_create(VR, 0, 0.0).unwrap();
        node(tx, ROOT, 0, [0., 0., 300., 300.]);
        tx.set_root(ROOT).unwrap();
        node(tx, CARD, ROOT, [50., 50., 100., 100.]);
        tx.value_bind(CARD, Prop::Rotate, VR).unwrap();
        tx.bind_gesture(CARD, rec(0, |r| {
            r.kind = GestureKind::Pinch;
            r.vx = VS;
            r.vy = VR;
            r.minScale = 0.25;
            r.maxScale = 4.0;
        }), &[]).unwrap();
    });
    c.frame(DT);
    events(&mut t);
    (t, c)
}

/// Trackpad rotation +15°, +30°, -10° on a pinch({ scale, rotate }) ends at exactly +35° on the compositor
/// thread, and nothing is sent to the UI thread (0 TS wakeups).
#[test]
fn trackpad_rotation_drives_the_rotate_value_on_t0_without_waking_the_ui() {
    use crate::gesture::{TRACKPAD_BEGIN as B, TRACKPAD_END as E, TRACKPAD_ROTATE as R, TRACKPAD_UPDATE as U};
    let (mut t, mut c) = pinch_card();
    assert!(c.trackpad_gesture(R, B, 0.0, 100.0, 100.0), "the card's pinch binding takes the stream");
    for delta in [15.0, 30.0, -10.0] {
        assert!(c.trackpad_gesture(R, U, delta, 100.0, 100.0));
        c.frame(DT);
    }
    assert_eq!(c.debug_value(VR), 35.0);
    assert!(c.trackpad_gesture(R, E, 0.0, 100.0, 100.0));
    c.frame(DT);
    assert_eq!(c.debug_value(VR), 35.0, "the value stays where the stream ended");
    assert!(events(&mut t).is_empty(), "no UI event: the UI thread is never woken");
    // Off the card no binding takes it: the UI gets the stream.
    assert!(!c.trackpad_gesture(R, B, 0.0, 250.0, 250.0));
}

/// Magnify composes linearly (scale *= 1 + m) and is clamped; a Cancel puts both values back to their origin.
#[test]
fn trackpad_magnify_composes_and_cancel_restores_the_origin() {
    use crate::gesture::{TRACKPAD_BEGIN as B, TRACKPAD_CANCEL as X, TRACKPAD_MAGNIFY as M, TRACKPAD_ROTATE as R, TRACKPAD_UPDATE as U};
    let (mut t, mut c) = pinch_card();
    assert!(c.trackpad_gesture(M, B, 0.0, 100.0, 100.0));
    assert!(c.trackpad_gesture(R, B, 0.0, 100.0, 100.0));
    c.trackpad_gesture(M, U, 0.1, 100.0, 100.0);
    c.trackpad_gesture(M, U, 0.2, 100.0, 100.0);
    c.trackpad_gesture(R, U, 20.0, 100.0, 100.0);
    c.frame(DT);
    assert!((c.debug_value(VS) - 1.1 * 1.2).abs() < 1e-12, "{}", c.debug_value(VS));
    assert_eq!(c.debug_value(VR), 20.0);
    c.trackpad_gesture(M, U, 9.0, 100.0, 100.0);
    c.frame(DT);
    assert_eq!(c.debug_value(VS), 4.0, "clamped to maxScale");
    c.trackpad_gesture(M, X, 0.0, 100.0, 100.0);
    c.trackpad_gesture(R, X, 0.0, 100.0, 100.0);
    c.frame(DT);
    assert_eq!((c.debug_value(VS), c.debug_value(VR)), (1.0, 0.0), "Cancel rolls both back to the origin");
    assert!(events(&mut t).is_empty());
}

/// The two-finger pinch / rotation table both recognizers run (gestures.test.mjs), with ±180° unwrapping and
/// a cancel that rolls both values back.
#[test]
fn pinch_rotation_matches_the_shared_table() {
    let doc: serde_json::Value = serde_json::from_str(include_str!("../../../packages/lapis/test/fixtures/gesture-cases.json")).unwrap();
    let cases = doc["pinch"].as_array().unwrap();
    assert!(cases.len() >= 10);
    let xy = |v: &serde_json::Value| (v[0].as_f64().unwrap(), v[1].as_f64().unwrap());
    for case in cases {
        let mut v = table();
        v.set(VS, 1.0, 0);
        let mut g = Gestures::default();
        g.bind(&mut v, 7, Binding::from_rec(&rec(0, |r| {
            r.kind = GestureKind::Pinch;
            r.vx = VS;
            r.vy = VR;
            r.minScale = 0.01;
            r.maxScale = 100.0;
        }), &[]));
        v.step_values(0.0, 0.0);
        let (a, b) = (xy(&case["a"]), xy(&case["b"]));
        g.down(&mut v, 0, 1, a.0, a.1, 0.0, vec![Cand::Pinch(7)]);
        g.down(&mut v, 1, 2, b.0, b.1, 0.0, vec![Cand::Pinch(7)]);
        let mut last = b;
        for (k, m) in case["moves"].as_array().unwrap().iter().enumerate() {
            last = xy(m);
            g.moved(&mut v, 1, last.0, last.1, 16.0 * (k + 1) as f64);
        }
        g.up(&mut v, 1, last.0, last.1, 200.0, case["cancel"].as_bool().unwrap_or(false));
        let name = case["name"].as_str().unwrap();
        assert!((v.value(VS).unwrap() - case["scale"].as_f64().unwrap()).abs() < 1e-6, "{name}: scale {:?}", v.value(VS));
        assert!((v.value(VR).unwrap() - case["angle"].as_f64().unwrap()).abs() < 1e-6, "{name}: angle {:?}", v.value(VR));
    }
}

/// A pen is not a touch (it drags like a mouse, no touch-scroll candidate), and its sample (pressure 0.65,
/// radius, buttons, modifiers, pointer id, device) reaches the UiEvents row the UI turns into the PointerEvent.
#[test]
fn a_pen_sample_keeps_its_pressure_and_is_not_a_touch() {
    use lapis_host::input::{lith_platform_pointer, LithPointerSample, DEVICE_STYLUS};
    let _session = lapis_host::session::enter(Default::default());
    let (mut t, mut c) = scene();
    lith_platform_pointer(LithPointerSample {
        phase: 17, flags: 1, device: DEVICE_STYLUS, pointer_id: 7, press_seq: 1, x_pt: 3., y_pt: 4.,
        pressure: 0.65, radius_pt: 2.5, buttons: 1, modifiers: 4, ..Default::default()
    });
    crate::platform::drain_input(&mut c);
    let down: Vec<Event> = events(&mut t).into_iter().filter(|e| e.kind == 17).collect();
    assert_eq!(down.len(), 1, "{down:?}");
    assert_eq!(down[0].seq & 0xff, u32::from(DEVICE_STYLUS), "pen, not a touch contact");
    let d = down[0].detail;
    assert_eq!((d.pressure, d.radius, d.buttons, d.modifiers, d.pointer, d.device), (0.65, 2.5, 1, 4, 7, u32::from(DEVICE_STYLUS)));
}

/// The UI ends a mouse press only when the cancel names it (`contactEvent` in host/app.ts).
#[test]
fn a_cancelled_mouse_press_names_the_press() {
    use lapis_host::{input::push_input, IN_CANCEL, IN_DOWN, IN_UP};
    let _session = lapis_host::session::enter(Default::default());
    let (mut t, mut c) = scene();
    for kind in [IN_DOWN, IN_UP, IN_DOWN, IN_CANCEL] {
        push_input(kind, 0, 0, 3., 4.);
    }
    crate::platform::drain_input(&mut c);
    let rows: Vec<_> = events(&mut t).into_iter().filter(|e| matches!(e.kind, 17 | 18 | 23)).map(|e| (e.kind, e.frame)).collect();
    assert_eq!(rows, [(17, 1), (18, 0), (17, 2), (23, 2)]);
}

#[test]
fn a_claimed_press_starts_nothing_and_is_still_a_tap_to_the_ui() {
    let (mut v, mut g) = (table(), Gestures::default());
    g.bind(&mut v, 7, Binding::from_rec(&rec(0, |_| {}), &[]));
    let cands = || vec![Cand::Drag(7), Cand::Scroll { node: 9, axes: 2 }];
    g.down(&mut v, 1, 1, 50.0, 50.0, 0.0, cands());
    g.ctl(&mut v, 7, GestureAction::Claim, 1);
    g.moved(&mut v, 1, 50.0, 150.0, DT);
    g.up(&mut v, 1, 50.0, 150.0, 2.0 * DT, false);
    assert!(g.out.is_empty(), "{:?}", g.out);
    assert_eq!(v.value(VY), Some(0.0));
    // The next press of the same finger is an ordinary one.
    g.down(&mut v, 1, 2, 50.0, 50.0, 3.0 * DT, cands());
    g.moved(&mut v, 1, 50.0, 150.0, 4.0 * DT);
    assert!(matches!(g.out[..], [Out::TapCancel { press: 2, .. }, ..]), "{:?}", g.out);
}

/// A value that a removed gesture held is free again: TS writes it, and so does another node. What the stream still sends is nothing to it.
#[test]
fn removing_a_binding_lets_go_of_what_its_trackpad_stream_holds() {
    use crate::gesture::{TRACKPAD_BEGIN as B, TRACKPAD_CANCEL as X, TRACKPAD_END as E, TRACKPAD_MAGNIFY as M, TRACKPAD_ROTATE as R, TRACKPAD_UPDATE as U};
    let pinch = |vs, vr| Binding::from_rec(&rec(0, |r| { r.kind = GestureKind::Pinch; (r.vx, r.vy) = (vs, vr); }), &[]);
    for (kind, vid, end) in [(M, VS, E), (R, VR, E), (M, VS, X), (R, VR, X)] {
        for how in ["remove", "node", "other values", "same values"] {
            let mut v = table();
            let mut g = Gestures::default();
            g.bind(&mut v, 7, pinch(VS, VR));
            assert!(g.trackpad(&mut v, kind, B, 0.0, &[Cand::Pinch(7)]));
            g.trackpad(&mut v, kind, U, 0.5, &[]);
            assert_eq!(v.writer(vid), Some(Writer::User { source: 7, held: true }));
            match how {
                "remove" => g.remove(&mut v, 7, GestureKind::Pinch),
                "node" => g.remove_node(&mut v, 7),
                "other values" => g.bind(&mut v, 7, pinch(VX, VY)),
                _ => g.bind(&mut v, 7, pinch(VS, VR)),
            }
            v.set(vid, 3.0, 0);
            assert_eq!(v.value(vid), Some(3.0), "{how}: TS writes it");
            assert!(v.user_begin(vid, 9), "{how}: another node takes it");
            g.trackpad(&mut v, kind, U, 0.5, &[]);
            g.trackpad(&mut v, kind, end, 0.0, &[]);
            assert_eq!((v.value(vid), v.value(VX), v.value(VY)), (Some(3.0), Some(0.0), Some(0.0)), "{how}");
            assert_eq!(v.writer(vid), Some(Writer::User { source: 9, held: true }));
        }
    }
}

/// The same for a value caught on its way after a drag; the removal of another kind of gesture leaves the catch alone.
#[test]
fn removing_a_binding_lets_go_of_a_value_caught_on_its_way() {
    for (kind, held) in [(GestureKind::Drag, false), (0, false), (GestureKind::Pinch, true)] {
        let mut v = table();
        let mut g = Gestures::default();
        drag_one(&mut v, &mut g, GestureFlag::SnapToOrigin);
        g.bind(&mut v, 7, Binding::from_rec(&rec(0, |r| { r.kind = GestureKind::Pinch; (r.vx, r.vy) = (VS, VR); }), &[]));
        g.moved(&mut v, 0, 50.0, 10.0, 16.0);
        g.up(&mut v, 0, 50.0, 10.0, 200.0, false);
        v.step_values(DT, DT / 1000.0);
        g.down(&mut v, 0, 1, 10.0, 10.0, 220.0, vec![Cand::Drag(7)]);
        assert_eq!(v.writer(VX), Some(Writer::User { source: 7, held: true }));
        g.remove(&mut v, 7, kind);
        assert_eq!(v.writer(VX), Some(Writer::User { source: 7, held }));
        g.up(&mut v, 0, 10.0, 10.0, 240.0, false);
        v.set(VX, 3.0, 0);
        assert_eq!(v.value(VX), Some(3.0));
    }
}

/// Caught on the way back along one axis and dragged along the other: the first goes on to where it was going.
#[test]
fn an_axis_the_direction_lock_leaves_goes_on_after_a_catch() {
    for (first, second) in [(VX, VY), (VY, VX)] {
        for cancel in [false, true] {
            let at = |vid, d| if vid == VX { (10.0 + d, 10.0) } else { (10.0, 10.0 + d) };
            let mut v = table();
            let mut g = Gestures::default();
            drag_one(&mut v, &mut g, GestureFlag::DirectionLock | GestureFlag::SnapToOrigin);
            let (x, y) = at(first, 40.0);
            g.moved(&mut v, 0, x, y, 16.0);
            g.up(&mut v, 0, x, y, 200.0, false);
            v.step_values(DT, DT / 1000.0);
            let caught = v.value(first).unwrap();
            assert!(caught > 0.0 && caught <= 40.0, "{caught}");
            g.down(&mut v, 0, 2, 10.0, 10.0, 220.0, vec![Cand::Drag(7)]);
            let (x, y) = at(second, 20.0);
            g.moved(&mut v, 0, x, y, 240.0);
            assert_eq!(v.value(second), Some(20.0));
            g.up(&mut v, 0, x, y, 400.0, cancel);
            for i in 2..200 { v.step_values(f64::from(i) * DT, DT / 1000.0); }
            for vid in [first, second] {
                assert!(v.value(vid).unwrap().abs() < 0.01, "{:?}", v.value(vid));
                v.set(vid, 3.0, 0);
                assert_eq!(v.value(vid), Some(3.0));
            }
        }
    }
}

/// A see-through element is still there for the pointer, as for a tap: it can be dragged.
#[test]
fn a_transparent_element_can_be_dragged() {
    let (mut t, mut c) = card(GestureFlag::SnapToOrigin);
    commit(&mut t, |tx| tx.animate(CARD, AnimateRec { prop: Prop::Opacity, target: 0., ..Default::default() }).unwrap());
    c.frame(DT);
    ptr(&mut t, PointerPhase::Down, 0, 1, 60.0, 60.0, 0.0);
    c.frame(DT);
    ptr(&mut t, PointerPhase::Move, 0, 1, 80.0, 60.0, DT);
    c.frame(DT);
    assert_eq!(px(&t, CARD), 70.0);
}
