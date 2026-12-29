//! The WinRT dispatcher: performs a method id of the loaded `.winrt.gen.ts` tables with its Bincode-LE request. See
//! `mod.rs` for the entry points and `call.rs` for the one dynamic-signature call.
use super::call::{self, Arg, Flavor, HOST};
use super::delegate::GenericWinRtDelegate;
use super::own::{self, Boxed, Collection, Items};
use super::sta::StaQueue;
use super::sys::{self, Api, Com, HString, Hstring};
use super::table::{Abi, Kind, Member, Scalar, Seq, Table};
use super::wire::{envelope, envelope_err, Fail, Reader, Result, Writer};
use super::{Guid, Hresult, IID_IAGILE_OBJECT, S_OK};
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use parking_lot::{Mutex, RwLock};
use std::sync::{mpsc, Arc, OnceLock, Weak};

pub use crate::event_source::Sink;
use crate::event_source::{Source, Sources};

/// `CO_E_NOT_SUPPORTED_IN_MTA`: the class cannot be activated from a multithreaded apartment.
const E_NOT_SUPPORTED_IN_MTA: Hresult = 0x8000_001D_u32 as i32;

/// Whether a reply envelope is the error of an activation refused in the MTA.
fn refused_in_mta(reply: &[u8]) -> bool {
    if reply.first() != Some(&1) { return false; }
    let mut r = Reader::new(&reply[1..]);
    r.str().is_ok() && r.str().is_ok_and(|m| m.contains(&format!("0x{:08x}", E_NOT_SUPPORTED_IN_MTA as u32)))
}

/// Completes an asynchronous call with its reply envelope.
pub type Done = Box<dyn FnOnce(Vec<u8>) + Send>;

/// `IAsyncInfo` (`ErrorCode` is slot 8).
pub const IID_IASYNC_INFO: Guid = Guid::from_u128(0x00000036_0000_0000_c000_000000000046);
/// `IPropertyValueStatics` of `Windows.Foundation.PropertyValue` (boxes an `IReference<T>` argument).
pub const IID_IREFERENCE_U32: Guid = Guid::from_u128(0x513ef3af_e784_5325_a91e_97c2b8111cf3);
pub const IID_IPROPERTY_VALUE_STATICS: Guid = Guid::from_u128(0x629bdbc8_d932_4ff4_96b9_8d96c5c1e858);
pub const PROPERTY_VALUE: &str = "Windows.Foundation.PropertyValue";

const VECTOR_SIZE: usize = 7;
const VECTOR_GET_MANY: usize = 16;
const VECTOR_REPLACE_ALL: usize = 17;
const VIEW_GET_MANY: usize = 9;
const ITERABLE_FIRST: usize = 6;
const ITERATOR_CURRENT: usize = 6;
const ITERATOR_HAS_CURRENT: usize = 7;
const ITERATOR_MOVE_NEXT: usize = 8;
const ITERATOR_GET_MANY: usize = 9;
const PAIR_KEY: usize = 6;
const PAIR_VALUE: usize = 7;
const MAP_INSERT: usize = 10;
const MAP_CLEAR: usize = 12;
const REFERENCE_VALUE: usize = 6;

/// What lives while one call runs: strings, references and buffers its arguments point at.
struct Keep<'a> {
    strings: Vec<HString<'a>>,
    coms: Vec<Com>,
    buffers: Vec<Box<[u8]>>,
    /// `PWSTR` arguments (NUL-terminated) and `[In] T*` values (aligned).
    wide: Vec<Vec<u16>>,
    words: Vec<Vec<u64>>,
}
impl Keep<'_> {
    fn new() -> Self { Self { strings: Vec::new(), coms: Vec::new(), buffers: Vec::new(), wide: Vec::new(), words: Vec::new() } }
}

/// An aligned scratch buffer (an out-parameter, an array of elements).
fn scratch(size: usize) -> Vec<u64> { vec![0u64; size.div_ceil(8).max(1)] }
fn bytes_of(v: &mut [u64]) -> &mut [u8] {
    let n = v.len() * 8;
    // SAFETY: a u64 buffer viewed as its bytes.
    unsafe { std::slice::from_raw_parts_mut(v.as_mut_ptr().cast::<u8>(), n) }
}
fn word_at(mem: &[u8], at: usize, n: usize) -> u64 {
    let mut b = [0u8; 8];
    b[..n].copy_from_slice(&mem[at..at + n]);
    u64::from_le_bytes(b)
}
fn ptr_at(mem: &[u8], at: usize) -> *mut c_void { word_at(mem, at, std::mem::size_of::<usize>()) as usize as *mut c_void }
fn take_ptr(mem: &mut [u8], at: usize) -> *mut c_void {
    let p = ptr_at(mem, at);
    put(mem, at, 0, std::mem::size_of::<usize>());
    p
}
fn put(mem: &mut [u8], at: usize, v: u64, n: usize) { mem[at..at + n].copy_from_slice(&v.to_le_bytes()[..n]); }

fn check(hr: Hresult, what: &str) -> Result<()> { if hr < 0 { Err(Fail::hresult(hr, what)) } else { Ok(()) } }

/// The ids a request carries: a callback with what is left of the request where its id stands, and a handle.
#[derive(Default)]
struct Named {
    callbacks: Vec<(usize, u64)>,
    handles: Vec<u64>,
    asynchronous: Option<String>,
}
impl Named {
    /// Reads past a handle argument (`Bridge::handle_arg`).
    fn handle(&mut self, r: &mut Reader) -> Result<()> {
        match r.u8()? {
            0 => self.handles.push(r.u64()?),
            _ => drop(r.u32()?),
        }
        Ok(())
    }
}

/// The object behind a handle: its reference is given back when neither the handle table nor a call holds it any more, in
/// the STA when the handle was closed there, whichever thread lets go last.
struct Object {
    raw: *mut c_void,
    sta: AtomicBool,
    bridge: Weak<Bridge>,
}
// SAFETY: as `Com`: the dispatcher uses STA objects on the STA queue's thread only, and `drop` releases them there.
unsafe impl Send for Object {}
unsafe impl Sync for Object {}
impl Drop for Object {
    fn drop(&mut self) {
        // without the bridge its apartment is gone too: the process is ending
        let Some(b) = self.bridge.upgrade() else { return };
        let com = Com(self.raw);
        if (self.sta.load(Ordering::Acquire) || b.sta_only.load(Ordering::Acquire)) && !StaQueue::on_sta_thread() {
            // a job refused by a closing queue drops it here
            if let Ok(q) = b.sta() {
                let _ = q.post(Box::new(move || drop(com)));
            }
        }
    }
}

/// What a request names: its objects, held from the moment the call was issued until it is answered (closing a handle
/// meanwhile only takes it out of the table), and the object results of a batch by operation.
#[derive(Default)]
struct Held {
    objects: HashMap<u64, Arc<Object>>,
    slots: Vec<Option<u64>>,
    /// The first asynchronous method of a batch, which cannot wait for it: none of its operations runs.
    asynchronous: Option<String>,
    /// Where the callbacks of the call go, and the delegates made for them.
    source: Source,
    made: Mutex<Vec<Weak<Listener>>>,
}

/// A reply while it is written, with the handles made for it. [`Reply::finish`] hands both over; a reply dropped before
/// that (the request failed: its caller learns no handle) closes them, last first, on the thread that made them.
pub(super) struct Reply<'a> {
    bridge: &'a Bridge,
    w: Writer,
    handles: Vec<u64>,
}
impl Reply<'_> {
    fn finish(mut self) -> Writer {
        self.handles.clear();
        std::mem::take(&mut self.w)
    }
}
impl Drop for Reply<'_> {
    fn drop(&mut self) {
        while let Some(id) = self.handles.pop() {
            drop(self.bridge.take_handle(id));
        }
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
    /// Performs the call; `done` gets the reply.
    pub fn run(self, done: Done) {
        match self.work {
            Work::Method(method, request) => self.bridge.start(method, request, self.main, self.held, done),
            Work::Batch(program) => self.bridge.start_batch(program, self.main, self.held, done),
        }
    }
}

