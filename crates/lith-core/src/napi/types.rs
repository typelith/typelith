//! The C types of node_api.h / js_native_api_types.h (NAPI_VERSION 10), as the generated signature table spells them.
#![allow(non_camel_case_types)]
pub use std::ffi::{c_char, c_int, c_uint, c_void};

/// One environment per (isolate, addon).
pub type napi_env = *mut super::env::NapiEnv;
macro_rules! opaque {
    ($($name:ident / $inner:ident),* $(,)?) => {$(
        #[repr(C)]
        pub struct $inner { _private: [u8; 0] }
        pub type $name = *mut $inner;
    )*};
}
opaque!(
    napi_value / napi_value__,
    napi_ref / napi_ref__,
    napi_handle_scope / napi_handle_scope__,
    napi_escapable_handle_scope / napi_escapable_handle_scope__,
    napi_callback_info / napi_callback_info__,
    napi_deferred / napi_deferred__,
    napi_async_work / napi_async_work__,
    napi_threadsafe_function / napi_threadsafe_function__,
    napi_async_context / napi_async_context__,
    napi_callback_scope / napi_callback_scope__,
    napi_async_cleanup_hook_handle / napi_async_cleanup_hook_handle__,
);
/// libuv's loop: only ever named, never produced.
#[repr(C)]
pub struct uv_loop_s {
    _private: [u8; 0],
}

pub type napi_status = c_int;
pub const napi_ok: napi_status = 0;
pub const napi_invalid_arg: napi_status = 1;
pub const napi_object_expected: napi_status = 2;
pub const napi_string_expected: napi_status = 3;
pub const napi_name_expected: napi_status = 4;
pub const napi_function_expected: napi_status = 5;
pub const napi_number_expected: napi_status = 6;
pub const napi_boolean_expected: napi_status = 7;
pub const napi_array_expected: napi_status = 8;
pub const napi_generic_failure: napi_status = 9;
pub const napi_pending_exception: napi_status = 10;
pub const napi_cancelled: napi_status = 11;
pub const napi_escape_called_twice: napi_status = 12;
pub const napi_handle_scope_mismatch: napi_status = 13;
pub const napi_callback_scope_mismatch: napi_status = 14;
pub const napi_queue_full: napi_status = 15;
pub const napi_closing: napi_status = 16;
pub const napi_bigint_expected: napi_status = 17;
pub const napi_date_expected: napi_status = 18;
pub const napi_arraybuffer_expected: napi_status = 19;
pub const napi_detachable_arraybuffer_expected: napi_status = 20;
pub const napi_would_deadlock: napi_status = 21;
/// Messages of `napi_get_last_error_info`, indexed by status (Node's table).
pub(super) const STATUS_MESSAGES: [&std::ffi::CStr; 22] = [
    c"",
    c"Invalid argument",
    c"An object was expected",
    c"A string was expected",
    c"A string or symbol was expected",
    c"A function was expected",
    c"A number was expected",
    c"A boolean was expected",
    c"An array was expected",
    c"Unknown failure",
    c"An exception is pending",
    c"The async work item was cancelled",
    c"napi_escape_handle already called on scope",
    c"Invalid handle scope usage",
    c"Invalid callback scope usage",
    c"Thread-safe function queue is full",
    c"Thread-safe function handle is closing",
    c"A bigint was expected",
    c"A date was expected",
    c"An arraybuffer was expected",
    c"A detachable arraybuffer was expected",
    c"Main thread would deadlock",
];

pub type napi_valuetype = c_int;
pub const napi_undefined: napi_valuetype = 0;
pub const napi_null: napi_valuetype = 1;
pub const napi_boolean: napi_valuetype = 2;
pub const napi_number: napi_valuetype = 3;
pub const napi_string: napi_valuetype = 4;
pub const napi_symbol: napi_valuetype = 5;
pub const napi_object: napi_valuetype = 6;
pub const napi_function: napi_valuetype = 7;
pub const napi_external: napi_valuetype = 8;
pub const napi_bigint: napi_valuetype = 9;

