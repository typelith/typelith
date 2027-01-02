//! Linux Surface Kernel. Wayland first, X11 fallback, both pure Rust.
//! The window keeps `apple_window::Window`'s contract so Lapis selects it by cfg
//! alone. Each window owns one pump thread: it alone reads the connection and
//! publishes the session's metrics and input. T0 only sends requests. No lock
//! guard is held across a blocking read, a wait or a flush.
use crate::session::{self, WindowHostEndpoint};
use std::ffi::{c_void, OsStr};
use std::sync::Arc;
use parking_lot::{Condvar, Mutex};
use std::time::{Duration, Instant};

pub use crate::input::{drain_inputs, push_input, Input, LithPointerSample, Wheel};

mod activate;
mod answer;
pub mod atspi;
pub(crate) mod clipboard;
mod composition;
#[cfg(test)]
pub(crate) use composition::keep as keep_composition;
use crate::edit_route as ime;
mod keymap;
mod popup;
mod repeat;
mod scheme;
mod text_input;
mod wayland;
mod x11;
mod xcb;
mod xi2;
mod xim;
mod xkb;

#[doc(hidden)]
pub use scheme::Scheme;
pub(crate) use scheme::blink_period;
pub use xcb::XcbConnection;

pub(crate) use crate::keys::{IN_CANCEL, IN_DOWN, IN_MOVE, IN_UP};
/// CSS `cursor: none` among the cursor kinds (macos.m `C_*`).
pub(crate) const C_NONE: u32 = 12;

/// The display protocol a window speaks.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Protocol {
    Wayland,
    X11,
}

/// Picks the protocol from the environment: `LITH_LINUX_DISPLAY=wayland|x11`
/// forces one; otherwise Wayland when `WAYLAND_DISPLAY` is set, else X11 when
/// `DISPLAY` is set. A headless process gets an error and renders offscreen.
pub fn choose(
    forced: Option<&OsStr>,
    wayland: Option<&OsStr>,
    x11: Option<&OsStr>,
) -> Result<Protocol, &'static str> {
    let set = |v: Option<&OsStr>| v.is_some_and(|v| !v.is_empty());
    match forced.and_then(OsStr::to_str) {
        Some("wayland") => return Ok(Protocol::Wayland),
        Some("x11") => return Ok(Protocol::X11),
        Some("") | None => {}
        Some(_) => return Err("LITH_LINUX_DISPLAY must be wayland or x11"),
    }
    if set(wayland) {
        Ok(Protocol::Wayland)
    } else if set(x11) {
        Ok(Protocol::X11)
    } else {
        Err("no display (neither WAYLAND_DISPLAY nor DISPLAY is set)")
    }
}

/// What the Vulkan swapchain needs to create a `VkSurfaceKHR`.
/// The pointers stay valid while the `Window` that produced them is open.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RawSurface {
    /// `VK_KHR_wayland_surface`: libwayland's `wl_display*` and `wl_surface*`.
    Wayland { display: *mut c_void, surface: *mut c_void },
    /// `VK_KHR_xcb_surface`: the swapchain opens its own xcb connection to
    /// `display` (X window ids are server-global) and targets `window`.
    X11 { display: String, window: u32 },
}

/// Returned by [`Window::open_with`] when the display protocol or compositor does not support `custom_title_bar`.
pub const ERR_UNSUPPORTED_TITLE_BAR: &str = "customTitleBar requires Wayland with wp_viewporter and wl_subcompositor";

/// What an app that draws its own title bar asks of the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TitleBar {
    /// The held pointer moves the window from here on.
    Move,
    /// The desktop's menu of the window, where the pointer is.
    Menu,
}
impl TitleBar {
    pub fn from_index(i: u32) -> Option<Self> {
        [Self::Move, Self::Menu].get(i as usize).copied()
    }
}

