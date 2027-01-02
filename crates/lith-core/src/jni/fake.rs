//! A fake JavaVM / JNIEnv for host tests (`sys` and `lapis-host` Android unit tests, feature `jni-fake` or tests):
//! real `jni_sys::JNINativeInterface_` and `jni_sys::JNIInvokeInterface_` tables over a small object model written in
//! Rust — strings, classes with supertypes, instances with fields, primitive and object arrays, and throwables. Test
//! code registers methods as Rust closures. One fake per process at a time (`start` resets it); a test serializes on
//! [`lock`].
#![allow(clippy::missing_safety_doc)]
use crate::fake_support::{CallLog, Handles};
use super::sys::{
    jarray, jboolean, jbooleanArray, jbyte, jbyteArray, jchar, jcharArray, jclass, jdouble,
    jdoubleArray, jfieldID, jfloat, jfloatArray, jint, jintArray, jlong, jlongArray, jmethodID,
    jni_sys, jobject, jobjectArray, jshort, jshortArray, jsize, jstring, jthrowable, jvalue,
    JNIEnv, JNINativeMethod, JavaVM, JNI_EDETACHED, JNI_OK,
};
use parking_lot::{Mutex, MutexGuard};
use std::cell::Cell;
use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr};
use std::sync::Arc;

pub type Ref = usize;
/// A method body: (fake, this (0 for static), args) → result, or Err(throwable) to throw.
pub type Impl = Arc<dyn Fn(&mut Fake, Ref, &[jvalue]) -> Result<jvalue, Ref> + Send + Sync>;

#[derive(Debug, Clone, PartialEq)]
pub enum Obj {
    Str(Vec<u16>),
    Class(String),
    Inst { class: String, fields: HashMap<String, u64> },
    Prims(u8, Vec<u8>),
    Objs(String, Vec<Ref>),
    Throwable(String, String),
}

#[derive(Default)]
pub struct Fake {
    pub heap: Handles<Obj>,
    supers: HashMap<String, Vec<String>>,
    class_objs: HashMap<String, Ref>,
    methods: Handles<(String, String, String, bool)>,
    fields: Handles<(String, String, String, bool)>,
    impls: HashMap<(String, String, String), Impl>,
    statics: HashMap<(String, String), u64>,
    natives: HashMap<String, usize>,
    pending: Ref,
    pub globals: HashMap<Ref, i64>,
    pub attaches: usize,
    pub frames: i64,
    pub fail_push_frame: bool,
    pub calls: CallLog,
}

static STATE: Mutex<Option<Fake>> = Mutex::new(None);
static SERIAL: Mutex<()> = Mutex::new(());
thread_local! {
    static ATTACHED: Cell<bool> = const { Cell::new(false) };
}

/// Serializes tests that use the process-wide fake VM.
pub fn lock() -> MutexGuard<'static, ()> {
    SERIAL.lock()
}

fn st() -> MutexGuard<'static, Option<Fake>> {
    STATE.lock()
}

pub fn with<T>(f: impl FnOnce(&mut Fake) -> T) -> T {
    f(st().as_mut().expect("fake::start first"))
}

