//! Java calls the program: objects that implement an interface or extend a class with functions of the program, and work for the main
//! thread of Android.
//!
//! Every such object leads to one Java class, `lith.ffi.Callback` (its bytes are written by packages/std/src/lith/jni-class.ts, for
//! the desktop and for Android). It has a number and two natives, which are here. A call on the thread of the program runs at
//! once: that thread is inside a call to Java. On any other thread the caller waits for the program, and never longer than the
//! method says, because the thread of the program may itself wait for that caller.
use super::member::{Class, Kind, Member};
use super::sys::{jclass, jobject, jobjectArray, jvalue, native_method, Env, JNIEnv, JNINativeMethod};
use super::value::Value;
use super::vm::{core, env, framed, name_of, result, Fail, Reference, Result};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::{mpsc, Arc, OnceLock};
use std::time::Duration;

pub const CLASS: &str = "lith.ffi.Callback";

/// The program that the functions belong to: one isolate.
pub trait Program: Send + Sync {
    /// Runs the function now, on the thread of the program. False when that cannot be, because the thread is not inside a call to Java.
    fn run(&self, asked: Asked) -> bool;
    /// Has the program run it when it gets there.
    fn post(&self, asked: Asked);
    /// Java has collected the object.
    fn collected(&self, object: u64);
}
/// What the function gave, or the exception to throw.
pub type Answer = std::result::Result<Value, Reference>;
/// A call that waits for an answer. Dropping it tells the caller that none will come.
pub struct Asked {
    pub object: u64,
    /// The index of the method.
    pub method: u32,
    /// The object itself when it extends a class, then the arguments.
    pub values: Vec<Value>,
    pub answer: mpsc::Sender<Answer>,
}

/// A method with a function.
pub struct Function {
    pub name: String,
    pub descriptor: String,
    /// How long another thread waits. None: it does not, and the method has no result.
    pub patience: Option<Duration>,
    /// The answer after that time.
    pub otherwise: Option<Value>,
}
struct Handled {
    member: Member,
    patience: Option<Duration>,
    otherwise: Option<Value>,
}
struct Functions {
    program: Arc<dyn Program>,
    seat: Arc<Seat>,
    methods: Vec<Handled>,
    /// The object extends a class: the functions get it.
    extends: bool,
    /// The methods without a function that were called, by id.
    others: Mutex<HashMap<usize, Arc<Member>>>,
}
type Job = Box<dyn FnOnce() + Send>;
#[derive(Clone)]
enum Entry {
    Functions(Arc<Functions>),
    Job(Arc<Mutex<Option<Job>>>),
}
#[derive(Default)]
struct Registry {
    last: u64,
    entries: Option<HashMap<u64, Entry>>,
}
static REGISTRY: Mutex<Registry> = Mutex::new(Registry { last: 0, entries: None });

fn register(entry: Entry) -> u64 {
    let mut r = REGISTRY.lock();
    r.last += 1;
    let id = r.last;
    r.entries.get_or_insert_default().insert(id, entry);
    id
}
/// The functions of `object` are not called any more; Java gets an exception instead.
pub fn forget(object: u64) {
    let entry = REGISTRY.lock().entries.as_mut().and_then(|e| e.remove(&object));
    drop(entry); // outside the lock: what it holds may have references to delete
}
/// The program has ended.
pub fn forget_all(program: &Arc<dyn Program>) {
    let gone: Vec<Entry> = {
        let mut r = REGISTRY.lock();
        r.entries.iter_mut().flat_map(|all| all.extract_if(|_, e| matches!(e, Entry::Functions(f) if Arc::ptr_eq(&f.program, program)))).map(|(_, e)| e).collect()
    };
    drop(gone);
}

// ---- Which thread is inside Java

/// The calls to Java that a thread is in, for the warning of a caller that waits for that thread.
#[derive(Default)]
struct Seat(Mutex<Vec<Arc<str>>>);
thread_local! {
    static SEAT: Arc<Seat> = Arc::default();
}
pub(super) struct Inside(Arc<Seat>);
pub(super) fn inside(label: &Arc<str>) -> Inside {
    let seat = SEAT.with(Arc::clone);
    seat.0.lock().push(label.clone());
    Inside(seat)
}
impl Drop for Inside {
    fn drop(&mut self) {
        self.0 .0.lock().pop();
    }
}

// ---- Making objects

struct Handler {
    class: Class,
    create: usize,
}
static HANDLER: OnceLock<Handler> = OnceLock::new();

