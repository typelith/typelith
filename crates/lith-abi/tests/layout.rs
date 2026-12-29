use core::{
    mem::{align_of, size_of},
    ptr,
};
use lith_abi::*;

#[test]
fn empty_array_fits_one_cache_line() {
    assert_eq!(ARRAY_EMPTY_INLINE_CAP, 3);
    assert_eq!(size_of::<ArrayObject<Value>>() + ARRAY_EMPTY_INLINE_CAP as usize * size_of::<Value>(), 64);
}

#[test]
fn every_layout_has_an_independent_size_alignment_and_offset_expectation() {
    // 64-bit C ABI, shared by x86_64 and aarch64. Changes require an ABI review.
    let expected: &[(&str, usize, usize, &[usize])] = &[
        ("Status", 4, 4, &[0]),
        ("TypeId", 4, 4, &[0]),
        ("ObjectHeader", 8, 4, &[0, 4]),
        ("NativeObject", 16, 8, &[0, 8]),
        ("NativeVTable", 80, 8, &[0, 8, 16, 24, 32, 40, 48, 56, 64, 72]),
        ("Value", 8, 8, &[0]),
        ("Immediate", 8, 8, &[0]),
        ("Slot", 8, 8, &[0, 0, 0, 0, 0]),
        ("SlotKind", 1, 1, &[0]),
        ("ObjectKind", 4, 4, &[]),
        ("SlotObject", 8, 8, &[0, 8]),
        ("ClosureObject", 24, 8, &[0, 8, 16, 24]),
        ("StringHeader", 16, 4, &[0, 8, 12]),
        ("AsciiString", 16, 4, &[0, 16]),
        ("Utf16String", 16, 4, &[0, 16]),
        ("Utf8String", 32, 8, &[0, 16, 20, 24, 32]),
        ("StringVariant", 24, 8, &[0, 8, 8, 8]),
        ("ExternalBytes", 32, 8, &[0, 8, 16, 24]),
        ("BytesSource", 40, 8, &[0, 8, 8, 8]),
        ("BytesObject", 64, 8, &[0, 8, 16, 24]),
        ("ArrayObject<Value>", 40, 8, &[0, 8, 12, 16, 24, 32]),
        ("ArrayObject<JsFloat>", 40, 8, &[0, 8, 12, 16, 24, 32]),
        ("ArrayVariant", 16, 8, &[0, 8, 8]),
        ("TableEntry", 16, 8, &[0, 8]),
        ("TableCursor", 16, 8, &[0, 8, 12]),
        (
            "TableObject",
            96,
            8,
            &[0, 8, 16, 24, 28, 32, 36, 40, 72, 80, 88],
        ),
        ("CapturedValueObject", 16, 8, &[0, 8]),
        ("CapturedScalarObject", 16, 8, &[0, 8]),
        ("BigIntObject", 16, 8, &[0, 8, 12, 16]),
        ("MemberInfo", 56, 8, &[0, 8, 12, 16, 24, 32, 40, 48]),
        ("MethodInfo", 8, 8, &[0]),
        ("FunctionInfo", 16, 8, &[0, 8, 12]),
        (
            "TypeInfo",
            80,
            8,
            &[0, 4, 8, 16, 24, 32, 36, 40, 44, 48, 56, 64, 72],
        ),
        ("EntryInfo", 16, 8, &[0, 8]),
        ("ProgramInfo", 40, 8, &[0, 8, 16, 20, 24, 32]),
        ("PortId", 8, 8, &[0]),
        ("Message", 56, 8, &[0, 8, 16]),
        ("Payload", 40, 8, &[0, 8, 8, 8]),
        ("DetachedHandle", 8, 8, &[0]),
        ("Isolate", 24, 8, &[0, 8, 16, 24, 24, 24]),
        ("IsolateReference", 0, 1, &[0, 0]),
        ("Detached", 0, 1, &[0, 0]),
        ("Heap", 0, 1, &[0, 0]),
        ("ObjectPtr", 8, 8, &[0, 8]),
        ("TableIndex", 32, 8, &[0]),
    ];
    assert_eq!(ABI_LAYOUTS.len(), expected.len());
    for ((name, size, align, fields, _), (want, ws, wa, wo)) in ABI_LAYOUTS.iter().zip(expected) {
        assert_eq!(name, want);
        assert_eq!((size, align), (ws, wa), "{name}");
        assert_eq!(
            fields.iter().map(|f| f.1).collect::<Vec<_>>(),
            *wo,
            "{name}"
        );
    }
    assert_eq!(size_of::<ObjectPtr<AsciiString>>(), 8);
    assert_eq!(size_of::<ObjectPtr<SlotObject>>(), 8);
    assert_eq!(align_of::<ObjectPtr<SlotObject>>(), 8);
}

