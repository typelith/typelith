//! Own properties of unified objects, arrays and closures.
//!
//! The static properties are the data rows of `TypeInfo.members` (name → physical slot; their key order is fixed at
//! compile time). Slot 0 `ext` stays VAL_NULL until the first write of a key outside them; that write creates a
//! TYPE_RECORD TableObject (insertion ordered) and every later dynamic read / write / `in` / delete goes to it.
//! Static deletes and omitted fields leave VAL_HOLE. Reassignment fills the original slot in declaration order.
//! A member flagged MEMBER_NON_CONFIGURABLE (a class field whose
//! type excludes undefined: compiled reads of it never look for VAL_HOLE) is never deleted (strict-mode TypeError).
use super::*;

#[inline]
unsafe fn slot(p: *mut ObjectHeader, i: u32) -> *mut Slot {
    p.add(1).cast::<Slot>().add(i as usize)
}
/// Per-isolate global ext slot of a static closure (`TypeInfo.statics` carries one nameless
/// `MEMBER_GLOBAL | MEMBER_HIDDEN` row pointing into `Isolate.globals`).
unsafe fn static_ext_global_slot(heap: &Heap, ty: &TypeInfo) -> Option<*mut Value> {
    if heap.globals.is_null() {
        return None;
    }
    let m = static_ext_row(ty)?;
    (m.slot < heap.globals_len).then(|| ptr::addr_of_mut!((*heap.globals.add(m.slot as usize)).value))
}

// The nameless row also points at the next materialized constructor on the base chain.
unsafe fn static_ext_row(ty: &TypeInfo) -> Option<&MemberInfo> {
    let is_ext_row = |m: &&MemberInfo| {
        m.name.0.is_null() && (m.flags & (MEMBER_GLOBAL | MEMBER_HIDDEN)) == (MEMBER_GLOBAL | MEMBER_HIDDEN)
    };
    let all = rows(ty);
    all.last().filter(is_ext_row).or_else(|| all.iter().find(is_ext_row))
}

/// A derived constructor can inherit a property created on an intermediate constructor.
/// Stop at the first declared descriptor, including a field whose value is undefined.
unsafe fn inherited_shadow(heap: &Heap, mut ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> Option<Value> {
    while ty.kind == ObjectKind::Closure {
        let base = static_ext_row(ty)?.value;
        let (p, parent) = typed_of(heap, base)?;
        if let Some(value) = ext_find(heap, p, parent, key) {
            return Some(value);
        }
        if find(parent, key).is_some_and(own) {
            break;
        }
        ty = parent;
    }
    None
}

/// The writable ext slot of an object, array, heap closure, or static closure (per-isolate global slot, or its own word in a hot patch).
#[inline]
unsafe fn ext_slot(heap: &Heap, p: *mut ObjectHeader, ty: &TypeInfo) -> Option<*mut Value> {
    match ty.kind {
        ObjectKind::Object => Some(slot(p, OBJECT_EXT_SLOT).cast()),
        ObjectKind::Builtin if array::is_kind((*p).type_id()) => Some(ptr::addr_of_mut!((*p.cast::<ArrayObject<Value>>()).ext)),
        ObjectKind::Closure if (*p).flags() & HF_STATIC != 0 => static_ext_global_slot(heap, ty).or_else(|| {
            // A function a hot patch added has no global slot. Its image belongs to one isolate, so its own word holds the table.
            ((*p).flags() & HF_READ_ONLY == 0 && ty.slot_count >= 2).then(|| ptr::addr_of_mut!((*p.cast::<ClosureObject<[Slot; 0]>>()).ext))
        }),
        ObjectKind::Closure if ty.slot_count >= 2 => {
            Some(ptr::addr_of_mut!((*p.cast::<ClosureObject<[Slot; 0]>>()).ext))
        }
        _ => None,
    }
}

#[inline]
unsafe fn is_record(p: *mut ObjectHeader) -> bool {
    (*p).type_id() == TYPE_RECORD
}

unsafe fn can_write_ext(heap: &Heap, p: *mut ObjectHeader, ty: &TypeInfo) -> bool {
    if ty.kind == ObjectKind::Closure && (*p).flags() & HF_STATIC != 0 {
        let table = ext_table(heap, p, ty);
        if table.is_null() { ext_slot(heap, p, ty).is_some() } else { writable(table.cast()) }
    } else {
        writable(p) && (is_record(p) || ext_slot(heap, p, ty).is_some())
    }
}

/// The ext table, null until the first write of an extra property. For a bare TYPE_RECORD (such as an
/// anonymous object transcoded across heterogeneous ProgramInfos by `adopt_foreign`), the object itself IS the table.
#[inline(always)]
unsafe fn ext_table(heap: &Heap, p: *mut ObjectHeader, ty: &TypeInfo) -> *mut TableObject {
    if is_record(p) {
        return p.cast();
    }
    ext_slot(heap, p, ty)
        .map(|slot| *slot)
        .filter(|v| v.is_heap_ref())
        .map_or(ptr::null_mut(), |v| v.as_ptr::<TableObject>())
}

unsafe fn ensure_ext(heap: &mut Heap, p: *mut ObjectHeader, ty: &TypeInfo) -> *mut TableObject {
    let t = ext_table(heap, p, ty);
    if !t.is_null() {
        return t;
    }
    let Some(slot) = ext_slot(heap, p, ty) else {
        return ptr::null_mut();
    };
    let t = table::new(heap, TYPE_RECORD, Birth::Normal);
    if !t.is_null() {
        replace(heap, slot, Value::from_ptr(t));
    }
    t
}

/// Property metadata for a unified Object, native object, array, bare TYPE_RECORD, or
/// a closure (a class value's rows are its static members, TypeInfo.statics).
#[inline]
unsafe fn typed_of<'a>(heap: &Heap, object: Value) -> Option<(*mut ObjectHeader, &'a TypeInfo)> {
    if !object.is_heap_ref() {
        return None;
    }
    let p = object.as_ptr::<ObjectHeader>();
    let id = (*p).type_id();
    if id == TYPE_NATIVE_FUNCTION {
        return Some((p, &NATIVE_CLOSURE_TYPE));
    }
    if id == TYPE_RECORD {
        return Some((p, &RECORD_TYPE));
    }
    let ty = type_info(heap.program(), id)?;
    (matches!(ty.kind, ObjectKind::Object | ObjectKind::Native | ObjectKind::Closure) || array::is_kind(id)).then_some((p, ty))
}
// Bare TYPE_RECORD TableObject (e.g. anonymous objects transcoded across heterogeneous ProgramInfos):
// zero static slots and zero member rows; `ext_table` returns `p` itself.
const RECORD_TYPE: TypeInfo = TypeInfo {
    kind: ObjectKind::Builtin,
    flags: TYPE_FLAG_ANONYMOUS,
    slot_count: 0,
    slot_kinds: ptr::null(),
    name: ObjectPtr::null(),
    preorder: 0,
    preorder_end: 0,
    member_count: 0,
    static_count: 0,
    members: ptr::null(),
    statics: ptr::null(),
    function: ptr::null(),
    native_name: ObjectPtr::null(),
};

