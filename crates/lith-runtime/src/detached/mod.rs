//! Linear detached scopes. No collection runs while building or cloning.
//! All unsafe entry points require live, exclusive, same-program object layouts.
use crate::{
    allocator::{Allocator, PageSet},
    gc::trace::{CompiledTrace, Trace, Visitor},
    heap::{Heap, Mode},
    text::regex,
};
use std::{boxed::Box, vec::Vec};
use lith_abi::*;
pub mod clone;
pub mod native;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    DataClone,
    OutOfMemory,
    InvalidArgument,
}
impl Error {
    pub fn status(self) -> Status {
        match self {
            Self::DataClone => STATUS_DATA_CLONE_ERROR,
            Self::OutOfMemory => STATUS_OUT_OF_MEMORY,
            Self::InvalidArgument => STATUS_INVALID_ARGUMENT,
        }
    }
}

/// Owns every allocation, including unreachable allocations, until detach/drop.
pub struct Scope {
    pub heap: Heap,
}
impl Scope {
    /// # Safety
    /// Metadata is immutable and remains alive until the resulting payload dies.
    pub unsafe fn with_program(program: *const ProgramInfo) -> Self {
        Self::with_handle(CompiledTrace::root(program))
    }

    pub(crate) fn with_handle(image: CompiledTrace) -> Self {
        Self { heap: Heap::with_image(Mode::Detached, image) }
    }
    /// # Safety
    /// All fields are initialized, counted edges balance, and no external aliases
    /// or pins survive this call. External byte owners must permit release on any
    /// thread. Generated metadata must have process lifetime when sent.
    pub unsafe fn detach(self, root: Value) -> Result<Detached, Error> {
        let needs_metadata = validate(&self.heap, root)?;
        Ok(self.finish(root, needs_metadata))
    }

    /// Commit only after validation and any transfer of buffer ownership.
    unsafe fn finish(mut self, root: Value, needs_metadata: bool) -> Detached {
        Detached {
            pages: Some(self.heap.allocator.detach()),
            root,
            program: if needs_metadata {
                self.heap.gc.types.clone()
            } else {
                CompiledTrace::EMPTY
            },
        }
    }
}
impl Drop for Scope {
    fn drop(&mut self) {
        unsafe { self.heap.destroy_all_objects() }
    }
}

/// Linear owner; no Clone/Sync. Validation excludes non-transferable native data.
pub struct Detached {
    pub(crate) pages: Option<PageSet>,
    pub(crate) root: Value,
    pub(crate) program: CompiledTrace,
}
// SAFETY: creation requires exclusive ownership and thread-safe external release;
// validation excludes non-Send native objects and foreign mutable edges.
unsafe impl Send for Detached {}
impl Detached {
    pub fn page_count(&self) -> usize {
        self.pages.as_ref().map_or(0, PageSet::page_count)
    }
    pub fn into_handle(self) -> DetachedHandle {
        DetachedHandle(Box::into_raw(Box::new(self)).cast())
    }
    /// # Safety
    /// Handle is non-null and exclusively owned, and is consumed exactly once.
    pub unsafe fn from_handle(handle: DetachedHandle) -> Self {
        *Box::from_raw(handle.0.cast::<Self>())
    }
}
impl Drop for Detached {
    fn drop(&mut self) {
        if let Some(pages) = self.pages.take() {
            let mut scope = Scope::with_handle(core::mem::take(&mut self.program));
            scope.heap.allocator.attach(pages);
        }
    }
}

impl Heap {
    pub(crate) unsafe fn destroy_all_objects(&mut self) {
        let owners: Vec<_> = self.allocator.objects()
            .filter(|p| (**p).type_id() != TYPE_ARRAY_STORAGE).collect();
        for object in owners {
            self.gc.types.dispose(object, &mut self.allocator);
        }
    }
}

/// Outside the allocator, the managed-value contract permits only readable
/// image literals. HF_STATIC alone also describes compiler stack objects.
pub(crate) unsafe fn is_static_image_literal(p: *const ObjectHeader) -> bool {
    (*p).type_and_flags & HF_STATIC != 0 && (*p).ref_count == IMMORTAL_COUNT
}

