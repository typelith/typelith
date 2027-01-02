//! A retained endpoint travels with each window, callback and compositor.
//! TLS selects a scope only. Nested native callbacks restore their caller.
use std::{
    any::Any,
    cell::RefCell,
    marker::PhantomData,
    rc::Rc,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, OnceLock,
    },
};
use parking_lot::Mutex;

pub struct WindowHostEndpoint {
    pub id: u64,
    pub slots: crate::platform_view::Registry,
    pub scene: AtomicU64,
    #[cfg(any(target_os = "ios", test))]
    scenes: Mutex<Option<Arc<dyn Fn(f64) + Send + Sync>>>,
    unbound: bool,
    pub window_key: AtomicBool,
    native_window: AtomicU64,
    #[cfg(target_os = "macos")]
    pub(crate) surface: Mutex<std::sync::Weak<crate::apple_window::Context>>,
    pub(crate) metrics: crate::metrics::Store,
    pub(crate) size: crate::size_sync::SizeSync,
    pub(crate) edit: crate::text_edit::SurfaceTextContext,
    pub(crate) ax: crate::a11y::State,
    #[cfg(any(target_vendor = "apple", target_os = "linux", windows, target_os = "android", test))]
    pub back: crate::back::BackBinding,
    #[cfg(any(target_vendor = "apple", target_os = "linux", windows, target_os = "android", test))]
    pub(crate) input: crate::input::Inputs,
    ui: OnceLock<Arc<dyn Any + Send + Sync>>,
    close: Mutex<Close>,
    wake: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    /// Level-triggered wake: set by every wake, consumed by the
    /// compositor once per frame. A pending request always yields a notified
    /// frame, however long the compositor has been idle.
    frame_request: AtomicBool,
    /// The system's fonts are chosen differently now (its languages changed): text on the screen is stale.
    fonts_changed: AtomicBool,
}
#[derive(Default)]
enum Close {
    #[default]
    Pending,
    Requested,
    Forced,
    Installed(CloseHooks),
    Asked(CloseHooks),
    Delivered,
}
struct CloseHooks {
    ask: Option<Arc<dyn Fn() + Send + Sync>>,
    deliver: Box<dyn FnOnce() + Send>,
}
impl Default for WindowHostEndpoint {
    fn default() -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        Self {
            unbound: false,
            slots: Default::default(),
            scene: AtomicU64::new(0),
            #[cfg(any(target_os = "ios", test))]
            scenes: Mutex::new(None),
            id: NEXT.fetch_add(1, Ordering::Relaxed),
            window_key: AtomicBool::new(true),
            native_window: AtomicU64::new(0),
            #[cfg(target_os = "macos")]
            surface: Default::default(),
            metrics: Default::default(),
            size: Default::default(),
            edit: Default::default(),
            ax: Default::default(),
            #[cfg(any(target_vendor = "apple", target_os = "linux", windows, target_os = "android", test))]
            back: Default::default(),
            #[cfg(any(target_vendor = "apple", target_os = "linux", windows, target_os = "android", test))]
            input: Default::default(),
            ui: OnceLock::new(),
            close: Mutex::default(),
            wake: Mutex::new(None),
            frame_request: AtomicBool::new(false),
            fonts_changed: AtomicBool::new(false),
        }
    }
}
impl WindowHostEndpoint {
    /// Platform window handle (e.g. Win32 HWND) while the session's native window is open; 0 when headless or closed.
    pub fn native_window(&self) -> u64 {
        self.native_window.load(Ordering::Acquire)
    }
    pub fn set_native_window(&self, handle: u64) {
        self.native_window.store(handle, Ordering::Release);
    }
    pub fn set_wake(&self, f: Option<Arc<dyn Fn() + Send + Sync>>) {
        *self.wake.lock() = f;
    }
    pub fn set_window_key(&self, key: bool) {
        if self.window_key.swap(key, Ordering::Relaxed) != key {
            if !key && self.input.release_pressed() {
                self.wake();
            } else {
                self.repaint();
            }
        }
    }
    /// Request a notified compositor frame and resume a paused window clock.
    pub fn wake(&self) {
        self.frame_request.store(true, Ordering::Release);
        self.repaint();
    }
    #[cfg(any(target_vendor = "apple", target_os = "linux", windows, target_os = "android", test))]
    pub(crate) fn push_input(&self, e: crate::input::Input) {
        self.input.push_inner(e);
        self.wake();
    }
    /// Call it once new text would get the new fonts.
    pub fn fonts_changed(&self) {
        self.fonts_changed.store(true, Ordering::Release);
        self.wake();
    }
    pub fn take_fonts_changed(&self) -> bool {
        self.fonts_changed.swap(false, Ordering::AcqRel)
    }
    /// Lets the render worker look for something new to draw, without a frame for the UI thread.
    pub fn repaint(&self) {
        let cb = self.wake.lock().clone();
        if let Some(f) = cb {
            f();
        }
    }
    /// The compositor takes the pending request at the start of each frame;
    /// a wake during that frame stays pending for the next one.
    pub fn take_frame_request(&self) -> bool {
        self.frame_request.swap(false, Ordering::AcqRel)
    }
    /// The UI owns the concrete policy type. No dependency from host to UI.
    pub fn ui<T: Default + Send + Sync + 'static>(&self) -> Arc<T> {
        self.ui
            .get_or_init(|| Arc::new(T::default()))
            .clone()
            .downcast()
            .expect("one UI type per session")
    }
    #[cfg(any(target_os = "ios", test))]
    fn watch_scenes_with(
        self: &Arc<Self>,
        notify: impl Fn(f64) + Send + Sync + 'static,
        register: impl FnOnce(*const std::ffi::c_void) -> bool,
    ) -> bool {
        {
            let mut slot = self.scenes.lock();
            if slot.is_some() {
                return false;
            }
            *slot = Some(Arc::new(notify));
        }
        let endpoint = Arc::into_raw(self.clone());
        // Ownership transfers only when the application accepts it.
        if register(endpoint.cast()) {
            return true;
        }
        *self.scenes.lock() = None;
        unsafe { drop(Arc::from_raw(endpoint)) };
        false
    }

    /// The application isolate owns one scene listener. UIKit retains its
    /// endpoint until termination and posts attachment IDs on Main.
    pub fn watch_scenes(self: &Arc<Self>, notify: impl Fn(f64) + Send + Sync + 'static) -> bool {
        #[cfg(target_os = "ios")]
        {
            extern "C" { fn lith_ios_watch_scenes(endpoint: *const std::ffi::c_void) -> bool; }
            return self.watch_scenes_with(notify, |endpoint| unsafe { lith_ios_watch_scenes(endpoint) });
        }
        #[cfg(not(target_os = "ios"))]
        {
            let _ = notify;
            false
        }
    }
    pub fn on_close(&self, deliver: impl FnOnce() + Send + 'static) {
        self.install_close(None, deliver);
    }

    pub fn install_close(&self, ask: Option<Arc<dyn Fn() + Send + Sync>>, deliver: impl FnOnce() + Send + 'static) {
        let mut state = self.close.lock();
        let requested = match *state {
            Close::Pending => false,
            Close::Requested => true,
            Close::Forced => {
                *state = Close::Delivered;
                drop(state);
                return deliver();
            }
            _ => panic!("close callback already installed"),
        };
        *state = Close::Installed(CloseHooks { ask, deliver: Box::new(deliver) });
        drop(state);
        if requested { self.request_close(); }
    }

    /// OS Main posts one decision to the owner, never waits for a reply.
    pub fn request_close(&self) {
        let mut state = self.close.lock();
        match std::mem::replace(&mut *state, Close::Requested) {
            Close::Pending => {}
            Close::Installed(hooks) => {
                if let Some(ask) = hooks.ask.clone() {
                    *state = Close::Asked(hooks);
                    drop(state);
                    ask();
                } else {
                    *state = Close::Delivered;
                    drop(state);
                    (hooks.deliver)();
                }
            }
            other => *state = other,
        }
    }

    pub fn close_requested(&self) -> bool {
        matches!(*self.close.lock(), Close::Asked(_))
    }

    pub fn cancel_close(&self) {
        let mut state = self.close.lock();
        if matches!(*state, Close::Asked(_)) {
            let Close::Asked(hooks) = std::mem::take(&mut *state) else { unreachable!() };
            *state = Close::Installed(hooks);
        }
    }

    /// Explicit close, worker failure or irreversible OS destruction.
    pub fn finish_close(&self) {
        self.size_closed();
        let mut state = self.close.lock();
        match std::mem::replace(&mut *state, Close::Delivered) {
            Close::Installed(hooks) | Close::Asked(hooks) => {
                drop(state);
                (hooks.deliver)();
            }
            Close::Delivered => {}
            _ => *state = Close::Forced,
        }
    }
}
thread_local! {
    static CURRENT: RefCell<Arc<WindowHostEndpoint>> = RefCell::new(Arc::new(WindowHostEndpoint {
        unbound: true,
        ..Default::default()
    }));
}
pub fn current() -> Arc<WindowHostEndpoint> {
    CURRENT.with_borrow(Clone::clone)
}

