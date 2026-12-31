//! Test-only program symbols. All payloads use production ownership paths.
use super::*;
use crate::{
    isolate::{
        messaging::{Envelope, Mailbox},
        scheduling::{
            lithrt_port_bind, lithrt_port_close, lithrt_timer_cancel,
            lithrt_timer_start, Session,
        },
    },
    scheduler::{self, run::Host},
    test_support::metadata::{blank_type as blank, program_info, StaticAscii},
};
use core::sync::atomic::{AtomicU32, AtomicUsize};
use parking_lot::Mutex;
use std::{
    cell::{Cell, RefCell},
    string::String,
    sync::Barrier,
    vec,
};

#[repr(transparent)]
struct Metadata<T>(T);
unsafe impl<T> Sync for Metadata<T> {}
const fn ty() -> TypeInfo {
    TypeInfo {
        kind: ObjectKind::Globals,
        ..blank()
    }
}
static SLOT_KINDS: [SlotKind; 1] = [SlotKind::None];
static TYPES: Metadata<[TypeInfo; 23]> = Metadata({
    let mut types = [const { ty() }; 23];
    types[22].kind = ObjectKind::Closure;
    types[22].slot_count = 1;
    types[22].slot_kinds = SLOT_KINDS.as_ptr();
    types
});
static ENTRIES: Metadata<[EntryInfo; 2]> = Metadata([
    EntryInfo {
        name: ObjectPtr::null(),
        globals_type: TypeId(21),
    },
    EntryInfo {
        name: ObjectPtr::null(),
        globals_type: TypeId(21),
    },
]);
// No Intl data. MSVC wants every symbol an object refers to, also one the linker drops afterwards.
#[no_mangle]
static lith_intl_data: u8 = 0;
#[no_mangle]
static lith_intl_data_len: u64 = 0;

#[export_name = "lithprog_info"]
static INFO: Metadata<ProgramInfo> = Metadata(program_info(&TYPES.0, &ENTRIES.0));
std::thread_local! {
    static INIT_STATUS: Cell<Status> = const { Cell::new(STATUS_OK) };
    static INVOKE_STATUS: Cell<Status> = const { Cell::new(STATUS_OK) };
    static CHECKPOINT_STATUS: Cell<Status> = const { Cell::new(STATUS_OK) };
    static EVENTS: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
    static INIT: Cell<Option<unsafe fn(*mut lith_abi::Isolate)>> = Cell::new(None);
    static CALLBACK: Cell<Option<unsafe fn(*mut lith_abi::Isolate, Value, &[Value])>> = Cell::new(None);
    static CHECKPOINT: Cell<Option<unsafe fn(*mut lith_abi::Isolate)>> = Cell::new(None);
}
fn event(s: &str) {
    EVENTS.with(|events| events.borrow_mut().push(s.into()));
}
/// A compiled closure with no captures: its one metadata slot is the code word.
unsafe fn closure(iso: *mut lith_abi::Isolate) -> ObjectPtr<ClosureObject> {
    let p = count::allocate_slots(
        &mut (*iso.cast::<Isolate>()).heap,
        TypeId(22),
        1,
        count::Birth::NoZct,
    );
    ptr::addr_of_mut!((*p.cast::<ClosureObject<[Slot; 0]>>()).code).write(test_closure_entry);
    ObjectPtr::from_header(p)
}
#[no_mangle]
unsafe extern "C" fn lithprog_init(iso: *mut lith_abi::Isolate, entry: u32) -> Status {
    event("init");
    if entry == 1 {
        let callback = closure(iso);
        lithrt_port_bind(iso, MESSAGE_PORT, callback, PORT_KEEP_ALIVE);
        CALLBACK.with(|hook| hook.set(Some(worker_message)));
    }
    INIT.with(|hook| {
        if let Some(hook) = hook.get() {
            hook(iso);
        }
    });
    INIT_STATUS.with(Cell::get)
}
#[no_mangle]
unsafe extern "C" fn lithprog_checkpoint(iso: *mut lith_abi::Isolate) -> Status {
    event("checkpoint");
    CHECKPOINT.with(|hook| {
        if let Some(hook) = hook.get() {
            hook(iso);
        }
    });
    CHECKPOINT_STATUS.with(Cell::get)
}
#[no_mangle]
unsafe extern "C" fn lithprog_report(_: *mut lith_abi::Isolate, _: Value) {
    event("report");
}
/// Stands in for a compiled `@lith_cthunk.*`; a failing INVOKE_STATUS throws it as a number.
unsafe extern "C" fn test_closure_entry(
    iso: *mut lith_abi::Isolate,
    closure: ObjectPtr<ClosureObject>,
    this_val: Value,
    args: *const Value,
    argc: u32,
) -> Value {
    // Every runtime-driven callback (timers, ports, workers) is a plain call; a receiver shows up in the
    // event log instead of panicking across the C ABI.
    event(if this_val == VAL_UNDEFINED { "call" } else { "call with this" });
    let args = core::slice::from_raw_parts(args, argc as usize);
    CALLBACK.with(|hook| {
        if let Some(hook) = hook.get() {
            hook(iso, closure.value(), args);
        }
    });
    let status = INVOKE_STATUS.with(Cell::get);
    if status == STATUS_OK {
        return VAL_UNDEFINED;
    }
    (*iso.cast::<Isolate>()).set_exception(Value::number(status.0 as f64));
    VAL_EXCEPTION
}
const _: ClosureEntryFn = test_closure_entry;
fn external_graph(length: usize, freed: &Arc<AtomicUsize>) -> DetachedHandle {
    type Owner = (Vec<u8>, Arc<AtomicUsize>);
    unsafe extern "C" fn free(p: *mut c_void) {
        let owner = Box::from_raw(p.cast::<Owner>());
        owner.1.fetch_add(1, Ordering::Relaxed);
    }
    let mut owner = Box::new((vec![0u8; length], freed.clone()));
    let bytes = ExternalBytes {
        data: owner.0.as_mut_ptr(),
        length,
        owner: Box::into_raw(owner).cast(),
        release: Some(free),
    };
    unsafe {
        let mut scope = crate::detached::Scope::with_program(&INFO.0);
        let p = crate::object::bytes::from_external(&mut scope.heap, bytes, Birth::Normal);
        assert!(!p.is_null());
        scope.detach(Value::from_ptr(p)).unwrap().into_handle()
    }
}
fn immediate(port: PortId, value: usize) -> Envelope {
    Envelope::immediate(
        port,
        STATUS_OK,
        Immediate::new(Value::number(value as f64)).unwrap(),
    )
}
unsafe extern "C" fn release_count(owner: *mut c_void) {
    let count = Arc::from_raw(owner.cast::<AtomicUsize>());
    count.fetch_add(1, Ordering::Relaxed);
}
fn bytes(port: PortId, pages: usize, freed: &Arc<AtomicUsize>) -> Envelope {
    unsafe {
        Envelope::take(Message {
            port,
            status: STATUS_OK,
            payload: Payload::Bytes(ExternalBytes {
                data: ptr::null_mut(),
                length: pages * crate::allocator::PAGE_SIZE,
                owner: Arc::into_raw(freed.clone()).cast_mut().cast(),
                release: Some(release_count),
            }),
        })
    }
}
#[test]
fn mailbox_multi_producer_contention_and_idle_close() {
    let mailbox = Arc::new(Mailbox::default());
    let word = Arc::new(AtomicU32::new(0));
    let barrier = Arc::new(Barrier::new(5));
    let mut threads = Vec::new();
    for producer in 0..4 {
        let (mailbox, word, barrier) = (mailbox.clone(), word.clone(), barrier.clone());
        threads.push(std::thread::spawn(move || {
            barrier.wait();
            for index in 0..2000 {
                assert!(mailbox.post(immediate(MESSAGE_PORT, producer * 2000 + index), &word));
            }
        }));
    }
    barrier.wait();
    let mut iso = unsafe { Isolate::new(&INFO.0, 0).unwrap() };
    let mut seen = vec![false; 8000];
    let mut count = 0;
    while count != seen.len() {
        if let Some(message) = mailbox.pop() {
            let value = message.adopt(&mut iso)
                .unwrap()
                .as_number() as usize;
            assert!(!seen[value]);
            seen[value] = true;
            count += 1;
        } else {
            std::thread::yield_now();
        }
    }
    for thread in threads {
        thread.join().unwrap();
    }
    assert!(mailbox.close_if_empty());
    assert!(!mailbox.post(immediate(MESSAGE_PORT, 0), &word));
}
#[test]
fn close_race_releases_every_owned_payload_once() {
    let mailbox = Arc::new(Mailbox::default());
    let word = Arc::new(AtomicU32::new(0));
    let freed = Arc::new(AtomicUsize::new(0));
    let barrier = Arc::new(Barrier::new(5));
    let mut threads = Vec::new();
    for _ in 0..4 {
        let (mailbox, word, freed, barrier) = (
            mailbox.clone(),
            word.clone(),
            freed.clone(),
            barrier.clone(),
        );
        threads.push(std::thread::spawn(move || {
            barrier.wait();
            for _ in 0..500 {
                mailbox.post(bytes(MESSAGE_PORT, 1, &freed), &word);
            }
        }));
    }
    barrier.wait();
    mailbox.close();
    for thread in threads {
        thread.join().unwrap();
    }
    assert_eq!(freed.load(Ordering::Relaxed), 2000);
    assert!(mailbox.is_closed());
    assert!(mailbox.pop().is_none());
}
#[test]
fn no_queued_message_is_dropped_and_a_backlog_does_not_delay_exit() {
    let mailbox = Mailbox::default();
    let wake = AtomicU32::new(0);
    let freed = Arc::new(AtomicUsize::new(0));
    // one payload beyond 256 MiB, then a thousand more, none received yet
    for pages in core::iter::once(5000).chain([1; 1000]) {
        assert!(mailbox.post(bytes(MESSAGE_PORT, pages, &freed), &wake));
    }
    // the same while no listener is bound
    let mut staged = scheduler::mailbox::Staging::default();
    while let Some(message) = mailbox.pop() {
        staged.push(message);
    }
    assert_eq!(freed.load(Ordering::Relaxed), 0);
    assert_eq!(core::iter::from_fn(|| staged.pop(|_| true)).count(), 1001);

    let mut session = Session::new(0, Vec::new()).unwrap();
    let reference = session.reference();
    for _ in 0..1000 {
        assert!(reference.mailbox.post(bytes(SIGNAL_PORT, 0, &freed), &reference.wake_sequence));
    }
    reference.request_exit(3);
    assert_eq!(scheduler::run::run(&mut session), 3);
    assert!(reference.mailbox.has_messages(), "the loop left without working through its backlog");
    drop(session);
    assert_eq!(freed.load(Ordering::Relaxed), 2001);
}

