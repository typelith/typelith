//! Owner-thread inspector. The reader only queues commands and signals Reference.
//! Roots and sampling state stay independently accessible during Full GC.
mod debugger;
mod eval;
#[cfg(any(unix, windows))]
mod jit;
mod memory;
mod objects;
use crate::{
    heap::Heap,
    inspect_heap as heap,
    isolate::{Isolate, Reference},
    object::array,
};
use lith_abi::{ArrayObject, Value};
use lith_inspector::{
    dev::{self, ErrorCode, Event, RpcError, SnapshotError},
    profile::{Allocations, Cpu, Frame},
    value, Connection, Fields, Value as Packet,
};
use objects::Objects;
use std::{
    cell::RefCell,
    collections::HashMap,
    hash::{BuildHasherDefault, Hasher},
    io,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering},
        Arc,
    },
    time::{SystemTime, UNIX_EPOCH},
};

/// Fast non-cryptographic hasher for internal pointer/integer caches on the
/// `lith_inspect_push` hot path (avoids SipHash-1-3 on every function entry).
#[derive(Default)]
pub(super) struct FastHasher(u64);
impl Hasher for FastHasher {
    #[inline]
    fn finish(&self) -> u64 {
        self.0
    }
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0.rotate_left(5) ^ (b as u64)).wrapping_mul(0x517cc1b727220a95);
        }
    }
    #[inline]
    fn write_u32(&mut self, i: u32) {
        self.0 = (self.0.rotate_left(5) ^ (i as u64)).wrapping_mul(0x517cc1b727220a95);
    }
    #[inline]
    fn write_u64(&mut self, i: u64) {
        self.0 = (self.0.rotate_left(5) ^ i).wrapping_mul(0x517cc1b727220a95);
    }
}
pub(super) type FastMap<K, V> = HashMap<K, V, BuildHasherDefault<FastHasher>>;

fn invalid(message: &'static str) -> RpcError {
    RpcError::new(ErrorCode::InvalidParams, message)
}

fn unavailable(message: &'static str) -> RpcError {
    RpcError::new(ErrorCode::Unavailable, message)
}

fn state(message: &'static str) -> RpcError {
    RpcError::new(ErrorCode::State, message)
}

fn refused(message: &'static str) -> RpcError {
    RpcError::new(ErrorCode::Refused, message)
}

#[derive(Default)]
struct DebugShadowFrame {
    roots: Vec<Value>,
    propagating: bool,
    polling: bool,
    function: Arc<debugger::Function>,
    site: u32,
    token: debugger::Token,
    identity: Option<u64>,
    parents: Vec<debugger::History>,
}

const GATE_OFF: u8 = 0;
/// Only the current line: creation sites in `.tsx` frames, and async call chains.
const GATE_LOCATE: u8 = 1;
const GATE_FULL: u8 = 2;

static POLL_FULL_COUNT: AtomicU64 = AtomicU64::new(0);
/// Of the isolates that ended: a running one counts in its `Samples`.
static POLL_TSX_COUNT: AtomicU64 = AtomicU64::new(0);
static STR_DECODE_COUNT: AtomicU64 = AtomicU64::new(0);
static STATS_EMITTED: AtomicBool = AtomicBool::new(false);

pub fn inspect_counters() -> (u64, u64, u64) {
    (
        POLL_FULL_COUNT.load(Ordering::Relaxed),
        POLL_TSX_COUNT.load(Ordering::Relaxed),
        STR_DECODE_COUNT.load(Ordering::Relaxed),
    )
}

// The inspector module is private. Expose its process counters through the public heap API.
impl Heap {
    pub fn inspect_counters() -> (u64, u64, u64) {
        inspect_counters()
    }
}

fn emit_stats_if_requested() {
    let polled = SAMPLES.with_borrow_mut(|s| std::mem::take(&mut s.polled));
    POLL_TSX_COUNT.fetch_add(polled, Ordering::Relaxed);
    if std::env::var_os("LITH_INSPECT_STATS").is_some_and(|v| v == "1")
        && !STATS_EMITTED.swap(true, Ordering::AcqRel)
    {
        eprintln!(
            "[inspect-stats] {{\"pollFull\":{},\"pollTsx\":{},\"strDecode\":{}}}",
            POLL_FULL_COUNT.load(Ordering::Relaxed),
            POLL_TSX_COUNT.load(Ordering::Relaxed),
            STR_DECODE_COUNT.load(Ordering::Relaxed),
        );
    }
}

#[derive(Clone, Copy)]
pub(super) struct RawFrame {
    pub(super) image: u64,
    pub(super) def: u32,
    pub(super) site: u32,
    pub(super) line: u32,
    pub(super) column: u32,
    pub(super) module: Value,
    pub(super) name: Value,
    pub(super) is_tsx: bool,
}

