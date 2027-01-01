//! HTTP/1.1 and HTTP/2 server. Exchange completion follows transport flush.
//! `Requests::drain_token` stops admission and waits for active transports.
mod flush;
#[cfg(target_os = "linux")]
mod sendfile;

use std::collections::VecDeque;
use std::convert::Infallible;
use std::future::Future;
use std::net::{IpAddr, SocketAddr};
use std::pin::Pin;
use std::sync::{atomic::{AtomicBool, Ordering::SeqCst}, Arc};
use std::task::{Context, Poll};
use std::time::Duration;
use parking_lot::Mutex;

use bytes::{Buf as _, Bytes};
use hyper::body::{Body, Frame, Incoming};
use hyper::{Request, Response};
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite, ReadBuf};
use tokio::sync::{mpsc, oneshot, OwnedSemaphorePermit, Semaphore};
use tokio::task::JoinSet;
use tokio_rustls::TlsAcceptor;
use tokio_util::sync::PollSender;
pub use tokio_util::sync::CancellationToken;

pub mod websocket;
use crate::http_common::{take_ready, tls_provider, AbortOnDrop, Io};
use crate::net::{ByteStream, Handshakes, NetError, Peer, SocketListenerHandle, SocketOpenMeta};

pub const MAX_CONNECTIONS: u32 = 4096;
pub use crate::http_common::{INLINE, MAX_HEADERS, MAX_HEADER_BYTES, TIMEOUT as REQUEST_TIMEOUT};
use crate::http_common::MAX_SENT_HEADERS;
/// The body limit when none is given.
pub const DEFAULT_BODY: u64 = 1 << 20;
/// The largest body limit (bodies stream, so the limit does not size any buffer).
pub const MAX_BODY: u64 = (1 << 53) - 1;
const H2_PREFACE: &[u8; 24] = b"PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n";
/// Requests of one HTTP/2 connection that may be with the application at a time.
pub(crate) const H2_HANDLERS: usize = 200;

fn error(code: &'static str, syscall: &'static str, detail: impl Into<String>) -> NetError {
    NetError::new(code, syscall, "", detail)
}
/// The peer went away (an incomplete request, a reset or broken pipe): `ECONNRESET`, apart from other IO errors.
fn peer_closed(syscall: &'static str, detail: &str) -> NetError {
    #[cfg(unix)]
    let errno = nix::errno::Errno::ECONNRESET as i32;
    #[cfg(windows)]
    let errno = 10054; // WSAECONNRESET
    NetError { errno, ..error("ECONNRESET", syscall, detail) }
}
fn connection_error(e: &hyper::Error) -> NetError {
    use std::io::ErrorKind::*;
    if crate::http_common::io_cause(e).is_some_and(|io| matches!(io.kind(),
        ConnectionReset | BrokenPipe | UnexpectedEof | ConnectionAborted)) {
        return peer_closed("read", &e.to_string());
    }
    if e.is_incomplete_message() {
        peer_closed("read", &e.to_string())
    } else {
        error("E_IO", "read", e.to_string())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum ServerProtocol {
    #[default]
    Auto,
    Http1,
    Http2,
}

impl ServerProtocol {
    pub fn parse(value: &str) -> Result<Self, NetError> {
        match value.trim().to_ascii_lowercase().as_str() {
            "" | "auto" => Ok(Self::Auto),
            "h1" | "http/1.1" => Ok(Self::Http1),
            "h2" => Ok(Self::Http2),
            other => Err(error("E_INVALID_ARGUMENT", "listen", format!("unsupported HTTP protocol: {other}"))),
        }
    }

    fn alpn(self) -> Vec<Vec<u8>> {
        match self {
            Self::Auto => vec![b"h2".to_vec(), b"http/1.1".to_vec()],
            Self::Http1 => vec![b"http/1.1".to_vec()],
            Self::Http2 => vec![b"h2".to_vec()],
        }
    }
}

#[derive(Clone, Default)]
pub struct ConnectionMeta {
    pub remote_addr: String,
    pub remote_port: u16,
    pub peer: Option<Peer>,
    pub negotiated_h2: Option<bool>,
}

#[derive(Clone, Debug)]
pub struct Config {
    pub address: SocketAddr,
    pub connections: usize,
    /// The largest request body in bytes.
    pub body: u64,
    pub timeout: Duration,
    pub protocol: ServerProtocol,
    tls: Option<Arc<Mutex<Arc<rustls::ServerConfig>>>>,
}
/// A numeric IP (no host names), a port, and limits within the maxima (0: the default).
pub fn config(ip: &str, port: u16, connections: u32, body: u64) -> Result<Config, NetError> {
    let ip: IpAddr = ip.parse().map_err(|_| error("E_INVALID_ADDRESS", "listen", "numeric IP required"))?;
    if connections > MAX_CONNECTIONS || body > MAX_BODY {
        return Err(error("E_INVALID_ARGUMENT", "listen", "requested limit exceeds host hard limit"));
    }
    Ok(Config {
        address: SocketAddr::new(ip, port),
        connections: if connections == 0 { 256 } else { connections } as usize,
        body: if body == 0 { DEFAULT_BODY } else { body },
        timeout: REQUEST_TIMEOUT,
        protocol: ServerProtocol::Http1,
        tls: None,
    })
}

impl Config {
    pub fn set_protocol(&mut self, protocol: ServerProtocol) {
        self.protocol = protocol;
    }

    /// Enable TLS before binding. Clones of a TLS configuration share subsequent renewals.
    pub fn set_tls(&mut self, cert: &str, key: &str) -> Result<(), NetError> {
        use rustls::pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer};
        let invalid = |e: &dyn std::fmt::Display| error("E_TLS", "listen", e.to_string());
        let chain = CertificateDer::pem_slice_iter(cert.as_bytes()).collect::<Result<Vec<_>, _>>().map_err(|e| invalid(&e))?;
        let key = PrivateKeyDer::from_pem_slice(key.as_bytes()).map_err(|e| invalid(&e))?;
        let mut config = rustls::ServerConfig::builder_with_provider(tls_provider())
            .with_safe_default_protocol_versions().map_err(|e| invalid(&e))?
            .with_no_client_auth()
            .with_single_cert(chain, key).map_err(|e| invalid(&e))?;
        config.alpn_protocols = self.protocol.alpn();
        let next = Arc::new(config);
        match &self.tls {
            Some(current) => *current.lock() = next,
            None => self.tls = Some(Arc::new(Mutex::new(next))),
        }
        Ok(())
    }
}

enum StartMode {
    Tcp(std::net::TcpListener),
    Listener(SocketListenerHandle),
    Stream(ByteStream, ConnectionMeta),
}

/// Binds now; the requests are accepted once the [`Requests`] stream is first polled.
pub fn listen(cfg: Config) -> Result<(SocketAddr, Requests), NetError> {
    let listener = std::net::TcpListener::bind(cfg.address).map_err(|e| NetError::io(&e, "bind", ""))?;
    listener.set_nonblocking(true).map_err(|e| NetError::io(&e, "bind", ""))?;
    let address = listener.local_addr().map_err(|e| NetError::io(&e, "getsockname", ""))?;
    Ok((address, Requests::from_start(StartMode::Tcp(listener), cfg)))
}

/// Binds a Unix domain socket or Windows Named Pipe and serves HTTP/1.1 + HTTP/2 over it.
pub fn listen_local(path: &str, cfg: Config) -> Result<(String, Requests), NetError> {
    let listener = SocketListenerHandle::bind_local(path)?;
    Ok((listener.address.clone(), Requests::from_start(StartMode::Listener(listener), cfg)))
}

/// Serves HTTP/1.1 + HTTP/2 over an existing [`SocketListenerHandle`].
pub fn serve_listener(listener: SocketListenerHandle, cfg: Config) -> Requests {
    Requests::from_start(StartMode::Listener(listener), cfg)
}

/// Serves HTTP/1.1 + HTTP/2 over a single established bidirectional [`ByteStream`].
pub fn serve_stream(stream: ByteStream, meta: ConnectionMeta, cfg: Config) -> Requests {
    Requests::from_start(StartMode::Stream(stream, meta), cfg)
}

/// The requests of one listener. Dropping it stops the server: the listener closes and connections in progress abort.
pub struct Requests {
    start: Option<StartMode>,
    cfg: Config,
    rx: Option<mpsc::Receiver<Result<Exchange, NetError>>>,
    task: Option<AbortOnDrop>,
    drain: CancellationToken,
    done: bool,
}
impl Requests {
    fn from_start(start: StartMode, cfg: Config) -> Self {
        Self { start: Some(start), cfg, drain: CancellationToken::new(), rx: None, task: None, done: false }
    }

    /// Cancelling this token stops admission. EOF follows the last transport flush.
    /// Dropping Requests remains a hard abort, including during a drain.
    pub fn drain_token(&self) -> CancellationToken {
        self.drain.clone()
    }
}
impl futures_core::Stream for Requests {
    type Item = Result<Exchange, NetError>;
    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        if self.done {
            return Poll::Ready(None);
        }
        if let Some(start) = self.start.take() {
            let (tx, rx) = mpsc::channel(64);
            let cfg = self.cfg.clone();
            let drain = self.drain.clone();
            let handle = match start {
                StartMode::Tcp(listener) => {
                    let listener = match tokio::net::TcpListener::from_std(listener) {
                        Ok(listener) => listener,
                        Err(e) => {
                            self.done = true;
                            return Poll::Ready(Some(Err(NetError::io(&e, "listen", ""))));
                        }
                    };
                    tokio::spawn(accept_tcp(listener, cfg, tx, drain)).abort_handle()
                }
                StartMode::Listener(listener) => {
                    tokio::spawn(accept_listener(listener, cfg, tx, drain)).abort_handle()
                }
                StartMode::Stream(stream, meta) => {
                    tokio::spawn(async move {
                        let acceptor = cfg.tls.as_ref().map(|tls| TlsAcceptor::from(tls.lock().clone()));
                        connection_io(stream, meta, cfg.body, cfg.timeout, cfg.protocol, acceptor, tx, drain).await;
                    })
                    .abort_handle()
                }
            };
            self.task = Some(AbortOnDrop(handle));
            self.rx = Some(rx);
        }
        let item = std::task::ready!(self.rx.as_mut().expect("started").poll_recv(cx));
        if matches!(item, Some(Err(_)) | None) {
            self.done = true;
            self.task = None;
        }
        Poll::Ready(item)
    }
}

