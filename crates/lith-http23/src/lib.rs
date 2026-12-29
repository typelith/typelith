//! `lith:native:http23`: HTTP/2 over any byte stream and HTTP/3 over any datagram socket, client and server, on the
//! runtime's tokio. TS: packages/http23.
#![forbid(unsafe_code)]

pub use lith_http23_base::{carrier, handoff};
use lith_http23_base::{body, exchange, fault, h2, patience};
#[cfg(test)]
use lith_http23_base::local;

mod h3;
mod native;
mod quic;
mod tls;
mod udp;

#[cfg(test)]
mod tests;
