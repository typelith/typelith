//! The raw JNI seam over `jni-sys`: [`Env`] and [`Vm`], whose methods are the only places that call through
//! `JNINativeInterface_` and `JNIInvokeInterface_`. Every method of [`Env`] assumes what [`Env::from_raw`] promises: a live
//! `JNIEnv*` of the calling thread.
use std::ffi::{c_void, CStr, CString};

pub use jni_sys::{
    self, jarray, jboolean, jbooleanArray, jbyte, jbyteArray, jchar, jcharArray, jclass, jdouble,
    jdoubleArray, jfieldID, jfloat, jfloatArray, jint, jintArray, jlong, jlongArray, jmethodID,
    jobject, jobjectArray, jshort, jshortArray, jsize, jstring, jthrowable, jvalue, JNIEnv,
    JNINativeMethod, JavaVM, JNI_EDETACHED, JNI_OK, JNI_VERSION_1_6,
};

/// Boolean … Double: the order of the primitive descriptor letters.
pub const PRIM_ORDER: [u8; 8] = *b"ZBCSIJFD";

/// The result kind of a descriptor (`L` for objects and arrays).
pub fn ret_kind(desc: &str) -> u8 {
    let r = desc.rsplit(')').next().unwrap_or(desc).as_bytes();
    match r.first() {
        Some(b'[') | Some(b'L') | None => b'L',
        Some(&c) => c,
    }
}

/// Builds a `JNINativeMethod` from `'static` C strings (`jni.h` omits `const` on the pointers; `RegisterNatives` only reads them).
pub const fn native_method(name: &'static CStr, signature: &'static CStr, fn_ptr: *mut c_void) -> JNINativeMethod {
    JNINativeMethod { name: name.as_ptr().cast_mut(), signature: signature.as_ptr().cast_mut(), fnPtr: fn_ptr }
}

fn cstr(s: &str) -> CString {
    // Descriptors and member names never hold NUL; a corrupt table yields an empty name the VM refuses.
    CString::new(s).unwrap_or_default()
}

macro_rules! call_a {
    ($t:expr, $e:expr, $k:expr, $o:expr, $m:expr, $a:expr, [$fl:ident, $fz:ident, $fb:ident, $fc:ident, $fs:ident, $fi:ident, $fj:ident, $ff:ident, $fd:ident, $fv:ident]) => {
        match $k {
            b'L' => jvalue { l: ($t.$fl)($e, $o, $m, $a) }, b'Z' => jvalue { z: ($t.$fz)($e, $o, $m, $a) },
            b'B' => jvalue { b: ($t.$fb)($e, $o, $m, $a) }, b'C' => jvalue { c: ($t.$fc)($e, $o, $m, $a) },
            b'S' => jvalue { s: ($t.$fs)($e, $o, $m, $a) }, b'I' => jvalue { i: ($t.$fi)($e, $o, $m, $a) },
            b'J' => jvalue { j: ($t.$fj)($e, $o, $m, $a) }, b'F' => jvalue { f: ($t.$ff)($e, $o, $m, $a) },
            b'D' => jvalue { d: ($t.$fd)($e, $o, $m, $a) }, _ => { ($t.$fv)($e, $o, $m, $a); jvalue { j: 0 } }
        }
    };
}

macro_rules! get_f {
    ($t:expr, $e:expr, $k:expr, $o:expr, $f:expr, [$fl:ident, $fz:ident, $fb:ident, $fc:ident, $fs:ident, $fi:ident, $fj:ident, $ff:ident, $fd:ident]) => {
        match $k {
            b'L' => jvalue { l: ($t.$fl)($e, $o, $f) }, b'Z' => jvalue { z: ($t.$fz)($e, $o, $f) },
            b'B' => jvalue { b: ($t.$fb)($e, $o, $f) }, b'C' => jvalue { c: ($t.$fc)($e, $o, $f) },
            b'S' => jvalue { s: ($t.$fs)($e, $o, $f) }, b'I' => jvalue { i: ($t.$fi)($e, $o, $f) },
            b'J' => jvalue { j: ($t.$fj)($e, $o, $f) }, b'F' => jvalue { f: ($t.$ff)($e, $o, $f) },
            _ => jvalue { d: ($t.$fd)($e, $o, $f) },
        }
    };
}

