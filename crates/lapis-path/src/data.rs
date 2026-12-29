//! Path values: [`PathData`] (verbs + f32 points), SVG `d` parsing (SVG 2 path grammar; on error, everything up to the error is kept),
//! wire format (`from_raw` / `to_raw`), content hash, writing back `d`, and [`PathBuilder`].
//!
//! Canonical form: every subpath starts with `Move` (parser and builder add a `Move` to the subpath start when a non-`M` command follows `Z`);
//! arcs are converted to cubic Beziers when parsed (SVG implementation notes F.6, at most 90° per piece), so there are only five verbs.

use core::fmt;

/// Path verb (this byte in the wire format). `Move` / `Line` take 1 point, `Quad` 2, `Cubic` 3, `Close` 0.
#[repr(u8)]
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Verb {
    Move = 0,
    Line = 1,
    Quad = 2,
    Cubic = 3,
    Close = 4,
}

impl Verb {
    /// Number of points this verb takes
    pub const fn points(self) -> usize {
        match self {
            Verb::Move | Verb::Line => 1,
            Verb::Quad => 2,
            Verb::Cubic => 3,
            Verb::Close => 0,
        }
    }
    pub const fn from_u8(b: u8) -> Option<Verb> {
        Some(match b {
            0 => Verb::Move,
            1 => Verb::Line,
            2 => Verb::Quad,
            3 => Verb::Cubic,
            4 => Verb::Close,
            _ => return None,
        })
    }
}

/// A path: verb list and point list (`points.len()` = sum of the verbs' point counts). Coordinates are user units.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct PathData {
    pub verbs: Vec<Verb>,
    pub points: Vec<[f32; 2]>,
}

/// Syntax error of `d`: `offset` is the byte offset of the error (the part before it is kept, as in SVG error handling).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ParseError {
    pub offset: usize,
    pub message: &'static str,
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "path data error at byte {}: {}", self.offset, self.message)
    }
}

impl std::error::Error for ParseError {}

impl PathData {
    pub fn is_empty(&self) -> bool {
        self.verbs.is_empty()
    }

    /// Parse SVG 2 path data. On error returns the part fully parsed before it and the error (byte offset); an empty string gives an empty path and no error.
    pub fn parse(d: &str) -> (PathData, Option<ParseError>) {
        let mut p = Parser { s: d.as_bytes(), i: 0, b: PathBuilder::new() };
        let err = p.run().err();
        (p.b.build(), err)
    }

    /// Decode the wire format: `verbs` are the bytes of [`Verb`], `points` flattened x, y pairs. Returns `None` on count mismatch, illegal verb, non-finite point,
    /// or a first verb that is not `Move`.
    pub fn from_raw(verbs: &[u8], points: &[f32]) -> Option<PathData> {
        if !points.len().is_multiple_of(2) || points.iter().any(|v| !v.is_finite()) {
            return None;
        }
        let mut vs = Vec::with_capacity(verbs.len());
        let mut need = 0usize;
        for &b in verbs {
            let v = Verb::from_u8(b)?;
            need += v.points();
            vs.push(v);
        }
        if need * 2 != points.len() || vs.first().is_some_and(|&v| v != Verb::Move) {
            return None;
        }
        let pts = points.as_chunks::<2>().0.to_vec();
        Some(PathData { verbs: vs, points: pts })
    }

    /// Encode to the wire format (inverse of [`from_raw`](Self::from_raw))
    pub fn to_raw(&self) -> (Vec<u8>, Vec<f32>) {
        (self.verbs.iter().map(|&v| v as u8).collect(), self.points.iter().flat_map(|p| [p[0], p[1]]).collect())
    }

    /// Content hash (the path id): FNV-1a 64 over the verb bytes, then the f32 bits (little endian) of each point's x and y. Never 0.
    pub fn content_hash(&self) -> u64 {
        const OFFSET: u64 = 0xcbf2_9ce4_8422_2325;
        const PRIME: u64 = 0x0000_0100_0000_01b3;
        let mut h = OFFSET;
        let mut feed = |b: u8| {
            h ^= b as u64;
            h = h.wrapping_mul(PRIME);
        };
        for &v in &self.verbs {
            feed(v as u8);
        }
        for p in &self.points {
            for b in p[0].to_bits().to_le_bytes().into_iter().chain(p[1].to_bits().to_le_bytes()) {
                feed(b);
            }
        }
        if h == 0 {
            1
        } else {
            h
        }
    }

