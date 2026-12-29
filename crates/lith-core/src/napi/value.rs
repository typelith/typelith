//! Node-API Group 2: primitives, coercions, strings, BigInt and externals.
use super::{
    env::{arg, put, Res, E},
    rt,
    state::Finalizer,
    types::*,
};
use lith_abi as abi;

/// A native vtable in a static (its pointers are to statics).
pub(super) struct VTable(pub(super) abi::NativeVTable);
// SAFETY: immutable; every pointer in it is to a static.
unsafe impl Sync for VTable {}
pub(super) unsafe extern "C" fn no_trace(_: *mut abi::NativeObject, _: *mut c_void, _: abi::NativeVisitFn) {}
pub(super) unsafe extern "C" fn no_drop(_: *mut abi::NativeObject) {}

#[repr(C)]
struct External {
    header: abi::NativeObject,
    data: *mut c_void,
}
static EXTERNAL: VTable = VTable(abi::NativeVTable {
    type_id: std::ptr::null(),
    type_name: b"napi_external".as_ptr(),
    type_name_length: 13,
    size: std::mem::size_of::<External>(),
    align: std::mem::align_of::<External>(),
    data_offset: std::mem::offset_of!(External, data),
    flags: 0,
    trace: no_trace,
    drop: no_drop,
    call: None,
});
pub(super) fn external_data(e: E, value: abi::Value) -> Option<*mut c_void> {
    if !value.is_heap_ref() || !std::ptr::eq(unsafe { abi::lithrt_native_vtable(e.heap(), value) }, &EXTERNAL.0) {
        return None;
    }
    Some(unsafe { (*(value.0 as *const External)).data })
}

fn to_uint32(d: f64) -> u32 {
    if !d.is_finite() {
        return 0;
    }
    d.trunc().rem_euclid(4_294_967_296.0) as u32
}
fn number(e: E, value: napi_value) -> Res<f64> {
    let value = e.value(value)?;
    if !value.is_number() {
        return Err(napi_number_expected);
    }
    Ok(value.as_number())
}
fn push_number(e: E, n: f64, result: *mut napi_value) -> Res {
    unsafe { put(result, e.push(abi::Value::number(n))) }
}

/// A BigInt's register pair (inline i128, or the heap object and `BIGINT_HEAP_TAG`).
pub(super) unsafe fn bigint_reg(value: abi::Value) -> Res<[u64; 2]> {
    let mut reg = [0u64; 2];
    if abi::lithrt_bigint_reg(value, reg.as_mut_ptr()) != abi::STATUS_OK {
        return Err(napi_bigint_expected);
    }
    Ok(reg)
}
unsafe fn bigint_op(e: E, op: u32, a: [u64; 2], b: [u64; 2]) -> Res<[u64; 2]> {
    let mut out = [0u64; 2];
    if abi::lithrt_bigint_binary(e.heap(), op, a[0], a[1], b[0], b[1], out.as_mut_ptr()) != abi::STATUS_OK {
        return e.fail(napi_generic_failure, "BigInt operation failed");
    }
    Ok(out)
}
unsafe fn bigint_value(e: E, reg: [u64; 2]) -> Res<abi::Value> {
    let value = abi::lithrt_bigint_box(e.iso(), reg[0], reg[1]);
    if value == abi::VAL_EXCEPTION {
        return Err(e.catch());
    }
    Ok(value)
}
fn inline(n: i128) -> [u64; 2] {
    [n as u64, (n >> 64) as u64]
}
/// `value` truncated to 64 bits (`BigInt.asIntN` / `asUintN`) and whether that lost nothing.
unsafe fn bigint_64(e: E, value: napi_value, signed: bool) -> Res<(u64, bool)> {
    let reg = bigint_reg(e.value(value)?)?;
    let mut out = [0u64; 2];
    if abi::lithrt_bigint_as_n(e.heap(), 64, signed, reg[0], reg[1], out.as_mut_ptr()) != abi::STATUS_OK {
        return e.fail(napi_generic_failure, "BigInt operation failed");
    }
    Ok((out[0], abi::lithrt_bigint_compare(reg[0], reg[1], out[0], out[1]) == 0))
}

