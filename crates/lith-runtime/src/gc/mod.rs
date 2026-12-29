//! Per-heap deferred RC, conservative roots and two collection strengths.
//! PageSet transfer (gc::adopt) keeps this state separate.
use lith_abi::ObjectHeader;
use std::vec::Vec;
pub mod adopt;
pub mod collect;
pub mod count;
pub mod debug;
mod graph;
mod solver;
#[allow(clippy::needless_bool)] // Lean-generated formal GC kernel (EmitRs)
#[path = "gc_kernel.gen.rs"]
pub mod kernel;
pub mod pressure;
pub mod roots;
pub mod trace;
pub mod weak;

pub struct GcState {
    pub initialized: bool,
    /// Heap is confined to its creating thread. Cache its OS bounds, as the old
    /// runtime did at initialization; querying pthread attributes per GC scans
    /// /proc on Linux's main thread and dominates short allocation kernels.
    pub stack_bounds: Option<crate::platform::stack::Bounds>,
    pub policy: collect::Policy,
    pub debug: debug::DebugState,
    pub weak: weak::WeakState,
    pub zct: Vec<*mut ObjectHeader>,
    /// The previous ZCT snapshot buffer, cleared and kept for its capacity: the
    /// table is double-buffered instead of reallocated at every checkpoint.
    pub zct_spare: Vec<*mut ObjectHeader>,
    scratch: Option<graph::Scratch>,
    pub cyclic_live_bytes: usize,
    pub external_bytes: usize,
    // Number of live BytesObject shells per block in this heap.
    shared_blocks: std::collections::BTreeMap<crate::object::shared::SharedBlockId, usize>,
    pub pressure_due: bool,
    pub allocated_pressure: usize,
    external_idles: u8,
    /// The heap's program image: ABI rows and their compiled layouts.
    pub(crate) types: trace::CompiledTrace,
    /// Stack-rooted zero-count children: register only after consuming snapshots.
    pub kept: Vec<*mut ObjectHeader>,
    pub work: Vec<*mut ObjectHeader>,
    pub dead_large: Vec<*mut ObjectHeader>,
    pub reclaiming: bool,
    pub zct_limit: usize,
    /// NoZct births consume the same allocation budget as normal births.
    pub unregistered_births: usize,
    /// Reserved for G's single merged debug/policy fast-path flag word.
    pub flags: u32,
}
impl GcState {
    pub(crate) const fn new(types: trace::CompiledTrace) -> Self {
        Self {
            initialized: false,
            stack_bounds: None,
            policy: collect::Policy::new(),
            debug: debug::DebugState::new(),
            weak: weak::WeakState::new(),
            zct: Vec::new(),
            zct_spare: Vec::new(),
            scratch: None,
            cyclic_live_bytes: 0,
            external_bytes: 0,
            shared_blocks: std::collections::BTreeMap::new(),
            pressure_due: false,
            allocated_pressure: 0,
            external_idles: 0,
            types,
            kept: Vec::new(),
            work: Vec::new(),
            dead_large: Vec::new(),
            reclaiming: false,
            zct_limit: 4096,
            unregistered_births: 0,
            flags: 0,
        }
    }
    #[inline(always)]
    pub fn allocation_due(&self) -> bool {
        self.pressure_due || self.zct.len().saturating_add(self.unregistered_births) >= self.zct_limit
    }
}

#[cfg(test)]
mod tests;
