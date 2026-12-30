//! Debug policy is decoded once from the environment. Fast paths test GcState.flags;
//! diagnostics attach through on_scan / on_free / after_collect.
use super::{
    collect::Strength,
    roots::Index,
    trace::{ArrayStorage, Trace, Visitor},
    GcState,
};
use crate::{
    allocator::page_of,
    heap::Heap,
    platform::{io, memory, time},
};
use std::{collections::VecDeque, vec::Vec};
use lith_abi::*;

pub const STRESS: u32 = 1;
pub const VERIFY: u32 = 2;
pub const STATS: u32 = 4;
pub const NOFREE: u32 = 8;
pub const TRACE: u32 = 32;
pub const VERIFY_STACK: u32 = 64;
pub const VERIFY_CANDIDATES: u32 = 128;
pub const NEAR_TRAP: u32 = 256;
const FREED_MARK: u32 = 0xd5000000;
/// `STACK_SENTINEL` (lith-abi, generated from AbiSpec.lean) is the count word of a compiler-emitted stack object
/// (header `<type> | HF_STATIC`). Read only by verification.
pub use lith_abi::STACK_SENTINEL;
const NEAR: usize = 4096;
#[derive(Default)]
pub struct Stats {
    pub collections: [u64; 3],
    cycle_ns: [u64; 3],
    pub freed: u64,
    pub cycles: u64,
    pub zct_entries: u64,
    pub zct_live: u64,
    pub scanned_words: u64,
    pub zero_garbage: u64,
    pub heap_checks: u64,
    pub near_misses: u64,
    pub verified_candidates: u64,
}

