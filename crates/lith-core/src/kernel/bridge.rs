//! Native callback storage and shutdown-aware pin contracts.
use super::*;
use std::{any::Any as RustAny, sync::Arc};

pub struct NativeValue {
    pub(crate) value: Box<dyn RustAny>,
    pub(crate) invoke:
        Option<for<'h> fn(&NativeValue, &mut Scope<'h>, &[abi::Value]) -> Result<Managed<'h, Any>>>,
    pub(crate) name: &'static str,
}
impl NativeValue {
    pub fn type_name(&self) -> &'static str {
        self.name
    }
    /// # Safety
    /// Values must belong to scope and remain rooted for the entire invocation.
    /// The adapter must catch panics before returning across an extern C boundary.
    pub unsafe fn invoke<'h>(
        &self,
        scope: &mut Scope<'h>,
        args: &[abi::Value],
    ) -> Result<Managed<'h, Any>> {
        (self
            .invoke
            .ok_or(Error::Status(abi::STATUS_INVALID_ARGUMENT))?)(self, scope, args)
    }

    pub fn new<T: 'static>(value: T) -> Self {
        Self {
            value: Box::new(value),
            invoke: None,
            name: std::any::type_name::<T>(),
        }
    }
}
/// A root whose release is safe on any thread, even after isolate shutdown.
/// # Safety
/// Implementations must keep the root pinned while alive, reject foreign or dead
/// isolates in resolve, and release on the owner thread (or no-op after teardown).
/// dispatch must enqueue work on that thread, never access the heap on the sender.
pub unsafe trait PinLease: Send + Sync {
    unsafe fn resolve(&self, iso: *mut abi::Isolate) -> Result<abi::Value>;
    fn dispatch(&self, task: Box<dyn FnOnce(&mut CallContext) + Send>) -> Result<()>;
}
/// Operations supplied by the native backend.
/// # Safety
/// Native allocations must stay address-stable and be destroyed exactly once on
/// the owner thread. native() must return only allocations made by this adapter.
/// All native objects must be excluded from cross-thread detach. pin() must obey
/// PinLease's contract.
/// The adapter must preserve the original exception Value in lithrt_call failures.
pub unsafe trait RuntimeBridge: Sync {
    unsafe fn allocate_native(
        &self,
        heap: *mut abi::Heap,
        value: NativeValue,
        function: bool,
    ) -> Result<abi::Value>;
    unsafe fn native(&self, value: abi::Value) -> Result<*mut NativeValue>;
    unsafe fn pin(
        &self,
        iso: *mut abi::Isolate,
        value: abi::Value,
        dispatch: bool,
    ) -> Result<Arc<dyn PinLease>>;
}
