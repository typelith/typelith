use super::*;
use std::string::String;

fn s(b: &Big) -> String {
    String::from_utf8(b.to_string_radix(10)).unwrap()
}
fn p(t: &str) -> Big {
    Big::parse(t.encode_utf16()).unwrap().unwrap()
}
fn i(v: i128) -> Big {
    Big::from_i128(v)
}

#[test]
fn inline_range_and_canonical_form() {
    assert_eq!(i(0).inline(), Some(0));
    assert_eq!(p("18446744073709551615").inline(), Some(u64::MAX as i128));
    assert_eq!(p("18446744073709551616").inline(), None);
    assert_eq!(p("-18446744073709551616").inline(), Some(-(1i128 << 64)));
    assert_eq!(p("-18446744073709551617").inline(), None);
    assert!(!i(0).neg && i(0).mag.is_empty());
    assert_eq!(i(-0), Big::zero());
}

#[test]
fn small_arithmetic_matches_i128() {
    let vals: [i128; 14] = [0, 1, -1, 2, -2, 7, -7, 1 << 62, -(1 << 63), (1 << 63) - 1, u64::MAX as i128, -(u64::MAX as i128), 1 << 64, -(1 << 64)];
    for &a in &vals {
        for &b in &vals {
            assert_eq!(i(a).add(&i(b)).unwrap(), i(a + b), "{a} + {b}");
            assert_eq!(i(a).sub(&i(b)).unwrap(), i(a - b), "{a} - {b}");
            assert_eq!(i(a).cmp(&i(b)), a.cmp(&b));
            if a.unsigned_abs() < (1 << 63) && b.unsigned_abs() < (1 << 63) {
                assert_eq!(i(a).mul(&i(b)).unwrap(), i(a * b), "{a} * {b}");
            }
            if b != 0 {
                assert_eq!(i(a).div(&i(b)).unwrap(), i(a / b), "{a} / {b}");
                assert_eq!(i(a).rem(&i(b)).unwrap(), i(a % b), "{a} % {b}");
            } else {
                assert_eq!(i(a).div(&i(b)), Err(STATUS_INVALID_ARGUMENT));
            }
            assert_eq!(i(a).bitwise(&i(b), BIGINT_OP_AND).unwrap(), i(a & b));
            assert_eq!(i(a).bitwise(&i(b), BIGINT_OP_OR).unwrap(), i(a | b));
            assert_eq!(i(a).bitwise(&i(b), BIGINT_OP_XOR).unwrap(), i(a ^ b));
        }
        assert_eq!(i(a).not().unwrap(), i(!a));
        assert_eq!(i(a).neg(), i(-a));
        for sh in [0i128, 1, 3, 63, 64, 65, 100] {
            assert_eq!(i(a).sar(&i(sh)).unwrap(), i(if sh >= 127 { a >> 126 >> 1 } else { a >> sh }), "{a} >> {sh}");
            if sh < 60 && a.unsigned_abs() < (1 << 64) {
                assert_eq!(i(a).shl(&i(sh)).unwrap(), i(a << sh), "{a} << {sh}");
                assert_eq!(i(a).shl(&i(-sh)).unwrap(), i(a >> sh), "{a} << -{sh}");
            }
        }
        assert_eq!(s(&i(a)), std::format!("{a}"));
        assert_eq!(p(&std::format!("{a}")), i(a));
    }
}

