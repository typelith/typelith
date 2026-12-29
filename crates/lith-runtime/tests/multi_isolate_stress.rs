//! Multi-isolate runtime stress tests:
//! - Concurrent `Worker` spawn, `LIVE` pre-increment, and teardown waves
//! - `image_slots` Worker spawn guard and zero-leak refusal
//! - Cross-`ProgramInfo` `adopt_foreign` under heavy GC/DRC churn (nested anon objects, deep trees,
//!   cycles/DAGs, inline + out-of-line Arrays, SharedArrayBuffer/TypedArray/ArrayBuffer/DataView,
//!   ASCII/UTF-8/UTF-16 + large unaligned strings, and concurrent multi-program workers)
use core::{
    ffi::c_void,
    mem, ptr,
    sync::atomic::{AtomicU32, AtomicUsize, Ordering},
};
use lith_abi::*;
use lith_core_test_program as _;
use lith_runtime::{
    detached::{clone::clone_value, Error, Scope},
    gc::{
        adopt::adopt,
        collect::{self, Strength},
        count::{self, Birth},
        roots::Roots,
        trace::CompiledTrace,
    },
    heap::Heap,
    isolate::{
        current,
        scheduling::{ProgramVtable, Session},
        Isolate, Reference,
    },
    object::{ext, shared, slot, string, table},
    scheduler::run::Host,
    worker::Worker,
};
use parking_lot::RwLock;
use std::{
    sync::{Arc, Barrier},
    time::{Duration, Instant},
    vec::Vec,
};

/// Coordinates tests that inspect the process-wide `LIVE` counter via `IdleContext::isolates`
/// against tests that spawn workers concurrently in the same integration test binary.
static LIVE_GATE: RwLock<()> = RwLock::new(());

#[repr(transparent)]
struct SyncMeta<T>(T);
unsafe impl<T> Sync for SyncMeta<T> {}

#[path = "../src/test_support/metadata.rs"]
mod metadata;
use metadata::{blank_type, data_member, program_info, StaticAscii};

unsafe extern "C" fn release_counter(owner: *mut c_void) {
    (*(owner as *const AtomicUsize)).fetch_add(1, Ordering::SeqCst);
}

unsafe fn make_external_bytes(heap: &mut Heap, counter: &AtomicUsize, data: &mut [u8]) -> *mut BytesObject {
    let p = heap
        .allocate(TYPE_BYTES, mem::size_of::<BytesObject>(), Birth::NoZct)
        .cast::<BytesObject>();
    assert!(!p.is_null());
    (*p).data = data.as_mut_ptr();
    (*p).length = data.len();
    (*p).source = BytesSource::External(ExternalBytes {
        data: data.as_mut_ptr(),
        length: data.len(),
        owner: ptr::from_ref(counter).cast_mut().cast(),
        release: Some(release_counter),
    });
    p
}

unsafe fn make_inline_bytes(heap: &mut Heap, data: &[u8]) -> *mut BytesObject {
    let p = heap
        .allocate(TYPE_BYTES, mem::size_of::<BytesObject>() + data.len(), Birth::NoZct)
        .cast::<BytesObject>();
    assert!(!p.is_null());
    (*p).source = BytesSource::Inline;
    (*p).data = p.add(1).cast();
    (*p).length = data.len();
    if !data.is_empty() {
        ptr::copy_nonoverlapping(data.as_ptr(), (*p).data, data.len());
    }
    p
}

unsafe fn make_external_detached(counter: &AtomicUsize, data: &mut [u8]) -> lith_runtime::detached::Detached {
    let mut scope = Scope::with_program(core::ptr::null());
    let b = make_external_bytes(&mut scope.heap, counter, data);
    scope.detach(Value(b as u64)).unwrap()
}

unsafe fn idle_full_gc(heap: &mut Heap) {
    let trace = CompiledTrace::new(heap);
    collect::collect_with_roots(heap, &trace, Strength::Full, Roots::default());
}

unsafe extern "C" fn noop_init(_iso: *mut lith_abi::Isolate, _entry: u32) -> Status {
    STATUS_OK
}
unsafe extern "C" fn noop_checkpoint(_iso: *mut lith_abi::Isolate) -> Status {
    STATUS_OK
}
unsafe extern "C" fn noop_report(_iso: *mut lith_abi::Isolate, _exc: Value) {}

// ---------------------------------------------------------------------------
// Shared metadata for heterogeneous ProgramInfo tests (SRC vs DST)
// ---------------------------------------------------------------------------
static NAME_BUFFER_STATE: SyncMeta<StaticAscii<11>> = SyncMeta(StaticAscii::new(*b"BufferState"));
static NAME_VIEW_STATE: SyncMeta<StaticAscii<9>> = SyncMeta(StaticAscii::new(*b"ViewState"));
static NAME_TA_STATE: SyncMeta<StaticAscii<15>> = SyncMeta(StaticAscii::new(*b"TypedArrayState"));
static NAME_SAB: SyncMeta<StaticAscii<17>> = SyncMeta(StaticAscii::new(*b"SharedArrayBuffer"));
static NAME_AB: SyncMeta<StaticAscii<11>> = SyncMeta(StaticAscii::new(*b"ArrayBuffer"));
static NAME_DV: SyncMeta<StaticAscii<8>> = SyncMeta(StaticAscii::new(*b"DataView"));
static NAME_U8: SyncMeta<StaticAscii<10>> = SyncMeta(StaticAscii::new(*b"Uint8Array"));
static NAME_MAP: SyncMeta<StaticAscii<3>> = SyncMeta(StaticAscii::new(*b"Map"));
static NAME_SET: SyncMeta<StaticAscii<3>> = SyncMeta(StaticAscii::new(*b"Set"));
static NAME_PROMISE: SyncMeta<StaticAscii<7>> = SyncMeta(StaticAscii::new(*b"Promise"));
static NAME_WEAKMAP: SyncMeta<StaticAscii<7>> = SyncMeta(StaticAscii::new(*b"WeakMap"));
static NAME_WEAKREF: SyncMeta<StaticAscii<7>> = SyncMeta(StaticAscii::new(*b"WeakRef"));
static NAME_FINREG: SyncMeta<StaticAscii<20>> = SyncMeta(StaticAscii::new(*b"FinalizationRegistry"));
static NAME_WEAKSET: SyncMeta<StaticAscii<7>> = SyncMeta(StaticAscii::new(*b"WeakSet"));

static K_SELF: SyncMeta<StaticAscii<4>> = SyncMeta(StaticAscii::new(*b"self"));
static K_NEXT: SyncMeta<StaticAscii<4>> = SyncMeta(StaticAscii::new(*b"next"));
static K_TAG: SyncMeta<StaticAscii<3>> = SyncMeta(StaticAscii::new(*b"tag"));
static K_FLAG: SyncMeta<StaticAscii<4>> = SyncMeta(StaticAscii::new(*b"flag"));
static K_COUNT: SyncMeta<StaticAscii<5>> = SyncMeta(StaticAscii::new(*b"count"));
static K_HOLE: SyncMeta<StaticAscii<4>> = SyncMeta(StaticAscii::new(*b"hole"));
static K_SAB: SyncMeta<StaticAscii<3>> = SyncMeta(StaticAscii::new(*b"sab"));
static K_U8: SyncMeta<StaticAscii<2>> = SyncMeta(StaticAscii::new(*b"u8"));
static K_AB: SyncMeta<StaticAscii<2>> = SyncMeta(StaticAscii::new(*b"ab"));
static K_DV: SyncMeta<StaticAscii<2>> = SyncMeta(StaticAscii::new(*b"dv"));
static K_MAP: SyncMeta<StaticAscii<3>> = SyncMeta(StaticAscii::new(*b"map"));
static K_SET: SyncMeta<StaticAscii<3>> = SyncMeta(StaticAscii::new(*b"set"));
static K_ARR: SyncMeta<StaticAscii<3>> = SyncMeta(StaticAscii::new(*b"arr"));
static K_NUMS: SyncMeta<StaticAscii<4>> = SyncMeta(StaticAscii::new(*b"nums"));
static K_STRS: SyncMeta<StaticAscii<4>> = SyncMeta(StaticAscii::new(*b"strs"));
static K_DEEP: SyncMeta<StaticAscii<4>> = SyncMeta(StaticAscii::new(*b"deep"));
static K_DYN: SyncMeta<StaticAscii<3>> = SyncMeta(StaticAscii::new(*b"dyn"));
static K_WORKER_ID: SyncMeta<StaticAscii<8>> = SyncMeta(StaticAscii::new(*b"workerId"));

