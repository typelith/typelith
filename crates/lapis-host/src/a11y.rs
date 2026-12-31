//! AccessKit adapter and native notifications. Only the main thread holds the
//! adapter. Drop every RefCell borrow before raising a queued event since
//! AppKit can synchronously re-enter any accessibility method.
use crate::session::current;
use std::cell::Cell;
use std::sync::{Arc, OnceLock};
use parking_lot::{Condvar, Mutex};
use std::time::{Duration, Instant};

pub use accesskit;
use accesskit::{ActionRequest, TreeUpdate};

// Native adapters own their own mirrors. For platforms that project AccessKit into
// local objects, a full update replaces the root, and early deltas have no base.
mod check;
#[doc(hidden)]
pub use check::{Known, Verdict};
mod mirror;
pub use mirror::{MirrorTree, MirrorUpdate};

/// One item handed to the main thread: a tree delta, or an announcement (it follows the same frame's `TreeUpdate`).
pub enum Delivery {
    Update(TreeUpdate),
    Announce { text: String, assertive: bool },
}

/// The accessibility host registered by `crates/lapis`. All methods are called on the platform main thread and must return at once, never waiting on another thread or calling TS.
pub trait A11yHost: Send + Sync {
    /// The adapter is queried for the first time (a screen reader opened, an assistive tool read the AX tree): sets the active flag, and the UI thread (woken by the compositor thread every tick) sends a full tree next frame.
    /// The macOS adapter attaches a placeholder tree first (`request_initial_tree` returns `None`); the Linux / Windows / Android glue then waits boundedly for this full tree
    /// ([`FIRST_TREE_WAIT`]) and attaches a placeholder only if it does not arrive.
    fn activate(&self);
    /// An action from the screen reader: only queued, and returned to TS through the platform input queue (kind 22).
    fn action(&self, request: ActionRequest);
    /// Deltas and announcements waiting in the mailbox (in order), plus the compositor's own corrections (scroll offsets, at most 10 per second). `now_ms` is a monotonic clock.
    fn take(&self, now_ms: f64) -> Vec<Delivery>;
    /// The first tree on activation: when the mailbox holds a full tree, takes the entries up to the last full one (earlier deltas are superseded) and returns it;
    /// later entries stay for the next [`A11yHost::take`]. `None` without a full tree.
    fn take_initial(&self) -> Option<TreeUpdate> {
        None
    }
}

/// How long adapters that answer synchronously (UIA `WM_GETOBJECT`, Android provider) wait at most for T1's first full tree when a screen reader activates; Linux waits as long before
/// `Embed`. T1 is woken by the compositor thread every tick (display period, ≤ 16.7 ms at 60 Hz) and assembles in that frame,
/// so 250 ms leaves one period plus assembling a large tree; far below the UIA client connection timeout (2 s) and Android's ANR (5 s).
pub const FIRST_TREE_WAIT: Duration = Duration::from_millis(250);

#[derive(Default)]
pub(crate) struct State {
    #[cfg(windows)]
    projection: Mutex<crate::text_edit::fields::Projection>,
    host: Mutex<Option<Arc<dyn A11yHost>>>,
    /// The adapter asked for the tree. On Linux, iOS and macOS it can do so before the T1 host registers.
    #[cfg(any(target_os = "ios", target_os = "linux", target_os = "macos"))]
    active: std::sync::atomic::AtomicBool,
    platform: Mutex<Option<Arc<dyn AccessibilityPlatform>>>,
    /// What the adapter has of the tree
    known: Mutex<check::Known>,
    #[cfg(target_os = "macos")]
    view: std::sync::atomic::AtomicPtr<std::ffi::c_void>,
    /// The AT-SPI2 adapter of the open window
    #[cfg(target_os = "linux")]
    atspi: Mutex<Option<Arc<crate::linux::atspi::Adapter>>>,
    /// The window content's top-left on the screen in device pixels (X11 tells it; Wayland never does: 0, 0)
    #[cfg(target_os = "linux")]
    origin: Mutex<(f64, f64)>,
    /// Bumped by every [`wake`] (T1 put something in the host's mailbox); an activation waits on it
    delivered: Mutex<u64>,
    delivery: Condvar,
}

/// Registers (or replaces) the host; `None` withdraws it.
pub fn set_host(h: Option<Arc<dyn A11yHost>>) {
    *current().ax.host.lock() = h;
    #[cfg(any(windows, target_os = "android"))]
    if let Some(h) = host() { h.activate(); }
    // A screen reader may already be running when the T1 host first registers.
    #[cfg(any(target_os = "ios", target_os = "linux", target_os = "macos"))]
    if current().ax.active.load(std::sync::atomic::Ordering::Acquire) {
        if let Some(h) = host() { h.activate(); }
    }
}

