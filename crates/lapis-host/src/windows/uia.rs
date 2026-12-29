//! The Windows accessibility adapter — UI Automation through the
//! `accesskit_windows` crate, hooked into the window's pump thread. The
//! endpoint is generic over [`Backend`] so its lifecycle (placeholder tree,
//! full-tree precondition, re-entrant `WM_GETOBJECT`) is unit-tested on every
//! host against a fake that mimics the adapter's state machine; the control
//! type / pattern mapping itself is `accesskit_windows`'s and only builds on
//! Windows. The Lapis glue (host, platform, thread-local endpoint) is
//! `crate::a11y`'s `win` module.
//!
//! The first query waits (bounded) for the host's first full
//! tree instead of a placeholder, and every call into the backend runs under
//! `catch_unwind`: `accesskit_windows` unwraps UIA results (`QueuedEvents::raise`),
//! and a panic must not cross the window procedure's FFI boundary.
use accesskit::{ActionHandler, ActionRequest, ActivationHandler, TreeUpdate};
use std::cell::{Cell, RefCell};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

/// Work an adapter call hands back to run once the endpoint's borrow is
/// released: UIA may send a nested `WM_GETOBJECT` from inside it.
pub(crate) type Later<T> = Box<dyn FnOnce() -> T>;

/// What the endpoint drives: `accesskit_windows::Adapter` on Windows.
pub(crate) trait Backend {
    /// `WM_GETOBJECT`; `None` leaves the message to `DefWindowProc`. The
    /// returned work calls `UiaReturnRawElementProvider` and gives the `LRESULT`.
    fn get_object(&mut self, wp: usize, lp: isize, activation: &mut Activation) -> Option<Later<isize>>;
    /// Applies an update once the tree is live; the work raises its events.
    fn update(&mut self, update: TreeUpdate) -> Option<Later<()>>;
    /// The window gained or lost keyboard focus.
    fn focus(&mut self, focused: bool) -> Option<Later<()>>;
}

/// The Lapis host side of the adapter (`crate::a11y`).
pub(crate) trait Owner: Send + Sync {
    /// The first UIA query: mark the host active so the UI sends a full tree.
    fn activate(&self);
    /// The first UIA query, answered synchronously: activate, then the host's
    /// first full tree if it arrives within the bound (`crate::a11y::FIRST_TREE_WAIT`);
    /// `None` hangs the placeholder tree.
    fn initial_tree(&self) -> Option<TreeUpdate> {
        self.activate();
        None
    }
    /// A client invoked an action: only enqueue it (kind 22).
    fn action(&self, request: ActionRequest);
}

/// Answers the adapter's first query with the host's first full tree, or a
/// placeholder (`None`) when it does not come in time; never runs TS.
pub(crate) struct Activation {
    owner: Arc<dyn Owner>,
    placeholder: bool,
}
impl ActivationHandler for Activation {
    fn request_initial_tree(&mut self) -> Option<TreeUpdate> {
        let tree = self.owner.initial_tree();
        self.placeholder = tree.is_none();
        tree
    }
}

/// Runs one backend call; a panic (a failed UIA call unwrapped inside
/// `accesskit_windows`) is logged and its result dropped, never unwound into
/// the window procedure.
fn guarded<T>(what: &str, f: impl FnOnce() -> T) -> Option<T> {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(v) => Some(v),
        Err(e) => {
            let msg = e.downcast_ref::<&str>().copied().or_else(|| e.downcast_ref::<String>().map(String::as_str)).unwrap_or("?");
            eprintln!("lith: uia: {what} panicked ({msg}); dropped");
            None
        }
    }
}

/// The adapter's action handler (it may run on any thread).
pub(crate) struct Actions(pub(crate) Arc<dyn Owner>);
impl ActionHandler for Actions {
    fn do_action(&mut self, request: ActionRequest) {
        self.0.action(request);
    }
}

/// One window's adapter, owned by its pump thread.
pub(crate) struct Endpoint<B: Backend> {
    backend: RefCell<B>,
    owner: Arc<dyn Owner>,
    /// A placeholder tree is out: deltas wait for the first full tree
    /// (`accesskit_windows` panics on a delta in its placeholder state; with
    /// `LITH_UI_A11Y=1` the mailbox can hold deltas from before activation).
    awaiting_full: Cell<bool>,
}

