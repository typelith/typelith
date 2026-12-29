//! Shadow model: logical IDs, exact roots and a least fixed point, independent
//! of addresses, trial deletion, kernel output and the collector's worklist.
use super::*;
use std::collections::BTreeMap;

const N: usize = 12;
type Id = usize;

#[derive(Clone, Copy, Debug)]
enum Op {
    DropRoots,
    Store(Id, usize, Id),
    Pin(Id),
    Stack(Id),
    Put(Id, Id, Id),
    Register(Id, Id, Id),
}
use Op::*;

#[derive(Default)]
struct Shadow {
    pinned: [bool; N],
    stack: [bool; N],
    slots: [[Option<Id>; 2]; N],
    tables: BTreeMap<(Id, Id), Id>,
    registrations: Vec<(Id, Id, Id)>,
}

impl Shadow {
    fn collect(&mut self) -> ([bool; N], [u32; N], Vec<Id>) {
        let mut live = self.pinned;
        for (i, &root) in self.stack.iter().enumerate() {
            live[i] |= root;
        }
        loop {
            let before = live;
            for (i, slots) in self.slots.iter().enumerate() {
                if before[i] {
                    for &child in slots.iter().flatten() {
                        live[child] = true;
                    }
                }
            }
            for (&(owner, key), &v) in &self.tables {
                live[v] |= before[owner] && before[key];
            }
            for &(reg, _, held) in &self.registrations {
                live[held] |= before[reg];
            }
            if before == live {
                break;
            }
        }

        let mut rc = self.pinned.map(u32::from);
        for (i, slots) in self.slots.iter_mut().enumerate() {
            if !live[i] {
                *slots = [None; 2];
            }
            for &child in slots.iter().flatten() {
                rc[child] += 1;
            }
        }
        self.tables.retain(|&(owner, key), v| {
            let keep = live[owner] && live[key];
            rc[*v] += u32::from(keep);
            keep
        });
        let mut fired = Vec::new();
        self.registrations.retain(|&(reg, target, held)| {
            if live[reg] {
                rc[held] += 1; // Pending holdings count until delivery.
                if !live[target] {
                    fired.push(held);
                }
            }
            live[reg] && live[target]
        });
        (live, rc, fired)
    }
}

