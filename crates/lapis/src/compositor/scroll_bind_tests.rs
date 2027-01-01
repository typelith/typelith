//! Compositor unit tests of scroll binding. Headless, deterministic multi-container sync:
//! a "date header" and several rows bound to one value; each frame asserts that every container's presented scrollX equals the value (clamped to its range) bit for bit. Also: writer handover with clamping first;
//! exclusivity while held (TS set is dropped); momentum advances before evaluate and a TS write interrupts it; one mouse wheel notch is an automatic-phase animation of the value;
//! a NoEnd write sends no ValueEnd; Quiet; rows created and bound in the same transaction are aligned on the first frame; removed rows unbind; optimistic wheel hit testing on the compositor.
use super::*;

use crate::transport::{Config, Transaction, Transport};
use crate::vm::Builder;
use crate::wire::VmOp as O;
use super::WheelDisposition::{Consumed, ForwardToUi as Forward};

const DT: f64 = 1000.0 / 60.0;
const V: u32 = 6 | 1 << 24;
const ROOT: u32 = 1;
/// Date header: width 100, content 400 (max 300); two rows: content 300 (max 200).
const HEAD: u32 = 2;
const ROW1: u32 = 3;
const ROW2: u32 = 4;

fn scene() -> (Transport, Comp) {
    let t = Transport::new(Config { width: 200, height: 200, max_slots: 64, ..Config::default() }).unwrap();
    let c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
    (t, c)
}
fn node(tx: &mut Transaction, id: u32, parent: u32, rect: [f32; 4]) {
    tx.create(id).unwrap();
    if parent != 0 {
        tx.insert(id, parent, 0).unwrap();
    }
    tx.set_box(id, BoxRec { x: rect[0], y: rect[1], w: rect[2], h: rect[3], opacity: 1., ..Default::default() }).unwrap();
}
fn scroller(tx: &mut Transaction, id: u32, y: f32, content_w: f32, flags: u32) {
    node(tx, id, ROOT, [0., y, 100., 20.]);
    tx.scrollable(id, ScrollRec { contentW: content_w, contentH: 20., flags, ..Default::default() }).unwrap();
}
/// Root + date header + two rows, all three bound to V (initially 0).
fn synced() -> (Transport, Comp) {
    let (mut t, mut c) = scene();
    let mut tx = Transaction::new();
    tx.value_create(V, 0, 0.0).unwrap();
    node(&mut tx, ROOT, 0, [0., 0., 200., 200.]);
    tx.set_root(ROOT).unwrap();
    scroller(&mut tx, HEAD, 0., 400., 0);
    scroller(&mut tx, ROW1, 30., 300., ScrollFlag::Quiet);
    scroller(&mut tx, ROW2, 60., 300., ScrollFlag::Quiet);
    for id in [HEAD, ROW1, ROW2] {
        tx.value_bind(id, Prop::ScrollX, V).unwrap();
    }
    t.commit(&mut tx).unwrap();
    c.frame(DT);
    (t, c)
}
fn sx(t: &Transport, id: u32) -> f32 {
    t.presented(id).map_or(f32::NAN, |p| p.scrollX)
}
fn wheel(t: &mut Transport, id: u32, dx: f64, phase: u32, time: f64) {
    assert!(t.input(Input { kind: InputKind::Wheel, id, phase, time, dx, dy: 0.0, ..Input::default() }));
}
fn commit(t: &mut Transport, f: impl FnOnce(&mut Transaction)) {
    let mut tx = Transaction::new();
    f(&mut tx);
    t.commit(&mut tx).unwrap();
}
/// Every container this frame agrees with the value: header = value (clamped to [0, 300]), rows = value clamped to [0, 200].
fn assert_aligned(t: &Transport, c: &Comp, at: &str) {
    let v = c.debug_value(V);
    assert_eq!(sx(t, HEAD), v.clamp(0.0, 300.0) as f32, "{at}: header vs value {v}");
    for id in [ROW1, ROW2] {
        assert_eq!(sx(t, id), v.clamp(0.0, 200.0) as f32, "{at}: row {id} vs value {v}");
    }
}
fn events(t: &mut Transport) -> Vec<Event> {
    let mut out = vec![];
    while let Some(e) = t.poll() {
        out.push(e);
    }
    out
}

#[test]
fn drag_moves_every_container_in_the_same_frame_and_readers_clamp() {
    let (mut t, mut c) = synced();
    assert_aligned(&t, &c, "mount");
    // Hold and drag the header on a trackpad: one Update per frame, all containers follow in the same frame.
    let mut time = 0.0;
    wheel(&mut t, HEAD, 0.0, WheelPhase::Begin, time);
    for i in 0..12 {
        time += DT;
        wheel(&mut t, HEAD, 20.0, WheelPhase::Update, time);
        c.frame(DT);
        assert_aligned(&t, &c, &format!("drag frame {i}"));
        assert_eq!(c.values.writer(V), Some(Writer::User { source: c.lookup(HEAD), held: true }));
    }
    // Value 240: header 240, rows stop at their max 200.
    assert_eq!(c.debug_value(V), 240.0);
    assert_eq!((sx(&t, HEAD), sx(&t, ROW1)), (240.0, 200.0));
    // The writer clamps the value to its own range: the header's max is 300.
    for _ in 0..10 {
        time += DT;
        wheel(&mut t, HEAD, 20.0, WheelPhase::Update, time);
        c.frame(DT);
    }
    assert_eq!(c.debug_value(V), 300.0);
    assert_aligned(&t, &c, "header at its end");
    c.init_scale(3.);
    commit(&mut t, |tx| {
        tx.scrollable(HEAD, ScrollRec { contentW: 100., contentH: 10_000_000., ..Default::default() }).unwrap();
        tx.animate(HEAD, AnimateRec { prop: Prop::ScrollY, target: 8_388_608., ..Default::default() }).unwrap();
        node(tx, 5, HEAD, [0., 8_388_609., 10., 10.]);
    });
    c.frame(DT);
    assert_eq!(c.screen_box(c.lookup(5), 0)[1], 3.);
    assert_eq!(t.presented(5).unwrap().y, 1.);
}

