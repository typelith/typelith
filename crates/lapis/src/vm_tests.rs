//! Unit tests of vm.rs: JS edge cases of every opcode, rejection of malformed programs by the validator, no panic on random bytes, determinism of libm.
use super::*;
use crate::wire::VmOp as O;

fn run1(op: u32, args: &[f64]) -> f64 {
    let mut b = Builder::new(args.len() as u32);
    let ops: Vec<u8> = (0..args.len() as u8).collect();
    let r = b.op(op, ops[0], *ops.get(1).unwrap_or(&0), *ops.get(2).unwrap_or(&0));
    b.out(0, r);
    let p = b.build().expect("valid");
    let mut out = [0.0; 8];
    p.run(args, &mut out);
    out[0]
}

fn bits(a: f64, b: f64) -> bool {
    a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan())
}

#[test]
fn arithmetic_and_compare_follow_js() {
    assert_eq!(run1(O::Add, &[0.1, 0.2]), 0.1 + 0.2);
    assert!(bits(run1(O::Div, &[1.0, -0.0]), f64::NEG_INFINITY));
    assert!(run1(O::Div, &[0.0, 0.0]).is_nan());
    assert!(bits(run1(O::Neg, &[0.0]), -0.0));
    // %: sign of the dividend, x % 0 = NaN, x % ±∞ = x, −0 kept
    assert_eq!(run1(O::Mod, &[-7.0, 3.0]), -1.0);
    assert!(run1(O::Mod, &[1.0, 0.0]).is_nan());
    assert_eq!(run1(O::Mod, &[5.5, f64::INFINITY]), 5.5);
    assert!(bits(run1(O::Mod, &[-0.0, 1.0]), -0.0));
    // **: NaN exponent → NaN (even with base 1), (±1) ** ±∞ = NaN, x ** 0 = 1
    assert!(run1(O::Pow, &[1.0, f64::NAN]).is_nan());
    assert!(run1(O::Pow, &[-1.0, f64::INFINITY]).is_nan());
    assert_eq!(run1(O::Pow, &[f64::NAN, 0.0]), 1.0);
    assert_eq!(run1(O::Pow, &[2.0, 10.0]), 1024.0);
    // Comparisons: with NaN only != is true
    for op in [O::Lt, O::Le, O::Gt, O::Ge, O::Eq] {
        assert_eq!(run1(op, &[f64::NAN, 1.0]), 0.0);
    }
    assert_eq!(run1(O::Ne, &[f64::NAN, f64::NAN]), 1.0);
    assert_eq!(run1(O::Eq, &[0.0, -0.0]), 1.0);
}

#[test]
fn logic_returns_operands_like_js() {
    // Truthiness: 0, −0, NaN are false
    assert_eq!(run1(O::Not, &[-0.0]), 1.0);
    assert_eq!(run1(O::Not, &[f64::NAN]), 1.0);
    assert_eq!(run1(O::Not, &[2.0]), 0.0);
    assert_eq!(run1(O::And, &[2.0, 3.0]), 3.0);
    assert!(bits(run1(O::And, &[-0.0, 3.0]), -0.0));
    assert_eq!(run1(O::Or, &[2.0, 3.0]), 2.0);
    assert_eq!(run1(O::Or, &[f64::NAN, 3.0]), 3.0);
    assert_eq!(run1(O::Select, &[1.0, 10.0, 20.0]), 10.0);
    assert_eq!(run1(O::Select, &[f64::NAN, 10.0, 20.0]), 20.0);
}

