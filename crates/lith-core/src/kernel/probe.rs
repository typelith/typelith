//! A narrow, observation-only window onto the kernel's private state for the runtime-backed invariant tests
//! (`crates/lith-runtime/tests/kernel*`), which cannot live in this crate (a test copy of lith-core would clash with the one
//! the runtime links). Nothing here is used by the kernel itself, and nothing mutates it beyond what a test needs to
//! stage a state (`share`).
#![doc(hidden)]
use super::*;

/// The raw encoded word of an immediate.
pub fn raw(value: Immediate) -> abi::Value { value.raw() }
/// The immediate a raw word encodes, if it is one.
pub fn decode(value: abi::Value) -> Option<Immediate> { Immediate::decode(value) }
/// A raw word as a typed object pointer.
pub fn object_ptr<T: ?Sized>(value: abi::Value) -> abi::ObjectPtr<T> { ptr(value) }
/// The raw word a handle roots.
pub fn root_value<T: Object>(value: &Managed<'_, T>) -> abi::Value { value.root.value }
/// A handle that is a plain borrowed local root (immediates and call arguments).
pub fn is_local<T: Object>(value: &Managed<'_, T>) -> bool { matches!(value.root, Handle::Local(_)) }
/// A handle that is a counted shared root (heap results).
pub fn is_shared<T: Object>(value: &Managed<'_, T>) -> bool { matches!(value.root, Handle::Shared(_)) }
/// A second scope over the same heap state.
pub fn share<'h>(scope: &Scope<'h>) -> Scope<'h> { Scope { state: scope.state.clone(), _context: PhantomData } }
/// The identity of a scope's state (recycling is observable as the same address coming back).
pub fn state_id(scope: &Scope<'_>) -> *const () { Rc::as_ptr(&scope.state).cast() }
/// Whether two scopes share one state.
pub fn same_state(a: &Scope<'_>, b: &Scope<'_>) -> bool { Rc::ptr_eq(&a.state, &b.state) }
/// A call's argument iterator over `values`, handing out borrowed local handles of `scope`.
pub fn args<'h>(values: &'h [abi::Value], scope: &Scope<'h>) -> Args<'h> { Args { values: values.iter(), state: scope.state.clone() } }
/// A handle for a raw word in `scope`.
pub fn wrap<'h, T: Object>(scope: &Scope<'h>, value: abi::Value) -> Managed<'h, T> { scope.wrap(value) }
/// The scope check every handle use makes.
pub fn check<T: Object>(scope: &Scope<'_>, value: &Managed<'_, T>) -> Result<*mut abi::Heap> { scope.check(value) }