/// What a call produced: written into the reply, or an async operation still running.
enum Outcome {
    Now,
    Pending { op: Com, operation: bool, progress: bool, handler: Guid, of: Abi },
}

// GetMany transfers every returned element at once. Each pointer is
// cleared when its string, COM guard or handle takes ownership.
struct Batch<'a> {
    bridge: &'a Bridge,
    abi: &'a Abi,
    mem: &'a mut [u8],
    size: usize,
    count: usize,
    next: usize,
}
impl Drop for Batch<'_> {
    fn drop(&mut self) {
        for i in self.next..self.count {
            self.bridge.discard(self.abi, self.mem, i * self.size);
        }
    }
}

pub struct Bridge {
    pub api: Api,
    pub flavor: Flavor,
    table: RwLock<Table>,
    handles: Mutex<(HashMap<u64, Arc<Object>>, u64)>,
    sta: OnceLock<std::result::Result<StaQueue, String>>,
    /// Set by the first activation refused in the MTA: from then on every call runs on the STA thread (see `call`).
    sta_only: AtomicBool,
    sources: Sources,
    listeners: Mutex<Vec<Weak<Listener>>>,
    /// Agile activation factories by (class, interface): one reference each, released with the bridge.
    factories: Mutex<HashMap<(String, Guid), usize>>,
    me: Weak<Bridge>,
}

impl Drop for Bridge {
    fn drop(&mut self) {
        for (_, p) in self.factories.get_mut().drain() {
            // SAFETY: the cache's own reference.
            unsafe { sys::release(p as *mut c_void) };
        }
    }
}

/// The callback of a delegate. It ends, and its `dropped(id)` is posted, once: when the delegate is freed, or when the
/// request that made it fails (Windows may still hold the delegate, which then calls nobody).
struct Listener {
    id: u64,
    source: Source,
    ended: AtomicBool,
}
impl Listener {
    fn sink(&self) -> Option<Arc<dyn Sink>> { self.source.as_ref().and_then(Weak::upgrade) }
    fn end(&self) {
        if !self.ended.swap(true, Ordering::AcqRel) {
            if let Some(s) = self.sink() {
                s.dropped(self.id);
            }
        }
    }
}
impl Drop for Listener {
    fn drop(&mut self) { self.end(); }
}

