use super::*;
use crate::{gc::trace::CompiledTrace, heap::Mode, test_support::Program};
fn heap() -> Heap {
    Heap::new(Mode::Isolate, ptr::null())
}
unsafe fn scalar(heap: &mut Heap, birth: Birth) -> *mut ObjectHeader {
    allocate_slots(heap, TYPE_CAPTURED_SCALAR, 1, birth)
}
fn value(p: *mut ObjectHeader) -> Value {
    Value(p as u64)
}
#[test]
fn births_release_zct_immortal_and_pin() {
    unsafe {
        let mut h = heap();
        let a = scalar(&mut h, Birth::Normal);
        assert_eq!(h.gc.zct, [a]);
        zct_enter(&mut h, a);
        assert_eq!(h.gc.zct, [a]);
        retain(value(a));
        release(&mut h, value(a));
        assert_eq!(h.gc.zct, [a]);
        let b = scalar(&mut h, Birth::NoZct);
        assert_eq!((*b).ref_count, 0);
        assert_eq!((*b).type_and_flags & HF_IN_ZCT, 0);
        pin(value(b));
        pin(value(b));
        assert_eq!((*b).ref_count, 2);
        unpin(&mut h, value(b));
        assert_eq!(h.gc.zct.len(), 1);
        unpin(&mut h, value(b));
        assert_eq!(h.gc.zct, [a, b]);
        immortal(b);
        retain(value(b));
        assert_eq!((*b).ref_count, IMMORTAL_COUNT);
        release(&mut h, value(b));
        assert_eq!((*b).ref_count, IMMORTAL_COUNT);
        for _ in 0..10 {
            retain(value(b));
            release(&mut h, value(b));
        }
        assert_eq!((*b).ref_count, IMMORTAL_COUNT);
        for v in [VAL_NULL, VAL_UNDEFINED, VAL_HOLE, Value::number(4.0)] {
            retain(v);
            release(&mut h, v);
        }
        assert_eq!(h.gc.zct, [a, b]);
    }
}
#[test]
fn static_readonly_headers_are_never_written() {
    unsafe {
        let region = crate::platform::memory::map(65536).unwrap();
        let p = region.as_ptr().cast::<ObjectHeader>();
        p.write(ObjectHeader {
            ref_count: IMMORTAL_COUNT,
            type_and_flags: TYPE_CAPTURED_SCALAR.0 | HF_STATIC | HF_READ_ONLY,
        });
        region
            .protect(0, 65536, crate::platform::memory::Protection::Read)
            .unwrap();
        let mut h = heap();
        retain(value(p));
        release(&mut h, value(p));
        immortal(p);
        zct_enter(&mut h, p);
        assert!(h.gc.zct.is_empty());
    }
}

#[test]
fn wide_header_updates_preserve_flags_and_saturate() {
    unsafe {
        let mut h = heap();
        let p = scalar(&mut h, Birth::NoZct);
        let flags = TYPE_CAPTURED_SCALAR.0 | HF_READ_ONLY | HF_HAS_WEAK;
        (*p).type_and_flags = flags;
        (*p).ref_count = u32::MAX;
        retain(value(p));
        assert_eq!((*p).ref_count, IMMORTAL_COUNT);
        assert_eq!((*p).type_and_flags, flags);
        (*p).ref_count = 2;
        assert!(decrement::<false>(value(p)).is_null());
        assert_eq!((*p).ref_count, 1);
        assert_eq!((*p).type_and_flags, flags);
        assert_eq!(decrement::<false>(value(p)), p);
        assert_eq!((*p).ref_count, 0);
        assert_eq!((*p).type_and_flags, flags);
    }
}
#[test]
fn registered_and_unregistered_births_are_disjoint() {
    unsafe {
        let mut h = heap();
        let a = scalar(&mut h, Birth::Normal);
        let b = scalar(&mut h, Birth::NoZct);
        birth(&mut h, a, Birth::Normal);
        assert_eq!(h.gc.zct, [a]);
        assert_eq!(h.gc.unregistered_births, 1);
        assert_eq!((*b).type_and_flags & HF_IN_ZCT, 0);
        let c = h.allocate(TYPE_CAPTURED_SCALAR, 1024, Birth::Normal);
        assert_eq!(h.gc.zct, [a, c]);
    }
}
#[test]
fn detached_counts_without_registration_free_or_collection() {
    unsafe {
        unsafe fn forbidden(_: &mut Heap) {
            panic!("detached collection");
        }
        let mut h = Heap::detached();
        h.gc.zct_limit = 0;
        h.before_allocate = Some(forbidden);
        let p = scalar(&mut h, Birth::Normal);
        retain(value(p));
        release(&mut h, value(p));
        zct_enter(&mut h,p);
        assert_eq!((*p).ref_count, 0);
        assert_eq!(h.allocator.objects().count(), 1);
        assert!(h.gc.zct.is_empty());
    }
}
#[test]
fn allocation_hook_is_only_at_safe_points() {
    unsafe {
        unsafe fn collect(h: &mut Heap) {
            h.gc.flags += 1;
            h.gc.unregistered_births = 0;
        }
        let mut h = heap();
        h.gc.zct_limit = 2;
        h.before_allocate = Some(collect);
        scalar(&mut h, Birth::NoZct);
        scalar(&mut h, Birth::NoZct);
        assert_eq!(h.gc.flags, 0);
        scalar(&mut h, Birth::NoZct);
        assert_eq!(h.gc.flags, 1);
        // Quiet storage allocation cannot call the collection hook.
        h.allocator.allocate(32);
        assert_eq!(h.gc.flags, 1);
    }
}

