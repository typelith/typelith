//! Coverage meshes and CPU raster: the data and formulas of "triangles → R8 coverage" shared by the three backends.
//!
//! - [`CoverVertex`] / [`CoverMesh`]: a triangle list without indices (3 vertices per triangle), coordinates in **device pixels**, snapped to a 1/256 grid.
//!   Each vertex of an inner triangle carries signed distances to the lines of its three edges (boundary edges only, others [`FAR`]); the outer edge band (1 pixel outward from each boundary edge) carries the segment endpoints.
//!   `#[repr(C)]`, f32 only: the GPU vertex buffer is these bytes (lapis-gpu's PathCover pipeline).
//! - [`build`]: snaps triangles (already in device pixels), finds boundary edges, computes distances, makes the edge bands.
//! - [`raster`]: CPU reference (the `reference` renderer and lapis-gpu's CPU backend call it): integer edge functions (1/256 grid) + the top-left rule test pixel centers,
//!   coverage computed by the formulas below, rounded to 8 bits, then MAX. Only integers, arithmetic, sqrt, floor and min / max: bit-identical across platforms.
//!
//! Coverage: inside `clamp(0.5 + min(d0, d1, d2), 0, 1)`; edge band `clamp(0.5 − distance to segment, 0, 1)`; both times `hair` (actual width of a hairline,
//! else 1). Rounding is monotonic, so "round each fragment then MAX" equals "MAX then round", matching the GPU's R8 MAX blend.

/// "Distance" of an edge that is not a boundary edge
pub const FAR: f32 = 1.0e4;
/// Snapping grid: 1/256 device pixel
pub const SUBPIXEL: f32 = 256.0;

/// A vertex of a coverage mesh (48 bytes; layout of the GPU vertex buffer: `PathVertex` in the shaders).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, Default, PartialEq)]
pub struct CoverVertex {
    /// Device pixels (snapped to 1/256)
    pub x: f32,
    pub y: f32,
    /// Inner triangles: signed distances to the lines of the three edges (edge k = vertex k → vertex k+1) (positive inside, device pixels); [`FAR`] for non-boundary edges
    pub d: [f32; 3],
    /// 0 = inner triangle, 1 = outer edge band
    pub kind: f32,
    /// Edge band: the two endpoints of the boundary edge (ax, ay, bx, by, device pixels); unused in inner triangles
    pub seg: [f32; 4],
    /// Coverage multiplier (actual width of a hairline < 1; else 1)
    pub hair: f32,
    pub _pad: f32,
}

const _: () = assert!(core::mem::size_of::<CoverVertex>() == 48);

/// A coverage mesh: triangle list (`vertices.len()` is a multiple of 3) and bounding box (device pixels, integers, right and bottom exclusive).
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CoverMesh {
    pub vertices: Vec<CoverVertex>,
    /// [x0, y0, x1, y1]: whole-pixel bounding box of all vertices (including edge bands); [0, 0, 0, 0] for an empty mesh
    pub bounds: [i32; 4],
}

impl CoverMesh {
    pub fn is_empty(&self) -> bool {
        self.vertices.is_empty()
    }
    pub fn triangle_count(&self) -> usize {
        self.vertices.len() / 3
    }
    /// Whole-pixel translation (the snapping grid aligns with integers, so it stays on the grid)
    pub fn translate(&mut self, dx: i32, dy: i32) {
        let (fx, fy) = (dx as f32, dy as f32);
        for v in &mut self.vertices {
            v.x += fx;
            v.y += fy;
            if v.kind != 0.0 {
                v.seg[0] += fx;
                v.seg[1] += fy;
                v.seg[2] += fx;
                v.seg[3] += fy;
            }
        }
        if !self.vertices.is_empty() {
            self.bounds = [self.bounds[0] + dx, self.bounds[1] + dy, self.bounds[2] + dx, self.bounds[3] + dy];
        }
    }
}

