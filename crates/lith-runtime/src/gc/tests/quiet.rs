//! A Full that waits for a quiet moment, and gives up when work arrives.
use super::*;
use core::cell::Cell;

#[test]
fn a_long_full_waits_for_quiet_and_a_needed_one_does_not() {
    let mut h = heap();
    let gc = &mut h.gc;
    gc.cyclic_live_bytes = 8 << 20;
    gc.allocated_pressure = 8 << 20;
    gc.policy.after_full(16 << 20, 8 << 20);
    let mut window = |change: &dyn Fn(&mut crate::gc::GcState)| {
        gc.policy.full_cost = (10_000_000, 8 << 20);
        gc.pressure_due = false;
        change(gc);
        collect::schedule_idle(gc, || 5);
        gc.policy.idle_window
    };
    let later = Some(5 + collect::IDLE_QUIET);
    assert_eq!(window(&|_| ()), later);
    assert_eq!(window(&|gc| gc.pressure_due = true), None);
    // A short Full is not worth a delay.
    assert_eq!(window(&|gc| gc.policy.full_cost = (collect::DEFER_MIN - 1, 8 << 20)), None);
    // Near the threshold it would soon stop a job.
    assert_eq!(window(&|gc| gc.cyclic_live_bytes = 14 << 20), None);
    // After an unproductive Full the threshold is far, twice the survivors is not.
    assert_eq!(window(&|gc| { gc.policy.after_full(8 << 20, 8 << 20); gc.cyclic_live_bytes = 15 << 20 }), later);
    assert_eq!(window(&|gc| gc.cyclic_live_bytes = 16 << 20), None);
    assert_eq!(window(&|gc| gc.cyclic_live_bytes = 8 << 20), later);
    // Half of the allocation is enough for a quiet moment, less is not.
    assert_eq!(window(&|gc| gc.allocated_pressure = 4 << 20), later);
    assert_eq!(window(&|gc| gc.allocated_pressure = (4 << 20) - 1), None);
    assert_eq!(window(&|gc| gc.allocated_pressure = 0), None);
    // The share of wall time holds in a quiet moment too.
    assert_eq!(window(&|gc| gc.policy.idle_after = u64::MAX), None);
    assert_eq!(window(&|gc| gc.policy.idle_full_owed = true), later);
    assert_eq!(window(&|gc| gc.policy.idle_exit = true), None);
}

#[test]
fn an_observable_death_waits_a_second_at_most() {
    unsafe {
        for observable in [false, true] {
            let mut h = heap();
            let target = node(&mut h, Birth::NoZct);
            count::pin(value(target));
            if observable {
                assert_eq!(weak::register(&mut h, VAL_UNDEFINED, value(target), Value::number(1.0), VAL_UNDEFINED), STATUS_OK);
            }
            h.gc.policy.after_full(32 << 20, 32 << 20);
            h.gc.policy.full_cost = (10_000_000, h.gc.pressure());
            // A job every 50 ms: never quiet.
            let mut run = |from: u64| (0..100).map(|i| from + i * 50_000_000).find(|&now| {
                h.gc.policy.idle_full_owed = true;
                collect::schedule_idle(&mut h.gc, || now);
                h.gc.policy.idle_window.is_none()
            });
            assert_eq!(run(7), observable.then_some(7 + collect::OBSERVED_MAX));
        }
    }
}