#[test]
fn wait_observes_posts_and_exit_wakes_without_messages() {
    let reference = Arc::new(Reference::new());
    let sequence = reference.wake_sequence.load(Ordering::Acquire);
    let other = reference.clone();
    let thread = std::thread::spawn(move || other.request_exit(42));
    let deadline = crate::platform::time::monotonic().unwrap() + 1_000_000_000;
    crate::platform::wait::wait(&reference.wake_sequence, sequence, Some(deadline)).unwrap();
    thread.join().unwrap();
    assert!(reference.exit_requested.load(Ordering::Acquire));
    assert_eq!(reference.exit_code.load(Ordering::Acquire), 42);
    assert!(reference.mailbox.pop().is_none());
}
/// A timer due at the start of the next turn.
unsafe fn lithrt_immediate(iso: *mut lith_abi::Isolate, closure: ObjectPtr<ClosureObject>) {
    crate::gc::count::retain(closure.value());
    (*iso.cast::<Isolate>()).scheduler.timers.arm(closure.value(), 0, 0);
}
unsafe fn gc_hook(_: &mut Heap) {
    event("gc");
}
unsafe fn init_immediate(iso: *mut lith_abi::Isolate) {
    (*iso.cast::<Isolate>()).heap.at_idle = Some(gc_hook);
    let callback = closure(iso);
    lithrt_immediate(iso, callback);
}
unsafe extern "C" fn ready(reference: *mut IsolateReference, _: *mut c_void) {
    event("ready");
    lithrt_isolate_reference_release(reference);
}
#[test]
fn lith_main_ready_init_task_checkpoint_gc_and_return() {
    EVENTS.with(|e| e.borrow_mut().clear());
    INIT.with(|h| h.set(Some(init_immediate)));
    let arg = c"test";
    assert_eq!(
        unsafe { lith_main(1, [arg.as_ptr()].as_ptr(), Some(ready), ptr::null_mut()) },
        0
    );
    INIT.with(|h| h.set(None));
    EVENTS.with(|e| {
        assert_eq!(
            *e.borrow(),
            [
                "ready",
                "init",
                "checkpoint",
                "gc",
                "call",
                "checkpoint",
                "gc"
            ]
        )
    });
    assert!(current().is_null());
    assert_eq!(
        unsafe { lith_main(-1, ptr::null(), None, ptr::null_mut()) },
        1
    );
    assert_eq!(
        unsafe { lith_main(1, ptr::null(), None, ptr::null_mut()) },
        1
    );
}
#[test]
fn headless_entry_uses_its_own_isolate_and_returns_to_the_host() {
    use lith_core::platform::ExecutionKind;
    unsafe fn finish(iso: *mut lith_abi::Isolate) {
        let task = (*iso.cast::<Isolate>()).entry == 1 && ExecutionKind::current() == ExecutionKind::HeadlessTask;
        crate::isolate::process::lithrt_host_exit(iso, if task { 37 } else { 99 });
    }
    INIT.with(|h| h.set(Some(finish)));
    assert_eq!(lith_android_task(0), 1);
    assert_eq!(lith_android_task(2), 1);
    assert_eq!(lith_android_task(1), 37);
    INIT.with(|h| h.set(None));
    assert!(current().is_null());
    assert_eq!(ExecutionKind::current(), ExecutionKind::Main);
}

#[test]
fn embedded_process_exit_returns_code_without_report_or_checkpoint() {
    unsafe fn exit(iso: *mut lith_abi::Isolate) {
        crate::isolate::process::lithrt_host_exit(iso, 37);
        assert_eq!((*iso.cast::<Isolate>()).exception(), VAL_EXCEPTION);
    }
    for code in [37, 0] {
        EVENTS.with(|e| e.borrow_mut().clear());
        INIT.with(|h| h.set((code != 0).then_some(exit)));
        INIT_STATUS.with(|s| s.set(if code == 0 { STATUS_OK } else { STATUS_EXCEPTION }));
        assert_eq!(unsafe { lith_main(0, ptr::null(), Some(ready), ptr::null_mut()) }, code);
        if code != 0 {
            EVENTS.with(|e| assert_eq!(*e.borrow(), ["ready", "init"]));
        }
        assert!(current().is_null());
    }
}

#[cfg(not(feature = "host-launcher"))]
#[test]
fn console_host_preserves_thread_arguments_and_status() {
    std::thread_local! { static OWNER: Cell<bool> = const { Cell::new(false) }; }
    extern "C" fn start(argc: i32, argv: *const *const u8) -> i32 {
        if OWNER.get() && !argv.is_null() { argc + 37 } else { -1 }
    }
    OWNER.set(true);
    // SAFETY: one argument, as a C `main` passes it.
    assert_eq!(unsafe { lith_host_main(1, [c"demo".as_ptr().cast()].as_ptr(), start) }, 38);
}

