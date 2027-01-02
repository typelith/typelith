//! What `jni` of `lith:ffi` (packages/std/src/lith/jni.ts) is made of. The calls to Java are in `lith_core::jni`, which compares every
//! value with the descriptor it is for. Values cross one by one: TypeScript puts them into a [`JniValues`] and takes them from one in the
//! same order. It is in the runtime of every system; whether there is a Java VM is found out when the program asks for one.
#![forbid(unsafe_code)]

extern crate self as lith;
pub use lith_core::kernel::{__native, Any, Error, Managed, Pinned, Port, Promise, Result, Scope, SysError, ValueCodec};
pub use lith_macros::{class, methods};

mod calls;
mod inbox;
mod values;

pub use calls::{JniClass, JniMember, JniVm};
pub use inbox::{JniCall, JniCallback, JniFunctions, JniInbox};
pub use values::{JniObject, JniValues};

use lith_core::jni::vm::Fail;

lith_core::native_by_value!(JniClass, JniMember, JniCall, JniCallback, JniInbox, JniObject, JniValues);

/// What TypeScript gets for a failure that is no Java exception. A Java exception goes into the [`JniValues`] of the call.
fn failure(fail: Fail) -> Error {
    match fail {
        Fail::Java(t) => Error::Message(format!("{}: {}", t.class, String::from_utf16_lossy(&t.message.unwrap_or_default()))),
        Fail::Type(text) => Error::Type { expected: "", actual: text },
        Fail::Missing(text) => Error::Message(text),
    }
}
