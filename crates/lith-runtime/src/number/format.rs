use super::decimal::{round_digits, Decimal, ExactBuffer};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FormatError {
    /// The radix or digit count is outside the ECMAScript range.
    OutOfRange,
    /// The destination slice is too small.
    OutputTooSmall,
}

fn ascii_bytes<'a>(out: &'a mut [u8], text: &[u8]) -> Result<&'a [u8], FormatError> {
    let out = out
        .get_mut(..text.len())
        .ok_or(FormatError::OutputTooSmall)?;
    out.copy_from_slice(text);
    Ok(out)
}

pub(super) fn ascii_result<'a>(out: &'a mut [u8], text: &[u8]) -> Result<&'a str, FormatError> {
    ascii_bytes(out, text).map(as_str)
}

// Formatters only write ASCII.
fn as_str(bytes: &[u8]) -> &str {
    core::str::from_utf8(bytes).unwrap()
}

pub(super) fn special(x: f64) -> Option<&'static [u8]> {
    if x.is_nan() {
        Some(b"NaN")
    } else if x == f64::INFINITY {
        Some(b"Infinity")
    } else if x == f64::NEG_INFINITY {
        Some(b"-Infinity")
    } else {
        None
    }
}

/// Decimal digits of `n`, written at the end of `out` (the shared itoa of the number and reflection code).
pub(crate) fn unsigned_digits(mut n: u32, out: &mut [u8; 10]) -> &[u8] {
    let mut i = out.len();
    loop {
        i -= 1;
        out[i] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            return &out[i..];
        }
    }
}

struct Writer<'a> {
    out: &'a mut [u8],
    len: usize,
}

impl<'a> Writer<'a> {
    fn new(out: &'a mut [u8], negative: bool) -> Result<Self, FormatError> {
        let mut writer = Self { out, len: 0 };
        if negative {
            writer.push(b"-")?;
        }
        Ok(writer)
    }

    fn take(&mut self, len: usize) -> Result<&mut [u8], FormatError> {
        let end = self.len + len;
        let next = self
            .out
            .get_mut(self.len..end)
            .ok_or(FormatError::OutputTooSmall)?;
        self.len = end;
        Ok(next)
    }

    fn push(&mut self, bytes: &[u8]) -> Result<(), FormatError> {
        self.take(bytes.len())?.copy_from_slice(bytes);
        Ok(())
    }

    fn zeros(&mut self, count: usize) -> Result<(), FormatError> {
        self.take(count)?.fill(b'0');
        Ok(())
    }

    fn finish(self) -> &'a [u8] {
        &self.out[..self.len]
    }
}

fn shortest_digits(value: f64, out: &mut [u8; 24]) -> Decimal<'_> {
    let mut buffer = zmij::Buffer::new();
    shortest_decimal(buffer.format_finite(value).as_bytes(), out)
}

fn shortest_decimal<'a>(text: &[u8], out: &'a mut [u8; 24]) -> Decimal<'a> {
    // zmij writes either a fixed layout ("0.00123", "12340000000.0") or an
    // exponential one ("1.234e-7", "5e-324"). One pass collects the digits,
    // the position of the point and the explicit exponent.
    let mut len = 0;
    let mut point = None;
    let mut i = 0;
    while let Some(&byte) = text.get(i) {
        if byte.is_ascii_digit() {
            out[len] = byte;
            len += 1;
        } else if byte == b'.' {
            point = Some(len as i32);
        } else {
            break;
        }
        i += 1;
    }
    let mut exponent = 0i32;
    if i < text.len() {
        // text[i] is 'e', then an optional sign and the exponent digits.
        i += 1;
        let negative = text.get(i) == Some(&b'-');
        if matches!(text.get(i), Some(b'-' | b'+')) {
            i += 1;
        }
        for &digit in &text[i..] {
            exponent = exponent * 10 + i32::from(digit - b'0');
        }
        if negative {
            exponent = -exponent;
        }
    }
    let point = point.unwrap_or(len as i32);
    // Normalise zmij's fixed and exponential layouts to the same digits and
    // point, stripping both the leading and trailing padding zeros.
    let first = out[..len]
        .iter()
        .position(|&digit| digit != b'0')
        .unwrap_or(0);
    while len > first + 1 && out[len - 1] == b'0' {
        len -= 1;
    }
    Decimal {
        digits: &out[first..len],
        point: point + exponent - first as i32,
    }
}

fn write_exponential<'a>(
    out: &'a mut [u8],
    negative: bool,
    decimal: Decimal<'_>,
) -> Result<&'a [u8], FormatError> {
    let mut writer = Writer::new(out, negative)?;
    writer.push(&decimal.digits[..1])?;
    if decimal.digits.len() > 1 {
        writer.push(b".")?;
        writer.push(&decimal.digits[1..])?;
    }
    let exp = decimal.point - 1;
    writer.push(if exp < 0 { b"e-" } else { b"e+" })?;
    writer.push(unsigned_digits(exp.unsigned_abs(), &mut [0; 10]))?;
    Ok(writer.finish())
}