fn r<T>(o: *mut T) -> Ref {
    o as usize
}
fn p<T>(o: Ref) -> *mut T {
    o as *mut T
}
fn width(k: u8) -> usize {
    match k {
        b'Z' | b'B' => 1,
        b'C' | b'S' => 2,
        b'I' | b'F' => 4,
        _ => 8,
    }
}
fn param_count(desc: &str) -> usize {
    let b = desc.as_bytes();
    assert_eq!(b.first(), Some(&b'('), "bad descriptor {desc}");
    let (mut i, mut n) = (1, 0);
    while i < b.len() && b[i] != b')' {
        while b.get(i) == Some(&b'[') {
            i += 1;
        }
        if b.get(i) == Some(&b'L') {
            while i < b.len() && b[i] != b';' {
                i += 1;
            }
        }
        i += 1;
        n += 1;
    }
    n
}
fn bits(k: u8, v: jvalue) -> u64 {
    // SAFETY: `k` names the active member of `v`.
    unsafe {
        match k {
            b'Z' => v.z as u64, b'B' => v.b as u8 as u64, b'C' => v.c as u64, b'S' => v.s as u16 as u64,
            b'I' => v.i as u32 as u64, b'J' => v.j as u64, b'F' => v.f.to_bits() as u64, b'D' => v.d.to_bits(),
            _ => v.l as usize as u64,
        }
    }
}
fn from_bits(k: u8, b: u64) -> jvalue {
    match k {
        b'Z' => jvalue { z: b != 0 }, b'B' => jvalue { b: b as i8 }, b'C' => jvalue { c: b as u16 }, b'S' => jvalue { s: b as i16 },
        b'I' => jvalue { i: b as i32 }, b'J' => jvalue { j: b as i64 }, b'F' => jvalue { f: f32::from_bits(b as u32) }, b'D' => jvalue { d: f64::from_bits(b) },
        _ => jvalue { l: p(b as usize) },
    }
}

const BUILTIN: &[(&str, &[&str])] = &[
    ("java/lang/Object", &[]),
    ("java/lang/String", &["java/lang/CharSequence"]),
    ("java/lang/CharSequence", &[]),
    ("java/lang/Class", &[]),
    ("java/lang/ClassLoader", &[]),
    ("java/lang/Throwable", &[]),
    ("java/lang/Exception", &["java/lang/Throwable"]),
    ("java/lang/Error", &["java/lang/Throwable"]),
    ("java/lang/RuntimeException", &["java/lang/Exception"]),
    ("java/lang/NoClassDefFoundError", &["java/lang/Error"]),
    ("java/lang/NoSuchMethodError", &["java/lang/Error"]),
    ("java/lang/NoSuchFieldError", &["java/lang/Error"]),
];

