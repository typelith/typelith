//! The kernel's JNI seam: `JNI_OnLoad` registers the firmware's natives
//! (`lith.lapis.LapisNative`, RegisterNatives — no exported `Java_*` names),
//! reads their array / string arguments, and makes worker upcalls
//! (`onExit` and `onWindow`); `JNI_OnLoad` also registers the accessibility
//! provider's natives (`android::a11y`) and the InputConnection's (`android::ime`).
//! Bounded string reads and VM attachment still need direct calls because
//! lith-core's sys exposes only full strings and opaque Vm.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]
use std::ffi::c_void;
use lith_core::jni::sys::{self, slot};
#[cfg(target_os = "android")]
use lith_core::jni::sys::{NativeMethod, JNI_OK, JNI_VERSION_1_6};

pub(crate) type Env = *mut c_void;
pub(crate) type JObject = *mut c_void;

/// The function at `index` of the table that `obj` (a `JNIEnv*` or
/// `JavaVM*`) points to.
///
/// # Safety
/// `obj` is a live JNIEnv / JavaVM of the current thread, and `F` is the C
/// signature of that slot.
unsafe fn func<F: Copy>(obj: *mut c_void, index: usize) -> F {
    debug_assert_eq!(std::mem::size_of::<F>(), std::mem::size_of::<*const c_void>());
    let table = unsafe { *obj.cast::<*const *const c_void>() };
    let p = unsafe { *table.add(index) };
    unsafe { std::mem::transmute_copy::<*const c_void, F>(&p) }
}

/// Clears a pending Java exception (a native must not return with one it
/// caused by a failed JNI call).
pub(crate) fn clear_exception(env: Env) -> bool {
    // SAFETY: current thread's JNIEnv. Release the local throwable on worker threads too.
    unsafe {
        let env = sys::Env::from_raw(env);
        let Some(ex) = env.take_exception() else { return false };
        env.delete_local(ex);
        true
    }
}

/// A `float[]` argument copied out (at most `max` elements).
pub(crate) fn floats(env: Env, array: JObject, max: usize) -> Vec<f32> {
    if array.is_null() {
        return Vec::new();
    }
    // A live env and a jfloatArray argument of this native call.
    unsafe {
        let jni = sys::Env::from_raw(env);
        let n = jni.array_len(array).min(max);
        let mut out = vec![0f32; n];
        jni.prim_region_get(b'F', array, n, out.as_mut_ptr().cast());
        if clear_exception(env) {
            out.clear();
        }
        out
    }
}

/// A `String` argument (UTF-16 → Rust, lossy), at most `max` UTF-16 units.
pub(crate) fn string(env: Env, s: JObject, max: usize) -> String {
    if s.is_null() {
        return String::new();
    }
    // A live env and a jstring argument of this native call.
    unsafe {
        let n = func::<unsafe extern "C" fn(Env, JObject) -> i32>(env, slot::GET_STRING_LENGTH)(env, s);
        let n = (n.max(0) as usize).min(max);
        let mut units = vec![0u16; n];
        func::<unsafe extern "C" fn(Env, JObject, i32, i32, *mut u16)>(env, slot::GET_STRING_REGION)(env, s, 0, n as i32, units.as_mut_ptr());
        if clear_exception(env) {
            return String::new();
        }
        String::from_utf16_lossy(&units)
    }
}

#[cfg(target_os = "android")]
mod natives {
    use super::*;
    use crate::android::host;

