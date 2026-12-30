//! Deferred reference counting. Stack roots are deliberately not counted.
use crate::{
    gc::trace::{ArrayStorage, Trace, Visitor},
    heap::Heap,
    isolate::Isolate,
};
use core::{mem, ptr};
use lith_abi::*;

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Birth {
    Normal = BIRTH_REGISTER_ZCT,
    NoZct = BIRTH_SKIP_ZCT,
}
impl Birth {
    #[inline(always)]
    pub fn from_raw(raw: u32) -> Option<Self> {
        match raw {
            BIRTH_REGISTER_ZCT => Some(Self::Normal),
            BIRTH_SKIP_ZCT => Some(Self::NoZct),
            _ => None,
        }
    }
}
/// # Safety
/// A heap Value must designate a live object. HF_STATIC headers may be RO;
/// every other header must be writable, including immortal count baselines.
#[inline(always)]
pub unsafe fn retain(value: Value) {
    if !value.is_heap_ref() {
        return;
    }
    let header = value.as_ptr::<ObjectHeader>();
    // Keep count loads/stores the same width. Mixed 64-bit reads / 32-bit
    // writes inhibit store forwarding on the measured AArch64 allocation path.
    // HF_STATIC must be checked before any store: literals may be read-only.
    if (*header).type_and_flags & HF_STATIC == 0 {
        // At saturation we no longer know the number of owners. Pin forever.
        (*header).ref_count = (*header).ref_count.min(IMMORTAL_COUNT - 1) + 1;
    }
}
#[inline(always)]
unsafe fn decrement<const C_ENTRY: bool>(value: Value) -> *mut ObjectHeader {
    if !value.is_heap_ref() {
        return ptr::null_mut();
    }
    let header = value.as_ptr::<ObjectHeader>();
    if (*header).type_and_flags & HF_STATIC != 0 {
        return ptr::null_mut();
    }
    let rc = (*header).ref_count;
    if rc >= IMMORTAL_COUNT {
        return ptr::null_mut();
    }
    if rc == 0 {
        if C_ENTRY {
            assert_counted_c(rc);
        } else {
            assert_counted(rc);
        }
    }
    let count = rc - 1;
    (*header).ref_count = count;
    if count == 0 {
        header
    } else {
        ptr::null_mut()
    }
}
// Keep the assertion's formatting and operands out of every inlined release.
#[cold]
#[inline(never)]
fn assert_counted(rc: u32) {
    assert_ne!(rc, 0, "RC underflow");
}
// Only the inlinable extern "C" entries already abort on unwind. Keep their
// panic landing pads here, outside the bitcode copied into every caller.
// External linkage makes extractInlinable import only their declarations.
// Rust callers must still be able to catch the original panic.
#[doc(hidden)]
#[cold]
#[inline(never)]
pub extern "C" fn assert_counted_c(rc: u32) {
    assert_counted(rc);
}
/// # Safety
/// Own one counted reference to value; its heap is exclusively accessible here.
#[inline(always)]
pub unsafe fn release(heap: &mut Heap, value: Value) {
    release_impl::<false>(heap, value);
}
#[inline(always)]
unsafe fn release_impl<const C_ENTRY: bool>(heap: &mut Heap, value: Value) -> bool {
    let header = decrement::<C_ENTRY>(value);
    if !header.is_null() {
        zct_enter_impl::<C_ENTRY>(heap, header);
    }
    !header.is_null()
}
/// Pin is exactly one external count; it is not a separate root/handle table.
#[inline(always)]
pub unsafe fn pin(value: Value) {
    retain(value);
}
/// True when this pin held the last count, even if the object was already in the ZCT.
#[inline(always)]
pub unsafe fn unpin(heap: &mut Heap, value: Value) -> bool {
    release_impl::<false>(heap, value)
}
/// # Safety
/// A newly allocated writable object (or an already immortal/static object).
#[inline(always)]
pub unsafe fn immortal(object: *mut ObjectHeader) {
    if (*object).type_and_flags & HF_STATIC == 0 {
        (*object).ref_count = IMMORTAL_COUNT;
    }
}
/// # Safety
/// Object is live and initialized, owned by heap or by the validated pages
/// being attached immediately after registration.
#[inline(always)]
pub unsafe fn zct_enter(heap: &mut Heap, object: *mut ObjectHeader) {
    zct_enter_impl::<false>(heap, object);
}
#[inline(always)]
unsafe fn zct_enter_impl<const C_ENTRY: bool>(heap: &mut Heap, object: *mut ObjectHeader) {
    if !heap.collects() || (*object).ref_count != 0 || (*object).type_and_flags & (HF_IN_ZCT | HF_STATIC) != 0
    {
        return;
    }
    (*object).type_and_flags = enqueue_zero::<C_ENTRY>(heap, object, (*object).type_and_flags);
}
#[inline(always)]
fn enqueue_zero<const C_ENTRY: bool>(heap: &mut Heap, object: *mut ObjectHeader, flags: u32) -> u32 {
    let zct = &mut heap.gc.zct;
    if zct.len() == zct.capacity() {
        if C_ENTRY {
            push_full_zct_c(zct, object);
        } else {
            push_full_zct(zct, object);
        }
    } else {
        // The capacity check above subsumes Vec::push's growth check.
        zct.push(object);
    }
    flags | HF_IN_ZCT
}
// Birth and last release are hot. Only growth of the reusable buffer is cold.
#[cold]
#[inline(never)]
fn push_full_zct(zct: &mut Vec<*mut ObjectHeader>, object: *mut ObjectHeader) {
    zct.push(object);
}
#[doc(hidden)]
#[cold]
#[inline(never)]
pub extern "C" fn push_full_zct_c(zct: &mut Vec<*mut ObjectHeader>, object: *mut ObjectHeader) {
    push_full_zct(zct, object);
}
#[inline(always)]
pub unsafe fn birth(heap: &mut Heap, object: *mut ObjectHeader, policy: Birth) {
    if !heap.collects() || (*object).ref_count >= IMMORTAL_COUNT || (*object).type_and_flags & HF_STATIC != 0
    {
        return;
    }
    register_birth(
        heap,
        object,
        policy,
        (*object).type_and_flags,
        (*object).ref_count,
    );
}
/// Initialize a fresh allocator block. Its only possible flags are LARGE
/// and, when its birth was sampled, NUMBERED; it has no counts or table entries yet. Registration cannot collect,
/// so publish the type and the registration flag in one header store.
#[inline(always)]
pub(crate) unsafe fn init_birth(heap: &mut Heap, object: *mut ObjectHeader, id: TypeId, policy: Birth) {
    let flags = id.0 | ((*object).type_and_flags & (HF_LARGE_BLOCK | HF_NUMBERED));
    if heap.collects() {
        register_birth(heap, object, policy, flags, 0);
    } else {
        (*object).type_and_flags = flags;
    }
}
#[inline(always)]
unsafe fn register_birth(
    heap: &mut Heap,
    object: *mut ObjectHeader,
    policy: Birth,
    mut flags: u32,
    count: u32,
) {
    if matches!(policy, Birth::Normal) {
        if count == 0 && flags & HF_IN_ZCT == 0 {
            flags = enqueue_zero::<false>(heap, object, flags);
        }
    } else {
        heap.gc.unregistered_births = heap.gc.unregistered_births.saturating_add(1);
    }
    (*object).type_and_flags = flags;
}

