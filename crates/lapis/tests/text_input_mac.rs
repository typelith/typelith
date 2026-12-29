//! AppKit requires the process Main thread even for a detached NSView.
fn main() {
    #[cfg(not(target_os = "macos"))]
    println!("test text_input_mac ... ignored, requires macOS");
    #[cfg(target_os = "macos")]
    {
        use lapis_host::{session, text_edit};
        let first = session::current();
        let other = std::sync::Arc::new(session::WindowHostEndpoint::default());
        let slot = text_edit::LithEditSlot { visible: 1, group: 42, ..Default::default() };
        assert!(text_edit::publish_slot(slot));
        session::with(&other, || {
            assert_eq!(text_edit::slot(), Default::default());
            lapis::bindings::managed::mac_text_protocol();
            if std::env::var_os("LAPIS_EDITABLE_WINDOW").is_some() { lapis::bindings::managed::mac_editable_window(); }
            assert_eq!(session::current().id, other.id);
        });
        assert_eq!(session::current().id, first.id);
        assert_eq!(text_edit::slot().group, 42);
    }
}