impl Bridge {
    pub fn new(api: Api) -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            api,
            flavor: HOST,
            table: RwLock::new(Table::default()),
            handles: Mutex::new((HashMap::new(), 1)),
            sta: OnceLock::new(),
            sta_only: AtomicBool::new(false),
            sources: Sources::default(),
            listeners: Mutex::new(Vec::new()),
            factories: Mutex::new(HashMap::new()),
            me: me.clone(),
        })
    }

    pub fn load(&self, text: &str) -> Result<()> { self.table.write().load(text) }
    pub fn set_sink(&self, sink: Arc<dyn Sink>) {
        if self.sources.open(sink) {
            self.forget_unheard();
        }
    }
    pub fn clear_sink(&self, sink: &Arc<dyn Sink>) {
        self.sources.close(sink);
        self.forget_unheard();
    }
    fn forget_unheard(&self) {
        self.listeners.lock().retain(|weak| {
            let Some(listener) = weak.upgrade() else { return false };
            if self.sources.listening(&listener.source).is_none() {
                listener.ended.store(true, Ordering::Release);
                false
            } else {
                true
            }
        });
    }
    fn arc(&self) -> Arc<Bridge> { self.me.upgrade().expect("the bridge is alive while it runs") }

    /// Live handles (tests).
    pub fn handle_count(&self) -> usize { self.handles.lock().0.len() }

    /// A handle that owns the caller's reference to `p`.
    fn new_handle(&self, p: *mut c_void) -> u64 {
        let object = Arc::new(Object { raw: p, sta: AtomicBool::new(false), bridge: self.me.clone() });
        let mut h = self.handles.lock();
        let id = h.1;
        h.1 += 1;
        h.0.insert(id, object);
        id
    }
    /// Hands the caller's reference to `p` to the reply, as a new handle.
    fn write_handle(&self, p: *mut c_void, w: &mut Reply) {
        let id = self.new_handle(p);
        w.handles.push(id);
        w.w.u8(0);
        w.w.u64(id);
    }
    /// The object behind a handle of a request, held while the result lives.
    fn object(&self, handle: u64, held: &Held) -> Result<Arc<Object>> {
        held.objects.get(&handle).cloned().or_else(|| self.handles.lock().0.get(&handle).cloned())
            .ok_or_else(|| Fail::internal(format!("winrt: no live object {handle}")))
    }
    fn take_handle(&self, handle: u64) -> Option<Arc<Object>> {
        self.handles.lock().0.remove(&handle)
    }

    /// The live objects `request` names (`scan` reads it up to where it is malformed).
    fn hold(&self, request: &[u8], scan: impl FnOnce(&mut Reader, &mut Named) -> Result<()>) -> Held {
        let mut named = Named::default();
        let _ = scan(&mut Reader::new(request), &mut named);
        let handles = self.handles.lock();
        let objects = named.handles.into_iter().filter_map(|id| Some((id, handles.0.get(&id)?.clone()))).collect();
        Held { objects, slots: Vec::new(), asynchronous: named.asynchronous, source: self.sources.current(), made: Mutex::default() }
    }

    fn sta(&self) -> Result<&StaQueue> {
        self.sta.get_or_init(|| StaQueue::start("lith-winrt-sta").map_err(|e| e.to_string()))
            .as_ref().map_err(|e| Fail::internal(format!("winrt: the STA thread did not start: {e}")))
    }

    // ---- entry points (mod.rs) ----

    /// A synchronous call. Some classes (the clipboard) refuse activation from a multithreaded apartment
    /// (`CO_E_NOT_SUPPORTED_IN_MTA`, 0x8000001D) and their objects must be used in the apartment that made them: the first such
    /// refusal makes every later call run on the STA thread (`sta_only`), and the refused call is repeated there.
    pub fn call(&self, method: &str, request: impl AsRef<[u8]>) -> Vec<u8> {
        let request = request.as_ref();
        if self.sta_only.load(Ordering::Acquire) && !StaQueue::on_sta_thread() {
            return self.call_on_sta(method, request);
        }
        let mut r = Reader::new(request);
        let held = Held { source: self.sources.current(), ..Held::default() };
        let reply = envelope(self.call_here(method, &mut r, &held));
        if refused_in_mta(&reply) && !StaQueue::on_sta_thread() {
            self.sta_only.store(true, Ordering::Release);
            return self.call_on_sta(method, request);
        }
        if reply[0] != 0 {
            self.drop_callbacks(request, &r, &held, |rd, named| self.named_by(method, rd, named));
        }
        reply
    }

    fn call_on_sta(&self, method: &str, request: &[u8]) -> Vec<u8> {
        let (tx, rx) = mpsc::channel();
        self.arc().call_async(method.to_owned(), request.to_vec(), true, Box::new(move |r| { let _ = tx.send(r); }));
        rx.recv().unwrap_or_else(|_| envelope_err(&Fail::internal("winrt: the STA thread stopped before it answered")))
    }

    fn call_here(&self, method: &str, r: &mut Reader, held: &Held) -> Result<Writer> {
        (self.api.enter_mta)()?;
        let m = self.table.read().member(method)?.clone();
        let mut w = self.reply(Writer::ok());
        match self.perform(method, &m, r, &mut w, held)? {
            Outcome::Now => { r.end()?; Ok(w.finish()) }
            Outcome::Pending { .. } => Err(Fail::internal(format!("winrt: {method} is asynchronous (callAsync)"))),
        }
    }

    pub(super) fn reply(&self, w: Writer) -> Reply<'_> { Reply { bridge: self, w, handles: Vec::new() } }

    /// Takes an asynchronous call from its caller, holding its objects from here on.
    pub fn issue(&self, method: String, request: Vec<u8>, main: bool) -> Call {
        let held = self.hold(&request, |rd, named| self.named_by(&method, rd, named));
        Call { bridge: self.arc(), work: Work::Method(method, request), main, held }
    }
    pub fn issue_batch(&self, program: Vec<u8>, main: bool) -> Call {
        let held = self.hold(&program, |rd, named| self.named_by_batch(rd, named));
        Call { bridge: self.arc(), work: Work::Batch(program), main, held }
    }
    pub fn call_async(&self, method: String, request: Vec<u8>, main: bool, done: Done) { self.issue(method, request, main).run(done) }
    pub fn batch(&self, program: Vec<u8>, main: bool, done: Done) { self.issue_batch(program, main).run(done) }

    fn start(&self, method: String, request: Vec<u8>, main: bool, held: Held, done: Done) {
        let me = self.arc();
        let main = main || self.sta_only.load(Ordering::Acquire);
        if !main {
            return me.run_async(&method, &request, held, done);
        }
        match self.sta() {
            // a job refused by a closing queue drops `done`, which answers the caller (lith-winrt's channel)
            Ok(q) => { let _ = q.post(Box::new(move || me.run_async(&method, &request, held, done))); }
            Err(f) => {
                self.drop_callbacks(&request, &Reader::new(&request), &held, |rd, named| self.named_by(&method, rd, named));
                done(envelope_err(&f))
            }
        }
    }

    fn run_async(&self, method: &str, request: &[u8], held: Held, done: Done) {
        let mut r = Reader::new(request);
        let started = (|| {
            (self.api.enter_mta)()?;
            let m = self.table.read().member(method)?.clone();
            let mut w = self.reply(Writer::ok());
            let o = self.perform(method, &m, &mut r, &mut w, &held)?;
            r.end()?;
            Ok((o, w.finish()))
        })();
        match started {
            Err(f) => {
                self.drop_callbacks(request, &r, &held, |rd, named| self.named_by(method, rd, named));
                done(envelope_err(&f))
            }
            Ok((Outcome::Now, w)) => done(w.0),
            Ok((Outcome::Pending { op, operation, progress, handler, of }, _)) => {
                let done: Done = Box::new(move |reply| {
                    drop(held);
                    done(reply)
                });
                self.complete(method, op, operation, progress, handler, of, done)
            }
        }
    }

    fn start_batch(&self, program: Vec<u8>, main: bool, held: Held, done: Done) {
        let me = self.arc();
        let main = main || self.sta_only.load(Ordering::Acquire);
        if !main {
            return done(envelope(me.run_batch(&program, held)));
        }
        match self.sta() {
            Ok(q) => { let _ = q.post(Box::new(move || done(envelope(me.run_batch(&program, held))))); }
            Err(f) => {
                self.drop_callbacks(&program, &Reader::new(&program), &held, |rd, named| self.named_by_batch(rd, named));
                done(envelope_err(&f))
            }
        }
    }

    fn run_batch(&self, program: &[u8], mut held: Held) -> Result<Writer> {
        let mut r = Reader::new(program);
        let result = self.run_operations(&mut r, &mut held);
        if result.is_err() {
            self.drop_callbacks(program, &r, &held, |rd, named| self.named_by_batch(rd, named));
        }
        result
    }

    fn run_operations(&self, r: &mut Reader, held: &mut Held) -> Result<Writer> {
        if let Some(id) = &held.asynchronous {
            return Err(Fail::unsupported(format!("winrt: {id} is asynchronous and cannot be batched")));
        }
        (self.api.enter_mta)()?;
        let mut w = self.reply(Writer::ok());
        loop {
            match r.u8()? {
                0 => break,
                1 => {}
                t => return Err(Fail::internal(format!("winrt: bad batch operation tag {t}"))),
            }
            let method = r.str()?.to_owned();
            let m = self.table.read().member(&method)?.clone();
            let at = w.w.0.len();
            match self.perform(&method, &m, r, &mut w, held)? {
                Outcome::Now => {}
                Outcome::Pending { .. } => return Err(Fail::internal(format!("winrt: {method} is asynchronous"))),
            }
            // an object result is a handle a later operation may name by its slot (a null optional one is not)
            let bytes = &w.w.0[at..];
            held.slots.push(match m.result {
                Abi::Object(_) if bytes.len() == 9 => Some(word_at(bytes, 1, 8)),
                Abi::Nullable(_) if bytes.len() == 10 && bytes[0] == 1 => Some(word_at(bytes, 2, 8)),
                _ => None,
            });
        }
        r.end()?;
        Ok(w.finish())
    }

    /// Closes a handle: later calls are refused, and its object goes once the calls that hold it are answered.
    pub fn release(&self, handle: u64, main: bool) {
        let Some(object) = self.take_handle(handle) else { return };
        // for whoever lets go last: this, or a call that still holds the object
        object.sta.store(main, Ordering::Release);
    }

    // ---- what a request names ----

    /// Reports the callbacks of a failed request as dropped, each once: its caller got no registration it could close. Those
    /// that have a delegate end here; without one nothing else would report them. A delegate is made as soon as its id is
    /// read, so these are the ids past `stopped`, where the request's reader stands. `scan` reads the request again (up to
    /// where it is malformed).
    fn drop_callbacks(&self, request: &[u8], stopped: &Reader, held: &Held, scan: impl FnOnce(&mut Reader, &mut Named) -> Result<()>) {
        let made = std::mem::take(&mut *held.made.lock());
        made.iter().rev().filter_map(Weak::upgrade).for_each(|listener| listener.end());
        let mut named = Named::default();
        let _ = scan(&mut Reader::new(request), &mut named);
        if let Some(sink) = self.sources.listening(&held.source) {
            named.callbacks.iter().filter(|(left, _)| *left <= stopped.remaining()).for_each(|&(_, id)| sink.dropped(id));
        }
    }

    fn named_by_batch(&self, r: &mut Reader, named: &mut Named) -> Result<()> {
        while r.u8()? == 1 {
            let method = r.str()?;
            if named.asynchronous.is_none() && matches!(self.table.read().member(method)?.result, Abi::Async { .. }) {
                named.asynchronous = Some(method.to_owned());
            }
            self.named_by(method, r, named)?;
        }
        Ok(())
    }

    fn named_by(&self, method: &str, r: &mut Reader, named: &mut Named) -> Result<()> {
        let m = self.table.read().member(method)?.clone();
        if matches!(m.kind, Kind::Instance | Kind::VectorReplace | Kind::MapReplace) {
            named.handle(r)?;
        }
        m.params.iter().try_for_each(|p| self.named_in(p, r, named))
    }

    /// Reads past one value of `abi`, as `lower` and `store` read it.
    fn named_in(&self, abi: &Abi, r: &mut Reader, named: &mut Named) -> Result<()> {
        match abi {
            Abi::Scalar(s) => drop(r.take(s.size())?),
            Abi::Enum(name) => {
                if r.u32()? as usize == self.table_read(|t| Ok(t.enumeration(name)?.values.len()))? {
                    r.u32()?;
                }
            }
            Abi::HString | Abi::Guid | Abi::Pwstr => drop(r.bytes()?),
            Abi::Bool32 => drop(r.u8()?),
            Abi::Object(_) => named.handle(r)?,
            Abi::Struct(name) => {
                let fields = self.table_read(|t| Ok(t.layout(name)?.fields.clone()))?;
                fields.iter().try_for_each(|f| self.named_in(&f.abi, r, named))?;
            }
            Abi::Delegate { .. } => {
                let left = r.remaining();
                named.callbacks.push((left, r.u64()?));
            }
            Abi::Optional(of) | Abi::Reference { of, .. } => {
                if r.u8()? != 0 {
                    self.named_in(of, r, named)?;
                }
            }
            Abi::In(of) => self.named_in(of, r, named)?,
            Abi::Array(of) | Abi::Seq { of, .. } => {
                for _ in 0..r.count(1)? {
                    self.named_in(of, r, named)?;
                }
            }
            Abi::Map { key, value, .. } => {
                for _ in 0..r.count(1)? {
                    self.named_in(key, r, named)?;
                    self.named_in(value, r, named)?;
                }
            }
            Abi::Void | Abi::Inspectable | Abi::Nullable(_) | Abi::Async { .. } | Abi::Pcwstr => return Err(Fail::unsupported(format!("winrt: {abi:?} as an argument"))),
        }
        Ok(())
    }

    // ---- one call ----

    fn handle_arg(&self, r: &mut Reader, held: &Held) -> Result<u64> {
        match r.u8()? {
            0 => r.u64(),
            1 => {
                let i = r.u32()? as usize;
                held.slots.get(i).copied().flatten().ok_or_else(|| Fail::internal(format!("winrt: batch slot {i} is not an object")))
            }
            t => Err(Fail::internal(format!("winrt: bad handle tag {t}"))),
        }
    }

    /// The interface `iid` of the object behind the next handle argument.
    fn this_arg(&self, r: &mut Reader, held: &Held, iid: &Guid) -> Result<Com> {
        let object = self.object(self.handle_arg(r, held)?, held)?;
        // SAFETY: `object` holds a reference until the query has given one of its own.
        Ok(Com(unsafe { sys::query(object.raw, iid)? }))
    }

    /// The activation factory's interface `iid`. An agile factory (most are) is cached: `RoGetActivationFactory` once per
    /// (class, interface); a non-agile one belongs to the apartment that got it and is fetched each call.
    fn factory(&self, class: &str, iid: &Guid) -> Result<Com> {
        let key = (class.to_owned(), *iid);
        if let Some(&p) = self.factories.lock().get(&key) {
            let p = p as *mut c_void;
            // SAFETY: the cache holds a reference while the entry exists (under the lock).
            unsafe { sys::add_ref(p) };
            return Ok(Com(p));
        }
        let name = self.api.hstring(class)?;
        let mut out: *mut c_void = std::ptr::null_mut();
        // SAFETY: a live HSTRING, a GUID and an out pointer.
        let hr = unsafe { (self.api.get_activation_factory)(name.raw, iid, &mut out) };
        check(hr, &format!("RoGetActivationFactory {class}"))?;
        let f = Com(out);
        // SAFETY: a live factory; the cache takes a reference of its own.
        if let Ok(agile) = unsafe { sys::query(f.0, &IID_IAGILE_OBJECT) } {
            // SAFETY: the reference QueryInterface gave; then one more for the cache.
            unsafe {
                sys::release(agile);
                sys::add_ref(f.0);
            }
            if let Some(old) = self.factories.lock().insert(key, f.0 as usize) {
                // SAFETY: a racing call cached the same factory first: its reference is given back.
                unsafe { sys::release(old as *mut c_void) };
            }
        }
        Ok(f)
    }

    fn slot_call(&self, this: *mut c_void, slot: usize, args: &[Arg], what: &str) -> Result<()> {
        // SAFETY: `this` is a live interface whose vtable the table describes: `slot` takes `args` by the table's ABI.
        let hr = unsafe { call::call(call::slot(this, slot), this, args)? };
        check(hr, what)
    }

    fn perform(&self, method: &str, m: &Member, r: &mut Reader, w: &mut Reply, held: &Held) -> Result<Outcome> {
        match m.kind {
            Kind::Activate => {
                let name = self.api.hstring(&m.class)?;
                let mut out: *mut c_void = std::ptr::null_mut();
                // SAFETY: a live HSTRING and an out pointer.
                let hr = unsafe { (self.api.activate_instance)(name.raw, &mut out) };
                check(hr, &format!("RoActivateInstance {}", m.class))?;
                let inspectable = Com(out);
                // the handle holds the table's interface of the object
                // SAFETY: a live object.
                let p = unsafe { sys::query(inspectable.0, &m.iid)? };
                self.write_handle(p, w);
                Ok(Outcome::Now)
            }
            Kind::CoCreate => {
                let clsid = Guid::parse(&m.class).ok_or_else(|| Fail::internal(format!("{method}: bad CLSID {}", m.class)))?;
                let mut out: *mut c_void = std::ptr::null_mut();
                // SAFETY: two GUIDs and an out pointer.
                let hr = unsafe { (self.api.co_create_instance)(&clsid, std::ptr::null_mut(), sys::CLSCTX_INPROC_SERVER, &m.iid, &mut out) };
                check(hr, &format!("CoCreateInstance {clsid}"))?;
                if out.is_null() {
                    return Err(Fail::internal(format!("CoCreateInstance {clsid}: no object")));
                }
                self.write_handle(out, w);
                Ok(Outcome::Now)
            }
            Kind::Factory | Kind::Static => {
                let f = self.factory(&m.class, &m.iid)?;
                self.invoke(method, &f, m, r, w, held)
            }
            Kind::Instance => {
                let this = self.this_arg(r, held, &m.iid)?;
                self.invoke(method, &this, m, r, w, held)
            }
            Kind::VectorReplace | Kind::MapReplace => {
                let this = self.this_arg(r, held, &m.iid)?;
                let mut out = 0usize;
                self.slot_call(this.0, m.slot, &[Arg::Int(&mut out as *mut usize as u64)], method)?;
                let coll = Com(out as *mut c_void);
                if coll.0.is_null() {
                    return Err(Fail::internal(format!("{method}: the collection property is null")));
                }
                match &m.params[..] {
                    [Abi::Seq { of, .. }] => self.replace_all(method, &coll, of, r, held)?,
                    [Abi::Map { key, value, .. }] => self.replace_map(method, &coll, key, value, r, held)?,
                    _ => return Err(Fail::internal(format!("{method}: a replace member without its collection"))),
                }
                Ok(Outcome::Now)
            }
        }
    }

    /// Calls `m.slot` on `this` with the request's parameters and the result's out-pointer.
    fn invoke(&self, method: &str, this: &Com, m: &Member, r: &mut Reader, w: &mut Reply, held: &Held) -> Result<Outcome> {
        let mut keep = Keep::new();
        let mut args = Vec::new();
        for p in &m.params {
            self.lower(p, r, &mut args, &mut keep, held)?;
        }
        let (size, _) = match &m.result { Abi::Async { .. } => (8, 8), a => self.table_read(|t| t.size_align(a))? };
        let mut out = scratch(size);
        if !matches!(m.result, Abi::Void) {
            args.push(Arg::Int(out.as_mut_ptr() as u64));
        }
        self.slot_call(this.0, m.slot, &args, method)?;
        drop(keep);
        let mem = bytes_of(&mut out);
        match &m.result {
            Abi::Async { operation, progress, handler, of, .. } => {
                let op = Com(ptr_at(mem, 0));
                if op.0.is_null() {
                    return Err(Fail::internal(format!("{method}: no async operation")));
                }
                Ok(Outcome::Pending { op, operation: *operation, progress: *progress, handler: *handler, of: (**of).clone() })
            }
            a => {
                self.load_value(a, mem, 0, w)?;
                Ok(Outcome::Now)
            }
        }
    }

    fn table_read<T>(&self, f: impl FnOnce(&Table) -> Result<T>) -> Result<T> { f(&self.table.read()) }

    /// One parameter of the request as machine arguments.
    fn lower<'a>(&'a self, abi: &Abi, r: &mut Reader, args: &mut Vec<Arg>, keep: &mut Keep<'a>, held: &Held) -> Result<()> {
        match abi {
            Abi::Array(of) => {
                let (size, _) = self.table_read(|t| t.size_align(of))?;
                let n = r.count(1)?;
                let mut buf = scratch(size * n);
                let mem = bytes_of(&mut buf);
                for i in 0..n {
                    self.store(of, r, mem, i * size, keep, held)?;
                }
                args.push(Arg::Int(n as u64));
                // the u64 buffer itself, so elements keep their alignment
                args.push(Arg::Int(buf.as_ptr() as u64));
                keep.words.push(buf);
                Ok(())
            }
            Abi::Seq { kind, of, own: Some(iids), .. } => {
                // lith-core's own collection object over the request's array (a snapshot; the callee AddRefs to keep it)
                let n = r.count(1)?;
                let items = self.own_items(of, n, r, held)?;
                let p = Collection::into_raw(*iids, items, match kind { Seq::Iterable => 0, Seq::VectorView => 1, Seq::Vector => 2 });
                args.push(Arg::Int(p as usize as u64));
                keep.coms.push(Com(p));
                Ok(())
            }
            Abi::Seq { .. } | Abi::Map { .. } => Err(Fail::unsupported("winrt: a collection argument without the table's `impl` PIIDs (a map, or a table from an older bindgen: re-run lith bindgen winmd)")),
            Abi::In(of) => {
                let (size, _) = self.table_read(|t| t.size_align(of))?;
                let mut buf = scratch(size);
                self.store(of, r, bytes_of(&mut buf), 0, keep, held)?;
                args.push(Arg::Int(buf.as_ptr() as u64));
                keep.words.push(buf);
                Ok(())
            }
            Abi::Struct(_) | Abi::Guid => {
                let (size, leaves) = self.table_read(|t| call::aggregate(t, abi))?;
                let mut buf = scratch(size);
                let mem = bytes_of(&mut buf);
                self.store(abi, r, mem, 0, keep, held)?;
                let group = call::struct_args(self.flavor, &mem[..size], &leaves, &mut keep.buffers)?;
                call::assign(self.flavor, args, group, &mem[..size]);
                Ok(())
            }
            Abi::Scalar(s) => {
                let v = r.fixed(s.size())?;
                args.push(scalar_arg(*s, v));
                Ok(())
            }
            _ => {
                let mut buf = scratch(8);
                let mem = bytes_of(&mut buf);
                self.store(abi, r, mem, 0, keep, held)?;
                args.push(Arg::Int(word_at(mem, 0, 8)));
                Ok(())
            }
        }
    }

    /// Writes the next request value of `abi` into memory at `at` (its C representation).
    fn store<'a>(&'a self, abi: &Abi, r: &mut Reader, mem: &mut [u8], at: usize, keep: &mut Keep<'a>, held: &Held) -> Result<()> {
        let ptr = std::mem::size_of::<usize>();
        match abi {
            Abi::Scalar(s) => put(mem, at, r.fixed(s.size())?, s.size()),
            Abi::Enum(name) => {
                let tag = r.u32()? as usize;
                let (v, len) = self.table_read(|t| Ok(t.enumeration(name)?.values.get(tag).copied()).and_then(|v| Ok((v, t.enumeration(name)?.values.len()))))?;
                let v = match v {
                    Some(v) => v as u64,
                    None if tag == len => r.u32()? as u64,
                    None => return Err(Fail::internal(format!("winrt: {name} has no case {tag}"))),
                };
                put(mem, at, v, 4);
            }
            Abi::HString => {
                let s = self.api.hstring_units(&r.utf16()?)?;
                put(mem, at, s.raw as usize as u64, ptr);
                keep.strings.push(s);
            }
            Abi::Guid => {
                let s = r.str()?;
                let g = Guid::parse(s).ok_or_else(|| Fail::new("UNSUPPORTED_OPTION", format!("winrt: {s} is not a GUID")))?;
                put(mem, at, g.data1 as u64, 4);
                put(mem, at + 4, g.data2 as u64, 2);
                put(mem, at + 6, g.data3 as u64, 2);
                mem[at + 8..at + 16].copy_from_slice(&g.data4);
            }
            Abi::Struct(name) => {
                let fields = self.table_read(|t| Ok(t.layout(name)?.fields.clone()))?;
                for f in &fields {
                    self.store(&f.abi, r, mem, at + f.offset, keep, held)?;
                }
            }
            Abi::Object(iid) => {
                let c = self.this_arg(r, held, iid)?;
                put(mem, at, c.0 as usize as u64, ptr);
                keep.coms.push(c);
            }
            Abi::Delegate { iid, invoke } => {
                let id = r.u64()?;
                let listener = Arc::new(Listener { id, source: held.source.clone(), ended: AtomicBool::new(false) });
                {
                    let mut listeners = self.listeners.lock();
                    if self.sources.listening(&listener.source).is_some() {
                        listeners.push(Arc::downgrade(&listener));
                    } else {
                        listener.ended.store(true, Ordering::Release);
                    }
                }
                held.made.lock().push(Arc::downgrade(&listener));
                let p = self.delegate(*iid, invoke.clone(), listener);
                put(mem, at, p as usize as u64, ptr);
                keep.coms.push(Com(p));
            }
            Abi::Pwstr => {
                let mut units = r.utf16()?;
                units.push(0);
                put(mem, at, units.as_ptr() as usize as u64, ptr);
                keep.wide.push(units);
            }
            Abi::Bool32 => put(mem, at, (r.u8()? != 0) as u64, 4),
            Abi::Optional(of) => match r.u8()? {
                0 => put(mem, at, 0, ptr),
                1 => self.store(of, r, mem, at, keep, held)?,
                t => return Err(Fail::internal(format!("winrt: bad option tag {t}"))),
            },
            Abi::Reference { iid, of } => {
                let p = if r.u8()? == 0 { std::ptr::null_mut() } else { self.boxed(iid, of, r, keep, held)? };
                put(mem, at, p as usize as u64, ptr);
                if !p.is_null() {
                    keep.coms.push(Com(p));
                }
            }
            Abi::Void | Abi::Inspectable | Abi::Nullable(_) | Abi::Seq { .. } | Abi::Map { .. } | Abi::Array(_) | Abi::Async { .. } | Abi::In(_) | Abi::Pcwstr =>
                return Err(Fail::unsupported(format!("winrt: {abi:?} as a value argument"))),
        }
        Ok(())
    }

    /// An `IReference<T>` argument: `PropertyValue.CreateX(value)` queried for the reference's PIID.
    fn boxed<'a>(&'a self, iid: &Guid, of: &Abi, r: &mut Reader, keep: &mut Keep<'a>, held: &Held) -> Result<*mut c_void> {
        let slot = match of {
            Abi::Scalar(s) => match s {
                // a `u32` under another reference's PIID is a [Flags] enum, which the system's box does not answer for
                Scalar::U32 if *iid != IID_IREFERENCE_U32 => return Ok(Boxed::into_raw(*iid, self.own_items(of, 1, r, held)?)),
                Scalar::U8 => 7, Scalar::I16 => 8, Scalar::U16 => 9, Scalar::I32 => 10, Scalar::U32 => 11, Scalar::I64 => 12,
                Scalar::U64 => 13, Scalar::F32 => 14, Scalar::F64 => 15, Scalar::Char16 => 16, Scalar::Bool => 17,
                Scalar::I8 => return Ok(Boxed::into_raw(*iid, self.own_items(of, 1, r, held)?)),
            },
            Abi::HString => 18,
            Abi::Guid => 20,
            Abi::Struct(name) => match self.table_read(|t| Ok(t.layout(name)?.winrt.clone()))?.as_str() {
                "Windows.Foundation.DateTime" => 21,
                "Windows.Foundation.TimeSpan" => 22,
                "Windows.Foundation.Point" => 23,
                "Windows.Foundation.Size" => 24,
                "Windows.Foundation.Rect" => 25,
                // any other struct (and an enum): lith-core's own IReference<T> box
                _ => return Ok(Boxed::into_raw(*iid, self.own_items(of, 1, r, held)?)),
            },
            Abi::Enum(_) => return Ok(Boxed::into_raw(*iid, self.own_items(of, 1, r, held)?)),
            other => return Err(Fail::unsupported(format!("winrt: IReference of {other:?} has no PropertyValue factory"))),
        };
        let statics = self.factory(PROPERTY_VALUE, &IID_IPROPERTY_VALUE_STATICS)?;
        let mut args = Vec::new();
        self.lower(of, r, &mut args, keep, held)?;
        let mut out = 0usize;
        args.push(Arg::Int(&mut out as *mut usize as u64));
        self.slot_call(statics.0, slot, &args, "PropertyValue.Create")?;
        let value = Com(out as *mut c_void);
        // SAFETY: a live IPropertyValue.
        unsafe { sys::query(value.0, iid) }
    }

    /// `n` request values of `of` as the elements of lith-core's own collection or box: plain values by their C bytes,
    /// strings and objects as their own kinds. A struct holding a string or an object (its C bytes would own them) is
    /// refused.
    fn own_items(&self, of: &Abi, n: usize, r: &mut Reader, held: &Held) -> Result<Items> {
        let kind = match of {
            Abi::HString => own::Kind::HString,
            Abi::Object(_) => own::Kind::Object,
            Abi::Scalar(_) | Abi::Enum(_) | Abi::Guid | Abi::Struct(_) => {
                let (size, _) = self.table_read(|t| t.size_align(of))?;
                own::Kind::Plain { size, word: matches!(of, Abi::Enum(_)) || matches!(of, Abi::Scalar(s) if !s.is_float()) }
            }
            other => return Err(Fail::unsupported(format!("winrt: {other:?} as a collection element or a boxed value"))),
        };
        let mut items = Items::new(self.api, kind);
        for _ in 0..n {
            match (kind, of) {
                (own::Kind::HString, _) => items.push_string(r.utf16()?),
                (own::Kind::Object, Abi::Object(iid)) => {
                    let c = self.this_arg(r, held, iid)?;
                    items.push_object(c.0);
                    std::mem::forget(c);
                }
                (own::Kind::Plain { size, .. }, _) => {
                    let mut keep = Keep::new();
                    let mut buf = scratch(size);
                    let mem = bytes_of(&mut buf);
                    self.store(of, r, mem, 0, &mut keep, held)?;
                    if !keep.strings.is_empty() || !keep.coms.is_empty() {
                        return Err(Fail::unsupported(format!("winrt: {of:?} holds a string or an object (not a plain collection element or boxed value)")));
                    }
                    items.push_plain(&mem[..size]);
                }
                _ => unreachable!("an object kind is an object ABI"),
            }
        }
        Ok(items)
    }

    /// A GenericWinRtDelegate whose invocations post `(id, args)` to the sink; its release posts `dropped(id)`.
    fn delegate(&self, iid: Guid, invoke: Vec<Abi>, listener: Arc<Listener>) -> *mut c_void {
        let me = self.me.clone();
        GenericWinRtDelegate::into_raw(iid, Box::new(move |inv| {
            if listener.ended.load(Ordering::Acquire) { return S_OK; }
            let Some(b) = me.upgrade() else { return S_OK };
            let Some(s) = b.sources.listening(&listener.source) else { return S_OK };
            let mut w = b.reply(Writer::default());
            let words = [inv.arg1, inv.arg2];
            for (abi, &word) in invoke.iter().zip(words.iter()) {
                if b.event_arg(abi, word, &mut w).is_err() {
                    return super::E_FAIL;
                }
            }
            s.callback(listener.id, w.finish().0);
            S_OK
        }))
    }

    /// One word an event handler received (borrowed: an object is AddRef'd into a new handle, a string read in place).
    pub(super) fn event_arg(&self, abi: &Abi, word: usize, w: &mut Reply) -> Result<()> {
        match abi {
            Abi::Inspectable => Ok(()),
            Abi::Object(_) => {
                let p = word as *mut c_void;
                if p.is_null() {
                    return Err(Fail::internal("winrt: a null event argument"));
                }
                // SAFETY: a live object WinRT passed for the duration of the call; the handle takes its own reference.
                unsafe { sys::add_ref(p) };
                self.write_handle(p, w);
                Ok(())
            }
            // SAFETY: a borrowed HSTRING of the call.
            Abi::HString => { w.w.utf16(unsafe { self.api.units(word as Hstring) }); Ok(()) }
            // a borrowed PWSTR is not the caller's to free (and no table has COM callbacks: bindgen refuses sinks)
            Abi::Pwstr => Err(Fail::unsupported("winrt: a PWSTR event argument")),
            // the source's own reference: it is converted as a result is, which releases what it reads
            Abi::Seq { .. } | Abi::Map { .. } | Abi::Reference { .. } => {
                if word != 0 {
                    // SAFETY: a live object WinRT passed for the duration of the call.
                    unsafe { sys::add_ref(word as *mut c_void) };
                }
                let mut bytes = (word as u64).to_le_bytes();
                self.load_value(abi, &mut bytes, 0, w)
            }
            _ => {
                let mut bytes = (word as u64).to_le_bytes();
                self.load_value(abi, &mut bytes, 0, w)
            }
        }
    }

    /// Reads a value of `abi` at `at` that the call handed over (an out-parameter, an element) into the reply: strings are
    /// deleted, objects become handles, collections are converted whole and released.
    fn load_value(&self, abi: &Abi, mem: &mut [u8], at: usize, w: &mut Reply) -> Result<()> {
        self.decode_value(abi, mem, at, &mut w.w, &mut w.handles)
    }

    fn decode_value(&self, abi: &Abi, mem: &mut [u8], at: usize, w: &mut Writer, handles: &mut Vec<u64>) -> Result<()> {
        match abi {
            Abi::Void => {}
            Abi::Scalar(s) => w.fixed(word_at(mem, at, s.size()), s.size()),
            Abi::Enum(name) => {
                let v = word_at(mem, at, 4) as u32;
                let (tag, unknown) = self.table_read(|t| {
                    let e = t.enumeration(name)?;
                    let x = if e.unsigned { v as i64 } else { v as i32 as i64 };
                    Ok(match e.values.iter().position(|y| *y == x) { Some(i) => (i, false), None => (e.values.len(), true) })
                })?;
                w.u32(tag as u32);
                // a value newer than the table: the projection's last case, carrying it
                if unknown {
                    w.u32(v);
                }
            }
            // SAFETY: an HSTRING the call handed over.
            Abi::HString => w.utf16(&unsafe { self.api.take_text(take_ptr(mem, at)) }),
            Abi::Guid => {
                let g = Guid {
                    data1: word_at(mem, at, 4) as u32,
                    data2: word_at(mem, at + 4, 2) as u16,
                    data3: word_at(mem, at + 6, 2) as u16,
                    data4: mem[at + 8..at + 16].try_into().unwrap_or_default(),
                };
                w.str(&g.to_string());
            }
            Abi::Struct(name) => {
                let fields = self.table_read(|t| Ok(t.layout(name)?.fields.clone()))?;
                if fields.iter().any(|f| f.abi == Abi::Pwstr) {
                    // whether the callee or the caller owns a string inside a returned struct is not in the metadata
                    return Err(Fail::unsupported(format!("winrt: the struct {name} has a PWSTR field, which a result cannot carry")));
                }
                for f in &fields {
                    self.decode_value(&f.abi, mem, at + f.offset, w, handles)?;
                }
            }
            // SAFETY: a `PWSTR*` result: the callee's CoTaskMemAlloc'd string, given to the caller.
            Abi::Pwstr => w.utf16(&unsafe { self.api.take_pwstr(take_ptr(mem, at).cast()) }),
            // SAFETY: a `PCWSTR*` result: a string the callee keeps, copied and left to it.
            Abi::Pcwstr => w.utf16(&unsafe { self.api.borrowed_pwstr(take_ptr(mem, at).cast()) }),
            Abi::Bool32 => w.u8((word_at(mem, at, 4) as u32 != 0) as u8),
            Abi::Object(_) => {
                let p = take_ptr(mem, at);
                if p.is_null() {
                    return Err(Fail::internal("winrt: the call returned a null object"));
                }
                w.u8(0);
                let id = self.new_handle(p);
                handles.push(id);
                w.u64(id);
            }
            Abi::Nullable(of) => {
                if ptr_at(mem, at).is_null() {
                    w.u8(0);
                } else {
                    w.u8(1);
                    self.decode_value(of, mem, at, w, handles)?;
                }
            }
            Abi::Seq { kind, of, .. } => {
                let c = Com(take_ptr(mem, at));
                if c.0.is_null() {
                    w.u64(0);
                } else {
                    self.read_seq(&c, *kind, of, w, handles)?;
                }
            }
            Abi::Map { key, value, pairs, .. } => {
                let c = Com(take_ptr(mem, at));
                if c.0.is_null() {
                    w.u64(0);
                } else {
                    let pairs = pairs.ok_or_else(|| Fail::unsupported("winrt: a map result needs the table's `pairs` PIID (re-run lith bindgen winmd)"))?;
                    self.read_map(&c, &pairs, key, value, w, handles)?;
                }
            }
            Abi::Reference { iid, of } => {
                let c = Com(take_ptr(mem, at));
                if c.0.is_null() {
                    w.u8(0);
                } else {
                    let (size, _) = self.table_read(|t| t.size_align(of))?;
                    let mut out = scratch(size);
                    // SAFETY: a live IInspectable, possibly a boxed map value.
                    // Its default interface need not be IReference<T>.
                    let reference = Com(unsafe { sys::query(c.0, iid)? });
                    self.slot_call(reference.0, REFERENCE_VALUE, &[Arg::Int(out.as_mut_ptr() as u64)], "IReference.get_Value")?;
                    w.u8(1);
                    self.load_many(of, bytes_of(&mut out), size, 1, w, handles)?;
                }
            }
            Abi::Inspectable | Abi::Array(_) | Abi::Delegate { .. } | Abi::Async { .. } | Abi::In(_) | Abi::Optional(_) =>
                return Err(Fail::unsupported(format!("winrt: {abi:?} as a result"))),
        }
        Ok(())
    }

    fn discard(&self, abi: &Abi, mem: &mut [u8], at: usize) {
        match abi {
            Abi::Nullable(inner) => self.discard(inner, mem, at),
            Abi::Struct(name) => {
                if let Ok(fields) = self.table_read(|t| Ok(t.layout(name)?.fields.clone())) {
                    for field in fields {
                        if field.abi != Abi::Pwstr { self.discard(&field.abi, mem, at + field.offset); }
                    }
                }
            }
            Abi::HString | Abi::Pwstr | Abi::Pcwstr | Abi::Object(_) | Abi::Seq { .. } | Abi::Map { .. }
            | Abi::Reference { .. } | Abi::Inspectable | Abi::Delegate { .. } | Abi::Async { .. } => {
                let p = take_ptr(mem, at);
                if p.is_null() { return; }
                match abi {
                    // SAFETY: the slot still owns the successful call's return value.
                    Abi::HString => unsafe { (self.api.delete_string)(p); },
                    Abi::Pwstr => drop(unsafe { self.api.take_pwstr(p.cast()) }),
                    Abi::Pcwstr => {}
                    _ => drop(Com(p)),
                }
            }
            _ => {}
        }
    }

    fn load_many(&self, abi: &Abi, mem: &mut [u8], size: usize, count: usize, w: &mut Writer, handles: &mut Vec<u64>) -> Result<()> {
        let mut batch = Batch { bridge: self, abi, mem, size, count, next: 0 };
        while batch.next < count {
            self.decode_value(abi, batch.mem, batch.next * size, w, handles)?;
            batch.next += 1;
        }
        Ok(())
    }

    /// `IVector` / `IVectorView`: `Size` then one `GetMany`; `IIterable`: `First` then `IIterator.GetMany` until short.
    fn read_seq(&self, c: &Com, kind: Seq, of: &Abi, w: &mut Writer, handles: &mut Vec<u64>) -> Result<()> {
        let (size, _) = self.table_read(|t| t.size_align(of))?;
        let mut items = Writer::default();
        let mut n = 0usize;
        match kind {
            Seq::Vector | Seq::VectorView => {
                let mut len = 0u32;
                self.slot_call(c.0, VECTOR_SIZE, &[Arg::Int(&mut len as *mut u32 as u64)], "IVector.get_Size")?;
                let mut buf = scratch(size * len as usize);
                let mut got = 0u32;
                let slot = if kind == Seq::Vector { VECTOR_GET_MANY } else { VIEW_GET_MANY };
                self.slot_call(c.0, slot, &[Arg::Int(0), Arg::Int(len as u64), Arg::Int(buf.as_mut_ptr() as u64), Arg::Int(&mut got as *mut u32 as u64)], "IVector.GetMany")?;
                self.load_many(of, bytes_of(&mut buf), size, got.min(len) as usize, &mut items, handles)?;
                n = got.min(len) as usize;
            }
            Seq::Iterable => {
                let mut it = 0usize;
                self.slot_call(c.0, ITERABLE_FIRST, &[Arg::Int(&mut it as *mut usize as u64)], "IIterable.First")?;
                let it = Com(it as *mut c_void);
                const CHUNK: usize = 64;
                loop {
                    let mut buf = scratch(size * CHUNK);
                    let mut got = 0u32;
                    self.slot_call(it.0, ITERATOR_GET_MANY, &[Arg::Int(CHUNK as u64), Arg::Int(buf.as_mut_ptr() as u64), Arg::Int(&mut got as *mut u32 as u64)], "IIterator.GetMany")?;
                    let got = (got as usize).min(CHUNK);
                    self.load_many(of, bytes_of(&mut buf), size, got, &mut items, handles)?;
                    n += got;
                    if got < CHUNK {
                        break;
                    }
                }
            }
        }
        w.u64(n as u64);
        w.0.extend_from_slice(&items.0);
        Ok(())
    }

    /// A map through `IIterable<IKeyValuePair<K, V>>` (`pairs`): Current / Key / Value / MoveNext.
    fn read_map(&self, c: &Com, pairs: &Guid, key: &Abi, value: &Abi, w: &mut Writer, handles: &mut Vec<u64>) -> Result<()> {
        // SAFETY: a live map object.
        let iterable = Com(unsafe { sys::query(c.0, pairs)? });
        let mut it = 0usize;
        self.slot_call(iterable.0, ITERABLE_FIRST, &[Arg::Int(&mut it as *mut usize as u64)], "IIterable.First")?;
        let it = Com(it as *mut c_void);
        let (ks, _) = self.table_read(|t| t.size_align(key))?;
        let (vs, _) = self.table_read(|t| t.size_align(value))?;
        let mut items = Writer::default();
        let mut n = 0u64;
        let mut has = 0u8;
        self.slot_call(it.0, ITERATOR_HAS_CURRENT, &[Arg::Int(&mut has as *mut u8 as u64)], "IIterator.get_HasCurrent")?;
        while has != 0 {
            let mut pair = 0usize;
            self.slot_call(it.0, ITERATOR_CURRENT, &[Arg::Int(&mut pair as *mut usize as u64)], "IIterator.get_Current")?;
            let pair = Com(pair as *mut c_void);
            let mut kb = scratch(ks);
            let mut vb = scratch(vs);
            self.slot_call(pair.0, PAIR_KEY, &[Arg::Int(kb.as_mut_ptr() as u64)], "IKeyValuePair.get_Key")?;
            // Consume the key before acquiring the value. If the second call
            // fails there is no unattached key left in the scratch buffer.
            self.load_many(key, bytes_of(&mut kb), ks, 1, &mut items, handles)?;
            self.slot_call(pair.0, PAIR_VALUE, &[Arg::Int(vb.as_mut_ptr() as u64)], "IKeyValuePair.get_Value")?;
            self.load_many(value, bytes_of(&mut vb), vs, 1, &mut items, handles)?;
            n += 1;
            self.slot_call(it.0, ITERATOR_MOVE_NEXT, &[Arg::Int(&mut has as *mut u8 as u64)], "IIterator.MoveNext")?;
        }
        w.u64(n);
        w.0.extend_from_slice(&items.0);
        Ok(())
    }

    /// `vector-replace`: `IVector.ReplaceAll(count, items)` with the request's array.
    fn replace_all(&self, method: &str, coll: &Com, of: &Abi, r: &mut Reader, held: &Held) -> Result<()> {
        let mut keep = Keep::new();
        let mut args = Vec::new();
        self.lower(&Abi::Array(Box::new(of.clone())), r, &mut args, &mut keep, held)?;
        self.slot_call(coll.0, VECTOR_REPLACE_ALL, &args, method)
    }

    /// `map-replace`: `IMap.Clear()` then `Insert(k, v)` per entry.
    fn replace_map(&self, method: &str, coll: &Com, key: &Abi, value: &Abi, r: &mut Reader, held: &Held) -> Result<()> {
        // every entry converts before the map is touched: a bad one leaves it as it was
        let n = r.count(1)?;
        let mut keep = Keep::new();
        let mut entries = Vec::new();
        for _ in 0..n {
            let mut args = Vec::new();
            self.lower(key, r, &mut args, &mut keep, held)?;
            self.lower(value, r, &mut args, &mut keep, held)?;
            entries.push(args);
        }
        self.slot_call(coll.0, MAP_CLEAR, &[], method)?;
        for mut args in entries {
            let mut replaced = 0u8;
            args.push(Arg::Int(&mut replaced as *mut u8 as u64));
            self.slot_call(coll.0, MAP_INSERT, &args, method)?;
        }
        Ok(())
    }

    /// Registers the completion handler of an async operation; `done` gets the reply when it completes. The operation keeps
    /// itself (and so the handler) alive while it runs, so our reference is released once the handler is registered.
    #[allow(clippy::too_many_arguments)]
    fn complete(&self, method: &str, op: Com, operation: bool, progress: bool, handler: Guid, of: Abi, done: Done) {
        let state = Arc::new(Mutex::new(Some(done)));
        let me = self.me.clone();
        let st = state.clone();
        let name = method.to_owned();
        let d = Com(GenericWinRtDelegate::into_raw(handler, Box::new(move |inv| {
            let Some(done) = st.lock().take() else { return S_OK };
            // `arg1` is the operation (borrowed for the call)
            let reply = match me.upgrade() {
                None => Err(Fail::internal("winrt: the bridge is gone")),
                Some(b) => b.finish(&name, inv.arg1 as *mut c_void, inv.low32(), operation, progress, &of),
            };
            done(envelope(reply));
            S_OK
        })));
        let put_completed = if progress { 8 } else { 6 };
        if let Err(f) = self.slot_call(op.0, put_completed, &[Arg::Int(d.0 as usize as u64)], &format!("{method}: put_Completed")) {
            if let Some(done) = state.lock().take() {
                done(envelope_err(&f));
            }
        }
    }

    /// The result of a completed operation (`status`: 1 Completed, 2 Canceled, 3 Error).
    fn finish(&self, method: &str, op: *mut c_void, status: i32, operation: bool, progress: bool, of: &Abi) -> Result<Writer> {
        match status {
            1 => {
                let get_results = if progress { 10 } else { 8 };
                let mut w = self.reply(Writer::ok());
                if operation {
                    let (size, _) = self.table_read(|t| t.size_align(of))?;
                    let mut out = scratch(size);
                    self.slot_call(op, get_results, &[Arg::Int(out.as_mut_ptr() as u64)], &format!("{method}: GetResults"))?;
                    let mem = bytes_of(&mut out);
                    if matches!(of, Abi::Object(_)) && ptr_at(mem, 0).is_null() {
                        return Err(Fail::new("USER_CANCELLED", format!("{method}: the operation completed with no object (a dismissed picker or dialog)")));
                    }
                    self.load_value(of, mem, 0, &mut w)?;
                } else {
                    self.slot_call(op, get_results, &[], &format!("{method}: GetResults"))?;
                }
                Ok(w.finish())
            }
            2 => Err(Fail::new("USER_CANCELLED", format!("{method}: the operation was canceled"))),
            _ => {
                // SAFETY: a live async operation; every one implements IAsyncInfo.
                let info = Com(unsafe { sys::query(op, &IID_IASYNC_INFO)? });
                let mut code: Hresult = 0;
                self.slot_call(info.0, 8, &[Arg::Int(&mut code as *mut Hresult as u64)], "IAsyncInfo.get_ErrorCode")?;
                Err(Fail::hresult(if code < 0 { code } else { super::E_FAIL }, method))
            }
        }
    }
}

