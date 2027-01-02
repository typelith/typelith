//! The Lapis compositor thread and the Rust native host. Managed programs use lith:native:lapis.
//! The compositor reads the frame queue owned by the Rust session and publishes frame events and presented state.
#![deny(unsafe_code)]

#[cfg(feature = "rt")]
lith::native_module!(name = "lapis", owner = "@lapisui/core");

// The compositor (T0) side of accessibility: the adapter's mailbox, action queuing, scroll corrections. Unsafe code is only in lapis-host.
pub mod a11y;
pub mod anchor;
pub mod assets;
pub mod anim;
pub mod atlas;
pub mod backend;
pub mod color;
pub mod compositor;
pub mod edit_layer;
pub mod inline_layer;
pub mod fontdata;
pub mod gesture;
pub mod images;
pub mod image;
pub mod probe;
pub mod fonts;
/// Fonts an app ships: theme-declared families, CSS-like matching, bytes read from static URIs, WOFF / WOFF2 decompression, registration with the text backend.
pub mod font_assets;
/// Test fonts (lith-sans / lith-mono / CJK boxes / the Lith Asset family, generated on demand), shared with the integration tests, where this
/// crate has the name `lapis`.
#[cfg(test)]
#[path = "../tests/support/testfont.rs"]
mod testfont;
#[cfg(test)]
extern crate self as lapis;
pub mod icons;
pub mod text_resources;
#[cfg(lapis_text)]
pub mod systext;
#[cfg(feature = "text-harfrust")]
pub mod text_harfrust;
pub use lapis_gpu::num;
pub mod path_node;
#[cfg(lapis_window)]
mod platform;
pub mod png;
pub use backend::scene;
pub mod segments;
pub mod source;
pub mod wire;
pub mod ui;
pub mod transport;
pub mod values;
pub mod vm;
pub mod bindings;


use compositor::Comp;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;
use parking_lot::{Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const ABI_VERSION: u32 = 3;
lith_macros::manifest_abi!("wire", wire::WIRE_VERSION);
// A program with this crate has windows of its own: built for release on Windows it is a GUI program, with no console window.
lith_macros::manifest!(r#"{"k":"link","os":"windows","subsystem":"windows"}"#);
#[derive(Default)]
struct Ctl {
    stop: bool,
    queries: Vec<Query>,
    submitted: u32,
    step_requested: u32,
    step_done: u32,
    frames_done: u32,
    step_dt: f64,
    capture: Option<String>,
    want_checksum: bool,
    last_checksum: u32,
    frame_time: f64,
    /// Display scale (device pixels per point; 1 without a window). The compositor checks the window's scale at the start of each frame; on change it rebuilds the target and sends a DeviceScale event.
    device_scale: f64,
}

struct Instance {
    worker: Mutex<Option<JoinHandle<()>>>,
    mode: u32,
    ctl: Mutex<Ctl>,
    cv: Condvar,
    /// Text uses the platform backend (decided by the renderer, whether or not there is a window).
    platform_text: bool,
    /// The window (macOS / iOS / Linux / Android), retained until the compositor has stopped.
    #[cfg(lapis_window)]
    window: Option<Arc<platform::Window>>,
    /// Structured `<CODE>:<reason>` when a requested window or option was refused.
    #[cfg_attr(not(feature = "rt"), allow(dead_code))]
    window_error: Option<String>,
    /// LITH_UI_DEBUG=dump=<path> while a window is open: (frame number, path).
    #[cfg(lapis_window)]
    dump: Option<(u32, String)>,
}

/// Says that a test did not run, and why.
#[cfg(test)]
#[path = "../../lapis-gpu/tests/common/not_run.rs"]
pub(crate) mod not_run;

#[cfg(test)]
static SESSION_TEST_LOCK: Mutex<()> = Mutex::new(());


// ───────── Renderer ─────────

/// Renderer = text backend + raster backend + device scale. A window only decides the present target (drawable or offscreen texture).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Renderer {
    /// Default. macOS / iOS: CoreText + Metal. Elsewhere: with text-harfrust, harfrust text (Vulkan in a window, CPU raster headless or without a GPU); otherwise the same as Reference.
    Platform,
    /// Embedded lith-sans + CPU reference + scale 1: only as the basis of cross-platform golden images.
    Reference,
}

impl Renderer {
    fn name(self) -> &'static str {
        match self {
            Renderer::Platform => "platform",
            Renderer::Reference => "reference",
        }
    }
}

/// Display configuration (LITH_UI_RENDERER / LITH_UI_SCALE / LITH_UI_GPU), read once when the compositor starts.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Display {
    pub renderer: Renderer,
    /// Headless device scale (None = 1). In a window the platform layer takes the screen's scale (LITH_UI_SCALE still overrides it).
    pub scale: Option<f64>,
    pub gpu: Gpu,
}

