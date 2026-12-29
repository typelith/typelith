//! String operations against a code-unit reference model and compiler hash vectors.
use super::*;
use std::{string::String, vec::Vec};
use crate::text::{case, encoding};
use core::cmp::Ordering;

/// WTF-8 of `units`; `split` spells each surrogate pair as two 3-byte surrogates (non-canonical, accepted by `from_utf8`).
fn wtf8(units: &[u16], split: bool) -> Vec<u8> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < units.len() {
        let width = if split { 1 } else { encoding::code_point_at(units, i).unwrap().1 };
        let mut b = [0u8; 4];
        let n = encoding::utf16_to_utf8(&units[i..i + width], &mut b).unwrap();
        out.extend_from_slice(&b[..n]);
        i += width;
    }
    out
}
fn ref_hash(u: &[u16]) -> u32 {
    let mut h = 2166136261u32;
    for &x in u {
        h = (h ^ x as u32).wrapping_mul(16777619);
    }
    if h == 0 {
        1
    } else {
        h
    }
}
fn ref_index_of(s: &[u16], n: &[u16], start: usize) -> i32 {
    let start = start.min(s.len());
    if n.is_empty() {
        return start as i32;
    }
    (start..=s.len().saturating_sub(n.len()))
        .find(|&i| i + n.len() <= s.len() && s[i..i + n.len()] == *n)
        .map_or(-1, |i| i as i32)
}
fn ref_case(u: &[u16], upper: bool) -> Vec<u16> {
    let n = if upper { case::upper_len(u) } else { case::lower_len(u) };
    let mut out = std::vec![0; n];
    if upper {
        case::to_upper(u, &mut out);
    } else {
        case::to_lower(u, &mut out);
    }
    out
}
unsafe fn all_units(s: *mut StringHeader) -> Vec<u16> {
    string::units(s).collect()
}
/// The representation invariant: ASCII exactly when every unit is.
unsafe fn check_repr(s: *mut StringHeader, what: &str) {
    let u = all_units(s);
    assert_eq!(u.len(), (*s).length as usize, "{what}: length");
    let ascii = u.iter().all(|&x| x < 0x80);
    assert_eq!((*s).header.type_id() == TYPE_ASCII_STRING, ascii, "{what}: representation of {u:x?}");
}
/// A static (immortal, read-only) string in leaked memory, as the compiler emits literals; `utf8` makes a static
/// Utf8String (no cache can be attached).
unsafe fn leak_static(u: &[u16], utf8: bool) -> *mut StringHeader {
    let ascii = u.iter().all(|&x| x < 0x80);
    let words = std::vec![0u64; 8 + u.len()].leak();
    let p = words.as_mut_ptr().cast::<u8>();
    let flags = HF_STATIC | HF_READ_ONLY;
    let s = p.cast::<StringHeader>();
    (*s).header.ref_count = IMMORTAL_COUNT;
    (*s).length = u.len() as u32;
    (*s).hash = 0;
    if ascii {
        (*s).header.type_and_flags = TYPE_ASCII_STRING.0 | flags;
        for (i, &x) in u.iter().enumerate() {
            *p.add(16 + i) = x as u8;
        }
    } else if utf8 {
        let bytes = wtf8(u, false);
        let w = std::vec![0u64; 8 + bytes.len()].leak();
        let q = w.as_mut_ptr().cast::<Utf8String<[u8; 0]>>();
        (*q).prefix.header.ref_count = IMMORTAL_COUNT;
        (*q).prefix.header.type_and_flags = TYPE_UTF8_STRING.0 | flags;
        (*q).prefix.length = u.len() as u32;
        (*q).byte_length = bytes.len() as u32;
        ptr::copy_nonoverlapping(bytes.as_ptr(), q.add(1).cast::<u8>(), bytes.len());
        return q.cast();
    } else {
        (*s).header.type_and_flags = TYPE_UTF16_STRING.0 | flags;
        ptr::copy_nonoverlapping(u.as_ptr(), p.add(16).cast::<u16>(), u.len());
    }
    s
}

