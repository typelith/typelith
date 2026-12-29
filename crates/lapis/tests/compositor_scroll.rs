//! Scroll scenarios on the reference renderer.
use lith_core_test_program as _;
use lith_runtime as _;
use lapis::{
    bindings::compositor::Session,
    transport::{Config, Error, Transaction},
    wire::*,
};

// Sessions share the process-wide platform bridge.
static SESSION: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

fn square(tx: &mut Transaction, id: u32, x: f32, y: f32, w: f32) {
    tx.set_box(id, BoxRec { x, y, w, h: w, opacity: 1., ..Default::default() }).unwrap();
}

fn start(mode: u32, size: u32, content: f32) -> Session {
    let mut s = Session::start_with(Config {
        width: size,
        height: size,
        mode,
        clear_color: if mode == Mode::Step { 0xffffffff } else { 0 },
        max_slots: 128,
        ..Config::default()
    }, lapis::Display::reference()).unwrap();
    let mut tx = Transaction::new();
    tx.create(1).unwrap();
    tx.set_root(1).unwrap();
    square(&mut tx, 1, 0., 0., size as f32);
    tx.create(2).unwrap();
    tx.insert(2, 1, 0).unwrap();
    square(&mut tx, 2, 0., 0., size as f32);
    tx.scrollable(2, ScrollRec {
        contentW: size as f32, contentH: content, ..Default::default()
    }).unwrap();
    if mode == Mode::Step {
        s.want_checksum(true).unwrap();
        for i in 0..20 {
            let id = 100 + i;
            tx.create(id).unwrap();
            tx.insert(id, 2, 0).unwrap();
            tx.set_box(id, BoxRec {
                y: (i * 50) as f32, w: 200., h: 48., opacity: 1., ..Default::default()
            }).unwrap();
            let background = if i % 2 == 0 { 0xe0e7ffff } else { 0xc7d2feff };
            tx.set_paint(id, PaintRec { background, ..Default::default() }).unwrap();
        }
    }
    s.commit(&mut tx).unwrap();
    if mode == Mode::Step {
        s.step(16.).unwrap();
    }
    s
}

fn wheel(s: &mut Session, dy: f64, phase: u32, time: f64) {
    assert!(s.transport().unwrap().input(Input {
        kind: InputKind::Wheel, id: 2, phase, time, dy, ..Default::default()
    }));
}

fn presented(s: &Session, id: u32) -> Presented {
    s.read_transport().unwrap().presented(id).unwrap()
}

fn advance(s: &Session, count: usize) -> f32 {
    for _ in 0..count {
        s.step(16.).unwrap();
    }
    presented(s, 2).scrollY
}

#[test]
fn scroll_inertia_clamp_and_reference_frame() {
    let _guard = SESSION.lock();
    let mut s = start(Mode::Step, 200, 1000.);
    wheel(&mut s, 100., WheelPhase::Discrete, 0.);
    let mid = advance(&s, 1);
    assert!(mid > 0. && mid < 100.);
    assert!((advance(&s, 10) - 100.).abs() < 1e-6);
    assert!((presented(&s, 101).y + 50.).abs() < 1e-6);

    wheel(&mut s, 20., WheelPhase::Begin, 1000.);
    for k in 1..=5 {
        wheel(&mut s, 20., WheelPhase::Update, 1000. + k as f64 * 16.);
    }
    wheel(&mut s, 0., WheelPhase::End, 1080.);
    let a = advance(&s, 1);
    let b = advance(&s, 1);
    let c = advance(&s, 1);
    assert!(a > 230. && a < 250. && b > a && c > b && c - b < b - a, "{a} {b} {c}");
    let mut scrolls = 0;
    while let Some(e) = s.transport().unwrap().poll() {
        if e.kind == CompositorEventKind::Scroll && e.id == 2 {
            scrolls += 1;
        }
    }
    assert!(scrolls >= 3);
    wheel(&mut s, -5000., WheelPhase::Begin, 2000.);
    wheel(&mut s, 0., WheelPhase::End, 2016.);
    assert!(advance(&s, 5).abs() < 1e-9);
    wheel(&mut s, 330., WheelPhase::Discrete, 0.);
    advance(&s, 10);
    assert_eq!(s.checksum().unwrap(), 649957573);
}

#[test]
fn reversing_discrete_wheel_stays_in_range() {
    let _guard = SESSION.lock();
    let mut s = start(Mode::Step, 200, 1000.);
    let mut target = 0_f64;
    let mut dy = 48.;
    for f in 0..120 {
        if f >= 20 && (f - 20) % 7 == 0 {
            dy = -dy;
        }
        wheel(&mut s, dy, WheelPhase::Discrete, 0.);
        target = (target + dy).clamp(0., 800.);
        let y = advance(&s, 1) as f64;
        assert!((-1e-6..=800.000001).contains(&y), "frame {f}: {y}");
    }
    let y = advance(&s, 30) as f64;
    assert!((y - target).abs() < 1e-6, "{y} vs {target}");
    assert!((presented(&s, 101).y as f64 - (50. - y)).abs() < 1e-6);
}

