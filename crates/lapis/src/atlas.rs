//! Mono atlas: coverage of glyphs and icons.
//!
//! - Glyphs: polyline outlines of the embedded font lith-sans (fontdata.rs), rasterized to coverage on demand (signed area accumulation, as font-rs), cached by (glyph, size × 4).
//! - Icons: Lucide paths (data from UploadIcons) flattened to polylines, distance to segments → coverage (union of capsules), cached by (icon, side × 4), top bit of the key is 1.
//! - The atlas is 1024×1024 u8 with shelf packing; the cache is an open-addressed table of 8192 entries. When full it is cleared and refilled; before that the compositor hands the draw list to the backend
//!   (atlas_reset), so what was drawn earlier in the frame is unaffected.
//! Only integer and IEEE arithmetic and sqrt (no libm), bit-identical across platforms.

use crate::fontdata::{ADVANCES, BOUNDS, CONTOUR_ENDS, FIRST_CODE, FIRST_CONTOUR, GLYPH_COUNT, POINTS, UNITS_PER_EM};
use crate::num::{fmax, fmin, max32, min32, sat};

pub const ATLAS: i32 = 1024;
const SLOTS: u32 = 8192;
pub const ICON_KEY: u32 = 0x80000000;
/// Atlas key bit of synthetic italic glyphs: the glyph key is (size_key << 8) | (glyph + 1) and size_key is at most 4096, so bit 30 is free.
pub const OBLIQUE_KEY: u32 = 0x40000000;
/// The icon key is ICON_KEY | (size_key << 16) | (icon + 1)
pub const MAX_ICON_SIZE_KEY: u32 = 2048;
pub const MAX_ICONS: usize = 65535;

#[derive(Clone, Copy, Default, Debug)]
pub struct Entry {
    pub key: u32,
    pub x: u16,
    pub y: u16,
    pub w: u16,
    pub h: u16,
    pub left: i16,
    pub top: i16,
}

pub struct Atlas {
    pub pixels: Vec<u8>, // ATLAS × ATLAS
    table: Vec<Entry>,
    used: u32,
    shelf_y: i32,
    shelf_h: i32,
    shelf_x: i32,
    acc: Vec<f64>,
    icons: Icons,
    /// lith-mono, registered on demand: glyph numbers GLYPH_COUNT.. are its glyphs; without it the same lith-sans glyph is used.
    mono: Option<std::sync::Arc<crate::fonts::FontData>>,
    pub rasterized: u32,
    /// Glyph atlas generation.
    pub gen: u32,
    reset_gen: u32,
    dirty_rects: Vec<[u16; 4]>,
    /// Atlas of color glyphs (emoji), used by the GPU backend.
    #[cfg(lapis_text)]
    pub color: ColorAtlas,
}

/// Color atlas: premultiplied BGRA8 of COLOR_ATLAS² (same format as the GPU backend's Poly atlas), shelf packing, key → block; cleared when full.
pub const COLOR_ATLAS: i32 = 1024;

#[cfg(lapis_text)]
#[derive(Clone, Copy, Default)]
pub struct ColorEntry {
    pub x: u16,
    pub y: u16,
    pub w: u16,
    pub h: u16,
    pub left: i16,
    pub top: i16,
}

#[cfg(lapis_text)]
pub struct ColorAtlas {
    pub pixels: Vec<u8>,
    pub map: std::collections::HashMap<(u32, u32, u32), ColorEntry>,
    shelf_x: i32,
    shelf_y: i32,
    shelf_h: i32,
    /// Incremented when the content changes (the GPU backend re-uploads on it).
    pub gen: u32,
    reset_gen: u32,
    dirty_rects: Vec<[u16; 4]>,
}

#[cfg(lapis_text)]
impl ColorAtlas {
    pub fn new() -> Self {
        ColorAtlas {
            pixels: vec![0u8; (COLOR_ATLAS * COLOR_ATLAS * 4) as usize],
            map: std::collections::HashMap::new(),
            shelf_x: 0,
            shelf_y: 0,
            shelf_h: 0,
            gen: 0,
            reset_gen: 0,
            dirty_rects: Vec::new(),
        }
    }

    pub fn reset(&mut self) {
        self.map.clear();
        self.shelf_x = 0;
        self.shelf_y = 0;
        self.shelf_h = 0;
        self.dirty_rects.clear();
        self.reset_gen = self.reset_gen.wrapping_add(1);
        self.gen = self.gen.wrapping_add(1);
    }

    pub fn dirty_since(&self, reset_gen: u32, cursor: usize) -> (u32, usize, &[[u16; 4]]) {
        let start = if reset_gen == self.reset_gen {
            cursor.min(self.dirty_rects.len())
        } else {
            0
        };
        (self.reset_gen, self.dirty_rects.len(), &self.dirty_rects[start..])
    }

