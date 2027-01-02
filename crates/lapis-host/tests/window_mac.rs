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
            "custom buttons=3 left>50=1 height>20=1",
            "resize 1 420x300 top=1",
            "zoom 1:1 restore 1:0",
            "mini 3 pre=3 post=1 state=2",
            "full 3 mid=3 post=1 area=0,0",
            "exit-zoom 3 pre=3 post=1 state=1 left>50=1",
            "fail-full 0",
            "titlebar menu=0 move=1 dragged=1 dbl=zoom,zoom,miniaturize",
            "probe-visible 0",
        ]);
        println!("window_mac: ok");
    }
}
