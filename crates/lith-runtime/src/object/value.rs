//! Value boxing is supplied by ABI Value; metadata-dependent operations take
//! the heap's immutable ProgramInfo, including in detached scopes without TLS.
use super::*;
use crate::bigint::entries as bigint;

#[inline]
pub unsafe fn type_of(v: Value) -> TypeId {
    if v.is_heap_ref() {
        (*v.as_ptr::<ObjectHeader>()).type_id()
    } else {
        TYPE_NONE
    }
}
#[inline]
pub unsafe fn is_string(v: Value) -> bool {
    (TYPE_ASCII_STRING.0..=TYPE_UTF8_STRING.0).contains(&type_of(v).0)
}
/// A boxed 64-bit integer or runtime handle (`TYPE_BOXED_I64`, a one-slot scalar box).
#[inline]
pub unsafe fn is_boxed_i64(v: Value) -> bool {
    type_of(v) == TYPE_BOXED_I64
}
/// The 8 bytes of a boxed 64-bit integer (caller checked `is_boxed_i64`), independent of target pointer width.
#[inline]
pub unsafe fn boxed_i64_bits(v: Value) -> u64 {
    *v.as_ptr::<u8>().add(OFF_BOX_VALUE as usize).cast::<u64>()
}
/// Two boxed 64-bit integers are equal when their 8 bytes are (by value like BigInt, no interning).
#[inline]
unsafe fn boxed_i64_equals(a: Value, b: Value) -> bool {
    is_boxed_i64(a) && is_boxed_i64(b) && boxed_i64_bits(a) == boxed_i64_bits(b)
}
/// Whether a Value can be a boxed i32: only the 32-bit codec makes one (m5-value-codec boxInt32, an integer outside the small
/// range); on 64 bits every i32 is a number and Heap::allocate asserts it. The tests exercise the narrow kind on a wide host.
pub(crate) const BOXED_I32: bool = cfg!(any(target_pointer_width = "32", test));
/// The i32 payload is only four bytes, even when testing the narrow ABI on a wide host.
#[inline]
unsafe fn numeric_f64(v: Value) -> Option<f64> {
    if v.is_number() {
        Some(v.as_f64())
    } else if BOXED_I32 && type_of(v) == TYPE_BOXED_I32 {
        Some(*v.as_ptr::<u8>().add(OFF_BOX_VALUE as usize).cast::<i32>() as f64)
    } else {
        None
    }
}
/// SameValueZero (`zero`) or strict equality: numbers by value (NaN only under SameValueZero), strings, BigInts and boxed
/// 64-bit integers (by their 8 bytes) by contents, every other value by identity.
#[inline]
pub unsafe fn equals(left: Value, right: Value, zero: bool) -> bool {
    if let Some(x) = numeric_f64(left) {
        return numeric_f64(right).is_some_and(|y| x == y || zero && x.is_nan() && y.is_nan());
    }
    if is_string(left) {
        return is_string(right) && string::equals(left.as_ptr(), right.as_ptr());
    }
    if bigint::is_bigint(left) {
        return bigint::is_bigint(right) && bigint::equals(left, right);
    }
    if is_boxed_i64(left) {
        return boxed_i64_equals(left, right);
    }
    left == right
}
#[inline]
pub unsafe fn truthy(v: Value) -> bool {
    if matches!(v, VAL_NULL | VAL_UNDEFINED | VAL_FALSE | VAL_HOLE) {
        false
    } else if let Some(n) = numeric_f64(v) {
        n != 0.0 && !n.is_nan()
    } else if is_string(v) {
        (*v.as_ptr::<StringHeader>()).length != 0
    } else if bigint::is_bigint(v) {
        bigint::truthy(v)
    } else if is_boxed_i64(v) {
        boxed_i64_bits(v) != 0
    } else {
        true
    }
}
#[inline]
pub fn mix(mut x: u64) -> u64 {
    x ^= x >> 30;
    x = x.wrapping_mul(0xbf58476d1ce4e5b9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94d049bb133111eb);
    x ^ (x >> 31)
}
/// Hash bits of a number key: both zeros alike, NaN canonical (SameValueZero).
#[inline]
pub fn number_bits(n: f64) -> u64 {
    if n == 0.0 {
        0
    } else {
        Value::from_f64(n).addr() as u64
    }
}
#[inline]
pub unsafe fn hash_number(n: f64, seed: u64) -> u64 {
    mix(seed ^ number_bits(n))
}
#[inline]
pub unsafe fn hash_string(s: *mut StringHeader, seed: u64) -> u64 {
    mix(seed ^ string::hash(s) as u64)
}
/// The hash of a key under SameValueZero (`equals(_, _, true)` keys hash alike).
#[inline]
pub unsafe fn hash(v: Value, seed: u64) -> u64 {
    let bits = if let Some(n) = numeric_f64(v) {
        number_bits(n)
    } else if is_string(v) {
        string::hash(v.as_ptr()) as u64
    } else if bigint::is_bigint(v) {
        bigint::hash(v)
    } else if is_boxed_i64(v) {
        boxed_i64_bits(v)
    } else {
        v.addr() as u64
    };
    mix(seed ^ bits)
}
entry!(
    inline LithrtValueIsStringFn,
    fn lithrt_value_is_string(value: Value) -> bool {
        is_string(value)
    }
);
entry!(
    inline LithrtValueIsArrayFn,
    fn lithrt_value_is_array(value: Value) -> bool {
        super::array::is_kind(type_of(value))
    }
);
entry!(
    inline LithrtValueTruthyFn,
    fn lithrt_value_truthy(value: Value) -> bool {
        truthy(value)
    }
);
entry!(
    inline LithrtValueTypeFn,
    fn lithrt_value_type(value: Value) -> TypeId {
        type_of(value)
    }
);
entry!(
    inline LithrtTypeFlagsFn,
    fn lithrt_type_flags(h: *mut lith_abi::Heap, type_id: TypeId) -> u32 {
        type_info(heap(h).program(), type_id).map_or(0, |ty| ty.flags)
    }
);
entry!(
    inline LithrtValueStrictEqualsFn,
    fn lithrt_value_strict_equals(_h: *mut lith_abi::Heap, left: Value, right: Value) -> bool {
        equals(left, right, false)
    }
);
entry!(
    inline LithrtValueSameValueZeroFn,
    fn lithrt_value_same_value_zero(_h: *mut lith_abi::Heap, left: Value, right: Value) -> bool {
        equals(left, right, true)
    }
);
entry!(
    inline LithrtValueIsFunctionFn,
    fn lithrt_value_is_function(h: *mut lith_abi::Heap, value: Value) -> bool {
        type_of(value) == TYPE_NATIVE_FUNCTION
            || type_info(heap(h).program(), type_of(value))
                .is_some_and(|t| t.kind == ObjectKind::Closure)
    }
);

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn primitives() {
        unsafe {
            for n in [
                0.0,
                -0.0,
                1.0,
                -1.0,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NAN,
            ] {
                let v = Value::number(n);
                assert!(v.is_number());
                assert!(!v.is_heap_ref());
                assert_eq!(equals(v, v, false), !n.is_nan());
                assert!(equals(v, v, true));
            }
            assert_eq!(
                hash(Value::number(-0.0), 7),
                hash(Value::number(0.0), 7)
            );
            assert!(!truthy(Value::number(f64::NAN)));
            assert!(!truthy(VAL_HOLE));
            assert!(truthy(VAL_TRUE));
        }
    }
    /// Two boxes of the same 64-bit integer (past 2^53, so a double could not hold it) are strictly equal,
    /// SameValueZero-equal and hash alike; different bits are not equal; a zeroed (consumed) handle is falsy.
    #[test]
    fn boxed_i64_by_value() {
        unsafe {
            let mut h = Heap::detached();
            let big = (0x1234_5678u64 << 32) | 0x9abc_def1u64;
            let mut boxed = |bits: u64| {
                let p = h.allocate(TYPE_BOXED_I64, mem::size_of::<ObjectHeader>() + mem::size_of::<u64>(), Birth::Normal);
                assert!(!p.is_null());
                *p.cast::<u8>().add(OFF_BOX_VALUE as usize).cast::<u64>() = bits;
                Value::from_ptr(p)
            };
            let (a, b, c, hi_diff, z) = (boxed(big), boxed(big), boxed(big + 1), boxed(big ^ (1u64 << 40)), boxed(0));
            assert_ne!(a, b);
            assert!(is_boxed_i64(a));
            assert_eq!(boxed_i64_bits(a), big);
            assert!(equals(a, b, false));
            assert!(equals(a, b, true));
            assert!(!equals(a, c, false));
            assert!(!equals(a, hi_diff, false));
            assert!(!equals(a, Value::from_f64(big as f64), false));
            assert!(!equals(a, VAL_NULL, false));
            assert_eq!(hash(a, 7), hash(b, 7));
            assert!(truthy(a));
            assert!(!truthy(z));
        }
    }
}