    /// Put one block of premultiplied RGBA (top to bottom, w × h × 4), stored as BGRA. left / top are offsets from the pen position and baseline (y down positive). None when it does not fit (nothing written).
    pub fn put(&mut self, key: (u32, u32, u32), w: i32, h: i32, left: i32, top: i32, rgba: &[u8]) -> Option<ColorEntry> {
        if w <= 0 || h <= 0 || w > COLOR_ATLAS || h > COLOR_ATLAS || rgba.len() < (w * h * 4) as usize {
            let e = ColorEntry::default();
            self.map.insert(key, e);
            return Some(e);
        }
        if self.shelf_x + w > COLOR_ATLAS {
            self.shelf_y += self.shelf_h;
            self.shelf_x = 0;
            self.shelf_h = 0;
        }
        if self.shelf_y + h > COLOR_ATLAS {
            return None;
        }
        let (ax, ay) = (self.shelf_x, self.shelf_y);
        self.shelf_x += w;
        self.shelf_h = self.shelf_h.max(h);
        for y in 0..h {
            for x in 0..w {
                let s = ((y * w + x) * 4) as usize;
                let d = (((ay + y) * COLOR_ATLAS + ax + x) * 4) as usize;
                self.pixels[d] = rgba[s + 2];
                self.pixels[d + 1] = rgba[s + 1];
                self.pixels[d + 2] = rgba[s];
                self.pixels[d + 3] = rgba[s + 3];
            }
        }
        let e = ColorEntry { x: ax as u16, y: ay as u16, w: w as u16, h: h as u16, left: left as i16, top: top as i16 };
        self.map.insert(key, e);
        self.dirty_rects.push([ax as u16, ay as u16, w as u16, h as u16]);
        self.gen = self.gen.wrapping_add(1);
        Some(e)
    }
}

#[cfg(lapis_text)]
impl Default for ColorAtlas {
    fn default() -> Self {
        Self::new()
    }
}

// ───────── Placeholder glyphs for non-ASCII (test baseline of the reference renderer) ─────────
//
// lith-sans has only ASCII 32..126. Other code points get a placeholder glyph by Unicode East Asian Width (UAX #11), so that the layout width of
// text with CJK is close to a real font:
// - full-width box GLYPH_WIDE: code points with East_Asian_Width W / F (ideographs, kana, hangul, full-width punctuation and letters, symbols with default emoji presentation), advance 1 em;
// - narrow box GLYPH_NARROW: other non-ASCII (Latin extensions, Greek, Cyrillic, symbols …), advance as `?` (so existing golden layouts of these do not change);
// - zero width GLYPH_ZERO: combining marks, zero-width characters, variation selectors, the low half of a surrogate pair (width counted on the high half, as platform backends do), advance 0, not drawn.
// Control characters (< 0x20, 0x7f) remain `?`. Measurement is per UTF-16 code unit: a high surrogate is classified by its block of 1024 code points (the width of most characters there).
// Glyph numbers come after lith-sans (0..GLYPH_COUNT) and lith-mono (GLYPH_COUNT..2 × GLYPH_COUNT); glyph + 1 in the atlas key still fits in 8 bits;
// both faces draw the same box. Outlines are integer polylines through the same rasterizer (integer and IEEE arithmetic only), bit-identical across platforms.
pub const GLYPH_WIDE: u32 = 2 * GLYPH_COUNT;
pub const GLYPH_NARROW: u32 = 2 * GLYPH_COUNT + 1;
pub const GLYPH_ZERO: u32 = 2 * GLYPH_COUNT + 2;
const _: () = assert!(GLYPH_ZERO + 1 < 256, "atlas glyph keys keep glyph + 1 in 8 bits");

/// Whether it is a placeholder glyph (not offset by face: lith-mono and lith-sans draw the same one).
pub fn is_placeholder(glyph: u32) -> bool {
    (GLYPH_WIDE..=GLYPH_ZERO).contains(&glyph)
}

/// Advance of the narrow box: as `?`.
const NARROW_ADVANCE: u16 = ADVANCES[(63 - FIRST_CODE) as usize];

/// Box polylines (font units, y up): [full-width outer, full-width inner, narrow outer, narrow inner]; outer clockwise, inner counterclockwise (cut out).
/// Full width: 1/16 em margin left and right in a 1 em advance, vertically −1/16 em .. 7/8 em (close to the CJK face box). Narrow: 1/16 .. 1/2 em in the `?` advance (0.556 em),
/// 11/16 em high (about cap height). Stroke width 1/16 em; all coordinates are multiples of 1/16 em, so edges fall on whole pixels at 16 px.
const BOX_POINTS: [i16; 32] = [
    128, -128, 128, 1792, 1920, 1792, 1920, -128, //
    256, 0, 1792, 0, 1792, 1664, 256, 1664, //
    128, 0, 128, 1408, 1024, 1408, 1024, 0, //
    256, 128, 896, 128, 896, 1280, 256, 1280,
];
const BOX_CONTOUR_ENDS: [u16; 4] = [4, 8, 12, 16];
const BOX_FIRST_CONTOUR: [u16; 3] = [0, 2, 4];
const BOX_BOUNDS: [i16; 8] = [128, -128, 1920, 1792, 128, 0, 1024, 1408];

