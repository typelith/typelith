use super::{
    collect::{self, Strength},
    count::{self, Birth},
    debug,
    roots::{Index, Roots},
    trace::{ArrayStorage, CompiledTrace, Trace, Visitor},
    weak,
};
use crate::{
    allocator::Allocator,
    heap::{Heap, Mode},
};
use std::vec::Vec;
use core::ptr;
use lith_abi::*;

fn heap() -> Heap {
    Heap::new(Mode::Isolate, ptr::null())
}
fn value(p: *mut ObjectHeader) -> Value {
    Value(p as u64)
}
struct Graph;
unsafe impl Trace for Graph {
    unsafe fn is_leaf_header(&self, p: *mut ObjectHeader) -> bool {
        (*p).type_id() == TYPE_ASCII_STRING && (*p).type_and_flags & HF_SHARED_ASCII == 0
    }
    unsafe fn trace<V: Visitor>(&self, p: *mut ObjectHeader, v: &mut V) {
        if (*p).type_id() == TypeId(22) {
            v.visit(p.add(1).cast());
            v.visit(p.add(1).cast::<Value>().add(1));
        } else {
            CompiledTrace::EMPTY.trace(p, v);
        }
    }
    unsafe fn dispose(&self, p: *mut ObjectHeader, a: &mut Allocator) {
        if (*p).type_id() != TypeId(22) {
            CompiledTrace::EMPTY.dispose(p, a);
        }
    }
}
unsafe fn node(h: &mut Heap, birth: Birth) -> *mut ObjectHeader {
    count::allocate_slots(h, TypeId(22), 2, birth)
}
unsafe fn edge(from: *mut ObjectHeader, i: usize, to: *mut ObjectHeader) {
    from.add(1).cast::<Value>().add(i).write(value(to));
    count::retain(value(to));
}
unsafe fn run(h: &mut Heap, strength: Strength, roots: &[usize]) {
    let roots = Roots::from_words(h, roots);
    collect::collect_with_roots(h, &Graph, strength, roots);
}
unsafe fn cycle(h: &mut Heap, birth: Birth) -> (*mut ObjectHeader, *mut ObjectHeader) {
    let a = node(h, birth);
    let b = node(h, birth);
    edge(a, 0, b);
    edge(b, 0, a);
    (a, b)
}
#[test]
fn compiled_zct_retires_leaf_storage_but_traces_utf8_cache() {
    use crate::object::string;
    unsafe {
        let mut h = heap();
        let trace = super::trace::CompiledTrace::new(&h);
        let ascii = string::from_ascii(&mut h, b"live", Birth::Normal);
        let text = string::from_utf8(&mut h, "é".as_bytes(), Birth::Normal);
        let cache = string::flat(&mut h, text);
        assert_eq!((*cache).header.ref_count, 1);
        let array = count::allocate_array(&mut h, TYPE_NUMBER_ARRAY, 1000, Birth::Normal);
        assert!(!(*array.cast::<ArrayObject<Value>>()).storage.0.is_null());

        let roots = Roots::from_words(&mut h, &[ascii as usize]);
        collect::collect_with_roots(&mut h, &trace, Strength::Zct, roots);
        // The numeric array owns private backing storage. The UTF-8 owner
        // must release its counted cache even though the cache itself is a leaf.
        assert_eq!(h.allocator.objects().count(), 1);
        assert_eq!(h.gc.zct, [ascii.cast::<ObjectHeader>()]);
        let roots = Roots::from_words(&mut h, &[]);
        collect::collect_with_roots(&mut h, &trace, Strength::Zct, roots);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn deferred_zct_and_single_stack_root() {
    unsafe {
        let mut h = heap();
        let mut owner = node(&mut h, Birth::Normal);
        for _ in 0..collect::RECLAIM_MAX {
            let child = node(&mut h, Birth::Normal);
            edge(owner, 0, child);
            owner = child;
        }
        let tail = node(&mut h, Birth::Normal);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.objects().count(), 2);
        assert_eq!(h.gc.zct, [tail, owner]);
        run(&mut h, Strength::Zct, &[owner as usize]);
        assert!(h.gc.zct.contains(&owner));
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
    unsafe {
        let mut h = heap();
        let (a, b) = cycle(&mut h, Birth::Normal);
        let leaf = crate::object::string::from_ascii(&mut h, b"shared", Birth::Normal).cast();
        edge(a, 1, leaf);
        edge(b, 1, leaf);
        let mut roots = Roots::default();
        roots.mark(leaf);
        collect::collect_with_roots(&mut h, &Graph, Strength::Full, roots);
        assert_eq!(h.gc.policy.last_objects, 1);
        assert_eq!(h.gc.zct, [leaf]);
        assert_eq!((*leaf).ref_count, 0);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
    unsafe {
        let mut h = heap();
        let child = node(&mut h, Birth::Normal);
        let root = node(&mut h, Birth::Normal);
        edge(root, 0, child);
        edge(root, 1, child);
        run(&mut h, Strength::Zct, &[root as usize]);
        assert_eq!(h.allocator.objects().count(), 2);
        assert_eq!((*child).ref_count, 2);
        run(&mut h, Strength::Zct, &[child as usize]);
        assert_eq!((*root).type_id(), TYPE_NONE);
        assert_eq!((*child).ref_count, 0);
        assert_eq!(h.gc.zct, [child]);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn full_collects_cycles_unregistered_births_but_respects_pins() {
    unsafe {
        let mut h = heap();
        let (a, b) = cycle(&mut h, Birth::NoZct);
        count::pin(value(a));
        run(&mut h, Strength::Full, &[]);
        assert_eq!((*a).ref_count, 2);
        assert_eq!((*b).ref_count, 1);
        count::unpin(&mut h, value(a));
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        node(&mut h, Birth::NoZct);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.objects().count(), 1);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 0);
        assert_eq!(h.gc.debug.stats.zero_garbage, 1);
    }
}
#[test]
fn cycles_through_pinned_outside_object_and_immortal_globals_survive() {
    unsafe {
        let mut h = heap();
        let outside = node(&mut h, Birth::Normal);
        let (a, b) = cycle(&mut h, Birth::Normal);
        edge(outside, 0, a);
        edge(b, 1, outside);
        count::pin(value(outside));
        run(&mut h, Strength::Full, &[]);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 3);
        count::unpin(&mut h, value(outside));
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 0);
        let global = node(&mut h, Birth::Normal);
        count::immortal(global);
        let (a, _) = cycle(&mut h, Birth::Normal);
        edge(global, 0, a);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 3);
        assert_eq!((*global).ref_count, IMMORTAL_COUNT);
    }
}
#[test]
fn full_trial_delete_restores_duplicate_edges_and_drops_outside_edges() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_CANDIDATES);
        let outside = node(&mut h, Birth::Normal);
        let (a, b) = cycle(&mut h, Birth::Normal);
        edge(a, 1, b);
        edge(b, 1, outside);
        run(&mut h, Strength::Full, &[a as usize]);
        assert_eq!((*a).ref_count, 1);
        assert_eq!((*b).ref_count, 2);
        assert_eq!((*outside).ref_count, 1);
        assert!(h.gc.policy.idle_full_owed);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 0);
        let outside = node(&mut h, Birth::Normal);
        let (a, b) = cycle(&mut h, Birth::Normal);
        edge(a, 1, outside);
        edge(b, 1, outside);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 0);
    }
}
#[test]
fn stack_only_self_cycle_repeatedly_owes_idle() {
    unsafe {
        let mut h = heap();
        let p = node(&mut h, Birth::Normal);
        edge(p, 0, p);
        for _ in 0..2 {
            run(&mut h, Strength::Full, &[p as usize]);
            assert!(h.gc.policy.idle_full_owed);
            assert_eq!((*p).ref_count, 1);
        }
        run(&mut h, Strength::Full, &[p as usize]);
        assert!(h.gc.kept.is_empty());
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn full_preserves_stack_root_reached_by_dead_cycle_then_requeues_it() {
    unsafe {
        let mut h = heap();
        let target = node(&mut h, Birth::Normal);
        let (a, _) = cycle(&mut h, Birth::Normal);
        edge(a, 1, target);
        run(&mut h, Strength::Full, &[target as usize]);
        assert_eq!(h.allocator.objects().collect::<Vec<_>>(), [target]);
        assert_eq!((*target).ref_count, 0);
        assert_eq!(h.gc.zct, [target]);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn resolve_interiors_boundaries_range_sorting_and_storage_owners() {
    unsafe {
        let mut h = heap();
        let small = node(&mut h, Birth::Normal);
        let large = h.allocate(TYPE_CAPTURED_SCALAR, 900, Birth::Normal);
        let array = count::allocate_array(&mut h, TYPE_VALUE_ARRAY, 2000, Birth::Normal);
        let a = &*array.cast::<ArrayObject<Value>>();
        let storage = a.storage.0;
        let index = Index::new(&h.allocator);
        assert_eq!(index.resolve(small as usize + 12), Some(small));
        assert_eq!(index.resolve(large as usize - 16), Some(large));
        assert_eq!(index.resolve(large as usize + 900), Some(large));
        assert_eq!(index.resolve(a.data.add(1700) as usize), Some(array));
        assert_eq!((*storage.cast::<ArrayStorage>()).owner, array);
        assert_eq!(index.resolve(1), None);
        run(
            &mut h,
            Strength::Zct,
            &[
                small as usize - 4096,
                large as usize + 900,
                a.data.add(2000) as usize,
            ],
        );
        assert_eq!(h.allocator.objects().count(), 4);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.gc.dead_large.is_empty());
    }
}
#[test]
fn caught_throw_keeps_first_stack_only_until_key_dies() {
    unsafe {
        let mut h = heap();
        let target = value(node(&mut h, Birth::Normal));
        weak::remember_throw(&mut h, target, &[42, 24]);
        weak::remember_throw(&mut h, target, &[99]);
        weak::remember_throw(&mut h, VAL_UNDEFINED, &[77]);
        assert_eq!(weak::throw_pcs(&h, target).unwrap(), &[42, 24]);
        assert_eq!(weak::throw_pcs(&h, VAL_UNDEFINED), None);
        run(&mut h, Strength::Zct, &[]);
        assert!(h.gc.weak.empty());
        assert_eq!(h.gc.cyclic_live_bytes, 0);
    }
}
#[test]
fn weak_cells_keep_during_job_and_clear_after_collection() {
    unsafe {
        let mut h = heap();
        let target = node(&mut h, Birth::Normal);
        let c = weak::cell(&mut h, value(target), Birth::Normal);
        count::pin(c);
        assert_eq!(weak::cell(&mut h, value(target), Birth::Normal), c);
        assert_eq!(weak::deref(&mut h, c), value(target));
        assert_eq!(weak::deref(&mut h, c), value(target));
        assert_eq!((*target).ref_count, 1);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(weak::peek(&h,c), value(target));
        weak::clear_kept(&mut h);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(weak::peek(&h,c), VAL_UNDEFINED);
        assert_eq!(weak::deref(&mut h, c), VAL_UNDEFINED);
        count::unpin(&mut h, c);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn weak_keys_reject_value_equality_and_internal_blocks() {
    // C28 ①: BigInt and lossless 64-bit boxes compare by value (a fresh box of the same value
    // must not find the entry), capture cells and storage are never JS values; std turns a
    // false `is_key` into TypeError for WeakMap / WeakSet / WeakRef / FinalizationRegistry.
    unsafe {
        let mut h = heap();
        for id in [
            TYPE_BIGINT,
            TYPE_BOXED_I64,
            TYPE_CAPTURED_SCALAR,
            TYPE_CAPTURED_VALUE,
            TYPE_ARRAY_STORAGE,
            TYPE_ASCII_STRING,
            TYPE_UTF16_STRING,
            TYPE_UTF8_STRING,
            TYPE_NONE,
        ] {
            let mut block = Box::new([0u64; 4]);
            let header = block.as_mut_ptr().cast::<ObjectHeader>();
            header.write(ObjectHeader { ref_count: 1, type_and_flags: id.0 });
            let key = value(header);
            assert!(!weak::is_key(key, ptr::null()), "type {} accepted as a weak key", id.0);
            assert_eq!(weak::put(&mut h, VAL_UNDEFINED, key, VAL_TRUE), STATUS_INVALID_ARGUMENT);
            assert_eq!(weak::cell(&mut h, key, Birth::Normal), VAL_UNDEFINED);
            assert_eq!(weak::register(&mut h,VAL_UNDEFINED,key,VAL_TRUE,VAL_UNDEFINED), STATUS_INVALID_ARGUMENT);
            assert_eq!((*header).type_and_flags & HF_HAS_WEAK, 0, "type {} marked weak", id.0);
            assert_eq!(weak::lookup(&h,VAL_UNDEFINED,key).unwrap_or(VAL_UNDEFINED), VAL_UNDEFINED);
        }
        assert!(!h.gc.weak.observable());
        // Objects with identity stay keys: plain objects, Map / Set, opaque natives.
        for id in [TypeId(22), TYPE_MAP, TYPE_SET, TYPE_OPAQUE, TYPE_VALUE_ARRAY] {
            let mut block = Box::new([0u64; 4]);
            let header = block.as_mut_ptr().cast::<ObjectHeader>();
            header.write(ObjectHeader { ref_count: 1, type_and_flags: id.0 });
            assert!(weak::is_key(value(header), ptr::null()), "type {} rejected as a weak key", id.0);
        }
        // Non-heap values never are.
        for v in [VAL_NULL, VAL_UNDEFINED, VAL_TRUE, Value::number(42.)] {
            assert!(!weak::is_key(v, ptr::null()));
        }
    }
}
#[test]
fn weak_entries_are_counted_roots_finalizers_queued_in_registration_order() {
    unsafe {
        let mut h = heap();
        let target = node(&mut h, Birth::Normal);
        let e1 = node(&mut h, Birth::Normal);
        let e2 = node(&mut h, Birth::Normal);
        let entries = node(&mut h, Birth::Normal);
        assert_eq!(
            weak::put(&mut h, VAL_UNDEFINED, value(target), value(entries)),
            STATUS_OK
        );
        assert_eq!(weak::lookup(&h,VAL_UNDEFINED,value(target)).unwrap_or(VAL_UNDEFINED), value(entries));
        weak::register(&mut h,VAL_UNDEFINED,value(target),value(e1),value(e1));
        weak::register(&mut h,VAL_UNDEFINED,value(target),value(e2),VAL_UNDEFINED);
        assert!(weak::unregister(&mut h,VAL_UNDEFINED,value(e1)));
        weak::register(&mut h,VAL_UNDEFINED,value(target),value(e1),value(e1));
        run(&mut h, Strength::Full, &[]);
        assert!(h.gc.weak.pending());
        assert_eq!(weak::lookup(&h,VAL_UNDEFINED,value(target)).unwrap_or(VAL_UNDEFINED), VAL_UNDEFINED);
        assert_eq!(weak::fin_take(&mut h), value(e2));
        assert_eq!(weak::fin_take(&mut h), value(e1));
        assert_eq!(weak::fin_take(&mut h), VAL_UNDEFINED);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn full_does_not_reregister_an_entry_released_by_a_dead_weak_key() {
    unsafe {
        let mut h = heap();
        let (key, _) = cycle(&mut h, Birth::NoZct);
        let entries = node(&mut h, Birth::NoZct);
        assert_eq!(weak::put(&mut h, VAL_UNDEFINED, value(key), value(entries)), STATUS_OK);

        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.gc.zct.is_empty(), "full requeued the freed entry");
        run(&mut h, Strength::Zct, &[]);
    }
}

#[test]
fn ephemeron_reclaims_value_to_key_cycle_in_one_pass() {
    unsafe {
        let mut h = heap();
        let key = node(&mut h, Birth::Normal);
        let entry = node(&mut h, Birth::Normal);
        edge(entry, 0, key);
        weak::put(&mut h, VAL_UNDEFINED, value(key), value(entry));
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 0);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn debug_modes_nofree_poison_quarantine_and_stats() {
    unsafe {
        for flags in [
            debug::STRESS,
            debug::VERIFY,
            debug::STATS,
            debug::TRACE,
            debug::VERIFY_STACK,
            debug::VERIFY_CANDIDATES,
        ] {
            let mut h = heap();
            debug::set_flags(&mut h, flags);
            let p = node(&mut h, Birth::Normal);
            run(&mut h, Strength::Zct, &[]);
            assert_eq!((*p).type_id(), TYPE_NONE);
            if flags == debug::VERIFY_STACK {
                let poison = p.add(1).cast::<u64>().read();
                assert!(h.gc.debug.poison_hit(poison as usize));
                let bounds = crate::platform::stack::Bounds {
                    lower: 0x1000000,
                    upper: 0x2000000,
                };
                let fault = |address, stack_overflow| crate::platform::stack::Fault {
                    address,
                    stack_overflow,
                };
                assert!(h
                    .gc
                    .debug
                    .fault_message(bounds, fault(poison as usize, false))
                    .starts_with(b"lith: gc verify:"));
                assert!(h
                    .gc
                    .debug
                    .fault_message(bounds, fault(bounds.lower - 8, false))
                    .ends_with(b"call stack exhausted\n"));
                assert!(h
                    .gc
                    .debug
                    .fault_message(bounds, fault(0, true))
                    .ends_with(b"call stack exhausted\n"));
                assert!(h
                    .gc
                    .debug
                    .fault_message(bounds, fault(0, false))
                    .ends_with(b"segmentation fault\n"));
                assert!(h.gc.debug.quarantine_bytes > 0);
                h.gc.debug.quarantine_limit = 0;
                debug::trim(&mut h);
            } else if flags & (debug::STRESS | debug::VERIFY) != 0 {
                // Free-list linkage occupies the first payload word, tail stays poisoned.
                assert_eq!(
                    p.cast::<u8>().add(16).cast::<u64>().read(),
                    0xdddddddddddddddd
                );
            }
            assert_eq!(h.allocator.live_bytes, 0);
            assert_eq!(h.gc.debug.stats.freed, 1);
        }
        let mut h = heap();
        debug::set_flags(&mut h, debug::NOFREE);
        let p = node(&mut h, Birth::Normal);
        count::zct_enter(&mut h,p);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 1);
        debug::set_flags(&mut h, 0);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
#[should_panic(expected = "GC verification failed")]
fn quarantine_detects_write_after_free() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let p = node(&mut h, Birth::Normal);
        run(&mut h, Strength::Zct, &[]);
        p.add(1).cast::<u64>().write(7);
        h.gc.debug.quarantine_limit = 0;
        debug::trim(&mut h);
    }
}
#[test]
#[should_panic(expected = "GC verification failed")]
fn near_miss_reports_object_freed_with_rejected_derived_pointer() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let p = h.allocate(TYPE_CAPTURED_SCALAR, 900, Birth::Normal);
        run(&mut h, Strength::Zct, &[p as usize + 1100]);
    }
}
#[test]
fn quarantine_large_and_array_storage_finish_without_dangling_snapshots() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let a = count::allocate_array(&mut h, TYPE_VALUE_ARRAY, 1000, Birth::Normal);
        let p = h.allocate(TYPE_CAPTURED_SCALAR, 900, Birth::Normal);
        h.gc.zct.extend([a, p, a, p]);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 0);
        h.gc.debug.quarantine_limit = 0;
        debug::trim(&mut h);
        assert_eq!(h.allocator.live_bytes, 0);
        assert_eq!(h.allocator.large_count(), 0);
    }
}
#[test]
fn real_stack_slot_survives_register_spill_scan() {
    unsafe {
        let mut h = heap();
        let p = count::allocate_slots(&mut h, TYPE_CAPTURED_SCALAR, 1, Birth::Normal);
        let slot = p as usize; // no counted references
        core::hint::black_box(&slot);
        collect::collect_stack(&mut h, Strength::Full);
        assert_eq!(
            h.gc.stack_bounds,
            Some(crate::platform::stack::current_bounds().unwrap())
        );
        let p = core::hint::black_box(slot) as *mut ObjectHeader;
        assert_eq!((*p).type_id(), TYPE_CAPTURED_SCALAR);
        assert_eq!((*p).ref_count, 0);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn conservative_full_owes_the_next_idle_checkpoint_a_full() {
    unsafe {
        let mut h = heap();
        // An uncounted local holding a counted child: the ZCT settles it at idle.
        let local = node(&mut h, Birth::Normal);
        let child = node(&mut h, Birth::Normal);
        edge(local, 0, child);
        run(&mut h, Strength::Full, &[local as usize]);
        assert!(!h.gc.policy.idle_full_owed);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        // A (possibly false) stack word into a garbage cycle: the Full keeps it,
        // then the doubled threshold alone would never revisit it at idle.
        let (a, _) = cycle(&mut h, Birth::Normal);
        run(&mut h, Strength::Full, &[a as usize]);
        assert_eq!(h.allocator.objects().count(), 2);
        assert!(h.gc.policy.idle_full_owed);
        assert_eq!(h.gc.policy.choose(0, 0, 0, false), Strength::Zct);
        assert_eq!(h.gc.policy.choose(0, 0, 0, true), Strength::Full);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(!h.gc.policy.idle_full_owed);
    }
}
#[test]
fn policy_thresholds_and_leaf_pressure() {
    unsafe {
        let mut h = heap();
        for _ in 0..65546 {h.allocate(TYPE_ASCII_STRING,160,Birth::NoZct);}
        assert_eq!(h.gc.pressure(),0);
        run(&mut h,Strength::Full,&[]);
        assert!(h.allocator.page_count() * crate::allocator::PAGE_SIZE <= 4 << 20);
        assert_eq!(h.allocator.live_bytes,0);
        let mut policy=collect::Policy::new();
        assert_eq!(policy.choose(0,1,0,false),Strength::Zct);
        assert_eq!(policy.choose(0,collect::IDLE_MIN,0,true),Strength::Full);
        assert_eq!(policy.choose(collect::CYCLE_MIN,0,0,false),Strength::Full);
        assert_eq!(policy.choose(0, 0, debug::STRESS, true), Strength::Full);
        let live = 8 * collect::IDLE_MIN;
        policy.after_full(live, live);
        assert_eq!(policy.choose(0, live - 1, 0, true), Strength::Zct);
        assert_eq!(policy.choose(0, live, 0, true), Strength::Full);
        policy.idle_after = u64::MAX;
        assert_eq!(policy.choose(0, live, 0, true), Strength::Zct);
        assert_eq!(policy.choose(policy.full_threshold, live, 0, true), Strength::Full);
        policy.idle_full_owed = true;
        assert_eq!(policy.choose(0, 0, 0, true), Strength::Full);
    }
}

#[test]
fn full_checkpoint_validates_graph_once() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::STRESS | debug::VERIFY_CANDIDATES);
        cycle(&mut h, Birth::Normal);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.gc.debug.stats.collections, [0, 0, 1]);
        assert_eq!(h.gc.debug.stats.verified_candidates, 2);
        assert_eq!(h.gc.debug.stats.cycles, 2);
        assert!(h.gc.kept.is_empty());
        assert_eq!(h.allocator.live_bytes, 0);
    }
}

