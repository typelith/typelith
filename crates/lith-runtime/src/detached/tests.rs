use crate::gc::trace::CompiledTrace;
use super::*;
use crate::{
    gc::{
        adopt::adopt,
        count::{self, Birth},
    },
    isolate::Isolate,
    test_support::Program,
};
use clone::clone_value;
use core::{
    mem, ptr,
    sync::atomic::{AtomicUsize, Ordering},
};

pub(super) unsafe fn cell(heap: &mut Heap, child: Value) -> *mut ObjectHeader {
    let p = count::allocate_slots(heap, TYPE_CAPTURED_VALUE, 1, Birth::NoZct);
    p.add(1).cast::<Value>().write(child);
    count::retain(child);
    p
}
unsafe fn edge(p: *mut ObjectHeader) -> Value {
    p.add(1).cast::<Value>().read()
}
pub(super) unsafe fn inline_bytes(heap: &mut Heap, data: &[u8]) -> *mut BytesObject {
    let p = heap
        .allocate(
            TYPE_BYTES,
            mem::size_of::<BytesObject>() + data.len(),
            Birth::NoZct,
        )
        .cast::<BytesObject>();
    (*p).source = BytesSource::Inline;
    (*p).data = p.add(1).cast();
    (*p).length = data.len();
    ptr::copy_nonoverlapping(data.as_ptr(), (*p).data, data.len());
    p
}
unsafe extern "C" fn release(owner: *mut core::ffi::c_void) {
    (*(owner as *const AtomicUsize)).fetch_add(1, Ordering::SeqCst);
}
unsafe fn external_bytes(
    heap: &mut Heap,
    counter: &AtomicUsize,
    data: &mut [u8],
) -> *mut BytesObject {
    let p = heap
        .allocate(TYPE_BYTES, mem::size_of::<BytesObject>(), Birth::NoZct)
        .cast::<BytesObject>();
    (*p).data = data.as_mut_ptr();
    (*p).length = data.len();
    (*p).source = BytesSource::External(ExternalBytes {
        data: data.as_mut_ptr(),
        length: data.len(),
        owner: ptr::from_ref(counter).cast_mut().cast(),
        release: Some(release),
    });
    p
}
#[test]
fn thread_build_adopt_same_pages_counts_and_cascade_free() {
    let detached = std::thread::spawn(|| unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let child = cell(&mut scope.heap, Value::number(42.0));
        let root = cell(&mut scope.heap, Value(child as u64));
        assert!(scope.heap.gc.zct.is_empty());
        assert_eq!((*child).ref_count, 1);
        scope.detach(Value(root as u64)).unwrap()
    })
    .join()
    .unwrap();
    unsafe {
        let root = detached.root;
        let pages = detached.page_count();
        let mut heap = Heap::new(Mode::Isolate, ptr::null());
        let value = adopt(&mut heap, detached).unwrap();
        assert_eq!(value, root);
        assert_eq!(heap.allocator.page_count(), pages);
        assert_eq!(heap.allocator.live_bytes, 32);
        assert_eq!(heap.gc.zct, [root.0 as *mut ObjectHeader]);
        let child = edge(root.0 as *mut ObjectHeader);
        assert_eq!(edge(child.0 as *mut ObjectHeader), Value::number(42.0));
        count::dispose(
            &mut heap,
            root.0 as *mut ObjectHeader,
            &CompiledTrace::EMPTY,
            &crate::gc::roots::RootSnapshot::default(),
        );
        assert_eq!(heap.allocator.live_bytes, 0);
        assert_eq!(heap.allocator.objects().count(), 0);
    }
}
#[test]
fn cyclic_clone_preserves_sharing_and_counts() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let a = count::allocate_array(&mut scope.heap, TYPE_VALUE_ARRAY, 2, Birth::NoZct);
        let b = cell(&mut scope.heap, Value(a as u64));
        let array = &mut *a.cast::<ArrayObject<Value>>();
        for i in 0..2 {
            array.data.add(i).write(Value(b as u64));
            count::retain(Value(b as u64));
        }
        let cloned = clone_value(&mut scope.heap, Value(a as u64), &[]).unwrap();
        let root = cloned.root.0 as *mut ObjectHeader;
        assert_ne!(root, a);
        let arr = &*root.cast::<ArrayObject<Value>>();
        let cb = *arr.data;
        assert_eq!(cb, *arr.data.add(1));
        assert_ne!(cb.0, b as u64);
        assert_eq!(edge(cb.0 as *mut ObjectHeader), cloned.root);
        assert_eq!((*root).ref_count, 1);
        assert_eq!((*(cb.0 as *mut ObjectHeader)).ref_count, 2);
    }
}
#[test]
fn large_array_clone_rebases_storage_and_survives_source_drop() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let a = count::allocate_array(&mut scope.heap, TYPE_VALUE_ARRAY, 5000, Birth::NoZct);
        let b = cell(&mut scope.heap, VAL_TRUE);
        let from = &mut *a.cast::<ArrayObject<Value>>();
        from.data.add(4999).write(Value(b as u64));
        count::retain(Value(b as u64));
        let detached = clone_value(&mut scope.heap, Value(a as u64), &[]).unwrap();
        let to = &*(detached.root.0 as *mut ArrayObject<Value>);
        assert_ne!(to.data, from.data);
        assert_ne!(to.storage.0, from.storage.0);
        assert_eq!(
            (*to.storage.0.cast::<crate::gc::trace::ArrayStorage>()).owner as u64,
            detached.root.0
        );
        drop(scope);
        assert_eq!(edge((*to.data.add(4999)).0 as *mut ObjectHeader), VAL_TRUE);
    }
}
#[test]
fn a_shortened_array_is_cloned_at_its_length() {
    unsafe {
        for ty in [TYPE_VALUE_ARRAY, TYPE_NUMBER_ARRAY] {
            let clone_of = |capacity: u32| {
                let mut scope = Scope::with_program(ptr::null());
                let a = count::allocate_array(&mut scope.heap, ty, capacity, Birth::NoZct);
                let from = &mut *a.cast::<ArrayObject<Value>>();
                from.data.write(Value::number(0.5));
                from.length = 1;
                clone_value(&mut scope.heap, Value(a as u64), &[]).unwrap()
            };
            let (fresh, shortened) = (clone_of(1), clone_of(100_000));
            assert_eq!(shortened.page_count(), fresh.page_count());
            let to = &*(shortened.root.0 as *mut ArrayObject<Value>);
            assert_eq!((to.length, *to.data), (1, Value::number(0.5)));
        }
    }
}
#[test]
fn an_array_with_an_undefined_suffix_keeps_its_length_and_extension() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let a = count::allocate_array_prefix(&mut scope.heap, TYPE_VALUE_ARRAY, 100_000, 1, Birth::NoZct);
        let shared = Value(cell(&mut scope.heap, VAL_TRUE) as u64);
        let from = &mut *a.cast::<ArrayObject<Value>>();
        from.data.write(shared);
        from.ext = shared;
        count::retain(shared);
        count::retain(shared);
        let detached = clone_value(&mut scope.heap, Value(a as u64), &[]).unwrap();
        let to = &*(detached.root.0 as *mut ArrayObject<Value>);
        assert_eq!((to.length, to.capacity), (100_000, from.capacity));
        assert_eq!(to.ext, *to.data);
        assert_ne!(to.ext, shared);
        assert_eq!((*(to.ext.0 as *mut ObjectHeader)).ref_count, 2);
        for i in 1..to.capacity as usize { assert_eq!(*to.data.add(i), VAL_UNDEFINED); }
    }
}
#[test]
fn class_type_and_scalar_slots_survive_clone() {
    let program = Program::with_object_fields();
    unsafe {
        let mut scope = Scope::with_program(&*program.info);
        let p = crate::object::slot::new(&mut scope.heap, TypeId(22), Birth::NoZct);
        (*p).type_and_flags |= HF_READ_ONLY;
        p.add(1).cast::<Value>().add(1).write(VAL_TRUE);
        p.add(1).cast::<u64>().add(2).write(0xdead_beef_1234_5678);
        let detached = clone_value(&mut scope.heap, Value(p as u64), &[]).unwrap();
        let q = detached.root.0 as *mut ObjectHeader;
        assert_eq!(q.add(1).cast::<Value>().read(), VAL_NULL);
        assert_eq!(q.add(1).cast::<Value>().add(1).read(), VAL_TRUE);
        assert_eq!((*q).type_id(), TypeId(22));
        assert_eq!((*q).type_and_flags & HF_READ_ONLY, 0);
        assert_ne!((*p).type_and_flags & HF_READ_ONLY, 0);
        assert_eq!(q.add(1).cast::<u64>().add(2).read(), 0xdead_beef_1234_5678);
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        assert_eq!(adopt(&mut iso.heap, detached).unwrap(), Value(q as u64));
    }
}
#[test]
fn static_readonly_reference_is_not_copied_or_written() {
    unsafe {
        let region = crate::platform::memory::map(65536).unwrap();
        let p = region.as_ptr().cast::<ObjectHeader>();
        p.write(ObjectHeader {
            ref_count: IMMORTAL_COUNT,
            type_and_flags: TYPE_CAPTURED_SCALAR.0 | HF_STATIC | HF_READ_ONLY,
        });
        region
            .protect(0, 65536, crate::platform::memory::Protection::Read)
            .unwrap();
        let mut scope = Scope::with_program(ptr::null());
        let root = cell(&mut scope.heap, Value(p as u64));
        let cloned = clone_value(&mut scope.heap, Value(root as u64), &[]).unwrap();
        assert_eq!(edge(cloned.root.0 as *mut ObjectHeader), Value(p as u64));
        assert_eq!((*p).ref_count, IMMORTAL_COUNT);
    }
}
#[test]
fn transfer_external_zero_copy_and_exactly_once_finalizer_after_adopt() {
    let program = Program::new();
    let counter = AtomicUsize::new(0);
    let mut data = [4, 5, 6];
    unsafe {
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let bytes = external_bytes(&mut iso.heap, &counter, &mut data);
        let original = (*bytes).data;
        let cloned = clone_value(
            &mut iso.heap,
            Value(bytes as u64),
            &[ObjectPtr::from_header(bytes.cast())],
        )
        .unwrap();
        assert!(matches!((*bytes).source, BytesSource::Detached));
        assert!((*bytes).data.is_null());
        assert_eq!((*bytes).length, 0);
        let mut receiver = Isolate::new(&*program.info, 0).unwrap();
        let root = adopt(&mut receiver.heap, cloned).unwrap();
        assert_eq!((*(root.0 as *mut BytesObject)).data, original);
        drop(iso);
        assert_eq!(counter.load(Ordering::SeqCst), 0);
        drop(receiver);
        assert_eq!(counter.load(Ordering::SeqCst), 1);
    }
}
#[test]
fn transfer_inline_and_unreachable_entries_detach_only_on_success() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let a = inline_bytes(&mut scope.heap, &[9, 8, 7]);
        let b = inline_bytes(&mut scope.heap, &[6]);
        let list = [
            ObjectPtr::from_header(a.cast()),
            ObjectPtr::from_header(b.cast()),
        ];
        let cloned = clone_value(&mut scope.heap, Value(a as u64), &list).unwrap();
        assert!((*a).data.is_null());
        assert!((*b).data.is_null());
        drop(scope);
        let to = &*(cloned.root.0 as *const BytesObject);
        assert_eq!(core::slice::from_raw_parts(to.data, to.length), &[9, 8, 7]);
    }
}
#[test]
fn duplicate_transfer_rejected_without_mutation() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let p = inline_bytes(&mut scope.heap, &[1]);
        let list = [
            ObjectPtr::from_header(p.cast()),
            ObjectPtr::from_header(p.cast()),
        ];
        assert!(matches!(
            clone_value(&mut scope.heap, VAL_NULL, &list),
            Err(Error::DataClone)
        ));
        assert_eq!((*p).length, 1);
    }
}
#[test]
fn discarded_detached_releases_unreachable_external_bytes() {
    let counter = AtomicUsize::new(0);
    let mut data = [1];
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        external_bytes(&mut scope.heap, &counter, &mut data);
        let detached = scope.detach(VAL_NULL).unwrap();
        drop(detached);
        assert_eq!(counter.load(Ordering::SeqCst), 1);
    }
}
#[test]
fn foreign_mutable_edge_is_rejected() {
    unsafe {
        let mut other = Scope::with_program(ptr::null());
        let p = cell(&mut other.heap, VAL_NULL);
        let mut scope = Scope::with_program(ptr::null());
        let root = cell(&mut scope.heap, Value(p as u64));
        assert!(matches!(
            scope.detach(Value(root as u64)),
            Err(Error::InvalidArgument)
        ));
    }
}
#[test]
fn table_clone_preserves_seed_order_tombstones_shared_keys_and_cycles() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let p = scope
            .heap
            .allocate(TYPE_MAP, mem::size_of::<TableObject>(), Birth::NoZct)
            .cast::<TableObject>();
        crate::object::table::init_index(p);
        (*p).seed = 0x123456789;
        crate::object::table::resize(p, 3).unwrap();
        (*p).length = 3;
        (*p).size = 2;
        (*p).tombstone_count = 1;
        ptr::copy_nonoverlapping([0u64, 1, 2].as_ptr(), (*p).positions, 3);
        (*p).next_position = 3;
        let child = cell(&mut scope.heap, VAL_TRUE);
        let entries = [
            TableEntry {
                key: Value(child as u64),
                value: Value(p as u64),
            },
            TableEntry {
                key: VAL_HOLE,
                value: VAL_UNDEFINED,
            },
            TableEntry {
                key: Value::number(3.0),
                value: Value(child as u64),
            },
        ];
        ptr::copy_nonoverlapping(entries.as_ptr(), (*p).entries, 3);
        count::retain(Value(p as u64));
        count::retain(Value(child as u64));
        count::retain(Value(child as u64));
        let cloned = clone_value(&mut scope.heap, Value(p as u64), &[]).unwrap();
        let q = &*(cloned.root.0 as *const TableObject);
        assert_eq!(q.seed, (*p).seed);
        assert_eq!(q.length, 3);
        assert_eq!(q.size, 2);
        assert_eq!(q.tombstone_count, 1);
        assert_eq!((*q.entries.add(1)).key, VAL_HOLE);
        assert_eq!((*q.entries).value, cloned.root);
        assert_eq!((*q.entries).key, (*q.entries.add(2)).value);
        assert_ne!((*q.entries).key, Value(child as u64));
        assert_eq!((*q.entries.add(2)).key, Value::number(3.0));
        assert!(crate::object::table::index(cloned.root.0 as *mut TableObject).is_empty());
        assert_ne!(q.positions, (*p).positions);
        assert_eq!(q.next_position, 3);
        let mut cursor = TableCursor { next: 0, index: 0, generation: 0 };
        let qp = cloned.root.0 as *mut TableObject;
        assert_eq!(crate::object::table::next(qp, &mut cursor).unwrap().key, (*q.entries).key);
        assert_eq!(crate::object::table::next(qp, &mut cursor).unwrap().key, Value::number(3.0));
        assert!(crate::object::table::next(qp, &mut cursor).is_none());
    }
}
#[test]
fn deep_chain_clone_is_iterative() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let mut root = VAL_NULL;
        for _ in 0..20000 {
            root = Value(cell(&mut scope.heap, root) as u64);
        }
        let cloned = clone_value(&mut scope.heap, root, &[]).unwrap();
        let mut cursor = cloned.root;
        for _ in 0..20000 {
            cursor = edge(cursor.0 as *mut ObjectHeader);
        }
        assert_eq!(cursor, VAL_NULL);
    }
}

