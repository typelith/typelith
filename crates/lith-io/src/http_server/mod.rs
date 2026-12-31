//! HTTP/1 keep-alive server. Exchange completion follows transport flush.
//! Requests::drain_token stops admission and waits for active transports.
mod flush;
#[cfg(target_os = "linux")]
mod sendfile;

use std::collections::VecDeque;
use std::convert::Infallible;
use std::net::{IpAddr, SocketAddr};
use std::future::Future;
use std::pin::Pin;
use parking_lot::Mutex;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::{Buf as _, Bytes};
use hyper::body::{Body, Frame, Incoming};
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinSet;
use tokio_rustls::TlsAcceptor;
use tokio_util::sync::PollSender;
pub use tokio_util::sync::CancellationToken;

pub mod websocket;
use crate::http_common::{take_ready, tls_provider, AbortOnDrop, Io};
use crate::net::NetError;

pub const MAX_CONNECTIONS: u32 = 4096;
pub use crate::http_common::{INLINE, MAX_HEADERS, MAX_HEADER_BYTES, TIMEOUT as REQUEST_TIMEOUT};
use crate::http_common::MAX_SENT_HEADERS;
/// The body limit when none is given.
pub const DEFAULT_BODY: u64 = 1 << 20;
/// The largest body limit (bodies stream, so the limit does not size any buffer).
pub const MAX_BODY: u64 = (1 << 53) - 1;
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

#[derive(Clone, Debug)]
pub struct Config {
    pub address: SocketAddr,
    pub connections: usize,
    /// The largest request body in bytes.
    pub body: u64,
    pub timeout: Duration,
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
        tls: None,
    })
}

impl Config {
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
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        let next = Arc::new(config);
        match &self.tls {
            Some(current) => *current.lock() = next,
            None => self.tls = Some(Arc::new(Mutex::new(next))),
        }
        Ok(())
    }
}

/// Binds now; the requests are accepted once the [`Requests`] stream is first polled.
pub fn listen(cfg: Config) -> Result<(SocketAddr, Requests), NetError> {
    let listener = std::net::TcpListener::bind(cfg.address).map_err(|e| NetError::io(&e, "bind", ""))?;
    listener.set_nonblocking(true).map_err(|e| NetError::io(&e, "bind", ""))?;
    let address = listener.local_addr().map_err(|e| NetError::io(&e, "getsockname", ""))?;
    Ok((address, Requests { listener: Some(listener), cfg, drain: CancellationToken::new(), rx: None, task: None, done: false }))
}

