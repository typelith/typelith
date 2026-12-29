//! Native private resources are dispatched through the immutable ABI vtable.
use crate::{allocator::Allocator, gc::trace::Visitor};
use lith_abi::*;
pub(crate) unsafe fn transferable(object: *mut ObjectHeader) -> bool {
    (*(*object.cast::<NativeObject>()).vtable).flags & NATIVE_SEND != 0
}
pub(crate) unsafe fn trace<V: Visitor>(object: *mut ObjectHeader, visitor: &mut V) {
    unsafe extern "C" fn visit<V: Visitor>(context: *mut core::ffi::c_void, slot: *mut Value) {
        (*(context as *mut V)).visit(slot);
    }
    let object = object.cast::<NativeObject>();
    ((*(*object).vtable).trace)(object, (visitor as *mut V).cast(), visit::<V>);
}
pub(crate) unsafe fn dispose(object: *mut ObjectHeader, _: &mut Allocator) {
    let object = object.cast::<NativeObject>();
    ((*(*object).vtable).drop)(object);
}
