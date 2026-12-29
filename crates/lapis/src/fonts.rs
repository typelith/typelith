//! Embedded fonts registered on demand: the monospace lith-mono (ASCII outlines of Liberation Mono 2.x) is not compiled into lapis. For programs that use font-mono,
//! lapis-compiler registers it in a style module (`fonts(data)`, like registerIcons for icons). The data is one base64 line from `tools/lapis/gen-ui-font.mjs --mono`.
//! UI worker measurement uses only the constants in text_resources (advance, ascent, descent); parsing here checks the data against them. The compositor holds a read-only Arc.
#![forbid(unsafe_code)]
use crate::text_resources::{MONO_ADVANCE, MONO_ASCENT, MONO_DESCENT};
use std::sync::Arc;

/// Tables of the polyline outlines (as FIRST_CONTOUR / CONTOUR_ENDS / POINTS / BOUNDS in fontdata.rs).
#[derive(Debug, PartialEq)]
pub struct FontData {
    pub first_contour: Vec<u16>,
    pub contour_ends: Vec<u16>,
    pub points: Vec<i16>,
    pub bounds: Vec<i16>,
}

#[derive(Default)]
pub struct Fonts {
    mono: Option<Arc<FontData>>,
}

impl Fonts {
    #[cfg_attr(not(feature = "rt"), allow(dead_code))]
    pub(crate) fn mono(&self) -> Option<Arc<FontData>> {
        self.mono.clone()
    }
    /// Register lith-mono (UTF-16 base64 text, may have `#` comment lines). Once only.
    pub fn register_units(&mut self, units: &[u16]) -> Result<Arc<FontData>, &'static str> {
        if self.mono.is_some() {
            return Err("lapis: registerFont called twice");
        }
        let data = Arc::new(parse(units)?);
        self.mono = Some(data.clone());
        Ok(data)
    }
}