/// Whether the platform renderer uses the GPU (LITH_UI_GPU).
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Gpu {
    /// Unset: in a window (and on Apple platforms without one), else CPU raster.
    Auto,
    /// `0`: CPU raster.
    Off,
    /// `1`: the GPU, headless too; an error instead of falling back to CPU raster.
    Require,
}

impl Display {
    /// The reference renderer at scale 1, for golden images that are bit-identical across platforms.
    pub fn reference() -> Display {
        Display { renderer: Renderer::Reference, scale: None, gpu: Gpu::Auto }
    }

    pub fn from_env() -> Result<Display, String> {
        Self::parse(|k| std::env::var(k).ok())
    }

    /// An invalid value is an error (no silent default).
    pub fn parse(get: impl Fn(&str) -> Option<String>) -> Result<Display, String> {
        let renderer = match get("LITH_UI_RENDERER").as_deref() {
            None | Some("") | Some("platform") => Renderer::Platform,
            Some("reference") => Renderer::Reference,
            Some(v) => return Err(format!("lapis: LITH_UI_RENDERER={v:?} is not a renderer (platform or reference)")),
        };
        let scale = match get("LITH_UI_SCALE").as_deref() {
            None | Some("") => None,
            Some(v) => match v.trim().parse::<f64>() {
                Ok(s) if s.is_finite() && (1.0..=4.0).contains(&s) => Some(s),
                _ => return Err(format!("lapis: LITH_UI_SCALE={v:?} is not a scale between 1 and 4")),
            },
        };
        if renderer == Renderer::Reference && scale.is_some_and(|s| s != 1.0) {
            return Err("lapis: the reference renderer draws at scale 1 (unset LITH_UI_SCALE, or use LITH_UI_RENDERER=platform)".into());
        }
        #[cfg(not(any(target_os = "macos", target_os = "ios")))]
        if scale.is_some_and(|s| s != 1.0) {
            return Err("lapis: LITH_UI_SCALE other than 1 needs the platform renderer of macOS / iOS".into());
        }
        // Text backend: a bad value is rejected here; systext::engine reads the same variable when the compositor or UI worker first needs it.
        #[cfg(lapis_text)]
        systext::parse(get("LITH_UI_TEXT").as_deref())?;
        #[cfg(not(lapis_text))]
        if let Some(v) = get("LITH_UI_TEXT").filter(|v| !v.is_empty()) {
            return Err(format!("lapis: LITH_UI_TEXT={v:?}: this build has no platform text backend (build lapis with the text-harfrust feature)"));
        }
        let gpu = match get("LITH_UI_GPU").as_deref() {
            None | Some("") => Gpu::Auto,
            Some("0") => Gpu::Off,
            Some("1") => Gpu::Require,
            Some(v) => return Err(format!("lapis: LITH_UI_GPU={v:?} is not 0 (CPU raster) or 1 (the GPU or an error)")),
        };
        // A mistyped `background` must not take the focus
        if let Some(v) = get("LITH_UI_WINDOW").filter(|v| !matches!(v.as_str(), "" | "0" | "1" | "background")) {
            return Err(format!("lapis: LITH_UI_WINDOW={v:?} is not 0 (offscreen), 1 or background"));
        }
        Ok(Display { renderer, scale, gpu })
    }
}

/// Whether a session with this clock opens a window, if there is a display.
#[cfg(lapis_window)]
pub(crate) fn wants_window(mode: u32) -> bool {
    mode == wire::Mode::Vsync && !std::env::var_os("LITH_UI_WINDOW").is_some_and(|v| v == "0")
}

/// The window of a vsync session: opened by default; `LITH_UI_WINDOW=0` selects offscreen (for tests and tools). If no window can
/// be opened (no display server), the reason is printed to stderr and the same renderer draws offscreen.
#[cfg(lapis_window)]
fn open_window(
    w: i32,
    h: i32,
    mode: u32,
    clear: u32,
    custom_title_bar: bool,
    display: &Display,
) -> (Option<Arc<platform::Window>>, Option<String>) {
    if !wants_window(mode) {
        if custom_title_bar {
            #[cfg(not(target_os = "linux"))]
            return (None, Some("UNSUPPORTED_OS:customTitleBar is only supported on Wayland".into()));
            #[cfg(target_os = "linux")]
            if std::env::var_os("LITH_LINUX_DISPLAY").is_some_and(|v| v == "x11") {
                return (None, Some(format!("UNSUPPORTED_OS:{}", lapis_host::linux::ERR_UNSUPPORTED_TITLE_BAR)));
            }
        }
        return (None, None);
    }
    #[cfg(not(target_os = "linux"))]
    if custom_title_bar {
        return (None, Some("UNSUPPORTED_OS:customTitleBar is only supported on Wayland".into()));
    }
    #[cfg(target_os = "linux")]
    let opened = platform::Window::open_with(w, h, clear, custom_title_bar);
    #[cfg(not(target_os = "linux"))]
    let opened = platform::Window::open(w, h, clear);
    match opened {
        Ok(c) => (Some(Arc::new(c)), None),
        Err(why) => {
            #[cfg(target_os = "linux")]
            let code = if why == lapis_host::linux::ERR_UNSUPPORTED_TITLE_BAR { "UNSUPPORTED_OS" } else { "HARDWARE_UNAVAILABLE" };
            #[cfg(not(target_os = "linux"))]
            let code = "HARDWARE_UNAVAILABLE";
            let r = display.renderer.name();
            eprintln!("lith: lapis: no window could be opened ({why}); rendering offscreen with the {r} renderer (LITH_UI_WINDOW=0 asks for this)");
            (None, Some(format!("{code}:{why}")))
        }
    }
}

