//! Node-API Group 8 except thread-safe functions (tsfn.rs): promises, async work, async contexts and callback scopes.
//!
//! Async work runs its `execute` on the shared blocking pool (`lith_core::exec`, the pool lith-io uses) and its
//! `complete` on the isolate thread through a keep-alive Rust-owned port, so the isolate's event loop waits for it.
//! There are no async hooks: async contexts and callback scopes only keep their pairing honest.
use super::{
    env::{arg, put, Res, E},
    rt,
    types::*,
};
use crate::kernel::{napi_bridge, Port};
use lith_abi as abi;
use parking_lot::{Condvar, Mutex};
use std::sync::Arc;

struct Deferred {
    resolve: abi::Value,
    reject: abi::Value,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    Queued,
    Running,
    Done,
    Cancelled,
}
struct Shared {
    phase: Mutex<Phase>,
    done: Condvar,
}
pub(super) struct Work {
    env: E,
    execute: napi_async_execute_callback,
    complete: napi_async_complete_callback,
    data: *mut c_void,
    shared: Arc<Shared>,
    port: Option<Port<()>>,
    /// `complete` already ran for the current queueing.
    completed: bool,
    /// `napi_delete_async_work` came while queued or running: freed after completion.
    deleted: bool,
}
struct Job {
    env: usize,
    execute: unsafe extern "C" fn(napi_env, *mut c_void),
    data: usize,
}

fn work_of(e: E, work: napi_async_work) -> Res<*mut Work> {
    if work.is_null() || !e.s().works.contains(&(work as usize)) {
        return Err(napi_invalid_arg);
    }
    Ok(work.cast())
}
/// Runs `complete` once for the current queueing (isolate thread).
unsafe fn complete(work: *mut Work, status: napi_status) {
    if (*work).completed {
        return;
    }
    (*work).completed = true;
    if let Some(port) = (*work).port.take() {
        let _ = napi_bridge::port_close((*work).env.iso(), &port);
    }
    // The callback may delete or requeue the work. Never dereference it
    // afterwards, including when the allocator reuses its address.
    let Work { env, complete, data, deleted, .. } = *work;
    if deleted {
        env.s().works.remove(&(work as usize));
        drop(Box::from_raw(work));
    }
    if let Some(cb) = complete {
        env.enter(|| cb(env.0, status, data));
        env.uncaught("async work completion");
    }
}
/// The port's delivery: the work finished (or was cancelled) on the pool.
unsafe fn delivered(work: usize) {
    let work = work as *mut Work;
    let shared = &(*work).shared;
    let phase = *shared.phase.lock();
    complete(work, if phase == Phase::Cancelled { napi_cancelled } else { napi_ok });
}

/// Exit step 2 for async work: queued work is cancelled and running work waited for; each completes once, now.
pub(super) unsafe fn exit(env: E) {
    // one at a time: `complete` may delete the other handles, and its own
    let mut left: Vec<usize> = env.s().works.iter().copied().collect();
    while let Some(handle) = left.pop() {
        if !env.s().works.contains(&handle) {
            continue;
        }
        let work = handle as *mut Work;
        let shared = (*work).shared.clone();
        let status = {
            let mut phase = shared.phase.lock();
            if *phase == Phase::Queued {
                *phase = Phase::Cancelled;
            }
            while *phase == Phase::Running {
                shared.done.wait(&mut phase);
            }
            if *phase == Phase::Cancelled { napi_cancelled } else { napi_ok }
        };
        if let Some(port) = (*work).port.take() {
            let _ = napi_bridge::port_close(env.iso(), &port);
        }
        if matches!(*shared.phase.lock(), Phase::Done | Phase::Cancelled) {
            (*work).deleted = false;
            complete(work, status);
        }
        if env.s().works.remove(&handle) {
            drop(Box::from_raw(work));
        }
    }
}

