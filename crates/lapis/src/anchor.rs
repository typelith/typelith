//! Placement of anchored boxes: overlays, their arrows and sticky boxes. The compositor places and paints with these
//! functions and the UI thread's hit testing (ui/hit_test.rs) uses the same ones. The Web host's twins are `placeBox` and
//! `placeArrow` (packages/lapis/src/host/protocol/contract.ts); both sides run `crates/lapis/tests/placement-cases.json`.
//! Sides: 0 below the target, 1 above, 2 right, 3 left. `mode` is the side (bits 0-1), the alignment along it (bits 2-3:
//! 0 start, 1 center, 2 end) and [`AnchorFlag`].
use crate::wire::AnchorFlag;

/// A point seen through a box's own `scale` and `rotate` (both about its centre `c`): where it is in the box as laid out.
/// `None` when the box is scaled away. Both hit testers use this one.
pub fn untransform([x, y]: [f64; 2], c: [f64; 2], scale: [f64; 2], degrees: f64) -> Option<[f64; 2]> {
    if scale[0] == 0.0 || scale[1] == 0.0 { return None; }
    let (sin, cos) = degrees.to_radians().sin_cos();
    let [dx, dy] = [x - c[0], y - c[1]];
    Some([c[0] + (dx * cos + dy * sin) / scale[0], c[1] + (dy * cos - dx * sin) / scale[1]])
}

/// Where an overlay goes: its origin and the side of the target it ended up on.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placed {
    pub origin: [f32; 2],
    pub side: u32,
}

/// The length left for an overlay on `side` of the target, inside the window padding.
fn room(side: u32, [x, y, w, h]: [f32; 4], window: [f32; 2], gap: f32, pad: f32) -> f32 {
    match side {
        0 => window[1] - pad - (y + h + gap),
        1 => y - gap - pad,
        2 => window[0] - pad - (x + w + gap),
        _ => x - gap - pad,
    }
}

/// The length left on the overlay's own side of the target and on the opposite one.
pub fn rooms(target: [f32; 4], window: [f32; 2], mode: u32, gap: f32, pad: f32) -> [f32; 2] {
    [mode & 3, mode & 3 ^ 1].map(|side| room(side, target, window, gap, pad))
}

/// `Fit`: the longest an overlay may be along its side. An overlay cut to this length goes to the side it is meant for:
/// one that fits on its own side or on the opposite one is not cut, and any other fills the longer side. The two rooms add
/// up to a constant while the target scrolls, so `compute` still picks the right side with a limit from before the scroll.
pub fn limit([own, opposite]: [f32; 2], mode: u32) -> f32 {
    if mode & AnchorFlag::Flip != 0 { own.max(opposite) } else { own }.max(0.0)
}

/// Place a box of `size` against `target` ([x, y, w, h]) in `window`. It flips to the opposite side only when its own side
/// is too short and the opposite one is not (`Fit`: or is the longer of two that are too short);
/// it shifts along the side to keep `pad` to the window edges (the start edge wins).
pub fn compute(target: [f32; 4], size: [f32; 2], window: [f32; 2], mode: u32, gap: f32, pad: f32) -> Placed {
    let mut side = mode & 3;
    // the axis the overlay leaves the target on, and the one it is aligned on
    let main = usize::from(side < 2);
    let cross = 1 - main;
    let [own, opposite] = rooms(target, window, mode, gap, pad);
    if mode & AnchorFlag::Flip != 0
        && size[main] > own
        && (size[main] <= opposite || mode & AnchorFlag::Fit != 0 && opposite > own)
    {
        side ^= 1;
    }
    let mut origin = [0.0; 2];
    origin[main] = if side == 0 || side == 2 { target[main] + target[main + 2] + gap } else { target[main] - gap - size[main] };
    let slack = target[cross + 2] - size[cross];
    origin[cross] = target[cross] + match (mode >> 2) & 3 { 1 => slack / 2.0, 2 => slack, _ => 0.0 };
    if mode & AnchorFlag::Shift != 0 {
        origin[cross] = origin[cross].min(window[cross] - pad - size[cross]).max(pad);
    }
    Placed { origin, side }
}

/// The origin of an arrow box of `size`: centred on the edge of `floating` that faces the target, at the target's centre, and
/// clear of the rounded corners (`radii`: top-left, top-right, bottom-right, bottom-left). `extent` is the size it covers
/// once rotated (see [`extent`]). Without enough straight edge it sits in the middle.
pub fn arrow(floating: [f32; 4], target: [f32; 4], side: u32, radii: [f32; 4], size: [f32; 2], extent: [f32; 2]) -> [f32; 2] {
    let main = usize::from(side < 2);
    let cross = 1 - main;
    let [start, end] = match side { 0 => [0, 1], 1 => [3, 2], 2 => [0, 3], _ => [1, 2] }.map(|corner: usize| radii[corner]);
    let low = floating[cross] + start + extent[cross] / 2.0;
    let high = floating[cross] + floating[cross + 2] - end - extent[cross] / 2.0;
    let mut center = [0.0; 2];
    center[main] = if side == 0 || side == 2 { floating[main] } else { floating[main] + floating[main + 2] };
    center[cross] = if low > high {
        floating[cross] + floating[cross + 2] / 2.0
    } else {
        (target[cross] + target[cross + 2] / 2.0).max(low).min(high)
    };
    [center[0] - size[0] / 2.0, center[1] - size[1] / 2.0]
}

