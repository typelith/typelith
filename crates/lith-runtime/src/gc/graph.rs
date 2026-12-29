//! Physical snapshot and deterministic commit. No object header is a scratch slot.
//! One pass over the pages reads each object once: it notes the count, lists the outgoing edges and subtracts them from
//! their targets. Node ids are slot numbers, so an edge resolves without reading its target.
use super::{collect, debug, kernel::*, roots::RootSnapshot, solver::*, trace::{visit_dense, Trace, Visitor}, weak};
use crate::{
    allocator::{page_of, LargeNode, Page, CLASS_COUNT, PAGE_HEADER, PAGE_SIZE},
    heap::Heap,
};
use lith_abi::*;
use std::vec::Vec;

#[derive(Default)]
pub(super) struct Scratch {
    /// Pages with objects, in enumeration order. `Page::gc_base` is the id of the first slot.
    pages: Vec<*mut Page>,
    /// Large objects; ids from `small`.
    large: Vec<*mut ObjectHeader>,
    small: usize,
    /// Counted leaves left out of trial deletion.
    leaves: usize,
    granules: Granules,
    state: Vec<u8>,
    ext: Vec<u32>,
    offsets: Vec<u32>,
    edges: Vec<u32>,
    weak: weak::Snapshot,
    // The buffers of the solver (`Work`). They keep their length, so what an old collection left in them is not cleared.
    nodes: Vec<u32>,
    held: Vec<u32>,
    wait_head: Vec<u32>,
    wait_links: Vec<u32>,
    fin_head: Vec<u32>,
    fin_links: Vec<u32>,
    removed: Vec<u32>,
    fired: Vec<u32>,
    cancelled: Vec<u32>,
    limits: Limits,
}
/// What the 32-bit graph holds. Tests lower it.
pub(super) struct Limits {
    /// From this many strong and conditional owners on, an object can have more owners than its count can say.
    pub pinned: usize,
    /// The offsets of the rows are 32 bits. So many references take 32 GiB, and the graph would take 16 GiB more.
    pub edges: usize,
}
impl Default for Limits {
    fn default() -> Self {
        Self { pinned: IMMORTAL_COUNT as usize, edges: u32::MAX as usize }
    }
}

const fn multipliers() -> [u64; CLASS_COUNT] {
    let mut a = [0; CLASS_COUNT];
    let mut i = 0;
    while i < a.len() {
        a[i] = (1u64 << 32).div_ceil(i as u64 + 1);
        i += 1;
    }
    a
}
const MUL: [u64; CLASS_COUNT] = multipliers();
/// The slot number inside a page, from an object address.
#[inline(always)]
fn slot_index(address: usize, class: usize) -> u32 {
    let x = ((address & (PAGE_SIZE - 1)) - PAGE_HEADER) >> 4;
    ((x as u64 * MUL[class]) >> 32) as u32
}
unsafe fn slot(p: *mut ObjectHeader) -> u32 {
    let page = page_of(p);
    (*page).gc_base + slot_index(p as usize, (*page).size_class as usize)
}
/// The id of a live managed object, from its header.
unsafe fn resolve(v: Value) -> u32 {
    if !v.is_heap_ref() {
        return NODE_ALWAYS_LIVE;
    }
    let p = v.0 as *mut ObjectHeader;
    let flags = (*p).type_and_flags;
    if flags & HF_STATIC != 0 {
        NODE_ALWAYS_LIVE
    } else if flags & HF_LARGE_BLOCK != 0 {
        (*p.cast::<LargeNode>().sub(1)).gc_index
    } else {
        slot(p)
    }
}

/// `gc_base` and `size_class` of the pages, by 64 KiB granule from the lowest page. An address that is not in a page
/// (a literal, a large object), or a heap spread too thin for a table, falls back to `resolve`.
#[derive(Default)]
struct Granules {
    first: usize,
    table: Vec<(u32, u32)>,
}
impl Granules {
    unsafe fn build(&mut self, pages: &[*mut Page]) {
        self.table.clear();
        let granule = |p: &*mut Page| *p as usize / PAGE_SIZE;
        let (Some(first), Some(last)) = (pages.iter().map(granule).min(), pages.iter().map(granule).max()) else {
            return;
        };
        if last - first >= 4096 + 64 * pages.len() {
            return;
        }
        self.first = first;
        self.table.resize(last - first + 1, (NODE_ALWAYS_LIVE, 0));
        for &page in pages {
            self.table[granule(&page) - first] = ((*page).gc_base, u32::from((*page).size_class));
        }
    }
    #[inline(always)]
    unsafe fn resolve(&self, v: Value) -> u32 {
        let address = v.0 as usize;
        match self.table.get((address / PAGE_SIZE).wrapping_sub(self.first)) {
            Some(&(base, class)) if base != NODE_ALWAYS_LIVE => base + slot_index(address, class as usize),
            _ => resolve(v),
        }
    }
}