/// The requests as a boundary stream of `map(exchange)`; an accept error is the stream's error (its message).
#[cfg(feature = "rt")]
pub fn exchanges<T: Send + 'static>(requests: Requests, map: fn(Exchange) -> T) -> crate::Stream<T> {
    struct Map<T> {
        requests: Requests,
        map: fn(Exchange) -> T,
    }
    impl<T> futures_core::Stream for Map<T> {
        type Item = Result<T, lith_core::kernel::Error>;
        fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
            let map = self.map;
            futures_core::Stream::poll_next(Pin::new(&mut self.requests), cx).map(|item| item.map(|r| r.map(map).map_err(|e| lith_core::kernel::SysError::from(e).into())))
        }
    }
    crate::Stream::new(Map { requests, map })
}

/// Exchange completion after flush, or earlier when a read of the
/// request body finds the client gone (so the body's error and the connection's are the same failure).
#[derive(Clone, Default)]
pub struct Closed(Arc<ClosedState>);
#[derive(Default)]
struct ClosedState {
    /// A reader has not seen the end of the request body.
    reading: AtomicBool,
    framed: CancellationToken,
    ended: CancellationToken,
    error: Mutex<Option<NetError>>,
}
impl Closed {
    /// First terminal event wins, even if a later exchange fails on this connection.
    fn end(&self, error: Option<NetError>) {
        let mut slot = self.0.error.lock();
        if self.0.ended.is_cancelled() {
            return;
        }
        *slot = error;
        self.0.ended.cancel();
    }
    /// The failure of this exchange, if any.
    pub fn error(&self) -> Option<NetError> {
        if !self.0.ended.is_cancelled() {
            return None;
        }
        self.0.error.lock().clone()
    }
    /// Settles on response flush or premature disconnect.
    pub fn wait(&self) -> impl Future<Output = Result<(), NetError>> + Send + 'static {
        let this = self.clone();
        async move {
            this.0.ended.cancelled().await;
            this.error().map_or(Ok(()), Err)
        }
    }
}
/// The answer a request is still owed. An HTTP/2 client may reset the stream while the application works on it or while
/// the response is sent: hyper then drops the service or the response body, and with it this.
struct Owed {
    exchanges: flush::Exchanges,
    closed: Closed,
}
impl Drop for Owed {
    fn drop(&mut self) {
        if !self.closed.0.framed.is_cancelled() {
            self.exchanges.reset(&self.closed);
        }
    }
}

/// A connection task dropped before it ended (the server stopped: the accept task aborted) ends with an error.
struct EndOnDrop(flush::Exchanges);
impl Drop for EndOnDrop {
    fn drop(&mut self) {
        self.0.finish(Some(error("E_IO", "read", "the server stopped")));
    }
}

fn retry_accept(code: &str) -> bool {
    matches!(code, "EMFILE" | "ENFILE" | "ENOBUFS" | "ENOMEM" | "ECONNABORTED")
}

/// What the server keeps of how a connection was opened.
fn connection_meta(open: SocketOpenMeta) -> ConnectionMeta {
    ConnectionMeta {
        negotiated_h2: (!open.alpn.is_empty()).then(|| open.alpn == "h2"),
        remote_addr: open.remote_address,
        remote_port: open.remote_port,
        peer: open.peer,
    }
}

/// How many handshakes may be under way while `served` of the listener's connections are.
fn handshake_room(cfg: &Config, served: usize) -> usize {
    crate::net::MAX_HANDSHAKES.min(cfg.connections - served)
}

