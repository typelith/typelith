//! Shared UI/compositor font metrics; outlines stay in fontdata/atlas.
#![forbid(unsafe_code)]
pub use crate::atlas::{advance, bold_offset, glyph_of, is_placeholder, GLYPH_NARROW, GLYPH_WIDE, GLYPH_ZERO};
use crate::fontdata::{ASCENT, DESCENT, UNITS_PER_EM};
/// Shear of synthetic italic (x += OBLIQUE × y): the embedded fonts have no italic face; 1/4 shear as browsers (Skia fake italic), same advance.
pub const OBLIQUE: f64 = 0.25;
/// Text decoration metrics (em; actual values of Liberation Sans 2.x: post.underlinePosition −67 / underlineThickness 150,
/// OS/2.yStrikeoutPosition 530 / yStrikeoutSize 102, unitsPerEm 2048): distance from the baseline to the line's top (positive down) and thickness.
/// The underline top follows the browser algorithm (Skia + FreeType): −underlinePosition.
pub const UNDERLINE_TOP: f64 = 67.0 / 2048.0;
pub const UNDERLINE_THICKNESS: f64 = 150.0 / 2048.0;
pub const STRIKEOUT_TOP: f64 = -530.0 / 2048.0;
pub const STRIKEOUT_THICKNESS: f64 = 102.0 / 2048.0;
pub fn ascent(size: f64) -> f64 {
    ASCENT as f64 * size / UNITS_PER_EM as f64
}
pub fn descent(size: f64) -> f64 {
    -(DESCENT as f64) * size / UNITS_PER_EM as f64
}
/// The monospace lith-mono (Liberation Mono 2.x): outlines registered on demand (fonts.rs); UI worker measurement uses only these constants (font units, unitsPerEm 2048 as lith-sans):
/// one advance for every ASCII glyph, hhea ascent / descent, decoration metrics (post.underlinePosition −393 / underlineThickness 84,
/// OS/2.yStrikeoutPosition 530 / yStrikeoutSize 102).
pub const MONO_ADVANCE: u16 = 1229;
pub const MONO_ASCENT: i16 = 1705;
pub const MONO_DESCENT: i16 = -615;
pub const MONO_UNDERLINE_TOP: f64 = 393.0 / 2048.0;
pub const MONO_UNDERLINE_THICKNESS: f64 = 84.0 / 2048.0;
/// Face (embedded fonts): 0 = lith-sans, 1 = lith-mono.
pub const FACE_SANS: u32 = 0;
pub const FACE_MONO: u32 = 1;
/// Advance of placeholders (non-ASCII, atlas.rs) is independent of face: full width 1 em, zero width 0; the narrow box is as wide as other characters in lith-mono.
pub fn face_advance(face: u32, glyph: u32, size: f64) -> f64 {
    if face == FACE_MONO && glyph != GLYPH_WIDE && glyph != GLYPH_ZERO {
        MONO_ADVANCE as f64 * size / UNITS_PER_EM as f64
    } else {
        advance(glyph, size)
    }
}
pub fn face_ascent(face: u32, size: f64) -> f64 {
    if face == FACE_MONO {
        MONO_ASCENT as f64 * size / UNITS_PER_EM as f64
    } else {
        ascent(size)
    }
}
pub fn face_descent(face: u32, size: f64) -> f64 {
    if face == FACE_MONO {
        -(MONO_DESCENT as f64) * size / UNITS_PER_EM as f64
    } else {
        descent(size)
    }
}
