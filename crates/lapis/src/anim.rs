//! Animation channels: one animatable property = current value + velocity + target.
//!
//! - Curve (cubic bezier, duration ms): value(τ) = from + Δ·E(τ/T) + c·h(τ), h(τ) = τ(1 − τ/T)²; retargeting midway uses c = v₀ − Δ·E'(0)/T,
//!   so the start velocity equals the velocity at retargeting, and the end is still the target at velocity 0.
//! - Spring (stiffness k, damping d, mass m): analytic solution, x = value − target. Retargeting changes only target; value and velocity stay.
//! - Decay (MotionKind::Decay): v(t) = v₀·fᵗ (f = fraction of velocity kept per second, as in scroll momentum), x(t) = x₀ + v₀(fᵗ − 1)/ln f; it stops when the speed falls to p3,
//!   at x₀ + (sign(v₀)·p3 − v₀)/ln f (analytic, frame rate independent, so the UI worker can compute it). Optionally clamped to [min, max] (stops at the edge; a start outside springs back to the edge).
//! - Delay: `start_after` waits for delay first (WAIT state: value stays, velocity 0, counted as moving), then calls `start`; the excess time carries over.
//! - Time is in seconds and the step is this frame's dt; results depend only on the dt sequence (reproducible frame by frame in stepping mode).
//! - Transcendental functions (exp, ln, sin, cos) use `libm` (the same implementation as lithrt's Math.* and the expression engine, bit-identical on macOS and Linux;
//!   sqrt is IEEE exact, so std's is used).

use crate::num::pixel::{fmax, fmin};
use crate::wire::{Motion, MotionKind};

/// The "still delayed" bit in a channel's kind: the low bits are the MotionKind to use after the delay. Internal to channels, never in the protocol.
pub const WAIT: u32 = 0x100;

/// Spring back to the edge (Decay starting outside [min, max]): same defaults as bounceStiffness / bounceDamping of the Motion library's inertia.
const BOUNCE_STIFFNESS: f32 = 500.0;
const BOUNCE_DAMPING: f32 = 10.0;

/// Defaults of Decay: fraction of velocity kept per second (as DEFAULT_FRICTION of compositor scroll momentum) and stop speed (5 units per second, as scroll momentum).
pub const DECAY_FRICTION: f64 = 0.135;
pub const DECAY_REST_SPEED: f64 = 5.0;

#[derive(Clone, Copy, Default, Debug)]
pub struct Chan {
    // The value graph also transports JS numbers and packed RGBA. Keep exact endpoints and the
    // velocity in f64. Only relative spring samples and easing coefficients use f32.
    pub value: f64,
    pub velocity: f64, // per second
    pub target: f64,
    pub from: f64,
    pub corr: f64, // Curve: velocity correction; spring, decay: start velocity; WAIT: initial velocity at start
    pub t: f64,    // Seconds elapsed (WAIT: negative remaining delay)
    pub duration: f64,
    pub p0: f32, // Curve: x1 y1 x2 y2; spring: stiffness, damping, mass; decay: ln f, min, max, clamp (1 / 0); WAIT: the Motion's values
    pub p1: f32,
    pub p2: f32,
    pub p3: f32,
    pub kind: u32, // MotionKind (| WAIT); None = at rest
}

impl Chan {
    pub fn rest(&mut self, v: f64) {
        self.value = v;
        self.velocity = 0.0;
        self.target = v;
        self.kind = MotionKind::None;
    }

    #[inline]
    pub fn active(&self) -> bool {
        self.kind != MotionKind::None
    }

    #[inline]
    pub fn waiting(&self) -> bool {
        (self.kind & WAIT) != 0
    }

    /// Start after delay_ms: delay_ms ≤ 0 is start. During the delay the value stays put at velocity 0 (a moving one stops first, like CSS transition-delay);
    /// v0 is the initial velocity (HasVelocity of Animate; 0 = from rest). Another start / start_after during the delay cancels this one.
    pub fn start_after(&mut self, target: f64, m: &Motion, delay_ms: f64, v0: f64) {
        if delay_ms <= 0.0 || delay_ms.is_nan() {
            if v0 != 0.0 {
                self.velocity = v0;
            }
            self.start(target, m);
            return;
        }
        self.velocity = 0.0;
        self.target = target;
        self.corr = v0;
        self.t = -delay_ms / 1000.0;
        self.duration = m.duration as f64;
        self.p0 = m.p0;
        self.p1 = m.p1;
        self.p2 = m.p2;
        self.p3 = m.p3;
        self.kind = WAIT | (m.kind & 0xff);
    }

