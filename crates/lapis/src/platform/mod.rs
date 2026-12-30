//! Platform layer: real windows and presentation. macOS and iOS use lapis-host's apple_window, Linux its Wayland / X11 kernel,
//! Windows its Win32 kernel, Android its SurfaceView kernel;
//! linux.rs / windows.rs / android.rs each add the presentation control word and Vulkan handles, and CPU present shares present.rs.
//!
//! A vsync clock opens a window; `LITH_UI_WINDOW=0` selects offscreen (tests and tools). Stepping mode (trace and golden tests) never opens one. When no window can be opened, open_window in lib.rs says why;
//! the renderer is independent of the window: without one the same renderer draws into an offscreen target.

#[cfg(target_vendor = "apple")]
pub mod text;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod windows;
#[cfg(target_os = "android")]
mod android;
#[cfg(any(target_os = "linux", windows, target_os = "android"))]
mod present;

#[cfg(target_os = "macos")]
pub use lapis_host::apple_window::a11y_selftest;
#[cfg(target_vendor = "apple")]
pub use lapis_host::apple_window::Window;
#[cfg(all(lapis_vulkan, target_os = "linux"))]
pub use linux::Layer;
#[cfg(target_os = "linux")]
pub use linux::Window;
#[cfg(all(lapis_vulkan, windows))]
pub use windows::Layer;
#[cfg(windows)]
pub use windows::Window;
#[cfg(all(lapis_vulkan, target_os = "android"))]
pub use android::Layer;
#[cfg(target_os = "android")]
pub use android::Window;

#[cfg(any(target_os = "linux", windows, target_os = "android"))]
impl Window {
    #[cfg(not(target_os = "android"))]
    fn active_control() -> Result<lapis_gpu::surface::SurfaceControl, &'static str> {
        let control = lapis_gpu::surface::SurfaceControl::new();
        control.attach();
        control.set_phase(lapis_gpu::surface::Phase::Active).map_err(|_| "surface control")?;
        Ok(control)
    }

    pub fn scale(&self) -> f64 {
        self.inner.scale()
    }
    pub fn fps(&self) -> f64 {
        self.inner.fps()
    }
    pub fn visible(&self) -> bool {
        self.inner.visible()
    }
    #[cfg(target_os = "linux")]
    pub fn take_exposed(&self) -> bool {
        self.inner.take_exposed()
    }
    pub fn wait_vsync(&self, limit: Option<std::time::Duration>) -> (f64, bool) {
        self.inner.wait_vsync(limit)
    }
    #[cfg(target_os = "linux")]
    pub fn wake_vsync(&self) {
        self.inner.wake_vsync()
    }
    #[cfg(target_os = "linux")]
    pub fn vsync_wake_seq(&self) -> u64 {
        self.inner.vsync_wake_seq()
    }
    #[cfg(target_os = "linux")]
    pub fn try_pause_vsync(&self, expected_seq: u64) -> lapis_host::PauseResult {
        self.inner.try_pause_vsync(expected_seq)
    }
    /// These clocks tick at the display rate and cannot pause: idle frames are suppressed, never extra.
    #[cfg(not(target_os = "linux"))]
    pub fn wake_vsync(&self) {}
    #[cfg(not(target_os = "linux"))]
    pub fn vsync_wake_seq(&self) -> u64 {
        0
    }
    #[cfg(not(target_os = "linux"))]
    pub fn try_pause_vsync(&self, _expected_seq: u64) -> lapis_host::PauseResult {
        lapis_host::PauseResult::Unsupported
    }
    pub fn take_vsync_tick(&self) -> bool {
        true
    }
    #[cfg_attr(not(feature = "rt"), allow(dead_code))]
    pub fn set_cursor(&self, kind: u32) {
        self.inner.set_cursor(kind)
    }
    /// The main thread wants the native surface back and has not been acknowledged: that generation's number.
    #[cfg(lapis_vulkan)]
    pub fn surface_wanted_back(&self) -> Option<u64> {
        let s = self.control().load();
        (s.phase == lapis_gpu::surface::Phase::Invalidating).then_some(s.epoch)
    }
    #[cfg(lapis_vulkan)]
    pub fn ack_drained(&self, epoch: u64) {
        self.control().ack_drained(epoch);
    }
    pub fn present(&self, px: &[u32], w: i32, h: i32) -> bool {
        self.control().load().admits_gpu() && w > 0 && h > 0
            && (w as usize).checked_mul(h as usize).is_some_and(|n| n <= px.len())
            && self.present_pixels(px, w, h)
    }
    /// T0 must stop using the surface before the native window is destroyed.
    pub fn invalidate(&self) {
        self.control().invalidate();
    }
    /// Called after the compositor has joined.
    pub fn close(&self) {
        self.invalidate();
        self.control().destroy();
        self.inner.close();
        self.release_buffers();
    }
}