#[derive(Default)]
struct Samples {
    stack: Vec<RawFrame>,
    /// Cached static `strConst` module pointers -> (decoded URL, ends_with(".tsx")).
    modules: FastMap<u64, (String, bool)>,
    /// Cached static `strConst` function name pointers -> decoded name.
    names: FastMap<u64, String>,
    /// 1-entry inline cache for the most recent module pointer.
    last_module: (u64, bool),
    /// Every frame reports its line, not only the `.tsx` ones.
    tracing: bool,
    /// Statements that recorded their line. Not an atomic: on a busy machine one costs several times the rest of the poll.
    polled: u64,
    cpu: Option<Cpu>,
    allocations: Option<Allocations>,
    /// The latest exception (its heap ID) and the frames that raised it first, for `uncaught`. A frame knows the first
    /// statement of its function; the current one only while lines are recorded.
    thrown: (Option<u64>, Vec<RawFrame>),
}
impl Samples {
    unsafe fn is_tsx(&mut self, module: Value) -> bool {
        let raw = module.0;
        if raw == 0 {
            return false;
        }
        if self.last_module.0 == raw {
            return self.last_module.1;
        }
        let tsx = if let Some(&(_, tsx)) = self.modules.get(&raw) {
            tsx
        } else {
            STR_DECODE_COUNT.fetch_add(1, Ordering::Relaxed);
            let url = heap::string(module).unwrap_or_default();
            let tsx = url.ends_with(".tsx");
            self.modules.insert(raw, (url, tsx));
            tsx
        };
        self.last_module = (raw, tsx);
        tsx
    }

    unsafe fn url(&mut self, module: Value) -> String {
        let raw = module.0;
        if raw == 0 {
            return String::new();
        }
        if let Some((u, _)) = self.modules.get(&raw) {
            return u.clone();
        }
        STR_DECODE_COUNT.fetch_add(1, Ordering::Relaxed);
        let url = heap::string(module).unwrap_or_default();
        let tsx = url.ends_with(".tsx");
        self.modules.insert(raw, (url.clone(), tsx));
        self.last_module = (raw, tsx);
        url
    }

    unsafe fn name(&mut self, name: Value) -> String {
        let raw = name.0;
        if raw == 0 {
            return String::new();
        }
        if let Some(n) = self.names.get(&raw) {
            return n.clone();
        }
        STR_DECODE_COUNT.fetch_add(1, Ordering::Relaxed);
        let text = heap::string(name).unwrap_or_default();
        self.names.insert(raw, text.clone());
        text
    }

    pub(super) unsafe fn materialize_one(&mut self, raw: &RawFrame) -> Frame {
        let url = self.url(raw.module);
        let name = self.name(raw.name);
        Frame {
            image: raw.image,
            def: raw.def,
            site: raw.site,
            line: raw.line,
            column: raw.column,
            name,
            url,
        }
    }

    unsafe fn materialize_stack(&mut self) -> Vec<Frame> {
        let mut out = Vec::with_capacity(self.stack.len());
        for i in 0..self.stack.len() {
            let raw = self.stack[i];
            out.push(self.materialize_one(&raw));
        }
        out
    }

    fn clear_caches(&mut self) {
        self.modules.clear();
        self.names.clear();
        self.last_module = (0, false);
    }

    /// Whether the innermost frame must report its line.
    fn locating(&self) -> bool {
        self.tracing || self.stack.last().is_some_and(|f| f.is_tsx)
    }

    unsafe fn tick(&mut self) {
        if self.cpu.as_ref().is_some_and(Cpu::due) {
            let frames = self.materialize_stack();
            self.cpu.as_mut().unwrap().tick(&frames);
        }
    }
}

#[inline]
fn sync_locate_gate(prev: bool, next: bool) {
    if prev == next {
        return;
    }
    if next {
        if dev::registered() {
            GATE.with(|g| {
                let _ = g.compare_exchange(
                    GATE_OFF,
                    GATE_LOCATE,
                    Ordering::Relaxed,
                    Ordering::Relaxed,
                );
            });
        }
    } else {
        GATE.with(|g| {
            let _ = g.compare_exchange(
                GATE_LOCATE,
                GATE_OFF,
                Ordering::Relaxed,
                Ordering::Relaxed,
            );
        });
    }
}
struct Session {
    debug: debugger::Debugger,
    connection: Connection,
    waiting: bool,
    pause: Option<String>,
    paused: bool,
    runtime: HashMap<String, u64>,
    log: Vec<String>,
    interval: u64,
    profiler: Option<String>,
    sampler: Option<String>,
    // Drop frame and connection owners before executable storage.
    #[cfg(any(unix, windows))]
    arena: Option<lith_core::jit_exec::EvalArena>,
}
thread_local! {
    // Lives as long as the owner thread, even if the session detaches
    // halfway through a generated frame. The reader only arms this byte.
    static GATE: Arc<AtomicU8> = Arc::new(AtomicU8::new(0));
    static EVALUATING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static SESSION: RefCell<Option<Session>> = const { RefCell::new(None) };
    // GC can retire objects while pump holds SESSION across a command.
    static PENDING_RETIRED: RefCell<Vec<u64>> = const { RefCell::new(Vec::new()) };
    static SHADOW: RefCell<Vec<DebugShadowFrame>> = const { RefCell::new(Vec::new()) };
    static SAMPLES: RefCell<Samples> = RefCell::new(Samples::default());
    static OBJECTS: RefCell<Objects> = RefCell::new(Objects::default());
}

pub(crate) fn roots() -> (Vec<Value>, Vec<Value>) {
    (
        OBJECTS.with_borrow(Objects::roots),
        SHADOW.with_borrow(|frames| {
            frames
                .iter()
                .flat_map(|f| f.roots.iter().copied())
                .collect()
        }),
    )
}

