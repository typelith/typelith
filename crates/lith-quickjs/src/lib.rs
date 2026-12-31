//! `lith:native:quickjs`: QuickJS for the module `lith:quickjs` of the standard library. The module is written in C
//! (`native/quickjs_module.c`), which also declares its entries; this crate builds it and brings it into the archive.
#![forbid(unsafe_code)]

lith::native_module!(name = "quickjs", owner = "@typelith/std");
include!(concat!(env!("OUT_DIR"), "/rows.rs"));
