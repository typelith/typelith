//! The single static 4-slot `GenericWinRtDelegate` vtable: `QueryInterface`, `AddRef`, `Release`, `Invoke`.
//!
//! A WinRT delegate is an `IUnknown` whose fourth slot is `Invoke(this, …) -> HRESULT`. The delegates a projection
//! registers all take two pointer-sized words (`asyncInfo, asyncStatus` for the async completion handlers, `sender, args`
//! for `TypedEventHandler` / `EventHandler`), so one vtable serves them all; an instance answers QueryInterface for
//! `IUnknown`, `IAgileObject` and its own `expected_iid` only (the delegate IID / PIID the generator wrote into the
//! dispatch table), and hands `Invoke`'s two words to its sink unchanged. On Win64 / ARM64 a 32-bit argument (an
//! `AsyncStatus`) arrives in a 64-bit register whose upper half is undefined: read it with [`Invocation::low32`].
//! `lith bindgen winmd` refuses delegates whose parameters are not two such words (floats, structs, more parameters).
//!
//! Lifetime: [`GenericWinRtDelegate::into_raw`] returns the object with one reference owned by the caller (it passes it to
//! `put_Completed` / `add_X`, which AddRef it, then Releases its own). The last Release drops the sink.
use super::{Guid, Hresult, E_FAIL, E_NOINTERFACE, E_POINTER, IID_IAGILE_OBJECT, IID_IUNKNOWN, S_OK};
use std::ffi::c_void;
use std::panic::{catch_unwind, AssertUnwindSafe};
use super::RefCount;

/// The two ABI words `Invoke` received after `this`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Invocation {
    pub arg1: usize,
    pub arg2: usize,
}
impl Invocation {
    /// `arg2` as the 32-bit value it carries (`AsyncStatus`: 1 Completed, 2 Canceled, 3 Error).
    pub fn low32(self) -> i32 { self.arg2 as u32 as i32 }
}

/// Where an invocation goes (the Transport: post to the Port). Runs on whatever thread WinRT calls the delegate on.
pub type Sink = dyn Fn(Invocation) -> Hresult + Send + Sync;

#[repr(C)]
pub struct Vtbl {
    pub query_interface: unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> Hresult,
    pub add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
    pub release: unsafe extern "system" fn(*mut c_void) -> u32,
    pub invoke: unsafe extern "system" fn(*mut c_void, usize, usize) -> Hresult,
}

/// The one vtable every delegate instance points at.
pub static VTABLE: Vtbl = Vtbl { query_interface, add_ref, release, invoke };

#[repr(C)]
pub struct GenericWinRtDelegate {
    vtbl: &'static Vtbl,
    refs: RefCount,
    expected_iid: Guid,
    sink: Box<Sink>,
}

impl GenericWinRtDelegate {
    /// A new delegate (one reference, the caller's) as the COM interface pointer WinRT takes.
    pub fn into_raw(expected_iid: Guid, sink: Box<Sink>) -> *mut c_void {
        Box::into_raw(Box::new(Self { vtbl: &VTABLE, refs: RefCount::new(), expected_iid, sink })).cast()
    }
    /// The IID the instance answers for besides IUnknown / IAgileObject.
    ///
    /// # Safety
    /// `this` is a live pointer [`GenericWinRtDelegate::into_raw`] returned.
    pub unsafe fn expected_iid(this: *mut c_void) -> Guid { unsafe { (*this.cast::<Self>()).expected_iid } }
}

unsafe extern "system" fn query_interface(this: *mut c_void, iid: *const Guid, out: *mut *mut c_void) -> Hresult {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: COM callers pass a live `this` and a valid IID pointer (null is rejected as E_POINTER).
    unsafe {
        *out = std::ptr::null_mut();
        if iid.is_null() {
            return E_POINTER;
        }
        let d = &*this.cast::<GenericWinRtDelegate>();
        let iid = *iid;
        if iid == IID_IUNKNOWN || iid == IID_IAGILE_OBJECT || iid == d.expected_iid {
            d.refs.retain();
            *out = this;
            return S_OK;
        }
    }
    E_NOINTERFACE
}

unsafe extern "system" fn add_ref(this: *mut c_void) -> u32 {
    // SAFETY: a live delegate (the caller holds a reference).
    unsafe { (*this.cast::<GenericWinRtDelegate>()).refs.retain() }
}

unsafe extern "system" fn release(this: *mut c_void) -> u32 {
    // SAFETY: a live delegate; the caller gives up one reference. The last one frees the box (Release/Acquire as Arc).
    unsafe {
        let left = (*this.cast::<GenericWinRtDelegate>()).refs.release();
        if left == 0 {
            drop(Box::from_raw(this.cast::<GenericWinRtDelegate>()));
        }
        left
    }
}

unsafe extern "system" fn invoke(this: *mut c_void, arg1: usize, arg2: usize) -> Hresult {
    // SAFETY: a live delegate (WinRT holds a reference while it invokes). A panicking sink is E_FAIL, never an unwind
    // across the system frame.
    let d = unsafe { &*this.cast::<GenericWinRtDelegate>() };
    catch_unwind(AssertUnwindSafe(|| (d.sink)(Invocation { arg1, arg2 }))).unwrap_or(E_FAIL)
}

#[cfg(test)]
mod tests {
    use super::*;
    use parking_lot::Mutex;
    use std::sync::Arc;

