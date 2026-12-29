use super::*;
use crate::{
    allocator::Allocator,
    gc::trace::{CompiledTrace, Trace, Visitor},
    heap::Mode,
    test_support::metadata::{blank_type, program_info},
};
use std::vec::Vec;

fn ty(kind: ObjectKind, kinds: &[SlotKind]) -> TypeInfo {
    TypeInfo {
        kind,
        slot_count: kinds.len() as u32,
        slot_kinds: kinds.as_ptr(),
        ..blank_type()
    }
}
fn program(types: &[TypeInfo]) -> ProgramInfo {
    program_info(types, &[])
}

#[test]
fn array_copies_keep_the_storage_kind_and_count_values() {
    unsafe {
        let info = program(&[]);
        let mut heap = Heap::new(Mode::Detached, &info);
        // copy_of keeps f64 storage (R11); the copy widens in place on its first non-number write
        let source = array::new(&mut heap, TYPE_NUMBER_ARRAY, 2, Birth::Normal);
        let value = Value::number(1.5);
        assert_eq!(array::set_boxed(&mut heap, source, 1, value), STATUS_OK);
        let copy = array::copy_of(&mut heap, source, 1, 2, Birth::Normal);
        assert_eq!((*copy).type_id(), TYPE_NUMBER_ARRAY);
        assert_eq!(array::get_boxed(copy, 0), Some(value));
        assert_eq!(array::set_boxed(&mut heap, copy, 0, VAL_NULL), STATUS_OK);
        assert_eq!((*copy).type_id(), TYPE_VALUE_ARRAY);
        assert_eq!(array::get_boxed(source, 1), Some(value));
        // Value copies count their elements
        let s = string::from_ascii(&mut heap, b"elem", Birth::Normal);
        let sv = Value::from_ptr(s);
        let source = array::new(&mut heap, TYPE_VALUE_ARRAY, 3, Birth::Normal);
        for i in 0..3 {
            assert_eq!(array::set_boxed(&mut heap, source, i, if i == 1 { sv } else { VAL_NULL }), STATUS_OK);
        }
        let before = (*s).header.ref_count;
        let copy = array::copy_of(&mut heap, source, 0, 3, Birth::Normal);
        assert_eq!((*copy).type_id(), TYPE_VALUE_ARRAY);
        assert_eq!(array::get_boxed(copy, 1), Some(sv));
        assert_eq!((*s).header.ref_count, before + 1);
        // overlapping same-kind copy (splice / copyWithin shape): memmove semantics, counts stay balanced
        assert_eq!(array::copy(&mut heap, source, 0, source, 1, 2), STATUS_OK);
        assert_eq!([array::get_boxed(source, 0), array::get_boxed(source, 1), array::get_boxed(source, 2)], [Some(sv), Some(VAL_NULL), Some(VAL_NULL)]);
        assert_eq!((*s).header.ref_count, before + 1);
        assert_eq!(array::copy(&mut heap, source, 1, source, 0, 2), STATUS_OK);
        assert_eq!([array::get_boxed(source, 0), array::get_boxed(source, 1), array::get_boxed(source, 2)], [Some(sv), Some(sv), Some(VAL_NULL)]);
        assert_eq!((*s).header.ref_count, before + 2);
        // mixed kinds: a number destination widens at the first non-number
        let numbers = array::new(&mut heap, TYPE_NUMBER_ARRAY, 2, Birth::Normal);
        assert_eq!(array::copy(&mut heap, numbers, 0, source, 1, 2), STATUS_OK);
        assert_eq!((*numbers).type_id(), TYPE_VALUE_ARRAY);
        assert_eq!(array::get_boxed(numbers, 0), Some(sv));
        assert_eq!((*s).header.ref_count, before + 3);
    }
}

#[test]
fn failed_get_or_insert_preserves_output() {
    unsafe {
        let info = program(&[]);
        let mut heap = Heap::new(Mode::Isolate, &info);
        let map = table::new(&mut heap, TYPE_MAP, Birth::Normal);
        (*map).next_position = u64::MAX;
        let mut out = VAL_FALSE;
        let status = table::lithrt_table_get_or_insert_number(
            ptr::addr_of_mut!(heap).cast(), ObjectPtr::from_header(map.cast()), 1.0, VAL_TRUE, &mut out,
        );
        assert_eq!(status, STATUS_OVERFLOW);
        assert_eq!((*map).size, 0);
        assert_eq!(out, VAL_FALSE);
    }
}

