//! The functions of combase, which windows-sys does not have (they belong to the Windows Runtime), and the apartment of a thread that calls.
//! `raw-dylib` needs no import library.
use super::sta::StaQueue;
use super::abi::{Guid, Hresult};
use std::cell::Cell;
use std::ffi::c_void;
use windows_sys::Win32::Foundation::RPC_E_CHANGED_MODE;
use windows_sys::Win32::System::Com::{CoInitializeEx, COINIT_MULTITHREADED};

/// An `HSTRING` (null is the empty string).
pub type Hstring = *mut c_void;

#[link(name = "combase", kind = "raw-dylib")]
unsafe extern "system" {
    pub fn RoActivateInstance(class: Hstring, out: *mut *mut c_void) -> Hresult;
    pub fn RoGetActivationFactory(class: Hstring, iid: *const Guid, out: *mut *mut c_void) -> Hresult;
}

thread_local! {
    static IN_APARTMENT: Cell<bool> = const { Cell::new(false) };
}

/// Enters the multithreaded apartment, unless this thread is in one already.
pub fn enter_apartment() -> Result<(), Hresult> {
    if IN_APARTMENT.get() || StaQueue::on_sta_thread() { return Ok(()) }
    // SAFETY: a plain call. S_FALSE (the thread was in it) and RPC_E_CHANGED_MODE (the host made it a single-threaded one) both leave the
    // thread in an apartment from which it can call. It leaves it when it ends.
    let code = unsafe { CoInitializeEx(std::ptr::null(), COINIT_MULTITHREADED as u32) };
    if code < 0 && code != RPC_E_CHANGED_MODE { return Err(code) }
    IN_APARTMENT.set(true);
    Ok(())
}
