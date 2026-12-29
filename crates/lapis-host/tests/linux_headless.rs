//! Headless path: without a display the kernel refuses to open a
//! window (Lapis then renders offscreen), and a missing compositor or
//! libwayland-client is an error, never a crash. One test: it owns the env.
#![cfg(target_os = "linux")]
use lapis_host::linux::Window;

#[test]
fn no_display_and_missing_compositor_are_errors() {
    for k in ["LITH_LINUX_DISPLAY", "WAYLAND_DISPLAY", "DISPLAY"] {
        std::env::remove_var(k);
    }
    let e = Window::open(64, 48, 0).err().expect("no display");
    assert!(e.contains("no display"), "{e}");
    assert_eq!(Window::open(0, 48, 0).err(), Some("invalid window size"));

    std::env::set_var("XDG_RUNTIME_DIR", std::env::temp_dir());
    std::env::set_var("WAYLAND_DISPLAY", "lith-mp4a-no-such-compositor");
    let e = Window::open(64, 48, 0).err().expect("no compositor");
    assert!(e.contains("Wayland"), "{e}");

    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", ":7919");
    let e = Window::open(64, 48, 0).err().expect("no X server");
    assert!(e.contains("X server"), "{e}");

    std::env::set_var("LITH_LINUX_DISPLAY", "mir");
    assert!(Window::open(64, 48, 0).is_err());
}
