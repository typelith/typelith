#![forbid(unsafe_code)]
#[path = "../../crates/lith-runtime/src/gc/gc_kernel.gen.rs"]
mod kernel;
#[path = "../../crates/lith-runtime/src/gc/solver.rs"]
mod solver;
use solver::*;
use kernel::*;

#[test]
fn stale_candidates_and_cascade() {
    let ticket = Ticket { base: 128, generation: 6 };
    let block = Allocation { base: 128, generation: 6, occupied: true, managed: true };
    assert!(valid_candidate(ticket, block));
    assert!(!valid_candidate(ticket, Allocation { generation: 7, ..block }));
    assert!(!valid_candidate(ticket, Allocation { base: 112, ..block }));
    assert!(!valid_candidate(ticket, Allocation { occupied: false, ..block }));
    assert!(!valid_candidate(ticket, Allocation { managed: false, ..block }));
    let h = Header { is_static: false, rc: 1, in_zct: true };
    let c = step_cascade_child(h, false);
    assert!(c.enqueue && !c.next.in_zct);
    assert!(!step_cascade_child(c.next, false).enqueue);
    let kept = step_cascade_child(h, true);
    assert!(kept.keep && !kept.enqueue && !kept.next.in_zct);
    assert!(!step_zct_sweep(kept.next, true).keep);
    let fresh = Header { in_zct: true, ..kept.next };
    assert!(step_zct_sweep(fresh, true).keep);
    assert!(step_zct_sweep(fresh, false).enqueue);
    let immortal = Header { is_static: true, ..h };
    assert_eq!(step_cascade_child(immortal, false).next, immortal);
}

const N: usize = 4;
const STATIC: u32 = NODE_ALWAYS_LIVE;

/// The snapshot as the Lean model states it. The host derives the state bytes and the residual counts from it while it
/// reads the objects (`gc/graph.rs` `Scratch::read`, `Edges::visit`).
#[derive(Clone, Copy)]
struct Node { saved: u32, in_zct: bool }
const EMPTY: Node = Node { saved: 0, in_zct: false };
struct Snapshot<'a> {
    /// Leave counted leaves out of trial deletion, as the host does.
    leaves: bool,
    nodes: &'a [Node],
    offsets: &'a [u32],
    edges: &'a [u32],
    roots: &'a [u8],
    ephemerons: &'a [Ephemeron],
    finalizers: &'a [Finalizer],
}
#[derive(Debug, PartialEq, Eq)]
struct Update { node: u32, rc: u32 }