/// A block is born in a heap that is sampled.
/// # Safety
/// `p` is that block: nothing of it is written but the header.
#[cold]
pub(crate) unsafe fn allocated(p: *mut lith_abi::ObjectHeader, bytes: usize) {
    SAMPLES.with_borrow_mut(|s| {
        if s.allocations.as_mut().is_some_and(|a| a.due(bytes)) {
            let frames = s.materialize_stack();
            s.allocations.as_mut().unwrap().record(heap::number(p), bytes, &frames);
        }
    });
}
#[cfg(test)]
pub(crate) fn sample_every(bytes: usize) {
    SAMPLES.with_borrow_mut(|s| s.allocations = (bytes != 0).then(|| Allocations::new(bytes)));
}
#[cfg(test)]
pub(crate) fn sampled() -> usize {
    SAMPLES.with_borrow(|s| s.allocations.as_ref().unwrap().live())
}
pub(crate) fn freed(id: u64) {
    let _ = SESSION.try_with(|s| {
        if let Ok(mut session) = s.try_borrow_mut() {
            if let Some(s) = session.as_mut() {
                s.debug.retire(id);
            }
        } else {
            PENDING_RETIRED.with_borrow_mut(|pending| pending.push(id));
        }
    });
    let _ = SAMPLES.try_with(|samples| {
        if let Some(a) = &mut samples.borrow_mut().allocations {
            a.free(id);
        }
    });
}

pub(crate) struct Guard;
impl Guard {
    pub(crate) fn finish(self, code: i32) {
        emit_stats_if_requested();
        SESSION.with_borrow_mut(|s| {
            if let Some(session) = s {
                session.connection.set_exit_code(code);
            }
        });
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        emit_stats_if_requested();
        GATE.with(|g| g.store(GATE_OFF, Ordering::Release));
        lith_inspector::dev::set_sink(None);
        lith_inspector::dev::unregister();
        dev::set_locator(None);
        SHADOW.set(Vec::new());
        OBJECTS.set(Objects::default());
        SAMPLES.set(Samples::default());
        heap::forget();
        // Drop the session (including its eval arena) after all thread-local roots.
        SESSION.set(None);
        PENDING_RETIRED.set(Vec::new());
    }
}
pub(crate) fn attach(
    thread: u32,
    reference: Arc<Reference>,
    heap: &mut Heap,
) -> io::Result<Option<Guard>> {
    let gate = GATE.with(Arc::clone);
    let Some(connection) = lith_inspector::attach(thread, move || {
        gate.store(GATE_FULL, Ordering::Release);
        reference.wake()
    })?
    else {
        return Ok(None);
    };
    let guard = Guard;
    POLL_FULL_COUNT.store(0, Ordering::Relaxed);
    POLL_TSX_COUNT.store(0, Ordering::Relaxed);
    STR_DECODE_COUNT.store(0, Ordering::Relaxed);
    STATS_EMITTED.store(false, Ordering::Relaxed);
    lith_inspector::dev::set_sink(Some(connection.sink()));
    dev::set_locator(Some(dev::Locator { here: locate, line: source_line }));
    SESSION.set(Some(Session {
        #[cfg(any(unix, windows))]
        arena: None,
        debug: debugger::Debugger::default(),
        connection,
        waiting: true,
        paused: false,
        pause: None,
        runtime: HashMap::new(),
        log: Vec::new(),
        interval: 1000,
        profiler: None,
        sampler: None,
    }));
    SESSION.with_borrow_mut(|s| {
        let session = s.as_mut().unwrap();
        session.debug.thread = thread;
        session.pump(heap, std::ptr::null_mut(), None)
    })?;
    Ok(Some(guard))
}

/// The event loop is about to wait for work.
pub(crate) fn parked() {
    SAMPLES.with_borrow_mut(|s| {
        if let Some(cpu) = &mut s.cpu {
            cpu.idle();
        }
    });
}

pub(crate) fn idle(heap: &mut Heap) {
    pump(heap, std::ptr::null_mut(), None);
}

// Creation sites: the innermost user `.tsx` frame on the certified
// shadow stack. UI libraries call this from managed calls, never from pump.
fn locate() -> Option<dev::Location> {
    let (raw, url) = SAMPLES
        .try_with(|s| {
            let mut s = s.try_borrow_mut().ok()?;
            let raw = *s.stack.iter().rev().find(|f| f.is_tsx)?;
            let url = unsafe { s.url(raw.module) };
            Some((raw, url))
        })
        .ok()??;
    let (script_id, url) = SESSION
        .try_with(|s| {
            let s = s.try_borrow().ok()?;
            s.as_ref()?.debug.script_of_url(&url, raw.image)
        })
        .ok()??;
    Some(dev::Location {
        script_id,
        url,
        line: raw.line,
        column: raw.column,
    })
}
fn source_line(script_id: &str, line: u32) -> Option<String> {
    SESSION
        .try_with(|s| s.try_borrow().ok()?.as_ref()?.debug.source_line(script_id, line))
        .ok()?
}
fn pump(heap: *mut Heap, iso: *mut Isolate, exception: Option<(Value, bool)>) {
    SESSION.with_borrow_mut(|session| {
        if let Some(s) = session {
            if s.pump(heap, iso, exception).is_err() {
                *session = None;
                GATE.with(|g| g.store(GATE_OFF, Ordering::Release));
                lith_inspector::dev::set_sink(None);
                dev::set_locator(None);
                OBJECTS.set(Objects::default());
                if let Some(heap) = unsafe { heap.as_mut() } { heap.allocator.sampled = false; }
                SAMPLES.with_borrow_mut(|samples| {
                    samples.tracing = false;
                    samples.cpu = None;
                    samples.allocations = None;
                });
            }
        }
    });
}