/// Test only: take the events accumulated in the platform input queue (kind, id, seq, a, b) (when no compositor drains them).
#[cfg(target_os = "macos")]
pub fn take_inputs() -> Vec<(u32, u64, u32, f64, f64)> {
    drain_inputs().into_iter().map(|e| (e.kind, e.id, e.seq, e.a, e.b)).collect()
}

/// Check what was presented (tests; screenshots need screen recording permission): with LITH_UI_PRESENT_DUMP=<path>, the pixels of the window's frame number LITH_UI_PRESENT_DUMP_FRAME (default 30) are
/// written as PPM (P6, RGB, premultiplied, alpha not divided out). The Metal backend reads that frame back from the drawable; for the CPU backend it is the frame buffer.
/// Returns the number of the frame to write (from 1) and the path.
pub fn present_dump() -> Option<(u32, String)> {
    let path = std::env::var("LITH_UI_PRESENT_DUMP").ok().filter(|p| !p.is_empty())?;
    let at = std::env::var("LITH_UI_PRESENT_DUMP_FRAME")
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(30);
    Some((at, path))
}

/// Write premultiplied RGBA8 (R G B A in memory) as PPM.
pub fn write_ppm(path: &str, px: &[u32], w: i32, h: i32) -> std::io::Result<()> {
    let mut out = format!("P6\n{w} {h}\n255\n").into_bytes();
    out.reserve((w as usize) * (h as usize) * 3);
    for &v in px.iter().take((w as usize) * (h as usize)) {
        out.extend_from_slice(&[(v & 255) as u8, ((v >> 8) & 255) as u8, ((v >> 16) & 255) as u8]);
    }
    std::fs::write(path, out)
}

// ───────── Input ─────────

use lapis_host::input::drain_inputs;
pub(crate) use lapis_host::input::push_input;

