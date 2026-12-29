//! The system functions the WinRT dispatcher needs (combase: `RoActivateInstance`, `RoGetActivationFactory`,
//! `WindowsCreateString`, `WindowsDeleteString`, `WindowsGetStringRawBuffer`; ole32: `CoInitializeEx`), as a table of
//! function pointers so lith-core's tests run the dispatcher against a fake combase (`fake.rs`). Win32 COM adds
//! ole32's `CoCreateInstance` and `CoTaskMemFree`. windows-sys 0.61 has no
//! WinRT module, so the combase imports are declared here with `raw-dylib` (no import library needed).
//!
//! Also the three IUnknown calls every COM pointer answers (slots 0–2).
use super::call::{self, Arg};
use super::wire::{Fail, Result};
use super::{Guid, Hresult};
use std::ffi::c_void;

/// An `HSTRING` (null is the empty string).
pub type Hstring = *mut c_void;

#[derive(Clone, Copy)]
pub struct Api {
    pub activate_instance: unsafe extern "system" fn(Hstring, *mut *mut c_void) -> Hresult,
    pub get_activation_factory: unsafe extern "system" fn(Hstring, *const Guid, *mut *mut c_void) -> Hresult,
    pub create_string: unsafe extern "system" fn(*const u16, u32, *mut Hstring) -> Hresult,
    pub delete_string: unsafe extern "system" fn(Hstring) -> Hresult,
    pub string_buffer: unsafe extern "system" fn(Hstring, *mut u32) -> *const u16,
    /// Enters the multithreaded apartment on the calling thread (once per thread; `Ok` if it already is in one).
    pub enter_mta: fn() -> Result<()>,
    /// `CoCreateInstance(clsid, outer, context, iid, out)`.
    pub co_create_instance: unsafe extern "system" fn(*const Guid, *mut c_void, u32, *const Guid, *mut *mut c_void) -> Hresult,
    /// `CoTaskMemFree` (a string a COM method allocated for its caller).
    pub co_task_mem_free: unsafe extern "system" fn(*const c_void),
}

/// `CLSCTX_INPROC_SERVER`: the shell's dialogs and the taskbar list are in-process servers.
pub const CLSCTX_INPROC_SERVER: u32 = 1;

#[cfg(windows)]
mod system {
    use super::*;
    #[link(name = "combase", kind = "raw-dylib")]
    unsafe extern "system" {
        fn RoActivateInstance(class: Hstring, out: *mut *mut c_void) -> Hresult;
        fn RoGetActivationFactory(class: Hstring, iid: *const Guid, out: *mut *mut c_void) -> Hresult;
        fn WindowsCreateString(src: *const u16, len: u32, out: *mut Hstring) -> Hresult;
        fn WindowsDeleteString(s: Hstring) -> Hresult;
        fn WindowsGetStringRawBuffer(s: Hstring, len: *mut u32) -> *const u16;
    }

    thread_local! {
        static IN_APARTMENT: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    fn enter_mta() -> Result<()> {
        use windows_sys::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};
        if IN_APARTMENT.with(|f| f.get()) || super::super::sta::StaQueue::on_sta_thread() {
            return Ok(());
        }
        // SAFETY: plain call; S_FALSE (already initialized) and RPC_E_CHANGED_MODE (an STA thread of the host) both leave
        // the thread in an apartment the calls can use. The apartment is left when the thread exits.
        let hr = unsafe { CoInitializeEx(std::ptr::null(), COINIT_MULTITHREADED as u32) };
        const RPC_E_CHANGED_MODE: Hresult = 0x8001_0106_u32 as i32;
        if hr < 0 && hr != RPC_E_CHANGED_MODE {
            return Err(Fail::hresult(hr, "CoInitializeEx"));
        }
        IN_APARTMENT.with(|f| f.set(true));
        Ok(())
    }

    unsafe extern "system" fn co_create_instance(clsid: *const Guid, outer: *mut c_void, context: u32, iid: *const Guid, out: *mut *mut c_void) -> Hresult {
        // SAFETY: forwarded; `Guid` is laid out as the system GUID.
        unsafe { windows_sys::Win32::System::Com::CoCreateInstance(clsid.cast(), outer.cast(), context as _, iid.cast(), out) }
    }
    unsafe extern "system" fn co_task_mem_free(p: *const c_void) {
        // SAFETY: forwarded (null is allowed).
        unsafe { windows_sys::Win32::System::Com::CoTaskMemFree(p) }
    }

    pub const API: Api = Api {
        activate_instance: RoActivateInstance,
        get_activation_factory: RoGetActivationFactory,
        create_string: WindowsCreateString,
        delete_string: WindowsDeleteString,
        string_buffer: WindowsGetStringRawBuffer,
        enter_mta,
        co_create_instance,
        co_task_mem_free,
    };
}
#[cfg(windows)]
pub use system::API as SYSTEM;

/// An owned HSTRING (deleted on drop).
pub struct HString<'a> {
    api: &'a Api,
    pub raw: Hstring,
}
impl Drop for HString<'_> {
    fn drop(&mut self) {
        if !self.raw.is_null() {
            // SAFETY: an HSTRING this value created and owns.
            unsafe { (self.api.delete_string)(self.raw) };
        }
    }
}