#[test]
fn full_policy_uses_survivors_after_deferred_large_frees() {
    unsafe {
        let mut h = heap();
        h.allocate(
            TYPE_CAPTURED_SCALAR,
            collect::CYCLE_MIN / 2 + 1024,
            Birth::NoZct,
        );
        let array = count::allocate_array(&mut h, TYPE_NUMBER_ARRAY, 2000, Birth::NoZct);
        count::pin(value(array));
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.gc.policy.full_threshold, collect::CYCLE_MIN);
        assert_eq!(h.gc.policy.last_objects, 1); // owner, not ArrayStorage
        assert!(h.gc.dead_large.is_empty());
        count::unpin(&mut h, value(array));
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}

#[test]
fn near_miss_ignores_free_slots_and_allocator_page_header() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let first = node(&mut h, Birth::Normal);
        let second = node(&mut h, Birth::Normal);
        count::dispose(&mut h,first,&Graph,&Roots::default());
        let index = Index::new(&h.allocator);
        debug::on_scan(&mut h.gc, &index, first as usize + 8, 0, false);
        let page = crate::allocator::page_of(second);
        debug::on_scan(&mut h.gc, &index, page as usize + 16, 0, false);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!((*second).type_id(), TYPE_NONE);
        assert_eq!(h.gc.debug.stats.near_misses, 0);
    }
}

