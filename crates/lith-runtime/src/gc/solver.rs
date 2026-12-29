#![forbid(unsafe_code)]
//! Safe CSR solver. Lean proves the transition functions and models the phase order.
//! A node is a heap slot: its state byte says whether a managed object lives there. The caller subtracts the strong
//! edges while it reads the objects, so the solver never walks the edge list for the counts.
//! It allocates nothing: the caller hands in every buffer, and formal/canaries/emit-rs.sh compiles this file
//! without an allocator.
use super::kernel::*;

/// State bits of a slot. A slot without NODE is free, or its block is not traced; edges to it are ignored.
pub const NODE: u8 = 1;
pub const LIVE: u8 = 2;
/// On the conservative stack snapshot.
pub const STACK: u8 = 4;
pub const IN_ZCT: u8 = 8;
/// The saved count is zero.
pub const ZERO: u8 = 16;
/// A slot without NODE that is live: a counted leaf the caller leaves out of trial deletion. It has no row and no mark,
/// like the permanent sentinel. The drops say how many dead owners it lost.
pub const LEAF: u8 = LIVE;
/// The node has weak entries or finalizer registrations to look at once it is live.
const WATCHED: u8 = 32;
/// A survivor that lost counts; `ext` holds how many.
const DROPPED: u8 = 64;
/// Live, and its row is still ahead of the sweep.
const GRAY: u8 = 128;

pub struct Graph<'a> {
    pub offsets: &'a [u32],
    pub edges: &'a [u32],
    pub ephemerons: &'a [Ephemeron],
    pub finalizers: &'a [Finalizer],
}
/// What a buffer holds before the solve does not matter, but for `state` and `ext`.
pub struct Work<'a> {
    /// One entry per slot, as `ext` and `nodes`.
    pub state: &'a mut [u8],
    /// Saved count minus the strong edges, modulo 2^32. After the solve: how many counts each node of `Plan::drops` lost.
    pub ext: &'a mut [u32],
    /// First the live nodes behind the sweep whose rows are not read yet, then the lists of the `Plan`.
    pub nodes: &'a mut [u32],
    /// One entry per STACK slot: those nothing had reached when the sweep passed them.
    pub held: &'a mut [u32],
    /// One entry per slot and two per ephemeron; none without ephemerons.
    pub wait_head: &'a mut [u32],
    pub wait_links: &'a mut [u32],
    /// One entry per slot and one per finalizer; none without finalizers.
    pub fin_head: &'a mut [u32],
    pub fin_links: &'a mut [u32],
    /// One entry per ephemeron.
    pub removed: &'a mut [u32],
    /// One entry per finalizer each.
    pub fired: &'a mut [u32],
    pub cancelled: &'a mut [u32],
    /// Asked every `POLL` rows. True ends the solve with `Stopped`.
    pub stop: &'a dyn Fn() -> bool,
}
/// Where the results are. Every list is in ascending order.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Plan {
    /// `nodes[..dead]`.
    pub dead: usize,
    /// `nodes[dead..drops_end]`: survivors that lose counts with their dead owners.
    pub drops_end: usize,
    /// `nodes[zero..state.len()]`: survivors whose saved count is zero.
    pub zero: usize,
    /// How much of `removed`, `fired` and `cancelled` is filled.
    pub removed: usize,
    pub fired: usize,
    pub cancelled: usize,
    pub live_nodes: usize,
    pub owed_idle_cycle: bool,
}

pub const NODE_ALWAYS_LIVE: u32 = u32::MAX;
/// Fewer weak entries and registrations than this together, so that they cannot use up the residual of a pinned object.
pub const WEAK_LIMIT: usize = 1 << 30;
const NIL: u32 = u32::MAX;
pub(super) const POLL: usize = 4096;

#[derive(Debug, PartialEq, Eq)]
pub enum KernelError {
    Capacity,
    InvalidCsr,
    InvalidId(u32),
    UnderCount(u32),
    Stopped,
}

