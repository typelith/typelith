use super::*;
use crate::wire::*;
fn config() -> Config {
    Config {
        width: 16,
        height: 16,
        max_slots: 8,
        ring_bytes: 1024,
        event_capacity: 8,
        input_capacity: 4,
        ..Config::default()
    }
}
#[test]
fn start_failure_stop_join_and_restart() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut failed = Session::prepare(config()).unwrap();
    assert!(failed.begin_inner(true).is_err());
    assert!(failed.transport.is_none());
    assert!(!failed.running());
    let mut abandoned = Session::prepare(config()).unwrap();
    abandoned.abandon();
    assert!(abandoned.begin().is_err());
    let mut s = Session::start(config()).unwrap();
    let independent = Session::start(config()).unwrap();
    assert_eq!(independent.step(16.).unwrap(), 1.);
    assert_eq!(s.transport().unwrap().frames_done(), 0);
    assert!(s.running());
    s.step(16.).unwrap();
    s.stop();
    s.stop();
    assert!(s.step(16.).is_err());
    assert_eq!(independent.step(16.).unwrap(), 2.);
    assert!(s.transport().is_err());
    let newer = Session::start(config()).unwrap();
    s.stop();
    assert!(newer.running());
    drop(newer);
    assert!(Session::start(config()).is_ok());
}
#[test]
fn real_compositor_consumes_commands_uploads_and_publishes_events() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut s = Session::start(config()).unwrap();
    let mut tx = Transaction::new();
    tx.create(1).unwrap();
    tx.set_root(1).unwrap();
    tx.set_box(
        1,
        BoxRec {
            x: 0.,
            y: 0.,
            w: 16.,
            h: 16.,
            opacity: 1.,
            ..Default::default()
        },
    )
    .unwrap();
    tx.set_paint(
        1,
        PaintRec {
            background: 0xff0000ff,
            ..Default::default()
        },
    )
    .unwrap();
    s.commit(&mut tx).unwrap();
    s.want_checksum(true).unwrap();
    assert_eq!(s.step(16.).unwrap(), 1.);
    assert_eq!(s.pixel(8, 8).unwrap(), u32::from_le_bytes([255, 0, 0, 255]));
    assert_ne!(s.checksum().unwrap(), 0);
    assert_eq!(s.transport().unwrap().presented(1).unwrap().w, 16.);
    let mut events = vec![];
    while let Some(e) = s.transport().unwrap().poll() {
        events.push(e);
    }
    assert!(events
        .iter()
        .any(|e| e.kind == CompositorEventKind::Frame && e.seq == 1));
    let upload = crate::image::Upload {
        lease: crate::image::Lease::reserve(&Default::default(), 1).unwrap(),
        id: 1,
        image: crate::image::Decoded {
            width: 1,
            height: 1,
            pixels: vec![0xff00ff00],
        }.into(),
    };
    tx.upload_image(upload).unwrap();
    tx.set_image(
        1,
        ImageRec {
            image: 1,
            dw: 16.,
            dh: 16.,
            cx1: 16.,
            cy1: 16.,
            ..Default::default()
        },
    )
    .unwrap();
    let mut icons = crate::icons::Icons::default();
    let data = icons.register("M0 0t").unwrap();
    let refs = Arc::strong_count(&data);
    tx.upload_icons(data.clone()).unwrap();
    s.commit(&mut tx).unwrap();
    s.step(16.).unwrap();
    assert!(s.transport.as_ref().unwrap().frames.lock().is_empty());
    assert_eq!(Arc::strong_count(&data), refs);
    assert_eq!(s.pixel(8, 8).unwrap(), 0xff00ff00);
}
#[test]
fn stop_discards_committed_upload_without_a_frame() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut s = Session::start(config()).unwrap();
    let mut icons = crate::icons::Icons::default();
    let data = icons.register("M0 0t").unwrap();
    let refs = Arc::strong_count(&data);
    let mut tx = Transaction::new();
    tx.upload_icons(data.clone()).unwrap();
    s.commit(&mut tx).unwrap();
    assert_eq!(Arc::strong_count(&data), refs + 1);
    s.stop();
    assert_eq!(Arc::strong_count(&data), refs);
}
#[test]
fn headless_clock_uses_notifications_without_event_source() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct Wake(Arc<AtomicUsize>);
    impl crate::source::Wake for Wake {
        fn post(&self) {
            self.0.fetch_add(1, Ordering::SeqCst);
        }
    }
    let count = Arc::new(AtomicUsize::new(0));
    let mut s = Session::prepare(Config {
        mode: Mode::Vsync,
        ..config()
    })
    .unwrap();
    s.transport
        .as_ref()
        .unwrap()
        .notifications
        .attach(Box::new(Wake(count.clone())));
    s.begin().unwrap();
    for _ in 0..3 {
        s.wait_frame().unwrap();
    }
    assert_eq!(count.load(Ordering::SeqCst), 1);
    s.transport().unwrap().acknowledge();
    // Wait until publication has happened, rather than assuming cv wake occurs
    // after frame_done (the frame's control state is committed first).
    for _ in 0..2 {
        s.wait_frame().unwrap();
    }
    assert_eq!(count.load(Ordering::SeqCst), 2);
    s.stop();
    let before = count.load(Ordering::SeqCst);
    assert_eq!(before, 2);
}