/// A dead slot holding the lowered-isRef form (ref - HEAP_REF_MIN) of a
/// quarantined block lies just below its page. Roots::word resolves that form
/// to the freed block and rejects it; it must not be blamed on the page's first
/// block when that unrelated object dies.
#[test]
fn near_miss_ignores_lowered_ref_of_quarantined_block() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let first = node(&mut h, Birth::Normal);
        let second = node(&mut h, Birth::Normal);
        let page = crate::allocator::page_of(first) as usize;
        assert_eq!(first as usize, page + crate::allocator::PAGE_HEADER);
        count::dispose(&mut h,second,&Graph,&Roots::default());
        let stale = second as usize - HEAP_REF_MIN as usize;
        assert!(stale < page && stale + 4096 > page);
        let index = Index::new(&h.allocator);
        debug::on_scan(&mut h.gc, &index, stale, 0, false);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!((*first).type_id(), TYPE_NONE);
        assert_eq!(h.gc.debug.stats.near_misses, 0);
    }
}

/// A dead slot whose lowered-isRef form names the page header itself
/// (word == page - HEAP_REF_MIN) is allocator bookkeeping, not a near miss of
/// the first block.
#[test]
fn near_miss_ignores_lowered_page_header() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let first = node(&mut h, Birth::Normal);
        let page = crate::allocator::page_of(first) as usize;
        let index = Index::new(&h.allocator);
        debug::on_scan(&mut h.gc, &index, page - HEAP_REF_MIN as usize, 0, false);
        debug::on_scan(&mut h.gc, &index, page - HEAP_REF_MIN as usize + 56, 0, false);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!((*first).type_id(), TYPE_NONE);
        assert_eq!(h.gc.debug.stats.near_misses, 0);
    }
}

/// The same word below the page still reports the first block when its lowered
/// form names no freed object (here a never-used slot): the page-header rule only
/// exempts quarantined blocks.
#[test]
#[should_panic(expected = "GC verification failed")]
fn near_miss_below_page_still_reports_first_block() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let first = node(&mut h, Birth::Normal);
        let second = node(&mut h, Birth::Normal);
        count::pin(value(second));
        let unused = second as usize + 4 * (*crate::allocator::page_of(first)).block_size as usize;
        let index = Index::new(&h.allocator);
        debug::on_scan(&mut h.gc, &index, unused - HEAP_REF_MIN as usize, 0, false);
        run(&mut h, Strength::Zct, &[]);
    }
}

#[cfg(unix)]
#[test]
fn near_trap_is_delivered_at_scan_time() {
    use std::os::unix::process::ExitStatusExt;
    if std::env::var_os("LITH_TEST_GC_NEAR_CHILD").is_some() {
        unsafe {
            let mut h = heap();
            debug::set_flags(&mut h, debug::VERIFY_STACK | debug::NEAR_TRAP);
            let p = node(&mut h, Birth::Normal);
            let index = Index::new(&h.allocator);
            let word = crate::allocator::page_of(p) as usize - 16;
            debug::on_scan(&mut h.gc, &index, word, 0, false);
        }
        panic!("missing near trap");
    }
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "gc::tests::near_trap_is_delivered_at_scan_time"])
        .env("LITH_TEST_GC_NEAR_CHILD", "1")
        .output()
        .unwrap();
    assert_eq!(child.status.signal(), Some(nix::sys::signal::Signal::SIGTRAP as i32));
}

#[test]
fn full_verify_enables_candidate_oracle() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY);
        assert_eq!(
            h.gc.flags & debug::VERIFY_CANDIDATES,
            debug::VERIFY_CANDIDATES
        );
        cycle(&mut h, Birth::Normal);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}

#[test]
fn external_bytes_release_callback_runs_even_with_null_context() {
    use core::sync::atomic::{AtomicUsize, Ordering};
    static RELEASED: AtomicUsize = AtomicUsize::new(0);
    unsafe extern "C" fn release(owner: *mut core::ffi::c_void) {
        assert!(owner.is_null());
        RELEASED.fetch_add(1, Ordering::Relaxed);
    }
    unsafe {
        let mut h = heap();
        let p = h.allocate(
            TYPE_BYTES,
            core::mem::size_of::<BytesObject>(),
            Birth::Normal,
        );
        (*p.cast::<BytesObject>()).source = BytesSource::External(ExternalBytes {
            data: ptr::null_mut(),
            length: 0,
            owner: ptr::null_mut(),
            release: Some(release),
        });
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(RELEASED.load(Ordering::Relaxed), 1);
    }
}