static KINDS_CLOSURE: [SlotKind; 1] = [SlotKind::None];
static KINDS_2V: [SlotKind; 2] = [SlotKind::Value, SlotKind::Value];
static KINDS_VIEW_SRC: [SlotKind; 4] = [SlotKind::Value, SlotKind::Value, SlotKind::Int32, SlotKind::Boolean];
static KINDS_VIEW_DST: [SlotKind; 4] = [SlotKind::Value, SlotKind::Value, SlotKind::Float64, SlotKind::Value];
static KINDS_TA: [SlotKind; 5] = [SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Int32, SlotKind::Int32];
static KINDS_TAS_SRC: [SlotKind; 6] = [
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Float64,
    SlotKind::Float64,
    SlotKind::Int32,
];
static KINDS_TAS_DST: [SlotKind; 6] = [
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Int32,
    SlotKind::Value,
];
// Anon node: [ext, self(V), next(V), tag(V), flag(Boolean), count(Int32), hole(V)]
static KINDS_NODE: [SlotKind; 7] = [
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Boolean,
    SlotKind::Int32,
    SlotKind::Value,
];
static NODE_MEMBERS: SyncMeta<[MemberInfo; 6]> = SyncMeta([
    data_member(K_SELF.0.ptr(), 1),
    data_member(K_NEXT.0.ptr(), 2),
    data_member(K_TAG.0.ptr(), 3),
    data_member(K_FLAG.0.ptr(), 4),
    data_member(K_COUNT.0.ptr(), 5),
    data_member(K_HOLE.0.ptr(), 6),
]);
// Root anon envelope: [ext, sab, u8, ab, dv, map, set, arr, nums, strs, deep, self, workerId(Float64)]
static KINDS_ROOT: [SlotKind; 13] = [
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Value,
    SlotKind::Float64,
];
static ROOT_MEMBERS: SyncMeta<[MemberInfo; 12]> = SyncMeta([
    data_member(K_SAB.0.ptr(), 1),
    data_member(K_U8.0.ptr(), 2),
    data_member(K_AB.0.ptr(), 3),
    data_member(K_DV.0.ptr(), 4),
    data_member(K_MAP.0.ptr(), 5),
    data_member(K_SET.0.ptr(), 6),
    data_member(K_ARR.0.ptr(), 7),
    data_member(K_NUMS.0.ptr(), 8),
    data_member(K_STRS.0.ptr(), 9),
    data_member(K_DEEP.0.ptr(), 10),
    data_member(K_SELF.0.ptr(), 11),
    data_member(K_WORKER_ID.0.ptr(), 12),
]);

// Source ProgramInfo TypeIds:
const SRC_GLOBALS: u32 = 21;
const SRC_BUFFER_STATE: u32 = 22;
const SRC_SAB: u32 = 23;
const SRC_AB: u32 = 24;
const SRC_TA_STATE: u32 = 25;
const SRC_U8: u32 = 26;
const SRC_VIEW_STATE: u32 = 27;
const SRC_DV: u32 = 28;
const SRC_MAP: u32 = 29;
const SRC_SET: u32 = 30;
const SRC_ANON_NODE: u32 = 31;
const SRC_ANON_ROOT: u32 = 32;
const SRC_PROMISE: u32 = 33;
const SRC_WEAKMAP: u32 = 34;
const SRC_WEAKREF: u32 = 35;
const SRC_FINREG: u32 = 36;
const SRC_WEAKSET: u32 = 37;
const SRC_CLOSURE: u32 = 38;

// Destination ProgramInfo TypeIds (deliberately scrambled & shifted):
const DST_GLOBALS: u32 = 21;
const DST_SET: u32 = 24;
const DST_MAP: u32 = 25;
const DST_DV: u32 = 26;
const DST_VIEW_STATE: u32 = 27;
const DST_U8: u32 = 28;
const DST_TA_STATE: u32 = 29;
const DST_AB: u32 = 30;
const DST_SAB: u32 = 31;
const DST_BUFFER_STATE: u32 = 32;
const DST_ANON_NODE: u32 = 33;

// Branded test objects have up to five data fields beyond the extension table.
static BRAND_FIELDS: SyncMeta<[MemberInfo; 5]> = SyncMeta([
    data_member(K_U8.0.ptr(), 1),
    data_member(K_SAB.0.ptr(), 2),
    data_member(K_TAG.0.ptr(), 3),
    data_member(K_COUNT.0.ptr(), 4),
    data_member(K_FLAG.0.ptr(), 5),
]);

const fn with_branded_members<const N: usize>(mut types: [TypeInfo; N]) -> [TypeInfo; N] {
    let mut i = 0;
    while i < N {
        if types[i].flags & TYPE_STD_BRAND_MASK != 0 {
            types[i].members = BRAND_FIELDS.0.as_ptr();
            types[i].member_count = types[i].slot_count - 1;
        }
        i += 1;
    }
    types
}

static SRC_TYPES: SyncMeta<[TypeInfo; 39]> = SyncMeta({
    let mut t = [const { blank_type() }; 39];
    t[SRC_GLOBALS as usize] = TypeInfo { kind: ObjectKind::Globals, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), ..blank_type() };
    t[SRC_BUFFER_STATE as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_BUFFER_STATE.0.ptr(), ..blank_type() };
    t[SRC_SAB as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SHARED_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SAB.0.ptr(), ..blank_type() };
    t[SRC_AB as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_AB.0.ptr(), ..blank_type() };
    t[SRC_TA_STATE as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 6, slot_kinds: KINDS_TAS_SRC.as_ptr(), name: NAME_TA_STATE.0.ptr(), ..blank_type() };
    t[SRC_U8 as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_TYPED_ARRAY << TYPE_STD_BRAND_SHIFT, slot_count: 5, slot_kinds: KINDS_TA.as_ptr(), name: NAME_U8.0.ptr(), ..blank_type() };
    t[SRC_VIEW_STATE as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 4, slot_kinds: KINDS_VIEW_SRC.as_ptr(), name: NAME_VIEW_STATE.0.ptr(), ..blank_type() };
    t[SRC_DV as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_DATA_VIEW << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_DV.0.ptr(), ..blank_type() };
    t[SRC_MAP as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_MAP << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_MAP.0.ptr(), ..blank_type() };
    t[SRC_SET as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SET << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SET.0.ptr(), ..blank_type() };
    t[SRC_ANON_NODE as usize] = TypeInfo {
        kind: ObjectKind::Object,
        flags: TYPE_FLAG_ANONYMOUS,
        slot_count: 7,
        slot_kinds: KINDS_NODE.as_ptr(),
        member_count: 6,
        members: NODE_MEMBERS.0.as_ptr(),
        ..blank_type()
    };
    t[SRC_ANON_ROOT as usize] = TypeInfo {
        kind: ObjectKind::Object,
        flags: TYPE_FLAG_ANONYMOUS,
        slot_count: 13,
        slot_kinds: KINDS_ROOT.as_ptr(),
        member_count: 12,
        members: ROOT_MEMBERS.0.as_ptr(),
        ..blank_type()
    };
    t[SRC_PROMISE as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_PROMISE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_PROMISE.0.ptr(), ..blank_type() };
    t[SRC_WEAKMAP as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_WEAK_MAP << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_WEAKMAP.0.ptr(), ..blank_type() };
    t[SRC_WEAKREF as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_WEAK_REF << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_WEAKREF.0.ptr(), ..blank_type() };
    t[SRC_FINREG as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_FINALIZATION_REGISTRY << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_FINREG.0.ptr(), ..blank_type() };
    t[SRC_WEAKSET as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_WEAK_SET << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_WEAKSET.0.ptr(), ..blank_type() };
    t[SRC_CLOSURE as usize] = TypeInfo { kind: ObjectKind::Closure, slot_count: 1, slot_kinds: KINDS_CLOSURE.as_ptr(), ..blank_type() };
    with_branded_members(t)
});

static DST_TYPES: SyncMeta<[TypeInfo; 35]> = SyncMeta({
    let mut t = [const { blank_type() }; 35];
    t[DST_GLOBALS as usize] = TypeInfo { kind: ObjectKind::Globals, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), ..blank_type() };
    t[DST_SET as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SET << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SET.0.ptr(), ..blank_type() };
    t[DST_MAP as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_MAP << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_MAP.0.ptr(), ..blank_type() };
    t[DST_DV as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_DATA_VIEW << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_DV.0.ptr(), ..blank_type() };
    t[DST_VIEW_STATE as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 4, slot_kinds: KINDS_VIEW_DST.as_ptr(), name: NAME_VIEW_STATE.0.ptr(), ..blank_type() };
    t[DST_U8 as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_TYPED_ARRAY << TYPE_STD_BRAND_SHIFT, slot_count: 5, slot_kinds: KINDS_TA.as_ptr(), name: NAME_U8.0.ptr(), ..blank_type() };
    t[DST_TA_STATE as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 6, slot_kinds: KINDS_TAS_DST.as_ptr(), name: NAME_TA_STATE.0.ptr(), ..blank_type() };
    t[DST_AB as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_AB.0.ptr(), ..blank_type() };
    t[DST_SAB as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SHARED_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SAB.0.ptr(), ..blank_type() };
    t[DST_BUFFER_STATE as usize] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_BUFFER_STATE.0.ptr(), ..blank_type() };
    t[DST_ANON_NODE as usize] = TypeInfo {
        kind: ObjectKind::Object,
        flags: TYPE_FLAG_ANONYMOUS,
        slot_count: 7,
        slot_kinds: KINDS_NODE.as_ptr(),
        member_count: 6,
        members: NODE_MEMBERS.0.as_ptr(),
        ..blank_type()
    };
    with_branded_members(t)
});

static ONE_ENTRY: SyncMeta<[EntryInfo; 1]> = SyncMeta([EntryInfo {
    name: ObjectPtr::null(),
    globals_type: TypeId(21),
}]);

static SRC_INFO: SyncMeta<ProgramInfo> = SyncMeta(program_info(&SRC_TYPES.0, &ONE_ENTRY.0));

static DST_INFO: SyncMeta<ProgramInfo> = SyncMeta(program_info(&DST_TYPES.0, &ONE_ENTRY.0));

// ---------------------------------------------------------------------------
// Test 1: Concurrent Worker spawn + LIVE pre-increment + teardown waves
// ---------------------------------------------------------------------------
static WAVE_INITS: AtomicUsize = AtomicUsize::new(0);
static OBSERVED_LIVE: AtomicU32 = AtomicU32::new(u32::MAX);

