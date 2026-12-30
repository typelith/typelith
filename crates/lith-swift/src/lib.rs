//! `lith:native:swift`, the entry points the TS `SwiftTransport` (`packages/bindgen-darwin`, the module's only importer)
//! performs `lith bindgen swift` modules through. The work is lith-core's dispatcher (`lith_core::swift`, the one `unsafe`
//! seam); this crate only adapts it to `#[lith::export]` (feature `native`) and has no `unsafe`. Empty outside macOS.
#![forbid(unsafe_code)]

#[cfg(all(feature = "native", target_os = "macos"))]
pub mod export;