/// The terminating-NUL copy of `units` into a C buffer of `size` elements (Node's string getters).
unsafe fn copy_out<T: Copy + Default>(units: &[T], buf: *mut T, size: usize, result: *mut usize) {
    if size == 0 {
        if !result.is_null() {
            result.write(0);
        }
        return;
    }
    let n = units.len().min(size - 1);
    std::ptr::copy_nonoverlapping(units.as_ptr(), buf, n);
    buf.add(n).write(T::default());
    if !result.is_null() {
        result.write(n);
    }
}
fn string_of(e: E, value: napi_value) -> Res<abi::Value> {
    let value = e.value(value)?;
    if !rt::is_string(value) {
        return Err(napi_string_expected);
    }
    Ok(value)
}

napi! {
    fn napi_get_undefined(env, result: *mut napi_value) {
        put(result, env.push(abi::VAL_UNDEFINED))
    }
    fn napi_get_null(env, result: *mut napi_value) {
        put(result, env.push(abi::VAL_NULL))
    }
    fn napi_get_boolean(env, value: bool, result: *mut napi_value) {
        put(result, env.push(if value { abi::VAL_TRUE } else { abi::VAL_FALSE }))
    }
    /// An object of its own whose missing properties read the program's reflected std globals (no script globals
    /// exist in a closed-world program).
    fn napi_get_global(env, result: *mut napi_value) {
        let global = env.state().global().ok_or(napi_generic_failure)?;
        put(result, env.push(global))
    }
    fn napi_typeof(env, value: napi_value, result: *mut napi_valuetype) {
        let v = env.value(value)?;
        let kind = match v {
            abi::VAL_UNDEFINED => napi_undefined,
            abi::VAL_NULL => napi_null,
            abi::VAL_TRUE | abi::VAL_FALSE => napi_boolean,
            _ if v.is_number() => napi_number,
            _ if rt::is_string(v) => napi_string,
            _ if rt::is_bigint(v) => napi_bigint,
            _ if rt::is_function(env, v) => napi_function,
            _ if external_data(env, v).is_some() => napi_external,
            _ if v.is_heap_ref() => napi_object,
            _ => return Err(napi_invalid_arg),
        };
        put(result, kind)
    }
    fn napi_strict_equals(env, lhs: napi_value, rhs: napi_value, result: *mut bool) {
        let (a, b) = (env.value(lhs)?, env.value(rhs)?);
        put(result, abi::lithrt_value_strict_equals(env.heap(), a, b))
    }
    fn napi_coerce_to_bool(env, value: napi_value, result: *mut napi_value) {
        let truthy = abi::lithrt_value_truthy(env.value(value)?);
        put(result, env.push(if truthy { abi::VAL_TRUE } else { abi::VAL_FALSE }))
    }
    fn napi_coerce_to_number(env, value: napi_value, result: *mut napi_value) {
        env.preamble()?;
        let v = env.value(value)?;
        let n = match v {
            abi::VAL_UNDEFINED => f64::NAN,
            abi::VAL_NULL | abi::VAL_FALSE => 0.0,
            abi::VAL_TRUE => 1.0,
            _ if v.is_number() => v.as_number(),
            _ if rt::is_string(v) => abi::lithrt_number_parse(rt::ptr(v)),
            _ if rt::is_bigint(v) => return super::error::throw_new(env, "TypeError", "Cannot convert a BigInt value to a number"),
            _ => super::projection::hook(env, "number", &[v])?.as_number(),
        };
        push_number(env, n, result)
    }
    fn napi_coerce_to_object(env, value: napi_value, result: *mut napi_value) {
        let v = env.value(value)?;
        if !rt::is_object(v) {
            return env.fail(napi_generic_failure, "lith has no primitive wrapper objects");
        }
        put(result, env.push(v))
    }
    fn napi_coerce_to_string(env, value: napi_value, result: *mut napi_value) {
        env.preamble()?;
        let v = env.value(value)?;
        let s = match v {
            abi::VAL_UNDEFINED => rt::string(env, "undefined")?,
            abi::VAL_NULL => rt::string(env, "null")?,
            abi::VAL_TRUE => rt::string(env, "true")?,
            abi::VAL_FALSE => rt::string(env, "false")?,
            _ if v.is_number() => rt::string(env, &rt::number_text(env, v.as_number()))?,
            _ if rt::is_string(v) => v,
            _ if rt::is_bigint(v) => {
                let reg = bigint_reg(v)?;
                let s = abi::lithrt_bigint_to_string(env.heap(), reg[0], reg[1], 10, abi::BIRTH_REGISTER_ZCT);
                if s.0.is_null() {
                    return Err(napi_generic_failure);
                }
                s.value()
            }
            _ => super::projection::hook(env, "text", &[v])?,
        };
        put(result, env.push(s))
    }
    fn napi_create_int32(env, value: i32, result: *mut napi_value) {
        push_number(env, value as f64, result)
    }
    fn napi_create_uint32(env, value: u32, result: *mut napi_value) {
        push_number(env, value as f64, result)
    }
    fn napi_create_int64(env, value: i64, result: *mut napi_value) {
        push_number(env, value as f64, result)
    }
    fn napi_create_double(env, value: f64, result: *mut napi_value) {
        push_number(env, value, result)
    }
    fn napi_create_bigint_int64(env, value: i64, result: *mut napi_value) {
        arg(result)?;
        let v = bigint_value(env, inline(value as i128))?;
        put(result, env.push(v))
    }
    fn napi_create_bigint_uint64(env, value: u64, result: *mut napi_value) {
        arg(result)?;
        let v = bigint_value(env, inline(value as i128))?;
        put(result, env.push(v))
    }
    fn napi_create_bigint_words(env, sign_bit: c_int, word_count: usize, words: *const u64, result: *mut napi_value) {
        env.preamble()?;
        arg(result)?;
        if word_count > i32::MAX as usize {
            return Err(napi_invalid_arg);
        }
        if word_count > 0 {
            arg(words)?;
        }
        let mut acc = inline(0);
        for i in (0..word_count).rev() {
            acc = bigint_op(env, abi::BIGINT_OP_SHL, acc, inline(64))?;
            acc = bigint_op(env, abi::BIGINT_OP_OR, acc, inline(*words.add(i) as i128))?;
        }
        if sign_bit != 0 {
            let mut out = [0u64; 2];
            if abi::lithrt_bigint_unary(env.heap(), abi::BIGINT_OP_NEG, acc[0], acc[1], out.as_mut_ptr()) != abi::STATUS_OK {
                return Err(napi_generic_failure);
            }
            acc = out;
        }
        let v = bigint_value(env, acc)?;
        put(result, env.push(v))
    }
    fn napi_create_string_utf8(env, str: *const c_char, length: usize, result: *mut napi_value) {
        arg(result)?;
        let text = String::from_utf8_lossy(rt::c_bytes(str, length)?);
        put(result, env.push(rt::string(env, &text)?))
    }
    fn napi_create_string_utf16(env, str: *const u16, length: usize, result: *mut napi_value) {
        arg(result)?;
        let units = if str.is_null() {
            if length != 0 {
                return Err(napi_invalid_arg);
            }
            &[][..]
        } else if length == NAPI_AUTO_LENGTH {
            let mut n = 0;
            while *str.add(n) != 0 {
                n += 1;
            }
            std::slice::from_raw_parts(str, n)
        } else if length > i32::MAX as usize {
            return Err(napi_invalid_arg);
        } else {
            std::slice::from_raw_parts(str, length)
        };
        put(result, env.push(rt::string_units(env, units)?))
    }
    fn napi_create_string_latin1(env, str: *const c_char, length: usize, result: *mut napi_value) {
        arg(result)?;
        let units: Vec<u16> = rt::c_bytes(str, length)?.iter().map(|&b| b as u16).collect();
        put(result, env.push(rt::string_units(env, &units)?))
    }
    fn napi_create_symbol(env, _description: napi_value, _result: *mut napi_value) {
        env.fail(napi_generic_failure, "lith has no runtime Symbol values")
    }
    fn napi_create_external(env, data: *mut c_void, finalize_cb: napi_finalize, finalize_hint: *mut c_void, result: *mut napi_value) {
        arg(result)?;
        let object = abi::lithrt_native_new(env.heap(), abi::TYPE_OPAQUE, &EXTERNAL.0);
        if object.0.is_null() {
            return env.fail(napi_generic_failure, "out of memory");
        }
        (*object.0.cast::<External>()).data = data;
        let value = object.value();
        let handle = env.push(value);
        if finalize_cb.is_some() {
            env.state().add_finalizer(value, Finalizer { env, cb: finalize_cb, data, hint: finalize_hint }).ok_or(napi_generic_failure)?;
        }
        put(result, handle)
    }
    fn napi_get_value_bool(env, value: napi_value, result: *mut bool) {
        match env.value(value)? {
            abi::VAL_TRUE => put(result, true),
            abi::VAL_FALSE => put(result, false),
            _ => Err(napi_boolean_expected),
        }
    }
    fn napi_get_value_int32(env, value: napi_value, result: *mut i32) {
        put(result, to_uint32(number(env, value)?) as i32)
    }
    fn napi_get_value_uint32(env, value: napi_value, result: *mut u32) {
        put(result, to_uint32(number(env, value)?))
    }
    fn napi_get_value_int64(env, value: napi_value, result: *mut i64) {
        let n = number(env, value)?;
        put(result, if n.is_finite() { n as i64 } else { 0 })
    }
    fn napi_get_value_double(env, value: napi_value, result: *mut f64) {
        put(result, number(env, value)?)
    }
    fn napi_get_value_bigint_int64(env, value: napi_value, result: *mut i64, lossless: *mut bool) {
        arg(result)?;
        arg(lossless)?;
        let (bits, exact) = bigint_64(env, value, true)?;
        put(result, bits as i64)?;
        put(lossless, exact)
    }
    fn napi_get_value_bigint_uint64(env, value: napi_value, result: *mut u64, lossless: *mut bool) {
        arg(result)?;
        arg(lossless)?;
        let (bits, exact) = bigint_64(env, value, false)?;
        put(result, bits)?;
        put(lossless, exact)
    }
    fn napi_get_value_bigint_words(env, value: napi_value, sign_bit: *mut c_int, word_count: *mut usize, words: *mut u64) {
        arg(word_count)?;
        let reg = bigint_reg(env.value(value)?)?;
        let negative = abi::lithrt_bigint_compare(reg[0], reg[1], 0, 0) < 0;
        let mut magnitude = reg;
        if negative {
            let mut out = [0u64; 2];
            if abi::lithrt_bigint_unary(env.heap(), abi::BIGINT_OP_NEG, reg[0], reg[1], out.as_mut_ptr()) != abi::STATUS_OK {
                return Err(napi_generic_failure);
            }
            magnitude = out;
        }
        let mut all = Vec::new();
        while abi::lithrt_bigint_compare(magnitude[0], magnitude[1], 0, 0) != 0 {
            all.push(bigint_op(env, abi::BIGINT_OP_AND, magnitude, inline(u64::MAX as i128))?[0]);
            magnitude = bigint_op(env, abi::BIGINT_OP_SAR, magnitude, inline(64))?;
        }
        if sign_bit.is_null() && words.is_null() {
            return put(word_count, all.len());
        }
        arg(sign_bit)?;
        arg(words)?;
        let n = all.len().min(*word_count);
        std::ptr::copy_nonoverlapping(all.as_ptr(), words, n);
        sign_bit.write(negative as c_int);
        put(word_count, all.len())
    }
    fn napi_get_value_string_utf8(env, value: napi_value, buf: *mut c_char, bufsize: usize, result: *mut usize) {
        let s = string_of(env, value)?;
        let text = rt::text(env, s);
        if buf.is_null() {
            return put(result, text.len());
        }
        let mut end = text.len().min(bufsize.saturating_sub(1));
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        copy_out(&text.as_bytes()[..end], buf.cast::<u8>(), bufsize, result);
        Ok(())
    }
    fn napi_get_value_string_utf16(env, value: napi_value, buf: *mut u16, bufsize: usize, result: *mut usize) {
        let units = rt::units(env, string_of(env, value)?);
        if buf.is_null() {
            return put(result, units.len());
        }
        copy_out(&units, buf, bufsize, result);
        Ok(())
    }
    fn napi_get_value_string_latin1(env, value: napi_value, buf: *mut c_char, bufsize: usize, result: *mut usize) {
        let units = rt::units(env, string_of(env, value)?);
        if buf.is_null() {
            return put(result, units.len());
        }
        let bytes: Vec<u8> = units.iter().map(|&u| u as u8).collect();
        copy_out(&bytes, buf.cast::<u8>(), bufsize, result);
        Ok(())
    }
    fn napi_get_value_external(env, value: napi_value, result: *mut *mut c_void) {
        let data = external_data(env, env.value(value)?).ok_or(napi_invalid_arg)?;
        put(result, data)
    }
    /// Counted apart from the runtime's own external-bytes accounting, which external buffers use.
    fn napi_adjust_external_memory(env, change_in_bytes: i64, adjusted_value: *mut i64) {
        arg(adjusted_value)?;
        abi::lithrt_gc_adjust_external_memory(env.iso(), change_in_bytes);
        let state = env.state();
        state.external_memory = state.external_memory.saturating_add(change_in_bytes);
        put(adjusted_value, state.external_memory)
    }
}

