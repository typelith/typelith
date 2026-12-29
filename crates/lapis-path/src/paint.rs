//! Paint: building and sampling gradient ramps. The three backends share one formula: the two CPU backends
//! (`backend/cpu.rs` of crates/lapis and `cpu.rs` of lapis-gpu) call this directly, the Metal / Vulkan `path_sprite` shaders correspond line by line
//! (`path_paint`).
//!
//! - **Ramp**: 256 texels of premultiplied RGBA8 (a u32: r | g << 8 | b << 16 | a << 24, byte order as `unpack_unorm4x8`). Stops are interpolated linearly in **premultiplied sRGB**
//!   (as SVG / Canvas, not OKLab); offsets are clamped to [0, 1] and monotonic (each not less than the previous, as SVG); before the first stop its color,
//!   after the last its color.
//! - **t**: the device pixel center is first mapped back to gradient space by the inverse transform (the 0..1 space of the bounding box for `objectBoundingBox`), then t:
//!   linear `t = dot(p − p0, p1 − p0) / |p1 − p0|²`; radial is SVG's focal point plus end circle (two-point conical, focal radius 0), taking the larger root.
//! - **spread**: pad clamps to [0, 1], reflect and repeat fold first.
//! - **Sampling**: `i = t·255`, linear interpolation between texels `floor(i)` and `floor(i) + 1` (clamped to 255); no hardware filtering.
//!
//! Only arithmetic, sqrt and floor, in f32, so CPU goldens are deterministic; the GPU is compared with a tolerance.

use crate::mesh::Affine;

/// Texels in a ramp
pub const RAMP: usize = 256;

/// Ramp: premultiplied RGBA8
pub type Ramp = [u32; RAMP];

/// Gradient kind (`GradientRec.kind`)
pub const LINEAR: u32 = 1;
pub const RADIAL: u32 = 2;

/// spread (`GradientRec.spread`)
pub const PAD: u32 = 0;
pub const REFLECT: u32 = 1;
pub const REPEAT: u32 = 2;

/// At most 16 stops
pub const MAX_STOPS: usize = 16;

/// A stop: offset and color (0xRRGGBBAA, not premultiplied)
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stop {
    pub offset: f32,
    pub color: u32,
}

fn premul(c: u32) -> [f32; 4] {
    let a = (c & 255) as f32 / 255.0;
    [((c >> 24) & 255) as f32 / 255.0 * a, ((c >> 16) & 255) as f32 / 255.0 * a, ((c >> 8) & 255) as f32 / 255.0 * a, a]
}

#[inline]
fn byte(v: f32) -> u32 {
    (v.clamp(0.0, 1.0) * 255.0 + 0.5).floor() as u32
}

/// Premultiplied [r, g, b, a] (0..1) → ramp texel
#[inline]
pub fn pack(c: [f32; 4]) -> u32 {
    byte(c[0]) | (byte(c[1]) << 8) | (byte(c[2]) << 16) | (byte(c[3]) << 24)
}

/// Ramp texel → premultiplied [r, g, b, a] (0..1; as `unpack_unorm4x8`)
#[inline]
pub fn unpack(w: u32) -> [f32; 4] {
    [(w & 255) as f32 / 255.0, ((w >> 8) & 255) as f32 / 255.0, ((w >> 16) & 255) as f32 / 255.0, (w >> 24) as f32 / 255.0]
}

