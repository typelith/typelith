//! A fake JavaVM / JNIEnv for host tests of the bridge (feature `jni-fake` or lith-core's tests): real
//! `jni_sys::JNINativeInterface_` and `jni_sys::JNIInvokeInterface_` tables over a small object model written in Rust —
//! strings, classes with
//! supertypes, instances with fields, boxes, primitive and object arrays, ArrayList / HashSet / HashMap, enums, throwables,
//! `java.lang.reflect.Proxy` objects of the firmware, `android.os.Handler` on a queued "main Looper", and Kotlin's
//! `COROUTINE_SUSPENDED` / `Result$Failure`. Test code registers methods as Rust closures. One fake per process at a time
//! (`start` resets it); a test serializes on [`lock`].
#![allow(clippy::missing_safety_doc)]
use crate::fake_support::{CallLog, Handles};
use super::sys::{
    jarray, jboolean, jbooleanArray, jbyte, jbyteArray, jchar, jcharArray, jclass, jdouble,
    jdoubleArray, jfieldID, jfloat, jfloatArray, jint, jintArray, jlong, jlongArray, jmethodID,
    jni_sys, jobject, jobjectArray, jshort, jshortArray, jsize, jstring, jthrowable, jvalue,
    JNIEnv, JNINativeMethod, JavaVM, JNI_EDETACHED, JNI_OK,
};
use std::cell::Cell;
use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr};
use parking_lot::{Mutex, MutexGuard};
use std::sync::Arc;

pub type Ref = usize;
/// A method body: (fake, this (0 for static), args) → result, or Err(throwable) to throw.
pub type Impl = Arc<dyn Fn(&mut Fake, Ref, &[jvalue]) -> Result<jvalue, Ref> + Send + Sync>;

#[derive(Debug, Clone, PartialEq)]
pub enum Obj {
    Str(Vec<u16>),
    Class(String),
    Inst { class: String, fields: HashMap<String, u64> },
    Box(u8, u64),
    Prims(u8, Vec<u8>),
    Objs(String, Vec<Ref>),
    List(String, Vec<Ref>),
    Map(Vec<(Ref, Ref)>),
    Entry(Ref, Ref),
    Throwable(String, String),
    Proxy { kind: i32, id: i64, iface: String, method: String },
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
    pub main_queue: Vec<Ref>,
    pub attaches: usize,
    pub frames: i64,
    pub fail_push_frame: bool,
    pub calls: CallLog,
    /// The listeners the firmware was told nobody hears any more.
    pub unheard: Vec<i64>,
}

static STATE: Mutex<Option<Fake>> = Mutex::new(None);
static SERIAL: Mutex<()> = Mutex::new(());
thread_local! {
    static ATTACHED: Cell<bool> = const { Cell::new(false) };
}

