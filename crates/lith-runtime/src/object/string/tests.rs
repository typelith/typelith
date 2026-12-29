use super::search::find;
use super::*;

#[test]
fn located_error_keeps_utf16_and_full_line_number() {
    unsafe {
        let mut h = Heap::detached();
        let heap = ptr::addr_of_mut!(h).cast();
        let text = from_ascii(&mut h, b"value does not match its declared type", Birth::Normal);
        let file = from_utf8(&mut h, " @demo:例😀.ts".as_bytes(), Birth::Normal);
        let name = from_utf16(&mut h, &[35, 0xd800, 58], Birth::Normal);
        for line in [1, 65536, 16_777_217, u32::MAX] {
            let digits = crate::object::number::lithrt_number_to_string(heap, f64::from(line), 10, BIRTH_REGISTER_ZCT);
            assert!(!digits.0.is_null());
            let parts = [
                ObjectPtr::from_header(text.cast()),
                ObjectPtr::from_header(file.cast()),
                ObjectPtr::from_header(name.cast()),
                digits,
            ];
            let result = lithrt_string_concat_n(heap, parts.as_ptr(), parts.len() as u32, BIRTH_REGISTER_ZCT);
            assert!(!result.0.is_null());
            let mut expected: Vec<_> = "value does not match its declared type @demo:例😀.ts#".encode_utf16().collect();
            expected.push(0xd800);
            expected.extend(format!(":{line}").encode_utf16());
            assert_eq!(units(result.0.cast()).collect::<Vec<_>>(), expected);
        }
    }
}

