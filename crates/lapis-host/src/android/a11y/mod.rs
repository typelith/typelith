//! The Android accessibility adapter — TalkBack over the AccessKit tree through the firmware's
//! `lith.lapis.LapisAccessibility` (an `AccessibilityNodeProvider`, crates/lapis-host/android/). The mapping is
//! [`model`] (pure, host-tested); this module is its JNI seam: the provider's natives, registered from `JNI_OnLoad`
//! like `LapisNative`'s, and the one upcall `LapisAccessibility.deliver(int[], String[])` that sends events. Every
//! JNI call goes through lith-core's `jni::sys::Env` (no second JNI stack, no `jni` crate).
//!
//! Threads: Android calls a provider on the UI thread (OS Main). Queries answer from the mirror at once — never
//! calling TS; only the very first one waits, bounded, for the UI worker's (T1) first full tree
//! — and actions only enter the Lapis host's queue (kind 22). The
//! UI worker's `wake()` reaches the main thread through lith-core's main-Looper hop (`jni::on_main`), where the
//! host's mailbox is applied to the mirror and the events go out.
//!
//! Safety of the JNI calls below: install retains the firmware class as a global reference with its static
//! method ID. Callback arguments follow the registered descriptors and stay in the calling thread's frame.
pub mod model;
#[cfg(test)]
mod tests;

use crate::session::WindowHostEndpoint;
use self::model::{Event, Model, HOST_VIEW_ID};
use accesskit::{ActionRequest, TreeUpdate};
use lith_core::jni::sys::{jboolean, jclass, jintArray, jmethodID, jobject, jobjectArray, jstring, jvalue, native_method, Env, JNIEnv, JNINativeMethod};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use parking_lot::{Mutex, MutexGuard};

/// The firmware class (LapisAccessibility.java).
pub const CLASS: &str = "lith/lapis/LapisAccessibility";
const DELIVER: (&str, &str) = ("deliver", "(Landroid/view/View;[I[Ljava/lang/String;)V");


/// What the adapter asks of the Lapis host (`crate::a11y`'s glue; tests stand in for it).
pub trait Owner: Send + Sync {
    /// The provider was queried for the first time (TalkBack started): the UI should send a full tree.
    fn activate(&self);
    /// The first query, on the main thread: activate, then the host's first full tree if it arrives
    /// within the bound (`crate::a11y::FIRST_TREE_WAIT`; T1 is the UI worker, never this thread); `None` answers from
    /// the empty mirror until the tree comes with the next drain.
    fn initial_tree(&self) -> Option<TreeUpdate> {
        self.activate();
        None
    }
    /// TalkBack asked for an action.
    fn action(&self, request: ActionRequest);
    /// On the main thread: take the host's mailbox and hand it to [`Adapter::apply`] / [`Adapter::announce`].
    fn drain(&self);
    fn fields_changed(&self, _adapter: &Adapter) {}
}

/// The adapter of the open window (an Activity has one surface, so one at a time).
pub struct Adapter {
    model: Mutex<Model>,
    owner: Arc<dyn Owner>,
    session: Weak<WindowHostEndpoint>,
    activated: AtomicBool,
    /// Events raised by `apply` / `announce`, sent by the next flush on the main thread
    pending: Mutex<Vec<Event>>,
}


/// The firmware class (a GlobalRef), its `deliver` method and `java.lang.String` (a GlobalRef), from `JNI_OnLoad`.
#[derive(Clone, Copy)]
struct Java {
    class: usize,
    deliver: usize,
    string: usize,
}
static JAVA: Mutex<Option<Java>> = Mutex::new(None);

impl Adapter {
    /// The kernel window opened: the adapter for `owner` in this session, replacing an older one.
    pub fn attach(owner: Arc<dyn Owner>, session: &Arc<WindowHostEndpoint>) -> Arc<Adapter> {
        let a = Arc::new(Adapter { model: Mutex::default(), owner, session: Arc::downgrade(session), activated: AtomicBool::new(false), pending: Mutex::default() });
        *session.edit.android_adapter.lock() = Some(a.clone());
        a
    }

    /// The window closed: forget the adapter (when it is still `a`) and tell the View its virtual nodes are gone.
    pub fn detach(a: &Arc<Adapter>) {
        let Some(session) = a.session.upgrade() else { return };
        {
            let mut slot = session.edit.android_adapter.lock();
            if !slot.as_ref().is_some_and(|cur| Arc::ptr_eq(cur, a)) {
                return;
            }
            *slot = None;
            session.edit.field_table.lock().0.clear();
        }
        let mut e = Event { kind: model::event::WINDOW_CONTENT_CHANGED, id: HOST_VIEW_ID, i: [0; 4], text: None, before: None, class_name: "android.view.View" };
        e.i[0] = model::event::CHANGE_SUBTREE;
        let old = a.clone();
        lith_core::jni::on_main(Box::new(move |env| {
            if Self::of(&session).is_none() { emit(&old, env, &[e]); }
        }));
    }