/// Build a ramp from stops (all transparent for no stops; only the first 16 of more)
pub fn ramp(stops: &[Stop]) -> Ramp {
    let mut out = [0u32; RAMP];
    let stops = &stops[..stops.len().min(MAX_STOPS)];
    if stops.is_empty() {
        return out;
    }
    // SVG: offsets are clamped to [0, 1]; one smaller than the previous takes the previous
    let mut offs = [0f32; MAX_STOPS];
    let mut cols = [[0f32; 4]; MAX_STOPS];
    let mut prev = 0.0f32;
    for (k, s) in stops.iter().enumerate() {
        let o = if s.offset.is_nan() { 0.0 } else { s.offset.clamp(0.0, 1.0) };
        prev = if k == 0 { o } else { o.max(prev) };
        offs[k] = prev;
        cols[k] = premul(s.color);
    }
    let n = stops.len();
    for (i, texel) in out.iter_mut().enumerate() {
        let t = i as f32 / 255.0;
        let c = if t <= offs[0] {
            cols[0]
        } else if t >= offs[n - 1] {
            cols[n - 1]
        } else {
            // The last k with offs[k] <= t (of several stops at one offset the later wins)
            let mut k = 0;
            while k + 1 < n && offs[k + 1] <= t {
                k += 1;
            }
            let (o0, o1) = (offs[k], offs[k + 1]);
            let f = if o1 > o0 { (t - o0) / (o1 - o0) } else { 1.0 };
            let (a, b) = (cols[k], cols[k + 1]);
            [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f]
        };
        *texel = pack(c);
    }
    out
}

/// Fold t by spread (NaN counts as 0)
#[inline]
pub fn spread(t: f32, mode: u32) -> f32 {
    let t = if t.is_nan() { 0.0 } else { t };
    match mode {
        REFLECT => {
            let u = t - 2.0 * (t * 0.5).floor();
            if u > 1.0 {
                2.0 - u
            } else {
                u
            }
        }
        REPEAT => t - t.floor(),
        _ => t.clamp(0.0, 1.0),
    }
}

/// Ramp color at t (already folded into [0, 1]): linear between two texels (premultiplied, 0..1)
#[inline]
pub fn sample(ramp: &[u32], t: f32) -> [f32; 4] {
    let i = t.clamp(0.0, 1.0) * 255.0;
    let i0 = i.floor();
    let f = i - i0;
    let k0 = i0 as usize;
    let k1 = (i0 + 1.0).min(255.0) as usize;
    let (a, b) = (unpack(ramp[k0]), unpack(ramp[k1]));
    [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, a[3] + (b[3] - a[3]) * f]
}

/// t of a linear gradient: `g` = [x1, y1, x2, y2] (gradient space); t = 1 when the ends coincide (SVG: the whole area gets the last stop's color)
#[inline]
pub fn linear_t(g: [f32; 4], x: f32, y: f32) -> f32 {
    let (dx, dy) = (g[2] - g[0], g[3] - g[1]);
    let ll = dx * dx + dy * dy;
    if ll > 0.0 {
        ((x - g[0]) * dx + (y - g[1]) * dy) / ll
    } else {
        1.0
    }
}

/// t of a radial gradient: `g` = [fx, fy, cx, cy], end circle radius `r` (focal radius 0). The larger root of |p − f − t(c − f)| = t·r; t = 1 when r ≤ 0.
/// [`Gradient::new`] has moved the focus inside the circle (a < 0), so a non-negative solution always exists
#[inline]
pub fn radial_t(g: [f32; 4], r: f32, x: f32, y: f32) -> f32 {
    if r <= 0.0 || r.is_nan() {
        return 1.0;
    }
    let (qx, qy) = (x - g[0], y - g[1]);
    let (dx, dy) = (g[2] - g[0], g[3] - g[1]);
    let a = dx * dx + dy * dy - r * r;
    let b = qx * dx + qy * dy;
    let qq = qx * qx + qy * qy;
    if a == 0.0 {
        return if b != 0.0 { qq / (2.0 * b) } else { 0.0 };
    }
    let disc = (b * b - a * qq).max(0.0).sqrt();
    (b - disc) / a
}

/// A gradient (as registered by the compositor: geometry, spread and ramp)
#[derive(Clone, Debug, PartialEq)]
pub struct Gradient {
    pub kind: u32,
    /// 0 = userSpaceOnUse, 1 = objectBoundingBox
    pub units: u32,
    pub spread: u32,
    /// Linear: [x1, y1, x2, y2]; radial: [fx, fy, cx, cy]
    pub geom: [f32; 4],
    /// Radius of a radial gradient
    pub r: f32,
    pub ramp: Ramp,
}