#[repr(C)]
struct TestNative {
    header: NativeObject,
    child: Value,
    counter: *const AtomicUsize,
    send: bool,
}
unsafe extern "C" fn native_trace(
    object: *mut NativeObject,
    context: *mut core::ffi::c_void,
    visit: NativeVisitFn,
) {
    visit(
        context,
        ptr::addr_of_mut!((*object.cast::<TestNative>()).child),
    );
}
unsafe extern "C" fn native_dispose(object: *mut NativeObject) {
    (*(*object.cast::<TestNative>()).counter).fetch_add(1, Ordering::SeqCst);
}
const fn native_table(flags: u32) -> NativeVTable {
    NativeVTable {
        type_id: ptr::null(),
        type_name: b"test native".as_ptr(),
        type_name_length: 11,
        size: mem::size_of::<TestNative>(),
        align: mem::align_of::<TestNative>(),
        data_offset: mem::size_of::<NativeObject>(),
        flags,
        trace: native_trace,
        drop: native_dispose,
        call: None,
    }
}
const NATIVE_SEND_TABLE: NativeVTable = native_table(NATIVE_SEND);
const NATIVE_LOCAL_TABLE: NativeVTable = native_table(0);
unsafe fn native_object(scope: &mut Scope, counter: &AtomicUsize, send: bool) -> *mut ObjectHeader {
    let p = scope
        .heap
        .allocate(TYPE_OPAQUE, mem::size_of::<TestNative>(), Birth::NoZct);
    (*p.cast::<NativeObject>()).vtable = if send {
        &NATIVE_SEND_TABLE
    } else {
        &NATIVE_LOCAL_TABLE
    };
    let child = cell(&mut scope.heap, VAL_TRUE);
    (*p.cast::<TestNative>()).child = Value(child as u64);
    count::retain(Value(child as u64));
    (*p.cast::<TestNative>()).counter = counter;
    (*p.cast::<TestNative>()).send = send;
    p
}
#[test]
fn native_adapter_validates_send_traces_and_finalizes_on_receiving_thread() {
    let counter = AtomicUsize::new(0);
    std::thread::scope(|threads| unsafe {
        let payload = threads
            .spawn(|| {
                let mut scope = Scope::with_program(ptr::null());
                let p = native_object(&mut scope, &counter, true);
                scope.detach(Value(p as u64)).unwrap()
            })
            .join()
            .unwrap();
        let root = payload.root;
        let mut heap = Heap::new(Mode::Isolate, ptr::null());
        adopt(&mut heap, payload).unwrap();
        count::dispose(
            &mut heap,
            root.0 as *mut ObjectHeader,
            &CompiledTrace::EMPTY,
            &crate::gc::roots::RootSnapshot::default(),
        );
        assert_eq!(heap.allocator.live_bytes, 0);
        assert_eq!(counter.load(Ordering::SeqCst), 1);
    });
}
#[test]
fn native_non_send_detach_and_native_clone_are_rejected_and_finalized() {
    let counter = AtomicUsize::new(0);
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let p = native_object(&mut scope, &counter, false);
        assert!(matches!(
            clone_value(&mut scope.heap, Value(p as u64), &[]),
            Err(Error::DataClone)
        ));
        assert!(matches!(
            scope.detach(Value(p as u64)),
            Err(Error::DataClone)
        ));
        assert_eq!(counter.load(Ordering::SeqCst), 1);
        let mut scope = Scope::with_program(ptr::null());
        native_object(&mut scope, &counter, true);
        drop(scope.detach(VAL_NULL).unwrap());
        assert_eq!(counter.load(Ordering::SeqCst), 2);
    }
}
#[test]
fn cyclic_root_is_registered_on_adopt_without_changing_internal_count() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let p = cell(&mut scope.heap, VAL_NULL);
        p.add(1).cast::<Value>().write(Value(p as u64));
        count::retain(Value(p as u64));
        let mut heap = Heap::new(Mode::Isolate, ptr::null());
        adopt(&mut heap, scope.detach(Value(p as u64)).unwrap()).unwrap();
        assert_eq!(heap.gc.zct, [p]);
        assert_eq!((*p).ref_count, 1);
    }
}

