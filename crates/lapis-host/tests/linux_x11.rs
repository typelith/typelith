//! X11 fallback against a real X server (Xvfb): a mapped window,
//! PutImage pixels read back with GetImage, XTEST pointer / key / wheel input
//! drained from the session (pointer through XInput2), metrics published. Needs `Xvfb` on PATH:
//! `cargo test -p lapis-host --test linux_x11 -- --ignored`.
#![cfg(target_os = "linux")]
use lapis_host::linux::{Protocol, RawSurface, Window};
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{ConfigureWindowAux, ConnectionExt as _, ImageFormat};
use x11rb::protocol::xinput::ConnectionExt as _;
use x11rb::protocol::xtest::ConnectionExt as _;

#[path = "support/xvfb.rs"]
mod xvfb;

/// Both tests mutate process-wide `DISPLAY` / `LITH_LINUX_DISPLAY`.
static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn until<T>(what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(v) = f() {
            return v;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The input since the last call. Like an app's thread, it answers every barrier: keys after a press wait for that.
fn drain_inputs() -> Vec<lapis_host::input::Input> {
    let inputs = lapis_host::linux::drain_inputs();
    for i in inputs.iter().filter(|i| i.kind == lapis_host::IN_BARRIER) {
        lapis_host::text_edit::answer(i.a as u64);
    }
    inputs
}

#[test]
#[ignore = "NOT RUN: no Xvfb on the gate hosts: cargo test -p lapis-host --test linux_x11 -- --ignored"]
fn xvfb_window_presents_pixels_and_delivers_input() {
    let _serial = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let _session = lapis_host::session::enter(Default::default());
    let (_server, display) = xvfb::start();
    assert!(display[1..].parse::<u32>().unwrap() >= 10_000);
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", &display);

    let window = Window::open(64, 48, 0xff00_00ff).expect("X11 window");
    assert_eq!(window.protocol(), Protocol::X11);
    assert_eq!(window.scale(), 1.);
    assert_eq!(window.device_size(), Some((64, 48)));
    let Some(RawSurface::X11 { display: raw_display, window: id }) = window.raw() else {
        panic!("X11 raw surface")
    };
    assert_eq!(raw_display, display);
    let m = lapis_host::session::current().metrics().expect("metrics published at open");
    assert_eq!((m.width, m.height, m.scale), (64., 48., 1.));

    // Red, then a green column at x = 10: premultiplied RGBA8 memory order.
    let (red, green) = (u32::from_le_bytes([255, 0, 0, 255]), u32::from_le_bytes([0, 255, 0, 255]));
    let mut px = vec![red; 64 * 48];
    for y in 0..48 {
        px[y * 64 + 10] = green;
    }
    let (probe, _) = x11rb::connect(Some(&display)).unwrap();
    let pixel = |x: i16, y: i16| -> Option<[u8; 3]> {
        let img = probe.get_image(ImageFormat::Z_PIXMAP, id, x, y, 1, 1, !0).ok()?.reply().ok()?;
        Some([img.data[2], img.data[1], img.data[0]]) // BGRX → RGB
    };
    until("presented pixels", || {
        assert!(window.present(&px, 64, 48));
        (pixel(5, 5) == Some([255, 0, 0]) && pixel(10, 30) == Some([0, 255, 0])).then_some(())
    });
    assert!(until("map", || window.visible().then_some(true)));
    let (dt, expired) = window.wait_vsync(None);
    assert!(!expired);
    assert!(dt > 0. && dt < 1000., "{dt}");

    // Xvfb has XInput 2.1+, so the pointer events below arrive as XI2 events (xi2.rs), not core ones.
    let xi = probe.xinput_xi_query_version(2, 2).unwrap().reply().unwrap();
    assert!((xi.major_version, xi.minor_version) >= (2, 1), "XI {}.{}", xi.major_version, xi.minor_version);

    // XTEST: move, left click, wheel down, type 'a' (keycode from the server map).
    let root = probe.setup().roots[0].root;
    let setup = probe.setup();
    let map = probe
        .get_keyboard_mapping(setup.min_keycode, setup.max_keycode - setup.min_keycode + 1)
        .unwrap()
        .reply()
        .unwrap();
    let per = map.keysyms_per_keycode as usize;
    let code = map.keysyms.chunks(per).position(|s| s[0] == 0x61).expect("keysym a") as u8 + setup.min_keycode;
    let fake = |t: u8, detail: u8, x: i16, y: i16| {
        probe.xtest_fake_input(t, detail, 0, root, x, y, 0).unwrap();
    };
    fake(6, 0, 12, 20); // MotionNotify, absolute
    fake(4, 1, 0, 0); // ButtonPress 1
    fake(5, 1, 0, 0); // ButtonRelease 1
    fake(4, 5, 0, 0); // wheel down
    fake(5, 5, 0, 0);
    fake(2, code, 0, 0); // KeyPress
    fake(3, code, 0, 0); // KeyRelease
    probe.flush().unwrap();

    let mut seen = Vec::new();
    until("input events", || {
        seen.extend(drain_inputs().into_iter().map(|e| (e.kind, e.id, e.a, e.b, e.wheel.map(|w| (w.x, w.y)))));
        let down = seen.iter().any(|e| e.0 == 17 && e.1 == 0 && (e.2, e.3) == (12., 20.));
        let up = seen.iter().any(|e| e.0 == 18 && e.1 == 0);
        let wheel = seen.iter().any(|e| e.0 == 19 && e.3 == 48.);
        let key = seen.iter().any(|e| e.0 == 20 && e.1 == 'a' as u64) && seen.iter().any(|e| e.0 == 21 && e.1 == 'a' as u64);
        (down && up && wheel && key).then_some(())
    });
    let wheel = seen.iter().find(|e| e.0 == 19).unwrap();
    assert_eq!((wheel.4, wheel.2), (Some((12., 20.)), 0.)); // at the pointer, vertical only

    // Held key: XKB detectable autorepeat yields KeyPress repeats and one release.
    drain_inputs();
    fake(2, code, 0, 0);
    probe.flush().unwrap();
    let mut held = Vec::new();
    let mut hold_until = |what: &str, done: fn(&[u32]) -> bool| until(what, || {
        held.extend(drain_inputs().into_iter().filter(|e| e.id == 'a' as u64).map(|e| e.kind));
        done(&held).then_some(())
    });
    hold_until("server autorepeat", |kinds| kinds.iter().filter(|k| **k == 20).count() >= 2);
    fake(3, code, 0, 0);
    probe.flush().unwrap();
    hold_until("held key release", |kinds| kinds.contains(&21));
    let downs = held.iter().filter(|k| **k == 20).count();
    assert!(downs >= 2, "server autorepeat produced {held:?}");
    assert_eq!(held.iter().filter(|k| **k == 21).count(), 1, "{held:?}");
    assert_eq!(held.last(), Some(&21));

    // Shift+1 reads '!'; with Shift let go first, the release of the 1 key still says '!'.
    let key = |sym: u32| map.keysyms.chunks(per).position(|s| s[0] == sym).expect("keysym") as u8 + setup.min_keycode;
    let (shift, one) = (key(0xffe1), key(0x31));
    drain_inputs();
    for (t, detail) in [(2, shift), (2, one), (3, shift), (3, one)] {
        fake(t, detail, 0, 0);
    }
    probe.flush().unwrap();
    let mut chars = Vec::new();
    until("shifted key", || {
        chars.extend(drain_inputs().into_iter().filter(|e| (e.kind == 20 || e.kind == 21) && (e.id == '!' as u64 || e.id == '1' as u64)).map(|e| (e.kind, e.id)));
        chars.iter().any(|c| c.0 == 21).then_some(())
    });
    assert_eq!(chars, [(20, '!' as u64), (21, '!' as u64)]);

    // the window's place on the screen (AT-SPI's COORD_SCREEN): the top-left at map, then wherever a
    // ConfigureWindow (what a window manager does) moves it; the AT-SPI adapter adds it to SCREEN extents.
    until("origin at map", || (lapis_host::a11y::linux_screen_origin() == (0., 0.)).then_some(()));
    probe.configure_window(id, &ConfigureWindowAux::new().x(40).y(30)).unwrap();
    probe.flush().unwrap();
    until("moved origin", || (lapis_host::a11y::linux_screen_origin() == (40., 30.)).then_some(()));
    let adapter = lapis_host::a11y::linux_adapter().expect("Window::open attaches the AT-SPI adapter (inert without a bus)");
    let mut root = lapis_host::a11y::accesskit::Node::new(lapis_host::a11y::accesskit::Role::Window);
    root.set_bounds(lapis_host::a11y::accesskit::Rect::new(0.0, 0.0, 64.0, 48.0));
    root.set_children(vec![lapis_host::a11y::accesskit::NodeId(2)]);
    let mut button = lapis_host::a11y::accesskit::Node::new(lapis_host::a11y::accesskit::Role::Button);
    button.set_label("OK");
    button.set_bounds(lapis_host::a11y::accesskit::Rect::new(5.0, 6.0, 25.0, 16.0));
    adapter.apply(
        lapis_host::a11y::accesskit::TreeUpdate {
            nodes: vec![(lapis_host::a11y::accesskit::NodeId(1), root), (lapis_host::a11y::accesskit::NodeId(2), button)],
            tree: Some(lapis_host::a11y::accesskit::TreeInfo::new(lapis_host::a11y::accesskit::NodeId(1))),
            tree_id: lapis_host::a11y::accesskit::TreeId::ROOT,
            focus: lapis_host::a11y::accesskit::NodeId(1),
        },
        true,
    );
    assert_eq!(adapter.extents_of(2, lapis_host::linux::atspi::interfaces::COORD_SCREEN), Some([45, 36, 20, 10]));
    assert_eq!(adapter.extents_of(2, lapis_host::linux::atspi::interfaces::COORD_WINDOW), Some([5, 6, 20, 10]));

    // A native override-redirect menu owns the pointer until selection or dismissal.
    let desktop = probe.setup().roots[0].root;
    for (request, x, y, expected) in [(1, 48, 46, 1.), (2, 310, 220, 0.)] {
        let menu = lapis_host::menu::Menu::decode(&lapis_host::session::current(), request,
            [0., 0.], &[-1., 0.], vec!["Open".into(), String::new(), String::new()]).unwrap();
        assert!(window.popup_menu(menu, |_, w, h, _| vec![0; w*h]));
        until("popup painted", || {
            let children = probe.query_tree(desktop).ok()?.reply().ok()?.children;
            // Not the only other window: the input method client keeps one of its own.
            let popup = children.into_iter().find(|&child| {
                probe.get_window_attributes(child).ok().and_then(|c| c.reply().ok()).is_some_and(|a| a.override_redirect)
            })?;
            let img = probe.get_image(ImageFormat::Z_PIXMAP, popup, 2, 2, 1, 1, !0).ok()?.reply().ok()?;
            (img.data[..3] != [0;3]).then_some(())
        });
        fake(6, 0, x, y);
        fake(4, 1, 0, 0);
        fake(5, 1, 0, 0);
        probe.flush().unwrap();
        let reply = until("menu result", || drain_inputs().into_iter().find(|e| e.kind == lapis_host::menu::RESULT));
        assert_eq!((reply.id, reply.a), (u64::from(request), expected));
    }
    window.close();
    assert_eq!(window.wait_vsync(None), (0., false));
    assert!(!window.present(&px, 64, 48));
}

#[test]
#[ignore = "NOT RUN: no Xvfb on the gate hosts: cargo test -p lapis-host --test linux_x11 -- --ignored"]
fn xvfb_custom_title_bar_sets_motif_hints_and_sends_xi2_moveresize_and_window_menu() {
    use lapis_host::linux::TitleBar;
    use x11rb::protocol::xproto::{AtomEnum, ChangeWindowAttributesAux, EventMask, PropMode};
    use x11rb::wrapper::ConnectionExt as _;

    let _serial = ONE.lock().unwrap_or_else(|e| e.into_inner());
    let _session = lapis_host::session::enter(Default::default());
    let (_server, display) = xvfb::start();
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", &display);

    let (wm, _) = x11rb::connect(Some(&display)).unwrap();
    let root = wm.setup().roots[0].root;
    wm.change_window_attributes(root, &ChangeWindowAttributesAux::new().event_mask(EventMask::SUBSTRUCTURE_NOTIFY)).unwrap().check().unwrap();
    let atom = |name: &[u8]| wm.intern_atom(false, name).unwrap().reply().unwrap().atom;
    let (motif, moveresize, gtk_menu, supported) = (
        atom(b"_MOTIF_WM_HINTS"),
        atom(b"_NET_WM_MOVERESIZE"),
        atom(b"_GTK_SHOW_WINDOW_MENU"),
        atom(b"_NET_SUPPORTED"),
    );

    let window = Window::open_with(160, 100, 0xff11_2233, true).expect("X11 customTitleBar window");
    let Some(RawSurface::X11 { window: id, .. }) = window.raw() else { panic!("X11 raw surface") };
    until("mapped", || window.visible().then_some(()));
    wm.configure_window(id, &ConfigureWindowAux::new().x(50).y(40)).unwrap().check().unwrap();

    let prop = wm.get_property(false, id, motif, motif, 0, 5).unwrap().reply().unwrap();
    assert_eq!(prop.value32().unwrap().collect::<Vec<_>>(), [2, 0, 0, 0, 0]);
    assert!(!window.title_bar(TitleBar::Menu), "Xvfb has no WM advertising _GTK_SHOW_WINDOW_MENU yet");
    wm.change_property32(PropMode::REPLACE, root, supported, AtomEnum::ATOM, &[gtk_menu]).unwrap().check().unwrap();

    let next_client_msg = |want_type: u32| until("WM ClientMessage", || {
        while let Ok(Some(ev)) = wm.poll_for_event() {
            if let x11rb::protocol::Event::ClientMessage(cm) = ev {
                if cm.window == id && cm.type_ == want_type {
                    return Some(cm.data.as_data32());
                }
            }
        }
        None
    });

    // XI2 edge press at top-left corner (52, 42 in root -> 2, 2 in window) triggers _NET_WM_MOVERESIZE direction 0.
    wm.xtest_fake_input(6, 0, 0, root, 52, 42, 0).unwrap();
    wm.xtest_fake_input(4, 1, 0, root, 0, 0, 0).unwrap();
    wm.xtest_fake_input(5, 1, 0, root, 0, 0, 0).unwrap();
    wm.flush().unwrap();
    assert_eq!(next_client_msg(moveresize), [52, 42, 0, 1, 1]);

    // XI2 interior press at (100, 55 in root -> 50, 15 in window) + beginMove triggers _NET_WM_MOVERESIZE MOVE (8).
    drain_inputs();
    wm.xtest_fake_input(6, 0, 0, root, 100, 55, 0).unwrap();
    wm.xtest_fake_input(4, 1, 0, root, 0, 0, 0).unwrap();
    wm.flush().unwrap();
    until("interior IN_DOWN", || drain_inputs().into_iter().any(|e| e.kind == lapis_host::IN_DOWN).then_some(()));
    assert!(window.title_bar(TitleBar::Move));
    assert_eq!(next_client_msg(moveresize), [100, 55, 8, 1, 1]);
    wm.xtest_fake_input(5, 1, 0, root, 0, 0, 0).unwrap();
    wm.flush().unwrap();

    // showMenu sends _GTK_SHOW_WINDOW_MENU with the XI2 master pointer device id (> 0) and root coordinates.
    assert!(window.title_bar(TitleBar::Menu));
    let menu_data = next_client_msg(gtk_menu);
    assert!(menu_data[0] > 0, "XI2 master pointer device id: {menu_data:?}");
    assert_eq!(&menu_data[1..], &[100, 55, 0, 0]);

    window.close();
}
