//! Paths on the compositor: the path table registered by UploadPath, the PathBlock of a group (SetPath parameters,
//! resting values of trim / dash offset, flattening and tessellation caches), and turning a group's path into a coverage mesh (PathCover input) each frame.
//!
//! - Path id → `Arc<PathData>`: the UI worker's path table deduplicates by content, so one path uploads once; ReleasePath only drops the UI worker's reference, and the `Arc` stays while a group uses it.
//! - Caches: flattening is per scale bucket (`round(4·log2 s)`, reused within a bucket); tessellation (triangles in user units) is cached on the group by (bucket, fill rule, stroke parameters,
//!   trim, dash); the small mesh is reused when the device transform is the same; integer scrolling that meets the snap condition translates the mesh; other transforms in the bucket redo only "transform + snap + boundary edges" (`mesh::build`).
//!   Coverage is rasterized again each frame (there is no cross-frame coverage atlas).
//! - Trim and dash offset are three property channels (Prop StrokeStart / StrokeEnd / DashOffset): Animate, Keyframes and value bindings drive them;
//!   each frame the compositor cuts the polyline and then tessellates the stroke, without the UI worker.
//! - With feature `vector` off there is no tessellation (no lyon): UploadPath / SetPath report an error instead of being silently ignored, and nothing is drawn.
//! - Fill and stroke may be gradients (registered by UploadGradient, the group holds an `Arc`); a group may have a clip path (SetClip, [`ClipBlock`]); large paths
//!   (more than [`lapis_path::flatten::LARGE`] points after flattening) are first culled to the visible area (stroke: only segments touching it; fill: clamped into it), then adjacent points are merged at 0.25 device
//!   pixel. The visible area is the user-unit bounds of the current clip, extended by half on each side, and is reused while translation stays within it (dragging a map does not retessellate).

use lapis_path::paint::Gradient;
use lapis_path::{Affine, CoverMesh, PathData};
use std::sync::Arc;

use crate::wire::{PathFlag, SetPathRec};

/// Local path geometry as authored. Both pickers use the same trim values,
/// independent of compositor-only paint animation.
/// A path flattened, with the bits of the tolerance it was flattened to.
type Flattened = std::cell::RefCell<Option<(u32, lapis_path::flatten::Flat)>>;

#[derive(Clone, Copy, Default)]
pub(crate) struct PathGeometry {
    /// User coordinates to group-local layout points.
    pub m: [f32; 6],
    flags: u32,
    width: f32,
    mode: u32,
    painted_stroke: bool,
    slop: f32,
    start: f32,
    end: f32,
    offset: f32,
}

impl PathGeometry {
    pub fn new(r: &SetPathRec) -> Self {
        Self {
            m: [r.m0, r.m1, r.m2, r.m3, r.m4, r.m5],
            flags: r.flags, width: r.strokeWidth, mode: r.hitTest, slop: r.hitSlop,
            // HasStroke excludes zero width, but a specified stroke can still have hitSlop.
            painted_stroke: r.flags & PathFlag::HasStroke != 0 || r.stroke != 0,
            start: r.start, end: r.end, offset: r.dashOffset,
        }
    }

    pub fn clip(m: [f32; 6], evenodd: bool) -> Self {
        Self { m, flags: if evenodd { PathFlag::EvenOdd } else { 0 }, mode: 1, ..Default::default() }
    }

    /// The caller has already tested the box. Clips use the fill only.
    pub fn contains(&self, data: &PathData, dash: &[f32], point: [f32; 2]) -> bool {
        self.contains_cached(data, dash, point, &Default::default())
    }