#[test]
fn a_new_writer_clamps_the_value_into_its_own_range_first() {
    let (mut t, mut c) = synced();
    commit(&mut t, |tx| tx.value_set(V, 0, 260.0).unwrap());
    c.frame(DT);
    // A TS write is not clamped: value 260, header 260, rows 200.
    assert_eq!(c.debug_value(V), 260.0);
    assert_eq!((sx(&t, HEAD), sx(&t, ROW1)), (260.0, 200.0));
    // Row 1 becomes the writer: clamp the value to 200 first, then apply −10 (no jump from 260 to 250).
    wheel(&mut t, ROW1, -10.0, WheelPhase::Begin, 0.0);
    c.frame(DT);
    assert_eq!(c.debug_value(V), 190.0);
    assert_aligned(&t, &c, "after the handoff");
}

#[test]
fn held_writer_is_exclusive_then_inertia_runs_before_evaluate_and_ts_interrupts_it() {
    let (mut t, mut c) = synced();
    // Derived value out = v / 2: momentum writes the value back in step 4 (before evaluate), so every frame out equals this frame's v / 2 with no lag.
    let mut b = Builder::new(1);
    let two = b.k(2.0);
    let half = b.op(O::Div, 0, two, 0);
    b.out(0, half);
    let (n_in, n_out, n_regs, n_const, n_code, hash, data) = b.data();
    let out = 7 | 1 << 24;
    commit(&mut t, |tx| {
        let r = ProgramRec { nIn: n_in, nOut: n_out, nRegs: n_regs, nConst: n_const, nCode: n_code, hash, ..Default::default() };
        tx.upload_program(9, r, &data).unwrap();
        tx.value_derive(9, 1, 1, &[V, out]).unwrap();
    });
    c.frame(DT);
    let mut time = 0.0;
    wheel(&mut t, ROW2, 0.0, WheelPhase::Begin, time);
    for _ in 0..6 {
        time += DT;
        wheel(&mut t, ROW2, 15.0, WheelPhase::Update, time);
        c.frame(DT);
    }
    assert_eq!(c.debug_value(V), 90.0);
    // While held: TS set is dropped and another container's wheel cannot write either.
    commit(&mut t, |tx| tx.value_set(V, 0, 5.0).unwrap());
    wheel(&mut t, HEAD, 40.0, WheelPhase::Discrete, time);
    c.frame(DT);
    assert_eq!(c.debug_value(V), 90.0, "the held writer owns the value");
    assert_aligned(&t, &c, "held");
    // Release: momentum advances frame by frame and the derived value follows in the same frame.
    time += DT;
    wheel(&mut t, ROW2, 15.0, WheelPhase::End, time);
    let mut last = 0.0;
    for i in 0..5 {
        c.frame(DT);
        let v = c.debug_value(V);
        assert!(v > last, "inertia keeps moving (frame {i}: {v})");
        assert_eq!(c.debug_value(out), v / 2.0, "derived value in the same frame (frame {i})");
        assert_aligned(&t, &c, &format!("inertia frame {i}"));
        last = v;
    }
    assert_eq!(c.values.writer(V), Some(Writer::User { source: c.lookup(ROW2), held: false }));
    // A TS write during momentum interrupts it: all containers stop at the written value.
    commit(&mut t, |tx| tx.value_set(V, 0, 50.0).unwrap());
    for _ in 0..4 {
        c.frame(DT);
        assert_eq!(c.debug_value(V), 50.0);
        assert_aligned(&t, &c, "after the TS write");
    }
    assert_eq!(c.values.writer(V), Some(Writer::Ts));
}

#[test]
fn inertia_stops_at_the_writer_edge_and_wheel_ticks_animate_the_value() {
    let (mut t, mut c) = synced();
    let mut time = 0.0;
    wheel(&mut t, ROW1, 0.0, WheelPhase::Begin, time);
    for _ in 0..4 {
        time += DT;
        wheel(&mut t, ROW1, 40.0, WheelPhase::Update, time);
        c.frame(DT);
    }
    wheel(&mut t, ROW1, 0.0, WheelPhase::End, time);
    for i in 0..60 {
        c.frame(DT);
        assert_aligned(&t, &c, &format!("inertia {i}"));
    }
    // The writer (row 1) has range [0, 200]: momentum stops at 200, and so does the header (not its own 300).
    assert_eq!(c.debug_value(V), 200.0);
    assert_eq!(sx(&t, HEAD), 200.0);
    // One mouse wheel notch: a 120 ms curve of the value (automatic phase); all containers move together every frame.
    wheel(&mut t, HEAD, 60.0, WheelPhase::Discrete, time);
    let mut seen = vec![];
    for i in 0..10 {
        c.frame(DT);
        assert_aligned(&t, &c, &format!("wheel tick {i}"));
        seen.push(c.debug_value(V));
    }
    assert!(seen[0] > 200.0 && seen[0] < 260.0, "the tick animates: {seen:?}");
    assert_eq!(*seen.last().unwrap(), 260.0);
    // Two notches in a row: the second continues from the target of the first.
    wheel(&mut t, HEAD, 20.0, WheelPhase::Discrete, time);
    c.frame(DT);
    wheel(&mut t, HEAD, 20.0, WheelPhase::Discrete, time);
    for _ in 0..12 {
        c.frame(DT);
    }
    assert_eq!(c.debug_value(V), 300.0);
}

