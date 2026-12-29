//! Node-API Group 4: Buffer, ArrayBuffer, TypedArray and DataView over the program's std byte objects.
//!
//! An ArrayBuffer is std's (its storage a runtime Bytes object, built by the kernel as byte results are); a Buffer is a
//! std Uint8Array (lith has no Node `Buffer` class). Only Uint8Array views can be created: the runtime registers no
//! other typed-array layout (reading any std typed array works). DataView goes through std (`projection::hook`). An external
//! buffer's finalizer is queued by the storage's release and run at the next safe point, never inside the collector;
//! its bytes are accounted by the runtime's ExternalBytes accounting, not by `napi_adjust_external_memory`.
use super::{
    env::{arg, put, Res, E},
    rt,
    state::{release_external, Finalizer},
    types::*,
};
use crate::kernel::napi_bridge;
use lith_abi as abi;

use napi_bridge::{slots, STATE_BUFFER, STATE_KIND, VIEW_STATE};

/// An ArrayBuffer's storage, detached or not.
unsafe fn buffer_token(e: E, value: abi::Value) -> Option<abi::Value> {
    if rt::brand(e, value) != abi::STD_BRAND_ARRAY_BUFFER {
        return None;
    }
    let state = (*slots(value).add(abi::STD_BUFFER_STATE_SLOT)).value;
    if rt::brand(e, state) != abi::STD_BRAND_STD_STATE {
        return None;
    }
    let token = (*slots(state).add(abi::STD_BUFFER_STATE_TOKEN_SLOT)).value;
    (abi::lithrt_value_type(token) == abi::TYPE_BYTES).then_some(token)
}
unsafe fn bytes(token: abi::Value) -> &'static abi::BytesObject {
    &*(token.0 as *const abi::BytesObject)
}
fn detached(token: abi::Value) -> bool {
    matches!(unsafe { &bytes(token).source }, abi::BytesSource::Detached)
}

struct View {
    token: abi::Value,
    buffer: abi::Value,
    /// Bytes.
    offset: usize,
    /// Elements.
    count: usize,
    /// std's element kind (packages/std/src/binary/buffer-codec.ts K_*).
    kind: u32,
}
/// std's element kinds, in order (buffer-codec.ts): Uint8, Int8, Uint8Clamped, Int16, Uint16, Int32, Uint32, Float32,
/// Float64; Node-API's numbering differs only in swapping the first two.
fn napi_kind(kind: u32) -> (napi_typedarray_type, usize) {
    let napi = match kind {
        0 => napi_uint8_array,
        1 => napi_int8_array,
        k => k as napi_typedarray_type,
    };
    (napi, match kind { 0..=2 => 1, 3 | 4 => 2, 5..=7 => 4, _ => 8 })
}
unsafe fn view(e: E, value: abi::Value) -> Option<View> {
    if rt::brand(e, value) != abi::STD_BRAND_TYPED_ARRAY {
        return None;
    }
    let s = slots(value);
    let token = (*s.add(abi::STD_TYPED_ARRAY_BUFFER_SLOT)).value;
    let (start, count) = ((*s.add(abi::STD_TYPED_ARRAY_OFFSET_SLOT)).int32, (*s.add(abi::STD_TYPED_ARRAY_LENGTH_SLOT)).int32);
    let state = (*s.add(VIEW_STATE)).value;
    if abi::lithrt_value_type(token) != abi::TYPE_BYTES || start < 0 || count < 0 || !state.is_heap_ref() {
        return None;
    }
    let state = slots(state);
    let kind = (*state.add(STATE_KIND)).number;
    // a detached storage leaves no bytes, whatever the view recorded
    let (offset, count) = if detached(token) { (0, 0) } else { (start as usize, count as usize) };
    Some(View { token, buffer: (*state.add(STATE_BUFFER)).value, offset, count, kind: kind as u32 })
}