pub(super) struct Phases<const N: usize> {
    enabled: bool,
    last: u64,
    elapsed: [u64; N],
}
impl<const N: usize> Phases<N> {
    pub fn new(enabled: bool) -> Self {
        Self {
            enabled,
            last: if enabled { time::monotonic().unwrap_or(0) } else { 0 },
            elapsed: [0; N],
        }
    }
    /// Leave the time since the last mark out: diagnostics between two phases are not part of the pause.
    pub fn skip(&mut self) {
        if self.enabled {
            self.last = time::monotonic().unwrap_or(self.last);
        }
    }
    pub fn mark(&mut self, phase: usize) {
        if self.enabled {
            let now = time::monotonic().unwrap_or(self.last).max(self.last);
            self.elapsed[phase] = now - self.last;
            self.last = now;
        }
    }
}
struct Retired {
    object: *mut ObjectHeader,
    size: usize,
    kind: u32,
    large: bool,
}
/// Shape of the last Full's frozen graph, filled only under TRACE (graph::full).
#[derive(Default, Clone, Copy)]
pub struct FullShape {
    pub edges: usize,
    pub stack_roots: usize,
    /// Nodes whose type can never own an edge (has_children == false): strings,
    /// BigInt, bytes shells. They are still enumerated, numbered and solved.
    pub leaves: usize,
    pub leaf_bytes: usize,
    /// Non-leaf-typed nodes that happened to have no out-edge in this snapshot.
    pub edgeless: usize,
    pub large: usize,
    pub large_bytes: usize,
    pub dead_bytes: usize,
}
pub struct DebugState {
    pub stats: Stats,
    /// Why the current Full was chosen ("explicit" unless collect::choose set it); TRACE only.
    pub trigger: &'static str,
    pub shape: FullShape,
    pub stack_interval: usize,
    quarantine: VecDeque<Retired>,
    pub quarantine_bytes: usize,
    pub quarantine_limit: usize,
    pub quarantine_count: usize,
    near: Vec<(*mut ObjectHeader, usize, usize)>,
    guard: Option<memory::Region>,
}
impl DebugState {
    pub const fn new() -> Self {
        Self {
            stats: Stats {
                collections: [0; 3],
                cycle_ns: [0; 3],
                freed: 0,
                cycles: 0,
                zct_entries: 0,
                zct_live: 0,
                scanned_words: 0,
                zero_garbage: 0,
                heap_checks: 0,
                near_misses: 0,
                verified_candidates: 0,
            },
            trigger: "explicit",
            shape: FullShape {
                edges: 0,
                stack_roots: 0,
                leaves: 0,
                leaf_bytes: 0,
                edgeless: 0,
                large: 0,
                large_bytes: 0,
                dead_bytes: 0,
            },
            stack_interval: 0,
            quarantine: VecDeque::new(),
            quarantine_bytes: 0,
            quarantine_limit: 64 * 1024 * 1024,
            quarantine_count: 65536,
            near: Vec::new(),
            guard: None,
        }
    }
    pub fn poison_hit(&self, address: usize) -> bool {
        self.guard.as_ref().is_some_and(|g| {
            (g.as_ptr() as usize..g.as_ptr() as usize + g.len()).contains(&address)
        })
    }
    /// Signal-safe classification for J/entry's platform::stack fault callback.
    /// Library entry must leave the host's process handler untouched.
    pub fn fault_message(
        &self,
        bounds: crate::platform::stack::Bounds,
        fault: crate::platform::stack::Fault,
    ) -> &'static [u8] {
        if self.poison_hit(fault.address) {
            b"lith: gc verify: dereferenced a poisoned reference read from a freed object (use after free)\n"
        } else if fault.stack_overflow || bounds.is_exhaustion(fault.address) {
            b"lith: trap: call stack exhausted\n"
        } else {
            b"lith: trap: segmentation fault\n"
        }
    }
    fn poison_word(&self) -> u64 {
        self.guard
            .as_ref()
            .map_or(0xdddddddddddddddd, |g| g.as_ptr() as u64 + 32768)
    }
}
impl Default for DebugState {
    fn default() -> Self {
        Self::new()
    }
}
/// The variable's bytes (`std::env::var_os`).
fn env(name: &str) -> Option<Vec<u8>> {
    std::env::var_os(name).map(|value| value.into_encoded_bytes())
}
/// Must not race environment mutation (same process-start contract as libc).
pub unsafe fn configure(heap: &mut Heap) {
    let mut flags = 0;
    for (name, flag) in [
        ("LITH_GC_STRESS", STRESS),
        ("LITH_GC_VERIFY", VERIFY),
        ("LITH_NOFREE", NOFREE),
        ("LITH_GC_TRACE", TRACE),
        ("LITH_GC_VERIFY_CANDIDATES", VERIFY_CANDIDATES),
        ("LITH_GC_NEAR_TRAP", NEAR_TRAP),
    ] {
        if env(name).as_deref() == Some(b"1") {
            flags |= flag;
        }
    }
    if env("LITH_GC_STATS").is_some() {
        flags |= STATS;
    }
    let mut interval = 0usize;
    if let Some(bytes) = env("LITH_GC_VERIFY_STACK") {
        for b in bytes {
            if !b.is_ascii_digit() {
                break;
            }
            interval = interval
                .saturating_mul(10)
                .saturating_add((b - b'0') as usize);
        }
    }
    if interval != 0 {
        flags |= VERIFY_STACK;
    }
    heap.gc.debug.stack_interval = interval;
    set_flags(heap, flags);
    startup_padding(heap);
}