#[test]
fn mixed_birth_graphs_match_reachability_oracle() {
    unsafe {
        let mut seed = 239u64;
        for _ in 0..128 {
            let mut next = || {
                seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
                (seed >> 32) as usize
            };
            let mut h = heap();
            debug::set_flags(&mut h, debug::VERIFY_CANDIDATES);
            let objects: Vec<_> = (0..24)
                .map(|_| {
                    node(
                        &mut h,
                        if next() % 2 == 0 {
                            Birth::Normal
                        } else {
                            Birth::NoZct
                        },
                    )
                })
                .collect();
            let mut edges = [[0; 2]; 24];
            for i in 0..24 {
                for j in 0..2 {
                    edges[i][j] = next() % 24;
                    edge(objects[i], j, objects[edges[i][j]]);
                }
            }
            let pin = next() % 24;
            let stack = next() % 24;
            count::pin(value(objects[pin]));
            let mut live = [false; 24];
            let roots = Roots::from_words(&mut h, &[objects[stack] as usize]);
            // Conservative one-past recovery may also root the preceding block.
            // The graph oracle starts from the collector's actual root snapshot.
            let mut work: Vec<_> = objects
                .iter()
                .enumerate()
                .filter(|(_, p)| roots.objects.contains(p))
                .map(|(i, _)| i)
                .collect();
            work.push(pin);
            while let Some(i) = work.pop() {
                if !live[i] {
                    live[i] = true;
                    work.extend(edges[i]);
                }
            }
            collect::collect_with_roots(&mut h, &Graph, Strength::Full, roots);
            run(&mut h, Strength::Full, &[objects[stack] as usize]);
            for i in 0..24 {
                assert_eq!(
                    (*objects[i]).type_id() != TYPE_NONE,
                    live[i],
                    "node={i} pin={pin} stack={stack} edges={edges:?} headers={:?}",
                    objects
                        .iter()
                        .map(|p| ((**p).ref_count, (**p).type_and_flags))
                        .collect::<Vec<_>>()
                );
                if live[i] {
                    let incoming = edges
                        .iter()
                        .enumerate()
                        .filter(|(j, _)| live[*j])
                        .map(|(_, e)| e.iter().filter(|&&j| j == i).count())
                        .sum::<usize>();
                    assert_eq!(
                        (*objects[i]).ref_count as usize,
                        incoming + usize::from(i == pin)
                    );
                }
            }
            count::unpin(&mut h, value(objects[pin]));
            run(&mut h, Strength::Full, &[]);
            assert_eq!(h.allocator.live_bytes, 0);
        }
    }
}

#[test]
fn verify_stack_large_quarantine_retires_after_snapshots() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let p = h.allocator.allocate(1024);
        (*p).type_and_flags |= 21;
        debug::retire(&mut h, p);
        assert_eq!(h.gc.debug.quarantine_bytes, 1024);
        assert_eq!(h.allocator.retired_bytes(), 0);
        assert_eq!((*p).type_id(), TYPE_NONE);
        h.gc.debug.quarantine_count = 0;
        debug::trim(&mut h);
        assert_eq!(h.gc.debug.quarantine_bytes, 0);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.allocator.retired_bytes() >= 1024);
    }
}

#[test]
fn verify_stack_large_storage_survives_then_retires_in_full_gc() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        h.gc.debug.quarantine_count = 0;
        let array = count::allocate_array(&mut h, TYPE_NUMBER_ARRAY, 2000, Birth::NoZct);
        run(&mut h, Strength::Full, &[array as usize]);
        assert_eq!(h.allocator.retired_bytes(), 0);
        assert_eq!(h.allocator.large_count(), 1);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.large_count(), 0);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.allocator.retired_bytes() >= 16000);
    }
}

/// Under verify-stack the quarantine keeps up to 65536 retired blocks allocated (poisoned, type id 0), and every
/// checkpoint verifies the heap through `Allocator::objects`. `live` nodes, then `retired` more retired; with `interleave`
/// every other node of the first `2 * live` is retired instead, so retired and live blocks share pages.
unsafe fn quarantined_heap(live: usize, retired: usize, interleave: bool) -> (Heap, Vec<*mut ObjectHeader>) {
    let mut h = heap();
    debug::set_flags(&mut h, debug::VERIFY_STACK);
    let mut kept = Vec::new();
    for i in 0..if interleave { 2 * live } else { live } {
        let p = node(&mut h, Birth::NoZct);
        if interleave && i % 2 == 1 {
            debug::retire(&mut h, p);
        } else {
            kept.push(p);
        }
    }
    for _ in 0..retired {
        let p = node(&mut h, Birth::NoZct);
        debug::retire(&mut h, p);
    }
    kept.sort_unstable();
    (h, kept)
}
unsafe fn yielded(h: &Heap) -> Vec<*mut ObjectHeader> {
    let mut all: Vec<_> = h.allocator.objects().collect();
    all.sort_unstable();
    all
}
#[test]
fn objects_skip_quarantined_blocks_and_pages() {
    unsafe {
        for interleave in [false, true] {
            let (mut h, live) = quarantined_heap(1000, 20000, interleave);
            assert_eq!(yielded(&h), live, "interleave {interleave}: exactly the live objects");
            let pages: Vec<_> = h.allocator.occupied_pages().collect();
            let retired: u32 = pages.iter().map(|&p| (*p).retired_count).sum();
            assert_eq!(retired as usize, 20000 + if interleave { 1000 } else { 0 });
            // the quarantine drains: every retired block is freed and uncounted, the live ones are still yielded
            h.gc.debug.quarantine_count = 0;
            debug::trim(&mut h);
            assert!(pages.iter().all(|&p| (*p).retired_count == 0));
            assert_eq!(yielded(&h), live);
            let more = node(&mut h, Birth::NoZct);
            assert!(yielded(&h).contains(&more), "a block reused from the drained quarantine is yielded");
        }
    }
}
#[test]
fn heap_verification_cost_is_independent_of_the_quarantine() {
    unsafe {
        let (mut small, _) = quarantined_heap(4096, 64, false);
        let (mut big, _) = quarantined_heap(4096, 65536, false);
        assert_eq!(big.gc.debug.quarantine_count, 65536, "the default quarantine holds them all");
        let verify_ns = |h: &mut Heap| {
            let start = std::time::Instant::now();
            debug::verify_heap(h, &Graph);
            start.elapsed().as_nanos() as u64
        };
        let (mut a, mut b) = (u64::MAX, u64::MAX);
        // Interleave rounds and keep the minimum: the test machine is loaded.
        for _ in 0..15 {
            a = a.min(verify_ns(&mut small));
            b = b.min(verify_ns(&mut big));
        }
        std::eprintln!("verify min ns: 64 retired {a}, 65536 retired {b}, ratio {:.2}", b as f64 / a as f64);
        assert!(b < 2 * a, "verify with 65536 retired {b} ns vs 64 retired {a} ns");
    }
}

/// A ZCT checkpoint must not pay O(heap pages / large objects). Builds a
/// live heap of `bytes` (half small 512-byte blocks, half 1 KiB large
/// objects), then checks the work to reclaim 4096 fresh births with a fixed root set.
unsafe fn checkpoint_heap(bytes: usize) -> (Heap, Vec<usize>) {
    let mut h = heap();
    let mut words = Vec::new();
    let mut live = 0;
    let mut i = 0usize;
    while live < bytes {
        let size = if i.is_multiple_of(2) { 496 } else { 1024 };
        let p = h.allocate(TYPE_CAPTURED_SCALAR, size, Birth::NoZct);
        assert!(!p.is_null());
        count::pin(value(p));
        if words.len() < 512 {
            words.push(p as usize + 8);
        }
        live += size;
        i += 1;
    }
    // Same shape of non-pointer noise in both heaps: ints, doubles, stack-like addresses.
    for k in 0..512usize {
        words.push(k.wrapping_mul(0x9e37_79b9_7f4a_7c15) >> 16);
    }
    (h, words)
}
#[test]
fn zct_checkpoint_cost_is_independent_of_heap_size() {
    unsafe {
        for bytes in [1 << 20, 256 << 20] {
            let (mut h, words) = checkpoint_heap(bytes);
            assert_eq!(words.len(), 1024);
            let live_before = h.allocator.live_bytes;
            for _ in 0..4096 {
                node(&mut h, Birth::Normal);
            }
            let walks = h.allocator.whole_heap_walks.get();
            run(&mut h, Strength::Zct, &words);
            let stats = &h.gc.debug.stats;
            assert_eq!(stats.scanned_words, words.len() as u64);
            assert_eq!(stats.zct_entries, 4096);
            assert_eq!(h.allocator.live_bytes, live_before);
            assert!(h.gc.zct.is_empty());
            assert_eq!(h.allocator.whole_heap_walks.get(), walks, "checkpoint enumerated the heap");
        }
    }
}