/// Raster backend. reference and LITH_UI_GPU=0 use the CPU. platform uses the GPU: Metal on macOS / iOS (a drawable with a window, an
/// offscreen target without), Vulkan on Linux, Windows and Android (the lapis-gpu swapchain; on Android it is built on the SurfaceView's ANativeWindow).
/// Without a GPU it falls back to CPU raster (the window's bitmap is presented) and says why; with LITH_UI_GPU=1 that is an error.
/// A headless platform renderer on Vulkan platforms uses the GPU only with LITH_UI_GPU=1 (CI machines have no Vulkan driver, so
/// golden images keep their source). Returns the backend and its name for logs.
#[cfg(lapis_window)]
fn raster_backend(dw: i32, dh: i32, window: Option<Arc<platform::Window>>, display: &Display) -> Result<(Box<backend::Backend>, &'static str), String> {
    const METAL: bool = cfg!(any(target_os = "macos", target_os = "ios"));
    const API: &str = if METAL { "Metal" } else { "Vulkan" };
    let cpu = || Ok((Box::new(backend::Backend::cpu(dw, dh)), "CPU"));
    if display.renderer == Renderer::Reference || display.gpu == Gpu::Off || (!METAL && window.is_none() && display.gpu == Gpu::Auto) {
        return cpu();
    }
    #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
    let why = match backend::gpu::GpuBackend::new(dw, dh, window.clone()) {
        Ok(b) => return Ok((Box::new(backend::Backend::gpu(b)), match (METAL, window.is_some()) {
            (true, true) => "Metal",
            (true, false) => "Metal offscreen",
            (false, true) => "Vulkan",
            (false, false) => "Vulkan offscreen",
        })),
        Err(e) => e,
    };
    #[cfg(not(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan)))]
    let why = if METAL { "liblith.a was built without the gpu feature" } else { "liblith.a was built without the vulkan and text-harfrust features" };
    if display.gpu == Gpu::Require {
        return Err(format!("lapis: LITH_UI_GPU=1 but {API} is unavailable ({why})"));
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    eprintln!("lith: lapis: Metal is unavailable ({why}); the platform renderer rasterizes on the CPU (text still uses {})", systext::name());
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    eprintln!("lith: lapis: Vulkan is unavailable ({why}); the window presents frames rasterized on the CPU");
    cpu()
}

// ───────── Compositor thread ─────────

/// An idle frame notifies the UI thread unless the idle streak suppresses it, and a pending
/// wake (UI work, a frame request, a capture) always notifies.
fn notifies(quiescent: bool, suppress: bool, has_ui_events: bool, requested: bool) -> bool {
    !(quiescent && suppress && !has_ui_events && !requested)
}

fn frame(inst: &Instance, comp: &mut Comp, dt: f64, gap_us: f64, suppress_notify: bool) -> (bool, backend::FrameOutcome) {
    let session = lapis_host::session::current();
    let requested = session.take_frame_request();
    comp.awaited = session.awaited_size();
    comp.dirty |= session.take_picture_lost();
    let (capture, want_sum, frames) = {
        let mut c = inst.ctl.lock();
        (c.capture.take(), c.want_checksum, c.submitted)
    };
    #[cfg(lapis_window)]
    let dump = inst.dump.as_ref().filter(|(at, _)| inst.window.is_some() && frames.wrapping_add(1) == *at).map(|(_, p)| p.clone());
    #[cfg(not(lapis_window))]
    let dump: Option<String> = None;
    let _ = frames;
    #[cfg(lapis_window)]
    let window_visible = inst.window.as_ref().is_none_or(|w| w.visible());
    #[cfg(not(lapis_window))]
    let window_visible = true;
    // A backend that presents by itself (Metal in a window) reads back only on frames that need the pixels.
    let readback = want_sum || capture.is_some() || dump.is_some();
    let readback = readback || comp.probe.as_deref().is_some_and(|p| probe::cold(|| p.wants_pixels(window_visible)));
    comp.backend.set_readback(readback);
    if readback {
        comp.dirty = true;
        comp.defer_present = false;
    }
    #[cfg(lapis_window)]
    if inst.window.is_some() {
        comp.backend.set_visible(window_visible);
        // What was on screen may be gone when the window is seen again.
        let hidden = !window_visible && !readback;
        comp.dirty |= std::mem::replace(&mut comp.hidden, hidden) && !hidden;
        #[cfg(target_os = "linux")]
        { comp.dirty |= inst.window.as_ref().is_some_and(|w| w.take_exposed()); }
    }
    #[cfg(all(lapis_window, lapis_vulkan))]
    comp.backend.release_surface();
    let t0 = Instant::now();
    #[cfg(lapis_window)]
    let windowed = inst.window.is_some();
    #[cfg(not(lapis_window))]
    let windowed = false;
    // Without a window a program paces itself by the frames it is told of. One that steps them asks for each: a still picture
    // costs it nothing, as in a window.
    if !windowed && inst.mode != wire::Mode::Step { comp.dirty = true; }
    let outcome = comp.frame_with(dt, windowed, |_backend| {
        #[cfg(lapis_window)]
        if let Some(window) = inst.window.as_ref().filter(|_| !_backend.presents()) {
            let (w,h) = _backend.size();
            return window.present(_backend.read_back(),w,h);
        }
        true
    });
    let submitted = outcome == backend::FrameOutcome::Submitted;
    #[cfg(feature = "os-tester")]
    if submitted {
        a11y::ui().telemetry.frame(comp.submitted_frame(), t0.elapsed().as_nanos() as u64);
    }
    let idle = outcome == backend::FrameOutcome::Idle;
    if !window_visible && submitted {
        // Offscreen readback succeeded while occluded; keep dirty so the real
        // window layer presents as soon as the window becomes visible again.
        comp.dirty = true;
    }
    if submitted && comp.applied_seq != 0 {
        comp.with_probe(|p, c| p.presented(c, readback));
    }
    let us = t0.elapsed().as_nanos() as f64 / 1000.0;
    comp.with_probe(|p, _| p.frame_time(us));
    let (w, h) = comp.backend.size();
    #[cfg(lapis_window)]
    if let Some(path) = dump.as_ref().filter(|_| submitted) {
        if let Err(e) = platform::write_ppm(path, comp.backend.read_back(), w, h) {
            eprintln!("lapis: cannot write presentation dump {path}: {e}");
        }
    }
    // Performance log (LITH_UI_DEBUG=perf): for each frame (a tick that drew nothing does not count), print the total time of compose (scene, render; in a Metal
    // window including drawable acquisition and submit) plus present, the interval since the previous frame start, and the time comp waited for the previous frame and for a drawable (Metal window; stderr).
    if submitted && lapis_host::debug::words().has("perf") {
        let total = t0.elapsed().as_nanos() as f64 / 1000.0;
        eprintln!("perf frame {} comp {:.0}us total {:.0}us gap {:.0}us wait {:.0}us", comp.frame_no, us, total, gap_us, comp.backend.wait_us());
        #[cfg(target_vendor = "apple")]
        if let Some(counters) = inst.window.as_ref().and_then(|w| w.counters(comp.frame_no.into())) {
            eprintln!("perf presentation {counters:?}");
        }
    }
    let mut sum = 0;
    if submitted && (want_sum || capture.is_some()) {
        let px = comp.backend.read_back();
        if want_sum {
            sum = image::checksum(px);
        }
        if let Some(path) = capture {
            let bytes = png::encode(px, w as u32, h as u32);
            if let Err(e) = std::fs::write(&path, bytes) {
                eprintln!("lapis: cannot write capture {path}: {e}");
            }
        }
    } else if let Some(path) = capture {
        inst.ctl.lock().capture.get_or_insert(path);
    }
    let has_ui_events = comp.side.has_pending_events();
    if comp.defer_present && comp.awaited.is_none() && outcome == backend::FrameOutcome::Dropped && !has_ui_events {
        return (false, outcome);
    }
    // Unseen, an endless animation needs no frames; one that ends does, or its end would wait for the window to be seen.
    let quiescent = idle || (outcome == backend::FrameOutcome::Dropped
        && (!window_visible || !comp.backend.can_draw()) && !comp.in_motion());
    if !notifies(quiescent, suppress_notify, has_ui_events, requested) {
        return (true, outcome);
    }
    comp.side.emit(wire::CompositorEventKind::Frame, 0, comp.frame_no, comp.applied_seq as u32, comp.now, us);
    let now = comp.now;
    let frames = {
        let mut c = inst.ctl.lock();
        c.frame_time = now;
        if submitted { c.device_scale = comp.scale; c.submitted = c.submitted.wrapping_add(1); }
        if want_sum && submitted {
            c.last_checksum = sum;
        }
        c.frames_done = c.frames_done.wrapping_add(1);
        if inst.mode == wire::Mode::Step {
            c.step_done = c.step_done.wrapping_add(1);
        }
        inst.cv.notify_all();
        c.frames_done
    };
    comp.side.frame_done(frames);
    (quiescent && !has_ui_events, outcome)
}

// The compositor belongs exclusively to T0. Debug reads run between
// frames, including when Step is idle. Channel sends never wait for T1.
type Query = Box<dyn FnOnce(&mut Comp) + Send>;
/// What `f` finds on T0. With a `limit` the caller goes on after that time, whatever T0 does.
fn query<T: Send + 'static>(inst: &Instance, limit: Option<Duration>, f: impl FnOnce(&mut Comp) -> T + Send + 'static) -> Result<T, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    {
        let mut ctl = inst.ctl.lock();
        if ctl.stop { return Err("lapis: session stopped".into()); }
        ctl.queries.push(Box::new(move |comp| { let _ = tx.send(f(comp)); }));
        inst.cv.notify_all();
    }
    #[cfg(lapis_window)]
    if let Some(w) = &inst.window { w.wake_vsync(); }
    match limit {
        Some(limit) => rx.recv_timeout(limit).map_err(|e| format!("lapis: {e}")),
        None => rx.recv().map_err(|_| "lapis: session stopped".into()),
    }
}
/// Before an idle T0 waits for the next vsync it asks the window to pause
/// its clock. True: a wake raced the pause, so render one notified frame now.
#[cfg_attr(not(lapis_window), allow(dead_code))]
fn pause_when_idle(pause: impl FnOnce() -> lapis_host::PauseResult, idle_streak: u32, paused: &mut bool) -> bool {
    if idle_streak < 2 || *paused {
        return false;
    }
    match pause() {
        lapis_host::PauseResult::Paused => {
            *paused = true;
            false
        }
        lapis_host::PauseResult::WokenConcurrently => true,
        lapis_host::PauseResult::Unsupported => false,
    }
}

