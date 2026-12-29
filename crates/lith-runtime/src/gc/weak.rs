//! Per-isolate weak ownership. A table owner is its managed JS wrapper.
//! No Rust borrow or iterator crosses a call into user code.
//! Native records (Node-API finalizers and weak references) are the `native` variant: [`native`].
mod native;
use super::{
    count::{self, Birth},
    kernel::{Ephemeron, Finalizer},
    solver::{KernelError, Poll},
};
use crate::{heap::Heap, isolate::Isolate};
use core::{
    hash::{BuildHasherDefault, Hasher},
    mem,
};
use lith_abi::*;
use hashbrown::HashMap;
use std::{
    collections::{HashSet, VecDeque},
    vec::Vec,
};
/// Object addresses as keys: one multiply-shift mix (value::mix), no SipHash. The table is never iterated for an order
/// that matters (it was an ordered BTreeMap).
#[derive(Default)]
pub struct AddressHasher(u64);
impl Hasher for AddressHasher {
    fn finish(&self) -> u64 {
        crate::object::value::mix(self.0)
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.0 = (self.0 << 8) ^ u64::from(b);
        }
    }
    fn write_usize(&mut self, n: usize) {
        self.0 = n as u64;
    }
}
type Addresses<T> = HashMap<usize, T, BuildHasherDefault<AddressHasher>>;
fn compact_pending<T>(queue: &mut VecDeque<u64>, records: &Addresses<T>, live: usize) {
    if queue.len() > live.saturating_mul(2) {
        queue.retain(|id| records.contains_key(&(*id as usize)));
    }
}
#[derive(Default)]
struct NativeWeakTable {
    owner: u64,
    map: Addresses<Value>,
}
#[derive(Default)]
struct Record {
    // First caught throw, with no managed edge. Released with the key by on_free.
    throw_pcs: Box<[usize]>,
    table: Option<u64>,
    memberships: HashSet<u64>,
    cell: Option<Value>,
    targets: HashSet<u64>,
    registrations: HashSet<u64>,
    tokens: Addresses<HashSet<u64>>,
    natives: HashSet<u64>,
}
#[derive(Clone, Copy)]
enum State {
    Active(usize),
    Pending,
}
struct FinRecord {
    reg: usize,
    state: State,
    held: Value,
    token: Option<usize>,
}
#[repr(C)]
struct Cell {
    header: ObjectHeader,
    id: u64,
}
const _: () = assert!(mem::size_of::<Cell>() == 16);
pub struct WeakState {
    records: Addresses<Record>,
    tables: Addresses<NativeWeakTable>,
    cells: Addresses<Value>,
    kept: Addresses<Value>,
    finalizers: Addresses<FinRecord>,
    pending: VecDeque<u64>,
    pending_count: usize,
    natives: native::Natives,
    next: u64,
}
impl WeakState {
    pub const fn new() -> Self {
        Self {
            records: HashMap::with_hasher(BuildHasherDefault::new()),
            tables: HashMap::with_hasher(BuildHasherDefault::new()),
            cells: HashMap::with_hasher(BuildHasherDefault::new()),
            kept: HashMap::with_hasher(BuildHasherDefault::new()),
            finalizers: HashMap::with_hasher(BuildHasherDefault::new()),
            pending: VecDeque::new(),
            pending_count: 0,
            natives: native::Natives::new(),
            next: 0,
        }
    }
    fn id(&mut self) -> u64 {
        self.next = self.next.checked_add(1).expect("weak ID exhausted");
        self.next
    }
    #[cfg(test)]
    pub(super) fn empty(&self) -> bool {
        self.records.is_empty() && self.tables.is_empty() && !self.observable() && self.natives.is_empty()
    }
    pub(crate) fn pending_count(&self) -> usize {
        self.pending_count
    }
    pub fn pending(&self) -> bool {
        self.pending_count != 0
    }
    // A live native observer can see the same collection as a WeakRef or a finalizer.
    pub fn observable(&self) -> bool {
        !self.finalizers.is_empty() || !self.cells.is_empty() || !self.kept.is_empty() || self.natives.active != 0
    }
}
impl Default for WeakState {
    fn default() -> Self {
        Self::new()
    }
}
unsafe fn ensure(heap: &mut Heap, target: Value) -> &mut Record {
    let h = target.0 as *mut ObjectHeader;
    // Static closures may be legitimate weak keys. They never die and may be RO.
    if (*h).type_and_flags & HF_STATIC == 0 {
        (*h).type_and_flags |= HF_HAS_WEAK;
    } else if heap.gc.flags & super::debug::VERIFY != 0 && (*h).ref_count == super::debug::STACK_SENTINEL {
        // A stack object dies with its frame; it must never become a weak key.
        panic!("lith: gc verify: stack object used as a weak key");
    }
    heap.gc.weak.records.entry(target.0 as usize).or_default()
}
/// CanBeHeldWeakly for WeakMap / WeakSet / WeakRef / FinalizationRegistry (std throws
/// `TypeError` when this is false). A heap block is a key only if it is a JS object with
/// identity: strings, `BigInt` (`TYPE_BIGINT`) and lossless 64-bit boxes
/// (`TYPE_BOXED_I64` = `TYPE_CAPTURED_SCALAR`) compare by value, so a fresh box of
/// the same value would miss the entry (C28 ①); array storage and closure capture cells
/// (`TYPE_CAPTURED_VALUE`) are internal blocks no JS value ever designates.
pub unsafe fn is_key(value: Value, program: *const ProgramInfo) -> bool {
    if !value.is_heap_ref() {
        return false;
    }
    let id = (*(value.0 as *const ObjectHeader)).type_id();
    if matches!(
        id,
        TYPE_NONE
            | TYPE_ASCII_STRING
            | TYPE_UTF16_STRING
            | TYPE_UTF8_STRING
            | TYPE_ARRAY_STORAGE
            | TYPE_BIGINT
            | TYPE_BOXED_I32
            | TYPE_CAPTURED_SCALAR
            | TYPE_CAPTURED_VALUE
    ) {
        return false;
    }
    // Native functions (lithrt_native_function_new, e.g. Node-API's) carry a fixed id above every program's range.
    id == TYPE_NATIVE_FUNCTION || !(id.0 >= TYPE_FIRST_GENERATED.0 && !program.is_null() && id.0 >= (*program).type_count)
}
pub(crate) unsafe fn remember_throw(heap: &mut Heap, value: Value, pcs: &[usize]) {
    if pcs.is_empty() || !is_key(value, heap.program()) {
        return;
    }
    let record = ensure(heap, value);
    if record.throw_pcs.is_empty() {
        record.throw_pcs = pcs.into();
        heap.gc.resize_charge(0, mem::size_of_val(pcs));
    }
}