#[test]
fn math_edges() {
    // Math.round: .5 toward +∞, −0.5 → −0, large numbers unchanged
    assert_eq!(run1(O::Round, &[2.5]), 3.0);
    assert_eq!(run1(O::Round, &[-2.5]), -2.0);
    assert!(bits(run1(O::Round, &[-0.5]), -0.0));
    assert!(bits(run1(O::Round, &[-0.2]), -0.0));
    assert_eq!(run1(O::Round, &[0.49999999999999994]), 0.0);
    assert_eq!(run1(O::Round, &[4503599627370497.0]), 4503599627370497.0);
    assert!(bits(run1(O::Floor, &[-0.0]), -0.0));
    assert!(bits(run1(O::Sign, &[-0.0]), -0.0));
    assert!(run1(O::Sign, &[f64::NAN]).is_nan());
    assert_eq!(run1(O::Fround, &[5.05]), 5.05f32 as f64);
    // min / max: NaN if either is NaN, −0 < +0
    assert!(run1(O::Min, &[f64::NAN, 1.0]).is_nan());
    assert!(bits(run1(O::Min, &[0.0, -0.0]), -0.0));
    assert!(bits(run1(O::Max, &[-0.0, 0.0]), 0.0));
    assert_eq!(run1(O::Hypot, &[f64::INFINITY, f64::NAN]), f64::INFINITY);
    assert_eq!(run1(O::Hypot, &[3.0, 4.0]), 5.0);
    assert!(bits(run1(O::Sin, &[-0.0]), -0.0));
    assert_eq!(run1(O::Clamp, &[5.0, 0.0, 1.0]), 1.0);
    assert!(run1(O::Clamp, &[f64::NAN, 0.0, 1.0]).is_nan());
    assert_eq!(run1(O::Mix, &[10.0, 20.0, 0.25]), 12.5);
}

#[test]
fn bitwise_wraps_like_toint32() {
    assert_eq!(run1(O::Bor, &[4294967297.0, 0.0]), 1.0);
    assert_eq!(run1(O::Bor, &[2147483648.0, 0.0]), -2147483648.0);
    assert_eq!(run1(O::Band, &[f64::NAN, -1.0]), 0.0);
    assert_eq!(run1(O::Bnot, &[0.0]), -1.0);
    assert_eq!(run1(O::Shl, &[1.0, 33.0]), 2.0);
    assert_eq!(run1(O::Shr, &[-8.0, 1.0]), -4.0);
    assert_eq!(run1(O::Ushr, &[-1.0, 0.0]), 4294967295.0);
    assert_eq!(run1(O::Clz32, &[1.0]), 31.0);
    assert_eq!(run1(O::Clz32, &[-1.0]), 0.0);
    assert_eq!(run1(O::Imul, &[2147483647.0, 2.0]), -2.0);
    assert_eq!(run1(O::Bxor, &[-1.5, 1.0]), -2.0);
}

/// Transcendental functions go through libm (the same implementation as lithrt's Math.*): bit-equal to libm and to a constant table (cross-platform determinism)
#[test]
fn transcendental_ops_are_libm_bit_exact() {
    let xs = [0.5, 1.0, 2.0, 0.1, 123.456, -3.75, 1e-300, 7.0e10];
    let cases: [(u32, fn(f64) -> f64); 21] = [
        (O::Exp, libm::exp), (O::Expm1, libm::expm1), (O::Log, libm::log), (O::Log1p, libm::log1p), (O::Log2, libm::log2),
        (O::Log10, libm::log10), (O::Sin, libm::sin), (O::Cos, libm::cos), (O::Tan, libm::tan), (O::Asin, libm::asin),
        (O::Acos, libm::acos), (O::Atan, libm::atan), (O::Sinh, libm::sinh), (O::Cosh, libm::cosh), (O::Tanh, libm::tanh),
        (O::Asinh, libm::asinh), (O::Acosh, libm::acosh), (O::Atanh, libm::atanh), (O::Cbrt, libm::cbrt), (O::Sqrt, libm::sqrt),
        (O::Abs, libm::fabs),
    ];
    for (op, f) in cases {
        for x in xs {
            assert!(bits(run1(op, &[x]), f(x)), "op {op} x {x}");
        }
    }
    // Pin the bits of a few results: musl's libm is bit-identical on macOS and Linux (changing the implementation shows here)
    assert_eq!(run1(O::Sin, &[1.0]).to_bits(), 0x3feaed548f090cee);
    assert_eq!(run1(O::Exp, &[1.0]).to_bits(), 0x4005bf0a8b14576a); // musl's exp(1) is 1 ulp above the correctly rounded e: this pins libm's result
    assert_eq!(run1(O::Log, &[10.0]).to_bits(), 0x40026bb1bbb55516);
    assert_eq!(run1(O::Atan2, &[1.0, 2.0]).to_bits(), libm::atan2(1.0, 2.0).to_bits());
    assert_eq!(run1(O::Pow, &[1.1, 2.5]).to_bits(), libm::pow(1.1, 2.5).to_bits());
}

