//! SharedArrayBuffer storage and Atomics.
//!
//! A shared block is an `Arc`-owned, zeroed, 64-byte-aligned allocation. Each isolate sees it through an ordinary
//! `BytesObject` whose source is `BytesSource::Shared` (released through `release_shared`), so the per-isolate object is
//! counted and collected like any other Bytes while the block lives until the last holder (on any thread) lets go.
//! The block's address and length never change: shared bytes cannot be detached or transferred.
use super::*;
use parking_lot::{Condvar, Mutex};
use std::{
    alloc::{alloc_zeroed, dealloc},
    collections::{BTreeMap, VecDeque},
    sync::Arc,
};
use core::{
    alloc::Layout,
    ffi::c_void,
    sync::atomic::{AtomicU16, AtomicU32, AtomicU8, Ordering},
    time::Duration,
};

const BLOCK_ALIGN: usize = 64;
/// The Arc allocation cannot be reused until every charged shell is gone.
#[derive(Clone, Copy, Eq, PartialEq, Ord, PartialOrd)]
pub(crate) struct SharedBlockId(usize);

impl SharedBlockId {
    pub(crate) fn of(holder: &ExternalBytes) -> Self {
        Self(holder.owner as usize)
    }
}

/// Copy bytes `[offset, offset + out.len())` of a shared buffer into `out` (lith_core::shared_memory: the one width,
/// tail and ordering contract for shared storage). `p` is shared and the range is checked. Never construct a slice of
/// its backing store.
pub(crate) unsafe fn snapshot(p: *const BytesObject, offset: usize, out: &mut [u8]) {
    lith_core::shared_memory::read((*p).data, (*p).length, offset, out);
}
/// Copy `input` into bytes `[offset, offset + input.len())` of a shared buffer; as [`snapshot`].
pub(crate) unsafe fn publish(p: *const BytesObject, offset: usize, input: &[u8]) {
    lith_core::shared_memory::write((*p).data, (*p).length, offset, input);
}

pub(crate) struct SharedBlock {
    data: *mut u8,
    length: usize,
}
// SAFETY: the block owns a plain byte allocation; concurrent access goes through atomic operations,
// which the JS memory model permits. Deallocation happens once, on the last Arc release.
unsafe impl Send for SharedBlock {}
unsafe impl Sync for SharedBlock {}
impl Drop for SharedBlock {
    fn drop(&mut self) {
        unsafe { dealloc(self.data, block_layout(self.length)) }
    }
}
fn block_layout(length: usize) -> Layout {
    // A zero-length buffer still gets a real (one-byte) block: every holder sees a stable, non-null address.
    unsafe { Layout::from_size_align_unchecked(length.max(1), BLOCK_ALIGN) }
}

unsafe extern "C" fn release_shared(owner: *mut c_void) {
    drop(Arc::from_raw(owner.cast::<SharedBlock>().cast_const()));
}

/// Transfer exactly one strong count into a shell, including the allocation failure path.
unsafe fn into_shell(heap: &mut Heap, block: SharedBlockHandle, birth: Birth) -> *mut BytesObject {
    let storage = &*block.0.cast::<SharedBlock>();
    let holder = ExternalBytes {
        data: storage.data,
        length: storage.length,
        owner: block.0.cast_mut(),
        release: Some(release_shared),
    };
    super::bytes::from_source(heap, holder, true, birth)
}

/// Bytes whose storage is a shared block: the source variant says so (a function's address is not unique).
pub(crate) fn is_shared(p: *const BytesObject) -> bool {
    unsafe { matches!((*p).source, BytesSource::Shared(_)) }
}

/// Another holder of the same shared block (structured clone; detached/clone.rs). `e` must describe a shared block.
pub unsafe fn share(e: &ExternalBytes) -> ExternalBytes {
    Arc::increment_strong_count(e.owner.cast::<SharedBlock>().cast_const());
    ExternalBytes {
        data: e.data,
        length: e.length,
        owner: e.owner,
        release: e.release,
    }
}

const MAX_BYTE_LENGTH: usize = i32::MAX as usize;
const INVALID: SharedBlockHandle = SharedBlockHandle(ptr::null());

