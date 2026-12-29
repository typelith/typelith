use super::*;
use crate::json;
use lith_core::json::Tape;

macro_rules! builder {
    ($heap:expr) => {{
        use json::Build::*;
        let heap = $heap;
        |op| {
            let status = match op {
                Array => return Value::from_ptr(array::new(heap, TYPE_VALUE_ARRAY, 0, Birth::Normal)),
                Object => return Value::from_ptr(table::new(heap, TYPE_RECORD, Birth::Normal)),
                Bytes(s) => return Value::from_ptr(string::from_utf8(heap, s, Birth::Normal)),
                Wide(s) => return Value::from_ptr(string::from_utf16(heap, s, Birth::Normal)),
                Pin(k) => { count::pin(k); return VAL_UNDEFINED; }
                Unpin(k) => { count::unpin(heap, k); return VAL_UNDEFINED; }
                Set(o, k, v) => table::set(heap, o.as_ptr(), k, v),
                Push(a, v) => array::push(heap, a.as_ptr(), v),
            };
            if status == STATUS_OK { VAL_UNDEFINED } else { VAL_NULL }
        }
    }};
}

// The regular object ABI boundary owns all raw heap access. The JSON
// consumer borrows the original variant, even if a wide cache exists.
entry!(
    LithrtJsonParseFn,
    fn lithrt_json_parse(
        h: *mut lith_abi::Heap,
        text: ObjectPtr<StringHeader>,
        output: ObjectPtr<ArrayObject<Value>>,
    ) -> Value {
        let src = json::source(string::repr(text.0.cast()));
        let heap = heap(h);
        json::parse(&src, output.value(), builder!(heap))
    }
);
entry!(
    LithrtJsonQuoteFn,
    fn lithrt_json_quote(
        text: ObjectPtr<StringHeader>,
        bytes: ObjectPtr<BytesObject>,
        offset: usize,
        wide: bool,
    ) -> usize {
        // Only private builder storage may be borrowed. Write what fits and
        // report the exact space needed for a retry after escape expansion.
        let p = bytes.0.cast::<BytesObject>();
        let width = if wide { 2 } else { 1 };
        let start = offset.checked_mul(width).unwrap();
        assert!(bytes::range(p, start, 0) && writable(p.cast()) && !shared::is_shared(p));
        let dst = core::slice::from_raw_parts_mut((*p).data.add(start), (*p).length - start);
        let s = text.0.cast::<StringHeader>();
        if !wide {
            let string::Repr::Ascii(src) = string::repr(s) else { unreachable!() };
            if lith_core::json::escape_run(src) == src.len() {
                if dst.len() >= src.len() + 2 {
                    dst[0] = 34;
                    dst[1..1 + src.len()].copy_from_slice(src);
                    dst[1 + src.len()] = 34;
                }
                return src.len() + 2;
            }
        }
        let mut slots = dst.chunks_exact_mut(width);
        let mut n = 0;
        json::quote(string::units(s), |u| {
            if let Some(slot) = slots.next() {
                if wide { slot.copy_from_slice(&u.to_le_bytes()); } else { slot[0] = u as u8; }
            }
            n += 1;
        });
        n
    }
);

// Both referenced objects are immutable for the lifetime of this private
// cursor. Store offsets in GC-owned bytes, never an address in a JS number.
entry!(
    LithrtJsonOpenFn,
    fn lithrt_json_open(
        h: *mut lith_abi::Heap,
        text: ObjectPtr<StringHeader>,
        output: ObjectPtr<ArrayObject<Value>>,
    ) -> Value {
        let src = json::source(string::repr(text.0.cast()));
        let heap = heap(h);
        let tape = match Tape::scan(&src) {
            Ok(t) => t,
            Err(e) => return Value::from_ptr(string::from_utf16(heap, &json::diagnostic(&src, e), Birth::Normal)),
        };
        let normalized = match src {
            std::borrow::Cow::Borrowed(_) => text.value(),
            std::borrow::Cow::Owned(_) => Value::from_ptr(string::from_utf8(heap, &src, Birth::Normal)),
        };
        // Root the normalized text across allocation. Roll back a partial cursor on failure.
        let out = output.0.cast::<ArrayObject<Value>>();
        let len = (*out).length;
        if normalized == VAL_NULL || array::push(heap, out, normalized) != STATUS_OK {
            return VAL_NULL;
        }
        let bytes = bytes::new(heap, tape.bytes().len(), Birth::Normal);
        if bytes.is_null() || array::push(heap, out, Value::from_ptr(bytes)) != STATUS_OK {
            array::set_length(heap, output.0, len);
            return VAL_NULL;
        }
        ptr::copy_nonoverlapping(tape.bytes().as_ptr(), (*bytes).data, tape.bytes().len());
        VAL_UNDEFINED
    }
);

