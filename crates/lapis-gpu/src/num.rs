//! Match LLVM minimum/maximum (including NaN and signed zero) at the caller's precision.
macro_rules! float_ops {
    ($ty:ty) => {
        /// wasm min (= `llvm.minimum`): NaN if either is NaN, −0 < +0
        #[inline(always)]
        pub fn fmin(a: $ty, b: $ty) -> $ty {
            if a.is_nan() || b.is_nan() {
                return <$ty>::NAN;
            }
            if a < b {
                a
            } else if b < a {
                b
            } else if a.is_sign_negative() {
                a
            } else {
                b
            }
        }

        /// wasm max (= `llvm.maximum`): NaN if either is NaN, +0 > −0
        #[inline(always)]
        pub fn fmax(a: $ty, b: $ty) -> $ty {
            if a.is_nan() || b.is_nan() {
                return <$ty>::NAN;
            }
            if a > b {
                a
            } else if b > a {
                b
            } else if a.is_sign_negative() {
                b
            } else {
                a
            }
        }

        /// `i32.sat`: truncate toward zero, saturate, NaN → 0 (exactly Rust's `as`)
        #[inline(always)]
        pub fn sat(x: $ty) -> i32 {
            x as i32
        }

        /// `nearest`: round half to even
        #[inline(always)]
        pub fn nearest(x: $ty) -> $ty {
            x.round_ties_even()
        }
    };
}

float_ops!(f64);

pub mod pixel {
    float_ops!(f32);
}

#[inline(always)]
pub fn min32(a: i32, b: i32) -> i32 {
    if a < b {
        a
    } else {
        b
    }
}

#[inline(always)]
pub fn max32(a: i32, b: i32) -> i32 {
    if a > b {
        a
    } else {
        b
    }
}