fn host() -> Option<Arc<dyn A11yHost>> {
    current().ax.host.lock().clone()
}

pub(crate) trait AccessibilityPlatform: Send + Sync {
    #[cfg(any(test, target_os = "macos", target_os = "ios", target_os = "linux", windows, target_os = "android"))]
    fn version(&self) -> u32 {
        1
    }
    fn announce(&self, text: &str, assertive: bool);
    fn wake(&self);
    #[cfg(target_os = "macos")]
    fn timer(&self, enabled: bool);
}

fn platform() -> Option<Arc<dyn AccessibilityPlatform>> {
    current().ax.platform.lock().clone()
}
#[cfg(any(test, target_os = "macos", target_os = "ios", target_os = "linux", windows, target_os = "android"))]
pub(crate) fn set_platform(platform: Option<Arc<dyn AccessibilityPlatform>>) {
    *current().ax.platform.lock() = platform.filter(|p| p.version() == 1);
}
pub fn has_platform() -> bool {
    platform().is_some()
}

fn announce_now(text: &str, assertive: bool) {
    if let Some(p) = platform() {
        p.announce(text, assertive);
    }
}

// ───────── Callback depth and development assertions ─────────

thread_local! {
    /// This thread has entered a TS accessibility entry (it is T1): activation does not wait here for T1's tree
    static UI_THREAD: Cell<bool> = const { Cell::new(false) };
    /// Depth of adapter callbacks being executed (non-zero only on the main thread)
    static DEPTH: Cell<u32> = const { Cell::new(0) };
    /// A violation was already reported (release builds report once)
    static REPORTED: Cell<bool> = const { Cell::new(false) };
}

#[cfg(any(target_os = "macos", target_os = "ios", target_os = "linux", windows, target_os = "android", test))]
struct CallbackScope;
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "linux", windows, target_os = "android", test))]
impl CallbackScope {
    fn enter() -> Self {
        DEPTH.with(|d| d.set(d.get() + 1));
        CallbackScope
    }
}
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "linux", windows, target_os = "android", test))]
impl Drop for CallbackScope {
    fn drop(&mut self) {
        DEPTH.with(|d| d.set(d.get().saturating_sub(1)));
    }
}

/// The current thread is executing an adapter callback (screen reader query or action).
pub fn in_callback() -> bool {
    DEPTH.with(Cell::get) > 0
}

/// Development assertion: an entry called from TS (`what`) must not happen inside an adapter callback, since running TS there makes the screen reader's synchronous query wait for the UI thread, or re-enters when T0 = T1.
/// Debug builds panic; release builds report once on stderr and continue.
pub fn check_not_in_callback(what: &str) {
    UI_THREAD.with(|u| u.set(true));
    if !in_callback() {
        return;
    }
    if cfg!(debug_assertions) {
        panic!("lapis a11y: {what} ran inside an accessibility adapter callback (TS must never run there)");
    }
    if !REPORTED.with(|r| r.replace(true)) {
        eprintln!(
            "lith: lapis a11y: {what} ran inside an accessibility adapter callback"
        );
    }
}

fn now_ms() -> f64 {
    static START: OnceLock<Instant> = OnceLock::new();
    let start = *START.get_or_init(Instant::now);
    start.elapsed().as_secs_f64() * 1000.0
}