/// The narrow seam a presenter implements. The kernel's own presenters copy
/// the CPU frame (`wl_shm`, X11 `PutImage`); the Vulkan swapchain is
/// over `raw()` without touching the event pump.
pub(crate) trait Surface: Send + Sync {
    fn scale(&self) -> f64;
    fn fps(&self) -> f64;
    fn visible(&self) -> bool;
    /// Part of the window has to be drawn again since the last call: the display lost it.
    fn take_exposed(&self) -> bool {
        false
    }
    fn clock(&self) -> &Clock;
    fn popup(&self, popup: popup::Popup);
    fn set_cursor(&self, kind: u32);
    fn set_title(&self, title: &str);
    /// The rasterizer of a title bar the window draws itself.
    fn set_label(&self, _: wayland::Label) {}
    /// False: this display leaves the title bar to the desktop alone.
    fn title_bar(&self, _: TitleBar) -> bool {
        false
    }
    fn set_state(&self, _state: u8) -> bool {
        false
    }
    fn resize(&self, _w: i32, _h: i32) -> bool {
        false
    }
    /// To the front after a user action (its activation token, or empty), else only a request for attention.
    /// False: the display has no way to ask.
    fn activate(&self, _action: Option<&str>) -> bool {
        false
    }
    /// `px` is premultiplied RGBA8 (memory order R, G, B, A), `w * h` device pixels.
    fn present(&self, px: &[u32], w: i32, h: i32) -> bool;
    fn raw(&self) -> RawSurface;
    /// The current drawable extent in device pixels (a swapchain's extent).
    fn device_size(&self) -> (i32, i32);
    /// Before a GPU present commits the surface: arm the frame clock and the
    /// buffer → point mapping that the CPU present sets itself (Wayland).
    fn prepare_gpu_frame(&self) {}
    /// The swapchain presented the frame prepared last.
    fn gpu_frame_presented(&self) {}
    /// See [`answer::Answers::overdue`].
    fn answer_late(&self) -> Option<Duration>;
    fn close(&self);
}

/// The title and app id a window opens with: the program file name, so the task switcher and the title bar
/// name the app and not the toolkit. All of it, as `programName()` of @typelith/bindgen-dbus: a desktop finds the
/// installed application by this name, and `org.example.Notes` has no extension.
pub(crate) fn app_name() -> String {
    name_of(std::env::current_exe().ok().as_deref())
}
fn name_of(exe: Option<&std::path::Path>) -> String {
    exe.and_then(|p| p.file_name()).and_then(OsStr::to_str).filter(|s| !s.is_empty()).unwrap_or("Lapis").to_owned()
}

pub struct Window {
    protocol: Protocol,
    surface: Mutex<Option<Arc<dyn Surface>>>,
    session: Arc<WindowHostEndpoint>,
    /// This window's text input (the session's edit platform while it is open)
    edit: Arc<ime::EditHooks>,
}

/// This process is about to open a window: asks the desktop for what the window needs, beside the rest of the start.
pub fn prepare() {
    let env = |k| std::env::var_os(k);
    let x11 = env("DISPLAY").filter(|v| !v.is_empty());
    match choose(env("LITH_LINUX_DISPLAY").as_deref(), env("WAYLAND_DISPLAY").as_deref(), x11.as_deref()) {
        // asked for by name, without a server to open the window on
        Ok(Protocol::X11) if x11.is_none() => {}
        Ok(_) => { scheme::ask(); }
        Err(_) => {}
    }
}

