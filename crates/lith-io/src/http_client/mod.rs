//! The HTTP/1.1 and HTTP/2 client behind `fetch` and `lith:http` `createFetcher`.
//! DNS and TCP connect run address by address so a failure reports the syscall,
//! address, errno and attempts; HTTPS negotiates ALPN `["h2", "http/1.1"]` over
//! rustls (`ring` + built-in `webpki-roots`), multiplexing concurrent exchanges
//! on shared HTTP/2 connections while checking out HTTP/1.1 sockets exclusively.
//!
//! [`fetch`] resolves with the response head; the body is a [`Body`]: nothing,
//! the whole body when it had already arrived with the head (at most [`INLINE`]
//! bytes), or a [`BodyReader`] (an `AsyncRead`, crossing to TS as a byte
//! `ReadableStream` through `lith::io::Reader`).

pub use crate::http_common::{headers, INLINE, MAX_HEADERS, MAX_HEADER_BYTES, TIMEOUT};
use crate::http_common::{connect_any, custom_tls_config, dial_alpn, err, inline_body, resolve_socket_addrs, take_ready, AbortOnDrop, Io};
mod pool;
pub use pool::Pool;
use pool::{CheckedOut, H1Connection, H2Use, Lease, LeaseKind, Origin};
pub use crate::probe::{Watched, REDIRECT_ERROR, REDIRECT_FOLLOW, REDIRECT_MANUAL};
use crate::probe::{Fetching, RequestProbe};

use futures_util::future::Either;
use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::{Buf as _, Bytes};
use crate::http_server::Outgoing;
use hyper::body::{Body as _, Incoming};
use hyper_util::rt::{TokioIo, TokioTimer};
use tokio::io::{AsyncRead, ReadBuf};
use tokio_util::sync::CancellationToken;

use crate::net::{ByteStream, NetError};

/// Eager payload limit. Stream and file sources have bounded windows.
pub const MAX_REQUEST_BODY: usize = 1 << 20;
const MAX_RESPONSE_BODY: usize = 1 << 30;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum ProtocolChoice {
    #[default]
    Auto,
    Http1,
    Http2,
}