    /// Start (or retarget): from the current value and velocity to target. kind = None, or a curve with duration ≤ 0, arrives at once.
    pub fn start(&mut self, target: f64, m: &Motion) {
        let kind = m.kind;
        if kind == MotionKind::None || (kind == MotionKind::Curve && m.duration <= 0.0) {
            self.rest(target);
            return;
        }
        // A delayed channel is at rest (value held, velocity 0).
        let moving = (self.kind != MotionKind::None && !self.waiting()) || self.velocity != 0.0;
        let v0 = if moving { self.velocity } else { 0.0 };
        if kind == MotionKind::Decay {
            self.start_decay(v0, m);
            return;
        }
        self.from = self.value;
        self.target = target;
        self.t = 0.0;
        if kind == MotionKind::Spring {
            self.kind = MotionKind::Spring;
            self.p0 = if m.p0 > 0.0 { m.p0 } else { 170.0 };
            // An explicit spring may be undamped (bounce = 1).
            self.p1 = if m.p1 > 0. || (m.p1 == 0. && m.p0 > 0. && m.p2 > 0.) { m.p1 } else { 26.0 };
            self.p2 = if m.p2 > 0.0 { m.p2 } else { 1.0 };
            self.corr = v0;
            self.velocity = v0;
            if self.from == target && v0 == 0.0 {
                self.rest(target);
            }
            return;
        }
        self.kind = MotionKind::Curve;
        self.duration = m.duration as f64 / 1000.0;
        self.p0 = m.p0;
        self.p1 = m.p1;
        self.p2 = m.p2;
        self.p3 = m.p3;
        let delta = target - self.from;
        let slope = delta * f64::from(self.slope(0.0)) / self.duration;
        self.corr = if moving { v0 - slope } else { 0.0 };
        self.velocity = if moving { v0 } else { slope };
        if delta == 0.0 && self.corr == 0.0 {
            self.rest(target);
        }
    }

    /// Decay: x0 is the current value.
    fn start_decay(&mut self, v0: f64, m: &Motion) {
        let x0 = self.value;
        let f = m.p0;
        let f = if f > 0.0 && f < 1.0 { f as f64 } else { DECAY_FRICTION };
        let rest_speed = if m.p3 > 0.0 { m.p3 } else { DECAY_REST_SPEED as f32 };
        let (lo, hi) = (f64::from(m.p1), f64::from(m.p2));
        let clamp = lo < hi;
        if clamp && (x0 < lo || x0 > hi) {
            // Starting outside the range: spring back to the edge with the velocity (like inertia of the Motion library).
            let b = Motion { kind: MotionKind::Spring, duration: 0.0, p0: BOUNCE_STIFFNESS, p1: BOUNCE_DAMPING, p2: 1.0, p3: 0.0 };
            self.kind = MotionKind::None;
            self.velocity = v0;
            self.start(x0.clamp(lo, hi), &b);
            return;
        }
        if (v0 as f32).abs() <= rest_speed || !(v0 as f32).is_finite() || rest_speed.is_nan() {
            self.rest(self.value);
            return;
        }
        let lnf = libm::logf(f as f32);
        let stop = x0 + f64::from(decay_rest(0.0, v0 as f32, f as f32, rest_speed));
        let target = if clamp { stop.clamp(lo, hi) } else { stop };
        if !target.is_finite() { return self.rest(x0); }
        self.kind = MotionKind::Decay;
        self.from = x0;
        self.corr = v0;
        self.velocity = v0;
        self.t = 0.0;
        self.duration = decay_seconds(v0.abs(), f, rest_speed.into());
        self.p0 = lnf;
        self.p1 = m.p1;
        self.p2 = m.p2;
        self.p3 = if clamp { 1.0 } else { 0.0 };
        self.target = target;
    }

