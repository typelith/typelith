//! Gesture recognition on the compositor: drag and pinch write straight into values of the value table, and the rebound,
//! momentum and snapping after release also run on the compositor; TS gets only start and end (GestureStart / GestureEnd).
//!
//! - **Recognition**: press → threshold crossed → direction lock → velocity estimate (20-point weighted fit for touch) → release. The compositor gets all pointer samples first each frame, so the value drawn on the frame
//!   that crosses the threshold already includes this movement (0 frames behind the finger).
//! - **Arbitration**: on press, Comp finds the deepest node under the pointer in presented geometry and lists candidates innermost first (groups with gestures bound; for touch also scrollable containers).
//!   After the threshold, the first candidate from inside out that accepts the direction wins: `drag="x"` accepts only mainly horizontal movement, a vertically scrolling container only vertical, free drag any.
//!   An outer one does not steal while an inner one has not reached its threshold; a rejecting candidate gives up for this press. Release before the threshold is a click, left to the UI worker.
//! - **Veto** (optimistic start on the compositor, veto by the UI worker): the UI worker hit-tests the same press (sequence number press) for real and sends GestureCtl(Cancel) when the target is not
//!   in the gesture node's subtree, or PointerDown was preventDefault'ed. The compositor restores the values to those at the start; when Cancel arrives before the press
//!   (headless stepping applies transactions before input), it is remembered and the press does not become a candidate.
//! - **Writer**: a gesture is a user writer (user_begin / user_write / user_release of values.rs). Exclusive while held (TS set is dropped, animateTo
//!   is rejected); the automatic phase after release ([`ValueTable::user_glide`]) can be interrupted by any new write and sends no ValueEnd. A rebounding value pressed again by the same gesture
//!   is caught on the spot (stops at its current value).
//! - **Touch drag scrolling**: for touch, scroll containers are candidates too; when chosen it goes to Comp's wheel path as trackpad Begin / Update / End ([`Out::Wheel`]),
//!   so the container's own momentum and scroll binding (the writer model) are reused. The main direction is locked at the start.
//! - Physics after release uses only the channels of anim.rs (spring, decay, libm); results depend only on input and the dt sequence, reproducible frame by frame.
#![forbid(unsafe_code)]

use crate::anim::{decay_rest, DECAY_FRICTION, DECAY_REST_SPEED};
use crate::values::{ValueTable, Writer};
use crate::wire::*;

/// Distance at which recognition starts (points, as the TS gestures).
pub const DEFAULT_THRESHOLD: f64 = 8.0;
/// Threshold of scroll containers (touch drag scrolling).
pub const SCROLL_THRESHOLD: f64 = 8.0;
mod velocity;
mod handoff;
use velocity::{Fit, Velocity};
use handoff::{Pair, ScrollRange};

/// Default spring after release (critically damped: snapping, returning to origin and to the edge do not overshoot).
pub const DEFAULT_RELEASE: Motion = Motion { kind: MotionKind::Spring, duration: 0.0, p0: 400.0, p1: 40.0, p2: 1.0, p3: 0.0 };

/// One kind of gesture of a group (BindGesture).
#[derive(Clone, Debug)]
pub struct Binding {
    pub kind: u32,
    pub flags: u32,
    /// Drag: value ids of x and y; Pinch: scale and rotate (0 = not written).
    pub vids: [u32; 2],
    pub threshold: f64,
    /// Out-of-bounds factor (0 = hard bounds without the Elastic bit).
    pub elastic: f64,
    pub min: [f64; 2],
    pub max: [f64; 2],
    /// Pinch: scale range.
    pub scale: [f64; 2],
    pub release: Motion,
    pub friction: f32,
    pub snaps: Vec<f64>,
    pub armed: bool,
    fit_size: bool,
    reverse: bool,
}

/// What one axis does after release.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Plan {
    /// Stay.
    Rest,
    /// Spring to target with initial velocity v0.
    Spring { target: f64, v0: f64 },
    /// Momentum decay (clamped to the constraints).
    Decay { v0: f64 },
}

fn range(lo: f32, hi: f32) -> (f64, f64) {
    let lo = if lo.is_nan() { f64::NEG_INFINITY } else { lo as f64 };
    let hi = if hi.is_nan() { f64::INFINITY } else { hi as f64 };
    if lo > hi {
        (lo, lo)
    } else {
        (lo, hi)
    }
}

impl Binding {
    pub fn from_rec(r: &GestureRec, snaps: &[f32]) -> Binding {
        let (x0, x1) = range(r.minX, r.maxX);
        let (y0, y1) = range(r.minY, r.maxY);
        let (s0, s1) = range(r.minScale, r.maxScale);
        // A one-sided upper bound is the open edge for left/top sheets.
        let (lo, hi) = if r.flags & GestureFlag::AxisX != 0 { (r.minX, r.maxX) } else { (r.minY, r.maxY) };
        Binding {
            kind: r.kind,
            flags: r.flags,
            vids: [r.vx, r.vy],
            threshold: if r.threshold > 0.0 && r.threshold.is_finite() { r.threshold as f64 } else { DEFAULT_THRESHOLD },
            elastic: if r.flags & GestureFlag::Elastic != 0 && r.elastic.is_finite() { (r.elastic as f64).clamp(0.0, 1.0) } else { 0.0 },
            min: [x0, y0],
            max: [x1, y1],
            scale: [s0.max(0.0), s1.max(0.0)],
            release: if r.release.kind == MotionKind::Spring { r.release } else { DEFAULT_RELEASE },
            friction: if r.friction > 0.0 && r.friction < 1.0 { r.friction } else { DECAY_FRICTION as f32 },
            snaps: snaps.iter().filter(|s| s.is_finite()).map(|&s| s as f64).collect(),
            fit_size: r.flags & GestureFlag::Drawer != 0 && (hi.is_nan() || lo.is_nan()),
            reverse: lo.is_nan() && hi.is_finite(),
            armed: r.flags & GestureFlag::Disarmed == 0,
        }
    }