extern "C" fn probe_idle_hook(_data: *const u8, ctx: &IdleContext) {
    OBSERVED_LIVE.store((ctx.isolates)(), Ordering::SeqCst);
}

unsafe extern "C" fn wave_worker_init(iso: *mut lith_abi::Isolate, entry: u32) -> Status {
    assert_eq!(entry, 0);
    WAVE_INITS.fetch_add(1, Ordering::SeqCst);
    let data = lithrt_worker_data(iso);
    assert!(data.is_heap_ref(), "worker must adopt workerData");
    let bytes = data.0 as *mut BytesObject;
    assert_eq!((*bytes).header.type_id(), TYPE_BYTES);
    assert_eq!((*bytes).length, 4);
    assert_eq!(*(*bytes).data, 0xA5);

    // Reply to parent with a detached ASCII string so both mailbox & adopt are exercised concurrently.
    let heap = &mut (*iso.cast::<Isolate>()).heap;
    let reply_str = string::from_ascii(heap, b"wave-ok", Birth::Normal);
    let mut handle = DetachedHandle(ptr::null_mut());
    assert_eq!(lithrt_detach_clone(iso, Value(reply_str as u64), &mut handle), STATUS_OK);
    assert_eq!(lithrt_worker_post_parent(iso, STATUS_OK, handle), STATUS_OK);
    // Run an idle Full GC inside the worker before exit to stress teardown + GC interaction.
    idle_full_gc(heap);
    STATUS_OK
}

static UNLINKED_WAVE_INITS: AtomicUsize = AtomicUsize::new(0);

unsafe extern "C" fn unlinked_wave_init(_iso: *mut lith_abi::Isolate, entry: u32) -> Status {
    assert_eq!(entry, 0);
    UNLINKED_WAVE_INITS.fetch_add(1, Ordering::SeqCst);
    STATUS_OK
}

#[test]
fn rt_e6_2_concurrent_worker_spawn_live_preincrement_and_teardown_waves() {
    let _exclusive = LIVE_GATE.write();
    WAVE_INITS.store(0, Ordering::SeqCst);
    UNLINKED_WAVE_INITS.store(0, Ordering::SeqCst);

    // Install idle hook so `OBSERVER` tracks `LIVE` and lets us sample `live_isolates()` via a main isolate.
    unsafe { lithrt_set_idle_hook(Some(probe_idle_hook), ptr::null()) };

    const WAVES: usize = 5;
    const WORKERS_PER_WAVE: usize = 8;
    let external_drops = Arc::new(AtomicUsize::new(0));

    let unlinked_vtable = unsafe {
        ProgramVtable::from_addresses(
            ptr::addr_of!(DST_INFO.0) as usize as u64,
            unlinked_wave_init as *const () as usize as u64,
            noop_checkpoint as *const () as usize as u64,
            noop_report as *const () as usize as u64,
        )
        .unwrap()
    };

    let mut expected_linked_ok = 0usize;
    let mut expected_unlinked_ok = 0usize;
    let mut expected_ext_drops = 0usize;

    for wave in 0..WAVES {
        let barrier = Arc::new(Barrier::new(WORKERS_PER_WAVE));
        let mut handles = Vec::with_capacity(WORKERS_PER_WAVE);
        for slot_i in 0..WORKERS_PER_WAVE {
            let mode = (wave + slot_i) % 4;
            match mode {
                0 | 1 => {
                    expected_linked_ok += 1;
                    expected_ext_drops += 1;
                }
                2 => expected_unlinked_ok += 1,
                _ => expected_ext_drops += 1, // linked invalid entry: must still drop ExternalBytes
            }
            let barrier = barrier.clone();
            let drops = external_drops.clone();
            handles.push(std::thread::spawn(move || unsafe {
                let mut payload_buf = [0xA5u8, wave as u8, slot_i as u8, 0x5A];
                barrier.wait();

                if mode == 2 {
                    // Direct Rust `Worker::start_with_program` + `join()` race.
                    let worker = Worker::start_with_program(unlinked_vtable, 0, Vec::new(), None)
                        .expect("unlinked worker start");
                    let worker_ref = worker.reference.clone();
                    worker.join().expect("worker join");
                    assert!(!worker_ref.alive.load(Ordering::Acquire));
                    // Also verify direct invalid entry rolls back LIVE cleanly.
                    assert!(Worker::start_with_program(unlinked_vtable, 99, Vec::new(), None).is_err());
                    return;
                }

                let session = Session::new(0, Vec::new()).unwrap();
                let iso = current().cast::<lith_abi::Isolate>();
                let parent = session.reference();
                let handle = make_external_detached(&drops, &mut payload_buf).into_handle();
                let port = PortId(100 + slot_i as u64);

                if mode == 3 {
                    // Invalid entry via `lithrt_worker_start_program`: must fail cleanly, roll back LIVE, and drop data.
                    let mut wref: *mut IsolateReference = ptr::null_mut();
                    let st = lithrt_worker_start_program(
                        iso,
                        ptr::addr_of!(DST_INFO.0) as usize as u64,
                        wave_worker_init as *const () as usize as u64,
                        noop_checkpoint as *const () as usize as u64,
                        noop_report as *const () as usize as u64,
                        99,
                        port,
                        handle,
                        &mut wref,
                    );
                    assert_eq!(st, STATUS_INVALID_ARGUMENT, "invalid entry must fail cleanly");
                    assert!(wref.is_null());
                    drop(session);
                    return;
                }

                let mut wref: *mut IsolateReference = ptr::null_mut();
                let st = lithrt_worker_start_program(
                    iso,
                    ptr::addr_of!(DST_INFO.0) as usize as u64,
                    wave_worker_init as *const () as usize as u64,
                    noop_checkpoint as *const () as usize as u64,
                    noop_report as *const () as usize as u64,
                    0,
                    port,
                    handle,
                    &mut wref,
                );
                assert_eq!(st, STATUS_OK);
                assert!(!wref.is_null());

                let mut saw_reply = false;
                let mut saw_closed = false;
                let deadline = Instant::now() + Duration::from_secs(5);
                while !saw_closed {
                    if let Some(msg) = parent.mailbox.pop() {
                        assert_eq!(msg.port(), port);
                        if msg.status() == STATUS_CLOSED {
                            saw_closed = true;
                        } else {
                            assert_eq!(msg.status(), STATUS_OK);
                            saw_reply = true;
                        }
                        drop(msg);
                    } else {
                        assert!(Instant::now() < deadline, "timed out waiting for wave worker");
                        std::thread::yield_now();
                    }
                }
                assert!(saw_reply, "expected worker reply");
                lithrt_isolate_reference_release(wref);
                drop(session);
            }));
        }
        for h in handles {
            h.join().unwrap();
        }
    }

    assert_eq!(WAVE_INITS.load(Ordering::SeqCst), expected_linked_ok);
    assert_eq!(UNLINKED_WAVE_INITS.load(Ordering::SeqCst), expected_unlinked_ok);
    assert_eq!(
        external_drops.load(Ordering::SeqCst),
        expected_ext_drops,
        "every workerData ExternalBytes (both succeeded and failed spawns) must drop exactly once"
    );

    // Run a main isolate idle cycle and verify LIVE == 1 (only this main isolate — zero leaked LIVE count!).
    OBSERVED_LIVE.store(u32::MAX, Ordering::SeqCst);
    let exit_code = lith_runtime::entry::main(Vec::new(), |_| {});
    assert_eq!(exit_code, 0);
    assert_eq!(
        OBSERVED_LIVE.load(Ordering::SeqCst),
        1,
        "after all worker waves join, main isolate must observe live_isolates() == 1 (no LIVE leak or underflow)"
    );
    unsafe { lithrt_set_idle_hook(None, ptr::null()) };
}

// ---------------------------------------------------------------------------
// Test 2: image_slots Worker spawn guard + Worker image_register guard
// ---------------------------------------------------------------------------
static WORKER_IMAGE_REG_RESULT: AtomicU32 = AtomicU32::new(0);
static FOREIGN_AFTER_PATCH_CALLED: AtomicUsize = AtomicUsize::new(0);

unsafe extern "C" fn foreign_after_patch_init(iso: *mut lith_abi::Isolate, entry: u32) -> Status {
    assert_eq!(entry, 0);
    // Worker isolate must NOT be allowed to register image_slots (returns u32::MAX).
    let res = lithrt_image_register(iso, TypeId(DST_GLOBALS));
    WORKER_IMAGE_REG_RESULT.store(res, Ordering::SeqCst);
    FOREIGN_AFTER_PATCH_CALLED.fetch_add(1, Ordering::SeqCst);
    STATUS_OK
}