impl Fake {
    pub fn alloc(&mut self, o: Obj) -> Ref {
        self.heap.insert(o)
    }
    pub fn obj(&self, o: Ref) -> &Obj {
        self.heap.get(o)
    }
    pub fn obj_mut(&mut self, o: Ref) -> &mut Obj {
        self.heap.get_mut(o)
    }
    pub fn str(&mut self, s: &str) -> Ref {
        self.alloc(Obj::Str(s.encode_utf16().collect()))
    }
    pub fn string_of(&self, o: Ref) -> String {
        match self.obj(o) {
            Obj::Str(u) => String::from_utf16_lossy(u),
            other => panic!("fake: not a string: {other:?}"),
        }
    }
    pub fn class(&mut self, name: &str, supers: &[&str]) {
        self.supers.insert(name.to_owned(), supers.iter().map(|s| s.to_string()).collect());
    }
    pub fn known(&self, name: &str) -> bool {
        self.supers.contains_key(name) || name.starts_with('[')
    }
    pub fn class_obj(&mut self, name: &str) -> Ref {
        if let Some(&c) = self.class_objs.get(name) {
            return c;
        }
        let c = self.alloc(Obj::Class(name.to_owned()));
        self.class_objs.insert(name.to_owned(), c);
        c
    }
    pub fn method(&mut self, class: &str, name: &str, desc: &str, f: impl Fn(&mut Fake, Ref, &[jvalue]) -> Result<jvalue, Ref> + Send + Sync + 'static) {
        self.impls.insert((class.to_owned(), name.to_owned(), desc.to_owned()), Arc::new(f));
    }
    pub fn set_static(&mut self, class: &str, name: &str, v: u64) {
        self.statics.insert((class.to_owned(), name.to_owned()), v);
    }
    pub fn get_static(&self, class: &str, name: &str) -> u64 {
        self.statics.get(&(class.to_owned(), name.to_owned())).copied().unwrap_or(0)
    }
    pub fn inst(&mut self, class: &str) -> Ref {
        self.alloc(Obj::Inst { class: class.to_owned(), fields: HashMap::new() })
    }
    pub fn field(&self, o: Ref, name: &str) -> u64 {
        match self.obj(o) {
            Obj::Inst { fields, .. } => fields.get(name).copied().unwrap_or(0),
            other => panic!("fake: no fields on {other:?}"),
        }
    }
    pub fn set_field(&mut self, o: Ref, name: &str, v: u64) {
        match self.obj_mut(o) {
            Obj::Inst { fields, .. } => {
                fields.insert(name.to_owned(), v);
            }
            other => panic!("fake: no fields on {other:?}"),
        }
    }
    pub fn throwable(&mut self, class: &str, message: &str) -> Ref {
        self.alloc(Obj::Throwable(class.to_owned(), message.to_owned()))
    }
    pub fn global_count(&self) -> i64 {
        self.globals.values().sum()
    }
    pub fn runtime_class(&self, o: Ref) -> String {
        match self.obj(o) {
            Obj::Str(_) => "java/lang/String".into(),
            Obj::Class(_) => "java/lang/Class".into(),
            Obj::Inst { class, .. } | Obj::Throwable(class, _) => class.clone(),
            Obj::Prims(k, _) => format!("[{}", *k as char),
            Obj::Objs(c, _) => format!("[L{c};"),
        }
    }
    fn chain(&self, class: &str) -> Vec<String> {
        let mut out = vec![class.to_owned()];
        let mut i = 0;
        while i < out.len() {
            for s in self.supers.get(&out[i]).cloned().unwrap_or_default() {
                if !out.contains(&s) {
                    out.push(s);
                }
            }
            i += 1;
        }
        out.push("java/lang/Object".into());
        out
    }
    pub fn is_instance(&self, o: Ref, class: &str) -> bool {
        o != 0 && self.chain(&self.runtime_class(o)).iter().any(|c| c == class)
    }
    fn throw(&mut self, class: &str, message: &str) -> Ref {
        let t = self.throwable(class, message);
        self.pending = t;
        0
    }
    fn find_impl(&self, classes: &[String], name: &str, desc: &str) -> Option<Impl> {
        classes.iter().find_map(|c| self.impls.get(&(c.clone(), name.to_owned(), desc.to_owned())).cloned())
    }
    fn resolvable(&self, class: &str, name: &str, desc: &str) -> bool {
        self.find_impl(&self.chain(class), name, desc).is_some()
    }
    fn native(&self, name: &str) -> usize {
        *self.natives.get(name).unwrap_or_else(|| panic!("fake: native {name} is not registered"))
    }
    fn dispatch(&mut self, mid: usize, this: Ref, cls: Ref, args: *const jvalue, is_new: bool) -> jvalue {
        let (class, name, desc, is_static) = self.methods.get(mid).clone();
        let n = param_count(&desc);
        let a: Vec<jvalue> = (0..n).map(|i| unsafe { *args.add(i) }).collect();
        self.calls.record(format!("{class}.{name}{desc}"));
        let mut classes = Vec::new();
        if this != 0 && !is_static && !is_new {
            classes.extend(self.chain(&self.runtime_class(this)));
        }
        classes.extend(self.chain(&class));
        let _ = cls;
        let f = self.find_impl(&classes, &name, &desc).unwrap_or_else(|| panic!("fake: no method {class}.{name}{desc}"));
        match f(self, this, &a) {
            Ok(v) => v,
            Err(t) => {
                self.pending = t;
                jvalue { j: 0 }
            }
        }
    }
}

fn cs(s: *const c_char) -> String {
    unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned()
}

// ---- the function tables ----------------------------------------------------------------------------------------------

unsafe extern "system" fn unimplemented_slot() -> ! {
    eprintln!("fake JNI: an unimplemented JNIEnv slot was called");
    std::process::abort();
}