// Test-owned graph: two Value slots, visited generically. Scalar bits, duplicate
// edges, shared children and long chains exercise the exact count semantics.
struct GraphTrace;
unsafe impl Trace for GraphTrace {
    unsafe fn trace<V: Visitor>(&self, p: *mut ObjectHeader, v: &mut V) {
        v.visit(p.add(1).cast::<Value>());
        v.visit(p.add(1).cast::<Value>().add(1));
    }
    unsafe fn dispose(&self, _: *mut ObjectHeader, _: &mut crate::allocator::Allocator) {}
}
unsafe fn node(h: &mut Heap, left: Value, right: Value) -> *mut ObjectHeader {
    let p = allocate_slots(h, TypeId(22), 2, Birth::Normal);
    p.add(1).cast::<Value>().write(left);
    p.add(1).cast::<Value>().add(1).write(right);
    retain(left);
    retain(right);
    p
}
#[test]
fn cascade_duplicate_edges_shared_and_stack_roots() {
    unsafe {
        let mut h = heap();
        let shared = node(&mut h, VAL_NULL, VAL_UNDEFINED);
        let stack_root = node(&mut h, VAL_NULL, VAL_NULL);
        let mut roots=RootSnapshot::default(); roots.mark(stack_root);
        let left = node(&mut h, value(shared), value(shared));
        let root = node(&mut h, value(left), value(stack_root));
        assert_eq!((*shared).ref_count, 2);
        let mut snapshot = mem::take(&mut h.gc.zct);
        snapshot.reverse(); // root first, old child entries are still pending
        (*root).type_and_flags &= !HF_IN_ZCT;
        dispose(&mut h, root, &GraphTrace, &roots);
        for &p in snapshot.iter().skip(1) {
            assert_eq!((*p).type_and_flags & HF_IN_ZCT, 0);
        }
        assert!(h.gc.zct.is_empty());
        assert_eq!(h.gc.kept, [stack_root]);
        roots.clear();
        finish_dead_large(&mut h);
        finish_kept(&mut h);
        assert_eq!(h.gc.zct, [stack_root]);
        assert!(h.gc.kept.is_empty());
        assert_eq!(h.allocator.objects().collect::<Vec<_>>(), [stack_root]);
        assert_eq!((*stack_root).ref_count, 0);
        assert_ne!((*stack_root).type_and_flags & HF_IN_ZCT, 0);
        assert!(h.gc.work.is_empty());
        roots.clear();
        dispose(&mut h, stack_root, &GraphTrace, &roots);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn leaf_cascade_needs_no_worklist_storage() {
    unsafe {
        let mut h = heap();
        let leaf = node(&mut h, VAL_NULL, VAL_NULL);
        let capacity = h.gc.work.capacity();
        dispose(&mut h, leaf, &GraphTrace, &RootSnapshot::default());
        assert_eq!(h.gc.work.capacity(), capacity);
        assert!(!h.gc.reclaiming);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn deep_cascade_uses_explicit_stack() {
    unsafe {
        let mut h = heap();
        let mut root = VAL_NULL;
        for _ in 0..20000 {
            root = value(node(&mut h, root, Value::number(3.0)));
        }
        dispose(
            &mut h,
            root.0 as *mut ObjectHeader,
            &GraphTrace,
            &RootSnapshot::default(),
        );
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.gc.work.is_empty());
    }
}
#[test]
fn stack_root_stops_cascade() {
    unsafe {
        let mut h = heap();
        let child = node(&mut h, VAL_NULL, VAL_NULL);
        let root = node(&mut h, value(child), VAL_NULL);
        let mut roots=RootSnapshot::default(); roots.mark(child);
        crate::gc::collect::collect_with_roots(&mut h,&GraphTrace,crate::gc::collect::Strength::Zct,roots);
        assert_eq!((*root).type_id(), TYPE_NONE);
        assert_eq!((*child).ref_count, 0);
        assert_ne!((*child).type_and_flags & HF_IN_ZCT, 0);
        assert_eq!(h.allocator.objects().count(), 1);
    }
}
#[test]
fn retired_large_headers_survive_until_snapshots_finish() {
    unsafe {
        let mut h = heap();
        let p = h.allocate(TYPE_CAPTURED_SCALAR, 900, Birth::Normal);
        zct_enter(&mut h,p);
        assert_eq!(h.allocator.large_count(), 1);
        dispose(
            &mut h,
            p,
            &CompiledTrace::EMPTY,
            &RootSnapshot::default(),
        );
        assert_eq!((*p).type_id(), TYPE_NONE);
        assert_eq!(h.allocator.objects().count(), 0);
        assert_eq!(h.gc.dead_large, [p]);
        assert_eq!(h.gc.zct, [p]);
        finish_dead_large(&mut h);
        assert!(h.gc.zct.is_empty());
        assert!(h.gc.dead_large.is_empty());
        assert_eq!(h.allocator.large_count(), 0);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
#[test]
fn arrays_inline_storage_all_kinds_and_zct_disposal() {
    unsafe {
        for ty in [
            TYPE_VALUE_ARRAY,
            TYPE_NUMBER_ARRAY,
        ] {
            for len in [0, 1, 2, 3, 4, 8, 9, 31, 32, 33, 1000] {
                let mut h = heap();
                let p = allocate_array(&mut h, ty, len, Birth::Normal);
                let a = &*p.cast::<ArrayObject<Value>>();
                assert_eq!(a.length, len);
                let expected = match len {
                    0..=3 => 3,
                    _ => len.next_multiple_of(2),
                };
                assert_eq!(a.capacity, expected);
                assert_eq!(a.storage.0.is_null(), len <= 32);
                if ty == TYPE_VALUE_ARRAY {
                    for i in 0..len as usize {
                        assert_eq!(a.data.add(i).read(), VAL_UNDEFINED);
                    }
                }
                if len > 32 {
                    assert_eq!((*a.storage.0.cast::<ArrayStorage>()).owner, p);
                }
                crate::gc::collect::collect_with_roots(&mut h,&CompiledTrace::EMPTY,crate::gc::collect::Strength::Zct,RootSnapshot::default());
                assert_eq!(h.allocator.live_bytes, 0);
                assert_eq!(h.allocator.objects().count(), 0);
            }
        }
    }
}
#[test]
fn first_three_numeric_pushes_share_one_allocation_then_spill() {
    unsafe {
        let mut h = heap();
        let p = allocate_array(&mut h, TYPE_NUMBER_ARRAY, 0, Birth::Normal);
        let a = p.cast::<ArrayObject<f64>>();
        let inline = a.add(1).cast::<f64>();
        for length in 0..=3 {
            assert_eq!((*a).length, length);
            assert_eq!((*a).data, inline);
            assert_eq!(h.allocator.allocation_requests, 1);
            assert_eq!(h.allocator.live_bytes, 64);
            assert_eq!(h.allocator.objects().count(), 1);
            assert_eq!((*a).ext, VAL_NULL);
            assert_eq!(crate::object::array::push(&mut h, a, length as f64), STATUS_OK);
        }
        assert_eq!((*a).length, 4);
        assert_ne!((*a).data, inline);
        assert_eq!(h.allocator.allocation_requests, 2);
        assert_eq!(core::slice::from_raw_parts((*a).data, 4), &[0., 1., 2., 3.]);
        assert_eq!((*a).ext, VAL_NULL);
    }
}
#[test]
fn metadata_traces_value_slots_only() {
    unsafe {
        let program = Program::new();
        let mut h = Heap::new(Mode::Isolate, &*program.info);
        let child = scalar(&mut h, Birth::NoZct);
        let root = allocate_slots(&mut h, TypeId(22), 2, Birth::Normal);
        root.add(1).cast::<Value>().write(value(child));
        root.add(1).cast::<Value>().add(1).write(value(child)); // numeric slot, same bits
        retain(value(child));
        dispose(
            &mut h,
            root,
            &CompiledTrace::root(&*program.info),
            &RootSnapshot::default(),
        );
        assert_eq!(h.allocator.live_bytes, 0);
    }
}

#[test]
fn rc_saturates_and_stays_immortal() {
    unsafe {
        let mut h = heap();
        let p = scalar(&mut h, Birth::NoZct);
        (*p).ref_count = IMMORTAL_COUNT - 1;
        retain(value(p));
        retain(value(p));
        assert_eq!((*p).ref_count, IMMORTAL_COUNT);
        release(&mut h, value(p));
        assert_eq!((*p).ref_count, IMMORTAL_COUNT);
    }
}

#[test]
fn c_release_and_unpin_register_last_references_across_growth() {
    unsafe {
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let a = scalar(&mut iso.heap, Birth::NoZct);
        let b = scalar(&mut iso.heap, Birth::NoZct);
        retain(value(a));
        pin(value(b));
        let before = iso.heap.gc.zct.len();
        iso.heap.gc.zct.shrink_to_fit();
        let raw = (&mut *iso as *mut Isolate).cast();
        lithrt_gc_release(raw, value(a));
        lithrt_gc_unpin(raw, ObjectPtr::from_header(b));
        assert_eq!(&iso.heap.gc.zct[before..], &[a, b]);
    }
}

#[test]
#[should_panic(expected = "RC underflow")]
fn rc_underflow_is_fatal() {
    unsafe {
        let mut h = heap();
        let p = scalar(&mut h, Birth::NoZct);
        release(&mut h, value(p));
    }
}

#[test]
fn boxed_i32_is_not_a_weak_key() {
    unsafe {
        let mut h = heap();
        let p = allocate_slots(&mut h, TYPE_BOXED_I32, 1, Birth::Normal);
        assert!(!crate::gc::weak::is_key(value(p), h.program()));
    }
}

#[test]
fn empty_queue_differs_from_undefined_registry() {
    use crate::gc::weak;
    unsafe {
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let target = allocate_array(&mut iso.heap, TYPE_VALUE_ARRAY, 0, Birth::Normal);
        assert_eq!(weak::register(&mut iso.heap, VAL_UNDEFINED, value(target), VAL_TRUE, VAL_UNDEFINED), STATUS_OK);
        weak::on_free(&mut iso.heap, target);
        assert_eq!(weak::lithrt_weak_fin_registry((&mut *iso as *mut Isolate).cast()), VAL_UNDEFINED);
        assert_eq!(weak::fin_take(&mut iso.heap), VAL_TRUE);
        assert_eq!(weak::lithrt_weak_fin_registry((&mut *iso as *mut Isolate).cast()), VAL_NULL);
    }
}

#[test]
fn stack_verification_enables_candidate_verification() {
    use crate::gc::debug;
    let mut h = heap();
    unsafe { debug::set_flags(&mut h, debug::VERIFY_STACK) };
    assert_ne!(h.gc.flags & debug::VERIFY_CANDIDATES, 0);
}

#[test]
fn live_snapshot_excludes_quarantined_blocks() {
    use crate::gc::debug;
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let p = scalar(&mut h, Birth::NoZct);
        debug::retire(&mut h, p);
        assert_ne!(h.allocator.live_bytes, 0);
        assert_eq!(debug::HeapMemoryStats::of(&h).live, 0);
    }
}

#[test]
fn array_storage_failure_rolls_back_birth() {
    unsafe {
        for policy in [Birth::Normal, Birth::NoZct] {
            let mut h = heap();
            h.allocator.fail_at = Some(2);
            assert!(allocate_array(&mut h, TYPE_VALUE_ARRAY, ARRAY_INLINE_MAX + 1, policy).is_null());
            assert_eq!(h.allocator.allocation_requests, 2);
            assert_eq!(h.allocator.live_bytes, 0);
            assert_eq!(h.gc.pressure(), 0);
            assert!(h.gc.zct.is_empty());
            assert_eq!(h.gc.unregistered_births, 0);
        }
    }
}

fn assert_saturation_after_gc(strength: crate::gc::collect::Strength) {
    unsafe {
        let mut h = heap();
        let child = node(&mut h, VAL_NULL, VAL_NULL);
        let parent = node(&mut h, value(child), VAL_NULL);
        if strength == crate::gc::collect::Strength::Full {
            // Survive the ZCT prepass so the graph solver must drop the edge.
            parent.add(1).cast::<Value>().add(1).write(value(parent));
            retain(value(parent));
        }
        (*child).ref_count = IMMORTAL_COUNT;
        let roots = crate::gc::roots::Roots::from_words(&mut h, &[]);
        crate::gc::collect::collect_with_roots(&mut h, &GraphTrace, strength, roots);
        assert_eq!(h.allocator.objects().collect::<Vec<_>>(), [child]);
        assert_eq!((*child).ref_count, IMMORTAL_COUNT);
    }
}

#[test]
fn zct_preserves_saturation_when_a_parent_dies() {
    assert_saturation_after_gc(crate::gc::collect::Strength::Zct);
}

#[test]
fn full_preserves_saturation_when_a_parent_dies() {
    assert_saturation_after_gc(crate::gc::collect::Strength::Full);
}
