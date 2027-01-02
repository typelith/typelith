//! What `objc` of `lith:ffi` (packages/std/src/lith/objc.ts) is made of. The calls are in `lith_core::objc`, which compares every value
//! and every declaration with what it is for. Values cross one by one: TypeScript puts them into an [`ObjcValues`] and takes them from one
//! in the same order. It is in the runtime of every system, and says on those that are not of Apple that there is no Objective-C.
#![forbid(unsafe_code)]

extern crate self as lith;
pub use lith_core::kernel::{__native, Any, Error, Managed, Pinned, Port, Promise, Result, Scope, SysError, ValueCodec};
pub use lith_macros::{class, methods};

mod calls;
mod inbox;
mod types;
mod values;

pub use calls::{ObjcCallable, ObjcClass, ObjcMember, ObjcProtocol, ObjcProtocols, ObjcRuntime};
pub use inbox::{ObjcCall, ObjcFunctions, ObjcHandler, ObjcInbox};
pub use types::{ObjcType, ObjcTypes};
pub use values::{ObjcObject, ObjcValues};

use lith_core::objc::Fail;

lith_core::native_by_value!(ObjcCall, ObjcCallable, ObjcClass, ObjcHandler, ObjcInbox, ObjcMember, ObjcObject, ObjcProtocol, ObjcType, ObjcValues);

/// What TypeScript gets for a failure that Objective-C has no part in. What Objective-C says goes into the [`ObjcValues`] of the call.
fn failure(fail: Fail) -> Error {
    match fail {
        Fail::Exception(_, name, reason) => Error::Message(format!("{}: {}", String::from_utf16_lossy(&name), String::from_utf16_lossy(&reason))),
        Fail::Error(_) => Error::Message("lith: objc: an error where none is expected".into()),
        Fail::Type(text) => Error::Type { expected: "", actual: text },
        Fail::Missing(text) => Error::Message(text),
    }
}
