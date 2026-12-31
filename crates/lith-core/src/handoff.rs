//! Stable `stabby` bridges and endpoint handoffs across native archives.
//!
//! Two static archives linked into one Typelith executable may be built by different `rustc` releases or bring separate
//! copies of third-party crates, so no ordinary Rust `dyn Trait`, `Future` or `tokio::runtime::Handle` crosses between them.
//! Everything here crosses through `stabby` ABI-stable layouts and trait vtables stored in the runtime's
//! `lithrt_bridge_*` (process-wide singletons: Tokio executor/timers/reactor, `ring` crypto provider, built-in trust roots)
//! and `lithrt_handoff_*` (one-shot byte stream, reader, writer, listener and datagram endpoints).

use std::{
    io,
    net::SocketAddr,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

pub mod bridge;
pub mod stable;

/// A reliable, ordered bidirectional byte stream. Dropping closes both directions; `poll_shutdown` finishes writes.
pub trait Duplex: AsyncRead + AsyncWrite + Send + Unpin + 'static {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin + 'static> Duplex for T {}
pub type ByteStream = Box<dyn Duplex>;
pub type ByteRead = Box<dyn AsyncRead + Send + Unpin + 'static>;
pub type ByteWrite = Box<dyn AsyncWrite + Send + Unpin + 'static>;

/// A source of bidirectional byte streams, each with the verified peer identity of who opened it.
pub trait Accept: Send + 'static {
    fn poll_accept(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<(ByteStream, Peer)>>;
    fn address(&self) -> String {
        String::new()
    }
}

/// An unreliable datagram socket shared across tasks without blocking.
pub trait Datagrams: Send + Sync + std::fmt::Debug + 'static {
    fn try_send(&self, to: SocketAddr, packet: &[u8]) -> io::Result<()>;
    fn poll_writable(&self, cx: &mut Context<'_>) -> Poll<io::Result<()>>;
    fn poll_recv(&self, cx: &mut Context<'_>, buffer: &mut [u8]) -> Poll<io::Result<(usize, SocketAddr)>>;
    fn local_addr(&self) -> io::Result<SocketAddr>;
}

/// Verified peer identity reported by the OS or transport carrier.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Peer {
    /// A Unix domain socket peer (`uid`, optional `pid`, monotonic accept timestamp in ns).
    Unix { uid: u32, pid: Option<i32>, accepted: u128 },
    /// A Windows named pipe peer (the user SID string of the peer process).
    Pipe { sid: String },
    /// A datagram or network socket peer address, with optional 32-byte authenticated key digest.
    Udp { address: SocketAddr, key: Option<[u8; 32]> },
    Stdio,
    /// A byte stream from another native module or bridged from WHATWG streams.
    Stream { label: String },
}

/// One-shot handoff ticket stored in `lithrt_handoff_*`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Handoff(u32);

impl Handoff {
    pub fn from_raw(id: u32) -> Self {
        Self(id)
    }
    pub fn id(self) -> u32 {
        self.0
    }
    /// Drops the endpoint if nobody has taken it yet.
    pub fn revoke(self) {
        if self.0 == 0 {
            return;
        }
        let _ = take_stream(self.0)
            .map(drop)
            .or_else(|| take_read(self.0).map(drop))
            .or_else(|| take_write(self.0).map(drop))
            .or_else(|| take_listener(self.0).map(drop))
            .or_else(|| take_datagrams(self.0).map(drop));
    }
}

pub fn stream(io: impl Duplex, peer: Peer) -> Handoff {
    Handoff(stable::put::<stable::Stream>(stable::stream(Box::new(io), peer)))
}
pub fn put_read(reader: impl AsyncRead + Send + Unpin + 'static) -> u32 {
    stable::put::<stable::ReadStream>(stable::read_stream(Box::new(reader)))
}
pub fn put_write(writer: impl AsyncWrite + Send + Unpin + 'static) -> u32 {
    stable::put::<stable::WriteStream>(stable::write_stream(Box::new(writer)))
}
pub fn listener(accept: impl Accept) -> Handoff {
    Handoff(stable::put::<stable::Listener>(stable::listener(Box::new(accept))))
}
pub fn datagrams(socket: Arc<dyn Datagrams>) -> Handoff {
    Handoff(stable::put::<stable::Socket>(stable::datagrams(socket)))
}

pub fn take_stream(id: u32) -> Option<(ByteStream, Peer)> {
    if id == 0 {
        return None;
    }
    stable::take::<stable::Stream>(id).map(stable::open_stream)
}
pub fn take_read(id: u32) -> Option<ByteRead> {
    if id == 0 {
        return None;
    }
    stable::take::<stable::ReadStream>(id).map(stable::open_read)
}
pub fn take_write(id: u32) -> Option<ByteWrite> {
    if id == 0 {
        return None;
    }
    stable::take::<stable::WriteStream>(id).map(stable::open_write)
}
pub fn take_listener(id: u32) -> Option<Box<dyn Accept>> {
    if id == 0 {
        return None;
    }
    stable::take::<stable::Listener>(id).map(stable::open_listener)
}
pub fn take_datagrams(id: u32) -> Option<Arc<dyn Datagrams>> {
    if id == 0 {
        return None;
    }
    stable::take::<stable::Socket>(id).map(stable::open_datagrams)
}

/// Combines an independent `ByteRead` and `ByteWrite` (for example, extracted via stream operation `5` from a
/// `ReadableWritablePair`) into a single `ByteStream` without any JS round-trip.
pub fn join_stream(read: ByteRead, write: ByteWrite) -> ByteStream {
    struct Joined {
        read: ByteRead,
        write: ByteWrite,
    }
    impl AsyncRead for Joined {
        fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
            Pin::new(&mut self.read).poll_read(cx, buf)
        }
    }
    impl AsyncWrite for Joined {
        fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
            Pin::new(&mut self.write).poll_write(cx, buf)
        }
        fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
            Pin::new(&mut self.write).poll_flush(cx)
        }
        fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
            Pin::new(&mut self.write).poll_shutdown(cx)
        }
    }
    Box::new(Joined { read, write })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::poll_fn;
    use std::sync::Mutex;

    struct VecSink(Arc<Mutex<Vec<u8>>>);
    impl AsyncWrite for VecSink {
        fn poll_write(self: Pin<&mut Self>, _: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Poll::Ready(Ok(buf.len()))
        }
        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Ready(Ok(()))
        }
        fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Ready(Ok(()))
        }
    }

    #[test]
    fn stabby_read_and_write_streams_rejoin_and_preserve_peers() {
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let written = Arc::new(Mutex::new(Vec::new()));
        let sink = written.clone();
        rt.block_on(async move {
            let read = stable::open_read(stable::read_stream(Box::new(std::io::Cursor::new(b"pong".to_vec()))));
            let write = stable::open_write(stable::write_stream(Box::new(VecSink(sink))));
            let mut joined = join_stream(read, write);
            let n = poll_fn(|cx| Pin::new(&mut joined).poll_write(cx, b"ping")).await.unwrap();
            assert_eq!(n, 4);
            poll_fn(|cx| Pin::new(&mut joined).poll_shutdown(cx)).await.unwrap();
            let mut buf = [0u8; 8];
            let mut rbuf = ReadBuf::new(&mut buf);
            poll_fn(|cx| Pin::new(&mut joined).poll_read(cx, &mut rbuf)).await.unwrap();
            assert_eq!(rbuf.filled(), b"pong");
        });
        assert_eq!(&*written.lock().unwrap(), b"ping");

        for peer in [
            Peer::Unix { uid: 1, pid: Some(2), accepted: u128::MAX - 1 },
            Peer::Unix { uid: 1, pid: None, accepted: 3 },
            Peer::Pipe { sid: "S-1-5-21".into() },
            Peer::Stdio,
            Peer::Udp { address: "127.0.0.1:53".parse().unwrap(), key: Some([9; 32]) },
            Peer::Stream { label: "custom".into() },
        ] {
            let (_, got) = stable::open_stream(stable::stream(Box::new(std::io::Cursor::new(Vec::<u8>::new())), peer.clone()));
            assert_eq!(got, peer);
        }
    }
}