struct Edges<'a> {
    granules: &'a Granules,
    ext: &'a mut [u32],
    edges: &'a mut Vec<u32>,
}
unsafe impl Visitor for Edges<'_> {
    #[inline(always)]
    unsafe fn visit(&mut self, p: *mut Value) {
        let v = p.read();
        if !v.is_heap_ref() {
            return;
        }
        let id = self.granules.resolve(v);
        if id != NODE_ALWAYS_LIVE {
            let count = &mut self.ext[id as usize];
            *count = count.wrapping_sub(1);
            self.edges.push(id);
        }
    }
}

impl Scratch {
    /// The object of a node.
    unsafe fn object(&self, id: u32) -> *mut ObjectHeader {
        if id as usize >= self.small {
            return self.large[id as usize - self.small];
        }
        let page = self.pages[self.pages.partition_point(|&p| (*p).gc_base <= id) - 1];
        block(page, id - (*page).gc_base)
    }
    /// Fails with `Capacity` where 32 bits cannot number the slots.
    unsafe fn number(&mut self, heap: &Heap, stop: &dyn Fn() -> bool) -> Result<(), KernelError> {
        self.pages.clear();
        self.large.clear();
        let mut poll = Poll::new(stop);
        let mut next = 0usize;
        for page in heap.allocator.occupied_pages() {
            poll.tick()?;
            if (*page).live_count == (*page).retired_count {
                continue;
            }
            if next + (*page).block_count as usize >= NODE_ALWAYS_LIVE as usize {
                return Err(KernelError::Capacity);
            }
            (*page).gc_base = next as u32;
            next += (*page).block_count as usize;
            self.pages.push(page);
        }
        self.small = next;
        self.leaves = 0;
        for p in heap.allocator.large_objects() {
            poll.tick()?;
            if (*p).type_id() != TYPE_ARRAY_STORAGE && (*p).type_and_flags & HF_STATIC == 0 {
                if next + 1 >= NODE_ALWAYS_LIVE as usize {
                    return Err(KernelError::Capacity);
                }
                (*p.cast::<LargeNode>().sub(1)).gc_index = next as u32;
                next += 1;
                self.large.push(p);
            }
        }
        self.granules.build(&self.pages);
        room(&mut self.state, next);
        self.state.resize(next, 0);
        room(&mut self.ext, next);
        self.ext.resize(next, 0);
        room(&mut self.offsets, next + 1);
        // Address space, not memory: growing step by step would copy the list and touch it twice.
        room(&mut self.edges, 2 * next + next / 8);
        Ok(())
    }
    #[inline(always)]
    unsafe fn read<T: Trace>(&mut self, trace: &T, p: *mut ObjectHeader, id: usize) {
        let ObjectHeader { ref_count, type_and_flags } = p.read();
        let ty = TypeId(type_and_flags & TYPE_ID_MASK);
        if type_and_flags & HF_STATIC != 0 || ty == TYPE_ARRAY_STORAGE {
            return;
        }
        // Most objects have a dense generated layout.
        let dense = trace.plain_slots(ty);
        let leaf = dense.is_none() && trace.is_leaf_header(p);
        if leaf && ref_count > 0 && type_and_flags & (HF_HAS_WEAK | HF_IN_ZCT) == 0 {
            self.state[id] = LEAF;
            self.leaves += 1;
            return;
        }
        self.state[id] = NODE
            | if ref_count == 0 { ZERO } else { 0 }
            | if type_and_flags & HF_IN_ZCT != 0 { IN_ZCT } else { 0 };
        self.ext[id] = self.ext[id].wrapping_add(ref_count);
        let mut edges = Edges { granules: &self.granules, ext: &mut self.ext, edges: &mut self.edges };
        if let Some(slots) = dense {
            visit_dense(p, slots, &mut edges);
        } else if !leaf {
            trace.trace(p, &mut edges);
        }
    }
    /// Fails with `Stopped` when `stop` says so, and with `Capacity` for more edges than the graph can hold.
    unsafe fn freeze<T: Trace>(&mut self, heap: &Heap, trace: &T, stop: &dyn Fn() -> bool) -> Result<(), KernelError> {
        for at in 0..self.pages.len() {
            if stop() {
                return Err(KernelError::Stopped);
            }
            let page = self.pages[at];
            let base = (*page).gc_base as usize;
            // Skip free and quarantined slots, and stop reading at the last object.
            let mut left = (*page).live_count - (*page).retired_count;
            for i in 0..(*page).block_count {
                self.offsets.push(self.edges.len() as u32);
                if left == 0 {
                    continue;
                }
                let p = block(page, i);
                if (*p).type_and_flags & TYPE_ID_MASK != 0 {
                    left -= 1;
                    prefetch(p.cast::<u8>().wrapping_add(PREFETCH));
                    self.read(trace, p, base + i as usize);
                }
            }
            self.fits()?;
        }
        let mut poll = Poll::new(stop);
        for at in 0..self.large.len() {
            poll.tick()?;
            self.offsets.push(self.edges.len() as u32);
            self.read(trace, self.large[at], self.small + at);
            self.fits()?;
        }
        self.offsets.push(self.edges.len() as u32);
        self.weak.freeze(&heap.gc.weak, |v| resolve(v), &mut poll)?;
        // Each weak value and each held value can debit the same saturated count as the strong edges.
        let owners = self.edges.len()
            .saturating_add(self.weak.entries.len())
            .saturating_add(self.weak.finalizers.len());
        if owners >= self.limits.pinned {
            self.settle_pinned(&mut poll)?;
        }
        Ok(())
    }
    fn fits(&self) -> Result<(), KernelError> {
        if self.edges.len() > self.limits.edges { Err(KernelError::Capacity) } else { Ok(()) }
    }
    /// The residual of a counted object is exact (`one_pass_residual_exact`): it has at most as many edges as its count
    /// says, fewer than 2^30. A pinned object can have more. The subtraction then says nothing, but it is a root anyway.
    #[cold]
    unsafe fn settle_pinned(&mut self, poll: &mut Poll<'_>) -> Result<(), KernelError> {
        for id in 0..self.state.len() {
            poll.tick()?;
            if self.state[id] & NODE != 0 && (*self.object(id as u32)).ref_count >= IMMORTAL_COUNT {
                self.ext[id] = i32::MAX as u32;
            }
        }
        Ok(())
    }
    /// `held`: how many objects the stack snapshot has. The solver does not allocate.
    fn plan(&mut self, held: usize, stop: &dyn Fn() -> bool) -> Result<Plan, KernelError> {
        let (slots, weak, finalizers) = (self.state.len(), self.weak.entries.len(), self.weak.finalizers.len());
        fit(&mut self.nodes, slots);
        fit(&mut self.held, held);
        if weak != 0 {
            fit(&mut self.wait_head, slots);
            fit(&mut self.wait_links, 2 * weak);
            fit(&mut self.removed, weak);
        }
        if finalizers != 0 {
            fit(&mut self.fin_head, slots);
            for list in [&mut self.fin_links, &mut self.fired, &mut self.cancelled] {
                fit(list, finalizers);
            }
        }
        super::solver::solve(
            Graph {
                offsets: &self.offsets,
                edges: &self.edges,
                ephemerons: &self.weak.entries,
                finalizers: &self.weak.finalizers,
            },
            Work {
                state: &mut self.state,
                ext: &mut self.ext,
                nodes: &mut self.nodes,
                held: &mut self.held,
                wait_head: &mut self.wait_head,
                wait_links: &mut self.wait_links,
                fin_head: &mut self.fin_head,
                fin_links: &mut self.fin_links,
                removed: &mut self.removed,
                fired: &mut self.fired,
                cancelled: &mut self.cancelled,
                stop,
            },
        )
    }
    /// Ids mean nothing once the collection is over.
    unsafe fn reset(&self) {
        for &page in &self.pages {
            (*page).gc_base = NODE_ALWAYS_LIVE;
        }
        for &p in &self.large {
            (*p.cast::<LargeNode>().sub(1)).gc_index = NODE_ALWAYS_LIVE;
        }
    }
    /// Tickets live only from freeze to commit. No allocation or reuse in this interval, so the id identifies this
    /// incarnation. Compare the frozen enumeration with the allocator and the inverse map.
    unsafe fn verify(&self, heap: &mut Heap) {
        for id in (0..self.state.len() as u32).filter(|&i| self.state[i as usize] & NODE != 0) {
            let p = self.object(id);
            let ticket = Ticket { base: p as usize, generation: u64::from(id) };
            let block = heap.allocator.block_of(ticket.base).expect("unmapped GC candidate");
            let occupied = (*block).type_id() != TYPE_NONE;
            let managed = (*block).type_id() != TYPE_ARRAY_STORAGE && (*block).type_and_flags & HF_STATIC == 0;
            let current = Allocation {
                base: block as usize,
                generation: if occupied && managed {
                    let v = Value(block as u64);
                    assert_eq!(resolve(v), self.granules.resolve(v), "GC slot map differs from the page headers");
                    u64::from(resolve(v))
                } else {
                    u64::MAX
                },
                occupied,
                managed,
            };
            assert!(super::kernel::valid_candidate(ticket, current), "invalid GC candidate {ticket:?}: {current:?}");
            heap.gc.debug.stats.verified_candidates += 1;
        }
    }
    /// TRACE only: classify the frozen graph (one extra pass over the nodes).
    unsafe fn shape(&self, trace: &impl Trace, heap: &Heap, poll: &mut Poll<'_>) -> Result<debug::FullShape, KernelError> {
        let mut sh = debug::FullShape { edges: self.edges.len(), ..Default::default() };
        for (i, &s) in self.state.iter().enumerate() {
            poll.tick()?;
            if s & (NODE | LIVE) == 0 { continue; }
            let p = self.object(i as u32);
            let size = heap.allocator.allocation_size(p);
            sh.stack_roots += usize::from(s & STACK != 0);
            if trace.is_leaf_header(p) {
                sh.leaves += 1;
                sh.leaf_bytes += size;
            } else if self.offsets[i] == self.offsets[i + 1] {
                sh.edgeless += 1;
            }
            if (*p).type_and_flags & HF_LARGE_BLOCK != 0 {
                sh.large += 1;
                sh.large_bytes += size;
            }
            if s & LIVE == 0 {
                sh.dead_bytes += size;
            }
        }
        Ok(sh)
    }
    fn slots(&self) -> usize {
        self.state.capacity().max(self.ext.capacity()).max(self.offsets.capacity()).max(self.nodes.capacity())
    }
}
/// Empties a list and makes room for `n` entries. A list that is too small is dropped first: growing would copy it.
fn room<T>(v: &mut Vec<T>, n: usize) {
    v.clear();
    if v.capacity() < n {
        *v = Vec::new();
        v.reserve_exact(n);
    }
}
/// Makes a list at least `n` long. A new one comes as zero pages, which take no memory until they are written.
fn fit(v: &mut Vec<u32>, n: usize) {
    if v.len() < n {
        *v = Vec::new();
        *v = vec![0; n];
    }
}
/// The page walk is sequential, but each page is a new stream to the hardware, and slow cores fall behind it.
const PREFETCH: usize = 384;
#[inline(always)]
fn prefetch(p: *const u8) {
    // A hint: it neither faults nor counts as an access.
    #[cfg(target_arch = "aarch64")]
    unsafe {
        core::arch::asm!("prfm pldl1keep, [{0}]", in(reg) p, options(nostack, preserves_flags, readonly));
    }
    #[cfg(target_arch = "x86_64")]
    unsafe {
        core::arch::x86_64::_mm_prefetch::<{ core::arch::x86_64::_MM_HINT_T0 }>(p.cast());
    }
    #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
    let _ = p;
}
#[inline(always)]
unsafe fn block(page: *mut Page, i: u32) -> *mut ObjectHeader {
    page.cast::<u8>().add(PAGE_HEADER + i as usize * (*page).block_size as usize).cast()
}

