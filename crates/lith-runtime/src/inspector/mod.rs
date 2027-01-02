//! Owner-thread inspector. The reader only queues commands and signals Reference.
//! Roots and sampling state stay independently accessible during Full GC.
mod debugger;
mod eval;
mod frames;
#[cfg(any(unix, windows))]
mod jit;
mod memory;
mod objects;
use crate::{
    debug_hooks::{Attached, Hooks},
    heap::Heap,
    inspect_heap as heap,
    isolate::{Isolate, Reference},
    object::array,
};
use lith_abi::{ArrayObject, Value, INSPECT_CHAINS, INSPECT_STATEMENTS};
use lith_inspector::{
    dev::{self, ErrorCode, Event, RpcError},
    profile::{Allocations, Cpu, Frame},
    value, Connection, Fields, Value as Packet,
};
use frames::{Detail, Place};
use objects::Objects;
use std::{
    cell::RefCell,
    collections::HashMap,
    hash::{BuildHasherDefault, Hasher},
    io,
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering},
        mpsc, Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

/// Fast non-cryptographic hasher for internal pointer/integer caches on the
/// addresses (avoids SipHash-1-3 on every statement of a program that is watched).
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

static POLL_FULL_COUNT: AtomicU64 = AtomicU64::new(0);
static STR_DECODE_COUNT: AtomicU64 = AtomicU64::new(0);
static STATS_EMITTED: AtomicBool = AtomicBool::new(false);

// The inspector module is private. Expose its process counters through the public heap API.
impl Heap {
    /// Statements that called the debugger, and texts of functions that were decoded.
    pub fn inspect_counters() -> (u64, u64) {
        (POLL_FULL_COUNT.load(Ordering::Relaxed), STR_DECODE_COUNT.load(Ordering::Relaxed))
    }
}

fn emit_stats_if_requested() {
    if std::env::var_os("LITH_INSPECT_STATS").is_some_and(|v| v == "1")
        && !STATS_EMITTED.swap(true, Ordering::AcqRel)
    {
        eprintln!(
            "[inspect-stats] {{\"pollFull\":{},\"strDecode\":{}}}",
            POLL_FULL_COUNT.load(Ordering::Relaxed),
            STR_DECODE_COUNT.load(Ordering::Relaxed),
        );
    }
}

#[derive(Default)]
struct Samples {
    cpu: Option<Cpu>,
    allocations: Option<Allocations>,
    /// The latest exception (its heap ID) and the frames that raised it first, for `uncaught`.
    thrown: (Option<u64>, Vec<Place>),
}

