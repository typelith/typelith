//! Static stream operations and zero-copy native endpoint handoff.
#![forbid(unsafe_code)]

use crate::{Managed, Opaque, Result, Scope};
use lith_io::StreamKernel;
#[cfg(feature = "tokio")]
use {
    crate::{Pinned, Promise},
    lith_core::kernel::StaticCompletion,
    lith_io::{bridge_readable_to_handoff, bridge_writable_from_handoff, HandoffPipe, Reader, Writer},
};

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

/// Extracts the underlying `AsyncRead` / `AsyncWrite` into the runtime handoff table (`0` if unavailable or active).
#[lith::export]
fn io_take_handoff(scope: &mut Scope<'_>, stream: &Opaque<StreamKernel>) -> Result<u32> {
    Ok(kernel(scope, stream)?.take_handoff())
}

/// Releases an unused handoff ticket if it has not been consumed yet.
#[lith::export]
fn io_revoke_handoff(id: u32) {
    lith_io::revoke_handoff(id);
}

#[cfg(feature = "tokio")]
#[lith::class]
#[repr(C)]
pub struct IoPipe {
    pipe: HandoffPipe,
    read_id: u32,
    write_id: u32,
    close_dest: bool,
}
#[cfg(feature = "tokio")]
lith_core::native_by_value!(IoPipe);

#[cfg(feature = "tokio")]
#[lith::methods]
impl IoPipe {
    pub fn cancel(&self) {
        self.pipe.cancel();
    }
    #[lith(receiver)]
    pub fn wait(this: Pinned<IoPipe>, scope: &mut Scope<'_>, completion: StaticCompletion) -> Result<Promise<f64>> {
        let fut = this.get(scope)?.with(scope, |p| p.pipe.run(p.read_id, p.write_id, p.close_dest))?;
        completion.scalar(scope, async move { Ok(fut.await? as f64) })
    }
}

#[cfg(feature = "tokio")]
#[lith::export]
fn io_pipe_handoff(read_id: u32, write_id: u32, close_dest: bool) -> IoPipe {
    IoPipe {
        pipe: HandoffPipe::new(),
        read_id,
        write_id,
        close_dest,
    }
}

#[cfg(feature = "tokio")]
#[lith::class]
#[repr(C)]
pub struct IoWriteBridge {
    #[lith(readonly)]
    pub id: u32,
    writer: Option<Writer>,
}
#[cfg(feature = "tokio")]
lith_core::native_by_value!(IoWriteBridge);

#[cfg(feature = "tokio")]
#[lith::methods]
impl IoWriteBridge {
    pub fn writable(&mut self) -> Option<Writer> {
        self.writer.take()
    }
}

#[cfg(feature = "tokio")]
#[lith::class]
#[repr(C)]
pub struct IoReadBridge {
    #[lith(readonly)]
    pub id: u32,
    reader: Option<Reader>,
}
#[cfg(feature = "tokio")]
lith_core::native_by_value!(IoReadBridge);

#[cfg(feature = "tokio")]
#[lith::methods]
impl IoReadBridge {
    pub fn readable(&mut self) -> Option<Reader> {
        self.reader.take()
    }
}

#[cfg(feature = "tokio")]
#[lith::export]
fn io_bridge_readable() -> IoWriteBridge {
    let (id, writer) = bridge_readable_to_handoff();
    IoWriteBridge { id, writer: Some(writer) }
}

#[cfg(feature = "tokio")]
#[lith::export]
fn io_bridge_writable() -> IoReadBridge {
    let (id, reader) = bridge_writable_from_handoff();
    IoReadBridge { id, reader: Some(reader) }
}
