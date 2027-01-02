//! The kernel's JNI seam: `JNI_OnLoad` registers the firmware's natives
//! (`lith.lapis.LapisNative`, RegisterNatives — no exported `Java_*` names),
//! reads their array / string arguments, and makes worker upcalls
//! (`onExit` and `onWindow`); `JNI_OnLoad` also registers the accessibility
//! provider's natives (`android::a11y`) and the InputConnection's (`android::ime`).
#![cfg_attr(not(target_os = "android"), allow(dead_code))]
use lith_core::jni::sys::{jclass, jfloatArray, jmethodID, jstring, jvalue, Env, JNIEnv, Vm};
#[cfg(target_os = "android")]
use lith_core::jni::sys::{
    jboolean, jni_sys, jobject, native_method, JNINativeMethod, JavaVM, JNI_VERSION_1_6,
};
#[cfg(target_os = "android")]
use std::ffi::c_void;
use parking_lot::Mutex;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

struct MainHop {
    vm: Vm,
    /// GlobalRef of `lith.lapis.LapisNative`.
    class: usize,
    /// Static method ID of `LapisNative.post(long)boolean`.
    post: usize,
}
static MAIN_HOP: Mutex<Option<MainHop>> = Mutex::new(None);
static MAIN_JOBS: Mutex<BTreeMap<u64, Box<dyn FnOnce(Env) + Send>>> = Mutex::new(BTreeMap::new());
static MAIN_CLOSED: AtomicBool = AtomicBool::new(false);
static NEXT_JOB: AtomicU64 = AtomicU64::new(1);

/// Installs the main-Looper hop on `lith.lapis.LapisNative.post(long)boolean`.
///
/// # Safety
/// `vm` is the process `JavaVM`, `env` is a live `JNIEnv` of the calling thread, and `class` is a live reference to `LapisNative`.
unsafe fn install_main(vm: Vm, env: Env, class: jclass) -> bool {
    // SAFETY: caller guarantees `class` is `LapisNative`.
    let post = unsafe { env.method_id(class, "post", "(J)Z", true) };
    if post.is_null() {
        env.clear_exception();
        return false;
    }
    // SAFETY: `class` is live on `env`.
    let global = unsafe { env.new_global(class) };
    if global.is_null() {
        env.clear_exception();
        return false;
    }
    MAIN_CLOSED.store(false, Ordering::Release);
    *MAIN_HOP.lock() = Some(MainHop { vm, class: global as usize, post: post as usize });
    true
}

/// Closes the main-Looper hop and drops all jobs still queued; later `on_main` calls return false.
fn stop_main() {
    let jobs = {
        let mut jobs = MAIN_JOBS.lock();
        MAIN_CLOSED.store(true, Ordering::Release);
        std::mem::take(&mut *jobs)
    };
    drop(jobs);
}

/// Registered native `LapisNative.nativeRun(long)` — invokes the queued closure on Android's main thread.
extern "system" fn native_run(env: *mut JNIEnv, _: jclass, token: i64) {
    let job = MAIN_JOBS.lock().remove(&(token as u64));
    if let Some(f) = job {
        // SAFETY: JNI passes every registered native the live `JNIEnv*` of the calling Java thread.
        f(unsafe { Env::from_raw(env) });
    }
}

/// Runs `f` on Android's main (UI) thread via `LapisNative.post(token)` -> `nativeRun(token)`.
/// False when no `LapisNative` hop is installed, the program is exiting, or posting fails (`f` is dropped).
pub(crate) fn on_main(f: Box<dyn FnOnce(Env) + Send>) -> bool {
    let Some((vm, class, post)) = MAIN_HOP.lock().as_ref().map(|h| (h.vm, h.class as jclass, h.post as jmethodID)) else {
        return false;
    };
    let token = NEXT_JOB.fetch_add(1, Ordering::Relaxed);
    {
        let mut jobs = MAIN_JOBS.lock();
        if MAIN_CLOSED.load(Ordering::Acquire) {
            return false;
        }
        jobs.insert(token, f);
    }
    // SAFETY: `install_main` retained `LapisNative` and resolved `static boolean post(long)`.
    let posted = unsafe {
        vm.with_env(|env| env.call_static(b'Z', class, post, &[jvalue { j: token as i64 }]).z && !env.clear_exception())
    }
    .unwrap_or(false);
    if !posted {
        let dropped = MAIN_JOBS.lock().remove(&token);
        drop(dropped);
    }
    posted
}