/// Plain objects are Map keys by identity; a deleted entry keeps its place with the key
/// VAL_HOLE, which is never accepted as a key, and is skipped by lookup, iteration and compaction.
#[test]
fn object_keys_by_identity_and_dead_entries() {
    unsafe {
        let kinds = [SlotKind::Value, SlotKind::Value];
        let types: Vec<_> = (0..22).map(|_| ty(ObjectKind::Object, &kinds)).collect();
        let info = program(&types);
        for mode in [Mode::Isolate, Mode::Detached] {
            let mut h = Heap::new(mode, &info);
            let a = Value::from_ptr(slot::new(&mut h, TypeId(21), Birth::Normal));
            let b = Value::from_ptr(slot::new(&mut h, TypeId(21), Birth::Normal));
            assert!(value::equals(a, a, false) && !value::equals(a, b, true));
            let t = table::new(&mut h, TYPE_MAP, Birth::Normal);
            assert_eq!(table::set(&mut h, t, a, VAL_TRUE), STATUS_OK);
            assert_eq!(table::set(&mut h, t, b, VAL_FALSE), STATUS_OK);
            assert_eq!(table::set(&mut h, t, VAL_UNDEFINED, VAL_NULL), STATUS_OK);
            assert_eq!((*t).size, 3);
            assert!(table::delete(&mut h, t, a));
            assert_eq!((*(*t).entries).key, VAL_HOLE);
            assert!(table::find(t, a).is_none());
            // VAL_HOLE is not a key: it neither finds the dead entry nor gets inserted
            assert!(table::find(t, VAL_HOLE).is_none());
            assert_ne!(table::set(&mut h, t, VAL_HOLE, VAL_TRUE), STATUS_OK);
            assert!(table::find(t, VAL_UNDEFINED).is_some());
            let mut cursor = TableCursor { next: 0, index: 0, generation: (*t).generation };
            let seen: Vec<Value> = core::iter::from_fn(|| table::next(t, &mut cursor).map(|e| e.key)).collect();
            assert_eq!(seen, [b, VAL_UNDEFINED]);
            // enough inserts to compact and index: the dead entry goes, the order stays
            for i in 0..10 {
                assert_eq!(table::set(&mut h, t, Value::from_f64(i as f64), VAL_TRUE), STATUS_OK);
            }
            assert!(table::delete(&mut h, t, Value::number(3.0)));
            table::compact(t).unwrap();
            assert_eq!((*t).tombstone_count, 0);
            assert_eq!((*t).length, (*t).size);
            assert_eq!((*(*t).entries).key, b);
            assert!(table::find(t, Value::number(9.0)).is_some() && table::find(t, Value::number(3.0)).is_none());
            table::clear(&mut h, t);
            table::dispose(t);
        }
    }
}

#[test]
fn a_new_cursor_does_not_walk_the_deleted_head_again() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, core::ptr::null());
        let t = table::new(&mut h, TYPE_SET, Birth::Normal);
        for i in 0..64 {
            table::set(&mut h, t, Value::number(i as f64), VAL_TRUE);
        }
        // fewer deletes than would compact: the head of the table stays dead
        for i in 1..=20 {
            assert!(table::delete(&mut h, t, Value::number((i - 1) as f64)));
            let mut cursor = TableCursor { next: 0, index: 0, generation: (*t).generation };
            assert_eq!(table::next(t, &mut cursor).map(|e| e.key), Some(Value::number(i as f64)));
            assert_eq!((*(*t).entries).value, Value::number(i as f64), "where the dead head ends");
        }
        table::clear(&mut h, t);
        table::dispose(t);
    }
}