use super::{kernel::Header, roots::RootSnapshot};
#[inline(always)]
pub(super) unsafe fn header(p: *mut ObjectHeader) -> Header {
    let flags = (*p).type_and_flags;
    Header {
        is_static: flags & HF_STATIC != 0,
        rc: (*p).ref_count as u64,
        in_zct: flags & HF_IN_ZCT != 0,
    }
}
#[inline(always)]
pub(super) unsafe fn apply(p: *mut ObjectHeader, old: Header, next: Header) {
    if old.is_static {
        // Compare by value: taking references for formatting forces both
        // transition records onto the stack even for non-static entries.
        assert!(old == next, "GC transition changed a static header");
        return;
    }
    if old.rc != next.rc {
        (*p).ref_count = u32::try_from(next.rc).unwrap();
    }
    if old.in_zct != next.in_zct {
        (*p).type_and_flags ^= HF_IN_ZCT;
    }
}

struct CascadeRelease<'a, T> {
    remaining: &'a mut usize,
    trace: &'a T,
    roots: &'a RootSnapshot,
    heap: &'a mut Heap,
}
unsafe impl<T: Trace> Visitor for CascadeRelease<'_, T> {
    #[inline(always)]
    unsafe fn visit(&mut self, slot: *mut Value) {
        let v = slot.read();
        if !v.is_heap_ref() {
            return;
        }
        let child = v.as_ptr::<ObjectHeader>();
        let h = header(child);
        if h.is_static || h.rc >= u64::from(IMMORTAL_COUNT) {
            return;
        }
        assert!(h.rc > 0, "unbalanced cascade");
        let step = if h.rc == 1 {
            super::kernel::step_cascade_child(h, self.roots.contains(child))
        } else {
            super::kernel::step_cascade_child(h, false)
        };
        apply(child, h, step.next);
        // Keep deferred children unregistered until the old snapshot (including
        // their tombstones) is gone. finish_kept issues fresh tickets.
        if step.keep || (step.enqueue && *self.remaining == 0) {
            self.heap.gc.kept.push(child);
        } else if step.enqueue {
            *self.remaining -= 1;
            if super::collect::retire_plain_leaf(self.heap, child, self.trace) { return; }
            if let Some(slots) = plain_slots(self.heap, child, self.trace) {
                if empty_slots(child, slots) {
                    super::collect::free_slots(self.heap, child);
                    return;
                }
            }
            self.heap.gc.work.push(child);
        }
    }
}