#[cfg(test)]
mod notify_tests {
    /// T0 deep in an idle streak (every frame suppressed) still notifies the one frame a wake asked for.
    #[test]
    fn a_requested_frame_is_notified_even_while_idle_frames_are_suppressed() {
        let mut notified = Vec::new();
        for tick in 0..30 {
            let requested = tick == 20;
            if super::notifies(true, tick >= 1, false, requested) { notified.push(tick); }
        }
        assert_eq!(notified, [0, 20]);
        assert!(super::notifies(true, true, true, false), "pending UI events always notify");
        assert!(super::notifies(false, true, false, false), "a drawn frame always notifies");
    }
}

#[cfg(test)]
mod pause_tests {
    /// A platform that cannot pause its clock must idle without extra
    /// notified frames (the old bool read "cannot pause" as "woken").
    #[test]
    fn a_clock_that_cannot_pause_idles_without_extra_frames() {
        let (mut streak, mut paused, mut extra) = (1, false, 0);
        for _ in 0..600 {
            if super::pause_when_idle(|| lapis_host::PauseResult::Unsupported, streak, &mut paused) {
                extra += 1;
                streak = 1;
            } else {
                streak += 1;
            }
        }
        assert_eq!(extra, 0, "extra frames in ten idle seconds");
        assert!(!paused);
        // A real race still renders once; a successful pause sticks.
        assert!(super::pause_when_idle(|| lapis_host::PauseResult::WokenConcurrently, 10, &mut paused));
        assert!(!super::pause_when_idle(|| lapis_host::PauseResult::Paused, 10, &mut paused));
        assert!(paused);
        for streak in [0, 1, 2, 10] {
            assert!(!super::pause_when_idle(|| panic!("already paused"), streak, &mut paused));
            assert!(paused);
        }
    }
}

