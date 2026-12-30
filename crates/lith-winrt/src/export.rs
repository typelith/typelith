//! `lith:native:winrt` (feature `native`). Every call answers with a `lith bindgen` reply envelope (runtime/transport.ts:
//! u8 0 + result, or u8 1 + str code + str message), so the promises never reject: a failing HRESULT is a PlatformError of
//! the generated module. Event-handler calls reach the program through a [`WinRtListener`]'s Port, open only while the TS
//! side has live callbacks (so the program can exit).
use lith::__native::StaticCompletion;
use lith::{Promise, Scope, SysError};
use lith_core::winrt;

lith::native_module!(name = "winrt", owner = "@typelith/bindgen-windows");

/// Runs an issued call off the JS thread: its reply envelope.
async fn answered(call: winrt::Issued) -> lith::Result<Vec<u8>> {
    let (reply, done) = lith_core::reply::channel("winrt: the call was dropped before it answered");
    call.run(done);
    Ok(reply.await)
}

/// The process WinRT dispatcher (lith-core).
#[lith::class]
#[repr(C)]
pub struct WinRt {}

#[lith::methods]
impl WinRt {
    /// Adds one dispatch table (the JSON `WinRtTransport` builds from a `.winrt.gen.ts` module).
    pub fn load(table: String) -> Result<(), SysError> {
        winrt::load(&table).map_err(|m| SysError::new("EWINRT", "winrt", m))
    }

    /// A synchronous call on the calling (JS) thread: the reply envelope.
    pub fn call(method: String, request: Vec<u8>) -> Vec<u8> {
        winrt::call(&method, &request)
    }

    /// A call completed later: on the STA queue when `main`, when the operation completes for an `IAsync*` result.
    pub fn call_async(scope: &mut Scope<'_>, method: String, request: Vec<u8>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        // issued here, on the JS thread, so a close that follows does not take the objects of the call away
        let call = winrt::issue(method, request, main);
        completion.scalar(scope, answered(call))
    }

    /// An execBatch program (one STA hop when `main`).
    pub fn batch(scope: &mut Scope<'_>, program: Vec<u8>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        let call = winrt::issue_batch(program, main);
        completion.scalar(scope, answered(call))
    }

    /// Releases the object behind a handle (in the STA when `main`).
    pub fn release(handle: u64, main: bool) {
        winrt::release(handle, main);
    }
}

lith_core::port_listener!(WinRtCallback, WinRtListener, winrt::set_sink, winrt::clear_sink);