unsafe fn allocate(length: usize) -> SharedBlockHandle {
    if length > MAX_BYTE_LENGTH {
        return INVALID;
    }
    let data = alloc_zeroed(block_layout(length));
    if data.is_null() {
        return INVALID;
    }
    SharedBlockHandle(Arc::into_raw(Arc::new(SharedBlock { data, length })).cast())
}

pub unsafe fn new_shared(heap: &mut Heap, length: usize, birth: Birth) -> *mut BytesObject {
    let block = allocate(length);
    if block.0.is_null() { return ptr::null_mut(); }
    into_shell(heap, block, birth)
}

entry!(
    LithrtSharedNewFn,
    fn lithrt_shared_new(length: usize, data: *mut *mut u8) -> SharedBlockHandle {
        let block = allocate(length);
        if !block.0.is_null() {
            data.write((*block.0.cast::<SharedBlock>()).data);
        }
        block
    }
);

entry!(
    LithrtSharedAcquireFn,
    fn lithrt_shared_acquire(h: *mut lith_abi::Heap, v: Value, data: *mut *mut u8, length: *mut usize) -> SharedBlockHandle {
        // Check the original object before unwrapping. Even a full-width view is not a SAB.
        let program = heap(h).program();
        if !v.is_heap_ref() { return INVALID; }
        let Some(info) = type_info(program, value::type_of(v)) else { return INVALID };
        if crate::object::std_brand(info) != STD_BRAND_SHARED_ARRAY_BUFFER {
            return INVALID;
        }
        let Some(token) = super::bytes::buffer_token(program, v) else { return INVALID };
        if value::type_of(token) != TYPE_BYTES { return INVALID; }
        let bytes = &*token.as_ptr::<BytesObject>();
        let BytesSource::Shared(holder) = &bytes.source else { return INVALID };
        let block = &*holder.owner.cast::<SharedBlock>();
        if bytes.data != block.data || bytes.length != block.length || block.length > MAX_BYTE_LENGTH {
            return INVALID;
        }
        data.write(block.data);
        length.write(block.length);
        lithrt_shared_retain(SharedBlockHandle(holder.owner))
    }
);

entry!(
    LithrtSharedRetainFn,
    fn lithrt_shared_retain(block: SharedBlockHandle) -> SharedBlockHandle {
        Arc::increment_strong_count(block.0.cast::<SharedBlock>());
        block
    }
);
entry!(
    LithrtSharedReleaseFn,
    fn lithrt_shared_release(block: SharedBlockHandle) -> () {
        release_shared(block.0.cast_mut());
    }
);
entry!(
    LithrtBytesFromSharedFn,
    fn lithrt_bytes_from_shared(h: *mut lith_abi::Heap, block: SharedBlockHandle, birth: u32) -> ObjectPtr<BytesObject> {
        if block.0.is_null() || birth != BIRTH_REGISTER_ZCT { return ObjectPtr::null(); }
        ObjectPtr::from_header(into_shell(heap(h), lithrt_shared_retain(block), Birth::Normal).cast())
    }
);

entry!(
    LithrtBytesNewSharedFn,
    fn lithrt_bytes_new_shared(
        h: *mut lith_abi::Heap,
        length: usize,
        birth: u32,
    ) -> ObjectPtr<BytesObject> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(new_shared(heap(h), length, b).cast())
    }
);

// ---- Atomics ----------------------------------------------------------------------------------------------------

/// Element access: width 1, 2 or 4, in range, aligned to its width.
unsafe fn cell(p: *mut BytesObject, i: usize, size: u32) -> Option<*mut u8> {
    let n = size as usize;
    if !matches!(n, 1 | 2 | 4) || !super::bytes::range(p, i, n) {
        return None;
    }
    let at = (*p).data.add(i);
    (at as usize).is_multiple_of(n).then_some(at)
}

fn widen(bits: u32, size: u32, signed: bool) -> f64 {
    match (size, signed) {
        (1, true) => bits as u8 as i8 as f64,
        (1, false) => bits as u8 as f64,
        (2, true) => bits as u16 as i16 as f64,
        (2, false) => bits as u16 as f64,
        (_, true) => bits as i32 as f64,
        _ => bits as f64,
    }
}


