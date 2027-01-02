// The unsafe boundary. The native backend uses only lith-abi declarations.
// J/K/M integration points fail explicitly until the corresponding ABI exists.
pub use abi::{PortId, Status, TypeId, TYPE_FIRST_GENERATED};
use lith_abi as abi;
use std::{cell::Cell, marker::PhantomData, ptr::NonNull, rc::Rc};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Immediate {
    Undefined,
    Null,
    Boolean(bool),
    Number(f64),
}
impl Immediate {
    fn raw(self) -> abi::Value {
        match self {
            Self::Undefined => abi::VAL_UNDEFINED,
            Self::Null => abi::VAL_NULL,
            Self::Boolean(false) => abi::VAL_FALSE,
            Self::Boolean(true) => abi::VAL_TRUE,
            Self::Number(n) => abi::Value::number(n),
        }
    }
    fn decode(v: abi::Value) -> Option<Self> {
        match v {
            abi::VAL_UNDEFINED => Some(Self::Undefined),
            abi::VAL_NULL => Some(Self::Null),
            abi::VAL_FALSE => Some(Self::Boolean(false)),
            abi::VAL_TRUE => Some(Self::Boolean(true)),
            _ if v.is_number() => Some(Self::Number(v.as_number())),
            _ => None,
        }
    }
}
#[derive(Debug)]
pub enum Error {
    Status(Status),
    Type {
        expected: &'static str,
        actual: std::string::String,
    },
    Message(std::string::String),
    System(Box<SysError>),
    Cancelled,
    WrongScope,
    ClosedScope,
    Integration(&'static str),
    Exception(SendPinned<Any>),
    /// A value Rust throws to TS as itself (e.g. a `#[lith::class]` failure owning structured fields).
    Thrown(Box<dyn Thrown>),
}
/// A structured value Rust throws directly to TS instead of wrapping in a plain Error.
pub trait Thrown: Send + Sync + std::fmt::Debug + 'static {
    /// The value TS catches.
    fn into_value<'h>(self: Box<Self>, scope: &Scope<'h>) -> Result<Managed<'h, Any>>;
    /// What Rust code sees of it (`Display`).
    fn message(&self) -> std::string::String;
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Message(message) => f.write_str(message),
            Self::System(error) => f.write_str(&error.message),
            Self::Thrown(value) => f.write_str(&value.message()),
            // An empty `expected` carries a complete TypeError message (kernel/io.rs LEASED).
            Self::Type { expected: "", actual } => f.write_str(actual),
            Self::Type { expected, actual } => write!(f, "expected {expected}, got {actual}"),
            Self::Cancelled => f.write_str("operation cancelled"),
            Self::Status(status) => f.write_str(status_text(*status)),
            _ => write!(f, "{self:?}"),
        }
    }
}
/// Readable text for an `Error::Status` raised into TS as an `Error` message.
fn status_text(status: Status) -> &'static str {
    match status {
        abi::STATUS_OK => "operation succeeded",
        abi::STATUS_EXCEPTION => "runtime operation failed with an exception",
        abi::STATUS_DONE => "operation already completed",
        abi::STATUS_CANCELLED => "operation cancelled",
        abi::STATUS_OVERFLOW => "maximum call stack size exceeded",
        abi::STATUS_CLOSED => "isolate or port is closed",
        abi::STATUS_INVALID_ARGUMENT => "invalid argument",
        abi::STATUS_OUT_OF_MEMORY => "out of memory",
        _ => "unknown runtime status",
    }
}
impl std::error::Error for Error {}
impl From<std::string::String> for Error {
    fn from(value: std::string::String) -> Self {
        Self::Message(value)
    }
}
impl From<&str> for Error {
    fn from(value: &str) -> Self {
        Self::Message(value.into())
    }
}
pub type Result<T> = std::result::Result<T, Error>;
fn status(s: Status) -> Result<()> {
    if s == abi::STATUS_OK {
        Ok(())
    } else {
        Err(Error::Status(s))
    }
}
// Native consumers must fail at link time when lithrt's layout version differs.
#[inline]
fn require_layout() {
    // SAFETY: the matching runtime exports this immutable ABI-version byte.
    unsafe {
        std::hint::black_box(&abi::lith_layout_version);
    }
}
fn length(n: usize) -> Result<u32> {
    n.try_into()
        .map_err(|_| Error::Status(abi::STATUS_INVALID_ARGUMENT))
}

