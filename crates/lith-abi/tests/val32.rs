use lith_abi::{ARM32_LAYOUTS, Val32};

#[test]
fn arm32_prefixes_and_fixed_width_fields() {
    let shape = |name| {
        let row = ARM32_LAYOUTS.iter().find(|r| r.0 == name).unwrap();
        (row.1, row.2, row.3.iter().map(|f| f.1).collect::<Vec<_>>())
    };
    assert_eq!(shape("Value"), (4, 4, vec![0]));
    assert_eq!(shape("Slot"), (4, 4, vec![0; 5]));
    assert_eq!(shape("TableEntry"), (8, 4, vec![0, 4]));
    assert_eq!(shape("CapturedScalarObject"), (12, 4, vec![0, 8]));
    assert_eq!(shape("ClosureObject"), (16, 4, vec![0, 8, 12, 16]));
    assert_eq!(shape("Message"), (32, 8, vec![0, 8, 12]));
    assert_eq!(shape("PortId"), (8, 8, vec![0]));
}

#[test]
fn aligned_pointer_and_immediate_partitions() {
    for bits in (0..=8192).chain(0xffff_fff0..=u32::MAX) {
        let v = Val32(bits);
        assert_eq!(v.is_heap_ref(), bits >= 4096 && bits % 4 == 0);
        assert_eq!(v.is_number(), bits % 4 != 0);
        assert_eq!(v.as_smi().is_some(), bits % 4 == 2);
    }
    for n in [-(1 << 29), -1, 0, 1, (1 << 29) - 1] {
        let v = Val32::smi(n).unwrap();
        assert_eq!(v.as_smi(), Some(n));
        assert_eq!(v.as_number(), n as f32);
        assert!(!v.is_heap_ref());
    }
    for n in [i32::MIN, -(1 << 29) - 1, 1 << 29, i32::MAX] {
        assert_eq!(Val32::smi(n), None);
    }
}

#[test]
fn low_payload_nan_is_never_an_infinity() {
    for sign in [0, 1 << 31] {
        for exp in 0..=255 {
            for mantissa in [0, 1, 2, 3, 0x3fffff, 0x400000, 0x7fffff] {
                let bits = sign | (exp << 23) | mantissa;
                let f = f32::from_bits(bits);
                let boxed = Val32::number(f);
                assert_eq!(boxed.0 & 1, 1);
                assert!(!boxed.is_heap_ref());
                if f.is_nan() {
                    assert_eq!(boxed.as_number().to_bits(), f32::NAN.to_bits());
                } else {
                    assert_eq!(boxed.as_number().to_bits(), bits & !1);
                }
            }
        }
    }
}

#[test]
fn shared_value_conversions() {
    use lith_abi::{JsFloat, Val32, Value};
    let mut x = 42;
    let p = &mut x as *mut i32;
    assert_eq!(Value::from_ptr(p).as_ptr::<i32>(), p);
    assert_eq!(Value::from_addr(p as usize).addr(), p as usize);
    assert_eq!(Val32::from_addr(0x1000).addr(), 0x1000);
    assert_eq!(Val32::from_f64(-1.25).as_f64(), -1.25);
    assert_eq!(Value::from_f64(-1.25).as_f64(), -1.25);
    assert_eq!(core::mem::size_of::<JsFloat>(), core::mem::size_of::<Value>());
}
