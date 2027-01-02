//! The Android soft keyboard — an `InputConnection` (the firmware's `lith.lapis.LapisInput`,
//! a `BaseInputConnection`) over the session's synchronous text input. The mapping is [`model`] (pure, host-tested); this
//! module is its JNI seam: the IC's natives, registered from `JNI_OnLoad` like `LapisAccessibility`'s, and the one
//! upcall `LapisInput.update(View, int[], float[], String)` that drives the `InputMethodManager` (restart / show / hide
//! input, `updateSelection`, `updateCursorAnchorInfo`). Every JNI call goes through lith-core's `jni::sys::Env`.
//!
//! An open window registers the shared [`EditHooks`] (Linux's edit platform, `crate::edit_route`) for its session,
//! so lapis's synchronous input handler owns text input and keys (hardware keys, `sendKeyEvent`, editor actions) take the shared
//! [`Router`] into the host's input queue.
//!
//! Threads: Android calls an `InputConnection` on the UI thread (Platform Main). Its edits and queries go straight to the
//! synchronous input handler — lapis's `MainEditState`, behind a lock held for one call that T1 never holds while waiting — so the
//! IC reads back its own composition at once and never waits for the UI worker; TS gets the edits through T0's
//! existing delta queue. Changes from elsewhere (focus, T1's rewrites, geometry) reach the main thread through
//! `LapisNative.post`'s main-Looper hop (`jni::on_main`), raised by the edit platform's `invalidate` and by a per-frame
//! state check on T0 (as on Linux), coalesced into one sync. Inside a `beginBatchEdit` nothing is sent; its end is.
//!
//! Safety of the JNI calls below: install retains the firmware class as a global reference with its static
//! method ID. Callback arguments follow the registered descriptors and stay in the calling thread's frame.
pub mod model;
mod view;
pub(crate) use view::{Binding, View};
pub(super) use view::resolve;
#[cfg(test)]
mod tests;

use self::model::{wire, State};
use crate::edit_route::{EditHooks, ImeClient, Key, Router};
use crate::keys::{K_ENTER, K_TAB, SHIFT};
use crate::session::{self, WindowHostEndpoint};
use crate::text_edit::{self, EditPlatform, TextInputHandler, COMMANDS};
use lith_core::jni::sys::{jarray, jboolean, jclass, jintArray, jmethodID, jobject, jobjectArray, jstring, jvalue, native_method, Env, JNIEnv, JNINativeMethod};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use parking_lot::Mutex;

/// The firmware class (LapisInput.java).
pub const CLASS: &str = "lith/lapis/LapisInput";
const UPDATE: (&str, &str) = ("update", "(Landroid/view/View;[I[FLjava/lang/String;)V");


/// What the View told the input method, and the IC's own state (main thread, except `frame`).
#[derive(Default)]
struct Sync {
    sent: State,
    /// The last state the per-frame check saw (T0)
    frame: State,
    /// `beginBatchEdit` depth; `dirty`: a sync waits for its end
    batch: i32,
    dirty: bool,
    /// `CURSOR_UPDATE_MONITOR`; `immediate`: one `CursorAnchorInfo` owed
    monitor: bool,
    immediate: bool,
    /// Our side dropped a composition: the input method restarts
    restart: bool,
    /// Keys ended one: the input method restarts too, unless the caret tells it
    ended: bool,
}

/// The soft-keyboard state of the open window (an Activity has one surface, so one at a time).
pub struct Ime {
    session: Arc<WindowHostEndpoint>,
    router: Arc<Router>,
    hooks: Arc<EditHooks>,
    sync: Mutex<Sync>,
    scheduled: AtomicBool,
    view: Mutex<Weak<View>>,
    closed: AtomicBool,
}


/// The firmware class (a GlobalRef) and its `update` method, from `JNI_OnLoad`.
#[derive(Clone, Copy)]
struct Java {
    class: usize,
    update: usize,
}
static JAVA: Mutex<Option<Java>> = Mutex::new(None);

