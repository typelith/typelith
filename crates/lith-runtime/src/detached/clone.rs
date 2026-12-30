//! Iterative structured clone through the frozen G Visitor contract.
use super::{admit, Admission, Detached, Error, Scope};
use crate::{
    allocator::Allocator,
    object::string,
    gc::{
        count::{self, Birth},
        trace::{CompiledTrace, Trace, Visitor},
    },
    heap::Heap,
    isolate::Isolate,
    text::regex,
};
use std::{
    collections::{HashMap, HashSet},
    vec::Vec,
};
use core::{mem, ptr};
use lith_abi::*;

/// Returns true for a shareable literal. The managed-value contract
/// guarantees a readable header even outside the allocator. HF_STATIC
/// alone also describes stack slots.
unsafe fn validate_header(heap: &Heap, object: *mut ObjectHeader) -> Result<bool, Error> {
    let literal = super::literal(&heap.allocator, object)?;
    admit(heap.program(), object, Admission::Clone)?;
    Ok(literal)
}

pub(crate) unsafe fn copy_bytes(
    heap: &mut Heap,
    source: *mut BytesObject,
    transfer: bool,
) -> Result<*mut ObjectHeader, Error> {
    let from = &*source;
    if matches!(from.source, BytesSource::Detached) {
        return Err(Error::DataClone);
    }
    // A shared block is shared, not copied: the clone is another holder of the same bytes.
    if let BytesSource::Shared(e) = &from.source {
        let target = heap.allocate(TYPE_BYTES, mem::size_of::<BytesObject>(), Birth::NoZct);
        if target.is_null() {
            return Err(Error::OutOfMemory);
        }
        let to = &mut *target.cast::<BytesObject>();
        to.data = e.data;
        to.length = e.length;
        ptr::addr_of_mut!(to.source).write(BytesSource::Shared(crate::object::shared::share(e)));
        return Ok(target);
    }
    // Inline storage cannot outlive its source page: copy it even on transfer.
    let movable = transfer && !matches!(from.source, BytesSource::Inline);
    let size = mem::size_of::<BytesObject>() + if movable { 0 } else { from.length };
    let target = heap.allocate(TYPE_BYTES, size, Birth::NoZct);
    if target.is_null() {
        return Err(Error::OutOfMemory);
    }
    let to = &mut *target.cast::<BytesObject>();
    to.source = BytesSource::Inline;
    if !movable {
        to.data = target.cast::<u8>().add(mem::size_of::<BytesObject>());
        to.length = from.length;
        if from.length != 0 {
            ptr::copy_nonoverlapping(from.data, to.data, from.length);
        }
    }
    Ok(target)
}

/// Inline data was copied during allocation. External data belongs to the
/// destination only once this operation commits.
pub(crate) unsafe fn transfer_bytes(from: &mut BytesObject, to: &mut BytesObject) -> usize {
    let old = mem::replace(&mut from.source, BytesSource::Detached);
    let charge = super::external_storage(&old);
    if !matches!(old, BytesSource::Inline) {
        to.source = old;
        to.data = from.data;
        to.length = from.length;
    }
    from.data = ptr::null_mut();
    from.length = 0;
    charge
}

