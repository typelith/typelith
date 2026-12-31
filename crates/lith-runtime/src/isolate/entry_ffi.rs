//! J embedding/worker ABI additions. The caller owns the reference passed to
//! on_ready and must release it; argv is copied before invoking any callback.
use super::*;
use std::vec::Vec;
use core::ffi::{c_char, c_void, CStr};
/// The `main` of every program, before an isolate or stack bounds have been created: the TS entry runs on the caller's thread,
/// on macOS on a second one (lith-core main_thread.m). On iOS the UI host owns the symbol instead (feature `host-launcher`).
///
/// # Safety
/// `argc` and `argv` are what the C `main` of the program got.
#[cfg(not(feature = "host-launcher"))]
#[no_mangle]
pub unsafe extern "C" fn lith_host_main(
    argc: i32,
    argv: *const *const u8,
    entry: extern "C" fn(i32, *const *const u8) -> i32,
) -> i32 {
    #[cfg(windows)]
    lith_core::platform::parent_console();
    #[cfg(target_os = "macos")]
    // SAFETY: the caller's contract.
    return unsafe { lith_core::platform::main_thread(argc, argv, entry) };
    #[cfg(not(target_os = "macos"))]
    entry(argc, argv)
}

pub type OnReady = unsafe extern "C" fn(*mut IsolateReference, *mut c_void);
pub(super) unsafe fn arguments(argc: i32, argv: *const *const c_char) -> Option<Vec<Vec<u8>>> {
    if argc < 0 || (argc != 0 && argv.is_null()) {
        return None;
    }
    let mut args = Vec::new();
    for index in 0..argc as usize {
        let argument = *argv.add(index);
        if argument.is_null() {
            return None;
        }
        args.push(CStr::from_ptr(argument).to_bytes().to_vec());
    }
    Some(args)
}
#[export_name = "lithrt_main"]
pub unsafe extern "C" fn lith_main(
    argc: i32,
    argv: *const *const c_char,
    on_ready: Option<OnReady>,
    ctx: *mut c_void,
) -> i32 {
    let Some(args) = arguments(argc, argv) else { return 1; };
    // Windows: the CRT hands main() the command line in the ANSI code page; the process arguments are the UTF-16 ones (WTF-8 here).
    #[cfg(windows)]
    let args: Vec<Vec<u8>> = if on_ready.is_none() && ctx.is_null() { std::env::args_os().map(|a| a.as_encoded_bytes().to_vec()).collect() } else { args };
    // The generated standalone main passes neither an embedding callback nor context.
    #[cfg(target_os = "linux")]
    if on_ready.is_none() && ctx.is_null() {
        lith_core::platform::memory::prefer_base_pages();
    }
    #[cfg(windows)]
    if on_ready.is_none() && ctx.is_null() {
        lith_core::platform::harden_dll_search_order();
    }
    let owns_process = !cfg!(target_os = "ios") && on_ready.is_none() && ctx.is_null();
    #[cfg(unix)]
    if owns_process {
        lith_core::platform::ignore_broken_pipes();
        lith_core::platform::unblock_signals();
    }
    // Contain recoverable scheduler panics before returning over the C ABI.
    let code = std::panic::catch_unwind(|| {
        crate::entry::run_main(args, owns_process, |reference| {
            if let Some(callback) = on_ready {
                callback(Arc::into_raw(reference).cast_mut().cast(), ctx);
            }
        })
    }).unwrap_or(1);
    #[cfg(windows)]
    if owns_process { lith_core::platform::restore_console(); }
    code
}

/// The Android host resolves the name in the linked image before creating the isolate.
#[cfg(any(target_os = "android", test))]
#[no_mangle]
pub extern "C" fn lith_android_task(entry: u32) -> i32 {
    if entry == 0 { return 1; }
    std::panic::catch_unwind(|| {
        lith_core::platform::ExecutionKind::HeadlessTask.run(|| {
            crate::entry::run_entry(entry, vec![b"lith".to_vec()], false, |_| {})
        })
    }).unwrap_or(1)
}

