//! What TS sees (lith:native:http23): handles for what to dial or serve, connections, exchanges.
use crate::{
    body::{Body, Outbound, Upload, Watch},
    carrier::{Accept, ByteStream, Datagrams, Peer},
    exchange::{self, Client, Later, Limits, Reply, Requests, Served, PENDING},
    fault::{Fault, Latch, CLOSED, INVALID, TIMED_OUT},
    h2, handoff, identity, local, stdio,
};
use bytes::Bytes;
use lith::{io::{Reader, Stream, Writer}, Pinned, Promise, Scope, SendPinned, SysError};
use parking_lot::Mutex;
use std::{future::Future, sync::Arc, task::{Context, Poll}, time::Duration};
use tokio::{io::DuplexStream, sync::mpsc};
use tokio_util::sync::CancellationToken;

lith::native_module!(name = "http23", owner = "@typelith/http23");

/// Bytes a TS byte stream may be ahead of HTTP/2, in each direction.
const PIPE: usize = 64 << 10;

macro_rules! by_value {
    ($($class:ident),+) => {$(
        impl lith::ValueCodec for $class {
            fn encode<'h>(self, scope: &Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
                Ok(self.into_managed(scope)?.erase())
            }
            fn decode(_: lith::Managed<'_, lith::Any>) -> lith::Result<Self> {
                Err(lith::Error::Type { expected: stringify!($class), actual: "a value from TS".into() })
            }
        }
    )+};
}
/// Class arguments of static async calls: decoding clones the shared state out of the managed object.
macro_rules! by_clone {
    ($($class:ident),+) => {$(
        impl lith::ValueCodec for $class {
            fn encode<'h>(self, scope: &Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
                Ok(self.into_managed(scope)?.erase())
            }
            fn decode(value: lith::Managed<'_, lith::Any>) -> lith::Result<Self> {
                let mut scope = value.decode_scope();
                value.downcast::<$class>()?.with(&mut scope, |v| v.clone())
            }
        }
    )+};
}

fn sys<T>(result: Result<T, Fault>) -> Result<T, SysError> {
    result.map_err(SysError::from)
}
fn used() -> SysError {
    Fault::new(INVALID, "this carrier was already used").into()
}

/// Limits as TS passes them, already checked there: whole numbers, zero for "off" or "no limit".
fn limits(stream_window: u32, connection_window: u32, keep_alive: u32, idle: u32, connect: u32) -> Limits {
    // RFC 9113 §6.9.1
    const MAX_WINDOW: u32 = (1 << 31) - 1;
    Limits {
        stream_window: stream_window.clamp(1, MAX_WINDOW),
        connection_window: connection_window.clamp(65535, MAX_WINDOW),
        streams: 0,
        connections: 0,
        body: u64::MAX,
        keep_alive: Duration::from_millis(keep_alive.into()),
        idle: Duration::from_millis(idle.max(1).into()),
        connect: Duration::from_millis(connect.max(1).into()),
    }
}

// ---- carriers -------------------------------------------------------------------------------------------------------

/// One limit for all of it: finding the address, waiting for a busy listener, and the handshake.
async fn within<T>(limit: Duration, connect: impl Future<Output = Result<T, Fault>>) -> Result<T, Fault> {
    tokio::time::timeout(limit, connect).await
        .unwrap_or_else(|_| Err(Fault::new(TIMED_OUT, format!("the peer did not answer within {} ms", limit.as_millis()))))
}

/// The protocol is selected when constructing the handle. Shared methods never reference its implementation.
pub type Connect = Box<dyn FnOnce(Limits) -> Later<'static, Result<Client, Fault>> + Send>;
pub type Serve = Box<dyn FnOnce(Limits, Requests, h2::Stop) -> Later<'static, Option<Fault>> + Send>;

enum Dial {
    Stream(ByteStream, Peer, fn(ByteStream, Peer) -> Connect),
    Other(Connect),
}

fn over_h2(io: ByteStream, peer: Peer) -> Connect {
    Box::new(|limits| Box::pin(async move { Ok(Arc::new(h2::Client::connect(io, peer, &limits).await?) as Client) }))
}

/// Zero stands for "none, use a socket of the OS".
pub fn datagrams(id: u32) -> Result<Option<Arc<dyn Datagrams>>, SysError> {
    match id {
        0 => Ok(None),
        id => handoff::take_datagrams(id).map(Some).ok_or_else(used),
    }
}

