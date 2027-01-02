//! Android Surface Kernel (API 29+). NDK for the data plane
//! (ANativeWindow, T0's ALooper + AChoreographer, AFontMatcher) through one
//! `dlopen("libandroid.so")` table — no C glue, no link-time NDK — and the
//! fixed SurfaceView firmware (`crates/lapis-host/android/`) for what the NDK
//! lacks (surface lifecycle, MotionEvent / KeyEvent, insets, IME, TalkBack).
//!
//! The window keeps `linux::Window`'s contract, so Lapis selects it by cfg
//! alone. An Activity has one surface: `Window::open` (T1) binds the current
//! session to it, and the surface itself comes and goes with the Activity
//! (`SurfaceListener`). lapis-gpu depends on this crate, so the kernel exposes
//! primitives only (the raw `ANativeWindow*`, `LockedBuffer`, the listener);
//! the `SurfaceControl` / `FrameSink` glue lives in crates/lapis.
//!
//! Pure parts (`events`, the accessibility and IME mappings and their JNI seams
//! over lith-core's fake env) also build on the host for tests.
// TalkBack (AccessibilityNodeProvider) over the AccessKit tree.
#[cfg(any(target_os = "android", all(test, target_os = "linux")))]
pub(crate) mod a11y;
pub(crate) mod events;
#[cfg(target_os = "android")]
mod host;
// the soft keyboard (InputConnection) over the session's synchronous text input.
#[cfg(any(target_os = "android", all(test, target_os = "linux")))]
pub(crate) mod ime;
#[cfg(all(test, not(any(target_os = "android", target_os = "linux"))))]
#[allow(dead_code)]
#[path = "ime/model.rs"]
mod ime_model;
pub(crate) mod jni;
#[cfg(target_os = "android")]
mod ndk;

#[cfg(target_os = "android")]
pub use self::window::*;

/// What the Vulkan swapchain needs (`RawWindow::Android`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RawSurface {
    /// `ANativeWindow*`, valid until the kernel's `SurfaceListener::destroying`
    /// returns for `epoch`.
    Android { window: *mut std::ffi::c_void, epoch: u64 },
}

/// The surface lifecycle on OS Main, for the presenter that owns a
/// `SurfaceControl` (lapis glue). Every call is on the Android UI thread.
pub trait SurfaceListener: Send + Sync {
    /// A new `ANativeWindow*` of `width` x `height` device pixels.
    fn attached(&self, window: *mut std::ffi::c_void, width: i32, height: i32);
    /// surfaceChanged on the same window.
    fn resized(&self, width: i32, height: i32);
    /// The Activity resumed, paused or stopped: ask [`shows`] again.
    fn lifecycle(&self);
    /// The user changed the system's languages: `Window::locale` as it is now.
    fn locale(&self, tags: String);
    /// surfaceDestroyed: stop using the window; return once T0 let go, or
    /// after `timeout` (T0 then drops it on its own at the epoch mismatch).
    fn destroying(&self, timeout: std::time::Duration) -> bool;
}

/// Whether the Activity shows: resumed, or paused with another one over a part of it.
#[cfg(target_os = "android")]
pub fn shows() -> bool {
    host::HOST.shows()
}

/// Only the live window's current node bindings count. A slot may outlive a window or a binding.
#[cfg(target_os = "android")]
pub fn shows_external(slot: u32) -> bool {
    host::HOST.visible() && host::HOST.session().is_some_and(|s| s.slots.snapshot().external().any(|id| id == slot))
}

#[cfg(target_os = "android")]
mod window {
    use super::host::HOST;
    use super::ndk::{self, Buffer, NativeWindow};
    use super::{RawSurface, SurfaceListener};
    use crate::session::{self, WindowHostEndpoint};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    pub use crate::input::{drain_inputs, push_input, Input, LithPointerSample, Wheel};
    /// Wakes T0 out of its wait for the next frame.
    pub use super::ndk::wake_t0 as wake;
    /// The process JavaVM* (null before JNI_OnLoad), for lith-core's JNI bridge.
    pub use super::jni::java_vm;

    /// The system bars lie over the interface: their icons follow its color scheme.
    pub fn color_scheme(dark: bool) {
        super::jni::color_scheme(dark);
    }

    /// The system locales, most preferred first (comma separated BCP 47 tags of `LocaleList.getDefault()`).
    pub fn locale() -> String {
        HOST.locale()
    }