impl Window {
    /// Opens a toplevel of `w` x `h` points filled with `clear` (premultiplied RGBA8).
    pub fn open(w: i32, h: i32, clear: u32) -> Result<Self, &'static str> {
        Self::open_with(w, h, clear, false)
    }
    /// Opens a toplevel, with `custom_title_bar` suppressing desktop decorations before the first commit where supported.
    pub fn open_with(w: i32, h: i32, clear: u32, custom_title_bar: bool) -> Result<Self, &'static str> {
        if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) {
            return Err("invalid window size");
        }
        let env = |k| std::env::var_os(k);
        let protocol = choose(
            env("LITH_LINUX_DISPLAY").as_deref(),
            env("WAYLAND_DISPLAY").as_deref(),
            env("DISPLAY").as_deref(),
        )?;
        let session = session::current();
        scheme::follow(&session);
        let router = Arc::new(ime::Router::default());
        let surface: Arc<dyn Surface> = match protocol {
            Protocol::Wayland => wayland::open(w, h, clear, custom_title_bar, session.clone(), router.clone())?,
            Protocol::X11 => x11::open(w, h, clear, custom_title_bar, session.clone(), router.clone())?,
        };
        let edit = Arc::new(ime::EditHooks::new(router));
        session::with(&session, || {
            crate::text_edit::set_platform(Some(edit.clone()));
            crate::a11y::attach_linux(None);
        });
        Ok(Self {
            protocol,
            surface: Mutex::new(Some(surface)),
            session,
            edit,
        })
    }
    pub fn protocol(&self) -> Protocol {
        self.protocol
    }
    fn lease(&self) -> Option<Arc<dyn Surface>> {
        self.surface.lock().clone()
    }
    pub fn scale(&self) -> f64 {
        self.lease().map_or(1., |s| s.scale().max(1.))
    }
    pub fn fps(&self) -> f64 {
        self.lease().map_or(60., |s| s.fps())
    }
    /// The display lost a part of what was shown: the next frame draws it all.
    pub fn take_exposed(&self) -> bool {
        self.lease().is_some_and(|s| s.take_exposed())
    }
    pub fn visible(&self) -> bool {
        self.lease().is_some_and(|s| s.visible())
    }
    /// Elapsed milliseconds and whether a paused wait expired without resuming the clock.
    pub fn wait_vsync(&self, limit: Option<Duration>) -> (f64, bool) {
        let tick = self.lease().map_or((0., false), |s| {
            let period = Duration::try_from_secs_f64(1. / s.fps().clamp(1., 1000.)).unwrap_or(Duration::from_millis(16));
            s.clock().wait(period, limit)
        });
        // Session focus changes without an edit effect (a blur with no marked text): the IME follows on wake.
        if let Some(ime) = self.edit.router.ime() {
            session::with(&self.session, || ime.update());
        }
        tick
    }
    /// Something new to draw: a paused clock goes on at once, and one that runs does not wait for its tick if a new size has no picture yet.
    pub fn wake_vsync(&self) {
        let Some(s) = self.lease() else { return };
        s.clock().wake();
        if self.session.awaited_size().is_some() { s.clock().hurry(); }
    }
    pub fn vsync_wake_seq(&self) -> u64 {
        self.lease().map_or(0, |s| s.clock().state.lock().wakes)
    }
    /// Pause until a wake or a frame callback, unless there was a wake since `expected`.
    pub fn try_pause_vsync(&self, expected: u64) -> crate::PauseResult {
        self.lease().map_or(crate::PauseResult::Unsupported, |s| s.clock().pause(expected))
    }
    pub fn popup_menu(&self, menu: crate::menu::Menu, label: fn(&str, usize, usize, f64) -> Vec<u8>) -> bool {
        let Some(surface) = self.lease() else { return false };
        surface.popup(popup::Popup::new(menu, surface.scale(), label));
        true
    }
    /// The text of the title bar this window draws where the compositor has none (`label` as for [`Self::popup_menu`]).
    pub fn set_title_label(&self, label: fn(&str, usize, usize, f64) -> Vec<u8>) {
        if let Some(s) = self.lease() {
            s.set_label(label)
        }
    }
    pub fn set_cursor(&self, kind: u32) {
        if let Some(s) = self.lease() {
            s.set_cursor(kind)
        }
    }
    /// The title the window manager shows; false once closed.
    pub fn set_title(&self, title: &str) -> bool {
        // Wayland ends the connection over a message beyond 4 KB, and its strings end at a NUL.
        let title = title.split('\0').next().unwrap_or_default();
        let Some(surface) = self.lease() else { return false };
        surface.set_title(&title[..title.floor_char_boundary(2048)]);
        true
    }
    /// See [`TitleBar`]. False once closed, and where the app does not draw the title bar.
    pub fn title_bar(&self, ask: TitleBar) -> bool {
        self.lease().is_some_and(|s| s.title_bar(ask))
    }
    /// Sets the window state (0 normal, 1 maximized, 2 minimized, 3 fullscreen); false once closed.
    pub fn set_state(&self, state: u8) -> bool {
        state <= 3 && self.lease().is_some_and(|s| s.set_state(state))
    }
    /// Resizes the window's content area to `w` x `h` points; false once closed or out of bounds.
    pub fn resize(&self, w: i32, h: i32) -> bool {
        (1..=16384).contains(&w) && (1..=16384).contains(&h) && self.lease().is_some_and(|s| s.resize(w, h))
    }
    /// Brings the window to the front, restored if minimized. `action`: the activation token of the user action behind it, or an
    /// empty string if nobody gave one; None only asks for attention. False once closed, and where the display cannot be asked.
    pub fn activate(&self, action: Option<&str>) -> bool {
        // as in set_title: a longer message or a NUL would end the connection
        let action = action.map(|t| if t.len() > 2048 || t.contains('\0') { "" } else { t });
        self.lease().is_some_and(|s| s.activate(action))
    }
    pub fn present(&self, px: &[u32], w: i32, h: i32) -> bool {
        if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) || px.len() < (w * h) as usize {
            return false;
        }
        self.lease().is_some_and(|s| s.present(px, w, h))
    }
    pub fn raw(&self) -> Option<RawSurface> {
        self.lease().map(|s| s.raw())
    }
    pub fn device_size(&self) -> Option<(i32, i32)> {
        self.lease().map(|s| s.device_size())
    }
    /// Call before each Vulkan present: Wayland requests the next `wl_surface.frame`
    /// and sets the viewport (fractional scale) or buffer scale, which the swapchain's
    /// commit applies. X11 needs nothing.
    pub fn prepare_gpu_frame(&self) {
        if let Some(s) = self.lease() {
            s.prepare_gpu_frame()
        }
    }
    /// Call after a Vulkan present that went through. A skipped frame leaves the request to the next one.
    pub fn gpu_frame_presented(&self) {
        if let Some(s) = self.lease() {
            s.gpu_frame_presented()
        }
    }
    /// Call whenever T0 wakes: a new size that got no picture in time is answered without one. How long T0 may sleep before the next call.
    pub fn answer_late(&self) -> Option<Duration> {
        self.lease().and_then(|s| s.answer_late())
    }
    pub fn invalidate(&self) {
        let old = self.surface.lock().take();
        if let Some(s) = old {
            s.close();
            self.edit.router.set_ime(None);
            self.edit.router.clear();
            let ours: Arc<dyn crate::text_edit::EditPlatform> = self.edit.clone();
            session::with(&self.session, || {
                crate::text_edit::clear_platform(&ours);
                crate::a11y::detach_linux();
            });
        }
    }
    pub fn close(&self) {
        self.invalidate();
    }
}
impl Drop for Window {
    fn drop(&mut self) {
        self.invalidate();
    }
}