// First generated sentinel edge after set_exception releases its exclusive
// borrow. No frame has unwound yet. Pass the observation up escaping frames
// once, and consume it when a landing pad clears the sentinel.
#[no_mangle]
pub unsafe extern "C" fn lith_inspect_exception(iso: *mut Isolate, escaping: u32) {
    if EVALUATING.get() {
        return;
    }
    let value = (*iso).exception();
    if value == lith_abi::VAL_HOLE {
        return;
    }
    let observation = SHADOW.with_borrow_mut(|frames| {
        let depth = frames.len();
        let seen = std::mem::take(&mut frames.last_mut()?.propagating);
        if escaping != 0 && depth > 1 {
            frames[depth - 2].propagating = true;
        }
        if seen {
            return None;
        }
        let caught = frames
            .iter()
            .any(|f| f.function.sites.get(&f.site).is_some_and(|d| d.handler));
        let caught = caught
            || SESSION.with_borrow(|s| s.as_ref().is_some_and(|s| frames.iter().any(|f| s.debug.awaited_in_try(f))));
        Some((value, caught))
    });
    if observation.is_some() {
        let id = heap::read_id(&(*iso).heap, value);
        SAMPLES.with_borrow_mut(|s| {
            // The library's callers catch and throw again.
            if id.is_none() || id != s.thrown.0 {
                s.thrown.0 = id;
                s.thrown.1.clear();
                s.thrown.1.extend(s.stack.iter().rev().take(32));
            }
        });
        pump(std::ptr::addr_of_mut!((*iso).heap), iso, observation);
    }
}

// Only a statement or exception poll may enter the command loop. Push, pop and console never invoke
// managed code or GC, even during exception sentinel propagation.
#[no_mangle]
pub unsafe extern "C" fn lith_inspect_push(
    iso: *mut Isolate,
    job: Value,
    register: u32,
    coro: Value,
    rows: Value,
    module: Value,
    name: Value,
    image: u32,
    line: u32,
    column: u32,
    def: u32,
) {
    if EVALUATING.get() {
        return;
    }
    let shadow = SESSION.with_borrow_mut(|session| {
        if let Some(s) = session.as_mut() {
            let mut shadow =
                s.debug
                    .push(&mut s.connection, &(*iso).heap, image, module, def, coro, rows);
            if job.is_heap_ref() {
                if let Some(id) = heap::id(&(*iso).heap, job) {
                    s.debug.reaction(id, register != 0, &mut shadow);
                }
            }
            shadow
        } else {
            DebugShadowFrame::default()
        }
    });
    SHADOW.with_borrow_mut(|frames| frames.push(shadow));
    let (prev, next) = SAMPLES.with_borrow_mut(|s| {
        let prev = s.locating();
        let is_tsx = s.is_tsx(module);
        s.stack.push(RawFrame {
            image: image.into(),
            def,
            site: u32::MAX,
            line,
            column,
            module,
            name,
            is_tsx,
        });
        s.tick();
        (prev, s.locating())
    });
    sync_locate_gate(prev, next);
}
#[no_mangle]
pub extern "C" fn lith_inspect_resume(_: *mut Isolate, block: i32) {
    if !EVALUATING.get() {
        SHADOW.with_borrow_mut(|s| s.last_mut().unwrap().token.resume_block = block);
    }
}
#[no_mangle]
pub unsafe extern "C" fn lith_inspect_pop(_: *mut Isolate, resume: i32) {
    if EVALUATING.get() {
        return;
    }
    let frame = SHADOW.with_borrow_mut(|s| s.pop().expect("unbalanced shadow pop"));
    if (resume >= 0 && frame.identity.is_some())
        || GATE.with(|g| g.load(Ordering::Relaxed)) == GATE_FULL
    {
        SESSION.with_borrow_mut(|session| {
            if let Some(s) = session {
                let site = SAMPLES.with_borrow(|s| s.stack.last().map_or(frame.site, |f| f.site));
                s.debug.pop(frame, site, resume)
            }
        });
    }
    let (prev, next) = SAMPLES.with_borrow_mut(|s| {
        s.tick();
        let prev = s.locating();
        s.stack.pop().expect("unbalanced inspector pop");
        (prev, s.locating())
    });
    sync_locate_gate(prev, next);
}
#[no_mangle]
pub extern "C" fn lith_inspect_gate() -> *const AtomicU8 {
    GATE.with(Arc::as_ptr)
}

