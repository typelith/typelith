//! The IMM32 seam of the pump thread (phase one; TSF is phase two): decodes the `WM_IME_*`
//! messages and implements [`Imm`] for the window's input context; what they mean for the session's text input
//! is `imm.rs`. Without an editable session every message keeps its default IME behaviour.
use super::imm::{self, Imm, Reconvert};
use crate::text_edit::handler;
use std::cell::Cell;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::ClientToScreen;
use windows_sys::Win32::UI::Input::Ime::{
    ImmAssociateContextEx, ImmGetCompositionStringW, ImmGetContext, ImmNotifyIME, ImmReleaseContext,
    ImmSetCandidateWindow, ImmSetCompositionWindow, CANDIDATEFORM, CFS_EXCLUDE, CFS_POINT, COMPOSITIONFORM,
    CPS_CANCEL, GCS_COMPATTR, GCS_COMPCLAUSE, GCS_CURSORPOS, HIMC, IACE_DEFAULT, IMECHARPOSITION,
    NI_COMPOSITIONSTR, RECONVERTSTRING,
};

// The mapping's imm.h numbers are windows-sys's.
const _: () = {
    assert!(imm::GCS_COMPSTR == windows_sys::Win32::UI::Input::Ime::GCS_COMPSTR);
    assert!(imm::GCS_COMPATTR == GCS_COMPATTR);
    assert!(imm::GCS_COMPCLAUSE == GCS_COMPCLAUSE);
    assert!(imm::GCS_CURSORPOS == GCS_CURSORPOS);
    assert!(imm::GCS_RESULTSTR == windows_sys::Win32::UI::Input::Ime::GCS_RESULTSTR);
    assert!(imm::CS_NOMOVECARET == windows_sys::Win32::UI::Input::Ime::CS_NOMOVECARET);
    assert!(imm::ATTR_TARGET_CONVERTED as u32 == windows_sys::Win32::UI::Input::Ime::ATTR_TARGET_CONVERTED);
    assert!(imm::ATTR_TARGET_NOTCONVERTED as u32 == windows_sys::Win32::UI::Input::Ime::ATTR_TARGET_NOTCONVERTED);
    assert!(imm::IMR_RECONVERTSTRING as u32 == windows_sys::Win32::UI::Input::Ime::IMR_RECONVERTSTRING);
    assert!(imm::IMR_CONFIRMRECONVERTSTRING as u32 == windows_sys::Win32::UI::Input::Ime::IMR_CONFIRMRECONVERTSTRING);
    assert!(imm::IMR_QUERYCHARPOSITION as u32 == windows_sys::Win32::UI::Input::Ime::IMR_QUERYCHARPOSITION);
    assert!(imm::IMR_DOCUMENTFEED as u32 == windows_sys::Win32::UI::Input::Ime::IMR_DOCUMENTFEED);
    assert!(imm::ISC_SHOWUICOMPOSITIONWINDOW == windows_sys::Win32::UI::Input::Ime::ISC_SHOWUICOMPOSITIONWINDOW);
    assert!(imm::RECONVERT_HEADER == std::mem::size_of::<RECONVERTSTRING>());
};

/// The input context of the pump's window, taken and released around each call.
pub(super) struct Ctx(pub HWND);

impl Ctx {
    fn with<R: Default>(&self, f: impl FnOnce(HIMC) -> R) -> R {
        // SAFETY: called on the window's own thread; the context is released before returning.
        unsafe {
            let himc = ImmGetContext(self.0);
            if himc.is_null() {
                return R::default();
            }
            let r = f(himc);
            ImmReleaseContext(self.0, himc);
            r
        }
    }
    fn bytes(&self, which: u32) -> Vec<u8> {
        self.with(|himc| {
            // SAFETY: the first call sizes the buffer the second fills; the length passed is the buffer's.
            unsafe {
                let n = ImmGetCompositionStringW(himc, which, std::ptr::null_mut(), 0);
                if n <= 0 {
                    return Vec::new();
                }
                let mut buf = vec![0u8; n as usize];
                let got = ImmGetCompositionStringW(himc, which, buf.as_mut_ptr().cast(), n as u32);
                buf.truncate(got.max(0) as usize);
                buf
            }
        })
    }
}