struct List<'a> {
    items: &'a mut [u32],
    len: usize,
}
impl List<'_> {
    #[inline(always)]
    fn push(&mut self, id: u32) {
        self.items[self.len] = id;
        self.len += 1;
    }
    #[inline(always)]
    fn pop(&mut self) -> Option<u32> {
        self.len = self.len.checked_sub(1)?;
        Some(self.items[self.len])
    }
}
/// The head arrays are read only for WATCHED nodes.
struct Links<'a> {
    wait_head: &'a mut [u32],
    wait_links: &'a mut [u32],
    fin_head: &'a mut [u32],
    fin_links: &'a mut [u32],
}

#[inline(always)]
fn marked(state: &[u8], id: u32) -> bool {
    id == NODE_ALWAYS_LIVE || state[id as usize] & LIVE != 0
}
/// Every row is read once, by `drain` if its node is live and at the end if it is dead. What is wrong with it is found
/// there and costs no pass of its own.
#[inline(always)]
fn row<'a>(graph: &Graph<'a>, u: usize) -> Result<&'a [u32], KernelError> {
    graph.edges.get(graph.offsets[u] as usize..graph.offsets[u + 1] as usize).ok_or(KernelError::InvalidCsr)
}

#[inline(always)]
fn mark(state: &mut [u8], stack: &mut List<'_>, finger: usize, id: u32) -> Result<(), KernelError> {
    if id == NODE_ALWAYS_LIVE {
        return Ok(());
    }
    let s = state.get_mut(id as usize).ok_or(KernelError::InvalidId(id))?;
    if *s & (NODE | LIVE) == NODE {
        if id as usize > finger {
            *s |= LIVE | GRAY;
        } else {
            *s |= LIVE;
            stack.push(id);
        }
    }
    Ok(())
}

fn remove(state: &mut [u8], ext: &mut [u32], drops: &mut List<'_>, id: u32) -> Result<(), KernelError> {
    if id == NODE_ALWAYS_LIVE {
        return Ok(());
    }
    let s = state.get_mut(id as usize).ok_or(KernelError::InvalidId(id))?;
    if *s & LIVE == 0 {
        return Ok(());
    }
    if *s & DROPPED == 0 {
        *s |= DROPPED;
        ext[id as usize] = 0;
        drops.push(id);
    }
    // Only a pinned object can lose more than fits, and its count does not change.
    ext[id as usize] = ext[id as usize].saturating_add(1);
    Ok(())
}

fn validate_input(
    graph: &Graph<'_>, state: &mut [u8], ext: &mut [u32], links: &mut Links<'_>, poll: &mut Poll<'_>,
) -> Result<(), KernelError> {
    use KernelError::*;
    let n = state.len();
    let nw = graph.ephemerons.len();
    let nf = graph.finalizers.len();
    if n >= NIL as usize || nw + nf >= WEAK_LIMIT || ext.len() != n || graph.edges.len() > u32::MAX as usize
        || nw != 0 && (links.wait_head.len() < n || links.wait_links.len() < 2 * nw)
        || nf != 0 && (links.fin_head.len() < n || links.fin_links.len() < nf)
    {
        return Err(Capacity);
    }
    if graph.offsets.len() != n + 1 || graph.offsets[0] != 0 || graph.offsets[n] as usize != graph.edges.len() {
        return Err(InvalidCsr);
    }
    let check = |id: u32| {
        if id != NODE_ALWAYS_LIVE && id as usize >= n { Err(InvalidId(id)) } else { Ok(()) }
    };
    // The caller never read the count of a LEAF, so its residual means nothing.
    let debit = |state: &[u8], ext: &mut [u32], id: u32| {
        check(id)?;
        if id != NODE_ALWAYS_LIVE && state[id as usize] & (NODE | LEAF) != LEAF {
            let count = &mut ext[id as usize];
            *count = subtract_weak(u64::from(*count)).ok_or(UnderCount(id))? as u32;
        }
        Ok(())
    };
    // The first watch of a node resets both of its list heads.
    let watch = |state: &mut [u8], links: &mut Links<'_>, id: u32| {
        let s = &mut state[id as usize];
        if *s & WATCHED == 0 {
            *s |= WATCHED;
            if nw != 0 { links.wait_head[id as usize] = NIL; }
            if nf != 0 { links.fin_head[id as usize] = NIL; }
        }
    };
    for (i, e) in graph.ephemerons.iter().enumerate() {
        poll.tick()?;
        debit(state, ext, e.value)?;
        for (side, id) in [e.table, e.key].into_iter().enumerate() {
            check(id)?;
            if id != NODE_ALWAYS_LIVE {
                watch(state, links, id);
                let link = 2 * i + side;
                links.wait_links[link] = links.wait_head[id as usize];
                links.wait_head[id as usize] = link as u32;
            }
        }
    }
    for (i, f) in graph.finalizers.iter().enumerate() {
        poll.tick()?;
        check(f.registry)?;
        check(f.target)?;
        debit(state, ext, f.held)?;
        if f.registry != NODE_ALWAYS_LIVE {
            watch(state, links, f.registry);
            links.fin_links[i] = links.fin_head[f.registry as usize];
            links.fin_head[f.registry as usize] = i as u32;
        }
    }
    Ok(())
}