async fn accept_tcp(listener: tokio::net::TcpListener, cfg: Config, tx: mpsc::Sender<Result<Exchange, NetError>>, drain: CancellationToken) {
    // Dropped with this task (Requests dropped): every connection in progress aborts.
    let mut tasks = JoinSet::new();
    let mut handshakes = Handshakes::default();
    loop {
        tokio::select! {
            biased;
            _ = drain.cancelled() => {
                drop(listener);
                drop(handshakes);
                // Keep tx alive until Hyper has actually written the last response.
                while tasks.join_next().await.is_some() {}
                return;
            }
            (stream, mut open) = handshakes.next() => {
                // a client that offers no protocol speaks HTTP/1.1
                if open.alpn.is_empty() {
                    open.alpn = "http/1.1".into();
                }
                tasks.spawn(connection_io(stream, connection_meta(open), cfg.body, cfg.timeout, cfg.protocol, None, tx.clone(), drain.clone()));
            }
            incoming = crate::net::accept(&listener, tokio::net::TcpListener::poll_accept), if tasks.len() < cfg.connections => {
                let (socket, peer) = match incoming {
                    Ok(pair) => pair,
                    Err(e) => {
                        let err = NetError::io(&e, "accept", "");
                        if retry_accept(err.code) {
                            let _ = drain.run_until_cancelled(tokio::time::sleep(Duration::from_millis(100))).await;
                            continue;
                        }
                        let _ = tx.send(Err(err)).await;
                        return;
                    }
                };
                let _ = socket.set_nodelay(true);
                if let Some(tls) = &cfg.tls {
                    let acceptor = TlsAcceptor::from(tls.lock().clone());
                    let meta = crate::net::meta_of(peer, peer);
                    handshakes.start(handshake_room(&cfg, tasks.len()), cfg.timeout, acceptor, Box::new(socket), meta);
                } else {
                    let meta = ConnectionMeta { remote_addr: peer.ip().to_string(), remote_port: peer.port(), peer: None, negotiated_h2: None };
                    tasks.spawn(connection_tcp(socket, meta, cfg.body, cfg.timeout, cfg.protocol, tx.clone(), drain.clone()));
                }
            }
            Some(_) = tasks.join_next(), if !tasks.is_empty() => {}
        }
    }
}

async fn accept_listener(mut listener: SocketListenerHandle, cfg: Config, tx: mpsc::Sender<Result<Exchange, NetError>>, drain: CancellationToken) {
    let mut tasks = JoinSet::new();
    let mut handshakes = Handshakes::default();
    loop {
        let (stream, open) = tokio::select! {
            biased;
            _ = drain.cancelled() => {
                listener.close();
                drop(handshakes);
                while tasks.join_next().await.is_some() {}
                return;
            }
            (stream, mut open) = handshakes.next() => {
                if open.alpn.is_empty() {
                    open.alpn = "http/1.1".into();
                }
                (stream, open)
            }
            incoming = listener.accept(), if tasks.len() < cfg.connections => {
                let (stream, open) = match incoming {
                    Ok(pair) => pair,
                    Err(err) if err.code == "EBADF" => {
                        while tasks.join_next().await.is_some() {}
                        return;
                    }
                    Err(err) => {
                        if retry_accept(err.code) {
                            let _ = drain.run_until_cancelled(tokio::time::sleep(Duration::from_millis(100))).await;
                            continue;
                        }
                        let _ = tx.send(Err(err)).await;
                        return;
                    }
                };
                // a stream that a TLS listener made has its handshake behind it
                if let Some(tls) = cfg.tls.as_ref().filter(|_| open.alpn.is_empty()) {
                    let acceptor = TlsAcceptor::from(tls.lock().clone());
                    handshakes.start(handshake_room(&cfg, tasks.len()), cfg.timeout, acceptor, stream, open);
                    continue;
                }
                (stream, open)
            }
            Some(_) = tasks.join_next(), if !tasks.is_empty() => continue,
        };
        tasks.spawn(connection_io(stream, connection_meta(open), cfg.body, cfg.timeout, cfg.protocol, None, tx.clone(), drain.clone()));
    }
}

fn empty_response(status: u16, is_h2: bool) -> Response<Outgoing> {
    let mut builder = Response::builder().status(status);
    if !is_h2 {
        builder = builder.header("connection", "close");
    }
    builder.body(Outgoing::full(Bytes::new())).unwrap()
}

fn header_size(headers: &hyper::HeaderMap) -> usize {
    headers.iter().map(|(k, v)| k.as_str().len() + v.as_bytes().len() + 4).sum()
}

struct PrefixIo<S> {
    prefix: Bytes,
    inner: S,
}

impl<S: AsyncRead + Unpin> AsyncRead for PrefixIo<S> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        if !self.prefix.is_empty() {
            let n = self.prefix.len().min(buf.remaining());
            buf.put_slice(&self.prefix[..n]);
            self.prefix.advance(n);
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

impl<S: AsyncWrite + Unpin> AsyncWrite for PrefixIo<S> {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }
    fn is_write_vectored(&self) -> bool {
        self.inner.is_write_vectored()
    }
    fn poll_write_vectored(mut self: Pin<&mut Self>, cx: &mut Context<'_>, bufs: &[std::io::IoSlice<'_>]) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write_vectored(cx, bufs)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

enum PrefaceOutcome {
    ClosedCleanly,
    Detected { prefix: Bytes, is_h2: bool },
}

async fn sniff_h2_preface<S: AsyncRead + Unpin>(
    io: &mut S,
    exchanges: &flush::Exchanges,
    drain: &CancellationToken,
) -> Result<PrefaceOutcome, NetError> {
    let mut buf = [0u8; 24];
    let mut filled = 0usize;
    while filled < H2_PREFACE.len() {
        let read = if filled == 0 {
            let Some(res) = drain.run_until_cancelled(io.read(&mut buf[filled..])).await else {
                return Ok(PrefaceOutcome::ClosedCleanly);
            };
            res
        } else {
            io.read(&mut buf[filled..]).await
        };
        let n = read.map_err(|e| NetError::io(&e, "read", ""))?;
        if n == 0 {
            if filled == 0 {
                return Ok(PrefaceOutcome::ClosedCleanly);
            }
            return Ok(PrefaceOutcome::Detected { prefix: Bytes::copy_from_slice(&buf[..filled]), is_h2: false });
        }
        exchanges.progress();
        filled += n;
        if buf[..filled] != H2_PREFACE[..filled] {
            return Ok(PrefaceOutcome::Detected { prefix: Bytes::copy_from_slice(&buf[..filled]), is_h2: false });
        }
    }
    Ok(PrefaceOutcome::Detected { prefix: Bytes::from_static(H2_PREFACE), is_h2: true })
}

