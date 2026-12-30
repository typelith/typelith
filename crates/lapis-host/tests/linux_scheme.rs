//! The desktop's light or dark setting from a portal of our own on a private `dbus-daemon` (on PATH;
//! without one the tests fail). The user's session bus is never asked.
#![cfg(target_os = "linux")]
#[path = "../../lith-dbus/tests/support/mod.rs"]
mod bus;
#[path = "support/xserver.rs"]
mod xserver;
use bus::start_bus;
use lapis_host::linux::{Scheme, Window};
use lapis_host::session::{self, WindowHostEndpoint};
use lith_dbus::client::Client;
use lith_dbus::conn::{BUS_NAME, BUS_PATH};
use lith_dbus::{Message, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};
use xserver::{until, XServer};

const PATH: &str = "/org/freedesktop/portal/desktop";
const SETTINGS: &str = "org.freedesktop.portal.Settings";

fn change(portal: &Client, namespace: &str, key: &str, value: u32) {
    tell(portal, namespace, key, Value::U32(value));
}
fn tell(portal: &Client, namespace: &str, key: &str, value: Value) {
    let values = [Value::str(namespace), Value::str(key), Value::variant(value)];
    portal.emit(Message::signal(PATH, SETTINGS, "SettingChanged").with_values(&values).unwrap()).unwrap();
}

/// `old`: a portal that has only `Read`, whose answer is a variant in a variant. `during`: the setting changes to this just
/// before the answer goes out.
fn portal(address: &str, value: u32, old: bool, during: Option<u32>) -> Client {
    let client = Client::open(address).unwrap();
    let me = client.clone();
    client.set_method_handler(Some(Box::new(move |call| {
        let asked = call.values().unwrap_or_default();
        if asked != ["org.freedesktop.appearance", "color-scheme"].map(Value::str) {
            return Message::error(call, "org.freedesktop.portal.Error.NotFound", "no such setting");
        }
        let value = Value::variant(Value::U32(value));
        let answer = match call.member.as_deref() {
            Some("ReadOne") if !old => value,
            Some("Read") => Value::variant(value),
            _ => return Message::error(call, "org.freedesktop.DBus.Error.UnknownMethod", "no such method"),
        };
        if let Some(to) = during { change(&me, "org.freedesktop.appearance", "color-scheme", to); }
        Message::method_return(call).with_values(&[answer]).unwrap()
    })));
    own(&client);
    client
}
fn own(client: &Client) {
    let name = [Value::str("org.freedesktop.portal.Desktop"), Value::U32(0)];
    client.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "RequestName").with_values(&name).unwrap()).wait().unwrap();
}
/// How many connections the bus has.
fn connections(client: &Client) -> usize {
    let names = client.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "ListNames")).wait().unwrap().values().unwrap();
    let Some(Value::Array(_, names)) = names.first() else { panic!("{names:?}") };
    names.iter().filter(|n| matches!(n, Value::Str(s) if s.starts_with(':'))).count()
}

#[test]
fn the_setting_is_read_from_new_and_old_portals() {
    for (value, old, during, dark) in [(1, false, None, true), (1, true, None, true), (0, false, None, false), (2, false, None, false),
        (7, false, None, false), (1, false, Some(2), false), (2, false, Some(1), true)] {
        let bus = start_bus("scheme").0;
        let portal = portal(&bus.addr, value, old, during);
        let scheme = Scheme::watch(Some(bus.addr.clone()));
        until("the setting", || (scheme.dark() == dark).then_some(()));
        std::thread::sleep(Duration::from_millis(50));
        assert_eq!(scheme.dark(), dark, "{value}, old {old}, changed to {during:?}");
        portal.close();
    }
}

#[test]
fn a_desktop_without_a_portal_or_a_bus_is_light() {
    let bus = start_bus("scheme").0;
    for address in [bus.addr.clone(), "unix:path=/nonexistent/lith-no-bus".into(), "nonsense".into()] {
        let scheme = Scheme::watch(Some(address));
        assert!(!scheme.dark());
        // It knows that there is nobody to ask, and waits no more.
        until("the end of the question", || {
            let t = Instant::now();
            scheme.dark();
            (t.elapsed() < Duration::from_millis(50)).then_some(())
        });
    }
}

/// The desktop's carets: their whole period, or none that blink.
#[test]
fn the_caret_blinks_as_the_desktop_says() {
    use std::sync::Mutex;
    let bus = start_bus("scheme").0;
    let blink: Arc<Mutex<(Option<bool>, Option<i32>)>> = Arc::new(Mutex::new((Some(true), Some(1200))));
    let client = Client::open(&bus.addr).unwrap();
    let settings = blink.clone();
    client.set_method_handler(Some(Box::new(move |call| {
        let asked = call.values().unwrap_or_default();
        let (on, period) = *settings.lock().unwrap();
        let value = match asked.as_slice() {
            [_, Value::Str(key)] if key == "color-scheme" => Some(Value::U32(1)),
            [Value::Str(space), Value::Str(key)] if space == "org.gnome.desktop.interface" => match key.as_str() {
                "cursor-blink" => on.map(Value::Bool),
                "cursor-blink-time" => period.map(Value::I32),
                _ => None,
            },
            _ => None,
        };
        match value {
            Some(value) => Message::method_return(call).with_values(&[Value::variant(value)]).unwrap(),
            None => Message::error(call, "org.freedesktop.portal.Error.NotFound", "no such setting"),
        }
    })));
    own(&client);
    let scheme = Scheme::watch(Some(bus.addr.clone()));
    until("the first answer", || (scheme.blink_period() == Some((800., 400.))).then_some(()));
    assert!(scheme.dark());
    let set = |on: Option<bool>, period: Option<i32>, key: &str, value: Value| {
        *blink.lock().unwrap() = (on, period);
        tell(&client, "org.gnome.desktop.interface", key, value);
    };
    set(Some(true), Some(900), "cursor-blink-time", Value::I32(900));
    until("another period", || (scheme.blink_period() == Some((600., 300.))).then_some(()));
    set(Some(false), Some(900), "cursor-blink", Value::Bool(false));
    until("a steady caret", || (scheme.blink_period() == Some((500., 0.))).then_some(()));
    set(None, None, "cursor-blink", Value::Bool(true));
    until("a desktop that does not tell", || scheme.blink_period().is_none().then_some(()));
    assert!(scheme.dark(), "the other setting stays");
}

