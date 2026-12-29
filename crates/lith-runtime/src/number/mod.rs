//! Allocation-free number conversion. Formats produce ASCII in caller-provided
//! slices, and parsers accept UTF-8 (including ASCII) or UTF-16 input.

mod decimal;
mod format;
pub(crate) use format::unsigned_digits;
mod parse;
mod radix;

pub use format::{to_exponential, to_fixed, to_precision, to_string, to_string_ascii, FormatError};
pub use parse::{from_string, parse_float, parse_int, NumberText};
pub use radix::to_string_radix;

/// Space for any number format. Binary is longest: a sign, "0.", and
/// at most 1074 fractional digits.
pub const MAX_FORMAT_LEN: usize = 1077;

/// Space for base-10 `Number::toString`: a sign, "0.", five zeros and at most
/// 17 significant digits ("-0.000001234567890123456" is 25 bytes).
pub const MAX_SHORTEST_LEN: usize = 32;

/// Space for `toFixed`, `toPrecision` and `toExponential` with up to 100
/// digits. The longest is `toFixed(100)` just below 1e21: a sign, 21 integer
/// digits, the point and 100 fraction digits (123 bytes).
pub const MAX_DIGITS_LEN: usize = 128;

#[cfg(test)]
mod tests;