/// A sorted per-checkpoint index (occupied pages + large ranges, sorted),
/// kept as the oracle for the incremental address map.
struct SortedIndex {
    large: Vec<(usize, usize, *mut ObjectHeader)>,
    pages: Vec<usize>,
}
impl SortedIndex {
    unsafe fn new(allocator: &Allocator) -> Self {
        let mut pages: Vec<usize> = allocator.occupied_pages().map(|p| p as usize).collect();
        let mut large: Vec<_> = allocator
            .large_objects()
            .map(|o| (o as usize - crate::allocator::LARGE_PREFIX, o as usize + allocator.allocation_size(o), o))
            .collect();
        large.sort_unstable_by_key(|r| r.0);
        pages.sort_unstable();
        pages.dedup();
        Self { large, pages }
    }
    unsafe fn resolve(&self, word: usize) -> Option<*mut ObjectHeader> {
        use crate::allocator::{page_of, PAGE_HEADER};
        let page = page_of(word as *const ObjectHeader);
        let object = if self.pages.binary_search(&(page as usize)).is_ok() {
            let base = page as usize + PAGE_HEADER;
            if word < base {
                return None;
            }
            let block = (*page).block_size as usize;
            let i = (word - base) / block;
            if i >= (*page).block_count as usize {
                return None;
            }
            (base + i * block) as *mut ObjectHeader
        } else {
            let i = self.large.partition_point(|r| r.0 <= word);
            if i == 0 || word > self.large[i - 1].1 {
                return None;
            }
            self.large[i - 1].2
        };
        match (*object).type_id() {
            TYPE_NONE => None,
            TYPE_ARRAY_STORAGE => Some((*object.cast::<ArrayStorage>()).owner),
            _ => Some(object),
        }
    }
    /// The old debug near-miss rule over live large ranges.
    fn large_near(&self, word: usize, near: usize) -> Option<*mut ObjectHeader> {
        let i = self.large.partition_point(|r| r.0 <= word);
        if i > 0 {
            let r = self.large[i - 1];
            if word > r.1 && word - r.1 <= near {
                return Some(r.2);
            }
        }
        if i < self.large.len() && self.large[i].0 - word <= near {
            return Some(self.large[i].2);
        }
        None
    }
}
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}
unsafe fn compare_with_sorted_index(h: &Heap, rng: &mut Rng, probes: usize) -> usize {
    let old = SortedIndex::new(&h.allocator);
    let new = Index::new(&h.allocator);
    let mut anchors: Vec<usize> = h.allocator.objects().map(|o| o as usize).collect();
    anchors.extend(old.pages.iter().copied());
    anchors.extend(old.large.iter().flat_map(|r| [r.0, r.1]));
    let (low, high) = (
        anchors.iter().copied().min().unwrap_or(1 << 20),
        anchors.iter().copied().max().unwrap_or(1 << 20),
    );
    let mut hits = 0;
    for k in 0..probes {
        let word = match k % 4 {
            // Near an object, page or range edge, either side.
            0 | 1 => anchors[rng.below(anchors.len())]
                .wrapping_add(rng.below(1 << 13))
                .wrapping_sub(1 << 12),
            // Anywhere in the heap's address span.
            2 => low + rng.below(high - low + 1),
            // Anywhere a stack word could point (below DOUBLE_OFFSET).
            _ => rng.below(DOUBLE_OFFSET as usize),
        };
        let expected = old.resolve(word);
        assert_eq!(new.resolve(word), expected, "resolve({word:#x})");
        assert_eq!(
            h.allocator.large_near(word, 4096),
            old.large_near(word, 4096),
            "large_near({word:#x})"
        );
        hits += expected.is_some() as usize;
    }
    hits
}
#[test]
fn address_map_resolves_like_the_sorted_index() {
    unsafe {
        let mut h = heap();
        let mut rng = Rng(0x2370_0000_dead_beef);
        let mut live: Vec<*mut ObjectHeader> = Vec::new();
        let mut hits = 0;
        for round in 0..6 {
            // Mixed small classes, large objects and arrays with ArrayStorage.
            for _ in 0..3000 {
                let p = match rng.below(10) {
                    0 => h.allocate(TYPE_CAPTURED_SCALAR, 513 + rng.below(6000), Birth::NoZct),
                    1 => count::allocate_array(
                        &mut h,
                        TYPE_VALUE_ARRAY,
                        rng.below(300) as u32,
                        Birth::NoZct,
                    ),
                    2 if round % 2 == 1 => {
                        // Guarded (mmap'd, retired on free) large blocks too.
                        h.allocator.set_guarded_large(true);
                        let p = h.allocate(TYPE_CAPTURED_SCALAR, 70_000, Birth::NoZct);
                        h.allocator.set_guarded_large(false);
                        p
                    }
                    _ => h.allocate(TYPE_CAPTURED_SCALAR, 8 + rng.below(500), Birth::NoZct),
                };
                assert!(!p.is_null());
                count::pin(value(p));
                live.push(p);
            }
            // Free a random half: free slots and released large ranges must
            // resolve to None in both, reused slots to the new object.
            for _ in 0..live.len() / 2 {
                let p = live.swap_remove(rng.below(live.len()));
                count::unpin(&mut h, value(p));
            }
            hits += compare_with_sorted_index(&h, &mut rng, 40_000);
        }
        // PageSet transfer: the receiving allocator's map covers adopted storage.
        let pages = h.allocator.detach();
        let mut other = heap();
        for _ in 0..100 {
            count::pin(value(node(&mut other, Birth::NoZct)));
        }
        other.allocator.attach(pages);
        hits += compare_with_sorted_index(&other, &mut rng, 40_000);
        assert!(hits > 10_000, "differential test must hit live objects ({hits})");
    }
}

// ---- Compiled type descriptors, ordering and buffer reuse ----

/// Synthetic program covering every descriptor shape. Kinds: 21 dense Globals,
/// 22 sparse Class, 23 sparse Object, 24 dense Closure, 25 Native,
/// 26 Builtin kind at a generated id (malformed), 27 numeric-only Class,
/// 28 dense Object.
struct Synthetic {
    info: std::boxed::Box<ProgramInfo>,
    _types: Vec<TypeInfo>,
    _kinds: Vec<std::boxed::Box<[SlotKind]>>,
}
fn synthetic() -> Synthetic {
    use crate::test_support::metadata::{blank_type, program_info};
    use std::boxed::Box;
    let v = SlotKind::Value;
    let f = SlotKind::Float64;
    let i = SlotKind::Int32;
    let layouts: [(ObjectKind, u32, Vec<SlotKind>); 8] = [
        (ObjectKind::Globals, 0, std::vec![v, v]),
        (ObjectKind::Object, 0, std::vec![v, f, v, i]),
        (ObjectKind::Object, 0, std::vec![v, f, v]),
        // Slot 0 is the code word: never traced, even when (wrongly) declared Value.
        (ObjectKind::Closure, 0, std::vec![v, v, v, f]),
        (ObjectKind::Native, 0, std::vec![]),
        (ObjectKind::Builtin, 0, std::vec![v]),
        (ObjectKind::Object, 0, std::vec![v, v, f, i]),
        (ObjectKind::Object, 0, std::vec![v, v, v]),
    ];
    let mut kinds = Vec::new();
    let mut types = Vec::new();
    for _ in 0..TYPE_FIRST_GENERATED.0 {
        types.push(blank_type());
    }
    for (kind, flags, slots) in layouts {
        let slots: Box<[SlotKind]> = slots.into_boxed_slice();
        types.push(TypeInfo {
            kind,
            flags,
            slot_count: slots.len() as u32,
            slot_kinds: slots.as_ptr(),
            ..blank_type()
        });
        kinds.push(slots);
    }
    let info = Box::new(program_info(&types, &[]));
    Synthetic {
        info,
        _types: types,
        _kinds: kinds,
    }
}
struct Record(Vec<usize>);
unsafe impl Visitor for Record {
    unsafe fn visit(&mut self, slot: *mut Value) {
        self.0.push(slot as usize);
    }
}
// Per test thread: tests run in parallel and each counts only its own drops.
std::thread_local! { static NATIVE_DROPS: core::cell::Cell<usize> = const { core::cell::Cell::new(0) }; }
fn native_drops() -> usize {
    NATIVE_DROPS.with(|n| n.get())
}
unsafe extern "C" fn native_trace(
    object: *mut NativeObject,
    context: *mut core::ffi::c_void,
    visit: NativeVisitFn,
) {
    visit(context, object.add(1).cast::<Value>());
}
unsafe extern "C" fn native_drop(_: *mut NativeObject) {
    NATIVE_DROPS.with(|n| n.set(n.get() + 1));
}
static NATIVE_VTABLE: SyncVTable = SyncVTable(NativeVTable {
    type_id: ptr::null(),
    type_name: ptr::null(),
    type_name_length: 0,
    size: 0,
    align: 8,
    data_offset: 16,
    flags: 0,
    trace: native_trace,
    drop: native_drop,
    call: None,
});
struct SyncVTable(NativeVTable);
unsafe impl Sync for SyncVTable {}
/// Allocate an object of synthetic type id with its slots initialized: Value
/// slots hold `child` (counted), numeric slots hold the same bits uncounted.
unsafe fn synthetic_object(h: &mut Heap, s: &Synthetic, id: u32, child: Value) -> *mut ObjectHeader {
    let ty = &*s.info.types.add(id as usize);
    if ty.kind == ObjectKind::Native {
        let p = h.allocate(TypeId(id), 24, Birth::NoZct);
        (*p.cast::<NativeObject>()).vtable = &NATIVE_VTABLE.0;
        p.cast::<NativeObject>().add(1).cast::<Value>().write(child);
        count::retain(child);
        return p;
    }
    let p = h.allocate(TypeId(id), 8 + ty.slot_count as usize * 8, Birth::NoZct);
    for k in 0..ty.slot_count as usize {
        p.add(1).cast::<Value>().add(k).write(child);
        if *ty.slot_kinds.add(k) == SlotKind::Value {
            count::retain(child);
        }
    }
    p
}
unsafe fn compiled(h: &mut Heap) -> super::trace::CompiledTrace {
    super::trace::CompiledTrace::new(h)
}
#[test]
fn slot_initialization_matches_dense_sparse_and_global_layouts() {
    unsafe {
        let s = synthetic();
        let mut h = Heap::new(Mode::Isolate, &*s.info);
        for installed in [false, true] {
            h.gc.types = if installed { CompiledTrace::root(h.program()) } else { CompiledTrace::EMPTY };
            for (id, expected) in [
                (21, &[VAL_UNDEFINED, VAL_UNDEFINED][..]),
                (22, &[VAL_NULL, Value(0), VAL_UNDEFINED, Value(0)]),
                (27, &[VAL_NULL, VAL_UNDEFINED, Value(0), Value(0)]),
                (28, &[VAL_NULL, VAL_UNDEFINED, VAL_UNDEFINED]),
            ] {
                let p = crate::object::slot::new(&mut h, TypeId(id), Birth::Normal);
                assert!(!p.is_null());
                let slots = core::slice::from_raw_parts(p.add(1).cast::<Value>(), expected.len());
                assert_eq!(slots, expected, "type {id}, compiled {installed}");
            }
        }
    }
}