#[test]
fn string_ops_match_the_reference() {
    unsafe {
        let mut h = Heap::detached();
        let hp: *mut lith_abi::Heap = (&mut h as *mut Heap).cast();
        let long_ascii: String = "ab".repeat(150) + "abc";
        let long_wide: String = "aé".repeat(120) + "aéb";
        let mut texts: Vec<Vec<u16>> = [
            "", "a", "x", "\u{7f}", "abc", "aaaaab", "aaab", "é", "a😀é", "😀", "\0x", "ΣΣ", "straße", "İ", "ı", "\u{212a}",
            "한국", "aé", "éa", "ab",
        ]
        .iter()
        .map(|s| s.encode_utf16().collect())
        .collect();
        texts.push(std::vec![0xd800]);
        texts.push(std::vec![0xdc00]);
        texts.push(std::vec![0x61, 0xdc00, 0xd800, 0x62]);
        texts.push(long_ascii.encode_utf16().collect());
        texts.push(long_wide.encode_utf16().collect());
        // a repetitive text and needle push the unit search past its budget into KMP
        let mut rep: Vec<u16> = std::vec![0xe9; 400];
        rep.push(0x62);
        texts.push(rep);
        texts.push([std::vec![0xe9u16; 40], std::vec![0x62]].concat());
        // first and last units match everywhere: the block search exhausts its budget and continues with KMP
        let wall: String = "a".repeat(300) + "b" + &"a".repeat(20);
        texts.push(wall.encode_utf16().collect());
        texts.push(("a".repeat(20) + "b" + &"a".repeat(20)).encode_utf16().collect());
        texts.push(("é".repeat(300) + "b" + &"é".repeat(20)).encode_utf16().collect());
        texts.push(("é".repeat(20) + "b" + &"é".repeat(20)).encode_utf16().collect());
        let mut strings: Vec<(*mut StringHeader, usize, &str)> = Vec::new();
        for (i, u) in texts.iter().enumerate() {
            let ascii = u.iter().all(|&x| x < 0x80);
            if ascii {
                let b: Vec<u8> = u.iter().map(|&x| x as u8).collect();
                strings.push((string::from_ascii(&mut h, &b, Birth::Normal), i, "ascii"));
            }
            strings.push((string::from_utf16(&mut h, u, Birth::Normal), i, "utf16"));
            strings.push((string::from_utf8(&mut h, &wtf8(u, false), Birth::Normal), i, "utf8"));
            strings.push((string::from_utf8(&mut h, &wtf8(u, true), Birth::Normal), i, "utf8-split"));
            let cached = string::from_utf8(&mut h, &wtf8(u, false), Birth::Normal);
            string::flat(&mut h, cached);
            strings.push((cached, i, "utf8-cached"));
            strings.push((leak_static(u, false), i, "static"));
            strings.push((leak_static(u, true), i, "static-utf8"));
        }
        for &(s, i, kind) in &strings {
            assert!(!s.is_null(), "{i} {kind}");
            check_repr(s, kind);
            assert_eq!(all_units(s), texts[i], "{i} {kind}");
        }
        for &(s, i, kind) in &strings {
            let u = &texts[i];
            let what = std::format!("{i} {kind}");
            let sp = ObjectPtr::from_header(s.cast());
            assert_eq!(string::hash(s), ref_hash(u), "{what}");
            assert_eq!(string::lithrt_string_is_ascii(hp, sp), u.iter().all(|&x| x < 0x80), "{what}");
            for k in 0..=u.len() as u32 + 1 {
                assert_eq!(string::code_unit(s, k), u.get(k as usize).map_or(u32::MAX, |&x| x as u32));
            }
            // UTF-8 out (lone surrogates as U+FFFD): the measuring call, then the full write
            let want = std::string::String::from_utf16_lossy(u).into_bytes();
            let n = string::lithrt_string_to_utf8(hp, sp, ptr::null_mut(), 0);
            assert_eq!(n, want.len(), "{what}");
            let mut out = std::vec![0u8; n];
            assert_eq!(string::lithrt_string_to_utf8(hp, sp, out.as_mut_ptr(), n), n);
            assert_eq!(out, want, "{what}");
            for upper in [false, true] {
                let c = if upper {
                    string::lithrt_string_to_upper(hp, sp, 0)
                } else {
                    string::lithrt_string_to_lower(hp, sp, 0)
                };
                check_repr(c.0.cast(), &what);
                assert_eq!(all_units(c.0.cast()), ref_case(u, upper), "{what} upper {upper}");
            }
            // slices: every range of the short strings, a spread of the long ones
            let step = if u.len() > 64 { 37 } else { 1 };
            let mut ends: Vec<usize> = (0..=u.len()).step_by(step).collect();
            ends.extend([u.len().saturating_sub(1), u.len()]);
            for &from in &ends {
                for &to in &ends {
                    let r = string::slice(&mut h, s, from as u32, to as u32, Birth::Normal);
                    if from > to {
                        assert!(r.is_null());
                        continue;
                    }
                    check_repr(r, &what);
                    assert_eq!(all_units(r), u[from..to], "{what} slice {from} {to}");
                    // windows copied out as units / as bytes (the byte copy refuses a non-ASCII window untouched)
                    let count = to - from;
                    let mut w = std::vec![0xffffu16; count];
                    assert_eq!(string::lithrt_string_copy_units(hp, sp, from as u32, count as u32, w.as_mut_ptr(), count as u32), STATUS_OK);
                    assert_eq!(w, u[from..to]);
                    let mut b = std::vec![0xffu8; count];
                    let st = string::lithrt_string_copy_ascii(hp, sp, from as u32, count as u32, b.as_mut_ptr(), count as u32);
                    if u[from..to].iter().all(|&x| x < 0x80) {
                        assert_eq!(st, STATUS_OK, "{what} {from} {to}");
                        assert!(b.iter().zip(&u[from..to]).all(|(&x, &y)| x as u16 == y));
                    } else {
                        assert_eq!(st, STATUS_INVALID_ARGUMENT, "{what} {from} {to}");
                        assert!(b.iter().all(|&x| x == 0xff));
                    }
                }
            }
            // scan with a large set (the bitmap / payload path): ASCII members, a non-ASCII member, a surrogate
            let set = string::from_utf16(&mut h, &[0x62, 0x78, 0x7f, 0, 0xe9, 0xdc00], Birth::Normal);
            for start in [0, 1, u.len() / 2, u.len()] {
                let want = (start..u.len()).find(|&k| [0x62, 0x78, 0x7f, 0, 0xe9, 0xdc00].contains(&u[k])).unwrap_or(u.len());
                assert_eq!(string::scan(&mut h, s, start as u32, set, false) as usize, want, "{what} scan {start}");
            }
        }
        for &(a, i, ka) in &strings {
            for &(b, j, kb) in &strings {
                let (x, y) = (&texts[i], &texts[j]);
                let what = std::format!("{i} {ka} / {j} {kb}");
                assert_eq!(string::equals(a, b), x == y, "{what}");
                let order = match x.cmp(y) {
                    Ordering::Less => -1,
                    Ordering::Equal => 0,
                    Ordering::Greater => 1,
                };
                assert_eq!(string::compare(a, b), order, "{what}");
                for start in [0, 1, 2, x.len() / 2, x.len(), x.len() + 1] {
                    let want = ref_index_of(x, y, start);
                    assert_eq!(string::index_of(a, b, start as u32), want, "{what} from {start}");
                    let ap = ObjectPtr::from_header(a.cast());
                    let bp = ObjectPtr::from_header(b.cast());
                    assert_eq!(string::lithrt_string_index_of(hp, ap, bp, start as u32), want, "{what} from {start}");
                }
                let joined = string::concat(&mut h, a, b, Birth::Normal);
                check_repr(joined, &what);
                assert_eq!(all_units(joined), [x.as_slice(), y.as_slice()].concat(), "{what}");
                assert_eq!(string::hash(joined), ref_hash(&[x.as_slice(), y.as_slice()].concat()));
            }
        }
    }
}