// concat_n gives what the chain of binary concats gives: the same code units and representation, an operand itself
// when at most one part is non-empty
#[test]
fn concat_n_matches_binary_chain() {
    unsafe {
        let mut h = Heap::detached();
        let e = from_utf8(&mut h, b"", Birth::Normal);
        let a = from_utf8(&mut h, b"load ", Birth::Normal);
        let b = from_utf8(&mut h, "é😀".as_bytes(), Birth::Normal);
        let c = from_utf16(&mut h, &[0xd800, 0x41], Birth::Normal);
        let d = from_utf8(&mut h, b", align 8", Birth::Normal);
        let sets: [&[StringPtr]; 9] = [
            &[a, d], &[a, d, a], &[e, a, e], &[e, e, e], &[a, b, d], &[b, e, c, a], &[e, b, e], &[a, c, d, b, e], &[d, e, e, a],
        ];
        for parts in sets {
            let mut want = parts[0];
            for &p in &parts[1..] {
                want = concat(&mut h, want, p, Birth::Normal);
            }
            let got = concat_n(&mut h, parts, Birth::Normal);
            assert!(equals(got, want));
            assert_eq!((*got).header.type_id(), (*want).header.type_id());
            let nonempty: Vec<StringPtr> = parts.iter().copied().filter(|&p| (*p).length != 0).collect();
            if nonempty.len() <= 1 {
                assert_eq!(got, want);
            }
        }
        assert!(concat_n(&mut h, &[], Birth::Normal).is_null());
    }
}
#[test]
fn representations_and_cache() {
    unsafe {
        let mut h = Heap::detached();
        let a = from_utf8(&mut h, "a😀é".as_bytes(), Birth::Normal);
        let b = from_utf16(&mut h, &[97, 0xd83d, 0xde00, 233], Birth::Normal);
        assert!(equals(a, b));
        assert_eq!(hash(a), hash(b));
        assert_eq!(code_unit(a, 2), 0xde00);
        assert_eq!(code_unit(a, 4), u32::MAX);
        let q = flat(&mut h, a);
        assert_eq!(flat(&mut h, a), q);
        assert_eq!((*q).header.ref_count, 1);
        assert!(equals(q, b));
        let low = slice(&mut h, a, 2, 3, Birth::Normal);
        assert_eq!(index_of(a, low, 0), 2);
        let joined = concat(&mut h, low, low, Birth::Normal);
        assert_eq!(units(joined).collect::<Vec<_>>(), [0xde00, 0xde00]);
    }
}
#[test]
fn static_never_written() {
    unsafe {
        let literal = AsciiString {
            prefix: StringHeader {
                header: ObjectHeader {
                    ref_count: IMMORTAL_COUNT,
                    type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC,
                },
                length: 3,
                hash: 0,
            },
            bytes: *b"abc",
        };
        let s = ptr::addr_of!(literal.prefix) as StringPtr;
        assert_ne!(hash(s), 0);
        assert_eq!(literal.prefix.hash, 0);
    }
}
#[test]
fn invalid_encoding_and_search() {
    unsafe {
        let mut h = Heap::detached();
        assert!(from_utf8(&mut h, &[0xc0, 0x80], Birth::Normal).is_null());
        let a = from_ascii(&mut h, b"aaaaab", Birth::Normal);
        let b = from_ascii(&mut h, b"aaab", Birth::Normal);
        assert_eq!(index_of(a, b, 0), 2);
        assert_eq!(index_of(a, b, 3), -1);
    }
}
#[test]
fn nth_seeks_like_next() {
    unsafe {
        let mut h = Heap::detached();
        let ascii = from_ascii(&mut h, b"abcdef", Birth::Normal);
        let wide = from_utf16(&mut h, &[97, 0xd83d, 0xde00, 233, 98], Birth::Normal);
        let utf8 = from_utf8(&mut h, "a😀éb".as_bytes(), Birth::Normal);
        for s in [ascii, wide, utf8] {
            let all: Vec<u16> = units(s).collect();
            for n in 0..all.len() + 2 {
                assert_eq!(units(s).nth(n), all.get(n).copied());
                let mut it = units(s);
                it.next();
                assert_eq!(it.nth(n), all.get(n + 1).copied());
            }
            let mid = slice(&mut h, s, 1, (*s).length - 1, Birth::Normal);
            assert_eq!(units(mid).collect::<Vec<_>>(), all[1..all.len() - 1]);
        }
    }
}
/// `scan` against the unit-by-unit definition: random texts in all three representations (ASCII, UTF-16, UTF-8
/// with and without its cache), random sets of 0..=6 units (vector and set-loop paths, members above 0xff that
/// an ASCII payload cannot hold, surrogates), every start, with and without `controls`.
#[test]
fn scan_matches_the_unit_loop() {
    unsafe {
        let mut h = Heap::detached();
        let mut seed = 0x2391u32;
        let mut rnd = |n: u32| {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            (seed >> 8) % n
        };
        // ASCII first (an ASCII text draws from the first 12); then units that stress the word test's borrows
        // and high bits (0x80, 0x8000, 0xffff), the bytes' members above 0xff, and surrogates
        let alphabet: [u16; 20] = [
            0x22, 0x5c, 0x41, 0x7a, 0x0a, 0x1f, 0x20, 0x00, 0x7f, 0x21, 0x01, 0x42, 0x80, 0xe9,
            0x100, 0x2022, 0x8000, 0xffff, 0xd83d, 0xde00,
        ];
        for round in 0..1500 {
            let len = rnd(if round % 4 == 0 { 200 } else { 40 }) as usize;
            let ascii = round % 3 == 0;
            // dense hits too: adjacent hits exercise the lowest-lane rule
            let sparse = if round % 5 == 0 { 2 } else { 6 };
            let mut text: Vec<u16> = Vec::new();
            for _ in 0..len {
                // mostly filler so hits are sparse and blocks are skipped
                let u = if rnd(sparse) == 0 {
                    alphabet[rnd(if ascii { 12 } else { 20 }) as usize]
                } else {
                    0x61 + rnd(20) as u16
                };
                text.push(u);
            }
            let mut set: Vec<u16> = Vec::new();
            for _ in 0..rnd(7) {
                set.push(alphabet[rnd(20) as usize]);
            }
            let set_s = from_utf16(&mut h, &set, Birth::Normal);
            let mut strings = vec![from_utf16(&mut h, &text, Birth::Normal)];
            if ascii {
                let bytes: Vec<u8> = text.iter().map(|&u| u as u8).collect();
                strings.push(from_ascii(&mut h, &bytes, Birth::Normal));
            }
            let narrow: std::string::String = char::decode_utf16(text.iter().copied())
                .map(|c| c.unwrap_or('\u{fffd}'))
                .collect();
            let units8: Vec<u16> = narrow.encode_utf16().collect();
            let utf8 = from_utf8(&mut h, narrow.as_bytes(), Birth::Normal);
            for s in strings.iter().copied().chain([utf8]) {
                let all: Vec<u16> = if s == utf8 {
                    units8.clone()
                } else {
                    text.clone()
                };
                assert_eq!(units(s).collect::<Vec<_>>(), all);
                for controls in [false, true] {
                    for start in 0..=all.len() + 1 {
                        let want = (start..all.len())
                            .find(|&i| (controls && all[i] < 0x20) || set.contains(&all[i]))
                            .unwrap_or(all.len()) as u32;
                        let got = scan(&mut h, s, start as u32, set_s, controls);
                        assert_eq!(
                            got, want,
                            "round {round} start {start} controls {controls} set {set:x?}"
                        );
                    }
                }
            }
        }
    }
}
#[test]
fn scan_representations() {
    unsafe {
        let mut h = Heap::detached();
        let json = from_utf16(&mut h, &[0x22, 0x5c], Birth::Normal);
        let ascii = from_ascii(&mut h, b"abc\\\"d\x01", Birth::Normal);
        assert_eq!(scan(&mut h, ascii, 0, json, true), 3);
        assert_eq!(scan(&mut h, ascii, 4, json, true), 4);
        assert_eq!(scan(&mut h, ascii, 5, json, false), 7);
        assert_eq!(scan(&mut h, ascii, 6, json, true), 6);
        let wide = from_utf16(&mut h, &[0x41, 0xe9, 0x41, 0x22], Birth::Normal);
        assert_eq!(scan(&mut h, wide, 0, json, true), 3);
        // a member above 0xff never matches a byte; nothing but controls with an empty set
        let high = from_utf16(&mut h, &[0x41, 0xe9], Birth::Normal);
        let empty = from_ascii(&mut h, b"", Birth::Normal);
        assert_eq!(scan(&mut h, ascii, 0, high, false), (*ascii).length);
        assert_eq!(scan(&mut h, ascii, 0, empty, false), (*ascii).length);
        assert_eq!(scan(&mut h, ascii, 0, empty, true), 6);
        assert_eq!(scan(&mut h, wide, 0, high, false), 0);
        // a long text crosses blocks: the hit after the first block, and past the end
        let mut long = std::vec![b'x'; 100];
        long[70] = b'"';
        let long = from_ascii(&mut h, &long, Birth::Normal);
        assert_eq!(scan(&mut h, long, 0, json, true), 70);
        assert_eq!(scan(&mut h, long, 71, json, true), 100);
        assert_eq!(scan(&mut h, long, 500, json, true), 100);
        // a Utf8String is scanned through its UTF-16 cache (built on demand)
        let utf8 = from_utf8(&mut h, "é\"x".as_bytes(), Birth::Normal);
        assert!((*utf8.cast::<Utf8String<[u8; 0]>>()).utf16.0.is_null());
        assert_eq!(scan(&mut h, utf8, 0, json, true), 1);
        assert!(!(*utf8.cast::<Utf8String<[u8; 0]>>()).utf16.0.is_null());
    }
}
/// `find` (block scans, first / last unit filter, KMP past the budget) against the naive search: random texts over
/// small alphabets (dense candidates), bytes and units, needles of 1..=40 units, every start; and the pathological
/// repetitive case that exhausts the budget.
#[test]
fn find_matches_the_naive_search() {
    let naive = |h: &[u16], n: &[u16]| (0..=h.len().saturating_sub(n.len())).find(|&i| i + n.len() <= h.len() && h[i..i + n.len()] == *n);
    let mut seed = 0x51u32;
    let mut rnd = |n: u32| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed >> 8) % n
    };
    for round in 0..3000 {
        let k = 1 + rnd(3) as u16;
        let len = rnd(if round % 5 == 0 { 300 } else { 70 }) as usize;
        let h: Vec<u16> = (0..len).map(|_| 0x61 + rnd(k as u32) as u16).collect();
        let m = 1 + rnd(if round % 7 == 0 { 40 } else { 6 }) as usize;
        let n: Vec<u16> = if round % 3 == 0 && len > m {
            let at = rnd((len - m) as u32) as usize;
            h[at..at + m].to_vec()
        } else {
            (0..m).map(|_| 0x61 + rnd(k as u32) as u16).collect()
        };
        let bytes: Vec<u8> = h.iter().map(|&u| u as u8).collect();
        let nb: Vec<u8> = n.iter().map(|&u| u as u8).collect();
        for start in [0, 1.min(len), len / 3, len] {
            let want = naive(&h[start..], &n);
            assert_eq!(find(&h[start..], &n), want, "round {round}");
            assert_eq!(find(&h[start..], &nb), want, "round {round}");
            assert_eq!(find(&bytes[start..], &nb), want, "round {round}");
        }
    }
    // every candidate passes the first / last filter and fails in the middle: the budget hands over to KMP
    let mut h = std::vec![0x61u16; 5000];
    h.extend([0x62; 1]);
    h.extend([0x61; 40]);
    let mut n = std::vec![0x61u16; 40];
    n.push(0x62);
    n.extend([0x61; 40]);
    assert_eq!(find(&h, &n), Some(5000 - 40));
    let hb: Vec<u8> = h.iter().map(|&u| u as u8).collect();
    let nb: Vec<u8> = n.iter().map(|&u| u as u8).collect();
    assert_eq!(find(&hb, &nb), Some(5000 - 40));
    n.push(0x63);
    assert_eq!(find(&h, &n), None);
}
#[test]
fn indexed_reads_build_the_cache() {
    unsafe {
        let mut h = Heap::detached();
        let text: std::string::String = "é".repeat(40) + "😀";
        let s = from_utf8(&mut h, text.as_bytes(), Birth::Normal);
        let all: Vec<u16> = units(s).collect();
        // short reads keep scanning: no cache yet
        assert_eq!(indexed(&mut h, s, 3), s);
        assert!((*s.cast::<Utf8String<[u8; 0]>>()).utf16.0.is_null());
        let q = indexed(&mut h, s, INDEXED_FLAT_FROM);
        assert_ne!(q, s);
        assert_eq!(q, flat(&mut h, s));
        assert_eq!(indexed(&mut h, s, 0), s);
        assert_eq!(indexed(&mut h, s, (*s).length), s);
        for (i, &u) in all.iter().enumerate() {
            assert_eq!(code_unit(indexed(&mut h, s, i as u32), i as u32), u as u32);
        }
    }
}

