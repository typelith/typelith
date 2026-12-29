//! The Precision Touchpad's two-finger gestures as the streams macOS sends, in pure Rust so every host tests
//! them (lib.rs mounts this file under `cfg(test)` off Windows, like keymap.rs).
//!
//! - DirectManipulation reports one content transform per update (scale, translation) between RUNNING and READY:
//!   [`Manipulation`] turns it into a magnify stream (`scale *= 1 + m`) or, for a two-finger pan, a precise wheel with
//!   touchpad phases (the compositor's inertia runs from the End, as on macOS: no DM inertia is configured).
//! - DirectManipulation has no rotation. The touchpad's own contacts (raw HID, `WM_INPUT`) do: [`Rotation`] follows the
//!   angle between exactly two contacts, unwrapped across ±180°, in clockwise degrees (PTP's y grows downward).
//! - While a manipulation runs, the ctrl-wheel Windows synthesizes for a pinch on legacy paths is dropped
//!   ([`drops_wheel`]): one pinch is one zoom.

/// `LithPlatformGesture` kinds and phases (pointer.h).
use crate::input::{GESTURE_BEGIN, GESTURE_CANCEL, GESTURE_END, GESTURE_MAGNIFY, GESTURE_ROTATE, GESTURE_UPDATE};

/// `DIRECTMANIPULATION_STATUS` (directmanipulation.h).
pub(crate) const DM_ENABLED: i32 = 1;
pub(crate) const DM_DISABLED: i32 = 2;
pub(crate) const DM_RUNNING: i32 = 3;
pub(crate) const DM_INERTIA: i32 = 4;
pub(crate) const DM_READY: i32 = 5;
pub(crate) const DM_SUSPENDED: i32 = 6;

/// A scale this close to 1 is a pan whose fingers drift, not a pinch.
const PINCH_SLOP: f64 = 0.02;
/// Degrees two contacts turn before the rotate stream begins (a two-finger scroll wobbles by less).
pub(crate) const ROTATE_SLOP: f64 = 4.0;

/// What a touchpad sample becomes on the input queue.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Out {
    /// `lith_platform_gesture`: kind, phase, delta (magnify step or clockwise degrees).
    Gesture { kind: u8, phase: u8, delta: f64 },
    /// `lith_platform_wheel` precise: points, touchpad phase (1 began, 2 changed, 3 ended).
    Wheel { dx: f64, dy: f64, phase: u32 },
}

#[derive(Clone, Copy, Debug, PartialEq, Default)]
enum Mode {
    #[default]
    Idle,
    /// RUNNING, nothing moved yet
    Armed,
    Pan,
    Pinch,
}

/// One DirectManipulation viewport's gesture, from its status changes and content transforms.
#[derive(Debug, Default)]
pub(crate) struct Manipulation {
    mode: Mode,
    /// The transform at the previous update: scale, x, y (device pixels).
    last: (f64, f64, f64),
}