impl ProtocolChoice {
    pub fn parse(value: &str) -> Result<Self, NetError> {
        match value.trim().to_ascii_lowercase().as_str() {
            "" | "auto" => Ok(Self::Auto),
            "h1" | "http/1.1" => Ok(Self::Http1),
            "h2" => Ok(Self::Http2),
            other => Err(err("E_INVALID_ARGUMENT", "connect", "", format!("unsupported HTTP protocol: {other}"))),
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

#[derive(Clone, Copy)]
pub struct Timeouts {
    pub connect: Duration,
    pub response_header: Duration,
    pub body_idle: Duration,
}
impl Default for Timeouts {
    fn default() -> Self {
        Self { connect: TIMEOUT, response_header: TIMEOUT, body_idle: TIMEOUT }
    }
}

/// One request. `headers` must not hold the framing headers (connection, transfer-encoding, content-length, upgrade).
pub struct Request {
    /// Set while a client of the inspector watches the request.
    pub trace: Option<Watched>,
    pub method: String,
    pub url: String,
    pub headers: hyper::HeaderMap,
    pub body: Option<Outgoing>,
}
impl Request {
    pub fn get(url: String, headers: hyper::HeaderMap) -> Self {
        Self { method: "GET".into(), url, headers, body: None, trace: None }
    }
}
pub struct Response {
    pub status: u16,
    pub headers: Vec<u8>,
    pub body: Body,
}
pub enum Body {
    Empty,
    /// The whole body, which arrived with the head.
    Bytes(Bytes),
    Stream(BodyReader),
}

pub(super) type H1Sender = hyper::client::conn::http1::SendRequest<Outgoing>;
pub(super) type H2Sender = hyper::client::conn::http2::SendRequest<Outgoing>;

fn check(req: &Request) -> Result<(), NetError> {
    if req.body.as_ref().is_some_and(|b| b.eager_len() > MAX_REQUEST_BODY) {
        return Err(err("E_BODY_TOO_LARGE", "write", "", "request body exceeds 1MiB"));
    }
    if req.url.len() > 8192 || req.method.len() > 128 || req.method.eq_ignore_ascii_case("CONNECT") {
        return Err(err("E_INVALID_ARGUMENT", "fetch", "", "invalid URL or method"));
    }
    let header_bytes: usize = req.headers.iter().map(|(n, v)| n.as_str().len() + v.as_bytes().len() + 4).sum();
    if req.headers.len() > MAX_HEADERS || header_bytes > MAX_HEADER_BYTES {
        return Err(err("E_HEADER_TOO_LARGE", "write", "", "request headers exceed limit"));
    }
    if req.headers.iter().any(|(n, _)| ["connection", "transfer-encoding", "content-length", "upgrade"].iter().any(|f| n.as_str().eq_ignore_ascii_case(f))) {
        return Err(err("E_INVALID_ARGUMENT", "write", "", "framing headers are managed by the host"));
    }
    Ok(())
}

fn format_default_authority(host: &str, port: u16, tls: bool) -> String {
    let default_port = port == if tls { 443 } else { 80 };
    let h = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host.to_owned() };
    if default_port || port == 0 { h } else { format!("{h}:{port}") }
}

fn build_hyper_request(
    method: &str,
    scheme: &str,
    default_authority: &str,
    host_label: &str,
    path: &str,
    mut headers: hyper::HeaderMap,
    body: Outgoing,
    is_h2: bool,
) -> Result<hyper::Request<Outgoing>, NetError> {
    if is_h2 {
        let authority = headers
            .remove("host")
            .and_then(|v| v.to_str().ok().map(str::to_owned))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| default_authority.to_owned());
        let full_uri = format!("{scheme}://{authority}{path}");
        let mut builder = hyper::Request::builder().method(method).uri(full_uri);
        if let Some(map) = builder.headers_mut() {
            *map = headers;
        }
        builder.body(body).map_err(|e| err("E_INVALID_URL", "", host_label, e.to_string()))
    } else {
        if !headers.contains_key("host") {
            let value = hyper::header::HeaderValue::from_str(default_authority)
                .map_err(|e| err("E_INVALID_URL", "", host_label, e.to_string()))?;
            headers.insert(hyper::header::HOST, value);
        }
        let mut builder = hyper::Request::builder().method(method).uri(path);
        if let Some(map) = builder.headers_mut() {
            *map = headers;
        }
        builder.body(body).map_err(|e| err("E_INVALID_URL", "", host_label, e.to_string()))
    }
}

enum HandshakeResult {
    H1(H1Sender, Arc<AbortOnDrop>),
    H2(H2Sender, Arc<AbortOnDrop>),
}

/// Runs a connection until it ends or the returned handle is dropped, and says so on `closed`.
fn drive(connection: impl Future<Output = ()> + Send + 'static, closed: Option<CancellationToken>) -> Arc<AbortOnDrop> {
    let task = tokio::spawn(async move {
        // a failure reaches the requests of the connection by their own futures
        connection.await;
        if let Some(token) = closed {
            token.cancel();
        }
    });
    Arc::new(AbortOnDrop(task.abort_handle()))
}

/// hyper hands the connection of HTTP/2 to its executor, where it lives for as long as a stream is open. This one ends when the session is
/// closed from here: the streams then fail, and the socket goes. A server that drains only ends the part that takes requests, so what
/// `drive` says must not end it.
#[derive(Clone)]
struct UntilClosed(CancellationToken);
impl<F: Future<Output: Send> + Send + 'static> hyper::rt::Executor<F> for UntilClosed {
    fn execute(&self, task: F) {
        let closed = self.0.clone();
        tokio::spawn(async move { closed.run_until_cancelled(task).await; });
    }
}