macro_rules! rmw {
    ($atomic:ty, $int:ty, $at:expr, $op:expr, $v:expr) => {{
        let a = <$atomic>::from_ptr($at.cast());
        let v = $v as $int;
        let old = match $op {
            ATOMIC_STORE => {
                a.store(v, Ordering::SeqCst);
                v
            }
            ATOMIC_ADD => a.fetch_add(v, Ordering::SeqCst),
            ATOMIC_SUB => a.fetch_sub(v, Ordering::SeqCst),
            ATOMIC_AND => a.fetch_and(v, Ordering::SeqCst),
            ATOMIC_OR => a.fetch_or(v, Ordering::SeqCst),
            ATOMIC_XOR => a.fetch_xor(v, Ordering::SeqCst),
            _ => a.swap(v, Ordering::SeqCst),
        };
        old as u32
    }};
}

/// Sequentially consistent load of the element at byte `i`; `None` for a bad width, range or alignment.
#[inline(always)]
pub unsafe fn load(p: *mut BytesObject, i: usize, size: u32) -> Option<u32> {
    let at = cell(p, i, size)?;
    Some(match size {
        1 => AtomicU8::from_ptr(at).load(Ordering::SeqCst) as u32,
        2 => AtomicU16::from_ptr(at.cast()).load(Ordering::SeqCst) as u32,
        _ => AtomicU32::from_ptr(at.cast()).load(Ordering::SeqCst),
    })
}
/// Read-modify-write (`op`: store, add, sub, and, or, xor, exchange); returns the old bits (store: the stored bits).
#[inline(always)]
pub unsafe fn modify(p: *mut BytesObject, i: usize, size: u32, op: u32, value: i32) -> Option<u32> {
    if op > ATOMIC_EXCHANGE || !writable(p.cast()) {
        return None;
    }
    let at = cell(p, i, size)?;
    Some(match size {
        1 => rmw!(AtomicU8, u8, at, op, value),
        2 => rmw!(AtomicU16, u16, at, op, value),
        _ => rmw!(AtomicU32, u32, at, op, value),
    })
}
/// Compare-exchange; returns the old bits.
#[inline(always)]
pub unsafe fn compare_exchange(p: *mut BytesObject, i: usize, size: u32, expected: i32, replacement: i32) -> Option<u32> {
    if !writable(p.cast()) {
        return None;
    }
    let at = cell(p, i, size)?;
    macro_rules! cas {
        ($atomic:ty, $int:ty) => {{
            let a = <$atomic>::from_ptr(at.cast());
            match a.compare_exchange(expected as $int, replacement as $int, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(old) | Err(old) => old as u32,
            }
        }};
    }
    Some(match size {
        1 => cas!(AtomicU8, u8),
        2 => cas!(AtomicU16, u16),
        _ => cas!(AtomicU32, u32),
    })
}

entry!(
    inline #[allow(unused_attributes)] #[inline(always)] LithrtBytesAtomicLoadFn,
    fn lithrt_bytes_atomic_load(
        _h: *mut lith_abi::Heap,
        p: ObjectPtr<BytesObject>,
        i: usize,
        size: u32,
        signed: bool,
        out: *mut f64,
    ) -> Status {
        match load(p.0.cast(), i, size) {
            Some(bits) if !out.is_null() => {
                out.write(widen(bits, size, signed));
                STATUS_OK
            }
            _ => STATUS_INVALID_ARGUMENT,
        }
    }
);
entry!(
    inline #[allow(unused_attributes)] #[inline(always)] LithrtBytesAtomicRmwFn,
    fn lithrt_bytes_atomic_rmw(
        _h: *mut lith_abi::Heap,
        p: ObjectPtr<BytesObject>,
        i: usize,
        size: u32,
        signed: bool,
        op: u32,
        value: i32,
        out: *mut f64,
    ) -> Status {
        if out.is_null() {
            return STATUS_INVALID_ARGUMENT;
        }
        match modify(p.0.cast(), i, size, op, value) {
            Some(bits) => {
                out.write(widen(bits, size, signed));
                STATUS_OK
            }
            None => STATUS_INVALID_ARGUMENT,
        }
    }
);
entry!(
    inline #[allow(unused_attributes)] #[inline(always)] LithrtBytesAtomicCasFn,
    fn lithrt_bytes_atomic_cas(
        _h: *mut lith_abi::Heap,
        p: ObjectPtr<BytesObject>,
        i: usize,
        size: u32,
        signed: bool,
        expected: i32,
        replacement: i32,
        out: *mut f64,
    ) -> Status {
        if out.is_null() {
            return STATUS_INVALID_ARGUMENT;
        }
        match compare_exchange(p.0.cast(), i, size, expected, replacement) {
            Some(bits) => {
                out.write(widen(bits, size, signed));
                STATUS_OK
            }
            None => STATUS_INVALID_ARGUMENT,
        }
    }
);

