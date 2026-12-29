//! One STA, document manager and ACP store per pump. TSF gets first refusal
//! before TranslateMessage, so consumed keys cannot generate duplicate WM_CHAR.
//! IMM32 remains available for legacy layouts and if TSF activation fails.
use crate::session::WindowHostEndpoint;
use std::cell::Cell;
use std::rc::Rc;
use std::sync::Arc;
use windows::Foundation::TypedEventHandler;
use windows::Win32::Foundation::*;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::System::WinRT::{
    IInputPaneInterop, RoInitialize, RoUninitialize, RO_INIT_SINGLETHREADED,
};
use windows::Win32::UI::TextServices::*;
use windows::UI::ViewManagement::{InputPane, InputPaneVisibilityEventArgs};
use windows_core::{implement, IUnknown, Interface, Ref, Result, BOOL, GUID, HRESULT};

mod store;
use store::{State, Store};

pub(super) struct Apartment;
impl Apartment {
    pub fn enter() -> Result<Self> {
        // SAFETY: first COM use on the newly spawned pump. The guard is
        // declared before the pump and therefore outlives all its interfaces.
        unsafe {
            RoInitialize(RO_INIT_SINGLETHREADED)?;
        }
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() }
    }
}

struct Manager(ITfThreadMgr);
impl Drop for Manager {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.Deactivate();
        }
    }
}
struct Subscription(ITfSource, u32);
impl Subscription {
    fn new<T: Interface>(source: &T, iid: &GUID, store: &ITextStoreACP) -> Result<Self> {
        let s = source.cast::<ITfSource>()?;
        let cookie = unsafe { s.AdviseSink(iid, store)? };
        Ok(Self(s, cookie))
    }
}
impl Drop for Subscription {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.UnadviseSink(self.1);
        }
    }
}

pub(super) struct Tsf {
    pending_touch: Cell<Option<(accesskit::NodeId, std::time::Instant)>>,
    state: Rc<State>,
    client: u32,
    keys: ITfKeystrokeMgr,
    document: ITfDocumentMgr,
    context: ITfContext,
    _ui: Option<Subscription>,
    _edits: Option<Subscription>,
    pane: Option<Pane>,
    manager: Manager,
}

impl Tsf {
    pub fn new(hwnd: HWND, session: &Arc<WindowHostEndpoint>) -> Result<Self> {
        // SAFETY: all interfaces are created, called and released on this STA.
        unsafe {
            let thread: ITfThreadMgr =
                CoCreateInstance(&CLSID_TF_ThreadMgr, None, CLSCTX_INPROC_SERVER)?;
            let client = thread.Activate()?;
            let manager = Manager(thread);
            let keys = manager.0.cast()?;
            let document = manager.0.CreateDocumentMgr()?;
            let state = Rc::new(State::new(hwnd));
            let store: ITextStoreACP = Store(state.clone()).into();
            let mut context = None;
            let mut cookie = 0;
            document.CreateContext(client, 0, &store, &mut context, &mut cookie)?;
            let context = context.ok_or(E_UNEXPECTED)?;
            document.Push(&context)?;
            let ui = Subscription::new(&manager.0, &ITfUIElementSink::IID, &store).ok();
            let edits = Subscription::new(&context, &ITfTextEditSink::IID, &store).ok();
            let pane = Pane::new(hwnd, session).ok();
            Ok(Self {
                pending_touch: Cell::new(None),
                state,
                client,
                keys,
                document,
                context,
                _ui: ui,
                _edits: edits,
                pane,
                manager,
            })
        }
    }

    pub fn sync(&self, focused: bool, scale: f64, cancel: bool) {
        self.state.scale.set(if scale.is_finite() && scale > 0. { scale } else { 1. });
        if !focused { self.pending_touch.set(None); }
        let h = crate::text_edit::handler();
        let sid = if focused && crate::edit_route::wants_ime(h.as_deref()) {
            h.map_or(0, |h| h.active_session())
        } else {
            0
        };
        let old = self.state.sid.get();
        unsafe {
            if (cancel || old != sid) && self.state.composing.get() {
                if let Ok(s) = self.context.cast::<ITfContextOwnerCompositionServices>() {
                    let _ = s.TerminateComposition(None);
                }
                self.state.composing.set(false);
            }
            if old != sid {
                self.state.sid.set(sid);
                self.state.status_changed();
                if sid == 0 {
                    let _ = self.manager.0.SetFocus(None);
                    if let Some(p) = &self.pane {
                        let _ = p.pane.TryHide();
                    }
                } else if self.manager.0.SetFocus(&self.document).is_err() {
                    self.state.sid.set(0);
                }
            }
        }
        self.state.sync();
    }

