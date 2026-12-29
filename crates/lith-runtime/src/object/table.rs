//! Ordered Map/Set/Record: dense insertion-ordered entries (a deleted one keeps its place with the key VAL_HOLE),
//! and a hashbrown index only above SMALL_TABLE. Iterators keep a physical index
//! plus a monotonic insertion position, so compaction never invalidates them.
use super::*;
use std::alloc::{alloc_zeroed, dealloc};
use core::{alloc::Layout, slice};
use hashbrown::HashTable;

/// `TableObject.index` holds this (lith-abi's `TableIndex` is only its storage: nothing outside this crate reads it,
/// and the inlinable bodies come from the same compile, so hashbrown's own layout and group width never cross a
/// boundary). Global allocator: lithalloc_* in the product, std's in tests.
type Index = HashTable<u32>;
const _: () = assert!(
    mem::size_of::<Index>() <= mem::size_of::<TableIndex>()
        && mem::align_of::<Index>() <= mem::align_of::<TableIndex>()
);
#[inline(always)]
pub(crate) unsafe fn index<'a>(p: *mut TableObject) -> &'a mut Index {
    &mut *ptr::addr_of_mut!((*p).index).cast::<Index>()
}
/// Writes an empty, unallocated index (the storage may hold anything, e.g. a zeroed or copied allocation).
#[inline]
pub(crate) unsafe fn init_index(p: *mut TableObject) {
    ptr::addr_of_mut!((*p).index).cast::<Index>().write(Index::new());
}
/// Frees the index; `init_index` must run before the next use.
#[inline]
unsafe fn drop_index(p: *mut TableObject) {
    ptr::drop_in_place(ptr::addr_of_mut!((*p).index).cast::<Index>());
}

// Measured at 1/2/4/8 entries.
pub const SMALL_TABLE: u32 = 2;
pub unsafe fn new(heap: &mut Heap, kind: TypeId, birth: Birth) -> *mut TableObject {
    if !matches!(kind, TYPE_MAP | TYPE_SET | TYPE_RECORD) {
        return ptr::null_mut();
    }
    let p = heap
        .allocate(kind, mem::size_of::<TableObject>(), birth)
        .cast::<TableObject>();
    if p.is_null() {
        return p;
    }
    // The index is a Rust value; a zeroed allocation is not a valid empty HashTable.
    init_index(p);
    (*p).seed = value::mix(p as u64);
    p
}