pub(super) fn scalar_arg(s: Scalar, v: u64) -> Arg {
    if s.is_float() { return Arg::Float(v); }
    let shift = 64 - s.size() * 8;
    let aligned = v << shift;
    Arg::Int(if s.signed() { ((aligned as i64) >> shift) as u64 } else { aligned >> shift })
}

#[test]
fn failed_batch_releases_unconsumed_objects() {
    use super::fake::{self, Obj, IID_STORAGE_FILE};
    let bridge = Bridge::new(fake::API);
    let file = Obj::new("StorageFile", vec![]);
    let mut buf = [fake::view(file.clone(), IID_STORAGE_FILE) as u64, 0,
                   fake::view(file.clone(), IID_STORAGE_FILE) as u64];
    let mut handles = Vec::new();
    let result = bridge.load_many(&Abi::Object(IID_STORAGE_FILE), bytes_of(&mut buf), 8, 3, &mut Writer::default(), &mut handles);
    assert!(result.is_err());
    assert_eq!(buf, [0; 3]);
    assert_eq!(Arc::strong_count(&file), 2); // caller and the transferred handle
    for id in handles { drop(bridge.take_handle(id)); }
    assert_eq!(Arc::strong_count(&file), 1);
}

#[test]
fn winrt_clear_sink_silences_delegate_even_while_sink_arc_lives() {
    use super::fake;
    use crate::event_source::with_test_isolate_id;

    #[derive(Default)]
    struct Log(Mutex<Vec<u64>>);
    impl Sink for Log {
        fn callback(&self, id: u64, _args: Vec<u8>) { self.0.lock().push(id); }
        fn dropped(&self, _id: u64) {}
    }

    let bridge = Bridge::new(fake::API);
    let s1 = Arc::new(Log::default());
    let s2 = Arc::new(Log::default());
    let s1_dyn: Arc<dyn Sink> = s1.clone();
    let s2_dyn: Arc<dyn Sink> = s2.clone();
    with_test_isolate_id(1, || bridge.set_sink(s1_dyn.clone()));
    with_test_isolate_id(2, || bridge.set_sink(s2_dyn.clone()));

    let src1 = with_test_isolate_id(1, || bridge.sources.current());
    let src2 = with_test_isolate_id(2, || bridge.sources.current());
    let l1 = Arc::new(Listener { id: 1, source: src1, ended: AtomicBool::new(false) });
    let l2 = Arc::new(Listener { id: 1, source: src2, ended: AtomicBool::new(false) });
    bridge.listeners.lock().push(Arc::downgrade(&l1));
    bridge.listeners.lock().push(Arc::downgrade(&l2));

    let iid = Guid::from_u128(0x11111111_2222_3333_4444_555555555555);
    let d1 = Com(bridge.delegate(iid, Vec::new(), l1.clone()));
    let d2 = Com(bridge.delegate(iid, Vec::new(), l2.clone()));

    assert_eq!(unsafe { call::call(call::slot(d1.0, 3), d1.0, &[]).unwrap() }, S_OK);
    assert_eq!(unsafe { call::call(call::slot(d2.0, 3), d2.0, &[]).unwrap() }, S_OK);
    assert_eq!((*s1.0.lock()).clone(), vec![1]);
    assert_eq!((*s2.0.lock()).clone(), vec![1]);

    // Clearing isolate 1's sink silences d1 immediately even though s1_dyn is still alive, leaving d2 intact.
    bridge.clear_sink(&s1_dyn);
    assert!(l1.ended.load(Ordering::Acquire));
    assert!(!l2.ended.load(Ordering::Acquire));
    assert_eq!(unsafe { call::call(call::slot(d1.0, 3), d1.0, &[]).unwrap() }, S_OK);
    assert_eq!(unsafe { call::call(call::slot(d2.0, 3), d2.0, &[]).unwrap() }, S_OK);
    assert_eq!((*s1.0.lock()).clone(), vec![1]);
    assert_eq!((*s2.0.lock()).clone(), vec![1, 1]);
}
