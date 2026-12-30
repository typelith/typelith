//! The dispatcher of `lith bindgen swift` modules. A program's generated `.gen.swift` files are compiled into
//! it by the driver, each with the C entries `lith_bindgen_<Module>_*` that `swift-emit.ts` documents; they are found
//! here by name, so liblith.a needs no Apple framework and no generated symbol.
//!
//! What crosses to TypeScript is one buffer (packages/bindgen-darwin frames it the same way): u32 attachment count, then
//! u64 length + bytes for each attachment, then the Bincode-LE body.
use crate::bincode::{envelope_err, envelope_ok, Fail, Reader, Writer};
use crate::event_source::Sink;
use parking_lot::Mutex;
use std::ffi::{c_void, CString};
use std::sync::Arc;

/// Completes a call with its framed reply envelope.
pub type Done = Box<dyn FnOnce(Vec<u8>) + Send>;

type ReplyFn = extern "C" fn(*mut c_void, *const u8, usize, *const *const u8, *const usize, usize);
type InvokeFn = extern "C" fn(u64, *const u8, usize, *const *const u8, *const usize, usize, bool, *mut c_void, ReplyFn);
type DropFn = extern "C" fn(u64);
type Install = unsafe extern "C" fn(InvokeFn, DropFn);
type Call = unsafe extern "C" fn(*const libc::c_char, *const u8, usize, *const *const u8, *const usize, usize, ReplyFn, *mut c_void);
type CallAsync = unsafe extern "C" fn(*const libc::c_char, *const u8, usize, *const *const u8, *const usize, usize, bool, ReplyFn, *mut c_void);
type Batch = unsafe extern "C" fn(*const u8, usize, *const *const u8, *const usize, usize, bool, ReplyFn, *mut c_void);
type Release = unsafe extern "C" fn(u64, bool, ReplyFn, *mut c_void);

#[derive(Clone, Copy)]
struct Module { call: Call, call_async: CallAsync, batch: Batch, release: Release }

static MODULES: Mutex<Vec<(String, Module)>> = Mutex::new(Vec::new());

/// The address of the global symbol `name` of the loaded images.
fn symbol(name: &str) -> Result<*mut c_void, Fail> {
    let c = CString::new(name).map_err(|_| Fail::internal("swift: a name holds a zero byte"))?;
    // SAFETY: a NUL-terminated name; RTLD_DEFAULT searches what is loaded.
    let p = unsafe { libc::dlsym(libc::RTLD_DEFAULT, c.as_ptr()) };
    if p.is_null() { Err(Fail::internal(format!("swift: {name} is not linked into this program"))) } else { Ok(p) }
}

/// Finds the entries of `module` and gives it the callback entry points (again: no effect).
pub fn load(module: &str) -> Result<(), String> {
    let mut modules = MODULES.lock();
    if modules.iter().any(|(n, _)| n == module) { return Ok(()); }
    let find = |entry: &str| symbol(&format!("lith_bindgen_{module}_{entry}")).map_err(|f| f.message);
    // SAFETY: swift-emit.ts declares each of these `@_cdecl` entries with exactly the signature named here.
    let found = unsafe {
        let install = std::mem::transmute::<*mut c_void, Install>(find("install")?);
        install(invoke, dropped);
        Module {
            call: std::mem::transmute::<*mut c_void, Call>(find("call")?),
            call_async: std::mem::transmute::<*mut c_void, CallAsync>(find("call_async")?),
            batch: std::mem::transmute::<*mut c_void, Batch>(find("batch")?),
            release: std::mem::transmute::<*mut c_void, Release>(find("release")?),
        }
    };
    modules.push((module.to_owned(), found));
    Ok(())
}

fn module_of(method: &str) -> Result<(Module, CString), Fail> {
    let name = method.split(':').next().unwrap_or_default();
    let module = MODULES.lock().iter().find(|(n, _)| n == name).map(|(_, m)| *m)
        .ok_or_else(|| Fail::internal(format!("swift: module {name} is not loaded")))?;
    let method = CString::new(method).map_err(|_| Fail::internal("swift: a method id holds a zero byte"))?;
    Ok((module, method))
}

/// The frame of `body` and `attachments`.
fn frame(attachments: &[&[u8]], body: &[u8]) -> Vec<u8> {
    let mut w = Writer::default();
    w.u32(attachments.len() as u32);
    for a in attachments { w.bytes(a); }
    w.0.extend_from_slice(body);
    w.0
}