unsafe extern "system" fn find_class(_: *mut JNIEnv, name: *const c_char) -> jclass {
    let n = cs(name);
    with(|f| if f.known(&n) { p(f.class_obj(&n)) } else { p(f.throw("java/lang/NoClassDefFoundError", &n)) })
}
unsafe extern "system" fn exception_occurred(_: *mut JNIEnv) -> jthrowable {
    with(|f| p(f.pending))
}
unsafe extern "system" fn exception_clear(_: *mut JNIEnv) {
    with(|f| f.pending = 0)
}
unsafe extern "system" fn exception_check(_: *mut JNIEnv) -> jboolean {
    with(|f| f.pending != 0)
}
unsafe extern "system" fn push_local_frame(_: *mut JNIEnv, _: jint) -> jint {
    with(|f| {
        if f.fail_push_frame {
            f.throw("java/lang/OutOfMemoryError", "PushLocalFrame");
            -1
        } else {
            f.frames += 1;
            JNI_OK
        }
    })
}
unsafe extern "system" fn pop_local_frame(_: *mut JNIEnv, _: jobject) -> jobject {
    with(|f| f.frames -= 1);
    std::ptr::null_mut()
}
unsafe extern "system" fn new_global_ref(_: *mut JNIEnv, o: jobject) -> jobject {
    with(|f| *f.globals.entry(r(o)).or_default() += 1);
    o
}
unsafe extern "system" fn delete_global_ref(_: *mut JNIEnv, o: jobject) {
    with(|f| {
        let c = f.globals.entry(r(o)).or_default();
        *c -= 1;
        assert!(*c >= 0, "fake: DeleteGlobalRef of a ref that is not global");
        if *c == 0 {
            f.globals.remove(&r(o));
        }
    })
}
unsafe extern "system" fn delete_local_ref(_: *mut JNIEnv, _: jobject) {}
unsafe extern "system" fn is_same_object(_: *mut JNIEnv, a: jobject, b: jobject) -> jboolean {
    a == b
}
unsafe extern "system" fn is_instance_of(_: *mut JNIEnv, o: jobject, c: jclass) -> jboolean {
    with(|f| {
        let name = match f.obj(r(c)) {
            Obj::Class(n) => n.clone(),
            _ => panic!("fake: IsInstanceOf with a non-class"),
        };
        f.is_instance(r(o), &name)
    })
}
fn member_id<T>(c: jclass, name: *const c_char, desc: *const c_char, is_static: bool, field: bool) -> *mut T {
    let (n, d) = (cs(name), cs(desc));
    with(|f| {
        let class = match f.obj(r(c)) {
            Obj::Class(n) => n.clone(),
            _ => panic!("fake: a member id of a non-class"),
        };
        if field {
            let ok = !is_static || f.statics.contains_key(&(class.clone(), n.clone()));
            if !ok {
                return p(f.throw("java/lang/NoSuchFieldError", &n));
            }
            p(f.fields.insert((class, n, d, is_static)))
        } else {
            if !f.resolvable(&class, &n, &d) {
                return p(f.throw("java/lang/NoSuchMethodError", &format!("{class}.{n}{d}")));
            }
            p(f.methods.insert((class, n, d, is_static)))
        }
    })
}
unsafe extern "system" fn get_method_id(_: *mut JNIEnv, c: jclass, n: *const c_char, d: *const c_char) -> jmethodID {
    member_id(c, n, d, false, false)
}
unsafe extern "system" fn get_static_method_id(_: *mut JNIEnv, c: jclass, n: *const c_char, d: *const c_char) -> jmethodID {
    member_id(c, n, d, true, false)
}
unsafe extern "system" fn get_field_id(_: *mut JNIEnv, c: jclass, n: *const c_char, d: *const c_char) -> jfieldID {
    member_id(c, n, d, false, true)
}
unsafe extern "system" fn get_static_field_id(_: *mut JNIEnv, c: jclass, n: *const c_char, d: *const c_char) -> jfieldID {
    member_id(c, n, d, true, true)
}
unsafe extern "system" fn new_object_a(_: *mut JNIEnv, c: jclass, m: jmethodID, args: *const jvalue) -> jobject {
    with(|f| {
        let v = f.dispatch(r(m), 0, r(c), args, true);
        unsafe { v.l }
    })
}

