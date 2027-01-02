//! Per-surface environment. Main is the sole publisher. T0 and T1 each
//! keep their last good copy when a concurrent publication defeats a read.
use crate::session::WindowHostEndpoint;
use std::{sync::OnceLock, time::Instant};

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub enum KeyboardMode {
    #[default]
    Hidden,
    Docked,
    Floating,
}

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct KeyboardTransition {
    pub transition_id: u64,
    pub start_ns: u64,
    pub start_bottom: f32,
    pub target_bottom: f32,
    pub duration_ms: f32,
    pub raw_curve: u32,
    pub mode: KeyboardMode,
    /// Intersection with the surface, [x, y, width, height] in points.
    pub occlusion_rect: [f32; 4],
}

#[derive(Clone, Copy, Default, Debug, PartialEq)]
pub struct MetricsSnapshot {
    pub seq: u64,
    pub width: f32,
    pub height: f32,
    pub scale: f32,
    pub max_fps: f32,
    /// Top, right, bottom, left, in points.
    pub safe_area: [f32; 4],
    pub text_scale: f32,
    pub dark: bool,
    pub high_contrast: bool,
    pub reduce_motion: bool,
    pub foreground: bool,
    /// 0 fine, 1 coarse, 2 none. Hover is independent of precision.
    pub primary_pointer: u8,
    pub can_hover: bool,
    /// 0 normal, 1 maximized, 2 minimized, 3 fullscreen.
    pub window_state: u8,
    pub title_bar_left: f32,
    pub title_bar_height: f32,
    pub keyboard: KeyboardTransition,
}

fn now_ns() -> u64 {
    static ORIGIN: OnceLock<Instant> = OnceLock::new();
    ORIGIN.get_or_init(Instant::now).elapsed().as_nanos() as u64
}

impl KeyboardTransition {
    pub fn current_bottom(&self) -> f32 {
        self.value_at(now_ns())
    }

    pub fn active(&self) -> bool {
        self.animating(now_ns())
    }

    fn animating(&self, now: u64) -> bool {
        self.start_bottom != self.target_bottom
            && now.saturating_sub(self.start_ns) < (self.duration_ms * 1e6) as u64
    }

    pub fn value_at(&self, now: u64) -> f32 {
        if !self.animating(now) {
            return self.target_bottom;
        }
        let t = now.saturating_sub(self.start_ns) as f64 / (self.duration_ms as f64 * 1e6);
        if t <= 0.0 {
            return self.start_bottom;
        }
        let progress = match self.raw_curve {
            0 => cubic(0.42, 0.58, t),
            1 => cubic(0.42, 1.0, t),
            2 => cubic(0.0, 0.58, t),
            3 => t,
            // UIKit does not specify a spring equation for curve 7.
            // Use critical damping until native measured geometry supersedes it.
            _ => 1.0 - (-7.4 * t).exp() * (1.0 + 7.4 * t),
        };
        self.start_bottom + (self.target_bottom - self.start_bottom) * progress as f32
    }
}

fn cubic(x1: f64, x2: f64, t: f64) -> f64 {
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..24 {
        let s = (lo + hi) / 2.0;
        let x = 3.0 * s * (1.0 - s) * (x1 * (1.0 - s) + x2 * s) + s * s * s;
        if x < t {
            lo = s;
        } else {
            hi = s;
        }
    }
    let s = (lo + hi) / 2.0;
    s * s * (3.0 - 2.0 * s)
}

struct Raw {
    seq: u64,
    words: [u32; 26],
}

#[path = "metrics_cell.rs"]
mod cell;
pub(crate) use cell::Store;

