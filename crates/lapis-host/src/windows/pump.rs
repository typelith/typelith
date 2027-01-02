//! The per-window pump thread: class registration, the HWND, `GetMessageW`
//! and the window procedure. Runs inside the window's session scope, so
//! `push_input` and the metrics publisher reach that session alone.
use super::imm;
use super::keymap::{self, Utf16Joiner};
use super::{
    Shared, IN_DOWN, IN_MOVE, IN_UP, WM_LITH_A11Y, WM_LITH_ACTIVATE, WM_LITH_CLOSE, WM_LITH_CURSOR, WM_LITH_IME,
    WM_LITH_RESIZE, WM_LITH_STATE, WM_LITH_TITLEBAR,
};
use crate::edit_route::{Key, NativeKey, Router};
use crate::input::{lith_platform_pointer, lith_platform_wheel, push_input as push, LithPointerSample, MouseButtons};
use crate::session::{self, WindowHostEndpoint};
use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::sync::atomic::Ordering;
use std::sync::{mpsc, Arc, Once};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
use windows_sys::Win32::Graphics::Gdi::{
    BeginPaint, CreateSolidBrush, DeleteObject, EndPaint, EnumDisplaySettingsW, FillRect, GetMonitorInfoW,
    MonitorFromRect, MonitorFromWindow, ScreenToClient, DEVMODEW, ENUM_CURRENT_SETTINGS, HBRUSH, HDC, MONITORINFO,
    MONITORINFOEXW, MONITOR_DEFAULTTONEAREST, PAINTSTRUCT,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Performance::QueryPerformanceFrequency;
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows_sys::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
use windows_sys::Win32::UI::HiDpi::{
    AdjustWindowRectExForDpi, GetDpiForWindow, SetThreadDpiAwarenessContext,
    DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, GetDoubleClickTime, GetKeyState, GetKeyboardState, ReleaseCapture, SetCapture, SetKeyboardState,
    ToUnicode, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT, VK_CONTROL, VK_DOWN, VK_END, VK_ESCAPE, VK_HOME, VK_LBUTTON,
    VK_LEFT, VK_LWIN, VK_MENU, VK_NEXT, VK_PRIOR, VK_PROCESSKEY, VK_RETURN, VK_RIGHT, VK_RWIN, VK_SHIFT, VK_TAB, VK_UP,
};
use windows_sys::Win32::UI::Input::Pointer::{
    EnableMouseInPointer, GetPointerInfo, GetPointerPenInfo, GetPointerTouchInfo, POINTER_FLAG_CANCELED,
    POINTER_FLAG_INCONTACT, POINTER_FLAG_PRIMARY, POINTER_FLAG_SECONDBUTTON,
    POINTER_INFO, POINTER_PEN_INFO, POINTER_TOUCH_INFO,
};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

const CLASS: &str = "LithLapisWindow";
const STYLE: WINDOW_STYLE = WS_OVERLAPPEDWINDOW;
/// winuser.h (windows-sys files it under Win32_UI_Controls).
const WM_MOUSELEAVE: u32 = 0x02A3;
const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
const DWMWCP_DONOTROUND: i32 = 1;
const DWMWCP_ROUND: i32 = 2;
/// POINTER_FLAG_FIRSTBUTTON … POINTER_FLAG_FIFTHBUTTON.
const ANY_BUTTON: u32 = 0x10 | 0x20 | 0x40 | 0x80 | 0x100;

#[link(name = "dwmapi", kind = "raw-dylib")]
extern "system" {
    fn DwmExtendFrameIntoClientArea(hwnd: HWND, margins: *const [i32; 4]) -> i32;
}

/// What WM_NCHITTEST answers for `edges::edge`, from the top left corner clockwise.
const RIM: [u32; 8] = [HTTOPLEFT, HTTOP, HTTOPRIGHT, HTRIGHT, HTBOTTOMRIGHT, HTBOTTOM, HTBOTTOMLEFT, HTLEFT];

pub(super) fn wide(s: &str) -> Vec<u16> {
    s.split('\0').next().unwrap_or_default().encode_utf16().chain(Some(0)).collect()
}
fn lo(v: usize) -> u32 {
    (v & 0xffff) as u32
}
fn hi(v: usize) -> u32 {
    ((v >> 16) & 0xffff) as u32
}
fn point_of(lp: LPARAM) -> POINT {
    POINT {
        x: (lp & 0xffff) as i16 as i32,
        y: ((lp >> 16) & 0xffff) as i16 as i32,
    }
}

#[cfg(target_pointer_width = "64")]
unsafe fn set_user_data(hwnd: HWND, v: isize) {
    SetWindowLongPtrW(hwnd, GWLP_USERDATA, v);
}
#[cfg(target_pointer_width = "64")]
unsafe fn user_data(hwnd: HWND) -> isize {
    GetWindowLongPtrW(hwnd, GWLP_USERDATA)
}
#[cfg(target_pointer_width = "32")]
unsafe fn set_user_data(hwnd: HWND, v: isize) {
    SetWindowLongW(hwnd, GWLP_USERDATA, v as i32);
}
#[cfg(target_pointer_width = "32")]
unsafe fn user_data(hwnd: HWND) -> isize {
    GetWindowLongW(hwnd, GWLP_USERDATA) as isize
}

/// System appearance the kernel publishes with every view metric.
#[derive(Clone, Copy, Default, PartialEq)]
struct Env {
    dark: bool,
    high_contrast: bool,
    reduce_motion: bool,
    /// Settings > Accessibility > Text size, in percent.
    text_percent: u32,
}
fn read_dword(key: &str, name: &str) -> Option<u32> {
    let (mut value, mut size) = (0u32, 4u32);
    // SAFETY: NUL-terminated names, and a value of the size given.
    let got = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, wide(key).as_ptr(), wide(name).as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(),
            (&mut value as *mut u32).cast(), &mut size)
    };
    (got == 0).then_some(value)
}
fn read_env() -> Env {
    // SAFETY: fixed-size out-parameters on this thread's stack.
    unsafe {
        let mut hc = HIGHCONTRASTW {
            cbSize: std::mem::size_of::<HIGHCONTRASTW>() as u32,
            ..std::mem::zeroed()
        };
        let high_contrast = SystemParametersInfoW(SPI_GETHIGHCONTRAST, hc.cbSize, (&mut hc as *mut HIGHCONTRASTW).cast(), 0) != 0
            && hc.dwFlags & HCF_HIGHCONTRASTON != 0;
        let mut animate = 1i32;
        let reduce_motion =
            SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&mut animate as *mut i32).cast(), 0) != 0 && animate == 0;
        Env {
            dark: read_dword(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme") == Some(0),
            high_contrast,
            reduce_motion,
            text_percent: read_dword(r"Software\Microsoft\Accessibility", "TextScaleFactor").unwrap_or(100).clamp(100, 225),
        }
    }
}