async fn connection_tcp(
    mut socket: tokio::net::TcpStream,
    meta: ConnectionMeta,
    limit: u64,
    timeout: Duration,
    protocol: ServerProtocol,
    tx: mpsc::Sender<Result<Exchange, NetError>>,
    drain: CancellationToken,
) {
    let exchanges = flush::Exchanges::default();
    let guard = EndOnDrop(exchanges.clone());
    let (prefix, is_h2) = match protocol {
        ServerProtocol::Http1 => (Bytes::new(), false),
        ServerProtocol::Http2 => (Bytes::new(), true),
        ServerProtocol::Auto => {
            let sniffed = tokio::select! {
                res = sniff_h2_preface(&mut socket, &guard.0, &drain) => res,
                e = guard.0.idle(timeout) => Err(e),
            };
            match sniffed {
                Ok(PrefaceOutcome::ClosedCleanly) => {
                    guard.0.finish(None);
                    return;
                }
                Ok(PrefaceOutcome::Detected { prefix, is_h2 }) => (prefix, is_h2),
                Err(e) => {
                    guard.0.finish(Some(e));
                    return;
                }
            }
        }
    };

    #[cfg(target_os = "linux")]
    if !is_h2 {
        let (ftx, file_rx) = mpsc::channel(1);
        let (ready, flushed) = oneshot::channel();
        let transport = sendfile::Transport { socket: Some(socket), file_rx, ready: Some(ready) };
        let io: Box<dyn Io> = if prefix.is_empty() {
            Box::new(transport)
        } else {
            Box::new(PrefixIo { prefix, inner: transport })
        };
        run_hyper_connection(io, false, meta, limit, timeout, tx, drain, guard, Some(ftx), Some(flushed)).await;
        return;
    }

    let io: Box<dyn Io> = if prefix.is_empty() {
        Box::new(socket)
    } else {
        Box::new(PrefixIo { prefix, inner: socket })
    };
    run_hyper_connection(io, is_h2, meta, limit, timeout, tx, drain, guard, None, None).await;
}

async fn connection_io(
    mut stream: ByteStream,
    meta: ConnectionMeta,
    limit: u64,
    timeout: Duration,
    protocol: ServerProtocol,
    tls: Option<TlsAcceptor>,
    tx: mpsc::Sender<Result<Exchange, NetError>>,
    drain: CancellationToken,
) {
    let exchanges = flush::Exchanges::default();
    let guard = EndOnDrop(exchanges.clone());
    if let Some(acceptor) = tls {
        let handshake = tokio::time::timeout(timeout, acceptor.accept(stream));
        let Some(Ok(Ok(tls_stream))) = drain.run_until_cancelled(handshake).await else { return };
        let is_h2 = match protocol {
            ServerProtocol::Http1 => false,
            ServerProtocol::Http2 => true,
            ServerProtocol::Auto => tls_stream.get_ref().1.alpn_protocol() == Some(b"h2"),
        };
        run_hyper_connection(Box::new(tls_stream), is_h2, meta, limit, timeout, tx, drain, guard, None, None).await;
        return;
    }

    let (prefix, is_h2) = match (protocol, meta.negotiated_h2) {
        (ServerProtocol::Http1, _) => (Bytes::new(), false),
        (ServerProtocol::Http2, _) => (Bytes::new(), true),
        (ServerProtocol::Auto, Some(is_h2)) => (Bytes::new(), is_h2),
        (ServerProtocol::Auto, None) => {
            let sniffed = tokio::select! {
                res = sniff_h2_preface(&mut stream, &guard.0, &drain) => res,
                e = guard.0.idle(timeout) => Err(e),
            };
            match sniffed {
                Ok(PrefaceOutcome::ClosedCleanly) => {
                    guard.0.finish(None);
                    return;
                }
                Ok(PrefaceOutcome::Detected { prefix, is_h2 }) => (prefix, is_h2),
                Err(e) => {
                    guard.0.finish(Some(e));
                    return;
                }
            }
        }
    };

    let io: Box<dyn Io> = if prefix.is_empty() {
        Box::new(stream)
    } else {
        Box::new(PrefixIo { prefix, inner: stream })
    };
    run_hyper_connection(io, is_h2, meta, limit, timeout, tx, drain, guard, None, None).await;
}

#[cfg(target_os = "linux")]
type LinuxFileTx = Option<mpsc::Sender<sendfile::Interval>>;
#[cfg(not(target_os = "linux"))]
type LinuxFileTx = Option<()>;

#[cfg(target_os = "linux")]
type LinuxFlushedRx = Option<oneshot::Receiver<(tokio::net::TcpStream, sendfile::Interval)>>;
#[cfg(not(target_os = "linux"))]
type LinuxFlushedRx = Option<()>;