#[test]
fn big_values() {
    let two64 = p("18446744073709551616");
    let two128 = two64.mul(&two64).unwrap();
    assert_eq!(s(&two128), "340282366920938463463374607431768211456");
    let mut f = i(1);
    for k in 1..=30 {
        f = f.mul(&i(k)).unwrap();
    }
    assert_eq!(s(&f), "265252859812191058636308480000000");
    assert_eq!(s(&i(2).pow(&i(200)).unwrap()), "1606938044258990275541962092341162602522202993782792835301376");
    assert_eq!(s(&i(-3).pow(&i(41)).unwrap()), "-36472996377170786403");
    assert_eq!(i(5).pow(&i(-1)), Err(STATUS_INVALID_ARGUMENT));
    assert_eq!(i(2).pow(&i(1 << 31)), Err(STATUS_OVERFLOW));
    assert_eq!(i(-1).pow(&i(1 << 40)).unwrap(), i(1));
    // Division identities on multi-limb operands (Knuth D; the add-back step is covered by knuth_division_with_special_limbs_hits_add_back).
    let a = p("123456789012345678901234567890123456789012345678901234567890");
    for d in ["98765432109876543210987654321", "18446744073709551617", "340282366920938463463374607431768211455", "-7", "3"] {
        let d = p(d);
        let q = a.div(&d).unwrap();
        let r = a.rem(&d).unwrap();
        assert_eq!(q.mul(&d).unwrap().add(&r).unwrap(), a);
        assert_eq!(cmp_mag(&r.mag, &d.mag), Ordering::Less);
        let na = a.neg();
        assert_eq!(na.rem(&d).unwrap(), r.neg(), "remainder takes the dividend's sign");
        assert_eq!(na.div(&d).unwrap(), q.neg(), "quotient truncates toward zero");
    }
    let x = p("0xffffffffffffffffffffffffffffffff");
    let y = p("0x100000000000000000000000000000001");
    assert_eq!(x.mul(&y).unwrap().div(&y).unwrap(), x);
}

#[test]
fn radix_and_parse() {
    let v = p("-1234567890123456789012345678901234567890");
    for r in 2..=36 {
        let text = String::from_utf8(v.to_string_radix(r)).unwrap();
        let back = if r == 10 { p(&text) } else {
            let digits = text.trim_start_matches('-');
            let mut acc = Big::zero();
            for c in digits.chars() {
                acc = acc.mul(&i(r as i128)).unwrap().add(&i(c.to_digit(36).unwrap() as i128)).unwrap();
            }
            acc.neg()
        };
        assert_eq!(back, v, "radix {r}");
    }
    assert_eq!(s(&p("  0x1F\n")), "31");
    assert_eq!(s(&p("0o777")), "511");
    assert_eq!(s(&p("0B101")), "5");
    assert_eq!(s(&p("")), "0");
    assert_eq!(s(&p("  -42 ")), "-42");
    assert_eq!(s(&p("+42")), "42");
    for bad in ["1n", "1.5", "0x", "-0x1", "1e3", "abc", "--1", "1_000", "+", " - 1"] {
        assert!(Big::parse(bad.encode_utf16()).is_none(), "{bad}");
    }
}

#[test]
fn numbers() {
    for x in [0.0, -0.0, 1.0, -1.0, 9007199254740993.0, 1e20, -1e20, 1.7e308, 2f64.powi(64), 2f64.powi(63)] {
        let b = Big::from_f64(x).unwrap();
        assert_eq!(b.to_f64(), x);
    }
    assert_eq!(Big::from_f64(1.5), Err(STATUS_INVALID_ARGUMENT));
    assert_eq!(Big::from_f64(f64::NAN), Err(STATUS_INVALID_ARGUMENT));
    assert_eq!(Big::from_f64(f64::INFINITY), Err(STATUS_INVALID_ARGUMENT));
    assert_eq!(s(&Big::from_f64(1e20).unwrap()), "100000000000000000000");
    // Round to nearest even: 2^53 + 1 -> 2^53, 2^53 + 3 -> 2^53 + 4.
    assert_eq!(p("9007199254740993").to_f64(), 9007199254740992.0);
    assert_eq!(p("9007199254740995").to_f64(), 9007199254740996.0);
    // Multi-limb with sticky bits: 2^100 + 2^47 + 1 rounds up.
    let v = i(1).shl(&i(100)).unwrap().add(&i(1 << 47)).unwrap().add(&i(1)).unwrap();
    assert_eq!(v.to_f64(), 2f64.powi(100) + 2f64.powi(48));
    assert_eq!(i(1).shl(&i(1100)).unwrap().to_f64(), f64::INFINITY);
    assert_eq!(i(5).cmp_f64(5.5), -1);
    assert_eq!(i(-5).cmp_f64(-5.5), 1);
    assert_eq!(i(5).cmp_f64(5.0), 0);
    assert_eq!(i(-6).cmp_f64(-5.5), -1);
    assert_eq!(i(0).cmp_f64(-0.0), 0);
    assert_eq!(i(0).cmp_f64(f64::NAN), 2);
    assert_eq!(p("1e400".replace("1e400", &"9".repeat(400)).as_str()).cmp_f64(f64::INFINITY), -1);
}