mod shared_ascii {
    use super::*;
    use crate::{
        gc::{collect::{self, Strength}, debug, roots::{Index, Roots}, trace::CompiledTrace},
        heap::Mode,
        object::{array, json_entries::lithrt_json_parse, table},
    };

    unsafe fn collect_words(h: &mut Heap, strength: Strength, words: &[usize]) {
        let roots = Roots::from_words(h, words);
        collect::collect_with_roots(h, &CompiledTrace::new(h), strength, roots);
    }

    #[test]
    fn flat_slice_shares_allocation_until_last_release() {
        unsafe {
            let mut h = Heap::new(Mode::Isolate, ptr::null());
            let baseline = (h.allocator.live_bytes, h.gc.pressure(), h.allocator.large_count());
            let s = from_ascii(&mut h, &vec![b'x'; 2 << 20], Birth::Normal);
            count::retain(Value::from_ptr(s));
            let large = h.allocator.large_count();
            let v = slice(&mut h, s, 0, 4096, Birth::Normal);
            count::retain(Value::from_ptr(v));
            assert_eq!(h.allocator.large_count(), large);
            assert_eq!(shared::bytes(s).as_ptr(), shared::bytes(v).as_ptr());
            assert!(h.gc.pressure() >= baseline.1 + (2 << 20));
            count::release(&mut h, Value::from_ptr(s));
            collect_words(&mut h, Strength::Zct, &[]);
            assert_eq!(shared::bytes(v), &[b'x'; 4096]);
            count::release(&mut h, Value::from_ptr(v));
            collect_words(&mut h, Strength::Zct, &[]);
            assert_eq!((h.allocator.live_bytes, h.gc.pressure(), h.allocator.large_count()), baseline);
        }
    }

