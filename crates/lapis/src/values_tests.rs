//! Unit tests of values.rs: value table commands, topological evaluation and dirty marks, cycle rejection, reference counting and release, writers and the one-to-one ValueEnd;
//! plus a microbenchmark (#[ignore]: cargo test -p lapis --release --no-default-features -- --ignored --nocapture vm_bench).
use super::*;
use crate::vm::Builder;
use crate::wire::VmOp as O;

const DT: f64 = 1.0 / 60.0;

fn vid(slot: u32) -> u32 {
    slot | 1 << 24
}

/// Run one frame (without bindings): return its events and published rows
struct Frame {
    events: Vec<ValueEvent>,
    rows: Vec<(u32, Row)>,
}

fn frame(t: &mut ValueTable, now: &mut f64) -> Frame {
    *now += DT * 1000.0;
    t.step_values(*now, DT);
    t.evaluate(DT);
    let mut rows = vec![];
    t.finish(|s, r| rows.push((s, *r)));
    Frame { events: std::mem::take(&mut t.events), rows }
}

fn curve(ms: f32) -> Motion {
    Motion { kind: MotionKind::Curve, duration: ms, p0: 0.0, p1: 0.0, p2: 1.0, p3: 1.0 }
}

fn anim(id: u32, target: f64, m: Motion) -> ValueAnimRec {
    ValueAnimRec { id, target, motion: m, ..Default::default() }
}

fn upload(t: &mut ValueTable, id: u32, b: &Builder) {
    let p = b.build().expect("valid program");
    t.upload(id, p);
}

/// max(0.5, 1 - y / 400)
fn header_scale() -> Builder {
    let mut b = Builder::new(1);
    let (k400, one, half) = (b.k(400.0), b.k(1.0), b.k(0.5));
    let d = b.op(O::Div, 0, k400, 0);
    let s = b.op(O::Sub, one, d, 0);
    let m = b.op(O::Max, half, s, 0);
    b.out(0, m);
    b
}

#[test]
fn create_set_subscribe_and_presented_rows() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    assert!(t.create(vid(1), ValueFlag::Subscribed, 5.0));
    // Cannot create while the slot is taken; an out-of-range slot is refused.
    assert!(!t.create(vid(1), 0, 1.0));
    assert!(!t.create(vid(64), 0, 1.0));
    let f = frame(&mut t, &mut now);
    // A subscribed value delivers its current value once, at once.
    assert_eq!(f.events, vec![ValueEvent { kind: CompositorEventKind::ValueChange, id: vid(1), a: 5.0, b: 0.0 }]);
    assert_eq!(f.rows.len(), 1);
    assert_eq!((f.rows[0].1.vid, f.rows[0].1.value, f.rows[0].1.flags), (vid(1), 5.0, ValuePresent::Live));
    // Unchanged value: no ValueChange and the row is not rewritten.
    let f = frame(&mut t, &mut now);
    assert!(f.events.is_empty() && f.rows.is_empty());
    // set (KeepVelocity): velocity from the frame difference, zero next frame.
    t.set(vid(1), 8.0, ValueSetFlag::KeepVelocity);
    let f = frame(&mut t, &mut now);
    assert_eq!(f.events.len(), 1);
    assert!((t.velocity(vid(1)).unwrap() - 3.0 / DT).abs() < 1e-9);
    let f2 = frame(&mut t, &mut now);
    assert_eq!(t.velocity(vid(1)), Some(0.0));
    assert!(f2.events.is_empty(), "velocity-only change does not send ValueChange");
    assert_eq!(f2.rows.len(), 1, "but the row is republished with the new velocity");
    drop(f);
    // jump (no KeepVelocity): velocity cleared.
    t.set(vid(1), 20.0, 0);
    frame(&mut t, &mut now);
    assert_eq!(t.velocity(vid(1)), Some(0.0));
    // Nothing sent after unsubscribing.
    t.subscribe(vid(1), false);
    t.set(vid(1), 1.0, 0);
    assert!(frame(&mut t, &mut now).events.is_empty());
}