/// A lookup key. Stored keys are normalized SameValueZero representatives (+0 for
/// both zeros, the canonical NaN), so inline probes compare bits before checking scalar boxes. Each probe's
/// hash equals value::hash of the stored key it matches (rebuild uses the latter).
trait Probe: Copy {
    fn key(self) -> Value;
    unsafe fn hash(self, seed: u64) -> u64;
    unsafe fn matches(self, stored: Value) -> bool;
}
#[derive(Clone, Copy)]
struct NumberKey(Value);
impl NumberKey {
    #[inline(always)]
    fn new(n: f64) -> Self {
        Self(Value::from_f64(if n == 0.0 { 0.0 } else { n }))
    }
}
impl Probe for NumberKey {
    #[inline(always)]
    fn key(self) -> Value {
        self.0
    }
    #[inline(always)]
    unsafe fn hash(self, seed: u64) -> u64 {
        value::hash_number(self.0.as_f64(), seed)
    }
    #[inline(always)]
    unsafe fn matches(self, stored: Value) -> bool {
        stored == self.0 || stored.is_heap_ref() && value::equals(self.0, stored, true)
    }
}
#[derive(Clone, Copy)]
struct StringKey(Value);
impl Probe for StringKey {
    #[inline(always)]
    fn key(self) -> Value {
        self.0
    }
    #[inline(always)]
    unsafe fn hash(self, seed: u64) -> u64 {
        value::hash_string(self.0.as_ptr(), seed)
    }
    #[inline(always)]
    unsafe fn matches(self, stored: Value) -> bool {
        stored == self.0 || value::is_string(stored) && string::equals(stored.as_ptr(), self.0.as_ptr())
    }
}
#[derive(Clone, Copy)]
struct AnyKey(Value);
impl Probe for AnyKey {
    #[inline(always)]
    fn key(self) -> Value {
        self.0
    }
    #[inline(always)]
    unsafe fn hash(self, seed: u64) -> u64 {
        value::hash(self.0, seed)
    }
    #[inline(always)]
    unsafe fn matches(self, stored: Value) -> bool {
        value::equals(stored, self.0, true)
    }
}
/// Picks the probe for a boxed key: number, string, then everything else.
macro_rules! with_probe {
    ($key:expr, |$k:ident| $body:expr) => {{
        let key: Value = $key;
        if key.is_number() {
            let $k = NumberKey::new(key.as_f64());
            $body
        } else if value::is_string(key) {
            let $k = StringKey(key);
            $body
        } else {
            let $k = AnyKey(key);
            $body
        }
    }};
}
#[inline(always)]
unsafe fn valid_probe<P: Probe>(p: *mut TableObject, k: P) -> bool {
    k.key() != VAL_HOLE && ((*p).header.type_id() != TYPE_RECORD || value::is_string(k.key()))
}
/// Entry `i` (below `length`) is live: deleted entries keep their place (and position) with the key VAL_HOLE until compaction.
#[inline(always)]
pub(crate) unsafe fn live(p: *const TableObject, i: u32) -> bool {
    (*(*p).entries.add(i as usize)).key != VAL_HOLE
}
/// The entry index of `k`, and its hash when the table is indexed (computed once).
#[inline(always)]
unsafe fn locate<P: Probe>(p: *mut TableObject, k: P) -> (Option<u32>, Option<u64>) {
    let entries = (*p).entries;
    if index(p).is_empty() {
        for i in 0..(*p).length {
            if live(p, i) && k.matches((*entries.add(i as usize)).key) {
                return (Some(i), None);
            }
        }
        (None, None)
    } else {
        let h = k.hash((*p).seed);
        let i = index(p).find(h, |i| k.matches((*entries.add(*i as usize)).key));
        (i.copied(), Some(h))
    }
}
#[inline(always)]
unsafe fn find_probe<P: Probe>(p: *mut TableObject, k: P) -> Option<u32> {
    if !valid_probe(p, k) {
        return None;
    }
    locate(p, k).0
}
#[inline]
pub unsafe fn find(p: *mut TableObject, key: Value) -> Option<u32> {
    with_probe!(key, |k| find_probe(p, k))
}
/// Extension tables have string keys by construction. The caller supplies
/// a non-null StringHeader, so neither boxed dispatch nor validation is needed.
#[inline]
pub(super) unsafe fn find_string(p: *mut TableObject, key: ObjectPtr<StringHeader>) -> Option<u32> {
    debug_assert!(value::is_string(key.value()));
    locate(p, StringKey::from_abi(key)).0
}
fn storage_layout(cap: u32) -> Option<(Layout, usize)> {
    let entries = Layout::array::<TableEntry>(cap as usize).ok()?;
    entries.extend(Layout::array::<u64>(cap as usize).ok()?).ok()
}
unsafe fn free(p: *mut TableEntry, cap: u32) {
    if cap != 0 {
        dealloc(p.cast(), storage_layout(cap).unwrap().0);
    }
}
// Entries a rebuild or compaction touched, so tests bound the amortized rehash work by counts, not time.
#[cfg(test)]
std::thread_local! { pub(crate) static REHASH_WORK: core::cell::Cell<usize> = const { core::cell::Cell::new(0) }; }
#[inline(always)]
fn note_rehash(_entries: u32) {
    #[cfg(test)]
    REHASH_WORK.with(|w| w.set(w.get() + _entries as usize));
}
/// Re-derives the hash index from the live entries (after compaction, or once a structured clone remapped the keys:
/// an identity key hashes by its address, detached/clone.rs).
pub(crate) unsafe fn rebuild(p: *mut TableObject) -> Result<(), Status> {
    note_rehash((*p).length);
    index(p).clear();
    if (*p).size <= SMALL_TABLE {
        return Ok(());
    }
    let entries = (*p).entries;
    let seed = (*p).seed;
    index(p)
        .try_reserve((*p).size as usize, |i| {
            value::hash((*entries.add(*i as usize)).key, seed)
        })
        .map_err(|_| STATUS_OUT_OF_MEMORY)?;
    for i in 0..(*p).length {
        if live(p, i) {
            index(p).insert_unique(
                value::hash((*entries.add(i as usize)).key, seed),
                i,
                |j| value::hash((*entries.add(*j as usize)).key, seed),
            );
        }
    }
    Ok(())
}
/// Stable compaction preserves the ordinal associated with each live entry.
pub unsafe fn compact(p: *mut TableObject) -> Result<(), Status> {
    if (*p).tombstone_count == 0 {
        return Ok(());
    }
    note_rehash((*p).length);
    let mut j = 0;
    for i in 0..(*p).length {
        if live(p, i) {
            (*p).entries
                .add(j)
                .write((*p).entries.add(i as usize).read());
            (*p).positions
                .add(j)
                .write((*p).positions.add(i as usize).read());
            j += 1;
        }
    }
    (*p).length = j as u32;
    (*p).tombstone_count = 0;
    (*p).generation = (*p).generation.wrapping_add(1);
    rebuild(p)
}
unsafe fn reserve(p: *mut TableObject, n: u32) -> Result<(), Status> {
    if n <= (*p).capacity {
        return Ok(());
    }
    let cap = (*p).capacity.max(4).checked_mul(2).unwrap_or(n).max(n);
    resize(p, cap)
}
/// The entries pointer owns one block. Positions is an aligned interior pointer.
/// Commit both only after allocation succeeds, including during clone.
pub(crate) unsafe fn resize(p: *mut TableObject, cap: u32) -> Result<(), Status> {
    debug_assert!(cap >= (*p).length);
    let (layout, offset) = storage_layout(cap).ok_or(STATUS_OUT_OF_MEMORY)?;
    if layout.size() == 0 {
        return Err(STATUS_OUT_OF_MEMORY);
    }
    let block = alloc_zeroed(layout);
    if block.is_null() {
        return Err(STATUS_OUT_OF_MEMORY);
    }
    let entries = block.cast::<TableEntry>();
    let positions = block.add(offset).cast::<u64>();
    if (*p).length != 0 {
        ptr::copy_nonoverlapping((*p).entries, entries, (*p).length as usize);
        ptr::copy_nonoverlapping((*p).positions, positions, (*p).length as usize);
    }
    free((*p).entries, (*p).capacity);
    (*p).entries = entries;
    (*p).positions = positions;
    (*p).capacity = cap;
    Ok(())
}
#[inline(always)]
pub(crate) unsafe fn buffer_bytes(p: *mut TableObject) -> usize {
    (*p).capacity as usize * (mem::size_of::<TableEntry>() + mem::size_of::<u64>()) + index(p).allocation_size()
}
#[inline(always)]
unsafe fn set_probe<P: Probe>(heap: &mut Heap, p: *mut TableObject, k: P, v: Value) -> Status {
    put(heap, p, k, v, None)
}
/// A nonempty result slot selects get-or-insert. Keep one probe even on a miss.
#[inline(always)]
unsafe fn put<P: Probe>(heap: &mut Heap, p: *mut TableObject, k: P, v: Value, result: Option<*mut Value>) -> Status {
    let before = buffer_bytes(p);
    let status = insert_probe(heap, p, k, v, result);
    let after = buffer_bytes(p);
    if before != after {
        heap.gc.resize_charge(before, after);
    }
    status
}
#[inline(always)]
unsafe fn insert_probe<P: Probe>(heap: &mut Heap, p: *mut TableObject, k: P, mut v: Value, result: Option<*mut Value>) -> Status {
    if !writable(p.cast()) || !valid_probe(p, k) {
        return STATUS_INVALID_ARGUMENT;
    }
    let key = k.key();
    if (*p).header.type_id() == TYPE_SET {
        v = key;
    }
    let (found, hashed) = locate(p, k);
    if let Some(i) = found {
        if let Some(out) = result {
            out.write((*(*p).entries.add(i as usize)).value);
            return STATUS_OK;
        }
        replace(
            heap,
            ptr::addr_of_mut!((*(*p).entries.add(i as usize)).value),
            v,
        );
        return STATUS_OK;
    }
    if (*p).next_position == u64::MAX || (*p).size == u32::MAX {
        return STATUS_OVERFLOW;
    }
    // Compact in place only when it pays for itself: more tombstones than live entries, or a full array at least a
    // quarter dead. A full array with fewer tombstones doubles instead, so a steady delete-one-insert-one window (LRU)
    // no longer compacts and rehashes the whole table on every insert: each compaction removes >= capacity / 4
    // tombstones, all created by deletes since the previous one (amortized O(1) per operation).
    if (*p).tombstone_count > (*p).size
        || ((*p).length == (*p).capacity && (*p).tombstone_count > 0 && (*p).tombstone_count as u64 * 4 >= (*p).capacity as u64)
    {
        if let Err(e) = compact(p) {
            return e;
        }
    }
    let Some(n) = (*p).length.checked_add(1) else {
        return STATUS_OVERFLOW;
    };
    if let Err(e) = reserve(p, n) {
        return e;
    }
    // Reserve index before publishing the new entry; failures do not retain input.
    let entries = (*p).entries;
    let seed = (*p).seed;
    let indexed = !index(p).is_empty() || (*p).size + 1 > SMALL_TABLE;
    let mut h = 0;
    if indexed {
        // The seed is fixed per table: the probe's hash survives compaction.
        h = match hashed {
            Some(h) => h,
            None => k.hash(seed),
        };
        let fresh = index(p).is_empty();
        if (fresh || index(p).len() == index(p).capacity())
            && index(p)
                .try_reserve(if fresh { (*p).size as usize + 1 } else { 1 }, |i| {
                    value::hash((*entries.add(*i as usize)).key, seed)
                })
                .is_err()
        {
            return STATUS_OUT_OF_MEMORY;
        }
        if fresh {
            note_rehash((*p).length);
            for i in 0..(*p).length {
                if live(p, i) {
                    index(p).insert_unique(
                        value::hash((*entries.add(i as usize)).key, seed),
                        i,
                        |j| value::hash((*entries.add(*j as usize)).key, seed),
                    );
                }
            }
        }
    }
    let i = (*p).length;
    count::retain(key);
    count::retain(v);
    entries.add(i as usize).write(TableEntry { key, value: v });
    *(*p).positions.add(i as usize) = (*p).next_position;
    (*p).next_position += 1;
    (*p).length = n;
    (*p).size += 1;
    if indexed {
        index(p).insert_unique(h, i, |j| {
            value::hash((*entries.add(*j as usize)).key, seed)
        });
    }
    if let Some(out) = result {
        out.write(v);
    }
    STATUS_OK
}
pub unsafe fn set(heap: &mut Heap, p: *mut TableObject, key: Value, v: Value) -> Status {
    with_probe!(key, |k| set_probe(heap, p, k, v))
}
#[inline(always)]
unsafe fn delete_probe<P: Probe>(heap: &mut Heap, p: *mut TableObject, k: P) -> bool {
    if !writable(p.cast()) || !valid_probe(p, k) {
        return false;
    }
    let entries = (*p).entries;
    let i = if index(p).is_empty() {
        let Some(i) = locate(p, k).0 else {
            return false;
        };
        i
    } else {
        let h = k.hash((*p).seed);
        match index(p)
            .find_entry(h, |j| k.matches((*entries.add(*j as usize)).key))
        {
            Ok(e) => e.remove().0,
            Err(_) => return false,
        }
    };
    // A dead entry's key is VAL_HOLE, never a JS value (valid_probe refuses it as a key).
    let entry = entries.add(i as usize).replace(TableEntry {
        key: VAL_HOLE,
        value: VAL_UNDEFINED,
    });
    (*p).size -= 1;
    (*p).tombstone_count += 1;
    count::release(heap, entry.key);
    count::release(heap, entry.value);
    true
}
pub unsafe fn delete(heap: &mut Heap, p: *mut TableObject, key: Value) -> bool {
    with_probe!(key, |k| delete_probe(heap, p, k))
}
pub unsafe fn clear(heap: &mut Heap, p: *mut TableObject) {
    // A zero size can still hide tombstones that invalidate live cursors.
    if !writable(p.cast()) || ((*p).length == 0 && index(p).allocation_size() == 0) {
        return;
    }
    for i in 0..(*p).length {
        if live(p, i) {
            let e = (*p).entries.add(i as usize).read();
            count::release(heap, e.key);
            count::release(heap, e.value);
        }
    }
    (*p).length = 0;
    (*p).size = 0;
    (*p).tombstone_count = 0;
    index(p).clear();
    (*p).generation = (*p).generation.wrapping_add(1);
}
/// Borrowed entry. Cursor completion is sticky (as for ECMAScript iterators).
pub unsafe fn next(p: *mut TableObject, c: &mut TableCursor) -> Option<TableEntry> {
    if c.next == u64::MAX {
        return None;
    }
    if c.generation != (*p).generation {
        // First live-or-dead slot whose insertion position is at or after the cursor (positions ascend).
        c.index = if (*p).length == 0 {
            0
        } else {
            slice::from_raw_parts((*p).positions, (*p).length as usize).partition_point(|&at| at < c.next) as u32
        };
        c.generation = (*p).generation;
    }
    // Deleting from the front (an LRU, a queue) leaves tombstones that every new cursor would walk again. A dead
    // entry's value is free, and the dead prefix only grows until compaction: the first one records where it ends.
    if c.index == 0 && (*p).length != 0 && !live(p, 0) {
        let head = (*p).entries;
        let mut i = if (*head).value.is_number() { (*head).value.as_number() as u32 } else { 1 };
        while i < (*p).length && !live(p, i) {
            i += 1;
        }
        (*head).value = Value::number(i as f64);
        c.index = i;
    }
    while c.index < (*p).length {
        let i = c.index as usize;
        c.index += 1;
        c.next = *(*p).positions.add(i) + 1;
        if live(p, i as u32) {
            return Some(*(*p).entries.add(i));
        }
    }
    c.next = u64::MAX;
    None
}
pub unsafe fn dispose(p: *mut TableObject) {
    free((*p).entries, (*p).capacity);
    (*p).entries = ptr::null_mut();
    (*p).positions = ptr::null_mut();
    (*p).capacity = 0;
    (*p).length = 0;
    (*p).size = 0;
    drop_index(p);
}
entry!(
    inline LithrtValueCanonicalKeyFn,
    fn lithrt_value_canonical_key(key: Value) -> Value {
        if key.is_number() { NumberKey::new(key.as_f64()).key() } else { key }
    }
);
entry!(
    LithrtTableNewFn,
    fn lithrt_table_new(
        h: *mut lith_abi::Heap,
        kind: TypeId,
        birth: u32,
    ) -> ObjectPtr<TableObject> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(new(heap(h), kind, b).cast())
    }
);
entry!(
    inline LithrtTableGetFn,
    fn lithrt_table_get(_h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, key: Value) -> Value {
        let t = p.0.cast::<TableObject>();
        find(t, key)
            .map_or(VAL_UNDEFINED, |i| (*(*t).entries.add(i as usize)).value)
    }
);
entry!(
    inline LithrtTableGetOrInsertFn,
    fn lithrt_table_get_or_insert(
        h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, key: Value, v: Value, out: *mut Value,
    ) -> Status {
        if out.is_null() { return STATUS_INVALID_ARGUMENT; }
        with_probe!(key, |k| put(heap(h), p.0.cast(), k, v, Some(out)))
    }
);
entry!(
    inline LithrtTableHasFn,
    fn lithrt_table_has(_h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, key: Value) -> bool {
        find(p.0.cast(), key).is_some()
    }
);
entry!(
    inline LithrtTableSetFn,
    fn lithrt_table_set(
        h: *mut lith_abi::Heap,
        p: ObjectPtr<TableObject>,
        key: Value,
        v: Value,
    ) -> Status {
        set(heap(h), p.0.cast(), key, v)
    }
);
entry!(
    inline LithrtTableDeleteFn,
    fn lithrt_table_delete(h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, key: Value) -> bool {
        delete(heap(h), p.0.cast(), key)
    }
);
entry!(
    LithrtTableClearFn,
    fn lithrt_table_clear(h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>) -> () {
        clear(heap(h), p.0.cast())
    }
);
entry!(
    inline LithrtTableSizeFn,
    fn lithrt_table_size(_h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>) -> u32 {
        (*p.0.cast::<TableObject>()).size
    }
);
entry!(
    inline LithrtTableNextFn,
    fn lithrt_table_next(
        _h: *mut lith_abi::Heap,
        p: ObjectPtr<TableObject>,
        c: *mut TableCursor,
        out: *mut TableEntry,
    ) -> bool {
        if c.is_null() || out.is_null() {
            return false;
        }
        if let Some(e) = next(p.0.cast(), &mut *c) {
            out.write(e);
            true
        } else {
            false
        }
    }
);
macro_rules! keyed_entries {
    ($probe:ident, $key:ty, $get:ident, $get_fn:ident, $has:ident, $has_fn:ident,
     $insert:ident, $insert_fn:ident, $set:ident, $set_fn:ident, $delete:ident, $delete_fn:ident) => {
        entry!(
            inline $get_fn,
            fn $get(_h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, key: $key) -> Value {
                let t = p.0.cast::<TableObject>();
                find_probe(t, $probe::from_abi(key))
                    .map_or(VAL_UNDEFINED, |i| (*(*t).entries.add(i as usize)).value)
            }
        );
        entry!(
            inline $has_fn,
            fn $has(_h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, key: $key) -> bool {
                find_probe(p.0.cast(), $probe::from_abi(key)).is_some()
            }
        );
        entry!(
            inline $insert_fn,
            fn $insert(h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, key: $key, v: Value, out: *mut Value) -> Status {
                if out.is_null() { return STATUS_INVALID_ARGUMENT; }
                put(heap(h), p.0.cast(), $probe::from_abi(key), v, Some(out))
            }
        );
        entry!(
            inline $set_fn,
            fn $set(h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, key: $key, v: Value) -> Status {
                set_probe(heap(h), p.0.cast(), $probe::from_abi(key), v)
            }
        );
        entry!(
            inline $delete_fn,
            fn $delete(h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, key: $key) -> bool {
                delete_probe(heap(h), p.0.cast(), $probe::from_abi(key))
            }
        );
    };
}
impl NumberKey {
    #[inline(always)]
    fn from_abi(n: f64) -> Self {
        Self::new(n)
    }
}
impl StringKey {
    #[inline(always)]
    fn from_abi(s: ObjectPtr<StringHeader>) -> Self {
        Self(s.value())
    }
}
keyed_entries!(
    NumberKey, f64,
    lithrt_table_get_number, LithrtTableGetNumberFn,
    lithrt_table_has_number, LithrtTableHasNumberFn,
    lithrt_table_get_or_insert_number, LithrtTableGetOrInsertNumberFn,
    lithrt_table_set_number, LithrtTableSetNumberFn,
    lithrt_table_delete_number, LithrtTableDeleteNumberFn
);
keyed_entries!(
    StringKey, ObjectPtr<StringHeader>,
    lithrt_table_get_string, LithrtTableGetStringFn,
    lithrt_table_has_string, LithrtTableHasStringFn,
    lithrt_table_get_or_insert_string, LithrtTableGetOrInsertStringFn,
    lithrt_table_set_string, LithrtTableSetStringFn,
    lithrt_table_delete_string, LithrtTableDeleteStringFn
);
// An inline BytesObject gives the GC a pointer-free, fixed-size owner. No table
// entry is retained here: key and value are borrowed until the next mutation.
const CURSOR_BYTES: usize = mem::size_of::<TableCursor>();
#[inline(always)]
unsafe fn cursor_ptr(state: *mut BytesObject) -> Option<*mut TableCursor> {
    if state.is_null() || (*state).header.type_id() != TYPE_BYTES || (*state).length != CURSOR_BYTES
        || !matches!((*state).source, BytesSource::Inline) || !writable(state.cast())
    {
        return None;
    }
    Some((*state).data.cast())
}
#[inline(always)]
unsafe fn step(p: *mut TableObject, state: *mut BytesObject) -> Result<bool, Status> {
    let c = cursor_ptr(state).ok_or(STATUS_INVALID_ARGUMENT)?;
    Ok(next(p, &mut *c).is_some())
}
#[inline(always)]
unsafe fn current(p: *mut TableObject, state: *mut BytesObject) -> Option<TableEntry> {
    let c = &*cursor_ptr(state)?;
    let i = c.index.checked_sub(1)?;
    if c.next == u64::MAX || c.generation != (*p).generation || i >= (*p).length || !live(p, i) {
        return None;
    }
    Some(*(*p).entries.add(i as usize))
}
entry!(
    LithrtTableCursorFn,
    fn lithrt_table_cursor(h: *mut lith_abi::Heap, birth: u32) -> ObjectPtr<BytesObject> {
        let Some(b) = Birth::from_raw(birth) else { return ObjectPtr::null(); };
        let state = bytes::new(heap(h), CURSOR_BYTES, b);
        if !state.is_null() {
            (*state).data.cast::<TableCursor>().write(TableCursor::default());
        }
        ObjectPtr::from_header(state.cast())
    }
);
entry!(
    inline LithrtTableStepFn,
    fn lithrt_table_step(
        _h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, state: ObjectPtr<BytesObject>, out: *mut bool,
    ) -> Status {
        if out.is_null() { return STATUS_INVALID_ARGUMENT; }
        match step(p.0.cast(), state.0.cast()) {
            Ok(more) => { out.write(more); STATUS_OK }
            Err(e) => e,
        }
    }
);
entry!(
    inline LithrtTableNextKeyFn,
    fn lithrt_table_next_key(_h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, state: ObjectPtr<BytesObject>) -> Value {
        current(p.0.cast(), state.0.cast()).map_or(VAL_UNDEFINED, |e| e.key)
    }
);
entry!(
    inline LithrtTableNextValueFn,
    fn lithrt_table_next_value(_h: *mut lith_abi::Heap, p: ObjectPtr<TableObject>, state: ObjectPtr<BytesObject>) -> Value {
        current(p.0.cast(), state.0.cast()).map_or(VAL_UNDEFINED, |e| e.value)
    }
);
#[cfg(test)]
mod tests {
    use super::*;
    use std::{string::String, vec::Vec};

