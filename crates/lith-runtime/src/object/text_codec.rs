//! TextEncoder / TextDecoder in one call each : std's per-unit TS loops become a block
//! copy for ASCII and well-formed UTF-8 payloads and a Rust loop otherwise. Semantics are the WHATWG Encoding
//! standard's, as std's TS definitions had them (packages/std/src/binary/buffer.ts, text-encoding.ts):
//!
//! - encode: code points as UTF-8, a lone surrogate as U+FFFD (3 bytes, the width of its WTF-8 form); a partial
//!   destination takes whole code points only;
//! - decode: well-formed UTF-8 (no overlong forms, no surrogates, nothing above U+10FFFF); a malformed input gets one
//!   U+FFFD per maximal subpart (Rust's `Utf8Chunks` and the WHATWG decoder agree), no BOM handling (std strips it).
use super::bytes::range;
use super::string::{from_ascii, from_utf16, from_utf8_units, repr, units, Repr, StringPtr};
use super::*;
use crate::text::encoding;
use std::vec::Vec;
use core::slice;

/// Some surrogate spelled in 3 bytes (0xED 0xA0..=0xBF): such WTF-8 is not UTF-8, and may spell a pair as two halves.
/// Blocks of 32 bytes are tested for 0xED at once (vectorized); only a block holding one is looked at byte by byte.
fn has_surrogate(b: &[u8]) -> bool {
    let hit = |i: usize| b[i] == 0xed && b.get(i + 1).is_some_and(|&y| y >= 0xa0);
    let (blocks, _) = b.as_chunks::<32>();
    for (k, block) in blocks.iter().enumerate() {
        let mut any = 0u8;
        for &c in block {
            any |= u8::from(c == 0xed);
        }
        if any != 0 && (k * 32..k * 32 + 32).any(hit) {
            return true;
        }
    }
    (blocks.len() * 32..b.len()).any(hit)
}
/// The longest prefix of `units` whose UTF-8 (lone surrogates as U+FFFD) fits `out`, written there.
/// Returns (units read, bytes written).
pub fn encode_units(units: &[u16], out: &mut [u8]) -> (usize, usize) {
    let (n, cap) = (units.len(), out.len());
    let (mut i, mut o) = (0, 0);
    let dst = out.as_mut_ptr();
    // SAFETY: every write below is at an index < cap, checked by the room test just before it
    unsafe {
        while i < n {
            let c = u32::from(*units.get_unchecked(i));
            if c < 0x80 {
                if o == cap {
                    break;
                }
                *dst.add(o) = c as u8;
                i += 1;
                o += 1;
            } else if c < 0x800 {
                if cap - o < 2 {
                    break;
                }
                *dst.add(o) = 0xc0 | (c >> 6) as u8;
                *dst.add(o + 1) = 0x80 | (c & 0x3f) as u8;
                i += 1;
                o += 2;
            } else {
                let mut cp = c;
                let mut step = 1;
                if c & 0xf800 == 0xd800 {
                    // a surrogate: a pair makes one supplementary code point, a lone half U+FFFD
                    cp = 0xfffd;
                    if c <= 0xdbff && i + 1 < n {
                        let d = u32::from(*units.get_unchecked(i + 1));
                        if d & 0xfc00 == 0xdc00 {
                            cp = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
                            step = 2;
                        }
                    }
                }
                if cp < 0x10000 {
                    if cap - o < 3 {
                        break;
                    }
                    *dst.add(o) = 0xe0 | (cp >> 12) as u8;
                    *dst.add(o + 1) = 0x80 | ((cp >> 6) & 0x3f) as u8;
                    *dst.add(o + 2) = 0x80 | (cp & 0x3f) as u8;
                    o += 3;
                } else {
                    if cap - o < 4 {
                        break;
                    }
                    *dst.add(o) = 0xf0 | (cp >> 18) as u8;
                    *dst.add(o + 1) = 0x80 | ((cp >> 12) & 0x3f) as u8;
                    *dst.add(o + 2) = 0x80 | ((cp >> 6) & 0x3f) as u8;
                    *dst.add(o + 3) = 0x80 | (cp & 0x3f) as u8;
                    o += 4;
                }
                i += step;
            }
        }
    }
    (i, o)
}
/// The longest prefix of well-formed UTF-8 `b` that fits `capacity` bytes and ends on a code point boundary.
#[inline]
fn utf8_prefix(b: &[u8], capacity: usize) -> usize {
    if b.len() <= capacity {
        return b.len();
    }
    let mut k = capacity;
    while k > 0 && b[k] & 0xc0 == 0x80 {
        k -= 1;
    }
    k
}
/// TextEncoder's output length for `s`.
pub unsafe fn utf8_length(s: StringPtr) -> usize {
    match repr(s) {
        Repr::Ascii(b) => b.len(),
        Repr::Wide(w) => encoding::utf8_len(w),
        Repr::Wtf8(b) if !has_surrogate(b) => b.len(),
        Repr::Wtf8(_) => encoding::utf8_len(&units(s).collect::<Vec<u16>>()),
    }
}
/// TextEncoder.encode / encodeInto: the longest prefix of `s` that fits `out`, as UTF-8; the bytes written. (The units
/// read are the UTF-16 length of those bytes, `utf8_units`; std counts them only for encodeInto.)
pub unsafe fn encode_utf8(s: StringPtr, out: &mut [u8]) -> usize {
    match repr(s) {
        Repr::Ascii(b) => {
            let n = b.len().min(out.len());
            out[..n].copy_from_slice(&b[..n]);
            n
        }
        Repr::Wide(w) => encode_units(w, out).1,
        Repr::Wtf8(b) if !has_surrogate(b) => {
            let n = utf8_prefix(b, out.len());
            out[..n].copy_from_slice(&b[..n]);
            n
        }
        Repr::Wtf8(_) => encode_units(&units(s).collect::<Vec<u16>>(), out).1,
    }
}
/// The number of UTF-16 units of well-formed UTF-8 `b`: one per lead byte, two for a 4-byte sequence.
#[inline]
fn utf16_units(b: &[u8]) -> usize {
    b.iter().map(|&x| usize::from((x as i8) >= -0x40) + usize::from(x >= 0xf0)).sum()
}
/// The UTF-16 length of `b` if it is well-formed UTF-8, else None.
pub fn utf8_units(b: &[u8]) -> Option<usize> {
    if b.is_ascii() {
        return Some(b.len());
    }
    core::str::from_utf8(b).ok().map(|_| utf16_units(b))
}
/// TextDecoder.decode without BOM handling: `b` as a string, malformed sequences as U+FFFD. Null when out of memory or
/// when the result is longer than a string can be.
pub unsafe fn decode_utf8(heap: &mut Heap, b: &[u8], birth: Birth) -> StringPtr {
    if b.is_ascii() {
        return from_ascii(heap, b, birth);
    }
    if core::str::from_utf8(b).is_ok() {
        // UTF-8 stays UTF-8 (the string keeps the bytes; its UTF-16 is built on first indexed use)
        return from_utf8_units(heap, b, utf16_units(b), birth);
    }
    let mut out: Vec<u16> = Vec::new();
    if out.try_reserve_exact(b.len()).is_err() {
        return ptr::null_mut();
    }
    for chunk in b.utf8_chunks() {
        out.extend(chunk.valid().encode_utf16());
        if !chunk.invalid().is_empty() {
            out.push(0xfffd);
        }
    }
    from_utf16(heap, &out, birth)
}
/// `length` bytes of `bytes` from `offset`, when that range is inside a live (not detached) buffer.
#[inline]
unsafe fn byte_range<R>(bytes: ObjectPtr<BytesObject>, offset: usize, length: usize, f: impl FnOnce(&[u8]) -> R) -> Option<R> {
    let p = bytes.0.cast::<BytesObject>();
    if p.is_null() || !range(p, offset, length) {
        return None;
    }
    if length == 0 {
        return Some(f(&[]));
    }
    if shared::is_shared(p) {
        let mut tmp = std::vec![0; length];
        shared::snapshot(p, offset, &mut tmp);
        Some(f(&tmp))
    } else {
        Some(f(slice::from_raw_parts((*p).data.add(offset), length)))
    }
}
entry!(
    LithrtConsoleLogFn,
    fn lithrt_console_log(iso: *mut lith_abi::Isolate, level: u32, line: ObjectPtr<StringHeader>) -> Status {
        // The calling isolate's output is passed in (`object/` never reads the thread-local isolate).
        let Some(iso) = iso.cast::<crate::isolate::Isolate>().as_mut() else {
            return STATUS_INVALID_ARGUMENT;
        };
        if line.0.is_null() || level > 1 {
            return STATUS_INVALID_ARGUMENT;
        }
        let s = line.0.cast();
        let length = utf8_length(s);
        let mut bytes = std::vec![0; length + 1];
        encode_utf8(s, &mut bytes[..length]);
        bytes[length] = b'\n';
        iso.output.write(level + 1, &bytes)
    }
);
entry!(
    LithrtStringUtf8LengthFn,
    fn lithrt_string_utf8_length(_h: *mut lith_abi::Heap, s: ObjectPtr<StringHeader>) -> usize {
        utf8_length(s.0.cast())
    }
);
entry!(
    LithrtStringEncodeUtf8Fn,
    fn lithrt_string_encode_utf8(
        _h: *mut lith_abi::Heap,
        s: ObjectPtr<StringHeader>,
        bytes: ObjectPtr<BytesObject>,
        offset: usize,
        capacity: usize,
    ) -> usize {
        let p = bytes.0.cast::<BytesObject>();
        if p.is_null() || !writable(p.cast()) || !range(p, offset, capacity) || capacity == 0 {
            return 0;
        }
        if shared::is_shared(p) {
            let mut tmp = std::vec![0; capacity.min(utf8_length(s.0.cast()))];
            let written = encode_utf8(s.0.cast(), &mut tmp);
            shared::publish(p, offset, &tmp[..written]);
            written
        } else {
            encode_utf8(s.0.cast(), slice::from_raw_parts_mut((*p).data.add(offset), capacity))
        }
    }
);
entry!(
    LithrtStringUtf8UnitsFn,
    fn lithrt_string_utf8_units(
        _h: *mut lith_abi::Heap,
        bytes: ObjectPtr<BytesObject>,
        offset: usize,
        length: usize,
    ) -> i32 {
        let Some(units) = byte_range(bytes, offset, length, utf8_units) else {
            return -2;
        };
        match units {
            Some(n) if n <= i32::MAX as usize => n as i32,
            Some(_) => -2,
            None => -1,
        }
    }
);
entry!(
    LithrtStringDecodeUtf8Fn,
    fn lithrt_string_decode_utf8(
        h: *mut lith_abi::Heap,
        bytes: ObjectPtr<BytesObject>,
        offset: usize,
        length: usize,
        birth: u32,
    ) -> ObjectPtr<StringHeader> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        byte_range(bytes, offset, length, |data| {
            ObjectPtr::from_header(decode_utf8(heap(h), data, b).cast())
        }).unwrap_or_else(ObjectPtr::null)
    }
);

