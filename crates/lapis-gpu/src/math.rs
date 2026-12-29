//! Formulas shared by both backends. This is the Rust version, matching shaders/vulkan/common.glsl and the per-primitive shaders **line by line**:
//! same operation order, using only the four operations, sqrt, floor / ceil / round, min / max and its own exp (no libm). Rust does not fuse a·b + c into a
//! multiply-add (only an explicit mul_add does), so the CPU reference is bit-identical on every platform. GPU differences (drivers may fuse multiply-adds, exp precision,
//! fixed-point texture filtering weights, 8-bit quantization before blending) are only a few low bits, and tests compare within a tolerance.

use crate::prim::*;

#[inline]
pub fn clamp(x: f32, lo: f32, hi: f32) -> f32 {
    // Same as GLSL clamp = min(max(x, lo), hi) (f32::clamp panics when lo > hi)
    x.max(lo).min(hi)
}

/// GLSL sign (sign of 0 is 0; f32::signum(0.0) is 1).
#[inline]
pub fn sign(x: f32) -> f32 {
    if x > 0.0 {
        1.0
    } else if x < 0.0 {
        -1.0
    } else {
        0.0
    }
}

/// Deterministic e^x (enough for x ≤ 0; 0 when x < −87): x = k·ln2 + r with |r| ≤ ln2/2, a degree-7 Taylor polynomial of r (relative error < 2e-7), times 2^k.
/// The shaders use the built-in exp (precision set by the driver; the difference is far below 1/255).
pub fn exp(x: f32) -> f32 {
    if x < -87.0 {
        return 0.0;
    }
    if x > 88.0 {
        return f32::INFINITY;
    }
    let k = (x * std::f32::consts::LOG2_E).round();
    // ln2 split into high and low parts (the high part's mantissa has only 16 bits, so k·LN2_HI is exact)
    const LN2_HI: f32 = 0.693_145_75;
    const LN2_LO: f32 = 1.428_606_8e-6;
    let r = (x - k * LN2_HI) - k * LN2_LO;
    let p = 1.0 + r * (1.0 + r * (0.5 + r * (1.0 / 6.0 + r * (1.0 / 24.0 + r * (1.0 / 120.0 + r * (1.0 / 720.0 + r * (1.0 / 5040.0)))))));
    let ki = k as i32;
    if ki < -126 {
        // Subnormal side: multiply in two steps
        return p * f32::from_bits(((ki + 126 + 127) as u32) << 23) * f32::from_bits(1 << 23);
    }
    p * f32::from_bits(((ki + 127) as u32) << 23)
}

/// GPUI's erf approximation (Abramowitz–Stegun 7.1.27, maximum error 5e-4).
#[inline]
pub fn erf(x: f32) -> f32 {
    let s = sign(x);
    let a = x.abs();
    let r1 = 1.0 + (0.278393 + (0.230389 + (0.000972 + 0.078108 * a) * a) * a) * a;
    let r2 = r1 * r1;
    s - s / (r2 * r2)
}

#[inline]
pub fn gaussian(x: f32, sigma: f32) -> f32 {
    exp(-(x * x) / (2.0 * sigma * sigma)) / (2.506_628_3 * sigma)
}

/// Signed distance of a rounded rect (pixels; negative inside). When the four corners are equal or none exceeds half the width / height, the radius is picked by the point's quadrant and capped at half width / height;
/// otherwise (unequal corners with one over half: rounded-t-full after CSS scaling and the like) rrect_sdf_corners.
pub fn rrect_sdf(px: f32, py: f32, b: &Bounds, r: &Corners) -> f32 {
    let hx = b.w * 0.5;
    let hy = b.h * 0.5;
    let half = hx.min(hy);
    let uniform = r.tr == r.tl && r.br == r.tl && r.bl == r.tl;
    if !uniform && r.tl.max(r.tr).max(r.br.max(r.bl)) > half {
        return rrect_sdf_corners(px, py, b, r);
    }
    let dx = px - (b.x + hx);
    let dy = py - (b.y + hy);
    let mut rad = if dx < 0.0 {
        if dy < 0.0 {
            r.tl
        } else {
            r.bl
        }
    } else if dy < 0.0 {
        r.tr
    } else {
        r.br
    };
    rad = rad.min(half);
    let qx = dx.abs() - hx + rad;
    let qy = dy.abs() - hy + rad;
    let mx = qx.max(0.0);
    let my = qy.max(0.0);
    (mx * mx + my * my).sqrt() + qx.max(qy).min(0.0) - rad
}

