//! HTTP/3 over QUIC, client and server.
use crate::{
    body::{RequestBodies, Source}, carrier::{Datagrams, Peer},
    exchange::{self, Later, Limits, Requests, Reset, Served, MAX_HEADER_BYTES},
    fault::{Fault, Latch, ADMISSION, CLOSED, CONNECTION, INVALID, PROTOCOL, REFUSED, RESET, TIMED_OUT, TOO_LARGE},
    h2::Stop, quic::{self, Stopped, StoppedTable}, tls, udp,
};
use ::h3::{client, error::{Code, StreamError}, server, ConnectionState};
use bytes::{Buf, Bytes};
use parking_lot::Mutex;
use quinn::{AsyncUdpSocket, ConnectionError, Endpoint, EndpointConfig, IdleTimeout, Runtime, StoppedError, TokioRuntime, TransportConfig};
use std::{future::poll_fn, io, net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, UdpSocket}, sync::Arc, task::{ready, Context, Poll}, time::Duration};
use tokio::{sync::Semaphore, time::{timeout, Instant}};
use tokio_util::{sync::CancellationToken, task::{task_tracker::TaskTrackerToken, TaskTracker}};

/// Every path carries this much (RFC 9000 §14). A path MTU of 1280 leaves little more. Nothing larger is tried.
const PACKET: u16 = 1200;
/// Taken from peers, who may send more than this side does: what fits an Ethernet frame.
const LARGEST: u16 = 1472;
/// Asked of the OS for its own sockets; it may give less.
const SOCKET_BUFFER: usize = 2 << 20;
/// Sent bytes the peer has not acknowledged yet.
const SENDING: u32 = 8 << 20;
/// How long a close may take to reach the wire.
const GOODBYE: Duration = Duration::from_millis(500);
/// h3 opens three streams of its own.
const CONTROL_STREAMS: u8 = 8;

struct Shared {
    connection: quinn::Connection,
    /// Why this side ended the connection, set before it does.
    ours: Mutex<Option<Fault>>,
    bodies: Mutex<RequestBodies>,
    stopped: StoppedTable,
    closing: quic::Closing,
    /// The key the peer proved to have.
    key: Option<tls::Fingerprint>,
}

impl Shared {
    fn new(connection: quinn::Connection, server: bool, heard: CancellationToken) -> (Arc<Self>, quic::Connection) {
        let (adapter, stopped, closing) = quic::Connection::new(connection.clone(), server, heard);
        (Arc::new(Self { key: tls::shown(&connection), connection, ours: Mutex::default(), bodies: Mutex::default(), stopped, closing }), adapter)
    }
    fn peer(&self) -> Peer {
        Peer::Udp { address: self.connection.remote_address(), key: self.key }
    }
    fn close(&self, ours: Fault) {
        self.ours.lock().get_or_insert(ours);
        self.closing.close(&self.connection, Code::H3_NO_ERROR, b"");
    }
    /// Why the connection ended.
    fn end(&self) -> Fault {
        if let Some(ours) = self.ours.lock().clone() {
            return ours;
        }
        match self.connection.close_reason() {
            Some(error) => connection_fault(&error),
            None => Fault::new(CONNECTION, "the connection broke"),
        }
    }
    fn fault(&self, error: &StreamError) -> Fault {
        match error {
            StreamError::RemoteTerminate { code } => self.stream_fault(code.value()),
            StreamError::RemoteClosing => Fault::new(REFUSED, "the peer is closing the connection"),
            StreamError::HeaderTooBig { actual_size, max_size } => Fault::new(TOO_LARGE, format!("{actual_size} bytes of headers, {max_size} are allowed")),
            StreamError::StreamError { code, reason } => Fault::new(PROTOCOL, format!("HTTP/3 stream error {code}: {reason}")),
            _ => self.end(),
        }
    }
    fn stream_fault(&self, code: u64) -> Fault {
        if self.connection.close_reason().is_some() {
            return self.end();
        }
        match Code::from(code) {
            Code::H3_REQUEST_REJECTED => Fault::new(REFUSED, "the peer refused the request without processing it"),
            Code::H3_EXCESSIVE_LOAD => Fault::new(TOO_LARGE, format!("more than {MAX_HEADER_BYTES} bytes of headers")),
            code => Fault::new(RESET, format!("the peer cancelled the exchange ({code})")),
        }
    }
    fn take_stopped(&self, id: ::h3::quic::StreamId) -> Option<Stopped> {
        self.stopped.lock().remove(&id.into_inner())
    }
}