unsafe extern "C" fn exit_ready(reference: *mut IsolateReference, _: *mut c_void) {
    lithrt_isolate_request_exit(reference, 37);
    lithrt_isolate_reference_release(reference);
}
#[test]
fn ready_can_request_exit_and_nested_entry_is_rejected() {
    assert_eq!(
        unsafe { lith_main(0, ptr::null(), Some(exit_ready), ptr::null_mut()) },
        37
    );
    let session = Session::new(0, Vec::new()).unwrap();
    assert_eq!(
        unsafe { lith_main(0, ptr::null(), None, ptr::null_mut()) },
        1
    );
    assert!(!current().is_null());
    drop(session);
    assert!(current().is_null());
}
#[test]
fn callback_can_close_its_port_and_keeps_root_until_return() {
    unsafe fn close_self(iso: *mut lith_abi::Isolate, value: Value, args: &[Value]) {
        assert_eq!(args.len(), 2);
        assert_eq!(args[0].as_number(), STATUS_OK.0 as f64);
        assert_eq!(args[1], VAL_TRUE);
        assert_eq!((*(value.0 as *mut ObjectHeader)).ref_count, 2);
        lithrt_port_close(iso, MESSAGE_PORT);
        assert_eq!((*(value.0 as *mut ObjectHeader)).ref_count, 1);
    }
    let mut session = Session::new(0, Vec::new()).unwrap();
    unsafe {
        let iso = current().cast();
        let callback = closure(iso);
        lithrt_port_bind(iso, MESSAGE_PORT, callback, PORT_KEEP_ALIVE);
        CALLBACK.with(|h| h.set(Some(close_self)));
        let reference = session.reference();
        reference.mailbox.post(
            Envelope::immediate(MESSAGE_PORT, STATUS_OK, Immediate::new(VAL_TRUE).unwrap()),
            &reference.wake_sequence,
        );
        assert_eq!(scheduler::run::run(&mut session), 0);
        CALLBACK.with(|h| h.set(None));
        assert_eq!((*callback.0).ref_count, 0);
    }
}
#[test]
fn the_idle_callback_runs_once_and_only_when_nothing_keeps_the_loop() {
    std::thread_local! { static CALLS: Cell<u32> = const { Cell::new(0) }; }
    unsafe fn count_call(iso: *mut lith_abi::Isolate, _: Value, args: &[Value]) {
        CALLS.with(|n| n.set(n.get() + 1));
        if args.is_empty() && CALLS.with(Cell::get) == 2 {
            lithrt_timer_start(iso, closure(iso), 0.0, false); // work it starts is still done
        }
    }
    let mut session = Session::new(0, Vec::new()).unwrap();
    unsafe {
        let iso = current().cast();
        let idle = closure(iso);
        lithrt_port_bind(iso, IDLE_PORT, idle, 0);
        lithrt_timer_start(iso, closure(iso), 1.0, false);
        CALLBACK.with(|h| h.set(Some(count_call)));
        assert_eq!(session.macrotask(0), None);
        assert_eq!(scheduler::run::run(&mut session), 0);
        CALLBACK.with(|h| h.set(None));
        assert_eq!(CALLS.with(Cell::get), 3); // the timer, the idle callback, the timer it started
        assert_eq!((*idle.0).ref_count, 0);
    }
}
#[test]
fn a_message_that_arrives_after_the_last_task_comes_before_the_idle_callback() {
    std::thread_local! { static ORDER: RefCell<Vec<usize>> = const { RefCell::new(Vec::new()) }; }
    unsafe fn record(_: *mut lith_abi::Isolate, _: Value, args: &[Value]) {
        ORDER.with(|o| o.borrow_mut().push(args.len()));
    }
    let mut session = Session::new(0, Vec::new()).unwrap();
    unsafe {
        let iso = current().cast();
        lithrt_port_bind(iso, IDLE_PORT, closure(iso), 0);
        lithrt_port_bind(iso, MESSAGE_PORT, closure(iso), 0);
        CALLBACK.with(|h| h.set(Some(record)));
        assert_eq!(session.macrotask(0), None);
        let reference = session.reference();
        std::thread::spawn(move || assert!(reference.mailbox.post(immediate(MESSAGE_PORT, 1), &reference.wake_sequence))).join().unwrap();
        assert_eq!(session.before_end(), None);
        assert_eq!(scheduler::run::run(&mut session), 0);
        CALLBACK.with(|h| h.set(None));
    }
    let order = ORDER.with(|o| o.borrow().clone());
    assert!(order.len() == 2 && order[0] > 0 && order[1] == 0, "{order:?}"); // the message, then the idle callback
}
#[test]
fn interval_self_cancel_and_deferred_unpin_are_safe() {
    std::thread_local! { static TIMER: Cell<u64> = const { Cell::new(0) }; }
    unsafe fn cancel(iso: *mut lith_abi::Isolate, value: Value, _: &[Value]) {
        TIMER.with(|id| lithrt_timer_cancel(iso, id.get()));
        assert_eq!((*(value.0 as *mut ObjectHeader)).ref_count, 1);
    }
    let mut session = Session::new(0, Vec::new()).unwrap();
    unsafe {
        let iso = current().cast();
        let callback = closure(iso);
        let id = lithrt_timer_start(iso, callback, 0.0, true);
        TIMER.with(|t| t.set(id));
        CALLBACK.with(|h| h.set(Some(cancel)));
        let pin = closure(iso);
        count::pin(pin.value());
        let reference = session.reference();
        let value = pin.value();
        std::thread::spawn(move || {
            reference
                .mailbox
                .defer_unpin(value, &reference.wake_sequence)
        })
        .join()
        .unwrap();
        assert_eq!(scheduler::run::run(&mut session), 0);
        CALLBACK.with(|h| h.set(None));
        assert_eq!((*pin.0).ref_count, 0);
        assert_eq!((*callback.0).ref_count, 0);
    }
}
static PEERS: Mutex<Vec<Arc<Reference>>> = Mutex::new(Vec::new());
static EXCHANGES: AtomicUsize = AtomicUsize::new(0);
unsafe fn worker_message(iso: *mut lith_abi::Isolate, _: Value, args: &[Value]) {
    let value = args[1].as_number() as usize;
    EXCHANGES.fetch_add(1, Ordering::Relaxed);
    if value < 20 {
        let mine = &(*iso.cast::<Isolate>()).reference;
        let peers = PEERS.lock();
        let other = peers.iter().find(|peer| !Arc::ptr_eq(peer, mine)).unwrap();
        other
            .mailbox
            .post(immediate(MESSAGE_PORT, value + 1), &other.wake_sequence);
    } else {
        for peer in PEERS.lock().iter() {
            peer.request_exit(0);
        }
    }
}
#[test]
fn two_worker_isolates_post_to_each_other_on_os_threads() {
    let a = crate::worker::Worker::spawn(1).unwrap();
    let b = crate::worker::Worker::spawn(1).unwrap();
    *PEERS.lock() = vec![a.reference.clone(), b.reference.clone()];
    EXCHANGES.store(0, Ordering::Relaxed);
    a.reference
        .mailbox
        .post(immediate(MESSAGE_PORT, 0), &a.reference.wake_sequence);
    // Bounded watchdog prevents a regression from hanging the shared machine.
    let end = std::time::Instant::now() + std::time::Duration::from_secs(5);
    while !a.reference.exit_requested.load(Ordering::Acquire) && std::time::Instant::now() < end {
        std::thread::yield_now();
    }
    let complete = EXCHANGES.load(Ordering::Relaxed);
    a.reference.request_exit(0);
    b.reference.request_exit(0);
    a.join().unwrap();
    b.join().unwrap();
    for reference in PEERS.lock().drain(..) {
        assert!(!reference.alive.load(Ordering::Acquire));
        assert!(reference.mailbox.is_closed());
    }
    assert_eq!(complete, 21);
    assert!(crate::worker::Worker::spawn(99).is_err());
}

/// The parent counts a Worker live before `start` returns, so an idle hook cannot see "one isolate" while the
/// Worker is still between its spawn and its first instruction (patching then would leave it on the old types).
#[test]
fn a_started_worker_is_live_when_start_returns() {
    let _ = crate::scheduler::OBSERVER.set(crate::hot::observe);
    let worker = crate::worker::Worker::spawn(1).unwrap();
    assert!(crate::hot::live_isolates() >= 1);
    worker.reference.request_exit(0);
    worker.join().unwrap();
}

#[test]
fn failed_init_returns_nonzero_and_records_reference_exit_code() {
    let mut session = Session::new(0, Vec::new()).unwrap();
    let reference = session.reference();
    INIT_STATUS.with(|s| s.set(STATUS_INVALID_ARGUMENT));
    EVENTS.with(|e| e.borrow_mut().clear());
    let code = crate::entry::execute(&mut session);
    INIT_STATUS.with(|s| s.set(STATUS_OK));
    assert_eq!(code, 1);
    assert_eq!(reference.exit_code.load(Ordering::Acquire), 1);
    EVENTS.with(|e| assert_eq!(*e.borrow(), ["init", "checkpoint", "report"]));
    drop(session);
    assert!(!reference.alive.load(Ordering::Acquire));
    assert!(reference.mailbox.is_closed());
}

#[test]
fn failed_macrotask_ends_the_program_before_its_jobs() {
    let mut session = Session::new(0, Vec::new()).unwrap();
    unsafe {
        init_immediate(current().cast());
        init_immediate(current().cast()); // A failed task must not run the next one.
    }
    EVENTS.with(|e| e.borrow_mut().clear());
    INVOKE_STATUS.with(|s| s.set(STATUS_INVALID_ARGUMENT));
    assert_eq!(scheduler::run::run(&mut session), 1);
    INVOKE_STATUS.with(|s| s.set(STATUS_OK));
    EVENTS.with(|e| assert_eq!(*e.borrow(), ["call", "report", "gc"]));
}