#[test]
fn close_revokes_the_session_before_its_worker_drains() {
    let mut s = CompositorSession::start(config()).unwrap();
    let worker = Arc::downgrade(s.instance.as_ref().unwrap());
    assert!(!s.try_drain());
    s.close();
    assert!(!s.running());
    assert!(s.read_transport().is_err());
    assert!(s.step(1.).is_err());
    assert!(s.begin().is_err());
    let start = std::time::Instant::now();
    while !s.try_drain() {
        assert!(start.elapsed().as_secs() < 5);
        std::thread::yield_now();
    }
    assert!(worker.upgrade().is_none());
    assert!(s.transport.is_none());
    assert!(s.try_drain());
}

#[test]
fn native_close_is_local_and_does_not_join_on_the_callback_stack() {
    let mut first = Session::start_with(config(), crate::Display::reference()).unwrap();
    let second = Session::start_with(config(), crate::Display::reference()).unwrap();
    {
        let _scope = first.enter();
        let ax = crate::a11y::host();
        let _nested = second.enter();
        assert!(!Arc::ptr_eq(&ax, &crate::a11y::host()));
    }
    first.host.request_close();
    assert!(!first.running());
    assert!(second.running());
    assert_eq!(second.step(16.).unwrap(), 1.);
    first.stop();
    assert_eq!(second.step(16.).unwrap(), 2.);
}
/// A still picture costs a stepped program nothing, and whoever asks for the picture gets it.
#[test]
fn a_stepped_frame_without_a_change_is_counted_but_not_drawn() {
    let _serial = crate::SESSION_TEST_LOCK.lock();
    let mut s = Session::start(config()).unwrap();
    let paint = |s: &mut Session, background: u32, first: bool| {
        let mut tx = Transaction::new();
        if first {
            tx.create(1).unwrap();
            tx.set_root(1).unwrap();
            tx.set_box(1, BoxRec { w: 16., h: 16., opacity: 1., ..Default::default() }).unwrap();
        }
        tx.set_paint(1, PaintRec { background, ..Default::default() }).unwrap();
        s.commit(&mut tx).unwrap();
    };
    let drawn = |s: &Session| s.live().unwrap().ctl.lock().submitted;
    paint(&mut s, 0xff0000ff, true);
    for frame in 1..=10 { assert_eq!(s.step(16.).unwrap(), f64::from(frame)); }
    let still = drawn(&s);
    assert!(still < 5, "drawn {still} times");
    s.want_checksum(true).unwrap();
    s.step(16.).unwrap();
    let red = s.checksum().unwrap();
    assert_ne!(red, 0);
    s.want_checksum(false).unwrap();
    paint(&mut s, 0x00ff00ff, false);
    assert_eq!(s.step(16.).unwrap(), 12.);
    assert_eq!(s.pixel(8, 8).unwrap(), u32::from_le_bytes([0, 255, 0, 255]), "the first frame after a change shows it");
    let before = drawn(&s);
    let path = std::env::temp_dir().join(format!("lapis-still-{}.png", std::process::id()));
    s.step(16.).unwrap();
    s.capture(path.to_str().unwrap()).unwrap();
    s.step(16.).unwrap();
    assert!(drawn(&s) > before);
    assert!(std::fs::metadata(&path).is_ok_and(|m| m.len() > 0), "a picture that is asked for is made at once");
    std::fs::remove_file(&path).unwrap();
}
