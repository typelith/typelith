//! `napi_env`: one per (isolate, addon), with its handle stack, last error and pending exception.
//!
//! Handles: a `napi_value` is never a raw `lith_abi::Value` (`VAL_NULL` is 0, the C null handle). It is the
//! 1-based slot of the environment's handle stack shifted left by 3, `((slot + 1) << 3)`, so it is never 0 and never
//! collides with a persistent `napi_ref` (an index into the reference pool, see wrap.rs). Slots 0..4 hold `undefined`,
//! `null`, `true` and `false` for the life of the environment; every other slot owns one count of its value until the
//! handle scope that created it closes.
//!
//! The environment is reached through a raw pointer on every call: Node-API calls nest (an addon callback runs JS that
//! calls the addon again), so no Rust borrow of a `NapiEnv` is ever held across a call into JS or addon code.
use super::types::*;
use lith_abi as abi;
use std::{
    collections::{HashMap, HashSet, VecDeque},
    ffi::CString,
    panic::{catch_unwind, AssertUnwindSafe},
    ptr,
};

pub(super) type Res<T = ()> = Result<T, napi_status>;

const FIXED: [abi::Value; 4] = [abi::VAL_UNDEFINED, abi::VAL_NULL, abi::VAL_TRUE, abi::VAL_FALSE];

struct Frame {
    base: usize,
    /// The parent's slot reserved by an escapable scope, and whether `napi_escape_handle` used it.
    escape: Option<usize>,
    escaped: bool,
}

pub struct NapiEnv {
    pub(super) iso: *mut abi::Isolate,
    pub(super) heap: *mut abi::Heap,
    pub(super) state: *mut super::state::IsolateNapi,
    pub(super) api_version: i32,
    /// `file://` URL of the addon (`node_api_get_module_file_name`).
    pub(super) file_url: CString,
    last: napi_extended_error_info,
    message: Option<CString>,
    detail: Option<CString>,
    handles: Vec<abi::Value>,
    frames: Vec<Frame>,
    /// The module's exports (one count from registration until exit step 6).
    pub(super) exports: abi::Value,
    /// The std projection and its two identity maps, owned until environment exit.
    pub(super) binding: abi::Value,
    /// Live `napi_ref`s (Box<wrap::Ref> addresses), released at exit step 6.
    pub(super) refs: HashSet<usize>,
    /// The exception an addon call raised or `napi_throw` set, `VAL_HOLE` when none; owns one count.
    pub(super) exception: abi::Value,
    pub(super) instance: Option<(*mut c_void, super::state::Finalizer)>,
    pub(super) cleanup: Vec<(napi_cleanup_hook, *mut c_void)>,
    pub(super) async_cleanup: Vec<*mut super::lifecycle::AsyncCleanup>,
    /// Exit step 1: no new async work or thread-safe function.
    pub(super) closing: bool,
    pub(super) works: HashSet<usize>,
    pub(super) tsfns: HashSet<usize>,
    /// Promises the addon made and has not settled (Box<work::Deferred> addresses), released at exit step 6.
    pub(super) deferreds: HashSet<usize>,
    /// Active native finalizer records of this environment (weak id → its delivery), run at exit step 5.
    pub(super) finalizers: HashMap<u64, *mut super::state::Delivery>,
    /// Finalizers whose object is gone, run at the next safe point (never inside the collector).
    pub(super) pending: VecDeque<super::state::Finalizer>,
    pub(super) callback_scopes: u32,
    /// Class prototypes (`napi_define_class`), one count each until exit step 6.
    pub(super) protos: Vec<abi::Value>,
}

