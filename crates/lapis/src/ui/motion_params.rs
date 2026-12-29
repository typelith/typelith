//! UI-side motion construction: spring and curve parameters, rounded to f32 as the commands carry them.
use crate::wire::{Motion, MotionKind};

pub fn curve(duration: f64, x1: f64, y1: f64, x2: f64, y2: f64) -> Motion {
    Motion {
        kind: MotionKind::Curve,
        duration: duration as f32,
        p0: x1 as f32,
        p1: y1 as f32,
        p2: x2 as f32,
        p3: y2 as f32,
    }
}
pub fn spring(stiffness: f64, damping: f64, mass: f64) -> Motion {
    Motion {
        kind: MotionKind::Spring,
        duration: 0.0,
        p0: stiffness as f32,
        p1: damping as f32,
        p2: mass as f32,
        p3: 0.0,
    }
}
pub fn spring_param(visual_ms: f64, bounce: f64, k: u32) -> f64 {
    let root = std::f64::consts::TAU / ((visual_ms / 1000.0) * 1.2);
    let stiffness = root * root;
    if k == 0 {
        return stiffness;
    }
    if k == 2 {
        return 1.0;
    }
    let mut zeta = 1.0 - bounce;
    if zeta < 0.05 || zeta.is_nan() {
        zeta = 0.05;
    }
    if zeta > 1.0 {
        zeta = 1.0;
    }
    2.0 * zeta * stiffness.sqrt()
}
pub fn spring_visual(visual_ms: f64, bounce: f64) -> Motion {
    if visual_ms <= 0.0 || visual_ms.is_nan() {
        return Motion::default();
    }
    spring(
        spring_param(visual_ms, bounce, 0),
        spring_param(visual_ms, bounce, 1),
        1.0,
    )
}
