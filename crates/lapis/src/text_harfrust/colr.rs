//! CPU rasterization of COLRv0 / COLRv1 color glyphs: read-fonts walks the paint graph (`PaintSink`) and each callback here draws onto a premultiplied
//! RGBA (f32) canvas; the result goes into the compositor's color atlas like sbix / CBDT color bitmaps.
//!
//! - Coordinates: read-fonts gives font units (y up); the base matrix maps them to device pixels (× ppem / upem, y flipped down, origin at the bitmap's top left).
//! - Clipping: glyph outlines / clip boxes are filled with zeno to coverage through the current matrix and multiplied with the outer clip (a stack).
//! - Fill: solid, linear, two-point conical (radial), sweep gradients; pad / repeat / reflect; stops interpolate linearly in premultiplied space. One sample per pixel center.
//! - Layers: push_layer opens a transparent canvas, pop composites it below by CompositeMode: all of Porter-Duff plus the separable blend modes (multiply, screen,
//!   overlay, darken, lighten, color-dodge, color-burn, hard-light, soft-light, difference, exclusion); the four non-separable HSL modes draw as src-over.
//! - Palette: CPAL number 0; index 0xFFFF (foreground color) is opaque black (the color atlas is not tinted).
#![forbid(unsafe_code)]

use crate::systext::Bitmap;
use read_fonts::model::glyph::color::{Brush, Color, ColorStop, CompositeMode, Extend, PaintSink};
use read_fonts::model::glyph::outline::{DrawMemory, DrawOptions, OutlineGlyphs, PathSink};
use read_fonts::model::Font;
use read_fonts::types::{BoundingBox, GlyphId, Matrix};

/// Affine matrix [a b c d e f]: x' = a x + c y + e, y' = b x + d y + f.
type M = [f64; 6];

fn mul(m: &M, n: &M) -> M {
    // n first, then m
    [
        m[0] * n[0] + m[2] * n[1],
        m[1] * n[0] + m[3] * n[1],
        m[0] * n[2] + m[2] * n[3],
        m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4],
        m[1] * n[4] + m[3] * n[5] + m[5],
    ]
}

fn apply(m: &M, x: f64, y: f64) -> (f64, f64) {
    (m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5])
}

fn invert(m: &M) -> Option<M> {
    let det = m[0] * m[3] - m[1] * m[2];
    if det.abs() < 1e-12 {
        return None;
    }
    let (a, b, c, d) = (m[3] / det, -m[1] / det, -m[2] / det, m[0] / det);
    Some([a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])])
}

/// Largest side drawn directly (pixels).
const MAX: i32 = 512;

/// A color glyph → premultiplied RGBA8 bitmap (None when the font has no COLR for this glyph).
pub fn raster(font: &Font, glyph: u32, ppem: f64, upem: f64) -> Option<Bitmap> {
    let cg = font.color_glyphs().get(GlyphId::new(glyph))?;
    let empty = Some(Bitmap { w: 0, h: 0, left: 0, top: 0, px: Vec::new() });
    let Ok(ext) = cg.extents() else { return empty };
    let k = ppem / upem;
    let x0 = (ext.x_bearing as f64 * k).floor() as i32;
    let x1 = ((ext.x_bearing + ext.width) as f64 * k).ceil() as i32;
    let top = (ext.y_bearing as f64 * k).ceil() as i32;
    let bottom = ((ext.y_bearing - ext.height) as f64 * k).floor() as i32;
    let (w, h) = (x1 - x0, top - bottom);
    if w <= 0 || h <= 0 {
        return empty;
    }
    // The canvas costs 16 bytes / pixel per layer: draw large sizes within MAX square first, then scale up (color bitmap strikes are scaled the same way).
    if w.max(h) > MAX {
        let small = raster(font, glyph, ppem * MAX as f64 / w.max(h) as f64, upem)?;
        if small.w <= 0 || small.h <= 0 {
            return empty;
        }
        return Some(Bitmap { w, h, left: x0, top, px: super::resample(&small.px, small.w, small.h, w, h) });
    }
    let palette = font.palettes().get(0).map(|p| p.colors()).unwrap_or(&[]);
    let mut c = Canvas::new(w as usize, h as usize, font.outline_glyphs(), palette, [k, 0.0, 0.0, -k, -x0 as f64, top as f64]);
    if cg.paint(&mut c).is_err() {
        return empty;
    }
    let px = c.layers.pop().map(|l| l.0).unwrap_or_default().iter().map(|v| (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8).collect();
    Some(Bitmap { w, h, left: x0, top, px })
}

struct Canvas<'a> {
    w: usize,
    h: usize,
    outlines: OutlineGlyphs<'a>,
    palette: &'a [Color],
    xf: Vec<M>,
    /// Stack of coverage (0..1); empty = no clip.
    clips: Vec<Vec<f32>>,
    /// Canvas stack: premultiplied RGBA and the mode for compositing onto the layer below.
    layers: Vec<(Vec<f32>, CompositeMode)>,
}