/// The TS side of a pair made by [`Carrier::streams`].
#[derive(Default)]
struct Ends {
    outgoing: Option<DuplexStream>,
    incoming: Option<DuplexStream>,
}

/// One end to connect to, used once.
#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct Carrier {
    dial: Arc<Mutex<Option<Dial>>>,
    ends: Arc<Mutex<Ends>>,
}
by_clone!(Carrier);

impl Carrier {
    pub fn other(connect: Connect) -> Self {
        Self::of(Dial::Other(connect))
    }
    fn of(dial: Dial) -> Self {
        Self { dial: Arc::new(Mutex::new(Some(dial))), ends: Arc::default() }
    }
}

#[lith::methods]
impl Carrier {
    pub fn local(path: String) -> Carrier {
        Carrier::other(Box::new(|limits| Box::pin(async move {
            within(limits.connect, async move {
                let (io, peer) = local::connect(&path).await?;
                over_h2(io, peer)(limits).await
            }).await
        })))
    }
    pub fn handoff(id: u32) -> Result<Carrier, SysError> {
        let (io, peer) = handoff::take_stream(id).ok_or_else(used)?;
        Ok(Carrier::of(Dial::Stream(io, peer, over_h2)))
    }
    /// This process's standard input and output.
    pub async fn stdio() -> Result<Carrier, SysError> {
        Ok(Carrier::of(Dial::Stream(sys(stdio::take())?, Peer::Stdio, over_h2)))
    }
    /// A byte stream whose other end TS moves: what comes out of `outgoing` is for the peer, `incoming` takes what it sent.
    pub fn streams(label: String) -> Carrier {
        // one pair per direction: each closes on its own
        let (sent, outgoing) = tokio::io::duplex(PIPE);
        let (incoming, received) = tokio::io::duplex(PIPE);
        let carrier = Carrier::of(Dial::Stream(Box::new(tokio::io::join(received, sent)), Peer::Stream { label }, over_h2));
        *carrier.ends.lock() = Ends { outgoing: Some(outgoing), incoming: Some(incoming) };
        carrier
    }
    pub fn outgoing(&self) -> Option<Reader> {
        self.ends.lock().outgoing.take().map(Reader::new)
    }
    pub fn incoming(&self) -> Option<Writer> {
        self.ends.lock().incoming.take().map(|w| Writer::new(w).on_abort(drop))
    }
}

/// A listener that authenticates peers can change its policy while serving.
pub trait Admission: Send + Sync {
    fn admit(&self, admitted: Option<String>) -> Result<(), SysError>;
    fn disconnect(&self, client: String) -> Result<(), SysError>;
}

/// Where a server accepts, used once.
#[lith::class]
#[repr(C)]
pub struct Acceptor {
    entry: Option<Serve>,
    address: String,
    port: u32,
    /// Whom a QUIC server lets in.
    clients: Option<Box<dyn Admission>>,
}
by_value!(Acceptor);

impl Acceptor {
    pub fn datagrams(address: std::net::SocketAddr, clients: Box<dyn Admission>, entry: Serve) -> Self {
        Self { entry: Some(entry), address: address.ip().to_string(), port: address.port().into(), clients: Some(clients) }
    }
    fn of(accept: Box<dyn Accept>) -> Self {
        Self { address: accept.address(), port: 0, clients: None, entry: Some(Box::new(|limits, requests, stop| Box::pin(h2::serve(accept, limits, requests, stop)))) }
    }
}

#[lith::methods]
impl Acceptor {
    pub async fn local(path: String) -> Result<Acceptor, SysError> {
        Ok(Acceptor::of(Box::new(sys(local::listen(&path))?)))
    }
    pub fn handoff(id: u32) -> Result<Acceptor, SysError> {
        Ok(Acceptor::of(handoff::take_listener(id).ok_or_else(used)?))
    }
    /// Lets in the clients with these fingerprints (on lines; undefined: anyone) from now on, and closes the connections of others.
    pub fn admit(&self, admitted: Option<String>) -> Result<(), SysError> {
        self.clients.as_ref().map_or(Ok(()), |clients| clients.admit(admitted))
    }
    /// Ends the connections the client with this fingerprint has now, whether or not it may come back.
    pub fn disconnect(&self, client: String) -> Result<(), SysError> {
        self.clients.as_ref().map_or(Ok(()), |clients| clients.disconnect(client))
    }
    /// A byte stream that is its own only connection.
    pub fn single(carrier: Carrier) -> Result<Acceptor, SysError> {
        match carrier.dial.lock().take() {
            Some(Dial::Stream(io, peer, _)) => Ok(Acceptor::of(Box::new(local::Single(Some((io, peer)))))),
            _ => Err(used()),
        }
    }
    pub fn address(&self) -> String {
        self.address.clone()
    }
    pub fn port(&self) -> u32 {
        self.port
    }
    pub fn serve(&mut self, stream_window: u32, connection_window: u32, keep_alive: u32, idle: u32, connections: u32, streams: u32, body: f64) -> Result<Serving, SysError> {
        let entry = self.entry.take().ok_or_else(used)?;
        let limits = Limits {
            connections: connections.max(1) as usize,
            streams: streams.max(1),
            body: if body > 0.0 { body as u64 } else { u64::MAX },
            ..limits(stream_window, connection_window, keep_alive, idle, 10_000)
        };
        let (requests, served) = mpsc::channel(PENDING);
        let (stop, ended) = (h2::Stop::default(), Latch::default());
        let (stopping, done) = (stop.clone(), ended.clone());
        lith::spawn(async move { done.end(entry(limits, requests, stopping).await) });
        Ok(Serving { served: Some(served), stop, ended })
    }
}

