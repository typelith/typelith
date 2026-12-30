//! The runtime itself: an ordinary std crate compiled into liblith.a through `lith`'s feature `runtime`, sharing std and the panic handler
//! with the capability crates; the compiler takes the bodies of `#[inlinable]` entries when reading the .a (available_externally). Uses no nightly features
//! (stable rustc can produce `liblith.a`).

lith_abi::define_layout_version!();
// static C-ABI symbol table (lithrt_* entries + lithrt_main + layout guard) for OrcJit MacroWorker linking.
include!(concat!(env!("OUT_DIR"), "/runtime_symbols.rs"));
// liblith.a: the runtime states the triple, rustc / LLVM and layout in its manifest section, with the system libraries std needs
// (std's part of rustc `--print native-static-libs`); the compiler merges the manifest sections of the members when reading the .a.
lith_abi::manifest_runtime!();
lith_macros::manifest!(
    r#"{"k":"link","os":"macos","lib":"iconv"}"#,
    r#"{"k":"link","os":"macos","lib":"System"}"#,
    r#"{"k":"link","os":"macos","lib":"c"}"#,
    r#"{"k":"link","os":"macos","lib":"m"}"#,
    // lith-core's main_thread.m
    r#"{"k":"link","os":"macos","framework":"CoreFoundation"}"#,
    r#"{"k":"link","os":"macos","lib":"objc"}"#,
    r#"{"k":"link","os":"ios","lib":"iconv"}"#,
    r#"{"k":"link","os":"ios","lib":"System"}"#,
    r#"{"k":"link","os":"ios","lib":"c"}"#,
    r#"{"k":"link","os":"ios","lib":"m"}"#,
    r#"{"k":"link","os":"android","lib":"dl"}"#,
    r#"{"k":"link","os":"android","lib":"log"}"#,
    r#"{"k":"link","os":"android","lib":"m"}"#,
    r#"{"k":"link","os":"android","lib":"c"}"#,
    // The unwinder, from the static library: a small system has no libgcc_s.so.1
    r#"{"k":"link","os":"linux","lib":"gcc_eh"}"#,
    r#"{"k":"link","os":"linux","lib":"util"}"#,
    r#"{"k":"link","os":"linux","lib":"rt"}"#,
    r#"{"k":"link","os":"linux","lib":"pthread"}"#,
    r#"{"k":"link","os":"linux","lib":"m"}"#,
    r#"{"k":"link","os":"linux","lib":"dl"}"#,
    r#"{"k":"link","os":"linux","lib":"c"}"#
);
pub mod allocator;
pub mod bigint;
pub mod detached;
pub mod entry;
pub mod gc;
pub mod heap;
pub mod isolate;
pub mod output;
pub mod reflect;
pub mod scheduler;
pub mod symbolize;
pub mod worker;
// the main isolate's idle hook (dev hot reload; set by a dev build's hot image)
pub mod hot;

mod json;
pub mod number;
pub mod object;
pub mod math;
pub mod platform;
pub mod text;

#[cfg(test)]
mod test_support;

// Runtime fast path entries are marked `#[lith_macros::inlinable]` (also `entry!(inline …)` in object/): it adds `#[inline]` and a manifest line, and the compiler
// takes the body when reading the .a (packages/compiler/src/driver/project/prefix.ts).

// The Rust global allocator over lithalloc_* (Rust allocations in liblith.a use the same allocator as the runtime, chosen by --allocator). Only the type is defined here;
// `#[global_allocator]` is written by the program's root crate (`static ALLOCATOR: lith::runtime::RuntimeAllocator` of crates/lith-prebuild),
// so no library crate or test binary gets it through feature unification (Rust tests use std's; `cargo test --workspace` works).
pub use allocation::RuntimeAllocator;

mod allocation {
    use core::alloc::{GlobalAlloc, Layout};

    use lith_abi::{lithalloc_alloc, lithalloc_free, lithalloc_realloc};

    /// Memory must be freed by the same allocator.
    pub struct RuntimeAllocator;
    unsafe impl GlobalAlloc for RuntimeAllocator {
        #[inline]
        unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
            lithalloc_alloc(layout.size(), layout.align())
        }
        #[inline]
        unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
            lithalloc_free(ptr, layout.size(), layout.align())
        }
        #[inline]
        unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, size: usize) -> *mut u8 {
            lithalloc_realloc(ptr, layout.size(), layout.align(), size)
        }
    }
}



#[cfg(lith_inspect)]
mod inspector;
#[cfg(lith_inspect)]
mod inspect_heap;
#[cfg(lith_inspect)]
lith_macros::manifest!(r#"{"k":"feature","name":"inspect"}"#);