/// One-unit ASCII strings and "" come from the resident table (static, hash precomputed) instead of the heap.
#[test]
fn resident_single_unit_strings() {
    unsafe {
        let mut h = Heap::detached();
        let hp: *mut lith_abi::Heap = (&mut h as *mut Heap).cast();
        let a = string::from_utf16(&mut h, &[0x41], Birth::Normal);
        assert_eq!(a, string::from_utf16(&mut h, &[0x41], Birth::Normal));
        assert_eq!(a, string::from_ascii(&mut h, b"A", Birth::Normal));
        assert_ne!((*a).header.type_and_flags & HF_STATIC, 0);
        assert_eq!((*a).hash, ref_hash(&[0x41]));
        let empty = string::from_ascii(&mut h, b"", Birth::Normal);
        assert_eq!(empty, string::from_utf16(&mut h, &[], Birth::Normal));
        assert_eq!((*empty).length, 0);
        assert_eq!((*empty).hash, ref_hash(&[]));
        for c in 0..128u16 {
            let s = string::from_utf16(&mut h, &[c], Birth::Normal);
            assert_eq!(all_units(s), [c]);
            assert_eq!(string::hash(s), ref_hash(&[c]));
        }
        let text = string::from_ascii(&mut h, b"xyz", Birth::Normal);
        assert_eq!(string::slice(&mut h, text, 1, 2, Birth::Normal), string::from_ascii(&mut h, b"y", Birth::Normal));
        assert_eq!(string::slice(&mut h, text, 0, 3, Birth::Normal), text);
        assert_eq!(string::concat(&mut h, text, empty, Birth::Normal), text);
        assert_eq!(string::concat(&mut h, empty, text, Birth::Normal), text);
        let upper = string::lithrt_string_to_upper(hp, ObjectPtr::from_header(text.cast()), 0);
        assert_eq!(all_units(upper.0.cast()), [0x58, 0x59, 0x5a]);
        // already upper case: the same string
        assert_eq!(string::lithrt_string_to_upper(hp, upper, 0).0, upper.0);
        // a non-ASCII unit is not resident
        let e = string::from_utf16(&mut h, &[0xe9], Birth::Normal);
        assert_eq!((*e).header.type_and_flags & HF_STATIC, 0);
    }
}