    /// Dragged axes (1 x, 2 y, 3 both).
    pub fn axes(&self) -> u32 {
        match self.flags & (GestureFlag::AxisX | GestureFlag::AxisY) {
            0 => 3,
            a => a,
        }
    }

    /// Constraint while dragging: the part out of bounds is multiplied by elastic (0 for hard bounds).
    pub fn constrain(&self, k: usize, raw: f64) -> f64 {
        let (lo, hi) = (self.min[k], self.max[k]);
        if raw < lo {
            lo + (raw - lo) * self.elastic
        } else if raw > hi {
            hi + (raw - hi) * self.elastic
        } else {
            raw
        }
    }

    /// Inverse of `constrain`; with hard bounds, values out of bounds count as on the edge.
    fn unconstrain(&self, k: usize, v: f64) -> f64 {
        let edge = if v < self.min[k] { self.min[k] } else if v > self.max[k] { self.max[k] } else { return v };
        if self.elastic > 0.0 { edge + (v - edge) / self.elastic } else { edge }
    }

    /// Where axis k at v with velocity vel goes on release: back to origin; snap to the snap point nearest the momentum rest point; out of bounds back to the edge; momentum (a spring to the edge with the velocity when it would overshoot).
    pub fn plan(&self, k: usize, v: f64, vel: f64) -> Plan {
        let (lo, hi) = (self.min[k], self.max[k]);
        let momentum = self.flags & GestureFlag::Momentum != 0 && (vel as f32).abs() > DECAY_REST_SPEED as f32;
        if self.flags & GestureFlag::SnapToOrigin != 0 {
            return Plan::Spring { target: 0.0, v0: vel };
        }
        if !self.snaps.is_empty() {
            let projected = if momentum { decay_rest(v as f32, vel as f32, self.friction, DECAY_REST_SPEED as f32) as f64 } else { v };
            let p = projected.clamp(lo, hi);
            let mut best = self.snaps[0];
            for &s in &self.snaps[1..] {
                if (s - p).abs() < (best - p).abs() {
                    best = s;
                }
            }
            return Plan::Spring { target: best, v0: vel };
        }
        if v < lo || v > hi {
            return Plan::Spring { target: if v < lo { lo } else { hi }, v0: vel };
        }
        if momentum {
            let rest = decay_rest(v as f32, vel as f32, self.friction, DECAY_REST_SPEED as f32) as f64;
            if rest < lo {
                return Plan::Spring { target: lo, v0: vel };
            }
            if rest > hi {
                return Plan::Spring { target: hi, v0: vel };
            }
            return Plan::Decay { v0: vel };
        }
        Plan::Rest
    }

    fn motion_for(&self, k: usize, plan: Plan) -> Option<(f64, Motion, f64)> {
        match plan {
            Plan::Rest => None,
            Plan::Spring { target, v0 } => Some((target, self.release, v0)),
            Plan::Decay { v0 } => {
                let m = Motion { kind: MotionKind::Decay, duration: 0.0, p0: self.friction, p1: self.min[k] as f32, p2: self.max[k] as f32, p3: 0.0 };
                Some((0.0, m, v0))
            }
        }
    }
}

/// A candidate under the pointer at press time (innermost first).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cand {
    Drag(u32),
    Pinch(u32),
    /// Touch drag scrolling: axes are the scrollable axes (1 x, 2 y).
    Scroll { node: u32, axes: u32 },
}

impl Cand {
    fn node(&self) -> u32 {
        match *self {
            Cand::Drag(n) | Cand::Pinch(n) => n,
            Cand::Scroll { node, .. } => node,
        }
    }
}

/// What Comp is asked to do.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Out {
    /// End the UI press before delivering Start, without ending the contact.
    TapCancel { pointer: u32, press: u32 },
    /// GestureStart (a / b are the two values at the start).
    Start { node: u32, kind: u32, a: f64, b: f64 },
    /// GestureEnd (a / b are the velocities at release).
    End { node: u32, kind: u32, a: f64, b: f64, cancelled: bool },
    /// Touch drag scrolling: scroll this container by trackpad phases (dx / dy are scroll offset deltas).
    Wheel { node: u32, dx: f64, dy: f64, phase: u32, time: f64, release: Option<[f64; 2]> },
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum State {
    /// Threshold not crossed yet.
    Pending,
    Drag { node: u32, origin: [f64; 2], writes: [bool; 2] },
    Scroll { node: u32, axis: u32 },
    Pair(Pair),
    /// This pointer is part of a pinch.
    Pinch,
    /// Vetoed, taken by a pinch, or all candidates gave up: further samples are ignored.
    Done,
}