/// BMP ranges with East_Asian_Width W or F (approximation of Unicode 16 EastAsianWidth.txt with adjacent ranges merged; covers what UI text commonly has).
const WIDE: &[(u32, u32)] = &[
    (0x1100, 0x115f),
    (0x231a, 0x231b),
    (0x2329, 0x232a),
    (0x23e9, 0x23ec),
    (0x23f0, 0x23f0),
    (0x23f3, 0x23f3),
    (0x25fd, 0x25fe),
    (0x2614, 0x2615),
    (0x2648, 0x2653),
    (0x267f, 0x267f),
    (0x2693, 0x2693),
    (0x26a1, 0x26a1),
    (0x26aa, 0x26ab),
    (0x26bd, 0x26be),
    (0x26c4, 0x26c5),
    (0x26ce, 0x26ce),
    (0x26d4, 0x26d4),
    (0x26ea, 0x26ea),
    (0x26f2, 0x26f3),
    (0x26f5, 0x26f5),
    (0x26fa, 0x26fa),
    (0x26fd, 0x26fd),
    (0x2705, 0x2705),
    (0x270a, 0x270b),
    (0x2728, 0x2728),
    (0x274c, 0x274c),
    (0x274e, 0x274e),
    (0x2753, 0x2755),
    (0x2757, 0x2757),
    (0x2795, 0x2797),
    (0x27b0, 0x27b0),
    (0x27bf, 0x27bf),
    (0x2b1b, 0x2b1c),
    (0x2b50, 0x2b50),
    (0x2b55, 0x2b55),
    (0x2e80, 0x303e),
    (0x3041, 0x33ff),
    (0x3400, 0x4dbf),
    (0x4e00, 0xa4cf),
    (0xa960, 0xa97f),
    (0xac00, 0xd7a3),
    (0xf900, 0xfaff),
    (0xfe10, 0xfe19),
    (0xfe30, 0xfe6f),
    (0xff00, 0xff60),
    (0xffe0, 0xffe6),
];

/// BMP ranges of width 0: combining marks, zero-width characters and direction controls, variation selectors, BOM.
const ZERO: &[(u32, u32)] = &[
    (0x0300, 0x036f),
    (0x0483, 0x0489),
    (0x0591, 0x05bd),
    (0x0610, 0x061a),
    (0x064b, 0x065f),
    (0x0670, 0x0670),
    (0x06d6, 0x06dc),
    (0x06df, 0x06e4),
    (0x06e7, 0x06e8),
    (0x06ea, 0x06ed),
    (0x1ab0, 0x1aff),
    (0x1dc0, 0x1dff),
    (0x200b, 0x200f),
    (0x202a, 0x202e),
    (0x2060, 0x2064),
    (0x20d0, 0x20ff),
    (0x302a, 0x302f),
    (0x3099, 0x309a),
    (0xfe00, 0xfe0f),
    (0xfe20, 0xfe2f),
    (0xfeff, 0xfeff),
];

fn in_ranges(t: &[(u32, u32)], cp: u32) -> bool {
    let i = t.partition_point(|&(a, _)| a <= cp);
    i > 0 && cp <= t[i - 1].1
}

/// Whether a supplementary code point is full width: ideograph extensions (planes 2 and 3), Tangut, kana supplement, emoji ranges except mahjong / playing cards.
fn wide_supplementary(cp: u32) -> bool {
    matches!(cp, 0x16fe0..=0x18cff | 0x1b000..=0x1b2ff | 0x1f004 | 0x1f0cf | 0x1f18e | 0x1f191..=0x1f19a | 0x1f200..=0x1f64f | 0x1f680..=0x1f6ff | 0x1f7e0..=0x1f7eb | 0x1f90c..=0x1f9ff | 0x1fa70..=0x1faff | 0x20000..=0x3fffd)
}

/// Code point (or UTF-16 code unit) → embedded font glyph: visible ASCII is a lith-sans glyph, control characters are `?`, others are placeholders (see above).
pub fn glyph_of(cp: u32) -> u32 {
    if (FIRST_CODE..FIRST_CODE + GLYPH_COUNT).contains(&cp) {
        return cp - FIRST_CODE;
    }
    if cp < 0x80 {
        return 63 - FIRST_CODE;
    }
    match cp {
        // Surrogates: the low half has width 0; the high half goes by its block (high half h covers 1024 code points from 0x10000 + (h − 0xd800) × 1024; the middle is tested).
        0xdc00..=0xdfff => GLYPH_ZERO,
        0xd800..=0xdbff => {
            if wide_supplementary(0x10000 + ((cp - 0xd800) << 10) + 512) {
                GLYPH_WIDE
            } else {
                GLYPH_NARROW
            }
        }
        0xe0000..=0xe0fff => GLYPH_ZERO,
        0x10000.. if wide_supplementary(cp) => GLYPH_WIDE,
        0x10000.. => GLYPH_NARROW,
        _ if in_ranges(ZERO, cp) => GLYPH_ZERO,
        _ if in_ranges(WIDE, cp) => GLYPH_WIDE,
        _ => GLYPH_NARROW,
    }
}

/// Advance of a lith-sans (or placeholder) glyph at size.
pub fn advance(glyph: u32, size: f64) -> f64 {
    let units = match glyph {
        GLYPH_WIDE => UNITS_PER_EM as u16,
        GLYPH_NARROW => NARROW_ADVANCE,
        GLYPH_ZERO => 0,
        g => ADVANCES[(g % GLYPH_COUNT) as usize],
    };
    units as f64 * size / UNITS_PER_EM as f64
}

/// Synthetic bold: the glyph is drawn again shifted right by this much (whole pixels, at least 1 px).
pub fn bold_offset(size: f64) -> f64 {
    let d = (size / 24.0 + 0.5).floor();
    if d < 1.0 {
        1.0
    } else {
        d
    }
}

impl Default for Atlas {
    fn default() -> Self {
        Self::new()
    }
}

