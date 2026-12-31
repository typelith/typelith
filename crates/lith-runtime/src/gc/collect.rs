//! Drain a local ZCT snapshot before freezing the full heap graph.
use super::{
    count, debug,
    roots::{self, RootSnapshot},
    trace::{CompiledTrace, Trace},
    weak,
};
use crate::{heap::Heap, platform::{stack, time}};
use core::mem;
use lith_abi::*;
use std::vec::Vec;

// A Full needs the blocks and their graph at the same time. Start small
// and keep that floor while collections are productive. A nearly all-live
// first snapshot jumps back to the normal growth schedule in one step.
pub const CYCLE_MIN: usize = 1 << 20;
pub const LOW_YIELD_MIN: usize = 8 << 20;
pub const IDLE_MIN: usize = 2 << 20;
/// Full threshold growth over the survivors: ×2, or up to ×4 while the previous
/// Full freed less than 1/FULL_LOW_YIELD of the bytes it saw (a large, nearly
/// all-live heap: each Full is a whole-heap walk that finds almost nothing).
/// The headroom beyond ×2 is capped, so cyclic garbage waits at most
/// FULL_EXTRA_MAX more allocated bytes than under plain doubling, and only
/// after an unproductive Full; a productive one restores ×2.
pub const FULL_GROWTH_MAX: usize = 4;
pub const FULL_LOW_YIELD: usize = 16;
pub const FULL_EXTRA_MAX: usize = 256 * 1024 * 1024;
/// Births between ZCT checkpoints: ZCT_MIN, or ZCT_STACK_FACTOR × the words the
/// last checkpoint scanned, up to ZCT_MAX. A checkpoint's fixed cost is the
/// conservative stack scan (O(stack depth)  independent of the heap),
/// so deep stacks get proportionally longer intervals: at most 1/ZCT_STACK_FACTOR
/// scanned words per birth. Zero-count garbage waits at most ZCT_MAX births.
pub const ZCT_MIN: usize = 4096;
pub const ZCT_STACK_FACTOR: usize = 2;
pub const ZCT_MAX: usize = 16384;
/// Allow eight maximum birth intervals of reclamation so a backlog shrinks
/// even when the mutator keeps allocating at the maximum checkpoint interval.
pub const RECLAIM_MAX: usize = 8 * ZCT_MAX;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u32)]
pub enum Strength {
    Zct = COLLECT_ZERO_COUNT,
    Full = COLLECT_FULL,
}
pub struct Policy {
    idle_min: usize,
    pub(super) idle_after: u64,
    pub full_threshold: usize,
    pub checkpoints: u64,
    pub since_verify: usize,
    pub last_objects: usize,
    /// A Full with a conservative stack snapshot kept counted objects that only
    /// stack words reached. Such words can be stale or derived false roots (the
    /// `word + HEAP_REF_MIN` form), and the doubled threshold would otherwise
    /// keep their cycles until the heap doubles again: owe the next idle
    /// checkpoint, whose roots are exact, one Full.
    pub idle_full_owed: bool,
    /// ZCT checkpoint interval from the last scanned stack depth (zct_budget).
    pub zct_budget: usize,
    /// Allocator byte watermark at the last checkpoint. Large acyclic
    /// leaves otherwise wait thousands of births without cycle pressure.
    pub(crate) zct_watermark: u64,
    /// Current Full threshold factor over survivors, 2..=FULL_GROWTH_MAX.
    pub full_growth: usize,
    /// Set by the scheduler around its idle hook when the isolate is about to
    /// stop (exit requested, or no keep-alive source and an empty mailbox):
    /// see `idle`.
    pub idle_exit: bool,
    /// When a Full that can wait may start: the program has then been quiet for IDLE_QUIET.
    pub(crate) idle_window: Option<u64>,
    /// Since when a Full has been put off that a job boundary would have run.
    pub(crate) put_off: Option<u64>,
    /// Quiet Fulls given up in a row because work arrived.
    pub(crate) abandoned: u32,
    /// Duration of the last Full and the pressure it started from.
    pub(crate) full_cost: (u64, usize),
}
impl Policy {
    pub const fn new() -> Self {
        Self {
            idle_min: IDLE_MIN,
            idle_after: 0,
            full_threshold: CYCLE_MIN,
            checkpoints: 0,
            since_verify: 0,
            last_objects: 0,
            idle_full_owed: false,
            zct_budget: ZCT_MIN,
            zct_watermark: 0,
            full_growth: 2,
            idle_exit: false,
            idle_window: None,
            put_off: None,
            abandoned: 0,
            full_cost: (0, 0),
        }
    }
    /// After a Full that saw `before` live bytes and kept `after`: the next
    /// Full's threshold (see FULL_GROWTH_MAX).
    pub fn after_full(&mut self, before: usize, after: usize) -> usize {
        self.idle_min = IDLE_MIN.max(after);
        self.full_growth = if before.saturating_sub(after).saturating_mul(FULL_LOW_YIELD) < before {
            (self.full_growth * 2).min(FULL_GROWTH_MAX)
        } else {
            2
        };
        let extra = after.saturating_mul(self.full_growth - 2).min(FULL_EXTRA_MAX);
        let floor = if self.full_growth > 2 && after >= CYCLE_MIN {
            LOW_YIELD_MIN
        } else {
            CYCLE_MIN
        };
        self.full_threshold = after.saturating_mul(2).saturating_add(extra).max(floor);
        self.full_threshold
    }
    /// The ZCT checkpoint interval after a collection that scanned `words`
    /// stack words (0 at an idle checkpoint).
    pub fn zct_budget(words: usize) -> usize {
        words.saturating_mul(ZCT_STACK_FACTOR).clamp(ZCT_MIN, ZCT_MAX)
    }
    /// Expected duration of a Full in nanoseconds: the last one scaled by the pressure.
    pub(crate) fn full_estimate(&self, pressure: usize) -> u64 {
        let (ns, of) = match self.full_cost {
            (_, 0) => (2, 1),
            cost => cost,
        };
        (u128::from(ns) * pressure as u128 / of as u128).min(u128::from(u64::MAX)) as u64
    }
    fn idle_due(&self, allocated: usize) -> bool {
        allocated >= self.idle_min && (self.idle_after == 0 || time::monotonic().unwrap_or(u64::MAX) >= self.idle_after)
    }
    /// In a quiet moment half of the allocation is enough: the pause disturbs nobody. The share of wall time stays capped.
    fn quiet_due(&self, allocated: usize) -> bool {
        self.idle_due(allocated.saturating_mul(2))
    }
    pub fn choose(&mut self, bytes: usize, allocated: usize, flags: u32, idle: bool) -> Strength {
        self.checkpoints += 1;
        self.since_verify += 1;
        if bytes >= self.full_threshold
            || (idle && (self.idle_full_owed || self.idle_due(allocated)))
            || (flags & debug::STRESS != 0 && (idle || self.checkpoints & 1023 == 0))
            || (flags & debug::VERIFY_STACK != 0 && self.since_verify >= self.last_objects.max(256))
        {
            Strength::Full
        } else {
            Strength::Zct
        }
    }
}
impl Default for Policy {
    fn default() -> Self {
        Self::new()
    }
}
pub const KEEP_ZCT: usize = 1 << 16;
pub const KEEP_NODES: usize = 1 << 16;
/// Return a consumed ZCT snapshot buffer for reuse by the next checkpoint.
fn recycle_zct(heap: &mut Heap, mut buffer: Vec<*mut ObjectHeader>) {
    buffer.clear();
    if buffer.capacity() <= KEEP_ZCT && buffer.capacity() > heap.gc.zct_spare.capacity() {
        heap.gc.zct_spare = buffer;
    }
}
/// Install once, before the first managed allocation: Isolate::new calls this on
/// the owner thread right after creating the heap (the allocation entries only
/// re-check it); K must not install on a detached heap. The hook stores no TLS
/// or isolate alias and caches bounds on the calling owner thread.
#[inline(always)]
pub unsafe fn install(heap: &mut Heap) {
    if !heap.collects() || heap.gc.initialized {
        return;
    }
    initialize(heap);
}
#[cold]
#[inline(never)]
unsafe fn initialize(heap: &mut Heap) {
    debug::configure(heap);
    heap.gc.stack_bounds = Some(stack::current_bounds().expect("GC stack bounds"));
    heap.gc.initialized = true;
    heap.before_allocate = Some(allocation_point);
    heap.at_idle = Some(idle);
}
/// Pending external resources need a bounded periodic walk even
/// without allocation pressure. After a low-yield Full, amortize the
/// survivor scan over one idle per minimum ZCT batch. Observable weak
/// work keeps the original cadence.
fn external_interval(gc: &super::GcState) -> usize {
    if gc.policy.full_growth > 2 && !gc.weak.observable() && !gc.weak.pending() {
        (gc.policy.last_objects / ZCT_MIN).clamp(8, u8::MAX as usize)
    } else {
        8
    }
}
/// `idle`: at a job boundary. `quiet`: in the quiet moment that `schedule_idle` waited for.
unsafe fn choose(heap: &mut Heap, idle: bool, quiet: bool) -> Strength {
    let external_due = idle && usize::from(heap.gc.external_idles) >= external_interval(&heap.gc);
    let quiet_due = quiet && heap.gc.policy.quiet_due(heap.gc.allocated_pressure);
    let due = heap.gc.pressure_due || external_due || quiet_due;
    let strength = heap.gc.policy.choose(
        if due { usize::MAX } else { heap.gc.pressure() },
        heap.gc.allocated_pressure,
        heap.gc.flags,
        idle,
    );
    if strength == Strength::Full && heap.gc.flags & debug::TRACE != 0 {
        // Diagnostics only: name the clause of Policy::choose that fired.
        let gc = &heap.gc;
        gc_trigger(heap, if gc.pressure_due || gc.pressure() >= gc.policy.full_threshold {
            "threshold"
        } else if external_due {
            "external-idle"
        } else if idle && gc.policy.idle_full_owed {
            "idle-owed"
        } else if quiet_due || (idle && gc.policy.idle_due(gc.allocated_pressure)) {
            "idle-alloc"
        } else {
            "debug"
        });
    }
    strength
}
fn gc_trigger(heap: &mut Heap, reason: &'static str) {
    heap.gc.debug.trigger = reason;
}
/// # Safety
/// Same owner thread and live stack requirements as Heap::allocate.
#[inline(never)]
pub unsafe fn allocation_point(heap: &mut Heap) {
    if heap.gc.reclaiming || heap.gc.flags & debug::NOFREE != 0 {
        return;
    }
    let strength = choose(heap, false, false);
    collect_stack(heap, strength);
}
#[inline(never)]
pub unsafe fn collect_stack(heap: &mut Heap, strength: Strength) {
    if !heap.collects() || heap.gc.reclaiming || heap.gc.flags & debug::NOFREE != 0 {
        return;
    }
    // Use the OS upper bound: attach's local marker can be below caller-owned
    // slots in an embedded host. Never guess or scan above a mapped boundary.
    let bounds = *heap
        .gc
        .stack_bounds
        .get_or_insert_with(|| stack::current_bounds().expect("GC stack bounds"));
    let mut phases = debug::Phases::new(heap.gc.flags & debug::TRACE != 0);
    let roots = roots::scan(heap, bounds, 0);
    phases.mark(0);
    let trace = CompiledTrace::new(heap);
    collect(heap, &trace, strength, roots, phases, &|| false);
}
/// A Full longer than this waits for a quiet moment. A shorter one runs at the job boundary, as every ZCT drain does.
pub(crate) const DEFER_MIN: u64 = 2_000_000;
/// Without a job for this long, a person at the keyboard has paused too.
pub(crate) const IDLE_QUIET: u64 = 100_000_000;
/// So many quiet Fulls in a row may be given up; the next one runs to its end.
pub(crate) const ABANDON_MAX: u32 = 3;
/// A program that can see an object die (WeakRef, FinalizationRegistry) waits no longer than this for a Full that is due.
pub(crate) const OBSERVED_MAX: u64 = 1_000_000_000;
/// A due walk for external resources waits no longer than this. Ten seconds, because an animation with pictures would drop
/// frames for a Full every second, while pressure bounds the memory long before (it is only required that the walk comes).
pub(crate) const EXTERNAL_MAX: u64 = 10_000_000_000;