/// 2×3 affine transform: (x, y) → (a·x + c·y + tx, b·x + d·y + ty) (as CSS matrix(a, b, c, d, tx, ty) and m[6] of SetPath).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Affine {
    pub a: f32,
    pub b: f32,
    pub c: f32,
    pub d: f32,
    pub tx: f32,
    pub ty: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Rect {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Rect {
    pub fn new(x: f32, y: f32, w: f32, h: f32) -> Self {
        Rect { x, y, w, h }
    }
    pub fn right(&self) -> f32 {
        self.x + self.w
    }
    pub fn bottom(&self) -> f32 {
        self.y + self.h
    }
    pub fn intersect(&self, o: &Rect) -> Rect {
        let x = self.x.max(o.x);
        let y = self.y.max(o.y);
        let r = self.right().min(o.right());
        let b = self.bottom().min(o.bottom());
        Rect { x, y, w: (r - x).max(0.0), h: (b - y).max(0.0) }
    }
}

impl Default for Affine {
    fn default() -> Self {
        Affine::IDENTITY
    }
}

impl Affine {
    pub fn translate(x: f32, y: f32) -> Self {
        Self { tx: x, ty: y, ..Self::IDENTITY }
    }
    /// Bounding rectangle of a transformed rectangle.
    pub fn apply_rect(&self, r: &Rect) -> Rect {
        let pts = [self.apply(r.x, r.y), self.apply(r.right(), r.y), self.apply(r.x, r.bottom()), self.apply(r.right(), r.bottom())];
        let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
        for (x, y) in pts {
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
        }
        Rect::new(x0, y0, x1 - x0, y1 - y0)
    }
    /// Rotate clockwise about (px, py) (y down, so as CSS rotate; the caller gives cos and sin, the compositor uses deterministic sin / cos), then scale about the same point.
    pub fn rotate_scale_about(px: f32, py: f32, cos: f32, sin: f32, sx: f32, sy: f32) -> Affine {
        // M = T(p) · R · S · T(−p)
        let (a, b, c, d) = (cos * sx, sin * sx, -sin * sy, cos * sy);
        Affine { a, b, c, d, tx: px - (a * px + c * py), ty: py - (b * px + d * py) }
    }
    pub const IDENTITY: Affine = Affine { a: 1.0, b: 0.0, c: 0.0, d: 1.0, tx: 0.0, ty: 0.0 };
    pub fn new(m: [f32; 6]) -> Affine {
        Affine { a: m[0], b: m[1], c: m[2], d: m[3], tx: m[4], ty: m[5] }
    }
    pub fn scale_translate(sx: f32, sy: f32, tx: f32, ty: f32) -> Affine {
        Affine { a: sx, b: 0.0, c: 0.0, d: sy, tx, ty }
    }
    #[inline]
    pub fn apply(&self, x: f32, y: f32) -> (f32, f32) {
        (self.a * x + self.c * y + self.tx, self.b * x + self.d * y + self.ty)
    }
    /// First `self` then `n`
    pub fn then(&self, n: &Affine) -> Affine {
        Affine {
            a: n.a * self.a + n.c * self.b,
            b: n.b * self.a + n.d * self.b,
            c: n.a * self.c + n.c * self.d,
            d: n.b * self.c + n.d * self.d,
            tx: n.a * self.tx + n.c * self.ty + n.tx,
            ty: n.b * self.tx + n.d * self.ty + n.ty,
        }
    }
    pub fn invert(&self) -> Option<Affine> {
        let det = self.a * self.d - self.b * self.c;
        if det.abs() < 1e-12 || !det.is_finite() {
            return None;
        }
        let k = 1.0 / det;
        let (a, b, c, d) = (self.d * k, -self.b * k, -self.c * k, self.a * k);
        Some(Affine { a, b, c, d, tx: -(a * self.tx + c * self.ty), ty: -(b * self.tx + d * self.ty) })
    }
    /// Maximum scale factor (largest singular value of the linear part): for flattening tolerance and scale steps
    pub fn max_scale(&self) -> f32 {
        let (a, b, c, d) = (self.a as f64, self.b as f64, self.c as f64, self.d as f64);
        let s1 = a * a + b * b + c * c + d * d;
        let det = a * d - b * c;
        let disc = (s1 * s1 - 4.0 * det * det).max(0.0).sqrt();
        (((s1 + disc) * 0.5).sqrt()) as f32
    }
}

/// Snap to the 1/256 grid (fixed point 24.8)
#[inline]
pub fn snap(v: f32) -> i32 {
    let s = v * SUBPIXEL;
    if s.is_finite() {
        // Clamp so extreme coordinates do not overflow integer arithmetic (±4M pixels, far beyond any target)
        (s + 0.5).floor().clamp(-1.0e9, 1.0e9) as i32
    } else {
        0
    }
}

#[inline]
fn unsnap(v: i32) -> f32 {
    v as f32 / SUBPIXEL
}

fn band(seg: [f32; 4], tx: f32, ty: f32, nx: f32, ny: f32, hair: f32) -> [CoverVertex; 6] {
    let [ux, uy, vx, vy] = seg;
    let a = (ux - tx, uy - ty);
    let b = (vx + tx, vy + ty);
    let c = (b.0 + nx, b.1 + ny);
    let d = (a.0 + nx, a.1 + ny);
    [a, b, c, a, c, d].map(|(x, y)| CoverVertex {
        x: unsnap(snap(x)), y: unsnap(snap(y)), d: [FAR; 3], kind: 1.0, seg, hair, _pad: 0.0,
    })
}

impl CoverMesh {
    /// Move a build() result whose snapped input moved by exactly (dx, dy).
    /// Re-evaluate the fringe at the new origin: f32 rounding before the final
    /// snap can shift a sloped corner by one grid unit.
    pub fn move_snapped(&mut self, dx: i32, dy: i32) {
        self.translate(dx, dy);
        let start = self.vertices.partition_point(|v| v.kind == 0.);
        for edge in self.vertices[start..].as_chunks_mut::<6>().0 {
            let [ux, uy, vx, vy] = edge[0].seg;
            let (ex, ey) = (vx - ux, vy - uy);
            let len = (ex * ex + ey * ey).sqrt();
            let (tx, ty) = (ex / len, ey / len);
            // Vertices 0 and 5 span the outward unit normal, snapped to 1/256.
            let outward = tx * (edge[5].y - edge[0].y) - ty * (edge[5].x - edge[0].x);
            let (nx, ny) = if outward > 0. { (-ty, tx) } else { (ty, -tx) };
            *edge = band(edge[0].seg, tx, ty, nx, ny, edge[0].hair);
        }
        if !self.vertices.is_empty() { self.bounds = bounds_of(&self.vertices); }
    }
}

/// Make a coverage mesh from device-pixel triangles (`tris.len()` is a multiple of 3): snap to 1/256, drop degenerate triangles, edges that occur once (paired by snapped
/// positions) are boundary edges, inner triangles carry distances to boundary edge lines, each boundary edge gets a 1 pixel outward band. `hair` is the coverage multiplier (hairlines).
pub fn build(tris: &[[f32; 2]], hair: f32) -> CoverMesh {
    use std::collections::HashMap;
    let n = tris.len() / 3;
    let mut snapped: Vec<[(i32, i32); 3]> = Vec::with_capacity(n);
    for t in tris.as_chunks::<3>().0 {
        let p = [(snap(t[0][0]), snap(t[0][1])), (snap(t[1][0]), snap(t[1][1])), (snap(t[2][0]), snap(t[2][1]))];
        if area2(p[0], p[1], p[2]) != 0 {
            snapped.push(p);
        }
    }
    let key = |a: (i32, i32), b: (i32, i32)| if a <= b { (a, b) } else { (b, a) };
    let mut count: HashMap<((i32, i32), (i32, i32)), u32> = HashMap::with_capacity(snapped.len() * 3);
    for t in &snapped {
        for k in 0..3 {
            *count.entry(key(t[k], t[(k + 1) % 3])).or_insert(0) += 1;
        }
    }
    let mut out = CoverMesh::default();
    out.vertices.reserve(snapped.len() * 3);
    let mut bands: Vec<CoverVertex> = Vec::new();
    for t in &snapped {
        let f = t.map(|(x, y)| (unsnap(x), unsnap(y)));
        let area = area2(t[0], t[1], t[2]);
        let sign = if area > 0 { 1.0f32 } else { -1.0 };
        let mut d = [[FAR; 3]; 3]; // d[vertex][edge]
        for k in 0..3 {
            let (u, v) = (k, (k + 1) % 3);
            if count[&key(t[u], t[v])] != 1 {
                continue;
            }
            let (ux, uy) = f[u];
            let (vx, vy) = f[v];
            let (ex, ey) = (vx - ux, vy - uy);
            let len = (ex * ex + ey * ey).sqrt();
            if len == 0.0 {
                continue;
            }
            for (i, di) in d.iter_mut().enumerate() {
                // Signed distance: cross(e, p − u) / |e|, positive inside by the triangle's orientation; 0 at the endpoints
                di[k] = if i == u || i == v { 0.0 } else { sign * (ex * (f[i].1 - uy) - ey * (f[i].0 - ux)) / len };
            }
            // Outer edge band: outward normal = the side away from the third vertex
            let (tx, ty) = (ex / len, ey / len);
            let (mut nx, mut ny) = (-ty, tx);
            let w = (3 - u - v) % 3;
            if nx * (f[w].0 - ux) + ny * (f[w].1 - uy) > 0.0 {
                nx = -nx;
                ny = -ny;
            }
            bands.extend(band([ux, uy, vx, vy], tx, ty, nx, ny, hair));
        }
        for i in 0..3 {
            out.vertices.push(CoverVertex { x: f[i].0, y: f[i].1, d: d[i], kind: 0.0, seg: [0.0; 4], hair, _pad: 0.0 });
        }
    }
    out.vertices.extend(bands);
    out.bounds = bounds_of(&out.vertices);
    out
}

fn bounds_of(v: &[CoverVertex]) -> [i32; 4] {
    if v.is_empty() {
        return [0; 4];
    }
    let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
    for p in v {
        x0 = x0.min(p.x);
        y0 = y0.min(p.y);
        x1 = x1.max(p.x);
        y1 = y1.max(p.y);
    }
    [x0.floor() as i32, y0.floor() as i32, x1.ceil() as i32, y1.ceil() as i32]
}

#[inline]
fn area2(a: (i32, i32), b: (i32, i32), c: (i32, i32)) -> i64 {
    (b.0 as i64 - a.0 as i64) * (c.1 as i64 - a.1 as i64) - (b.1 as i64 - a.1 as i64) * (c.0 as i64 - a.0 as i64)
}

/// Edge function: edge(u, v, p) = (v − u) × (p − u)
#[inline]
fn edge(u: (i64, i64), v: (i64, i64), p: (i64, i64)) -> i64 {
    (v.0 - u.0) * (p.1 - u.1) - (v.1 - u.1) * (p.0 - u.0)
}

/// Top-left rule (y down, orientation with positive area): a horizontal edge going right is a top edge, an edge going up is a left edge
#[inline]
fn top_left(u: (i64, i64), v: (i64, i64)) -> bool {
    let (dx, dy) = (v.0 - u.0, v.1 - u.1);
    (dy == 0 && dx > 0) || dy < 0
}

/// Coverage of one fragment (line by line the formula of path_cov in the GPU shader). `l` is barycentric, `p` the pixel center (device pixels).
#[inline]
pub fn coverage(t: &[CoverVertex; 3], l: [f32; 3], p: (f32, f32)) -> f32 {
    let v = &t[0];
    let c = if v.kind == 0.0 {
        let d0 = l[0] * t[0].d[0] + l[1] * t[1].d[0] + l[2] * t[2].d[0];
        let d1 = l[0] * t[0].d[1] + l[1] * t[1].d[1] + l[2] * t[2].d[1];
        let d2 = l[0] * t[0].d[2] + l[1] * t[1].d[2] + l[2] * t[2].d[2];
        0.5 + d0.min(d1).min(d2)
    } else {
        0.5 - seg_distance(v.seg, p)
    };
    c.clamp(0.0, 1.0) * v.hair
}

/// Distance from a point to a segment
#[inline]
pub fn seg_distance(s: [f32; 4], p: (f32, f32)) -> f32 {
    let (ex, ey) = (s[2] - s[0], s[3] - s[1]);
    let (wx, wy) = (p.0 - s[0], p.1 - s[1]);
    let ll = ex * ex + ey * ey;
    let h = if ll > 0.0 { ((wx * ex + wy * ey) / ll).clamp(0.0, 1.0) } else { 0.0 };
    let (dx, dy) = (wx - ex * h, wy - ey * h);
    (dx * dx + dy * dy).sqrt()
}

/// Coverage to 8 bits (rounded, as writing R8_UNORM)
#[inline]
pub fn to_byte(c: f32) -> u8 {
    (c.clamp(0.0, 1.0) * 255.0 + 0.5).floor() as u8
}

/// CPU raster: write by MAX into `out` the pixels of `mesh` that fall in the target rectangle [x0, x0 + w) × [y0, y0 + h) (device pixels)
/// (R8, `stride` bytes per row, `out[0]` is pixel (x0, y0)). `out` is not cleared: the caller zeroes it first (new block) or keeps it (append).
pub fn raster(mesh: &CoverMesh, x0: i32, y0: i32, w: u32, h: u32, out: &mut [u8], stride: usize) {
    let (w, h) = (w as i32, h as i32);
    if w <= 0 || h <= 0 {
        return;
    }
    let s = SUBPIXEL as i64;
    for tri in mesh.vertices.as_chunks::<3>().0 {
        let mut t = [tri[0], tri[1], tri[2]];
        let mut p = t.map(|v| (snap(v.x) as i64, snap(v.y) as i64));
        let mut area = edge(p[0], p[1], p[2]);
        if area == 0 {
            continue;
        }
        if area < 0 {
            t.swap(1, 2);
            p.swap(1, 2);
            area = -area;
        }
        // Pixel center (px + 0.5, py + 0.5) in fixed point is px·256 + 128
        let minx = p.iter().map(|q| q.0).min().unwrap();
        let maxx = p.iter().map(|q| q.0).max().unwrap();
        let miny = p.iter().map(|q| q.1).min().unwrap();
        let maxy = p.iter().map(|q| q.1).max().unwrap();
        let px0 = ((minx + s / 2 - 1).div_euclid(s) as i32).max(x0);
        let px1 = ((maxx - s / 2).div_euclid(s) as i32).min(x0 + w - 1);
        let py0 = ((miny + s / 2 - 1).div_euclid(s) as i32).max(y0);
        let py1 = ((maxy - s / 2).div_euclid(s) as i32).min(y0 + h - 1);
        if px0 > px1 || py0 > py1 {
            continue;
        }
        let tl = [top_left(p[1], p[2]), top_left(p[2], p[0]), top_left(p[0], p[1])];
        let inv = 1.0 / area as f32;
        for py in py0..=py1 {
            let cy = py as i64 * s + s / 2;
            let row = (py - y0) as usize * stride;
            for px in px0..=px1 {
                let c = (px as i64 * s + s / 2, cy);
                let e = [edge(p[1], p[2], c), edge(p[2], p[0], c), edge(p[0], p[1], c)];
                if (0..3).any(|k| e[k] < 0 || (e[k] == 0 && !tl[k])) {
                    continue;
                }
                let l = [e[0] as f32 * inv, e[1] as f32 * inv, e[2] as f32 * inv];
                let b = to_byte(coverage(&t, l, (px as f32 + 0.5, py as f32 + 0.5)));
                let o = row + (px - x0) as usize;
                if b > out[o] {
                    out[o] = b;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rect_tris(x0: f32, y0: f32, x1: f32, y1: f32) -> Vec<[f32; 2]> {
        vec![[x0, y0], [x1, y0], [x1, y1], [x0, y0], [x1, y1], [x0, y1]]
    }

    fn render(mesh: &CoverMesh, w: u32, h: u32) -> Vec<u8> {
        let mut out = vec![0u8; (w * h) as usize];
        raster(mesh, 0, 0, w, h, &mut out, w as usize);
        out
    }

    #[test]
    fn pixel_aligned_rect_is_exact() {
        let m = build(&rect_tris(2.0, 2.0, 6.0, 5.0), 1.0);
        // Two inner triangles, four boundary edges (the diagonal is not one) with a band each (two triangles)
        assert_eq!(m.triangle_count(), 2 + 4 * 2);
        let px = render(&m, 8, 8);
        for y in 0..8 {
            for x in 0..8 {
                let inside = (2..6).contains(&x) && (2..5).contains(&y);
                assert_eq!(px[y * 8 + x], if inside { 255 } else { 0 }, "({x}, {y})");
            }
        }
    }

    #[test]
    fn half_pixel_edge_is_half_covered() {
        // Right side at x = 4.5: the center of pixel 4 is exactly on the edge → 0.5 (inside and band both give 0.5)
        let m = build(&rect_tris(1.0, 1.0, 4.5, 3.0), 1.0);
        let px = render(&m, 6, 4);
        assert_eq!(px[6 + 3], 255);
        assert_eq!(px[6 + 4], 128);
        assert_eq!(px[6 + 5], 0);
    }

    #[test]
    fn coverage_is_continuous_across_the_edge() {
        // Slanted edge: along a row coverage never increases, with no step straight from 255 to 0
        let tris = vec![[0.0, 0.0], [20.0, 0.0], [0.0, 13.0]];
        let px = render(&build(&tris, 1.0), 24, 16);
        for y in 0..12 {
            let row = &px[y * 24..y * 24 + 24];
            for x in 1..24 {
                assert!(row[x] <= row[x - 1], "row {y}: {row:?}");
                assert!(row[x - 1] as i32 - row[x] as i32 <= 200, "row {y}: {row:?}");
            }
        }
    }

    #[test]
    fn max_blend_makes_overlap_idempotent() {
        // The same triangles drawn twice, or in two passes, give identical results (MAX: overlapping strokes do not get darker)
        let mut tris = rect_tris(1.3, 1.7, 9.2, 6.1);
        let once = render(&build(&tris, 1.0), 12, 10);
        tris.extend(rect_tris(1.3, 1.7, 9.2, 6.1));
        assert_eq!(render(&build(&tris[..6], 1.0), 12, 10), once);
        let mut out = vec![0u8; 120];
        let m = build(&tris[..6], 1.0);
        raster(&m, 0, 0, 12, 10, &mut out, 12);
        raster(&m, 0, 0, 12, 10, &mut out, 12);
        assert_eq!(out, once);
    }

    #[test]
    fn hairline_scales_coverage() {
        let px = render(&build(&rect_tris(0.0, 1.0, 6.0, 2.0), 0.5), 6, 3);
        assert_eq!(px[6 + 2], 128);
    }

    #[test]
    fn target_window_and_translate_agree() {
        let tris = vec![[3.2, 1.1], [17.9, 4.4], [6.6, 12.8]];
        let full = render(&build(&tris, 1.0), 20, 16);
        // Draw only a window
        let mut win = vec![0u8; 8 * 6];
        raster(&build(&tris, 1.0), 5, 4, 8, 6, &mut win, 8);
        for y in 0..6 {
            for x in 0..8 {
                assert_eq!(win[y * 8 + x], full[(y + 4) * 20 + x + 5]);
            }
        }
        // A whole-pixel translation draws the translated picture
        let mut m = build(&tris, 1.0);
        m.translate(-3, -1);
        let moved = render(&m, 20, 16);
        for y in 1..15 {
            for x in 3..20 {
                assert_eq!(moved[(y - 1) * 20 + x - 3], full[y * 20 + x]);
            }
        }
        assert_eq!(m.bounds, [build(&tris, 1.0).bounds[0] - 3, build(&tris, 1.0).bounds[1] - 1, build(&tris, 1.0).bounds[2] - 3, build(&tris, 1.0).bounds[3] - 1]);
    }

    #[test]
    fn shared_edges_cover_once_without_seams() {
        // A rectangle split into 4 triangles (center point): no seams inside (all 255)
        let c = [5.0, 4.0];
        let tris = vec![[1.0, 1.0], [9.0, 1.0], c, [9.0, 1.0], [9.0, 7.0], c, [9.0, 7.0], [1.0, 7.0], c, [1.0, 7.0], [1.0, 1.0], c];
        let px = render(&build(&tris, 1.0), 10, 8);
        for y in 1..7 {
            for x in 1..9 {
                assert_eq!(px[y * 10 + x], 255, "({x}, {y})");
            }
        }
    }

    #[test]
    fn max_scale_of_affine() {
        assert!((Affine::scale_translate(2.0, 3.0, 5.0, 1.0).max_scale() - 3.0).abs() < 1e-6);
        let r = Affine { a: 0.6, b: 0.8, c: -0.8, d: 0.6, tx: 0.0, ty: 0.0 };
        assert!((r.max_scale() - 1.0).abs() < 1e-6);
        let inv = r.invert().unwrap();
        let (x, y) = r.then(&inv).apply(3.0, -2.0);
        assert!((x - 3.0).abs() < 1e-5 && (y + 2.0).abs() < 1e-5);
        // Large finite f32 scales must not overflow intermediate squares to Inf - Inf = NaN.
        let huge = Affine { a: 1.0e20, b: 0.0, c: 0.0, d: 1.0e20, tx: 0.0, ty: 0.0 };
        assert_eq!(huge.max_scale(), 1.0e20);
    }
}