/// Literal hashes must equal `string::hash`. The emitter test reads these vectors.
#[test]
fn literal_hash_vectors() {
    let vectors: [(&[u16], u32); 10] = [
        (&[], 0x811c9dc5),
        (&[97], 0xe40c292c),
        (&[104, 101, 108, 108, 111], 0x4f9f2cab),
        (&[233], 0x6c0b6c44),
        (&[97, 0xd83d, 0xde00, 233], 0x04c9aa30),
        (&[0xd800], 0x0481d51f),
        (&[931, 931], 0x98036823),
        (&[115, 116, 114, 97, 223, 101], 0xc063f743),
        (&[0, 0x4f11, 0x6c0a], 1),
        (&[97; 4096], 0xd400edc5),
    ];
    for (u, want) in &vectors {
        assert_eq!(string::hash_of_units(u), *want, "{u:x?}");
        assert_eq!(ref_hash(u), *want);
    }
    // the zero preimage above: FNV-1a of [0, 0x4f11] leaves 0x6c0a, which the last unit cancels
    let mut x = 2166136261u32;
    for &v in &[0u16, 0x4f11] {
        x = (x ^ v as u32).wrapping_mul(16777619);
    }
    assert_eq!(x, 0x6c0a);
}

/// `fromCharCode` / `str.fromCodes` over every range of a code array: the empty range at the end (nothing may be read
/// past it), one-unit ASCII ranges (resident strings), non-ASCII and truncated (ToUint16) codes.
#[test]
fn from_codes_ranges() {
    unsafe {
        let mut h = Heap::detached();
        let hp: *mut lith_abi::Heap = (&mut h as *mut Heap).cast();
        let codes = [65.0, 0x1_0062 as JsFloat, 233.0, -1.0, 0xd83d as JsFloat, 0xde00 as JsFloat, 120.5];
        let want: Vec<u16> = [65, 0x62, 233, 0xffff, 0xd83d, 0xde00, 120].to_vec();
        let a = array::new(&mut h, TYPE_NUMBER_ARRAY, 0, Birth::Normal).cast::<ArrayObject<JsFloat>>();
        for &c in &codes {
            assert_eq!(array::push(&mut h, a, c), STATUS_OK);
        }
        let ap = ObjectPtr::from_header(a.cast());
        for start in 0..=codes.len() as u32 {
            for end in start..=codes.len() as u32 {
                let s = string::lithrt_string_from_codes(hp, ap, start, end, 0);
                check_repr(s.0.cast(), "from_codes");
                assert_eq!(all_units(s.0.cast()), want[start as usize..end as usize]);
            }
        }
        assert!(string::lithrt_string_from_codes(hp, ap, 3, 8, 0).0.is_null());
    }
}