// ───────── Adapter (macOS) ─────────

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use accesskit::{ActionHandler, ActivationHandler};
    use accesskit_macos::{Adapter, NSPoint, QueuedEvents};
    use std::cell::RefCell;
    use std::ffi::c_void;

    use std::rc::Rc;
    use std::sync::atomic::Ordering;
    // NSView and Adapter stay exclusively on Main. Rc keeps a nested
    // callback alive while detach removes the session from the main set.
    struct Endpoint {
        adapter: RefCell<Adapter>,
        timer_on: Cell<bool>,
    }
    thread_local! {
        static ENDPOINTS: RefCell<std::collections::HashMap<u64,Rc<Endpoint>>> = RefCell::default();
    }
    fn endpoint() -> Option<Rc<Endpoint>> {
        ENDPOINTS.with_borrow(|set| set.get(&current().id).cloned())
    }
    #[no_mangle]
    extern "C" fn lith_mac_bind_view(view: *mut c_void) {
        current().ax.view.store(view, Ordering::Release);
    }
    #[no_mangle]
    extern "C" fn lith_mac_view() -> *mut c_void {
        current().ax.view.load(Ordering::Acquire)
    }
    #[no_mangle]
    extern "C" fn lith_mac_wake_ax() {
        crate::launcher::post_main(crate::launcher::Turn::Inside, || lith_a11y_drain());
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Platform {
        version: u32,
        announce: extern "C" fn(*const u8, usize, i32),
        wake: extern "C" fn(),
        timer: extern "C" fn(i32),
    }
    impl AccessibilityPlatform for Platform {
        fn version(&self) -> u32 {
            self.version
        }
        fn announce(&self, text: &str, assertive: bool) {
            (self.announce)(text.as_ptr(), text.len(), assertive.into())
        }
        fn wake(&self) {
            (self.wake)()
        }
        fn timer(&self, on: bool) {
            (self.timer)(on.into())
        }
    }
    #[no_mangle]
    unsafe extern "C" fn lith_a11y_register_platform(p: *const Platform) {
        // SAFETY: macos.m passes its constant table, or null on detach.
        set_platform(unsafe { p.as_ref() }.map(|p| Arc::new(*p) as Arc<dyn AccessibilityPlatform>));
    }

    struct Activation;
    impl ActivationHandler for Activation {
        fn request_initial_tree(&mut self) -> Option<TreeUpdate> {
            // Attach a placeholder tree first; the host wakes the UI thread and the next frame pushes the full tree. This is inside an AppKit callback, so TS cannot run here
            current().ax.known.lock().reset();
            // Before the host is read: `set_host` does both the other way round, so one of the two activates it.
            current().ax.active.store(true, Ordering::Release);
            if let Some(h) = host() {
                h.activate();
            }
            // The UI thread builds the tree in a frame, and a window at rest has none.
            current().wake();
            if endpoint().is_some_and(|e| !e.timer_on.replace(true)) {
                if let Some(p) = platform() {
                    p.timer(true);
                }
            }
            None
        }
    }

    struct Actions(std::sync::Weak<crate::session::WindowHostEndpoint>);
    impl ActionHandler for Actions {
        fn do_action(&mut self, request: ActionRequest) {
            let Some(session) = self.0.upgrade() else {
                return;
            };
            let _session = crate::session::enter(session);
            let _scope = CallbackScope::enter();
            if let Some(h) = host() {
                h.action(request);
            }
        }
    }

    /// Borrows the adapter on the main thread for one thing; None when there is no adapter or it is already borrowed (re-entry).
    pub(super) fn with_adapter<R>(f: impl FnOnce(&mut Adapter) -> R) -> Option<R> {
        let endpoint = endpoint()?;
        let mut adapter = endpoint.adapter.try_borrow_mut().ok()?;
        Some(f(&mut adapter))
    }

    pub(super) fn attached() -> bool {
        endpoint().is_some()
    }

    fn raise(events: Option<QueuedEvents>) {
        if let Some(e) = events {
            e.raise();
        }
    }

    /// Creates the adapter (main thread, after `Window::open` has built the view). It is inactive at this point and costs nothing.
    #[no_mangle]
    unsafe extern "C" fn lith_a11y_attach(view: *mut c_void, focused: i32) {
        if view.is_null() {
            return;
        }
        // SAFETY: called on the main thread with the just-created LithMacView (valid, not released); Adapter::new retains it once and stores a weak reference.
        // Off the main thread, MainThreadMarker::new() in Adapter::new panics: call only on the main thread (checked at the start of Window::open)
        let adapter =
            unsafe { Adapter::new(view, focused != 0, Actions(Arc::downgrade(&current()))) };
        let endpoint = Rc::new(Endpoint {
            adapter: RefCell::new(adapter),
            timer_on: Cell::new(false),
        });
        let old = ENDPOINTS.with_borrow_mut(|set| set.insert(current().id, endpoint));
        drop(old);
    }

    /// Drops the adapter (main thread, before closing the window).
    #[no_mangle]
    extern "C" fn lith_a11y_detach() {
        current().ax.active.store(false, Ordering::Release);
        let old = ENDPOINTS.with_borrow_mut(|set| set.remove(&current().id));
        if old.is_some_and(|e| e.timer_on.get()) {
            if let Some(p) = platform() {
                p.timer(false);
            }
        }
    }

    /// `-[LithMacView accessibilityChildren]`: the returned `NSArray *` is autoreleased; null without an adapter.
    #[no_mangle]
    extern "C" fn lith_a11y_children(_view: *mut c_void) -> *mut c_void {
        let _scope = CallbackScope::enter();
        with_adapter(|a| a.view_children(&mut Activation).cast::<c_void>())
            .unwrap_or(std::ptr::null_mut())
    }

    /// `-[LithMacView accessibilityFocusedUIElement]` (the window forwards to the view through `LithWindow`).
    #[no_mangle]
    extern "C" fn lith_a11y_focus(_view: *mut c_void) -> *mut c_void {
        let _scope = CallbackScope::enter();
        with_adapter(|a| a.focus(&mut Activation).cast::<c_void>()).unwrap_or(std::ptr::null_mut())
    }

    /// `-[LithMacView accessibilityHitTest:]`: the point is in screen coordinates (AppKit convention; the adapter converts).
    #[no_mangle]
    extern "C" fn lith_a11y_hit_test(_view: *mut c_void, x: f64, y: f64) -> *mut c_void {
        let _scope = CallbackScope::enter();
        with_adapter(|a| {
            a.hit_test(NSPoint::new(x, y), &mut Activation)
                .cast::<c_void>()
        })
        .unwrap_or(std::ptr::null_mut())
    }

    /// The window became / stopped being the key window (`windowDidBecomeKey:` / `windowDidResignKey:`).
    #[no_mangle]
    extern "C" fn lith_a11y_window_focus(key: i32) {
        let events = with_adapter(|a| a.update_view_focus_state(key != 0)).flatten();
        raise(events);
    }

    pub(super) fn apply(update: TreeUpdate) {
        let mut update = Some(update);
        let events =
            with_adapter(|a| a.update_if_active(|| update.take().expect("one update"))).flatten();
        raise(events);
    }
}