/// A request taken apart into what the C entries read; the pointers are into the buffer it borrows.
struct Parts<'a> { body: &'a [u8], bases: Vec<*const u8>, lengths: Vec<usize> }

fn parts(framed: &[u8]) -> Result<Parts<'_>, Fail> {
    let mut r = Reader::new(framed);
    let n = r.u32()?;
    let (mut bases, mut lengths) = (Vec::new(), Vec::new());
    for _ in 0..n {
        let a = r.bytes()?;
        bases.push(a.as_ptr());
        lengths.push(a.len());
    }
    let body = r.take(r.remaining())?;
    Ok(Parts { body, bases, lengths })
}

/// What a C entry handed over, framed.
///
/// # Safety
/// The pointers are those of one reply or callback of LithBindgen.swift: `n` bytes, and `count` bases with lengths.
unsafe fn taken(p: *const u8, n: usize, bases: *const *const u8, lengths: *const usize, count: usize) -> Vec<u8> {
    let slice = |p: *const u8, n: usize| if n == 0 { &[][..] } else { std::slice::from_raw_parts(p, n) };
    let attachments: Vec<&[u8]> = (0..count).map(|i| slice(*bases.add(i), *lengths.add(i))).collect();
    frame(&attachments, slice(p, n))
}

/// The reply of an entry that answers once, later or not: `ctx` is a `Box<Done>` given up to it.
extern "C" fn complete(ctx: *mut c_void, p: *const u8, n: usize, bases: *const *const u8, lengths: *const usize, count: usize) {
    // SAFETY: `ctx` comes from `context` and LithBindgen.swift replies exactly once; the buffers live during this call.
    let (done, reply) = unsafe { (Box::from_raw(ctx.cast::<Done>()), taken(p, n, bases, lengths, count)) };
    (*done)(reply);
}
fn context(done: Done) -> *mut c_void { Box::into_raw(Box::new(done)).cast() }

fn failed(f: &Fail) -> Vec<u8> { frame(&[], &envelope_err(f)) }

