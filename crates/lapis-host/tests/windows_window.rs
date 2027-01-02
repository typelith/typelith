//! The Windows kernel on a real Windows desktop session: a shown window, DIB/BitBlt
//! pixels read back with GetPixel, posted key messages drained from the
//! session, metrics published, close. Needs an interactive desktop:
//! `cargo test -p lapis-host --test windows_window -- --ignored`.
#![cfg(windows)]
use lapis_host::session;
use lapis_host::windows::{drain_inputs, TitleBar, Window};
use lapis_host::{IN_BARRIER, IN_KEYDOWN, IN_UP};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    ClientToScreen, GetDC, GetMonitorInfoW, GetPixel, MonitorFromWindow, ReleaseDC, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    keybd_event, mouse_event, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, VK_CONTROL,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetClientRect, GetWindowRect, IsZoomed, PostMessageW, SendMessageW, SetCursorPos, HTBOTTOMRIGHT, HTCLIENT, HTRIGHT,
    HTTOP, HTTOPLEFT, WM_KEYDOWN, WM_KEYUP, WM_NCHITTEST,
};

/// One window at a time has the desktop's input.
static DESKTOP: std::sync::Mutex<()> = std::sync::Mutex::new(());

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

#[test]
#[ignore = "needs an interactive Windows desktop session"]
fn window_presents_pixels_delivers_keys_and_closes() {
    let _desktop = DESKTOP.lock().unwrap_or_else(|e| e.into_inner());
    let _session = session::enter(Default::default());
    let window = Window::open(64, 48, 0xff00_00ff).expect("window");
    let raw = window.raw().expect("raw surface");
    assert!(raw.hwnd != 0 && raw.hinstance != 0);
    let scale = window.scale();
    let (w, h) = until("a sized client area", || window.device_size().filter(|&(w, h)| w > 0 && h > 0));
    let m = until("published metrics", || session::current().metrics());
    assert_eq!(m.scale as f64, scale);
    assert!((m.width as f64 * scale - w as f64).abs() <= 1.);

    // Premultiplied RGBA8 (R=0x20 G=0x40 B=0x60 A=0xff) → COLORREF 0x00604020.
    let px = vec![u32::from_le_bytes([0x20, 0x40, 0x60, 0xff]); (w * h) as usize];
    until("the BitBlt pixel", || {
        assert!(window.present(&px, w, h));
        window.wait_vsync(None);
        // SAFETY: the window is open; the DC is released at once.
        let c = unsafe {
            let dc = GetDC(raw.hwnd as _);
            let c = GetPixel(dc, w / 2, h / 2);
            ReleaseDC(raw.hwnd as _, dc);
            c
        };
        (c == 0x0060_4020).then_some(())
    });

    // SAFETY: posting to an open window.
    unsafe {
        PostMessageW(raw.hwnd as _, WM_KEYDOWN, 0x0D, 0x001C_0001);
        PostMessageW(raw.hwnd as _, WM_KEYUP, 0x0D, 0xC01C_0001u32 as isize);
    }
    let mut keys = Vec::new();
    until("Enter down and up", || {
        let events = drain_inputs();
        if let Some(b) = events.iter().rfind(|e| e.kind == IN_BARRIER) {
            lapis_host::text_edit::answer(b.a as u64);
        }
        keys.extend(events.into_iter().filter(|e| e.kind == 20 || e.kind == 21).map(|e| (e.kind, e.id)));
        (keys.len() >= 2).then_some(())
    });
    assert_eq!(keys[..2], [(20, 0x110000), (21, 0x110000)]);

    window.set_cursor(3);
    window.close();
    assert!(!window.visible());
    assert_eq!(window.wait_vsync(None), (0., false));
    assert!(!window.present(&px, w, h));
}

