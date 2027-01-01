//! The generic Android JNI bridge of `lith bindgen android`. A program's `<Module>.gen.jni.json` tables
//! (jni-emit.ts) are loaded once; a call names a method id and carries its Bincode-LE arguments, and [`bridge::Bridge`]
//! performs it by the table's call kind and conversions, caching class GlobalRefs (through the app class loader) and
//! method / field ids. Callbacks — Java listeners, the main-Looper hop and Kotlin `suspend` continuations — come back
//! through the one firmware class `lith.lapis.LithProxy` (a `java.lang.reflect.Proxy` InvocationHandler) whose natives
//! are registered here. lapis-host's `JNI_OnLoad` hands the JavaVM to [`install`].
//!
//! Compiled on every target (no NDK dependency: the JNI function tables are plain structs of function pointers), so the
//! dispatcher is tested on a host against a fake env (`fake`, feature `jni-fake` or tests).
pub mod bridge;
pub mod sys;
pub mod table;
pub mod wire;
#[cfg(any(test, feature = "jni-fake"))]
pub mod fake;
#[cfg(test)]
mod tests;

pub use bridge::{Bridge, Done, Sink};
use bridge::Call;
use parking_lot::RwLock;
use std::sync::Arc;
use sys::{jclass, jobject, jobjectArray, Env, JNIEnv, JNINativeMethod, JavaVM, Vm};
use wire::{envelope_err, Fail};

static BRIDGE: RwLock<Option<Arc<Bridge>>> = RwLock::new(None);

/// Sets the process bridge up from `JNI_OnLoad` (a Java thread whose class loader sees the app's classes): resolves the
/// firmware class and registers its natives. An app without the firmware class gets no bridge (calls then answer
/// UNSUPPORTED_OS).
///
/// # Safety
/// `vm` is the process JavaVM and `env` a live JNIEnv of the calling thread.
pub unsafe fn install(vm: *mut JavaVM, env: *mut JNIEnv) -> Result<(), String> {
    // SAFETY: caller guarantees `vm` is the process `JavaVM` and `env` is a live `JNIEnv` of this thread.
    let (v, e) = unsafe { (Vm::from_raw(vm), Env::from_raw(env)) };
    let b = Bridge::new(v, e).map_err(|f| f.message)?;
    *BRIDGE.write() = Some(Arc::new(b));
    Ok(())
}

/// Forgets the bridge (tests reinstall a fresh one per fake VM).
pub fn uninstall() {
    *BRIDGE.write() = None;
}

pub fn current() -> Option<Arc<Bridge>> {
    BRIDGE.read().clone()
}

struct Attached(Vm);
impl Drop for Attached {
    fn drop(&mut self) {
        self.0.detach();
    }
}
thread_local! {
    static ATTACHED: std::cell::RefCell<Option<Attached>> = const { std::cell::RefCell::new(None) };
}

/// The calling thread's env: attached on first use and detached when the thread exits.
fn env_of(vm: Vm) -> Result<Env, Fail> {
    if let Some(e) = vm.get_env() {
        return Ok(e);
    }
    let e = vm.attach().ok_or_else(|| Fail::internal("AttachCurrentThread failed"))?;
    ATTACHED.with(|a| *a.borrow_mut() = Some(Attached(vm)));
    Ok(e)
}

fn unavailable() -> Fail {
    Fail::new("UNSUPPORTED_OS", "no Android JNI bridge in this process (the firmware's JNI_OnLoad did not install one)")
}

/// The bridge and the calling thread's env, or why there is none.
fn target() -> Result<(Arc<Bridge>, Env), Fail> {
    let b = current().ok_or_else(unavailable)?;
    let env = env_of(b.vm)?;
    Ok((b, env))
}

/// Adds a `.gen.jni.json` table.
pub fn load(table: &str) -> Result<(), String> {
    match current() {
        Some(b) => b.load(table),
        None => Err(unavailable().message),
    }
}

/// Where the listener callbacks registered by calls of this thread go.
pub fn set_sink(sink: Arc<dyn Sink>) {
    if let Some(b) = current() {
        b.set_sink(sink);
    }
}

/// A synchronous call on the calling thread: the reply envelope.
pub fn call(method: &str, request: &[u8]) -> Vec<u8> {
    match target() {
        Ok((b, env)) => b.call(env, method, request),
        Err(e) => envelope_err(&e),
    }
}