#[test]
fn d63_4_image_slots_worker_spawn_guard_and_zero_leak() {
    let _shared = LIVE_GATE.read();
    WORKER_IMAGE_REG_RESULT.store(0, Ordering::SeqCst);
    FOREIGN_AFTER_PATCH_CALLED.store(0, Ordering::SeqCst);

    std::thread::spawn(|| unsafe {
        let session = Session::new(0, Vec::new()).unwrap();
        let iso = current().cast::<lith_abi::Isolate>();
        let parent_ref = session.reference();

        // 1. Pre-patch same-program Worker succeeds.
        let mut wref: *mut IsolateReference = ptr::null_mut();
        assert_eq!(
            lithrt_worker_start(iso, 0, PortId(201), DetachedHandle(ptr::null_mut()), &mut wref),
            STATUS_OK
        );
        assert!(!wref.is_null());
        wait_for_port_close(&parent_ref, PortId(201));
        lithrt_isolate_reference_release(wref);

        // 2. Register two hot-patch image global segments (`image_slots.len()` -> 3).
        assert_eq!(lithrt_image_register(iso, TypeId(21)), 1);
        assert_eq!(lithrt_image_register(iso, TypeId(21)), 2);

        // 3. Same-program `lithrt_worker_start` must be rejected with STATUS_INVALID_ARGUMENT and zero leaks.
        let drops = AtomicUsize::new(0);
        let mut backing = [1u8, 2, 3, 4, 5, 6, 7, 8];
        for i in 0..4u64 {
            let handle = if i == 0 {
                DetachedHandle(ptr::null_mut())
            } else {
                make_external_detached(&drops, &mut backing).into_handle()
            };
            let sentinel = (0xbeef_0000usize + i as usize) as *mut IsolateReference;
            let mut out = sentinel;
            let st = lithrt_worker_start(iso, 0, PortId(210 + i), handle, &mut out);
            assert_eq!(st, STATUS_INVALID_ARGUMENT, "must refuse same-program Worker after image_register");
            assert_eq!(out, sentinel, "out must remain untouched on refusal");
        }
        assert_eq!(drops.load(Ordering::SeqCst), 3, "every refused ExternalBytes workerData must drop exactly once");

        // 4. Separate closed-world ProgramVtable (`lithrt_worker_start_program`) does NOT share parent's image_slots
        //    and must still succeed cleanly, while refusing `lithrt_image_register` on the Worker itself.
        let mut foreign_ref: *mut IsolateReference = ptr::null_mut();
        let st = lithrt_worker_start_program(
            iso,
            ptr::addr_of!(DST_INFO.0) as usize as u64,
            foreign_after_patch_init as *const () as usize as u64,
            noop_checkpoint as *const () as usize as u64,
            noop_report as *const () as usize as u64,
            0,
            PortId(220),
            DetachedHandle(ptr::null_mut()),
            &mut foreign_ref,
        );
        assert_eq!(st, STATUS_OK);
        assert!(!foreign_ref.is_null());
        wait_for_port_close(&parent_ref, PortId(220));
        lithrt_isolate_reference_release(foreign_ref);
        assert_eq!(FOREIGN_AFTER_PATCH_CALLED.load(Ordering::SeqCst), 1);
        assert_eq!(WORKER_IMAGE_REG_RESULT.load(Ordering::SeqCst), u32::MAX);

        drop(session);
    })
    .join()
    .unwrap();
}

fn wait_for_port_close(parent: &Arc<Reference>, port: PortId) {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(msg) = parent.mailbox.pop() {
            if msg.port() == port && msg.status() == STATUS_CLOSED {
                return;
            }
        }
        assert!(Instant::now() < deadline, "timed out waiting for worker exit on port {}", port.0);
        std::thread::yield_now();
    }
}

// ---------------------------------------------------------------------------
// Test 3: Cross-ProgramInfo adopt_foreign under heavy GC/DRC churn
// ---------------------------------------------------------------------------
/// `object[key]` exactly as compiled TS reads it (`lithrt_object_get_property` -> `object::ext::get_property`), so a
/// transcoded bare `TYPE_RECORD` is read through the same entry the program uses, not straight from its table.
unsafe fn prop<T>(iso: *mut lith_abi::Isolate, object: *mut T, key: ObjectPtr<StringHeader>) -> Value {
    let heap = &(*iso.cast::<Isolate>()).heap;
    let v = ext::get_property(iso, heap, Value(object as u64), key);
    assert_ne!(v, VAL_UNDEFINED, "property missing through object::ext::get_property");
    v
}

unsafe fn set_slot_val(obj: *mut ObjectHeader, idx: usize, val: Value) {
    obj.add(1).cast::<Slot>().add(idx).write(Slot { value: val });
    count::retain(val);
}

unsafe fn build_complex_src_graph(
    heap: &mut Heap,
    round: usize,
    ext_drops: &AtomicUsize,
    ext_backing: &mut [u8],
) -> (*mut ObjectHeader, *mut u8, Option<ObjectPtr<BytesObject>>) {
    // 1. SharedArrayBuffer + Uint8Array (with cyclic ext["self"] = u8)
    let sab_bytes = shared::new_shared(heap, 32, Birth::Normal);
    *(*sab_bytes).data = (round & 0xff) as u8;
    *(*sab_bytes).data.add(1) = 0xCC;
    let orig_sab_ptr = (*sab_bytes).data;

    let sab_state = slot::new(heap, TypeId(SRC_BUFFER_STATE), Birth::Normal);
    set_slot_val(sab_state, 1, Value(sab_bytes as u64));
    let sab = slot::new(heap, TypeId(SRC_SAB), Birth::Normal);
    set_slot_val(sab, 1, Value(sab_state as u64));

    let ta_state = slot::new(heap, TypeId(SRC_TA_STATE), Birth::Normal);
    set_slot_val(ta_state, 1, Value(sab_bytes as u64));
    set_slot_val(ta_state, 2, Value(sab as u64));
    ta_state.add(1).cast::<Slot>().add(3).write(Slot { number: 4.0 });
    ta_state.add(1).cast::<Slot>().add(4).write(Slot { number: 16.0 });
    ta_state.add(1).cast::<Slot>().add(5).write(Slot { int32: 1 });

    let u8_arr = slot::new(heap, TypeId(SRC_U8), Birth::Normal);
    set_slot_val(u8_arr, 1, Value(sab_bytes as u64));
    set_slot_val(u8_arr, 2, Value(ta_state as u64));
    u8_arr.add(1).cast::<Slot>().add(3).write(Slot { int32: 4 });
    u8_arr.add(1).cast::<Slot>().add(4).write(Slot { int32: 16 });
    // Cyclic ext table on branded Uint8Array: u8.ext["self"] = u8
    let u8_ext = table::new(heap, TYPE_RECORD, Birth::Normal);
    assert_eq!(table::set(heap, u8_ext, K_SELF.0.ptr().value(), Value(u8_arr as u64)), STATUS_OK);
    set_slot_val(u8_arr, OBJECT_EXT_SLOT as usize, Value(u8_ext as u64));

    // 2. ArrayBuffer (alternating transferred ExternalBytes vs copied InlineBytes)
    //    + DataView (Int32->Float64 & Boolean->Value bridge)
    let (ab_bytes, transfer_ab) = if round.is_multiple_of(2) {
        let b = make_external_bytes(heap, ext_drops, ext_backing);
        (b, Some(ObjectPtr::from_header(b.cast())))
    } else {
        (make_inline_bytes(heap, &[11, 22, 33, 44]), None)
    };
    let ab_state = slot::new(heap, TypeId(SRC_BUFFER_STATE), Birth::Normal);
    set_slot_val(ab_state, 1, Value(ab_bytes as u64));
    let ab = slot::new(heap, TypeId(SRC_AB), Birth::Normal);
    set_slot_val(ab, 1, Value(ab_state as u64));

    let view_state = slot::new(heap, TypeId(SRC_VIEW_STATE), Birth::Normal);
    set_slot_val(view_state, 1, Value(ab as u64));
    view_state.add(1).cast::<Slot>().add(2).write(Slot { int32: 2 });
    view_state.add(1).cast::<Slot>().add(3).write(Slot { boolean: 1 });
    let dv = slot::new(heap, TypeId(SRC_DV), Birth::Normal);
    set_slot_val(dv, 1, Value(view_state as u64));

    // 3. Large out-of-line ValueArray (64 > ARRAY_INLINE_MAX) + large NumberArray (64)
    let val_arr = count::allocate_array(heap, TYPE_VALUE_ARRAY, 64, Birth::Normal);
    let num_arr = count::allocate_array(heap, TYPE_NUMBER_ARRAY, 64, Birth::Normal);
    let num_obj = &mut *num_arr.cast::<ArrayObject<f64>>();
    for i in 0..64 {
        *num_obj.data.add(i) = (round * 100 + i) as f64;
    }

    // 4. Strings: ASCII, UTF-16, UTF-8 (with materialized utf16 cache!), static ASCII, and large unaligned (> 16 KiB)
    let s_ascii = string::from_ascii(heap, b"hello-ascii-world", Birth::Normal);
    let utf16_units: [u16; 6] = [0x4E2D, 0x6587, 0xD83D, 0xDE80, 0x0021, 0x03B1];
    let s_utf16 = string::from_utf16(heap, &utf16_units, Birth::Normal);
    let utf8_text = "héllo-🌍-世界-utf8";
    let s_utf8 = string::from_utf8(heap, utf8_text.as_bytes(), Birth::Normal);
    // Force UTF-8 string to materialize its cached utf16 pointer on the source heap!
    assert!(!string::flat(heap, s_utf8).is_null());

    // Large unaligned strings (> 16 KiB, odd byte lengths) to stress adopt_foreign copy_leaf DST alignment!
    let large_ascii_buf = vec![b'A'; 17_003];
    let s_large_ascii = string::from_ascii(heap, &large_ascii_buf, Birth::Normal);
    let mut large_utf8_buf = std::string::String::with_capacity(17_100);
    large_utf8_buf.push('λ');
    while large_utf8_buf.len() < 17_005 {
        large_utf8_buf.push('x');
    }
    let s_large_utf8 = string::from_utf8(heap, large_utf8_buf.as_bytes(), Birth::Normal);
    let mut large_utf16_buf = vec![0x0042u16; 8_503];
    large_utf16_buf[0] = 0x4E2D;
    let s_large_utf16 = string::from_utf16(heap, &large_utf16_buf, Birth::Normal);

    let strs = count::allocate_array(heap, TYPE_VALUE_ARRAY, 7, Birth::Normal);
    let str_items = [
        Value(s_ascii as u64),
        Value(s_utf16 as u64),
        Value(s_utf8 as u64),
        K_TAG.0.ptr().value(), // static ASCII
        Value(s_large_ascii as u64),
        Value(s_large_utf8 as u64),
        Value(s_large_utf16 as u64),
    ];
    let strs_obj = &mut *strs.cast::<ArrayObject<Value>>();
    for (i, &v) in str_items.iter().enumerate() {
        strs_obj.data.add(i).write(v);
        count::retain(v);
    }

    // 5. 3-node cycle across Anon -> ValueArray -> Map -> Anon, plus dynamic ext & VAL_HOLE deleted slot
    let node_a = slot::new(heap, TypeId(SRC_ANON_NODE), Birth::Normal);
    let node_b = slot::new(heap, TypeId(SRC_ANON_NODE), Birth::Normal);
    node_a.add(1).cast::<Slot>().add(4).write(Slot { boolean: 1 });
    node_a.add(1).cast::<Slot>().add(5).write(Slot { int32: round as i32 });
    node_a.add(1).cast::<Slot>().add(6).write(Slot { value: VAL_HOLE }); // deleted slot must be skipped
    set_slot_val(node_a, 1, Value(node_a as u64)); // self-cycle
    set_slot_val(node_a, 2, Value(node_b as u64));
    set_slot_val(node_a, 3, Value(s_utf8 as u64));
    // Dynamic ext key on node_a
    let node_a_ext = table::new(heap, TYPE_RECORD, Birth::Normal);
    assert_eq!(table::set(heap, node_a_ext, K_DYN.0.ptr().value(), Value::number(123.5)), STATUS_OK);
    set_slot_val(node_a, OBJECT_EXT_SLOT as usize, Value(node_a_ext as u64));

    node_b.add(1).cast::<Slot>().add(4).write(Slot { boolean: 0 });
    node_b.add(1).cast::<Slot>().add(5).write(Slot { int32: -7 });
    node_b.add(1).cast::<Slot>().add(6).write(Slot { value: VAL_HOLE });
    set_slot_val(node_b, 1, Value(node_b as u64));
    set_slot_val(node_b, 3, Value(s_ascii as u64));

    // Map with tombstones + object key cycle + diamond DAG refs
    let map_tbl = table::new(heap, TYPE_MAP, Birth::Normal);
    assert_eq!(table::set(heap, map_tbl, Value::number(1.0), Value(node_a as u64)), STATUS_OK);
    assert_eq!(table::set(heap, map_tbl, Value::number(2.0), Value(sab as u64)), STATUS_OK);
    assert!(table::delete(heap, map_tbl, Value::number(1.0))); // tombstone
    assert_eq!(table::set(heap, map_tbl, Value(node_b as u64), Value(node_a as u64)), STATUS_OK);
    assert_eq!(table::set(heap, map_tbl, Value(s_utf8 as u64), Value(u8_arr as u64)), STATUS_OK);
    let map_obj = slot::new(heap, TypeId(SRC_MAP), Birth::Normal);
    set_slot_val(map_obj, 1, Value(map_tbl as u64));

    let set_tbl = table::new(heap, TYPE_SET, Birth::Normal);
    assert_eq!(table::set(heap, set_tbl, Value(s_utf16 as u64), VAL_UNDEFINED), STATUS_OK);
    assert_eq!(table::set(heap, set_tbl, Value(node_a as u64), VAL_UNDEFINED), STATUS_OK);
    let set_obj = slot::new(heap, TypeId(SRC_SET), Birth::Normal);
    set_slot_val(set_obj, 1, Value(set_tbl as u64));

    // Close the 3-node cycle: node_b.next = val_arr, val_arr[0] = map_obj, val_arr[1] = node_a, val_arr[2..64] = diamond refs
    set_slot_val(node_b, 2, Value(val_arr as u64));
    let val_obj = &mut *val_arr.cast::<ArrayObject<Value>>();
    for i in 0..64 {
        let elem = match i % 4 {
            0 => Value(map_obj as u64),
            1 => Value(node_a as u64),
            2 => Value(sab as u64),
            _ => Value(u8_arr as u64),
        };
        val_obj.data.add(i).write(elem);
        count::retain(elem);
    }

    // 6. Deep nested chain of anonymous objects (depth 512) to prove iterative Transcoder never overflows stack.
    let mut deep = Value::number(42.0);
    for d in 0..512 {
        let link = slot::new(heap, TypeId(SRC_ANON_NODE), Birth::Normal);
        set_slot_val(link, 2, deep);
        link.add(1).cast::<Slot>().add(5).write(Slot { int32: d });
        link.add(1).cast::<Slot>().add(6).write(Slot { value: VAL_HOLE });
        deep = Value(link as u64);
    }

    // 7. Root anonymous envelope referencing everything + itself (root cycle!)
    let root = slot::new(heap, TypeId(SRC_ANON_ROOT), Birth::Normal);
    set_slot_val(root, 1, Value(sab as u64));
    set_slot_val(root, 2, Value(u8_arr as u64));
    set_slot_val(root, 3, Value(ab as u64));
    set_slot_val(root, 4, Value(dv as u64));
    set_slot_val(root, 5, Value(map_obj as u64));
    set_slot_val(root, 6, Value(set_obj as u64));
    set_slot_val(root, 7, Value(val_arr as u64));
    set_slot_val(root, 8, Value(num_arr as u64));
    set_slot_val(root, 9, Value(strs as u64));
    set_slot_val(root, 10, deep);
    set_slot_val(root, 11, Value(root as u64)); // root self-cycle
    root.add(1).cast::<Slot>().add(12).write(Slot { number: round as f64 });

    (root, orig_sab_ptr, transfer_ab)
}

