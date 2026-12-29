//! A dead weak key releases its value in the middle of a sweep: the value is registered anew while the old snapshot is
//! still being read (ZctSnapshot.lean `weak_release_registers`).
use super::*;

/// A key without owners and its value, whose only owner is the weak record. Born, and so registered, in the given order.
unsafe fn weak_pair(h: &mut Heap, value_first: bool) -> *mut ObjectHeader {
    let first = node(h, Birth::Normal);
    let second = node(h, Birth::Normal);
    let (entry, key) = if value_first { (first, second) } else { (second, first) };
    assert_eq!(weak::put(h, VAL_UNDEFINED, value(key), value(entry)), STATUS_OK);
    entry
}
unsafe fn live(h: &Heap) -> Vec<*mut ObjectHeader> {
    h.allocator.objects().collect()
}

#[test]
fn a_value_released_behind_the_sweep_waits_for_the_next_one() {
    unsafe {
        let mut h = heap();
        let entry = weak_pair(&mut h, true);
        // Unread when the value is registered again.
        node(&mut h, Birth::Normal);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!((live(&h), &h.gc.zct[..]), (vec![entry], &[entry][..]));
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}

#[test]
fn a_value_released_ahead_of_the_sweep_goes_in_the_same_one() {
    unsafe {
        let mut h = heap();
        weak_pair(&mut h, false);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
        assert!(h.gc.zct.is_empty());
    }
}

/// Stale entries can name an address twice. A cascade gives no owner to what has none, so what the sweep kept once stays
/// unregistered for the rest of the snapshot (ZctSnapshot.lean `consumed_once`).
#[test]
fn an_object_named_twice_is_kept_once() {
    unsafe {
        let mut h = heap();
        let kept = node(&mut h, Birth::Normal);
        weak_pair(&mut h, true);
        let mut zero = core::mem::take(&mut h.gc.zct);
        zero.push(kept);
        let roots = Roots::from_words(&mut h, &[kept as usize]);
        h.gc.reclaiming = true;
        count::sweep(&mut h, &zero, &Graph, &roots, usize::MAX);
        h.gc.reclaiming = false;
        assert_eq!(h.gc.kept, [kept]);
        assert_eq!(((*kept).ref_count, (*kept).type_and_flags & HF_IN_ZCT), (0, 0));
    }
}

#[test]
fn a_full_drains_both_orders() {
    unsafe {
        for value_first in [false, true] {
            let mut h = heap();
            weak_pair(&mut h, value_first);
            run(&mut h, Strength::Full, &[]);
            assert_eq!(h.allocator.live_bytes, 0);
            assert!(h.gc.zct.is_empty());
        }
    }
}

#[test]
fn a_spent_budget_carries_the_unread_entry_beside_the_new_one() {
    unsafe {
        let mut h = heap();
        let entry = weak_pair(&mut h, true);
        let unread = node(&mut h, Birth::Normal);
        let zero = core::mem::take(&mut h.gc.zct);
        let roots = Roots::from_words(&mut h, &[]);
        h.gc.reclaiming = true;
        count::sweep(&mut h, &zero, &Graph, &roots, 1);
        h.gc.reclaiming = false;
        assert_eq!(h.gc.zct, [entry, unread]);
        assert!(h.gc.zct.iter().all(|&p| (*p).type_and_flags & HF_IN_ZCT != 0));
        run(&mut h, Strength::Zct, &[]);
        assert_eq!(h.allocator.live_bytes, 0);
    }
}