#[test]
fn animate_resolves_exactly_one_end_per_command() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), 0, 0.0);
    frame(&mut t, &mut now);
    // Run to arrival: intermediate values follow the curve, then Done (a = final value).
    t.animate(&anim(vid(1), 100.0, curve(100.0)));
    let mut ends = vec![];
    let mut values = vec![];
    for _ in 0..10 {
        let f = frame(&mut t, &mut now);
        values.push(t.value(vid(1)).unwrap());
        ends.extend(f.events.into_iter().filter(|e| e.kind == CompositorEventKind::ValueEnd));
    }
    assert!(values.windows(2).all(|w| w[0] <= w[1]), "{values:?}");
    assert_eq!(ends, vec![ValueEvent { kind: CompositorEventKind::ValueEnd, id: vid(1), a: 100.0, b: ValueEnd::Done as f64 }]);
    // A new animateTo interrupts the old one (Interrupted), so do set and stop.
    t.animate(&anim(vid(1), 0.0, curve(1000.0)));
    t.animate(&anim(vid(1), 50.0, curve(1000.0)));
    let mut reasons: Vec<f64> = frame(&mut t, &mut now).events.iter().filter(|e| e.kind == CompositorEventKind::ValueEnd).map(|e| e.b).collect();
    t.set(vid(1), 3.0, 0);
    t.animate(&anim(vid(1), 10.0, curve(1000.0)));
    t.stop(vid(1));
    reasons.extend(t.events.iter().filter(|e| e.kind == CompositorEventKind::ValueEnd).map(|e| e.b));
    assert_eq!(reasons, vec![1.0, 1.0, 1.0]);
    t.events.clear();
    // Immediate (None): arrives in the same frame.
    t.animate(&anim(vid(1), 7.0, Motion::default()));
    assert_eq!(t.events.last().map(|e| (e.a, e.b)), Some((7.0, 0.0)));
    // Nonexistent value: Released; still running when released: Released.
    t.events.clear();
    t.animate(&anim(vid(9), 1.0, curve(10.0)));
    t.animate(&anim(vid(1), 99.0, curve(1000.0)));
    t.release(vid(1));
    let reasons: Vec<f64> = t.events.iter().map(|e| e.b).collect();
    assert_eq!(reasons, vec![4.0, 4.0]);
    assert_eq!(t.value(vid(1)), None, "released and freed");
}

#[test]
fn color_values_animate_in_oklab() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), ValueFlag::Color, 0xff0000ffu32 as f64);
    t.animate(&anim(vid(1), 0x0000ffffu32 as f64, Motion { kind: MotionKind::Curve, duration: 100.0, p0: 0.0, p1: 0.0, p2: 1.0, p3: 1.0 }));
    frame(&mut t, &mut now);
    frame(&mut t, &mut now);
    let mid = t.value(vid(1)).unwrap() as u32;
    // First two frames = linear progress at 33 ms.
    let p = 2.0 * DT / 0.1;
    assert_eq!(mid, crate::color::mix(0xff0000ff, 0x0000ffff, p));
    for _ in 0..10 {
        frame(&mut t, &mut now);
    }
    assert_eq!(t.value(vid(1)).unwrap() as u32, 0x0000ffff);
}

#[test]
fn keyframes_replace_and_hold_the_last_value() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), 0, 5.0);
    let linear = |offset: f32, value: f32| LoopKey { offset, value, x1: 0.0, y1: 0.0, x2: 1.0, y2: 1.0 };
    let r = KeyframesRec { id: vid(1), period: 100.0, iterations: 1.0, delay: 50.0, count: 3, ..Default::default() };
    t.keyframes(&r, &[linear(0.0, 0.0), linear(0.5, 10.0), linear(1.0, 0.0)]);
    // During the delay the value stays.
    frame(&mut t, &mut now);
    frame(&mut t, &mut now);
    assert_eq!(t.value(vid(1)), Some(5.0));
    let mut ends = 0;
    for _ in 0..12 {
        let f = frame(&mut t, &mut now);
        ends += f.events.iter().filter(|e| e.kind == CompositorEventKind::ValueEnd && e.b == 0.0).count();
    }
    assert_eq!(ends, 1);
    assert_eq!(t.value(vid(1)), Some(0.0));
}