macro_rules! cursor {
    ($c:expr,$t:ident,$body:expr) => {{
        let s = array::get_boxed($c.0, 0).unwrap();
        let buffer = array::get_boxed($c.0, 1).unwrap();
        assert!(value::is_string(s) && value::type_of(buffer) == TYPE_BYTES);
        let src = json::source(string::repr(s.as_ptr()));
        let b = &*buffer.as_ptr::<BytesObject>();
        assert!(!b.data.is_null());
        let $t = Tape::view(&src, core::slice::from_raw_parts(b.data, b.length));
        $body
    }};
}
entry!(
    LithrtJsonKindFn,
    fn lithrt_json_kind(c: ObjectPtr<ArrayObject<Value>>, i: u32) -> u32 {
        cursor!(c, t, t.kind(i as usize) as u32)
    }
);
entry!(
    LithrtJsonNextFn,
    fn lithrt_json_next(c: ObjectPtr<ArrayObject<Value>>, i: u32) -> u32 {
        cursor!(c, t, t.next(i as usize) as u32)
    }
);
entry!(
    LithrtJsonKeyHashFn,
    fn lithrt_json_key_hash(c: ObjectPtr<ArrayObject<Value>>, i: u32) -> u32 {
        cursor!(c, t, json::key_hash(t.scalar(i as usize).unwrap()))
    }
);
entry!(
    LithrtJsonNumberFn,
    fn lithrt_json_number(c: ObjectPtr<ArrayObject<Value>>, i: u32) -> f64 {
        cursor!(c, t, json::number(&t, i as usize))
    }
);
entry!(
    LithrtJsonStringFn,
    fn lithrt_json_string(
        h: *mut lith_abi::Heap,
        c: ObjectPtr<ArrayObject<Value>>,
        i: u32,
    ) -> Value {
        cursor!(c, t, json::string(t.scalar(i as usize).unwrap(), &mut builder!(heap(h))))
    }
);
entry!(
    LithrtJsonMatchFn,
    fn lithrt_json_match(
        c: ObjectPtr<ArrayObject<Value>>,
        i: u32,
        key: ObjectPtr<StringHeader>,
    ) -> bool {
        let key = json::source(string::repr(key.0.cast()));
        cursor!(c, t, json::matches_key(&t, i as usize, &key))
    }
);
entry!(
    LithrtJsonReadFn,
    fn lithrt_json_read(
        h: *mut lith_abi::Heap,
        c: ObjectPtr<ArrayObject<Value>>,
        i: u32,
        output: ObjectPtr<ArrayObject<Value>>,
    ) -> Value {
        cursor!(
            c,
            t,
            json::read(&t, i as usize, output.value(), builder!(heap(h)))
        )
    }
);

// The first non-number reports its token index to the ordinary TS error path.
entry!(
    LithrtJsonNumbersFn,
    fn lithrt_json_numbers(
        h: *mut lith_abi::Heap,
        c: ObjectPtr<ArrayObject<Value>>,
        i: u32,
    ) -> Value {
        cursor!(c, t, {
            let heap = heap(h);
            let start = i as usize + 1;
            let end = t.next(i as usize);
            let a = array::new(heap, TYPE_NUMBER_ARRAY, (end - start) as u32, Birth::Normal);
            if a.is_null() { return VAL_NULL; }
            for j in start..end {
                if !matches!(t.kind(j), b'-' | b'0'..=b'9') {
                    return Value::from_f64(j as f64);
                }
                let v = json::number(&t, j) as JsFloat;
                if array::set(heap, a.cast(), (j - start) as u32, v) != STATUS_OK { return VAL_NULL; }
            }
            Value::from_ptr(a)
        })
    }
);