/// Jobs every 50 ms, each with its checkpoint, and half the allocation a Full needs: every job puts the quiet Full off.
#[test]
fn a_deferral_does_not_stop_the_walk_for_external_resources() {
    unsafe {
        for (observable, wait) in [(true, collect::OBSERVED_MAX), (false, collect::EXTERNAL_MAX)] {
            let mut h = heap();
            collect::install(&mut h);
            debug::set_flags(&mut h, 0);
            let own = crate::object::table::new(&mut h, TYPE_MAP, Birth::NoZct);
            assert_eq!(crate::object::table::set(&mut h, own, Value::number(1.0), Value(own as u64)), STATUS_OK);
            if observable {
                assert_eq!(weak::register(&mut h, VAL_UNDEFINED, Value(own as u64), Value::number(1.0), VAL_UNDEFINED), STATUS_OK);
            }
            h.gc.external(64);
            h.gc.policy.after_full(32 << 20, 8 << 20);
            h.gc.allocated_pressure = 4 << 20;
            h.gc.policy.full_cost = (10_000_000, h.gc.pressure());
            let job = 50_000_000;
            let ran = (0..1000).map(|i| i * job).find(|&now| {
                collect::schedule_idle(&mut h.gc, || now);
                assert!(now != 0 || h.gc.policy.idle_window.is_some() && h.gc.policy.put_off.is_none());
                collect::idle(&mut h);
                h.gc.debug.stats.collections[Strength::Full as usize] != 0
            });
            // Due with the eighth job, then put off for so long at most.
            assert_eq!(ran, Some(7 * job + wait), "observable: {observable}");
            assert_eq!(h.gc.weak.pending(), observable);
            assert_eq!((h.gc.external_idles, h.gc.policy.put_off), (0, None));
        }
    }
}

/// Buffers held by dead cycles, one more with every job and no WeakRef: pressure ends the wait, not `EXTERNAL_MAX`.
#[test]
fn dropped_external_memory_does_not_pile_up_while_a_full_waits() {
    use crate::object::{bytes, table};
    const MIB: usize = 1 << 20;
    unsafe {
        let mut h = heap();
        collect::install(&mut h);
        debug::set_flags(&mut h, 0);
        // Only the job boundaries collect here.
        h.before_allocate = None;
        for _ in 0..8 { count::pin(Value(bytes::new(&mut h, MIB, Birth::NoZct) as u64)); }
        let trace = crate::gc::trace::CompiledTrace::new(&h);
        collect::collect_with_roots(&mut h, &trace, Strength::Full, Roots::default());
        let (live, before) = (h.gc.external_bytes, h.gc.debug.stats.collections[Strength::Full as usize]);
        assert_eq!(live, 8 * MIB);
        let (mut peak, mut deferred) = (0, 0);
        for now in (0..collect::EXTERNAL_MAX).step_by(50_000_000) {
            let own = table::new(&mut h, TYPE_MAP, Birth::NoZct);
            let buffer = bytes::new(&mut h, MIB, Birth::NoZct);
            for (key, v) in [(1.0, own as u64), (2.0, buffer as u64)] {
                assert_eq!(table::set(&mut h, own, Value::number(key), Value(v)), STATUS_OK);
            }
            peak = peak.max(h.gc.external_bytes);
            // As long as in a large heap.
            h.gc.policy.full_cost = (10_000_000, h.gc.pressure());
            h.gc.policy.idle_after = 0;
            collect::schedule_idle(&mut h.gc, || now);
            deferred += usize::from(h.gc.policy.idle_window.is_some());
            collect::idle(&mut h);
        }
        let fulls = h.gc.debug.stats.collections[Strength::Full as usize] - before;
        // 200 MiB were dropped. The heap never held more garbage than live bytes, give or take one job.
        assert!(peak <= 2 * live + MIB, "{} MiB", peak / MIB);
        assert!(fulls >= 200 / 9 && deferred > 50, "{fulls} Fulls, {deferred} jobs put one off");
    }
}