    /// `flat` keeps `data` flattened for the last scale: a pointer moving over a long path asks at every sample.
    fn contains_cached(&self, data: &PathData, dash: &[f32], [x, y]: [f32; 2], flat: &Flattened) -> bool {
        use lapis_path::{flatten, hit::{FillRule, hit_fill, hit_stroke}};
        let (fill, stroke) = match self.mode {
            1 => (true, false),
            2 => (false, true),
            3 => return true,
            4 => return false,
            _ => (self.flags & PathFlag::HasFill != 0, self.painted_stroke),
        };
        if !fill && !stroke { return false; }
        let xf = Affine::new(self.m);
        let Some(inv) = xf.invert() else { return false };
        let s = xf.max_scale().max(1e-6);
        let tolerance = 0.25 / s;
        let mut kept = flat.borrow_mut();
        if kept.as_ref().is_none_or(|k| k.0 != tolerance.to_bits()) {
            *kept = Some((tolerance.to_bits(), flatten::flatten(data, tolerance)));
        }
        let Some((_, flat)) = kept.as_ref() else { return false };
        let (ux, uy) = inv.apply(x, y);
        let rule = if self.flags & PathFlag::EvenOdd != 0 { FillRule::EvenOdd } else { FillRule::NonZero };
        if fill && hit_fill(flat, rule, ux, uy) { return true; }
        if !stroke { return false; }
        let width = if self.flags & PathFlag::NonScalingStroke != 0 { self.width / s } else { self.width };
        let half = width / 2.0 + self.slop / s;
        let (start, end) = (self.start.clamp(0., 1.), self.end.clamp(0., 1.));
        if end <= start { return false; }
        if start == 0. && end == 1. && dash.is_empty() {
            return hit_stroke(flat, half, ux, uy);
        }
        hit_stroke(&flatten::trim_dash(flat, start, end, dash, self.offset), half, ux, uy)
    }
}

/// A group's path (SetPath; only when path ≠ 0).
pub(crate) struct PathBlock {
    pub path_id: u32,
    pub path: Option<Arc<PathData>>,
    pub geometry: PathGeometry,
    /// Fill and stroke colors used for drawing (0xRRGGBBAA, not premultiplied): written back by PaintBlock during color transitions (ColorSlot Fill / Stroke).
    pub fill: u32,
    pub stroke: u32,
    /// When fill / stroke is a gradient (PathFlag FillGradient / StrokeGradient), only the color's alpha (opacity) is used.
    pub fill_grad: Option<Arc<Gradient>>,
    pub stroke_grad: Option<Arc<Gradient>>,
    pub miter: f32,
    pub cap_join: u32,
    pub dash: Vec<f32>,
    /// Resting channel values (when not in AnimBlock).
    pub rest_start: f32,
    pub rest_end: f32,
    pub rest_dash: f32,
    flat: Flattened,
    #[cfg(feature = "vector")]
    cache: Cache,
}

impl Default for PathBlock {
    fn default() -> Self {
        PathBlock {
            path_id: 0,
            path: None,
            geometry: PathGeometry { m: [1., 0., 0., 1., 0., 0.], width: 1., end: 1., ..Default::default() },
            fill: 0,
            stroke: 0,
            fill_grad: None,
            stroke_grad: None,
            miter: 4.0,
            cap_join: 0,
            dash: Vec::new(),
            rest_start: 0.0,
            rest_end: 1.0,
            rest_dash: 0.0,
            flat: Default::default(),
            #[cfg(feature = "vector")]
            cache: Cache::default(),
        }
    }
}

impl PathBlock {
    /// SetPath: geometry and paint (the caller transitions colors via set_color). Comp keeps trim / dash offset that a value binding holds.
    pub fn set(&mut self, r: &SetPathRec, path: Option<Arc<PathData>>, dash: &[f32]) {
        if self.path_id != r.path || path.as_ref().map(Arc::as_ptr) != self.path.as_ref().map(Arc::as_ptr) {
            self.flat = Default::default();
            #[cfg(feature = "vector")]
            {
                self.cache = Cache::default();
            }
        }
        self.path_id = r.path;
        self.path = path;
        self.geometry = PathGeometry::new(r);
        self.miter = r.miterLimit;
        self.cap_join = r.capJoin;
        self.dash.clear();
        self.dash.extend_from_slice(dash);
    }

    pub fn contains(&self, point: [f32; 2]) -> bool {
        // An animation channel can allocate a block on a plain box.
        self.path_id == 0 || self.path.as_ref().is_some_and(|data| self.geometry.contains_cached(data, &self.dash, point, &self.flat))
    }