impl Manipulation {
    /// A manipulation (pinch or pan) is running: ctrl-wheels are not a second zoom.
    pub(crate) fn active(&self) -> bool {
        self.mode != Mode::Idle
    }
    /// `OnViewportStatusChanged`. The caller resets the content to identity after this returns READY.
    pub(crate) fn status(&mut self, current: i32, out: &mut Vec<Out>) {
        match current {
            DM_RUNNING if self.mode == Mode::Idle => {
                self.mode = Mode::Armed;
                self.last = (1.0, 0.0, 0.0);
            }
            DM_READY | DM_ENABLED | DM_INERTIA => self.finish(GESTURE_END, out),
            DM_SUSPENDED | DM_DISABLED => self.finish(GESTURE_CANCEL, out),
            _ => {}
        }
    }
    /// `OnContentUpdated`: the content transform's scale and translation; `px_per_pt` converts its pixels to points.
    pub(crate) fn transform(&mut self, scale: f64, x: f64, y: f64, px_per_pt: f64, out: &mut Vec<Out>) {
        if self.mode == Mode::Idle || scale.is_nan() || scale <= 0.0 {
            return;
        }
        let (s0, x0, y0) = self.last;
        if self.mode != Mode::Pinch && (scale - 1.0).abs() > PINCH_SLOP {
            // A pan that turns into a pinch ends its scroll first; from here the pinch owns the gesture.
            if self.mode == Mode::Pan {
                out.push(Out::Wheel { dx: 0.0, dy: 0.0, phase: 3 });
            }
            self.mode = Mode::Pinch;
            out.push(Out::Gesture { kind: GESTURE_MAGNIFY, phase: GESTURE_BEGIN, delta: 0.0 });
            // The first step carries everything since RUNNING, as AppKit's first magnify event does.
            out.push(Out::Gesture { kind: GESTURE_MAGNIFY, phase: GESTURE_UPDATE, delta: scale - 1.0 });
            self.last = (scale, x, y);
            return;
        }
        match self.mode {
            Mode::Pinch => {
                if scale != s0 {
                    out.push(Out::Gesture { kind: GESTURE_MAGNIFY, phase: GESTURE_UPDATE, delta: scale / s0 - 1.0 });
                }
            }
            Mode::Armed | Mode::Pan => {
                // The content follows the fingers; a wheel scrolls the other way (WM_MOUSEWHEEL's sign, keymap::wheel).
                let k = if px_per_pt > 0.0 { 1.0 / px_per_pt } else { 1.0 };
                let (dx, dy) = (-(x - x0) * k, -(y - y0) * k);
                if dx != 0.0 || dy != 0.0 {
                    let phase = if self.mode == Mode::Armed { 1 } else { 2 };
                    self.mode = Mode::Pan;
                    out.push(Out::Wheel { dx, dy, phase });
                }
            }
            Mode::Idle => {}
        }
        self.last = (scale, x, y);
    }
    fn finish(&mut self, phase: u8, out: &mut Vec<Out>) {
        match self.mode {
            Mode::Pinch => out.push(Out::Gesture { kind: GESTURE_MAGNIFY, phase, delta: 0.0 }),
            Mode::Pan => out.push(Out::Wheel { dx: 0.0, dy: 0.0, phase: 3 }),
            Mode::Armed | Mode::Idle => {}
        }
        self.mode = Mode::Idle;
    }
}

/// One touchpad contact in millimetres (isotropic, so angles are true).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Contact {
    pub id: u32,
    pub x: f64,
    pub y: f64,
}

/// The rotate stream from the touchpad's contact frames.
#[derive(Debug, Default)]
pub(crate) struct Rotation {
    /// The two contacts followed and the angle between them at the previous frame (radians).
    pair: Option<(u32, u32, f64)>,
    /// Degrees turned before the stream began; `None` once it has begun.
    pending: Option<f64>,
    began: bool,
}

impl Rotation {
    /// One complete frame: the contacts touching the pad.
    pub(crate) fn frame(&mut self, contacts: &[Contact], out: &mut Vec<Out>) {
        let two = match contacts {
            [a, b] => Some((*a, *b)),
            _ => None,
        };
        let Some((a, b)) = two else {
            self.end(GESTURE_END, out);
            return;
        };
        let angle = (b.y - a.y).atan2(b.x - a.x);
        let Some((ia, ib, last)) = self.pair.filter(|p| (p.0, p.1) == (a.id, b.id) || (p.0, p.1) == (b.id, a.id)) else {
            // A new pair (or the first frame): start following it.
            self.end(GESTURE_END, out);
            self.pair = Some((a.id, b.id, angle));
            self.pending = Some(0.0);
            return;
        };
        // The same two contacts, possibly reported in the other order: measure from the first one followed.
        let angle = if (ia, ib) == (a.id, b.id) { angle } else { (a.y - b.y).atan2(a.x - b.x) };
        let mut d = angle - last;
        if d > std::f64::consts::PI {
            d -= 2.0 * std::f64::consts::PI;
        } else if d < -std::f64::consts::PI {
            d += 2.0 * std::f64::consts::PI;
        }
        self.pair = Some((ia, ib, angle));
        let deg = d.to_degrees();
        if self.began {
            if deg != 0.0 {
                out.push(Out::Gesture { kind: GESTURE_ROTATE, phase: GESTURE_UPDATE, delta: deg });
            }
            return;
        }
        let acc = self.pending.unwrap_or(0.0) + deg;
        if acc.abs() >= ROTATE_SLOP {
            self.began = true;
            self.pending = None;
            out.push(Out::Gesture { kind: GESTURE_ROTATE, phase: GESTURE_BEGIN, delta: 0.0 });
            out.push(Out::Gesture { kind: GESTURE_ROTATE, phase: GESTURE_UPDATE, delta: acc });
        } else {
            self.pending = Some(acc);
        }
    }
    /// The touchpad stopped reporting (device removed, focus lost): a running stream is cancelled.
    pub(crate) fn cancel(&mut self, out: &mut Vec<Out>) {
        self.end(GESTURE_CANCEL, out);
    }
    fn end(&mut self, phase: u8, out: &mut Vec<Out>) {
        if self.began {
            out.push(Out::Gesture { kind: GESTURE_ROTATE, phase, delta: 0.0 });
        }
        self.pair = None;
        self.pending = None;
        self.began = false;
    }
}