// Assign each typed entry directly to its `JNINativeInterface__1_6` field so a mismatched JNI signature fails to compile.
fn install_typed(t: &mut jni_sys::JNINativeInterface__1_6) {
    macro_rules! calls { ($ty:ty, $m:ident, $k:literal, $call:ident, $scall:ident, $get:ident, $sget:ident, $set:ident, $sset:ident) => {{
        unsafe extern "system" fn call(_: *mut JNIEnv, o: jobject, m: jmethodID, args: *const jvalue) -> $ty {
            with(|f| { let v = f.dispatch(r(m), r(o), 0, args, false); unsafe { v.$m } })
        }
        unsafe extern "system" fn scall(_: *mut JNIEnv, c: jclass, m: jmethodID, args: *const jvalue) -> $ty {
            with(|f| { let v = f.dispatch(r(m), 0, r(c), args, false); unsafe { v.$m } })
        }
        unsafe extern "system" fn get(_: *mut JNIEnv, o: jobject, fid: jfieldID) -> $ty {
            with(|f| { let name = f.fields.get(r(fid)).1.clone(); let v = from_bits($k, f.field(r(o), &name)); unsafe { v.$m } })
        }
        unsafe extern "system" fn sget(_: *mut JNIEnv, _c: jclass, fid: jfieldID) -> $ty {
            with(|f| { let (class, name, _, _) = f.fields.get(r(fid)).clone(); let v = from_bits($k, f.get_static(&class, &name)); unsafe { v.$m } })
        }
        unsafe extern "system" fn set(_: *mut JNIEnv, o: jobject, fid: jfieldID, x: $ty) {
            with(|f| { let name = f.fields.get(r(fid)).1.clone(); f.set_field(r(o), &name, bits($k, jvalue { $m: x })) })
        }
        unsafe extern "system" fn sset(_: *mut JNIEnv, _c: jclass, fid: jfieldID, x: $ty) {
            with(|f| { let (class, name, _, _) = f.fields.get(r(fid)).clone(); f.set_static(&class, &name, bits($k, jvalue { $m: x })) })
        }
        (t.$call, t.$scall, t.$get, t.$sget, t.$set, t.$sset) = (call, scall, get, sget, set, sset);
    }}; }
    macro_rules! primitive { ($ty:ty, $arr:ty, $m:ident, $k:literal, $call:ident, $scall:ident, $get:ident, $sget:ident, $set:ident, $sset:ident, $new:ident, $rget:ident, $rset:ident) => {{
        calls!($ty, $m, $k, $call, $scall, $get, $sget, $set, $sset);
        unsafe extern "system" fn new(_: *mut JNIEnv, n: jsize) -> $arr {
            with(|f| p(f.alloc(Obj::Prims($k, vec![0; n as usize * width($k)]))))
        }
        unsafe extern "system" fn rget(_: *mut JNIEnv, a: $arr, start: jsize, n: jsize, out: *mut $ty) {
            let w = width($k);
            with(|f| match f.obj(r(a)) {
                // SAFETY: `Get<P>ArrayRegion` contract provides room for `n` elements at `out`.
                Obj::Prims(_, b) => unsafe { std::ptr::copy_nonoverlapping(b[start as usize * w..].as_ptr(), out.cast::<u8>(), n as usize * w) },
                other => panic!("fake: Get<P>ArrayRegion of {other:?}"),
            })
        }
        unsafe extern "system" fn rset(_: *mut JNIEnv, a: $arr, start: jsize, n: jsize, data: *const $ty) {
            let w = width($k);
            with(|f| match f.obj_mut(r(a)) {
                // SAFETY: `Set<P>ArrayRegion` contract provides `n` elements at `data`.
                Obj::Prims(_, b) => unsafe { std::ptr::copy_nonoverlapping(data.cast::<u8>(), b[start as usize * w..].as_mut_ptr(), n as usize * w) },
                other => panic!("fake: Set<P>ArrayRegion of {other:?}"),
            })
        }
        (t.$new, t.$rget, t.$rset) = (new, rget, rset);
    }}; }
    calls!(jobject, l, b'L', CallObjectMethodA, CallStaticObjectMethodA, GetObjectField, GetStaticObjectField, SetObjectField, SetStaticObjectField);
    primitive!(jboolean, jbooleanArray, z, b'Z', CallBooleanMethodA, CallStaticBooleanMethodA, GetBooleanField, GetStaticBooleanField, SetBooleanField, SetStaticBooleanField, NewBooleanArray, GetBooleanArrayRegion, SetBooleanArrayRegion);
    primitive!(jbyte, jbyteArray, b, b'B', CallByteMethodA, CallStaticByteMethodA, GetByteField, GetStaticByteField, SetByteField, SetStaticByteField, NewByteArray, GetByteArrayRegion, SetByteArrayRegion);
    primitive!(jchar, jcharArray, c, b'C', CallCharMethodA, CallStaticCharMethodA, GetCharField, GetStaticCharField, SetCharField, SetStaticCharField, NewCharArray, GetCharArrayRegion, SetCharArrayRegion);
    primitive!(jshort, jshortArray, s, b'S', CallShortMethodA, CallStaticShortMethodA, GetShortField, GetStaticShortField, SetShortField, SetStaticShortField, NewShortArray, GetShortArrayRegion, SetShortArrayRegion);
    primitive!(jint, jintArray, i, b'I', CallIntMethodA, CallStaticIntMethodA, GetIntField, GetStaticIntField, SetIntField, SetStaticIntField, NewIntArray, GetIntArrayRegion, SetIntArrayRegion);
    primitive!(jlong, jlongArray, j, b'J', CallLongMethodA, CallStaticLongMethodA, GetLongField, GetStaticLongField, SetLongField, SetStaticLongField, NewLongArray, GetLongArrayRegion, SetLongArrayRegion);
    primitive!(jfloat, jfloatArray, f, b'F', CallFloatMethodA, CallStaticFloatMethodA, GetFloatField, GetStaticFloatField, SetFloatField, SetStaticFloatField, NewFloatArray, GetFloatArrayRegion, SetFloatArrayRegion);
    primitive!(jdouble, jdoubleArray, d, b'D', CallDoubleMethodA, CallStaticDoubleMethodA, GetDoubleField, GetStaticDoubleField, SetDoubleField, SetStaticDoubleField, NewDoubleArray, GetDoubleArrayRegion, SetDoubleArrayRegion);
}