#[test]
fn no_end_writes_and_quiet_containers() {
    let (mut t, mut c) = synced();
    events(&mut t);
    // The write that scrollTo (smooth) becomes on a bound container: NoEnd, no ValueEnd; a normal animateTo sends one.
    commit(&mut t, |tx| {
        let m = Motion { kind: MotionKind::Curve, duration: 50.0, p0: 0.0, p1: 0.0, p2: 1.0, p3: 1.0 };
        tx.value_animate(V, ValueAnimRec { flags: AnimFlag::NoEnd, target: 120.0, motion: m, ..Default::default() }).unwrap();
    });
    let mut all = vec![];
    for i in 0..6 {
        c.frame(DT);
        assert_aligned(&t, &c, &format!("smooth scrollTo {i}"));
        all.extend(events(&mut t));
    }
    assert_eq!(c.debug_value(V), 120.0);
    assert!(!all.iter().any(|e| e.kind == CompositorEventKind::ValueEnd), "NoEnd: no ValueEnd");
    // The two Quiet rows send no Scroll; the header still does.
    let scrolls: Vec<u32> = all.iter().filter(|e| e.kind == CompositorEventKind::Scroll).map(|e| e.id).collect();
    assert!(scrolls.contains(&HEAD) && !scrolls.contains(&ROW1) && !scrolls.contains(&ROW2), "{scrolls:?}");
    commit(&mut t, |tx| tx.value_animate(V, ValueAnimRec { target: 10.0, ..Default::default() }).unwrap());
    c.frame(DT);
    assert_eq!(events(&mut t).iter().filter(|e| e.kind == CompositorEventKind::ValueEnd).count(), 1);
}

#[test]
fn rows_created_and_bound_in_one_transaction_are_aligned_on_their_first_frame() {
    let (mut t, mut c) = synced();
    commit(&mut t, |tx| tx.value_set(V, 0, 150.0).unwrap());
    c.frame(DT);
    // A row new in a virtual list: Create, Scrollable and ValueBind in one transaction, aligned on the first frame (no flash of 0).
    commit(&mut t, |tx| {
        scroller(tx, 5, 90., 300., ScrollFlag::Quiet);
        tx.value_bind(5, Prop::ScrollX, V).unwrap();
    });
    c.frame(DT);
    assert_eq!(sx(&t, 5), 150.0);
    // A recycled row (same node, same binding) keeps following the value; a removed row unbinds and releases its value reference.
    let before = c.values.binds.len();
    commit(&mut t, |tx| tx.remove(5, RemoveRec::default()).unwrap());
    c.frame(DT);
    assert_eq!(c.values.binds.len(), before - 1);
    commit(&mut t, |tx| tx.value_set(V, 0, 30.0).unwrap());
    c.frame(DT);
    assert_aligned(&t, &c, "after removing a row");
    // A group not yet a scroll container (Scrollable arrives later) is not written; it aligns on the frame it becomes one.
    commit(&mut t, |tx| {
        node(tx, 6, ROOT, [0., 120., 100., 20.]);
        tx.value_bind(6, Prop::ScrollX, V).unwrap();
    });
    c.frame(DT);
    commit(&mut t, |tx| tx.scrollable(6, ScrollRec { contentW: 300., contentH: 20., ..Default::default() }).unwrap());
    c.frame(DT);
    assert_eq!(sx(&t, 6), 30.0);
}

#[test]
fn scroll_animate_on_a_bound_axis_is_overridden_by_the_value() {
    let (mut t, mut c) = synced();
    commit(&mut t, |tx| tx.value_set(V, 0, 40.0).unwrap());
    c.frame(DT);
    // A binding owns the channel: Animate(ScrollX) sent to the node has no effect (scrollTo was already rewritten into a value write on the UI worker).
    commit(&mut t, |tx| tx.animate(ROW1, AnimateRec { prop: Prop::ScrollX, target: 150.0, ..Default::default() }).unwrap());
    c.frame(DT);
    assert_aligned(&t, &c, "after a direct Animate");
    // After unbinding the node scrolls on its own.
    commit(&mut t, |tx| {
        tx.value_bind(ROW1, Prop::ScrollX, 0).unwrap();
        tx.animate(ROW1, AnimateRec { prop: Prop::ScrollX, target: 150.0, ..Default::default() }).unwrap();
    });
    c.frame(DT);
    assert_eq!(sx(&t, ROW1), 150.0);
    assert_eq!(sx(&t, HEAD), 40.0);
}

