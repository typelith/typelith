//! Object memory boundary. All pointers passed here must denote live objects in
//! the supplied heap (or immutable static literals), on its owning thread.
//! Mutations do not collect; allocation is the only GC safe point.
use crate::{
    gc::count::{self, Birth},
    heap::Heap,
};
use core::{mem, ptr};
use lith_abi::*;

macro_rules! entry {
    // Fast path (its body is in the bitcode payload of liblith.a, see src/lib.rs)
    (inline $(#[$attr:meta])* $check:ident, fn $name:ident($($arg:ident: $ty:ty),* $(,)?) -> $ret:ty $body:block) => {
        #[lith_macros::inlinable]
        $(#[$attr])*
        #[no_mangle]
        pub unsafe extern "C" fn $name($($arg: $ty),*) -> $ret $body
        const _: lith_abi::$check = $name;
    };
    ($check:ident, fn $name:ident($($arg:ident: $ty:ty),* $(,)?) -> $ret:ty $body:block) => {
        #[no_mangle]
        pub unsafe extern "C" fn $name($($arg: $ty),*) -> $ret $body
        const _: lith_abi::$check = $name;
    };
}
pub(crate) use entry;

#[inline]
pub(crate) fn std_brand(info: &TypeInfo) -> u32 {
    (info.flags & TYPE_STD_BRAND_MASK) >> TYPE_STD_BRAND_SHIFT
}

pub mod array;
pub mod bytes;
pub mod ext;
pub mod native;
pub mod shared;
mod number;
pub mod slot;
pub mod string;
pub mod table;
mod text_codec;
pub mod trace;
pub mod value;

#[inline]
unsafe fn heap<'a>(p: *mut lith_abi::Heap) -> &'a mut Heap {
    &mut *p.cast()
}
#[inline]
unsafe fn type_info<'a>(program: *const ProgramInfo, id: TypeId) -> Option<&'a TypeInfo> {
    if program.is_null() || id.0 >= (*program).type_count {
        None
    } else {
        Some(&*(*program).types.add(id.0 as usize))
    }
}
/// An instance of the built-in Error or of a class that extends it.
pub(crate) unsafe fn is_error(heap: &Heap, value: Value) -> bool {
    value.is_heap_ref()
        && type_info(heap.program(), (*value.as_ptr::<ObjectHeader>()).type_id()).is_some_and(|ty| std_brand(ty) == STD_BRAND_ERROR)
}
#[inline]
unsafe fn replace(heap: &mut Heap, slot: *mut Value, value: Value) {
    count::retain(value);
    let old = slot.replace(value);
    count::release(heap, old);
}
#[inline]
unsafe fn writable(p: *mut ObjectHeader) -> bool {
    (*p).type_and_flags & (HF_READ_ONLY | HF_STATIC) == 0
}

#[cfg(test)]
mod string_reference;
#[cfg(test)]
mod tests;

mod json_entries;
