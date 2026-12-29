//! A same-axis ScrollView and an explicitly cooperating ancestor share one
//! uncompressed coordinate. The internal seam has no elasticity or threshold.
use super::*;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct ScrollRange {
    node: u32,
    flags: u32,
    raw: [f64; 2],
    max: [f64; 2],
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Pair {
    pub drawer: u32,
    pub list: u32,
    vid: u32,
    pub(super) axis: usize,
    sign: f64,
    /// The drawer's value when the drag began: where a cancel puts it back.
    origin: f64,
    open: f64,
    limit: f64,
    max: f64,
    q: f64,
    raw_scroll: f64,
    list_owns: bool,
    time: f64,
}

impl ScrollRange {
    // Measure from the end of the list for left/top sheets.
    fn distance(self, axis: usize, sign: f64) -> f64 {
        if sign > 0. { self.raw[axis] } else { self.max[axis] - self.raw[axis] }
    }
}

impl Pair {
    fn vector(self, value: f64) -> [f64; 2] {
        let mut v = [0.; 2];
        v[self.axis] = value;
        v
    }

    fn logical(&self) -> f64 {
        self.q.clamp(-self.max, self.limit)
    }

    /// Only displacement outside [-M,L] is eligible for edge resistance.
    /// Keep that displacement in q for a continuous reversal. The list
    /// receives raw overscroll, its integrator handles display compression.
    fn step(&mut self, dy: f64, time: f64, velocity: &mut Velocity) -> (f64, f64) {
        let previous = self.q;
        self.q += dy;
        if self.q != 0. && self.list_owns != (self.q < 0.) {
            self.list_owns = self.q < 0.;
            // Seed the new fit at the interpolated instant of crossing, so
            // neither the distance nor the time spent on the old side leaks.
            let crossing = self.time + (time - self.time) * (-previous / dy);
            *velocity = Velocity::Touch(Box::new(Fit::new(crossing, [0.; 2])));
        }
        self.time = time;
        let d = self.q.clamp(0., self.limit);
        let s = (-self.q).clamp(0., self.max);
        let residual = self.q - (d - s);
        let raw = s - residual.min(0.);
        let delta = raw - self.raw_scroll;
        self.raw_scroll = raw;
        velocity.push(time, [0., previous], [0., d - s]);
        (self.open + self.sign * d, self.sign * delta)
    }
}

impl Seq {
    fn list(&self) -> Option<u32> {
        match self.state {
            State::Pair(pair) => Some(pair.list),
            State::Pending => self.cands.iter().zip(&self.rejected).find_map(|(c, rejected)| match *c {
                Cand::Scroll { node, axes } if !rejected && axes != 0 => Some(node),
                _ => None,
            }),
            _ => None,
        }
    }
}

impl Gestures {
    // Fit the unconstrained edge to the measured sheet, preserving explicit limits.
    pub fn drawer_size(&mut self, node: u32, size: [f64; 2]) {
        let Some((_, b)) = self.binds.iter_mut().find(|(n, b)| *n == node && b.fit_size) else { return };
        let k = usize::from(b.axes() == 2);
        let limit = size[k].max(0.);
        if b.reverse {
            if b.min[k] == b.max[k] - limit { return; }
            b.min[k] = b.max[k] - limit;
        } else {
            let open = if b.min[k].is_finite() { b.min[k] } else { 0. };
            if b.max[k] == open + limit { return; }
            b.max[k] = open + limit;
        }
        for seq in &mut self.seqs {
            if let State::Pair(pair) = &mut seq.state {
                if pair.drawer == node {
                    pair.limit = limit;
                    pair.q = pair.logical();
                    seq.velocity = Velocity::Touch(Box::new(Fit::new(pair.time, [0., pair.q])));
                }
            }
        }
    }

    pub fn scroll_nodes(&self) -> Vec<u32> {
        self.seqs.iter().filter_map(Seq::list).collect()
    }

    pub fn scroll_range(&mut self, node: u32, raw: [f64; 2], max: [f64; 2], flags: u32) {
        for s in &mut self.seqs {
            if s.list() != Some(node) {
                continue;
            }
            let range = ScrollRange { node, raw, max, flags };
            s.range = Some(range);
            if let State::Pair(pair) = &mut s.state {
                if pair.max != max[pair.axis] {
                    pair.max = max[pair.axis];
                    pair.raw_scroll = range.distance(pair.axis, pair.sign);
                    pair.q = pair.q.clamp(0., pair.limit) - pair.raw_scroll;
                    pair.list_owns = pair.q < 0.;
                    s.velocity = Velocity::Touch(Box::new(Fit::new(pair.time, [0., pair.logical()])));
                }
            }
        }
    }

    pub(super) fn start_pair(&mut self, values: &mut ValueTable, i: usize, c: usize, list: u32, axis: u32, time: f64) -> bool {
        let s = &self.seqs[i];
        let Some(range) = s.range.filter(|r| r.node == list) else { return false };
        // Do not reach across an unrelated drag or a second scrolling parent.
        let Some(Cand::Drag(drawer)) = s.cands[c + 1..].iter().copied().find(|c| !matches!(c, Cand::Pinch(_))) else { return false };
        let Some(b) = self.binding(drawer, GestureKind::Drag) else { return false };
        let k = usize::from(axis == 2);
        if crate::wire::ScrollFlag::overscroll(range.flags, k) != 0 {
            return false;
        }
        let vid = b.vids[k];
        if self.owned(drawer) || !b.armed || b.flags & GestureFlag::Drawer == 0 || b.axes() != axis || !values.user_begin(vid, drawer) {
            return false;
        }
        let sign = if b.reverse { -1. } else { 1. };
        let edge = if b.reverse { b.max[k] } else { b.min[k] };
        let open = if edge.is_finite() { edge } else { 0. };
        let limit = if b.reverse { open - b.min[k] } else { b.max[k] - open }.max(0.);
        let origin = values.value(vid).unwrap_or(open);
        let raw_scroll = range.distance(k, sign);
        let q = (sign * (origin - open)).clamp(0., limit) - raw_scroll;
        let delta = [s.x - s.x0, s.y - s.y0][k];
        let pair = Pair {
            drawer, list, vid, origin, axis: k, sign, open, limit, max: range.max[k], q, raw_scroll,
            list_owns: q < 0., time: s.t0,
        };
        let s = &mut self.seqs[i];
        s.state = State::Pair(pair);
        s.velocity = Velocity::Touch(Box::new(Fit::new(s.t0, [0., pair.logical()])));
        s.caught.retain(|&w| w != (vid, drawer));
        self.settle_caught(values, i);
        let [a, b] = pair.vector(origin);
        self.out.push(Out::Start { node: drawer, kind: GestureKind::Drag, a, b });
        self.move_pair(values, i, delta, time, true);
        true
    }

    pub(super) fn move_pair(&mut self, values: &mut ValueTable, i: usize, dy: f64, time: f64, begin: bool) {
        let s = &mut self.seqs[i];
        let State::Pair(pair) = &mut s.state else { return };
        let (offset, delta) = pair.step(pair.sign * dy, time, &mut s.velocity);
        values.user_write(pair.vid, pair.drawer, offset);
        if begin || delta != 0. {
            let phase = if begin { WheelPhase::Begin } else { WheelPhase::Update };
            let [dx, dy] = pair.vector(delta);
            self.out.push(Out::Wheel { node: pair.list, dx, dy, phase, time, release: None });
        }
    }

    pub(super) fn end_pair(&mut self, values: &mut ValueTable, i: usize, time: f64, cancel: bool) {
        let s = &self.seqs[i];
        let State::Pair(pair) = s.state else { return };
        let velocity = if cancel || pair.q == 0. { 0. } else { pair.sign * s.velocity.release(time)[1] };
        let (drawer, list) = if pair.list_owns { (0., -velocity) } else { (velocity, 0.) };
        self.finish_scroll(pair.list, pair.vector(list), time);
        if cancel {
            values.user_write(pair.vid, pair.drawer, pair.origin);
        }
        values.user_release(pair.vid, pair.drawer);
        if !cancel && !pair.list_owns {
            if let Some(b) = self.binding(pair.drawer, GestureKind::Drag) {
                let d = values.value(pair.vid).unwrap_or(pair.open);
                if let Some((target, motion, speed)) = b.motion_for(pair.axis, b.plan(pair.axis, d, drawer)) {
                    values.user_glide(pair.vid, pair.drawer, target, &motion, speed);
                }
            }
        }
        let [a, b] = pair.vector(drawer);
        self.out.push(Out::End { node: pair.drawer, kind: GestureKind::Drag, a, b, cancelled: cancel });
    }

    pub(super) fn detach_pair(&mut self, values: &mut ValueTable, node: u32) {
        for i in 0..self.seqs.len() {
            if let State::Pair(pair) = self.seqs[i].state {
                if pair.drawer == node || pair.list == node {
                    values.user_release(pair.vid, pair.drawer);
                    if pair.list != node {
                        self.finish_scroll(pair.list, [0.; 2], pair.time);
                    }
                    self.seqs[i].state = State::Done;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const VID: u32 = 6 | 1 << 24;
    const LIST: u32 = 3;
    const DRAWER: u32 = 2;

    #[test]
    fn sheet_edges_transfer_residual_distance_in_both_directions() {
        for (axis, sign) in [(1, 1.), (1, -1.), (2, 1.), (2, -1.)] {
            let mut values = ValueTable::new(32);
            assert!(values.create(VID, 0, 0.));
            let mut g = Gestures::default();
            let (lo, hi) = if sign > 0. { (0., f32::NAN) } else { (f32::NAN, 0.) };
            let mut r = GestureRec { kind: GestureKind::Drag, flags: axis | GestureFlag::Drawer, ..Default::default() };
            if axis == 1 { r.vx = VID; r.minX = lo; r.maxX = hi; }
            else { r.vy = VID; r.minY = lo; r.maxY = hi; }
            g.bind(&mut values, DRAWER, Binding::from_rec(&r, &[]));
            g.drawer_size(DRAWER, [80., 100.]);
            g.down(&mut values, 16, 4, 0., 0., 0., vec![Cand::Scroll { node: LIST, axes: axis }, Cand::Drag(DRAWER)]);
            g.scroll_range(LIST, [if sign > 0. { 20. } else { 180. }; 2], [200.; 2], 0);
            let vector = |d| if axis == 1 { [sign * d, 0.] } else { [0., sign * d] };
            for (time, distance, offset, scroll) in [(10., 40., 20., -20.), (20., -10., 0., 30.), (30., 150., if axis == 1 { 80. } else { 100. }, -30.)] {
                let [x, y] = vector(distance);
                g.moved(&mut values, 16, x, y, time);
                assert_eq!(values.value(VID), Some(sign * offset));
                assert!(matches!(g.out.last(), Some(Out::Wheel { dx, dy, .. }) if [*dx, *dy] == vector(scroll)));
            }
            assert_cancelled_once(&g);
        }
    }

    fn scene(offset: f64, flags: u32) -> (Gestures, ValueTable) {
        let mut values = ValueTable::new(32);
        assert!(values.create(VID, 0, 0.));
        let mut g = Gestures::default();
        g.bind(
            &mut values,
            DRAWER,
            Binding::from_rec(
                &GestureRec {
                    kind: GestureKind::Drag,
                    flags: GestureFlag::AxisY | flags,
                    vy: VID,
                    minY: 0.,
                    maxY: 100.,
                    ..Default::default()
                },
                &[],
            ),
        );
        g.down(&mut values, 16, 4, 0., 0., 0., vec![Cand::Scroll { node: LIST, axes: 2 }, Cand::Drag(DRAWER)]);
        g.scroll_range(LIST, [0., offset], [0., 200.], 0);
        (g, values)
    }

    fn check_move(g: &mut Gestures, v: &mut ValueTable, time: f64, y: f64, d: f64, ds: f64) {
        g.moved(v, 16, 0., y, time);
        let delta = g
            .out
            .iter()
            .filter_map(|o| match o {
                Out::Wheel { node: LIST, dy, .. } => Some(*dy),
                _ => None,
            })
            .sum::<f64>();
        assert_eq!((v.value(VID), delta), (Some(d), ds));
        g.out.retain(|o| !matches!(o, Out::Wheel { .. }));
    }

    fn assert_cancelled_once(g: &Gestures) {
        assert_eq!(g.out.first(), Some(&Out::TapCancel { pointer: 16, press: 4 }));
        assert_eq!(g.out.iter().filter(|o| matches!(o, Out::TapCancel { .. })).count(), 1);
    }

    fn release(g: &Gestures) -> [f64; 2] {
        g.out
            .iter()
            .find_map(|o| match o {
                Out::Wheel { node: LIST, phase: WheelPhase::End, release, .. } => *release,
                _ => None,
            })
            .expect("wheel end missing velocity")
    }

    #[test]
    fn containment_prevents_drawer_handoff() {
        for mode in [1, 2] {
            let (mut g, mut v) = scene(20., GestureFlag::Drawer);
            g.scroll_range(LIST, [0., 20.], [0., 200.], mode << crate::wire::ScrollFlag::OverscrollY);
            check_move(&mut g, &mut v, 10., 70., 0., -70.);
            check_move(&mut g, &mut v, 20., 100., 0., -30.);
            g.up(&mut v, 16, 0., 100., 21., false);
            assert!(release(&g)[1] < 0.);
            assert_cancelled_once(&g);
        }
    }

    #[test]
    fn reverse_across_seam_without_second_threshold() {
        let (mut g, mut v) = scene(0., GestureFlag::Drawer);
        check_move(&mut g, &mut v, 10., 40., 40., 0.);
        assert_cancelled_once(&g);
        check_move(&mut g, &mut v, 20., 60., 60., 0.);
        check_move(&mut g, &mut v, 30., 25., 25., 0.);
        check_move(&mut g, &mut v, 39., -20., 0., 20.);
        check_move(&mut g, &mut v, 49., -70., 0., 50.);
        g.up(&mut v, 16, 0., -70., 50., false);
        assert_cancelled_once(&g);
        let speed = release(&g)[1];
        assert!((speed - 5000.).abs() < 1e-8, "{speed}");
        assert!(matches!(g.out.last(), Some(Out::End { b: 0., cancelled: false, .. })));
    }

    #[test]
    fn initially_scrolled_then_drawer_owns_last_segment() {
        let (mut g, mut v) = scene(120., GestureFlag::Drawer);
        check_move(&mut g, &mut v, 10., 70., 0., -70.);
        check_move(&mut g, &mut v, 95., 155., 35., -50.);
        check_move(&mut g, &mut v, 125., 185., 65., 0.);
        g.up(&mut v, 16, 0., 185., 126., false);
        let Some(Out::End { b, .. }) = g.out.pop() else { panic!("missing end") };
        assert!((b - 1000.).abs() < 1e-8, "{b}");
        assert_eq!(release(&g), [0.; 2]);
    }

    #[test]
    fn no_accidental_cooperation_and_no_cancel_fling() {
        for flags in [0, GestureFlag::Drawer] {
            let (mut g, mut v) = scene(0., flags);
            let cooperative = flags != 0;
            check_move(&mut g, &mut v, 10., 40., if cooperative { 40. } else { 0. }, if cooperative { 0. } else { -40. });
            assert_eq!(g.pointer_of(DRAWER), cooperative.then_some(16));
            g.up(&mut v, 16, 0., 500., 15., true);
            assert_cancelled_once(&g);
            assert_eq!(release(&g), [0.; 2]);
            if cooperative {
                assert!(matches!(g.out.last(), Some(Out::End { b: 0., cancelled: true, .. })));
                assert_eq!(v.value(VID), Some(0.), "a cancel puts the drawer back");
            }
        }
    }

    #[test]
    fn raw_displacement_survives_outer_limits_and_reversal() {
        let (mut g, mut v) = scene(0., GestureFlag::Drawer);
        check_move(&mut g, &mut v, 10., 150., 100., 0.);
        check_move(&mut g, &mut v, 20., 110., 100., 0.);
        check_move(&mut g, &mut v, 30., 95., 95., 0.);
        check_move(&mut g, &mut v, 40., -240., 0., 240.);
        check_move(&mut g, &mut v, 50., -195., 0., -45.);
        check_move(&mut g, &mut v, 60., 2., 2., -195.);
        assert_cancelled_once(&g);
    }

    #[test]
    fn second_contact_cannot_release_the_first_writer() {
        let (mut g, mut v) = scene(0., GestureFlag::Drawer);
        check_move(&mut g, &mut v, 10., 40., 40., 0.);
        g.out.clear();
        g.down(&mut v, 17, 5, 0., 0., 11., vec![Cand::Scroll { node: LIST, axes: 2 }, Cand::Drag(DRAWER)]);
        g.scroll_range(LIST, [0., 0.], [0., 200.], 0);
        g.moved(&mut v, 17, 0., -70., 20.);
        g.up(&mut v, 17, 0., -70., 30., false);
        assert_eq!(g.out, [Out::TapCancel { pointer: 17, press: 5 }]);
        assert_eq!(v.writer(VID), Some(Writer::User { source: DRAWER, held: true }));
        check_move(&mut g, &mut v, 40., -5., 0., 5.);
    }

    #[test]
    fn range_change_rebases_without_borrowing_old_velocity() {
        let (mut g, mut v) = scene(0., GestureFlag::Drawer);
        check_move(&mut g, &mut v, 10., -100., 0., 100.);
        g.scroll_range(LIST, [0., 20.], [0., 20.], 0);
        check_move(&mut g, &mut v, 16., -77., 3., -20.);
        g.up(&mut v, 16, 0., -77., 17., false);
        assert_eq!(release(&g), [0.; 2]);
        assert!(matches!(g.out.last(), Some(Out::End { b: 0., .. })));
    }
}
