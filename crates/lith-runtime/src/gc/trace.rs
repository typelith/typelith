//! Frozen visitor contract: each collection mode implements Visitor; tracing is
//! generic, with no integer mode switch or per-edge virtual dispatch.
use crate::allocator::Allocator;
use lith_abi::*;

/// Slots contain ABI Values (thin ObjectPtr fields have the same bits).
/// # Safety
/// Implementations must not retain slot pointers past the trace call, free the
/// owner during traversal, or read a non-reference Value as an object address.
pub unsafe trait Visitor {
    /// # Safety
    /// `slot` is a valid initialized reference slot for the duration of the call.
    unsafe fn visit(&mut self, slot: *mut Value);
}
/// # Safety
/// Trace visits each owning edge exactly once, never numeric/uninitialized slots.
/// Dispose releases only private storage/resources, not counted child edges.
pub unsafe trait Trace {
    /// True only when tracing this object cannot visit an owning edge.
    /// Private storage still goes through dispose.
    unsafe fn is_leaf_header(&self, _object: *mut ObjectHeader) -> bool {
        false
    }
    /// Instance-level check for arrays with neither owning edges nor storage.
    unsafe fn inline_number_leaf(&self, _object: *mut ObjectHeader) -> bool {
        false
    }
    /// A dense generated layout owns only these slots and needs no disposal.
    unsafe fn plain_slots(&self, _id: TypeId) -> Option<core::ops::Range<u32>> {
        None
    }
    unsafe fn trace<V: Visitor>(&self, object: *mut ObjectHeader, visitor: &mut V);
    unsafe fn dispose(&self, object: *mut ObjectHeader, allocator: &mut Allocator);
}

#[inline(always)]
pub(super) unsafe fn visit_dense<V: Visitor>(object: *mut ObjectHeader, slots: core::ops::Range<u32>, visitor: &mut V) {
    let base = object.add(1).cast::<Value>();
    for i in slots {
        visitor.visit(base.add(i as usize));
    }
}

/// Array backing storage, not reference counted: ref_count is payload u64 words.
/// H shares this prefix; G maps interior pointers back through owner.
#[repr(C)]
pub struct ArrayStorage {
    pub header: ObjectHeader,
    pub owner: *mut ObjectHeader,
}

/// Metadata slot 0 of a closure is its code word (lith-abi ClosureObject): never a Value,
/// whatever the row declares for it, so the collector never follows a code address.
const CLOSURE_CODE_WORDS: u32 = ((core::mem::offset_of!(ClosureObject<[Slot; 0]>, ext)
    - core::mem::size_of::<ObjectHeader>())
    / core::mem::size_of::<Slot>()) as u32;
#[inline(always)]
fn first_slot(ty: &TypeInfo) -> u32 {
    if ty.kind == ObjectKind::Closure {
        CLOSURE_CODE_WORDS
    } else {
        0
    }
}
pub use crate::isolate::units::ProgramHandle as CompiledTrace;

unsafe impl Trace for CompiledTrace {
    #[inline(always)]
    unsafe fn inline_number_leaf(&self, object: *mut ObjectHeader) -> bool {
        let a = &*object.cast::<ArrayObject<Value>>();
        a.ext == VAL_NULL && a.storage.0.is_null()
    }
    #[inline(always)]
    unsafe fn plain_slots(&self, id: TypeId) -> Option<core::ops::Range<u32>> {
        self.dense_slots(id)
    }
    #[inline(always)]
    unsafe fn is_leaf_header(&self, object: *mut ObjectHeader) -> bool {
        (*object).type_and_flags & HF_SHARED_ASCII == 0 && matches!(
            (*object).type_id(),
            TYPE_ASCII_STRING | TYPE_UTF16_STRING | TYPE_CAPTURED_SCALAR
                | TYPE_ARRAY_STORAGE | TYPE_BOXED_I32 | TYPE_BIGINT | TYPE_BYTES
        )
    }
    #[inline(always)]
    unsafe fn trace<V: Visitor>(&self, object: *mut ObjectHeader, visitor: &mut V) {
        let id = (*object).type_id();
        if self.is_leaf_header(object) {
            return;
        }
        match id {
            TYPE_ASCII_STRING => {
                let view = object.cast::<crate::object::string::shared::View>();
                visitor.visit(core::ptr::addr_of_mut!((*view).owner));
            }
            TYPE_VALUE_ARRAY | TYPE_NUMBER_ARRAY => {
                let array = object.cast::<ArrayObject<Value>>();
                if (*array).ext != VAL_NULL {
                    visitor.visit(core::ptr::addr_of_mut!((*array).ext));
                }
                if id == TYPE_NUMBER_ARRAY {
                    return;
                }
                // Slots in [length, capacity) are unspecified and never own an
                // edge (object/array.rs): only the live prefix is traced.
                let array = &*array;
                for i in 0..array.length.min(array.capacity) {
                    visitor.visit(array.data.add(i as usize));
                }
            }
            TYPE_NATIVE_FUNCTION => {
                let closure = object.cast::<crate::object::native::NativeClosure>();
                visitor.visit(core::ptr::addr_of_mut!((*closure).ext));
                visitor.visit(core::ptr::addr_of_mut!((*closure).slots[0].value));
            }
            TYPE_MAP | TYPE_SET | TYPE_RECORD => {
                assert!(crate::object::trace::trace(object, visitor));
            }
            TYPE_OPAQUE => crate::detached::native::trace(object, visitor),
            TYPE_CAPTURED_VALUE => visitor.visit(object.add(1).cast()),
            TYPE_UTF8_STRING => {
                let string = object.cast::<Utf8String<[u8; 0]>>();
                visitor.visit(core::ptr::addr_of_mut!((*string).utf16).cast());
            }
            _ => {
                let table = self.layouts();
                let d = table.desc(id).unwrap_or(FALLBACK);
                match d.tag {
                    DESC_DENSE => visit_dense(object, d.first..d.first + d.count, visitor),
                    DESC_SPARSE => {
                        let base = object.add(1).cast::<Value>();
                        for &slot in &table.slots[d.first as usize..][..d.count as usize] {
                            visitor.visit(base.add(slot as usize));
                        }
                    }
                    DESC_NATIVE => crate::detached::native::trace(object, visitor),
                    _ => panic!("G/H must install native tracing"),
                }
            }
        }
    }