fn connection_fault(error: &ConnectionError) -> Fault {
    match error {
        ConnectionError::TimedOut => Fault::new(TIMED_OUT, "no sign of life from the peer"),
        ConnectionError::ApplicationClosed(close) if close.error_code == quic::code(Code::H3_NO_ERROR) => Fault::new(CLOSED, "the peer closed the connection"),
        ConnectionError::ApplicationClosed(close) => Fault::new(CONNECTION, format!("the peer ended the connection with an error ({})", Code::from(close.error_code.into_inner()))),
        // TLS alerts: access_denied, certificate_required
        ConnectionError::ConnectionClosed(close) if [0x100 + 49, 0x100 + 116].contains(&u64::from(close.error_code)) => {
            Fault::new(ADMISSION, "the server does not admit this client's key")
        }
        ConnectionError::LocallyClosed => Fault::new(CLOSED, "the connection was closed"),
        other => Fault::new(CONNECTION, format!("the connection broke: {other}")),
    }
}

// ---- streams --------------------------------------------------------------------------------------------------------

enum SendHalf {
    Client(client::RequestStream<quic::Sender, Bytes>),
    Server(server::RequestStream<quic::Sender, Bytes>),
}
macro_rules! half {
    ($half:expr, $stream:ident => $work:expr) => {
        match $half {
            SendHalf::Client($stream) => $work,
            SendHalf::Server($stream) => $work,
        }
    };
}

pub(crate) struct Sender {
    stream: SendHalf,
    stopped: Option<Stopped>,
    shared: Arc<Shared>,
    /// Keeps the client's connection until the exchange is over.
    _alive: Option<Arc<Alive>>,
}

impl Sender {
    /// With `end`, resolves when the peer has acknowledged everything.
    pub async fn send(&mut self, data: Bytes, end: bool) -> Result<(), Fault> {
        if !data.is_empty() {
            half!(&mut self.stream, s => s.send_data(data).await).map_err(|e| self.shared.fault(&e))?;
        }
        if end {
            half!(&mut self.stream, s => s.finish().await).map_err(|e| self.shared.fault(&e))?;
            if let Some(fault) = self.outcome().await {
                return Err(fault);
            }
        }
        Ok(())
    }
    async fn outcome(&mut self) -> Option<Fault> {
        let result = match &mut self.stopped {
            Some(stopped) => stopped.await,
            None => Ok(None),
        };
        self.stopped = None;
        match result {
            Ok(None) => None,
            Ok(Some(code)) => Some(self.shared.stream_fault(code.into_inner())),
            Err(StoppedError::ConnectionLost(_) | StoppedError::ZeroRttRejected) => Some(self.shared.end()),
        }
    }
    pub async fn stopped(&mut self) -> Fault {
        match self.outcome().await {
            Some(fault) => fault,
            // not before `finish`
            None => std::future::pending().await,
        }
    }
    pub fn reset(mut self, why: Reset) {
        let code = match why {
            Reset::Cancel => Code::H3_REQUEST_CANCELLED,
            Reset::Internal => Code::H3_INTERNAL_ERROR,
        };
        half!(&mut self.stream, s => s.stop_stream(code));
    }
}

enum RecvHalf {
    Client(client::RequestStream<quic::Receiver, Bytes>),
    Server(server::RequestStream<quic::Receiver, Bytes>),
}

struct Receiver {
    stream: RecvHalf,
    shared: Arc<Shared>,
    _alive: Option<Arc<Alive>>,
    /// A server's request body that is still being read holds a graceful shutdown.
    _draining: Option<TaskTrackerToken>,
}