fn drain(s: &mut Session, seen: &mut u64, last: u64) -> usize {
    let mut frames = 0;
    while let Some(e) = s.transport().unwrap().poll() {
        if e.kind == CompositorEventKind::Frame {
            let seq = u64::from(e.seq);
            assert!((*seen..=last).contains(&seq), "frame {seq} outside {seen}..={last}");
            *seen = seq;
            frames += 1;
        }
    }
    frames
}

// A completed frame does not exclude the next publication. Keep the pages
// alive across the join so None can only mean absence for a valid slot.
fn final_rows(s: &mut Session) -> impl Fn(u32) -> Option<Presented> + 'static {
    s.wait_frame().unwrap();
    let read = s.read_transport().unwrap().presented_reader();
    s.stop();
    read
}

#[test]
fn final_rows_outlive_the_free_running_writer() {
    let _guard = SESSION.lock();
    let mut s = start(Mode::Free, 128, 100000.);
    s.wait_frame().unwrap();
    let read = final_rows(&mut s);
    assert!(!s.running(), "another publication can still invalidate final reads");
    assert_eq!(read(2).unwrap().w, 128.);
    assert!(read(2 | (1 << 24)).is_none());
}

#[test]
fn free_running_transactions_never_tear_presented_rows() {
    let _guard = SESSION.lock();
    let mut s = start(Mode::Free, 128, 100000.);
    const SLOTS: usize = 64;
    let mut ids = std::array::from_fn::<_, SLOTS, _>(|i| i as u32 + 10);
    let mut widths = [None; SLOTS];
    let mut seed = 7_u32;
    let mut rnd = |n: u32| {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed % n
    };
    let (mut last, mut seen, mut frames, mut reads) = (0, 0, 0, 0);
    for i in 0..20000 {
        let mut tx = Transaction::new();
        for _ in 0..1 + rnd(4) {
            let slot = rnd(SLOTS as u32) as usize;
            let id = ids[slot];
            if widths[slot].is_some() && rnd(5) == 0 {
                tx.remove(id, RemoveRec { scale: 1., ..Default::default() }).unwrap();
                widths[slot] = None;
                let generation = ((id >> 24) + 1) % 200;
                ids[slot] = (generation << 24) | (slot as u32 + 10);
            } else {
                if widths[slot].is_none() {
                    tx.create(id).unwrap();
                    tx.insert(id, 2, 0).unwrap();
                    tx.set_paint(id, PaintRec { background: 0x336699ff, ..Default::default() }).unwrap();
                }
                let w = (1 + rnd(60)) as f32;
                widths[slot] = Some(w);
                square(&mut tx, id, rnd(100) as f32, rnd(100) as f32, w);
            }
        }
        // Retry the same transaction when the bounded frame queue fills.
        last = loop {
            match s.transport().unwrap().commit(&mut tx) {
                Ok(seq) => break seq,
                Err(Error::RingFull) => { s.wait_frame().unwrap(); }
                Err(e) => panic!("commit {i}: {e:?}"),
            }
        };
        if rnd(3) == 0 {
            wheel(&mut s, 3., WheelPhase::Update, i as f64);
        }
        let slot = rnd(SLOTS as u32) as usize;
        if widths[slot].is_some() {
            if let Some(p) = s.read_transport().unwrap().presented(ids[slot]) {
                reads += 1;
                assert_eq!(p.w, p.h, "torn size at {i}");
                assert_eq!(p.scaleX, p.scaleY, "torn scale at {i}");
            }
        }
        frames += drain(&mut s, &mut seen, last);
    }
    assert!(frames > 0 && reads > 0, "frames {frames}, reads {reads}");
    for _ in 0..100000 {
        if seen == last {
            break;
        }
        s.wait_frame().unwrap();
        drain(&mut s, &mut seen, last);
    }
    assert_eq!(seen, last);
    let t = s.read_transport().unwrap();
    let coalesced = t.coalesced();
    let read = final_rows(&mut s);
    for (id, width) in ids.into_iter().zip(widths) {
        assert_eq!(read(id).map(|p| (p.w, p.h)), width.map(|w| (w, w)), "id {id}");
    }
    assert!(read(2).unwrap().scrollY > 0.);
    eprintln!("frames {frames} reads {reads} torn 0 coalesced {coalesced}");
}