/// Keyframes that are refused leave what is running as it was.
#[test]
fn refused_keyframes_do_not_stop_the_animation() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), 0, 0.0);
    t.animate(&anim(vid(1), 100.0, curve(100.0)));
    t.keyframes(&KeyframesRec { id: vid(1), period: 0.0, iterations: 1.0, ..Default::default() }, &[]);
    let events = frame(&mut t, &mut now).events;
    let ends: Vec<f64> = events.iter().filter(|e| e.kind == CompositorEventKind::ValueEnd).map(|e| e.b).collect();
    assert_eq!(ends, [ValueEnd::Rejected as f64]);
    assert!(t.is_animating(vid(1)));
}

/// Topological order, only dirty ones: chain a → b → c plus b → d
#[test]
fn derived_graph_is_topological_and_dirty_only() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), 0, 0.0);
    upload(&mut t, 1, &header_scale());
    let mut double = Builder::new(1);
    let two = double.k(2.0);
    let m = double.op(O::Mul, 0, two, 0);
    double.out(0, m);
    upload(&mut t, 2, &double);
    assert!(t.derive(1, 1, 1, &[vid(1), vid(2)]));
    assert!(t.derive(2, 1, 1, &[vid(2), vid(3)]));
    assert!(t.derive(2, 1, 1, &[vid(2), vid(4)]));
    t.applied();
    frame(&mut t, &mut now);
    assert_eq!(t.evaluated, 3, "fresh nodes evaluate once");
    assert_eq!((t.value(vid(2)), t.value(vid(3))), (Some(1.0), Some(2.0)));
    // At rest: nothing is evaluated.
    frame(&mut t, &mut now);
    assert_eq!(t.evaluated, 0);
    // Input changed: the whole chain is evaluated in topological order in one frame.
    t.set(vid(1), 100.0, 0);
    frame(&mut t, &mut now);
    assert_eq!(t.evaluated, 3);
    assert_eq!((t.value(vid(2)), t.value(vid(3)), t.value(vid(4))), (Some(0.75), Some(1.5), Some(1.5)));
    // Output unchanged (clamped by max): downstream not evaluated.
    t.set(vid(1), 1000.0, 0);
    frame(&mut t, &mut now);
    t.set(vid(1), 2000.0, 0);
    frame(&mut t, &mut now);
    assert_eq!(t.evaluated, 1, "0.5 stays 0.5, the chain stops");
    // Derived values are read-only: set is dropped, animateTo rejected.
    t.set(vid(2), 9.0, 0);
    t.animate(&anim(vid(2), 9.0, curve(10.0)));
    assert_eq!(t.events.last().map(|e| e.b), Some(ValueEnd::Rejected as f64));
    assert_eq!(t.value(vid(2)), Some(0.5));
}

/// Cycles are rejected: an output cannot be an existing value (including its own input); inputs must exist
#[test]
fn cycles_and_dangling_inputs_are_rejected() {
    let mut t = ValueTable::new(64);
    t.create(vid(1), 0, 0.0);
    upload(&mut t, 1, &header_scale());
    assert!(!t.derive(1, 1, 1, &[vid(1), vid(1)]), "self loop");
    assert!(t.derive(1, 1, 1, &[vid(1), vid(2)]));
    // b as an "output" of a again: would cycle.
    assert!(!t.derive(1, 1, 1, &[vid(2), vid(1)]));
    // Input does not exist yet (TS passes a value not yet created).
    assert!(!t.derive(1, 1, 1, &[vid(7), vid(8)]));
    // Counts differ from the program; program does not exist.
    assert!(!t.derive(1, 2, 1, &[vid(1), vid(2), vid(9)]));
    assert!(!t.derive(5, 1, 1, &[vid(1), vid(9)]));
    // Two outputs collide on a slot.
    let mut two = Builder::new(1);
    two.out(0, 0);
    two.out(1, 0);
    upload(&mut t, 2, &two);
    assert!(!t.derive(2, 1, 2, &[vid(1), vid(10), vid(10)]));
    assert_eq!(t.live_count(), 2);
}