impl NapiEnv {
    pub(super) fn new(iso: *mut abi::Isolate, state: *mut super::state::IsolateNapi, api_version: i32, file_url: CString) -> Box<Self> {
        Box::new(Self {
            iso,
            heap: unsafe { abi::lithrt_isolate_heap(iso) },
            state,
            api_version,
            file_url,
            last: napi_extended_error_info { error_message: ptr::null(), engine_reserved: ptr::null_mut(), engine_error_code: 0, error_code: napi_ok },
            message: None,
            detail: None,
            handles: FIXED.to_vec(),
            frames: Vec::new(),
            exports: abi::VAL_UNDEFINED,
            binding: abi::VAL_HOLE,
            refs: HashSet::new(),
            exception: abi::VAL_HOLE,
            instance: None,
            cleanup: Vec::new(),
            async_cleanup: Vec::new(),
            closing: false,
            works: HashSet::new(),
            tsfns: HashSet::new(),
            deferreds: HashSet::new(),
            finalizers: HashMap::new(),
            pending: VecDeque::new(),
            callback_scopes: 0,
            protos: Vec::new(),
        })
    }

    #[cfg(test)]
    pub(super) fn dummy_for_test() -> std::mem::ManuallyDrop<Box<Self>> {
        std::mem::ManuallyDrop::new(Box::new(Self {
            iso: ptr::null_mut(),
            heap: ptr::null_mut(),
            state: ptr::null_mut(),
            api_version: NAPI_VERSION,
            file_url: CString::new("file:///test.node").unwrap(),
            last: napi_extended_error_info { error_message: ptr::null(), engine_reserved: ptr::null_mut(), engine_error_code: 0, error_code: napi_ok },
            message: None,
            detail: None,
            handles: FIXED.to_vec(),
            frames: Vec::new(),
            exports: abi::VAL_UNDEFINED,
            binding: abi::VAL_HOLE,
            refs: HashSet::new(),
            exception: abi::VAL_HOLE,
            instance: None,
            cleanup: Vec::new(),
            async_cleanup: Vec::new(),
            closing: false,
            works: HashSet::new(),
            tsfns: HashSet::new(),
            deferreds: HashSet::new(),
            finalizers: HashMap::new(),
            pending: VecDeque::new(),
            callback_scopes: 0,
            protos: Vec::new(),
        }))
    }
}

/// A Copy handle on an environment. Each method borrows the environment only for its own duration.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct E(pub *mut NapiEnv);