/// A `float[]` argument copied out (at most `max` elements).
pub(crate) fn floats(env: Env, array: jfloatArray, max: usize) -> Vec<f32> {
    if array.is_null() {
        return Vec::new();
    }
    // SAFETY: `array` is a live `jfloatArray` argument of this native call on `env`'s thread.
    let mut out = unsafe {
        let n = env.array_len(array).min(max);
        let mut out = vec![0f32; n];
        env.prim_region_get(b'F', array, n, out.as_mut_ptr().cast());
        out
    };
    if env.clear_exception() {
        out.clear();
    }
    out
}

/// A `String` argument (UTF-16 → Rust, lossy), at most `max` UTF-16 units.
pub(crate) fn string(env: Env, s: jstring, max: usize) -> String {
    if s.is_null() {
        return String::new();
    }
    // SAFETY: `s` is a live `jstring` argument of this native call on `env`'s thread.
    let units = unsafe { env.string_units_bounded(s, max) };
    if env.clear_exception() {
        return String::new();
    }
    String::from_utf16_lossy(&units)
}

#[cfg(target_os = "android")]
mod natives {
    use super::*;
    use crate::android::host;

    fn env_of(env: *mut JNIEnv) -> Env {
        // SAFETY: JNI passes every registered native the live `JNIEnv*` of the calling Java thread.
        unsafe { Env::from_raw(env) }
    }

    extern "system" fn start(_: *mut JNIEnv, _: jclass) -> i32 {
        host::start()
    }
    extern "system" fn task(env: *mut JNIEnv, _: jclass, name: jstring) -> i32 {
        crate::android::ndk::task(&string(env_of(env), name, i32::MAX as usize))
    }
    extern "system" fn surface_created(env: *mut JNIEnv, _: jclass, surface: jobject, view: jobject) -> i64 {
        // SAFETY: `env` and `view` are live JNI arguments of this UI-thread call.
        let Some(view) = (unsafe { crate::android::ime::View::retain(env_of(env), view) }) else {
            host::surface_changed(env.cast(), surface.cast(), 0, 0, 0);
            return 0;
        };
        let ptr = host::HOST.input.lock().attach(view);
        host::surface_changed(env.cast(), surface.cast(), 0, 0, ptr);
        ptr
    }
    extern "system" fn surface_changed(env: *mut JNIEnv, _: jclass, surface: jobject, _format: i32, w: i32, h: i32) {
        host::surface_changed(env.cast(), surface.cast(), w, h, 0);
    }
    extern "system" fn surface_destroyed(env: *mut JNIEnv, _: jclass, ptr: i64) {
        let current = ptr == 0 || host::HOST.input.lock().detach(ptr);
        // SAFETY: `env` is the calling UI thread's `JNIEnv*` and `ptr` is the handle from `surface_created`.
        unsafe { crate::android::ime::View::release(env_of(env), ptr) };
        if current {
            host::surface_destroyed(ptr);
        }
    }
    extern "system" fn lifecycle(_: *mut JNIEnv, _: jclass, state: i32) {
        host::lifecycle(state);
    }
    extern "system" fn metrics(env: *mut JNIEnv, _: jclass, values: jfloatArray) {
        host::metrics(&floats(env_of(env), values, 64));
    }
    extern "system" fn locale(env: *mut JNIEnv, _: jclass, tags: jstring) {
        host::set_locale(string(env_of(env), tags, 256));
    }
    extern "system" fn ime_inset(_: *mut JNIEnv, _: jclass, bottom_px: f32) {
        host::ime_inset(bottom_px);
    }
    #[allow(clippy::too_many_arguments)]
    extern "system" fn motion(env: *mut JNIEnv, _: jclass, time_ns: i64, action: i32, index: i32, tool: i32, buttons: i32, meta: i32, count: i32, data: jfloatArray) {
        let stride = crate::android::events::MOTION_STRIDE;
        let data = floats(env_of(env), data, (count.clamp(0, 32) as usize) * stride);
        host::motion(&crate::android::events::Motion { time_ns, action, action_index: index, tool, buttons, meta, data: &data });
    }
    extern "system" fn scroll(_: *mut JNIEnv, _: jclass, x: f32, y: f32, dx: f32, dy: f32, meta: i32) {
        host::scroll(x, y, dx, dy, meta);
    }
    extern "system" fn key(_: *mut JNIEnv, _: jclass, ptr: i64, action: i32, code: i32, unicode: i32, meta: i32, _repeat: i32) -> jboolean {
        host::key(ptr, action, code, unicode, meta)
    }
    extern "system" fn back(_: *mut JNIEnv, _: jclass, phase: i32, progress: f32, edge: i32) -> jboolean {
        host::back(phase, progress, edge)
    }
    extern "system" fn menu_result(_: *mut JNIEnv, _: jclass, sid: i64, request: i32, row: i32) {
        let mut pending = host::HOST.menu.lock();
        if pending.as_ref().is_some_and(|(id, m)| *id == sid as u64 && m.request == request as u32) {
            let (_, menu) = pending.take().unwrap();
            drop(pending);
            menu.select(row as u64);
        }
    }