macro_rules! set_f {
    ($t:expr, $e:expr, $k:expr, $o:expr, $f:expr, $v:expr, [$fl:ident, $fz:ident, $fb:ident, $fc:ident, $fs:ident, $fi:ident, $fj:ident, $ff:ident, $fd:ident]) => {
        match $k {
            b'L' => ($t.$fl)($e, $o, $f, $v.l), b'Z' => ($t.$fz)($e, $o, $f, $v.z),
            b'B' => ($t.$fb)($e, $o, $f, $v.b), b'C' => ($t.$fc)($e, $o, $f, $v.c),
            b'S' => ($t.$fs)($e, $o, $f, $v.s), b'I' => ($t.$fi)($e, $o, $f, $v.i),
            b'J' => ($t.$fj)($e, $o, $f, $v.j), b'F' => ($t.$ff)($e, $o, $f, $v.f),
            _ => ($t.$fd)($e, $o, $f, $v.d),
        }
    };
}

macro_rules! prim_op {
    ($t:expr, $k:expr, [$fz:ident, $fb:ident, $fc:ident, $fs:ident, $fi:ident, $fj:ident, $ff:ident, $fd:ident], ($($arg:expr),*)) => {
        match $k {
            b'Z' => ($t.$fz)($($arg),*), b'B' => ($t.$fb)($($arg),*), b'C' => ($t.$fc)($($arg),*), b'S' => ($t.$fs)($($arg),*),
            b'I' => ($t.$fi)($($arg),*), b'J' => ($t.$fj)($($arg),*), b'F' => ($t.$ff)($($arg),*), b'D' => ($t.$fd)($($arg),*),
            _ => panic!("not a primitive JNI type letter: {}", $k),
        }
    };
}

/// A `JNIEnv*` of the calling thread.
#[derive(Clone, Copy)]
pub struct Env(*mut JNIEnv);

impl Env {
    /// # Safety
    /// `env` is a live `JNIEnv*` of the calling thread for as long as the `Env` is used.
    pub unsafe fn from_raw(env: *mut JNIEnv) -> Env {
        Env(env)
    }
    pub fn raw(self) -> *mut JNIEnv {
        self.0
    }
    unsafe fn fns(&self) -> &jni_sys::JNINativeInterface__1_6 {
        // SAFETY: `Env::from_raw` guarantees a live JNI 1.6+ `JNIEnv*` for the lifetime of `self`.
        unsafe { &(**self.0).v1_6 }
    }