pub(crate) fn throw_pcs(heap: &Heap, value: Value) -> Option<&[usize]> {
    if !value.is_heap_ref() {
        return None;
    }
    let pcs = heap.gc.weak.records.get(&(value.0 as usize))?.throw_pcs.as_ref();
    (!pcs.is_empty()).then_some(pcs)
}

// Empty metadata is removed even if a singleton key outlives every table.
unsafe fn prune(heap: &mut Heap, addr: usize) {
    let Some(r) = heap.gc.weak.records.get(&addr) else {
        return;
    };
    if r.throw_pcs.is_empty()
        && r.table.is_none()
        && r.memberships.is_empty()
        && r.cell.is_none()
        && r.targets.is_empty()
        && r.registrations.is_empty()
        && r.tokens.is_empty()
        && r.natives.is_empty()
    {
        heap.gc.weak.records.remove(&addr);
        let p = addr as *mut ObjectHeader;
        if (*p).type_and_flags & HF_STATIC == 0 {
            (*p).type_and_flags &= !HF_HAS_WEAK;
        }
    }
}
fn table_id(w: &WeakState, owner: Value) -> Option<u64> {
    if owner == VAL_UNDEFINED {
        Some(0)
    } else {
        w.records.get(&(owner.0 as usize))?.table
    }
}
pub(super) fn lookup(heap: &Heap, owner: Value, key: Value) -> Option<Value> {
    let w = &heap.gc.weak;
    w.tables
        .get(&(table_id(w, owner)? as usize))?
        .map
        .get(&(key.0 as usize))
        .copied()
}
const ENTRY_BYTES: usize = mem::size_of::<(usize, Value, u64)>();
pub(super) unsafe fn put(heap: &mut Heap, owner: Value, key: Value, value: Value) -> Status {
    if !is_key(key, heap.program()) || (owner != VAL_UNDEFINED && !is_key(owner, heap.program())) {
        return STATUS_INVALID_ARGUMENT;
    }
    let id = table_id(&heap.gc.weak, owner).unwrap_or_else(|| {
        let id = heap.gc.weak.id();
        ensure(heap, owner).table = Some(id);
        id
    });
    count::retain(value);
    let t = heap
        .gc
        .weak
        .tables
        .entry(id as usize)
        .or_insert_with(|| NativeWeakTable {
            owner: owner.0,
            ..Default::default()
        });
    if let Some(old) = t.map.insert(key.0 as usize, value) {
        count::release(heap, old);
    } else {
        ensure(heap, key).memberships.insert(id);
        heap.gc.resize_charge(0, ENTRY_BYTES);
    }
    STATUS_OK
}
unsafe fn remove(heap: &mut Heap, id: u64, key: usize, release: bool) -> bool {
    let Some(t) = heap.gc.weak.tables.get_mut(&(id as usize)) else {
        return false;
    };
    let Some(old) = t.map.remove(&key) else {
        return false;
    };
    if t.map.is_empty() {
        let owner = t.owner as usize;
        heap.gc.weak.tables.remove(&(id as usize));
        if let Some(r) = heap.gc.weak.records.get_mut(&owner) {
            r.table = None;
            prune(heap, owner);
        }
    }
    if let Some(r) = heap.gc.weak.records.get_mut(&key) {
        r.memberships.remove(&id);
        prune(heap, key);
    }
    heap.gc.resize_charge(ENTRY_BYTES, 0);
    if release {
        count::release(heap, old);
    }
    true
}