/// What the host commits (`gc/graph.rs` `full`).
#[derive(Default)]
struct Committed {
    live: [u8; N],
    updates: Vec<Update>,
    dead_nodes: Vec<u32>,
    zero: Vec<u32>,
    removed_weak_entries: Vec<u32>,
    fired_finalizers: Vec<u32>,
    cancelled_finalizers: Vec<u32>,
    owed_idle_cycle: bool,
}
/// The buffers of the solver with what an earlier collection left in them.
struct Buffers([Vec<u32>; 9]);
impl Buffers {
    fn new(slots: usize) -> Self {
        Buffers(std::array::from_fn(|_| vec![99; slots.max(2 * N)]))
    }
    fn work<'a>(&'a mut self, state: &'a mut [u8], ext: &'a mut [u32]) -> Work<'a> {
        let [nodes, held, wait_head, wait_links, fin_head, fin_links, removed, fired, cancelled] = &mut self.0;
        Work { state, ext, nodes, held, wait_head, wait_links, fin_head, fin_links, removed, fired, cancelled, stop: &|| false }
    }
}
/// One set of buffers for all cases: nothing may leak from one collection into the next.
fn run(s: Snapshot<'_>, buffers: &mut Buffers, r: &mut Committed) -> Result<(), KernelError> {
    let watched = |i: u32| s.ephemerons.iter().any(|e| e.table == i || e.key == i)
        || s.finalizers.iter().any(|f| f.registry == i || f.target == i);
    let leaf = |i: usize| s.leaves && s.offsets[i] == s.offsets[i + 1] && s.nodes[i].saved > 0 && !s.nodes[i].in_zct
        && !watched(i as u32);
    let mut state: Vec<u8> = (0..s.nodes.len()).map(|i| if leaf(i) { LEAF } else { NODE }
        | if s.roots[i] != 0 { STACK } else { 0 }
        | if s.nodes[i].in_zct { IN_ZCT } else { 0 }
        | if s.nodes[i].saved == 0 { ZERO } else { 0 }).collect();
    // The host does not read the count of a leaf into its residual.
    let mut ext: Vec<u32> = s.nodes.iter().enumerate().map(|(i, n)| if leaf(i) { 0 } else { n.saved }).collect();
    for &v in s.edges {
        if let Some(n) = ext.get_mut(v as usize) { *n = n.wrapping_sub(1); }
    }
    let p = solve(Graph { offsets: s.offsets, edges: s.edges, ephemerons: s.ephemerons, finalizers: s.finalizers },
        buffers.work(&mut state, &mut ext))?;
    let [nodes, .., removed, fired, cancelled] = &buffers.0;
    // Check the solver's order before merging and sorting the host's additional entries.
    for list in [&nodes[..p.dead], &nodes[p.dead..p.drops_end], &nodes[p.zero..s.nodes.len()],
        &removed[..p.removed], &fired[..p.fired], &cancelled[..p.cancelled]] {
        assert!(list.is_sorted(), "unordered solver output: {list:?}");
    }
    r.dead_nodes = nodes[..p.dead].to_vec();
    r.removed_weak_entries = removed[..p.removed].to_vec();
    r.fired_finalizers = fired[..p.fired].to_vec();
    r.cancelled_finalizers = cancelled[..p.cancelled].to_vec();
    r.owed_idle_cycle = p.owed_idle_cycle;
    r.live = [0; N];
    for (l, s) in r.live.iter_mut().zip(&state) { *l = u8::from(s & LIVE != 0); }
    let leaves = (0..s.nodes.len()).filter(|&i| leaf(i)).count();
    assert_eq!(p.live_nodes + p.dead + leaves, s.nodes.len());
    r.updates = nodes[p.dead..p.drops_end].iter()
        .map(|&node| Update { node, rc: s.nodes[node as usize].saved - ext[node as usize] }).collect();
    r.zero = nodes[p.zero..s.nodes.len()].to_vec();
    r.zero.extend(r.updates.iter()
        .filter(|u| requeue(true, true, u64::from(s.nodes[u.node as usize].saved), u64::from(u.rc))).map(|u| u.node));
    // A leaf without owners is dead, unless the stack holds it.
    for i in r.updates.iter().filter(|u| u.rc == 0).map(|u| u.node as usize).filter(|&i| leaf(i)).collect::<Vec<_>>() {
        if s.roots[i] != 0 {
            r.owed_idle_cycle = true;
        } else {
            r.live[i] = 0;
            r.dead_nodes.push(i as u32);
        }
    }
    let live = r.live;
    r.updates.retain(|u| live[u.node as usize] != 0);
    r.zero.retain(|&i| live[i as usize] != 0);
    r.dead_nodes.sort_unstable();
    r.zero.sort_unstable();
    Ok(())
}

#[test]
fn checked_boundary() {
    let test = |offsets: &[u32], edges: &[u32], weak: &[Ephemeron]| run(Snapshot { leaves: false,
        nodes: &[EMPTY; 2], offsets, edges, roots: &[0; 2], ephemerons: weak, finalizers: &[],
    }, &mut Buffers::new(0), &mut Committed::default());
    assert_eq!(test(&[0,2,1], &[0], &[]), Err(KernelError::InvalidCsr));
    assert_eq!(test(&[0,1,1], &[2], &[]), Err(KernelError::InvalidId(2)));
    assert_eq!(test(&[0,2,2], &[0], &[]), Err(KernelError::InvalidCsr));
    assert_eq!(test(&[0,1], &[0], &[]), Err(KernelError::InvalidCsr));
    assert_eq!(test(&[0,1,1], &[0], &[]), Err(KernelError::UnderCount(0)));
    assert_eq!(test(&[0,0,0], &[], &[Ephemeron { table: 0, key: 0, value: 1 }]), Err(KernelError::UnderCount(1)));
    assert_eq!(test(&[0,0,0], &[], &[Ephemeron { table: 2, key: 0, value: STATIC }]), Err(KernelError::InvalidId(2)));
    // The same faults in the row of a live node.
    let live = |offsets: &[u32], edges: &[u32]| solve(Graph { offsets, edges, ephemerons: &[], finalizers: &[] },
        Buffers::new(0).work(&mut [NODE; 2], &mut [1; 2]));
    assert_eq!(live(&[0,2,1], &[0]), Err(KernelError::InvalidCsr));
    assert_eq!(live(&[0,1,1], &[2]), Err(KernelError::InvalidId(2)));
}

