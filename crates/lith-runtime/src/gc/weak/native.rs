//! Native records of the unified weak table: a Node-API
//! finalizer (`napi_wrap`, `napi_add_finalizer`, externals) or a weak `napi_ref` observes one weak key exactly like a
//! `FinalizationRegistry` target, through the same per-object [`Record`] and the same `HF_HAS_WEAK` bit, so `prune`
//! never clears the bit under a live native record and both release paths (DRC zero count and the cycle collector's
//! `free`) reach [`on_free`].
//!
//! A record holds no managed edge (the payload is an opaque word owned by lith-core), so it never keeps anything alive and
//! stays out of the collector's snapshot. A dying target never calls native code: a finalizing record moves to the pending
//! queue that lith-core drains at its safe points (`lithrt_weak_native_take`); an observing record (a weak reference) just
//! goes dead, so `lithrt_weak_native_get` answers `VAL_HOLE` and a later `napi_reference_ref` cannot revive it.
use super::*;

#[derive(Clone, Copy, PartialEq, Eq)]
enum NativeState {
    Active(usize),
    Pending,
    Dead,
}
struct NativeRecord {
    state: NativeState,
    data: usize,
    finalize: bool,
}
pub(super) struct Natives {
    records: Addresses<NativeRecord>,
    // Dead observers can outlive their targets indefinitely. Only active records need a collection.
    pub(super) active: usize,
    pending: VecDeque<u64>,
}
impl Natives {
    pub(super) const fn new() -> Self {
        Self { records: HashMap::with_hasher(BuildHasherDefault::new()), active: 0, pending: VecDeque::new() }
    }
    #[cfg(test)]
    pub(super) fn is_empty(&self) -> bool {
        self.records.is_empty()
    }
}
const NATIVE_BYTES: usize = mem::size_of::<(usize, NativeRecord)>();

/// Registers a native record on `target`; 0 when `target` cannot be held weakly (not an object with identity).
pub(crate) unsafe fn add(heap: &mut Heap, target: Value, data: usize, finalize: bool) -> u64 {
    // Zero terminates the pending queue, but remains valid for observers.
    if (finalize && data == 0) || !is_key(target, heap.program()) {
        return 0;
    }
    let id = heap.gc.weak.id();
    ensure(heap, target).natives.insert(id);
    heap.gc.weak.natives.records.insert(id as usize, NativeRecord { state: NativeState::Active(target.0 as usize), data, finalize });
    heap.gc.weak.natives.active += 1;
    heap.gc.resize_charge(0, NATIVE_BYTES);
    id
}
/// The live target of record `id`; `VAL_HOLE` once the target died or the record is gone.
pub(crate) fn get(heap: &Heap, id: u64) -> Value {
    match heap.gc.weak.natives.records.get(&(id as usize)).map(|r| r.state) {
        Some(NativeState::Active(target)) => Value(target as u64),
        _ => VAL_HOLE,
    }
}
/// Cancels record `id` (live, dead or pending) without delivering it; false when there is no such record.
pub(crate) unsafe fn remove(heap: &mut Heap, id: u64) -> bool {
    let Some(record) = heap.gc.weak.natives.records.remove(&(id as usize)) else {
        return false;
    };
    if let NativeState::Active(target) = record.state {
        heap.gc.weak.natives.active -= 1;
        if let Some(r) = heap.gc.weak.records.get_mut(&target) {
            r.natives.remove(&id);
            prune(heap, target);
        }
    }
    // A pending id stays queued as a tombstone; take skips it. Bound the tombstones.
    let n = &mut heap.gc.weak.natives;
    if n.pending.len() > 64 {
        compact_pending(&mut n.pending, &n.records, n.records.len());
    }
    heap.gc.resize_charge(NATIVE_BYTES, 0);
    true
}
/// The payload of the oldest delivered finalizing record (removed); 0 when none is pending.
pub(crate) unsafe fn take(heap: &mut Heap) -> usize {
    while let Some(id) = heap.gc.weak.natives.pending.pop_front() {
        let n = &mut heap.gc.weak.natives;
        if n.records.get(&(id as usize)).is_some_and(|r| r.state == NativeState::Pending) {
            let record = n.records.remove(&(id as usize)).unwrap();
            heap.gc.resize_charge(NATIVE_BYTES, 0);
            return record.data;
        }
    }
    0
}
/// The target of `ids` is being freed (its [`Record`] is already removed): deliver or kill each record, in id order.
pub(super) unsafe fn on_free(heap: &mut Heap, ids: HashSet<u64>) {
    if ids.is_empty() {
        return;
    }
    let mut ids: Vec<_> = ids.into_iter().collect();
    ids.sort_unstable();
    let n = &mut heap.gc.weak.natives;
    for id in ids {
        let Some(record) = n.records.get_mut(&(id as usize)) else { continue };
        n.active -= 1;
        if record.finalize {
            record.state = NativeState::Pending;
            n.pending.push_back(id);
        } else {
            record.state = NativeState::Dead;
        }
    }
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_native_add(iso: *mut lith_abi::Isolate, target: Value, data: usize, finalize: bool) -> u64 {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    add(heap, target, data, finalize)
}
const _: LithrtWeakNativeAddFn = lithrt_weak_native_add;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_native_get(iso: *mut lith_abi::Isolate, id: u64) -> Value {
    get(&(*iso.cast::<Isolate>()).heap, id)
}
const _: LithrtWeakNativeGetFn = lithrt_weak_native_get;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_native_remove(iso: *mut lith_abi::Isolate, id: u64) -> bool {
    remove(&mut (*iso.cast::<Isolate>()).heap, id)
}
const _: LithrtWeakNativeRemoveFn = lithrt_weak_native_remove;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_native_take(iso: *mut lith_abi::Isolate) -> usize {
    take(&mut (*iso.cast::<Isolate>()).heap)
}
const _: LithrtWeakNativeTakeFn = lithrt_weak_native_take;

#[cfg(test)]
mod tests;
