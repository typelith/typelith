//! Node-API Group 6: errors and the pending exception.
//!
//! Errors are the program's std errors (`Error.fromNative`, as the kernel makes them) when the program has std, else
//! anonymous objects with `message` / `name` / `code`.
use super::{
    env::{arg, put, Res, E},
    rt,
    types::*,
};
use lith_abi as abi;

/// A new error; the value carries one count.
pub(super) unsafe fn make(e: E, name: &str, message: abi::Value, code: abi::Value) -> Res<abi::Value> {
    let value = crate::kernel::napi_bridge::error(e.iso(), name, message, code)
        .map_err(|error| match error {
            crate::kernel::Error::Status(abi::STATUS_EXCEPTION) => e.catch(),
            _ => napi_generic_failure,
        })?;
    if abi::lithrt_value_type(value) == abi::TYPE_RECORD {
        if let Some(meta) = e.state().meta_or_insert(value) {
            meta.error = true;
        }
    }
    Ok(value)
}
unsafe fn create(e: E, name: &str, code: napi_value, msg: napi_value, result: *mut napi_value) -> Res {
    arg(result)?;
    let message = e.value(msg)?;
    if !rt::is_string(message) {
        return Err(napi_string_expected);
    }
    let code = if code.is_null() { abi::VAL_UNDEFINED } else { e.value(code)? };
    if code != abi::VAL_UNDEFINED && !rt::is_string(code) {
        return Err(napi_string_expected);
    }
    let error = make(e, name, message, code)?;
    put(result, e.push_owned(error))
}
unsafe fn throw_c(e: E, name: &str, code: *const c_char, msg: *const c_char) -> Res {
    e.preamble()?;
    let message = rt::string(e, &rt::c_str(msg)?)?;
    e.push(message);
    let code = if code.is_null() { abi::VAL_UNDEFINED } else { rt::string(e, &rt::c_str(code)?)? };
    let error = make(e, name, message, code)?;
    e.throw_owned(error);
    Ok(())
}
/// Throws a new error from the runtime side (a failed coercion); always `Err(napi_pending_exception)`.
pub(super) unsafe fn throw_new(e: E, name: &str, message: &str) -> Res {
    let message = rt::string(e, message)?;
    let error = make(e, name, message, abi::VAL_UNDEFINED)?;
    e.throw_owned(error);
    Err(napi_pending_exception)
}

unsafe fn is_error(e: E, value: abi::Value) -> Res<bool> {
    if !rt::is_object(value) {
        return Ok(false);
    }
    if e.state().meta(value).is_some_and(|m| m.error) {
        return Ok(true);
    }
    let Some(factory) = rt::std_global(e, "Error")? else { return Ok(false) };
    // Ask std for the actual hierarchy, independent of which error happened first.
    Ok(rt::reflect_call(e, factory, "isError", &[value])? == abi::VAL_TRUE)
}

/// A one-line description of a thrown value for stderr.
pub(super) unsafe fn describe(e: E, value: abi::Value) -> String {
    if rt::is_string(value) {
        return rt::text(e, value);
    }
    if value.is_number() {
        return rt::number_text(e, value.as_number());
    }
    if !rt::is_object(value) {
        return "a primitive value".into();
    }
    let read = |key: &str| -> Option<String> {
        let key = rt::string(e, key).ok()?;
        let v = abi::lithrt_object_get_own(e.iso(), value, rt::ptr(key));
        rt::is_string(v).then(|| rt::text(e, v))
    };
    let text = match (read("name"), read("message")) {
        (Some(name), Some(message)) => format!("{name}: {message}"),
        (None, Some(message)) => message,
        _ => "an object".into(),
    };
    match read("code") {
        Some(code) => format!("{text} [{code}]"),
        None => text,
    }
}

napi! {
    fn napi_throw(env, error: napi_value) {
        env.preamble()?;
        env.throw(env.value(error)?);
        Ok(())
    }
    fn napi_throw_error(env, code: *const c_char, msg: *const c_char) {
        throw_c(env, "Error", code, msg)
    }
    fn napi_throw_type_error(env, code: *const c_char, msg: *const c_char) {
        throw_c(env, "TypeError", code, msg)
    }
    fn napi_throw_range_error(env, code: *const c_char, msg: *const c_char) {
        throw_c(env, "RangeError", code, msg)
    }
    fn napi_is_error(env, value: napi_value, result: *mut bool) {
        arg(result)?;
        let value = env.value(value)?;
        put(result, is_error(env, value)?)
    }
    fn napi_create_error(env, code: napi_value, msg: napi_value, result: *mut napi_value) {
        create(env, "Error", code, msg, result)
    }
    fn napi_create_type_error(env, code: napi_value, msg: napi_value, result: *mut napi_value) {
        create(env, "TypeError", code, msg, result)
    }
    fn napi_create_range_error(env, code: napi_value, msg: napi_value, result: *mut napi_value) {
        create(env, "RangeError", code, msg, result)
    }
    fn napi_is_exception_pending(env, result: *mut bool) {
        put(result, env.s().exception != abi::VAL_HOLE)
    }
    fn napi_get_and_clear_last_exception(env, result: *mut napi_value) {
        arg(result)?;
        let handle = match env.take_exception() {
            Some(value) => env.push_owned(value),
            None => env.push(abi::VAL_UNDEFINED),
        };
        put(result, handle)
    }
    /// Node triggers `uncaughtException`, whose default handler reports and ends the process: so does lith.
    fn napi_fatal_exception(env, err: napi_value) {
        let value = env.value(err)?;
        eprintln!("lith: uncaught exception (napi_fatal_exception): {}", describe(env, value));
        std::process::abort()
    }
}

#[no_mangle]
pub unsafe extern "C" fn napi_fatal_error(location: *const c_char, location_len: usize, message: *const c_char, message_len: usize) {
    let text = |data, len| rt::c_bytes(data, len).map(|b| String::from_utf8_lossy(b).into_owned()).unwrap_or_default();
    eprintln!("FATAL ERROR: {} {}", text(location, location_len), text(message, message_len));
    std::process::abort()
}

napi! {
    fn node_api_create_syntax_error(env, code: napi_value, msg: napi_value, result: *mut napi_value) {
        create(env, "SyntaxError", code, msg, result)
    }
    fn node_api_throw_syntax_error(env, code: *const c_char, msg: *const c_char) {
        throw_c(env, "SyntaxError", code, msg)
    }
}