#[test]
fn adopt_foreign_complex_graphs_under_gc_drc_churn() {
    let _shared = LIVE_GATE.read();
    unsafe {
        let mut src_iso = Isolate::new(&SRC_INFO.0, 0).unwrap();
        let mut dst_iso = Isolate::new(&DST_INFO.0, 0).unwrap();

        let src_base_bytes = src_iso.heap.allocator.live_bytes;
        let dst_base_bytes = dst_iso.heap.allocator.live_bytes;

        // Verify all non-cloneable std brands fail cleanly with DataCloneError and zero ExternalBytes leak.
        for rejected_tid in [SRC_PROMISE, SRC_WEAKMAP, SRC_WEAKREF, SRC_FINREG, SRC_WEAKSET] {
            let rej = slot::new(&mut src_iso.heap, TypeId(rejected_tid), Birth::Normal);
            assert!(matches!(clone_value(&mut src_iso.heap, Value(rej as u64), &[]), Err(Error::DataClone)));
        }
        idle_full_gc(&mut src_iso.heap);
        idle_full_gc(&mut dst_iso.heap);
        assert_eq!(src_iso.heap.allocator.live_bytes, src_base_bytes);
        assert_eq!(dst_iso.heap.allocator.live_bytes, dst_base_bytes);

        let ext_drops = AtomicUsize::new(0);
        let mut ext_backing = [0x10u8, 0x20, 0x30, 0x40];
        let mut expected_ext_drops = 0usize;

        const ROUNDS: usize = 16;
        for round in 0..ROUNDS {
            // Allocate throwaway cyclic garbage on source before building the live graph.
            for _ in 0..8 {
                let g1 = slot::new(&mut src_iso.heap, TypeId(SRC_ANON_NODE), Birth::Normal);
                let g2 = slot::new(&mut src_iso.heap, TypeId(SRC_ANON_NODE), Birth::Normal);
                set_slot_val(g1, 2, Value(g2 as u64));
                set_slot_val(g2, 2, Value(g1 as u64));
            }

            let (root, orig_sab_ptr, transfer_ab) =
                build_complex_src_graph(&mut src_iso.heap, round, &ext_drops, &mut ext_backing);
            // Pin root in src globals[0], run Full GC before cloning!
            let src_g0 = src_iso.globals.0.add(1).cast::<Value>();
            src_g0.write(Value(root as u64));
            count::retain(Value(root as u64));
            idle_full_gc(&mut src_iso.heap);

            // Clone (transferring AB ExternalBytes on even rounds to exercise zero-copy move in adopt_foreign!).
            let transfer_list: Vec<ObjectPtr<BytesObject>> = transfer_ab.into_iter().collect();
            let detached = clone_value(&mut src_iso.heap, Value(root as u64), &transfer_list).unwrap();

            // Release root on source and run Full GC on source -> source returns to exact baseline!
            let old_src = src_g0.replace(VAL_UNDEFINED);
            count::release(&mut src_iso.heap, old_src);
            idle_full_gc(&mut src_iso.heap);
            assert_eq!(
                src_iso.heap.allocator.live_bytes, src_base_bytes,
                "round {round}: source heap leaked objects after Full GC"
            );
            // If ExternalBytes was transferred, source drop must NOT have finalized it yet!
            assert_eq!(
                ext_drops.load(Ordering::SeqCst),
                expected_ext_drops,
                "round {round}: transferred ExternalBytes finalized prematurely on source"
            );
            if round % 2 == 0 {
                expected_ext_drops += 1;
            }

            // Adopt into heterogeneous destination isolate!
            let adopted = adopt(&mut dst_iso.heap, detached).unwrap();
            let dst_raw = (&mut *dst_iso as *mut Isolate).cast::<lith_abi::Isolate>();
            assert!(adopted.is_heap_ref());
            // Pin adopted root in dst globals[0], run Full GC while live!
            let dst_g0 = dst_iso.globals.0.add(1).cast::<Value>();
            dst_g0.write(adopted);
            count::retain(adopted);
            idle_full_gc(&mut dst_iso.heap);

            // Validate every adopted object AFTER GC (catches any dangling pointer or premature free!).
            let rec = adopted.0 as *mut TableObject;
            assert_eq!((*rec).header.type_id(), TYPE_RECORD);
            assert_eq!(prop(dst_raw, rec, K_SELF.0.ptr()), adopted, "root self-cycle preserved");
            assert_eq!(prop(dst_raw, rec, K_WORKER_ID.0.ptr()), Value::number(round as f64));

            // SAB zero-copy check (source isolate already GC'd its handle; Arc<SharedBlock> keeps it alive!)
            let dst_sab = prop(dst_raw, rec, K_SAB.0.ptr()).0 as *mut ObjectHeader;
            assert_eq!((*dst_sab).type_id(), TypeId(DST_SAB));
            let dst_sab_state = (*dst_sab.add(1).cast::<Slot>().add(1)).value.0 as *mut ObjectHeader;
            assert_eq!((*dst_sab_state).type_id(), TypeId(DST_BUFFER_STATE));
            let dst_sab_bytes = (*dst_sab_state.add(1).cast::<Slot>().add(1)).value.0 as *mut BytesObject;
            assert_eq!((*dst_sab_bytes).data, orig_sab_ptr, "zero-copy SAB pointer preserved");
            assert_eq!(*(*dst_sab_bytes).data, (round & 0xff) as u8);
            assert_eq!(*(*dst_sab_bytes).data.add(1), 0xCC);

            // Uint8Array + cyclic ext + Float64->Value / Float64->Int32 / Int32->Value slot bridges
            let dst_u8 = prop(dst_raw, rec, K_U8.0.ptr()).0 as *mut ObjectHeader;
            assert_eq!((*dst_u8).type_id(), TypeId(DST_U8));
            assert_eq!(prop(dst_raw, dst_u8, K_SELF.0.ptr()), Value(dst_u8 as u64), "cyclic ext on branded Uint8Array");
            let dst_tas = (*dst_u8.add(1).cast::<Slot>().add(2)).value.0 as *mut ObjectHeader;
            assert_eq!((*dst_tas).type_id(), TypeId(DST_TA_STATE));
            assert_eq!((*dst_tas.add(1).cast::<Slot>().add(2)).value, Value(dst_sab as u64), "DAG identity for SAB");
            assert_eq!((*dst_tas.add(1).cast::<Slot>().add(3)).value, Value::number(4.0));
            assert_eq!((*dst_tas.add(1).cast::<Slot>().add(4)).int32, 16);
            assert_eq!((*dst_tas.add(1).cast::<Slot>().add(5)).value, Value::number(1.0));

            // ArrayBuffer check: zero-copy moved ExternalBytes on even rounds, copied inline bytes on odd rounds.
            let dst_ab = prop(dst_raw, rec, K_AB.0.ptr()).0 as *mut ObjectHeader;
            assert_eq!((*dst_ab).type_id(), TypeId(DST_AB));
            let dst_ab_state = (*dst_ab.add(1).cast::<Slot>().add(1)).value.0 as *mut ObjectHeader;
            assert_eq!((*dst_ab_state).type_id(), TypeId(DST_BUFFER_STATE));
            let dst_ab_bytes = (*dst_ab_state.add(1).cast::<Slot>().add(1)).value.0 as *mut BytesObject;
            if round % 2 == 0 {
                assert_eq!((*dst_ab_bytes).data, ext_backing.as_mut_ptr(), "zero-copy ExternalBytes move across adopt_foreign");
                assert_eq!((*dst_ab_bytes).length, ext_backing.len());
            } else {
                assert_eq!(core::slice::from_raw_parts((*dst_ab_bytes).data, (*dst_ab_bytes).length), &[11, 22, 33, 44]);
            }

            // DataView (Int32->Float64 and Boolean->Value bridges)
            let dst_dv = prop(dst_raw, rec, K_DV.0.ptr()).0 as *mut ObjectHeader;
            assert_eq!((*dst_dv).type_id(), TypeId(DST_DV));
            let dst_vs = (*dst_dv.add(1).cast::<Slot>().add(1)).value.0 as *mut ObjectHeader;
            assert_eq!((*dst_vs).type_id(), TypeId(DST_VIEW_STATE));
            assert_eq!((*dst_vs.add(1).cast::<Slot>().add(2)).number, 2.0);
            assert_eq!((*dst_vs.add(1).cast::<Slot>().add(3)).value, VAL_TRUE);

            // Large ValueArray + NumberArray + 3-node cycle + dynamic ext + skipped VAL_HOLE
            let dst_arr = prop(dst_raw, rec, K_ARR.0.ptr()).0 as *mut ArrayObject<Value>;
            assert_eq!((*dst_arr).length, 64);
            let dst_map = prop(dst_raw, rec, K_MAP.0.ptr()).0 as *mut ObjectHeader;
            assert_eq!((*dst_map).type_id(), TypeId(DST_MAP));
            assert_eq!(*(*dst_arr).data, Value(dst_map as u64));
            assert_eq!(*(*dst_arr).data.add(2), Value(dst_sab as u64));
            assert_eq!(*(*dst_arr).data.add(3), Value(dst_u8 as u64));
            let dst_node_a = (*(*dst_arr).data.add(1)).0 as *mut TableObject;
            assert_eq!((*dst_node_a).header.type_id(), TYPE_RECORD);
            assert_eq!(prop(dst_raw, dst_node_a, K_SELF.0.ptr()), Value(dst_node_a as u64));
            assert_eq!(prop(dst_raw, dst_node_a, K_FLAG.0.ptr()), VAL_TRUE);
            assert_eq!(prop(dst_raw, dst_node_a, K_COUNT.0.ptr()), Value::number(round as f64));
            assert_eq!(prop(dst_raw, dst_node_a, K_DYN.0.ptr()), Value::number(123.5));
            assert!(!ext::has_property(&dst_iso.heap, Value(dst_node_a as u64), K_HOLE.0.ptr()), "VAL_HOLE slot must be omitted");

            let dst_nums = prop(dst_raw, rec, K_NUMS.0.ptr()).0 as *mut ArrayObject<f64>;
            assert_eq!((*dst_nums).length, 64);
            assert_eq!(*(*dst_nums).data.add(63), (round * 100 + 63) as f64);

            // Strings (including UTF-8 cache reset + large unaligned strings via string::variant!)
            let dst_strs = prop(dst_raw, rec, K_STRS.0.ptr()).0 as *mut ArrayObject<Value>;
            assert_eq!((*dst_strs).length, 7);
            for i in 0..7 {
                let s = (*(*dst_strs).data.add(i)).0 as *mut StringHeader;
                assert_eq!((*s).header.type_and_flags & HF_STATIC, 0, "string {i} must not carry HF_STATIC");
                assert!(string::variant(&*s).is_some(), "string {i} DST variant must be valid");
            }
            let dst_utf8 = (*(*dst_strs).data.add(2)).0 as *mut Utf8String<[u8; 0]>;
            assert!(
                (*dst_utf8).utf16.0.is_null(),
                "adopted UTF-8 string must reset stale cached utf16 pointer"
            );
            // Re-materialize utf16 cache on destination heap to prove full usability + GC safety!
            assert!(!string::flat(&mut dst_iso.heap, dst_utf8.cast()).is_null());
            let dst_large_ascii = (*(*dst_strs).data.add(4)).0 as *mut StringHeader;
            assert_eq!((*dst_large_ascii).length, 17_003);
            let dst_large_utf8 = (*(*dst_strs).data.add(5)).0 as *mut Utf8String<[u8; 0]>;
            assert_eq!((*dst_large_utf8).byte_length, 17_005);
            let dst_large_utf16 = (*(*dst_strs).data.add(6)).0 as *mut StringHeader;
            assert_eq!((*dst_large_utf16).length, 8_503);

            // Deep chain walk (512 hops)
            let mut cur = prop(dst_raw, rec, K_DEEP.0.ptr());
            for expected_d in (0..512).rev() {
                let link = cur.0 as *mut TableObject;
                assert_eq!((*link).header.type_id(), TYPE_RECORD);
                assert_eq!(prop(dst_raw, link, K_COUNT.0.ptr()), Value::number(expected_d as f64));
                cur = prop(dst_raw, link, K_NEXT.0.ptr());
            }
            assert_eq!(cur, Value::number(42.0));

            // Release root on destination and run idle Full GC -> destination must return to EXACT baseline!
            let old_dst = dst_g0.replace(VAL_UNDEFINED);
            count::release(&mut dst_iso.heap, old_dst);
            idle_full_gc(&mut dst_iso.heap);
            assert_eq!(
                dst_iso.heap.allocator.live_bytes, dst_base_bytes,
                "round {round}: destination heap leaked objects/cycles after Full GC"
            );
            assert_eq!(
                ext_drops.load(Ordering::SeqCst),
                expected_ext_drops,
                "round {round}: ExternalBytes drop count mismatch"
            );
        }

        drop(src_iso);
        drop(dst_iso);
        assert_eq!(ext_drops.load(Ordering::SeqCst), expected_ext_drops);
    }
}