    extern "C" fn start(_: Env, _: JObject) -> i32 {
        host::start()
    }
    extern "C" fn task(env: Env, _: JObject, name: JObject) -> i32 {
        crate::android::ndk::task(&string(env, name, i32::MAX as usize))
    }
    extern "C" fn surface_created(env: Env, _: JObject, surface: JObject, view: JObject) -> i64 {
        let Some(view) = (unsafe { crate::android::ime::View::retain(lith_core::jni::sys::Env::from_raw(env), view) }) else {
            host::surface_changed(env, surface, 0, 0, 0);
            return 0;
        };
        let ptr = host::HOST.input.lock().attach(view);
        host::surface_changed(env, surface, 0, 0, ptr);
        ptr
    }
    extern "C" fn surface_changed(env: Env, _: JObject, surface: JObject, _format: i32, w: i32, h: i32) {
        host::surface_changed(env, surface, w, h, 0);
    }
    extern "C" fn surface_destroyed(env: Env, _: JObject, ptr: i64) {
        let current = ptr == 0 || host::HOST.input.lock().detach(ptr);
        unsafe { crate::android::ime::View::release(lith_core::jni::sys::Env::from_raw(env), ptr) };
        if current {
            host::surface_destroyed(ptr);
        }
    }
    extern "C" fn lifecycle(_: Env, _: JObject, state: i32) {
        host::lifecycle(state);
    }
    extern "C" fn metrics(env: Env, _: JObject, values: JObject) {
        host::metrics(&floats(env, values, 64));
    }
    extern "C" fn locale(env: Env, _: JObject, tags: JObject) {
        host::set_locale(string(env, tags, 256));
    }
    extern "C" fn ime_inset(_: Env, _: JObject, bottom_px: f32) {
        host::ime_inset(bottom_px);
    }
    #[allow(clippy::too_many_arguments)]
    extern "C" fn motion(env: Env, _: JObject, time_ns: i64, action: i32, index: i32, tool: i32, buttons: i32, meta: i32, count: i32, data: JObject) {
        let stride = crate::android::events::MOTION_STRIDE;
        let data = floats(env, data, (count.clamp(0, 32) as usize) * stride);
        host::motion(&crate::android::events::Motion { time_ns, action, action_index: index, tool, buttons, meta, data: &data });
    }
    extern "C" fn scroll(_: Env, _: JObject, x: f32, y: f32, dx: f32, dy: f32, meta: i32) {
        host::scroll(x, y, dx, dy, meta);
    }
    extern "C" fn key(_: Env, _: JObject, ptr: i64, action: i32, code: i32, unicode: i32, meta: i32, _repeat: i32) -> u8 {
        host::key(ptr, action, code, unicode, meta) as u8
    }
    extern "C" fn back(_: Env, _: JObject, phase: i32, progress: f32, edge: i32) -> u8 {
        host::back(phase, progress, edge) as u8
    }

    extern "C" fn menu_result(_: Env, _: JObject, sid: i64, request: i32, row: i32) {
        let mut pending = host::HOST.menu.lock();
        if pending.as_ref().is_some_and(|(id,m)| *id == sid as u64 && m.request == request as u32) {
            let (_, menu) = pending.take().unwrap();
            drop(pending);
            menu.select(row as u64);
        }
    }

    fn method(name: &'static CStr, signature: &'static CStr, func: *mut c_void) -> NativeMethod {
        NativeMethod { name: name.as_ptr(), signature: signature.as_ptr(), func }
    }
    use std::ffi::CStr;

    /// `lith.lapis.LapisNative`'s natives (firmware LapisNative.java).
    pub(super) fn table() -> [NativeMethod; 14] {
        [
            method(c"nativeTask", c"(Ljava/lang/String;)I", task as *mut c_void),
            method(c"nativeMenuResult", c"(JII)V", menu_result as *mut c_void),
            method(c"nativeStart", c"()I", start as *mut c_void),
            method(c"nativeSurfaceCreated", c"(Landroid/view/Surface;Landroid/view/View;)J", surface_created as *mut c_void),
            method(c"nativeSurfaceChanged", c"(Landroid/view/Surface;III)V", surface_changed as *mut c_void),
            method(c"nativeSurfaceDestroyed", c"(J)V", surface_destroyed as *mut c_void),
            method(c"nativeLifecycle", c"(I)V", lifecycle as *mut c_void),
            method(c"nativeMetrics", c"([F)V", metrics as *mut c_void),
            method(c"nativeLocale", c"(Ljava/lang/String;)V", locale as *mut c_void),
            method(c"nativeImeInset", c"(F)V", ime_inset as *mut c_void),
            method(c"nativeMotion", c"(JIIIIII[F)V", motion as *mut c_void),
            method(c"nativeScroll", c"(FFFFI)V", scroll as *mut c_void),
            method(c"nativeKey", c"(JIIIII)Z", key as *mut c_void),
            method(c"nativeBack", c"(IFI)Z", back as *mut c_void),
        ]
    }
}

#[cfg(target_os = "android")]
mod vm {
    use super::*;
    use std::sync::atomic::{AtomicPtr, Ordering};

