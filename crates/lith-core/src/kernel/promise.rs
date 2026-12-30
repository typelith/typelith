//! Async exports use static callbacks and an ONCE|KEEP_ALIVE port. The runtime knows no Promise.
use super::*;
use parking_lot::Mutex;
use std::{
    future::Future,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::{Arc, Weak, atomic::{AtomicU8, Ordering}},
    task::Poll,
};
pub struct Promise<T> {
    object: SendPinned<Any>,
    _result: PhantomData<fn() -> T>,
}
impl<T> Promise<T> {
    pub fn get<'h>(&self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        self.object.get(scope)
    }
}
impl<T: 'static> ValueCodec for Promise<T> {
    fn await_return() -> bool {
        false
    }
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        self.object.get(scope)
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        Ok(Self {
            object: value.pin()?.into_send()?,
            _result: PhantomData,
        })
    }
}
#[repr(u8)]
#[derive(Clone, Copy)]
enum State { Pending, Complete, Reject, Cancel, IsolateDestroyed }

struct Slot<T> {
    state: AtomicU8,
    result: Mutex<Option<Result<T>>>,
}
impl<T> Slot<T> {
    fn new() -> Self {
        Self { state: AtomicU8::new(State::Pending as u8), result: Mutex::new(None) }
    }
    fn finish_once(&self, state: State, result: Option<Result<T>>) -> bool {
        if self.state.compare_exchange(State::Pending as u8, state as u8,
            Ordering::AcqRel, Ordering::Acquire).is_err() {
            return false;
        }
        // The winning producer posts its wake only after publishing the result.
        // If teardown races this store, the producer drops the last Arc.
        *self.result.lock() = result;
        true
    }
}
struct Settlers<T> {
    deliver: Box<dyn Fn(&mut Scope<'_>, Result<T>) -> Result<()>>,
    slot: Arc<Slot<T>>,
}
impl<T> Drop for Settlers<T> {
    fn drop(&mut self) {
        self.slot.finish_once(State::IsolateDestroyed, None);
    }
}
struct Completion<T> {
    port: Port<Payload>,
    slot: Weak<Slot<T>>,
}
impl<T> Completion<T> {
    fn finish(&self, state: State, result: Result<T>) {
        if let Some(slot) = self.slot.upgrade() {
            if slot.finish_once(state, Some(result)) {
                self.port.post_message(Message {
                    status: abi::STATUS_OK,
                    payload: Immediate::Undefined.into(),
                });
            }
        }
    }
}
impl<T> Drop for Completion<T> {
    fn drop(&mut self) {
        self.finish(State::Cancel, Err(Error::Cancelled));
    }
}
fn encode_result<'h, T>(
    scope: &mut Scope<'h>, result: Result<T>,
    encode: impl FnOnce(T, &Scope<'h>) -> Result<Managed<'h, Any>>,
) -> Result<(bool, Managed<'h, Any>)> {
    let result = catch_unwind(AssertUnwindSafe(|| result.and_then(|value| encode(value, scope))))
        .unwrap_or_else(|_| Err(Error::Message("Rust panic encoding async result".into())));
    match result {
        Ok(value) => Ok((false, value)),
        Err(error) => Ok((true, error.into_value(scope)?)),
    }
}

/// Only the isolate-side port callback retains code pointers and the promise.
/// A background producer cannot access the image or the managed heap.
#[doc(hidden)]
pub struct StaticCompletion {
    settle: abi::NativeCompletion,
    project: Option<abi::NativeProjection>,
}
impl StaticCompletion {
    /// # Safety
    /// Compiler entries belong to the caller's live program and match the export.
    pub unsafe fn new(settle: abi::NativeCompletion, project: Option<abi::NativeProjection>) -> Self {
        Self { settle, project }
    }
    pub fn scalar<T: ValueCodec + Send>(&self, scope: &mut Scope<'_>, future: impl Future<Output=Result<T>> + Send + 'static) -> Result<Promise<T>> {
        let project = self.project;
        self.start(scope, future, move |value, scope| {
            let value = value.encode(scope)?;
            let Some(project) = project else { return Ok(value) };
            // A stream result is one rooted opaque Value, projected on the
            // isolate before settling. Never project a rejection.
            let raw = unsafe { project(scope.state.iso, std::ptr::addr_of!(value.root.value).cast()) };
            if raw == abi::VAL_EXCEPTION { return Err(scope.take_exception()); }
            Ok(scope.wrap(raw))
        })
    }
    pub fn record<T: record::Record>(&self, scope: &mut Scope<'_>, future: impl Future<Output=Result<T>> + Send + 'static) -> Result<Promise<T>> {
        let project = self.project.ok_or(Error::Status(abi::STATUS_INVALID_ARGUMENT))?;
        self.start(scope, future, move |value, scope| record::project(value, scope, project))
    }
    fn start<T: Send + 'static>(
        &self, scope: &mut Scope<'_>, future: impl Future<Output=Result<T>> + Send + 'static,
        encode: impl for<'h> Fn(T, &Scope<'h>) -> Result<Managed<'h, Any>> + 'static,
    ) -> Result<Promise<T>> {
        let settle = self.settle;
        let undef = abi::VAL_UNDEFINED;
        let raw = unsafe { settle(scope.state.iso, undef, undef, undef) };
        if raw == abi::VAL_EXCEPTION { return Err(scope.take_exception()); }
        let object = scope.wrap::<Any>(raw);
        let root = object.pin()?;
        let promise = Promise::decode(object)?;
        spawn_on_port(scope, future, move |scope, result| {
            let promise = root.get(scope)?;
            let (reject, value) = encode_result(scope, result, &encode)?;
            let flag = if reject { abi::VAL_TRUE } else { abi::VAL_FALSE };
            let status = unsafe { settle(scope.state.iso, promise.root.value, value.root.value, flag) };
            if status == abi::VAL_EXCEPTION { return Err(scope.take_exception()); }
            Ok(())
        })?;
        Ok(promise)
    }
}

