//! BigInt values and arithmetic. A bigint is always a heap object: compiled code calls here for
//! every operation, and every result is allocated.
//!
//! `Big` is sign-magnitude with base-2^64 limbs, least significant first, without
//! high zero limbs; zero is empty and non-negative. Errors follow the ABI's Status:
//! INVALID_ARGUMENT (division by zero, negative exponent, not an integer / syntax),
//! OVERFLOW (longer than BIGINT_MAX_BITS), OUT_OF_MEMORY.
use std::vec::Vec;
use core::cmp::Ordering;
use lith_abi::*;

pub mod entries;
#[cfg(test)]
mod tests;

/// Knuth D add-back steps taken (tests assert the branch is covered).
#[cfg(test)]
pub static ADD_BACK: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);

pub const MAX_LIMBS: usize = (BIGINT_MAX_BITS / 64) as usize;

#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub struct Big {
    pub neg: bool,
    pub mag: Vec<u64>,
}

impl Ord for Big {
    fn cmp(&self, other: &Self) -> Ordering {
        self.view().cmp(&other.view())
    }
}

impl PartialOrd for Big {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

pub type Res = Result<Big, Status>;

fn trim(v: &mut Vec<u64>) {
    while v.last() == Some(&0) {
        v.pop();
    }
}

fn cmp_mag(a: &[u64], b: &[u64]) -> Ordering {
    if a.len() != b.len() {
        return a.len().cmp(&b.len());
    }
    for i in (0..a.len()).rev() {
        if a[i] != b[i] {
            return a[i].cmp(&b[i]);
        }
    }
    Ordering::Equal
}

fn add_mag(a: &[u64], b: &[u64]) -> Vec<u64> {
    let (a, b) = if a.len() >= b.len() { (a, b) } else { (b, a) };
    let mut r = Vec::with_capacity(a.len() + 1);
    let mut carry = 0u64;
    for (i, &av) in a.iter().enumerate() {
        let (s1, c1) = av.overflowing_add(*b.get(i).unwrap_or(&0));
        let (s2, c2) = s1.overflowing_add(carry);
        r.push(s2);
        carry = (c1 as u64) + (c2 as u64);
    }
    if carry != 0 {
        r.push(carry);
    }
    r
}

/// a - b with |a| >= |b|.
fn sub_mag(a: &[u64], b: &[u64]) -> Vec<u64> {
    let mut r = Vec::with_capacity(a.len());
    let mut borrow = 0u64;
    for (i, &av) in a.iter().enumerate() {
        let (d1, b1) = av.overflowing_sub(*b.get(i).unwrap_or(&0));
        let (d2, b2) = d1.overflowing_sub(borrow);
        r.push(d2);
        borrow = (b1 as u64) + (b2 as u64);
    }
    trim(&mut r);
    r
}

fn mul_mag(a: &[u64], b: &[u64]) -> Vec<u64> {
    if a.is_empty() || b.is_empty() {
        return Vec::new();
    }
    let mut r = std::vec![0u64; a.len() + b.len()];
    for (i, &x) in a.iter().enumerate() {
        if x == 0 {
            continue;
        }
        let mut carry = 0u128;
        for (j, &y) in b.iter().enumerate() {
            let t = (x as u128) * (y as u128) + (r[i + j] as u128) + carry;
            r[i + j] = t as u64;
            carry = t >> 64;
        }
        let mut k = i + b.len();
        while carry != 0 {
            let t = (r[k] as u128) + carry;
            r[k] = t as u64;
            carry = t >> 64;
            k += 1;
        }
    }
    trim(&mut r);
    r
}

/// (a / d, a % d) for a single-limb divisor d != 0.
fn divrem_small(a: &[u64], d: u64) -> (Vec<u64>, u64) {
    let mut q = std::vec![0u64; a.len()];
    let mut rem = 0u128;
    for i in (0..a.len()).rev() {
        let cur = (rem << 64) | a[i] as u128;
        q[i] = (cur / d as u128) as u64;
        rem = cur % d as u128;
    }
    trim(&mut q);
    (q, rem as u64)
}

/// a << s with one extra (possibly zero) top limb.
fn shl_bits(a: &[u64], s: u32) -> Vec<u64> {
    if s == 0 {
        let mut r = a.to_vec();
        r.push(0);
        return r;
    }
    let mut r = Vec::with_capacity(a.len() + 1);
    let mut carry = 0u64;
    for &x in a {
        r.push((x << s) | carry);
        carry = x >> (64 - s);
    }
    r.push(carry);
    r
}

/// Knuth algorithm D: (a / b, a % b) for b with at least two limbs, |a| >= |b|.
fn divrem_knuth(a: &[u64], b: &[u64]) -> (Vec<u64>, Vec<u64>) {
    let s = b[b.len() - 1].leading_zeros();
    let v = {
        let mut v = shl_bits(b, s);
        v.pop();
        v
    };
    let mut u = shl_bits(a, s);
    let n = v.len();
    let m = a.len() - n;
    let mut q = std::vec![0u64; m + 1];
    let vt = v[n - 1] as u128;
    let vs = v[n - 2] as u128;
    for j in (0..=m).rev() {
        let num = ((u[j + n] as u128) << 64) | u[j + n - 1] as u128;
        let mut qhat = num / vt;
        let mut rhat = num % vt;
        while qhat > u64::MAX as u128 || qhat * vs > ((rhat << 64) | u[j + n - 2] as u128) {
            qhat -= 1;
            rhat += vt;
            if rhat > u64::MAX as u128 {
                break;
            }
        }
        // u[j..=j+n] -= qhat * v
        let mut borrow = 0i128;
        let mut carry = 0u128;
        for i in 0..n {
            let p = qhat * v[i] as u128 + carry;
            carry = p >> 64;
            let t = u[i + j] as i128 - (p as u64) as i128 + borrow;
            u[i + j] = t as u64;
            borrow = t >> 64;
        }
        let t = u[j + n] as i128 - carry as i128 + borrow;
        u[j + n] = t as u64;
        if t < 0 {
            // qhat was one too large: add v back.
            #[cfg(test)]
            ADD_BACK.fetch_add(1, core::sync::atomic::Ordering::Relaxed);
            qhat -= 1;
            let mut c = 0u128;
            for i in 0..n {
                let t = u[i + j] as u128 + v[i] as u128 + c;
                u[i + j] = t as u64;
                c = t >> 64;
            }
            u[j + n] = u[j + n].wrapping_add(c as u64);
        }
        q[j] = qhat as u64;
    }
    trim(&mut q);
    // Remainder: u[0..n] >> s.
    let mut r = std::vec![0u64; n];
    for i in 0..n {
        r[i] = if s == 0 { u[i] } else { (u[i] >> s) | (u[i + 1] << (64 - s)) };
    }
    trim(&mut r);
    (q, r)
}

fn divrem_mag(a: &[u64], b: &[u64]) -> (Vec<u64>, Vec<u64>) {
    if cmp_mag(a, b) == Ordering::Less {
        return (Vec::new(), a.to_vec());
    }
    if b.len() == 1 {
        let (q, r) = divrem_small(a, b[0]);
        let mut r = std::vec![r];
        trim(&mut r);
        return (q, r);
    }
    divrem_knuth(a, b)
}

fn bit_length(a: &[u64]) -> u64 {
    match a.last() {
        None => 0,
        Some(&top) => (a.len() as u64 - 1) * 64 + (64 - top.leading_zeros() as u64),
    }
}

fn check(b: Big) -> Res {
    if b.mag.len() > MAX_LIMBS || bit_length(&b.mag) > BIGINT_MAX_BITS {
        Err(STATUS_OVERFLOW)
    } else {
        Ok(b)
    }
}

impl Big {
    pub fn zero() -> Self {
        Big::default()
    }
    pub fn make(neg: bool, mut mag: Vec<u64>) -> Self {
        trim(&mut mag);
        let neg = neg && !mag.is_empty();
        Big { neg, mag }
    }
    pub fn from_i128(v: i128) -> Self {
        let m = v.unsigned_abs();
        Big::make(v < 0, std::vec![m as u64, (m >> 64) as u64])
    }
    pub fn from_u64(v: u64) -> Self {
        Big::make(false, std::vec![v])
    }
    pub fn is_zero(&self) -> bool {
        self.mag.is_empty()
    }
    fn view(&self) -> BigRef<'_> {
        BigRef { neg: self.neg, mag: &self.mag }
    }
    pub fn inline(&self) -> Option<i128> {
        self.view().can_inline()
    }
    pub fn neg(&self) -> Big {
        Big::make(!self.neg, self.mag.clone())
    }
    pub fn add(&self, o: &Big) -> Res {
        if self.neg == o.neg {
            return check(Big::make(self.neg, add_mag(&self.mag, &o.mag)));
        }
        Ok(match cmp_mag(&self.mag, &o.mag) {
            Ordering::Equal => Big::zero(),
            Ordering::Greater => Big::make(self.neg, sub_mag(&self.mag, &o.mag)),
            Ordering::Less => Big::make(o.neg, sub_mag(&o.mag, &self.mag)),
        })
    }
    pub fn sub(&self, o: &Big) -> Res {
        self.add(&o.neg())
    }
    pub fn mul(&self, o: &Big) -> Res {
        if self.mag.len() + o.mag.len() > MAX_LIMBS + 1 {
            return Err(STATUS_OVERFLOW);
        }
        check(Big::make(self.neg != o.neg, mul_mag(&self.mag, &o.mag)))
    }
    /// Truncating division (the quotient rounds toward zero).
    pub fn div(&self, o: &Big) -> Res {
        if o.is_zero() {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        let (q, _) = divrem_mag(&self.mag, &o.mag);
        Ok(Big::make(self.neg != o.neg, q))
    }
    /// The remainder takes the dividend's sign.
    pub fn rem(&self, o: &Big) -> Res {
        if o.is_zero() {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        let (_, r) = divrem_mag(&self.mag, &o.mag);
        Ok(Big::make(self.neg, r))
    }
    pub fn pow(&self, e: &Big) -> Res {
        if e.neg {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        if e.is_zero() {
            return Ok(Big::from_u64(1));
        }
        // |base| <= 1: 0, 1 and -1 never grow.
        if self.is_zero() {
            return Ok(Big::zero());
        }
        let odd = e.mag[0] & 1 == 1;
        if self.mag.len() == 1 && self.mag[0] == 1 {
            return Ok(Big::make(self.neg && odd, std::vec![1]));
        }
        if e.mag.len() > 1 || e.mag[0] > BIGINT_MAX_BITS {
            return Err(STATUS_OVERFLOW);
        }
        let mut n = e.mag[0];
        // |base| >= 2: the result has at least n + 1 bits.
        if (bit_length(&self.mag) - 1).saturating_mul(n).saturating_add(1) > BIGINT_MAX_BITS {
            return Err(STATUS_OVERFLOW);
        }
        let mut result = std::vec![1u64];
        let mut base = self.mag.clone();
        loop {
            if n & 1 == 1 {
                result = mul_mag(&result, &base);
            }
            n >>= 1;
            if n == 0 {
                break;
            }
            base = mul_mag(&base, &base);
        }
        check(Big::make(self.neg && odd, result))
    }

    /// Two's complement digits of length n (n large enough to hold the sign).
    fn twos(&self, n: usize) -> Vec<u64> {
        let mut r = self.mag.clone();
        r.resize(n, 0);
        if self.neg {
            let mut carry = 1u64;
            for x in r.iter_mut() {
                let (s, c) = (!*x).overflowing_add(carry);
                *x = s;
                carry = c as u64;
            }
        }
        r
    }
    fn from_twos(mut r: Vec<u64>) -> Big {
        let neg = r.last().is_some_and(|&x| x >> 63 == 1);
        if neg {
            let mut carry = 1u64;
            for x in r.iter_mut() {
                let (s, c) = (!*x).overflowing_add(carry);
                *x = s;
                carry = c as u64;
            }
        }
        Big::make(neg, r)
    }
    pub fn bitwise(&self, o: &Big, op: u32) -> Res {
        let n = self.mag.len().max(o.mag.len()) + 1;
        let (a, b) = (self.twos(n), o.twos(n));
        let r = a
            .iter()
            .zip(b.iter())
            .map(|(&x, &y)| match op {
                BIGINT_OP_AND => x & y,
                BIGINT_OP_OR => x | y,
                _ => x ^ y,
            })
            .collect();
        check(Big::from_twos(r))
    }
    pub fn not(&self) -> Res {
        // ~x = -x - 1
        self.neg().sub(&Big::from_u64(1))
    }
    fn shl_mag_by(&self, n: u64) -> Res {
        if self.is_zero() {
            return Ok(Big::zero());
        }
        // n comes from a whole limb: compare before adding (n near u64::MAX would wrap)
        if n > BIGINT_MAX_BITS || bit_length(&self.mag) + n > BIGINT_MAX_BITS {
            return Err(STATUS_OVERFLOW);
        }
        let (limbs, bits) = ((n / 64) as usize, (n % 64) as u32);
        let mut r = std::vec![0u64; limbs];
        r.extend(shl_bits(&self.mag, bits));
        Ok(Big::make(self.neg, r))
    }
    /// Arithmetic shift right: floor(self / 2^n).
    fn sar_by(&self, n: u64) -> Res {
        if n >= bit_length(&self.mag) {
            return Ok(if self.neg { Big::from_i128(-1) } else { Big::zero() });
        }
        let shr = |m: &[u64]| -> Vec<u64> {
            let (limbs, bits) = ((n / 64) as usize, (n % 64) as u32);
            let src = &m[limbs.min(m.len())..];
            let mut r = Vec::with_capacity(src.len());
            for i in 0..src.len() {
                let lo = src[i] >> bits;
                let hi = if bits == 0 { 0 } else { src.get(i + 1).map_or(0, |&x| x << (64 - bits)) };
                r.push(lo | hi);
            }
            r
        };
        if !self.neg {
            return Ok(Big::make(false, shr(&self.mag)));
        }
        // floor(-m / 2^n) = -(((m - 1) >> n) + 1)
        let m1 = sub_mag(&self.mag, &[1]);
        let q = add_mag(&shr(&m1), &[1]);
        Ok(Big::make(true, q))
    }
    pub fn shl(&self, o: &Big) -> Res {
        if o.mag.len() > 1 {
            return if o.neg {
                Ok(if self.neg { Big::from_i128(-1) } else { Big::zero() })
            } else if self.is_zero() {
                Ok(Big::zero())
            } else {
                Err(STATUS_OVERFLOW)
            };
        }
        let n = o.mag.first().copied().unwrap_or(0);
        if o.neg {
            self.sar_by(n)
        } else {
            self.shl_mag_by(n)
        }
    }
    pub fn sar(&self, o: &Big) -> Res {
        self.shl(&o.neg())
    }
    /// BigInt.asUintN(bits, self).
    pub fn as_uint_n(&self, bits: u64) -> Res {
        if bits == 0 || self.is_zero() {
            return Ok(Big::zero());
        }
        if !self.neg && bit_length(&self.mag) <= bits {
            return Ok(self.clone());
        }
        if bits > BIGINT_MAX_BITS {
            // Only a negative value can need more than its own length here.
            return Err(STATUS_OVERFLOW);
        }
        let n = bits.div_ceil(64) as usize;
        let mut r = self.twos(n.max(self.mag.len() + 1));
        r.truncate(n);
        let extra = (n as u64) * 64 - bits;
        if extra > 0 {
            let last = r.len() - 1;
            r[last] &= u64::MAX >> extra;
        }
        Ok(Big::make(false, r))
    }
    /// BigInt.asIntN(bits, self).
    pub fn as_int_n(&self, bits: u64) -> Res {
        if bits == 0 {
            return Ok(Big::zero());
        }
        if bits > BIGINT_MAX_BITS {
            // Every representable value already fits.
            return Ok(self.clone());
        }
        let u = self.as_uint_n(bits)?;
        // u >= 2^(bits-1) wraps to u - 2^bits.
        if bit_length(&u.mag) == bits {
            let mut pow = std::vec![0u64; ((bits - 1) / 64) as usize + 1];
            let last = pow.len() - 1;
            pow[last] = 1u64 << ((bits - 1) % 64);
            let two = add_mag(&pow, &pow);
            return Ok(Big::make(true, sub_mag(&two, &u.mag)));
        }
        Ok(u)
    }

    pub fn from_f64(x: f64) -> Res {
        if !x.is_finite() {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        let mut limbs = [0; 16];
        let (int, frac) = split_f64(x, &mut limbs);
        if frac {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        Ok(int.into_owned())
    }
    pub fn to_f64(&self) -> f64 {
        self.view().to_f64()
    }
    pub fn cmp_f64(&self, x: f64) -> i32 {
        self.view().cmp_f64(x)
    }
}

/// Canonical sign-magnitude borrowed from an object, register scratch or owned Big.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) struct BigRef<'a> {
    pub neg: bool,
    pub mag: &'a [u64],
}

impl BigRef<'_> {
    fn into_owned(self) -> Big {
        Big { neg: self.neg, mag: self.mag.to_vec() }
    }

    fn hash(self) -> u64 {
        let mut h = 0x6a09e667f3bcc909u64 ^ self.neg as u64;
        for &x in self.mag {
            h = (h ^ x).wrapping_mul(0x100000001b3).rotate_left(29);
        }
        h
    }

    /// The value as i128 when it lies in the inline range [-2^64, 2^64).
    pub fn can_inline(&self) -> Option<i128> {
        match self.mag.len() {
            0 => Some(0),
            1 => {
                let m = self.mag[0] as i128;
                Some(if self.neg { -m } else { m })
            }
            2 if self.neg && self.mag[0] == 0 && self.mag[1] == 1 => Some(-(1i128 << 64)),
            _ => None,
        }
    }
    pub fn cmp(&self, o: &Self) -> Ordering {
        match (self.neg, o.neg) {
            (false, true) => Ordering::Greater,
            (true, false) => Ordering::Less,
            (false, false) => cmp_mag(self.mag, o.mag),
            (true, true) => cmp_mag(o.mag, self.mag),
        }
    }
    /// Round to nearest, ties to even.
    pub fn to_f64(self) -> f64 {
        let v = match self.mag.len() {
            0 => 0.0,
            1 => self.mag[0] as f64,
            _ => {
                let len = bit_length(self.mag);
                if len > 1024 {
                    f64::INFINITY
                } else {
                    let shift = len - 64;
                    let (limbs, bits) = ((shift / 64) as usize, (shift % 64) as u32);
                    let lo = self.mag[limbs];
                    let hi = self.mag.get(limbs + 1).copied().unwrap_or(0);
                    let top = if bits == 0 { lo } else { (lo >> bits) | (hi << (64 - bits)) };
                    let mut sticky = self.mag[..limbs].iter().any(|&x| x != 0);
                    if bits != 0 && lo & ((1u64 << bits) - 1) != 0 {
                        sticky = true;
                    }
                    // Bit 0 lies below the rounding bit of a 53-bit significand.
                    let top = top | sticky as u64;
                    let scale = f64::from_bits((shift + 1023) << 52);
                    (top as f64) * scale
                }
            }
        };
        if self.neg {
            -v
        } else {
            v
        }
    }
    /// -1 / 0 / 1, or 2 when x is NaN.
    pub fn cmp_f64(&self, x: f64) -> i32 {
        if x.is_nan() {
            return 2;
        }
        if x.is_infinite() {
            return if x > 0.0 { -1 } else { 1 };
        }
        let mut limbs = [0; 16];
        let (t, frac) = split_f64(x, &mut limbs);
        match self.cmp(&t) {
            Ordering::Less => -1,
            Ordering::Greater => 1,
            Ordering::Equal if !frac => 0,
            // self == trunc(x) and x has a fraction with x's sign.
            Ordering::Equal => {
                if x > 0.0 {
                    -1
                } else {
                    1
                }
            }
        }
    }
}

impl Big {
    pub fn to_string_radix(&self, radix: u32) -> Vec<u8> {
        let mut out = Vec::new();
        if self.is_zero() {
            out.push(b'0');
            return out;
        }
        // Largest power radix^k that fits a limb.
        let mut chunk = radix as u64;
        let mut k = 1;
        while let Some(next) = chunk.checked_mul(radix as u64) {
            chunk = next;
            k += 1;
        }
        let mut parts = Vec::new();
        let mut m = self.mag.clone();
        while !m.is_empty() {
            let (q, r) = divrem_small(&m, chunk);
            parts.push(r);
            m = q;
        }
        if self.neg {
            out.push(b'-');
        }
        let digit = |d: u64| -> u8 {
            if d < 10 {
                b'0' + d as u8
            } else {
                b'a' + (d - 10) as u8
            }
        };
        for (i, &p) in parts.iter().rev().enumerate() {
            let mut buf = [0u8; 64];
            let mut n = 0;
            let mut v = p;
            while v > 0 {
                buf[n] = digit(v % radix as u64);
                v /= radix as u64;
                n += 1;
            }
            if i > 0 {
                out.resize(out.len() + k - n, b'0');
            }
            for j in (0..n).rev() {
                out.push(buf[j]);
            }
        }
        out
    }

    /// StringToBigInt (ECMA-262 §7.1.14). None on a syntax error.
    pub fn parse<I: Iterator<Item = u16>>(units: I) -> Option<Res> {
        let s: Vec<u16> = units.collect();
        let ws = |c: u16| {
            matches!(c, 0x09..=0x0d | 0x20 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
        };
        let mut a = 0;
        let mut b = s.len();
        while a < b && ws(s[a]) {
            a += 1;
        }
        while b > a && ws(s[b - 1]) {
            b -= 1;
        }
        let t = &s[a..b];
        if t.is_empty() {
            return Some(Ok(Big::zero()));
        }
        let (neg, radix, digits) = if t.len() > 2 && t[0] == b'0' as u16 {
            match t[1] | 0x20 {
                0x78 => (false, 16, &t[2..]),
                0x6f => (false, 8, &t[2..]),
                0x62 => (false, 2, &t[2..]),
                _ => (false, 10, t),
            }
        } else if t[0] == b'+' as u16 || t[0] == b'-' as u16 {
            (t[0] == b'-' as u16, 10, &t[1..])
        } else {
            (false, 10, t)
        };
        if digits.is_empty() {
            return None;
        }
        let mut mag: Vec<u64> = Vec::new();
        // Multiply-add in chunks that fit a limb.
        let mut chunk_mul = 1u64;
        let mut chunk_val = 0u64;
        let flush = |mag: &mut Vec<u64>, mul: u64, val: u64| {
            let mut carry = val as u128;
            for x in mag.iter_mut() {
                let t = (*x as u128) * mul as u128 + carry;
                *x = t as u64;
                carry = t >> 64;
            }
            if carry != 0 {
                mag.push(carry as u64);
            }
        };
        for &c in digits {
            let d = match c {
                0x30..=0x39 => (c - 0x30) as u64,
                0x61..=0x7a => (c - 0x61 + 10) as u64,
                0x41..=0x5a => (c - 0x41 + 10) as u64,
                _ => return None,
            };
            if d >= radix {
                return None;
            }
            if chunk_mul > u64::MAX / radix / radix {
                flush(&mut mag, chunk_mul, chunk_val);
                chunk_mul = 1;
                chunk_val = 0;
            }
            chunk_mul *= radix;
            chunk_val = chunk_val * radix + d;
            if mag.len() > MAX_LIMBS {
                return Some(Err(STATUS_OVERFLOW));
            }
        }
        flush(&mut mag, chunk_mul, chunk_val);
        Some(check(Big::make(neg, mag)))
    }
}

/// Finite binary64 has at most 1024 integer bits. Return trunc(x) and whether
/// any fraction was discarded. The caller supplies zeroed stack storage.
fn split_f64(x: f64, limbs: &mut [u64; 16]) -> (BigRef<'_>, bool) {
    let bits = x.to_bits();
    let exp = ((bits >> 52) & 0x7ff) as i32;
    if exp < 1023 {
        return (BigRef { neg: false, mag: &[] }, x != 0.0);
    }
    let m = (bits & ((1u64 << 52) - 1)) | (1u64 << 52);
    let e = exp - 1075; // |x| = m * 2^e
    let (len, frac) = if e < 0 {
        limbs[0] = m >> -e;
        (1, m & ((1u64 << -e) - 1) != 0)
    } else {
        let i = e as usize / 64;
        let shifted = (m as u128) << (e % 64);
        limbs[i] = shifted as u64;
        let high = (shifted >> 64) as u64;
        if high != 0 {
            limbs[i + 1] = high;
        }
        (i + 1 + usize::from(high != 0), false)
    };
    (BigRef { neg: bits >> 63 != 0, mag: &limbs[..len] }, frac)
}