pub type napi_typedarray_type = c_int;
pub const napi_int8_array: napi_typedarray_type = 0;
pub const napi_uint8_array: napi_typedarray_type = 1;
pub const napi_float64_array: napi_typedarray_type = 8;
pub const napi_biguint64_array: napi_typedarray_type = 10;

pub type napi_property_attributes = c_int;
pub const napi_writable: napi_property_attributes = 1;
pub const napi_enumerable: napi_property_attributes = 1 << 1;
pub const napi_configurable: napi_property_attributes = 1 << 2;
pub const napi_static: napi_property_attributes = 1 << 10;
pub(super) const ALL_ATTRIBUTES: napi_property_attributes = napi_writable | napi_enumerable | napi_configurable;

pub type napi_key_collection_mode = c_int;
pub type napi_key_filter = c_int;
pub const napi_key_skip_strings: napi_key_filter = 1 << 3;
pub type napi_key_conversion = c_int;
pub const napi_key_keep_numbers: napi_key_conversion = 0;
pub type napi_threadsafe_function_release_mode = c_int;
pub const napi_tsfn_abort: napi_threadsafe_function_release_mode = 1;
pub type napi_threadsafe_function_call_mode = c_int;
pub const napi_tsfn_blocking: napi_threadsafe_function_call_mode = 1;

pub type napi_callback = Option<unsafe extern "C" fn(env: napi_env, info: napi_callback_info) -> napi_value>;
pub type napi_finalize = Option<unsafe extern "C" fn(env: napi_env, data: *mut c_void, hint: *mut c_void)>;
pub type napi_cleanup_hook = Option<unsafe extern "C" fn(arg: *mut c_void)>;
pub type napi_async_cleanup_hook = Option<unsafe extern "C" fn(handle: napi_async_cleanup_hook_handle, arg: *mut c_void)>;
pub type napi_async_execute_callback = Option<unsafe extern "C" fn(env: napi_env, data: *mut c_void)>;
pub type napi_async_complete_callback = Option<unsafe extern "C" fn(env: napi_env, status: napi_status, data: *mut c_void)>;
pub type napi_threadsafe_function_call_js =
    Option<unsafe extern "C" fn(env: napi_env, js_callback: napi_value, context: *mut c_void, data: *mut c_void)>;
pub type napi_addon_register_func = Option<unsafe extern "C" fn(env: napi_env, exports: napi_value) -> napi_value>;
pub type napi_module_get_api_version = unsafe extern "C" fn() -> i32;

#[repr(C)]
pub struct napi_property_descriptor {
    pub utf8name: *const c_char,
    pub name: napi_value,
    pub method: napi_callback,
    pub getter: napi_callback,
    pub setter: napi_callback,
    pub value: napi_value,
    pub attributes: napi_property_attributes,
    pub data: *mut c_void,
}
#[repr(C)]
pub struct napi_extended_error_info {
    pub error_message: *const c_char,
    pub engine_reserved: *mut c_void,
    pub engine_error_code: u32,
    pub error_code: napi_status,
}
#[repr(C)]
pub struct napi_node_version {
    pub major: u32,
    pub minor: u32,
    pub patch: u32,
    pub release: *const c_char,
}
#[repr(C)]
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct napi_type_tag {
    pub lower: u64,
    pub upper: u64,
}
/// The deprecated constructor registration record (`napi_module_register`).
#[repr(C)]
pub struct napi_module {
    pub nm_version: c_int,
    pub nm_flags: c_uint,
    pub nm_filename: *const c_char,
    pub nm_register_func: napi_addon_register_func,
    pub nm_modname: *const c_char,
    pub nm_priv: *mut c_void,
    pub reserved: [*mut c_void; 4],
}
/// The highest Node-API version this host implements.
pub const NAPI_VERSION: i32 = 10;
/// What a module without a version hook gets (Node's NAPI_DEFAULT_MODULE_API_VERSION).
pub const NAPI_DEFAULT_VERSION: i32 = 8;
/// `napi_module.nm_version` of a Node-API constructor module (NAPI_MODULE_VERSION); 115 / 127 / 131 are V8 ABIs.
pub const NAPI_MODULE_VERSION: c_int = 1;
pub const NAPI_AUTO_LENGTH: usize = usize::MAX;
