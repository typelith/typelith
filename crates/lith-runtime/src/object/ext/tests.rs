use super::*;
use crate::heap::Mode;
use crate::test_support::metadata::{blank_type, program_info, StaticAscii};

const KINDS: [SlotKind; 5] = [SlotKind::Value, SlotKind::Value, SlotKind::Float64, SlotKind::Value, SlotKind::Value];

unsafe extern "C" fn accepts_null(_: *mut lith_abi::Heap, v: Value) -> bool {
    v == VAL_NULL
}

fn info(types: &[TypeInfo]) -> ProgramInfo {
    program_info(types, &[])
}
fn object_type() -> TypeInfo {
    TypeInfo {
        kind: ObjectKind::Object,
        slot_count: KINDS.len() as u32,
        slot_kinds: KINDS.as_ptr(),
        preorder: u32::MAX,
        preorder_end: u32::MAX,
        ..blank_type()
    }
}
unsafe fn s(h: &mut Heap, text: &str) -> ObjectPtr<StringHeader> {
    let p = string::from_ascii(h, text.as_bytes(), Birth::Normal);
    count::retain(Value::from_ptr(p));
    ObjectPtr::from_header(p.cast())
}
unsafe fn keys(h: &mut Heap, o: Value) -> std::vec::Vec<std::string::String> {
    let out = own_keys(h, o, Birth::Normal);
    (0..(*out).length as usize)
        .map(|i| string::units((*(*out).data.add(i)).as_ptr::<StringHeader>()).map(|u| u as u8 as char).collect())
        .collect()
}

#[test]
fn ext_holds_dynamic_keys_and_deletes_hole_static_slots() {
    unsafe {
        let mut types: std::vec::Vec<TypeInfo> = (0..22)
            .map(|i| TypeInfo { kind: if i == 21 { ObjectKind::Object } else { ObjectKind::Builtin }, ..object_type() })
            .collect();
        let program = info(&types);
        let mut h = Heap::new(Mode::Detached, &program);
        // members: a (Value), n (number), opt (Value), fixed (Value, non-configurable), m (method row)
        let [a, n, opt, fixed, m, x, ten, two] = ["a", "n", "opt", "fixed", "m", "x", "10", "2"].map(|t| s(&mut h, t));
        let members = [
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: a, slot: 1, flags: 0, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: n, slot: 2, flags: 0, method: ptr::null() },
            MemberInfo { accepts: Some(accepts_null), value: Value(0), getter: None, setter: None, name: opt, slot: 3, flags: 0, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: fixed, slot: 4, flags: MEMBER_NON_CONFIGURABLE, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: m, slot: 0, flags: MEMBER_METHOD | MEMBER_HIDDEN, method: ptr::null() },
        ];
        types[21].members = members.as_ptr();
        types[21].member_count = members.len() as u32;
        // A typed JSON reader omits missing optional fields after construction.
        let sparse = slot::new(&mut h, TypeId(21), Birth::Normal);
        let value = Value::from_ptr(sparse);
        count::retain(value);
        assert!(lithrt_object_omit_key((&mut h as *mut Heap).cast(), value, opt));
        assert_eq!(keys(&mut h, value), ["a", "n", "fixed"]);
        assert!(ext_table(&h, sparse, &types[21]).is_null());
        assert!(own_set(&mut h, value, opt, VAL_NULL));
        assert_eq!(keys(&mut h, value), ["a", "n", "opt", "fixed"]);
        assert!(ext_table(&h, sparse, &types[21]).is_null());
        assert!(own_delete(&mut h, value, opt));
        assert!(ext_table(&h, sparse, &types[21]).is_null());
        // DefineOwnProperty can shadow the method even though ordinary untyped writes cannot.
        assert!(lithrt_object_spread_set((&raw mut h).cast(), value, m, VAL_TRUE, u32::MAX));
        assert!(lithrt_object_shadows_any((&raw mut h).cast()));
        let mut other = Heap::new(Mode::Isolate, &program);
        assert!(!lithrt_object_shadows_any((&raw mut other).cast()));
        // Page attachment bypasses ext_put. Check the slow lookup before its fast-path guard.
        let plain = Value::from_ptr(slot::new(&mut h, TypeId(21), Birth::Normal));
        for key in [None, Some(x)] {
            if let Some(key) = key {
                assert!(ext_set(&mut h, plain, key, VAL_TRUE));
            }
            let copy = crate::detached::clone::clone_value(&mut h, plain, &[]).unwrap();
            let adopted = crate::gc::adopt::adopt(&mut other, copy).unwrap();
            assert_eq!(own_kind(&other, adopted, m), OWN_ABSENT);
            assert!(!lithrt_object_shadows_any((&raw mut other).cast()), "only a member's name shadows");
        }
        let copy = crate::detached::clone::clone_value(&mut h, value, &[]).unwrap();
        let adopted = crate::gc::adopt::adopt(&mut other, copy).unwrap();
        assert_eq!(own_kind(&other, adopted, m), OWN_DATA);
        assert_eq!(own_get(ptr::null_mut(), &other, adopted, m), VAL_TRUE);
        assert!(lithrt_object_shadows_any((&raw mut other).cast()));
        assert_eq!(own_kind(&h, value, m), OWN_DATA);
        assert_eq!(own_get(ptr::null_mut(), &h, value, m), VAL_TRUE);
        assert_eq!(get_property(ptr::null_mut(), &h, value, m), VAL_TRUE);
        assert_eq!(keys(&mut h, value), ["a", "n", "fixed", "m"]);
        assert!(own_delete(&mut h, value, m));
        assert_eq!(own_kind(&h, value, m), OWN_ABSENT);
        count::release(&mut h, value);
        let p = slot::new(&mut h, TypeId(21), Birth::Normal);
        let o = Value::from_ptr(p);
        count::retain(o);
        assert!(ext_table(&h, p, &types[21]).is_null());
        assert_eq!(own_get(ptr::null_mut(), &h, o, a), VAL_UNDEFINED);
        assert!(own_set(&mut h, o, a, VAL_TRUE));
        assert_eq!(own_get(ptr::null_mut(), &h, o, a), VAL_TRUE);
        assert!(!own_set(&mut h, o, n, VAL_TRUE), "a number slot takes numbers only");
        assert!(own_set(&mut h, o, n, Value::number(2.5)));
        assert_eq!(own_get(ptr::null_mut(), &h, o, n), Value::number(2.5));
        assert_eq!(own_kind(&h, o, m), OWN_ABSENT, "a class's method is not an own property");
        assert!(has_property(&h, o, m), "but the ToPrimitive probe sees it");
        assert!(!own_set(&mut h, o, m, VAL_TRUE));
        assert!(!ext_set(&mut h, o, m, VAL_TRUE));
        assert!(!own_set(&mut h, o, opt, VAL_TRUE));
        assert_eq!(keys(&mut h, o), ["a", "n", "opt", "fixed"]);
        // a dynamic key: ext appears, the static slots are untouched
        assert_eq!(ext_get(&h, o, x), VAL_UNDEFINED);
        assert!(ext_set(&mut h, o, x, VAL_FALSE));
        assert!(!ext_table(&h, p, &types[21]).is_null());
        let table = ext_table(&h, p, &types[21]);
        assert_eq!((*table).header.ref_count, 1);
        assert_eq!(own_get(ptr::null_mut(), &h, o, x), VAL_FALSE);
        assert!(ext_has(&h, o, x) && own_kind(&h, o, x) == OWN_DATA);
        // delete a static slot: VAL_HOLE, absent; reassignment restores the same slot
        assert!(own_delete(&mut h, o, opt));
        assert_eq!((*slot(p, 3)).value, VAL_HOLE);
        assert_eq!(own_kind(&h, o, opt), OWN_ABSENT);
        assert_eq!(own_get(ptr::null_mut(), &h, o, opt), VAL_UNDEFINED);
        assert!(own_delete(&mut h, o, opt), "deleting an absent key succeeds");
        assert!(!own_set(&mut h, o, opt, VAL_TRUE));
        assert!(own_set(&mut h, o, opt, VAL_NULL));
        assert_eq!((*slot(p, 3)).value, VAL_NULL);
        assert!(!ext_has(&h, o, opt));
        assert_eq!(own_get(ptr::null_mut(), &h, o, opt), VAL_NULL);
        assert!(own_set(&mut h, o, ten, VAL_TRUE) && own_set(&mut h, o, two, VAL_TRUE));
        assert_eq!(keys(&mut h, o), ["2", "10", "a", "n", "opt", "fixed", "x"]);
        // R11: entries in one call, in own-key order (the index keys first, then rows, then ext)
        let flat = own_entries(ptr::null_mut(), &mut h, o, Birth::Normal);
        let flat = core::slice::from_raw_parts((*flat).data, (*flat).length as usize);
        let text = |v: Value| string::units(v.as_ptr::<StringHeader>()).map(|u| u as u8 as char).collect::<std::string::String>();
        let got: std::vec::Vec<(std::string::String, Value)> = flat.chunks(2).map(|kv| (text(kv[0]), kv[1])).collect();
        let want = [("2", VAL_TRUE), ("10", VAL_TRUE), ("a", VAL_TRUE), ("n", Value::number(2.5)), ("opt", VAL_NULL), ("fixed", VAL_UNDEFINED), ("x", VAL_FALSE)];
        assert_eq!(got, want.map(|(k, v)| (k.to_string(), v)));
        // the restored slot can be deleted again; non-configurable / scalar / method rows stay
        assert!(own_delete(&mut h, o, opt));
        assert_eq!(own_kind(&h, o, opt), OWN_ABSENT);
        assert!(!own_delete(&mut h, o, fixed));
        assert!(!own_delete(&mut h, o, n));
        assert!(own_delete(&mut h, o, m), "deleting a class's method (not own) succeeds and changes nothing");
        assert!(has_property(&h, o, m));
        assert!(own_delete(&mut h, o, x));
        assert_eq!(keys(&mut h, o), ["2", "10", "a", "n", "fixed"]);
        // a deleted object field releases its value
        let v = s(&mut h, "value");
        assert!(own_set(&mut h, o, a, v.value()));
        let before = (*v.0).ref_count;
        assert!(own_delete(&mut h, o, a));
        assert_eq!((*v.0).ref_count, before - 1);
        // A string has no extension slot.
        let av = Value::from_ptr(string::from_ascii(&mut h, b"plain", Birth::Normal));
        assert!(!ext_set(&mut h, av, x, VAL_TRUE));
        assert_eq!(own_get(ptr::null_mut(), &h, av, x), VAL_UNDEFINED);
        assert_eq!(own_kind(&h, av, x), OWN_NOT_OBJECT);
    }
}