const KEYBOARD_V1: u32 = 1;
impl WindowHostEndpoint {
    pub fn metrics(&self) -> Option<MetricsSnapshot> {
        let raw = self.metrics.read()?;
        let w = raw.words;
        if w[14] != KEYBOARD_V1 {
            return None;
        }
        let f = f32::from_bits;
        let pair = |i: usize| u64::from(w[i]) | (u64::from(w[i + 1]) << 32);
        Some(MetricsSnapshot {
            seq: raw.seq,
            width: f(w[0]),
            height: f(w[1]),
            scale: f(w[2]),
            max_fps: f(w[3]),
            safe_area: [f(w[4]), f(w[5]), f(w[6]), f(w[7])],
            foreground: w[10] & (1 << 8) != 0,
            dark: w[10] & (1 << 16) != 0,
            high_contrast: w[10] & (1 << 24) != 0,
            reduce_motion: w[10] & (1 << 25) != 0,
            primary_pointer: ((w[10] >> 26) & 3) as u8,
            can_hover: w[10] & (1 << 28) != 0,
            window_state: ((w[10] >> 29) & 3) as u8,
            text_scale: f(w[11]),
            title_bar_left: f(w[12]),
            title_bar_height: f(w[13]),
            keyboard: KeyboardTransition {
                target_bottom: f(w[8]),
                duration_ms: f(w[9]),
                transition_id: pair(15),
                start_ns: pair(17),
                start_bottom: f(w[19]),
                raw_curve: w[20],
                mode: match w[21] {
                    1 => KeyboardMode::Docked,
                    2 => KeyboardMode::Floating,
                    _ => KeyboardMode::Hidden,
                },
                occlusion_rect: [f(w[22]), f(w[23]), f(w[24]), f(w[25])],
            },
        })
    }

    // Main only (Linux: under the lock of linux::scheme). No native callback can re-enter during the sequence write.
    fn publish(&self, m: MetricsSnapshot) {
        let k = m.keyboard;
        let meta = (k.raw_curve & 255)
            | ((m.foreground as u32) << 8)
            | ((m.dark as u32) << 16)
            | ((m.high_contrast as u32) << 24)
            | ((m.reduce_motion as u32) << 25)
            | (u32::from(m.primary_pointer.min(2)) << 26)
            | ((m.can_hover as u32) << 28)
            | (u32::from(m.window_state.min(3)) << 29);
        let [t, r, b, l] = m.safe_area.map(f32::to_bits);
        let [x, y, w, h] = k.occlusion_rect.map(f32::to_bits);
        let words: [u32; 26] = [
            m.width.to_bits(),
            m.height.to_bits(),
            m.scale.to_bits(),
            m.max_fps.to_bits(),
            t,
            r,
            b,
            l,
            k.target_bottom.to_bits(),
            k.duration_ms.to_bits(),
            meta,
            m.text_scale.to_bits(),
            m.title_bar_left.to_bits(),
            m.title_bar_height.to_bits(),
            KEYBOARD_V1,
            k.transition_id as u32,
            (k.transition_id >> 32) as u32,
            k.start_ns as u32,
            (k.start_ns >> 32) as u32,
            k.start_bottom.to_bits(),
            k.raw_curve,
            k.mode as u32,
            x,
            y,
            w,
            h,
        ];
        self.metrics.write(&words)
    }
}

#[repr(C)]
#[derive(Default)]
pub(crate) struct View {
    pub(crate) width: f32,
    pub(crate) height: f32,
    pub(crate) scale: f32,
    pub(crate) fps: f32,
    pub(crate) safe: [f32; 4],
    pub(crate) text_scale: f32,
    pub(crate) dark: bool,
    pub(crate) high_contrast: bool,
    pub(crate) reduce_motion: bool,
    pub(crate) foreground: bool,
    pub(crate) keyboard_guide: [f32; 4],
    pub(crate) sample_guide: bool,
    pub(crate) primary_pointer: u8,
    pub(crate) can_hover: bool,
    pub(crate) window_state: u8,
    pub(crate) title_bar_left: f32,
    pub(crate) title_bar_height: f32,
}

/// Kernels written in Rust (Linux, Windows, Android) publish through the same validation.
#[cfg(any(target_os = "linux", windows, target_os = "android"))]
pub(crate) fn publish_view(session: &WindowHostEndpoint, v: View) {
    // The reference outlives the call and no C code retains it.
    unsafe { lith_metrics_view(session, v) }
}

/// The desktop changed between light and dark; everything else of the window stays.
#[cfg(target_os = "linux")]
pub(crate) fn publish_dark(session: &WindowHostEndpoint, dark: bool) {
    if let Some(m) = session.metrics() { session.publish(MetricsSnapshot { dark, ..m }); }
}