/// It changes while the portal is gone, and again once it is back: neither is missed.
#[test]
fn a_portal_that_starts_again_is_heard_again() {
    let bus = start_bus("scheme").0;
    let first = portal(&bus.addr, 2, false, None);
    let scheme = Scheme::watch(Some(bus.addr.clone()));
    assert!(!scheme.dark());
    first.close();
    let second = portal(&bus.addr, 1, false, None);
    until("the setting of the portal that came back", || scheme.dark().then_some(()));
    change(&second, "org.freedesktop.appearance", "color-scheme", 2);
    until("a change it tells", || (!scheme.dark()).then_some(()));
    second.close();
    // One that starts later than the program is heard too.
    let bus = start_bus("scheme").0;
    let scheme = Scheme::watch(Some(bus.addr.clone()));
    assert!(!scheme.dark());
    let _late = portal(&bus.addr, 1, false, None);
    until("the setting of a late portal", || scheme.dark().then_some(()));
}

/// A portal that does not answer holds the first window up for a tenth of a second at most, and no later one.
///
/// A busy machine makes a wait longer, never shorter: every attempt has to wait the tenth, and the quickest of them shows that
/// nothing waits more.
#[test]
fn a_silent_portal_does_not_keep_windows_waiting() {
    let bus = start_bus("scheme").0;
    let silent = Client::open(&bus.addr).unwrap();
    silent.add_call_handler(Arc::new(|_, responder| std::mem::forget(responder)));
    own(&silent);
    let (mut first, mut later) = (Duration::MAX, Duration::MAX);
    for _ in 0..10 {
        let t = Instant::now();
        let scheme = Scheme::watch(Some(bus.addr.clone()));
        assert!(!scheme.dark());
        let waited = t.elapsed();
        assert!(waited >= Duration::from_millis(90), "{waited:?}");
        first = first.min(waited);
        let t = Instant::now();
        assert!(!scheme.dark());
        later = later.min(t.elapsed());
    }
    assert!(first < Duration::from_millis(400), "{first:?}");
    assert!(later < Duration::from_millis(50), "{later:?}");
}

/// The only test here that opens a window: a process follows one desktop.
#[test]
fn a_window_at_rest_follows_the_desktop() {
    let bus = start_bus("scheme").0;
    let portal = portal(&bus.addr, 1, false, None);
    let server = XServer::start();
    std::env::set_var("DBUS_SESSION_BUS_ADDRESS", &bus.addr);
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::remove_var("XMODIFIERS");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::remove_var("DISPLAY");
    lapis_host::linux::prepare();
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(connections(&portal), 1, "a program that cannot open a window leaves the bus alone");
    std::env::set_var("DISPLAY", server.display());
    lapis_host::linux::prepare();
    let session = Arc::new(WindowHostEndpoint::default());
    let window = Arc::new(session::with(&session, || Window::open(64, 48, 0xff00_00ff)).expect("X11 window"));
    let dark = || session.metrics().expect("metrics").dark;
    assert!(dark(), "it opens dark on a dark desktop");
    let size = |s: &WindowHostEndpoint| s.metrics().map(|m| (m.width, m.height, m.scale));
    let before = size(&session);

    let clock = window.clone();
    session.set_wake(Some(Arc::new(move || clock.wake_vsync())));
    // The server shows the window some time after it was opened, and the Expose that says so wakes the clock. A clock that came
    // to rest before that was read would be woken by it. Nothing else has woken it yet.
    until("the window to be shown", || (window.vsync_wake_seq() > 0).then_some(()));
    until("a clock that rests", || {
        window.wait_vsync(None);
        (window.try_pause_vsync(window.vsync_wake_seq()) == lapis_host::PauseResult::Paused).then_some(())
    });
    session.take_frame_request();
    // Taken here: the thread may start late, which would count its rest short.
    let t = Instant::now();
    std::thread::scope(|s| {
        let rest = s.spawn(|| {
            assert!(!window.wait_vsync(None).1);
            t.elapsed()
        });
        std::thread::sleep(Duration::from_millis(500));
        assert!(!rest.is_finished(), "it rests");
        change(&portal, "org.gnome.desktop.interface", "color-scheme", 2);
        change(&portal, "org.freedesktop.appearance", "contrast", 2);
        std::thread::sleep(Duration::from_millis(100));
        assert!(!rest.is_finished() && dark(), "other settings are none of its business");
        change(&portal, "org.freedesktop.appearance", "color-scheme", 2);
        until("the window to wake", || rest.is_finished().then_some(()));
        assert!(rest.join().unwrap() >= Duration::from_millis(500));
    });
    assert!(!dark());
    assert!(session.take_frame_request(), "the interface has to be drawn again");
    assert_eq!(size(&session), before);
    session.set_wake(None);
    window.close();
}