/// A wheel message is the pinch DirectManipulation already reports (a synthesized ctrl-wheel) and must not zoom twice.
pub(crate) fn drops_wheel(manipulating: bool, ctrl: bool) -> bool {
    manipulating && ctrl
}

/// Millimetres per logical unit of a HID axis (its physical extent over its logical extent, scaled by the HID unit
/// exponent; inches count as 25.4 mm). Without a physical range the logical units are used as they are.
pub(crate) fn mm_per_unit(logical: (i32, i32), physical: (i32, i32), exponent: i32, inches: bool) -> f64 {
    let l = f64::from(logical.1) - f64::from(logical.0);
    let p = f64::from(physical.1) - f64::from(physical.0);
    if l <= 0.0 || p <= 0.0 {
        return 1.0;
    }
    // HID unit exponents are 4-bit two's complement (0x0e = -2).
    let e = if exponent > 7 { exponent - 16 } else { exponent };
    let unit = if inches { 25.4 } else { 10.0 }; // centimetres for SI linear
    p / l * 10f64.powi(e) * unit
}

/// Hybrid-mode PTP reports: the first report of a frame says how many contacts the frame has; it and the following
/// reports each carry some of them. Returns the frame once all its contacts arrived.
#[derive(Debug, Default)]
pub(crate) struct Frames {
    expected: usize,
    got: Vec<Contact>,
}