#[test]
fn failed_initial_checkpoint_stops_before_queued_tasks() {
    let mut session = Session::new(0, Vec::new()).unwrap();
    unsafe { init_immediate(current().cast()); }
    let reference = session.reference();
    EVENTS.with(|e| e.borrow_mut().clear());
    CHECKPOINT_STATUS.with(|s| s.set(STATUS_EXCEPTION));
    let code = crate::entry::execute(&mut session);
    CHECKPOINT_STATUS.with(|s| s.set(STATUS_OK));
    assert_eq!(code, 1);
    assert_eq!(reference.exit_code.load(Ordering::Acquire), 1);
    EVENTS.with(|e| assert_eq!(*e.borrow(), ["init", "checkpoint", "report", "gc"]));
    drop(session);
    assert!(reference.mailbox.is_closed());
    assert!(!reference.alive.load(Ordering::Acquire));
}

unsafe fn take_idle_finalizer(iso: *mut lith_abi::Isolate) {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    assert_eq!(crate::gc::weak::fin_take(heap), Value::number(42.0));
    event("finalize");
}

#[test]
fn last_unpin_posts_before_an_indefinite_wait() {
    unsafe extern "C" fn post(owner: *mut c_void) {
        Arc::from_raw(owner.cast::<Reference>()).post(immediate(MESSAGE_PORT, 1));
    }
    let mut session = Session::new(0, Vec::new()).unwrap();
    let reference = session.reference();
    unsafe {
        let callback = closure(current().cast());
        lithrt_port_bind(current().cast(), MESSAGE_PORT, callback, PORT_ONCE | PORT_KEEP_ALIVE);
        let heap = &mut (*current()).heap;
        crate::gc::debug::set_flags(heap, 0);
        let bytes = ExternalBytes {
            data: ptr::null_mut(), length: 0,
            owner: Arc::into_raw(reference.clone()).cast_mut().cast(), release: Some(post),
        };
        let target = Value::from_ptr(crate::object::bytes::from_external(heap, bytes, Birth::NoZct));
        count::pin(target);
        reference.defer_unpin(target);
    }
    assert_eq!(session.deadline(), None);
    let (done, stop) = std::sync::mpsc::channel::<()>();
    let guard = std::thread::spawn(move || {
        if stop.recv_timeout(std::time::Duration::from_secs(5)).is_err() {
            reference.request_exit(1);
        }
    });
    EVENTS.with(|e| e.borrow_mut().clear());
    let code = scheduler::run::run(&mut session);
    let _ = done.send(());
    guard.join().unwrap();
    assert_eq!(code, 0);
    EVENTS.with(|e| assert_eq!(e.borrow().first().map(String::as_str), Some("call")));
}

#[test]
fn a_message_interrupting_full_does_not_overtake_a_zct_finalizer() {
    unsafe extern "C" fn post(owner: *mut c_void) {
        Arc::from_raw(owner.cast::<Reference>()).post(immediate(MESSAGE_PORT, 1));
    }
    let mut session = Session::new(0, Vec::new()).unwrap();
    let reference = session.reference();
    unsafe {
        let callback = closure(current().cast());
        lithrt_port_bind(current().cast(), MESSAGE_PORT, callback, PORT_ONCE);
        let heap = &mut (*current()).heap;
        crate::gc::debug::set_flags(heap, 0);
        let bytes = ExternalBytes {
            data: ptr::null_mut(), length: 0,
            owner: Arc::into_raw(reference.clone()).cast_mut().cast(), release: Some(post),
        };
        let target = Value::from_ptr(crate::object::bytes::from_external(heap, bytes, count::Birth::NoZct));
        count::pin(target);
        assert_eq!(crate::gc::weak::register(heap, VAL_UNDEFINED, target, Value::number(42.0), VAL_UNDEFINED), STATUS_OK);
        reference.defer_unpin(target);
        heap.gc.policy.idle_full_owed = true;
        heap.gc.policy.full_cost = (10_000_000, 1);
        heap.gc.policy.idle_window = Some(0);
    }
    EVENTS.with(|e| e.borrow_mut().clear());
    CHECKPOINT.with(|hook| hook.set(Some(take_idle_finalizer)));
    session.controls();
    CHECKPOINT.with(|hook| hook.set(None));
    assert_eq!(unsafe { (*current()).heap.gc.policy.abandoned }, 1);
    assert_eq!(session.macrotask(0), Some(STATUS_OK));
    EVENTS.with(|e| assert_eq!(*e.borrow(), ["checkpoint", "finalize", "call"]));
}

#[test]
fn idle_collects_stale_stack_targets_and_delivers_finalizers_before_return() {
    let mut session = Session::new(0, Vec::new()).unwrap();
    let target = unsafe {
        let heap = &mut (*current()).heap;
        crate::gc::collect::install(heap);
        let target = count::allocate_slots(heap, TypeId(22), 1, count::Birth::Normal);
        assert_eq!(crate::gc::weak::register(heap, VAL_UNDEFINED, Value(target as u64), Value::number(42.0), VAL_UNDEFINED), STATUS_OK);
        target
    };
    EVENTS.with(|e| e.borrow_mut().clear());
    CHECKPOINT.with(|hook| hook.set(Some(take_idle_finalizer)));
    session.safepoint();
    CHECKPOINT.with(|hook| hook.set(None));
    EVENTS.with(|e| assert_eq!(*e.borrow(), ["checkpoint", "finalize"]));
    assert!(unsafe { !(*current()).heap.gc.weak.pending() });
    // The old allocation hook scanned this stale pointer and kept the target.
    // An idle boundary promises it is no longer a live managed reference.
    core::hint::black_box(target);
}

#[test]
fn pending_payloads_adopt_or_dispose_and_shutdown_drains_staging() {
    let freed = Arc::new(AtomicUsize::new(0));
    let mut session = Session::new(0, Vec::new()).unwrap();
    let reference = session.reference();
    let detached = external_graph(64, &freed);
    unsafe {
        let callback = closure(current().cast());
        lithrt_port_bind(current().cast(), MESSAGE_PORT, callback, PORT_ONCE);
        let message = Envelope::take(Message {
            port: MESSAGE_PORT,
            status: STATUS_OK,
            payload: Payload::Detached(detached),
        });
        reference.mailbox.post(message, &reference.wake_sequence);
    }
    assert_eq!(session.macrotask(0), Some(STATUS_OK)); // adopts Detached exactly once
    assert_eq!(freed.load(Ordering::Relaxed), 0); // now owned by the receiving heap
    unsafe { crate::gc::collect::idle(&mut (*current()).heap); }
    assert_eq!(freed.load(Ordering::Relaxed), 1);
    reference
        .mailbox
        .post(bytes(SIGNAL_PORT, 1, &freed), &reference.wake_sequence);
    assert_eq!(session.macrotask(0), Some(STATUS_OK)); // stages unbound reserved port
    assert_eq!(freed.load(Ordering::Relaxed), 1);
    reference
        .mailbox
        .post(bytes(PortId(123456), 1, &freed), &reference.wake_sequence);
    assert_eq!(session.macrotask(0), Some(STATUS_OK)); // rejects stale dynamic port
    assert_eq!(freed.load(Ordering::Relaxed), 2);
    reference
        .mailbox
        .post(bytes(MESSAGE_PORT, 1, &freed), &reference.wake_sequence);
    drop(session); // destroys both pending mailbox payload and staged payload
    assert_eq!(freed.load(Ordering::Relaxed), 4);
    assert!(!reference
        .mailbox
        .post(bytes(MESSAGE_PORT, 1, &freed), &reference.wake_sequence));
    assert_eq!(freed.load(Ordering::Relaxed), 5);
}

static DELIVERED: AtomicUsize = AtomicUsize::new(0);
unsafe fn record_status(_: *mut lith_abi::Isolate, _: Value, args: &[Value]) {
    assert_eq!(args[1], VAL_UNDEFINED);
    DELIVERED.store(args[0].as_number() as usize, Ordering::Relaxed);
}
#[test]
fn a_clone_that_cannot_be_adopted_reaches_its_listener_with_the_failure() {
    let mut session = Session::new(0, Vec::new()).unwrap();
    CALLBACK.with(|hook| hook.set(Some(record_status)));
    // The notice that a Worker has ended keeps its status: it must not turn into a message that could not be read.
    for (sent, heard) in [(STATUS_OK, STATUS_INVALID_ARGUMENT), (STATUS_EXCEPTION, STATUS_EXCEPTION)] {
        unsafe {
            let callback = closure(current().cast());
            lithrt_port_bind(current().cast(), MESSAGE_PORT, callback, PORT_ONCE);
        }
        let payload = Payload::Detached(DetachedHandle(ptr::null_mut()));
        let message = unsafe { Envelope::take(Message { port: MESSAGE_PORT, status: sent, payload }) };
        let reference = session.reference();
        reference.mailbox.post(message, &reference.wake_sequence);
        assert_eq!(session.macrotask(0), Some(STATUS_OK));
        assert_eq!(DELIVERED.load(Ordering::Relaxed), heard.0 as usize);
    }
    CALLBACK.with(|hook| hook.set(None));
}

