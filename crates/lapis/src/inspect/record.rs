//! Inspected programs only. What the host-side flight recorder asks of T0 besides a screenshot: is a finite
//! animation still running, what was the last applied scene commit, and how slow was the slowest frame since the last
//! question. Three numbers, no buffers: the ring, the frames and the trace live in the `lith dev` gateway.
use lith_inspector::Value;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use parking_lot::Mutex;
use std::time::Instant;

/// Samples kept between two looks of the host (a human can move a mouse for a long time before the host asks again).
const REAL_CAP: usize = 256;

#[derive(Default)]
pub(crate) struct Record {
    motion: AtomicBool,
    seq: AtomicU64,
    slow_us: AtomicU64,
    /// Pointer samples the platform delivered (a person's mouse or finger): (PointerPhase, x, y, when).
    real: Mutex<Vec<(u32, f64, f64, Instant)>>,
    /// Key events the platform delivered: (kind 20 down / 21 up, key id, mods | routing flags, when).
    keys: Mutex<Vec<(u32, u64, u32, Instant)>>,
}

impl Record {
    /// T0, once per frame: a finite animation, transition, exit or scroll inertia is in flight (infinite loops are not motion).
    pub(crate) fn set_motion(&self, on: bool) {
        self.motion.store(on, Ordering::Relaxed);
    }
    /// T0, after a frame was presented: the scene commit it showed.
    pub(crate) fn set_seq(&self, seq: u64) {
        self.seq.store(seq, Ordering::Relaxed);
    }
    /// T0, after a frame: its time in microseconds. The slowest one since the last `status` is kept.
    pub(crate) fn frame_time(&self, us: f64) {
        self.slow_us.fetch_max(us.max(0.) as u64, Ordering::Relaxed);
    }
    /// T0, a platform pointer sample inside the window. Runs of moves collapse to the latest one: the tape wants where the
    /// pointer went and every press and release, not the platform's sampling rate.
    pub(crate) fn push_real(&self, phase: u32, x: f64, y: f64) {
        let mut real = self.real.lock();
        if phase == crate::wire::PointerPhase::Move && real.last().is_some_and(|l| l.0 == phase) {
            real.pop();
        }
        if real.len() >= REAL_CAP {
            real.remove(0);
        }
        real.push((phase, x, y, Instant::now()));
    }
    /// T0, a platform key event on its way to T1 (`seq` is the modifiers plus the routing flags: platform-handled,
    /// composing, default-only). Every press and release is kept: the order of keys is the tape.
    pub(crate) fn push_key(&self, kind: u32, id: u64, flags: u32) {
        let mut keys = self.keys.lock();
        if keys.len() >= REAL_CAP {
            keys.remove(0);
        }
        keys.push((kind, id, flags, Instant::now()));
    }
    /// Like `take_real`: `[kind, id, flags, ageMs]`, oldest first.
    pub(crate) fn take_keys(&self) -> Value {
        let now = Instant::now();
        let list = std::mem::take(&mut *self.keys.lock());
        Value::Array(list.into_iter().map(|(k, id, f, at)| Value::Array(vec![
            Value::Uint(u64::from(k)), Value::Uint(id), Value::Uint(u64::from(f)), Value::Float(now.duration_since(at).as_secs_f64() * 1000.),
        ])).collect())
    }
    /// What the host has not seen yet, oldest first, as `[phase, x, y, ageMs]` (ages, not clock readings: the host may be
    /// another machine).
    pub(crate) fn take_real(&self) -> Value {
        let now = Instant::now();
        let list = std::mem::take(&mut *self.real.lock());
        Value::Array(list.into_iter().map(|(p, x, y, at)| Value::Array(vec![
            Value::Uint(u64::from(p)), Value::Float(x), Value::Float(y), Value::Float(now.duration_since(at).as_secs_f64() * 1000.),
        ])).collect())
    }
    /// `(motion, seq, slowUs)`; reading resets the slow-frame maximum so each client sees what happened since its last look.
    pub(crate) fn status(&self) -> (bool, u64, u64) {
        (self.motion.load(Ordering::Relaxed), self.seq.load(Ordering::Relaxed), self.slow_us.swap(0, Ordering::Relaxed))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn status_reports_the_slowest_frame_once() {
        let r = Record::default();
        assert_eq!(r.status(), (false, 0, 0));
        r.set_motion(true);
        r.set_seq(7);
        r.frame_time(900.);
        r.frame_time(41_000.5);
        r.frame_time(2_000.);
        assert_eq!(r.status(), (true, 7, 41_000));
        assert_eq!(r.status(), (true, 7, 0), "the maximum is per look");
        r.set_motion(false);
        assert!(!r.status().0);
    }
    #[test]
    fn key_events_keep_their_order_and_flags() {
        let r = Record::default();
        r.push_key(20, 'a' as u64, 0x100 | 1);
        r.push_key(21, 'a' as u64, 0);
        r.push_key(20, 0x110000, 0);
        let Value::Array(list) = r.take_keys() else { panic!("array") };
        assert_eq!(list.len(), 3);
        let Value::Array(first) = &list[0] else { panic!() };
        assert_eq!((&first[0], &first[1], &first[2]), (&Value::Uint(20), &Value::Uint('a' as u64), &Value::Uint(0x101)));
        let Value::Array(none) = r.take_keys() else { panic!() };
        assert!(none.is_empty(), "taken once");
    }
    #[test]
    fn real_pointer_samples_keep_presses_and_collapse_moves() {
        use crate::wire::PointerPhase::{Down, Move, Up};
        let r = Record::default();
        for (p, x) in [(Move, 1.), (Move, 2.), (Down, 2.), (Move, 3.), (Move, 4.), (Up, 4.)] {
            r.push_real(p, x, 0.);
        }
        let Value::Array(list) = r.take_real() else { panic!("array") };
        let phases: Vec<_> = list.iter().map(|v| match v { Value::Array(a) => a[0].clone(), _ => unreachable!() }).collect();
        assert_eq!(phases, vec![Value::Uint(2), Value::Uint(1), Value::Uint(2), Value::Uint(3)], "move, down, move, up");
        let Value::Array(second) = &list[2] else { panic!() };
        assert_eq!(second[1], Value::Float(4.), "the latest move of a run");
        let Value::Array(none) = r.take_real() else { panic!() };
        assert!(none.is_empty(), "taken once");
    }
}