    pub fn find_class(self, name: &str) -> jclass {
        let n = cstr(name);
        // SAFETY: `self` is a live `JNIEnv*` of this thread and `n` is NUL-terminated.
        unsafe { (self.fns().FindClass)(self.0, n.as_ptr()) }
    }
    pub fn exception_check(self) -> bool {
        // SAFETY: `self` is a live `JNIEnv*` of this thread; `ExceptionCheck` is safe while an exception is pending.
        unsafe { (self.fns().ExceptionCheck)(self.0) }
    }
    /// The pending throwable (a local ref), cleared; None when nothing is pending.
    pub fn take_exception(self) -> Option<jthrowable> {
        if !self.exception_check() {
            return None;
        }
        // SAFETY: `self` is a live `JNIEnv*` of this thread with a pending exception.
        unsafe {
            let t = (self.fns().ExceptionOccurred)(self.0);
            (self.fns().ExceptionClear)(self.0);
            (!t.is_null()).then_some(t)
        }
    }
    /// Clears any pending exception and deletes its local reference; true when one was pending.
    pub fn clear_exception(self) -> bool {
        let Some(t) = self.take_exception() else { return false };
        // SAFETY: `t` is the fresh local reference returned by `ExceptionOccurred` on this thread.
        unsafe { self.delete_local(t) };
        true
    }
    pub fn push_frame(self, capacity: jint) -> bool {
        // SAFETY: `self` is a live `JNIEnv*` of this thread.
        unsafe { (self.fns().PushLocalFrame)(self.0, capacity) == JNI_OK }
    }
    pub fn pop_frame(self) {
        // SAFETY: `self` is a live `JNIEnv*` of this thread with a pushed local frame.
        unsafe { (self.fns().PopLocalFrame)(self.0, std::ptr::null_mut()) };
    }
    /// # Safety
    /// `o` must be null or a live local or global reference in this VM.
    pub unsafe fn new_global(self, o: jobject) -> jobject {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `o` is null or a live reference.
        unsafe { (self.fns().NewGlobalRef)(self.0, o) }
    }
    /// # Safety
    /// `o` must be an owned global reference with no remaining users.
    pub unsafe fn delete_global(self, o: jobject) {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `o` is an owned global reference.
        unsafe { (self.fns().DeleteGlobalRef)(self.0, o) }
    }
    /// # Safety
    /// `o` must be null or a live reference in this VM.
    pub unsafe fn new_local(self, o: jobject) -> jobject {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `o`.
        unsafe { (self.fns().NewLocalRef)(self.0, o) }
    }
    /// # Safety
    /// `o` must be a local reference of this thread with no remaining users.
    pub unsafe fn delete_local(self, o: jobject) {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `o` is a live local reference of this thread.
        unsafe { (self.fns().DeleteLocalRef)(self.0, o) }
    }
    /// # Safety
    /// Both arguments must be live references in this VM or null.
    pub unsafe fn same(self, a: jobject, b: jobject) -> bool {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `a` and `b` are live references or null.
        unsafe { (self.fns().IsSameObject)(self.0, a, b) }
    }
    /// # Safety
    /// `class` must be a live class reference and `o` a live reference or null.
    pub unsafe fn instance_of(self, o: jobject, class: jclass) -> bool {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `o` and `class` are valid references.
        unsafe { (self.fns().IsInstanceOf)(self.0, o, class) }
    }
    /// # Safety
    /// `class` must be a live class reference in this VM.
    pub unsafe fn method_id(self, class: jclass, name: &str, desc: &str, is_static: bool) -> jmethodID {
        let (n, d) = (cstr(name), cstr(desc));
        // SAFETY: `self` is a live `JNIEnv*`, `class` is a live `jclass`, and `n`, `d` are NUL-terminated.
        unsafe {
            let f = if is_static { self.fns().GetStaticMethodID } else { self.fns().GetMethodID };
            f(self.0, class, n.as_ptr(), d.as_ptr())
        }
    }
    /// # Safety
    /// `class` must be a live class reference in this VM.
    pub unsafe fn field_id(self, class: jclass, name: &str, desc: &str, is_static: bool) -> jfieldID {
        let (n, d) = (cstr(name), cstr(desc));
        // SAFETY: `self` is a live `JNIEnv*`, `class` is a live `jclass`, and `n`, `d` are NUL-terminated.
        unsafe {
            let f = if is_static { self.fns().GetStaticFieldID } else { self.fns().GetFieldID };
            f(self.0, class, n.as_ptr(), d.as_ptr())
        }
    }
    /// `Call<kind>MethodA(obj, m, args)`.
    /// # Safety
    /// `obj` must be a live receiver for `m`. Its descriptor must match `args` and the return kind.
    pub unsafe fn call(self, kind: u8, obj: jobject, m: jmethodID, args: &[jvalue]) -> jvalue {
        // SAFETY: `self` is a live `JNIEnv*`; caller guarantees `obj`, `m`, `args`, and `kind` match the method descriptor.
        unsafe {
            call_a!(self.fns(), self.0, kind, obj, m, args.as_ptr(), [CallObjectMethodA, CallBooleanMethodA, CallByteMethodA, CallCharMethodA, CallShortMethodA, CallIntMethodA, CallLongMethodA, CallFloatMethodA, CallDoubleMethodA, CallVoidMethodA])
        }
    }
    /// `CallNonvirtual<kind>MethodA(obj, class, m, args)`: the implementation of `class`, whatever `obj` overrides.
    /// # Safety
    /// As [`Env::call`], and `m` must be a method of the live class `class`, of which `obj` is an instance.
    pub unsafe fn call_nonvirtual(self, kind: u8, obj: jobject, class: jclass, m: jmethodID, args: &[jvalue]) -> jvalue {
        // SAFETY: `self` is a live `JNIEnv*`; caller guarantees that receiver, class, method, arguments and kind agree.
        unsafe {
            let (t, e, a) = (self.fns(), self.0, args.as_ptr());
            match kind {
                b'L' => jvalue { l: (t.CallNonvirtualObjectMethodA)(e, obj, class, m, a) },
                b'Z' => jvalue { z: (t.CallNonvirtualBooleanMethodA)(e, obj, class, m, a) },
                b'B' => jvalue { b: (t.CallNonvirtualByteMethodA)(e, obj, class, m, a) },
                b'C' => jvalue { c: (t.CallNonvirtualCharMethodA)(e, obj, class, m, a) },
                b'S' => jvalue { s: (t.CallNonvirtualShortMethodA)(e, obj, class, m, a) },
                b'I' => jvalue { i: (t.CallNonvirtualIntMethodA)(e, obj, class, m, a) },
                b'J' => jvalue { j: (t.CallNonvirtualLongMethodA)(e, obj, class, m, a) },
                b'F' => jvalue { f: (t.CallNonvirtualFloatMethodA)(e, obj, class, m, a) },
                b'D' => jvalue { d: (t.CallNonvirtualDoubleMethodA)(e, obj, class, m, a) },
                _ => { (t.CallNonvirtualVoidMethodA)(e, obj, class, m, a); jvalue { j: 0 } }
            }
        }
    }
    /// The class of `bytes` in `loader`; null with an exception pending when the VM refuses it. The VM verifies the code.
    /// # Safety
    /// `loader` must be a live class loader.
    pub unsafe fn define_class(self, name: &str, loader: jobject, bytes: &[u8]) -> jclass {
        let n = cstr(name);
        // SAFETY: `self` is a live `JNIEnv*`, `n` is NUL-terminated and the VM copies `bytes`.
        unsafe { (self.fns().DefineClass)(self.0, n.as_ptr(), loader, bytes.as_ptr().cast(), bytes.len() as jsize) }
    }
    /// Makes `t` the pending exception, for a native that returns to Java.
    /// # Safety
    /// `t` must be a live `java.lang.Throwable`.
    pub unsafe fn throw(self, t: jthrowable) {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `t`.
        unsafe { (self.fns().Throw)(self.0, t) };
    }
    /// # Safety
    /// `o` must be a live object.
    pub unsafe fn object_class(self, o: jobject) -> jclass {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `o`.
        unsafe { (self.fns().GetObjectClass)(self.0, o) }
    }
    /// The id of a `java.lang.reflect.Method`.
    /// # Safety
    /// `method` must be a live `java.lang.reflect.Method`.
    pub unsafe fn id_of_reflected(self, method: jobject) -> jmethodID {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `method`.
        unsafe { (self.fns().FromReflectedMethod)(self.0, method) }
    }
    /// The `java.lang.reflect.Method` of an instance method.
    /// # Safety
    /// `m` must be an instance method of the live class `class`.
    pub unsafe fn to_reflected(self, class: jclass, m: jmethodID) -> jobject {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `class` and `m`.
        unsafe { (self.fns().ToReflectedMethod)(self.0, class, m, false) }
    }
    /// `CallStatic<kind>MethodA(class, m, args)`.
    /// # Safety
    /// `class` must be the live class for static method `m`. Its descriptor must match `args` and the return kind.
    pub unsafe fn call_static(self, kind: u8, class: jclass, m: jmethodID, args: &[jvalue]) -> jvalue {
        // SAFETY: `self` is a live `JNIEnv*`; caller guarantees `class`, `m`, `args`, and `kind` match the method descriptor.
        unsafe {
            call_a!(self.fns(), self.0, kind, class, m, args.as_ptr(), [CallStaticObjectMethodA, CallStaticBooleanMethodA, CallStaticByteMethodA, CallStaticCharMethodA, CallStaticShortMethodA, CallStaticIntMethodA, CallStaticLongMethodA, CallStaticFloatMethodA, CallStaticDoubleMethodA, CallStaticVoidMethodA])
        }
    }
    /// # Safety
    /// `class` must be live and `m` its constructor with a descriptor matching `args`.
    pub unsafe fn new_object(self, class: jclass, m: jmethodID, args: &[jvalue]) -> jobject {
        // SAFETY: `self` is a live `JNIEnv*`; caller guarantees `class`, constructor `m`, and `args` agree.
        unsafe { (self.fns().NewObjectA)(self.0, class, m, args.as_ptr()) }
    }
    /// `Get<kind>Field(obj, f)` / `GetStatic<kind>Field(class, f)`.
    /// # Safety
    /// `target` must be a live receiver or class matching `f`, its `kind` and staticness.
    pub unsafe fn get_field(self, kind: u8, target: jobject, f: jfieldID, is_static: bool) -> jvalue {
        // SAFETY: `self` is a live `JNIEnv*`; caller guarantees `target`, `f`, `kind`, and `is_static` agree.
        unsafe {
            let t = self.fns();
            if is_static {
                get_f!(t, self.0, kind, target, f, [GetStaticObjectField, GetStaticBooleanField, GetStaticByteField, GetStaticCharField, GetStaticShortField, GetStaticIntField, GetStaticLongField, GetStaticFloatField, GetStaticDoubleField])
            } else {
                get_f!(t, self.0, kind, target, f, [GetObjectField, GetBooleanField, GetByteField, GetCharField, GetShortField, GetIntField, GetLongField, GetFloatField, GetDoubleField])
            }
        }
    }
    /// # Safety
    /// `target` must be a live receiver or class matching `f`, its `kind` and staticness. `v` must match the field type.
    pub unsafe fn set_field(self, kind: u8, target: jobject, f: jfieldID, is_static: bool, v: jvalue) {
        // SAFETY: `self` is a live `JNIEnv*`; caller guarantees `target`, `f`, `kind`, `is_static`, and active `v` member agree.
        unsafe {
            let t = self.fns();
            if is_static {
                set_f!(t, self.0, kind, target, f, v, [SetStaticObjectField, SetStaticBooleanField, SetStaticByteField, SetStaticCharField, SetStaticShortField, SetStaticIntField, SetStaticLongField, SetStaticFloatField, SetStaticDoubleField])
            } else {
                set_f!(t, self.0, kind, target, f, v, [SetObjectField, SetBooleanField, SetByteField, SetCharField, SetShortField, SetIntField, SetLongField, SetFloatField, SetDoubleField])
            }
        }
    }
    pub fn new_string(self, units: &[u16]) -> jstring {
        // SAFETY: `self` is a live `JNIEnv*` and `units` is a valid UTF-16 slice.
        unsafe { (self.fns().NewString)(self.0, units.as_ptr(), units.len() as jsize) }
    }
    /// Up to `max` UTF-16 code units from the start of Java string `s`.
    /// # Safety
    /// `s` must be a live Java string.
    pub unsafe fn string_units_bounded(self, s: jstring, max: usize) -> Vec<u16> {
        // SAFETY: `self` is a live `JNIEnv*`, `s` is a live `jstring`, and `out` has capacity for `n <= len` UTF-16 units.
        unsafe {
            let n = ((self.fns().GetStringLength)(self.0, s).max(0) as usize).min(max);
            let mut out = vec![0u16; n];
            (self.fns().GetStringRegion)(self.0, s, 0, n as jsize, out.as_mut_ptr());
            out
        }
    }
    /// # Safety
    /// `s` must be a live Java string.
    pub unsafe fn string_units(self, s: jstring) -> Vec<u16> {
        // SAFETY: caller guarantees `s` is a live `jstring`.
        unsafe { self.string_units_bounded(s, usize::MAX) }
    }
    /// # Safety
    /// `a` must be a live Java array.
    pub unsafe fn array_len(self, a: jarray) -> usize {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `a` is a live Java array.
        unsafe { (self.fns().GetArrayLength)(self.0, a).max(0) as usize }
    }
    /// # Safety
    /// `class` must be a live reference to the element class.
    pub unsafe fn new_object_array(self, len: usize, class: jclass) -> jobjectArray {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `class` is a live `jclass`.
        unsafe { (self.fns().NewObjectArray)(self.0, len as jsize, class, std::ptr::null_mut()) }
    }
    /// # Safety
    /// `a` must be a live Java object array.
    pub unsafe fn array_get(self, a: jobjectArray, i: usize) -> jobject {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `a` is a live `jobjectArray`.
        unsafe { (self.fns().GetObjectArrayElement)(self.0, a, i as jsize) }
    }
    /// # Safety
    /// `a` must be a live Java object array and `v` a live reference or null.
    pub unsafe fn array_set(self, a: jobjectArray, i: usize, v: jobject) {
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `a` and `v` are valid references.
        unsafe { (self.fns().SetObjectArrayElement)(self.0, a, i as jsize, v) }
    }
    pub fn new_prim_array(self, kind: u8, len: usize) -> jarray {
        // SAFETY: `self` is a live `JNIEnv*`.
        unsafe { prim_op!(self.fns(), kind, [NewBooleanArray, NewByteArray, NewCharArray, NewShortArray, NewIntArray, NewLongArray, NewFloatArray, NewDoubleArray], (self.0, len as jsize)) }
    }
    /// `Get<P>ArrayRegion` into `out`, whose element width is P's (`len` elements).
    /// # Safety
    /// `a` must be a live array of `kind` with at least `len` elements. `out` must be aligned and writable for `len` such elements.
    pub unsafe fn prim_region_get(self, kind: u8, a: jarray, len: usize, out: *mut c_void) {
        // SAFETY: `self` is a live `JNIEnv*`; caller guarantees `a` is a `kind` array of at least `len` elements and `out` is writable and aligned.
        unsafe { prim_op!(self.fns(), kind, [GetBooleanArrayRegion, GetByteArrayRegion, GetCharArrayRegion, GetShortArrayRegion, GetIntArrayRegion, GetLongArrayRegion, GetFloatArrayRegion, GetDoubleArrayRegion], (self.0, a, 0, len as jsize, out.cast())) }
    }
    /// # Safety
    /// `a` must be a live array of `kind` with at least `len` elements. `data` must be aligned and readable for `len` such elements.
    pub unsafe fn prim_region_set(self, kind: u8, a: jarray, len: usize, data: *const c_void) {
        // SAFETY: `self` is a live `JNIEnv*`; caller guarantees `a` is a `kind` array of at least `len` elements and `data` is readable and aligned.
        unsafe { prim_op!(self.fns(), kind, [SetBooleanArrayRegion, SetByteArrayRegion, SetCharArrayRegion, SetShortArrayRegion, SetIntArrayRegion, SetLongArrayRegion, SetFloatArrayRegion, SetDoubleArrayRegion], (self.0, a, 0, len as jsize, data.cast())) }
    }
    /// # Safety
    /// `class` must be live. Names and descriptors must be valid C strings and functions must have the declared JNI ABI.
    pub unsafe fn register_natives(self, class: jclass, methods: &[JNINativeMethod]) -> bool {
        // SAFETY: `self` is a live `JNIEnv*`; caller guarantees `class` and `methods` satisfy `RegisterNatives`.
        unsafe { (self.fns().RegisterNatives)(self.0, class, methods.as_ptr(), methods.len() as jint) == JNI_OK }
    }
    /// The memory of a direct `java.nio.ByteBuffer`; None for null or any non-direct buffer.
    /// # Safety
    /// `buffer` must be null or a live `ByteBuffer` whose memory nobody frees or writes while the slice is used.
    pub unsafe fn direct_buffer<'a>(self, buffer: jobject) -> Option<&'a [u8]> {
        if buffer.is_null() {
            return None;
        }
        // SAFETY: `self` is a live `JNIEnv*` and caller guarantees `buffer` is a live `ByteBuffer` whose memory stays valid for `'a`.
        unsafe {
            let data = (self.fns().GetDirectBufferAddress)(self.0, buffer).cast::<u8>();
            let len = (self.fns().GetDirectBufferCapacity)(self.0, buffer);
            (!data.is_null() && len >= 0).then(|| std::slice::from_raw_parts(data, len as usize))
        }
    }
}

