//! The development hot reload executor: lith_hot_idle and patch reception over an authenticated TCP stream. It is compiled
//! into every runtime, in a crate of its own: development programs alone name its entry point, so the linker takes it,
//! its transport and the patch memory into no other program. An App Store build is such a program.
#[cfg(any(unix, windows))]
mod receiver;
