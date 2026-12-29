//! Embedding entries (the fixed host ABI, lith's feature `embed`): the five entries native hosts (Swift / C) call through
//! `crates/lith/include/lith_embed.h`, forwarded straight to the runtime (a program links only one runtime), with no separate main / isolate here.
//! The unsafe code is here (lith-core is the only seam that isolates unsafe; `lith` itself is `forbid(unsafe_code)`).
use core::ffi::{c_char, c_void};
use lith_abi::IsolateReference;

pub type OnReady = unsafe extern "C" fn(*mut IsolateReference, *mut c_void);
extern "C" {
    // lith-runtime isolate/entry_ffi.rs
    fn lithrt_main(argc: i32, argv: *const *const c_char, on_ready: Option<OnReady>, ctx: *mut c_void) -> i32;
}
/// Runs the program on this thread and returns its exit code; `on_ready` gets one owned reference before init.
/// # Safety
/// argv holds argc C strings for the whole call.
#[no_mangle]
pub unsafe extern "C" fn lith_main(
    argc: i32,
    argv: *const *const c_char,
    on_ready: Option<OnReady>,
    ctx: *mut c_void,
) -> i32 {
    lithrt_main(argc, argv, on_ready, ctx)
}
pub use crate::lith_post;
/// # Safety
/// reference must be a live owned reference (the isolate itself may have exited).
#[no_mangle]
pub unsafe extern "C" fn lith_request_exit(reference: *mut IsolateReference, code: i32) {
    lith_abi::lithrt_isolate_request_exit(reference, code)
}
/// # Safety
/// reference must be an owned reference. Returns an additional ownership unit.
#[no_mangle]
pub unsafe extern "C" fn lith_reference_clone(
    reference: *mut IsolateReference,
) -> *mut IsolateReference {
    lith_abi::lithrt_isolate_reference_clone(reference)
}
/// # Safety
/// Consumes one owned reference; it must not be released again.
#[no_mangle]
pub unsafe extern "C" fn lith_reference_release(reference: *mut IsolateReference) {
    lith_abi::lithrt_isolate_reference_release(reference)
}
const _: lith_abi::LithrtIsolateRequestExitFn = lith_request_exit;
const _: lith_abi::LithrtIsolateReferenceCloneFn = lith_reference_clone;
const _: lith_abi::LithrtIsolateReferenceReleaseFn = lith_reference_release;
