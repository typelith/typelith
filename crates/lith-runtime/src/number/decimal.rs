//! Exact decimal digits of a double.
//! A finite double has the form m × 2^e. For e < 0, its exact decimal
//! coefficient is m × 5^(-e), with -e digits after the point.

use super::format::unsigned_digits;

const LIMBS: usize = 86; // ceil((53 log10(2) + 1074 log10(5)) / 9)
const BASE: u64 = 1_000_000_000;

struct Big {
    limbs: [u32; LIMBS],
    len: usize,
}

impl Big {
    fn new(m: u64) -> Self {
        let mut limbs = [0; LIMBS];
        limbs[0] = (m % BASE) as u32;
        limbs[1] = (m / BASE) as u32;
        Self {
            limbs,
            len: if m < BASE { 1 } else { 2 },
        }
    }

    fn mul(&mut self, factor: u32) {
        let mut carry = 0;
        for limb in &mut self.limbs[..self.len] {
            let product = u64::from(*limb) * u64::from(factor) + carry;
            *limb = (product % BASE) as u32;
            carry = product / BASE;
        }
        if carry != 0 {
            self.limbs[self.len] = carry as u32;
            self.len += 1;
        }
    }

    fn mul_pow(&mut self, base: u32, mut exp: u32, step: u32) {
        let factor = base.pow(step);
        while exp >= step {
            self.mul(factor);
            exp -= step;
        }
        self.mul(base.pow(exp));
    }
}

pub(super) struct Decimal<'a> {
    pub digits: &'a [u8],
    pub point: i32,
}

pub(super) struct ExactBuffer([u8; LIMBS * 9]);

impl ExactBuffer {
    pub fn new() -> Self {
        Self([b'0'; LIMBS * 9])
    }

    pub fn digits(&mut self, x: f64) -> Decimal<'_> {
        if x == 0.0 {
            return Decimal {
                digits: b"0",
                point: 1,
            };
        }
        let bits = x.to_bits();
        let biased_exp = ((bits >> 52) & 0x7ff) as i32;
        let fraction = bits & ((1 << 52) - 1);
        let (mut m, mut exp) = if biased_exp == 0 {
            (fraction, -1074)
        } else {
            (fraction | (1 << 52), biased_exp - 1075)
        };
        // Remove powers of two already present in the significand before
        // multiplying by fives. Small integers need no large arithmetic.
        if exp < 0 {
            let zeros = m.trailing_zeros().min(exp.unsigned_abs());
            m >>= zeros;
            exp += zeros as i32;
        }
        let mut integer = Big::new(m);
        if exp >= 0 {
            integer.mul_pow(2, exp as u32, 29);
        } else {
            integer.mul_pow(5, exp.unsigned_abs(), 12);
        }

        let (leading, tail) = integer.limbs[..integer.len].split_last().unwrap();
        let mut head = [0; 10];
        let digits = unsigned_digits(*leading, &mut head);
        let mut len = digits.len();
        self.0[..len].copy_from_slice(digits);
        for &limb in tail.iter().rev() {
            let digits = unsigned_digits(limb, &mut head);
            let next = len + 9;
            self.0[len..next - digits.len()].fill(b'0');
            self.0[next - digits.len()..next].copy_from_slice(digits);
            len = next;
        }
        Decimal {
            digits: &self.0[..len],
            point: len as i32 + exp.min(0),
        }
    }
}

/// Rounds half up after `out.len()` digits. Returns true when the result
/// carries into a new leading digit (99… becomes 10… and the point moves).
pub(super) fn round_digits(src: &[u8], out: &mut [u8]) -> bool {
    let copied = src.len().min(out.len());
    out[..copied].copy_from_slice(&src[..copied]);
    out[copied..].fill(b'0');
    if src.get(out.len()).is_some_and(|&digit| digit >= b'5') {
        for digit in out.iter_mut().rev() {
            if *digit != b'9' {
                *digit += 1;
                return false;
            }
            *digit = b'0';
        }
        out[0] = b'1';
        return true;
    }
    false
}
