//! The Windows kernel on a real Windows desktop session: a shown window, DIB/BitBlt
//! pixels read back with GetPixel, posted key messages drained from the
//! session, metrics published, close. Needs an interactive desktop:
//! `cargo test -p lapis-host --test windows_window -- --ignored`.
#![cfg(windows)]
use lapis_host::session;
use lapis_host::windows::{drain_inputs, Window};
use lapis_host::{IN_BARRIER, IN_KEYDOWN, IN_UP};
use std::time::{Duration, Instant};
use windows_sys::Win32::Graphics::Gdi::{GetDC, GetPixel, ReleaseDC};
use windows_sys::Win32::Foundation::RECT;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    keybd_event, mouse_event, KEYEVENTF_KEYUP, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, VK_CONTROL,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowRect, PostMessageW, SetCursorPos, WM_KEYDOWN, WM_KEYUP};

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
    let keys = until("Enter down and up", || {
        let keys: Vec<_> = drain_inputs()
            .into_iter()
            .filter(|e| e.kind == 20 || e.kind == 21)
            .map(|e| (e.kind, e.id))
            .collect();
        (keys.len() >= 2).then_some(keys)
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