#[test]
fn interp_and_mix_color() {
    let mut b = Builder::new(1);
    let t = b.table(&[0.0, 100.0, 200.0], &[1.0, 0.5, 0.0], 3);
    let r = b.op(O::Interp, 0, t, 0);
    b.out(0, r);
    let p = b.build().unwrap();
    let at = |x: f64| {
        let mut o = [0.0; 8];
        p.run(&[x], &mut o);
        o[0]
    };
    assert_eq!(at(-10.0), 1.0);
    assert_eq!(at(50.0), 0.75);
    assert_eq!(at(150.0), 0.25);
    assert_eq!(at(300.0), 0.0);
    assert!(at(f64::NAN).is_nan());
    // Not clamped: extrapolate from the end segments
    let mut b = Builder::new(1);
    let t = b.table(&[0.0, 10.0], &[0.0, 1.0], 0);
    let r = b.op(O::Interp, 0, t, 0);
    b.out(0, r);
    let p = b.build().unwrap();
    let mut o = [0.0; 8];
    p.run(&[20.0], &mut o);
    assert_eq!(o[0], 2.0);
    // MixColor is bit-identical to color::mix
    let mut b = Builder::new(1);
    let (red, blue) = (b.k(0xff0000ffu32 as f64), b.k(0x0000ffffu32 as f64));
    let r = b.op(O::MixColor, red, blue, 0);
    b.out(0, r);
    let p = b.build().unwrap();
    for t in [0.0, 0.3, 0.5, 1.0] {
        let mut o = [0.0; 8];
        p.run(&[t], &mut o);
        assert_eq!(o[0] as u32, crate::color::mix(0xff0000ff, 0x0000ffff, t));
    }
}

#[test]
fn faults_report_the_instruction() {
    let mut b = Builder::new(1);
    let z = b.k(0.0);
    let r = b.op(O::Div, z, z, 0);
    b.out(0, 0);
    b.out(1, r);
    let p = b.build().unwrap();
    let mut o = [0.0; 8];
    assert_eq!(p.run(&[1.0], &mut o), Some(2));
    assert_eq!(p.run(&[1.0], &mut o).map(|_| o[0]), Some(1.0));
}

fn load(n_in: u32, n_out: u32, n_regs: u32, consts: &[f64], code: &[u64]) -> Result<Program, LoadError> {
    let mut d: Vec<u64> = consts.iter().map(|c| c.to_bits()).collect();
    d.extend_from_slice(code);
    Program::load(n_in, n_out, n_regs, consts.len() as u32, code.len() as u32, fnv64(&d), &d)
}

fn ins(op: u32, dst: u8, a: u8, b: u8, c: u8) -> u64 {
    Inst { op: op as u8, dst, a, b, c }.encode()
}

