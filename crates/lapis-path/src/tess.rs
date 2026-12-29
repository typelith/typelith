//! Tessellation (feature `tess`): flattened polylines → triangle list (user units) → transform to device pixels → [`mesh::build`](crate::mesh::build).
//!
//! - Fill: lyon's `FillTessellator` (nonzero / evenodd), non-overlapping triangles. [`device_mesh`] first repairs the mesh in device pixels (`conform_fill`:
//!   undoes the T junctions lyon glues with zero-area triangles at collinear vertices, splits obtuse triangles at concave corners), so the boundary edges `mesh::build` finds by position are exactly the outline.
//! - Stroke: lyon's `StrokeTessellator`, triangles may overlap (MAX blend). One-point polylines (zero-length subpaths such as `M x y Z`, `M x y h0`, zero-length dashes; a lone `M` draws nothing)
//!   are drawn here: round cap a dot, square cap an axis-aligned square (as browsers), butt cap nothing.
//! - Hairlines: device width < 1 is tessellated at device width 1, coverage multiplied by the actual width.

use crate::flatten::{Flat, Polyline};
pub use crate::hit::FillRule;
use crate::mesh::{self, Affine, CoverMesh};
use lyon_tessellation as lyon;
use lyon_tessellation::math::point;
use lyon_tessellation::{
    FillGeometryBuilder, FillOptions, FillTessellator, FillVertex, GeometryBuilder, GeometryBuilderError,
    StrokeGeometryBuilder, StrokeOptions, StrokeTessellator, StrokeVertex, VertexId,
};

/// Cap style (SVG `stroke-linecap`)
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Cap {
    #[default]
    Butt,
    Round,
    Square,
}

/// Join style (SVG `stroke-linejoin`; `miter` falls back to `bevel` past `miter_limit`)
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Join {
    #[default]
    Miter,
    Round,
    Bevel,
}

/// Stroke parameters (user units)
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct StrokeStyle {
    pub width: f32,
    pub cap: Cap,
    pub join: Join,
    /// SVG `stroke-miterlimit` (< 1 counts as 1)
    pub miter_limit: f32,
}

impl Default for StrokeStyle {
    fn default() -> Self {
        StrokeStyle { width: 1.0, cap: Cap::Butt, join: Join::Miter, miter_limit: 4.0 }
    }
}

/// Collect lyon's output into a triangle list without indices
struct Collect<'a> {
    pos: Vec<[f32; 2]>,
    out: &'a mut Vec<[f32; 2]>,
    start: usize,
}

impl<'a> Collect<'a> {
    fn new(out: &'a mut Vec<[f32; 2]>) -> Self {
        let start = out.len();
        Collect { pos: Vec::new(), out, start }
    }
    fn vertex(&mut self, p: lyon::math::Point) -> Result<VertexId, GeometryBuilderError> {
        if self.pos.len() >= u32::MAX as usize {
            return Err(GeometryBuilderError::TooManyVertices);
        }
        self.pos.push([p.x, p.y]);
        Ok(VertexId(self.pos.len() as u32 - 1))
    }
}

impl GeometryBuilder for Collect<'_> {
    fn add_triangle(&mut self, a: VertexId, b: VertexId, c: VertexId) {
        for id in [a, b, c] {
            self.out.push(self.pos[id.0 as usize]);
        }
    }
    fn abort_geometry(&mut self) {
        self.out.truncate(self.start);
    }
}

impl FillGeometryBuilder for Collect<'_> {
    fn add_fill_vertex(&mut self, v: FillVertex) -> Result<VertexId, GeometryBuilderError> {
        self.vertex(v.position())
    }
}

impl StrokeGeometryBuilder for Collect<'_> {
    fn add_stroke_vertex(&mut self, v: StrokeVertex) -> Result<VertexId, GeometryBuilderError> {
        self.vertex(v.position())
    }
}

fn finite_line(l: &Polyline) -> bool {
    l.points.iter().all(|p| p[0].is_finite() && p[1].is_finite())
}

/// Build a lyon path from the polylines (with `min_points` points or more); with `close_all` every one is closed (fill), else by its own `closed`
fn lyon_path(f: &Flat, min_points: usize, close_all: bool) -> Option<lyon::path::Path> {
    let mut b = lyon::path::Path::builder();
    let mut any = false;
    for l in &f.lines {
        if l.points.len() < min_points || !finite_line(l) {
            continue;
        }
        b.begin(point(l.points[0][0], l.points[0][1]));
        for p in &l.points[1..] {
            b.line_to(point(p[0], p[1]));
        }
        b.end(close_all || l.closed);
        any = true;
    }
    any.then(|| b.build())
}

/// Append the fill triangles (user units, 3 points each) to `out`. Open subpaths are implicitly closed; nothing is appended on error.
pub fn fill_triangles(f: &Flat, rule: FillRule, out: &mut Vec<[f32; 2]>) {
    let Some(path) = lyon_path(f, 3, true) else { return };
    let mut opts = FillOptions::default();
    opts.fill_rule = match rule {
        FillRule::NonZero => lyon::FillRule::NonZero,
        FillRule::EvenOdd => lyon::FillRule::EvenOdd,
    };
    let mut c = Collect::new(out);
    if FillTessellator::new().tessellate_path(&path, &opts, &mut c).is_err() {
        let start = c.start;
        out.truncate(start);
    }
}