/// Rows left until the next question, and the question.
pub(super) struct Poll<'a> {
    left: usize,
    stop: &'a dyn Fn() -> bool,
}
impl<'a> Poll<'a> {
    pub(super) fn new(stop: &'a dyn Fn() -> bool) -> Self {
        Self { left: 0, stop }
    }
    #[inline(always)]
    pub(super) fn tick(&mut self) -> Result<(), KernelError> {
        self.charge(1)
    }
    #[inline(always)]
    fn charge(&mut self, rows: usize) -> Result<(), KernelError> {
        if self.left < rows {
            self.left = POLL;
            if (self.stop)() {
                return Err(KernelError::Stopped);
            }
        }
        self.left -= rows;
        Ok(())
    }
}
/// Reads the row of the live node `u`, then every row on the stack. Rows ahead of `finger` wait for the sweep.
#[inline(always)]
fn drain(
    graph: &Graph<'_>, state: &mut [u8], stack: &mut List<'_>, links: &Links<'_>, poll: &mut Poll<'_>, finger: usize, mut u: usize,
) -> Result<(), KernelError> {
    loop {
        poll.tick()?;
        for &v in row(graph, u)? {
            mark(state, stack, finger, v)?;
        }
        if state[u] & WATCHED != 0 {
            let mut i = if graph.finalizers.is_empty() { NIL } else { links.fin_head[u] };
            while i != NIL {
                poll.tick()?;
                let f = graph.finalizers[i as usize];
                if held_enabled(f.registry as usize == u, marked(state, f.target), f.pending) {
                    mark(state, stack, finger, f.held)?;
                }
                i = links.fin_links[i as usize];
            }
            let mut link = if graph.ephemerons.is_empty() { NIL } else { links.wait_head[u] };
            while link != NIL {
                poll.tick()?;
                let e = graph.ephemerons[link as usize / 2];
                if weak_enabled(marked(state, e.table), marked(state, e.key)) {
                    mark(state, stack, finger, e.value)?;
                }
                link = links.wait_links[link as usize];
            }
        }
        let Some(next) = stack.pop() else { return Ok(()) };
        u = next as usize;
    }
}

/// A count below the edges can come from a malformed graph. Then that is the error; looking for it costs nothing before.
#[cold]
fn undercount(graph: &Graph<'_>, slots: usize, id: u32) -> KernelError {
    if graph.offsets.windows(2).any(|w| w[0] > w[1]) {
        return KernelError::InvalidCsr;
    }
    match graph.edges.iter().find(|&&v| v != NODE_ALWAYS_LIVE && v as usize >= slots) {
        Some(&v) => KernelError::InvalidId(v),
        None => KernelError::UnderCount(id),
    }
}