    /// Advance dt seconds; true when this step ended the animation.
    pub fn step(&mut self, dt: f64) -> bool {
        if !self.active() { return false; }
        self.t += dt;
        if self.waiting() {
            if self.t < 0.0 { return false; }
            let over = self.t;
            let m = Motion { kind: self.kind & 0xff, duration: self.duration as f32, p0: self.p0, p1: self.p1, p2: self.p2, p3: self.p3 };
            self.kind = MotionKind::None;
            self.velocity = self.corr;
            self.start(self.target, &m);
            return !self.active() || (over > 0.0 && self.step(over));
        }
        if let Some((x, v)) = self.sample().filter(|(x, v)| x.is_finite() && v.is_finite()) {
            self.value = x;
            self.velocity = v;
            return false;
        }
        self.rest(self.target);
        true
    }

    fn sample(&self) -> Option<(f64, f64)> {
        let delta = self.target - self.from;
        if self.kind == MotionKind::Spring {
            let (x, v) = spring_sample(self.p0, self.p1, self.p2, -delta as f32, self.corr as f32, self.t as f32)?;
            return Some((self.target + f64::from(x), v.into()));
        }
        if self.t >= self.duration { return None; }
        if self.kind == MotionKind::Decay {
            let exponent = self.p0 * self.t as f32;
            let x = self.from + self.corr * f64::from(libm::expm1f(exponent) / self.p0);
            if self.p3 != 0.0 && (x <= f64::from(self.p1) || x >= f64::from(self.p2)) { return None; }
            return Some((x, self.corr * f64::from(libm::expf(exponent))));
        }
        let u = (self.t / self.duration) as f32;
        let k = 1.0 - f64::from(u);
        Some((
            self.from + delta * f64::from(self.ease(u)) + self.corr * self.t * k * k,
            delta * f64::from(self.slope(u)) / self.duration + self.corr * k * (1.0 - 3.0 * f64::from(u)),
        ))
    }

    fn ease(&self, u: f32) -> f32 {
        cubic(self.p0, self.p1, self.p2, self.p3, u)
    }

    /// E'(u) (numerical difference; u clamped to [0, 1]).
    fn slope(&self, u: f32) -> f32 {
        let h = 0.0001;
        let a = fmax(u - h, 0.0);
        let b = fmin(u + h, 1.0);
        (self.ease(b) - self.ease(a)) / (b - a)
    }
}

/// Displacement and velocity at t, or None at rest. The UI duration estimate and the
/// compositor must use identical arithmetic and the same stopping criterion.
pub(crate) fn spring_sample(k: f32, d: f32, m: f32, x0: f32, v0: f32, t: f32) -> Option<(f32, f32)> {
    let w0 = (k / m).sqrt();
    let zeta = d / (2.0 * (k * m).sqrt());
    // k and d cross the command boundary as independently rounded f32s.
    let zeta = if (zeta - 1.0).abs() <= f32::EPSILON { 1.0 } else { zeta };
    let x: f32;
    let v: f32;
    if zeta < 1.0 {
        let wd = w0 * (1.0 - zeta * zeta).sqrt();
        let a = zeta * w0;
        let e = libm::expf(-a * t);
        let b = (v0 + a * x0) / wd;
        let cs = libm::cosf(wd * t);
        let sn = libm::sinf(wd * t);
        x = e * (x0 * cs + b * sn);
        v = e * ((b * wd - a * x0) * cs - (x0 * wd + a * b) * sn);
    } else if zeta == 1.0 {
        let e = libm::expf(-w0 * t);
        let b = v0 + w0 * x0;
        x = (x0 + b * t) * e;
        v = (b - w0 * (x0 + b * t)) * e;
    } else {
        let s = w0 * (zeta * zeta - 1.0).sqrt();
        // The two roots have product k/m. Subtraction loses the slow root for large damping.
        let r2 = -zeta * w0 - s;
        let r1 = (k / m) / r2;
        let c1 = (v0 - r2 * x0) / (r1 - r2);
        let c2 = x0 - c1;
        let e1 = libm::expf(r1 * t);
        let e2 = libm::expf(r2 * t);
        x = c1 * e1 + c2 * e2;
        v = c1 * r1 * e1 + c2 * r2 * e2;
    }
    // Stop: displacement and velocity both below 0.05% of the initial amplitude (at least 0.0005 units).
    let scale = fmax(fmax(x0.abs(), v0.abs() * 0.1), 1.0);
    let eps = 0.0005 * scale;
    if x.abs() < eps && v.abs() < eps * 10.0 { None } else { Some((x, v)) }
}