impl Source for Receiver {
    fn poll_data(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Bytes, Fault>>> {
        fn whole(data: Option<impl Buf>) -> Option<Bytes> {
            data.map(|mut d| d.copy_to_bytes(d.remaining()))
        }
        loop {
            let next = match &mut self.stream {
                RecvHalf::Client(s) => ready!(s.poll_recv_data(cx)).map(whole),
                RecvHalf::Server(s) => ready!(s.poll_recv_data(cx)).map(whole),
            };
            return Poll::Ready(match next {
                Ok(Some(data)) if data.is_empty() => continue,
                Ok(data) => data.map(Ok),
                Err(error) => Some(Err(self.shared.fault(&error))),
            });
        }
    }
    /// quinn opens the window as h3 takes the data, which it does piece by piece as it is read here.
    fn consumed(&mut self, _: usize) {}
}

pub(crate) struct Responder {
    stream: server::RequestStream<quic::Sender, Bytes>,
    stopped: Option<Stopped>,
    shared: Arc<Shared>,
}

impl Responder {
    pub async fn stopped(&mut self) -> Fault {
        let result = match &mut self.stopped {
            Some(stopped) => stopped.await,
            None => std::future::pending().await,
        };
        self.stopped = None;
        match result {
            Ok(Some(code)) => self.shared.stream_fault(code.into_inner()),
            _ => self.shared.end(),
        }
    }
    pub async fn head(mut self, head: http::Response<()>, end: bool) -> Result<exchange::Sender, Fault> {
        self.stream.send_response(head).await.map_err(|e| self.shared.fault(&e))?;
        let mut sender = Sender { stream: SendHalf::Server(self.stream), stopped: self.stopped, shared: self.shared, _alive: None };
        if end {
            sender.send(Bytes::new(), true).await?;
        }
        Ok(Box::new(sender))
    }
    pub fn reset(mut self, _: Reset) {
        self.stream.stop_stream(Code::H3_INTERNAL_ERROR);
    }
}

pub(crate) struct Response {
    stream: client::RequestStream<quic::Receiver, Bytes>,
    shared: Arc<Shared>,
    alive: Arc<Alive>,
}

impl Response {
    pub async fn head(mut self) -> Result<(http::response::Parts, Box<dyn Source>), Fault> {
        let (head, ()) = self.stream.recv_response().await.map_err(|e| self.shared.fault(&e))?.into_parts();
        Ok((head, Box::new(Receiver { stream: RecvHalf::Client(self.stream), shared: self.shared, _alive: Some(self.alive), _draining: None })))
    }
}

// ---- endpoints ------------------------------------------------------------------------------------------------------

pub(crate) fn transport(limits: &Limits) -> Arc<TransportConfig> {
    let mut config = TransportConfig::default();
    config.initial_mtu(PACKET).min_mtu(PACKET).mtu_discovery_config(None)
        .stream_receive_window(limits.stream_window.into())
        .receive_window(limits.connection_window.into())
        .send_window(u64::from(limits.connection_window.min(SENDING)))
        .max_concurrent_bidi_streams(limits.streams.into())
        .max_concurrent_uni_streams(CONTROL_STREAMS.into())
        .datagram_receive_buffer_size(None)
        .keep_alive_interval(Some(limits.keep_alive).filter(|k| !k.is_zero()))
        .max_idle_timeout(IdleTimeout::try_from(limits.idle).ok());
    Arc::new(config)
}

fn bound(carrier: Option<Arc<dyn Datagrams>>, bind: SocketAddr) -> Result<Arc<dyn AsyncUdpSocket>, Fault> {
    match carrier {
        Some(carrier) => Ok(Arc::new(udp::Socket(carrier))),
        None => os_socket(bind).and_then(|socket| TokioRuntime.wrap_udp_socket(socket)).map_err(|e| Fault::os(&e, &format!("bind {bind}"))),
    }
}
fn endpoint(socket: Arc<dyn AsyncUdpSocket>) -> Result<Endpoint, Fault> {
    let mut config = EndpointConfig::default();
    // quinn keeps room for 32 of the largest packets, times what the OS joins: 2 MB and more at its default of 64 KiB
    config.max_udp_payload_size(LARGEST).map_err(|e| Fault::new(INVALID, format!("QUIC: {e}")))?;
    Endpoint::new_with_abstract_socket(config, None, socket, Arc::new(TokioRuntime)).map_err(|e| Fault::os(&e, "QUIC"))
}

fn os_socket(bind: SocketAddr) -> io::Result<UdpSocket> {
    let socket = UdpSocket::bind(bind)?;
    let options = socket2::SockRef::from(&socket);
    let _ = options.set_recv_buffer_size(SOCKET_BUFFER);
    let _ = options.set_send_buffer_size(SOCKET_BUFFER);
    Ok(socket)
}
fn any_port(like: SocketAddr) -> SocketAddr {
    let ip = if like.is_ipv4() { IpAddr::from(Ipv4Addr::UNSPECIFIED) } else { Ipv6Addr::UNSPECIFIED.into() };
    (ip, 0).into()
}

// ---- client ---------------------------------------------------------------------------------------------------------

type SendRequest = client::SendRequest<quic::Opener, Bytes>;
/// h3 closes the connection when the last `SendRequest` is gone. Every exchange holds this, so a graceful close happens
/// after the last one.
struct Alive(Mutex<SendRequest>);

pub(crate) struct Target {
    pub host: String,
    pub port: u16,
    pub pinned: Option<tls::Fingerprint>,
    /// Certificate and private key.
    pub identity: Option<(Vec<u8>, Vec<u8>)>,
    pub socket: Option<Arc<dyn Datagrams>>,
}

#[derive(Clone)]
pub(crate) struct Client(Arc<ClientState>);
struct ClientState {
    requests: Mutex<Option<Arc<Alive>>>,
    shared: Arc<Shared>,
    endpoint: Endpoint,
    /// The carrier was given: only its maker can move it.
    fixed: bool,
    fingerprint: tls::Fingerprint,
    ended: Latch,
    force: CancellationToken,
}

/// Start the clock before lookup. Each attempt shares the remaining time with the addresses still to come.
async fn address_attempts(limit: Duration, lookup: impl std::future::Future<Output = Result<Vec<SocketAddr>, Fault>>)
    -> Result<(Instant, impl Iterator<Item = (SocketAddr, Instant)>), Fault> {
    let deadline = Instant::now() + limit;
    let addresses = lookup.await?;
    let count = addresses.len();
    let attempts = addresses.into_iter().enumerate().map(move |(i, address)| {
        let now = Instant::now();
        let left = deadline.saturating_duration_since(now) / u32::try_from(count - i).unwrap_or(1);
        (address, now + left)
    });
    Ok((deadline, attempts))
}

impl Client {
    pub async fn connect(target: Target, limits: &Limits) -> Result<Self, Fault> {
        let Target { host, port, pinned, identity, socket } = target;
        let fixed = socket.is_some();
        let (deadline, attempts) = address_attempts(limits.connect, async {
            match host.trim_matches(['[', ']']).parse::<IpAddr>() {
                Ok(ip) => Ok(vec![(ip, port).into()]),
                Err(_) if fixed => Err(Fault::new(INVALID, "a carrier that was handed over needs an IP address")),
                Err(_) => tokio::net::lookup_host((host.as_str(), port)).await.map(|addrs| addrs.collect()).map_err(|e| Fault::new("E_DNS", format!("{host}: {e}"))),
            }
        }).await?;
        let (crypto, seen) = tls::client(pinned, identity)?;
        let mut config = quinn::ClientConfig::new(crypto);
        config.transport_config(transport(limits));
        let mut failure = Fault::new("E_DNS", format!("{host}: no addresses"));
        for (address, until) in attempts {
            // an address this machine cannot reach (no IPv6, say) leaves the others their turn
            let started = bound(socket.clone(), any_port(address)).and_then(endpoint).and_then(|endpoint| {
                let connecting = endpoint.connect_with(config.clone(), address, tls::NAME).map_err(|e| Fault::new(INVALID, format!("connect {address}: {e}")))?;
                Ok((endpoint, connecting))
            });
            let (endpoint, connecting) = match started {
                Ok(started) => started,
                Err(fault) => { failure = fault; continue }
            };
            failure = match tokio::time::timeout_at(until, connecting).await {
                Ok(Ok(connection)) => {
                    let Some(fingerprint) = *seen.lock() else { return Err(Fault::new(PROTOCOL, "the server showed no certificate")) };
                    return Self::start(connection, endpoint, fixed, fingerprint, deadline).await;
                }
                Ok(Err(error)) => match (pinned, *seen.lock()) {
                    (Some(pinned), Some(seen)) if pinned != seen => return Err(tls::mismatch(&pinned, &seen)),
                    _ => connection_fault(&error),
                },
                Err(_) => Fault::new(TIMED_OUT, format!("{address} did not answer within {} ms", limits.connect.as_millis())),
            };
        }
        Err(failure)
    }

