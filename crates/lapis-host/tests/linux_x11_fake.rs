//! The X11 window against the in-process X server of `support/xserver.rs`: what a real server cannot be asked to do on
//! command, and what runs on a box without Xvfb. `linux_x11.rs` keeps the real-server path.
#![cfg(target_os = "linux")]
#[path = "support/xserver.rs"]
mod xserver;
use lapis_host::linux::{RawSurface, Window};
use lapis_host::session::{self, WindowHostEndpoint};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use xserver::{until, XServer};

/// `Window::open` reads the environment: one test at a time.
fn environment(server: &XServer) -> MutexGuard<'static, ()> {
    static ONE: Mutex<()> = Mutex::new(());
    let guard = ONE.lock().unwrap_or_else(|e| e.into_inner());
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::remove_var("XMODIFIERS");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", server.display());
    guard
}

fn window(session: &Arc<WindowHostEndpoint>) -> (Window, u32) {
    let window = session::with(session, || Window::open(64, 48, 0xff00_00ff)).expect("X11 window");
    let Some(RawSurface::X11 { window: id, .. }) = window.raw() else { panic!("X11 surface") };
    until("map", || window.visible().then_some(()));
    (window, id)
}

/// LX-02: the session hears that its window is gone, and T0 keeps its pace until it is stopped.
#[test]
fn a_lost_server_closes_the_session_without_a_spinning_clock() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, _) = window(&session);
    let closed = Arc::new(AtomicUsize::new(0));
    let seen = closed.clone();
    // A veto does not apply: there is no window left to keep.
    session.install_close(Some(Arc::new(|| {})), move || {
        seen.fetch_add(1, Ordering::SeqCst);
    });
    server.kill();
    until("the pump to end", || (!window.visible()).then_some(()));
    let start = Instant::now();
    let mut frames = 0;
    while start.elapsed() < Duration::from_millis(200) {
        window.wait_vsync(None);
        frames += 1;
    }
    assert!(frames <= 20, "{frames} frames in 200 ms");
    until("the session to close", || (closed.load(Ordering::SeqCst) == 1).then_some(()));
    window.close();
    assert_eq!(closed.load(Ordering::SeqCst), 1);
}

/// Closing the window is not losing it: the owner already knows.
#[test]
fn an_ordinary_close_reports_nothing() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    let closed = Arc::new(AtomicUsize::new(0));
    let seen = closed.clone();
    session.on_close(move || {
        seen.fetch_add(1, Ordering::SeqCst);
    });
    window.close();
    until("the window to go", || (!server.state().exists(id)).then_some(()));
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(closed.load(Ordering::SeqCst), 0);
}

/// LX-03: keypad digits reach the app with or without libxkbcommon (NumLock is Mod2, 0x10).
/// LX-11: a client that uses XKB hears of a new layout by XKB's own event, not by MappingNotify.
#[test]
fn the_keypad_types_and_a_new_layout_is_read() {
    let server = XServer::start();
    // KP_End and KP_1 on the keycode of evdev's KEY_KP1
    server.state().keysyms = vec![[0; 2]; 120];
    server.state().keysyms[79] = [0xff9c, 0xffb1];
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    server.state().key(id, 79 + 8, 0x10, true);
    let key = until("the keypad's 1", || {
        session::with(&session, lapis_host::linux::drain_inputs).into_iter().find(|e| e.kind == 20)
    });
    assert_eq!(key.id, u64::from('1'));

    let rules = server.state().atom("_XKB_RULES_NAMES");
    server.state().reads.clear();
    server.state().new_keyboard(id);
    until("the new keymap to be read", || server.state().reads.contains(&rules).then_some(()));
    window.close();
}