/// Rounded rect distance where a corner radius may exceed half the width / height (radii already scaled per CSS so adjacent corners on an edge sum to at most its length): the rect distance, and inside a corner's
/// r × r square the maximum with that corner's circle (all squares containing the point, i.e. intersection). Same rule as the coverage of the CPU reference in crates/lapis.
pub fn rrect_sdf_corners(px: f32, py: f32, b: &Bounds, r: &Corners) -> f32 {
    let (x0, y0) = (b.x, b.y);
    let hx = b.w * 0.5;
    let hy = b.h * 0.5;
    let bx = (px - (x0 + hx)).abs() - hx;
    let by = (py - (y0 + hy)).abs() - hy;
    let mx = bx.max(0.0);
    let my = by.max(0.0);
    let d = (mx * mx + my * my).sqrt() + bx.max(by).min(0.0);
    d.max(corner_distance(px, py, b, r))
}

// Negative infinity is the identity for intersection by max when the
// sample lies outside every corner square.
fn corner_distance(px: f32, py: f32, b: &Bounds, r: &Corners) -> f32 {
    let (x0, y0, x1, y1) = (b.x, b.y, b.x + b.w, b.y + b.h);
    let mut d = f32::NEG_INFINITY;
    let arc = |cx: f32, cy: f32, rad: f32| ((px - cx) * (px - cx) + (py - cy) * (py - cy)).sqrt() - rad;
    if r.tl > 0.0 && px < x0 + r.tl && py < y0 + r.tl {
        d = d.max(arc(x0 + r.tl, y0 + r.tl, r.tl));
    }
    if r.tr > 0.0 && px > x1 - r.tr && py < y0 + r.tr {
        d = d.max(arc(x1 - r.tr, y0 + r.tr, r.tr));
    }
    if r.br > 0.0 && px > x1 - r.br && py > y1 - r.br {
        d = d.max(arc(x1 - r.br, y1 - r.br, r.br));
    }
    if r.bl > 0.0 && px < x0 + r.bl && py > y1 - r.bl {
        d = d.max(arc(x0 + r.bl, y1 - r.bl, r.bl));
    }
    d
}

/// Distance → coverage (linear over ±0.5 around the edge from the pixel center; on a straight edge it equals area coverage exactly).
#[inline]
pub fn coverage(sdf: f32) -> f32 {
    clamp(0.5 - sdf, 0.0, 1.0)
}

/// Rounded part of the clip: coverage at pixel center (px, py) (1 without a rounded clip).
#[inline]
pub fn mask_coverage(m: &ContentMask, px: f32, py: f32) -> f32 {
    if m.rrect.w > 0.0 {
        coverage(rrect_sdf(px, py, &m.rrect, &m.radii))
    } else {
        1.0
    }
}

/// Whole-pixel raster range [x0, x1) × [y0, y1): the bounds rounded outward and intersected with the clip rect and the target (the vertex shader emits exactly this rect,
/// so both backends touch the same pixel set). Empty when x0 ≥ x1 or y0 ≥ y1.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PixRect {
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
}

impl PixRect {
    pub fn is_empty(&self) -> bool {
        self.x0 >= self.x1 || self.y0 >= self.y1
    }
    pub fn overlaps(&self, o: &PixRect) -> bool {
        self.x0 < o.x1 && o.x0 < self.x1 && self.y0 < o.y1 && o.y0 < self.y1
    }
}

