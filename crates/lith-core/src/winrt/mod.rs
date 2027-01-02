//! The WinRT / COM seam of `lith bindgen winmd`, inside lith-core's `unsafe` boundary:
//!
//! - [`delegate`]: the one static 4-slot `GenericWinRtDelegate` vtable (QueryInterface / AddRef / Release / Invoke).
//!   Every WinRT callback a projection registers — `IAsyncOperation<T>.Completed`, `IAsyncAction.Completed`,
//!   `TypedEventHandler<S, A>`, `EventHandler<T>` — is an instance of it carrying its own `expected_iid` (the
//!   delegate's IID or the PIID the generator computed) and a sink that hands the two ABI words of `Invoke` to the
//!   Transport, which posts them to the program's `Port`.
//! - [`sta`]: the dedicated STA thread queue: FIFO jobs run on one thread that entered a single-threaded apartment and
//!   pumps its messages while it waits (on Windows), so `[Threading(STA)]` members  and the release of STA
//!   objects never block the JS thread.
//!
//! - [`bridge`]: the dispatcher of `lith bindgen winmd` modules. A program's `.winrt.gen.ts` tables are loaded
//!   once ([`table`]); a call names a method id and carries its Bincode-LE request ([`wire`]); the bridge activates /
//!   gets the factory / queries the handle's interface, converts the arguments and calls the vtable slot ([`call`]: the
//!   one dynamic-signature call), and converts the result (HSTRING, enums, structs, handles, `IVector` / `IMap` whole,
//!   `IReference`), completing `IAsync*` results through a [`delegate`]. [`sys`] holds combase's functions as a table so
//!   the tests run the real dispatcher against a fake combase ([`fake`], feature `winrt-fake`).
//!
//! Win32 COM (`lith bindgen winmd` over Win32Metadata): the same dispatcher performs classic COM methods —
//! `cocreate` members (`CoCreateInstance`), IUnknown-derived vtables (slots from 3, the table says which), `PWSTR`
//! arguments / results (`CoTaskMemFree`), `BOOL`, `[In] T*`, `[Optional]` pointers — on the STA queue.
//!
//! Built on Windows, and on every host for lith-core's own unit tests and feature `winrt-fake` (the refcount,
//! QueryInterface, queue and dispatch logic do not depend on the OS; `extern "system"` is the C ABI off Windows).

pub mod bridge;
pub mod call;
pub mod delegate;
#[cfg(any(test, feature = "winrt-fake"))]
pub mod fake;
pub mod own;
#[cfg(any(test, feature = "winrt-fake"))]
pub mod fake_com;
pub mod sta;
pub mod sys;
pub mod table;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod com_tests;
#[cfg(all(test, windows))]
mod real_tests;
pub mod wire;

pub use bridge::{Bridge, Done, Sink};
use parking_lot::RwLock;
use std::sync::Arc;

use std::fmt;

/// `HRESULT`: negative is failure.
pub type Hresult = i32;
pub const S_OK: Hresult = 0;
pub const E_NOINTERFACE: Hresult = 0x8000_4002_u32 as i32;
pub const E_POINTER: Hresult = 0x8000_4003_u32 as i32;
pub const E_FAIL: Hresult = 0x8000_4005_u32 as i32;
pub const E_ACCESSDENIED: Hresult = 0x8007_0005_u32 as i32;
pub const REGDB_E_CLASSNOTREG: Hresult = 0x8004_0154_u32 as i32;
/// `HRESULT_FROM_WIN32(ERROR_CANCELLED)`: the user cancelled (an `IAsync*` picker, a Common Item Dialog's `Show`).
pub const HRESULT_ERROR_CANCELLED: Hresult = 0x8007_04c7_u32 as i32;

static BRIDGE: RwLock<Option<Arc<Bridge>>> = RwLock::new(None);

/// Installs the process dispatcher over `api` (the fake combase of the tests; on Windows the first use installs the
/// system one).
pub fn install(api: sys::Api) -> Arc<Bridge> {
    let b = Bridge::new(api);
    *BRIDGE.write() = Some(b.clone());
    b
}

/// The process dispatcher, or why there is none.
pub fn current() -> Result<Arc<Bridge>, wire::Fail> {
    if let Some(b) = BRIDGE.read().clone() {
        return Ok(b);
    }
    #[cfg(windows)]
    {
        let mut slot = BRIDGE.write();
        Ok(slot.get_or_insert_with(|| Bridge::new(sys::SYSTEM)).clone())
    }
    #[cfg(not(windows))]
    Err(wire::Fail::new("UNSUPPORTED_OS", "no WinRT dispatcher in this process (WinRT is Windows-only)"))
}

/// Adds a dispatch table (the JSON text `WinRtTransport` builds from a `.winrt.gen.ts` module).
pub fn load(table: &str) -> Result<(), String> {
    current().and_then(|b| b.load(table)).map_err(|f| f.message)
}