/// The router's view of the input method (no reference back to [`Ime`]: the router lives inside it).
struct Notify(Weak<Ime>);
impl ImeClient for Notify {
    fn update(&self) {
        if let Some(i) = self.0.upgrade() {
            schedule(&i);
        }
    }
    /// The IME restarts later. A commit of the same composition that comes before that goes in, and the text has it twice.
    fn reset(&self) {
        if let Some(i) = self.0.upgrade() {
            i.sync.lock().restart = true;
            schedule(&i);
        }
    }
    /// An input method marks words that are already typed, for its suggestions, at any time: also between a key and TS's
    /// answer to it. A key acts after such a word, as in an `EditText`.
    fn composes_in_text(&self) -> bool {
        true
    }
    fn apart(&self) -> bool {
        true
    }
    fn ended(&self) {
        if let Some(i) = self.0.upgrade() {
            i.sync.lock().ended = true;
            schedule(&i);
        }
    }
}

impl Ime {
    pub fn attach(session: Arc<WindowHostEndpoint>) -> Arc<Ime> {
        let router = Arc::new(Router::default());
        let hooks = Arc::new(EditHooks::new(router.clone()));
        session::with(&session, || text_edit::set_platform(Some(hooks.clone())));
        let i = Arc::new(Ime {
            session, router, hooks, sync: Mutex::default(), view: Mutex::default(),
            scheduled: AtomicBool::new(false), closed: AtomicBool::new(false),
        });
        *i.session.edit.android_ime.lock() = Arc::downgrade(&i);
        i.router.set_ime(Some(Arc::new(Notify(Arc::downgrade(&i)))));
        i
    }

    pub fn detach(i: &Arc<Ime>) {
        if i.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        i.router.set_ime(None);
        i.router.clear();
        let ours: Arc<dyn EditPlatform> = i.hooks.clone();
        session::with(&i.session, || text_edit::clear_platform(&ours));
        let was = std::mem::take(&mut i.sync.lock().sent);
        if let Some(state) = model::plan(&was, &State::default(), false, false) {
            let owner = i.clone();
            let _ = super::jni::on_main(Box::new(move |env| {
                let _ = emit(&owner, env, state, &[], None);
            }));
        }
    }


    /// `f` with the session's synchronous input handler, inside the session.
    fn with<R>(&self, f: impl FnOnce(Option<&dyn TextInputHandler>) -> R) -> R {
        session::with(&self.session, || f(text_edit::handler().as_deref()))
    }

    pub(super) fn view_object(&self) -> Option<jobject> {
        self.view.lock().upgrade()?.object(self)
    }

    pub fn session(&self) -> &Arc<WindowHostEndpoint> {
        &self.session
    }

    /// Main thread, after an IC edit: sync now, or at the end of the batch. The edit is no input event, so an idle window
    /// is asked for a frame, which brings it to TS.
    fn edited(&self, env: Env) {
        self.session.wake();
        {
            let mut s = self.sync.lock();
            if s.batch > 0 {
                s.dirty = true;
                return;
            }
        }
        sync(self, env);
    }
}

/// Any thread: run one sync on the main thread (coalesced). False without `LapisNative`'s main hop.
pub(crate) fn wake(i: &Arc<Ime>) -> bool {
    schedule(i)
}

fn schedule(i: &Arc<Ime>) -> bool {
    if i.scheduled.swap(true, Ordering::AcqRel) {
        return true;
    }
    let owner = i.clone();
    let posted = super::jni::on_main(Box::new(move |env| sync(&owner, env)));
    if !posted {
        i.scheduled.store(false, Ordering::Release);
    }
    posted
}

/// T0, once a frame: a focus change without an edit effect (a blur with no composition), T1's rewrites and geometry
/// reach the input method (Linux's `wait_vsync` does the same for its IMEs).
pub fn frame(i: &Arc<Ime>) {
    let now = i.with(model::state);
    let changed = i.sync.lock().frame != now;
    if changed || i.session.edit.fields_dirty.load(Ordering::Acquire) {
        if schedule(i) {
            i.sync.lock().frame = now;
        }
    }
}