#[allow(clippy::too_many_arguments)]
async fn run_hyper_connection(
    socket: Box<dyn Io>,
    is_h2: bool,
    meta: ConnectionMeta,
    limit: u64,
    timeout: Duration,
    tx: mpsc::Sender<Result<Exchange, NetError>>,
    drain: CancellationToken,
    guard: EndOnDrop,
    file_tx: LinuxFileTx,
    flushed: LinuxFlushedRx,
) {
    #[cfg(not(target_os = "linux"))]
    let _ = (&file_tx, &flushed);

    if is_h2 {
        guard.0.set_unordered();
    }
    let exchanges = guard.0.clone();
    let running = guard.0.clone();
    let meta = Arc::new(meta);
    let protocol_label = if is_h2 { "h2" } else { "h1" };
    // A reset stream frees its place for hyper at once, while the application still works on the request: count those here.
    let turns = is_h2.then(|| Arc::new(Semaphore::new(H2_HANDLERS)));
    let service = hyper::service::service_fn(move |mut request: Request<Incoming>| {
        let tx = tx.clone();
        let exchanges = exchanges.clone();
        let meta = meta.clone();
        let turns = turns.clone();
        #[cfg(target_os = "linux")]
        let file_tx = file_tx.clone();
        async move {
            if request.method() == hyper::Method::CONNECT
                || request.headers().len() > MAX_HEADERS
                || header_size(request.headers()) > MAX_HEADER_BYTES
            {
                return Ok::<_, Infallible>(empty_response(400, is_h2));
            }
            let length = request.body().size_hint().exact();
            if length.is_some_and(|n| n > limit) {
                return Ok(empty_response(413, is_h2));
            }
            // From here the request is the application's: waiting for it to be taken and answered is not idleness.
            let closed = exchanges.begin();
            let owed = Owed { exchanges: exchanges.clone(), closed: closed.clone() };
            // Bound eager reads and encoded heads even when thousands of connections wait for JS.
            // An early answer is all there will be: the exchange is over for the idle clock.
            let refuse = |status| {
                closed.0.framed.cancel();
                Ok(empty_response(status, is_h2))
            };
            // the permit is never closed
            let turn = match turns { Some(turns) => turns.acquire_owned().await.ok(), None => None };
            let Ok(slot) = tx.reserve().await else { return refuse(503) };
            // Only a WebSocket upgrade on HTTP/1.1 is ours; any other offer (curl's and Java's h2c) is ignored (RFC 9110 §7.8).
            let upgrade = if !is_h2 && websocket::wanted(request.headers()) {
                match websocket::handshake(&mut request) {
                    Some(upgrade) => Some(upgrade),
                    None => return refuse(400),
                }
            } else {
                None
            };
            let mut early = VecDeque::new();
            let mut body = None;
            if request.body().is_end_stream() {
                body = Some(RequestBody::Empty);
            } else if length.is_some_and(|n| n <= INLINE as u64) {
                match take_ready(request.body_mut(), INLINE).await {
                    Ok((got, true)) => body = Some(RequestBody::Bytes(crate::http_common::inline_body(got))),
                    Ok((got, false)) => early = got.into(),
                    Err(_) => return refuse(400),
                }
            }
            let (responder, response) = oneshot::channel();
            let head_only = request.method() == hyper::Method::HEAD;
            let headers = crate::http_common::headers::encode(request.headers());
            let method = request.method().to_string();
            let target = if is_h2 && request.uri().scheme().is_none() {
                if let Some(auth) = request.uri().authority() {
                    let path = request.uri().path_and_query().map(|p| p.as_str()).unwrap_or("/");
                    format!("http://{auth}{path}")
                } else {
                    request.uri().to_string()
                }
            } else {
                request.uri().to_string()
            };
            let body = body.unwrap_or_else(|| {
                let total = early.iter().map(|b: &Bytes| b.len() as u64).sum();
                closed.0.reading.store(true, SeqCst);
                RequestBody::Stream(BodyReader { early, current: Bytes::new(), incoming: Some(request.into_body()), total, limit, closed: closed.clone(), exchanges })
            });
            let exchange = Exchange {
                upgrade,
                method,
                target,
                headers,
                body,
                protocol: protocol_label,
                remote_addr: meta.remote_addr.clone(),
                remote_port: meta.remote_port,
                peer: meta.peer.clone(),
                responder: Some(responder),
                turn,
                head_only,
                closed: closed.clone(),
            };
            slot.send(Ok(exchange));
            // The exchange dropped without a response (its server closed, or it was collected): 503.
            let mut response = response.await.unwrap_or_else(|_| empty_response(503, is_h2));
            if response.body().is_end_stream() {
                closed.0.framed.cancel();
            } else {
                response.body_mut().framed = Some(owed);
            }
            #[cfg(target_os = "linux")]
            if let Some(tx) = file_tx.filter(|_| !closed.0.reading.load(SeqCst)) {
                response = sendfile::prepare(response, tx);
            }
            Ok(response)
        }
    });

    let serve = async {
        if is_h2 {
            let mut builder = hyper::server::conn::http2::Builder::new(TokioExecutor::new());
            builder
                .timer(TokioTimer::new())
                .keep_alive_interval(crate::http_common::H2_PING_INTERVAL)
                .initial_stream_window_size(crate::http_common::H2_STREAM_WINDOW)
                .initial_connection_window_size(crate::http_common::H2_CONNECTION_WINDOW)
                .max_concurrent_streams(H2_HANDLERS as u32)
                .max_header_list_size(MAX_HEADER_BYTES as u32);
            let transport = builder.serve_connection(TokioIo::new(running.transport(socket)), service);
            tokio::pin!(transport);
            let result = tokio::select! {
                result = &mut transport => result,
                _ = drain.cancelled() => {
                    transport.as_mut().graceful_shutdown();
                    transport.await
                }
            };
            result.map_err(|e| connection_error(&e))
        } else {
            let mut builder = hyper::server::conn::http1::Builder::new();
            builder.keep_alive(true).max_headers(MAX_HEADERS).max_buf_size(MAX_HEADER_BYTES);
            // An error here reaches the exchange through `closed` (the client went away, also while the response body is
            // idle: hyper watches for EOF mid-message), and through its body reader and response writer when they are used.
            let transport = builder.serve_connection(TokioIo::new(running.transport(socket)), service).with_upgrades();
            let run = async {
                tokio::pin!(transport);
                tokio::select! {
                    result = &mut transport => result,
                    _ = drain.cancelled() => {
                        // Close idle sockets without waiting for the request deadline.
                        transport.as_mut().graceful_shutdown();
                        transport.await
                    }
                }
            };
            #[cfg(target_os = "linux")]
            let result = if let Some(flushed) = flushed {
                tokio::select! {
                    result = run => result,
                    Ok((socket, file)) = flushed => {
                        return sendfile::transfer(&socket, file, &running).await.map_err(|e| error("E_IO", "write", e.to_string()));
                    }
                }
            } else {
                run.await
            };
            #[cfg(not(target_os = "linux"))]
            let result = run.await;
            result.map_err(|e| connection_error(&e))
        }
    };
    // The readers of a request body take a dropped connection for a reset. So it outlives the guard, also when this task is
    // aborted: its exchanges have ended, each with the reason, before it goes.
    tokio::pin!(serve);
    let guard = guard;
    let ended = tokio::select! {
        result = &mut serve => result.err(),
        e = guard.0.idle(timeout) => Some(e),
    };
    guard.0.finish(ended);
}

/// A request body: none, the whole body (it arrived with the request), or a reader over the connection.
pub enum RequestBody {
    Empty,
    Bytes(Bytes),
    Stream(BodyReader),
}

/// One request and its response.
pub struct Exchange {
    pub method: String,
    pub target: String,
    pub headers: Vec<u8>,
    pub body: RequestBody,
    pub protocol: &'static str,
    pub remote_addr: String,
    pub remote_port: u16,
    pub peer: Option<Peer>,
    upgrade: Option<websocket::Upgrade>,
    responder: Option<oneshot::Sender<Response<Outgoing>>>,
    /// One of the connection's [`H2_HANDLERS`] places, until the request is answered or dropped.
    turn: Option<OwnedSemaphorePermit>,
    head_only: bool,
    closed: Closed,
}

impl Exchange {
    /// Completion of this exchange (see [`Closed`]).
    pub fn closed(&self) -> &Closed {
        &self.closed
    }
    /// Sends the response head: with the whole body (`full`; also the only choice for HEAD, 204, 205 and 304, whose body
    /// must be empty), or else a writer for the body. A request body not yet taken is discarded.
    pub fn respond(&mut self, status: u16, headers: hyper::HeaderMap, full: Option<Vec<u8>>) -> Result<Option<ResponseWriter>, NetError> {
        let body = match full {
            Some(bytes) => ResponseSource::Bytes(bytes.into()),
            None => ResponseSource::Stream,
        };
        self.respond_with(status, headers, body)
    }

    /// A bounded, pull-driven response. No JS byte buffers or JS stream pump.
    pub fn respond_file(&mut self, status: u16, headers: hyper::HeaderMap, path: String, offset: u64, length: u64) -> Result<(), NetError> {
        // Nothing is committed yet, so a file that cannot be served is an error the caller turns into a 500: open it now
        // (the same descriptor then serves the body, so what was checked is what is sent) and require a regular file
        // that holds the whole interval. A file that shrinks later still aborts the connection (the head is on the wire).
        let body = FileBody::open(&path, offset, length)?;
        self.respond_with(status, headers, ResponseSource::File(body)).map(|_| ())
    }

    /// Whether a response with `status` states the length of a body it does not carry (HEAD), so its `content-length`
    /// is the handler's. Hyper writes none with 204 or 304.
    pub fn states_length(&self, status: u16) -> bool {
        self.head_only && !matches!(status, 204 | 304)
    }

