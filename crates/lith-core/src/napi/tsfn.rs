//! Thread-safe functions (part of Node-API group 8).
//!
//! Any thread queues an item and posts one wake to a keep-alive Rust-owned port; the isolate thread takes one item per
//! wake and hands it to `call_js_cb` (or calls the function with no arguments). Releasing the last thread (or an abort)
//! closes the function: the isolate drains what is queued (an abort, or the environment's exit, hands each remaining
//! item to `call_js_cb(NULL, NULL, context, data)` instead), runs the finalizer and closes the port. The handle stays
//! valid until both the isolate has finalized it and no thread holds it any more, whichever comes last frees it.
use super::{
    env::{arg, put, Res, E},
    rt,
    types::*,
};
use crate::kernel::{napi_bridge, Port};
use lith_abi as abi;
use parking_lot::{Condvar, Mutex};
use std::collections::VecDeque;

struct Inner {
    queue: VecDeque<usize>,
    threads: usize,
    closing: bool,
    aborted: bool,
    finalized: bool,
    /// Taken (closed) by the isolate when it finalizes; other threads post through it under the lock.
    port: Option<Port<()>>,
}
pub(super) struct Tsfn {
    inner: Mutex<Inner>,
    space: Condvar,
    max: usize,
    context: *mut c_void,
    // Isolate thread only:
    env: E,
    /// The JS function (one count), or hole.
    func: abi::Value,
    call_js: napi_threadsafe_function_call_js,
    finalize: napi_finalize,
    finalize_data: *mut c_void,
}

/// Frees `tsfn` once it is both finalized and released by every thread.
unsafe fn free_if_done(tsfn: *mut Tsfn, inner: parking_lot::MutexGuard<'_, Inner>) {
    let done = inner.finalized && inner.threads == 0;
    drop(inner);
    if done {
        drop(Box::from_raw(tsfn));
    }
}

/// Finalizes on the isolate thread: queued items go to `call_js_cb(NULL, NULL, ...)` when aborting.
unsafe fn finalize(tsfn: *mut Tsfn, abort: bool) {
    let env = (*tsfn).env;
    let (rest, port, aborted): (Vec<usize>, _, bool) = {
        let mut inner = (*tsfn).inner.lock();
        if inner.finalized {
            return;
        }
        inner.closing = true;
        inner.aborted |= abort;
        (inner.queue.drain(..).collect(), inner.port.take(), inner.aborted)
    };
    (*tsfn).space.notify_all();
    if aborted {
        if let Some(call_js) = (*tsfn).call_js {
            for data in rest {
                call_js(std::ptr::null_mut(), std::ptr::null_mut(), (*tsfn).context, data as *mut c_void);
            }
        }
    }
    if let Some(cb) = (*tsfn).finalize {
        let (data, hint) = ((*tsfn).finalize_data, (*tsfn).context);
        env.enter(|| cb(env.0, data, hint));
        env.uncaught("thread-safe function finalizer");
    }
    if (*tsfn).func != abi::VAL_HOLE {
        abi::lithrt_gc_release(env.iso(), std::mem::replace(&mut (*tsfn).func, abi::VAL_HOLE));
    }
    if let Some(port) = port {
        let _ = napi_bridge::port_close(env.iso(), &port);
    }
    env.s().tsfns.remove(&(tsfn as usize));
    let mut inner = (*tsfn).inner.lock();
    inner.finalized = true;
    free_if_done(tsfn, inner);
}

/// One wake on the isolate thread: dispatch one item, or finalize once closed and drained.
unsafe fn wake(tsfn: *mut Tsfn) {
    let (item, finish, abort) = {
        let mut inner = (*tsfn).inner.lock();
        if inner.finalized {
            return;
        }
        let item = if inner.aborted { None } else { inner.queue.pop_front() };
        (item, inner.closing && (inner.aborted || inner.queue.is_empty()), inner.aborted)
    };
    if let Some(data) = item {
        (*tsfn).space.notify_one();
        let env = (*tsfn).env;
        let func = (*tsfn).func;
        env.enter(|| {
            let js = if func == abi::VAL_HOLE { std::ptr::null_mut() } else { env.push(func) };
            match (*tsfn).call_js {
                Some(call_js) => call_js(env.0, js, (*tsfn).context, data as *mut c_void),
                None if func != abi::VAL_HOLE => {
                    let undefined = abi::VAL_UNDEFINED;
                    if super::function::call_value(env, undefined, func, &[]).is_err() {
                        // The exception stays pending on env and is reported below.
                    }
                }
                None => {}
            }
        });
        env.uncaught("thread-safe function call");
    }
    if finish {
        finalize(tsfn, abort);
    }
}