#[test]
fn as_n() {
    for &a in &[0i128, 1, -1, 255, 256, -129, (1 << 63) + 5, -(1 << 63) - 5, u64::MAX as i128 + 7] {
        for bits in [1u64, 7, 8, 63, 64, 65, 100] {
            let m = if bits >= 127 { a } else { a.rem_euclid(1i128 << bits) };
            assert_eq!(i(a).as_uint_n(bits).unwrap(), i(m), "asUintN({bits}, {a})");
            let sgn = if bits < 127 && m >= (1i128 << (bits - 1)) { m - (1i128 << bits) } else { m };
            assert_eq!(i(a).as_int_n(bits).unwrap(), i(sgn), "asIntN({bits}, {a})");
        }
        assert_eq!(i(a).as_uint_n(0).unwrap(), Big::zero());
        assert_eq!(i(a).as_int_n(0).unwrap(), Big::zero());
    }
    assert_eq!(i(-1).as_uint_n(1 << 40), Err(STATUS_OVERFLOW));
    assert_eq!(i(-1).as_int_n(1 << 40).unwrap(), i(-1));
}

#[test]
fn knuth_division_with_special_limbs_hits_add_back() {
    // Limbs near 0, 2^63 and 2^64 make the trial quotient one too large often enough that the add-back step runs.
    let before = ADD_BACK.load(core::sync::atomic::Ordering::Relaxed);
    let special = [0u64, 1, 2, 1 << 63, (1 << 63) - 1, (1 << 63) + 1, u64::MAX, u64::MAX - 1];
    let mut seed = 0x9e3779b97f4a7c15u64;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let limb = |next: &mut dyn FnMut() -> u64| {
        let r = next();
        if r.is_multiple_of(4) { r } else { special[(r >> 8) as usize % special.len()] }
    };
    for _ in 0..200_000 {
        let la = 2 + (next() % 5) as usize;
        let lb = 2 + (next() % la.min(4) as u64) as usize;
        let mut a: std::vec::Vec<u64> = (0..la).map(|_| limb(&mut next)).collect();
        let mut b: std::vec::Vec<u64> = (0..lb).map(|_| limb(&mut next)).collect();
        *a.last_mut().unwrap() |= 1;
        *b.last_mut().unwrap() |= 1;
        let (a, b) = (Big::make(false, a), Big::make(next() & 1 == 1, b));
        let q = a.div(&b).unwrap();
        let r = a.rem(&b).unwrap();
        assert_eq!(q.mul(&b).unwrap().add(&r).unwrap(), a);
        assert_eq!(cmp_mag(&r.mag, &b.mag), Ordering::Less);
    }
    // A known add-back case: a = [0, 2^64-2, 2^63], b = [2^64-1, 2^63].
    let a = Big::make(false, std::vec![0, u64::MAX - 1, 1 << 63]);
    let b = Big::make(false, std::vec![u64::MAX, 1 << 63]);
    let (q, r) = (a.div(&b).unwrap(), a.rem(&b).unwrap());
    assert_eq!(q.mul(&b).unwrap().add(&r).unwrap(), a);
    assert!(ADD_BACK.load(core::sync::atomic::Ordering::Relaxed) > before, "the add-back branch was not exercised");
}