/// A DataView's parts: its ArrayBuffer, byte offset and byte length (both 0 once detached).
unsafe fn data_view(e: E, value: abi::Value) -> Res<(abi::Value, usize, usize)> {
    let parts = super::projection::hook(e, "viewParts", &[value])?;
    e.push(parts);
    let at = |i: u32| super::object::get(e, parts, &i.to_string().as_str().into());
    Ok((at(0)?, at(1)?.as_number() as usize, at(2)?.as_number() as usize))
}
/// `(data, byte length)` of a Uint8Array-like or DataView; a detached one has neither.
unsafe fn view_bytes(e: E, value: abi::Value) -> Res<(*mut u8, usize)> {
    let (token, offset, length) = if rt::brand(e, value) == abi::STD_BRAND_DATA_VIEW {
        let (buffer, offset, length) = data_view(e, value)?;
        (buffer_token(e, buffer).ok_or(napi_invalid_arg)?, offset, length)
    } else {
        let v = view(e, value).ok_or(napi_invalid_arg)?;
        (v.token, v.offset, v.count * napi_kind(v.kind).1)
    };
    let data = if detached(token) { std::ptr::null_mut() } else { bytes(token).data.add(offset) };
    Ok((data, length))
}

/// A new ArrayBuffer over `token` (one count moves to the handle) and the handle.
unsafe fn array_buffer(e: E, token: abi::Value) -> Res<napi_value> {
    let buffer = napi_bridge::array_buffer(e.iso(), token).map_err(|_| napi_generic_failure)?;
    Ok(e.push_owned(buffer))
}
unsafe fn new_bytes(e: E, length: usize) -> Res<abi::Value> {
    if length > i32::MAX as usize {
        return super::error::throw_new(e, "RangeError", "Array buffer allocation failed").map(|_| abi::VAL_UNDEFINED);
    }
    let token = abi::lithrt_bytes_new(e.heap(), length, abi::BIRTH_REGISTER_ZCT);
    if token.0.is_null() {
        return e.fail(napi_generic_failure, "out of memory");
    }
    Ok(token.value())
}
unsafe fn external_bytes(e: E, data: *mut c_void, length: usize, cb: napi_finalize, hint: *mut c_void) -> Res<abi::Value> {
    if data.is_null() && length != 0 {
        return Err(napi_invalid_arg);
    }
    let owner = e.state().sink.owner(Finalizer { env: e, cb, data, hint });
    let external = abi::ExternalBytes { data: data.cast(), length, owner, release: Some(release_external) };
    let token = abi::lithrt_bytes_from_external(e.heap(), external, abi::BIRTH_REGISTER_ZCT);
    if token.0.is_null() {
        return e.fail(napi_generic_failure, "out of memory");
    }
    Ok(token.value())
}
/// A new Uint8Array over the whole of `token`, through a new ArrayBuffer.
unsafe fn buffer(e: E, token: abi::Value, result: *mut napi_value) -> Res {
    let length = bytes(token).length;
    let ab = array_buffer(e, token)?;
    let view = napi_bridge::uint8_array(e.iso(), e.value(ab)?, token, 0, length).map_err(|_| napi_generic_failure)?;
    put(result, e.push_owned(view))
}

#[inline]
fn is_buffer_brand(brand: u32) -> bool {
    brand == abi::STD_BRAND_TYPED_ARRAY
}