/// LX-28: a keyboard grab (our own menu's) is not the window losing its focus.
#[test]
fn a_grab_leaves_the_window_active() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    let active = || session.window_key.load(Ordering::Relaxed);
    server.state().focus(id, 10, 0);
    until("the window to lose the focus", || (!active()).then_some(()));
    server.state().focus(id, 9, 0);
    until("the window to get the focus", || active().then_some(()));
    server.state().focus(id, 10, 1);
    // read after the focus event
    let rules = server.state().atom("_XKB_RULES_NAMES");
    server.state().reads.clear();
    server.state().new_keyboard(id);
    until("the event after the grab", || server.state().reads.contains(&rules).then_some(()));
    assert!(active());
    window.close();
}

/// CS-07: the app hears of the focus through the metrics it reads every frame.
#[test]
fn the_metrics_follow_the_focus() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    let foreground = || session.metrics().map(|m| m.foreground);
    until("the first metrics", || (foreground() == Some(true)).then_some(()));
    server.state().focus(id, 10, 0);
    until("the blur", || (foreground() == Some(false)).then_some(()));
    server.state().focus(id, 9, 0);
    until("the focus", || (foreground() == Some(true)).then_some(()));
    window.close();
}

/// CS-06: the title is the app's, in UTF-8 for both kinds of window manager, and never more than a message holds.
#[test]
fn the_title_changes_while_the_window_is_open() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    let (net, utf8) = { let mut s = server.state(); (s.atom("_NET_WM_NAME"), s.atom("UTF8_STRING")) };
    let shown = |atom| server.state().property(id, atom).filter(|p| p.0 == utf8).map(|p| String::from_utf8(p.1).unwrap());
    assert!(window.set_title("修复登录 – agent 😀\0hidden"));
    for atom in [net, u32::from(x11rb::protocol::xproto::AtomEnum::WM_NAME)] {
        until("the title", || (shown(atom).as_deref() == Some("修复登录 – agent 😀")).then_some(()));
    }
    assert!(window.set_title(&"长".repeat(5000)));
    until("the long title", || (shown(net) == Some("长".repeat(682))).then_some(()));
    window.close();
    assert!(!window.set_title("closed"));
}

/// Tools and the window manager can tell whose window it is: by the process, which means nothing without the machine, and by the
/// program, under the same name as on Wayland.
#[test]
fn the_window_says_whose_it_is() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    use x11rb::protocol::xproto::AtomEnum;
    let read = |atom: u32| server.state().property(id, atom).unwrap_or_else(|| panic!("no property {atom}"));
    let pid = server.state().atom("_NET_WM_PID");
    assert_eq!(read(pid), (AtomEnum::CARDINAL.into(), std::process::id().to_ne_bytes().to_vec()));
    let host = std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap();
    assert_eq!(read(AtomEnum::WM_CLIENT_MACHINE.into()), (AtomEnum::STRING.into(), host.trim_end().as_bytes().to_vec()));
    let name = std::env::current_exe().unwrap().file_name().unwrap().to_str().unwrap().to_owned();
    assert_eq!(read(AtomEnum::WM_CLASS.into()), (AtomEnum::STRING.into(), format!("{name}\0{name}\0").into_bytes()));
    window.close();
}