#[inline(always)]
unsafe fn plain_slots<T: Trace>(heap: &Heap, p: *mut ObjectHeader, trace: &T) -> Option<core::ops::Range<u32>> {
    if super::collect::plain_generated(heap, p) {
        trace.plain_slots((*p).type_id())
    } else {
        None
    }
}

// A plain all-null row owns no edges or resources. Inspect short rows
// together to avoid a branch per slot. Never read a closure's code word.
#[inline(always)]
unsafe fn empty_slots(p: *mut ObjectHeader, slots: core::ops::Range<u32>) -> bool {
    let base = p.add(1).cast::<Value>();
    let start = slots.start as usize;
    let is_null = |i| base.add(i).read() == VAL_NULL;
    match slots.len() {
        2 => is_null(start) & is_null(start + 1),
        3 => is_null(start) & is_null(start + 1) & is_null(start + 2),
        _ => slots.into_iter().all(|i| is_null(i as usize)),
    }
}

/// Sweep a frozen snapshot and consume each cascade before advancing to
/// the next candidate. A cleared registration is a readable tombstone.
pub(super) unsafe fn sweep<T: Trace>(heap: &mut Heap, zero: &[*mut ObjectHeader], trace: &T, roots: &RootSnapshot, mut remaining: usize) {
    debug_assert!(heap.gc.reclaiming && heap.gc.work.is_empty());
    for (index, &p) in zero.iter().enumerate() {
        if remaining == 0 {
            // resume_batch: only still-registered tickets cross the snapshot boundary.
            heap.gc.zct.extend(zero[index..].iter().copied().filter(|p| (**p).type_and_flags & HF_IN_ZCT != 0));
            break;
        }
        if (*p).type_and_flags & HF_IN_ZCT == 0 {
            continue;
        }
        let h = header(p);
        // Most births gained an owner before this checkpoint. Keep the
        // counted transition independent of the root lookup and cascade so
        // the generated step folds to just clearing the registration bit.
        if h.rc != 0 {
            let step = super::kernel::step_zct_sweep(h, false);
            debug_assert!(!step.keep && !step.enqueue);
            apply(p, h, step.next);
            heap.gc.debug.stats.zct_live += 1;
            continue;
        }
        let step = super::kernel::step_zct_sweep(h, roots.contains(p));
        apply(p, h, step.next);
        if step.keep {
            heap.gc.kept.push(p);
        } else if step.enqueue {
            remaining -= 1;
            // A leaf at the head of a cascade needs no worklist either.
            if !super::collect::retire_plain_leaf(heap, p, trace) {
                drain(heap, p, trace, roots, &mut remaining);
            }
        } else {
            heap.gc.debug.stats.zct_live += 1;
        }
    }
}