/// Returns the objects seen and the survivors, or None when `stop` ended the collection. Until the commit nothing in the
/// heap changes but the ids in the page headers, so then only those go back.
/// A stop costs the work so far, and nothing else: the caller still owes the collection.
/// A heap too large for the graph keeps everything, as if all of it were live: its cycles stay, acyclic garbage still goes
/// with the ZCT, and the next Full comes when the heap has doubled.
pub(super) unsafe fn full<T: Trace>(
    heap: &mut Heap,
    trace: &T,
    roots: &RootSnapshot,
    phases: &mut debug::Phases<6>,
    stop: &dyn Fn() -> bool,
) -> Option<(usize, usize)> {
    // The caller drained the ZCT; what is left of it lives in `kept` and comes back through `zero`.
    assert!(heap.gc.zct.is_empty(), "GC full with a pending ZCT");
    let mut s = heap.gc.scratch.take().unwrap_or_default();
    let numbered = s.number(heap, stop);
    phases.mark(0);
    match numbered.and_then(|()| s.freeze(heap, trace, stop)) {
        Ok(()) => {}
        Err(KernelError::Stopped) => return abandon(s),
        Err(_) => return Some(keep_all(heap, s)),
    }
    let mut poll = Poll::new(stop);
    for &p in &roots.objects {
        if poll.tick().is_err() { return abandon(s); }
        let id = resolve(Value(p as u64));
        if id != NODE_ALWAYS_LIVE {
            s.state[id as usize] |= STACK;
        }
    }
    phases.mark(1);
    let plan = match s.plan(roots.objects.len(), stop) {
        Ok(plan) => plan,
        Err(KernelError::Stopped) => return abandon(s),
        Err(KernelError::Capacity) => return Some(keep_all(heap, s)),
        Err(e) => {
            s.reset();
            panic!("GC subtracted too many references or malformed snapshot: {e:?}");
        }
    };
    phases.mark(2);
    if heap.gc.flags & debug::VERIFY_CANDIDATES != 0 {
        s.verify(heap);
    }
    let mut poll = Poll::new(stop);
    let shape = if heap.gc.flags & debug::TRACE != 0 {
        let Ok(shape) = s.shape(trace, heap, &mut poll) else { return abandon(s) };
        Some(shape)
    } else {
        None
    };
    phases.skip();
    // Dead ids ascend inside a page, and so do its addresses. Only the runs need sorting.
    let mut runs: Vec<(usize, usize, usize)> = Vec::new();
    let dead = &s.nodes[..plan.dead];
    let mut start = 0;
    while start < dead.len() {
        if poll.tick().is_err() { return abandon(s); }
        let p = s.object(dead[start]);
        let end = if dead[start] as usize >= s.small {
            start + 1
        } else {
            let page = page_of(p);
            let limit = (*page).gc_base + (*page).block_count;
            start + dead[start..].partition_point(|&id| id < limit)
        };
        runs.push((p as usize, start, end));
        start = end;
    }
    runs.sort_unstable_by_key(|r| r.0);
    // The last question: from here on the heap changes.
    if stop() { return abandon(s); }
    heap.gc.policy.idle_full_owed = plan.owed_idle_cycle;
    if let Some(shape) = shape { heap.gc.debug.shape = shape; }
    heap.gc.dead_large.reserve(heap.allocator.large_count());
    s.weak.commit(
        heap,
        &s.removed[..plan.removed],
        &s.cancelled[..plan.cancelled],
        &mut s.fired[..plan.fired],
    );
    // A survivor without counts lives on a stack root (or in the old ZCT): it belongs in the next ZCT.
    let mut dead_leaves: Vec<*mut ObjectHeader> = Vec::new();
    let mut zero: Vec<_> = s.nodes[plan.zero..s.state.len()].iter().map(|&id| s.object(id)).collect();
    for &node in &s.nodes[plan.dead..plan.drops_end] {
        let p = s.object(node);
        let saved = (*p).ref_count;
        if saved >= IMMORTAL_COUNT {
            continue;
        }
        let rc = saved.checked_sub(s.ext[node as usize]).expect("GC dropped too many references");
        (*p).ref_count = rc;
        if s.state[node as usize] & NODE != 0 {
            if super::kernel::requeue(true, true, u64::from(saved), u64::from(rc)) {
                zero.push(p);
            }
        } else if rc == 0 {
            // The last owner of a leaf died. The leaf goes too, unless the stack holds it.
            let last = Header { is_static: false, rc: 1, in_zct: false };
            let step = super::kernel::step_cascade_child(last, roots.contains(p));
            if step.keep {
                zero.push(p);
                heap.gc.policy.idle_full_owed = true;
            } else if step.enqueue {
                dead_leaves.push(p);
            }
        }
    }
    heap.gc.kept.clear();
    phases.mark(3);
    for &(first, begin, end) in &runs {
        let large = (*(first as *mut ObjectHeader)).type_and_flags & HF_LARGE_BLOCK != 0;
        let page = page_of(first as *mut ObjectHeader);
        for &id in &dead[begin..end] {
            let p = if large { first as *mut ObjectHeader } else { block(page, id - (*page).gc_base) };
            prefetch(p.cast::<u8>().wrapping_add(PREFETCH));
            heap.gc.debug.stats.cycles += 1;
            heap.gc.debug.stats.zero_garbage += u64::from((*p).ref_count == 0);
            collect::free(heap, p, trace);
        }
    }
    for &p in &dead_leaves {
        heap.gc.debug.stats.cycles += 1;
        collect::free(heap, p, trace);
    }
    s.reset();
    for p in zero {
        (*p).type_and_flags |= HF_IN_ZCT;
        heap.gc.zct.push(p);
    }
    phases.mark(4);
    let (nodes, survivors) =
        (plan.live_nodes + dead.len() + s.leaves, plan.live_nodes + s.leaves - dead_leaves.len());
    // A stable live set pays for rebuilding the same graph on every idle Full.
    // Bound retained capacity by both generations so a one-off peak is released.
    let stable = survivors.min(heap.gc.policy.last_objects);
    let limit = collect::KEEP_NODES.max(stable.saturating_mul(4));
    if s.slots() <= limit
        && s.edges.capacity() <= 2 * limit
        && s.weak.entries.capacity() <= collect::KEEP_NODES
        && s.weak.finalizers.capacity() <= collect::KEEP_NODES
    {
        heap.gc.scratch = Some(s);
    }
    Some((nodes, survivors))
}
#[cold]
unsafe fn abandon<R>(s: Scratch) -> Option<R> {
    s.reset();
    None
}