impl Gradient {
    /// `p` is p[6] of GradientRec: linear [x1, y1, x2, y2, _, _], radial [cx, cy, r, fx, fy, _]. A focus outside (or on) the circle is moved, per SVG 1.1, to the
    /// line from center to focus, then 1/256 radius further in (so every point has a solution)
    pub fn new(kind: u32, units: u32, spread: u32, p: [f32; 6], stops: &[Stop]) -> Gradient {
        let (geom, r) = if kind == RADIAL {
            let (cx, cy, r, mut fx, mut fy) = (p[0], p[1], p[2].max(0.0), p[3], p[4]);
            let (dx, dy) = (fx - cx, fy - cy);
            let d = (dx * dx + dy * dy).sqrt();
            let lim = r * (1.0 - 1.0 / 256.0);
            if d > lim && d > 0.0 {
                fx = cx + dx * (lim / d);
                fy = cy + dy * (lim / d);
            }
            ([fx, fy, cx, cy], r)
        } else {
            ([p[0], p[1], p[2], p[3]], 0.0)
        };
        Gradient { kind: if kind == RADIAL { RADIAL } else { LINEAR }, units, spread: spread.min(2), geom, r, ramp: ramp(stops) }
    }

    /// t of a point in gradient space (already folded by spread)
    #[inline]
    pub fn t_at(&self, gx: f32, gy: f32) -> f32 {
        let t = if self.kind == RADIAL { radial_t(self.geom, self.r, gx, gy) } else { linear_t(self.geom, gx, gy) };
        spread(t, self.spread)
    }

    /// Transform from user units to gradient space (`bbox` is the path's bounding box in user units [x0, y0, x1, y1]): objectBoundingBox maps the box to 0..1,
    /// None when the box is degenerate (zero width or height; SVG: nothing is drawn)
    pub fn user_to_gradient(&self, bbox: [f32; 4]) -> Option<Affine> {
        if self.units == 0 {
            return Some(Affine::IDENTITY);
        }
        let (w, h) = (bbox[2] - bbox[0], bbox[3] - bbox[1]);
        if !(w > 0.0 && h > 0.0) {
            return None;
        }
        Some(Affine::scale_translate(1.0 / w, 1.0 / h, -bbox[0] / w, -bbox[1] / h))
    }
}

/// A gradient for one shading: transform device pixel → gradient space + the gradient. The GPU's PathSprite carries the same numbers (`inv`, `geom`, `r`, spread, ramp)
#[derive(Clone, Copy, Debug)]
pub struct Shading<'a> {
    pub inv: Affine,
    pub gradient: &'a Gradient,
}