    async fn start(connection: quinn::Connection, endpoint: Endpoint, fixed: bool, fingerprint: tls::Fingerprint, deadline: tokio::time::Instant) -> Result<Self, Fault> {
        let heard = CancellationToken::new();
        let (shared, adapter) = Shared::new(connection, false, heard.clone());
        let (mut driver, requests) = client::builder().max_field_section_size(MAX_HEADER_BYTES as u64).send_grease(false)
            .build(adapter).await.map_err(|_| shared.end())?;
        // The server judges this side's key after the handshake is complete here. That it goes on is its consent.
        tokio::select! {
            biased;
            () = heard.cancelled() => {}
            _ = poll_fn(|cx| driver.poll_close(cx)) => return Err(shared.end()),
            () = tokio::time::sleep_until(deadline) => return Err(Fault::new(TIMED_OUT, "the server went silent after the handshake")),
        }
        let (ended, force) = (Latch::default(), CancellationToken::new());
        let state = ClientState {
            requests: Mutex::new(Some(Arc::new(Alive(Mutex::new(requests))))),
            shared: shared.clone(), endpoint, fixed, fingerprint, ended: ended.clone(), force: force.clone(),
        };
        tokio::spawn(async move {
            tokio::select! {
                biased;
                () = force.cancelled() => shared.close(Fault::new(CLOSED, "the connection was closed")),
                _ = poll_fn(|cx| driver.poll_close(cx)) => {}
            }
            drop(driver);
            said_goodbye(&shared).await;
            ended.end(Some(shared.end()));
        });
        Ok(Self(Arc::new(state)))
    }