    /// Local bounds (group local coordinates, points; with a margin of half the line width times the miter limit): a rotated layer must include stroke outside the box.
    pub fn local_bounds(&self) -> Option<[f32; 4]> {
        let p = self.path.as_ref()?;
        let [x0, y0, x1, y1] = p.bounds();
        let m = self.geometry.m;
        let mut b = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
        for (x, y) in [(x0, y0), (x1, y0), (x0, y1), (x1, y1)] {
            let tx = m[0] * x + m[2] * y + m[4];
            let ty = m[1] * x + m[3] * y + m[5];
            b = [b[0].min(tx), b[1].min(ty), b[2].max(tx), b[3].max(ty)];
        }
        let s = Affine::new(m).max_scale();
        let w = if self.geometry.flags & PathFlag::HasStroke != 0 {
            self.geometry.width * if self.geometry.flags & PathFlag::NonScalingStroke != 0 { 1.0 } else { s }
        } else { 0.0 };
        let e = w * 0.5 * self.miter.max(1.5) + 1.0;
        Some([b[0] - e, b[1] - e, b[2] + e, b[3] + e])
    }
}

/// What one group's path draws in one frame: user units → device pixel transform, trim, dash offset, opacity.
pub(crate) struct Frame {
    pub xf: Affine,
    /// Clip of the current target (device pixels [x0, y0, x1, y1]): large paths are culled by it.
    pub clip: [f32; 4],
    /// Device pixels per point (line width of non-scaling-stroke).
    pub device_scale: f32,
    pub start: f32,
    pub end: f32,
    pub dash_offset: f32,
}

/// Flattening and tessellation caches.
#[cfg(feature = "vector")]
#[derive(Default)]
struct Cache {
    fill_mesh: DeviceCache,
    stroke_mesh: DeviceCache,
    flat: Option<(i32, lapis_path::flatten::Flat)>,
    /// Bounds of the flattened result (user units; for objectBoundingBox gradients).
    bounds: [f32; 4],
    /// Culling and merging of large paths: (scale bucket, culling area (user units), generation, fill polylines, stroke polylines).
    cull: Option<Cull>,
    cull_gen: u32,
    fill: Option<(FillKey, Vec<[f32; 2]>)>,
    stroke: Option<(StrokeKey, Vec<[f32; 2]>, f32)>,
}

#[cfg(feature = "vector")]
struct Cull {
    bucket: i32,
    region: [f32; 4],
    /// Stroke culling only without trim / dashes (they measure by arc length).
    exact_stroke: bool,
    generation: u32,
    fill: lapis_path::flatten::Flat,
    stroke: lapis_path::flatten::Flat,
}

#[cfg(feature = "vector")]
#[derive(Clone, Copy, PartialEq)]
struct FillKey {
    bucket: i32,
    evenodd: bool,
    /// Generation of large path culling (0 = not culled).
    cull: u32,
}

#[cfg(feature = "vector")]
#[derive(Clone, PartialEq)]
struct StrokeKey {
    bucket: i32,
    cull: u32,
    /// Bits of the tessellation line width (user units).
    width: u32,
    /// Coverage of a hairline (see meshes).
    hair: u32,
    cap_join: u32,
    miter: u32,
    start: u32,
    end: u32,
    dash: Vec<u32>,
    dash_offset: u32,
}

/// Scale bucket: s rounded on a 2^(1/4) ladder.
#[cfg(feature = "vector")]
fn bucket(s: f32) -> i32 {
    (4.0 * libm::log2f(s)).round().clamp(-200.0, 200.0) as i32
}

#[cfg(feature = "vector")]
fn bucket_scale(b: i32) -> f32 {
    libm::exp2f(b as f32 / 4.0)
}