    #[test]
    fn interior_only_root_survives_cascade_and_full_leaf_release() {
        unsafe {
            for (strength, birth) in [(Strength::Zct, Birth::Normal), (Strength::Full, Birth::NoZct)] {
                let mut h = Heap::new(Mode::Isolate, ptr::null());
                let part = from_ascii(&mut h, &[b'a'; 8192], Birth::Normal);
                let v = concat(&mut h, part, part, birth);
                let p = shared::bytes(v).as_ptr().add(7777);
                let owner = Index::new(&h.allocator).resolve(p as usize).unwrap();
                assert_ne!(owner, v.cast());
                collect_words(&mut h, strength, &[p as usize]);
                assert_eq!(h.gc.zct, [owner]);
                assert_eq!(*p, b'a');
                assert!(h.gc.pressure() >= 16384);
                collect_words(&mut h, Strength::Zct, &[]);
                assert_eq!((h.allocator.live_bytes, h.gc.pressure()), (0, 0));
            }
        }
    }

    #[test]
    fn cycle_holding_append_buffer_triggers_full_collection() {
        unsafe {
            let mut h = Heap::new(Mode::Isolate, ptr::null());
            let a = array::new(&mut h, TYPE_VALUE_ARRAY, 0, Birth::Normal);
            let part = from_ascii(&mut h, &vec![b'x'; collect::CYCLE_MIN / 2], Birth::Normal);
            let view = concat(&mut h, part, part, Birth::Normal);
            for p in [a, view.cast()] {
                assert_eq!(array::push(&mut h, a.cast(), Value::from_ptr(p)), STATUS_OK);
            }
            collect_words(&mut h, Strength::Zct, &[]);
            assert!(h.gc.pressure() >= collect::CYCLE_MIN);
            assert!(h.gc.pressure_due && h.gc.allocation_due());
            collect_words(&mut h, Strength::Full, &[]);
            assert_eq!((h.allocator.live_bytes, h.gc.pressure()), (0, 0));
        }
    }

