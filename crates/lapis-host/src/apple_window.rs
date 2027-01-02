//! Main owns the platform context. T0 retains an independent layer lease before
//! calling Metal. No mutex guard crosses a native call or a wait.
pub use crate::input::{drain_inputs, push_input, Input, LithPointerSample, Wheel};
#[cfg(target_os = "macos")]
pub use crate::launcher::{a11y_selftest, editable_window, text_input_selftest};
#[cfg(all(target_os = "macos", feature = "test-probes"))]
pub use crate::launcher::window_selftest;
use std::ffi::c_void;
use std::time::Duration;
use std::sync::{atomic::{AtomicBool, Ordering}, Arc};
use parking_lot::Mutex;

#[repr(C)]
#[derive(Debug, Copy, Clone)]
pub struct FrameCounters {
    pub simulated: u64,
    pub encoded: u64,
    pub submitted: u64,
    pub presentation_accepted: u64,
    pub displayed: u64,
    pub dropped: u64,
}

extern "C" {
    fn ldp_metal_host() -> *const c_void;
    fn ldp_counters(layer: *mut c_void, simulated: u64) -> FrameCounters;
    #[cfg(target_os = "ios")]
    fn pthread_main_np() -> i32;
    #[cfg(target_os = "macos")]
    fn lith_mac_open(w: i32, h: i32, clear: u32, custom_title_bar: bool, error: *mut i32) -> *mut c_void;
    #[cfg(target_os = "ios")]
    fn lith_mac_open(w: i32, h: i32, clear: u32, error: *mut i32) -> *mut c_void;
    fn lith_mac_close(ctx: *mut c_void);
    #[cfg(target_os = "macos")]
    fn lith_mac_set_title(ctx: *mut c_void, title: *const u8, len: usize) -> i32;
    #[cfg(target_os = "macos")]
    fn lith_mac_activate(ctx: *mut c_void, user_action: bool) -> i32;
    #[cfg(target_os = "macos")]
    fn lith_mac_set_state(ctx: *mut c_void, target: u8) -> u32;
    #[cfg(target_os = "macos")]
    fn lith_mac_state_status(ctx: *mut c_void) -> u32;
    #[cfg(target_os = "macos")]
    fn lith_mac_resize(ctx: *mut c_void, w: i32, h: i32) -> i32;
    #[cfg(target_os = "macos")]
    fn lith_mac_title_bar(ctx: *mut c_void, kind: u32) -> i32;
    fn lith_mac_scale(ctx: *mut c_void) -> f64;
    fn lith_mac_layer(ctx: *mut c_void) -> *mut c_void;
    fn lith_mac_wait_vsync(ctx: *mut c_void, limit_ns: i64, expired: *mut i32) -> f64;
    fn lith_mac_wake_vsync(ctx: *mut c_void);
    fn lith_mac_vsync_wake_seq(ctx: *mut c_void) -> u64;
    fn lith_mac_try_pause_vsync(ctx: *mut c_void, expected_seq: u64) -> i32;
    #[cfg(target_os = "macos")]
    fn lith_mac_take_vsync_tick(ctx: *mut c_void) -> i32;
    fn lith_mac_fps(ctx: *mut c_void) -> f64;
    fn lith_mac_visible(ctx: *mut c_void) -> i32;
    fn lith_effect(
        layer: *mut c_void,
        lane: u32,
        kind: u32,
        value: u32,
        request: u64,
        anchor: u32,
        x: f64,
        y: f64,
        items: *const NativeMenuEntry,
        count: usize,
        reply: Option<extern "C" fn(*mut c_void, u64, u64)>,
        token: *mut c_void,
    ) -> i32;
    fn ldp_release(object: *mut c_void);
    fn ldp_present_cpu(layer: *mut c_void, pixels: *const u32, w: i32, h: i32) -> i32;
}

pub(crate) struct Context(*mut c_void);
// Only the thread-safe snapshot accessors and display clock are invoked
// outside Main. The last Arc release schedules destruction on Main.
unsafe impl Send for Context {}
unsafe impl Sync for Context {}
/// Each surface binds each lane to its first caller. Main consumes both.
#[derive(Clone, Copy)]
pub enum Producer {
    Render,
    Ui,
}

