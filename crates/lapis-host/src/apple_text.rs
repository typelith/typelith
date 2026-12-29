//! CoreText font selection, UTF-16 shaping and glyph rasterization.

use std::ffi::c_char;

extern "C" {
    fn lith_text_font(family: *const c_char, weight: u32, italic: u32, numeric: u32) -> u32;
    fn lith_text_shape(
        font: u32,
        size: f64,
        s: *const u16,
        n: u32,
        adv: *mut f32,
        glyph: *mut u32,
        face: *mut u32,
    ) -> f64;
    fn lith_text_metrics(font: u32, size: f64, m: *mut f64) -> i32;
    fn lith_text_raster2(
        face: u32,
        glyph: u32,
        size: f64,
        scale: f64,
        sub: u32,
        level: u32,
        out: *mut u8,
        cap: u32,
        bbox: *mut i32,
    ) -> i32;
    fn lith_text_raster_color(
        face: u32,
        glyph: u32,
        size: f64,
        scale: f64,
        out: *mut u8,
        cap: u32,
        bbox: *mut i32,
    ) -> i32;
    fn lith_text_face_is_color(face: u32) -> i32;
}

pub struct Shaped {
    pub width: f64,
    pub adv: Vec<f32>,
    pub glyph: Vec<u32>,
    pub face: Vec<u32>,
}

/// numeric: font-variant-numeric (0 normal, 1 tabular, 2 proportional, 3 lining, 4 oldstyle, 5 slashed-zero),
/// enabling the matching OpenType features (tnum / pnum / lnum / onum / zero)
pub fn font(family: &str, weight: u32, italic: bool, numeric: u32) -> u32 {
    let f = std::ffi::CString::new(family).unwrap_or_default();
    // SAFETY: f is 0-terminated
    unsafe {
        lith_text_font(
            if family.is_empty() {
                std::ptr::null()
            } else {
                f.as_ptr()
            },
            weight,
            italic as u32,
            numeric,
        )
    }
}

pub fn shape(font: u32, size: f64, text: &str) -> Shaped {
    let s: Vec<u16> = text.encode_utf16().collect();
    shape_units(font, size, &s)
}

/// Owned UTF-16 input preserves lone surrogate code units.
pub fn shape_units(font: u32, size: f64, s: &[u16]) -> Shaped {
    let n = s.len();
    assert!(n <= u32::MAX as usize);
    let mut sh = Shaped {
        width: 0.0,
        adv: vec![0.0; n],
        glyph: vec![0; n],
        face: vec![0; n],
    };
    // SAFETY: each array has n elements
    sh.width = unsafe {
        lith_text_shape(
            font,
            size,
            s.as_ptr(),
            n as u32,
            sh.adv.as_mut_ptr(),
            sh.glyph.as_mut_ptr(),
            sh.face.as_mut_ptr(),
        )
    };
    sh
}

pub struct Bitmap {
    pub w: i32,
    pub h: i32,
    pub left: i32,
    pub top: i32,
    pub px: Vec<u8>,
}

/// Monochrome glyph: size is the point size (as used for shaping), scale is device pixels per point, sub the sub-pixel step (0..3, x shifted right by sub/4 device pixel), level the stroke dilation step
/// (0..4, by foreground luminance: stem_level). The bitmap is 8-bit coverage in device pixels
pub fn raster(
    face: u32,
    glyph: u32,
    size: f64,
    scale: f64,
    sub: u32,
    level: u32,
) -> Option<Bitmap> {
    raster_with(|buf: &mut [u8], bb: &mut [i32; 4]| {
        // SAFETY: buf has buf.len() bytes, bb has 4
        unsafe {
            lith_text_raster2(
                face,
                glyph,
                size,
                scale,
                sub,
                level,
                buf.as_mut_ptr(),
                buf.len() as u32,
                bb.as_mut_ptr(),
            )
        }
    })
}

/// Color glyph (emoji): premultiplied RGBA8, px holds w × h × 4 bytes
pub fn raster_color(face: u32, glyph: u32, size: f64, scale: f64) -> Option<Bitmap> {
    raster_with(|buf: &mut [u8], bb: &mut [i32; 4]| {
        // SAFETY: as above
        unsafe {
            lith_text_raster_color(
                face,
                glyph,
                size,
                scale,
                buf.as_mut_ptr(),
                buf.len() as u32,
                bb.as_mut_ptr(),
            )
        }
    })
}

/// Whether the face is a color font (Apple Color Emoji)
pub fn face_is_color(face: u32) -> bool {
    // SAFETY: only reads the face table
    unsafe { lith_text_face_is_color(face) == 1 }
}

fn raster_with(mut f: impl FnMut(&mut [u8], &mut [i32; 4]) -> i32) -> Option<Bitmap> {
    let mut buf = vec![0u8; 4096];
    let mut bb = [0i32; 4];
    loop {
        let r = f(&mut buf, &mut bb);
        if r == i32::MIN {
            return None;
        }
        if r < 0 {
            buf.resize((-r) as usize, 0);
            continue;
        }
        buf.truncate(r as usize);
        return Some(Bitmap {
            w: bb[0],
            h: bb[1],
            left: bb[2],
            top: bb[3],
            px: buf,
        });
    }
}

/// Safe metrics buffer for the UI producer.
pub fn metrics(font: u32, size: f64) -> Option<[f64; 3]> {
    let mut metrics = [0.0; 3];
    // SAFETY: the platform writes exactly three f64 values into this buffer.
    (unsafe { lith_text_metrics(font, size, metrics.as_mut_ptr()) } == 0).then_some(metrics)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shape_and_raster_system_face() {
        let f = font("", 400, false, 1);
        assert_ne!(f, 0);
        assert_eq!(f, font("", 400, false, 1));
        let sh = shape(f, 18., "1");
        assert!(sh.width > 0.);
        assert!(raster(sh.face[0], sh.glyph[0], 18., 2., 1, 2)
            .unwrap()
            .px
            .iter()
            .any(|v| *v > 0));
    }
    #[test]
    fn a_tab_is_blank_and_four_spaces_wide() {
        let f = font("", 400, false, 0);
        let space = shape(f, 16., " ");
        for text in ["\tb", "a\tb", "aaaa\t\tb"] {
            let s = shape(f, 16., text);
            for (i, _) in text.char_indices().filter(|(_, c)| *c == '\t') {
                assert_eq!(s.adv[i], space.adv[0] * 4., "{text:?}");
                assert_eq!((s.glyph[i], s.face[i]), (space.glyph[0], space.face[0]));
            }
            let sum: f64 = s.adv.iter().map(|&a| a as f64).sum();
            assert!((s.width - sum).abs() < 0.01, "{text:?} {} {sum}", s.width);
        }
    }
    #[test]
    fn rejects_unknown_faces_and_fonts() {
        assert!(raster(u32::MAX, 0, 18., 2., 1, 2).is_none());
        assert_eq!(shape(0, 18., "1").width, -1.);
        assert!(metrics(0, 18.).is_none());
        assert_eq!(crate::text_font::font_from_data(&[], 0, None, 0, 0), 0);
    }
}