#[must_use]
pub struct Scope(Option<Arc<WindowHostEndpoint>>, PhantomData<Rc<()>>);
pub fn enter(session: Arc<WindowHostEndpoint>) -> Scope {
    Scope(Some(CURRENT.replace(session)), PhantomData)
}
impl Drop for Scope {
    fn drop(&mut self) {
        CURRENT.replace(self.0.take().unwrap());
    }
}
pub fn with<R>(s: &Arc<WindowHostEndpoint>, f: impl FnOnce() -> R) -> R {
    let _scope = enter(s.clone());
    f()
}

// session.h: every retained pointer originates here. Enter borrows the
// retained session and transfers the previous TLS reference to leave.
#[no_mangle]
extern "C" fn lith_session_unbound() -> i32 {
    i32::from(current().unbound)
}
#[no_mangle]
extern "C" fn lith_session_current() -> *const WindowHostEndpoint {
    Arc::into_raw(current())
}
#[no_mangle]
unsafe extern "C" fn lith_session_release(s: *const WindowHostEndpoint) {
    if !s.is_null() {
        drop(Arc::from_raw(s));
    }
}
#[no_mangle]
unsafe extern "C" fn lith_session_enter(s: *const WindowHostEndpoint) -> *const WindowHostEndpoint {
    if s.is_null() {
        return std::ptr::null();
    }
    Arc::increment_strong_count(s);
    Arc::into_raw(CURRENT.replace(Arc::from_raw(s)))
}
#[no_mangle]
unsafe extern "C" fn lith_session_leave(s: *const WindowHostEndpoint) {
    if !s.is_null() {
        CURRENT.replace(Arc::from_raw(s));
    }
}
#[no_mangle]
unsafe extern "C" fn lith_session_request_close(s: *const WindowHostEndpoint) {
    if let Some(s) = s.as_ref() { s.request_close(); }
}
#[no_mangle]
unsafe extern "C" fn lith_session_close(s: *const WindowHostEndpoint) {
    // The container has already unmounted or UIKit disconnected the scene.
    if let Some(s) = s.as_ref() { s.finish_close(); }
}
#[no_mangle]
unsafe extern "C" fn lith_session_wake(s: *const WindowHostEndpoint) {
    if let Some(s) = s.as_ref() { s.wake(); }
}