// Node-API 9 and 10.
napi! {
    fn node_api_symbol_for(env, _utf8description: *const c_char, _length: usize, _result: *mut napi_value) {
        env.fail(napi_generic_failure, "lith has no runtime Symbol values")
    }
    // lith strings are never external: copy, say so, and release the addon's memory at once (as Node does when it copies).
    fn node_api_create_external_string_latin1(env, str: *mut c_char, length: usize, finalize_callback: napi_finalize, finalize_hint: *mut c_void, result: *mut napi_value, copied: *mut bool) {
        arg(copied)?;
        let status = napi_create_string_latin1(env.0, str, length, result);
        if status != napi_ok {
            return Err(status);
        }
        copied.write(true);
        if let Some(finalize) = finalize_callback {
            finalize(env.0, str.cast(), finalize_hint);
        }
        Ok(())
    }
    fn node_api_create_external_string_utf16(env, str: *mut u16, length: usize, finalize_callback: napi_finalize, finalize_hint: *mut c_void, result: *mut napi_value, copied: *mut bool) {
        arg(copied)?;
        let status = napi_create_string_utf16(env.0, str, length, result);
        if status != napi_ok {
            return Err(status);
        }
        copied.write(true);
        if let Some(finalize) = finalize_callback {
            finalize(env.0, str.cast(), finalize_hint);
        }
        Ok(())
    }
    fn node_api_create_property_key_latin1(env, str: *const c_char, length: usize, result: *mut napi_value) {
        match napi_create_string_latin1(env.0, str, length, result) {
            napi_ok => Ok(()),
            status => Err(status),
        }
    }
    fn node_api_create_property_key_utf8(env, str: *const c_char, length: usize, result: *mut napi_value) {
        match napi_create_string_utf8(env.0, str, length, result) {
            napi_ok => Ok(()),
            status => Err(status),
        }
    }
    fn node_api_create_property_key_utf16(env, str: *const u16, length: usize, result: *mut napi_value) {
        match napi_create_string_utf16(env.0, str, length, result) {
            napi_ok => Ok(()),
            status => Err(status),
        }
    }
}
