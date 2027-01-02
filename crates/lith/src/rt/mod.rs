//! Backend-independent user API. No raw layout, addresses, or native slices.
#![forbid(unsafe_code)]
use lith_core::kernel as backend;
pub use backend::{
    Any, Arguments, Array, Bytes, Error, Function, Immediate, IsolateReference, Managed,
    Message, Object, Opaque, Payload, Pinned, Port, PortId, Result, Scope, SendPinned, SharedBytes, Status,
    String, Table, TypeId, ValueCodec,
};

pub use lith_core::kernel::{SectionKind, View, ViewElement, ViewMut};
/// The SharedArrayBuffer protocols shared with TS: slot ring, seqlock mirror, wire schemas (`lith_core::sab`).
pub use lith_core::sab;

pub mod prelude {
    pub use super::{ArrayExt, BytesExt};
}

pub trait BytesExt {
    fn to_vec(&self) -> Result<Vec<u8>>;
}
impl BytesExt for Managed<'_, Bytes> {
    /// Both backends copy the contents in one block (inherent `to_vec`).
    fn to_vec(&self) -> Result<Vec<u8>> {
        Managed::<'_, Bytes>::to_vec(self)
    }
}
pub trait ArrayExt<'h> {
    fn iter<'s>(&self, scope: &'s Scope<'h>) -> Result<ArrayIter<'s, 'h>>;
}
impl<'h> ArrayExt<'h> for Managed<'h, Array> {
    fn iter<'s>(&self, scope: &'s Scope<'h>) -> Result<ArrayIter<'s, 'h>> {
        Ok(ArrayIter {
            array: self.clone(),
            scope,
            index: 0,
            end: self.len()?,
        })
    }
}
/// A length snapshot; each element is fetched anew so mutation never invalidates a slice.
pub struct ArrayIter<'s, 'h> {
    array: Managed<'h, Array>,
    scope: &'s Scope<'h>,
    index: usize,
    end: usize,
}
impl<'h> Iterator for ArrayIter<'_, 'h> {
    type Item = Result<Managed<'h, Any>>;
    fn next(&mut self) -> Option<Self::Item> {
        if self.index == self.end {
            return None;
        }
        let index = self.index;
        self.index += 1;
        Some(
            self.array
                .get(self.scope, index)
                .and_then(|v| v.ok_or(Error::ClosedScope)),
        )
    }
}

/// Thread/lifetime contracts checked without linking a runtime.
///
/// ```compile_fail,E0277
/// # use lith::{Scope, String};
/// fn cross_thread(scope: &Scope<'_>) {
/// let value = String::new(scope, "thread affine").unwrap();
/// std::thread::spawn(move || drop(value));
/// }
/// ```
///
/// ```compile_fail,E0599
/// # use lith::Scope;
/// let scope = Scope::from_raw(0usize);
/// ```
///
/// ```compile_fail,E0599
/// # use lith::{Managed, Array};
/// fn slice(array: &Managed<'_, Array>) { let _ = array.as_slice(); }
/// ```
///
/// ```compile_fail,E0599
/// # use lith::{Managed, Any};
/// fn raw(value: &Managed<'_, Any>) { let _ = value.raw(); }
/// ```
pub struct ApiContracts;

/// Native borrows exclude mutation, release of the object, and function reentry. (Error codes: a renamed API must not pass.)
/// ```compile_fail,E0502
/// use lith::{Scope, Managed, Opaque};
/// fn aliases(scope: &mut Scope<'_>, object: &Managed<'_, Opaque<u8>>) {
///     let read = object.get(scope).unwrap();
///     let write = object.get_mut(scope).unwrap();
///     *write += *read;
/// }
/// ```
/// ```compile_fail,E0505
/// use lith::{Scope, Managed, Opaque};
/// fn release_borrowed(scope: &Scope<'_>, object: Managed<'_, Opaque<u8>>) {
///     let read = object.get(scope).unwrap();
///     drop(object);
///     println!("{read}");
/// }
/// ```
/// ```compile_fail,E0499
/// use lith::{Scope, Managed, Opaque, Function};
/// fn reenter(scope: &mut Scope<'_>, object: &Managed<'_, Opaque<u8>>, f: &Managed<'_, Function<(), ()>>) {
///     let write = object.get_mut(scope).unwrap();
///     f.call(scope, ()).unwrap();
///     *write = 1;
/// }
/// ```
/// ```compile_fail,E0277
/// use lith::{Scope, String};
/// fn cross_thread(scope: &Scope<'_>) {
/// let pin = String::new(scope, "local").unwrap().pin().unwrap();
/// std::thread::spawn(move || drop(pin));
/// }
/// ```
pub struct NativeBorrowContracts;

#[cfg(feature = "tokio")]
pub use lith_core::kernel::Promise;

pub use lith_core::kernel::{SysError, Thrown};

#[cfg(feature = "runtime")]
#[lith::export]
fn gc_allocated_bytes() -> Result<f64> {
    crate::runtime::isolate::current_allocated_bytes()
        .map(|n| n as f64)
        .ok_or(Error::ClosedScope)
}

// Streams are lith::io::{Stream, Sink, Reader, Writer} (lith-io); std drives them through these calls.
#[cfg(feature = "io")]
mod io;

#[cfg(feature = "compress")]
mod compress;
#[cfg(any(feature = "io", feature = "encoding"))]
extern crate lith_bytes_rt;
// lith:ffi's entries are in lith-core (kernel/ffi_exports.rs): they call unsafe fns.
#[cfg(feature = "ffi")]
extern crate lith_bus_rt;
#[cfg(feature = "ffi")]
extern crate lith_jni_rt;
#[cfg(feature = "ffi")]
extern crate lith_objc_rt;
#[cfg(feature = "ffi")]
extern crate lith_com_rt;
#[cfg(all(feature = "fs", feature = "tokio"))]
mod fs;
#[cfg(all(feature = "fs", feature = "tokio"))]
mod path;
#[cfg(all(feature = "net", feature = "tokio"))]
mod asset;
#[cfg(all(feature = "net", feature = "tokio"))]
mod http;
#[cfg(all(feature = "net", feature = "tokio"))]
mod net;
#[cfg(all(feature = "process", feature = "tokio"))]
mod process;
#[cfg(feature = "crypto")]
extern crate lith_crypto_rt;
#[cfg(feature = "intl")]
pub use lith_intl_rt as intl;

#[cfg(all(feature = "compress", feature = "vfs", feature = "tokio"))]
mod archive;