unsafe extern "system" fn call_void(_: *mut JNIEnv, o: jobject, m: jmethodID, args: *const jvalue) {
    with(|f| f.dispatch(r(m), r(o), 0, args, false));
}
unsafe extern "system" fn call_static_void(_: *mut JNIEnv, c: jclass, m: jmethodID, args: *const jvalue) {
    with(|f| f.dispatch(r(m), 0, r(c), args, false));
}
unsafe extern "system" fn new_string(_: *mut JNIEnv, u: *const jchar, n: jsize) -> jstring {
    // SAFETY: `NewString` contract provides `n` UTF-16 code units at `u`.
    let units = unsafe { std::slice::from_raw_parts(u, n as usize) }.to_vec();
    with(|f| p(f.alloc(Obj::Str(units))))
}
unsafe extern "system" fn get_string_length(_: *mut JNIEnv, s: jstring) -> jsize {
    with(|f| match f.obj(r(s)) {
        Obj::Str(u) => u.len() as jsize,
        other => panic!("fake: GetStringLength of {other:?}"),
    })
}
unsafe extern "system" fn get_string_region(_: *mut JNIEnv, s: jstring, start: jsize, n: jsize, out: *mut jchar) {
    with(|f| match f.obj(r(s)) {
        // SAFETY: `GetStringRegion` contract provides room for `n` UTF-16 code units at `out`.
        Obj::Str(u) => unsafe { std::ptr::copy_nonoverlapping(u[start as usize..].as_ptr(), out, n as usize) },
        other => panic!("fake: GetStringRegion of {other:?}"),
    })
}
unsafe extern "system" fn get_array_length(_: *mut JNIEnv, a: jarray) -> jsize {
    with(|f| match f.obj(r(a)) {
        Obj::Prims(k, b) => (b.len() / width(*k)) as jsize,
        Obj::Objs(_, v) => v.len() as jsize,
        other => panic!("fake: GetArrayLength of {other:?}"),
    })
}
unsafe extern "system" fn new_object_array(_: *mut JNIEnv, n: jsize, c: jclass, init: jobject) -> jobjectArray {
    with(|f| {
        let class = match f.obj(r(c)) {
            Obj::Class(n) => n.clone(),
            _ => panic!("fake: NewObjectArray of a non-class"),
        };
        p(f.alloc(Obj::Objs(class, vec![r(init); n as usize])))
    })
}
unsafe extern "system" fn get_object_array_element(_: *mut JNIEnv, a: jobjectArray, i: jsize) -> jobject {
    with(|f| match f.obj(r(a)) {
        Obj::Objs(_, v) => p(v[i as usize]),
        other => panic!("fake: GetObjectArrayElement of {other:?}"),
    })
}
unsafe extern "system" fn set_object_array_element(_: *mut JNIEnv, a: jobjectArray, i: jsize, x: jobject) {
    with(|f| match f.obj_mut(r(a)) {
        Obj::Objs(_, v) => v[i as usize] = r(x),
        other => panic!("fake: SetObjectArrayElement of {other:?}"),
    })
}
unsafe extern "system" fn register_natives(_: *mut JNIEnv, c: jclass, methods: *const JNINativeMethod, n: jint) -> jint {
    with(|f| {
        let class = match f.obj(r(c)) {
            Obj::Class(n) => n.clone(),
            _ => panic!("fake: RegisterNatives on a non-class"),
        };
        for i in 0..n as usize {
            // SAFETY: `RegisterNatives` contract provides `n` `JNINativeMethod` entries.
            let m = unsafe { &*methods.add(i) };
            f.natives.insert(format!("{class}.{}{}", cs(m.name), cs(m.signature)), m.fnPtr as usize);
        }
    });
    JNI_OK
}

