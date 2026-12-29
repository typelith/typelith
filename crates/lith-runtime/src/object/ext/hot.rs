//! Cross-epoch accesses borrow their result exactly as an inline slot load does.
//! The caller raises on VAL_EXCEPTION before doing any representation conversion.
use super::*;

unsafe fn member(ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> Option<Option<&MemberInfo>> {
    if ty.kind != ObjectKind::Object || ty.slot_count == 0 || ty.slot_kinds.is_null()
        || kind(ty, OBJECT_EXT_SLOT) != SlotKind::Value || (ty.member_count != 0 && ty.members.is_null())
    {
        return None;
    }
    let Some(m) = find(ty, key) else { return Some(None) };
    if !is_slot(ty, m) || rows(ty).iter().any(|other| {
        !ptr::eq(m, other) && property(ty, other)
            && ((is_slot(ty, other) && other.slot == m.slot)
                || (!other.name.0.is_null() && string::equals(other.name.0.cast(), key.0.cast())))
    }) {
        return None;
    }
    Some(Some(m))
}

unsafe fn accepts(heap: &mut Heap, ty: &TypeInfo, m: &MemberInfo, v: Value) -> bool {
    if v == VAL_HOLE || v == VAL_EXCEPTION || m.accepts.is_some_and(|check| !check((heap as *mut Heap).cast(), v)) {
        return false;
    }
    match kind(ty, m.slot) {
        SlotKind::Value => true,
        SlotKind::Boolean => v == VAL_TRUE || v == VAL_FALSE,
        SlotKind::Float64 => v.is_number(),
        SlotKind::Int32 => v.is_number() && Value::from_f64(v.as_number() as i32 as f64) == v,
        _ => false,
    }
}

// A missing default is VAL_HOLE. A present undefined is distinct from absence.
// Private slots are never migrated by admission. For a derived receiver the
// inherited private prefix is stable even though the exact tid guard missed.
// Object.freeze leaves private fields writable.
unsafe fn access(heap: &mut Heap, p: *mut ObjectHeader, expected: TypeId, key: ObjectPtr<StringHeader>,
                private_slot: u32, store: bool, value: Value) -> Option<Value> {
    let actual = type_info(heap.program(), (*p).type_id())?;
    let target = type_info(heap.program(), expected)?;
    if actual.kind != ObjectKind::Object || target.kind != ObjectKind::Object || (store && private_slot == 0 && !writable(p)) {
        return None;
    }
    if private_slot != 0 {
        if private_slot >= actual.slot_count || private_slot >= target.slot_count
            || kind(actual, private_slot) != kind(target, private_slot) { return None; }
        return if store { write(heap, actual, p, private_slot, value).then_some(value) }
            else { Some(read(actual, p, private_slot)) };
    }
    let want = member(target, key)??;
    let old = member(actual, key)?;
    let prior = match old {
        Some(m) => {
            if !matches!(kind(actual, m.slot), SlotKind::Value | SlotKind::Float64 | SlotKind::Int32 | SlotKind::Boolean) {
                return None;
            }
            let v = read(actual, p, m.slot);
            if v != VAL_HOLE { Some(v) } else { inherited(actual, m).then_some(m.value) }
        }
        None => ext_find(heap, p, actual, key),
    };
    let v = if store { value } else { prior.unwrap_or(value) };
    if !accepts(heap, target, want, v) { return None; }
    if store || (prior.is_none() && v != VAL_UNDEFINED) {
        // A hole is absence of a value, not absence of a declared slot.
        if !can_write_ext(heap, p, actual) { return None; }
        let written = match old {
            Some(m) => accepts(heap, actual, m, v) && write(heap, actual, p, m.slot, v),
            None => ext_put(heap, p, actual, key, v, actual.member_count),
        };
        if !written { return None; }
    }
    Some(v)
}

/// # Safety
/// Generated dev code supplies a live receiver, interned name and the expected
/// layout id from the same isolate. No user callbacks run during resolution.
#[no_mangle]
pub unsafe extern "C" fn lith_hot_field(h: *mut lith_abi::Heap, p: *mut ObjectHeader,
    expected: TypeId, key: ObjectPtr<StringHeader>, private_slot: u32, store: u32, value: Value) -> Value {
    access(heap(h), p, expected, key, private_slot, store != 0, value).unwrap_or(VAL_EXCEPTION)
}
