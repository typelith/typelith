//! HTTP/1.1 responses retire in FIFO request order once the socket flushes.
//! HTTP/2 responses multiplex out of order, retiring any exchange whose final
//! body frame Hyper has consumed once the transport flushes.
use super::*;
use std::io;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use tokio::sync::Notify;

#[derive(Default, Clone)]
pub(super) struct Exchanges {
    pending: Arc<Mutex<VecDeque<Closed>>>,
    progress: Arc<Notify>,
    /// The socket takes no more: the client is not reading.
    unread: Arc<AtomicBool>,
    /// A request body read is waiting for the client's bytes.
    unsent: Arc<AtomicBool>,
    /// True on multiplexed HTTP/2 connections where streams finish out of order.
    unordered: Arc<AtomicBool>,
}

impl Exchanges {
    pub fn set_unordered(&self) {
        self.unordered.store(true, SeqCst);
    }
    pub fn begin(&self) -> Closed {
        let closed = Closed::default();
        self.pending.lock().push_back(closed.clone());
        self.progress();
        closed
    }
    /// One stream of a multiplexed connection is over without its response; the connection goes on. (On HTTP/1.1 the
    /// connection ends with it, and [`Self::finish`] says why.)
    pub fn reset(&self, closed: &Closed) {
        if !self.unordered.load(SeqCst) {
            return;
        }
        self.pending.lock().retain(|x| !Arc::ptr_eq(&x.0, &closed.0));
        closed.end(Some(peer_closed("write", "the client reset the stream")));
        self.progress();
    }
    fn flushed(&self) {
        let mut queue = self.pending.lock();
        if self.unordered.load(SeqCst) {
            let mut progressed = false;
            queue.retain(|x| {
                if x.0.framed.is_cancelled() {
                    x.end(None);
                    progressed = true;
                    false
                } else {
                    true
                }
            });
            if progressed {
                self.progress();
            }
        } else {
            while queue.front().is_some_and(|x| x.0.framed.is_cancelled()) {
                queue.pop_front().unwrap().end(None);
                self.progress();
            }
        }
    }
    pub fn finish(&self, error: Option<NetError>) {
        for x in self.pending.lock().drain(..) {
            x.end(error.clone().or_else(|| (!x.0.framed.is_cancelled()).then(|| peer_closed("read", "incomplete response"))));
        }
    }
    pub fn progress(&self) { self.progress.notify_one(); }
    pub fn unread(&self, waiting: bool) {
        if self.unread.swap(waiting, SeqCst) != waiting { self.progress(); }
    }
    pub fn unsent(&self, waiting: bool) {
        if self.unsent.swap(waiting, SeqCst) != waiting { self.progress(); }
    }
    /// Ends with the failure of an exchange (a request body that cannot be read), or after `timeout` without progress
    /// while it is the client's turn. A request in the application's hands (its handler, the next chunk of its response)
    /// is not idle; the client leaving then is seen by the connection itself.
    pub async fn idle(&self, timeout: Duration) -> NetError {
        let clients_turn = || self.pending.lock().is_empty() || self.unread.load(SeqCst) || self.unsent.load(SeqCst);
        loop {
            // the failure of one HTTP/2 stream is not that of its connection
            let ordered = !self.unordered.load(SeqCst);
            if let Some(e) = self.pending.lock().iter().find_map(Closed::error).filter(|_| ordered) {
                return e;
            }
            if !clients_turn() {
                self.progress.notified().await;
            } else if tokio::time::timeout(timeout, self.progress.notified()).await.is_err() && clients_turn() {
                return error("ETIMEDOUT", "read", "request idle timeout");
            }
        }
    }
    pub fn transport<T>(&self, io: T) -> Transport<T> {
        Transport { io, exchanges: self.clone() }
    }
}

pub(super) struct Transport<T> {
    io: T,
    exchanges: Exchanges,
}
impl<T: AsyncRead + Unpin> AsyncRead for Transport<T> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        std::task::ready!(Pin::new(&mut self.io).poll_read(cx, buf))?;
        if buf.filled().len() > before { self.exchanges.progress(); }
        Poll::Ready(Ok(()))
    }
}
impl<T: AsyncWrite + Unpin> AsyncWrite for Transport<T> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        let poll = Pin::new(&mut self.io).poll_write(cx, buf);
        self.wrote(poll)
    }
    fn is_write_vectored(&self) -> bool { self.io.is_write_vectored() }
    fn poll_write_vectored(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[io::IoSlice<'_>]) -> Poll<io::Result<usize>> {
        let poll = Pin::new(&mut self.io).poll_write_vectored(cx, buf);
        self.wrote(poll)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let poll = Pin::new(&mut self.io).poll_flush(cx);
        self.exchanges.unread(poll.is_pending());
        std::task::ready!(poll)?;
        self.exchanges.flushed();
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}
impl<T> Transport<T> {
    fn wrote(&self, poll: Poll<io::Result<usize>>) -> Poll<io::Result<usize>> {
        self.exchanges.unread(poll.is_pending());
        if matches!(poll, Poll::Ready(Ok(1..))) { self.exchanges.progress(); }
        poll
    }
}
