//! Precision Touchpad pinch, rotation and two-finger pan on the window, next to the WM_POINTER pipeline.
//!
//! - A DirectManipulation viewport takes the touchpad's contacts (`DM_POINTERHITTEST` → `SetContact`, as Chromium and
//!   Edge do), so Windows no longer turns a pinch into ctrl-wheels or a pan into wheels: the viewport's content
//!   transform becomes the magnify stream and a precise wheel with touchpad phases (touchpad.rs). The viewport is
//!   manually updated from a window timer while a manipulation runs and reset to identity after each.
//! - DirectManipulation has no rotation; the touchpad's raw HID contact reports (`WM_INPUT`, digitizer page 0x0D,
//!   usage 0x05) give the angle between two fingers, the rotate stream.
//! Both feed `lith_platform_gesture`, the same ordered queue as macOS and Wayland.
use super::touchpad::{self, Contact, Frames, Manipulation, Out, Rotation};
use crate::input::{lith_platform_wheel, push_gesture, LithPlatformGesture};
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;
use windows::Win32::Foundation::{HWND as WHWND, RECT};
use windows::Win32::Graphics::DirectManipulation::*;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows_core::{implement, Ref, Result};
use windows_sys::Win32::Devices::HumanInterfaceDevice::{
    HidP_GetCaps, HidP_GetUsageValue, HidP_GetUsages, HidP_GetValueCaps, HidP_Input, HIDP_CAPS, HIDP_STATUS_SUCCESS,
    HIDP_VALUE_CAPS,
};
use windows_sys::Win32::Foundation::{HANDLE, HWND, LPARAM, WPARAM};
use windows_sys::Win32::UI::Input::{
    GetRawInputData, GetRawInputDeviceInfoW, RegisterRawInputDevices, HRAWINPUT, RAWINPUT, RAWINPUTDEVICE,
    RAWINPUTHEADER, RIDI_PREPARSEDDATA, RID_INPUT, RIM_TYPEHID,
};
use windows_sys::Win32::UI::Input::Pointer::GetPointerType;
use windows_sys::Win32::UI::WindowsAndMessaging::{KillTimer, SetTimer, PT_TOUCHPAD, USER_TIMER_MINIMUM};

/// The window timer that drives `IDirectManipulationUpdateManager::Update` while a manipulation runs.
pub(super) const TIMER: usize = 0x4c44;
/// The viewport's size (device pixels); only deltas of its content transform matter.
const VIEW: i32 = 1000;
/// HID usages (Usage Tables 1.4): generic desktop X / Y; digitizer tip switch, contact id, contact count.
const PAGE_DESKTOP: u16 = 0x01;
const PAGE_DIGITIZER: u16 = 0x0d;
const USAGE_X: u16 = 0x30;
const USAGE_Y: u16 = 0x31;
const USAGE_TOUCHPAD: u16 = 0x05;
const USAGE_TIP: u16 = 0x42;
const USAGE_CONTACT_ID: u16 = 0x51;
const USAGE_CONTACT_COUNT: u16 = 0x54;

/// What both the window procedure and the DirectManipulation handler see (one pump thread, an STA).
struct State {
    hwnd: HWND,
    manipulation: RefCell<Manipulation>,
    rotation: RefCell<Rotation>,
    /// Where the gesture is (client points, from the hit test) and the window's pixels per point.
    at: Cell<(f64, f64)>,
    px_per_pt: Cell<f64>,
    ticking: Cell<bool>,
    qpc_hz: u64,
}

impl State {
    fn emit(&self, out: Vec<Out>) {
        let (x, y) = self.at.get();
        let mods = super::pump::modifiers();
        for o in out {
            match o {
                Out::Gesture { kind, phase, delta } => push_gesture(LithPlatformGesture {
                    kind, phase, modifiers: mods, x_pt: x as f32, y_pt: y as f32, delta: delta as f32,
                    timestamp_ns: self.now_ns(), ..Default::default()
                }),
                Out::Wheel { dx, dy, phase } => lith_platform_wheel(x, y, dx, dy, phase, 1, mods),
            }
        }
    }
    fn now_ns(&self) -> u64 {
        let mut t = 0i64;
        // SAFETY: writes one integer.
        unsafe { windows_sys::Win32::System::Performance::QueryPerformanceCounter(&mut t) };
        (t.max(0) as u128 * 1_000_000_000 / self.qpc_hz as u128) as u64
    }
    fn tick(&self, on: bool) {
        if self.ticking.replace(on) == on {
            return;
        }
        // SAFETY: a timer on this thread's own window.
        unsafe {
            if on { SetTimer(self.hwnd, TIMER, USER_TIMER_MINIMUM, None) } else { KillTimer(self.hwnd, TIMER) as usize };
        }
    }
}

