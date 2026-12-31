//! Inspected programs only. One pointer for the agent: the real mouse and the
//! virtual one injected by `hover / move / drag / click` are arbitrated here, and the
//! screenshot path paints the winner (readback has no hardware cursor).
//!
//! Rule: a real sample inside the window takes the cursor (`real`); a real pointer that
//! leaves (x or y < 0, as every platform backend reports it) or a headless run falls back
//! to the virtual one; while the physical mouse rests inside, an injection holds `virtual`
//! until the next real sample takes it back.
use crate::wire::PointerPhase;
use lith_inspector::{value, Value};

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub(crate) enum Source {
    #[default]
    None,
    Real,
    Virtual,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub(crate) enum Shape {
    #[default]
    Arrow,
    Pointer,
    Ibeam,
    Grab,
}

impl Shape {
    /// The shape of a `cursor` field value (an ordinal of style-fields.json `cursors`).
    pub(crate) fn of_kind(kind: u32) -> Self {
        use crate::ui::style::{CURSOR_GRAB, CURSOR_GRABBING, CURSOR_POINTER, CURSOR_TEXT};
        match kind {
            CURSOR_POINTER => Self::Pointer,
            CURSOR_TEXT => Self::Ibeam,
            CURSOR_GRAB | CURSOR_GRABBING => Self::Grab,
            _ => Self::Arrow,
        }
    }
}

/// What a client or a screenshot sees at one instant.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub(crate) struct CursorState {
    pub x: f64,
    pub y: f64,
    pub source: Source,
    pub shape: Shape,
    pub pressed: bool,
    /// Where a virtual press started; drawn as a dashed line while it is held.
    pub trail: Option<(f64, f64)>,
}

impl CursorState {
    pub(crate) fn value(&self) -> Value {
        let source = match self.source {
            Source::None => "none",
            Source::Real => "real",
            Source::Virtual => "virtual",
        };
        let shape = match self.shape {
            Shape::Arrow => "arrow",
            Shape::Pointer => "pointer",
            Shape::Ibeam => "ibeam",
            Shape::Grab => "grab",
        };
        value!({"x":self.x,"y":self.y,"source":source,"shape":shape,"pressed":self.pressed})
    }
}

#[derive(Default)]
pub(crate) struct Arbiter {
    /// Last real position inside the window; `None` outside or never seen.
    real: Option<(f64, f64)>,
    real_down: bool,
    virt: Option<(f64, f64)>,
    virt_down: bool,
    trail: Option<(f64, f64)>,
    source: Source,
}

impl Arbiter {
    /// A platform pointer sample (T0). Outside the window it is reported at a negative coordinate.
    pub(crate) fn real(&mut self, phase: u32, x: f64, y: f64) {
        if x < 0.0 || y < 0.0 {
            self.real = None;
            self.real_down = false;
            self.source = if self.virt.is_some() { Source::Virtual } else { Source::None };
            return;
        }
        self.real = Some((x, y));
        match phase {
            PointerPhase::Down => self.real_down = true,
            PointerPhase::Up | PointerPhase::Cancel => self.real_down = false,
            _ => {}
        }
        self.source = Source::Real;
    }

    /// An injected sample. The virtual pointer takes the cursor whether or not the physical one rests inside.
    pub(crate) fn inject(&mut self, phase: u32, x: f64, y: f64) {
        match phase {
            PointerPhase::Down => {
                self.virt_down = true;
                self.trail = Some((x, y));
            }
            PointerPhase::Up | PointerPhase::Cancel => {
                self.virt_down = false;
                self.trail = None;
            }
            _ => {}
        }
        self.virt = Some((x, y));
        self.source = Source::Virtual;
    }

    /// `hover --out`: the virtual pointer leaves; it stays the holder (nothing is drawn) until a real sample arrives.
    pub(crate) fn inject_out(&mut self) {
        self.virt = None;
        self.virt_down = false;
        self.trail = None;
        self.source = Source::None;
    }