/// Same as raster_rect in common.glsl: (x0, y0, x1, y1) are f32 bounds, grown by `pad` pixels, floor / ceil, then intersected with the clip.
pub fn raster_rect(x0: f32, y0: f32, x1: f32, y1: f32, pad: f32, m: &ContentMask) -> [f32; 4] {
    [
        (x0 - pad).floor().max(m.x0),
        (y0 - pad).floor().max(m.y0),
        (x1 + pad).ceil().min(m.x1),
        (y1 + pad).ceil().min(m.y1),
    ]
}

pub(crate) fn to_pix(r: [f32; 4], tw: u32, th: u32) -> PixRect {
    PixRect { x0: (r[0].max(0.0)) as i32, y0: (r[1].max(0.0)) as i32, x1: (r[2].min(tw as f32)) as i32, y1: (r[3].min(th as f32)) as i32 }
}

/// How far each primitive grows (half a pixel of antialiasing rounds outward to 1 pixel; shadows use 3σ).
pub fn quad_rect(q: &Quad, tw: u32, th: u32) -> PixRect {
    let b = &q.bounds;
    to_pix(raster_rect(b.x, b.y, b.x + b.w, b.y + b.h, 1.0, &q.mask), tw, th)
}

pub fn shadow_rect(s: &Shadow, tw: u32, th: u32) -> PixRect {
    let b = &s.bounds;
    to_pix(raster_rect(b.x, b.y, b.x + b.w, b.y + b.h, 3.0 * s.sigma + 1.0, &s.mask), tw, th)
}

pub fn mono_rect(m: &MonoSprite, tw: u32, th: u32) -> PixRect {
    let b = &m.bounds;
    to_pix(raster_rect(b.x, b.y, b.x + b.w, b.y + b.h, 1.0, &m.mask), tw, th)
}

pub fn poly_rect(p: &PolySprite, tw: u32, th: u32) -> PixRect {
    let b = &p.bounds;
    to_pix(raster_rect(b.x, b.y, b.x + b.w, b.y + b.h, 1.0, &p.mask), tw, th)
}

/// Path sprite: `bounds` is on whole pixels, no growth needed (floor / ceil already cover partially covered pixels)
pub fn path_rect(p: &PathSprite, tw: u32, th: u32) -> PixRect {
    let b = &p.bounds;
    to_pix(raster_rect(b.x, b.y, b.x + b.w, b.y + b.h, 0.0, &p.mask), tw, th)
}

/// Per-texel sampling (path mask): target pixel center → integer texel in `src`, i.e. [`sprite_uv`] then floor (clamped inside `src`)
#[inline]
pub fn texel_of(b: &Bounds, src: &Bounds, px: f32, py: f32) -> (i32, i32) {
    let (u, v) = sprite_uv(b, src, px, py);
    (u.floor() as i32, v.floor() as i32)
}

/// Paint of a path sprite (same as `path_paint` in the path_sprite shader): solid, or a gradient (device pixel center → gradient space → t → spread →
/// color ramp sample, formulas in [`lapis_path::paint`]), times opacity (`color.a`). Transparent if the ramp index is out of range (should not happen)
pub fn path_paint(p: &PathSprite, ramps: &[lapis_path::paint::Ramp], x: f32, y: f32) -> Rgba {
    use lapis_path::paint;
    if p.paint[0] == 0.0 {
        return p.color;
    }
    let gx = p.inv[0] * x + p.inv[2] * y + p.inv_t[0];
    let gy = p.inv[1] * x + p.inv[3] * y + p.inv_t[1];
    let t = if p.paint[0] == 2.0 { paint::radial_t(p.geom, p.paint[3], gx, gy) } else { paint::linear_t(p.geom, gx, gy) };
    let t = paint::spread(t, p.paint[1] as u32);
    let Some(r) = ramps.get(p.paint[2] as usize / paint::RAMP) else { return Rgba::TRANSPARENT };
    let c = paint::sample(r, t);
    Rgba { r: c[0], g: c[1], b: c[2], a: c[3] }.scale(p.color.a)
}