    pub struct Window {
        session: Arc<WindowHostEndpoint>,
        open: AtomicBool,
        ime: Arc<super::ime::Ime>,
    }

    impl Window {
        /// Binds the current session to the Activity's surface. `w` / `h`
        /// are validated for the shared contract; the Activity sizes the
        /// surface. `clear` is unused: a CPU fill would connect the window
        /// to the CPU producer and block a later Vulkan swapchain.
        pub fn open(w: i32, h: i32, _clear: u32) -> Result<Self, &'static str> {
            if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) {
                return Err("invalid window size");
            }
            ndk::ndk()?;
            let session = session::current();
            HOST.bind(session.clone())?;
            crate::a11y::attach_android();
            let ime = super::ime::Ime::attach(session.clone());
            HOST.input.lock().open(&ime);
            Ok(Self { session, ime, open: AtomicBool::new(true) })
        }
        fn is_open(&self) -> bool {
            self.open.load(Ordering::Acquire)
        }
        /// `DisplayMetrics.density`, at least 1 (the shared contract).
        pub fn scale(&self) -> f64 {
            (HOST.config().density as f64).max(1.)
        }
        pub fn fps(&self) -> f64 {
            HOST.config().refresh_hz as f64
        }
        pub fn visible(&self) -> bool {
            self.is_open() && HOST.visible()
        }
        /// T0: blocks until the next AChoreographer frame (at most one display
        /// period) and returns the ms since the previous wake. 0 once closed.
        pub fn wait_vsync(&self, _limit: Option<Duration>) -> (f64, bool) {
            if !self.is_open() {
                return (0., false);
            }
            let fps = self.fps().clamp(1., 1000.);
            let dt = ndk::wait_vsync(Duration::try_from_secs_f64(1. / fps).unwrap_or(Duration::from_millis(16)));
            // Session focus changes without an edit effect, T1's rewrites, geometry: the soft keyboard follows per frame.
            super::ime::frame(&self.ime);
            (if self.is_open() { dt } else { 0. }, false)
        }
        /// Pointer icons need `View.setPointerIcon` (Java); not wired yet.
        pub fn haptic(&self, kind: u32) { super::jni::haptic(self.session.id, kind); }
        pub fn popup_menu(&self, menu: crate::menu::Menu) -> bool {
            super::jni::popup_menu(self.session.id, menu)
        }
        pub fn set_title(&self, title: &str) -> bool {
            self.is_open() && super::jni::set_title(title)
        }
        pub fn protect_from_capture(&self, on: bool) -> u32 {
            if !self.is_open() { return 0; }
            if super::jni::set_capture_protection(on) { 1 } else { 3 }
        }
        pub fn set_cursor(&self, _kind: u32) {}
        /// CPU present: premultiplied RGBA8 (memory R, G, B, A) into a
        /// `WINDOW_FORMAT_RGBA_8888` buffer (SurfaceFlinger composites it
        /// premultiplied), scaled by the compositor to the view.
        pub fn present(&self, px: &[u32], w: i32, h: i32) -> bool {
            if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) || px.len() < (w * h) as usize {
                return false;
            }
            let Some(mut b) = self.lock(w, h) else { return false };
            let (row, stride) = (w as usize * 4, b.stride());
            let dst = b.bytes();
            for (y, src) in px.chunks_exact(w as usize).take(h as usize).enumerate() {
                for (d, s) in dst[y * stride..y * stride + row].chunks_exact_mut(4).zip(src) {
                    d.copy_from_slice(&s.to_le_bytes());
                }
            }
            b.post()
        }
        /// T0: locks a `w` x `h` RGBA_8888 buffer of the current surface
        /// (`ANativeWindow_lock`); `None` without a live, visible surface.
        pub fn lock(&self, w: i32, h: i32) -> Option<LockedBuffer<'static>> {
            if !self.is_open() || !(1..=16384).contains(&w) || !(1..=16384).contains(&h) {
                return None;
            }
            let (window, inflight) = HOST.begin_lock()?;
            let buffer = window.lock(w, h)?;
            let b = LockedBuffer { window, buffer, _inflight: inflight, posted: false };
            // A geometry change not yet applied: drop (unlock) rather than overrun.
            (b.width() == w as u32 && b.height() == h as u32).then_some(b)
        }
        pub fn raw(&self) -> Option<RawSurface> {
            let epoch = HOST.epoch();
            let w = HOST.lease().filter(|_| self.is_open())?;
            Some(RawSurface::Android { window: w.raw(), epoch })
        }
        pub fn device_size(&self) -> Option<(i32, i32)> {
            HOST.lease().filter(|_| self.is_open()).map(|w| w.size())
        }
        /// The presenter that owns the GPU path's `SurfaceControl` (lapis glue).
        pub fn set_listener(&self, listener: Arc<dyn SurfaceListener>) {
            HOST.set_listener(Some(listener));
        }
        /// The system locales (BCP 47 list from `LocaleList.getDefault()`), for
        /// text_harfrust's `set_locale` (lapis glue).
        pub fn locale(&self) -> String {
            HOST.locale()
        }
        pub fn invalidate(&self) {
            if self.open.swap(false, Ordering::AcqRel) {
                HOST.set_listener(None);
                session::with(&self.session, crate::a11y::detach_android);
                super::ime::Ime::detach(&self.ime);
                HOST.unbind(&self.session);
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

    /// AFontMatcher (API 29): the system font file and collection index for
    /// `family` / `weight` / `italic` covering the start of `text` in
    /// `locales`, and how many UTF-16 units of `text` it covers.
    pub fn font_match(family: &str, weight: u16, italic: bool, locales: &str, text: &str) -> Option<(String, u32, usize)> {
        ndk::font_match(family, weight, italic, locales, text)
    }

    /// A locked `ANativeWindow` buffer: `height()` rows of `stride()` bytes,
    /// RGBA_8888. `post` (or drop) unlocks and queues it.
    pub struct LockedBuffer<'a> {
        window: Arc<NativeWindow>,
        buffer: Buffer,
        _inflight: super::host::Inflight<'a>,
        posted: bool,
    }
    impl LockedBuffer<'_> {
        pub fn width(&self) -> u32 {
            self.buffer.width as u32
        }
        pub fn height(&self) -> u32 {
            self.buffer.height as u32
        }
        /// Row pitch in bytes.
        pub fn stride(&self) -> usize {
            self.buffer.stride as usize * 4
        }
        /// RGBX_8888 when the surface is opaque (alpha ignored).
        pub fn opaque(&self) -> bool {
            self.buffer.format == ndk::FORMAT_RGBX_8888
        }
        pub fn bytes(&mut self) -> &mut [u8] {
            ndk::buffer_bytes(&mut self.buffer)
        }
        pub fn post(mut self) -> bool {
            self.posted = true;
            self.window.unlock_and_post()
        }
    }
    impl Drop for LockedBuffer<'_> {
        fn drop(&mut self) {
            if !self.posted {
                self.window.unlock_and_post();
            }
        }
    }
}

