//! h3 over quinn. Of our own instead of h3-quinn because of three things that one leaves out: a stream dropped before its
//! end is reset (quinn would finish it, and the peer take a part for the whole), the size of a header frame is bounded
//! before h3 buffers it, and the peer's STOP_SENDING can be waited for while nothing is being sent.
use crate::exchange::MAX_HEADER_BYTES;
use bytes::{Buf, Bytes};
use h3::{error::Code, quic::{self, ConnectionErrorIncoming, StreamErrorIncoming, StreamId, WriteBuf}};
use parking_lot::Mutex;
use quinn::{ConnectionError, ReadError, StoppedError, VarInt, WriteError};
use tokio_util::sync::CancellationToken;
use std::{collections::HashMap, future::Future, pin::{pin, Pin}, sync::{atomic::{AtomicU64, Ordering}, Arc}, task::{ready, Context, Poll}};

type Later<T> = Pin<Box<dyn Future<Output = T> + Send + Sync>>;
/// Resolves to the code of the peer's STOP_SENDING, or to `None` once it has acknowledged everything up to the end.
pub(crate) type Stopped = Later<Result<Option<VarInt>, StoppedError>>;
/// The `stopped` of each request stream, from its opening until its exchange takes it.
pub(crate) type StoppedTable = Arc<Mutex<HashMap<u64, Stopped>>>;

/// Everything on a control or QPACK stream over the life of a connection.
const MAX_CONTROL_BYTES: usize = 256 << 10;

/// Datagrams sent before this side closed the connection: the next one says so. MAX: it was not closed here.
#[derive(Clone)]
pub(crate) struct Closing(Arc<AtomicU64>);
impl Closing {
    pub fn close(&self, connection: &quinn::Connection, why: Code, reason: &[u8]) {
        // quinn replaces the reason of a connection that has ended already: a timeout would read as a close of ours.
        if connection.close_reason().is_some() {
            return;
        }
        let _ = self.0.compare_exchange(u64::MAX, connection.stats().udp_tx.datagrams, Ordering::Relaxed, Ordering::Relaxed);
        connection.close(code(why), reason);
    }
    pub fn told(&self, connection: &quinn::Connection) -> bool {
        connection.stats().udp_tx.datagrams > self.0.load(Ordering::Relaxed)
    }
}

pub(crate) fn code(code: Code) -> VarInt {
    VarInt::from_u64(code.value()).unwrap_or(VarInt::MAX)
}

#[derive(Clone)]
struct Common {
    connection: quinn::Connection,
    closing: Closing,
    stopped: StoppedTable,
    /// What the peer hears when a request stream's incoming half is dropped before its end.
    unread: Code,
}

pub(crate) struct Connection {
    common: Common,
    opener: Opener,
    bi: Option<Later<Result<(quinn::SendStream, quinn::RecvStream), ConnectionError>>>,
    uni: Option<Later<Result<quinn::RecvStream, ConnectionError>>>,
    /// Cancelled when the peer opens its control stream.
    heard: CancellationToken,
}

impl Connection {
    pub fn new(connection: quinn::Connection, server: bool, heard: CancellationToken) -> (Self, StoppedTable, Closing) {
        let stopped = StoppedTable::default();
        // A server that answers without reading the request is not failing it.
        let unread = if server { Code::H3_NO_ERROR } else { Code::H3_REQUEST_CANCELLED };
        let closing = Closing(Arc::new(AtomicU64::new(u64::MAX)));
        let common = Common { connection, closing: closing.clone(), stopped: stopped.clone(), unread };
        (Self { opener: Opener::new(common.clone()), common, bi: None, uni: None, heard }, stopped, closing)
    }
}

/// Keeps a future across polls, and starts the next one after it is done.
fn drive<T>(slot: &mut Option<Later<T>>, cx: &mut Context<'_>, start: impl FnOnce() -> Later<T>) -> Poll<T> {
    let done = ready!(slot.get_or_insert_with(start).as_mut().poll(cx));
    *slot = None;
    Poll::Ready(done)
}

