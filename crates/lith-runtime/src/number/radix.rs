//! V8-style radix formatting, as in packages/std/src/numbers/numconv.ts.

use super::format::{ascii_result, special, to_string, FormatError};
use super::parse::digit_value;

const RADIX_DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";

pub fn to_string_radix(value: f64, radix: i32, out: &mut [u8]) -> Result<&str, FormatError> {
    if !(2..=36).contains(&radix) {
        return Err(FormatError::OutOfRange);
    }
    if radix == 10 {
        return to_string(value, out);
    }
    if let Some(text) = special(value) {
        return ascii_result(out, text);
    }
    if value == 0.0 {
        return ascii_result(out, b"0");
    }

    const MID: usize = 1100;
    let mut buffer = [0; 2 * MID];
    let mut left = MID;
    let mut right = MID;
    let base = f64::from(radix);
    let x = value.abs();
    let mut integer = libm::floor(x);
    let mut fraction = x - integer;
    let next = f64::from_bits(x.to_bits() + 1);
    let mut delta = (0.5 * (next - x)).max(f64::from_bits(1));

    if fraction >= delta {
        buffer[right] = b'.';
        right += 1;
        loop {
            fraction *= base;
            delta *= base;
            let digit = fraction as usize;
            buffer[right] = RADIX_DIGITS[digit];
            right += 1;
            fraction -= digit as f64;
            let round_up = fraction > 0.5 || (fraction == 0.5 && digit & 1 == 1);
            if round_up && fraction + delta > 1.0 {
                // Carry into the previous digit, dropping trailing radix-1 digits.
                loop {
                    right -= 1;
                    if right == MID {
                        integer += 1.0;
                        break;
                    }
                    let previous = digit_value(u32::from(buffer[right]));
                    if previous + 1 < radix as u32 {
                        buffer[right] = RADIX_DIGITS[(previous + 1) as usize];
                        right += 1;
                        break;
                    }
                }
                break;
            }
            if fraction < delta {
                break;
            }
        }
    }

    // Digits below the precision of the double are written as zeros.
    while ((integer / base).to_bits() >> 52) > 1075 {
        integer /= base;
        left -= 1;
        buffer[left] = b'0';
    }
    loop {
        let remainder = libm::fmod(integer, base);
        left -= 1;
        buffer[left] = RADIX_DIGITS[remainder as usize];
        integer = (integer - remainder) / base;
        if integer <= 0.0 {
            break;
        }
    }
    if value < 0.0 {
        left -= 1;
        buffer[left] = b'-';
    }
    ascii_result(out, &buffer[left..right])
}