struct Copier<'a> {
    source: &'a Heap,
    scope: Scope,
    memo: HashMap<usize, Value>,
    pending: Vec<*mut ObjectHeader>,
    transfers: HashSet<usize>,
    /// Copied tables above SMALL_TABLE: their hash index is rebuilt once every edge is remapped.
    tables: Vec<*mut TableObject>,
    error: Option<Error>,
}
impl Copier<'_> {
    unsafe fn copy(&mut self, value: Value) -> Result<Value, Error> {
        if !value.is_heap_ref() {
            return Ok(value);
        }
        let source = value.0 as *mut ObjectHeader;
        if validate_header(self.source, source)? {
            return Ok(value);
        }
        if let Some(value) = self.memo.get(&(source as usize)) {
            return Ok(*value);
        }
        let id = (*source).type_id();
        let target = match id {
            TYPE_ASCII_STRING if (*source).type_and_flags & HF_SHARED_ASCII != 0 => {
                // Transfer only the visible range, without the owner's spare capacity.
                let string::Repr::Ascii(bytes) = string::repr(source.cast()) else { unreachable!() };
                let copy = string::from_ascii(&mut self.scope.heap, bytes, Birth::NoZct);
                if copy.is_null() {
                    return Err(Error::OutOfMemory);
                }
                copy.cast()
            }
            TYPE_VALUE_ARRAY | TYPE_NUMBER_ARRAY => {
                let from = &*source.cast::<ArrayObject<Value>>();
                let stored = from.length.min(from.capacity);
                let target =
                    count::allocate_array_prefix(&mut self.scope.heap, id, from.length, stored, Birth::NoZct);
                if target.is_null() {
                    return Err(Error::OutOfMemory);
                }
                let to = &mut *target.cast::<ArrayObject<Value>>();
                // The pending visitor remaps this edge through the same memo as the elements.
                to.ext = from.ext;
                let width = core::mem::size_of::<Value>();
                if stored != 0 {
                    ptr::copy_nonoverlapping(
                        from.data.cast::<u8>(),
                        to.data.cast::<u8>(),
                        stored as usize * width,
                    );
                }
                target
            }
            TYPE_BYTES => copy_bytes(
                &mut self.scope.heap,
                source.cast(),
                self.transfers.contains(&(source as usize)),
            )?,
            TYPE_MAP | TYPE_SET | TYPE_RECORD => self.table(source.cast())?,
            TYPE_OPAQUE => {
                let target = regex::share(&mut self.scope.heap, source);
                if target.is_null() {
                    return Err(Error::OutOfMemory);
                }
                target
            }
            _ => {
                let size = self.source.allocator.allocation_size(source);
                let target = self.scope.heap.allocate(id, size, Birth::NoZct);
                if target.is_null() {
                    return Err(Error::OutOfMemory);
                }
                let allocation_flags = (*target).type_and_flags & HF_LARGE_BLOCK;
                ptr::copy_nonoverlapping(source.cast::<u8>(), target.cast::<u8>(), size);
                (*target).type_and_flags =
                    id.0 | allocation_flags;
                (*target).ref_count = 0;
                target
            }
        };
        let value = Value(target as u64);
        self.memo.insert(source as usize, value);
        self.pending.push(target);
        Ok(value)
    }
    unsafe fn table(&mut self, source: *mut TableObject) -> Result<*mut ObjectHeader, Error> {
        let from = &*source;
        let target = self.scope.heap.allocate(
            (*source).header.type_id(),
            mem::size_of::<TableObject>(),
            Birth::NoZct,
        );
        if target.is_null() {
            return Err(Error::OutOfMemory);
        }
        let to = &mut *target.cast::<TableObject>();
        // Initialize before any fallible work so rollback can always dispose it.
        crate::object::table::init_index(to);
        to.seed = from.seed;
        if from.length > 0 {
            crate::object::table::resize(to, from.length).map_err(|_| Error::OutOfMemory)?;
            ptr::copy_nonoverlapping(from.positions, to.positions, from.length as usize);
            // Deleted entries hold VAL_HOLE / VAL_UNDEFINED (no edges): the whole prefix copies as is.
            ptr::copy_nonoverlapping(from.entries, to.entries, from.length as usize);
        }
        to.length = from.length;
        to.size = from.size;
        to.tombstone_count = from.tombstone_count;
        to.next_position = from.next_position;
        to.generation = from.generation;
        // The source index is never copied: an identity key hashes by its address, and the clone's keys are new
        // objects. The index stays empty (linear lookup, still correct) until clone_transfer rebuilds it after trace.
        if from.size > crate::object::table::SMALL_TABLE {
            self.tables.push(to);
        }
        Ok(target)
    }
}
unsafe impl Visitor for Copier<'_> {
    unsafe fn visit(&mut self, slot: *mut Value) {
        if self.error.is_some() {
            return;
        }
        match self.copy(slot.read()) {
            Ok(value) => {
                slot.write(value);
                count::retain(value);
            }
            Err(error) => self.error = Some(error),
        }
    }
}

