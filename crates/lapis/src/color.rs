//! Color interpolation and angles.
//!
//! - Color transitions interpolate in premultiplied-alpha OKLab: the channels are (L·α, a·α, b·α, α).
//! - Only IEEE add, subtract, multiply, divide: sRGB decode is x² · (x²)^(1/5); fifth and cube roots use Newton iteration from fixed starts; encode binary-searches the 256-entry decode table for the nearest byte,
//!   so byte → OKLab → byte restores every byte.
//! - Angles: sinDeg / cosDeg reduce by 90° quadrant and use Taylor series; 0°, 90°, 180°, 270° are exact.

use crate::num::sat;
use std::sync::OnceLock;

fn lut() -> &'static [f64; 256] {
    static LUT: OnceLock<[f64; 256]> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut t = [0.0; 256];
        for (i, v) in t.iter_mut().enumerate() {
            *v = decode_byte(i as f64 / 255.0);
        }
        t
    })
}

fn decode_byte(c: f64) -> f64 {
    if c <= 0.04045 {
        return c / 12.92;
    }
    let x = (c + 0.055) / 1.055;
    let x2 = x * x;
    x2 * root5(x2)
}

/// a^(1/5), 0 < a ≤ 1: Newton iteration y ← (4y + a / y⁴) / 5 from 1.
fn root5(a: f64) -> f64 {
    if a <= 0.0 {
        return 0.0;
    }
    let mut y = 1.0;
    for _ in 0..100 {
        let y2 = y * y;
        let n = (4.0 * y + a / (y2 * y2)) / 5.0;
        if n >= y || n.is_nan() {
            break;
        }
        y = n;
    }
    y
}

/// Cube root: Newton iteration y ← (2y + x / y²) / 3 from max(x, 1); x ≤ 0 gives −cbrt(−x).
pub fn cbrt(x: f64) -> f64 {
    if x == 0.0 {
        return 0.0;
    }
    if x < 0.0 {
        return -cbrt(-x);
    }
    let mut y = if x > 1.0 { x } else { 1.0 };
    for _ in 0..200 {
        let n = (2.0 * y + x / (y * y)) / 3.0;
        if n >= y || n.is_nan() {
            break;
        }
        y = n;
    }
    y
}

/// Linear light → nearest byte (binary search of the decode table; midpoints are the boundaries).
fn encode(v: f64) -> u32 {
    if v <= 0.0 || v.is_nan() {
        return 0;
    }
    if v >= 1.0 {
        return 255;
    }
    let lut = lut();
    let mut lo: u32 = 0;
    let mut hi: u32 = 255;
    while lo < hi {
        let m = (lo + hi + 1) >> 1;
        let mid = (lut[(m - 1) as usize] + lut[m as usize]) / 2.0;
        if v >= mid {
            lo = m;
        } else {
            hi = m - 1;
        }
    }
    lo
}

/// 0xRRGGBBAA → premultiplied OKLab (L·α, a·α, b·α, α).
pub fn to_lab(c: u32) -> [f64; 4] {
    let alpha = (c & 255) as f64 / 255.0;
    if alpha == 0.0 {
        return [0.0; 4];
    }
    let lut = lut();
    let r = lut[((c >> 24) & 255) as usize];
    let g = lut[((c >> 16) & 255) as usize];
    let b = lut[((c >> 8) & 255) as usize];
    let l = cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    let m = cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    let s = cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    [
        (0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s) * alpha,
        (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s) * alpha,
        (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s) * alpha,
        alpha,
    ]
}

/// Premultiplied OKLab → 0xRRGGBBAA (alpha clamped to [0, 1], out-of-gamut linear values clamped to [0, 1]).
pub fn from_lab(pl: f64, pa: f64, pb: f64, alpha0: f64) -> u32 {
    let alpha = alpha0.clamp(0.0, 1.0);
    let a8 = sat((alpha * 255.0 + 0.5).floor()) as u32;
    if a8 == 0 {
        return 0;
    }
    let ll = pl / alpha;
    let aa = pa / alpha;
    let bb = pb / alpha;
    let l1 = ll + 0.3963377774 * aa + 0.2158037573 * bb;
    let m1 = ll - 0.1055613458 * aa - 0.0638541728 * bb;
    let s1 = ll - 0.0894841775 * aa - 1.291485548 * bb;
    let l = l1 * l1 * l1;
    let m = m1 * m1 * m1;
    let s = s1 * s1 * s1;
    let r = encode(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s);
    let g = encode(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s);
    let b = encode(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s);
    (r << 24) | (g << 16) | (b << 8) | a8
}

/// The color at t between a and b (test interface lapis_mix_color; same interpolation as the compositor).
pub fn mix(a: u32, b: u32, t: f64) -> u32 {
    let pa = to_lab(a);
    let pb = to_lab(b);
    let v0 = pa[0] + (pb[0] - pa[0]) * t;
    let v1 = pa[1] + (pb[1] - pa[1]) * t;
    let v2 = pa[2] + (pb[2] - pa[2]) * t;
    let v3 = pa[3] + (pb[3] - pa[3]) * t;
    from_lab(v0, v1, v2, v3)
}

// ───────── Angles ─────────

/// Reduce to [0, 360).
pub fn wrap_deg(d: f32) -> f32 {
    if (0.0..360.0).contains(&d) {
        return d;
    }
    let k = (d / 360.0).floor();
    let r = d - k * 360.0;
    if r >= 360.0 {
        r - 360.0
    } else if r < 0.0 {
        r + 360.0
    } else {
        r
    }
}

pub fn sin_deg(d: f32) -> f32 {
    let x = wrap_deg(d);
    let q = (x / 90.0).floor() as u32;
    let r = x - q as f32 * 90.0;
    match q {
        0 => sin_small(r),
        1 => cos_small(r),
        2 => -sin_small(r),
        _ => -cos_small(r),
    }
}

pub fn cos_deg(d: f32) -> f32 {
    sin_deg(d + 90.0)
}

fn sin_small(r: f32) -> f32 {
    if r > 45.0 {
        return cos_taylor((90.0 - r) * (core::f32::consts::PI / 180.0));
    }
    sin_taylor(r * (core::f32::consts::PI / 180.0))
}

fn cos_small(r: f32) -> f32 {
    if r > 45.0 {
        return sin_taylor((90.0 - r) * (core::f32::consts::PI / 180.0));
    }
    cos_taylor(r * (core::f32::consts::PI / 180.0))
}

fn sin_taylor(x: f32) -> f32 {
    let x2 = x * x;
    x * (1.0 - x2 / 6.0 * (1.0 - x2 / 20.0 * (1.0 - x2 / 42.0 * (1.0 - x2 / 72.0 * (1.0 - x2 / 110.0 * (1.0 - x2 / 156.0))))))
}

fn cos_taylor(x: f32) -> f32 {
    let x2 = x * x;
    1.0 - x2 / 2.0 * (1.0 - x2 / 12.0 * (1.0 - x2 / 30.0 * (1.0 - x2 / 56.0 * (1.0 - x2 / 90.0 * (1.0 - x2 / 132.0)))))
}
