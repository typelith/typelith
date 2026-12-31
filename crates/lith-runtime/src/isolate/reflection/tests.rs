use super::*;
use core::slice;
use crate::{
    isolate::{enter, Isolate},
    test_support::Program,
};
fn name(c: u8) -> AsciiString<[u8; 1]> {
    AsciiString {
        prefix: StringHeader {
            header: ObjectHeader {
                ref_count: IMMORTAL_COUNT,
                type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC,
            },
            length: 1,
            hash: 0,
        },
        bytes: [c],
    }
}
fn string<const N: usize>(s: &AsciiString<[u8; N]>) -> ObjectPtr<StringHeader> {
    ObjectPtr::from_header(ptr::addr_of!(s.prefix.header).cast_mut())
}
fn field(
    name: ObjectPtr<StringHeader>,
    slot: u32,
    flags: u32,
    method: *const MethodInfo,
) -> MemberInfo {
    MemberInfo {
        accepts: None, value: Value(0), getter: None, setter: None,
        name,
        slot,
        flags,
        method,
    }
}
fn object(kind: u32) -> SlotObject<[Slot; 4]> {
    SlotObject {
        header: ObjectHeader {
            ref_count: 0,
            type_and_flags: kind,
        },
        slots: [
            Slot { value: VAL_NULL },
            Slot {
                value: Value::number(7.0),
            },
            Slot { number: 9.0 },
            Slot { bits: 0 },
        ],
    }
}
unsafe extern "C" fn setter(
    _iso: *mut lith_abi::Isolate,
    receiver: Value,
    args: *const Value,
    argc: u32,
    out: *mut Value,
) -> Status {
    assert_eq!(argc, 1);
    if !(*args).is_number() {
        return STATUS_INVALID_ARGUMENT;
    }
    (receiver.0 as *mut ObjectHeader)
        .add(1)
        .cast::<Value>().add(1)
        .write(*args);
    out.write(VAL_UNDEFINED);
    STATUS_OK
}
/// The row of a non-Globals type of the current program (what the deleted lithrt_reflect_type answered).
unsafe fn reflect_type<'a>(iso: *mut lith_abi::Isolate, type_id: TypeId) -> Option<&'a TypeInfo> {
    row((*iso.cast::<Isolate>()).heap.program(), type_id).filter(|t| t.kind != ObjectKind::Globals)
}
/// `value` is an instance of type `target` (the deleted lithrt_reflect_instance_of: preorder ranges).
unsafe fn instance_of_type(iso: *mut lith_abi::Isolate, value: Value, target: TypeId) -> bool {
    let p = (*iso.cast::<Isolate>()).heap.program();
    match (type_of(p, value), row(p, target)) {
        (Some(a), Some(t)) => {
            a.kind == ObjectKind::Object && t.kind == ObjectKind::Object && t.preorder <= a.preorder && a.preorder < t.preorder_end
        }
        _ => false,
    }
}
unsafe extern "C" fn getter(
    iso: *mut lith_abi::Isolate,
    receiver: Value,
    _args: *const Value,
    argc: u32,
    out: *mut Value,
) -> Status {
    assert_eq!(argc, 0);
    // Reentrant read exercises the no-borrow-across-callback contract.
    assert!(reflect_type(iso, TypeId(22)).is_some());
    out.write(*(receiver.0 as *const ObjectHeader).add(1).cast::<Value>().add(1));
    STATUS_OK
}
unsafe extern "C" fn method(
    _iso: *mut lith_abi::Isolate,
    _receiver: Value,
    args: *const Value,
    argc: u32,
    out: *mut Value,
) -> Status {
    assert_eq!(argc, 1);
    out.write(*args);
    STATUS_EXCEPTION
}
#[test]
fn fields_trampolines_reflect_checks_and_exceptions() {
    unsafe {
        let x = name(b'x');
        let g = name(b'g');
        let m = name(b'm');
        let z = name(b'z');
        let set = MethodInfo { invoke: setter };
        let get = MethodInfo { invoke: getter };
        let call = MethodInfo { invoke: method };
        let members = [
            field(string(&x), 1, MEMBER_REFLECT, &set),
            field(string(&g), 0, MEMBER_REFLECT | MEMBER_GETTER, &get),
            field(string(&m), 0, MEMBER_REFLECT | MEMBER_METHOD, &call),
            field(string(&z), 2, 0, ptr::null()),
        ];
        let mut program = Program::with_object_fields();
        let ty = &mut program._types[22];
        ty.members = members.as_ptr();
        ty.member_count = members.len() as u32;
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        assert_eq!(enter(&mut *iso), STATUS_OK);
        let raw = (&mut *iso as *mut Isolate).cast();
        let mut obj = object(22);
        let value = Value(ptr::addr_of_mut!(obj) as u64);
        let mut written = false;
        let mut out = VAL_HOLE;
        assert_eq!(
            lithrt_reflect_get(raw, value, string(&x), &mut out),
            STATUS_OK
        );
        assert_eq!(out, Value::number(7.0));
        assert_eq!(
            lithrt_reflect_set(raw, value, string(&x), Value::number(42.0), &mut written),
            STATUS_OK
        );
        assert!(written);
        assert_eq!(
            lithrt_reflect_get(raw, value, string(&g), &mut out),
            STATUS_OK
        );
        assert_eq!(out, Value::number(42.0));
        assert_eq!(
            lithrt_reflect_set(raw, value, string(&x), VAL_TRUE, &mut written),
            STATUS_INVALID_ARGUMENT
        );
        assert_eq!(
            lithrt_reflect_set(raw, value, string(&z), Value::number(1.0), &mut written),
            STATUS_INVALID_ARGUMENT
        );
        assert_eq!(
            lithrt_reflect_get(raw, value, string(&z), &mut out),
            STATUS_OK
        );
        assert_eq!(out, Value::number(9.0));
        assert!(lithrt_reflect_has(raw, value, string(&m)));
        assert_eq!(
            lithrt_reflect_call(raw, value, string(&m), &VAL_TRUE, 1, &mut out),
            STATUS_EXCEPTION
        );
        assert_eq!(out, VAL_TRUE);
        out = VAL_HOLE;
        assert_eq!(
            lithrt_reflect_call(raw, value, string(&z), ptr::null(), 0, &mut out),
            STATUS_INVALID_ARGUMENT
        );
        assert_eq!(out, VAL_HOLE);
        assert_eq!(
            lithrt_reflect_get(raw, VAL_NULL, string(&x), &mut out),
            STATUS_INVALID_ARGUMENT
        );
        obj.header.type_and_flags |= HF_READ_ONLY;
        assert_eq!(obj.header.flags(), HF_READ_ONLY);
        assert_eq!(
            lithrt_reflect_set(raw, value, string(&x), VAL_TRUE, &mut written),
            STATUS_OK
        );
        assert!(!written);
    }
}
unsafe extern "C" fn seven(_iso: *mut lith_abi::Isolate, _receiver: Value) -> Value {
    Value::number(7.0)
}
unsafe extern "C" fn drop_value(_iso: *mut lith_abi::Isolate, _receiver: Value, _v: Value) -> Value {
    VAL_UNDEFINED
}
#[test]
fn native_offset_readers_are_own_data_but_hidden_methods_are_not() {
    unsafe {
        let [x, m] = (*b"xm").map(name);
        let members = [
            MemberInfo { getter: Some(seven), ..field(string(&x), 0, 0, ptr::null()) },
            field(string(&m), 0, MEMBER_METHOD | MEMBER_HIDDEN, ptr::null()),
        ];
        let mut program = Program::with_object_fields();
        let ty = &mut program._types[22];
        ty.kind = ObjectKind::Native;
        ty.members = members.as_ptr();
        ty.member_count = members.len() as u32;
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        assert_eq!(enter(&mut *iso), STATUS_OK);
        let raw = (&mut *iso as *mut Isolate).cast();
        let mut obj = object(22);
        let value = Value(ptr::addr_of_mut!(obj) as u64);
        let mut out = VAL_HOLE;
        assert!(lithrt_reflect_has(raw, value, string(&x)));
        assert_eq!(lithrt_reflect_get(raw, value, string(&x), &mut out), STATUS_OK);
        assert_eq!(out, Value::number(7.0));
        assert!(!lithrt_reflect_has(raw, value, string(&m)));
        assert_eq!(lithrt_reflect_get(raw, value, string(&m), &mut out), STATUS_INVALID_ARGUMENT);
    }
}
/// a computed-key read of an accessor without `@reflect` is refused whatever its S1 property row carries
/// (getter, getter + setter, setter only); a `@reflect` row is read through its trampoline, and a `@reflect` set-only
/// accessor reads as undefined, as in JS.
#[test]
fn unannotated_accessor_rows_are_refused_whatever_their_flags() {
    unsafe {
        let [g, p, s, r, d] = (*b"gpsrd").map(name);
        let get = MethodInfo { invoke: getter };
        let row = |n, flags, getter, setter| MemberInfo { accepts: None, value: Value(0), getter, setter, name: n, slot: 0, flags, method: ptr::null() };
        let reflected = |n, flags| field(n, 0, flags | MEMBER_REFLECT, &get);
        let members = [
            row(string(&g), MEMBER_GETTER, Some(seven), None),
            row(string(&p), MEMBER_GETTER | MEMBER_SETTER, Some(seven), Some(drop_value)),
            row(string(&s), MEMBER_SETTER, None, Some(drop_value)),
            row(string(&r), MEMBER_SETTER, None, Some(drop_value)),
            reflected(string(&r), MEMBER_SETTER),
            field(string(&d), 1, 0, ptr::null()),
        ];
        let mut program = Program::with_object_fields();
        let ty = &mut program._types[22];
        ty.members = members.as_ptr();
        ty.member_count = members.len() as u32;
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        assert_eq!(enter(&mut *iso), STATUS_OK);
        let raw = (&mut *iso as *mut Isolate).cast();
        let mut obj = object(22);
        let value = Value(ptr::addr_of_mut!(obj) as u64);
        let mut out = VAL_HOLE;
        let mut written = true;
        for refused in [&g, &p, &s] {
            assert_eq!(lithrt_reflect_get(raw, value, string(refused), &mut out), STATUS_INVALID_ARGUMENT);
        }
        assert_eq!(lithrt_reflect_set(raw, value, string(&g), Value::number(1.0), &mut written), STATUS_OK);
        assert!(!written);
        for refused in [&p, &s] {
            assert_eq!(lithrt_reflect_set(raw, value, string(refused), Value::number(1.0), &mut written), STATUS_INVALID_ARGUMENT);
        }
        assert_eq!(lithrt_reflect_get(raw, value, string(&r), &mut out), STATUS_OK);
        assert_eq!(out, VAL_UNDEFINED);
        out = VAL_HOLE;
        assert_eq!(lithrt_reflect_get(raw, value, string(&d), &mut out), STATUS_OK);
        assert_eq!(out, Value::number(7.0));
    }
}
#[test]
fn metadata_global_visibility_and_preorder() {
    unsafe {
        let x = name(b'x');
        let y = name(b'y');
        let mut program = Program::with_object_fields();
        let globals = [
            field(
                string(&x),
                0,
                MEMBER_REFLECT | MEMBER_STDLIB_GLOBAL,
                ptr::null(),
            ),
            field(string(&y), 1, MEMBER_REFLECT, ptr::null()),
        ];
        program._types[21].members = globals.as_ptr();
        program._types[21].member_count = 2;
        let function = FunctionInfo {
            name: string(&x),
            length: 3,
            flags: 0,
        };
        program._types[19].kind = ObjectKind::Closure;
        program._types[19].function = &function;
        program._types[22].name = string(&y);
        program._types[22].preorder = 10;
        program._types[22].preorder_end = 20;
        program._types[18].kind = ObjectKind::Object;
        program._types[18].preorder = 11;
        program._types[17].kind = ObjectKind::Object;
        program._types[17].preorder = 20;
        program._types[16].kind = ObjectKind::Object;
        program._types[16].preorder = u32::MAX;
        program._types[16].preorder_end = u32::MAX;
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        enter(&mut *iso);
        iso.globals.0.add(1).cast::<Value>().write(VAL_TRUE);
        let raw = (&mut *iso as *mut Isolate).cast();
        assert_eq!(lithrt_reflect_global(raw, string(&x)), VAL_TRUE);
        assert_eq!(lithrt_reflect_global(raw, string(&y)), VAL_UNDEFINED);
        assert!(reflect_type(raw, TypeId(21)).is_none());
        assert!(reflect_type(raw, TypeId(u32::MAX)).is_none());
        let mut obj = object(22);
        let value = Value(ptr::addr_of_mut!(obj) as u64);
        assert_eq!(lithrt_reflect_class_name(raw, value).0, string(&y).0);
        assert!(instance_of_type(raw, value, TypeId(22)));
        obj.header.type_and_flags = 18;
        assert!(instance_of_type(raw, value, TypeId(22)));
        obj.header.type_and_flags = 17;
        assert!(!instance_of_type(raw, value, TypeId(22)));
        obj.header.type_and_flags = 16;
        assert!(!instance_of_type(raw, value, TypeId(22)));
        assert!(!instance_of_type(raw, value, TypeId(16)));
        obj.header.type_and_flags = 19;
        let closure = ObjectPtr::from_header(ptr::addr_of_mut!(obj.header));
        assert_eq!(lithrt_reflect_function_length(raw, closure), 3);
        assert_eq!(lithrt_reflect_function_name(raw, closure).0, string(&x).0);
        assert!(!instance_of_type(raw, VAL_TRUE, TypeId(22)));
    }
}
#[test]
fn keys_order_deletion_and_representations() {
    unsafe {
        let x = name(b'x');
        let y = name(b'y');
        let z = name(b'z');
        let mut program = Program::with_object_fields();
        let members = [
            field(string(&x), 1, 0, ptr::null()),
            field(string(&y), 2, 0, ptr::null()),
            field(string(&z), 0, MEMBER_METHOD | MEMBER_HIDDEN, ptr::null()),
        ];
        let ty = &mut program._types[22];
        ty.kind = ObjectKind::Object;
        ty.members = members.as_ptr();
        ty.member_count = 3;
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        enter(&mut *iso);
        let mut obj = object(22);
        let value = Value(ptr::addr_of_mut!(obj) as u64);
        let result = crate::object::ext::lithrt_object_own_keys((&mut iso.heap as *mut Heap).cast(), value, false, false, 0);
        let array = &*result.0.cast::<ArrayObject<Value>>();
        assert_eq!(
            slice::from_raw_parts(array.data, array.length as usize),
            [string(&x).value(), string(&y).value()]
        );
        // delete of a static slot: VAL_HOLE, gone from keys / has / get; without allocating ext
        let raw = (&mut *iso as *mut Isolate).cast();
        assert!(lithrt_reflect_has(raw, value, string(&x)));
        assert!(crate::object::ext::own_delete(&mut iso.heap, value, string(&x)));
        assert!(!lithrt_reflect_has(raw, value, string(&x)));
        assert_eq!(obj.slots[1].value, VAL_HOLE);
        assert_eq!(obj.slots[0].value, VAL_NULL);
        let result = crate::object::ext::lithrt_object_own_keys((&mut iso.heap as *mut Heap).cast(), value, false, false, 0);
        let array = &*result.0.cast::<ArrayObject<Value>>();
        assert_eq!(slice::from_raw_parts(array.data, array.length as usize), [string(&y).value()]);
        let mut out = VAL_HOLE;
        assert_eq!(
            lithrt_reflect_get(raw, value, string(&x), &mut out),
            STATUS_OK
        );
        assert_eq!(out, VAL_UNDEFINED);
        // names compare by content (string::equals); an ASCII-only text is always an ASCII string (the string invariant)
        let y2 = name(b'y');
        assert!(equal(string(&y), string(&y2)));
        let result = crate::object::ext::lithrt_object_own_keys((&mut iso.heap as *mut Heap).cast(), value, false, false, 0);
        let array = &*result.0.cast::<ArrayObject<Value>>();
        assert_eq!(array.length, 1);
        assert_eq!(*array.data, string(&y).value());
        // This object/order are stack fixtures; the real heap case is covered below.
    }
}
fn text<const N: usize>(bytes: [u8; N]) -> AsciiString<[u8; N]> {
    AsciiString {
        prefix: StringHeader {
            header: ObjectHeader {
                ref_count: IMMORTAL_COUNT,
                type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC,
            },
            length: N as u32,
            hash: 0,
        },
        bytes,
    }
}
#[test]
fn static_accessors_method_value_and_setter_exception() {
    unsafe {
        let x = name(b'x');
        let y = name(b'y');
        let z = name(b'z');
        let mut program = Program::with_object_fields();
        let get = MethodInfo { invoke: getter };
        let call = MethodInfo { invoke: method };
        let members = [
            field(string(&x), 0, MEMBER_METHOD | MEMBER_REFLECT, &call),
            field(string(&x), 0, MEMBER_GETTER | MEMBER_REFLECT, &get),
            field(string(&y), 0, MEMBER_SETTER | MEMBER_REFLECT, &call),
            field(string(&z), 0, MEMBER_GETTER, &get),
        ];
        program._types[22].kind = ObjectKind::Closure;
        program._types[22].statics = members.as_ptr();
        program._types[22].static_count = 4;
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        enter(&mut *iso);
        let raw = (&mut *iso as *mut Isolate).cast();
        let mut obj = object(22);
        let value = Value(ptr::addr_of_mut!(obj) as u64);
        let mut written = false;
        let mut out = VAL_HOLE;
        assert_eq!(
            lithrt_reflect_get(raw, value, string(&x), &mut out),
            STATUS_OK
        );
        assert_eq!(out, Value::number(7.0));
        assert_eq!(
            lithrt_reflect_set(raw, value, string(&y), VAL_TRUE, &mut written),
            STATUS_EXCEPTION
        );
        assert_eq!(iso.exception(), VAL_TRUE);
        out = VAL_HOLE;
        assert_eq!(
            lithrt_reflect_get(raw, value, string(&z), &mut out),
            STATUS_INVALID_ARGUMENT
        );
        assert_eq!(out, VAL_HOLE);
        assert_eq!(
            lithrt_reflect_get(raw, value, string(&y), &mut out),
            STATUS_OK
        );
        assert_eq!(out, VAL_UNDEFINED);
    }
}
#[test]
fn builtin_properties_and_utf8_names() {
    unsafe {
        let length = text(*b"length");
        let fname = text(*b"name");
        let title = name(b'f');
        let mut program = Program::with_object_fields();
        let function = FunctionInfo {
            name: string(&title),
            length: 5,
            flags: 0,
        };
        program._types[22].kind = ObjectKind::Closure;
        program._types[22].function = &function;
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        enter(&mut *iso);
        let raw = (&mut *iso as *mut Isolate).cast();
        let mut obj = object(22);
        let value = Value(ptr::addr_of_mut!(obj) as u64);
        let mut out = VAL_HOLE;
        assert_eq!(
            lithrt_reflect_get(raw, value, string(&length), &mut out),
            STATUS_OK
        );
        assert_eq!(out, Value::number(5.0));
        assert_eq!(
            lithrt_reflect_get(raw, value, string(&fname), &mut out),
            STATUS_OK
        );
        assert_eq!(out, string(&title).value());
        assert!(lithrt_reflect_has(raw, value, string(&fname)));
        assert_eq!(
            lithrt_reflect_get(raw, string(&length).value(), string(&length), &mut out),
            STATUS_OK
        );
        assert_eq!(out, Value::number(6.0));
        let wide = Utf16String {
            prefix: StringHeader {
                header: ObjectHeader {
                    ref_count: 0,
                    type_and_flags: TYPE_UTF16_STRING.0,
                },
                length: 2,
                hash: 0,
            },
            units: [0xd83du16, 0xde00],
        };
        let utf = Utf8String {
            prefix: StringHeader {
                header: ObjectHeader {
                    ref_count: 0,
                    type_and_flags: TYPE_UTF8_STRING.0,
                },
                length: 2,
                hash: 0,
            },
            byte_length: 4,
            reserved: 0,
            utf16: ObjectPtr::null(),
            bytes: [0xf0u8, 0x9f, 0x98, 0x80],
        };
        assert!(equal(
            ObjectPtr::from_header(ptr::addr_of!(wide.prefix.header).cast_mut()),
            ObjectPtr::from_header(ptr::addr_of!(utf.prefix.header).cast_mut())
        ));
    }
}
#[test]
fn keys_list_static_slots_then_ext_keys() {
    unsafe {
        let x = name(b'x');
        let y = name(b'y');
        let mut program = Program::with_object_fields();
        let members = [
            field(string(&x), 1, 0, ptr::null()),
            field(string(&y), 2, 0, ptr::null()),
        ];
        let ty = &mut program._types[22];
        ty.kind = ObjectKind::Object;
        ty.members = members.as_ptr();
        ty.member_count = 2;
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let raw = (&mut *iso as *mut Isolate).cast();
        enter(&mut *iso);
        let object = crate::object::slot::new(&mut iso.heap, TypeId(22), crate::gc::count::Birth::Normal);
        let value = Value(object as u64);
        let keys = |iso: &mut Isolate| {
            let keys = crate::object::ext::lithrt_object_own_keys((&mut iso.heap as *mut Heap).cast(), value, false, false, 0);
            let array = &*keys.0.cast::<ArrayObject<Value>>();
            slice::from_raw_parts(array.data, array.length as usize).to_vec()
        };
        assert_eq!(keys(&mut iso), [string(&x).value(), string(&y).value()]);
        assert!(lithrt_reflect_has(raw, value, string(&x)));
        assert!(crate::object::ext::own_delete(&mut iso.heap, value, string(&x)));
        assert!(!lithrt_reflect_has(raw, value, string(&x)));
        assert_eq!(keys(&mut iso), [string(&y).value()]);
        // A new key goes to ext. Restoring x keeps both static keys ahead of it.
        let z = name(b'z');
        assert!(crate::object::ext::own_set(&mut iso.heap, value, string(&z), VAL_FALSE));
        assert_eq!(keys(&mut iso), [string(&y).value(), string(&z).value()]);
        assert!(crate::object::ext::own_set(&mut iso.heap, value, string(&x), VAL_TRUE));
        assert!(lithrt_reflect_has(raw, value, string(&x)));
        assert_eq!(keys(&mut iso), [string(&x).value(), string(&y).value(), string(&z).value()]);
        assert!(!crate::object::ext::ext_has(&iso.heap, value, string(&x)));
        let mut out = VAL_HOLE;
        assert_eq!(lithrt_reflect_get((&mut *iso as *mut Isolate).cast(), value, string(&x), &mut out), STATUS_OK);
        assert_eq!(out, VAL_TRUE);
        // An instance inherits `constructor`: no row says which class value, so a read is refused, until the key is its own.
        let c = text(*b"constructor");
        assert!(lithrt_reflect_has(raw, value, string(&c)));
        assert_eq!(lithrt_reflect_get(raw, value, string(&c), &mut out), STATUS_INVALID_ARGUMENT);
        assert!(crate::object::ext::own_set(&mut iso.heap, value, string(&c), VAL_UNDEFINED));
        assert_eq!(lithrt_reflect_get(raw, value, string(&c), &mut out), STATUS_OK);
        assert_eq!(out, VAL_UNDEFINED);
    }
}