/// Has to come before anything else here. `bytes` are those of the class file, for a VM that does not have the class yet.
pub fn install(bytes: impl FnOnce() -> Vec<u8>) -> Result<()> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock();
    if HANDLER.get().is_some() {
        return Ok(());
    }
    let class = Class::find(CLASS).or_else(|_| Class::define(CLASS, &bytes()))?;
    let env = env()?;
    let natives: [JNINativeMethod; 2] = [
        native_method(c"call", c"(JLjava/lang/reflect/Method;ILjava/lang/Object;[Ljava/lang/Object;)Ljava/lang/Object;", call as *mut c_void),
        native_method(c"collected", c"(J)V", collected as *mut c_void),
    ];
    // SAFETY: a live class, and the two functions have the ABI of their descriptors.
    unsafe {
        env.register_natives(class.object.raw(), &natives);
        result(env, jvalue { j: 0 })?;
        let create = env.method_id(class.object.raw(), "<init>", "(J)V", false) as usize;
        result(env, jvalue { j: 0 })?;
        let _ = HANDLER.set(Handler { class, create });
    }
    Ok(())
}
fn new_handler(env: Env, id: u64) -> Result<Reference> {
    let handler = HANDLER.get().ok_or_else(|| Fail::Missing(format!("{CLASS} is not installed")))?;
    framed(env, 4, || {
        // SAFETY: the constructor of this class takes one long.
        unsafe {
            let object = env.new_object(handler.class.object.raw(), handler.create as _, &[jvalue { j: id as i64 }]);
            Reference::new(env, result(env, jvalue { l: object })?.l)
        }
    })
}

/// The number and the `lith.ffi.Callback` of functions for methods of `class`, on the thread of the program.
pub fn handler(program: Arc<dyn Program>, class: &Class, functions: Vec<Function>, extends: bool) -> Result<(u64, Reference)> {
    const PUBLIC_OR_PROTECTED: i32 = 1 | 4;
    const FINAL: i32 = 16;
    let mut methods = Vec::with_capacity(functions.len());
    for f in functions {
        let member = Member::find(class, &f.name, &f.descriptor, Kind::Super)?;
        if extends {
            let modifiers = member.modifiers()?;
            if modifiers & PUBLIC_OR_PROTECTED == 0 || modifiers & FINAL != 0 {
                return Err(Fail::Type(format!("{} cannot be overridden: it is {}", member.label, if modifiers & FINAL != 0 { "final" } else { "neither public nor protected" })));
            }
        }
        methods.push(Handled { member, patience: f.patience, otherwise: f.otherwise });
    }
    let env = env()?;
    let id = register(Entry::Functions(Arc::new(Functions { program, seat: SEAT.with(Arc::clone), methods, extends, others: Mutex::default() })));
    new_handler(env, id).map(|object| (id, object)).inspect_err(|_| forget(id))
}
/// The object that implements the interface with a handler.
pub fn implement(class: &Class, handler: &Reference) -> Result<Reference> {
    let env = env()?;
    framed(env, 8, || {
        // SAFETY: the arguments are those of the descriptor: a class loader, an array of one class, and an InvocationHandler.
        unsafe {
            let proxy = env.find_class("java/lang/reflect/Proxy");
            result(env, jvalue { l: proxy })?;
            let create = env.method_id(proxy, "newProxyInstance", "(Ljava/lang/ClassLoader;[Ljava/lang/Class;Ljava/lang/reflect/InvocationHandler;)Ljava/lang/Object;", true);
            result(env, jvalue { j: 0 })?;
            let interfaces = env.new_object_array(1, env.object_class(class.object.raw()));
            result(env, jvalue { l: interfaces })?;
            env.array_set(interfaces, 0, class.object.raw());
            let args = [jvalue { l: core(env)?.loader.raw() }, jvalue { l: interfaces }, jvalue { l: handler.raw() }];
            Reference::new(env, result(env, env.call_static(b'L', proxy, create, &args))?.l)
        }
    })
}

/// Runs `job` on the main thread of Android. It is dropped when that thread ends first.
pub fn on_main(job: impl FnOnce() + Send + 'static) -> Result<()> {
    let env = env()?;
    framed(env, 16, || {
        // SAFETY: classes and ids are checked before their use, and the arguments are those of the descriptors.
        unsafe {
            let looper = env.find_class("android/os/Looper");
            if looper.is_null() {
                env.clear_exception();
                return Err(Fail::Missing("This Java has no main thread to call on: thread: \"main\" needs android.os.Looper".into()));
            }
            let main = env.method_id(looper, "getMainLooper", "()Landroid/os/Looper;", true);
            result(env, jvalue { j: 0 })?;
            let main = result(env, env.call_static(b'L', looper, main, &[]))?;
            let class = env.find_class("android/os/Handler");
            result(env, jvalue { l: class })?;
            let (create, post) = (env.method_id(class, "<init>", "(Landroid/os/Looper;)V", false), env.method_id(class, "post", "(Ljava/lang/Runnable;)Z", false));
            result(env, jvalue { j: 0 })?;
            let queue = result(env, jvalue { l: env.new_object(class, create, &[main]) })?.l;
            let id = register(Entry::Job(Arc::new(Mutex::new(Some(Box::new(job))))));
            let posted = new_handler(env, id).and_then(|r| result(env, env.call(b'Z', queue, post, &[jvalue { l: r.raw() }])));
            if posted.as_ref().map_or(true, |p| !p.z) {
                forget(id);
            }
            posted.map(drop)
        }
    })
}