/// At a job boundary: put off a Full that is wanted but not needed yet (allocation, exact-root debt, external bytes),
/// until no job has run for IDLE_QUIET. Once the heap has doubled, or is close to the threshold, it runs now, between two
/// jobs: a program that is never quiet would otherwise hold more memory and be interrupted in a job. The threshold
/// itself, the last checkpoint and the debug modes never wait. In a quiet moment a Full may also come early (`quiet_due`).
pub(crate) fn schedule_idle(gc: &mut super::GcState, now: impl FnOnce() -> u64) {
    let pressure = gc.pressure();
    let policy = &gc.policy;
    let external_due = gc.external_bytes != 0 && usize::from(gc.external_idles) + 1 >= external_interval(gc);
    let due = policy.idle_full_owed || policy.idle_due(gc.allocated_pressure) || external_due;
    let soon = pressure >= (policy.full_threshold - policy.full_threshold / 8).min(policy.idle_min.saturating_mul(2));
    let wait = (due || policy.quiet_due(gc.allocated_pressure))
        && !soon && !gc.pressure_due && !policy.idle_exit && gc.flags & !debug::TRACE == 0
        && policy.full_estimate(pressure) >= DEFER_MIN;
    gc.policy.idle_window = None;
    if !(wait && due) {
        gc.policy.put_off = None;
    }
    if wait {
        let now = now();
        let since = if due { *gc.policy.put_off.get_or_insert(now) } else { now };
        let longest = if gc.weak.observable() {
            OBSERVED_MAX
        } else if external_due {
            EXTERNAL_MAX
        } else {
            u64::MAX
        };
        if now.saturating_sub(since) < longest {
            gc.policy.idle_window = Some(now.saturating_add(IDLE_QUIET));
        }
    }
}