/// The bounds of a box of `size` turned by `degrees` around its centre.
pub fn extent([w, h]: [f32; 2], degrees: f32) -> [f32; 2] {
    let (sin, cos) = (crate::color::sin_deg(degrees).abs(), crate::color::cos_deg(degrees).abs());
    [w * cos + h * sin, w * sin + h * cos]
}

/// Sticky placement is shared by the compositor and logical hit testing. Inputs
/// use one coordinate space; `NaN` insets mean auto, in top/right/bottom/left order.
/// The start inset wins when the sticky box is larger than the inset rectangle.
pub fn sticky(
    normal: [f32; 2],
    size: [f32; 2],
    viewport: [f32; 4],
    containing: [f32; 4],
    inset: [f32; 4],
) -> [f32; 2] {
    let mut result = normal;
    for axis in 0..2 {
        let start = inset[if axis == 0 { 3 } else { 0 }];
        let end = inset[if axis == 0 { 1 } else { 2 }];
        if start.is_nan() && end.is_nan() {
            continue;
        }
        let low = viewport[axis] + if start.is_nan() { 0.0 } else { start };
        let high = viewport[axis] + viewport[axis + 2]
            - if end.is_nan() { 0.0 } else { end } - size[axis];
        if !end.is_nan() {
            result[axis] = result[axis].min(high.max(low));
        }
        if !start.is_nan() {
            result[axis] = result[axis].max(low);
        }
        let limit = (containing[axis] + containing[axis + 2] - size[axis]).max(containing[axis]);
        result[axis] = result[axis].max(containing[axis]).min(limit);
    }
    result
}

#[cfg(test)]
mod placement_tests {
    use super::*;
    use serde_json::Value;

    fn numbers<const N: usize>(v: &Value) -> [f32; N] {
        std::array::from_fn(|i| v[i].as_f64().expect("number") as f32)
    }
    fn index(names: &[&str], v: &Value) -> u32 {
        names.iter().position(|name| v == name).expect("a known name") as u32
    }
    const SIDES: [&str; 4] = ["bottom", "top", "right", "left"];

    /// The Web host runs the same table (packages/lapis/test/ui/placement.test.mjs).
    #[test]
    fn shared_placement_cases() {
        let table: Value = serde_json::from_str(include_str!("../tests/placement-cases.json")).unwrap();
        for case in table["boxes"].as_array().unwrap() {
            let flag = |name: &str, bit: u32| if case[name] == false { 0 } else { bit };
            let mode = index(&SIDES, &case["side"]) | index(&["start", "center", "end"], &case["align"]) << 2
                | flag("flip", AnchorFlag::Flip) | flag("shift", AnchorFlag::Shift)
                | if case["fit"] == true { AnchorFlag::Fit } else { 0 };
            let [gap, pad] = ["offset", "padding"].map(|name| case[name].as_f64().unwrap() as f32);
            let (target, window) = (numbers(&case["target"]), numbers(&case["window"]));
            let placed = compute(target, numbers(&case["size"]), window, mode, gap, pad);
            if let Some(length) = case["limit"].as_f64() {
                assert_eq!(limit(rooms(target, window, mode, gap, pad), mode), length as f32, "{}", case["name"]);
            }
            assert_eq!(placed, Placed { origin: numbers(&case["at"]), side: index(&SIDES, &case["placed"]) }, "{}", case["name"]);
        }
        for case in table["arrows"].as_array().unwrap() {
            let at = arrow(numbers(&case["floating"]), numbers(&case["target"]), index(&SIDES, &case["side"]),
                numbers(&case["radii"]), numbers(&case["size"]), numbers(&case["extent"]));
            assert_eq!(at, numbers::<2>(&case["at"]), "{}", case["name"]);
        }
    }
    #[test]
    fn extent_of_a_diamond_is_its_diagonal() {
        assert_eq!(extent([8., 6.], 0.), [8., 6.]);
        for (a, b) in extent([8., 8.], 45.).into_iter().zip([128f32.sqrt(); 2]) { assert!((a - b).abs() < 1e-4, "{a} {b}"); }
        for (a, b) in extent([8., 6.], -90.).into_iter().zip([6., 8.]) { assert!((a - b).abs() < 1e-4, "{a} {b}"); }
    }
}

#[cfg(test)]
mod sticky_tests {
    use super::sticky;
    const AUTO: f32 = f32::NAN;
    #[test]
    fn all_edges_and_containing_block() {
        let viewport = [10., 20., 100., 80.];
        let bounds = [-100., -100., 400., 400.];
        assert_eq!(sticky([-20., -30.], [20., 10.], viewport, bounds, [3., AUTO, AUTO, 4.]), [14., 23.]);
        assert_eq!(sticky([200., 200.], [20., 10.], viewport, bounds, [AUTO, 5., 6., AUTO]), [85., 84.]);
        assert_eq!(sticky([0., -90.], [20., 10.], viewport, [0., -90., 100., 100.], [0., AUTO, AUTO, AUTO]), [0., 0.]);
        assert_eq!(sticky([-20., -30.], [20., 10.], viewport, bounds, [AUTO; 4]), [-20., -30.]);
    }
    #[test]
    fn oversized_start_inset_wins() {
        assert_eq!(sticky([0., 0.], [150., 150.], [10., 20., 100., 100.], [0., 0., 500., 500.], [5., 5., 5., 5.]), [15., 25.]);
    }
}