/// The deadline is part of the host clock contract, independent of pixel precision.
pub(crate) fn decay_seconds(speed: f64, friction: f64, rest_speed: f64) -> f64 {
    libm::log(rest_speed / speed) / libm::log(friction)
}

/// Where decay stops (unclamped): x0 + (sign(v0)·rest_speed − v0)/ln f (when v(t) = v0·fᵗ falls to rest_speed; same formula as decayRest in the UI worker's motion.ts).
pub fn decay_rest(x0: f32, v0: f32, f: f32, rest_speed: f32) -> f32 {
    let s = if v0 < 0.0 { -rest_speed } else { rest_speed };
    x0 + (s - v0) / libm::logf(f)
}

/// cubic-bezier(x1, y1, x2, y2) at u (also used between keyframes of loop animations).
pub fn cubic(x1: f32, y1: f32, x2: f32, y2: f32, u: f32) -> f32 {
    if u <= 0.0 {
        return 0.0;
    }
    if u >= 1.0 {
        return 1.0;
    }
    if x1 == y1 && x2 == y2 { return u; }
    let s = solve(x1, x2, u);
    bez(y1, y2, s)
}

#[inline]
fn bez(p1: f32, p2: f32, s: f32) -> f32 {
    let k = 1.0 - s;
    3.0 * k * k * s * p1 + 3.0 * k * s * s * p2 + s * s * s
}

#[inline]
fn bez_d(p1: f32, p2: f32, s: f32) -> f32 {
    let k = 1.0 - s;
    3.0 * k * k * p1 + 6.0 * k * s * (p2 - p1) + 3.0 * s * s * (1.0 - p2)
}