/// Scheduler hook: caller proves no live uncounted program stack references.
/// KeepDuringJob is cleared by the caller, not by collection itself.
pub unsafe fn idle(heap: &mut Heap) {
    install(heap);
    if skip_exit_idle(heap) {
        return;
    }
    // Every job boundary counts, also one that puts a Full off: the walk is due after so many jobs.
    if heap.gc.external_bytes != 0 {
        heap.gc.external_idles = heap.gc.external_idles.saturating_add(1);
    }
    let now = heap.gc.policy.idle_window.is_none();
    let strength = choose(heap, now, false);
    let trace = CompiledTrace::new(heap);
    collect_with_roots(heap, &trace, strength, RootSnapshot::default());
}
/// The put-off Full, once the program is quiet. `stop` tells that work has arrived: the Full then ends without a result
/// and stays owed. It may do so ABANDON_MAX times in a row. The allocation threshold bounds the garbage meanwhile.
/// Same contract as `idle`.
pub(crate) unsafe fn quiet(heap: &mut Heap, stop: &dyn Fn() -> bool) {
    let trace = CompiledTrace::new(heap);
    quiet_with(heap, &trace, stop);
}
pub(super) unsafe fn quiet_with<T: Trace>(heap: &mut Heap, trace: &T, stop: &dyn Fn() -> bool) {
    heap.gc.policy.idle_window = None;
    let strength = choose(heap, true, true);
    let phases = debug::Phases::new(heap.gc.flags & debug::TRACE != 0);
    let never = || false;
    let stop = if heap.gc.policy.abandoned < ABANDON_MAX { stop } else { &never };
    collect(heap, trace, strength, RootSnapshot::default(), phases, stop);
}
/// The idle checkpoint right before the isolate stops is skipped when nothing
/// can observe it. After it, no program code runs except finalization callbacks
/// that this collection would enqueue (the scheduler drains them before it
/// stops) and, if the exit prediction was wrong, later jobs. So it is
/// unobservable when no object has a FinalizationRegistry registration or a
/// WeakRef cell (no callback can be enqueued, no deref can tell a target was
/// reclaimed; WeakMap/WeakSet entries need a live key to be read). Private
/// resources of the skipped garbage are still disposed when the isolate is
/// destroyed (`Heap::destroy_all_objects`); memory goes back with the process. A
/// wrong prediction only delays the collection to the next idle checkpoint
/// (policy state is untouched). Every debug mode except TRACE keeps the
/// collection (STATS reports what the final collection freed). The final idle
/// Full of a large program walks its whole cyclic object graph just before
/// exit (selfhost core: about 1 s).
unsafe fn skip_exit_idle(heap: &mut Heap) -> bool {
    if !heap.gc.policy.idle_exit || heap.gc.flags & !debug::TRACE != 0 || heap.gc.weak.observable() {
        return false;
    }
    if heap.gc.flags & debug::TRACE != 0 {
        debug::report_fmt(format_args!(
            "lith-gc: idle-exit skip bytes={}\n",
            heap.allocator.live_bytes
        ));
    }
    true
}
/// # Safety
/// roots is the complete stack snapshot (or empty at a proven idle boundary),
/// every object belongs to heap, and trace describes all owning edges.
pub unsafe fn collect_with_roots<T: Trace>(
    heap: &mut Heap,
    trace: &T,
    strength: Strength,
    roots: RootSnapshot,
) {
    // An idle checkpoint already has a complete, empty stack root snapshot.
    let phases = debug::Phases::new(heap.gc.flags & debug::TRACE != 0);
    collect(heap, trace, strength, roots, phases, &|| false);
}

