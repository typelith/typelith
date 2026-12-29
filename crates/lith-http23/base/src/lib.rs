//! HTTP/2 and the shared native handles. HTTP/3 supplies the other implementations of the exchange traits.
#![forbid(unsafe_code)]

pub mod body;
pub mod carrier;
pub mod exchange;
pub mod fault;
pub mod h2;
pub mod handoff;
pub mod identity;
pub mod local;
mod native;
pub mod patience;
mod stdio;

pub use native::{datagrams, Acceptor, Admission, Carrier};