/// The solver allocates nothing, so a buffer that is too short is an error and not a panic.
#[test]
fn short_buffers() {
    let graph = || Graph { offsets: &[0,0,0], edges: &[], ephemerons: &[Ephemeron { table: 0, key: 1, value: STATIC }],
        finalizers: &[Finalizer { registry: 0, target: 1, held: STATIC, pending: false }] };
    for short in 0..=9 {
        let mut buffers = Buffers::new(0);
        if short < 9 { buffers.0[short].clear(); }
        let result = solve(graph(), buffers.work(&mut [NODE | STACK; 2], &mut [0; 2]));
        assert_eq!(result.err(), (short < 9).then_some(KernelError::Capacity), "buffer {short}");
    }
    assert_eq!(solve(graph(), Buffers::new(0).work(&mut [NODE; 2], &mut [])), Err(KernelError::Capacity));
}

/// A slot without an object takes no mark and is never reported, whatever points at it.
#[test]
fn free_slots_are_not_nodes() {
    let mut state = [NODE | ZERO | STACK, 0, NODE];
    let mut buffers = Buffers::new(0);
    let plan = solve(Graph { offsets: &[0,2,2,2], edges: &[1,2], ephemerons: &[], finalizers: &[] },
        buffers.work(&mut state, &mut [0, u32::MAX, 0])).unwrap();
    assert_eq!(state.map(|s| s & LIVE != 0), [true, false, true]);
    assert_eq!((plan.live_nodes, plan.dead, &buffers.0[0][plan.zero..3]), (2, 0, &[0][..]));
}

#[test]
fn zero_count_roots_in_slot_order() {
    let mut r = Committed::default();
    run(Snapshot { leaves: false, nodes: &[EMPTY; 2],
        offsets: &[0,0,0], edges: &[], roots: &[1,1], ephemerons: &[], finalizers: &[],
    }, &mut Buffers::new(0), &mut r).unwrap();
    assert_eq!(r.zero, [0,1]);
}

#[test]
fn dead_cycle_to_counted_root() {
    let mut r = Committed::default();
    run(Snapshot { leaves: false, nodes: &[Node {saved: 1, ..EMPTY}; 3],
        offsets: &[0,1,3,3], edges: &[1,0,2], roots: &[0,0,1], ephemerons: &[], finalizers: &[],
    }, &mut Buffers::new(0), &mut r).unwrap();
    assert_eq!(r.dead_nodes, [0,1]);
    assert_eq!(r.zero, [2]);
    assert_eq!(r.updates, [Update { node: 2, rc: 0 }]);
    assert!(r.owed_idle_cycle);
}

