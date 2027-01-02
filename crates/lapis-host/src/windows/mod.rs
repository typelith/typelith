//! Windows Surface Kernel: pure Rust over `windows-sys`, zero C glue.
//! The window keeps `linux::Window`'s contract (and `apple_window::Window`'s)
//! so Lapis selects it by cfg alone. Each window owns one pump thread: it
//! creates the HWND (Win32 delivers a window's messages to its creating
//! thread), runs `GetMessageW`, and alone publishes the session's metrics and
//! input. T0 only posts messages, `BitBlt`s and waits on `DwmFlush`. No lock
//! guard is held across a blocking wait or a GDI call.
use crate::edit_route::{EditHooks, ImeClient, Router};
use crate::session::{self, WindowHostEndpoint};
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use parking_lot::Mutex;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::Graphics::Dwm::DwmFlush;
use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC, ReleaseDC,
    SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ, SRCCOPY,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    PostMessageW, SetWindowDisplayAffinity, SetWindowTextW, WDA_EXCLUDEFROMCAPTURE, WDA_MONITOR, WDA_NONE, WM_APP,
};

pub use crate::input::{drain_inputs, push_input, Input, LithPointerSample, Wheel};

mod tsf;
mod ime;
mod imm;
mod keymap;
mod manipulation;
mod pump;
mod touchpad;
pub(crate) mod uia;

pub use crate::TitleBar;
pub(crate) use crate::keys::{IN_DOWN, IN_MOVE, IN_UP};

/// T0 → pump requests.
pub(crate) const WM_LITH_CLOSE: u32 = WM_APP + 1;
pub(crate) const WM_LITH_CURSOR: u32 = WM_APP + 2;
/// T1 → pump: drain the accessibility mailbox (`crate::a11y`).
pub(crate) const WM_LITH_A11Y: u32 = WM_APP + 3;
/// The edit platform → pump: re-sync IMM32 with the focused field, and TS has answered input.
pub(crate) const WM_LITH_IME: u32 = WM_APP + 4;
/// T0 → pump: bring the window to the front (`wParam` 1), or only ask for attention.
pub(crate) const WM_LITH_ACTIVATE: u32 = WM_APP + 5;
/// T0/T1 → pump: set window state (`wParam`: 0 normal, 1 maximized, 2 minimized, 3 fullscreen).
pub(crate) const WM_LITH_STATE: u32 = WM_APP + 6;
/// T0/T1 → pump: resize client area (`wParam`: width in points, `lParam`: height in points).
pub(crate) const WM_LITH_RESIZE: u32 = WM_APP + 7;
/// T0/T1 → pump: custom title bar action (`wParam`: 0 move / double-click zoom, 1 system menu).
pub(crate) const WM_LITH_TITLEBAR: u32 = WM_APP + 8;

/// What the Vulkan swapchain needs for `VK_KHR_win32_surface`
/// (`lapis_gpu::RawWindow::Win32`). Valid while the `Window` is open.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RawSurface {
    pub hinstance: isize,
    pub hwnd: isize,
}

/// State shared by T0 (the `Window`) and the pump. Every field is atomic; the
/// pump is the only writer of all but `closed` and `cursor`.
pub(crate) struct Shared {
    hwnd: AtomicIsize,
    hinstance: AtomicIsize,
    dpi: AtomicU32,
    fps: AtomicU64,
    extent: AtomicU64,
    visible: AtomicBool,
    closed: AtomicBool,
    cursor: AtomicU32,
}
impl Shared {
    fn new() -> Self {
        Self {
            hwnd: AtomicIsize::new(0),
            hinstance: AtomicIsize::new(0),
            dpi: AtomicU32::new(96),
            fps: AtomicU64::new(60f64.to_bits()),
            extent: AtomicU64::new(0),
            visible: AtomicBool::new(false),
            closed: AtomicBool::new(false),
            cursor: AtomicU32::new(0),
        }
    }
    fn hwnd(&self) -> Option<HWND> {
        let h = self.hwnd.load(Ordering::Acquire);
        (h != 0 && !self.closed.load(Ordering::Acquire)).then_some(h as HWND)
    }
    pub(crate) fn scale(&self) -> f64 {
        keymap::dpi_scale(self.dpi.load(Ordering::Acquire))
    }
    pub(crate) fn fps(&self) -> f64 {
        f64::from_bits(self.fps.load(Ordering::Acquire))
    }
    pub(crate) fn set_extent(&self, w: i32, h: i32) {
        self.extent
            .store((u64::from(w as u32) << 32) | u64::from(h as u32), Ordering::Release);
    }
    fn device_size(&self) -> (i32, i32) {
        let e = self.extent.load(Ordering::Acquire);
        ((e >> 32) as i32, e as u32 as i32)
    }
}

