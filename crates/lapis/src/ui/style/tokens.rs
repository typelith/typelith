//! Packed references never share storage with a StyleProps value.
use super::{StyleProps, table_count};
use std::collections::HashMap;

const COLOR_COUNT: usize = 74;
const CORE_COUNT: usize = 23;
const RADIUS: u8 = COLOR_COUNT as u8;
const SHADOW: u8 = RADIUS + 7;

// Tables begin directly with unsigned RGBA. Extended tables prefix a negative count.
pub(super) type Colors = Vec<[u32; 2]>;
pub(super) fn colors(data: &[f64], at: &mut usize) -> Result<Colors, &'static str> {
    let count = if data.get(*at) == Some(&-(COLOR_COUNT as f64)) {
        *at += 1;
        COLOR_COUNT
    } else { CORE_COUNT };
    let mut colors = vec![[0; 2]; count];
    for pair in &mut colors {
        for c in pair {
            *c = table_count(*data.get(*at).ok_or("short palette")?)? as u32;
            *at += 1;
        }
    }
    Ok(colors)
}

// Scoped rows are indexed by the full generational node handle. This also
// preserves the lexical palette of a parked node when its parent changes.
pub(crate) type PaletteId = i64;
pub(crate) type PaletteTable = HashMap<PaletteId, Palette>;
#[derive(Default)]
pub(crate) struct Palette {
    entries: Vec<(u8, [f64; 2])>,
}
impl Palette {
    pub(crate) fn decode(data: &[f64]) -> Result<Self, &'static str> {
        let (count, data) = match data.split_first() {
            Some((&n, rows)) if n == -(COLOR_COUNT as f64) => (COLOR_COUNT, rows),
            _ => (CORE_COUNT, data),
        };
        if data.len() % 3 != 0 || data.len() > (count + 15) * 3 { return Err("invalid scoped palette"); }
        let mut entries = Vec::new();
        for row in data.as_chunks::<3>().0 {
            let slot = table_count(row[0])?;
            // Rebase scoped radii and shadows after the extended colors.
            let slot = if slot < count { slot } else { COLOR_COUNT + (slot - count) };
            for &n in &row[1..] {
                match u8::try_from(slot).map_err(|_| "invalid palette slot")? {
                    0..RADIUS => { table_count(n)?; }
                    RADIUS..SHADOW if n >= 0. && n <= f32::MAX as f64 => (),
                    SHADOW.. if slot < SHADOW as usize + 8 && table_count(n)? <= 7 && n != 3. => (),
                    _ => return Err("invalid palette slot"),
                }
            }
            entries.push((slot as u8, [row[1], row[2]]));
        }
        Ok(Self { entries })
    }
    pub(crate) fn get(&self, slot: u8, dark: bool) -> Option<f64> {
        self.entries.iter().find(|e| e.0 == slot).map(|e| e.1[usize::from(dark)])
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) enum TokenRef {
    Color { field: u8, slot: u8, alpha: u8 },
    Radius { field: u8, slot: u8 },
    Shadow { slot: u8 },
}
#[derive(Clone, Debug, Default)]
pub(super) struct TokenRange(u32, u8);
impl TokenRange {
    pub(super) fn decode(data: &[f64], at: &mut usize, base: usize, color_count: usize, refs: &mut Vec<TokenRef>) -> Result<Self, &'static str> {
        let n = table_count(*data.get(*at).ok_or("short token range")?)?;
        *at += 1;
        if n > 16 || n > data.len() - *at { return Err("invalid token range"); }
        let start = u32::try_from(base + refs.len()).map_err(|_| "too many tokens")?;
        for &v in &data[*at..*at+n] {
            let code = table_count(v)?;
            let field = (code >> 16) as u8;
            let slot = (code >> 8) as u8;
            let alpha = code as u8;
            refs.push(match code >> 16 {
                0..=9 if (slot as usize) < color_count => TokenRef::Color { field, slot, alpha },
                10..=14 if slot < 7 => TokenRef::Radius { field, slot },
                15 if slot < 8 && slot != 3 => TokenRef::Shadow { slot },
                _ => return Err("invalid token reference"),
            });
        }
        *at += n;
        Ok(Self(start, n as u8))
    }
    pub(super) fn empty(&self) -> bool { self.1 == 0 }
    pub(super) fn resolve(&self, dst: &mut StyleProps, refs: &[TokenRef], colors: &Colors, palette: Option<&Palette>, dark: bool) {
        let value = |slot| palette.and_then(|p| p.get(slot, dark));
        let start = self.0 as usize;
        for &token in &refs[start..start+self.1 as usize] {
            match token {
                TokenRef::Color { field, slot, alpha } => {
                    let src = value(slot).map_or(colors[slot as usize][usize::from(dark)], |v| v as u32);
                    let rgba = (src & !255) | (((src & 255) * u32::from(alpha) + 127) / 255);
                    *match field {
                        0 => &mut dst.bg, 1 => &mut dst.color, 2 => &mut dst.border_color,
                        3 => &mut dst.outline_color, 4 => &mut dst.ring_color, 5 => &mut dst.ring_offset_color,
                        6 => &mut dst.caret_color, 7 => &mut dst.text_decoration_color,
                        8 => &mut dst.fill, _ => &mut dst.stroke,
                    } = rgba;
                }
                TokenRef::Radius { field, slot } => if let Some(px) = value(RADIUS + slot) {
                    if field == 10 { dst.radius = px; } else { *super::corner_mut(dst, u32::from(field-11)) = px as f32; }
                },
                TokenRef::Shadow { slot } => if let Some(id) = value(SHADOW + slot) { dst.shadow = id as u8; },
            }
        }
    }
}