pub unsafe fn cell(heap: &mut Heap, target: Value, birth: Birth) -> Value {
    if !is_key(target, heap.program()) {
        return VAL_UNDEFINED;
    }
    if let Some(c) = heap
        .gc
        .weak
        .records
        .get(&(target.0 as usize))
        .and_then(|r| r.cell)
    {
        return c;
    }
    count::retain(target);
    let p = heap
        .allocate(TYPE_CAPTURED_SCALAR, mem::size_of::<Cell>(), birth)
        .cast::<Cell>();
    count::release(heap, target);
    if p.is_null() {
        return VAL_UNDEFINED;
    }
    let id = heap.gc.weak.id();
    (*p).id = id;
    (*p).header.type_and_flags |= HF_HAS_WEAK;
    heap.gc.weak.cells.insert(id as usize, target);
    let handle = Value(p as u64);
    ensure(heap, target).cell = Some(handle);
    heap.gc.resize_charge(0, ENTRY_BYTES);
    handle
}
pub unsafe fn peek(heap: &Heap, cell: Value) -> Value {
    if !cell.is_heap_ref() {
        return VAL_UNDEFINED;
    }
    let id = (*(cell.0 as *const Cell)).id;
    heap.gc
        .weak
        .cells
        .get(&(id as usize))
        .copied()
        .unwrap_or(VAL_UNDEFINED)
}
pub unsafe fn deref(heap: &mut Heap, cell: Value) -> Value {
    let target = peek(heap, cell);
    if target != VAL_UNDEFINED && heap.gc.weak.kept.insert(target.0 as usize, target).is_none() {
        count::retain(target);
    }
    target
}
pub unsafe fn clear_kept(heap: &mut Heap) {
    let mut kept = mem::take(&mut heap.gc.weak.kept);
    for (_, target) in kept.drain() {
        count::release(heap, target);
    }
    heap.gc.weak.kept = kept;
}
const FIN_BYTES: usize = mem::size_of::<FinRecord>();
pub(crate) unsafe fn register(
    heap: &mut Heap,
    reg: Value,
    target: Value,
    held: Value,
    token: Value,
) -> Status {
    if !is_key(target, heap.program())
        || (reg != VAL_UNDEFINED && !is_key(reg, heap.program()))
        || (token != VAL_UNDEFINED && !is_key(token, heap.program()))
        || target == held
    {
        return STATUS_INVALID_ARGUMENT;
    }
    let id = heap.gc.weak.id();
    let owner = reg.0 as usize;
    let token = (token != VAL_UNDEFINED).then_some(token.0 as usize);
    if let Some(t) = token {
        ensure(heap, Value(t as u64))
            .tokens
            .entry(owner)
            .or_default()
            .insert(id);
    }
    if reg != VAL_UNDEFINED {
        ensure(heap, reg).registrations.insert(id);
    }
    ensure(heap, target).targets.insert(id);
    count::retain(held);
    heap.gc.weak.finalizers.insert(
        id as usize,
        FinRecord {
            reg: owner,
            state: State::Active(target.0 as usize),
            held,
            token,
        },
    );
    heap.gc.resize_charge(0, FIN_BYTES);
    STATUS_OK
}
unsafe fn unlink_target(heap: &mut Heap, target: usize, id: u64) {
    if let Some(r) = heap.gc.weak.records.get_mut(&target) {
        r.targets.remove(&id);
        prune(heap, target);
    }
}
unsafe fn fire(heap: &mut Heap, id: u64) {
    let Some(f) = heap.gc.weak.finalizers.get_mut(&(id as usize)) else {
        return;
    };
    let State::Active(t) = f.state else { return };
    f.state = State::Pending;
    unlink_target(heap, t, id);
    heap.gc.weak.pending.push_back(id);
    heap.gc.weak.pending_count += 1;
}
// Cancellation and delivery both consume ownership. Full already reconciled counts.
unsafe fn finish(heap: &mut Heap, id: u64, release: bool) -> Value {
    let f = heap.gc.weak.finalizers.remove(&(id as usize)).unwrap();
    match f.state {
        State::Active(t) => unlink_target(heap, t, id),
        State::Pending => heap.gc.weak.pending_count -= 1,
    }
    if let Some(r) = heap.gc.weak.records.get_mut(&f.reg) {
        r.registrations.remove(&id);
        prune(heap, f.reg);
    }
    if let Some(t) = f.token {
        if let Some(r) = heap.gc.weak.records.get_mut(&t) {
            if let Some(ids) = r.tokens.get_mut(&f.reg) {
                ids.remove(&id);
                if ids.is_empty() {
                    r.tokens.remove(&f.reg);
                }
            }
            prune(heap, t);
        }
    }
    // Bound tombstones when a batch is cancelled before the next delivery.
    let w = &mut heap.gc.weak;
    compact_pending(&mut w.pending, &w.finalizers, w.pending_count);
    heap.gc.resize_charge(FIN_BYTES, 0);
    if release {
        count::release(heap, f.held);
    }
    f.held
}
pub(super) unsafe fn unregister(heap: &mut Heap, reg: Value, token: Value) -> bool {
    let t = token.0 as usize;
    let Some(ids) = heap
        .gc
        .weak
        .records
        .get_mut(&t)
        .and_then(|r| r.tokens.remove(&(reg.0 as usize)))
    else {
        return false;
    };
    for id in ids {
        finish(heap, id, true);
    }
    prune(heap, t);
    true
}
fn next(w: &mut WeakState) -> Option<u64> {
    while let Some(&id) = w.pending.front() {
        if w.finalizers.contains_key(&(id as usize)) {
            return Some(id);
        }
        w.pending.pop_front();
    }
    None
}
pub unsafe fn fin_take(heap: &mut Heap) -> Value {
    let Some(id) = next(&mut heap.gc.weak) else {
        return VAL_UNDEFINED;
    };
    heap.gc.weak.pending.pop_front();
    // Delivering: ownership moves to the caller's uncounted stack. The record
    // is already unlinked when cleanup can reenter or throw.
    finish(heap, id, true)
}
pub unsafe fn on_free(heap: &mut Heap, p: *mut ObjectHeader) {
    if (*p).type_id() == TYPE_CAPTURED_SCALAR {
        let id = (*p.cast::<Cell>()).id;
        if let Some(target) = heap.gc.weak.cells.remove(&(id as usize)) {
            let key = target.0 as usize;
            heap.gc.weak.records.get_mut(&key).unwrap().cell = None;
            heap.gc.resize_charge(ENTRY_BYTES, 0);
            prune(heap, key);
        }
        return;
    }
    let addr = p as usize;
    let Some(r) = heap.gc.weak.records.remove(&addr) else {
        return;
    };
    heap.gc.resize_charge(mem::size_of_val(&*r.throw_pcs), 0);
    if let Some(c) = r.cell {
        let cell = c.0 as *mut Cell;
        heap.gc.weak.cells.remove(&((*cell).id as usize));
        (*cell).header.type_and_flags &= !HF_HAS_WEAK;
        heap.gc.resize_charge(ENTRY_BYTES, 0);
    }
    if let Some(id) = r.table {
        if let Some(t) = heap.gc.weak.tables.remove(&(id as usize)) {
            for (key, value) in t.map {
                if let Some(reverse) = heap.gc.weak.records.get_mut(&key) {
                    reverse.memberships.remove(&id);
                    prune(heap, key);
                }
                heap.gc.resize_charge(ENTRY_BYTES, 0);
                count::release(heap, value);
            }
        }
    }
    for id in r.memberships {
        remove(heap, id, addr, true);
    }
    for id in r.registrations {
        finish(heap, id, true);
    }
    for ids in r.tokens.into_values() {
        for id in ids {
            if let Some(f) = heap.gc.weak.finalizers.get_mut(&(id as usize)) {
                f.token = None;
            }
        }
    }
    let mut targets: Vec<_> = r.targets.into_iter().collect();
    targets.sort_unstable();
    for id in targets {
        fire(heap, id);
    }
    native::on_free(heap, r.natives);
}