#[cfg(test)]
mod tests {
    use super::*;
    use crate::object::string::{equals, from_utf8};

    #[test]
    fn sab_codec_snapshots_and_writes_only_complete_code_points() {
        unsafe {
            let mut h = Heap::detached();
            let p = shared::new_shared(&mut h, 8, Birth::Normal);
            assert_eq!((*p).data as usize % 64, 0);
            let bytes = ObjectPtr::from_header(p.cast());
            let text = from_utf8(&mut h, "a😀".as_bytes(), Birth::Normal);
            let raw = (&mut h as *mut Heap).cast();
            shared::publish(p, 0, &[42; 8]);
            let input = ObjectPtr::from_header(text.cast());
            assert_eq!(lithrt_string_encode_utf8(raw, input, bytes, 1, 4), 1);
            let mut result = [0; 8];
            shared::snapshot(p, 0, &mut result);
            assert_eq!(result, [42, 97, 42, 42, 42, 42, 42, 42]);
            assert_eq!(lithrt_string_encode_utf8(raw, input, bytes, 4, 5), 0);
            assert_eq!(lithrt_string_utf8_units(raw, bytes, 1, 8), -2);
            let cell = core::sync::atomic::AtomicU8::from_ptr((*p).data.add(1));
            std::thread::scope(|scope| {
                scope.spawn(|| {
                    for i in 0..100_000 {
                        cell.store(if i % 2 == 0 { 65 } else { 0xff }, core::sync::atomic::Ordering::Relaxed);
                    }
                });
                for _ in 0..1000 {
                    assert!(matches!(lithrt_string_utf8_units(raw, bytes, 1, 1), 1 | -1));
                    let decoded = lithrt_string_decode_utf8(raw, bytes, 1, 1, BIRTH_REGISTER_ZCT);
                    assert!(matches!(units(decoded.0.cast()).next(), Some(65 | 97 | 0xfffd)));
                    assert_eq!(lithrt_string_encode_utf8(raw, input, bytes, 1, 4), 1);
                }
            });
            shared::snapshot(p, 0, &mut result);
            assert_eq!(&result[2..], &[42; 6]);
            bytes::dispose(p);
        }
    }