/// Exit step 2 for thread-safe functions: every one is aborted.
pub(super) unsafe fn exit(env: E) {
    for tsfn in std::mem::take(&mut env.s().tsfns) {
        finalize(tsfn as *mut Tsfn, true);
    }
}

unsafe fn referenced(env: E, func: napi_threadsafe_function, referenced: bool) -> Res {
    let tsfn = tsfn_of(func)?;
    let inner = (*tsfn).inner.lock();
    if let Some(port) = &inner.port {
        napi_bridge::port_referenced(env.iso(), port, referenced).map_err(|_| napi_generic_failure)?;
    }
    Ok(())
}
fn tsfn_of(func: napi_threadsafe_function) -> Res<*mut Tsfn> {
    if func.is_null() {
        return Err(napi_invalid_arg);
    }
    Ok(func.cast())
}

napi! {
    fn napi_create_threadsafe_function(env, func: napi_value, _async_resource: napi_value, async_resource_name: napi_value, max_queue_size: usize, initial_thread_count: usize, thread_finalize_data: *mut c_void, thread_finalize_cb: napi_finalize, context: *mut c_void, call_js_cb: napi_threadsafe_function_call_js, result: *mut napi_threadsafe_function) {
        arg(result)?;
        if async_resource_name.is_null() || initial_thread_count == 0 {
            return Err(napi_invalid_arg);
        }
        let function = if func.is_null() {
            if call_js_cb.is_none() {
                return Err(napi_invalid_arg);
            }
            abi::VAL_HOLE
        } else {
            let f = env.value(func)?;
            if !rt::is_function(env, f) {
                return Err(napi_function_expected);
            }
            f
        };
        if env.s().closing {
            return Err(napi_closing);
        }
        let tsfn = Box::into_raw(Box::new(Tsfn {
            inner: Mutex::new(Inner { queue: VecDeque::new(), threads: initial_thread_count, closing: false, aborted: false, finalized: false, port: None }),
            space: Condvar::new(),
            max: max_queue_size,
            context,
            env,
            func: function,
            call_js: call_js_cb,
            finalize: thread_finalize_cb,
            finalize_data: thread_finalize_data,
        }));
        let token = tsfn as usize;
        match napi_bridge::port(env.iso(), false, move |_, _: crate::kernel::Result<()>| wake(token as *mut Tsfn)) {
            Ok(port) => (*tsfn).inner.lock().port = Some(port),
            Err(_) => {
                drop(Box::from_raw(tsfn));
                return Err(napi_generic_failure);
            }
        }
        abi::lithrt_gc_retain(function);
        env.s().tsfns.insert(token);
        put(result, tsfn.cast())
    }
    fn napi_unref_threadsafe_function(env, func: napi_threadsafe_function) {
        referenced(env, func, false)
    }
    fn napi_ref_threadsafe_function(env, func: napi_threadsafe_function) {
        referenced(env, func, true)
    }
}

#[no_mangle]
pub unsafe extern "C" fn napi_get_threadsafe_function_context(func: napi_threadsafe_function, result: *mut *mut c_void) -> napi_status {
    let Ok(tsfn) = tsfn_of(func) else { return napi_invalid_arg };
    if result.is_null() {
        return napi_invalid_arg;
    }
    result.write((*tsfn).context);
    napi_ok
}