    pub(crate) fn state(&self, shape: Shape) -> CursorState {
        let at = |p: Option<(f64, f64)>| p.unwrap_or((-1.0, -1.0));
        match self.source {
            Source::Real => {
                let (x, y) = at(self.real);
                CursorState { x, y, source: Source::Real, shape, pressed: self.real_down, trail: None }
            }
            Source::Virtual => {
                let (x, y) = at(self.virt);
                CursorState { x, y, source: Source::Virtual, shape, pressed: self.virt_down, trail: self.trail.filter(|_| self.virt_down) }
            }
            Source::None => CursorState { x: -1.0, y: -1.0, shape, ..Default::default() },
        }
    }
}

/// One scheduled pointer sample of a drag: `at` is the offset in ms from the first frame that sees the plan.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) struct Sample {
    pub phase: u32,
    pub x: f64,
    pub y: f64,
    pub at: f64,
}

/// press at `from`, linear moves every ~16 ms, release at `to`. T0 plays it on its own clock, so step mode is deterministic.
pub(crate) struct Drag {
    samples: Vec<Sample>,
    start: Option<f64>,
    next: usize,
}

impl Drag {
    pub(crate) fn new(from: (f64, f64), to: (f64, f64), ms: f64) -> Self {
        let ms = if ms.is_finite() { ms.clamp(0.0, 10_000.0) } else { 250.0 };
        let steps = ((ms / 16.0).ceil() as usize).clamp(1, 600);
        let mut samples = vec![
            Sample { phase: PointerPhase::Move, x: from.0, y: from.1, at: 0.0 },
            Sample { phase: PointerPhase::Down, x: from.0, y: from.1, at: 0.0 },
        ];
        for i in 1..=steps {
            let t = i as f64 / steps as f64;
            samples.push(Sample { phase: PointerPhase::Move, x: from.0 + (to.0 - from.0) * t, y: from.1 + (to.1 - from.1) * t, at: ms * t });
        }
        samples.push(Sample { phase: PointerPhase::Up, x: to.0, y: to.1, at: ms });
        Self { samples, start: None, next: 0 }
    }

    /// The samples due at compositor time `now` (ms) as (sample, absolute time), and whether the plan is finished.
    pub(crate) fn due(&mut self, now: f64) -> (Vec<(Sample, f64)>, bool) {
        let start = *self.start.get_or_insert(now);
        let mut out = Vec::new();
        while let Some(s) = self.samples.get(self.next).filter(|s| start + s.at <= now) {
            out.push((*s, start + s.at));
            self.next += 1;
        }
        (out, self.next == self.samples.len())
    }
}

// ───────── software cursor (screenshots only) ─────────
const ARROW: &[(f64, f64)] = &[(0., 0.), (0., 17.), (4.2, 13.4), (7., 19.6), (9.6, 18.4), (6.8, 12.4), (12., 12.4)];
const HAND: &[(f64, f64)] = &[
    (-1.8, 0.), (1.8, 0.), (1.8, 6.), (5.5, 6.5), (5.5, 9.), (8.5, 9.5), (8.5, 13.), (7., 17.), (-2., 17.), (-5., 12.), (-5., 10.),
    (-3.5, 9.5), (-1.8, 10.),
];
const IBEAM: &[(f64, f64)] = &[
    (-3.5, -8.), (3.5, -8.), (3.5, -6.5), (1., -6.5), (1., 6.5), (3.5, 6.5), (3.5, 8.), (-3.5, 8.), (-3.5, 6.5), (-1., 6.5), (-1., -6.5),
    (-3.5, -6.5),
];
const FIST: &[(f64, f64)] = &[(-6., -2.), (-3., -5.), (3., -5.), (6., -2.), (6., 5.), (3., 8.), (-3., 8.), (-6., 5.)];
/// Half of the 1.5 px outline, centred on the edge.
const OUTLINE: f64 = 0.75;
const RING: f64 = 11.0;
const DASH: (f64, f64) = (6.0, 10.0);

fn outline(shape: Shape) -> &'static [(f64, f64)] {
    match shape {
        Shape::Arrow => ARROW,
        Shape::Pointer => HAND,
        Shape::Ibeam => IBEAM,
        Shape::Grab => FIST,
    }
}