impl quic::Connection<Bytes> for Connection {
    type RecvStream = Receiver;
    type OpenStreams = Opener;
    fn poll_accept_recv(&mut self, cx: &mut Context<'_>) -> Poll<Result<Receiver, ConnectionErrorIncoming>> {
        let connection = &self.common.connection;
        let stream = ready!(drive(&mut self.uni, cx, || { let c = connection.clone(); Box::pin(async move { c.accept_uni().await }) }));
        self.heard.cancel();
        Poll::Ready(stream.map(Receiver::control).map_err(connection_error))
    }
    fn poll_accept_bidi(&mut self, cx: &mut Context<'_>) -> Poll<Result<Bidi, ConnectionErrorIncoming>> {
        let connection = &self.common.connection;
        let streams = ready!(drive(&mut self.bi, cx, || { let c = connection.clone(); Box::pin(async move { c.accept_bi().await }) }));
        Poll::Ready(streams.map(|s| Bidi::new(s, &self.common)).map_err(connection_error))
    }
    fn opener(&self) -> Opener {
        self.opener.clone()
    }
}

impl quic::OpenStreams<Bytes> for Connection {
    type BidiStream = Bidi;
    type SendStream = Sender;
    fn poll_open_bidi(&mut self, cx: &mut Context<'_>) -> Poll<Result<Bidi, StreamErrorIncoming>> {
        self.opener.poll_open_bidi(cx)
    }
    fn poll_open_send(&mut self, cx: &mut Context<'_>) -> Poll<Result<Sender, StreamErrorIncoming>> {
        self.opener.poll_open_send(cx)
    }
    fn close(&mut self, why: Code, reason: &[u8]) {
        self.common.closing.close(&self.common.connection, why, reason);
    }
}

pub(crate) struct Opener {
    common: Common,
    bi: Option<Later<Result<(quinn::SendStream, quinn::RecvStream), ConnectionError>>>,
    uni: Option<Later<Result<quinn::SendStream, ConnectionError>>>,
}
impl Opener {
    fn new(common: Common) -> Self {
        Self { common, bi: None, uni: None }
    }
}
impl Clone for Opener {
    fn clone(&self) -> Self {
        Self::new(self.common.clone())
    }
}
impl quic::OpenStreams<Bytes> for Opener {
    type BidiStream = Bidi;
    type SendStream = Sender;
    fn poll_open_bidi(&mut self, cx: &mut Context<'_>) -> Poll<Result<Bidi, StreamErrorIncoming>> {
        let connection = &self.common.connection;
        let streams = ready!(drive(&mut self.bi, cx, || { let c = connection.clone(); Box::pin(async move { c.open_bi().await }) }));
        Poll::Ready(streams.map(|s| Bidi::new(s, &self.common)).map_err(lost))
    }
    fn poll_open_send(&mut self, cx: &mut Context<'_>) -> Poll<Result<Sender, StreamErrorIncoming>> {
        let connection = &self.common.connection;
        let stream = ready!(drive(&mut self.uni, cx, || { let c = connection.clone(); Box::pin(async move { c.open_uni().await }) }));
        Poll::Ready(stream.map(|stream| Sender { stream, writing: None, request: None }).map_err(lost))
    }
    fn close(&mut self, why: Code, reason: &[u8]) {
        self.common.closing.close(&self.common.connection, why, reason);
    }
}

// ---- streams --------------------------------------------------------------------------------------------------------

pub(crate) struct Bidi {
    send: Sender,
    recv: Receiver,
}

impl Bidi {
    fn new((send, recv): (quinn::SendStream, quinn::RecvStream), common: &Common) -> Self {
        let id = VarInt::from(send.id()).into_inner();
        common.stopped.lock().insert(id, Box::pin(send.stopped()));
        Self {
            send: Sender { stream: send, writing: None, request: Some((id, common.stopped.clone())) },
            recv: Receiver { stream: recv, kind: Kind::Request(Frames::default(), common.unread), ended: false },
        }
    }
}
impl quic::BidiStream<Bytes> for Bidi {
    type SendStream = Sender;
    type RecvStream = Receiver;
    fn split(self) -> (Sender, Receiver) {
        (self.send, self.recv)
    }
}
impl quic::SendStream<Bytes> for Bidi {
    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), StreamErrorIncoming>> {
        self.send.poll_ready(cx)
    }
    fn send_data<T: Into<WriteBuf<Bytes>>>(&mut self, data: T) -> Result<(), StreamErrorIncoming> {
        self.send.send_data(data)
    }
    fn poll_finish(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), StreamErrorIncoming>> {
        self.send.poll_finish(cx)
    }
    fn reset(&mut self, why: u64) {
        self.send.reset(why);
    }
    fn send_id(&self) -> StreamId {
        self.send.send_id()
    }
}
impl quic::RecvStream for Bidi {
    type Buf = Bytes;
    fn poll_data(&mut self, cx: &mut Context<'_>) -> Poll<Result<Option<Bytes>, StreamErrorIncoming>> {
        self.recv.poll_data(cx)
    }
    fn stop_sending(&mut self, why: u64) {
        self.recv.stop_sending(why);
    }
    fn recv_id(&self) -> StreamId {
        self.recv.recv_id()
    }
}