fn main_loop(inst: &Instance, comp: &mut Comp) {
    let mut next = Instant::now();
    let mut last = Instant::now();
    let mut idle_streak: u32 = 0;
    let mut vsync_paused = false;
    #[cfg(lapis_window)]
    let mut stood = false;
    let mut last_wake_seq: u64 = 0;
    #[cfg(lapis_window)]
    let mut last_submit: Option<Instant> = None;
    loop {
        let mut dt = 1000.0 / 60.0;
        let queries = std::mem::take(&mut inst.ctl.lock().queries);
        for query in queries {
            query(comp);
        }
        if inst.mode == wire::Mode::Step {
            let mut c = inst.ctl.lock();
            while c.step_requested == c.step_done && !c.stop && c.queries.is_empty() {
                inst.cv.wait(&mut c);
            }
            if c.stop {
                break;
            }
            if !c.queries.is_empty() { continue; }
            dt = c.step_dt;
        } else {
            if inst.ctl.lock().stop {
                break;
            }
            #[cfg(lapis_window)]
            let windowed = inst.window.is_some();
            #[cfg(not(lapis_window))]
            let windowed = false;
            if inst.mode == wire::Mode::Vsync && windowed {
                // A real window: the display drives the clock (CADisplayLink capped at 120 Hz; on Linux wl_surface.frame / a 60 Hz X11 timer). dt is this frame's refresh period.
                #[cfg(lapis_window)]
                {
                    let w = inst.window.as_ref().unwrap();
                    if pause_when_idle(|| w.try_pause_vsync(last_wake_seq), idle_streak, &mut vsync_paused) {
                            // A wakeup arrived since before the last frame drained rings; render immediately.
                            dt = 0.0;
                            let t = Instant::now();
                            let gap = (t - last).as_nanos() as f64 / 1000.0;
                            last = t;
                            last_wake_seq = w.vsync_wake_seq();
                            comp.defer_present = false;
                            let (idle, outcome) = frame(inst, comp, dt, gap, false);
                            if outcome == backend::FrameOutcome::Submitted {
                                last_submit = Some(Instant::now());
                            }
                            idle_streak = if idle { 1 } else { 0 };
                            continue;
                    }
                    stood = vsync_paused;
                    // comp.now refers to the start of the previous frame. Its work used part of the wait.
                    let limit = if stood { comp.next_blink() } else { None }
                        .map(|ms| Duration::from_nanos((ms * 1e6).ceil() as u64).saturating_sub(last.elapsed()));
                    #[cfg(target_os = "linux")]
                    let limit = [limit, w.answer_late().filter(|_| stood)].into_iter().flatten().min();
                    (dt, vsync_paused) = w.wait_vsync(limit);
                    if stood { idle_streak = 0; }
                }
            } else if inst.mode == wire::Mode::Vsync {
                // No window: a fixed 60 Hz (sleep to the next 16.67 ms; no catch-up frames when late).
                next += Duration::from_nanos(16666667);
                let t = Instant::now();
                if next < t {
                    next = t;
                }
                std::thread::sleep(next - t);
            }
        }
        if inst.ctl.lock().stop { break; }
        let t = Instant::now();
        let gap = (t - last).as_nanos() as f64 / 1000.0;
        last = t;
        #[cfg(lapis_window)]
        if std::mem::take(&mut stood) { dt = comp.pass(gap / 1000., dt); }
        #[cfg(lapis_window)]
        if let Some(w) = &inst.window {
            last_wake_seq = w.vsync_wake_seq();
            let tick = w.take_vsync_tick();
            let period = Duration::try_from_secs_f64(1.0 / w.fps().max(30.0)).unwrap_or(Duration::from_millis(16));
            comp.defer_present = !vsync_paused && !tick && last_submit.is_some_and(|prev| prev.elapsed() < period);
        }
        let (idle, outcome) = frame(inst, comp, dt, gap, idle_streak >= 1 && inst.mode != wire::Mode::Step);
        #[cfg(lapis_window)]
        if vsync_paused && (comp.dirty || comp.in_motion() || outcome == backend::FrameOutcome::Dropped) {
            inst.window.as_ref().unwrap().wake_vsync();
        }
        #[cfg(lapis_window)]
        if outcome == backend::FrameOutcome::Submitted {
            last_submit = Some(Instant::now());
        }
        #[cfg(not(lapis_window))]
        let _ = outcome;
        if idle {
            idle_streak = idle_streak.saturating_add(1);
        } else {
            idle_streak = 0;
        }
    }
    comp.teardown();
}