    /// `lith.lapis.LapisNative`'s natives (firmware LapisNative.java).
    pub(super) fn table() -> [JNINativeMethod; 15] {
        [
            native_method(c"nativeTask", c"(Ljava/lang/String;)I", task as *mut c_void),
            native_method(c"nativeMenuResult", c"(JII)V", menu_result as *mut c_void),
            native_method(c"nativeRun", c"(J)V", super::native_run as *mut c_void),
            native_method(c"nativeStart", c"()I", start as *mut c_void),
            native_method(c"nativeSurfaceCreated", c"(Landroid/view/Surface;Landroid/view/View;)J", surface_created as *mut c_void),
            native_method(c"nativeSurfaceChanged", c"(Landroid/view/Surface;III)V", surface_changed as *mut c_void),
            native_method(c"nativeSurfaceDestroyed", c"(J)V", surface_destroyed as *mut c_void),
            native_method(c"nativeLifecycle", c"(I)V", lifecycle as *mut c_void),
            native_method(c"nativeMetrics", c"([F)V", metrics as *mut c_void),
            native_method(c"nativeLocale", c"(Ljava/lang/String;)V", locale as *mut c_void),
            native_method(c"nativeImeInset", c"(F)V", ime_inset as *mut c_void),
            native_method(c"nativeMotion", c"(JIIIIII[F)V", motion as *mut c_void),
            native_method(c"nativeScroll", c"(FFFFI)V", scroll as *mut c_void),
            native_method(c"nativeKey", c"(JIIIII)Z", key as *mut c_void),
            native_method(c"nativeBack", c"(IFI)Z", back as *mut c_void),
        ]
    }
}

#[cfg(target_os = "android")]
mod vm {
    use super::*;
    use std::sync::atomic::AtomicPtr;

    static VM: AtomicPtr<JavaVM> = AtomicPtr::new(std::ptr::null_mut());
    /// GlobalRef of lith.lapis.LapisNative (a native thread's FindClass would
    /// use the system class loader, which cannot see app classes).
    static CLASS: AtomicPtr<jni_sys::_jobject> = AtomicPtr::new(std::ptr::null_mut());
    static WINDOW_CLASS: AtomicPtr<jni_sys::_jobject> = AtomicPtr::new(std::ptr::null_mut());
    static SET_TITLE: AtomicPtr<jni_sys::_jmethodID> = AtomicPtr::new(std::ptr::null_mut());
    static SET_CAPTURE_PROTECTION: AtomicPtr<jni_sys::_jmethodID> = AtomicPtr::new(std::ptr::null_mut());
    static ON_WINDOW: AtomicPtr<jni_sys::_jmethodID> = AtomicPtr::new(std::ptr::null_mut());
    static ON_EXIT: AtomicPtr<jni_sys::_jmethodID> = AtomicPtr::new(std::ptr::null_mut());