// Native functions have the closure prefix and no declared property rows.
const NATIVE_CLOSURE_TYPE: TypeInfo = TypeInfo {
    kind: ObjectKind::Closure,
    flags: 0,
    slot_count: 3,
    slot_kinds: [SlotKind::None, SlotKind::Value, SlotKind::Value].as_ptr(),
    name: ObjectPtr::null(),
    preorder: 0,
    preorder_end: 0,
    member_count: 0,
    static_count: 0,
    members: ptr::null(),
    statics: ptr::null(),
    function: ptr::null(),
    native_name: ObjectPtr::null(),
};
/// The member rows of a type: a closure row's statics, otherwise its members (the one copy; reflection uses it too).
#[inline]
pub(crate) unsafe fn rows(ty: &TypeInfo) -> &[MemberInfo] {
    let (p, n) = if ty.kind == ObjectKind::Closure { (ty.statics, ty.static_count) } else { (ty.members, ty.member_count) };
    if p.is_null() {
        &[]
    } else {
        core::slice::from_raw_parts(p, n as usize)
    }
}
/// Whether string `key` is exactly the ASCII text `text` (no allocation).
pub(crate) unsafe fn is_text(key: ObjectPtr<StringHeader>, text: &[u8]) -> bool {
    !key.0.is_null() && string::units(key.0.cast()).eq(text.iter().map(|&b| u16::from(b)))
}
/// A function's own `prototype`: a class value's or a plain `function`'s (FUNCTION_OWN_PROTOTYPE; lith has no prototype
/// object: the property exists, reads undefined).
unsafe fn own_prototype(ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> bool {
    ty.kind == ObjectKind::Closure
        && ty.function.as_ref().is_some_and(|f| f.flags & FUNCTION_OWN_PROTOTYPE != 0)
        && is_text(key, b"prototype")
}
/// False for a length no array has, a frozen array, and growth of a number array, whose new slots would read 0.
unsafe fn resize(heap: &mut Heap, array: *mut ObjectHeader, n: f64) -> bool {
    let length = (*array.cast::<ArrayObject<Value>>()).length;
    n == f64::from(n as u32)
        && ((*array).type_id() != TYPE_NUMBER_ARRAY || n as u32 <= length)
        && array::set_length(heap, array, n as u32) == STATUS_OK
}
/// A function's own `length` and `name` are read-only: the compiled values are FunctionInfo's (reflection.rs), and the one
/// per-instance override is the bound function's (`set_bound`), which user code cannot reach.
unsafe fn closure_length_key(ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> bool {
    ty.kind == ObjectKind::Closure && is_text(key, b"length")
}
unsafe fn closure_name_key(ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> bool {
    ty.kind == ObjectKind::Closure && is_text(key, b"name")
}
/// The `name` or `length` that a function has itself: no static of its own takes the place, and one of a parent does not.
unsafe fn read_only_function_key(ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> bool {
    (closure_length_key(ty, key) || closure_name_key(ty, key)) && !find(ty, key).is_some_and(own)
}
/// `Function.prototype.bind` (ECMA-262 steps 5-10): the bound function's own `length` (a number, `max(0, target.length -
/// boundArgs)`) or `name` (a string, `"bound " + target.name`), fixed at bind time. They live in the closure's ext table
/// under those keys, hidden from the key lists (`enumerable_keys`); false for any other key or value kind, or when
/// `object` is not a closure that can hold ext properties.
pub unsafe fn set_bound(heap: &mut Heap, object: Value, key: ObjectPtr<StringHeader>, value: Value) -> bool {
    let Some((p, ty)) = typed_of(heap, object) else { return false };
    let fits = (closure_length_key(ty, key) && value.is_number()) || (closure_name_key(ty, key) && super::value::is_string(value));
    if !fits || !can_write_ext(heap, p, ty) {
        return false;
    }
    ext_put(heap, p, ty, key, value, after_rows(ty))
}
/// The per-instance value `set_bound` stored under `text` (`length` or `name`), None for every other closure.
unsafe fn bound(heap: &Heap, object: Value, text: &[u8]) -> Option<Value> {
    let (p, ty) = typed_of(heap, object).filter(|(_, ty)| ty.kind == ObjectKind::Closure)?;
    let t = ext_table(heap, p, ty);
    if t.is_null() {
        return None;
    }
    (0..(*t).length).filter(|&i| table::live(t, i)).find_map(|i| {
        let e = &*(*t).entries.add(i as usize);
        (e.key.is_heap_ref() && is_text(ObjectPtr::from_header(e.key.as_ptr::<ObjectHeader>()), text)).then_some(e.value)
    })
}
/// The bound function's own `length` (`set_bound`).
pub(crate) unsafe fn bound_length(heap: &Heap, object: Value) -> Option<u32> {
    bound(heap, object, b"length").filter(|v| v.is_number()).map(|v| v.as_number() as u32)
}
/// The bound function's own `name` (`set_bound`), a string.
pub(crate) unsafe fn bound_name(heap: &Heap, object: Value) -> Option<Value> {
    bound(heap, object, b"name").filter(|&v| super::value::is_string(v))
}
/// The `name` or `length` that a function has itself, None for any other key or object.
pub(crate) unsafe fn function_own(heap: &Heap, object: Value, ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> Option<Value> {
    if closure_length_key(ty, key) {
        return ty.function.as_ref().map(|f| Value::number(f64::from(bound_length(heap, object).unwrap_or(f.length))));
    }
    if !closure_name_key(ty, key) { return None; }
    let name = ty.function.as_ref()?.name;
    Some(bound_name(heap, object).unwrap_or(if name.0.is_null() { VAL_UNDEFINED } else { name.value() }))
}
/// The member row named `key` (TypeInfo.members, S1: the single source of an object's compiled properties).
#[inline]
unsafe fn find(ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> Option<&MemberInfo> {
    let members = rows(ty);
    if members.is_empty() || key.0.is_null() {
        return None;
    }
    find_in_rows(ty, members, key.0.cast()).map(|(_, m)| m)
}

// Keep hashing and name comparison off the empty-shape dictionary path.
#[inline(never)]
unsafe fn find_in_rows<'a>(ty: &TypeInfo, members: &'a [MemberInfo], key: *mut StringHeader) -> Option<(usize, &'a MemberInfo)> {
    // Hash the key once (cached in it unless it is static): string::equals then rejects a row whose name hash differs
    // without comparing units (literal names carry their hash once the emitter precomputes it, R5).
    if (*key).header.type_and_flags & HF_STATIC == 0 {
        string::hash(key);
    }
    let hash = (*key).hash;
    members.iter().enumerate().find(|(_, m)| {
        #[cfg(test)]
        FIND_PROBES.with(|c| c.set(c.get() + 1));
        let name = m.name.0.cast::<StringHeader>();
        if name.is_null() { return false; }
        if name == key { return property(ty, m); }
        if hash != 0 && (*name).hash != 0 && hash != (*name).hash { return false; }
        property(ty, m) && string::equals(name, key)
    })
}
// Count ordered probes and full lookups separately (own_entries checks disjointness with find in debug builds).
#[cfg(test)]
std::thread_local! {
    static ROW_PROBES: core::cell::Cell<usize> = const { core::cell::Cell::new(0) };
    static FIND_PROBES: core::cell::Cell<usize> = const { core::cell::Cell::new(0) };
}
// own_keys uses the row's name pointer. Even after an intervening lookup on another
// object, a hit must match this type's row and the caller still checks the live slot.
#[inline]
unsafe fn hinted_row<'a>(ty: &'a TypeInfo, key: ObjectPtr<StringHeader>, hint: &mut usize) -> Option<&'a MemberInfo> {
    let all = rows(ty);
    let i = if *hint < all.len() { *hint } else { 0 };
    let m = all.get(i)?;
    #[cfg(test)]
    ROW_PROBES.with(|c| c.set(c.get() + 1));
    if m.name.0 != key.0 || key.0.is_null() || !property(ty, m) { return None; }
    *hint = i + 1;
    Some(m)
}
/// `find` for a key that is usually the row after the previous one (own_entries walks own_keys' output): looks from
/// `*hint` first, wrapping around, and leaves `*hint` after the row found.
unsafe fn find_from<'a>(ty: &'a TypeInfo, key: ObjectPtr<StringHeader>, hint: &mut usize) -> Option<&'a MemberInfo> {
    let all = rows(ty);
    let n = all.len();
    for k in 0..n {
        let i = (*hint + k) % n;
        let m = &all[i];
        #[cfg(test)]
        ROW_PROBES.with(|c| c.set(c.get() + 1));
        // own_keys' names are the rows' own name pointers: identity first, contents for a key that came from elsewhere
        if property(ty, m) && !m.name.0.is_null() && (m.name.0 == key.0 || string::equals(m.name.0.cast(), key.0.cast())) {
            *hint = i + 1;
            return Some(m);
        }
    }
    None
}
/// A property row: MEMBER_REFLECT method / accessor rows are `@reflect` trampoline operations (isolate/reflection.rs), not
/// properties; a `@reflect` field row is its field's property row (read by slot, written through its trampoline).
#[inline]
pub(crate) fn property(ty: &TypeInfo, m: &MemberInfo) -> bool {
    if is_slot(ty, m) { m.flags & MEMBER_HIDDEN == 0 } else { m.flags & MEMBER_REFLECT == 0 }
}
/// A data property in a static slot (not a method, accessor or entry-read field).
#[inline]
pub(crate) fn is_slot(ty: &TypeInfo, m: &MemberInfo) -> bool {
    m.flags & (MEMBER_METHOD | MEMBER_GETTER | MEMBER_SETTER) == 0
        && m.getter.is_none()
        && ty.kind == ObjectKind::Object
        && m.slot < ty.slot_count
        && m.slot != OBJECT_EXT_SLOT
}
/// A data member declared with a built-in Error default (MEMBER_INHERITED): absent while its slot holds VAL_HOLE.
#[inline]
fn inherited(ty: &TypeInfo, m: &MemberInfo) -> bool {
    m.flags & MEMBER_INHERITED != 0 && is_slot(ty, m)
}
/// The prototype-level default of the absent property `key` (the one place a hole reads its default): the value of the
/// MEMBER_INHERITED row named `key`, none for any other key.
unsafe fn inherited_default(ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> Option<Value> {
    find(ty, key).filter(|m| inherited(ty, m)).map(|m| m.value)
}
/// Whether the absent member `m` is a property of the prototype (`in` is true): a built-in Error member with a default other
/// than undefined; an absent cause is an optional field that is simply absent (it reads undefined, `in` is false).
#[inline]
fn on_prototype(ty: &TypeInfo, m: &MemberInfo) -> bool {
    inherited(ty, m) && m.value != VAL_UNDEFINED
}
#[inline]
pub(crate) fn own(m: &MemberInfo) -> bool {
    m.flags & MEMBER_HIDDEN == 0
}
#[inline]
unsafe fn kind(ty: &TypeInfo, i: u32) -> SlotKind {
    *ty.slot_kinds.add(i as usize)
}
/// A static slot as a Value (VAL_HOLE when deleted).
pub(crate) unsafe fn read(ty: &TypeInfo, p: *mut ObjectHeader, i: u32) -> Value {
    let s = slot(p, i);
    match kind(ty, i) {
        SlotKind::Value => (*s).value,
        SlotKind::Float64 => Value::number((*s).number),
        SlotKind::Int32 => Value::from_f64((*s).int32 as f64),
        SlotKind::Boolean => {
            if (*s).boolean != 0 {
                VAL_TRUE
            } else {
                VAL_FALSE
            }
        }
        _ => VAL_UNDEFINED,
    }
}
/// Writes a present static slot; a scalar slot only takes its own kind (a mismatch is a TypeError for the caller).
pub(crate) unsafe fn write(heap: &mut Heap, ty: &TypeInfo, p: *mut ObjectHeader, i: u32, v: Value) -> bool {
    let s = slot(p, i);
    match kind(ty, i) {
        SlotKind::Value => replace(heap, s.cast(), v),
        SlotKind::Float64 if v.is_number() => (*s).number = v.as_number(),
        SlotKind::Int32 if v.is_number() && v.as_number() == v.as_number() as i32 as f64 => {
            (*s).int32 = v.as_number() as i32
        }
        SlotKind::Boolean if v == VAL_TRUE || v == VAL_FALSE => (*s).boolean = (v == VAL_TRUE) as i32,
        _ => return false,
    }
    true
}
#[inline(always)]
unsafe fn ext_find(heap: &Heap, p: *mut ObjectHeader, ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> Option<Value> {
    let t = ext_table(heap, p, ty);
    if t.is_null() || key.0.is_null() {
        return None;
    }
    // Structural field access commonly asks own_kind and then reads
    // the same extension. Recheck both length and identity on every hit.
    // Deletion leaves a hole, and a rehash, compaction or a different
    // receiver can change any position. A stale hint is just a miss.
    let hash = (*key.0.cast::<StringHeader>()).hash;
    let hint = &heap.ext_hints[hash as usize & (heap.ext_hints.len() - 1)];
    let i = hint.get();
    if i < (*t).length {
        let entry = &*(*t).entries.add(i as usize);
        // Extension keys are strings, except for tombstones. Equivalent
        // literals in distinct modules need not have pointer identity.
        if entry.key == key.value() || (hash != 0 && entry.key != VAL_HOLE
            && same_key(entry.key.as_ptr(), key.0.cast(), hash)) {
            return Some(entry.value);
        }
    }
    ext_probe(t, key, hint)
}

// Avoid the mixed-encoding comparison on hot dictionary lookups.
#[inline(always)]
unsafe fn same_key(a: *mut StringHeader, b: *mut StringHeader, hash: u32) -> bool {
    if (*a).length != (*b).length || ((*a).hash != 0 && (*a).hash != hash) {
        return false;
    }
    if (*a).header.type_id() == TYPE_ASCII_STRING && (*b).header.type_id() == TYPE_ASCII_STRING {
        if let (string::Repr::Ascii(x), string::Repr::Ascii(y)) = (string::repr(a), string::repr(b)) {
            return x == y;
        }
    }
    string::equals(a, b)
}

#[inline(never)]
unsafe fn ext_probe(t: *mut TableObject, key: ObjectPtr<StringHeader>, hint: &core::cell::Cell<u32>) -> Option<Value> {
    let i = table::find_string(t, key)?;
    hint.set(i);
    Some((*(*t).entries.add(i as usize)).value)
}
// even a deleted static member still owns its slot.
unsafe fn type_info_has_static_member(ty: &TypeInfo, key: ObjectPtr<StringHeader>) -> bool {
    find(ty, key).is_some_and(|m| own(m) && !(ty.kind == ObjectKind::Closure && m.flags & MEMBER_METHOD != 0))
}
/// Record whether an extension in this heap has held a key named by a member row (an own data
/// property over a class's method or accessor, or an inherited static), or any key of a class value (its descendants
/// inherit it). Until then `own_kind` can answer neither OWN_DATA nor OWN_INHERITED for a member that is not own, so the
/// compiled shadow probes (`__rt_shadowed` / `__rt_shadowRead`, std object.ts) skip the lookup. It never clears.
/// The two ways a key enters this heap both end here: ext_put, and adoption of pages another heap filled.
unsafe fn note_shadow(heap: &mut Heap, ty: &TypeInfo, key: ObjectPtr<StringHeader>) {
    // A function's own `length` / `name` in its extension (set_bound, Function.prototype.bind) is no shadow: the shadow
    // probes only look up a class's methods and inherited statics. Every other key of a class value is (descendants
    // inherit it), and so is any key a member row of the object's type names.
    let function_own = closure_length_key(ty, key) || closure_name_key(ty, key);
    if !function_own && (ty.kind == ObjectKind::Closure || find(ty, key).is_some()) {
        heap.shadows_any = true;
    }
}
/// # Safety
/// `p` is a live object of an attached page and its type is a row of `heap.program()`.
pub(crate) unsafe fn note_adopted(heap: &mut Heap, p: *mut ObjectHeader) {
    if heap.shadows_any || (*p).type_id().0 < TYPE_FIRST_GENERATED.0 {
        return;
    }
    let Some((_, ty)) = typed_of(heap, Value::from_ptr(p)) else { return };
    if ty.slot_count == 0 || (ty.kind != ObjectKind::Closure && rows(ty).is_empty()) {
        return;
    }
    let t = ext_table(heap, p, ty);
    if t.is_null() {
        return;
    }
    for i in (0..(*t).length).filter(|&i| table::live(t, i)) {
        note_shadow(heap, ty, ObjectPtr::from_header((*(*t).entries.add(i as usize)).key.as_ptr()));
    }
}
/// Where a key that a program adds goes: behind every property the object was born with (a class value's are its statics).
unsafe fn after_rows(ty: &TypeInfo) -> u32 {
    rows(ty).len() as u32
}
unsafe fn ext_put(heap: &mut Heap, p: *mut ObjectHeader, ty: &TypeInfo, key: ObjectPtr<StringHeader>, v: Value, preceding: u32) -> bool {
    if key.0.is_null() || v == VAL_HOLE {
        return false;
    }
    debug_assert!(!type_info_has_static_member(ty, key));
    let t = ensure_ext(heap, p, ty);
    if t.is_null() {
        return false;
    }
    note_shadow(heap, ty, key);
    // Leave gaps between insertion positions for the static rows. Updates keep
    // the old position, and table compaction preserves it even after deletions.
    (*t).next_position = (*t).next_position.max(u64::from(preceding) << 32);
    table::set(heap, t, key.value(), v) == STATUS_OK
}

/// `o[key]` outside the static slots (compiled property tables: their miss and VAL_HOLE paths). Not an Object, or no
/// such key: undefined.
pub unsafe fn ext_get(heap: &Heap, object: Value, key: ObjectPtr<StringHeader>) -> Value {
    typed_of(heap, object)
        .and_then(|(p, ty)| ext_find(heap, p, ty, key).or_else(|| inherited_shadow(heap, ty, key)).or_else(|| inherited_default(ty, key)))
        .unwrap_or(VAL_UNDEFINED)
}
pub unsafe fn ext_has(heap: &Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool {
    typed_of(heap, object).is_some_and(|(p, ty)| ext_find(heap, p, ty, key).is_some())
}
/// `o[key] = v` outside the static slots: false when the receiver cannot accept the write.
pub unsafe fn ext_set(heap: &mut Heap, object: Value, key: ObjectPtr<StringHeader>, v: Value) -> bool {
    own_set(heap, object, key, v)
}

/// The own property `key` of `object` as a descriptor, without running any getter: OWN_ABSENT, OWN_DATA (a data property:
/// a present static slot, an ext key, an object literal's method or a native field), OWN_GETTER / OWN_SETTER (bits of an
/// accessor) or OWN_NOT_OBJECT (no member rows: strings, builtin objects answer through their own protocols).
/// A class's methods and accessors (MEMBER_HIDDEN) are not own properties.
/// Not an own property, but the prototype-level default of a built-in Error member (`in` is true, `hasOwn` is false).
pub unsafe fn own_kind(heap: &Heap, object: Value, key: ObjectPtr<StringHeader>) -> u32 {
    let Some((p, ty)) = typed_of(heap, object) else {
        return OWN_NOT_OBJECT;
    };
    let mut hint = heap.own_row.get();
    let member = if let Some(m) = hinted_row(ty, key, &mut hint) {
        Some(m)
    } else if ext_find(heap, p, ty, key).is_some() {
        // an extension cannot replace an own slot or accessor.
        return OWN_DATA;
    } else if rows(ty).is_empty() || key.0.is_null() {
        None
    } else {
        find_in_rows(ty, rows(ty), key.0.cast()).map(|(i, m)| {
            hint = i + 1;
            m
        })
    };
    if let Some(m) = member {
        heap.own_row.set(hint);
        if !own(m) {
            if ext_find(heap, p, ty, key).is_some() { return OWN_DATA; }
            return if inherited_shadow(heap, ty, key).is_some() { OWN_INHERITED } else { OWN_ABSENT };
        }
        if m.flags & (MEMBER_GETTER | MEMBER_SETTER) != 0 {
            return (if m.flags & MEMBER_GETTER != 0 { OWN_GETTER } else { 0 })
                | (if m.flags & MEMBER_SETTER != 0 { OWN_SETTER } else { 0 });
        }
        if !is_slot(ty, m) || read(ty, p, m.slot) != VAL_HOLE {
            return OWN_DATA;
        }
    } else if own_prototype(ty, key) {
        return OWN_DATA;
    }
    if member.is_some_and(|m| on_prototype(ty, m)) {
        OWN_INHERITED
    } else {
        OWN_ABSENT
    }
}
/// Reads member row `m` of `object` (a getter runs: VAL_EXCEPTION when it threw).
/// A hole (deleted or never written) can only inherit a prototype default on a non-own read.
unsafe fn read_member(heap: &Heap, iso: *mut lith_abi::Isolate, object: Value, p: *mut ObjectHeader, ty: &TypeInfo, m: &MemberInfo, with_default: bool) -> Value {
    if is_slot(ty, m) {
        let v = read(ty, p, m.slot);
        if v != VAL_HOLE {
            return v;
        }
        return if with_default && inherited(ty, m) { m.value } else { VAL_UNDEFINED };
    }
    if m.flags & MEMBER_GLOBAL != 0 {
        // a class value's static field: the isolate's global slot
        return if !iso.is_null() {
            (*(*iso).globals.add(m.slot as usize)).value
        } else if !heap.globals.is_null() && m.slot < heap.globals_len {
            (*heap.globals.add(m.slot as usize)).value
        } else {
            VAL_UNDEFINED
        };
    }
    if m.flags & MEMBER_METHOD != 0 {
        if ty.kind == ObjectKind::Closure {
            if let Some(v) = ext_find(heap, p, ty, m.name) { return v; }
        }
        // the emitter gives every method row a reader may reach its static closure (m5-program-units.ts)
        debug_assert!(m.value.0 != 0, "method row without its static closure");
        return if m.value.0 == 0 { VAL_UNDEFINED } else { m.value };
    }
    match m.getter {
        Some(get) if m.flags & MEMBER_SETTER == 0 || m.flags & MEMBER_GETTER != 0 => get(iso, object),
        _ => VAL_UNDEFINED,
    }
}
/// The own property `key` of `object` (undefined when absent): a static slot, an ext key, an object literal's method value,
/// or what its getter returns (VAL_EXCEPTION when the getter threw).
pub unsafe fn own_get(iso: *mut lith_abi::Isolate, heap: &Heap, object: Value, key: ObjectPtr<StringHeader>) -> Value {
    let Some((p, ty)) = typed_of(heap, object) else {
        return VAL_UNDEFINED;
    };
    match find(ty, key) {
        Some(m) if own(m) => read_member(heap, iso, object, p, ty, m, false),
        _ => ext_find(heap, p, ty, key).unwrap_or(VAL_UNDEFINED),
    }
}
/// Whether `object` has property `key` including a class's methods and accessors (the ToPrimitive method probe, S1): a
/// present data property, a member row or an ext key.
pub unsafe fn has_property(heap: &Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool {
    let Some((p, ty)) = typed_of(heap, object) else {
        return false;
    };
    has_resolved(heap, p, ty, key, find(ty, key)) || ty.kind == ObjectKind::Closure && (closure_length_key(ty, key) || closure_name_key(ty, key))
}

pub(crate) unsafe fn has_resolved(heap: &Heap, p: *mut ObjectHeader, ty: &TypeInfo, key: ObjectPtr<StringHeader>, member: Option<&MemberInfo>) -> bool {
    match member {
        Some(m) if !is_slot(ty, m) || on_prototype(ty, m) || read(ty, p, m.slot) != VAL_HOLE => true,
        _ => own_prototype(ty, key) || ext_find(heap, p, ty, key).is_some(),
    }
}
/// Whether `object[key] = v` has no writable slot, so that JS [[Set]] answers false (`Reflect.set`): a getter-only
/// accessor (a class's included: MEMBER_HIDDEN rows count), or any key but a setter's on a frozen object. A value the slot's type rejects is not this case: it
/// is a TypeError at the write.
pub(crate) unsafe fn read_only(p: *mut ObjectHeader, member: Option<&MemberInfo>) -> bool {
    match member {
        // a frozen object's setter still runs
        Some(m) if m.flags & MEMBER_SETTER != 0 => false,
        Some(m) if m.flags & MEMBER_GETTER != 0 => true,
        // frozen (lithrt_object_freeze); a static object's HF_READ_ONLY is its storage (a class value's statics live in globals)
        _ => (*p).flags() & (HF_READ_ONLY | HF_STATIC) == HF_READ_ONLY,
    }
}
// Literal-key Reflect.set can use the compiler's typed store only for a present, writable member.
unsafe fn has_writable_property(heap: &Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool {
    let Some((p, ty)) = typed_of(heap, object) else { return false };
    let member = find(ty, key);
    if ty.kind == ObjectKind::Closure && (*p).flags() & HF_STATIC != 0 {
        // OrdinarySet checks the first descriptor, not every object along the chain.
        // A frozen intermediate constructor with no such key is transparent.
        let (mut owner, mut class) = (p, ty);
        loop {
            if ext_find(heap, owner, class, key).is_some() {
                return can_write_ext(heap, owner, class);
            }
            if let Some(m) = find(class, key).filter(|m| own(m)) {
                return if m.flags & (MEMBER_GETTER | MEMBER_SETTER) != 0 {
                    m.flags & MEMBER_SETTER != 0
                } else {
                    can_write_ext(heap, owner, class)
                };
            }
            let Some(base) = static_ext_row(class).and_then(|row| typed_of(heap, row.value)) else { break };
            (owner, class) = base;
        }
    }
    // A deleted slot takes the write that adds the property again.
    !read_only(p, member) && (member.is_some_and(|m| own(m) && is_slot(ty, m)) || has_resolved(heap, p, ty, key, member))
}

/// `object[key]` including a class's methods (their static closures) and getters (called): the ToPrimitive method probe's
/// read. Undefined when absent.
pub unsafe fn get_property(iso: *mut lith_abi::Isolate, heap: &Heap, object: Value, key: ObjectPtr<StringHeader>) -> Value {
    lookup_property(iso, heap, object, key, true)
}

// An instance-only lookup cannot invoke a class value's static members, even with an open key.
unsafe fn lookup_property(iso: *mut lith_abi::Isolate, heap: &Heap, object: Value, key: ObjectPtr<StringHeader>, allow_static: bool) -> Value {
    let Some((_, ty)) = typed_of(heap, object) else {
        return VAL_UNDEFINED;
    };
    if !allow_static && ty.kind == ObjectKind::Closure {
        return VAL_UNDEFINED;
    }
    get_resolved(iso, heap, object, ty, key, find(ty, key))
}

pub(crate) unsafe fn get_resolved(iso: *mut lith_abi::Isolate, heap: &Heap, object: Value, ty: &TypeInfo, key: ObjectPtr<StringHeader>, member: Option<&MemberInfo>) -> Value {
    let p = object.as_ptr::<ObjectHeader>();
    match member {
        Some(m) if !own(m) => function_own(heap, object, ty, key)
            .or_else(|| ext_find(heap, p, ty, key))
            .or_else(|| inherited_shadow(heap, ty, key))
            .unwrap_or_else(|| read_member(heap, iso, object, p, ty, m, true)),
        Some(m) => read_member(heap, iso, object, p, ty, m, true),
        None => function_own(heap, object, ty, key).or_else(|| ext_find(heap, p, ty, key)).unwrap_or(VAL_UNDEFINED),
    }
}
/// How many members an object literal defines before its row `m`, counted as the front end counts `preceding` for a spread or
/// computed entry (checker/tir/objects.ts): rows keep definition order, except that index keys move to the front and do not
/// count. None for an index key, whose row no longer tells.
unsafe fn definition_index(ty: &TypeInfo, m: &MemberInfo) -> Option<u32> {
    if rank(m.name.value()) != u64::MAX { return None; }
    let before = rows(ty).iter().take_while(|r| !ptr::eq(*r, m)).filter(|r| property(ty, r) && !r.name.0.is_null() && rank(r.name.value()) == u64::MAX);
    Some(before.count() as u32)
}
// Both OrdinarySet (after checking the lookup descriptor) and CreateDataProperty
// define on the receiver. An inherited global must never be used as the destination.
unsafe fn define_data(heap: &mut Heap, object: Value, key: ObjectPtr<StringHeader>, value: Value, preceding: u32) -> bool {
    let Some((p, ty)) = typed_of(heap, object) else { return false };
    if !can_write_ext(heap, p, ty) { return false; }
    if let Some(m) = find(ty, key).filter(|m| own(m)) {
        if ty.kind != ObjectKind::Closure {
            // `{ ...source, get x() {} }`: the literal defines its accessor or method after this write and replaces the
            // value, which only leaves the key's place: keys written from here on come after that row.
            if let Some(i) = (!is_slot(ty, m)).then(|| definition_index(ty, m)).flatten().filter(|&i| i >= preceding) {
                let t = ensure_ext(heap, p, ty);
                if t.is_null() { return false; }
                (*t).next_position = (*t).next_position.max((u64::from(i) + 1) << 32);
                return true;
            }
            return own_set(heap, object, key, value);
        }
        if m.flags & MEMBER_GLOBAL != 0 {
            if heap.globals.is_null() || m.slot >= heap.globals_len { return false; }
            replace(heap, ptr::addr_of_mut!((*heap.globals.add(m.slot as usize)).value), value);
            return true;
        }
        if m.flags & MEMBER_METHOD == 0 { return false; }
    } else if read_only_function_key(ty, key) {
        return false;
    }
    ext_put(heap, p, ty, key, value, preceding)
}

/// `o[key] = v` for a dynamic key, invoking a matching setter when `iso` is non-null.
/// Returns `Err(STATUS_EXCEPTION)` when the setter threw (exception pending on `iso`); otherwise
/// `Ok(true)` on success or `Ok(false)` when the write is rejected (unsupported receiver, read-only
/// object/member, getter-only/method row, or wrong scalar slot kind).
pub unsafe fn set_property(
    iso: *mut lith_abi::Isolate,
    heap: &mut Heap,
    object: Value,
    key: ObjectPtr<StringHeader>,
    v: Value,
) -> Result<bool, Status> {
    let Some((p, ty)) = typed_of(heap, object) else {
        return Ok(false);
    };
    if v == VAL_HOLE || own_prototype(ty, key) || read_only_function_key(ty, key) {
        return Ok(false);
    }
    // An array reached through an interface (`{ length: number }`): the write is the array's own length, not a new property
    if array::is_kind((*p).type_id()) && is_text(key, b"length") {
        return Ok(v.is_number() && resize(heap, p, v.as_number()));
    }
    if let Some(m) = find(ty, key) {
        if m.flags & MEMBER_SETTER != 0 {
            let Some(set) = m.setter else {
                return Ok(false);
            };
            if iso.is_null() {
                return Ok(false);
            }
            return if set(iso, object, v) == VAL_EXCEPTION {
                Err(STATUS_EXCEPTION)
            } else {
                Ok(true)
            };
        }
        // A call `A.f()` that names the declaring class is bound to the method and never asks the class value, so replacing
        // an own static method would be seen by some calls only. An inherited one is shadowed: those calls probe for it.
        if ty.kind == ObjectKind::Closure && m.flags & MEMBER_METHOD != 0 && own(m) {
            return Ok(false);
        }
        if ty.kind == ObjectKind::Closure && m.flags & (MEMBER_GLOBAL | MEMBER_METHOD) != 0 {
            return Ok(has_writable_property(heap, object, key)
                && define_data(heap, object, key, v, after_rows(ty)));
        }
        if !is_slot(ty, m) || !can_write_ext(heap, p, ty) {
            return Ok(false);
        }
        if m.flags & MEMBER_READONLY != 0 || m.accepts.is_some_and(|check| !check((heap as *mut Heap).cast(), v)) {
            return Ok(false);
        }
        return Ok(write(heap, ty, p, m.slot, v));
    }
    if !can_write_ext(heap, p, ty) {
        return Ok(false);
    }
    Ok(ext_put(heap, p, ty, key, v, after_rows(ty)))
}
/// `o[key] = v` for a dynamic data key (without an isolate for setter dispatch).
pub unsafe fn own_set(heap: &mut Heap, object: Value, key: ObjectPtr<StringHeader>, v: Value) -> bool {
    set_property(ptr::null_mut(), heap, object, key, v).unwrap_or(false)
}
// During construction, an absent optional property starts as an undefined
// placeholder. Mark it as never written before publishing the object.
entry!(
    LithrtObjectOmitKeyFn,
    fn lithrt_object_omit_key(h: *mut lith_abi::Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool {
        let heap = heap(h);
        let Some((p, ty)) = typed_of(heap, object) else { return false };
        let Some(m) = find(ty, key) else { return false };
        if !can_write_ext(heap, p, ty) || !is_slot(ty, m) || kind(ty, m.slot) != SlotKind::Value
            || (*slot(p, m.slot)).value != VAL_UNDEFINED {
            return false;
        }
        (*slot(p, m.slot)).value = VAL_HOLE;
        true
    }
);

/// `delete o[key]`: true when the key is gone afterwards; false (strict-mode TypeError) for a key that cannot be
/// deleted — a non-configurable / read-only member, a scalar slot, a method / accessor row, or a read-only object.
pub unsafe fn own_delete(heap: &mut Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool {
    let Some((p, ty)) = typed_of(heap, object) else {
        return false;
    };
    if own_prototype(ty, key) {
        return false;
    }
    if !can_write_ext(heap, p, ty) {
        // a key that is not there needs no deleting, on a frozen object too
        return matches!(own_kind(heap, object, key), OWN_ABSENT | OWN_INHERITED);
    }
    match find(ty, key).map(|m| (m, is_slot(ty, m))) {
        Some((m, true)) => {
            if (*slot(p, m.slot)).value == VAL_HOLE && kind(ty, m.slot) == SlotKind::Value {
                return true;
            }
            if m.flags & (MEMBER_READONLY | MEMBER_NON_CONFIGURABLE) != 0 || kind(ty, m.slot) != SlotKind::Value {
                return false;
            }
            replace(heap, slot(p, m.slot).cast(), VAL_HOLE);
            true
        }
        // A prototype row can have a deletable own shadow.
        Some((m, false)) if own(m) => false,
        _ => {
            let t = ext_table(heap, p, ty);
            if !t.is_null() {
                table::delete(heap, t, key.value());
            }
            true
        }
    }
}
/// The array-index rank of a key (JS own-key order lists canonical array indices first, ascending): u64::MAX when the key
/// is not a canonical index. No allocation.
pub(crate) unsafe fn rank(key: Value) -> u64 {
    if !key.is_heap_ref() {
        return u64::MAX;
    }
    let (mut n, mut len, mut first) = (0u64, 0u32, 0u16);
    for u in string::units(key.as_ptr::<StringHeader>()) {
        if !(48..=57).contains(&u) {
            return u64::MAX;
        }
        if len == 0 {
            first = u;
        }
        len += 1;
        n = n * 10 + u64::from(u - 48);
        if n >= u64::from(u32::MAX) {
            return u64::MAX;
        }
    }
    if len == 0 || (len > 1 && first == 48) {
        u64::MAX
    } else {
        n
    }
}
/// Whether member row `m` is listed among the own keys of the object at `p`: the enumerable ones, or with `hidden` all.
#[inline]
unsafe fn listed(ty: &TypeInfo, p: *mut ObjectHeader, m: &MemberInfo, hidden: bool) -> bool {
    own(m) && (hidden || m.flags & MEMBER_NON_ENUMERABLE == 0) && property(ty, m) && !m.name.0.is_null() && (!is_slot(ty, m) || read(ty, p, m.slot) != VAL_HOLE)
}
// Symbol members have the internal well-known property names used by the
// compiler. They participate in CopyDataProperties but never Object.keys.
unsafe fn symbol_key(key: Value) -> bool {
    let mut units = string::units(key.as_ptr::<StringHeader>());
    if units.next() != Some(b'@' as u16) || units.next() != Some(1) {
        return false;
    }
    // Other strings containing the reserved separator remain string keys.
    let name = ObjectPtr::from_header(key.as_ptr::<ObjectHeader>());
    [b"@\x01iterator".as_slice(), b"@\x01asyncIterator", b"@\x01dispose", b"@\x01asyncDispose", b"@\x01toPrimitive", b"@\x01toStringTag"]
        .iter().any(|text| is_text(name, text))
}

/// The own enumerable keys that are strings.
pub unsafe fn own_keys(heap: &mut Heap, object: Value, birth: Birth) -> *mut ArrayObject<Value> {
    keys(heap, object, birth, false, false)
}

/// Calls `each` with every own key: the rows that `row` takes and the keys of the extension, merged by insertion position. Index
/// keys do not count as a position; whoever wants the order of JavaScript moves them to the front ([`keys`]).
pub(crate) unsafe fn each_key(heap: &Heap, object: Value, row: impl Fn(&TypeInfo, *mut ObjectHeader, &MemberInfo) -> bool, mut each: impl FnMut(Value)) {
    let Some((p, ty)) = typed_of(heap, object) else { return };
    let ext = ext_table(heap, p, ty);
    let length = if ext.is_null() { 0 } else { (*ext).length };
    // In the extension a function's `length` and `name` are `bind`'s own (`set_bound`), not listed; a class's static fields of those names are rows.
    let mut dynamic = (0..length).filter(|&i| table::live(ext, i)).map(|i| {
        (*(*ext).positions.add(i as usize) >> 32, (*(*ext).entries.add(i as usize)).key)
    }).filter(|&(_, key)| born(ty, key).is_none()).peekable();
    let mut before = 0;
    for key in rows(ty).iter().filter(|m| row(ty, p, m)).map(|m| m.name.value()) {
        while let Some((_, added)) = dynamic.next_if(|&(at, _)| at <= before) {
            each(added);
        }
        each(key);
        if dynamic.peek().is_some() && rank(key) == u64::MAX {
            before += 1;
        }
    }
    dynamic.for_each(|(_, key)| each(key));
}
/// The place of a function's `length` and `name` before its other string keys: it is born with them.
unsafe fn born(ty: &TypeInfo, key: Value) -> Option<u64> {
    let key = ObjectPtr::from_header(key.as_ptr::<ObjectHeader>());
    if closure_length_key(ty, key) { Some(u64::MAX - 3) } else if closure_name_key(ty, key) { Some(u64::MAX - 2) } else { None }
}
unsafe fn keys(heap: &mut Heap, object: Value, birth: Birth, symbols: bool, hidden: bool) -> *mut ArrayObject<Value> {
    let closure = typed_of(heap, object).map(|(_, ty)| ty).filter(|ty| ty.kind == ObjectKind::Closure);
    let method = |key: Value| closure.is_some_and(|ty| {
        find(ty, ObjectPtr::from_header(key.as_ptr::<ObjectHeader>())).is_some_and(|m| own(m) && m.flags & MEMBER_METHOD != 0)
    });
    let visible = |key| (symbols || !symbol_key(key)) && !method(key);
    let mut n = 0;
    each_key(heap, object, |ty, p, m| listed(ty, p, m, hidden), |key| n += usize::from(visible(key)));
    let out = count::allocate_array(heap, TYPE_VALUE_ARRAY, n as u32, birth).cast::<ArrayObject<Value>>();
    if out.is_null() || n == 0 {
        return out;
    }
    let mut written = 0;
    each_key(heap, object, |ty, p, m| listed(ty, p, m, hidden), |key| if visible(key) {
        count::retain(key);
        (*out).data.add(written).write(key);
        written += 1;
    });
    let slice = core::slice::from_raw_parts_mut((*out).data, n);
    let order = |key| if symbol_key(key) { u64::MAX } else { closure.and_then(|ty| born(ty, key)).unwrap_or_else(|| rank(key).min(u64::MAX - 1)) };
    if !slice.is_sorted_by_key(|&k| order(k)) {
        slice.sort_by_cached_key(|&k| order(k));
    }
    out
}
/// The value own_entries reads for `key` (None: no longer an own property, e.g. a getter deleted it), in O(1) for every
/// key own_keys produced in order. A row key is the row's own name pointer and rows come in row order, so the row at
/// `*hint` matches by identity; an ext key is one hash probe. Only a row the index-key sort moved, or a key a getter
/// removed, falls back to `find_from`'s scan. Reading ext first is exact because a listed row and an ext key never share
/// a name (slot / ext disjointness: set_property writes a named row's slot, ext_put refuses static names, and a
/// closure's ext shadow of an own static method is hidden from own_keys).
unsafe fn own_entry_value(heap: &Heap, iso: *mut lith_abi::Isolate, object: Value, p: *mut ObjectHeader, ty: &TypeInfo,
    key: ObjectPtr<StringHeader>, hint: &mut usize) -> Option<Value> {
    if let Some(m) = hinted_row(ty, key, hint) {
        return if listed(ty, p, m, false) { Some(read_member(heap, iso, object, p, ty, m, false)) } else { ext_find(heap, p, ty, key) };
    }
    if let Some(v) = ext_find(heap, p, ty, key) {
        debug_assert!(!find(ty, key).is_some_and(|m| listed(ty, p, m, false)), "a listed row and an ext key share a name");
        return Some(v);
    }
    match find_from(ty, key, hint) {
        Some(m) if listed(ty, p, m, false) => Some(read_member(heap, iso, object, p, ty, m, false)),
        _ => None,
    }
}
/// Object.entries / Object.values in one runtime call: `[k0, v0, k1, v1, …]` with the keys of [`own_keys`]
/// and each value read as `lithrt_object_get_own` reads it (a getter runs, in key order). Each key's value is found in
/// O(1) ([`own_entry_value`]), so the call is O(keys + rows), not O(keys × rows). Null when out of memory or when a
/// getter threw (the exception is pending).
pub unsafe fn own_entries(iso: *mut lith_abi::Isolate, heap: &mut Heap, object: Value, birth: Birth) -> *mut ArrayObject<Value> {
    struct KeySnapshot<'a> {
        heap: &'a mut Heap,
        keys: Value,
    }
    impl Drop for KeySnapshot<'_> {
        fn drop(&mut self) {
            unsafe { count::release(self.heap, self.keys) }
        }
    }
    let keys = own_keys(heap, object, Birth::NoZct);
    if keys.is_null() {
        return keys;
    }
    count::retain(Value::from_ptr(keys));
    let snapshot = KeySnapshot { heap, keys: Value::from_ptr(keys) };
    let n = (*keys).length;
    let Some(len) = n.checked_mul(2) else {
        return ptr::null_mut();
    };
    let out = count::allocate_array(snapshot.heap, TYPE_VALUE_ARRAY, len, birth).cast::<ArrayObject<Value>>();
    if out.is_null() {
        return out;
    }
    let mut hint = 0;
    let mut written = 0;
    for i in 0..n as usize {
        let key = ObjectPtr::from_header((*(*keys).data.add(i)).as_ptr::<ObjectHeader>());
        let Some((p, ty)) = typed_of(snapshot.heap, object) else { continue };
        let Some(v) = own_entry_value(snapshot.heap, iso, object, p, ty, key, &mut hint) else { continue };
        if v == VAL_EXCEPTION {
            if matches!(birth, Birth::NoZct) {
                (*out).length = (2 * written) as u32;
                // Transfer the abandoned zero-count array to the collector via a balanced release.
                count::retain(Value::from_ptr(out));
                count::release(snapshot.heap, Value::from_ptr(out));
            }
            return ptr::null_mut();
        }
        count::retain(key.value());
        (*out).data.add(2 * written).write(key.value());
        count::retain(v);
        (*out).data.add(2 * written + 1).write(v);
        written += 1;
    }
    (*out).length = (2 * written) as u32;
    out
}
/// The row of a class of the program as a value; its name is that of the class it extends.
pub(crate) unsafe fn is_class(ty: &TypeInfo) -> bool {
    ty.kind == ObjectKind::Closure && ty.function.as_ref().is_some_and(|f| f.flags & FUNCTION_CLASS != 0)
}
/// The JS class name of `object` (`o.constructor.name` of a class instance or a function), undefined for object literals,
/// shapes, classes and everything that has no class. Opaque handles answer with their Rust type name.
pub unsafe fn class_name(heap: &mut Heap, object: Value) -> Value {
    if !object.is_heap_ref() {
        return VAL_UNDEFINED;
    }
    let p = object.as_ptr::<ObjectHeader>();
    if (*p).type_id() == TYPE_OPAQUE {
        let name = super::native::opaque_type_name(heap, object);
        return if name.0.is_null() { VAL_UNDEFINED } else { name.value() };
    }
    match type_info(heap.program(), (*p).type_id()) {
        Some(ty) if matches!(ty.kind, ObjectKind::Object | ObjectKind::Native | ObjectKind::Closure) && !is_class(ty) && ty.flags & TYPE_FLAG_ANONYMOUS == 0 && !ty.name.0.is_null() => ty.name.value(),
        _ => VAL_UNDEFINED,
    }
}
#[inline]
unsafe fn iso_heap<'a>(iso: *mut lith_abi::Isolate) -> &'a mut Heap {
    &mut (*iso.cast::<crate::isolate::Isolate>()).heap
}

entry!(
    LithrtObjectOwnEntriesFn,
    fn lithrt_object_own_entries(iso: *mut lith_abi::Isolate, object: Value, birth: u32) -> ObjectPtr<ArrayObject<Value>> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(own_entries(iso, iso_heap(iso), object, b).cast())
    }
);
// Enumerate only extension keys. Returning undefined for a slot-only
// object keeps typed serialization allocation-free on the common path.
entry!(
    LithrtObjectExtKeysFn,
    fn lithrt_object_ext_keys(h: *mut lith_abi::Heap, object: Value) -> Value {
        let heap = heap(h);
        let Some((p, ty)) = typed_of(heap, object) else { return VAL_UNDEFINED };
        let ext = ext_table(heap, p, ty);
        if ext.is_null() {
            return VAL_UNDEFINED;
        }
        Value::from_ptr(own_keys(heap, Value::from_ptr(ext), Birth::Normal))
    }
);
entry!(
    inline LithrtObjectExtGetFn,
    fn lithrt_object_ext_get(h: *mut lith_abi::Heap, object: Value, key: ObjectPtr<StringHeader>) -> Value {
        ext_get(heap(h), object, key)
    }
);
entry!(
    inline LithrtObjectExtHasFn,
    fn lithrt_object_ext_has(h: *mut lith_abi::Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool {
        ext_has(heap(h), object, key)
    }
);
entry!(
    LithrtObjectExtSetFn,
    fn lithrt_object_ext_set(h: *mut lith_abi::Heap, object: Value, key: ObjectPtr<StringHeader>, value: Value) -> bool {
        ext_set(heap(h), object, key, value)
    }
);
entry!(
    inline LithrtObjectShadowsAnyFn,
    fn lithrt_object_shadows_any(h: *mut lith_abi::Heap) -> bool {
        (*h.cast::<Heap>()).shadows_any
    }
);
entry!(
    inline LithrtObjectOwnKindFn,
    fn lithrt_object_own_kind(h: *mut lith_abi::Heap, object: Value, key: ObjectPtr<StringHeader>) -> u32 {
        own_kind(heap(h), object, key)
    }
);
entry!(
    LithrtObjectGetOwnFn,
    fn lithrt_object_get_own(iso: *mut lith_abi::Isolate, object: Value, key: ObjectPtr<StringHeader>) -> Value {
        own_get(iso, iso_heap(iso), object, key)
    }
);
entry!(
    inline LithrtObjectHasPropertyFn,
    fn lithrt_object_has_property(h: *mut lith_abi::Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool {
        has_property(heap(h), object, key)
    }
);
entry!(
    LithrtObjectHasWritablePropertyFn,
    fn lithrt_object_has_writable_property(h: *mut lith_abi::Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool {
        has_writable_property(heap(h), object, key)
    }
);
entry!(
    LithrtObjectGetPropertyFn,
    fn lithrt_object_get_property(iso: *mut lith_abi::Isolate, object: Value, key: ObjectPtr<StringHeader>) -> Value {
        get_property(iso, iso_heap(iso), object, key)
    }
);
entry!(
    LithrtObjectGetInstancePropertyFn,
    fn lithrt_object_get_instance_property(iso: *mut lith_abi::Isolate, object: Value, key: ObjectPtr<StringHeader>) -> Value {
        lookup_property(iso, iso_heap(iso), object, key, false)
    }
);
entry!(
    LithrtObjectClassNameFn,
    fn lithrt_object_class_name(h: *mut lith_abi::Heap, object: Value) -> Value {
        class_name(heap(h), object)
    }
);
entry!(
    LithrtObjectFreezeFn,
    fn lithrt_object_freeze(h: *mut lith_abi::Heap, object: Value) -> () {
        if object.is_heap_ref() {
            let p = object.as_ptr::<ObjectHeader>();
            if (*p).flags() & HF_STATIC != 0 {
                // The closure header is shared read-only storage. Its per-isolate table
                // carries the runtime freeze bit, even before the first shadow write.
                let heap = heap(h);
                if let Some((_, ty)) = typed_of(heap, object).filter(|(_, ty)| ty.kind == ObjectKind::Closure) {
                    let table = ensure_ext(heap, p, ty);
                    if !table.is_null() {
                        (*table.cast::<ObjectHeader>()).type_and_flags |= HF_READ_ONLY;
                    }
                }
            } else if !value::is_string(object)
                && !matches!((*p).type_id(), TYPE_BIGINT | TYPE_BOXED_I64) {
                (*p).type_and_flags |= HF_READ_ONLY;
            }
        }
    }
);
entry!(
    LithrtObjectIsFrozenFn,
    fn lithrt_object_is_frozen(h: *mut lith_abi::Heap, object: Value) -> bool {
        if !object.is_heap_ref() || value::is_string(object) {
            return true;
        }
        let p = object.as_ptr::<ObjectHeader>();
        if matches!((*p).type_id(), TYPE_BIGINT | TYPE_BOXED_I64) {
            return true;
        }
        // a static closure: the bit is on its table (lithrt_object_freeze)
        let heap = heap(h);
        match typed_of(heap, object).filter(|(_, ty)| ty.kind == ObjectKind::Closure && (*p).flags() & HF_STATIC != 0) {
            Some((_, ty)) => {
                let table = ext_table(heap, p, ty);
                !table.is_null() && (*table.cast::<ObjectHeader>()).flags() & HF_READ_ONLY != 0
            }
            None => (*p).flags() & HF_READ_ONLY != 0,
        }
    }
);
entry!(
    LithrtObjectSpreadSetFn,
    fn lithrt_object_spread_set(h: *mut lith_abi::Heap, object: Value, key: ObjectPtr<StringHeader>, value: Value, preceding: u32) -> bool {
        let heap = heap(h);
        define_data(heap, object, key, value, preceding)
    }
);

entry!(
    LithrtObjectSetFn,
    fn lithrt_object_set(iso: *mut lith_abi::Isolate, object: Value, key: ObjectPtr<StringHeader>, value: Value, out: *mut bool) -> Status {
        match set_property(iso, iso_heap(iso), object, key, value) {
            Ok(ok) => {
                if !out.is_null() {
                    *out = ok;
                }
                STATUS_OK
            }
            Err(status) => status,
        }
    }
);
entry!(
    LithrtObjectDeleteFn,
    fn lithrt_object_delete(h: *mut lith_abi::Heap, object: Value, key: ObjectPtr<StringHeader>) -> bool {
        own_delete(heap(h), object, key)
    }
);
entry!(
    LithrtObjectOwnKeysFn,
    fn lithrt_object_own_keys(h: *mut lith_abi::Heap, object: Value, symbols: bool, hidden: bool, birth: u32) -> ObjectPtr<ArrayObject<Value>> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(keys(heap(h), object, b, symbols, hidden).cast())
    }
);

#[cfg(test)]
mod tests;

/// own_entries over M listed rows and K ext keys examines O(K + M) rows (it used to scan every row for each ext
/// key: O(K × M)). Counts, not time.
#[cfg(test)]
#[test]
fn own_entries_row_probes_are_linear_in_keys_plus_rows() {
    use crate::heap::Mode;
    unsafe {
        let mut probes = std::vec::Vec::new();
        for n in [16usize, 64, 256] {
            let mut h = Heap::new(Mode::Detached, ptr::null());
            let name = |h: &mut Heap, text: std::string::String| {
                let p = string::from_ascii(h, text.as_bytes(), Birth::Normal);
                count::retain(Value::from_ptr(p));
                ObjectPtr::<StringHeader>::from_header(p.cast())
            };
            // Object literal methods: listed, enumerable rows that need no slot.
            let members: std::vec::Vec<MemberInfo> = (0..n)
                .map(|i| MemberInfo {
                    accepts: None, value: Value::from_f64(i as f64), getter: None, setter: None,
                    name: name(&mut h, format!("m{i}")), slot: 0, flags: MEMBER_METHOD, method: ptr::null(),
                })
                .collect();
            const KINDS: [SlotKind; 1] = [SlotKind::Value];
            let mut types: std::vec::Vec<TypeInfo> = (0..22)
                .map(|_| TypeInfo { kind: ObjectKind::Builtin, ..RECORD_TYPE })
                .collect();
            types[21] = TypeInfo {
                kind: ObjectKind::Object, flags: 0, slot_count: 1, slot_kinds: KINDS.as_ptr(),
                member_count: n as u32, members: members.as_ptr(), ..RECORD_TYPE
            };
            let program = ProgramInfo {
                layout_hash: LAYOUT_HASH, types: types.as_ptr(), type_count: types.len() as u32,
                entry_count: 0, entries: ptr::null(), platform_symbols: ptr::null(),
            };
            h.gc.types = crate::gc::trace::CompiledTrace::root(&program);
            h.program = &program;
            let o = Value::from_ptr(slot::new(&mut h, TypeId(21), Birth::Normal));
            count::retain(o);
            for i in 0..n {
                let key = name(&mut h, format!("x{i}"));
                assert!(own_set(&mut h, o, key, Value::from_f64((1000 + i) as f64)));
            }
            let before = ROW_PROBES.with(core::cell::Cell::get);
            let flat = own_entries(ptr::null_mut(), &mut h, o, Birth::Normal);
            let used = ROW_PROBES.with(core::cell::Cell::get) - before;
            assert!(!flat.is_null());
            let flat = core::slice::from_raw_parts((*flat).data, (*flat).length as usize);
            assert_eq!(flat.len(), 4 * n);
            for (i, kv) in flat.chunks(2).enumerate() {
                let want = if i < n { (members[i].name.value(), Value::from_f64(i as f64)) } else { (kv[0], Value::from_f64((1000 + i - n) as f64)) };
                assert_eq!((kv[0], kv[1]), want, "entry {i}");
            }
            assert!(used <= 2 * (2 * n) + 2, "{n} rows + {n} ext keys: {used} row probes");
            // for-in rechecks each snapshot key through own_kind before visiting it.
            let scans = FIND_PROBES.with(core::cell::Cell::get);
            let before = ROW_PROBES.with(core::cell::Cell::get);
            for kv in flat.as_chunks::<2>().0 {
                let key = ObjectPtr::from_header(kv[0].as_ptr::<ObjectHeader>());
                assert_eq!(own_kind(&h, o, key), OWN_DATA);
            }
            let probes_used = ROW_PROBES.with(core::cell::Cell::get) - before
                + (FIND_PROBES.with(core::cell::Cell::get) - scans);
            assert!(probes_used <= 4 * n, "{n} rows + {n} ext keys: {probes_used} for-in row probes");
            eprintln!("own_entries rows={n} ext_keys={n} row_probes={used}");
            probes.push(used);
        }
        // Linear: 16x the keys and rows, ~16x the probes (the old scan grew 256x).
        assert!(probes[2] <= 20 * probes[0], "row probes grow faster than linearly: {probes:?}");
    }
}

mod hot;