#[test]
fn boxed_i32_number_semantics() {
    unsafe {
        let mut h = Heap::detached();
        let map = table::new(&mut h, TYPE_MAP, Birth::Normal);
        for n in [1 << 30, i32::MIN, 0, i32::MAX] {
            let [a, b] = [(); 2].map(|_| {
                let p = h.allocate(TYPE_BOXED_I32, mem::size_of::<ObjectHeader>() + mem::size_of::<i32>(), Birth::Normal);
                p.add(1).cast::<i32>().write(n);
                Value::from_ptr(p)
            });
            let number = Value::from_f64(n as f64);
            assert_eq!(truthy(a), n != 0);
            let exact = number.as_f64() == n as f64;
            for (other, equal) in [(a, true), (b, true), (number, exact)] {
                assert_eq!(lithrt_value_strict_equals(ptr::null_mut(), a, other), equal);
                assert_eq!(lithrt_value_same_value_zero(ptr::null_mut(), other, a), equal);
                if equal { assert_eq!(hash(a, 42), hash(other, 42)); }
            }
            let next = Value::from_f64(n as f64 + 1.);
            assert_eq!(equals(a, next, true), next.as_f64() == n as f64);
            assert_eq!(table::set(&mut h, map, a, VAL_TRUE), STATUS_OK);
            assert!(table::find(map, b).is_some());
            assert_eq!(table::find(map, number).is_some(), exact);
            assert_eq!(table::delete(&mut h, map, number), exact);
        }
    }
}