/// LH-08: the user clicks a place that changes nothing, the app answers, and the shortcut after it arrives without a third
/// event. The test is the app: it reads the input and answers the newest barrier, as app.ts does once per frame.
#[test]
#[ignore = "needs an interactive Windows desktop session"]
fn a_shortcut_after_a_click_on_nothing_arrives() {
    let _desktop = DESKTOP.lock().unwrap_or_else(|e| e.into_inner());
    let _session = session::enter(Default::default());
    let window = Window::open(320, 200, 0xffff_ffff).expect("window");
    let hwnd = window.raw().expect("raw surface").hwnd;
    window.activate(Some("test"));
    until("the window to settle", || {
        window.wait_vsync(None);
        window.device_size().filter(|&(w, h)| w > 0 && h > 0)
    });
    drain_inputs();
    // The app: true once an input of this kind and id came. Every barrier is answered.
    let app = |kind: u32, id: u64| {
        let events = drain_inputs();
        if let Some(b) = events.iter().rfind(|e| e.kind == IN_BARRIER) {
            lapis_host::text_edit::answer(b.a as u64);
        }
        window.wait_vsync(None);
        events.iter().any(|e| (e.kind, e.id) == (kind, id)).then_some(())
    };
    // The first round also covers what the activation left behind; in the later ones nothing changes.
    for round in 1..=3 {
        // SAFETY: plain input injection at the window's middle.
        unsafe {
            let mut r: RECT = std::mem::zeroed();
            assert_ne!(GetWindowRect(hwnd as _, &mut r), 0);
            SetCursorPos((r.left + r.right) / 2, (r.top + r.bottom) / 2);
            mouse_event(MOUSEEVENTF_LEFTDOWN, 0, 0, 0, 0);
            mouse_event(MOUSEEVENTF_LEFTUP, 0, 0, 0, 0);
        }
        until("the release of the button", || app(IN_UP, 0));
        // The barrier follows the release: let it come and be answered before the key.
        for _ in 0..10 {
            app(IN_BARRIER, 0);
        }
        // SAFETY: as above.
        unsafe {
            keybd_event(VK_CONTROL as u8, 0, 0, 0);
            keybd_event(b'S', 0, 0, 0);
            keybd_event(b'S', 0, KEYEVENTF_KEYUP, 0);
            keybd_event(VK_CONTROL as u8, 0, KEYEVENTF_KEYUP, 0);
        }
        until(&format!("Ctrl+S after click {round}"), || app(IN_KEYDOWN, 's' as u64));
    }
    window.close();
}

fn corners(r: RECT) -> [i32; 4] {
    [r.left, r.top, r.right, r.bottom]
}
/// The window, its content on the screen, and its monitor: the whole and without the taskbar.
fn places(window: &Window) -> [[i32; 4]; 4] {
    let hwnd = window.raw().expect("raw surface").hwnd as _;
    // SAFETY: the window is open, and every out-parameter has its size.
    unsafe {
        let (mut outer, mut content, mut at): (RECT, RECT, POINT) = std::mem::zeroed();
        let mut monitor: MONITORINFO = std::mem::zeroed();
        monitor.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        GetWindowRect(hwnd, &mut outer);
        GetClientRect(hwnd, &mut content);
        ClientToScreen(hwnd, &mut at);
        GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut monitor);
        let content = [at.x, at.y, at.x + content.right, at.y + content.bottom];
        [corners(outer), content, corners(monitor.rcMonitor), corners(monitor.rcWork)]
    }
}
fn has_state(state: u8) {
    until(&format!("window state {state}"), || session::current().metrics().filter(|m| m.window_state == state));
}
fn has_size(w: f32, h: f32) {
    let near = |a: f32, b: f32| (a - b).abs() <= 1.;
    until(&format!("a content of {w} x {h}"), || session::current().metrics().filter(|m| near(m.width, w) && near(m.height, h)));
}