#[test]
fn opaque_class_name_returns_null_for_non_opaque_and_string_for_opaque() {
    unsafe {
        let mut program = Program::with_object_fields();
        let x = name(b'x');
        program._types[22].name = string(&x);
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let raw = (&mut *iso as *mut Isolate).cast();
        enter(&mut *iso);
        let mut obj = object(22);
        assert_eq!(lithrt_opaque_class_name(raw, Value(ptr::addr_of_mut!(obj) as u64)), VAL_NULL);
        assert_eq!(lithrt_opaque_class_name(raw, VAL_UNDEFINED), VAL_NULL);
        assert_eq!(lithrt_opaque_class_name(raw, Value::number(42.0)), VAL_NULL);
        unsafe extern "C" fn noop_trace(_: *mut NativeObject, _: *mut core::ffi::c_void, _: NativeVisitFn) {}
        unsafe extern "C" fn noop_drop(_: *mut NativeObject) {}
        let vtable = NativeVTable {
            type_id: ptr::null(),
            type_name: b"TestOpaque".as_ptr(),
            type_name_length: 10,
            size: core::mem::size_of::<NativeObject>(),
            align: core::mem::align_of::<NativeObject>(),
            data_offset: core::mem::size_of::<NativeObject>(),
            flags: 0,
            trace: noop_trace,
            drop: noop_drop,
            call: None,
        };
        let mut opaque = NativeObject {
            header: ObjectHeader {
                ref_count: IMMORTAL_COUNT,
                type_and_flags: TYPE_OPAQUE.0,
            },
            vtable: &vtable,
        };
        let res = lithrt_opaque_class_name(raw, Value(ptr::addr_of_mut!(opaque) as u64));
        assert!(res.is_heap_ref());
        let s = ObjectPtr::<StringHeader>::from_header(res.0 as *mut ObjectHeader);
        assert_eq!(crate::object::string::units(s.0.cast()).collect::<Vec<u16>>(), "TestOpaque".encode_utf16().collect::<Vec<u16>>());
    }
}
