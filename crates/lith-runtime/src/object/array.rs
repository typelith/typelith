//! One typed implementation for the two array kinds; boxed operations dispatch
//! only at the boundary. Storage growth is quiet and preserves the owner link.
//! A boxed array's live prefix ends at min(length, capacity). Beyond capacity,
//! in-bounds reads yield undefined and writes materialize storage through the index.
//! Slots in [length, capacity) are unspecified for every kind (growth does not
//! initialize them) and never hold an owning edge: nothing reads them as
//! elements (get, copy and tracing stop at length), and a slot entering the
//! live prefix (push, set_length) is written without releasing the old bits.
use super::*;
use crate::gc::trace::ArrayStorage;

pub trait Element: Copy {
    const KIND: TypeId;
    const EMPTY: Self;
    unsafe fn write(heap: &mut Heap, p: *mut Self, v: Self) {
        let _ = heap;
        p.write(v);
    }
    /// Store into a slot outside the live prefix (unspecified bits, no edge).
    unsafe fn init(p: *mut Self, v: Self) {
        p.write(v);
    }
}
impl Element for Value {
    const KIND: TypeId = TYPE_VALUE_ARRAY;
    const EMPTY: Self = VAL_UNDEFINED;
    unsafe fn write(heap: &mut Heap, p: *mut Self, v: Self) {
        replace(heap, p, v);
    }
    unsafe fn init(p: *mut Self, v: Self) {
        count::retain(v);
        p.write(v);
    }
}
impl Element for JsFloat {
    const KIND: TypeId = TYPE_NUMBER_ARRAY;
    const EMPTY: Self = JsFloat::NAN;
}
#[inline]
pub fn is_kind(kind: TypeId) -> bool {
    matches!(kind, TYPE_VALUE_ARRAY | TYPE_NUMBER_ARRAY)
}
pub unsafe fn variant(p: &ObjectHeader) -> Option<ArrayVariant<'_>> {
    let raw = p as *const ObjectHeader;
    Some(match p.type_id() {
        TYPE_VALUE_ARRAY => ArrayVariant::Value(&*raw.cast()),
        TYPE_NUMBER_ARRAY => ArrayVariant::Number(&*raw.cast()),
        _ => return None,
    })
}
pub unsafe fn new(heap: &mut Heap, kind: TypeId, length: u32, birth: Birth) -> *mut ObjectHeader {
    // Defer backing stores larger than an allocator page until the first write.
    let prefix = if lazy_suffix(kind, length) { 0 } else { length };
    count::allocate_array_prefix(heap, kind, length, prefix, birth)
}
#[inline]
fn lazy_suffix(kind: TypeId, length: u32) -> bool {
    kind == TYPE_VALUE_ARRAY && length as usize > crate::allocator::PAGE_SIZE / mem::size_of::<Value>()
}
#[inline]
pub unsafe fn reserve(heap: &mut Heap, p: *mut ObjectHeader, n: u32) -> Status {
    if !writable(p) || !is_kind((*p).type_id()) {
        return STATUS_INVALID_ARGUMENT;
    }
    let a = p.cast::<ArrayObject<Value>>();
    if n <= (*a).capacity {
        return STATUS_OK;
    }
    grow_storage(heap, a, n)
}
#[cold]
unsafe fn grow_storage(heap: &mut Heap, a: *mut ArrayObject<Value>, n: u32) -> Status {
    // Skip the first doubling on spill. The inline slots stay in the owner,
    // so a second small backing block costs both a copy and a retirement.
    let mut cap = (*a).capacity.max(4 * ARRAY_EMPTY_INLINE_CAP);
    while cap < n {
        cap = cap.checked_mul(2).unwrap_or(n);
    }
    let e = mem::size_of::<Value>();
    let bytes = cap as usize * e;
    let words = bytes.div_ceil(8);
    if words > u32::MAX as usize {
        return STATUS_OVERFLOW;
    }
    let live = (*a).length.min((*a).capacity);
    let prefix = mem::size_of::<ArrayStorage>();
    let overwrite = if (*a).header.type_id() == TYPE_NUMBER_ARRAY { prefix..prefix + live as usize * e } else { 0..0 };
    let (storage, charged) = heap.allocator.allocate_for_copy(prefix + words * 8, overwrite);
    if storage.is_null() {
        return STATUS_OUT_OF_MEMORY;
    }
    (*storage).type_and_flags |= TYPE_ARRAY_STORAGE.0;
    (*storage).ref_count = words as u32;
    (*storage.cast::<ArrayStorage>()).owner = a.cast();
    let data = storage.cast::<u8>().add(mem::size_of::<ArrayStorage>());
    ptr::copy_nonoverlapping((*a).data.cast::<u8>(), data, live as usize * e);
    for i in live..(*a).length.min(cap) {
        data.cast::<Value>().add(i as usize).write(VAL_UNDEFINED);
    }
    if (*a).header.type_id() == TYPE_VALUE_ARRAY {
        heap.gc.resize_charge(heap.storage_size((*a).storage.0), charged);
    }
    if !(*a).storage.0.is_null() {
        heap.allocator.free((*a).storage.0);
    }
    (*a).data = data.cast();
    (*a).storage = ObjectPtr::from_header(storage);
    (*a).capacity = cap;
    STATUS_OK
}
#[inline]
pub unsafe fn get<T: Element>(p: *mut ArrayObject<T>, i: u32) -> Option<T> {
    if (*p).header.type_id() != T::KIND || i >= (*p).length {
        None
    } else if i >= (*p).capacity {
        Some(T::EMPTY)
    } else {
        Some((*p).data.add(i as usize).read())
    }
}
#[inline]
pub unsafe fn set<T: Element>(heap: &mut Heap, p: *mut ArrayObject<T>, i: u32, v: T) -> Status {
    if !writable(p.cast()) || (*p).header.type_id() != T::KIND || i >= (*p).length {
        return STATUS_INVALID_ARGUMENT;
    }
    if i >= (*p).capacity {
        let status = grow_storage(heap, p.cast(), i + 1);
        if status != STATUS_OK {
            return status;
        }
    }
    T::write(heap, (*p).data.add(i as usize), v);
    STATUS_OK
}
#[inline]
pub unsafe fn push<T: Element>(heap: &mut Heap, p: *mut ArrayObject<T>, v: T) -> Status {
    if !writable(p.cast()) || (*p).header.type_id() != T::KIND {
        return STATUS_INVALID_ARGUMENT;
    }
    let Some(n) = (*p).length.checked_add(1) else {
        return STATUS_OVERFLOW;
    };
    let status = reserve(heap, p.cast(), n);
    if status != STATUS_OK {
        return status;
    }
    T::init((*p).data.add((*p).length as usize), v);
    (*p).length = n;
    STATUS_OK
}
pub unsafe fn set_length_typed<T: Element>(
    heap: &mut Heap,
    p: *mut ArrayObject<T>,
    n: u32,
) -> Status {
    if !writable(p.cast()) || (*p).header.type_id() != T::KIND {
        return STATUS_INVALID_ARGUMENT;
    }
    if n > (*p).capacity && !lazy_suffix(T::KIND, n) {
        let status = grow_storage(heap, p.cast(), n);
        if status != STATUS_OK {
            return status;
        }
    }
    // Shrinking releases the popped elements; growing initializes the new
    // slots, whose previous bits are unspecified.
    for i in n..(*p).length.min((*p).capacity) {
        T::write(heap, (*p).data.add(i as usize), T::EMPTY);
    }
    for i in (*p).length..n.min((*p).capacity) {
        T::init((*p).data.add(i as usize), T::EMPTY);
    }
    (*p).length = n;
    STATUS_OK
}
pub unsafe fn set_length(heap: &mut Heap, p: *mut ObjectHeader, n: u32) -> Status {
    match (*p).type_id() {
        TYPE_VALUE_ARRAY => set_length_typed::<Value>(heap, p.cast(), n),
        TYPE_NUMBER_ARRAY => set_length_typed::<JsFloat>(heap, p.cast(), n),
        _ => STATUS_INVALID_ARGUMENT,
    }
}
#[inline]
pub unsafe fn get_boxed(p: *mut ObjectHeader, i: u32) -> Option<Value> {
    match (*p).type_id() {
        TYPE_VALUE_ARRAY => get::<Value>(p.cast(), i),
        TYPE_NUMBER_ARRAY => get::<JsFloat>(p.cast(), i).map(Value::number),
        _ => None,
    }
}
/// The caller has checked the owner, bounds, and write permission. Both forms
/// occupy one Value word. No allocation or safepoint occurs during conversion.
unsafe fn widen_numbers(heap:&mut Heap,p: *mut ArrayObject<Value>) {
    for i in 0..(*p).length as usize {
        let slot = (*p).data.add(i);
        slot.write(Value::number(slot.cast::<JsFloat>().read()));
    }
    let flags = (*p).header.type_and_flags & !TYPE_ID_MASK;
    (*p).header.type_and_flags = flags | TYPE_VALUE_ARRAY.0;
    heap.account_object(p.cast(),true);
}
#[inline]
pub unsafe fn set_boxed(heap: &mut Heap, p: *mut ObjectHeader, i: u32, v: Value) -> Status {
    if (*p).type_id() == TYPE_NUMBER_ARRAY {
        if v.is_number() {
            return set::<JsFloat>(heap, p.cast(), i, v.as_number());
        }
        if !writable(p) || i >= (*p.cast::<ArrayObject<Value>>()).length {
            return STATUS_INVALID_ARGUMENT;
        }
        widen_numbers(heap,p.cast());
    }
    set::<Value>(heap, p.cast(), i, v)
}
#[inline]
unsafe fn push_boxed(heap: &mut Heap, p: *mut ObjectHeader, v: Value) -> Status {
    if (*p).type_id() == TYPE_NUMBER_ARRAY {
        if v.is_number() {
            return push::<JsFloat>(heap, p.cast(), v.as_number());
        }
        let Some(n) = (*p.cast::<ArrayObject<Value>>()).length.checked_add(1) else {
            return STATUS_OVERFLOW;
        };
        let status = reserve(heap, p, n);
        if status != STATUS_OK {
            return status;
        }
        widen_numbers(heap,p.cast());
    }
    push::<Value>(heap, p.cast(), v)
}
pub unsafe fn fill<T: Element>(
    heap: &mut Heap,
    p: *mut ArrayObject<T>,
    v: T,
    start: u32,
    end: u32,
) -> Status {
    if !writable(p.cast()) || (*p).header.type_id() != T::KIND || start > end || end > (*p).length {
        return STATUS_INVALID_ARGUMENT;
    }
    if end > (*p).capacity && start < end {
        let status = grow_storage(heap, p.cast(), end);
        if status != STATUS_OK {
            return status;
        }
    }
    for i in start..end {
        T::write(heap, (*p).data.add(i as usize), v);
    }
    STATUS_OK
}
// The caller has already read the result. The old tail lies outside the
// new live prefix and transfers its edge rather than duplicating it.
entry!(
    LithrtArrayShiftFn,
    fn lithrt_array_shift(h: *mut lith_abi::Heap, array: Value) -> Status {
        let kind = value::type_of(array);
        let p = array.as_ptr::<ArrayObject<Value>>();
        if !is_kind(kind) || !writable(p.cast()) || (*p).length == 0 {
            return STATUS_INVALID_ARGUMENT;
        }
        let live = (*p).length.min((*p).capacity) as usize;
        if live != 0 {
            let data = (*p).data;
            if kind == TYPE_VALUE_ARRAY {
                count::release(heap(h), data.read());
            }
            ptr::copy(data.add(1), data, live - 1);
            if (*p).length > (*p).capacity {
                data.add(live - 1).write(VAL_UNDEFINED);
            }
        }
        (*p).length -= 1;
        STATUS_OK
    }
);
pub unsafe fn copy(
    heap: &mut Heap,
    d: *mut ObjectHeader,
    di: u32,
    s: *mut ObjectHeader,
    si: u32,
    n: u32,
) -> Status {
    if !is_kind((*d).type_id()) || !is_kind((*s).type_id()) || !writable(d) {
        return STATUS_INVALID_ARGUMENT;
    }
    let dl = (*d.cast::<ArrayObject<Value>>()).length;
    let sl = (*s.cast::<ArrayObject<Value>>()).length;
    if di > dl || n > dl - di || si > sl || n > sl - si {
        return STATUS_INVALID_ARGUMENT;
    }
    if n == 0 {
        return STATUS_OK;
    }
    let (dk, sk) = ((*d).type_id(), (*s).type_id());
    if dk == sk {
        let dest = d.cast::<ArrayObject<Value>>();
        let src_cap = (*s.cast::<ArrayObject<Value>>()).capacity;
        let copied = n.min(src_cap.saturating_sub(si));
        if copied != 0 && di + copied > (*dest).capacity {
            let status = grow_storage(heap, dest, di + copied);
            if status != STATUS_OK {
                return status;
            }
        }
        let src = (*s.cast::<ArrayObject<Value>>()).data.add(si.min(src_cap) as usize);
        let dst = (*dest).data.add(di.min((*dest).capacity) as usize);
        if dk == TYPE_VALUE_ARRAY {
            // Slots in the intersection transfer ownership through memmove.
            // Retain only source minus destination, release destination minus source.
            let edge = if d == s { copied.min(di.abs_diff(si)) } else { copied };
            let (keep, drop) = if di < si { (copied - edge, 0) } else { (0, copied - edge) };
            for i in keep..keep + edge {
                count::retain(src.add(i as usize).read());
            }
            for i in drop..drop + edge {
                count::release(heap, dst.add(i as usize).read());
            }
        }
        ptr::copy(src, dst, copied as usize);
        // Clear the implicit part after memmove: it may overlap the source.
        for i in di + copied..(di + n).min((*dest).capacity) {
            replace(heap, (*dest).data.add(i as usize), VAL_UNDEFINED);
        }
        return STATUS_OK;
    }
    // Different kinds are different arrays (no overlap): element by element; a number destination widens in place at
    // its first non-number, after which the remaining elements are Value writes.
    for i in 0..n {
        let status = set_boxed(heap, d, di + i, get_boxed(s, si + i).unwrap());
        if status != STATUS_OK {
            return status;
        }
    }
    STATUS_OK
}
/// A fresh array of the elements `start..end`, with the source's storage kind (a `number[]` copy stays JsFloat storage: a
/// later non-number write widens it in place).
pub unsafe fn copy_of(
    heap: &mut Heap,
    p: *mut ObjectHeader,
    start: u32,
    end: u32,
    birth: Birth,
) -> *mut ObjectHeader {
    let kind = (*p).type_id();
    if !is_kind(kind) || start > end || end > (*p.cast::<ArrayObject<Value>>()).length {
        return ptr::null_mut();
    }
    // The source owns its elements while the allocation may collect.
    count::retain(Value::from_ptr(p));
    let prefix = end.min((*p.cast::<ArrayObject<Value>>()).capacity).saturating_sub(start);
    let q = count::allocate_array_prefix(heap, kind, end - start, prefix, birth);
    if !q.is_null() && prefix != 0 {
        let n = prefix as usize;
        let src = (*p.cast::<ArrayObject<Value>>()).data.add(start as usize);
        // A fresh array's slots hold no references: plain copy, then count the Value elements.
        ptr::copy_nonoverlapping(src, (*q.cast::<ArrayObject<Value>>()).data, n);
        if kind == TYPE_VALUE_ARRAY {
            for i in 0..n {
                count::retain(src.add(i).read());
            }
        }
    }
    count::release(heap, Value::from_ptr(p));
    q
}
entry!(
    inline LithrtArrayNewFn,
    fn lithrt_array_new(
        h: *mut lith_abi::Heap,
        kind: TypeId,
        n: u32,
        birth: u32,
    ) -> ObjectPtr<ObjectHeader> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(new(heap(h), kind, n, b))
    }
);
entry!(
    inline LithrtArrayLengthFn,
    fn lithrt_array_length(_h: *mut lith_abi::Heap, p: ObjectPtr<ObjectHeader>) -> u32 {
        (*p.0.cast::<ArrayObject<Value>>()).length
    }
);
entry!(
    LithrtArraySetLengthFn,
    fn lithrt_array_set_length(
        h: *mut lith_abi::Heap,
        p: ObjectPtr<ObjectHeader>,
        n: u32,
    ) -> Status {
        set_length(heap(h), p.0, n)
    }
);
entry!(
    LithrtArrayCopyFn,
    fn lithrt_array_copy(
        h: *mut lith_abi::Heap,
        d: ObjectPtr<ObjectHeader>,
        di: u32,
        s: ObjectPtr<ObjectHeader>,
        si: u32,
        n: u32,
    ) -> Status {
        copy(heap(h), d.0, di, s.0, si, n)
    }
);
entry!(
    LithrtArrayCopyOfFn,
    fn lithrt_array_copy_of(
        h: *mut lith_abi::Heap,
        p: ObjectPtr<ObjectHeader>,
        start: u32,
        end: u32,
        birth: u32,
    ) -> ObjectPtr<ObjectHeader> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(copy_of(heap(h), p.0, start, end, b))
    }
);
entry!(
    inline LithrtArrayGetValueFn,
    fn lithrt_array_get_value(
        _h: *mut lith_abi::Heap,
        p: ObjectPtr<ArrayObject<Value>>,
        i: u32,
        out: *mut Value,
    ) -> Status {
        if out.is_null() {
            return STATUS_INVALID_ARGUMENT;
        }
        let Some(v) = get_boxed(p.0, i) else {
            return STATUS_INVALID_ARGUMENT;
        };
        out.write(v);
        STATUS_OK
    }
);
entry!(
    inline LithrtArraySetValueFn,
    fn lithrt_array_set_value(
        h: *mut lith_abi::Heap,
        p: ObjectPtr<ArrayObject<Value>>,
        i: u32,
        v: Value,
    ) -> Status {
        set_boxed(heap(h), p.0, i, v)
    }
);
entry!(
    inline LithrtArrayPushValueFn,
    fn lithrt_array_push_value(
        h: *mut lith_abi::Heap,
        p: ObjectPtr<ArrayObject<Value>>,
        v: Value,
    ) -> Status {
        push_boxed(heap(h), p.0, v)
    }
);
entry!(
    LithrtArrayFillNumberFn,
    fn lithrt_array_fill_number(
        h: *mut lith_abi::Heap,
        p: ObjectPtr<ArrayObject<JsFloat>>,
        v: f64,
        start: u32,
        end: u32,
    ) -> Status {
        fill(heap(h), p.0.cast(), v as JsFloat, start, end)
    }
);
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn growth_counts_overlap_and_shrink() {
        unsafe {
            for mode in [crate::heap::Mode::Detached, crate::heap::Mode::Isolate] {
                let mut h = Heap::new(mode, ptr::null());
                let a =
                    new(&mut h, TYPE_VALUE_ARRAY, 2, Birth::Normal).cast::<ArrayObject<Value>>();
                assert!((*a).storage.0.is_null());
                let s = string::from_ascii(&mut h, b"edge", Birth::Normal);
                let v = Value::from_ptr(s);
                assert_eq!(set(&mut h, a, 0, v), STATUS_OK);
                assert_eq!((*s).header.ref_count, 1);
                assert_eq!(copy(&mut h, a.cast(), 1, a.cast(), 0, 1), STATUS_OK);
                assert_eq!((*s).header.ref_count, 2);
                assert_eq!(reserve(&mut h, a.cast(), 20), STATUS_OK);
                assert!(!(*a).storage.0.is_null());
                assert_eq!((*(*a).storage.0.cast::<ArrayStorage>()).owner, a.cast());
                let data = (*a).data;
                assert_eq!(push(&mut h, a, v), STATUS_OK);
                assert_eq!((*a).data, data);
                assert_eq!(get(a, 2), Some(v));
                assert_eq!((*s).header.ref_count, 3);
                assert_eq!(set_length(&mut h, a.cast(), 1), STATUS_OK);
                assert_eq!((*s).header.ref_count, 1);
                // Past the length is not an element (the tail is unspecified).
                assert_eq!(get::<Value>(a, 1), None);
                assert_eq!(set_length(&mut h, a.cast(), 25), STATUS_OK);
                assert_eq!(get::<Value>(a, 1), Some(VAL_UNDEFINED));
                assert_eq!(get::<Value>(a, 24), Some(VAL_UNDEFINED));
                assert_eq!(set_length(&mut h, a.cast(), 0), STATUS_OK);
                assert_eq!((*s).header.ref_count, 0);
            }
        }
    }
    #[test]
    fn implicit_suffix_survives_copy_overlap_and_resize() {
        unsafe {
            let mut h = Heap::detached();
            let p = new(&mut h, TYPE_VALUE_ARRAY, u32::MAX, Birth::Normal);
            let a = p.cast::<ArrayObject<Value>>();
            assert_eq!((*a).capacity, ARRAY_EMPTY_INLINE_CAP);
            assert_eq!(get_boxed(p, u32::MAX - 1), Some(VAL_UNDEFINED));
            let child = string::from_ascii(&mut h, b"edge", Birth::Normal);
            let edge = Value::from_ptr(child);
            assert_eq!(set_boxed(&mut h, p, 100, edge), STATUS_OK);
            assert_eq!(get_boxed(p, 99), Some(VAL_UNDEFINED));
            let q = copy_of(&mut h, p, 95, u32::MAX, Birth::Normal);
            assert_eq!(get_boxed(q, 5), Some(edge));
            assert_eq!(get_boxed(q, (*a).capacity - 95), Some(VAL_UNDEFINED));
            assert_eq!((*child).header.ref_count, 2);
            // The copied undefined suffix clears index 100 after moving its edge.
            assert_eq!(copy(&mut h, p, 0, p, 100, u32::MAX - 100), STATUS_OK);
            assert_eq!(get_boxed(p, 0), Some(edge));
            assert_eq!(get_boxed(p, 100), Some(VAL_UNDEFINED));
            assert_eq!((*child).header.ref_count, 2);
            assert_eq!(copy(&mut h, p, 512, q, 5, 1), STATUS_OK);
            assert_eq!(get_boxed(p, 512), Some(edge));
            assert_eq!((*child).header.ref_count, 3);
            assert_eq!(set_length(&mut h, p, 0), STATUS_OK);
            assert_eq!((*child).header.ref_count, 1);
            assert_eq!(set_length(&mut h, p, u32::MAX), STATUS_OK);
            assert_eq!(get_boxed(p, 512), Some(VAL_UNDEFINED));
            assert_eq!(get_boxed(p, u32::MAX - 1), Some(VAL_UNDEFINED));
        }
    }

    #[test]
    fn numeric_kinds_and_copy_conversion() {
        unsafe {
            let mut h = Heap::detached();
            let n = new(&mut h, TYPE_NUMBER_ARRAY, 2, Birth::Normal);
            assert_eq!(set_boxed(&mut h, n, 2, VAL_TRUE), STATUS_INVALID_ARGUMENT);
            assert_eq!((*n).type_id(), TYPE_NUMBER_ARRAY);
            assert_eq!(set_boxed(&mut h, n, 0, Value::number(-0.0)), STATUS_OK);
            let v = new(&mut h, TYPE_VALUE_ARRAY, 2, Birth::Normal);
            assert_eq!(copy(&mut h, v, 0, n, 0, 2), STATUS_OK);
            assert_eq!(
                get_boxed(v, 0).unwrap().as_number().to_bits(),
                (-0.0 as JsFloat).to_bits()
            );
            set_length(&mut h, n, 0);
            set_length(&mut h, n, 1);
            assert!(get::<JsFloat>(n.cast(), 0).unwrap().is_nan());
            let optional = new(&mut h, TYPE_VALUE_ARRAY, 1, Birth::Normal);
            set_length(&mut h, optional, 2);
            assert_eq!(get_boxed(optional, 1), Some(VAL_UNDEFINED));
        }
    }

    #[test]
    fn widening_preserves_inline_and_external_storage_and_owning_edges() {
        unsafe {
            for length in [4, ARRAY_INLINE_MAX + 1] {
                let mut h = Heap::detached();
                let p = new(&mut h, TYPE_NUMBER_ARRAY, length, Birth::Normal);
                let array = p.cast::<ArrayObject<Value>>();
                let data = (*array).data;
                let storage = (*array).storage.0;
                let flags = (*p).type_and_flags & !TYPE_ID_MASK;
                let nan = f64::from_bits(0xfff8_0000_0000_0001);
                fill(&mut h, p.cast(), nan, 0, length);
                set(&mut h, p.cast(), 0, -0.0);
                let child = string::from_ascii(&mut h, b"edge", Birth::Normal);
                assert_eq!(set_boxed(&mut h, p, 2, Value::from_ptr(child)), STATUS_OK);
                assert_eq!((*array).data, data);
                assert_eq!((*array).storage.0, storage);
                assert_eq!((*p).type_and_flags, flags | TYPE_VALUE_ARRAY.0);
                assert_eq!(get_boxed(p, 0), Some(Value::number(-0.0)));
                assert_eq!(get_boxed(p, 1), Some(Value::number(f64::NAN)));
                assert_eq!((*child).header.ref_count, 1);
                assert_eq!(set_boxed(&mut h, p, 2, VAL_FALSE), STATUS_OK);
                assert_eq!((*child).header.ref_count, 0);
            }
        }
    }

    #[test]
    fn copy_widens_on_first_non_number() {
        unsafe {
            let mut h = Heap::detached();
            let source = new(&mut h, TYPE_VALUE_ARRAY, 3, Birth::Normal);
            let dest = new(&mut h, TYPE_NUMBER_ARRAY, 3, Birth::Normal);
            let numbers = [1.0, 2.0, 3.0].map(Value::number);
            let values = [Value::number(9.0), VAL_TRUE, Value::number(8.0)];
            for i in 0..3 {
                assert_eq!(set_boxed(&mut h, source, i, values[i as usize]), STATUS_OK);
                assert_eq!(set_boxed(&mut h, dest, i, numbers[i as usize]), STATUS_OK);
            }
            assert_eq!(copy(&mut h, dest, 0, source, 0, 3), STATUS_OK);
            assert_eq!(get_boxed(dest, 0), Some(values[0]));
            assert_eq!(get_boxed(dest, 1), Some(values[1]));
            assert_eq!(get_boxed(dest, 2), Some(values[2]));
        }
    }
}