/// `closing` ends the connection with everything that is open on it. `closed` is its child, and `drive` ends that alone: no more requests are taken.
async fn handshake_io(io: Box<dyn Io>, is_h2: bool, host: &str, closing: Option<&CancellationToken>, closed: Option<CancellationToken>) -> Result<HandshakeResult, NetError> {
    if is_h2 {
        let mut builder = hyper::client::conn::http2::Builder::new(UntilClosed(closing.cloned().unwrap_or_default()));
        builder
            .timer(TokioTimer::new())
            .keep_alive_interval(crate::http_common::H2_PING_INTERVAL)
            .initial_stream_window_size(crate::http_common::H2_STREAM_WINDOW)
            .initial_connection_window_size(crate::http_common::H2_CONNECTION_WINDOW)
            .max_header_list_size(MAX_HEADER_BYTES as u32);
        let (sender, conn) = builder.handshake(TokioIo::new(io)).await.map_err(|e| hyper_err(&e, host))?;
        Ok(HandshakeResult::H2(sender, drive(async move { let _ = conn.await; }, closed)))
    } else {
        let mut builder = hyper::client::conn::http1::Builder::new();
        builder.max_headers(MAX_HEADERS).max_buf_size(MAX_HEADER_BYTES);
        let (sender, conn) = builder.handshake(TokioIo::new(io)).await.map_err(|e| hyper_err(&e, host))?;
        Ok(HandshakeResult::H1(sender, drive(async move { let _ = conn.await; }, closed)))
    }
}

async fn connect_pooled(host: &str, port: u16, tls: bool, timeouts: Timeouts) -> Result<HandshakeResult, NetError> {
    let alpn = if tls { ProtocolChoice::Auto.alpn() } else { Vec::new() };
    let connect = async {
        let (io, is_h2) = dial_alpn(host, port, tls, &alpn, None).await?;
        handshake_io(io, is_h2, host, None, None).await
    };
    tokio::time::timeout(timeouts.connect, connect).await.map_err(|_| timed_out(host))?
}

async fn await_head<F>(
    fut: F,
    progress: &tokio::sync::Notify,
    timeout: Duration,
    host: &str,
) -> Result<Result<hyper::Response<Incoming>, hyper::Error>, NetError>
where
    F: Future<Output = Result<hyper::Response<Incoming>, hyper::Error>>,
{
    tokio::pin!(fut);
    loop {
        tokio::select! {
            result = &mut fut => return Ok(result),
            _ = progress.notified() => continue,
            _ = tokio::time::sleep(timeout) => return Err(timed_out(host)),
        }
    }
}

