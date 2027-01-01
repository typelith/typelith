//! The built-in D-Bus wire core for Linux: safe Rust without libdbus or zbus. Linux uses nix for the effective UID.
//!
//! * [`sig`]: type signatures (parsing, the spec's limits, alignment).
//! * [`wire`]: the marshalling of every type ([`Value`]): writes little-endian, reads both byte orders, checks padding,
//!   booleans, UTF-8, object paths, signatures and the 64 MiB array / 64-deep nesting limits.
//! * [`message`]: messages (the fixed header, header fields, body), their validation and framing.
//! * [`auth`]: the client side of SASL `EXTERNAL`.
//! * [`socket`]: the Unix socket, absent on a system without them.
//! * [`conn`]: bus addresses, a connection over `std` `UnixStream` (abstract names included), `Hello`, method
//!   calls with serial tracking, signals and `AddMatch` / `RemoveMatch` rules.
//! * [`client`]: the connection shared by threads — a reader thread hands replies to the calls waiting on them
//!   and signals to a handler, and method calls addressed to us to a method handler.
//! * [`server`]: exporting objects — declared interfaces, argument checking, `Properties`, `Introspectable`,
//!   `Peer` (the AT-SPI2 adapter of `lapis-host` runs on it).
//! * [`bincode`]: the signature-driven conversion between a `lith bindgen` Bincode-LE buffer (what a generated `.gen.ts`
//!   writes and reads) and a D-Bus body, so a new system API needs no rebuilt `.a`: the TS side sends the signature.
#![forbid(unsafe_code)]
// A socket has no value there, and the compiler sees that what follows one is never reached.
#![cfg_attr(not(unix), allow(unreachable_code, unused_variables))]

pub mod auth;
pub mod bincode;
pub mod client;
pub mod conn;
pub mod fd;
pub mod exports;
pub mod blocking;
pub mod message;
pub mod server;
pub mod sig;
pub mod socket;
pub mod wire;

pub use fd::Fd;
pub use message::{Message, MessageType};
pub use sig::Sig;
pub use wire::Value;

/// Every failure of the wire core.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// A signature that is not valid D-Bus.
    Signature(String),
    /// Bytes that are not a valid message / value of the expected type.
    Wire(String),
    /// A value or message that cannot be marshalled (wrong element type, invalid name, too large).
    Invalid(String),
    /// The SASL handshake failed.
    Auth(String),
    /// A bus address that cannot be used.
    Address(String),
    /// A socket error (the `std::io::Error` text).
    Io(String),
    /// The peer answered with an error message.
    Remote { name: String, message: String },
    /// Something the core does not implement (e.g. a unix fd on a connection that did not negotiate them).
    Unsupported(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Signature(s) => write!(f, "dbus signature: {s}"),
            Error::Wire(s) => write!(f, "dbus wire: {s}"),
            Error::Invalid(s) => write!(f, "dbus invalid: {s}"),
            Error::Auth(s) => write!(f, "dbus auth: {s}"),
            Error::Address(s) => write!(f, "dbus address: {s}"),
            Error::Io(s) => write!(f, "dbus io: {s}"),
            Error::Remote { name, message } => write!(f, "{name}: {message}"),
            Error::Unsupported(s) => write!(f, "dbus unsupported: {s}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Io(e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;