    /// The process JavaVM (for lith-core's JNI bridge).
    pub fn java_vm() -> *mut JavaVM {
        VM.load(Ordering::Acquire)
    }

    #[no_mangle]
    pub extern "system" fn JNI_OnLoad(vm: *mut JavaVM, _reserved: *mut c_void) -> i32 {
        // SAFETY: the runtime passes `JNI_OnLoad` the process `JavaVM*` on an attached Java thread.
        unsafe {
            let jvm = Vm::from_raw(vm);
            let Some(jni) = jvm.get_env() else { return -1 };
            let class = jni.find_class("lith/lapis/LapisNative");
            if class.is_null() {
                // An app without the Lapis firmware: nothing to register.
                jni.clear_exception();
                return JNI_VERSION_1_6;
            }
            let methods = natives::table();
            if !jni.register_natives(class, &methods) {
                jni.clear_exception();
                jni.delete_local(class);
                return -1;
            }
            let on_exit = jni.method_id(class, "onExit", "(I)V", true);
            if on_exit.is_null() {
                jni.clear_exception();
            }
            let on_window = jni.method_id(class, "onWindow", "(I)V", true);
            if on_window.is_null() {
                jni.clear_exception();
            }
            ON_WINDOW.store(on_window, Ordering::Release);
            let global = jni.new_global(class);
            // `jni` of lith:ffi uses this VM and finds the classes of the application by this one
            lith_core::jni::vm::adopt(jvm, jni, class);
            jni.delete_local(class);
            CLASS.store(global, Ordering::Release);
            ON_EXIT.store(on_exit, Ordering::Release);
            let window_class = jni.find_class("lith/lapis/LapisWindow");
            if window_class.is_null() {
                jni.clear_exception();
            } else {
                let set_title = jni.method_id(window_class, "setTitle", "(Ljava/lang/String;)Z", true);
                if set_title.is_null() { jni.clear_exception(); }
                let set_capture = jni.method_id(window_class, "setCaptureProtection", "(Z)Z", true);
                if set_capture.is_null() { jni.clear_exception(); }
                SET_TITLE.store(set_title, Ordering::Release);
                SET_CAPTURE_PROTECTION.store(set_capture, Ordering::Release);
                let window_global = jni.new_global(window_class);
                jni.delete_local(window_class);
                WINDOW_CLASS.store(window_global, Ordering::Release);
            }
            VM.store(vm, Ordering::Release);
            let _ = super::install_main(jvm, jni, global);
            // the AccessibilityNodeProvider's natives (an app without LapisAccessibility has no TalkBack tree).
            crate::android::a11y::install(jni);
            // the InputConnection's natives (an app without LapisInput keeps the View's default IME).
            crate::android::ime::install(jni);
        }
        JNI_VERSION_1_6
    }

    pub(crate) fn haptic(sid: u64, kind: u32) {
        use crate::android::host::HOST;
        let epoch = HOST.epoch();
        let _ = super::on_main(Box::new(move |env| {
            if HOST.epoch() != epoch || !HOST.visible() || HOST.session().is_none_or(|s| s.id != sid) { return; }
            let class = CLASS.load(Ordering::Acquire);
            if class.is_null() { return; }
            // SAFETY: JNI_OnLoad retains LapisNative. Its static method takes one int.
            unsafe {
                let method = env.method_id(class, "haptic", "(I)V", true);
                if env.clear_exception() || method.is_null() { return; }
                env.call_static(b'V', class, method, &[jvalue { i: kind as i32 }]);
                env.clear_exception();
            }
        }));
    }