// ---- wait / notify: one FIFO per shared block and byte offset ----
use crate::isolate::{messaging::Envelope, Reference};

const REGISTERING: u8 = 0;
const QUEUED: u8 = 1;
const NOTIFIED: u8 = 2;
const TIMED_OUT: u8 = 3;
const CANCELLED: u8 = 4;
const FINALIZED: u8 = 5;
pub const WAIT_OK: u32 = 0;
pub const WAIT_NOT_EQUAL: u32 = 1;
pub const WAIT_TIMED_OUT: u32 = 2;

type Key = (SharedBlockId, usize);
type Waiters = BTreeMap<Key, VecDeque<Arc<Waiter>>>;
static WAITERS: Mutex<Waiters> = Mutex::new(BTreeMap::new());

unsafe fn location(p: *mut BytesObject, i: usize) -> Option<(Key, *mut u32)> {
    let BytesSource::Shared(holder) = &(*p).source else { return None };
    Some(((SharedBlockId::of(holder), i), cell(p, i, 4)?.cast()))
}

enum Wake {
    Blocking(Mutex<()>, Condvar),
    Async(Arc<Reference>, PortId),
}

pub(crate) struct Waiter {
    key: Key,
    // The identity is the Arc allocation. Pin it through removal and delivery.
    _block: Arc<SharedBlock>,
    state: AtomicU8,
    wake: Wake,
}
impl Waiter {
    unsafe fn enqueue(table: &mut Waiters, p: *mut BytesObject, key: Key, wake: Wake) -> Arc<Self> {
        let BytesSource::Shared(holder) = &(*p).source else { unreachable!() };
        let owner = holder.owner.cast::<SharedBlock>();
        Arc::increment_strong_count(owner);
        let me = Arc::new(Self {
            key, _block: Arc::from_raw(owner), wake, state: AtomicU8::new(REGISTERING),
        });
        table.entry(key).or_default().push_back(me.clone());
        me.state.store(QUEUED, Ordering::Release);
        me
    }
    fn claim(&self, result: u8) -> bool {
        self.state.compare_exchange(QUEUED, result, Ordering::AcqRel, Ordering::Acquire).is_ok()
    }
    fn signal(&self, outcome: u32) {
        match &self.wake {
            Wake::Blocking(lock, cv) => {
                // Pair with the predicate check before sleeping, even though state itself is atomic.
                let _guard = lock.lock();
                cv.notify_one();
            }
            Wake::Async(owner, port) => {
                let value = Immediate::new(Value::from_f64(outcome as f64)).unwrap();
                owner.post(Envelope::immediate(*port, STATUS_OK, value));
            }
        }
    }
    pub(crate) fn interrupt(&self) {
        if self.claim(CANCELLED) {
            self.signal(WAIT_TIMED_OUT);
        }
    }
    fn unlink(&self, table: &mut Waiters) {
        if let Some(queue) = table.get_mut(&self.key) {
            if let Some(index) = queue.iter().position(|w| ptr::eq(&**w, self)) {
                queue.remove(index);
            }
            if queue.is_empty() { table.remove(&self.key); }
        }
    }
}