static GETTER_CALLS: core::sync::atomic::AtomicU32 = core::sync::atomic::AtomicU32::new(0);
unsafe extern "C" fn get_seven(_: *mut lith_abi::Isolate, _: Value) -> Value {
    GETTER_CALLS.fetch_add(1, core::sync::atomic::Ordering::Relaxed);
    Value::number(7.0)
}
unsafe extern "C" fn set_nothing(_: *mut lith_abi::Isolate, _: Value, _: Value) -> Value {
    VAL_UNDEFINED
}

#[test]
fn inherited_member_is_absent_reads_its_default_and_writing_creates_it() {
    unsafe {
        let mut types: std::vec::Vec<TypeInfo> = (0..22)
            .map(|i| TypeInfo { kind: if i == 21 { ObjectKind::Object } else { ObjectKind::Builtin }, ..object_type() })
            .collect();
        let program = info(&types);
        let mut h = Heap::new(Mode::Detached, &program);
        let [msg, other] = ["message", "other"].map(|t| s(&mut h, t));
        let dflt = s(&mut h, "dflt");
        let members = [
            MemberInfo { accepts: None, value: dflt.value(), getter: None, setter: None, name: msg, slot: 1, flags: MEMBER_INHERITED | MEMBER_NON_ENUMERABLE, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: other, slot: 3, flags: 0, method: ptr::null() },
        ];
        types[21].members = members.as_ptr();
        types[21].member_count = members.len() as u32;
        types[21].flags = TYPE_FLAG_INHERITED_SLOTS;
        let p = slot::new(&mut h, TypeId(21), Birth::Normal);
        let o = Value::from_ptr(p);
        count::retain(o);
        // absent: allocated as a hole; not own, not listed, `in` and property reads see the default
        assert_eq!((*slot(p, 1)).value, VAL_HOLE);
        assert_eq!(own_kind(&h, o, msg), OWN_INHERITED);
        assert_eq!(own_get(ptr::null_mut(), &h, o, msg), VAL_UNDEFINED);
        assert_eq!(get_property(ptr::null_mut(), &h, o, msg), dflt.value());
        assert_eq!(ext_get(&h, o, msg), dflt.value());
        assert!(has_property(&h, o, msg));
        assert_eq!(keys(&mut h, o), ["other"]);
        // writing creates the own property in its slot (no ext table), hidden from the enumerable keys by its flag
        let mine = s(&mut h, "mine");
        assert!(own_set(&mut h, o, msg, mine.value()));
        assert!(ext_table(&h, p, &types[21]).is_null());
        assert_eq!((*slot(p, 1)).value, mine.value());
        assert_eq!(own_kind(&h, o, msg), OWN_DATA);
        assert_eq!(own_get(ptr::null_mut(), &h, o, msg), mine.value());
        assert_eq!(keys(&mut h, o), ["other"]);
        // delete returns to the default
        assert!(own_delete(&mut h, o, msg));
        assert_eq!(own_kind(&h, o, msg), OWN_INHERITED);
        assert_eq!(get_property(ptr::null_mut(), &h, o, msg), dflt.value());
        // a member with an undefined Error default is simply absent: it reads undefined and is not on the prototype
        let opt = s(&mut h, "opt");
        let row = MemberInfo { accepts: None, value: VAL_UNDEFINED, getter: None, setter: None, name: opt, slot: 3, flags: MEMBER_INHERITED, method: ptr::null() };
        let members2 = [row];
        types[21].members = members2.as_ptr();
        types[21].member_count = 1;
        (*slot(p, 3)).value = VAL_HOLE;
        assert_eq!(own_kind(&h, o, opt), OWN_ABSENT);
        assert!(!has_property(&h, o, opt));
        assert_eq!(get_property(ptr::null_mut(), &h, o, opt), VAL_UNDEFINED);
    }
}