/// Main thread: tell the input method what changed since the last sync.
fn sync(i: &Ime, env: Env) {
    if i.closed.load(Ordering::Acquire) { return; }
    i.scheduled.store(false, Ordering::Release);
    let now = i.with(model::state);
    let (plan, flags) = {
        let mut s = i.sync.lock();
        if s.batch > 0 {
            s.dirty = true;
            return;
        }
        s.dirty = false;
        // LatinIME takes no notice of a composition that is gone while the caret is where it was: it would go on with the word,
        // and the text would have it twice.
        let ended_raw = std::mem::take(&mut s.ended);
        let ended = ended_raw && s.sent.sel == now.sel && now.comp.0 < 0;
        let restart = std::mem::take(&mut s.restart);
        let force = restart || ended;
        let immediate = std::mem::take(&mut s.immediate);
        let mut base = s.sent.clone();
        if immediate {
            base.anchor.clear();
        }
        (model::plan(&base, &now, force, s.monitor || immediate), (ended_raw, restart, immediate))
    };
    let dirty = i.session.edit.fields_dirty.swap(false, Ordering::AcqRel);
    let Some(state) = plan.or_else(|| dirty.then_some([0; wire::STATE_LEN])) else {
        i.sync.lock().sent = now;
        return;
    };
    let composing = (state[wire::OPS] & wire::ANCHOR != 0 && now.comp.0 >= 0)
        .then(|| i.with(|h| h.and_then(|h| h.substring(now.comp.0 as u64, (now.comp.1 - now.comp.0) as u64)).map(|(t, _)| t)))
        .flatten();
    if emit(i, env, state, &now.anchor, composing.as_deref()) {
        i.sync.lock().sent = now;
    } else {
        if dirty {
            i.session.edit.fields_dirty.store(true, Ordering::Release);
        }
        let mut s = i.sync.lock();
        s.ended |= flags.0;
        s.restart |= flags.1;
        s.immediate |= flags.2;
        s.frame = s.sent.clone();
    }
}

/// Routes a key (`KeyEvent` action, keyCode, unicode char, metaState) through the edit platform's router; `None`
/// without an open window. Used for hardware keys (`LapisNative.nativeKey`) and the IC's `sendKeyEvent`.
pub fn key(ptr: i64, action: i32, code: i32, unicode: i32, meta: i32) -> Option<bool> {
    let i = resolve(ptr)?;
    let id = super::events::key(code, unicode);
    if id == 0 || !(0..=1).contains(&action) {
        return Some(false);
    }
    let mut k = Key::plain(id, super::events::mods(meta));
    k.base = crate::keys::command_base(k.base, super::events::physical(code));
    k.code = code as u32;
    session::with(&i.session, || if action == 0 { i.router.key_down(k) } else { i.router.key_up(k) });
    Some(true)
}

/// `JNI_OnLoad`: registers the IC's natives. False for an app without the firmware class (no soft keyboard).
pub fn install(env: Env) -> bool {
    let class = env.find_class(CLASS);
    if class.is_null() {
        env.clear_exception();
        return false;
    }
    let methods = natives::table();
    let update = unsafe { env.method_id(class, UPDATE.0, UPDATE.1, true) };
    if !unsafe { env.register_natives(class, &methods) } || update.is_null() {
        env.clear_exception();
        unsafe { env.delete_local(class) };
        return false;
    }
    let java = Java { class: unsafe { env.new_global(class) } as usize, update: update as usize };
    unsafe { env.delete_local(class) };
    if let Some(old) = JAVA.lock().replace(java) {
        unsafe { env.delete_global(old.class as jobject) };
    }
    true
}

// Callers pair JNI I with i32 and F with f32, so the slice covers exactly the requested region.
unsafe fn prim_array<T>(env: Env, kind: u8, v: &[T]) -> jarray {
    let a = env.new_prim_array(kind, v.len());
    if !a.is_null() {
        unsafe { env.prim_region_set(kind, a, v.len(), v.as_ptr().cast::<c_void>()) };
    }
    a
}

/// `LapisInput.update(state, anchor, composing)` (main thread).
fn emit(i: &Ime, env: Env, state: [i32; wire::STATE_LEN], anchor: &[f32], composing: Option<&[u16]>) -> bool {
    let Some(view) = i.view.lock().upgrade() else { return false };
    let Some(obj) = view.object(i) else { return false };
    let Some(java) = *JAVA.lock() else { return false };
    if !env.push_frame(4) {
        return false;
    }
    let s = unsafe { prim_array(env, b'I', &state) };
    let a = unsafe { prim_array(env, b'F', anchor) };
    let c = composing.map_or(std::ptr::null_mut(), |t| env.new_string(t));
    let ok = !s.is_null() && !a.is_null() && (composing.is_none() || !c.is_null());
    if ok {
        unsafe { env.call_static(b'V', java.class as jclass, java.update as jmethodID, &[jvalue { l: obj }, jvalue { l: s }, jvalue { l: a }, jvalue { l: c }]) };
    }
    let had_ex = env.take_exception().is_some();
    env.pop_frame();
    ok && !had_ex
}