/// Every validation rule: malformed programs are all rejected
#[test]
fn validation_rejects_malformed_programs() {
    let out0 = ins(O::Out, 0, 0, 0, 0);
    assert!(load(1, 1, 1, &[], &[out0]).is_ok());
    // 1. Lengths and counts
    assert_eq!(load(1, 1, 1, &[], &[]).unwrap_err(), LoadError::Size);
    assert_eq!(load(0, 1, 1, &[], &[out0]).unwrap_err(), LoadError::Size);
    assert_eq!(load(17, 1, 17, &[], &[out0]).unwrap_err(), LoadError::Size);
    assert_eq!(load(1, 9, 1, &[], &[out0]).unwrap_err(), LoadError::Size);
    assert_eq!(load(1, 1, 129, &[], &[out0]).unwrap_err(), LoadError::Size);
    assert_eq!(load(2, 1, 1, &[], &[out0]).unwrap_err(), LoadError::Size);
    assert_eq!(load(1, 1, 1, &[0.0; 129], &[out0]).unwrap_err(), LoadError::Size);
    let big = vec![out0; 257];
    assert_eq!(load(1, 1, 1, &[], &big).unwrap_err(), LoadError::Size);
    let mut d = vec![out0];
    assert_eq!(Program::load(1, 1, 1, 0, 2, fnv64(&d), &d).unwrap_err(), LoadError::Size);
    d.push(0);
    assert_eq!(Program::load(1, 1, 1, 0, 2, 0, &d).unwrap_err(), LoadError::Hash);
    // 2. Unknown opcode, reserved bytes, unused operands
    assert_eq!(load(1, 1, 2, &[], &[ins(0, 1, 0, 0, 0), out0]).unwrap_err(), LoadError::Opcode(0));
    assert_eq!(load(1, 1, 2, &[], &[ins(O::Count, 1, 0, 0, 0), out0]).unwrap_err(), LoadError::Opcode(0));
    assert_eq!(load(1, 1, 1, &[], &[out0 | 1 << 40]).unwrap_err(), LoadError::Opcode(0));
    assert_eq!(load(1, 1, 2, &[], &[ins(O::Neg, 1, 0, 3, 0), out0]).unwrap_err(), LoadError::Opcode(0));
    // 3. Registers: out of range, used before defined; destination cannot be an input, written twice or out of range
    assert_eq!(load(1, 1, 3, &[], &[ins(O::Neg, 1, 2, 0, 0), out0]).unwrap_err(), LoadError::Register(0));
    assert_eq!(load(1, 1, 2, &[], &[ins(O::Neg, 1, 5, 0, 0), out0]).unwrap_err(), LoadError::Register(0));
    assert_eq!(load(1, 1, 2, &[], &[ins(O::Neg, 0, 0, 0, 0), out0]).unwrap_err(), LoadError::Dest(0));
    assert_eq!(load(1, 1, 2, &[], &[ins(O::Neg, 1, 0, 0, 0), ins(O::Neg, 1, 0, 0, 0), out0]).unwrap_err(), LoadError::Dest(1));
    assert_eq!(load(1, 1, 2, &[], &[ins(O::Neg, 2, 0, 0, 0), out0]).unwrap_err(), LoadError::Dest(0));
    // 4. Constant out of range; Interp tables
    assert_eq!(load(1, 1, 2, &[1.0], &[ins(O::Add, 1, 0, 129, 0), out0]).unwrap_err(), LoadError::Constant(0));
    let table_ok = [2.0, 3.0, 0.0, 1.0, 5.0, 6.0];
    assert!(load(1, 1, 2, &table_ok, &[ins(O::Interp, 1, 0, 128, 0), out0]).is_ok());
    assert_eq!(load(1, 1, 2, &table_ok, &[ins(O::Interp, 1, 0, 0, 0), out0]).unwrap_err(), LoadError::Table(0));
    for bad in [
        [1.0, 3.0, 0.0, 1.0, 5.0, 6.0],      // n < 2
        [2.0, 4.0, 0.0, 1.0, 5.0, 6.0],      // flags
        [2.0, 3.0, 1.0, 1.0, 5.0, 6.0],      // x not strictly increasing
        [2.0, 3.0, 0.0, f64::NAN, 5.0, 6.0], // NaN
        [2.5, 3.0, 0.0, 1.0, 5.0, 6.0],      // n not an integer
    ] {
        assert_eq!(load(1, 1, 2, &bad, &[ins(O::Interp, 1, 0, 128, 0), out0]).unwrap_err(), LoadError::Table(0), "{bad:?}");
    }
    assert_eq!(load(1, 1, 2, &[3.0, 3.0, 0.0, 1.0, 5.0, 6.0], &[ins(O::Interp, 1, 0, 128, 0), out0]).unwrap_err(), LoadError::Table(0));
    // 5. Outputs: out of range, written twice, not written
    assert_eq!(load(1, 1, 1, &[], &[ins(O::Out, 1, 0, 0, 0)]).unwrap_err(), LoadError::Output(0));
    assert_eq!(load(1, 1, 1, &[], &[out0, out0]).unwrap_err(), LoadError::Output(1));
    assert_eq!(load(1, 2, 1, &[], &[out0]).unwrap_err(), LoadError::Output(1));
}