impl Atlas {
    pub fn new() -> Self {
        Atlas {
            pixels: vec![0u8; (ATLAS * ATLAS) as usize],
            table: vec![Entry::default(); SLOTS as usize],
            used: 0,
            shelf_y: 0,
            shelf_h: 0,
            shelf_x: 0,
            acc: Vec::new(),
            icons: Icons::default(),
            mono: None,
            rasterized: 0,
            gen: 0,
            reset_gen: 0,
            dirty_rects: Vec::new(),
            #[cfg(lapis_text)]
            color: ColorAtlas::new(),
        }
    }

    pub fn reset(&mut self) {
        for e in self.table.iter_mut() {
            *e = Entry::default();
        }
        self.used = 0;
        self.shelf_y = 0;
        self.shelf_h = 0;
        self.shelf_x = 0;
        {
            self.dirty_rects.clear();
            self.reset_gen = self.reset_gen.wrapping_add(1);
            self.gen = self.gen.wrapping_add(1);
        }
    }

    fn mark_dirty(&mut self, x: i32, y: i32, w: i32, h: i32) {
        if w > 0 && h > 0 {
            self.dirty_rects.push([x as u16, y as u16, w as u16, h as u16]);
            self.gen = self.gen.wrapping_add(1);
        }
    }

    pub fn dirty_since(&self, reset_gen: u32, cursor: usize) -> (u32, usize, &[[u16; 4]]) {
        let start = if reset_gen == self.reset_gen {
            cursor.min(self.dirty_rects.len())
        } else {
            0
        };
        (self.reset_gen, self.dirty_rects.len(), &self.dirty_rects[start..])
    }

    /// The cache entry with key; if absent, the empty entry where it belongs (key = 0).
    pub fn probe(&self, key: u32) -> usize {
        let mut i = key.wrapping_mul(0x9e3779b1) & (SLOTS - 1);
        loop {
            let e = &self.table[i as usize];
            if e.key == key || e.key == 0 {
                return i as usize;
            }
            i = (i + 1) & (SLOTS - 1);
        }
    }

    pub fn entry(&self, i: usize) -> Entry {
        self.table[i]
    }

    pub fn crowded(&self) -> bool {
        self.used * 10 >= SLOTS * 7
    }

    pub fn claim(&mut self, i: usize, key: u32) {
        self.table[i].key = key;
        self.used += 1;
        {
            self.gen = self.gen.wrapping_add(1);
        }
    }

    /// Platform text: put one rasterized glyph bitmap (w × h coverage, top to bottom; left / top offsets from pen position and baseline, y down positive)
    /// into entry i; false when the atlas has no room (nothing written). An empty bitmap is written as an empty entry.
    #[cfg(lapis_text)]
    pub fn bitmap_to_atlas(&mut self, i: usize, w: i32, h: i32, left: i32, top: i32, px: &[u8]) -> bool {
        if w <= 0 || h <= 0 || w > ATLAS || h > ATLAS || px.len() < (w * h) as usize {
            self.set_empty(i);
            return true;
        }
        let Some((ax, ay)) = self.place(w, h) else { return false };
        for y in 0..h {
            let src = &px[(y * w) as usize..((y + 1) * w) as usize];
            let at = ((ay + y) * ATLAS + ax) as usize;
            self.pixels[at..at + w as usize].copy_from_slice(src);
        }
        let e = &mut self.table[i];
        e.x = ax as u16;
        e.y = ay as u16;
        e.w = w as u16;
        e.h = h as u16;
        e.left = left as i16;
        e.top = top as i16;
        self.mark_dirty(ax, ay, w, h);
        true
    }

    /// Shelf packing: position for w × h; None when it does not fit.
    fn place(&mut self, w: i32, h: i32) -> Option<(i32, i32)> {
        if self.shelf_x + w > ATLAS {
            self.shelf_y += self.shelf_h;
            self.shelf_x = 0;
            self.shelf_h = 0;
        }
        if self.shelf_y + h > ATLAS {
            return None;
        }
        let ax = self.shelf_x;
        let ay = self.shelf_y;
        self.shelf_x += w;
        if h > self.shelf_h {
            self.shelf_h = h;
        }
        Some((ax, ay))
    }

    // ───────── Glyphs ─────────

