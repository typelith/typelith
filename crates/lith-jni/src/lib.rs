//! `lith:native:jni`, the entry points the TS `AndroidTransport` (`packages/bindgen-android`, the module's only importer)
//! performs `lith bindgen android` modules through. The work is lith-core's generic JNI bridge (`lith_core::jni`, the one
//! `unsafe` seam); this crate only adapts it to `#[lith::export]` (feature `native`) and has no `unsafe`.
//!
//! The user's staticlib must name this crate (`pub use lith_jni;`, as `lapis-prebuild` does on Android), otherwise rustc
//! does not link it and the exports are dropped.
#![forbid(unsafe_code)]

#[cfg(feature = "native")]
pub mod export;
