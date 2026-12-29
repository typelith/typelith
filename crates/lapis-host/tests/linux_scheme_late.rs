//! A window whose desktop portal answers after the window has opened. A file of its own: a process follows one desktop.
#![cfg(target_os = "linux")]
#[path = "../../lith-dbus/tests/support/mod.rs"]
mod bus;
#[path = "support/xserver.rs"]
mod xserver;
use lapis_host::linux::Window;
use lapis_host::session::{self, WindowHostEndpoint};
use lith_dbus::client::Client;
use lith_dbus::conn::{BUS_NAME, BUS_PATH};
use lith_dbus::{Message, Value};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use xserver::{until, XServer};

/// The first start of a portal can take seconds. The window does not wait for that: it opens light, and turns dark by the
/// answer alone, with no change told.
#[test]
fn an_answer_after_the_window_has_opened_still_counts() {
    let bus = bus::start_bus("scheme-late").0;
    let portal = Client::open(&bus.addr).unwrap();
    let (asked, questions) = mpsc::channel();
    let asked = Mutex::new(asked);
    portal.add_call_handler(Arc::new(move |call, responder| asked.lock().unwrap().send((call, responder)).unwrap()));
    let name = [Value::str("org.freedesktop.portal.Desktop"), Value::U32(0)];
    portal.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "RequestName").with_values(&name).unwrap()).wait().unwrap();

    let server = XServer::start();
    std::env::set_var("DBUS_SESSION_BUS_ADDRESS", &bus.addr);
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::remove_var("XMODIFIERS");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", server.display());
    lapis_host::linux::prepare();
    let session = Arc::new(WindowHostEndpoint::default());
    let window = session::with(&session, || Window::open(64, 48, 0xff00_00ff)).expect("X11 window");
    let dark = || session.metrics().expect("metrics").dark;
    assert!(!dark(), "it opens light while nobody has answered");
    let (call, responder) = questions.recv_timeout(Duration::from_secs(10)).expect("the question");
    assert_eq!(call.member.as_deref(), Some("ReadOne"));
    // Long after the window has stopped waiting.
    std::thread::sleep(Duration::from_secs(1));
    assert!(!dark());
    session.take_frame_request();
    let answered = Instant::now();
    let answer = Message::method_return(&call).with_values(&[Value::variant(Value::U32(1))]).unwrap();
    responder.reply(answer).unwrap();
    until("the late answer", || dark().then_some(()));
    until("a new frame", || session.take_frame_request().then_some(()));
    assert!(answered.elapsed() < Duration::from_secs(5), "{:?}", answered.elapsed());
    // What comes after it is about the caret.
    for (call, _) in questions.try_iter() {
        let asked = call.values().unwrap();
        assert!(matches!(&asked[..], [Value::Str(space), _] if space == "org.gnome.desktop.interface"), "it asks once: {asked:?}");
    }
    window.close();
}