fn write_decimal<'a>(
    out: &'a mut [u8],
    negative: bool,
    decimal: Decimal<'_>,
) -> Result<&'a [u8], FormatError> {
    let mut writer = Writer::new(out, negative)?;
    let Decimal { digits, point } = decimal;
    if point <= 0 {
        writer.push(b"0.")?;
        writer.zeros(point.unsigned_abs() as usize)?;
        writer.push(digits)?;
    } else {
        let point = point as usize;
        let split = digits.len().min(point);
        writer.push(&digits[..split])?;
        writer.zeros(point - split)?;
        if split < digits.len() {
            writer.push(b".")?;
            writer.push(&digits[split..])?;
        }
    }
    Ok(writer.finish())
}

/// ECMAScript `Number::toString` in base 10. Every successful format
/// returns the written prefix of `out`.
pub fn to_string(value: f64, out: &mut [u8]) -> Result<&str, FormatError> {
    to_string_ascii(value, out).map(as_str)
}

/// `to_string` as the written ASCII bytes of `out`.
pub fn to_string_ascii(value: f64, out: &mut [u8]) -> Result<&[u8], FormatError> {
    if let Some(text) = special(value) {
        return ascii_bytes(out, text);
    }
    // Exact u32 magnitudes always print in fixed notation. Round-trip
    // the saturating cast to exclude fractions and larger magnitudes.
    let negative = value < 0.0;
    let integer = value.abs() as u32;
    if integer as f64 == value.abs() {
        let mut writer = Writer::new(out, negative)?;
        writer.push(unsigned_digits(integer, &mut [0; 10]))?;
        return Ok(writer.finish());
    }
    let mut buffer = zmij::Buffer::new();
    let text = buffer.format_finite(value.abs()).as_bytes();
    // zmij's fixed layout (decimal exponents -5..=15, no 'e') is already the
    // ECMAScript decimal form of the same shortest digits, up to an integer's
    // ".0" suffix: "0.00123", "12.5", "12340000000.0".
    if !text.contains(&b'e') {
        let mut writer = Writer::new(out, negative)?;
        writer.push(text.strip_suffix(b".0").unwrap_or(text))?;
        return Ok(writer.finish());
    }
    let mut digits = [0; 24];
    let decimal = shortest_decimal(text, &mut digits);
    if (-5..=21).contains(&decimal.point) {
        write_decimal(out, negative, decimal)
    } else {
        write_exponential(out, negative, decimal)
    }
}

/// ECMAScript `toFixed`. Its fraction digit count has already undergone
/// ToIntegerOrInfinity at the caller.
pub fn to_fixed(value: f64, fraction_digits: i32, out: &mut [u8]) -> Result<&str, FormatError> {
    if !(0..=100).contains(&fraction_digits) {
        return Err(FormatError::OutOfRange);
    }
    if !value.is_finite() || value.abs() >= 1e21 {
        return to_string(value, out);
    }

    let mut exact = ExactBuffer::new();
    let decimal = exact.digits(value.abs());
    let keep = decimal.point + fraction_digits;
    let mut digits = [b'0'; 122]; // up to 21 + 100 digits, plus a carry
    let rounded = if keep <= 0 {
        if keep == 0 && decimal.digits[0] >= b'5' {
            digits[0] = b'1';
        }
        &digits[..1]
    } else {
        let keep = keep as usize;
        let carry = round_digits(decimal.digits, &mut digits[..keep]);
        &digits[..keep + usize::from(carry)]
    };
    write_decimal(
        out,
        value < 0.0,
        Decimal {
            digits: rounded,
            point: rounded.len() as i32 - fraction_digits,
        },
    )
    .map(as_str)
}

/// ECMAScript `toPrecision`. `None` uses the default decimal format.
pub fn to_precision(
    value: f64,
    precision: Option<i32>,
    out: &mut [u8],
) -> Result<&str, FormatError> {
    let Some(precision) = precision else {
        return to_string(value, out);
    };
    if let Some(text) = special(value) {
        return ascii_result(out, text);
    }
    if !(1..=100).contains(&precision) {
        return Err(FormatError::OutOfRange);
    }

    let mut digits = [0; 100];
    let rounded = rounded_precision(value.abs(), &mut digits[..precision as usize]);
    if rounded.point < -5 || rounded.point > precision {
        write_exponential(out, value < 0.0, rounded).map(as_str)
    } else {
        write_decimal(out, value < 0.0, rounded).map(as_str)
    }
}

/// ECMAScript `toExponential`. `None` uses the shortest round-trip digits.
pub fn to_exponential(
    value: f64,
    fraction_digits: Option<i32>,
    out: &mut [u8],
) -> Result<&str, FormatError> {
    if let Some(text) = special(value) {
        return ascii_result(out, text);
    }
    let mut digits = [0; 101];
    let mut shortest = [0; 24];
    let decimal = match fraction_digits {
        None if value == 0.0 => Decimal {
            digits: b"0",
            point: 1,
        },
        None => shortest_digits(value.abs(), &mut shortest),
        Some(n @ 0..=100) => rounded_precision(value.abs(), &mut digits[..n as usize + 1]),
        Some(_) => return Err(FormatError::OutOfRange),
    };
    write_exponential(out, value < 0.0, decimal).map(as_str)
}

fn rounded_precision(value: f64, out: &mut [u8]) -> Decimal<'_> {
    let mut exact = ExactBuffer::new();
    let decimal = exact.digits(value);
    let carry = round_digits(decimal.digits, out);
    Decimal {
        digits: out,
        point: decimal.point + i32::from(carry),
    }
}