#[test]
fn bytes_adoption_failure_throws_without_delivery_and_releases_once() {
    let mut session = Session::new(0, Vec::new()).unwrap();
    let freed = Arc::new(AtomicUsize::new(0));
    unsafe {
        let callback = closure(current().cast());
        lithrt_port_bind(current().cast(), MESSAGE_PORT, callback, PORT_ONCE);
        let allocator = &mut (*current()).heap.allocator;
        allocator.fail_at = Some(allocator.allocation_requests + 1);
    }
    EVENTS.with(|e| e.borrow_mut().clear());
    let reference = session.reference();
    reference
        .mailbox
        .post(bytes(MESSAGE_PORT, 0, &freed), &reference.wake_sequence);
    assert_eq!(session.macrotask(0), Some(STATUS_EXCEPTION));
    unsafe {
        let value = (*current()).exception();
        assert!(value.is_heap_ref());
        let crate::object::string::Repr::Ascii(text) = crate::object::string::repr(value.as_ptr()) else { panic!() };
        assert!(text.starts_with(b"RangeError:"));
    }
    session.report(STATUS_EXCEPTION);
    assert_eq!(scheduler::run::run(&mut session), 1);
    EVENTS.with(|e| assert_eq!(*e.borrow(), ["report"]));
    assert_eq!(freed.load(Ordering::Relaxed), 1);
}

#[test]
fn timer_deadline_wakes_owner_and_immediate_checkpoint_adds_work() {
    unsafe fn checkpoint(iso: *mut lith_abi::Isolate) {
        CHECKPOINT.with(|hook| hook.set(None));
        let callback = closure(iso);
        lithrt_immediate(iso, callback);
    }
    let started = std::time::Instant::now();
    let mut session = Session::new(0, Vec::new()).unwrap();
    unsafe {
        let callback = closure(current().cast());
        lithrt_timer_start(current().cast(), callback, 3.0, false);
    }
    EVENTS.with(|e| e.borrow_mut().clear());
    CHECKPOINT.with(|h| h.set(Some(checkpoint)));
    assert_eq!(scheduler::run::run(&mut session), 0);
    assert!(started.elapsed() >= std::time::Duration::from_millis(2));
    EVENTS.with(|e| assert_eq!(*e.borrow(), ["call", "checkpoint", "call", "checkpoint"]));
}

#[test]
fn call_validates_closure_and_forwards_multiple_arguments() {
    unsafe fn receive(_: *mut lith_abi::Isolate, _: Value, args: &[Value]) {
        assert_eq!(args, &[Value::number(7.0), VAL_TRUE]);
    }
    unsafe {
        let mut iso = Isolate::new(&INFO.0, 0).unwrap();
        let ip = (&mut *iso as *mut Isolate).cast::<lith_abi::Isolate>();
        let callback = closure(ip);
        let args = [Value::number(7.0), VAL_TRUE];
        let mut out = Value::number(91.0);
        EVENTS.with(|events| events.borrow_mut().clear());
        CALLBACK.with(|hook| hook.set(Some(receive)));
        // The shared native/TS boundary requires this isolate to be attached.
        // An unattached call must neither invoke the callback nor touch out.
        assert_eq!(crate::object::native::lithrt_call(ip, callback, args.as_ptr(), 2, &mut out), STATUS_INVALID_ARGUMENT);
        assert_eq!(out, Value::number(91.0));
        EVENTS.with(|events| assert!(events.borrow().is_empty()));
        assert_eq!(super::super::enter(ip.cast()), STATUS_OK);
        assert_eq!(crate::object::native::lithrt_call(ip, callback, args.as_ptr(), 2, &mut out), STATUS_OK);
        assert_eq!(out, VAL_UNDEFINED); // the code word's result
        out = Value::number(91.0);
        CALLBACK.with(|hook| hook.set(None));
        assert_eq!(crate::object::native::lithrt_call(ip, callback, ptr::null(), 2, &mut out), STATUS_INVALID_ARGUMENT);
        assert_eq!(crate::object::native::lithrt_call(ip, callback, args.as_ptr(), 2, ptr::null_mut()), STATUS_INVALID_ARGUMENT);
        // Neither a closure without code nor a non-closure object is entered.
        callback.0.add(1).cast::<u64>().write(0);
        assert_eq!(crate::object::native::lithrt_call(ip, callback, args.as_ptr(), 2, &mut out), STATUS_INVALID_ARGUMENT);
        let globals = ObjectPtr::from_header(iso.globals.0);
        assert_eq!(crate::object::native::lithrt_call(ip, globals, args.as_ptr(), 2, &mut out), STATUS_INVALID_ARGUMENT);
        assert_eq!(out, Value::number(91.0));
        EVENTS.with(|events| assert_eq!(*events.borrow(), ["call"]));
        assert_eq!(super::super::leave(ip.cast()), STATUS_OK);
    }
}

// Same-thread signalling: the owner thread
// skips the wake syscall but must still bump the sequence, so a loop holding an
// older snapshot never sleeps on work queued after it.
#[test]
fn owner_thread_signals_bump_sequence_without_a_wake() {
    let session = Session::new(0, Vec::new()).unwrap();
    let reference = session.reference();
    assert!(reference.on_owner_thread());
    let other = reference.clone();
    assert!(!std::thread::spawn(move || other.on_owner_thread()).join().unwrap());
    let raw = Arc::as_ptr(&reference).cast_mut().cast::<IsolateReference>();
    let far = crate::platform::time::monotonic().unwrap() + 5_000_000_000;
    unsafe {
        let iso = current().cast();
        let pin = closure(iso);
        count::pin(pin.value());
        for step in 0..3 {
            // Snapshot as scheduler/run.rs does, then queue work on this thread.
            let sequence = reference.wake_sequence.load(Ordering::Acquire);
            match step {
                0 => crate::isolate::scheduling::lithrt_isolate_defer_unpin(raw, pin.value()),
                1 => crate::isolate::scheduling::lith_post(
                    raw,
                    Message {
                        port: MESSAGE_PORT,
                        status: STATUS_OK,
                        payload: Payload::Immediate(Immediate::new(VAL_TRUE).unwrap()),
                    },
                ),
                _ => reference.wake(),
            }
            assert_ne!(reference.wake_sequence.load(Ordering::Acquire), sequence);
            // The stale snapshot returns at once instead of blocking to `far`.
            let started = std::time::Instant::now();
            assert_eq!(
                crate::platform::wait::wait(&reference.wake_sequence, sequence, Some(far)).unwrap(),
                crate::platform::wait::Outcome::ValueChanged
            );
            assert!(started.elapsed() < std::time::Duration::from_secs(1));
        }
        assert_eq!((*pin.0).ref_count, 1);
        // The loop still drains the deferred unpin and the self-posted message.
        let mut session = session;
        assert_eq!(scheduler::run::run(&mut session), 0);
        assert_eq!((*pin.0).ref_count, 0);
        assert!(reference.mailbox.pop().is_none());
    }
}