/// The requests of one listener. Dropping it stops the server: the listener closes and connections in progress abort.
pub struct Requests {
    listener: Option<std::net::TcpListener>,
    cfg: Config,
    rx: Option<mpsc::Receiver<Result<Exchange, NetError>>>,
    task: Option<AbortOnDrop>,
    drain: CancellationToken,
    done: bool,
}
impl Requests {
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
        if let Some(listener) = self.listener.take() {
            let listener = match tokio::net::TcpListener::from_std(listener) {
                Ok(listener) => listener,
                Err(e) => {
                    self.done = true;
                    return Poll::Ready(Some(Err(NetError::io(&e, "listen", ""))));
                }
            };
            let (tx, rx) = mpsc::channel(64);
            self.task = Some(AbortOnDrop(tokio::spawn(accept(listener, self.cfg.clone(), tx, self.drain.clone())).abort_handle()));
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

async fn accept(listener: tokio::net::TcpListener, cfg: Config, tx: mpsc::Sender<Result<Exchange, NetError>>, drain: CancellationToken) {
    // Dropped with this task (Requests dropped): every connection in progress aborts.
    let mut tasks = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = drain.cancelled() => {
                drop(listener);
                // Keep tx alive until Hyper has actually written the last response.
                while tasks.join_next().await.is_some() {}
                return;
            }
            incoming = listener.accept(), if tasks.len() < cfg.connections => {
                let socket = match incoming {
                    Ok((socket, _)) => socket,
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
                let acceptor = cfg.tls.as_ref().map(|tls| TlsAcceptor::from(tls.lock().clone()));
                tasks.spawn(connection(socket, cfg.body, cfg.timeout, acceptor, tx.clone(), drain.clone()));
            }
            Some(_) = tasks.join_next(), if !tasks.is_empty() => {}
        }
    }
}

fn empty_response(status: u16) -> Response<Outgoing> {
    Response::builder().status(status).header("connection", "close").body(Outgoing::full(Bytes::new())).unwrap()
}
fn header_size(headers: &hyper::HeaderMap) -> usize {
    headers.iter().map(|(k, v)| k.as_str().len() + v.as_bytes().len() + 4).sum()
}

async fn connection(socket: tokio::net::TcpStream, limit: u64, timeout: Duration, tls: Option<TlsAcceptor>, tx: mpsc::Sender<Result<Exchange, NetError>>, drain: CancellationToken) {
    let exchanges = flush::Exchanges::default();
    let guard = EndOnDrop(exchanges.clone());
    #[cfg(target_os = "linux")]
    let (mut file_tx, mut flushed) = (None, None);
    let socket: Box<dyn Io> = if let Some(acceptor) = tls {
        let handshake = tokio::time::timeout(timeout, acceptor.accept(socket));
        let Some(Ok(Ok(stream))) = drain.run_until_cancelled(handshake).await else { return };
        Box::new(stream)
    } else {
        #[cfg(target_os = "linux")]
        let socket = {
            let (tx, file_rx) = mpsc::channel(1);
            let (ready, rx) = oneshot::channel();
            file_tx = Some(tx);
            flushed = Some(rx);
            sendfile::Transport { socket: Some(socket), file_rx, ready: Some(ready) }
        };
        Box::new(socket)
    };
    let service = hyper::service::service_fn(move |mut request: Request<Incoming>| {
        let tx = tx.clone();
        let exchanges = exchanges.clone();
        #[cfg(target_os = "linux")]
        let file_tx = file_tx.clone();
        async move {
            if request.method() == hyper::Method::CONNECT
                || request.headers().len() > MAX_HEADERS
                || header_size(request.headers()) > MAX_HEADER_BYTES
            {
                return Ok::<_, Infallible>(empty_response(400));
            }
            let length = request.body().size_hint().exact();
            if length.is_some_and(|n| n > limit) {
                return Ok(empty_response(413));
            }
            // From here the request is the application's: waiting for it to be taken and answered is not idleness.
            let closed = exchanges.begin();
            // Bound eager reads and encoded heads even when thousands of connections wait for JS.
            // An early answer is all there will be: the exchange is over for the idle clock.
            let refuse = |status| {
                closed.0.framed.cancel();
                Ok(empty_response(status))
            };
            let Ok(slot) = tx.reserve().await else { return refuse(503) };
            // Only a WebSocket upgrade is ours; any other offer (curl's and Java's h2c) is ignored (RFC 9110 §7.8).
            let upgrade = if websocket::wanted(request.headers()) {
                match websocket::handshake(&mut request) {
                    Some(upgrade) => Some(upgrade),
                    None => return refuse(400),
                }
            } else { None };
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
            let target = request.uri().to_string();
            let body = body.unwrap_or_else(|| {
                let total = early.iter().map(|b: &Bytes| b.len() as u64).sum();
                RequestBody::Stream(BodyReader { early, current: Bytes::new(), incoming: Some(request.into_body()), total, limit, closed: closed.clone(), exchanges })
            });
            let exchange = Exchange { upgrade, method, target, headers, body, responder: Some(responder), head_only, closed: closed.clone() };
            slot.send(Ok(exchange));
            // The exchange dropped without a response (its server closed, or it was collected): 503.
            let mut response = response.await.unwrap_or_else(|_| empty_response(503));
            if response.body().is_end_stream() {
                closed.0.framed.cancel();
            } else {
                response.body_mut().framed = Some(closed.0.framed.clone());
            }
            #[cfg(target_os = "linux")]
            if let Some(tx) = file_tx { response = sendfile::prepare(response, tx); }
            Ok(response)
        }
    });
    let mut builder = hyper::server::conn::http1::Builder::new();
    builder.keep_alive(true).max_headers(MAX_HEADERS).max_buf_size(MAX_HEADER_BYTES);
    // An error here reaches the exchange through `closed` (the client went away, also while the response body is
    // idle: hyper watches for EOF mid-message), and through its body reader and response writer when they are used.
    let transport = builder.serve_connection(TokioIo::new(guard.0.transport(socket)), service).with_upgrades();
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
    let serve = async {
        #[cfg(target_os = "linux")]
        let result = if let Some(flushed) = flushed {
            tokio::select! {
                result = run => result,
                Ok((socket, file)) = flushed => {
                    return sendfile::transfer(&socket, file, &guard.0).await.map_err(|e| error("E_IO", "write", e.to_string()));
                }
            }
        } else { run.await };
        #[cfg(not(target_os = "linux"))]
        let result = run.await;
        result.map_err(|e| connection_error(&e))
    };
    let ended = tokio::select! {
        result = serve => result.err(),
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
    upgrade: Option<websocket::Upgrade>,
    responder: Option<oneshot::Sender<Response<Outgoing>>>,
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
        let responder = self.responder.take().expect("checked");
        responder.send(response).map_err(|_| peer_closed("write", "connection closed before response"))?;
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
    fn drop(&mut self) { self.exchanges.unsent(false); }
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
    framed: Option<CancellationToken>,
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
            if let Some(token) = self.framed.take() { token.cancel(); }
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
}