#[test]
fn literal_methods_accessors_and_the_probe() {
    unsafe {
        let mut types: std::vec::Vec<TypeInfo> = (0..22)
            .map(|i| TypeInfo { kind: if i == 21 { ObjectKind::Object } else { ObjectKind::Builtin }, ..object_type() })
            .collect();
        let program = info(&types);
        let mut h = Heap::new(Mode::Detached, &program);
        let [a, f, g, w, cm, missing] = ["a", "f", "g", "w", "toString", "nope"].map(|t| s(&mut h, t));
        let closure = s(&mut h, "stands for a static closure").value();
        // an object literal `{ a, f() {}, get g() {}, set w(v) {} }` and a class's hidden method toString
        let members = [
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: a, slot: 1, flags: 0, method: ptr::null() },
            MemberInfo { accepts: None, value: closure, getter: None, setter: None, name: f, slot: 0, flags: MEMBER_METHOD, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: Some(get_seven), setter: Some(set_nothing), name: g, slot: 0, flags: MEMBER_GETTER | MEMBER_SETTER, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: Some(set_nothing), name: w, slot: 0, flags: MEMBER_SETTER, method: ptr::null() },
            MemberInfo { accepts: None, value: closure, getter: None, setter: None, name: cm, slot: 0, flags: MEMBER_METHOD | MEMBER_HIDDEN, method: ptr::null() },
        ];
        types[21].members = members.as_ptr();
        types[21].member_count = members.len() as u32;
        let p = slot::new(&mut h, TypeId(21), Birth::Normal);
        let o = Value::from_ptr(p);
        count::retain(o);
        assert_eq!(keys(&mut h, o), ["a", "f", "g", "w"]);
        // R11: entries run the getter once, in key order; a setter-only property reads undefined
        GETTER_CALLS.store(0, core::sync::atomic::Ordering::Relaxed);
        let flat = own_entries(ptr::null_mut(), &mut h, o, Birth::Normal);
        let flat = core::slice::from_raw_parts((*flat).data, (*flat).length as usize);
        assert_eq!(flat, [a.value(), VAL_UNDEFINED, f.value(), closure, g.value(), Value::number(7.0), w.value(), VAL_UNDEFINED]);
        assert_eq!(GETTER_CALLS.load(core::sync::atomic::Ordering::Relaxed), 1);
        // descriptors never run a getter
        GETTER_CALLS.store(0, core::sync::atomic::Ordering::Relaxed);
        assert_eq!(own_kind(&h, o, a), OWN_DATA);
        assert_eq!(own_kind(&h, o, f), OWN_DATA);
        assert_eq!(own_kind(&h, o, g), OWN_GETTER | OWN_SETTER);
        assert_eq!(own_kind(&h, o, w), OWN_SETTER);
        assert_eq!(own_kind(&h, o, cm), OWN_ABSENT);
        assert_eq!(own_kind(&h, o, missing), OWN_ABSENT);
        assert_eq!(GETTER_CALLS.load(core::sync::atomic::Ordering::Relaxed), 0);
        // own reads: the method value, the getter (once), a setter-only property reads undefined, a hidden row is not own
        assert_eq!(own_get(ptr::null_mut(), &h, o, f), closure);
        assert_eq!(own_get(ptr::null_mut(), &h, o, g), Value::number(7.0));
        assert_eq!(GETTER_CALLS.load(core::sync::atomic::Ordering::Relaxed), 1);
        assert_eq!(own_get(ptr::null_mut(), &h, o, w), VAL_UNDEFINED);
        assert_eq!(own_get(ptr::null_mut(), &h, o, cm), VAL_UNDEFINED);
        // the probe sees the class's method too
        assert!(has_property(&h, o, cm) && has_property(&h, o, g) && !has_property(&h, o, missing));
        assert_eq!(get_property(ptr::null_mut(), &h, o, cm), closure);
        assert_eq!(get_property(ptr::null_mut(), &h, o, missing), VAL_UNDEFINED);
        // methods and accessors without an isolate are not written by own_set, nor deleted
        assert!(!own_set(&mut h, o, f, VAL_TRUE) && !own_set(&mut h, o, g, VAL_TRUE));
        assert!(!own_delete(&mut h, o, f) && !own_delete(&mut h, o, g));
        // the class name: none for an object literal
        assert_eq!(class_name(&mut h, o), VAL_UNDEFINED);
        assert_eq!(class_name(&mut h, Value::number(1.0)), VAL_UNDEFINED);
    }
}

#[test]
fn set_property_invokes_setters_and_propagates_exceptions() {
    struct SetterLog {
        calls: std::vec::Vec<(Value, Value)>,
    }
    unsafe extern "C" fn record_set(iso: *mut lith_abi::Isolate, receiver: Value, value: Value) -> Value {
        let log = &mut *iso.cast::<SetterLog>();
        log.calls.push((receiver, value));
        VAL_UNDEFINED
    }
    unsafe extern "C" fn throw_set(_: *mut lith_abi::Isolate, _: Value, _: Value) -> Value {
        VAL_EXCEPTION
    }
    unsafe {
        let mut types: std::vec::Vec<TypeInfo> = (0..22)
            .map(|i| TypeInfo { kind: if i == 21 { ObjectKind::Object } else { ObjectKind::Builtin }, ..object_type() })
            .collect();
        let program = info(&types);
        let mut h = Heap::new(Mode::Detached, &program);
        let [s_own, s_hidden, s_throw, g_only] = ["s_own", "s_hidden", "s_throw", "g_only"].map(|t| s(&mut h, t));
        let members = [
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: Some(record_set), name: s_own, slot: 0, flags: MEMBER_SETTER, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: Some(get_seven), setter: Some(record_set), name: s_hidden, slot: 0, flags: MEMBER_GETTER | MEMBER_SETTER | MEMBER_HIDDEN, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: Some(throw_set), name: s_throw, slot: 0, flags: MEMBER_SETTER, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: Some(get_seven), setter: None, name: g_only, slot: 0, flags: MEMBER_GETTER, method: ptr::null() },
        ];
        types[21].members = members.as_ptr();
        types[21].member_count = members.len() as u32;
        let p = slot::new(&mut h, TypeId(21), Birth::Normal);
        let o = Value::from_ptr(p);
        count::retain(o);
        let mut log = SetterLog { calls: std::vec::Vec::new() };
        let iso = (&raw mut log).cast::<lith_abi::Isolate>();
        // own setter and class-prototype (hidden) setter both run
        assert_eq!(set_property(iso, &mut h, o, s_own, Value::number(4.0)), Ok(true));
        assert_eq!(set_property(iso, &mut h, o, s_hidden, Value::number(9.0)), Ok(true));
        assert_eq!(log.calls, [(o, Value::number(4.0)), (o, Value::number(9.0))]);
        // getter-only rejects without exception; throwing setter propagates STATUS_EXCEPTION
        assert_eq!(set_property(iso, &mut h, o, g_only, Value::number(1.0)), Ok(false));
        assert_eq!(set_property(iso, &mut h, o, s_throw, Value::number(1.0)), Err(STATUS_EXCEPTION));
        // read_only names exactly the writes that answer false without a setter call (getter-only, frozen)
        let extra = s(&mut h, "extra");
        let read_only = |heap: &Heap, object, key| typed_of(heap, object)
            .is_some_and(|(p, ty)| super::read_only(p, find(ty, key)));
        assert!(has_writable_property(&h, o, s_hidden) && !has_writable_property(&h, o, extra));
        assert!(read_only(&h, o, g_only) && !read_only(&h, o, s_own) && !read_only(&h, o, s_hidden) && !read_only(&h, o, extra));
        assert!(!read_only(&h, Value::number(1.0), g_only));
        // frozen object still invokes its setter, while rejecting new data keys
        (*p).type_and_flags |= HF_READ_ONLY;
        assert_eq!(set_property(iso, &mut h, o, s_own, Value::number(11.0)), Ok(true));
        assert_eq!(log.calls.last(), Some(&(o, Value::number(11.0))));
        assert_eq!(set_property(iso, &mut h, o, extra, VAL_TRUE), Ok(false));
        assert!(read_only(&h, o, extra) && read_only(&h, o, g_only) && !read_only(&h, o, s_own) && !read_only(&h, o, s_hidden));
    }
}

#[test]
fn class_name_comes_from_the_type_row() {
    unsafe {
        let mut types: std::vec::Vec<TypeInfo> = (0..23)
            .map(|i| TypeInfo { kind: if i >= 21 { ObjectKind::Object } else { ObjectKind::Builtin }, ..object_type() })
            .collect();
        let program = info(&types);
        let mut h = Heap::new(Mode::Detached, &program);
        let point = s(&mut h, "Point");
        types[21].name = point;
        types[22].name = s(&mut h, "Object");
        types[22].flags = TYPE_FLAG_ANONYMOUS;
        let a = Value::from_ptr(slot::new(&mut h, TypeId(21), Birth::Normal));
        let b = Value::from_ptr(slot::new(&mut h, TypeId(22), Birth::Normal));
        assert_eq!(class_name(&mut h, a), point.value());
        assert_eq!(class_name(&mut h, b), VAL_UNDEFINED);
    }
}