// ---------------------------------------------------------------------------
// Test 4: Concurrent multi-program Workers + adopt_foreign + GC stress
// ---------------------------------------------------------------------------
static MULTI_PROG_WORKERS_DONE: AtomicUsize = AtomicUsize::new(0);
static PARENT_REPLIES: AtomicUsize = AtomicUsize::new(0);
static PARENT_EXITS: AtomicUsize = AtomicUsize::new(0);
static PARENT_EXPECTED_SAB_PTR: AtomicUsize = AtomicUsize::new(0);

unsafe extern "C" fn parent_port_callback(
    iso: *mut lith_abi::Isolate,
    _closure: ObjectPtr<ClosureObject>,
    _this_val: Value,
    args: *const Value,
    argc: u32,
) -> Value {
    assert_eq!(argc, 2);
    let status = Status((*args).as_number() as u32);
    let payload = *args.add(1);
    if status == STATUS_CLOSED {
        PARENT_EXITS.fetch_add(1, Ordering::SeqCst);
    } else {
        assert_eq!(status, STATUS_OK);
        assert!(payload.is_heap_ref());
        let rec = payload.0 as *mut TableObject;
        assert_eq!((*rec).header.type_id(), TYPE_RECORD);
        assert_eq!(prop(iso, rec, K_SELF.0.ptr()), payload);
        let reply_sab = prop(iso, rec, K_NEXT.0.ptr()).0 as *mut ObjectHeader;
        assert_eq!((*reply_sab).type_id(), TypeId(SRC_SAB));
        let reply_state = (*reply_sab.add(1).cast::<Slot>().add(1)).value.0 as *mut ObjectHeader;
        let reply_bytes = (*reply_state.add(1).cast::<Slot>().add(1)).value.0 as *mut BytesObject;
        assert_eq!((*reply_bytes).data as usize, PARENT_EXPECTED_SAB_PTR.load(Ordering::SeqCst));
        PARENT_REPLIES.fetch_add(1, Ordering::SeqCst);
    }
    VAL_UNDEFINED
}