    #[inline(always)]
    unsafe fn dispose(&self, object: *mut ObjectHeader, allocator: &mut Allocator) {
        match (*object).type_id() {
            TYPE_VALUE_ARRAY | TYPE_NUMBER_ARRAY => {
                let storage = (*object.cast::<ArrayObject<Value>>()).storage.0;
                if !storage.is_null() { allocator.free(storage); }
            }
            TYPE_BYTES | TYPE_MAP | TYPE_SET | TYPE_RECORD => {
                assert!(crate::object::trace::dispose(object));
            }
            TYPE_OPAQUE => crate::detached::native::dispose(object, allocator),
            TYPE_NATIVE_FUNCTION | TYPE_ASCII_STRING | TYPE_UTF16_STRING | TYPE_UTF8_STRING
            | TYPE_CAPTURED_VALUE | TYPE_CAPTURED_SCALAR | TYPE_ARRAY_STORAGE | TYPE_BIGINT | TYPE_BOXED_I32 => {}
            id if id.0 >= TYPE_FIRST_GENERATED.0 => {
                if self.layouts().desc(id).is_some_and(|d| d.tag == DESC_NATIVE) {
                    crate::detached::native::dispose(object, allocator);
                }
            }
            _ => panic!("G/H must install private-resource disposal"),
        }
    }
}

/// Install-time compiled layout of one type id.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TypeDesc {
    /// First object slot (dense) or index into Layouts::slots (sparse).
    first: u32,
    count: u32,
    tag: u8,
}
impl TypeDesc {
    #[inline(always)]
    fn dense_slots(self) -> Option<core::ops::Range<u32>> {
        (self.tag == DESC_DENSE).then(|| self.first..self.first + self.count)
    }
}
const DESC_FALLBACK: u8 = 0;
/// Value slots are exactly first..first + count.
const DESC_DENSE: u8 = 1;
/// Value slots are listed in Layouts::slots[first..first + count].
const DESC_SPARSE: u8 = 2;
/// ObjectKind::Native: vtable trace / drop.
const DESC_NATIVE: u8 = 3;
const FALLBACK: TypeDesc = TypeDesc {
    first: 0,
    count: 0,
    tag: DESC_FALLBACK,
};
#[derive(Clone)]
pub(crate) struct Layouts {
    descs: Vec<TypeDesc>,
    slots: Vec<u32>,
}
impl Layouts {
    pub const fn new() -> Self {
        Self {
            descs: Vec::new(),
            slots: Vec::new(),
        }
    }
    /// # Safety
    /// program is null or a valid ProgramInfo that outlives the heap.
    pub unsafe fn compile(program: *const ProgramInfo) -> Self {
        let mut table = Self::new();
        table.extend(program);
        table
    }
    /// Compiles the rows `program` gained since this table was compiled from it (or from a table with the same first rows):
    /// registering a macro unit appends rows and never changes the existing ones (isolate/units.rs).
    /// # Safety
    /// As compile.
    pub unsafe fn extend(&mut self, program: *const ProgramInfo) {
        if program.is_null() {
            return;
        }
        let count = (*program).type_count as usize;
        self.descs.reserve(count.saturating_sub(self.descs.len()));
        for id in self.descs.len()..count {
            if id < TYPE_FIRST_GENERATED.0 as usize {
                self.descs.push(FALLBACK);
                continue;
            }
            let ty = &*(*program).types.add(id);
            let desc = match ty.kind {
                ObjectKind::Native => TypeDesc {
                    tag: DESC_NATIVE,
                    ..FALLBACK
                },
                ObjectKind::Object | ObjectKind::Closure | ObjectKind::Globals => {
                    let first = self.slots.len();
                    let start = first_slot(ty);
                    for i in start..ty.slot_count {
                        if *ty.slot_kinds.add(i as usize) == SlotKind::Value {
                            self.slots.push(i);
                        }
                    }
                    let n = self.slots.len() - first;
                    let dense = self.slots[first..]
                        .iter()
                        .enumerate()
                        .all(|(k, &i)| start as usize + k == i as usize);
                    if dense {
                        self.slots.truncate(first);
                    }
                    TypeDesc {
                        first: if dense { start } else { first as u32 },
                        count: n as u32,
                        tag: if dense { DESC_DENSE } else { DESC_SPARSE },
                    }
                }
                _ => FALLBACK,
            };
            self.descs.push(desc);
        }
        assert!(self.slots.len() <= u32::MAX as usize);
    }
    #[inline]
    pub(crate) fn dense_slots(&self, id: TypeId) -> Option<core::ops::Range<u32>> {
        self.desc(id)?.dense_slots()
    }
    #[inline]
    pub(super) fn desc(&self, id: TypeId) -> Option<TypeDesc> {
        self.descs.get(id.0 as usize).copied()
    }
}

use std::vec::Vec;