const _: fn() = || {
    fn shared_across_threads<T: Send + Sync>() {}
    shared_across_threads::<Window>();
};

pub struct Window {
    shared: Arc<Shared>,
    custom_title_bar: bool,
    last_wake: Mutex<Option<Instant>>,
    staging: Mutex<Option<Dib>>,
    session: Arc<WindowHostEndpoint>,
    /// This window's text input (the session's edit platform while it is open)
    edit: Arc<EditHooks>,
    ime: Arc<imm::Client>,
    /// `invalidate` has run
    released: AtomicBool,
}

impl Window {
    /// Opens a toplevel of `w` x `h` points filled with `clear` (premultiplied RGBA8).
    pub fn open(w: i32, h: i32, clear: u32) -> Result<Self, &'static str> {
        Self::open_with(w, h, clear, false)
    }
    /// Opens a toplevel, with `custom_title_bar` removing the non-client caption before `ShowWindow` while keeping DWM shadow and resize edges.
    pub fn open_with(w: i32, h: i32, clear: u32, custom_title_bar: bool) -> Result<Self, &'static str> {
        if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) {
            return Err("invalid window size");
        }
        let session = session::current();
        let shared = Arc::new(Shared::new());
        // The edit platform reaches IMM32 on the pump thread, which owns the window's input context.
        let wake_shared = shared.clone();
        let ime = Arc::new(imm::Client::new(Box::new(move || {
            if let Some(hwnd) = wake_shared.hwnd() {
                // SAFETY: as in set_cursor.
                unsafe { PostMessageW(hwnd, WM_LITH_IME, 0, 0) };
            }
        })));
        let router = Arc::new(Router::default());
        router.set_ime(Some(ime.clone()));
        let (ready, created) = mpsc::channel();
        let (pump_shared, pump_session, pump_router, pump_ime) = (shared.clone(), session.clone(), router.clone(), ime.clone());
        std::thread::Builder::new()
            .name("lith-win32".into())
            .spawn(move || pump::run(w, h, clear, custom_title_bar, pump_session, pump_shared, pump_router, pump_ime, ready))
            .map_err(|_| "cannot start the Win32 event thread")?;
        created.recv().map_err(|_| "the Win32 event thread exited")??;
        let edit = Arc::new(EditHooks::on_window_thread(router, ime.clone()));
        session::with(&session, || {
            crate::text_edit::set_platform(Some(edit.clone()));
            ime.update();
        });
        Ok(Self {
            shared,
            custom_title_bar,
            last_wake: Mutex::new(None),
            staging: Mutex::new(None),
            session,
            edit,
            ime,
            released: AtomicBool::new(false),
        })
    }
    pub fn scale(&self) -> f64 {
        self.shared.scale().max(1.)
    }
    pub fn fps(&self) -> f64 {
        self.shared.fps()
    }
    pub fn visible(&self) -> bool {
        self.shared.hwnd().is_some() && self.shared.visible.load(Ordering::Acquire)
    }
    /// Blocks until the next DWM composition (at most about one display
    /// period) and returns the milliseconds since the previous wake. 0 once closed.
    pub fn wait_vsync(&self, _limit: Option<Duration>) -> (f64, bool) {
        if self.shared.hwnd().is_none() {
            return (0., false);
        }
        let period = Duration::try_from_secs_f64(1. / self.fps().clamp(1., 1000.)).unwrap_or(Duration::from_millis(16));
        let start = Instant::now();
        // SAFETY: no arguments; blocks this thread only.
        // The window's own thread waits for a picture: look for it at once.
        let hurry = self.session.awaited_size().is_some();
        if hurry { std::thread::sleep(Duration::from_millis(1)); }
        let flushed = hurry || unsafe { DwmFlush() } >= 0;
        let spent = start.elapsed();
        // DWM off (or a hidden window it does not compose): pace by the period.
        if !flushed || (!hurry && !self.visible() && spent < period) {
            std::thread::sleep(period.saturating_sub(spent));
        }
        if self.shared.hwnd().is_none() {
            return (0., false);
        }
        // Session focus changes without an edit effect (a blur with no marked text): the IME follows per frame.
        session::with(&self.session, || self.ime.update());
        let now = Instant::now();
        let mut last = self.last_wake.lock();
        let dt = last.map_or(period, |t| now - t);
        *last = Some(now);
        (dt.as_secs_f64() * 1e3, false)
    }
    /// No MenuFlyout backend yet. Refuse so the caller can draw the menu.
    pub fn popup_menu(&self, _menu: crate::menu::Menu) -> bool { false }
    pub fn set_cursor(&self, kind: u32) {
        if self.shared.cursor.swap(kind, Ordering::AcqRel) == kind {
            return;
        }
        if let Some(hwnd) = self.shared.hwnd() {
            // SAFETY: posting to a window of another thread is allowed; a
            // destroyed handle only makes the call fail.
            unsafe { PostMessageW(hwnd, WM_LITH_CURSOR, 0, 0) };
        }
    }
    /// `linux::Window::activate`; Windows has no tokens. It lets a process take the foreground when it is the one the user works in, or
    /// was given the right by that one (`SetForegroundWindow`, `AllowSetForegroundWindow`). Refused, the task bar button flashes.
    pub fn activate(&self, action: Option<&str>) -> bool {
        // SAFETY: as in set_cursor.
        self.shared.hwnd().is_some_and(|hwnd| unsafe { PostMessageW(hwnd, WM_LITH_ACTIVATE, action.is_some().into(), 0) } != 0)
    }
    pub fn set_title(&self, title: &str) -> bool {
        let Some(hwnd) = self.shared.hwnd() else { return false };
        let text = pump::wide(title);
        // SAFETY: `text` is NUL-terminated and outlives the call; a destroyed handle makes Win32 return 0.
        unsafe { SetWindowTextW(hwnd, text.as_ptr()) != 0 }
    }
    /// Sets the window state (0 normal, 1 maximized, 2 minimized, 3 fullscreen); false once closed.
    pub fn set_state(&self, state: u8) -> bool {
        if state > 3 {
            return false;
        }
        // SAFETY: as in set_cursor.
        self.shared.hwnd().is_some_and(|hwnd| unsafe { PostMessageW(hwnd, WM_LITH_STATE, state.into(), 0) } != 0)
    }
    /// Resizes the window's client area to `w` x `h` points; false once closed or out of bounds.
    pub fn resize(&self, w: i32, h: i32) -> bool {
        if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) {
            return false;
        }
        // SAFETY: as in set_cursor.
        self.shared.hwnd().is_some_and(|hwnd| unsafe { PostMessageW(hwnd, WM_LITH_RESIZE, w as usize, h as isize) } != 0)
    }
    /// Custom title bar interactions (`Move` / `Menu`); false when the window uses the desktop title bar or is closed.
    pub fn title_bar(&self, ask: TitleBar) -> bool {
        if !self.custom_title_bar {
            return false;
        }
        let code = match ask {
            TitleBar::Move => 0,
            TitleBar::Menu => 1,
        };
        // SAFETY: as in set_cursor.
        self.shared.hwnd().is_some_and(|hwnd| unsafe { PostMessageW(hwnd, WM_LITH_TITLEBAR, code, 0) } != 0)
    }
    /// 0 no window, 1 enforced, 2 limited (`WDA_MONITOR` fallback), 3 Win32 error.
    pub fn protect_from_capture(&self, on: bool) -> u32 {
        let Some(hwnd) = self.shared.hwnd() else { return 0 };
        // SAFETY: `hwnd` belongs to this process; an unsupported or destroyed handle makes Win32 return 0.
        unsafe {
            if !on {
                return if SetWindowDisplayAffinity(hwnd, WDA_NONE) != 0 { 1 } else { 3 };
            }
            if SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) != 0 {
                return 1;
            }
            if SetWindowDisplayAffinity(hwnd, WDA_MONITOR) != 0 {
                return 2;
            }
            3
        }
    }
    /// Copies a premultiplied RGBA8 frame (memory order R, G, B, A) of
    /// `w * h` device pixels to the client area through a DIB section.
    pub fn present(&self, px: &[u32], w: i32, h: i32) -> bool {
        if !(1..=16384).contains(&w) || !(1..=16384).contains(&h) || px.len() < (w * h) as usize {
            return false;
        }
        if self.shared.hwnd().is_none() {
            return false;
        }
        let mut dib = self.staging.lock().take();
        if dib.as_ref().is_none_or(|d| d.size() != (w, h)) {
            dib = Dib::new(w, h);
        }
        let Some(mut dib) = dib else { return false };
        dib.write_rgba(&px[..(w * h) as usize]);
        let ok = self.blit(&dib);
        *self.staging.lock() = Some(dib);
        ok
    }
    /// The CPU present primitive behind `lapis_gpu::cpu::FrameSink` (whose
    /// impl lives in `crates/lapis`): `BitBlt` a whole DIB to the client area.
    pub fn blit(&self, dib: &Dib) -> bool {
        let Some(hwnd) = self.shared.hwnd() else { return false };
        let (w, h) = dib.size();
        // SAFETY: GetDC on another thread's window is allowed; the DC is
        // released before returning. The DIB's memory DC is owned by `dib`.
        unsafe {
            let dc = GetDC(hwnd);
            if dc.is_null() {
                return false;
            }
            let ok = BitBlt(dc, 0, 0, w, h, dib.dc, 0, 0, SRCCOPY) != 0;
            GdiFlush();
            ReleaseDC(hwnd, dc);
            ok
        }
    }
    pub fn raw(&self) -> Option<RawSurface> {
        self.shared.hwnd().map(|hwnd| RawSurface {
            hinstance: self.shared.hinstance.load(Ordering::Acquire),
            hwnd: hwnd as isize,
        })
    }
    /// The client extent in device pixels (a swapchain's extent).
    pub fn device_size(&self) -> Option<(i32, i32)> {
        self.shared.hwnd().map(|_| self.shared.device_size())
    }
    pub fn invalidate(&self) {
        // `closed`: the window is gone, also when something else destroyed it; what we hold for it still has to go.
        if self.released.swap(true, Ordering::AcqRel) {
            return;
        }
        let gone = self.shared.closed.swap(true, Ordering::AcqRel);
        let hwnd = self.shared.hwnd.load(Ordering::Acquire);
        if !gone && hwnd != 0 {
            // The pump destroys the window; WM_DESTROY ends its loop. Never
            // joined: close may run on the pump itself (a close callback).
            // SAFETY: as in set_cursor.
            unsafe { PostMessageW(hwnd as HWND, WM_LITH_CLOSE, 0, 0) };
        }
        self.staging.lock().take();
        self.edit.router.set_ime(None);
        let ours: Arc<dyn crate::text_edit::EditPlatform> = self.edit.clone();
        session::with(&self.session, || crate::text_edit::clear_platform(&ours));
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

/// A top-down 32-bit DIB section selected into its own memory DC: the CPU
/// frame buffer of the BitBlt present path. Memory order B, G, R, X
/// (`lapis_gpu::cpu::PixelLayout` Bgra; GDI ignores alpha), stride `4 * w`.
pub struct Dib {
    dc: HDC,
    bitmap: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    width: i32,
    height: i32,
}
// SAFETY: the DC and bitmap belong to no window and are used by whichever
// single thread holds the `Dib` (`&mut` for writes, `&` for BitBlt).
unsafe impl Send for Dib {}

impl Dib {
    pub fn new(width: i32, height: i32) -> Option<Self> {
        if !(1..=16384).contains(&width) || !(1..=16384).contains(&height) {
            return None;
        }
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: width,
                biHeight: -height,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB,
                ..Default::default()
            },
            ..Default::default()
        };
        // SAFETY: plain GDI object creation; every failure path frees what was made.
        unsafe {
            let dc = CreateCompatibleDC(std::ptr::null_mut());
            if dc.is_null() {
                return None;
            }
            let mut bits = std::ptr::null_mut();
            let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
            if bitmap.is_null() || bits.is_null() {
                if !bitmap.is_null() {
                    DeleteObject(bitmap);
                }
                DeleteDC(dc);
                return None;
            }
            let old = SelectObject(dc, bitmap);
            Some(Self {
                dc,
                bitmap,
                old,
                bits: bits.cast(),
                width,
                height,
            })
        }
    }
    pub fn size(&self) -> (i32, i32) {
        (self.width, self.height)
    }
    pub fn stride(&self) -> usize {
        self.width as usize * 4
    }
    /// The pixels, after GDI finished any batched drawing into them.
    pub fn bytes_mut(&mut self) -> &mut [u8] {
        // SAFETY: CreateDIBSection returned `stride * height` bytes that live
        // as long as the bitmap; `&mut self` makes this the only view.
        unsafe {
            GdiFlush();
            std::slice::from_raw_parts_mut(self.bits, self.stride() * self.height as usize)
        }
    }
    /// Writes premultiplied RGBA8 words (memory order R, G, B, A).
    pub fn write_rgba(&mut self, px: &[u32]) {
        let bytes = self.bytes_mut();
        for (d, &v) in bytes.chunks_exact_mut(4).zip(px) {
            d.copy_from_slice(&crate::pixels::to_bgra(v).to_le_bytes());
        }
    }
}
impl Drop for Dib {
    fn drop(&mut self) {
        // SAFETY: restores the DC's original bitmap before deleting ours.
        unsafe {
            SelectObject(self.dc, self.old);
            DeleteObject(self.bitmap);
            DeleteDC(self.dc);
        }
    }
}