/// Coverage meshes of one frame: (fill, stroke), both in device pixels (coordinates of the current target).
#[cfg(feature = "vector")]
pub(crate) fn meshes(pb: &mut PathBlock, f: &Frame) -> (Option<CoverMesh>, Option<CoverMesh>) {
    use lapis_path::flatten;
    use lapis_path::tess::{self, Cap, FillRule, Join, StrokeStyle};
    let Some(path) = pb.path.clone() else { return (None, None) };
    let s = f.xf.max_scale();
    if s <= 1e-6 || !s.is_finite() {
        return (None, None);
    }
    let b = bucket(s);
    // Flattening tolerance 0.25 device pixel (at this bucket's scale).
    let tol = 0.25 / bucket_scale(b);
    if pb.cache.flat.as_ref().is_none_or(|(k, _)| *k != b) {
        let fl = flatten::flatten(&path, tol);
        pb.cache.bounds = flat_bounds(&fl);
        pb.cache.flat = Some((b, fl));
        pb.cache.cull = None;
    }
    let start = f.start.clamp(0.0, 1.0);
    let end = f.end.clamp(0.0, 1.0);
    let has_stroke = pb.geometry.flags & PathFlag::HasStroke != 0 && (pb.stroke & 255) != 0 && pb.geometry.width > 0.0 && end > start;
    let device_w = if pb.geometry.flags & PathFlag::NonScalingStroke != 0 { pb.geometry.width * f.device_scale } else { pb.geometry.width * s };
    // Large path: cull by visible area, then merge adjacent points.
    let full = &pb.cache.flat.as_ref().unwrap().1;
    let mut cull_gen = 0;
    if flatten::point_count(full) > flatten::LARGE {
        let exact_stroke = start == 0.0 && end == 1.0 && pb.dash.is_empty();
        let reach = if has_stroke { device_w.max(1.0) * 0.5 * pb.miter.max(1.5) } else { 0.0 } + 2.0;
        if let Some(v) = visible_user_rect(&f.xf, f.clip, reach) {
            let reuse = pb.cache.cull.as_ref().is_some_and(|c| c.bucket == b && c.exact_stroke == exact_stroke && contains(c.region, v));
            if !reuse {
                let (hw, hh) = ((v[2] - v[0]) * 0.5, (v[3] - v[1]) * 0.5);
                let region = [v[0] - hw, v[1] - hh, v[2] + hw, v[3] + hh];
                pb.cache.cull_gen = pb.cache.cull_gen.wrapping_add(1).max(1);
                let fill = flatten::merge(&flatten::clamp_fill(full, region), tol);
                let stroke = flatten::merge(&if exact_stroke { flatten::cull_stroke(full, region) } else { full.clone() }, tol);
                pb.cache.cull = Some(Cull { bucket: b, region, exact_stroke, generation: pb.cache.cull_gen, fill, stroke });
            }
            cull_gen = pb.cache.cull.as_ref().unwrap().generation;
        }
    }
    let cull = pb.cache.cull.as_ref().filter(|c| c.generation == cull_gen && cull_gen != 0);
    let fill_flat = cull.map_or(&pb.cache.flat.as_ref().unwrap().1, |c| &c.fill);
    let stroke_flat = cull.map_or(&pb.cache.flat.as_ref().unwrap().1, |c| &c.stroke);
    let mut fill_mesh = None;
    if pb.geometry.flags & PathFlag::HasFill != 0 && (pb.fill & 255) != 0 {
        let key = FillKey { bucket: b, evenodd: pb.geometry.flags & PathFlag::EvenOdd != 0, cull: cull_gen };
        if pb.cache.fill.as_ref().is_none_or(|(k, _)| *k != key) {
            let mut tris = Vec::new();
            tess::fill_triangles(fill_flat, if key.evenodd { FillRule::EvenOdd } else { FillRule::NonZero }, &mut tris);
            pb.cache.fill_mesh = DeviceCache::default();
            pb.cache.fill = Some((key, tris));
        }
        fill_mesh = Some(pb.cache.fill_mesh.resolve(&pb.cache.fill.as_ref().unwrap().1, &f.xf, 1.0, true));
    }
    let mut stroke_mesh = None;
    if let Some((user_w, hair)) = tess::stroke_width(device_w, s).filter(|_| has_stroke) {
        // Line width (non-scaling-stroke: points → device pixels; hairlines see stroke_width).
        let key = StrokeKey {
            bucket: b,
            cull: cull_gen,
            width: user_w.to_bits(),
            hair: hair.to_bits(),
            cap_join: pb.cap_join,
            miter: pb.miter.to_bits(),
            start: start.to_bits(),
            end: end.to_bits(),
            dash: pb.dash.iter().map(|v| v.to_bits()).collect(),
            dash_offset: f.dash_offset.to_bits(),
        };
        if pb.cache.stroke.as_ref().is_none_or(|(k, _, _)| *k != key) {
            let style = StrokeStyle {
                width: user_w,
                cap: match pb.cap_join & 15 {
                    1 => Cap::Round,
                    2 => Cap::Square,
                    _ => Cap::Butt,
                },
                join: match (pb.cap_join >> 4) & 15 {
                    1 => Join::Round,
                    2 => Join::Bevel,
                    _ => Join::Miter,
                },
                miter_limit: if pb.miter >= 1.0 { pb.miter } else { 4.0 },
            };
            let mut tris = Vec::new();
            if start == 0.0 && end == 1.0 && pb.dash.is_empty() {
                tess::stroke_triangles(stroke_flat, &style, tol, &mut tris);
            } else {
                let part = flatten::trim_dash(stroke_flat, start, end, &pb.dash, f.dash_offset);
                tess::stroke_triangles(&part, &style, tol, &mut tris);
            }
            pb.cache.stroke_mesh = DeviceCache::default();
            pb.cache.stroke = Some((key, tris, hair));
        }
        let (_, tris, hair) = pb.cache.stroke.as_ref().unwrap();
        stroke_mesh = Some(pb.cache.stroke_mesh.resolve(tris, &f.xf, *hair, false));
    }
    (fill_mesh, stroke_mesh)
}