async fn open(pool: &Pool, req: Request, timeouts: Timeouts) -> Result<(String, hyper::Response<Incoming>, Lease), NetError> {
    check(&req)?;
    let url = req.url.split('#').next().unwrap_or("").to_string();
    let uri: hyper::Uri = url.parse().map_err(|e| err("E_INVALID_URL", "", "", format!("{e}")))?;
    let scheme = uri.scheme_str().unwrap_or("").to_ascii_lowercase();
    let tls = match scheme.as_str() {
        "http" => false,
        "https" => true,
        "" => return Err(err("E_INVALID_URL", "", "", "missing scheme")),
        s => return Err(err("E_UNSUPPORTED_SCHEME", "", "", s)),
    };
    let host = uri.host().unwrap_or("").trim_start_matches('[').trim_end_matches(']').to_ascii_lowercase();
    if host.is_empty() {
        return Err(err("E_INVALID_URL", "", "", "missing host"));
    }
    let port = uri.port_u16().unwrap_or(if tls { 443 } else { 80 });
    let origin = Origin { host: host.clone(), port, tls };
    // A custom authority / proxy credential is outside this pool's profile.
    let reusable = !req.headers.contains_key("host") && !req.headers.contains_key("proxy-authorization");
    let replay = req.body.is_none() && matches!(req.method.as_str(), "GET" | "HEAD" | "OPTIONS" | "DELETE" | "PUT" | "TRACE");
    let path = uri.path_and_query().map(|p| p.as_str()).unwrap_or("/").to_owned();
    let default_authority = format_default_authority(&host, port, tls);

    let mut method = req.method;
    let mut headers = Some(req.headers);
    let mut body = Some(req.body.unwrap_or_default());
    let mut cached = if reusable { pool.take(&origin) } else { None };

    loop {
        let reused = cached.is_some();
        let active = match cached.take() {
            Some(CheckedOut::H1(mut conn)) => {
                if !conn.sender.is_ready()
                    && !matches!(tokio::time::timeout(timeouts.connect, conn.sender.ready()).await, Ok(Ok(())))
                {
                    continue;
                }
                CheckedOut::H1(conn)
            }
            Some(CheckedOut::H2(mut sender, used)) => {
                if !matches!(tokio::time::timeout(timeouts.connect, sender.ready()).await, Ok(Ok(()))) {
                    continue;
                }
                CheckedOut::H2(sender, used)
            }
            None => match connect_pooled(&host, port, tls, timeouts).await? {
                HandshakeResult::H1(sender, task) => CheckedOut::H1(H1Connection { sender, _task: task }),
                HandshakeResult::H2(mut sender, task) => {
                    if reusable {
                        pool.share_h2(origin.clone(), sender.clone(), task.clone());
                    }
                    let _ = tokio::time::timeout(timeouts.connect, sender.ready()).await;
                    CheckedOut::H2(sender, H2Use::new(pool, origin.clone(), task))
                }
            },
        };

        let is_h2 = matches!(active, CheckedOut::H2(_, _));
        let req_headers = if reused && replay {
            headers.as_ref().expect("headers retained for replay").clone()
        } else {
            headers.take().expect("headers available")
        };
        let mut req_body = if reused && replay {
            Outgoing::default()
        } else {
            body.take().expect("body available")
        };
        let progress = req_body.track_progress();
        let hyper_req = build_hyper_request(
            &method,
            &scheme,
            &default_authority,
            &host,
            &path,
            req_headers,
            req_body,
            is_h2,
        )?;

        match active {
            CheckedOut::H1(mut connection) => {
                let result = await_head(connection.sender.send_request(hyper_req), &progress, timeouts.response_header, &host).await?;
                match result {
                    Ok(resp) => {
                        if resp.status() == hyper::StatusCode::SWITCHING_PROTOCOLS {
                            return Err(err("E_PROTOCOL", "read", &host, "HTTP upgrades are not supported"));
                        }
                        let close = resp.headers().get_all("connection").iter().any(|v| {
                            v.to_str().map_or(true, |s| s.split(',').any(|token| token.trim().eq_ignore_ascii_case("close")))
                        });
                        let reusable = reusable && !close && resp.version() == hyper::Version::HTTP_11;
                        return Ok((host, resp, Lease(LeaseKind::PoolH1 { pool: pool.clone(), origin, connection, reusable })));
                    }
                    Err(e) => {
                        if reused && replay && (e.is_closed() || e.is_canceled() || e.is_incomplete_message()) {
                            method = method.clone();
                            continue;
                        }
                        return Err(hyper_err(&e, &host));
                    }
                }
            }
            CheckedOut::H2(mut sender, used) => {
                let result = await_head(sender.send_request(hyper_req), &progress, timeouts.response_header, &host).await?;
                match result {
                    Ok(resp) => {
                        if resp.status() == hyper::StatusCode::SWITCHING_PROTOCOLS {
                            return Err(err("E_PROTOCOL", "read", &host, "HTTP upgrades are not supported"));
                        }
                        return Ok((host, resp, Lease(LeaseKind::PoolH2 { _use: used })));
                    }
                    Err(e) => {
                        if reused && replay && (e.is_closed() || e.is_canceled() || e.is_incomplete_message()) {
                            continue;
                        }
                        return Err(hyper_err(&e, &host));
                    }
                }
            }
        }
    }
}

enum SessionSender {
    H1(tokio::sync::Mutex<H1Sender>),
    H2(H2Sender),
}

/// Dedicated HTTP/1.1 or HTTP/2 client session over TCP, TLS, Unix domain socket,
/// Windows Named Pipe, or an arbitrary `ByteStream` (`lith:http` `createFetcher`).
pub struct ClientSession {
    sender: SessionSender,
    task: Arc<AbortOnDrop>,
    closing: CancellationToken,
    closed: CancellationToken,
    default_authority: String,
    default_scheme: &'static str,
    timeouts: Timeouts,
}