/// A server's key pair with its self-signed certificate.
#[lith::class]
#[repr(C)]
pub struct Keys {
    identity: identity::Identity,
}

#[lith::methods]
impl Keys {
    #[lith(constructor)]
    pub fn new() -> Result<Keys, SysError> {
        Ok(Keys { identity: sys(identity::generate())? })
    }
    pub fn certificate(&self) -> Vec<u8> {
        self.identity.certificate.clone()
    }
    pub fn private_key(&self) -> Vec<u8> {
        self.identity.private_key.clone()
    }
    pub fn fingerprint(&self) -> String {
        self.identity.fingerprint.clone()
    }
}

// ---- server ---------------------------------------------------------------------------------------------------------

#[lith::class]
#[repr(C)]
pub struct Serving {
    served: Option<mpsc::Receiver<Served>>,
    stop: h2::Stop,
    ended: Latch,
}
by_value!(Serving);

#[lith::methods]
impl Serving {
    /// The requests; the stream ends when the server has stopped and every connection is closed.
    pub fn requests(&mut self) -> Option<Stream<Exchange>> {
        let served = self.served.take()?;
        let ended = self.ended.clone();
        Some(Stream::new(Incoming { served, end: Box::pin(async move { ended.wait().await }) }))
    }
    pub fn drain(&self) {
        self.stop.drain.cancel();
    }
    pub fn abort(&self) {
        self.stop.force.cancel();
    }
}

struct Incoming {
    served: mpsc::Receiver<Served>,
    end: std::pin::Pin<Box<dyn std::future::Future<Output = Option<Fault>> + Send>>,
}
impl futures_core::Stream for Incoming {
    type Item = lith::Result<Exchange>;
    fn poll_next(mut self: std::pin::Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        if let Some(served) = std::task::ready!(self.served.poll_recv(cx)) {
            return Poll::Ready(Some(Ok(Exchange { served })));
        }
        self.end.as_mut().poll(cx).map(|fault| fault.map(|f| Err(f.into())))
    }
}

/// One request and its response.
#[lith::class]
#[repr(C)]
pub struct Exchange {
    served: Served,
}
by_value!(Exchange);