struct Census {
    objects: Vec<(usize, Vec<u8>)>,
    state: (usize, usize, usize, bool, usize, usize, Vec<usize>),
}
unsafe fn census(h: &Heap) -> Census {
    let gc = &h.gc;
    let bytes = |p: *mut ObjectHeader| core::slice::from_raw_parts(p.cast::<u8>(), h.allocator.allocation_size(p)).to_vec();
    Census {
        objects: h.allocator.objects().map(|p| (p as usize, bytes(p))).collect(),
        state: (h.allocator.live_bytes, gc.pressure(), gc.allocated_pressure, gc.policy.idle_full_owed,
            gc.policy.full_threshold, gc.weak.pending_count(), gc.zct.iter().map(|&p| p as usize).collect()),
    }
}
/// Live and dead cycles, a leaf on each, a weak entry, a finalizer, a large object; enough pages for several polls.
unsafe fn mixed(h: &mut Heap) {
    let table = node(h, Birth::NoZct);
    count::pin(value(table));
    for i in 0..9000 {
        let (a, b) = cycle(h, Birth::NoZct);
        let leaf = h.allocate(TYPE_ASCII_STRING, 32, Birth::NoZct);
        edge(b, 1, leaf);
        if i % 2 == 0 { count::pin(value(a)); }
        if i % 500 < 2 {
            assert_eq!(weak::put(h, value(table), value(a), value(leaf)), STATUS_OK);
            assert_eq!(weak::register(h, VAL_UNDEFINED, value(b), Value::number(i as f64), VAL_UNDEFINED), STATUS_OK);
        }
    }
    let array = count::allocate_array(h, TYPE_VALUE_ARRAY, 2000, Birth::NoZct);
    count::pin(value(array));
    h.gc.policy.idle_full_owed = true;
}

#[test]
fn a_full_stopped_at_any_poll_leaves_the_heap_as_it_was() {
    unsafe {
        let mut h = heap();
        mixed(&mut h);
        let before = census(&h);
        let mut polls = 0;
        loop {
            h.gc.policy.abandoned = 0;
            let left = Cell::new(polls);
            collect::quiet_with(&mut h, &Graph, &|| { left.set(left.get() - 1); left.get() < 0 });
            if h.gc.policy.abandoned == 0 { break; }
            assert!(h.gc.scratch.is_none(), "retained scratch after poll {polls}");
            let after = census(&h);
            assert!(before.objects == after.objects, "objects changed, stopped at poll {polls}");
            assert_eq!(before.state, after.state, "stopped at poll {polls}");
            for page in h.allocator.occupied_pages() { assert_eq!((*page).gc_base, u32::MAX); }
            assert_eq!(h.gc.debug.stats.collections[Strength::Full as usize], 0);
            polls += 1;
        }
        assert!(polls > 10, "{polls} polls");
        // The Full that ran to its end found what an undisturbed one finds.
        let mut twin = heap();
        mixed(&mut twin);
        run(&mut twin, Strength::Full, &[]);
        assert_eq!(h.allocator.objects().count(), twin.allocator.objects().count());
        assert_eq!(h.allocator.live_bytes, twin.allocator.live_bytes);
        assert_eq!(h.gc.weak.pending_count(), twin.gc.weak.pending_count());
        assert!(!h.gc.policy.idle_full_owed);
    }
}

#[test]
fn a_dead_graph_still_polls_during_classification_and_removal() {
    use crate::gc::solver::POLL;
    unsafe {
        let mut h = heap();
        const BATCHES: usize = 6;
        for _ in 0..BATCHES * POLL / 2 { cycle(&mut h, Birth::NoZct); }
        h.gc.policy.idle_full_owed = true;
        let pages = h.allocator.occupied_pages().count();
        // Beyond the page walk, root scan and classification, interrupt in the dead rows.
        let polls = Cell::new(0);
        collect::quiet_with(&mut h, &Graph, &|| {
            polls.set(polls.get() + 1);
            polls.get() == pages + 3 * BATCHES
        });
        assert_eq!(h.gc.policy.abandoned, 1);
        assert_eq!(h.allocator.objects().count(), BATCHES * POLL);
        run(&mut h, Strength::Full, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}

#[test]
fn giving_up_is_bounded() {
    unsafe {
        let mut h = heap();
        mixed(&mut h);
        let live = h.allocator.live_bytes;
        for n in 1..=collect::ABANDON_MAX {
            collect::quiet_with(&mut h, &Graph, &|| true);
            assert_eq!((h.gc.policy.abandoned, h.allocator.live_bytes), (n, live));
        }
        collect::quiet_with(&mut h, &Graph, &|| true);
        assert_eq!(h.gc.policy.abandoned, 0);
        assert!(h.allocator.live_bytes < live);
    }
}
