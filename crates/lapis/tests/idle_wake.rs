//! Once T0 has gone quiet, every kind of new
//! UI-side work must wake *its own* session (a paused window clock resumes
//! only through the session's wake hook) and leave a pending frame request,
//! which the compositor turns into one notified frame (lib.rs notify_tests:
//! headless T0 renders every frame, so the suppression itself is only
//! reachable with a real window). The four cases: a text write, a style
//! write, an animation-frame request and a capture request. The writing
//! thread enters no session (managed entry points without
//! enter_host used to wake the thread's unbound default session).
// The lith-core boundary (SharedBytes under `--features rt`) links against the runtime, as in the other Session tests.
use lith_core_test_program as _;
use lith_runtime as _;
use lapis::bindings::compositor::Session;
use lapis::transport::Config;
use lapis::ui::tree::Ui;
use lapis::wire::Mode;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use parking_lot::Mutex;

// Sessions are process-wide resources; run the cases one at a time.
static SERIAL: Mutex<()> = Mutex::new(());

/// A vsync session whose wake hook counts (a window installs the same hook to resume its clock).
fn start() -> (Session, Arc<AtomicUsize>) {
    let s = Session::start(Config { width: 16, height: 16, mode: Mode::Vsync, max_slots: 8, ..Config::default() }).unwrap();
    let wakes = Arc::new(AtomicUsize::new(0));
    let counter = wakes.clone();
    s.host().set_wake(Some(Arc::new(move || { counter.fetch_add(1, Ordering::SeqCst); })));
    (s, wakes)
}

fn assert_woken(wakes: &AtomicUsize, before: usize, what: &str) {
    assert!(wakes.load(Ordering::SeqCst) > before, "{what}: the session's wake hook did not run");
}

fn text(s: &str) -> Vec<u16> { s.encode_utf16().collect() }

/// A tree attached to the session with one clean node, as after a generated scene.
fn tree(s: &Session, kind: i32) -> (Ui, i64) {
    let mut ui = Ui::new();
    ui.attach_host(Some(s.host().clone()));
    let node = if kind == 4 { ui.create_text(text("a")) } else { ui.create_element(kind) };
    ui.clear_dirty();
    (ui, node)
}

#[test]
fn text_write_wakes_its_session() {
    let _serial = SERIAL.lock();
    let (s, wakes) = start();
    let (mut ui, node) = tree(&s, 4);
    let before = wakes.load(Ordering::SeqCst);
    ui.set_text(node, text("b"));
    assert_woken(&wakes, before, "setText");
    s.host().set_wake(None);
}

#[test]
fn style_write_wakes_its_session() {
    let _serial = SERIAL.lock();
    let (s, wakes) = start();
    let (mut ui, node) = tree(&s, 1);
    let before = wakes.load(Ordering::SeqCst);
    // A plain numeric style (width 20px) with no other host access.
    ui.set_style_value(node, 0, 1, 20.0);
    assert_woken(&wakes, before, "setStyleValue");
    s.host().set_wake(None);
}

#[test]
fn animation_frame_request_wakes_its_session() {
    let _serial = SERIAL.lock();
    let (s, wakes) = start();
    let before = wakes.load(Ordering::SeqCst);
    // What requestAnimationFrame and a parked frame loop with buffered writes call.
    s.request_frame();
    assert_woken(&wakes, before, "requestAnimationFrame");
    s.host().set_wake(None);
}

#[test]
fn capture_wakes_its_session_and_is_written() {
    let _serial = SERIAL.lock();
    let (mut s, wakes) = start();
    let before = wakes.load(Ordering::SeqCst);
    let path = std::env::temp_dir().join(format!("lapis-idle-wake-{}.png", std::process::id()));
    let _ = std::fs::remove_file(&path);
    s.capture(path.to_str().unwrap()).unwrap();
    assert_woken(&wakes, before, "capture");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while !path.exists() {
        let t = s.transport().unwrap();
        while t.poll().is_some() {}
        t.acknowledge();
        assert!(std::time::Instant::now() < deadline, "capture was never written");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let _ = std::fs::remove_file(path);
    s.host().set_wake(None);
}

/// The request T0 consumes is a level, not an edge: it survives until a frame takes it.
#[test]
fn a_wake_is_level_triggered_until_the_compositor_takes_it() {
    let host = lapis_host::session::WindowHostEndpoint::default();
    assert!(!host.take_frame_request());
    host.wake();
    host.wake();
    assert!(host.take_frame_request(), "two wakes, one pending request");
    assert!(!host.take_frame_request());
}