impl Api {
    pub fn hstring(&self, s: &str) -> Result<HString<'_>> { self.hstring_units(&s.encode_utf16().collect::<Vec<_>>()) }

    /// A string as TS has it, unpaired surrogates included.
    pub fn hstring_units(&self, units: &[u16]) -> Result<HString<'_>> {
        let mut raw: Hstring = std::ptr::null_mut();
        // SAFETY: a valid UTF-16 buffer of that length and an out pointer.
        let hr = unsafe { (self.create_string)(units.as_ptr(), units.len() as u32, &mut raw) };
        if hr < 0 {
            return Err(Fail::hresult(hr, "WindowsCreateString"));
        }
        Ok(HString { api: self, raw })
    }

    /// The text of an HSTRING the caller holds (borrowed: not deleted).
    ///
    /// # Safety
    /// `s` is null or a live HSTRING.
    pub unsafe fn units(&self, s: Hstring) -> &[u16] {
        let mut len = 0u32;
        // SAFETY: the caller's promise; the buffer lives as long as the string.
        let p = unsafe { (self.string_buffer)(s, &mut len) };
        if p.is_null() || len == 0 {
            return &[];
        }
        // SAFETY: `len` units at `p`.
        unsafe { std::slice::from_raw_parts(p, len as usize) }
    }

    /// The text of an HSTRING that was handed over (an `[out]` result): read, then deleted.
    ///
    /// # Safety
    /// `s` is null or a live HSTRING the caller owns.
    pub unsafe fn take_text(&self, s: Hstring) -> Vec<u16> {
        // SAFETY: forwarded.
        let t = unsafe { self.units(s) }.to_vec();
        if !s.is_null() {
            // SAFETY: owned by the caller, who gives it up.
            unsafe { (self.delete_string)(s) };
        }
        t
    }
}

impl Api {
    /// The text of a NUL-terminated UTF-16 string a COM method handed over (`PWSTR*`): read, then `CoTaskMemFree`d.
    ///
    /// # Safety
    /// `p` is null or a NUL-terminated UTF-16 string allocated with `CoTaskMemAlloc` that the caller owns.
    pub unsafe fn take_pwstr(&self, p: *const u16) -> Vec<u16> {
        if p.is_null() {
            return Vec::new();
        }
        // SAFETY: the caller's promise, forwarded.
        let s = unsafe { self.borrowed_pwstr(p) };
        // SAFETY: given back once, after the read.
        unsafe { (self.co_task_mem_free)(p.cast()) };
        s
    }

    /// The text of a NUL-terminated UTF-16 string the callee keeps (`PCWSTR*`).
    ///
    /// # Safety
    /// `p` is null or a NUL-terminated UTF-16 string.
    pub unsafe fn borrowed_pwstr(&self, p: *const u16) -> Vec<u16> {
        if p.is_null() {
            return Vec::new();
        }
        let mut n = 0usize;
        // SAFETY: NUL-terminated, the caller's promise.
        while unsafe { *p.add(n) } != 0 {
            n += 1;
        }
        // SAFETY: `n` units at `p`.
        unsafe { std::slice::from_raw_parts(p, n) }.to_vec()
    }
}

/// `QueryInterface(iid)`: a new reference to the interface, or why not.
///
/// # Safety
/// `p` is a live COM pointer.
pub unsafe fn query(p: *mut c_void, iid: &Guid) -> Result<*mut c_void> {
    let mut out: *mut c_void = std::ptr::null_mut();
    // SAFETY: slot 0 of every COM vtable is QueryInterface.
    let hr = unsafe { call::call(call::slot(p, 0), p, &[Arg::Int(iid as *const Guid as u64), Arg::Int(&mut out as *mut _ as u64)])? };
    if hr < 0 || out.is_null() {
        return Err(Fail::hresult(hr, &format!("QueryInterface {iid}")));
    }
    Ok(out)
}

/// `AddRef`.
///
/// # Safety
/// `p` is a live COM pointer.
pub unsafe fn add_ref(p: *mut c_void) {
    // SAFETY: slot 1 is AddRef (its u32 result is read as the HRESULT word and ignored).
    let _ = unsafe { call::call(call::slot(p, 1), p, &[]) };
}

/// `Release` (null: nothing).
///
/// # Safety
/// `p` is null or a COM pointer the caller holds a reference to, which it gives up.
pub unsafe fn release(p: *mut c_void) {
    if !p.is_null() {
        // SAFETY: slot 2 is Release.
        let _ = unsafe { call::call(call::slot(p, 2), p, &[]) };
    }
}

/// A held reference, released on drop.
pub struct Com(pub *mut c_void);
impl Drop for Com {
    fn drop(&mut self) {
        // SAFETY: the value owns one reference.
        unsafe { release(self.0) };
    }
}
// SAFETY: the dispatcher only moves agile / MTA objects across threads, and STA ones only to the STA queue's thread.
unsafe impl Send for Com {}