impl<B: Backend> Endpoint<B> {
    pub(crate) fn new(backend: B, owner: Arc<dyn Owner>) -> Self {
        Self { backend: RefCell::new(backend), owner, awaiting_full: Cell::new(false) }
    }

    /// `WM_GETOBJECT`. A query nested in the adapter's own call is declined
    /// (`DefWindowProc` answers it).
    pub(crate) fn get_object(&self, wp: usize, lp: isize) -> Option<isize> {
        let reply = {
            let mut backend = self.backend.try_borrow_mut().ok()?;
            let mut activation = Activation { owner: self.owner.clone(), placeholder: false };
            let reply = guarded("WM_GETOBJECT", || backend.get_object(wp, lp, &mut activation));
            if activation.placeholder {
                self.awaiting_full.set(true);
            }
            reply??
        };
        guarded("UiaReturnRawElementProvider", reply)
    }

    pub(crate) fn apply(&self, update: TreeUpdate) {
        if self.awaiting_full.get() {
            if update.tree.is_none() {
                return;
            }
            self.awaiting_full.set(false);
        }
        let events = match self.backend.try_borrow_mut() {
            Ok(mut backend) => guarded("update", || backend.update(update)).flatten(),
            Err(_) => return,
        };
        if let Some(raise) = events {
            guarded("raising the update's events", raise);
        }
    }

    pub(crate) fn focus(&self, focused: bool) {
        let events = match self.backend.try_borrow_mut() {
            Ok(mut backend) => guarded("focus", || backend.focus(focused)).flatten(),
            Err(_) => return,
        };
        if let Some(raise) = events {
            guarded("raising the focus events", raise);
        }
    }
}

/// `UiaRaiseNotificationEvent` parameters of a Lapis announcement:
/// `NotificationKind_Other`; assertive → `NotificationProcessing_ImportantMostRecent`
/// (interrupts, stale ones dropped), polite → `NotificationProcessing_All` (queued).
pub(crate) const NOTIFICATION_KIND_OTHER: i32 = 4;
pub(crate) const fn notification_processing(assertive: bool) -> i32 {
    if assertive {
        1
    } else {
        2
    }
}
/// The notification's activity id (clients group and filter by it).
pub(crate) const ACTIVITY: &str = "lapis.announce";

#[cfg(windows)]
mod kit {
    use super::*;
    use accesskit_windows::{Adapter, HWND, LPARAM, WPARAM};
    use windows_sys::Win32::UI::Accessibility::{
        NotificationKind_Other, NotificationProcessing_All, NotificationProcessing_ImportantMostRecent,
    };

    const _: () = assert!(NOTIFICATION_KIND_OTHER == NotificationKind_Other);
    const _: () = assert!(notification_processing(true) == NotificationProcessing_ImportantMostRecent);
    const _: () = assert!(notification_processing(false) == NotificationProcessing_All);

    pub(crate) struct Kit(Adapter);
    impl Kit {
        /// Must not run inside `WM_GETOBJECT` (the adapter initializes UIA first).
        pub(crate) fn new(hwnd: isize, focused: bool, owner: Arc<dyn Owner>) -> Self {
            Self(Adapter::new(HWND(hwnd as *mut core::ffi::c_void), focused, Actions(owner)))
        }
    }
    impl Backend for Kit {
        fn get_object(&mut self, wp: usize, lp: isize, activation: &mut Activation) -> Option<Later<isize>> {
            let reply = self.0.handle_wm_getobject(WPARAM(wp), LPARAM(lp), activation)?;
            Some(Box::new(move || reply.into().0))
        }
        fn update(&mut self, update: TreeUpdate) -> Option<Later<()>> {
            let events = self.0.update_if_active(move || update)?;
            Some(Box::new(move || events.raise()))
        }
        fn focus(&mut self, focused: bool) -> Option<Later<()>> {
            let events = self.0.update_window_focus_state(focused)?;
            Some(Box::new(move || events.raise()))
        }
    }

