//! The Activity's one surface, as OS Main (the Android UI thread) sees it.
//! Main is the sole writer of the surface slot and of the session's metrics;
//! T0 only leases. No mutex guard is held across an NDK call, a listener
//! call or a wait.
use super::events::{self, Config, Contacts, Motion, Out, DESTROYED, RESUMED};
use super::ndk::{self, NativeWindow};
use super::SurfaceListener;
use crate::session::{self, WindowHostEndpoint};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock};
use parking_lot::Mutex;
use std::time::{Duration, Instant};

/// SurfaceDestroyed waits at most this long for T0 to let go.
const DRAIN: Duration = Duration::from_millis(250);

#[derive(Default)]
pub(crate) struct Host {
    pub(crate) menu: Mutex<Option<(u64, crate::menu::Menu)>>,
    pub(crate) input: Mutex<super::ime::Binding>,
    surface: Mutex<Option<(i64, Arc<NativeWindow>)>>,
    /// Bumped by every attach and destroy (RawSurface::Android's epoch).
    epoch: AtomicU64,
    /// CPU locks (LockedBuffer) in flight on T0.
    inflight: AtomicU32,
    session: Mutex<Option<Arc<WindowHostEndpoint>>>,
    listener: Mutex<Option<Arc<dyn SurfaceListener>>>,
    /// Guards the configuration and serializes metrics publication, so the
    /// seqlock keeps one writer at a time (Main, or T1 binding a window).
    config: Mutex<Config>,
    contacts: Mutex<Contacts>,
    lifecycle: AtomicU32,
    started: AtomicBool,
    locale: Mutex<String>,
}

pub(crate) static HOST: LazyLock<Host> = LazyLock::new(Host::default);


impl Host {
    pub(crate) fn foreground(&self) -> bool {
        self.lifecycle.load(Ordering::Acquire) == RESUMED
    }
    /// Whether frames may go to the surface. The window, its CPU locks and the swapchain all ask here.
    pub(crate) fn shows(&self) -> bool {
        events::shows(self.lifecycle.load(Ordering::Acquire))
    }
    pub(crate) fn visible(&self) -> bool {
        self.shows() && self.surface.lock().is_some()
    }
    pub(crate) fn config(&self) -> Config {
        *self.config.lock()
    }
    pub(crate) fn epoch(&self) -> u64 {
        self.epoch.load(Ordering::Acquire)
    }
    pub(crate) fn lease(&self) -> Option<Arc<NativeWindow>> {
        self.surface.lock().as_ref().map(|(_, w)| w.clone())
    }
    pub(crate) fn locale(&self) -> String {
        self.locale.lock().clone()
    }
    pub(crate) fn set_listener(&self, l: Option<Arc<dyn SurfaceListener>>) {
        *self.listener.lock() = l;
    }
    fn listener(&self) -> Option<Arc<dyn SurfaceListener>> {
        self.listener.lock().clone()
    }
    pub(crate) fn session(&self) -> Option<Arc<WindowHostEndpoint>> {
        self.session.lock().clone()
    }

    /// T1 (`Window::open`): one window per Activity surface.
    pub(crate) fn bind(&self, s: Arc<WindowHostEndpoint>) -> Result<(), &'static str> {
        {
            let mut slot = self.session.lock();
            if slot.is_some() {
                return Err("the Android activity already has a window");
            }
            *slot = Some(s);
        }
        self.publish();
        super::jni::notify_window();
        Ok(())
    }
    pub(crate) fn unbind(&self, s: &Arc<WindowHostEndpoint>) {
        let mut slot = self.session.lock();
        if slot.as_ref().is_some_and(|b| Arc::ptr_eq(b, s)) {
            *slot = None;
            self.menu.lock().take();
        }
        drop(slot);
        super::jni::notify_window();
        ndk::wake_t0();
    }

    fn publish(&self) {
        let Some(s) = self.session() else { return };
        let changed = {
            let config = self.config.lock();
            if config.width_px <= 0. || config.height_px <= 0. {
                return;
            }
            let seq = s.metrics().map(|m| m.seq);
            crate::metrics::publish_view(&s, config.view(self.foreground()));
            s.metrics().map(|m| m.seq) != seq
        };
        if changed {
            s.wake();
            ndk::wake_t0();
        }
    }

    fn deliver(&self, out: Vec<Out>) {
        let Some(s) = self.session() else { return };
        session::with(&s, || {
            for o in out {
                match o {
                    Out::Pointer(p) => crate::input::lith_platform_pointer(p),
                    Out::Mouse { kind, id, mods, x, y } => crate::input::push_input(kind, id, mods, x, y),
                    Out::Key { kind, key, mods, code } => crate::input::push_input(kind, key.into(), mods, 0., code.into()),
                }
            }
        });
    }

    /// T0: an in-flight CPU lock of the current surface (released by the guard).
    pub(crate) fn begin_lock(&self) -> Option<(Arc<NativeWindow>, Inflight<'_>)> {
        self.inflight.fetch_add(1, Ordering::SeqCst);
        let guard = Inflight(&self.inflight);
        let w = self.lease()?;
        if !self.shows() {
            return None;
        }
        Some((w, guard))
    }
}

