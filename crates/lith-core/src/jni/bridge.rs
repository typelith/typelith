//! The generic dispatcher: one `.gen.jni.json` entry per method id, performed by `Call*MethodA` / `CallStatic*MethodA` /
//! `NewObjectA` / field get / set, with Bincode-LE ⇄ jvalue conversions by the entry's conversion table.
//!
//! Safety of the raw Env calls below: local references come from this thread's JNI frame or native arguments.
//! Only global references (G) cross frames. Member IDs and argument layouts must agree with the same generated
//! descriptor, including staticness and the return slot. The wire carries handle keys, never JNI pointers.
use super::sys::{ret_kind, Env, JMethodId, JObject, JValue, Vm, PRIM_ORDER};
use super::table::{CallKind, Conv, Method, ProxySpec, Table};
use super::wire::{envelope, envelope_err, width, Fail, Rd, Wr, R};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use parking_lot::{Mutex, RwLock};
use std::sync::Arc;

/// A JNI reference held across calls (a GlobalRef), as an integer so it can sit in shared tables.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct G(usize);
impl G {
    pub(crate) fn of(o: JObject) -> G {
        G(o as usize)
    }
    pub(crate) fn obj(self) -> JObject {
        self.0 as JObject
    }
}

pub use crate::event_source::Sink;
use crate::event_source::{Source, Sources};

/// A listener proxy: the callback `id` of the thread that registered it.
#[derive(Clone)]
struct Callback {
    id: u64,
    params: Arc<Vec<Conv>>,
    source: Source,
}

/// The completion of an asynchronous call: its reply envelope.
pub type Done = Box<dyn FnOnce(Vec<u8>) + Send>;
/// Work for the main thread; called with Err when it cannot run there (it then answers its caller with the error).
type Job = Box<dyn FnOnce(&Bridge, R<Env>) + Send>;

/// The Java object behind a handle: the GlobalRef is deleted when neither the handle table nor a call holds it any more
/// (DeleteGlobalRef may be called on any thread).
struct Object {
    vm: Vm,
    global: G,
}
impl Drop for Object {
    fn drop(&mut self) {
        if let Ok(env) = super::env_of(self.vm) {
            // the one GlobalRef `new_handle` made, and nothing holds this value
            unsafe { env.delete_global(self.global.obj()) };
        }
    }
}

/// What a request names: its objects, held from the moment the call was issued until it is answered (closing a handle
/// meanwhile only takes it out of the table), and the object results of a batch by operation.
#[derive(Clone, Default)]
struct Held {
    objects: HashMap<u64, Arc<Object>>,
    slots: Vec<Option<Arc<Object>>>,
    /// The first suspend method of a batch, which cannot wait for it: none of its operations runs.
    suspend: Option<String>,
    /// Where the callbacks of the call go, and the proxies made for them (callback id, token).
    source: Source,
    made: Vec<(u64, u64)>,
}

/// A reply while it is written, with the handles made for it. [`Reply::finish`] hands both over; a reply dropped before
/// that (the request failed: its caller learns no handle) closes them, last first.
struct Reply<'a> {
    bridge: &'a Bridge,
    w: Wr,
    handles: Vec<u64>,
}
impl Reply<'_> {
    fn finish(mut self) -> Vec<u8> {
        self.handles.clear();
        std::mem::take(&mut self.w.0)
    }
}
impl Drop for Reply<'_> {
    fn drop(&mut self) {
        while let Some(id) = self.handles.pop() {
            self.bridge.release(id);
        }
    }
}
impl std::ops::Deref for Reply<'_> {
    type Target = Wr;
    fn deref(&self) -> &Wr {
        &self.w
    }
}
impl std::ops::DerefMut for Reply<'_> {
    fn deref_mut(&mut self) -> &mut Wr {
        &mut self.w
    }
}

enum Work {
    Method(String, Vec<u8>),
    Batch(Vec<u8>),
}

/// An asynchronous call as its caller issued it: it holds the objects its request names, so a handle closed before the
/// call runs, or while it runs, does not take them away.
pub struct Call {
    bridge: Arc<Bridge>,
    work: Work,
    main: bool,
    held: Held,
}
impl Call {
    pub(super) fn method(bridge: Arc<Bridge>, id: String, request: Vec<u8>, main: bool) -> Call {
        // an unknown method names nothing: running it answers the error
        let held = bridge.hold(&request, |rd, named| named_by(&*bridge.method(&id)?, rd, named));
        Call { bridge, work: Work::Method(id, request), main, held }
    }
    pub(super) fn batch(bridge: Arc<Bridge>, program: Vec<u8>, main: bool) -> Call {
        let held = bridge.hold(&program, |rd, named| bridge.named_by_batch(rd, named));
        Call { bridge, work: Work::Batch(program), main, held }
    }
    /// Performs the call with this thread's env; `done` gets the reply (`Bridge::call_async`, `Bridge::batch`).
    pub(super) fn run(self, env: Env, done: Done) {
        match self.work {
            Work::Method(id, request) => self.bridge.call_async(env, id, request, self.main, self.held, done),
            Work::Batch(program) => self.bridge.batch(env, program, self.main, self.held, done),
        }
    }
    pub(super) fn vm(&self) -> Vm {
        self.bridge.vm
    }
}

enum Pending {
    Main(Job),
    Resume(Arc<Method>, Done),
}

/// The firmware class `lith.lapis.LithProxy` (crates/lapis-host/android/lith/lapis/LithProxy.java).
pub const FIRMWARE: &str = "lith/lapis/LithProxy";
pub(crate) const KIND_LISTENER: i32 = 0;

pub struct Bridge {
    pub(crate) vm: Vm,
    // held so the class, and the natives registered on it, stay loaded
    _firmware: G,
    loader: G,
    class_class: G,
    for_name: usize,
    table: RwLock<Table>,
    classes: Mutex<HashMap<String, G>>,
    ids: Mutex<HashMap<String, usize>>,
    handles: Mutex<HashMap<u64, Arc<Object>>>,
    /// By the token its proxy carries (callback ids repeat from thread to thread).
    callbacks: Mutex<HashMap<u64, Callback>>,
    pending: Mutex<HashMap<u64, Pending>>,
    next: AtomicU64,
    sources: Sources,
    main_handler: Mutex<Option<G>>,
    suspended: Mutex<Option<G>>,
}

fn null() -> JObject {
    std::ptr::null_mut()
}