    /// Write back as `d`: absolute commands, numbers in the shortest form that round-trips
    pub fn to_svg(&self) -> String {
        use fmt::Write;
        let mut s = String::new();
        let mut k = 0;
        for &v in &self.verbs {
            let c = match v {
                Verb::Move => 'M',
                Verb::Line => 'L',
                Verb::Quad => 'Q',
                Verb::Cubic => 'C',
                Verb::Close => 'Z',
            };
            s.push(c);
            for j in 0..v.points() {
                let p = self.points[k + j];
                if j > 0 {
                    s.push(' ');
                }
                let _ = write!(s, "{} {}", p[0], p[1]);
            }
            k += v.points();
        }
        s
    }

    /// Bounding box of the control points [x0, y0, x1, y1] (including `Move`); all 0 for an empty path
    pub fn bounds(&self) -> [f32; 4] {
        if self.points.is_empty() {
            return [0.0; 4];
        }
        let mut b = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
        for p in &self.points {
            b[0] = b[0].min(p[0]);
            b[1] = b[1].min(p[1]);
            b[2] = b[2].max(p[0]);
            b[3] = b[3].max(p[1]);
        }
        b
    }
}

/// Builds [`PathData`] piece by piece. Drawing after `close` starts at the subpath start (a `Move` is added); drawing without `move_to` starts at (0, 0).
#[derive(Clone, Debug, Default)]
pub struct PathBuilder {
    path: PathData,
    cur: [f32; 2],
    start: [f32; 2],
    /// A `Move` is needed before the next drawing command (at the start or after `Z`)
    need_move: bool,
}

impl PathBuilder {
    pub fn new() -> PathBuilder {
        PathBuilder { need_move: true, ..Default::default() }
    }

    fn ensure_move(&mut self) {
        if self.need_move {
            self.path.verbs.push(Verb::Move);
            self.path.points.push(self.start);
            self.cur = self.start;
            self.need_move = false;
        }
    }

    pub(crate) fn current(&self) -> [f32; 2] {
        self.cur
    }

    pub fn move_to(&mut self, x: f32, y: f32) -> &mut Self {
        self.path.verbs.push(Verb::Move);
        self.path.points.push([x, y]);
        self.cur = [x, y];
        self.start = [x, y];
        self.need_move = false;
        self
    }

    pub fn line_to(&mut self, x: f32, y: f32) -> &mut Self {
        self.ensure_move();
        self.path.verbs.push(Verb::Line);
        self.path.points.push([x, y]);
        self.cur = [x, y];
        self
    }

    pub fn quad_to(&mut self, cx: f32, cy: f32, x: f32, y: f32) -> &mut Self {
        self.ensure_move();
        self.path.verbs.push(Verb::Quad);
        self.path.points.extend([[cx, cy], [x, y]]);
        self.cur = [x, y];
        self
    }

    pub fn cubic_to(&mut self, c1x: f32, c1y: f32, c2x: f32, c2y: f32, x: f32, y: f32) -> &mut Self {
        self.ensure_move();
        self.path.verbs.push(Verb::Cubic);
        self.path.points.extend([[c1x, c1y], [c2x, c2y], [x, y]]);
        self.cur = [x, y];
        self
    }