#[lith::methods]
impl Exchange {
    pub fn method(&self) -> String {
        self.served.method.clone()
    }
    pub fn url(&self) -> String {
        self.served.url.clone()
    }
    pub fn headers(&mut self) -> String {
        std::mem::take(&mut self.served.headers)
    }
    pub fn peer(&self) -> String {
        describe(&self.served.peer)
    }
    /// A small body that came with the head; empty for none, undefined when it is a stream.
    pub fn bytes(&mut self) -> Option<Vec<u8>> {
        match std::mem::replace(&mut self.served.body, Body::Empty) {
            Body::Empty => Some(Vec::new()),
            Body::Whole(data) => Some(data.into()),
            stream => {
                self.served.body = stream;
                None
            }
        }
    }
    pub fn body(&mut self) -> Option<Reader> {
        match std::mem::replace(&mut self.served.body, Body::Empty) {
            Body::Stream(body) => Some(Reader::new(body.reader(None))),
            _ => None,
        }
    }
    /// Settles when the response is with the transport; rejects when the peer cancelled or the connection is gone.
    #[lith(receiver)]
    pub fn closed(this: Pinned<Exchange>, scope: &mut Scope<'_>, completion: lith::__native::StaticCompletion) -> lith::Result<Promise<()>> {
        let ended = this.get(scope)?.with(scope, |x| x.served.ended.clone())?;
        completion.scalar(scope, async move { ended.wait().await.map_or(Ok(()), |fault| Err(fault.into())) })
    }
    /// The head with the whole body, or else a writer for the body. Dropping or aborting the writer resets the exchange.
    pub fn respond(&mut self, status: u32, headers: String, body: Option<Vec<u8>>) -> Result<Option<Writer>, SysError> {
        let status = u16::try_from(status).ok().and_then(|s| http::StatusCode::from_u16(s).ok()).filter(|s| !s.is_informational())
            .ok_or_else(|| Fault::new(INVALID, "invalid status"))?;
        let (headers, _) = sys(exchange::from_lines(&headers))?;
        let mut head = http::Response::new(());
        *head.status_mut() = status;
        *head.headers_mut() = headers;
        let (upload, body) = outbound(body, &self.served.ended);
        if self.served.method != "HEAD" && !matches!(status.as_u16(), 204 | 304) {
            exchange::announce(head.headers_mut(), &body);
        }
        self.served.permit = None;
        let Some(reply) = self.served.reply.take() else { return Err(Fault::new(CLOSED, "already answered").into()) };
        // An exchange that ended meanwhile takes no reply; `closed` tells.
        let _ = reply.send(Reply { head, body });
        Ok(upload.map(writer))
    }
}

fn outbound(body: Option<Vec<u8>>, ended: &Latch) -> (Option<Upload>, Outbound) {
    match body {
        Some(data) if data.is_empty() => (None, Outbound::Empty),
        Some(data) => (None, Outbound::Whole(Bytes::from(data))),
        None => {
            let (upload, body) = Outbound::stream(ended.clone());
            (Some(upload), body)
        }
    }
}
/// The hook keeps the runtime from logging a cancelled body: TS reports it where it belongs.
fn writer(upload: Upload) -> Writer {
    Writer::new(upload).on_abort(drop)
}

/// The fields of `Peer` (types.ts), one per line.
fn describe(peer: &Peer) -> String {
    match peer {
        Peer::Unix { uid, pid, accepted } => format!("unix\n{uid}\n{}\n{accepted}", pid.map_or_else(String::new, |p| p.to_string())),
        Peer::Pipe { sid } => format!("pipe\n{sid}"),
        Peer::Udp { address, key } => format!("udp\n{}\n{}\n{}", address.ip().to_canonical(), address.port(), key.as_ref().map_or_else(String::new, identity::show)),
        Peer::Stdio => "stdio".into(),
        Peer::Stream { label } => format!("stream\n{label}"),
    }
}

// ---- client ---------------------------------------------------------------------------------------------------------

#[lith::class]
#[repr(C)]
pub struct Link {
    client: Client,
}
by_value!(Link);