// ───────── Session control ─────────

// `fail_spawn` is an internal fault injection point for the lifecycle regression.
fn start_side(side: transport::Side, headless: bool, fail_spawn: bool, display: Display) -> Result<Arc<Instance>, String> {
    let _ = headless;
    let (w, h, mode) = (side.width as i32, side.height as i32, side.mode);
    // Open the window first (the screen scale is needed; Retina is 2). The target is in device pixels; the UI worker stays in points. The renderer does not depend
    // on a window: the window only decides whether Metal draws into a drawable or an offscreen target. The headless scale comes from LITH_UI_SCALE (default 1).
    #[cfg(lapis_window)]
    let (window, window_error) = if headless {
        let err = if side.custom_title_bar && cfg!(not(target_os = "linux")) {
            Some("UNSUPPORTED_OS:customTitleBar is only supported on Wayland".into())
        } else {
            None
        };
        (None, err)
    } else {
        open_window(w, h, mode, side.clear_color, side.custom_title_bar, &display)
    };
    #[cfg(not(lapis_window))]
    let window_error = side.custom_title_bar.then(|| "UNSUPPORTED_OS:customTitleBar is only supported on Wayland".into());
    #[cfg(lapis_window)]
    let scale = if let Some(window) = &window {
        window.scale()
    } else if display.renderer == Renderer::Platform {
        display.scale.unwrap_or(1.0)
    } else {
        1.0
    };
    #[cfg(not(lapis_window))]
    let scale = 1.0;
    let (dw, dh) = ((w as f64 * scale).round() as i32, (h as f64 * scale).round() as i32);
    #[cfg(lapis_window)]
    let (backend, raster) = match raster_backend(dw, dh, window.clone(), &display) {
        Ok(b) => b,
        Err(e) => {
            if let Some(w) = &window { w.close(); }
            return Err(e);
        }
    };
    #[cfg(not(lapis_window))]
    let (backend, raster): (Box<backend::Backend>, &str) = (Box::new(crate::backend::Backend::cpu(dw, dh)), "CPU");
    // Platform text: CoreText on macOS / iOS, or the pure-Rust text-harfrust backend (default on Linux). Only the platform renderer uses it, with or without a window.
    #[cfg(lapis_text)]
    let platform_text = display.renderer == Renderer::Platform && {
        let ok = systext::usable();
        if !ok {
            eprintln!("lith: lapis: the {} text backend found no fonts (fontconfig missing or no fonts installed); text uses the embedded lith-sans", systext::name());
        }
        ok
    };
    #[cfg(not(lapis_text))]
    let platform_text = false;
    if lapis_host::debug::words().has("backend") {
        #[cfg(lapis_text)]
        let text = if platform_text { systext::name() } else { "lith-sans" };
        #[cfg(not(lapis_text))]
        let text = "lith-sans";
        eprintln!("lith: lapis: renderer {} ({raster} {dw}x{dh}, {text}, scale {scale})", display.renderer.name());
    }

    let mut comp = Comp::new(side, backend);
    comp.init_scale(scale);
    #[cfg(target_vendor = "apple")]
    if let Some(window) = &window {
        comp.effect_window = Arc::downgrade(window);
    }
    #[cfg(lapis_window)]
    if let Some(window) = window.as_ref().filter(|_| lapis_host::debug::words().has("backend")) {
        eprintln!("lith: lapis: display clock {} Hz, device scale {scale}", window.fps());
    }
    let inst = Arc::new(Instance {
        worker: Mutex::new(None),
        mode,
        ctl: Mutex::new(Ctl { device_scale: scale, ..Ctl::default() }),
        cv: Condvar::new(),

        platform_text,
        #[cfg(lapis_window)]
        window: window.clone(),
        window_error,
        #[cfg(lapis_window)]
        dump: if window.is_some() { platform::present_dump() } else { None },
    });
    let i2 = inst.clone();
    let session = lapis_host::session::current();
    let (ready, started) = std::sync::mpsc::channel();
    let t = if fail_spawn { Err(std::io::Error::other("lapis injected spawn failure")) } else {
        #[cfg(lapis_window)]
        if let Some(w) = &inst.window {
            let weak = Arc::downgrade(w);
            let wake: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
                if let Some(w) = weak.upgrade() { w.wake_vsync(); }
            });
            session.set_wake(Some(wake));
        }
        std::thread::Builder::new().name("lith-compositor".into()).spawn(move || {
        let _scope = lapis_host::session::enter(session);
        let _ = ready.send(());
        if let Err(e) = catch_unwind(AssertUnwindSafe(|| main_loop(&i2, &mut comp))) {
            let msg = e.downcast_ref::<String>().cloned().or_else(|| e.downcast_ref::<&str>().map(|s| s.to_string())).unwrap_or_default();
            eprintln!("lith: lapis: the compositor thread panicked: {msg}");
            invalidate(&i2);
            lapis_host::session::current().finish_close();
        }
    }) };
    match t {
        Ok(t) => {
            *inst.worker.lock() = Some(t);
            if started.recv().is_err() {
                stop_inst(&inst);
                return Err("lapis: compositor did not start".into());
            }
            Ok(inst)
        }
        Err(_) => {
            #[cfg(lapis_window)]
            if let Some(w) = &inst.window { w.close(); }
            Err("lapis: compositor already running or thread could not start".into())
        }
    }
}

