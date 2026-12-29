//! What a frame costs the compositor thread, publication included: `cargo test --release -p lapis --lib presented_cost --
//! --ignored --nocapture`. Not an assertion: the numbers compare two versions on one machine. The CPU draws a target of 8 × 8
//! pixels: with the window's own size it takes 38 ms, and the rest is lost in that.
use super::*;
use crate::transport::{Config, Transaction, Transport};
use std::time::Instant;

const DT: f64 = 1000.0 / 120.0;
const ROOT: u32 = 1;
const FIRST: u32 = 2;

/// `count` boxes in the scroller ROOT, each `size` large, `columns` to a row.
fn boxes(count: u32, columns: u32, size: [f32; 2]) -> (Transport, Comp) {
    let mut t = Transport::new(Config { width: 400, height: 800, max_slots: 8192, ..Config::default() }).unwrap();
    let mut c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(8, 8)));
    let mut tx = Transaction::new();
    let mut node = |id: u32, rect: [f32; 4]| {
        tx.create(id).unwrap();
        if id != ROOT { tx.insert(id, ROOT, 0).unwrap(); }
        tx.set_box(id, BoxRec { x: rect[0], y: rect[1], w: rect[2], h: rect[3], opacity: 1., ..Default::default() }).unwrap();
        tx.set_paint(id, PaintRec { background: 0x336699ff, ..Default::default() }).unwrap();
    };
    node(ROOT, [0., 0., 400., 800.]);
    for i in 0..count {
        let (x, y) = ((i % columns) as f32 * size[0], (i / columns) as f32 * size[1]);
        node(FIRST + i, [x, y, size[0] - 1., size[1] - 1.]);
    }
    tx.set_root(ROOT).unwrap();
    let height = count.div_ceil(columns) as f32 * size[1];
    tx.scrollable(ROOT, ScrollRec { contentW: 400., contentH: height, ..Default::default() }).unwrap();
    t.commit(&mut tx).unwrap();
    c.frame(DT);
    (t, c)
}

fn report(name: &str, t: &mut Transport, c: &mut Comp, mut before: impl FnMut(&mut Transport, usize)) {
    let mut samples = vec![];
    for i in 0..720 {
        before(t, i);
        let start = Instant::now();
        c.frame(DT);
        if i >= 120 { samples.push(start.elapsed().as_nanos() as f64 / 1000.); }
        while t.poll().is_some() {}
    }
    samples.sort_by(f64::total_cmp);
    let mean = samples.iter().sum::<f64>() / samples.len() as f64;
    eprintln!("presented_cost {name}: mean {mean:.1} p50 {:.1} p95 {:.1} us", samples[300], samples[570]);
}

#[test]
#[ignore = "benchmark: run by hand"]
fn presented_cost() {
    let (mut t, mut c) = boxes(2000, 1, [400., 40.]);
    let mut furthest = 0f32;
    // A flick every half second, down and then up: inertia in between.
    report("list of 2000 rows, inertia", &mut t, &mut c, |t, i| {
        furthest = furthest.max(t.presented(ROOT).unwrap().scrollY);
        let (at, phase) = (i % 60, [WheelPhase::Begin, WheelPhase::Update, WheelPhase::Update, WheelPhase::End]);
        if let Some(&phase) = phase.get(at) {
            let dy = if phase == WheelPhase::End { 0. } else if i / 60 % 4 < 2 { 60. } else { -60. };
            assert!(t.input(Input { kind: InputKind::Wheel, id: ROOT, phase, time: i as f64 * DT, dy, ..Input::default() }));
        }
    });
    assert!(furthest > 0., "it scrolled");
    let (mut t, mut c) = boxes(1000, 20, [20., 16.]);
    let mut tx = Transaction::new();
    for id in FIRST..FIRST + 1000 {
        tx.animate(id, AnimateRec { prop: Prop::X, target: 100., motion: crate::ui::motion_params::curve(20_000., 0.25, 0.1, 0.25, 1.), ..Default::default() }).unwrap();
    }
    t.commit(&mut tx).unwrap();
    let from = t.presented(FIRST).unwrap().x;
    report("1000 boxes moving", &mut t, &mut c, |_, _| {});
    assert!(t.presented(FIRST).unwrap().x > from, "they moved");
}