#[lith::methods]
impl Link {
    pub async fn connect(carrier: Carrier, stream_window: u32, connection_window: u32, keep_alive: u32, idle: u32, connect: u32) -> Result<Link, SysError> {
        let dial = carrier.dial.lock().take().ok_or_else(used)?;
        let limits = limits(stream_window, connection_window, keep_alive, idle, connect);
        let connect = match dial {
            Dial::Stream(io, peer, over) => over(io, peer),
            Dial::Other(connect) => connect,
        };
        Ok(Link { client: sys(within(limits.connect, connect(limits)).await)? })
    }
    pub fn peer(&self) -> String {
        describe(&self.client.peer())
    }
    pub fn protocol(&self) -> String {
        self.client.protocol().into()
    }
    pub fn fingerprint(&self) -> Option<String> {
        self.client.fingerprint()
    }
    /// What a path is resolved against: the authority only matters to servers that look at it.
    pub fn origin(&self) -> String {
        format!("{}://localhost", self.client.scheme())
    }
    #[lith(receiver)]
    pub fn rebind(this: Pinned<Link>, scope: &mut Scope<'_>, completion: lith::__native::StaticCompletion) -> lith::Result<Promise<()>> {
        let client = this.get(scope)?.with(scope, |l| l.client.clone())?;
        completion.scalar(scope, async move { sys(client.rebind()).map_err(lith::Error::from) })
    }
    /// 0 open, 1 closing, 2 closed
    pub fn state(&self) -> u32 {
        if self.client.ended().ended() { 2 } else { u32::from(self.client.leaving()) }
    }
    #[lith(receiver)]
    #[lith(record)]
    pub fn closed(this: Pinned<Link>, scope: &mut Scope<'_>, completion: lith::__native::StaticCompletion) -> lith::Result<Promise<End>> {
        let ended = this.get(scope)?.with(scope, |l| l.client.ended().clone())?;
        completion.record(scope, async move {
            let fault = ended.wait().await.unwrap_or_else(|| Fault::new(CLOSED, "the connection was closed"));
            Ok(End { code: fault.code.into(), message: fault.message })
        })
    }
    pub fn close(&self, force: bool) {
        self.client.close(force);
    }
    /// A request; `body` undefined: it is streamed through `upload`.
    pub fn request(&self, method: String, url: String, headers: String, body: Option<Vec<u8>>) -> Result<Call, SysError> {
        let invalid = |what: &str| SysError::from(Fault::new(INVALID, what));
        let (headers, host) = sys(exchange::from_lines(&headers))?;
        let mut uri: http::uri::Parts = url.parse::<http::Uri>().map_err(|_| invalid("invalid URL"))?.into_parts();
        if let Some(host) = host {
            uri.authority = Some(host.parse().map_err(|_| invalid("invalid host header"))?);
        }
        uri.scheme = Some(self.client.scheme().parse().map_err(|_| invalid("invalid URL"))?);
        let ended = Latch::default();
        let (upload, body) = outbound(body, &ended);
        let mut head = http::Request::new(());
        *head.method_mut() = method.parse().map_err(|_| invalid("invalid method"))?;
        *head.uri_mut() = http::Uri::from_parts(uri).map_err(|_| invalid("invalid URL"))?;
        *head.headers_mut() = headers;
        exchange::announce(head.headers_mut(), &body);
        Ok(Call { send: Some((self.client.clone(), head, body)), upload, response: Arc::default(), received: Latch::default(), cancelled: CancellationToken::new(), ended })
    }
}

/// Hands a response body over, unless the exchange was cancelled after its head came: `Call::cancel` could not reach it then.
fn publish(response: &Mutex<Option<crate::body::Incoming>>, cancelled: &CancellationToken, body: crate::body::Incoming) -> Result<(), Fault> {
    let mut response = response.lock();
    if cancelled.is_cancelled() {
        return Err(Fault::cancelled());
    }
    *response = Some(body);
    Ok(())
}

/// Why a connection ended.
#[lith::record]
pub struct End {
    code: String,
    message: String,
}

#[lith::record]
pub struct Head {
    status: u32,
    headers: String,
    /// A small body that came with the head; undefined when it is a stream.
    bytes: Option<lith::OwnedBytes>,
}

/// A request of this side.
#[lith::class]
#[repr(C)]
pub struct Call {
    send: Option<(Client, http::Request<()>, Outbound)>,
    upload: Option<Upload>,
    response: Arc<Mutex<Option<crate::body::Incoming>>>,
    /// The response body was read to its end, failed or was given up.
    received: Latch,
    cancelled: CancellationToken,
    ended: Latch,
}
by_value!(Call);

#[lith::methods]
impl Call {
    pub fn upload(&mut self) -> Option<Writer> {
        self.upload.take().map(writer)
    }
    #[lith(receiver)]
    #[lith(record)]
    pub fn head(this: Pinned<Call>, scope: &mut Scope<'_>, completion: lith::__native::StaticCompletion) -> lith::Result<Promise<Head>> {
        let (send, response, cancelled, ended) = this.get(scope)?.with_mut(scope, |c| (c.send.take(), c.response.clone(), c.cancelled.clone(), c.ended.clone()))?;
        let (client, head, body) = send.ok_or_else(|| lith::Error::Message("already sent".into()))?;
        completion.record(scope, async move {
            let answer = sys(exchange::call(client, head, body, cancelled.clone(), ended).await)?;
            let bytes = match answer.body {
                Body::Empty => Some(Vec::new()),
                Body::Whole(data) => Some(data.into()),
                Body::Stream(body) => {
                    sys(publish(&response, &cancelled, body))?;
                    None
                }
            };
            Ok(Head { status: answer.status.into(), headers: answer.headers, bytes: bytes.map(lith::OwnedBytes::from_vec) })
        })
    }
    pub fn body(&self) -> Option<Reader> {
        let body = self.response.lock().clone()?;
        Some(Reader::new(body.reader(Some(Watch { cancelled: self.cancelled.clone(), received: self.received.clone() }))))
    }
    /// Ends the exchange at both sides. A read of the response body in progress, and those after it, fail with `reason`.
    pub fn cancel(&self, reason: SendPinned<lith::Any>) {
        let body = {
            let mut response = self.response.lock();
            self.cancelled.cancel();
            response.take()
        };
        if let Some(body) = body {
            body.fail(lith::Error::Exception(reason));
        }
        self.received.end(None);
    }
    /// Settles when the request body is sent; rejects when the peer or the connection stopped it.
    #[lith(receiver)]
    pub fn sent(this: Pinned<Call>, scope: &mut Scope<'_>, completion: lith::__native::StaticCompletion) -> lith::Result<Promise<()>> {
        let ended = this.get(scope)?.with(scope, |c| c.ended.clone())?;
        completion.scalar(scope, async move { ended.wait().await.map_or(Ok(()), |fault| Err(fault.into())) })
    }
    #[lith(receiver)]
    pub fn received(this: Pinned<Call>, scope: &mut Scope<'_>, completion: lith::__native::StaticCompletion) -> lith::Result<Promise<()>> {
        let received = this.get(scope)?.with(scope, |c| c.received.clone())?;
        completion.scalar(scope, async move { received.wait().await; Ok(()) })
    }
}