/// Waits after activation for T1's first full tree: looks at the host mailbox after each [`wake`], at most `bound`. Does not wait when the current thread is T1
/// (T1 cannot deliver a tree while waiting for itself). Call inside the session.
#[cfg(any(windows, target_os = "android", test))]
fn wait_initial(h: &dyn A11yHost, bound: Duration) -> Option<TreeUpdate> {
    if UI_THREAD.with(Cell::get) {
        return h.take_initial();
    }
    let session = current();
    let deadline = Instant::now() + bound;
    let mut seen = session.ax.delivered.lock();
    loop {
        // Look at the mailbox before waiting: a full tree delivered before activation (`LITH_UI_A11Y=1`) or before waiting is there at once
        let generation = *seen;
        drop(seen);
        if let Some(full) = h.take_initial() {
            return Some(full);
        }
        seen = session.ax.delivered.lock();
        while *seen == generation {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            session.ax.delivery.wait_for(&mut seen, left);
        }
    }
}

/// Host side of the Linux / Windows / Android adapters: queries and actions may come from other threads (AT-SPI reader thread, UIA COM thread, Android UI thread), so enter the window's session first.
#[cfg(any(target_os = "linux", windows, target_os = "android"))]
struct Glue(std::sync::Weak<crate::session::WindowHostEndpoint>);
#[cfg(any(target_os = "linux", windows, target_os = "android"))]
impl Glue {
    /// Adapters that answer the first query synchronously (UIA, Android): activates the host, then waits at most [`FIRST_TREE_WAIT`] for T1's first full tree;
    /// on `None` the adapter attaches a placeholder tree as usual and the full tree arrives with a later mailbox take.
    #[cfg(any(windows, target_os = "android"))]
    fn activate_and_wait(&self) -> Option<TreeUpdate> {
        let session = self.0.upgrade()?;
        let _session = crate::session::enter(session);
        let h = host()?;
        current().ax.known.lock().reset();
        h.activate();
        wait_initial(&*h, FIRST_TREE_WAIT).filter(|u| admit(&*h, u, STRICT))
    }
    fn on_activate(&self) {
        let Some(session) = self.0.upgrade() else { return };
        let _session = crate::session::enter(session);
        // Before the host is read: `set_host` does both the other way round, so one of the two activates it.
        #[cfg(target_os = "linux")]
        current().ax.active.store(true, std::sync::atomic::Ordering::Release);
        current().ax.known.lock().reset();
        if let Some(h) = host() {
            h.activate();
            // The UI thread builds the tree in a frame, and a window at rest has none.
            current().wake();
        }
    }
    fn on_action(&self, request: ActionRequest) {
        let Some(session) = self.0.upgrade() else { return };
        let _session = crate::session::enter(session);
        let _scope = CallbackScope::enter();
        if let Some(h) = host() {
            h.action(request);
        }
    }
    /// Android: takes the mailbox on the main thread (T1's `wake()` hops over through the main Looper).
    #[cfg(target_os = "android")]
    fn on_drain(&self) {
        let Some(session) = self.0.upgrade() else { return };
        let _session = crate::session::enter(session);
        lith_a11y_drain();
    }
}

// ───────── Adapter (Linux: AT-SPI2) ─────────