/// The Linux text input path without a display, for lapis's tests against
/// the real synchronous input handler: registers the edit platform in the current session,
/// feeds keys through the router and IME batches through text-input-v3's
/// `done` logic.
#[doc(hidden)]
pub struct TextInputSim {
    edit: Arc<ime::EditHooks>,
}
#[doc(hidden)]
impl TextInputSim {
    pub fn install() -> Self {
        let edit = Arc::new(ime::EditHooks::new(Arc::new(ime::Router::default())));
        crate::text_edit::set_platform(Some(edit.clone()));
        TextInputSim { edit }
    }
    /// A press and release of an app.ts key id with Lapis modifier bits (US text).
    pub fn key(&self, id: u32, mods: u32) {
        let k = ime::Key::plain(id, mods);
        self.edit.router.key_down(k.clone());
        self.edit.router.key_up(k);
    }
    /// Ctrl (or other modifiers) with a key of a layout without Latin letters: the layout's character at a US letter's place.
    pub fn key_at(&self, id: char, place: char, mods: u32) {
        let mut k = ime::Key::plain(id as u32, mods);
        k.base = keymap::command_base(k.base, place as u32);
        self.edit.router.key_down(k.clone());
        self.edit.router.key_up(k);
    }
    /// One zwp_text_input_v3 `done` (UTF-8 byte offsets, as the protocol sends them).
    pub fn ime_done(&self, preedit: Option<(&str, i32, i32)>, commit: Option<&str>, delete: Option<(u32, u32)>) {
        if let Some(h) = crate::text_edit::handler() {
            text_input::apply(
                &*h,
                text_input::Pending {
                    preedit: preedit.map(|(t, b, e)| (t.to_string(), b, e)),
                    commit: commit.map(str::to_string),
                    delete,
                },
            );
        }
    }
}
impl Drop for TextInputSim {
    fn drop(&mut self) {
        let ours: Arc<dyn crate::text_edit::EditPlatform> = self.edit.clone();
        crate::text_edit::clear_platform(&ours);
    }
}

