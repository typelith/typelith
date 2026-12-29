//! The native callbacks handed to std's __ffiEnvironment. Use the same
//! dispatch as an addon so accessors, receiver, new.target and pending throws
//! survive a round trip through compiled code.
use super::{env::E, *};
use lith_abi as abi;
use std::{ffi::c_void, ptr::null_mut};

impl Addon {
    pub(crate) unsafe fn binding(self, init: abi::Value) -> Result<abi::Value, abi::Status> {
        let e = E(self.env());
        if e.s().binding != abi::VAL_HOLE {
            return Ok(e.s().binding);
        }
        if !rt::is_function(e, init) {
            return Err(abi::STATUS_INVALID_ARGUMENT);
        }
        let result = e.enter(|| -> env::Res<abi::Value> {
            let get = function::new_function(e, "get", Some(get), null_mut())?;
            e.push(get);
            let invoke = function::new_function(e, "invoke", Some(invoke), null_mut())?;
            e.push(invoke);
            let set = function::new_function(e, "set", Some(set), null_mut())?;
            e.push(set);
            let callable = function::new_function(e, "callable", Some(callable), null_mut())?;
            e.push(callable);
            let binding = rt::call(e, init, &[self.exports(), get, invoke, set, callable])?;
            abi::lithrt_gc_retain(binding);
            e.s().binding = binding;
            Ok(binding)
        });
        result.map_err(|_| match e.rethrow() {
            abi::STATUS_OK => abi::STATUS_INVALID_ARGUMENT,
            status => status,
        })
    }
}

/// Calls `binding.hooks[name]`, the part of Node-API that std implements (lith/ffi.ts). The binding exists once the
/// addon is loaded, so these are not available while its module initializer runs.
pub(super) unsafe fn hook(e: E, name: &str, args: &[abi::Value]) -> env::Res<abi::Value> {
    let binding = e.s().binding;
    if binding == abi::VAL_HOLE {
        return e.fail(napi_generic_failure, "not available while the module is loading");
    }
    let field = |object: abi::Value, name: &str| -> env::Res<abi::Value> {
        Ok(abi::lithrt_object_get_own(e.iso(), object, rt::ptr(rt::string(e, name)?)))
    };
    let function = field(field(binding, "hooks")?, name)?;
    rt::call(e, function, args)
}

unsafe fn callback<const N: usize>(
    env: napi_env, info: napi_callback_info,
    body: impl FnOnce([napi_value; N], *mut napi_value) -> napi_status,
) -> napi_value {
    let mut args = [null_mut(); N];
    let mut count = N;
    let mut out = null_mut();
    if napi_get_cb_info(env, info, &mut count, args.as_mut_ptr(), null_mut(), null_mut()) == napi_ok
        && count == N && body(args, &mut out) == napi_ok {
        return out;
    }
    if E(env).s().exception == abi::VAL_HOLE {
        napi_throw_type_error(env, null_mut(), c"Invalid Node-API projection".as_ptr());
    }
    null_mut()
}

unsafe extern "C" fn get(env: napi_env, info: napi_callback_info) -> napi_value {
    callback(env, info, |[object, key], out| napi_get_property(env, object, key, out))
}

unsafe extern "C" fn set(env: napi_env, info: napi_callback_info) -> napi_value {
    callback(env, info, |[object, key, value], _| napi_set_property(env, object, key, value))
}

/// A function that forwards to `target` and, unlike a compiled closure, takes any property: the shell of a projected
/// function that has members (a class with static methods).
unsafe extern "C" fn callable(env: napi_env, info: napi_callback_info) -> napi_value {
    callback(env, info, |[target], out| {
        let mut reference = null_mut();
        let status = napi_create_reference(env, target, 1, &mut reference);
        if status != napi_ok {
            return status;
        }
        let status = napi_create_function(env, c"".as_ptr(), 0, Some(forward), reference.cast(), out);
        if status != napi_ok {
            napi_delete_reference(env, reference);
            return status;
        }
        napi_add_finalizer(env, *out, reference.cast(), Some(release), null_mut(), null_mut())
    })
}

unsafe extern "C" fn forward(env: napi_env, info: napi_callback_info) -> napi_value {
    let (mut count, mut receiver, mut reference) = (0, null_mut(), null_mut());
    if napi_get_cb_info(env, info, &mut count, null_mut(), &mut receiver, &mut reference) != napi_ok {
        return null_mut();
    }
    let mut args = vec![null_mut(); count];
    let (mut target, mut out) = (null_mut(), null_mut());
    if napi_get_cb_info(env, info, &mut count, args.as_mut_ptr(), null_mut(), null_mut()) != napi_ok
        || napi_get_reference_value(env, reference.cast(), &mut target) != napi_ok
        || napi_call_function(env, receiver, target, count, args.as_ptr(), &mut out) != napi_ok {
        return null_mut();
    }
    out
}

unsafe extern "C" fn release(env: napi_env, reference: *mut c_void, _: *mut c_void) {
    napi_delete_reference(env, reference.cast());
}

unsafe extern "C" fn invoke(env: napi_env, info: napi_callback_info) -> napi_value {
    callback(env, info, |[function, receiver, array, construct], out| {
        let mut len = 0;
        let mut new = false;
        if napi_get_array_length(env, array, &mut len) != napi_ok
            || napi_get_value_bool(env, construct, &mut new) != napi_ok {
            return napi_invalid_arg;
        }
        let mut args = Vec::with_capacity(len as usize);
        for i in 0..len {
            let mut value = null_mut();
            let status = napi_get_element(env, array, i, &mut value);
            if status != napi_ok {
                return status;
            }
            args.push(value);
        }
        if new {
            napi_new_instance(env, function, args.len(), args.as_ptr(), out)
        } else {
            napi_call_function(env, receiver, function, args.len(), args.as_ptr(), out)
        }
    })
}