unsafe extern "system" fn vm_destroy(_: *mut JavaVM) -> jint {
    unimplemented_slot()
}
unsafe extern "system" fn vm_get_env(_: *mut JavaVM, env: *mut *mut c_void, _: jint) -> jint {
    if ATTACHED.with(Cell::get) {
        // SAFETY: `GetEnv` contract provides a valid out-pointer `env`.
        unsafe { *env = env_ptr().cast() };
        JNI_OK
    } else {
        JNI_EDETACHED
    }
}
unsafe extern "system" fn vm_attach(_: *mut JavaVM, env: *mut *mut c_void, _: *mut c_void) -> jint {
    ATTACHED.with(|a| a.set(true));
    with(|f| f.attaches += 1);
    // SAFETY: `AttachCurrentThread` contract provides a valid out-pointer `env`.
    unsafe { *env = env_ptr().cast() };
    JNI_OK
}
unsafe extern "system" fn vm_detach(_: *mut JavaVM) -> jint {
    ATTACHED.with(|a| a.set(false));
    JNI_OK
}

struct Tables {
    env: JNIEnv,
    vm: JavaVM,
}
// SAFETY: the tables are immutable after construction and hold only function pointers.
unsafe impl Send for Tables {}
unsafe impl Sync for Tables {}

static TABLES: std::sync::OnceLock<Tables> = std::sync::OnceLock::new();