/// The refresh rate of the monitor the window is on (60 when unknown).
fn monitor_fps(hwnd: HWND) -> f64 {
    // SAFETY: fixed-size out-parameters; `szDevice` is NUL-terminated by Win32.
    unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFOEXW = std::mem::zeroed();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(monitor, (&mut info as *mut MONITORINFOEXW).cast::<MONITORINFO>()) == 0 {
            return 60.;
        }
        let mut mode: DEVMODEW = std::mem::zeroed();
        mode.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
        if EnumDisplaySettingsW(info.szDevice.as_ptr(), ENUM_CURRENT_SETTINGS, &mut mode) == 0 {
            return 60.;
        }
        // 0 and 1 mean "the hardware default".
        match mode.dmDisplayFrequency {
            0 | 1 => 60.,
            hz => hz as f64,
        }
    }
}

pub(super) fn modifiers() -> u32 {
    // SAFETY: GetKeyState reads this thread's message-time key state.
    let down = |vk: u16| unsafe { GetKeyState(vk as i32) } < 0;
    keymap::mods(down(VK_SHIFT), down(VK_CONTROL), down(VK_MENU), down(VK_LWIN) || down(VK_RWIN))
}

/// The scan code of a key message, with its extended bit: the same for a press and its release.
fn scan_code(lp: LPARAM) -> u32 {
    ((lp >> 16) & 0x1ff) as u32
}

/// Lapis key id of a virtual key: the named table, else the character the
/// layout gives it with Shift alone (an isolated key state; flag 4 leaves the
/// kernel's dead-key state untouched, Windows 10 1607+).
fn key_id(vk: u32, lp: LPARAM) -> u32 {
    let named = keymap::vk_named(vk);
    if named != 0 {
        return named;
    }
    let mut state = [0u8; 256];
    // SAFETY: as in `modifiers`.
    if unsafe { GetKeyState(VK_SHIFT as i32) } < 0 {
        state[VK_SHIFT as usize] = 0x80;
    }
    let scan = scan_code(lp);
    let mut buf = [0u16; 4];
    // SAFETY: a 256-byte state and a 4-unit buffer, sizes passed.
    let n = unsafe { ToUnicode(vk, scan, state.as_ptr(), buf.as_mut_ptr(), buf.len() as i32, 4) };
    keymap::printable(n, &buf)
}

/// Touch and pen contacts in 16 slots; ids are `generation << 4 | slot` so a
/// reused slot never aliases its predecessor (ios.m's scheme).
#[derive(Default)]
struct Contacts {
    ids: [Option<u32>; 16],
    last: [LithPointerSample; 16],
    press: u32,
}

