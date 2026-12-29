//! Flattening, arc length tables, trim and dashes.
//!
//! - [`flatten`]: quadratic / cubic Beziers sampled uniformly by Wang's formula (the segment count bounds the distance from polyline to curve by the tolerance; only f32 arithmetic and sqrt, deterministic).
//!   Consecutive duplicate points are removed; a closed subpath drops an end equal to its start; a subpath of one point gives a one-point polyline (round / square caps draw a dot there).
//! - [`Polyline`]: points, closed flag, cumulative arc length table (`cum[i]` is the length from the start to vertex i; closed has one more entry back to the start).
//! - [`trim`] / [`dash`] / [`trim_dash`]: cut by length normalized over all subpaths; dashes with SVG semantics (restart on each subpath,
//!   measured from the start of the **original** subpath after trim). The cut parts are all open polylines.

/// One flattened subpath
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Polyline {
    pub points: Vec<[f32; 2]>,
    /// Closed (the last point connects to the first); a one-point polyline is always open
    pub closed: bool,
    /// Cumulative arc length: `cum[0] = 0`, `cum[i]` to vertex i; if closed `cum[points.len()]` is the whole loop. Length = segment count + 1
    pub cum: Vec<f32>,
}

impl Polyline {
    /// Build a polyline from points with its arc length table (no deduplication; a polyline with non-finite coordinates is skipped as empty, so the cumulative length stays finite and monotonic)
    pub fn new(points: Vec<[f32; 2]>, closed: bool) -> Polyline {
        if !points.iter().all(finite) {
            return Polyline { points: Vec::new(), closed: false, cum: Vec::new() };
        }
        let closed = closed && points.len() >= 2;
        let n = points.len();
        let segs = if n == 0 { 0 } else if closed { n } else { n - 1 };
        let mut cum = Vec::with_capacity(segs + 1);
        let mut acc = 0.0f32;
        if n > 0 {
            cum.push(0.0);
        }
        for i in 0..segs {
            let (a, b) = (points[i], points[(i + 1) % n]);
            let d = dist(a, b);
            if d.is_finite() && d > 0.0 {
                acc = (acc + d).min(f32::MAX);
            }
            cum.push(acc);
        }
        Polyline { points, closed, cum }
    }

    /// Total length (0 for a one-point polyline)
    pub fn length(&self) -> f32 {
        self.cum.last().copied().unwrap_or(0.0)
    }

    /// Segment count (closed includes the segment back to the start)
    pub fn segment_count(&self) -> usize {
        self.cum.len().saturating_sub(1)
    }

    /// The two endpoints of segment i
    #[inline]
    pub fn segment(&self, i: usize) -> ([f32; 2], [f32; 2]) {
        let n = self.points.len();
        (self.points[i % n], self.points[(i + 1) % n])
    }

    /// The point at arc length `s` (clamped to [0, length])
    pub fn point_at(&self, s: f32) -> [f32; 2] {
        if self.points.is_empty() {
            return [0.0, 0.0];
        }
        let segs = self.segment_count();
        let len = self.length();
        if segs == 0 || !len.is_finite() || len <= 0.0 {
            return self.points[0];
        }
        let s = if s.is_nan() { 0.0 } else { s.clamp(0.0, len) };
        // The first segment with cum[i + 1] >= s
        let i = self.cum[1..].partition_point(|&c| c < s).min(segs - 1);
        self.lerp_in(i, s)
    }