napi! {
    fn napi_create_promise(env, deferred: *mut napi_deferred, promise: *mut napi_value) {
        arg(deferred)?;
        arg(promise)?;
        let Some(factory) = rt::std_global(env, "Promise")? else {
            return env.fail(napi_generic_failure, "the program has no std Promise");
        };
        let resolvers = rt::reflect_call(env, factory, "withResolvers", &[])?;
        env.push(resolvers);
        let field = |name: &str| -> Res<abi::Value> {
            let key = rt::string(env, name)?;
            Ok(abi::lithrt_object_get_own(env.iso(), resolvers, rt::ptr(key)))
        };
        let (p, resolve, reject) = (field("promise")?, field("resolve")?, field("reject")?);
        abi::lithrt_gc_retain(resolve);
        abi::lithrt_gc_retain(reject);
        let d = Box::into_raw(Box::new(Deferred { resolve, reject }));
        env.s().deferreds.insert(d as usize);
        deferred.write(d.cast());
        put(promise, env.push(p))
    }
    fn napi_resolve_deferred(env, deferred: napi_deferred, resolution: napi_value) {
        settle(env, deferred, resolution, true)
    }
    fn napi_reject_deferred(env, deferred: napi_deferred, rejection: napi_value) {
        settle(env, deferred, rejection, false)
    }
    fn napi_is_promise(env, value: napi_value, is_promise: *mut bool) {
        put(is_promise, rt::brand(env, env.value(value)?) == abi::STD_BRAND_PROMISE)
    }
    fn napi_create_async_work(env, _async_resource: napi_value, _async_resource_name: napi_value, execute: napi_async_execute_callback, complete: napi_async_complete_callback, data: *mut c_void, result: *mut napi_async_work) {
        arg(result)?;
        if execute.is_none() {
            return Err(napi_invalid_arg);
        }
        let work = Box::into_raw(Box::new(Work {
            env,
            execute,
            complete,
            data,
            shared: Arc::new(Shared { phase: Mutex::new(Phase::Idle), done: Condvar::new() }),
            port: None,
            completed: false,
            deleted: false,
        }));
        env.s().works.insert(work as usize);
        put(result, work.cast())
    }
    fn napi_delete_async_work(env, work: napi_async_work) {
        let work = work_of(env, work)?;
        let shared = &(*work).shared;
        let phase = *shared.phase.lock();
        if phase != Phase::Idle && !(*work).completed {
            (*work).deleted = true;
            return Ok(());
        }
        env.s().works.remove(&(work as usize));
        drop(Box::from_raw(work));
        Ok(())
    }
    fn napi_queue_async_work(env, work: napi_async_work) {
        let work = work_of(env, work)?;
        if env.s().closing {
            return Err(napi_closing);
        }
        let shared = (*work).shared.clone();
        if *shared.phase.lock() != Phase::Idle && !(*work).completed {
            return Err(napi_generic_failure);
        }
        // Do all fallible setup before publishing Queued.
        let runtime = crate::exec::shared_runtime();
        let job = Job { env: env.0 as usize, execute: (*work).execute.expect("checked at creation"), data: (*work).data as usize };
        let token = work as usize;
        let port = napi_bridge::port(env.iso(), true, move |_, _: crate::kernel::Result<()>| delivered(token))
            .map_err(|_| napi_generic_failure)?;
        let sender = port.clone();
        (*work).port = Some(port);
        (*work).completed = false;
        *shared.phase.lock() = Phase::Queued;
        let completion = Completion { shared, notify: move || { let _ = sender.post_owned(()); } };
        runtime.spawn_blocking(move || completion.run(|| {
            // SAFETY: exit waits for a running callback. An extern "C" abort
            // terminates the process and cannot unwind through this guard.
            unsafe { (job.execute)(job.env as napi_env, job.data as *mut c_void) };
        }));
        Ok(())
    }
    /// Only queued work can be cancelled; it completes with `napi_cancelled`.
    fn napi_cancel_async_work(env, work: napi_async_work) {
        let work = work_of(env, work)?;
        let shared = &(*work).shared;
        let mut phase = shared.phase.lock();
        if *phase != Phase::Queued {
            return Err(napi_generic_failure);
        }
        *phase = Phase::Cancelled;
        Ok(())
    }
    fn napi_async_init(env, _async_resource: napi_value, _async_resource_name: napi_value, result: *mut napi_async_context) {
        put(result, Box::into_raw(Box::new(0u8)).cast())
    }
    fn napi_async_destroy(env, async_context: napi_async_context) {
        arg(async_context)?;
        drop(Box::from_raw(async_context.cast::<u8>()));
        Ok(())
    }
    fn napi_make_callback(env, _async_context: napi_async_context, recv: napi_value, func: napi_value, argc: usize, argv: *const napi_value, result: *mut napi_value) {
        env.preamble()?;
        let this = env.value(recv)?;
        let function = env.value(func)?;
        if !rt::is_function(env, function) {
            return Err(napi_function_expected);
        }
        let args = env.values(argv, argc)?;
        let value = super::function::call_value(env, this, function, &args)?;
        if !result.is_null() {
            result.write(env.push(value));
        }
        Ok(())
    }
    fn napi_open_callback_scope(env, _resource_object: napi_value, _context: napi_async_context, result: *mut napi_callback_scope) {
        arg(result)?;
        env.s().callback_scopes += 1;
        put(result, env.s().callback_scopes as usize as napi_callback_scope)
    }
    fn napi_close_callback_scope(env, scope: napi_callback_scope) {
        arg(scope)?;
        let depth = &mut env.s().callback_scopes;
        if *depth == 0 {
            return Err(napi_callback_scope_mismatch);
        }
        *depth -= 1;
        Ok(())
    }
}