pub unsafe fn wait(
    p: *mut BytesObject, i: usize, expected: i32, timeout: Option<Duration>, isolate: Option<&Reference>,
) -> Option<u32> {
    let (key, at) = location(p, i)?;
    let me = {
        let mut table = WAITERS.lock();
        if AtomicU32::from_ptr(at).load(Ordering::SeqCst) != expected as u32 {
            return Some(WAIT_NOT_EQUAL);
        }
        if timeout == Some(Duration::ZERO) { return Some(WAIT_TIMED_OUT); }
        Waiter::enqueue(&mut table, p, key, Wake::Blocking(Mutex::new(()), Condvar::new()))
    };
    if let Some(r) = isolate {
        *r.blocked.lock() = Some(me.clone());
        if r.exit_requested.load(Ordering::Acquire) { me.interrupt(); }
    }
    let Wake::Blocking(lock, cv) = &me.wake else { unreachable!() };
    {
        let mut guard = lock.lock();
        let queued = |_: &mut ()| me.state.load(Ordering::Acquire) == QUEUED;
        if let Some(limit) = timeout {
            if cv.wait_while_for(&mut guard, queued, limit).timed_out() {
                me.claim(TIMED_OUT);
            }
        } else {
            cv.wait_while(&mut guard, queued);
        }
    }
    if let Some(r) = isolate {
        *r.blocked.lock() = None;
    }
    let notified = me.state.load(Ordering::Acquire) == NOTIFIED;
    if !notified { me.unlink(&mut WAITERS.lock()); }
    me.state.store(FINALIZED, Ordering::Release);
    Some(if notified { WAIT_OK } else { WAIT_TIMED_OUT })
}

/// Only successful claims count. Never take a sleeper lock or post to a mailbox under WAITERS.
pub unsafe fn notify(p: *mut BytesObject, i: usize, count: u32) -> Option<u32> {
    let (key, _) = location(p, i)?;
    let mut ready = std::vec::Vec::new();
    {
        let mut table = WAITERS.lock();
        if let Some(queue) = table.get_mut(&key) {
            while ready.len() < count as usize {
                let Some(waiter) = queue.pop_front() else { break };
                if waiter.claim(NOTIFIED) { ready.push(waiter); }
            }
            if queue.is_empty() { table.remove(&key); }
        }
    }
    for waiter in &ready { waiter.signal(WAIT_OK); }
    Some(ready.len() as u32)
}

/// Owner-local registration and unref deadlines. Only a generational port id crosses threads.
/// The ordinary ONCE port owns the callback root until delivery or isolate destruction.
#[derive(Default)]
pub(crate) struct AsyncWaiters {
    active: BTreeMap<u64, (Arc<Waiter>, Option<u64>)>,
    timers: crate::scheduler::timer::Timers<PortId>,
}

impl AsyncWaiters {
    fn insert(&mut self, port: PortId, waiter: Arc<Waiter>, deadline: Option<u64>) {
        let timer = deadline.map(|at| self.timers.arm(port, at, 0));
        self.active.insert(port.0, (waiter, timer));
    }

    pub(crate) fn deadline(&mut self) -> Option<u64> {
        self.timers.deadline()
    }

    pub(crate) fn expire(&mut self, now: u64) {
        while let Some((port, _)) = self.timers.due(now) {
            let Some((waiter, timer)) = self.active.get_mut(&port.0) else { continue };
            *timer = None;
            if waiter.claim(TIMED_OUT) {
                waiter.unlink(&mut WAITERS.lock());
                waiter.signal(WAIT_TIMED_OUT);
            }
        }
    }

    pub(crate) fn delivered(&mut self, port: PortId) {
        if let Some((waiter, timer)) = self.active.remove(&port.0) {
            if let Some(id) = timer { self.timers.disarm(id); }
            waiter.state.store(FINALIZED, Ordering::Release);
        }
    }
}

impl Drop for AsyncWaiters {
    fn drop(&mut self) {
        if self.active.is_empty() { return; }
        // One lock and one scan per affected FIFO, even for many waits at the same offset.
        let mut table = WAITERS.lock();
        let mut keys = std::collections::BTreeSet::new();
        for (waiter, _) in self.active.values() {
            if waiter.claim(CANCELLED) { keys.insert(waiter.key); }
        }
        for key in keys {
            if let Some(queue) = table.get_mut(&key) {
                queue.retain(|w| w.state.load(Ordering::Acquire) != CANCELLED);
                if queue.is_empty() { table.remove(&key); }
            }
        }
        drop(table);
        for (waiter, _) in self.active.values() {
            waiter.state.store(FINALIZED, Ordering::Release);
        }
    }
}