/// # Safety
/// Root is zero-count garbage. The root snapshot must be complete.
/// Trace must honor its owning-edge/private-storage contract. Never reenter GC.
#[inline(always)]
pub unsafe fn dispose<T: Trace>(heap: &mut Heap, root: *mut ObjectHeader, trace: &T, roots: &RootSnapshot) {
    if heap.gc.flags & super::debug::NOFREE != 0 {
        return;
    }
    debug_assert!((*root).ref_count == 0);
    // During collection the caller already holds the reclaiming guard.
    // A leaf cannot add work, so retire it directly in the snapshot loop.
    if heap.gc.reclaiming && trace.is_leaf_header(root) {
        super::collect::free(heap, root, trace);
    } else {
        cascade(heap, root, trace, roots);
    }
}
#[inline(never)]
unsafe fn cascade<T: Trace>(heap: &mut Heap, root: *mut ObjectHeader, trace: &T, roots: &RootSnapshot) {
    let was_reclaiming = heap.gc.reclaiming;
    heap.gc.reclaiming = true;
    let mut unlimited = usize::MAX;
    drain(heap, root, trace, roots, &mut unlimited);
    // Outside a snapshot the old child entries are still in the live
    // queue even though the cascade consumed their registration bits.
    if !was_reclaiming && !heap.gc.zct.is_empty() {
        heap.allocator.zct_invalidated = true;
    }
    heap.gc.reclaiming = was_reclaiming;
}
#[inline(never)]
unsafe fn drain<T: Trace>(heap: &mut Heap, root: *mut ObjectHeader, trace: &T, roots: &RootSnapshot, remaining: &mut usize) {
    // GC cannot reenter here. Visit the root directly so a leaf needs no
    // worklist allocation. Only children reaching zero use the LIFO stack.
    debug_assert!(heap.gc.work.is_empty());
    let mut object = root;
    loop {
        let slots = plain_slots(heap, object, trace);
        let mut visitor = CascadeRelease { heap, roots, trace, remaining };
        if let Some(mut slots) = slots {
            // The extension slot of ordinary objects is usually null.
            if !slots.is_empty() && object.add(1).cast::<Value>().add(slots.start as usize).read() == VAL_NULL {
                slots.start += 1;
            }
            super::trace::visit_dense(object, slots, &mut visitor);
            super::collect::free_slots(heap, object);
        } else {
            drain_other(object, &mut visitor);
        }
        let Some(next) = heap.gc.work.pop() else { break };
        object = next;
    }
}
#[inline(never)]
unsafe fn drain_other<T: Trace>(object: *mut ObjectHeader, visitor: &mut CascadeRelease<'_, T>) {
    visitor.trace.trace(object, visitor);
    super::collect::free(visitor.heap, object, visitor.trace);
}

/// Re-register deferred children and surviving stack roots at the end of the collection (old zkeep).
/// # Safety
/// All snapshots have been consumed, and the kept objects
/// are still live. G calls this after finish_dead_large, before resetting policy.
pub unsafe fn finish_kept(heap: &mut Heap) {
    let mut kept = mem::take(&mut heap.gc.kept);
    for object in kept.drain(..) {
        zct_enter(heap, object);
    }
    heap.gc.kept = kept;
}
/// # Safety
/// All collection snapshots have been consumed. Removes live-table tombstones
/// before returning large storage to lithalloc; G must not keep private aliases.
pub unsafe fn finish_dead_large(heap: &mut Heap) {
    match heap.gc.dead_large.len() {
        0 => return,
        1 => {
            let object = heap.gc.dead_large[0];
            heap.gc.zct.retain(|p| *p != object);
        }
        _ => {
            // One ZCT pass for all dead blocks (was one pass per block). Compare
            // addresses only: stale entries may designate freed small blocks.
            // Sort a copy so blocks still return to lithalloc in retire order.
            let mut dead = heap.gc.dead_large.clone();
            dead.sort_unstable();
            heap.gc.zct.retain(|p| dead.binary_search(p).is_err());
        }
    }
    for object in heap.gc.dead_large.drain(..) {
        heap.allocator.free(object);
    }
}
#[inline(always)]
pub unsafe fn allocate_slots(heap: &mut Heap, ty: TypeId, slots: u32, policy: Birth) -> *mut ObjectHeader {
    heap.allocate(ty, OFF_SLOTS as usize + slots as usize * mem::size_of::<Slot>(), policy)
}
/// Short arrays share one aligned block with their elements. Allocation of backing
/// storage is quiet because the newly allocated owner is not yet initialized.
pub unsafe fn allocate_array(heap: &mut Heap, ty: TypeId, length: u32, policy: Birth) -> *mut ObjectHeader {
    allocate_array_prefix(heap, ty, length, length, policy)
}