/// The natives of `lith.lapis.LapisInput` (all static, all on the UI thread).
pub(crate) mod natives {
    use super::*;

    fn env_of(env: *mut JNIEnv) -> Env {
        // SAFETY: JNI passes every native the live `JNIEnv*` of the calling Java thread.
        unsafe { Env::from_raw(env) }
    }

    fn units(env: Env, s: jstring) -> Vec<u16> {
        if s.is_null() { Vec::new() } else { unsafe { env.string_units(s) } }
    }

    /// What an edit that had to wait does when another field has the focus by then.
    #[derive(Clone, Copy, PartialEq)]
    enum Goes {
        /// Text: to the field with the focus.
        Along,
        /// Offsets, or what is around the caret: of the field it was made for, and of no other.
        Nowhere,
    }

    /// One IC edit on the session's handler; syncs (or marks the batch dirty) when it did something.
    fn edit(ptr: i64, env: Env, goes: Goes, marks: bool, f: impl FnOnce(&dyn TextInputHandler) -> bool + Send + 'static) -> jboolean {
        let Some(i) = resolve(ptr) else { return false };
        let ok = i.with(|h| {
            let Some(h) = h else { return false };
            // In order with the keys: after a tap, or an Enter that TS still handles, it waits for the focus and the caret.
            if i.router.waiting() || (marks && !h.has_marked_text() && i.router.behind()) {
                let field = h.active_session();
                i.router.ime_event(marks, move |h| {
                    if goes == Goes::Along || h.active_session() == field {
                        f(h);
                    }
                });
                return true;
            }
            let ok = f(h);
            i.router.settle(h);
            ok
        });
        if ok {
            i.edited(env);
        }
        ok
    }

    fn jstring_of(env: Env, t: Option<Vec<u16>>) -> jstring {
        t.map_or(std::ptr::null_mut(), |t| env.new_string(&t))
    }

    /// `boolean nativeEditor(int[] out)`: an editable session? `out` (may be null) gets the `EditorInfo` fields.
    pub(crate) extern "system" fn editor(env: *mut JNIEnv, _: jclass, ptr: i64, out: jintArray) -> jboolean {
        let env = env_of(env);
        let Some(i) = resolve(ptr) else { return false };
        let Some(info) = i.with(|h| h.and_then(model::editor_info)) else { return false };
        if !out.is_null() {
            let n = unsafe { env.array_len(out) }.min(info.len());
            unsafe { env.prim_region_set(b'I', out, n, info.as_ptr().cast::<c_void>()) };
        }
        true
    }

    /// `boolean nativeCompose(String text, int newCursorPosition, boolean commit)`: setComposingText / commitText.
    pub(crate) extern "system" fn compose(env: *mut JNIEnv, _: jclass, ptr: i64, text: jstring, cursor: i32, commit: jboolean) -> jboolean {
        let env = env_of(env);
        let t = units(env, text);
        edit(ptr, env, Goes::Along, !commit, move |h| if commit { model::commit_text(h, &t, cursor) } else { model::set_composing_text(h, &t, cursor) })
    }

    /// `boolean nativeRegion(int start, int end)`: setComposingRegion.
    pub(crate) extern "system" fn region(env: *mut JNIEnv, _: jclass, ptr: i64, start: i32, end: i32) -> jboolean {
        edit(ptr, env_of(env), Goes::Nowhere, true, move |h| model::set_composing_region(h, start, end))
    }

    /// `boolean nativeFinish()`: finishComposingText.
    pub(crate) extern "system" fn finish(env: *mut JNIEnv, _: jclass, ptr: i64) -> jboolean {
        edit(ptr, env_of(env), Goes::Along, false, model::finish_composing)
    }

    /// `boolean nativeDelete(int before, int after, boolean codePoints)`: deleteSurroundingText(InCodePoints).
    pub(crate) extern "system" fn delete(env: *mut JNIEnv, _: jclass, ptr: i64, before: i32, after: i32, code_points: jboolean) -> jboolean {
        edit(ptr, env_of(env), Goes::Nowhere, false, move |h| model::delete_surrounding(h, before, after, code_points))
    }

