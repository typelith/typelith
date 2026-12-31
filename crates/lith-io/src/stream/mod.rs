//! Streams across the Rust ↔ TS boundary.
//!
//! | `lith::io`                         | TS (std)                                         |
//! |------------------------------------|--------------------------------------------------|
//! | [`Stream<T>`] (any futures Stream) | `AsyncIterable<T>`                               |
//! | [`Sink<T>`] (any futures Sink)     | `WritableStream<T>`                              |
//! | [`Reader`] (any AsyncRead)         | `ReadableStream<Uint8Array>` (`type: "bytes"`, BYOB) |
//! | [`Writer`] (any AsyncWrite)        | `WritableStream<Uint8Array>`                     |
//!
//! Native streams are outbound capabilities. TS producers push into a writable
//! endpoint, never into a reflected Rust pull driver.
#![forbid(unsafe_code)]

use lith_core::kernel::Error;
use std::{
    pin::Pin,
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

mod channel;
#[cfg(test)]
mod tests;
mod outbound;

pub use channel::{BudgetSnapshot, Delivery, Weight, MAX_CHANNEL_ITEMS};
pub use outbound::{pipe_handoff, StreamKernel};

/// Whether the runtime that TS calls is in the same archive and so knows a [`StreamKernel`]. In the crate `typelith` it is not
/// (`tools/build/crates.mjs` rewrites this to `false`): there a stream crosses to TS as a function of its own archive.
pub(crate) const BESIDE_RUNTIME: bool = true;

/// Exactly one operation is admitted per kernel. Its reservation follows the
/// same buffer from allocation through the worker and ONCE mailbox to adoption.
/// Large writes retain the caller's managed view and snapshot one window per ACK.
pub const NATIVE_BUDGET: usize = 1 << 20;

/// The default size of a default (non-BYOB) read from a [`Reader`].
pub const DEFAULT_CHUNK: usize = 65536;
/// The largest chunk a [`Reader`] hands out in one default read.
pub const MAX_CHUNK: usize = NATIVE_BUDGET;

type Result<T> = std::result::Result<T, Error>;
type AbortHook = Box<dyn FnOnce(Error) + Send>;

/// A stream of `T` items (`AsyncIterable<T>` in TS). An `Err` item rejects that
/// `next()` and ends the stream.
pub struct ItemChannel<T> {
    pub(crate) inner: Box<dyn channel::ItemStream<T>>,
}
pub type Stream<T> = ItemChannel<T>;
impl<T> ItemChannel<T> {
    pub fn new(stream: impl futures_core::Stream<Item = Result<T>> + Send + 'static) -> Self {
        Self { inner: Box::new(channel::UnbudgetedStream(Box::pin(stream))) }
    }
    /// A byte-budgeted channel pair charging each item by [`Weight::byte_weight`]
    /// against `budget.clamp(1, NATIVE_BUDGET)` (`LithFormal.Stream.nativeBudget`).
    pub fn bounded(budget: usize) -> (Sink<T>, Self)
    where
        T: Weight + Send + 'static,
    {
        channel(budget)
    }
    /// A byte-budgeted channel pair charging each item with a caller-supplied
    /// weight function against `budget.clamp(1, NATIVE_BUDGET)` (`LithFormal.Stream.nativeBudget`).
    pub fn bounded_with_weight(
        budget: usize,
        weight: impl Fn(&T) -> usize + Send + Sync + 'static,
    ) -> (Sink<T>, Self)
    where
        T: Send + 'static,
    {
        channel_with_weight(budget, weight)
    }
    /// Poll the next item together with its `in_flight` byte reservation
    /// (`LithFormal.Stream.release`). Dropping or acknowledging the returned
    /// [`Delivery`] releases the item's byte credit.
    pub fn poll_next_delivery(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Delivery<T>>>> {
        self.inner.poll_next_delivery(cx)
    }
    /// Current byte accounting snapshot for a budgeted channel (`None` for
    /// arbitrary streams wrapped via [`ItemChannel::new`]).
    pub fn budget_snapshot(&self) -> Option<BudgetSnapshot> {
        self.inner.budget_snapshot()
    }
}
impl<T> futures_core::Stream for Stream<T> {
    type Item = Result<T>;
    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<T>>> {
        self.inner.poll_next_delivery(cx).map(|opt| opt.map(|res| res.map(Delivery::ack)))
    }
}

/// A sink of `T` items (`WritableStream<T>` in TS). `abort(reason)` in TS reaches
/// the hook given to [`Sink::on_abort`] as `Error::Exception(reason)`; without a hook
/// the sink is dropped unclosed and the reason is logged.
pub struct Sink<T> {
    pub(crate) inner: Pin<Box<dyn futures_sink::Sink<T, Error = Error> + Send>>,
    pub(crate) abort: Option<AbortHook>,
}
impl<T> Sink<T> {
    pub fn new(sink: impl futures_sink::Sink<T, Error = Error> + Send + 'static) -> Self {
        Self { inner: Box::pin(sink), abort: None }
    }
    pub fn on_abort(mut self, hook: impl FnOnce(Error) + Send + 'static) -> Self {
        self.abort = Some(Box::new(hook));
        self
    }
    /// Send one item and wait until it is admitted to the channel's byte budget.
    pub async fn send(&mut self, item: T) -> Result<()> {
        std::future::poll_fn(|cx| self.inner.as_mut().poll_ready(cx)).await?;
        self.inner.as_mut().start_send(item)?;
        std::future::poll_fn(|cx| self.inner.as_mut().poll_flush(cx)).await
    }
    /// Flush any staged item and close the sink cleanly.
    pub async fn close(&mut self) -> Result<()> {
        std::future::poll_fn(|cx| self.inner.as_mut().poll_close(cx)).await
    }
}
impl<T> futures_sink::Sink<T> for Sink<T> {
    type Error = Error;
    fn poll_ready(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<()>> {
        self.inner.as_mut().poll_ready(cx)
    }
    fn start_send(mut self: Pin<&mut Self>, item: T) -> Result<()> {
        self.inner.as_mut().start_send(item)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<()>> {
        self.inner.as_mut().poll_flush(cx)
    }
    fn poll_close(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<()>> {
        self.inner.as_mut().poll_close(cx)
    }
}

/// A byte source (`ReadableStream<Uint8Array>`, `type: "bytes"`, in TS). A default
/// read takes up to [`Reader::chunk_size`] bytes; a BYOB read fills the reader's view.
pub struct Reader {
    pub(crate) inner: Pin<Box<dyn AsyncRead + Send>>,
    pub(crate) chunk: usize,
}
impl Reader {
    pub fn new(reader: impl AsyncRead + Send + 'static) -> Self {
        Self { inner: Box::pin(reader), chunk: DEFAULT_CHUNK }
    }
    /// The size of a default read (1..=[`MAX_CHUNK`]).
    pub fn chunk_size(mut self, size: usize) -> Self {
        self.chunk = size.clamp(1, MAX_CHUNK);
        self
    }
}
impl AsyncRead for Reader {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        self.inner.as_mut().poll_read(cx, buf)
    }
}

/// A byte sink (`WritableStream<Uint8Array>` in TS). A write settles once
/// all of it has been written and flushed; `close()` shuts the writer down.
pub struct Writer {
    pub(crate) inner: Pin<Box<dyn AsyncWrite + Send>>,
    pub(crate) abort: Option<AbortHook>,
}
impl Writer {
    pub fn new(writer: impl AsyncWrite + Send + 'static) -> Self {
        Self { inner: Box::pin(writer), abort: None }
    }
    pub fn on_abort(mut self, hook: impl FnOnce(Error) + Send + 'static) -> Self {
        self.abort = Some(Box::new(hook));
        self
    }
}
impl AsyncWrite for Writer {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        self.inner.as_mut().poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        self.inner.as_mut().poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        self.inner.as_mut().poll_shutdown(cx)
    }
}

/// A Stream over an iterator (always ready).
pub fn iter<T: Send + 'static, I>(items: I) -> Stream<T>
where
    I: IntoIterator<Item = Result<T>>,
    I::IntoIter: Send + Unpin + 'static,
{
    struct Iter<I>(I);
    impl<I: Iterator + Unpin> futures_core::Stream for Iter<I> {
        type Item = I::Item;
        fn poll_next(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Option<I::Item>> {
            Poll::Ready(self.0.next())
        }
    }
    Stream::new(Iter(items.into_iter()))
}

/// A byte-budgeted channel: the [`Sink`] half (whose abort becomes an `Err` item of
/// the stream, then its end) and the [`ItemChannel`] half. Charges each item by
/// [`Weight::byte_weight`] against `budget.clamp(1, NATIVE_BUDGET)`
/// (`LithFormal.Stream.preserves`, `LithFormal.Stream.nativeBudget`,
/// `LithFormal.Stream.release`).
pub fn channel<T: Weight + Send + 'static>(budget: usize) -> (Sink<T>, Stream<T>) {
    channel::pair(budget, T::byte_weight)
}

/// A byte-budgeted channel with an explicit weight function against
/// `budget.clamp(1, NATIVE_BUDGET)` (`LithFormal.Stream.preserves`,
/// `LithFormal.Stream.nativeBudget`, `LithFormal.Stream.release`).
pub fn channel_with_weight<T: Send + 'static>(
    budget: usize,
    weight: impl Fn(&T) -> usize + Send + Sync + 'static,
) -> (Sink<T>, Stream<T>) {
    channel::pair(budget, weight)
}

/// The boundary's error inside an `std::io::Error`, so it survives an AsyncRead /
/// AsyncWrite round trip with its identity (a TS reason stays the same value).
pub fn io_error(error: Error) -> std::io::Error {
    std::io::Error::other(error)
}
/// The inverse of [`io_error`]; other IO errors become messages.
pub fn from_io(error: std::io::Error) -> Error {
    if error.get_ref().is_some_and(|e| e.is::<Error>()) {
        if let Some(inner) = error.into_inner() {
            if let Ok(error) = inner.downcast::<Error>() {
                return *error;
            }
        }
        return Error::Message("I/O error".into());
    }
    Error::Message(error.to_string())
}

// ---- the boundary codecs: only native capabilities can cross from Rust ------------------------

use lith_core::kernel::{Any, Managed, Scope, ValueCodec};
impl<T: ValueCodec + Send> ValueCodec for Stream<T> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        outbound::stream(scope, self)
    }
    fn decode(_: Managed<'_, Any>) -> Result<Self> {
        Err(Error::Integration("push TS streams into a native sink"))
    }
}
impl<T: ValueCodec + Send> ValueCodec for Sink<T> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        outbound::sink(scope, self)
    }
    fn decode(_: Managed<'_, Any>) -> Result<Self> {
        Err(Error::Integration("push TS streams into a native sink"))
    }
}
impl ValueCodec for Reader {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        outbound::reader(scope, self)
    }
    fn decode(_: Managed<'_, Any>) -> Result<Self> {
        Err(Error::Integration("push TS streams into a native sink"))
    }
}
impl ValueCodec for Writer {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        outbound::writer(scope, self)
    }
    fn decode(_: Managed<'_, Any>) -> Result<Self> {
        Err(Error::Integration("push TS streams into a native sink"))
    }
}