/// A `JavaVM*`.
#[derive(Clone, Copy)]
pub struct Vm(*mut JavaVM);
// SAFETY: a `JavaVM` is process-wide and its invoke interface is thread-safe (`jni.h`).
unsafe impl Send for Vm {}
unsafe impl Sync for Vm {}

impl Vm {
    /// # Safety
    /// `vm` is a live `JavaVM*` for as long as the `Vm` is used.
    pub unsafe fn from_raw(vm: *mut JavaVM) -> Vm {
        Vm(vm)
    }
    pub fn raw(self) -> *mut JavaVM {
        self.0
    }
    unsafe fn fns(&self) -> &jni_sys::JNIInvokeInterface__1_2 {
        // SAFETY: `Vm::from_raw` guarantees a live JNI 1.2+ `JavaVM*` for the lifetime of `self`.
        unsafe { &(**self.0).v1_2 }
    }
    /// The calling thread's env, or None when it is not attached.
    pub fn get_env(self) -> Option<Env> {
        let mut env: *mut c_void = std::ptr::null_mut();
        // SAFETY: `self` is a live `JavaVM*` and `env` is a valid out-pointer.
        let rc = unsafe { (self.fns().GetEnv)(self.0, &mut env, JNI_VERSION_1_6) };
        (rc == JNI_OK && !env.is_null()).then(|| Env(env.cast()))
    }
    pub fn attach(self) -> Option<Env> {
        let mut env: *mut c_void = std::ptr::null_mut();
        // SAFETY: `self` is a live `JavaVM*` and `env` is a valid out-pointer.
        let rc = unsafe { (self.fns().AttachCurrentThread)(self.0, &mut env, std::ptr::null_mut()) };
        (rc == JNI_OK && !env.is_null()).then(|| Env(env.cast()))
    }
    pub fn detach(self) {
        // SAFETY: `self` is a live `JavaVM*`; called on a thread attached to it.
        unsafe { (self.fns().DetachCurrentThread)(self.0) };
    }
    /// Runs `f` with the calling thread's `Env`, attaching and detaching around `f` when the thread was not attached.
    pub fn with_env<R>(self, f: impl FnOnce(Env) -> R) -> Option<R> {
        if let Some(env) = self.get_env() {
            return Some(f(env));
        }
        let env = self.attach()?;
        struct Detach(Vm);
        impl Drop for Detach {
            fn drop(&mut self) {
                self.0.detach();
            }
        }
        let _detach = Detach(self);
        Some(f(env))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::jni::fake;

    #[test]
    fn ret_kind_maps_descriptors() {
        assert_eq!(ret_kind("(I)V"), b'V');
        assert_eq!(ret_kind("()[B"), b'L');
        assert_eq!(ret_kind("J"), b'J');
    }

    #[test]
    fn bounded_strings_clear_exception_and_scoped_attach() {
        let _g = fake::lock();
        fake::start(|_| {});
        fake::detach_current();
        // SAFETY: `fake::vm_ptr` is the fake's live `JavaVM*`.
        let vm = unsafe { Vm::from_raw(fake::vm_ptr()) };
        assert!(vm.get_env().is_none());
        let units = vm.with_env(|env| {
            assert!(env.find_class("no/such/Class").is_null());
            assert!(env.clear_exception() && !env.clear_exception());
            let s = env.new_string(&"abcdef".encode_utf16().collect::<Vec<_>>());
            // SAFETY: `s` was just created on `env`.
            unsafe { (env.string_units_bounded(s, 3), env.string_units_bounded(s, 99)) }
        }).unwrap();
        assert_eq!((String::from_utf16_lossy(&units.0).as_str(), String::from_utf16_lossy(&units.1).as_str()), ("abc", "abcdef"));
        assert!(vm.get_env().is_none());
        assert!(fake::as_java_thread(|| { vm.with_env(|_| ()).unwrap(); vm.get_env().is_some() }));
    }
}
