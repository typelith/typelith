//! Body streams between TS and the protocols. Each direction holds at most a window of unread bytes:
//! - outgoing: [`Upload`] (a TS WritableStream) → a queue of one chunk → the exchange's task, which waits for the peer's
//!   flow control;
//! - incoming: the protocol's receive window → [`BodyReader`] (a TS ReadableStream). The window reopens as TS reads.
use crate::fault::{Fault, Latch, CANCELLED, PROTOCOL, TOO_LARGE};
use bytes::Bytes;
use parking_lot::Mutex;
use std::{future::poll_fn, io, pin::Pin, sync::{Arc, Weak}, task::{ready, Context, Poll, Waker}, time::Duration};
use tokio::{io::{AsyncRead, AsyncWrite, ReadBuf}, sync::mpsc, time::timeout};
use tokio_util::sync::{CancellationToken, PollSender};

/// The largest piece of an outgoing body copied at a time.
const PIECE: usize = 65536;
/// Bodies up to this size that have arrived with their head are handed over with it.
pub const WHOLE: usize = 65536;

pub enum Part {
    Data(Bytes),
    End,
}

/// An outgoing body as the exchange's task takes it.
pub enum Outbound {
    Empty,
    Whole(Bytes),
    /// The channel closing without [`Part::End`] means the body failed: the exchange is reset.
    Stream(mpsc::Receiver<Part>),
}

impl Outbound {
    pub fn stream(ended: Latch) -> (Upload, Self) {
        let (tx, rx) = mpsc::channel(1);
        (Upload { queue: PollSender::new(tx), ended }, Self::Stream(rx))
    }
}

pub struct Upload {
    queue: PollSender<Part>,
    /// Why the exchange ended, for writes after it did.
    ended: Latch,
}

impl Upload {
    fn gone(&self) -> io::Error {
        self.ended.fault().unwrap_or_else(|| Fault::new(crate::fault::RESET, "the peer does not take the rest of this body")).into()
    }
}

impl AsyncWrite for Upload {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
        if data.is_empty() {
            return Poll::Ready(Ok(0));
        }
        if ready!(self.queue.poll_reserve(cx)).is_err() {
            return Poll::Ready(Err(self.gone()));
        }
        let n = data.len().min(PIECE);
        if self.queue.send_item(Part::Data(Bytes::copy_from_slice(&data[..n]))).is_err() {
            return Poll::Ready(Err(self.gone()));
        }
        Poll::Ready(Ok(n))
    }
    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        if self.queue.is_closed() {
            return Poll::Ready(Ok(()));
        }
        // The peer may have answered without wanting the rest: ending the body is then no failure.
        if ready!(self.queue.poll_reserve(cx)).is_ok() {
            let _ = self.queue.send_item(Part::End);
        }
        self.queue.close();
        Poll::Ready(Ok(()))
    }
}

/// The protocol's side of an incoming body.
pub trait Source: Send {
    /// The next piece; `None` at the end.
    fn poll_data(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Bytes, Fault>>>;
    /// `n` bytes were read: the peer may send as many more.
    fn consumed(&mut self, n: usize);
}

struct State {
    source: Option<Box<dyn Source>>,
    ready: Bytes,
    seen: u64,
    length: Option<u64>,
    limit: u64,
    error: Option<lith::Error>,
    reading: Option<Waker>,
    touched: bool,
}

impl State {
    /// Makes `ready` non-empty; `false` at the end of the body.
    fn poll_fill(&mut self, cx: &mut Context<'_>, gathered: usize) -> Poll<Result<bool, lith::Error>> {
        loop {
            if !self.ready.is_empty() {
                return Poll::Ready(Ok(true));
            }
            if let Some(error) = self.error.take() {
                self.source = None;
                return Poll::Ready(Err(error));
            }
            let Some(source) = &mut self.source else { return Poll::Ready(Ok(false)) };
            let Poll::Ready(next) = source.poll_data(cx) else {
                self.reading = Some(cx.waker().clone());
                return Poll::Pending;
            };
            let fault = match next {
                Some(Ok(data)) => {
                    self.seen += data.len() as u64;
                    self.ready = data;
                    if self.length.is_some_and(|l| self.seen > l) {
                        Fault::new(PROTOCOL, "the body is longer than its content-length")
                    } else if self.seen > self.limit {
                        Fault::new(TOO_LARGE, format!("the body is larger than {} bytes", self.limit))
                    } else {
                        continue;
                    }
                }
                Some(Err(fault)) => fault,
                None if self.length.is_some_and(|l| self.seen < l) => Fault::new(PROTOCOL, "the body is shorter than its content-length"),
                None => {
                    // Until EOF the gathered prefix may still go back to the reader, which credits it in take().
                    if gathered != 0 {
                        source.consumed(gathered);
                    }
                    self.source = None;
                    return Poll::Ready(Ok(false));
                }
            };
            self.ready = Bytes::new();
            self.source = None;
            return Poll::Ready(Err(fault.into()));
        }
    }
    /// Moves what comes into `parts`, up to WHOLE bytes; `true` at the end of the body.
    fn poll_gather(&mut self, cx: &mut Context<'_>, parts: &mut Vec<Bytes>) -> Poll<bool> {
        let mut size: usize = parts.iter().map(Bytes::len).sum();
        loop {
            match ready!(self.poll_fill(cx, size)) {
                Ok(true) if size + self.ready.len() <= WHOLE => {
                    size += self.ready.len();
                    parts.push(std::mem::take(&mut self.ready));
                }
                Ok(more) => return Poll::Ready(!more),
                Err(error) => {
                    self.error = Some(error);
                    return Poll::Ready(false);
                }
            }
        }
    }
    fn take(&mut self, max: usize) -> Bytes {
        let piece = self.ready.split_to(self.ready.len().min(max));
        if let Some(source) = &mut self.source {
            source.consumed(piece.len());
        }
        piece
    }
}

/// An incoming body; clones are the same body.
#[derive(Clone)]
pub struct Incoming(Arc<Mutex<State>>);

/// A request reader may outlive its response. Keep a way to detach its source without keeping the reader alive.
#[derive(Default)]
pub struct RequestBodies {
    live: Vec<Weak<Mutex<State>>>,
    closed: Option<Fault>,
}

impl RequestBodies {
    pub fn track(&mut self, body: &Incoming) {
        if let Some(fault) = &self.closed {
            // The connection ended while this request was settling.
            body.fail(fault.clone().into());
            return;
        }
        if self.live.len() == self.live.capacity() {
            self.live.retain(|body| body.strong_count() > 0);
        }
        self.live.push(Arc::downgrade(&body.0));
    }