impl E {
    #[inline]
    #[allow(clippy::mut_from_ref)]
    pub(super) fn s(&self) -> &mut NapiEnv {
        // SAFETY: a live environment; callers never keep the borrow across a call into JS or addon code.
        unsafe { &mut *self.0 }
    }
    pub(super) fn iso(self) -> *mut abi::Isolate {
        self.s().iso
    }
    pub(super) fn heap(self) -> *mut abi::Heap {
        self.s().heap
    }
    #[allow(clippy::mut_from_ref)]
    pub(super) fn state(&self) -> &'static mut super::state::IsolateNapi {
        // SAFETY: the isolate's Node-API state outlives every environment it owns.
        unsafe { &mut *self.s().state }
    }
    /// Runs addon code (a callback, finalizer or hook) in its own handle scope; when the outermost one returns, the
    /// finalizers that became due run (the finalizer safe point).
    pub(super) fn enter<R>(self, f: impl FnOnce() -> R) -> R {
        let state = self.s().state;
        unsafe { (*state).depth += 1 };
        let frame = self.open_scope(false);
        let result = f();
        self.unwind_to(frame);
        unsafe {
            (*state).depth -= 1;
            if (*state).depth == 0 {
                super::state::drain(state);
            }
        }
        result
    }
    /// Closes scope `id` and every scope an addon left open inside it.
    pub(super) fn unwind_to(self, id: usize) {
        while self.s().frames.len() >= id && id > 0 {
            let top = self.s().frames.len();
            let _ = self.close_scope(top);
        }
    }
    /// A failure with a message more precise than the status table's (read back by `napi_get_last_error_info`).
    pub(super) fn fail<T>(self, status: napi_status, detail: &str) -> Res<T> {
        self.s().detail = CString::new(detail).ok();
        Err(status)
    }
    pub(super) fn set_last(self, status: napi_status) {
        let env = self.s();
        env.message = if status == napi_ok { None } else { env.detail.take() };
        env.detail = None;
        env.last.error_code = status;
        env.last.error_message = match &env.message {
            Some(text) => text.as_ptr(),
            None if status == napi_ok => ptr::null(),
            None => STATUS_MESSAGES.get(status as usize).map_or(ptr::null(), |text| text.as_ptr()),
        };
    }
    pub(super) fn last(self) -> *const napi_extended_error_info {
        &self.s().last
    }

    // ── handles ──
    /// Roots `value` in the innermost handle scope.
    pub(super) fn push(self, value: abi::Value) -> napi_value {
        if let Some(i) = FIXED.iter().position(|&v| v == value) {
            return handle(i);
        }
        unsafe { abi::lithrt_gc_retain(value) };
        let handles = &mut self.s().handles;
        handles.push(value);
        handle(handles.len() - 1)
    }
    /// Roots a value that already carries one count (the count moves into the handle).
    pub(super) fn push_owned(self, value: abi::Value) -> napi_value {
        let h = self.push(value);
        unsafe { abi::lithrt_gc_release(self.iso(), value) };
        h
    }
    pub(super) fn value(self, h: napi_value) -> Res<abi::Value> {
        let raw = h as usize;
        if raw == 0 || raw & 7 != 0 {
            return Err(napi_invalid_arg);
        }
        self.s().handles.get((raw >> 3) - 1).copied().ok_or(napi_invalid_arg)
    }
    pub(super) fn values(self, argv: *const napi_value, argc: usize) -> Res<Vec<abi::Value>> {
        if argc == 0 {
            return Ok(Vec::new());
        }
        if argv.is_null() {
            return Err(napi_invalid_arg);
        }
        (0..argc).map(|i| self.value(unsafe { *argv.add(i) })).collect()
    }
    pub(super) fn open_scope(self, escapable: bool) -> usize {
        let env = self.s();
        let escape = escapable.then(|| {
            env.handles.push(abi::VAL_UNDEFINED);
            env.handles.len() - 1
        });
        env.frames.push(Frame { base: env.handles.len(), escape, escaped: false });
        env.frames.len()
    }
    /// Closes the innermost scope; `id` is what open_scope returned.
    pub(super) fn close_scope(self, id: usize) -> Res {
        let env = self.s();
        if id == 0 || id != env.frames.len() {
            return Err(napi_handle_scope_mismatch);
        }
        let frame = env.frames.pop().unwrap();
        let dead: Vec<_> = env.handles.drain(frame.base..).collect();
        for value in dead {
            unsafe { abi::lithrt_gc_release(self.iso(), value) };
        }
        Ok(())
    }
    pub(super) fn escape(self, id: usize, value: abi::Value) -> Res<napi_value> {
        let env = self.s();
        let frame = env.frames.get_mut(id.wrapping_sub(1)).ok_or(napi_invalid_arg)?;
        let slot = frame.escape.ok_or(napi_invalid_arg)?;
        if frame.escaped {
            return Err(napi_escape_called_twice);
        }
        frame.escaped = true;
        unsafe { abi::lithrt_gc_retain(value) };
        let old = std::mem::replace(&mut env.handles[slot], value);
        unsafe { abi::lithrt_gc_release(self.iso(), old) };
        Ok(handle(slot))
    }

    // ── exceptions ──
    /// Moves the isolate's in-flight exception (a runtime call answered STATUS_EXCEPTION) into this environment.
    pub(super) fn catch(self) -> napi_status {
        let iso = self.iso();
        let value = unsafe { abi::lithrt_isolate_exception(iso) };
        if value == abi::VAL_HOLE {
            return napi_generic_failure;
        }
        unsafe {
            abi::lithrt_gc_retain(value);
            abi::lithrt_isolate_set_exception(iso, abi::VAL_HOLE);
        }
        self.throw_owned(value);
        napi_pending_exception
    }
    /// `status` of a runtime call: an exception becomes this environment's pending exception.
    pub(super) fn check(self, status: abi::Status) -> Res {
        match status {
            abi::STATUS_OK => Ok(()),
            abi::STATUS_EXCEPTION => Err(self.catch()),
            _ => Err(napi_generic_failure),
        }
    }
    /// Sets the pending exception; `value` carries one count that moves into the slot.
    pub(super) fn throw_owned(self, value: abi::Value) {
        let old = std::mem::replace(&mut self.s().exception, value);
        if old != abi::VAL_HOLE {
            unsafe { abi::lithrt_gc_release(self.iso(), old) };
        }
    }
    pub(super) fn throw(self, value: abi::Value) {
        unsafe { abi::lithrt_gc_retain(value) };
        self.throw_owned(value);
    }
    /// The pending exception with its count, leaving none.
    pub(super) fn take_exception(self) -> Option<abi::Value> {
        let value = std::mem::replace(&mut self.s().exception, abi::VAL_HOLE);
        (value != abi::VAL_HOLE).then_some(value)
    }
    /// NAPI_PREAMBLE: calls that may run JS refuse while an exception is pending.
    pub(super) fn preamble(self) -> Res {
        if self.s().exception != abi::VAL_HOLE {
            return Err(napi_pending_exception);
        }
        Ok(())
    }
    /// An exception addon code left pending where no JS caller can receive it (a finalizer, a cleanup hook, an async
    /// completion): reported on stderr like Node's uncaught exception, then dropped.
    pub(super) fn uncaught(self, what: &str) {
        if let Some(value) = self.take_exception() {
            // while the loop runs, std rethrows it from a microtask: the runtime reports it and ends the process
            let raised = !self.s().closing
                && self.enter(|| unsafe { super::projection::hook(self, "raise", &[value]) }.is_ok());
            if !raised {
                let message = unsafe { super::error::describe(self, value) };
                eprintln!("lith: uncaught exception in a Node-API {what}: {message}");
            }
            unsafe { abi::lithrt_gc_release(self.iso(), value) };
        }
    }
    /// Hands the pending exception to the runtime at a JS boundary: STATUS_EXCEPTION when there was one.
    pub(super) fn rethrow(self) -> abi::Status {
        match self.take_exception() {
            Some(value) => unsafe {
                abi::lithrt_isolate_set_exception(self.iso(), value);
                abi::lithrt_gc_release(self.iso(), value);
                abi::STATUS_EXCEPTION
            },
            None => abi::STATUS_OK,
        }
    }
}

