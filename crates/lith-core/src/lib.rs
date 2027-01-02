//! lith-core: the shared `unsafe` boundary layer.
//!
//! - [`kernel`] (feature `rt`, on by default): the Native AOT runtime backend (bound to `lith-abi`).
//! - [`exec`] (feature `tokio`): the shared Tokio runtime (used by `lith` and `lith-io`).
//! - [`process`] (feature `process`, Unix): POSIX calls for child processes and signals (kill, fd mapping and setsid, signal handlers), for lith-io's child processes.
//! - [`process_table`] (feature `process`, Unix): the process table (parent, process group, start time), for lith-io's process trees.
//! - [`pty`] (feature `process`, Unix): pseudo-terminal system calls.
//! - [`winproc`] (feature `process`, Windows; decision logic unit tested on every host): lith-io's child process handle table, `TerminateProcess` / console control events.
//! - [`embed`] (feature `embed`): embedding entries lith_post / lith_request_exit / lith_reference_* for native hosts (enabled through `lith`'s feature `embed`).
//! - `lith-core-napi` (feature `napi`, Unix / Windows): the Node-API runtime, versions 1 to 10 (156 symbols: 145 `napi_*` + 11 `node_api_*`; `.node` addons run in the native isolate).
//! - [`com`] (feature `ffi`): `winrt` and `wincom` of `lith:ffi`, the objects of Windows.
//! LLVM is used through FFI, so there is no libLLVM wrapper here. The hot reload execution side is in lith-runtime (`isolate/hot_reload.rs`).

#[cfg(feature = "embed")]
pub mod embed;
#[cfg(feature = "tokio")]
pub mod exec;
#[cfg(feature = "rt")]
pub mod kernel;
#[cfg(all(feature = "process", unix))]
pub mod process;
#[cfg(all(feature = "process", unix))]
pub mod process_table;
#[cfg(feature = "process")]
pub mod password;
#[cfg(all(feature = "process", unix))]
pub mod pty;
#[cfg(all(feature = "process", windows))]
#[path = "process_win.rs"]
pub mod process;

// Windows process control for lith-io (kill / alive / onSignal); the decisions are tested on every host.
#[cfg(any(all(feature = "process", windows), test))]
pub mod winproc;
pub mod assets;
// The one SharedArrayBuffer byte-access contract (lith-core's SharedBytes and the runtime's shared buffers).
pub mod shared_memory;
// The SharedArrayBuffer protocols shared with TS (schemas, slot ring, seqlock mirror).
pub mod sab;
pub mod hot_hook;
pub mod words;
// Only the hot receiver and the inspector reach executable patch memory, so no other program links it, an App Store build
// included.
#[cfg(any(unix, windows))]
pub mod jit_exec;

pub mod platform;
pub mod json;
pub mod cbor;
pub mod dev_link;
// the Bincode-LE reader / writer and reply envelope of the WinRT dispatcher.
pub mod bincode;
#[cfg(any(windows, test, feature = "ffi"))]
mod wire_meta;
// the callback sinks of the bindgen bridges, one for each thread that listens
#[cfg(any(feature = "rt", feature = "tokio"))]
pub mod reply;
pub mod event_source;
#[cfg(any(test, feature = "jni-fake"))]
pub mod fake_support;
// `jni` of `lith:ffi` and the JNI function-table wrappers (`sys`, `vm`, `member`, `value`, `callback`).
pub mod jni;
#[cfg(feature = "ffi")]
pub mod com;
#[cfg(feature = "ffi")]
pub mod objc;
#[cfg(feature = "rt")]
pub mod called;
#[cfg(feature = "rt")]
mod seat;

#[cfg(any(feature = "rt", feature = "embed"))]
mod post;
#[cfg(any(feature = "rt", feature = "embed"))]
pub use post::lith_post;

pub mod mem_probe;
pub mod secret;
