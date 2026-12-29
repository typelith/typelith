//! lith:ffi's call scope and callback entry points for compiled code (emit/runtime/m5-ffi.ts calls them; see
//! [`super::ffi`] for the design). Separate from `ffi.rs` because they work on a live isolate (roots, pending exceptions):
//! like `ffi_exports.rs` they are part of the library only, never of lith-core's own unit-test binary, which links no
//! runtime.
use super::ffi::{pin_bytes, slot, take_slot, Library};
use super::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::c_void;
use std::panic::{catch_unwind, AssertUnwindSafe};

extern "C" {
    fn lith_isolate_id(iso: *mut abi::Isolate) -> u64;
    fn lith_isolate_on_teardown(iso: *mut abi::Isolate, hook: unsafe extern "C" fn(u64));
}

/// One `call ccc` in progress (the call scope).
struct Frame {
    isolate_id: u64,
    /// The library whose bound function is called; None for a call through a function pointer (`fromPointer`).
    library: Option<Pinned<Opaque<Library>>>,
    /// Byte storage a pointer argument names: rooted, and pinned against detach / transfer by lithrt_bytes_pin.
    pins: Vec<(Pinned<Any>, abi::ObjectPtr<abi::BytesObject>)>,
    /// NUL-terminated UTF-8 copies of string arguments too long for the caller's stack scratch.
    temps: Vec<Box<[u8]>>,
    /// The first exception a callback threw during this call (taken off the isolate; rethrown by lith_ffi_leave).
    exception: Option<Error>,
}

thread_local! {
    static FRAMES: RefCell<Vec<Frame>> = const { RefCell::new(Vec::new()) };
}

/// Runs `f` in a scope of `iso`; an error (or a panic) is left pending on the isolate and `fallback` returned.
///
/// # Safety
/// `iso` is the live isolate of the calling compiled code, entered on this thread.
unsafe fn guarded<R>(iso: *mut abi::Isolate, fallback: R, f: impl FnOnce(&mut Scope<'_>) -> Result<R>) -> R {
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<R> {
        // SAFETY: by the caller.
        let mut context = unsafe { CallContext::from_runtime(NonNull::new(iso).ok_or(Error::ClosedScope)?) };
        let mut scope = context.scope()?;
        f(&mut scope)
    }));
    let error = match result {
        Ok(Ok(value)) => return value,
        Ok(Err(error)) => error,
        Err(_) => Error::Message("Rust panic at lith boundary".into()),
    };
    // SAFETY: by the caller; the scope above is gone.
    unsafe { raise(iso, error) };
    fallback
}

/// Releases what a frame holds and ends its library call. The frame's own exception is returned, not raised.
fn release(scope: &mut Scope<'_>, frame: Frame) -> Result<Option<Error>> {
    let heap = scope.state.heap()?;
    for (_, bytes) in &frame.pins {
        // SAFETY: pinned by lith_ffi_pointer on this heap and still rooted by the frame.
        unsafe { pin_bytes(heap, *bytes, false) };
    }
    let Frame { library, pins, temps, exception, .. } = frame;
    drop(pins);
    drop(temps);
    if let Some(library) = library {
        let library = library.get(scope)?;
        library.get_mut(scope)?.leave()?;
    }
    Ok(exception)
}

/// The start of a call of function `index` of `library` (an `Opaque<Library>`): pushes the call's frame and returns the
/// function's address, or null with the exception pending ("Library is closed").
///
/// # Safety
/// `iso` is the current isolate of the calling compiled code (emit/runtime/m5-ffi.ts), entered on this thread.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lith_ffi_enter(iso: *mut abi::Isolate, library: abi::Value, index: u32) -> *const c_void {
    unsafe {
        guarded(iso, std::ptr::null(), |scope| {
            let lib = scope.wrap::<Any>(library).downcast::<Opaque<Library>>()?;
            let pinned = lib.pin()?;
            let address = lib.get_mut(scope)?.enter(index)?;
            let isolate_id = lith_isolate_id(iso);
            FRAMES.with_borrow_mut(|frames| {
                frames.push(Frame { isolate_id, library: Some(pinned), pins: Vec::new(), temps: Vec::new(), exception: None })
            });
            Ok(address as *const c_void)
        })
    }
}