pub(crate) struct Inflight<'a>(&'a AtomicU32);
impl Drop for Inflight<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

// ───────── natives (OS Main unless noted) ─────────

/// `nativeStart`: runs the library form's `lith_ts_main` on T1, an 8 MiB
/// pthread (Android's default 1 MiB worker stack is too small).
pub(crate) fn start() -> i32 {
    if HOST.started.swap(true, Ordering::AcqRel) {
        return 1;
    }
    let Some(entry) = ndk::ts_main() else {
        HOST.started.store(false, Ordering::Release);
        return -1;
    };
    let spawned = std::thread::Builder::new()
        .name("lith-ui".into())
        .stack_size(8 << 20)
        .spawn(move || {
            static ARGV0: &[u8] = b"lith\0";
            let argv = [ARGV0.as_ptr(), std::ptr::null()];
            let code = entry(1, argv.as_ptr());
            super::jni::notify_exit(code);
        });
    if spawned.is_err() {
        HOST.started.store(false, Ordering::Release);
        return -2;
    }
    0
}

/// surfaceCreated (`w == h == 0`) and surfaceChanged.
pub(crate) fn surface_changed(env: *mut c_void, surface: *mut c_void, w: i32, h: i32, owner_ptr: i64) {
    let Some(nw) = NativeWindow::from_surface(env, surface) else { return };
    {
        let mut slot = HOST.surface.lock();
        if let Some((owner, c)) = slot.as_mut() {
            if c.raw() == nw.raw() {
                if owner_ptr != 0 {
                    *owner = owner_ptr;
                }
                drop(slot);
                drop(nw); // the extra reference fromSurface took
                if let (Some(l), true) = (HOST.listener(), w > 0 && h > 0) {
                    l.resized(w, h);
                }
                return;
            }
        }
    }
    let (sw, sh) = if w > 0 && h > 0 { (w, h) } else { nw.size() };
    let raw = nw.raw();
    let ptr = if owner_ptr != 0 { owner_ptr } else { HOST.input.lock().current_ptr() };
    let old = HOST.surface.lock().replace((ptr, Arc::new(nw)));
    HOST.epoch.fetch_add(1, Ordering::AcqRel);
    drop(old);
    if let Some(l) = HOST.listener() {
        l.attached(raw, sw, sh);
    }
}

/// surfaceDestroyed: the window must be released before this returns.
/// Generation stop, then a bounded wait for T0 (listener = the GPU path,
/// `inflight` = CPU locks); T0 drops any lease it still holds on its own.
pub(crate) fn surface_destroyed(ptr: i64) {
    let old = {
        let mut slot = HOST.surface.lock();
        if ptr != 0 && slot.as_ref().is_some_and(|(owner, _)| *owner != 0 && *owner != ptr) {
            return;
        }
        slot.take()
    };
    HOST.menu.lock().take();
    HOST.epoch.fetch_add(1, Ordering::AcqRel);
    let start = Instant::now();
    if let Some(l) = HOST.listener() {
        l.destroying(DRAIN);
    }
    let mut spins = 0u32;
    while HOST.inflight.load(Ordering::SeqCst) != 0 && start.elapsed() < DRAIN {
        spins += 1;
        if spins < 64 {
            std::thread::yield_now();
        } else {
            std::thread::sleep(Duration::from_micros(200));
        }
    }
    let mut out = Vec::new();
    HOST.contacts.lock().cancel_all(0, &mut out);
    HOST.deliver(out);
    drop(old);
}

