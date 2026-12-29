//! What HTTP runs over. Other crates implement a byte stream or datagram socket and hand
//! an endpoint to `@typelith/http23` with [`crate::handoff`]; bytes and packets then never pass through TS.
use std::{io, net::SocketAddr, task::{Context, Poll}};
use tokio::io::{AsyncRead, AsyncWrite};

/// A reliable, ordered byte stream in both directions: HTTP/2 runs over it, without TLS. Dropping it closes both
/// directions; `poll_shutdown` ends the outgoing one and is called once everything was written.
pub trait Duplex: AsyncRead + AsyncWrite + Send + Unpin + 'static {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin + 'static> Duplex for T {}
pub type ByteStream = Box<dyn Duplex>;

/// A source of byte streams, each with the identity of who opened it.
pub trait Accept: Send + 'static {
    /// The next stream. A failure of one incoming stream must not be reported here. After an error for want of
    /// descriptors or memory this is called again a little later; any other ends the listener.
    fn poll_accept(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<(ByteStream, Peer)>>;
    /// What the TS listener shows as its address.
    fn address(&self) -> String {
        String::new()
    }
}

/// An unreliable datagram socket: QUIC (HTTP/3) runs over it. Loss, reordering and duplication are fine.
///
/// All methods are called from several tasks at once, on the shared tokio runtime, and must not block.
pub trait Datagrams: Send + Sync + std::fmt::Debug + 'static {
    /// Queues one packet for `to`. `WouldBlock`: there is no room, `poll_writable` will tell. Packets that can never be
    /// sent (too large, no route) are dropped with `Ok`; an error ends every connection on this socket.
    fn try_send(&self, to: SocketAddr, packet: &[u8]) -> io::Result<()>;
    /// Ready when `try_send` is worth another attempt. Unlike most poll functions this one is called by several tasks:
    /// each waker registered since the last time there was room must be woken.
    fn poll_writable(&self, cx: &mut Context<'_>) -> Poll<io::Result<()>>;
    /// Receives one packet into `buffer` (at least 1500 bytes; a longer packet is dropped or cut). Called by one task.
    fn poll_recv(&self, cx: &mut Context<'_>, buffer: &mut [u8]) -> Poll<io::Result<(usize, SocketAddr)>>;
    fn local_addr(&self) -> io::Result<SocketAddr>;
}

/// Who is at the other end, as the operating system or the carrier knows it (never what the peer claims).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Peer {
    /// A Unix socket. `pid` is that of the process that connected or listened, where the OS tells.
    /// `accepted` is the local accept time (connect time on the client) in monotonic `hrtime()` nanoseconds.
    Unix { uid: u32, pid: Option<i32>, accepted: u128 },
    /// A Windows named pipe: the SID of the user of the process at the other end.
    Pipe { sid: String },
    /// QUIC. `key`: the SHA-256 of the public key the peer proved to have; a client may have shown none.
    Udp { address: SocketAddr, key: Option<[u8; 32]> },
    Stdio,
    /// A byte stream from another crate, or built from TS streams; the label is its maker's.
    Stream { label: String },
}