#[no_mangle]
pub unsafe extern "C" fn lith_inspect_poll(
    iso: *mut Isolate,
    site: u32,
    line: u32,
    column: u32,
    values: *mut Value,
    count: u32,
) {
    if EVALUATING.get() {
        return;
    }
    if GATE.with(|g| g.load(Ordering::Acquire)) == GATE_LOCATE {
        SAMPLES.with_borrow_mut(|s| {
            s.polled += 1;
            let top = s.stack.last_mut().unwrap();
            top.site = site;
            top.line = line;
            top.column = column;
        });
        return;
    }
    POLL_FULL_COUNT.fetch_add(1, Ordering::Relaxed);
    SHADOW.with_borrow_mut(|s| {
        let frame = s.last_mut().unwrap();
        frame.polling = true;
        frame.propagating = false;
        frame.site = site;
        frame.roots.clear();
        if count != 0 {
            frame
                .roots
                .extend_from_slice(std::slice::from_raw_parts(values, count as usize));
        }
    });
    SAMPLES.with_borrow_mut(|s| {
        let top = s.stack.last_mut().unwrap();
        top.site = site;
        top.line = line;
        top.column = column;
        s.tick();
    });
    pump(std::ptr::addr_of_mut!((*iso).heap), iso, None);
    SHADOW.with_borrow_mut(|s| {
        let frame = s.last_mut().unwrap();
        frame.polling = false;
        if count != 0 {
            // SAFETY: the emitter owns this many writable root words until
            // the poll returns. Only typed scalar homes accept changes.
            std::slice::from_raw_parts_mut(values, count as usize).copy_from_slice(&frame.roots);
        }
    });
}

fn timestamp() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
        * 1000.
}

#[no_mangle]
pub unsafe extern "C" fn lith_inspect_console(iso: *mut Isolate, kind: u32, args: Value) {
    if EVALUATING.get() {
        return;
    }
    SESSION.with_borrow_mut(|session| {
        let Some(s) = session else { return };
        if s.runtime.is_empty() || !args.is_heap_ref() {
            return;
        }
        let a = args.0 as *mut ArrayObject<Value>;
        for (owner, context) in &s.runtime {
            let values = OBJECTS.with_borrow_mut(|o| {
                (0..(*a).length)
                    .filter_map(|i| array::get_boxed(a.cast(), i))
                    .map(|v| o.console(&(*iso).heap, owner, *context, v))
                    .collect::<Vec<_>>()
            });
            let _ = s.connection.stream_event(Event::new(
                Some(owner),
                "Runtime.consoleAPICalled",
                value!({
                "type":match kind {1=>"error",2=>"warning",3=>"info",4=>"debug",5=>"dir",6=>"trace",_=>"log"}, "args":values,
                "executionContextId":context,"timestamp":timestamp()}),
            ));
        }
    });
}

/// Nothing caught `value` and the program is about to end.
pub(crate) unsafe fn uncaught(heap: &Heap, value: Value) {
    SESSION.with_borrow(|session| {
        let Some(s) = session.as_ref().filter(|s| !s.runtime.is_empty()) else { return };
        let calls = SAMPLES.with_borrow_mut(|samples| {
            let (raised, frames) = std::mem::take(&mut samples.thrown);
            let frames = if raised == heap::read_id(heap, value) { frames } else { Vec::new() };
            frames.iter().map(|f| s.debug.call(&samples.materialize_one(f))).collect::<Vec<_>>()
        });
        let text = heap::error_text(heap, value).map(|mut text| {
            for c in &calls {
                let at = |key| c.field(key).as_u64().unwrap_or(0) + 1;
                text += &format!("\n    at {} ({}:{}:{})", c.field("functionName").as_str().unwrap_or(""),
                    c.field("url").as_str().unwrap_or(""), at("lineNumber"), at("columnNumber"));
            }
            text
        });
        for (owner, context) in &s.runtime {
            let mut exception = OBJECTS.with_borrow_mut(|o| o.remote(heap, owner, *context, "console", value));
            if let Some(text) = &text {
                *exception.slot("description") = value!(text.as_str());
            }
            let mut details = value!({"exceptionId":1,"text":"Uncaught","lineNumber":0,"columnNumber":0,
                "executionContextId":context,"exception":exception});
            if let Some(top) = calls.first() {
                for key in ["scriptId", "url", "lineNumber", "columnNumber"] {
                    *details.slot(key) = top.field(key).clone();
                }
                *details.slot("stackTrace") = value!({"callFrames":calls});
            }
            let _ = s.connection.stream_event(Event::new(
                Some(owner),
                "Runtime.exceptionThrown",
                value!({"timestamp":timestamp(),"exceptionDetails":details}),
            ));
        }
    });
}