fn tables() -> &'static Tables {
    TABLES.get_or_init(|| {
        const ENV_SLOTS: usize = std::mem::size_of::<jni_sys::JNINativeInterface__1_6>() / std::mem::size_of::<usize>();
        let mut raw_env = [unimplemented_slot as *const (); ENV_SLOTS];
        raw_env[..4].fill(std::ptr::null());
        // SAFETY: `JNINativeInterface__1_6` is `#[repr(C)]` of 4 reserved `*mut c_void` pointers (zeroed above) and 229 non-null function pointers.
        let mut t: jni_sys::JNINativeInterface__1_6 = unsafe { std::mem::transmute(raw_env) };
        (t.FindClass, t.ExceptionOccurred, t.ExceptionClear, t.ExceptionCheck) = (find_class, exception_occurred, exception_clear, exception_check);
        (t.PushLocalFrame, t.PopLocalFrame, t.NewGlobalRef, t.DeleteGlobalRef, t.DeleteLocalRef) = (push_local_frame, pop_local_frame, new_global_ref, delete_global_ref, delete_local_ref);
        (t.IsSameObject, t.IsInstanceOf, t.NewObjectA) = (is_same_object, is_instance_of, new_object_a);
        (t.GetMethodID, t.GetStaticMethodID, t.GetFieldID, t.GetStaticFieldID) = (get_method_id, get_static_method_id, get_field_id, get_static_field_id);
        install_typed(&mut t);
        (t.CallVoidMethodA, t.CallStaticVoidMethodA) = (call_void, call_static_void);
        (t.NewString, t.GetStringLength, t.GetStringRegion) = (new_string, get_string_length, get_string_region);
        (t.GetArrayLength, t.NewObjectArray, t.GetObjectArrayElement, t.SetObjectArrayElement) = (get_array_length, new_object_array, get_object_array_element, set_object_array_element);
        t.RegisterNatives = register_natives;
        const VM_SLOTS: usize = std::mem::size_of::<jni_sys::JNIInvokeInterface__1_2>() / std::mem::size_of::<usize>();
        let mut raw_vm = [unimplemented_slot as *const (); VM_SLOTS];
        raw_vm[..3].fill(std::ptr::null());
        // SAFETY: `JNIInvokeInterface__1_2` is `#[repr(C)]` of 3 reserved `*mut c_void` pointers (zeroed above) and 4 non-null function pointers.
        let mut vm_t: jni_sys::JNIInvokeInterface__1_2 = unsafe { std::mem::transmute(raw_vm) };
        (vm_t.DestroyJavaVM, vm_t.AttachCurrentThread, vm_t.DetachCurrentThread, vm_t.GetEnv) = (vm_destroy, vm_attach, vm_detach, vm_get_env);
        let env: JNIEnv = Box::leak(Box::new(jni_sys::JNINativeInterface_ { v1_6: t }));
        let vm: JavaVM = Box::leak(Box::new(jni_sys::JNIInvokeInterface_ { v1_2: vm_t }));
        Tables { env, vm }
    })
}

/// The fake `JNIEnv*` (a pointer to the `JNIEnv` table pointer, as `jni.h` defines it).
pub fn env_ptr() -> *mut JNIEnv {
    (&tables().env as *const JNIEnv).cast_mut()
}
pub fn vm_ptr() -> *mut JavaVM {
    (&tables().vm as *const JavaVM).cast_mut()
}

/// Resets the fake (builtin classes) and lets `setup` add the test's classes and methods.
pub fn start(setup: impl FnOnce(&mut Fake)) {
    let mut f = Fake::default();
    for (c, s) in BUILTIN {
        f.class(c, s);
    }
    setup(&mut f);
    *st() = Some(f);
    ATTACHED.with(|a| a.set(false));
}

/// The function pointer RegisterNatives stored for `class.nameSignature` (e.g. `lith/lapis/X.nativeY(I)V`), so a test can
/// make the call the Java side would.
pub fn native_fn(name: &str) -> usize {
    with(|f| f.native(name))
}

/// Runs `g` as a Java thread of the fake VM would (attached), as the registered natives are called.
pub fn as_java_thread<T>(g: impl FnOnce() -> T) -> T {
    let was = ATTACHED.with(|a| a.replace(true));
    let v = g();
    ATTACHED.with(|a| a.set(was));
    v
}

/// Releases the calling thread's attachment flag (a fresh test thread starts detached).
pub fn detach_current() {
    ATTACHED.with(|a| a.set(false));
}