impl Frames {
    /// One report's contacts (`(contact, tip)` per finger slot) and its contact count (0 in a continuation report).
    pub(crate) fn report(&mut self, count: usize, slots: &[(Contact, bool)]) -> Option<Vec<Contact>> {
        if count > 0 {
            self.expected = count;
            self.got.clear();
        }
        if self.expected == 0 {
            return None;
        }
        for (c, tip) in slots {
            if self.got.len() >= self.expected {
                break;
            }
            // a contact reported with its tip up has lifted: it counts towards the report, not the frame
            if *tip { self.got.push(*c) } else { self.expected -= 1 }
        }
        if self.got.len() >= self.expected {
            self.expected = 0;
            return Some(std::mem::take(&mut self.got));
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn magnify(phase: u8, delta: f64) -> Out {
        Out::Gesture { kind: GESTURE_MAGNIFY, phase, delta }
    }
    fn rotate(phase: u8, delta: f64) -> Out {
        Out::Gesture { kind: GESTURE_ROTATE, phase, delta }
    }

    #[test]
    fn a_pinch_becomes_a_magnify_stream_that_composes_to_the_dm_scale() {
        let (mut m, mut out) = (Manipulation::default(), vec![]);
        m.status(DM_RUNNING, &mut out);
        assert!(m.active());
        m.transform(1.005, 1.0, 0.0, 1.0, &mut out); // drift inside the slop: neither pinch nor (yet) pan
        m.transform(1.1, 1.0, 0.0, 1.0, &mut out);
        m.transform(1.32, 1.0, 0.0, 1.0, &mut out);
        m.transform(1.32, 3.0, 0.0, 1.0, &mut out); // pan inside a pinch is ignored
        m.status(DM_READY, &mut out);
        assert!(!m.active());
        // the drift was a one-point pan before the pinch took over
        assert_eq!(out[0], Out::Wheel { dx: -1.0, dy: 0.0, phase: 1 });
        assert_eq!(out[1], Out::Wheel { dx: 0.0, dy: 0.0, phase: 3 });
        assert_eq!(out[2], magnify(GESTURE_BEGIN, 0.0));
        let steps: Vec<f64> = out.iter().filter_map(|o| match o {
            Out::Gesture { kind: GESTURE_MAGNIFY, phase: GESTURE_UPDATE, delta } => Some(*delta),
            _ => None,
        }).collect();
        let scale = steps.iter().fold(1.0, |s, m| s * (1.0 + m));
        assert!((scale - 1.32).abs() < 1e-12, "{steps:?}");
        assert_eq!(*out.last().unwrap(), magnify(GESTURE_END, 0.0));
    }

    #[test]
    fn a_two_finger_pan_is_a_precise_wheel_with_touchpad_phases_in_points() {
        let (mut m, mut out) = (Manipulation::default(), vec![]);
        m.status(DM_RUNNING, &mut out);
        // content follows the fingers down by 30 px at 1.5 px/pt: the page scrolls up 20 pt
        m.transform(1.0, 0.0, 30.0, 1.5, &mut out);
        m.transform(1.0, -15.0, 45.0, 1.5, &mut out);
        m.status(DM_READY, &mut out);
        assert_eq!(out, vec![
            Out::Wheel { dx: 0.0, dy: -20.0, phase: 1 },
            Out::Wheel { dx: 10.0, dy: -10.0, phase: 2 },
            Out::Wheel { dx: 0.0, dy: 0.0, phase: 3 },
        ]);
    }

    #[test]
    fn phases_map_cancel_and_ignore_updates_outside_a_manipulation() {
        let (mut m, mut out) = (Manipulation::default(), vec![]);
        m.transform(2.0, 0.0, 0.0, 1.0, &mut out); // before RUNNING (the reset to identity after READY): nothing
        assert!(out.is_empty());
        m.status(DM_RUNNING, &mut out);
        m.status(DM_READY, &mut out); // a tap: no stream at all
        assert!(out.is_empty());
        m.status(DM_RUNNING, &mut out);
        m.transform(0.5, 0.0, 0.0, 1.0, &mut out);
        m.status(DM_SUSPENDED, &mut out);
        assert_eq!(out, vec![magnify(GESTURE_BEGIN, 0.0), magnify(GESTURE_UPDATE, -0.5), magnify(GESTURE_CANCEL, 0.0)]);
        out.clear();
        m.status(DM_RUNNING, &mut out);
        m.status(DM_RUNNING, &mut out); // a repeated RUNNING does not restart
        m.transform(1.0, 0.0, 4.0, 1.0, &mut out);
        m.status(DM_INERTIA, &mut out); // inertia is not configured; if it comes, the fingers are up
        assert_eq!(out, vec![Out::Wheel { dx: 0.0, dy: -4.0, phase: 1 }, Out::Wheel { dx: 0.0, dy: 0.0, phase: 3 }]);
    }

    #[test]
    fn the_synthesized_ctrl_wheel_is_dropped_only_while_manipulating() {
        assert!(drops_wheel(true, true));
        assert!(!drops_wheel(true, false), "a plain wheel from a mouse still scrolls");
        assert!(!drops_wheel(false, true), "ctrl + mouse wheel zooms when no touchpad gesture runs");
        let (mut m, mut out) = (Manipulation::default(), vec![]);
        m.status(DM_RUNNING, &mut out);
        assert!(drops_wheel(m.active(), true));
        m.status(DM_READY, &mut out);
        assert!(!drops_wheel(m.active(), true));
    }

    fn pair(angle_deg: f64, r: f64) -> [Contact; 2] {
        let (s, c) = angle_deg.to_radians().sin_cos();
        [Contact { id: 1, x: 50.0 - c * r, y: 40.0 - s * r }, Contact { id: 2, x: 50.0 + c * r, y: 40.0 + s * r }]
    }

    #[test]
    fn two_contacts_turning_make_a_clockwise_rotate_stream_unwrapped_past_180() {
        let (mut r, mut out) = (Rotation::default(), vec![]);
        r.frame(&pair(170.0, 20.0), &mut out);
        r.frame(&pair(172.0, 20.0), &mut out); // 2°: under the slop, no stream yet
        assert!(out.is_empty());
        r.frame(&pair(176.0, 20.0), &mut out); // 6° in total: begins with all of it
        r.frame(&pair(-170.0, 20.0), &mut out); // across ±180: +14°, not -346°
        r.frame(&[Contact { id: 1, x: 0.0, y: 0.0 }], &mut out); // a finger lifts: ends
        assert_eq!(out.len(), 4, "{out:?}");
        assert_eq!(out[0], rotate(GESTURE_BEGIN, 0.0));
        let Out::Gesture { delta: first, .. } = out[1] else { panic!() };
        let Out::Gesture { delta: second, .. } = out[2] else { panic!() };
        assert!((first - 6.0).abs() < 1e-9 && (second - 14.0).abs() < 1e-9, "{out:?}");
        assert_eq!(out[3], rotate(GESTURE_END, 0.0));
    }

    #[test]
    fn rotation_follows_the_same_pair_in_either_order_and_restarts_on_a_new_pair() {
        let (mut r, mut out) = (Rotation::default(), vec![]);
        r.frame(&pair(0.0, 20.0), &mut out);
        let [a, b] = pair(-10.0, 20.0); // counter-clockwise 10°, reported as (b, a)
        r.frame(&[b, a], &mut out);
        assert_eq!(out[0], rotate(GESTURE_BEGIN, 0.0));
        let Out::Gesture { delta, .. } = out[1] else { panic!() };
        assert!((delta + 10.0).abs() < 1e-9, "{out:?}");
        out.clear();
        let [_, b] = pair(-10.0, 20.0);
        r.frame(&[Contact { id: 9, x: 0.0, y: 0.0 }, b], &mut out); // another finger: the stream ends, a new pair starts
        assert_eq!(out, vec![rotate(GESTURE_END, 0.0)]);
        out.clear();
        r.frame(&pair(30.0, 20.0), &mut out); // the original ids again: a new pair, no jump
        r.cancel(&mut out);
        assert!(out.is_empty(), "nothing began, so nothing is cancelled: {out:?}");
    }

    #[test]
    fn a_two_finger_scroll_wobble_never_starts_rotation() {
        let (mut r, mut out) = (Rotation::default(), vec![]);
        for (k, a) in [0.0, 1.5, -1.0, 2.0, 3.5, 1.0].iter().enumerate() {
            let [mut p, mut q] = pair(*a, 15.0);
            p.y += k as f64 * 5.0;
            q.y += k as f64 * 5.0;
            r.frame(&[p, q], &mut out);
        }
        assert!(out.is_empty(), "{out:?}");
    }

    #[test]
    fn hid_units_and_hybrid_frames() {
        // A 100 mm wide pad with 4000 logical units: 0.025 mm per unit (exponent -2 of centimetres: 0x0e).
        assert!((mm_per_unit((0, 4000), (0, 1000), 0x0e, false) - 0.01 * 10.0 * 0.25).abs() < 1e-12);
        assert!((mm_per_unit((0, 1000), (0, 400), 0x0e, true) - 0.4 * 0.01 * 25.4).abs() < 1e-12);
        assert_eq!(mm_per_unit((0, 0), (0, 10), 0, false), 1.0);
        let c = |id| Contact { id, x: 0.0, y: 0.0 };
        let mut f = Frames::default();
        // three contacts, two slots per report: the frame completes in the second report
        assert_eq!(f.report(3, &[(c(1), true), (c(2), true)]), None);
        assert_eq!(f.report(0, &[(c(3), true), (c(0), false)]), Some(vec![c(1), c(2), c(3)]));
        // a lifted contact (tip off) is reported once more and is not in the frame
        assert_eq!(f.report(2, &[(c(1), true), (c(2), false)]), Some(vec![c(1)]));
        // a continuation report without a frame start is ignored
        assert_eq!(f.report(0, &[(c(5), true)]), None);
    }
}