pub(crate) fn box_class(k: u8) -> &'static str {
    match k {
        b'Z' => "java/lang/Boolean",
        b'B' => "java/lang/Byte",
        b'C' => "java/lang/Character",
        b'S' => "java/lang/Short",
        b'I' => "java/lang/Integer",
        b'J' => "java/lang/Long",
        b'F' => "java/lang/Float",
        _ => "java/lang/Double",
    }
}
fn unbox_name(k: u8) -> &'static str {
    match k {
        b'Z' => "booleanValue",
        b'B' => "byteValue",
        b'C' => "charValue",
        b'S' => "shortValue",
        b'I' => "intValue",
        b'J' => "longValue",
        b'F' => "floatValue",
        _ => "doubleValue",
    }
}

/// The least number of wire bytes a value of `c` takes (bounds a count before anything is allocated).
fn min_wire(c: &Conv) -> usize {
    match c {
        Conv::Prim(k) | Conv::Box(k) => width(*k),
        Conv::Opt(_) => 1,
        Conv::Enum(..) => 4,
        Conv::Handle(..) => 5,
        Conv::Void => 0,
        _ => 8,
    }
}

fn is_prim_desc(d: &str) -> Option<u8> {
    match d.as_bytes() {
        [k] if PRIM_ORDER.contains(k) => Some(*k),
        _ => None,
    }
}

/// The ids a request carries.
#[derive(Default)]
struct Named {
    callbacks: Vec<u64>,
    handles: Vec<u64>,
    suspend: Option<String>,
}

/// Appends the ids in one operation's arguments, reading past the rest.
fn named_by(m: &Method, rd: &mut Rd, named: &mut Named) -> R<()> {
    m.this.iter().chain(&m.args).try_for_each(|c| named_in(c, rd, named))
}

fn named_in(c: &Conv, rd: &mut Rd, named: &mut Named) -> R<()> {
    match c {
        Conv::Void => {}
        Conv::Prim(k) | Conv::Box(k) => drop(rd.take(width(*k))?),
        Conv::Str | Conv::CharSequence | Conv::Bytes => drop(rd.bytes()?),
        Conv::Enum(..) => drop(rd.u32()?),
        Conv::Handle(..) => match rd.u8()? {
            0 => named.handles.push(rd.u64()?),
            _ => drop(rd.u32()?),
        },
        Conv::Opt(of) => {
            if rd.u8()? == 1 {
                named_in(of, rd, named)?;
            }
        }
        Conv::Array(_, of) | Conv::List(_, of) => {
            for _ in 0..rd.count(min_wire(of))? {
                named_in(of, rd, named)?;
            }
        }
        Conv::Map(_, k, v) => {
            for _ in 0..rd.count(min_wire(k) + min_wire(v))? {
                named_in(k, rd, named)?;
                named_in(v, rd, named)?;
            }
        }
        Conv::Proxy(_) => named.callbacks.push(rd.u64()?),
    }
    Ok(())
}

impl Bridge {
    /// Resolves the firmware class on a thread whose class loader sees app classes (JNI_OnLoad) and registers its natives.
    pub(crate) fn new(vm: Vm, env: Env) -> R<Bridge> {
        let fw = env.find_class(FIRMWARE);
        if fw.is_null() {
            env.take_exception();
            return Err(Fail::new("UNSUPPORTED_OS", format!("the firmware class {FIRMWARE} is not in the app")));
        }
        if !unsafe { env.register_natives(fw, &super::natives::table()) } {
            env.take_exception();
            return Err(Fail::internal("RegisterNatives failed for the firmware class"));
        }
        let class_class = env.find_class("java/lang/Class");
        if class_class.is_null() {
            env.take_exception();
            return Err(Fail::internal("cannot resolve java.lang.Class"));
        }
        let get_loader = unsafe { env.method_id(class_class, "getClassLoader", "()Ljava/lang/ClassLoader;", false) };
        let for_name = unsafe { env.method_id(class_class, "forName", "(Ljava/lang/String;ZLjava/lang/ClassLoader;)Ljava/lang/Class;", true) };
        if get_loader.is_null() || for_name.is_null() {
            env.take_exception();
            return Err(Fail::internal("java.lang.Class has no getClassLoader / forName"));
        }
        let loader = unsafe { env.call(b'L', fw, get_loader, &[]) };
        if let Some(_t) = env.take_exception() {
            return Err(Fail::internal("Class.getClassLoader threw"));
        }
        // SAFETY of the union read: Call*Object* wrote `l`.
        let loader = unsafe { loader.l };
        Ok(Bridge {
            vm,
            _firmware: G::of(unsafe { env.new_global(fw) }),
            loader: G::of(unsafe { env.new_global(loader) }),
            class_class: G::of(unsafe { env.new_global(class_class) }),
            for_name: for_name as usize,
            table: RwLock::default(),
            classes: Mutex::default(),
            ids: Mutex::default(),
            handles: Mutex::default(),
            callbacks: Mutex::default(),
            pending: Mutex::default(),
            next: AtomicU64::new(1),
            sources: Sources::default(),
            main_handler: Mutex::new(None),
            suspended: Mutex::new(None),
        })
    }

    pub fn load(&self, text: &str) -> Result<(), String> {
        self.table.write().load(text)
    }
    pub fn set_sink(&self, sink: Arc<dyn Sink>) {
        if self.sources.open(sink) {
            self.forget_unheard();
        }
    }
    pub fn clear_sink(&self, sink: &Arc<dyn Sink>) {
        self.sources.close(sink);
        self.forget_unheard();
    }
    /// Drops the registrations whose listener is gone: their proxies then call nobody, and the firmware is told, so that it
    /// lets go of what it keeps for one listener alone.
    fn forget_unheard(&self) {
        let mut gone = Vec::new();
        self.callbacks.lock().retain(|&token, c| {
            let heard = self.sources.listening(&c.source).is_some();
            if !heard {
                gone.push(token);
            }
            heard
        });
        if gone.is_empty() {
            return;
        }
        // outside the lock: Java may call back. A thread without an env, or a throw, leaves the rest as it is
        let Ok(env) = super::env_of(self.vm) else { return };
        for token in gone {
            let mut id = JValue::ZERO;
            id.j = token as i64;
            let _ = self.invoke_static(env, FIRMWARE, "unheard", "(J)V", &[id]);
        }
    }
    /// Listener proxies a thread hears (tests).
    pub fn live_callbacks(&self) -> usize {
        self.callbacks.lock().len()
    }
    fn token(&self) -> u64 {
        self.next.fetch_add(1, Ordering::Relaxed)
    }
    fn method(&self, id: &str) -> R<Arc<Method>> {
        self.table.read().methods.get(id).cloned()
            .ok_or_else(|| Fail::internal(format!("{id}: not in a loaded JNI table")))
    }
    pub fn live_handles(&self) -> usize {
        self.handles.lock().len()
    }