/// Linux has no main thread like AppKit's: adapter queries are answered from the AccessKit copy on the a11y connection's reader thread (`linux::atspi`),
/// and the mailbox is taken on the spot by the thread that calls `wake()`.
#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use crate::linux::atspi::{Adapter, Config, Owner};

    fn adapter() -> Option<Arc<Adapter>> {
        current().ax.atspi.lock().clone()
    }

    impl Owner for Glue {
        fn activate(&self) {
            self.on_activate();
        }
        fn action(&self, request: ActionRequest) {
            self.on_action(request);
        }
    }

    struct Platform;
    impl AccessibilityPlatform for Platform {
        fn announce(&self, text: &str, assertive: bool) {
            if let Some(a) = adapter() {
                a.announce(text, assertive);
            }
        }
        fn wake(&self) {
            lith_a11y_drain();
        }
    }

    /// When a kernel window opens (current session): starts the adapter (a background thread finds the bus and does `Embed`). Nothing with `LITH_UI_A11Y=0`.
    pub fn attach(config: Option<Config>) {
        let Some(config) = config.or_else(Config::from_env) else { return };
        let session = current();
        let a = Adapter::start(config, Arc::new(Glue(Arc::downgrade(&session))));
        let (x, y) = *session.ax.origin.lock();
        a.set_origin(x, y);
        if let Some(old) = session.ax.atspi.lock().replace(a) {
            old.close();
        }
        set_platform(Some(Arc::new(Platform)));
    }

    pub fn detach() {
        let old = current().ax.atspi.lock().take();
        if let Some(a) = old {
            a.close();
            current().ax.active.store(false, std::sync::atomic::Ordering::Release);
            set_platform(None);
        }
    }

    pub fn attached() -> bool {
        current().ax.atspi.lock().is_some()
    }

    pub fn apply(update: TreeUpdate) {
        if let Some(a) = adapter() {
            a.apply(update, current().window_key.load(std::sync::atomic::Ordering::Relaxed));
        }
    }

    pub fn get() -> Option<Arc<Adapter>> {
        adapter()
    }
}

/// Linux: attaches an AT-SPI2 adapter to the current session (with `config` `None`, from the environment: `AT_SPI_BUS_ADDRESS`, the session bus, `LITH_UI_A11Y=0`).
#[cfg(target_os = "linux")]
pub fn attach_linux(config: Option<crate::linux::atspi::Config>) {
    linux::attach(config);
}
/// Linux (X11 event thread): top left of the window content on screen (device pixels). Stored in the session so a late adapter gets it too; `COORD_SCREEN` of `Component`
/// adds it. Wayland gives no origin, so it stays 0, 0: `SCREEN` equals `WINDOW` (as GTK4 does on Wayland).
#[cfg(target_os = "linux")]
pub(crate) fn set_screen_origin(session: &crate::session::WindowHostEndpoint, x: f64, y: f64) {
    *session.ax.origin.lock() = (x, y);
    let adapter = session.ax.atspi.lock().clone();
    if let Some(a) = adapter {
        a.set_origin(x, y);
    }
}
/// Linux: the screen origin recorded by the current session (device pixels; read by tests).
#[cfg(target_os = "linux")]
pub fn linux_screen_origin() -> (f64, f64) {
    *current().ax.origin.lock()
}
/// Linux: detaches the current session's adapter (leaves the a11y bus).
#[cfg(target_os = "linux")]
pub fn detach_linux() {
    linux::detach();
}
/// Linux: the current session's adapter (tests read its copy and connection state).
#[cfg(target_os = "linux")]
pub fn linux_adapter() -> Option<Arc<crate::linux::atspi::Adapter>> {
    linux::get()
}

// ───────── Adapter (Windows: UI Automation) ─────────

/// Windows: one pump thread per kernel window (`windows::pump`) and the adapter is thread-local to it (as macOS uses only the main thread);
/// UIA's `WM_GETOBJECT` and focus messages arrive on this thread, and T1's `wake()` asks it to take the mailbox with `WM_LITH_A11Y`.
#[cfg(windows)]
mod win {
    use super::*;
    use crate::windows::uia::{self, Endpoint, Kit, Owner};
    use std::cell::RefCell;
    use std::rc::Rc;

    thread_local! {
        static ENDPOINT: RefCell<Option<Rc<Endpoint<Kit>>>> = const { RefCell::new(None) };
    }
    /// Clone before use: UIA may send `WM_GETOBJECT` nested inside an adapter call, and the window may even detach the adapter meanwhile.
    fn endpoint() -> Option<Rc<Endpoint<Kit>>> {
        ENDPOINT.with_borrow(|e| e.clone())
    }

    impl Owner for Glue {
        fn activate(&self) {
            self.on_activate();
        }
        fn initial_tree(&self) -> Option<TreeUpdate> {
            let update = self.activate_and_wait()?;
            project(&update);
            Some(update)
        }
        fn action(&self, request: ActionRequest) {
            self.on_action(request);
        }
    }

    struct Platform {
        hwnd: isize,
    }
    impl AccessibilityPlatform for Platform {
        fn announce(&self, text: &str, assertive: bool) {
            uia::announce(self.hwnd, text, assertive);
        }
        fn wake(&self) {
            uia::post_wake(self.hwnd);
        }
    }