unsafe fn startup_padding(heap: &mut Heap) {
    let Some(bytes) = env("LITH_GC_PAD_BYTES") else {
        return;
    };
    if !bytes.iter().all(u8::is_ascii_digit) {
        return;
    }
    let Ok(length) = core::str::from_utf8(&bytes).unwrap().parse::<u32>() else {
        return;
    };
    if length != 0 {
        use super::count::{self, Birth};
        let string = crate::object::string::new_ascii(heap, length, Birth::NoZct);
        if !string.is_null() {
            string.add(1).cast::<u8>().write_bytes(b'x', length as usize);
            count::immortal(string.cast());
        }
    }
}
pub unsafe fn set_flags(heap: &mut Heap, mut flags: u32) {
    if flags & VERIFY_STACK != 0 {
        flags |= VERIFY;
        if heap.gc.debug.stack_interval == 0 {
            heap.gc.debug.stack_interval = 1;
        }
        if heap.gc.debug.guard.is_none() {
            let guard = memory::map(65536).expect("GC poison guard allocation");
            guard
                .protect(0, 65536, memory::Protection::None)
                .expect("GC poison guard protection");
            heap.gc.debug.guard = Some(guard);
        }
    }
    if flags & VERIFY != 0 {
        flags |= VERIFY_CANDIDATES;
    }
    heap.allocator.set_guarded(flags & VERIFY_STACK != 0);
    heap.gc.flags = flags;
    heap.gc.zct_limit = if flags & VERIFY_STACK != 0 {
        heap.gc
            .zct
            .len()
            .saturating_add(heap.gc.debug.stack_interval)
    } else if flags & STRESS != 0 {
        64
    } else {
        // Births before the next checkpoint: as many as are waiting (a waiting object is looked at again), but
        // fewer than it retires, or a backlog only grows.
        let waiting = heap.gc.zct.len();
        waiting.saturating_add(waiting.min(super::collect::RECLAIM_MAX / 2)).max(heap.gc.policy.zct_budget)
    };
}
/// Writes to stderr; a failed write is dropped (diagnostics only).
pub fn report(message: &str) {
    let _ = io::write_console(2, message.as_bytes());
}
/// Formats and writes to stderr without allocating: `std::format!` would link `std::fmt::format_inner` of the precompiled sysroot (panic=unwind),
/// whose landing pads need `_Unwind_Resume`, bringing the unwinder into every program.
/// Accumulates a line in a stack buffer and writes once when it is full or at the end.
pub fn report_fmt(args: core::fmt::Arguments) {
    struct Line {
        buf: [u8; 256],
        len: usize,
    }
    impl Line {
        fn flush(&mut self) {
            if let Ok(text) = core::str::from_utf8(&self.buf[..self.len]) {
                report(text);
            }
            self.len = 0;
        }
    }
    impl core::fmt::Write for Line {
        fn write_str(&mut self, text: &str) -> core::fmt::Result {
            if self.len + text.len() > self.buf.len() {
                self.flush();
            }
            if text.len() > self.buf.len() {
                report(text);
            } else {
                self.buf[self.len..self.len + text.len()].copy_from_slice(text.as_bytes());
                self.len += text.len();
            }
            Ok(())
        }
    }
    let mut line = Line { buf: [0; 256], len: 0 };
    let _ = core::fmt::Write::write_fmt(&mut line, args);
    line.flush();
}
fn fail_fmt(args: core::fmt::Arguments) -> ! {
    report_fmt(args);
    panic!("GC verification failed")
}
/// Called only for rejected stack words. Record nearby live blocks; on_free
/// reports the word and slot if the nearby object really dies this collection.
pub unsafe fn on_scan(gc: &mut GcState, index: &Index, word: usize, slot: usize, accepted: bool) {
    if accepted || gc.flags & VERIFY_STACK == 0 {
        return;
    }
    use crate::allocator::{page_of, Page, PAGE_HEADER};
    unsafe fn edge(page: *const Page, last: bool) -> *mut ObjectHeader {
        let address = page as usize;
        let base = address + crate::allocator::PAGE_HEADER;
        (base
            + if last {
                ((*page).block_count - 1) as usize * (*page).block_size as usize
            } else {
                0
            }) as *mut ObjectHeader
    }
    let page = page_of(word as *const ObjectHeader);
    let mut candidate = core::ptr::null_mut();
    let allocator = index.allocator;
    if allocator.contains_page(page) {
        let base = page as usize + PAGE_HEADER;
        if word < base {
            // Page bookkeeping itself is an allocator address, not a near miss.
            if word >= page as usize + core::mem::size_of::<Page>() {
                candidate = edge(page, false);
            }
        } else if (word - base) / (*page).block_size as usize >= (*page).block_count as usize {
            candidate = edge(page, true);
        }
        // A rejected word inside a free/quarantined block is NOT evidence of a
        // missed root of its live neighbour (native/gc.ts nearMiss).
    } else if allocator.contains_page(page_of(word.saturating_sub(NEAR) as *const ObjectHeader))
    {
        candidate = edge(
            page_of(word.saturating_sub(NEAR) as *const ObjectHeader),
            true,
        );
    } else if allocator.contains_page(page_of(word.saturating_add(NEAR) as *const ObjectHeader))
    {
        // NEAR == HEAP_REF_MIN, so every word in [page - NEAR, page) is
        // also the lowered-isRef form (ref - HEAP_REF_MIN) of an address in this
        // page, which Roots::word resolved (c) and rejected. When that form names
        // the page header (allocator bookkeeping) or a block retired into the
        // quarantine (a stale reference to that freed object, residue in a dead
        // slot), it is not a near miss of the page's first block: the same rules
        // as a raw word in the page header or inside a quarantined block above.
        let page = page_of(word.saturating_add(NEAR) as *const ObjectHeader);
        let lowered = word.wrapping_add(HEAP_REF_MIN as usize);
        if lowered >= page as usize + PAGE_HEADER
            && !allocator
                .block_of(lowered)
                .is_some_and(|block| quarantined(block))
        {
            candidate = edge(page, false);
            if gc.flags & NEAR_TRAP != 0 && (*candidate).type_id() != TYPE_NONE {
                near_trap();
            }
        }
    }
    if candidate.is_null() {
        if let Some(object) = allocator.large_near(word, NEAR) {
            candidate = object;
        }
    }
    if !candidate.is_null() && (*candidate).type_id() != TYPE_NONE {
        let owner = if (*candidate).type_id() == TYPE_ARRAY_STORAGE {
            (*candidate.cast::<ArrayStorage>()).owner
        } else {
            candidate
        };
        gc.debug.near.push((owner, word, slot));
    }
}
/// A small block retired by `retire_slow` under VERIFY_STACK and not yet
/// trimmed: type id 0 with the FREED_MARK count. Trimmed and never-used slots
/// are zero-headed and do not match.
unsafe fn quarantined(block: *mut ObjectHeader) -> bool {
    (*block).type_and_flags == 0 && (*block).ref_count & 0xff000000 == FREED_MARK
}
const _: () = assert!(NEAR == HEAP_REF_MIN as usize);
use lith_core::platform::near_trap;
pub unsafe fn on_free(heap: &mut Heap, object: *mut ObjectHeader) {
    if let Some(&(_, word, slot)) = heap.gc.debug.near.iter().find(|r| r.0 == object) {
        heap.gc.debug.stats.near_misses += 1;
        fail_fmt(format_args!(
            "lith: gc verify: freed {object:p} while stack slot {slot:#x} held nearby {word:#x}\n"
        ));
    }
    if heap.gc.flags & VERIFY != 0
        && (TYPE_VALUE_ARRAY.0..=TYPE_NUMBER_ARRAY.0).contains(&(*object).type_id().0)
    {
        // Tracing walks only [0, length); the tail is unspecified (growth does
        // not initialize it), so its bits are not checked here.
        let a = &*object.cast::<ArrayObject<Value>>();
        if !a.storage.0.is_null() {
            assert_eq!(
                (*a.storage.0).type_id(),
                TYPE_ARRAY_STORAGE,
                "GC array storage type"
            );
            assert_eq!(
                (*a.storage.0.cast::<ArrayStorage>()).owner,
                object,
                "GC array storage owner"
            );
        }
    }
}
unsafe fn fill(object: *mut ObjectHeader, size: usize, word: u64) {
    let mut at = 8;
    while at + 8 <= size {
        object.cast::<u8>().add(at).cast::<u64>().write(word);
        at += 8;
    }
    core::ptr::write_bytes(object.cast::<u8>().add(at), 0xdd, size - at);
}
/// Retire storage only, after private resources and owning edges were handled.
/// Large blocks remain readable until all snapshots have been consumed.
#[inline(always)]
pub unsafe fn retire(heap: &mut Heap, object: *mut ObjectHeader) {
    if heap.gc.flags & (VERIFY_STACK | VERIFY | STRESS) == 0 && (*object).type_and_flags & HF_LARGE_BLOCK == 0 {
        heap.allocator.free(object);
        return;
    }
    retire_slow(heap, object);
}
#[inline(never)]
unsafe fn retire_slow(heap: &mut Heap, object: *mut ObjectHeader) {
    #[cfg(lith_inspect)]
    if (*object).type_and_flags & HF_NUMBERED != 0 { crate::inspect_heap::retire(object); }
    let tf = (*object).type_and_flags;
    heap.allocator.zct_invalidated |= tf & HF_IN_ZCT != 0;
    let large = tf & HF_LARGE_BLOCK != 0;
    if heap.gc.flags & VERIFY_STACK != 0 {
        let size = heap.allocator.allocation_size(object);
        fill(object, size, heap.gc.debug.poison_word());
        (*object).ref_count = FREED_MARK | (tf & TYPE_ID_MASK);
        (*object).type_and_flags = tf & HF_LARGE_BLOCK;
        if !large {
            (*page_of(object)).retired_count += 1;
        }
        heap.gc.debug.quarantine.push_back(Retired {
            object,
            size,
            kind: tf & TYPE_ID_MASK,
            large,
        });
        heap.gc.debug.quarantine_bytes += size;
    } else if large && heap.gc.reclaiming {
        (*object).ref_count = 0;
        (*object).type_and_flags = HF_LARGE_BLOCK;
        heap.gc.dead_large.push(object);
    } else {
        if heap.gc.flags & (VERIFY | STRESS) != 0 {
            fill(
                object,
                heap.allocator.allocation_size(object),
                0xdddddddddddddddd,
            );
        }
        heap.allocator.free(object);
    }
}
pub unsafe fn trim(heap: &mut Heap) {
    while heap.gc.debug.quarantine.len() > heap.gc.debug.quarantine_count
        || heap.gc.debug.quarantine_bytes > heap.gc.debug.quarantine_limit
    {
        let r = heap.gc.debug.quarantine.front().unwrap();
        let p = r.object;
        let mut valid = (*p).ref_count == FREED_MARK | r.kind
            && (*p).type_and_flags == if r.large { HF_LARGE_BLOCK } else { 0 };
        let mut at = 8;
        while at + 8 <= r.size {
            valid &= p.cast::<u8>().add(at).cast::<u64>().read() == heap.gc.debug.poison_word();
            at += 8;
        }
        while at < r.size {
            valid &= p.cast::<u8>().add(at).read() == 0xdd;
            at += 1;
        }
        if !valid {
            fail_fmt(format_args!("lith: gc verify: write after free at {p:p}\n"));
        }
        let r = heap.gc.debug.quarantine.pop_front().unwrap();
        heap.gc.debug.quarantine_bytes -= r.size;
        heap.gc.zct.retain(|x| *x != p);
        if !r.large {
            (*page_of(p)).retired_count -= 1;
        }
        heap.allocator.free(p);
    }
}
pub unsafe fn verify_heap<T: Trace>(heap: &mut Heap, trace: &T) {
    let index = Index::new(&heap.allocator);
    struct Check<'a> {
        index: &'a Index<'a>,
        owner: *mut ObjectHeader,
    }
    unsafe impl Visitor for Check<'_> {
        unsafe fn visit(&mut self, slot: *mut Value) {
            let v = slot.read();
            if !v.is_heap_ref() {
                return;
            }
            let p = v.0 as *mut ObjectHeader;
            // A foreign pointer may only be a shared static literal. All managed
            // heap edges already obey the Value contract; verification detects
            // tombstones / quarantined blocks without following their payload.
            if self.index.resolve(v.0 as usize) == Some(p) {
                return;
            }
            if (*p).type_and_flags & HF_STATIC != 0 {
                // A stack object  dies with its frame: a heap edge to it dangles.
                if (*p).ref_count == STACK_SENTINEL {
                    fail_fmt(format_args!(
                        "lith: gc verify: stack object {p:p} escaped into the heap (edge from {:p})\n",
                        self.owner
                    ));
                }
                return;
            }
            fail_fmt(format_args!(
                "lith: gc verify: invalid edge from {:p} to {p:p}\n",
                self.owner
            ));
        }
    }
    for object in heap.allocator.objects() {
        if (*object).type_id() == TYPE_ARRAY_STORAGE {
            let owner = (*object.cast::<ArrayStorage>()).owner;
            assert_eq!(
                index.resolve(owner as usize),
                Some(owner),
                "GC storage owner freed"
            );
        } else {
            trace.trace(
                object,
                &mut Check {
                    index: &index,
                    owner: object,
                },
            );
        }
    }
    heap.gc.debug.stats.heap_checks += 1;
}
pub(super) fn trace_zct(heap: &Heap, entries: usize, garbage: u64, words: usize, phases: Phases<2>) {
    if heap.gc.flags & TRACE != 0 {
        let [scan, reclaim] = phases.elapsed;
        report_fmt(format_args!("lith: gc trace: kind=zct objects={entries} garbage={garbage} words={words} limit={} scan_ns={scan} reclaim_ns={reclaim} total_ns={}\n", heap.gc.zct_limit, scan + reclaim));
    }
}