    fn respond_with(&mut self, status: u16, headers: hyper::HeaderMap, source: ResponseSource) -> Result<Option<ResponseWriter>, NetError> {
        if self.responder.is_none() {
            return Err(error("E_PROTOCOL", "write", "the response was already sent"));
        }
        if !(200..=599).contains(&status) || headers.len() > MAX_SENT_HEADERS {
            return Err(error("E_PROTOCOL", "write", "invalid response status or header count"));
        }
        let no_body = self.head_only || status == 204 || status == 205 || status == 304;
        let length = match &source {
            ResponseSource::File(file) => file.remaining,
            ResponseSource::Bytes(bytes) => bytes.len() as u64,
            ResponseSource::Stream => 0,
        };
        if no_body && length != 0 { return Err(error("E_PROTOCOL", "write", "invalid response body chunk")); }
        let mut builder = Response::builder().status(status);
        let stated = headers.contains_key("content-length") && !self.states_length(status);
        if stated || ["connection", "transfer-encoding", "upgrade"].iter().any(|k| headers.contains_key(*k)) {
            return Err(error("E_PROTOCOL", "write", "host-owned framing header"));
        }
        *builder.headers_mut().expect("validated status") = headers;
        let (body, writer) = match source {
            _ if no_body => (Outgoing::full(Bytes::new()), None),
            ResponseSource::Bytes(bytes) => (Outgoing::full(bytes), None),
            ResponseSource::File(file) => (Outgoing {
                file_trace: crate::probe::table().and_then(|t| (t.file)(&self.method, &self.target, status, file.remaining)),
                file: Some(Box::new(file)), ..Outgoing::default() }, None),
            ResponseSource::Stream => {
                let (body, writer) = Outgoing::channel();
                (body, Some(writer))
            }
        };
        let response = builder.body(body).map_err(|e| error("E_PROTOCOL", "write", e.to_string()))?;
        // nobody asked for the request body before the response: nobody will
        self.body = RequestBody::Empty;
        self.turn = None;
        let responder = self.responder.take().expect("checked");
        // An exchange ends before its connection is dropped, which could still take the response then.
        if self.closed.error().is_some() || responder.send(response).is_err() {
            return Err(peer_closed("write", "connection closed before response"));
        }
        Ok(writer)
    }
    /// The request body; what is left is [`RequestBody::Empty`].
    pub fn take_body(&mut self) -> RequestBody {
        std::mem::replace(&mut self.body, RequestBody::Empty)
    }
}

/// A request body read from its connection, at most the server's body limit.
pub struct BodyReader {
    early: VecDeque<Bytes>,
    current: Bytes,
    incoming: Option<Incoming>,
    total: u64,
    limit: u64,
    closed: Closed,
    exchanges: flush::Exchanges,
}
impl Drop for BodyReader {
    fn drop(&mut self) {
        self.closed.0.reading.store(false, SeqCst);
        self.exchanges.unsent(false);
    }
}
impl AsyncRead for BodyReader {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        let this = &mut *self;
        loop {
            if !this.current.is_empty() {
                let n = this.current.len().min(buf.remaining());
                buf.put_slice(&this.current[..n]);
                this.current.advance(n);
                return Poll::Ready(Ok(()));
            }
            if let Some(next) = this.early.pop_front() {
                this.current = next;
                continue;
            }
            let Some(incoming) = this.incoming.as_mut() else { return Poll::Ready(Ok(())) };
            let polled = Pin::new(incoming).poll_frame(cx);
            this.exchanges.unsent(polled.is_pending());
            match std::task::ready!(polled) {
                None => {
                    this.incoming = None;
                    this.closed.0.reading.store(false, SeqCst);
                    return Poll::Ready(Ok(()));
                }
                Some(Err(e)) => {
                    this.incoming = None;
                    // the connection failed: it ends now with this error, before the read reports it
                    let e = connection_error(&e);
                    this.closed.end(Some(e.clone()));
                    this.exchanges.progress();
                    return Poll::Ready(Err(e.into()));
                }
                Some(Ok(frame)) => {
                    if let Ok(data) = frame.into_data() {
                        this.total += data.len() as u64;
                        if this.total > this.limit {
                            this.incoming = None;
                            return Poll::Ready(Err(error("E_BODY_TOO_LARGE", "read", "request exceeds body limit").into()));
                        }
                        this.current = data;
                    }
                }
            }
        }
    }
}

enum ResponseSource {
    Bytes(Bytes),
    Stream,
    File(FileBody),
}

// Hyper owns the socket and HTTP framing. Pull a single native chunk on
// demand, moving its Vec into Bytes. A disconnect drops the pending task's
// handle and no further reads are issued. A truncated file aborts the body.
enum FileInput {
    Path(String),
    Open(std::fs::File),
    Reading(tokio::task::JoinHandle<std::io::Result<(std::fs::File, Bytes)>>),
    Done,
    #[cfg(target_os = "linux")]
    Socket,
}
struct FileBody {
    input: FileInput,
    offset: u64,
    remaining: u64,
}
impl FileBody {
    fn open(path: &str, offset: u64, length: u64) -> Result<Self, NetError> {
        let io = |e: std::io::Error| {
            let e = NetError::io(&e, "open", "");
            NetError { detail: format!("{}: {path}: {}", e.code, e.detail), ..e }
        };
        let file = std::fs::File::open(path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::PermissionDenied && std::fs::metadata(path).is_ok_and(|m| !m.is_file()) {
                return error("E_PROTOCOL", "open", format!("{path}: not a regular file"));
            }
            io(e)
        })?;
        let meta = file.metadata().map_err(io)?;
        if !meta.is_file() {
            return Err(error("E_PROTOCOL", "open", format!("{path}: not a regular file")));
        }
        if offset.checked_add(length).is_none_or(|end| end > meta.len()) {
            return Err(error("E_PROTOCOL", "open", format!("{path}: the file is shorter than the requested interval")));
        }
        Ok(Self { input: FileInput::Open(file), offset, remaining: length })
    }
    fn new(path: String, offset: u64, length: u64) -> Self {
        Self { input: FileInput::Path(path), offset, remaining: length }
    }

    fn poll_chunk(&mut self, cx: &mut Context<'_>) -> Poll<std::io::Result<Bytes>> {
        if !matches!(self.input, FileInput::Reading(_)) {
            let input = std::mem::replace(&mut self.input, FileInput::Done);
            let count = self.remaining.min(64 << 10) as usize;
            let offset = self.offset;
            self.input = FileInput::Reading(tokio::task::spawn_blocking(move || {
                let file = match input {
                    FileInput::Path(path) => std::fs::File::open(path)?,
                    FileInput::Open(file) => file,
                    _ => unreachable!(),
                };
                let mut buffer = vec![0; count];
                read_exact_at(&file, &mut buffer, offset)?;
                Ok((file, Bytes::from(buffer)))
            }));
        }
        let FileInput::Reading(task) = &mut self.input else { unreachable!() };
        let result = std::task::ready!(Pin::new(task).poll(cx));
        self.input = FileInput::Done;
        let (file, bytes) = result.map_err(std::io::Error::other)??;
        self.remaining -= bytes.len() as u64;
        self.offset += bytes.len() as u64;
        if self.remaining != 0 {
            self.input = FileInput::Open(file);
        }
        Poll::Ready(Ok(bytes))
    }
}