    /// Raises a Lapis announcement on the window's host provider (Win32 apps'
    /// way to reach Narrator / NVDA without an element of their own).
    pub(crate) fn announce(hwnd: isize, text: &str, assertive: bool) {
        use windows_sys::Win32::Foundation::{SysAllocStringLen, SysFreeString};
        use windows_sys::Win32::UI::Accessibility::{
            UiaClientsAreListening, UiaHostProviderFromHwnd, UiaRaiseNotificationEvent,
        };
        if text.is_empty() {
            return;
        }
        let display: Vec<u16> = text.encode_utf16().collect();
        let activity: Vec<u16> = ACTIVITY.encode_utf16().collect();
        // SAFETY: plain UIA calls on a window handle (a stale one only fails);
        // the BSTRs are freed here (SysFreeString takes null) and the provider
        // reference UiaHostProviderFromHwnd returned is released once.
        unsafe {
            if UiaClientsAreListening() == 0 {
                return;
            }
            let mut provider = std::ptr::null_mut();
            if UiaHostProviderFromHwnd(hwnd as _, &mut provider) < 0 || provider.is_null() {
                return;
            }
            let text = SysAllocStringLen(display.as_ptr(), display.len() as u32);
            let id = SysAllocStringLen(activity.as_ptr(), activity.len() as u32);
            if !text.is_null() && !id.is_null() {
                UiaRaiseNotificationEvent(provider, NOTIFICATION_KIND_OTHER, notification_processing(assertive), text, id);
            }
            SysFreeString(text);
            SysFreeString(id);
            release(provider);
        }
    }

    /// `IUnknown::Release` (vtable slot 2).
    unsafe fn release(unknown: *mut core::ffi::c_void) {
        #[repr(C)]
        struct IUnknownVtbl {
            query_interface: usize,
            add_ref: usize,
            release: unsafe extern "system" fn(*mut core::ffi::c_void) -> u32,
        }
        // SAFETY: the caller passes a live COM interface pointer it owns one reference of.
        unsafe {
            let vtbl = *(unknown as *const *const IUnknownVtbl);
            ((*vtbl).release)(unknown);
        }
    }

    /// T1's wake: the pump thread drains the host's mailbox (`WM_LITH_A11Y`).
    pub(crate) fn post_wake(hwnd: isize) {
        use windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW;
        // SAFETY: posting to another thread's window is allowed; a destroyed
        // handle only makes the call fail.
        unsafe { PostMessageW(hwnd as _, super::super::WM_LITH_A11Y, 0, 0) };
    }
}
#[cfg(windows)]
pub(crate) use kit::{announce, post_wake, Kit};

#[cfg(test)]
mod tests {
    use super::*;
    use accesskit::{Node, NodeId, Role, TreeInfo};
    use std::rc::Rc;
    use parking_lot::Mutex;

    type Log = Rc<RefCell<Vec<String>>>;
    type Slot = Rc<RefCell<Option<Rc<Endpoint<Fake>>>>>;

    #[derive(Clone, Copy, Debug, PartialEq)]
    enum State {
        Inactive,
        Placeholder,
        Active,
    }

    /// `accesskit_windows::Adapter`'s state machine; its replies and events
    /// re-enter the endpoint the way UIA's nested `WM_GETOBJECT` does.
    struct Fake {
        state: State,
        log: Log,
        slot: Slot,
        /// Which call panics the way `accesskit_windows` does on a failed UIA call (`unwrap` in `QueuedEvents::raise`)
        fail: Option<&'static str>,
    }
    thread_local! {
        static NESTED: Cell<bool> = const { Cell::new(false) };
    }
    /// One nested `WM_GETOBJECT` (UIA's own does not nest further); `Some(-1)` inside it.
    fn nested(slot: &Slot) -> Option<isize> {
        if NESTED.with(|n| n.replace(true)) {
            return Some(-1);
        }
        let endpoint = slot.borrow().clone();
        let r = endpoint.and_then(|e| e.get_object(0, -25));
        NESTED.with(|n| n.set(false));
        r
    }
    impl Backend for Fake {
        fn get_object(&mut self, _wp: usize, lp: isize, activation: &mut Activation) -> Option<Later<isize>> {
            // MSAA ids other than OBJID_CLIENT / UiaRootObjectId go to DefWindowProc.
            let objid = lp as i32;
            if objid < 0 && objid != -25 && objid != -4 {
                return None;
            }
            if self.fail == Some("get_object") {
                panic!("UiaHostProviderFromHwnd failed");
            }
            if self.state == State::Inactive {
                self.state = match activation.request_initial_tree() {
                    Some(_) => State::Active,
                    None => State::Placeholder,
                };
            }
            let (log, slot, fail) = (self.log.clone(), self.slot.clone(), self.fail);
            Some(Box::new(move || {
                if fail == Some("reply") {
                    panic!("UiaReturnRawElementProvider failed");
                }
                let inner = nested(&slot);
                log.borrow_mut().push(format!("reply nested={inner:?}"));
                7
            }))
        }
        fn update(&mut self, update: TreeUpdate) -> Option<Later<()>> {
            match self.state {
                State::Inactive => return None,
                State::Placeholder => {
                    assert!(update.tree.is_some(), "a placeholder adapter needs a full tree");
                    self.state = State::Active;
                }
                State::Active => {}
            }
            let (log, slot, n, fail) = (self.log.clone(), self.slot.clone(), update.nodes.len(), self.fail);
            Some(Box::new(move || {
                if fail == Some("raise") {
                    panic!("called `Result::unwrap()` on an `Err` value: UiaRaiseAutomationEvent");
                }
                let inner = nested(&slot);
                log.borrow_mut().push(format!("events {n} nested={inner:?}"));
            }))
        }
        fn focus(&mut self, focused: bool) -> Option<Later<()>> {
            if self.state == State::Inactive {
                return None;
            }
            if self.fail == Some("focus") {
                panic!("update_window_focus_state failed");
            }
            let log = self.log.clone();
            Some(Box::new(move || log.borrow_mut().push(format!("focus {focused}"))))
        }
    }