// The session pointers are retained by LithCtx or LithMacView on Main.
#[no_mangle]
unsafe extern "C" fn lith_metrics_view(session: *const WindowHostEndpoint, v: View) {
    let Some(session) = session.as_ref() else {
        return;
    };
    if [v.width, v.height, v.scale, v.fps, v.text_scale]
        .iter()
        .any(|n| !n.is_finite() || *n <= 0.0)
        || v.safe.iter().any(|n| !n.is_finite() || *n < 0.0)
        || [v.title_bar_left, v.title_bar_height].iter().any(|n| !n.is_finite() || *n < 0.0)
    {
        return;
    }
    let old = session.metrics().unwrap_or_default();
    let mut m = MetricsSnapshot {
        width: v.width,
        height: v.height,
        scale: v.scale,
        max_fps: v.fps,
        safe_area: v.safe,
        text_scale: v.text_scale,
        dark: v.dark,
        high_contrast: v.high_contrast,
        reduce_motion: v.reduce_motion,
        foreground: v.foreground,
        primary_pointer: v.primary_pointer.min(2),
        can_hover: v.can_hover,
        window_state: v.window_state.min(3),
        title_bar_left: v.title_bar_left,
        title_bar_height: v.title_bar_height,
        ..old
    };
    if v.sample_guide {
        let frame = KeyboardFrame {
            begin: [0., 0., v.width, v.height],
            end: v.keyboard_guide,
            duration_ms: 0.,
            curve: 3,
        };
        if let Some(sample) = m.retarget(frame, now_ns()) {
            // A model-frame observation matching the predicted destination
            // must not truncate an in-flight UIKit animation.
            if sample.occlusion_rect != m.keyboard.occlusion_rect || sample.mode != m.keyboard.mode
            {
                m.keyboard = sample;
            }
        }
    }
    if m.reduce_motion {
        m.keyboard.duration_ms = 0.0;
    }
    if m != old {
        session.publish(m);
        if (m.width, m.height, m.scale) != (old.width, old.height, old.scale) {
            session.size_published(session.metrics().map_or(0, |m| m.seq));
        } else {
            // The owner of a window wakes for a size itself, once it knows whether it waits for the picture.
            session.wake();
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy)]
struct KeyboardFrame {
    begin: [f32; 4],
    end: [f32; 4],
    duration_ms: f32,
    curve: u32,
}

impl MetricsSnapshot {
    fn retarget(&self, frame: KeyboardFrame, now: u64) -> Option<KeyboardTransition> {
        let [x, y, w, h] = frame.end;
        if frame.begin == [0.0; 4]
            || !frame.duration_ms.is_finite()
            || frame.begin.iter().chain(&frame.end).any(|n| !n.is_finite())
            // Ignore malformed whole-view frames. A keyboard taller than
            // a short split-screen view can still overlap only its lower part.
            || (h > self.height && y <= 0. && y + h >= self.height)
        {
            return None;
        }
        let left = x.max(0.0);
        let top = y.max(0.0);
        let right = (x + w).min(self.width);
        let bottom = (y + h).min(self.height);
        let (mode, rect) = if right <= left || bottom <= top {
            (KeyboardMode::Hidden, [0.0; 4])
        } else {
            let docked = bottom >= self.height - 1.0 && right - left >= self.width * 0.9;
            (
                if docked {
                    KeyboardMode::Docked
                } else {
                    KeyboardMode::Floating
                },
                [left, top, right - left, bottom - top],
            )
        };
        Some(KeyboardTransition {
            transition_id: self.keyboard.transition_id.wrapping_add(1),
            start_ns: now,
            start_bottom: self.keyboard.value_at(now),
            target_bottom: if mode == KeyboardMode::Docked {
                rect[3]
            } else {
                0.0
            },
            duration_ms: if self.reduce_motion {
                0.0
            } else {
                frame.duration_ms.clamp(0.0, 2000.0)
            },
            raw_curve: frame.curve,
            mode,
            occlusion_rect: rect,
        })
    }
}

#[no_mangle]
unsafe extern "C" fn lith_metrics_keyboard(session: *const WindowHostEndpoint, frame: KeyboardFrame) {
    let Some(session) = session.as_ref() else {
        return;
    };
    let Some(old) = session.metrics() else { return };
    if let Some(keyboard) = old.retarget(frame, now_ns()) {
        session.publish(MetricsSnapshot { keyboard, ..old });
    }
}

/// The Android kernel's WindowInsetsAnimation frames (points, surface-local).
#[cfg(any(target_os = "android", windows))]
pub(crate) fn publish_keyboard(session: &WindowHostEndpoint, begin: [f32; 4], end: [f32; 4], duration_ms: f32) {
    // Curve 3 = linear: WindowInsetsAnimation reports each interpolated
    // frame, so the kernel retargets per frame instead of predicting a curve.
    let frame = KeyboardFrame { begin, end, duration_ms, curve: 3 };
    // The reference outlives the call and no C code retains it.
    unsafe { lith_metrics_keyboard(session, frame) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Barrier};

    #[test]
    fn whole_snapshots_across_concurrent_publications() {
        let session = Arc::new(WindowHostEndpoint::default());
        let barrier = Arc::new(Barrier::new(3));
        let snapshot = |n: u64| {
            let key = n.wrapping_mul(0x9e3779b97f4a7c15);
            let v = (key as u32) as f32;
            MetricsSnapshot {
                seq: n * 2,
                width: v,
                height: v / 2.0,
                max_fps: 90.0,
                scale: 2.0,
                text_scale: 1.25,
                safe_area: [v, 3.0, -v, 5.0],
                foreground: n & 1 != 0,
                dark: n & 2 != 0,
                high_contrast: n & 4 != 0,
                reduce_motion: n & 8 != 0,
                primary_pointer: (n % 3) as u8,
                can_hover: n & 16 != 0,
                window_state: (n % 4) as u8,
                title_bar_left: v / 4.0,
                title_bar_height: 28.0,
                keyboard: KeyboardTransition {
                    transition_id: key,
                    start_ns: key.rotate_left(32),
                    start_bottom: v,
                    target_bottom: -v,
                    duration_ms: 250.0,
                    raw_curve: key as u32,
                    mode: KeyboardMode::Docked,
                    occlusion_rect: [v; 4],
                },
            }
        };
        assert_eq!(session.metrics(), None);
        let readers = [0, 1].map(|_| {
            let s = session.clone();
            let b = barrier.clone();
            std::thread::spawn(move || {
                b.wait();
                loop {
                    if let Some(m) = s.metrics() {
                        assert_eq!(m, snapshot(m.seq / 2));
                        if m.seq == 100_000 {
                            break;
                        }
                    }
                }
            })
        });
        barrier.wait();
        for n in 1..=50_000 {
            session.publish(snapshot(n));
        }
        for r in readers {
            r.join().unwrap();
        }
    }

    #[test]
    fn safe_area_only_and_interactive_guide_are_published_per_session() {
        let session = WindowHostEndpoint::default();
        let other = WindowHostEndpoint::default();
        let publish = |bottom: f32, guide: [f32; 4]| unsafe {
            lith_metrics_view(
                &session,
                View {
                    width: 390.,
                    height: 844.,
                    scale: 3.,
                    fps: 60.,
                    safe: [59., 0., bottom, 0.],
                    text_scale: 1.,
                    dark: true,
                    high_contrast: false,
                    reduce_motion: false,
                    foreground: true,
                    keyboard_guide: guide,
                    sample_guide: true,
                    primary_pointer: 1,
                    can_hover: false,
                    window_state: 0,
                    title_bar_left: 0.,
                    title_bar_height: 0.,
                },
            );
        };
        publish(0., [0.; 4]);
        publish(34., [0.; 4]);
        let before = session.metrics().unwrap();
        assert_eq!(before.seq, 4);
        assert_eq!(before.safe_area, [59., 0., 34., 0.]);
        publish(34., [0.; 4]);
        assert_eq!(session.metrics(), Some(before));
        let frame = KeyboardFrame {
            begin: [0., 844., 390., 336.],
            end: [0., 508., 390., 336.],
            duration_ms: 250.,
            curve: 7,
        };
        unsafe {
            lith_metrics_keyboard(&session, frame);
        }
        publish(34., frame.end);
        let prediction = session.metrics().unwrap().keyboard;
        assert_eq!(prediction.duration_ms, 250.);
        publish(34., [0., 644., 390., 200.]);
        let sample = session.metrics().unwrap().keyboard;
        assert_eq!(sample.current_bottom(), 200.);
        assert_eq!(sample.transition_id, prediction.transition_id + 1);
        assert_eq!(other.metrics(), None);
    }

    /// A window at rest stays at rest: only what changed wakes, and only once.
    #[test]
    fn a_change_without_a_new_size_asks_for_one_frame() {
        let session = WindowHostEndpoint::default();
        let asks = |window_state| {
            unsafe { lith_metrics_view(&session, View { width: 390., height: 844., scale: 3., fps: 60., text_scale: 1., window_state, ..Default::default() }) };
            session.take_frame_request()
        };
        asks(0);
        assert_eq!([0, 1, 1, 1, 2, 2, 0, 0].map(asks), [false, true, false, false, true, false, true, false]);
    }

    #[test]
    fn keyboard_filtering_and_curve() {
        let mut m = MetricsSnapshot {
            width: 390.0,
            height: 844.0,
            ..Default::default()
        };
        let dock = KeyboardFrame {
            begin: [0.0, 844.0, 390.0, 336.0],
            end: [0.0, 508.0, 390.0, 336.0],
            duration_ms: 250.0,
            curve: 7,
        };
        let hide = KeyboardFrame {
            end: dock.begin,
            ..dock
        };
        assert_eq!(
            m.retarget(
                KeyboardFrame {
                    begin: [0.0; 4],
                    ..dock
                },
                0
            ),
            None
        );
        assert_eq!(
            m.retarget(
                KeyboardFrame {
                    end: [0.0, -10.0, 390.0, 900.0],
                    ..dock
                },
                0
            ),
            None
        );
        let short = MetricsSnapshot { height: 220., ..m };
        let clipped = short.retarget(KeyboardFrame {
            end: [-30., 100., 600., 336.], ..dock
        }, 0).unwrap();
        assert_eq!(clipped.target_bottom, 120.);
        let k = m.retarget(dock, 0).unwrap();
        assert_eq!(
            (k.target_bottom, k.duration_ms, k.raw_curve),
            (336.0, 250.0, 7)
        );
        assert_eq!(k.value_at(0), 0.0);
        assert!(k.animating(100_000_000));
        let mid = k.value_at(125_000_000);
        assert!(mid > 168.0 && mid < 336.0);
        assert_eq!(k.value_at(250_000_000), 336.0);
        assert!(!k.animating(250_000_000));
        m.keyboard = k;
        let reverse = m
            .retarget(KeyboardFrame { curve: 0, ..hide }, 125_000_000)
            .unwrap();
        assert_eq!(reverse.value_at(125_000_000), mid);
        assert!((reverse.value_at(250_000_000) - mid / 2.0).abs() < 0.01);
        assert_eq!(reverse.target_bottom, 0.0);
        assert_eq!(reverse.mode, KeyboardMode::Hidden);
        let floating = MetricsSnapshot {
            width: 1024.,
            height: 1366.,
            ..m
        }
        .retarget(
            KeyboardFrame {
                end: [100., 300., 320., 250.],
                ..dock
            },
            0,
        )
        .unwrap();
        assert_eq!(floating.mode, KeyboardMode::Floating);
        assert_eq!(floating.target_bottom, 0.0);
        assert_eq!(floating.occlusion_rect, [100., 300., 320., 250.]);
        let split = m
            .retarget(
                KeyboardFrame {
                    end: [-120., 508., 920., 420.],
                    ..dock
                },
                0,
            )
            .unwrap();
        assert_eq!(split.occlusion_rect, [0., 508., 390., 336.]);
        m.reduce_motion = true;
        assert_eq!(m.retarget(hide, 0).unwrap().duration_ms, 0.0);
    }
}