#[test]
fn builtin_payloads_are_metadata_independent_but_generated_objects_are_not() {
    let source = Program::new();
    let target = Program::new();
    unsafe {
        let mut scope = Scope::with_program(&*source.info);
        let bytes = inline_bytes(&mut scope.heap, &[1, 2]);
        let detached = scope.detach(Value(bytes as u64)).unwrap();
        let mut iso = Isolate::new(&*target.info, 0).unwrap();
        assert!(adopt(&mut iso.heap, detached).is_ok());
        let mut scope = Scope::with_program(&*source.info);
        let object = count::allocate_slots(&mut scope.heap, TypeId(22), 2, Birth::NoZct);
        object.add(1).cast::<Value>().write(VAL_NULL);
        let detached = scope.detach(Value(object as u64)).unwrap();
        assert!(matches!(
            adopt(&mut iso.heap, detached),
            Err(Error::InvalidArgument)
        ));
    }
}

use crate::test_support::metadata::{blank_type as blank_type_info, program_info, StaticAscii};

#[test]
fn cross_program_adopt_remaps_sab_typed_array_std_brands_and_anon_records() {
    static NAME_BUFFER_STATE: StaticAscii<11> = StaticAscii::new(*b"BufferState");
    static NAME_SAB: StaticAscii<17> = StaticAscii::new(*b"SharedArrayBuffer");
    static NAME_AB: StaticAscii<11> = StaticAscii::new(*b"ArrayBuffer");
    static NAME_TA_STATE: StaticAscii<15> = StaticAscii::new(*b"TypedArrayState");
    static NAME_U8: StaticAscii<10> = StaticAscii::new(*b"Uint8Array");
    static NAME_MAP: StaticAscii<3> = StaticAscii::new(*b"Map");
    static NAME_SET: StaticAscii<3> = StaticAscii::new(*b"Set");
    static NAME_PROMISE: StaticAscii<7> = StaticAscii::new(*b"Promise");
    static KEY_KIND: StaticAscii<4> = StaticAscii::new(*b"kind");
    static KEY_ENV: StaticAscii<5> = StaticAscii::new(*b"envId");
    static KEY_SAB: StaticAscii<3> = StaticAscii::new(*b"sab");
    static KEY_U8: StaticAscii<2> = StaticAscii::new(*b"u8");
    static KEY_AB: StaticAscii<2> = StaticAscii::new(*b"ab");
    static KEY_MAP: StaticAscii<3> = StaticAscii::new(*b"map");
    static KEY_SET: StaticAscii<3> = StaticAscii::new(*b"set");
    static VAL_EXPAND: StaticAscii<6> = StaticAscii::new(*b"expand");

    static KINDS_2V: [SlotKind; 2] = [SlotKind::Value, SlotKind::Value];
    // TypedArray: [ext, #buffer, #state, #offset(i32), #length(i32)]
    static KINDS_TA: [SlotKind; 5] = [SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Int32, SlotKind::Int32];
    // Source TypedArrayState uses Float64 for start/count/kind; Target uses Value (tests dev vs release slot bridge!).
    static KINDS_TAS_SRC: [SlotKind; 6] = [
        SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Float64, SlotKind::Float64, SlotKind::Float64,
    ];
    static KINDS_TAS_DST: [SlotKind; 6] = [
        SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Value,
    ];
    // Anon object: [ext, kind(Value), envId(Float64), sab(Value), u8(Value), ab(Value), map(Value), set(Value)]
    static KINDS_ANON: [SlotKind; 8] = [
        SlotKind::Value, SlotKind::Value, SlotKind::Float64, SlotKind::Value,
        SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Value,
    ];
    use crate::test_support::metadata::data_member as member;
    let anon_members = [
        member(KEY_KIND.ptr(), 1),
        member(KEY_ENV.ptr(), 2),
        member(KEY_SAB.ptr(), 3),
        member(KEY_U8.ptr(), 4),
        member(KEY_AB.ptr(), 5),
        member(KEY_MAP.ptr(), 6),
        member(KEY_SET.ptr(), 7),
    ];

    let mut src_types: Vec<TypeInfo> = (0..32).map(|_| blank_type_info()).collect();
    src_types[21] = TypeInfo { kind: ObjectKind::Globals, slot_count: 1, slot_kinds: KINDS_2V.as_ptr(), ..blank_type_info() };
    // Source TypeIds: 22=BufferState, 23=SAB, 24=AB, 25=TypedArrayState, 26=Uint8Array, 27=Map, 28=Set, 29=Anon, 30=Promise
    src_types[22] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_BUFFER_STATE.ptr(), ..blank_type_info() };
    src_types[23] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SHARED_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SAB.ptr(), ..blank_type_info() };
    src_types[24] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_AB.ptr(), ..blank_type_info() };
    src_types[25] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 6, slot_kinds: KINDS_TAS_SRC.as_ptr(), name: NAME_TA_STATE.ptr(), ..blank_type_info() };
    src_types[26] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_TYPED_ARRAY << TYPE_STD_BRAND_SHIFT, slot_count: 5, slot_kinds: KINDS_TA.as_ptr(), name: NAME_U8.ptr(), ..blank_type_info() };
    src_types[27] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_MAP << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_MAP.ptr(), ..blank_type_info() };
    src_types[28] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SET << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SET.ptr(), ..blank_type_info() };
    src_types[29] = TypeInfo { kind: ObjectKind::Object, flags: TYPE_FLAG_ANONYMOUS, slot_count: 8, slot_kinds: KINDS_ANON.as_ptr(), member_count: anon_members.len() as u32, members: anon_members.as_ptr(), ..blank_type_info() };
    src_types[30] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_PROMISE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_PROMISE.ptr(), ..blank_type_info() };

    // Target TypeIds are deliberately shuffled to completely different numbers!
    // 25=Set, 26=Map, 27=Uint8Array, 28=TypedArrayState, 29=AB, 30=SAB, 31=BufferState
    let mut dst_types: Vec<TypeInfo> = (0..32).map(|_| blank_type_info()).collect();
    dst_types[21] = TypeInfo { kind: ObjectKind::Globals, slot_count: 1, slot_kinds: KINDS_2V.as_ptr(), ..blank_type_info() };
    dst_types[25] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SET << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SET.ptr(), ..blank_type_info() };
    dst_types[26] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_MAP << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_MAP.ptr(), ..blank_type_info() };
    dst_types[27] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_TYPED_ARRAY << TYPE_STD_BRAND_SHIFT, slot_count: 5, slot_kinds: KINDS_TA.as_ptr(), name: NAME_U8.ptr(), ..blank_type_info() };
    dst_types[28] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 6, slot_kinds: KINDS_TAS_DST.as_ptr(), name: NAME_TA_STATE.ptr(), ..blank_type_info() };
    dst_types[29] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_AB.ptr(), ..blank_type_info() };
    dst_types[30] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SHARED_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SAB.ptr(), ..blank_type_info() };
    // A user class with the same display name and layout precedes the std helper.
    dst_types[22] = TypeInfo { kind: ObjectKind::Object, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_BUFFER_STATE.ptr(), ..blank_type_info() };
    dst_types[31] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_BUFFER_STATE.ptr(), ..blank_type_info() };

    // Give the synthetic branded classes real data rows, including private backing fields.
    let rows = [
        member(KEY_U8.ptr(), 1), member(KEY_SAB.ptr(), 2), member(KEY_ENV.ptr(), 3),
        member(KEY_KIND.ptr(), 4), member(KEY_AB.ptr(), 5),
    ];
    for ty in src_types.iter_mut().chain(dst_types.iter_mut()) {
        if ty.flags & TYPE_STD_BRAND_MASK != 0 {
            ty.members = rows.as_ptr();
            ty.member_count = ty.slot_count - 1;
        }
    }
    // Release host packs the SAB before the narrow start. In the dev MacroWorker
    // start is boxed and precedes the SAB. Member iteration order is independent too.
    let dev_rows = [
        member(KEY_ENV.ptr(), 2), member(KEY_U8.ptr(), 1), member(KEY_SAB.ptr(), 3),
        member(KEY_KIND.ptr(), 4), member(KEY_AB.ptr(), 5),
    ];
    dst_types[28].members = dev_rows.as_ptr();

    let entries = [EntryInfo { name: ObjectPtr::null(), globals_type: TypeId(21) }];
    let src_info = program_info(&src_types, &entries);
    let dst_info = program_info(&dst_types, &entries);

    unsafe {
        let mut src_iso = Isolate::new(&src_info, 0).unwrap();
        let mut dst_iso = Isolate::new(&dst_info, 0).unwrap();

        // Build SharedArrayBuffer over shared bytes.
        let sab_bytes = crate::object::shared::new_shared(&mut src_iso.heap, 32, Birth::NoZct);
        *(*sab_bytes).data = 0x42;
        let orig_shared_ptr = (*sab_bytes).data;
        let sab_state = crate::object::slot::new(&mut src_iso.heap, TypeId(22), Birth::NoZct);
        sab_state.add(1).cast::<Slot>().add(STD_BUFFER_STATE_TOKEN_SLOT).write(Slot { value: Value(sab_bytes as u64) });
        count::retain(Value(sab_bytes as u64));
        let sab = crate::object::slot::new(&mut src_iso.heap, TypeId(23), Birth::NoZct);
        sab.add(1).cast::<Slot>().add(STD_BUFFER_STATE_SLOT).write(Slot { value: Value(sab_state as u64) });
        count::retain(Value(sab_state as u64));

        // Build Uint8Array view over that same SharedArrayBuffer (offset 4, len 16).
        let ta_state = crate::object::slot::new(&mut src_iso.heap, TypeId(25), Birth::NoZct);
        ta_state.add(1).cast::<Slot>().add(1).write(Slot { value: Value(sab_bytes as u64) });
        count::retain(Value(sab_bytes as u64));
        ta_state.add(1).cast::<Slot>().add(2).write(Slot { value: Value(sab as u64) });
        count::retain(Value(sab as u64));
        ta_state.add(1).cast::<Slot>().add(3).write(Slot { number: 4.0 });
        ta_state.add(1).cast::<Slot>().add(4).write(Slot { number: 16.0 });
        ta_state.add(1).cast::<Slot>().add(5).write(Slot { number: 0.0 });
        let u8_arr = crate::object::slot::new(&mut src_iso.heap, TypeId(26), Birth::NoZct);
        u8_arr.add(1).cast::<Slot>().add(STD_TYPED_ARRAY_BUFFER_SLOT).write(Slot { value: Value(sab_bytes as u64) });
        count::retain(Value(sab_bytes as u64));
        u8_arr.add(1).cast::<Slot>().add(2).write(Slot { value: Value(ta_state as u64) });
        count::retain(Value(ta_state as u64));
        u8_arr.add(1).cast::<Slot>().add(STD_TYPED_ARRAY_OFFSET_SLOT).write(Slot { int32: 4 });
        u8_arr.add(1).cast::<Slot>().add(STD_TYPED_ARRAY_LENGTH_SLOT).write(Slot { int32: 16 });

        // Build ArrayBuffer with inline bytes [10, 20].
        let ab_bytes = inline_bytes(&mut src_iso.heap, &[10, 20]);
        let ab_state = crate::object::slot::new(&mut src_iso.heap, TypeId(22), Birth::NoZct);
        ab_state.add(1).cast::<Slot>().add(STD_BUFFER_STATE_TOKEN_SLOT).write(Slot { value: Value(ab_bytes as u64) });
        count::retain(Value(ab_bytes as u64));
        let ab = crate::object::slot::new(&mut src_iso.heap, TypeId(24), Birth::NoZct);
        ab.add(1).cast::<Slot>().add(STD_BUFFER_STATE_SLOT).write(Slot { value: Value(ab_state as u64) });
        count::retain(Value(ab_state as u64));

        // Build Map and Set.
        let map_tbl = crate::object::table::new(&mut src_iso.heap, TYPE_MAP, Birth::NoZct);
        assert_eq!(crate::object::table::set(&mut src_iso.heap, map_tbl, KEY_KIND.ptr().value(), Value::number(99.0)), STATUS_OK);
        let map_obj = crate::object::slot::new(&mut src_iso.heap, TypeId(27), Birth::NoZct);
        map_obj.add(1).cast::<Slot>().add(1).write(Slot { value: Value(map_tbl as u64) });
        count::retain(Value(map_tbl as u64));
        let set_tbl = crate::object::table::new(&mut src_iso.heap, TYPE_SET, Birth::NoZct);
        assert_eq!(crate::object::table::set(&mut src_iso.heap, set_tbl, VAL_EXPAND.ptr().value(), VAL_UNDEFINED), STATUS_OK);
        let set_obj = crate::object::slot::new(&mut src_iso.heap, TypeId(28), Birth::NoZct);
        set_obj.add(1).cast::<Slot>().add(1).write(Slot { value: Value(set_tbl as u64) });
        count::retain(Value(set_tbl as u64));

        // Build anonymous object literal wrapping everything.
        let msg = crate::object::slot::new(&mut src_iso.heap, TypeId(29), Birth::NoZct);
        msg.add(1).cast::<Slot>().add(1).write(Slot { value: VAL_EXPAND.ptr().value() });
        msg.add(1).cast::<Slot>().add(2).write(Slot { number: 7.0 });
        msg.add(1).cast::<Slot>().add(3).write(Slot { value: Value(sab as u64) });
        count::retain(Value(sab as u64));
        msg.add(1).cast::<Slot>().add(4).write(Slot { value: Value(u8_arr as u64) });
        count::retain(Value(u8_arr as u64));
        msg.add(1).cast::<Slot>().add(5).write(Slot { value: Value(ab as u64) });
        count::retain(Value(ab as u64));
        msg.add(1).cast::<Slot>().add(6).write(Slot { value: Value(map_obj as u64) });
        count::retain(Value(map_obj as u64));
        msg.add(1).cast::<Slot>().add(7).write(Slot { value: Value(set_obj as u64) });
        count::retain(Value(set_obj as u64));

        // Non-cloneable std brand (Promise) must be rejected across programs.
        let prom = crate::object::slot::new(&mut src_iso.heap, TypeId(30), Birth::NoZct);
        assert!(matches!(clone_value(&mut src_iso.heap, Value(prom as u64), &[]), Err(Error::DataClone)));

        // Clone and adopt the full message into the heterogeneous destination program.
        let detached = clone_value(&mut src_iso.heap, Value(msg as u64), &[]).unwrap();
        let adopted = adopt(&mut dst_iso.heap, detached).unwrap();
        let rec = adopted.0 as *mut TableObject;
        assert_eq!((*rec).header.type_id(), TYPE_RECORD);

        let get = |key: ObjectPtr<StringHeader>| -> Value {
            let idx = crate::object::table::find(rec, key.value()).expect("key present");
            (*(*rec).entries.add(idx as usize)).value
        };
        let kind_val = get(KEY_KIND.ptr());
        assert!(crate::object::string::equals(kind_val.0 as *mut StringHeader, VAL_EXPAND.ptr().0.cast()));
        assert_ne!(kind_val.0, VAL_EXPAND.ptr().value().0, "static string must be copied off sender image");
        assert_eq!((*(kind_val.0 as *const ObjectHeader)).type_and_flags & HF_STATIC, 0);
        assert_eq!(get(KEY_ENV.ptr()), Value::number(7.0));

        // Verify SharedArrayBuffer remapped to target TypeId 30 and shares underlying bytes zero-copy.
        let dst_sab = get(KEY_SAB.ptr()).0 as *mut ObjectHeader;
        assert_eq!((*dst_sab).type_id(), TypeId(30));
        let dst_sab_state = (*dst_sab.add(1).cast::<Slot>().add(STD_BUFFER_STATE_SLOT)).value.0 as *mut ObjectHeader;
        assert_eq!((*dst_sab_state).type_id(), TypeId(31));
        let dst_sab_bytes = (*dst_sab_state.add(1).cast::<Slot>().add(STD_BUFFER_STATE_TOKEN_SLOT)).value.0 as *mut BytesObject;
        assert_eq!((*dst_sab_bytes).header.type_id(), TYPE_BYTES);
        assert_eq!((*dst_sab_bytes).data, orig_shared_ptr, "SharedArrayBuffer must be zero-copy shared");
        assert_eq!(*(*dst_sab_bytes).data, 0x42);
        *(*dst_sab_bytes).data.add(1) = 0x99;
        assert_eq!(*(*sab_bytes).data.add(1), 0x99);

        // Verify Uint8Array remapped to target TypeId 27, shares the SAME adopted SAB & Bytes, and bridged Float64->Value.
        let dst_u8 = get(KEY_U8.ptr()).0 as *mut ObjectHeader;
        assert_eq!((*dst_u8).type_id(), TypeId(27));
        assert_eq!((*dst_u8.add(1).cast::<Slot>().add(STD_TYPED_ARRAY_BUFFER_SLOT)).value.0, dst_sab_bytes as u64);
        let dst_tas = (*dst_u8.add(1).cast::<Slot>().add(2)).value.0 as *mut ObjectHeader;
        assert_eq!((*dst_tas).type_id(), TypeId(28));
        assert_eq!((*dst_tas.add(1).cast::<Slot>().add(1)).value.0, dst_sab_bytes as u64);
        assert_eq!((*dst_tas.add(1).cast::<Slot>().add(3)).value.0, dst_sab as u64);
        assert_eq!((*dst_tas.add(1).cast::<Slot>().add(2)).value, Value::number(4.0));
        assert_eq!((*dst_tas.add(1).cast::<Slot>().add(4)).value, Value::number(16.0));
        assert_eq!((*dst_u8.add(1).cast::<Slot>().add(STD_TYPED_ARRAY_OFFSET_SLOT)).int32, 4);
        assert_eq!((*dst_u8.add(1).cast::<Slot>().add(STD_TYPED_ARRAY_LENGTH_SLOT)).int32, 16);

        // Return the dev view through the same clone/adopt path. A boxed non-number
        // must fail the release write, without poisoning the following legal clone.
        let field = |ty: &TypeInfo, object: *mut ObjectHeader, key: ObjectPtr<StringHeader>| {
            let row = crate::object::ext::rows(ty).iter().find(|m| m.name.0 == key.0).unwrap();
            object.add(1).cast::<Slot>().add(row.slot as usize)
        };
        let start = field(&dst_types[28], dst_tas, KEY_ENV.ptr());
        (*start).value = VAL_UNDEFINED;
        let invalid = clone_value(&mut dst_iso.heap, Value(dst_u8 as u64), &[]).unwrap();
        assert_eq!(adopt(&mut src_iso.heap, invalid), Err(Error::InvalidArgument));
        (*start).value = Value::number(4.0);
        let reply = clone_value(&mut dst_iso.heap, Value(dst_u8 as u64), &[]).unwrap();
        let back = adopt(&mut src_iso.heap, reply).unwrap().0 as *mut ObjectHeader;
        assert_eq!((*back).type_id(), TypeId(26));
        let state = (*back.add(1).cast::<Slot>().add(2)).value.0 as *mut ObjectHeader;
        assert_eq!((*state).type_id(), TypeId(25));
        let release = |key| field(&src_types[25], state, key);
        assert_eq!((*release(KEY_ENV.ptr())).number, 4.0);
        assert_eq!((*release(KEY_KIND.ptr())).number, 16.0);
        let buffer = (*release(KEY_SAB.ptr())).value.0 as *mut ObjectHeader;
        assert_eq!((*buffer).type_id(), TypeId(23));
        let bytes = (*release(KEY_U8.ptr())).value.0 as *mut BytesObject;
        assert_eq!((*bytes).data, orig_shared_ptr);
        assert_eq!((*back.add(1).cast::<Slot>().add(STD_TYPED_ARRAY_BUFFER_SLOT)).value.0, bytes as u64);

        // Verify ArrayBuffer copied its bytes and remapped to target TypeId 29.
        let dst_ab = get(KEY_AB.ptr()).0 as *mut ObjectHeader;
        assert_eq!((*dst_ab).type_id(), TypeId(29));
        let dst_ab_state = (*dst_ab.add(1).cast::<Slot>().add(STD_BUFFER_STATE_SLOT)).value.0 as *mut ObjectHeader;
        assert_eq!((*dst_ab_state).type_id(), TypeId(31));
        let dst_ab_bytes = (*dst_ab_state.add(1).cast::<Slot>().add(STD_BUFFER_STATE_TOKEN_SLOT)).value.0 as *mut BytesObject;
        assert_ne!((*dst_ab_bytes).data, (*ab_bytes).data);
        assert_eq!(core::slice::from_raw_parts((*dst_ab_bytes).data, (*dst_ab_bytes).length), &[10, 20]);

        // Verify Map and Set remapped to target TypeIds 26 and 25.
        let dst_map = get(KEY_MAP.ptr()).0 as *mut ObjectHeader;
        assert_eq!((*dst_map).type_id(), TypeId(26));
        let dst_map_tbl = (*dst_map.add(1).cast::<Slot>().add(1)).value.0 as *mut TableObject;
        assert_eq!((*dst_map_tbl).size, 1);
        let dst_set = get(KEY_SET.ptr()).0 as *mut ObjectHeader;
        assert_eq!((*dst_set).type_id(), TypeId(25));
        let dst_set_tbl = (*dst_set.add(1).cast::<Slot>().add(1)).value.0 as *mut TableObject;
        assert_eq!((*dst_set_tbl).size, 1);

        // Drop source isolate first: Arc<SharedBlock> keeps destination's SharedArrayBuffer live!
        drop(src_iso);
        assert_eq!(*(*dst_sab_bytes).data, 0x42);
        assert_eq!(*(*dst_sab_bytes).data.add(1), 0x99);
        drop(dst_iso);
    }
}