impl Session {
    fn pump(
        &mut self,
        heap: *mut Heap,
        iso: *mut Isolate,
        mut exception: Option<(Value, bool)>,
    ) -> io::Result<()> {
        let idle = iso.is_null();
        let mut probe = !idle;
        if idle && !self.paused {
            let mut events = Vec::new();
            dev::sync(&mut events);
            for event in events {
                self.connection.event(event)?;
            }
        }
        loop {
            if probe && !self.paused {
                probe = false;
                if let Some(event) =
                    self.debug
                        .stop(unsafe { &*heap }, &mut self.pause, exception.take())
                {
                    self.paused = true;
                    for text in std::mem::take(&mut self.debug.faults) {
                        self.log_entry("warning", "javascript", &text);
                    }
                    #[cfg(any(unix, windows))]
                    self.offer()?;
                    self.connection.event(event)?;
                }
            }
            // Disarm before the queue check. A racing enqueue is either
            // consumed here or leaves the byte armed for the next poll.
            let full_active = self.debug.observing()
                || self.pause.is_some()
                || self.profiler.is_some()
                || self.sampler.is_some();
            let tracing = self.debug.tracing();
            let locating = SAMPLES.with_borrow_mut(|s| {
                s.tracing = tracing;
                s.locating()
            });
            let desired = if full_active {
                GATE_FULL
            } else if locating && (tracing || dev::registered()) {
                GATE_LOCATE
            } else {
                GATE_OFF
            };
            GATE.with(|g| g.swap(desired, Ordering::AcqRel));
            let Some(cmd) = self.connection.next_command(self.waiting || self.paused)? else {
                return Ok(());
            };
            if cmd.as_str() == Some("run") {
                self.waiting = false;
                continue;
            }
            if cmd.field("method").as_str() == Some("Lith.readMemory") {
                let owner = cmd
                    .field("owner")
                    .as_str()
                    .ok_or(io::ErrorKind::InvalidData)?;
                let id = cmd.field("id").as_u64().ok_or(io::ErrorKind::InvalidData)?;
                let result = self.read_memory(unsafe { &*heap }, owner, cmd.field("params"));
                self.connection.reply(owner, id, result)?;
                continue;
            }
            if cmd.field("method").as_str() == Some("Debugger.pause") && !idle {
                probe = true;
            }
            // A node object (`$0`, console) is the UI's, not a heap object.
            let node_object = cmd
                .field("params")
                .field("objectId")
                .as_str()
                .is_some_and(|id| id.starts_with("lith-node:"));
            let ui = cmd.field("method").as_str().and_then(|m| match m {
                "Runtime.getProperties" if node_object => Some("Lith.nodeProperties"),
                "Runtime.releaseObject" if node_object => Some("Lith.release"),
                "Lith.osWindow" | "Lith.osTelemetry" | "Lith.osMeasure" | "Lith.osOcclusion"
                | "Lith.interact" | "Lith.frameStatus" | "Page.captureScreenshot" => Some(m),
                _ => ["DOM.", "CSS.", "Overlay.", "Input."]
                    .iter()
                    .any(|d| m.starts_with(d))
                    .then_some(m),
            });
            let result = if ui == Some("Lith.release") {
                Ok(value!({}))
            } else if let Some(method) = ui {
                let mut events = Vec::new();
                let owner = cmd.field("owner").as_str().unwrap_or_default();
                // Clients enable domains before the first component mounts; the
                // UI announces itself later with DOM.documentUpdated.
                let early = method.ends_with(".enable") || method.ends_with(".disable");
                let mut result = dev::command(
                    &dev::Command {
                        owner,
                        method,
                        id: cmd.field("id").as_u64().unwrap_or_default(),
                        params: cmd.field("params").clone(),
                    },
                    &mut events,
                )
                .unwrap_or_else(|| {
                    if early {
                        Ok(value!({}))
                    } else {
                        Err(RpcError::new(
                            ErrorCode::Unavailable,
                            "No UI on this target",
                        ))
                    }
                });
                // The measurement worker replies through the thread-safe event sink.
                if method == "Lith.osMeasure" && matches!(result, Ok(lith_inspector::Value::Null)) {
                    continue;
                }
                // The Elements selection becomes `$0` (HeapProfiler.addInspectedHeapObject's history).
                if method == "DOM.setInspectedNode" {
                    if let Ok(reply) = &mut result {
                        let object = reply.field("object").clone();
                        OBJECTS.with_borrow_mut(|o| o.inspect_remote(owner, object));
                        *reply = value!({});
                    }
                }
                for event in events {
                    self.connection.event(event)?;
                }
                result
            } else if !cmd.field("evaluation").is_null() {
                #[cfg(any(unix, windows))]
                let result = {
                    let result = unsafe { self.evaluate(iso, &cmd) };
                    if self.paused {
                        self.offer()?;
                    }
                    result
                };
                #[cfg(not(any(unix, windows)))]
                let result = Err(unavailable("Evaluation JIT unavailable"));
                result
            } else {
                let resources =
                    if cmd.field("method").as_str() == Some("HeapProfiler.takeHeapSnapshot") {
                        match dev::resource_snapshot() {
                            Ok(scene) => scene,
                            Err(error) => {
                                let code = match error {
                                    SnapshotError::Pending(_) => ErrorCode::Unavailable,
                                    _ => ErrorCode::Internal,
                                };
                                let message = format!("Resource snapshot: {error:?}");
                                self.connection.reply(
                                    cmd.field("owner")
                                        .as_str()
                                        .ok_or(io::ErrorKind::InvalidData)?,
                                    cmd.field("id").as_u64().ok_or(io::ErrorKind::InvalidData)?,
                                    Err(RpcError::new(code, message)),
                                )?;
                                continue;
                            }
                        }
                    } else {
                        None
                    };
                self.dispatch(unsafe { &mut *heap }, idle, &cmd, resources)
            };
            self.debug.drain_retired();
            if let Some(id) = cmd.get("id") {
                self.connection.reply(
                    cmd.field("owner")
                        .as_str()
                        .ok_or(io::ErrorKind::InvalidData)?,
                    id.as_u64().ok_or(io::ErrorKind::InvalidData)?,
                    result,
                )?;
            }
        }
    }

    fn log_entry(&self, level: &str, source: &str, text: &str) {
        for subscriber in &self.log {
            let _ = self.connection.stream_event(Event::new(
                Some(subscriber),
                "Log.entryAdded",
                value!({"entry":{"level":level,"source":source,"timestamp":timestamp(),"text":text}}),
            ));
        }
    }