impl ClientSession {
    pub async fn connect_tcp(
        host: &str,
        port: u16,
        protocol: ProtocolChoice,
        timeouts: Timeouts,
    ) -> Result<Self, NetError> {
        let is_h2 = matches!(protocol, ProtocolChoice::Http2);
        let connect = async {
            let addrs = resolve_socket_addrs(host, port).await?;
            let tcp = connect_any(&addrs, host).await?;
            Self::from_io(Box::new(tcp), is_h2, format_default_authority(host, port, false), false, host, timeouts).await
        };
        tokio::time::timeout(timeouts.connect, connect).await.map_err(|_| timed_out(host))?
    }

    pub async fn connect_tls(
        host: &str,
        port: u16,
        server_name: Option<&str>,
        ca_pem: Option<&str>,
        protocol: ProtocolChoice,
        timeouts: Timeouts,
    ) -> Result<Self, NetError> {
        let sni = server_name.filter(|s| !s.is_empty()).unwrap_or(host);
        let alpn = protocol.alpn();
        let connect = async {
            let addrs = resolve_socket_addrs(host, port).await?;
            let tcp = connect_any(&addrs, host).await?;
            let name = rustls::pki_types::ServerName::try_from(sni.to_owned())
                .map_err(|e| err("E_TLS", "connect", sni, e.to_string()))?;
            let cfg = custom_tls_config(&alpn, ca_pem)?;
            let tls = tokio_rustls::TlsConnector::from(cfg)
                .connect(name, tcp)
                .await
                .map_err(|e| err("E_TLS", "connect", sni, e.to_string()))?;
            let negotiated = tls.get_ref().1.alpn_protocol();
            let is_h2 = match protocol {
                ProtocolChoice::Http2 => {
                    if negotiated != Some(b"h2") {
                        return Err(err("E_TLS", "connect", sni, "server did not negotiate ALPN h2"));
                    }
                    true
                }
                ProtocolChoice::Http1 => false,
                ProtocolChoice::Auto => negotiated == Some(b"h2"),
            };
            Self::from_io(Box::new(tls), is_h2, format_default_authority(sni, port, true), true, sni, timeouts).await
        };
        tokio::time::timeout(timeouts.connect, connect).await.map_err(|_| timed_out(sni))?
    }

    pub async fn connect_local(
        path: &str,
        protocol: ProtocolChoice,
        timeouts: Timeouts,
    ) -> Result<Self, NetError> {
        let is_h2 = matches!(protocol, ProtocolChoice::Http2);
        let connect = async {
            let (stream, _) = crate::net::connect_local_ipc(path).await?;
            Self::from_io(Box::new(stream), is_h2, "localhost".to_owned(), false, path, timeouts).await
        };
        tokio::time::timeout(timeouts.connect, connect).await.map_err(|_| timed_out(path))?
    }

    pub async fn connect_stream(
        stream: ByteStream,
        default_authority: String,
        tls: bool,
        protocol: ProtocolChoice,
        timeouts: Timeouts,
    ) -> Result<Self, NetError> {
        let is_h2 = matches!(protocol, ProtocolChoice::Http2);
        let authority = if default_authority.is_empty() { "localhost".to_owned() } else { default_authority };
        tokio::time::timeout(
            timeouts.connect,
            Self::from_io(Box::new(stream), is_h2, authority.clone(), tls, &authority, timeouts),
        )
        .await
        .map_err(|_| timed_out(&authority))?
    }

    async fn from_io(
        io: Box<dyn Io>,
        is_h2: bool,
        default_authority: String,
        tls: bool,
        host_label: &str,
        timeouts: Timeouts,
    ) -> Result<Self, NetError> {
        let closing = CancellationToken::new();
        let closed = closing.child_token();
        let (sender, task) = match handshake_io(io, is_h2, host_label, Some(&closing), Some(closed.clone())).await? {
            HandshakeResult::H1(sender, task) => (SessionSender::H1(tokio::sync::Mutex::new(sender)), task),
            HandshakeResult::H2(sender, task) => (SessionSender::H2(sender), task),
        };
        let default_scheme = if tls { "https" } else { "http" };
        Ok(Self { sender, task, closing, closed, default_authority, default_scheme, timeouts })
    }