    pub fn key(&self, down: bool, wp: usize, lp: isize) -> bool {
        if self.state.sid.get() == 0 {
            return false;
        }
        // Test and dispatch as one pair; an unhandled key goes to the router.
        let (w, l) = (WPARAM(wp), LPARAM(lp));
        let consumed = unsafe {
            if down {
                self.keys.TestKeyDown(w, l).and_then(|yes| {
                    if yes.as_bool() {
                        self.keys.KeyDown(w, l)
                    } else {
                        Ok(yes)
                    }
                })
            } else {
                self.keys.TestKeyUp(w, l).and_then(|yes| {
                    if yes.as_bool() {
                        self.keys.KeyUp(w, l)
                    } else {
                        Ok(yes)
                    }
                })
            }
        };
        if consumed.is_ok_and(|b| b.as_bool()) {
            return true;
        }
        if down && wp == windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_CONVERT as usize {
            return self.reconvert().is_ok();
        }
        false
    }

    fn reconvert(&self) -> Result<()> {
        unsafe {
            let provider = self
                .manager
                .0
                .GetFunctionProvider(&GUID_SYSTEM_FUNCTIONPROVIDER)?;
            let func = provider
                .GetFunction(&GUID::zeroed(), &ITfFnReconversion::IID)?
                .cast()?;
            let edit: ITfEditSession = Reconvert {
                context: self.context.clone(),
                func,
            }
            .into();
            self.context
                .RequestEditSession(self.client, &edit, TF_ES_SYNC | TF_ES_READWRITE)?
                .ok()
        }
    }

    pub fn active(&self) -> bool { self.state.sid.get() != 0 }

    pub fn touch(&self, session: &WindowHostEndpoint, x: f64, y: f64) {
        let target = session.edit.field_table.lock().hit(x, y).map(|f| f.id);
        self.pending_touch.set(target.map(|id| (id, std::time::Instant::now())));
        self.show_if_focused(session);
    }

    pub fn show_if_focused(&self, session: &WindowHostEndpoint) {
        let Some((target, down)) = self.pending_touch.get() else { return };
        // Do not raise the pane on a later keyboard focus after a rejected tap.
        if down.elapsed() > std::time::Duration::from_millis(500) {
            self.pending_touch.set(None);
            return;
        }
        let focused = session.edit.field_table.lock().0.iter()
            .find(|f| f.id == target).map(|f| f.focused);
        if focused.is_none() { self.pending_touch.set(None); }
        if focused == Some(true) && self.active() {
            self.pending_touch.set(None);
            if let Some(p) = &self.pane {
                unsafe { let _ = p.pane.TryShow(); }
            }
        }
    }
}

impl Drop for Tsf {
    fn drop(&mut self) {
        self.sync(false, 1., true);
        unsafe {
            let _ = self.document.Pop(TF_POPF_ALL);
        }
        self.state.disconnect();
    }
}

#[implement(ITfEditSession, Agile = false)]
struct Reconvert {
    context: ITfContext,
    func: ITfFnReconversion,
}
impl ITfEditSession_Impl for Reconvert_Impl {
    fn DoEditSession(&self, cookie: u32) -> Result<()> {
        // SAFETY: TSF grants this edit cookie for the duration of the call.
        unsafe {
            let mut selection = [TF_SELECTION::default()];
            let mut count = 0;
            self.context
                .GetSelection(cookie, TF_DEFAULT_SELECTION, &mut selection, &mut count)?;
            let range =
                std::mem::ManuallyDrop::take(&mut selection[0].range).ok_or(TS_E_NOSELECTION)?;
            let mut target = None;
            let mut allowed = BOOL::default();
            self.func.QueryRange(&range, &mut target, &mut allowed)?;
            if !allowed.as_bool() {
                return Err(TS_E_NOSELECTION.into());
            }
            self.func.Reconvert(target.as_ref().unwrap_or(&range))
        }
    }
}

struct Pane {
    pane: InputPane,
    show: i64,
    hide: i64,
}
impl Pane {
    fn new(hwnd: HWND, session: &Arc<WindowHostEndpoint>) -> Result<Self> {
        let factory = windows_core::factory::<InputPane, IInputPaneInterop>()?;
        let pane: InputPane = unsafe { factory.GetForWindow(hwnd)? };
        let handler = |visible: bool| {
            let session = Arc::downgrade(session);
            TypedEventHandler::<InputPane, InputPaneVisibilityEventArgs>::new(move |_, args| {
                if let Some(s) = session.upgrade() {
                    let rect = if visible {
                        let r = args.ok()?.OccludedRect()?;
                        [r.X, r.Y, r.Width, r.Height]
                    } else {
                        [0.; 4]
                    };
                    let begin = s
                        .metrics()
                        .map(|m| {
                            if m.keyboard.occlusion_rect == [0.; 4] {
                                [0., m.height, m.width, 0.]
                            } else {
                                m.keyboard.occlusion_rect
                            }
                        })
                        .unwrap_or_default();
                    crate::metrics::publish_keyboard(&s, begin, rect, 0.);
                }
                Ok(())
            })
        };
        let show = pane.Showing(&handler(true))?;
        let hide = pane.Hiding(&handler(false)).inspect_err(|_| {
            let _ = pane.RemoveShowing(show);
        })?;
        Ok(Self { pane, show, hide })
    }
}
impl Drop for Pane {
    fn drop(&mut self) {
        let _ = self.pane.RemoveShowing(self.show);
        let _ = self.pane.RemoveHiding(self.hide);
    }
}