/// Bounds of the flattened result (all 0 when empty).
#[cfg(feature = "vector")]
fn flat_bounds(f: &lapis_path::flatten::Flat) -> [f32; 4] {
    let mut b = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    for l in &f.lines {
        for p in &l.points {
            b = [b[0].min(p[0]), b[1].min(p[1]), b[2].max(p[0]), b[3].max(p[1])];
        }
    }
    if b[0] > b[2] {
        [0.0; 4]
    } else {
        b
    }
}

/// Bounds in user units of the device-pixel clip rect (extended by `reach` pixels); None when the transform is not invertible.
#[cfg(feature = "vector")]
fn visible_user_rect(xf: &Affine, clip: [f32; 4], reach: f32) -> Option<[f32; 4]> {
    let inv = xf.invert()?;
    let (x0, y0, x1, y1) = ((clip[0] - reach), (clip[1] - reach), (clip[2] + reach), (clip[3] + reach));
    let mut b = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
    for (x, y) in [(x0, y0), (x1, y0), (x0, y1), (x1, y1)] {
        let (u, v) = inv.apply(x, y);
        b = [b[0].min(u), b[1].min(v), b[2].max(u), b[3].max(v)];
    }
    b.iter().all(|v| v.is_finite()).then_some(b)
}

#[cfg(feature = "vector")]
fn contains(outer: [f32; 4], inner: [f32; 4]) -> bool {
    outer[0] <= inner[0] && outer[1] <= inner[1] && outer[2] >= inner[2] && outer[3] >= inner[3]
}

impl PathBlock {
    /// For tests: stroke polyline point count after large path culling (None when not culled).
    #[cfg(all(test, feature = "vector"))]
    pub fn culled_points(&self) -> Option<usize> {
        self.cache.cull.as_ref().map(|c| lapis_path::flatten::point_count(&c.stroke))
    }

    /// Bounds of the path in user units (after flattening; for objectBoundingBox gradients). Before flattening, the control point bounds.
    pub fn user_bounds(&self) -> [f32; 4] {
        #[cfg(feature = "vector")]
        if self.cache.flat.is_some() {
            return self.cache.bounds;
        }
        self.path.as_ref().map_or([0.0; 4], |p| p.bounds())
    }
}