// Independent oracle: iterate the whole relation to convergence and rebuild
// survivor counts from scratch. No subtraction, queue, watches or slot map.
#[test]
fn differential() {
    let mut seed = 0x69ab_1e55_u32;
    let mut rand = |n| {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed % n
    };
    let (mut result, mut buffers) = (Committed::default(), Buffers::new(0));
    for case in 0..20000 {
        let mut nodes = [EMPTY; N];
        let mut ext = [0; N];
        let mut roots = [0; N];
        let mut offsets = vec![0u32];
        let mut edges = vec![];
        let mut weak = vec![];
        let mut fin = vec![];
        for u in 0..N {
            ext[u] = match rand(16) { 0 => 0x40000001, 1 => 1 << 30, _ => 0 };
            nodes[u].saved = ext[u];
            nodes[u].in_zct = rand(12) == 0;
            roots[u] = (rand(6) == 0) as u8;
            for _ in 0..rand(4) { edges.push(rand(4)); }
            offsets.push(edges.len() as u32);
        }
        for _ in 0..rand(5) {
            weak.push(Ephemeron { table: rand(5).wrapping_sub(1), key: rand(5).wrapping_sub(1), value: rand(4) });
        }
        for _ in 0..rand(5) {
            fin.push(Finalizer { registry: rand(5).wrapping_sub(1), target: rand(5).wrapping_sub(1),
                held: rand(4), pending: rand(2) != 0 });
        }
        for v in edges.iter().copied().chain(weak.iter().map(|w| w.value)).chain(fin.iter().map(|f| f.held)) {
            nodes[v as usize].saved += 1;
        }
        for leaves in [false, true] {
        run(Snapshot { leaves: leaves, nodes: &nodes, offsets: &offsets, edges: &edges, roots: &roots,
            ephemerons: &weak, finalizers: &fin }, &mut buffers, &mut result).unwrap();
        let mut marks = [false; N];
        let mut owed = false;
        for phase in 0..2 {
            for u in 0..N {
                if phase == 1 && roots[u] != 0 && !marks[u] { owed = true; }
                marks[u] |= ext[u] > 0 || nodes[u].in_zct ||
                    (roots[u] != 0 && (nodes[u].saved == 0 || phase == 1));
            }
            loop {
                let old = marks;
                let live = |v| v == STATIC || old[v as usize];
                for u in 0..N {
                    if old[u] {
                        for &v in &edges[offsets[u] as usize..offsets[u+1] as usize] { marks[v as usize] = true; }
                    }
                }
                for w in &weak { marks[w.value as usize] |= live(w.table) && live(w.key); }
                for f in &fin { marks[f.held as usize] |= live(f.registry); }
                if old == marks { break; }
            }
        }
        assert_eq!(marks.map(u8::from), result.live, "case {case}");
        assert_eq!(owed, result.owed_idle_cycle);
        let live = |v| v == STATIC || marks[v as usize];
        let mut rc = ext;
        let (mut dead, mut removed, mut cancel, mut fire) = (vec![],vec![],vec![],vec![]);
        for u in 0..N {
            if marks[u] {
                for &v in &edges[offsets[u] as usize..offsets[u+1] as usize] { rc[v as usize] += 1; }
            } else { dead.push(u as u32); }
        }
        for (i,w) in weak.iter().enumerate() {
            if live(w.table) && live(w.key) { rc[w.value as usize] += 1; }
            else { removed.push(i as u32); }
        }
        for (i,f) in fin.iter().enumerate() {
            if live(f.registry) {
                rc[f.held as usize] += 1;
                if !f.pending && !live(f.target) { fire.push(i as u32); }
            } else { cancel.push(i as u32); }
        }
        let mut zero = vec![];
        let mut changed = vec![];
        for i in 0..N {
            if marks[i] && rc[i] == 0 { zero.push(i as u32); }
            if marks[i] && nodes[i].saved != rc[i] { changed.push(Update { node: i as u32, rc: rc[i] }); }
        }
        assert_eq!(result.dead_nodes, dead);
        assert_eq!(result.removed_weak_entries, removed);
        assert_eq!(result.fired_finalizers, fire);
        assert_eq!(result.cancelled_finalizers, cancel);
        assert_eq!(result.zero, zero);
        assert_eq!(result.updates, changed);
        }
    }
}