    const HANDLER: Guid = Guid::from_u128(0xe521c894_2c26_5946_9e61_2b5e188d01ed); // AsyncOperationCompletedHandler<StorageFile>

    fn vt(p: *mut c_void) -> &'static Vtbl { unsafe { *p.cast::<&'static Vtbl>() } }

    #[test]
    fn layout_is_four_slots_after_the_vtable_pointer() {
        assert_eq!(std::mem::size_of::<Vtbl>(), 4 * std::mem::size_of::<usize>());
        let p = GenericWinRtDelegate::into_raw(HANDLER, Box::new(|_| S_OK));
        assert!(std::ptr::eq(vt(p), &VTABLE), "the object starts with the static vtable pointer");
        assert_eq!(unsafe { GenericWinRtDelegate::expected_iid(p) }, HANDLER);
        assert_eq!(unsafe { (vt(p).release)(p) }, 0);
    }

    #[test]
    fn query_interface_answers_iunknown_agile_and_the_expected_iid_only() {
        let p = GenericWinRtDelegate::into_raw(HANDLER, Box::new(|_| S_OK));
        let v = vt(p);
        let mut out: *mut c_void = std::ptr::null_mut();
        for iid in [IID_IUNKNOWN, IID_IAGILE_OBJECT, HANDLER] {
            assert_eq!(unsafe { (v.query_interface)(p, &iid, &mut out) }, S_OK);
            assert_eq!(out, p);
        }
        let other = Guid::from_u128(0xfcdcf02c_e5d8_4478_915a_4d90b74b83a5);
        out = p;
        assert_eq!(unsafe { (v.query_interface)(p, &other, &mut out) }, E_NOINTERFACE);
        assert!(out.is_null(), "a failed QueryInterface clears the out pointer");
        assert_eq!(unsafe { (v.query_interface)(p, &other, std::ptr::null_mut()) }, E_POINTER);
        assert_eq!(unsafe { (v.query_interface)(p, std::ptr::null(), &mut out) }, E_POINTER);
        // three successful QIs added three references
        assert_eq!(unsafe { (v.release)(p) }, 3);
        assert_eq!(unsafe { (v.add_ref)(p) }, 4);
        for left in (0..4).rev() {
            assert_eq!(unsafe { (v.release)(p) }, left);
        }
    }

    #[test]
    fn invoke_hands_both_words_to_the_sink_and_the_last_release_drops_it() {
        struct Flag(Arc<Mutex<bool>>);
        impl Drop for Flag {
            fn drop(&mut self) { *self.0.lock() = true; }
        }
        let dropped = Arc::new(Mutex::new(false));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let flag = Flag(dropped.clone());
        let log = seen.clone();
        let p = GenericWinRtDelegate::into_raw(HANDLER, Box::new(move |inv| {
            let _ = &flag;
            log.lock().push((inv.arg1, inv.low32()));
            S_OK
        }));
        let v = vt(p);
        // upper half of the 32-bit status register is undefined on Win64
        assert_eq!(unsafe { (v.invoke)(p, 0x1234, 0xdead_beef_0000_0001_u64 as usize) }, S_OK);
        assert_eq!(unsafe { (v.invoke)(p, 0x5678, 3) }, S_OK);
        assert_eq!(*seen.lock(), vec![(0x1234, 1), (0x5678, 3)]);
        unsafe { (v.add_ref)(p) };
        unsafe { (v.release)(p) };
        assert!(!*dropped.lock());
        unsafe { (v.release)(p) };
        assert!(*dropped.lock(), "the last Release drops the sink");
    }

    #[test]
    fn a_panicking_sink_is_e_fail() {
        let p = GenericWinRtDelegate::into_raw(HANDLER, Box::new(|_| panic!("sink")));
        let v = vt(p);
        let hr = unsafe { (v.invoke)(p, 0, 0) };
        assert_eq!(hr, E_FAIL);
        unsafe { (v.release)(p) };
    }

    #[test]
    fn references_from_many_threads() {
        let p = GenericWinRtDelegate::into_raw(HANDLER, Box::new(|_| S_OK)) as usize;
        let threads: Vec<_> = (0..8).map(|_| std::thread::spawn(move || {
            let p = p as *mut c_void;
            let v = vt(p);
            for _ in 0..1000 {
                unsafe { (v.add_ref)(p) };
                unsafe { (v.invoke)(p, 1, 1) };
                unsafe { (v.release)(p) };
            }
        })).collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(unsafe { (vt(p as *mut c_void).release)(p as *mut c_void) }, 0);
    }

    #[test]
    fn guid_spelling_round_trips() {
        assert_eq!(HANDLER.to_string(), "{e521c894-2c26-5946-9e61-2b5e188d01ed}");
        assert_eq!(Guid::parse("{E521C894-2C26-5946-9E61-2B5E188D01ED}"), Some(HANDLER));
        assert_eq!(Guid::parse("e521c894-2c26-5946-9e61-2b5e188d01ed"), Some(HANDLER));
        for bad in ["", "{e521c894-2c26-5946-9e61-2b5e188d01e}", "e521c894-2c26-5946-9e61_2b5e188d01ed", "{g521c894-2c26-5946-9e61-2b5e188d01ed}"] {
            assert_eq!(Guid::parse(bad), None, "{bad}");
        }
        assert_eq!(IID_IUNKNOWN, Guid { data1: 0, data2: 0, data3: 0, data4: [0xc0, 0, 0, 0, 0, 0, 0, 0x46] });
    }
}