/// A synchronous call on the calling thread: the reply envelope.
pub fn call(method: &str, request: &[u8]) -> Vec<u8> {
    match current() {
        Ok(b) => b.call(method, request),
        Err(f) => wire::envelope_err(&f),
    }
}

/// An asynchronous call as issued: the objects its request names are held from here until it is answered, so a handle may
/// be closed at once. Issue it on the thread the program closes handles on, and [`Issued::run`] it anywhere.
pub struct Issued(Result<bridge::Call, wire::Fail>);
impl Issued {
    /// Performs the call on the calling thread, or on the STA queue; `done` gets the reply envelope.
    pub fn run(self, done: Done) {
        match self.0 {
            Ok(call) => call.run(done),
            Err(f) => done(wire::envelope_err(&f)),
        }
    }
}

/// A member call (on the STA queue when `main`; answered when the operation completes for an `IAsync*` result).
pub fn issue(method: String, request: Vec<u8>, main: bool) -> Issued {
    Issued(current().map(|b| b.issue(method, request, main)))
}

/// An execBatch program (one STA hop when `main`).
pub fn issue_batch(program: Vec<u8>, main: bool) -> Issued {
    Issued(current().map(|b| b.issue_batch(program, main)))
}

/// Issues and runs a call on the calling thread.
pub fn call_async(method: String, request: Vec<u8>, main: bool, done: Done) { issue(method, request, main).run(done) }

/// Issues and runs an execBatch program on the calling thread.
pub fn batch(program: Vec<u8>, main: bool, done: Done) { issue_batch(program, main).run(done) }

/// Closes a handle (`Bridge::release`; its object is released on the STA queue when `main`).
pub fn release(handle: u64, main: bool) {
    if let Ok(b) = current() {
        b.release(handle, main);
    }
}

/// Where the event-handler calls registered by calls of this thread go.
pub fn set_sink(sink: Arc<dyn Sink>) {
    if let Ok(b) = current() {
        b.set_sink(sink);
    }
}

/// Stops forwarding to `sink`.
pub fn clear_sink(sink: &Arc<dyn Sink>) {
    if let Ok(b) = current() {
        b.clear_sink(sink);
    }
}

/// A COM `GUID` in its in-memory layout (Data1..Data3 native-endian, Data4 bytes).
#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Guid {
    pub data1: u32,
    pub data2: u16,
    pub data3: u16,
    pub data4: [u8; 8],
}

impl Guid {
    /// The GUID whose canonical spelling is the hex digits of `u`, most significant first.
    pub const fn from_u128(u: u128) -> Self {
        let b = u.to_be_bytes();
        Self {
            data1: u32::from_be_bytes([b[0], b[1], b[2], b[3]]),
            data2: u16::from_be_bytes([b[4], b[5]]),
            data3: u16::from_be_bytes([b[6], b[7]]),
            data4: [b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]],
        }
    }

    /// Parses `{xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx}` (braces optional, any case) — the spelling of the
    /// `.winrt.gen.ts` dispatch table.
    pub fn parse(s: &str) -> Option<Self> {
        let s = s.strip_prefix('{').and_then(|x| x.strip_suffix('}')).unwrap_or(s);
        let parts: Vec<&str> = s.split('-').collect();
        let widths = [8, 4, 4, 4, 12];
        if parts.len() != 5 || parts.iter().zip(widths).any(|(p, w)| p.len() != w || !p.bytes().all(|c| c.is_ascii_hexdigit())) {
            return None;
        }
        u128::from_str_radix(&parts.concat(), 16).ok().map(Self::from_u128)
    }
}

impl fmt::Display for Guid {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let d = &self.data4;
        write!(f, "{{{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}}}",
            self.data1, self.data2, self.data3, d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7])
    }
}

/// `IUnknown`.
pub const IID_IUNKNOWN: Guid = Guid::from_u128(0x00000000_0000_0000_c000_000000000046);
/// `IAgileObject`: the delegate may be called from any apartment (the thread pool that completes an async operation),
/// so COM does not marshal it.
pub const IID_IAGILE_OBJECT: Guid = Guid::from_u128(0x94ea2b94_e9cc_49e0_c0ff_ee64ca8f5b90);

/// COM objects start with a single owning reference. Only the last release
/// needs to acquire the preceding writes before destroying the object.
#[repr(transparent)]
pub(crate) struct RefCount(std::sync::atomic::AtomicU32);

impl RefCount {
    pub(crate) fn new() -> Self { Self(std::sync::atomic::AtomicU32::new(1)) }

    pub(crate) fn retain(&self) -> u32 {
        self.0.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1
    }

    pub(crate) fn release(&self) -> u32 {
        use std::sync::atomic::{fence, Ordering};
        let left = self.0.fetch_sub(1, Ordering::Release) - 1;
        if left == 0 { fence(Ordering::Acquire); }
        left
    }
}
