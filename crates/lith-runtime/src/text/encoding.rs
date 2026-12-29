//! UTF-16 and WTF-8 preserve lone surrogates as JavaScript string code units.

/// An ill-formed UTF-8 sequence starts at this byte offset.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InvalidUtf8(pub usize);

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DecodeError {
    InvalidUtf8(InvalidUtf8),
    OutputTooSmall,
}

#[inline]
pub fn is_ascii_bytes(bytes: &[u8]) -> bool {
    bytes.is_ascii()
}

#[inline]
pub fn is_ascii_units(units: &[u16]) -> bool {
    units.iter().all(|&unit| unit < 0x80)
}

#[inline]
fn surrogate_pair(high: u16, low: u16) -> Option<u32> {
    if (0xd800..=0xdbff).contains(&high) && (0xdc00..=0xdfff).contains(&low) {
        Some(0x10000 + (u32::from(high - 0xd800) << 10) + u32::from(low - 0xdc00))
    } else {
        None
    }
}

/// Reads the code point starting at a UTF-16 code unit index, and its width in units.
#[inline]
pub fn code_point_at(units: &[u16], index: usize) -> Option<(u32, usize)> {
    let tail = units.get(index..)?;
    let &first = tail.first()?;
    if let Some(&second) = tail.get(1) {
        if let Some(point) = surrogate_pair(first, second) {
            return Some((point, 2));
        }
    }
    Some((u32::from(first), 1))
}

/// Reads the code point ending just before a UTF-16 code unit index, and its width in units.
#[inline]
pub fn code_point_before(units: &[u16], index: usize) -> Option<(u32, usize)> {
    match units.get(..index)? {
        [.., high, low] => {
            Some(surrogate_pair(*high, *low).map_or((u32::from(*low), 1), |cp| (cp, 2)))
        }
        [unit] => Some((u32::from(*unit), 1)),
        [] => None,
    }
}

/// Reads the first code point and its byte width, allowing three-byte surrogate
/// encodings. Returns `None` for empty input or an ill-formed sequence.
#[inline]
pub fn read_utf8(bytes: &[u8]) -> Option<(u32, usize)> {
    let &first = bytes.first()?;
    let (width, mask, minimum) = match first {
        0x00..=0x7f => return Some((u32::from(first), 1)),
        0xc2..=0xdf => (2, 0x1f, 0x80),
        0xe0..=0xef => (3, 0x0f, 0x800),
        0xf0..=0xf4 => (4, 0x07, 0x10000),
        _ => return None,
    };
    let mut cp = u32::from(first & mask);
    for &byte in bytes.get(1..width)? {
        if byte & 0xc0 != 0x80 {
            return None;
        }
        cp = (cp << 6) | u32::from(byte & 0x3f);
    }
    (minimum..=0x10ffff).contains(&cp).then_some((cp, width))
}

pub fn utf16_len(bytes: &[u8]) -> Result<usize, InvalidUtf8> {
    let mut at = 0;
    let mut len = 0;
    while at < bytes.len() {
        let (cp, width) = read_utf8(&bytes[at..]).ok_or(InvalidUtf8(at))?;
        len += if cp < 0x10000 { 1 } else { 2 };
        at += width;
    }
    Ok(len)
}

/// Decodes UTF-8 with surrogate code points allowed. On error, a prefix of
/// complete code points may already have been written.
pub fn utf8_to_utf16(bytes: &[u8], out: &mut [u16]) -> Result<usize, DecodeError> {
    let mut at = 0;
    let mut len = 0;
    while at < bytes.len() {
        let (cp, width) =
            read_utf8(&bytes[at..]).ok_or(DecodeError::InvalidUtf8(InvalidUtf8(at)))?;
        if cp < 0x10000 {
            *out.get_mut(len).ok_or(DecodeError::OutputTooSmall)? = cp as u16;
            len += 1;
        } else {
            let pair = out
                .get_mut(len..len + 2)
                .ok_or(DecodeError::OutputTooSmall)?;
            let cp = cp - 0x10000;
            pair[0] = 0xd800 + (cp >> 10) as u16;
            pair[1] = 0xdc00 + (cp & 0x3ff) as u16;
            len += 2;
        }
        at += width;
    }
    Ok(len)
}

#[inline]
fn utf8_width(cp: u32) -> usize {
    match cp {
        0..=0x7f => 1,
        0x80..=0x7ff => 2,
        0x800..=0xffff => 3,
        _ => 4,
    }
}

/// The UTF-8 length of `units`, a lone surrogate counting as U+FFFD (3 bytes): every
/// unit by its own width (a surrogate as 3, vectorized), then 2 less for each high surrogate followed by a low one
/// (only when there is a high surrogate at all).
pub fn utf8_len(units: &[u16]) -> usize {
    let mut len = 0usize;
    let mut high = 0usize;
    for &u in units {
        len += 1 + usize::from(u >= 0x80) + usize::from(u >= 0x800);
        high += usize::from(u & 0xfc00 == 0xd800);
    }
    if high != 0 {
        for w in units.windows(2) {
            if w[0] & 0xfc00 == 0xd800 && w[1] & 0xfc00 == 0xdc00 {
                len -= 2;
            }
        }
    }
    len
}

/// Encodes UTF-16 as WTF-8. Returns `None` if the destination is too small,
/// in which case a prefix of complete code points may have been written.
pub fn utf16_to_utf8(units: &[u16], out: &mut [u8]) -> Option<usize> {
    let mut at = 0;
    let mut len = 0;
    while let Some((cp, width)) = code_point_at(units, at) {
        let bytes = utf8_width(cp);
        let target = out.get_mut(len..len + bytes)?;
        let mut tail = cp;
        for byte in target[1..].iter_mut().rev() {
            *byte = 0x80 | (tail & 0x3f) as u8;
            tail >>= 6;
        }
        let lead = [0, 0, 0xc0, 0xe0, 0xf0][bytes];
        target[0] = lead | tail as u8;
        len += bytes;
        at += width;
    }
    Some(len)
}

#[cfg(test)]
mod tests;