unsafe fn collect<T: Trace>(
    heap: &mut Heap,
    trace: &T,
    strength: Strength,
    mut roots: RootSnapshot,
    mut zct_phases: debug::Phases<2>,
    stop: &dyn Fn() -> bool,
) {
    if !heap.collects() || heap.gc.reclaiming || heap.gc.flags & debug::NOFREE != 0 {
        roots.clear();
        return;
    }
    if let Some(hooks) = crate::debug_hooks::hooks() { (hooks.roots)(heap, &mut roots); }
    let started = (strength == Strength::Full).then(|| time::monotonic().ok());
    heap.gc.reclaiming = true;
    heap.gc.debug.stats.scanned_words += roots.words as u64;
    let before = debug::HeapMemoryStats::of(heap);
    let freed_before = heap.gc.debug.stats.freed;
    let words = roots.words;
    let mut entries = 0;
    loop {
        let spare = mem::take(&mut heap.gc.zct_spare);
        let mut zero = mem::replace(&mut heap.gc.zct, spare);
        heap.gc.debug.stats.zct_entries += zero.len() as u64;
        entries += zero.len();
        // The snapshot, the retain below and count::sweep's tombstone skip are modelled in
        // formal/LithFormal/EngineGc/ZctSnapshot.lean (snapshot_valid_preserved, consumed_once).
        // Raw frees of registered objects invalidate the queue. During the
        // drain, cascade clears the registration before freeing a child:
        // its old entry refers to a readable tombstone until this snapshot
        // is consumed (no page reuse, deferred large frees).
        // The queue may name an object twice (a freed slot that was allocated and registered again). The first entry
        // clears the registration, so the sweep skips the second one (consumed_once): nothing to remove here.
        if mem::take(&mut heap.allocator.zct_invalidated) {
            // Rebuild candidates for this frozen snapshot. No allocation can
            // intervene between lookup and sweep, so the snapshot has one
            // generation. This does not recover a pre-free allocation ID.
            zero.retain(|&p| {
                let Some(base) = heap.allocator.block_of(p as usize) else {
                    return false;
                };
                // As in roots::Index, only read a base resolved by the allocator.
                super::kernel::valid_candidate(
                    super::kernel::Ticket { base: p as usize, generation: 0 },
                    super::kernel::Allocation {
                        base: base as usize,
                        generation: 0,
                        occupied: (*base).type_id() != TYPE_NONE,
                        managed: (*base).type_and_flags & HF_STATIC == 0,
                    },
                )
            });
        }
        // Bound ordinary zero-count retirements. Full needs a drained snapshot.
        let budget = if strength == Strength::Zct { RECLAIM_MAX } else { usize::MAX };
        count::sweep(heap, &zero, trace, &roots, budget);
        recycle_zct(heap, zero);
        // A dying table may release an already scanned value. Drain those
        // zeroes before Full so they cannot become artificial graph roots.
        if strength == Strength::Zct || heap.gc.zct.is_empty() {
            break;
        }
    }
    zct_phases.mark(1);
    debug::trace_zct(
        heap,
        entries,
        heap.gc.debug.stats.freed - freed_before,
        words,
        zct_phases,
    );
    let timed = heap.gc.flags & (debug::STATS | debug::TRACE) != 0;
    let mut cycle = strength != Strength::Zct;
    let mut cycle_phases = debug::Phases::new(cycle && timed);
    let cycles_before = heap.gc.debug.stats.cycles;
    let (objects, survivors) = if cycle {
        match super::graph::full(heap, trace, &roots, &mut cycle_phases, stop) {
            Some(counts) => counts,
            None => {
                // What remains of this checkpoint is its ZCT drain. Every reason for the Full stands.
                cycle = false;
                heap.gc.policy.abandoned += 1;
                if heap.gc.flags & debug::TRACE != 0 {
                    debug::report_fmt(format_args!("lith-gc: full abandoned attempt={}\n", heap.gc.policy.abandoned));
                }
                (0, 0)
            }
        }
    } else {
        (0, 0)
    };
    roots.clear();
    count::finish_dead_large(heap);
    // Part of the pause, so before the clocks are read.
    heap.allocator.trim_empty_pages();
    if let Some(start) = started.filter(|_| cycle) {
        // Reserve four mutator intervals per Full for discretionary idle work.
        // Pressure, exact-root debt and external deadlines remain unconditional.
        let (end, took) = match (start, time::monotonic()) {
            (Some(start), Ok(end)) => (end, end.saturating_sub(start)),
            _ => (0, 0),
        };
        heap.gc.policy.idle_after = end.saturating_add(took.saturating_mul(4));
        heap.gc.policy.full_cost = (took, before.pressure);
        heap.gc.policy.abandoned = 0;
        let after = heap.gc.pressure();
        heap.gc.policy.idle_window = None;
        heap.gc.policy.put_off = None;
        heap.gc.policy.after_full(before.pressure, after);
        heap.gc.pressure_due = false;
        heap.gc.allocated_pressure = 0;
        heap.gc.external_idles = 0;
        heap.gc.policy.since_verify = 0;
        // Nothing is allocated or freed after Full's sweep except the dead
        // blocks it already counted, so its survivors are the live census.
        // VERIFY_STACK cross-checks that against a heap walk.
        heap.gc.policy.last_objects = survivors;
        if heap.gc.flags & debug::VERIFY_STACK != 0 {
            let walked = heap
                .allocator
                .objects()
                .filter(|p| (**p).type_id() != TYPE_ARRAY_STORAGE)
                .count();
            assert_eq!(walked, survivors, "GC full census disagrees with heap walk");
        }
    }
    count::finish_kept(heap);
    heap.gc.policy.zct_budget = Policy::zct_budget(words);
    heap.gc.policy.zct_watermark = heap.allocator.allocated_bytes;
    heap.gc.unregistered_births = 0;
    heap.gc.reclaiming = false;
    let flags = heap.gc.flags;
    debug::set_flags(heap, flags);
    if cycle {
        cycle_phases.mark(5);
        debug::trace_cycle(
            heap,
            strength,
            objects,
            heap.gc.debug.stats.cycles - cycles_before,
            before,
            cycle_phases,
        );
    }
    debug::after_collect(heap, trace, if cycle { strength } else { Strength::Zct });
}