pub(crate) use crate::pixels::to_bgra;

pub(crate) fn bgra_bytes(px: &[u32], out: &mut Vec<u8>) {
    out.clear();
    out.reserve(px.len() * 4);
    for &v in px {
        out.extend_from_slice(&to_bgra(v).to_le_bytes());
    }
}

/// Device pixels for `logical` points at a fractional scale in 120ths
/// (wp-fractional-scale-v1 rounds half away from zero).
pub(crate) fn device_px(logical: i32, scale120: u32) -> i32 {
    ((logical as i64 * scale120 as i64 + 60) / 120) as i32
}

/// The frame clock shared by the pump (producer) and T0 (`wait_vsync`).
pub(crate) struct Clock {
    state: Mutex<ClockState>,
    tick: Condvar,
}
struct ClockState {
    frames: u64,
    consumed: u64,
    /// A `wl_surface.frame` that no commit has sent off yet: it cannot fire.
    armed: bool,
    /// When the frame that carried it was committed (None: no callback on its way).
    committed: Option<Instant>,

    /// The end of the last wait.
    last_wake: Option<Instant>,
    wakes: u64,
    paused: bool,
    /// A wake can arrive between two paused waits while T0 is drawing.
    resumed: bool,
    hurried: bool,
    closed: bool,
}
impl Default for Clock {
    fn default() -> Self {
        Self {
            state: Mutex::new(ClockState {
                frames: 0,
                consumed: 0,
                armed: false,
                committed: None,
                last_wake: None,
                wakes: 0,
                paused: false,
                resumed: false,
                hurried: false,
                closed: false,
            }),
            tick: Condvar::new(),
        }
    }
}
impl Clock {
    /// A compositor frame callback (or a timer tick) arrived.
    pub(crate) fn frame(&self) {
        let mut s = self.state.lock();
        s.frames += 1;
        s.paused = false;
        (s.armed, s.committed) = (false, None);
        drop(s);
        self.tick.notify_all();
    }
    /// Ends a pause. A clock that runs keeps its pace.
    pub(crate) fn wake(&self) {
        let mut s = self.state.lock();
        s.wakes += 1;
        if std::mem::take(&mut s.paused) {
            s.resumed = true;
            self.tick.notify_all();
        }
    }
    /// Ends the wait of a clock that runs, or its next one.
    fn hurry(&self) {
        self.state.lock().hurried = true;
        self.tick.notify_all();
    }
    fn pause(&self, expected: u64) -> crate::PauseResult {
        let mut s = self.state.lock();
        if s.closed { return crate::PauseResult::Unsupported; }
        if s.wakes != expected { return crate::PauseResult::WokenConcurrently; }
        // The time until the wake is not one long frame.
        (s.paused, s.resumed, s.last_wake) = (true, false, None);
        crate::PauseResult::Paused
    }
    pub(crate) fn close(&self) {
        self.state.lock().closed = true;
        self.tick.notify_all();
    }
    /// Record a frame-callback request; false when one is already pending.
    pub(crate) fn request(&self) -> bool {
        let mut s = self.state.lock();
        let first = !s.armed && s.committed.is_none();
        s.armed |= first;
        first
    }
    /// The surface was committed with the request. The callback may have come first: then there is nothing to wait for.
    pub(crate) fn commit(&self) {
        let mut s = self.state.lock();
        if std::mem::take(&mut s.armed) {
            s.committed = Some(Instant::now());
        }
    }
    /// A requested callback that has not fired for a whole period: the surface is occluded or unmapped, or the
    /// compositor is behind. Drawing on would take the last free buffer, and the driver would then hold T0, and with it
    /// everything that waits for a frame, until the window is seen again. No commit pending is not occlusion:
    /// an idle surface simply drew nothing (N1), or the swapchain had no image and skipped the frame.
    pub(crate) fn occluded(&self, period: Duration) -> bool {
        self.state.lock().committed.is_some_and(|t| t.elapsed() >= period)
    }
    /// Only paused waits use the limit. Expiry leaves the clock paused and T0 accounts for the entire gap.
    /// A clock closed earlier (the display server went away) keeps T0's pace until it is stopped.
    pub(crate) fn wait(&self, period: Duration, limit: Option<Duration>) -> (f64, bool) {
        let mut s = self.state.lock();
        if s.closed {
            drop(s);
            std::thread::sleep(period);
            return (0., false);
        }
        if s.paused || s.resumed {
            let deadline = limit.and_then(|d| Instant::now().checked_add(d));
            while s.paused && s.frames == s.consumed && !s.closed {
                if let Some(end) = deadline {
                    if Instant::now() >= end { return (0., true); }
                    self.tick.wait_until(&mut s, end);
                } else {
                    self.tick.wait(&mut s);
                }
            }
            (s.paused, s.resumed, s.hurried) = (false, false, false);
            s.consumed = s.frames;
            if s.closed { return (0., false); }
            s.last_wake = Some(Instant::now());
            return (period.as_secs_f64() * 1e3, false);
        }
        let deadline = Instant::now() + period;
        // A frame that arrived since the previous wake counts at once.
        while s.frames == s.consumed && !s.hurried && !s.closed {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            self.tick.wait_for(&mut s, deadline - now);
        }
        if s.closed {
            return (0., false);
        }
        (s.consumed, s.hurried) = (s.frames, false);
        let now = Instant::now();
        let dt = s.last_wake.map_or(period, |t| now - t);
        s.last_wake = Some(now);
        (dt.as_secs_f64() * 1e3, false)
    }
}