#[test]
fn compiled_descriptors_visit_declared_slots_and_dispose_native_state() {
    unsafe {
        let s = synthetic();
        let mut h = Heap::new(Mode::Isolate, &*s.info);
        let fast = compiled(&mut h);
        let child = count::allocate_slots(&mut h, TYPE_CAPTURED_SCALAR, 1, Birth::NoZct);
        count::immortal(child);
        for id in [21, 22, 23, 24, 25, 27, 28] {
            let p = synthetic_object(&mut h, &s, id, value(child));
            let mut visited = Record(Vec::new());
            fast.trace(p, &mut visited);
            let expected: &[usize] = match id {
                21 => &[0, 1],
                22 => &[0, 2],
                23 => &[0, 2],
                24 => &[1, 2],
                27 => &[0, 1],
                28 => &[0, 1, 2],
                25 => &[1],
                _ => &[],
            };
            let base = p as usize + 8;
            assert_eq!(
                visited.0,
                expected.iter().map(|k| base + k * 8).collect::<Vec<_>>(),
                "slots of type {id}"
            );
            let drops = native_drops();
            fast.dispose(p, &mut h.allocator);
            assert_eq!(native_drops() - drops, usize::from(id == 25), "only native state is dropped");
        }
        let table = h.gc.types.layouts();
        assert_eq!(table.dense_slots(TypeId(27)), Some(0..2)); // ext, reference, then scalars
        assert_eq!(table.dense_slots(TypeId(28)), Some(0..3)); // literal with two properties
        assert_eq!(table.dense_slots(TypeId(22)), None); // inherited scalar gap
        assert_eq!(table.dense_slots(TypeId(24)), Some(1..3));
        for id in 0..TYPE_FIRST_GENERATED.0 {
            assert_eq!(table.desc(TypeId(id)), table.desc(TypeId(0)));
        }
        // Malformed and unknown ids have no layout and keep the trace error.
        assert_eq!(table.desc(TypeId(26)), table.desc(TypeId(0)));
        assert_eq!(table.desc(TypeId(29)), None);
        assert_ne!(table.desc(TypeId(21)), table.desc(TypeId(22)));
    }
}
#[test]
#[should_panic(expected = "G/H must install native tracing")]
fn compiled_trace_keeps_layout_error_for_malformed_generated_kind() {
    unsafe {
        let s = synthetic();
        let mut h = Heap::new(Mode::Isolate, &*s.info);
        let fast = compiled(&mut h);
        let p = h.allocate(TypeId(26), 16, Birth::NoZct);
        fast.trace(p, &mut Record(Vec::new()));
    }
}
#[test]
fn compiled_cascade_keeps_stack_aliases_and_traces_inline_array_extensions() {
    unsafe {
        let s = synthetic();
        let mut h = Heap::new(Mode::Isolate, &*s.info);
        let trace = compiled(&mut h);
        let owner = synthetic_object(&mut h, &s, 28, VAL_NULL);
        let leaf = synthetic_object(&mut h, &s, 28, VAL_NULL);
        let array = count::allocate_array(&mut h, TYPE_NUMBER_ARRAY, 2, Birth::NoZct);
        let ext = synthetic_object(&mut h, &s, 28, VAL_NULL);
        (*array.cast::<ArrayObject<Value>>()).ext = value(ext);
        count::retain(value(ext));
        edge(owner, 0, leaf);
        edge(owner, 1, array);
        let inline = count::allocate_array(&mut h, TYPE_NUMBER_ARRAY, 2, Birth::NoZct);
        edge(owner, 2, inline);
        count::zct_enter(&mut h, owner);
        let mut roots = Roots::default();
        roots.mark(leaf);
        collect::collect_with_roots(&mut h, &trace, Strength::Zct, roots);
        assert_eq!(h.gc.zct, [leaf]);
        assert_eq!(h.allocator.objects().collect::<Vec<_>>(), [leaf]);
        assert_eq!(h.gc.cyclic_live_bytes, h.allocator.allocation_size(leaf));
        collect::collect_with_roots(&mut h, &trace, Strength::Zct, Roots::default());
        assert_eq!(h.gc.pressure(), 0);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}

#[test]
fn compiled_cascade_and_root_protection_reclaim_mixed_generated_graph() {
    unsafe {
        let s = synthetic();
        let mut h = Heap::new(Mode::Isolate, &*s.info);
        let fast = compiled(&mut h);
        let drops = native_drops();
        // A deep chain alternating every generated layout, then one shared leaf.
        let mut next = VAL_NULL;
        for round in 0..200 {
            for id in [21, 22, 23, 25, 28] {
                let p = synthetic_object(&mut h, &s, id, next);
                if id == 21 {
                    // Second dense slot owns a leaf without Value slots.
                    count::release(&mut h, next);
                    let leaf = synthetic_object(&mut h, &s, if round % 2 == 0 { 24 } else { 27 }, VAL_NULL);
                    p.add(1).cast::<Value>().add(1).write(value(leaf));
                    count::retain(value(leaf));
                }
                next = value(p);
            }
        }
        // The chain head holds the only count on everything below it.
        let root = next.0 as *mut ObjectHeader;
        assert_eq!((*root).ref_count, 0);
        count::dispose(&mut h, root, &fast, &Roots::default());
        count::finish_dead_large(&mut h);
        assert_eq!(h.allocator.objects().count(), 0);
        assert_eq!(h.allocator.live_bytes, 0);
        assert_eq!(h.gc.cyclic_live_bytes, 0);
        assert_eq!(native_drops(), drops + 200);
        // An uncounted stack alias stops the cascade.
        let child = synthetic_object(&mut h, &s, 21, VAL_NULL);
        let owner = synthetic_object(&mut h, &s, 22, value(child));
        count::zct_enter(&mut h,owner);
        let mut roots=Roots::default();roots.mark(child);
        collect::collect_with_roots(&mut h,&fast,Strength::Zct,roots);
        assert_eq!((*owner).type_id(), TYPE_NONE);
        assert_eq!(h.gc.cyclic_live_bytes, h.allocator.allocation_size(child));
        assert_eq!((*child).ref_count, 0);
        assert_eq!(h.gc.zct, [child]);
    }
}
#[test]
fn value_array_traces_its_length_not_its_capacity() {
    unsafe {
        let mut h = heap();
        let p = count::allocate_array(&mut h, TYPE_VALUE_ARRAY, 3, Birth::NoZct);
        assert_eq!(
            crate::object::array::reserve(&mut h, p, 20),
            STATUS_OK
        );
        let a = p.cast::<ArrayObject<Value>>();
        assert!((*a).capacity >= 20);
        let visits = |p| {
            let mut r = Record(Vec::new());
            CompiledTrace::EMPTY.trace(p, &mut r);
            r.0.len()
        };
        assert_eq!(visits(p), 3);
        let reserved = (*a).capacity;
        assert_eq!(crate::object::array::set_length(&mut h, p, u32::MAX), STATUS_OK);
        assert_eq!((*a).capacity, reserved);
        assert_eq!(visits(p), reserved as usize);
        assert_eq!(crate::object::array::set_length(&mut h, p, 3), STATUS_OK);
        assert_eq!(visits(p), 3);
        let child = count::allocate_slots(&mut h, TYPE_CAPTURED_SCALAR, 1, Birth::NoZct);
        let mut old = 3u32;
        for n in [10u32, 2, 7] {
            assert_eq!(crate::object::array::set_length(&mut h, p, n), STATUS_OK);
            assert_eq!(visits(p), n as usize);
            // Slots entering the live prefix read as undefined; the tail is unspecified.
            for i in old.min(n)..n {
                assert_eq!((*a).data.add(i as usize).read(), VAL_UNDEFINED);
            }
            old = n;
        }
        // An element popped by shrinking is released once, never again by tracing.
        crate::object::array::set::<Value>(&mut h, a, 6, value(child));
        assert_eq!((*child).ref_count, 1);
        assert_eq!(crate::object::array::set_length(&mut h, p, 6), STATUS_OK);
        assert_eq!((*child).ref_count, 0);
        count::retain(value(child));
        debug::set_flags(&mut h, debug::VERIFY);
        count::dispose(&mut h,p,&CompiledTrace::EMPTY, &Roots::default());
        assert_eq!((*child).ref_count, 1);
        count::release(&mut h, value(child));
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
// The tail of a value array is unspecified since growth stopped initializing it
// (it may hold stale reference-shaped bits): neither tracing, freeing nor a
// push into it treats those bits as an owned edge.
#[test]
fn value_array_tail_bits_are_never_an_edge() {
    unsafe {
        let mut h = heap();
        let p = count::allocate_array(&mut h, TYPE_VALUE_ARRAY, 2, Birth::NoZct);
        let a = p.cast::<ArrayObject<Value>>();
        let child = count::allocate_slots(&mut h, TYPE_CAPTURED_SCALAR, 1, Birth::NoZct);
        count::pin(value(child));
        (*a).data.add(1).write(value(child));
        (*a).length = 1;
        assert_eq!(crate::object::array::get::<Value>(a, 1), None);
        let v = Value::number(5.0);
        assert_eq!(crate::object::array::push::<Value>(&mut h, a, v), STATUS_OK);
        assert_eq!((*child).ref_count, 1);
        assert_eq!(crate::object::array::get::<Value>(a, 1), Some(v));
        (*a).data.add(1).write(value(child));
        (*a).length = 1;
        debug::set_flags(&mut h, debug::VERIFY);
        count::dispose(&mut h,p,&CompiledTrace::EMPTY, &Roots::default());
        assert_eq!((*child).ref_count, 1);
        count::unpin(&mut h, value(child));
    }
}
#[test]
fn full_frees_dead_cycles_in_address_order_without_sorting_the_heap() {
    unsafe {
        let mut h = heap();
        // Enough objects for several pages, so allocator enumeration order and
        // address order can differ; finalizers expose the free order.
        let mut targets = Vec::new();
        for i in 0..3000 {
            let (a, _) = cycle(&mut h, Birth::NoZct);
            assert_eq!(weak::register(&mut h,VAL_UNDEFINED,value(a),Value::number(i as f64),VAL_UNDEFINED), STATUS_OK);
            targets.push(a as usize);
        }
        let enumeration: Vec<usize> = h
            .allocator
            .objects()
            .map(|p| p as usize)
            .filter(|p| targets.contains(p))
            .collect();
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        let mut order = Vec::new();
        loop {
            let v = weak::fin_take(&mut h);
            if v == VAL_UNDEFINED {
                break;
            }
            order.push(targets[v.as_number() as usize]);
        }
        let mut sorted = targets.clone();
        sorted.sort_unstable();
        assert_eq!(order, sorted);
        assert_eq!(enumeration.len(), sorted.len());
        assert!(h.gc.scratch.is_some());
    }
}
#[test]
fn full_retains_large_scratch_only_for_a_stable_live_set() {
    unsafe {
        let mut h = heap();
        let root = node(&mut h, Birth::Normal);
        let mut tail = root;
        for _ in 0..collect::KEEP_NODES {
            let next = node(&mut h, Birth::Normal);
            edge(tail, 0, next);
            tail = next;
        }
        edge(tail, 0, root);
        run(&mut h, Strength::Full, &[root as usize]);
        assert!(h.gc.scratch.is_none());
        run(&mut h, Strength::Full, &[root as usize]);
        assert!(h.gc.scratch.is_some());
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.gc.scratch.is_none());
    }
}
#[test]
fn zct_and_node_buffers_are_reused_across_checkpoints() {
    unsafe {
        let mut h = heap();
        for _ in 0..10000 {
            node(&mut h, Birth::Normal);
        }
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.gc.zct.is_empty());
        let spare = h.gc.zct_spare.capacity();
        assert!((10000..=collect::KEEP_ZCT).contains(&spare));
        for round in 0..3 {
            let keep = node(&mut h, Birth::Normal);
            for _ in 0..100 {
                node(&mut h, Birth::Normal);
            }
            run(&mut h, Strength::Zct, &[keep as usize]);
            // Conservative roots may also keep the block just below `keep`.
            assert!(h.allocator.objects().count() <= 2);
            assert!(h.gc.zct.contains(&keep) && h.gc.zct.len() <= 2, "round {round}");
            assert!(h.gc.zct_spare.is_empty());
            assert!(h.gc.zct.capacity().max(h.gc.zct_spare.capacity()) >= spare);
            run(&mut h, Strength::Zct, &[]);
            assert_eq!(h.allocator.live_bytes, 0);
        }
        let (a, b) = cycle(&mut h, Birth::Normal);
        let outside = node(&mut h, Birth::NoZct);
        edge(b, 1, outside);
        run(&mut h, Strength::Full, &[]);
        assert_eq!((*a).type_id(), TYPE_NONE);
        assert_eq!((*outside).type_id(), TYPE_NONE);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.gc.zct_spare.is_empty());
        // A burst above the keep limit is released, not hoarded.
        for _ in 0..collect::KEEP_ZCT + 1 {
            node(&mut h, Birth::Normal);
        }
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.gc.zct_spare.capacity() <= collect::KEEP_ZCT);
        assert!(h.gc.zct.capacity() <= collect::KEEP_ZCT);
    }
}
#[test]
fn finish_dead_large_drops_every_stale_entry_in_one_pass() {
    unsafe {
        let mut h = heap();
        let small = node(&mut h, Birth::Normal);
        let mut large = Vec::new();
        for _ in 0..4 {
            let p = h.allocate(TYPE_CAPTURED_SCALAR, 900, Birth::Normal);
            assert_ne!((*p).type_and_flags & HF_IN_ZCT,0);
            large.push(p);
        }
        for &p in large.iter().rev() {
            count::dispose(&mut h, p, &CompiledTrace::EMPTY, &Roots::default());
        }
        let mut retired = large.clone();
        retired.reverse();
        assert_eq!(h.gc.dead_large, retired);
        assert_eq!(h.gc.zct.len(), 5);
        count::finish_dead_large(&mut h);
        assert_eq!(h.gc.zct, [small]);
        assert!(h.gc.dead_large.is_empty());
        assert_eq!(h.allocator.large_count(), 0);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn statistics_and_verify_census_only_under_debug_flags() {
    unsafe {
        let mut h = heap();
        let p = node(&mut h, Birth::Normal);
        count::zct_enter(&mut h,p);
        let q = node(&mut h, Birth::Normal);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!((*q).type_id(), TYPE_NONE);
        let pinned = node(&mut h, Birth::NoZct);
        count::pin(value(pinned));
        run(&mut h, Strength::Full, &[]);
        let s = &h.gc.debug.stats;
        assert_eq!(s.freed, 0);
        // The census comes from Full's own survivor count, without a heap walk.
        assert_eq!(h.gc.policy.last_objects, 1);

        let mut h = heap();
        debug::set_flags(&mut h, debug::STATS);
        let p = node(&mut h, Birth::Normal);
        count::zct_enter(&mut h,p);
        node(&mut h, Birth::Normal);
        run(&mut h, Strength::Zct, &[]);
        let s = &h.gc.debug.stats;
        assert_eq!(s.freed, 2);

        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        for _ in 0..3 {
            count::pin(value(node(&mut h, Birth::NoZct)));
        }
        cycle(&mut h, Birth::NoZct);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.gc.policy.last_objects, 3);
    }
}
#[test]
fn full_threshold_grows_after_an_unproductive_full_with_capped_headroom() {
    let mb = 1usize << 20;
    let mut p = collect::Policy::new();
    // Freed a quarter: plain doubling of the survivors.
    assert_eq!(p.after_full(400 * mb, 300 * mb), 600 * mb);
    // Freed under 1/16: ×4 ...
    assert_eq!(p.after_full(100 * mb, 99 * mb), 396 * mb);
    // ... but at most FULL_EXTRA_MAX beyond doubling.
    assert_eq!(p.after_full(500 * mb, 499 * mb), 998 * mb + collect::FULL_EXTRA_MAX);
    assert_eq!(p.full_growth, collect::FULL_GROWTH_MAX);
    // A productive Full restores doubling at once.
    assert_eq!(p.after_full(500 * mb, 400 * mb), 800 * mb);
    assert_eq!(p.full_growth, 2);
    // An all-live probe backs off. A productive collection resets the floor.
    assert_eq!(p.after_full(mb, mb), 8 * mb);
    assert_eq!(p.full_threshold, collect::LOW_YIELD_MIN);
    assert_eq!(p.after_full(8 * mb, mb), 2 * mb);
    assert_eq!(p.after_full(2 * mb, mb / 8), mb);
    assert_eq!(p.full_threshold, collect::CYCLE_MIN);
}
#[test]
fn zct_interval_follows_the_scanned_stack_depth() {
    unsafe {
        let mut h = heap();
        let words = std::vec![0usize; 10000];
        run(&mut h, Strength::Zct, &words[..1000]);
        assert_eq!(h.gc.zct_limit, collect::ZCT_MIN);
        run(&mut h, Strength::Zct, &words[..3000]);
        assert_eq!(h.gc.zct_limit, 3000 * collect::ZCT_STACK_FACTOR);
        run(&mut h, Strength::Zct, &words);
        assert_eq!(h.gc.zct_limit, collect::ZCT_MAX);
        // An idle checkpoint scans nothing: back to the minimum.
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.gc.zct_limit, collect::ZCT_MIN);
        // Debug modes keep their own intervals.
        debug::set_flags(&mut h, debug::STRESS);
        run(&mut h, Strength::Zct, &words);
        assert_eq!(h.gc.zct_limit, 64);
    }
}
// A stack object (header `<type> | HF_STATIC`, count STACK_SENTINEL) reachable from the
// heap is a dangling edge once its frame returns; heap verification must report it. A genuine
// static object (immortal count) stays an accepted foreign edge.
#[repr(C, align(8))]
struct FakeObject([u32; 6]);
fn fake(count: u32) -> FakeObject {
    FakeObject([count, 22 | HF_STATIC, 0, 0, 0, 0])
}
#[test]
#[should_panic(expected = "GC verification failed")]
fn verify_reports_stack_object_escaped_into_heap() {
    unsafe {
        let mut h = heap();
        let mut frame = fake(debug::STACK_SENTINEL);
        let holder = node(&mut h, Birth::NoZct);
        holder.add(1).cast::<Value>().write(value(frame.0.as_mut_ptr().cast()));
        debug::verify_heap(&mut h, &Graph);
    }
}
#[test]
fn verify_accepts_static_objects_without_the_stack_sentinel() {
    unsafe {
        let mut h = heap();
        let mut lit = fake(IMMORTAL_COUNT);
        let holder = node(&mut h, Birth::NoZct);
        holder.add(1).cast::<Value>().write(value(lit.0.as_mut_ptr().cast()));
        debug::verify_heap(&mut h, &Graph);
        holder.add(1).cast::<Value>().write(Value(0));
    }
}
#[test]
fn idle_checkpoint_before_stop_is_skipped_only_when_unobservable() {
    unsafe {
        let mut h = heap();
        collect::install(&mut h);
        debug::set_flags(&mut h, 0);
        let garbage = |h: &mut Heap| count::allocate_array(h, TYPE_NUMBER_ARRAY, 1, Birth::Normal);
        // Zero-count garbage, the isolate is stopping, nothing weak: skipped.
        garbage(&mut h);
        h.gc.policy.idle_exit = true;
        collect::idle(&mut h);
        assert_eq!(h.allocator.objects().count(), 1);
        // Not stopping: the same checkpoint collects it.
        h.gc.policy.idle_exit = false;
        collect::idle(&mut h);
        assert_eq!(h.allocator.objects().count(), 0);
        // A FinalizationRegistry registration makes the collection observable.
        let target = garbage(&mut h);
        assert_eq!(weak::register(&mut h,VAL_UNDEFINED,value(target),Value::number(1.0),VAL_UNDEFINED), STATUS_OK);
        h.gc.policy.idle_exit = true;
        collect::idle(&mut h);
        assert_eq!(h.allocator.objects().count(), 0);
        assert!(h.gc.weak.pending());
        assert_eq!(weak::fin_take(&mut h), Value::number(1.0));
        // So does a WeakRef cell (its target would read as reclaimed).
        let target = garbage(&mut h);
        let c = weak::cell(&mut h, value(target), Birth::Normal);
        count::pin(c);
        collect::idle(&mut h);
        assert_eq!(weak::peek(&h,c), VAL_UNDEFINED);
        count::unpin(&mut h, c);
        // The released cell is plain zero-count garbage again: skipped.
        collect::idle(&mut h);
        assert_eq!(h.allocator.objects().count(), 1);
        // Debug modes other than TRACE keep the collection (STATS reports it).
        h.gc.flags |= debug::STATS;
        collect::idle(&mut h);
        assert_eq!(h.allocator.objects().count(), 0);
    }
}