pub(crate) fn lifecycle(state: i32) {
    let state = state.clamp(0, DESTROYED as i32) as u32;
    let was = HOST.lifecycle.swap(state, Ordering::AcqRel);
    if was == state {
        return;
    }
    if let Some(l) = HOST.listener() {
        l.lifecycle();
    }
    HOST.publish();
    if state == DESTROYED {
        if let Some(s) = HOST.session() {
            s.finish_close();
        }
    }
}

pub(crate) fn metrics(values: &[f32]) {
    HOST.config.lock().merge(values);
    HOST.publish();
}

pub(crate) fn set_locale(tags: String) {
    if std::mem::replace(&mut *HOST.locale.lock(), tags.clone()) == tags { return; }
    if let Some(l) = HOST.listener() { l.locale(tags); }
    if let Some(s) = HOST.session() { s.fonts_changed(); }
}

/// WindowInsetsAnimation progress (or a settled IME inset): each frame
/// retargets the keyboard transition with zero duration.
pub(crate) fn ime_inset(bottom_px: f32) {
    let bottom = if bottom_px.is_finite() { bottom_px.max(0.) } else { 0. };
    let mut config = HOST.config.lock();
    let prev = std::mem::replace(&mut config.ime_px, bottom);
    let Some(s) = HOST.session() else { return };
    let (w, h) = config.points();
    if w <= 0. || h <= 0. {
        return;
    }
    let end = config.ime_rect(bottom);
    if s.metrics().is_some_and(|m| m.keyboard.occlusion_rect == end) {
        return;
    }
    let begin = match config.ime_rect(prev) {
        [0., 0., 0., 0.] => [0., h, w, 0.],
        r => r,
    };
    let seq = s.metrics().map(|m| m.seq);
    crate::metrics::publish_keyboard(&s, begin, end, 0.);
    let changed = s.metrics().map(|m| m.seq) != seq;
    drop(config);
    if changed {
        s.wake();
        ndk::wake_t0();
    }
}

pub(crate) fn motion(m: &Motion<'_>) {
    let density = HOST.config.lock().density;
    let mut out = Vec::new();
    HOST.contacts.lock().motion(m, density, &mut out);
    HOST.deliver(out);
}

/// AXIS_HSCROLL / AXIS_VSCROLL notches (vertical positive = away from the
/// user); one notch is three 16-point lines, as on Linux.
pub(crate) fn scroll(x: f32, y: f32, h: f32, v: f32, meta: i32) {
    let Some(s) = HOST.session() else { return };
    let density = HOST.config.lock().density;
    let (x, y) = ((x / density) as f64, (y / density) as f64);
    let (dx, dy) = (h as f64 * 48., -v as f64 * 48.);
    if !(x.is_finite() && y.is_finite() && dx.is_finite() && dy.is_finite()) {
        return;
    }
    session::with(&s, || crate::input::lith_platform_wheel(x, y, dx, dy, 0, 0, events::mods(meta)));
}

pub(crate) fn key(ptr: i64, action: i32, code: i32, unicode: i32, meta: i32) -> bool {
    // with a window open, keys take the edit platform's router (editing commands, the IME step, TS).
    if let Some(handled) = super::ime::key(ptr, action, code, unicode, meta) {
        return handled;
    }
    if !HOST.input.lock().owns(ptr) { return false; }
    match events::key_event(action, code, unicode, meta) {
        Some(e) if HOST.session().is_some() => {
            HOST.deliver(vec![e]);
            true
        }
        _ => false,
    }
}

/// 0 no window, 1 a window, 2 a window with something in it that takes Back (firmware `LapisNative.onWindow`).
pub(crate) fn window_state() -> i32 {
    HOST.session().map_or(0, |s| 1 + i32::from(s.back.can_consume()))
}

/// Keep the existing dispatcher registered for the terminal close request.
pub(crate) fn back(phase: i32, progress: f32, edge: i32) -> bool {
    let Some(s) = HOST.session() else { return false };
    if phase == 0 { return false; }
    if session::with(&s, || crate::back::lith_back(phase, progress.into(), edge == 1)) {
        return true;
    }
    if phase != 5 { return false; }
    s.request_close();
    true
}
