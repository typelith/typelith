//! Node-API Group 1 that is not loading (load.rs): last error, handle scopes, instance data, cleanup hooks, and
//! the environment's exit state machine.
use super::{
    env::{put, E},
    state::Finalizer,
    types::*,
};
use parking_lot::{Condvar, Mutex};
use std::sync::Arc;

/// An async cleanup hook's handle. The environment owns it until exit starts the hook; from then on the addon does, and
/// removing it (on any thread) says the hook is done.
pub struct AsyncCleanup {
    env: E,
    hook: napi_async_cleanup_hook,
    arg: *mut c_void,
    started: Option<Arc<Running>>,
}

/// How long exit waits for async cleanup hooks before it says so on stderr.
const SLOW_CLEANUP: std::time::Duration = std::time::Duration::from_secs(3);

/// The async cleanup hooks started and not yet done.
#[derive(Default)]
struct Running {
    count: Mutex<usize>,
    none: Condvar,
}

/// The Node version the host reports.
struct SyncVersion(napi_node_version);
// SAFETY: immutable, and `release` points at a static C string.
unsafe impl Sync for SyncVersion {}
static NODE_VERSION: SyncVersion = SyncVersion(napi_node_version { major: 26, minor: 13, patch: 1, release: c"lith".as_ptr() });

/// Reads the last error without replacing it (Node: the call itself leaves `last_error` as it was).
#[no_mangle]
pub unsafe extern "C" fn napi_get_last_error_info(env: napi_env, result: *mut *const napi_extended_error_info) -> napi_status {
    if env.is_null() || result.is_null() {
        return napi_invalid_arg;
    }
    result.write(E(env).last());
    napi_ok
}

napi! {
    fn napi_get_version(env, result: *mut u32) {
        put(result, NAPI_VERSION as u32)
    }
    fn napi_get_node_version(env, result: *mut *const napi_node_version) {
        put(result, &NODE_VERSION.0 as *const napi_node_version)
    }
    fn napi_open_handle_scope(env, result: *mut napi_handle_scope) {
        if result.is_null() {
            return Err(napi_invalid_arg);
        }
        put(result, env.open_scope(false) as napi_handle_scope)
    }
    fn napi_close_handle_scope(env, scope: napi_handle_scope) {
        env.close_scope(scope as usize)
    }
    fn napi_open_escapable_handle_scope(env, result: *mut napi_escapable_handle_scope) {
        if result.is_null() {
            return Err(napi_invalid_arg);
        }
        put(result, env.open_scope(true) as napi_escapable_handle_scope)
    }
    fn napi_close_escapable_handle_scope(env, scope: napi_escapable_handle_scope) {
        env.close_scope(scope as usize)
    }
    fn napi_escape_handle(env, scope: napi_escapable_handle_scope, escapee: napi_value, result: *mut napi_value) {
        let value = env.value(escapee)?;
        put(result, env.escape(scope as usize, value)?)
    }
    fn napi_get_instance_data(env, data: *mut *mut c_void) {
        put(data, env.s().instance.as_ref().map_or(std::ptr::null_mut(), |(data, _)| *data))
    }
    /// Replacing the data does not run the old finalizer (Node-API).
    fn napi_set_instance_data(env, data: *mut c_void, finalize_cb: napi_finalize, finalize_hint: *mut c_void) {
        env.s().instance = Some((data, Finalizer { env, cb: finalize_cb, data, hint: finalize_hint }));
        Ok(())
    }
    fn napi_add_env_cleanup_hook(env, fun: napi_cleanup_hook, arg: *mut c_void) {
        if fun.is_none() {
            return Err(napi_invalid_arg);
        }
        env.s().cleanup.push((fun, arg));
        Ok(())
    }
    fn napi_remove_env_cleanup_hook(env, fun: napi_cleanup_hook, arg: *mut c_void) {
        if fun.is_none() {
            return Err(napi_invalid_arg);
        }
        let hooks = &mut env.s().cleanup;
        if let Some(at) = hooks.iter().rposition(|&(f, a)| f.map(|f| f as usize) == fun.map(|f| f as usize) && a == arg) {
            hooks.remove(at);
        }
        Ok(())
    }
    fn napi_add_async_cleanup_hook(env, hook: napi_async_cleanup_hook, arg: *mut c_void, remove_handle: *mut napi_async_cleanup_hook_handle) {
        if hook.is_none() {
            return Err(napi_invalid_arg);
        }
        let handle = Box::into_raw(Box::new(AsyncCleanup { env, hook, arg, started: None }));
        env.s().async_cleanup.push(handle);
        if !remove_handle.is_null() {
            remove_handle.write(handle.cast());
        }
        Ok(())
    }
    fn napi_get_uv_event_loop(env, _loop: *mut *mut uv_loop_s) {
        env.fail(napi_generic_failure, "lith has no libuv loop: asynchronous Node-API work runs on the native async kernel")
    }
    fn napi_run_script(env, _script: napi_value, _result: *mut napi_value) {
        env.fail(napi_generic_failure, "lith compiles the whole program ahead of time and cannot evaluate a script")
    }
}

