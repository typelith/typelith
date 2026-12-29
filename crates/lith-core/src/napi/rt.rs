//! Small helpers over the `lithrt_*` entries. Values they return carry no count (fresh objects sit in the ZCT, borrowed
//! ones are owned elsewhere) unless the doc says otherwise; callers root them in a handle scope before the next
//! allocation that could collect.
use super::{
    env::{Res, E},
    types::*,
};
use lith_abi as abi;

pub(super) use crate::kernel::ptr;

/// A fresh empty anonymous object (a bare TYPE_RECORD) with one count.
pub(super) unsafe fn record(iso: *mut abi::Isolate) -> Option<abi::Value> {
    let heap = abi::lithrt_isolate_heap(iso);
    let table = abi::lithrt_table_new(heap, abi::TYPE_RECORD, abi::BIRTH_REGISTER_ZCT);
    if table.0.is_null() {
        return None;
    }
    let value = table.value();
    abi::lithrt_gc_retain(value);
    Some(value)
}

pub(super) unsafe fn string(e: E, text: &str) -> Res<abi::Value> {
    let length = u32::try_from(text.len()).map_err(|_| napi_invalid_arg)?;
    let s = abi::lithrt_string_from_utf8(e.heap(), text.as_ptr(), length, abi::BIRTH_REGISTER_ZCT);
    if s.0.is_null() {
        return e.fail(napi_generic_failure, "out of memory");
    }
    Ok(s.value())
}
pub(super) unsafe fn string_units(e: E, units: &[u16]) -> Res<abi::Value> {
    let length = u32::try_from(units.len()).map_err(|_| napi_invalid_arg)?;
    let s = abi::lithrt_string_from_utf16(e.heap(), units.as_ptr(), length, abi::BIRTH_REGISTER_ZCT);
    if s.0.is_null() {
        return e.fail(napi_generic_failure, "out of memory");
    }
    Ok(s.value())
}
pub(super) fn is_string(value: abi::Value) -> bool {
    value.is_heap_ref() && unsafe { abi::lithrt_value_is_string(value) }
}
pub(super) fn is_bigint(value: abi::Value) -> bool {
    unsafe { abi::lithrt_value_is_bigint(value) }
}
pub(super) fn is_function(e: E, value: abi::Value) -> bool {
    value.is_heap_ref() && unsafe { abi::lithrt_value_is_function(e.heap(), value) }
}
/// An object in the Node-API sense: a heap value that is neither a string nor a bigint (functions included).
pub(super) fn is_object(value: abi::Value) -> bool {
    value.is_heap_ref() && !is_string(value) && !is_bigint(value)
}
pub(super) fn is_array(value: abi::Value) -> bool {
    value.is_heap_ref() && unsafe { abi::lithrt_value_is_array(value) }
}
/// The std brand of a value's type (`STD_BRAND_*`), 0 for none.
pub(super) fn brand(e: E, value: abi::Value) -> u32 {
    if !value.is_heap_ref() {
        return 0;
    }
    let flags = unsafe { abi::lithrt_type_flags(e.heap(), abi::lithrt_value_type(value)) };
    (flags & abi::TYPE_STD_BRAND_MASK) >> abi::TYPE_STD_BRAND_SHIFT
}

pub(super) unsafe fn units(e: E, s: abi::Value) -> Vec<u16> {
    let length = abi::lithrt_string_length(e.heap(), ptr(s));
    let mut out = vec![0u16; length as usize];
    if abi::lithrt_string_copy_units(e.heap(), ptr(s), 0, length, out.as_mut_ptr(), length) != abi::STATUS_OK {
        out.clear();
    }
    out
}
pub(super) unsafe fn text(e: E, s: abi::Value) -> String {
    String::from_utf16_lossy(&units(e, s))
}