/// Append the stroke triangles (user units, may overlap) to `out`. `tolerance` is the tolerance of round joins / caps (user units).
/// One-point polyline: round cap draws a dot, square an axis-aligned square, butt nothing. Nothing is drawn unless the width is a positive finite number.
pub fn stroke_triangles(f: &Flat, style: &StrokeStyle, tolerance: f32, out: &mut Vec<[f32; 2]>) {
    let w = style.width;
    if !(w > 0.0 && w.is_finite()) {
        return;
    }
    let tol = if tolerance > 0.0 && tolerance.is_finite() { tolerance } else { 0.25 };
    let hw = w * 0.5;
    if let Some(path) = lyon_path(f, 2, false) {
        let mut opts = StrokeOptions::default();
        opts.line_width = w;
        opts.tolerance = tol;
        opts.miter_limit = if style.miter_limit >= 1.0 { style.miter_limit } else { 1.0 };
        let cap = match style.cap {
            Cap::Butt => lyon::LineCap::Butt,
            Cap::Round => lyon::LineCap::Round,
            Cap::Square => lyon::LineCap::Square,
        };
        opts.start_cap = cap;
        opts.end_cap = cap;
        opts.line_join = match style.join {
            Join::Miter => lyon::LineJoin::Miter,
            Join::Round => lyon::LineJoin::Round,
            Join::Bevel => lyon::LineJoin::Bevel,
        };
        let mut c = Collect::new(out);
        if StrokeTessellator::new().tessellate_path(&path, &opts, &mut c).is_err() {
            let start = c.start;
            out.truncate(start);
        }
    }
    for l in &f.lines {
        if l.points.len() != 1 || !finite_line(l) {
            continue;
        }
        let [cx, cy] = l.points[0];
        match style.cap {
            Cap::Butt => {}
            Cap::Square => {
                let (a, b, c, d) = ([cx - hw, cy - hw], [cx + hw, cy - hw], [cx + hw, cy + hw], [cx - hw, cy + hw]);
                out.extend([a, b, c, a, c, d]);
            }
            Cap::Round => dot(cx, cy, hw, tol, out),
        }
    }
}

/// Round dot: fan of an inscribed regular polygon (sagitta ≤ tolerance)
fn dot(cx: f32, cy: f32, r: f32, tol: f32, out: &mut Vec<[f32; 2]>) {
    let n = if tol < r {
        let step = 2.0 * libm::acosf(1.0 - tol / r);
        (core::f32::consts::TAU / step).ceil().clamp(8.0, 1024.0) as usize
    } else {
        8
    };
    let pt = |i: usize| {
        let a = core::f32::consts::TAU * (i % n) as f32 / n as f32;
        let (s, c) = (libm::sinf(a), libm::cosf(a));
        [cx + r * c, cy + r * s]
    };
    let c = [cx, cy];
    for i in 0..n {
        out.extend([c, pt(i), pt(i + 1)]);
    }
}

/// Stroke of device width `device_w` at scale `s`: (line width for tessellation (user units), coverage multiplier). Below 1 pixel it is a hairline: tessellated at device width 1,
/// coverage multiplied by the actual width. Nothing is drawn unless the width is a positive finite number.
pub fn stroke_width(device_w: f32, s: f32) -> Option<(f32, f32)> {
    if !(device_w > 0.0 && device_w.is_finite()) {
        return None;
    }
    Some(if device_w < 1.0 { (1.0 / s, device_w) } else { (device_w / s, 1.0) })
}

/// Triangles in user units → device pixels → coverage mesh. `fill`: repair the mesh first ([`conform_fill`]).
pub fn device_mesh(tris: &[[f32; 2]], xf: &Affine, hair: f32, fill: bool) -> CoverMesh {
    let dev: Vec<[f32; 2]> = tris
        .iter()
        .map(|p| {
            let (x, y) = xf.apply(p[0], p[1]);
            [x, y]
        })
        .collect();
    // Fill: first repair lyon's T junctions and the edge-line extensions at concave corners (device pixels), then find boundary edges
    if fill {
        return mesh::build(&conform_fill(&dev), hair);
    }
    mesh::build(&dev, hair)
}