fn invalidate(inst: &Instance) {
    #[cfg(lapis_window)]
    if let Some(w) = &inst.window {
        w.invalidate();
        w.wake_vsync();
    }
    let mut ctl = inst.ctl.lock();
    ctl.stop = true;
    ctl.queries.clear();
    inst.cv.notify_all();
}

/// Retain the region until the last render access has finished.
fn stop_inst(inst: &Arc<Instance>) {
    let worker = inst.worker.lock().take();
    let Some(worker) = worker else { return };
    lapis_host::session::current().set_wake(None);
    invalidate(inst);
    // No worker, window or session lock crosses the join.
    let _ = worker.join();
    #[cfg(lapis_window)]
    if let Some(w) = &inst.window { w.close(); }
}

fn is_running(i: &Arc<Instance>) -> bool {
    !i.ctl.lock().stop
}

/// Stepping mode: run one frame (time advances dt_ms), wait until it is drawn, return the frame number.
fn step_inst(inst: &Instance, dt_ms: f64) -> f64 {
    let mut c = inst.ctl.lock();
    c.step_dt = dt_ms;
    c.step_requested = c.step_requested.wrapping_add(1);
    inst.cv.notify_all();
    while c.step_done != c.step_requested && !c.stop {
        inst.cv.wait(&mut c);
    }
    c.frames_done as f64
}

/// Non-stepping mode: wait until the next frame is drawn, return the frame number.
fn wait_frame_inst(inst: &Instance) -> f64 {
    let f0 = inst.ctl.lock().frames_done;
    // A still picture draws no frame of its own: ask for one.
    lapis_host::session::current().wake();
    let mut c = inst.ctl.lock();
    while c.frames_done == f0 && !c.stop {
        inst.cv.wait(&mut c);
    }
    c.frames_done as f64
}