#[cold]
unsafe fn keep_all(heap: &mut Heap, s: Scratch) -> (usize, usize) {
    s.reset();
    heap.gc.policy.idle_full_owed = false;
    heap.gc.debug.shape = Default::default();
    if heap.gc.flags & debug::TRACE != 0 {
        debug::report_fmt(format_args!("lith-gc: full skipped, heap too large for the graph\n"));
    }
    let all = heap.allocator.objects().filter(|&p| (*p).type_id() != TYPE_ARRAY_STORAGE).count();
    (all, all)
}

#[cfg(test)]
impl Scratch {
    pub(super) fn with_limits(limits: Limits) -> Self {
        Self { limits, ..Self::default() }
    }
    /// What the subtraction leaves of the count of `p`.
    pub(super) unsafe fn residual<T: Trace>(&mut self, heap: &Heap, trace: &T, p: *mut ObjectHeader) -> u32 {
        self.number(heap, &|| false).and_then(|()| self.freeze(heap, trace, &|| false)).unwrap();
        let residual = self.ext[resolve(Value(p as u64)) as usize];
        self.reset();
        residual
    }
}
#[cfg(test)]
mod tests {
    use crate::allocator::{Page, CLASS_COUNT, PAGE_HEADER, PAGE_SIZE};
    use std::alloc::{alloc_zeroed, dealloc, Layout};

    /// `page_slot_exact` (formal/LithFormal/EngineGc/Page.lean) proves the reciprocal over the same ranges. This runs
    /// the Rust formula itself: every 16-byte unit of a page, interior ones included, for every size class.
    #[test]
    fn slot_matches_division_for_every_class() {
        let layout = Layout::from_size_align(PAGE_SIZE, PAGE_SIZE).unwrap();
        unsafe {
            let raw = alloc_zeroed(layout);
            assert!(!raw.is_null());
            let page = raw.cast::<Page>();
            (*page).gc_base = 7;
            for class in 0..CLASS_COUNT {
                (*page).size_class = class as u16;
                for unit in 0..(PAGE_SIZE - PAGE_HEADER) / 16 {
                    let block = raw.add(PAGE_HEADER + unit * 16).cast();
                    assert_eq!(super::slot(block) as usize, 7 + unit / (class + 1), "class {class}, unit {unit}");
                }
            }
            dealloc(raw, layout);
        }
    }
}
