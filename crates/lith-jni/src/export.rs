//! `lith:native:jni` (feature `native`). Every call answers with a `lith bindgen` reply envelope (runtime/transport.ts:
//! u8 0 + result, or u8 1 + str code + str message), so the promises never reject: a Java exception is a PlatformError of
//! the generated module. Listener callbacks reach the program through a [`JniListener`]'s Port, open only while the TS side
//! has live callbacks (so the program can exit).
use lith::__native::StaticCompletion;
use lith::{Promise, Scope, SysError};
use lith_core::jni;

lith::native_module!(name = "jni", owner = "@typelith/bindgen-android");

fn failure(message: String) -> SysError {
    SysError::new("EJNI", "jni", message)
}

/// Runs an issued call off the JS thread: its reply envelope.
async fn answered(call: jni::Issued) -> lith::Result<Vec<u8>> {
    let (reply, done) = lith_core::reply::channel("JNI callback dropped");
    call.run(done);
    Ok(reply.await)
}

/// The process JNI bridge (lith-core, installed by the firmware's JNI_OnLoad).
#[lith::class]
#[repr(C)]
pub struct Jni {}

#[lith::methods]
impl Jni {
    /// Adds one `.gen.jni.json` table (the text the `<name>.jni.gen.ts` module exports).
    pub fn load(table: String) -> Result<(), SysError> {
        jni::load(&table).map_err(failure)
    }

    /// A synchronous call on the calling (JS) thread: the reply envelope.
    pub fn call(method: String, request: Vec<u8>) -> Vec<u8> {
        jni::call(&method, &request)
    }

    /// A call completed later: on the main Looper when `main`, when the continuation resumes for a Kotlin suspend method.
    pub fn call_async(scope: &mut Scope<'_>, method: String, request: Vec<u8>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        // issued here, on the JS thread, so a close that follows does not take the objects of the call away
        let call = jni::issue(method, request, main);
        completion.scalar(scope, answered(call))
    }

    /// An execBatch program (one local frame; one main-thread hop when `main`).
    pub fn batch(scope: &mut Scope<'_>, program: Vec<u8>, main: bool, completion: StaticCompletion) -> lith::Result<Promise<Vec<u8>>> {
        let call = jni::issue_batch(program, main);
        completion.scalar(scope, answered(call))
    }

    /// Drops the GlobalRef behind a handle.
    pub fn release(handle: u64) {
        jni::release(handle);
    }
}

lith_core::port_listener!(JniCallback, JniListener, jni::set_sink, jni::clear_sink);
