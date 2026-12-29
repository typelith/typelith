//! A fake JavaVM / JNIEnv for host tests of the bridge (feature `jni-fake` or lith-core's tests): real function tables
//! laid out in jni.h order (`sys::jni_h_order`), over a small object model written in Rust — strings, classes with
//! supertypes, instances with fields, boxes, primitive and object arrays, ArrayList / HashSet / HashMap, enums, throwables,
//! `java.lang.reflect.Proxy` objects of the firmware, `android.os.Handler` on a queued "main Looper", and Kotlin's
//! `COROUTINE_SUSPENDED` / `Result$Failure`. Test code registers methods as Rust closures. One fake per process at a time
//! (`start` resets it); a test serializes on [`lock`].
#![allow(clippy::missing_safety_doc)]
use crate::fake_support::{CallLog, Handles};
use super::sys::{jni_h_order, JValue, NativeMethod, JNI_EDETACHED, JNI_OK};
use std::cell::Cell;
use std::collections::HashMap;
use std::ffi::{c_char, c_void, CStr};
use parking_lot::{Mutex, MutexGuard};
use std::sync::Arc;

pub type Ref = usize;
/// A method body: (fake, this (0 for static), args) → result, or Err(throwable) to throw.
pub type Impl = Arc<dyn Fn(&mut Fake, Ref, &[JValue]) -> Result<JValue, Ref> + Send + Sync>;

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

fn r(o: *mut c_void) -> Ref {
    o as usize
}
fn p(o: Ref) -> *mut c_void {
    o as *mut c_void
}
fn jv(o: Ref) -> JValue {
    JValue::obj(p(o))
}
fn bits(v: JValue) -> u64 {
    // every jvalue member is plain data: the 8 bytes are the value
    unsafe { v.j as u64 }
}
fn from_bits(b: u64) -> JValue {
    let mut v = JValue::ZERO;
    v.j = b as i64;
    v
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
    pub fn method(&mut self, class: &str, name: &str, desc: &str, f: impl Fn(&mut Fake, Ref, &[JValue]) -> Result<JValue, Ref> + Send + Sync + 'static) {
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
    fn builtin(&mut self, class: &str, this: Ref, name: &str, desc: &str, a: &[JValue]) -> Option<Result<JValue, Ref>> {
        let obj = |i: usize| r(unsafe { a[i].l });
        let ok = |v: JValue| Some(Ok(v));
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
                let b = self.boxed(k, bits(a[0]));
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
                let mut v = JValue::ZERO;
                v.z = 1;
                ok(v)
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
            ("ordinal", "()I") => {
                let mut v = JValue::ZERO;
                v.i = self.field(this, "$ordinal") as i32;
                ok(v)
            }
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
                Obj::Box(_, b) => ok(from_bits(*b)),
                other => panic!("fake: {name} on {other:?}"),
            },
            ("getMainLooper", _) => ok(jv(self.inst("android/os/Looper"))),
            ("<init>", "(Landroid/os/Looper;)V") => ok(jv(self.inst("android/os/Handler"))),
            ("post", "(Ljava/lang/Runnable;)Z") => {
                self.main_queue.push(obj(0));
                let mut v = JValue::ZERO;
                v.z = 1;
                ok(v)
            }
            ("listener", _) => {
                let iface = class_name(self, obj(0));
                let method = self.string_of(obj(1));
                let id = unsafe { a[2].j };
                ok(jv(self.alloc(Obj::Proxy { kind: 0, id, iface, method })))
            }
            ("unheard", "(J)V") => {
                self.unheard.push(unsafe { a[0].j });
                ok(JValue::ZERO)
            }
            ("runnable", _) | ("continuation", _) => {
                let (kind, iface) = if name == "runnable" { (1, "java/lang/Runnable") } else { (2, "kotlin/coroutines/Continuation") };
                let id = unsafe { a[0].j };
                ok(jv(self.alloc(Obj::Proxy { kind, id, iface: iface.into(), method: String::new() })))
            }
            _ => None,
        }
    }

    fn dispatch(&mut self, mid: usize, this: Ref, cls: Ref, args: *const JValue, is_new: bool) -> JValue {
        let (class, name, desc, is_static) = self.methods.get(mid).clone();
        let n = super::table::param_count(&desc).expect("a method descriptor");
        // the caller passes a jvalue array of the descriptor's parameter count
        let a: Vec<JValue> = (0..n).map(|i| unsafe { *args.add(i) }).collect();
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
                JValue::ZERO
            }
        }
    }
}