// A loop blocked in its wait is still woken by posts from other threads.
#[test]
fn foreign_thread_post_wakes_a_blocked_loop() {
    unsafe fn close_on_message(iso: *mut lith_abi::Isolate, _: Value, args: &[Value]) {
        assert_eq!(args[1], VAL_TRUE);
        lithrt_port_close(iso, MESSAGE_PORT);
    }
    let (sender, receiver) = std::sync::mpsc::channel();
    let (done_sender, done) = std::sync::mpsc::channel();
    let owner = std::thread::spawn(move || {
        let mut session = Session::new(0, Vec::new()).unwrap();
        unsafe {
            let iso = current().cast();
            let callback = closure(iso);
            lithrt_port_bind(iso, MESSAGE_PORT, callback, PORT_KEEP_ALIVE);
            CALLBACK.with(|h| h.set(Some(close_on_message)));
        }
        sender.send(session.reference()).unwrap();
        let code = scheduler::run::run(&mut session);
        CALLBACK.with(|h| h.set(None));
        done_sender.send(code).unwrap();
    });
    let reference = receiver.recv().unwrap();
    assert!(!reference.on_owner_thread());
    // Give the loop time to block in its wait (keep-alive port, empty mailbox).
    std::thread::sleep(std::time::Duration::from_millis(50));
    unsafe {
        crate::isolate::scheduling::lith_post(
            Arc::as_ptr(&reference).cast_mut().cast(),
            Message {
                port: MESSAGE_PORT,
                status: STATUS_OK,
                payload: Payload::Immediate(Immediate::new(VAL_TRUE).unwrap()),
            },
        );
    }
    let code = done
        .recv_timeout(std::time::Duration::from_secs(5))
        .expect("blocked loop was not woken by a foreign post");
    assert_eq!(code, 0);
    owner.join().unwrap();
}

#[test]
fn test_worker_counts_arrive_before_the_exit_notice_even_on_failure() {
    // lith test decides whether the file registered tests when it receives STATUS_CLOSED.
    for code in [0, 1] {
        let parent = Arc::new(Reference::new());
        let link = crate::worker::Link {
            parent: parent.clone(),
            port: PortId(77),
            data: None,
            thread_id: crate::worker::next_thread_id(),
            image: None,
        };
        let session = Session::worker(scheduling::ProgramVtable::main(), 0, Vec::new(), link).unwrap();
        unsafe {
            let iso = current().cast();
            let mut payload = DetachedHandle(ptr::null_mut());
            assert_eq!(crate::detached::clone::lithrt_detach_clone(iso, Value::number(1.0), &mut payload), STATUS_OK);
            assert_eq!(lithrt_worker_post_parent(iso, STATUS_OK, payload), STATUS_OK);
        }
        session.finish(code);
        let report = parent.mailbox.pop().expect("test report");
        let exit = parent.mailbox.pop().expect("exit notice");
        assert_eq!((report.port(), report.status()), (PortId(77), STATUS_OK));
        assert_eq!((exit.port(), exit.status()), (PortId(77), STATUS_CLOSED));
        assert!(parent.mailbox.pop().is_none());
    }
}

#[test]
fn linked_worker_reports_its_exit_on_the_parent_port() {
    let parent = Arc::new(Reference::new());
    let link = crate::worker::Link {
        parent: parent.clone(),
        port: PortId(77),
        data: None,
        thread_id: crate::worker::next_thread_id(),
        image: None,
    };
    assert!(link.thread_id >= 1);
    let worker = crate::worker::Worker::start(0, Vec::new(), Some(link)).unwrap();
    worker.join().unwrap();
    // Nothing kept the Worker alive: it ended with code 0 and said so once, on its port, with STATUS_CLOSED.
    let notice = parent.mailbox.pop().expect("exit notice");
    assert_eq!(notice.port(), PortId(77));
    assert_eq!(notice.status(), STATUS_CLOSED);
    assert!(parent.mailbox.pop().is_none());
}

/// The exit notice is the parent's proof that the Worker no longer touches its program: the native lith unloads a
/// MacroWorker's JIT-linked program as soon as every Worker's exit arrived, and a Worker whose isolate was still being
/// destroyed then read the unmapped type table (SIGSEGV in dispose_storage). So the isolate is gone
/// before the notice is posted. No join here: the parent only has the notice.
#[test]
fn linked_worker_exit_notice_follows_its_isolate_teardown() {
    for round in 0..64 {
        let parent = Arc::new(Reference::new());
        let link = crate::worker::Link {
            parent: parent.clone(),
            port: PortId(78),
            data: None,
            thread_id: crate::worker::next_thread_id(),
            image: None,
        };
        let worker = crate::worker::Worker::start(0, Vec::new(), Some(link)).unwrap();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let notice = loop {
            if let Some(notice) = parent.mailbox.pop() {
                break notice;
            }
            assert!(std::time::Instant::now() < deadline, "round {round}: no exit notice");
            std::thread::yield_now();
        };
        assert_eq!(notice.status(), STATUS_CLOSED);
        assert!(
            !worker.reference.alive.load(Ordering::Acquire),
            "round {round}: the exit notice arrived while the Worker's isolate was still alive"
        );
        worker.join().unwrap();
    }
}

/// A Worker started by a MacroWorker runs the JIT-linked program too, and the JIT unloads it as soon as the
/// MacroWorker's exit notice arrived. The starter's exit therefore ends its Workers and waits for their teardown: when the
/// notice is out, no isolate of the tree is alive any more. (Same-program Workers of the binary's own program stay detached.)
#[test]
fn linked_worker_exit_notice_follows_its_child_workers_teardown() {
    // A second copy of the program metadata: a program the binary was not linked with, as a JIT would link one.
    static JIT_INFO: Metadata<ProgramInfo> = Metadata(program_info(&TYPES.0, &ENTRIES.0));
    // a JIT-linked program, and the main one (a Worker of a standalone program)
    for round in 0..16 {
        let info = if round % 2 == 0 { &JIT_INFO.0 } else { &INFO.0 };
        let host = Arc::new(Reference::new());
        let link = crate::worker::Link {
            parent: host.clone(),
            port: PortId(79),
            data: None,
            thread_id: crate::worker::next_thread_id(),
            image: None,
        };
        let program = unsafe { scheduling::ProgramVtable::with_info(info) };
        assert_eq!(program.is_main(), round % 2 == 1);
        let session = Session::worker(program, 0, Vec::new(), link).unwrap();
        let mut out: *mut IsolateReference = ptr::null_mut();
        let status = unsafe {
            lithrt_worker_start(current().cast(), 1, PortId(80), DetachedHandle(ptr::null_mut()), &mut out)
        };
        assert_eq!(status, STATUS_OK);
        // Entry 1 binds a keep-alive port: the child runs until it is told to exit.
        let child = unsafe { Arc::from_raw(out.cast_const().cast::<Reference>()) };
        assert!(child.alive.load(Ordering::Acquire), "round {round}");
        session.finish(0);
        let notice = host.mailbox.pop().expect("exit notice");
        assert_eq!((notice.port(), notice.status()), (PortId(79), STATUS_CLOSED));
        assert!(
            !child.alive.load(Ordering::Acquire),
            "round {round}: the starter's exit notice arrived while its child Worker was still running the program"
        );
    }
}

#[test]
fn linked_teardown_blocks_only_for_non_main_target() {
    use std::{sync::mpsc, time::{Duration, Instant}};
    static JIT: Metadata<ProgramInfo> = Metadata(program_info(&TYPES.0, &ENTRIES.0));
    static GATE: Barrier = Barrier::new(2);
    unsafe extern "C" fn blocked_init(_: *mut lith_abi::Isolate, _: u32) -> Status {
        GATE.wait();
        GATE.wait();
        STATUS_OK
    }
    for target_main in [false, true] {
        let (started, child) = mpsc::channel();
        let (finished, done) = mpsc::channel();
        let host = std::thread::spawn(move || unsafe {
            let starter = if target_main { &JIT.0 } else { &INFO.0 };
            let target = if target_main { &INFO.0 } else { &JIT.0 };
            let program = scheduling::ProgramVtable::with_info(starter);
            assert_eq!(program.is_main(), !target_main);
            let session = Session::with_program(program, 0, Vec::new()).unwrap();
            let mut out = ptr::null_mut();
            assert_eq!(lithrt_worker_start_program(
                current().cast(), target as *const _ as u64, blocked_init as *const () as u64,
                lithprog_checkpoint as *const () as u64, lithprog_report as *const () as u64,
                0, PortId(82), DetachedHandle(ptr::null_mut()), &mut out,
            ), STATUS_OK);
            started.send(Arc::from_raw(out.cast_const().cast::<Reference>())).unwrap();
            GATE.wait();
            session.finish(0);
            finished.send(()).unwrap();
        });
        let child = child.recv().unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        // Observe the join's exit request or the detached starter's return while init is blocked.
        let returned = loop {
            if done.try_recv().is_ok() { break true; }
            if child.exit_requested.load(Ordering::Acquire) || Instant::now() >= deadline { break false; }
            std::thread::yield_now();
        };
        let requested = child.exit_requested.load(Ordering::Acquire);
        GATE.wait();
        host.join().unwrap();
        assert_eq!((returned, requested), (target_main, !target_main));
        if !target_main {
            assert!(!child.alive.load(Ordering::Acquire));
        }
    }
}

