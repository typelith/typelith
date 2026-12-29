//! Heap-facing adapters for E's allocation-free number conversion library.
use super::*;
use crate::number::{self, FormatError, NumberText};

/// Borrow the whole string, preferring its UTF-16 cache when materialized.
unsafe fn with_text<R>(s: ObjectPtr<StringHeader>, f: impl FnOnce(NumberText<'_>) -> R) -> R {
    match string::repr(s.0.cast()) {
        string::Repr::Ascii(b) | string::Repr::Wtf8(b) => f(NumberText::Utf8(b)),
        string::Repr::Wide(w) => f(NumberText::Utf16(w)),
    }
}
entry!(
    LithrtNumberParseFn,
    fn lithrt_number_parse(s: ObjectPtr<StringHeader>) -> f64 {
        with_text(s, number::from_string)
    }
);
entry!(
    LithrtNumberParseFloatFn,
    fn lithrt_number_parse_float(s: ObjectPtr<StringHeader>) -> f64 {
        with_text(s, number::parse_float)
    }
);
entry!(
    LithrtNumberParseIntFn,
    fn lithrt_number_parse_int(s: ObjectPtr<StringHeader>, radix: i32) -> f64 {
        with_text(s, |text| number::parse_int(text, radix))
    }
);
/// A heap string of the formatted ASCII text, or null on a format error or a
/// failed allocation. Formatters only write ASCII, so the payload is copied as is.
unsafe fn ascii_string(
    h: *mut lith_abi::Heap,
    text: Result<&[u8], FormatError>,
    birth: Birth,
) -> ObjectPtr<StringHeader> {
    let Ok(text) = text else {
        return ObjectPtr::null();
    };
    debug_assert!(text.is_ascii());
    ObjectPtr::from_header(string::ascii_copy(heap(h), text, birth).cast())
}
// M5 lowers numeric computed property keys directly to the ABI, bypassing
// the standard library number cache. A small direct-mapped window retains
// repeated indices across scans without interning arbitrary numbers.
const INDEX_WINDOW: usize = 8192;
unsafe fn decimal_key(heap: &mut Heap, index: u32) -> ObjectPtr<StringHeader> {
    let slot = index as usize % INDEX_WINDOW;
    if heap.decimal_keys.is_empty() {
        heap.decimal_keys.resize(INDEX_WINDOW, (0, VAL_UNDEFINED));
    }
    let (key, old) = heap.decimal_keys[slot];
    if key == index {
        return ObjectPtr::from_header(old.as_ptr());
    }
    let mut out = [0u8; 10];
    let digits = crate::number::unsigned_digits(index, &mut out);
    let s = string::ascii_copy(heap, digits, Birth::Normal);
    if !s.is_null() {
        // Repeated index lookups can use the same property hint from the first probe.
        string::hash(s);
        let value = Value::from_ptr(s);
        count::retain(value);
        let (_, previous) = mem::replace(&mut heap.decimal_keys[slot], (index, value));
        count::release(heap, previous);
    }
    ObjectPtr::from_header(s.cast())
}

entry!(
    LithrtNumberToStringFn,
    fn lithrt_number_to_string(
        h: *mut lith_abi::Heap,
        v: f64,
        radix: u32,
        birth: u32,
    ) -> ObjectPtr<StringHeader> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        if radix == 10 {
            let index = v as u32;
            if index >= 10 && index as f64 == v && matches!(b, Birth::Normal) && heap(h).collects() {
                return decimal_key(heap(h), index);
            }
            let mut out = [0; number::MAX_SHORTEST_LEN];
            return ascii_string(h, number::to_string_ascii(v, &mut out), b);
        }
        let mut out = [0; number::MAX_FORMAT_LEN];
        let text = number::to_string_radix(v, radix as i32, &mut out);
        ascii_string(h, text.map(str::as_bytes), b)
    }
);
macro_rules! format_number {
    ($abi:ident, fn $name:ident($op:ident, $convert:expr)) => {
        entry!(
            $abi,
            fn $name(
                h: *mut lith_abi::Heap,
                v: f64,
                digits: i32,
                birth: u32,
            ) -> ObjectPtr<StringHeader> {
                let Some(b) = Birth::from_raw(birth) else {
                    return ObjectPtr::null();
                };
                let mut out = [0; number::MAX_DIGITS_LEN];
                let digits = if digits == -1 { None } else { Some(digits) };
                ascii_string(h, number::$op(v, ($convert)(digits), &mut out).map(str::as_bytes), b)
            }
        );
    };
}
format_number!(LithrtNumberToFixedFn, fn lithrt_number_to_fixed(to_fixed, |d: Option<i32>| d.unwrap_or(0)));
format_number!(LithrtNumberToPrecisionFn, fn lithrt_number_to_precision(to_precision, std::convert::identity));
format_number!(LithrtNumberToExponentialFn, fn lithrt_number_to_exponential(to_exponential, std::convert::identity));
entry!(
    inline LithrtNumberAsciiFn,
    fn lithrt_number_ascii(v: f64, dest: *mut u8, capacity: usize) -> usize {
        let mut out = [0; number::MAX_SHORTEST_LEN];
        let Ok(s) = number::to_string_ascii(v, &mut out) else {
            return 0;
        };
        if !dest.is_null() && capacity >= s.len() {
            ptr::copy_nonoverlapping(s.as_ptr(), dest, s.len());
        }
        s.len()
    }
);
#[cfg(test)]
mod tests {
    use super::*;
    unsafe fn input(s: ObjectPtr<StringHeader>) -> Vec<u16> {
        string::units(s.0.cast()).collect()
    }
    #[test]
    fn decimal_key_hit_and_collision() {
        unsafe {
            let mut heap = Heap::new(crate::heap::Mode::Isolate, ptr::null());
            let h = (&mut heap as *mut Heap).cast();
            for n in [10, 65535, 10 + INDEX_WINDOW as u32, u32::MAX, 10] {
                let first = lithrt_number_to_string(h, n as f64, 10, BIRTH_REGISTER_ZCT);
                let next = lithrt_number_to_string(h, n as f64, 10, BIRTH_REGISTER_ZCT);
                assert_eq!(first.0, next.0);
                assert_eq!(input(next), n.to_string().encode_utf16().collect::<Vec<_>>());
            }
        }
    }

