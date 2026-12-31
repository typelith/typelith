//! J: raw ABI and reentrant callback boundary. Never borrow Isolate across a
//! program call: callbacks may mutate timers/ports through the same raw pointer.
use super::messaging::Envelope;
use super::*;
use crate::{debug_hooks, scheduler::{port::Ports, run::Host, Task}};
use std::vec::Vec;

/// The four entries of the program a Session runs: the main program's static symbols, or those of a closed-world
/// program a JIT linked into this process (a MacroWorker, lith:internal:jit). Workers inherit their parent's.
#[derive(Clone, Copy)]
pub struct ProgramVtable {
    info: *const ProgramInfo,
    init: LithprogInitFn,
    checkpoint: LithprogCheckpointFn,
    report: LithprogReportFn,
    /// An embedded program, like a JIT image, may be unloaded when its entry
    /// returns. Child Workers inherit that lifetime with the program code.
    pub(super) embedded: bool,
}
// SAFETY: the metadata and code of a program are immutable and outlive every isolate running it (a JIT unloads a program
// only after the exit notice of every Worker running it, and a Worker posts that notice after its isolate is gone and
// after the Workers it started on that program ended: Session::finish, Isolate::end_workers).
unsafe impl Send for ProgramVtable {}
unsafe impl Sync for ProgramVtable {}
impl ProgramVtable {
    /// Whether this is the program this binary was linked with (not one a JIT linked in and may unload).
    pub(crate) fn is_main(&self) -> bool {
        ptr::eq(self.info, ptr::addr_of!(lithprog_info))
    }
    /// The program this binary was linked with.
    pub fn main() -> Self {
        Self {
            info: ptr::addr_of!(lithprog_info),
            init: lithprog_init,
            checkpoint: lithprog_checkpoint,
            report: lithprog_report,
            embedded: cfg!(target_os = "ios"),
        }
    }
    /// A test program's metadata with this binary's program entries (runtime tests).
    /// # Safety
    /// Same metadata lifetime/immutability contract as Isolate::new.
    #[cfg(test)]
    pub(crate) unsafe fn with_info(info: *const ProgramInfo) -> Self {
        Self { info, ..Self::main() }
    }
    /// Construct a `ProgramVtable` from four 64-bit addresses (`lithprog_{info,init,checkpoint,report}`).
    /// # Safety
    /// The addresses are `lithprog_info`, `lithprog_init`, `lithprog_checkpoint` and `lithprog_report` of one program
    /// compiled against this runtime's ABI, linked until every isolate running it is gone.
    pub unsafe fn from_addresses(info: u64, init: u64, checkpoint: u64, report: u64) -> Option<Self> {
        if info == 0 || init == 0 || checkpoint == 0 || report == 0 {
            return None;
        }
        Some(Self {
            info: info as usize as *const ProgramInfo,
            embedded: false,
            init: core::mem::transmute::<usize, LithprogInitFn>(init as usize),
            checkpoint: core::mem::transmute::<usize, LithprogCheckpointFn>(checkpoint as usize),
            report: core::mem::transmute::<usize, LithprogReportFn>(report as usize),
        })
    }
}