#[test]
#[ignore = "needs an interactive Windows desktop session"]
fn every_way_through_full_screen_ends_in_the_state_asked_for() {
    let _desktop = DESKTOP.lock().unwrap_or_else(|e| e.into_inner());
    for custom_title_bar in [false, true] {
        let _session = session::enter(Default::default());
        let window = Window::open_with(360, 240, 0xff1e_293b, custom_title_bar).expect("window");
        has_size(360., 240.);
        let go = |state| {
            assert!(window.set_state(state));
            has_state(state);
            places(&window)
        };
        assert!(window.resize(440, 300));
        has_size(440., 300.);
        let normal = places(&window);
        let maximized = go(1);
        assert_eq!(go(0), normal);
        for (way, end) in [(&[1, 3][..], 1), (&[1, 3], 0), (&[3], 1), (&[3], 0), (&[2, 3], 0), (&[2, 3], 1), (&[1, 2, 3], 0), (&[3, 2], 0)] {
            for &state in way {
                let now = go(state);
                if state == 3 { assert_eq!((now[0], now[1]), (now[2], now[2]), "{way:?}: full screen"); }
            }
            assert_eq!(go(end), if end == 1 { maximized } else { normal }, "{way:?}, then {end}");
            // SAFETY: the window is open.
            assert_eq!(unsafe { IsZoomed(window.raw().unwrap().hwnd as _) } != 0, end == 1, "{way:?}, then {end}");
            assert_eq!(go(0), normal, "{way:?}, {end}, then normal");
        }
        // A new size in full screen is the one the window leaves with.
        let full = go(3);
        assert!(window.resize(400, 260));
        // A message behind it has been handled: so has the size.
        // SAFETY: the window is open.
        unsafe { SendMessageW(window.raw().unwrap().hwnd as _, WM_NCHITTEST, 0, 0) };
        assert_eq!(places(&window), full);
        go(0);
        has_size(400., 260.);
        window.close();
    }
}

#[test]
#[ignore = "needs an interactive Windows desktop session"]
fn a_title_bar_of_the_program_leaves_no_frame_and_the_rim_resizes() {
    let _desktop = DESKTOP.lock().unwrap_or_else(|e| e.into_inner());
    {
        let _session = session::enter(Default::default());
        let plain = Window::open(280, 180, 0xffff_ffff).expect("window");
        has_size(280., 180.);
        let [outer, content, ..] = places(&plain);
        assert!(outer[1] < content[1] && outer[0] < content[0], "{outer:?} {content:?}");
        assert!(!plain.title_bar(TitleBar::Move) && !plain.title_bar(TitleBar::Menu));
        plain.close();
    }
    let _session = session::enter(Default::default());
    let window = Window::open_with(440, 300, 0xff1e_293b, true).expect("window");
    has_size(440., 300.);
    let [outer, content, ..] = places(&window);
    assert_eq!(outer, content);

    let scale = window.scale();
    let hit = |x: f64, y: f64| {
        let [_, content, ..] = places(&window);
        let (x, y) = (content[0] + (x * scale) as i32, content[1] + (y * scale) as i32);
        // SAFETY: the window is open.
        unsafe { SendMessageW(window.raw().unwrap().hwnd as _, WM_NCHITTEST, 0, (x as u16 as isize) | (y as u16 as isize) << 16) as u32 }
    };
    assert_eq!([hit(2., 2.), hit(120., 2.), hit(438., 150.), hit(438., 298.)], [HTTOPLEFT, HTTOP, HTRIGHT, HTBOTTOMRIGHT]);
    assert_eq!([hit(120., 16.), hit(200., 150.)], [HTCLIENT; 2]);

    assert!(window.set_state(1));
    has_state(1);
    let [_, content, _, work] = places(&window);
    assert_eq!(content, work, "a maximized window leaves the taskbar free");
    assert_eq!(hit(120., 1.), HTCLIENT, "and has no rim");

    // Two presses on the title bar at the same place.
    assert!(window.title_bar(TitleBar::Move) && window.title_bar(TitleBar::Move));
    has_state(0);
    has_size(440., 300.);
    window.close();
}