/// The display server went away under an open window: nothing can ask the owner to
/// keep it, so the session closes and T0 stops with it.
pub(crate) fn lost(clock: &Clock, session: &WindowHostEndpoint) {
    clock.close();
    session.finish_close();
}

/// Logical metrics a pump publishes after configure / scale changes.
pub(crate) fn publish(session: &WindowHostEndpoint, w: f64, h: f64, scale: f64, fps: f64, primary_pointer: u8, window_state: u8) {
    let scheme = scheme::current();
    crate::metrics::publish_view(
        session,
        crate::metrics::View {
            width: w as f32,
            height: h as f32,
            scale: scale as f32,
            fps: fps as f32,
            text_scale: 1.,
            dark: scheme.as_ref().is_some_and(|s| s.dark),
            foreground: session.window_key.load(std::sync::atomic::Ordering::Relaxed),
            primary_pointer,
            can_hover: primary_pointer == 0,
            window_state,
            ..Default::default()
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    #[test]
    fn window_name_is_the_program_file_name() {
        use std::path::Path;
        assert_eq!(name_of(Some(Path::new("/opt/app/写作"))), "写作");
        assert_eq!(name_of(Some(Path::new("/opt/org.example.Notes"))), "org.example.Notes");
        assert_eq!(name_of(None), "Lapis");
    }

    #[test]
    fn protocol_selection_prefers_wayland_and_honours_the_override() {
        let s = |v: &str| Some(OsString::from(v));
        let pick = |f: Option<OsString>, w: Option<OsString>, x: Option<OsString>| {
            choose(f.as_deref(), w.as_deref(), x.as_deref())
        };
        assert_eq!(pick(None, s("wayland-0"), s(":0")), Ok(Protocol::Wayland));
        assert_eq!(pick(None, None, s(":0")), Ok(Protocol::X11));
        assert_eq!(pick(None, s(""), s(":0")), Ok(Protocol::X11));
        assert_eq!(pick(s("x11"), s("wayland-0"), s(":0")), Ok(Protocol::X11));
        assert_eq!(pick(s("wayland"), None, None), Ok(Protocol::Wayland));
        assert!(pick(None, None, None).is_err());
        assert!(pick(s("mir"), s("wayland-0"), None).is_err());
    }

    #[test]
    fn pixels_swizzle_to_argb8888_little_endian() {
        // R=0x11 G=0x22 B=0x33 A=0x44 in memory order.
        let rgba = u32::from_le_bytes([0x11, 0x22, 0x33, 0x44]);
        let mut out = Vec::new();
        bgra_bytes(&[rgba, 0], &mut out);
        assert_eq!(out, [0x33, 0x22, 0x11, 0x44, 0, 0, 0, 0]);
    }

    #[test]
    fn fractional_scale_rounds_half_away_from_zero() {
        assert_eq!(device_px(100, 120), 100);
        assert_eq!(device_px(100, 150), 125);
        assert_eq!(device_px(101, 150), 126); // 126.25 rounds down
        assert_eq!(device_px(101, 180), 152); // 151.5 rounds up
        assert_eq!(device_px(640, 180), 960);
        assert_eq!(device_px(3, 140), 4); // 3.5 rounds up
    }

    /// An idle surface that requested no frame callback is not
    /// occluded; the first dirty frame after a long idle must be drawn.
    #[test]
    fn idle_surface_without_a_pending_callback_stays_shown() {
        let period = Duration::from_millis(10);
        let clock = Clock::default();
        clock.frame();
        std::thread::sleep(period * 4);
        assert!(!clock.occluded(period), "idle after the last callback is not occlusion");
        // The first dirty frame requests a callback and is drawn at once.
        assert!(clock.request());
        assert!(!clock.request(), "one callback pending at a time");
        clock.commit();
        assert!(!clock.request(), "one callback pending at a time");
        assert!(!clock.occluded(period));
        // No callback: occluded until one arrives.
        std::thread::sleep(period * 4);
        assert!(clock.occluded(period));
        clock.frame();
        assert!(!clock.occluded(period));
    }

    /// One frame is drawn without an answer from the compositor, never a second.
    #[test]
    fn a_frame_nobody_shows_is_the_last_one_drawn() {
        let period = Duration::from_millis(10);
        let clock = Clock::default();
        clock.request();
        clock.commit();
        clock.wait(period, None);
        assert!(clock.occluded(period));
        clock.frame();
        clock.wait(period, None);
        assert!(!clock.occluded(period), "shown again: the next frame is drawn");
    }

    /// The swapchain had no image (a resize): nothing was committed, so no callback comes, and the next frame must be drawn.
    #[test]
    fn a_skipped_frame_does_not_hide_the_window() {
        let period = Duration::from_millis(10);
        let clock = Clock::default();
        assert!(clock.request());
        std::thread::sleep(period * 2);
        assert!(!clock.occluded(period));
        assert!(!clock.request(), "the request waits for the next commit");
        clock.commit();
        std::thread::sleep(period * 2);
        assert!(clock.occluded(period), "committed and not shown");
        // The callback can come before the present returns.
        clock.frame();
        clock.request();
        clock.frame();
        clock.commit();
        std::thread::sleep(period * 2);
        assert!(!clock.occluded(period));
    }

    /// A window at rest does not wake its thread sixty times a second.
    #[test]
    fn a_paused_clock_waits_for_a_wake_a_callback_or_the_end() {
        use crate::PauseResult::*;
        let period = Duration::from_millis(5);
        for end in [Clock::wake, Clock::frame, Clock::close] {
            let clock = Arc::new(Clock::default());
            assert_eq!(clock.pause(0), Paused);
            let other = clock.clone();
            let ender = std::thread::spawn(move || {
                std::thread::sleep(period * 20);
                end(&other);
            });
            let t = Instant::now();
            let (dt, expired) = clock.wait(period, None);
            assert!(!expired);
            assert!(t.elapsed() >= period * 19, "it went on by itself after {:?}", t.elapsed());
            assert!(dt <= 5., "the rest counts as one frame of {dt} ms");
            ender.join().unwrap();
            let t = Instant::now();
            clock.wait(period, None);
            assert!(t.elapsed() >= period.mul_f64(0.9) && t.elapsed() < period * 19, "back to its pace");
        }
        let clock = Clock::default();
        clock.wake();
        assert_eq!(clock.pause(0), WokenConcurrently, "the last frame has not seen that wake");
        assert_eq!(clock.pause(1), Paused);
        clock.close();
        assert_eq!(clock.pause(1), Unsupported);
    }

    /// The first picture of a new size does not wait for the next tick.
    #[test]
    fn a_running_clock_ends_one_wait_for_whoever_is_in_a_hurry() {
        let clock = Arc::new(Clock::default());
        let long = Duration::from_secs(60);
        clock.wake();
        clock.hurry();
        clock.wait(long, None);
        assert!(!clock.state.lock().hurried);
        let other = clock.clone();
        let hurry = std::thread::spawn(move || other.hurry());
        clock.wait(long, None);
        hurry.join().unwrap();
        let t = Instant::now();
        clock.wait(Duration::from_millis(20), None);
        assert!(t.elapsed() >= Duration::from_millis(19), "back to its pace");
    }

    #[test]
    fn an_expired_wait_keeps_the_pause_and_a_wake_during_paint_ends_it() {
        let period = Duration::from_millis(16);
        for end in [Clock::wake, Clock::frame] {
            let clock = Clock::default();
            assert_eq!(clock.pause(0), crate::PauseResult::Paused);
            for _ in 0..3 {
                assert_eq!(clock.wait(period, Some(Duration::ZERO)), (0., true));
                let s = clock.state.lock();
                assert!(s.paused && s.last_wake.is_none());
                assert_eq!(s.wakes, 0);
            }
            end(&clock);
            {
                let s = clock.state.lock();
                assert!(!s.paused && (s.resumed || s.frames != s.consumed));
            }
            assert_eq!(clock.wait(period, Some(Duration::ZERO)), (16., false));
            let s = clock.state.lock();
            assert_eq!(s.consumed, s.frames);
            assert!(!s.resumed);
        }
    }

    #[test]
    fn clock_waits_one_period_without_frames_and_wakes_on_a_frame() {
        let clock = Arc::new(Clock::default());
        let t = Instant::now();
        clock.wait(Duration::from_millis(20), None);
        assert!(t.elapsed() >= Duration::from_millis(19));
        let c = clock.clone();
        let producer = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(5));
            c.frame();
        });
        let t = Instant::now();
        clock.wait(Duration::from_secs(5), None);
        assert!(t.elapsed() < Duration::from_secs(4));
        producer.join().unwrap();
        clock.close();
        let t = Instant::now();
        assert_eq!(clock.wait(Duration::from_millis(20), None), (0., false));
        assert!(t.elapsed() >= Duration::from_millis(19), "a closed clock must not spin");
    }
}