entry!(
    LithrtBytesAtomicWaitAsyncFn,
    fn lithrt_bytes_atomic_wait_async(
        iso: *mut lith_abi::Isolate,
        p: ObjectPtr<BytesObject>,
        i: usize,
        expected: i32,
        timeout_ms: f64,
        closure: ObjectPtr<ClosureObject>,
        out: *mut u32,
    ) -> Status {
        if out.is_null() || iso.is_null() || closure.0.is_null() { return STATUS_INVALID_ARGUMENT; }
        let Some((key, at)) = location(p.0.cast(), i) else { return STATUS_INVALID_ARGUMENT };
        let mut table = WAITERS.lock();
        if AtomicU32::from_ptr(at).load(Ordering::SeqCst) != expected as u32 {
            out.write(WAIT_NOT_EQUAL);
        } else if timeout_ms <= 0.0 {
            out.write(WAIT_TIMED_OUT);
        } else {
            let deadline = if timeout_ms.is_finite() {
                let Ok(now) = crate::platform::time::monotonic() else { return STATUS_INVALID_ARGUMENT };
                now.checked_add(((timeout_ms * 1_000_000.0) as u64).max(1))
            } else {
                None
            };
            let port = crate::isolate::scheduling::lithrt_port_open(iso, closure, PORT_ONCE);
            if port.0 == 0 { return STATUS_INVALID_ARGUMENT; }
            let owner = &mut *iso.cast::<crate::isolate::Isolate>();
            let wake = Wake::Async(owner.reference.clone(), port);
            let waiter = Waiter::enqueue(&mut table, p.0.cast(), key, wake);
            drop(table);
            owner.async_waiters.insert(port, waiter, deadline);
            out.write(WAIT_OK);
        }
        STATUS_OK
    }
);

entry!(
    LithrtBytesAtomicWaitFn,
    fn lithrt_bytes_atomic_wait(
        iso: *mut lith_abi::Isolate,
        p: ObjectPtr<BytesObject>,
        i: usize,
        expected: i32,
        timeout_ms: f64,
        out: *mut u32,
    ) -> Status {
        // std passes max(ToNumber(timeout), 0) with NaN as +∞ (ES Atomics.wait step 6).
        // A timeout too large for a Duration waits forever, as +∞ does.
        let timeout = if timeout_ms.is_nan() {
            None
        } else {
            Duration::try_from_secs_f64(timeout_ms.max(0.0) / 1000.0).ok()
        };
        if out.is_null() || !is_shared(p.0.cast()) {
            return STATUS_INVALID_ARGUMENT;
        }
        // The calling isolate is passed in: its reference is what an exit request wakes. Null = no isolate.
        let reference = iso.cast::<crate::isolate::Isolate>().as_ref().map(|iso| iso.reference.clone());
        match wait(p.0.cast(), i, expected, timeout, reference.as_deref()) {
            Some(result) => {
                out.write(result);
                STATUS_OK
            }
            None => STATUS_INVALID_ARGUMENT,
        }
    }
);
entry!(
    LithrtBytesAtomicNotifyFn,
    fn lithrt_bytes_atomic_notify(
        _h: *mut lith_abi::Heap,
        p: ObjectPtr<BytesObject>,
        i: usize,
        count: f64,
        out: *mut u32,
    ) -> Status {
        if out.is_null() {
            return STATUS_INVALID_ARGUMENT;
        }
        // Non-shared memory never has waiters (ES Atomics.notify step 6); the range check still applies.
        let count = if count.is_nan() || count <= 0.0 {
            0
        } else if count >= u32::MAX as f64 {
            u32::MAX
        } else {
            count as u32
        };
        let result = if is_shared(p.0.cast()) {
            notify(p.0.cast(), i, count)
        } else {
            cell(p.0.cast(), i, 4).map(|_| 0)
        };
        match result {
            Some(n) => {
                out.write(n);
                STATUS_OK
            }
            None => STATUS_INVALID_ARGUMENT,
        }
    }
);

#[cfg(test)]
#[path = "shared_tests.rs"]
mod tests;
