//! `lith::sab`: the SharedArrayBuffer protocols Rust shares with TS.
//! Two topologies over 32-bit words:
//!
//! - [`slot`]: a slot's control word `FREE → WRITING → READY → READING → FREE` (SegWire packets, `seg_wire.rs`) and
//!   [`slot::Ring`], an ordered SPSC ring of such slots.
//! - [`mirror`]: a seqlock page holding the latest value (odd version = being written).
//!
//! Not behind the `rt` feature: Rust-only builds (lapis without a JS heap) use the schemas too. The state machines
//! are generic over [`Words`] so the same code runs on a live `SharedBytes` (kernel/shared_bytes.rs), on plain
//! atomics and, under `--cfg lith_loom`, on loom atomics (`loom_tests.rs`). Payload bytes go through
//! `lith_core::shared_memory`.
//! The wire schemas are declared in `tools/wire/sab-schemas.ts`: `node tools/gen.mjs --only sab` renders both the
//! TypeScript `*.gen.ts` readers/writers and the Rust `*.gen.rs` [`schema`] tables and typed codecs (`--check`
//! fails on drift in the fast light gate).
/// A packet, slot or page that does not match its schema (bounds, alignment, kinds, versions).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Invalid;
pub type Result<T> = std::result::Result<T, Invalid>;

/// A section's shape as `seg_wire` validates it: fixed-stride records or a SegWire Offsets pool.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SectionKind {
    Fixed(usize),
    Offsets,
}
use std::sync::atomic::Ordering;

#[cfg(not(target_endian = "little"))]
compile_error!("lith::sab requires little-endian targets");

pub mod mirror;
pub mod schema;
pub mod slot;
pub use schema::{BytePool, Handle, Row};
#[cfg(all(test, lith_loom))]
mod loom_tests;

/// Word-addressed atomic memory: byte offsets, 4-byte aligned.
pub trait Words {
    fn load(&self, offset: usize, order: Ordering) -> Result<u32>;
    fn store(&self, offset: usize, value: u32, order: Ordering) -> Result<()>;
    /// Compare-exchange: `Ok(Ok(previous))` on success, `Ok(Err(actual))` when the word held something else.
    fn exchange(&self, offset: usize, current: u32, new: u32, success: Ordering, failure: Ordering)
        -> Result<std::result::Result<u32, u32>>;
}


// loom is a dev-dependency: only lith-core's own test build switches (a dependent crate's build of this lib under
// --cfg lith_loom, e.g. lith-dbus as a Linux dev-dependency, keeps std).
/// Plain atomic words (Rust-only memory, e.g. lapis's presented pages without a JS heap).
impl Words for [std::sync::atomic::AtomicU32] {
    fn load(&self, offset: usize, order: Ordering) -> Result<u32> {
        Ok(self.get(offset / 4).filter(|_| offset.is_multiple_of(4)).ok_or(Invalid)?.load(order))
    }
    fn store(&self, offset: usize, value: u32, order: Ordering) -> Result<()> {
        self.get(offset / 4).filter(|_| offset.is_multiple_of(4)).ok_or(Invalid)?.store(value, order);
        Ok(())
    }
    fn exchange(&self, offset: usize, current: u32, new: u32, success: Ordering, failure: Ordering)
        -> Result<std::result::Result<u32, u32>> {
        Ok(self.get(offset / 4).filter(|_| offset.is_multiple_of(4)).ok_or(Invalid)?.compare_exchange(current, new, success, failure))
    }
}

#[cfg(not(all(test, lith_loom)))]
pub(crate) use std::sync::atomic::fence;
#[cfg(all(test, lith_loom))]
pub(crate) use loom::sync::atomic::fence;