unsafe fn make_parent_closure(heap: &mut Heap) -> ObjectPtr<ClosureObject> {
    let p = count::allocate_slots(heap, TypeId(SRC_CLOSURE), 1, Birth::Normal);
    ptr::addr_of_mut!((*p.cast::<ClosureObject<[Slot; 0]>>()).code).write(parent_port_callback);
    ObjectPtr::from_header(p)
}

unsafe extern "C" fn stress_foreign_worker_init(iso: *mut lith_abi::Isolate, entry: u32) -> Status {
    assert_eq!(entry, 0);
    let isolate = &mut *iso.cast::<Isolate>();
    assert_eq!(isolate.heap.program(), ptr::addr_of!(DST_INFO.0));
    let base_bytes = isolate.heap.allocator.live_bytes;

    // 1. Adopt complex heterogeneous workerData (anon + SAB + Uint8Array + strings + cycle).
    let received = lithrt_worker_data(iso);
    assert!(received.is_heap_ref());
    let g0 = isolate.globals.0.add(1).cast::<Value>();
    g0.write(received);
    count::retain(received);

    // Run Full GC while adopted graph is live!
    idle_full_gc(&mut isolate.heap);

    let rec = received.0 as *mut TableObject;
    assert_eq!((*rec).header.type_id(), TYPE_RECORD);
    let worker_idx = prop(iso, rec, K_WORKER_ID.0.ptr()).as_number() as usize;
    let dst_sab = prop(iso, rec, K_SAB.0.ptr()).0 as *mut ObjectHeader;
    assert_eq!((*dst_sab).type_id(), TypeId(DST_SAB));
    let dst_sab_state = (*dst_sab.add(1).cast::<Slot>().add(1)).value.0 as *mut ObjectHeader;
    let dst_sab_bytes = (*dst_sab_state.add(1).cast::<Slot>().add(1)).value.0 as *mut BytesObject;
    assert_eq!((*dst_sab_bytes).header.type_id(), TYPE_BYTES);

    // Atomically write this worker's signature byte into its dedicated SAB slot!
    let slot_byte = (*dst_sab_bytes).data.add(worker_idx);
    *slot_byte = (0x50 + worker_idx) as u8;

    // Build a heterogeneous cyclic anon reply containing the SAB + UTF-8 string and send back to parent.
    let reply_node = slot::new(&mut isolate.heap, TypeId(DST_ANON_NODE), Birth::Normal);
    let tag = string::from_utf8(&mut isolate.heap, "worker-✓-reply".as_bytes(), Birth::Normal);
    set_slot_val(reply_node, 1, Value(reply_node as u64)); // self-cycle
    set_slot_val(reply_node, 2, Value(dst_sab as u64));
    set_slot_val(reply_node, 3, Value(tag as u64));
    reply_node.add(1).cast::<Slot>().add(4).write(Slot { boolean: 1 });
    reply_node.add(1).cast::<Slot>().add(5).write(Slot { int32: worker_idx as i32 });
    reply_node.add(1).cast::<Slot>().add(6).write(Slot { value: VAL_HOLE });

    let mut reply_handle = DetachedHandle(ptr::null_mut());
    assert_eq!(lithrt_detach_clone(iso, Value(reply_node as u64), &mut reply_handle), STATUS_OK);
    assert_eq!(lithrt_worker_post_parent(iso, STATUS_OK, reply_handle), STATUS_OK);

    // Release root & verify worker heap reclaims 100% of adopted graph + reply garbage!
    let old = g0.replace(VAL_UNDEFINED);
    count::release(&mut isolate.heap, old);
    idle_full_gc(&mut isolate.heap);
    assert_eq!(
        isolate.heap.allocator.live_bytes, base_bytes,
        "foreign worker {worker_idx} leaked objects after Full GC"
    );
    MULTI_PROG_WORKERS_DONE.fetch_add(1, Ordering::SeqCst);
    STATUS_OK
}

#[test]
fn concurrent_multi_program_workers_adopt_foreign_and_gc_stress() {
    let _shared = LIVE_GATE.read();
    MULTI_PROG_WORKERS_DONE.store(0, Ordering::SeqCst);

    std::thread::spawn(|| unsafe {
        let parent_vtable = ProgramVtable::from_addresses(
            ptr::addr_of!(SRC_INFO.0) as usize as u64,
            noop_init as *const () as usize as u64,
            noop_checkpoint as *const () as usize as u64,
            noop_report as *const () as usize as u64,
        )
        .unwrap();
        let mut session = Session::with_program(parent_vtable, 0, Vec::new()).unwrap();
        let iso = current().cast::<lith_abi::Isolate>();
        let parent_base_bytes = (*iso.cast::<Isolate>()).heap.allocator.live_bytes;

        const WORKERS: usize = 6;
        const WAVES: usize = 3;

        for wave in 0..WAVES {
            PARENT_REPLIES.store(0, Ordering::SeqCst);
            PARENT_EXITS.store(0, Ordering::SeqCst);
            let heap = &mut (*iso.cast::<Isolate>()).heap;
            // Create one shared SAB for the wave; each worker writes its own index byte concurrently!
            let sab_bytes = shared::new_shared(heap, 32, Birth::Normal);
            let orig_sab_ptr = (*sab_bytes).data;
            PARENT_EXPECTED_SAB_PTR.store(orig_sab_ptr as usize, Ordering::SeqCst);
            let sab_state = slot::new(heap, TypeId(SRC_BUFFER_STATE), Birth::Normal);
            set_slot_val(sab_state, 1, Value(sab_bytes as u64));
            let sab = slot::new(heap, TypeId(SRC_SAB), Birth::Normal);
            set_slot_val(sab, 1, Value(sab_state as u64));

            // Pin SAB in parent globals[0] for the duration of the wave.
            let g0 = (*iso.cast::<Isolate>()).globals.0.add(1).cast::<Value>();
            g0.write(Value(sab as u64));
            count::retain(Value(sab as u64));

            let mut refs = Vec::with_capacity(WORKERS);
            let mut ports = Vec::with_capacity(WORKERS);
            for idx in 0..WORKERS {
                let heap = &mut (*iso.cast::<Isolate>()).heap;
                let cb = make_parent_closure(heap);
                let port = lithrt_port_open(iso, cb, PORT_KEEP_ALIVE);
                assert_ne!(port.0, 0);
                ports.push(port);

                let root = slot::new(heap, TypeId(SRC_ANON_ROOT), Birth::Normal);
                set_slot_val(root, 1, Value(sab as u64));
                set_slot_val(root, 11, Value(root as u64)); // root cycle
                root.add(1).cast::<Slot>().add(12).write(Slot { number: idx as f64 });

                let mut data = DetachedHandle(ptr::null_mut());
                assert_eq!(lithrt_detach_clone(iso, Value(root as u64), &mut data), STATUS_OK);

                let mut wref: *mut IsolateReference = ptr::null_mut();
                let st = lithrt_worker_start_program(
                    iso,
                    ptr::addr_of!(DST_INFO.0) as usize as u64,
                    stress_foreign_worker_init as *const () as usize as u64,
                    noop_checkpoint as *const () as usize as u64,
                    noop_report as *const () as usize as u64,
                    0,
                    port,
                    data,
                    &mut wref,
                );
                assert_eq!(st, STATUS_OK);
                refs.push(wref);
            }

            // Drive Session::macrotask so replies travel through Envelope::adopt -> adopt_foreign -> lithrt_call!
            let deadline = Instant::now() + Duration::from_secs(5);
            while PARENT_EXITS.load(Ordering::SeqCst) < WORKERS {
                if let Some(st) = session.macrotask(0) {
                    assert_eq!(st, STATUS_OK);
                    // Churn parent GC mid-wave!
                    idle_full_gc(&mut (*iso.cast::<Isolate>()).heap);
                } else {
                    assert!(Instant::now() < deadline, "wave {wave}: timed out waiting for workers");
                    std::thread::yield_now();
                }
            }
            assert_eq!(PARENT_REPLIES.load(Ordering::SeqCst), WORKERS);
            for port in ports {
                lithrt_port_close(iso, port);
            }
            for idx in 0..WORKERS {
                assert_eq!(*orig_sab_ptr.add(idx), (0x50 + idx) as u8, "wave {wave}: SAB byte {idx} mismatch");
            }
            for wref in refs {
                lithrt_isolate_reference_release(wref);
            }
            let old = g0.replace(VAL_UNDEFINED);
            count::release(&mut (*iso.cast::<Isolate>()).heap, old);
            idle_full_gc(&mut (*iso.cast::<Isolate>()).heap);
            assert_eq!(
                (*iso.cast::<Isolate>()).heap.allocator.live_bytes,
                parent_base_bytes,
                "wave {wave}: parent heap leaked after Full GC"
            );
        }

        // Exercise Session::safepoint once cleanly before teardown.
        session.safepoint();
        drop(session);
        assert_eq!(MULTI_PROG_WORKERS_DONE.load(Ordering::SeqCst), WAVES * WORKERS);
    })
    .join()
    .unwrap();
}