    #[test]
    fn number_string_round_trip() {
        unsafe {
            let mut heap = Heap::detached();
            let h = (&mut heap as *mut Heap).cast();
            for v in [
                0.0,
                -0.0,
                1e-7,
                1e21,
                f64::MIN_POSITIVE,
                f64::MAX,
                f64::INFINITY,
                f64::NAN,
            ] {
                let s = lithrt_number_to_string(h, v, 10, 0);
                assert!(!s.0.is_null());
                let x = lithrt_number_parse(s);
                assert!(x == v || x.is_nan() && v.is_nan());
            }
            let s = lithrt_number_to_fixed(h, 1.25, 1, 0);
            assert_eq!(input(s), [49, 46, 51]);
        }
    }

    /// Every representation parses like the corresponding UTF-16 text.
    #[test]
    fn parse_in_every_representation() {
        unsafe {
            let mut heap = Heap::detached();
            let texts = [
                " -12.5e3 ",
                "x0.1000000000000000055511151231257827y",
                "é1.7976931348623157e308é",
                "😀9007199254740993😀",
                "  0x1F  ",
                "[123456789012345678901234567890e-30]",
            ];
            for text in texts {
                let units: Vec<u16> = text.encode_utf16().collect();
                let ascii = text.is_ascii();
                let mut strings = Vec::new();
                strings.push(string::from_utf16(&mut heap, &units, Birth::Normal));
                strings.push(string::from_utf8(&mut heap, text.as_bytes(), Birth::Normal));
                let cached = string::from_utf8(&mut heap, text.as_bytes(), Birth::Normal);
                string::flat(&mut heap, cached);
                strings.push(cached);
                if ascii {
                    strings.push(string::from_ascii(&mut heap, text.as_bytes(), Birth::Normal));
                }
                for &s in &strings {
                    assert!(!s.is_null());
                    let sp = ObjectPtr::from_header(s.cast());
                    let whole = number::from_string(NumberText::Utf16(&units));
                    let got = lithrt_number_parse(sp);
                    assert!(got.to_bits() == whole.to_bits() || got.is_nan() && whole.is_nan());
                    let float = number::parse_float(NumberText::Utf16(&units));
                    let got = lithrt_number_parse_float(sp);
                    assert!(got.to_bits() == float.to_bits() || got.is_nan() && float.is_nan());
                    let int = number::parse_int(NumberText::Utf16(&units), 0);
                    let got = lithrt_number_parse_int(sp, 0);
                    assert!(got.to_bits() == int.to_bits() || got.is_nan() && int.is_nan());
                }
            }
        }
    }

    /// The fixed-size formatting buffers hold the longest outputs.
    #[test]
    fn format_entries_fit_their_buffers() {
        unsafe {
            let mut heap = Heap::detached();
            let h = (&mut heap as *mut Heap).cast();
            let below_1e21 = f64::from_bits(1e21f64.to_bits() - 1);
            for v in [
                -below_1e21,
                -f64::from_bits(1),
                -f64::MAX,
                -1.2345678901234567e-308,
                -2.2250738585072014e-308,
                -0.000001234567890123456,
            ] {
                assert!(!lithrt_number_to_string(h, v, 10, 0).0.is_null());
                assert!(!lithrt_number_to_string(h, v, 2, 0).0.is_null());
                for d in [0, 1, 20, 21, 99, 100] {
                    assert!(!lithrt_number_to_fixed(h, v, d, 0).0.is_null(), "{v} {d}");
                    assert!(!lithrt_number_to_exponential(h, v, d, 0).0.is_null());
                    if d > 0 {
                        assert!(!lithrt_number_to_precision(h, v, d, 0).0.is_null());
                    }
                }
                let mut out = [0u8; 32];
                assert!(lithrt_number_ascii(v, out.as_mut_ptr(), out.len()) > 0);
            }
            let s = lithrt_number_to_fixed(h, -below_1e21, 100, 0);
            assert_eq!(input(s).len(), 1 + 21 + 1 + 100);
        }
    }
}