unsafe fn literal(allocator: &Allocator, p: *const ObjectHeader) -> Result<bool, Error> {
    if p.is_null() || !(p as usize).is_multiple_of(8) {
        return Err(Error::InvalidArgument);
    }
    if allocator.owns_object(p) {
        if (*p).type_id() == TYPE_ARRAY_STORAGE || (*p).type_and_flags & HF_STATIC != 0 {
            return Err(Error::DataClone);
        }
        return Ok(false);
    }
    if allocator.contains_address(p as usize) || !is_static_image_literal(p) {
        return Err(Error::InvalidArgument);
    }
    Ok(true)
}

#[derive(Clone, Copy, PartialEq)]
enum Admission { Clone, Move }

/// Whole pages include unreachable objects. A move may carry backing storage,
/// closures with local captures, and Send native resources. Cloning may not,
/// except a compiled regular expression, which clones share.
unsafe fn admit(program: *const ProgramInfo, object: *mut ObjectHeader, mode: Admission) -> Result<(), Error> {
    let moving = mode == Admission::Move;
    let allowed = match (*object).type_id() {
        TYPE_ASCII_STRING | TYPE_UTF16_STRING | TYPE_UTF8_STRING | TYPE_VALUE_ARRAY
        | TYPE_NUMBER_ARRAY | TYPE_BOXED_I32 | TYPE_CAPTURED_VALUE | TYPE_BYTES
        | TYPE_MAP | TYPE_SET | TYPE_RECORD | TYPE_BIGINT => true,
        TYPE_CAPTURED_SCALAR => (*object).type_and_flags & HF_HAS_WEAK == 0,
        TYPE_NATIVE_FUNCTION | TYPE_ARRAY_STORAGE => moving,
        TYPE_OPAQUE => native::transferable(object) && (moving || regex::is_handle(object)),
        id if id.0 >= TYPE_FIRST_GENERATED.0 => {
            if program.is_null() || id.0 >= (*program).type_count {
                return Err(Error::InvalidArgument);
            }
            let ty = &*(*program).types.add(id.0 as usize);
            match ty.kind {
                ObjectKind::Native => moving && native::transferable(object),
                ObjectKind::Closure => moving,
                ObjectKind::Object => !matches!(crate::object::std_brand(ty),
                    STD_BRAND_PROMISE | STD_BRAND_WEAK_MAP | STD_BRAND_WEAK_REF
                        | STD_BRAND_FINALIZATION_REGISTRY | STD_BRAND_WEAK_SET),
                _ => false,
            }
        }
        _ => false,
    };
    allowed.then_some(()).ok_or(Error::DataClone)
}
struct Validate<'a> {
    allocator: &'a Allocator,
    program: *const ProgramInfo,
    status: Result<(), Error>,
    needs_metadata: bool,
}
unsafe impl Visitor for Validate<'_> {
    unsafe fn visit(&mut self, slot: *mut Value) {
        let value = slot.read();
        if value.is_heap_ref() {
            let object = value.0 as *mut ObjectHeader;
            match literal(self.allocator, object) {
                Ok(true) => {
                    self.needs_metadata = true;
                    self.status = self.status.and_then(|_| admit(self.program, object, Admission::Clone));
                }
                Ok(false) => {}
                Err(error) => self.status = Err(error),
            }
        }
    }
}
fn external_storage(source: &BytesSource) -> usize {
    match source {
        BytesSource::External(e) => e.length,
        BytesSource::Owned { capacity } => *capacity,
        _ => 0,
    }
}

unsafe fn validate(heap: &Heap, mut root: Value) -> Result<bool, Error> {
    let mut visitor = Validate {
        allocator: &heap.allocator,
        program: heap.program(),
        status: Ok(()),
        needs_metadata: false,
    };
    visitor.visit(&mut root);
    let trace = &heap.gc.types;
    for object in heap.allocator.objects() {
        let id = (*object).type_id();
        admit(heap.program(), object, Admission::Move)?;
        visitor.needs_metadata |= id.0 >= TYPE_FIRST_GENERATED.0 && id != TYPE_NATIVE_FUNCTION;
        trace.trace(object, &mut visitor);
    }
    visitor.status?;
    Ok(visitor.needs_metadata)
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_detached_free(handle: DetachedHandle) {
    if !handle.0.is_null() {
        drop(Detached::from_handle(handle));
    }
}
const _: LithrtDetachedFreeFn = lithrt_detached_free;

#[cfg(test)]
mod tests;