    fn resume(&mut self) {
        self.pause = None;
        if self.paused {
            self.paused = false;
            // Each stop hands out its own objects; none of them outlives it.
            OBJECTS.with_borrow_mut(|o| o.release("backtrace"));
            let _ = self
                .connection
                .event(Event::new(None, "Debugger.resumed", value!({})));
        }
    }

    fn dispatch(
        &mut self,
        heap: &mut Heap,
        idle: bool,
        cmd: &Packet,
        resources: Option<dev::Snapshot>,
    ) -> Result<Packet, RpcError> {
        let method = cmd
            .field("method")
            .as_str()
            .ok_or_else(|| invalid("Missing method"))?;
        let owner = cmd
            .field("owner")
            .as_str()
            .ok_or_else(|| invalid("Missing owner"))?;
        let context = cmd
            .field("context")
            .as_u64()
            .ok_or_else(|| invalid("Missing context"))?;
        let p = cmd.field("params");
        if method == "disconnect" {
            self.connection.network.disable(owner);
            dev::disconnect(owner);
        }
        match method {
            m if m.starts_with("Network.") => return self.connection.network.command(owner, m, p),
            "Runtime.enable" => {
                self.runtime.insert(owner.into(), context);
            }
            "Runtime.disable" => {
                OBJECTS.with_borrow_mut(|o| o.release_group(owner, "console"));
                self.runtime.remove(owner);
            }
            "Log.enable" => {
                if !self.log.iter().any(|s| s == owner) {
                    self.log.push(owner.into())
                }
            }
            "Log.disable" => self.log.retain(|s| s != owner),
            "Log.clear" | "HeapProfiler.enable" | "Profiler.enable" => {}
            "Runtime.getProperties"
                if p.field("objectId")
                    .as_str()
                    .is_some_and(|s| s.starts_with("scope.")) =>
            {
                return self.debug_command(heap, method, owner, context, p)
            }
            "Runtime.evaluate"
                if self.paused
                    && !p
                        .field("expression")
                        .as_str()
                        // The console's own names; any other `$…` is a variable.
                        .is_some_and(|s| matches!(s, "$0" | "$1" | "$2" | "$3" | "$4")) =>
            {
                return self.debug_command(heap, method, owner, context, p)
            }
            "Debugger.pause" => self.pause = Some(owner.into()),
            "Debugger.resume" => self.resume(),
            "Debugger.disable" | "disconnect" | "Profiler.disable" | "HeapProfiler.disable" => {
                if matches!(method, "disconnect" | "Debugger.disable") {
                    self.debug.disconnect(owner, &mut self.connection);
                }
                if matches!(method, "disconnect" | "Debugger.disable")
                    && self.pause.as_deref() == Some(owner)
                {
                    self.resume()
                }
                if matches!(method, "disconnect" | "Profiler.disable")
                    && self.profiler.as_deref() == Some(owner)
                {
                    self.profiler = None;
                    SAMPLES.with_borrow_mut(|s| s.cpu = None);
                }
                if matches!(method, "disconnect" | "HeapProfiler.disable")
                    && self.sampler.as_deref() == Some(owner)
                {
                    self.sampler = None;
                    heap.allocator.sampled = false;
                    SAMPLES.with_borrow_mut(|s| s.allocations = None);
                }
                if method == "disconnect" {
                    self.runtime.remove(owner);
                    self.log.retain(|s| s != owner);
                    OBJECTS.with_borrow_mut(|o| o.disconnect(owner));
                }
            }
            "image" | "discardImage" => return self.debug_command(heap, method, owner, context, p),
            m if m.starts_with("Debugger.") => {
                return self.debug_command(heap, method, owner, context, p)
            }
            "Profiler.setSamplingInterval" => {
                if self.profiler.is_some() {
                    return Err(state("Profiler already running"));
                }
                self.interval = p
                    .field("interval")
                    .as_u64()
                    .filter(|i| *i > 0)
                    .ok_or_else(|| invalid("Expected positive interval"))?;
            }
            "Profiler.start" => {
                if self.profiler.is_some() {
                    return Err(state("Profiler already running"));
                }
                self.profiler = Some(owner.into());
                SAMPLES.with_borrow_mut(|s| s.cpu = Some(Cpu::new(self.interval)));
            }
            "Profiler.stop" => {
                if self.profiler.as_deref() != Some(owner) {
                    return Err(state("Profiler not running"));
                }
                self.profiler = None;
                let cpu = SAMPLES.with_borrow_mut(|s| s.cpu.take().unwrap());
                if cpu.lost() > 0 {
                    let _ = self.connection.lost(owner, cpu.lost(), "CPU samples");
                }
                return Ok(value!({"profile":cpu.finish(|f| self.debug.call(f))}));
            }
            "HeapProfiler.startSampling" => {
                if self.sampler.is_some() {
                    return Err(state("Allocation sampler already running"));
                }
                self.sampler = Some(owner.into());
                let interval = p.field("samplingInterval").as_u64().unwrap_or(0) as usize;
                SAMPLES.with_borrow_mut(|s| s.allocations = Some(Allocations::new(interval)));
                heap.allocator.sampled = true;
            }
            "HeapProfiler.stopSampling" | "HeapProfiler.getSamplingProfile" => {
                if self.sampler.as_deref() != Some(owner) {
                    return Err(state("Allocation sampler not running"));
                }
                let (profile, cut) = SAMPLES.with_borrow(|s| {
                    let a = s.allocations.as_ref().unwrap();
                    (a.profile(|f| self.debug.call(f)), a.lost())
                });
                if cut > 0 {
                    let _ = self.connection.lost(owner, cut, "allocation stack tails");
                }
                if method == "HeapProfiler.stopSampling" {
                    self.sampler = None;
                    heap.allocator.sampled = false;
                    SAMPLES.with_borrow_mut(|s| s.allocations = None);
                }
                return Ok(value!({"profile":profile}));
            }
            "Runtime.getHeapUsage" => return Ok(heap_usage(heap)),
            "HeapProfiler.collectGarbage" | "HeapProfiler.takeHeapSnapshot" => {
                // This dispatch is unreachable during exception construction.
                unsafe { heap::collect(heap, idle) };
                if method == "HeapProfiler.takeHeapSnapshot" {
                    let id = cmd.field("id");
                    if !idle {
                        self.log_entry("info", "other", "Conservative stack scanning may retain objects through stale pointer-like words.");
                    }
                    let mut graph = unsafe { heap::graph(heap) };
                    if let Some(scene) = resources {
                        heap::add_resources(&mut graph, &scene)
                            .map_err(|e| RpcError::new(ErrorCode::Internal, e))?;
                    }
                    self.connection
                        .snapshot(
                            owner,
                            id.as_u64().ok_or_else(|| invalid("Missing id"))?,
                            graph,
                            p.field("reportProgress").as_bool() == Some(true),
                        )
                        .map_err(|_| {
                            RpcError::new(ErrorCode::Internal, "Snapshot transport failed")
                        })?;
                }
            }
            _ => {
                return OBJECTS
                    .with_borrow_mut(|o| unsafe { o.dispatch(heap, owner, context, method, p) })
            }
        }
        Ok(value!({}))
    }
}