/// Exact flag-word equality excludes weak links, static storage, large
/// blocks and pending ZCT entries. These leaves own no pressure or
/// private buffers, but the trace implementation still gets its disposal hook.
#[inline(always)]
pub(super) unsafe fn retire_plain_leaf<T: Trace>(heap: &mut Heap, object: *mut ObjectHeader, trace: &T) -> bool {
    if heap.gc.flags != 0 {
        return false;
    }
    match TypeId((*object).type_and_flags) {
        TYPE_ASCII_STRING | TYPE_UTF16_STRING if trace.is_leaf_header(object) => {}
        TYPE_NUMBER_ARRAY if trace.inline_number_leaf(object) => {}
        _ => return false,
    }
    trace.dispose(object, &mut heap.allocator);
    heap.allocator.free(object);
    true
}

#[inline(always)]
pub(super) unsafe fn plain_generated(heap: &Heap, object: *mut ObjectHeader) -> bool {
    heap.gc.flags == 0 && (TYPE_FIRST_GENERATED.0..=TYPE_ID_MASK).contains(&(*object).type_and_flags)
}

#[inline(always)]
pub(super) unsafe fn free_slots(heap: &mut Heap, object: *mut ObjectHeader) {
    heap.gc.resize_charge(heap.allocator.allocation_size(object), 0);
    heap.allocator.free(object);
}