/// No source mutation occurs on failure.
///
/// # Safety
/// The isolate thread exclusively owns the source. The root and every traced
/// edge are initialized managed Values, never conservative words. Each reference
/// denotes a readable, aligned, live object header at its exact start. Dynamic
/// objects belong to this heap and literals are immutable with only static or
/// immediate edges. Literals and program metadata must outlive the payload.
/// Transfer entries designate live BytesObjects and external release is thread-safe.
pub unsafe fn clone_value(
    source: &mut Heap,
    value: Value,
    transfer: &[ObjectPtr<BytesObject>],
) -> Result<Detached, Error> {
    let (detached, transferred) = clone_transfer(source, value, transfer)?;
    source.gc.external(-transferred);
    Ok(detached)
}
/// The receiver adopts the pages as they are, so they are padded when the source heap checks for near misses.
unsafe fn scope_beside(source: &Heap) -> Scope {
    let mut scope = Scope::with_handle(CompiledTrace::new(source));
    scope.heap.allocator.set_guarded(source.allocator.guarded());
    scope
}
/// Same managed-value and exclusive-access contract as clone_value. The
/// caller debits the returned transfer charge only after the graph commits.
unsafe fn clone_transfer(
    source: &Heap,
    value: Value,
    transfer: &[ObjectPtr<BytesObject>],
) -> Result<(Detached, i64), Error> {
    // Even an immediate root must process unreachable transfer entries.
    if transfer.is_empty() {
        let object = value.0 as *mut ObjectHeader;
        if !value.is_heap_ref() || validate_header(source, object)? {
            let program = if value.is_heap_ref() {
                CompiledTrace::new(source)
            } else {
                CompiledTrace::EMPTY
            };
            let pages = Some(Allocator::new().detach());
            return Ok((Detached { pages, root: value, program }, 0));
        }
        // A standalone bytes payload needs no graph memo or pending queue.
        if (*object).type_id() == TYPE_BYTES {
            let mut scope = scope_beside(source);
            let target = copy_bytes(&mut scope.heap, object.cast(), false)?;
            return Ok((scope.detach(Value(target as u64))?, 0));
        }
    }
    let mut transfers = HashSet::with_capacity(transfer.len());
    for bytes in transfer {
        if !source.allocator.owns_object(bytes.0)
            || !transfers.insert(bytes.0 as usize)
            || (*bytes.0).type_id() != TYPE_BYTES
            || matches!(
                (*bytes.0.cast::<BytesObject>()).source,
                BytesSource::Detached
            )
            || (*bytes.0).type_and_flags & HF_STATIC != 0
            || crate::object::shared::is_shared(bytes.0.cast())
        {
            return Err(Error::DataClone);
        }
    }
    let mut copier = Copier {
        source,
        scope: scope_beside(source),
        memo: HashMap::with_capacity(transfer.len().max(8)),
        pending: Vec::new(),
        transfers,
        tables: Vec::new(),
        error: None,
    };
    let root = copier.copy(value)?;
    // Transfer list entries need not be reachable, but are still detached.
    for bytes in transfer {
        copier.copy(Value(bytes.0 as u64))?;
    }
    let trace = copier.scope.heap.gc.types.clone();
    while let Some(object) = copier.pending.pop() {
        trace.trace(object, &mut copier);
        if let Some(error) = copier.error {
            return Err(error);
        }
    }
    // Every key now names its clone: index the large tables so lookups after adoption stay O(1). Adoption never
    // moves an object (gc/adopt.rs attaches the pages), so the address hashes stay valid; the index buffer is billed
    // there with the table (Heap::account_object, table::buffer_bytes). A failure leaves an empty, valid index.
    for &table in &copier.tables {
        crate::object::table::rebuild(table).map_err(|_| Error::OutOfMemory)?;
    }
    // Validation occurs BEFORE transfer commit; no fallible work follows commit.
    let needs_metadata = super::validate(&copier.scope.heap, root)?;
    // Storage an in-flight lith:ffi call uses stays put.
    if transfer.iter().any(|bytes| crate::object::bytes::is_pinned(source, bytes.0.cast())) {
        return Err(Error::DataClone);
    }
    let mut transferred = 0;
    for bytes in transfer {
        let from = &mut *bytes.0.cast::<BytesObject>();
        let to = &mut *(copier.memo[&(bytes.0 as usize)].0 as *mut BytesObject);
        transferred += transfer_bytes(from, to) as i64;
    }
    let result = copier.scope.finish(root, needs_metadata);
    Ok((result, transferred))
}