/// One snapshot for collection traces and exit statistics. Quarantine retains
/// storage for diagnostics but it no longer holds live objects.
#[derive(Clone, Copy)]
pub(super) struct HeapMemoryStats {
    pub pressure: usize,
    pub cyclic: usize,
    pub external: usize,
    pub allocated: usize,
    pub live: usize,
    pub threshold: usize,
    pub zct: usize,
}
impl HeapMemoryStats {
    pub fn of(heap: &Heap) -> Self {
        let gc = &heap.gc;
        Self {
            pressure: gc.pressure(),
            cyclic: gc.cyclic_live_bytes,
            external: gc.external_bytes,
            allocated: gc.allocated_pressure,
            live: heap.allocator.live_bytes - gc.debug.quarantine_bytes,
            threshold: gc.policy.full_threshold,
            zct: gc.zct.len(),
        }
    }
}
pub(super) fn trace_cycle(
    heap: &mut Heap,
    strength: Strength,
    objects: usize,
    garbage: u64,
    before: HeapMemoryStats,
    phases: Phases<6>,
) {
    let [enumerate, subtract, mark, drop, free, finish] = phases.elapsed;
    let total = phases.elapsed.iter().sum::<u64>();
    heap.gc.debug.stats.collections[strength as usize] += 1;
    heap.gc.debug.stats.cycle_ns[strength as usize] += total;
    if heap.gc.flags & TRACE != 0 {
        let after = HeapMemoryStats::of(heap);
        // Keep the historical aliases for tools/gc-pause, which reads pressure
        // from bytes_before and live memory from bytes_after.
        let kind = "full";
        report_fmt(format_args!("lith: gc trace: kind={kind} objects={objects} garbage={garbage} enumerate_ns={enumerate} subtract_ns={subtract} mark_ns={mark} drop_ns={drop} free_ns={free} finish_ns={finish} total_ns={total} bytes_before={} bytes_after={} next_full={} pages={} large={}\n", before.pressure, after.live, after.threshold, heap.allocator.page_count(), heap.allocator.large_count()));
        // Second line (same collection): trigger, pressure inputs and graph shape.
        let sh = heap.gc.debug.shape;
        report_fmt(format_args!("lith: gc trace: kind=full-shape trigger={} threshold={} pressure_before={} pressure_after={} cyclic={} external={} allocated={} live_before={} live_after={} zct={} growth={} edges={} stack_roots={}", heap.gc.debug.trigger, before.threshold, before.pressure, after.pressure, before.cyclic, before.external, before.allocated, before.live, after.live, before.zct, heap.gc.policy.full_growth, sh.edges, sh.stack_roots));
        report_fmt(format_args!(" leaves={} leaf_bytes={} edgeless={} large={} large_bytes={} dead_bytes={}\n", sh.leaves, sh.leaf_bytes, sh.edgeless, sh.large, sh.large_bytes, sh.dead_bytes));
    }
    heap.gc.debug.trigger = "explicit";
}