/// On an error nothing may be committed.
pub fn solve(graph: Graph<'_>, work: Work<'_>) -> Result<Plan, KernelError> {
    let Work { state, ext, nodes, held, wait_head, wait_links, fin_head, fin_links, removed, fired, cancelled, stop } = work;
    let mut links = Links { wait_head, wait_links, fin_head, fin_links };
    let mut poll = Poll::new(stop);
    validate_input(&graph, state, ext, &mut links, &mut poll)?;
    let end = state.len();
    if nodes.len() < end || removed.len() < graph.ephemerons.len() || fired.len().min(cancelled.len()) < graph.finalizers.len() {
        return Err(KernelError::Capacity);
    }
    let mut plan = Plan::default();
    // A node is marked once, so it is on the stack once.
    let mut stack = List { items: nodes, len: 0 };
    let mut held = List { items: held, len: 0 };
    // The permanent sentinel has no row. Visit it once; everything is ahead of the sweep.
    for e in graph.ephemerons {
        poll.tick()?;
        if e.table == NODE_ALWAYS_LIVE && e.key == NODE_ALWAYS_LIVE && e.value != NODE_ALWAYS_LIVE {
            state[e.value as usize] |= LIVE | GRAY;
        }
    }
    for f in graph.finalizers {
        poll.tick()?;
        if held_enabled(f.registry == NODE_ALWAYS_LIVE, marked(state, f.target), f.pending) && f.held != NODE_ALWAYS_LIVE {
            state[f.held as usize] |= LIVE | GRAY;
        }
    }
    // One sweep in address order finds the roots and reads the rows. Objects mostly point at their neighbours, so this
    // keeps the reads sequential where a queue would jump about the heap.
    let mut count = 0;
    for i in 0..end {
        poll.tick()?;
        let s = state[i];
        if s & NODE == 0 {
            continue;
        }
        count += 1;
        let residual = ext[i];
        if residual > i32::MAX as u32 {
            return Err(undercount(&graph, end, i as u32));
        }
        if s & LIVE == 0 {
            let saved = u64::from(s & ZERO == 0);
            if !initial_root(u64::from(residual), saved, s & STACK != 0, s & IN_ZCT != 0) {
                if s & STACK != 0 {
                    if held.len == held.items.len() {
                        return Err(KernelError::Capacity);
                    }
                    held.push(i as u32);
                }
                continue;
            }
        } else if s & GRAY == 0 {
            continue;
        }
        state[i] = (s | LIVE) & !GRAY;
        drain(&graph, state, &mut stack, &links, &mut poll, i, i)?;
    }
    for &i in &held.items[..held.len] {
        poll.tick()?;
        let i = i as usize;
        if state[i] & LIVE == 0 {
            plan.owed_idle_cycle = true;
            state[i] |= LIVE;
            drain(&graph, state, &mut stack, &links, &mut poll, end, i)?;
        }
    }
    // The stack is empty and its buffer free for the results. A slot is in one of the three lists at most: a dead node
    // loses no counts here, and neither does a survivor that has none.
    let nodes = &mut stack.items[..end];
    plan.zero = end;
    for (u, &s) in state.iter().enumerate() {
        poll.tick()?;
        if s & (NODE | LIVE) == NODE {
            nodes[plan.dead] = u as u32;
            plan.dead += 1;
        } else if s & (LIVE | ZERO) == LIVE | ZERO {
            plan.zero -= 1;
            nodes[plan.zero] = u as u32;
        }
    }
    let zero = &mut nodes[plan.zero..];
    for i in 0..zero.len() / 2 {
        poll.tick()?;
        zero.swap(i, zero.len() - 1 - i);
    }
    let (dead, rest) = nodes[..plan.zero].split_at_mut(plan.dead);
    let mut drops = List { items: rest, len: 0 };
    for (i, f) in graph.finalizers.iter().enumerate() {
        poll.tick()?;
        match classify_finalizer(marked(state, f.registry), marked(state, f.target), f.pending) {
            Decision::Cancel => {
                remove(state, ext, &mut drops, f.held)?;
                cancelled[plan.cancelled] = i as u32;
                plan.cancelled += 1;
            }
            Decision::Fire => {
                fired[plan.fired] = i as u32;
                plan.fired += 1;
            }
            Decision::Keep => {}
        }
    }
    for (i, e) in graph.ephemerons.iter().enumerate() {
        poll.tick()?;
        if weak_drop(marked(state, e.table), marked(state, e.key)) != 0 {
            remove(state, ext, &mut drops, e.value)?;
            removed[plan.removed] = i as u32;
            plan.removed += 1;
        }
    }
    for &u in &*dead {
        poll.tick()?;
        for batch in row(&graph, u as usize)?.chunks(POLL) {
            poll.charge(batch.len())?;
            for &v in batch {
                remove(state, ext, &mut drops, v)?;
            }
        }
    }
    drops.items[..drops.len].sort_unstable();
    plan.drops_end = plan.dead + drops.len;
    plan.live_nodes = count - plan.dead;
    Ok(plan)
}