    pub async fn open(&self, head: http::Request<()>, end: bool) -> Result<(Sender, Response), Fault> {
        let shared = &self.0.shared;
        let alive = self.0.requests.lock().clone();
        let Some(alive) = alive else { return Err(self.0.ended.fault().unwrap_or_else(|| Fault::new(CLOSED, "the connection is closed"))) };
        let mut requests = alive.0.lock().clone();
        let stream = requests.send_request(head).await.map_err(|e| shared.fault(&e))?;
        let stopped = shared.take_stopped(stream.id());
        let (mut send, recv) = stream.split();
        if end {
            send.finish().await.map_err(|e| shared.fault(&e))?;
        }
        Ok((
            Sender { stream: SendHalf::Client(send), stopped, shared: shared.clone(), _alive: Some(alive.clone()) },
            Response { stream: recv, shared: shared.clone(), alive },
        ))
    }
    pub fn leaving(&self) -> bool {
        self.0.requests.lock().as_ref().is_none_or(|alive| alive.0.lock().is_closing())
    }
    pub fn ended(&self) -> &Latch {
        &self.0.ended
    }
    pub fn close(&self, force: bool) {
        self.0.requests.lock().take();
        if force {
            self.0.force.cancel();
        }
    }
    pub fn fingerprint(&self) -> String {
        tls::show(&self.0.fingerprint)
    }
    pub fn peer(&self) -> Peer {
        self.0.shared.peer()
    }
    pub fn rebind(&self) -> Result<(), Fault> {
        let state = &self.0;
        if state.fixed {
            return Err(Fault::new(INVALID, "a carrier that was handed over moves by itself"));
        }
        let bind = any_port(state.shared.connection.remote_address());
        os_socket(bind).and_then(|socket| state.endpoint.rebind(socket)).map_err(|e| Fault::os(&e, "rebind"))
    }
}

/// Waits until the peer was told that the connection is closed, if it is to be told.
async fn said_goodbye(shared: &Shared) {
    let sent = async {
        if matches!(shared.connection.closed().await, ConnectionError::LocallyClosed) {
            while !shared.closing.told(&shared.connection) {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        }
    };
    let _ = timeout(GOODBYE, sent).await;
}

// ---- server ---------------------------------------------------------------------------------------------------------

pub(crate) struct Listener {
    endpoint: Endpoint,
    /// Cancelled once the endpoint, dropped, has closed its socket.
    released: CancellationToken,
    failure: Arc<Mutex<Option<Fault>>>,
    crypto: Arc<quinn::crypto::rustls::QuicServerConfig>,
    clients: tls::Admission,
}

impl Listener {
    pub fn bind(socket: Option<Arc<dyn Datagrams>>, bind: SocketAddr, certificate: Vec<u8>, private_key: Vec<u8>, clients: tls::Admission) -> Result<Self, Fault> {
        let crypto = tls::server(certificate, private_key, clients.clone())?;
        let (socket, failure) = udp::Listening::new(bound(socket, bind)?).map_err(|e| Fault::os(&e, "local address"))?;
        let (socket, released) = udp::Held::new(socket);
        Ok(Self { endpoint: endpoint(socket)?, released, failure, crypto, clients })
    }
    pub fn address(&self) -> Result<SocketAddr, Fault> {
        self.endpoint.local_addr().map_err(|e| Fault::os(&e, "local address"))
    }

    /// Accepts until the socket fails or the server stops, then waits for the connections and until
    /// the port is free. Returns the socket's failure.
    pub async fn serve(self, limits: Limits, requests: Requests, stop: Stop) -> Option<Fault> {
        let mut config = quinn::ServerConfig::with_crypto(self.crypto);
        config.transport_config(transport(&limits));
        // handshakes nobody took yet
        config.max_incoming(limits.connections);
        self.endpoint.set_server_config(Some(config));
        let connections = TaskTracker::new();
        let room = Arc::new(Semaphore::new(limits.connections));
        let failure = loop {
            let incoming = tokio::select! {
                biased;
                () = stop.force.cancelled() => break None,
                () = stop.drain.cancelled() => break None,
                incoming = self.endpoint.accept() => incoming,
            };
            let Some(incoming) = incoming else { break Some(self.failure.lock().take().unwrap_or_else(|| Fault::new(CONNECTION, "the socket failed"))) };
            let Ok(place) = room.clone().try_acquire_owned() else {
                incoming.refuse();
                continue;
            };
            let (requests, stop, clients) = (requests.clone(), stop.clone(), self.clients.clone());
            connections.spawn(async move {
                let _place = place;
                connection(incoming, limits, requests, stop, clients).await;
            });
        };
        // new clients are refused from here on
        self.endpoint.set_server_config(None);
        connections.close();
        connections.wait().await;
        self.endpoint.close(quic::code(Code::H3_NO_ERROR), b"");
        drop(self.endpoint);
        self.released.cancelled().await;
        failure
    }
}

async fn connection(incoming: quinn::Incoming, limits: Limits, requests: Requests, stop: Stop, clients: tls::Admission) {
    let deadline = tokio::time::Instant::now() + limits.connect;
    let Ok(connecting) = incoming.accept() else { return };
    let connection = tokio::select! {
        () = stop.force.cancelled() => return,
        () = stop.drain.cancelled() => return,
        done = tokio::time::timeout_at(deadline, connecting) => match done {
            Ok(Ok(connection)) => connection,
            _ => return,
        },
    };
    let (shared, adapter) = Shared::new(connection, true, CancellationToken::new());
    let client = clients.register(shared.connection.stable_id(), shared.key);
    // Force and revocation also interrupt control-stream setup and a blocked GOAWAY.
    // Record the reason before dropping HTTP/3, which can itself close the connection.
    {
        let serving = serve_http(&shared, adapter, limits, &requests, &stop.drain, deadline);
        tokio::pin!(serving);
        tokio::select! {
            biased;
            () = stop.force.cancelled() => shared.close(Fault::new(CLOSED, "the server was closed")),
            () = client.revoked.cancelled() => shared.close(Fault::new(CLOSED, "the client is no longer admitted")),
            () = requests.closed() => shared.close(Fault::new(CLOSED, "the server was closed")),
            _ = shared.connection.closed() => {}
            () = &mut serving => {}
        }
    }
    // A retained receive stream would keep the listener's socket alive even after QUIC has closed.
    shared.bodies.lock().close(shared.end());
    said_goodbye(&shared).await;
}

async fn serve_http(shared: &Arc<Shared>, adapter: quic::Connection, limits: Limits, requests: &Requests, drain: &CancellationToken, deadline: tokio::time::Instant) {
    let mut builder = server::builder();
    builder.max_field_section_size(MAX_HEADER_BYTES as u64).send_grease(false);
    let mut http = tokio::select! {
        biased;
        () = drain.cancelled() => return shared.close(Fault::new(CLOSED, "the server was closed")),
        () = tokio::time::sleep_until(deadline) => return shared.close(Fault::new(TIMED_OUT, "HTTP/3 setup timed out")),
        built = builder.build(adapter) => match built {
            Ok(http) => http,
            Err(_) => return,
        },
    };
    let streams = Arc::new(Semaphore::new(limits.streams as usize));
    let exchanges = TaskTracker::new();
    let mut draining = false;
    loop {
        // A request is taken from the connection only when a handler may start.
        let next = async {
            let permit = streams.clone().acquire_owned().await.ok()?;
            Some((http.accept().await, permit))
        };
        let (accepted, permit) = tokio::select! {
            biased;
            () = drain.cancelled(), if !draining => {
                draining = true;
                let _ = http.shutdown(0).await;
                exchanges.close();
                continue;
            }
            () = exchanges.wait(), if draining => break,
            next = next => match next {
                Some(next) => next,
                None => break,
            },
        };
        let Ok(Some(resolver)) = accepted else { break };
        let (shared, requests, draining) = (shared.clone(), requests.clone(), exchanges.token());
        exchanges.spawn(async move {
            // a head that stops half way would keep its place, and a shutdown waiting, for as long as the connection lives
            let Ok(Ok((head, stream))) = timeout(limits.connect, resolver.resolve_request()).await else { return };
            let stopped = shared.take_stopped(stream.id());
            let (send, recv) = stream.split();
            let source = Box::new(Receiver { stream: RecvHalf::Server(recv), shared: shared.clone(), _alive: None, _draining: Some(draining) });
            let peer = shared.peer();
            let responder = Box::new(Responder { stream: send, stopped, shared: shared.clone() });
            let (head, ()) = head.into_parts();
            Served::dispatch(head, "https", source, responder, peer, permit, &limits, requests, |body| {
                shared.bodies.lock().track(body);
            }).await;
        });
    }
}

// ---- what exchange.rs sees ------------------------------------------------------------------------------------------

impl exchange::SendBody for Sender {
    fn send(&mut self, data: Bytes, end: bool) -> Later<'_, Result<(), Fault>> {
        Box::pin(self.send(data, end))
    }
    fn stopped(&mut self) -> Later<'_, Fault> {
        Box::pin(self.stopped())
    }
    fn reset(self: Box<Self>, why: Reset) {
        (*self).reset(why);
    }
}
impl exchange::Respond for Responder {
    fn stopped(&mut self) -> Later<'_, Fault> {
        Box::pin(self.stopped())
    }
    fn head(self: Box<Self>, head: http::Response<()>, end: bool) -> Later<'static, Result<exchange::Sender, Fault>> {
        Box::pin((*self).head(head, end))
    }
    fn reset(self: Box<Self>, why: Reset) {
        (*self).reset(why);
    }
}
impl exchange::Await for Response {
    fn head(self: Box<Self>) -> Later<'static, Result<(http::response::Parts, Box<dyn Source>), Fault>> {
        Box::pin((*self).head())
    }
}
impl exchange::Connection for Client {
    fn ended(&self) -> &Latch {
        self.ended()
    }
    fn leaving(&self) -> bool {
        self.leaving()
    }
    fn close(&self, force: bool) {
        self.close(force);
    }
    fn open(&self, head: http::Request<()>, end: bool) -> Later<'_, Result<(exchange::Sender, exchange::Response), Fault>> {
        Box::pin(async move {
            let (sender, response) = self.open(head, end).await?;
            Ok((Box::new(sender) as exchange::Sender, Box::new(response) as exchange::Response))
        })
    }
    fn protocol(&self) -> &'static str {
        "h3"
    }
    fn scheme(&self) -> &'static str {
        "https"
    }
    fn peer(&self) -> Peer {
        self.peer()
    }
    fn fingerprint(&self) -> Option<String> {
        Some(self.fingerprint())
    }
    fn rebind(&self) -> Result<(), Fault> {
        self.rebind()
    }
}

#[cfg(test)]
#[tokio::test(start_paused = true)]
async fn slow_lookup_leaves_time_for_the_second_address() {
    let start = Instant::now();
    let (deadline, mut attempts) = address_attempts(Duration::from_secs(1), async {
        tokio::time::advance(Duration::from_millis(600)).await;
        Ok(vec![(Ipv4Addr::LOCALHOST, 1).into(), (Ipv4Addr::LOCALHOST, 2).into()])
    }).await.unwrap();
    assert_eq!(deadline - start, Duration::from_secs(1));
    let (_, first) = attempts.next().unwrap();
    assert_eq!(first - start, Duration::from_millis(800));
    tokio::time::advance(first - Instant::now()).await;
    assert_eq!(attempts.next().unwrap().1 - Instant::now(), Duration::from_millis(200));
}