/// An opaque handle's class name is made on the heap the caller passes (the test thread enters no isolate)
/// (it used to come from the thread-local isolate and was undefined here).
#[test]
fn opaque_class_name_uses_the_passed_heap() {
    unsafe {
        unsafe extern "C" fn noop_trace(_: *mut NativeObject, _: *mut core::ffi::c_void, _: NativeVisitFn) {}
        unsafe extern "C" fn noop_drop(_: *mut NativeObject) {}
        let program = info(&[]);
        let mut h = Heap::new(Mode::Detached, &program);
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
            header: ObjectHeader { ref_count: IMMORTAL_COUNT, type_and_flags: TYPE_OPAQUE.0 },
            vtable: &vtable,
        };
        let name = class_name(&mut h, Value::from_ptr(ptr::addr_of_mut!(opaque)));
        assert!(name.is_heap_ref());
        assert!(crate::object::string::equals(name.as_ptr::<StringHeader>(), s(&mut h, "TestOpaque").0.cast()));
    }
}

#[test]
fn index_rank_boundaries() {
    unsafe {
        let types: std::vec::Vec<TypeInfo> = (0..21).map(|_| TypeInfo { kind: ObjectKind::Builtin, ..object_type() }).collect();
        let program = info(&types);
        let mut h = Heap::new(Mode::Detached, &program);
        for (text, want) in [
            ("0", 0),
            ("12", 12),
            ("4294967294", 4294967294),
            ("4294967295", u64::MAX),
            ("4294967296", u64::MAX),
            ("00", u64::MAX),
            ("01", u64::MAX),
            ("-1", u64::MAX),
            ("1.0", u64::MAX),
            ("", u64::MAX),
            ("x", u64::MAX),
        ] {
            assert_eq!(rank(s(&mut h, text).value()), want, "{text}");
        }
        assert_eq!(rank(Value::number(1.0)), u64::MAX);
    }
}

#[test]
fn entries_recheck_slots_and_ext_after_getter() {
    struct Context {
        heap: *mut Heap,
        remove: ObjectPtr<StringHeader>,
        clear: ObjectPtr<StringHeader>,
    }
    unsafe extern "C" fn edit(ctx: *mut lith_abi::Isolate, object: Value) -> Value {
        let ctx = &mut *ctx.cast::<Context>();
        let heap = &mut *ctx.heap;
        if !own_delete(heap, object, ctx.remove) || !own_set(heap, object, ctx.clear, VAL_UNDEFINED) {
            return VAL_EXCEPTION;
        }
        VAL_TRUE
    }
    unsafe {
        let mut types: std::vec::Vec<_> = (0..22).map(|_| object_type()).collect();
        let program = info(&types);
        let mut h = Heap::new(Mode::Detached, &program);
        let [get, field, extra] = ["get", "field", "extra"].map(|k| s(&mut h, k));
        let members = [
            MemberInfo { accepts: None, value: Value(0), getter: Some(edit), setter: None, name: get, slot: 0, flags: MEMBER_GETTER, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: field, slot: 1, flags: 0, method: ptr::null() },
        ];
        types[21].members = members.as_ptr();
        types[21].member_count = 2;
        for (remove, clear) in [(field, extra), (extra, field)] {
            let o = Value::from_ptr(slot::new(&mut h, TypeId(21), Birth::Normal));
            assert!(own_set(&mut h, o, field, VAL_TRUE) && own_set(&mut h, o, extra, VAL_TRUE));
            let mut ctx = Context { heap: &raw mut h, remove, clear };
            let flat = own_entries((&raw mut ctx).cast(), &mut h, o, Birth::NoZct);
            assert!(!flat.is_null());
            assert_eq!(core::slice::from_raw_parts((*flat).data, (*flat).length as usize),
                       [get.value(), VAL_TRUE, clear.value(), VAL_UNDEFINED]);
        }
    }
}

#[test]
fn own_entries_reclaims_partial_output_after_getter_exception() {
    use crate::gc::{collect::{collect_with_roots, Strength}, roots::Roots, trace::CompiledTrace};

    unsafe extern "C" fn throws(_: *mut lith_abi::Isolate, _: Value) -> Value {
        VAL_EXCEPTION
    }

    unsafe {
        let mut types = (0..22).map(|_| object_type()).collect::<std::vec::Vec<_>>();
        let program = info(&types);
        let mut h = Heap::new(Mode::Isolate, &program);
        let [first, second, value] = ["first", "second", "value"].map(|k| s(&mut h, k));
        let members = [
            MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: first, slot: 1, flags: 0, method: ptr::null() },
            MemberInfo { accepts: None, value: Value(0), getter: Some(throws), setter: None, name: second, slot: 0, flags: MEMBER_GETTER, method: ptr::null() },
        ];
        types[21].members = members.as_ptr();
        types[21].member_count = 2;
        let object = Value::from_ptr(slot::new(&mut h, TypeId(21), Birth::Normal));
        count::retain(object);
        assert!(own_set(&mut h, object, first, value.value()));
        let counts = || [(*first.0).ref_count, (*second.0).ref_count, (*value.0).ref_count];
        let before = counts();
        let trace = CompiledTrace::root(&program);
        for birth in [Birth::NoZct, Birth::Normal] {
            assert!(own_entries(ptr::null_mut(), &mut h, object, birth).is_null());
            assert_eq!((*value.0).ref_count, before[2] + 1, "first entry was written");
            let roots = Roots::from_words(&mut h, &[]);
            collect_with_roots(&mut h, &trace, Strength::Zct, roots);
            assert_eq!(counts(), before);
        }
    }
}