struct Seq {
    pointer: u32,
    press: u32,
    x0: f64,
    y0: f64,
    x: f64,
    y: f64,
    t0: f64,
    velocity: Velocity,
    suppress_tap: bool,
    range: Option<ScrollRange>,
    cands: Vec<Cand>,
    rejected: Vec<bool>,
    /// Values caught while rebounding at press time (value id, gesture node): released without a drag, they go on to their release plan.
    caught: Vec<(u32, u32)>,
    state: State,
}

struct Pinch {
    node: u32,
    pointers: [u32; 2],
    pos: [(f64, f64); 2],
    d0: f64,
    last_a: f64,
    /// Accumulated rotation angle (radians, unwrapped by differences, no jump across ±π).
    acc: f64,
    origin: [f64; 2],
    writes: [bool; 2],
    fit: Fit,
}

/// One trackpad stream on a pinch binding: the value it started from and the accumulated scale factor / degrees.
#[derive(Clone, Copy, Debug)]
struct Trackpad {
    node: u32,
    origin: f64,
    acc: f64,
    writes: bool,
}

/// lith_platform_gesture kinds and phases (lapis_host::input::LithPlatformGesture).
use lapis_host::input::{GESTURE_BEGIN, GESTURE_CANCEL, GESTURE_END, GESTURE_MAGNIFY, GESTURE_ROTATE, GESTURE_UPDATE};
pub const TRACKPAD_MAGNIFY: u32 = GESTURE_MAGNIFY as u32;
pub const TRACKPAD_ROTATE: u32 = GESTURE_ROTATE as u32;
pub const TRACKPAD_BEGIN: u32 = GESTURE_BEGIN as u32;
pub const TRACKPAD_UPDATE: u32 = GESTURE_UPDATE as u32;
pub const TRACKPAD_END: u32 = GESTURE_END as u32;
pub const TRACKPAD_CANCEL: u32 = GESTURE_CANCEL as u32;

/// Compare transaction / press sequence numbers (wrapping): a is before b.
#[inline]
fn before(a: u32, b: u32) -> bool {
    (a.wrapping_sub(b) as i32) < 0
}

fn dominant(dx: f64, dy: f64) -> u32 {
    if dx.abs() >= dy.abs() {
        1
    } else {
        2
    }
}

fn accepts(axes: u32, dx: f64, dy: f64) -> bool {
    match axes {
        1 => dx.abs() >= dy.abs(),
        2 => dy.abs() >= dx.abs(),
        _ => true,
    }
}

/// What a drag recognizer makes of the displacement since the press. The same rule as TS `dragDecision`,
/// both checked against packages/lapis/test/fixtures/gesture-cases.json.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum DragDecision {
    /// Not past the threshold yet.
    Wait,
    Accept,
    /// Past the threshold along the other axis: this pointer sequence is not this drag.
    Reject,
}

pub(crate) fn drag_decision(axes: u32, threshold: f64, dx: f64, dy: f64) -> DragDecision {
    if (dx * dx + dy * dy).sqrt() < threshold {
        DragDecision::Wait
    } else if accepts(axes, dx, dy) {
        DragDecision::Accept
    } else {
        DragDecision::Reject
    }
}

/// Distance and direction between two points.
fn span(a: (f64, f64), b: (f64, f64)) -> (f64, f64) {
    let (dx, dy) = (b.0 - a.0, b.1 - a.1);
    ((dx * dx + dy * dy).sqrt(), libm::atan2(dy, dx))
}

#[derive(Default)]
pub struct Gestures {
    binds: Vec<(u32, Binding)>,
    seqs: Vec<Seq>,
    pinch: Option<Pinch>,
    /// The trackpad's own magnify / rotate streams (lith_platform_gesture), each driving one value of a pinch
    /// binding: [0] magnify → the scale value, [1] rotate → the rotation value.
    trackpad: [Option<Trackpad>; 2],
    /// Vetoes that arrived before their press: (node, press sequence).
    vetoes: Vec<(u32, u32)>,
    last_press: u32,
    /// What Comp gets this frame.
    pub out: Vec<Out>,
}

impl Gestures {
    /// The tap and physical contact have independent lifetimes. Losing the
    /// tap is irreversible, even if the winning recognizer is later vetoed.
    fn lose_tap(&mut self, i: usize) {
        let s = &mut self.seqs[i];
        if !s.suppress_tap {
            s.suppress_tap = true;
            self.out.push(Out::TapCancel { pointer: s.pointer, press: s.press });
        }
    }

    pub fn suppress_tap(&mut self, pointer: u32) {
        if let Some(i) = self.seqs.iter().position(|s| s.pointer == pointer) {
            self.lose_tap(i);
        }
    }

    fn finish_scroll(&mut self, node: u32, velocity: [f64; 2], time: f64) {
        self.out.push(Out::Wheel { node, dx: 0., dy: 0., phase: WheelPhase::End, time, release: Some(velocity) });
    }