// Compare the lowered workspace (including the second drain and all output
// lengths) with the same ownership/debit functions used by solve_exact.
#[test]
fn lean_workspace() {
    let oracle = std::process::Command::new("lake")
        .args(["env", "lean", "-DwarningAsError=true", "--run", "canaries/GcWorkspace.lean"])
        .output().unwrap();
    assert!(oracle.status.success(), "{oracle:?}");
    let expected = String::from_utf8(oracle.stdout).unwrap();
    let mut rows = expected.lines();
    for bits in 0..16 {
        let (table, key, stack, pending) = (bits >> 3, bits >> 2 & 1, bits >> 1 & 1, bits & 1 != 0);
        let mut result = Committed::default();
        run(Snapshot { leaves: false,
            nodes: &[EMPTY, EMPTY, Node { saved: 2, ..EMPTY }, Node { saved: 1, ..EMPTY }],
            offsets: &[0, 0, 0, 1, 1], edges: &[3], roots: &[table, key, stack, 0],
            ephemerons: &[Ephemeron { table: 0, key: 1, value: 2 }],
            finalizers: &[Finalizer { registry: 1, target: 0, held: 2, pending }],
        }, &mut Buffers::new(0), &mut result).unwrap();
        let p = &result;
        let live = result.live[2] != 0;
        assert_eq!(result.live, [table, key, live as u8, live as u8]);
        assert_eq!(p.dead_nodes.len(), result.live.iter().filter(|&&v| v == 0).count());
        let rc = match result.updates.as_slice() {
            [] => if live { 2 } else { 0 },
            [Update { node: 2, rc }] => *rc,
            other => panic!("unexpected updates {other:?}"),
        };
        let row = format!("{live} {} {} {} {} {rc} {}", p.owed_idle_cycle,
            p.removed_weak_entries.len() == 1, p.fired_finalizers.len() == 1, p.cancelled_finalizers.len() == 1,
            result.zero.contains(&2));
        assert_eq!(rows.next(), Some(row.as_str()), "inputs {bits:04b}");
    }
    assert_eq!(rows.next(), None);
}

// Compare every published prefix with the Lean model, including the survivor
// counts that solve intentionally leaves out of the sparse update vector.
#[test]
fn workspace_against_kernel() {
    let cases = std::fs::read_to_string(std::env::var("GC_ORACLE").unwrap()).unwrap();
    assert_eq!(cases.lines().count(), 16 * 2 * 256);
    for (case, line) in cases.lines().enumerate() {
        let row: Vec<u64> = line.split_whitespace().map(|s| s.parse().unwrap()).collect();
        let (ext, pending, mask) = (row[0], row[1], row[2]);
        assert_eq!(case as u64, (ext * 2 + pending) * 256 + mask);
        let nodes: [Node; N] = std::array::from_fn(|i| Node {
            saved: [1,2,1,1][i] + ((ext >> i) & 1) as u32,
            in_zct: mask & (16 << i) != 0,
        });
        let roots: [u8; N] = std::array::from_fn(|i| ((mask >> i) & 1) as u8);
        let mut r = Committed::default();
        run(Snapshot { leaves: false,
            nodes: &nodes, roots: &roots, offsets: &[0,3,3,3,3], edges: &[0,1,1],
            ephemerons: &[Ephemeron { table: 1, key: 0, value: 2 }],
            finalizers: &[Finalizer { registry: 2, target: 0, held: 3, pending: pending != 0 }],
        }, &mut Buffers::new(0), &mut r).unwrap();
        let p = &r;
        assert_eq!(p.owed_idle_cycle, row[3] != 0, "case {case}");
        assert_eq!(p.cancelled_finalizers, &[0][..usize::from(row[4] == 1)]);
        assert_eq!(p.fired_finalizers, &[0][..usize::from(row[4] == 2)]);
        assert_eq!(p.removed_weak_entries, &[0][..row[5] as usize]);
        let (mut dead, mut changed, mut zero) = (vec![], vec![], vec![]);
        for (i, node) in nodes.iter().enumerate() {
            let (live, rc, queue) = (row[6+3*i], row[7+3*i], row[8+3*i]);
            assert_eq!(u64::from(r.live[i]), live, "case {case}, node {i}");
            if live == 0 { dead.push(i as u32); }
            else if rc != u64::from(node.saved) { changed.push(Update { node: i as u32, rc: rc as u32 }); }
            if queue != 0 { zero.push(i as u32); }
        }
        assert_eq!(p.dead_nodes, dead);
        assert_eq!(r.updates, changed);
        assert_eq!(r.zero, zero);
    }
}
