//! E32-1 static ABI probe on Cortex-M33. Checks generated Val32 codecs
//! against lith-abi using one reusable static box per integer width.
//! The local lithrt_gc_alloc stub never links lith-runtime. Val32 PASS
//! does not establish E32-2 support for 32-bit allocation or GC.
#![no_main]
#![no_std]
mod board;
use board::exit;
use core::arch::asm;
use lith_abi::*;

extern "C" {
    fn box_float(iso: *mut Isolate, x: f32) -> Value;
    fn unbox_float(iso: *mut Isolate, x: Value) -> f32;
    fn box_i32(iso: *mut Isolate, x: i32) -> Value;
    fn unbox_i32(iso: *mut Isolate, x: Value) -> i32;
    fn box_i64(iso: *mut Isolate, x: i64) -> Value;
    fn unbox_i64(iso: *mut Isolate, x: Value) -> i64;
    fn is_number(iso: *mut Isolate, x: Value) -> bool;
    fn is_heap(iso: *mut Isolate, x: Value) -> bool;
    fn is_nullish(iso: *mut Isolate, x: Value) -> bool;
}

#[export_name = "lithrt_gc_alloc"]
unsafe extern "C" fn alloc(_: *mut Isolate, id: TypeId, slots: u32, _: u32) -> *mut ObjectHeader {
    if id == TYPE_BOXED_I64 {
        static mut WIDE: [u32; 4] = [0; 4];
        assert!(slots == 2);
        WIDE = [1, id.0, 0, 0];
        return core::ptr::addr_of_mut!(WIDE).cast();
    }
    static mut BOX: [u32; 3] = [0; 3];
    if id != TYPE_BOXED_I32 || slots != 1 { exit(2); }
    BOX = [1, id.0, 0];
    core::ptr::addr_of_mut!(BOX).cast()
}

#[no_mangle]
extern "C" fn lithrt_trap(_: *const u8, _: bool) { exit(7) }

#[export_name = "lithrt_isolate_exception"]
extern "C" fn failed(_: *mut Isolate) -> Value { exit(3) }

#[no_mangle]
extern "C" fn lith_cg_raise(_: *mut Isolate, _: u32, _: *const u8) { exit(4) }

unsafe fn run() -> ! {
    let iso = core::ptr::null_mut();
    for bits in [0, 1, 0x80000000, 0x3f800001, 0x3f800003, 0x7fc00001, 0x7f800000, 0xff800000, 0x7f800001, 0xff800001] {
        let n = f32::from_bits(bits);
        let v = box_float(iso, n);
        assert!(v.0 == (if n.is_nan() { 0x7fc00000 } else { bits }) | 1);
        assert!(v == Value::number(n) && is_number(iso, v));
        assert!(unbox_float(iso, v).to_bits() == v.as_number().to_bits());
    }
    for n in [i32::MIN, -(1 << 29) - 1, -(1 << 29), -1, 0, 1, (1 << 29) - 1, 1 << 29, i32::MAX] {
        let v = box_i32(iso, n);
        assert!(v.is_heap_ref() == Value::smi(n).is_none());
        assert!(v.as_smi() == Value::smi(n).and_then(Value::as_smi));
        assert!(is_number(iso, v));
        assert!(unbox_i32(iso, v) == n);
        assert!(unbox_float(iso, v) == n as f32);
    }
    for n in [i64::MIN, -1, 0, 0x12345678_9abcdef0, i64::MAX] {
        let v = box_i64(iso, n);
        assert!(is_heap(iso, v) && !is_number(iso, v));
        assert!(unbox_i64(iso, v) == n);
        let words = v.0 as *const u32;
        assert!(*words.add(2) == n as u32 && *words.add(3) == (n >> 32) as u32);
    }
    for raw in 0..8193 {
        let v = Value(raw);
        if !v.is_heap_ref() { assert!(is_number(iso, v) == v.is_number()); }
        assert!(is_heap(iso, v) == v.is_heap_ref());
        assert!(is_nullish(iso, v) == (v == VAL_NULL || v == VAL_UNDEFINED));
    }
    assert!(VAL_EXCEPTION.0 == 16 && VAL_HOLE.0 == 20);
    asm!("bkpt 0xab", inout("r0") 4 => _, in("r1") b"Val32 PASS\n\0".as_ptr());
    exit(0)
}