#[test]
fn direct_cascade_invalidates_queued_children_before_page_reuse() {
    unsafe {
        let mut h = heap();
        let parent = node(&mut h, Birth::NoZct);
        let first = h.allocate(TYPE_CAPTURED_SCALAR, 64, Birth::Normal);
        let second = h.allocate(TYPE_CAPTURED_SCALAR, 64, Birth::Normal);
        edge(parent, 0, first);
        edge(parent, 1, second);
        count::dispose(&mut h, parent, &Graph, &Roots::default());
        let current = h.allocate(TYPE_CAPTURED_SCALAR, 96, Birth::NoZct);
        assert_eq!(current, first);
        let payload = current.cast::<u8>().add(68).cast::<u32>();
        payload.write(HF_IN_ZCT | TYPE_CAPTURED_SCALAR.0);
        run(&mut h, Strength::Zct, &[current as usize]);
        assert_eq!(payload.read(), HF_IN_ZCT | TYPE_CAPTURED_SCALAR.0);
        assert!(h.gc.zct.is_empty());
    }
}

#[test]
fn stale_zct_address_inside_reused_page_is_not_a_header() {
    unsafe {
        let mut h=heap();
        let a=h.allocate(TYPE_CAPTURED_SCALAR,64,Birth::Normal);
        let b=h.allocate(TYPE_CAPTURED_SCALAR,64,Birth::Normal);
        h.allocator.free(b);
        h.allocator.free(a);
        let current=h.allocate(TYPE_CAPTURED_SCALAR,96,Birth::NoZct);
        assert_eq!(current,a);
        let payload=current.cast::<u8>().add(68).cast::<u32>();
        payload.write(HF_IN_ZCT|TYPE_CAPTURED_SCALAR.0);
        run(&mut h,Strength::Zct,&[current as usize]);
        assert_eq!(payload.read(),HF_IN_ZCT|TYPE_CAPTURED_SCALAR.0);
    }
}