#[test]
fn closure_ext_is_traced_and_static_identity_is_isolate_local() {
    use crate::gc::{
        collect::{collect_with_roots, Strength},
        roots::Roots,
        trace::{CompiledTrace, Trace, Visitor},
    };
    use crate::isolate::Isolate;
    use std::sync::{Arc, Barrier};

    struct Edges(Vec<Value>);
    unsafe impl Visitor for Edges {
        unsafe fn visit(&mut self, slot: *mut Value) {
            self.0.push(*slot);
        }
    }

    static STATIC: ObjectHeader = ObjectHeader {
        ref_count: IMMORTAL_COUNT,
        type_and_flags: 22 | HF_STATIC | HF_READ_ONLY,
    };
    const GLOBAL_KINDS: [SlotKind; 2] = [SlotKind::Value, SlotKind::Value];
    const CLOSURE_KINDS: [SlotKind; 2] = [SlotKind::None, SlotKind::Value];
    const CLOSURE_STATICS: [MemberInfo; 1] = [MemberInfo {
        name: ObjectPtr::null(),
        slot: 1,
        flags: MEMBER_GLOBAL | MEMBER_HIDDEN | MEMBER_NON_ENUMERABLE,
        method: ptr::null(),
        accepts: None,
        value: Value(0),
        getter: None,
        setter: None,
    }];
    const ENTRIES: [EntryInfo; 1] = [EntryInfo {
        name: ObjectPtr::null(),
        globals_type: TypeId(21),
    }];

    struct StaticProgram {
        _types: Vec<TypeInfo>,
        info: ProgramInfo,
    }
    unsafe impl Send for StaticProgram {}
    unsafe impl Sync for StaticProgram {}

    let mut types: Vec<TypeInfo> = (0..23)
        .map(|i| match i {
            21 => TypeInfo {
                kind: ObjectKind::Globals,
                slot_count: GLOBAL_KINDS.len() as u32,
                slot_kinds: GLOBAL_KINDS.as_ptr(),
                ..object_type()
            },
            22 => TypeInfo {
                kind: ObjectKind::Closure,
                slot_count: CLOSURE_KINDS.len() as u32,
                slot_kinds: CLOSURE_KINDS.as_ptr(),
                static_count: CLOSURE_STATICS.len() as u32,
                statics: CLOSURE_STATICS.as_ptr(),
                ..object_type()
            },
            _ => TypeInfo { kind: ObjectKind::Builtin, ..object_type() },
        })
        .collect();
    let program = Arc::new(StaticProgram {
        info: program_info(&types, &ENTRIES),
        _types: std::mem::take(&mut types),
    });

    // Two concurrent OS-thread Isolates share the exact same STATIC closure header in .rodata
    // while storing independent own-property tables in their own per-Isolate Globals slot 1.
    let barrier = Arc::new(Barrier::new(2));
    let mut handles = Vec::new();
    for (tid, my_val, expected_tag) in [(0usize, VAL_TRUE, "iso-a"), (1usize, VAL_FALSE, "iso-b")] {
        let prog = Arc::clone(&program);
        let bar = Arc::clone(&barrier);
        handles.push(std::thread::spawn(move || unsafe {
            let mut iso = Isolate::new(&prog.info, 0).expect("create isolate");
            let shared = Value::from_ptr(ptr::addr_of!(STATIC));
            let key = s(&mut iso.heap, "label");
            let payload_key = s(&mut iso.heap, "payload");
            // Uninitialized global slot yields no ext table and empty keys.
            assert_eq!(ext_get(&iso.heap, shared, key), VAL_UNDEFINED);
            assert!(keys(&mut iso.heap, shared).is_empty());

            // Write thread-distinct values, synchronize while both isolates are live.
            assert!(own_set(&mut iso.heap, shared, key, my_val));
            let payload = string::from_ascii(&mut iso.heap, expected_tag.as_bytes(), Birth::Normal);
            assert!(own_set(&mut iso.heap, shared, payload_key, Value::from_ptr(payload)));
            bar.wait();

            // Verify zero cross-contamination across isolates.
            assert_eq!(ext_get(&iso.heap, shared, key), my_val);
            assert_eq!(own_get(ptr::null_mut(), &iso.heap, shared, key), my_val);
            assert_eq!(keys(&mut iso.heap, shared), ["label", "payload"]);
            assert_eq!(STATIC.type_and_flags, 22 | HF_STATIC | HF_READ_ONLY);

            // Verify the ext table sits in this isolate's Globals slot 1 and is traced through its Globals row.
            let table = (*iso.heap.globals.add(1)).value;
            assert!(table.is_heap_ref());
            let mut edges = Edges(Vec::new());
            let trace = CompiledTrace::root(&prog.info);
            trace.trace(iso.globals.0, &mut edges);
            assert_eq!(edges.0, [VAL_UNDEFINED, table]);

            // Full GC preserves the ext table and its stored heap payload while reachable from Globals.
            let roots = Roots::from_words(&mut iso.heap, &[]);
            collect_with_roots(&mut iso.heap, &trace, Strength::Full, roots);
            let got = own_get(ptr::null_mut(), &iso.heap, shared, payload_key);
            assert_eq!(got, Value::from_ptr(payload));
            assert!(iso.heap.allocator.objects().any(|p| p == payload.cast()));

            // Deleting the property drops the reference; Full GC reclaims the payload.
            assert!(own_delete(&mut iso.heap, shared, payload_key));
            assert_eq!(own_kind(&iso.heap, shared, payload_key), OWN_ABSENT);
            let roots = Roots::from_words(&mut iso.heap, &[]);
            collect_with_roots(&mut iso.heap, &trace, Strength::Full, roots);
            assert!(!iso.heap.allocator.objects().any(|p| p == payload.cast()));

            // Deleting and re-adding the static closure key works cleanly.
            assert!(own_delete(&mut iso.heap, shared, key));
            assert_eq!(own_kind(&iso.heap, shared, key), OWN_ABSENT);
            assert!(keys(&mut iso.heap, shared).is_empty());
            assert!(own_delete(&mut iso.heap, shared, key), "absent closure key deletion succeeds");
            assert!(own_set(&mut iso.heap, shared, key, if tid == 0 { VAL_FALSE } else { VAL_TRUE }));
            bar.wait();
            if tid == 0 {
                lithrt_object_freeze((&raw mut iso.heap).cast(), shared);
            }
            assert_eq!(lithrt_object_is_frozen((&raw mut iso.heap).cast(), shared), tid == 0);
            bar.wait();
            assert_eq!(own_set(&mut iso.heap, shared, key, my_val), tid != 0);
            assert_eq!(own_delete(&mut iso.heap, shared, key), tid != 0);
            // Isolate drops cleanly on its owner thread, releasing globals and ext table.
            drop(iso);
        }));
    }
    for h in handles {
        h.join().expect("isolate thread completed cleanly");
    }

    // Detached heap without Isolate globals cleanly rejects static closure writes while
    // heap-allocated closures still use their inline ClosureObject.ext slot.
    let mut detached = Heap::new(Mode::Detached, &program.info);
    unsafe {
        let shared = Value::from_ptr(ptr::addr_of!(STATIC));
        let key = s(&mut detached, "label");
        assert!(!own_set(&mut detached, shared, key, VAL_TRUE));
        assert_eq!(ext_get(&detached, shared, key), VAL_UNDEFINED);

        let p = count::allocate_slots(&mut detached, TypeId(22), 2, Birth::Normal);
        slot(p, 1).write(Slot { value: VAL_NULL });
        let closure = Value::from_ptr(p);
        let other_key = s(&mut detached, "other");
        assert!(own_set(&mut detached, closure, other_key, VAL_FALSE));
        let table = (*slot(p, 1)).value;
        assert!(table.is_heap_ref());
        let mut edges = Edges(Vec::new());
        CompiledTrace::root(&program.info).trace(p, &mut edges);
        assert_eq!(edges.0, [table]);
        assert!(own_delete(&mut detached, closure, other_key));
        assert_eq!(own_kind(&detached, closure, other_key), OWN_ABSENT);
        assert_eq!(own_get(ptr::null_mut(), &detached, closure, other_key), VAL_UNDEFINED);
        assert!(keys(&mut detached, closure).is_empty());
    }
}

#[test]
fn inherited_static_ownership_is_metadata_only() {
    let inherited = MemberInfo { accepts: None, value: Value(0), getter: None, setter: None,
        name: ObjectPtr::null(), slot: u32::MAX, flags: MEMBER_GLOBAL | MEMBER_HIDDEN, method: ptr::null() };
    assert!(!own(&inherited));
    assert!(own(&MemberInfo { flags: MEMBER_GLOBAL, ..inherited }));
}

#[test]
fn bare_record_supports_all_ext_operations_and_freeze() {
    unsafe {
        let types: std::vec::Vec<TypeInfo> = (0..21)
            .map(|_| TypeInfo { kind: ObjectKind::Builtin, ..object_type() })
            .collect();
        let program = info(&types);
        let mut h = Heap::new(Mode::Detached, &program);
        let rec = table::new(&mut h, TYPE_RECORD, Birth::Normal);
        let o = Value::from_ptr(rec);
        count::retain(o);
        let [a, b, ten, two, missing] = ["a", "b", "10", "2", "missing"].map(|t| s(&mut h, t));

        // Empty bare TYPE_RECORD
        assert!(keys(&mut h, o).is_empty());
        assert_eq!(ext_get(&h, o, a), VAL_UNDEFINED);
        assert!(!ext_has(&h, o, a));
        assert_eq!(own_kind(&h, o, a), OWN_ABSENT);
        assert_eq!(own_get(ptr::null_mut(), &h, o, a), VAL_UNDEFINED);
        assert!(!has_property(&h, o, a));
        assert_eq!(get_property(ptr::null_mut(), &h, o, a), VAL_UNDEFINED);
        assert_eq!(class_name(&mut h, o), VAL_UNDEFINED);

        // Set / get / has / own_kind / own_keys / own_entries (with canonical array index ordering)
        assert!(lithrt_object_ext_set((&raw mut h).cast(), o, a, Value::number(1.0)));
        assert!(own_set(&mut h, o, ten, VAL_TRUE));
        assert!(own_set(&mut h, o, b, VAL_FALSE));
        assert!(own_set(&mut h, o, two, Value::number(2.0)));
        assert_eq!(lithrt_object_ext_get((&raw mut h).cast(), o, a), Value::number(1.0));
        assert!(lithrt_object_ext_has((&raw mut h).cast(), o, a));
        assert!(!lithrt_object_ext_has((&raw mut h).cast(), o, missing));
        assert_eq!(own_kind(&h, o, b), OWN_DATA);
        assert_eq!(own_get(ptr::null_mut(), &h, o, b), VAL_FALSE);
        assert!(has_property(&h, o, two));
        assert_eq!(get_property(ptr::null_mut(), &h, o, two), Value::number(2.0));
        assert_eq!(keys(&mut h, o), ["2", "10", "a", "b"]);

        let flat = own_entries(ptr::null_mut(), &mut h, o, Birth::Normal);
        let flat_slice = core::slice::from_raw_parts((*flat).data, (*flat).length as usize);
        let text = |v: Value| string::units(v.as_ptr::<StringHeader>()).map(|u| u as u8 as char).collect::<std::string::String>();
        let got: std::vec::Vec<(std::string::String, Value)> = flat_slice.chunks(2).map(|kv| (text(kv[0]), kv[1])).collect();
        assert_eq!(
            got,
            [
                ("2".to_string(), Value::number(2.0)),
                ("10".to_string(), VAL_TRUE),
                ("a".to_string(), Value::number(1.0)),
                ("b".to_string(), VAL_FALSE),
            ]
        );

        // Overwrite existing key preserves order; delete + re-add moves key to end
        assert!(own_set(&mut h, o, a, Value::number(42.0)));
        assert_eq!(ext_get(&h, o, a), Value::number(42.0));
        assert_eq!(keys(&mut h, o), ["2", "10", "a", "b"]);
        assert!(own_delete(&mut h, o, a));
        assert!(!ext_has(&h, o, a));
        assert_eq!(own_kind(&h, o, a), OWN_ABSENT);
        assert!(own_delete(&mut h, o, missing), "deleting absent key succeeds");
        assert!(own_set(&mut h, o, a, Value::number(99.0)));
        assert_eq!(keys(&mut h, o), ["2", "10", "b", "a"]);

        // Freezing blocks set and delete while keeping reads working
        assert!(!lithrt_object_is_frozen((&raw mut h).cast(), o));
        lithrt_object_freeze((&raw mut h).cast(), o);
        assert!(lithrt_object_is_frozen((&raw mut h).cast(), o));
        assert!(lithrt_object_is_frozen((&raw mut h).cast(), a.value()));
        assert!(lithrt_object_is_frozen((&raw mut h).cast(), Value::number(1.0)));
        assert!(!own_set(&mut h, o, a, Value::number(0.0)));
        assert!(!lithrt_object_ext_set((&raw mut h).cast(), o, missing, VAL_TRUE));
        assert!(!own_delete(&mut h, o, a));
        assert!(own_delete(&mut h, o, missing), "an absent key stays absent");
        assert_eq!(ext_get(&h, o, a), Value::number(99.0));
    }
}