/// ir array ↔ data conversion; a bad header is rejected
#[test]
fn ir_round_trip() {
    let mut b = Builder::new(1);
    let k = b.k(0.5);
    let k2 = b.k(400.0);
    let one = b.k(1.0);
    let d = b.op(O::Div, 0, k2, 0);
    let s = b.op(O::Sub, one, d, 0);
    let m = b.op(O::Max, k, s, 0);
    b.out(0, m);
    let ir = b.ir();
    let (head, data) = Program::parse_ir(&ir).unwrap();
    let p = Program::load(head[0], head[1], head[2], head[3], head[4], fnv64(&data), &data).unwrap();
    let mut o = [0.0; 8];
    p.run(&[100.0], &mut o);
    assert_eq!(o[0], 0.75);
    p.run(&[1000.0], &mut o);
    assert_eq!(o[0], 0.5);
    let mut bad = ir.clone();
    bad[0] = 0.0;
    assert_eq!(Program::parse_ir(&bad).unwrap_err(), LoadError::Header);
    let mut bad = ir.clone();
    bad.pop();
    assert_eq!(Program::parse_ir(&bad).unwrap_err(), LoadError::Size);
    let mut bad = ir;
    bad[1] = 1.5;
    assert_eq!(Program::parse_ir(&bad).unwrap_err(), LoadError::Header);
}

/// Programs of random bytes: the validator never panics, and a program that passes never panics when run (fuzz invariant)
#[test]
fn fuzz_random_programs_never_panic() {
    let mut seed: u64 = 0x9e3779b97f4a7c15;
    let mut rnd = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let mut accepted = 0;
    for round in 0..20000 {
        let n_const = (rnd() % 6) as u32;
        let n_code = 1 + (rnd() % 8) as u32;
        let mut data: Vec<u64> = (0..n_const).map(|_| if rnd() % 2 == 0 { rnd() } else { ((rnd() % 5) as f64).to_bits() }).collect();
        let (mut n_in, mut n_out, mut n_regs) = ((rnd() % 3) as u32, (rnd() % 3) as u32, (rnd() % 8) as u32);
        if round % 2 == 0 {
            // Completely random words
            for _ in 0..n_code {
                data.push(rnd());
            }
        } else {
            // "Plausible" instructions: SSA destinations, mostly legal operands, the last one writes output 0 (more likely to pass and run; a byte is broken now and then)
            n_in = 1 + (rnd() % 2) as u32;
            n_out = 1;
            n_regs = n_in + n_code;
            for i in 0..n_code {
                let defined = (n_in + i) as u64;
                let operand = |x: u64| if n_const > 0 && x.is_multiple_of(3) { 128 + x % n_const as u64 } else { x % defined };
                let w = if i + 1 == n_code {
                    O::Out as u64 | operand(rnd()) << 16
                } else {
                    let op = 1 + rnd() % 61;
                    let (a, b, c) = (operand(rnd()), operand(rnd()), operand(rnd()));
                    let n = arity(op as u8).unwrap_or(0);
                    op | (defined) << 8 | a << 16 | if n >= 2 { b << 24 } else { 0 } | if n >= 3 { c << 32 } else { 0 }
                };
                let w = if rnd() % 16 == 0 { w ^ 1 << (rnd() % 48) } else { w };
                data.push(w);
            }
        }
        let hash = if rnd() % 8 == 0 { rnd() } else { fnv64(&data) };
        if let Ok(p) = Program::load(n_in, n_out, n_regs, n_const, n_code, hash, &data) {
            accepted += 1;
            let mut o = [0.0; 8];
            p.run(&[1.0, -2.0, 0.0, 3.0], &mut o);
        }
        // Also through the ir array entry (arbitrary f64)
        let ir: Vec<f64> = (0..(rnd() % 12)).map(|_| f64::from_bits(rnd())).collect();
        let _ = Program::parse_ir(&ir);
    }
    assert!(accepted > 0, "the fuzzer never produced a valid program");
}