#[test]
fn singleton_key_outlives_ten_thousand_tables_without_retaining_their_values(){
    unsafe {
        let mut h=heap();
        let singleton=node(&mut h,Birth::NoZct);
        count::pin(value(singleton));
        let baseline=(h.allocator.live_bytes,h.gc.pressure());
        for _ in 0..10_000 {
            let v=node(&mut h,Birth::Normal);
            let owner=node(&mut h,Birth::Normal);
            assert_eq!(weak::put(&mut h,value(owner),value(singleton),value(v)),STATUS_OK);
        }
        run(&mut h,Strength::Full,&[]);
        assert_eq!((h.allocator.live_bytes,h.gc.pressure()),baseline);
        assert_eq!((*singleton).type_and_flags&HF_HAS_WEAK,0);
        assert!(h.gc.weak.empty());
        count::unpin(&mut h,value(singleton));
        run(&mut h,Strength::Zct,&[]);
        assert_eq!(h.allocator.live_bytes,0);
    }
}

#[test]
fn active_and_pending_holdings_close_over_ephemerons_and_unregister_is_scoped(){
    unsafe{
        let mut h=heap();
        let reg=node(&mut h,Birth::Normal);
        let other=node(&mut h,Birth::Normal);
        let token=node(&mut h,Birth::Normal);
        let (target,_)=cycle(&mut h,Birth::Normal);
        let held=node(&mut h,Birth::Normal);
        let key=node(&mut h,Birth::Normal);
        let payload=node(&mut h,Birth::Normal);
        edge(held,0,key);
        edge(payload,0,key);
        for p in [reg,other,target,token]{count::pin(value(p));}
        assert!(!h.gc.weak.observable());
        assert_eq!(weak::put(&mut h,value(reg),value(key),value(payload)),STATUS_OK);
        for r in [reg,other]{
            assert_eq!(weak::register(&mut h,value(r),value(target),value(held),value(token)),STATUS_OK);
        }
        run(&mut h,Strength::Full,&[]);
        assert!(!h.gc.weak.pending());
        assert_eq!((*held).ref_count,2);
        assert_eq!((*key).ref_count,2);
        count::unpin(&mut h,value(target));
        run(&mut h,Strength::Full,&[]);
        assert!(h.gc.weak.pending());
        assert!(weak::unregister(&mut h,value(other),value(token)));
        assert!(!weak::unregister(&mut h,value(other),value(token)));
        count::unpin(&mut h,value(token));
        run(&mut h,Strength::Full,&[]);
        assert_eq!((*held).ref_count,1);
        assert_eq!(weak::lookup(&h,value(reg),value(key)),Some(value(payload)));
        assert_eq!(weak::fin_take(&mut h),value(held));
        assert!(!h.gc.weak.observable());
        run(&mut h,Strength::Full,&[]);
        assert_eq!(weak::lookup(&h,value(reg),value(key)),None);
        for p in [reg,other]{count::unpin(&mut h,value(p));}
        run(&mut h,Strength::Full,&[]);
        assert_eq!(h.allocator.live_bytes,0);
    }
}

#[test]
fn silent_storage_growth_widening_and_table_buffers_balance_pressure(){
    unsafe{
        let mut h=heap();
        let a=count::allocate_array(&mut h,TYPE_NUMBER_ARRAY,100,Birth::Normal);
        assert_eq!(h.gc.pressure(),0);
        assert_eq!(crate::object::array::set_boxed(&mut h,a,0,VAL_NULL),STATUS_OK);
        assert_eq!(h.gc.pressure(),h.allocator.live_bytes);
        assert_eq!(crate::object::array::reserve(&mut h,a,1_100_000),STATUS_OK);
        assert!(h.gc.pressure_due && h.gc.allocation_due());
        assert_eq!(h.gc.pressure(),h.allocator.live_bytes);
        let t=crate::object::table::new(&mut h,TYPE_MAP,Birth::Normal);
        for i in 0..250 {
            assert_eq!(crate::object::table::set(&mut h,t,Value::number(i as f64),VAL_NULL),STATUS_OK);
        }
        assert_eq!(h.gc.pressure(),h.allocator.live_bytes+crate::object::table::buffer_bytes(t));
        run(&mut h,Strength::Full,&[]);
        assert_eq!(h.gc.pressure(),0);
        assert!(!h.gc.pressure_due);
    }
}
#[test]
fn pure_string_allocation_does_not_trigger_cycle_collection(){
    unsafe{
        let mut h=heap();
        collect::install(&mut h);
        debug::set_flags(&mut h, 0);
        for _ in 0..80_000 {
            let p=crate::object::string::from_ascii(&mut h,&[b'x';160],Birth::Normal);
            assert!(!p.is_null());
        }
        collect::idle(&mut h);
        assert!(h.gc.debug.stats.collections[Strength::Zct as usize]>0);
        assert_eq!(h.gc.debug.stats.collections[Strength::Full as usize],0);
        assert_eq!(h.gc.pressure(),0);
    }
}

mod limits;
mod requeue;
mod quiet;
mod shadow;

#[test]
fn external_idle_walks_back_off_only_after_large_low_yield_collections() {
    unsafe {
        for (objects, growth, interval) in [(1, 4, 8), (1_500_000, 2, 8), (65_536, 4, 16), (1_500_000, 4, 255)] {
            let mut h = heap();
            // The policy itself, also when the environment asks for stress.
            collect::install(&mut h);
            debug::set_flags(&mut h, 0);
            h.gc.external(64);
            h.gc.policy.last_objects = objects;
            h.gc.policy.full_growth = growth;
            for _ in 1..interval {
                collect::idle(&mut h);
            }
            assert_eq!(h.gc.debug.stats.collections[Strength::Full as usize], 0);
            collect::idle(&mut h);
            assert_eq!(h.gc.debug.stats.collections[Strength::Full as usize], 1);
            assert_eq!(h.gc.external_idles, 0);
        }
        for pressure in [true, false] {
            let mut h = heap();
            h.gc.external(64);
            h.gc.policy.last_objects = 1_500_000;
            h.gc.policy.full_growth = 4;
            h.gc.pressure_due = pressure;
            h.gc.policy.idle_full_owed = !pressure;
            collect::idle(&mut h);
            assert_eq!(h.gc.debug.stats.collections[Strength::Full as usize], 1);
        }
    }
}

#[test]
fn large_acyclic_births_trigger_zct_without_charging_cycles() {
    unsafe fn checkpoint(h: &mut Heap) {
        assert!(!h.gc.pressure_due);
        run(h, Strength::Zct, &[]);
    }
    unsafe {
        let mut h = heap();
        h.before_allocate = Some(checkpoint);
        h.allocate(TYPE_ASCII_STRING, 8 << 20, Birth::Normal);
        assert_eq!(h.gc.pressure(), 0);
        h.allocate(TYPE_ASCII_STRING, 32, Birth::Normal);
        assert_eq!(h.allocator.live_bytes, 32);
        h.allocate(TYPE_ASCII_STRING, 32, Birth::Normal);
        assert_eq!(h.allocator.live_bytes, 64);
    }
}

/// A counted leaf stays outside the graph. Its only owner here is a weak entry or a registration.
#[test]
fn full_keeps_and_releases_leaves_owned_by_weak_records() {
    unsafe {
        let mut h = heap();
        let table = node(&mut h, Birth::NoZct);
        count::pin(value(table));
        let leaf = |h: &mut Heap| h.allocate(TYPE_ASCII_STRING, 32, Birth::Normal);
        let (key, _) = cycle(&mut h, Birth::NoZct);
        let (target, _) = cycle(&mut h, Birth::NoZct);
        count::pin(value(key));
        count::pin(value(target));
        let (entry, held) = (leaf(&mut h), leaf(&mut h));
        assert_eq!(weak::put(&mut h, value(table), value(key), value(entry)), STATUS_OK);
        assert_eq!(weak::register(&mut h, value(table), value(target), value(held), VAL_UNDEFINED), STATUS_OK);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(((*entry).ref_count, (*held).ref_count), (1, 1));
        count::unpin(&mut h, value(key));
        count::unpin(&mut h, value(target));
        run(&mut h, Strength::Full, &[]);
        // The entry died with its key. The held value waits for the callback.
        assert!(!h.allocator.owns_object(entry.cast()));
        assert_eq!(((*held).ref_count, h.gc.weak.pending_count()), (1, 1));
    }
}

#[test]
fn an_object_named_twice_in_the_zct_is_freed_once() {
    unsafe {
        for invalidated in [false, true] {
            let mut h = heap();
            let leaf = crate::object::string::from_ascii(&mut h, b"once", Birth::Normal).cast::<ObjectHeader>();
            h.gc.zct.push(leaf);
            assert_eq!(h.gc.zct.len(), 2);
            h.allocator.zct_invalidated = invalidated;
            run(&mut h, Strength::Zct, &[]);
            assert_eq!(h.allocator.live_bytes, 0);
        }
    }
}