    /// Rasterize a glyph into atlas entry i; false when the atlas has no room (nothing written).
    /// skew: shear of synthetic italic (x += skew × y, y up; 0 is upright, italic is text_resources::OBLIQUE).
    /// glyph ≥ GLYPH_COUNT is lith-mono glyph − GLYPH_COUNT.
    pub fn rasterize_glyph(&mut self, i: usize, glyph: u32, size: f64, skew: f64) -> bool {
        // Placeholders (GLYPH_WIDE / GLYPH_NARROW) use the box polylines; GLYPH_ZERO has no outline.
        if glyph == GLYPH_ZERO {
            self.set_empty(i);
            return true;
        }
        let boxed = is_placeholder(glyph);
        let mono = if glyph >= GLYPH_COUNT && !boxed { self.mono.clone() } else { None };
        let (first_contour, contour_ends, points, bounds): (&[u16], &[u16], &[i16], &[i16]) = match &mono {
            _ if boxed => (&BOX_FIRST_CONTOUR, &BOX_CONTOUR_ENDS, &BOX_POINTS, &BOX_BOUNDS),
            Some(f) => (&f.first_contour, &f.contour_ends, &f.points, &f.bounds),
            None => (&FIRST_CONTOUR, &CONTOUR_ENDS, &POINTS, &BOUNDS),
        };
        let s = size / UNITS_PER_EM as f64;
        let g = if boxed { (glyph - GLYPH_WIDE) as usize } else { (glyph % GLYPH_COUNT) as usize };
        let gy0 = bounds[g * 4 + 1] as f64;
        let gy1 = bounds[g * 4 + 3] as f64;
        // A negative shear reverses which horizontal edge supplies each extremum.
        let (left_y, right_y) = if skew < 0.0 { (gy1, gy0) } else { (gy0, gy1) };
        let gx0 = bounds[g * 4] as f64 + skew * left_y;
        let gx1 = bounds[g * 4 + 2] as f64 + skew * right_y;
        let c0 = first_contour[g] as u32;
        let c1 = first_contour[g + 1] as u32;
        if c0 == c1 {
            self.table[i].w = 0;
            self.table[i].h = 0;
            return true;
        }
        let left = sat((gx0 * s).floor()) - 1;
        let top = sat((-gy1 * s).floor()) - 1;
        let w = sat((gx1 * s).ceil()) - left + 1;
        let h = sat((-gy0 * s).ceil()) - top + 1;
        if w > ATLAS || h > ATLAS {
            self.table[i].w = 0;
            self.table[i].h = 0;
            return true;
        }
        let Some((ax, ay)) = self.place(w, h) else { return false };
        self.rasterized += 1;
        let stride = w + 2;
        let need = (stride as usize) * ((h + 1) as usize);
        self.acc.clear();
        self.acc.resize(need, 0.0);
        for c in c0..c1 {
            let start = if c > 0 { contour_ends[(c - 1) as usize] as u32 } else { 0 };
            let end = contour_ends[c as usize] as u32;
            for k in start..end {
                let j = if k + 1 < end { k + 1 } else { start };
                let (px0, py0) = (points[(k * 2) as usize] as f64, points[(k * 2 + 1) as usize] as f64);
                let (px1, py1) = (points[(j * 2) as usize] as f64, points[(j * 2 + 1) as usize] as f64);
                let ax0 = (px0 + skew * py0) * s - left as f64;
                let ay0 = -py0 * s - top as f64;
                let ax1 = (px1 + skew * py1) * s - left as f64;
                let ay1 = -py1 * s - top as f64;
                line(&mut self.acc, stride, h, ax0, ay0, ax1, ay1);
            }
        }
        let mut sum = 0.0;
        for y in 0..h {
            for x in 0..stride {
                sum += self.acc[(y * stride + x) as usize];
                if x < w {
                    let v = fmin(sum.abs(), 1.0);
                    self.pixels[((ay + y) * ATLAS + ax + x) as usize] = sat(v * 255.0 + 0.5) as u32 as u8;
                }
            }
        }
        let e = &mut self.table[i];
        e.x = ax as u16;
        e.y = ay as u16;
        e.w = w as u16;
        e.h = h as u16;
        e.left = left as i16;
        e.top = top as i16;
        self.mark_dirty(ax, ay, w, h);
        true
    }

    // ───────── Icons ─────────

    /// Register lith-mono (UploadFont). Mono glyphs already in the atlas (lith-sans fallbacks) must be redrawn: the compositor then clears the whole atlas.
    pub fn set_mono(&mut self, font: std::sync::Arc<crate::fonts::FontData>) {
        self.mono = Some(font);
    }

    pub fn set_icons(&mut self, data: Vec<u8>, offs: Vec<u32>) {
        self.icons.data = data;
        self.icons.offs = offs;
    }

    pub fn icon_count(&self) -> u32 {
        if self.icons.offs.is_empty() {
            0
        } else {
            self.icons.offs.len() as u32 - 1
        }
    }

    /// Rasterize an icon into atlas entry i; false when it does not fit.
    pub fn icon_to_atlas(&mut self, i: usize, icon: u32, size: f64) -> bool {
        let (left, top, w, h) = self.icons.prepare(icon, size);
        if w <= 0 || h <= 0 || w > ATLAS || h > ATLAS {
            self.table[i].w = 0;
            self.table[i].h = 0;
            return true;
        }
        let Some((ax, ay)) = self.place(w, h) else { return false };
        let e = &mut self.table[i];
        e.x = ax as u16;
        e.y = ay as u16;
        e.w = w as u16;
        e.h = h as u16;
        e.left = left as i16;
        e.top = top as i16;
        let at = (ay * ATLAS + ax) as usize;
        self.icons.render(&mut self.pixels[at..], ATLAS as usize, w, h, left, top, size / 24.0);
        self.mark_dirty(ax, ay, w, h);
        true
    }

    pub fn set_empty(&mut self, i: usize) {
        self.table[i].w = 0;
        self.table[i].h = 0;
    }
}

/// Test (lapis_icon_mask): the mask of icon at side size pixels, byte-identical to what icon_to_atlas draws into the atlas.
/// Returns (left, top, w, h) and w × h bytes (stride w); None on bad data.
pub fn icon_mask(data: &[u8], offs: &[u32], icon: u32, size: f64) -> Option<((i32, i32, i32, i32), Vec<u8>)> {
    if offs.len() < 2 || icon as usize + 1 >= offs.len() || offs.windows(2).any(|w| w[0] > w[1]) || *offs.last().unwrap() as usize > data.len() {
        return None;
    }
    let mut ic = Icons { data: data.to_vec(), offs: offs.to_vec(), ..Default::default() };
    let g = ic.prepare(icon, size);
    let (left, top, w, h) = g;
    if w <= 0 || h <= 0 {
        return Some((g, Vec::new()));
    }
    let mut m = vec![0u8; (w as usize) * (h as usize)];
    ic.render(&mut m, w as usize, w, h, left, top, size / 24.0);
    Some((g, m))
}