    /// `boolean nativeSelect(int start, int end)`: setSelection.
    pub(crate) extern "system" fn select(env: *mut JNIEnv, _: jclass, ptr: i64, start: i32, end: i32) -> jboolean {
        edit(ptr, env_of(env), Goes::Nowhere, true, move |h| model::set_selection(h, start, end))
    }

    /// `String nativeText(int which, int n)`: getTextBeforeCursor / getTextAfterCursor / getSelectedText (or null).
    pub(crate) extern "system" fn text(env: *mut JNIEnv, _: jclass, ptr: i64, which: i32, n: i32) -> jstring {
        let env = env_of(env);
        let Some(i) = resolve(ptr) else { return std::ptr::null_mut() };
        jstring_of(env, i.with(|h| h.and_then(|h| model::text(h, which, n))))
    }

    /// `String nativeExtracted(int[] out, int maxChars)`: getExtractedText's text (or null) and offsets.
    pub(crate) extern "system" fn extracted(env: *mut JNIEnv, _: jclass, ptr: i64, out: jintArray, max: i32) -> jstring {
        let env = env_of(env);
        let Some(i) = resolve(ptr) else { return std::ptr::null_mut() };
        let Some((t, info)) = i.with(|h| h.and_then(|h| model::extracted(h, max))) else { return std::ptr::null_mut() };
        if !out.is_null() {
            let n = unsafe { env.array_len(out) }.min(info.len());
            unsafe { env.prim_region_set(b'I', out, n, info.as_ptr().cast::<c_void>()) };
        }
        env.new_string(&t)
    }

    /// `boolean nativeAction(int actionCode)`: performEditorAction — Next / Previous as (Shift+) Tab, the rest as
    /// Enter, through the key router (TS sees the key; a single-line Enter commits the field).
    pub(crate) extern "system" fn action(env: *mut JNIEnv, _: jclass, ptr: i64, code: i32) -> jboolean {
        let env = env_of(env);
        let Some(i) = resolve(ptr) else { return false };
        let k = match code {
            model::ime_options::ACTION_NEXT => Key::plain(K_TAB, 0),
            model::ime_options::ACTION_PREVIOUS => Key::plain(K_TAB, SHIFT),
            _ => Key::plain(K_ENTER, 0),
        };
        session::with(&i.session, || {
            i.router.key_down(k.clone());
            i.router.key_up(k);
        });
        i.edited(env);
        true
    }

    /// `boolean nativeCommand(int op)`: performContextMenuAction (copy, cut, paste, selectAll, undo, redo).
    pub(crate) extern "system" fn command(env: *mut JNIEnv, _: jclass, ptr: i64, op: i32) -> jboolean {
        let Some(sel) = usize::try_from(op).ok().and_then(|k| COMMANDS.get(k)) else { return false };
        let goes = if *sel == crate::text_edit::EditIntent::Paste { Goes::Along } else { Goes::Nowhere };
        edit(ptr, env_of(env), goes, false, |h| h.active() != 0 && h.intent(Some(*sel)))
    }

    /// `boolean nativeBatch(int op)`: begin (1) / end (-1) a batch edit; true while one is open. A connection ends its own when it closes.
    pub(crate) extern "system" fn batch(env: *mut JNIEnv, _: jclass, ptr: i64, op: i32) -> jboolean {
        let env = env_of(env);
        let Some(i) = resolve(ptr) else { return false };
        let (open, flush) = {
            let mut s = i.sync.lock();
            s.batch = (s.batch + if op == wire::BATCH_BEGIN { 1 } else { -1 }).max(0);
            (s.batch > 0, s.batch == 0 && s.dirty)
        };
        if flush {
            sync(&i, env);
        }
        open
    }

    /// `boolean nativeCursorUpdates(int mode)`: requestCursorUpdates (IMMEDIATE sends one `CursorAnchorInfo`,
    /// MONITOR keeps sending them).
    pub(crate) extern "system" fn cursor_updates(env: *mut JNIEnv, _: jclass, ptr: i64, mode: i32) -> jboolean {
        let env = env_of(env);
        let Some(i) = resolve(ptr) else { return false };
        {
            let mut s = i.sync.lock();
            s.monitor = mode & model::CURSOR_UPDATE_MONITOR != 0;
            s.immediate |= mode & model::CURSOR_UPDATE_IMMEDIATE != 0;
        }
        i.edited(env);
        true
    }