/// Display scale (device pixels per point; 1 without a window). A new value takes effect from the first frame after the window changes screen or resolution (a DeviceScale event is sent too).
fn device_scale_inst(inst: &Instance) -> f64 {
    inst.ctl.lock().device_scale
}

/// Platform text is available: the platform renderer on macOS / iOS, with or without a window.
fn platform_text_inst(inst: &Instance) -> bool {
    inst.platform_text
}

/// A pixel of the last frame buffer (little-endian u32 of R G B A in memory); 0 when out of bounds.
fn pixel_inst(inst: &Instance, x: i32, y: i32) -> u32 {
    query(inst, None, move |comp| pixel(comp, x, y)).unwrap_or(0)
}

fn paint_inst(inst: &Instance, id: u32, k: u32) -> Result<f64,String> {
    query(inst, None, move |comp| comp.debug_paint(id, k))
}

fn pixel(comp:&mut Comp, x:i32, y:i32) -> u32 {
    let (w, h) = comp.backend.size();
    if x < 0 || y < 0 || x >= w || y >= h {
        return 0;
    }
    comp.backend.read_back()[(y * w + x) as usize]
}

#[cfg(test)]
mod display_tests {
    use super::{Display, Gpu, Renderer};

    fn parse(vars: &[(&str, &str)]) -> Result<Display, String> {
        Display::parse(|k| vars.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string()))
    }

    #[test]
    fn defaults_to_the_platform_renderer_at_scale_one() {
        let d = parse(&[]).unwrap();
        assert_eq!(d, Display { renderer: Renderer::Platform, scale: None, gpu: Gpu::Auto });
        assert_eq!(parse(&[("LITH_UI_RENDERER", "")]).unwrap().renderer, Renderer::Platform);
        assert_eq!(parse(&[("LITH_UI_RENDERER", "reference")]).unwrap().renderer, Renderer::Reference);
        assert_eq!(parse(&[("LITH_UI_GPU", "0")]).unwrap().gpu, Gpu::Off);
        assert_eq!(parse(&[("LITH_UI_GPU", "1")]).unwrap().gpu, Gpu::Require);
        assert!(parse(&[("LITH_UI_GPU", "yes")]).unwrap_err().contains("is not 0"));
        for window in ["", "0", "1", "background"] { assert!(parse(&[("LITH_UI_WINDOW", window)]).is_ok()); }
        assert!(parse(&[("LITH_UI_WINDOW", "backgruond")]).unwrap_err().contains("is not 0 (offscreen), 1 or background"));
    }

    #[test]
    fn rejects_unknown_renderers_and_scales() {
        assert_eq!(parse(&[("LITH_UI_RENDERER", "fast")]).unwrap_err(), "lapis: LITH_UI_RENDERER=\"fast\" is not a renderer (platform or reference)");
        for bad in ["0", "0.5", "9", "nan", "inf", "x"] {
            assert!(parse(&[("LITH_UI_SCALE", bad)]).unwrap_err().contains("is not a scale between 1 and 4"), "{bad}");
        }
        assert_eq!(parse(&[("LITH_UI_SCALE", "1")]).unwrap().scale, Some(1.0));
        assert!(parse(&[("LITH_UI_RENDERER", "reference"), ("LITH_UI_SCALE", "2")]).unwrap_err().contains("reference renderer draws at scale 1"));
        assert!(parse(&[("LITH_UI_RENDERER", "reference"), ("LITH_UI_SCALE", "1")]).is_ok());
    }

    #[test]
    fn checks_the_text_backend() {
        assert!(parse(&[("LITH_UI_TEXT", "")]).is_ok());
        assert!(parse(&[("LITH_UI_TEXT", "freetype")]).unwrap_err().contains("LITH_UI_TEXT=\"freetype\""));
        assert_eq!(parse(&[("LITH_UI_TEXT", "harfrust")]).is_ok(), cfg!(feature = "text-harfrust"));
        assert_eq!(parse(&[("LITH_UI_TEXT", "coretext")]).is_ok(), cfg!(any(target_os = "macos", target_os = "ios")));
    }

    #[cfg(any(target_os = "macos", target_os = "ios"))]
    #[test]
    fn accepts_retina_scales_on_apple_platforms() {
        assert_eq!(parse(&[("LITH_UI_SCALE", "2")]).unwrap().scale, Some(2.0));
        assert_eq!(parse(&[("LITH_UI_SCALE", " 1.5 ")]).unwrap().scale, Some(1.5));
    }
}
// It reads the document of the managed exports.
#[cfg(feature = "rt")]
pub(crate) mod inspect;

#[cfg(all(test, target_os = "macos", feature = "gpu"))]
#[test]
fn the_required_gpu_draws_headless() {
    let display = Display { renderer: Renderer::Platform, scale: None, gpu: Gpu::Require };
    let (_, name) = raster_backend(16, 16, None, &display).unwrap();
    assert_eq!(name, "Metal offscreen");
}

#[cfg(feature = "os-tester")]
mod telemetry;