    /// The application's color scheme, for the system bars over it (`LapisWindow.colorScheme`). One window per process.
    pub(crate) fn color_scheme(dark: bool) {
        let _ = super::on_main(Box::new(move |env| {
            let class = CLASS.load(Ordering::Acquire);
            if class.is_null() { return; }
            // SAFETY: JNI_OnLoad retains LapisNative. Its static method takes one int.
            unsafe {
                let method = env.method_id(class, "colorScheme", "(I)V", true);
                if env.clear_exception() || method.is_null() { return; }
                env.call_static(b'V', class, method, &[jvalue { i: dark as i32 }]);
                env.clear_exception();
            }
        }));
    }

    pub(crate) fn popup_menu(sid: u64, menu: crate::menu::Menu) -> bool {
        use crate::android::host::HOST;
        let epoch = HOST.epoch();
        super::on_main(Box::new(move |env| {
            if HOST.epoch() != epoch || !HOST.visible() || HOST.session().is_none_or(|s| s.id != sid) { return; }
            let class = CLASS.load(Ordering::Acquire);
            if class.is_null() { return; }
            // SAFETY: JNI_OnLoad retained LapisNative. All refs are local to this
            // Looper invocation and the int array has exactly two words per row.
            unsafe {
                let show = env.method_id(class, "showMenu", "(JIFF[I[Ljava/lang/String;)Z", true);
                if env.clear_exception() || show.is_null() { return; }
                let string = env.find_class("java/lang/String");
                if env.clear_exception() || string.is_null() { return; }
                let titles = env.new_object_array(menu.items.len(), string);
                if env.clear_exception() || titles.is_null() { return; }
                let mut words = Vec::new();
                for (i, e) in menu.items.iter().enumerate() {
                    words.extend([e.parent, e.flags as i32]);
                    let mut text = e.title.clone();
                    if !e.shortcut.is_empty() { text.push_str("    "); text.push_str(&e.shortcut); }
                    let label = env.new_string(&text.encode_utf16().collect::<Vec<_>>());
                    if env.clear_exception() || label.is_null() { return; }
                    env.array_set(titles, i, label);
                    env.delete_local(label);
                    if env.clear_exception() { return; }
                }
                let rows = env.new_prim_array(b'I', words.len());
                if env.clear_exception() || rows.is_null() { return; }
                env.prim_region_set(b'I', rows, words.len(), words.as_ptr().cast());
                if env.clear_exception() { return; }
                let request = menu.request;
                let [x, y] = menu.point;
                let mut pending = HOST.menu.lock();
                if pending.is_some() { return; }
                *pending = Some((sid, menu));
                drop(pending);
                let shown = env.call_static(b'Z', class, show, &[jvalue { j: sid as i64 }, jvalue { i: request as i32 },
                    jvalue { f: x as f32 }, jvalue { f: y as f32 }, jvalue { l: rows }, jvalue { l: titles }]);
                if env.clear_exception() || !shown.z {
                    HOST.menu.lock().take();
                }
            }
        }))
    }

    /// `LapisNative.onExit(code)` from the exiting UI worker (T1): attaches
    /// for the call and detaches again.
    pub(crate) fn notify_exit(code: i32) {
        super::stop_main();
        notify(&ON_EXIT, code);
    }
    // Resolve the bound window on the publishing worker. The Activity
    // never has to acquire the session mutex to decide back registration
    // or whether its window is gone.
    pub(crate) fn notify_window() {
        notify(&ON_WINDOW, super::super::host::window_state());
    }

    fn notify(target: &AtomicPtr<jni_sys::_jmethodID>, code: i32) {
        let (vm, class, method) = (VM.load(Ordering::Acquire), CLASS.load(Ordering::Acquire), target.load(Ordering::Acquire));
        if vm.is_null() || class.is_null() || method.is_null() {
            return;
        }
        // SAFETY: `JNI_OnLoad` stored the process `JavaVM*`, the global `LapisNative` class reference, and its `(I)V` static method ID.
        unsafe {
            Vm::from_raw(vm).with_env(|env| {
                env.call_static(b'V', class, method, &[jvalue { i: code }]);
                env.clear_exception();
            });
        }
    }