#[test]
fn adopt_foreign_anon_with_nested_anon_and_sab_typed_array_accessible_via_ext() {
    use crate::{detached::clone::clone_value, gc::adopt::adopt};

    static NAME_BUFFER_STATE: StaticAscii<11> = StaticAscii::new(*b"BufferState");
    static NAME_SAB: StaticAscii<17> = StaticAscii::new(*b"SharedArrayBuffer");
    static NAME_TA_STATE: StaticAscii<15> = StaticAscii::new(*b"TypedArrayState");
    static NAME_U8: StaticAscii<10> = StaticAscii::new(*b"Uint8Array");
    static KEY_KIND: StaticAscii<4> = StaticAscii::new(*b"kind");
    static KEY_ENV_ID: StaticAscii<5> = StaticAscii::new(*b"envId");
    static KEY_NESTED: StaticAscii<6> = StaticAscii::new(*b"nested");
    static KEY_BACKING: StaticAscii<7> = StaticAscii::new(*b"backing");
    static KEY_SAB: StaticAscii<3> = StaticAscii::new(*b"sab");
    static KEY_FLAG: StaticAscii<4> = StaticAscii::new(*b"flag");
    static VAL_INIT: StaticAscii<4> = StaticAscii::new(*b"init");

    const KINDS_2V: [SlotKind; 2] = [SlotKind::Value, SlotKind::Value];
    const KINDS_TAS: [SlotKind; 6] = [
        SlotKind::Value, SlotKind::Value, SlotKind::Value,
        SlotKind::Float64, SlotKind::Float64, SlotKind::Float64,
    ];
    const KINDS_TA: [SlotKind; 5] = [
        SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Int32, SlotKind::Int32,
    ];
    const KINDS_OUTER: [SlotKind; 5] = [
        SlotKind::Value, SlotKind::Value, SlotKind::Float64, SlotKind::Value, SlotKind::Value,
    ];
    const KINDS_INNER: [SlotKind; 3] = [SlotKind::Value, SlotKind::Value, SlotKind::Boolean];

    let inner_members = [
        MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: KEY_SAB.ptr(), slot: 1, flags: 0, method: ptr::null() },
        MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: KEY_FLAG.ptr(), slot: 2, flags: 0, method: ptr::null() },
    ];
    let outer_members = [
        MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: KEY_KIND.ptr(), slot: 1, flags: 0, method: ptr::null() },
        MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: KEY_ENV_ID.ptr(), slot: 2, flags: 0, method: ptr::null() },
        MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: KEY_NESTED.ptr(), slot: 3, flags: 0, method: ptr::null() },
        MemberInfo { accepts: None, value: Value(0), getter: None, setter: None, name: KEY_BACKING.ptr(), slot: 4, flags: 0, method: ptr::null() },
    ];

    let builtin = || TypeInfo { kind: ObjectKind::Builtin, slot_count: 0, slot_kinds: ptr::null(), ..object_type() };
    let mut src_types: std::vec::Vec<TypeInfo> = (0..28).map(|_| builtin()).collect();
    src_types[22] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_BUFFER_STATE.ptr(), ..builtin() };
    src_types[23] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SHARED_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SAB.ptr(), ..builtin() };
    src_types[24] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 6, slot_kinds: KINDS_TAS.as_ptr(), name: NAME_TA_STATE.ptr(), ..builtin() };
    src_types[25] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_TYPED_ARRAY << TYPE_STD_BRAND_SHIFT, slot_count: 5, slot_kinds: KINDS_TA.as_ptr(), name: NAME_U8.ptr(), ..builtin() };
    src_types[26] = TypeInfo { kind: ObjectKind::Object, flags: TYPE_FLAG_ANONYMOUS, slot_count: 3, slot_kinds: KINDS_INNER.as_ptr(), member_count: inner_members.len() as u32, members: inner_members.as_ptr(), ..builtin() };
    src_types[27] = TypeInfo { kind: ObjectKind::Object, flags: TYPE_FLAG_ANONYMOUS, slot_count: 5, slot_kinds: KINDS_OUTER.as_ptr(), member_count: outer_members.len() as u32, members: outer_members.as_ptr(), ..builtin() };

    // Distinct destination ProgramInfo with different TypeIds for SAB/Uint8Array and NO anonymous shapes for msg.
    let mut dst_types: std::vec::Vec<TypeInfo> = (0..30).map(|_| builtin()).collect();
    dst_types[26] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_TYPED_ARRAY << TYPE_STD_BRAND_SHIFT, slot_count: 5, slot_kinds: KINDS_TA.as_ptr(), name: NAME_U8.ptr(), ..builtin() };
    dst_types[27] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 6, slot_kinds: KINDS_TAS.as_ptr(), name: NAME_TA_STATE.ptr(), ..builtin() };
    dst_types[28] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_SHARED_ARRAY_BUFFER << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_SAB.ptr(), ..builtin() };
    dst_types[29] = TypeInfo { kind: ObjectKind::Object, flags: STD_BRAND_STD_STATE << TYPE_STD_BRAND_SHIFT, slot_count: 2, slot_kinds: KINDS_2V.as_ptr(), name: NAME_BUFFER_STATE.ptr(), ..builtin() };
    // Give the synthetic branded classes real data rows, including private backing fields.
    let fields = [KEY_BACKING.ptr(), KEY_SAB.ptr(), KEY_ENV_ID.ptr(), KEY_KIND.ptr(), KEY_FLAG.ptr()];
    let mut rows = fields.map(|name| MemberInfo {
        name, slot: 0, flags: MEMBER_HIDDEN, method: ptr::null(), accepts: None,
        value: VAL_UNDEFINED, getter: None, setter: None,
    });
    for (i, row) in rows.iter_mut().enumerate() {
        row.slot = i as u32 + 1;
    }
    for ty in src_types.iter_mut().chain(dst_types.iter_mut()) {
        if ty.flags & TYPE_STD_BRAND_MASK != 0 {
            ty.members = rows.as_ptr();
            ty.member_count = ty.slot_count - 1;
        }
    }

    let src_program = info(&src_types);
    let dst_program = info(&dst_types);

    let mut src_heap = Heap::new(Mode::Isolate, &src_program);
    let mut dst_heap = Heap::new(Mode::Isolate, &dst_program);

    unsafe {
        let sab_bytes = shared::new_shared(&mut src_heap, 16, Birth::NoZct);
        *(*sab_bytes).data = 0x5A;
        let orig_ptr = (*sab_bytes).data;

        let sab_state = slot::new(&mut src_heap, TypeId(22), Birth::NoZct);
        slot(sab_state, 1).write(Slot { value: Value::from_ptr(sab_bytes) });
        count::retain(Value::from_ptr(sab_bytes));
        let sab = slot::new(&mut src_heap, TypeId(23), Birth::NoZct);
        slot(sab, 1).write(Slot { value: Value::from_ptr(sab_state) });
        count::retain(Value::from_ptr(sab_state));

        let ta_state = slot::new(&mut src_heap, TypeId(24), Birth::NoZct);
        slot(ta_state, 1).write(Slot { value: Value::from_ptr(sab_bytes) });
        count::retain(Value::from_ptr(sab_bytes));
        slot(ta_state, 2).write(Slot { value: Value::from_ptr(sab) });
        count::retain(Value::from_ptr(sab));
        slot(ta_state, 3).write(Slot { number: 0.0 });
        slot(ta_state, 4).write(Slot { number: 16.0 });
        slot(ta_state, 5).write(Slot { number: 0.0 });
        let u8_arr = slot::new(&mut src_heap, TypeId(25), Birth::NoZct);
        slot(u8_arr, 1).write(Slot { value: Value::from_ptr(sab_bytes) });
        count::retain(Value::from_ptr(sab_bytes));
        slot(u8_arr, 2).write(Slot { value: Value::from_ptr(ta_state) });
        count::retain(Value::from_ptr(ta_state));
        slot(u8_arr, 3).write(Slot { int32: 0 });
        slot(u8_arr, 4).write(Slot { int32: 16 });

        let inner = slot::new(&mut src_heap, TypeId(26), Birth::NoZct);
        slot(inner, 1).write(Slot { value: Value::from_ptr(sab) });
        count::retain(Value::from_ptr(sab));
        slot(inner, 2).write(Slot { boolean: 1 });

        let outer = slot::new(&mut src_heap, TypeId(27), Birth::NoZct);
        slot(outer, 1).write(Slot { value: VAL_INIT.ptr().value() });
        slot(outer, 2).write(Slot { number: 3.0 });
        slot(outer, 3).write(Slot { value: Value::from_ptr(inner) });
        count::retain(Value::from_ptr(inner));
        slot(outer, 4).write(Slot { value: Value::from_ptr(u8_arr) });
        count::retain(Value::from_ptr(u8_arr));

        let detached = clone_value(&mut src_heap, Value::from_ptr(outer), &[]).unwrap();
        let adopted = adopt(&mut dst_heap, detached).unwrap();
        count::retain(adopted);
        assert_eq!((*adopted.as_ptr::<ObjectHeader>()).type_id(), TYPE_RECORD);

        // Read every property through ext.rs entrypoints (the exact paths hit by compiled @lith_pg/@lith_ph/@lith_ps & Object.keys)
        let [k_kind, k_env, k_nested, k_backing, k_sab, k_flag, k_extra] =
            ["kind", "envId", "nested", "backing", "sab", "flag", "extra"].map(|t| s(&mut dst_heap, t));

        assert_eq!(keys(&mut dst_heap, adopted), ["kind", "envId", "nested", "backing"]);
        assert!(lithrt_object_ext_has((&raw mut dst_heap).cast(), adopted, k_kind));
        assert!(!lithrt_object_ext_has((&raw mut dst_heap).cast(), adopted, k_extra));

        let kind_v = lithrt_object_ext_get((&raw mut dst_heap).cast(), adopted, k_kind);
        assert!(value::is_string(kind_v));
        assert!(string::equals(kind_v.as_ptr::<StringHeader>(), VAL_INIT.ptr().0.cast()));
        assert_eq!(lithrt_object_ext_get((&raw mut dst_heap).cast(), adopted, k_env), Value::number(3.0));

        // Nested anonymous object is also a TYPE_RECORD accessible via ext.rs, holding the zero-copy SharedArrayBuffer
        let nested_v = lithrt_object_ext_get((&raw mut dst_heap).cast(), adopted, k_nested);
        assert_eq!((*nested_v.as_ptr::<ObjectHeader>()).type_id(), TYPE_RECORD);
        assert_eq!(keys(&mut dst_heap, nested_v), ["sab", "flag"]);
        assert_eq!(lithrt_object_ext_get((&raw mut dst_heap).cast(), nested_v, k_flag), VAL_TRUE);

        let dst_sab = lithrt_object_ext_get((&raw mut dst_heap).cast(), nested_v, k_sab).as_ptr::<ObjectHeader>();
        assert_eq!((*dst_sab).type_id(), TypeId(28));
        let dst_u8 = lithrt_object_ext_get((&raw mut dst_heap).cast(), adopted, k_backing).as_ptr::<ObjectHeader>();
        assert_eq!((*dst_u8).type_id(), TypeId(26));
        let dst_u8_bytes = (*slot(dst_u8, 1)).value.as_ptr::<BytesObject>();
        assert_eq!((*dst_u8_bytes).data, orig_ptr);
        assert_eq!(*(*dst_u8_bytes).data, 0x5A);

        // Mutating the adopted TYPE_RECORD via lithrt_object_ext_set works and updates own_keys
        assert!(lithrt_object_ext_set((&raw mut dst_heap).cast(), adopted, k_extra, Value::number(77.0)));
        assert_eq!(lithrt_object_ext_get((&raw mut dst_heap).cast(), adopted, k_extra), Value::number(77.0));
        assert_eq!(keys(&mut dst_heap, adopted), ["kind", "envId", "nested", "backing", "extra"]);
    }
}