/// Says when the next sample of the CPU profile is due: it opens the gate, and the next statement takes the sample.
struct Ticker {
    due: Arc<AtomicBool>,
    stop: Option<mpsc::Sender<()>>,
    thread: Option<std::thread::JoinHandle<()>>,
}
impl Ticker {
    fn start(interval: Duration) -> io::Result<Self> {
        let due = Arc::new(AtomicBool::new(true));
        let (stop, stopped) = mpsc::channel();
        let (thread, flag) = (frames::thread(), due.clone());
        thread.arm();
        let thread = std::thread::Builder::new().name("lith-profile".into()).spawn(move || {
            while stopped.recv_timeout(interval) == Err(mpsc::RecvTimeoutError::Timeout) {
                flag.store(true, Ordering::Release);
                thread.arm();
            }
        })?;
        Ok(Self { due, stop: Some(stop), thread: Some(thread) })
    }
}
impl Drop for Ticker {
    fn drop(&mut self) {
        self.stop = None;
        let _ = self.thread.take().unwrap().join();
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
    /// While a client takes a CPU profile.
    ticker: Option<Ticker>,
    // Drop frame and connection owners before executable storage.
    #[cfg(any(unix, windows))]
    arena: Option<lith_core::jit_exec::EvalArena>,
}
thread_local! {
    static EVALUATING: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static SESSION: RefCell<Option<Session>> = const { RefCell::new(None) };
    // GC can retire objects while pump holds SESSION across a command.
    static PENDING_RETIRED: RefCell<Vec<u64>> = const { RefCell::new(Vec::new()) };
    static SAMPLES: RefCell<Samples> = RefCell::new(Samples::default());
    static OBJECTS: RefCell<Objects> = RefCell::new(Objects::default());
}

pub(crate) fn roots() -> (Vec<Value>, Vec<Value>) {
    (
        OBJECTS.with_borrow(Objects::roots),
        frames::roots(),
    )
}

/// A block is born in a heap that is sampled.
/// # Safety
/// `p` is that block: nothing of it is written but the header.
unsafe fn allocated(p: *mut lith_abi::ObjectHeader, bytes: usize) {
    SAMPLES.with_borrow_mut(|s| {
        if let Some(a) = s.allocations.as_mut().and_then(|a| a.due(bytes).then_some(a)) {
            a.record(heap::number(p), bytes, &frames::stack());
        }
    });
}
/// From now on births are recorded in `record`, or none is asked for.
fn sample_births(heap: &mut Heap, record: Option<Allocations>) {
    heap.allocator.sample(record.is_some());
    SAMPLES.with_borrow_mut(|s| s.allocations = record);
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

pub(crate) static HOOKS: Hooks = Hooks {
    attach,
    idle,
    parked,
    uncaught,
    flush: lith_inspector::flush,
    roots: heap::add_roots,
    allocated,
    retired: heap::retire,
    block_retired: heap::retire_block,
};

struct Guard;
impl Attached for Guard {
    fn finish(self: Box<Self>, code: i32) {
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
        lith_inspector::dev::set_sink(None);
        #[cfg(feature = "lapis")]
        lith_inspector::dev::unregister();
        #[cfg(feature = "lapis")]
        dev::set_locator(None);
        OBJECTS.set(Objects::default());
        SAMPLES.set(Samples::default());
        heap::forget();
        // Drop the session (including its eval arena) after all thread-local roots.
        SESSION.set(None);
        frames::forget();
        PENDING_RETIRED.set(Vec::new());
    }
}
fn attach(
    thread: u32,
    reference: Arc<Reference>,
    heap: &mut Heap,
) -> io::Result<Option<Box<dyn Attached>>> {
    let shared = frames::thread();
    let Some(connection) = lith_inspector::attach(thread, move || {
        shared.arm();
        reference.wake()
    })?
    else {
        return Ok(None);
    };
    let guard = Guard;
    POLL_FULL_COUNT.store(0, Ordering::Relaxed);
    STR_DECODE_COUNT.store(0, Ordering::Relaxed);
    STATS_EMITTED.store(false, Ordering::Relaxed);
    lith_inspector::dev::set_sink(Some(connection.sink()));
    #[cfg(feature = "lapis")]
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
        ticker: None,
    }));
    SESSION.with_borrow_mut(|s| {
        let session = s.as_mut().unwrap();
        session.pump(heap, std::ptr::null_mut(), None)
    })?;
    Ok(Some(Box::new(guard)))
}

/// The event loop is about to wait for work.
fn parked() {
    SAMPLES.with_borrow_mut(|s| {
        if let Some(cpu) = &mut s.cpu {
            cpu.idle();
        }
    });
}

fn idle(heap: &mut Heap) {
    pump(heap, std::ptr::null_mut(), None);
}

// Creation sites. UI libraries call this from managed calls, never from pump.
#[cfg(feature = "lapis")]
fn locate() -> Option<dev::Location> {
    let frame = frames::element_place()?;
    let (script_id, url) = SESSION
        .try_with(|s| {
            let s = s.try_borrow().ok()?;
            s.as_ref()?.debug.script_of_url(&frame.url, frame.image)
        })
        .ok()??;
    Some(dev::Location {
        script_id,
        url,
        line: frame.line,
        column: frame.column,
    })
}
#[cfg(feature = "lapis")]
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
                frames::set_gate(frames::GATE_OFF);
                lith_inspector::dev::set_sink(None);
                #[cfg(feature = "lapis")]
                dev::set_locator(None);
                OBJECTS.set(Objects::default());
                if let Some(heap) = unsafe { heap.as_mut() } { sample_births(heap, None); }
                SAMPLES.with_borrow_mut(|s| s.cpu = None);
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
    if !frames::raised(escaping != 0) {
        return;
    }
    let id = heap::read_id(&(*iso).heap, value);
    SAMPLES.with_borrow_mut(|s| {
        // The library's callers catch and throw again.
        if id.is_none() || id != s.thrown.0 {
            s.thrown = (id, frames::links().take(32).map(|at| Place::of(at)).collect());
        }
    });
    let caught = SESSION.with_borrow_mut(|s| s.as_mut().is_some_and(|s| s.debug.caught()));
    pump(std::ptr::addr_of_mut!((*iso).heap), iso, Some((value, caught)));
}