fn cs(s: *const c_char) -> String {
    // JNI passes NUL-terminated modified UTF-8 (ASCII here)
    unsafe { CStr::from_ptr(s) }.to_string_lossy().into_owned()
}

// ---- the function tables ----------------------------------------------------------------------------------------------

type E = *mut c_void;
type O = *mut c_void;

extern "C" fn unimplemented_slot() {
    eprintln!("fake JNI: an unimplemented JNIEnv slot was called");
    std::process::abort();
}

extern "C" fn find_class(_: E, name: *const c_char) -> O {
    let n = cs(name);
    with(|f| if f.known(&n) { p(f.class_obj(&n)) } else { p(f.throw("java/lang/NoClassDefFoundError", &n)) })
}
extern "C" fn exception_occurred(_: E) -> O {
    with(|f| p(f.pending))
}
extern "C" fn exception_clear(_: E) {
    with(|f| f.pending = 0)
}
extern "C" fn exception_check(_: E) -> u8 {
    with(|f| (f.pending != 0) as u8)
}
extern "C" fn push_local_frame(_: E, _: i32) -> i32 {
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
extern "C" fn pop_local_frame(_: E, _: O) -> O {
    with(|f| f.frames -= 1);
    std::ptr::null_mut()
}
extern "C" fn new_global_ref(_: E, o: O) -> O {
    with(|f| *f.globals.entry(r(o)).or_default() += 1);
    o
}
extern "C" fn delete_global_ref(_: E, o: O) {
    with(|f| {
        let c = f.globals.entry(r(o)).or_default();
        *c -= 1;
        assert!(*c >= 0, "fake: DeleteGlobalRef of a ref that is not global");
        if *c == 0 {
            f.globals.remove(&r(o));
        }
    })
}
extern "C" fn delete_local_ref(_: E, _: O) {}
extern "C" fn is_same_object(_: E, a: O, b: O) -> u8 {
    (a == b) as u8
}
extern "C" fn is_instance_of(_: E, o: O, c: O) -> u8 {
    with(|f| {
        let name = match f.obj(r(c)) {
            Obj::Class(n) => n.clone(),
            _ => panic!("fake: IsInstanceOf with a non-class"),
        };
        f.is_instance(r(o), &name) as u8
    })
}
fn member_id(c: O, name: *const c_char, desc: *const c_char, is_static: bool, field: bool) -> *mut c_void {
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
extern "C" fn get_method_id(_: E, c: O, n: *const c_char, d: *const c_char) -> *mut c_void {
    member_id(c, n, d, false, false)
}
extern "C" fn get_static_method_id(_: E, c: O, n: *const c_char, d: *const c_char) -> *mut c_void {
    member_id(c, n, d, true, false)
}
extern "C" fn get_field_id(_: E, c: O, n: *const c_char, d: *const c_char) -> *mut c_void {
    member_id(c, n, d, false, true)
}
extern "C" fn get_static_field_id(_: E, c: O, n: *const c_char, d: *const c_char) -> *mut c_void {
    member_id(c, n, d, true, true)
}
extern "C" fn new_object_a(_: E, c: O, m: *mut c_void, args: *const JValue) -> O {
    with(|f| {
        let v = f.dispatch(r(m), 0, r(c), args, true);
        unsafe { v.l }
    })
}

// Define a typed entry and install it together, so JNI field and call signatures
// cannot drift from a second hand-ordered list of function pointers.
fn install_typed(put: &mut impl FnMut(&str, *const c_void)) {
    macro_rules! calls { ($name:literal, $t:ty, $m:ident) => {{
        extern "C" fn call(_: E, o: O, m: *mut c_void, args: *const JValue) -> $t {
            with(|f| { let v = f.dispatch(r(m), r(o), 0, args, false); unsafe { v.$m } })
        }
        extern "C" fn scall(_: E, c: O, m: *mut c_void, args: *const JValue) -> $t {
            with(|f| { let v = f.dispatch(r(m), 0, r(c), args, false); unsafe { v.$m } })
        }
        extern "C" fn get(_: E, o: O, fid: *mut c_void) -> $t {
            with(|f| { let name = f.fields.get(r(fid)).1.clone(); let v = from_bits(f.field(r(o), &name)); unsafe { v.$m } })
        }
        extern "C" fn sget(_: E, _c: O, fid: *mut c_void) -> $t {
            with(|f| {
                let (class, name, _, _) = f.fields.get(r(fid)).clone();
                let v = from_bits(f.get_static(&class, &name));
                unsafe { v.$m }
            })
        }
        extern "C" fn set(_: E, o: O, fid: *mut c_void, x: $t) {
            with(|f| { let name = f.fields.get(r(fid)).1.clone(); let mut v = JValue::ZERO; v.$m = x; f.set_field(r(o), &name, bits(v)) })
        }
        extern "C" fn sset(_: E, _c: O, fid: *mut c_void, x: $t) {
            with(|f| { let (class, name, _, _) = f.fields.get(r(fid)).clone(); let mut v = JValue::ZERO; v.$m = x; f.set_static(&class, &name, bits(v)) })
        }
        put(concat!("Call", $name, "MethodA"), call as _);
        put(concat!("CallStatic", $name, "MethodA"), scall as _);
        put(concat!("Get", $name, "Field"), get as _);
        put(concat!("GetStatic", $name, "Field"), sget as _);
        put(concat!("Set", $name, "Field"), set as _);
        put(concat!("SetStatic", $name, "Field"), sset as _);
    }}; }
    macro_rules! primitive { ($name:literal, $t:ty, $m:ident, $k:literal) => {{
        calls!($name, $t, $m);
        extern "C" fn new(_: E, n: i32) -> O {
            with(|f| p(f.alloc(Obj::Prims($k, vec![0; n as usize * super::wire::width($k)]))))
        }
        extern "C" fn get(_: E, a: O, start: i32, n: i32, out: *mut c_void) {
            let w = super::wire::width($k);
            with(|f| match f.obj(r(a)) {
                // the region contract: room for n elements at out
                Obj::Prims(_, b) => unsafe { std::ptr::copy_nonoverlapping(b[start as usize * w..].as_ptr(), out.cast::<u8>(), n as usize * w) },
                other => panic!("fake: Get<P>ArrayRegion of {other:?}"),
            })
        }
        extern "C" fn set(_: E, a: O, start: i32, n: i32, data: *const c_void) {
            let w = super::wire::width($k);
            with(|f| match f.obj_mut(r(a)) {
                // the region contract: n elements at data
                Obj::Prims(_, b) => unsafe { std::ptr::copy_nonoverlapping(data.cast::<u8>(), b[start as usize * w..].as_mut_ptr(), n as usize * w) },
                other => panic!("fake: Set<P>ArrayRegion of {other:?}"),
            })
        }
        put(concat!("New", $name, "Array"), new as _);
        put(concat!("Get", $name, "ArrayRegion"), get as _);
        put(concat!("Set", $name, "ArrayRegion"), set as _);
    }}; }
    calls!("Object", O, l);
    primitive!("Boolean", u8, z, b'Z');
    primitive!("Byte", i8, b, b'B');
    primitive!("Char", u16, c, b'C');
    primitive!("Short", i16, s, b'S');
    primitive!("Int", i32, i, b'I');
    primitive!("Long", i64, j, b'J');
    primitive!("Float", f32, f, b'F');
    primitive!("Double", f64, d, b'D');
}

extern "C" fn call_void(_: E, o: O, m: *mut c_void, args: *const JValue) {
    with(|f| f.dispatch(r(m), r(o), 0, args, false));
}
extern "C" fn call_static_void(_: E, c: O, m: *mut c_void, args: *const JValue) {
    with(|f| f.dispatch(r(m), 0, r(c), args, false));
}

/// Run once by the next `NewString`, with no lock of the fake held: what another thread does between the bridge taking a
/// receiver and calling it (a string argument is made in between).
pub static ON_NEW_STRING: Mutex<Option<Box<dyn FnOnce() + Send>>> = Mutex::new(None);

extern "C" fn new_string(_: E, u: *const u16, n: i32) -> O {
    let hook = ON_NEW_STRING.lock().take();
    if let Some(hook) = hook {
        hook();
    }
    // NewString's contract: n UTF-16 units at u
    let units = unsafe { std::slice::from_raw_parts(u, n as usize) }.to_vec();
    with(|f| p(f.alloc(Obj::Str(units))))
}
extern "C" fn get_string_length(_: E, s: O) -> i32 {
    with(|f| match f.obj(r(s)) {
        Obj::Str(u) => u.len() as i32,
        other => panic!("fake: GetStringLength of {other:?}"),
    })
}
extern "C" fn get_string_region(_: E, s: O, start: i32, n: i32, out: *mut u16) {
    with(|f| match f.obj(r(s)) {
        // GetStringRegion's contract: room for n units at out
        Obj::Str(u) => unsafe { std::ptr::copy_nonoverlapping(u[start as usize..].as_ptr(), out, n as usize) },
        other => panic!("fake: GetStringRegion of {other:?}"),
    })
}
extern "C" fn get_array_length(_: E, a: O) -> i32 {
    with(|f| match f.obj(r(a)) {
        Obj::Prims(k, b) => (b.len() / super::wire::width(*k)) as i32,
        Obj::Objs(_, v) => v.len() as i32,
        other => panic!("fake: GetArrayLength of {other:?}"),
    })
}
extern "C" fn new_object_array(_: E, n: i32, c: O, init: O) -> O {
    with(|f| {
        let class = match f.obj(r(c)) {
            Obj::Class(n) => n.clone(),
            _ => panic!("fake: NewObjectArray of a non-class"),
        };
        p(f.alloc(Obj::Objs(class, vec![r(init); n as usize])))
    })
}
extern "C" fn get_object_array_element(_: E, a: O, i: i32) -> O {
    with(|f| match f.obj(r(a)) {
        Obj::Objs(_, v) => p(v[i as usize]),
        other => panic!("fake: GetObjectArrayElement of {other:?}"),
    })
}
extern "C" fn set_object_array_element(_: E, a: O, i: i32, x: O) {
    with(|f| match f.obj_mut(r(a)) {
        Obj::Objs(_, v) => v[i as usize] = r(x),
        other => panic!("fake: SetObjectArrayElement of {other:?}"),
    })
}
extern "C" fn register_natives(_: E, c: O, methods: *const NativeMethod, n: i32) -> i32 {
    with(|f| {
        let class = match f.obj(r(c)) {
            Obj::Class(n) => n.clone(),
            _ => panic!("fake: RegisterNatives on a non-class"),
        };
        for i in 0..n as usize {
            // RegisterNatives' contract: n entries
            let m = unsafe { &*methods.add(i) };
            f.natives.insert(format!("{class}.{}{}", cs(m.name), cs(m.signature)), m.func as usize);
        }
    });
    JNI_OK
}

extern "C" fn vm_get_env(_: *mut c_void, env: *mut *mut c_void, _: i32) -> i32 {
    if ATTACHED.with(Cell::get) {
        // GetEnv's out parameter
        unsafe { *env = env_ptr() };
        JNI_OK
    } else {
        JNI_EDETACHED
    }
}
extern "C" fn vm_attach(_: *mut c_void, env: *mut *mut c_void, _: *mut c_void) -> i32 {
    ATTACHED.with(|a| a.set(true));
    with(|f| f.attaches += 1);
    // AttachCurrentThread's out parameter
    unsafe { *env = env_ptr() };
    JNI_OK
}
extern "C" fn vm_detach(_: *mut c_void) -> i32 {
    ATTACHED.with(|a| a.set(false));
    JNI_OK
}

struct Tables {
    env: Box<*const *const c_void>,
    vm: Box<*const *const c_void>,
}
// SAFETY: the tables are immutable after construction and hold only function pointers.
unsafe impl Send for Tables {}
unsafe impl Sync for Tables {}

static TABLES: std::sync::OnceLock<Tables> = std::sync::OnceLock::new();

fn tables() -> &'static Tables {
    TABLES.get_or_init(|| {
        let order = jni_h_order();
        let mut env: Vec<*const c_void> = vec![unimplemented_slot as *const c_void; order.len()];
        let mut put = |name: &str, fp: *const c_void| {
            let i = order.iter().position(|n| n == name).unwrap_or_else(|| panic!("jni.h has no {name}"));
            env[i] = fp;
        };
        put("FindClass", find_class as *const c_void);
        put("ExceptionOccurred", exception_occurred as *const c_void);
        put("ExceptionClear", exception_clear as *const c_void);
        put("ExceptionCheck", exception_check as *const c_void);
        put("PushLocalFrame", push_local_frame as *const c_void);
        put("PopLocalFrame", pop_local_frame as *const c_void);
        put("NewGlobalRef", new_global_ref as *const c_void);
        put("DeleteGlobalRef", delete_global_ref as *const c_void);
        put("DeleteLocalRef", delete_local_ref as *const c_void);
        put("IsSameObject", is_same_object as *const c_void);
        put("IsInstanceOf", is_instance_of as *const c_void);
        put("GetMethodID", get_method_id as *const c_void);
        put("GetStaticMethodID", get_static_method_id as *const c_void);
        put("GetFieldID", get_field_id as *const c_void);
        put("GetStaticFieldID", get_static_field_id as *const c_void);
        put("NewObjectA", new_object_a as *const c_void);
        install_typed(&mut put);
        put("CallVoidMethodA", call_void as *const c_void);
        put("CallStaticVoidMethodA", call_static_void as *const c_void);
        put("NewString", new_string as *const c_void);
        put("GetStringLength", get_string_length as *const c_void);
        put("GetStringRegion", get_string_region as *const c_void);
        put("GetArrayLength", get_array_length as *const c_void);
        put("NewObjectArray", new_object_array as *const c_void);
        put("GetObjectArrayElement", get_object_array_element as *const c_void);
        put("SetObjectArrayElement", set_object_array_element as *const c_void);
        put("RegisterNatives", register_natives as *const c_void);
        let mut vm: Vec<*const c_void> = vec![unimplemented_slot as *const c_void; 8];
        vm[4] = vm_attach as *const c_void;
        vm[5] = vm_detach as *const c_void;
        vm[6] = vm_get_env as *const c_void;
        Tables { env: Box::new(Box::leak(env.into_boxed_slice()).as_ptr()), vm: Box::new(Box::leak(vm.into_boxed_slice()).as_ptr()) }
    })
}

/// The fake `JNIEnv*` (a pointer to the table pointer, as jni.h's `JNIEnv` is).
pub fn env_ptr() -> *mut c_void {
    (&*tables().env as *const *const *const c_void).cast_mut().cast()
}
pub fn vm_ptr() -> *mut c_void {
    (&*tables().vm as *const *const *const c_void).cast_mut().cast()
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
    // the registered nativeInvoke, called with the JNI calling convention
    let func: extern "C" fn(E, O, i64, O) = unsafe { std::mem::transmute(fp) };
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
        // the registered nativeRun
        let func: extern "C" fn(E, O, i64) = unsafe { std::mem::transmute(fp) };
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
    // the registered nativeResume
    let func: extern "C" fn(E, O, i64, O) = unsafe { std::mem::transmute(fp) };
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
    // the registered nativeDrop
    let func: extern "C" fn(E, O, i32, i64) = unsafe { std::mem::transmute(fp) };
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

    fn obj(o: Ref) -> JValue {
        jv(o)
    }
    fn int(i: i32) -> JValue {
        let mut v = JValue::ZERO;
        v.i = i;
        v
    }
    fn arg(a: &[JValue], i: usize) -> Ref {
        r(unsafe { a[i].l })
    }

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
        let new_sensor = |f: &mut Fake, a: &[JValue], rate: i32| {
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
            Ok(JValue::ZERO)
        });
        f.method(S, "close", "()V", |f, this, _| {
            f.set_field(this, "$closed", 1);
            Ok(JValue::ZERO)
        });
        f.method(S, "register", "(Lcom/example/sensors/Sensors$Listener;)V", |f, _, a| {
            f.set_static(S, "$listener", arg(a, 0) as u64);
            Ok(JValue::ZERO)
        });
        f.method(S, "registerAll", "(Lcom/example/sensors/Sensors$MultiListener;)V", |f, _, a| {
            f.set_static(S, "$multi", arg(a, 0) as u64);
            Ok(JValue::ZERO)
        });
        f.method(S, "showPanel", "(Ljava/lang/String;)V", |f, _, a| {
            f.set_static(S, "$panel", arg(a, 0) as u64);
            Ok(JValue::ZERO)
        });
        f.method(S, "lastUnit", "()Ljava/lang/String;", |f, _, _| Ok(obj(f.get_static(S, "$panel") as Ref)));
        f.method("com/example/sensors/Sensors$MultiListener", "onStart", "()V", |f, _, _| {
            f.set_static(S, "$started", 1);
            Ok(JValue::ZERO)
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
            Ok(JValue::ZERO)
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
            Ok(JValue::ZERO)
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