/// General object retirement, shared by ZCT and Full.
/// Owning edges have already been released (or excluded as dead internal edges).
#[inline(always)]
pub unsafe fn free<T: Trace>(heap: &mut Heap, object: *mut ObjectHeader, trace: &T) {
    // Ordinary generated objects have only the page block to debit. Test
    // the entire header word to exclude large, weak and registered objects.
    if plain_generated(heap, object) {
        trace.dispose(object, &mut heap.allocator);
        free_slots(heap, object);
        return;
    }
    if retire_plain_leaf(heap, object, trace) {
        return;
    }
    if heap.gc.flags != 0 {
        // Statistics are diagnostics: count only when a debug/stats mode is on.
        heap.gc.debug.stats.freed += 1;
        debug::on_free(heap, object);
    }
    if (*object).type_and_flags & HF_HAS_WEAK != 0 {
        weak::on_free(heap, object);
    }
    heap.account_object(object, false);
    // Storage belongs to its array, never to RC. Retire it through the same
    // poison/quarantine hook, then let Trace dispose other private resources.
    let ty = (*object).type_id();
    if (TYPE_VALUE_ARRAY.0..=TYPE_NUMBER_ARRAY.0).contains(&ty.0) {
        let array = &mut *object.cast::<ArrayObject<Value>>();
        if !array.storage.0.is_null() {
            debug::retire(heap, array.storage.0);
            array.storage = ObjectPtr::null();
        }
    }
    trace.dispose(object, &mut heap.allocator);
    debug::retire(heap, object);
    if !heap.gc.reclaiming && heap.gc.flags & debug::VERIFY_STACK != 0 {
        debug::trim(heap);
    }
}
