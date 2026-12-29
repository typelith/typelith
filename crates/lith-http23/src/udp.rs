//! A [`Datagrams`] carrier as the socket quinn sends and receives through. Sockets of the OS use quinn's own, which
//! batches system calls. [`Listening`] lasts through a shortage,
//! [`Held`] tells when quinn has let go of either.
use crate::{carrier::Datagrams, fault::Fault, patience::Patience};
use parking_lot::Mutex;
use quinn::{udp::{RecvMeta, Transmit}, AsyncUdpSocket, UdpPoller};
use std::{fmt, io, net::SocketAddr, pin::Pin, sync::Arc, task::{ready, Context, Poll}};
use tokio_util::sync::{CancellationToken, DropGuard};

#[derive(Debug)]
pub(crate) struct Socket(pub Arc<dyn Datagrams>);

impl AsyncUdpSocket for Socket {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> {
        Box::pin(Poller(self.0.clone()))
    }
    fn try_send(&self, transmit: &Transmit<'_>) -> io::Result<()> {
        self.0.try_send(transmit.destination, transmit.contents)
    }
    fn poll_recv(&self, cx: &mut Context<'_>, buffers: &mut [io::IoSliceMut<'_>], meta: &mut [RecvMeta]) -> Poll<io::Result<usize>> {
        let (Some(buffer), Some(meta)) = (buffers.first_mut(), meta.first_mut()) else { return Poll::Ready(Ok(0)) };
        let (len, addr) = ready!(self.0.poll_recv(cx, buffer))?;
        let len = len.min(buffer.len());
        *meta = RecvMeta { addr, len, stride: len, ecn: None, dst_ip: None };
        Poll::Ready(Ok(1))
    }
    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.0.local_addr()
    }
    fn may_fragment(&self) -> bool {
        false
    }
}

/// A socket whose last owner is known to be gone: the endpoint, its driver and its connections let go of it at their own
/// time, and the port is taken until the last of them has.
#[derive(Debug)]
pub(crate) struct Held {
    // before the guard: fields are dropped in order
    socket: Arc<dyn AsyncUdpSocket>,
    guard: Arc<DropGuard>,
}

impl Held {
    /// The token is cancelled once the socket is closed.
    pub fn new(socket: Arc<dyn AsyncUdpSocket>) -> (Arc<Self>, CancellationToken) {
        let released = CancellationToken::new();
        (Arc::new(Self { socket, guard: Arc::new(released.clone().drop_guard()) }), released)
    }
}

impl AsyncUdpSocket for Held {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> {
        Box::pin(HeldPoller { poller: self.socket.clone().create_io_poller(), _guard: self.guard.clone() })
    }
    fn try_send(&self, transmit: &Transmit<'_>) -> io::Result<()> {
        self.socket.try_send(transmit)
    }
    fn poll_recv(&self, cx: &mut Context<'_>, buffers: &mut [io::IoSliceMut<'_>], meta: &mut [RecvMeta]) -> Poll<io::Result<usize>> {
        self.socket.poll_recv(cx, buffers, meta)
    }
    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }
    fn max_transmit_segments(&self) -> usize {
        self.socket.max_transmit_segments()
    }
    fn max_receive_segments(&self) -> usize {
        self.socket.max_receive_segments()
    }
    fn may_fragment(&self) -> bool {
        self.socket.may_fragment()
    }
}

/// Pollers own the socket too.
#[derive(Debug)]
struct HeldPoller {
    poller: Pin<Box<dyn UdpPoller>>,
    _guard: Arc<DropGuard>,
}
impl UdpPoller for HeldPoller {
    fn poll_writable(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.poller.as_mut().poll_writable(cx)
    }
}

/// A server's socket. quinn gives up a socket at its first error and does not tell which it was.
pub(crate) struct Listening {
    socket: Arc<dyn AsyncUdpSocket>,
    patience: Mutex<Patience>,
    failure: Arc<Mutex<Option<Fault>>>,
}
impl Listening {
    /// Also where the error is that ended the socket.
    pub fn new(socket: Arc<dyn AsyncUdpSocket>) -> io::Result<(Arc<Self>, Arc<Mutex<Option<Fault>>>)> {
        let (patience, failure) = (Mutex::new(Patience::new(socket.local_addr()?.to_string())), Arc::default());
        Ok((Arc::new(Self { socket, patience, failure: Arc::clone(&failure) }), failure))
    }
}
impl fmt::Debug for Listening {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.socket.fmt(f)
    }
}
impl AsyncUdpSocket for Listening {
    fn create_io_poller(self: Arc<Self>) -> Pin<Box<dyn UdpPoller>> {
        self.socket.clone().create_io_poller()
    }
    fn try_send(&self, transmit: &Transmit<'_>) -> io::Result<()> {
        self.socket.try_send(transmit)
    }
    fn poll_recv(&self, cx: &mut Context<'_>, buffers: &mut [io::IoSliceMut<'_>], meta: &mut [RecvMeta]) -> Poll<io::Result<usize>> {
        let mut patience = self.patience.lock();
        let received = ready!(patience.poll(cx, |cx| self.socket.poll_recv(cx, buffers, meta)));
        if let Err(error) = &received {
            *self.failure.lock() = Some(Fault::os(error, &format!("listen on {}", patience.address())));
        }
        Poll::Ready(received)
    }
    fn local_addr(&self) -> io::Result<SocketAddr> {
        self.socket.local_addr()
    }
    fn max_transmit_segments(&self) -> usize {
        self.socket.max_transmit_segments()
    }
    fn max_receive_segments(&self) -> usize {
        self.socket.max_receive_segments()
    }
    fn may_fragment(&self) -> bool {
        self.socket.may_fragment()
    }
}

#[derive(Debug)]
struct Poller(Arc<dyn Datagrams>);
impl UdpPoller for Poller {
    fn poll_writable(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.0.poll_writable(cx)
    }
}