    /// After the pump thread created the HWND (not inside `WM_GETOBJECT`). Nothing with `LITH_UI_A11Y=0`.
    // UIA owns its private consumer. Feed the form projection the identical
    // full/delta stream, including full trees consumed inside WM_GETOBJECT.
    fn project(update: &TreeUpdate) {
        let session = current();
        let traits = crate::text_edit::handler().and_then(|h| h.traits());
        let fields = session.ax.projection.lock().apply(update.clone(), traits);
        *session.edit.field_table.lock() = fields;
    }

    pub fn attach(hwnd: isize, focused: bool) {
        if std::env::var_os("LITH_UI_A11Y").is_some_and(|v| v == "0") {
            return;
        }
        let owner: Arc<dyn Owner> = Arc::new(Glue(Arc::downgrade(&current())));
        let endpoint = Rc::new(Endpoint::new(Kit::new(hwnd, focused, owner.clone()), owner));
        let old = ENDPOINT.with_borrow_mut(|e| e.replace(endpoint));
        drop(old);
        set_platform(Some(Arc::new(Platform { hwnd })));
        if let Some(h) = host() { h.activate(); }
    }

    pub fn detach() {
        let old = ENDPOINT.with_borrow_mut(Option::take);
        if old.is_some() {
            set_platform(None);
        }
        drop(old);
    }

    pub fn attached() -> bool {
        ENDPOINT.with_borrow(Option::is_some)
    }

    pub fn get_object(wp: usize, lp: isize) -> Option<isize> {
        let endpoint = endpoint()?;
        let _scope = CallbackScope::enter();
        endpoint.get_object(wp, lp)
    }

    pub fn window_focus(focused: bool) {
        if let Some(e) = endpoint() {
            e.focus(focused);
        }
    }

    pub fn apply(update: TreeUpdate) {
        if let Some(e) = endpoint() {
            project(&update);
            e.apply(update);
        }
    }
}

// ───────── Adapter (Android: AccessibilityNodeProvider) ─────────

/// Android queries all happen on the UI thread (OS Main): the provider natives read the AccessKit copy directly (`android::a11y`);
/// T1's `wake()` hops to the UI thread through lith-core's main Looper, where the mailbox is taken (`lith_a11y_drain` below this function), applied and events are sent.
#[cfg(target_os = "android")]
mod android {
    use super::*;
    use crate::android::a11y::{Adapter, Owner};

    impl Owner for Glue {
        fn activate(&self) {
            self.on_activate();
        }
        fn initial_tree(&self) -> Option<TreeUpdate> {
            self.activate_and_wait()
        }
        fn action(&self, request: ActionRequest) {
            self.on_action(request);
        }
        fn fields_changed(&self, adapter: &Adapter) {
            let Some(session) = self.0.upgrade() else { return };
            crate::session::with(&session, || {
                let traits = crate::text_edit::handler().and_then(|h| h.traits());
                let next = adapter.model().fields(traits);
                let mut table = session.edit.field_table.lock();
                if *table != next {
                    *table = next;
                    session.edit.fields_dirty.store(true, std::sync::atomic::Ordering::Release);
                }
            });
        }
        fn drain(&self) {
            self.on_drain();
        }
    }

    struct Platform;
    impl AccessibilityPlatform for Platform {
        fn announce(&self, text: &str, _assertive: bool) {
            if let Some(a) = mine() {
                a.announce(text);
            }
        }
        fn wake(&self) {
            if let Some(a) = mine() { crate::android::a11y::wake(&a); }
        }
    }

    fn mine() -> Option<Arc<Adapter>> {
        Adapter::of(&current())
    }

    pub fn attach() {
        let session = current();
        Adapter::attach(Arc::new(Glue(Arc::downgrade(&session))), &session);
        if let Some(h) = host() { h.activate(); }
        set_platform(Some(Arc::new(Platform)));
    }

    pub fn detach() {
        if let Some(a) = mine() {
            Adapter::detach(&a);
            set_platform(None);
        }
    }

    pub fn attached() -> bool {
        mine().is_some()
    }

    pub fn apply(update: TreeUpdate) {
        if let Some(a) = mine() {
            a.apply(update);
        }
    }
}

/// Windows (pump thread): attaches the UIA adapter after the window is created.
#[cfg(windows)]
pub(crate) fn attach_windows(hwnd: isize, focused: bool) {
    win::attach(hwnd, focused);
}
/// Windows (pump thread, `WM_DESTROY`): detaches the adapter.
#[cfg(windows)]
pub(crate) fn detach_windows() {
    win::detach();
}
/// Windows (pump thread): `WM_GETOBJECT`; `None` goes to `DefWindowProc`.
#[cfg(windows)]
pub(crate) fn windows_get_object(wp: usize, lp: isize) -> Option<isize> {
    win::get_object(wp, lp)
}
/// Windows (pump thread): `WM_SETFOCUS` / `WM_KILLFOCUS`.
#[cfg(windows)]
pub(crate) fn windows_focus(focused: bool) {
    win::window_focus(focused);
}