napi! {
    fn napi_create_buffer(env, size: usize, data: *mut *mut c_void, result: *mut napi_value) {
        arg(result)?;
        let token = new_bytes(env, size)?;
        env.push(token);
        if !data.is_null() {
            data.write(bytes(token).data.cast());
        }
        buffer(env, token, result)
    }
    fn napi_create_buffer_copy(env, length: usize, data: *const c_void, result_data: *mut *mut c_void, result: *mut napi_value) {
        arg(result)?;
        if length > 0 {
            arg(data)?;
        }
        let token = new_bytes(env, length)?;
        env.push(token);
        if length > 0 {
            std::ptr::copy_nonoverlapping(data.cast::<u8>(), bytes(token).data, length);
        }
        if !result_data.is_null() {
            result_data.write(bytes(token).data.cast());
        }
        buffer(env, token, result)
    }
    fn napi_create_external_buffer(env, length: usize, data: *mut c_void, finalize_cb: napi_finalize, finalize_hint: *mut c_void, result: *mut napi_value) {
        arg(result)?;
        let token = external_bytes(env, data, length, finalize_cb, finalize_hint)?;
        env.push(token);
        buffer(env, token, result)
    }
    fn napi_is_buffer(env, value: napi_value, result: *mut bool) {
        let v = env.value(value)?;
        put(result, is_buffer_brand(rt::brand(env, v)))
    }
    fn napi_get_buffer_info(env, value: napi_value, data: *mut *mut c_void, length: *mut usize) {
        let (pointer, size) = view_bytes(env, env.value(value)?)?;
        if !data.is_null() {
            data.write(pointer.cast());
        }
        if !length.is_null() {
            length.write(size);
        }
        Ok(())
    }
    fn napi_create_arraybuffer(env, byte_length: usize, data: *mut *mut c_void, result: *mut napi_value) {
        arg(result)?;
        let token = new_bytes(env, byte_length)?;
        env.push(token);
        if !data.is_null() {
            data.write(bytes(token).data.cast());
        }
        put(result, array_buffer(env, token)?)
    }
    fn napi_create_external_arraybuffer(env, external_data: *mut c_void, byte_length: usize, finalize_cb: napi_finalize, finalize_hint: *mut c_void, result: *mut napi_value) {
        arg(result)?;
        let token = external_bytes(env, external_data, byte_length, finalize_cb, finalize_hint)?;
        env.push(token);
        put(result, array_buffer(env, token)?)
    }
    fn napi_is_arraybuffer(env, value: napi_value, result: *mut bool) {
        put(result, rt::brand(env, env.value(value)?) == abi::STD_BRAND_ARRAY_BUFFER)
    }
    fn napi_get_arraybuffer_info(env, arraybuffer: napi_value, data: *mut *mut c_void, byte_length: *mut usize) {
        let token = buffer_token(env, env.value(arraybuffer)?).ok_or(napi_arraybuffer_expected)?;
        let (pointer, length) = if detached(token) { (std::ptr::null_mut(), 0) } else { (bytes(token).data, bytes(token).length) };
        if !data.is_null() {
            data.write(pointer.cast());
        }
        if !byte_length.is_null() {
            byte_length.write(length);
        }
        Ok(())
    }
    fn napi_detach_arraybuffer(env, arraybuffer: napi_value) {
        let token = buffer_token(env, env.value(arraybuffer)?).ok_or(napi_arraybuffer_expected)?;
        let mut storage = std::mem::MaybeUninit::<abi::ExternalBytes>::uninit();
        if abi::lithrt_bytes_detach(env.heap(), rt::ptr(token), storage.as_mut_ptr()) != abi::STATUS_OK {
            return Err(napi_detachable_arraybuffer_expected);
        }
        let storage = storage.assume_init();
        if let Some(release) = storage.release {
            release(storage.owner);
        }
        Ok(())
    }
    fn napi_is_detached_arraybuffer(env, value: napi_value, result: *mut bool) {
        arg(result)?;
        put(result, buffer_token(env, env.value(value)?).is_some_and(detached))
    }
    fn napi_create_typedarray(env, kind: napi_typedarray_type, length: usize, arraybuffer: napi_value, byte_offset: usize, result: *mut napi_value) {
        env.preamble()?;
        arg(result)?;
        let buffer = env.value(arraybuffer)?;
        let token = buffer_token(env, buffer).ok_or(napi_invalid_arg)?;
        if kind != napi_uint8_array {
            return env.fail(napi_generic_failure, "lith's runtime registers only the Uint8Array layout");
        }
        let size = bytes(token).length;
        if detached(token) || byte_offset > size || length > size - byte_offset {
            return super::error::throw_new(env, "RangeError", "Invalid typed array length");
        }
        let view = napi_bridge::uint8_array(env.iso(), buffer, token, byte_offset, length).map_err(|_| napi_generic_failure)?;
        put(result, env.push_owned(view))
    }
    fn napi_is_typedarray(env, value: napi_value, result: *mut bool) {
        put(result, rt::brand(env, env.value(value)?) == abi::STD_BRAND_TYPED_ARRAY)
    }
    fn napi_get_typedarray_info(env, typedarray: napi_value, kind: *mut napi_typedarray_type, length: *mut usize, data: *mut *mut c_void, arraybuffer: *mut napi_value, byte_offset: *mut usize) {
        let v = view(env, env.value(typedarray)?).ok_or(napi_invalid_arg)?;
        if !kind.is_null() {
            kind.write(napi_kind(v.kind).0);
        }
        if !length.is_null() {
            length.write(v.count);
        }
        if !data.is_null() {
            data.write(if detached(v.token) { std::ptr::null_mut() } else { bytes(v.token).data.add(v.offset).cast() });
        }
        if !arraybuffer.is_null() {
            arraybuffer.write(env.push(v.buffer));
        }
        if !byte_offset.is_null() {
            byte_offset.write(v.offset);
        }
        Ok(())
    }
    fn napi_create_dataview(env, length: usize, arraybuffer: napi_value, byte_offset: usize, result: *mut napi_value) {
        env.preamble()?;
        arg(result)?;
        let buffer = env.value(arraybuffer)?;
        buffer_token(env, buffer).ok_or(napi_arraybuffer_expected)?;
        let number = |n: usize| abi::Value::number(n as f64);
        let view = super::projection::hook(env, "dataView", &[buffer, number(byte_offset), number(length)])?;
        put(result, env.push(view))
    }
    fn napi_is_dataview(env, value: napi_value, result: *mut bool) {
        put(result, rt::brand(env, env.value(value)?) == abi::STD_BRAND_DATA_VIEW)
    }
    fn napi_get_dataview_info(env, dataview: napi_value, bytelength: *mut usize, data: *mut *mut c_void, arraybuffer: *mut napi_value, byte_offset: *mut usize) {
        let value = env.value(dataview)?;
        if rt::brand(env, value) != abi::STD_BRAND_DATA_VIEW {
            return Err(napi_invalid_arg);
        }
        let (buffer, offset, length) = data_view(env, value)?;
        if !bytelength.is_null() {
            bytelength.write(length);
        }
        if !data.is_null() {
            data.write(view_bytes(env, value)?.0.cast());
        }
        if !arraybuffer.is_null() {
            arraybuffer.write(env.push(buffer));
        }
        if !byte_offset.is_null() {
            byte_offset.write(offset);
        }
        Ok(())
    }
}

napi! {
    // Node's Buffer is a Uint8Array over the range.
    fn node_api_create_buffer_from_arraybuffer(env, arraybuffer: napi_value, byte_offset: usize, byte_length: usize, result: *mut napi_value) {
        match napi_create_typedarray(env.0, napi_uint8_array, byte_length, arraybuffer, byte_offset, result) {
            napi_ok => Ok(()),
            status => Err(status),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_buffer_accepts_typed_array_and_rejects_dataview() {
        assert!(is_buffer_brand(abi::STD_BRAND_TYPED_ARRAY));
        assert!(!is_buffer_brand(abi::STD_BRAND_DATA_VIEW));
        assert!(!is_buffer_brand(abi::STD_BRAND_ARRAY_BUFFER));
        assert!(!is_buffer_brand(0));
    }
}