fn offset<T, U>(object: &T, field: &U) -> usize {
    field as *const U as usize - object as *const T as usize
}
fn tag<T>(value: &T) -> u32 {
    unsafe { ptr::read(value as *const T as *const u32) }
}
fn external() -> ExternalBytes {
    ExternalBytes {
        data: ptr::null_mut(),
        length: 17,
        owner: ptr::null_mut(),
        release: None,
    }
}
#[test]
fn tagged_enums_have_real_c_tags_and_payload_offsets() {
    assert_eq!(tag(&BytesSource::Inline), 0);
    assert_eq!(tag(&BytesSource::Detached), 3);
    let owned = BytesSource::Owned { capacity: 42 };
    if let BytesSource::Owned { capacity } = &owned {
        assert_eq!(offset(&owned, capacity), 8);
    }
    assert_eq!(tag(&owned), 1);
    let source = BytesSource::External(external());
    if let BytesSource::External(value) = &source {
        assert_eq!(offset(&source, value), 8);
    }
    assert_eq!(tag(&source), 2);
    let shared = BytesSource::Shared(external());
    if let BytesSource::Shared(value) = &shared {
        assert_eq!(offset(&shared, value), 8);
    }
    assert_eq!(tag(&shared), 4);
    let immediate = Payload::Immediate(Immediate::new(VAL_TRUE).unwrap());
    if let Payload::Immediate(value) = &immediate {
        assert_eq!(offset(&immediate, value), 8);
    }
    assert_eq!(tag(&immediate), 0);
    let bytes = Payload::Bytes(external());
    if let Payload::Bytes(value) = &bytes {
        assert_eq!(offset(&bytes, value), 8);
    }
    assert_eq!(tag(&bytes), 1);
    let detached = Payload::Detached(DetachedHandle(ptr::null_mut()));
    if let Payload::Detached(value) = &detached {
        assert_eq!(offset(&detached, value), 8);
    }
    assert_eq!(tag(&detached), 2);
    // Unsized coercions produce actual views, including fat-pointer metadata.
    let header = || StringHeader {
        header: ObjectHeader {
            ref_count: 0,
            type_and_flags: 1,
        },
        length: 0,
        hash: 0,
    };
    let ascii = AsciiString {
        prefix: header(),
        bytes: [],
    };
    let utf16 = Utf16String {
        prefix: header(),
        units: [],
    };
    let utf8 = Utf8String {
        prefix: header(),
        byte_length: 0,
        reserved: 0,
        utf16: ObjectPtr::null(),
        bytes: [],
    };
    for (i, s) in [
        StringVariant::Ascii(&ascii),
        StringVariant::Utf16(&utf16),
        StringVariant::Utf8(&utf8),
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(tag(s), i as u32);
        let o = match s {
            StringVariant::Ascii(p) => offset(s, p),
            StringVariant::Utf16(p) => offset(s, p),
            StringVariant::Utf8(p) => offset(s, p),
        };
        assert_eq!(o, 8);
    }
    fn array<T>() -> ArrayObject<T> {
        ArrayObject {
            header: ObjectHeader {
                ref_count: 0,
                type_and_flags: 0,
            },
            length: 0,
            capacity: 0,
            data: ptr::null_mut(),
            storage: ObjectPtr::null(),
            ext: VAL_NULL,
        }
    }
    let v = array();
    let n = array();
    for (i, a) in [
        ArrayVariant::Value(&v),
        ArrayVariant::Number(&n),
    ]
    .iter()
    .enumerate()
    {
        assert_eq!(tag(a), i as u32);
        let o = match a {
            ArrayVariant::Value(p) => offset(a, p),
            ArrayVariant::Number(p) => offset(a, p),
        };
        assert_eq!(o, 8);
    }
}
#[test]
fn value_encodings_and_immediate_restrictions_match_d163() {
    for n in [
        0.0,
        -0.0,
        1.0,
        -1.0,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::MIN,
        f64::MAX,
    ] {
        let v = Value::number(n);
        assert!(v.is_number());
        assert!(!v.is_heap_ref());
        assert_eq!(v.as_number().to_bits(), n.to_bits());
        assert!(Immediate::new(v).is_some());
    }
    for bits in [CANONICAL_NAN, 0xffff_ffff_ffff_ffff, 0x7ff0_0000_0000_0001] {
        assert_eq!(
            Value::number(f64::from_bits(bits)).as_number().to_bits(),
            CANONICAL_NAN
        );
    }
    for n in 0..=3 {
        assert_eq!(Immediate::new(Value(n)).unwrap().value().0, n);
    }
    for n in [4, 5, 4095, 4096, DOUBLE_OFFSET - 1] {
        assert!(Immediate::new(Value(n)).is_none());
    }
    assert!(Value(HEAP_REF_MIN).is_heap_ref());
    assert!(!Value(HEAP_REF_MIN - 1).is_heap_ref());
    let h = ObjectHeader {
        ref_count: IMMORTAL_COUNT,
        type_and_flags: HF_STATIC | HF_READ_ONLY | TYPE_UTF8_STRING.0,
    };
    assert_eq!(h.type_id().0, 3);
    assert_eq!(h.flags(), HF_STATIC | HF_READ_ONLY);
}
#[test]
fn hash_matches_link_name() {
    assert_ne!(LAYOUT_HASH, 0);
    assert_eq!(LAYOUT_HASH, calculate_layout_hash());
    assert_eq!(LAYOUT_SYMBOL, format!("lith_layout_v{LAYOUT_HASH:016x}"));
}
