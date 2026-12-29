//! Hit testing: decided in user units on flattened polylines. Caps and joins are all approximated as round.

use crate::flatten::Flat;

/// Fill rule (SVG `fill-rule` / Canvas `fillRule`)
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum FillRule {
    #[default]
    NonZero,
    EvenOdd,
}

/// Whether point (x, y) is inside the fill: winding number (open subpaths are implicitly closed as in SVG). A point exactly on an edge is undefined (test outside the antialiasing band).
pub fn hit_fill(f: &Flat, rule: FillRule, px: f32, py: f32) -> bool {
    if !px.is_finite() || !py.is_finite() {
        return false;
    }
    let mut wn = 0i32;
    for l in &f.lines {
        let n = l.points.len();
        if n < 3 {
            continue;
        }
        for i in 0..n {
            let ([ax, ay], [bx, by]) = (l.points[i], l.points[(i + 1) % n]);
            let left = (bx - ax) * (py - ay) - (px - ax) * (by - ay);
            if ay <= py {
                if by > py && left > 0.0 {
                    wn += 1;
                }
            } else if by <= py && left < 0.0 {
                wn -= 1;
            }
        }
    }
    match rule {
        FillRule::NonZero => wn != 0,
        FillRule::EvenOdd => wn % 2 != 0,
    }
}

/// Whether point (x, y) is inside the stroke: distance to any segment ≤ `half_width` (a one-point polyline is a dot of radius `half_width`; closed polylines include the segment back to the start)
pub fn hit_stroke(f: &Flat, half_width: f32, x: f32, y: f32) -> bool {
    if half_width < 0.0 || half_width.is_nan() || !x.is_finite() || !y.is_finite() {
        return false;
    }
    for l in &f.lines {
        if l.points.len() == 1 {
            let (dx, dy) = (x - l.points[0][0], y - l.points[0][1]);
            if (dx * dx + dy * dy).sqrt() <= half_width {
                return true;
            }
            continue;
        }
        for i in 0..l.segment_count() {
            let (a, b) = l.segment(i);
            if crate::mesh::seg_distance([a[0], a[1], b[0], b[1]], (x, y)) <= half_width {
                return true;
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::PathData;
    use crate::flatten::flatten;

    fn flat(d: &str) -> Flat {
        let (p, e) = PathData::parse(d);
        assert_eq!(e, None);
        flatten(&p, 0.25)
    }

    #[test]
    fn rect_and_implicit_close() {
        // An open U shape counts as a rectangle by implicit closing
        for d in ["M10 10 H50 V40 H10 Z", "M10 10 H50 V40 H10"] {
            let f = flat(d);
            for y in 0..50 {
                for x in 0..60 {
                    let (fx, fy) = (x as f32 + 0.5, y as f32 + 0.5);
                    let inside = fx > 10.0 && fx < 50.0 && fy > 10.0 && fy < 40.0;
                    assert_eq!(hit_fill(&f, FillRule::NonZero, fx, fy), inside, "{d} ({x}, {y})");
                    assert_eq!(hit_fill(&f, FillRule::EvenOdd, fx, fy), inside);
                }
            }
        }
    }

    #[test]
    fn star_nonzero_vs_evenodd() {
        let f = flat("M50 5 L79 95 L2 39 L98 39 L21 95 Z");
        assert!(hit_fill(&f, FillRule::NonZero, 50.0, 50.0));
        assert!(!hit_fill(&f, FillRule::EvenOdd, 50.0, 50.0));
        // Both rules contain the inside of the acute corner
        assert!(hit_fill(&f, FillRule::NonZero, 50.0, 20.0));
        assert!(hit_fill(&f, FillRule::EvenOdd, 50.0, 20.0));
        assert!(!hit_fill(&f, FillRule::NonZero, 5.0, 5.0));
        // Two nested rectangles of opposite direction: a hole under nonzero
        let g = flat("M0 0 H40 V40 H0 Z M10 10 V30 H30 V10 Z");
        assert!(!hit_fill(&g, FillRule::NonZero, 20.0, 20.0));
        assert!(hit_fill(&g, FillRule::NonZero, 5.0, 20.0));
        let h = flat("M0 0 H40 V40 H0 Z M10 10 H30 V30 H10 Z");
        assert!(hit_fill(&h, FillRule::NonZero, 20.0, 20.0));
        assert!(!hit_fill(&h, FillRule::EvenOdd, 20.0, 20.0));
    }

    #[test]
    fn stroke_distance_grid() {
        let f = flat("M10 10 L50 30 M70 70 Z");
        let hw = 3.0;
        for y in 0..90 {
            for x in 0..90 {
                let (fx, fy) = (x as f32 + 0.5, y as f32 + 0.5);
                let d = crate::mesh::seg_distance([10.0, 10.0, 50.0, 30.0], (fx, fy))
                    .min(((fx - 70.0).powi(2) + (fy - 70.0).powi(2)).sqrt());
                if (d - hw).abs() < 0.5 {
                    continue;
                }
                assert_eq!(hit_stroke(&f, hw, fx, fy), d < hw, "({x}, {y})");
            }
        }
        assert!(!hit_stroke(&f, f32::NAN, 10.0, 10.0));
        // A closed polyline includes the segment back to the start
        let sq = flat("M0 0 H10 V10 H0 Z");
        assert!(hit_stroke(&sq, 1.0, 0.0, 5.0));
        let open = flat("M0 0 H10 V10 H0");
        assert!(!hit_stroke(&open, 1.0, 0.0, 5.0));
    }
}