    /// No bindings and no gesture in progress (Comp then skips hit testing).
    /// The pointer of the sequence driving node `node`'s drag or pinch (GestureStart / End name it).
    pub fn pointer_of(&self, node: u32) -> Option<u32> {
        if let Some(p) = self.pinch.as_ref().filter(|p| p.node == node) {
            return Some(p.pointers[0]);
        }
        self.seqs.iter().find(|s| match s.state {
            State::Drag { node: n, .. } => n == node,
            State::Pair(pair) => pair.drawer == node,
            _ => false,
        }).map(|s| s.pointer)
    }

    pub fn idle(&self) -> bool {
        self.binds.is_empty() && self.seqs.is_empty()
    }

    pub fn has_binds(&self) -> bool {
        !self.binds.is_empty()
    }

    pub fn binding(&self, node: u32, kind: u32) -> Option<&Binding> {
        self.binds.iter().find(|(n, b)| *n == node && b.kind == kind).map(|(_, b)| b)
    }

    /// Gesture kinds of this node (bit 1 Drag, 2 Pinch; disabled ones do not count).
    pub fn kinds(&self, node: u32) -> u32 {
        let mut k = 0;
        for (n, b) in &self.binds {
            if *n == node && b.armed {
                k |= 1 << (b.kind - 1);
            }
        }
        k
    }

    /// BindGesture: one per group and kind, a later one replaces the earlier; with both value ids 0 it only removes.
    pub fn bind(&mut self, values: &mut ValueTable, node: u32, mut b: Binding) {
        self.remove(values, node, b.kind);
        if b.vids == [0, 0] {
            return;
        }
        for v in b.vids.iter_mut() {
            if *v != 0 && !values.retain(*v) {
                *v = 0;
            }
        }
        self.binds.push((node, b));
    }

    /// Remove a gesture kind (kind 0: all). A gesture in progress on the group releases its values (they stop where they are) and sends no GestureEnd.
    pub fn remove(&mut self, values: &mut ValueTable, node: u32, kind: u32) {
        if kind == 0 || kind == GestureKind::Drag {
            self.detach_pair(values, node);
        }
        let mut i = 0;
        while i < self.binds.len() {
            if self.binds[i].0 == node && (kind == 0 || self.binds[i].1.kind == kind) {
                let (_, b) = self.binds.swap_remove(i);
                for s in self.seqs.iter_mut() {
                    if let State::Drag { node: n, writes, .. } = s.state {
                        if n == node && b.kind == GestureKind::Drag {
                            for k in 0..2 {
                                if writes[k] {
                                    values.user_release(b.vids[k], node);
                                }
                            }
                            s.state = State::Done;
                        }
                    }
                    s.cands.retain(|c| c.node() != node || matches!(c, Cand::Scroll { .. }));
                    s.rejected.resize(s.cands.len(), false);
                    if b.kind == GestureKind::Drag {
                        for (vid, _) in s.caught.extract_if(.., |&mut (_, n)| n == node) { values.user_release(vid, node); }
                    }
                }
                // The trackpad stream will keep coming: release the values it holds (rebinding the same value continues writing).
                if b.kind == GestureKind::Pinch {
                    for k in 0..2 {
                        if self.trackpad[k].is_some_and(|t| t.node == node && t.writes) { values.user_release(b.vids[k], node); }
                    }
                }
                if b.kind == GestureKind::Pinch && self.pinch.as_ref().is_some_and(|p| p.node == node) {
                    let p = self.pinch.take().unwrap();
                    for k in 0..2 {
                        if p.writes[k] {
                            values.user_release(b.vids[k], node);
                        }
                    }
                }
                for v in b.vids {
                    if v != 0 {
                        values.unretain(v);
                    }
                }
            } else {
                i += 1;
            }
        }
    }

    /// The node is really deleted (Comp::free_tree).
    pub fn remove_node(&mut self, values: &mut ValueTable, node: u32) {
        self.detach_pair(values, node);
        if self.binds.iter().any(|(n, _)| *n == node) {
            self.remove(values, node, 0);
        }
        for s in self.seqs.iter_mut() {
            for (c, rejected) in s.cands.iter().zip(&mut s.rejected) {
                if c.node() == node {
                    *rejected = true;
                }
            }
            if matches!(s.state, State::Scroll { node: n, .. } if n == node) {
                s.state = State::Done;
            }
        }
    }

    /// GestureCtl
    pub fn ctl(&mut self, values: &mut ValueTable, node: u32, action: u32, press: u32) {
        match action {
            GestureAction::Disarm | GestureAction::Arm => {
                for (n, b) in self.binds.iter_mut() {
                    if *n == node {
                        b.armed = action == GestureAction::Arm;
                    }
                }
            }
            GestureAction::Cancel => self.veto(values, node, press),
            GestureAction::Claim => {
                if let Some(i) = self.seqs.iter().position(|s| s.press == press && matches!(s.state, State::Pending)) {
                    self.seqs[i].state = State::Done;
                    self.settle_caught(values, i);
                }
            }
            _ => {}
        }
    }