    pub fn of(session: &WindowHostEndpoint) -> Option<Arc<Self>> {
        session.edit.android_adapter.lock().clone()
    }

    fn for_view(ptr: i64) -> Option<Arc<Self>> {
        Self::of(super::ime::resolve(ptr)?.session())
    }

    /// The mirror (tests read it; the natives lock it only to compute, never across a JNI call).
    pub fn model(&self) -> MutexGuard<'_, Model> {
        self.model.lock()
    }

    /// One update from the host's mailbox (main thread, inside [`Owner::drain`]).
    pub fn apply(&self, update: TreeUpdate) {
        let events = self.model.lock().apply(update);
        self.owner.fields_changed(self);
        self.pending.lock().extend(events);
    }

    pub fn autofill(&self, id: i32, text: String) -> bool {
        let request = self.model().perform(id, model::action::SET_TEXT, 0, 0, Some(text)).request;
        if let Some(request) = request {
            self.owner.action(request);
            return true;
        }
        false
    }

    /// An announcement from the host's mailbox, after the updates before it.
    pub fn announce(&self, text: &str) {
        let e = self.model.lock().announce(text);
        self.pending.lock().push(e);
    }

    /// Main thread: drains the host and sends what that raised.
    pub fn flush(&self, env: Env) {
        self.owner.drain();
        let events = std::mem::take(&mut *self.pending.lock());
        emit(self, env, &events);
    }

    fn activate_once(&self) {
        if !self.activated.swap(true, Ordering::AcqRel) {
            if let Some(full) = self.owner.initial_tree() {
                // the events go out with the next flush (T1's wake); this query already answers from the full mirror
                self.apply(full);
            }
        }
    }
}

/// UI worker (any thread): run the drain on the main thread. False without lith-core's bridge (no JavaVM).
pub fn wake(a: &Arc<Adapter>) -> bool {
    let weak = Arc::downgrade(a);
    lith_core::jni::on_main(Box::new(move |env| {
        let Some(a) = weak.upgrade() else { return };
        let Some(session) = a.session.upgrade() else { return };
        if Adapter::of(&session).is_some_and(|live| Arc::ptr_eq(&a, &live)) {
            crate::session::with(&session, || a.flush(env));
        }
    }))
}

/// `JNI_OnLoad` (a thread whose class loader sees the app's classes): registers the provider's natives. False for an
/// app without the firmware class (no accessibility; nothing else changes).
pub fn install(env: Env) -> bool {
    let class = env.find_class(CLASS);
    if class.is_null() {
        env.take_exception();
        return false;
    }
    let methods = natives::table();
    let deliver = unsafe { env.method_id(class, DELIVER.0, DELIVER.1, true) };
    let string = env.find_class("java/lang/String");
    if !unsafe { env.register_natives(class, &methods) } || deliver.is_null() || string.is_null() {
        env.clear_exception();
        // SAFETY: `class` and `string` (when non-null) are local references of this frame.
        unsafe { env.delete_local(class); if !string.is_null() { env.delete_local(string); } };
        return false;
    }
    let java = Java { class: unsafe { env.new_global(class) } as usize, deliver: deliver as usize, string: unsafe { env.new_global(string) } as usize };
    unsafe { env.delete_local(class); env.delete_local(string) };
    if let Some(old) = JAVA.lock().replace(java) {
        unsafe { env.delete_global(old.class as jobject); env.delete_global(old.string as jobject) };
    }
    true
}

/// Sends `events` through `LapisAccessibility.deliver` (main thread).
fn emit(adapter: &Adapter, env: Env, events: &[Event]) {
    let Some(session) = adapter.session.upgrade() else { return };
    let Some(ime) = session.edit.android_ime.lock().upgrade() else { return };
    let Some(view) = ime.view_object() else { return };
    let Some(java) = *JAVA.lock() else { return };
    if events.is_empty() || !env.push_frame(8) {
        return;
    }
    let (ints, strings) = Event::encode(events);
    let i = int_array(env, &ints);
    let s = string_array(env, java, strings.iter().map(|s| Some(s.as_str())));
    if !i.is_null() && !s.is_null() {
        unsafe { env.call_static(b'V', java.class as jclass, java.deliver as jmethodID, &[jvalue { l: view }, jvalue { l: i }, jvalue { l: s }]) };
    }
    env.take_exception();
    env.pop_frame();
}

