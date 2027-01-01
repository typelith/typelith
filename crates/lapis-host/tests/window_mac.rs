//! AppKit on the process main thread, with a window that never appears.
fn main() {
    #[cfg(not(target_os = "macos"))]
    println!("test window_mac ... ignored, requires macOS");
    #[cfg(target_os = "macos")]
    {
        let log = lapis_host::apple_window::window_selftest();
        assert_eq!(log.lines().collect::<Vec<_>>(), [
            "empty",
            "title 会话 ✨",
            "menu 会话 ✨",
            "attention 1",
            "front 1",
            "front attention 1",
            "mounted 0 0 会话 ✨",
            "retiring 0 0",
            "visible 0",
        ]);
        println!("window_mac: ok");
    }
}