#[implement(IDirectManipulationViewportEventHandler, Agile = false)]
struct Handler(Rc<State>);

impl IDirectManipulationViewportEventHandler_Impl for Handler_Impl {
    fn OnViewportStatusChanged(&self, viewport: Ref<IDirectManipulationViewport>, current: DIRECTMANIPULATION_STATUS,
                               _previous: DIRECTMANIPULATION_STATUS) -> Result<()> {
        let mut out = Vec::new();
        self.0.manipulation.borrow_mut().status(current.0, &mut out);
        self.0.emit(out);
        if current == DIRECTMANIPULATION_RUNNING {
            self.0.tick(true);
        } else if current == DIRECTMANIPULATION_READY {
            self.0.tick(false);
            // Back to identity for the next gesture (the Manipulation is idle, so this update is not a sample).
            if let Some(v) = viewport.as_ref() {
                // SAFETY: called on the viewport's own thread from its callback.
                unsafe { v.ZoomToRect(0.0, 0.0, VIEW as f32, VIEW as f32, false)? };
            }
        }
        Ok(())
    }
    fn OnViewportUpdated(&self, _viewport: Ref<IDirectManipulationViewport>) -> Result<()> {
        Ok(())
    }
    fn OnContentUpdated(&self, _viewport: Ref<IDirectManipulationViewport>, content: Ref<IDirectManipulationContent>)
                        -> Result<()> {
        let Some(content) = content.as_ref() else { return Ok(()) };
        let mut m = [0f32; 6];
        // SAFETY: fills the six floats of the content's 2D transform.
        unsafe { content.GetContentTransform(&mut m)? };
        let mut out = Vec::new();
        self.0.manipulation.borrow_mut().transform(m[0].into(), m[4].into(), m[5].into(), self.0.px_per_pt.get(), &mut out);
        self.0.emit(out);
        Ok(())
    }
}

/// One touchpad's report layout: the finger slots (link collections with X and Y) and the contact count.
struct Device {
    preparsed: Vec<u8>,
    report_len: usize,
    slots: Vec<Slot>,
    count_link: Option<u16>,
    frames: Frames,
}
struct Slot {
    link: u16,
    mm: (f64, f64),
}