    pub fn protocol(&self) -> &'static str {
        match &self.sender {
            SessionSender::H1(_) => "h1",
            SessionSender::H2(_) => "h2",
        }
    }

    pub fn close(&self) {
        self.task.0.abort();
        self.closing.cancel();
    }

    pub fn closed(&self) -> impl Future<Output = ()> + Send + 'static {
        let token = self.closed.clone();
        async move {
            token.cancelled().await;
        }
    }

    pub async fn fetch(&self, req: Request) -> Result<Response, NetError> {
        check(&req)?;
        if self.closed.is_cancelled() {
            return Err(err("E_IO", "write", &self.default_authority, "HTTP session is closed"));
        }
        let url = req.url.split('#').next().unwrap_or("").to_string();
        let uri: hyper::Uri = url.parse().map_err(|e| err("E_INVALID_URL", "", "", format!("{e}")))?;
        let scheme = match uri.scheme_str() {
            Some(s) if s.eq_ignore_ascii_case("http") => "http",
            Some(s) if s.eq_ignore_ascii_case("https") => "https",
            None => self.default_scheme,
            Some(other) => return Err(err("E_UNSUPPORTED_SCHEME", "", "", other)),
        };
        let authority = uri
            .authority()
            .map(|a| a.as_str().to_owned())
            .unwrap_or_else(|| self.default_authority.clone());
        let path = uri.path_and_query().map(|p| p.as_str()).unwrap_or("/");
        let mut body = req.body.unwrap_or_default();
        let progress = body.track_progress();
        let is_h2 = matches!(self.sender, SessionSender::H2(_));
        let hyper_req = build_hyper_request(
            &req.method,
            scheme,
            &authority,
            &authority,
            path,
            req.headers,
            body,
            is_h2,
        )?;

        let response = match &self.sender {
            SessionSender::H1(lock) => {
                let mut sender = lock.lock().await;
                tokio::time::timeout(self.timeouts.connect, sender.ready())
                    .await
                    .map_err(|_| timed_out(&authority))?
                    .map_err(|e| hyper_err(&e, &authority))?;
                await_head(sender.send_request(hyper_req), &progress, self.timeouts.response_header, &authority)
                    .await?
                    .map_err(|e| hyper_err(&e, &authority))?
            }
            SessionSender::H2(h2) => {
                let mut sender = h2.clone();
                tokio::time::timeout(self.timeouts.connect, sender.ready())
                    .await
                    .map_err(|_| timed_out(&authority))?
                    .map_err(|e| hyper_err(&e, &authority))?;
                await_head(sender.send_request(hyper_req), &progress, self.timeouts.response_header, &authority)
                    .await?
                    .map_err(|e| hyper_err(&e, &authority))?
            }
        };

        if response.status() == hyper::StatusCode::SWITCHING_PROTOCOLS {
            return Err(err("E_PROTOCOL", "read", &authority, "HTTP upgrades are not supported"));
        }
        decode_response(
            authority,
            response,
            Lease(LeaseKind::Session { _task: self.task.clone() }),
            self.timeouts,
            None,
        )
        .await
    }
}

/// One independent exchange. Use a client Pool to share connections.
pub async fn fetch(req: Request) -> Result<Response, NetError> {
    Pool::default().fetch(req).await
}

impl Pool {
    // Not an `async fn`: that would keep the request a second time beside the future that runs it, and every byte of this
    // future is copied when a caller spawns it.
    pub fn fetch(&self, req: Request) -> impl Future<Output = Result<Response, NetError>> + Send + '_ {
        if let Some(watch) = &req.trace {
            return Either::Right((watch.probes.fetch)(self, req));
        }
        Either::Left(exchange(self, req, Timeouts::default(), None))
    }
}

pub(crate) fn watched_fetch(pool: &Pool, request: Request) -> Fetching<'_> {
    Box::pin(watched(pool, request))
}

