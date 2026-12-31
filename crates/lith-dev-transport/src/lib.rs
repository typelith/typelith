//! The authenticated connection of a development program to its driver: the hot reload receiver uses it, and the inspector
//! through `lith_core::dev_link`. It is a crate of its own so that no archive member of another program's runtime refers to it, and the linker
//! takes neither it nor its cryptography.
#![forbid(unsafe_code)]
mod session;
pub mod transport;

pub use session::{configure, link, with_endpoint};