fn heap_usage(heap: &Heap) -> Packet {
    // Match GC live_before/live_after. Capacity includes reusable small pages
    // and large payloads, excluding guard padding and retired mappings.
    let allocator = &heap.allocator;
    let large: usize = allocator
        .large_objects()
        .map(|p| unsafe { allocator.allocation_size(p) })
        .sum();
    let total = allocator.page_count() * crate::allocator::PAGE_SIZE + large;
    // The blocks behind byte arrays are outside this heap. A UI tree is no garbage-collected heap of its own.
    value!({"usedSize":allocator.live_bytes,"totalSize":total,"embedderHeapUsedSize":0,"backingStorageSize":heap.gc.external_bytes})
}

#[cfg(test)]
mod gate_tests {
    use super::*;

    #[test]
    fn usage_counts_active_pages_and_large_blocks_without_retired_mappings() {
        use crate::{allocator::PAGE_SIZE, gc::count::Birth, heap::Mode};
        let mut heap = Heap::new(Mode::Isolate, core::ptr::null());
        unsafe {
            heap.allocate(lith_abi::TYPE_CAPTURED_SCALAR, 16, Birth::NoZct);
            heap.allocate(lith_abi::TYPE_CAPTURED_SCALAR, 1024, Birth::NoZct);
            heap.allocator.set_guarded(true);
            let retired = heap.allocator.allocate(2048);
            heap.allocator.free(retired);
        }
        assert!(heap.allocator.retired_bytes() > 0);
        heap.gc.external(4096);
        let usage = heap_usage(&heap);
        assert_eq!(usage.field("usedSize").as_u64(), Some(16 + 1024));
        assert_eq!(usage.field("totalSize").as_u64(), Some(PAGE_SIZE as u64 + 1024));
        assert_eq!(usage.field("backingStorageSize").as_u64(), Some(4096));
        assert_eq!(usage.field("embedderHeapUsedSize").as_u64(), Some(0));
    }

    #[test]
    fn locate_gate_transitions_never_clobber_full_gate() {
        GATE.with(|g| g.store(GATE_FULL, Ordering::Release));
        // Leaving a `.tsx` frame while GATE_FULL is armed must NOT disarm it.
        sync_locate_gate(true, false);
        assert_eq!(GATE.with(|g| g.load(Ordering::Acquire)), GATE_FULL);
        // Entering a `.tsx` frame while GATE_FULL is armed must NOT downgrade it.
        sync_locate_gate(false, true);
        assert_eq!(GATE.with(|g| g.load(Ordering::Acquire)), GATE_FULL);

        // Leaving a `.tsx` frame when only GATE_LOCATE is armed disarms to GATE_OFF.
        GATE.with(|g| g.store(GATE_LOCATE, Ordering::Release));
        sync_locate_gate(true, false);
        assert_eq!(GATE.with(|g| g.load(Ordering::Acquire)), GATE_OFF);
    }

    #[test]
    fn guard_drop_resets_thread_local_gate_and_locator() {
        GATE.with(|g| g.store(GATE_FULL, Ordering::Release));
        dev::set_locator(Some(dev::Locator { here: locate, line: source_line }));
        drop(Guard);
        assert_eq!(GATE.with(|g| g.load(Ordering::Acquire)), GATE_OFF);
        // With locator cleared and GATE_OFF, entering a `.tsx` frame will not arm GATE_LOCATE unless a UI dev handler is registered.
        sync_locate_gate(false, true);
        if !dev::registered() {
            assert_eq!(GATE.with(|g| g.load(Ordering::Acquire)), GATE_OFF);
        }
        GATE.with(|g| g.store(GATE_OFF, Ordering::Release));
    }
}
