//! What the Node-API runtime (`lith-core-napi`) needs from kernel internals: std byte objects built exactly as
//! byte results are, and Rust-owned ports whose callbacks see only the isolate.
use super::*;
pub use super::bytes::{slot_data as slots, STATE_BUFFER, STATE_KIND, VIEW_STATE};

fn with_scope<R>(iso: *mut abi::Isolate, f: impl for<'h> FnOnce(&mut Scope<'h>) -> Result<R>) -> Result<R> {
    // SAFETY: the caller is a Node-API call on the isolate's thread with the isolate entered.
    let mut context = unsafe { CallContext::from_runtime(NonNull::new(iso).ok_or(Error::ClosedScope)?) };
    let mut scope = context.scope()?;
    f(&mut scope)
}
/// One count for the caller, taken before the scope's pin goes away.
fn counted(value: &Managed<'_, Any>) -> abi::Value {
    unsafe { abi::lithrt_gc_retain(value.root.value) };
    value.root.value
}

/// Build a counted error with the same rooted arguments as native exports.
///
/// # Safety
/// The isolate is entered. Both borrowed values belong to it.
pub unsafe fn error(iso: *mut abi::Isolate, name: &str, message: abi::Value, code: abi::Value) -> Result<abi::Value> {
    with_scope(iso, |scope| {
        let message = scope.wrap(message);
        let code = scope.wrap(code);
        let name = String::new(scope, name)?.erase();
        let error = error::native_error(scope, [message, name, code], Vec::new())?;
        Ok(counted(&error))
    }).map_err(|error| match error {
        Error::Exception(_) => Error::Status(unsafe { real::raise(iso, error) }),
        _ => error,
    })
}

/// A std ArrayBuffer over the runtime Bytes `token`; the value carries one count.
///
/// # Safety
/// `iso` is the entered isolate of this thread and `token` a live Bytes object of its heap.
pub unsafe fn array_buffer(iso: *mut abi::Isolate, token: abi::Value) -> Result<abi::Value> {
    with_scope(iso, |scope| {
        let buffer = scope.wrap::<Bytes>(token).into_array_buffer(scope)?;
        Ok(counted(&buffer))
    })
}

/// A std Uint8Array over bytes `start .. start + count` of the ArrayBuffer `buffer` (storage `token`); the value carries
/// one count.
///
/// # Safety
/// As [`array_buffer`]; the caller has checked the window against the storage.
pub unsafe fn uint8_array(iso: *mut abi::Isolate, buffer: abi::Value, token: abi::Value, start: usize, count: usize) -> Result<abi::Value> {
    let start = i32::try_from(start).map_err(|_| Error::Message("Invalid typed array offset".into()))?;
    let count = i32::try_from(count).map_err(|_| Error::Message("Invalid typed array length".into()))?;
    with_scope(iso, |scope| {
        let view = bytes::uint8_view(scope, &scope.wrap::<Bytes>(token), &scope.wrap::<Any>(buffer), start, count)?;
        Ok(counted(&view))
    })
}

/// A keep-alive Rust-owned port (`once`: one value) whose callback runs on the isolate thread with the isolate.
///
/// # Safety
/// As [`array_buffer`].
pub unsafe fn port<T: Send + 'static>(
    iso: *mut abi::Isolate,
    once: bool,
    mut callback: impl FnMut(*mut abi::Isolate, Result<T>) + 'static,
) -> Result<Port<T>> {
    with_scope(iso, |scope| {
        owned_port(scope, once, move |scope, value, _| {
            callback(scope.state.iso, value);
            Ok(())
        })
    })
}
/// # Safety
/// As [`array_buffer`].
pub unsafe fn port_referenced<T>(iso: *mut abi::Isolate, port: &Port<T>, referenced: bool) -> Result<()> {
    with_scope(iso, |scope| port.set_referenced(scope, referenced))
}
/// # Safety
/// As [`array_buffer`].
pub unsafe fn port_close<T>(iso: *mut abi::Isolate, port: &Port<T>) -> Result<()> {
    with_scope(iso, |scope| port.close(scope))
}

/// Root the environment's binding before returning to compiled code.
///
/// # Safety
/// The callback must use the entered isolate only synchronously and return
/// a live value from its heap. The factory must belong to that same isolate.
pub unsafe fn project(
    scope: &Scope<'_>,
    factory: &Managed<'_, Any>,
    bind: impl FnOnce(*mut abi::Isolate, abi::Value) -> Result<abi::Value>,
) -> Result<Pinned<Any>> {
    match bind(scope.state.iso, factory.root.value) {
        Ok(value) => scope.wrap::<Any>(value).pin(),
        Err(Error::Status(abi::STATUS_EXCEPTION)) => Err(scope.take_exception()),
        Err(error) => Err(error),
    }
}