// Only a statement or exception poll may enter the command loop. The other calls never invoke
// managed code or GC, even during exception sentinel propagation.

/// A coroutine starts or goes on (`job` is 0), or one of the two functions of a promise that link a reaction to who asked for it.
#[cold]
#[no_mangle]
pub unsafe extern "C" fn lith_inspect_enter(iso: *mut Isolate, job: Value, register: u32) {
    if EVALUATING.get() {
        return;
    }
    SESSION.with_borrow_mut(|s| {
        if let Some(s) = s {
            s.debug.enter(&(*iso).heap, job, register != 0);
        }
    });
}
/// A coroutine is about to return to wait.
#[cold]
#[no_mangle]
pub unsafe extern "C" fn lith_inspect_suspend(iso: *mut Isolate) {
    if EVALUATING.get() {
        return;
    }
    SESSION.with_borrow_mut(|s| {
        if let Some(s) = s {
            s.debug.suspend(&(*iso).heap);
        }
    });
}

#[no_mangle]
pub unsafe extern "C" fn lith_inspect_poll(iso: *mut Isolate, site: u32, values: *mut Value, count: u32) {
    // A coroutine wants to be heard, and its statements do not.
    if EVALUATING.get() || frames::gate() != INSPECT_STATEMENTS {
        return;
    }
    let Some(at) = frames::links().next() else { return };
    (*at.as_ptr()).site = site + 1;
    POLL_FULL_COUNT.fetch_add(1, Ordering::Relaxed);
    SESSION.with_borrow_mut(|s| match s {
        Some(s) => {
            if s.ticker.as_ref().is_some_and(|t| t.due.swap(false, Ordering::AcqRel)) {
                SAMPLES.with_borrow_mut(|s| if let Some(cpu) = &mut s.cpu { cpu.tick(&frames::stack()); });
            }
            s.debug.remember(&(*iso).heap, at);
            s.debug.place(&mut s.connection);
        }
        None => frames::set_gate(frames::GATE_OFF),
    });
    frames::detail(at, |frame| {
        frame.polling = true;
        frame.site = site;
        frame.roots.clear();
        if count != 0 {
            frame.roots.extend_from_slice(std::slice::from_raw_parts(values, count as usize));
        }
    });
    pump(std::ptr::addr_of_mut!((*iso).heap), iso, None);
    frames::detail(at, |frame| {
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
unsafe fn uncaught(heap: &Heap, value: Value) {
    SESSION.with_borrow(|session| {
        let Some(s) = session.as_ref().filter(|s| !s.runtime.is_empty()) else { return };
        let (raised, frames) = SAMPLES.with_borrow_mut(|samples| std::mem::take(&mut samples.thrown));
        let frames = if raised == heap::read_id(heap, value) { frames } else { Vec::new() };
        let calls: Vec<_> = frames.into_iter().map(|f| s.debug.call(&f.frame())).collect();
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
            let _ = s.connection.event(Event::new(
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
        #[cfg(feature = "lapis")]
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
            frames::set_gate(if self.debug.observing() || self.pause.is_some() {
                INSPECT_STATEMENTS
            } else if self.debug.tracing() {
                INSPECT_CHAINS
            } else {
                self.debug.lose_chains();
                frames::GATE_OFF
            });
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
            #[cfg(feature = "lapis")]
            if self.ui_command(&cmd)? {
                continue;
            }
            let result = if !cmd.field("evaluation").is_null() {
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
                #[cfg(feature = "lapis")]
                let resources =
                    if cmd.field("method").as_str() == Some("HeapProfiler.takeHeapSnapshot") {
                        match dev::resource_snapshot() {
                            Ok(scene) => scene,
                            Err(error) => {
                                let code = match error {
                                    dev::SnapshotError::Pending(_) => ErrorCode::Unavailable,
                                    _ => ErrorCode::Internal,
                                };
                                let message = format!("Resource snapshot: {error:?}");
                                self.reply(&cmd, Err(RpcError::new(code, message)))?;
                                continue;
                            }
                        }
                    } else {
                        None
                    };
                self.dispatch(
                    unsafe { &mut *heap },
                    idle,
                    &cmd,
                    #[cfg(feature = "lapis")]
                    resources,
                )
            };
            self.reply(&cmd, result)?;
        }
    }

    #[cfg(feature = "lapis")]
    fn ui_command(&mut self, cmd: &Packet) -> io::Result<bool> {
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
        let Some(method) = ui else { return Ok(false) };
        let result = if method == "Lith.release" {
            Ok(value!({}))
        } else {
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
                return Ok(true);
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
        };
        self.reply(cmd, result)?;
        Ok(true)
    }

    fn reply(&mut self, cmd: &Packet, result: dev::Reply) -> io::Result<()> {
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
        Ok(())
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
        #[cfg(feature = "lapis")] resources: Option<dev::Snapshot>,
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
            #[cfg(feature = "lapis")]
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
                    self.ticker = None;
                    SAMPLES.with_borrow_mut(|s| s.cpu = None);
                }
                if matches!(method, "disconnect" | "HeapProfiler.disable")
                    && self.sampler.as_deref() == Some(owner)
                {
                    self.sampler = None;
                    sample_births(heap, None);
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
                self.ticker = Some(Ticker::start(Duration::from_micros(self.interval))
                    .map_err(|e| RpcError::new(ErrorCode::Internal, e.to_string()))?);
                self.profiler = Some(owner.into());
                SAMPLES.with_borrow_mut(|s| s.cpu = Some(Cpu::new()));
            }
            "Profiler.stop" => {
                if self.profiler.as_deref() != Some(owner) {
                    return Err(state("Profiler not running"));
                }
                self.profiler = None;
                self.ticker = None;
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
                sample_births(heap, Some(Allocations::new(interval)));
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
                    sample_births(heap, None);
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
                    let graph = unsafe { heap::graph(heap) };
                    #[cfg(feature = "lapis")]
                    let graph = if let Some(scene) = resources {
                        let mut graph = graph;
                        heap::add_resources(&mut graph, &scene)
                            .map_err(|e| RpcError::new(ErrorCode::Internal, e))?;
                        graph
                    } else {
                        graph
                    };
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
    fn the_end_of_a_session_closes_the_gate() {
        frames::thread().arm();
        assert_eq!(frames::gate(), INSPECT_STATEMENTS);
        drop(Guard);
        assert_eq!(frames::gate(), frames::GATE_OFF);
    }

    /// The timer lives as long as the profile.
    #[test]
    fn a_profile_opens_the_gate_when_a_sample_is_due_and_not_after_its_end() {
        let ticker = Ticker::start(Duration::from_millis(1)).unwrap();
        for _ in 0..3 {
            let start = std::time::Instant::now();
            while !(ticker.due.load(Ordering::Acquire) && frames::gate() == INSPECT_STATEMENTS) {
                assert!(start.elapsed() < Duration::from_secs(10));
                std::thread::yield_now();
            }
            frames::set_gate(frames::GATE_OFF);
            ticker.due.store(false, Ordering::Release);
        }
        let due = ticker.due.clone();
        drop(ticker);
        assert_eq!(Arc::strong_count(&due), 1, "the thread has ended");
        due.store(false, Ordering::Release);
        frames::set_gate(frames::GATE_OFF);
        std::thread::sleep(Duration::from_millis(20));
        assert!(!due.load(Ordering::Acquire) && frames::gate() == frames::GATE_OFF);
    }
}