/// The start of a call through a C function pointer (`fromPointer`: a vtable slot or a pointer a C library
/// returned): pushes a call frame that belongs to no library and returns `address`, or null with the exception pending.
/// std checked `address` is not null; whatever keeps its code loaded is the caller's contract.
///
/// # Safety
/// As [`lith_ffi_enter`].
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lith_ffi_enter_pointer(iso: *mut abi::Isolate, address: u64) -> *const c_void {
    unsafe {
        guarded(iso, std::ptr::null(), |_| {
            if address == 0 {
                return Err(Error::Message("fromPointer: the function pointer is null".into()));
            }
            let isolate_id = lith_isolate_id(iso);
            FRAMES.with_borrow_mut(|frames| {
                frames.push(Frame { isolate_id, library: None, pins: Vec::new(), temps: Vec::new(), exception: None })
            });
            Ok(address as usize as *const c_void)
        })
    }
}

/// The address a pointer-class argument passes, as std checked it: a bigint (the address itself), a string (its
/// NUL-terminated UTF-8, in `scratch` when it fits in `capacity` bytes, else in a temporary of the frame), or a byte view
/// (an ArrayBuffer or typed array: its window's first byte, the storage pinned and rooted by the frame; a
/// SharedArrayBuffer, read-only or detached storage is a TypeError). On failure `*failed` is set, the exception is
/// pending and the call's frame is already released (the compiled caller just propagates).
///
/// # Safety
/// As [`lith_ffi_enter`], after which it runs; `scratch` is writable for `capacity` bytes and lives until the call
/// returns; `failed` is writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lith_ffi_pointer(
    iso: *mut abi::Isolate,
    value: abi::Value,
    scratch: *mut u8,
    capacity: usize,
    failed: *mut u8,
) -> u64 {
    let mut ok = false;
    let address = unsafe {
        guarded(iso, 0, |scope| {
            let address = pointer(scope, value, scratch, capacity)?;
            ok = true;
            Ok(address)
        })
    };
    if !ok {
        // The frame goes now: the compiled caller does not reach lith_ffi_leave.
        if let Some(frame) = FRAMES.with_borrow_mut(Vec::pop) {
            let _ = unsafe { guarded(iso, None, |scope| release(scope, frame)) };
        }
        unsafe { failed.write(1) };
    }
    address
}

