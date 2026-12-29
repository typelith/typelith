//! Session-local, exactly representable JavaScript handles. Zero is the null
//! sentinel, never a slot or a generation. Exhausted slots are never recycled.
#![forbid(unsafe_code)]

#[cfg(feature = "rt")]
mod channel;
#[cfg(feature = "rt")]
#[path = "segments/protocol.gen.rs"]
pub mod protocol;
#[cfg(feature = "rt")]
mod edit;
#[cfg(feature = "rt")]
mod semantics;
#[cfg(feature = "rt")]
pub use channel::{EventSeg, UiCommitSeg};

pub use lapis_edit::handles::{AnimTicket, EditSessionId, Handle, HandlePool, ImageHandle, MAX_GEN, NodeHandle, SLOT_BASE, ValueHandle};
