//! Node-API Group 5: functions, callback info and classes.
//!
//! A Node-API function is a runtime native function (TYPE_NATIVE_FUNCTION) over a native object with this module's
//! vtable. Compiled code calls it through the vtable trampoline, which has no receiver (a native function is this-less,
//! a plain call): `this` is undefined there. Node-API's own calls (`napi_call_function`, `napi_new_instance`, getters and
//! setters) dispatch to it directly with the real receiver and `new.target`. A class is a constructor function plus a
//! prototype object that its instances read through their emulated [[Prototype]] (object.rs).
use super::{
    env::{arg, put, Res, E},
    object, rt,
    types::*,
    value::{no_drop, no_trace, VTable},
};
use lith_abi as abi;

#[repr(C)]
struct Function {
    header: abi::NativeObject,
    env: E,
    cb: napi_callback,
    data: *mut c_void,
    /// The class prototype for a `napi_define_class` constructor (its count is held by the environment), else hole.
    proto: abi::Value,
}
static FUNCTION: VTable = VTable(abi::NativeVTable {
    type_id: std::ptr::null(),
    type_name: b"napi_function".as_ptr(),
    type_name_length: 13,
    size: std::mem::size_of::<Function>(),
    align: std::mem::align_of::<Function>(),
    data_offset: std::mem::offset_of!(Function, env),
    flags: 0,
    trace: no_trace,
    drop: no_drop,
    call: Some(trampoline),
});

pub(super) struct CallbackInfo {
    this: abi::Value,
    new_target: abi::Value,
    args: *const abi::Value,
    argc: usize,
    data: *mut c_void,
}

/// The Node-API function behind `value`, if it is one.
unsafe fn function_of(e: E, value: abi::Value) -> Option<*const Function> {
    if !value.is_heap_ref() || abi::lithrt_value_type(value) != abi::TYPE_NATIVE_FUNCTION {
        return None;
    }
    let native = (*(value.0 as *const abi::ClosureObject<[abi::Slot; 1]>)).slots[0].value;
    std::ptr::eq(abi::lithrt_native_vtable(e.heap(), native), &FUNCTION.0).then_some(native.0 as *const Function)
}

/// A new function value (no count).
pub(super) unsafe fn new_function(e: E, _name: &str, cb: napi_callback, data: *mut c_void) -> Res<abi::Value> {
    make(e, cb, data, abi::VAL_HOLE)
}
unsafe fn make(e: E, cb: napi_callback, data: *mut c_void, proto: abi::Value) -> Res<abi::Value> {
    if cb.is_none() {
        return Err(napi_invalid_arg);
    }
    let native = abi::lithrt_native_new(e.heap(), abi::TYPE_OPAQUE, &FUNCTION.0);
    if native.0.is_null() {
        return e.fail(napi_generic_failure, "out of memory");
    }
    let f = native.0.cast::<Function>();
    std::ptr::addr_of_mut!((*f).env).write(e);
    std::ptr::addr_of_mut!((*f).cb).write(cb);
    std::ptr::addr_of_mut!((*f).data).write(data);
    std::ptr::addr_of_mut!((*f).proto).write(proto);
    let closure = abi::lithrt_native_function_new(e.heap(), native);
    if closure.0.is_null() {
        return e.fail(napi_generic_failure, "out of memory");
    }
    Ok(closure.value())
}

/// Runs a Node-API function in its own environment. The result carries one count; an exception stays pending on the
/// callee's environment.
unsafe fn dispatch(f: *const Function, this: abi::Value, new_target: abi::Value, args: &[abi::Value]) -> abi::Value {
    let env = (*f).env;
    let cb = (*f).cb.expect("checked at creation");
    let info = CallbackInfo { this, new_target, args: args.as_ptr(), argc: args.len(), data: (*f).data };
    env.enter(|| {
        let handle = cb(env.0, &info as *const CallbackInfo as napi_callback_info);
        let value = if handle.is_null() { abi::VAL_UNDEFINED } else { env.value(handle).unwrap_or(abi::VAL_UNDEFINED) };
        abi::lithrt_gc_retain(value);
        value
    })
}

unsafe extern "C" fn trampoline(
    iso: *mut abi::Isolate,
    object: *mut abi::NativeObject,
    args: *const abi::Value,
    argc: u32,
    out: *mut abi::Value,
) -> abi::Status {
    let f = object.cast::<Function>().cast_const();
    let args = if argc == 0 { &[][..] } else { std::slice::from_raw_parts(args, argc as usize) };
    let value = dispatch(f, abi::VAL_UNDEFINED, abi::VAL_UNDEFINED, args);
    let status = (*f).env.rethrow();
    if status == abi::STATUS_OK {
        out.write(value);
    }
    abi::lithrt_gc_release(iso, value);
    status
}

/// Moves `callee`'s pending exception to `caller`.
fn forward(caller: E, callee: E) -> Res {
    if callee == caller {
        return if caller.s().exception != abi::VAL_HOLE { Err(napi_pending_exception) } else { Ok(()) };
    }
    match callee.take_exception() {
        Some(value) => {
            caller.throw_owned(value);
            Err(napi_pending_exception)
        }
        None => Ok(()),
    }
}