pub(super) struct Pump {
    session: Arc<WindowHostEndpoint>,
    shared: Arc<Shared>,
    custom_title_bar: bool,
    background: bool,
    brush: HBRUSH,
    env: Cell<Env>,
    /// The user works in this window or in one of its children; `session.window_key` is its own keyboard focus.
    active: Cell<bool>,
    /// Between WM_ENTERSIZEMOVE and WM_EXITSIZEMOVE
    sizing: Cell<bool>,
    /// In full screen: where the window goes when it leaves.
    fullscreen: Cell<Option<WINDOWPLACEMENT>>,
    last_move: Cell<Option<(Instant, POINT)>>,
    text: RefCell<Utf16Joiner>,
    contacts: RefCell<Contacts>,
    hovering: Cell<bool>,
    mouse: RefCell<MouseButtons>,
    qpc_hz: u64,
    /// Keys take the shared router; IMM32 follows the focused field.
    router: Arc<Router>,
    ime: Arc<imm::Client>,
    /// The IME state last applied (`ImmAssociateContextEx`), and the document offset of the last reconversion string
    ime_on: Cell<Option<bool>>,
    tsf: std::cell::OnceCell<super::tsf::Tsf>,
    reconvert: Cell<Option<u64>>,
    /// Precision Touchpad pinch / rotate / pan (DirectManipulation + raw contacts); none without COM.
    touchpad: std::cell::OnceCell<super::manipulation::Touchpad>,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn run(
    w: i32,
    h: i32,
    clear: u32,
    custom_title_bar: bool,
    session: Arc<WindowHostEndpoint>,
    shared: Arc<Shared>,
    router: Arc<Router>,
    ime: Arc<imm::Client>,
    ready: mpsc::Sender<Result<(), &'static str>>,
) {
    let _scope = session::enter(session.clone());
    static MOUSE_IN_POINTER: Once = Once::new();
    static CLASS_ONCE: Once = Once::new();
    let class = wide(CLASS);
    let title = wide("Lapis");
    let background = std::env::var_os("LITH_UI_WINDOW").is_some_and(|v| v == "background");
    // SAFETY: every call below runs on this thread, which owns the window;
    // `pump` outlives the HWND (the loop ends after WM_NCDESTROY).
    unsafe {
        // Per thread, so a host process keeps its own awareness: windows take
        // the creating thread's DPI context. Fails harmlessly before 1703.
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        // One WM_POINTER pipeline for mouse, touch, pen and touchpad.
        MOUSE_IN_POINTER.call_once(|| {
            EnableMouseInPointer(1);
        });
        let hinstance = GetModuleHandleW(std::ptr::null());
        CLASS_ONCE.call_once(|| {
            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(wndproc),
                hInstance: hinstance,
                lpszClassName: class.as_ptr(),
                ..std::mem::zeroed()
            };
            RegisterClassExW(&wc);
        });
        let [r, g, b, _] = clear.to_le_bytes();
        let mut qpc = 0i64;
        QueryPerformanceFrequency(&mut qpc);
        let apartment = super::tsf::Apartment::enter().ok();
        let pump = Pump {
            session,
            shared: shared.clone(),
            custom_title_bar,
            background,
            brush: CreateSolidBrush(r as COLORREF | (g as COLORREF) << 8 | (b as COLORREF) << 16),
            env: Cell::new(read_env()),
            active: Cell::new(!background),
            sizing: Cell::new(false),
            fullscreen: Cell::new(None),
            last_move: Cell::new(None),
            text: RefCell::default(),
            contacts: RefCell::default(),
            hovering: Cell::new(false),
            mouse: RefCell::default(),
            qpc_hz: qpc.max(1) as u64,
            router,
            ime,
            ime_on: Cell::new(None),
            tsf: Default::default(),
            reconvert: Cell::new(None),
            touchpad: Default::default(),
        };
        let hwnd = CreateWindowExW(
            0,
            class.as_ptr(),
            title.as_ptr(),
            STYLE,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            hinstance,
            (&pump as *const Pump).cast::<c_void>(),
        );
        if hwnd.is_null() {
            DeleteObject(pump.brush);
            let _ = ready.send(Err("Win32 window creation failed"));
            return;
        }
        shared.hinstance.store(hinstance as isize, Ordering::Release);
        // Size the client area in points at the window's own DPI.
        let dpi = GetDpiForWindow(hwnd).max(96);
        shared.dpi.store(dpi, Ordering::Release);
        if custom_title_bar {
            pump.apply_custom_frame(hwnd, true);
        }
        let (outer_w, outer_h) = pump.outer_size_for_client(w, h, dpi);
        SetWindowPos(
            hwnd,
            std::ptr::null_mut(),
            0,
            0,
            outer_w,
            outer_h,
            SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        );
        pump.apply_theme(hwnd);
        pump.refresh_fps(hwnd);
        // UI Automation: before the window is shown, never inside WM_GETOBJECT.
        if apartment.is_some() {
            if let Ok(tsf) = super::tsf::Tsf::new(windows::Win32::Foundation::HWND(hwnd), &pump.session) {
                let _ = pump.tsf.set(tsf);
            }
        }
        if apartment.is_some() {
            if let Ok(t) = super::manipulation::Touchpad::new(hwnd, keymap::dpi_scale(dpi), pump.qpc_hz) {
                let _ = pump.touchpad.set(t);
            }
        }
        crate::a11y::attach_windows(hwnd as isize, false);
        ShowWindow(hwnd, if background { SW_SHOWNOACTIVATE } else { SW_SHOWNORMAL });
        shared.hwnd.store(hwnd as isize, Ordering::Release);
        pump.session.set_native_window(hwnd as usize as u64);
        pump.publish_for(hwnd);
        let _ = ready.send(Ok(()));
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            if msg.hwnd == hwnd && matches!(msg.message, WM_KEYDOWN | WM_KEYUP | WM_SYSKEYDOWN | WM_SYSKEYUP) {
                pump.key_message(&msg);
                continue;
            }
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
        shared.closed.store(true, Ordering::Release);
        shared.visible.store(false, Ordering::Release);
        crate::a11y::detach_windows();
        if user_data(hwnd) != 0 {
            // WM_QUIT from elsewhere: the window must not outlive `pump`.
            DestroyWindow(hwnd);
        }
        shared.hwnd.store(0, Ordering::Release);
        pump.session.set_native_window(0);
        DeleteObject(pump.brush);
        pump.session.finish_close();
    }
}

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_NCCREATE {
        let cs = &*(lp as *const CREATESTRUCTW);
        set_user_data(hwnd, cs.lpCreateParams as isize);
    }
    let pump = user_data(hwnd) as *const Pump;
    if pump.is_null() {
        return DefWindowProcW(hwnd, msg, wp, lp);
    }
    if msg == WM_NCDESTROY {
        set_user_data(hwnd, 0);
    }
    // SAFETY: `run` keeps the Pump alive while the window exists; the
    // procedure only takes `&Pump` (re-entrant messages are fine).
    match (*pump).message(hwnd, msg, wp, lp) {
        Some(r) => r,
        None => DefWindowProcW(hwnd, msg, wp, lp),
    }
}

impl Pump {
    fn scale(&self) -> f64 {
        self.shared.scale()
    }
    /// The input method: TSF, or IMM32 when TSF does not have the field.
    fn sync_ime(&self, hwnd: HWND, cancel: bool) {
        self.sync_tsf(cancel);
        if !self.tsf.get().is_some_and(|t| t.active()) {
            super::ime::sync(&self.ime, hwnd, cancel, &self.ime_on, self.scale());
        }
    }
    fn sync_tsf(&self, cancel: bool) {
        if let Some(t) = self.tsf.get() {
            t.sync(self.session.window_key.load(Ordering::Relaxed), self.scale(), cancel);
            t.show_if_focused(&self.session);
        }
    }