/// An asynchronous call as issued: the objects its request names are held from here until it is answered, so a handle may
/// be closed at once. Issue it on the thread the program closes handles on, and [`Issued::run`] it anywhere.
pub struct Issued(Result<Call, Fail>);
impl Issued {
    /// Performs the call on the calling thread, or on the main Looper; `done` gets the reply envelope.
    pub fn run(self, done: Done) {
        match self.0.and_then(|call| Ok((env_of(call.vm())?, call))) {
            Ok((env, call)) => call.run(env, done),
            Err(e) => done(envelope_err(&e)),
        }
    }
}

/// A method call (on the main Looper when `main`; answered when the continuation resumes for `suspend`).
pub fn issue(method: String, request: Vec<u8>, main: bool) -> Issued {
    Issued(current().ok_or_else(unavailable).map(|b| Call::method(b, method, request, main)))
}

/// An execBatch program.
pub fn issue_batch(program: Vec<u8>, main: bool) -> Issued {
    Issued(current().ok_or_else(unavailable).map(|b| Call::batch(b, program, main)))
}

/// Issues and runs a call on the calling thread.
pub fn call_async(method: String, request: Vec<u8>, main: bool, done: Done) {
    issue(method, request, main).run(done)
}

/// Issues and runs an execBatch program on the calling thread.
pub fn batch(program: Vec<u8>, main: bool, done: Done) {
    issue_batch(program, main).run(done)
}

/// Runs `f` on the Android main (UI) thread through the bridge's main-Looper hop (`Handler.post` of a `LithProxy`
/// Runnable), from any thread: the kernel's accessibility adapter delivers tree changes this way. False
/// when there is no bridge or no env for the calling thread (`f` is dropped).
pub fn on_main(f: Box<dyn FnOnce(Env) + Send>) -> bool {
    match target() {
        Ok((b, env)) => {
            b.run_on_main(env, f);
            true
        }
        Err(_) => false,
    }
}

/// Gives a class of the application its natives, from any thread. False without the bridge or the class.
///
/// # Safety
/// Each function must have the JNI ABI of its descriptor.
pub unsafe fn register(class: &str, methods: &[JNINativeMethod]) -> bool {
    let Ok((b, env)) = target() else { return false };
    // SAFETY: caller guarantees the native table matches `class`'s descriptors; `c` is a global class ref of the bridge.
    b.class(env, class).is_ok_and(|c| unsafe { env.register_natives(c, methods) } && env.take_exception().is_none())
}

/// Closes a handle (`Bridge::release`).
pub fn release(handle: u64) {
    if let Some(b) = current() {
        b.release(handle)
    }
}

/// The natives of `lith.lapis.LithProxy` (LithProxy.java).
pub(crate) mod natives {
    use super::*;
    use std::ffi::c_void;
    use sys::native_method;

    fn each(env: *mut JNIEnv, f: impl FnOnce(&Bridge, Env)) {
        if let Some(b) = current() {
            // SAFETY: JNI passes every registered native the live `JNIEnv*` of the calling Java thread.
            f(&b, unsafe { Env::from_raw(env) })
        }
    }
    extern "system" fn invoke(env: *mut JNIEnv, _: jclass, id: i64, args: jobjectArray) {
        each(env, |b, e| b.on_invoke(e, id as u64, args))
    }
    extern "system" fn run(env: *mut JNIEnv, _: jclass, token: i64) {
        each(env, |b, e| b.on_run(e, token as u64))
    }
    extern "system" fn resume(env: *mut JNIEnv, _: jclass, token: i64, result: jobject) {
        each(env, |b, e| b.on_resume(e, token as u64, result))
    }
    extern "system" fn dropped(_: *mut JNIEnv, _: jclass, kind: i32, id: i64) {
        if let Some(b) = current() {
            b.on_drop(kind, id as u64)
        }
    }

    pub(crate) fn table() -> [JNINativeMethod; 4] {
        [
            native_method(c"nativeInvoke", c"(J[Ljava/lang/Object;)V", invoke as *mut c_void),
            native_method(c"nativeRun", c"(J)V", run as *mut c_void),
            native_method(c"nativeResume", c"(JLjava/lang/Object;)V", resume as *mut c_void),
            native_method(c"nativeDrop", c"(IJ)V", dropped as *mut c_void),
        ]
    }
}

/// Stops forwarding to `sink`, and forgets the callbacks registered for it.
pub fn clear_sink(sink: &Arc<dyn Sink>) {
    if let Some(bridge) = current() {
        bridge.clear_sink(sink);
    }
}
