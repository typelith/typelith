//! What `winrt` and `wincom` of `lith:ffi` (packages/std/src/lith/windows.ts) are made of. The calls are in `lith_core::com`, which compares
//! every value with its type, and every declaration of the Windows Runtime with its metadata. Values cross one by one: TypeScript puts them
//! into a [`ComValues`] and takes them from one in the same order. It is in the runtime of every system, and says on any but Windows that
//! there is nothing to call.
#![forbid(unsafe_code)]

extern crate self as lith;
pub use lith_core::kernel::{__native, Any, Error, Managed, Pinned, Port, Promise, Result, Scope, SysError, ValueCodec};
pub use lith_macros::{class, methods};

mod calls;
mod inbox;
mod types;
mod values;

pub use calls::ComMember;
pub use inbox::{ComCall, ComFunctions, ComHandler, ComInbox};
pub use types::{ComInterface, ComType, ComTypes};
pub use values::{ComObject, ComValues};

use lith_core::com::Fail;

lith_core::native_by_value!(ComCall, ComHandler, ComInbox, ComInterface, ComMember, ComObject, ComType, ComValues);

/// What TypeScript gets for a failure that Windows has no part in. What Windows says goes into the [`ComValues`] of the call.
fn failure(fail: Fail) -> Error {
    match fail {
        Fail::Result(code, text) => Error::Message(format!("{:#010x}: {text}", code as u32)),
        Fail::Type(text) => Error::Type { expected: "", actual: text },
        Fail::Missing(text) => Error::Message(text),
    }
}