/// Bounds of a layer's four transformed corners (the vertex shader emits the same axis-aligned rect; pixels outside the layer sample 0 and are unchanged by blending).
pub fn composite_rect(c: &Composite, tw: u32, th: u32) -> PixRect {
    let (mut x0, mut y0, mut x1, mut y1) = (f32::INFINITY, f32::INFINITY, f32::NEG_INFINITY, f32::NEG_INFINITY);
    for k in 0..4 {
        let lx = if k & 1 == 0 { 0.0 } else { c.size[0] };
        let ly = if k < 2 { 0.0 } else { c.size[1] };
        let (lx, ly) = (lx - c.inv_t[0] * c.pivoted, ly - c.inv_t[1] * c.pivoted);
        let x = c.fwd[0] * lx + c.fwd[2] * ly + c.fwd_t[0];
        let y = c.fwd[1] * lx + c.fwd[3] * ly + c.fwd_t[1];
        x0 = x0.min(x);
        y0 = y0.min(y);
        x1 = x1.max(x);
        y1 = y1.max(y);
    }
    to_pix(raster_rect(x0, y0, x1, y1, 1.0, &c.mask), tw, th)
}

// ───────── Fragment formulas of each primitive (return premultiplied color) ─────────

pub(crate) fn pixel_area(b: &Bounds, x: f32, y: f32) -> f32 {
    let span = |p: f32, lo: f32, size: f32| ((p + 0.5).min(lo + size) - (p - 0.5).max(lo)).max(0.);
    span(x, b.x, b.w) * span(y, b.y, b.h)
}

fn quad_coverage(x: f32, y: f32, b: &Bounds, r: &Corners, area: bool) -> f32 {
    if area {
        let d = corner_distance(x, y, b, r);
        return if d.is_finite() { coverage(d) } else { pixel_area(b, x, y) };
    }
    if *r == Corners::ZERO && (b.w < 1. || b.h < 1.) {
        // The nearest edge alone overestimates a subpixel rule.
        return pixel_area(b, x, y);
    }
    coverage(rrect_sdf(x, y, b, r))
}

pub fn quad_color(q: &Quad, px: f32, py: f32) -> Rgba {
    quad_fill(q, px, py, false).scale(mask_coverage(&q.mask, px, py))
}

pub(crate) fn quad_fill(q: &Quad, px: f32, py: f32, area: bool) -> Rgba {
    let outer = quad_coverage(px, py, &q.bounds, &q.radii, area);
    let e = &q.border;
    let mut col = q.background;
    if e.top > 0.0 || e.right > 0.0 || e.bottom > 0.0 || e.left > 0.0 {
        let ib = Bounds::new(q.bounds.x + e.left, q.bounds.y + e.top, q.bounds.w - e.left - e.right, q.bounds.h - e.top - e.bottom);
        let r = &q.radii;
        let ir = Corners {
            tl: (r.tl - e.left.max(e.top)).max(0.0),
            tr: (r.tr - e.right.max(e.top)).max(0.0),
            br: (r.br - e.right.max(e.bottom)).max(0.0),
            bl: (r.bl - e.left.max(e.bottom)).max(0.0),
        };
        let inner = if ib.w > 0.0 && ib.h > 0.0 { quad_coverage(px, py, &ib, &ir, area) } else { 0.0 };
        // Lapis emits the border separately. The hole lies entirely inside
        // the outer box, even when a pixel straddles both edges.
        if area && col == Rgba::TRANSPARENT {
            return q.border_color.scale((outer - inner).max(0.));
        }
        // Border (coverage 1 − inner) source-over on the background
        let band = 1.0 - inner;
        let bc = &q.border_color;
        let keep = 1.0 - bc.a * band;
        col = Rgba { r: bc.r * band + col.r * keep, g: bc.g * band + col.g * keep, b: bc.b * band + col.b * keep, a: bc.a * band + col.a * keep };
    }
    col.scale(outer)
}