#[test]
fn host_without_program_joins_jit_worker_on_drop() {
    static JIT: Metadata<ProgramInfo> = Metadata(program_info(&TYPES.0, &ENTRIES.0));
    unsafe {
        let mut host = Isolate::new(&INFO.0, 0).unwrap();
        assert!(host.program.is_none());
        assert_eq!(enter(&mut *host), STATUS_OK);
        let mut out = ptr::null_mut();
        let status = lithrt_worker_start_program(
            current().cast(), ptr::addr_of!(JIT.0) as u64,
            lithprog_init as *const () as u64, lithprog_checkpoint as *const () as u64,
            lithprog_report as *const () as u64, 1, PortId(81), DetachedHandle(ptr::null_mut()), &mut out,
        );
        assert_eq!(leave(&mut *host), STATUS_OK);
        assert_eq!(status, STATUS_OK);
        let child = Arc::from_raw(out.cast_const().cast::<Reference>());
        assert!(child.alive.load(Ordering::Acquire));
        drop(host);
        assert!(!child.alive.load(Ordering::Acquire));
    }
}

#[test]
fn d63_4_worker_start_rejected_after_image_register() {
    unsafe extern "C" fn on_drop(owner: *mut core::ffi::c_void) {
        (*(owner as *const AtomicUsize)).fetch_add(1, Ordering::SeqCst);
    }
    let dropped = AtomicUsize::new(0);
    let mut backing = [1u8, 2, 3, 4];
    unsafe {
        let session = Session::new(0, Vec::new()).unwrap();
        let iso = super::current().cast::<lith_abi::Isolate>();

        // Before any hot image segment is registered, spawning a same-program Worker succeeds.
        let mut worker_ref: *mut IsolateReference = ptr::null_mut();
        let st = lithrt_worker_start(iso, 0, PortId(70), DetachedHandle(ptr::null_mut()), &mut worker_ref);
        assert_eq!(st, STATUS_OK);
        assert!(!worker_ref.is_null());
        let parent_ref = session.reference();
        // Wait for the child to exit so the live count drops back cleanly.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            if let Some(msg) = parent_ref.mailbox.pop() {
                if msg.port() == PortId(70) && msg.status() == STATUS_CLOSED {
                    break;
                }
            }
            assert!(std::time::Instant::now() < deadline, "timed out waiting for pre-patch worker exit");
            std::thread::yield_now();
        }
        crate::isolate::lithrt_isolate_reference_release(worker_ref);

        // Register a hot-patch image global segment (`image_slots.len()` becomes 2 > 1).
        let img = crate::isolate::units::lithrt_image_register(iso, TypeId(21));
        assert_eq!(img, 1);

        // Build a DetachedHandle carrying external bytes to prove refusal cleanly drops `data` (zero leak).
        let mut scope = crate::detached::Scope::with_program(core::ptr::null());
        let bytes = scope
            .heap
            .allocate(TYPE_BYTES, core::mem::size_of::<BytesObject>(), count::Birth::NoZct)
            .cast::<BytesObject>();
        (*bytes).data = backing.as_mut_ptr();
        (*bytes).length = backing.len();
        (*bytes).source = BytesSource::External(ExternalBytes {
            data: backing.as_mut_ptr(),
            length: backing.len(),
            owner: ptr::from_ref(&dropped).cast_mut().cast(),
            release: Some(on_drop),
        });
        let handle = scope.detach(Value(bytes as u64)).unwrap().into_handle();

        let sentinel = 0xdead_beefusize as *mut IsolateReference;
        let mut out = sentinel;
        let st = lithrt_worker_start(iso, 0, PortId(71), handle, &mut out);
        assert_eq!(st, STATUS_INVALID_ARGUMENT, "Worker spawn must be refused once image_slots.len() > 1");
        assert_eq!(out, sentinel, "out must remain untouched on refusal");
        assert_eq!(dropped.load(Ordering::SeqCst), 1, "refused lithrt_worker_start must drop Detached data");
        drop(session);
    }
}

#[test]
fn d61_runtime_symbols_table_contains_core_entries_and_layout_guard() {
    let addr = lithrt_runtime_symbols();
    assert_ne!(addr, 0);
    unsafe {
        let table = &*(addr as usize as *const RuntimeSymbols);
        assert!(table.count > 100, "unexpectedly small RuntimeSymbols table: {}", table.count);
        assert!(!table.rows.is_null());
        assert!(table.platform.is_null());
        let rows = core::slice::from_raw_parts(table.rows, table.count as usize);
        let mut seen = std::collections::BTreeSet::new();
        for row in rows {
            assert!(!row.name.is_null() && row.name_len > 0);
            assert!(!row.address.is_null());
            let name = core::str::from_utf8(core::slice::from_raw_parts(row.name, row.name_len as usize)).unwrap();
            assert!(seen.insert(name.to_string()), "duplicate runtime symbol {name}");
        }
        for required in [
            "lithrt_main",
            "lithrt_runtime_symbols",
            "lithrt_worker_start_program",
            "lithrt_bytes_new_shared",
            "lithrt_detach_clone",
            "lithrt_detached_adopt",
            LAYOUT_SYMBOL,
        ] {
            assert!(seen.contains(required), "missing runtime symbol {required}");
        }
    }
}