#[cfg(any(target_os = "ios", test))]
#[no_mangle]
unsafe extern "C" fn lith_scene_event(s: *const WindowHostEndpoint, id: f64) {
    let notify = s.as_ref().and_then(|session| session.scenes.lock().clone());
    if let Some(notify) = notify {
        notify(id);
    }
}
#[cfg(target_os = "ios")]
#[no_mangle]
unsafe extern "C" fn lith_scene_id(s: *const WindowHostEndpoint) -> u64 {
    s.as_ref().map_or(0, |session| session.scene.load(Ordering::Acquire))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keyboard_focus_repaints_once_per_change_without_requesting_a_ui_frame() {
        let s = WindowHostEndpoint::default();
        let calls = Arc::new(AtomicU64::new(0));
        let count = calls.clone();
        s.set_wake(Some(Arc::new(move || { count.fetch_add(1, Ordering::Relaxed); })));
        for (key, expected) in [(true, 0), (false, 1), (false, 1), (true, 2), (true, 2)] {
            s.set_window_key(key);
            assert_eq!(calls.load(Ordering::Relaxed), expected);
            assert!(!s.take_frame_request());
        }
    }

    #[test]
    fn cancellation_rearms_and_explicit_close_never_asks_twice() {
        let s = Arc::new(WindowHostEndpoint::default());
        let asked = Arc::new(AtomicU64::new(0));
        let count = asked.clone();
        let owner = Arc::downgrade(&s);
        s.request_close();
        s.install_close(Some(Arc::new(move || {
            assert!(owner.upgrade().unwrap().close_requested());
            count.fetch_add(1, Ordering::Relaxed);
        })), || {});
        s.request_close();
        assert_eq!(asked.load(Ordering::Relaxed), 1);
        s.cancel_close();
        assert!(!s.close_requested());
        s.request_close();
        assert_eq!(asked.load(Ordering::Relaxed), 2);
        s.cancel_close();
        s.finish_close();
        s.request_close();
        assert!(matches!(*s.close.lock(), Close::Delivered));
        assert_eq!(asked.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn irreversible_detach_delivers_once_even_during_a_veto() {
        let owner = WindowHostEndpoint::default();
        let calls = Arc::new(AtomicU64::new(0));
        let delivered = calls.clone();
        owner.install_close(Some(Arc::new(|| {})), move || {
            delivered.fetch_add(1, Ordering::Relaxed);
        });
        unsafe { lith_session_request_close(&owner); }
        assert!(owner.close_requested());
        assert_eq!(calls.load(Ordering::Relaxed), 0);
        unsafe { lith_session_close(&owner); }
        owner.cancel_close();
        owner.finish_close();
        assert!(!owner.close_requested());
        assert_eq!(calls.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn close_before_install_allows_reentrant_teardown() {
        let s = Arc::new(WindowHostEndpoint::default());
        s.request_close();
        let copy = s.clone();
        s.on_close(move || copy.request_close());
        assert!(matches!(*s.close.lock(), Close::Delivered));
    }
    #[test]
    fn nested_callbacks_restore_the_session_and_close_only_the_target() {
        let first = current();
        let second = Arc::new(WindowHostEndpoint::default());
        let closed = Arc::new(AtomicU64::new(0));
        let seen = closed.clone();
        second.on_close(move || {
            seen.fetch_add(1, Ordering::Relaxed);
        });
        let token = with(&second, || lith_session_current());
        unsafe {
            let prev = lith_session_enter(token);
            assert_eq!(current().id, second.id);
            current().set_window_key(false);
            lith_session_close(token);
            lith_session_close(token);
            lith_session_leave(prev);
            lith_session_release(token);
        }
        assert_eq!(first.id, current().id);
        assert!(first.window_key.load(Ordering::Relaxed));
        assert!(matches!(*first.close.lock(), Close::Pending));
        assert_eq!(closed.load(Ordering::Relaxed), 1);
    }

    #[test]
    fn failed_scene_watch_rolls_back_and_retry_delivers_reentrant_scenes() {
        let s = Arc::new(WindowHostEndpoint::default());
        let events = Arc::new(Mutex::new(Vec::new()));
        let seen1 = events.clone();
        assert!(!s.watch_scenes_with(move |id| seen1.lock().push(id), |_| false));
        assert_eq!(Arc::strong_count(&s), 1);

        let seen2 = events.clone();
        let mut accepted_endpoint: *const WindowHostEndpoint = std::ptr::null();
        assert!(s.watch_scenes_with(
            move |id| seen2.lock().push(id),
            |ep| {
                accepted_endpoint = ep.cast();
                unsafe { lith_scene_event(accepted_endpoint, 7.0) };
                true
            }
        ));
        assert!(!s.watch_scenes_with(|_| {}, |_| true));
        assert_eq!(*events.lock(), vec![7.0]);
        unsafe { drop(Arc::from_raw(accepted_endpoint)) };
    }
}