    pub(crate) fn set_title(title: &str) -> bool {
        let (vm, class, method) = (
            VM.load(Ordering::Acquire),
            WINDOW_CLASS.load(Ordering::Acquire),
            SET_TITLE.load(Ordering::Acquire),
        );
        if vm.is_null() || class.is_null() || method.is_null() {
            return false;
        }
        let units: Vec<u16> = title.split('\0').next().unwrap_or_default().encode_utf16().collect();
        // SAFETY: `JNI_OnLoad` stored the process `JavaVM*`, the global `LapisWindow` class reference, and its `setTitle(String)Z` static method ID.
        unsafe {
            Vm::from_raw(vm).with_env(|env| {
                let s = env.new_string(&units);
                if env.clear_exception() || s.is_null() {
                    return false;
                }
                let ok = env.call_static(b'Z', class, method, &[jvalue { l: s }]).z && !env.clear_exception();
                env.delete_local(s);
                ok
            })
        }
        .unwrap_or(false)
    }

    pub(crate) fn set_capture_protection(enabled: bool) -> bool {
        let (vm, class, method) = (
            VM.load(Ordering::Acquire),
            WINDOW_CLASS.load(Ordering::Acquire),
            SET_CAPTURE_PROTECTION.load(Ordering::Acquire),
        );
        if vm.is_null() || class.is_null() || method.is_null() {
            return false;
        }
        // SAFETY: `JNI_OnLoad` stored the process `JavaVM*`, the global `LapisWindow` class reference, and its `setCaptureProtection(Z)Z` static method ID.
        unsafe {
            Vm::from_raw(vm).with_env(|env| {
                env.call_static(b'Z', class, method, &[jvalue { z: enabled }]).z && !env.clear_exception()
            })
        }
        .unwrap_or(false)
    }
}
#[cfg(target_os = "android")]
pub use vm::java_vm;
#[cfg(target_os = "android")]
pub(crate) use vm::{color_scheme, haptic, notify_exit, notify_window, popup_menu, set_capture_protection, set_title};

#[cfg(test)]
pub(crate) mod test_main {
    use super::*;
    use lith_core::jni::fake;
    use lith_core::jni::sys::{jobject, native_method};
    use std::ffi::c_void;

    const CLASS: &str = "lith/lapis/LapisNative";
    static QUEUE: Mutex<Vec<i64>> = Mutex::new(Vec::new());

    /// Registers `LapisNative` and `post(long)boolean` on `f` (called inside `fake::start`).
    pub(crate) fn setup(f: &mut fake::Fake) {
        MAIN_HOP.lock().take();
        MAIN_JOBS.lock().clear();
        QUEUE.lock().clear();
        f.class(CLASS, &[]);
        f.method(CLASS, "post", "(J)Z", |_, _, a| {
            // SAFETY: `post(J)Z` takes one `jlong`.
            QUEUE.lock().push(unsafe { a[0].j });
            Ok(jvalue { z: true })
        });
    }

    /// Registers `nativeRun(J)V` and installs the `LapisNative` main-thread hop on the fake VM.
    pub(crate) fn install() {
        fake::as_java_thread(|| unsafe {
            let env = Env::from_raw(fake::env_ptr());
            let class = env.find_class(CLASS);
            assert!(!class.is_null());
            let methods = [native_method(c"nativeRun", c"(J)V", native_run as *mut c_void)];
            assert!(env.register_natives(class, &methods));
            assert!(install_main(Vm::from_raw(fake::vm_ptr()), env, class));
        });
    }

    /// Releases the fake `LapisNative` global ref and clears queued jobs.
    pub(crate) fn uninstall() {
        if let Some(hop) = MAIN_HOP.lock().take() {
            fake::as_java_thread(|| unsafe {
                Env::from_raw(fake::env_ptr()).delete_global(hop.class as jobject);
            });
        }
        MAIN_JOBS.lock().clear();
        QUEUE.lock().clear();
    }