struct HeapState {
    heap: *mut abi::Heap,
    iso: *mut abi::Isolate,
}
impl HeapState {
    fn heap(&self) -> Result<*mut abi::Heap> {
        NonNull::new(self.heap).map(NonNull::as_ptr).ok_or(Error::ClosedScope)
    }
}
/// A scope is thread-affine. Only a runtime call context can create an isolate scope.
pub struct Scope<'h> {
    state: Rc<HeapState>,
    _context: PhantomData<&'h mut ()>,
}
/// Runtime/macro bridge, deliberately inaccessible through safe construction.
pub struct CallContext {
    iso: NonNull<abi::Isolate>,
    _thread: PhantomData<Rc<()>>,
}
impl CallContext {
    /// # Safety
    /// `iso` must be live and entered on this thread, exclusively for this context's
    /// lifetime. All scopes and roots must be dropped before leaving or freeing it.
    pub unsafe fn from_runtime(iso: NonNull<abi::Isolate>) -> Self {
        Self {
            iso,
            _thread: PhantomData,
        }
    }
    pub fn scope(&mut self) -> Result<Scope<'_>> {
        require_layout();
        // SAFETY: established by the runtime bridge; exclusive context borrow.
        let heap = unsafe { abi::lithrt_isolate_heap(self.iso.as_ptr()) };
        if heap.is_null() {
            return Err(Error::ClosedScope);
        }
        let fresh = HeapState {
            heap,
            iso: self.iso.as_ptr(),
        };
        // Reuse the last isolate scope's state when nothing refers to it any more
        // (one allocation per native call otherwise). A unique Rc with no weak
        // references is indistinguishable from a new one once every field is reset.
        let state = match SPARE_STATE.try_with(Cell::take).ok().flatten() {
            Some(mut state) => match Rc::get_mut(&mut state) {
                Some(slot) => {
                    *slot = fresh;
                    state
                }
                None => Rc::new(fresh),
            },
            None => Rc::new(fresh),
        };
        Ok(Scope { state, _context: PhantomData })
    }
}
thread_local! {
    /// At most one released isolate [`HeapState`], recycled by [`CallContext::scope`].
    static SPARE_STATE: Cell<Option<Rc<HeapState>>> = const { Cell::new(None) };
}
impl Drop for Scope<'_> {
    fn drop(&mut self) {
        let state = self.state.clone();
        let _ = SPARE_STATE.try_with(|spare| {
            let previous = spare.replace(Some(state));
            drop(previous);
        });
    }
}
impl<'h> Scope<'h> {
    #[cfg(not(test))]
    pub(crate) fn raw_isolate(&self) -> *mut abi::Isolate {
        self.state.iso
    }
    pub fn immediate(&self, value: Immediate) -> Managed<'h, Any> {
        self.wrap(value.raw())
    }
    fn wrap<T: Object>(&self, value: abi::Value) -> Managed<'h, T> {
        // Every live native reference is an explicit root, never just a Rust stack word.
        // Immediates are not GC references: no pin, no shared root allocation.
        if !value.is_heap_ref() {
            return Managed { root: Handle::local(value, &self.state), _type: PhantomData };
        }
        unsafe { abi::lithrt_gc_pin(self.state.iso, ptr(value)) }
        Managed {
            root: Handle::Shared(Rc::new(Root {
                value,
                state: self.state.clone(),
                pinned: true,
            })),
            _type: PhantomData,
        }
    }
    fn allocated<T: Object, U: ?Sized>(&self, object: abi::ObjectPtr<U>) -> Result<Managed<'h, T>> {
        if object.0.is_null() {
            Err(Error::Status(abi::STATUS_OUT_OF_MEMORY))
        } else {
            Ok(self.wrap(object.value()))
        }
    }
    fn check<T: Object>(&self, value: &Managed<'_, T>) -> Result<*mut abi::Heap> {
        let heap = self.check_identity(value)?;
        bytes::allow_reentry(heap)?;
        Ok(heap)
    }
    fn check_identity<T: Object>(&self, value: &Managed<'_, T>) -> Result<*mut abi::Heap> {
        if !Rc::ptr_eq(&self.state, &value.root.state) {
            return Err(Error::WrongScope);
        }
        self.state.heap()
    }
}
#[doc(hidden)]
pub fn ptr<T: ?Sized>(v: abi::Value) -> abi::ObjectPtr<T> {
    abi::ObjectPtr::from_header(v.0 as usize as *mut abi::ObjectHeader)
}
struct Root {
    value: abi::Value,
    state: Rc<HeapState>,
    /// This root owns one GC pin (one external count), released on drop.
    pinned: bool,
}
impl Drop for Root {
    fn drop(&mut self) {
        if self.pinned {
            unsafe { abi::lithrt_gc_unpin(self.state.iso, ptr(self.value)) }
        }
    }
}
/// How a [`Managed`] keeps its value alive.
///
/// `Shared` owns a pin that all clones share. `Local` owns nothing and allocates
/// nothing: it is either an immediate (not a GC reference), or an entry argument
/// that the compiled caller keeps alive for the whole call (see [`Args`]). A
/// `Local` handle to a heap value therefore must never outlive its `'h`; the
/// `for<'h>` entry closure guarantees that, and [`Managed::pin`] takes a real
/// runtime lease for anything that must live longer.
enum Handle {
    Shared(Rc<Root>),
    Local(Root),
}
impl Handle {
    fn local(value: abi::Value, state: &Rc<HeapState>) -> Self {
        Self::Local(Root { value, state: state.clone(), pinned: false })
    }
}
impl std::ops::Deref for Handle {
    type Target = Root;
    fn deref(&self) -> &Root {
        match self {
            Self::Shared(root) => root,
            Self::Local(root) => root,
        }
    }
}
impl Clone for Handle {
    fn clone(&self) -> Self {
        match self {
            Self::Shared(root) => Self::Shared(root.clone()),
            Self::Local(root) => Self::local(root.value, &root.state),
        }
    }
}
/// Entry arguments, decoded one at a time without collecting them.
///
/// Each item is a `Local` handle: no GC pin and no allocation. This is sound
/// because the compiled caller passes the arguments in a stack array that stays
/// live until the entry returns (llmodule.ts `nativeAppBody`), and the collector
/// scans the native stack conservatively (lith-runtime `gc/roots.rs`), for ZCT
/// reclamation and cycle collection alike. The runtime never moves objects. So
/// an argument stays valid for the whole call even if TS code run from inside it
/// drops every counted reference. Handles cannot escape the call: they are
/// `Managed<'h, _>` of the `for<'h>` entry closure, and `pin()` takes a lease.
pub struct Args<'h> {
    values: std::slice::Iter<'h, abi::Value>,
    state: Rc<HeapState>,
}
impl<'h> Iterator for Args<'h> {
    type Item = Managed<'h, Any>;
    fn next(&mut self) -> Option<Self::Item> {
        let value = *self.values.next()?;
        Some(Managed { root: Handle::local(value, &self.state), _type: PhantomData })
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        self.values.size_hint()
    }
}
impl ExactSizeIterator for Args<'_> {}
#[doc(hidden)]
pub mod sealed {
    pub trait Sealed {}
}
pub trait Object: sealed::Sealed + 'static {
    #[doc(hidden)]
    fn accepts(id: TypeId) -> bool;
    #[doc(hidden)]
    fn accepts_immediate() -> bool {
        false
    }
    #[doc(hidden)]
    fn is_function() -> bool {
        false
    }
    #[doc(hidden)]
    fn native_type() -> Option<std::any::TypeId> {
        None
    }
    #[doc(hidden)]
    fn class_name() -> Option<&'static str> {
        None
    }
    /// A native class's vtable (native_class!): a value is this class exactly when its vtable is this one.
    #[doc(hidden)]
    fn native_vtable() -> Option<&'static abi::NativeVTable> {
        None
    }
}
macro_rules! object {
    ($name:ident, $($id:path),+) => {
        pub enum $name {}
        impl sealed::Sealed for $name {}
        impl Object for $name { fn accepts(id: TypeId) -> bool { $(id == $id)||+ } }
    };
}
object!(
    String,
    abi::TYPE_ASCII_STRING,
    abi::TYPE_UTF16_STRING,
    abi::TYPE_UTF8_STRING
);
object!(Bytes, abi::TYPE_BYTES);
object!(Array, abi::TYPE_VALUE_ARRAY, abi::TYPE_NUMBER_ARRAY);
object!(Table, abi::TYPE_MAP, abi::TYPE_SET, abi::TYPE_RECORD);
pub enum Any {}
impl sealed::Sealed for Any {}
impl Object for Any {
    fn accepts_immediate() -> bool {
        true
    }
    fn accepts(_: TypeId) -> bool {
        true
    }
}
pub struct Managed<'h, T: Object> {
    root: Handle,
    _type: PhantomData<&'h T>,
}
impl<T: Object> Clone for Managed<'_, T> {
    fn clone(&self) -> Self {
        Self {
            root: self.root.clone(),
            _type: PhantomData,
        }
    }
}
impl<'h, T: Object> Managed<'h, T> {
    pub fn erase(&self) -> Managed<'h, Any> {
        Managed {
            root: self.root.clone(),
            _type: PhantomData,
        }
    }
    pub fn pin(&self) -> Result<Pinned<T>> {
        self.root.state.heap()?;
        let lease = unsafe {
            real::BRIDGE.pin(self.root.state.iso, self.root.value, T::is_function())?
        };
        Ok(Pinned {
            value: self.root.value,
            embedded: None,
            lease: Some(lease),
            _type: PhantomData,
        })
    }
}
impl<'h> Managed<'h, Any> {
    pub fn immediate(&self) -> Result<Option<Immediate>> {
        self.root.state.heap()?;
        Ok(Immediate::decode(self.root.value))
    }
    pub fn downcast<T: Object>(&self) -> Result<Managed<'h, T>> {
        self.root.state.heap()?;
        let id = unsafe { abi::lithrt_value_type(self.root.value) };
        if (!self.root.value.is_heap_ref() && !T::accepts_immediate())
            || !(if T::is_function() {
                unsafe { abi::lithrt_value_is_function(self.root.state.heap()?, self.root.value) }
            } else {
                T::accepts(id)
            })
        {
            return Err(Error::Type {
                expected: std::any::type_name::<T>(),
                actual: format!("runtime type {}", id.0),
            });
        }
        // A TS closure has a compiler assigned type and no Rust payload. Its
        // argument/result codecs validate values at each call. Native closures
        // still get the stronger Rust signature check.
        // Another library in the program has its own build of this crate: its
        // functions are native too, but what is behind them is not ours to read.
        if T::is_function() && id != abi::TYPE_OPAQUE
            && (id != abi::TYPE_NATIVE_FUNCTION || !unsafe { real::made_here(self.root.value) })
        {
            return Ok(Managed {
                root: self.root.clone(),
                _type: PhantomData,
            });
        }
        if let Some(vtable) = T::native_vtable() {
            // The vtable is one static per Rust type: equal pointers prove the object is T's storage (one
            // call, instead of finding the class row by name and a registry under a lock).
            let actual = unsafe { abi::lithrt_native_vtable(self.root.state.heap()?, self.root.value) };
            if !std::ptr::eq(actual, vtable) {
                return Err(Error::Type {
                    expected: T::class_name().unwrap_or("native class"),
                    actual: format!("runtime type {}", id.0),
                });
            }
            return Ok(Managed {
                root: self.root.clone(),
                _type: PhantomData,
            });
        }
        if let Some(expected) = T::native_type() {
            let native = unsafe { &*real::BRIDGE.native(self.root.value)? };
            if native.value.as_ref().type_id() != expected {
                return Err(Error::Type {
                    expected: std::any::type_name::<T>(),
                    actual: native.name.into(),
                });
            }
        }
        Ok(Managed {
            root: self.root.clone(),
            _type: PhantomData,
        })
    }
}
impl String {
    pub fn new<'s>(scope: &Scope<'s>, text: &str) -> Result<Managed<'s, Self>> {
        let heap = scope.state.heap()?;
        let object =
            unsafe { abi::lithrt_string_from_utf8(heap, text.as_ptr(), length(text.len())?, 0) };
        scope.allocated(object)
    }
    pub fn from_utf16<'s>(scope: &Scope<'s>, units: &[u16]) -> Result<Managed<'s, Self>> {
        let heap = scope.state.heap()?;
        let object = unsafe {
            abi::lithrt_string_from_utf16(heap, units.as_ptr(), length(units.len())?, 0)
        };
        scope.allocated(object)
    }
}
impl Managed<'_, String> {
    pub fn len(&self) -> Result<usize> {
        let heap = self.root.state.heap()?;
        Ok(unsafe { abi::lithrt_string_length(heap, ptr(self.root.value)) } as usize)
    }
    pub fn to_utf16(&self) -> Result<Vec<u16>> {
        let mut out = Vec::new();
        self.copy_utf16(&mut out)?;
        Ok(out)
    }
    /// The UTF-16 code units, appended to `out` with one runtime call (no per-unit ABI calls).
    pub fn copy_utf16(&self, out: &mut Vec<u16>) -> Result<()> {
        let n = self.len()?;
        let at = out.len();
        out.resize(at + n, 0);
        self.copy_utf16_into(&mut out[at..])
    }
    /// Copies all code units into `out`, whose length must be the string's length.
    pub fn copy_utf16_into(&self, out: &mut [u16]) -> Result<()> {
        self.copy_utf16_raw(out.as_mut_ptr(), out.len())
    }
    /// Writes exactly `n` units to `out` (valid for `n` writes, possibly uninitialized),
    /// or nothing on error. `n` must be the string's length, which the runtime checks.
    fn copy_utf16_raw(&self, out: *mut u16, n: usize) -> Result<()> {
        let heap = self.root.state.heap()?;
        let n = length(n)?;
        let status = unsafe { abi::lithrt_string_copy_units(heap, ptr(self.root.value), 0, n, out, n) };
        if status != abi::STATUS_OK {
            return Err(Error::Status(status));
        }
        Ok(())
    }
    /// The text as UTF-8, each lone surrogate as U+FFFD (as `String::from_utf16_lossy` would): one allocation and one
    /// runtime pass (an ASCII string is a memcpy), not UTF-16 into a Vec and a second transcoding.
    pub fn to_str(&self) -> Result<std::borrow::Cow<'_, str>> {
        let heap = self.root.state.heap()?;
        // Three bytes per UTF-16 unit is sufficient even for lone surrogates.
        let width = if unsafe { abi::lithrt_string_is_ascii(heap, ptr(self.root.value)) } { 1 } else { 3 };
        let mut bytes = vec![0; self.len()? * width];
        let n = unsafe {
            abi::lithrt_string_to_utf8(heap, ptr(self.root.value), bytes.as_mut_ptr(), bytes.len())
        };
        if n > bytes.len() {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        bytes.truncate(n);
        // SAFETY: the runtime emits valid UTF-8, replacing lone surrogates.
        Ok(std::borrow::Cow::Owned(unsafe { std::string::String::from_utf8_unchecked(bytes) }))
    }
}
impl Bytes {
    pub fn new<'s>(scope: &Scope<'s>, data: &[u8]) -> Result<Managed<'s, Self>> {
        let heap = scope.state.heap()?;
        let object = unsafe { abi::lithrt_bytes_new(heap, data.len(), 0) };
        let result = scope.allocated::<Self, _>(object)?;
        // A fresh object has no other alias; one block copy replaces per-byte ABI calls.
        result.copy_in(0, data)?;
        Ok(result)
    }
    pub fn from_vec<'s>(scope: &Scope<'s>, data: Vec<u8>) -> Result<Managed<'s, Self>> {
        Self::from_owned(scope, OwnedBytes::from_vec(data))
    }
}
impl Managed<'_, Bytes> {
    /// The current storage window `(data, length)`. It is reloaded on every use and
    /// never retained: detach, transfer and resize may replace it whenever TS runs.
    fn storage(&self, write: bool) -> Result<(*mut u8, usize)> {
        self.root.state.heap()?;
        let object = ptr::<abi::BytesObject>(self.root.value).0.cast::<abi::BytesObject>();
        // SAFETY: Managed<Bytes> is only created after a TYPE_BYTES check or by
        // a Bytes allocation, and the root keeps the object alive. lith-abi's
        // BytesObject layout is the linked runtime's (lith_layout_v<hash>).
        unsafe {
            if write && (*object).header.type_and_flags & (abi::HF_READ_ONLY | abi::HF_STATIC) != 0 {
                return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
            }
            if matches!((*object).source, abi::BytesSource::Detached) {
                return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
            }
            let data = (*object).data;
            bytes::check_access(data, object, write)?;
            Ok((data, (*object).length))
        }
    }
    fn window(&self, offset: usize, length: usize, write: bool) -> Result<(*mut u8, usize)> {
        let (data, size) = self.storage(write)?;
        match offset.checked_add(length) {
            Some(end) if end <= size => Ok((data, size)),
            _ => Err(Error::Status(abi::STATUS_INVALID_ARGUMENT)),
        }
    }
    fn shared(&self) -> bool {
        // Called after window validated the live, rooted token.
        unsafe {
            let p = ptr::<abi::BytesObject>(self.root.value).0.cast::<abi::BytesObject>();
            matches!((*p).source, abi::BytesSource::Shared(_))
        }
    }
    /// Shared windows use the same atomic widths as SharedBytes.
    pub fn read(&self, offset: usize, out: &mut [u8]) -> Result<()> {
        let (source, size) = self.window(offset, out.len(), false)?;
        if self.shared() {
            unsafe { shared_bytes::snapshot(source, size, offset, out) };
        } else if !out.is_empty() {
            // SAFETY: the window is in bounds of the live storage; `out` is a
            // distinct Rust allocation (managed storage is never handed out mutably).
            unsafe { std::ptr::copy_nonoverlapping(source.add(offset), out.as_mut_ptr(), out.len()) };
        }
        Ok(())
    }
    /// The whole contents in one block copy.
    pub fn to_vec(&self) -> Result<Vec<u8>> {
        let mut out = vec![0; self.len()?];
        self.read(0, &mut out)?;
        Ok(out)
    }
    /// Write only the supplied range, atomically per byte on shared storage.
    pub fn write(&self, scope: &mut Scope<'_>, offset: usize, data: &[u8]) -> Result<()> {
        scope.check_identity(self)?;
        self.copy_in(offset, data)
    }
    fn copy_in(&self, offset: usize, data: &[u8]) -> Result<()> {
        let (target, size) = self.window(offset, data.len(), true)?;
        if self.shared() {
            unsafe { shared_bytes::publish(target, size, offset, data) };
        } else if !data.is_empty() {
            // SAFETY: in-bounds writable window; memmove tolerates any overlap.
            unsafe { std::ptr::copy(data.as_ptr(), target.add(offset), data.len()) };
        }
        Ok(())
    }
    pub fn set(&self, scope: &mut Scope<'_>, index: usize, value: u8) -> Result<()> {
        self.write(scope, index, &[value])
    }
    pub fn len(&self) -> Result<usize> {
        Ok(self.storage(false)?.1)
    }
    pub fn is_empty(&self) -> Result<bool> {
        Ok(self.len()? == 0)
    }
    pub fn get(&self, index: usize) -> Result<Option<u8>> {
        if index >= self.len()? {
            return Ok(None);
        }
        self.storage(false)?;
        if self.shared() {
            let mut byte = [0];
            self.read(index, &mut byte)?;
            return Ok(Some(byte[0]));
        }
        let mut out = 0;
        self.read(index, std::slice::from_mut(&mut out))?;
        Ok(Some(out))
    }
}
impl Array {
    pub fn new<'s>(scope: &Scope<'s>, len: usize) -> Result<Managed<'s, Self>> {
        let object = unsafe {
            abi::lithrt_array_new(scope.state.heap()?, abi::TYPE_VALUE_ARRAY, length(len)?, 0)
        };
        scope.allocated(object)
    }
}
impl Managed<'_, Array> {
    pub fn len(&self) -> Result<usize> {
        Ok(
            unsafe { abi::lithrt_array_length(self.root.state.heap()?, ptr(self.root.value)) }
                as usize,
        )
    }
    pub fn is_empty(&self) -> Result<bool> {
        Ok(self.len()? == 0)
    }
    pub fn get<'s>(&self, scope: &Scope<'s>, index: usize) -> Result<Option<Managed<'s, Any>>> {
        let heap = scope.check(self)?;
        if index >= self.len()? {
            return Ok(None);
        }
        let mut out = abi::VAL_UNDEFINED;
        let index = length(index)?;
        status(unsafe { abi::lithrt_array_get_value(heap, ptr(self.root.value), index, &mut out) })?;
        Ok(Some(scope.wrap(out)))
    }
    pub fn set<T: Object>(
        &self,
        scope: &Scope<'_>,
        index: usize,
        value: &Managed<'_, T>,
    ) -> Result<()> {
        let heap = scope.check(self)?;
        scope.check(value)?;
        status(unsafe {
            abi::lithrt_array_set_value(
                heap,
                ptr(self.root.value),
                length(index)?,
                value.root.value,
            )
        })
    }
}
impl Table {
    pub fn new<'s>(scope: &Scope<'s>) -> Result<Managed<'s, Self>> {
        let object = unsafe { abi::lithrt_table_new(scope.state.heap()?, abi::TYPE_MAP, 0) };
        scope.allocated(object)
    }
}
impl Managed<'_, Table> {
    pub fn entries<'s>(&self, scope: &Scope<'s>) -> Result<Vec<(Managed<'s, Any>, Managed<'s, Any>)>> {
        let heap = scope.check(self)?;
        let mut result = Vec::new();
        let mut cursor = abi::TableCursor::default();
        let mut entry = abi::TableEntry { key: abi::VAL_UNDEFINED, value: abi::VAL_UNDEFINED };
        while unsafe { abi::lithrt_table_next(heap, ptr(self.root.value), &mut cursor, &mut entry) } {
            result.push((scope.wrap(entry.key), scope.wrap(entry.value)));
        }
        Ok(result)
    }

    pub fn len(&self) -> Result<usize> {
        Ok(
            unsafe { abi::lithrt_table_size(self.root.state.heap()?, ptr(self.root.value)) }
                as usize,
        )
    }
    pub fn is_empty(&self) -> Result<bool> {
        Ok(self.len()? == 0)
    }
    pub fn get<'s, K: Object>(
        &self,
        scope: &Scope<'s>,
        key: &Managed<'_, K>,
    ) -> Result<Managed<'s, Any>> {
        let heap = scope.check(self)?;
        scope.check(key)?;
        let out = unsafe { abi::lithrt_table_get(heap, ptr(self.root.value), key.root.value) };
        if out == abi::VAL_EXCEPTION {
            return Err(Error::Status(abi::STATUS_EXCEPTION));
        }
        Ok(scope.wrap(out))
    }
    pub fn set<K: Object, V: Object>(
        &self,
        scope: &Scope<'_>,
        key: &Managed<'_, K>,
        value: &Managed<'_, V>,
    ) -> Result<()> {
        let heap = scope.check(self)?;
        scope.check(key)?;
        scope.check(value)?;
        status(unsafe {
            abi::lithrt_table_set(heap, ptr(self.root.value), key.root.value, value.root.value)
        })
    }
}
/// Durable root. Isolate roots use shutdown-aware runtime leases, not raw pointers.
#[repr(C)]
pub struct Pinned<T: Object> {
    value: abi::Value,
    embedded: Option<IsolateReference>,
    lease: Option<std::sync::Arc<dyn PinLease>>,
    _type: PhantomData<Rc<T>>,
}
/// An embedded Pinned (a native class field) owns one count of its value. Inside its object the object's dispose clears
/// it first (class.rs Mode::Clear); one moved out of its object (`mem::replace` in `with_mut`) releases it here.
impl<T: Object> Drop for Pinned<T> {
    fn drop(&mut self) {
        let Some(reference) = self.embedded.take() else { return };
        let iso = unsafe { abi::lithrt_isolate_current() };
        // Only on its own isolate's thread while it is entered (a Pinned is not Send); a closed isolate freed the value.
        if !iso.is_null() && unsafe { real::reference_scope(reference.raw.as_ptr(), iso) }.is_ok() {
            unsafe { abi::lithrt_gc_release(iso, self.value) };
        }
    }
}
impl<T: Object> Clone for Pinned<T> {
    fn clone(&self) -> Self {
        if self.embedded.is_some() {
            return self
                .rooted()
                .expect("embedded pin needs its entered isolate");
        }
        Self {
            value: self.value,
            embedded: None,
            lease: self.lease.clone(),
            _type: PhantomData,
        }
    }
}
impl<T: Object> Pinned<T> {
    pub fn get<'s>(&self, scope: &Scope<'s>) -> Result<Managed<'s, T>> {
        scope.state.heap()?;
        if let Some(lease) = &self.lease {
            let value = unsafe { lease.resolve(scope.state.iso)? };
            return Ok(scope.wrap(value));
        }
        if let Some(reference) = &self.embedded {
            unsafe { real::reference_scope(reference.raw.as_ptr(), scope.state.iso)? };
            return Ok(scope.wrap(self.value));
        }
        Err(Error::ClosedScope)
    }
    pub fn into_send(mut self) -> Result<SendPinned<T>> {
        if self.embedded.is_some() {
            return self.rooted()?.into_send();
        }
        Ok(SendPinned {
            lease: self.lease.take().ok_or(Error::ClosedScope)?,
            _type: PhantomData,
        })
    }
}
pub struct SendPinned<T: Object> {
    lease: std::sync::Arc<dyn PinLease>,
    _type: PhantomData<fn() -> T>,
}
impl<T: Object> std::fmt::Debug for SendPinned<T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SendPinned")
    }
}
impl<T: Object> Clone for SendPinned<T> {
    fn clone(&self) -> Self {
        Self {
            lease: self.lease.clone(),
            _type: PhantomData,
        }
    }
}
impl<T: Object> SendPinned<T> {
    pub fn get<'s>(&self, scope: &Scope<'s>) -> Result<Managed<'s, T>> {
        scope.state.heap()?;
        Ok(scope.wrap(unsafe { self.lease.resolve(scope.state.iso)? }))
    }
}
mod bridge;
mod bytes;
mod shared_bytes;
mod seg_wire;
pub use crate::sab;
pub use crate::sab::SectionKind;
#[cfg(feature = "test-probes")]
pub use seg_wire::seg_wire_touched_take;
pub use shared_bytes::SharedBytes;
mod error;
pub use error::SysError;
pub use bytes::{BytesArg, RawBytes};
mod utf16;
pub use utf16::Utf16Arg;
pub mod entry;
#[doc(hidden)]
pub mod record;
#[doc(hidden)]
pub mod probe;
mod real;
pub use real::raise;
pub use bridge::{NativeValue, PinLease, RuntimeBridge};
#[doc(hidden)]
pub mod class;
mod codec;
pub use codec::*;
mod function;
pub use function::*;
#[cfg(feature = "tokio")]
mod promise;
#[cfg(feature = "tokio")]
pub use promise::*;
mod messaging;
mod owned_port;
// The Node-API runtime's door into kernel internals.
#[cfg(all(feature = "napi", any(unix, windows)))]
#[doc(hidden)]
pub mod napi_bridge;
mod reenter;
pub use reenter::{lend, reenter};
mod reflection;
mod io;
pub use io::OwnedBytes;
mod view;
pub use view::{View, ViewMut, ViewElement};
#[cfg(all(feature = "ffi", any(unix, windows)))]
pub mod ffi;
// Exported only by the library, never by source-based test harnesses.
#[cfg(all(feature = "ffi", any(unix, windows), not(test)))]
mod ffi_exports;
// The call scope and callback entry points compiled code calls: library only, like ffi_exports.
#[cfg(all(feature = "ffi", any(unix, windows), not(test)))]
mod ffi_scope;
/// Shared expansion paths for system providers and the public lith facade.
#[doc(hidden)]
pub mod __native {
    pub use crate::kernel::class::{align, allocate, data_offset, size};
    pub use crate::kernel::record::{Record, RecordOut};
    pub use crate::native_record_port_entry as record_port_entry;
    pub use crate::native_record_entry as record_entry;
    #[cfg(feature = "tokio")]
    pub use crate::native_completion_entry as completion_entry;
    pub use crate::kernel::owned_port;
    pub use crate::kernel::entry::FastBytes;
    pub use crate::kernel::{BytesArg, RawBytes, Utf16Arg};
    #[cfg(feature = "tokio")]
    pub use crate::kernel::StaticCompletion;
    pub use crate::{
        native_class as class, native_entry as entry, native_fast_entry as fast_entry, native_manifest as manifest,
    };
}
/// The paths lith-macros' `#[export]` expansion names, for the exports lith-core itself hosts (ffi_exports.rs): what
/// `::lith` and `::lith::__native` give user crates.
#[cfg(all(feature = "ffi", any(unix, windows), not(test)))]
#[allow(unused_imports)]
pub(crate) mod export_glue {
    pub(crate) use super::{__native, Any, Error, Managed, ValueCodec};
}
pub use messaging::*;
pub use owned_port::owned_port;

mod intl_data;
pub use intl_data::intl_data;

/// The runtime call's borrow cannot escape its context.
/// ```compile_fail,E0505
/// use lith_core::kernel::{CallContext, String};
/// fn escape(mut context: CallContext) {
///     let scope = context.scope().unwrap();
///     let kept = String::new(&scope, "borrowed isolate").unwrap();
///     drop(scope);
///     drop(context);
///     drop(kept);
/// }
/// ```
pub struct ContextLifetimeContract;

/// A borrowed entry argument ([`Args`]) cannot escape its native call.
/// ```compile_fail,E0521
/// use lith_core::kernel::{entry, Any, Managed};
/// unsafe fn escape(iso: *mut entry::raw::Isolate, args: *const entry::raw::Value, out: *mut entry::raw::Value) {
///     let mut leaked: Option<Managed<'static, Any>> = None;
///     unsafe { entry::invoke::<()>(iso, args, 1, out, 1, |_, mut values| { leaked = values.next(); Ok(()) }) };
/// }
/// ```
pub struct ArgumentLifetimeContract;