fn solve(x1: f32, x2: f32, u: f32) -> f32 {
    let mut s = u;
    for _ in 0..8 {
        let e = bez(x1, x2, s) - u;
        if e.abs() < 0.0000001 {
            return s;
        }
        let d = bez_d(x1, x2, s);
        if d.abs() < 0.000001 {
            break;
        }
        s -= e / d;
    }
    let mut lo = 0.0;
    let mut hi = 1.0;
    s = u;
    for _ in 0..40 {
        let x = bez(x1, x2, s);
        if (x - u).abs() < 0.0000001 {
            return s;
        }
        if x < u {
            lo = s;
        } else {
            hi = s;
        }
        s = (lo + hi) / 2.0;
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duration_spring_is_critical_and_retargets_with_velocity() {
        let w = std::f64::consts::TAU / 0.25;
        let mut m = Motion { kind: MotionKind::Spring, p0: (w*w) as f32, p1: (2.*w) as f32, p2: 1., ..Default::default() };
        let mut c = Chan::default();
        c.start(1., &m);
        c.step(0.05);
        let t = 0.05 * w;
        assert!((c.value - (1. - (1. + t) * (-t).exp())).abs() < 1e-6);
        let before = (c.value, c.velocity);
        assert!(before.1 > 0.);
        c.start(2., &m);
        assert_eq!((c.value, c.velocity), before);
        for _ in 0..120 {
            let last = c.value;
            c.step(1. / 120.);
            assert!((last..=2.).contains(&c.value));
        }
        assert_eq!(c.value, 2.);
        m.p1 = 0.;
        c.start(3., &m);
        c.step(0.125);
        assert!((c.value - 4.).abs() < 1e-6);
        c.rest(-1e40);
        c.start(1e40, &m);
        assert!(c.step(0.01));
        assert_eq!(c.value, 1e40);
    }

    fn curve(ms: f32) -> Motion {
        Motion { kind: MotionKind::Curve, duration: ms, p0: 0.0, p1: 0.0, p2: 1.0, p3: 1.0 }
    }

    /// Delay: the value holds during it and counts as moving; then it starts as usual and the excess time carries over.
    #[test]
    fn delayed_start() {
        let mut large = Chan::default();
        large.rest(16_777_216.);
        large.start(16_777_217., &curve(100.));
        large.step(0.05);
        assert_eq!(large.value, 16_777_216.5);
        let mut c = Chan::default();
        c.rest(10.0);
        c.start_after(20.0, &curve(100.0), 50.0, 0.0);
        assert!(c.active() && c.waiting());
        for _ in 0..4 {
            assert!(!c.step(0.01));
            assert_eq!(c.value, 10.0);
        }
        // The 6th 10 ms crosses 50 ms: the curve has run 1/10 of 10 ms.
        assert!(!c.step(0.01));
        assert!(!c.step(0.01));
        assert!(!c.waiting());
        assert!((c.value - 11.0).abs() < 1e-6, "{}", c.value);
        let mut k = 0;
        while !c.step(0.01) {
            k += 1;
        }
        assert!((8..=9).contains(&k), "{k}");
        assert_eq!(c.value, 20.0);
        // A delayed one while moving: stop at the current value first.
        let mut c = Chan::default();
        c.rest(0.0);
        c.start(100.0, &curve(100.0));
        c.step(0.05);
        let v = c.value;
        c.start_after(0.0, &curve(100.0), 30.0, 0.0);
        c.step(0.02);
        assert_eq!((c.value, c.velocity), (v, 0.0));
        // Immediate jump (None) after a delay: ends on the step where it is due.
        let mut c = Chan::default();
        c.rest(1.0);
        c.start_after(2.0, &Motion::default(), 20.0, 0.0);
        assert!(!c.step(0.01));
        assert_eq!(c.value, 1.0);
        assert!(c.step(0.01));
        assert_eq!(c.value, 2.0);
        assert!(!c.active());
    }

    /// Decay: stops at x0 + (sign·p3 − v0)/ln f; clamped stops at the edge; a start outside bounces back to the edge.
    #[test]
    fn decay() {
        let m = Motion { kind: MotionKind::Decay, duration: 0.0, p0: 0.2, p1: 0.0, p2: 0.0, p3: 1.0 };
        let mut c = Chan::default();
        c.rest(0.0);
        c.velocity = 1000.0;
        c.start(0.0, &m);
        let stop = decay_rest(0.0, 1000.0, 0.2, 1.0) as f64;
        assert_eq!(c.target, stop);
        let mut n = 0;
        while !c.step(1.0 / 60.0) {
            n += 1;
            assert!(c.value < stop + 1e-9);
        }
        assert_eq!(c.value, stop);
        assert!(n > 60 && n < 600, "{n}");
        // Clamp
        let mut m2 = m;
        m2.p1 = -10.0;
        m2.p2 = 100.0;
        let mut c = Chan::default();
        c.rest(0.0);
        c.velocity = 1000.0;
        c.start(0.0, &m2);
        assert_eq!(c.target, 100.0);
        while !c.step(1.0 / 60.0) {}
        assert_eq!(c.value, 100.0);
        // Start outside the range: spring back to the edge.
        let mut c = Chan::default();
        c.rest(150.0);
        c.start(0.0, &m2);
        assert_eq!(c.kind, MotionKind::Spring);
        while !c.step(1.0 / 60.0) {}
        assert_eq!(c.value, 100.0);
        // Too slow: stop at once.
        let mut c = Chan::default();
        c.rest(3.0);
        c.velocity = 0.5;
        c.start(0.0, &m);
        assert!(!c.active());
        assert_eq!(c.value, 3.0);
    }

    #[test]
    fn heavily_damped_spring_keeps_its_slow_mode() {
        let m = Motion { kind: MotionKind::Spring, p0: 1.0, p1: 10000.0, p2: 1.0, ..Motion::default() };
        let mut c = Chan::default();
        c.start(1.0, &m);
        assert!(!c.step(10000.0));
        assert!((c.value - (1.0 - (-1.0f64).exp())).abs() < 1e-6);
    }

    #[test]
    fn nearly_frictionless_decay_still_moves_on_the_first_frame() {
        let m = Motion { kind: MotionKind::Decay, p0: 1.0 - f32::EPSILON, ..Motion::default() };
        let mut c = Chan { velocity: 120.0, ..Default::default() };
        c.start(0.0, &m);
        assert!(!c.step(1.0 / 60.0));
        assert!((c.value - 2.0).abs() < 1e-6);
    }
}
