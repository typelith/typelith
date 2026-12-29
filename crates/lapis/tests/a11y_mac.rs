//! Automatic verification of the AccessKit macOS adapter (needs no display and no accessibility permission). harness = false: the adapter (`accesskit_macos::Adapter`)
//! can only be created on the process main thread, not on libtest's test threads. No window is opened, so screen frames are not read. Other platforms have no such adapter and report not-run to the gate.
fn main() {
    #[cfg(not(target_os = "macos"))]
    println!("test a11y_mac ... ignored, requires macOS");
    #[cfg(target_os = "macos")]
    {
        use lapis_host::{a11y, apple_window, session};
        let other = std::sync::Arc::new(session::WindowHostEndpoint::default());
        // Keep another native view alive across attach, delivery, press and
        // detach. Its input and adapter must survive retirement of the first.
        session::with(&other, || {
            other.take_frame_request();
            assert_eq!(apple_window::a11y_selftest(0), "first 1 AXGroup\n");
            // The tree is built in a frame, and a window at rest has none unless the first query asks for one.
            assert!(other.take_frame_request(), "the first query asked for no frame");
            // No host was registered when it asked, as when a screen reader is already running at startup.
            assert!(lapis::a11y::host().wanted(), "a query before the host registered was lost");
            apple_window::push_input(17, 41, 1, 2., 3.);
            assert!(a11y::attached());
        });
        assert!(!a11y::attached());
        let log = lapis::a11y::mac_selftest();
        assert!(!a11y::attached());
        session::with(&other, || {
            assert!(a11y::attached());
            let inputs = apple_window::drain_inputs();
            assert_eq!(inputs.len(), 1);
            assert_eq!((inputs[0].kind, inputs[0].id), (17, 41));
            assert_eq!(apple_window::a11y_selftest(2), "detached\n");
            assert!(!a11y::attached());
        });
        let has = |line: &str| assert!(log.lines().any(|l| l.trim_start() == line), "missing {line:?} in:\n{log}");
        // The first query activates the adapter: first a placeholder tree (window root only); the host receives the activation and asks the UI thread for a full update
        has("first 1 AXGroup");
        has("wanted true");
        has("need_full true");
        // Read back after pushing the full tree: roles, names, values
        has("AXButton title=保存 value=");
        has("AXCheckBox title=自动保存 value=0");
        has("AXStaticText title= value=已保存 0 次");
        // VO-Space: ActionHandler only enqueues on the main thread, into the platform input queue as kind 22 (Click = action code 0)
        has("press 1");
        has("input 22 target button code 0");
        has("focused AXButton 保存");
        has("detached");
        println!("a11y_mac: ok\n{log}");
    }
}