    fn veto(&mut self, values: &mut ValueTable, node: u32, press: u32) {
        let mut seen = false;
        for i in 0..self.seqs.len() {
            if self.seqs[i].press != press {
                continue;
            }
            seen = true;
            match self.seqs[i].state {
                State::Pair(pair) if pair.drawer == node || pair.list == node => {
                    self.end_pair(values, i, 0., true);
                    self.seqs[i].state = State::Done;
                }
                State::Drag { node: n, .. } if n == node => {
                    self.end_drag(values, i, f64::NAN, true);
                    self.seqs[i].state = State::Done;
                }
                State::Pending => {
                    let s = &mut self.seqs[i];
                    let keep: Vec<bool> = s.cands.iter().map(|c| c.node() != node || matches!(c, Cand::Scroll { .. })).collect();
                    let mut j = 0;
                    s.cands.retain(|_| {
                        j += 1;
                        keep[j - 1]
                    });
                    let mut j = 0;
                    s.rejected.retain(|_| {
                        j += 1;
                        keep[j - 1]
                    });
                    let caught: Vec<(u32, u32)> = s.caught.iter().copied().filter(|&(_, n)| n == node).collect();
                    s.caught.retain(|&(_, n)| n != node);
                    for (vid, n) in caught {
                        self.settle(values, vid, n);
                    }
                }
                State::Pinch if self.pinch.as_ref().is_some_and(|p| p.node == node) => {
                    self.end_pinch(values, f64::NAN, true);
                }
                _ => {}
            }
        }
        if !seen && before(self.last_press, press) && !self.vetoes.contains(&(node, press)) {
            self.vetoes.push((node, press));
        }
    }

    pub fn mouse_down(&mut self, values: &mut ValueTable, pointer: u32, press: u32, x: f64, y: f64, time: f64, cands: Vec<Cand>) {
        self.down(values, pointer, press, x, y, time, cands);
        if let Some(s) = self.seqs.last_mut() {
            s.velocity = Velocity::Mouse { t: time, speed: [0.; 2] };
        }
    }

    /// Press: cands are the candidates Comp found in presented geometry (innermost first).
    pub fn down(&mut self, values: &mut ValueTable, pointer: u32, press: u32, x: f64, y: f64, time: f64, mut cands: Vec<Cand>) {
        if !before(press, self.last_press) {
            self.last_press = press;
        }
        // An old contact of the same pointer did not end properly: cancel it; new coordinates must not settle the old gesture.
        if self.seqs.iter().any(|s| s.pointer == pointer) {
            self.up(values, pointer, x, y, time, true);
        }
        let vetoed: Vec<u32> = self.vetoes.iter().filter(|v| v.1 == press).map(|v| v.0).collect();
        self.vetoes.retain(|v| before(press, v.1));
        cands.retain(|c| {
            let n = c.node();
            if vetoed.contains(&n) {
                return false;
            }
            match c {
                Cand::Drag(_) => self.binding(n, GestureKind::Drag).is_some_and(|b| b.armed),
                Cand::Pinch(_) => self.binding(n, GestureKind::Pinch).is_some_and(|b| b.armed),
                Cand::Scroll { axes, .. } => *axes != 0,
            }
        });
        let rejected = vec![false; cands.len()];
        let mut seq = Seq { pointer, press, x0: x, y0: y, x, y, t0: time,
            velocity: Velocity::Touch(Box::new(Fit::new(time, [x, y]))), suppress_tap: false, range: None,
            cands, rejected, caught: Vec::new(), state: State::Pending };
        // Second finger: start a pinch if the candidates of both pointers share a pinch group.
        if self.pinch.is_none() {
            let pinch = seq.cands.iter().find_map(|c| if let Cand::Pinch(n) = c { Some(*n) } else { None });
            if let Some(n) = pinch {
                if let Some(j) = self.seqs.iter().position(|s| matches!(s.state, State::Pending | State::Drag { .. }) && s.cands.contains(&Cand::Pinch(n))) {
                    seq.state = State::Pinch;
                    self.seqs.push(seq);
                    let i = self.seqs.len() - 1;
                    self.start_pinch(values, j, i, n, time);
                    return;
                }
            }
        }
        // Catch values still moving after this same gesture's release (stop at the current value).
        for c in &seq.cands {
            if let Cand::Drag(n) = *c {
                let vids = self.binding(n, GestureKind::Drag).map_or([0, 0], |b| b.vids);
                for vid in vids {
                    if vid != 0 && matches!(values.writer(vid), Some(Writer::User { source, held: false }) if source == n) && values.user_target(vid, n).is_some() && values.user_begin(vid, n) {
                        seq.caught.push((vid, n));
                    }
                }
            }
        }
        let caught = !seq.caught.is_empty();
        self.seqs.push(seq);
        if caught {
            self.lose_tap(self.seqs.len() - 1);
        }
    }