#[test]
fn wheel_at_hits_the_topmost_scroller_under_the_pointer() {
    let (mut t, mut c) = synced();
    // A non-scrolling overlay covers row 2 (the compositor's optimistic hit ignores pointer-events; the UI worker verifies); a nested scroll container inside the header.
    commit(&mut t, |tx| {
        node(tx, 7, HEAD, [0., 0., 50., 20.]);
        tx.scrollable(7, ScrollRec { contentW: 50., contentH: 80., ..Default::default() }).unwrap();
    });
    c.frame(DT);
    assert_eq!(c.wheel_at(10.0, 10.0, 0.0, 5.0), 7, "the nested scroller inside the header");
    assert_eq!(c.wheel_at(80.0, 10.0, 30.0, 0.0), HEAD);
    assert_eq!(c.wheel_at(80.0, 35.0, 0.0, 0.0), ROW1);
    assert_eq!(c.wheel_at(150.0, 35.0, 0.0, 0.0), 0, "outside every scroller");
    assert_eq!(c.wheel_at(50.0, 190.0, 0.0, 0.0), 0);
    // The optimistically hit notch starts scrolling at once: the header is the writer, rows follow in the same frame.
    for i in 0..10 {
        c.frame(DT);
        assert_aligned(&t, &c, &format!("optimistic tick {i}"));
    }
    assert_eq!(c.debug_value(V), 30.0);
    let _ = &mut t;
}

/// T0 node ids keep only the low 32 bits of a UI handle (slot + generation << 24); a scroller whose
/// generation reached 256 must be reported with its full handle, or the UI cannot find it and scrolls twice.
#[test]
fn wheel_at_reports_the_full_handle_of_a_recycled_scroller() {
    let (mut t, mut c) = synced();
    let n = c.lookup(HEAD);
    c.node_high.insert(n, 1); // slot 2, generation 256: handle 2^32 + 2
    assert_eq!(c.native_wheel(80.0, 10.0, 30.0, 0.0, WheelPhase::Discrete), Forward((1 << 32) | u64::from(HEAD)));
    let _ = &mut t;
}

/// Momentum suppressed until its end is consumed on T0; the platform bridge must not hand it to the UI.
#[test]
fn suppressed_momentum_never_reaches_the_ui() {
    let (mut t, mut c) = synced();
    c.native_wheel(20., 10., 10., 0., WheelPhase::Begin);
    commit(&mut t, |tx| node(tx, 7, ROOT, [0., 0., 100., 20.]));
    c.frame(DT);
    assert!(matches!(c.wheel, input::WheelStream::SuppressedUntilEnd));
    assert_eq!(c.native_wheel(20., 10., 30., 0., 4), Consumed, "momentum while suppressed");
    assert_eq!(c.native_wheel(20., 10., 10., 0., 5), Consumed, "momentum end while suppressed");
    // A stream that missed every scroller still goes to the UI, end included.
    commit(&mut t, |tx| tx.remove(7, RemoveRec::default()).unwrap());
    c.frame(DT);
    assert_eq!(c.native_wheel(150., 150., 5., 0., WheelPhase::Begin), Forward(0));
    assert_eq!(c.native_wheel(150., 150., 5., 0., WheelPhase::End), Forward(0));
}

/// Ask before scroll: with a wheel listener on the pointer's path (here the root, flag 2048), T0 does not
/// pre-scroll; the UI dispatches onWheel first and scrolls forward only if it was not prevented (no reverse compensation).
#[test]
fn a_wheel_listener_on_the_path_asks_before_t0_scrolls() {
    let (mut t, mut c) = synced();
    commit(&mut t, |tx| tx.set_box(ROOT, BoxRec { x: 0., y: 0., w: 200., h: 200., opacity: 1., flags: 2048, ..Default::default() }).unwrap());
    c.frame(DT);
    assert_eq!(c.native_wheel(80.0, 10.0, 30.0, 0.0, WheelPhase::Discrete), Forward(0));
    assert_eq!(c.native_wheel(80.0, 10.0, 30.0, 0.0, WheelPhase::Begin), Forward(0));
    assert_eq!(c.native_wheel(80.0, 10.0, 30.0, 0.0, WheelPhase::Update), Forward(0));
    for _ in 0..5 { c.frame(DT); }
    assert_eq!(c.debug_value(V), 0., "nothing scrolled before the UI answered");
    // Without the listener T0 scrolls at once again.
    commit(&mut t, |tx| tx.set_box(ROOT, BoxRec { x: 0., y: 0., w: 200., h: 200., opacity: 1., ..Default::default() }).unwrap());
    c.frame(DT);
    assert_eq!(c.native_wheel(80.0, 10.0, 30.0, 0.0, WheelPhase::Discrete), Forward(u64::from(HEAD)));
}

/// The end of a stream that the UI was asked about goes to the UI too, though it moves nothing: the scroller which the answers
/// moved is let go, wherever the pointer is by then, and the app can write its value again.
#[test]
fn a_stream_the_ui_scrolls_lets_go_at_its_end() {
    for last in [WheelPhase::End, 6] {
        let (mut t, mut c) = synced();
        commit(&mut t, |tx| tx.set_box(ROOT, BoxRec { x: 0., y: 0., w: 200., h: 200., opacity: 1., flags: 2048, ..Default::default() }).unwrap());
        c.frame(DT);
        for phase in [WheelPhase::Begin, WheelPhase::Update] {
            assert_eq!(c.native_wheel(80., 10., 30., 0., phase), Forward(0));
            wheel(&mut t, HEAD, 30., phase, 0.);
            c.frame(DT);
        }
        assert_eq!(c.debug_value(V), 60.);
        assert_eq!(c.native_wheel(80., 10., 0., 0., last), Forward(0), "{last}");
        wheel(&mut t, 0, 0., 6, 32.);
        c.frame(DT);
        commit(&mut t, |tx| tx.value_set(V, 0, 10.).unwrap());
        for _ in 0..3 { c.frame(DT); }
        assert_eq!(c.debug_value(V), 10., "{last}");
        assert_eq!(c.native_wheel(80., 10., 0., 0., last), Consumed, "nothing to end");
    }
}