enum Chunk {
    Data(Bytes),
    End,
}
/// A response body: the whole of it, or the chunks of a [`ResponseWriter`]. A writer dropped before its shutdown makes
/// the body fail, so the connection aborts instead of ending the response early.
#[derive(Default)]
pub struct Outgoing {
    /// The upload rate that a client of the inspector asked for.
    throttle: Option<Box<Throttle>>,
    file_trace: Option<crate::probe::FileSent>,
    framed: Option<Owed>,
    progress: Option<Arc<tokio::sync::Notify>>,
    full: Option<Bytes>,
    rx: Option<mpsc::Receiver<Chunk>>,
    file: Option<Box<FileBody>>,
}
impl From<Vec<u8>> for Outgoing { fn from(bytes: Vec<u8>) -> Self { Self::full(bytes.into()) } }
impl Outgoing {
    pub fn channel() -> (Self, ResponseWriter) {
        let (tx, rx) = mpsc::channel(1);
        let writer = ResponseWriter { tx: PollSender::new(tx), ended: false };
        (Self { rx: Some(rx), ..Self::default() }, writer)
    }
    pub(crate) fn eager_len(&self) -> usize { self.full.as_ref().map_or(0, Bytes::len) }
    pub(crate) fn track_progress(&mut self) -> Arc<tokio::sync::Notify> {
        self.progress.get_or_insert_with(Default::default).clone()
    }
    pub fn file(path: String, offset: u64, length: u64) -> Self {
        Self { file: Some(Box::new(FileBody::new(path, offset, length))), ..Self::default() }
    }

    fn full(bytes: Bytes) -> Self { Self { full: Some(bytes), ..Self::default() } }
}
impl Body for Outgoing {
    type Data = Bytes;
    type Error = std::io::Error;
    fn poll_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, std::io::Error>>> {
        if let Some(poll) = self.throttle.as_ref().map(|t| t.poll) {
            return poll(self, cx);
        }
        let frame = std::task::ready!(self.as_mut().next_frame(cx));
        if let Some(progress) = &self.progress { progress.notify_one(); }
        if self.is_end_stream() && !matches!(frame, Some(Err(_))) {
            if let Some(owed) = self.framed.take() { owed.closed.0.framed.cancel(); }
        }
        Poll::Ready(frame)
    }
    fn is_end_stream(&self) -> bool {
        if self.throttle.as_ref().is_some_and(|t| t.delayed.is_some()) {
            return false;
        }
        self.file.as_ref().is_none_or(|f| f.remaining == 0) && self.rx.is_none() && self.full.as_ref().is_none_or(|b| b.is_empty())
    }
    fn size_hint(&self) -> hyper::body::SizeHint {
        if let Some(file) = &self.file {
            return hyper::body::SizeHint::with_exact(file.remaining);
        }
        match (&self.rx, &self.full) {
            (None, Some(b)) => hyper::body::SizeHint::with_exact(b.len() as u64),
            (None, None) => hyper::body::SizeHint::with_exact(0),
            _ => hyper::body::SizeHint::default(),
        }
    }
}

impl Outgoing {
    fn next_frame(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, std::io::Error>>> {
        if let Some(file) = self.file.as_mut() {
            if file.remaining == 0 {
                return Poll::Ready(None);
            }
            #[cfg(target_os = "linux")]
            if matches!(file.input, FileInput::Socket) {
                // Keep the exact Content-Length and let Hyper flush just the head.
                return Poll::Pending;
            }
            let result = std::task::ready!(file.poll_chunk(cx));
            if result.is_err() { self.file = None; }
            // Userspace path (any OS, or no sendfile handoff): the same metadata-only transfer; a handoff takes the trace first.
            if let (Ok(chunk), Some(trace)) = (&result, self.file_trace.as_mut()) { trace(chunk.len()); }
            return Poll::Ready(Some(result.map(Frame::data)));
        }
        if let Some(b) = self.full.take() {
            return Poll::Ready(if b.is_empty() { None } else { Some(Ok(Frame::data(b))) });
        }
        let Some(rx) = self.rx.as_mut() else { return Poll::Ready(None) };
        match std::task::ready!(rx.poll_recv(cx)) {
            Some(Chunk::Data(bytes)) => Poll::Ready(Some(Ok(Frame::data(bytes)))),
            Some(Chunk::End) => {
                self.rx = None;
                Poll::Ready(None)
            }
            None => {
                self.rx = None;
                Poll::Ready(Some(Err(std::io::Error::other("the response body was aborted"))))
            }
        }
    }
}

/// The body of a response, written chunk by chunk. A write is accepted once the connection has taken the previous
/// chunk; `shutdown` ends the response.
pub struct ResponseWriter {
    tx: PollSender<Chunk>,
    ended: bool,
}
fn transport_closed() -> std::io::Error {
    peer_closed("write", "response transport closed").into()
}
impl AsyncWrite for ResponseWriter {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        if self.ended {
            return Poll::Ready(Err(std::io::Error::other("the response has ended")));
        }
        let buf = &buf[..buf.len().min(64 << 10)];
        std::task::ready!(self.tx.poll_reserve(cx)).map_err(|_| transport_closed())?;
        self.tx.send_item(Chunk::Data(Bytes::copy_from_slice(buf))).map_err(|_| transport_closed())?;
        Poll::Ready(Ok(buf.len()))
    }
    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Poll::Ready(Ok(()))
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        if !self.ended {
            std::task::ready!(self.tx.poll_reserve(cx)).map_err(|_| transport_closed())?;
            self.tx.send_item(Chunk::End).map_err(|_| transport_closed())?;
            self.ended = true;
        }
        Poll::Ready(Ok(()))
    }
}

struct Throttle {
    rate: f64,
    /// Only `throttle` names the throttled poll, so a program without a debugger does not link it.
    poll: fn(Pin<&mut Outgoing>, &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, std::io::Error>>>,
    delayed: Option<(Pin<Box<tokio::time::Sleep>>, Frame<Bytes>)>,
}

impl Outgoing {
    pub(crate) fn throttle(&mut self, rate: f64) {
        self.throttle = (rate > 0.0).then(|| Box::new(Throttle { rate, poll: Outgoing::poll_throttled, delayed: None }));
    }
    fn poll_throttled(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Result<Frame<Bytes>, std::io::Error>>> {
        if self.throttle.as_ref().is_some_and(|t| t.delayed.is_none()) {
            let frame = match std::task::ready!(self.as_mut().next_frame(cx)) {
                Some(Ok(frame)) => frame,
                other => return Poll::Ready(other),
            };
            let throttle = self.throttle.as_mut().expect("checked");
            let bytes = frame.data_ref().map_or(0, Bytes::len);
            // At most a day, which also keeps a rate near zero within what a `Duration` holds.
            let delay = std::time::Duration::from_secs_f64((bytes as f64 / throttle.rate).min(86400.));
            throttle.delayed = Some((Box::pin(tokio::time::sleep(delay)), frame));
        }
        let throttle = self.throttle.as_mut().expect("checked");
        let (delay, _) = throttle.delayed.as_mut().expect("set above");
        std::task::ready!(delay.as_mut().poll(cx));
        if let Some(progress) = &self.progress { progress.notify_one(); }
        Poll::Ready(self.throttle.as_mut().and_then(|t| t.delayed.take()).map(|(_, frame)| Ok(frame)))
    }
}

use crate::read_exact_at;

#[cfg(test)]
mod tests;

#[cfg(test)]
mod file_tests {
    use super::*;

