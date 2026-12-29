//! XInput2 smooth scrolling on X11 (x11rb, continuous pixel wheel and
//! touchpad). Master pointers' scroll valuators give fractional deltas;
//! one increment is one wheel notch (48 points, as the core buttons 4–7).
//! Emulated wheel buttons (XIPointerEmulated) are dropped so a smooth device
//! never scrolls twice; plain wheels keep sending real buttons 4–7.
use std::collections::HashMap;
use x11rb::protocol::xinput::{self, ConnectionExt as _, DeviceClassData, Fp3232, ScrollType, XIEventMask};
use x11rb::rust_connection::RustConnection;

/// Points per scroll increment (one wheel notch: three 16-point lines, as on GTK).
pub(crate) const NOTCH: f64 = 48.;

#[derive(Clone, Copy, Debug, PartialEq)]
struct Axis {
    vertical: bool,
    increment: f64,
    last: Option<f64>,
}

#[derive(Default, Debug)]
pub(crate) struct Scroll {
    /// (master device, valuator number) → axis
    axes: HashMap<(u16, u16), Axis>,
}

pub(crate) fn fp3232(v: Fp3232) -> f64 {
    v.integral as f64 + v.frac as f64 / 4_294_967_296.
}

/// The `axisvalues` of an XI2 device event paired with their valuator numbers (set bits of `mask`, in order).
fn valuators<'a>(mask: &'a [u32], values: &'a [Fp3232]) -> impl Iterator<Item = (u16, f64)> + 'a {
    mask.iter()
        .enumerate()
        .flat_map(|(w, bits)| (0..32).filter(move |b| bits & (1 << b) != 0).map(move |b| (w * 32 + b) as u16))
        .zip(values.iter().map(|v| fp3232(*v)))
}

impl Scroll {
    /// XI 2.1+ (scroll classes) and the master pointers' scroll valuators; selects the XI2 pointer
    /// events on `window`. None: no XInput2 (the core events stay in charge).
    pub(crate) fn enable(conn: &RustConnection, window: u32) -> Option<Self> {
        let v = conn.xinput_xi_query_version(2, 2).ok()?.reply().ok()?;
        if (v.major_version, v.minor_version) < (2, 1) {
            return None;
        }
        let mut s = Scroll::default();
        s.load(conn);
        let mask = XIEventMask::MOTION | XIEventMask::BUTTON_PRESS | XIEventMask::BUTTON_RELEASE | XIEventMask::DEVICE_CHANGED;
        conn.xinput_xi_select_events(window, &[xinput::EventMask { deviceid: xinput::Device::ALL_MASTER.into(), mask: vec![mask] }])
            .ok()?
            .check()
            .ok()?;
        Some(s)
    }
    /// (Re)reads the scroll classes (at start and on XI_DeviceChanged: the master took another slave's classes).
    pub(crate) fn load(&mut self, conn: &RustConnection) {
        self.axes.clear();
        let Some(reply) = conn.xinput_xi_query_device(xinput::Device::ALL_MASTER).ok().and_then(|c| c.reply().ok()) else {
            return;
        };
        for d in reply.infos {
            for c in d.classes {
                if let DeviceClassData::Scroll(sc) = c.data {
                    self.add(d.deviceid, sc.number, sc.scroll_type == ScrollType::VERTICAL, fp3232(sc.increment));
                }
            }
        }
    }
    pub(crate) fn add(&mut self, device: u16, number: u16, vertical: bool, increment: f64) {
        if increment != 0. && increment.is_finite() {
            self.axes.insert((device, number), Axis { vertical, increment, last: None });
        }
    }
    pub(crate) fn smooth(&self, device: u16) -> bool {
        self.axes.keys().any(|(d, _)| *d == device)
    }
    /// The pointer re-entered: the next valuator value is a new origin, not a delta.
    pub(crate) fn reset(&mut self) {
        for a in self.axes.values_mut() {
            a.last = None;
        }
    }
    /// An XI_Motion's scroll deltas in points (dx, dy).
    pub(crate) fn motion(&mut self, device: u16, mask: &[u32], values: &[Fp3232]) -> (f64, f64) {
        let (mut dx, mut dy) = (0., 0.);
        for (n, v) in valuators(mask, values) {
            let Some(a) = self.axes.get_mut(&(device, n)) else { continue };
            if let Some(last) = a.last.replace(v) {
                let d = (v - last) / a.increment * NOTCH;
                if a.vertical {
                    dy += d;
                } else {
                    dx += d;
                }
            }
        }
        (dx, dy)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fp(v: f64) -> Fp3232 {
        let i = v.floor();
        Fp3232 { integral: i as i32, frac: ((v - i) * 4_294_967_296.) as u32 }
    }

    #[test]
    fn scroll_valuators_turn_into_point_deltas() {
        let mut s = Scroll::default();
        // A touchpad: valuator 2 horizontal, 3 vertical, increment 15 (libinput's default).
        s.add(2, 2, false, 15.);
        s.add(2, 3, true, 15.);
        assert!(s.smooth(2) && !s.smooth(3));
        // Valuators 0, 1 (x, y) and 3; the first value is an origin.
        let mask = [0b1011];
        assert_eq!(s.motion(2, &mask, &[fp(10.), fp(20.), fp(100.)]), (0., 0.));
        assert_eq!(s.motion(2, &mask, &[fp(11.), fp(21.), fp(107.5)]), (0., 24.));
        // Both scroll axes, fractional.
        let (dx, dy) = s.motion(2, &[0b1100], &[fp(30.), fp(92.5)]);
        assert_eq!(dx, 0., "first horizontal value is an origin");
        assert!((dy + 48.).abs() < 1e-6, "{dy}");
        let (dx, _) = s.motion(2, &[0b0100], &[fp(33.75)]);
        assert!((dx - 12.).abs() < 1e-6, "{dx}");
        // Another device's valuators are not ours; a re-entry forgets the origins.
        assert_eq!(s.motion(5, &[0b1000], &[fp(1.)]), (0., 0.));
        s.reset();
        assert_eq!(s.motion(2, &[0b1000], &[fp(500.)]), (0., 0.));
        assert_eq!(fp3232(Fp3232 { integral: -2, frac: 1 << 31 }), -1.5);
        // Valuator numbers past the first mask word.
        let v: Vec<_> = valuators(&[0, 1], &[fp(4.)]).collect();
        assert_eq!(v, vec![(32, 4.)]);
    }
}