unsafe fn settle(e: E, deferred: napi_deferred, value: napi_value, fulfil: bool) -> Res {
    arg(deferred)?;
    let v = e.value(value)?;
    if !e.s().deferreds.remove(&(deferred as usize)) {
        return Err(napi_invalid_arg); // settled already
    }
    let d = Box::from_raw(deferred.cast::<Deferred>());
    let result = rt::call(e, if fulfil { d.resolve } else { d.reject }, &[v]);
    release(e, *d);
    result.map(|_| ())
}
unsafe fn release(e: E, d: Deferred) {
    abi::lithrt_gc_release(e.iso(), d.resolve);
    abi::lithrt_gc_release(e.iso(), d.reject);
}
/// Exit step 6 for promises the addon never settled (its cleanup hooks still could).
pub(super) unsafe fn release_deferreds(e: E) {
    for d in std::mem::take(&mut e.s().deferreds) {
        release(e, *Box::from_raw(d as *mut Deferred));
    }
}

// Captured before submission, so even dropping an unstarted closure wakes
// the isolate. Only delivery or isolate teardown may close the actual port.
struct Completion<F: FnMut()> {
    shared: Arc<Shared>,
    notify: F,
}

impl<F: FnMut()> Completion<F> {
    fn run(self, execute: impl FnOnce()) {
        {
            let mut phase = self.shared.phase.lock();
            if *phase != Phase::Queued {
                return;
            }
            *phase = Phase::Running;
        }
        execute();
    }
}

impl<F: FnMut()> Drop for Completion<F> {
    fn drop(&mut self) {
        {
            let mut phase = self.shared.phase.lock();
            if *phase != Phase::Cancelled {
                *phase = Phase::Done;
            }
        }
        self.shared.done.notify_all();
        (self.notify)();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rust_unwind_finishes_and_posts() {
        let shared = Arc::new(Shared { phase: Mutex::new(Phase::Queued), done: Condvar::new() });
        let mut posts = 0;
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            Completion { shared: shared.clone(), notify: || posts += 1 }.run(|| panic!("Rust worker"));
        }));
        assert!(result.is_err());
        assert!(*shared.phase.lock() == Phase::Done);
        assert_eq!(posts, 1);
    }

    #[test]
    fn cancelled_and_unstarted_jobs_post_once() {
        let shared = Arc::new(Shared { phase: Mutex::new(Phase::Queued), done: Condvar::new() });
        let mut posts = 0;
        drop(Completion { shared: shared.clone(), notify: || posts += 1 });
        assert!(*shared.phase.lock() == Phase::Done);
        *shared.phase.lock() = Phase::Cancelled;
        Completion { shared: shared.clone(), notify: || posts += 1 }.run(|| panic!("cancelled job ran"));
        assert!(*shared.phase.lock() == Phase::Cancelled);
        assert_eq!(posts, 2);
    }

    #[cfg(unix)]
    #[test]
    fn foreign_abort_terminates_child() {
        use std::os::unix::process::ExitStatusExt;
        extern "C" fn abort() {
            std::process::abort();
        }
        if std::env::var_os("LITH_TEST_ABORT_WORK").is_some() {
            let shared = Arc::new(Shared { phase: Mutex::new(Phase::Queued), done: Condvar::new() });
            Completion { shared, notify: || std::process::exit(1) }.run(|| { abort(); });
            return;
        }
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .arg("foreign_abort_terminates_child")
            .env("LITH_TEST_ABORT_WORK", "1")
            .status().unwrap();
        assert_eq!(status.signal(), Some(libc::SIGABRT));
    }
}