    #[test]
    fn file_response_preserves_bounds_across_frames_and_rejects_short_reads() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("file");
        let bytes: Vec<_> = (0..70004).map(|i| (i % 251) as u8).collect();
        let mut output = std::fs::File::create_new(&path).unwrap();
        std::io::Write::write_all(&mut output, &bytes).unwrap();
        drop(output);

        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        rt.block_on(async {
            let mut file = FileBody { input: FileInput::Path(path.to_string_lossy().into_owned()), offset: 2, remaining: 70000 };
            let first = std::future::poll_fn(|cx| file.poll_chunk(cx)).await.unwrap();
            assert_eq!(&first[..], &bytes[2..65538]);
            // Subsequent pulls retain the open file even if the path disappears.
            let short = std::fs::File::open(&path).unwrap();
            std::fs::remove_file(&path).unwrap();
            let second = std::future::poll_fn(|cx| file.poll_chunk(cx)).await.unwrap();
            assert_eq!(&second[..], &bytes[65538..70002]);
            assert_eq!(file.remaining, 0);

            let end = short.metadata().unwrap().len();
            let mut file = FileBody { input: FileInput::Open(short), offset: end, remaining: 1 };
            let error = std::future::poll_fn(|cx| file.poll_chunk(cx)).await.unwrap_err();
            assert_eq!(error.kind(), std::io::ErrorKind::UnexpectedEof);
        });
    }

    #[test]
    fn http2_auto_detect_and_local_ipc_multiplex_out_of_order_streams() {
        use crate::http_client::{Body as ClientBody, ClientSession, ProtocolChoice, Request as ClientRequest, Timeouts};
        use futures_util::StreamExt as _;

        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build().unwrap();
        rt.block_on(async {
            let mut cfg = config("127.0.0.1", 0, 16, 0).unwrap();
            cfg.set_protocol(ServerProtocol::Auto);
            let (addr, mut requests) = listen(cfg).unwrap();

            let server = tokio::spawn(async move {
                let mut first = requests.next().await.unwrap().unwrap();
                let mut second = requests.next().await.unwrap().unwrap();
                // the two may arrive in either order
                if first.target.ends_with("/two") {
                    std::mem::swap(&mut first, &mut second);
                }
                assert_eq!(first.protocol, "h2");
                assert_eq!(second.protocol, "h2");
                // Answer the second stream BEFORE the first stream to exercise out-of-order H2 flush retirement.
                let closed_second = second.closed().wait();
                second.respond(200, Default::default(), Some(b"fast-second".to_vec())).unwrap();
                closed_second.await.unwrap();

                let closed_first = first.closed().wait();
                first.respond(200, Default::default(), Some(b"slow-first".to_vec())).unwrap();
                closed_first.await.unwrap();
                // Dropping the requests aborts their connections, which would race the client reading the bodies.
                requests
            });

            let session = Arc::new(
                ClientSession::connect_tcp("127.0.0.1", addr.port(), ProtocolChoice::Http2, Timeouts::default())
                    .await
                    .unwrap(),
            );
            assert_eq!(session.protocol(), "h2");

            let s1 = session.clone();
            let r1 = tokio::spawn(async move {
                let resp = s1
                    .fetch(ClientRequest::get(format!("http://127.0.0.1:{}/one", addr.port()), Default::default()))
                    .await
                    .unwrap();
                assert_eq!(resp.status, 200);
                match resp.body {
                    ClientBody::Bytes(b) => b.to_vec(),
                    ClientBody::Stream(mut r) => {
                        let mut v = Vec::new();
                        r.read_to_end(&mut v).await.unwrap();
                        v
                    }
                    ClientBody::Empty => Vec::new(),
                }
            });
            // Ensure stream 1 opens first, then multiplex stream 3 over the same H2 session.
            tokio::time::sleep(Duration::from_millis(15)).await;
            let resp2 = session
                .fetch(ClientRequest::get(format!("http://127.0.0.1:{}/two", addr.port()), Default::default()))
                .await
                .unwrap();
            assert_eq!(resp2.status, 200);
            let body2 = match resp2.body {
                ClientBody::Bytes(b) => b.to_vec(),
                ClientBody::Stream(mut r) => {
                    let mut v = Vec::new();
                    r.read_to_end(&mut v).await.unwrap();
                    v
                }
                ClientBody::Empty => Vec::new(),
            };
            assert_eq!(body2, b"fast-second");
            assert_eq!(r1.await.unwrap(), b"slow-first");
            session.close();
            drop(server.await.unwrap());

            #[cfg(unix)]
            {
                let dir = tempfile::tempdir().unwrap();
                let sock = dir.path().join("h2.sock");
                let sock_str = sock.to_str().unwrap().to_owned();
                let mut ipc_cfg = config("127.0.0.1", 0, 8, 0).unwrap();
                ipc_cfg.set_protocol(ServerProtocol::Auto);
                let (bound, mut ipc_requests) = listen_local(&sock_str, ipc_cfg).unwrap();
                assert_eq!(bound, sock_str);
                let ipc_server = tokio::spawn(async move {
                    let mut ex = ipc_requests.next().await.unwrap().unwrap();
                    assert_eq!(ex.protocol, "h2");
                    assert!(matches!(ex.peer, Some(Peer::Unix { pid: Some(_), .. })));
                    let flushed = ex.closed().wait();
                    ex.respond(200, Default::default(), Some(b"ipc-h2".to_vec())).unwrap();
                    flushed.await.unwrap();
                    ipc_requests
                });
                let ipc_client = ClientSession::connect_local(&sock_str, ProtocolChoice::Http2, Timeouts::default())
                    .await
                    .unwrap();
                let resp = ipc_client.fetch(ClientRequest::get("/hello".into(), Default::default())).await.unwrap();
                assert_eq!(resp.status, 200);
                let bytes = match resp.body {
                    ClientBody::Bytes(b) => b.to_vec(),
                    ClientBody::Stream(mut r) => {
                        let mut v = Vec::new();
                        r.read_to_end(&mut v).await.unwrap();
                        v
                    }
                    ClientBody::Empty => Vec::new(),
                };
                assert_eq!(bytes, b"ipc-h2");
                ipc_client.close();
                drop(ipc_server.await.unwrap());
            }
        });
    }
}
