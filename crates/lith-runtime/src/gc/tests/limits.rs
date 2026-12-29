//! Heaps with more references than the 32-bit graph holds. The limits are lowered, the heaps are small.
use super::*;
use crate::gc::graph::{Limits, Scratch};

/// A live and a dead cycle, a pinned object that both point at, and acyclic garbage. Returns the pinned object.
unsafe fn mixed(h: &mut Heap) -> *mut ObjectHeader {
    let pinned = node(h, Birth::NoZct);
    for live in [false, true] {
        let (a, b) = cycle(h, Birth::NoZct);
        edge(a, 1, pinned);
        edge(b, 1, pinned);
        if live { count::pin(value(a)); }
    }
    (*pinned).ref_count = IMMORTAL_COUNT;
    node(h, Birth::Normal);
    pinned
}

#[test]
fn a_heap_too_large_for_the_graph_keeps_its_cycles_and_grows() {
    unsafe {
        let mut h = heap();
        mixed(&mut h);
        h.gc.scratch = Some(Scratch::with_limits(Limits { pinned: usize::MAX, edges: 7 }));
        h.gc.pressure_due = true;
        h.gc.policy.idle_full_owed = true;
        run(&mut h, Strength::Full, &[]);
        // Eight edges. The acyclic object went, both cycles stay, and nothing asks for the next Full at once.
        assert_eq!((h.allocator.objects().count(), h.gc.policy.last_objects), (5, 5));
        assert!(!h.gc.pressure_due && !h.gc.policy.idle_full_owed && h.gc.policy.abandoned == 0);
        assert_eq!(h.gc.allocated_pressure, 0);
        for page in h.allocator.occupied_pages() { assert_eq!((*page).gc_base, u32::MAX); }
        // The same heap within the limit.
        h.gc.scratch = Some(Scratch::with_limits(Limits { pinned: usize::MAX, edges: 8 }));
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), 3);
    }
}

#[test]
fn weak_values_and_held_values_count_toward_saturation() {
    unsafe {
        let mut h = heap();
        let object = mixed(&mut h);
        let target = node(&mut h, Birth::NoZct);
        count::pin(value(target));
        assert_eq!(weak::put(&mut h, VAL_UNDEFINED, value(target), value(object)), STATUS_OK);
        assert_eq!(weak::register(&mut h, VAL_UNDEFINED, value(target), value(object), VAL_UNDEFINED), STATUS_OK);
        // Eight strong edges and two conditional owners, both debited by validate_input.
        let mut s = Scratch::with_limits(Limits { pinned: 10, edges: 8 });
        assert_eq!(s.residual(&h, &Graph, object), i32::MAX as u32);
        h.gc.scratch = Some(s);
        run(&mut h, Strength::Full, &[]);
        assert_eq!((*object).ref_count, IMMORTAL_COUNT);
    }
}

#[test]
fn a_pinned_object_is_a_root_however_many_edges_reach_it() {
    unsafe {
        for pinned in [0, 8, 9] {
            let mut h = heap();
            let object = mixed(&mut h);
            h.gc.scratch = Some(Scratch::with_limits(Limits { pinned, edges: usize::MAX }));
            run(&mut h, Strength::Full, &[]);
            assert_eq!(h.allocator.objects().count(), 3, "from {pinned} edges");
            assert_eq!((*object).ref_count, IMMORTAL_COUNT);
        }
        // Owners beyond the count: without its own rule the residual of the object would be zero, and it would die.
        let mut h = heap();
        let object = mixed(&mut h);
        let mut s = Scratch::with_limits(Limits { pinned: 8, edges: usize::MAX });
        assert_eq!(s.residual(&h, &Graph, object), i32::MAX as u32);
        s = Scratch::with_limits(Limits { pinned: 9, edges: usize::MAX });
        assert_eq!(s.residual(&h, &Graph, object), IMMORTAL_COUNT - 4);
    }
}

#[test]
fn a_zero_count_backlog_shrinks_while_births_go_on() {
    unsafe {
        let mut h = heap();
        // Its garbage alone would ask for a Full, which this test does not run and nothing else clears.
        h.gc.policy.full_threshold = usize::MAX;
        for _ in 0..3 * collect::RECLAIM_MAX {
            node(&mut h, Birth::Normal);
        }
        run(&mut h, Strength::Zct, &[]);
        for _ in 0..3 {
            let left = h.gc.zct.len();
            while !h.gc.allocation_due() {
                node(&mut h, Birth::Normal);
            }
            run(&mut h, Strength::Zct, &[]);
            assert!(h.gc.zct.len() < left, "{} waiting after {left}", h.gc.zct.len());
        }
    }
}