    unsafe fn outer_size_for_client(&self, w_pt: i32, h_pt: i32, dpi: u32) -> (i32, i32) {
        let (pw, ph) = (keymap::device_px(w_pt, dpi), keymap::device_px(h_pt, dpi));
        if self.custom_title_bar {
            return (pw, ph);
        }
        let mut rect = RECT { left: 0, top: 0, right: pw, bottom: ph };
        AdjustWindowRectExForDpi(&mut rect, STYLE, 0, 0, dpi);
        (rect.right - rect.left, rect.bottom - rect.top)
    }
    unsafe fn apply_custom_frame(&self, hwnd: HWND, rounded_shadow: bool) {
        let margins = if rounded_shadow { [0, 0, 1, 0] } else { [0, 0, 0, 0] };
        let _ = DwmExtendFrameIntoClientArea(hwnd, &margins);
        let corner = if rounded_shadow { DWMWCP_ROUND } else { DWMWCP_DONOTROUND };
        DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, (&corner as *const i32).cast(), 4);
    }
    unsafe fn window_state(&self, hwnd: HWND) -> u8 {
        if IsIconic(hwnd) != 0 {
            2
        } else if self.fullscreen.get().is_some() {
            3
        } else if IsZoomed(hwnd) != 0 {
            1
        } else {
            0
        }
    }
    fn publish_for(&self, hwnd: HWND) {
        let (w, h) = self.shared.device_size();
        let (s, env) = (self.scale(), self.env.get());
        let fine = unsafe { GetSystemMetrics(SM_MOUSEPRESENT) != 0 };
        let touch = unsafe { GetSystemMetrics(SM_MAXIMUMTOUCHES) > 0 };
        let window_state = unsafe { self.window_state(hwnd) };
        crate::metrics::publish_view(
            &self.session,
            crate::metrics::View {
                width: (w as f64 / s) as f32,
                height: (h as f64 / s) as f32,
                scale: s as f32,
                fps: self.shared.fps() as f32,
                text_scale: env.text_percent as f32 / 100.,
                primary_pointer: if fine { 0 } else if touch { 1 } else { 2 },
                can_hover: fine,
                dark: env.dark,
                high_contrast: env.high_contrast,
                reduce_motion: env.reduce_motion,
                foreground: self.active.get(),
                window_state,
                ..Default::default()
            },
        );
        self.follow_size();
    }
    /// The new frame of the window goes on when its picture is there. Windows moves the frame once this thread returns.
    fn follow_size(&self) {
        if !self.shared.visible.load(Ordering::Acquire) { return; }
        if !self.sizing.get() { self.session.size_settled(); }
        if self.session.size_due().is_none() { return; }
        // A driver may send this window messages from the thread that draws, and waits for the answers (VK_KHR_win32_surface).
        let mut answer = || unsafe {
            // Input that is queued stays queued.
            let mut msg: MSG = std::mem::zeroed();
            PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE | PM_QS_SENDMESSAGE);
            true
        };
        let serve = crate::size_sync::Serve { every: Some(std::time::Duration::from_millis(2)), run: &mut answer };
        self.session.await_size(crate::size_sync::LIMIT, Some(serve));
    }
    unsafe fn apply_theme(&self, hwnd: HWND) {
        let dark = i32::from(self.env.get().dark);
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
            (&dark as *const i32).cast(),
            4,
        );
    }
    fn refresh_fps(&self, hwnd: HWND) -> bool {
        let fps = monitor_fps(hwnd);
        self.shared.fps.swap(fps.to_bits(), Ordering::AcqRel) != fps.to_bits()
    }
    unsafe fn client_point(&self, hwnd: HWND, mut p: POINT) -> (f64, f64) {
        ScreenToClient(hwnd, &mut p);
        let s = self.scale();
        (p.x as f64 / s, p.y as f64 / s)
    }
    unsafe fn apply_cursor(&self) {
        let kind = self.shared.cursor.load(Ordering::Acquire);
        let cursor = match keymap::cursor_idc(kind) {
            Some(id) => LoadCursorW(std::ptr::null_mut(), id as usize as *const u16),
            None => std::ptr::null_mut(),
        };
        SetCursor(cursor);
    }
    unsafe fn pointer_in_client(&self, hwnd: HWND) -> bool {
        let mut p = POINT { x: 0, y: 0 };
        let mut r: RECT = std::mem::zeroed();
        GetCursorPos(&mut p) != 0
            && ScreenToClient(hwnd, &mut p) != 0
            && GetClientRect(hwnd, &mut r) != 0
            && p.x >= r.left
            && p.x < r.right
            && p.y >= r.top
            && p.y < r.bottom
    }
    fn leave(&self) {
        if self.hovering.replace(false) {
            push(IN_MOVE, 0, modifiers(), -1., -1.);
        }
    }

    /// The mouse went to another window while a button was down: its release will not come here.
    fn cancel_mouse(&self) {
        let ended = self.mouse.borrow_mut().cancel();
        for (kind, button, x, y) in ended {
            push(kind, button, modifiers(), x, y);
        }
    }

    /// A key: at once, or when TS has handled what can move the focus. Before the input method sees it, since TSF and
    /// IMM32 answer inside the call.
    unsafe fn key_message(&self, msg: &MSG) {
        let caret = msg.message == WM_KEYDOWN && (matches!(msg.wParam as u16, VK_LEFT | VK_RIGHT | VK_UP | VK_DOWN | VK_HOME | VK_END | VK_PRIOR | VK_NEXT)
            // The input method takes it, and may start a composition.
            || (msg.wParam as u16 == VK_PROCESSKEY && crate::text_edit::handler().is_some_and(|h| !h.has_marked_text())));
        if !self.router.waiting() && !(caret && self.router.behind()) {
            return self.deliver(msg);
        }
        // Bit 30: a repeat of a key that already waits.
        if matches!(msg.message, WM_KEYDOWN | WM_SYSKEYDOWN) && msg.lParam & (1 << 30) != 0 {
            return;
        }
        let mut keys = [0u8; 256];
        GetKeyboardState(keys.as_mut_ptr());
        let (hwnd, message, wp, lp, time) = (msg.hwnd as usize, msg.message, msg.wParam, msg.lParam, msg.time);
        let down = matches!(msg.message, WM_KEYDOWN | WM_SYSKEYDOWN);
        let text = msg.message == WM_KEYDOWN && keys[VK_CONTROL as usize] & 0x80 == 0;
        let leaves = down && !text || down && matches!(msg.wParam as u16, VK_TAB | VK_RETURN | VK_ESCAPE);
        self.router.later(NativeKey { caret, text, leaves }, move || {
            let hwnd = hwnd as HWND;
            // SAFETY: the pump thread drains (`EditHooks::wake_replies`), and a closed window clears the queue first.
            let Some(pump) = (user_data(hwnd) as *const Pump).as_ref() else { return };
            let msg = MSG { hwnd, message, wParam: wp, lParam: lp, time, pt: POINT { x: 0, y: 0 } };
            // Shift may be up by now: the key keeps the modifiers it was pressed with.
            let mut now = [0u8; 256];
            GetKeyboardState(now.as_mut_ptr());
            SetKeyboardState(keys.as_ptr());
            pump.deliver(&msg);
            SetKeyboardState(now.as_ptr());
        });
    }

    unsafe fn deliver(&self, msg: &MSG) {
        let down = matches!(msg.message, WM_KEYDOWN | WM_SYSKEYDOWN);
        if !self.tsf.get().is_some_and(|t| t.key(down, msg.wParam, msg.lParam)) {
            TranslateMessage(msg);
            DispatchMessageW(msg);
        }
    }

    unsafe fn set_state(&self, hwnd: HWND, state: u8) {
        // A window that was opened behind the others stays there.
        let normal = if self.background && !self.active.get() { SW_SHOWNOACTIVATE } else { SW_SHOWNORMAL };
        let show = match state {
            1 => SW_SHOWMAXIMIZED,
            2 => SW_MINIMIZE,
            _ => normal,
        };
        if state == 3 {
            self.enter_fullscreen(hwnd, normal);
        } else if let Some(mut placement) = self.fullscreen.take() {
            self.set_frame(hwnd, true);
            placement.showCmd = show as u32;
            SetWindowPlacement(hwnd, &placement);
            SetWindowPos(hwnd, std::ptr::null_mut(), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
        } else if state != self.window_state(hwnd) {
            ShowWindow(hwnd, show);
        }
        self.publish_for(hwnd);
    }

    unsafe fn enter_fullscreen(&self, hwnd: HWND, normal: SHOW_WINDOW_CMD) {
        let (mut placement, mut monitor): (WINDOWPLACEMENT, MONITORINFO) = (std::mem::zeroed(), std::mem::zeroed());
        placement.length = std::mem::size_of::<WINDOWPLACEMENT>() as u32;
        monitor.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if IsIconic(hwnd) != 0 {
            ShowWindow(hwnd, normal);
        }
        if self.fullscreen.get().is_some()
            || GetWindowPlacement(hwnd, &mut placement) == 0
            || GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut monitor) == 0
        {
            return;
        }
        self.fullscreen.set(Some(placement));
        self.set_frame(hwnd, false);
        let m = monitor.rcMonitor;
        SetWindowPos(hwnd, HWND_TOP, m.left, m.top, m.right - m.left, m.bottom - m.top, SWP_NOOWNERZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
    }

    /// The frame goes away in full screen. So does WS_MAXIMIZE: Windows does nothing to maximize a window that has it.
    unsafe fn set_frame(&self, hwnd: HWND, on: bool) {
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        let style = if on { style | STYLE } else { style & !(WS_CAPTION | WS_THICKFRAME | WS_MAXIMIZEBOX | WS_MAXIMIZE) };
        SetWindowLongW(hwnd, GWL_STYLE, style as i32);
        if self.custom_title_bar {
            self.apply_custom_frame(hwnd, on);
        }
    }

    unsafe fn resize_client(&self, hwnd: HWND, w_pt: i32, h_pt: i32) {
        let (w, h) = self.outer_size_for_client(w_pt, h_pt, GetDpiForWindow(hwnd).max(96));
        if let Some(mut placement) = self.fullscreen.get() {
            let r = &mut placement.rcNormalPosition;
            (r.right, r.bottom) = (r.left + w, r.top + h);
            self.fullscreen.set(Some(placement));
        } else if IsZoomed(hwnd) == 0 && IsIconic(hwnd) == 0 {
            SetWindowPos(hwnd, std::ptr::null_mut(), 0, 0, w, h, SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE);
        }
    }

    unsafe fn title_bar_action(&self, hwnd: HWND, code: usize) {
        if !self.custom_title_bar {
            return;
        }
        self.cancel_mouse();
        ReleaseCapture();
        let mut pt = POINT { x: 0, y: 0 };
        GetCursorPos(&mut pt);
        let fullscreen = self.fullscreen.get().is_some();
        if code == 0 {
            if fullscreen {
                return;
            }
            let now = Instant::now();
            let double_ms = u64::from(GetDoubleClickTime().max(1));
            let dx = (GetSystemMetrics(SM_CXDOUBLECLK) / 2).max(2);
            let dy = (GetSystemMetrics(SM_CYDOUBLECLK) / 2).max(2);
            let double = self.last_move.get().is_some_and(|(last_t, last_pt)| {
                now.duration_since(last_t) <= Duration::from_millis(double_ms)
                    && (pt.x - last_pt.x).abs() <= dx
                    && (pt.y - last_pt.y).abs() <= dy
            });
            if double {
                self.last_move.set(None);
                let cmd = if IsZoomed(hwnd) != 0 { SC_RESTORE } else { SC_MAXIMIZE };
                PostMessageW(hwnd, WM_SYSCOMMAND, cmd as usize, 0);
            } else {
                self.last_move.set(Some((now, pt)));
                if (GetAsyncKeyState(VK_LBUTTON as i32) as u16 & 0x8000) != 0 {
                    let lp = ((pt.x as i16 as u16 as usize) | ((pt.y as i16 as u16 as usize) << 16)) as isize;
                    PostMessageW(hwnd, WM_NCLBUTTONDOWN, HTCAPTION as usize, lp);
                }
            }
        } else if code == 1 {
            let menu = GetSystemMenu(hwnd, 0);
            if !menu.is_null() {
                let zoomed = IsZoomed(hwnd) != 0;
                let normal = !zoomed && !fullscreen;
                let flag = |on: bool| if on { MF_BYCOMMAND | MF_ENABLED } else { MF_BYCOMMAND | MF_GRAYED };
                EnableMenuItem(menu, SC_RESTORE, flag(!normal));
                EnableMenuItem(menu, SC_MOVE, flag(normal));
                EnableMenuItem(menu, SC_SIZE, flag(normal));
                EnableMenuItem(menu, SC_MINIMIZE, flag(true));
                EnableMenuItem(menu, SC_MAXIMIZE, flag(normal));
                let cmd = TrackPopupMenu(menu, TPM_RETURNCMD | TPM_RIGHTBUTTON, pt.x, pt.y, 0, hwnd, std::ptr::null());
                // For Windows a window in full screen is a normal one: it would not restore it.
                if cmd as u32 == SC_RESTORE {
                    self.set_state(hwnd, 0);
                } else if cmd != 0 {
                    PostMessageW(hwnd, WM_SYSCOMMAND, cmd as usize, 0);
                }
            }
        }
    }

    unsafe fn message(&self, hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> Option<LRESULT> {
        match msg {
            WM_DEVICECHANGE => self.publish_for(hwnd),
            WM_CLOSE => self.session.request_close(),
            WM_LITH_CLOSE => {
                DestroyWindow(hwnd);
            }
            WM_LITH_STATE => self.set_state(hwnd, wp as u8),
            WM_LITH_RESIZE => self.resize_client(hwnd, wp as i32, lp as i32),
            WM_LITH_TITLEBAR => self.title_bar_action(hwnd, wp),
            WM_NCCALCSIZE if self.custom_title_bar && wp != 0 => {
                // The whole window is content. Windows makes a maximized one larger than the work area by the frame it takes for granted.
                if IsZoomed(hwnd) != 0 {
                    let area = &mut (*(lp as *mut NCCALCSIZE_PARAMS)).rgrc[0];
                    let mut monitor: MONITORINFO = std::mem::zeroed();
                    monitor.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
                    if GetMonitorInfoW(MonitorFromRect(area, MONITOR_DEFAULTTONEAREST), &mut monitor) != 0 {
                        *area = monitor.rcWork;
                    }
                }
            }
            WM_NCHITTEST if self.custom_title_bar => {
                let ((w, h), s) = (self.shared.device_size(), self.scale());
                let (x, y) = self.client_point(hwnd, point_of(lp));
                let edge = crate::edges::edge(w as f64 / s, h as f64 / s, x, y).filter(|_| self.window_state(hwnd) == 0);
                return Some(edge.map_or(HTCLIENT, |e| RIM[e]) as LRESULT);
            }
            WM_DESTROY => {
                self.shared.closed.store(true, Ordering::Release);
                self.router.clear();
                self.cancel_contacts();
                self.cancel_mouse();
                crate::a11y::detach_windows();
                PostQuitMessage(0);
            }
            WM_LITH_A11Y => {
                crate::a11y::lith_a11y_drain();
                self.sync_tsf(false);
            }
            WM_GETOBJECT => return crate::a11y::windows_get_object(wp, lp),
            WM_LITH_CURSOR => {
                if self.pointer_in_client(hwnd) {
                    self.apply_cursor();
                }
            }
            WM_LITH_ACTIVATE => {
                if wp != 0 && IsIconic(hwnd) != 0 {
                    ShowWindow(hwnd, SW_RESTORE);
                }
                if GetForegroundWindow() != hwnd && (wp == 0 || SetForegroundWindow(hwnd) == 0) {
                    // until the user comes to the window
                    FlashWindowEx(&FLASHWINFO {
                        cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
                        hwnd,
                        dwFlags: FLASHW_TRAY | FLASHW_TIMERNOFG,
                        uCount: 0,
                        dwTimeout: 0,
                    });
                }
            }
            WM_SETCURSOR if lo(lp as usize) == HTCLIENT => {
                self.apply_cursor();
                return Some(1);
            }
            WM_SIZE => {
                let minimized = wp as u32 == SIZE_MINIMIZED;
                self.shared.visible.store(!minimized, Ordering::Release);
                if !minimized {
                    self.shared.set_extent(lo(lp as usize) as i32, hi(lp as usize) as i32);
                }
                self.publish_for(hwnd);
            }
            WM_ACTIVATE => {
                self.active.set(lo(wp) != WA_INACTIVE);
                self.publish_for(hwnd);
                return None;
            }
            WM_SHOWWINDOW => {
                self.shared.visible.store(wp != 0 && IsIconic(hwnd) == 0, Ordering::Release);
                self.publish_for(hwnd);
                return None;
            }
            WM_DPICHANGED => {
                // PerMonitorV2: adopt the new DPI and the suggested window rect.
                self.shared.dpi.store(lo(wp).max(1), Ordering::Release);
                if let Some(t) = self.touchpad.get() { t.set_scale(keymap::dpi_scale(lo(wp).max(1))); }
                let r = &*(lp as *const RECT);
                SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    r.left,
                    r.top,
                    r.right - r.left,
                    r.bottom - r.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                self.refresh_fps(hwnd);
                self.publish_for(hwnd);
                // The candidate window follows the new scale, not only the next change of the composition.
                self.sync_ime(hwnd, false);
            }
            WM_ENTERSIZEMOVE => {
                self.sizing.set(true);
                return None;
            }
            WM_DISPLAYCHANGE | WM_EXITSIZEMOVE => {
                if msg == WM_EXITSIZEMOVE {
                    self.sizing.set(false);
                    self.session.size_settled();
                }
                if self.refresh_fps(hwnd) {
                    self.publish_for(hwnd);
                }
                return None;
            }
            WM_SETTINGCHANGE | WM_THEMECHANGED | WM_SYSCOLORCHANGE => {
                let env = read_env();
                if self.env.replace(env) != env {
                    self.apply_theme(hwnd);
                    self.publish_for(hwnd);
                }
                return None;
            }
            WM_ERASEBKGND => {
                let mut r: RECT = std::mem::zeroed();
                GetClientRect(hwnd, &mut r);
                FillRect(wp as HDC, &r, self.brush);
                return Some(1);
            }
            WM_PAINT => {
                // The next present repaints; validate so WM_PAINT stops.
                let mut ps: PAINTSTRUCT = std::mem::zeroed();
                BeginPaint(hwnd, &mut ps);
                EndPaint(hwnd, &ps);
            }
            WM_SETFOCUS => {
                self.session.set_window_key(true);
                self.sync_tsf(false);
                crate::a11y::windows_focus(true);
            }
            WM_KILLFOCUS => {
                self.session.set_window_key(false);
                self.cancel_contacts();
                self.cancel_mouse();
                if let Some(t) = self.touchpad.get() { t.cancel(); }
                self.sync_tsf(false);
                crate::a11y::windows_focus(false);
            }
            WM_POINTERDOWN | WM_POINTERUPDATE | WM_POINTERUP | WM_POINTERCAPTURECHANGED => {
                self.pointer(hwnd, msg, lo(wp));
            }
            WM_POINTERLEAVE => {
                // Touch and pen leaving their hover range is not the mouse leaving.
                let mut info: POINTER_INFO = std::mem::zeroed();
                let other = GetPointerInfo(lo(wp), &mut info) != 0 && matches!(info.pointerType, PT_TOUCH | PT_PEN);
                if !other {
                    self.leave();
                }
                return None;
            }
            WM_MOUSELEAVE => self.leave(),
            // Ours after a release: nothing is down then.
            WM_CAPTURECHANGED if lp != hwnd as LPARAM => self.cancel_mouse(),
            DM_POINTERHITTEST => {
                let at = self.client_point(hwnd, point_of(lp));
                if !self.touchpad.get().is_some_and(|t| t.hit_test(wp, at)) {
                    return None;
                }
            }
            WM_TIMER if wp == super::manipulation::TIMER => {
                if let Some(t) = self.touchpad.get() { t.update(); }
            }
            WM_INPUT => {
                if let Some(t) = self.touchpad.get() { t.raw_input(lp); }
                return None;
            }
            WM_POINTERWHEEL | WM_POINTERHWHEEL | WM_MOUSEWHEEL | WM_MOUSEHWHEEL => {
                let horizontal = msg == WM_POINTERHWHEEL || msg == WM_MOUSEHWHEEL;
                // a ctrl-wheel during a touchpad manipulation is that pinch synthesized: one zoom, not two
                let ctrl = if msg == WM_MOUSEWHEEL || msg == WM_MOUSEHWHEEL { lo(wp) & 0x8 != 0 } else { modifiers() & crate::keys::CONTROL != 0 };
                if super::touchpad::drops_wheel(self.touchpad.get().is_some_and(|t| t.manipulating()), ctrl) {
                    return Some(0);
                }
                // WM_POINTER*WHEEL: LOWORD(wParam) is the pointer id and the delta is
                // POINTER_INFO.InputData; WM_MOUSE*WHEEL: HIWORD(wParam) is the delta.
                let delta = if msg == WM_POINTERWHEEL || msg == WM_POINTERHWHEEL {
                    let mut info: POINTER_INFO = std::mem::zeroed();
                    if GetPointerInfo(lo(wp), &mut info) == 0 {
                        return Some(0);
                    }
                    info.InputData as i16
                } else {
                    hi(wp) as u16 as i16
                };
                let (x, y) = self.client_point(hwnd, point_of(lp));
                let (dx, dy, precise) = keymap::wheel(delta, horizontal);
                lith_platform_wheel(x, y, dx, dy, 0, precise as u32, modifiers());
            }
            WM_KEYDOWN | WM_SYSKEYDOWN | WM_KEYUP | WM_SYSKEYUP => {
                let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
                let key = key_id(wp as u32, lp);
                if key != 0 && down {
                    // The shared router (edit_route): TS, asked of TS, an editing command or the key's text.
                    let text = if msg == WM_KEYDOWN { self.take_chars(hwnd) } else { Vec::new() };
                    self.router.key_down(Key { code: scan_code(lp), ..imm::key(key, modifiers(), wp as u32, &text) });
                } else if key != 0 {
                    self.router.key_up(Key { code: scan_code(lp), ..Key::plain(key, modifiers()) });
                }
                // Alt+F4, Alt+Space and F10 keep their system behaviour.
                if msg == WM_SYSKEYDOWN || msg == WM_SYSKEYUP {
                    return None;
                }
            }
            WM_LITH_IME => {
                let cancel = self.ime.take_cancel();
                self.sync_ime(hwnd, cancel);
                self.router.drain_replies();
            }
            WM_IME_REQUEST | WM_IME_STARTCOMPOSITION | WM_IME_COMPOSITION | WM_IME_ENDCOMPOSITION | WM_IME_CHAR
                if self.tsf.get().is_some_and(|t| t.active()) => return Some(0),
            WM_IME_REQUEST => return super::ime::request(hwnd, wp, lp, self.scale(), &self.reconvert),
            WM_IME_SETCONTEXT => return Some(DefWindowProcW(hwnd, msg, wp, super::ime::context_flags(lp))),
            WM_IME_STARTCOMPOSITION if super::ime::start(&self.ime, hwnd, self.scale()) => {}
            WM_IME_COMPOSITION if super::ime::composition(&self.ime, hwnd, lp, self.scale()) => {}
            WM_IME_ENDCOMPOSITION => {
                super::ime::end(&self.ime);
                return None;
            }
            // Alt+Space opens the system menu; other Alt+letters would beep
            // (no menu bar) and are already keydowns for TS.
            WM_SYSCHAR if wp != ' ' as usize => {}
            // Text without a routed keydown (VK_PACKET, an on-screen keyboard, IME results we did not take).
            WM_CHAR => {
                let text = self.text.borrow_mut().push(wp as u16);
                if let Some(text) = text {
                    self.insert(&text);
                }
            }
            WM_UNICHAR => {
                if wp as u32 == UNICODE_NOCHAR {
                    return Some(1);
                }
                if let Some(text) = keymap::unichar(wp as u32) {
                    self.insert(&text);
                }
            }
            _ => return None,
        }
        Some(0)
    }

    /// The text of the keydown being handled: TranslateMessage already queued its WM_CHARs (surrogate halves
    /// arrive as two), which leave the queue with it. Stops at the next keyboard message that is not a WM_CHAR.
    unsafe fn take_chars(&self, hwnd: HWND) -> Vec<u16> {
        let mut joiner = Utf16Joiner::default();
        let mut text = Vec::new();
        let mut next: MSG = std::mem::zeroed();
        while PeekMessageW(&mut next, hwnd, WM_KEYFIRST, WM_KEYLAST, PM_NOREMOVE) != 0 && next.message == WM_CHAR {
            PeekMessageW(&mut next, hwnd, WM_CHAR, WM_CHAR, PM_REMOVE);
            text.extend(joiner.push(next.wParam as u16).unwrap_or_default());
        }
        text
    }

    fn insert(&self, text: &[u16]) {
        let text = text.to_vec();
        self.router.ime_event(false, move |h| {
            if h.active() == 1 {
                h.insert_text(&text, (crate::text_edit::NOT_FOUND, 0));
            }
        });
    }

    unsafe fn pointer(&self, hwnd: HWND, msg: u32, id: u32) {
        let mut info: POINTER_INFO = std::mem::zeroed();
        if GetPointerInfo(id, &mut info) == 0 {
            if msg == WM_POINTERCAPTURECHANGED {
                self.end_contact(id, 23);
            }
            return;
        }
        let (x, y) = self.client_point(hwnd, info.ptPixelLocation);
        match info.pointerType {
            PT_TOUCH | PT_PEN => self.contact(msg, id, &info, x, y),
            // PT_MOUSE, PT_TOUCHPAD (and PT_POINTER): the mouse inputs of macOS / X11.
            _ => {
                let mods = modifiers();
                if !self.hovering.replace(true) {
                    let mut track = TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: hwnd,
                        dwHoverTime: 0,
                    };
                    TrackMouseEvent(&mut track);
                }
                self.mouse.borrow_mut().moved(x, y);
                match keymap::button_change(info.ButtonChangeType) {
                    Some((button, down)) => {
                        let live = self.mouse.borrow_mut().change(button, down);
                        if live { push(if down { IN_DOWN } else { IN_UP }, button.into(), mods, x, y); }
                        // Keep drags flowing outside the client area.
                        if down {
                            SetCapture(hwnd);
                        } else if info.pointerFlags & ANY_BUTTON == 0 {
                            ReleaseCapture();
                        }
                    }
                    None if msg == WM_POINTERUPDATE => push(IN_MOVE, 0, mods, x, y),
                    None => {}
                }
            }
        }
        if msg == WM_POINTERDOWN && info.pointerType == PT_TOUCH {
            if let Some(t) = self.tsf.get() {
                t.touch(&self.session, x * self.scale(), y * self.scale());
            }
        }
    }

    /// Touch and pen: LithPointerSample streams (17 down, 16 move, 18 up, 23 cancel).
    unsafe fn contact(&self, msg: u32, id: u32, info: &POINTER_INFO, x: f64, y: f64) {
        let canceled = info.pointerFlags & POINTER_FLAG_CANCELED != 0 || msg == WM_POINTERCAPTURECHANGED;
        let phase: u16 = match msg {
            _ if canceled => 23,
            WM_POINTERDOWN => 17,
            WM_POINTERUP => 18,
            // Pen hover (no contact) has no stream yet.
            _ if info.pointerFlags & POINTER_FLAG_INCONTACT == 0 => return,
            _ => 16,
        };
        let (mut pressure, mut radius) = (0f32, 0f32);
        if info.pointerType == PT_TOUCH {
            let mut t: POINTER_TOUCH_INFO = std::mem::zeroed();
            if GetPointerTouchInfo(id, &mut t) != 0 {
                if t.touchMask & 4 != 0 {
                    pressure = t.pressure as f32 / 1024.;
                }
                if t.touchMask & 1 != 0 {
                    let c = t.rcContact;
                    radius = ((c.right - c.left).max(c.bottom - c.top) as f64 / 2. / self.scale()) as f32;
                }
            }
        } else {
            let mut p: POINTER_PEN_INFO = std::mem::zeroed();
            if GetPointerPenInfo(id, &mut p) != 0 && p.penMask & 1 != 0 {
                pressure = p.pressure as f32 / 1024.;
            }
        }
        let mut c = self.contacts.borrow_mut();
        let slot = match phase {
            17 => {
                let primary = c.ids.iter().all(Option::is_none) || info.pointerFlags & POINTER_FLAG_PRIMARY != 0;
                let Some(i) = c.ids.iter().position(Option::is_none) else { return };
                let generation = (c.last[i].pointer_id >> 4).wrapping_add(1) & 0x0fff_ffff;
                c.press = c.press.wrapping_add(1).max(1);
                c.ids[i] = Some(id);
                c.last[i] = LithPointerSample {
                    pointer_id: (generation << 4) | i as u32,
                    press_seq: c.press,
                    device: if info.pointerType == PT_TOUCH { 1 } else { 2 },
                    flags: primary as u8,
                    ..Default::default()
                };
                i
            }
            _ => match c.ids.iter().position(|s| *s == Some(id)) {
                Some(i) => i,
                None => return,
            },
        };
        let ns = (info.PerformanceCount as u128 * 1_000_000_000 / self.qpc_hz as u128) as u64;
        let p = &mut c.last[slot];
        if phase == 16 && ns != 0 && ns <= p.timestamp_ns {
            return;
        }
        p.timestamp_ns = p.timestamp_ns.max(ns);
        p.x_pt = x as f32;
        p.y_pt = y as f32;
        p.pressure = pressure;
        p.radius_pt = radius;
        p.buttons = u32::from(matches!(phase, 16 | 17))
            | if info.pointerFlags & POINTER_FLAG_SECONDBUTTON != 0 { 2 } else { 0 };
        p.modifiers = modifiers();
        p.phase = phase;
        let sample = *p;
        if matches!(phase, 18 | 23) {
            c.ids[slot] = None;
        }
        drop(c);
        lith_platform_pointer(sample);
    }

    fn end_contact(&self, id: u32, phase: u16) {
        let mut c = self.contacts.borrow_mut();
        let Some(i) = c.ids.iter().position(|s| *s == Some(id)) else { return };
        c.ids[i] = None;
        c.last[i].phase = phase;
        c.last[i].buttons = 0;
        let sample = c.last[i];
        drop(c);
        lith_platform_pointer(sample);
    }

    /// Focus loss or teardown cancels every live contact (ios.m cancelContacts).
    fn cancel_contacts(&self) {
        let live: Vec<u32> = self.contacts.borrow().ids.iter().flatten().copied().collect();
        for id in live {
            self.end_contact(id, 23);
        }
    }
}