/// Each sample row intersects two independent arcs. A fitted radius can
/// cross the centre line, so the fragment's quadrant cannot select either arc.
fn blur_along_x(x: f32, y: f32, sigma: f32, r: &Corners, hx: f32, hy: f32) -> f32 {
    let extent = |top: f32, bottom: f32| {
        let (radius, distance) = if hy + y < top { (top, hy + y) } else { (bottom, hy - y) };
        let delta = (distance - radius).min(0.0);
        hx - radius + (radius * radius - delta * delta).max(0.0).sqrt()
    };
    let k = 0.707_106_77 / sigma;
    let lo = 0.5 + 0.5 * erf((x - extent(r.tr, r.br)) * k);
    let hi = 0.5 + 0.5 * erf((x + extent(r.tl, r.bl)) * k);
    hi - lo
}

pub fn shadow_alpha(s: &Shadow, px: f32, py: f32) -> f32 {
    shadow_fill(s, px, py) * mask_coverage(&s.mask, px, py)
}

pub(crate) fn shadow_fill(s: &Shadow, px: f32, py: f32) -> f32 {
    let b = &s.bounds;
    let sigma = s.sigma;
    let mut alpha;
    if sigma < 0.05 {
        // No blur: just the rounded rect
        alpha = coverage(rrect_sdf(px, py, b, &s.radii));
    } else {
        let hx = b.w * 0.5;
        let hy = b.h * 0.5;
        let x = px - (b.x + hx);
        let y = py - (b.y + hy);
        let r = &s.radii;
        // The y integral uses 4 midpoint samples, only within ±3σ (GPUI's shadow_fragment)
        let low = y - hy;
        let high = y + hy;
        let start = clamp(-3.0 * sigma, low, high);
        let end = clamp(3.0 * sigma, low, high);
        let step = (end - start) / 4.0;
        let mut t = start + step * 0.5;
        alpha = 0.0;
        for _ in 0..4 {
            alpha += blur_along_x(x, y - t, sigma, r, hx, hy) * gaussian(t, sigma) * step;
            t += step;
        }
    }
    if s.cutout.w > 0.0 {
        alpha *= 1.0 - coverage(rrect_sdf(px, py, &s.cutout, &s.cutout_radii));
    }
    alpha
}

/// Edge coverage of the target rect (sub-pixel edges of sprites; square corners).
#[inline]
pub fn rect_coverage(b: &Bounds, px: f32, py: f32) -> f32 {
    coverage(rrect_sdf(px, py, b, &Corners::ZERO))
}

pub(crate) fn sprite_coords(b: &Bounds, src: &Bounds, px: f32, py: f32) -> (f32, f32) {
    let u = src.x + (px - b.x) * (src.w / b.w);
    let v = src.y + (py - b.y) * (src.h / b.h);
    (u, v)
}

/// Sprite sample point: target pixel center → texel coordinate in `src` (texel rect), clamped within the centers of the outermost texels (no bleeding into neighbors).
#[inline]
pub fn sprite_uv(b: &Bounds, src: &Bounds, px: f32, py: f32) -> (f32, f32) {
    let (u, v) = sprite_coords(b, src, px, py);
    (clamp(u, src.x + 0.5, src.x + src.w - 0.5), clamp(v, src.y + 0.5, src.y + src.h - 0.5))
}