    /// SVG elliptical arc (parameters of the `A` command, `rotation` in degrees): converted per F.6 to cubic Beziers of at most 90° each.
    /// Nothing is drawn if the endpoint equals the current point; a zero radius draws a line; radii too small are scaled up. The end is exactly (x, y).
    #[allow(clippy::too_many_arguments)]
    pub fn arc_to(&mut self, rx: f32, ry: f32, rotation: f32, large_arc: bool, sweep: bool, x: f32, y: f32) -> &mut Self {
        self.ensure_move();
        let p0 = self.cur;
        if p0 == [x, y] {
            return self;
        }
        let (mut rx, mut ry) = (rx.abs(), ry.abs());
        if rx == 0.0 || ry == 0.0 || !rx.is_finite() || !ry.is_finite() {
            return self.line_to(x, y);
        }
        let phi = (rotation % 360.0).to_radians();
        let (sin_phi, cos_phi) = (libm::sinf(phi), libm::cosf(phi));
        let (x1, y1, x2, y2) = (p0[0], p0[1], x, y);
        // F.6.5 step 1: x1′, y1′
        let (dx, dy) = ((x1 - x2) / 2.0, (y1 - y2) / 2.0);
        let x1p = cos_phi * dx + sin_phi * dy;
        let y1p = -sin_phi * dx + cos_phi * dy;
        // F.6.6: scale up radii that are too small
        // Normalize before squaring. The fourth powers in the expanded
        // center formula overflow even for finite, representable SVG radii.
        let (nx, ny) = (x1p / rx, y1p / ry);
        let lambda = nx * nx + ny * ny;
        let mut coef = if lambda >= 1.0 {
            let scale = lambda.sqrt();
            rx *= scale;
            ry *= scale;
            0.0
        } else if lambda > 0.0 {
            ((1.0 - lambda) / lambda).sqrt()
        } else {
            return self.line_to(x, y);
        };
        if large_arc == sweep {
            coef = -coef;
        }
        let cxp = coef * ny * rx;
        let cyp = -coef * nx * ry;
        // Step 3: center
        let cx = cos_phi * cxp - sin_phi * cyp + (x1 + x2) / 2.0;
        let cy = sin_phi * cxp + cos_phi * cyp + (y1 + y2) / 2.0;
        // Step 4: start angle and swept angle
        let ang = |ux: f32, uy: f32, vx: f32, vy: f32| libm::atan2f(ux * vy - uy * vx, ux * vx + uy * vy);
        let (ux, uy) = ((x1p - cxp) / rx, (y1p - cyp) / ry);
        let (vx, vy) = ((-x1p - cxp) / rx, (-y1p - cyp) / ry);
        let theta1 = ang(1.0, 0.0, ux, uy);
        let mut dtheta = ang(ux, uy, vx, vy);
        let tau = core::f32::consts::TAU;
        if !sweep && dtheta > 0.0 {
            dtheta -= tau;
        } else if sweep && dtheta < 0.0 {
            dtheta += tau;
        }
        if !dtheta.is_finite() || !cx.is_finite() || !cy.is_finite() {
            return self.line_to(x, y);
        }
        // At most 90° per piece (allow a little rounding, so a 90° arc is not split in two)
        let n = ((dtheta.abs() / core::f32::consts::FRAC_PI_2) - 1e-7).ceil().max(1.0) as usize;
        let delta = dtheta / n as f32;
        let k = 4.0 / 3.0 * libm::tanf(delta / 4.0);
        let map = |ex: f32, ey: f32| -> [f32; 2] {
            let (px, py) = (rx * ex, ry * ey);
            [cos_phi * px - sin_phi * py + cx, sin_phi * px + cos_phi * py + cy]
        };
        let mut t = theta1;
        for i in 0..n {
            let t2 = t + delta;
            let (s1, c1) = (libm::sinf(t), libm::cosf(t));
            let (s2, c2) = (libm::sinf(t2), libm::cosf(t2));
            let a = map(c1 - k * s1, s1 + k * c1);
            let b = map(c2 + k * s2, s2 - k * c2);
            let e = if i + 1 == n { [x, y] } else { map(c2, s2) };
            self.cubic_to(a[0], a[1], b[0], b[1], e[0], e[1]);
            t = t2;
        }
        self
    }

    /// Close the current subpath; later drawing starts at the subpath start. Does nothing with no open subpath.
    pub fn close(&mut self) -> &mut Self {
        if !self.need_move {
            self.path.verbs.push(Verb::Close);
            self.cur = self.start;
            self.need_move = true;
        }
        self
    }

    pub fn build(self) -> PathData {
        self.path
    }
}

// ---- SVG d parsing ----

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
    b: PathBuilder,
}

#[inline]
fn is_wsp(c: u8) -> bool {
    matches!(c, b' ' | b'\t' | b'\n' | b'\r' | 0x0c)
}

