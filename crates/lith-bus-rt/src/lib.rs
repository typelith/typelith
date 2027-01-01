//! What `dbus` of `lith:ffi` (packages/std/src/lith/dbus.ts) is made of. The messages are those of `lith-dbus`. Values cross
//! one by one, never as encoded bytes: TypeScript walks the signature and puts each value on the stack of a [`BusValues`],
//! or takes it from a [`BusMessage`] in the same order. It is in the runtime of every system; where there is no bus, opening
//! one fails.
#![forbid(unsafe_code)]
// A descriptor has no value there (lith-dbus), and the compiler sees that what follows one is never reached.
#![cfg_attr(not(unix), allow(unreachable_code, unused_variables))]

extern crate self as lith;
pub use lith_core::kernel::{__native, Any, Error, Managed, Pinned, Port, Promise, Result, Scope, SysError, ValueCodec};
pub use lith_macros::{class, methods, record};

mod connection;
mod values;

pub use connection::{BusConnection, BusEvent, BusInbox};
pub use values::{BusFd, BusMessage, BusValues};

lith_core::native_by_value!(BusConnection, BusMessage, BusFd);

/// The name and the text of a failure. An error of the other side has its name; for those of this side there are the names of libdbus.
fn described(e: lith_dbus::Error) -> (String, String) {
    use lith_dbus::Error::*;
    let (name, text) = match e {
        Remote { name, message } => return (name, message),
        Io(text) => ("Disconnected", text),
        Wire(text) => ("InconsistentMessage", text),
        Unsupported(text) => ("NotSupported", text),
        Signature(text) | Invalid(text) | Auth(text) | Address(text) => ("InvalidArgs", text),
    };
    (format!("org.freedesktop.DBus.Error.{name}"), text)
}

fn failure(e: lith_dbus::Error) -> SysError {
    SysError::new("EDBUS", "dbus", described(e).1)
}