#[test]
fn slot_objects_are_not_closures() {
    unsafe {
        let kinds = [SlotKind::Value; 5];
        let mut types: Vec<_> = (0..23).map(|_| ty(ObjectKind::Object, &kinds)).collect();
        types[22].kind = ObjectKind::Closure;
        let info = program(&types);
        for mode in [Mode::Isolate, Mode::Detached] {
            let mut h = Heap::new(mode, &info);
            let p = slot::new(&mut h, TypeId(21), Birth::Normal);
            assert_eq!((*p.add(1).cast::<Slot>()).value, VAL_NULL, "slot 0 is the unified Object's ext");
            assert!(slot::new(&mut h, TypeId(22), Birth::Normal).is_null());
        }
    }
}

#[test]
fn borrowed_variants_and_code_units() {
    unsafe {
        let mut h = Heap::detached();
        let a = string::from_ascii(&mut h, b"abcd", Birth::Normal);
        match string::variant(&*a).unwrap() {
            StringVariant::Ascii(s) => assert_eq!(&s.bytes, b"abcd"),
            _ => panic!(),
        }
        let b = string::from_utf16(&mut h, &[97, 233, 0xd800], Birth::Normal);
        match string::variant(&*b).unwrap() {
            StringVariant::Utf16(s) => assert_eq!(&s.units, &[97, 233, 0xd800]),
            _ => panic!(),
        }
        let c = string::from_utf8(&mut h, "a😀é".as_bytes(), Birth::Normal);
        match string::variant(&*c).unwrap() {
            StringVariant::Utf8(s) => assert_eq!(&s.bytes, "a😀é".as_bytes()),
            _ => panic!(),
        }
        for s in [a, b, c] {
            for (i, u) in string::units(s).enumerate() {
                assert_eq!(string::code_unit(s, i as u32), u as u32);
            }
            assert_eq!(string::code_unit(s, (*s).length), u32::MAX);
        }
        // copy_units: block paths (ASCII, UTF-16) and the UTF-8 iterator agree on
        // every window, including surrogate halves split by the window.
        for s in [a, b, c] {
            let all: Vec<u16> = string::units(s).collect();
            for start in 0..=all.len() {
                for count in 0..=all.len() - start {
                    let mut out = std::vec![0xffffu16; count];
                    let status = string::lithrt_string_copy_units(core::ptr::null_mut(), ObjectPtr::from_header(s.cast()), start as u32, count as u32, out.as_mut_ptr(), count as u32);
                    assert_eq!(status, STATUS_OK);
                    assert_eq!(out, all[start..start + count]);
                }
            }
            let mut out = [0u16; 8];
            assert_eq!(string::lithrt_string_copy_units(core::ptr::null_mut(), ObjectPtr::from_header(s.cast()), 1, all.len() as u32, out.as_mut_ptr(), 8), STATUS_INVALID_ARGUMENT);
        }
        string::flat(&mut h, c);
        assert_eq!(string::code_unit(c, 2), 0xde00);
        let a = array::new(&mut h, TYPE_NUMBER_ARRAY, 8, Birth::Normal);
        match array::variant(&*a).unwrap() {
            ArrayVariant::Number(v) => assert_eq!(v.capacity, 8),
            _ => panic!(),
        }
        assert!(array::variant(&*b.cast::<ObjectHeader>()).is_none());
    }
}

#[test]
fn both_heap_modes_array_growth_and_external_failure() {
    unsafe {
        unsafe extern "C" fn release(p: *mut core::ffi::c_void) {
            *p.cast::<u32>() += 1;
        }
        for mode in [Mode::Isolate, Mode::Detached] {
            let mut h = Heap::new(mode, ptr::null());
            let s = string::from_ascii(&mut h, b"xy", Birth::Normal); // a heap string (one unit is resident)
            let a =
                array::new(&mut h, TYPE_VALUE_ARRAY, 8, Birth::Normal).cast::<ArrayObject<Value>>();
            assert!((*a).storage.0.is_null());
            assert_eq!(array::fill(&mut h, a, Value::from_ptr(s), 0, 8), STATUS_OK);
            assert_eq!(array::push(&mut h, a, Value::from_ptr(s)), STATUS_OK);
            assert!(!(*a).storage.0.is_null());
            assert_eq!((*s).header.ref_count, 9);
            assert_eq!(array::set_length(&mut h, a.cast(), 0), STATUS_OK);
            assert_eq!((*s).header.ref_count, 0);
            assert_eq!(h.gc.zct.is_empty(), mode == Mode::Detached);
            let n = h.gc.zct.len();
            assert!(bytes::new(&mut h, usize::MAX, Birth::Normal).is_null());
            assert_eq!(h.gc.zct.len(), n);
            let mut calls = 0u32;
            let ext = ExternalBytes {
                data: ptr::null_mut(),
                length: 1,
                owner: ptr::addr_of_mut!(calls).cast(),
                release: Some(release),
            };
            assert!(bytes::from_external(&mut h, ext, Birth::Normal).is_null());
            assert_eq!(calls, 1);
            assert_eq!(h.gc.zct.len(), n);
        }
    }
}