async fn watched(pool: &Pool, mut request: Request) -> Result<Response, NetError> {
    let watch = request.trace.take();
    let Some((watch, mut probe)) = watch.and_then(|w| w.take().map(|p| (w, p))) else {
        return exchange(pool, request, Timeouts::default(), None).await;
    };
    let Some((latency, upload)) = probe.before() else {
        probe.fail("net::ERR_INTERNET_DISCONNECTED");
        return Err(err("ENETUNREACH", "fetch", "", "Network offline"));
    };
    if !latency.is_zero() {
        tokio::time::sleep(latency).await;
    }
    if let Some(body) = &mut request.body {
        body.throttle(upload);
    }
    let mut seen = Seen { probe: probe.as_mut(), held: false };
    let sent = exchange(pool, request, Timeouts::default(), Some(&mut seen)).await;
    let held = seen.held;
    let mut response = match sent {
        Ok(response) => response,
        Err(e) => {
            probe.fail(&e.to_string());
            return Err(e);
        }
    };
    if held {
        watch.put(probe);
        return Ok(response);
    }
    match &mut response.body {
        Body::Empty => probe.finish(),
        Body::Bytes(bytes) => {
            tokio::time::sleep(probe.delay(bytes.len())).await;
            probe.data(bytes);
            probe.finish();
        }
        Body::Stream(reader) => {
            for early in &reader.0.early {
                probe.data(early);
            }
            reader.0.trace = Some(Box::new(Trace { probe, delay: None }));
        }
    }
    Ok(response)
}

/// What a probe learns from the response head, and whether it holds the request for the hop that may follow.
struct Seen<'a> {
    probe: &'a mut dyn RequestProbe,
    held: bool,
}

/// What the probe of a body that is still to come keeps.
struct Trace {
    probe: Box<dyn RequestProbe>,
    delay: Option<Pin<Box<tokio::time::Sleep>>>,
}
impl Trace {
    #[cold]
    fn ready(&mut self, cx: &mut Context<'_>, len: usize) -> Poll<()> {
        let held = self.probe.delay(len);
        if held.is_zero() {
            return Poll::Ready(());
        }
        self.delay.get_or_insert_with(|| Box::pin(tokio::time::sleep(held))).as_mut().poll(cx)
    }
    #[cold]
    fn data(&mut self, bytes: &[u8]) {
        self.probe.data(bytes);
    }
}

pub async fn fetch_with_timeouts(req: Request, timeouts: Timeouts) -> Result<Response, NetError> {
    exchange(&Pool::default(), req, timeouts, None).await
}

async fn exchange(
    pool: &Pool,
    req: Request,
    timeouts: Timeouts,
    seen: Option<&mut Seen<'_>>,
) -> Result<Response, NetError> {
    let (host, response, connection) = open(pool, req, timeouts).await?;
    decode_response(host, response, connection, timeouts, seen).await
}

async fn decode_response(
    host: String,
    response: hyper::Response<Incoming>,
    connection: Lease,
    timeouts: Timeouts,
    seen: Option<&mut Seen<'_>>,
) -> Result<Response, NetError> {
    let raw = response.headers();
    if raw.len() > MAX_HEADERS || raw.iter().map(|(k, v)| k.as_str().len() + v.as_bytes().len() + 4).sum::<usize>() > MAX_HEADER_BYTES {
        return Err(err("E_HEADER_TOO_LARGE", "read", &host, "response headers exceed limit"));
    }
    let headers = headers::encode(raw);
    let status = response.status().as_u16();
    if let Some(seen) = seen {
        seen.held = seen.probe.head(&response);
    }
    let mut incoming = response.into_body();
    if incoming.is_end_stream() {
        connection.complete();
        return Ok(Response { status, headers, body: Body::Empty });
    }
    let mut early = VecDeque::new();
    let mut total = 0;
    if incoming.size_hint().exact().is_some_and(|n| n <= INLINE as u64) {
        let (got, complete) = take_ready(&mut incoming, INLINE).await.map_err(|e| hyper_err(&e, &host))?;
        total = got.iter().map(|b| b.len()).sum();
        if complete {
            connection.complete();
            let all = inline_body(got);
            return Ok(Response { status, headers, body: Body::Bytes(all) });
        }
        early = got.into();
    }
    let reader = BodyReader(Box::new(StreamState {
        early,
        trace: None,
        current: Bytes::new(),
        incoming: Some(incoming),
        connection: Some(connection),
        total,
        managed: false,
        idle: timeouts.body_idle,
        deadline: Box::pin(tokio::time::sleep(timeouts.body_idle)),
        waiting: false,
        host,
    }));
    Ok(Response { status, headers, body: Body::Stream(reader) })
}