/// A page with a table in it that only scrolls sideways.
#[test]
fn a_wheel_goes_to_the_nearest_scroller_that_moves_its_way() {
    let (mut t, mut c) = scene();
    let page = 2;
    let table = 3;
    commit(&mut t, |tx| {
        node(tx, ROOT, 0, [0., 0., 200., 200.]);
        tx.set_root(ROOT).unwrap();
        node(tx, page, ROOT, [0., 0., 200., 200.]);
        tx.scrollable(page, ScrollRec { contentW: 200., contentH: 1000., ..Default::default() }).unwrap();
        node(tx, table, page, [0., 0., 200., 100.]);
        tx.scrollable(table, ScrollRec { contentW: 500., contentH: 100., ..Default::default() }).unwrap();
    });
    c.frame(DT);
    let at = |t: &Transport, id| t.presented(id).map_or([0.; 2], |p| [p.scrollX, p.scrollY]);
    assert_eq!(c.wheel_at(50., 50., 0., 40.), page, "the table leaves a vertical tick to the page");
    assert_eq!(c.wheel_at(50., 50., 40., 0.), table);
    for _ in 0..60 { c.frame(DT); }
    assert_eq!((at(&t, page), at(&t, table)), ([0., 40.], [40., 0.]));
    // Fingers land, then move: the first movement decides, and the stream stays there.
    c.native_wheel(50., 10., 0., 0., WheelPhase::Begin);
    c.native_wheel(50., 10., 1., 20., WheelPhase::Update);
    c.native_wheel(50., 10., 9., 5., WheelPhase::Update);
    c.native_wheel(50., 10., 0., 0., WheelPhase::End);
    c.frame(DT);
    assert_eq!((at(&t, page)[1], at(&t, table)[0]), (65., 40.));
    // The same when the UI passes the sample on, with the scroller under the pointer.
    let send = |t: &mut Transport, dx, dy, phase, time| assert!(t.input(Input { kind: InputKind::Wheel, id: table, phase, time, dx, dy, ..Input::default() }));
    send(&mut t, 0., 10., WheelPhase::Begin, 0.);
    send(&mut t, 9., 5., WheelPhase::Update, 16.);
    c.frame(DT);
    assert_eq!((at(&t, page)[1], at(&t, table)[0]), (80., 40.));
}

#[test]
fn modal_overlay_blocks_the_underlying_wheel_target() {
    let (mut t, mut c) = synced();
    commit(&mut t, |tx| node(tx, 7, ROOT, [0., 0., 100., 20.]));
    c.frame(DT);
    assert_eq!(c.wheel_at(20., 10., 20., 0.), 0);
    c.frame(DT);
    assert_eq!(c.debug_value(V), 0.);
}

#[test]
fn momentum_stays_suppressed_even_if_the_modal_disappears_between_wheel_events() {
    let (mut t, mut c) = synced();
    assert_eq!(c.native_wheel(20., 10., 10., 0., WheelPhase::Begin), Consumed);
    c.native_wheel(20., 10., 0., 0., WheelPhase::End);
    c.native_wheel(20., 10., 5., 0., 4);
    c.frame(DT);
    assert_eq!(c.debug_value(V), 15.);
    commit(&mut t, |tx| node(tx, 7, ROOT, [0., 0., 100., 20.]));
    c.frame(DT);
    assert!(matches!(c.wheel, input::WheelStream::SuppressedUntilEnd));
    assert_eq!(c.values.writer(V), Some(Writer::User { source: c.lookup(HEAD), held: false }));
    commit(&mut t, |tx| tx.remove(7, RemoveRec::default()).unwrap());
    c.frame(DT);
    assert_eq!(c.native_wheel(20., 10., 30., 0., 4), Consumed);
    assert_eq!(c.native_wheel(20., 10., 10., 0., 5), Consumed);
    assert!(matches!(c.wheel, input::WheelStream::Idle));
    assert_eq!(c.debug_value(V), 15.);
    c.native_wheel(20., 10., 5., 0., WheelPhase::Begin);
    c.native_wheel(20., 10., 30., 0., 6);
    c.frame(DT);
    assert_eq!(c.debug_value(V), 20., "cancel discards its terminal delta");
}

#[test]
fn wheel_stream_cannot_cross_a_binding_change() {
    let (mut t, mut c) = synced();
    c.native_wheel(10., 10., 12., 0., WheelPhase::Begin);
    c.frame(DT);
    commit(&mut t, |tx| tx.value_bind(HEAD, Prop::ScrollX, 0).unwrap());
    c.frame(DT);
    assert_eq!(c.native_wheel(10., 10., 60., 0., 4), Consumed);
    c.frame(DT);
    assert_eq!(sx(&t, HEAD), 12.);
    assert_eq!(c.values.writer(V), Some(Writer::User { source: c.lookup(HEAD), held: false }));
}