/// Cancellable Rust-to-Rust byte pipe between two `lithrt_handoff_*` stream endpoints.
pub struct HandoffPipe {
    cancel: tokio_util::sync::CancellationToken,
}

impl Default for HandoffPipe {
    fn default() -> Self {
        Self::new()
    }
}

impl HandoffPipe {
    pub fn new() -> Self {
        Self { cancel: tokio_util::sync::CancellationToken::new() }
    }
    pub fn cancel(&self) {
        self.cancel.cancel();
    }
    pub fn run(
        &self,
        read_id: u32,
        write_id: u32,
        close_dest: bool,
    ) -> impl std::future::Future<Output = Result<u64>> + Send + 'static {
        let cancel = self.cancel.clone();
        async move {
            match cancel.run_until_cancelled(pipe_handoff(read_id, write_id, close_dest)).await {
                Some(Ok(bytes)) => Ok(bytes),
                Some(Err(err)) => Err(from_io(err)),
                None => {
                    revoke_handoff(read_id);
                    revoke_handoff(write_id);
                    Err(lith_core::kernel::SysError::new("ECANCELED", "pipe", "stream pipe aborted").into())
                }
            }
        }
    }
}

/// Bridges a non-native JS `ReadableStream` into a `ReadStream` handoff ID by giving JS a [`Writer`] to pump into.
pub fn bridge_readable_to_handoff() -> (u32, Writer) {
    let (js_write, rust_read) = tokio::io::duplex(DEFAULT_CHUNK);
    let id = lith_core::handoff::put_read(rust_read);
    (id, Writer::new(js_write))
}