#[test]
fn array_extensions_are_lazy_and_survive_message_cloning() {
    use crate::{detached::clone::clone_value, gc::adopt::adopt};
    unsafe {
        // Builtin-only graphs attach directly even across programs. A generated object forces
        // foreign adoption to transcode the array and its table through Pending::Array.
        let tid = TYPE_FIRST_GENERATED;
        let mut types: std::vec::Vec<_> = (0..tid.0).map(|_| RECORD_TYPE).collect();
        types.push(TypeInfo { flags: TYPE_FLAG_ANONYMOUS, ..object_type() });
        let src = info(&types);
        // Every program has the rows of the built-in types.
        let dst = info(&types[..tid.0 as usize]);
        let mut h = Heap::new(Mode::Isolate, &src);
        let key = s(&mut h, "self");
        let payload = s(&mut h, "payload");
        let child = Value::from_ptr(slot::new(&mut h, tid, Birth::Normal));
        for id in [TYPE_NUMBER_ARRAY, TYPE_VALUE_ARRAY] {
            for n in 0..=3 {
                let before = h.allocator.allocation_requests;
                let a = count::allocate_array(&mut h, id, n, Birth::Normal).cast::<ArrayObject<Value>>();
                let v = Value::from_ptr(a);
                assert_eq!(h.allocator.allocation_size(a.cast()), 64);
                assert_eq!((*a).ext, VAL_NULL);
                assert!((*a).storage.0.is_null());
                assert_eq!(ext_get(&h, v, key), VAL_UNDEFINED);
                assert!(!ext_has(&h, v, key));
                assert_eq!(h.allocator.allocation_requests, before + 1);
                assert!(ext_set(&mut h, v, key, v));
                assert_eq!((*a).header.ref_count, 1);
                assert!(ext_set(&mut h, v, payload, child));
                for (program, child_type) in [(&src, tid), (&dst, TYPE_RECORD)] {
                    let mut target = Heap::new(Mode::Isolate, program);
                    let detached = clone_value(&mut h, v, &[]).unwrap();
                    let copy = adopt(&mut target, detached).unwrap();
                    assert_ne!(copy, v);
                    assert_eq!(keys(&mut target, copy), ["self", "payload"]);
                    let cloned = ext_get(&target, copy, payload);
                    assert!(cloned.is_heap_ref() && cloned != child);
                    assert_eq!((*cloned.as_ptr::<ObjectHeader>()).type_id(), child_type);
                    assert_eq!(ext_get(&target, copy, key), copy);
                    assert_eq!((*copy.as_ptr::<ObjectHeader>()).ref_count, 1);
                    assert!(own_delete(&mut target, copy, key));
                    let table = (*copy.as_ptr::<ArrayObject<Value>>()).ext.as_ptr::<ObjectHeader>();
                    assert_eq!((*table).ref_count, 1);
                    let mut roots=crate::gc::roots::RootSnapshot::default();
                    roots.mark(table);
                    crate::gc::collect::collect_with_roots(&mut target,&crate::gc::trace::CompiledTrace::root(program),crate::gc::collect::Strength::Zct,roots);
                    assert_eq!((*table).ref_count, 0);
                }
            }
        }
    }
}