#[test]
fn bound_and_plain_touch_axes_share_physics_but_readers_do_not_stretch() {
    let (mut t, mut c) = synced();
    commit(&mut t, |tx| scroller(tx, 5, 90., 400., 0));
    c.frame(DT);
    let pair = [c.lookup(HEAD), c.lookup(5)];
    for n in pair {
        c.touch_wheel(n, -100., 0., WheelPhase::Begin, 0., None);
    }
    c.frame(DT);
    assert_eq!(c.debug_value(V), 0.);
    assert_eq!(sx(&t, ROW1), 0.);
    assert_eq!(sx(&t, HEAD), (-55. * 120. / 175.) as f32);
    assert_eq!(sx(&t, HEAD), sx(&t, 5));
    for n in pair {
        c.touch_wheel(n, 130., 0., WheelPhase::Update, 16., None);
        c.touch_wheel(n, 0., 0., WheelPhase::End, 16., Some([300., 0.]));
    }
    c.frame(DT);
    let decay = -DEFAULT_FRICTION.ln();
    let expected = 30. + 300. * (1. - (-decay * DT / 1000.).exp()) / decay;
    assert!((expected - c.debug_value(V)).abs() < 1e-9);
    for _ in 0..8 {
        assert_eq!(sx(&t, HEAD), sx(&t, 5));
        c.frame(DT);
    }
    for n in pair {
        assert!(c.stop_scroll(n, 1));
    }
    let frozen = sx(&t, HEAD);
    c.frame(DT);
    assert_eq!((sx(&t, HEAD), sx(&t, 5)), (frozen, frozen));
}

#[test]
fn portal_hit_modes_apply_to_children_and_survive_box_updates() {
    let (mut t, mut c) = synced();
    let layer = |flags| BoxRec { w: 100., h: 20., opacity: 1., flags, ..Default::default() };
    commit(&mut t, |tx| {
        node(tx, 7, ROOT, [0., 0., 100., 20.]);
        node(tx, 8, 7, [0., 0., 10., 20.]);
        tx.set_box(7, layer(BoxFlag::HitThrough)).unwrap();
    });
    c.frame(DT);
    assert_eq!(c.gesture_hit(c.root, 5., 10., 0), c.lookup(8));
    assert_eq!(c.gesture_hit(c.root, 20., 10., 0), c.lookup(HEAD));
    commit(&mut t, |tx| tx.set_box(7, layer(BoxFlag::Inert)).unwrap());
    c.frame(DT);
    assert_eq!(c.gesture_hit(c.root, 5., 10., 0), c.lookup(HEAD));
    commit(&mut t, |tx| tx.set_box(7, layer(0)).unwrap());
    c.frame(DT);
    assert_eq!(c.gesture_hit(c.root, 20., 10., 0), c.lookup(7));
}

#[test]
fn nested_scroll_contains_drag_and_release_even_with_no_content_range() {
    for (mode, height) in [(0, 100.), (1, 100.), (2, 100.), (1, 150.), (2, 150.)] {
        let (mut t, mut c) = scene();
        commit(&mut t, |tx| {
            node(tx, ROOT, 0, [0., 0., 200., 200.]);
            tx.set_root(ROOT).unwrap();
            node(tx, HEAD, ROOT, [0., 0., 100., 100.]);
            for (id, content, flags) in [(ROOT, 500., 0), (HEAD, height, mode << ScrollFlag::OverscrollY)] {
                tx.scrollable(id, ScrollRec { contentW: 100., contentH: content, flags, ..Default::default() }).unwrap();
            }
        });
        c.frame(DT);
        for (phase, y, time) in [(PointerPhase::Down, 95., 0.), (PointerPhase::Move, 40., 16.),
                                  (PointerPhase::Move, 10., 32.), (PointerPhase::Up, 10., 33.)] {
            c.pointer_input(&Input { kind: InputKind::Pointer, id: 16, phase: PointerFlag::Touch | phase,
                dx: 50., dy: y, time, ..Default::default() });
        }
        c.frame(DT);
        if mode == 0 {
            assert!(t.presented(ROOT).unwrap().scrollY > 0.);
            continue;
        }
        let inner = t.presented(HEAD).unwrap().scrollY;
        if mode == 1 && height > 100. { assert!(inner > 50.); } else { assert_eq!(inner, height - 100.); }
        for _ in 0..60 {
            assert_eq!(t.presented(ROOT).unwrap().scrollY, 0.);
            c.frame(DT);
        }
        assert_eq!(t.presented(HEAD).unwrap().scrollY, height - 100.);
    }
}