/// A property key, in UTF-16 units: as text, two keys with different lone surrogates would be one.
#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) struct Key(Vec<u16>);
impl From<&str> for Key {
    fn from(text: &str) -> Self {
        Self(text.encode_utf16().collect())
    }
}
impl Key {
    /// Strings, and numbers by their canonical spelling (symbols do not exist at runtime).
    pub(super) unsafe fn of(e: E, key: abi::Value) -> Res<Self> {
        if is_string(key) {
            return Ok(Self(units(e, key)));
        }
        if key.is_number() {
            return Ok(number_text(e, key.as_number()).as_str().into());
        }
        Err(napi_name_expected)
    }
    pub(super) unsafe fn string(&self, e: E) -> Res<abi::Value> {
        string_units(e, &self.0)
    }
    /// The key as an array index (the canonical numeric string of an integer below 2^32 - 1).
    pub(super) fn index(&self) -> Option<u32> {
        if self.0.is_empty() || self.0.len() > 10 || (self.0[0] == u16::from(b'0') && self.0.len() > 1) {
            return None;
        }
        let n = self.0.iter().try_fold(0u64, |n, &u| Some(10 * n + u64::from(char::from(u8::try_from(u).ok()?).to_digit(10)?)))?;
        u32::try_from(n).ok().filter(|&n| n != u32::MAX)
    }
}
pub(super) unsafe fn number_text(e: E, n: f64) -> String {
    let s = abi::lithrt_number_to_string(e.heap(), n, 10, abi::BIRTH_REGISTER_ZCT);
    if s.0.is_null() {
        return n.to_string();
    }
    text(e, s.value())
}

/// A C string argument: NUL-terminated, or `length` bytes unless that is `NAPI_AUTO_LENGTH`.
pub(super) unsafe fn c_bytes<'a>(data: *const c_char, length: usize) -> Res<&'a [u8]> {
    if data.is_null() {
        return if length == 0 { Ok(&[]) } else { Err(napi_invalid_arg) };
    }
    if length == NAPI_AUTO_LENGTH {
        return Ok(std::ffi::CStr::from_ptr(data).to_bytes());
    }
    if length > i32::MAX as usize {
        return Err(napi_invalid_arg);
    }
    Ok(std::slice::from_raw_parts(data.cast(), length))
}
pub(super) unsafe fn c_str(data: *const c_char) -> Res<String> {
    if data.is_null() {
        return Err(napi_invalid_arg);
    }
    Ok(String::from_utf8_lossy(std::ffi::CStr::from_ptr(data).to_bytes()).into_owned())
}

/// Calls `function` (borrowed) through the runtime: `this` is not passed (a Rust caller's call is this-less);
/// Node-API functions take the direct path in function.rs instead.
pub(super) unsafe fn call(e: E, function: abi::Value, args: &[abi::Value]) -> Res<abi::Value> {
    let mut out = abi::VAL_UNDEFINED;
    let argc = u32::try_from(args.len()).map_err(|_| napi_invalid_arg)?;
    let status = abi::lithrt_call(e.iso(), ptr(function), args.as_ptr(), argc, &mut out);
    e.check(status)?;
    Ok(out)
}

/// A reflected std global (`Error`, `Promise`, ...), `None` when the program has none.
pub(super) unsafe fn std_global(e: E, name: &str) -> Res<Option<abi::Value>> {
    Ok(std_global_value(e, string(e, name)?))
}
pub(super) unsafe fn std_global_value(e: E, name: abi::Value) -> Option<abi::Value> {
    let value = abi::lithrt_reflect_global(e.iso(), ptr(name));
    (value != abi::VAL_UNDEFINED && value != abi::VAL_HOLE).then_some(value)
}
/// Calls the `@reflect` method `name` of `object`.
pub(super) unsafe fn reflect_call(e: E, object: abi::Value, name: &str, args: &[abi::Value]) -> Res<abi::Value> {
    let key = string(e, name)?;
    let mut out = abi::VAL_UNDEFINED;
    let status = abi::lithrt_reflect_call(e.iso(), object, ptr(key), args.as_ptr(), args.len() as u32, &mut out);
    e.check(status)?;
    Ok(out)
}