#[cfg(debug_assertions)]
#[test]
#[should_panic(expected = "type_info_has_static_member")]
fn ext_rejects_a_static_slot_even_for_undefined() {
    put_static_key_in_ext(VAL_NULL);
}

#[cfg(debug_assertions)]
#[test]
#[should_panic(expected = "type_info_has_static_member")]
fn ext_rejects_a_deleted_static_slot() {
    put_static_key_in_ext(VAL_HOLE);
}

#[cfg(debug_assertions)]
fn put_static_key_in_ext(initial: Value) {
    unsafe {
        let mut h = Heap::new(Mode::Detached, ptr::null());
        let key = s(&mut h, "field");
        let member = MemberInfo {
            name: key, slot: 1, flags: 0, accepts: None, value: VAL_NULL,
            getter: None, setter: None, method: ptr::null(),
        };
        let ty = TypeInfo { members: &member, member_count: 1, ..object_type() };
        let p = count::allocate_slots(&mut h, TypeId(21), ty.slot_count, Birth::Normal);
        (*slot(p, 1)).value = initial;
        ext_put(&mut h, p, &ty, key, VAL_UNDEFINED, ty.member_count);
    }
}

#[test]
fn hot_field_uses_actual_codec_and_distinguishes_absence_from_undefined() {
    unsafe {
        let mut types: std::vec::Vec<TypeInfo> = (0..23).map(|_| object_type()).collect();
        let program = info(&types);
        let mut h = Heap::new(Mode::Detached, &program);
        let x = s(&mut h, "x");
        let added = s(&mut h, "added");
        let data = |name, slot| MemberInfo {
            name, slot, flags: 0, method: ptr::null(), accepts: None,
            value: VAL_UNDEFINED, getter: None, setter: None,
        };
        let deleted = s(&mut h, "deleted");
        let old = [data(x, 2), data(deleted, 1)];
        let new = [data(x, 1), data(added, 3), data(deleted, 4)];
        types[21].members = old.as_ptr();
        types[21].member_count = old.len() as u32;
        types[22].members = new.as_ptr();
        types[22].member_count = new.len() as u32;
        let p = slot::new(&mut h, TypeId(21), Birth::Normal);
        count::retain(Value::from_ptr(p));
        let n = Value::number(4.5);
        assert!(write(&mut h, &types[21], p, 2, n));
        let lens = |heap: &mut Heap, key, store, value| {
            hot::lith_hot_field((heap as *mut Heap).cast(), p, TypeId(22), key, 0, store, value)
        };
        assert_eq!(lens(&mut h, x, 0, VAL_HOLE), n);
        assert_eq!(lens(&mut h, x, 1, VAL_FALSE), VAL_EXCEPTION);
        assert_eq!(read(&types[21], p, 2), n, "failed write mutated a Float64 slot");
        assert_eq!(lens(&mut h, added, 0, VAL_HOLE), VAL_EXCEPTION);
        assert_eq!(lens(&mut h, added, 0, VAL_UNDEFINED), VAL_UNDEFINED);
        assert!(!ext_has(&h, Value::from_ptr(p), added));
        assert_eq!(lens(&mut h, added, 1, VAL_UNDEFINED), VAL_UNDEFINED);
        assert_eq!(lens(&mut h, added, 0, n), VAL_UNDEFINED);
        // A deleted static field still owns its original slot across generations.
        assert!(write(&mut h, &types[21], p, 1, VAL_HOLE));
        assert_eq!(lens(&mut h, deleted, 0, VAL_UNDEFINED), VAL_UNDEFINED);
        assert_eq!(read(&types[21], p, 1), VAL_HOLE);
        assert_eq!(lens(&mut h, deleted, 1, n), n);
        assert_eq!(read(&types[21], p, 1), n);
        assert!(!ext_has(&h, Value::from_ptr(p), deleted));
        assert!(write(&mut h, &types[21], p, 1, VAL_HOLE));
        assert_eq!(lens(&mut h, deleted, 0, n), n);
        assert_eq!(read(&types[21], p, 1), n);
        assert!(!ext_has(&h, Value::from_ptr(p), deleted));
        // Inject a wrong lens. A duplicate slot must not permit reading x
        // through the offset of an unrelated field or falling back to ext.
        let ambiguous = [data(x, 2), data(added, 2)];
        types[21].members = ambiguous.as_ptr();
        types[21].member_count = 2;
        assert_eq!(lens(&mut h, x, 0, n), VAL_EXCEPTION);
        assert_eq!(lens(&mut h, added, 1, n), VAL_EXCEPTION);
        assert_eq!(read(&types[21], p, 2), n);
        // Object.freeze: a private slot (its number is given) is still written, a public one is not.
        types[21].members = old.as_ptr();
        types[22].slot_kinds = types[21].slot_kinds;
        (*p).type_and_flags |= HF_READ_ONLY;
        let six = Value::number(6.0);
        for (private_slot, store, value, result) in [(2, 1, six, six), (2, 0, VAL_HOLE, six), (0, 1, n, VAL_EXCEPTION)] {
            assert_eq!(hot::lith_hot_field((&mut h as *mut Heap).cast(), p, TypeId(22), x, private_slot, store, value), result);
        }
        assert_eq!(read(&types[21], p, 2), six);
    }
}

#[test]
fn extension_hint_rechecks_receiver_and_deleted_key() {
    unsafe {
        let mut h = Heap::detached();
        let [a, b, c] = ["a", "b", "c"].map(|t| s(&mut h, t));
        let [x, y] = [(), ()].map(|_| Value::from_ptr(table::new(&mut h, TYPE_RECORD, Birth::Normal)));
        for (o, keys) in [(x, [a, b, c]), (y, [b, c, a])] {
            count::retain(o);
            for (i, k) in keys.into_iter().enumerate() {
                assert!(ext_set(&mut h, o, k, Value::from_f64(i as f64)));
            }
        }
        assert_eq!(ext_get(&h, x, a), Value::number(0.0));
        assert_eq!(ext_get(&h, y, a), Value::number(2.0));
        assert!(own_delete(&mut h, y, a));
        assert_eq!(ext_get(&h, y, a), VAL_UNDEFINED);
        assert!(ext_set(&mut h, y, a, VAL_TRUE));
        assert_eq!(ext_get(&h, y, a), VAL_TRUE);
        assert_eq!(ext_get(&h, x, a), Value::number(0.0));
    }
}

#[test]
fn ext_keys_oom() {
    unsafe {
        let mut h = Heap::detached();
        let record = Value::from_ptr(table::new(&mut h, TYPE_RECORD, Birth::Normal));
        h.fail_allocations = true;
        assert_eq!(lithrt_object_ext_keys((&raw mut h).cast(), record), VAL_NULL);
    }
}