    /// Pointer move.
    pub fn moved(&mut self, values: &mut ValueTable, pointer: u32, x: f64, y: f64, time: f64) {
        let Some(i) = self.seqs.iter().position(|s| s.pointer == pointer) else { return };
        let (px, py) = (self.seqs[i].x, self.seqs[i].y);
        let s = &mut self.seqs[i];
        if !matches!(s.state, State::Pair(_)) {
            s.velocity.push(time, [px, py], [x, y]);
        }
        s.x = x;
        s.y = y;
        match self.seqs[i].state {
            State::Pending => self.recognize(values, i, time),
            State::Drag { .. } => self.drag_write(values, i),
            State::Pair(pair) => self.move_pair(values, i, [x - px, y - py][pair.axis], time, false),
            State::Scroll { node, axis } => {
                let (dx, dy) = (x - px, y - py);
                if dx != 0.0 || dy != 0.0 {
                    let (dx, dy) = if axis == 1 { (-dx, 0.0) } else { (0.0, -dy) };
                    self.out.push(Out::Wheel { node, dx, dy, phase: WheelPhase::Update, time, release: None });
                }
            }
            State::Pinch => {
                if let Some(p) = self.pinch.as_mut() {
                    if let Some(k) = p.pointers.iter().position(|&q| q == pointer) {
                        p.pos[k] = (x, y);
                    }
                }
                self.pinch_write(values, time);
            }
            State::Done => {}
        }
    }

    /// Lift (cancel: the platform cancelled; values return to the start and no release plan runs).
    pub fn up(&mut self, values: &mut ValueTable, pointer: u32, x: f64, y: f64, time: f64, cancel: bool) {
        let Some(i) = self.seqs.iter().position(|s| s.pointer == pointer) else { return };
        if !cancel {
            self.moved(values, pointer, x, y, time);
        } else {
            self.lose_tap(i);
        }
        let s = &self.seqs[i];
        match s.state {
            State::Pending => {
                let caught = s.caught.clone();
                for (vid, n) in caught {
                    if cancel {
                        values.user_release(vid, n);
                    } else {
                        self.settle(values, vid, n);
                    }
                }
            }
            State::Drag { .. } => self.end_drag(values, i, time, cancel),
            State::Pair(_) => self.end_pair(values, i, time, cancel),
            State::Scroll { node, axis } => {
                let [x, y] = s.velocity.release(time);
                let velocity = if cancel { [0.; 2] } else if axis == 1 { [-x, 0.] } else { [0., -y] };
                self.finish_scroll(node, velocity, time);
            }
            State::Pinch => {
                if self.pinch.as_ref().is_some_and(|p| p.pointers.contains(&pointer)) {
                    self.end_pinch(values, time, cancel);
                }
            }
            State::Done => {}
        }
        self.seqs.remove(i);
    }

    // ───────── Internal ─────────

    /// A node is a single writer, even when two contacts have the same hit.
    fn owned(&self, node: u32) -> bool {
        self.seqs.iter().any(|s| match s.state {
            State::Drag { node: n, .. } | State::Scroll { node: n, .. } => n == node,
            State::Pair(pair) => node == pair.list || node == pair.drawer,
            _ => false,
        })
    }

    fn recognize(&mut self, values: &mut ValueTable, i: usize, time: f64) {
        let s = &self.seqs[i];
        let (dx, dy) = (s.x - s.x0, s.y - s.y0);
        let dist = (dx * dx + dy * dy).sqrt();
        for c in 0..s.cands.len() {
            let s = &self.seqs[i];
            if s.rejected[c] {
                continue;
            }
            match s.cands[c] {
                Cand::Pinch(_) => continue,
                Cand::Drag(n) => {
                    let Some(b) = self.binding(n, GestureKind::Drag) else { continue };
                    match drag_decision(b.axes(), b.threshold, dx, dy) {
                        DragDecision::Wait => return,
                        DragDecision::Reject => {}
                        DragDecision::Accept => {
                        self.lose_tap(i);
                        if self.owned(n) {
                            self.seqs[i].state = State::Done;
                            self.settle_caught(values, i);
                            return;
                        }
                        self.start_drag(values, i, n, dx, dy);
                        return;
                        }
                    }
                }
                Cand::Scroll { node, axes } => {
                    if dist < SCROLL_THRESHOLD {
                        return;
                    }
                    let axis = dominant(dx, dy);
                    if axes & axis != 0 {
                        self.lose_tap(i);
                        if self.owned(node) {
                            self.seqs[i].state = State::Done;
                            self.settle_caught(values, i);
                            return;
                        }
                        if self.start_pair(values, i, c, node, axis, time) {
                            return;
                        }
                        self.settle_caught(values, i);
                        self.start_scroll(i, node, axis, dx, dy, time);
                        return;
                    }
                }
            }
            self.seqs[i].rejected[c] = true;
        }
    }

    fn start_drag(&mut self, values: &mut ValueTable, i: usize, n: u32, dx: f64, dy: f64) {
        let b = self.binding(n, GestureKind::Drag).unwrap();
        let (vids, flags) = (b.vids, b.flags);
        let mut lock = b.axes();
        if lock == 3 && flags & GestureFlag::DirectionLock != 0 {
            lock = dominant(dx, dy);
        }
        let mut origin = [0.0; 2];
        let mut writes = [false; 2];
        for k in 0..2 {
            let vid = vids[k];
            if vid == 0 {
                continue;
            }
            if lock & (1 << k) != 0 && values.user_begin(vid, n) {
                writes[k] = true;
            }
            origin[k] = values.value(vid).unwrap_or(0.0);
        }
        // Caught values that are now being dragged are no longer handled separately; the axis direction lock did not pick runs on to the end.
        self.seqs[i].caught.retain(|&(vid, m)| !(m == n && (0..2).any(|k| writes[k] && vids[k] == vid)));
        self.settle_caught(values, i);
        self.seqs[i].state = State::Drag { node: n, origin, writes };
        self.drag_write(values, i);
        self.out.push(Out::Start { node: n, kind: GestureKind::Drag, a: origin[0], b: origin[1] });
    }