pub fn report_stats(heap: &Heap) {
    if heap.gc.flags & STATS == 0 {
        return;
    }
    let s = &heap.gc.debug.stats;
    let live_bytes = HeapMemoryStats::of(heap).live;
    report_fmt(format_args!("lith: gc: live {live_bytes} bytes, {} pages, {} large, freed {}, cycles freed {}, zct entries {} (nonzero {}), zero-count garbage {}\n", heap.allocator.page_count(), heap.allocator.large_count(), s.freed, s.cycles, s.zct_entries, s.zct_live, s.zero_garbage));
    report_fmt(format_args!("lith: gc cycles: full_count={} full_ns={}\n",
        s.collections[Strength::Full as usize], s.cycle_ns[Strength::Full as usize]));
    report_fmt(format_args!("lith: gc bigint: allocations={}\n", crate::bigint::entries::allocations()));
    if heap.gc.flags & VERIFY_CANDIDATES != 0 {
        report_fmt(format_args!("lith: gc verify candidates: checked={}\n", s.verified_candidates));
    }
    if heap.gc.flags & VERIFY_STACK != 0 {
        report_fmt(format_args!("lith: gc verify-stack: reclaims {}, collects {}, heap checks {}, stack words {}\n", s.freed, s.collections.iter().sum::<u64>(), s.heap_checks, s.scanned_words));    }
}

pub unsafe fn after_collect<T: Trace>(heap: &mut Heap, trace: &T, strength: Strength) {
    heap.gc.debug.near.clear();
    if strength == Strength::Zct {
        heap.gc.debug.stats.collections[Strength::Zct as usize] += 1;
    }
    if heap.gc.flags & VERIFY != 0 {
        verify_heap(heap, trace);
    }
    trim(heap);
}
