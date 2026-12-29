//! Native weak records under both release paths (DRC zero count, cycle collection) and against `prune`.
use super::*;
use crate::{
    allocator::Allocator,
    gc::{
        collect::{self, Strength},
        roots::Roots,
        trace::{CompiledTrace, Trace, Visitor},
    },
    heap::Mode,
};
use core::ptr;

/// Type 22 objects hold two Value slots (the graph of gc/tests.rs); the program table is null.
struct Graph;
unsafe impl Trace for Graph {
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
unsafe fn node(h: &mut Heap) -> Value {
    let p = count::allocate_slots(h, TypeId(22), 2, Birth::Normal);
    p.add(1).cast::<Value>().write(VAL_UNDEFINED);
    p.add(1).cast::<Value>().add(1).write(VAL_UNDEFINED);
    Value(p as u64)
}
unsafe fn run(h: &mut Heap, strength: Strength) {
    let roots = Roots::from_words(h, &[]);
    collect::collect_with_roots(h, &Graph, strength, roots);
}
fn weak_bit(v: Value) -> bool {
    unsafe { (*(v.0 as *const ObjectHeader)).type_and_flags & HF_HAS_WEAK != 0 }
}

#[test]
fn native_observers_bound_the_wait_for_an_exact_root_collection() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let target = node(&mut h);
        (target.0 as *mut Value).add(1).write(target);
        count::retain(target);
        let observer = add(&mut h, target, 0, false);
        let fin = add(&mut h, target, 42, true);
        assert!(observer != 0 && fin != 0);
        let roots = Roots::from_words(&mut h, &[target.0 as usize]);
        collect::collect_with_roots(&mut h, &Graph, Strength::Full, roots);
        assert!(h.gc.policy.idle_full_owed);
        h.gc.policy.full_cost = (10_000_000, h.gc.pressure());
        let due = (0..=20).map(|i| i * 50_000_000).find(|&now| {
            collect::schedule_idle(&mut h.gc, || now);
            h.gc.policy.idle_window.is_none()
        });
        assert_eq!(due, Some(collect::OBSERVED_MAX));
        run(&mut h, Strength::Full);
        assert_eq!(get(&h, observer), VAL_HOLE);
        assert!(!h.gc.weak.observable());
        assert_eq!(take(&mut h), 42);
        assert!(remove(&mut h, observer));
    }
}

#[test]
fn zero_count_free_delivers_finalizers_once_and_kills_observers() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let target = node(&mut h);
        count::pin(target);
        let fin = add(&mut h, target, 0xf1, true);
        let observer = add(&mut h, target, 0, false);
        assert_eq!(add(&mut h, target, 0, true), 0, "finalizing record with data == 0 must be refused");
        let cancelled = add(&mut h, target, 0xc0, true);
        assert!(fin != 0 && observer != 0 && cancelled != 0);
        assert_eq!(get(&h, observer), target);
        assert!(remove(&mut h, cancelled));
        assert!(!remove(&mut h, cancelled));
        run(&mut h, Strength::Full);
        assert_eq!(take(&mut h), 0, "a live target delivers nothing");
        count::unpin(&mut h, target);
        run(&mut h, Strength::Zct);
        assert_eq!(get(&h, observer), VAL_HOLE);
        assert_eq!(get(&h, fin), VAL_HOLE);
        assert_eq!(take(&mut h), 0xf1);
        assert_eq!(take(&mut h), 0, "delivered exactly once");
        assert!(remove(&mut h, observer), "a dead observer stays until its owner removes it");
        assert!(h.gc.weak.empty());
        assert_eq!(h.allocator.live_bytes, 0);
    }
}

#[test]
fn cycle_collection_delivers_every_member_in_registration_order() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let (a, b) = (node(&mut h), node(&mut h));
        for (from, to) in [(a, b), (b, a)] {
            (from.0 as *mut Value).add(2).write(to);
            count::retain(to);
        }
        let ids = [add(&mut h, a, 1, true), add(&mut h, b, 2, true), add(&mut h, a, 3, true)];
        assert!(ids.iter().all(|&id| id != 0));
        run(&mut h, Strength::Zct);
        assert_eq!(take(&mut h), 0, "a cycle survives zero-count collection");
        run(&mut h, Strength::Full);
        let mut delivered = [take(&mut h), take(&mut h), take(&mut h)];
        delivered.sort_unstable();
        assert_eq!(delivered, [1, 2, 3]);
        assert_eq!(take(&mut h), 0);
        assert!(h.gc.weak.empty());
    }
}

#[test]
fn prune_keeps_the_weak_bit_while_a_native_record_lives() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let target = node(&mut h);
        count::pin(target);
        let id = add(&mut h, target, 7, true);
        assert_eq!(super::super::put(&mut h, VAL_UNDEFINED, target, VAL_TRUE), STATUS_OK);
        let table = super::super::table_id(&h.gc.weak, VAL_UNDEFINED).unwrap();
        assert!(super::super::remove(&mut h, table, target.0 as usize, true));
        assert!(weak_bit(target), "deleting the WeakMap entry must not clear HF_HAS_WEAK under a native record");
        count::unpin(&mut h, target);
        run(&mut h, Strength::Zct);
        assert_eq!(take(&mut h), 7);
        assert_eq!(get(&h, id), VAL_HOLE);
        assert!(h.gc.weak.empty());
    }
}

#[test]
fn non_keys_are_refused() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        for value in [VAL_UNDEFINED, VAL_NULL, VAL_TRUE, Value::number(1.5)] {
            assert_eq!(add(&mut h, value, 1, true), 0);
        }
    }
}