/// A group's clip path (SetClip, clipPath): path, rule, matrix from user units to group local coordinates (points), fill triangles cached by scale bucket.
pub(crate) struct ClipBlock {
    pub path_id: u32,
    pub path: Arc<PathData>,
    pub evenodd: bool,
    pub m: [f32; 6],
    #[cfg(feature = "vector")]
    cache: Option<(i32, bool, Vec<[f32; 2]>)>,
}

impl ClipBlock {
    pub fn contains(&self, point: [f32; 2]) -> bool {
        PathGeometry::clip(self.m, self.evenodd).contains(&self.path, &[], point)
    }

    pub fn new(path_id: u32, path: Arc<PathData>, evenodd: bool, m: [f32; 6]) -> ClipBlock {
        ClipBlock {
            path_id,
            path,
            evenodd,
            m,
            #[cfg(feature = "vector")]
            cache: None,
        }
    }

    /// Coverage mesh of this frame (`xf`: user units → device pixels of the current target).
    #[cfg(feature = "vector")]
    pub fn mesh(&mut self, xf: &Affine) -> Option<CoverMesh> {
        use lapis_path::flatten;
        use lapis_path::tess::{self, FillRule};
        let s = xf.max_scale();
        if s <= 1e-6 || !s.is_finite() {
            return None;
        }
        let b = bucket(s);
        if self.cache.as_ref().is_none_or(|(k, e, _)| *k != b || *e != self.evenodd) {
            let flat = flatten::flatten(&self.path, 0.25 / bucket_scale(b));
            let mut tris = Vec::new();
            tess::fill_triangles(&flat, if self.evenodd { FillRule::EvenOdd } else { FillRule::NonZero }, &mut tris);
            self.cache = Some((b, self.evenodd, tris));
        }
        Some(tess::device_mesh(&self.cache.as_ref().unwrap().2, xf, 1.0, true))
    }

    #[cfg(not(feature = "vector"))]
    pub fn mesh(&mut self, _xf: &Affine) -> Option<CoverMesh> {
        None
    }
}

/// GradientRec data → gradient (None when the stop count does not match).
pub(crate) fn decode_gradient(r: &crate::wire::GradientRec, stops: &[u32]) -> Option<Gradient> {
    let n = r.count as usize;
    if stops.len() < n * 2 {
        return None;
    }
    let stops: Vec<lapis_path::paint::Stop> =
        (0..n.min(lapis_path::paint::MAX_STOPS)).map(|k| lapis_path::paint::Stop { offset: f32::from_bits(stops[2 * k]), color: stops[2 * k + 1] }).collect();
    Some(Gradient::new(r.kind, r.units, r.spread, [r.p0, r.p1, r.p2, r.p3, r.p4, r.p5], &stops))
}