/// # Safety
/// A non-null isolate is live and exclusively accessible on its owner thread.
/// The managed graph satisfies [clone_value]. A non-null out pointer is
/// writable and disjoint from the source. Only success initializes it.
#[no_mangle]
pub unsafe extern "C" fn lithrt_detach_clone(
    iso: *mut lith_abi::Isolate,
    value: Value,
    out: *mut DetachedHandle,
) -> Status {
    detach_clone_into(iso, value, &[], out)
}
/// Same pointer contract as lithrt_detach_clone, with clone_value's transfer
/// preconditions. The public C entry never accepts a transfer list.
unsafe fn detach_clone_into(
    iso: *mut lith_abi::Isolate,
    value: Value,
    list: &[ObjectPtr<BytesObject>],
    out: *mut DetachedHandle,
) -> Status {
    if iso.is_null() || out.is_null() {
        return STATUS_INVALID_ARGUMENT;
    }
    match clone_transfer(&(*iso.cast::<Isolate>()).heap, value, list) {
        Ok((detached, transferred)) => {
            if transferred != 0 {
                crate::gc::pressure::lithrt_gc_adjust_external_memory(iso, -transferred);
            }
            out.write(detached.into_handle());
            STATUS_OK
        }
        Err(error) => error.status(),
    }
}
const _: LithrtDetachCloneFn = lithrt_detach_clone;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ownership_requires_a_live_exact_start_in_this_heap() {
        let mut allocator = Allocator::new();
        let foreign = Allocator::new();
        for size in [32, 128 * 1024] {
            let object = allocator.allocate(size);
            assert!(!object.is_null());
            unsafe {
                (*object).type_and_flags |= TYPE_BYTES.0;
                assert!(allocator.owns_object(object));
                assert!(!foreign.owns_object(object));
                assert!(!allocator.owns_object(object.add(1)));
                allocator.free(object);
                assert!(!allocator.owns_object(object));
            }
        }
    }

    #[test]
    fn shared_ascii_view_is_flattened_before_transfer() {
        unsafe {
            let mut h = Heap::new(crate::heap::Mode::Isolate, ptr::null());
            let source = string::from_ascii(&mut h, &[b'x'; 4096], Birth::NoZct);
            let view = string::slice(&mut h, source, 500, 3000, Birth::NoZct);
            assert_ne!((*view).header.type_and_flags & HF_SHARED_ASCII, 0);
            let detached = clone_value(&mut h, Value(view as u64), &[]).unwrap();
            drop(h);
            let mut receiver = Heap::new(crate::heap::Mode::Isolate, ptr::null());
            let v = crate::gc::adopt::adopt(&mut receiver, detached).unwrap();
            let flat = v.0 as *mut StringHeader;
            assert_eq!((*flat).header.type_and_flags & HF_SHARED_ASCII, 0);
            assert_eq!(string::units(flat).collect::<Vec<_>>(), vec![120; 2500]);
        }
    }

    #[test]
    fn immediate_clone_adopts_without_pages_and_still_checks_transfers() {
        unsafe {
            let mut scope = Scope::with_program(ptr::null());
            let root = Value::number(42.0);
            let payload = clone_value(&mut scope.heap, root, &[]).unwrap();
            assert_eq!(payload.page_count(), 0);
            assert!(payload.program.is_null());
            let mut receiver = Heap::new(crate::heap::Mode::Isolate, ptr::null());
            assert_eq!(crate::gc::adopt::adopt(&mut receiver, payload).unwrap(), root);
            let mut foreign = Scope::with_program(ptr::null());
            let bytes = foreign.heap.allocate(TYPE_BYTES, mem::size_of::<BytesObject>(), Birth::NoZct);
            assert!(!bytes.is_null());
            (*bytes.cast::<BytesObject>()).source = BytesSource::Inline;
            assert!(matches!(
                clone_value(&mut scope.heap, root, &[ObjectPtr::from_header(bytes)]),
                Err(Error::DataClone)
            ));
        }
    }

    #[test]
    fn owned_transfer_moves_capacity_not_visible_length() {
        use crate::{gc::adopt::adopt, heap::Mode, test_support::Program};
        let program = Program::new();
        for via_handle in [false, true] {
            unsafe {
                let mut source = Isolate::new(&*program.info, 0).unwrap();
                let p = source.heap.allocate(TYPE_BYTES, mem::size_of::<BytesObject>(), Birth::NoZct);
                let b = p.cast::<BytesObject>();
                let data = std::alloc::alloc_zeroed(std::alloc::Layout::array::<u8>(128).unwrap());
                assert!(!data.is_null());
                (*b).data = data;
                (*b).length = 3;
                (*b).source = BytesSource::Owned { capacity: 128 };
                source.heap.gc.external(17);
                source.heap.account_object(p, true);
                assert_eq!(source.heap.gc.external_bytes, 145);
                let list = [ObjectPtr::from_header(p)];
                let payload = if via_handle {
                    let mut out = DetachedHandle(ptr::null_mut());
                    let iso = (&mut *source as *mut Isolate).cast();
                    assert_eq!(detach_clone_into(iso, Value(p as u64), &list, &mut out), STATUS_OK);
                    Detached::from_handle(out)
                } else {
                    clone_value(&mut source.heap, Value(p as u64), &list).unwrap()
                };
                assert_eq!(source.heap.gc.external_bytes, 17);
                let mut receiver = Heap::new(Mode::Isolate, ptr::null());
                let q = adopt(&mut receiver, payload).unwrap().0 as *mut BytesObject;
                assert_eq!((*q).data, data);
                assert_eq!((*q).length, 3);
                assert_eq!(receiver.gc.external_bytes, 128);
                let block = crate::object::bytes::detach(&mut receiver, q).unwrap();
                assert_eq!(receiver.gc.external_bytes, 0);
                block.release.unwrap()(block.owner);
            }
        }
    }

    #[test]
    fn closure_rejection_rolls_back_transfer_and_leaves_out_untouched() {
        use crate::{test_support::Program, gc::count, detached::tests::{inline_bytes, cell}};
        let program = Program::new();
        unsafe {
            // Fixture metadata is exclusively owned during this test.
            let ty = program.info.types.cast_mut().add(22);
            (*ty).kind = ObjectKind::Closure;
            let mut iso = Isolate::new(&*program.info, 0).unwrap();
            let bytes = inline_bytes(&mut iso.heap, &[1, 2, 3]);
            let closure = count::allocate_slots(&mut iso.heap, TypeId(22), 2, Birth::NoZct);
            closure.add(1).cast::<Value>().write(VAL_UNDEFINED);
            let root = cell(&mut iso.heap, Value(closure as u64));
            let list = [ObjectPtr::from_header(bytes.cast())];
            let mut out = DetachedHandle(123usize as *mut lith_abi::Detached);
            let status = detach_clone_into(
                (&mut *iso as *mut Isolate).cast(),
                Value(root as u64),
                &list,
                &mut out,
            );
            assert_eq!(status, STATUS_DATA_CLONE_ERROR);
            assert_eq!(out.0 as usize, 123);
            assert!(matches!((*bytes).source, BytesSource::Inline));
            assert_eq!((*bytes).length, 3);
        }
    }

    #[test]
    fn cloned_large_map_preserves_all_entries_and_mutations_across_populated_heap() {
        use crate::{
            detached::tests::inline_bytes,
            gc::adopt::adopt,
            heap::Mode,
            object::table,
            test_support::Program,
        };
        let program = Program::new();
        unsafe {
            let mut source = Isolate::new(&*program.info, 0).unwrap();
            // Populate source heap with unrelated allocations so ownership checks exercise non-trivial heap state.
            let mut _decoys = Vec::with_capacity(256);
            for i in 0..=255u8 {
                _decoys.push(inline_bytes(&mut source.heap, &[i, i.wrapping_add(1)]));
            }
            let src_map = table::new(&mut source.heap, TYPE_MAP, Birth::NoZct);
            for i in 0..128 {
                assert_eq!(
                    table::set(&mut source.heap, src_map, Value::number(i as f64), Value::number((i * 3 + 1) as f64)),
                    STATUS_OK
                );
            }
            let payload = clone_value(&mut source.heap, Value(src_map as u64), &[]).unwrap();
            let mut receiver = Heap::new(Mode::Isolate, ptr::null());
            let dst_map = adopt(&mut receiver, payload).unwrap().0 as *mut TableObject;
            assert_eq!((*dst_map).size, 128);
            // the clone arrives indexed (it used to stay on linear lookup until its first insertion).
            assert_eq!(table::index(dst_map).len(), 128, "cloned large map lost its hash index");
            for i in 0..128 {
                let idx = table::find(dst_map, Value::number(i as f64)).unwrap();
                let val = (*(*dst_map).entries.add(idx as usize)).value;
                assert_eq!(val.as_number(), (i * 3 + 1) as f64);
            }
            // Mutate & delete on the adopted clone to ensure index rebuild / lookup consistency.
            assert!(table::delete(&mut receiver, dst_map, Value::number(17.0)));
            assert!(table::find(dst_map, Value::number(17.0)).is_none());
            assert_eq!(table::set(&mut receiver, dst_map, Value::number(999.0), Value::number(42.0)), STATUS_OK);
            let idx_new = table::find(dst_map, Value::number(999.0)).unwrap();
            assert_eq!((*(*dst_map).entries.add(idx_new as usize)).value.as_number(), 42.0);
            assert_eq!((*dst_map).size, 128);
        }
    }

    /// identity keys hash by address, so a cloned Map / Set must be indexed by the CLONED keys' addresses: every
    /// cloned key is found through the index, and a source key (a different object) is not. A Record's string keys
    /// and a small table (no index) ride along.
    #[test]
    fn cloned_tables_are_reindexed_by_their_cloned_identity_keys() {
        use crate::{detached::tests::cell, gc::adopt::adopt, heap::Mode, object::table, test_support::Program};
        let program = Program::new();
        unsafe {
            let mut source = Isolate::new(&*program.info, 0).unwrap();
            let heap = &mut source.heap;
            let map = table::new(heap, TYPE_MAP, Birth::NoZct);
            let set = table::new(heap, TYPE_SET, Birth::NoZct);
            let record = table::new(heap, TYPE_RECORD, Birth::NoZct);
            let small = table::new(heap, TYPE_SET, Birth::NoZct);
            let mut keys = Vec::new();
            for i in 0..64 {
                let key = Value(cell(heap, Value::number(i as f64)) as u64);
                keys.push(key);
                assert_eq!(table::set(heap, map, key, Value::number(i as f64)), STATUS_OK);
                assert_eq!(table::set(heap, set, key, key), STATUS_OK);
                let text = format!("k{i}");
                let name = crate::object::string::from_ascii(heap, text.as_bytes(), Birth::NoZct);
                assert_eq!(table::set(heap, record, Value(name as u64), key), STATUS_OK);
            }
            // Tombstones are copied as they are; the rebuilt index skips them.
            assert!(table::delete(heap, map, keys[5]));
            assert_eq!(table::set(heap, small, keys[0], keys[0]), STATUS_OK);
            let array = count::allocate_array(heap, TYPE_VALUE_ARRAY, 4, Birth::NoZct).cast::<ArrayObject<Value>>();
            for (i, t) in [map, set, record, small].into_iter().enumerate() {
                count::retain(Value(t as u64));
                (*array).data.add(i).write(Value(t as u64));
            }
            let root = Value(array as u64);
            let payload = clone_value(heap, root, &[]).unwrap();
            let mut receiver = Heap::new(Mode::Isolate, ptr::null());
            let out = adopt(&mut receiver, payload).unwrap().0 as *mut ArrayObject<Value>;
            let [map2, set2, record2, small2] =
                [0, 1, 2, 3].map(|i| (*(*out).data.add(i)).0 as *mut TableObject);
            assert_eq!(table::index(map2).len(), 63);
            assert_eq!(table::index(set2).len(), 64);
            assert_eq!(table::index(record2).len(), 64);
            assert_eq!(table::index(small2).len(), 0, "a small table stays unindexed");
            for t in [map2, set2, record2, small2] {
                for i in 0..(*t).length {
                    if !table::live(t, i) {
                        continue;
                    }
                    let e = *(*t).entries.add(i as usize);
                    assert_eq!(table::find(t, e.key), Some(i), "cloned key not found through the index");
                    if t == set2 {
                        assert_eq!(e.key, e.value);
                    }
                }
            }
            for (i, &key) in keys.iter().enumerate() {
                assert!(table::find(map2, key).is_none(), "a source key {i} must not alias its clone");
                assert!(table::find(set2, key).is_none());
            }
            // The Record's values are the same cloned cells as the Set's keys (one memo).
            for i in 0..(*record2).length {
                let v = (*(*record2).entries.add(i as usize)).value;
                assert!(table::find(set2, v).is_some());
            }
        }
    }

    /// ownership is decided per edge by the allocator's address map (`block_of`, O(1)), never by enumerating the
    /// source heap: a clone of a fixed graph does zero whole-heap walks of the source, whatever the heap size.
    #[test]
    fn clone_never_enumerates_the_source_heap() {
        use crate::{detached::tests::{cell, inline_bytes}, object::table, test_support::Program};
        let program = Program::new();
        let mut walks_of_payload = Vec::new();
        for decoys in [0usize, 256, 4096] {
            unsafe {
                let mut source = Isolate::new(&*program.info, 0).unwrap();
                let heap = &mut source.heap;
                for i in 0..decoys {
                    inline_bytes(heap, &[i as u8; 24]);
                }
                let map = table::new(heap, TYPE_MAP, Birth::NoZct);
                for i in 0..32 {
                    let v = Value(cell(heap, Value::number(i as f64)) as u64);
                    assert_eq!(table::set(heap, map, Value::number(i as f64), v), STATUS_OK);
                }
                let bytes = inline_bytes(heap, &[1, 2, 3]);
                let root = Value(cell(heap, Value(map as u64)) as u64);
                let walks = heap.allocator.whole_heap_walks.get();
                let payload = clone_value(heap, root, &[]).unwrap();
                assert_eq!(heap.allocator.whole_heap_walks.get(), walks, "clone walked the source heap ({decoys} decoys)");
                let list = [ObjectPtr::from_header(bytes.cast())];
                let moved = clone_value(heap, root, &list).unwrap();
                assert_eq!(heap.allocator.whole_heap_walks.get(), walks, "transfer clone walked the source heap");
                walks_of_payload.push(payload.pages.as_ref().unwrap().objects().count());
                drop((payload, moved));
            }
        }
        assert!(walks_of_payload.windows(2).all(|w| w[0] == w[1]), "payload depends on heap size: {walks_of_payload:?}");
    }

    /// adversarial ownership: an edge naming another isolate's object, a freed block of this heap, the interior of
    /// a live small or large object, or a misaligned address is refused with InvalidArgument, and nothing in the source
    /// changes (counts, the edge itself, a listed transfer's bytes).
    #[test]
    fn clone_refuses_foreign_freed_and_interior_edges_without_mutation() {
        use crate::{detached::tests::{cell, inline_bytes}, test_support::Program};
        let program = Program::new();
        unsafe {
            // Another heap's allocator (a Worker's isolate heap or a detached payload under construction).
            let mut foreign = Scope::with_program(ptr::null());
            let theirs = cell(&mut foreign.heap, VAL_TRUE);
            let mut source = Isolate::new(&*program.info, 0).unwrap();
            let heap = &mut source.heap;
            // Keep this page in its original size class. An empty page can be
            // reassigned to a holder, making the stale address a live object.
            let anchor = heap.allocate(TYPE_CAPTURED_SCALAR, 512, Birth::NoZct);
            assert!(!anchor.is_null());
            let freed = heap.allocator.allocate(512);
            (*freed).type_and_flags |= TYPE_CAPTURED_VALUE.0;
            assert_eq!(crate::allocator::page_of(anchor), crate::allocator::page_of(freed));
            heap.allocator.free(freed);
            assert!(!heap.allocator.owns_object(freed));
            let small = cell(heap, VAL_TRUE);
            let large = inline_bytes(heap, &[7u8; 256 * 1024]).cast::<ObjectHeader>();
            assert!(heap.allocator.owns_object(large));
            heap.allocator.set_guarded(true);
            let retired = heap.allocator.allocate(1000);
            (*retired).type_and_flags |= TYPE_CAPTURED_VALUE.0;
            heap.allocator.free(retired);
            assert!(!heap.allocator.owns_object(retired));
            let edges = [
                ("a protected retired block", retired as u64),
                ("another isolate's object", theirs as u64),
                ("a freed block", freed as u64),
                ("a small object's interior", small.add(1) as u64),
                ("a large object's interior", large.cast::<u8>().add(4096) as u64),
                ("a misaligned address", small as u64 + 4),
            ];
            for (what, edge) in edges {
                let holder = cell(heap, VAL_UNDEFINED);
                let root = Value(cell(heap, Value(holder as u64)) as u64);
                let bytes = inline_bytes(heap, &[9, 8, 7]);
                // Last: a collection at an allocation would follow it.
                holder.add(1).cast::<Value>().write(Value(edge));
                let counts = |h: *mut ObjectHeader| (*h).ref_count;
                let before = (counts(holder), counts(small), counts(theirs), heap.allocator.block_count());
                for transfer in [false, true] {
                    let list = [ObjectPtr::from_header(bytes.cast())];
                    let list: &[_] = if transfer { &list } else { &[] };
                    let result = clone_value(heap, root, list);
                    assert!(matches!(result, Err(Error::InvalidArgument)), "{what}: not refused");
                    assert_eq!(holder.add(1).cast::<Value>().read(), Value(edge), "{what}: edge rewritten");
                    assert!(matches!((*bytes).source, BytesSource::Inline), "{what}: transfer committed");
                    assert_eq!((*bytes).length, 3);
                    assert_eq!(
                        (counts(holder), counts(small), counts(theirs), heap.allocator.block_count()),
                        before,
                        "{what}: source mutated"
                    );
                }
                // Detach the bad edge so the heap tears down cleanly.
                holder.add(1).cast::<Value>().write(VAL_UNDEFINED);
            }
        }
    }
}