pub struct Session {
    isolate: Box<Isolate>,
    program: ProgramVtable,
    unpin_work: bool,
}
impl Session {
    // Return whether a JS checkpoint made progress on its finalizer queue.
    fn after_collection(&mut self) -> bool {
        self.unpin_work &= !self.isolate.heap.gc.zct.is_empty();
        // Both callbacks can reenter the isolate. No heap borrow may cross either call.
        let hook = self.isolate.napi;
        if !hook.is_null() {
            unsafe { ((*hook).drain)(hook); }
        }
        let before = self.isolate.heap.gc.weak.pending_count();
        if before == 0 || self.exit_code().is_some() {
            return false;
        }
        let status = self.checkpoint();
        if status != STATUS_OK {
            self.report(status);
            return false;
        }
        // A host checkpoint may leave the queue untouched.
        self.isolate.heap.gc.weak.pending_count() < before
    }
    fn next_job(&mut self) -> Option<u64> {
        self.isolate.scheduler.timers.deadline().into_iter().chain(self.isolate.async_waiters.deadline()).min()
    }
    /// The program has been quiet: run the put-off Full, unless a job is waiting or due before it could end. A message, a
    /// due timer or an exit request then still stops it.
    #[cold]
    fn quiet_collection(&mut self, now: u64) {
        use crate::gc::collect::{quiet, IDLE_QUIET};
        let next = self.next_job();
        let reference = self.isolate.reference.clone();
        let busy = || {
            reference.mailbox.has_messages() || reference.exit_requested.load(Ordering::Acquire)
                || next.is_some_and(|at| crate::platform::time::monotonic().is_ok_and(|now| now >= at))
        };
        let heap = &mut self.isolate.heap;
        let end = now.saturating_add(heap.gc.policy.full_estimate(heap.gc.pressure()));
        if busy() || next.is_some_and(|at| at <= end) {
            heap.gc.policy.idle_window = Some(next.map_or(now, |at| at.max(now)).saturating_add(IDLE_QUIET));
            return;
        }
        let before = heap.gc.policy.abandoned;
        // No program frames, and KeepDuringJob ended with the last job.
        unsafe { quiet(heap, &busy); }
        if heap.gc.policy.abandoned > before {
            heap.gc.policy.idle_window = Some(now.saturating_add(IDLE_QUIET));
        }
        // The ZCT drain can enqueue finalizers even when the graph was abandoned.
        if self.after_collection() {
            self.safepoint();
        }
    }
    pub fn new(entry: u32, args: Vec<Vec<u8>>) -> Result<Self, Status> {
        Self::with_program(ProgramVtable::main(), entry, args)
    }
    /// A Worker isolate linked to its parent (worker.rs), running `program`.
    pub fn worker(
        program: ProgramVtable,
        entry: u32,
        args: Vec<Vec<u8>>,
        mut link: crate::worker::Link,
    ) -> Result<Self, Status> {
        let mut session = match link.image.take() {
            Some(image) => Self::start(unsafe { Isolate::new_with_handle(image, entry)? }, program, args)?,
            None => Self::with_program(program, entry, args)?,
        };
        session.isolate.worker = Some(link);
        Ok(session)
    }
    /// After the loop of a Worker isolate ended: destroy the isolate, then tell the parent (an uncaught exception first,
    /// then the exit code) on the parent's port for this Worker. Messages the Worker posted earlier are ahead in the same
    /// mailbox. The notice comes last because it is the parent's proof that this Worker no longer runs its program's code
    /// or reads its metadata (the heap's teardown walks the program's type table): a JIT unloads a program once the exit
    /// of every Worker running it arrived (MacroWorker), so a notice before the teardown is a use-after-unmap.
    pub fn finish(mut self, code: i32) {
        let link = self.isolate.worker.take();
        let uncaught = self.isolate.uncaught;
        drop(self);
        let Some(link) = link else { return };
        if uncaught {
            link.parent.post(Envelope::immediate(link.port, STATUS_EXCEPTION, Immediate::new(VAL_UNDEFINED).unwrap()));
        }
        let code = Immediate::new(Value::number(code as f64)).unwrap();
        link.parent.post(Envelope::immediate(link.port, STATUS_CLOSED, code));
    }
    /// A vtable satisfies Isolate::new's metadata contract by construction (ProgramVtable::from_addresses).
    pub fn with_program(
        program: ProgramVtable,
        entry: u32,
        args: Vec<Vec<u8>>,
    ) -> Result<Self, Status> {
        Self::start(unsafe { Isolate::new(program.info, entry)? }, program, args)
    }
    fn start(mut isolate: Box<Isolate>, program: ProgramVtable, args: Vec<Vec<u8>>) -> Result<Self, Status> {
        if unsafe { enter(&mut *isolate) } != STATUS_OK {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        isolate.arguments = args;
        isolate.program = Some(program);
        Ok(Self { isolate, program, unpin_work: false })
    }
    pub fn reference(&self) -> Arc<Reference> {
        self.isolate.reference.clone()
    }
    fn raw(&mut self) -> *mut lith_abi::Isolate {
        (&mut *self.isolate as *mut Isolate).cast()
    }
    pub(crate) fn set_process_owner(&mut self, owns_process: bool) {
        self.program.embedded = !owns_process;
        self.isolate.program = Some(self.program);
    }
    pub(crate) fn termination_code(&self) -> Option<i32> {
        if self.isolate.exception() == VAL_EXCEPTION { self.exit_code() } else { None }
    }
    pub fn initialize(&mut self) -> Status {
        let entry = self.isolate.entry;
        unsafe { (self.program.init)(self.raw(), entry) }
    }
    /// The entry module threw. Its evaluation is a promise that is rejected, so the jobs it had queued run before the
    /// report, and the first of them that throws is reported instead.
    pub(crate) fn fail_entry(&mut self, status: Status) -> i32 {
        let thrown = self.isolate.take_exception();
        let jobs = self.checkpoint();
        let code = self.termination_code();
        if code.is_some() || jobs != STATUS_OK {
            unsafe { count::release(&mut self.isolate.heap, thrown.0) };
            if code.is_none() {
                self.report(jobs);
            }
        } else {
            unsafe { self.isolate.restore_exception(thrown) };
            self.report(status);
        }
        code.unwrap_or(1)
    }
    /// Prediction for the idle hook (gc::collect::idle skips an unobservable
    /// final collection): run() stops after this safepoint unless a producer
    /// posts meanwhile. Staged messages for a bound, non-keep-alive port are
    /// not checked; a wrong prediction only delays that collection.
    fn stopping(&self) -> bool {
        if crate::scheduler::OBSERVER.get().is_some() {
            return false;
        }
        self.isolate.reference.exit_requested.load(Ordering::Acquire)
            || (!self.isolate.scheduler.active() && !self.isolate.reference.mailbox.has_messages())
    }
    fn call(&mut self, closure: Value, removed: bool, message: Option<Envelope>) -> Status {
        unsafe {
            // Removed registrations transfer their root; persistent ones acquire
            // a temporary root before a reentrant callback can close/cancel them.
            if !removed {
                count::retain(closure);
            }
            let mut args = [VAL_UNDEFINED; 2];
            let argc = if let Some(message) = message {
                let sent = message.status();
                args[0] = Value::number(sent.0 as f64);
                let clone = message.is_clone();
                match message.adopt(&mut self.isolate) {
                    Ok(value) => args[1] = value,
                    // What ended a Worker stays an error of it, also when the value does not cross to this program.
                    Err(_) if clone && sent == STATUS_EXCEPTION => {}
                    Err(error) if clone => args[0] = Value::number(error.status().0 as f64),
                    Err(error) => {
                        count::release(&mut self.isolate.heap, closure);
                        crate::gc::adopt::raise_adoption_error(self.raw(), error);
                        return STATUS_EXCEPTION;
                    }
                }
                count::retain(args[1]);
                2
            } else {
                0
            };
            let mut out = VAL_UNDEFINED;
            let status = lithrt_call(
                self.raw(),
                ObjectPtr::from_header(closure.0 as *mut ObjectHeader),
                args.as_ptr(),
                argc,
                &mut out,
            );
            let heap = &mut self.isolate.heap;
            if argc != 0 {
                count::release(heap, args[1]);
            }
            count::release(heap, closure);
            status
        }
    }
}
impl Host for Session {
    fn exit_code(&self) -> Option<i32> {
        let reference = &self.isolate.reference;
        reference
            .exit_requested
            .load(Ordering::Acquire)
            .then(|| reference.exit_code.load(Ordering::Acquire))
    }
    fn wake_sequence(&self) -> u32 {
        self.isolate.reference.wake_sequence.load(Ordering::Acquire)
    }
    fn controls(&mut self) {
        if let Some(hooks) = debug_hooks::hooks() { (hooks.idle)(&mut self.isolate.heap); }
        // Put newly unpinned objects in the ZCT before consuming a due idle window.
        while let Some(value) = self.isolate.reference.mailbox.pop_unpin() {
            self.unpin_work |= unsafe { count::unpin(&mut self.isolate.heap, value) };
        }
        if let Some(at) = self.isolate.heap.gc.policy.idle_window {
            let now = self.now().unwrap_or(u64::MAX);
            if now >= at {
                self.quiet_collection(now);
            }
        }
        crate::scheduler::observe(crate::scheduler::Event::Idle(&self.isolate.reference));
    }
    fn macrotask(&mut self, now: u64) -> Option<Status> {
        self.isolate.async_waiters.expire(now);
        let task = self
            .isolate
            .scheduler
            .next(now, &self.isolate.reference.mailbox)?;
        Some(match task {
            Task::Call { closure, removed } => self.call(closure, removed, None),
            Task::Message(message) => {
                let port = message.port();
                if let Some((closure, removed)) = self.isolate.scheduler.ports.delivery(port) {
                    self.isolate.async_waiters.delivered(port);
                    self.call(closure, removed, Some(message))
                } else {
                    if Ports::<Value>::predefined(port) {
                        self.isolate.scheduler.staging.push(message);
                    }
                    STATUS_OK
                }
            }
        })
    }
    fn checkpoint(&mut self) -> Status {
        if self.termination_code().is_some() {
            return STATUS_CANCELLED;
        }
        let status = unsafe { (self.program.checkpoint)(self.raw()) };
        // Even a host checkpoint which exits abruptly ends the current job.
        if status != STATUS_OK {
            unsafe { crate::gc::weak::clear_kept(&mut self.isolate.heap); }
        }
        status
    }
    fn safepoint(&mut self) {
        loop {
            // Program init/invoke/checkpoint frames have returned; scheduler
            // roots are counted. Allocation-point scanning would retain dead
            // temporaries from the previous job and delay weak collection.
            if let Some(collect) = self.isolate.heap.at_idle {
                self.isolate.heap.gc.policy.idle_exit = self.stopping();
                crate::gc::collect::schedule_idle(&mut self.isolate.heap.gc, || {
                    crate::platform::time::monotonic().unwrap_or(u64::MAX)
                });
                unsafe { collect(&mut self.isolate.heap); }
                self.isolate.heap.gc.policy.idle_exit = false;
            }
            if !self.after_collection() {
                return;
            }
        }
    }
    fn report(&mut self, status: Status) {
        if self.termination_code().is_some() {
            return;
        }
        self.isolate.uncaught = true;
        let frames = crate::symbolize::format(&crate::symbolize::symbolize(self.isolate.throw_trace.frames()));
        unsafe {
            let mut exception = self.isolate.exception();
            if exception == VAL_HOLE {
                let text = std::format!("Runtime task failed with status {}", status.0);
                let p = crate::object::string::from_ascii(&mut self.isolate.heap, text.as_bytes(), Birth::Normal);
                exception = if p.is_null() { Value::number(status.0 as f64) } else { Value::from_ptr(p) };
            }
            // report can reenter the isolate and throw during string conversion.
            count::retain(exception);
            self.isolate.set_exception(VAL_HOLE);
            (self.program.report)(self.raw(), exception);
            self.isolate.set_exception(VAL_HOLE);
            if let Some(hooks) = debug_hooks::hooks() { (hooks.uncaught)(&self.isolate.heap, exception); }
            count::release(&mut self.isolate.heap, exception);
        }
        if self.isolate.uncaught && !frames.is_empty() {
            self.isolate.output.write(2, frames.as_bytes());
        }
        // A diagnostic is not successful completion: stop before another macrotask can run.
        self.isolate.reference.request_exit(1);
    }
    fn keep_alive(&self) -> bool {
        self.isolate.scheduler.active()
    }
    fn before_end(&mut self) -> Option<Status> {
        // A message can arrive after `macrotask` looked: the loop goes on, and closes later or never.
        if self.isolate.reference.mailbox.has_messages() {
            return None;
        }
        let closure = self.isolate.scheduler.ports.close(IDLE_PORT)?;
        Some(self.call(closure, true, None))
    }
    fn close_if_empty(&self) -> bool {
        self.isolate.reference.mailbox.close_if_empty()
    }
    fn deadline(&mut self) -> Option<u64> {
        self.next_job().into_iter().chain(self.isolate.heap.gc.policy.idle_window).min()
    }
    fn before_park(&mut self) -> bool {
        use crate::gc::{collect::{collect_with_roots, Strength}, roots::RootSnapshot, trace::CompiledTrace};
        let heap = &mut self.isolate.heap;
        if !core::mem::take(&mut self.unpin_work) || heap.gc.zct.is_empty() {
            return false;
        }
        // Releasing the last pin can post the very message we would wait for.
        let trace = CompiledTrace::new(heap);
        let before = heap.allocator.live_bytes;
        unsafe { collect_with_roots(heap, &trace, Strength::Zct, RootSnapshot::default()); }
        // Resume a bounded sweep on the next turn, but never spin on inspector roots.
        self.unpin_work = heap.allocator.live_bytes < before;
        self.after_collection();
        true
    }
    fn now(&self) -> Result<u64, crate::scheduler::run::HostError> {
        crate::platform::time::monotonic().map_err(|_| crate::scheduler::run::HostError)
    }
    fn wait(&self, sequence: u32, deadline: Option<u64>) -> Result<(), crate::scheduler::run::HostError> {
        if let Some(hooks) = debug_hooks::hooks() { (hooks.parked)(); }
        let reference = &self.isolate.reference;
        reference.mailbox.wait(&reference.wake_sequence, sequence, deadline)
    }
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_timer_start(
    iso: *mut lith_abi::Isolate,
    closure: ObjectPtr<ClosureObject>,
    delay_ms: f64,
    repeat: bool,
) -> u64 {
    let Some(iso) = own(iso) else {
        return 0;
    };
    if closure.0.is_null() {
        return 0;
    }
    let now = crate::platform::time::monotonic().unwrap_or(0);
    let delay = if delay_ms.is_finite() && delay_ms > 0.0 {
        (delay_ms * 1_000_000.0).min(u64::MAX as f64) as u64
    } else {
        0
    };
    count::retain(closure.value());
    iso.scheduler.timers.arm(
        closure.value(),
        now.saturating_add(delay),
        if repeat { delay.max(1_000_000) } else { 0 },
    )
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_timer_cancel(iso: *mut lith_abi::Isolate, id: u64) {
    if let Some(iso) = own(iso) {
        if let Some(value) = iso.scheduler.timers.disarm(id) {
            count::release(&mut iso.heap, value);
        }
    }
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_timer_ref(iso: *mut lith_abi::Isolate, id: u64, keep: bool) {
    if let Some(iso) = own(iso) {
        iso.scheduler.timers.set_keep_alive(id, keep);
    }
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_port_open(
    iso: *mut lith_abi::Isolate,
    closure: ObjectPtr<ClosureObject>,
    flags: u32,
) -> PortId {
    let Some(iso) = own(iso) else {
        return PortId(0);
    };
    if closure.0.is_null() || flags & !(PORT_ONCE | PORT_KEEP_ALIVE) != 0 {
        return PortId(0);
    }
    count::retain(closure.value());
    iso.scheduler.ports.open(closure.value(), flags)
}
/// J addition: bind reserved ports (1..63); null closure unbinds it.
#[no_mangle]
pub unsafe extern "C" fn lithrt_port_bind(
    iso: *mut lith_abi::Isolate,
    port: PortId,
    closure: ObjectPtr<ClosureObject>,
    flags: u32,
) -> Status {
    let Some(iso) = own(iso) else {
        return STATUS_INVALID_ARGUMENT;
    };
    if !Ports::<Value>::predefined(port) || flags & !(PORT_ONCE | PORT_KEEP_ALIVE) != 0 {
        return STATUS_INVALID_ARGUMENT;
    }
    let old = if closure.0.is_null() {
        iso.scheduler.ports.close(port)
    } else {
        count::retain(closure.value());
        iso.scheduler.ports.bind(port, closure.value(), flags)
    };
    if let Some(value) = old {
        count::release(&mut iso.heap, value);
    }
    STATUS_OK
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_port_close(iso: *mut lith_abi::Isolate, port: PortId) {
    if let Some(iso) = own(iso) {
        if let Some(value) = iso.scheduler.ports.close(port) {
            count::release(&mut iso.heap, value);
        }
    }
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_port_ref(iso: *mut lith_abi::Isolate, port: PortId, keep: bool) {
    if let Some(iso) = own(iso) {
        iso.scheduler.ports.set_keep_alive(port, keep);
    }
}
#[no_mangle]
pub unsafe extern "C" fn lith_post(reference: *mut IsolateReference, message: Message) {
    let envelope = Envelope::take(message);
    if let Some(reference) = reference.cast::<Reference>().as_ref() {
        reference.post(envelope);
    }
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_defer_unpin(
    reference: *mut IsolateReference,
    value: Value,
) {
    if let Some(reference) = reference.cast::<Reference>().as_ref() {
        reference.defer_unpin(value);
    }
}
const _: LithrtTimerStartFn = lithrt_timer_start;
const _: LithrtTimerCancelFn = lithrt_timer_cancel;
const _: LithrtTimerRefFn = lithrt_timer_ref;
const _: LithrtPortOpenFn = lithrt_port_open;
const _: LithrtPortCloseFn = lithrt_port_close;
const _: LithrtPortRefFn = lithrt_port_ref;

const _: LithrtPortBindFn = lithrt_port_bind;

impl Session {
    pub(crate) fn debug_ready(&mut self) -> std::io::Result<Option<Box<dyn debug_hooks::Attached>>> {
        let Some(hooks) = debug_hooks::hooks() else { return Ok(None) };
        let thread = self.isolate.worker.as_ref().map_or(0, |link| link.thread_id);
        (hooks.attach)(thread, self.reference(), &mut self.isolate.heap)
    }
}

#[test]
fn due_idle_collection_sees_all_queued_unpins() {
    let program = crate::test_support::Program::new();
    unsafe {
        let mut session = Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap();
        let mut missed = 0;
        for _ in 0..256 {
            let heap = &mut session.isolate.heap;
            let p = crate::object::bytes::new(heap, 8, count::Birth::NoZct);
            let value = Value(p as u64);
            for _ in 0..3 {
                count::pin(value);
                session.isolate.reference.defer_unpin(value);
            }
            heap.gc.policy.idle_window = Some(0);
            session.controls();
            missed += usize::from(session.isolate.heap.allocator.owns_object(p.cast()));
        }
        assert_eq!(missed, 0, "missed reclamations in 256 idle windows");
    }
}

#[test]
fn a_quiet_collection_waits_for_the_next_job() {
    let program = crate::test_support::Program::new();
    let mut session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]) }.unwrap();
    let object = unsafe { crate::object::bytes::new(&mut session.isolate.heap, 8, Birth::Normal) };
    let kept = |session: &Session| session.isolate.heap.allocator.owns_object(object.cast());
    // An exit request, like a message, is work.
    session.isolate.heap.gc.policy.idle_window = Some(0);
    session.isolate.reference.exit_requested.store(true, Ordering::Release);
    let now = Host::now(&session).unwrap();
    session.controls();
    assert!(kept(&session) && session.isolate.heap.gc.policy.idle_window.unwrap() >= now + crate::gc::collect::IDLE_QUIET);
    session.isolate.reference.exit_requested.store(false, Ordering::Release);
    // A timer due before the Full could end.
    session.isolate.heap.gc.policy.full_cost = (60_000_000_000, 1);
    session.isolate.heap.gc.policy.idle_window = Some(0);
    let due = now + 60_000_000_000;
    let timer = session.isolate.scheduler.timers.arm(VAL_UNDEFINED, due, 0);
    session.controls();
    assert!(kept(&session) && session.isolate.heap.gc.policy.idle_window.unwrap() >= due);
    // Quiet for long enough.
    session.isolate.scheduler.timers.disarm(timer);
    session.isolate.heap.gc.policy.idle_window = Some(0);
    session.controls();
    assert!(!kept(&session) && session.isolate.heap.gc.policy.idle_window.is_none());
}

#[cfg(test)]
mod reporting_tests {
    use super::*;

    std::thread_local! {
        static REPORT: core::cell::Cell<(Value, Value)> = const { core::cell::Cell::new((VAL_HOLE, VAL_HOLE)) };
    }
    unsafe extern "C" fn report(iso: *mut lith_abi::Isolate, value: Value) {
        let isolate = &mut *iso.cast::<Isolate>();
        REPORT.with(|slot| slot.set((value, isolate.exception())));
        isolate.set_exception(VAL_FALSE);
    }
    #[test]
    fn report_roots_throw_and_clears_second_exception() {
        let mut session = Session::new(0, vec![]).unwrap();
        session.program.report = report;
        unsafe {
            let p = crate::object::bytes::new(&mut session.isolate.heap, 8, Birth::Normal);
            session.isolate.set_exception(Value::from_ptr(p));
            session.report(STATUS_EXCEPTION);
            assert_eq!(REPORT.with(core::cell::Cell::get), (Value::from_ptr(p), VAL_HOLE));
            assert_eq!(session.isolate.exception(), VAL_HOLE);
            assert_eq!((*p.cast::<ObjectHeader>()).ref_count, 0);
        }
    }
    #[test]
    fn report_native_status_never_passes_hole() {
        let mut session = Session::new(0, vec![]).unwrap();
        session.program.report = report;
        session.report(STATUS_INVALID_ARGUMENT);
        assert_ne!(REPORT.with(core::cell::Cell::get).0, VAL_HOLE);
        assert_eq!(session.isolate.exception(), VAL_HOLE);
    }
    #[test]
    fn caught_throw_clears_frames() {
        let mut session = Session::new(0, vec![]).unwrap();
        let stack = [0usize, 42];
        let lower = stack.as_ptr() as usize;
        unsafe {
            session.isolate.throw_trace.walk(lower, stack::Bounds { lower, upper: lower + core::mem::size_of_val(&stack) });
            assert_eq!(session.isolate.throw_trace.frames(), &[42]);
            session.isolate.set_exception(VAL_HOLE);
            assert!(session.isolate.throw_trace.frames().is_empty());
        }
    }
}