    #[derive(Default)]
    struct Host {
        activated: Mutex<u32>,
        actions: Mutex<Vec<ActionRequest>>,
    }
    impl Owner for Host {
        fn activate(&self) {
            *self.activated.lock() += 1;
        }
        fn action(&self, request: ActionRequest) {
            self.actions.lock().push(request);
        }
    }

    fn endpoint() -> (Rc<Endpoint<Fake>>, Arc<Host>, Log) {
        let (log, slot): (Log, Slot) = Default::default();
        let host = Arc::new(Host::default());
        let fake = Fake { state: State::Inactive, log: log.clone(), slot: slot.clone(), fail: None };
        let e = Rc::new(Endpoint::new(fake, host.clone()));
        *slot.borrow_mut() = Some(e.clone());
        (e, host, log)
    }
    fn full() -> TreeUpdate {
        let mut root = Node::new(Role::Window);
        root.set_children([NodeId(2)]);
        let mut button = Node::new(Role::Button);
        button.set_label("OK");
        TreeUpdate {
            nodes: vec![(NodeId(1), root), (NodeId(2), button)],
            tree: Some(TreeInfo::new(NodeId(1))),
            tree_id: accesskit::TreeId::ROOT,
            focus: NodeId(2),
        }
    }
    fn delta() -> TreeUpdate {
        let mut button = Node::new(Role::Button);
        button.set_label("Saved");
        TreeUpdate { nodes: vec![(NodeId(2), button)], tree: None, tree_id: accesskit::TreeId::ROOT, focus: NodeId(2) }
    }
    fn state(e: &Endpoint<Fake>) -> State {
        e.backend.borrow().state
    }

    #[test]
    fn nothing_flows_before_the_first_query() {
        let (e, host, log) = endpoint();
        e.apply(delta());
        e.apply(full());
        e.focus(true);
        assert_eq!(state(&e), State::Inactive);
        assert_eq!(*host.activated.lock(), 0);
        assert!(log.borrow().is_empty());
    }

    #[test]
    fn first_query_activates_the_host_and_deltas_wait_for_a_full_tree() {
        let (e, host, log) = endpoint();
        assert_eq!(e.get_object(0, -25), Some(7));
        assert_eq!(state(&e), State::Placeholder);
        assert_eq!(*host.activated.lock(), 1);
        // The reply ran after the borrow was released: a nested query is answered.
        assert_eq!(log.borrow().as_slice(), ["reply nested=Some(-1)", "reply nested=Some(7)"]);
        // A delta queued before activation would make the placeholder adapter panic.
        e.apply(delta());
        assert_eq!(state(&e), State::Placeholder);
        e.apply(full());
        assert_eq!(state(&e), State::Active);
        e.apply(delta());
        e.focus(false);
        let later: Vec<String> = log.borrow()[2..].iter().filter(|l| !l.starts_with("reply")).cloned().collect();
        assert_eq!(later, ["events 2 nested=Some(7)", "events 1 nested=Some(7)", "focus false"]);
        // A second query does not activate again.
        e.get_object(0, 0);
        assert_eq!(*host.activated.lock(), 1);
    }