fn pointer(scope: &mut Scope<'_>, value: abi::Value, scratch: *mut u8, capacity: usize) -> Result<u64> {
    let heap = scope.state.heap()?;
    // SAFETY: `value` is a live Value of this isolate (an argument the compiled caller holds).
    unsafe {
        if abi::lithrt_value_is_bigint(value) {
            let mut words = [0u64; 2];
            status(abi::lithrt_bigint_reg(value, words.as_mut_ptr()))?;
            return Ok(words[0]);
        }
        if value.is_heap_ref() && String::accepts(abi::lithrt_value_type(value)) {
            let string = ptr::<abi::StringHeader>(value);
            let room = capacity.saturating_sub(1);
            let n = abi::lithrt_string_to_utf8(heap, string, scratch, room);
            if n <= room && !scratch.is_null() {
                scratch.add(n).write(0);
                return Ok(scratch as usize as u64);
            }
            let mut copy = vec![0u8; n + 1].into_boxed_slice();
            if abi::lithrt_string_to_utf8(heap, string, copy.as_mut_ptr(), n) != n {
                return Err(Error::Status(abi::STATUS_OUT_OF_MEMORY));
            }
            let address = copy.as_ptr() as usize as u64;
            FRAMES.with_borrow_mut(|frames| frames.last_mut().map(|f| f.temps.push(copy))).ok_or(Error::ClosedScope)?;
            return Ok(address);
        }
        let mut raw = [abi::VAL_UNDEFINED; 3];
        if !abi::lithrt_bytes_window(heap, value, 1, raw.as_mut_ptr()) {
            return Err(Error::Type { expected: "", actual: "lith:ffi: the buffer is detached".into() });
        }
        let token = raw[0];
        let bytes = ptr::<abi::BytesObject>(token);
        let object = bytes.0.cast::<abi::BytesObject>();
        if matches!((*object).source, abi::BytesSource::Shared(_)) {
            return Err(Error::Type { expected: "private FFI storage", actual: "SharedArrayBuffer".into() });
        }
        if (*object).header.type_and_flags & (abi::HF_READ_ONLY | abi::HF_STATIC) != 0 {
            return Err(Error::Type { expected: "", actual: "lith:ffi: the buffer is read-only".into() });
        }
        let root = scope.wrap::<Any>(token).pin()?;
        if !pin_bytes(heap, bytes, true) {
            return Err(Error::Type { expected: "", actual: "lith:ffi: the buffer is detached".into() });
        }
        let address = ((*object).data as usize).wrapping_add(raw[1].as_number() as usize) as u64;
        let pinned = FRAMES.with_borrow_mut(|frames| frames.last_mut().map(|f| f.pins.push((root, bytes))));
        if pinned.is_none() {
            pin_bytes(heap, bytes, false);
            return Err(Error::ClosedScope);
        }
        Ok(address)
    }
}

/// The end of a call: releases its frame; returns 1 with the exception pending when a callback threw during the call
/// (or the deferred dlclose failed), else 0.
///
/// # Safety
/// As [`lith_ffi_enter`], once per successful enter whose pointer arguments all succeeded.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lith_ffi_leave(iso: *mut abi::Isolate) -> u32 {
    let Some(frame) = FRAMES.with_borrow_mut(Vec::pop) else { return 0 };
    let mut threw = false;
    let exception = unsafe { guarded(iso, None, |scope| release(scope, frame)) };
    if exception.is_none() && unsafe { abi::lithrt_isolate_exception(iso) } != abi::VAL_HOLE {
        threw = true;
    }
    if let Some(error) = exception {
        unsafe { raise(iso, error) };
        threw = true;
    }
    u32::from(threw)
}

// ---- Static callback slots ----

/// A live callback: the closure its trampoline calls, keyed by its owning isolate's monotonic `isolate_id`.
struct Callback {
    isolate_id: u64,
    closure: Pinned<Any>,
}

thread_local! {
    static CALLBACKS: RefCell<HashMap<(usize, u32), Callback>> = RefCell::new(HashMap::new());
}

unsafe extern "C" fn purge_isolate_callbacks(isolate_id: u64) {
    CALLBACKS.with_borrow_mut(|callbacks| callbacks.retain(|_, cb| cb.isolate_id != isolate_id));
}

/// Hands out the next unused slot of `pool` (`count` trampolines) to `closure`: the callback's id, or -1 when the pool
/// is exhausted (std throws the RangeError); -2 with the exception pending on failure.
///
/// # Safety
/// `iso` as [`lith_ffi_enter`]; `pool` is a callback pool of emit/runtime/m5-ffi.ts (`count` code addresses).
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lith_ffi_callback_open(
    iso: *mut abi::Isolate,
    pool: *const *const c_void,
    count: u32,
    closure: abi::Value,
) -> f64 {
    unsafe {
        guarded(iso, -2.0, |scope| {
            let isolate_id = lith_isolate_id(iso);
            if isolate_id == 0 {
                return Err(Error::ClosedScope);
            }
            let closure = scope.wrap::<Any>(closure).pin()?;
            let key = pool as usize;
            // SAFETY: the pool has `count` code addresses.
            let Some((index, id)) = take_slot(key, count, |k| *pool.add(k as usize) as usize) else {
                return Ok(-1.0);
            };
            lith_isolate_on_teardown(iso, purge_isolate_callbacks);
            CALLBACKS.with_borrow_mut(|callbacks| callbacks.insert((key, index), Callback { isolate_id, closure }));
            Ok(id as f64)
        })
    }
}