/// Four texels and weights of bilinear sampling (texel coordinates: texel i is centered at i + 0.5).
#[inline]
pub fn bilinear(u: f32, v: f32) -> (i32, i32, f32, f32) {
    let fu = u - 0.5;
    let fv = v - 0.5;
    let iu = fu.floor();
    let iv = fv.floor();
    (iu as i32, iv as i32, fu - iu, fv - iv)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exp_is_accurate() {
        let mut x = -87.0f32;
        while x <= 10.0 {
            let (a, b) = (exp(x) as f64, (x as f64).exp());
            assert!(((a - b) / b).abs() < 4e-7, "exp({x}) = {a} vs {b}");
            x += 0.0137;
        }
        assert_eq!(exp(0.0), 1.0);
        assert_eq!(exp(-100.0), 0.0);
    }

    #[test]
    fn erf_matches_known_values() {
        for (x, want) in [(0.0f32, 0.0f32), (0.5, 0.520_499_9), (1.0, 0.842_700_8), (2.0, 0.995_322_3), (-1.0, -0.842_700_8)] {
            assert!((erf(x) - want).abs() < 5e-4, "erf({x}) = {}", erf(x));
        }
    }

    #[test]
    fn rrect_sdf_basics() {
        let b = Bounds::new(10.0, 10.0, 20.0, 10.0);
        let r = Corners::all(4.0);
        assert_eq!(rrect_sdf(20.0, 15.0, &b, &r), -5.0);
        assert_eq!(rrect_sdf(31.0, 15.0, &b, &r), 1.0);
        // Corner: center (14, 14), radius 4
        let d = rrect_sdf(10.0, 10.0, &b, &r);
        assert!((d - (32f32.sqrt() - 4.0)).abs() < 1e-5);
        // A radius over half the height is capped to half the height (capsule)
        assert!((rrect_sdf(10.0, 15.0, &b, &Corners::all(50.0))).abs() < 1e-5);
        // On a straight edge coverage is area coverage
        assert!((coverage(rrect_sdf(30.5 - 0.25, 15.0, &b, &r)) - 0.25).abs() < 1e-6);
    }

    #[test]
    fn shadow_alpha_shape() {
        // Center of a large rect near 1, about 0.5 on the edge, near 0 at 3σ outside
        let s = Shadow::new(Bounds::new(0.0, 0.0, 200.0, 200.0), Corners::ZERO, 4.0, Rgba { r: 0.0, g: 0.0, b: 0.0, a: 1.0 }, ContentMask::NONE);
        assert!((shadow_alpha(&s, 100.0, 100.0) - 1.0).abs() < 0.01);
        assert!((shadow_alpha(&s, 0.0, 100.0) - 0.5).abs() < 0.01);
        assert!(shadow_alpha(&s, -12.0, 100.0) < 0.005);
        // Without blur it is the rounded rect coverage
        let s0 = Shadow { sigma: 0.0, ..s };
        assert_eq!(shadow_alpha(&s0, 100.0, 100.0), 1.0);
        assert_eq!(shadow_alpha(&s0, -1.0, 100.0), 0.0);
    }

    /// Shader structs are as large as the Rust primitives: counts the vec4 of each struct in shaders/vulkan/*.glsl (ContentMask counts as 3).
    #[test]
    fn shader_structs_match_rust_layout() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/shaders/vulkan/");
        let sizes = [
            ("quad.glsl", "Quad", std::mem::size_of::<Quad>()),
            ("shadow.glsl", "Shadow", std::mem::size_of::<Shadow>()),
            ("mono.glsl", "MonoSprite", std::mem::size_of::<MonoSprite>()),
            ("poly.glsl", "PolySprite", std::mem::size_of::<PolySprite>()),
            ("composite.glsl", "Composite", std::mem::size_of::<Composite>()),
            ("path_sprite.glsl", "PathSprite", std::mem::size_of::<PathSprite>()),
            ("common.glsl", "ContentMask", std::mem::size_of::<ContentMask>()),
        ];
        for (file, name, size) in sizes {
            let src = std::fs::read_to_string(format!("{dir}{file}")).unwrap();
            let start = src.find(&format!("struct {name} {{")).unwrap_or_else(|| panic!("{name} in {file}"));
            let body = &src[start..start + src[start..].find("};").unwrap()];
            let mut n = 0;
            for line in body.lines().skip(1) {
                let t = line.trim_start();
                if t.starts_with("vec4 ") {
                    n += 16;
                } else if t.starts_with("ContentMask ") {
                    n += 48;
                } else if !t.is_empty() && !t.starts_with("//") {
                    panic!("{file}: unexpected field `{t}` (only vec4 / ContentMask keep std430 = repr(C))");
                }
            }
            assert_eq!(n, size, "{name}: shader {n} bytes, Rust {size} bytes");
        }
    }
}