impl<'a> Canvas<'a> {
    fn new(w: usize, h: usize, outlines: OutlineGlyphs<'a>, palette: &'a [Color], base: M) -> Self {
        Canvas { w, h, outlines, palette, xf: vec![base], clips: Vec::new(), layers: vec![(vec![0.0; w * h * 4], CompositeMode::SrcOver)] }
    }

    fn m(&self) -> M {
        *self.xf.last().expect("base transform")
    }

    /// Path (already in device coordinates) → coverage, multiplied by the current clip and pushed.
    fn push_mask(&mut self, cmds: &[zeno::Command]) {
        let mut cov = vec![0f32; self.w * self.h];
        if !cmds.is_empty() {
            let mut buf = vec![0u8; self.w * self.h];
            zeno::Mask::new(cmds).size(self.w as u32, self.h as u32).render_into(&mut buf, None);
            for (c, b) in cov.iter_mut().zip(&buf) {
                *c = *b as f32 / 255.0;
            }
        }
        if let Some(outer) = self.clips.last() {
            for (c, o) in cov.iter_mut().zip(outer) {
                *c *= o;
            }
        }
        self.clips.push(cov);
    }

    fn color(&self, index: u16, alpha: f32) -> [f32; 4] {
        let (r, g, b, a) = match self.palette.get(index as usize) {
            Some(c) => (c.red, c.green, c.blue, c.alpha),
            None => (0, 0, 0, 255),
        };
        let a = a as f32 / 255.0 * alpha.clamp(0.0, 1.0);
        [r as f32 / 255.0 * a, g as f32 / 255.0 * a, b as f32 / 255.0 * a, a]
    }

    /// Color stops → premultiplied color at position t.
    fn ramp(&self, stops: &[ColorStop], extend: Extend, t: f32) -> [f32; 4] {
        let t = match extend {
            Extend::Repeat => t - t.floor(),
            Extend::Reflect => {
                let u = t.rem_euclid(2.0);
                if u > 1.0 {
                    2.0 - u
                } else {
                    u
                }
            }
            _ => t.clamp(0.0, 1.0),
        };
        let Some(first) = stops.first() else { return [0.0; 4] };
        if t <= first.offset {
            return self.color(first.palette_index, first.alpha);
        }
        for pair in stops.windows(2) {
            let (a, b) = (&pair[0], &pair[1]);
            if t <= b.offset {
                let span = b.offset - a.offset;
                let u = if span > 0.0 { (t - a.offset) / span } else { 1.0 };
                let (ca, cb) = (self.color(a.palette_index, a.alpha), self.color(b.palette_index, b.alpha));
                return [0, 1, 2, 3].map(|i| ca[i] + (cb[i] - ca[i]) * u);
            }
        }
        let last = stops.last().expect("non-empty");
        self.color(last.palette_index, last.alpha)
    }