impl Shading<'_> {
    /// Color at device pixel center (px, py) (premultiplied, 0..1; opacity not applied)
    #[inline]
    pub fn at(&self, px: f32, py: f32) -> [f32; 4] {
        let (gx, gy) = self.inv.apply(px, py);
        sample(&self.gradient.ramp, self.gradient.t_at(gx, gy))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stops(v: &[(f32, u32)]) -> Vec<Stop> {
        v.iter().map(|&(offset, color)| Stop { offset, color }).collect()
    }

    #[test]
    fn ramp_interpolates_premultiplied_and_clamps_offsets() {
        // Opaque red → fully transparent (premultiplied: color darkens with alpha, no grey fringe)
        let r = ramp(&stops(&[(0.0, 0xff0000ff), (1.0, 0x0000ff00)]));
        assert_eq!(unpack(r[0]), [1.0, 0.0, 0.0, 1.0]);
        assert_eq!(r[255], 0);
        let mid = unpack(r[128]);
        assert!((mid[0] - mid[3]).abs() < 1.0 / 255.0 && mid[2] == 0.0, "premultiplied: r tracks a, no blue {mid:?}");
        // An offset smaller than the previous takes the previous (hard edge); before the first and after the last, the end colors
        let h = ramp(&stops(&[(0.25, 0x00ff00ff), (0.75, 0x0000ffff), (0.5, 0xff0000ff)]));
        assert_eq!(h[10], pack([0.0, 1.0, 0.0, 1.0]));
        assert_eq!(h[250], pack([1.0, 0.0, 0.0, 1.0]));
        assert_eq!(h[192], pack([1.0, 0.0, 0.0, 1.0]), "0.75 clamps the third stop to 0.75: red from there on");
        assert_eq!(ramp(&[]), [0; RAMP]);
    }

    #[test]
    fn spread_modes_fold_t() {
        assert_eq!(spread(-0.5, PAD), 0.0);
        assert_eq!(spread(1.5, PAD), 1.0);
        assert_eq!(spread(1.25, REPEAT), 0.25);
        assert_eq!(spread(-0.25, REPEAT), 0.75);
        assert_eq!(spread(1.25, REFLECT), 0.75);
        assert_eq!(spread(2.25, REFLECT), 0.25);
        assert_eq!(spread(-0.25, REFLECT), 0.25);
        assert_eq!(spread(f32::NAN, PAD), 0.0);
    }

    #[test]
    fn linear_and_radial_t() {
        assert_eq!(linear_t([0.0, 0.0, 10.0, 0.0], 5.0, 3.0), 0.5);
        assert_eq!(linear_t([0.0, 0.0, 0.0, 10.0], 7.0, 2.5), 0.25);
        assert_eq!(linear_t([1.0, 1.0, 1.0, 1.0], 7.0, 2.5), 1.0, "degenerate: the last stop");
        // Focus at the center: t = distance / r
        let g = Gradient::new(RADIAL, 0, PAD, [50.0, 50.0, 40.0, 50.0, 50.0, 0.0], &[]);
        assert!((g.t_at(70.0, 50.0) - 0.5).abs() < 1e-6);
        assert!((g.t_at(50.0, 90.0) - 1.0).abs() < 1e-6);
        // Off-center focus: t = 0 at the focus, 1 on the end circle
        let g = Gradient::new(RADIAL, 0, PAD, [50.0, 50.0, 40.0, 30.0, 50.0, 0.0], &[]);
        assert!(g.t_at(30.0, 50.0).abs() < 1e-6);
        for (x, y) in [(90.0, 50.0), (10.0, 50.0), (50.0, 90.0), (50.0, 10.0)] {
            assert!((radial_t(g.geom, g.r, x, y) - 1.0).abs() < 1e-5, "({x}, {y}) on the end circle");
        }
        // A focus outside the circle is moved inside
        let g = Gradient::new(RADIAL, 0, PAD, [0.0, 0.0, 10.0, 20.0, 0.0, 0.0], &[]);
        assert!(g.geom[0] < 10.0 && g.geom[0] > 9.9 && g.geom[1] == 0.0);
    }

    #[test]
    fn sample_lerps_between_texels() {
        let mut r = [0u32; RAMP];
        r[100] = pack([0.0, 0.0, 0.0, 0.0]);
        r[101] = pack([1.0, 1.0, 1.0, 1.0]);
        let c = sample(&r, 100.5 / 255.0);
        assert!((c[3] - 0.5).abs() < 1e-4, "{c:?}");
        assert_eq!(sample(&r, 1.0), [0.0; 4], "t = 1 reads texel 255 twice");
    }

    #[test]
    fn object_bounding_box_maps_the_bbox_to_unit_square() {
        let g = Gradient::new(LINEAR, 1, PAD, [0.0, 0.0, 1.0, 0.0, 0.0, 0.0], &stops(&[(0.0, 0x000000ff), (1.0, 0xffffffff)]));
        let m = g.user_to_gradient([10.0, 20.0, 110.0, 70.0]).unwrap();
        let near = |a: (f32, f32), b: (f32, f32)| (a.0 - b.0).abs() < 1e-6 && (a.1 - b.1).abs() < 1e-6;
        assert!(near(m.apply(10.0, 20.0), (0.0, 0.0)));
        assert!(near(m.apply(110.0, 70.0), (1.0, 1.0)));
        assert!(g.user_to_gradient([0.0, 0.0, 0.0, 10.0]).is_none(), "zero-width bbox: not painted");
        let s = Shading { inv: m, gradient: &g };
        let c = s.at(60.0, 40.0);
        assert!((c[0] - 0.5).abs() < 2.0 / 255.0 && c[3] == 1.0, "{c:?}");
    }
}