#[inline]
pub(super) fn handle(slot: usize) -> napi_value {
    ((slot + 1) << 3) as napi_value
}

/// One Node-API call: validates the environment, runs `f` without unwinding across C, records the last error.
pub(super) unsafe fn call(env: napi_env, f: impl FnOnce(E) -> Res) -> napi_status {
    if env.is_null() {
        return napi_invalid_arg;
    }
    let e = E(env);
    let status = match catch_unwind(AssertUnwindSafe(|| f(e))) {
        Ok(Ok(())) => napi_ok,
        Ok(Err(status)) => status,
        Err(_) => {
            let _ = e.fail::<()>(napi_generic_failure, "Rust panic inside a Node-API call");
            napi_generic_failure
        }
    };
    e.set_last(status);
    status
}

/// Writes an out parameter; a null pointer is `napi_invalid_arg` (Node's CHECK_ARG).
#[inline]
pub(super) unsafe fn put<T>(out: *mut T, value: T) -> Res {
    if out.is_null() {
        return Err(napi_invalid_arg);
    }
    out.write(value);
    Ok(())
}
#[inline]
pub(super) fn arg<T>(p: *const T) -> Res<*const T> {
    if p.is_null() {
        Err(napi_invalid_arg)
    } else {
        Ok(p)
    }
}

impl Drop for NapiEnv {
    fn drop(&mut self) {
        // Exit step 6: every handle, the exports and the pending exception give back their counts.
        let iso = self.iso;
        let mut values: Vec<_> = self.handles.drain(FIXED.len()..).collect();
        values.push(self.exports);
        if self.binding != abi::VAL_HOLE {
            values.push(self.binding);
        }
        values.append(&mut self.protos);
        if self.exception != abi::VAL_HOLE {
            values.push(self.exception);
        }
        for value in values {
            unsafe { abi::lithrt_gc_release(iso, value) };
        }
    }
}