#[test]
fn stack_header_cannot_escape_as_a_static_literal() {
    unsafe {
        let mut source = Scope::with_program(ptr::null());
        let header = ObjectHeader { ref_count: STACK_SENTINEL, type_and_flags: TYPE_CAPTURED_SCALAR.0 | HF_STATIC };
        let value = Value(ptr::from_ref(&header) as u64);
        let root = cell(&mut source.heap, value);
        for input in [value, Value(root as u64)] {
            assert!(matches!(clone_value(&mut source.heap, input, &[]), Err(Error::InvalidArgument)));
        }
    }
}

#[test]
fn promise_rejection_precedes_transfer_commit() {
    let mut program = Program::new();
    program._types[22].flags = STD_BRAND_PROMISE << TYPE_STD_BRAND_SHIFT;
    unsafe {
        let mut scope = Scope::with_program(&*program.info);
        let p = crate::object::slot::new(&mut scope.heap, TypeId(22), Birth::NoZct);
        let bytes = inline_bytes(&mut scope.heap, &[1]);
        let list = [ObjectPtr::from_header(bytes.cast())];
        let result = clone_value(&mut scope.heap, Value(p as u64), &list);
        assert!(matches!((*bytes).source, BytesSource::Inline));
        assert!(matches!(result, Err(Error::DataClone)));
    }
}

