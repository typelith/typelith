//! The contract of `@lapisui/os-tester` (`#[cfg(feature = "os-tester")]`).
//! All Apple CoreGraphics / AppKit / Mach FFI lives strictly in `lapis-host`.

#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct OsWindowInfo {
    pub pid: u32,
    pub window_number: u32,
    /// Quartz global top-left screen coordinates of `LithMacView` origin (points).
    pub content_x: f64,
    pub content_y: f64,
    pub content_w: f64,
    pub content_h: f64,
    pub screen_h: f64,
    pub backing_scale: f64,
    pub visible: bool,
    pub target_fps: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct OsEventCounts {
    pub click: u64,
    pub wheel_discrete: u64,
    pub wheel_trackpad: u64,
    pub magnify: u64,
    pub key: u64,
    pub key_up: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct GpuCounters {
    pub drawable_attempts: u64,
    pub drawables_acquired: u64,
    pub frames_presented: u64,
    pub frames_dropped: u64,
    pub overflow_count: u64,
}

include!("os_tester_wire.gen.rs");

/// What a missing frame is explained by: ticks of the display link, GPU commands of window frames, the device and its last error.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PresentationFacts {
    pub ticks: u64,
    pub completed: u64,
    pub failed: u64,
    pub device: String,
    pub error: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct IngressRecord {
    pub session_id: u64,
    pub input_seq: u64,
    pub kind: u32,
    pub phase: u32,
    pub modifiers: u32,
    pub os_birth_ns: u64,
    pub os_recv_ns: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[repr(C)]
pub struct GpuFrameRecord {
    pub frame_id: u32,
    pub ticket: u64,
    pub drawable_start_ns: u64,
    pub drawable_end_ns: u64,
    pub submit_ns: u64,
    pub presented_ns: u64,
    pub dropped: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MouseAction {
    Move,
    Down,
    Up,
    Dragged,
}

#[cfg(not(target_os = "macos"))]
mod unsupported {
    use super::*;
    pub fn now_ns() -> u64 {
        0
    }

    pub fn process_cpu_ns() -> u64 {
        0
    }

    pub fn current_pid() -> u32 {
        std::process::id()
    }

    pub fn window_info(_session_id: u64) -> Option<OsWindowInfo> {
        None
    }

    pub fn set_window_occluded(_session_id: u64, _occluded: bool) -> Result<bool, String> {
        Err("os-tester occlusion not implemented on this platform".into())
    }

    pub fn event_counts() -> OsEventCounts {
        OsEventCounts::default()
    }

    pub fn gpu_counters() -> GpuCounters {
        GpuCounters::default()
    }

    pub fn presentation_facts() -> PresentationFacts {
        PresentationFacts::default()
    }

    pub fn drain_ingress_records(_out: &mut Vec<IngressRecord>) -> u64 {
        0
    }

    pub fn drain_gpu_records(_out: &mut Vec<GpuFrameRecord>) -> u64 {
        0
    }

    pub fn reset_telemetry() {}

    pub fn preflight_access() -> bool {
        false
    }

    pub fn screen_locked() -> bool {
        false
    }

    pub fn presents() -> Option<bool> {
        None
    }

    pub fn post_mouse(
        _pid: u32,
        _window_number: u32,
        _screen_x: f64,
        _screen_y: f64,
        _action: MouseAction,
        _button: u32,
        _click_count: u32,
        _modifiers: u32,
    ) -> Result<u64, String> {
        Err("os-tester mouse injection not implemented on this platform".into())
    }

    pub fn post_scroll_pixel(
        _pid: u32,
        _window_number: u32,
        _screen_x: f64,
        _screen_y: f64,
        _dx: i32,
        _dy: i32,
        _direct_phase: u32,
        _momentum_phase: u32,
        _modifiers: u32,
    ) -> Result<u64, String> {
        Err("os-tester scroll injection not implemented on this platform".into())
    }

    pub fn post_magnify(
        _pid: u32,
        _window_number: u32,
        _screen_x: f64,
        _screen_y: f64,
        _magnification: f64,
        _phase: u32,
        _modifiers: u32,
    ) -> Result<u64, String> {
        Err("os-tester magnify injection not implemented on this platform".into())
    }

    pub fn post_key(
        _pid: u32,
        _window_number: u32,
        _key_code: u16,
        _down: bool,
        _modifiers: u32,
    ) -> Result<u64, String> {
        Err("os-tester key injection not implemented on this platform".into())
    }
}

#[cfg(not(target_os = "macos"))]
pub use unsupported::*;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use macos::*;
