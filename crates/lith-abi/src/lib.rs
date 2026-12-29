//! Flat, no_std ABI; no runtime implementations or defined global symbols.
#![no_std]
#![deny(improper_ctypes)]

include!("types.rs");
include!("abi.gen.rs");
macro_rules! abi_metadata { ($domain:ident, $rows:expr) => {}; }
include!("entries.rs");
include!("jit.rs");
include!(concat!(env!("OUT_DIR"), "/version.rs"));
// manifest_runtime!(): the manifest line of liblith.a (triple, rustc / LLVM, layout), expanded only by lith-runtime
include!(concat!(env!("OUT_DIR"), "/manifest.rs"));