    fn drag_write(&mut self, values: &mut ValueTable, i: usize) {
        let s = &self.seqs[i];
        let State::Drag { node, origin, writes } = s.state else { return };
        let Some(b) = self.binding(node, GestureKind::Drag) else { return };
        let d = [s.x - s.x0, s.y - s.y0];
        for k in 0..2 {
            if writes[k] {
                // a value caught past a bound is already compressed: take the drag from where it came from
                let v = b.constrain(k, b.unconstrain(k, origin[k]) + d[k]);
                values.user_write(b.vids[k], node, v);
            }
        }
    }

    /// End a drag: release (continue by plan) or cancel (return to the start values). A NaN time counts velocity as 0.
    fn end_drag(&mut self, values: &mut ValueTable, i: usize, time: f64, cancel: bool) {
        let s = &self.seqs[i];
        let State::Drag { node, origin, writes } = s.state else { return };
        let mut vel = if cancel { [0.0; 2] } else { s.velocity.release(time) };
        let Some(b) = self.binding(node, GestureKind::Drag).cloned() else { return };
        for k in 0..2 {
            if !writes[k] {
                vel[k] = 0.0;
                continue;
            }
            let vid = b.vids[k];
            if cancel {
                values.user_write(vid, node, origin[k]);
                values.user_release(vid, node);
                continue;
            }
            values.user_release(vid, node);
            let v = values.value(vid).unwrap_or(0.0);
            if let Some((target, m, v0)) = b.motion_for(k, b.plan(k, v, vel[k])) {
                values.user_glide(vid, node, target, &m, v0);
            }
        }
        self.out.push(Out::End { node, kind: GestureKind::Drag, a: vel[0], b: vel[1], cancelled: cancel });
    }

    /// Caught but not dragged: let go and follow the plan for velocity 0 (snap, origin, back to edge).
    fn settle(&mut self, values: &mut ValueTable, vid: u32, n: u32) {
        values.user_release(vid, n);
        let Some(b) = self.binding(n, GestureKind::Drag) else { return };
        let Some(k) = b.vids.iter().position(|&v| v == vid) else { return };
        let v = values.value(vid).unwrap_or(0.0);
        if let Some((target, m, v0)) = b.motion_for(k, b.plan(k, v, 0.0)) {
            values.user_glide(vid, n, target, &m, v0);
        }
    }

    fn settle_caught(&mut self, values: &mut ValueTable, i: usize) {
        for (vid, node) in std::mem::take(&mut self.seqs[i].caught) {
            self.settle(values, vid, node);
        }
    }

    fn start_scroll(&mut self, i: usize, node: u32, axis: u32, dx: f64, dy: f64, time: f64) {
        self.seqs[i].state = State::Scroll { node, axis };
        // Finger moves down (dy > 0), the content follows down, so the scroll offset decreases.
        let (dx, dy) = if axis == 1 { (-dx, 0.0) } else { (0.0, -dy) };
        self.out.push(Out::Wheel { node, dx, dy, phase: WheelPhase::Begin, time, release: None });
    }

    /// One sample of a trackpad magnify (`delta` = m, scale *= 1 + m) or rotate (`delta` = clockwise degrees)
    /// stream. `cands` are the candidates under the pointer at Begin. True: a pinch binding took the stream; its value is
    /// written here on T0 (no UI round trip), a Cancel puts it back to where the stream began.
    pub fn trackpad(&mut self, values: &mut ValueTable, kind: u32, phase: u32, delta: f64, cands: &[Cand]) -> bool {
        let k = match kind { TRACKPAD_MAGNIFY => 0, TRACKPAD_ROTATE => 1, _ => return false };
        if phase == TRACKPAD_BEGIN {
            if let Some(t) = self.trackpad[k].take() {
                self.trackpad_release(values, k, t, false);
            }
            let Some(node) = cands.iter().find_map(|c| match *c { Cand::Pinch(n) => Some(n), _ => None }) else { return false };
            let Some(vid) = self.binding(node, GestureKind::Pinch).map(|b| b.vids[k]).filter(|&v| v != 0) else { return false };
            let writes = values.user_begin(vid, node);
            let origin = values.value(vid).unwrap_or(if k == 0 { 1.0 } else { 0.0 });
            self.trackpad[k] = Some(Trackpad { node, origin, acc: if k == 0 { 1.0 } else { 0.0 }, writes });
        }
        let Some(mut t) = self.trackpad[k] else { return false };
        match phase {
            TRACKPAD_BEGIN | TRACKPAD_UPDATE => {
                if k == 0 { t.acc *= 1.0 + delta } else { t.acc += delta }
                self.trackpad[k] = Some(t);
                let Some(b) = self.binding(t.node, GestureKind::Pinch) else { return true };
                let value = if k == 0 { (t.origin * t.acc).clamp(b.scale[0], b.scale[1]) } else { t.origin + t.acc };
                if t.writes { values.user_write(b.vids[k], t.node, value); }
            }
            _ => {
                self.trackpad[k] = None;
                self.trackpad_release(values, k, t, phase == TRACKPAD_CANCEL);
            }
        }
        true
    }