#[cfg(all(test, any(target_os = "linux", target_os = "android")))]
fn check_natives(java: &str, methods: &[lith_core::jni::sys::JNINativeMethod]) {
    fn desc(t: &str) -> String {
        match t.trim() {
            "long" => "J".into(),
            "int" => "I".into(),
            "float" => "F".into(),
            "boolean" => "Z".into(),
            "void" => "V".into(),
            "String" => "Ljava/lang/String;".into(),
            t if t.ends_with("[]") => format!("[{}", desc(&t[..t.len() - 2])),
            other => panic!("unmapped Java type {other}"),
        }
    }
    let mut declared = Vec::new();
    for line in java.lines().filter(|l| l.contains(" static native ")) {
        let decl = line.split(" static native ").nth(1).unwrap().trim_end_matches(';');
        let (head, params) = decl.split_once('(').unwrap();
        let (ret, name) = head.trim().rsplit_once(' ').unwrap();
        let params: String = params.trim_end_matches(')').split(',').filter(|p| !p.trim().is_empty()).map(|p| desc(p.trim().rsplit_once(' ').unwrap().0)).collect();
        declared.push((name.to_owned(), format!("({params}){}", desc(ret))));
    }
    let table: Vec<(String, String)> = methods
        .iter()
        // the table holds 'static C string literals
        .map(|m| unsafe { (std::ffi::CStr::from_ptr(m.name).to_str().unwrap().to_owned(), std::ffi::CStr::from_ptr(m.signature).to_str().unwrap().to_owned()) })
        .collect();
    assert_eq!(declared, table);
}