    /// Color of the brush at point (x, y) in brush space (font units); None = draw nothing (no solution of a radial gradient).
    fn sample(&self, brush: &Brush<'_>, x: f64, y: f64) -> Option<[f32; 4]> {
        match brush {
            Brush::Solid { palette_index, alpha } => Some(self.color(*palette_index, *alpha)),
            Brush::LinearGradient { p0, p1, color_stops, extend } => {
                let (dx, dy) = (p1.x as f64 - p0.x as f64, p1.y as f64 - p0.y as f64);
                let len2 = dx * dx + dy * dy;
                let t = if len2 > 0.0 { ((x - p0.x as f64) * dx + (y - p0.y as f64) * dy) / len2 } else { 0.0 };
                Some(self.ramp(color_stops, *extend, t as f32))
            }
            Brush::RadialGradient { c0, r0, c1, r1, color_stops, extend } => {
                let (cdx, cdy, dr) = (c1.x as f64 - c0.x as f64, c1.y as f64 - c0.y as f64, *r1 as f64 - *r0 as f64);
                let (pdx, pdy) = (x - c0.x as f64, y - c0.y as f64);
                let r0 = *r0 as f64;
                let a = cdx * cdx + cdy * cdy - dr * dr;
                let b = pdx * cdx + pdy * cdy + r0 * dr;
                let c = pdx * pdx + pdy * pdy - r0 * r0;
                let ok = |t: f64| r0 + t * dr >= 0.0;
                let t = if a.abs() < 1e-9 {
                    if b.abs() < 1e-12 {
                        return None;
                    }
                    Some(c / (2.0 * b)).filter(|&t| ok(t))?
                } else {
                    let disc = b * b - a * c;
                    if disc < 0.0 {
                        return None;
                    }
                    let s = disc.sqrt();
                    let (t1, t2) = ((b + s) / a, (b - s) / a);
                    let (hi, lo) = if t1 > t2 { (t1, t2) } else { (t2, t1) };
                    if ok(hi) {
                        hi
                    } else if ok(lo) {
                        lo
                    } else {
                        return None;
                    }
                };
                Some(self.ramp(color_stops, *extend, t as f32))
            }
            Brush::SweepGradient { c0, start_angle, end_angle, color_stops, extend } => {
                // The brush gives a clockwise angle (read-fonts has converted); font space is y up: clockwise angle = 360 − counterclockwise angle.
                // libm: bit-identical across platforms, so golden bitmaps do not follow the platform's atan2.
                let ccw = libm::atan2(y - c0.y as f64, x - c0.x as f64).to_degrees();
                let cw = (360.0 - ccw).rem_euclid(360.0);
                let span = *end_angle as f64 - *start_angle as f64;
                let t = if span.abs() > 1e-9 { (cw - *start_angle as f64) / span } else { 0.0 };
                Some(self.ramp(color_stops, *extend, t as f32))
            }
        }
    }
}

/// Glyph outline → zeno path in device coordinates.
struct Path<'m> {
    m: &'m M,
    cmds: Vec<zeno::Command>,
}

impl Path<'_> {
    fn pt(&self, x: f32, y: f32) -> zeno::Point {
        let (x, y) = apply(self.m, x as f64, y as f64);
        zeno::Point::new(x as f32, y as f32)
    }
}

impl PathSink for Path<'_> {
    fn move_to(&mut self, x: f32, y: f32) {
        let p = self.pt(x, y);
        self.cmds.push(zeno::Command::MoveTo(p));
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let p = self.pt(x, y);
        self.cmds.push(zeno::Command::LineTo(p));
    }
    fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        let (c, p) = (self.pt(cx0, cy0), self.pt(x, y));
        self.cmds.push(zeno::Command::QuadTo(c, p));
    }
    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        let (c0, c1, p) = (self.pt(cx0, cy0), self.pt(cx1, cy1), self.pt(x, y));
        self.cmds.push(zeno::Command::CurveTo(c0, c1, p));
    }
    fn close(&mut self) {
        self.cmds.push(zeno::Command::Close);
    }
}