// Invalidate with the corresponding tessellation. A translated f32 sum may
// cross a snap boundary, so verify grid positions before reuse. Bound retained
// storage per paint to 48 KiB, including the capacity of the copied mesh.
#[cfg(feature = "vector")]
#[derive(Default)]
struct DeviceCache(Option<Box<(Affine, CoverMesh)>>, #[cfg(test)] usize);

#[cfg(feature = "vector")]
fn snapped_shift(tris: &[[f32; 2]], old: Affine, new: Affine, fill: bool) -> Option<(i32, i32)> {
    use lapis_path::mesh::{SUBPIXEL, snap};
    if (old.a, old.b, old.c, old.d) != (new.a, new.b, new.c, new.d) { return None; }
    let (dx, dy) = (new.tx - old.tx, new.ty - old.ty);
    if dx.fract() != 0. || dy.fract() != 0. || dx.abs().max(dy.abs()) > 32768. { return None; }
    // Inside this range every 24.8 grid point is exact in f32. The projection
    // in conform_fill rounds half ties away from zero, so require a common
    // half-axis for each translated coordinate of a multi-triangle fill.
    let (mut min, mut max) = ([i32::MAX; 2], [i32::MIN; 2]);
    for &[x, y] in tris {
        let (u, v) = old.apply(x, y);
        let (s, t) = new.apply(x, y);
        for (i, (a, b, d)) in [(u, s, dx), (v, t, dy)].into_iter().enumerate() {
            if !(a.abs() < 32768. && b.abs() < 32768.) { return None; }
            let (p, q) = (snap(a), snap(b));
            if q - p != (d * SUBPIXEL) as i32 { return None; }
            min[i] = min[i].min(p).min(q);
            max[i] = max[i].max(p).max(q);
        }
    }
    if fill && tris.len() > 3 && [dx, dy].into_iter().enumerate().any(|(i, d)| d != 0. && min[i] < 0 && max[i] > 0) {
        return None;
    }
    Some((dx as i32, dy as i32))
}

#[cfg(feature = "vector")]
impl DeviceCache {
    fn resolve(&mut self, tris: &[[f32; 2]], xf: &Affine, hair: f32, fill: bool) -> CoverMesh {
        if let Some((key, mesh)) = self.0.as_deref_mut() {
            if key == xf { return mesh.clone(); }
            if let Some((dx, dy)) = snapped_shift(tris, *key, *xf, fill) {
                mesh.move_snapped(dx, dy);
                *key = *xf;
                return mesh.clone();
            }
        }
        #[cfg(test)]
        { self.1 += 1; }
        let mesh = lapis_path::tess::device_mesh(tris, xf, hair, fill);
        self.0 = (mesh.vertices.len() <= 1024).then(|| Box::new((*xf, mesh.clone())));
        mesh
    }
}

/// With vector off: report an error, draw nothing.
#[cfg(not(feature = "vector"))]
pub(crate) fn meshes(_pb: &mut PathBlock, _f: &Frame) -> (Option<CoverMesh>, Option<CoverMesh>) {
    (None, None)
}

/// A program with vector off received a path command (UploadPath / SetPath / SetClip): report each command kind once.
pub(crate) fn unsupported(what: &str) {
    use std::sync::atomic::{AtomicU32, Ordering};
    static SEEN: AtomicU32 = AtomicU32::new(0);
    let bit = match what {
        "UploadPath" => 1,
        "SetPath" => 2,
        _ => 4,
    };
    if SEEN.fetch_or(bit, Ordering::Relaxed) & bit == 0 {
        eprintln!("lith: lapis: {what} received but this program was built without the `vector` feature; the path is not drawn");
    }
}

#[cfg(all(test, feature = "vector"))]
#[test]
fn device_cache_tracks_subpixel_changes() {
    let tris = [[0.0, 0.0], [10.0, 0.0], [5.0, 8.0]];
    let mut cache = DeviceCache::default();
    for tx in [0.0, 0.0, 0.125, 1.125] {
        let xf = Affine::new([1.0, 0.0, 0.0, 1.0, tx, 0.0]);
        assert_eq!(cache.resolve(&tris, &xf, 1.0, true), lapis_path::tess::device_mesh(&tris, &xf, 1.0, true));
        assert_eq!(cache.0.as_ref().unwrap().0, xf);
    }
}

#[cfg(all(test, feature = "vector"))]
#[test]
fn scroll_reuses_snapped_triangles_without_changing_fringes() {
    let tris = [[0., 0.], [13.25, 1.5], [0., 8.], [13.25, 1.5], [12., 9.], [0., 8.]];
    for fill in [false, true] {
        let mut cache = DeviceCache::default();
        for i in 0..128 {
            let xf = Affine::translate(0.125 + i as f32, 2.25 + i as f32 * 31.);
            assert_eq!(cache.resolve(&tris, &xf, 1., fill), lapis_path::tess::device_mesh(&tris, &xf, 1., fill));
        }
        assert_eq!(cache.1, 1);
    }
    let near = [[0.00195, 1.]];
    assert!(snapped_shift(&near, Affine::default(), Affine::translate(4096., 0.), true).is_none());
}
