//! The development hot reload executor: lith_hot_idle and patch reception over an authenticated TCP stream. It is compiled
//! into every runtime, in a crate of its own: development programs alone name its entry point, so the linker takes it,
//! its transport and the patch memory into no other program. An App Store build is such a program.
#[cfg(any(unix, windows))]
mod receiver;

/// The transport for the debugger. Only the generated `main` of a program built for inspection names it (the row `debugger` of the
/// manifest).
#[no_mangle]
pub extern "C" fn lith_debug_transport() {
    lith_core::dev_link::register(lith_dev_transport::link);
}
lith_macros::manifest!(r#"{"k":"debugger","symbol":"lith_debug_transport"}"#);