fn inside(poly: &[(f64, f64)], x: f64, y: f64) -> bool {
    let mut c = false;
    let mut j = poly.len() - 1;
    for i in 0..poly.len() {
        let ((xi, yi), (xj, yj)) = (poly[i], poly[j]);
        if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
            c = !c;
        }
        j = i;
    }
    c
}

/// Distance and parameter (0..=1) of the closest point on a segment.
fn segment(a: (f64, f64), b: (f64, f64), x: f64, y: f64) -> (f64, f64) {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    let len2 = dx * dx + dy * dy;
    let t = if len2 == 0.0 { 0.0 } else { (((x - a.0) * dx + (y - a.1) * dy) / len2).clamp(0.0, 1.0) };
    (((x - a.0 - dx * t).powi(2) + (y - a.1 - dy * t).powi(2)).sqrt(), t)
}

/// 4x4 supersampling of `shade` (logical points -> optional (rgb, alpha)) over `bounds`, source-over onto premultiplied RGBA8.
fn paint(px: &mut [u32], w: usize, h: usize, scale: f64, bounds: [f64; 4], shade: impl Fn(f64, f64) -> Option<([f64; 3], f64)>) {
    let to = |v: f64, max: usize| ((v * scale).floor().max(0.0) as usize).min(max);
    let (x0, x1, y0, y1) = (to(bounds[0], w), to(bounds[2], w), to(bounds[1], h), to(bounds[3], h));
    for row in y0..y1 {
        for col in x0..x1 {
            let (mut rgb, mut a) = ([0.0; 3], 0.0);
            for sy in 0..4 {
                for sx in 0..4 {
                    let u = (col as f64 + (sx as f64 + 0.5) / 4.0) / scale;
                    let v = (row as f64 + (sy as f64 + 0.5) / 4.0) / scale;
                    if let Some((c, alpha)) = shade(u, v) {
                        for k in 0..3 {
                            rgb[k] += c[k] * alpha / 16.0;
                        }
                        a += alpha / 16.0;
                    }
                }
            }
            if a <= 0.0 {
                continue;
            }
            let dst = px[row * w + col];
            let mix = |shift: u32, src: f64| {
                let d = f64::from((dst >> shift) & 255);
                ((src * 255.0 + d * (1.0 - a)).round().clamp(0.0, 255.0) as u32) << shift
            };
            px[row * w + col] = mix(0, rgb[0]) | mix(8, rgb[1]) | mix(16, rgb[2]) | mix(24, a);
        }
    }
}