/// Contribution of one edge to the accumulation buffer (font-rs draw_line).
fn line(acc: &mut [f64], stride: i32, h: i32, x0: f64, y0: f64, x1: f64, y1: f64) {
    if y0 == y1 {
        return;
    }
    let mut dir = 1.0;
    let (mut ax, mut ay, mut bx, mut by) = (x0, y0, x1, y1);
    if y0 > y1 {
        dir = -1.0;
        ax = x1;
        ay = y1;
        bx = x0;
        by = y0;
    }
    let dxdy = (bx - ax) / (by - ay);
    let mut x = ax;
    if ay < 0.0 {
        x -= ay * dxdy;
    }
    let y_end = min32(h, sat(by.ceil()));
    let mut y = max32(0, sat(ay.floor()));
    while y < y_end {
        let fy = y as f64;
        let base = (y * stride) as usize;
        let dy = fmin(fy + 1.0, by) - fmax(fy, ay);
        let xnext = x + dxdy * dy;
        let d = dy * dir;
        let xa = fmin(x, xnext);
        let xb = fmax(x, xnext);
        let x0f = xa.floor();
        let x0i = sat(x0f);
        let x1c = xb.ceil();
        let x1i = sat(x1c);
        if x1i <= x0i + 1 {
            let xmf = 0.5 * (x + xnext) - x0f;
            add(acc, base, x0i, d - d * xmf);
            add(acc, base, x0i + 1, d * xmf);
        } else {
            let sinv = 1.0 / (xb - xa);
            let fx0 = xa - x0f;
            let a0 = 0.5 * sinv * (1.0 - fx0) * (1.0 - fx0);
            let fx1 = xb - x1c + 1.0;
            let am = 0.5 * sinv * fx1 * fx1;
            add(acc, base, x0i, d * a0);
            if x1i == x0i + 2 {
                add(acc, base, x0i + 1, d * (1.0 - a0 - am));
            } else {
                let a1 = sinv * (1.5 - fx0);
                add(acc, base, x0i + 1, d * (a1 - a0));
                let mut xi = x0i + 2;
                while xi < x1i - 1 {
                    add(acc, base, xi, d * sinv);
                    xi += 1;
                }
                let a2 = a1 + (x1i - x0i - 3) as f64 * sinv;
                add(acc, base, x1i - 1, d * (1.0 - a2 - am));
            }
            add(acc, base, x1i, d * am);
        }
        x = xnext;
        y += 1;
    }
}

#[inline]
fn add(acc: &mut [f64], base: usize, x: i32, v: f64) {
    if x < 0 {
        return;
    }
    let p = base + x as usize;
    acc[p] += v;
}

/// Icon data and scratch buffers for rasterization.
#[derive(Default)]
pub struct Icons {
    data: Vec<u8>,
    offs: Vec<u32>,
    pts: Vec<(f64, f64, f64)>, // x, y (pixels), 1 = start of a subpath
    dist: Vec<f64>,
}

impl Icons {
    /// Flatten and compute the bitmap bounds: (left, top, w, h) (bitmap top-left relative to the icon box top-left, pixels).
    fn prepare(&mut self, icon: u32, size: f64) -> (i32, i32, i32, i32) {
        let s = size / 24.0;
        self.flatten(icon, s);
        if self.pts.is_empty() {
            return (0, 0, 0, 0);
        }
        let mut x0 = f64::INFINITY;
        let mut y0 = f64::INFINITY;
        let mut x1 = f64::NEG_INFINITY;
        let mut y1 = f64::NEG_INFINITY;
        for &(px, py, _) in &self.pts {
            x0 = fmin(x0, px);
            y0 = fmin(y0, py);
            x1 = fmax(x1, px);
            y1 = fmax(y1, py);
        }
        let left = sat((x0 - s).floor()) - 1;
        let top = sat((y0 - s).floor()) - 1;
        (left, top, sat((x1 + s).ceil()) + 1 - left, sat((y1 + s).ceil()) + 1 - top)
    }

    fn num(&self, p: usize) -> f64 {
        let q = ((self.data[p] as u32).wrapping_sub(48) << 6) | (self.data[p + 1] as u32).wrapping_sub(48);
        (q as i32 - 1024) as f64 / 64.0
    }