// Exercise the exact hook composition G must install without editing its files.
struct ObjectTrace(CompiledTrace);
unsafe impl Trace for ObjectTrace {
    unsafe fn trace<V: Visitor>(&self, p: *mut ObjectHeader, v: &mut V) {
        if !trace::trace(p, v) {
            self.0.trace(p, v);
        }
    }
    unsafe fn dispose(&self, p: *mut ObjectHeader, a: &mut Allocator) {
        if !trace::dispose(p) {
            self.0.dispose(p, a);
        }
    }
}
#[test]
fn table_release_cascade_disposes_external_bytes_once() {
    unsafe {
        unsafe extern "C" fn release(p: *mut core::ffi::c_void) {
            *p.cast::<u32>() += 1;
        }
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let mut calls = 0u32;
        let mut data = [3u8; 8];
        let b = bytes::from_external(
            &mut h,
            ExternalBytes {
                data: data.as_mut_ptr(),
                length: 8,
                owner: ptr::addr_of_mut!(calls).cast(),
                release: Some(release),
            },
            Birth::Normal,
        );
        let key = string::from_ascii(&mut h, b"key", Birth::Normal);
        let t = table::new(&mut h, TYPE_MAP, Birth::Normal);
        table::set(&mut h, t, Value::from_ptr(key), Value::from_ptr(b));
        count::dispose(
            &mut h,
            t.cast(),
            &ObjectTrace(CompiledTrace::EMPTY),
            &crate::gc::roots::RootSnapshot::default(),
        );
        assert_eq!(calls, 1);
    }
}

#[test]
fn large_string_borrow_includes_dst_tail_padding() {
    unsafe {
        let mut h = Heap::detached();
        let ascii = string::from_ascii(&mut h, &std::vec![b'a'; 501], Birth::Normal);
        let wide = string::from_utf16(&mut h, &std::vec![233; 251], Birth::Normal);
        let mut bytes = std::vec![b'a'; 501];
        bytes.extend_from_slice("é".as_bytes());
        let utf8 = string::from_utf8(&mut h, &bytes, Birth::Normal);
        let flat = string::flat(&mut h, utf8);
        for s in [ascii, wide, utf8, flat] {
            assert_ne!((*s).header.type_and_flags & HF_LARGE_BLOCK, 0);
            let size = match string::variant(&*s).unwrap() {
                StringVariant::Ascii(v) => mem::size_of_val(v),
                StringVariant::Utf16(v) => mem::size_of_val(v),
                StringVariant::Utf8(v) => mem::size_of_val(v),
            };
            assert!(h.allocator.allocation_size(s.cast()) >= size);
        }
    }
}

#[test]
fn bytes_detached_query_distinguishes_empty_live_buffers() {
    unsafe {
        let mut h = Heap::detached();
        for length in [0, 16, 1024] {
            let p = bytes::new(&mut h, length, Birth::Normal);
            assert!(!p.is_null());
            assert!(!matches!((*p).source, BytesSource::Detached));
            assert_eq!((*p).length, length);
            let external = bytes::detach(&mut h, p).unwrap();
            assert!(matches!((*p).source, BytesSource::Detached));
            assert_eq!((*p).length, 0);
            let mut out = 99;
            assert_eq!(bytes::get::<u8>(p, 0, true, &mut out), STATUS_INVALID_ARGUMENT);
            assert_eq!(out, 99);
            if let Some(release) = external.release {
                release(external.owner);
            }
        }
    }
}