/// Draws trail, press ring and the shape onto a premultiplied RGBA8 frame. Positions are points, `scale` converts to pixels.
pub(crate) fn draw(px: &mut [u32], w: usize, h: usize, scale: f64, c: &CursorState) {
    if c.source == Source::None || c.x < 0.0 || c.y < 0.0 || w == 0 || h == 0 || px.len() < w * h {
        return;
    }
    const BLACK: [f64; 3] = [0.0; 3];
    const WHITE: [f64; 3] = [1.0; 3];
    if let Some(from) = c.trail {
        let to = (c.x, c.y);
        let bounds = [from.0.min(to.0) - 2.0, from.1.min(to.1) - 2.0, from.0.max(to.0) + 2.0, from.1.max(to.1) + 2.0];
        paint(px, w, h, scale, bounds, |u, v| {
            let (d, t) = segment(from, to, u, v);
            let along = t * ((to.0 - from.0).hypot(to.1 - from.1));
            if d > OUTLINE * 2.0 || along % DASH.1 >= DASH.0 {
                None
            } else if d <= OUTLINE {
                Some((BLACK, 1.0))
            } else {
                Some((WHITE, 1.0))
            }
        });
    }
    if c.pressed {
        let r = RING + 1.5;
        paint(px, w, h, scale, [c.x - r, c.y - r, c.x + r, c.y + r], |u, v| {
            ((u - c.x).hypot(v - c.y) - RING).abs().le(&1.5).then_some(([1.0, 0.76, 0.0], 0.6))
        });
    }
    let poly: Vec<(f64, f64)> = outline(c.shape).iter().map(|&(dx, dy)| (c.x + dx, c.y + dy)).collect();
    let (mut lo, mut hi) = ((f64::MAX, f64::MAX), (f64::MIN, f64::MIN));
    for &(x, y) in &poly {
        lo = (lo.0.min(x), lo.1.min(y));
        hi = (hi.0.max(x), hi.1.max(y));
    }
    paint(px, w, h, scale, [lo.0 - 1.0, lo.1 - 1.0, hi.0 + 1.0, hi.1 + 1.0], |u, v| {
        let edge = (0..poly.len()).map(|i| segment(poly[i], poly[(i + 1) % poly.len()], u, v).0).fold(f64::MAX, f64::min);
        if edge <= OUTLINE {
            Some((BLACK, 1.0))
        } else if inside(&poly, u, v) {
            Some((WHITE, 1.0))
        } else {
            None
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use PointerPhase::{Cancel, Down, Move, Up};

    fn at(a: &Arbiter) -> (Source, f64, f64) {
        let s = a.state(Shape::Arrow);
        (s.source, s.x, s.y)
    }

    #[test]
    fn headless_run_has_no_cursor_until_something_is_injected() {
        let mut a = Arbiter::default();
        assert_eq!(a.state(Shape::Arrow).source, Source::None);
        a.inject(Move, 3., 4.);
        assert_eq!(at(&a), (Source::Virtual, 3., 4.));
    }

    #[test]
    fn real_motion_in_the_window_wins_and_takes_back_from_a_held_virtual_pointer() {
        let mut a = Arbiter::default();
        a.real(Move, 10., 10.);
        assert_eq!(at(&a), (Source::Real, 10., 10.));
        // The physical mouse rests; an injection holds the cursor.
        a.inject(Move, 50., 60.);
        assert_eq!(at(&a), (Source::Virtual, 50., 60.));
        a.inject(Down, 50., 60.);
        assert!(a.state(Shape::Arrow).pressed);
        // The next real sample takes it back at once, whatever the injection did.
        a.real(Move, 11., 10.);
        let s = a.state(Shape::Arrow);
        assert_eq!((s.source, s.x, s.y, s.pressed), (Source::Real, 11., 10., false));
        a.real(Down, 11., 10.);
        assert!(a.state(Shape::Arrow).pressed);
        a.real(Cancel, 11., 10.);
        assert!(!a.state(Shape::Arrow).pressed);
    }

    #[test]
    fn leaving_the_window_falls_back_to_virtual_or_none() {
        let mut a = Arbiter::default();
        a.real(Move, 10., 10.);
        a.real(Move, -1., -1.);
        assert_eq!(a.state(Shape::Arrow).source, Source::None);
        a.inject(Move, 5., 5.);
        a.real(Move, 20., 20.);
        a.real(Move, -1., -1.);
        assert_eq!(at(&a), (Source::Virtual, 5., 5.));
    }

    #[test]
    fn hover_out_clears_the_virtual_pointer_and_holds_until_a_real_sample() {
        let mut a = Arbiter::default();
        a.real(Move, 10., 10.);
        a.inject(Move, 5., 5.);
        a.inject_out();
        assert_eq!(at(&a), (Source::None, -1., -1.));
        a.real(Move, 12., 12.);
        assert_eq!(at(&a), (Source::Real, 12., 12.));
    }

    #[test]
    fn a_virtual_press_carries_a_trail_until_release() {
        let mut a = Arbiter::default();
        a.inject(Down, 1., 2.);
        a.inject(Move, 8., 9.);
        let s = a.state(Shape::Arrow);
        assert_eq!((s.pressed, s.trail), (true, Some((1., 2.))));
        a.inject(Up, 8., 9.);
        let s = a.state(Shape::Arrow);
        assert_eq!((s.pressed, s.trail), (false, None));
    }

    #[test]
    fn drag_samples_are_paced_on_the_compositor_clock() {
        let mut d = Drag::new((0., 0.), (100., 0.), 64.);
        let (first, done) = d.due(1000.);
        assert!(!done);
        assert_eq!(first.iter().map(|(s, _)| s.phase).collect::<Vec<_>>(), [Move, Down]);
        let (mid, done) = d.due(1032.);
        assert!(!done);
        assert_eq!(mid.iter().map(|(s, _)| s.x).collect::<Vec<_>>(), [25., 50.]);
        assert_eq!(mid[1].1, 1032.);
        // A long frame delivers the rest in order and ends with the release.
        let (rest, done) = d.due(5000.);
        assert!(done);
        assert_eq!(rest.last().map(|(s, _)| (s.phase, s.x)), Some((Up, 100.)));
        assert_eq!(rest.len(), 3);
    }

    fn frame() -> Vec<u32> {
        vec![0xff80_8080; 40 * 40]
    }

    #[test]
    fn arrow_is_white_inside_with_a_black_outline_and_leaves_the_rest_alone() {
        let mut px = frame();
        let c = CursorState { x: 10., y: 10., source: Source::Virtual, ..Default::default() };
        draw(&mut px, 40, 40, 1., &c);
        let at = |x: usize, y: usize| px[y * 40 + x];
        assert_eq!(at(12, 20), 0xffff_ffff, "inside the arrow");
        // The 1.5 px outline is centred on x = 10: pixel 10 is half black, pixel 9 is three quarters black.
        assert_eq!(at(10, 18) & 0xff, 64, "half-covered black outline pixel on the left edge");
        assert_eq!(at(9, 18) & 0xff, 32, "three quarters black over the grey background");
        assert_eq!(at(30, 30), 0xff80_8080);
        assert_eq!(at(2, 2), 0xff80_8080);
    }

    #[test]
    fn nothing_is_drawn_without_a_cursor_and_scale_moves_the_shape() {
        let mut px = frame();
        draw(&mut px, 40, 40, 1., &CursorState::default());
        assert_eq!(px, frame());
        let mut a = vec![0xff80_8080; 80 * 80];
        let c = CursorState { x: 10., y: 10., source: Source::Real, ..Default::default() };
        draw(&mut a, 80, 80, 2., &c);
        assert_eq!(a[40 * 80 + 24], 0xffff_ffff, "interior at 2x: (12, 20) points");
    }

    #[test]
    fn pressed_ring_and_dashed_trail_change_pixels_only_when_requested() {
        let base = {
            let mut px = frame();
            draw(&mut px, 40, 40, 1., &CursorState { x: 20., y: 20., source: Source::Virtual, ..Default::default() });
            px
        };
        let mut ring = frame();
        draw(&mut ring, 40, 40, 1., &CursorState { x: 20., y: 20., source: Source::Virtual, pressed: true, ..Default::default() });
        assert_ne!(ring, base);
        // The ring sits at radius 11: the pixel left of the tip is tinted, the interior of the arrow is unchanged.
        assert_ne!(ring[20 * 40 + 9], 0xff80_8080);
        assert_eq!(ring[40 * 30 + 22], base[40 * 30 + 22]);
        let mut trail = frame();
        let c = CursorState { x: 36., y: 4., source: Source::Virtual, pressed: true, trail: Some((2., 4.)), ..Default::default() };
        draw(&mut trail, 40, 40, 1., &c);
        let row: Vec<bool> = (4..28).map(|x| trail[4 * 40 + x] != 0xff80_8080).collect();
        assert!(row.contains(&true) && row.contains(&false), "dashes alternate: {row:?}");
    }

    #[test]
    fn shapes_are_distinct_and_state_serialises_for_clients() {
        let mut shapes = Vec::new();
        for shape in [Shape::Arrow, Shape::Pointer, Shape::Ibeam, Shape::Grab] {
            let mut px = frame();
            draw(&mut px, 40, 40, 1., &CursorState { x: 20., y: 20., source: Source::Real, shape, ..Default::default() });
            assert!(!shapes.contains(&px));
            shapes.push(px);
        }
        assert_eq!(Shape::of_kind(2), Shape::Pointer);
        assert_eq!(Shape::of_kind(3), Shape::Ibeam);
        assert_eq!(Shape::of_kind(9), Shape::Grab);
        assert_eq!(Shape::of_kind(0), Shape::Arrow);
        let v = CursorState { x: 1., y: 2., source: Source::Virtual, shape: Shape::Pointer, pressed: true, trail: None }.value();
        assert_eq!(v, value!({"x":1.0,"y":2.0,"source":"virtual","shape":"pointer","pressed":true}));
    }
}