thread_local! {
    static DYNAMIC_REPLY: core::cell::Cell<u32> = const { core::cell::Cell::new(0) };
    static DYNAMIC_FAILURE: core::cell::Cell<Option<Status>> = const { core::cell::Cell::new(None) };
}
static DYNAMIC_CLASS: SyncMeta<TypeInfo> = SyncMeta(TypeInfo {
    kind: ObjectKind::Object, name: K_TAG.0.ptr(), slot_kinds: KINDS_2V.as_ptr(),
    slot_count: 2, ..blank_type()
});

unsafe extern "C" fn dynamic_worker(iso: *mut lith_abi::Isolate, _: u32) -> Status {
    let data = lithrt_worker_data(iso);
    if data == VAL_NULL {
        // A worker-private shape must be read even after this worker is gone.
        let row = &SRC_TYPES.0[SRC_ANON_NODE as usize];
        let ty = lithrt_types_register(iso, b"y".as_ptr(), 1, row, 1);
        let object = slot::new(&mut (*current()).heap, ty, Birth::Normal);
        set_slot_val(object, 1, Value(object as u64));
        return post_dynamic_reply(iso, Value(object as u64));
    }
    if !data.is_heap_ref() || (*(data.0 as *const ObjectHeader)).type_id() != TypeId(39) {
        return STATUS_EXCEPTION;
    }
    let cb = count::allocate_slots(&mut (*current()).heap, TypeId(SRC_CLOSURE), 1, Birth::Normal);
    ptr::addr_of_mut!((*cb.cast::<ClosureObject<[Slot; 0]>>()).code).write(echo_dynamic);
    lithrt_port_bind(iso, MESSAGE_PORT, ObjectPtr::from_header(cb), PORT_KEEP_ALIVE)
}

unsafe extern "C" fn echo_dynamic(
    iso: *mut lith_abi::Isolate, _: ObjectPtr<ClosureObject>, _: Value, args: *const Value, _: u32,
) -> Value {
    lithrt_port_close(iso, MESSAGE_PORT);
    if Status((*args).as_number() as u32) != STATUS_OK || post_dynamic_reply(iso, *args.add(1)) != STATUS_OK {
        return VAL_EXCEPTION;
    }
    VAL_UNDEFINED
}

unsafe fn post_dynamic_reply(iso: *mut lith_abi::Isolate, data: Value) -> Status {
    let mut reply = DetachedHandle(ptr::null_mut());
    let status = lithrt_detach_clone(iso, data, &mut reply);
    if status != STATUS_OK { return status; }
    lithrt_worker_post_parent(iso, STATUS_OK, reply)
}

unsafe extern "C" fn dynamic_callback(
    _: *mut lith_abi::Isolate, _: ObjectPtr<ClosureObject>, _: Value, args: *const Value, _: u32,
) -> Value {
    let v = *args.add(1);
    if Status((*args).as_number() as u32) == STATUS_OK && v.is_heap_ref() {
        DYNAMIC_REPLY.set((*(v.0 as *const ObjectHeader)).type_id().0);
    } else if v == VAL_UNDEFINED {
        DYNAMIC_FAILURE.set(Some(Status((*args).as_number() as u32)));
    }
    VAL_UNDEFINED
}

#[test]
fn dynamic_worker_data_and_reply_retain_named_type_after_exit() { dynamic_roundtrip(true, false); }

#[test]
fn adopt_worker_private_shape_after_exit() { dynamic_roundtrip(false, false); }

#[test]
fn discard_worker_private_shape_after_exit() { dynamic_roundtrip(false, true); }

fn dynamic_roundtrip(shared: bool, discard: bool) {
    let _shared = LIVE_GATE.read();
    std::thread::spawn(move || unsafe {
        let program = ProgramVtable::from_addresses(
            ptr::addr_of!(SRC_INFO.0) as u64, dynamic_worker as *const () as usize as u64,
            noop_checkpoint as *const () as usize as u64, noop_report as *const () as usize as u64,
        ).unwrap();
        let mut session = Session::with_program(program, 0, Vec::new()).unwrap();
        let iso = current().cast::<lith_abi::Isolate>();
        let mut data = DetachedHandle(ptr::null_mut());
        let mut message = DetachedHandle(ptr::null_mut());
        if shared {
            let ty = lithrt_types_register(iso, b"x".as_ptr(), 1, &DYNAMIC_CLASS.0, 1);
            assert_eq!(ty, TypeId(39));
            let p = slot::new(&mut (*current()).heap, ty, Birth::Normal);
            assert_eq!(lithrt_detach_clone(iso, Value(p as u64), &mut data), STATUS_OK);
            assert_eq!(lithrt_detach_clone(iso, Value(p as u64), &mut message), STATUS_OK);
        }
        let cb = count::allocate_slots(&mut (*current()).heap, TypeId(SRC_CLOSURE), 1, Birth::Normal);
        ptr::addr_of_mut!((*cb.cast::<ClosureObject<[Slot; 0]>>()).code).write(dynamic_callback);
        let port = lithrt_port_open(iso, ObjectPtr::from_header(cb), PORT_KEEP_ALIVE);
        let mut child = ptr::null_mut();
        assert_eq!(lithrt_worker_start(iso, 0, port, data, &mut child), STATUS_OK);
        if shared { lithrt_worker_post(child, STATUS_OK, message); }
        let parent = session.reference();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut replies = Vec::new();
        loop {
            if let Some(msg) = parent.mailbox.pop() {
                if msg.status() == STATUS_CLOSED { break; }
                replies.push(msg);
            }
            assert!(Instant::now() < deadline);
            std::thread::yield_now();
        }
        lithrt_isolate_reference_release(child);
        assert_eq!(replies.len(), 1);
        let reply = replies.pop().unwrap();
        assert_eq!(reply.status(), STATUS_OK);
        if discard {
            drop(reply);
        } else {
            assert!(parent.post(reply));
            assert_eq!(session.macrotask(0), Some(STATUS_OK));
            assert_eq!(DYNAMIC_REPLY.get(), if shared { 39 } else { TYPE_RECORD.0 });
        }
        lithrt_port_close(iso, port);
    }).join().unwrap();
}


#[test]
fn foreign_named_message_reaches_its_listener_as_a_failure() { independent_registration(false); }

#[test]
fn same_unit_registered_on_both_threads_adopts_named_message() { independent_registration(true); }

fn independent_registration(same_unit: bool) {
    let _shared = LIVE_GATE.read();
    let program = unsafe { ProgramVtable::from_addresses(
        ptr::addr_of!(SRC_INFO.0) as u64, dynamic_worker as *const () as usize as u64,
        noop_checkpoint as *const () as usize as u64, noop_report as *const () as usize as u64,
    ).unwrap() };
    let mut session = Session::with_program(program, 0, Vec::new()).unwrap();
    unsafe {
        if same_unit {
            assert_eq!(lithrt_types_register(current().cast(), b"x".as_ptr(), 1, &DYNAMIC_CLASS.0, 1), TypeId(39));
        }
        let cb = count::allocate_slots(&mut (*current()).heap, TypeId(SRC_CLOSURE), 1, Birth::Normal);
        ptr::addr_of_mut!((*cb.cast::<ClosureObject<[Slot; 0]>>()).code).write(dynamic_callback);
        let port = lithrt_port_open(current().cast(), ObjectPtr::from_header(cb), PORT_ONCE);
        let receiver = session.reference();
        std::thread::spawn(move || {
            let _sender = Session::with_program(program, 0, Vec::new()).unwrap();
            let iso = current().cast();
            let ty = lithrt_types_register(iso, b"x".as_ptr(), 1, &DYNAMIC_CLASS.0, 1);
            let object = slot::new(&mut (*current()).heap, ty, Birth::Normal);
            let mut data = DetachedHandle(ptr::null_mut());
            assert_eq!(lithrt_detach_clone(iso, Value(object as u64), &mut data), STATUS_OK);
            assert!(receiver.post(lith_runtime::isolate::messaging::Envelope::take(Message {
                port, status: STATUS_OK, payload: Payload::Detached(data),
            })));
        }).join().unwrap();
        if same_unit {
            assert_eq!(session.macrotask(0), Some(STATUS_OK));
            assert_eq!(DYNAMIC_REPLY.get(), 39);
        } else {
            // postMessage: the listener hears of it as `messageerror`, and nothing is thrown.
            assert_eq!(session.macrotask(0), Some(STATUS_OK));
            assert!(DYNAMIC_FAILURE.get().is_some_and(|status| status != STATUS_OK));
        }
    }
}
