//! `jni` of `lith:ffi` ([`vm`], [`value`], [`member`], [`callback`], over [`sys`]), plus [`register`] for native
//! Android firmware classes (`lapis-camera`, `lith-barcode`).
//!
//! Compiled on every target (no NDK dependency: the JNI function tables are plain structs of function pointers);
//! [`fake`] provides a host fake VM for `sys` and `lapis-host` tests (feature `jni-fake` or tests).
#[cfg(feature = "rt")]
pub mod callback;
#[cfg(feature = "rt")]
pub mod member;
pub mod sys;
#[cfg(feature = "rt")]
pub mod value;
pub mod vm;
#[cfg(any(test, feature = "jni-fake"))]
pub mod fake;

use sys::JNINativeMethod;

/// Gives a class of the application its natives, from any thread. False without a VM or the class.
///
/// # Safety
/// Each function must have the JNI ABI of its descriptor.
pub unsafe fn register(class: &str, methods: &[JNINativeMethod]) -> bool {
    let Ok(env) = vm::env() else { return false };
    let Ok(found) = vm::class_named(env, &class.replace('/', ".")) else { return false };
    // SAFETY: caller guarantees `methods` matches `class`'s descriptors; `found` is a live global class reference.
    let ok = unsafe { env.register_natives(found.raw(), methods) };
    !env.clear_exception() && ok
}