/// The generated trap continuation propagates a terminal result in an embedded program.
#[cold]
#[no_mangle]
pub unsafe extern "C" fn lithrt_trap(message: *const u8, unsupported: bool) {
    let _ = super::output::lithrt_output_flush(super::current().cast());
    let (prefix, code): (&[u8], i32) = if unsupported {
        (b"lith: not yet supported by the LLVM backend: ", 5)
    } else {
        (b"lith: trap: ", 2)
    };
    let write = crate::platform::io::write_console;
    let _ = write(2, prefix);
    let _ = write(2, CStr::from_ptr(message.cast()).to_bytes());
    let _ = write(2, b"\n");
    if let Some(iso) = current().as_mut() {
        iso.terminate(code);
    } else {
        crate::debug_hooks::flush();
        lith_core::platform::exit(code);
    }
}
/// lith:worker's `new Worker(…)`: a new isolate on a new thread running the selected entry,
/// linked to this isolate's `port` (opened by the caller, PORT_KEEP_ALIVE). `data` (consumed, may be null) is the
/// Worker's `workerData`. The new isolate sees this one's first argument (the program as invoked) as its own.
#[no_mangle]
pub unsafe extern "C" fn lithrt_worker_start(
    iso: *mut lith_abi::Isolate,
    entry: u32,
    port: PortId,
    data: DetachedHandle,
    out: *mut *mut IsolateReference,
) -> Status {
    let data = (!data.0.is_null()).then(|| crate::detached::Detached::from_handle(data));
    let Some(iso) = own(iso) else { return STATUS_INVALID_ARGUMENT };
    if out.is_null() || port.0 == 0 || entry >= (*iso.heap.program()).entry_count {
        return STATUS_INVALID_ARGUMENT;
    }
    // Children start with images[0] only. A private image is safe
    // because no Worker entry in this root can reference any of its slots.
    if iso.units.has_shared_images() {
        return STATUS_INVALID_ARGUMENT;
    }
    // A Worker runs the program its parent runs (a MacroWorker's own Workers too).
    let program = iso.program.unwrap_or_else(scheduling::ProgramVtable::main);
    let image = Some(iso.heap.gc.types.clone());
    // A JIT-linked program is unloaded once its starter's exit notice arrived: the child must be down by then.
    start_linked(iso, program, entry, port, data, image, out)
}
/// Start `entry` of `program` in a new isolate on a new thread, linked to `iso` on `port` (`lithrt_worker_start*`).
unsafe fn start_linked(
    iso: &mut Isolate,
    program: scheduling::ProgramVtable,
    entry: u32,
    port: PortId,
    data: Option<crate::detached::Detached>,
    image: Option<super::units::ProgramHandle>,
    out: *mut *mut IsolateReference,
) -> Status {
    let link = crate::worker::Link {
        parent: iso.reference.clone(),
        port,
        data,
        thread_id: crate::worker::next_thread_id(),
        image,
    };
    let args = iso.arguments.first().cloned().into_iter().collect();
    match crate::worker::Worker::start_with_program(program, entry, args, Some(link)) {
        Ok(worker) => {
            out.write(Arc::into_raw(worker.reference.clone()).cast_mut().cast());
            // The child owns its Session and reports its exit on `port`. Dropping the OS handle detaches it, which only the
            // main isolate of a permanent program can do: the process ends with it. Embedded and JIT Workers retire before
            // their starter returns, and a Worker's own Workers before its exit notice.
            if program.embedded || !program.is_main() || iso.worker.is_some() {
                iso.workers.retain(|w| !w.is_finished());
                iso.workers.push(worker);
            }
            STATUS_OK
        }
        Err(status) => status,
    }
}
/// For startProgramWorker of lith:internal:jit: `lithrt_worker_start` for a closed-world program a JIT linked into this process,
/// given its 64-bit `lithprog_{info,init,checkpoint,report}` addresses (u64/i64, never 53-bit f64).
/// `Isolate::new` verifies the program's layout hash and `entry`.
#[no_mangle]
pub unsafe extern "C" fn lithrt_worker_start_program(
    iso: *mut lith_abi::Isolate,
    info: u64,
    init: u64,
    checkpoint: u64,
    report: u64,
    entry: u32,
    port: PortId,
    data: DetachedHandle,
    out: *mut *mut IsolateReference,
) -> Status {
    let data = (!data.0.is_null()).then(|| crate::detached::Detached::from_handle(data));
    let Some(iso) = own(iso) else { return STATUS_INVALID_ARGUMENT };
    let Some(program) = scheduling::ProgramVtable::from_addresses(info, init, checkpoint, report) else {
        return STATUS_INVALID_ARGUMENT;
    };
    if out.is_null() || port.0 == 0 {
        return STATUS_INVALID_ARGUMENT;
    }
    start_linked(iso, program, entry, port, data, None, out)
}
/// The 64-bit address of the runtime's C-ABI symbol table (`lith_abi::RuntimeSymbols`), what a JIT binds a
/// closed-world MacroWorker to without needing any host symbol table.
#[no_mangle]
pub extern "C" fn lithrt_runtime_symbols() -> u64 {
    static TABLE: std::sync::LazyLock<lith_abi::RuntimeSymbols> = std::sync::LazyLock::new(|| lith_abi::RuntimeSymbols {
        count: crate::RUNTIME_SYMBOL_ROWS.len() as u64,
        rows: crate::RUNTIME_SYMBOL_ROWS.as_ptr(),
        // SAFETY: the linked program descriptor is immutable for the lifetime of the process.
        platform: unsafe { lith_abi::lithprog_info.platform_symbols },
    });
    core::ptr::from_ref(&*TABLE) as u64
}
/// The Worker's `workerData`, adopted into this isolate the first time (null afterwards, and on the main isolate).
#[no_mangle]
pub unsafe extern "C" fn lithrt_worker_data(iso: *mut lith_abi::Isolate) -> Value {
    let Some(own) = own(iso) else { return VAL_NULL };
    match own.worker.as_mut().and_then(|link| link.data.take()) {
        Some(data) => crate::gc::adopt::lithrt_detached_adopt(iso, data.into_handle()),
        None => VAL_NULL,
    }
}
/// `parentPort.postMessage`: the payload (consumed) goes to the parent's port for this Worker. A closed parent drops it.
#[no_mangle]
pub unsafe extern "C" fn lithrt_worker_post_parent(
    iso: *mut lith_abi::Isolate,
    status: Status,
    payload: DetachedHandle,
) -> Status {
    let envelope = |port| messaging::Envelope::take(Message { port, status, payload: Payload::Detached(payload) });
    let Some((link, uncaught)) = own(iso).and_then(|i| i.worker.as_ref().map(|link| (link, &mut i.uncaught))) else {
        drop(envelope(PortId(0))); // frees the payload
        return STATUS_INVALID_ARGUMENT;
    };
    let sent = link.parent.post(envelope(link.port));
    if status == STATUS_EXCEPTION {
        if !sent {
            return STATUS_CLOSED;
        }
        *uncaught = false; // the parent has the value: neither `report` nor `finish` say more
    }
    STATUS_OK
}
/// `worker.postMessage`: the payload (consumed) goes to the Worker's MESSAGE_PORT (`parentPort`'s listener; staged until
/// one binds). An exited Worker drops it.
#[no_mangle]
pub unsafe extern "C" fn lithrt_worker_post(reference: *mut IsolateReference, status: Status, payload: DetachedHandle) {
    let envelope = messaging::Envelope::take(Message { port: MESSAGE_PORT, status, payload: Payload::Detached(payload) });
    if let Some(reference) = reference.cast::<Reference>().as_ref() {
        reference.post(envelope);
    }
}
/// Node's `threadId`: 0 on the main isolate, 1, 2, … for Workers in start order.
#[no_mangle]
pub unsafe extern "C" fn lithrt_worker_thread_id(iso: *mut lith_abi::Isolate) -> u32 {
    own(iso).and_then(|i| i.worker.as_ref()).map_or(0, |link| link.thread_id)
}
#[cfg(test)]
#[path = "j_tests.rs"]
mod tests;

const _: lith_abi::LithrtWorkerStartFn = lithrt_worker_start;
const _: lith_abi::LithrtWorkerDataFn = lithrt_worker_data;
const _: lith_abi::LithrtWorkerPostParentFn = lithrt_worker_post_parent;
const _: lith_abi::LithrtWorkerThreadIdFn = lithrt_worker_thread_id;
const _: lith_abi::LithrtWorkerPostFn = lithrt_worker_post;
const _: lith_abi::LithrtTrapFn = lithrt_trap;
const _: lith_abi::LithrtWorkerStartProgramFn = lithrt_worker_start_program;
const _: lith_abi::LithrtRuntimeSymbolsFn = lithrt_runtime_symbols;

/// Dev main registration; the scheduler itself never references the hot implementation.
#[no_mangle]
pub extern "C" fn lithrt_set_idle_hook(hook: Option<lith_abi::IdleHook>, data: *const u8) {
    crate::hot::register(hook, data);
}
const _: lith_abi::LithrtSetIdleHookFn = lithrt_set_idle_hook;