/// Both ends link in the base crate alone, without the QUIC provider.
#[tokio::test]
async fn byte_stream_handles_need_only_the_base_crate() {
    let (near, far) = tokio::io::duplex(PIPE);
    let carrier = |io| Carrier::handoff(handoff::stream(io, Peer::Stdio).id()).unwrap();
    let mut listener = Acceptor::single(carrier(far)).unwrap();
    let (requests, _served) = mpsc::channel(PENDING);
    let stop = h2::Stop::default();
    let limits = Limits { connections: 1, streams: 1, ..limits(65535, 65535, 0, 10000, 10000) };
    let serve = listener.entry.take().unwrap();
    let server = tokio::spawn(serve(limits, requests, stop.clone()));
    let link = Link::connect(carrier(near), 65535, 65535, 0, 10000, 10000).await.unwrap();
    assert_eq!(link.protocol(), "h2");
    assert_eq!(link.peer(), "stdio");
    assert_eq!(link.fingerprint(), None);
    stop.force.cancel();
    assert_eq!(server.await.unwrap(), None);
}

#[test]
fn cancelled_before_publication_leaves_no_response() {
    struct Idle;
    impl crate::body::Source for Idle {
        fn poll_data(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Bytes, Fault>>> {
            Poll::Pending
        }
        fn consumed(&mut self, _: usize) {}
    }
    let response = Mutex::new(None);
    let cancelled = CancellationToken::new();
    let body = crate::body::Incoming::new(Box::new(Idle), None, 1024);
    cancelled.cancel();
    assert_eq!(publish(&response, &cancelled, body).unwrap_err().code, Fault::cancelled().code);
    assert!(response.lock().is_none());
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    async fn refused(carrier: Carrier) -> String {
        let link = tokio::time::timeout(Duration::from_secs(10), Link::connect(carrier, 65535, 65535, 0, 1000, 200)).await;
        link.expect("the limit did not hold").err().expect("nobody answers").code.to_string()
    }

    #[tokio::test]
    async fn the_connect_limit_covers_a_busy_listener_and_releases_the_carrier() {
        let path = std::env::temp_dir().join(format!("lith-http23-busy-{}.sock", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let listener = socket2::Socket::new(socket2::Domain::UNIX, socket2::Type::STREAM, None).unwrap();
        listener.bind(&socket2::SockAddr::unix(&path).unwrap()).unwrap();
        listener.listen(0).unwrap();
        let _queued = std::os::unix::net::UnixStream::connect(&path).unwrap(); // the queue holds one
        assert_eq!(refused(Carrier::local(path.to_str().unwrap().into())).await, TIMED_OUT);

        // Dialing that never comes to an answer, as a resolver that hangs.
        assert_eq!(refused(Carrier::of(Dial::Other(Box::new(|_| Box::pin(std::future::pending()))))).await, TIMED_OUT);

        let (near, mut far) = tokio::io::duplex(64 << 10);
        let dial = Dial::Stream(Box::new(near), Peer::Stdio, over_h2);
        assert_eq!(refused(Carrier::of(dial)).await, TIMED_OUT);
        std::fs::remove_file(&path).unwrap();
        // what was sent, then the end: the stream was dropped with the attempt
        tokio::time::timeout(Duration::from_secs(5), far.read_to_end(&mut Vec::new())).await.unwrap().unwrap();
    }
}
