//! OS primitives: what std does not cover (pages, stack bounds, local time) and thin wrappers over std (threads, clocks,
//! console, entropy, address waits).
//!
//! This layer owns no isolate, GC, scheduler or process policy. Errors retain the
//! native errno / Win32 code (BCrypt failures retain their NTSTATUS bit pattern).
//! Waiting is process-private; all addresses and handles belong to this process.

pub mod entropy;
pub mod io;
pub use lith_core::platform::{image, memory, stack, Error, Result};
pub mod thread;
pub mod time;
pub mod wait;
#[cfg(any(windows, test))]
mod zone;

#[cfg(not(all(
    target_pointer_width = "64",
    any(target_os = "linux", target_os = "android", target_os = "macos", target_os = "ios", target_os = "windows")
)))]
compile_error!("lith-runtime platform requires 64-bit Linux, Android, macOS, iOS or Windows");