impl Device {
    /// SAFETY: `handle` is the HID device of a WM_INPUT on this thread.
    unsafe fn open(handle: HANDLE) -> Option<Device> {
        let mut size = 0u32;
        GetRawInputDeviceInfoW(handle, RIDI_PREPARSEDDATA, std::ptr::null_mut(), &mut size);
        if size == 0 {
            return None;
        }
        let mut preparsed = vec![0u8; size as usize];
        if GetRawInputDeviceInfoW(handle, RIDI_PREPARSEDDATA, preparsed.as_mut_ptr().cast(), &mut size) == u32::MAX {
            return None;
        }
        let pp = preparsed.as_ptr() as isize;
        let mut caps: HIDP_CAPS = Default::default();
        if HidP_GetCaps(pp, &mut caps) != HIDP_STATUS_SUCCESS {
            return None;
        }
        let mut n = caps.NumberInputValueCaps;
        let mut values = vec![HIDP_VALUE_CAPS::default(); n as usize];
        if n == 0 || HidP_GetValueCaps(HidP_Input, values.as_mut_ptr(), &mut n, pp) != HIDP_STATUS_SUCCESS {
            return None;
        }
        let axis = |v: &HIDP_VALUE_CAPS| touchpad::mm_per_unit((v.LogicalMin, v.LogicalMax), (v.PhysicalMin, v.PhysicalMax),
            v.UnitsExp as i32, v.Units & 0xf == 3);
        let (mut xs, mut ys, mut count_link) = (HashMap::new(), HashMap::new(), None);
        for v in &values[..n as usize] {
            if v.IsRange {
                continue;
            }
            let usage = v.Anonymous.NotRange.Usage;
            match (v.UsagePage, usage) {
                (PAGE_DESKTOP, USAGE_X) => { xs.insert(v.LinkCollection, axis(v)); }
                (PAGE_DESKTOP, USAGE_Y) => { ys.insert(v.LinkCollection, axis(v)); }
                (PAGE_DIGITIZER, USAGE_CONTACT_COUNT) => count_link = Some(v.LinkCollection),
                _ => {}
            }
        }
        let mut slots: Vec<Slot> = xs.iter().filter_map(|(link, x)| ys.get(link).map(|y| Slot { link: *link, mm: (*x, *y) })).collect();
        slots.sort_by_key(|s| s.link);
        (!slots.is_empty()).then_some(Device {
            preparsed, report_len: caps.InputReportByteLength as usize, slots, count_link, frames: Frames::default(),
        })
    }
    /// One input report: its finger slots, and a whole frame once its last report arrived.
    /// SAFETY: `report` is one report of this device.
    unsafe fn report(&mut self, report: &mut [u8]) -> Option<Vec<Contact>> {
        let pp = self.preparsed.as_ptr() as isize;
        let (ptr, len) = (report.as_mut_ptr(), report.len() as u32);
        let value = |page: u16, link: u16, usage: u16| {
            let mut v = 0u32;
            (HidP_GetUsageValue(HidP_Input, page, link, usage, &mut v, pp, ptr, len) == HIDP_STATUS_SUCCESS).then_some(v)
        };
        let count = self.count_link.and_then(|l| value(PAGE_DIGITIZER, l, USAGE_CONTACT_COUNT)).unwrap_or(0) as usize;
        let mut fingers = Vec::with_capacity(self.slots.len());
        for s in &self.slots {
            let (Some(x), Some(y)) = (value(PAGE_DESKTOP, s.link, USAGE_X), value(PAGE_DESKTOP, s.link, USAGE_Y)) else { continue };
            let id = value(PAGE_DIGITIZER, s.link, USAGE_CONTACT_ID).unwrap_or(u32::from(s.link));
            let mut usages = [0u16; 8];
            let mut n = usages.len() as u32;
            let tip = HidP_GetUsages(HidP_Input, PAGE_DIGITIZER, s.link, usages.as_mut_ptr(), &mut n, pp, ptr, len)
                == HIDP_STATUS_SUCCESS && usages[..n as usize].contains(&USAGE_TIP);
            fingers.push((Contact { id, x: f64::from(x) * s.mm.0, y: f64::from(y) * s.mm.1 }, tip));
        }
        self.frames.report(count, &fingers)
    }
}

/// The window's touchpad gestures. Lives in the Pump, on the pump thread.
pub(super) struct Touchpad {
    state: Rc<State>,
    manager: IDirectManipulationManager,
    updates: IDirectManipulationUpdateManager,
    viewport: IDirectManipulationViewport,
    cookie: u32,
    devices: RefCell<HashMap<isize, Option<Device>>>,
}