    unsafe fn stressed() -> Heap {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        collect::install(&mut h);
        debug::set_flags(&mut h, debug::VERIFY_STACK | debug::STRESS);
        h
    }

    #[inline(never)]
    unsafe fn temporary(h: &mut Heap, data: &[u8]) -> ObjectPtr<StringHeader> {
        let (a, b) = data.split_at(data.len().div_ceil(2));
        let a = from_ascii(h, a, Birth::Normal);
        let b = from_ascii(h, b, Birth::Normal);
        let v = concat(h, a, b, Birth::Normal);
        assert_eq!((*v).header.ref_count, 0);
        assert_eq!((*v).header.type_and_flags & (HF_SHARED_ASCII | HF_IN_ZCT), HF_SHARED_ASCII | HF_IN_ZCT);
        ObjectPtr::from_header(v.cast())
    }

    #[test]
    fn temporary_slice() {
        unsafe {
            let mut h = stressed();
            let input = b"az012345".repeat(8192);
            let result = lithrt_string_slice(ptr::addr_of_mut!(h).cast(), temporary(&mut h, &input), 0, 32, BIRTH_REGISTER_ZCT);
            assert_eq!(shared::bytes(result.0.cast()), &input[..32]);
        }
    }

    #[test]
    fn temporary_upper() {
        unsafe {
            let mut h = stressed();
            let input = b"az012345".repeat(8192);
            let result = lithrt_string_to_upper(ptr::addr_of_mut!(h).cast(), temporary(&mut h, &input), BIRTH_REGISTER_ZCT);
            assert_eq!(shared::bytes(result.0.cast()), b"AZ012345".repeat(8192));
        }
    }

    #[test]
    fn temporary_json() {
        unsafe {
            let mut h = stressed();
            let out = array::new(&mut h, TYPE_VALUE_ARRAY, 0, Birth::Normal);
            let rows = (0..5100).map(|i| format!(r#"{{"k":"row{i}"}}"#)).collect::<Vec<_>>();
            let input = format!("[{}]", rows.join(","));
            // Bound the cost of verifying the entire growing graph at each checkpoint.
            h.gc.debug.stack_interval = 4;
            let result = lithrt_json_parse(
                ptr::addr_of_mut!(h).cast(), temporary(&mut h, input.as_bytes()), ObjectPtr::from_header(out),
            );
            assert_eq!(result, VAL_UNDEFINED);
            let list = array::get_boxed(out, 0).unwrap().as_ptr::<ArrayObject<Value>>();
            assert_eq!((*list).length, 5100);
            for i in 0..5100 {
                let row = array::get(list, i).unwrap().as_ptr::<TableObject>();
                let mut cursor = TableCursor::default();
                let entry = table::next(row, &mut cursor).unwrap();
                assert_eq!(shared::bytes(entry.key.as_ptr()), b"k");
                assert_eq!(shared::bytes(entry.value.as_ptr()), format!("row{i}").as_bytes());
                assert!(table::next(row, &mut cursor).is_none());
            }
            for strength in [Strength::Zct, Strength::Full] {
                assert!(h.gc.debug.stats.collections[strength as usize] >= 2);
            }
            collect_words(&mut h, Strength::Full, &[]);
        }
    }
}