    fn flatten(&mut self, icon: u32, s: f64) {
        self.pts.clear();
        let mut p = self.offs[icon as usize] as usize;
        let end = self.offs[icon as usize + 1] as usize;
        let mut cmd: u32 = 0;
        let (mut cx, mut cy, mut sx, mut sy) = (0.0, 0.0, 0.0, 0.0);
        while p < end {
            let c = self.data[p] as u32;
            if c >= 112 {
                cmd = c;
                p += 1;
                if c == 115 {
                    self.pts.push((sx * s, sy * s, 0.0));
                    cx = sx;
                    cy = sy;
                }
                continue;
            }
            if cmd == 112 {
                cx = self.num(p);
                cy = self.num(p + 2);
                sx = cx;
                sy = cy;
                self.pts.push((cx * s, cy * s, 1.0));
                p += 4;
                cmd = 113;
            } else if cmd == 113 {
                cx = self.num(p);
                cy = self.num(p + 2);
                self.pts.push((cx * s, cy * s, 0.0));
                p += 4;
            } else if cmd == 114 {
                let x3 = self.num(p + 8);
                let y3 = self.num(p + 10);
                let (a, b, c, d, e, f) = (self.num(p) * s, self.num(p + 2) * s, self.num(p + 4) * s, self.num(p + 6) * s, x3 * s, y3 * s);
                self.cubic(cx * s, cy * s, a, b, c, d, e, f);
                cx = x3;
                cy = y3;
                p += 12;
            } else {
                return;
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn cubic(&mut self, x0: f64, y0: f64, x1: f64, y1: f64, x2: f64, y2: f64, x3: f64, y3: f64) {
        let ax = x0 - 2.0 * x1 + x2;
        let ay = y0 - 2.0 * y1 + y2;
        let bx = x1 - 2.0 * x2 + x3;
        let by = y1 - 2.0 * y2 + y3;
        let dd = fmax((ax * ax + ay * ay).sqrt(), (bx * bx + by * by).sqrt());
        let mut n = sat((dd * 7.5).sqrt().ceil());
        n = n.clamp(1, 64);
        for k in 1..=n {
            let t = k as f64 / n as f64;
            let u = 1.0 - t;
            let a = u * u * u;
            let b = 3.0 * u * u * t;
            let c = 3.0 * u * t * t;
            let d = t * t * t;
            self.pts.push((a * x0 + b * x1 + c * x2 + d * x3, a * y0 + b * y1 + c * y2 + d * y3, 0.0));
        }
    }

    /// Draw polylines into a w × h mask (dst, row stride); the bitmap's top-left is at (left, top) of the icon box; hw is the stroke half width.
    #[allow(clippy::too_many_arguments)]
    fn render(&mut self, dst: &mut [u8], stride: usize, w: i32, h: i32, left: i32, top: i32, hw: f64) {
        let n = (w as usize) * (h as usize);
        let far = (hw + 1.0) * (hw + 1.0) + 1.0;
        self.dist.clear();
        self.dist.resize(n, far);
        let ox = left as f64;
        let oy = top as f64;
        for k in 1..self.pts.len() {
            let q = self.pts[k];
            if q.2 != 0.0 {
                continue;
            }
            let p = self.pts[k - 1];
            segment(&mut self.dist, w, h, p.0 - ox, p.1 - oy, q.0 - ox, q.1 - oy, hw);
        }
        for y in 0..h as usize {
            let row = &self.dist[y * w as usize..(y + 1) * w as usize];
            let out = &mut dst[y * stride..y * stride + w as usize];
            for x in 0..w as usize {
                let mut v = hw + 0.5 - row[x].sqrt();
                v = v.clamp(0.0, 1.0);
                out[x] = sat(v * 255.0 + 0.5) as u32 as u8;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn segment(dist: &mut [f64], w: i32, h: i32, ax: f64, ay: f64, bx: f64, by: f64, hw: f64) {
    let r = hw + 1.0;
    let xs = max32(0, sat((fmin(ax, bx) - r).floor()));
    let xe = min32(w, sat((fmax(ax, bx) + r).ceil()));
    let ys = max32(0, sat((fmin(ay, by) - r).floor()));
    let ye = min32(h, sat((fmax(ay, by) + r).ceil()));
    let dx = bx - ax;
    let dy = by - ay;
    let ll = dx * dx + dy * dy;
    let inv = if ll > 0.0 { 1.0 / ll } else { 0.0 };
    for y in ys..ye {
        let py = y as f64 + 0.5;
        let row = (y * w) as usize;
        for x in xs..xe {
            let px = x as f64 + 0.5;
            let mut t = ((px - ax) * dx + (py - ay) * dy) * inv;
            t = t.clamp(0.0, 1.0);
            let qx = ax + t * dx - px;
            let qy = ay + t * dy - py;
            let d2 = qx * qx + qy * qy;
            let at = row + x as usize;
            if d2 < dist[at] {
                dist[at] = d2;
            }
        }
    }
}

#[cfg(test)]
mod placeholder_tests {
    use super::*;
    use crate::text_resources::{face_advance, FACE_MONO, FACE_SANS, MONO_ADVANCE};

    #[test]
    fn classifies_non_ascii_by_east_asian_width() {
        assert_eq!(glyph_of('A' as u32), 'A' as u32 - FIRST_CODE);
        assert_eq!(glyph_of('\n' as u32), glyph_of('?' as u32), "control characters stay `?`");
        for c in ['汉', '字', 'あ', 'ア', '한', '，', '。', '　', 'Ａ', '￥', '⌚'] {
            assert_eq!(glyph_of(c as u32), GLYPH_WIDE, "{c} U+{:04X}", c as u32);
        }
        for c in ['é', 'ß', 'Ж', 'π', '·', '•', '×', '÷', '−', '√', '●', '…', '€', '\u{fffd}', 'ｱ'] {
            assert_eq!(glyph_of(c as u32), GLYPH_NARROW, "{c} U+{:04X}", c as u32);
        }
        for c in ['\u{301}', '\u{200b}', '\u{200d}', '\u{fe0f}', '\u{feff}', '\u{3099}'] {
            assert_eq!(glyph_of(c as u32), GLYPH_ZERO, "U+{:04X}", c as u32);
        }
        // UTF-16: 😀 = D83D DE00, U+20000 = D840 DC00; the high half goes by block, the low half has width 0.
        let units = |s: &str| s.encode_utf16().map(|u| glyph_of(u as u32)).collect::<Vec<_>>();
        assert_eq!(units("😀"), [GLYPH_WIDE, GLYPH_ZERO]);
        assert_eq!(units("𠀀"), [GLYPH_WIDE, GLYPH_ZERO]);
        assert_eq!(units("𝐀"), [GLYPH_NARROW, GLYPH_ZERO]);
        // Full code point.
        assert_eq!(glyph_of(0x1f600), GLYPH_WIDE);
        assert_eq!(glyph_of(0x2a6d6), GLYPH_WIDE);
        assert_eq!(glyph_of(0x1d400), GLYPH_NARROW);
        assert_eq!(glyph_of(0xe0067), GLYPH_ZERO);
        // The tables are sorted (binary search relies on it).
        for t in [WIDE, ZERO] {
            assert!(t.windows(2).all(|w| w[0].1 < w[1].0) && t.iter().all(|r| r.0 <= r.1));
        }
    }

    #[test]
    fn placeholder_advances() {
        assert_eq!(advance(GLYPH_WIDE, 16.0), 16.0);
        assert_eq!(advance(GLYPH_NARROW, 16.0), advance(glyph_of('?' as u32), 16.0));
        assert_eq!(advance(GLYPH_ZERO, 16.0), 0.0);
        assert_eq!(face_advance(FACE_SANS, GLYPH_WIDE, 20.0), 20.0);
        assert_eq!(face_advance(FACE_MONO, GLYPH_WIDE, 20.0), 20.0);
        assert_eq!(face_advance(FACE_MONO, GLYPH_ZERO, 20.0), 0.0);
        assert_eq!(face_advance(FACE_MONO, GLYPH_NARROW, 20.0), MONO_ADVANCE as f64 * 20.0 / 2048.0);
        // Layout width: two ideographs 2 em, emoji (surrogate pair) 1 em, é same as `?`.
        let w = |s: &str| crate::ui::text::width(&s.encode_utf16().collect::<Vec<_>>(), 16.0, 400.0);
        assert_eq!(w("汉字"), 32.0);
        assert_eq!(w("😀"), 16.0);
        assert_eq!(w("é"), w("?"));
        assert_eq!(w("e\u{301}"), w("e"));
    }

    fn render(glyph: u32, size: f64, skew: f64) -> (Entry, Vec<u8>) {
        let mut a = Atlas::new();
        let i = a.probe(1);
        assert!(a.rasterize_glyph(i, glyph, size, skew));
        a.claim(i, 1);
        let e = a.entry(i);
        let mut px = Vec::new();
        for y in 0..e.h as i32 {
            let at = ((e.y as i32 + y) * ATLAS + e.x as i32) as usize;
            px.extend_from_slice(&a.pixels[at..at + e.w as usize]);
        }
        (e, px)
    }

    #[test]
    fn reverse_oblique_expands_the_left_edge() {
        let (upright, _) = render(GLYPH_WIDE, 48.0, 0.0);
        let (left, pixels) = render(GLYPH_WIDE, 48.0, -0.5);
        let (right, _) = render(GLYPH_WIDE, 48.0, 0.5);
        assert!(left.left < upright.left && left.w > upright.w);
        assert!(left.w.abs_diff(right.w) <= 1);
        assert!(pixels.iter().any(|&p| p != 0));
    }

    #[test]
    fn rasterizes_outlined_boxes_deterministically() {
        let (e, px) = render(GLYPH_WIDE, 16.0, 0.0);
        // 1 em box: x [1, 15], 14 above to 1 below the baseline (at 16 px), 1 pixel margin for antialiasing.
        assert_eq!((e.left, e.top, e.w, e.h), (0, -15, 16, 17));
        let at = |x: i32, y: i32| px[(y * e.w as i32 + x) as usize];
        // Strokes are solid, the middle is hollow.
        assert_eq!(at(e.w as i32 / 2, 1), 255);
        assert_eq!(at(1, e.h as i32 / 2), 255);
        assert_eq!(at(e.w as i32 / 2, e.h as i32 / 2), 0);
        let fnv = |p: &[u8]| p.iter().fold(0x811c9dc5u32, |h, &b| (h ^ b as u32).wrapping_mul(0x01000193));
        // Pinned bit for bit (same on all platforms: integer and IEEE arithmetic only).
        assert_eq!(fnv(&px), PINNED_WIDE_16);
        let (n, npx) = render(GLYPH_NARROW, 16.0, 0.0);
        assert_eq!((n.left, n.top, n.w, n.h), (0, -12, 9, 13));
        assert!(npx.iter().all(|&p| p == 0 || p == 255), "edges on whole pixels at 16 px");
        assert_eq!(fnv(&npx), PINNED_NARROW_16);
        // Synthetic italic: wider after shear.
        let (it, _) = render(GLYPH_WIDE, 16.0, crate::text_resources::OBLIQUE);
        assert!(it.w > e.w);
        // Zero width: empty entry.
        let (z, _) = render(GLYPH_ZERO, 16.0, 0.0);
        assert_eq!((z.w, z.h), (0, 0));
    }
    const PINNED_WIDE_16: u32 = 1794203851;
    const PINNED_NARROW_16: u32 = 2824678815;
}