/// Whether work sent to the main actor will run: the main thread is in its run loop (a Lapis host). A program without
/// one runs TypeScript on the main thread, or has nothing there that drains the main queue.
fn main_runs() -> Result<(), Fail> {
    type GetMain = unsafe extern "C" fn() -> *mut c_void;
    type CurrentMode = unsafe extern "C" fn(*mut c_void) -> *const c_void;
    type Release = unsafe extern "C" fn(*const c_void);
    let refuse = || Fail::new("SYSTEM_POLICY", "swift: this call belongs to the main actor, and no main run loop is running in this program");
    // SAFETY: pthread_main_np takes nothing.
    if unsafe { libc::pthread_main_np() } != 0 { return Err(refuse()); }
    // SAFETY: the CoreFoundation functions of these names and signatures; the mode is owned (Copy) and released.
    unsafe {
        let main = std::mem::transmute::<*mut c_void, GetMain>(symbol("CFRunLoopGetMain")?)();
        let mode = std::mem::transmute::<*mut c_void, CurrentMode>(symbol("CFRunLoopCopyCurrentMode")?);
        let release = std::mem::transmute::<*mut c_void, Release>(symbol("CFRelease")?);
        // a host starts the program's thread just before it enters its loop
        for _ in 0..40 {
            let m = mode(main);
            if !m.is_null() {
                release(m);
                return Ok(());
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
    Err(refuse())
}

/// A synchronous call on the calling thread: the framed reply envelope.
pub fn call(method: &str, request: &[u8]) -> Vec<u8> {
    let run = || -> Result<Vec<u8>, Fail> {
        let (module, method) = module_of(method)?;
        let p = parts(request)?;
        let mut reply = None;
        let slot: *mut Option<Vec<u8>> = &mut reply;
        let done: Done = {
            let slot = slot as usize;
            // SAFETY: a synchronous entry replies before it returns, on this thread, while `reply` lives.
            Box::new(move |value| unsafe { *(slot as *mut Option<Vec<u8>>) = Some(value) })
        };
        // SAFETY: the request, the attachment table and the method name live across the call.
        unsafe { (module.call)(method.as_ptr(), p.body.as_ptr(), p.body.len(), p.bases.as_ptr(), p.lengths.as_ptr(), p.bases.len(), complete, context(done)) };
        reply.ok_or_else(|| Fail::internal("swift: a synchronous call did not reply"))
    };
    run().unwrap_or_else(|f| failed(&f))
}

/// A call completed later, on the main actor when `main`; `done` gets the framed reply envelope.
pub fn call_async(method: &str, request: &[u8], main: bool, done: Done) {
    let ready = (|| {
        if main { main_runs()?; }
        Ok::<_, Fail>((module_of(method)?, parts(request)?))
    })();
    match ready {
        // SAFETY: the entry copies the request before it returns (LithReader), and replies once.
        Ok(((module, method), p)) => unsafe {
            (module.call_async)(method.as_ptr(), p.body.as_ptr(), p.body.len(), p.bases.as_ptr(), p.lengths.as_ptr(), p.bases.len(), main, complete, context(done))
        },
        Err(f) => done(failed(&f)),
    }
}

/// The method id of a batch program's first operation; none for an empty program.
fn first_of(body: &[u8]) -> Result<Option<&str>, Fail> {
    let mut r = Reader::new(body);
    Ok(if r.u8()? == 1 { Some(r.str()?) } else { None })
}

/// An execBatch program (the operations of one module), one main actor hop when `main`.
pub fn batch(program: &[u8], main: bool, done: Done) {
    let ready = (|| {
        let p = parts(program)?;
        let Some(first) = first_of(p.body)? else { return Ok(None) };
        if main { main_runs()?; }
        Ok::<_, Fail>(Some((module_of(first)?.0, p)))
    })();
    match ready {
        // SAFETY: as in `call_async`.
        Ok(Some((module, p))) => unsafe {
            (module.batch)(p.body.as_ptr(), p.body.len(), p.bases.as_ptr(), p.lengths.as_ptr(), p.bases.len(), main, complete, context(done))
        },
        Ok(None) => done(frame(&[], &envelope_ok(&[]))),
        Err(f) => done(failed(&f)),
    }
}

/// Releases the object behind a handle (on the main actor when `main` and one runs). The handle table is one for the
/// program: LithBindgen.swift is compiled into it once.
pub fn release(handle: u64, main: bool) {
    let Some(module) = MODULES.lock().first().map(|(_, m)| *m) else { return };
    let main = main && main_runs().is_ok();
    // SAFETY: the release entry takes an id and replies once.
    unsafe { (module.release)(handle, main, complete, context(Box::new(|_| {}))) };
}

/// The listening threads by tag. A callback id carries its thread's tag in the upper half (packages/bindgen-darwin puts it
/// there), because Swift calls back from any thread.
static SINKS: Mutex<Vec<(u32, Arc<dyn Sink>)>> = Mutex::new(Vec::new());

/// The tag of the calling thread.
pub fn thread_tag() -> u32 {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(1);
    thread_local!(static TAG: u32 = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
    TAG.with(|t| *t)
}

/// `sink` listens for the calling thread from here on.
pub fn set_sink(sink: Arc<dyn Sink>) {
    let tag = thread_tag();
    let mut sinks = SINKS.lock();
    sinks.retain(|(t, _)| *t != tag);
    sinks.push((tag, sink));
}

/// `sink` listens no more.
pub fn clear_sink(sink: &Arc<dyn Sink>) {
    SINKS.lock().retain(|(_, s)| !Arc::ptr_eq(s, sink));
}

fn sink_of(id: u64) -> Option<Arc<dyn Sink>> {
    SINKS.lock().iter().find(|(t, _)| u64::from(*t) == id >> 32).map(|(_, s)| s.clone())
}

extern "C" fn invoke(id: u64, p: *const u8, n: usize, bases: *const *const u8, lengths: *const usize, count: usize, _sync: bool, _ctx: *mut c_void, _reply: ReplyFn) {
    let Some(sink) = sink_of(id) else { return };
    // SAFETY: the buffers of LithBindgen.pinned live during this call.
    let args = unsafe { taken(p, n, bases, lengths, count) };
    sink.callback(id & u64::from(u32::MAX), args);
}
extern "C" fn dropped(id: u64) {
    if let Some(sink) = sink_of(id) { sink.dropped(id & u64::from(u32::MAX)); }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_main_actor_call_is_refused_when_no_main_run_loop_runs() {
        // a test thread is not the main thread, and the harness's main thread waits outside any run loop
        #[link(name = "CoreFoundation", kind = "framework")]
        extern "C" {}
        let e = super::main_runs().expect_err("nothing would run the work");
        assert_eq!(e.code, "SYSTEM_POLICY");
    }
}
