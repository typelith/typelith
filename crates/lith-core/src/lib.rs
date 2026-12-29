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
//! - [`winrt`] (Windows; unit tests built on every host): the WinRT / COM seam of `lith bindgen winmd`: the one static 4-slot
//!   `GenericWinRtDelegate` vtable and a dedicated STA thread queue, a dispatcher (`lith:native:winrt` calls vtable slots through it by the `.winrt.gen.ts` dispatch table), which also calls classic COM (`CoCreateInstance`, `PWSTR` / `CoTaskMemFree`).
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
#[cfg(any(windows, test, feature = "winrt-fake"))]
pub mod winrt;
// Windows process control for lith-io (kill / alive / onSignal); the decisions are tested on every host.
#[cfg(any(all(feature = "process", windows), test))]
pub mod winproc;
pub mod assets;
// The one SharedArrayBuffer byte-access contract (lith-core's SharedBytes and the runtime's shared buffers).
pub mod shared_memory;
// The SharedArrayBuffer protocols shared with TS (schemas, slot ring, seqlock mirror).
pub mod sab;
pub mod hot_hook;
// App Store device builds must not include executable patch memory.
#[cfg(all(any(unix, windows), any(feature = "hot", feature = "inspect", test)))]
pub mod jit_exec;

pub mod platform;
pub mod json;
// the Bincode-LE reader / writer and reply envelope the JNI and WinRT dispatchers share.
pub mod bincode;
mod wire_meta;
// the callback sinks of the bindgen bridges, one for each thread that listens
#[cfg(any(feature = "rt", feature = "tokio"))]
pub mod reply;
// the dispatcher of `lith bindgen swift` modules (no Apple framework symbol: the C entries are found by name).
#[cfg(target_os = "macos")]
pub mod swift;
pub mod event_source;
#[cfg(any(test, feature = "jni-fake", feature = "winrt-fake"))]
pub mod fake_support;
// the Android JNI bridge of `lith bindgen android` (compiled everywhere; tested against a fake env).
pub mod jni;

// The native embed API accepts immediate, byte and detached payloads. Only
// detached handles cross the managed compiler ABI.
#[cfg(any(feature = "rt", feature = "embed"))]
extern "C" {
    pub fn lith_post(reference: *mut lith_abi::IsolateReference, message: lith_abi::Message);
}

#[cfg(any(feature = "inspect", feature = "hot"))]
pub mod inspect;

// Hot and inspector use the same authenticated transport.
#[cfg(any(feature = "inspect", feature = "hot"))]
pub mod dev_transport;
#[cfg(any(feature = "inspect", feature = "hot"))]
pub mod dev_cbor;
#[cfg(feature = "inspect")]
pub mod mem_probe;