/// Repair of a fill mesh (device pixels, before `mesh::build`). `mesh::build` finds boundary edges by pairing snapped positions, and inner coverage uses the distance to the **line** of a boundary edge;
/// two features of lyon's output break this and are fixed here:
///
/// 1. **T junctions at collinear vertices**: with several vertices on one line (such as (−40, 0), (0, 0), (40, 0)), lyon lets the triangle on one side use the whole edge a–c and
///    the other side a–b and b–c, glued with a zero-area triangle (a, b, c). After `build` drops zero-area triangles, a–c becomes a false boundary edge (a translucent line
///    inside), and the real boundary b–c gets no antialiasing. Fix: drop degenerate triangles (height at most 2/256 pixel after snapping) and split at b the triangles using the long edge a–c.
/// 2. **Edge-line extension at concave corners**: when a triangle is obtuse at endpoint v of a boundary edge and v is a concave corner of the fill, the edge's line runs past v into the fill, and
///    pixels of the triangle along the extension count as "less than half a pixel from the boundary", leaving a dark line out of the corner. Fix: take the perpendicular to the edge at v and split the triangle along it (its foot is on the opposite side), splitting the neighbor
///    across that side at the same point (no T junction). The triangle keeping the edge is then right-angled at v, so line distance equals segment distance. At convex corners the difference is tiny and ignored;
///    split points are collinear and not concave corners, so the process converges (there is also an iteration limit).
pub fn conform_fill(tris: &[[f32; 2]]) -> Vec<[f32; 2]> {
    use std::collections::HashMap;
    type P = (i64, i64);
    fn cross(o: P, a: P, b: P) -> i128 {
        (a.0 - o.0) as i128 * (b.1 - o.1) as i128 - (a.1 - o.1) as i128 * (b.0 - o.0) as i128
    }
    fn dot(o: P, a: P, b: P) -> i128 {
        (a.0 - o.0) as i128 * (b.0 - o.0) as i128 + (a.1 - o.1) as i128 * (b.1 - o.1) as i128
    }
    fn ekey(a: u32, b: u32) -> (u32, u32) {
        if a < b {
            (a, b)
        } else {
            (b, a)
        }
    }
    #[derive(Default)]
    struct M {
        pos: Vec<P>,
        index: HashMap<P, u32>,
        tri: Vec<Option<[u32; 3]>>,
        edges: HashMap<(u32, u32), Vec<usize>>,
        queue: Vec<usize>,
        /// Edge already split → split point
        split_at: HashMap<(u32, u32), u32>,
    }
    impl M {
        fn vid(&mut self, p: P) -> u32 {
            if let Some(&i) = self.index.get(&p) {
                return i;
            }
            self.pos.push(p);
            self.index.insert(p, self.pos.len() as u32 - 1);
            self.pos.len() as u32 - 1
        }
        fn p(&self, i: u32) -> P {
            self.pos[i as usize]
        }
        fn add(&mut self, t: [u32; 3]) {
            if cross(self.p(t[0]), self.p(t[1]), self.p(t[2])) == 0 {
                return;
            }
            let id = self.tri.len();
            self.tri.push(Some(t));
            for k in 0..3 {
                self.edges.entry(ekey(t[k], t[(k + 1) % 3])).or_default().push(id);
            }
            self.queue.push(id);
        }
        fn remove(&mut self, i: usize) -> [u32; 3] {
            let t = self.tri[i].take().unwrap();
            for k in 0..3 {
                if let Some(e) = self.edges.get_mut(&ekey(t[k], t[(k + 1) % 3])) {
                    e.retain(|&x| x != i);
                }
            }
            t
        }
        fn on_edge(&self, a: u32, b: u32) -> Vec<usize> {
            self.edges.get(&ekey(a, b)).cloned().unwrap_or_default()
        }
        /// Split at b every triangle using edge a–c (keeping orientation); if a–c is already split, find the sub-piece containing b
        fn split_edge(&mut self, a: u32, c: u32, b: u32, depth: u32) {
            let live = self.on_edge(a, c);
            if live.is_empty() {
                if let Some(&m) = self.split_at.get(&ekey(a, c)) {
                    if m != b && depth < 64 {
                        let (pa, pc, pb, pm) = (self.p(a), self.p(c), self.p(b), self.p(m));
                        if dot(pa, pb, pc) < dot(pa, pm, pc) {
                            self.split_edge(a, m, b, depth + 1);
                        } else {
                            self.split_edge(m, c, b, depth + 1);
                        }
                    }
                }
                return;
            }
            for i in live {
                let t = self.remove(i);
                self.add(t.map(|q| if q == c { b } else { q }));
                self.add(t.map(|q| if q == a { b } else { q }));
            }
            self.split_at.insert(ekey(a, c), b);
        }
    }

    let mut m = M::default();
    let mut degenerate: Vec<[u32; 3]> = Vec::new();
    for t in tris.as_chunks::<3>().0 {
        let p = [0, 1, 2].map(|k| (mesh::snap(t[k][0]) as i64, mesh::snap(t[k][1]) as i64));
        let ids = p.map(|q| m.vid(q));
        let a2 = cross(p[0], p[1], p[2]);
        let longest = (0..3).map(|k| dot(p[k], p[(k + 1) % 3], p[(k + 1) % 3])).max().unwrap();
        // height = 2A / longest side ≤ 2 grid units
        if a2 * a2 <= 4 * longest {
            degenerate.push(ids);
        } else {
            m.add(ids);
        }
    }
    // 1. Collinear T junctions. On a run of collinear vertices lyon emits a whole bunch of degenerate triangles ((−30, 10, 30), (−30, −10, 10), (−30, −20, −10)…),
    //    so process them by long edge from longest to shortest: split the longest first, the shorter edges exist only after that
    let mut split: Vec<(i128, u32, u32, u32)> = degenerate
        .iter()
        .map(|t| {
            let len = |k: usize| dot(m.p(t[k]), m.p(t[(k + 1) % 3]), m.p(t[(k + 1) % 3]));
            let k = (0..3).max_by_key(|&k| len(k)).unwrap();
            (len(k), t[k], t[(k + 1) % 3], t[(k + 2) % 3])
        })
        .collect();
    split.sort_by_key(|x| std::cmp::Reverse(x.0));
    for (_, a, c, b) in split {
        if a == b || b == c || a == c {
            continue;
        }
        let (pa, pb, pc) = (m.p(a), m.p(b), m.p(c));
        let s = dot(pa, pb, pc);
        if s > 0 && s < dot(pa, pc, pc) {
            m.split_edge(a, c, b, 0);
        }
    }
    // 2. Concave corners: boundary neighbors of each vertex on the initial boundary (later split points lie on boundary lines, so directions do not change)
    let mut bnbr: HashMap<u32, Vec<u32>> = HashMap::new();
    for (&(a, b), ts) in &m.edges {
        if ts.len() == 1 {
            bnbr.entry(a).or_default().push(b);
            bnbr.entry(b).or_default().push(a);
        }
    }
    let mut budget = m.tri.len() * 4 + 1024;
    while let Some(i) = m.queue.pop() {
        let Some(t) = m.tri[i] else { continue };
        let mut found = None;
        'find: for k in 0..3 {
            let (a, b, c) = (t[k], t[(k + 1) % 3], t[(k + 2) % 3]);
            if m.on_edge(a, b).len() != 1 {
                continue;
            }
            for (u, v) in [(a, b), (b, a)] {
                let (pu, pv, pw) = (m.p(u), m.p(v), m.p(c));
                // Obtuse at v?
                if dot(pv, pu, pw) >= 0 {
                    continue;
                }
                // Is v a concave corner? The inside is on w's side; the outline turns outward at v
                let side = cross(pu, pv, pw).signum();
                let ext = (2 * pv.0 - pu.0, 2 * pv.1 - pu.1);
                let reflex = bnbr
                    .get(&v)
                    .is_some_and(|ns| ns.iter().any(|&y| y != u && cross(pv, ext, m.p(y)).signum() * side < 0));
                if reflex {
                    found = Some((u, v, c));
                    break 'find;
                }
            }
        }
        let Some((u, v, w)) = found else { continue };
        if budget == 0 {
            break;
        }
        budget -= 1;
        // Foot: intersection of the perpendicular to uv at v with uw
        let (pu, pv, pw) = (m.p(u), m.p(v), m.p(w));
        // Keep the projection on the snapped grid. With the 1e9 coordinate
        // bound from mesh::snap even the weighted numerator fits in i128.
        let num = dot(pu, pv, pv);
        let den = dot(pu, pw, pv);
        if num <= 0 || num >= den {
            continue;
        }
        let project = |a: i64, b: i64| {
            let v = (den - num) * a as i128 + num * b as i128;
            ((v + v.signum() * (den / 2)) / den) as i64
        };
        let pp = (project(pu.0, pw.0), project(pu.1, pw.1));
        if pp == pu || pp == pw {
            continue;
        }
        let p = m.vid(pp);
        m.split_edge(u, w, p, 0);
    }
    let unsnap = |p: P| [p.0 as f32 / mesh::SUBPIXEL, p.1 as f32 / mesh::SUBPIXEL];
    m.tri.iter().flatten().flat_map(|t| t.map(|q| unsnap(m.pos[q as usize]))).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::PathData;
    use crate::flatten::{dash, flatten};
    use crate::hit::hit_fill;
    use crate::mesh::raster;

    /// Flattening and round-join tolerance, device pixels
    const DEVICE_TOLERANCE: f32 = 0.25;

    /// `path_node::meshes` of `lapis` without caching and culling: the same line width rule and the same `device_mesh`.
    fn cover(f: &Flat, fill: Option<FillRule>, stroke: Option<&StrokeStyle>, xf: &Affine) -> (Option<CoverMesh>, Option<CoverMesh>) {
        let s = xf.max_scale();
        let ok = s > 1e-6 && s.is_finite();
        let fill = fill.map(|rule| {
            let mut tris = Vec::new();
            fill_triangles(f, rule, &mut tris);
            if ok { device_mesh(&tris, xf, 1.0, true) } else { CoverMesh::default() }
        });
        let stroke = stroke.map(|style| {
            let Some((width, hair)) = stroke_width(style.width * s, s).filter(|_| ok) else { return CoverMesh::default() };
            let mut tris = Vec::new();
            stroke_triangles(f, &StrokeStyle { width, ..*style }, DEVICE_TOLERANCE / s, &mut tris);
            device_mesh(&tris, xf, hair, false)
        });
        (fill, stroke)
    }

    fn path(d: &str) -> PathData {
        let (p, e) = PathData::parse(d);
        assert_eq!(e, None, "{d}");
        p
    }

    fn render(m: &CoverMesh, w: u32, h: u32) -> Vec<u8> {
        let mut out = vec![0u8; (w * h) as usize];
        raster(m, 0, 0, w, h, &mut out, w as usize);
        out
    }

    /// Distance from a point to the outline (edges of all polylines, including implicit closing edges for fill)
    fn dist_to_outline(f: &Flat, p: (f32, f32), close_all: bool) -> f32 {
        let mut d = f32::MAX;
        for l in &f.lines {
            let n = l.points.len();
            if n == 1 {
                d = d.min(((p.0 - l.points[0][0]).powi(2) + (p.1 - l.points[0][1]).powi(2)).sqrt());
                continue;
            }
            let segs = if close_all || l.closed { n } else { n - 1 };
            for i in 0..segs {
                let (a, b) = (l.points[i], l.points[(i + 1) % n]);
                d = d.min(mesh::seg_distance([a[0], a[1], b[0], b[1]], p));
            }
        }
        d
    }

    /// Pixels more than 1 pixel from the outline: 255 inside, 0 outside (no seams inside, nothing leaking outside)
    fn check_fill(d: &str, rule: FillRule, xf: Affine, w: u32, h: u32) {
        let p = path(d);
        let s = xf.max_scale();
        let f = flatten(&p, DEVICE_TOLERANCE / s);
        let (m, _) = cover(&f, Some(rule), None, &xf);
        let m = m.unwrap();
        assert!(!m.is_empty());
        let px = render(&m, w, h);
        let inv = xf.invert().unwrap();
        // Distance in user units × minimum scale ≤ device distance
        let smin = (xf.a * xf.d - xf.b * xf.c).abs() / s;
        let mut inside = 0;
        for y in 0..h {
            for x in 0..w {
                let (ux, uy) = inv.apply(x as f32 + 0.5, y as f32 + 0.5);
                if dist_to_outline(&f, (ux, uy), true) * smin < 1.0 {
                    continue;
                }
                let want = hit_fill(&f, rule, ux, uy);
                inside += want as u32;
                assert_eq!(px[(y * w + x) as usize], if want { 255 } else { 0 }, "{d} {rule:?} ({x}, {y})");
            }
        }
        assert!(inside > 0);
    }

    #[test]
    fn filled_shapes_have_no_internal_seams() {
        let id = Affine::IDENTITY;
        check_fill("M5.3 4.7 h40 v30 h-40 z", FillRule::NonZero, id, 52, 40);
        check_fill("M40 5 A35 35 0 1 1 40 75 A35 35 0 1 1 40 5 Z", FillRule::NonZero, Affine::scale_translate(1.0, 1.0, 0.37, 0.61), 82, 82);
        check_fill("M50 5 L79 95 L2 39 L98 39 L21 95 Z", FillRule::EvenOdd, id, 100, 100);
        check_fill("M50 5 L79 95 L2 39 L98 39 L21 95 Z", FillRule::NonZero, id, 100, 100);
        // Ring (two circles, evenodd hole), rotation plus non-uniform scale, concave shape with curves
        let ring = "M50 10 A40 40 0 1 1 50 90 A40 40 0 1 1 50 10 Z M50 25 A25 25 0 1 0 50 75 A25 25 0 1 0 50 25 Z";
        check_fill(ring, FillRule::EvenOdd, id, 100, 100);
        check_fill(ring, FillRule::NonZero, id, 100, 100);
        let rot = Affine { a: 0.9, b: 0.5, c: -0.6, d: 1.1, tx: 60.0, ty: 3.0 };
        check_fill("M10 10 C60 -20 90 60 40 50 S0 90 10 10 Z M30 30 h10 v10 h-10 z", FillRule::EvenOdd, rot, 130, 150);
        // Many small triangles (self-intersecting wave)
        check_fill("M0 20 Q10 0 20 20 T40 20 T60 20 T80 20 L80 60 Q40 -10 0 60 Z", FillRule::NonZero, Affine::scale_translate(1.5, 1.5, 2.0, 2.0), 130, 100);
    }

    #[test]
    fn reflex_corners_have_no_streaks_at_any_rotation() {
        // Square with square holes, concave polygons: concave corners cast no dark line inward at any rotation (conform_fill)
        for k in 0..24 {
            let a = (k as f32 * 7.5 + 1.3).to_radians();
            let (s, c) = a.sin_cos();
            let xf = Affine { a: c * 1.3, b: s * 1.3, c: -s * 0.9, d: c * 0.9, tx: 75.0, ty: 75.0 };
            check_fill("M-40 -40 H40 V40 H-40 Z M-15 -15 V15 H15 V-15 Z", FillRule::NonZero, xf, 150, 150);
            check_fill("M-40 -40 H40 V-10 H0 V0 H40 V40 H-40 V20 L-5 10 L-40 0 Z", FillRule::EvenOdd, xf, 150, 150);
            // Comb: many vertices on one line (lyon's collinear T junctions)
            check_fill("M-40 -20 H40 V-10 H30 V20 H20 V-10 H10 V20 H0 V-10 H-10 V20 H-20 V-10 H-30 V20 H-40 Z", FillRule::NonZero, xf, 150, 150);
        }
    }

    #[test]
    fn random_grid_polygons_have_no_seams() {
        // Random polygons on a grid (many collinear vertices, self-intersections) under random rotation and scale: pixels more than 1 pixel from the outline agree with the winding number
        let mut seed = 0x2545_f491_4f6c_dd1du64;
        let mut rnd = |n: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % n
        };
        for case in 0..40 {
            let n = 4 + rnd(9) as usize;
            let mut d = String::new();
            for i in 0..n {
                let (x, y) = (rnd(9) as i32 * 10 - 40, rnd(9) as i32 * 10 - 40);
                d += &format!("{}{x} {y} ", if i == 0 { "M" } else { "L" });
            }
            d += "Z";
            let a = (rnd(3600) as f32 / 10.0).to_radians();
            let (s, c) = a.sin_cos();
            let k = 0.8 + rnd(10) as f32 / 10.0;
            let xf = Affine { a: c * k, b: s * k, c: -s, d: c, tx: 75.0 + rnd(100) as f32 / 100.0, ty: 75.0 };
            let rule = if case % 2 == 0 { FillRule::NonZero } else { FillRule::EvenOdd };
            if fill_has_inside(&d, rule) {
                check_fill(&d, rule, xf, 150, 150);
            }
        }
    }

    fn fill_has_inside(d: &str, rule: FillRule) -> bool {
        let f = flatten(&path(d), 0.25);
        (0..80).any(|y| (0..80).any(|x| {
            let p = (x as f32 - 39.5, y as f32 - 39.5);
            hit_fill(&f, rule, p.0, p.1) && dist_to_outline(&f, p, true) > 2.0
        }))
    }

    #[test]
    fn miter_stroke_interior_has_no_streaks_at_any_rotation() {
        let f = flatten(&path("M-40 -40 H40 V40 H-40 Z M-15 -15 V15 H15 V-15 Z M-30 30 L0 0 L30 30"), 0.25);
        let st = StrokeStyle { width: 9.0, cap: Cap::Square, join: Join::Miter, miter_limit: 4.0 };
        for k in 0..24 {
            let a = (k as f32 * 7.5 + 1.3).to_radians();
            let (s, c) = a.sin_cos();
            let xf = Affine { a: c, b: s, c: -s, d: c, tx: 75.0, ty: 75.0 };
            let (_, m) = cover(&f, None, Some(&st), &xf);
            let px = render(&m.unwrap(), 150, 150);
            let inv = xf.invert().unwrap();
            for y in 0..150u32 {
                for x in 0..150u32 {
                    let (ux, uy) = inv.apply(x as f32 + 0.5, y as f32 + 0.5);
                    if dist_to_outline(&f, (ux, uy), false) < 3.5 {
                        assert_eq!(px[(y * 150 + x) as usize], 255, "rot {k} ({x}, {y})");
                    }
                }
            }
        }
    }

    /// A round cap, round join stroke is "distance to the center line ≤ w/2": 255 inside and 0 outside for pixels more than 1 pixel from the boundary
    fn check_round_stroke(d: &str, w: f32, size: u32) {
        let f = flatten(&path(d), DEVICE_TOLERANCE);
        let st = StrokeStyle { width: w, cap: Cap::Round, join: Join::Round, miter_limit: 4.0 };
        let (_, m) = cover(&f, None, Some(&st), &Affine::IDENTITY);
        let px = render(&m.unwrap(), size, size);
        for y in 0..size {
            for x in 0..size {
                let dd = dist_to_outline(&f, (x as f32 + 0.5, y as f32 + 0.5), false);
                if (dd - w / 2.0).abs() < 1.0 {
                    continue;
                }
                assert_eq!(px[(y * size + x) as usize], if dd < w / 2.0 { 255 } else { 0 }, "{d} ({x}, {y}) d={dd}");
            }
        }
    }

    #[test]
    fn strokes_have_no_internal_seams() {
        check_round_stroke("M10 10 L60 20 L20 50 C40 90 80 0 90 90", 9.0, 100);
        check_round_stroke("M50 5 L79 95 L2 39 L98 39 L21 95 Z", 6.0, 100);
        check_round_stroke("M20 20 M50 50 L50 50 M70 30 h0.001", 10.0, 100);
        // Dashes (with zero-length dashes → dots)
        let f = dash(&flatten(&path("M10 50 C30 0 70 100 90 50"), 0.25), &[10.0, 6.0, 0.0, 6.0], 0.0);
        let st = StrokeStyle { width: 5.0, cap: Cap::Round, join: Join::Round, miter_limit: 4.0 };
        let (_, m) = cover(&f, None, Some(&st), &Affine::IDENTITY);
        let px = render(&m.unwrap(), 100, 100);
        for y in 0..100u32 {
            for x in 0..100u32 {
                let dd = dist_to_outline(&f, (x as f32 + 0.5, y as f32 + 0.5), false);
                if (dd - 2.5).abs() >= 1.0 {
                    assert_eq!(px[(y * 100 + x) as usize], if dd < 2.5 { 255 } else { 0 }, "({x}, {y})");
                }
            }
        }
        // No seams inside a sharp miter stroke either
        let f = flatten(&path("M10 10 L90 30 L10 50 L90 70 L10 90"), 0.25);
        let st = StrokeStyle { width: 8.0, cap: Cap::Butt, join: Join::Miter, miter_limit: 10.0 };
        let (_, m) = cover(&f, None, Some(&st), &Affine::IDENTITY);
        let px = render(&m.unwrap(), 110, 100);
        for y in 0..100u32 {
            for x in 0..110u32 {
                if dist_to_outline(&f, (x as f32 + 0.5, y as f32 + 0.5), false) < 3.0 && x > 12 && x < 88 {
                    assert_eq!(px[(y * 110 + x) as usize], 255, "({x}, {y})");
                }
            }
        }
    }

    fn bbox(t: &[[f32; 2]]) -> [f32; 4] {
        let mut b = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
        for p in t {
            b = [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])];
        }
        b
    }

    fn stroke_bbox(d: &str, st: StrokeStyle) -> [f32; 4] {
        let mut t = Vec::new();
        stroke_triangles(&flatten(&path(d), 0.25), &st, 0.05, &mut t);
        assert!(!t.is_empty() && t.len() % 3 == 0);
        bbox(&t)
    }

    fn close4(a: [f32; 4], b: [f32; 4], eps: f32) -> bool {
        (0..4).all(|i| (a[i] - b[i]).abs() <= eps)
    }

    #[test]
    fn caps() {
        let base = StrokeStyle { width: 4.0, ..Default::default() };
        let b = stroke_bbox("M10 10 H30", base);
        assert!(close4(b, [10.0, 8.0, 30.0, 12.0], 1e-4), "{b:?}");
        let b = stroke_bbox("M10 10 H30", StrokeStyle { cap: Cap::Square, ..base });
        assert!(close4(b, [8.0, 8.0, 32.0, 12.0], 1e-4), "{b:?}");
        let b = stroke_bbox("M10 10 H30", StrokeStyle { cap: Cap::Round, ..base });
        assert!(close4(b, [8.0, 8.0, 32.0, 12.0], 0.06), "{b:?}");
    }

    fn area(t: &[[f32; 2]]) -> f32 {
        t.as_chunks::<3>().0.iter()
            .map(|c| ((c[1][0] - c[0][0]) * (c[2][1] - c[0][1]) - (c[1][1] - c[0][1]) * (c[2][0] - c[0][0])).abs() / 2.0)
            .sum()
    }

    #[test]
    fn one_point_subpaths_are_dots() {
        let f = flatten(&path("M20 20 Z"), 0.25);
        let mut t = Vec::new();
        stroke_triangles(&f, &StrokeStyle { width: 6.0, cap: Cap::Butt, ..Default::default() }, 0.05, &mut t);
        assert!(t.is_empty());
        stroke_triangles(&f, &StrokeStyle { width: 6.0, cap: Cap::Square, ..Default::default() }, 0.05, &mut t);
        assert_eq!(bbox(&t), [17.0, 17.0, 23.0, 23.0]);
        assert_eq!(area(&t), 36.0);
        t.clear();
        stroke_triangles(&f, &StrokeStyle { width: 6.0, cap: Cap::Round, ..Default::default() }, 0.05, &mut t);
        let a = area(&t);
        assert!(a < core::f32::consts::PI * 9.0 && a > core::f32::consts::PI * 9.0 * 0.97, "{a}");
        assert!(t.iter().all(|p| ((p[0] - 20.0).powi(2) + (p[1] - 20.0).powi(2)).sqrt() <= 3.0 + 1e-4));
    }

    #[test]
    fn miter_limit_and_joins() {
        // Very sharp corner: miter length ≈ w / sin(θ/2) far exceeds 4
        let d = "M0 0 L40 5 L0 10";
        let w = 2.0;
        let bevel = stroke_bbox(d, StrokeStyle { width: w, join: Join::Bevel, ..Default::default() });
        let limited = stroke_bbox(d, StrokeStyle { width: w, join: Join::Miter, miter_limit: 4.0, ..Default::default() });
        let long = stroke_bbox(d, StrokeStyle { width: w, join: Join::Miter, miter_limit: 100.0, ..Default::default() });
        let round = stroke_bbox(d, StrokeStyle { width: w, join: Join::Round, ..Default::default() });
        // Past the miter limit: falls back to bevel
        assert!(close4(limited, bevel, 1e-4), "{limited:?} vs {bevel:?}");
        assert!(bevel[2] < 41.0, "{bevel:?}");
        // Within it: the tip reaches 40 + (w/2)/sin(θ/2)
        let half = (5.0f32 / 40.0).atan();
        let tip = 40.0 + (w / 2.0) / half.sin();
        assert!((long[2] - tip).abs() < 0.05, "{} vs {tip}", long[2]);
        // Round join: at most w/2 from the corner
        assert!((round[2] - 41.0).abs() < 0.06, "{round:?}");
        // Right-angle miter: exactly a square corner
        let sq = stroke_bbox("M0 0 H20 V20", StrokeStyle { width: 4.0, ..Default::default() });
        assert!(close4(sq, [0.0, -2.0, 22.0, 20.0], 1e-4), "{sq:?}");
    }

    #[test]
    fn hairlines_and_degenerate_inputs() {
        let f = flatten(&path("M2 5 H30"), 0.25);
        let st = StrokeStyle { width: 0.5, ..Default::default() };
        let (_, m) = cover(&f, None, Some(&st), &Affine::IDENTITY);
        let m = m.unwrap();
        assert!(!m.is_empty());
        assert!(m.vertices.iter().all(|v| v.hair == 0.5));
        // Tessellated at width 1: pixel row 4 (center 4.5) is on the edge of [4.5, 5.5] → 0.5·0.5; nothing drawn is darker than 0.5
        let px = render(&m, 32, 10);
        assert!(px.iter().all(|&b| b <= 128));
        assert_eq!(px[4 * 32 + 10], 64);
        assert_eq!(px[5 * 32 + 10], 64);
        // At scale 4, width 0.5 is 2 device pixels, not a hairline
        let (_, m) = cover(&f, None, Some(&st), &Affine::scale_translate(4.0, 4.0, 0.0, 0.0));
        assert!(m.unwrap().vertices.iter().all(|v| v.hair == 1.0));

        let empty = (Some(CoverMesh::default()), Some(CoverMesh::default()));
        let fill = Some(FillRule::NonZero);
        let sq = flatten(&path("M0 0 H10 V10 Z"), 0.25);
        assert_eq!(cover(&Flat::default(), fill, Some(&st), &Affine::IDENTITY), empty);
        assert_eq!(cover(&sq, fill, Some(&st), &Affine::scale_translate(0.0, 0.0, 1.0, 1.0)), empty);
        assert_eq!(cover(&sq, fill, Some(&st), &Affine::scale_translate(f32::NAN, 1.0, 0.0, 0.0)), empty);
        assert_eq!(cover(&sq, fill, Some(&st), &Affine::scale_translate(1.0, 1.0, f32::INFINITY, 0.0)), empty);
        for w in [0.0, -1.0, f32::NAN, f32::INFINITY] {
            let (_, m) = cover(&sq, None, Some(&StrokeStyle { width: w, ..st }), &Affine::IDENTITY);
            assert!(m.unwrap().is_empty());
        }
        assert_eq!(cover(&sq, None, None, &Affine::IDENTITY), (None, None));
        // Polylines with NaN points are skipped
        let bad = Flat::new(vec![Polyline::new(vec![[0.0, 0.0], [f32::NAN, 1.0], [5.0, 5.0]], true)]);
        let (a, b) = cover(&bad, fill, Some(&StrokeStyle { width: 2.0, cap: Cap::Round, ..st }), &Affine::IDENTITY);
        assert!(a.unwrap().is_empty() && b.unwrap().is_empty());
        // Huge coordinates do not panic
        let huge = flatten(&path("M0 0 L1e30 0 L1e30 1e30 Z"), 0.25);
        let _ = cover(&huge, fill, Some(&StrokeStyle { width: 2.0, ..st }), &Affine::IDENTITY);
    }

    fn fnv(bytes: &[u8]) -> u64 {
        let mut h = 0xcbf2_9ce4_8422_2325u64;
        for &b in bytes {
            h ^= b as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01b3);
        }
        h
    }

    /// Raster checksum of a fixed scene (evenodd ring fill + round stroke + dashed hairline, 2× device scale)
    fn ring_scene() -> u64 {
        let ring = path("M50 10 A40 40 0 1 1 50 90 A40 40 0 1 1 50 10 Z M50 25 A25 25 0 1 0 50 75 A25 25 0 1 0 50 25 Z");
        let xf = Affine::scale_translate(2.0, 2.0, 0.5, 0.25);
        let f = flatten(&ring, DEVICE_TOLERANCE / xf.max_scale());
        let st = StrokeStyle { width: 3.0, cap: Cap::Round, join: Join::Round, miter_limit: 4.0 };
        let (fill, stroke) = cover(&f, Some(FillRule::EvenOdd), Some(&st), &xf);
        let hair = flatten(&path("M5 95 C30 60 70 130 95 95"), DEVICE_TOLERANCE / 2.0);
        let hair = dash(&hair, &[6.0, 3.0], 1.5);
        let (_, hs) = cover(&hair, None, Some(&StrokeStyle { width: 0.3, ..st }), &xf);
        let mut out = vec![0u8; 200 * 200 * 3];
        for (i, m) in [fill.unwrap(), stroke.unwrap(), hs.unwrap()].iter().enumerate() {
            raster(m, 0, 0, 200, 200, &mut out[i * 40000..(i + 1) * 40000], 200);
        }
        fnv(&out)
    }

    /// Pins the cross-platform checksum: a change means geometry or raster results changed (update on purpose when upgrading lyon or changing formulas)
    const RING_SCENE_FNV: u64 = 0xdab8_7cdc_aa54_3e2a;

    #[test]
    fn raster_is_deterministic_and_pinned() {
        let a = ring_scene();
        assert_eq!(a, ring_scene());
        assert_eq!(a, RING_SCENE_FNV, "ring scene checksum changed: {a:#018x}");
    }
}