/// Android (kernel `Window::open`, T1, current session): attaches the accessibility adapter; it activates at TalkBack's first query.
#[cfg(target_os = "android")]
pub fn attach_android() {
    android::attach();
}
/// Android (kernel `Window::invalidate`, current session): detaches the adapter; the provider on the UI thread then returns only the host View itself.
#[cfg(target_os = "android")]
pub fn detach_android() {
    android::detach();
}

/// Main thread: applies the deltas, announcements and compositor scroll corrections in the host mailbox. Called by the main thread timer and by wake-ups; nothing without a host.
/// Inside an adapter callback (re-entry) it does nothing and waits for the next time.
#[cfg_attr(target_vendor = "apple", no_mangle)]
pub extern "C" fn lith_a11y_drain() {
    if in_callback() || !attached() {
        return;
    }
    let Some(h) = host() else { return };
    for d in h.take(now_ms()) {
        match d {
            Delivery::Update(u) => if admit(&*h, &u, STRICT) { apply(u) },
            Delivery::Announce { text, assertive } => announce_now(&text, assertive),
        }
    }
}

/// An update that does not fit is a defect, and a debug build ends with it.
const STRICT: bool = cfg!(debug_assertions);

/// Whether the adapter can take `update` (see [`check`]). If not, the tree it has stays, and T1 sends a whole one in the next frame.
fn admit(h: &dyn A11yHost, update: &TreeUpdate, strict: bool) -> bool {
    use check::Verdict::*;
    let verdict = current().ax.known.lock().admit(update, now_ms());
    let again = match verdict {
        Apply => return true,
        Drop => false,
        Again => true,
        Refuse { why, again } => {
            let then = if again { "the whole tree is sent again" } else { "too often: the screen reader keeps the old tree for a minute" };
            if strict { panic!("lapis a11y: an update does not fit the tree: {why}"); }
            eprintln!("lith: lapis a11y: an update does not fit the tree: {why}; {then}");
            again
        }
    };
    if again {
        h.activate();
        // T1 sends it in a frame, and a window at rest has none.
        current().wake();
    }
    false
}

#[cfg(target_os = "macos")]
fn apply(update: TreeUpdate) {
    mac::apply(update);
}
#[cfg(any(target_os = "ios", test))]
mod ios;
#[cfg(target_os = "ios")]
use ios::apply;
#[cfg(target_os = "linux")]
fn apply(update: TreeUpdate) {
    linux::apply(update);
}
#[cfg(windows)]
fn apply(update: TreeUpdate) {
    win::apply(update);
}
#[cfg(target_os = "android")]
fn apply(update: TreeUpdate) {
    android::apply(update);
}
#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "linux", windows, target_os = "android")))]
fn apply(_update: TreeUpdate) {}

/// Called after the UI thread puts deltas in the host mailbox: applies at once when the current thread is the main thread with the adapter and not in a callback;
/// otherwise asks the platform to wake the main thread (when T0 and T1 are different threads).
pub fn wake() {
    {
        let ax = &current().ax;
        *ax.delivered.lock() += 1;
        ax.delivery.notify_all();
    }
    #[cfg(target_os = "macos")]
    if mac::attached() && !in_callback() {
        lith_a11y_drain();
        return;
    }
    #[cfg(windows)]
    if win::attached() && !in_callback() {
        lith_a11y_drain();
        return;
    }
    if let Some(p) = platform() {
        p.wake();
    }
}