#[test]
fn boxed_i32_cross_program_copy_is_a_writable_leaf() {
    let a = Program::new();
    let b = Program::new();
    unsafe {
        let mut scope = Scope::with_program(&*a.info);
        let boxed = scope.heap.allocate(TYPE_BOXED_I32, 12, Birth::NoZct);
        (*boxed).type_and_flags |= HF_READ_ONLY;
        boxed.add(1).cast::<i32>().write(i32::MIN);
        // Force foreign adoption with a static edge alongside the boxed integer.
        let literal = StaticAscii::new(*b"lit");
        let array = count::allocate_array(&mut scope.heap, TYPE_VALUE_ARRAY, 2, Birth::NoZct).cast::<ArrayObject<Value>>();
        (*array).length = 2;
        (*array).data.write(Value(boxed as u64));
        count::retain(Value(boxed as u64));
        (*array).data.add(1).write(Value(literal.ptr().0 as u64));
        let payload = clone_value(&mut scope.heap, Value(array as u64), &[]).unwrap();
        let mut dest = Isolate::new(&*b.info, 0).unwrap();
        let array = adopt(&mut dest.heap, payload).unwrap().0 as *mut ArrayObject<Value>;
        let copied = (*array).data.read().0 as *mut ObjectHeader;
        assert_eq!((*copied).type_id(), TYPE_BOXED_I32);
        assert_eq!((*copied).type_and_flags & HF_READ_ONLY, 0);
        assert_eq!(copied.add(1).cast::<i32>().read(), i32::MIN);
    }
}