// ---- The natives

extern "system" fn collected(_: *mut JNIEnv, _: jclass, id: i64) {
    let entry = REGISTRY.lock().entries.as_mut().and_then(|e| e.remove(&(id as u64)));
    if let Some(Entry::Functions(f)) = entry {
        f.program.collected(id as u64);
    }
}

/// `method` of a proxy, else the one with `index`; neither for the `Runnable` of [`on_main`].
extern "system" fn call(env: *mut JNIEnv, _: jclass, id: i64, method: jobject, index: i32, this: jobject, args: jobjectArray) -> jobject {
    // SAFETY: Java passes the live env of this thread.
    let env = unsafe { Env::from_raw(env) };
    let done = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let entry = REGISTRY.lock().entries.as_ref().and_then(|e| e.get(&(id as u64)).cloned());
        match entry {
            None => Err(Fail::Missing("The program has closed this object, or has ended".into())),
            Some(Entry::Job(job)) => {
                forget(id as u64);
                if let Some(job) = job.lock().take() {
                    job();
                }
                Ok(std::ptr::null_mut())
            }
            // SAFETY: the arguments of this native, which Java made by the descriptors of the methods.
            Some(Entry::Functions(f)) => unsafe { f.called(env, id as u64, method, index, this, args) },
        }
    }));
    let fail = match done {
        Ok(Ok(object)) => return object,
        Ok(Err(fail)) => fail,
        Err(_) => Fail::Missing("lith: panic in a call from Java".into()),
    };
    match fail {
        // SAFETY: a live exception.
        Fail::Java(t) => unsafe { env.throw(t.object.raw()) },
        Fail::Type(text) | Fail::Missing(text) => throw_state(env, &text),
    }
    std::ptr::null_mut()
}
/// Throws a `java.lang.IllegalStateException`.
fn throw_state(env: Env, text: &str) {
    let text = env.new_string(&text.encode_utf16().collect::<Vec<_>>());
    let class = env.find_class("java/lang/IllegalStateException");
    if env.exception_check() {
        return;
    }
    // SAFETY: a live class whose constructor takes a string; what fails leaves an exception pending, which is thrown instead.
    unsafe {
        let create = env.method_id(class, "<init>", "(Ljava/lang/String;)V", false);
        if create.is_null() {
            return;
        }
        let t = env.new_object(class, create, &[jvalue { l: text }]);
        if !t.is_null() {
            env.throw(t);
        }
    }
}

impl Functions {
    /// # Safety
    /// The arguments are those that Java gave the native: `args` has the values of the method, wrapped as for `InvocationHandler`, and
    /// `method` is null or a live `java.lang.reflect.Method`.
    unsafe fn called(&self, env: Env, id: u64, method: jobject, index: i32, this: jobject, args: jobjectArray) -> Result<jobject> {
        // SAFETY: by the caller.
        let (index, found) = unsafe {
            if method.is_null() {
                (index as usize, 0)
            } else {
                let id = env.id_of_reflected(method) as usize;
                (self.methods.iter().position(|m| m.member.id() == id).unwrap_or(usize::MAX), id)
            }
        };
        let Some(m) = self.methods.get(index) else {
            // SAFETY: by the caller; only a proxy is called for a method without a function.
            return unsafe { self.own(env, found, method, this, args) };
        };
        let mut values = Vec::with_capacity(m.member.parameters.len() + 1);
        // SAFETY: by the caller, each argument is the object for a value of its parameter.
        unsafe {
            if self.extends {
                values.push(Value::Object(Reference::new(env, this)?));
            }
            for (i, t) in m.member.parameters.iter().enumerate() {
                values.push(framed(env, 8, || t.lift(env, t.unwrap(env, env.array_get(args, i))?))?);
            }
        }
        let what = || format!("The result of {}", m.member.label);
        let value = self.ask(id, index as u32, m, values)?;
        let value = if m.member.result.is_void() { jvalue { j: 0 } } else { m.member.result.lower(env, &value, &what)? };
        // SAFETY: `lower` made it for this type. An object that only `value` holds gets a local reference before that is dropped.
        unsafe {
            let object = m.member.result.wrap(env, value)?;
            Ok(env.new_local(object))
        }
    }