/// The window manager gets the time of the click: the desktop's, or without a token the server's. Without a click it is only told that
/// the window wants attention.
#[test]
fn a_user_action_brings_the_window_to_the_front_and_nothing_else_does() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    let (active, state, attention) = {
        let mut s = server.state();
        let (active, supported) = (s.atom("_NET_ACTIVE_WINDOW"), s.atom("_NET_SUPPORTED"));
        s.set_property(xserver::ROOT, supported, 4, 32, active.to_le_bytes().to_vec());
        (active, s.atom("_NET_WM_STATE"), s.atom("_NET_WM_STATE_DEMANDS_ATTENTION"))
    };
    let next = || until("a request to the window manager", || server.state().to_manager.pop());
    assert!(window.activate(Some("gnome-shell/app/42-0-host_TIME7777")));
    assert_eq!(next(), (id, active, [1, 7777, 0, 0, 0]));
    // the fake server's PropertyNotify says 1
    for token in ["", "no-time", "\0"] {
        assert!(window.activate(Some(token)));
        assert_eq!(next(), (id, active, [1, 1, 0, 0, 0]));
    }
    server.state().requests.clear();
    assert!(window.activate(None));
    assert_eq!(next(), (id, state, [1, attention, 0, 1, 0]));

    // A window manager without the message, or none: mapped, raised and focused (MapWindow, ConfigureWindow, SetInputFocus).
    let supported = server.state().atom("_NET_SUPPORTED");
    server.state().set_property(xserver::ROOT, supported, 4, 32, vec![]);
    server.state().requests.clear();
    assert!(window.activate(Some("")));
    until("the focus", || server.state().requests.contains(&42).then_some(()));
    let seen: Vec<u32> = server.state().requests.iter().copied().filter(|r| [8, 12, 42].contains(r)).collect();
    assert_eq!(seen, [8, 12, 42]);
    assert_eq!(server.state().to_manager, []);

    // The window is not viewable yet, so the focus is refused: an error of this one request, not of the connection.
    let closed = Arc::new(AtomicUsize::new(0));
    let seen = closed.clone();
    session.on_close(move || {
        seen.fetch_add(1, Ordering::SeqCst);
    });
    server.state().refuse_focus = true;
    server.state().requests.clear();
    assert!(window.activate(Some("")));
    until("the refused focus", || server.state().requests.contains(&42).then_some(()));
    // events sent after the error still arrive
    for (kind, active) in [(10, false), (9, true)] {
        server.state().focus(id, kind, 0);
        until("a focus event", || (session.window_key.load(Ordering::Relaxed) == active).then_some(()));
    }
    assert!(window.visible());
    assert_eq!(closed.load(Ordering::SeqCst), 0);
    window.close();
    assert!(!window.activate(Some("")));
}

/// Without a compositor what another window covered is gone: the owner hears that it has to draw again.
#[test]
fn an_exposed_window_asks_to_be_drawn_again() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    assert!(window.take_exposed(), "the first picture");
    server.state().expose(id);
    until("the damage", || window.take_exposed().then_some(()));
    assert!(!window.take_exposed(), "asked once");
    window.close();
}

/// `cursor: none` hides the pointer with a cursor of no pixel; the default one is the parent's.
#[test]
fn a_hidden_cursor_is_not_the_default_one() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    let cursor = || server.state().cursors.get(&id).copied();
    window.set_cursor(12);
    until("the empty cursor", || cursor().filter(|c| *c != 0));
    assert!(server.state().requests.contains(&93), "CreateCursor from a pixmap");
    window.set_cursor(1);
    until("the parent's cursor", || (cursor() == Some(0)).then_some(()));
    window.close();
}

/// An X event's state is the one before it: the Shift that goes up is still in it.
#[test]
fn a_released_modifier_is_not_reported_as_held() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    let (window, id) = window(&session);
    server.state().key(id, 42 + 8, 0, true);
    server.state().key(id, 42 + 8, 1, false);
    let up = until("the release", || {
        let inputs = session::with(&session, lapis_host::linux::drain_inputs);
        for i in inputs.iter().filter(|i| i.kind == lapis_host::IN_BARRIER) {
            session::with(&session, || lapis_host::text_edit::answer(i.a as u64));
        }
        inputs.into_iter().find(|i| i.kind == lapis_host::IN_KEYUP)
    });
    assert_eq!(up.seq, 0);
    window.close();
}