    /// Reference model: SameValueZero over the key pool, insertion order kept,
    /// updates in place, delete + reinsert appends.
    #[derive(Clone, Copy, PartialEq)]
    enum K {
        N(u64),
        S(usize),
        Other(u64),
    }
    unsafe fn model_key(v: Value, texts: &[Vec<u16>]) -> K {
        if v.is_number() {
            let n = v.as_number();
            K::N(if n.is_nan() { f64::NAN.to_bits() } else if n == 0.0 { 0 } else { n.to_bits() })
        } else if value::is_string(v) {
            let u: Vec<u16> = string::units(v.as_ptr()).collect();
            K::S(texts.iter().position(|t| *t == u).unwrap())
        } else {
            K::Other(v.0)
        }
    }
    #[test]
    fn keyed_probes_agree_with_generic_operations() {
        unsafe {
            let mut h = Heap::detached();
            let texts: Vec<Vec<u16>> = ["", "a", "k1", "k10", "é", "😀x"]
                .iter()
                .map(|s| s.encode_utf16().collect())
                .collect();
            // Each text twice: once ASCII/UTF-8, once as a separate UTF-16 copy.
            let mut keys: Vec<Value> = Vec::new();
            for t in &texts {
                let a = String::from_utf16(t).unwrap();
                keys.push(Value::from_ptr(string::from_utf8(&mut h, a.as_bytes(), Birth::Normal)));
                keys.push(Value::from_ptr(string::from_utf16(&mut h, t, Birth::Normal)));
            }
            for n in [0.0, -0.0, 1.0, -1.5, 1e300, f64::INFINITY, f64::NAN, f64::from_bits(0x7ff0000000000001)] {
                keys.push(Value::number(n));
            }
            for i in 0..40 {
                keys.push(Value::from_f64(i as f64));
            }
            keys.extend([VAL_TRUE, VAL_FALSE, VAL_NULL, VAL_UNDEFINED]);
            for kind in [TYPE_MAP, TYPE_SET] {
                let t = new(&mut h, kind, Birth::Normal);
                let mut model: Vec<(K, f64)> = Vec::new();
                let mut seed = 0x2545f4914f6cdd1du64;
                for step in 0..6000u32 {
                    seed ^= seed << 13;
                    seed ^= seed >> 7;
                    seed ^= seed << 17;
                    let key = keys[(seed % keys.len() as u64) as usize];
                    let mk = model_key(key, &texts);
                    let op = (seed >> 20) % 7;
                    let keyed = (seed >> 30) & 1 == 0;
                    let v = Value::from_f64(step as f64);
                    let found = model.iter().position(|e| e.0 == mk);
                    match op {
                        0..=2 => {
                            let status = if keyed && key.is_number() {
                                set_probe(&mut h, t, NumberKey::new(key.as_f64()), v)
                            } else if keyed && value::is_string(key) {
                                set_probe(&mut h, t, StringKey(key), v)
                            } else {
                                set(&mut h, t, key, v)
                            };
                            assert_eq!(status, STATUS_OK);
                            match found {
                                Some(i) => model[i].1 = step as f64,
                                None => model.push((mk, step as f64)),
                            }
                        }
                        3 | 4 => {
                            let removed = if keyed && key.is_number() {
                                delete_probe(&mut h, t, NumberKey::new(key.as_f64()))
                            } else if keyed && value::is_string(key) {
                                delete_probe(&mut h, t, StringKey(key))
                            } else {
                                delete(&mut h, t, key)
                            };
                            assert_eq!(removed, found.is_some());
                            if let Some(i) = found {
                                model.remove(i);
                            }
                        }
                        5 => {
                            for k in &keys {
                                let mk = model_key(*k, &texts);
                                let want = model.iter().any(|e| e.0 == mk);
                                assert_eq!(find(t, *k).is_some(), want);
                                if k.is_number() {
                                    let n = NumberKey::new(k.as_number());
                                    assert_eq!(find_probe(t, n).is_some(), want);
                                } else if value::is_string(*k) {
                                    assert_eq!(find_probe(t, StringKey(*k)).is_some(), want);
                                }
                            }
                        }
                        _ => {
                            if (seed >> 40).is_multiple_of(64) {
                                clear(&mut h, t);
                                model.clear();
                            }
                        }
                    }
                    assert_eq!((*t).size as usize, model.len());
                    if step % 97 == 0 {
                        let mut c = TableCursor::default();
                        let mut i = 0;
                        while let Some(e) = next(t, &mut c) {
                            assert!(model[i].0 == model_key(e.key, &texts));
                            if kind == TYPE_MAP {
                                assert_eq!(e.value.as_number(), model[i].1);
                            } else {
                                // A Set stores the last-added equal key as its value.
                                assert!(model_key(e.value, &texts) == model[i].0);
                            }
                            if e.key.is_number() {
                                // Stored numbers are normalized: +0 and the canonical NaN.
                                assert!(e.key == NumberKey::new(e.key.as_number()).0);
                            }
                            i += 1;
                        }
                        assert_eq!(i, model.len());
                    }
                }
                clear(&mut h, t);
                dispose(t);
            }
        }
    }
    #[test]
    fn step_state_matches_cursor_and_releases_entries() {
        unsafe {
            let mut h = Heap::detached();
            let t = new(&mut h, TYPE_MAP, Birth::Normal);
            let s = bytes::new(&mut h, CURSOR_BYTES, Birth::Normal);
            cursor_ptr(s).unwrap().write(TableCursor::default());
            let text = string::from_utf8(&mut h, b"key", Birth::Normal);
            for i in 0..40 {
                set(&mut h, t, Value::from_f64(i as f64), Value::from_f64(i as f64 * 2.0));
            }
            set(&mut h, t, Value::from_ptr(text), VAL_TRUE);
            let mut c = TableCursor::default();
            let mut seen = Vec::new();
            let mut round = 0;
            loop {
                let more = step(t, s).unwrap();
                let e = next(t, &mut c);
                assert_eq!(more, e.is_some());
                let d = &*cursor_ptr(s).unwrap();
                assert_eq!(d.index, c.index);
                assert_eq!(d.generation, c.generation);
                assert_eq!(d.next, c.next);
                let actual = current(t, s);
                if !more {
                    assert!(actual.is_none());
                    break;
                }
                let e = e.unwrap();
                let actual = actual.unwrap();
                assert_eq!(actual.key, e.key);
                assert_eq!(actual.value, e.value);
                seen.push(e.key);
                round += 1;
                // Mutate behind the cursor: delete ahead, reinsert, compact, clear.
                if round == 3 {
                    for i in 4..30 {
                        delete(&mut h, t, Value::from_f64(i as f64));
                    }
                    set(&mut h, t, Value::number(5.0), VAL_NULL);
                }
                if round == 16 {
                    clear(&mut h, t);
                    set(&mut h, t, Value::number(-0.0), VAL_FALSE);
                }
            }
            // Clearing the table leaves no reference in the cursor.
            assert_eq!((*text).header.ref_count, 0);
            assert!(!step(t, s).unwrap(), "exhaustion is sticky");
            set(&mut h, t, Value::number(77.0), VAL_TRUE);
            assert!(!step(t, s).unwrap());
            // 0..=3, 30..=39, the text, then 5 reinserted at the end, then -0 after clear.
            assert_eq!(seen.len(), 17);
            assert_eq!(seen[15], Value::number(5.0));
            assert_eq!(*seen.last().unwrap(), Value::number(0.0));
            // Wrong-sized and detached storage cannot masquerade as a cursor.
            let short = bytes::new(&mut h, CURSOR_BYTES - 1, Birth::Normal);
            assert_eq!(step(t, short), Err(STATUS_INVALID_ARGUMENT));
            assert_eq!(step(t, ptr::null_mut()), Err(STATUS_INVALID_ARGUMENT));
            clear(&mut h, t);
            dispose(t);
        }
    }
    #[test]
    fn clear_skips_only_empty_unindexed_tables() {
        unsafe {
            let mut h = Heap::detached();
            let t = new(&mut h, TYPE_MAP, Birth::Normal);
            let generation = (*t).generation;
            clear(&mut h, t);
            assert_eq!((*t).generation, generation);
            assert_eq!(set(&mut h, t, VAL_TRUE, VAL_TRUE), STATUS_OK);
            assert!(delete(&mut h, t, VAL_TRUE));
            assert_eq!((*t).size, 0);
            assert_ne!((*t).length, 0);
            clear(&mut h, t);
            assert_eq!((*t).length, 0);
            assert_eq!((*t).generation, generation + 1);
            for i in 0..=SMALL_TABLE {
                assert_eq!(set(&mut h, t, Value::from_f64(i as f64), VAL_TRUE), STATUS_OK);
            }
            clear(&mut h, t);
            assert_ne!(index(t).allocation_size(), 0);
            let indexed = (*t).generation;
            clear(&mut h, t);
            assert_eq!((*t).generation, indexed + 1);
            dispose(t);
        }
    }
    #[test]
    fn live_iteration_compaction_clear_and_sticky_done() {
        unsafe {
            let mut h = Heap::detached();
            let t = new(&mut h, TYPE_MAP, Birth::Normal);
            for i in 0..64 {
                assert_eq!(
                    set(&mut h, t, Value::from_f64(i as f64), Value::from_f64(i as f64)),
                    STATUS_OK
                );
            }
            let mut c = TableCursor::default();
            assert_eq!(next(t, &mut c).unwrap().key.as_number(), 0.0);
            for i in 1..50 {
                assert!(delete(&mut h, t, Value::from_f64(i as f64)));
            }
            set(&mut h, t, Value::number(64.0), VAL_TRUE);
            assert!((*t).generation > 0);
            assert_eq!(next(t, &mut c).unwrap().key.as_number(), 50.0);
            clear(&mut h, t);
            set(&mut h, t, Value::number(100.0), VAL_TRUE);
            assert_eq!(next(t, &mut c).unwrap().key.as_number(), 100.0);
            assert!(next(t, &mut c).is_none());
            set(&mut h, t, Value::number(101.0), VAL_TRUE);
            assert!(next(t, &mut c).is_none());
            dispose(t);
        }
    }
    #[test]
    fn nan_zero_index_shrink_and_record_keys() {
        unsafe {
            let mut h = Heap::detached();
            let t = new(&mut h, TYPE_SET, Birth::Normal);
            for i in 0..12 {
                set(&mut h, t, Value::from_f64(i as f64), VAL_UNDEFINED);
            }
            for i in 0..7 {
                delete(&mut h, t, Value::from_f64(i as f64));
            }
            set(&mut h, t, Value::number(42.0), VAL_UNDEFINED);
            assert!(find(t, Value::number(42.0)).is_some());
            clear(&mut h, t);
            set(&mut h, t, Value::number(-0.0), VAL_UNDEFINED);
            set(&mut h, t, Value::number(0.0), VAL_UNDEFINED);
            set(&mut h, t, Value::number(f64::NAN), VAL_UNDEFINED);
            set(
                &mut h,
                t,
                Value::number(f64::from_bits(0x7ff0000000000001)),
                VAL_UNDEFINED,
            );
            assert_eq!((*t).size, 2);
            let mut c = TableCursor::default();
            assert_eq!(next(t, &mut c).unwrap().key.as_number().to_bits(), 0);
            assert!(next(t, &mut c).unwrap().key.as_number().is_nan());
            dispose(t);
            let r = new(&mut h, TYPE_RECORD, Birth::Normal);
            assert_eq!(set(&mut h, r, VAL_NULL, VAL_TRUE), STATUS_INVALID_ARGUMENT);
            dispose(r);
        }
    }
    #[test]
    fn string_representation_keys_and_counts() {
        unsafe {
            let mut h = Heap::detached();
            let t = new(&mut h, TYPE_MAP, Birth::Normal);
            let a = string::from_utf8(&mut h, "😀".as_bytes(), Birth::Normal);
            let b = string::from_utf16(&mut h, &[0xd83d, 0xde00], Birth::Normal);
            set(&mut h, t, Value::from_ptr(a), Value::from_ptr(b));
            assert_eq!((*a).header.ref_count, 1);
            assert_eq!((*b).header.ref_count, 1);
            assert!(find(t, Value::from_ptr(b)).is_some());
            assert!(delete(&mut h, t, Value::from_ptr(b)));
            assert_eq!((*a).header.ref_count, 0);
            assert_eq!((*b).header.ref_count, 0);
            dispose(t);
        }
    }
    #[test]
    fn steady_state_sliding_window_caps_capacity_and_keeps_hash_index() {
        unsafe {
            let mut h = Heap::detached();
            let t = new(&mut h, TYPE_MAP, Birth::Normal);
            for i in 0..64 {
                assert_eq!(
                    set(&mut h, t, Value::from_f64(i as f64), Value::from_f64((i * 10) as f64)),
                    STATUS_OK
                );
            }
            let before = REHASH_WORK.with(core::cell::Cell::get);
            for step in 0..256 {
                let evict = step;
                let fresh = 64 + step;
                assert!(delete(&mut h, t, Value::from_f64(evict as f64)));
                assert_eq!(
                    set(&mut h, t, Value::from_f64(fresh as f64), Value::from_f64((fresh * 10) as f64)),
                    STATUS_OK
                );
            }
            assert_eq!((*t).size, 64);
            let work = REHASH_WORK.with(core::cell::Cell::get) - before;
            eprintln!("table steady window=64 steps=256 rehashed={work} capacity={}", (*t).capacity);
            // Compacting on every full insert rehashed ~64 entries per step (> 16k); amortized it stays O(steps).
            assert!(work <= 8 * 256, "sliding window rehashed {work} entries in 256 steps");
            assert!((*t).capacity <= 256, "sliding window capacity exploded: {}", (*t).capacity);
            assert_eq!(index(t).len(), 64, "hash index must remain populated for > SMALL_TABLE map");
            for old in 0..256 {
                assert!(find(t, Value::from_f64(old as f64)).is_none());
            }
            for live in 256..320 {
                let idx = find(t, Value::from_f64(live as f64)).unwrap();
                let got = (*(*t).entries.add(idx as usize)).value;
                assert_eq!(got.as_number(), (live * 10) as f64);
            }
            dispose(t);
        }
    }
    /// a full window that deletes one and inserts one used to compact and rehash all W entries on every insert
    /// (O(W) per operation). The rehash work per operation must stay bounded by a constant independent of W.
    #[test]
    fn sliding_window_rehash_work_is_amortized_constant_per_operation() {
        let mut per_op = Vec::new();
        for window in [64u32, 256, 1024, 4096] {
            unsafe {
                let mut h = Heap::detached();
                let t = new(&mut h, TYPE_MAP, Birth::Normal);
                for i in 0..window {
                    assert_eq!(set(&mut h, t, Value::from_f64(i as f64), VAL_TRUE), STATUS_OK);
                }
                let steps = 8 * window;
                let before = REHASH_WORK.with(core::cell::Cell::get);
                for step in 0..steps {
                    assert!(delete(&mut h, t, Value::from_f64(step as f64)));
                    assert_eq!(set(&mut h, t, Value::from_f64((window + step) as f64), VAL_TRUE), STATUS_OK);
                }
                let work = REHASH_WORK.with(core::cell::Cell::get) - before;
                assert_eq!((*t).size, window);
                assert!((*t).capacity <= 4 * window, "window {window}: capacity {}", (*t).capacity);
                assert_eq!(index(t).len(), window as usize);
                for k in steps..steps + window {
                    assert!(find(t, Value::from_f64(k as f64)).is_some());
                }
                assert!(find(t, Value::from_f64((steps - 1) as f64)).is_none());
                per_op.push(work as f64 / steps as f64);
                eprintln!("table window={window} steps={steps} rehashed={work} capacity={}", (*t).capacity);
                // Each compaction drops >= capacity / 4 tombstones and rebuilds <= capacity entries: <= 2 * 4 per delete.
                assert!(work <= 8 * steps as usize, "window {window}: {work} entries rehashed over {steps} operations");
                dispose(t);
            }
        }
        // The old policy rehashed ~2W per operation; the per-operation cost must not grow with the window.
        assert!(per_op[3] <= per_op[0] * 1.5 + 0.5, "rehash work per operation grows with the window: {per_op:?}");
    }
}