impl Parser<'_> {
    fn err(&self, message: &'static str) -> ParseError {
        ParseError { offset: self.i, message }
    }

    fn peek(&self) -> Option<u8> {
        self.s.get(self.i).copied()
    }

    fn skip_wsp(&mut self) {
        while self.peek().is_some_and(is_wsp) {
            self.i += 1;
        }
    }

    /// Whitespace, at most one comma, whitespace
    fn skip_comma_wsp(&mut self) {
        self.skip_wsp();
        if self.peek() == Some(b',') {
            self.i += 1;
            self.skip_wsp();
        }
    }

    fn at_number(&self) -> bool {
        matches!(self.peek(), Some(b'0'..=b'9' | b'+' | b'-' | b'.'))
    }

    fn number(&mut self) -> Result<f32, ParseError> {
        let st = self.i;
        let s = self.s;
        let mut i = st;
        if matches!(s.get(i), Some(b'+' | b'-')) {
            i += 1;
        }
        let d0 = i;
        while s.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
        let mut digits = i > d0;
        if s.get(i) == Some(&b'.') {
            let f0 = i + 1;
            let mut j = f0;
            while s.get(j).is_some_and(u8::is_ascii_digit) {
                j += 1;
            }
            if j > f0 || digits {
                digits |= j > f0;
                i = j;
            }
        }
        if !digits {
            return Err(self.err("expected a number"));
        }
        // Exponent: e counts only if digits follow (else e is left for the next step to report)
        if matches!(s.get(i), Some(b'e' | b'E')) {
            let mut j = i + 1;
            if matches!(s.get(j), Some(b'+' | b'-')) {
                j += 1;
            }
            let e0 = j;
            while s.get(j).is_some_and(u8::is_ascii_digit) {
                j += 1;
            }
            if j > e0 {
                i = j;
            }
        }
        let text = core::str::from_utf8(&s[st..i]).map_err(|_| self.err("expected a number"))?;
        let v: f32 = text.parse().map_err(|_| self.err("expected a number"))?;
        if !v.is_finite() {
            return Err(self.err("number out of range"));
        }
        self.i = i;
        Ok(v)
    }

    fn flag(&mut self) -> Result<bool, ParseError> {
        match self.peek() {
            Some(b'0') => {
                self.i += 1;
                Ok(false)
            }
            Some(b'1') => {
                self.i += 1;
                Ok(true)
            }
            _ => Err(self.err("expected a flag (0 or 1)")),
        }
    }

    /// Read n numbers (separated by optional comma or whitespace)
    fn numbers<const N: usize>(&mut self) -> Result<[f32; N], ParseError> {
        let mut out = [0.0; N];
        for (k, o) in out.iter_mut().enumerate() {
            if k > 0 {
                self.skip_comma_wsp();
            }
            *o = self.number()?;
        }
        Ok(out)
    }

    fn run(&mut self) -> Result<(), ParseError> {
        self.skip_wsp();
        if self.peek().is_none() {
            return Ok(());
        }
        if !matches!(self.peek(), Some(b'M' | b'm')) {
            return Err(self.err("path data must start with a moveto"));
        }
        // Control point of the previous command (for the reflection of S / T): (was it cubic, point)
        let mut last_ctrl: Option<(bool, [f32; 2])> = None;
        while let Some(c) = self.peek() {
            let cmd_at = self.i;
            if !c.is_ascii_alphabetic() {
                return Err(self.err("expected a command"));
            }
            self.i += 1;
            let rel = c.is_ascii_lowercase();
            let up = c.to_ascii_uppercase();
            if up == b'Z' {
                self.b.close();
                last_ctrl = None;
                self.skip_wsp();
                continue;
            }
            if !matches!(up, b'M' | b'L' | b'H' | b'V' | b'C' | b'S' | b'Q' | b'T' | b'A') {
                self.i = cmd_at;
                return Err(self.err("unknown command"));
            }
            let mut first = true;
            loop {
                self.skip_wsp();
                if !first {
                    // Implicit repetition: another number follows (a comma may separate parameter groups)
                    let save = self.i;
                    self.skip_comma_wsp();
                    if !self.at_number() {
                        if self.i != save && self.s[save..self.i].contains(&b',') {
                            return Err(self.err("expected a number after ','"));
                        }
                        break;
                    }
                }
                let o = if rel { self.b.current() } else { [0.0, 0.0] };
                let cur = self.b.current();
                match up {
                    b'M' => {
                        let [x, y] = self.numbers::<2>()?;
                        if first {
                            self.b.move_to(o[0] + x, o[1] + y);
                        } else {
                            self.b.line_to(o[0] + x, o[1] + y);
                        }
                        last_ctrl = None;
                    }
                    b'L' => {
                        let [x, y] = self.numbers::<2>()?;
                        self.b.line_to(o[0] + x, o[1] + y);
                        last_ctrl = None;
                    }
                    b'H' => {
                        let [x] = self.numbers::<1>()?;
                        self.b.line_to(o[0] + x, cur[1]);
                        last_ctrl = None;
                    }
                    b'V' => {
                        let [y] = self.numbers::<1>()?;
                        self.b.line_to(cur[0], o[1] + y);
                        last_ctrl = None;
                    }
                    b'C' => {
                        let v = self.numbers::<6>()?;
                        let c2 = [o[0] + v[2], o[1] + v[3]];
                        self.b.cubic_to(o[0] + v[0], o[1] + v[1], c2[0], c2[1], o[0] + v[4], o[1] + v[5]);
                        last_ctrl = Some((true, c2));
                    }
                    b'S' => {
                        let v = self.numbers::<4>()?;
                        let c1 = match last_ctrl {
                            Some((true, p)) => [2.0 * cur[0] - p[0], 2.0 * cur[1] - p[1]],
                            _ => cur,
                        };
                        let c2 = [o[0] + v[0], o[1] + v[1]];
                        self.b.cubic_to(c1[0], c1[1], c2[0], c2[1], o[0] + v[2], o[1] + v[3]);
                        last_ctrl = Some((true, c2));
                    }
                    b'Q' => {
                        let v = self.numbers::<4>()?;
                        let c = [o[0] + v[0], o[1] + v[1]];
                        self.b.quad_to(c[0], c[1], o[0] + v[2], o[1] + v[3]);
                        last_ctrl = Some((false, c));
                    }
                    b'T' => {
                        let v = self.numbers::<2>()?;
                        let c = match last_ctrl {
                            Some((false, p)) => [2.0 * cur[0] - p[0], 2.0 * cur[1] - p[1]],
                            _ => cur,
                        };
                        self.b.quad_to(c[0], c[1], o[0] + v[0], o[1] + v[1]);
                        last_ctrl = Some((false, c));
                    }
                    b'A' => {
                        let [rx, ry, rot] = self.numbers::<3>()?;
                        self.skip_comma_wsp();
                        let large = self.flag()?;
                        self.skip_comma_wsp();
                        let sweep = self.flag()?;
                        self.skip_comma_wsp();
                        let [x, y] = self.numbers::<2>()?;
                        self.b.arc_to(rx, ry, rot, large, sweep, o[0] + x, o[1] + y);
                        last_ctrl = None;
                    }
                    _ => unreachable!(),
                }
                first = false;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use Verb::*;

    fn p(d: &str) -> PathData {
        let (path, err) = PathData::parse(d);
        assert_eq!(err, None, "{d}");
        path
    }

    fn close(a: [f32; 2], b: [f32; 2], eps: f32) -> bool {
        (a[0] - b[0]).abs() <= eps && (a[1] - b[1]).abs() <= eps
    }

    #[test]
    fn all_commands_absolute_and_relative() {
        let a = p("M10 20 L30 40 H50 V60 C1 2 3 4 5 6 S7 8 9 10 Q11 12 13 14 T15 16 Z");
        assert_eq!(a.verbs, vec![Move, Line, Line, Line, Cubic, Cubic, Quad, Quad, Close]);
        assert_eq!(a.points[1], [30.0, 40.0]);
        assert_eq!(a.points[2], [50.0, 40.0]);
        assert_eq!(a.points[3], [50.0, 60.0]);
        // S reflects the second control point (3, 4) of the previous C about (5, 6)
        assert_eq!(&a.points[7..10], &[[7.0, 8.0], [7.0, 8.0], [9.0, 10.0]]);
        // T reflects the control point (11, 12) of the previous Q about (13, 14)
        assert_eq!(&a.points[12..14], &[[15.0, 16.0], [15.0, 16.0]]);

        let r = p("m10 20 l20 20 h20 v20 c-49 -58 -47 -56 -45 -54 s2 2 4 4 q2 2 4 4 t2 2 z");
        assert_eq!(r, a);
    }

    #[test]
    fn smooth_without_previous_control_uses_current_point() {
        let a = p("M0 0 L10 0 S20 10 30 0 T40 0");
        assert_eq!(&a.points[2..5], &[[10.0, 0.0], [20.0, 10.0], [30.0, 0.0]]);
        // After S (cubic), T does not reflect it
        assert_eq!(&a.points[5..7], &[[30.0, 0.0], [40.0, 0.0]]);
    }

    #[test]
    fn implicit_commands() {
        let a = p("M1 2 3 4 5 6");
        assert_eq!(a.verbs, vec![Move, Line, Line]);
        let r = p("m1 2 3 4 5 6");
        assert_eq!(r.points, vec![[1.0, 2.0], [4.0, 6.0], [9.0, 12.0]]);
        let l = p("M0 0L1,1,2,2 3 3");
        assert_eq!(l.verbs.len(), 4);
        let h = p("M0 0h1 2 3v4 5");
        assert_eq!(h.points.last(), Some(&[6.0, 9.0]));
    }

    #[test]
    fn compact_numbers_and_flags() {
        let a = p("M1.5.5-1-2L1e-3.5e1,-.5E+1+0");
        assert_eq!(a.verbs, vec![Move, Line, Line, Line]);
        assert_eq!(a.points, vec![[1.5, 0.5], [-1.0, -2.0], [0.001, 5.0], [-5.0, 0.0]]);
        assert_eq!(p("M.5.5.5.5").points, vec![[0.5, 0.5], [0.5, 0.5]]);
        assert_eq!(p("M1.2.3").points, vec![[1.2, 0.3]]);
        // Arc flags without separators
        let b = p("M0 0a1 1 0 001 1");
        assert_eq!(b.points.last(), Some(&[1.0, 1.0]));
        let c = p("M0 0a1 1 0 1 1 1 1");
        assert!(c.verbs.iter().filter(|&&v| v == Cubic).count() >= 2);
        let d = p("M0,0A1,1,0,0,1,1,1");
        assert_eq!(d.points.last(), Some(&[1.0, 1.0]));
        let w = p(" \t\nM 0 0 \r\n L 1 1 \x0c");
        assert_eq!(w.verbs, vec![Move, Line]);
    }

    #[test]
    fn errors_keep_the_prefix() {
        let (a, e) = PathData::parse("M0 0 L10 10 L20 X 30");
        assert_eq!(a.verbs, vec![Move, Line]);
        assert_eq!(e.unwrap().offset, 16);
        let (b, e) = PathData::parse("L10 10");
        assert!(b.is_empty());
        assert_eq!(e.unwrap().offset, 0);
        let (c, e) = PathData::parse("M0 0 L1 1 2");
        assert_eq!(c.verbs, vec![Move, Line]);
        assert_eq!(e.unwrap().offset, 11);
        let (_, e) = PathData::parse("M0 0 L1 1,");
        assert!(e.is_some());
        let (d, e) = PathData::parse("M0 0 a1 1 0 2 0 5 5");
        assert_eq!(d.verbs, vec![Move]);
        assert_eq!(e.unwrap().offset, 12);
        let (_, e) = PathData::parse("M0 0 1e999 0");
        assert!(e.is_some());
        let (f, e) = PathData::parse("M0 0 L5 5 B");
        assert_eq!(f.verbs, vec![Move, Line]);
        assert_eq!(e.unwrap().offset, 10);
        let (empty, e) = PathData::parse("   ");
        assert!(empty.is_empty() && e.is_none());
    }

    #[test]
    fn close_then_draw_starts_at_subpath_start() {
        let a = p("M10 10 L20 10 L20 20 Z l5 5");
        assert_eq!(a.verbs, vec![Move, Line, Line, Close, Move, Line]);
        assert_eq!(&a.points[3..], &[[10.0, 10.0], [15.0, 15.0]]);
        let b = p("M10 10 L20 10 z m1 1 l1 0");
        assert_eq!(&b.points[2..], &[[11.0, 11.0], [12.0, 11.0]]);
    }

    fn arc_end(d: &str) -> [f32; 2] {
        *p(d).points.last().unwrap()
    }

    #[test]
    fn arcs_hit_the_endpoint_exactly_and_bulge_the_right_way() {
        for (large, sweep) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
            let d = format!("M0 0 A10 10 0 {large} {sweep} 10 10");
            let path = p(&d);
            assert_eq!(arc_end(&d), [10.0, 10.0]);
            // All segment endpoints are on a circle of radius 10; the flags choose the center
            let center = if (large == 1) == (sweep == 1) { [10.0, 0.0] } else { [0.0, 10.0] };
            let n = path.verbs.iter().filter(|&&v| v == Cubic).count();
            assert_eq!(n, if large == 1 { 3 } else { 1 }, "{d}");
            for i in 0..n {
                let e = path.points[1 + i * 3 + 2];
                let r = ((e[0] - center[0]).powi(2) + (e[1] - center[1]).powi(2)).sqrt();
                assert!((r - 10.0).abs() < 1e-4, "{d}: {e:?}");
            }
        }
    }

    #[test]
    fn arc_center_avoids_fourth_powers() {
        for r in ["1e12", "1e-12"] {
            let path = p(&format!("M0 0 A{r} {r} 0 0 1 {r} {r}"));
            assert_eq!(path.verbs, [Move, Cubic]);
            assert!(path.points.iter().flatten().all(|v| v.is_finite()));
            let radius: f32 = r.parse().unwrap();
            assert!(close(path.points[1].map(|v| v / radius), [0.5522848, 0.0], 1e-6));
        }
    }

    #[test]
    fn arc_edge_cases() {
        // Radius 0 → line
        assert_eq!(p("M0 0 A0 5 0 0 1 10 10").verbs, vec![Move, Line]);
        // Endpoint equals start → omitted
        assert_eq!(p("M3 3 A5 5 0 0 1 3 3").verbs, vec![Move]);
        // Radius too small → scaled up to a semicircle (two pieces, midpoint on the circle)
        let a = p("M0 0 A1 1 0 0 1 20 0");
        assert_eq!(a.verbs, vec![Move, Cubic, Cubic]);
        assert!(close(a.points[3], [10.0, -10.0], 1e-4), "{:?}", a.points[3]);
        // Negative radii use the absolute value; endpoints of rotated ellipses are exact
        assert_eq!(arc_end("M0 0 A-5 -3 30 1 0 7 2"), [7.0, 2.0]);
        // Relative arc
        assert_eq!(arc_end("M5 5 a10 10 0 0 0 10 0"), [15.0, 5.0]);
        // Full circle: two semicircles
        let c = p("M0 50 A50 50 0 1 1 100 50 A50 50 0 1 1 0 50Z");
        assert_eq!(c.verbs.iter().filter(|&&v| v == Cubic).count(), 4);
    }

    #[test]
    fn raw_roundtrip_hash_and_svg() {
        let a = p("M1 2 L3 4 Q5 6 7 8 C9 10 11 12 13 14 Z M0.1 -0.2");
        let (v, pts) = a.to_raw();
        assert_eq!(v, vec![0, 1, 2, 3, 4, 0]);
        assert_eq!(PathData::from_raw(&v, &pts), Some(a.clone()));
        assert_eq!(PathData::from_raw(&v, &pts[..pts.len() - 2]), None);
        assert_eq!(PathData::from_raw(&[1, 0], &[0.0; 4]), None);
        assert_eq!(PathData::from_raw(&[9], &[0.0; 2]), None);
        assert_eq!(PathData::from_raw(&[0], &[f32::NAN, 0.0]), None);
        assert_eq!(PathData::from_raw(&[], &[]), Some(PathData::default()));

        assert_eq!(a.to_svg(), "M1 2L3 4Q5 6 7 8C9 10 11 12 13 14ZM0.1 -0.2");
        assert_eq!(p(&a.to_svg()), a);
        assert_eq!(a.content_hash(), p(&a.to_svg()).content_hash());
        assert_ne!(a.content_hash(), p("M1 2 L3 4").content_hash());
        assert_ne!(PathData::default().content_hash(), 0);
        // FNV-1a 64 of empty input is the offset basis
        assert_eq!(PathData::default().content_hash(), 0xcbf2_9ce4_8422_2325);
        assert_eq!(a.bounds(), [0.1, -0.2, 13.0, 14.0]);
        assert_eq!(PathData::default().bounds(), [0.0; 4]);
    }

    #[test]
    fn builder_matches_parser() {
        let mut b = PathBuilder::new();
        b.move_to(0.0, 0.0).line_to(10.0, 0.0).quad_to(15.0, 5.0, 10.0, 10.0).close().line_to(3.0, 3.0);
        b.arc_to(5.0, 5.0, 0.0, false, true, 13.0, 3.0);
        assert_eq!(b.build(), p("M0 0L10 0Q15 5 10 10ZL3 3A5 5 0 0 1 13 3"));
        // Drawing without move_to: starts at the origin
        let mut c = PathBuilder::new();
        c.line_to(1.0, 1.0);
        assert_eq!(c.build().verbs, vec![Move, Line]);
    }
}
