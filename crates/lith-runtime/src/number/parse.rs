use super::format::unsigned_digits;
use crate::text::encoding::read_utf8;

/// The two string representations accepted by the numeric grammar. The byte
/// slice accepts ASCII, UTF-8 and WTF-8. Surrogates are ordinary non-digits.
#[derive(Clone, Copy)]
pub enum NumberText<'a> {
    Utf8(&'a [u8]),
    Utf16(&'a [u16]),
}

impl<'a> NumberText<'a> {
    fn len(self) -> usize {
        match self {
            Self::Utf8(bytes) => bytes.len(),
            Self::Utf16(units) => units.len(),
        }
    }

    // All grammar tokens other than whitespace are ASCII. For scanning
    // tokens, any non-ASCII byte or unit suffices to terminate a token.
    fn code(self, at: usize) -> u32 {
        match self {
            Self::Utf8(bytes) => bytes.get(at).copied().map(u32::from),
            Self::Utf16(units) => units.get(at).copied().map(u32::from),
        }
        .unwrap_or(u32::MAX)
    }

    fn slice(self, range: core::ops::Range<usize>) -> Self {
        match self {
            Self::Utf8(bytes) => Self::Utf8(&bytes[range]),
            Self::Utf16(units) => Self::Utf16(&units[range]),
        }
    }

    fn starts_with(self, ascii: &[u8]) -> bool {
        ascii
            .iter()
            .enumerate()
            .all(|(i, &byte)| self.code(i) == u32::from(byte))
    }

    fn trim_start(self) -> Self {
        match self {
            Self::Utf8(mut bytes) => {
                while let Some((cp, width)) = read_utf8(bytes) {
                    if !js_space(cp) {
                        break;
                    }
                    bytes = &bytes[width..];
                }
                Self::Utf8(bytes)
            }
            Self::Utf16(units) => {
                let at = units
                    .iter()
                    .take_while(|&&unit| js_space(u32::from(unit)))
                    .count();
                Self::Utf16(&units[at..])
            }
        }
    }

    fn trim_end(self) -> Self {
        match self {
            Self::Utf8(mut bytes) => {
                while !bytes.is_empty() {
                    // A UTF-8 code point has at most three continuation bytes.
                    let boundary = bytes.len().saturating_sub(4);
                    let Some(at) = bytes[boundary..]
                        .iter()
                        .rposition(|byte| byte & 0xc0 != 0x80)
                    else {
                        break;
                    };
                    let at = boundary + at;
                    if !read_utf8(&bytes[at..])
                        .is_some_and(|(cp, width)| width == bytes.len() - at && js_space(cp))
                    {
                        break;
                    }
                    bytes = &bytes[..at];
                }
                Self::Utf8(bytes)
            }
            Self::Utf16(units) => {
                let end = units
                    .iter()
                    .rposition(|&unit| !js_space(u32::from(unit)))
                    .map_or(0, |i| i + 1);
                Self::Utf16(&units[..end])
            }
        }
    }

    fn sign(self) -> (Self, bool) {
        match self.code(0) {
            43 => (self.slice(1..self.len()), false),
            45 => (self.slice(1..self.len()), true),
            _ => (self, false),
        }
    }
}

fn js_space(cp: u32) -> bool {
    matches!(cp, 9..=13 | 32 | 0xa0 | 0x1680 | 0x2000..=0x200a
        | 0x2028 | 0x2029 | 0x202f | 0x205f | 0x3000 | 0xfeff)
}

#[inline]
fn is_digit(cp: u32) -> bool {
    (48..=57).contains(&cp)
}

#[inline]
pub(super) fn digit_value(cp: u32) -> u32 {
    match cp {
        48..=57 => cp - 48,
        65..=90 => cp - 65 + 10,
        97..=122 => cp - 97 + 10,
        _ => 36,
    }
}

fn decimal_prefix(input: NumberText<'_>) -> usize {
    let mut i = 0;
    while is_digit(input.code(i)) {
        i += 1;
    }
    let integer = i;
    if input.code(i) == u32::from(b'.') {
        i += 1;
        while is_digit(input.code(i)) {
            i += 1;
        }
        if integer == 0 && i == 1 {
            return 0;
        }
    } else if integer == 0 {
        return 0;
    }
    if matches!(input.code(i), 69 | 101) {
        let mut exp = i + 1;
        if matches!(input.code(exp), 43 | 45) {
            exp += 1;
        }
        let first = exp;
        while is_digit(input.code(exp)) {
            exp += 1;
        }
        if exp != first {
            i = exp;
        }
    }
    i
}

fn parse_decimal(input: NumberText<'_>) -> f64 {
    // Keep the common path small. Every code unit in this validated slice
    // is ASCII, so UTF-16 can pass through a small stack buffer.
    let mut ascii = [0; 64];
    if input.len() > ascii.len() {
        return parse_long_decimal(input);
    }
    match input {
        NumberText::Utf8(bytes) => fast_float2::parse(bytes).unwrap(),
        NumberText::Utf16(units) => {
            for (byte, &unit) in ascii.iter_mut().zip(units) {
                *byte = unit as u8;
            }
            fast_float2::parse(&ascii[..units.len()]).unwrap()
        }
    }
}

fn parse_long_decimal(input: NumberText<'_>) -> f64 {
    // A midpoint between adjacent binary64 values has at most 768 significant
    // decimal digits (a 54-bit odd coefficient times at most 5^1075).
    // Keep that many plus a nonzero marker if any discarded digit is nonzero.
    // This preserves which side of every midpoint the input lies on.
    const DIGITS: usize = 768;
    let mut ascii = [0; DIGITS + 8];
    let mut len = 0;
    let mut sticky = false;
    let mut before_point = 0;
    let mut leading = 0;
    let mut saw_point = false;
    let mut i = 0;
    loop {
        let c = input.code(i);
        if c == u32::from(b'.') {
            saw_point = true;
        } else if is_digit(c) {
            before_point += usize::from(!saw_point);
            if len == 0 && c == u32::from(b'0') {
                leading += 1;
            } else if len < DIGITS {
                ascii[len] = c as u8;
                len += 1;
            } else {
                sticky |= c != u32::from(b'0');
            }
        } else {
            break;
        }
        i += 1;
    }
    if len == 0 {
        return 0.0;
    }
    if sticky {
        ascii[len] = b'1';
        len += 1;
    }
    // Normalize the exponent before calling fast-float2. In a long input,
    // a huge explicit exponent can cancel the position of the decimal point.
    let mut point = before_point as i128 - leading as i128;
    if i < input.len() {
        let tail = input.slice(i + 1..input.len());
        let (tail, negative) = tail.sign();
        let mut exp = 0i128;
        for j in 0..tail.len() {
            exp = exp
                .saturating_mul(10)
                .saturating_add(i128::from(tail.code(j) - 48));
        }
        point = point.saturating_add(if negative { -exp } else { exp });
    }
    if point > 309 {
        return f64::INFINITY;
    }
    if point < -323 {
        return 0.0;
    }

    let exp = point as i32 - len as i32;
    ascii[len..len + 2].copy_from_slice(if exp < 0 { b"e-" } else { b"e+" });
    let mut scratch = [0; 10];
    let exp_digits = unsigned_digits(exp.unsigned_abs(), &mut scratch);
    ascii[len + 2..len + 2 + exp_digits.len()].copy_from_slice(exp_digits);
    fast_float2::parse(&ascii[..len + 2 + exp_digits.len()]).unwrap()
}

/// Parses the ECMAScript `Number(string)` grammar, including binary, octal
/// and hexadecimal integer literals. Ill-formed input returns NaN.
pub fn from_string(input: NumberText<'_>) -> f64 {
    let input = input.trim_start().trim_end();
    if input.len() == 0 {
        return 0.0;
    }
    if input.code(0) == 48 {
        let radix = match input.code(1) {
            66 | 98 => 2,
            79 | 111 => 8,
            88 | 120 => 16,
            _ => 0,
        };
        if radix != 0 {
            let digits = input.slice(2..input.len());
            return if digits.len() == 0
                || (0..digits.len()).any(|i| digit_value(digits.code(i)) >= radix)
            {
                f64::NAN
            } else {
                power_of_two_integer(digits, radix)
            };
        }
    }
    signed_decimal(input, false)
}

/// ECMAScript `parseFloat`. Consumes the longest decimal or Infinity prefix
/// after leading whitespace, returning NaN if there is none.
pub fn parse_float(input: NumberText<'_>) -> f64 {
    signed_decimal(input.trim_start(), true)
}

fn signed_decimal(input: NumberText<'_>, prefix: bool) -> f64 {
    let (input, negative) = input.sign();
    let value = if (prefix || input.len() == 8) && input.starts_with(b"Infinity") {
        f64::INFINITY
    } else {
        let len = decimal_prefix(input);
        if len == 0 || (!prefix && len != input.len()) {
            return f64::NAN;
        }
        parse_decimal(input.slice(0..len))
    };
    apply_sign(value, negative)
}

/// ECMAScript `parseInt` with an already-converted i32 radix. Zero uses
/// decimal unless the input has a hexadecimal prefix.
pub fn parse_int(input: NumberText<'_>, radix: i32) -> f64 {
    let (mut input, negative) = input.trim_start().sign();
    let radix = match radix {
        0 | 16 if input.starts_with(b"0x") || input.starts_with(b"0X") => {
            input = input.slice(2..input.len());
            16
        }
        0 => 10,
        2..=36 => radix as u32,
        _ => return f64::NAN,
    };
    let mut end = 0;
    while digit_value(input.code(end)) < radix {
        end += 1;
    }
    if end == 0 {
        return f64::NAN;
    }
    let mut start = 0;
    while start + 1 < end && input.code(start) == u32::from(b'0') {
        start += 1;
    }
    let digits = input.slice(start..end);
    let value = if radix == 10 {
        parse_decimal(digits)
    } else if radix.is_power_of_two() {
        power_of_two_integer(digits, radix)
    } else {
        generic_radix_integer(digits, radix)
    };
    apply_sign(value, negative)
}

fn apply_sign(magnitude: f64, negative: bool) -> f64 {
    // A negative zero stays negative (also one produced by underflow), as in V8. This retired the old
    // "one zero" deviation.
    if negative {
        -magnitude
    } else {
        magnitude
    }
}

fn power_of_two_integer(digits: NumberText<'_>, radix: u32) -> f64 {
    let width = radix.trailing_zeros();
    let mut top = 0u64;
    let mut discarded = 0u32;
    let mut sticky = false;
    for i in 0..digits.len() {
        let digit = u64::from(digit_value(digits.code(i)));
        if top < (1 << 53) {
            top = (top << width) | digit;
            let excess = (64 - top.leading_zeros()).saturating_sub(54);
            sticky = top & ((1 << excess) - 1) != 0;
            top >>= excess;
            discarded = excess;
        } else {
            sticky |= digit != 0;
            discarded += width;
            if discarded > 970 {
                return f64::INFINITY;
            }
        }
    }
    if top < (1 << 53) {
        return top as f64;
    }
    let significand = top >> 1;
    // 53 bits of mantissa, one rounding bit, and a sticky bit. Ties round to even.
    let round_up = top & 1 != 0 && (sticky || significand & 1 != 0);
    let scale = f64::from_bits(u64::from(1024 + discarded) << 52);
    (significand + u64::from(round_up)) as f64 * scale
}

fn generic_radix_integer(digits: NumberText<'_>, radix: u32) -> f64 {
    // Match the legacy runtime's chunk boundaries and fused multiply-add.
    let mut value = 0.0;
    let mut chunk = 0;
    let mut multiplier = 1;
    const MAX_MULTIPLIER: u32 = u32::MAX / 36;
    for i in 0..digits.len() {
        if multiplier * radix > MAX_MULTIPLIER {
            value = libm::fma(value, f64::from(multiplier), f64::from(chunk));
            chunk = 0;
            multiplier = 1;
        }
        chunk = chunk * radix + digit_value(digits.code(i));
        multiplier *= radix;
    }
    libm::fma(value, f64::from(multiplier), f64::from(chunk))
}