    // ---- exceptions -------------------------------------------------------------------------------------------------

    /// The pending Java exception as a reply error.
    fn check(&self, env: Env) -> R<()> {
        match env.take_exception() {
            None => Ok(()),
            Some(t) => Err(self.describe(env, t)),
        }
    }
    pub(crate) fn describe(&self, env: Env, t: JObject) -> Fail {
        let is = |name: &str| {
            let c = env.find_class(name);
            let r = !c.is_null() && unsafe { env.instance_of(t, c) };
            env.take_exception();
            r
        };
        let code = if is("java/lang/SecurityException") {
            "PERMISSION_DENIED"
        } else if ["java/lang/ClassNotFoundException", "java/lang/NoClassDefFoundError", "java/lang/NoSuchMethodError", "java/lang/NoSuchFieldError"].iter().any(|c| is(c)) {
            "UNSUPPORTED_OS"
        } else {
            "INTERNAL"
        };
        let obj = env.find_class("java/lang/Object");
        let to_string = if obj.is_null() {
            null()
        } else {
            unsafe { env.method_id(obj, "toString", "()Ljava/lang/String;", false) }
        };
        if to_string.is_null() {
            env.take_exception();
            return Fail::new(code, "a Java exception (toString unavailable)".to_string());
        }
        let text = unsafe { env.call(b'L', t, to_string, &[]) };
        // SAFETY of the union read: CallObjectMethodA wrote `l`.
        let text = unsafe { text.l };
        let message = if env.take_exception().is_some() || text.is_null() {
            "a Java exception (toString threw)".to_string()
        } else {
            String::from_utf16_lossy(&unsafe { env.string_units(text) })
        };
        Fail::new(code, message)
    }

    // ---- classes and member ids ---------------------------------------------------------------------------------------

    /// A class by internal name (`a/b/C$D`, or an array descriptor `[I`), through the app class loader, cached.
    pub(crate) fn class(&self, env: Env, name: &str) -> R<JObject> {
        if let Some(g) = self.classes.lock().get(name) {
            return Ok(g.obj());
        }
        let dotted: Vec<u16> = name.replace('/', ".").encode_utf16().collect();
        let s = env.new_string(&dotted);
        let mut init = JValue::ZERO;
        init.z = 0;
        let c = unsafe { env.call_static(b'L', self.class_class.obj(), self.for_name as JMethodId, &[JValue::obj(s), init, JValue::obj(self.loader.obj())]) };
        unsafe { env.delete_local(s) };
        self.check(env)?;
        // SAFETY of the union read: CallStaticObjectMethodA wrote `l`.
        let c = unsafe { c.l };
        if c.is_null() {
            return Err(Fail::new("UNSUPPORTED_OS", format!("class {name} not found")));
        }
        let g = G::of(unsafe { env.new_global(c) });
        unsafe { env.delete_local(c) };
        self.classes.lock().insert(name.to_owned(), g);
        Ok(g.obj())
    }
    fn member(&self, env: Env, class: &str, name: &str, desc: &str, is_static: bool, field: bool) -> R<(JObject, usize)> {
        let cls = self.class(env, class)?;
        let key = format!("{}{class}\0{name}\0{desc}\0{is_static}", if field { 'f' } else { 'm' });
        if let Some(&id) = self.ids.lock().get(&key) {
            return Ok((cls, id));
        }
        let id = if field {
            unsafe { env.field_id(cls, name, desc, is_static) }
        } else {
            unsafe { env.method_id(cls, name, desc, is_static) }
        };
        self.check(env)?;
        if id.is_null() {
            return Err(Fail::new("UNSUPPORTED_OS", format!("{class}.{name}{desc} not found")));
        }
        self.ids.lock().insert(key, id as usize);
        Ok((cls, id as usize))
    }
    fn mid(&self, env: Env, class: &str, name: &str, desc: &str, is_static: bool) -> R<(JObject, JMethodId)> {
        self.member(env, class, name, desc, is_static, false).map(|(c, m)| (c, m as JMethodId))
    }
    fn invoke_obj(&self, env: Env, class: &str, obj: JObject, name: &str, desc: &str, args: &[JValue]) -> R<JValue> {
        let (_, m) = self.mid(env, class, name, desc, false)?;
        let v = unsafe { env.call(ret_kind(desc), obj, m, args) };
        self.check(env)?;
        Ok(v)
    }
    fn invoke_static(&self, env: Env, class: &str, name: &str, desc: &str, args: &[JValue]) -> R<JValue> {
        let (c, m) = self.mid(env, class, name, desc, true)?;
        let v = unsafe { env.call_static(ret_kind(desc), c, m, args) };
        self.check(env)?;
        Ok(v)
    }
    fn construct(&self, env: Env, class: &str, desc: &str, args: &[JValue]) -> R<JObject> {
        let (c, m) = self.mid(env, class, "<init>", desc, false)?;
        let o = unsafe { env.new_object(c, m, args) };
        self.check(env)?;
        Ok(o)
    }

    // ---- wire → JVM ---------------------------------------------------------------------------------------------------

    fn write_value(&self, env: Env, c: &Conv, rd: &mut Rd, held: &mut Held) -> R<JValue> {
        match c {
            Conv::Prim(k) => rd.prim(*k),
            Conv::Void => Err(Fail::internal("a void argument")),
            _ => Ok(JValue::obj(self.write_obj(env, c, rd, held)?)),
        }
    }

    fn jstring(&self, env: Env, units: &[u16]) -> R<JObject> {
        let o = env.new_string(units);
        self.check(env)?;
        Ok(o)
    }