/// Reference counting: after TS releases an input the slot stays while derived values and bindings use it; releasing all cascades and frees the program too
#[test]
fn refs_keep_inputs_alive_and_cascade() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), 0, 40.0);
    upload(&mut t, 1, &header_scale());
    t.derive(1, 1, 1, &[vid(1), vid(2)]);
    t.applied();
    t.bind(7, Prop::ScaleX, vid(2));
    t.release(vid(1));
    t.release(vid(2));
    let f = frame(&mut t, &mut now);
    assert_eq!(t.live_count(), 2, "binding keeps the derived value, which keeps its input");
    assert!(f.rows.iter().all(|(_, r)| r.vid != 0));
    assert_eq!(t.program_count(), 1);
    // Node deletion: unbinds → cascading release, presented rows cleared.
    t.unbind_node(7);
    let f = frame(&mut t, &mut now);
    assert_eq!(t.live_count(), 0);
    assert_eq!(t.program_count(), 0);
    let zeroed: Vec<u32> = f.rows.iter().filter(|(_, r)| r.vid == 0).map(|(s, _)| *s).collect();
    assert_eq!(zeroed.len(), 2);
    // The slot is reusable (new generation).
    assert!(t.create(2 | 2 << 24, 0, 1.0));
    assert_eq!(t.value(vid(2)), None, "the old generation is not reachable");
    // A program uploaded and unused is freed when the transaction is applied.
    upload(&mut t, 3, &header_scale());
    t.applied();
    assert_eq!(t.program_count(), 0);
}

/// Writers: while the user holds, TS set is dropped and animateTo rejected; another user writer cannot enter; after release (automatic phase) a TS write interrupts;
/// a user begin interrupts a TS animation (User)
#[test]
fn writer_rules() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), 0, 0.0);
    t.seq = 7;
    t.animate(&anim(vid(1), 100.0, curve(1000.0)));
    frame(&mut t, &mut now);
    assert!(t.user_begin(vid(1), 11));
    assert_eq!(t.events.last().map(|e| e.b), Some(ValueEnd::User as f64));
    assert_eq!(t.writer(vid(1)), Some(Writer::User { source: 11, held: true }));
    t.events.clear();
    assert!(t.user_write(vid(1), 11, 30.0));
    t.set(vid(1), 5.0, 0);
    t.animate(&anim(vid(1), 5.0, curve(100.0)));
    assert_eq!(t.events.last().map(|e| e.b), Some(ValueEnd::Rejected as f64));
    assert!(!t.user_begin(vid(1), 12), "the first user writer wins");
    assert!(!t.user_write(vid(1), 12, 99.0));
    frame(&mut t, &mut now);
    assert_eq!(t.value(vid(1)), Some(30.0));
    assert!(t.velocity(vid(1)).unwrap() > 0.0, "user writes estimate velocity");
    // Release: automatic phase; a TS write interrupts it, the writer becomes TS, the epoch is the current transaction number.
    t.user_release(vid(1), 11);
    t.seq = 9;
    t.set(vid(1), 1.0, 0);
    assert_eq!(t.writer(vid(1)), Some(Writer::Ts));
    frame(&mut t, &mut now);
    assert_eq!(t.value(vid(1)), Some(1.0));
    // After release another user writer may begin.
    assert!(t.user_begin(vid(1), 12));
}

#[test]
fn builtins_spring_follow_and_velocity() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), 0, 0.0);
    assert!(t.builtin(&BuiltinRec { id: vid(2), kind: BuiltinOp::SpringFollow, source: vid(1), p0: 300.0, p1: 30.0, p2: 1.0, ..Default::default() }));
    assert!(t.builtin(&BuiltinRec { id: vid(3), kind: BuiltinOp::Velocity, source: vid(2), ..Default::default() }));
    assert!(!t.builtin(&BuiltinRec { id: vid(4), kind: 9, source: vid(1), ..Default::default() }));
    frame(&mut t, &mut now);
    assert_eq!(t.value(vid(2)), Some(0.0));
    t.set(vid(1), 100.0, 0);
    let mut last = 0.0;
    for k in 0..240 {
        frame(&mut t, &mut now);
        let v = t.value(vid(2)).unwrap();
        if k < 5 {
            assert!(v > last, "spring moves toward the source");
            assert!(t.value(vid(3)).unwrap() > 0.0, "velocity of the follower");
        }
        last = v;
    }
    assert_eq!(t.value(vid(2)), Some(100.0));
    assert_eq!(t.value(vid(3)), Some(0.0));
}

