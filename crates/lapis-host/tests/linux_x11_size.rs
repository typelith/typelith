//! `_NET_WM_SYNC_REQUEST` against a real X server, with the test as the window manager: the counter gets the value of a new size with
//! the picture of that size, and without one when the picture is late or the window is not seen. Needs `Xvfb` on PATH:
//! `cargo test -p lapis-host --test linux_x11_size -- --ignored`.
#![cfg(target_os = "linux")]
use lapis_host::linux::{RawSurface, Window};
use lapis_host::session;
use lapis_host::size_sync::{Scene, LIMIT};
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::sync::ConnectionExt as _;
use x11rb::protocol::xproto::{AtomEnum, ClientMessageEvent, ConfigureWindowAux, ConnectionExt as _, EventMask};

#[path = "support/xvfb.rs"]
mod xvfb;

fn until<T>(what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(v) = f() { return v; }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
#[ignore = "NOT RUN: no Xvfb on the gate hosts: cargo test -p lapis-host --test linux_x11_size -- --ignored"]
fn a_window_manager_hears_when_a_size_is_drawn() {
    let (_server, display) = xvfb::start();
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", &display);
    let window = Window::open(64, 48, 0xff00_00ff).expect("X11 window");
    let Some(RawSurface::X11 { window: id, .. }) = window.raw() else { panic!("X11 raw surface") };
    let (wm, _) = x11rb::connect(Some(&display)).unwrap();
    wm.sync_initialize(3, 1).unwrap().reply().unwrap();
    let atom = |name: &str| wm.intern_atom(false, name.as_bytes()).unwrap().reply().unwrap().atom;
    let (protocols, request) = (atom("WM_PROTOCOLS"), atom("_NET_WM_SYNC_REQUEST"));
    let words = |property, kind: AtomEnum| -> Vec<u32> {
        wm.get_property(false, id, property, kind, 0, 8).unwrap().reply().unwrap().value32().into_iter().flatten().collect()
    };
    assert!(words(protocols, AtomEnum::ATOM).contains(&request));
    let counter = words(atom("_NET_WM_SYNC_REQUEST_COUNTER"), AtomEnum::CARDINAL)[0];
    let value = || wm.sync_query_counter(counter).unwrap().reply().unwrap().counter_value.lo;

    let s = session::current();
    // The app: a picture laid out for the metrics `seq`.
    let draw = |seq: u64, (w, h): (i32, i32)| {
        s.set_scene(Scene { seq, width: w.into(), height: h.into(), scale: 1. });
        assert!(window.present(&vec![!0; (w * h) as usize], w, h));
        s.size_drawn(seq);
    };
    let mut asked = 0;
    let mut resize = |w: u32| {
        asked += 1;
        let ask = ClientMessageEvent::new(32, id, protocols, [request, 0, asked, 0, 0]);
        wm.send_event(false, id, EventMask::NO_EVENT, ask).unwrap();
        wm.configure_window(id, &ConfigureWindowAux::new().width(w)).unwrap();
        wm.flush().unwrap();
        until("the metrics of the size", || s.metrics().filter(|m| m.width == w as f32)).seq
    };
    until("the map", || window.visible().then_some(()));

    let seq = resize(70);
    until("a window without a picture to answer at once", || (value() == 1).then_some(()));
    draw(seq, (70, 48));

    let old = seq;
    let seq = resize(80);
    until("the wish for a picture", || s.awaited_size());
    draw(old, (70, 48));
    assert_eq!(value(), 1, "that picture has the old size");
    draw(seq, (80, 48));
    until("the answer", || (value() == 2).then_some(()));

    // The app is busy.
    resize(90);
    until("the wish for a picture", || s.awaited_size());
    let left = window.answer_late().expect("an answer is owed");
    assert!(left <= LIMIT);
    std::thread::sleep(left);
    window.answer_late();
    until("the late answer", || (value() == 3).then_some(()));

    // Not seen: no picture will come.
    wm.unmap_window(id).unwrap();
    wm.flush().unwrap();
    until("the unmap", || (!window.visible()).then_some(()));
    resize(100);
    until("the answer of a hidden window", || {
        window.answer_late();
        (value() == 4).then_some(())
    });
}
