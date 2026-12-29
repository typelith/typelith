//! Math scalar ABI. libm keeps transcendental results independent of libc.
use lith_abi::*;

macro_rules! unary_math {
    ($(fn $name:ident($op:ident) : $abi:ty;)+) => {$(
        #[lith_macros::inlinable]
        #[unsafe(no_mangle)]
        pub extern "C" fn $name(x: f64) -> f64 { libm::$op(x) }
        const _: $abi = $name;
    )+};
}

unary_math! {
    fn lithrt_math_acos(acos): LithrtMathAcosFn;
    fn lithrt_math_acosh(acosh): LithrtMathAcoshFn;
    fn lithrt_math_asin(asin): LithrtMathAsinFn;
    fn lithrt_math_asinh(asinh): LithrtMathAsinhFn;
    fn lithrt_math_atan(atan): LithrtMathAtanFn;
    fn lithrt_math_atanh(atanh): LithrtMathAtanhFn;
    fn lithrt_math_cbrt(cbrt): LithrtMathCbrtFn;
    fn lithrt_math_cos(cos): LithrtMathCosFn;
    fn lithrt_math_cosh(cosh): LithrtMathCoshFn;
    fn lithrt_math_exp(exp): LithrtMathExpFn;
    fn lithrt_math_expm1(expm1): LithrtMathExpm1Fn;
    fn lithrt_math_log(log): LithrtMathLogFn;
    fn lithrt_math_log1p(log1p): LithrtMathLog1PFn;
    fn lithrt_math_log2(log2): LithrtMathLog2Fn;
    fn lithrt_math_log10(log10): LithrtMathLog10Fn;
    fn lithrt_math_sin(sin): LithrtMathSinFn;
    fn lithrt_math_sinh(sinh): LithrtMathSinhFn;
    fn lithrt_math_tan(tan): LithrtMathTanFn;
    fn lithrt_math_tanh(tanh): LithrtMathTanhFn;
}

#[lith_macros::inlinable]
#[unsafe(no_mangle)]
pub extern "C" fn lithrt_math_round(x: f64) -> f64 {
    if x == libm::trunc(x) { return x; }
    let r = libm::ceil(x);
    if r - 0.5 > x { r - 1.0 } else { r }
}
#[lith_macros::inlinable]
#[unsafe(no_mangle)]
pub extern "C" fn lithrt_math_sign(x: f64) -> f64 {
    if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { x }
}
#[lith_macros::inlinable]
#[unsafe(no_mangle)]
pub extern "C" fn lithrt_math_pow(a: f64, b: f64) -> f64 {
    if b == 0.0 { return 1.0; }
    if b.is_nan() { return f64::NAN; }
    if b.is_infinite() && libm::fabs(a) == 1.0 { return f64::NAN; }
    if b == libm::trunc(b) { a.powf(b) } else { libm::pow(a, b) }
}
#[lith_macros::inlinable]
#[unsafe(no_mangle)]
pub extern "C" fn lithrt_math_atan2(a: f64, b: f64) -> f64 { libm::atan2(a, b) }
const _: LithrtMathRoundFn = lithrt_math_round;
const _: LithrtMathSignFn = lithrt_math_sign;
const _: LithrtMathPowFn = lithrt_math_pow;
const _: LithrtMathAtan2Fn = lithrt_math_atan2;

#[lith_macros::inlinable]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn lithrt_math_random(_iso: *mut Isolate) -> f64 {
    let mut bytes = [0u8; 8];
    crate::platform::entropy::fill(&mut bytes).expect("Math.random entropy unavailable");
    (u64::from_ne_bytes(bytes) >> 11) as f64 / 9007199254740992.0
}
const _: LithrtMathRandomFn = lithrt_math_random;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn js_edges_and_integer_conversion() {
        assert_eq!(lithrt_math_pow(f64::NAN, 0.0), 1.0);
        assert!(lithrt_math_pow(1.0, f64::NAN).is_nan());
        assert!(lithrt_math_pow(-1.0, f64::INFINITY).is_nan());
        assert_eq!(lithrt_math_pow(2.87471079826355, -64.0).to_bits(), 0x39d6_a5ef_1699_b771);
        assert_eq!(format!("{:.14e}", lithrt_math_pow(7.415292263031006, -2.5)), "6.67850596218354e-3");
        assert_eq!(lithrt_math_round(-0.5).to_bits(), (-0.0f64).to_bits());
        assert_eq!(lithrt_math_round(4503599627370496.0), 4503599627370496.0);
        // The fround negative-underflow assertion moved to tests/trace/own/sys2a.ts.
    }
}