/// A response body being read: frames are taken from the connection only when the reader is polled.
pub struct BodyReader(Box<StreamState>);
impl BodyReader {
    /// For bounded streaming consumers that enforce their own read deadline and byte budget.
    pub fn caller_managed(mut self) -> Self {
        self.0.managed = true;
        self
    }
}
struct StreamState {
    trace: Option<Box<Trace>>,
    early: VecDeque<Bytes>,
    current: Bytes,
    incoming: Option<Incoming>,
    connection: Option<Lease>,
    total: usize,
    managed: bool,
    idle: Duration,
    deadline: Pin<Box<tokio::time::Sleep>>,
    waiting: bool,
    host: String,
}
impl StreamState {
    fn end(&mut self) {
        self.incoming = None;
        self.connection = None;
    }
    fn fail(&mut self, e: NetError) -> Poll<std::io::Result<()>> {
        if let Some(trace) = self.trace.take() {
            trace.probe.fail(&e.to_string());
        }
        self.end();
        Poll::Ready(Err(e.into()))
    }
}
impl AsyncRead for BodyReader {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        let this = &mut *self.0;
        loop {
            if !this.current.is_empty() {
                if let Some(t) = &mut this.trace {
                    std::task::ready!(t.ready(cx, this.current.len()));
                }
                let n = this.current.len().min(buf.remaining());
                buf.put_slice(&this.current[..n]);
                this.current.advance(n);
                if let Some(trace) = this.trace.as_mut().filter(|t| t.delay.is_some() && this.current.is_empty()) {
                    trace.delay = None;
                }
                return Poll::Ready(Ok(()));
            }
            if let Some(next) = this.early.pop_front() {
                this.current = next;
                continue;
            }
            let Some(incoming) = this.incoming.as_mut() else { return Poll::Ready(Ok(())) };
            let polled = Pin::new(incoming).poll_frame(cx);
            // The idle time runs from when this reader starts waiting for the network, not while nobody reads.
            if polled.is_pending() {
                if this.managed { return Poll::Pending; }
                if !std::mem::replace(&mut this.waiting, true) {
                    this.deadline.as_mut().reset(tokio::time::Instant::now() + this.idle);
                }
                if this.deadline.as_mut().poll(cx).is_ready() {
                    let e = timed_out(&this.host);
                    return this.fail(e);
                }
                return Poll::Pending;
            }
            this.waiting = false;
            match polled {
                Poll::Pending => unreachable!("handled above"),
                Poll::Ready(None) => {
                    if let Some(trace) = this.trace.take() {
                        trace.probe.finish();
                    }
                    if let Some(lease) = this.connection.take() { lease.complete(); }
                    this.end();
                    return Poll::Ready(Ok(()));
                }
                Poll::Ready(Some(Err(e))) => {
                    let e = hyper_err(&e, &this.host);
                    return this.fail(e);
                }
                Poll::Ready(Some(Ok(frame))) => {
                    if let Ok(data) = frame.into_data() {
                        if !this.managed {
                            this.total += data.len();
                            if this.total > MAX_RESPONSE_BODY {
                                let e = err("E_BODY_TOO_LARGE", "read", &this.host, "response exceeds body limit");
                                return this.fail(e);
                            }
                        }
                        if let Some(trace) = &mut this.trace {
                            trace.data(&data);
                        }
                        this.current = data;
                    }
                }
            }
        }
    }
}

fn timed_out(host: &str) -> NetError {
    err("ETIMEDOUT", "http", host, "request deadline exceeded")
}

fn hyper_err(e: &hyper::Error, host: &str) -> NetError {
    if let Some(io) = crate::http_common::io_cause(e) {
        return NetError::io(io, "read", host);
    }
    if e.is_parse() {
        return err("E_PROTOCOL", "", host, e.to_string());
    }
    // the connection closed before the response was complete
    err("E_IO", "read", host, e.to_string())
}

#[cfg(test)]
mod tests;