/// A list at its end hands the wheel to the page around it; a stream that has begun stays where it began.
#[test]
fn a_wheel_goes_on_to_the_outer_scroller_from_the_end_of_the_inner_one() {
    let (mut t, mut c) = scene();
    let (page, list) = (2, 3);
    commit(&mut t, |tx| {
        node(tx, ROOT, 0, [0., 0., 200., 200.]);
        tx.set_root(ROOT).unwrap();
        node(tx, page, ROOT, [0., 0., 200., 200.]);
        tx.scrollable(page, ScrollRec { contentW: 200., contentH: 1000., ..Default::default() }).unwrap();
        node(tx, list, page, [0., 0., 200., 100.]);
        tx.scrollable(list, ScrollRec { contentW: 200., contentH: 150., ..Default::default() }).unwrap();
    });
    c.frame(DT);
    let at = |t: &Transport| [page, list].map(|id| t.presented(id).map_or(0., |p| p.scrollY));
    assert_eq!(c.wheel_at(50., 10., 0., -40.), list, "both at the start: the list keeps it");
    assert_eq!(c.wheel_at(50., 10., 0., 80.), list);
    for _ in 0..60 { c.frame(DT); }
    assert_eq!(at(&t), [0., 50.]);
    assert_eq!(c.wheel_at(50., 10., 0., 30.), page, "the list is at its end");
    for _ in 0..60 { c.frame(DT); }
    assert_eq!(at(&t), [30., 50.]);
    assert_eq!(c.wheel_at(50., 10., 0., -10.), list, "back from the end");
    for _ in 0..60 { c.frame(DT); }
    // A trackpad stream that reaches the end of the list on the way stays with the list.
    c.native_wheel(50., 10., 0., 8., WheelPhase::Begin);
    c.native_wheel(50., 10., 0., 8., WheelPhase::Update);
    c.native_wheel(50., 10., 0., -12., WheelPhase::Update); // 6 of them undo the stretch past the end
    c.native_wheel(50., 10., 0., 0., WheelPhase::End);
    c.frame(DT);
    assert_eq!(at(&t), [30., 44.]);
}

/// The keyboard does not move a scroller that a finger holds: the writer stays held and the app hears nothing more.
#[test]
fn the_keyboard_waits_until_the_finger_lets_go() {
    use lapis_host::metrics::{KeyboardTransition, MetricsSnapshot};
    let (mut t, mut c) = scene();
    commit(&mut t, |tx| {
        tx.layout = Some(MetricsSnapshot { seq: 2, width: 200., height: 200., scale: 1.,
            keyboard: KeyboardTransition { transition_id: 1, target_bottom: 80., ..Default::default() }, ..Default::default() });
        tx.value_create(V, 0, 0.0).unwrap();
        node(tx, ROOT, 0, [0., 0., 200., 200.]);
        tx.set_root(ROOT).unwrap();
        tx.create(2).unwrap();
        tx.insert(2, ROOT, 0).unwrap();
        tx.set_box(2, BoxRec { w: 200., h: 200., flags: BoxFlag::KeyboardScroll, opacity: 1., ..Default::default() }).unwrap();
        tx.scrollable(2, ScrollRec { contentW: 200., contentH: 400., ..Default::default() }).unwrap();
        tx.value_bind(2, Prop::ScrollY, V).unwrap();
    });
    c.frame(DT);
    let n = c.lookup(2);
    c.touch_wheel(n, 0., 0., WheelPhase::Begin, 0., None);
    c.touch_wheel(n, 0., 400., WheelPhase::Update, 16., None);
    c.frame(DT);
    events(&mut t);
    for _ in 0..3 { c.frame(DT); }
    assert!(matches!(c.values.writer(V), Some(crate::values::Writer::User { held: true, .. })));
    assert_eq!(events(&mut t).iter().filter(|e| e.kind == CompositorEventKind::Scroll).count(), 0);
    c.touch_wheel(n, 0., 0., WheelPhase::End, 64., None);
    for _ in 0..60 { c.frame(DT); }
    assert_eq!(c.debug_value(V), 280.);
}

/// Rows above the viewport turn out taller while it scrolls: what is seen is as far from where it would have been as they grew, in every
/// frame, whoever moves the axis. An absolute position from the UI thread would take back what was scrolled since.
#[test]
fn content_that_moves_under_the_viewport_leaves_the_scroll_going() {
    let run = |by: f32, phases: &[u32]| -> Vec<f32> {
        let (mut t, mut c) = scene();
        commit(&mut t, |tx| {
            node(tx, ROOT, 0, [0., 0., 200., 200.]);
            tx.set_root(ROOT).unwrap();
            scroller(tx, HEAD, 0., 2000., 0);
            tx.animate(HEAD, AnimateRec { prop: Prop::ScrollX, target: 600., ..Default::default() }).unwrap();
        });
        c.frame(DT);
        let (mut time, mut seen) = (0., vec![]);
        for frame in 0..30 {
            time += DT;
            if let Some(&phase) = phases.get(frame) { wheel(&mut t, HEAD, if phase == WheelPhase::End { 0. } else { 20. }, phase, time); }
            if frame == 3 && by != 0. {
                commit(&mut t, |tx| tx.animate(HEAD, AnimateRec { prop: Prop::ScrollX, target: by, flags: AnimFlag::Shift, ..Default::default() }).unwrap());
            }
            c.frame(DT);
            seen.push(sx(&t, HEAD));
        }
        seen
    };
    let finger = [WheelPhase::Begin, WheelPhase::Update, WheelPhase::Update, WheelPhase::Update, WheelPhase::Update, WheelPhase::Update, WheelPhase::End];
    for phases in [&[][..], &[WheelPhase::Discrete], &finger] {
        let (still, moved) = (run(0., phases), run(130., phases));
        for (frame, (a, b)) in still.iter().zip(&moved).enumerate() {
            let want = if frame < 3 { 0. } else { 130. };
            assert!((b - a - want).abs() < 0.01, "{phases:?} frame {frame}: {a} and {b}");
        }
    }
    assert!(run(0., &finger)[29] > run(0., &finger)[7], "it goes on after the finger");
}