pub enum SurfaceEffect {
    Cursor(u32),
    Haptic {
        style: u32,
        anchor: u32,
    },
    ContextMenu(crate::menu::Menu),
    MenuBar(Option<crate::menu::Menu>),
    Chrome {
        resizable: bool,
        transparent: bool,
    },
    StatusBar(u32),
}
#[repr(C)]
struct NativeMenuEntry {
    id: u64,
    parent: i32,
    flags: u32,
    title: *const u8,
    title_len: usize,
    shortcut: *const u8,
    shortcut_len: usize,
    icon: *const u8,
    icon_len: usize,
}
type Reply = crate::menu::Menu;
extern "C" fn complete_menu(token: *mut c_void, request: u64, item: u64) {
    // Native owns this allocation only after successful enqueue.
    let menu = unsafe { Box::from_raw(token.cast::<Reply>()) };
    if request == u64::from(menu.request) { menu.select(item); }
}

// AppKit serializes activations on Main. A final zero releases the token
// on replacement, failed presentation or detach.
extern "C" fn bar_event(token: *mut c_void, request: u64, item: u64) {
    if item == 0 {
        unsafe { drop(Box::from_raw(token.cast::<Reply>())) };
    } else {
        #[cfg(target_os = "macos")]
        {
            let menu = unsafe { &*token.cast::<Reply>() };
            if request == u64::from(menu.request) { menu.activate(item); }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = request;
    }
}

impl Drop for Context {
    fn drop(&mut self) {
        let raw = self.0 as usize;
        #[cfg(target_os = "macos")]
        crate::launcher::post_main(crate::launcher::Turn::Own, move || unsafe { lith_mac_close(raw as *mut c_void) });
        #[cfg(target_os = "ios")]
        unsafe {
            lith_mac_close(raw as *mut c_void)
        };
    }
}
// A producer attaches to the window of the binding, even when another window has focus.
#[cfg(target_os = "macos")]
pub(crate) fn attach(session: &crate::session::WindowHostEndpoint, make: super::external::Attach) -> u32 {
    let Some(context) = session.surface.lock().upgrade() else { return 0 };
    crate::launcher::on_main(crate::launcher::Turn::Inside, move || {
        // SAFETY: the context stays live through the call. lith_mac_layer transfers a retain.
        let layer = unsafe { lith_mac_layer(context.0) };
        if layer.is_null() { return 0; }
        let slot = make(layer);
        // SAFETY: the producer has taken its own reference if it needs one.
        unsafe { ldp_release(layer) };
        slot
    })
}

pub struct Window {
    handle: Mutex<Option<Arc<Context>>>,
    // A concurrent caller skips, never waits on drawable acquisition.
    encoding: AtomicBool,
}
/// Static presenter callbacks for the Metal device.
pub fn metal_host() -> *const c_void {
    unsafe { ldp_metal_host() }
}
/// A retained layer, stamped for just this acquisition.
/// ```compile_fail,E0505
/// use lapis_host::apple_window::Window;
/// fn invalid(window: Window) {
///     let layer = window.layer();
///     drop(window);
///     drop(layer);
/// }
/// ```
pub struct MetalLayer<'a> {
    window: &'a Window,
    layer: *mut c_void,
}
impl MetalLayer<'_> {
    pub fn raw(&self) -> *mut c_void {
        self.layer
    }
}
impl Drop for MetalLayer<'_> {
    fn drop(&mut self) {
        unsafe { ldp_release(self.layer) };
        self.window.encoding.store(false, Ordering::Release);
    }
}
impl Window {
    pub fn open(w: i32, h: i32, clear: u32) -> Result<Self, &'static str> {
        Self::open_with(w, h, clear, false)
    }
    pub fn open_with(w: i32, h: i32, clear: u32, custom_title_bar: bool) -> Result<Self, &'static str> {
        if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) {
            return Err("invalid window size");
        }
        #[cfg(target_os = "ios")]
        if custom_title_bar {
            return Err("customTitleBar is not supported on iOS");
        }
        // UIKit calls never join a compositor. WindowHostEndpoint is !Send, so
        // requiring T1 to open a window also keeps its final drain off Main.
        #[cfg(target_os = "ios")]
        if unsafe { pthread_main_np() } != 0 {
            return Err("a UIKit surface requires a UI worker");
        }
        let open = move || {
            let mut err = 0;
            #[cfg(target_os = "macos")]
            let h = unsafe { lith_mac_open(w, h, clear, custom_title_bar, &mut err) };
            #[cfg(target_os = "ios")]
            let h = unsafe { lith_mac_open(w, h, clear, &mut err) };
            if h.is_null() {
                return Err(match err {
                    1 => "not on the main thread",
                    2 => "no Metal device",
                    3 => "no display",
                    4 => "window allocation failed",
                    5 => "no host Metal layer",
                    6 => "empty window size",
                    _ => "unknown reason",
                });
            }
            let context = Arc::new(Context(h));
            #[cfg(target_os = "macos")]
            { *crate::session::current().surface.lock() = Arc::downgrade(&context); }
            Ok(Self {
                handle: Mutex::new(Some(context)),
                encoding: AtomicBool::new(false),
            })
        };
        #[cfg(target_os = "macos")]
        return crate::launcher::on_main(crate::launcher::Turn::Own, open);
        #[cfg(target_os = "ios")]
        open()
    }
    fn lease(&self) -> Option<Arc<Context>> {
        self.handle.lock().clone()
    }
    pub fn layer(&self) -> Option<MetalLayer<'_>> {
        let h = self.lease()?;
        if self.encoding.swap(true, Ordering::AcqRel) {
            return None;
        }
        let layer = unsafe { lith_mac_layer(h.0) };
        if layer.is_null() {
            self.encoding.store(false, Ordering::Release);
            return None;
        }
        Some(MetalLayer {
            window: self,
            layer,
        })
    }
    pub fn counters(&self, simulated: u64) -> Option<FrameCounters> {
        self.layer()
            .map(|layer| unsafe { ldp_counters(layer.raw(), simulated) })
    }
    pub fn scale(&self) -> f64 {
        self.lease()
            .map_or(1., |h| unsafe { lith_mac_scale(h.0) }.max(1.))
    }
    pub fn fps(&self) -> f64 {
        self.lease().map_or(60., |h| unsafe { lith_mac_fps(h.0) })
    }
    pub fn visible(&self) -> bool {
        self.lease()
            .is_some_and(|h| unsafe { lith_mac_visible(h.0) } != 0)
    }
    pub fn wait_vsync(&self, limit: Option<Duration>) -> (f64, bool) {
        let ns = limit.map_or(-1, |d| d.as_nanos().min(i64::MAX as u128) as i64);
        let mut expired = 0;
        let dt = self.lease().map_or(0., |h| unsafe { lith_mac_wait_vsync(h.0, ns, &mut expired) });
        (dt, expired != 0)
    }
    pub fn wake_vsync(&self) {
        if let Some(h) = self.lease() {
            unsafe { lith_mac_wake_vsync(h.0) };
        }
    }
    pub fn vsync_wake_seq(&self) -> u64 {
        self.lease()
            .map_or(0, |h| unsafe { lith_mac_vsync_wake_seq(h.0) })
    }
    pub fn try_pause_vsync(&self, expected_seq: u64) -> crate::PauseResult {
        // 1 paused, 0 a wake raced the pause, -1 this clock cannot pause (iOS).
        match self.lease().map(|h| unsafe { lith_mac_try_pause_vsync(h.0, expected_seq) }) {
            Some(1) => crate::PauseResult::Paused,
            Some(0) => crate::PauseResult::WokenConcurrently,
            _ => crate::PauseResult::Unsupported,
        }
    }
    pub fn take_vsync_tick(&self) -> bool {
        #[cfg(target_os = "macos")]
        {
            self.lease()
                .is_none_or(|h| unsafe { lith_mac_take_vsync_tick(h.0) } != 0)
        }
        #[cfg(not(target_os = "macos"))]
        {
            true
        }
    }
    #[cfg(target_os = "macos")]
    pub fn set_title(&self, title: &str) -> bool {
        let Some(h) = self.lease() else { return false };
        let title = title.to_owned();
        crate::launcher::on_main(crate::launcher::Turn::Own, move || {
            // SAFETY: the lease keeps the context alive on Main and AppKit copies the UTF-8 before return.
            unsafe { lith_mac_set_title(h.0, title.as_ptr(), title.len()) != 0 }
        })
    }
    #[cfg(target_os = "macos")]
    pub fn activate(&self, action: Option<&str>) -> bool {
        let Some(h) = self.lease() else { return false };
        // AppKit decides from the system's user activity. There is no activation token to pass on.
        let user_action = action.is_some();
        crate::launcher::on_main(crate::launcher::Turn::Own, move || {
            // SAFETY: the lease holds the context until Main finishes the request.
            unsafe { lith_mac_activate(h.0, user_action) != 0 }
        })
    }
    #[cfg(target_os = "macos")]
    /// 0 refused, 1 done, 3 under way: see `state_status`.
    pub fn set_state(&self, state: u8) -> u32 {
        let Some(h) = self.lease() else { return 0 };
        crate::launcher::on_main(crate::launcher::Turn::Own, move || {
            // SAFETY: the lease holds the context until Main finishes or starts the transition.
            unsafe { lith_mac_set_state(h.0, state) }
        })
    }
    #[cfg(target_os = "macos")]
    pub fn state_status(&self) -> u32 {
        let Some(h) = self.lease() else { return 0 };
        // SAFETY: reads an atomic status word on the live context.
        unsafe { lith_mac_state_status(h.0) }
    }
    #[cfg(target_os = "macos")]
    pub fn resize(&self, w: i32, h: i32) -> bool {
        if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) {
            return false;
        }
        let Some(h_ctx) = self.lease() else { return false };
        crate::launcher::on_main(crate::launcher::Turn::Own, move || {
            // SAFETY: the lease holds the context until Main resizes the window.
            unsafe { lith_mac_resize(h_ctx.0, w, h) != 0 }
        })
    }
    #[cfg(target_os = "macos")]
    pub fn title_bar(&self, ask: crate::TitleBar) -> bool {
        let Some(h) = self.lease() else { return false };
        let kind = match ask {
            crate::TitleBar::Move => 0,
            crate::TitleBar::Menu => 1,
        };
        crate::launcher::on_main(crate::launcher::Turn::Own, move || {
            // SAFETY: the lease holds the context until Main handles the title bar request.
            unsafe { lith_mac_title_bar(h.0, kind) != 0 }
        })
    }
    pub fn set_cursor(&self, kind: u32) {
        self.effect(Producer::Ui, SurfaceEffect::Cursor(kind));
    }
    pub fn popup_menu(&self, menu: crate::menu::Menu) -> bool {
        self.effect(Producer::Ui, SurfaceEffect::ContextMenu(menu))
    }
    /// Copy payloads synchronously, release the layer before any modal work.
    pub fn effect(&self, lane: Producer, effect: SurfaceEffect) -> bool {
        let Some(h) = self.lease() else { return false };
        let mut rows = Vec::new();
        let mut token = std::ptr::null_mut();
        let mut request = 0;
        let mut point = [0.; 2];
        let bar = matches!(effect, SurfaceEffect::MenuBar(_));
        let (kind, value, anchor) = match effect {
            SurfaceEffect::Cursor(k) => (0, k, 0),
            SurfaceEffect::Haptic { style, anchor } if style <= 6 => (1, style, anchor),
            SurfaceEffect::MenuBar(None) => (5, 0, 0),
            SurfaceEffect::ContextMenu(menu) | SurfaceEffect::MenuBar(Some(menu)) => {
                if menu.bar != bar { return false; }
                request = menu.request.into();
                point = menu.point;
                rows.extend(menu.items.iter().map(|e| NativeMenuEntry {
                    id: e.id, parent: e.parent, flags: e.flags,
                    title: e.title.as_ptr(), title_len: e.title.len(),
                    shortcut: e.shortcut.as_ptr(), shortcut_len: e.shortcut.len(),
                    icon: e.icon.as_ptr(), icon_len: e.icon.len(),
                }));
                token = Box::into_raw(Box::new(menu)).cast::<c_void>();
                (if bar { 5 } else { 2 }, 0, 0)
            }
            SurfaceEffect::Chrome {
                resizable,
                transparent,
            } => (3, resizable as u32 | ((transparent as u32) << 1), 0),
            SurfaceEffect::StatusBar(style) if style <= 3 && style != 2 => (4, style, 0),
            _ => return false,
        };
        // lith_mac_layer transfers a retain. The native call copies all UTF-8
        // bytes before returning and takes the reply only on success.
        unsafe {
            let layer = lith_mac_layer(h.0);
            let accepted = !layer.is_null()
                && lith_effect(
                    layer,
                    lane as u32,
                    kind,
                    value,
                    request,
                    anchor,
                    point[0],
                    point[1],
                    rows.as_ptr(),
                    rows.len(),
                    if bar && !token.is_null() { Some(bar_event) } else { (!token.is_null()).then_some(complete_menu) },
                    token,
                ) != 0;
            if !layer.is_null() {
                ldp_release(layer);
            }
            if !accepted && !token.is_null() {
                drop(Box::from_raw(token.cast::<Reply>()));
            }
            accepted
        }
    }
    pub fn present(&self, px: &[u32], w: i32, h: i32) -> bool {
        if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) || px.len() < (w * h) as usize {
            return false;
        }
        self.layer()
            .is_some_and(|l| unsafe { ldp_present_cpu(l.raw(), px.as_ptr(), w, h) } != 0)
    }
    pub fn invalidate(&self) {
        let old = self.handle.lock().take();
        // A paused wait holds a lease, so closing the last handle alone cannot unblock it.
        if let Some(h) = old { unsafe { lith_mac_wake_vsync(h.0) }; }
    }
    pub fn close(&self) {
        self.invalidate();
    }
}