#[test]
fn quote_expansion_retries_without_managed_births() {
    unsafe {
        let mut h = Heap::new(crate::heap::Mode::Detached, ptr::null());
        let text = string::from_utf16(&mut h, &[0x22, 0xd800, 10], Birth::Normal);
        let text = ObjectPtr::from_header(text.cast());
        let tiny = ObjectPtr::from_header(bytes::new(&mut h, 12, Birth::Normal).cast());
        let p = bytes::new(&mut h, 26, Birth::Normal);
        let full = ObjectPtr::from_header(p.cast());
        let before = h.allocator.allocation_requests;
        assert_eq!(lithrt_json_quote(text, tiny, 1, true), 12);
        assert_eq!(lithrt_json_quote(text, full, 1, true), 12);
        assert_eq!(h.allocator.allocation_requests, before);
        let expected: Vec<u8> = r#""\"\ud800\n""#.encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(core::slice::from_raw_parts((*p).data.add(2), 24), expected);
    }
}

#[test]
fn json_oom_parse() {
    unsafe {
        let mut h = Heap::detached();
        let output = ObjectPtr::from_header(array::new(&mut h, TYPE_VALUE_ARRAY, 0, Birth::Normal));
        let text = ObjectPtr::from_header(string::from_ascii(&mut h, b"[null]", Birth::Normal).cast());
        let literal = ObjectPtr::from_header(string::from_ascii(&mut h, b"null", Birth::Normal).cast());
        h.fail_allocations = true;
        assert_eq!(lithrt_json_parse((&raw mut h).cast(), literal, output), VAL_UNDEFINED);
        assert_eq!(array::get_boxed(output.0, 0), Some(VAL_NULL));
        assert_eq!(lithrt_json_parse((&raw mut h).cast(), text, output), VAL_NULL);
    }
}

#[test]
fn json_numbers_reports_absolute_bad_token_inside_object() {
    unsafe {
        let mut h = Heap::detached();
        let cursor = ObjectPtr::from_header(array::new(&mut h, TYPE_VALUE_ARRAY, 0, Birth::Normal));
        let text = ObjectPtr::from_header(string::from_ascii(&mut h, br#"{"wire":[1,"bad"]}"#, Birth::Normal).cast());
        let hp = (&raw mut h).cast();
        assert_eq!(lithrt_json_open(hp, text, cursor), VAL_UNDEFINED);
        // The reader derives path $.wire[1] from the array start (2) and preserves offset 4.
        assert_eq!(lithrt_json_numbers(hp, cursor, 2), Value::from_f64(4.0));
    }
}

#[test]
fn json_oom_cursor() {
    unsafe {
        let mut h = Heap::detached();
        let mut array = || ObjectPtr::from_header(array::new(&mut h, TYPE_VALUE_ARRAY, 0, Birth::Normal));
        let (cursor, output) = (array(), array());
        let text = ObjectPtr::from_header(string::from_ascii(&mut h, br#"["long",[1]]"#, Birth::Normal).cast());
        let hp = (&raw mut h).cast();
        assert_eq!(lithrt_json_open(hp, text, cursor), VAL_UNDEFINED);
        h.fail_allocations = true;
        assert_eq!(lithrt_json_open(hp, text, output), VAL_NULL);
        assert_eq!(array::get_boxed(output.0, 0), None);
        assert_eq!(lithrt_json_string(hp, cursor, 1), VAL_NULL);
        assert_eq!(lithrt_json_read(hp, cursor, 0, output), VAL_NULL);
        assert_eq!(lithrt_json_numbers(hp, cursor, 2), VAL_NULL);
    }
}