    fn ask(&self, object: u64, index: u32, m: &Handled, values: Vec<Value>) -> Result<Value> {
        let (answer, answered) = mpsc::channel();
        let asked = Asked { object, method: index, values, answer };
        let given = |a: Answer| a.map_err(|t| t.thrown().map_or_else(|e| e, Fail::Java));
        let none = || Err(Fail::Missing(format!("The program gave no answer to {}: it has ended", m.member.label)));
        if SEAT.with(|s| Arc::ptr_eq(s, &self.seat)) {
            if !self.program.run(asked) {
                return Err(Fail::Missing(format!("{} was called on the thread of the program while it was not inside a call to Java", m.member.label)));
            }
            return answered.try_recv().map_or_else(|_| none(), given);
        }
        self.program.post(asked);
        let Some(patience) = m.patience else { return Ok(Value::Null) };
        match answered.recv_timeout(patience) {
            Ok(a) => given(a),
            Err(mpsc::RecvTimeoutError::Disconnected) => none(),
            Err(mpsc::RecvTimeoutError::Timeout) => {
                let (label, ms) = (&m.member.label, patience.as_millis());
                let busy = match self.seat.0.lock().last() {
                    Some(call) => format!("; its thread is inside {call}, which should have thread: \"pool\" if it waits for this"),
                    None => String::new(),
                };
                let fixed = m.otherwise.clone().or_else(|| m.member.result.is_void().then_some(Value::Null));
                let then = if m.otherwise.is_some() { "the caller gets the value of otherwise" } else if fixed.is_some() { "the caller goes on" } else { "the caller gets an exception" };
                eprintln!("lith: jni: the program did not answer {label} within {ms} ms{busy}. Now {then}.");
                fixed.ok_or_else(|| Fail::Missing(format!("The program did not answer {label} within {ms} ms")))
            }
        }
    }

    /// What Java itself does for a method of an interface without a function: the default of the interface, or the method of
    /// `java.lang.Object`.
    /// # Safety
    /// As [`Functions::called`], with a `method` that has the id `found`.
    unsafe fn own(&self, env: Env, found: usize, method: jobject, this: jobject, args: jobjectArray) -> Result<jobject> {
        let known = self.others.lock().get(&found).cloned();
        let member = match known {
            Some(m) => m,
            None => {
                // SAFETY: by the caller.
                let m = Arc::new(unsafe { reflected(env, method)? });
                self.others.lock().insert(found, m.clone());
                m
            }
        };
        const ABSTRACT: i32 = 1024;
        if member.modifiers()? & ABSTRACT != 0 {
            return Err(Fail::Missing(format!("The program has no function for {}", member.label)));
        }
        // SAFETY: by the caller, `this` is the object and the arguments are those of the method.
        unsafe {
            let mut values = Vec::with_capacity(member.parameters.len());
            for (i, t) in member.parameters.iter().enumerate() {
                values.push(t.unwrap(env, env.array_get(args, i))?);
            }
            let this = Reference::new(env, this)?;
            let value = result(env, member.raw_call(env, Some(&this), &values))?;
            member.result.wrap(env, value)
        }
    }
}

/// The member that a `java.lang.reflect.Method` is, to call its own implementation.
/// # Safety
/// `method` must be a live `java.lang.reflect.Method`.
unsafe fn reflected(env: Env, method: jobject) -> Result<Member> {
    framed(env, 64, || {
        // SAFETY: by the caller; each method belongs to `Method` and has the result that is read.
        unsafe {
            let class = env.object_class(method);
            let get = |name: &str, desc: &str| {
                let id = env.method_id(class, name, desc, false);
                result(env, jvalue { j: 0 })?;
                Ok(result(env, env.call(b'L', method, id, &[]))?.l)
            };
            let core = core(env)?;
            let descriptor = |class: jobject| -> Result<String> {
                let name = name_of(env, core, class)?;
                let primitive = super::vm::BOXES.iter().position(|(_, p)| *p == name).map(|i| (super::sys::PRIM_ORDER[i] as char).to_string());
                Ok(primitive.unwrap_or_else(|| if name == "void" { "V".into() } else if name.starts_with('[') { name.replace('.', "/") } else { format!("L{};", name.replace('.', "/")) }))
            };
            let owner = get("getDeclaringClass", "()Ljava/lang/Class;")?;
            let owner = Class { object: Reference::new(env, owner)?, name: name_of(env, core, owner)?.into() };
            let name = String::from_utf16_lossy(&env.string_units(get("getName", "()Ljava/lang/String;")?));
            let parameters = get("getParameterTypes", "()[Ljava/lang/Class;")?;
            let mut desc = String::from("(");
            for i in 0..env.array_len(parameters) {
                desc += &descriptor(env.array_get(parameters, i))?;
            }
            desc = desc + ")" + &descriptor(get("getReturnType", "()Ljava/lang/Class;")?)?;
            Member::find(&owner, &name, &desc, Kind::Super)
        }
    })
}