impl Touchpad {
    /// SAFETY: on the window's thread, inside a COM apartment.
    pub(super) unsafe fn new(hwnd: HWND, px_per_pt: f64, qpc_hz: u64) -> Result<Touchpad> {
        let state = Rc::new(State {
            hwnd, manipulation: Default::default(), rotation: Default::default(), at: Cell::new((0.0, 0.0)),
            px_per_pt: Cell::new(px_per_pt), ticking: Cell::new(false), qpc_hz: qpc_hz.max(1),
        });
        let w = WHWND(hwnd);
        let manager: IDirectManipulationManager = CoCreateInstance(&DirectManipulationManager, None, CLSCTX_INPROC_SERVER)?;
        let updates: IDirectManipulationUpdateManager = manager.GetUpdateManager()?;
        let viewport: IDirectManipulationViewport = manager.CreateViewport(None, w)?;
        // No inertia: the compositor flings from the wheel's End as it does for macOS; no rails, so diagonal pans stay.
        viewport.ActivateConfiguration(DIRECTMANIPULATION_CONFIGURATION_INTERACTION | DIRECTMANIPULATION_CONFIGURATION_TRANSLATION_X
            | DIRECTMANIPULATION_CONFIGURATION_TRANSLATION_Y | DIRECTMANIPULATION_CONFIGURATION_SCALING)?;
        viewport.SetViewportOptions(DIRECTMANIPULATION_VIEWPORT_OPTIONS_MANUALUPDATE)?;
        let handler: IDirectManipulationViewportEventHandler = Handler(state.clone()).into();
        let cookie = viewport.AddEventHandler(Some(w), &handler)?;
        viewport.SetViewportRect(&RECT { left: 0, top: 0, right: VIEW, bottom: VIEW })?;
        manager.Activate(w)?;
        viewport.Enable()?;
        updates.Update(None)?;
        // Raw contact reports of precision touchpads. A process has one registration, so it follows the focus among its windows.
        let rid = RAWINPUTDEVICE { usUsagePage: PAGE_DIGITIZER, usUsage: USAGE_TOUCHPAD, dwFlags: 0, hwndTarget: std::ptr::null_mut() };
        RegisterRawInputDevices(&rid, 1, std::mem::size_of::<RAWINPUTDEVICE>() as u32);
        Ok(Touchpad { state, manager, updates, viewport, cookie, devices: Default::default() })
    }
    /// A pinch or pan runs: a ctrl-wheel now is the same pinch, synthesized (touchpad::drops_wheel).
    pub(super) fn manipulating(&self) -> bool {
        self.state.manipulation.borrow().active()
    }
    pub(super) fn set_scale(&self, px_per_pt: f64) {
        self.state.px_per_pt.set(px_per_pt);
    }
    /// `DM_POINTERHITTEST`: a touchpad contact goes to the viewport; anything else to the WM_POINTER pipeline.
    /// SAFETY: on the window's thread, with the message's parameters.
    pub(super) unsafe fn hit_test(&self, wp: WPARAM, at: (f64, f64)) -> bool {
        let id = (wp & 0xffff) as u32;
        let mut kind = 0;
        if GetPointerType(id, &mut kind) == 0 || kind != PT_TOUCHPAD {
            return false;
        }
        self.state.at.set(at);
        // A contact the viewport does not take stays with the default handling.
        self.viewport.SetContact(id).is_ok()
    }
    /// `WM_TIMER` with [`TIMER`].
    pub(super) fn update(&self) {
        // SAFETY: the update manager of this thread's viewport.
        let _ = unsafe { self.updates.Update(None) };
    }
    /// `WM_INPUT`: a touchpad's contact reports become the rotate stream.
    /// SAFETY: on the window's thread, with the message's lParam.
    pub(super) unsafe fn raw_input(&self, lp: LPARAM) {
        let header = std::mem::size_of::<RAWINPUTHEADER>() as u32;
        let mut size = 0u32;
        GetRawInputData(lp as HRAWINPUT, RID_INPUT, std::ptr::null_mut(), &mut size, header);
        if (size as usize) < std::mem::size_of::<RAWINPUT>() - 1 {
            return;
        }
        // u64 storage keeps RAWINPUT's alignment.
        let mut buf = vec![0u64; (size as usize).div_ceil(8)];
        if GetRawInputData(lp as HRAWINPUT, RID_INPUT, buf.as_mut_ptr().cast(), &mut size, header) != size {
            return;
        }
        let raw = &*(buf.as_ptr() as *const RAWINPUT);
        if raw.header.dwType != RIM_TYPEHID {
            return;
        }
        let mut devices = self.devices.borrow_mut();
        let device = devices.entry(raw.header.hDevice as isize).or_insert_with(|| Device::open(raw.header.hDevice));
        let Some(device) = device else { return };
        let (each, count) = (raw.data.hid.dwSizeHid as usize, raw.data.hid.dwCount as usize);
        let base = std::ptr::addr_of!(raw.data.hid.bRawData) as *mut u8;
        let end = buf.as_ptr() as usize + size as usize;
        if each == 0 || each < device.report_len || base as usize + each * count > end {
            return;
        }
        let mut out = Vec::new();
        for k in 0..count {
            let report = std::slice::from_raw_parts_mut(base.add(k * each), each);
            if let Some(frame) = device.report(report) {
                self.state.rotation.borrow_mut().frame(&frame, &mut out);
            }
        }
        drop(devices);
        self.state.emit(out);
    }
    /// Focus left the window: a running rotation is cancelled (DirectManipulation suspends its own).
    pub(super) fn cancel(&self) {
        let mut out = Vec::new();
        self.state.rotation.borrow_mut().cancel(&mut out);
        self.state.emit(out);
    }
}

impl Drop for Touchpad {
    fn drop(&mut self) {
        self.state.tick(false);
        // SAFETY: released on the thread that created them.
        unsafe {
            let _ = self.viewport.RemoveEventHandler(self.cookie);
            let _ = self.viewport.Abandon();
            let _ = self.manager.Deactivate(WHWND(self.state.hwnd));
        }
    }
}