#[test]
fn cloned_heap_string_drops_read_only() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let p = crate::object::string::from_ascii(&mut scope.heap, b"writable clone", Birth::NoZct).cast::<ObjectHeader>();
        (*p).type_and_flags |= HF_READ_ONLY;
        let cloned = clone_value(&mut scope.heap, Value(p as u64), &[]).unwrap();
        assert_ne!(cloned.root, Value(p as u64));
        assert_eq!((*cloned.root.as_ptr::<ObjectHeader>()).type_and_flags & HF_READ_ONLY, 0);
        assert_ne!((*p).type_and_flags & HF_READ_ONLY, 0);
    }
}

#[test]
fn admission_rejects_reserved_builtin_before_trace() {
    unsafe {
        let mut scope = Scope::with_program(ptr::null());
        let object = cell(&mut scope.heap, VAL_NULL);
        let flags = (*object).type_and_flags;
        (*object).type_and_flags = (flags & !TYPE_ID_MASK) | 7; // unused ABI id
        let result = admit(scope.heap.program(), object, Admission::Clone);
        let moved = validate(&scope.heap, VAL_NULL);
        (*object).type_and_flags = flags;
        assert_eq!(moved, Err(Error::DataClone));
        assert_eq!(result, Err(Error::DataClone));
    }
}