#[derive(Default)]
pub(super) struct Snapshot {
    pub entries: Vec<Ephemeron>,
    keys: Vec<(u64, usize)>,
    pub finalizers: Vec<Finalizer>,
    ids: Vec<(usize, u64)>,
}
impl Snapshot {
    pub fn freeze(&mut self, w: &WeakState, resolve: impl Fn(Value) -> u32, poll: &mut Poll<'_>) -> Result<(), KernelError> {
        self.entries.clear();
        self.keys.clear();
        self.finalizers.clear();
        self.ids.clear();
        for (&id, t) in &w.tables {
            for (&k, &v) in &t.map {
                poll.tick()?;
                self.keys.push((id as u64, k));
                self.entries.push(Ephemeron {
                    table: resolve(Value(t.owner)),
                    key: resolve(Value(k as u64)),
                    value: resolve(v),
                });
            }
        }
        for (&id, f) in &w.finalizers {
            poll.tick()?;
            let target = match f.state {
                State::Active(t) => t,
                State::Pending => 0,
            };
            self.ids.push((target, id as u64));
            self.finalizers.push(Finalizer {
                registry: resolve(Value(f.reg as u64)),
                target: resolve(Value(target as u64)),
                held: resolve(f.held),
                pending: target == 0,
            });
        }
        Ok(())
    }
    pub unsafe fn commit(&self, heap: &mut Heap, removed: &[u32], cancelled: &[u32], fired: &mut [u32]) {
        heap.gc.weak.pending.reserve(fired.len());
        fired.sort_unstable_by_key(|&i| self.ids[i as usize]);
        for &i in removed {
            let (id, key) = self.keys[i as usize];
            assert!(remove(heap, id, key, false));
        }
        for &i in cancelled {
            finish(heap, self.ids[i as usize].1, false);
        }
        for &i in fired.iter() {
            fire(heap, self.ids[i as usize].1);
        }
    }
}
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_is_key(iso: *mut lith_abi::Isolate, value: Value) -> bool {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    is_key(value, heap.program())
}
const _: LithrtWeakIsKeyFn = lithrt_weak_is_key;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_get(iso: *mut lith_abi::Isolate, owner: Value, key: Value) -> Value {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    lookup(heap, owner, key).unwrap_or(VAL_UNDEFINED)
}
const _: LithrtWeakGetFn = lithrt_weak_get;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_has(iso: *mut lith_abi::Isolate, owner: Value, key: Value) -> bool {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    lookup(heap, owner, key).is_some()
}
const _: LithrtWeakHasFn = lithrt_weak_has;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_put(
    iso: *mut lith_abi::Isolate,
    owner: Value,
    key: Value,
    value: Value,
) -> Status {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    put(heap, owner, key, value)
}
const _: LithrtWeakPutFn = lithrt_weak_put;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_delete(iso: *mut lith_abi::Isolate, owner: Value, key: Value) -> bool {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    table_id(&heap.gc.weak, owner).is_some_and(|id| remove(heap, id, key.0 as usize, true))
}
const _: LithrtWeakDeleteFn = lithrt_weak_delete;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_cell(iso: *mut lith_abi::Isolate, object: Value, birth: u32) -> Value {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    let Some(policy) = Birth::from_raw(birth) else {
        return VAL_UNDEFINED;
    };
    cell(heap, object, policy)
}
const _: LithrtWeakCellFn = lithrt_weak_cell;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_deref(iso: *mut lith_abi::Isolate, cell: Value) -> Value {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    deref(heap, cell)
}
const _: LithrtWeakDerefFn = lithrt_weak_deref;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_clear_kept(iso: *mut lith_abi::Isolate) {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    clear_kept(heap)
}
const _: LithrtWeakClearKeptFn = lithrt_weak_clear_kept;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_fin_add(
    iso: *mut lith_abi::Isolate,
    registry: Value,
    target: Value,
    held: Value,
    token: Value,
) -> Status {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    register(heap, registry, target, held, token)
}
const _: LithrtWeakFinAddFn = lithrt_weak_fin_add;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_fin_remove(
    iso: *mut lith_abi::Isolate,
    registry: Value,
    token: Value,
) -> bool {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    unregister(heap, registry, token)
}
const _: LithrtWeakFinRemoveFn = lithrt_weak_fin_remove;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_fin_registry(iso: *mut lith_abi::Isolate) -> Value {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    let w = &mut heap.gc.weak;
    next(w)
        .map(|id| Value(w.finalizers[&(id as usize)].reg as u64))
        // Undefined denotes an ownerless registration. Null cannot be a registry.
        .unwrap_or(VAL_NULL)
}
const _: LithrtWeakFinRegistryFn = lithrt_weak_fin_registry;
#[no_mangle]
pub unsafe extern "C" fn lithrt_weak_fin_take(iso: *mut lith_abi::Isolate) -> Value {
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    fin_take(heap)
}
const _: LithrtWeakFinTakeFn = lithrt_weak_fin_take;

#[cfg(feature = "inspect")]
impl WeakState {
    /// Ownership outside Trace::trace. The final boolean says whether the edge
    /// contributes to the target's reference count. In particular it is false
    /// for weak keys, targets and unregister tokens, true for held values.
    pub(crate) fn inspect_edges(&self, mut edge: impl FnMut(Value, Value, &'static str, bool)) {
        for (&target, record) in &self.records {
            if let Some(cell) = record.cell {
                edge(cell, Value(target as u64), "target", false);
            }
        }
        for table in self.tables.values() {
            for (&key, &value) in &table.map {
                edge(Value(table.owner), Value(key as u64), "key", false);
                // A surviving ephemeron's value is conditional on the live key.
                // Do not draw an unconditional retaining path from the table.
                edge(Value(key as u64), value, "ephemeron value", true);
            }
        }
        for record in self.finalizers.values() {
            let registry = Value(record.reg as u64);
            if let State::Active(target) = record.state {
                edge(registry, Value(target as u64), "target", false);
            }
            if let Some(token) = record.token {
                edge(registry, Value(token as u64), "token", false);
            }
            edge(registry, record.held, "held value", true);
        }
    }
}
