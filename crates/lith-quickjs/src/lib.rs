//! `lith:native:quickjs`: QuickJS for the module `lith:quickjs` of the standard library. The module is written in C
//! (`native/quickjs_module.c`); this crate builds it, brings it into the archive and declares its entries.
#![forbid(unsafe_code)]

lith::native_module!(name = "quickjs", owner = "@typelith/std");

lith::native_entries! {
    prefix = "lithapp_quickjs_";

    fn create(dispatch: Function<(f64,), ()>, memory: f64, timeout: f64) -> f64;
    fn close(e: f64);
    #[fast] fn memory(e: f64) -> f64;
    #[fast] fn depth(e: f64) -> f64;
    #[fast] fn entered(e: f64) -> f64;
    fn key(e: f64, name: String) -> f64;

    #[fast] fn push_undefined(e: f64);
    #[fast] fn push_null(e: f64);
    #[fast] fn push_boolean(e: f64, v: bool);
    #[fast] fn push_number(e: f64, v: f64);
    fn push_string(e: f64, v: String);
    fn push_bytes(e: f64, v: &[u8]);
    #[fast] fn new_object(e: f64);
    #[fast] fn new_array(e: f64);
    #[fast] fn set_field(e: f64, key: f64);
    #[fast] fn set_index(e: f64, index: f64);
    fn set_named(e: f64, name: String);

    #[fast] fn kind(e: f64) -> f64;
    #[fast] fn mismatched(e: f64) -> bool;
    #[fast] fn take_number(e: f64) -> f64;
    #[fast] fn take_boolean(e: f64) -> bool;
    fn take_string(e: f64) -> Option<String>;
    #[fast] fn bytes_length(e: f64) -> f64;
    fn take_bytes(e: f64, into: &[u8]);
    #[fast] fn drop(e: f64);
    #[fast] fn cut(e: f64, depth: f64);
    #[fast] fn length(e: f64) -> f64;
    fn get_field(e: f64, key: f64) -> f64;
    fn get_index(e: f64, index: f64) -> f64;
    fn get_named(e: f64, name: String) -> f64;
    fn own_keys(e: f64) -> f64;

    #[fast] fn hold(e: f64) -> f64;
    #[fast] fn release(e: f64, reference: f64);
    #[fast] fn push_ref(e: f64, reference: f64);
    #[fast] fn push_host(e: f64, id: f64);
    #[fast] fn host_id(e: f64) -> f64;
    #[fast] fn next_released(e: f64) -> f64;
    #[fast] fn push_argument(e: f64, index: f64);

    fn evaluate(e: f64, code: String, file: String) -> f64;
    fn call(e: f64, function: f64, receiver: f64, count: f64) -> f64;
    fn set_global(e: f64, name: String) -> f64;
    #[fast] fn jobs_pending(e: f64) -> bool;
    fn run_jobs(e: f64) -> f64;

    #[fast] fn raise(e: f64);
    fn push_error(e: f64, name: String, message: String);
    #[fast] fn passed(e: f64) -> bool;
    #[fast] fn is_error(e: f64) -> bool;
    fn error_text(e: f64, name: String) -> Option<String>;
    #[fast] fn take_rejection(e: f64) -> bool;

    #[fast] fn push_promise(e: f64) -> f64;
    fn settle(e: f64, promise: f64, rejected: f64) -> f64;
    fn then(e: f64) -> f64;
}

// What native/quickjs_module.c assumes of the runtime.
const _: () = {
    use core::mem::offset_of;
    assert!(lith_abi::VAL_UNDEFINED.0 == 1 && lith_abi::VAL_HOLE.0 == 5 && lith_abi::DOUBLE_OFFSET == 562949953421312 && lith_abi::STATUS_OK.0 == 0);
    assert!(offset_of!(lith_abi::Isolate, stack_limit) == size_of::<usize>());
    assert!(offset_of!(lith_abi::BytesObject, data) == 8);
    assert!(offset_of!(lith_abi::StringHeader, length) == 8);
};