#[test]
fn anon_to_record_preserves_interleaved_property_insertion_order() {
    static KEY_PRE: StaticAscii<3> = StaticAscii::new(*b"pre");
    static KEY_A: StaticAscii<1> = StaticAscii::new(*b"a");
    static KEY_OMIT: StaticAscii<4> = StaticAscii::new(*b"omit");
    static KEY_MID: StaticAscii<3> = StaticAscii::new(*b"mid");
    static KEY_B: StaticAscii<1> = StaticAscii::new(*b"b");
    static KEY_POST: StaticAscii<4> = StaticAscii::new(*b"post");
    static KINDS_2V: [SlotKind; 2] = [SlotKind::Value, SlotKind::Value];
    static KINDS_4V: [SlotKind; 4] = [SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Value];
    use crate::test_support::metadata::data_member as member;
    let anon_members = [
        member(KEY_A.ptr(), 1),
        member(KEY_OMIT.ptr(), 2),
        member(KEY_B.ptr(), 3),
    ];

    let mut src_types: Vec<TypeInfo> = (0..24).map(|_| blank_type_info()).collect();
    src_types[21] = TypeInfo { kind: ObjectKind::Globals, slot_count: 1, slot_kinds: KINDS_2V.as_ptr(), ..blank_type_info() };
    src_types[22] = TypeInfo {
        kind: ObjectKind::Object,
        flags: TYPE_FLAG_ANONYMOUS,
        slot_count: 4,
        slot_kinds: KINDS_4V.as_ptr(),
        member_count: anon_members.len() as u32,
        members: anon_members.as_ptr(),
        ..blank_type_info()
    };

    let mut dst_types: Vec<TypeInfo> = (0..23).map(|_| blank_type_info()).collect();
    dst_types[21] = TypeInfo { kind: ObjectKind::Globals, slot_count: 1, slot_kinds: KINDS_2V.as_ptr(), ..blank_type_info() };
    dst_types[22] = TypeInfo { kind: ObjectKind::Object, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), ..blank_type_info() };

    let entries = [EntryInfo { name: ObjectPtr::null(), globals_type: TypeId(21) }];
    let src_info = program_info(&src_types, &entries);
    let dst_info = program_info(&dst_types, &entries);

    unsafe {
        let mut src_iso = Isolate::new(&src_info, 0).unwrap();
        let mut dst_iso = Isolate::new(&dst_info, 0).unwrap();

        let obj = crate::object::slot::new(&mut src_iso.heap, TypeId(22), Birth::NoZct);
        let obj_val = Value(obj as u64);
        // Simulate `{ ...{ pre: 1 }, a: 2, ...(omit deleted/omitted), ...{ mid: 3 }, b: 4, ...{ post: 5 } }`.
        assert!(crate::object::ext::lithrt_object_spread_set(
            (&raw mut src_iso.heap).cast(), obj_val, KEY_PRE.ptr(), Value::number(1.0), 0,
        ));
        obj.add(1).cast::<Slot>().add(1).write(Slot { value: Value::number(2.0) });
        obj.add(1).cast::<Slot>().add(2).write(Slot { value: VAL_HOLE });
        assert!(crate::object::ext::lithrt_object_spread_set(
            (&raw mut src_iso.heap).cast(), obj_val, KEY_MID.ptr(), Value::number(3.0), 2,
        ));
        obj.add(1).cast::<Slot>().add(3).write(Slot { value: Value::number(4.0) });
        assert!(crate::object::ext::lithrt_object_spread_set(
            (&raw mut src_iso.heap).cast(), obj_val, KEY_POST.ptr(), Value::number(5.0), 3,
        ));

        let detached = clone_value(&mut src_iso.heap, obj_val, &[]).unwrap();
        let adopted = adopt(&mut dst_iso.heap, detached).unwrap();
        let keys_arr = crate::object::ext::own_keys(&mut dst_iso.heap, adopted, Birth::NoZct);
        assert_eq!((*keys_arr).length, 5);
        let expected = [KEY_PRE.ptr(), KEY_A.ptr(), KEY_MID.ptr(), KEY_B.ptr(), KEY_POST.ptr()];
        for (i, want) in expected.iter().enumerate() {
            let got = (*(*keys_arr).data.add(i)).as_ptr::<StringHeader>();
            assert!(crate::object::string::equals(got, want.0.cast()), "mismatch at index {i}");
        }
    }
}
