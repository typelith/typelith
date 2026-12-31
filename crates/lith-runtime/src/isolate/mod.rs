//! Per-isolate state and the only TLS access boundary. An isolate belongs to its
//! creating thread. Entry/worker/scheduler consume safe state operations here.
pub mod messaging;
pub mod scheduling;
mod hot_reload;
pub use hot_reload::register_hot_reload;
pub mod throw_trace;
pub(crate) mod entry_ffi;
mod process;
pub(crate) mod units;
mod napi;

pub mod output;
pub mod reflection;
use crate::{
    gc::{
        count::{self, Birth},
    },
    heap::{Heap, Mode},
    platform::{entropy, stack},
};
use std::{boxed::Box, sync::Arc};
use core::{
    ptr,
    sync::atomic::{AtomicBool, AtomicI32, AtomicU32, AtomicU64, Ordering},
};
use lith_abi::*;

static NEXT_ISOLATE_ID: AtomicU64 = AtomicU64::new(1);

// The current thread's isolate and thread token (the token's address distinguishes threads): const thread_local!s; a const initial value without destructor is a
// #[thread_local] static on targets with native TLS, so access is one TLS address load (builds with stable rustc)
std::thread_local! {
    static CURRENT: core::cell::Cell<*mut Isolate> = const { core::cell::Cell::new(ptr::null_mut()) };
    static OWNER_TOKEN: u8 = const { 0 };
}
fn owner_token() -> usize {
    OWNER_TOKEN.with(|token| token as *const u8 as usize)
}
#[inline(always)]
fn set_current(iso: *mut Isolate) {
    CURRENT.with(|current| current.set(iso))
}

/// Cross-thread half. It never exposes the owner heap. J owns its mailbox;
/// wake_sequence and close/exit flags remain usable after the isolate is freed.
pub struct Reference {
    pub mailbox: messaging::Mailbox,
    pub alive: AtomicBool,
    pub wake_sequence: AtomicU32,
    pub exit_requested: AtomicBool,
    pub exit_code: AtomicI32,
    /// The Atomics.wait this isolate is blocked in, if any: request_exit interrupts it.
    pub(crate) blocked: parking_lot::Mutex<Option<Arc<crate::object::shared::Waiter>>>,
    /// Owner thread's token (the isolate is created on, and never leaves, it).
    owner: usize,
}
impl Reference {
    pub(crate) fn new() -> Self {
        Self {
            mailbox: messaging::Mailbox::default(),
            alive: AtomicBool::new(true),
            wake_sequence: AtomicU32::new(0),
            exit_requested: AtomicBool::new(false),
            exit_code: AtomicI32::new(0),
            blocked: parking_lot::Mutex::new(None),
            owner: owner_token(),
        }
    }
    /// True on the owner thread. Only the owner thread waits on wake_sequence
    /// (`Session::wait`), and while it runs this code it is not blocked there,
    /// so a wake syscall from here has no one to wake. The sequence must still
    /// be bumped: the event loop may already hold an older snapshot and will
    /// then return from its next wait immediately (scheduler/run.rs).
    /// A recycled TLS address of a dead owner thread can only match after the
    /// isolate (its only waiter) is gone, when skipping the wake is harmless.
    pub fn on_owner_thread(&self) -> bool {
        self.owner == owner_token()
    }
    /// Enqueue into this isolate's mailbox and wake its loop if needed.
    pub fn post(&self, message: messaging::Envelope) -> bool {
        self.mailbox
            .post_with(message, &self.wake_sequence, self.on_owner_thread())
    }
    /// # Safety
    /// As `Mailbox::defer_unpin`.
    pub unsafe fn defer_unpin(&self, value: Value) {
        self.mailbox
            .defer_unpin_with(value, &self.wake_sequence, self.on_owner_thread())
    }
    pub fn wake(&self) {
        self.mailbox.signal(&self.wake_sequence, self.on_owner_thread());
    }
    pub fn request_exit(&self, code: i32) {
        self.exit_code.store(code, Ordering::Relaxed);
        self.exit_requested.store(true, Ordering::Release);
        let waiter = self.blocked.lock().take();
        if let Some(waiter) = waiter {
            waiter.interrupt();
        }
        // Shutdown may also interrupt a direct wait outside the event loop.
        messaging::Mailbox::wake(&self.wake_sequence);
    }
}