fn int_array(env: Env, v: &[i32]) -> jintArray {
    let a = env.new_prim_array(b'I', v.len());
    if !a.is_null() {
        unsafe { env.prim_region_set(b'I', a, v.len(), v.as_ptr().cast::<c_void>()) };
    }
    a
}

fn jstring_of(env: Env, s: &str) -> jstring {
    let units: Vec<u16> = s.encode_utf16().collect();
    env.new_string(&units)
}

fn string_array<'a>(env: Env, java: Java, items: impl ExactSizeIterator<Item = Option<&'a str>>) -> jobjectArray {
    let a = unsafe { env.new_object_array(items.len(), java.string as jclass) };
    if a.is_null() {
        return a;
    }
    for (k, s) in items.enumerate() {
        if let Some(s) = s {
            let o = jstring_of(env, s);
            unsafe { env.array_set(a, k, o); env.delete_local(o) };
        }
    }
    a
}

/// The natives of `lith.lapis.LapisAccessibility` (all static, all on the UI thread).
pub(crate) mod natives {
    use super::*;
    use model::NO_ID;

    fn env_of(env: *mut JNIEnv) -> Env {
        // SAFETY: JNI passes every native the live `JNIEnv*` of the calling Java thread.
        unsafe { Env::from_raw(env) }
    }

    /// `int[] nativeNode(int id, int originX, int originY, String[] strings)`: null for no such node.
    pub(crate) extern "system" fn node(env: *mut JNIEnv, _: jclass, ptr: i64, id: i32, ox: i32, oy: i32, strings: jobjectArray) -> jintArray {
        let env = env_of(env);
        let Some(a) = Adapter::for_view(ptr) else { return std::ptr::null_mut() };
        a.activate_once();
        let Some(info) = a.model().node_info(id, (ox, oy)) else { return std::ptr::null_mut() };
        if !strings.is_null() {
            let n = unsafe { env.array_len(strings) }.min(model::string::COUNT);
            for (k, s) in info.strings().iter().enumerate().take(n) {
                if let Some(s) = s {
                    let o = jstring_of(env, s);
                    unsafe { env.array_set(strings, k, o); env.delete_local(o) };
                }
            }
        }
        int_array(env, &info.ints())
    }

    /// `int nativeFindFocus(int focus)` (`FOCUS_INPUT` / `FOCUS_ACCESSIBILITY`): a virtual id, or `Integer.MIN_VALUE`.
    pub(crate) extern "system" fn find_focus(_: *mut JNIEnv, _: jclass, ptr: i64, kind: i32) -> i32 {
        let Some(a) = Adapter::for_view(ptr) else { return NO_ID };
        a.activate_once();
        let v = a.model().find_focus(kind);
        v
    }

    /// `boolean nativePerform(int id, int action, int arg0, int arg1, String text)`.
    pub(crate) extern "system" fn perform(env: *mut JNIEnv, _: jclass, ptr: i64, id: i32, action: i32, a0: i32, a1: i32, text: jstring) -> jboolean {
        let env = env_of(env);
        let Some(a) = Adapter::for_view(ptr) else { return false };
        // SAFETY: when non-null, `text` is the caller's live `jstring` argument.
        let text = (!text.is_null()).then(|| String::from_utf16_lossy(&unsafe { env.string_units(text) }));
        let out = a.model().perform(id, action, a0, a1, text);
        if let Some(r) = out.request {
            a.owner.action(r);
        }
        emit(&a, env, &out.events);
        out.handled
    }

    /// `boolean nativeHover(int action, float x, float y)`: touch exploration over the virtual nodes.
    pub(crate) extern "system" fn hover(env: *mut JNIEnv, _: jclass, ptr: i64, action: i32, x: f32, y: f32) -> jboolean {
        let env = env_of(env);
        let Some(a) = Adapter::for_view(ptr) else { return false };
        a.activate_once();
        let (hit, events) = a.model().hover(action, x, y);
        emit(&a, env, &events);
        hit
    }

    pub(crate) fn table() -> [JNINativeMethod; 4] {
        [
            native_method(c"nativeNode", c"(JIII[Ljava/lang/String;)[I", node as *mut c_void),
            native_method(c"nativeFindFocus", c"(JI)I", find_focus as *mut c_void),
            native_method(c"nativePerform", c"(JIIIILjava/lang/String;)Z", perform as *mut c_void),
            native_method(c"nativeHover", c"(JIFF)Z", hover as *mut c_void),
        ]
    }
}