pub(crate) struct Sender {
    stream: quinn::SendStream,
    writing: Option<WriteBuf<Bytes>>,
    /// A request stream that was neither finished nor reset yet.
    request: Option<(u64, StoppedTable)>,
}

impl quic::SendStream<Bytes> for Sender {
    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), StreamErrorIncoming>> {
        if let Some(data) = &mut self.writing {
            while data.has_remaining() {
                let n = ready!(Pin::new(&mut self.stream).poll_write(cx, data.chunk())).map_err(write_error)?;
                data.advance(n);
            }
            self.writing = None;
        }
        Poll::Ready(Ok(()))
    }
    fn send_data<T: Into<WriteBuf<Bytes>>>(&mut self, data: T) -> Result<(), StreamErrorIncoming> {
        if self.writing.is_some() {
            return Err(internal("send_data before the previous data was written"));
        }
        self.writing = Some(data.into());
        Ok(())
    }
    fn poll_finish(&mut self, _: &mut Context<'_>) -> Poll<Result<(), StreamErrorIncoming>> {
        self.forget();
        Poll::Ready(self.stream.finish().map_err(|e| StreamErrorIncoming::Unknown(Box::new(e))))
    }
    fn reset(&mut self, why: u64) {
        self.forget();
        let _ = self.stream.reset(VarInt::from_u64(why).unwrap_or(VarInt::MAX));
    }
    fn send_id(&self) -> StreamId {
        stream_id(self.stream.id())
    }
}
impl Sender {
    fn forget(&mut self) -> bool {
        let Some((id, stopped)) = self.request.take() else { return false };
        stopped.lock().remove(&id);
        true
    }
}
impl Drop for Sender {
    fn drop(&mut self) {
        if self.forget() {
            let _ = self.stream.reset(code(Code::H3_REQUEST_CANCELLED));
        }
    }
}

enum Kind {
    Request(Frames, Code),
    /// How much more it may carry.
    Control(usize),
}

pub(crate) struct Receiver {
    stream: quinn::RecvStream,
    kind: Kind,
    ended: bool,
}

impl Receiver {
    fn control(stream: quinn::RecvStream) -> Self {
        Self { stream, kind: Kind::Control(MAX_CONTROL_BYTES), ended: false }
    }
}
impl quic::RecvStream for Receiver {
    type Buf = Bytes;
    fn poll_data(&mut self, cx: &mut Context<'_>) -> Poll<Result<Option<Bytes>, StreamErrorIncoming>> {
        // The future has no state of its own: quinn keeps the waker with the stream.
        let chunk = ready!(pin!(self.stream.read_chunk(usize::MAX, true)).poll(cx)).map_err(|e| {
            self.ended = true;
            read_error(e)
        })?;
        let Some(chunk) = chunk else {
            self.ended = true;
            return Poll::Ready(Ok(None));
        };
        let fits = match &mut self.kind {
            Kind::Request(frames, _) => frames.scan(&chunk.bytes),
            Kind::Control(left) => {
                let fits = chunk.bytes.len() <= *left;
                *left = left.saturating_sub(chunk.bytes.len());
                fits
            }
        };
        if !fits {
            self.stop_sending(Code::H3_EXCESSIVE_LOAD.value());
            return Poll::Ready(Err(match self.kind {
                Kind::Request(..) => StreamErrorIncoming::StreamTerminated { error_code: Code::H3_EXCESSIVE_LOAD.value() },
                Kind::Control(_) => internal("too much control data"),
            }));
        }
        Poll::Ready(Ok(Some(chunk.bytes)))
    }
    fn stop_sending(&mut self, why: u64) {
        self.ended = true;
        let _ = self.stream.stop(VarInt::from_u64(why).unwrap_or(VarInt::MAX));
    }
    fn recv_id(&self) -> StreamId {
        stream_id(self.stream.id())
    }
}
impl Drop for Receiver {
    fn drop(&mut self) {
        if let (Kind::Request(_, why), false) = (&self.kind, self.ended) {
            let _ = self.stream.stop(code(*why));
        }
    }
}