    /// Runs every queued `LapisNative.post` token through the registered `nativeRun(J)V`.
    pub(crate) fn pump() -> usize {
        let mut ran = 0;
        loop {
            let token = {
                let mut q = QUEUE.lock();
                if q.is_empty() { return ran; }
                q.remove(0)
            };
            let fp = fake::native_fn("lith/lapis/LapisNative.nativeRun(J)V");
            let cls = fake::with(|f| f.class_obj(CLASS)) as jclass;
            // SAFETY: `LapisNative.nativeRun` was registered with signature `(J)V`.
            let func: extern "system" fn(*mut JNIEnv, jclass, i64) = unsafe { std::mem::transmute(fp) };
            fake::as_java_thread(|| func(fake::env_ptr(), cls, token));
            ran += 1;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lith_core::jni::fake;
    use std::sync::{atomic::AtomicUsize, Arc};

    #[test]
    fn bounded_floats_and_strings_read_from_env() {
        let _g = fake::lock();
        fake::start(|_| {});
        fake::as_java_thread(|| {
            // SAFETY: `fake::env_ptr` is the fake's live `JNIEnv*` on this attached thread.
            let env = unsafe { Env::from_raw(fake::env_ptr()) };
            assert!(floats(env, std::ptr::null_mut(), 4).is_empty());
            assert_eq!(string(env, std::ptr::null_mut(), 4), "");

            let arr = env.new_prim_array(b'F', 4);
            let src = [1.5f32, 2.5, 3.5, 4.5];
            // SAFETY: `arr` is a 4-element `float[]` and `src` holds 4 floats.
            unsafe { env.prim_region_set(b'F', arr, 4, src.as_ptr().cast()) };
            assert_eq!(floats(env, arr, 2), vec![1.5, 2.5]);
            assert_eq!(floats(env, arr, 8), src);

            let s = env.new_string(&"en-US,zh-Hans".encode_utf16().collect::<Vec<_>>());
            assert_eq!(string(env, s, 5), "en-US");
            assert_eq!(string(env, s, 64), "en-US,zh-Hans");
        });
    }

    #[test]
    fn on_main_hops_through_lapis_native_and_drops_when_post_fails() {
        let _g = fake::lock();
        fake::start(test_main::setup);
        assert!(!on_main(Box::new(|_| {})), "not installed yet");
        test_main::install();
        let ran = Arc::new(AtomicUsize::new(0));
        let hit = ran.clone();
        assert!(on_main(Box::new(move |_| { hit.fetch_add(1, Ordering::Relaxed); })));
        assert_eq!(ran.load(Ordering::Relaxed), 0);
        assert_eq!(test_main::pump(), 1);
        assert_eq!(ran.load(Ordering::Relaxed), 1);

        // When LapisNative.post returns false, on_main drops the closure immediately.
        fake::with(|f| f.method("lith/lapis/LapisNative", "post", "(J)Z", |_, _, _| Ok(jvalue { z: false })));
        let dropped = Arc::new(AtomicUsize::new(0));
        struct DropFlag(Arc<AtomicUsize>);
        impl Drop for DropFlag {
            fn drop(&mut self) { self.0.fetch_add(1, Ordering::Relaxed); }
        }
        let flag = DropFlag(dropped.clone());
        assert!(!on_main(Box::new(move |_| { let _keep = flag; })));
        assert_eq!(dropped.load(Ordering::Relaxed), 1);
        assert!(MAIN_JOBS.lock().is_empty());

        // On program exit, stop_main drops queued jobs, rejects later posts, and stale tokens are no-ops.
        fake::with(|f| f.method("lith/lapis/LapisNative", "post", "(J)Z", |_, _, _| Ok(jvalue { z: true })));
        let queued_drop = Arc::new(AtomicUsize::new(0));
        let flag = DropFlag(queued_drop.clone());
        assert!(on_main(Box::new(move |_| { let _keep = flag; })));
        assert_eq!(queued_drop.load(Ordering::Relaxed), 0);
        stop_main();
        assert_eq!(queued_drop.load(Ordering::Relaxed), 1);
        assert!(MAIN_JOBS.lock().is_empty());
        assert!(!on_main(Box::new(|_| {})));
        test_main::uninstall();

        let java = include_str!("../../android/lith/lapis/LapisNative.java");
        assert!(java.contains("private static native void nativeRun(long token);"));
        assert!(java.contains("static boolean post(long token)"));
    }
}