/// Only boxed arrays may leave an implicit undefined suffix. Capacity includes
/// alignment padding, so initialize every slot the inline bounds check can reach.
pub unsafe fn allocate_array_prefix(
    heap: &mut Heap, ty: TypeId, logical: u32, length: u32, policy: Birth,
) -> *mut ObjectHeader {
    debug_assert!(length <= logical && (ty == TYPE_VALUE_ARRAY || length == logical));
    if !(TYPE_VALUE_ARRAY.0..=TYPE_NUMBER_ARRAY.0).contains(&ty.0) {
        return ptr::null_mut();
    }
    let element = mem::size_of::<Value>();
    let inline = length <= ARRAY_INLINE_MAX;
    let capacity = if length <= ARRAY_EMPTY_INLINE_CAP {
        ARRAY_EMPTY_INLINE_CAP
    } else {
        length.saturating_add(length & 1)
    };
    let bytes = capacity as usize * element;
    let prefix = mem::size_of::<ArrayObject<Value>>();
    let object = heap.allocate(ty, prefix + if inline { bytes } else { 0 }, policy);
    if object.is_null() {
        return object;
    }
    let array = object.cast::<ArrayObject<Value>>();
    let data = if inline {
        object.cast::<u8>().add(prefix)
    } else {
        let rounded = bytes.div_ceil(8) * 8;
        let storage = heap.allocator.allocate(mem::size_of::<ArrayStorage>() + rounded);
        if storage.is_null() {
            // No intervening safepoint or birth. Roll back the registration
            // before this address can become a different allocation.
            if heap.collects() && matches!(policy, Birth::NoZct) {
                heap.gc.unregistered_births -= 1;
            } else if heap.gc.zct.last() == Some(&object) {
                heap.gc.zct.pop();
            }
            if ty == TYPE_VALUE_ARRAY {
                heap.gc.resize_charge(heap.allocator.allocation_size(object), 0);
            }
            heap.allocator.free(object);
            return ptr::null_mut();
        }
        if ty == TYPE_VALUE_ARRAY {
            heap.gc.resize_charge(0, heap.allocator.allocation_size(storage));
        }
        (*storage).type_and_flags |= TYPE_ARRAY_STORAGE.0;
        (*storage).ref_count = (rounded / 8) as u32;
        (*storage.cast::<ArrayStorage>()).owner = object;
        (*array).storage = ObjectPtr::from_header(storage);
        storage.cast::<u8>().add(mem::size_of::<ArrayStorage>())
    };
    (*array).ext = VAL_NULL;
    (*array).length = logical;
    (*array).capacity = capacity;
    (*array).data = data.cast();
    if ty == TYPE_VALUE_ARRAY {
        let initial = VAL_UNDEFINED.0;
        for i in 0..logical.min(capacity) as usize {
            data.cast::<u64>().add(i).write(initial);
        }
    }
    object
}

// Keep LLVM alwaysinline for post-link optimization. The pinned nightly emits
// an exported-function lint although the attribute is present in its bitcode.
#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_gc_alloc(
    iso: *mut lith_abi::Isolate,
    type_id: TypeId,
    slots: u32,
    birth: u32,
) -> ObjectPtr<ObjectHeader> {
    let Some(policy) = Birth::from_raw(birth) else {
        return ObjectPtr::null();
    };
    super::collect::install(&mut (*iso.cast::<Isolate>()).heap);
    ObjectPtr::from_header(allocate_slots(
        &mut (*iso.cast::<Isolate>()).heap,
        type_id,
        slots,
        policy,
    ))
}
#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_gc_retain(object: Value) {
    retain(object);
}
#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_gc_release(iso: *mut lith_abi::Isolate, object: Value) {
    release_impl::<true>(&mut (*iso.cast::<Isolate>()).heap, object);
}
#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_gc_pin(_iso: *mut lith_abi::Isolate, object: ObjectPtr<ObjectHeader>) {
    pin(object.value());
}
#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_gc_unpin(iso: *mut lith_abi::Isolate, object: ObjectPtr<ObjectHeader>) {
    release_impl::<true>(&mut (*iso.cast::<Isolate>()).heap, object.value());
}
const _: LithrtGcAllocFn = lithrt_gc_alloc;
const _: LithrtGcRetainFn = lithrt_gc_retain;
const _: LithrtGcReleaseFn = lithrt_gc_release;
const _: LithrtGcPinFn = lithrt_gc_pin;
const _: LithrtGcUnpinFn = lithrt_gc_unpin;

#[cfg(test)]
mod tests;
