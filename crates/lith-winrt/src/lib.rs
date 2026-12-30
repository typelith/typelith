//! `lith:native:winrt`, the entry points the TS `WinRtTransport` (`packages/bindgen-windows`, the module's only importer)
//! performs `lith bindgen winmd` modules through. The work is lith-core's WinRT dispatcher (`lith_core::winrt`, the one
//! `unsafe` seam: combase, vtable calls, HSTRING, the GenericWinRtDelegate, the STA queue); this crate only adapts it to
//! `#[lith::export]` (feature `native`) and has no `unsafe`.
//!
//! The dispatcher exists on Windows (and, for tests, with feature `winrt-fake`); elsewhere this crate is empty. The user's
//! staticlib must name this crate (`pub use lith_winrt;`, as `lapis-prebuild` does on Windows), otherwise rustc does not
//! link it and the exports are dropped.
#![forbid(unsafe_code)]

#[cfg(all(feature = "native", any(windows, feature = "winrt-fake")))]
pub mod export;