    fn lerp_in(&self, i: usize, s: f32) -> [f32; 2] {
        let (a, b) = self.segment(i);
        let l = self.cum[i + 1] - self.cum[i];
        if !l.is_finite() || l <= 0.0 {
            return a;
        }
        let raw_t = (s - self.cum[i]) / l;
        let t = if raw_t.is_nan() { 0.0 } else { raw_t.clamp(0.0, 1.0) };
        if t == 1.0 {
            return b;
        }
        [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
    }

    /// Cut out the arc length [s0, s1] (0 ≤ s0 ≤ s1 ≤ length), open; a single point if s0 == s1
    fn extract(&self, s0: f32, s1: f32) -> Polyline {
        let segs = self.segment_count();
        if segs == 0 {
            return Polyline::new(vec![self.points[0]], false);
        }
        let i0 = self.cum[1..].partition_point(|&c| c <= s0).min(segs - 1);
        let i1 = self.cum[1..].partition_point(|&c| c < s1).min(segs - 1).max(i0);
        let a = self.lerp_in(i0, s0);
        if s1 <= s0 {
            return Polyline::new(vec![a], false);
        }
        let b = self.lerp_in(i1, s1);
        let mut pts = Vec::with_capacity(i1 - i0 + 2);
        pts.push(a);
        for j in i0 + 1..=i1 {
            push_dedup(&mut pts, self.points[j % self.points.len()]);
        }
        push_dedup(&mut pts, b);
        Polyline::new(pts, false)
    }
}

/// The whole flattened path: the subpath polylines and the total length (sum over all subpaths, trim is normalized by it)
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Flat {
    pub lines: Vec<Polyline>,
    pub total: f32,
}

impl Flat {
    /// Build from polylines and compute the total length
    pub fn new(lines: Vec<Polyline>) -> Flat {
        let mut total = 0.0;
        for l in &lines {
            total += l.length();
        }
        Flat { lines, total }
    }
    pub fn is_empty(&self) -> bool {
        self.lines.is_empty()
    }
}

#[inline]
fn dist(a: [f32; 2], b: [f32; 2]) -> f32 {
    let dx = b[0] as f64 - a[0] as f64;
    let dy = b[1] as f64 - a[1] as f64;
    (dx * dx + dy * dy).sqrt() as f32
}

#[inline]
fn push_dedup(v: &mut Vec<[f32; 2]>, p: [f32; 2]) {
    if v.last() != Some(&p) {
        v.push(p);
    }
}

#[inline]
fn finite(p: &[f32; 2]) -> bool {
    p[0].is_finite() && p[1].is_finite()
}

/// Maximum segments per curve (guards against pathological input)
const MAX_SEGMENTS: f32 = 1024.0;

/// Wang's formula: an n-th degree Bezier sampled in k uniform segments has polyline-curve distance ≤ n(n−1)/8 · max|Δ²P| / k²
fn wang(m: f64, degree_factor: f64, tol: f32) -> usize {
    if !m.is_finite() || m <= 0.0 {
        return if m.is_infinite() { MAX_SEGMENTS as usize } else { 1 };
    }
    let n = (degree_factor * m / (tol as f64)).sqrt().ceil();
    if n.is_finite() {
        n.clamp(1.0, MAX_SEGMENTS as f64) as usize
    } else {
        MAX_SEGMENTS as usize
    }
}

#[inline]
fn norm64(x: f64, y: f64) -> f64 {
    (x * x + y * y).sqrt()
}

/// Flatten to a tolerance (user units; the caller uses 0.25 / maximum scale). Non-finite points: that command is skipped (a non-finite `Move` skips up to the next `Move`).
pub fn flatten(p: &crate::data::PathData, tolerance: f32) -> Flat {
    use crate::data::Verb;
    let tol = if tolerance.is_finite() && tolerance > 0.0 { tolerance.max(1e-4) } else { 0.25 };
    let mut lines = Vec::new();
    let mut cur: Option<Vec<[f32; 2]>> = None;
    let mut last = [0.0f32; 2];
    let mut start = [0.0f32; 2];
    let mut dead = false;
    let finish = |cur: &mut Option<Vec<[f32; 2]>>, closed: bool, lines: &mut Vec<Polyline>| {
        if let Some(mut pts) = cur.take() {
            if closed && pts.len() >= 2 && pts.first() == pts.last() {
                pts.pop();
            }
            lines.push(Polyline::new(pts, closed));
        }
    };
    let mut k = 0;
    // a moveto alone draws nothing (SVG), unlike `M x y Z` or `M x y L x y`
    let mut moved = false;
    for &v in &p.verbs {
        let n = v.points();
        let Some(pts) = p.points.get(k..k + n) else { break };
        k += n;
        if moved && v == Verb::Move {
            cur = None;
        }
        moved = v == Verb::Move;
        if v == Verb::Move {
            finish(&mut cur, false, &mut lines);
            dead = !finite(&pts[0]);
            if !dead {
                cur = Some(vec![pts[0]]);
                last = pts[0];
                start = pts[0];
            }
            continue;
        }
        if v == Verb::Close {
            if !dead && cur.is_some() {
                finish(&mut cur, true, &mut lines);
                last = start;
            }
            continue;
        }
        if dead || !pts.iter().all(finite) {
            continue;
        }
        // Drawing after Z without M: starts at the subpath start
        let line = cur.get_or_insert_with(|| vec![last]);
        let p0 = last;
        match v {
            Verb::Line => push_dedup(line, pts[0]),
            Verb::Quad => {
                let (p1, p2) = (pts[0], pts[1]);
                let m = norm64(
                    p0[0] as f64 - 2.0 * p1[0] as f64 + p2[0] as f64,
                    p0[1] as f64 - 2.0 * p1[1] as f64 + p2[1] as f64,
                );
                let segs = wang(m, 0.25, tol);
                for i in 1..segs {
                    let t = i as f32 / segs as f32;
                    let mt = 1.0 - t;
                    let (a, b, c) = (mt * mt, 2.0 * mt * t, t * t);
                    push_dedup(line, [a * p0[0] + b * p1[0] + c * p2[0], a * p0[1] + b * p1[1] + c * p2[1]]);
                }
                push_dedup(line, p2);
            }
            Verb::Cubic => {
                let (p1, p2, p3) = (pts[0], pts[1], pts[2]);
                let m1 = norm64(
                    p0[0] as f64 - 2.0 * p1[0] as f64 + p2[0] as f64,
                    p0[1] as f64 - 2.0 * p1[1] as f64 + p2[1] as f64,
                );
                let m2 = norm64(
                    p1[0] as f64 - 2.0 * p2[0] as f64 + p3[0] as f64,
                    p1[1] as f64 - 2.0 * p2[1] as f64 + p3[1] as f64,
                );
                let segs = wang(m1.max(m2), 0.75, tol);
                for i in 1..segs {
                    let t = i as f32 / segs as f32;
                    let mt = 1.0 - t;
                    let (a, b, c, d) = (mt * mt * mt, 3.0 * mt * mt * t, 3.0 * mt * t * t, t * t * t);
                    push_dedup(
                        line,
                        [
                            a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
                            a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
                        ],
                    );
                }
                push_dedup(line, p3);
            }
            Verb::Move | Verb::Close => unreachable!(),
        }
        last = pts[n - 1];
    }
    if moved {
        cur = None;
    }
    finish(&mut cur, false, &mut lines);
    Flat::new(lines)
}

/// Result of trim: each piece with its start arc length in the original path (the dash phase is measured from the original start)
fn trim_pieces(f: &Flat, start: f32, end: f32) -> Vec<(Polyline, f32)> {
    let (start, end) = (start.clamp(0.0, 1.0), end.clamp(0.0, 1.0));
    // NaN also ends up "empty" here
    if end <= start || end.is_nan() || start.is_nan() {
        return Vec::new();
    }
    if start == 0.0 && end == 1.0 {
        return f.lines.iter().map(|l| (l.clone(), 0.0)).collect();
    }
    let (a, b) = (start * f.total, end * f.total);
    let mut out = Vec::new();
    let mut base = 0.0f32;
    for l in &f.lines {
        let len = l.length();
        if len == 0.0 {
            if a <= base && base <= b {
                out.push((l.clone(), 0.0));
            }
        } else {
            let lo = a.max(base);
            let hi = b.min(base + len);
            if hi > lo {
                let (s0, s1) = ((lo - base).max(0.0), (hi - base).min(len));
                if s0 == 0.0 && s1 >= len {
                    out.push((l.clone(), 0.0));
                } else {
                    out.push((l.extract(s0, s1), s0));
                }
            }
        }
        base += len;
    }
    out
}

/// Keep the part between [start·total, end·total]: both clamped to [0, 1]; empty if `end <= start`; [0, 1] is copied unchanged;
/// a cut closed polyline becomes open (no wrap-around).
pub fn trim(f: &Flat, start: f32, end: f32) -> Flat {
    Flat::new(trim_pieces(f, start, end).into_iter().map(|(l, _)| l).collect())
}

/// Normalized dash pattern (even number of entries, sum > 0)
struct Dash {
    pat: Vec<f32>,
    period: f32,
}

impl Dash {
    fn new(pattern: &[f32]) -> Option<Dash> {
        if pattern.is_empty() || pattern.iter().any(|v| !v.is_finite() || *v < 0.0) {
            return None;
        }
        let mut pat = pattern.to_vec();
        if pat.len() % 2 == 1 {
            pat.extend_from_within(..);
        }
        let period: f32 = pat.iter().sum();
        if !period.is_finite() || period <= 0.0 {
            return None;
        }
        Some(Dash { pat, period })
    }
}

/// Limit of output polylines (a tiny period on a huge path draws no dashes, as Skia gives up on dashing)
const MAX_DASHES: usize = 100_000;

/// Dash one polyline at phase `phase` (position in the pattern), appending to `out`; returns false past the limit
fn dash_line(l: &Polyline, d: &Dash, phase: f32, out: &mut Vec<Polyline>) -> bool {
    let n = d.pat.len();
    let mut p = phase.rem_euclid(d.period);
    if p >= d.period || p.is_nan() {
        p = 0.0;
    }
    // Find the entry at the phase; at the end of a non-zero entry count it as the next (a zero entry is a dot and stays)
    let mut i = 0;
    for _ in 0..n * 2 {
        let v = d.pat[i];
        if p > v || (p == v && v > 0.0) {
            p -= v;
            i = (i + 1) % n;
        } else {
            break;
        }
    }
    let mut r = (d.pat[i] - p).max(0.0);
    let len = l.length();
    if len == 0.0 {
        if i % 2 == 0 {
            out.push(l.clone());
        }
        return out.len() <= MAX_DASHES;
    }
    let from = out.len();
    let started_on = i % 2 == 0 && r > 0.0;
    // Compensate each addition so a long run of fractional dashes
    // stays aligned with the original path's f32 arc length.
    let mut t = 0.0f32;
    let mut error = 0.0;
    loop {
        let step = r - error;
        let te = t + step;
        error = (te - t) - step;
        if i % 2 == 0 {
            if l.closed && t == 0.0 && te >= len {
                out.push(l.clone());
            } else {
                out.push(l.extract(t, te.min(len).max(t)));
            }
            if out.len() > MAX_DASHES {
                return false;
            }
        }
        if te >= len {
            if l.closed && started_on && i % 2 == 0 && out.len() > from + 1 {
                if out.last().is_some_and(|last| last.points.len() >= 2 && last.points.last() == out[from].points.first()) {
                    let mut last_pts = out.pop().unwrap().points;
                    last_pts.extend_from_slice(&out[from].points[1..]);
                    out[from] = Polyline::new(last_pts, false);
                }
            }
            return true;
        }
        t = te;
        i = (i + 1) % n;
        r = d.pat[i];
    }
}

fn dash_pieces(pieces: Vec<(Polyline, f32)>, pattern: &[f32], offset: f32) -> Flat {
    let Some(d) = Dash::new(pattern) else {
        return Flat::new(pieces.into_iter().map(|(l, _)| l).collect());
    };
    let offset = if offset.is_finite() { offset } else { 0.0 };
    let mut out = Vec::new();
    for (l, s0) in &pieces {
        if !dash_line(l, &d, offset + *s0, &mut out) {
            return Flat::new(pieces.into_iter().map(|(l, _)| l).collect());
        }
    }
    Flat::new(out)
}

/// Dashes with SVG semantics: an odd count is repeated once; negative, non-finite or zero sum draws no dashes (copied unchanged); `offset` may be negative or exceed the period;
/// each subpath restarts the pattern. A zero-length dash (pattern entry 0) gives a one-point polyline (a dot with round / square caps, as browsers).
pub fn dash(f: &Flat, pattern: &[f32], offset: f32) -> Flat {
    dash_pieces(f.lines.iter().map(|l| (l.clone(), 0.0)).collect(), pattern, offset)
}

/// Trim, then dash (the compositor calls this): the dash phase is measured from the start of the **original** subpath, so dashes do not "slide" while trim animates.
pub fn trim_dash(f: &Flat, start: f32, end: f32, pattern: &[f32], offset: f32) -> Flat {
    dash_pieces(trim_pieces(f, start, end), pattern, offset)
}

// ───────── Large paths: cull by the visible area first, then merge near points by tolerance ─────────

/// A path with more flattened points than this is "large": the compositor runs [`cull_stroke`] / [`clamp_fill`], then [`merge`] (small paths are untouched)
pub const LARGE: usize = 4096;

/// Total point count of all subpaths
pub fn point_count(f: &Flat) -> usize {
    f.lines.iter().map(|l| l.points.len()).sum()
}

#[inline]
fn seg_touches(a: [f32; 2], b: [f32; 2], r: [f32; 4]) -> bool {
    a[0].min(b[0]) <= r[2] && a[0].max(b[0]) >= r[0] && a[1].min(b[1]) <= r[3] && a[1].max(b[1]) >= r[1]
}

/// Culling for strokes: keep only segments whose bounding box touches rectangle `r` ([x0, y0, x1, y1], user units, already grown by the caller by half the line width plus 1 pixel); each gap makes a separate open polyline.
/// Kept segments stay in place, so pixels inside the rectangle do not change. Trim and dashes measure arc length, which culling changes, so the caller uses it only without trim / dashes
pub fn cull_stroke(f: &Flat, r: [f32; 4]) -> Flat {
    let mut out = Vec::new();
    for l in &f.lines {
        let n = l.segment_count();
        if n == 0 {
            if l.points.first().is_some_and(|&p| seg_touches(p, p, r)) {
                out.push(l.clone());
            }
            continue;
        }
        if (0..n).all(|i| {
            let (a, b) = l.segment(i);
            seg_touches(a, b, r)
        }) {
            out.push(l.clone());
            continue;
        }
        let mut run: Vec<[f32; 2]> = Vec::new();
        let from = out.len();
        for i in 0..n {
            let (a, b) = l.segment(i);
            if seg_touches(a, b, r) {
                if run.is_empty() {
                    run.push(a);
                }
                run.push(b);
            } else if !run.is_empty() {
                out.push(Polyline::new(std::mem::take(&mut run), false));
            }
        }
        if !run.is_empty() {
            // the run through a closed line's start goes on into the first one: the join there stays
            let joins = l.closed && out.len() > from && {
                let (a, b) = l.segment(0);
                seg_touches(a, b, r) && run.last() == l.points.first()
            };
            if joins {
                run.extend_from_slice(&out[from].points[1..]);
                out[from] = Polyline::new(run, false);
            } else {
                out.push(Polyline::new(run, false));
            }
        }
    }
    Flat::new(out)
}

/// Culling for fills: clamp polylines into rectangle `r`. Each segment is first cut at the four edge lines of the rectangle (each piece then lies in one of nine regions, where clamping is affine,
/// so the clamped piece is still a segment), then points are clamped. Clamping is continuous and the identity inside the rectangle, and the segment from a point to its clamped point does not cross the inside, so every point in the rectangle keeps
/// its winding number (for nonzero and evenodd); points collinear along the rectangle edges are then removed, so large far-away polylines shrink to a few points on the edges
pub fn clamp_fill(f: &Flat, r: [f32; 4]) -> Flat {
    let mut out = Vec::with_capacity(f.lines.len());
    for l in &f.lines {
        let mut pts: Vec<[f32; 2]> = Vec::with_capacity(l.points.len());
        // Fill also closes open subpaths: the edge back to the start must be cut too
        let closed = l.closed || l.points.len() >= 3;
        let n = if closed { l.points.len() } else { l.segment_count() };
        let mut split: Vec<[f32; 2]> = Vec::with_capacity(l.points.len() + 8);
        if n == 0 {
            split.extend_from_slice(&l.points);
        }
        for i in 0..n {
            let (a, b) = l.segment(i);
            if i == 0 {
                split.push(a);
            }
            let mut ts = [0f32; 4];
            let mut k = 0;
            for (c, v) in [(0, r[0]), (0, r[2]), (1, r[1]), (1, r[3])] {
                let (p0, p1) = (a[c], b[c]);
                if (p0 < v && p1 > v) || (p0 > v && p1 < v) {
                    ts[k] = (v - p0) / (p1 - p0);
                    k += 1;
                }
            }
            let ts = &mut ts[..k];
            ts.sort_by(f32::total_cmp);
            for &t in ts.iter() {
                split.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
            }
            if !(closed && i == n - 1) {
                split.push(b);
            }
        }
        for p in &split {
            let q = [p[0].clamp(r[0], r[2]), p[1].clamp(r[1], r[3])];
            // Drop a middle point on the same rectangle edge as the two before it
            let n = pts.len();
            if n >= 2 {
                let (a, b) = (pts[n - 2], pts[n - 1]);
                let on_edge = |k: usize, v: f32| a[k] == v && b[k] == v && q[k] == v;
                if on_edge(0, r[0]) || on_edge(0, r[2]) || on_edge(1, r[1]) || on_edge(1, r[3]) {
                    pts[n - 1] = q;
                    continue;
                }
            }
            push_dedup(&mut pts, q);
        }
        if pts.len() >= 2 && closed && pts.first() == pts.last() {
            pts.pop();
        }
        if !pts.is_empty() {
            out.push(Polyline::new(pts, closed));
        }
    }
    Flat::new(out)
}

/// Merge near points: drop points closer than `tol` (user units; the caller uses 0.25 device pixels) to the last kept one; each polyline's end is always kept (replacing a previous point too close to it),
/// and a closed polyline keeps at least 3 points (else it is kept unchanged)
pub fn merge(f: &Flat, tol: f32) -> Flat {
    let tt = tol * tol;
    let mut out = Vec::with_capacity(f.lines.len());
    for l in &f.lines {
        let n = l.points.len();
        if n <= 2 {
            out.push(l.clone());
            continue;
        }
        let mut pts: Vec<[f32; 2]> = Vec::with_capacity(n);
        pts.push(l.points[0]);
        for (k, &p) in l.points.iter().enumerate().skip(1) {
            let last = *pts.last().unwrap();
            let (dx, dy) = (p[0] - last[0], p[1] - last[1]);
            if dx * dx + dy * dy >= tt {
                pts.push(p);
            } else if k == n - 1 {
                if pts.len() > 1 {
                    pts.pop();
                }
                pts.push(p);
            }
        }
        if l.closed && pts.len() < 3 {
            out.push(l.clone());
        } else {
            out.push(Polyline::new(pts, l.closed));
        }
    }
    Flat::new(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::PathData;

    fn path(d: &str) -> PathData {
        let (p, e) = PathData::parse(d);
        assert_eq!(e, None);
        p
    }

    fn near(a: [f32; 2], b: [f32; 2], eps: f32) -> bool {
        dist(a, b) <= eps
    }

    fn seg_dist(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
        crate::mesh::seg_distance([a[0], a[1], b[0], b[1]], (p[0], p[1]))
    }

    fn dist_to_poly(l: &Polyline, p: [f32; 2]) -> f32 {
        (0..l.segment_count()).map(|i| l.segment(i)).map(|(a, b)| seg_dist(p, a, b)).fold(f32::MAX, f32::min)
    }

    #[test]
    fn flatten_tolerance_holds_for_curves() {
        let cubic = [[0.0, 0.0], [10.0, 90.0], [90.0, -60.0], [100.0, 30.0]];
        let quad = [[0.0, 0.0], [200.0, 150.0], [30.0, 10.0]];
        for tol in [1.0f32, 0.25, 0.05] {
            let f = flatten(&path("M0 0 C10 90 90 -60 100 30"), tol);
            assert_eq!(f.lines.len(), 1);
            for i in 0..=1000 {
                let t = i as f64 / 1000.0;
                let mt = 1.0 - t;
                let c = [mt * mt * mt, 3.0 * mt * mt * t, 3.0 * mt * t * t, t * t * t];
                let p = [0, 1].map(|k| (0..4).map(|j| c[j] * cubic[j][k]).sum::<f64>() as f32);
                assert!(dist_to_poly(&f.lines[0], p) <= tol * 1.001, "tol {tol} t {t}");
            }
            let g = flatten(&path("M0 0 Q200 150 30 10"), tol);
            for i in 0..=1000 {
                let t = i as f64 / 1000.0;
                let mt = 1.0 - t;
                let c = [mt * mt, 2.0 * mt * t, t * t];
                let p = [0, 1].map(|k| (0..3).map(|j| c[j] * quad[j][k]).sum::<f64>() as f32);
                assert!(dist_to_poly(&g.lines[0], p) <= tol * 1.001, "quad tol {tol} t {t}");
            }
        }
        // Lines are not subdivided
        assert_eq!(flatten(&path("M0 0 Q5 5 10 10"), 0.25).lines[0].points.len(), 2);
    }

    #[test]
    fn circle_length_and_trim_endpoints() {
        let r = 40.0f32;
        let f = flatten(&path("M90 50 A40 40 0 1 1 10 50 A40 40 0 1 1 90 50 Z"), 0.25);
        assert_eq!(f.lines.len(), 1);
        assert!(f.lines[0].closed);
        let want = core::f32::consts::TAU * r;
        assert!((f.total - want).abs() < 0.25 * 2.0, "{} vs {want}", f.total);
        // [0, 0.25]: a quarter clockwise (y down) from (90, 50) to (50, 90)
        let t = trim(&f, 0.0, 0.25);
        assert_eq!(t.lines.len(), 1);
        assert!(!t.lines[0].closed);
        assert!(near(t.lines[0].points[0], [90.0, 50.0], 1e-4));
        assert!(near(*t.lines[0].points.last().unwrap(), [50.0, 90.0], 0.25), "{:?}", t.lines[0].points.last());
        assert!((t.total - f.total / 4.0).abs() < 1e-3);
        // [0.5, 0.75]
        let t = trim(&f, 0.5, 0.75);
        assert!(near(t.lines[0].points[0], [10.0, 50.0], 0.25));
        assert!(near(*t.lines[0].points.last().unwrap(), [50.0, 10.0], 0.25));
        // [0, 1] unchanged; empty if end <= start; clamped to [0, 1]
        assert_eq!(trim(&f, 0.0, 1.0), f);
        assert_eq!(trim(&f, -3.0, 7.0), f);
        assert!(trim(&f, 0.5, 0.5).is_empty());
        assert!(trim(&f, 0.6, 0.2).is_empty());
        assert!(trim(&f, f32::NAN, 0.2).is_empty());
        // point_at agrees with trim
        assert!(near(f.lines[0].point_at(f.total * 0.25), [50.0, 90.0], 0.25));
    }

    #[test]
    fn trim_normalises_over_all_subpaths() {
        // Two lines of length 10 and 30: total 40; [0.125, 0.5] = arc length [5, 20]
        let f = flatten(&path("M0 0 H10 M0 10 H30"), 0.25);
        assert_eq!(f.total, 40.0);
        let t = trim(&f, 0.125, 0.5);
        assert_eq!(t.lines.len(), 2);
        assert_eq!(t.lines[0].points, vec![[5.0, 0.0], [10.0, 0.0]]);
        assert_eq!(t.lines[1].points, vec![[0.0, 10.0], [10.0, 10.0]]);
        // Falls only in the second
        let t = trim(&f, 0.5, 1.0);
        assert_eq!(t.lines.len(), 1);
        assert_eq!(t.lines[0].points, vec![[10.0, 10.0], [30.0, 10.0]]);
        // Boundary exactly at the end of the first: it gives no zero-length tail
        let t = trim(&f, 0.25, 1.0);
        assert_eq!(t.lines.len(), 1);
    }

    #[test]
    fn closed_polyline_trim_crosses_the_closing_segment_without_wrapping() {
        let f = flatten(&path("M0 0 H10 V10 H0 Z"), 0.25);
        assert_eq!(f.total, 40.0);
        let t = trim(&f, 0.625, 1.0);
        assert_eq!(t.lines[0].points, vec![[5.0, 10.0], [0.0, 10.0], [0.0, 0.0]]);
        assert!(!t.lines[0].closed);
    }

    #[test]
    fn moveto_only_subpath_is_a_dot() {
        // a moveto nothing follows draws nothing
        let f = flatten(&path("M5 5 M10 10 L20 10 M30 30 Z M1 1 L1 1 M9 9"), 0.25);
        let counts: Vec<usize> = f.lines.iter().map(|l| l.points.len()).collect();
        assert_eq!(counts, vec![2, 1, 1]);
        assert!(f.lines.iter().all(|l| l.points.len() > 1 || !l.closed));
        assert_eq!(f.total, 10.0);
    }

    #[test]
    fn non_finite_points_are_skipped() {
        let p = PathData {
            verbs: vec![crate::data::Verb::Move, crate::data::Verb::Line, crate::data::Verb::Line],
            points: vec![[0.0, 0.0], [f32::NAN, 1.0], [5.0, 0.0]],
        };
        let f = flatten(&p, 0.25);
        assert_eq!(f.lines[0].points, vec![[0.0, 0.0], [5.0, 0.0]]);
    }

    fn spans(f: &Flat) -> Vec<(f32, f32)> {
        // Dashes on a horizontal line: [x0, x1] of each
        f.lines.iter().map(|l| (l.points[0][0], l.points.last().unwrap()[0])).collect()
    }

    #[test]
    fn fractional_dashes_keep_phase() {
        let f = flatten(&path("M0 0 H4001"), 0.25);
        let lines = dash(&f, &[0.1, 0.1], 0.0);
        assert_eq!(lines.lines.len(), 20_005);
        assert_eq!(lines.lines[20_000].points[0][0], 4000.0);
    }

    #[test]
    fn dash_patterns() {
        let f = flatten(&path("M0 0 H20"), 0.25);
        assert_eq!(spans(&dash(&f, &[4.0, 2.0], 0.0)), vec![(0.0, 4.0), (6.0, 10.0), (12.0, 16.0), (18.0, 20.0)]);
        // Odd count repeated: [3] = [3, 3]
        assert_eq!(spans(&dash(&f, &[3.0], 0.0)), vec![(0.0, 3.0), (6.0, 9.0), (12.0, 15.0), (18.0, 20.0)]);
        // [5, 1, 2]: 5 on 1 off 2 on 5 off 1 on 2 off
        assert_eq!(spans(&dash(&f, &[5.0, 1.0, 2.0], 0.0)), vec![(0.0, 5.0), (6.0, 8.0), (13.0, 14.0), (16.0, 20.0)]);
        // offset positive, negative, past the period
        assert_eq!(spans(&dash(&f, &[4.0, 2.0], 1.0)), vec![(0.0, 3.0), (5.0, 9.0), (11.0, 15.0), (17.0, 20.0)]);
        assert_eq!(spans(&dash(&f, &[4.0, 2.0], -1.0)), vec![(1.0, 5.0), (7.0, 11.0), (13.0, 17.0), (19.0, 20.0)]);
        assert_eq!(dash(&f, &[4.0, 2.0], 13.0), dash(&f, &[4.0, 2.0], 1.0));
        // Exactly at the end of a dash: no zero-length dot
        assert_eq!(spans(&dash(&f, &[4.0, 2.0], 4.0)), vec![(2.0, 6.0), (8.0, 12.0), (14.0, 18.0)]);
        // No dashing: negative, all 0, empty
        assert_eq!(dash(&f, &[4.0, -1.0], 0.0), f);
        assert_eq!(dash(&f, &[0.0, 0.0], 0.0), f);
        assert_eq!(dash(&f, &[], 0.0), f);
        // Zero-length dash → dot
        let dots = dash(&f, &[0.0, 5.0], 0.0);
        assert_eq!(dots.lines.len(), 4);
        assert!(dots.lines.iter().all(|l| l.points.len() == 1));
        assert_eq!(dots.lines.iter().map(|l| l.points[0][0]).collect::<Vec<_>>(), vec![0.0, 5.0, 10.0, 15.0]);
    }

    #[test]
    fn dash_restarts_per_subpath_and_walks_corners() {
        let f = flatten(&path("M0 0 H7 M0 10 H7"), 0.25);
        let d = dash(&f, &[4.0, 2.0], 0.0);
        assert_eq!(spans(&d), vec![(0.0, 4.0), (6.0, 7.0), (0.0, 4.0), (6.0, 7.0)]);
        // A dash across a corner carries the corner point; on a closed polyline, when both sides of the start are drawn they merge into one open piece across the start (keeping the join at the start)
        let sq = flatten(&path("M0 0 H10 V10 H0 Z"), 0.25);
        let d = dash(&sq, &[12.0, 3.0], 0.0);
        assert_eq!(d.lines.len(), 2);
        assert_eq!(d.lines[0].points, vec![[0.0, 10.0], [0.0, 0.0], [10.0, 0.0], [10.0, 2.0]]);
        assert_eq!(d.lines[1].points, vec![[10.0, 5.0], [10.0, 10.0], [3.0, 10.0]]);
        assert!(d.lines.iter().all(|l| !l.closed));
        // Keeps the closed flag when the whole loop is within one dash
        let whole = dash(&sq, &[50.0, 5.0], 0.0);
        assert_eq!(whole.lines.len(), 1);
        assert!(whole.lines[0].closed);
    }

    #[test]
    fn polyline_sanitizes_nan_and_large_curves_do_not_collapse_to_one_segment() {
        let p = Polyline::new(vec![[0.0, 0.0], [f32::NAN, 1.0], [3.0, 4.0]], false);
        assert!(p.points.is_empty());
        assert_eq!(p.length(), 0.0);
        assert_eq!(p.point_at(2.5), [0.0, 0.0]);

        let only_nan = Polyline::new(vec![[0.0, 0.0], [f32::NAN, 1.0]], false);
        assert_eq!(only_nan.point_at(0.5), [0.0, 0.0]);
        let mut mutated = Polyline::new(vec![[1.0, 2.0], [3.0, 4.0]], false);
        mutated.cum[1] = f32::NAN;
        assert_eq!(mutated.point_at(0.5), [1.0, 2.0]);

        let huge_quad = PathData {
            verbs: vec![crate::data::Verb::Move, crate::data::Verb::Quad],
            points: vec![[0.0, 0.0], [1.0e20, 1.0e20], [10.0, 0.0]],
        };
        let f = flatten(&huge_quad, 0.25);
        assert_eq!(f.lines[0].segment_count(), MAX_SEGMENTS as usize);
        assert!(f.total.is_finite());
    }

    #[test]
    fn dash_after_trim_is_measured_from_the_original_start() {
        let f = flatten(&path("M0 0 H20"), 0.25);
        // Trim to [5, 20]: dashes are still (6,10) (12,16) (18,20) of the original path, plus the tail of the dash cut at the trim start (empty, since 4..6 is a gap)
        let d = trim_dash(&f, 0.25, 1.0, &[4.0, 2.0], 0.0);
        assert_eq!(spans(&d), vec![(6.0, 10.0), (12.0, 16.0), (18.0, 20.0)]);
        let d = trim_dash(&f, 0.4, 0.7, &[4.0, 2.0], 0.0);
        assert_eq!(spans(&d), vec![(8.0, 10.0), (12.0, 14.0)]);
        // Same as dash then trim (within the trimmed range)
        let d = trim_dash(&f, 0.1, 1.0, &[4.0, 2.0], 1.0);
        assert_eq!(spans(&d), vec![(2.0, 3.0), (5.0, 9.0), (11.0, 15.0), (17.0, 20.0)]);
        // Illegal pattern: trim only
        assert_eq!(trim_dash(&f, 0.25, 1.0, &[], 0.0), trim(&f, 0.25, 1.0));
    }

    #[test]
    fn tiny_period_falls_back_to_solid() {
        let f = flatten(&path("M0 0 H1000000"), 0.25);
        assert_eq!(dash(&f, &[0.001, 0.001], 0.0), f);
    }

    #[test]
    fn clamp_fill_keeps_winding_inside_the_rect() {
        use crate::hit::{hit_fill, FillRule};
        // A five-pointed star (evenodd center is empty) and a large triangle, clamped into a rectangle that sees only part
        let f = flatten(&path("M50 5 L79 95 L2 39 L98 39 L21 95 Z M-500 -500 L900 -400 L200 800 Z"), 0.25);
        let r = [30.0, 20.0, 70.0, 60.0];
        let c = clamp_fill(&f, r);
        for rule in [FillRule::NonZero, FillRule::EvenOdd] {
            for y in 0..40 {
                for x in 0..40 {
                    let (px, py) = (30.25 + x as f32, 20.25 + y as f32);
                    assert_eq!(hit_fill(&f, rule, px, py), hit_fill(&c, rule, px, py), "({px}, {py}) {rule:?}");
                }
            }
        }
        // The far triangle shrinks to a few points on the rectangle edges
        assert!(c.lines[1].points.len() <= 5, "{:?}", c.lines[1].points);
    }

    /// The edge that closes an open subpath is an edge of the fill like any other.
    #[test]
    fn clamp_fill_splits_the_edge_that_closes_an_open_path() {
        use crate::hit::{hit_fill, FillRule};
        let r = [-54.0, -54.0, 154.0, 154.0];
        let mut d = String::from("M-500 0");
        for i in 1..=4100 {
            d += &format!(" L-500 {}", i as f32 * 500.0 / 4100.0);
        }
        d += " L500 500 L500 100";
        for d in [d.clone() + " Z", d] {
            let f = flatten(&path(&d), 0.25);
            assert!(point_count(&f) > LARGE);
            let c = merge(&clamp_fill(&f, r), 0.25);
            for rule in [FillRule::NonZero, FillRule::EvenOdd] {
                assert!(!hit_fill(&c, rule, 10.0, 40.0));
                for y in 0..100 {
                    for x in 0..100 {
                        let (px, py) = (x as f32 + 0.25, y as f32 + 0.75);
                        assert_eq!(hit_fill(&f, rule, px, py), hit_fill(&c, rule, px, py), "({px}, {py}) {rule:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn cull_stroke_keeps_only_segments_near_the_rect() {
        // A zigzag of ten thousand points with only a short middle part inside the rectangle
        let mut d = String::from("M0 0");
        for i in 1..10000 {
            d += &format!(" L{} {}", i, (i % 2) * 5);
        }
        let f = flatten(&path(&d), 0.25);
        let c = cull_stroke(&f, [100.0, -10.0, 120.0, 10.0]);
        assert_eq!(c.lines.len(), 1);
        assert_eq!(c.lines[0].points.first(), Some(&[99.0, 5.0]));
        assert_eq!(c.lines[0].points.last(), Some(&[121.0, 5.0]));
        let ring = flatten(&path("M0 0 H100 V100 H0 Z"), 0.25);
        let c = cull_stroke(&ring, [40.0, -5.0, 60.0, 5.0]);
        assert_eq!(c.lines.len(), 1);
        assert!(!c.lines[0].closed && c.lines[0].points == vec![[0.0, 0.0], [100.0, 0.0]]);
        // Two visible parts with a gap: two open polylines
        let c = cull_stroke(&ring, [-5.0, 40.0, 5.0, 60.0]);
        assert_eq!(c.lines.len(), 1, "the closing edge (0,100)→(0,0) only");
        let c = cull_stroke(&ring, [-5.0, -5.0, 105.0, 5.0]);
        assert_eq!(c.lines.len(), 1, "through the start, keeping the join there: {:?}", c.lines);
        assert_eq!(c.lines[0].points, vec![[0.0, 100.0], [0.0, 0.0], [100.0, 0.0], [100.0, 100.0]]);
        assert_eq!(cull_stroke(&ring, [-10.0, -10.0, 200.0, 200.0]), ring, "all visible: unchanged");
    }

    #[test]
    fn merge_drops_points_closer_than_the_tolerance() {
        let mut d = String::from("M0 0");
        for i in 1..=1000 {
            d += &format!(" L{} 0", i as f32 * 0.1);
        }
        let f = flatten(&path(&d), 0.25);
        assert_eq!(point_count(&f), 1001);
        let m = merge(&f, 0.25);
        assert_eq!(m.lines[0].points.first(), Some(&[0.0, 0.0]));
        assert_eq!(m.lines[0].points.last(), Some(&[100.0, 0.0]), "the end point stays");
        assert!(point_count(&m) <= 340 && point_count(&m) >= 300, "{}", point_count(&m));
        assert!((m.total - f.total).abs() < 1e-2);
        // A small triangle (closed, not enough for 3 points) is kept unchanged
        let tri = flatten(&path("M0 0 L0.1 0 L0 0.1 Z"), 0.25);
        assert_eq!(merge(&tri, 0.25), tri);
    }
}