/// A derived program outputting NaN keeps the previous value, is marked Faulted and sends ValueFault once
#[test]
fn nan_outputs_keep_the_previous_value() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), 0, 4.0);
    let mut b = Builder::new(1);
    let s = b.op(O::Sqrt, 0, 0, 0);
    b.out(0, s);
    upload(&mut t, 1, &b);
    t.derive(1, 1, 1, &[vid(1), vid(2)]);
    frame(&mut t, &mut now);
    assert_eq!(t.value(vid(2)), Some(2.0));
    let mut faults = 0;
    for v in [-1.0, -2.0, -3.0] {
        t.set(vid(1), v, 0);
        let f = frame(&mut t, &mut now);
        faults += f.events.iter().filter(|e| e.kind == CompositorEventKind::ValueFault).count();
        assert_eq!(t.value(vid(2)), Some(2.0));
        assert!(f.rows.iter().any(|(_, r)| r.vid == vid(2) && r.flags & ValuePresent::Faulted != 0) || v != -1.0);
    }
    assert_eq!(faults, 1);
    t.set(vid(1), 9.0, 0);
    frame(&mut t, &mut now);
    assert_eq!(t.value(vid(2)), Some(3.0));
}

// ───────── Microbenchmark ─────────

/// Three programs: title scaling (3 instructions), four-segment interpolate + mixColor (about 15), parallax pair (about 25)
fn bench_programs() -> Vec<(&'static str, Builder, fn(f64) -> f64)> {
    let mut v: Vec<(&'static str, Builder, fn(f64) -> f64)> = vec![];
    v.push(("header-scale", header_scale(), |y| f64::max(0.5, 1.0 - y / 400.0)));
    // interpolate (4 segments) → 0..1 → mix between two colors, plus a clamped opacity
    let mut b = Builder::new(1);
    let t = b.table(&[0.0, 100.0, 200.0, 300.0, 400.0], &[0.0, 0.2, 0.5, 0.9, 1.0], 3);
    let u = b.op(O::Interp, 0, t, 0);
    let (c0, c1) = (b.k(0xff0000ffu32 as f64), b.k(0x0000ffffu32 as f64));
    let c = b.op(O::MixColor, c0, c1, u);
    let (zero, one, k) = (b.k(0.0), b.k(1.0), b.k(0.01));
    let o1 = b.op(O::Mul, 0, k, 0);
    let o2 = b.op(O::Sub, one, o1, 0);
    let o3 = b.op(O::Clamp, o2, zero, one);
    let h = b.k(0.5);
    let o4 = b.op(O::Mul, o3, h, 0);
    let o5 = b.op(O::Add, o4, h, 0);
    let k250 = b.k(250.0);
    let g = b.op(O::Gt, 0, k250, 0);
    let o6 = b.op(O::Select, g, o5, o3);
    let s1 = b.op(O::Mix, zero, one, u);
    let s2 = b.op(O::Max, s1, o6, 0);
    let s3 = b.op(O::Min, s2, one, 0);
    b.out(0, c);
    b.out(1, s3);
    v.push(("interp+mixColor", b, |y| {
        const XS: [f64; 5] = [0.0, 100.0, 200.0, 300.0, 400.0];
        const YS: [f64; 5] = [0.0, 0.2, 0.5, 0.9, 1.0];
        let u = if y <= XS[0] {
            YS[0]
        } else if y >= XS[4] {
            YS[4]
        } else {
            let mut i = 0;
            while i + 2 < 5 && y >= XS[i + 1] {
                i += 1;
            }
            YS[i] + (YS[i + 1] - YS[i]) * (y - XS[i]) / (XS[i + 1] - XS[i])
        };
        let c = crate::color::mix(0xff0000ff, 0x0000ffff, u) as f64;
        let o3 = (1.0 - y * 0.01).clamp(0.0, 1.0);
        let o6 = if y > 250.0 { o3 * 0.5 + 0.5 } else { o3 };
        c + (u.max(o6)).min(1.0)
    }));
    // Parallax: t = y / 300, r = clamp(…); cos / sin, ternary
    let mut b = Builder::new(1);
    let (k300, k2, k40, k10, zero, one, half, pi) = (b.k(300.0), b.k(2.0), b.k(40.0), b.k(10.0), b.k(0.0), b.k(1.0), b.k(0.5), b.k(std::f64::consts::PI));
    let t0 = b.op(O::Div, 0, k300, 0);
    let t1 = b.op(O::Clamp, t0, zero, one);
    let a0 = b.op(O::Mul, t1, pi, 0);
    let a1 = b.op(O::Mul, a0, k2, 0);
    let cs = b.op(O::Cos, a1, 0, 0);
    let sn = b.op(O::Sin, a1, 0, 0);
    let r0 = b.op(O::Mul, t1, k40, 0);
    let r1 = b.op(O::Add, r0, k10, 0);
    let x0 = b.op(O::Mul, cs, r1, 0);
    let y0 = b.op(O::Mul, sn, r1, 0);
    let g = b.op(O::Gt, t1, half, 0);
    let x1 = b.op(O::Neg, x0, 0, 0);
    let x2 = b.op(O::Select, g, x1, x0);
    let y1 = b.op(O::Abs, y0, 0, 0);
    let y2 = b.op(O::Select, g, y1, y0);
    let x3 = b.op(O::Round, x2, 0, 0);
    let y3 = b.op(O::Floor, y2, 0, 0);
    let x4 = b.op(O::Min, x3, k300, 0);
    let y4 = b.op(O::Max, y3, zero, 0);
    let d0 = b.op(O::Mul, x4, x4, 0);
    let d1 = b.op(O::Mul, y4, y4, 0);
    let d2 = b.op(O::Add, d0, d1, 0);
    let d3 = b.op(O::Sqrt, d2, 0, 0);
    let x5 = b.op(O::Add, x4, d3, 0);
    b.out(0, x5);
    b.out(1, y4);
    v.push(("parallax", b, |y| {
        let t = (y / 300.0).clamp(0.0, 1.0);
        let a = t * std::f64::consts::PI * 2.0;
        let r = t * 40.0 + 10.0;
        // libm here too (the comparison is interpretation overhead, not libm versus the platform math library).
        let (x0, y0) = (libm::cos(a) * r, libm::sin(a) * r);
        let (x, yy) = if t > 0.5 { (-x0, y0.abs()) } else { (x0, y0) };
        let (x, yy) = (x.round().min(300.0), yy.floor().max(0.0));
        x + (x * x + yy * yy).sqrt() + yy
    }));
    v
}

fn percentile(mut xs: Vec<f64>, p: f64) -> f64 {
    xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    xs[((xs.len() - 1) as f64 * p).round() as usize]
}

/// Acceptance: a derivation graph of 1000 instances has per-frame p99 < 200 µs; compared with "the same formula as a Rust closure" (the AOT bound).
/// Meaningful only in release: cargo test -p lapis --release --no-default-features -- --ignored --nocapture vm_bench
#[test]
#[ignore = "benchmark: run by hand"]
fn vm_bench() {
    use std::hint::black_box;
    use std::time::Instant;
    let frames = 2000;
    println!("vm_bench: {} build, {} frames per row", if cfg!(debug_assertions) { "DEBUG" } else { "release" }, frames);
    println!("{:<16} {:>6} {:>6} {:>12} {:>12} {:>14} {:>14} {:>16} {:>8}", "program", "instr", "n", "vm ns/eval", "fn ns/eval", "frame p50 µs", "frame p99 µs", "best-of-5 p99 µs", "vm/fn");
    let mut over: Vec<String> = vec![];
    for (name, b, f) in bench_programs() {
        let prog = b.build().unwrap();
        for n in [1u32, 100, 1000] {
            // Value table: n inputs and n derived nodes (everything changes each frame: worst case)
            let mut t = ValueTable::new(4 * n + 16);
            let mut now = 0.0;
            for i in 0..n {
                t.create(vid(1 + i), 0, i as f64);
            }
            t.upload(1, prog.clone());
            let outs = prog.n_out as u32;
            for i in 0..n {
                let mut ids = vec![vid(1 + i)];
                for k in 0..outs {
                    ids.push(vid(n + 1 + i * outs + k));
                }
                assert!(t.derive(1, 1, outs, &ids));
            }
            t.applied();
            frame(&mut t, &mut now);
            // The same frame sequence 5 times: times is the wall clock of the first pass (p50 / p99 and acceptance use it); best is the fastest of 5 per frame
            // (removes preempted frames on a busy machine, leaving the value table's own cost, for reference)
            let mut times = Vec::with_capacity(frames);
            let mut best = vec![f64::INFINITY; frames];
            for pass in 0..5 {
                for (fr, best_fr) in best.iter_mut().enumerate().take(frames) {
                    for i in 0..n {
                        t.set(vid(1 + i), ((fr + 1) as f64 * 3.0 + i as f64 + pass as f64 * 0.5) % 500.0, ValueSetFlag::KeepVelocity);
                    }
                    now += 16.0;
                    let t0 = Instant::now();
                    t.step_values(now, DT);
                    t.evaluate(DT);
                    t.finish(|s, r| {
                        black_box((s, r));
                    });
                    let us = t0.elapsed().as_secs_f64() * 1e6;
                    if pass == 0 {
                        times.push(us);
                    }
                    *best_fr = best_fr.min(us);
                    t.events.clear();
                    assert_eq!(t.evaluated, n);
                }
            }
            // Pure evaluation: interpreter versus closure
            let reps = 200_000;
            let mut o = [0.0; 8];
            let mut regs = [0.0; 128];
            let t0 = Instant::now();
            for i in 0..reps {
                prog.run_in(&mut regs, black_box(&[(i % 500) as f64]), &mut o);
                black_box(&o);
            }
            let vm_ns = t0.elapsed().as_secs_f64() * 1e9 / reps as f64;
            let t0 = Instant::now();
            let mut acc = 0.0;
            for i in 0..reps {
                acc += f(black_box((i % 500) as f64));
            }
            black_box(acc);
            let fn_ns = t0.elapsed().as_secs_f64() * 1e9 / reps as f64;
            let p50 = percentile(times.clone(), 0.5);
            let p99 = percentile(times, 0.99);
            let best99 = percentile(best, 0.99);
            println!("{:<16} {:>6} {:>6} {:>12.1} {:>12.1} {:>14.1} {:>14.1} {:>16.1} {:>8.1}", name, prog.code.len(), n, vm_ns, fn_ns, p50, p99, best99, vm_ns / fn_ns.max(0.01));
            if n == 1000 && !cfg!(debug_assertions) && (p99 >= 200.0 || p99.is_nan()) {
                over.push(format!("{name}: 1000 instances p99 {p99:.1} µs ≥ 200 µs"));
            }
        }
    }
    assert!(over.is_empty(), "{over:?}");
}

/// Writer interface used by scroll containers. user_animate is one animation of the automatic phase (no ValueEnd, a TS write interrupts); user_target lets consecutive notches
/// continue from the previous target; user_drive writes after step_values and still marks the change (derived values recompute the same frame); a NoEnd ValueAnimate sends no ValueEnd
#[test]
fn scroll_writer_helpers() {
    let mut t = ValueTable::new(64);
    let mut now = 0.0;
    t.create(vid(1), 0, 10.0);
    upload(&mut t, 1, &header_scale());
    assert!(t.derive(1, 1, 1, &[vid(1), vid(2)]));
    frame(&mut t, &mut now);
    // Not the writer: refused.
    assert!(!t.user_animate(vid(1), 5, 50.0, &curve(100.0)));
    assert!(t.user_begin(vid(1), 5));
    assert!(t.user_animate(vid(1), 5, 50.0, &curve(100.0)));
    t.user_release(vid(1), 5);
    assert_eq!(t.user_target(vid(1), 5), Some(50.0));
    assert_eq!(t.user_target(vid(1), 6), None);
    let mut ends = 0;
    for _ in 0..8 {
        ends += frame(&mut t, &mut now).events.iter().filter(|e| e.kind == CompositorEventKind::ValueEnd).count();
    }
    assert_eq!(t.value(vid(1)), Some(50.0));
    assert_eq!(ends, 0, "the user's own animation sends no ValueEnd");
    // A TS write interrupts the automatic phase.
    assert!(t.user_animate(vid(1), 5, 90.0, &curve(1000.0)));
    frame(&mut t, &mut now);
    t.set(vid(1), 20.0, 0);
    assert_eq!(t.writer(vid(1)), Some(Writer::Ts));
    assert_eq!(t.user_target(vid(1), 5), None);
    frame(&mut t, &mut now);
    assert_eq!(t.value(vid(1)), Some(20.0));
    // user_drive after step_values: evaluate still sees the change.
    assert!(t.user_begin(vid(1), 5));
    t.user_release(vid(1), 5);
    now += DT * 1000.0;
    t.step_values(now, DT);
    assert!(t.user_drive(vid(1), 5, 200.0, 600.0));
    t.evaluate(DT);
    assert_eq!(t.value(vid(2)), Some(0.5_f64.max(1.0 - 200.0 / 400.0)));
    assert_eq!(t.velocity(vid(1)), Some(600.0));
    t.finish(|_, _| {});
    assert!(!t.user_drive(vid(1), 6, 1.0, 0.0), "only the writer drives");
    // NoEnd: no ValueEnd on rejection, release or completion.
    t.events.clear();
    t.animate(&ValueAnimRec { id: vid(1), flags: AnimFlag::NoEnd, target: 5.0, motion: curve(32.0), ..Default::default() });
    t.animate(&ValueAnimRec { id: vid(9), flags: AnimFlag::NoEnd, target: 5.0, ..Default::default() });
    for _ in 0..4 {
        frame(&mut t, &mut now);
    }
    assert_eq!(t.value(vid(1)), Some(5.0));
    assert!(t.events.is_empty());
    assert_eq!(t.vid_of_slot(1), vid(1));
    assert_eq!(t.vid_of_slot(40), 0);
}

/// One of two outputs is let go and its slot goes to another value, which the program still running for the other output must leave alone.
#[test]
fn a_program_does_not_write_the_slot_of_a_released_output() {
    for gone in [0, 1] {
        let mut t = ValueTable::new(64);
        let mut now = 0.0;
        t.create(vid(1), 0, 0.0);
        let mut b = Builder::new(1);
        let (one, two) = (b.k(1.0), b.k(2.0));
        let (p, q) = (b.op(O::Add, 0, one, 0), b.op(O::Add, 0, two, 0));
        b.out(0, p);
        b.out(1, q);
        upload(&mut t, 7, &b);
        assert!(t.derive(7, 1, 2, &[vid(1), vid(2), vid(3)]));
        t.applied();
        frame(&mut t, &mut now);
        let (freed, kept) = (2 + gone, 3 - gone);
        t.release(vid(freed));
        assert!(frame(&mut t, &mut now).rows.iter().any(|(s, r)| *s == freed && r.vid == 0), "the slot is given back");
        let new = freed | 2 << 24;
        assert!(t.create(new, ValueFlag::Subscribed, 100.0));
        frame(&mut t, &mut now);
        t.set(new, 160.0, ValueSetFlag::KeepVelocity);
        t.set(vid(1), 5.0, 0);
        let f = frame(&mut t, &mut now);
        let row = |f: &Frame, s| f.rows.iter().find(|(n, _)| *n == s).map(|(_, r)| (r.value, r.velocity));
        assert_eq!(row(&f, freed), Some((160.0, 60.0 / DT)), "output {gone}");
        assert_eq!(row(&f, kept).unwrap().0, if gone == 0 { 7.0 } else { 6.0 });
        assert_eq!(f.events.iter().map(|e| (e.id, e.a)).collect::<Vec<_>>(), [(new, 160.0)]);
        // A frame that does not run the program lets the velocity of its own outputs go, and only theirs.
        t.set(new, 220.0, ValueSetFlag::KeepVelocity);
        assert_eq!(row(&frame(&mut t, &mut now), freed), Some((220.0, 60.0 / DT)));
        t.release(vid(kept));
        t.release(vid(1));
        frame(&mut t, &mut now);
        assert_eq!((t.program_count(), t.live_count()), (0, 1));
    }
}
