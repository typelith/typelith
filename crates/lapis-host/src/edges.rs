//! The rim inside a window by which the user resizes it where the program draws the whole frame: X11 and Windows. The Wayland
//! window has its rim outside of the content (linux/wayland/decoration.rs).

/// How wide the rim is, and how far from a corner it resizes both ways (points).
const EDGE: f64 = 6.;
const CORNER: f64 = 16.;

/// The edge or corner under `(x, y)` in a window of `w` x `h` points, clockwise from the top left corner: the directions of
/// `_NET_WM_MOVERESIZE`. None inside the rim and outside the window.
pub(crate) fn edge(w: f64, h: f64, x: f64, y: f64) -> Option<usize> {
    let inside = |reach: f64| x >= reach && y >= reach && x < w - reach && y < h - reach;
    if !inside(0.) || inside(EDGE) {
        return None;
    }
    // A small window keeps a part of each side that is no corner.
    let (cx, cy) = (CORNER.min(w / 3.), CORNER.min(h / 3.));
    Some(match (x < cx, x >= w - cx, y < cy, y >= h - cy) {
        (true, _, true, _) => 0,
        (_, true, true, _) => 2,
        (_, true, _, true) => 4,
        (true, _, _, true) => 6,
        (_, _, true, _) => 1,
        (_, true, _, _) => 3,
        (_, _, _, true) => 5,
        _ => 7,
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_rim_has_edges_and_corners() {
        let at = |x, y| super::edge(200., 120., x, y);
        assert_eq!([at(2., 2.), at(12., 2.), at(2., 12.)], [Some(0); 3]);
        assert_eq!([at(198., 2.), at(188., 2.), at(198., 12.)], [Some(2); 3]);
        assert_eq!([at(198., 118.), at(188., 118.), at(198., 108.)], [Some(4); 3]);
        assert_eq!([at(2., 118.), at(12., 118.), at(2., 108.)], [Some(6); 3]);
        assert_eq!([at(100., 2.), at(198., 60.), at(100., 118.), at(2., 60.)], [Some(1), Some(3), Some(5), Some(7)]);
        assert_eq!([at(12., 12.), at(100., 60.), at(-1., 10.), at(200., 10.)], [None; 4]);
        // 30 points: a third each.
        assert_eq!([9., 11., 21.].map(|x| super::edge(30., 30., x, 1.)), [Some(0), Some(1), Some(2)]);
    }
}