#[doc(hidden)]
#[macro_export]
macro_rules! native_completion_entry {
    ($name:ident, $symbol:literal, $argc:expr, $result:ty, |$cb:ident| $body:expr) => {
        #[doc(hidden)]
        #[allow(non_snake_case)]
        #[export_name = $symbol]
        pub unsafe extern "C" fn $name(
            iso: *mut $crate::kernel::entry::raw::Isolate,
            args: *const $crate::kernel::entry::raw::Value,
            argc: u32, out: *mut $crate::kernel::entry::raw::Value,
            settle: $crate::kernel::entry::raw::NativeCompletion,
            project: Option<$crate::kernel::entry::raw::NativeProjection>,
        ) -> $crate::kernel::Status {
            let $cb = unsafe { $crate::kernel::StaticCompletion::new(settle, project) };
            unsafe { $crate::kernel::entry::invoke::<$result>(iso, args, argc, out, $argc, $body) }
        }
    };
}

fn spawn_on_port<T: Send + 'static>(
    scope: &mut Scope<'_>, future: impl Future<Output=Result<T>> + Send + 'static,
    deliver: impl Fn(&mut Scope<'_>, Result<T>) -> Result<()> + 'static,
) -> Result<()> {
    let slot = Arc::new(Slot::new());
    let sender = Arc::downgrade(&slot);
    let mut native = NativeValue::new(Settlers::<T> { deliver: Box::new(deliver), slot });
    native.invoke = Some(|native, scope, _args| {
        let settlers = native.value.downcast_ref::<Settlers<T>>().unwrap();
        let result = settlers.slot.result.lock().take()
            .ok_or(Error::Status(abi::STATUS_INVALID_ARGUMENT))?;
        (settlers.deliver)(scope, result)?;
        Ok(scope.immediate(Immediate::Undefined))
    });
    let reference = scope.isolate_reference()?;
    let callback = unsafe {
        real::BRIDGE.allocate_native(scope.state.heap()?, native, true)?
    };
    let id = unsafe {
        abi::lithrt_port_open(
            scope.state.iso,
            ptr(callback),
            abi::PORT_ONCE | abi::PORT_KEEP_ALIVE,
        )
    };
    if id.0 == 0 {
        return Err(Error::ClosedScope);
    }
    let port = Port::<Payload> {
        reference,
        id,
        encode: None,
        queue: None,
        _args: PhantomData,
    };
    // Construct the cancellation guard before spawn: a task can be dropped
    // without ever reaching its first poll.
    let completion = Completion { port, slot: sender };
    crate::exec::spawn(async move {
        let mut future = std::pin::pin!(future);
        let result = std::future::poll_fn(|cx| {
            match catch_unwind(AssertUnwindSafe(|| future.as_mut().poll(cx))) {
                Ok(Poll::Ready(result)) => Poll::Ready(result),
                Ok(Poll::Pending) => Poll::Pending,
                Err(_) => Poll::Ready(Err(Error::Message(
                    "Rust panic at async lith boundary".into(),
                ))),
            }
        })
        .await;
        completion.finish(if result.is_ok() { State::Complete } else { State::Reject }, result);
    });
    Ok(())
}
impl<A: Arguments + Send, R: ValueCodec + Send> Function<A, R> {
    pub fn new_async<'h, F: Future<Output = Result<R>> + Send + 'static>(
        scope: &Scope<'h>,
        completion: StaticCompletion,
        mut f: impl FnMut(A) -> F + 'static,
    ) -> Result<Managed<'h, Function<A, Promise<R>>>> {
        Function::new_scoped(scope, move |scope, args| completion.scalar(scope, f(args)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_terminal_state_can_publish() {
        let slot = Slot::<u32>::new();
        assert!(slot.finish_once(State::Complete, Some(Ok(42))));
        assert!(!slot.finish_once(State::Cancel, Some(Err(Error::Cancelled))));
        assert_eq!(slot.result.lock().take().unwrap().unwrap(), 42);
        assert!(!slot.finish_once(State::Reject, Some(Err(Error::ClosedScope))));
        assert!(slot.result.lock().is_none());
    }

    #[test]
    fn cancellation_and_teardown_drop_late_values() {
        for state in [State::Cancel, State::IsolateDestroyed] {
            let slot = Arc::new(Slot::new());
            let late = slot.clone();
            let value = Arc::new(());
            let observer = Arc::downgrade(&value);
            assert!(slot.finish_once(state, None));
            drop(slot);
            std::thread::spawn(move || {
                assert!(!late.finish_once(State::Complete, Some(Ok(value))));
            }).join().unwrap();
            assert!(observer.upgrade().is_none());
        }
    }
}