    static VM: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    /// GlobalRef of lith.lapis.LapisNative (a native thread's FindClass would
    /// use the system class loader, which cannot see app classes).
    static CLASS: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static ON_WINDOW: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());
    static ON_EXIT: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

    /// The process JavaVM (for lith-core's JNI bridge).
    pub fn java_vm() -> *mut c_void {
        VM.load(Ordering::Acquire)
    }

    #[no_mangle]
    pub extern "system" fn JNI_OnLoad(vm: *mut c_void, _reserved: *mut c_void) -> i32 {
        let mut env: Env = std::ptr::null_mut();
        // The VM handed to JNI_OnLoad; GetEnv / FindClass / NewGlobalRef /
        // GetStaticMethodID / RegisterNatives with their jni.h signatures.
        unsafe {
            if func::<unsafe extern "C" fn(*mut c_void, *mut Env, i32) -> i32>(vm, slot::VM_GET_ENV)(vm, &mut env, JNI_VERSION_1_6) != JNI_OK {
                return -1;
            }
            let jni = sys::Env::from_raw(env);
            let class = jni.find_class("lith/lapis/LapisNative");
            if class.is_null() {
                // An app without the Lapis firmware: nothing to register.
                clear_exception(env);
                return JNI_VERSION_1_6;
            }
            let methods = natives::table();
            if !jni.register_natives(class, &methods) {
                clear_exception(env);
                return -1;
            }
            let on_exit = jni.method_id(class, "onExit", "(I)V", true);
            if on_exit.is_null() {
                clear_exception(env);
            }
            let on_window = jni.method_id(class, "onWindow", "(I)V", true);
            if on_window.is_null() { clear_exception(env); }
            ON_WINDOW.store(on_window, Ordering::Release);
            let global = jni.new_global(class);
            jni.delete_local(class);
            CLASS.store(global, Ordering::Release);
            ON_EXIT.store(on_exit, Ordering::Release);
            VM.store(vm, Ordering::Release);
            // lith-core's generic JNI bridge (lith bindgen android) on this app-class-loader thread; an app
            // without the firmware's LithProxy simply has no bridge (its calls answer UNSUPPORTED_OS).
            let _ = lith_core::jni::install(vm, env);
            // the AccessibilityNodeProvider's natives (an app without LapisAccessibility has no TalkBack tree).
            crate::android::a11y::install(lith_core::jni::sys::Env::from_raw(env));
            // the InputConnection's natives (an app without LapisInput keeps the View's default IME).
            crate::android::ime::install(lith_core::jni::sys::Env::from_raw(env));
        }
        JNI_VERSION_1_6
    }

    pub(crate) fn haptic(sid: u64, kind: u32) {
        use crate::android::host::HOST;
        use lith_core::jni::sys::JValue;
        let epoch = HOST.epoch();
        let _ = lith_core::jni::on_main(Box::new(move |env| {
            if HOST.epoch() != epoch || !HOST.visible() || HOST.session().is_none_or(|s| s.id != sid) { return; }
            let class = CLASS.load(Ordering::Acquire);
            if class.is_null() { return; }
            // SAFETY: JNI_OnLoad retains LapisNative. Its static method takes one int.
            unsafe {
                let method = env.method_id(class, "haptic", "(I)V", true);
                if env.take_exception().is_some() || method.is_null() { return; }
                env.call_static(b'V', class, method, &[JValue { i: kind as i32 }]);
                let _ = env.take_exception();
            }
        }));
    }

    /// The application's color scheme, for the system bars over it (`LapisWindow.colorScheme`). One window per process.
    pub(crate) fn color_scheme(dark: bool) {
        use lith_core::jni::sys::JValue;
        let _ = lith_core::jni::on_main(Box::new(move |env| {
            let class = CLASS.load(Ordering::Acquire);
            if class.is_null() { return; }
            // SAFETY: JNI_OnLoad retains LapisNative. Its static method takes one int.
            unsafe {
                let method = env.method_id(class, "colorScheme", "(I)V", true);
                if env.take_exception().is_some() || method.is_null() { return; }
                env.call_static(b'V', class, method, &[JValue { i: dark as i32 }]);
                let _ = env.take_exception();
            }
        }));
    }

    pub(crate) fn popup_menu(sid: u64, menu: crate::menu::Menu) -> bool {
        use crate::android::host::HOST;
        use lith_core::jni::sys::JValue;
        let epoch = HOST.epoch();
        lith_core::jni::on_main(Box::new(move |env| {
            if HOST.epoch() != epoch || !HOST.visible() || HOST.session().is_none_or(|s| s.id != sid) { return; }
            let class = CLASS.load(Ordering::Acquire);
            if class.is_null() { return; }
            // SAFETY: JNI_OnLoad retained LapisNative. All refs are local to this
            // Looper invocation and the int array has exactly two words per row.
            unsafe {
                let show = env.method_id(class, "showMenu", "(JIFF[I[Ljava/lang/String;)Z", true);
                if env.take_exception().is_some() || show.is_null() { return; }
                let string = env.find_class("java/lang/String");
                if env.take_exception().is_some() || string.is_null() { return; }
                let titles = env.new_object_array(menu.items.len(), string);
                if env.take_exception().is_some() || titles.is_null() { return; }
                let mut words = Vec::new();
                for (i, e) in menu.items.iter().enumerate() {
                    words.extend([e.parent, e.flags as i32]);
                    let mut text = e.title.clone();
                    if !e.shortcut.is_empty() { text.push_str("    "); text.push_str(&e.shortcut); }
                    let label = env.new_string(&text.encode_utf16().collect::<Vec<_>>());
                    if env.take_exception().is_some() || label.is_null() { return; }
                    env.array_set(titles, i, label);
                    env.delete_local(label);
                    if env.take_exception().is_some() { return; }
                }
                let rows = env.new_prim_array(b'I', words.len());
                if env.take_exception().is_some() || rows.is_null() { return; }
                env.prim_region_set(b'I', rows, words.len(), words.as_ptr().cast());
                if env.take_exception().is_some() { return; }
                let request = menu.request;
                let [x,y] = menu.point;
                let mut pending = HOST.menu.lock();
                if pending.is_some() { return; }
                *pending = Some((sid, menu));
                drop(pending);
                let shown = env.call_static(b'Z', class, show, &[JValue { j:sid as i64 }, JValue { i:request as i32 },
                    JValue { f:x as f32 }, JValue { f:y as f32 }, JValue::obj(rows), JValue::obj(titles)]);
                if env.take_exception().is_some() || shown.z == 0 {
                    HOST.menu.lock().take();
                }
            }
        }))
    }

    /// `LapisNative.onExit(code)` from the exiting UI worker (T1): attaches
    /// for the call and detaches again.
    pub(crate) fn notify_exit(code: i32) {
        notify(&ON_EXIT, code);
    }
    // Resolve the bound window on the publishing worker. The Activity
    // never has to acquire the session mutex to decide back registration
    // or whether its window is gone.
    pub(crate) fn notify_window() { notify(&ON_WINDOW, super::super::host::window_state()); }

    fn notify(target: &AtomicPtr<c_void>, code: i32) {
        let (vm, class, method) = (VM.load(Ordering::Acquire), CLASS.load(Ordering::Acquire), target.load(Ordering::Acquire));
        if vm.is_null() || class.is_null() || method.is_null() {
            return;
        }
        let mut env: Env = std::ptr::null_mut();
        // JNI_OnLoad's VM, GlobalRef and method id; AttachCurrentThread /
        // CallStaticVoidMethodA / DetachCurrentThread with their jni.h signatures.
        unsafe {
            let attached = func::<unsafe extern "C" fn(*mut c_void, *mut Env, i32) -> i32>(vm, slot::VM_GET_ENV)(vm, &mut env, JNI_VERSION_1_6) == JNI_OK;
            if !attached && func::<unsafe extern "C" fn(*mut c_void, *mut Env, *mut c_void) -> i32>(vm, slot::VM_ATTACH_CURRENT_THREAD)(vm, &mut env, std::ptr::null_mut()) != JNI_OK {
                return;
            }
            sys::Env::from_raw(env).call_static(b'V', class, method, &[sys::JValue { i: code }]);
            clear_exception(env);
            if !attached { func::<unsafe extern "C" fn(*mut c_void) -> i32>(vm, slot::VM_DETACH_CURRENT_THREAD)(vm); }
        }
    }
}
#[cfg(target_os = "android")]
pub use vm::java_vm;
#[cfg(target_os = "android")]
pub(crate) use vm::{color_scheme, haptic, notify_window, notify_exit, popup_menu};