/// `repr(C)`: the head is lith-abi's `Isolate` (compiled code reads `globals_slots` at its ABI offset).
#[repr(C)]
pub struct Isolate {
    /// ABI head (lith_abi::Isolate::globals): `globals.0 + 8`, the slot base of the immortal Globals object.
    globals_slots: *mut Slot,
    /// ABI head (lith_abi::Isolate::stack_limit): `stack_bounds.lower + STACK_RESERVE`, compared inline at function entry.
    stack_limit: usize,
    /// ABI head (lith_abi::Isolate::images): dev image global segments; image zero is `globals_slots`.
    images: *const *mut Slot,
    /// ABI head (lith_abi::Isolate::heap): compiled code computes `*mut Heap` as this field's address.
    /// Includes GcState; its ownership and lifetime are exactly the isolate's.
    pub heap: Heap,
    in_sync_host_call: bool,
    pub scheduler: crate::scheduler::State,
    pub(crate) async_waiters: crate::object::shared::AsyncWaiters,
    pub output: crate::output::State,
    pub rng: [u64; 2],
    pub globals: ObjectPtr<SlotObject>,
    pub stack_bounds: stack::Bounds,
    /// Captured at attach, for G's conservative stack scanner.
    pub stack_top: usize,
    pub entry: u32,
    pub arguments: std::vec::Vec<std::vec::Vec<u8>>,
    pub reference: Arc<Reference>,
    pending_exception: Value,
    /// The native stack at the throw of a value that is no error (throw_trace.rs), for the uncaught-exception report.
    pub(crate) throw_trace: throw_trace::ThrowTrace,
    owner: usize,
    /// Types registered by JIT-loaded macro units (units.rs); empty for every AOT program.
    pub(crate) units: units::Units,
    /// The refresh callback of this isolate (hot_reload.rs); per isolate, not thread-local.
    pub(crate) hot_reload: Option<std::rc::Rc<dyn Fn()>>,
    /// Owns the table `images` points at once a dev image registers (units.rs `lithrt_image_register`): image zero
    /// (`globals_slots`) first, then the registered segments. Empty, so never allocated, for the single-image AOT program,
    /// whose `images` points at the `globals_slots` field itself.
    image_slots: Vec<*mut Slot>,
    /// A Worker isolate's link to its parent (lith:worker); None on the main isolate.
    pub(crate) worker: Option<crate::worker::Link>,
    /// Set when the loop stopped on an uncaught exception (Session::report); a Worker tells its parent.
    pub(crate) uncaught: bool,
    /// The program a Session runs here (None for a bare isolate): a Worker started from it runs the same program.
    pub(crate) program: Option<scheduling::ProgramVtable>,
    /// The Workers this isolate started on an unloadable program (JIT or embedded): a JIT unloads a program only
    /// after every isolate running it is gone, so this isolate's teardown ends them and waits for it (`end_workers`).
    pub(crate) workers: std::vec::Vec<crate::worker::Worker>,
    /// lith-core's Node-API state of this isolate (napi.rs): null until a `.node` addon is opened, so a program
    /// that never opens one references no Node-API code from here. Its teardown runs before the heap dies.
    napi: *mut NapiHook,
    /// Monotonic, never-reused process-wide isolate identifier (`>= 1`).
    pub id: u64,
    /// Owner-thread teardown callbacks invoked once before the isolate's mailbox and heap close.
    teardown_hooks: std::vec::Vec<unsafe extern "C" fn(u64)>,
}
const _: () = assert!(
    core::mem::offset_of!(Isolate, globals_slots) == core::mem::offset_of!(lith_abi::Isolate, globals)
        && core::mem::offset_of!(Isolate, stack_limit) == core::mem::offset_of!(lith_abi::Isolate, stack_limit)
        && core::mem::offset_of!(Isolate, images) == core::mem::offset_of!(lith_abi::Isolate, images)
        && core::mem::offset_of!(Isolate, heap) == core::mem::offset_of!(lith_abi::Isolate, heap)
);
impl Isolate {
    /// # Safety
    /// ProgramInfo and every transitively referenced metadata table must remain
    /// valid/immutable for the isolate lifetime and obey the ABI layout contract.
    pub unsafe fn new(program: *const ProgramInfo, entry: u32) -> Result<Box<Self>, Status> {
        // Check the ABI hash before compiling layouts from the rows.
        Self::globals_type(program, entry)?;
        Self::new_with_handle(units::ProgramHandle::root(program), entry)
    }

