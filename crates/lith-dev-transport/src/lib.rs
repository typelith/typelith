//! The authenticated connection of a development program to its driver: the hot reload receiver and the inspector use
//! it. It is a crate of its own so that no archive member of another program's runtime refers to it, and the linker
//! takes neither it nor its cryptography.
#![forbid(unsafe_code)]
pub mod cbor;
mod session;
pub mod transport;

pub use session::{configure, with_endpoint};