/// Takes no environment: the handle knows it. Removing a hook that exit has started says it is done, from any thread.
#[no_mangle]
pub unsafe extern "C" fn napi_remove_async_cleanup_hook(remove_handle: napi_async_cleanup_hook_handle) -> napi_status {
    if remove_handle.is_null() {
        return napi_invalid_arg;
    }
    let handle = remove_handle.cast::<AsyncCleanup>();
    if let Some(running) = (*handle).started.take() {
        drop(Box::from_raw(handle));
        let mut count = running.count.lock();
        *count -= 1;
        if *count == 0 {
            running.none.notify_all();
        }
        return napi_ok;
    }
    let hooks = &mut (*handle).env.s().async_cleanup;
    if let Some(at) = hooks.iter().position(|&h| h == handle) {
        hooks.remove(at);
        drop(Box::from_raw(handle));
    }
    napi_ok
}

/// The environment's exit, run in reverse load order before the isolate frees its heap:
/// 1. closing: no new async work or thread-safe function;
/// 2. thread-safe functions are aborted (queued items go to `call_js_cb(NULL, NULL, context, data)`, then their
///    finalizers run) and async work is cancelled (queued) or waited for (running), each completing exactly once;
/// 3. cleanup hooks, last registered first;
/// 4. async cleanup hooks, last registered first, then a wait until every one has removed its handle (as Node, without
///    limit: a hook that never does keeps the environment from ending; after SLOW_CLEANUP a line on stderr names the addon);
/// 5. due finalizers, then every finalizer the environment still owns, then the instance data's;
/// 6. references, unsettled promises, handles, exports and the pending exception give back their counts (then the caller frees it).
pub(super) unsafe fn exit(env: E) {
    env.s().closing = true;
    super::tsfn::exit(env);
    super::work::exit(env);
    while let Some((hook, arg)) = env.s().cleanup.pop() {
        if let Some(hook) = hook {
            env.enter(|| hook(arg));
            env.uncaught("cleanup hook");
        }
    }
    let running = Arc::<Running>::default();
    while let Some(handle) = env.s().async_cleanup.pop() {
        let AsyncCleanup { hook: Some(hook), arg, .. } = *handle else { unreachable!("registered without a hook") };
        *running.count.lock() += 1;
        (*handle).started = Some(running.clone());
        env.enter(|| hook(handle.cast(), arg)); // the handle may be gone when it returns
        env.uncaught("async cleanup hook");
    }
    let mut count = running.count.lock();
    if running.none.wait_while_for(&mut count, |count| *count != 0, SLOW_CLEANUP).timed_out() {
        eprintln!("lith: waiting for {} cleanup hook(s) of the addon {} to finish before exit", *count, env.s().file_url.to_string_lossy());
        running.none.wait_while(&mut count, |count| *count != 0);
    }
    drop(count);
    super::state::finalize_all(env);
    super::wrap::release_all(env);
    super::work::release_deferreds(env);
}
