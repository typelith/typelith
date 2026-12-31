//! The HTTP/1 client behind fetch: one active exchange per socket. DNS and TCP connect are done here (address by
//! address) so a failure reports the syscall, address, errno and attempts; then optional rustls, then hyper's HTTP/1
//! client. A non-2xx status is not an error.
//!
//! [`fetch`] resolves with the response head; the body is a [`Body`]: nothing, the whole body when it had already arrived
//! with the head (at most [`INLINE`] bytes), or a [`BodyReader`] (an `AsyncRead`, crossing to TS as a byte
//! ReadableStream through `lith::io::Reader`). The reader polls the connection only when TS reads, so an unread body holds
//! no more than hyper's buffer. Connect, response head and body idle timers are independent.

pub use crate::http_common::{headers, INLINE, MAX_HEADERS, MAX_HEADER_BYTES, TIMEOUT};
use crate::http_common::{dial, err, inline_body, take_ready, AbortOnDrop};
mod pool;
pub use pool::Pool;
use pool::{Connection, Lease, Origin};
pub use crate::probe::{Watched, REDIRECT_ERROR, REDIRECT_FOLLOW, REDIRECT_MANUAL};
use crate::probe::Fetching;
use crate::probe::RequestProbe;

use futures_util::future::Either;
use std::{collections::VecDeque, future::Future, pin::Pin};
use std::task::{Context, Poll};
use std::time::Duration;

use bytes::{Buf as _, Bytes};
use crate::http_server::Outgoing;
use hyper::body::{Body as _, Incoming};
use hyper_util::rt::TokioIo;
use tokio::io::{AsyncRead, ReadBuf};

use crate::net::NetError;

/// Eager payload limit. Stream and file sources have bounded windows.
pub const MAX_REQUEST_BODY: usize = 1 << 20;
const MAX_RESPONSE_BODY: usize = 1 << 30;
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

type Sender = hyper::client::conn::http1::SendRequest<Outgoing>;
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

async fn connect(host: &str, port: u16, tls: bool, timeouts: Timeouts) -> Result<Connection, NetError> {
    let connect = async {
        let io = dial(host, port, tls).await?;
        let mut builder = hyper::client::conn::http1::Builder::new();
        builder.max_headers(MAX_HEADERS).max_buf_size(MAX_HEADER_BYTES);
        let (sender, conn) = builder.handshake(TokioIo::new(io)).await.map_err(|e| hyper_err(&e, host))?;
        Ok::<_, NetError>((sender, conn))
    };
    let (sender, conn) = tokio::time::timeout(timeouts.connect, connect).await.map_err(|_| timed_out(host))??;
    let task = AbortOnDrop(tokio::spawn(async move {
        let _ = conn.await;
    })
    .abort_handle());
    Ok(Connection { sender, _task: task })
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
    let path = uri.path_and_query().map(|p| p.as_str()).unwrap_or("/");
    let mut b = hyper::Request::builder().method(req.method.as_str()).uri(path);
    if let Some(map) = b.headers_mut() { *map = req.headers; }
    if b.headers_ref().is_some_and(|map| !map.contains_key("host")) {
        let default_port = port == if tls { 443 } else { 80 };
        let h = if host.contains(':') { format!("[{host}]") } else { host.clone() };
        b = b.header("host", if default_port { h } else { format!("{h}:{port}") });
    }
    let mut body = req.body.unwrap_or_default();
    let progress = body.track_progress();
    let mut request = b.body(body).map_err(|e| err("E_INVALID_URL", "", &host, e.to_string()))?;
    let mut idle = if reusable { pool.take(&origin) } else { None };
    let (resp, connection) = loop {
        let reused = idle.is_some();
        let mut connection = match idle.take() {
            Some(socket) if socket.sender.is_ready() => socket,
            Some(mut socket) => {
                if !matches!(tokio::time::timeout(timeouts.connect, socket.sender.ready()).await, Ok(Ok(()))) {
                    continue;
                }
                socket
            }
            None => connect(&host, port, tls, timeouts).await?,
        };
        // Only a bodyless idempotent request can be replayed after a write.
        let retry = (reused && replay).then(|| {
            let mut copy = hyper::Request::new(Outgoing::default());
            *copy.method_mut() = request.method().clone();
            *copy.uri_mut() = request.uri().clone();
            *copy.headers_mut() = request.headers().clone();
            copy
        });
        let response = connection.sender.send_request(request);
        tokio::pin!(response);
        let result = loop {
            tokio::select! {
                result = &mut response => break result,
                _ = progress.notified() => continue,
                _ = tokio::time::sleep(timeouts.response_header) => return Err(timed_out(&host)),
            }
        };
        match result {
            Ok(resp) => break (resp, connection),
            Err(e) => {
                if let Some(copy) = retry.filter(|_| e.is_closed() || e.is_canceled() || e.is_incomplete_message()) {
                    request = copy;
                    continue;
                }
                return Err(hyper_err(&e, &host));
            }
        }
    };
    if resp.status() == hyper::StatusCode::SWITCHING_PROTOCOLS {
        return Err(err("E_PROTOCOL", "read", &host, "HTTP upgrades are not supported"));
    }
    let close = resp.headers().get_all("connection").iter().any(|v| {
        v.to_str().map_or(true, |s| s.split(',').any(|token| token.trim().eq_ignore_ascii_case("close")))
    });
    let reusable = reusable && !close && resp.version() == hyper::Version::HTTP_11;
    Ok((host, resp, Lease { pool: pool.clone(), origin, connection, reusable }))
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
    let mut early = VecDeque::new(); let mut total = 0;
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
