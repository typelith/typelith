//! C ABI of the BigInt slow path (lith-abi entries.rs).
use super::{Big, BigRef, Res};
use crate::{
    gc::count::Birth,
    heap::Heap,
    object::{string, value::type_of},
};
use core::{
    mem,
    sync::atomic::{AtomicU64, Ordering},
};
use lith_abi::*;

use crate::object::entry;

/// Boxed BigInt allocations, for the fast-path evidence (`LITH_GC=stats` and tests).
static ALLOCATIONS: AtomicU64 = AtomicU64::new(0);

#[inline]
unsafe fn heap<'a>(p: *mut lith_abi::Heap) -> &'a mut Heap {
    &mut *p.cast()
}

pub fn allocations() -> u64 {
    ALLOCATIONS.load(Ordering::Relaxed)
}

struct InlineScratch([u64; 1]);

/// The caller must keep the boxed object alive and immutable throughout f.
/// The callback cannot return a borrow of the limbs or the inline scratch.
unsafe fn with_big_ref<R>((lo, hi): (u64, u64), f: impl FnOnce(BigRef<'_>) -> R) -> R {
    if hi == BIGINT_HEAP_TAG {
        let o = lo as *const BigIntObject<[u64; 0]>;
        let mag = core::slice::from_raw_parts(core::ptr::addr_of!((*o).limbs).cast::<u64>(), (*o).length as usize);
        return f(BigRef { neg: (*o).sign != 0, mag });
    }
    let neg = hi != 0;
    let scratch = InlineScratch([if neg { lo.wrapping_neg() } else { lo }]);
    let mag: &[u64] = match (neg, lo) {
        (false, 0) => &[],
        (true, 0) => &[0, 1], // -2^64 is the only two-limb inline value.
        _ => &scratch.0,
    };
    f(BigRef { neg, mag })
}

unsafe fn with_boxed<R>(value: Value, f: impl FnOnce(BigRef<'_>) -> R) -> R {
    with_big_ref((value.addr() as u64, BIGINT_HEAP_TAG), f)
}

pub unsafe fn is_bigint(v: Value) -> bool {
    type_of(v) == TYPE_BIGINT
}

/// Decodes a BigReg (lo, hi).
unsafe fn decode(lo: u64, hi: u64) -> Big {
    with_big_ref((lo, hi), |b| b.into_owned())
}

unsafe fn allocate(h: &mut Heap, b: BigRef<'_>) -> *mut ObjectHeader {
    let prefix = mem::size_of::<BigIntObject<[u64; 0]>>();
    let size = (prefix + 8 * b.mag.len()).next_multiple_of(8).max(prefix + 8);
    let p = h.allocate(TYPE_BIGINT, size, Birth::Normal);
    if p.is_null() {
        return p;
    }
    let o = p.cast::<BigIntObject<[u64; 0]>>();
    (*o).sign = b.neg as u32;
    (*o).length = b.mag.len() as u32;
    let limbs = p.cast::<u8>().add(prefix).cast::<u64>();
    core::ptr::copy_nonoverlapping(b.mag.as_ptr(), limbs, b.mag.len());
    ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
    p
}

/// Writes the canonical BigReg of b: inline when it fits, else a new object.
unsafe fn encode(h: *mut lith_abi::Heap, b: &Big, out: *mut u64) -> Status {
    if let Some(v) = b.inline() {
        *out = v as u64;
        *out.add(1) = (v >> 64) as u64;
        return STATUS_OK;
    }
    let p = allocate(heap(h), b.view());
    if p.is_null() {
        return STATUS_OUT_OF_MEMORY;
    }
    *out = p as usize as u64;
    *out.add(1) = BIGINT_HEAP_TAG;
    STATUS_OK
}

unsafe fn finish(h: *mut lith_abi::Heap, r: Res, out: *mut u64) -> Status {
    match r {
        Ok(b) => encode(h, &b, out),
        Err(s) => s,
    }
}

entry!(
    inline LithrtValueIsBigintFn,
    fn lithrt_value_is_bigint(value: Value) -> bool {
        is_bigint(value)
    }
);
entry!(
    LithrtBigintBoxFn,
    fn lithrt_bigint_box(iso: *mut Isolate, lo: u64, hi: u64) -> Value {
        if hi == BIGINT_HEAP_TAG {
            return Value::from_addr(lo as usize);
        }
        let p = with_big_ref((lo, hi), |b| allocate(&mut (*iso.cast::<crate::isolate::Isolate>()).heap, b));
        finish_box(iso, p)
    }
);

#[inline]
pub(super) unsafe fn finish_box(iso: *mut Isolate, p: *mut ObjectHeader) -> Value {
    if !p.is_null() {
        return Value::from_ptr(p);
    }
    raise_box_oom(iso);
    VAL_EXCEPTION
}

// Use the same reflected Error.fromNative factory as the native boundary. The
// names are static so looking up the factory needs no further allocations.
#[cold]
unsafe fn raise_box_oom(iso: *mut Isolate) {
    use crate::isolate::reflection::{lithrt_reflect_call, lithrt_reflect_global};
    macro_rules! literal {
        ($bytes:literal) => {{
            static TEXT: AsciiString<[u8; $bytes.len()]> = AsciiString {
                prefix: StringHeader {
                    header: ObjectHeader {
                        ref_count: IMMORTAL_COUNT,
                        type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC | HF_READ_ONLY,
                    },
                    length: $bytes.len() as u32,
                    hash: 0,
                },
                bytes: *$bytes,
            };
            ObjectPtr::<StringHeader>::from_header(core::ptr::addr_of!(TEXT.prefix.header).cast_mut())
        }};
    }
    let state = iso.cast::<crate::isolate::Isolate>();
    let message = literal!(b"BigInt allocation failed");
    let factory = lithrt_reflect_global(iso, literal!(b"Error"));
    let args = [message.value(), literal!(b"RangeError").value(), VAL_UNDEFINED];
    let mut error = VAL_HOLE;
    if factory.is_heap_ref() && lithrt_reflect_call(
        iso, factory, literal!(b"@\x02fromNative"), args.as_ptr(), 3, &mut error,
    ) == STATUS_OK && error.is_heap_ref() {
        (*state).set_exception(error);
        return;
    }
    // Minimal embeddings have no std. Even if allocation fails again, an
    // immortal message remains available and the pending slot is never empty.
    let text = string::from_ascii(&mut (*state).heap, b"RangeError: BigInt allocation failed", Birth::Normal);
    (*state).set_exception(if text.is_null() { message.value() } else { Value::from_ptr(text) });
}

entry!(
    LithrtBigintRegFn,
    fn lithrt_bigint_reg(value: Value, out: *mut u64) -> Status {
        if !is_bigint(value) {
            return STATUS_INVALID_ARGUMENT;
        }
        if let Some(v) = with_boxed(value, |b| b.can_inline()) {
            *out = v as u64;
            *out.add(1) = (v >> 64) as u64;
        } else {
            *out = value.addr() as u64;
            *out.add(1) = BIGINT_HEAP_TAG;
        }
        STATUS_OK
    }
);
entry!(
    LithrtBigintParseFn,
    fn lithrt_bigint_parse(h: *mut lith_abi::Heap, s: ObjectPtr<StringHeader>, out: *mut u64) -> Status {
        match Big::parse(string::units(s.0.cast())) {
            None => STATUS_INVALID_ARGUMENT,
            Some(r) => finish(h, r, out),
        }
    }
);
entry!(
    LithrtBigintFromNumberFn,
    fn lithrt_bigint_from_number(h: *mut lith_abi::Heap, value: f64, out: *mut u64) -> Status {
        finish(h, Big::from_f64(value), out)
    }
);
entry!(
    LithrtBigintToNumberFn,
    fn lithrt_bigint_to_number(lo: u64, hi: u64) -> f64 {
        with_big_ref((lo, hi), |b| b.to_f64())
    }
);
entry!(
    LithrtBigintToStringFn,
    fn lithrt_bigint_to_string(h: *mut lith_abi::Heap, lo: u64, hi: u64, radix: u32, birth: u32) -> ObjectPtr<StringHeader> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        if !(2..=36).contains(&radix) {
            return ObjectPtr::null();
        }
        let text = decode(lo, hi).to_string_radix(radix);
        ObjectPtr::from_header(string::from_ascii(heap(h), &text, b).cast())
    }
);
entry!(
    LithrtBigintBinaryFn,
    fn lithrt_bigint_binary(h: *mut lith_abi::Heap, op: u32, alo: u64, ahi: u64, blo: u64, bhi: u64, out: *mut u64) -> Status {
        let (a, b) = (decode(alo, ahi), decode(blo, bhi));
        let r = match op {
            BIGINT_OP_ADD => a.add(&b),
            BIGINT_OP_SUB => a.sub(&b),
            BIGINT_OP_MUL => a.mul(&b),
            BIGINT_OP_DIV => a.div(&b),
            BIGINT_OP_REM => a.rem(&b),
            BIGINT_OP_POW => a.pow(&b),
            BIGINT_OP_AND | BIGINT_OP_OR | BIGINT_OP_XOR => a.bitwise(&b, op),
            BIGINT_OP_SHL => a.shl(&b),
            BIGINT_OP_SAR => a.sar(&b),
            _ => Err(STATUS_INVALID_ARGUMENT),
        };
        finish(h, r, out)
    }
);
entry!(
    LithrtBigintUnaryFn,
    fn lithrt_bigint_unary(h: *mut lith_abi::Heap, op: u32, lo: u64, hi: u64, out: *mut u64) -> Status {
        let a = decode(lo, hi);
        let r = match op {
            BIGINT_OP_NEG => Ok(a.neg()),
            BIGINT_OP_NOT => a.not(),
            _ => Err(STATUS_INVALID_ARGUMENT),
        };
        finish(h, r, out)
    }
);
entry!(
    LithrtBigintCompareFn,
    fn lithrt_bigint_compare(alo: u64, ahi: u64, blo: u64, bhi: u64) -> i32 {
        with_big_ref((alo, ahi), |a| with_big_ref((blo, bhi), |b| a.cmp(&b) as i32))
    }
);
entry!(
    LithrtBigintCompareNumberFn,
    fn lithrt_bigint_compare_number(lo: u64, hi: u64, value: f64) -> i32 {
        with_big_ref((lo, hi), |b| b.cmp_f64(value))
    }
);
entry!(
    LithrtBigintAsNFn,
    fn lithrt_bigint_as_n(h: *mut lith_abi::Heap, bits: u64, signed: bool, lo: u64, hi: u64, out: *mut u64) -> Status {
        let a = decode(lo, hi);
        finish(h, if signed { a.as_int_n(bits) } else { a.as_uint_n(bits) }, out)
    }
);

/// Value equality of two boxed BigInts (strict equality and SameValueZero).
pub unsafe fn equals(a: Value, b: Value) -> bool {
    with_boxed(a, |x| with_boxed(b, |y| x == y))
}
pub unsafe fn hash(v: Value) -> u64 {
    with_boxed(v, |b| b.hash())
}
pub unsafe fn truthy(v: Value) -> bool {
    (*v.as_ptr::<BigIntObject<[u64; 0]>>()).length != 0
}