/// Calls `function` with receiver `this` (honoured for Node-API functions; compiled functions are called this-less).
/// The result carries no count.
pub(super) unsafe fn call_value(e: E, this: abi::Value, function: abi::Value, args: &[abi::Value]) -> Res<abi::Value> {
    match function_of(e, function) {
        Some(f) => {
            let value = dispatch(f, this, abi::VAL_UNDEFINED, args);
            abi::lithrt_gc_release(e.iso(), value);
            forward(e, (*f).env)?;
            Ok(value)
        }
        None => rt::call(e, function, args),
    }
}

napi! {
    fn napi_create_function(env, utf8name: *const c_char, length: usize, cb: napi_callback, data: *mut c_void, result: *mut napi_value) {
        arg(result)?;
        let name = if utf8name.is_null() { String::new() } else { String::from_utf8_lossy(rt::c_bytes(utf8name, length)?).into_owned() };
        let f = new_function(env, &name, cb, data)?;
        put(result, env.push(f))
    }
    fn napi_call_function(env, recv: napi_value, func: napi_value, argc: usize, argv: *const napi_value, result: *mut napi_value) {
        env.preamble()?;
        let this = env.value(recv)?;
        let function = env.value(func)?;
        if !rt::is_function(env, function) {
            return Err(napi_function_expected);
        }
        let args = env.values(argv, argc)?;
        let value = call_value(env, this, function, &args)?;
        if !result.is_null() {
            result.write(env.push(value));
        }
        Ok(())
    }
    fn napi_get_cb_info(env, cbinfo: napi_callback_info, argc: *mut usize, argv: *mut napi_value, this_arg: *mut napi_value, data: *mut *mut c_void) {
        arg(cbinfo)?;
        let info = &*cbinfo.cast::<CallbackInfo>();
        if !argv.is_null() {
            arg(argc)?;
            for i in 0..*argc {
                let value = if i < info.argc { *info.args.add(i) } else { abi::VAL_UNDEFINED };
                argv.add(i).write(env.push(value));
            }
        }
        if !argc.is_null() {
            argc.write(info.argc);
        }
        if !this_arg.is_null() {
            this_arg.write(env.push(info.this));
        }
        if !data.is_null() {
            data.write(info.data);
        }
        Ok(())
    }
    fn napi_get_new_target(env, cbinfo: napi_callback_info, result: *mut napi_value) {
        arg(cbinfo)?;
        let info = &*cbinfo.cast::<CallbackInfo>();
        put(result, if info.new_target == abi::VAL_UNDEFINED { std::ptr::null_mut() } else { env.push(info.new_target) })
    }
    fn napi_define_class(env, utf8name: *const c_char, length: usize, constructor: napi_callback, data: *mut c_void, property_count: usize, properties: *const napi_property_descriptor, result: *mut napi_value) {
        arg(result)?;
        rt::c_bytes(utf8name, length)?;
        if property_count > 0 {
            arg(properties)?;
        }
        let proto = rt::record(env.iso()).ok_or(napi_generic_failure)?;
        env.s().protos.push(proto);
        let ctor = make(env, constructor, data, proto)?;
        let handle = env.push(ctor);
        for i in 0..property_count {
            let desc = &*properties.add(i);
            object::define(env, if desc.attributes & napi_static != 0 { ctor } else { proto }, desc)?;
        }
        object::set(env, proto, &"constructor".into(), ctor)?;
        let meta = env.state().meta_or_insert(proto).ok_or(napi_generic_failure)?;
        meta.set_attributes("constructor".into(), napi_writable | napi_configurable);
        put(result, handle)
    }
    fn napi_new_instance(env, constructor: napi_value, argc: usize, argv: *const napi_value, result: *mut napi_value) {
        env.preamble()?;
        arg(result)?;
        let ctor = env.value(constructor)?;
        if !rt::is_function(env, ctor) {
            return Err(napi_function_expected);
        }
        let Some(f) = function_of(env, ctor) else {
            return env.fail(napi_generic_failure, "constructing a function that Node-API did not create is not supported");
        };
        let args = env.values(argv, argc)?;
        let this = rt::record(env.iso()).ok_or(napi_generic_failure)?;
        let handle = env.push_owned(this);
        if (*f).proto != abi::VAL_HOLE {
            let meta = env.state().meta_or_insert(this).ok_or(napi_generic_failure)?;
            abi::lithrt_gc_retain((*f).proto);
            meta.proto = (*f).proto;
        }
        let value = dispatch(f, this, ctor, &args);
        let returned = env.push(value);
        abi::lithrt_gc_release(env.iso(), value);
        forward(env, (*f).env)?;
        put(result, if rt::is_object(value) { returned } else { handle })
    }
    fn napi_instanceof(env, object: napi_value, constructor: napi_value, result: *mut bool) {
        env.preamble()?;
        arg(result)?;
        let object = env.value(object)?;
        let ctor = env.value(constructor)?;
        if !rt::is_function(env, ctor) {
            return super::error::throw_new(env, "TypeError", "Constructor must be a function");
        }
        let proto = match function_of(env, ctor) {
            Some(f) if (*f).proto != abi::VAL_HOLE => (*f).proto,
            Some(_) => return put(result, false),
            None => return env.fail(napi_generic_failure, "instanceof for a function that Node-API did not create is not supported"),
        };
        let state = env.state();
        let mut current = object;
        while let Some(meta) = state.meta(current) {
            if meta.proto == proto {
                return put(result, true);
            }
            if meta.proto == abi::VAL_HOLE {
                break;
            }
            current = meta.proto;
        }
        put(result, false)
    }
}