#[cfg(test)]
mod tests {
    use super::{slot, sys};

    /// Rebuilds jni.h's JNINativeInterface order from its regular structure,
    /// so a miscounted slot constant fails here rather than on a device.
    #[test]
    fn slot_constants_follow_jni_h() {
        let mut t: Vec<String> = ["r0", "r1", "r2", "r3"].map(String::from).to_vec();
        let push = |t: &mut Vec<String>, names: &[&str]| t.extend(names.iter().map(|s| s.to_string()));
        push(&mut t, &["GetVersion", "DefineClass", "FindClass", "FromReflectedMethod", "FromReflectedField", "ToReflectedMethod", "GetSuperclass", "IsAssignableFrom", "ToReflectedField", "Throw", "ThrowNew", "ExceptionOccurred", "ExceptionDescribe", "ExceptionClear", "FatalError", "PushLocalFrame", "PopLocalFrame", "NewGlobalRef", "DeleteGlobalRef", "DeleteLocalRef", "IsSameObject", "NewLocalRef", "EnsureLocalCapacity", "AllocObject", "NewObject", "NewObjectV", "NewObjectA", "GetObjectClass", "IsInstanceOf", "GetMethodID"]);
        let call_types = ["Object", "Boolean", "Byte", "Char", "Short", "Int", "Long", "Float", "Double", "Void"];
        let field_types = &call_types[..9];
        let prims = ["Boolean", "Byte", "Char", "Short", "Int", "Long", "Float", "Double"];
        let calls = |t: &mut Vec<String>, prefix: &str| {
            for ty in call_types {
                for suffix in ["", "V", "A"] {
                    t.push(format!("{prefix}{ty}Method{suffix}"));
                }
            }
        };
        calls(&mut t, "Call");
        calls(&mut t, "CallNonvirtual");
        t.push("GetFieldID".into());
        field_types.iter().for_each(|ty| t.push(format!("Get{ty}Field")));
        field_types.iter().for_each(|ty| t.push(format!("Set{ty}Field")));
        t.push("GetStaticMethodID".into());
        calls(&mut t, "CallStatic");
        t.push("GetStaticFieldID".into());
        field_types.iter().for_each(|ty| t.push(format!("GetStatic{ty}Field")));
        field_types.iter().for_each(|ty| t.push(format!("SetStatic{ty}Field")));
        push(&mut t, &["NewString", "GetStringLength", "GetStringChars", "ReleaseStringChars", "NewStringUTF", "GetStringUTFLength", "GetStringUTFChars", "ReleaseStringUTFChars", "GetArrayLength", "NewObjectArray", "GetObjectArrayElement", "SetObjectArrayElement"]);
        for pattern in ["New{}Array", "Get{}ArrayElements", "Release{}ArrayElements", "Get{}ArrayRegion", "Set{}ArrayRegion"] {
            prims.iter().for_each(|ty| t.push(pattern.replace("{}", ty)));
        }
        push(&mut t, &["RegisterNatives", "UnregisterNatives", "MonitorEnter", "MonitorExit", "GetJavaVM", "GetStringRegion", "GetStringUTFRegion", "GetPrimitiveArrayCritical", "ReleasePrimitiveArrayCritical", "GetStringCritical", "ReleaseStringCritical", "NewWeakGlobalRef", "DeleteWeakGlobalRef", "ExceptionCheck"]);
        let at = |name: &str| t.iter().position(|n| n == name).unwrap();
        assert_eq!(slot::FIND_CLASS, at("FindClass"));
        assert_eq!(slot::EXCEPTION_CLEAR, at("ExceptionClear"));
        assert_eq!(slot::NEW_GLOBAL_REF, at("NewGlobalRef"));
        assert_eq!(slot::DELETE_LOCAL_REF, at("DeleteLocalRef"));
        assert_eq!(slot::GET_STATIC_METHOD_ID, at("GetStaticMethodID"));
        assert_eq!(slot::CALL_STATIC_A + 3 * sys::RET_ORDER.iter().position(|&k| k == b'V').unwrap(), at("CallStaticVoidMethodA"));
        assert_eq!(slot::GET_STRING_LENGTH, at("GetStringLength"));
        assert_eq!(slot::GET_ARRAY_LENGTH, at("GetArrayLength"));
        assert_eq!(slot::GET_ARRAY_REGION + sys::PRIM_ORDER.iter().position(|&k| k == b'F').unwrap(), at("GetFloatArrayRegion"));
        assert_eq!(slot::GET_STRING_REGION, at("GetStringRegion"));
        assert_eq!(slot::REGISTER_NATIVES, at("RegisterNatives"));
        assert_eq!(slot::EXCEPTION_CHECK, at("ExceptionCheck"));
        // JNIInvokeInterface: reserved0..2, DestroyJavaVM, AttachCurrentThread, DetachCurrentThread, GetEnv.
        assert_eq!((slot::VM_ATTACH_CURRENT_THREAD, slot::VM_DETACH_CURRENT_THREAD, slot::VM_GET_ENV), (4, 5, 6));
    }
}