/// Follows the frames of a request stream. h3 collects every frame other than DATA before it looks at its size.
#[derive(Default)]
struct Frames {
    /// The bytes of the frame's type and length so far.
    head: [u8; 16],
    have: usize,
    skip: u64,
}

impl Frames {
    fn scan(&mut self, mut bytes: &[u8]) -> bool {
        while !bytes.is_empty() {
            if self.skip > 0 {
                let n = usize::try_from(self.skip).unwrap_or(usize::MAX).min(bytes.len());
                self.skip -= n as u64;
                bytes = &bytes[n..];
                continue;
            }
            self.head[self.have] = bytes[0];
            self.have += 1;
            bytes = &bytes[1..];
            let head = &self.head[..self.have];
            let Some((kind, n)) = varint(head) else { continue };
            let Some((len, _)) = varint(&head[n..]) else { continue };
            // encoded, a section is smaller than what MAX_HEADER_BYTES counts
            if kind != 0 && len > MAX_HEADER_BYTES as u64 {
                return false;
            }
            self.have = 0;
            self.skip = len;
        }
        true
    }
}
/// RFC 9000 §16: the value and how many bytes it takes.
fn varint(bytes: &[u8]) -> Option<(u64, usize)> {
    let first = *bytes.first()?;
    let len = 1 << (first >> 6);
    let value = bytes.get(1..len)?.iter().fold(u64::from(first & 63), |v, &b| v << 8 | u64::from(b));
    Some((value, len))
}

// ---- errors ---------------------------------------------------------------------------------------------------------

fn stream_id(id: quinn::StreamId) -> StreamId {
    // both are RFC 9000 stream numbers below 2^62
    StreamId::try_from(VarInt::from(id).into_inner()).expect("a QUIC stream number")
}
fn internal(what: &str) -> StreamErrorIncoming {
    StreamErrorIncoming::ConnectionErrorIncoming { connection_error: ConnectionErrorIncoming::InternalError(what.into()) }
}
fn connection_error(error: ConnectionError) -> ConnectionErrorIncoming {
    match error {
        ConnectionError::ApplicationClosed(close) => ConnectionErrorIncoming::ApplicationClose { error_code: close.error_code.into_inner() },
        ConnectionError::TimedOut => ConnectionErrorIncoming::Timeout,
        other => ConnectionErrorIncoming::Undefined(Arc::new(other)),
    }
}
fn lost(error: ConnectionError) -> StreamErrorIncoming {
    StreamErrorIncoming::ConnectionErrorIncoming { connection_error: connection_error(error) }
}
fn read_error(error: ReadError) -> StreamErrorIncoming {
    match error {
        ReadError::Reset(code) => StreamErrorIncoming::StreamTerminated { error_code: code.into_inner() },
        ReadError::ConnectionLost(error) => lost(error),
        other => StreamErrorIncoming::Unknown(Box::new(other)),
    }
}
fn write_error(error: WriteError) -> StreamErrorIncoming {
    match error {
        WriteError::Stopped(code) => StreamErrorIncoming::StreamTerminated { error_code: code.into_inner() },
        WriteError::ConnectionLost(error) => lost(error),
        other => StreamErrorIncoming::Unknown(Box::new(other)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn oversized_header_frames_are_noticed_at_their_first_bytes_however_they_are_cut() {
        // HEADERS (3 bytes), DATA of 2^30 bytes, HEADERS of 2^20 bytes
        let start = [0x01, 0x03, 9, 9, 9, 0x00, 0xc0, 0, 0, 0, 0x40, 0, 0, 0];
        for cut in 1..start.len() {
            let mut frames = Frames::default();
            assert!(frames.scan(&start[..cut]) && frames.scan(&start[cut..]));
            assert_eq!(frames.skip, 1 << 30);
            frames.skip = 0;
            assert!(!frames.scan(&[0x01, 0x80, 0x10, 0, 0]));
        }
    }
}