    fn write_obj(&self, env: Env, c: &Conv, rd: &mut Rd, held: &mut Held) -> R<JObject> {
        Ok(match c {
            Conv::Prim(k) | Conv::Box(k) => {
                let v = rd.prim(*k)?;
                let cls = box_class(*k);
                let desc = format!("({})L{cls};", *k as char);
                // SAFETY of the union read: valueOf returns an object.
                unsafe { self.invoke_static(env, cls, "valueOf", &desc, &[v])?.l }
            }
            Conv::Str | Conv::CharSequence => self.jstring(env, &rd.utf16()?)?,
            Conv::Bytes => {
                let b = rd.bytes()?;
                self.prim_array(env, b'B', b.len(), b)?
            }
            Conv::Opt(inner) => match rd.u8()? {
                0 => null(),
                1 => self.write_obj(env, inner, rd, held)?,
                t => return Err(Fail::internal(format!("bincode: invalid option tag {t}"))),
            },
            Conv::Array(elem, of) => {
                let n = rd.count(min_wire(of))?;
                if let Some(k) = is_prim_desc(elem) {
                    let raw = rd.take(n * width(k))?;
                    if k == b'Z' && raw.iter().any(|&z| z > 1) {
                        return Err(Fail::internal("bincode: a bool is 0 or 1"));
                    }
                    self.prim_array(env, k, n, raw)?
                } else {
                    let class = elem.strip_prefix('L').and_then(|e| e.strip_suffix(';')).unwrap_or(elem);
                    let cls = self.class(env, class)?;
                    let a = unsafe { env.new_object_array(n, cls) };
                    self.check(env)?;
                    for i in 0..n {
                        let o = self.write_obj(env, of, rd, held)?;
                        unsafe { env.array_set(a, i, o) };
                        self.check(env)?;
                        self.drop_local(env, of, o);
                    }
                    a
                }
            }
            Conv::List(class, of) => {
                let n = rd.count(min_wire(of))?;
                let list = self.construct(env, class, "()V", &[])?;
                for _ in 0..n {
                    let o = self.write_obj(env, of, rd, held)?;
                    self.invoke_obj(env, class, list, "add", "(Ljava/lang/Object;)Z", &[JValue::obj(o)])?;
                    self.drop_local(env, of, o);
                }
                list
            }
            Conv::Map(class, kc, vc) => {
                let n = rd.count(min_wire(kc) + min_wire(vc))?;
                let map = self.construct(env, class, "()V", &[])?;
                for _ in 0..n {
                    let k = self.write_obj(env, kc, rd, held)?;
                    let v = self.write_obj(env, vc, rd, held)?;
                    let old = self.invoke_obj(env, class, map, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", &[JValue::obj(k), JValue::obj(v)])?;
                    // SAFETY of the union read: put returns an object.
                    let old = unsafe { old.l };
                    if !old.is_null() {
                        unsafe { env.delete_local(old) };
                    }
                    self.drop_local(env, kc, k);
                    self.drop_local(env, vc, v);
                }
                map
            }
            Conv::Handle(..) => match rd.u8()? {
                0 => {
                    let id = rd.u64()?;
                    self.object(id, held)?
                }
                1 => {
                    let i = rd.u32()? as usize;
                    held.slots.get(i).and_then(Option::as_ref)
                        .ok_or_else(|| Fail::internal(format!("batch slot {i} is not an earlier handle result")))?.global.obj()
                }
                t => return Err(Fail::internal(format!("bindgen: invalid handle tag {t}"))),
            },
            Conv::Enum(class, cases) => {
                let tag = rd.u32()? as usize;
                let case = cases.get(tag).ok_or_else(|| Fail::internal(format!("bincode: invalid {class} tag {tag}")))?;
                let (cls, f) = self.member(env, class, case, &format!("L{class};"), true, true)?;
                let v = unsafe { env.get_field(b'L', cls, f as JObject, true) };
                self.check(env)?;
                // SAFETY of the union read: GetStaticObjectField wrote `l`.
                unsafe { v.l }
            }
            Conv::Proxy(spec) => {
                let id = rd.u64()?;
                let token = self.token();
                let callback = Callback { id, params: Arc::new(spec.params.clone()), source: held.source.clone() };
                {
                    // under the lock `forget_unheard` takes: a listener closed meanwhile is seen here or there
                    let mut callbacks = self.callbacks.lock();
                    if self.sources.listening(&callback.source).is_some() {
                        callbacks.insert(token, callback);
                    }
                }
                let proxy = self.listener(env, spec, token).inspect_err(|_| {
                    self.callbacks.lock().remove(&token);
                })?;
                held.made.push((id, token));
                proxy
            }
            Conv::Void => return Err(Fail::internal("a void value")),
        })
    }

    /// The Java proxy of callback `token`.
    fn listener(&self, env: Env, spec: &ProxySpec, token: u64) -> R<JObject> {
        let iface = self.class(env, &spec.interface)?;
        let name = self.jstring(env, &spec.method.encode_utf16().collect::<Vec<_>>())?;
        let mut idv = JValue::ZERO;
        idv.j = token as i64;
        let p = self.invoke_static(env, FIRMWARE, "listener", "(Ljava/lang/Class;Ljava/lang/String;J)Ljava/lang/Object;", &[JValue::obj(iface), JValue::obj(name), idv])?;
        unsafe { env.delete_local(name) };
        // SAFETY of the union read: listener returns an object.
        Ok(unsafe { p.l })
    }

    /// Reports the callbacks of a failed request as dropped, each once: its caller got no registration it could close. The
    /// proxies it made call nobody from here on (Java may still hold them), those it did not get to have nothing else that
    /// reports them. `scan` reads the request's callback ids again (up to where it is malformed).
    fn drop_callbacks(&self, request: &[u8], held: &mut Held, scan: impl FnOnce(&mut Rd, &mut Named) -> R<()>) {
        let mut named = Named::default();
        let _ = scan(&mut Rd::new(request), &mut named);
        let mut ids = named.callbacks;
        for (id, token) in std::mem::take(&mut held.made).into_iter().rev() {
            // gone already: Java collected the proxy, which reported it
            if self.callbacks.lock().remove(&token).is_none() {
                ids.retain(|&x| x != id);
            }
        }
        if let Some(sink) = self.sources.listening(&held.source) {
            ids.into_iter().for_each(|id| sink.dropped(id));
        }
    }

    /// The reply `write` writes, or its error once the handles made on the way are closed.
    fn reply(&self, write: impl FnOnce(&mut Reply) -> R<()>) -> R<Vec<u8>> {
        let mut w = Reply { bridge: self, w: Wr::default(), handles: Vec::new() };
        write(&mut w)?;
        Ok(w.finish())
    }

    /// Deletes a local ref an argument conversion made (handles and cached enum constants are not local to us).
    fn drop_local(&self, env: Env, c: &Conv, o: JObject) {
        if !o.is_null() && !matches!(c, Conv::Handle(..)) && !matches!(c, Conv::Opt(i) if matches!(**i, Conv::Handle(..))) {
            unsafe { env.delete_local(o) };
        }
    }

    fn prim_array(&self, env: Env, k: u8, n: usize, raw: &[u8]) -> R<JObject> {
        let a = env.new_prim_array(k, n);
        self.check(env)?;
        // an aligned copy: JNI reads the region as jint / jlong / … (the wire is little-endian, as are Android ABIs)
        let mut buf = vec![0u64; raw.len().div_ceil(8)];
        // the destination has room for raw.len() bytes
        unsafe { std::ptr::copy_nonoverlapping(raw.as_ptr(), buf.as_mut_ptr().cast::<u8>(), raw.len()) };
        unsafe { env.prim_region_set(k, a, n, buf.as_ptr().cast()) };
        self.check(env)?;
        Ok(a)
    }

    // ---- JVM → wire ---------------------------------------------------------------------------------------------------

    fn read_value(&self, env: Env, c: &Conv, v: JValue, w: &mut Reply) -> R<()> {
        match c {
            Conv::Prim(k) => {
                w.prim(*k, v);
                Ok(())
            }
            Conv::Void => Ok(()),
            // SAFETY of the union read: an object-typed call wrote `l`.
            _ => self.read_obj(env, c, unsafe { v.l }, w),
        }
    }

    fn to_array(&self, env: Env, o: JObject) -> R<JObject> {
        // SAFETY of the union read: toArray returns an object.
        Ok(unsafe { self.invoke_obj(env, "java/util/Collection", o, "toArray", "()[Ljava/lang/Object;", &[])?.l })
    }

    fn read_obj(&self, env: Env, c: &Conv, o: JObject, w: &mut Reply) -> R<()> {
        if o.is_null() {
            if matches!(c, Conv::Opt(_)) {
                w.u8(0);
                return Ok(());
            }
            return Err(Fail::internal("null where the declaration says non-null"));
        }
        match c {
            Conv::Opt(inner) => {
                w.u8(1);
                self.read_obj(env, inner, o, w)?;
            }
            Conv::Prim(k) | Conv::Box(k) => {
                let v = self.invoke_obj(env, box_class(*k), o, unbox_name(*k), &format!("(){}", *k as char), &[])?;
                w.prim(*k, v);
            }
            Conv::Str => w.utf16(&unsafe { env.string_units(o) }),
            Conv::CharSequence => {
                // SAFETY of the union read: toString returns an object.
                let s = unsafe { self.invoke_obj(env, "java/lang/Object", o, "toString", "()Ljava/lang/String;", &[])?.l };
                if s.is_null() {
                    return Err(Fail::internal("CharSequence.toString returned null"));
                }
                w.utf16(&unsafe { env.string_units(s) });
                unsafe { env.delete_local(s) };
            }
            Conv::Bytes => {
                let n = unsafe { env.array_len(o) };
                w.u64(n as u64);
                self.read_prims(env, b'B', o, n, w)?;
            }
            Conv::Array(elem, of) => {
                let n = unsafe { env.array_len(o) };
                w.u64(n as u64);
                if let Some(k) = is_prim_desc(elem) {
                    self.read_prims(env, k, o, n, w)?;
                } else {
                    self.read_elements(env, of, o, n, w)?;
                }
            }
            Conv::List(_, of) => {
                let a = self.to_array(env, o)?;
                let n = unsafe { env.array_len(a) };
                w.u64(n as u64);
                self.read_elements(env, of, a, n, w)?;
                unsafe { env.delete_local(a) };
            }
            Conv::Map(_, kc, vc) => {
                // SAFETY of the union read: entrySet returns an object.
                let set = unsafe { self.invoke_obj(env, "java/util/Map", o, "entrySet", "()Ljava/util/Set;", &[])?.l };
                let a = self.to_array(env, set)?;
                let n = unsafe { env.array_len(a) };
                w.u64(n as u64);
                for i in 0..n {
                    let e = unsafe { env.array_get(a, i) };
                    self.check(env)?;
                    for (getter, conv) in [("getKey", kc), ("getValue", vc)] {
                        // SAFETY of the union read: getKey / getValue return objects.
                        let x = unsafe { self.invoke_obj(env, "java/util/Map$Entry", e, getter, "()Ljava/lang/Object;", &[])?.l };
                        self.read_obj(env, conv, x, w)?;
                        if !x.is_null() {
                            unsafe { env.delete_local(x) };
                        }
                    }
                    unsafe { env.delete_local(e) };
                }
                unsafe { env.delete_local(a) };
                unsafe { env.delete_local(set) };
            }
            Conv::Handle(class, cast) => {
                if *cast {
                    let cls = self.class(env, class)?;
                    // SAFETY: `cls` is a live global class ref and `o` a live non-null object of this call.
                    if !unsafe { env.instance_of(o, cls) } {
                        return Err(Fail::new("UNSUPPORTED_OS", format!("the object is not a {}", class.replace('/', "."))));
                    }
                }
                let raw = unsafe { env.new_global(o) };
                if raw.is_null() {
                    env.take_exception();
                    return Err(Fail::internal("NewGlobalRef failed (out of memory)"));
                }
                let id = self.token();
                let object = Object { vm: self.vm, global: G::of(raw) };
                self.handles.lock().insert(id, Arc::new(object));
                w.handles.push(id);
                w.u8(0);
                w.u64(id);
            }
            Conv::Enum(class, cases) => {
                // by name, as it is written: the device's declaration order need not be the compile SDK's
                // SAFETY of the union read: name returns an object.
                let s = unsafe { self.invoke_obj(env, "java/lang/Enum", o, "name", "()Ljava/lang/String;", &[])?.l };
                let name = String::from_utf16_lossy(&unsafe { env.string_units(s) });
                unsafe { env.delete_local(s) };
                let tag = cases.iter().position(|c| *c == name).ok_or_else(|| Fail::internal(format!("{class}: {name} is not a projected case")))?;
                w.u32(tag as u32);
            }
            Conv::Proxy(_) | Conv::Void => return Err(Fail::internal("a callback or void cannot be read back")),
        }
        Ok(())
    }

    fn read_elements(&self, env: Env, of: &Conv, a: JObject, n: usize, w: &mut Reply) -> R<()> {
        for i in 0..n {
            let e = unsafe { env.array_get(a, i) };
            self.check(env)?;
            self.read_obj(env, of, e, w)?;
            if !e.is_null() {
                unsafe { env.delete_local(e) };
            }
        }
        Ok(())
    }

    fn read_prims(&self, env: Env, k: u8, a: JObject, n: usize, w: &mut Wr) -> R<()> {
        let bytes = n * width(k);
        let mut buf = vec![0u64; bytes.div_ceil(8)];
        // The aligned buffer covers n elements of the primitive kind read from the array descriptor.
        unsafe { env.prim_region_get(k, a, n, buf.as_mut_ptr().cast()) };
        self.check(env)?;
        // buf holds `bytes` initialized bytes
        let raw = unsafe { std::slice::from_raw_parts(buf.as_ptr().cast::<u8>(), bytes) };
        if k == b'Z' {
            w.0.extend(raw.iter().map(|&z| (z != 0) as u8));
        } else {
            w.0.extend_from_slice(raw);
        }
        Ok(())
    }

    // ---- handles ------------------------------------------------------------------------------------------------------

    /// The object behind handle `id`, held by the call from here on.
    fn object(&self, id: u64, held: &mut Held) -> R<JObject> {
        if let Some(o) = held.objects.get(&id) {
            return Ok(o.global.obj());
        }
        let o = self.handles.lock().get(&id).cloned().ok_or_else(|| Fail::internal(format!("handle {id} is closed")))?;
        let object = o.global.obj();
        held.objects.insert(id, o);
        Ok(object)
    }

    /// What a request holds before it is read: where its callbacks go.
    fn unnamed(&self) -> Held {
        Held { source: self.sources.current(), ..Held::default() }
    }

    /// The live objects `request` names (`scan` reads it up to where it is malformed).
    fn hold(&self, request: &[u8], scan: impl FnOnce(&mut Rd, &mut Named) -> R<()>) -> Held {
        let mut named = Named::default();
        let _ = scan(&mut Rd::new(request), &mut named);
        let handles = self.handles.lock();
        let objects = named.handles.into_iter().filter_map(|id| Some((id, handles.get(&id)?.clone()))).collect();
        Held { objects, suspend: named.suspend, ..self.unnamed() }
    }

    fn named_by_batch(&self, rd: &mut Rd, named: &mut Named) -> R<()> {
        while rd.u8()? == 1 {
            let m = self.method(rd.str()?)?;
            if m.suspend && named.suspend.is_none() {
                named.suspend = Some(m.id.clone());
            }
            named_by(&m, rd, named)?;
        }
        Ok(())
    }

    // ---- dispatch -----------------------------------------------------------------------------------------------------

    /// Performs `m` with the arguments `rd` holds and writes its result. A suspend method takes `done` and completes through
    /// it instead (now or when its continuation resumes). When `single` is true, validates `rd.end()` before invoking Java.
    fn invoke(&self, env: Env, m: &Arc<Method>, rd: &mut Rd, single: bool, held: &mut Held, done: &mut Option<Done>, w: &mut Reply) -> R<()> {
        let this = match &m.this {
            Some(c) => self.write_obj(env, c, rd, held)?,
            None => null(),
        };
        let mut args = Vec::with_capacity(m.args.len() + 1);
        for c in &m.args {
            args.push(self.write_value(env, c, rd, held)?);
        }
        if single {
            rd.end()?;
        }
        let mut token = None;
        if m.suspend {
            let t = self.token();
            let d = done.take().ok_or_else(|| Fail::internal(format!("{}: a suspend method is called with callAsync", m.id)))?;
            self.pending.lock().insert(t, Pending::Resume(m.clone(), d));
            token = Some(t);
            let mut tv = JValue::ZERO;
            tv.j = t as i64;
            match self.invoke_static(env, FIRMWARE, "continuation", "(J)Ljava/lang/Object;", &[tv]) {
                Ok(c) => args.push(c),
                Err(e) => return Err(self.unpend(t, done, e)),
            }
        }
        let kind = ret_kind(&m.desc);
        let result = (|| -> R<JValue> {
            Ok(match m.call {
                CallKind::Virtual => {
                    let (_, mid) = self.mid(env, &m.class, &m.name, &m.desc, false)?;
                    unsafe { env.call(kind, this, mid, &args) }
                }
                CallKind::Static => {
                    let (c, mid) = self.mid(env, &m.class, &m.name, &m.desc, true)?;
                    unsafe { env.call_static(kind, c, mid, &args) }
                }
                CallKind::New => JValue::obj(self.construct(env, &m.class, &m.desc, &args)?),
                CallKind::Companion => {
                    let (holder, field) = m.via.as_ref().expect("checked when the table was read");
                    let (hc, f) = self.member(env, holder, field, &format!("L{};", m.class), true, true)?;
                    let recv = unsafe { env.get_field(b'L', hc, f as JObject, true) };
                    self.check(env)?;
                    // SAFETY of the union read: GetStaticObjectField wrote `l`.
                    let recv = unsafe { recv.l };
                    if recv.is_null() {
                        return Err(Fail::internal(format!("{holder}.{field} is null")));
                    }
                    let (_, mid) = self.mid(env, &m.class, &m.name, &m.desc, false)?;
                    unsafe { env.call(kind, recv, mid, &args) }
                }
                CallKind::Get | CallKind::GetStatic => {
                    let st = m.call == CallKind::GetStatic;
                    let (c, f) = self.member(env, &m.class, &m.name, &m.desc, st, true)?;
                    unsafe { env.get_field(kind, if st { c } else { this }, f as JObject, st) }
                }
                CallKind::Put | CallKind::PutStatic => {
                    let st = m.call == CallKind::PutStatic;
                    let (c, f) = self.member(env, &m.class, &m.name, &m.desc, st, true)?;
                    unsafe { env.set_field(kind, if st { c } else { this }, f as JObject, st, args[0]) };
                    JValue::ZERO
                }
            })
        })();
        let checked = result.and_then(|v| self.check(env).map(|_| v));
        let Some(t) = token else {
            let v = checked?;
            let returns = if matches!(m.call, CallKind::Put | CallKind::PutStatic) { &Conv::Void } else { &m.returns };
            return self.read_value(env, returns, v, w);
        };
        let v = match checked {
            Ok(v) => v,
            Err(e) => return Err(self.unpend(t, done, e)),
        };
        // SAFETY of the union read: a suspend method returns Object.
        let r = unsafe { v.l };
        if self.is_suspended(env, r) {
            return Ok(());
        }
        // completed without suspending: the value is the result (boxed)
        let p = self.pending.lock().remove(&t);
        if let Some(Pending::Resume(m, d)) = p {
            d(envelope(self.reply(|w| self.read_obj_or_unit(env, &m.returns, r, w))));
        }
        Ok(())
    }

    /// Takes back the pending continuation of a suspend call that failed before suspending: its `done` answers the error.
    fn unpend(&self, t: u64, done: &mut Option<Done>, e: Fail) -> Fail {
        if let Some(Pending::Resume(_, d)) = self.pending.lock().remove(&t) {
            *done = Some(d);
        }
        e
    }

    fn read_obj_or_unit(&self, env: Env, c: &Conv, o: JObject, w: &mut Reply) -> R<()> {
        if matches!(c, Conv::Void) { Ok(()) } else { self.read_obj(env, c, o, w) }
    }

    fn is_suspended(&self, env: Env, r: JObject) -> bool {
        if r.is_null() {
            return false;
        }
        let marker = {
            let mut s = self.suspended.lock();
            if s.is_none() {
                const C: &str = "kotlin/coroutines/intrinsics/CoroutineSingletons";
                if let Ok((c, f)) = self.member(env, C, "COROUTINE_SUSPENDED", &format!("L{C};"), true, true) {
                    let v = unsafe { env.get_field(b'L', c, f as JObject, true) };
                    // SAFETY of the union read: GetStaticObjectField wrote `l`.
                    let v = unsafe { v.l };
                    if env.take_exception().is_none() && !v.is_null() {
                        *s = Some(G::of(unsafe { env.new_global(v) }));
                    }
                }
                env.take_exception();
            }
            *s
        };
        marker.is_some_and(|g| unsafe { env.same(r, g.obj()) })
    }

    fn framed<T>(&self, env: Env, f: impl FnOnce() -> R<T>) -> R<T> {
        if !env.push_frame(32) {
            env.take_exception();
            return Err(Fail::internal("PushLocalFrame failed (out of memory)"));
        }
        struct Pop(Env);
        impl Drop for Pop {
            fn drop(&mut self) {
                self.0.pop_frame();
            }
        }
        let _pop = Pop(env);
        f()
    }

    /// One method call on the calling thread: the reply envelope.
    pub fn call(&self, env: Env, id: &str, request: &[u8]) -> Vec<u8> {
        let r = (|| {
            let m = self.method(id)?;
            if m.main || m.suspend {
                return Err(Fail::internal(format!("{id}: a main-thread or suspend method is called with callAsync")));
            }
            let mut held = self.unnamed();
            self.framed(env, || {
                let mut rd = Rd::new(request);
                self.reply(|w| self.invoke(env, &m, &mut rd, true, &mut held, &mut None, w))
            })
            .inspect_err(|_| self.drop_callbacks(request, &mut held, |rd, named| named_by(&m, rd, named)))
        })();
        envelope(r)
    }

    /// A call completed through `done`: on the main thread when `main` (or the method says so), the reply when a
    /// suspend method's continuation resumes.
    fn call_async(self: &Arc<Self>, env: Env, id: String, request: Vec<u8>, main: bool, mut held: Held, done: Done) {
        let m = match self.method(&id) {
            Ok(m) => m,
            Err(e) => return done(envelope_err(&e)),
        };
        let on_main = main || m.main;
        // a suspend call is answered long after `invoke` returned
        let done: Done = if m.suspend {
            let until = held.clone();
            Box::new(move |reply| {
                drop(until);
                done(reply)
            })
        } else {
            done
        };
        let job: Job = Box::new(move |b: &Bridge, env: R<Env>| {
            let failed = |held: &mut Held| b.drop_callbacks(&request, held, |rd, named| named_by(&m, rd, named));
            let env = match env {
                Ok(env) => env,
                Err(e) => {
                    failed(&mut held);
                    drop(held);
                    return done(envelope_err(&e));
                }
            };
            let mut done = Some(done);
            let r = b.framed(env, || {
                let mut rd = Rd::new(&request);
                b.reply(|w| b.invoke(env, &m, &mut rd, true, &mut held, &mut done, w))
            });
            // a suspend call that started took `done`: its continuation answers
            if let Some(d) = done {
                let r = r.inspect_err(|_| failed(&mut held));
                drop(held);
                d(envelope(r));
            }
        });
        if on_main { self.post_main(env, job) } else { job(self, Ok(env)) }
    }

    /// An execBatch program (runtime/transport.ts): every operation in one local frame, results in order.
    fn batch(self: &Arc<Self>, env: Env, program: Vec<u8>, main: bool, mut held: Held, done: Done) {
        let job: Job = Box::new(move |b: &Bridge, env: R<Env>| {
            let failed = |held: &mut Held| {
                held.slots.clear();
                b.drop_callbacks(&program, held, |rd, named| b.named_by_batch(rd, named));
            };
            let env = match env {
                Ok(env) => env,
                Err(e) => {
                    failed(&mut held);
                    drop(held);
                    return done(envelope_err(&e));
                }
            };
            let r = b.framed(env, || -> R<Vec<u8>> {
                if let Some(id) = &held.suspend {
                    return Err(Fail::new("UNSUPPORTED_OPTION", format!("{id}: a suspend method cannot run in a batch")));
                }
                let mut rd = Rd::new(&program);
                b.reply(|w| {
                    loop {
                        match rd.u8()? {
                            0 => return rd.end(),
                            1 => {}
                            t => return Err(Fail::internal(format!("execBatch: invalid operation tag {t}"))),
                        }
                        let m = b.method(rd.str()?)?;
                        let at = w.0.len();
                        b.invoke(env, &m, &mut rd, false, &mut held, &mut None, w)?;
                        held.slots.push(b.result_handle(&m.returns, &w.0[at..]));
                    }
                })
            }).inspect_err(|_| failed(&mut held));
            drop(held);
            done(envelope(r))
        });
        if main { self.post_main(env, job) } else { job(self, Ok(env)) }
    }

    fn result_handle(&self, c: &Conv, bytes: &[u8]) -> Option<Arc<Object>> {
        let id = match (c, bytes) {
            (Conv::Handle(..), [0, rest @ ..]) => rest,
            (Conv::Opt(i), [1, 0, rest @ ..]) if matches!(**i, Conv::Handle(..)) => rest,
            _ => return None,
        };
        let id = u64::from_le_bytes(id.try_into().ok()?);
        self.handles.lock().get(&id).cloned()
    }

    /// Closes a handle: later calls are refused, and its object goes once the calls that hold it are answered.
    pub fn release(&self, handle: u64) {
        let object = self.handles.lock().remove(&handle);
        drop(object); // outside the lock: this may be the last holder
    }

    // ---- the main Looper ----------------------------------------------------------------------------------------------

    /// Runs `f` with the main thread's env from the main Looper (the same hop main-thread methods take); dropped when
    /// it cannot be posted.
    pub fn run_on_main(&self, env: Env, f: Box<dyn FnOnce(Env) + Send>) {
        self.post_main(env, Box::new(move |_, r| {
            if let Ok(e) = r {
                f(e)
            }
        }))
    }

    fn post_main(&self, env: Env, job: Job) {
        let t = self.token();
        self.pending.lock().insert(t, Pending::Main(job));
        let r = self.framed(env, || -> R<()> {
            let handler = {
                let mut h = self.main_handler.lock();
                match *h {
                    Some(g) => g.obj(),
                    None => {
                        // SAFETY of the union read: getMainLooper returns an object.
                        let looper = unsafe { self.invoke_static(env, "android/os/Looper", "getMainLooper", "()Landroid/os/Looper;", &[])?.l };
                        let o = self.construct(env, "android/os/Handler", "(Landroid/os/Looper;)V", &[JValue::obj(looper)])?;
                        let g = G::of(unsafe { env.new_global(o) });
                        *h = Some(g);
                        g.obj()
                    }
                }
            };
            let mut tv = JValue::ZERO;
            tv.j = t as i64;
            let runnable = self.invoke_static(env, FIRMWARE, "runnable", "(J)Ljava/lang/Runnable;", &[tv])?;
            let posted = self.invoke_obj(env, "android/os/Handler", handler, "post", "(Ljava/lang/Runnable;)Z", &[runnable])?;
            // SAFETY of the union read: post returns a boolean.
            if unsafe { posted.z } == 0 {
                return Err(Fail::internal("the main Looper is quitting"));
            }
            Ok(())
        });
        if let Err(e) = r {
            let job = self.pending.lock().remove(&t);
            if let Some(Pending::Main(job)) = job {
                job(self, Err(e));
            }
        }
    }

    // ---- natives (LithProxy) ------------------------------------------------------------------------------------------

    pub(crate) fn on_invoke(&self, env: Env, token: u64, args: JObject) {
        let Some(Callback { id, params, source }) = self.callbacks.lock().get(&token).cloned() else { return };
        let Some(sink) = self.sources.listening(&source) else { return };
        let r = self.framed(env, || -> R<Vec<u8>> {
            let n = if args.is_null() { 0 } else { unsafe { env.array_len(args) } };
            if n != params.len() {
                return Err(Fail::internal(format!("callback {id}: {n} arguments, the listener has {}", params.len())));
            }
            self.reply(|w| {
                for (i, c) in params.iter().enumerate() {
                    let e = unsafe { env.array_get(args, i) };
                    self.check(env)?;
                    self.read_obj(env, c, e, w)?;
                }
                Ok(())
            })
        });
        match r {
            Ok(bytes) => sink.callback(id, bytes),
            Err(f) => report(&format!("lith: the event of listener {id} was not delivered: {}", f.message)),
        }
    }

    pub(crate) fn on_run(&self, env: Env, token: u64) {
        let job = self.pending.lock().remove(&token);
        if let Some(Pending::Main(job)) = job {
            job(self, Ok(env));
        }
    }

    pub(crate) fn on_resume(&self, env: Env, token: u64, result: JObject) {
        let p = self.pending.lock().remove(&token);
        let Some(Pending::Resume(m, done)) = p else { return };
        let r = self.framed(env, || -> R<Vec<u8>> {
            let failure = self.class(env, "kotlin/Result$Failure")?;
            if !result.is_null() && unsafe { env.instance_of(result, failure) } {
                let (_, f) = self.member(env, "kotlin/Result$Failure", "exception", "Ljava/lang/Throwable;", false, true)?;
                let t = unsafe { env.get_field(b'L', result, f as JObject, false) };
                self.check(env)?;
                // SAFETY of the union read: GetObjectField wrote `l`.
                return Err(self.describe(env, unsafe { t.l }));
            }
            self.reply(|w| self.read_obj_or_unit(env, &m.returns, result, w))
        });
        done(envelope(r));
    }

    pub(crate) fn on_drop(&self, kind: i32, id: u64) {
        if kind == KIND_LISTENER {
            let callback = self.callbacks.lock().remove(&id);
            if let Some(c) = callback {
                if let Some(s) = self.sources.listening(&c.source) {
                    s.dropped(c.id);
                }
            }
        } else {
            let lost = Fail::internal("the Java side collected the runnable / continuation before it ran");
            let p = self.pending.lock().remove(&id);
            match p {
                Some(Pending::Resume(_, done)) => done(envelope_err(&lost)),
                Some(Pending::Main(job)) => job(self, Err(lost)),
                None => {}
            }
        }
    }
}

/// What `report` said (tests only).
#[cfg(test)]
pub(crate) static REPORTED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// A failure with no caller to answer: the platform log.
fn report(message: &str) {
    #[cfg(test)]
    REPORTED.lock().push(message.to_owned());
    #[cfg(target_os = "android")]
    {
        #[link(name = "log")]
        unsafe extern "C" {
            fn __android_log_write(priority: i32, tag: *const std::ffi::c_char, text: *const std::ffi::c_char) -> i32;
        }
        let text = std::ffi::CString::new(message.replace('\0', " ")).unwrap_or_default();
        // SAFETY: two NUL-terminated strings; 6 = ANDROID_LOG_ERROR.
        unsafe { __android_log_write(6, c"lith".as_ptr(), text.as_ptr()) };
    }
    #[cfg(not(target_os = "android"))]
    eprintln!("{message}");
}