/// Serializes tests that use the (process-wide) fake and bridge.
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
fn jv(o: Ref) -> jvalue {
    jvalue { l: p(o) }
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
    ("java/lang/Enum", &[]),
    ("java/lang/Boolean", &[]),
    ("java/lang/Byte", &["java/lang/Number"]),
    ("java/lang/Character", &[]),
    ("java/lang/Short", &["java/lang/Number"]),
    ("java/lang/Integer", &["java/lang/Number"]),
    ("java/lang/Long", &["java/lang/Number"]),
    ("java/lang/Float", &["java/lang/Number"]),
    ("java/lang/Double", &["java/lang/Number"]),
    ("java/lang/Number", &[]),
    ("java/lang/Runnable", &[]),
    ("java/lang/Throwable", &[]),
    ("java/lang/Exception", &["java/lang/Throwable"]),
    ("java/lang/Error", &["java/lang/Throwable"]),
    ("java/lang/RuntimeException", &["java/lang/Exception"]),
    ("java/lang/SecurityException", &["java/lang/RuntimeException"]),
    ("java/lang/IllegalStateException", &["java/lang/RuntimeException"]),
    ("java/lang/ClassNotFoundException", &["java/lang/Exception"]),
    ("java/lang/NoClassDefFoundError", &["java/lang/Error"]),
    ("java/lang/NoSuchMethodError", &["java/lang/Error"]),
    ("java/lang/NoSuchFieldError", &["java/lang/Error"]),
    ("java/util/Collection", &[]),
    ("java/util/List", &["java/util/Collection"]),
    ("java/util/Set", &["java/util/Collection"]),
    ("java/util/ArrayList", &["java/util/List"]),
    ("java/util/HashSet", &["java/util/Set"]),
    ("java/util/LinkedHashSet", &["java/util/Set"]),
    ("java/util/Map", &[]),
    ("java/util/HashMap", &["java/util/Map"]),
    ("java/util/LinkedHashMap", &["java/util/Map"]),
    ("java/util/Map$Entry", &[]),
    ("android/os/Looper", &[]),
    ("android/os/Handler", &[]),
    ("lith/lapis/LithProxy", &[]),
    ("kotlin/Result$Failure", &[]),
    ("kotlin/coroutines/Continuation", &[]),
    ("kotlin/coroutines/intrinsics/CoroutineSingletons", &["java/lang/Enum"]),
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
    /// An enum class whose constants are static fields (ordinal in the `$ordinal` field).
    pub fn enum_class(&mut self, class: &str, cases: &[&str]) -> Vec<Ref> {
        self.class(class, &["java/lang/Enum"]);
        cases.iter().enumerate().map(|(i, c)| {
            let o = self.inst(class);
            self.set_field(o, "$ordinal", i as u64);
            let name = self.str(c);
            self.set_field(o, "$name", name as u64);
            self.set_static(class, c, o as u64);
            o
        }).collect()
    }
    pub fn throwable(&mut self, class: &str, message: &str) -> Ref {
        self.alloc(Obj::Throwable(class.to_owned(), message.to_owned()))
    }
    pub fn boxed(&mut self, k: u8, v: u64) -> Ref {
        self.alloc(Obj::Box(k, v))
    }
    pub fn list(&mut self, class: &str, items: Vec<Ref>) -> Ref {
        self.alloc(Obj::List(class.to_owned(), items))
    }
    pub fn global_count(&self) -> i64 {
        self.globals.values().sum()
    }
    pub fn runtime_class(&self, o: Ref) -> String {
        match self.obj(o) {
            Obj::Str(_) => "java/lang/String".into(),
            Obj::Class(_) => "java/lang/Class".into(),
            Obj::Inst { class, .. } | Obj::List(class, _) | Obj::Throwable(class, _) => class.clone(),
            Obj::Box(k, _) => super::bridge::box_class(*k).into(),
            Obj::Prims(k, _) => format!("[{}", *k as char),
            Obj::Objs(c, _) => format!("[L{c};"),
            Obj::Map(_) => "java/util/HashMap".into(),
            Obj::Entry(..) => "java/util/Map$Entry".into(),
            Obj::Proxy { iface, .. } => iface.clone(),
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
        let builtin = ["java/", "android/", "kotlin/", "lith/"].iter().any(|p| class.starts_with(p));
        builtin || self.find_impl(&self.chain(class), name, desc).is_some()
    }
    fn native(&self, name: &str) -> usize {
        *self.natives.get(name).unwrap_or_else(|| panic!("fake: native {name} is not registered"))
    }

    /// A builtin method; None when the fake does not know it.
    fn builtin(&mut self, class: &str, this: Ref, name: &str, desc: &str, a: &[jvalue]) -> Option<Result<jvalue, Ref>> {
        let obj = |i: usize| r(unsafe { a[i].l });
        let ok = |v: jvalue| Some(Ok(v));
        let class_name = |f: &Fake, o: Ref| match f.obj(o) {
            Obj::Class(n) => n.clone(),
            other => panic!("fake: not a class {other:?}"),
        };
        match (name, desc) {
            ("forName", "(Ljava/lang/String;ZLjava/lang/ClassLoader;)Ljava/lang/Class;") => {
                let n = self.string_of(obj(0)).replace('.', "/");
                if self.known(&n) || n.starts_with("java/") {
                    let c = self.class_obj(&n);
                    ok(jv(c))
                } else {
                    let t = self.throwable("java/lang/ClassNotFoundException", &n.replace('/', "."));
                    Some(Err(t))
                }
            }
            ("getClassLoader", _) => {
                let l = self.inst("java/lang/ClassLoader");
                ok(jv(l))
            }
            ("valueOf", _) => {
                let k = desc.as_bytes()[1];
                let b = self.boxed(k, bits(k, a[0]));
                ok(jv(b))
            }
            ("<init>", "()V") if class == "java/util/ArrayList" || class == "java/util/LinkedHashSet" => {
                let l = self.list(class, Vec::new());
                ok(jv(l))
            }
            ("<init>", "()V") if class == "java/util/LinkedHashMap" => ok(jv(self.alloc(Obj::Map(Vec::new())))),
            ("add", "(Ljava/lang/Object;)Z") => {
                let x = obj(0);
                if let Obj::List(_, items) = self.obj_mut(this) {
                    items.push(x);
                }
                ok(jvalue { z: true })
            }
            ("put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;") => {
                let (k, v) = (obj(0), obj(1));
                if let Obj::Map(e) = self.obj_mut(this) {
                    e.push((k, v));
                }
                ok(jv(0))
            }
            ("toArray", "()[Ljava/lang/Object;") => {
                let items = match self.obj(this) {
                    Obj::List(_, items) => items.clone(),
                    other => panic!("fake: toArray on {other:?}"),
                };
                ok(jv(self.alloc(Obj::Objs("java/lang/Object".into(), items))))
            }
            ("entrySet", "()Ljava/util/Set;") => {
                let entries = match self.obj(this) {
                    Obj::Map(e) => e.clone(),
                    other => panic!("fake: entrySet on {other:?}"),
                };
                let refs = entries.into_iter().map(|(k, v)| self.alloc(Obj::Entry(k, v))).collect();
                ok(jv(self.list("java/util/HashSet", refs)))
            }
            ("getKey", _) | ("getValue", _) => match self.obj(this) {
                Obj::Entry(k, v) => ok(jv(if name == "getKey" { *k } else { *v })),
                other => panic!("fake: {name} on {other:?}"),
            },
            ("name", "()Ljava/lang/String;") => ok(jv(self.field(this, "$name") as Ref)),
            ("ordinal", "()I") => ok(jvalue { i: self.field(this, "$ordinal") as i32 }),
            ("toString", "()Ljava/lang/String;") => {
                let s = match self.obj(this).clone() {
                    Obj::Str(_) => return ok(jv(this)),
                    Obj::Throwable(c, m) => format!("{}: {m}", c.replace('/', ".")),
                    Obj::Inst { class, fields } => match fields.get("$text") {
                        Some(&t) => self.string_of(t as Ref),
                        None => format!("{class}@{this}"),
                    },
                    other => format!("{other:?}"),
                };
                ok(jv(self.str(&s)))
            }
            (_, "()Z" | "()B" | "()C" | "()S" | "()I" | "()J" | "()F" | "()D") if name.ends_with("Value") => match self.obj(this) {
                Obj::Box(k, b) => ok(from_bits(*k, *b)),
                other => panic!("fake: {name} on {other:?}"),
            },
            ("getMainLooper", _) => ok(jv(self.inst("android/os/Looper"))),
            ("<init>", "(Landroid/os/Looper;)V") => ok(jv(self.inst("android/os/Handler"))),
            ("post", "(Ljava/lang/Runnable;)Z") => {
                self.main_queue.push(obj(0));
                ok(jvalue { z: true })
            }
            ("listener", _) => {
                let iface = class_name(self, obj(0));
                let method = self.string_of(obj(1));
                let id = unsafe { a[2].j };
                ok(jv(self.alloc(Obj::Proxy { kind: 0, id, iface, method })))
            }
            ("unheard", "(J)V") => {
                self.unheard.push(unsafe { a[0].j });
                ok(jvalue { j: 0 })
            }
            ("runnable", _) | ("continuation", _) => {
                let (kind, iface) = if name == "runnable" { (1, "java/lang/Runnable") } else { (2, "kotlin/coroutines/Continuation") };
                let id = unsafe { a[0].j };
                ok(jv(self.alloc(Obj::Proxy { kind, id, iface: iface.into(), method: String::new() })))
            }
            _ => None,
        }
    }

    fn dispatch(&mut self, mid: usize, this: Ref, cls: Ref, args: *const jvalue, is_new: bool) -> jvalue {
        let (class, name, desc, is_static) = self.methods.get(mid).clone();
        let n = super::table::param_count(&desc).expect("a method descriptor");
        // the caller passes a jvalue array of the descriptor's parameter count
        let a: Vec<jvalue> = (0..n).map(|i| unsafe { *args.add(i) }).collect();
        self.calls.record(format!("{class}.{name}{desc}"));
        let mut classes = Vec::new();
        if this != 0 && !is_static && !is_new {
            classes.extend(self.chain(&self.runtime_class(this)));
        }
        classes.extend(self.chain(&class));
        let _ = cls;
        let result = match self.find_impl(&classes, &name, &desc) {
            Some(f) => f(self, this, &a),
            None => match self.builtin(&class, this, &name, &desc, &a) {
                Some(r) => r,
                None => panic!("fake: no method {class}.{name}{desc}"),
            },
        };
        match result {
            Ok(v) => v,
            Err(t) => {
                self.pending = t;
                jvalue { j: 0 }
            }
        }
    }
}

fn cs(s: *const c_char) -> String {
    // JNI passes NUL-terminated modified UTF-8 (ASCII here)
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
            let ok = !is_static || f.statics.contains_key(&(class.clone(), n.clone())) || class.starts_with("kotlin/");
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
            with(|f| p(f.alloc(Obj::Prims($k, vec![0; n as usize * super::wire::width($k)]))))
        }
        unsafe extern "system" fn rget(_: *mut JNIEnv, a: $arr, start: jsize, n: jsize, out: *mut $ty) {
            let w = super::wire::width($k);
            with(|f| match f.obj(r(a)) {
                // SAFETY: `Get<P>ArrayRegion` contract provides room for `n` elements at `out`.
                Obj::Prims(_, b) => unsafe { std::ptr::copy_nonoverlapping(b[start as usize * w..].as_ptr(), out.cast::<u8>(), n as usize * w) },
                other => panic!("fake: Get<P>ArrayRegion of {other:?}"),
            })
        }
        unsafe extern "system" fn rset(_: *mut JNIEnv, a: $arr, start: jsize, n: jsize, data: *const $ty) {
            let w = super::wire::width($k);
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

/// Run once by the next `NewString`, with no lock of the fake held: what another thread does between the bridge taking a
/// receiver and calling it (a string argument is made in between).
pub static ON_NEW_STRING: Mutex<Option<Box<dyn FnOnce() + Send>>> = Mutex::new(None);

unsafe extern "system" fn new_string(_: *mut JNIEnv, u: *const jchar, n: jsize) -> jstring {
    let hook = ON_NEW_STRING.lock().take();
    if let Some(hook) = hook {
        hook();
    }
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
        Obj::Prims(k, b) => (b.len() / super::wire::width(*k)) as jsize,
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

/// Resets the fake (builtin classes, the Kotlin marker) and lets `setup` add the test's classes and methods; then installs
/// the bridge as JNI_OnLoad would.
pub fn start(setup: impl FnOnce(&mut Fake)) {
    let mut f = Fake::default();
    for (c, s) in BUILTIN {
        f.class(c, s);
    }
    let marker = f.inst("kotlin/coroutines/intrinsics/CoroutineSingletons");
    f.set_static("kotlin/coroutines/intrinsics/CoroutineSingletons", "COROUTINE_SUSPENDED", marker as u64);
    setup(&mut f);
    ATTACHED.with(|a| a.set(true));
    // the old bridge gives its references back to the VM they are of
    super::uninstall();
    *st() = Some(f);
    // the fake's own VM and env, as JNI_OnLoad receives them
    unsafe { super::install(vm_ptr(), env_ptr()) }.expect("install");
    ATTACHED.with(|a| a.set(false));
}

fn as_java<T>(g: impl FnOnce() -> T) -> T {
    let was = ATTACHED.with(|a| a.replace(true));
    let v = g();
    ATTACHED.with(|a| a.set(was));
    v
}

/// The Java side calls the listener proxy `proxy` with `args` (the handler's `nativeInvoke(id, Object[])`).
pub fn fire(proxy: Ref, args: &[Ref]) {
    let (id, fp, array, cls) = with(|f| {
        let id = match f.obj(proxy) {
            Obj::Proxy { kind: 0, id, .. } => *id,
            other => panic!("fake: fire on {other:?}"),
        };
        let a = f.alloc(Obj::Objs("java/lang/Object".into(), args.to_vec()));
        (id, f.native("lith/lapis/LithProxy.nativeInvoke(J[Ljava/lang/Object;)V"), a, f.class_obj("lith/lapis/LithProxy"))
    });
    // SAFETY: `LithProxy.nativeInvoke` was registered with signature `(J[Ljava/lang/Object;)V`.
    let func: extern "system" fn(*mut JNIEnv, jclass, jlong, jobjectArray) = unsafe { std::mem::transmute(fp) };
    as_java(|| func(env_ptr(), p(cls), id, p(array)));
}

/// Runs the Runnables posted to the main Looper (their `nativeRun(token)`); how many ran.
pub fn pump_main() -> usize {
    let mut ran = 0;
    loop {
        let next = with(|f| {
            if f.main_queue.is_empty() {
                return None;
            }
            let o = f.main_queue.remove(0);
            let id = match f.obj(o) {
                Obj::Proxy { kind: 1, id, .. } => *id,
                other => panic!("fake: a posted non-runnable {other:?}"),
            };
            Some((id, f.native("lith/lapis/LithProxy.nativeRun(J)V"), f.class_obj("lith/lapis/LithProxy")))
        });
        let Some((id, fp, cls)) = next else { return ran };
        // SAFETY: `LithProxy.nativeRun` was registered with signature `(J)V`.
        let func: extern "system" fn(*mut JNIEnv, jclass, jlong) = unsafe { std::mem::transmute(fp) };
        as_java(|| func(env_ptr(), p(cls), id));
        ran += 1;
    }
}

/// `Continuation.resumeWith(result)` on the continuation proxy `cont`.
pub fn resume(cont: Ref, result: Ref) {
    let (id, fp, cls) = with(|f| {
        let id = match f.obj(cont) {
            Obj::Proxy { kind: 2, id, .. } => *id,
            other => panic!("fake: resume on {other:?}"),
        };
        (id, f.native("lith/lapis/LithProxy.nativeResume(JLjava/lang/Object;)V"), f.class_obj("lith/lapis/LithProxy"))
    });
    // SAFETY: `LithProxy.nativeResume` was registered with signature `(JLjava/lang/Object;)V`.
    let func: extern "system" fn(*mut JNIEnv, jclass, jlong, jobject) = unsafe { std::mem::transmute(fp) };
    as_java(|| func(env_ptr(), p(cls), id, p(result)));
}

/// The handler's finalizer: `nativeDrop(kind, id)` for the proxy `proxy`.
pub fn collect(proxy: Ref) {
    let (kind, id, fp, cls) = with(|f| {
        let (kind, id) = match f.obj(proxy) {
            Obj::Proxy { kind, id, .. } => (*kind, *id),
            other => panic!("fake: collect on {other:?}"),
        };
        (kind, id, f.native("lith/lapis/LithProxy.nativeDrop(IJ)V"), f.class_obj("lith/lapis/LithProxy"))
    });
    // SAFETY: `LithProxy.nativeDrop` was registered with signature `(IJ)V`.
    let func: extern "system" fn(*mut JNIEnv, jclass, jint, jlong) = unsafe { std::mem::transmute(fp) };
    as_java(|| func(env_ptr(), p(cls), kind, id));
}

/// The function pointer RegisterNatives stored for `class.nameSignature` (e.g. `lith/lapis/X.nativeY(I)V`), so a test can
/// make the call the Java side would.
pub fn native_fn(name: &str) -> usize {
    with(|f| f.native(name))
}

/// Runs `g` as a Java thread of the fake VM would (attached), as the registered natives are called.
pub fn as_java_thread<T>(g: impl FnOnce() -> T) -> T {
    as_java(g)
}

/// Releases the calling thread's attachment flag (a fresh test thread starts detached).
pub fn detach_current() {
    ATTACHED.with(|a| a.set(false));
}

/// The `sensors` probe of `tests/bindgen/android` (Sensors.java / Store.kt, golden `sensors.gen.jni.json`) as fake
/// classes: what the unit tests and the jni_loopback example run the generated table against.
pub mod sensors {
    use super::*;
    pub const S: &str = "com/example/sensors/Sensors";
    pub const ACC: &str = "com/example/sensors/Sensors$Accuracy";
    pub const STORE: &str = "com/example/sensors/Store";
    pub const COMPANION: &str = "com/example/sensors/Store$Companion";
    pub const REG: &str = "com/example/sensors/Registry";
    pub const KT: &str = "com/example/sensors/StoreKt";

    fn obj(o: Ref) -> jvalue {
        jv(o)
    }
    fn int(i: i32) -> jvalue {
        jvalue { i }
    }
    fn arg(a: &[jvalue], i: usize) -> Ref {
        r(unsafe { a[i].l })
    }

    const ZERO: jvalue = jvalue { j: 0 };

    pub fn model(f: &mut Fake) {
        f.class(S, &[]);
        f.class(STORE, &[]);
        f.class(COMPANION, &[]);
        f.class(REG, &[]);
        f.class(KT, &[]);
        f.class("com/example/sensors/Sensors$Listener", &[]);
        f.class("com/example/sensors/Sensors$MultiListener", &[]);
        let cases = f.enum_class(ACC, &["LOW", "MEDIUM", "HIGH"]);
        f.set_static(S, "MAX_LISTENERS", 8);
        f.set_static(S, "tag", 0);
        let new_sensor = |f: &mut Fake, a: &[jvalue], rate: i32| {
            let o = f.inst(S);
            f.set_field(o, "name", arg(a, 0) as u64);
            f.set_field(o, "rate", rate as u64);
            f.set_field(o, "createdAt", 1_700_000_000_123);
            Ok(obj(o))
        };
        f.method(S, "<init>", "(Ljava/lang/String;)V", move |f, _, a| new_sensor(f, a, 50));
        f.method(S, "<init>", "(Ljava/lang/String;I)V", move |f, _, a| {
            let rate = unsafe { a[1].i };
            new_sensor(f, a, rate)
        });
        f.method(S, "units", "()Ljava/util/List;", |f, _, _| {
            let (a, c) = (f.str("m/s²"), f.str("°C"));
            Ok(obj(f.list("java/util/ArrayList", vec![a, 0, c])))
        });
        f.method(S, "counts", "()Ljava/util/Map;", |f, this, _| {
            if f.field(this, "rate") == 0 {
                return Ok(obj(0));
            }
            let (k1, k2) = (f.str("x"), f.str("y"));
            let v1 = f.boxed(b'I', 3);
            Ok(obj(f.alloc(Obj::Map(vec![(k1, v1), (k2, 0)]))))
        });
        let high = cases[2];
        f.method(S, "accuracy", "()Lcom/example/sensors/Sensors$Accuracy;", move |_, _, _| Ok(obj(high)));
        f.method(S, "snapshot", "()[B", |f, _, _| Ok(obj(f.alloc(Obj::Prims(b'B', vec![0, 1, 0xfe, 0xff])))));
        f.method(S, "calibrate", "(Ljava/util/List;Ljava/util/Map;)V", |f, this, a| {
            f.set_field(this, "$offsets", arg(a, 0) as u64);
            f.set_field(this, "$labels", arg(a, 1) as u64);
            Ok(ZERO)
        });
        f.method(S, "close", "()V", |f, this, _| {
            f.set_field(this, "$closed", 1);
            Ok(ZERO)
        });
        f.method(S, "register", "(Lcom/example/sensors/Sensors$Listener;)V", |f, _, a| {
            f.set_static(S, "$listener", arg(a, 0) as u64);
            Ok(ZERO)
        });
        f.method(S, "registerAll", "(Lcom/example/sensors/Sensors$MultiListener;)V", |f, _, a| {
            f.set_static(S, "$multi", arg(a, 0) as u64);
            Ok(ZERO)
        });
        f.method(S, "showPanel", "(Ljava/lang/String;)V", |f, _, a| {
            f.set_static(S, "$panel", arg(a, 0) as u64);
            Ok(ZERO)
        });
        f.method(S, "lastUnit", "()Ljava/lang/String;", |f, _, _| Ok(obj(f.get_static(S, "$panel") as Ref)));
        f.method("com/example/sensors/Sensors$MultiListener", "onStart", "()V", |f, _, _| {
            f.set_static(S, "$started", 1);
            Ok(ZERO)
        });

        f.method(STORE, "<init>", "(Ljava/lang/String;)V", |f, _, a| {
            let o = f.inst(STORE);
            f.set_field(o, "name", arg(a, 0) as u64);
            Ok(obj(o))
        });
        f.method(STORE, "getName", "()Ljava/lang/String;", |f, this, _| Ok(obj(f.field(this, "name") as Ref)));
        f.method(STORE, "getLabel", "()Ljava/lang/String;", |f, this, _| Ok(obj(f.field(this, "label") as Ref)));
        f.method(STORE, "setLabel", "(Ljava/lang/String;)V", |f, this, a| {
            f.set_field(this, "label", arg(a, 0) as u64);
            Ok(ZERO)
        });
        f.method(STORE, "tags", "()Ljava/util/List;", |f, _, _| {
            let t = f.str("t1");
            Ok(obj(f.list("java/util/ArrayList", vec![t])))
        });
        f.method(STORE, "count", "(Ljava/lang/String;)I", |f, _, a| {
            let k = f.string_of(arg(a, 0));
            if k == "secret" {
                return Err(f.throwable("java/lang/SecurityException", "no access to secret"));
            }
            if k == "boom" {
                return Err(f.throwable("java/lang/IllegalStateException", "boom"));
            }
            Ok(int(k.len() as i32))
        });
        f.method(STORE, "put", "(Ljava/lang/String;Ljava/lang/String;)V", |f, this, a| {
            f.set_field(this, "$put", arg(a, 1) as u64);
            Ok(ZERO)
        });
        f.method(STORE, "fetch", "(Ljava/lang/String;Lkotlin/coroutines/Continuation;)Ljava/lang/Object;", |f, _, a| {
            let k = f.string_of(arg(a, 0));
            if k == "now" {
                return Ok(obj(f.str("v:now")));
            }
            f.set_static(STORE, "$cont", arg(a, 1) as u64);
            Ok(obj(f.get_static("kotlin/coroutines/intrinsics/CoroutineSingletons", "COROUTINE_SUSPENDED") as Ref))
        });
        let companion = f.inst(COMPANION);
        f.set_static(STORE, "Companion", companion as u64);
        f.method(COMPANION, "open", "(Ljava/lang/String;)Lcom/example/sensors/Store;", |f, _, a| {
            let o = f.inst(STORE);
            f.set_field(o, "name", arg(a, 0) as u64);
            Ok(obj(o))
        });
        let instance = f.inst(REG);
        f.set_static(REG, "INSTANCE", instance as u64);
        f.method(REG, "size", "()I", |_, _, _| Ok(int(3)));
        f.method(REG, "getNames", "()Ljava/util/List;", |f, _, _| {
            let (a, c) = (f.str("a"), f.str("c"));
            Ok(obj(f.list("java/util/ArrayList", vec![a, 0, c])))
        });
        f.method(KT, "defaultStore", "()Lcom/example/sensors/Store;", |_, _, _| Ok(obj(0)));
        f.method(KT, "warmUp", "(Lkotlin/coroutines/Continuation;)Ljava/lang/Object;", |f, _, _| Ok(obj(f.inst("kotlin/Unit"))));
    }
}
