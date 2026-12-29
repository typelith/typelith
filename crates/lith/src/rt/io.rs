//! Static stream operations. The TS abort spelling supplies a cancellation reason.
#![forbid(unsafe_code)]

use crate::{Managed, Opaque, Result, Scope};
use lith_io::StreamKernel;

fn kernel(scope: &Scope<'_>, stream: &Managed<'_, Opaque<StreamKernel>>) -> Result<StreamKernel> {
    Ok(stream.get(scope)?.clone())
}

/// One read: `view` is undefined (default read) or the BYOB request's view.
#[lith::export]
fn io_pull(scope: &mut Scope<'_>, stream: &Opaque<StreamKernel>, view: &Any, callback: &Any) -> Result<()> {
    kernel(scope, stream)?.pull(scope, view, callback)
}

#[lith::export]
fn io_write(scope: &mut Scope<'_>, stream: &Opaque<StreamKernel>, chunk: &Any, callback: &Any) -> Result<()> {
    kernel(scope, stream)?.write(scope, chunk, callback)
}

#[lith::export]
fn io_close(scope: &mut Scope<'_>, stream: &Opaque<StreamKernel>, callback: &Any) -> Result<()> {
    kernel(scope, stream)?.close(scope, callback)
}

/// True when the reason reached the Rust consumer; otherwise std logs it.
#[lith::export]
fn io_abort(scope: &mut Scope<'_>, stream: &Opaque<StreamKernel>, reason: &Any) -> Result<bool> {
    kernel(scope, stream)?.cancel(scope, Some(reason))
}

/// Drops the Rust producer now. Rust producers take no reason (std logs it).
#[lith::export]
fn io_cancel(scope: &mut Scope<'_>, stream: &Opaque<StreamKernel>) -> Result<()> {
    kernel(scope, stream)?.cancel(scope, None).map(|_| ())
}
