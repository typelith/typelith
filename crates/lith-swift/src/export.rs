//! `lith:native:swift` (feature `native`). Every call answers with a framed `lith bindgen` reply envelope
//! (lith-core swift.rs), so the promises never reject: a thrown Swift error is a PlatformError of the generated module.
use lith::__native::StaticCompletion;
use lith::{Promise, Scope, SysError};
use lith_core::swift;

lith::native_module!(name = "swift", owner = "@typelith/bindgen-darwin");

/// The process Swift dispatcher (lith-core).
#[lith::class]
#[repr(C)]
pub struct Swift {}

#[lith::methods]
impl Swift {
    /// Finds the C entries of a generated module.
    pub fn load(module: String) -> Result<(), SysError> {
        swift::load(&module).map_err(|m| SysError::new("ESWIFT", "swift", m))
    }

    /// The calling thread's tag, the upper half of its callback ids.
    pub fn tag() -> f64 {
        f64::from(swift::thread_tag())
    }

    /// A synchronous call on the calling (JS) thread: the reply envelope.
    pub fn call(method: String, request: Vec<u8>) -> Vec<u8> {
        swift::call(&method, &request)
    }

    /// A call completed later: on the main actor when `main`.
    pub fn call_async(scope: &mut Scope<'_>, method: String, request: Vec<u8>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        let (reply, done) = lith_core::reply::channel("swift: the call was dropped before it answered");
        swift::call_async(&method, &request, main, done);
        completion.scalar(scope, async move { Ok(reply.await) })
    }

    /// An execBatch program (one main actor hop when `main`).
    pub fn batch(scope: &mut Scope<'_>, program: Vec<u8>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        let (reply, done) = lith_core::reply::channel("swift: the batch was dropped before it answered");
        swift::batch(&program, main, done);
        completion.scalar(scope, async move { Ok(reply.await) })
    }

    /// Releases the object behind a handle.
    pub fn release(handle: u64, main: bool) {
        swift::release(handle, main);
    }
}

lith_core::port_listener!(SwiftCallback, SwiftListener, swift::set_sink, swift::clear_sink);