/// Separable blend function B(cb, cs) (non-premultiplied components).
fn blend(mode: CompositeMode, cb: f32, cs: f32) -> f32 {
    match mode {
        CompositeMode::Multiply => cb * cs,
        CompositeMode::Screen => cb + cs - cb * cs,
        CompositeMode::Overlay => blend(CompositeMode::HardLight, cs, cb),
        CompositeMode::Darken => cb.min(cs),
        CompositeMode::Lighten => cb.max(cs),
        CompositeMode::ColorDodge => {
            if cb <= 0.0 {
                0.0
            } else if cs >= 1.0 {
                1.0
            } else {
                (cb / (1.0 - cs)).min(1.0)
            }
        }
        CompositeMode::ColorBurn => {
            if cb >= 1.0 {
                1.0
            } else if cs <= 0.0 {
                0.0
            } else {
                1.0 - ((1.0 - cb) / cs).min(1.0)
            }
        }
        CompositeMode::HardLight => {
            if cs <= 0.5 {
                cb * 2.0 * cs
            } else {
                let s = 2.0 * cs - 1.0;
                cb + s - cb * s
            }
        }
        CompositeMode::SoftLight => {
            if cs <= 0.5 {
                cb - (1.0 - 2.0 * cs) * cb * (1.0 - cb)
            } else {
                let d = if cb <= 0.25 { ((16.0 * cb - 12.0) * cb + 4.0) * cb } else { cb.sqrt() };
                cb + (2.0 * cs - 1.0) * (d - cb)
            }
        }
        CompositeMode::Difference => (cb - cs).abs(),
        CompositeMode::Exclusion => cb + cs - 2.0 * cb * cs,
        _ => cs,
    }
}

/// Composite premultiplied src onto premultiplied dst by mode.
fn composite(mode: CompositeMode, s: [f32; 4], d: [f32; 4]) -> [f32; 4] {
    let (sa, da) = (s[3], d[3]);
    // Porter-Duff: result = s × Fa + d × Fb
    let pd = |fa: f32, fb: f32| [0, 1, 2, 3].map(|i| s[i] * fa + d[i] * fb);
    match mode {
        CompositeMode::Clear => [0.0; 4],
        CompositeMode::Src => s,
        CompositeMode::Dest => d,
        CompositeMode::DestOver => pd(1.0 - da, 1.0),
        CompositeMode::SrcIn => pd(da, 0.0),
        CompositeMode::DestIn => pd(0.0, sa),
        CompositeMode::SrcOut => pd(1.0 - da, 0.0),
        CompositeMode::DestOut => pd(0.0, 1.0 - sa),
        CompositeMode::SrcAtop => pd(da, 1.0 - sa),
        CompositeMode::DestAtop => pd(1.0 - da, sa),
        CompositeMode::Xor => pd(1.0 - da, 1.0 - sa),
        CompositeMode::Plus => [0, 1, 2, 3].map(|i| (s[i] + d[i]).min(1.0)),
        CompositeMode::Multiply
        | CompositeMode::Screen
        | CompositeMode::Overlay
        | CompositeMode::Darken
        | CompositeMode::Lighten
        | CompositeMode::ColorDodge
        | CompositeMode::ColorBurn
        | CompositeMode::HardLight
        | CompositeMode::SoftLight
        | CompositeMode::Difference
        | CompositeMode::Exclusion => {
            // W3C Compositing: co = cs·(1 − ab) + cb·(1 − as) + as·ab·B(cb, cs) (cs / cb not premultiplied)
            let un = |c: f32, a: f32| if a > 0.0 { c / a } else { 0.0 };
            let mut o = [0.0; 4];
            for i in 0..3 {
                let b = blend(mode, un(d[i], da), un(s[i], sa));
                o[i] = s[i] * (1.0 - da) + d[i] * (1.0 - sa) + sa * da * b;
            }
            o[3] = sa + da - sa * da;
            o
        }
        // SrcOver and the four HSL modes (as src-over)
        _ => pd(1.0, 1.0 - sa),
    }
}