/// EWMH / ICCCM window state requests, state property tracking, client resize, and X11 customTitleBar refusal.
#[test]
fn state_fullscreen_resize_and_custom_title_bar_refusal() {
    let server = XServer::start();
    let _env = environment(&server);
    let session = Arc::new(WindowHostEndpoint::default());
    assert_eq!(
        session::with(&session, || Window::open_with(64, 48, 0xff00_00ff, true)).err(),
        Some(lapis_host::linux::ERR_UNSUPPORTED_TITLE_BAR),
    );
    let (window, id) = window(&session);
    let (wm_state, wm_change, net_state, hidden, max_v, max_h, fullscreen) = {
        let mut s = server.state();
        (
            s.atom("WM_STATE"),
            s.atom("WM_CHANGE_STATE"),
            s.atom("_NET_WM_STATE"),
            s.atom("_NET_WM_STATE_HIDDEN"),
            s.atom("_NET_WM_STATE_MAXIMIZED_VERT"),
            s.atom("_NET_WM_STATE_MAXIMIZED_HORZ"),
            s.atom("_NET_WM_STATE_FULLSCREEN"),
        )
    };
    let state = || session.metrics().map(|m| m.window_state);
    until("initial normal state", || (state() == Some(0)).then_some(()));
    assert!(!window.set_state(4));
    assert!(!window.resize(0, 48));

    let set_atoms = |atoms: &[u32]| {
        let bytes: Vec<u8> = atoms.iter().flat_map(|a| a.to_le_bytes()).collect();
        server.state().set_property(id, net_state, u32::from(x11rb::protocol::xproto::AtomEnum::ATOM), 32, bytes);
    };
    let set_wm_state = |iconic: u32| {
        let bytes: Vec<u8> = [iconic, 0].into_iter().flat_map(u32::to_le_bytes).collect();
        server.state().set_property(id, wm_state, wm_state, 32, bytes);
    };
    let drain_manager = || std::mem::take(&mut server.state().to_manager);

    // Maximize -> _NET_WM_STATE remove fullscreen + add maximized vert/horz.
    drain_manager();
    assert!(window.set_state(1));
    until("maximize requests", || (server.state().to_manager.len() == 2).then_some(()));
    assert_eq!(
        drain_manager(),
        [(id, net_state, [0, fullscreen, 0, 1, 0]), (id, net_state, [1, max_v, max_h, 1, 0])],
    );
    set_atoms(&[max_v, max_h]);
    until("maximized metrics", || (state() == Some(1)).then_some(()));

    // Fullscreen -> _NET_WM_STATE add fullscreen; fullscreen takes precedence over maximized.
    assert!(window.set_state(3));
    until("fullscreen request", || (server.state().to_manager.len() == 1).then_some(()));
    assert_eq!(drain_manager(), [(id, net_state, [1, fullscreen, 0, 1, 0])]);
    set_atoms(&[max_v, max_h, fullscreen]);
    until("fullscreen metrics", || (state() == Some(3)).then_some(()));

    // Minimize -> WM_CHANGE_STATE IconicState (3); both WM_STATE Iconic and _NET_WM_STATE_HIDDEN report minimized (2).
    assert!(window.set_state(2));
    until("minimize request", || (server.state().to_manager.len() == 1).then_some(()));
    assert_eq!(drain_manager(), [(id, wm_change, [3, 0, 0, 0, 0])]);
    set_wm_state(3);
    until("minimized via WM_STATE", || (state() == Some(2)).then_some(()));
    set_wm_state(1);
    set_atoms(&[hidden]);
    until("minimized via _NET_WM_STATE_HIDDEN", || (state() == Some(2)).then_some(()));

    // Normal -> MapWindow + remove fullscreen + remove maximized.
    assert!(window.set_state(0));
    until("restore requests", || (server.state().to_manager.len() == 2).then_some(()));
    assert_eq!(
        drain_manager(),
        [(id, net_state, [0, fullscreen, 0, 1, 0]), (id, net_state, [0, max_v, max_h, 1, 0])],
    );
    set_atoms(&[]);
    until("normal metrics", || (state() == Some(0)).then_some(()));

    // Client resize -> ConfigureWindow -> ConfigureNotify -> updated metrics.
    assert!(window.resize(320, 240));
    until("resized metrics", || {
        session.metrics().filter(|m| (m.width, m.height) == (320., 240.)).map(|_| ())
    });

    window.close();
    assert!(!window.set_state(1));
    assert!(!window.resize(100, 100));
}