unsafe fn replay(ops: &[Op]) {
    let mut h = heap();
    let mut m = Shadow::default();
    let mut p = [ptr::null_mut::<ObjectHeader>(); N];
    for &op in ops {
        // Rebirth makes any subsequence a valid replay, including after shrinking.
        let ids = match op {
            DropRoots => [N; 3],
            Pin(a) | Stack(a) => [a; 3],
            Store(a, _, b) => [a, b, b],
            Put(a, b, c) | Register(a, b, c) => [a, b, c],
        };
        for i in ids {
            if i != N && p[i].is_null() {
                p[i] = node(&mut h, if i % 2 == 0 { Birth::Normal } else { Birth::NoZct });
            }
        }
        let v = |i: Id| value(p[i]);
        match op {
            DropRoots => {
                for (i, &is_pinned) in m.pinned.iter().enumerate() {
                    if is_pinned {
                        count::unpin(&mut h, v(i));
                    }
                }
                m.pinned.fill(false);
                m.stack.fill(false);
            }
            Store(a, slot, b) => {
                edge(p[a], slot, p[b]);
                if let Some(old) = m.slots[a][slot].replace(b) {
                    count::release(&mut h, v(old));
                }
            }
            Pin(a) => {
                if m.pinned[a] {
                    count::unpin(&mut h, v(a));
                } else {
                    count::pin(v(a));
                }
                m.pinned[a] ^= true;
            }
            Stack(a) => m.stack[a] ^= true,
            Put(a, b, c) => {
                assert_eq!(weak::put(&mut h, v(a), v(b), v(c)), STATUS_OK);
                m.tables.insert((a, b), c);
            }
            Register(a, b, c) => {
                assert_eq!(weak::register(&mut h, v(a), v(b), v(c), VAL_UNDEFINED), STATUS_OK);
                m.registrations.push((a, b, c));
            }
        }
        let mut roots = Roots::default();
        for (i, &root) in m.stack.iter().enumerate() {
            if root {
                roots.mark(p[i]);
            }
        }
        let (live, rc, fired) = m.collect();
        collect::collect_with_roots(&mut h, &Graph, Strength::Full, roots);
        let objects: Vec<_> = h.allocator.objects().collect();
        assert_eq!(objects.len(), live.iter().filter(|&&x| x).count());
        // Stage 5 can add per-block and in-flight ownership here without
        // changing graph reachability. No external owners exist in this model.
        assert_eq!(h.gc.external_bytes, 0);
        if matches!(op, DropRoots) {
            assert!(h.gc.weak.empty());
            assert_eq!((h.allocator.live_bytes, h.gc.pressure()), (0, 0));
        }
        let mut zero = Vec::new();
        for i in 0..N {
            assert_eq!(objects.contains(&p[i]), live[i], "liveness {i}");
            if !live[i] {
                continue;
            }
            assert_eq!((*p[i]).ref_count, rc[i], "rc {i}");
            if rc[i] == 0 {
                zero.push(p[i]);
            }
            for (slot, child) in m.slots[i].iter().enumerate() {
                let actual = *p[i].add(1).cast::<Value>().add(slot);
                assert_eq!(actual.is_heap_ref(), child.is_some());
                if let Some(j) = *child {
                    assert_eq!(actual, v(j));
                }
            }
            for (j, &is_live) in live.iter().enumerate() {
                if is_live {
                    assert_eq!(weak::lookup(&h, v(i), v(j)), m.tables.get(&(i, j)).copied().map(v));
                }
            }
        }
        zero.sort_unstable();
        let mut queued = h.gc.zct.clone();
        queued.sort_unstable();
        assert_eq!(queued, zero);
        // Different targets can die in different phases (ZCT vs cycle).
        let mut expected: Vec<_> = fired.into_iter().map(|i| v(i).0).collect();
        let mut actual: Vec<_> = (0..expected.len()).map(|_| weak::fin_take(&mut h).0).collect();
        actual.sort_unstable();
        expected.sort_unstable();
        assert_eq!(actual, expected);
        assert_eq!(weak::fin_take(&mut h), VAL_UNDEFINED);
        for i in 0..N {
            if !live[i] {
                p[i] = ptr::null_mut();
            }
        }
    }
}

#[test]
fn shadow_oracle_10000_mutations() {
    const SEED: u64 = 0xd69004;
    let mut seed = SEED;
    let mut next = || {
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
        (seed >> 32) as usize
    };
    // Dead self-cycle loses its sole edge to a stack root. The first
    // delivery then drops the last root of the second registration target.
    let mut ops = Vec::from([
        Stack(0), Pin(1), Store(1, 0, 1), Store(1, 1, 0), Pin(1),
        Pin(2), Store(2, 0, 3), Store(2, 1, 3),
        Pin(4), Register(2, 4, 5), Register(2, 5, 6), Pin(4),
        Put(7, 8, 9),
    ]);
    for step in 1..=10_000 {
        let [a, b, c] = [(); 3].map(|_| next() % N);
        ops.push(match next() % 6 {
            0 => Pin(a),
            1 => Stack(a),
            2 => Put(a, b, c),
            3 if b != c => Register(a, b, c),
            _ => Store(a, next() % 2, b),
        });
        // Exercise address reuse on the same heap even after dense graphs.
        if step % 100 == 0 {
            ops.push(DropRoots);
        }
    }
    let fails = |seq: &[Op]| std::panic::catch_unwind(|| unsafe { replay(seq) }).is_err();
    if fails(&ops) {
        // Remove chunks, then single operations to a fixed point. The seed
        // and 1-minimal replay survive in the log on read-only builders.
        let mut chunk = ops.len().next_power_of_two() / 2;
        while chunk > 0 {
            let mut i = 0;
            while i < ops.len() {
                let mut shorter = ops.clone();
                shorter.drain(i..(i + chunk).min(ops.len()));
                if fails(&shorter) {
                    ops = shorter;
                    i = 0;
                } else {
                    i += chunk;
                }
            }
            chunk /= 2;
        }
        panic!("seed={SEED:#x} replay={ops:?}");
    }
}
