//! Native class storage. Only this module knows that a class field is a GC edge.
//! Rust borrows temporarily root every field; the macro supplies field names, not
//! unsafe pointer arithmetic. The public API remains usable by a handle backend.
use super::*;
use std::{
    any::TypeId as RustTypeId,
    mem,
    panic::{catch_unwind, AssertUnwindSafe},
    sync::OnceLock,
};

#[doc(hidden)]
/// # Safety
/// Implement only through native_class!: visits each directly stored Pinned field.
pub unsafe trait Class: Object {
    fn visit_fields(&mut self, fields: &mut Fields<'_>);
    /// This type's vtable: one per Rust type (a static the macro emits), so its address proves the type.
    fn vtable() -> &'static abi::NativeVTable;
}
/// The static behind [`Class::vtable`] (native_class! puts one in each type's impl): built on first use, never freed.
#[doc(hidden)]
pub struct VTableCell(OnceLock<SyncVTable>);
struct SyncVTable(abi::NativeVTable);
// SAFETY: the table is immutable after construction; its pointers are a leaked TypeId and a 'static type name.
unsafe impl Sync for SyncVTable {}
unsafe impl Send for SyncVTable {}
impl VTableCell {
    #[allow(clippy::new_without_default)]
    pub const fn new() -> Self {
        Self(OnceLock::new())
    }
    pub fn get<T: Class>(&'static self) -> &'static abi::NativeVTable {
        &self
            .0
            .get_or_init(|| {
                SyncVTable(abi::NativeVTable {
                    type_id: Box::into_raw(Box::new(RustTypeId::of::<T>())).cast(),
                    type_name: std::any::type_name::<T>().as_ptr(),
                    type_name_length: std::any::type_name::<T>().len(),
                    size: size::<T>(),
                    align: align::<T>(),
                    data_offset: data_offset::<T>(),
                    flags: 0,
                    trace: trace::<T>,
                    drop: dispose::<T>,
                    call: None,
                })
            })
            .0
    }
}
#[repr(C)]
pub struct Storage<T> {
    prefix: abi::NativeObject,
    data: T,
}
pub const fn data_offset<T>() -> usize {
    mem::offset_of!(Storage<T>, data)
}
pub const fn size<T>() -> usize {
    mem::size_of::<Storage<T>>()
}
pub const fn align<T>() -> usize {
    mem::align_of::<Storage<T>>()
}

// The field visitor is constructed only by the kernel. Its only safe operation accepts a real Pinned field; native_class!
// rejects a field named twice at compile time (a second visit would trace one owning edge twice).
enum Mode<'a> {
    Validate(&'a Scope<'a>),
    Embed(&'a Scope<'a>),
    Clear,
    Trace(*mut std::ffi::c_void, abi::NativeVisitFn),
}
pub struct Fields<'a> {
    mode: Mode<'a>,
    error: Option<Error>,
}
impl<'a> Fields<'a> {
    fn new(mode: Mode<'a>) -> Self {
        Self { mode, error: None }
    }
    pub fn pin<T: Object>(&mut self, field: &mut Pinned<T>) {
        let result = match self.mode {
            Mode::Validate(scope) => field.get(scope).map(|_| ()),
            // An embedded field already is (it owns its count); only a field the user put there gets embedded.
            Mode::Embed(scope) => if field.embedded.is_some() { Ok(()) } else { field.embed(scope) },
            Mode::Clear => {
                if field.embedded.take().is_some() {
                    field.value = abi::VAL_UNDEFINED;
                }
                Ok(())
            }
            Mode::Trace(context, visit) => {
                if field.embedded.is_some() {
                    unsafe { visit(context, &mut field.value) };
                }
                Ok(())
            }
        };
        if self.error.is_none() {
            self.error = result.err();
        }
    }
    fn finish(self) -> Result<()> {
        self.error.map_or(Ok(()), Err)
    }
}
fn fields<T: Class>(data: &mut T, mode: Mode<'_>) -> Result<()> {
    let mut visitor = Fields::new(mode);
    data.visit_fields(&mut visitor);
    visitor.finish()
}
unsafe extern "C" fn trace<T: Class>(
    object: *mut abi::NativeObject,
    context: *mut std::ffi::c_void,
    visit: abi::NativeVisitFn,
) {
    if catch_unwind(AssertUnwindSafe(|| unsafe {
        fields(
            &mut (*object.cast::<Storage<T>>()).data,
            Mode::Trace(context, visit),
        )
        .unwrap()
    }))
    .is_err()
    {
        std::process::abort();
    }
}
unsafe extern "C" fn dispose<T: Class>(object: *mut abi::NativeObject) {
    if catch_unwind(AssertUnwindSafe(|| unsafe {
        let data = std::ptr::addr_of_mut!((*object.cast::<Storage<T>>()).data);
        // Child edges have already been released by the collector. User Drop may
        // clone a field, but must never resurrect a child after its release.
        fields(&mut *data, Mode::Clear).unwrap();
        std::ptr::drop_in_place(data);
    }))
    .is_err()
    {
        std::process::abort();
    }
}
impl<T: Object> Pinned<T> {
    pub(super) fn rooted(&self) -> Result<Self> {
        let reference = self.embedded.as_ref().ok_or(Error::ClosedScope)?;
        let iso = unsafe { abi::lithrt_isolate_current() };
        unsafe { real::reference_scope(reference.raw.as_ptr(), iso)? };
        let lease = unsafe { real::BRIDGE.pin(iso, self.value, T::is_function())? };
        Ok(Self {
            value: self.value,
            lease: Some(lease),
            embedded: None,
            _type: PhantomData,
        })
    }
    fn embed(&mut self, scope: &Scope<'_>) -> Result<()> {
        if self.embedded.is_some() {
            return self.get(scope).map(|_| ());
        }
        let value = self.get(scope)?;
        let reference = scope.isolate_reference()?;
        unsafe { abi::lithrt_gc_retain(value.root.value) };
        self.value = value.root.value;
        self.lease = None;
        self.embedded = Some(reference);
        Ok(())
    }
}
pub fn allocate<'h, T: Class>(scope: &Scope<'h>, mut data: T) -> Result<Managed<'h, T>> {
    fields(&mut data, Mode::Validate(scope))?;
    let name = T::class_name().ok_or(Error::Integration("native class has no name"))?;
    let id =
        unsafe { abi::lithrt_native_type(scope.state.heap()?, name.as_ptr(), length(name.len())?) };
    if id.0 < abi::TYPE_FIRST_GENERATED.0 {
        return Err(Error::Integration(
            "native class is missing from ProgramInfo",
        ));
    }
    let object = unsafe { abi::lithrt_native_new(scope.state.heap()?, id, T::vtable()) };
    if object.0.is_null() {
        return Err(Error::Status(abi::STATUS_OUT_OF_MEMORY));
    }
    let storage = object.0.cast::<Storage<T>>();
    unsafe { std::ptr::addr_of_mut!((*storage).data).write(data) };
    let managed = scope.allocated::<T, _>(object)?;
    unsafe { fields(&mut (*storage).data, Mode::Embed(scope))? };
    Ok(managed)
}
impl<T: Class> Managed<'_, T> {
    fn data(&self, scope: &Scope<'_>) -> Result<*mut T> {
        scope.check(self)?;
        // A Managed<T> of a class comes from allocate or a downcast that compared vtables: the object is T's storage.
        debug_assert!(std::ptr::eq(
            unsafe { (*(self.root.value.0 as *const abi::NativeObject)).vtable },
            T::vtable()
        ));
        Ok(unsafe { std::ptr::addr_of_mut!((*(self.root.value.0 as *mut Storage<T>)).data) })
    }
    /// Shared access: fields stay embedded (an embedded Pinned reads through the entered isolate), nothing to restore.
    pub fn with<R>(&self, scope: &Scope<'_>, f: impl FnOnce(&T) -> R) -> Result<R> {
        let data = self.data(scope)?;
        Ok(f(unsafe { &*data }))
    }
    /// Exclusive access. Fields stay embedded during `f` (no per-field lease or allocation per call); a field
    /// `f` replaced holds its own root or lease and is embedded afterwards, the only per-field work. An embedded field
    /// `f` moves out keeps its count ([`Pinned`]'s Drop releases it).
    pub fn with_mut<R>(&self, scope: &mut Scope<'_>, f: impl FnOnce(&mut T) -> R) -> Result<R> {
        let data = self.data(scope)?;
        let result = f(unsafe { &mut *data });
        fields(unsafe { &mut *data }, Mode::Embed(scope))?;
        Ok(result)
    }
}
#[doc(hidden)]
#[macro_export]
macro_rules! native_class {
    ($ty:ty, $name:literal, [$($field:ident),* $(,)?]) => {
        impl $crate::kernel::sealed::Sealed for $ty {}
        impl $crate::kernel::Object for $ty {
            fn accepts(id: $crate::kernel::TypeId) -> bool { id.0 >= $crate::kernel::TYPE_FIRST_GENERATED.0 }
            fn native_type() -> Option<::std::any::TypeId> { Some(::std::any::TypeId::of::<Self>()) }
            fn class_name() -> Option<&'static str> { Some($name) }
            fn native_vtable() -> Option<&'static $crate::kernel::entry::raw::NativeVTable> {
                Some(<Self as $crate::kernel::class::Class>::vtable())
            }
        }
        unsafe impl $crate::kernel::class::Class for $ty {
            fn visit_fields(&mut self, fields: &mut $crate::kernel::class::Fields<'_>) {
                // A field named twice does not compile (E0025): it would be visited, and traced, twice.
                #[allow(unused_variables)]
                let Self { $($field: _,)* .. } = self;
                $(fields.pin(&mut self.$field);)*
            }
            fn vtable() -> &'static $crate::kernel::entry::raw::NativeVTable {
                static VTABLE: $crate::kernel::class::VTableCell = $crate::kernel::class::VTableCell::new();
                VTABLE.get::<Self>()
            }
        }
    }
}