impl PaintSink for Canvas<'_> {
    fn push_transform(&mut self, t: Matrix<f32>) {
        let n = [t.xx as f64, t.yx as f64, t.xy as f64, t.yy as f64, t.dx as f64, t.dy as f64];
        let m = mul(&self.m(), &n);
        self.xf.push(m);
    }

    fn pop_transform(&mut self) {
        if self.xf.len() > 1 {
            self.xf.pop();
        }
    }

    fn push_clip_glyph(&mut self, glyph: GlyphId) {
        let m = self.m();
        let mut path = Path { m: &m, cmds: Vec::new() };
        if let Some(o) = self.outlines.get(glyph) {
            if o.draw(&DrawOptions::new().with_ppem(None), DrawMemory::Scratch, &mut path).is_err() {
                path.cmds.clear();
            }
        }
        let cmds = path.cmds;
        self.push_mask(&cmds);
    }

    fn push_clip_box(&mut self, b: BoundingBox<f32>) {
        let m = self.m();
        let corners = [(b.x_min, b.y_min), (b.x_max, b.y_min), (b.x_max, b.y_max), (b.x_min, b.y_max)];
        let mut cmds = Vec::with_capacity(5);
        for (i, (x, y)) in corners.iter().enumerate() {
            let (x, y) = apply(&m, *x as f64, *y as f64);
            let p = zeno::Point::new(x as f32, y as f32);
            cmds.push(if i == 0 { zeno::Command::MoveTo(p) } else { zeno::Command::LineTo(p) });
        }
        cmds.push(zeno::Command::Close);
        self.push_mask(&cmds);
    }

    fn pop_clip(&mut self) {
        self.clips.pop();
    }

    fn fill(&mut self, brush: Brush<'_>) {
        let Some(inv) = invert(&self.m()) else { return };
        let (w, h) = (self.w, self.h);
        let solid = match &brush {
            Brush::Solid { palette_index, alpha } => Some(self.color(*palette_index, *alpha)),
            _ => None,
        };
        let mut out = std::mem::take(&mut self.layers.last_mut().expect("base layer").0);
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                let cov = self.clips.last().map_or(1.0, |c| c[i]);
                if cov <= 0.0 {
                    continue;
                }
                let src = match solid {
                    Some(c) => c,
                    None => {
                        let (bx, by) = apply(&inv, x as f64 + 0.5, y as f64 + 0.5);
                        match self.sample(&brush, bx, by) {
                            Some(c) => c,
                            None => continue,
                        }
                    }
                };
                let s = src.map(|v| v * cov);
                let d = [out[i * 4], out[i * 4 + 1], out[i * 4 + 2], out[i * 4 + 3]];
                let o = composite(CompositeMode::SrcOver, s, d);
                out[i * 4..i * 4 + 4].copy_from_slice(&o);
            }
        }
        self.layers.last_mut().expect("base layer").0 = out;
    }

    fn push_layer(&mut self, mode: CompositeMode) {
        self.layers.push((vec![0.0; self.w * self.h * 4], mode));
    }

    fn pop_layer_with_mode(&mut self, _mode: CompositeMode) {
        if self.layers.len() < 2 {
            return;
        }
        let (src, mode) = self.layers.pop().expect("layer");
        let dst = &mut self.layers.last_mut().expect("layer").0;
        for (s, d) in src.as_chunks::<4>().0.iter().zip(dst.as_chunks_mut::<4>().0) {
            let o = composite(mode, [s[0], s[1], s[2], s[3]], [d[0], d[1], d[2], d[3]]);
            d.copy_from_slice(&o);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn porter_duff_and_blend_modes() {
        let red = [1.0, 0.0, 0.0, 1.0];
        let half_blue = [0.0, 0.0, 0.5, 0.5];
        assert_eq!(composite(CompositeMode::SrcOver, half_blue, red), [0.5, 0.0, 0.5, 1.0]);
        assert_eq!(composite(CompositeMode::DestOut, half_blue, red), [0.5, 0.0, 0.0, 0.5]);
        assert_eq!(composite(CompositeMode::SrcIn, half_blue, [0.0; 4]), [0.0; 4]);
        assert_eq!(composite(CompositeMode::Clear, red, red), [0.0; 4]);
        assert_eq!(composite(CompositeMode::Xor, red, red), [0.0; 4]);
        let white = [1.0; 4];
        let gray = [0.5, 0.5, 0.5, 1.0];
        assert_eq!(composite(CompositeMode::Multiply, gray, white), gray);
        assert_eq!(composite(CompositeMode::Screen, gray, [0.0, 0.0, 0.0, 1.0]), gray);
        assert_eq!(composite(CompositeMode::Difference, white, gray), gray);
        let m = [2.0, 0.0, 0.0, -2.0, 3.0, 4.0];
        let inv = invert(&m).unwrap();
        let (x, y) = apply(&m, 1.5, -2.0);
        let (bx, by) = apply(&inv, x, y);
        assert!((bx - 1.5).abs() < 1e-12 && (by + 2.0).abs() < 1e-12);
    }
}