    /// Console.log writes to the isolate passed in, not the thread-local one: it works with no isolate entered on
    /// this thread (the test thread enters none), and a null isolate is refused.
    #[test]
    fn console_log_writes_to_the_passed_isolate() {
        unsafe {
            let program = crate::test_support::Program::new();
            let mut iso = crate::isolate::Isolate::new(&*program.info, 0).unwrap();
            let line = from_utf8(&mut iso.heap, b"console-log-passed-isolate", Birth::Normal);
            let raw = (&mut *iso as *mut crate::isolate::Isolate).cast::<lith_abi::Isolate>();
            assert_eq!(lithrt_console_log(raw, 0, ObjectPtr::from_header(line.cast())), STATUS_OK);
            assert_eq!(lithrt_console_log(ptr::null_mut(), 0, ObjectPtr::from_header(line.cast())), STATUS_INVALID_ARGUMENT);
        }
    }

    /// The WHATWG UTF-8 decoder (std's TS loop), non-streaming, replacement mode, no BOM handling.
    fn whatwg_decode(b: &[u8]) -> Vec<u16> {
        let mut out = Vec::new();
        let (mut code, mut needed, mut seen, mut lower, mut upper) = (0u32, 0, 0, 0x80u8, 0xbfu8);
        let mut i = 0;
        loop {
            let mut cp: Option<u32> = None;
            if i == b.len() {
                if needed != 0 {
                    needed = 0;
                    cp = Some(0xfffd);
                } else {
                    break;
                }
            } else {
                let byte = b[i];
                if needed == 0 {
                    i += 1;
                    match byte {
                        0..=0x7f => cp = Some(u32::from(byte)),
                        0xc2..=0xdf => {
                            needed = 1;
                            code = u32::from(byte & 31);
                        }
                        0xe0..=0xef => {
                            if byte == 0xe0 {
                                lower = 0xa0;
                            }
                            if byte == 0xed {
                                upper = 0x9f;
                            }
                            needed = 2;
                            code = u32::from(byte & 15);
                        }
                        0xf0..=0xf4 => {
                            if byte == 0xf0 {
                                lower = 0x90;
                            }
                            if byte == 0xf4 {
                                upper = 0x8f;
                            }
                            needed = 3;
                            code = u32::from(byte & 7);
                        }
                        _ => cp = Some(0xfffd),
                    }
                } else if byte < lower || byte > upper {
                    (code, needed, seen, lower, upper) = (0, 0, 0, 0x80, 0xbf);
                    cp = Some(0xfffd);
                } else {
                    i += 1;
                    (lower, upper) = (0x80, 0xbf);
                    code = code << 6 | u32::from(byte & 63);
                    seen += 1;
                    if seen == needed {
                        cp = Some(code);
                        (code, needed, seen) = (0, 0, 0);
                    }
                }
            }
            if let Some(c) = cp {
                if c >= 0x10000 {
                    out.push(0xd800 + ((c - 0x10000) >> 10) as u16);
                    out.push(0xdc00 + ((c - 0x10000) & 1023) as u16);
                } else {
                    out.push(c as u16);
                }
            }
        }
        out
    }
    /// std's TS encoder (utf8Write) over units, into a destination of `capacity` bytes.
    fn reference_encode(units: &[u16], capacity: usize) -> (usize, Vec<u8>) {
        let mut out = Vec::new();
        let mut read = 0;
        while read < units.len() {
            let (cp, n) = encoding::code_point_at(units, read).unwrap();
            let cp = if (0xd800..=0xdfff).contains(&cp) { 0xfffd } else { cp };
            let mut buf = [0u8; 4];
            let s = char::from_u32(cp).unwrap().encode_utf8(&mut buf);
            if out.len() + s.len() > capacity {
                break;
            }
            out.extend_from_slice(s.as_bytes());
            read += n;
        }
        (read, out)
    }
    fn rnd(seed: &mut u32, n: u32) -> u32 {
        *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (*seed >> 8) % n
    }
    #[test]
    fn decode_matches_the_whatwg_decoder() {
        unsafe {
            let mut h = Heap::detached();
            let mut seed = 0x5eedu32;
            // bytes around every boundary of the lead / continuation ranges
            let pool: [u8; 24] = [
                0x00, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc1, 0xc2, 0xdf, 0xe0, 0xe1, 0xed,
                0xee, 0xef, 0xf0, 0xf1, 0xf4, 0xf5, 0xfe, 0xff,
            ];
            for round in 0..20000 {
                let len = rnd(&mut seed, if round % 10 == 0 { 64 } else { 9 }) as usize;
                let b: Vec<u8> = (0..len).map(|_| pool[rnd(&mut seed, 24) as usize]).collect();
                let want = whatwg_decode(&b);
                let got = decode_utf8(&mut h, &b, Birth::Normal);
                assert!(!got.is_null());
                assert_eq!(units(got).collect::<Vec<u16>>(), want, "{b:x?}");
                let expected = from_utf16(&mut h, &want, Birth::Normal);
                assert!(equals(got, expected));
                let valid = core::str::from_utf8(&b).is_ok();
                assert_eq!(utf8_units(&b), valid.then_some(want.len()), "{b:x?}");
            }
            for text in ["", "a", "é", "漢字", "😀", "a😀é\u{feff}", "\u{10ffff}"] {
                let got = decode_utf8(&mut h, text.as_bytes(), Birth::Normal);
                let want: Vec<u16> = text.encode_utf16().collect();
                assert_eq!(units(got).collect::<Vec<u16>>(), want);
            }
            // a long text: block validation and the unit count past any word / vector width
            let long: Vec<u8> = "ab漢😀é".repeat(5000).into_bytes();
            assert_eq!(utf8_units(&long), Some("ab漢😀é".encode_utf16().count() * 5000));
            // 0xED in every position of a block, with and without a surrogate after it (Hangul is 0xED 0x80..=0x9F)
            for at in 0..70 {
                let mut b = std::vec![0x61u8; 70];
                b[at] = 0xed;
                assert!(!has_surrogate(&b));
                if at + 1 < b.len() {
                    b[at + 1] = 0x9f;
                    assert!(!has_surrogate(&b));
                    b[at + 1] = 0xa0;
                    assert!(has_surrogate(&b));
                }
            }
        }
    }
    #[test]
    fn encode_matches_the_unit_loop() {
        unsafe {
            let mut h = Heap::detached();
            let mut seed = 0xe1c0u32;
            let alphabet: [u16; 12] = [0x41, 0x7f, 0x80, 0x7ff, 0x800, 0xffff, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xed00, 0xfeff];
            for round in 0..4000 {
                let len = rnd(&mut seed, if round % 10 == 0 { 80 } else { 8 }) as usize;
                let text: Vec<u16> = (0..len).map(|_| alphabet[rnd(&mut seed, 12) as usize]).collect();
                let wide = from_utf16(&mut h, &text, Birth::Normal);
                // the same units as WTF-8 (a pair spelled as one 4-byte sequence, lone halves as 3 bytes) and, when
                // the units form one, as two 3-byte halves (non-canonical WTF-8)
                let mut wtf8 = std::vec![0u8; text.len() * 3];
                let n = encoding::utf16_to_utf8(&text, &mut wtf8).unwrap();
                let canonical = from_utf8(&mut h, &wtf8[..n], Birth::Normal);
                let mut split = Vec::new();
                for &u in &text {
                    let mut buf = [0u8; 3];
                    let k = encoding::utf16_to_utf8(&[u], &mut buf).unwrap();
                    split.extend_from_slice(&buf[..k]);
                }
                let halves = from_utf8(&mut h, &split, Birth::Normal);
                let full = reference_encode(&text, usize::MAX).1;
                for s in [wide, canonical, halves] {
                    assert!(!s.is_null());
                    assert_eq!(utf8_length(s), full.len(), "{text:x?}");
                    for capacity in 0..=full.len() + 1 {
                        let (read, want) = reference_encode(&text, capacity);
                        let mut out = std::vec![0xaau8; capacity];
                        let w = encode_utf8(s, &mut out);
                        assert_eq!(&out[..w], &want[..], "{text:x?} capacity {capacity}");
                        assert!(out[w..].iter().all(|&x| x == 0xaa));
                        // encodeInto's read count from the bytes written
                        assert_eq!(utf8_units(&out[..w]), Some(read));
                        if let Repr::Wide(units) = repr(s) {
                            assert_eq!(encode_units(units, &mut out), (read, w));
                        }
                    }
                }
            }
            let ascii = from_ascii(&mut h, b"hello", Birth::Normal);
            let mut out = [0u8; 3];
            assert_eq!(encode_utf8(ascii, &mut out), 3);
            assert_eq!(&out, b"hel");
        }
    }
}