/// There is an adapter (macOS with a window open, asked on the main thread; Linux: the current session has an AT-SPI2 adapter; Windows: asked on the window's pump thread; Android: the current session has a provider adapter).
pub fn attached() -> bool {
    #[cfg(target_os = "macos")]
    {
        mac::attached()
    }
    #[cfg(target_os = "ios")]
    {
        ios::attached()
    }
        #[cfg(target_os = "linux")]
    {
        linux::attached()
    }
    #[cfg(windows)]
    {
        win::attached()
    }
    #[cfg(target_os = "android")]
    {
        android::attached()
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "linux", windows, target_os = "android")))]
    {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn callback_depth_guards_entry_points() {
        assert!(!in_callback());
        {
            let _s = CallbackScope::enter();
            assert!(in_callback());
            let r = std::panic::catch_unwind(|| check_not_in_callback("test"));
            assert_eq!(r.is_err(), cfg!(debug_assertions));
        }
        assert!(!in_callback());
        check_not_in_callback("outside");
    }

    // ───── the first full tree after an activation ─────

    #[derive(Default)]
    struct Mailbox {
        full: Mutex<Option<TreeUpdate>>,
        activated: std::sync::atomic::AtomicU32,
    }
    impl A11yHost for Mailbox {
        fn activate(&self) {
            self.activated.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
        fn action(&self, _: ActionRequest) {}
        fn take(&self, _: f64) -> Vec<Delivery> {
            Vec::new()
        }
        fn take_initial(&self) -> Option<TreeUpdate> {
            self.full.lock().take()
        }
    }
    fn full_tree() -> TreeUpdate {
        let node = accesskit::Node::new(accesskit::Role::Window);
        let id = accesskit::NodeId(1);
        TreeUpdate { nodes: vec![(id, node)], tree: Some(accesskit::TreeInfo::new(id)), tree_id: accesskit::TreeId::ROOT, focus: id }
    }

    /// Nothing of an update that does not fit reaches the adapter, and the host is asked for a whole tree, which does.
    #[test]
    fn an_update_that_does_not_fit_is_refused_and_the_whole_tree_asked_for() {
        let _s = crate::session::enter(Arc::new(crate::session::WindowHostEndpoint::default()));
        let host = Mailbox::default();
        let asked = || host.activated.load(std::sync::atomic::Ordering::Relaxed);
        let list = || TreeUpdate { nodes: vec![(accesskit::NodeId(1753), accesskit::Node::new(accesskit::Role::ScrollView))], tree: None, ..full_tree() };
        let same = || TreeUpdate { tree: None, ..full_tree() };
        assert!(admit(&host, &full_tree(), true) && admit(&host, &same(), true));
        assert!(!admit(&host, &list(), false));
        assert_eq!(asked(), 1);
        assert!(!admit(&host, &same(), true), "it was made for a tree that is not certain any more");
        assert!(admit(&host, &full_tree(), true) && admit(&host, &same(), true));
        assert_eq!(asked(), 1);
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| admit(&host, &list(), true))).is_err(), "a debug build");
    }

    #[test]
    fn an_activation_gets_the_full_tree_t1_delivers_after_it() {
        let session = Arc::new(crate::session::WindowHostEndpoint::default());
        let _s = crate::session::enter(session.clone());
        let host = Arc::new(Mailbox::default());
        // T1 assembles on its next frame (a 60 Hz tick and a bit), puts the tree in the mailbox and wakes
        let t1 = {
            let (session, host) = (session.clone(), host.clone());
            std::thread::spawn(move || {
                let _s = crate::session::enter(session);
                check_not_in_callback("a11yWanted");
                std::thread::sleep(Duration::from_millis(30));
                wake(); // an unrelated delivery first: the waiter looks and keeps waiting
                *host.full.lock() = Some(full_tree());
                wake();
            })
        };
        let t0 = Instant::now();
        let got = wait_initial(&*host, Duration::from_secs(10));
        let waited = t0.elapsed();
        t1.join().unwrap();
        assert!(got.is_some_and(|t| t.tree.is_some()));
        assert!(waited >= Duration::from_millis(25) && waited < Duration::from_secs(5), "{waited:?}");
    }

    #[test]
    fn an_activation_takes_a_tree_already_delivered_and_gives_up_at_the_bound() {
        let _s = crate::session::enter(Arc::new(crate::session::WindowHostEndpoint::default()));
        let host = Mailbox::default();
        *host.full.lock() = Some(full_tree());
        let t0 = Instant::now();
        assert!(wait_initial(&host, Duration::from_secs(10)).is_some());
        assert!(t0.elapsed() < Duration::from_secs(5));
        // nothing comes: the placeholder after the bound
        let t0 = Instant::now();
        assert!(wait_initial(&host, Duration::from_millis(60)).is_none());
        let waited = t0.elapsed();
        assert!(waited >= Duration::from_millis(60) && waited < Duration::from_secs(5), "{waited:?}");
    }

    #[test]
    fn t1_never_waits_for_itself() {
        let _s = crate::session::enter(Arc::new(crate::session::WindowHostEndpoint::default()));
        // this thread entered TS (T0 = T1): waiting here would wait for a frame only this thread can run
        check_not_in_callback("a11yWanted");
        let host = Mailbox::default();
        let t0 = Instant::now();
        assert!(wait_initial(&host, Duration::from_secs(10)).is_none());
        assert!(t0.elapsed() < Duration::from_secs(5));
        *host.full.lock() = Some(full_tree());
        assert!(wait_initial(&host, Duration::from_secs(10)).is_some(), "a tree already there is still taken");
    }

    #[test]
    fn platform_requires_version_one() {
        struct Endpoint(u32);
        impl AccessibilityPlatform for Endpoint {
            fn version(&self) -> u32 {
                self.0
            }
            fn announce(&self, _: &str, _: bool) {}
            fn wake(&self) {}
            #[cfg(target_os = "macos")]
            fn timer(&self, _: bool) {}
        }
        set_platform(Some(Arc::new(Endpoint(2))));
        assert!(!has_platform());
        set_platform(Some(Arc::new(Endpoint(1))));
        assert!(has_platform());
        set_platform(None);
        assert!(!has_platform());
    }
}
