//! Slot objects: allocation by TypeInfo (compiled code reads and writes the slots itself). Own keys outside the
//! static slots and deletes live in object/ext.rs (slot 0 ext, VAL_HOLE).
use super::*;

#[inline]
unsafe fn slots(p: *mut ObjectHeader) -> *mut Slot {
    p.add(1).cast()
}
pub unsafe fn new(heap: &mut Heap, id: TypeId, birth: Birth) -> *mut ObjectHeader {
    let Some(ty) = type_info(heap.program(), id) else {
        return ptr::null_mut();
    };
    if !matches!(
        ty.kind,
        ObjectKind::Object | ObjectKind::Globals
    ) {
        return ptr::null_mut();
    }
    let p = heap.allocate(id, OFF_SLOTS as usize + ty.slot_count as usize * mem::size_of::<Slot>(), birth);
    if p.is_null() {
        return p;
    }
    // Object ext is already VAL_NULL in zero-filled storage. Globals have
    // no ext slot. Reuse the collector's dense prefix when installed.
    let start = if ty.kind == ObjectKind::Object { OBJECT_FIRST_FIELD } else { 0 };
    if let Some(range) = heap.gc.types.dense_slots(id) {
        for i in start..range.end {
            slots(p).add(i as usize).write(Slot { value: VAL_UNDEFINED });
        }
    } else {
        for i in start..ty.slot_count {
            if *ty.slot_kinds.add(i as usize) == SlotKind::Value {
                slots(p).add(i as usize).write(Slot { value: VAL_UNDEFINED });
            }
        }
    }
    if ty.flags & TYPE_FLAG_INHERITED_SLOTS != 0 {
        // a built-in Error member is absent until written (reads give its default, ext.rs)
        let rows = if ty.members.is_null() { &[][..] } else { core::slice::from_raw_parts(ty.members, ty.member_count as usize) };
        for m in rows.iter().filter(|m| m.flags & MEMBER_INHERITED != 0 && m.slot < ty.slot_count) {
            slots(p).add(m.slot as usize).write(Slot { value: VAL_HOLE });
        }
    }
    p
}
entry!(
    inline LithrtSlotNewFn,
    fn lithrt_slot_new(h: *mut lith_abi::Heap, id: TypeId, birth: u32) -> ObjectPtr<SlotObject> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(new(heap(h), id, b))
    }
);
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_objects_start_with_ext_null_and_undefined_fields() {
        unsafe {
            let p = crate::test_support::Program::with_object_fields();
            let mut h = Heap::new(crate::heap::Mode::Detached, &*p.info);
            let a = new(&mut h, TypeId(22), Birth::Normal);
            assert_eq!((*slots(a)).value, VAL_NULL);
            assert_eq!((*slots(a).add(1)).value, VAL_UNDEFINED);
        }
    }
}