    fn trackpad_release(&mut self, values: &mut ValueTable, k: usize, t: Trackpad, cancel: bool) {
        let Some(vid) = self.binding(t.node, GestureKind::Pinch).map(|b| b.vids[k]) else { return };
        if t.writes {
            if cancel { values.user_write(vid, t.node, t.origin); }
            values.user_release(vid, t.node);
        }
    }

    fn start_pinch(&mut self, values: &mut ValueTable, j: usize, i: usize, n: u32, time: f64) {
        self.lose_tap(j);
        self.lose_tap(i);
        // A pinch takes the contact away from a drag, without a fling.
        if matches!(self.seqs[j].state, State::Drag { .. }) {
            self.end_drag(values, j, time, true);
        }
        self.settle_caught(values, j);
        self.seqs[j].state = State::Pinch;
        let a = (self.seqs[j].x, self.seqs[j].y);
        let b = (self.seqs[i].x, self.seqs[i].y);
        let (d, ang) = span(a, b);
        let vids = self.binding(n, GestureKind::Pinch).map_or([0, 0], |b| b.vids);
        let mut origin = [1.0, 0.0];
        let mut writes = [false; 2];
        for k in 0..2 {
            if vids[k] != 0 {
                writes[k] = values.user_begin(vids[k], n);
                origin[k] = values.value(vids[k]).unwrap_or(origin[k]);
            }
        }
        self.pinch = Some(Pinch {
            node: n,
            pointers: [self.seqs[j].pointer, self.seqs[i].pointer],
            pos: [a, b],
            d0: d.max(1e-3),
            last_a: ang,
            acc: 0.0,
            origin,
            writes,
            fit: Fit::new(time, origin),
        });
        self.out.push(Out::Start { node: n, kind: GestureKind::Pinch, a: origin[0], b: origin[1] });
    }

    fn pinch_write(&mut self, values: &mut ValueTable, time: f64) {
        let Some(p) = self.pinch.as_mut() else { return };
        let Some(b) = self.binds.iter().find(|(n, b)| *n == p.node && b.kind == GestureKind::Pinch).map(|(_, b)| b) else { return };
        let (d, ang) = span(p.pos[0], p.pos[1]);
        let mut delta = ang - p.last_a;
        let pi = core::f64::consts::PI;
        if delta > pi {
            delta -= 2.0 * pi;
        } else if delta < -pi {
            delta += 2.0 * pi;
        }
        p.acc += delta;
        p.last_a = ang;
        let next = [(p.origin[0] * d / p.d0).clamp(b.scale[0], b.scale[1]), p.origin[1] + p.acc * 180.0 / pi];
        p.fit.push(time, next);
        for k in 0..2 {
            if p.writes[k] {
                values.user_write(b.vids[k], p.node, next[k]);
            }
        }
    }

    fn end_pinch(&mut self, values: &mut ValueTable, time: f64, cancel: bool) {
        let Some(p) = self.pinch.take() else { return };
        let vids = self.binding(p.node, GestureKind::Pinch).map_or([0, 0], |b| b.vids);
        let vel = if cancel { [0.0; 2] } else { p.fit.release(time) };
        for k in 0..2 {
            if p.writes[k] {
                if cancel {
                    values.user_write(vids[k], p.node, p.origin[k]);
                }
                values.user_release(vids[k], p.node);
            }
        }
        for s in self.seqs.iter_mut() {
            if p.pointers.contains(&s.pointer) && s.state == State::Pinch {
                s.state = State::Done;
            }
        }
        self.out.push(Out::End { node: p.node, kind: GestureKind::Pinch, a: vel[0], b: vel[1], cancelled: cancel });
    }
}

#[cfg(test)]
#[path = "gesture_tests.rs"]
mod tests;

#[cfg(test)]
mod surface_tests {
    use super::*;

    #[test]
    fn velocity_reference_irregular_samples() {
        // Independent reference via weighted normal equations on absolute times (ms).
        let mut v = ValueTable::new(64);
        let x = 6 | 1 << 24;
        assert!(v.create(x, 0, 0.0));
        let mut g = Gestures::default();
        g.bind(&mut v, 7, Binding::from_rec(&GestureRec {
            kind: GestureKind::Drag, flags: GestureFlag::AxisX, vx: x,
            minX: f32::NAN, maxX: f32::NAN, ..Default::default()
        }, &[]));
        g.down(&mut v, 1, 1, 0., 0., 0., vec![Cand::Drag(7)]);
        for (t, p) in [(9.,2.),(23.,12.),(30.,28.),(49.,34.),(65.,75.)] {
            g.moved(&mut v, 1, p, 0., t);
        }
        g.up(&mut v, 1, 75., 0., 69., false);
        let Some(Out::End { a, .. }) = g.out.pop() else { panic!("missing release") };
        assert!((a - 1266.761484968971).abs() < 1e-8, "{a}");
    }
}