    pub fn close(&mut self, fault: Fault) {
        for state in self.live.drain(..).filter_map(|body| body.upgrade()) {
            Incoming(state).fail(fault.clone().into());
        }
        self.closed = Some(fault);
    }
}

/// An incoming body as it is when its head is handed over.
pub enum Body {
    Empty,
    Whole(Bytes),
    Stream(Incoming),
}

impl Incoming {
    pub fn new(source: Box<dyn Source>, length: Option<u64>, limit: u64) -> Self {
        Self(Arc::new(Mutex::new(State { source: Some(source), ready: Bytes::new(), seen: 0, length, limit, error: None, reading: None, touched: false })))
    }

    /// Collects a small body that is already here, or, when its end is `expected`, arrives within `patience`. Any other
    /// stays a stream.
    pub async fn settled(self, expected: bool, patience: Duration) -> Body {
        let small = { let state = self.0.lock(); state.length.map_or(expected, |l| l <= WHOLE as u64) };
        let mut parts: Vec<Bytes> = Vec::new();
        let ended = if small && !patience.is_zero() {
            timeout(patience, poll_fn(|cx| self.0.lock().poll_gather(cx, &mut parts))).await == Ok(true)
        } else {
            self.0.lock().poll_gather(&mut Context::from_waker(Waker::noop()), &mut parts) == Poll::Ready(true)
        };
        if ended {
            return match parts.len() {
                0 => Body::Empty,
                1 => Body::Whole(parts.swap_remove(0)),
                _ => Body::Whole(parts.concat().into()),
            };
        }
        // back in front of whatever stopped the collecting
        let mut state = self.0.lock();
        if !parts.is_empty() {
            parts.push(std::mem::take(&mut state.ready));
            state.ready = parts.concat().into();
        }
        state.reading = None;
        drop(state);
        Body::Stream(self)
    }

    /// Reads from now on fail with `error`; the peer is told to stop sending.
    pub fn fail(&self, error: lith::Error) {
        let mut state = self.0.lock();
        if state.source.take().is_some() {
            state.ready = Bytes::new();
            state.error = Some(error);
        }
        if let Some(waker) = state.reading.take() {
            waker.wake();
        }
    }
    /// The response is complete: a request body nobody started to read is not wanted.
    pub fn end_if_untouched(&self) {
        if !self.0.lock().touched {
            self.fail(Fault::new(CANCELLED, "the response was complete before the request body was read").into());
        }
    }
    pub fn reader(self, watch: Option<Watch>) -> BodyReader {
        BodyReader { body: self, watch, done: false }
    }
}

/// How the exchange learns what TS did with a response body.
pub struct Watch {
    /// Cancelled when TS drops the stream before its end, or the body fails.
    pub cancelled: CancellationToken,
    /// Ends when nothing more will be read.
    pub received: Latch,
}

pub struct BodyReader {
    body: Incoming,
    watch: Option<Watch>,
    done: bool,
}

impl BodyReader {
    fn finish(&mut self, cancel: bool) {
        self.done = true;
        if let Some(watch) = self.watch.take() {
            if cancel {
                watch.cancelled.cancel();
            }
            watch.received.end(None);
        }
    }
}

impl AsyncRead for BodyReader {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let body = self.body.clone();
        let mut state = body.0.lock();
        state.touched = true;
        let before = buf.filled().len();
        // everything that is here already, up to the buffer: fewer crossings into TS
        while buf.remaining() > 0 {
            match state.poll_fill(cx, 0) {
                Poll::Ready(Ok(true)) => buf.put_slice(&state.take(buf.remaining())),
                Poll::Ready(Ok(false)) => {
                    self.finish(false);
                    break;
                }
                Poll::Ready(Err(error)) => {
                    if buf.filled().len() > before {
                        state.error = Some(error);
                        break;
                    }
                    self.finish(true);
                    return Poll::Ready(Err(lith::io::io_error(error)));
                }
                Poll::Pending if buf.filled().len() > before => break,
                Poll::Pending => return Poll::Pending,
            }
        }
        Poll::Ready(Ok(()))
    }
}

impl Drop for BodyReader {
    fn drop(&mut self) {
        let mut state = self.body.0.lock();
        let unfinished = !self.done && (state.source.is_some() || state.error.is_some());
        state.source = None;
        state.ready = Bytes::new();
        drop(state);
        self.finish(unfinished);
    }
}