#[test]
fn d61_cross_program_vtable_worker_and_shared_array_buffer_post_message() {
    static NAME_BS: Metadata<StaticAscii<11>> = Metadata(StaticAscii::new(*b"BufferState"));
    static NAME_SAB: Metadata<StaticAscii<17>> = Metadata(StaticAscii::new(*b"SharedArrayBuffer"));
    static KINDS_2V: [SlotKind; 2] = [SlotKind::Value, SlotKind::Value];
    static STATE: Metadata<MemberInfo> = Metadata(MemberInfo {
        name: NAME_BS.0.ptr(),
        slot: 1, flags: MEMBER_HIDDEN, method: ptr::null(), accepts: None,
        value: VAL_UNDEFINED, getter: None, setter: None,
    });
    static PARENT_TYPES: Metadata<[TypeInfo; 25]> = Metadata({
        let mut t = [const { blank() }; 25];
        t[21] = TypeInfo { kind: ObjectKind::Globals, slot_count: 1, slot_kinds: KINDS_2V.as_ptr(), ..blank() };
        t[22] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), members: &STATE.0, member_count: 1, name: NAME_BS.0.ptr(), ..blank() };
        t[23] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SHARED_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), members: &STATE.0, member_count: 1, name: NAME_SAB.0.ptr(), ..blank() };
        t
    });
    static FOREIGN_TYPES: Metadata<[TypeInfo; 28]> = Metadata({
        let mut t = [const { blank() }; 28];
        t[21] = TypeInfo { kind: ObjectKind::Globals, slot_count: 1, slot_kinds: KINDS_2V.as_ptr(), ..blank() };
        // Deliberately shifted TypeIds: BufferState = 25, SharedArrayBuffer = 26.
        t[25] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), members: &STATE.0, member_count: 1, name: NAME_BS.0.ptr(), ..blank() };
        t[26] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SHARED_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), members: &STATE.0, member_count: 1, name: NAME_SAB.0.ptr(), ..blank() };
        t
    });
    static SINGLE_ENTRY: Metadata<[EntryInfo; 1]> = Metadata([EntryInfo {
        name: ObjectPtr::null(),
        globals_type: TypeId(21),
    }]);
    static PARENT_INFO: Metadata<ProgramInfo> = Metadata(program_info(&PARENT_TYPES.0, &SINGLE_ENTRY.0));
    static FOREIGN_INFO: Metadata<ProgramInfo> = Metadata(program_info(&FOREIGN_TYPES.0, &SINGLE_ENTRY.0));
    static FOREIGN_INIT_CALLED: AtomicU32 = AtomicU32::new(0);

    unsafe extern "C" fn noop_init(_iso: *mut lith_abi::Isolate, _entry: u32) -> Status { STATUS_OK }
    unsafe extern "C" fn noop_checkpoint(_iso: *mut lith_abi::Isolate) -> Status { STATUS_OK }
    unsafe extern "C" fn noop_report(_iso: *mut lith_abi::Isolate, _exc: Value) {}
    unsafe extern "C" fn foreign_init(iso: *mut lith_abi::Isolate, entry: u32) -> Status {
        assert_eq!(entry, 0);
        assert_eq!((*iso.cast::<Isolate>()).heap.program(), ptr::addr_of!(FOREIGN_INFO.0));
        FOREIGN_INIT_CALLED.fetch_add(1, Ordering::SeqCst);
        let received = lithrt_worker_data(iso);
        assert!(received.is_heap_ref());
        let sab = received.0 as *mut ObjectHeader;
        assert_eq!((*sab).type_id(), TypeId(26), "foreign worker must receive its own SharedArrayBuffer TypeId");
        let state = (*sab.add(1).cast::<Slot>().add(STD_BUFFER_STATE_SLOT)).value.0 as *mut ObjectHeader;
        assert_eq!((*state).type_id(), TypeId(25), "foreign worker must receive its own BufferState TypeId");
        let bytes = (*state.add(1).cast::<Slot>().add(STD_BUFFER_STATE_TOKEN_SLOT)).value.0 as *mut BytesObject;
        assert_eq!((*bytes).header.type_id(), TYPE_BYTES);
        assert_eq!(*(*bytes).data, 0x11);
        *(*bytes).data.add(1) = 0x77;

        // Clone the SharedArrayBuffer back to the parent across heterogeneous programs.
        let mut reply = DetachedHandle(ptr::null_mut());
        assert_eq!(crate::detached::clone::lithrt_detach_clone(iso, received, &mut reply), STATUS_OK);
        assert_eq!(lithrt_worker_post_parent(iso, STATUS_OK, reply), STATUS_OK);
        STATUS_OK
    }

    unsafe {
        let parent_vtable = scheduling::ProgramVtable::from_addresses(
            ptr::addr_of!(PARENT_INFO.0) as usize as u64,
            noop_init as *const () as usize as u64,
            noop_checkpoint as *const () as usize as u64,
            noop_report as *const () as usize as u64,
        )
        .unwrap();
        let session = Session::with_program(parent_vtable, 0, Vec::new()).unwrap();
        let iso = super::current().cast::<lith_abi::Isolate>();
        let heap = &mut (*iso.cast::<Isolate>()).heap;

        let sab_bytes = crate::object::shared::new_shared(heap, 16, count::Birth::NoZct);
        *(*sab_bytes).data = 0x11;
        let orig_ptr = (*sab_bytes).data;
        let sab_state = crate::object::slot::new(heap, TypeId(22), count::Birth::NoZct);
        sab_state.add(1).cast::<Slot>().add(STD_BUFFER_STATE_TOKEN_SLOT).write(Slot { value: Value(sab_bytes as u64) });
        count::retain(Value(sab_bytes as u64));
        let sab = crate::object::slot::new(heap, TypeId(23), count::Birth::NoZct);
        sab.add(1).cast::<Slot>().add(STD_BUFFER_STATE_SLOT).write(Slot { value: Value(sab_state as u64) });
        count::retain(Value(sab_state as u64));

        let mut data = DetachedHandle(ptr::null_mut());
        assert_eq!(crate::detached::clone::lithrt_detach_clone(iso, Value(sab as u64), &mut data), STATUS_OK);

        let mut worker_ref: *mut IsolateReference = ptr::null_mut();
        let status = lithrt_worker_start_program(
            iso,
            ptr::addr_of!(FOREIGN_INFO.0) as usize as u64,
            foreign_init as *const () as usize as u64,
            noop_checkpoint as *const () as usize as u64,
            noop_report as *const () as usize as u64,
            0,
            PortId(88),
            data,
            &mut worker_ref,
        );
        assert_eq!(status, STATUS_OK);
        assert!(!worker_ref.is_null());

        let parent_ref = session.reference();
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut reply_val = None;
        let mut exited = false;
        while !exited {
            if let Some(msg) = parent_ref.mailbox.pop() {
                assert_eq!(msg.port(), PortId(88));
                if msg.status() == STATUS_CLOSED {
                    exited = true;
                } else {
                    assert_eq!(msg.status(), STATUS_OK);
                    reply_val = Some(msg.adopt(&mut *iso.cast::<Isolate>()).unwrap());
                }
            } else {
                assert!(std::time::Instant::now() < deadline, "timed out waiting for foreign ProgramVtable worker");
                std::thread::yield_now();
            }
        }
        assert_eq!(FOREIGN_INIT_CALLED.load(Ordering::SeqCst), 1);
        let reply_sab = reply_val.expect("reply message").0 as *mut ObjectHeader;
        assert_eq!((*reply_sab).type_id(), TypeId(23), "parent must adopt reply back into its own SharedArrayBuffer TypeId");
        let reply_state = (*reply_sab.add(1).cast::<Slot>().add(STD_BUFFER_STATE_SLOT)).value.0 as *mut ObjectHeader;
        assert_eq!((*reply_state).type_id(), TypeId(22));
        let reply_bytes = (*reply_state.add(1).cast::<Slot>().add(STD_BUFFER_STATE_TOKEN_SLOT)).value.0 as *mut BytesObject;
        assert_eq!((*reply_bytes).data, orig_ptr, "zero-copy SharedArrayBuffer round-trip");
        assert_eq!(*orig_ptr, 0x11);
        assert_eq!(*orig_ptr.add(1), 0x77);
        crate::isolate::lithrt_isolate_reference_release(worker_ref);
        drop(session);
    }
}

#[test]
fn async_wait_port_roots_only_queued_callbacks_and_does_not_keep_alive() {
    use crate::object::shared::*;
    let session = Session::new(0, Vec::new()).unwrap();
    unsafe {
        let iso = current().cast();
        let callback = closure(iso);
        let mut heap = Heap::new(Mode::Isolate, ptr::null());
        let bytes = new_shared(&mut heap, 8, Birth::Normal);
        let register = |expected, timeout| {
            let mut result = u32::MAX;
            let obj = ObjectPtr::from_header(bytes.cast());
            assert_eq!(lithrt_bytes_atomic_wait_async(iso, obj, 0, expected, timeout, callback, &mut result), STATUS_OK);
            result
        };
        assert_eq!(register(1, 0.0), WAIT_NOT_EQUAL);
        assert_eq!(register(0, 0.0), WAIT_TIMED_OUT);
        assert_eq!((*callback.0).ref_count, 0);
        for _ in 0..32 {
            assert_eq!(register(0, 60000.0), WAIT_OK);
            assert_eq!(register(0, f64::INFINITY), WAIT_OK);
        }
        assert_eq!((*callback.0).ref_count, 64);
        assert!(!session.keep_alive());
        session.reference().request_exit(1);
        drop(session);
        assert_eq!(notify(bytes, 0, u32::MAX), Some(0));
    }
}

#[test]
fn safepoint_yields_if_checkpoint_does_not_consume_finalizers() {
    unsafe fn stall_once(_: *mut lith_abi::Isolate) {
        // Bound the old loop by consuming on the second call.
        CHECKPOINT.with(|hook| hook.set(Some(take_idle_finalizer)));
    }
    let mut session = Session::new(0, Vec::new()).unwrap();
    unsafe {
        let heap = &mut (*current()).heap;
        crate::gc::collect::install(heap);
        let target = count::allocate_slots(heap, TypeId(22), 1, count::Birth::Normal);
        assert_eq!(crate::gc::weak::register(heap, VAL_UNDEFINED, Value(target as u64), Value::number(42.0), VAL_UNDEFINED), STATUS_OK);
    }
    CHECKPOINT.with(|hook| hook.set(Some(stall_once)));
    session.safepoint();
    CHECKPOINT.with(|hook| hook.set(None));
    assert!(unsafe { (*current()).heap.gc.weak.pending() });
}

#[test]
fn worker_stays_live_through_staged_payload_teardown() {
    unsafe extern "C" fn released(owner: *mut c_void) {
        let seen = Arc::from_raw(owner.cast::<AtomicUsize>());
        seen.store(if crate::hot::LEFT.with(Cell::get) { 2 } else { 1 }, Ordering::Release);
    }
    let _ = scheduler::OBSERVER.set(crate::hot::observe);
    let worker = crate::worker::Worker::spawn(1).unwrap();
    let seen = Arc::new(AtomicUsize::new(0));
    let message = unsafe { Envelope::take(Message {
        port: SIGNAL_PORT,
        status: STATUS_OK,
        payload: Payload::Bytes(ExternalBytes {
            data: ptr::null_mut(),
            length: 0,
            owner: Arc::into_raw(seen.clone()).cast_mut().cast(),
            release: Some(released),
        }),
    }) };
    assert!(worker.reference.post(message));
    worker.reference.request_exit(0);
    worker.join().unwrap();
    assert_eq!(seen.load(Ordering::Acquire), 1);
}