impl Imm for Ctx {
    fn string(&self, which: u32) -> Vec<u16> {
        self.bytes(which).chunks_exact(2).map(|u| u16::from_le_bytes([u[0], u[1]])).collect()
    }
    fn attributes(&self) -> Vec<u8> {
        self.bytes(GCS_COMPATTR)
    }
    fn clauses(&self) -> Vec<u32> {
        self.bytes(GCS_COMPCLAUSE).chunks_exact(4).map(|w| u32::from_le_bytes([w[0], w[1], w[2], w[3]])).collect()
    }
    fn cursor(&self) -> i32 {
        // SAFETY: GCS_CURSORPOS returns the position itself and writes nothing.
        self.with(|himc| unsafe { ImmGetCompositionStringW(himc, GCS_CURSORPOS, std::ptr::null_mut(), 0) })
    }
    fn place(&self, [l, t, r, b]: [i32; 4]) {
        self.with(|himc| {
            let candidate = CANDIDATEFORM {
                dwIndex: 0,
                dwStyle: CFS_EXCLUDE,
                ptCurrentPos: POINT { x: l, y: b },
                rcArea: RECT { left: l, top: t, right: r, bottom: b },
            };
            let composition = COMPOSITIONFORM {
                dwStyle: CFS_POINT,
                ptCurrentPos: POINT { x: l, y: t },
                rcArea: RECT { left: 0, top: 0, right: 0, bottom: 0 },
            };
            // SAFETY: both forms live on this stack for the calls.
            unsafe {
                ImmSetCandidateWindow(himc, &candidate);
                ImmSetCompositionWindow(himc, &composition);
            }
        })
    }
    fn enable(&self, on: bool) {
        // SAFETY: re-associates this thread's own window; a null context with flags 0 turns the IME off.
        unsafe { ImmAssociateContextEx(self.0, std::ptr::null_mut(), if on { IACE_DEFAULT } else { 0 }) };
    }
    fn cancel(&self) {
        // SAFETY: as in `with`.
        self.with(|himc| unsafe { ImmNotifyIME(himc, NI_COMPOSITIONSTR, CPS_CANCEL, 0) });
    }
}

/// `WM_IME_SETCONTEXT`: the lParam to pass on.
pub(super) fn context_flags(lp: LPARAM) -> LPARAM {
    imm::context_flags(handler().as_deref(), lp)
}

/// `WM_IME_STARTCOMPOSITION`; true = handled.
pub(super) fn start(client: &imm::Client, hwnd: HWND, scale: f64) -> bool {
    client.start(&Ctx(hwnd), handler().as_deref(), scale)
}

/// `WM_IME_COMPOSITION`; true = handled.
pub(super) fn composition(client: &imm::Client, hwnd: HWND, lp: LPARAM, scale: f64) -> bool {
    client.composition(&Ctx(hwnd), handler().as_deref(), lp as u32, scale)
}

/// `WM_IME_ENDCOMPOSITION` (the default handling still runs).
pub(super) fn end(client: &imm::Client) {
    client.end(handler().as_deref());
}

/// `WM_LITH_IME`: the IME follows the focused field (`imm::sync`).
pub(super) fn sync(client: &imm::Client, hwnd: HWND, cancel: bool, applied: &Cell<Option<bool>>, scale: f64) {
    let mut a = applied.get();
    client.sync(&Ctx(hwnd), cancel, &mut a, scale);
    applied.set(a);
}

/// `WM_IME_REQUEST`: `None` leaves the request to `DefWindowProc`. `base` is the document offset of the last
/// reconversion string handed out.
///
/// # Safety
/// `lp` is the request's lParam as Win32 delivered it to this window's procedure.
pub(super) unsafe fn request(hwnd: HWND, wp: WPARAM, lp: LPARAM, scale: f64, base: &Cell<Option<u64>>) -> Option<LRESULT> {
    let h = imm::editable()?;
    match wp {
        imm::IMR_RECONVERTSTRING | imm::IMR_DOCUMENTFEED => {
            let Some((r, at)) = imm::reconvert(&*h, wp == imm::IMR_DOCUMENTFEED) else { return Some(0) };
            let bytes = r.to_bytes();
            if lp != 0 {
                // The IME allocated `dwSize` bytes (the size the first, null-buffer call answered).
                let cap = (*(lp as *const RECONVERTSTRING)).dwSize as usize;
                if cap < bytes.len() {
                    return Some(0);
                }
                std::ptr::copy_nonoverlapping(bytes.as_ptr(), lp as *mut u8, bytes.len());
                if wp == imm::IMR_RECONVERTSTRING {
                    base.set(Some(at));
                }
            }
            Some(bytes.len() as LRESULT)
        }
        imm::IMR_CONFIRMRECONVERTSTRING => {
            if lp == 0 {
                return Some(0);
            }
            let size = (*(lp as *const RECONVERTSTRING)).dwSize as usize;
            if !(imm::RECONVERT_HEADER..=1 << 20).contains(&size) {
                return Some(0);
            }
            let r = Reconvert::from_bytes(std::slice::from_raw_parts(lp as *const u8, size));
            let ok = base.take().zip(r).is_some_and(|(at, r)| imm::confirm(&*h, &r, at));
            Some(ok as LRESULT)
        }
        imm::IMR_QUERYCHARPOSITION => {
            if lp == 0 {
                return Some(0);
            }
            let q = &mut *(lp as *mut IMECHARPOSITION);
            let Some(p) = imm::char_position(&*h, q.dwCharPos, scale) else { return Some(0) };
            let screen = |x: i32, y: i32| {
                let mut pt = POINT { x, y };
                ClientToScreen(hwnd, &mut pt);
                pt
            };
            q.pt = screen(p.pt[0], p.pt[1]);
            q.cLineHeight = p.line_height.max(0) as u32;
            let (tl, br) = (screen(p.document[0], p.document[1]), screen(p.document[2], p.document[3]));
            q.rcDocument = RECT { left: tl.x, top: tl.y, right: br.x, bottom: br.y };
            Some(1)
        }
        _ => None,
    }
}