/// Vectors of MixColor (the TS port in packages/lapis/test/motion/values.test.mjs pins the same values: both are bit-identical)
pub(crate) const MIX_VECTORS: [(u32, u32, f64, u32); 6] = [
    (0xff0000ff, 0x0000ffff, 0.5, 0x8c53a2ff),
    (0xff0000ff, 0x0000ffff, 0.25, 0xc6496dff),
    (0x3b82f6ff, 0xef444480, 0.7, 0xae739ea6),
    (0x00000000, 0xffffffff, 0.5, 0xffffff80),
    (0x10203040, 0xf0e0d0c0, 0.333, 0x8e8d8c6b),
    (0x22c55eff, 0x22c55eff, 0.9, 0x22c55eff),
];

#[test]
fn mix_color_vectors() {
    for (a, b, t, want) in MIX_VECTORS {
        assert_eq!(crate::color::mix(a, b, t), want);
    }
}

/// Programs produced by the macro. The corpus file tests/vm-vectors.json is frozen: derive / compositorFn sources were generated at random, expanded by the macro,
/// checked in JS to satisfy `fn` ≡ the TS reference interpreter (packages/lapis/src/motion/vm.ts), and written as (ir, input, TS interpreter output). Each program here must
/// pass full load validation (the macro produces only legal programs) and its results are compared with JS: bit-identical without transcendental functions, and within tolerance with them ("libm",
/// as V8's Math is not libm; the tolerance applies only to these).
#[test]
fn macro_corpus_matches_the_js_reference() {
    let text = include_str!("../tests/vm-vectors.json");
    let nums = |s: &str| -> Vec<f64> { s.split(' ').filter(|t| !t.is_empty()).map(|t| t.parse::<f64>().unwrap_or_else(|_| panic!("bad number {t}"))).collect() };
    let (mut n, mut exact, mut libm_bitwise, mut libm_close) = (0, 0, 0, 0);
    let groups: Vec<(&str, Vec<[&str; 3]>)> = serde_json::from_str(text).unwrap();
    for (line, cases) in groups {
        let ir = nums(line);
        let (head, data) = Program::parse_ir(&ir).unwrap_or_else(|e| panic!("line {line}: ir rejected: {e:?}"));
        let p = Program::load(head[0], head[1], head[2], head[3], head[4], fnv64(&data), &data).unwrap_or_else(|e| panic!("{line}: program rejected: {e:?}"));
        for [input, output, kind] in cases {
            assert!(matches!(kind, "exact" | "libm"));
            let (inputs, want) = (nums(input), nums(output));
            let mut out = [0.0; 8];
            p.run(&inputs, &mut out);
            assert_eq!(want.len(), p.n_out as usize, "{line}");
            for (k, (&got, &w)) in out.iter().zip(&want).enumerate() {
                if bits(got, w) {
                    if kind == "exact" {
                        exact += 1;
                    } else {
                        libm_bitwise += 1;
                    }
                    continue;
                }
                assert_eq!(kind, "libm", "{line}: output {k} is {got:e}, JS gives {w:e} (no transcendental op: must be bit-exact)");
                let scale = got.abs().max(w.abs()).max(1.0);
                assert!(got.is_finite() && w.is_finite() && (got - w).abs() <= 1e-9 * scale, "{line}: output {k} is {got:e}, JS gives {w:e}");
                libm_close += 1;
            }
            n += 1;
        }
    }
    assert_eq!(n, 1014, "the corpus has only {n} vectors");
    eprintln!("vm-vectors: {n} vectors; outputs bit-exact {exact} (exact programs), libm programs bit-exact {libm_bitwise}, within tolerance {libm_close}");
}