    #[test]
    fn non_client_msaa_queries_fall_through() {
        let (e, host, _) = endpoint();
        assert_eq!(e.get_object(0, -1), None); // OBJID_WINDOW
        assert_eq!(e.get_object(0, -2), None); // OBJID_SYSMENU
        assert_eq!(*host.activated.lock(), 0);
        assert_eq!(e.get_object(0, -4), Some(7)); // OBJID_CLIENT
    }

    #[test]
    fn a_query_nested_in_the_adapter_call_is_declined() {
        struct Reenter(Slot, Mutex<Option<Option<isize>>>);
        // SAFETY of the test: the slot is only touched on this thread.
        unsafe impl Send for Reenter {}
        unsafe impl Sync for Reenter {}
        impl Owner for Reenter {
            fn activate(&self) {
                *self.1.lock() = Some(nested(&self.0));
            }
            fn action(&self, _: ActionRequest) {}
        }
        let (log, slot): (Log, Slot) = Default::default();
        let owner = Arc::new(Reenter(slot.clone(), Mutex::new(None)));
        let e = Rc::new(Endpoint::new(Fake { state: State::Inactive, log, slot: slot.clone(), fail: None }, owner.clone()));
        *slot.borrow_mut() = Some(e.clone());
        assert_eq!(e.get_object(0, -25), Some(7));
        assert_eq!(*owner.1.lock(), Some(None));
    }

    /// The host's first full tree came within the bound — no placeholder, deltas apply at once.
    #[test]
    fn a_full_tree_delivered_in_time_skips_the_placeholder() {
        struct Delivered(Arc<Host>);
        impl Owner for Delivered {
            fn activate(&self) {
                self.0.activate();
            }
            fn initial_tree(&self) -> Option<TreeUpdate> {
                self.activate();
                Some(full())
            }
            fn action(&self, request: ActionRequest) {
                self.0.action(request);
            }
        }
        let (log, slot): (Log, Slot) = Default::default();
        let host = Arc::new(Host::default());
        let e = Rc::new(Endpoint::new(Fake { state: State::Inactive, log: log.clone(), slot: slot.clone(), fail: None }, Arc::new(Delivered(host.clone()))));
        *slot.borrow_mut() = Some(e.clone());
        assert_eq!(e.get_object(0, -25), Some(7));
        assert_eq!(state(&e), State::Active);
        assert_eq!(*host.activated.lock(), 1);
        e.apply(delta());
        assert!(log.borrow().iter().any(|l| l == "events 1 nested=Some(7)"), "{:?}", log.borrow());
    }

    /// A failed UIA call panics inside `accesskit_windows`; the endpoint logs it and drops the work instead of
    /// unwinding into the window procedure (an abort across `extern "system"`), and keeps working afterwards.
    #[test]
    fn a_panicking_backend_does_not_unwind_into_the_window_procedure() {
        let (e, host, log) = endpoint();
        let fail = |what| e.backend.borrow_mut().fail = what;
        fail(Some("get_object"));
        assert_eq!(e.get_object(0, -25), None, "DefWindowProc answers");
        fail(Some("reply"));
        assert_eq!(e.get_object(0, -25), None);
        assert_eq!(state(&e), State::Placeholder);
        fail(None);
        e.apply(full());
        assert_eq!(state(&e), State::Active);
        fail(Some("raise"));
        e.apply(delta());
        fail(Some("focus"));
        e.focus(true);
        fail(None);
        e.apply(delta());
        e.focus(false);
        assert_eq!(e.get_object(0, -25), Some(7));
        let later: Vec<String> = log.borrow().iter().filter(|l| !l.starts_with("reply")).cloned().collect();
        assert_eq!(later, ["events 2 nested=Some(7)", "events 1 nested=Some(7)", "focus false"]);
        assert_eq!(*host.activated.lock(), 1);
    }

    #[test]
    fn actions_only_reach_the_host() {
        let host = Arc::new(Host::default());
        let mut actions = Actions(host.clone());
        actions.do_action(ActionRequest {
            action: accesskit::Action::Click,
            target_tree: accesskit::TreeId::ROOT,
            target_node: NodeId(2),
            data: None,
        });
        let got = host.actions.lock();
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].action, got[0].target_node), (accesskit::Action::Click, NodeId(2)));
    }

    #[test]
    fn announcement_parameters() {
        assert_eq!(NOTIFICATION_KIND_OTHER, 4);
        assert_eq!(notification_processing(true), 1);
        assert_eq!(notification_processing(false), 2);
        assert!(!ACTIVITY.is_empty());
    }
}