fn base64(units: &[u16]) -> Result<Vec<u8>, &'static str> {
    let mut out = Vec::with_capacity(units.len() / 4 * 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    let mut comment = false;
    let mut line_start = true;
    for &u in units {
        if line_start && u == b'#' as u16 {
            comment = true;
        }
        line_start = u == b'\n' as u16;
        if comment {
            if line_start {
                comment = false;
            }
            continue;
        }
        let v = match u {
            0x41..=0x5a => u - 0x41,
            0x61..=0x7a => u - 0x61 + 26,
            0x30..=0x39 => u - 0x30 + 52,
            0x2b => 62,
            0x2f => 63,
            0x3d | 0x0a | 0x0d => continue,
            _ => return Err("lapis: registerFont: not base64"),
        } as u32;
        acc = acc << 6 | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

/// Parse and check: table lengths, contour and point indices monotonic and in range, advance and metrics equal to the UI worker's constants.
pub fn parse(units: &[u16]) -> Result<FontData, &'static str> {
    const BAD: &str = "lapis: registerFont: malformed font data";
    let bytes = base64(units)?;
    if bytes.len() % 2 != 0 {
        return Err(BAD);
    }
    let words: Vec<u16> = bytes.as_chunks::<2>().0.iter().map(|b| u16::from_le_bytes(*b)).collect();
    let Some(head) = words.get(..7) else { return Err(BAD) };
    let (glyphs, contours, points) = (head[0] as usize, head[1] as usize, head[2] as usize);
    if glyphs != crate::fontdata::GLYPH_COUNT as usize
        || head[3] as i32 != crate::fontdata::UNITS_PER_EM
        || head[4] != MONO_ADVANCE
        || head[5] as i16 != MONO_ASCENT
        || head[6] as i16 != MONO_DESCENT
    {
        return Err("lapis: registerFont: not the lith-mono this build measures with");
    }
    let need = 7 + (glyphs + 1) + contours + points * 2 + glyphs * 4;
    if words.len() != need {
        return Err(BAD);
    }
    let mut at = 7;
    let mut take = |n: usize| {
        let s = &words[at..at + n];
        at += n;
        s
    };
    let first_contour = take(glyphs + 1).to_vec();
    let contour_ends = take(contours).to_vec();
    let points_v: Vec<i16> = take(points * 2).iter().map(|&w| w as i16).collect();
    let bounds: Vec<i16> = take(glyphs * 4).iter().map(|&w| w as i16).collect();
    if first_contour[0] != 0
        || first_contour.windows(2).any(|w| w[0] > w[1])
        || *first_contour.last().unwrap() as usize != contours
        || contour_ends.windows(2).any(|w| w[0] > w[1])
        || contour_ends.last().copied().unwrap_or(0) as usize != points
    {
        return Err(BAD);
    }
    // Ends are exclusive. The atlas sizes its scan buffer from the box,
    // then draws every point in the glyph into that buffer.
    let point_at = |c: u16| if c == 0 { 0 } else { contour_ends[c as usize - 1] as usize * 2 };
    for (cs, b) in first_contour.windows(2).zip(bounds.as_chunks::<4>().0) {
        let xy = &points_v[point_at(cs[0])..point_at(cs[1])];
        if b[0] > b[2] || b[1] > b[3]
            || xy.as_chunks::<2>().0.iter().any(|p| !(b[0]..=b[2]).contains(&p[0]) || !(b[1]..=b[3]).contains(&p[1]))
        {
            return Err(BAD);
        }
    }
    Ok(FontData { first_contour, contour_ends, points: points_v, bounds })
}

#[cfg(test)]
mod tests {
    use super::*;
    const DATA: &str = include_str!("../data/lith-mono.txt");
    #[test]
    fn lith_mono_parses_and_checks_its_metrics() {
        let units: Vec<u16> = DATA.encode_utf16().collect();
        let f = parse(&units).unwrap();
        assert_eq!(f.first_contour.len(), 96);
        assert_eq!(f.bounds.len(), 95 * 4);
        // 'l' (code point 108) has contours, space has none.
        let g = (108 - 32) as usize;
        assert!(f.first_contour[g + 1] > f.first_contour[g]);
        assert_eq!(f.first_contour[1], f.first_contour[0]);
        let mut fonts = Fonts::default();
        assert!(fonts.register_units(&units).is_ok());
        assert_eq!(fonts.register_units(&units).unwrap_err(), "lapis: registerFont called twice");
        // Bad data: truncated, not base64, metric mismatch.
        assert!(parse(&units[..units.len() - 8]).is_err());
        assert!(parse(&"@@@@".encode_utf16().collect::<Vec<_>>()).is_err());
        let mut other = base64(&units).unwrap();
        other[8] ^= 1; // advance
        assert_eq!(parse(&encode(&other)).unwrap_err(), "lapis: registerFont: not the lith-mono this build measures with");
    }

    fn encode(other: &[u8]) -> Vec<u16> {
        let text: String = {
            const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            let mut s = String::new();
            for c in other.chunks(3) {
                let n = c.len();
                let v = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
                for k in 0..4 {
                    s.push(if k <= n { T[(v >> (18 - 6 * k)) as usize & 63] as char } else { '=' });
                }
            }
            s
        };
        text.encode_utf16().collect()
    }

    #[test]
    fn lp20_font_bounds_enclose_contour_points() {
        let mut bytes = base64(&DATA.encode_utf16().collect::<Vec<_>>()).unwrap();
        let mut fonts = Fonts::default();
        let bounds = bytes.len() - crate::fontdata::GLYPH_COUNT as usize * 8;
        let x_min = bounds + 8; // '!'
        for x in [i16::MAX, i16::from_le_bytes([bytes[x_min], bytes[x_min + 1]]) + 1] {
            bytes[x_min..x_min + 2].copy_from_slice(&x.to_le_bytes());
            assert_eq!(fonts.register_units(&encode(&bytes)).unwrap_err().to_string(), "lapis: registerFont: malformed font data");
            assert!(fonts.mono().is_none());
        }
        fonts.register_units(&DATA.encode_utf16().collect::<Vec<_>>()).unwrap();
    }
}