    use crate::android::a11y::Adapter;

    fn form(ptr: i64) -> Option<(Arc<Ime>, Arc<Adapter>)> {
        let i = resolve(ptr)?;
        let a = Adapter::of(&i.session)?;
        Some((i, a))
    }

    extern "system" fn fields(env: *mut JNIEnv, _: jclass, ptr: i64) -> jintArray {
        let Some((i, a)) = form(ptr) else { return std::ptr::null_mut() };
        let ids: Vec<_> = {
            let mut model = a.model();
            i.session.edit.field_table.lock().0.iter().map(|f| model.virtual_id(f.id)).collect()
        };
        unsafe { prim_array(env_of(env), b'I', &ids) }
    }

    fn field(ptr: i64, id: i32) -> Option<(Arc<Adapter>, crate::text_edit::fields::Field)> {
        let (i, a) = form(ptr)?;
        let node = a.model().field_id(id)?;
        let f = i.session.edit.field_table.lock().0.iter().find(|f| f.id == node)?.clone();
        Some((a, f))
    }

    extern "system" fn describe(env: *mut JNIEnv, _: jclass, ptr: i64, id: i32, strings: jobjectArray) -> jintArray {
        let Some((_, f)) = field(ptr, id) else { return std::ptr::null_mut() };
        let env = env_of(env);
        if strings.is_null() || unsafe { env.array_len(strings) } < 2 { return std::ptr::null_mut(); }
        let b = f.bounds;
        let data = [b.x0.floor() as i32, b.y0.floor() as i32, b.x1.ceil() as i32, b.y1.ceil() as i32,
            model::editor_fields(&f.traits).0, f.traits.content_type as i32, i32::from(f.focused),
            i32::from(f.direction == Some(accesskit::TextDirection::RightToLeft))];
        if f.traits.flags & 1 == 0 {
            unsafe { env.array_set(strings, 0, env.new_string(&f.value)) };
        }
        if let Some(label) = f.label {
            unsafe { env.array_set(strings, 1, env.new_string(&label.encode_utf16().collect::<Vec<_>>())) };
        }
        unsafe { prim_array(env, b'I', &data) }
    }

    extern "system" fn fill(env: *mut JNIEnv, _: jclass, ptr: i64, id: i32, text: jstring) -> jboolean {
        if text.is_null() { return false; }
        let Some((a, _)) = field(ptr, id) else { return false };
        a.autofill(id, String::from_utf16_lossy(&units(env_of(env), text)))
    }

    pub(crate) fn table() -> [JNINativeMethod; 15] {
        [
            native_method(c"nativeFields", c"(J)[I", fields as *mut c_void),
            native_method(c"nativeDescribe", c"(JI[Ljava/lang/String;)[I", describe as *mut c_void),
            native_method(c"nativeFill", c"(JILjava/lang/String;)Z", fill as *mut c_void),
            native_method(c"nativeEditor", c"(J[I)Z", editor as *mut c_void),
            native_method(c"nativeCompose", c"(JLjava/lang/String;IZ)Z", compose as *mut c_void),
            native_method(c"nativeRegion", c"(JII)Z", region as *mut c_void),
            native_method(c"nativeFinish", c"(J)Z", finish as *mut c_void),
            native_method(c"nativeDelete", c"(JIIZ)Z", delete as *mut c_void),
            native_method(c"nativeSelect", c"(JII)Z", select as *mut c_void),
            native_method(c"nativeText", c"(JII)Ljava/lang/String;", text as *mut c_void),
            native_method(c"nativeExtracted", c"(J[II)Ljava/lang/String;", extracted as *mut c_void),
            native_method(c"nativeAction", c"(JI)Z", action as *mut c_void),
            native_method(c"nativeCommand", c"(JI)Z", command as *mut c_void),
            native_method(c"nativeBatch", c"(JI)Z", batch as *mut c_void),
            native_method(c"nativeCursorUpdates", c"(JI)Z", cursor_updates as *mut c_void),
        ]
    }
}