#[test]
fn large_overscroll_bounces_back_visually_without_stalling() {
    let (mut t, mut c) = synced();
    commit(&mut t, |tx| scroller(tx, 5, 90., 400., 0));
    c.frame(DT);
    let pair = [c.lookup(HEAD), c.lookup(5)];
    for n in pair {
        c.touch_wheel(n, -5000., 0., WheelPhase::Begin, 0., None);
    }
    c.frame(DT);
    let initial = sx(&t, HEAD) as f64;
    assert_eq!(sx(&t, HEAD), sx(&t, 5));
    assert!(initial < -100., "strongly stretched: {initial}");
    for n in pair {
        c.touch_wheel(n, 0., 0., WheelPhase::End, 16., None);
    }
    c.frame(DT);
    let after1 = sx(&t, HEAD) as f64;
    let expected1 = initial * (-18. * DT / 1000.).exp();
    assert!((after1 - expected1).abs() < 1e-3, "frame 1 visual decay: {after1} vs {expected1}");
    assert_eq!(sx(&t, HEAD), sx(&t, 5));
    // Re-grab mid-bounce: visual position stays continuous (no jump to 0 or -5000).
    c.frame(DT);
    let mid = sx(&t, 5) as f64;
    assert!(mid < -10. && mid > after1, "mid-bounce: {mid}");
    c.touch_wheel(pair[1], -1., 0., WheelPhase::Begin, 48., None);
    c.frame(DT);
    let grabbed = sx(&t, 5) as f64;
    assert!(grabbed < mid && (mid - grabbed) < 2., "re-grab continuity: {mid} -> {grabbed}");
    c.touch_wheel(pair[1], 0., 0., WheelPhase::End, 64., None);
    // HEAD keeps bouncing uninterrupted and recovers >95% within ~200ms (12 frames total).
    for _ in 0..10 { c.frame(DT); }
    assert!(sx(&t, HEAD).abs() < (initial.abs() * 0.05) as f32, "200ms recovery: {}", sx(&t, HEAD));
    for _ in 0..40 { c.frame(DT); }
    assert_eq!(sx(&t, HEAD), 0.);
    assert_eq!(sx(&t, 5), 0.);
    assert_eq!(c.debug_value(V), 0.);
}

#[test]
fn appkit_momentum_at_edge_bounces_promptly_and_ignores_outward_tail() {
    let (t, mut c) = synced();
    // Move to scrollX = 50 inside [0, 300], then release.
    c.native_wheel(20., 10., 50., 0., WheelPhase::Begin);
    c.native_wheel(20., 10., 0., 0., WheelPhase::End);
    c.frame(DT);
    assert_eq!(sx(&t, HEAD), 50.);
    // Momentum inside [0, max] moves normally: 50 -> 20.
    assert_eq!(c.native_wheel(20., 10., -30., 0., 4), Consumed);
    c.frame(DT);
    assert_eq!(sx(&t, HEAD), 20.);
    assert_eq!(c.debug_value(V), 20.);
    // Momentum crosses 0 edge: bounded elastic bump, not held.
    assert_eq!(c.native_wheel(20., 10., -40., 0., 4), Consumed);
    c.frame(DT);
    let bump = sx(&t, HEAD);
    assert!(bump < 0. && bump > -30., "bounded edge bump: {bump}");
    assert_eq!(c.debug_value(V), 0.);
    // Continued outward AppKit momentum tail must NOT stall bounce-back or push further out.
    let mut prev = bump;
    for i in 0..35 {
        assert_eq!(c.native_wheel(20., 10., -40., 0., 4), Consumed);
        c.frame(DT);
        let cur = sx(&t, HEAD);
        assert!(cur >= prev && cur <= 0., "frame {i} should bounce monotonically toward 0: {prev} -> {cur}");
        prev = cur;
    }
    assert_eq!(sx(&t, HEAD), 0., "settled at 0 before MOMENTUM_END");
    // Extra outward momentum after settling causes no re-bounce or jitter.
    assert_eq!(c.native_wheel(20., 10., -20., 0., 4), Consumed);
    c.frame(DT);
    assert_eq!(sx(&t, HEAD), 0.);
    // Reverse (inward) momentum still scrolls away from the edge.
    assert_eq!(c.native_wheel(20., 10., 15., 0., 4), Consumed);
    c.frame(DT);
    assert_eq!(sx(&t, HEAD), 15.);
    assert_eq!(c.native_wheel(20., 10., 0., 0., 5), Consumed);
}

#[test]
fn outward_momentum_after_drag_overscroll_does_not_hold_or_extend_stretch() {
    let (t, mut c) = synced();
    c.native_wheel(20., 10., -200., 0., WheelPhase::Begin);
    c.native_wheel(20., 10., 0., 0., WheelPhase::End);
    c.frame(DT);
    let mut prev = sx(&t, HEAD);
    assert!(prev < -40., "dragged past edge: {prev}");
    for i in 0..35 {
        assert_eq!(c.native_wheel(20., 10., -50., 0., 4), Consumed);
        c.frame(DT);
        let cur = sx(&t, HEAD);
        assert!(cur >= prev && cur <= 0., "frame {i} bounces back despite outward momentum: {prev} -> {cur}");
        prev = cur;
    }
    assert_eq!(sx(&t, HEAD), 0.);
    assert_eq!(c.native_wheel(20., 10., 0., 0., 5), Consumed);
}
