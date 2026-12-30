// Entries that only JIT-loaded code (macro units) and the dev hot-reload executor call. Same
// declaration form as entries.rs, kept in its own file on purpose: they add no layout, encoding or object-header bits, so they
// stay out of calculate_layout_hash (which hashes entries.rs and types.rs) and adding one does not invalidate every compiled
// program. A runtime that lacks one simply leaves the JIT link with an unresolved symbol, named in the error.
// The hot-reload executor's layouts (HotSymbol, HotTable, IdleContext) and wire constants (HOT_*) are generated into abi.gen.rs
// from formal/LithFormal/AbiSpec.lean, the only place they are defined.

/// The idle hook: `data` is what lithrt_set_idle_hook was given; `context` is
/// valid for the call only (a pointer-sized reference, not a by-value struct).
pub type IdleHook = unsafe extern "C" fn(data: *const u8, context: &IdleContext);

/// One relocated executor segment. Protection bits are JITLink's read/write/execute (1/2/4),
/// `SEG_EH_FRAME` (8) for a relocated `.eh_frame` range descriptor inside a data segment, or `SEG_DWARF + i` (16 + i)
/// for DWARF section i of one object (`lith_core::jit_exec::ObjectDwarf`), whose seven descriptors come together.
/// A descriptor points inside a committed non-executable data segment of this batch and carries no payload.
/// Content is followed by zero fill up to size. (Host-side value, not an ABI layout.)
pub struct HotSegment<'a> {
    pub address: usize,
    pub size: usize,
    pub protection: u8,
    pub content: &'a [u8],
}

// SAFETY: immutable static data (names and code addresses).
unsafe impl Sync for RuntimeSymbol {}
unsafe impl Sync for RuntimeSymbols {}
unsafe impl Send for RuntimeSymbols {}

abi_entries! {
    JIT;
    // the address of the runtime's RuntimeSymbols (lith:ffi runtimeSymbols, packages/llvm/src/program.ts).
    #[managed(runtimeSymbols)]
    LithrtRuntimeSymbolsFn = fn lithrt_runtime_symbols() -> u64;
    // lith:worker's Worker for a JIT-linked closed-world program (lith:ffi startProgramWorker): as lithrt_worker_start,
    // running entry `entry` of the program whose lithprog_{info,init,checkpoint,report} are at these 64-bit addresses
    // (u64/i64, never 53-bit f64), in a new isolate on a new thread (1 thread = 1 isolate). Its own Workers run
    // the same program.
    #[managed(workerStartProgram)]
    [status_out] LithrtWorkerStartProgramFn = fn lithrt_worker_start_program(iso: *mut Isolate, info: u64, init: u64, checkpoint: u64, report: u64, entry: u32, port: PortId, data: DetachedHandle, #[out] out: *mut *mut IsolateReference) -> Status;
    LithrtFireHotReloadFn = fn lithrt_fire_hot_reload(iso: *mut Isolate) -> ();
    LithrtImageRegisterFn = fn lithrt_image_register(iso: *mut Isolate, globals_type: TypeId) -> u32;
    // Register `count` generated types (`types` = rows for local ids TYPE_FIRST_GENERATED.., in order) on the current
    // isolate under the unit name `name`. Returns the host type id of the first row (0 = refused: not the current
    // isolate, empty or too many types). The same name and table again returns the same base (idempotent).
    LithrtTypesRegisterFn = fn lithrt_types_register(iso: *mut Isolate, name: *const u8, length: u32, types: *const TypeInfo, count: u32) -> TypeId;
    // The main isolate's idle hook (dev hot reload): the event loop calls `hook(data, …)` at
    // the start of every round on the main isolate (between macrotasks, no program frame on the stack). A dev build's hot image
    // registers lith's executor (lith_hot_idle, with its host symbol table as `data`) before main; release builds never do, so the
    // executor is dead code there. None clears it. Set it before lith_main.
    LithrtSetIdleHookFn = fn lithrt_set_idle_hook(hook: Option<IdleHook>, data: *const u8) -> ();
}