/// Any thread. A blocking call on a full queue waits for space; a closed function answers `napi_closing`.
#[no_mangle]
pub unsafe extern "C" fn napi_call_threadsafe_function(func: napi_threadsafe_function, data: *mut c_void, is_blocking: napi_threadsafe_function_call_mode) -> napi_status {
    let Ok(tsfn) = tsfn_of(func) else { return napi_invalid_arg };
    let mut inner = (*tsfn).inner.lock();
    loop {
        if inner.threads == 0 {
            return napi_invalid_arg;
        }
        if inner.closing {
            // as Node: the refusal is this thread's release, so it must not release again
            inner.threads -= 1;
            free_if_done(tsfn, inner);
            return napi_closing;
        }
        if (*tsfn).max == 0 || inner.queue.len() < (*tsfn).max {
            break;
        }
        if is_blocking != napi_tsfn_blocking {
            return napi_queue_full;
        }
        (*tsfn).space.wait(&mut inner);
    }
    inner.queue.push_back(data as usize);
    match &inner.port {
        Some(port) if port.post_owned(()).is_ok() => napi_ok,
        _ => {
            inner.queue.pop_back();
            inner.threads -= 1;
            inner.closing = true;
            (*tsfn).space.notify_all();
            free_if_done(tsfn, inner);
            napi_closing
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn napi_acquire_threadsafe_function(func: napi_threadsafe_function) -> napi_status {
    let Ok(tsfn) = tsfn_of(func) else { return napi_invalid_arg };
    let mut inner = (*tsfn).inner.lock();
    if inner.closing {
        return napi_closing;
    }
    inner.threads += 1;
    napi_ok
}

/// Any thread. The last release (or `napi_tsfn_abort`) closes the function; the isolate finalizes it.
#[no_mangle]
pub unsafe extern "C" fn napi_release_threadsafe_function(func: napi_threadsafe_function, mode: napi_threadsafe_function_release_mode) -> napi_status {
    let Ok(tsfn) = tsfn_of(func) else { return napi_invalid_arg };
    let mut inner = (*tsfn).inner.lock();
    if inner.threads == 0 {
        return napi_invalid_arg;
    }
    inner.threads -= 1;
    let close = inner.threads == 0 || mode == napi_tsfn_abort;
    let wake_isolate = close && !inner.closing && !inner.finalized;
    if close {
        inner.closing = true;
        inner.aborted |= mode == napi_tsfn_abort;
    }
    if inner.finalized {
        free_if_done(tsfn, inner);
        return napi_ok;
    }
    // Still under the lock: the isolate cannot finalize and free the function before these are done.
    (*tsfn).space.notify_all();
    if wake_isolate {
        if let Some(port) = &inner.port {
            let _ = port.post_owned(());
        }
    }
    drop(inner);
    napi_ok
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    unsafe extern "C" fn record_aborted_call(
        env: napi_env,
        js_cb: napi_value,
        context: *mut c_void,
        data: *mut c_void,
    ) {
        assert!(env.is_null() && js_cb.is_null());
        let counter = &*(context as *const AtomicUsize);
        counter.fetch_add(data as usize, Ordering::SeqCst);
    }

    #[test]
    fn closing_post_pops_item_and_finalize_only_drains_on_abort() {
        let mut dummy_env = super::super::env::NapiEnv::dummy_for_test();
        let env = E(&mut **dummy_env);
        let counter = AtomicUsize::new(0);

        // 1) When port wake fails (port is None), napi_call_threadsafe_function pops the
        // rejected item so a subsequent abort finalize does NOT invoke call_js(NULL, NULL, ...) on it.
        let tsfn = Box::into_raw(Box::new(Tsfn {
            inner: Mutex::new(Inner {
                queue: VecDeque::new(),
                threads: 1,
                closing: false,
                aborted: false,
                finalized: false,
                port: None,
            }),
            space: Condvar::new(),
            max: 0,
            context: (&counter as *const AtomicUsize).cast_mut().cast(),
            env,
            func: abi::VAL_HOLE,
            call_js: Some(record_aborted_call),
            finalize: None,
            finalize_data: std::ptr::null_mut(),
        }));
        env.s().tsfns.insert(tsfn as usize);
        let status = unsafe { napi_call_threadsafe_function(tsfn.cast(), 10usize as *mut c_void, 0) };
        assert_eq!(status, napi_closing);
        unsafe { finalize(tsfn, true) };
        assert_eq!(counter.load(Ordering::SeqCst), 0);

        // 2) Non-aborted finalize does NOT invoke call_js(NULL, NULL, ...), whereas aborted finalize DOES.
        for (abort, expected) in [(false, 0usize), (true, 77usize)] {
            counter.store(0, Ordering::SeqCst);
            let mut q = VecDeque::new();
            q.push_back(77);
            let tsfn = Box::into_raw(Box::new(Tsfn {
                inner: Mutex::new(Inner {
                    queue: q,
                    threads: 0,
                    closing: true,
                    aborted: false,
                    finalized: false,
                    port: None,
                }),
                space: Condvar::new(),
                max: 0,
                context: (&counter as *const AtomicUsize).cast_mut().cast(),
                env,
                func: abi::VAL_HOLE,
                call_js: Some(record_aborted_call),
                finalize: None,
                finalize_data: std::ptr::null_mut(),
            }));
            env.s().tsfns.insert(tsfn as usize);
            unsafe { finalize(tsfn, abort) };
            assert_eq!(counter.load(Ordering::SeqCst), expected);
        }
    }
}
