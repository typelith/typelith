//! Unicode default casing using the same tables as the legacy runtime.

use super::encoding::{code_point_at, code_point_before};

#[path = "tables.rs"]
mod tables;
use tables::*;

struct Mapping {
    points: &'static [u32],
    offsets: &'static [u16],
    lengths: &'static [u8],
    units: &'static [u16],
}

impl Mapping {
    fn lookup(&self, cp: u32) -> Option<&'static [u16]> {
        let at = self.points.binary_search(&cp).ok()?;
        let offset = self.offsets[at] as usize;
        Some(&self.units[offset..offset + self.lengths[at] as usize])
    }
}

const UPPER: Mapping = Mapping {
    points: UPPER_CP,
    offsets: UPPER_OFF,
    lengths: UPPER_LEN,
    units: UPPER_POOL,
};
const LOWER: Mapping = Mapping {
    points: LOWER_CP,
    offsets: LOWER_OFF,
    lengths: LOWER_LEN,
    units: LOWER_POOL,
};

fn in_ranges(ranges: &[u32], cp: u32) -> bool {
    let ranges = ranges.as_chunks::<2>().0;
    let i = ranges.partition_point(|&[_, hi]| hi < cp);
    ranges.get(i).is_some_and(|&[lo, _]| lo <= cp)
}

fn final_sigma(input: &[u16], mut before: usize, mut after: usize) -> bool {
    // U+03A3 becomes final sigma only after a cased character and before a
    // non-cased character or the end. Skip Case_Ignorable in both directions.
    while let Some((cp, width)) = code_point_before(input, before) {
        if !in_ranges(CASE_IGNORABLE, cp) {
            if !in_ranges(CASED, cp) {
                return false;
            }
            while let Some((cp, width)) = code_point_at(input, after) {
                if !in_ranges(CASE_IGNORABLE, cp) {
                    return !in_ranges(CASED, cp);
                }
                after += width;
            }
            return true;
        }
        before -= width;
    }
    false
}

fn map_units(input: &[u16], upper: bool, mut emit: impl FnMut(&[u16]) -> Option<()>) -> Option<()> {
    let table = if upper { UPPER } else { LOWER };
    let mut at = 0;
    while let Some((cp, width)) = code_point_at(input, at) {
        let end = at + width;
        if cp < 0x80 {
            let byte = cp as u8;
            let mapped = if upper {
                byte.to_ascii_uppercase()
            } else {
                byte.to_ascii_lowercase()
            };
            emit(&[u16::from(mapped)])?;
        } else if !upper && cp == 0x03a3 && final_sigma(input, at, end) {
            emit(&[0x03c2])?;
        } else {
            emit(table.lookup(cp).unwrap_or(&input[at..end]))?;
        }
        at = end;
    }
    Some(())
}

/// The number of UTF-16 code units needed to uppercase the input.
pub fn upper_len(input: &[u16]) -> usize {
    mapped_len(input, true)
}

/// The number of UTF-16 code units needed to lowercase the input.
pub fn lower_len(input: &[u16]) -> usize {
    mapped_len(input, false)
}

fn mapped_len(input: &[u16], upper: bool) -> usize {
    let mut len = 0;
    map_units(input, upper, |units| {
        len += units.len();
        Some(())
    });
    len
}

/// Writes the uppercase mapping. If the buffer is too small, returns `None`
/// after writing the mappings of any complete code points that fit.
pub fn to_upper(input: &[u16], out: &mut [u16]) -> Option<usize> {
    convert(input, out, true)
}

/// Writes the lowercase mapping with the same buffer contract as `to_upper`.
pub fn to_lower(input: &[u16], out: &mut [u16]) -> Option<usize> {
    convert(input, out, false)
}

fn convert(input: &[u16], out: &mut [u16], upper: bool) -> Option<usize> {
    let mut len = 0;
    map_units(input, upper, |units| {
        let end = len + units.len();
        out.get_mut(len..end)?.copy_from_slice(units);
        len = end;
        Some(())
    })?;
    Some(len)
}

#[cfg(test)]
mod tests;