#[test]
fn huge_shift_counts_overflow_instead_of_wrapping() {
    let max = Big::from_u64(u64::MAX);
    assert_eq!(i(1).shl(&max), Err(STATUS_OVERFLOW));
    assert_eq!(i(1).sar(&max.neg()), Err(STATUS_OVERFLOW));
    assert_eq!(i(-1).shl(&max), Err(STATUS_OVERFLOW));
    assert_eq!(i(0).shl(&max).unwrap(), Big::zero());
    assert_eq!(i(5).sar(&max).unwrap(), Big::zero());
    assert_eq!(i(-5).sar(&max).unwrap(), i(-1));
    assert_eq!(i(1).shl(&i(1 << 30)), Err(STATUS_OVERFLOW));
    assert_eq!(i(3).pow(&Big::from_u64(1 << 30)), Err(STATUS_OVERFLOW));
}

#[test]
fn borrowed_registers_and_boxed_keys() {
    use super::entries as rt;
    let program = crate::test_support::Program::new();
    let limit = 1i128 << 64;
    let values = [-limit, -limit + 1, -1, 0, 1, limit - 1];
    unsafe {
        let mut iso = crate::isolate::Isolate::new(&*program.info, 0).unwrap();
        let raw = (&raw mut *iso).cast();
        for x in values {
            let (lo, hi) = (x as u64, (x >> 64) as u64);
            let a = rt::lithrt_bigint_box(raw, lo, hi);
            let b = rt::lithrt_bigint_box(raw, lo, hi);
            assert_ne!(a, b);
            assert!(rt::equals(a, b));
            assert_eq!(rt::hash(a), rt::hash(b));
            let mut reg = [0; 2];
            assert_eq!(rt::lithrt_bigint_reg(a, reg.as_mut_ptr()), STATUS_OK);
            assert_eq!(reg, [lo, hi]);
            for y in values {
                let (yl, yh) = (y as u64, (y >> 64) as u64);
                assert_eq!(rt::lithrt_bigint_compare(a.0, BIGINT_HEAP_TAG, yl, yh), x.cmp(&y) as i32);
                assert_eq!(rt::lithrt_bigint_compare(lo, hi, yl, yh), x.cmp(&y) as i32);
                assert_eq!(rt::equals(a, rt::lithrt_bigint_box(raw, yl, yh)), x == y);
            }
        }
    }
}

#[test]
fn compare_exact_binary64_limbs() {
    for x in [f64::MAX, -f64::MAX, 2f64.powi(64), -2f64.powi(127), 2f64.powi(960)] {
        let n = Big::from_f64(x).unwrap();
        assert_eq!(n.to_f64(), x);
        assert_eq!(n.cmp_f64(x), 0);
        assert_eq!(n.sub(&i(1)).unwrap().cmp_f64(x), -1);
        assert_eq!(n.add(&i(1)).unwrap().cmp_f64(x), 1);
    }
    assert_eq!(i(0).cmp_f64(-f64::from_bits(1)), 1);
    assert_eq!(i(0).cmp_f64(0.5), -1);
}

#[test]
fn failed_box_leaves_one_pending_exception() {
    unsafe {
        let program = crate::test_support::Program::new();
        let mut iso = crate::isolate::Isolate::new(&*program.info, 0).unwrap();
        let raw = (&raw mut *iso).cast();
        assert_eq!(entries::finish_box(raw, core::ptr::null_mut()), VAL_EXCEPTION);
        let pending = iso.exception();
        assert!(pending.is_heap_ref());
        let object = pending.as_ptr::<ObjectHeader>();
        assert_eq!((*object).ref_count, 1);
        iso.set_exception(VAL_HOLE);
        assert_eq!((*object).ref_count, 0);
    }
}

/// 2^BITS - 1 is the longest value there is; its complement -2^BITS is one bit too long, however it is written.
#[test]
fn a_bitwise_result_over_the_limit_overflows() {
    let longest = Big::make(false, std::vec![u64::MAX; MAX_LIMBS]);
    assert_eq!(longest.bitwise(&i(-1), BIGINT_OP_XOR).err(), Some(STATUS_OVERFLOW));
    assert_eq!(longest.not().err(), Some(STATUS_OVERFLOW));
    assert!(longest.bitwise(&i(1), BIGINT_OP_XOR).is_ok());
}