/// Bridges a non-native JS `WritableStream` into a `WriteStream` handoff ID by giving JS a [`Reader`] to drain from.
pub fn bridge_writable_from_handoff() -> (u32, Reader) {
    let (rust_write, js_read) = tokio::io::duplex(DEFAULT_CHUNK);
    let id = lith_core::handoff::put_write(rust_write);
    (id, Reader::new(js_read))
}

/// Joins a `ReadStream` handoff ID and a `WriteStream` handoff ID into a single [`lith_core::handoff::ByteStream`].
pub fn take_joined_handoff(
    read_id: u32,
    write_id: u32,
) -> std::result::Result<lith_core::handoff::ByteStream, lith_core::kernel::SysError> {
    let r = match lith_core::handoff::take_read(read_id) {
        Some(r) => r,
        None => {
            revoke_handoff(write_id);
            return Err(lith_core::kernel::SysError::new("EINVAL", "handoff", "invalid readable stream handoff"));
        }
    };
    let w = lith_core::handoff::take_write(write_id)
        .ok_or_else(|| lith_core::kernel::SysError::new("EINVAL", "handoff", "invalid writable stream handoff"))?;
    Ok(lith_core::handoff::join_stream(r, w))
}

pub fn revoke_handoff(id: u32) {
    lith_core::handoff::Handoff::from_raw(id).revoke();
}