/// T0 is the sole producer of UI events. Preserve the native clock even when
/// a display tick contains several historical samples from the same contact.
pub fn drain_input(comp: &mut crate::compositor::Comp) {
    use crate::{probe::cold, wire::{Input, InputKind, PointerFlag, PointerPhase}};
    use lapis_host::{IN_CANCEL, IN_DOWN, IN_MOVE, IN_UP, IN_WHEEL};
    for e in drain_inputs() {
        #[cfg(feature = "os-tester")]
        let _route = crate::telemetry::route(e.input_seq);
        let mut id = e.id;
        let mut frame = 0;
        if let Some(p) = comp.probe.as_deref().filter(|_| e.kind == lapis_host::IN_KEYDOWN || e.kind == lapis_host::IN_KEYUP) {
            cold(|| p.key(e.kind, e.id, e.seq));
        }
        let phase = match e.kind {
            IN_DOWN => PointerPhase::Down,
            IN_MOVE => PointerPhase::Move,
            IN_UP => PointerPhase::Up,
            IN_CANCEL => PointerPhase::Cancel,
            _ => 0,
        };
        if phase != 0 && (e.pointer.is_some() || id == 0) && comp.probe.as_deref().is_some_and(|p| cold(|| p.pointer(phase, e.a, e.b))) {
            if e.pointer.is_none() { comp.pointer = (e.a, e.b); }
            comp.dirty = true;
            continue;
        }
        if let Some(p) = e.pointer {
            // Only a finger is a touch-scroll candidate; a pen or an indirect pointer drags like a mouse.
            let touch = if p.device == lapis_host::input::DEVICE_DIRECT { PointerFlag::Touch } else { 0 };
            comp.touch_sample(&Input {
                kind: InputKind::Pointer,
                id: p.pointer_id,
                phase: phase | touch,
                press: p.press_seq,
                time: p.timestamp_ns as f64 / 1e6,
                dx: e.a, dy: e.b,
            }, p.is_primary(), crate::wire::PointerDetail {
                pressure: p.pressure, radius: p.radius_pt, buttons: p.buttons, modifiers: p.modifiers,
                pointer: p.pointer_id, device: p.device.into(),
            });
            continue;
        }
        if let Some(g) = e.gesture {
            // A T0 pinch binding under the pointer takes the stream (0 UI round trips); otherwise the UI's
            // recognizers get it as gesture rows (frame = kind | phase << 8, a = delta), after a move to its position.
            let (x, y) = (f64::from(g.x_pt), f64::from(g.y_pt));
            comp.pointer = (x, y);
            if comp.trackpad_gesture(g.kind.into(), g.phase.into(), g.delta.into(), x, y) { continue; }
            comp.side.emit(IN_MOVE, 0, 0, e.seq, x, y);
            comp.side.emit(lapis_host::input::IN_GESTURE, 0, u32::from(g.kind) | u32::from(g.phase) << 8, e.seq, g.delta.into(), 0.0);
            continue;
        }
        if let Some(w) = e.wheel {
            comp.pointer = (w.x, w.y);
            let zoom_mod = (e.seq & 0x0a) != 0;
            let target = if zoom_mod {
                Some(0)
            } else {
                match comp.native_wheel(w.x, w.y, e.a, e.b, w.phase) {
                    crate::compositor::WheelDisposition::ForwardToUi(t) => Some(t),
                    crate::compositor::WheelDisposition::Consumed => None,
                }
            };
            let Some(target) = target else { continue };
            comp.side.emit(IN_MOVE, 0, 0, e.seq, w.x, w.y);
            id = target;
            frame = (w.phase & 0xff) | if w.precise { 0x100 } else { 0 };
        } else if phase != 0 && id == 0 {
            comp.pointer = (e.a, e.b);
            if phase == PointerPhase::Down {
                comp.press = comp.press.wrapping_add(1);
                frame = comp.press;
                comp.side.emit(IN_DOWN, 0, frame, e.seq, e.a, e.b);
            }
            comp.pointer_input(&Input { kind: InputKind::Pointer, id: 0, phase,
                press: comp.press, time: comp.now, dx: e.a, dy: e.b });
            if phase == PointerPhase::Down { continue; }
            // The UI cancels the press it names.
            if phase == PointerPhase::Cancel { frame = comp.press; }
        } else if e.kind == IN_WHEEL {
            let (x, y) = comp.pointer;
            id = if x >= 0.0 && y >= 0.0 {
                let low = comp.wheel_at(x, y, e.a, e.b);
                comp.node_handle(low)
            } else { 0 };
        }
        comp.side.emit_wide(e.kind, id as u32, (id >> 32) as u32, frame, e.seq, e.a, e.b);
    }
}

#[cfg(all(test, target_os = "macos"))]
mod window_lifecycle_tests {
    #[test]
    fn rejects_open_off_main_thread() {
        let result = std::thread::spawn(|| {
            let _window = super::Window::open(32, 32, 0);
        })
        .join();
        let error = result.expect_err("AppKit window creation must reject a worker thread");
        assert_eq!(
            error
                .downcast_ref::<&str>()
                .copied()
                .or_else(|| error.downcast_ref::<String>().map(String::as_str)),
            Some("window lifecycle requires the main thread")
        );
    }
}