/// Closes callback `id`: its closure is released and its slot is never handed out again; a C caller still holding the
/// pointer reaches a closed slot. Closing twice is a no-op.
pub fn callback_close(id: f64) -> Result<()> {
    let slot = slot(id)?;
    let removed = CALLBACKS.with_borrow_mut(|callbacks| callbacks.remove(&(slot.pool, slot.index)));
    drop(removed);
    Ok(())
}

/// The trampoline of slot `index` of `pool` was called: the isolate to run the closure on (its retained closure into
/// `*out`), or null when it must not run TS and returns the zero of its result type instead: a callback of this call
/// already threw (the exception waits for the C function to return), or the slot is closed / belongs to another
/// isolate while a call of this thread is in flight (that call then throws). Outside any call, a closed or
/// foreign slot aborts the process: nothing can report it, and running on would hand C a made-up result.
///
/// # Safety
/// Called only by the trampolines of emit/runtime/m5-ffi.ts; `out` is writable.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lith_ffi_callback_enter(pool: *const *const c_void, index: u32, out: *mut abi::Value) -> *mut abi::Isolate {
    let iso = unsafe { abi::lithrt_isolate_current() };
    let isolate_id = unsafe { lith_isolate_id(iso) };
    let closure = CALLBACKS.with_borrow(|callbacks| match callbacks.get(&(pool as usize, index)) {
        Some(cb) if isolate_id != 0 && cb.isolate_id == isolate_id => Some(cb.closure.value),
        _ => None,
    });
    let poisoned = FRAMES.with_borrow(|frames| frames.last().map(|f| isolate_id != 0 && f.isolate_id == isolate_id && f.exception.is_some()));
    match (closure, poisoned) {
        (Some(_), Some(true)) => std::ptr::null_mut(),
        (Some(value), _) => {
            unsafe {
                abi::lithrt_gc_retain(value);
                out.write(value);
            }
            iso
        }
        (None, Some(_)) => {
            FRAMES.with_borrow_mut(|frames| {
                if let Some(frame) = frames.last_mut() {
                    frame.exception.get_or_insert_with(|| {
                        Error::Message("lith:ffi: a closed FfiCallback (or one of another thread) was called".into())
                    });
                }
            });
            std::ptr::null_mut()
        }
        (None, None) => {
            eprintln!("lith:ffi: a closed FfiCallback (or one of another thread) was called outside any lith:ffi call");
            std::process::abort();
        }
    }
}

/// The closure of a trampoline threw (its exception is pending on `iso`): during a call of this thread the exception
/// moves into that call's frame (rethrown when the C function returns; 1); outside any call it stays pending for the
/// trampoline to report as uncaught (0).
///
/// # Safety
/// Called only by the trampolines of emit/runtime/m5-ffi.ts, on `iso`'s thread.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lith_ffi_callback_threw(iso: *mut abi::Isolate) -> u32 {
    let isolate_id = unsafe { lith_isolate_id(iso) };
    let in_call = FRAMES.with_borrow(|frames| frames.last().is_some_and(|f| isolate_id != 0 && f.isolate_id == isolate_id));
    if !in_call {
        return 0;
    }
    let taken = unsafe { guarded(iso, None, |scope| Ok(Some(scope.take_exception()))) };
    FRAMES.with_borrow_mut(|frames| {
        if let (Some(frame), Some(error)) = (frames.last_mut(), taken) {
            frame.exception.get_or_insert(error);
        }
    });
    1
}