    unsafe fn globals_type<'a>(program: *const ProgramInfo, entry: u32) -> Result<(TypeId, &'a TypeInfo), Status> {
        if program.is_null() {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        let info = &*program;
        if info.layout_hash != LAYOUT_HASH
            || entry >= info.entry_count
            || info.entries.is_null()
            || info.types.is_null()
        {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        let ty = (*info.entries.add(entry as usize)).globals_type;
        if ty.0 >= info.type_count || ty.0 < TYPE_FIRST_GENERATED.0 {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        let global_type = &*info.types.add(ty.0 as usize);
        if global_type.kind != ObjectKind::Globals
            || (global_type.slot_count != 0 && global_type.slot_kinds.is_null())
        {
            return Err(STATUS_INVALID_ARGUMENT);
        }
        Ok((ty, global_type))
    }

    pub(crate) unsafe fn new_with_handle(image: units::ProgramHandle, entry: u32) -> Result<Box<Self>, Status> {
        let (ty, global_type) = Self::globals_type(image.info(), entry)?;
        let bounds = stack::current_bounds().map_err(|_| STATUS_INVALID_ARGUMENT)?;
        let mut seed = [0u8; 16];
        entropy::fill(&mut seed).map_err(|_| STATUS_OUT_OF_MEMORY)?;
        let mut heap = Heap::with_image(Mode::Isolate, image);
        // The collector hooks (allocation point, idle) belong to every isolate heap from its first allocation, on the owner
        // thread. Installing them lazily from lithrt_gc_alloc* / safepoint left a program that allocates only through other
        // entries (string concat, slot / array / bytes constructors) with no collection at all: its zero-count garbage
        // was never reclaimed.
        crate::gc::collect::install(&mut heap);
        let globals = count::allocate_slots(&mut heap, ty, global_type.slot_count, Birth::NoZct);
        if globals.is_null() {
            return Err(STATUS_OUT_OF_MEMORY);
        }
        count::immortal(globals);
        // Numeric slots retain zero initialization. Compiler init owns TDZ flags.
        for i in 0..global_type.slot_count {
            if *global_type.slot_kinds.add(i as usize) == SlotKind::Value {
                globals
                    .add(1)
                    .cast::<Value>()
                    .add(i as usize)
                    .write(VAL_UNDEFINED);
            }
        }
        let mut rng = [
            u64::from_ne_bytes(seed[..8].try_into().unwrap()),
            u64::from_ne_bytes(seed[8..].try_into().unwrap()),
        ];
        if rng == [0, 0] {
            rng[1] = 1;
        }
        let globals_slots: *mut Slot = ptr::addr_of_mut!((*globals.cast::<SlotObject<[Slot; 0]>>()).slots).cast();
        heap.globals = globals_slots;
        heap.globals_len = global_type.slot_count;
        let mut iso = Box::new(Self {
            globals_slots,
            stack_limit: bounds.lower.saturating_add(STACK_RESERVE),
            images: ptr::null(),
            image_slots: Vec::new(),
            heap,
            in_sync_host_call: false,
            scheduler: crate::scheduler::State::default(),
            async_waiters: Default::default(),
            output: crate::output::State::default(),
            rng,
            globals: ObjectPtr::from_header(globals),
            stack_bounds: bounds,
            stack_top: 0,
            entry,
            arguments: std::vec::Vec::new(),
            reference: Arc::new(Reference::new()),
            pending_exception: VAL_HOLE,
            throw_trace: throw_trace::ThrowTrace::EMPTY,
            owner: owner_token(),
            units: units::Units::default(),
            hot_reload: None,
            worker: None,
            uncaught: false,
            program: None,
            workers: std::vec::Vec::new(),
            napi: ptr::null_mut(),
            id: NEXT_ISOLATE_ID.fetch_add(1, Ordering::Relaxed),
            teardown_hooks: std::vec::Vec::new(),
        });
        // One image: the table is the one-element array at `globals_slots` (the box never moves).
        iso.images = ptr::addr_of!(iso.globals_slots);
        Ok(iso)
    }
    /// The in-flight exception, or `VAL_HOLE` when none is pending (`throw undefined` is pending `VAL_UNDEFINED`).
    pub fn exception(&self) -> Value {
        self.pending_exception
    }
    /// # Safety
    /// Heap values must belong to this isolate or be static objects. `VAL_HOLE` clears the slot.
    // Capture in the calling frame: the C entry itself now occupies one of the bounded trace's frames.
    #[inline(always)]
    pub unsafe fn set_exception(&mut self, value: Value) {
        if value != VAL_HOLE && !crate::object::is_error(&self.heap, value) {
            let bounds = self.stack_bounds;
            self.throw_trace.capture(bounds);
        }
        self.replace_exception(value);
    }
    #[cold]
    #[inline(never)]
    unsafe fn replace_exception(&mut self, value: Value) {
        if value == VAL_HOLE {
            self.throw_trace = throw_trace::ThrowTrace::EMPTY;
        }
        count::retain(value);
        count::release(&mut self.heap, self.pending_exception);
        self.pending_exception = value;
    }
    /// Sets the pending exception and its trace aside, with its count, while other code runs.
    pub(super) fn take_exception(&mut self) -> (Value, throw_trace::ThrowTrace) {
        (
            core::mem::replace(&mut self.pending_exception, VAL_HOLE),
            core::mem::replace(&mut self.throw_trace, throw_trace::ThrowTrace::EMPTY),
        )
    }
    /// # Safety
    /// `taken` comes from `take_exception` of this isolate and is given back once.
    pub(super) unsafe fn restore_exception(&mut self, taken: (Value, throw_trace::ThrowTrace)) {
        self.replace_exception(VAL_HOLE);
        (self.pending_exception, self.throw_trace) = taken;
    }
}
/// Stack left below the last check. Generated code checks on entry to every
/// function (frame address >= Isolate::stack_limit), so the reserve covers one
/// frame plus the runtime calls it makes.
pub const STACK_RESERVE: usize = 64 * 1024;
#[inline(always)]
pub fn current() -> *mut Isolate {
    CURRENT.with(|current| current.get())
}
/// Snapshot the owning thread's GC allocation counter without allocating.
pub fn current_allocated_bytes() -> Option<u64> {
    let iso = current();
    // SAFETY: enter keeps the isolate live on this thread until leave.
    // Read just the counter, without borrowing the entire isolate.
    (!iso.is_null()).then(|| unsafe { (*iso).heap.allocator.allocated_bytes })
}
/// Identity only. Host callbacks may inspect their owner without re-entering JS.
#[inline]
fn owns(iso: *mut lith_abi::Isolate) -> bool {
    !iso.is_null() && current() == iso.cast()
}

unsafe fn own<'a>(iso: *mut lith_abi::Isolate) -> Option<&'a mut Isolate> {
    owns(iso).then(|| &mut *iso.cast())
}

/// Whether `iso` is the isolate this thread is running: the entry layer's identity check, so `object/` never reads the
/// thread-local itself.
#[inline(always)]
pub fn is_current(iso: *mut lith_abi::Isolate) -> bool {
    owns(iso) && unsafe { !(*iso.cast::<Isolate>()).in_sync_host_call }
}
/// # Safety
/// Isolate remains at this address and lives until leave; only its owner thread
/// may access it, with no overlapping Rust mutable references during callbacks.
pub unsafe fn enter(iso: *mut Isolate) -> Status {
    if iso.is_null() || !current().is_null() || (*iso).owner != owner_token() {
        return STATUS_INVALID_ARGUMENT;
    }
    (*iso).stack_top = stack::pointer();
    set_current(iso);
    STATUS_OK
}
/// # Safety
/// iso is a live isolate pointer on the current thread (as for enter).
pub unsafe fn leave(iso: *mut Isolate) -> Status {
    if iso.is_null() || current() != iso || (*iso).in_sync_host_call {
        return STATUS_INVALID_ARGUMENT;
    }
    set_current(ptr::null_mut());
    (*iso).stack_top = 0;
    STATUS_OK
}
impl Isolate {
    /// Ends every tracked Worker (a Node worker's children die with it) and waits until its thread is gone: its isolate is
    /// destroyed and its program metadata no longer read, so the exit notice of this isolate proves the whole tree is down.
    fn end_workers(&mut self) {
        let workers = core::mem::take(&mut self.workers);
        for worker in &workers {
            worker.reference.request_exit(0);
        }
        for worker in workers {
            let _ = worker.join();
        }
    }
    /// Registers an owner-thread teardown callback (deduplicated by function address) invoked with `self.id` before the
    /// isolate's mailbox and heap are torn down.
    pub fn on_teardown(&mut self, hook: unsafe extern "C" fn(u64)) {
        if !self.teardown_hooks.iter().any(|&h| core::ptr::fn_addr_eq(h, hook)) {
            self.teardown_hooks.push(hook);
        }
    }
}
impl Drop for Isolate {
    fn drop(&mut self) {
        assert_eq!(
            self.owner,
            owner_token(),
            "isolate destroyed on a foreign thread"
        );
        self.end_workers();
        // Node-API environments and per-isolate FFI/bridge registrations exit first: cleanup hooks may unpin heap roots.
        self.napi_teardown();
        for hook in core::mem::take(&mut self.teardown_hooks) {
            unsafe { hook(self.id) };
        }
        drop(core::mem::take(&mut self.async_waiters));
        self.reference.mailbox.close();
        let _ = self.output.flush();
        crate::gc::debug::report_stats(&self.heap);
        unsafe {
            for value in self.scheduler.timers.drain() {
                count::release(&mut self.heap, value);
            }
            for value in self.scheduler.ports.drain() {
                count::release(&mut self.heap, value);
            }
            self.scheduler.staging = Default::default();
            if std::ptr::eq(current(), self) {
                set_current(ptr::null_mut());
            }
            self.reference.alive.store(false, Ordering::Release);
            // All objects, including globals/immortals, die together. Dispose
            // private resources without decrementing edges in the dead graph.
            self.heap.destroy_all_objects();
        }
    }
}

#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub extern "C" fn lithrt_isolate_current() -> *mut lith_abi::Isolate {
    current().cast()
}
#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_heap(iso: *mut lith_abi::Isolate) -> *mut lith_abi::Heap {
    ptr::addr_of_mut!((*iso.cast::<Isolate>()).heap).cast()
}
#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_exception(iso: *mut lith_abi::Isolate) -> Value {
    (*iso.cast::<Isolate>()).exception()
}
// Only throws and handler cleanup write this slot. Keep the C unwind fence in the archive.
#[cold]
#[inline(never)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_set_exception(iso: *mut lith_abi::Isolate, value: Value) {
    (*iso.cast::<Isolate>()).set_exception(value);
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_reference(
    iso: *mut lith_abi::Isolate,
) -> *mut IsolateReference {
    Arc::into_raw(Arc::clone(&(*iso.cast::<Isolate>()).reference))
        .cast_mut()
        .cast()
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_reference_clone(
    reference: *mut IsolateReference,
) -> *mut IsolateReference {
    if !reference.is_null() {
        Arc::increment_strong_count(reference.cast::<Reference>());
    }
    reference
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_reference_release(reference: *mut IsolateReference) {
    if !reference.is_null() {
        drop(Arc::from_raw(reference.cast::<Reference>()));
    }
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_request_exit(reference: *mut IsolateReference, code: i32) {
    if !reference.is_null() {
        (*reference.cast::<Reference>()).request_exit(code);
    }
}
const _: LithrtIsolateCurrentFn = lithrt_isolate_current;
const _: LithrtIsolateHeapFn = lithrt_isolate_heap;
const _: LithrtIsolateOnTeardownFn = lithrt_isolate_on_teardown;
const _: LithrtIsolateExceptionFn = lithrt_isolate_exception;
const _: LithrtIsolateSetExceptionFn = lithrt_isolate_set_exception;
const _: LithrtIsolateReferenceFn = lithrt_isolate_reference;
const _: LithrtIsolateReferenceCloneFn = lithrt_isolate_reference_clone;
const _: LithrtIsolateReferenceReleaseFn = lithrt_isolate_reference_release;
const _: LithrtIsolateRequestExitFn = lithrt_isolate_request_exit;
#[cfg(test)]
mod tests;

/// Classifies a reference against `iso` on the owner thread; never dereferences a stale isolate address. A reused
/// isolate allocation has a different Reference. Closed wins over foreign: a dead owner is never "another live isolate".
#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_reference_scope(
    reference: *mut IsolateReference,
    iso: *mut lith_abi::Isolate,
) -> u32 {
    if reference.is_null() || !(*reference.cast::<Reference>()).alive.load(Ordering::Acquire) {
        return lith_abi::REFERENCE_SCOPE_CLOSED;
    }
    if owns(iso)
        && Arc::as_ptr(&(*iso.cast::<Isolate>()).reference).cast::<IsolateReference>() == reference
    {
        lith_abi::REFERENCE_SCOPE_CURRENT
    } else {
        lith_abi::REFERENCE_SCOPE_FOREIGN
    }
}
const _: LithrtIsolateReferenceScopeFn = lithrt_isolate_reference_scope;

#[no_mangle]
pub unsafe extern "C" fn lith_isolate_id(iso: *mut lith_abi::Isolate) -> u64 {
    if iso.is_null() {
        0
    } else {
        (*iso.cast::<Isolate>()).id
    }
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_isolate_on_teardown(
    iso: *mut lith_abi::Isolate,
    hook: lith_abi::TeardownHook,
) {
    if !iso.is_null() {
        (*iso.cast::<Isolate>()).on_teardown(hook);
    }
}
