//! HTTP/2 over a byte stream, client and server.
use crate::{
    body::Source, carrier::{Accept, ByteStream, Peer},
    exchange::{self, Later, Limits, Requests, Reset, Served, MAX_HEADER_BYTES},
    fault::{Fault, Latch, CLOSED, CONNECTION, INVALID, PROTOCOL, REFUSED, RESET, TIMED_OUT},
    patience::Patience,
};
use ::h2::{client, server, Ping, PingPong, Reason, RecvStream, SendStream};
use bytes::Bytes;
use parking_lot::Mutex;
use std::{future::poll_fn, io, pin::Pin, sync::{atomic::{AtomicBool, Ordering}, Arc}, task::{ready, Context, Poll}, time::Duration};
use tokio::{io::{AsyncRead, AsyncWrite, ReadBuf}, sync::Semaphore, time::timeout};
use tokio_util::{sync::CancellationToken, task::TaskTracker};

/// Written but not yet sent bytes h2 keeps for one stream.
const SEND_BUFFER: usize = 128 << 10;
/// What small DATA frames that nobody has read yet may add up to, at up to 256 a frame: 262144 frames of a few bytes. h2
/// gives up the whole connection beyond it, and its default of 16384 is within reach of a paused terminal.
const SMALL_FRAMES: usize = 64 << 20;
/// How long a forced close may take to tell the peer.
const GOODBYE: Duration = Duration::from_millis(500);

/// What the tasks of one connection share.
#[derive(Default)]
struct Shared {
    /// Why this side ended the connection, set before it does.
    ours: Mutex<Option<Fault>>,
    /// The peer announced an orderly end.
    leaving: AtomicBool,
}

impl Shared {
    fn fault(&self, error: &::h2::Error) -> Fault {
        if let Some(ours) = self.ours.lock().clone() {
            return ours;
        }
        let reason = error.reason().map_or_else(String::new, |r| format!(" ({r})"));
        if error.is_reset() {
            return match error.reason() {
                Some(Reason::REFUSED_STREAM) => Fault::new(REFUSED, "the peer refused the request without processing it"),
                _ if error.is_remote() => Fault::new(RESET, format!("the peer cancelled the exchange{reason}")),
                _ => Fault::new(PROTOCOL, format!("HTTP/2 stream error{reason}")),
            };
        }
        if error.is_go_away() {
            return match error.reason() {
                Some(Reason::NO_ERROR) => Fault::new(REFUSED, "the peer is closing the connection and did not process the request"),
                _ if error.is_remote() => Fault::new(CONNECTION, format!("the peer ended the connection with an error{reason}")),
                _ => Fault::new(PROTOCOL, format!("HTTP/2 connection error{reason}")),
            };
        }
        if self.leaving.load(Ordering::Acquire) {
            return Fault::new(CLOSED, "the peer closed the connection");
        }
        Fault::new(CONNECTION, format!("the connection broke: {error}"))
    }
    /// What `poll_reset` found: a bare reason, or how the connection ended.
    fn stream_fault(&self, reason: Result<Reason, ::h2::Error>) -> Fault {
        if let Some(ours) = self.ours.lock().clone() {
            return ours;
        }
        match reason {
            Ok(Reason::REFUSED_STREAM) => Fault::new(REFUSED, "the peer refused the request without processing it"),
            Ok(reason) => Fault::new(RESET, format!("the peer cancelled the exchange ({reason})")),
            Err(error) => self.fault(&error),
        }
    }
}

// ---- streams --------------------------------------------------------------------------------------------------------

pub(crate) struct Sender {
    stream: SendStream<Bytes>,
    shared: Arc<Shared>,
}

impl Sender {
    pub async fn send(&mut self, mut data: Bytes, end: bool) -> Result<(), Fault> {
        while !data.is_empty() {
            self.stream.reserve_capacity(data.len());
            while self.stream.capacity() == 0 {
                match poll_fn(|cx| self.stream.poll_capacity(cx)).await {
                    Some(Ok(_)) => {}
                    Some(Err(error)) => return Err(self.shared.fault(&error)),
                    None => return Err(self.stopped().await),
                }
            }
            let piece = data.split_to(self.stream.capacity().min(data.len()));
            let last = end && data.is_empty();
            if self.stream.send_data(piece, last).is_err() {
                return Err(self.stopped().await);
            }
            if last {
                return Ok(());
            }
        }
        if end && self.stream.send_data(Bytes::new(), true).is_err() {
            return Err(self.stopped().await);
        }
        Ok(())
    }
    pub async fn stopped(&mut self) -> Fault {
        let reason = poll_fn(|cx| self.stream.poll_reset(cx)).await;
        self.shared.stream_fault(reason)
    }
    pub fn reset(mut self, why: Reset) {
        self.stream.send_reset(code(why));
    }
}

fn code(why: Reset) -> Reason {
    match why {
        Reset::Cancel => Reason::CANCEL,
        Reset::Internal => Reason::INTERNAL_ERROR,
    }
}

struct Receiver {
    stream: RecvStream,
    shared: Arc<Shared>,
}

impl Source for Receiver {
    fn poll_data(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Bytes, Fault>>> {
        loop {
            match ready!(self.stream.poll_data(cx)) {
                Some(Ok(data)) if data.is_empty() => {}
                Some(Ok(data)) => return Poll::Ready(Some(Ok(data))),
                Some(Err(error)) => return Poll::Ready(Some(Err(self.shared.fault(&error)))),
                None => return Poll::Ready(None),
            }
        }
    }
    fn consumed(&mut self, n: usize) {
        let _ = self.stream.flow_control().release_capacity(n);
    }
}

pub(crate) struct Responder {
    respond: server::SendResponse<Bytes>,
    shared: Arc<Shared>,
}

impl Responder {
    pub async fn stopped(&mut self) -> Fault {
        let reason = poll_fn(|cx| self.respond.poll_reset(cx)).await;
        self.shared.stream_fault(reason)
    }
    pub async fn head(mut self, head: http::Response<()>, end: bool) -> Result<exchange::Sender, Fault> {
        match self.respond.send_response(head, end) {
            Ok(stream) => Ok(Box::new(Sender { stream, shared: self.shared })),
            Err(error) => Err(self.shared.fault(&error)),
        }
    }
    pub fn reset(mut self, why: Reset) {
        self.respond.send_reset(code(why));
    }
}

pub(crate) struct Response {
    future: client::ResponseFuture,
    shared: Arc<Shared>,
}

impl Response {
    pub async fn head(self) -> Result<(http::response::Parts, Box<dyn Source>), Fault> {
        let (head, stream) = self.future.await.map_err(|e| self.shared.fault(&e))?.into_parts();
        Ok((head, Box::new(Receiver { stream, shared: self.shared })))
    }
}

// ---- liveness -------------------------------------------------------------------------------------------------------

/// Pings the peer; resolves when it has been silent for too long.
async fn watch(mut pings: PingPong, limits: Limits) -> Fault {
    loop {
        tokio::time::sleep(limits.keep_alive).await;
        match timeout(limits.idle, pings.ping(Ping::opaque())).await {
            Ok(Ok(_)) => {}
            // the connection's own future reports this
            Ok(Err(_)) => std::future::pending().await,
            Err(_) => return Fault::new(TIMED_OUT, format!("no answer from the peer for {} ms", limits.idle.as_millis())),
        }
    }
}

// ---- client ---------------------------------------------------------------------------------------------------------

#[derive(Clone)]
pub struct Client(Arc<ClientState>);
struct ClientState {
    peer: Peer,
    requests: Mutex<Option<client::SendRequest<Bytes>>>,
    shared: Arc<Shared>,
    ended: Latch,
    force: CancellationToken,
}

impl Drop for ClientState {
    fn drop(&mut self) {
        // Streams in progress keep the connection; the last one ending closes it.
        self.requests.lock().take();
    }
}

impl Client {
    /// Resolves once the peer has answered in HTTP/2.
    pub async fn connect(io: ByteStream, peer: Peer, limits: &Limits) -> Result<Self, Fault> {
        let shared = Arc::new(Shared::default());
        let io = Tap { io, shared: shared.clone(), head: [0; 9], have: 0, skip: 0 };
        let ended = Latch::default();
        let force = CancellationToken::new();
        let opening = async {
            let (requests, mut connection) = client::Builder::new()
                .initial_window_size(limits.stream_window)
                .initial_connection_window_size(limits.connection_window)
                .max_header_list_size(MAX_HEADER_BYTES as u32)
                .max_send_buffer_size(SEND_BUFFER)
                .data_frame_budget(SMALL_FRAMES)
                .enable_push(false)
                .handshake::<_, Bytes>(io).await.map_err(|e| shared.fault(&e))?;
            let mut pings = connection.ping_pong().ok_or_else(|| Fault::new(PROTOCOL, "no ping"))?;
            tokio::select! {
                biased;
                done = &mut connection => return Err(match done {
                    Ok(()) => Fault::new(CONNECTION, "the peer closed the stream before it answered"),
                    Err(e) => shared.fault(&e),
                }),
                pong = pings.ping(Ping::opaque()) => pong.map_err(|e| shared.fault(&e))?,
            };
            Ok((requests, connection, pings))
        };
        let (requests, connection, pings) = timeout(limits.connect, opening).await
            .map_err(|_| Fault::new(TIMED_OUT, format!("the peer did not answer within {} ms", limits.connect.as_millis())))??;
        let state = Arc::new(ClientState { peer, requests: Mutex::new(Some(requests)), shared: shared.clone(), ended: ended.clone(), force: force.clone() });
        let limits = *limits;
        // The task must not keep the state: dropping the last handle is how an unreachable connection closes.
        tokio::spawn(async move {
            let outcome = tokio::select! {
                biased;
                () = force.cancelled() => None,
                done = connection => Some(done),
                fault = watch(pings, limits), if !limits.keep_alive.is_zero() => {
                    *shared.ours.lock() = Some(fault);
                    None
                }
            };
            let ours = shared.ours.lock().clone();
            ended.end(Some(match (ours, outcome) {
                (Some(ours), _) => ours,
                (None, Some(Err(e))) => shared.fault(&e),
                (None, Some(Ok(()))) if !shared.leaving.load(Ordering::Acquire) => Fault::new(CONNECTION, "the byte stream ended"),
                _ => Fault::new(CLOSED, "the peer closed the connection"),
            }));
        });
        Ok(Self(state))
    }

    pub(crate) async fn open(&self, head: http::Request<()>, end: bool) -> Result<(Sender, Response), Fault> {
        let requests = self.0.requests.lock().clone();
        let Some(requests) = requests else { return Err(self.closed()) };
        let mut requests = requests.ready().await.map_err(|e| self.refused(&e))?;
        let (future, stream) = requests.send_request(head, end).map_err(|e| self.refused(&e))?;
        let shared = self.0.shared.clone();
        Ok((Sender { stream, shared: shared.clone() }, Response { future, shared }))
    }
    fn closed(&self) -> Fault {
        self.0.ended.fault().unwrap_or_else(|| Fault::new(CLOSED, "the connection is closed"))
    }
    /// The request did not get out.
    fn refused(&self, error: &::h2::Error) -> Fault {
        match self.0.ended.fault() {
            Some(fault) => fault,
            None if self.0.shared.leaving.load(Ordering::Acquire) => Fault::new(REFUSED, "the peer is closing the connection"),
            None => self.0.shared.fault(error),
        }
    }
    pub fn leaving(&self) -> bool {
        self.0.shared.leaving.load(Ordering::Acquire) || self.0.requests.lock().is_none()
    }
    pub fn ended(&self) -> &Latch {
        &self.0.ended
    }
    pub fn close(&self, force: bool) {
        let ours = Fault::new(CLOSED, "the connection was closed");
        if force {
            self.0.shared.ours.lock().get_or_insert(ours);
            self.0.requests.lock().take();
            self.0.force.cancel();
        } else if let Some(last) = self.0.requests.lock().take() {
            // Exchanges in progress still report what happens to them; only the connection's own end is ours.
            // Said before the last handle goes: the connection may end at once, on another thread.
            self.0.shared.leaving.store(true, Ordering::Release);
            drop(last);
        }
    }
}

/// Notices the peer's GOAWAY, which h2 does not report as long as it carries no error: with it the end of the byte
/// stream is an orderly close, without it the peer died.
struct Tap {
    io: ByteStream,
    shared: Arc<Shared>,
    head: [u8; 9],
    have: usize,
    skip: usize,
}

impl Tap {
    fn scan(&mut self, mut bytes: &[u8]) {
        while let [first, rest @ ..] = bytes {
            if self.skip > 0 {
                let n = self.skip.min(bytes.len());
                self.skip -= n;
                bytes = &bytes[n..];
                continue;
            }
            self.head[self.have] = *first;
            self.have += 1;
            bytes = rest;
            if self.have == self.head.len() {
                self.have = 0;
                self.skip = usize::from(self.head[0]) << 16 | usize::from(self.head[1]) << 8 | usize::from(self.head[2]);
                if self.head[3] == 7 {
                    self.shared.leaving.store(true, Ordering::Release);
                }
            }
        }
    }
}
impl AsyncRead for Tap {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let before = buf.filled().len();
        ready!(Pin::new(&mut self.io).poll_read(cx, buf))?;
        self.scan(&buf.filled()[before..]);
        Poll::Ready(Ok(()))
    }
}
impl AsyncWrite for Tap {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.io).poll_write(cx, data)
    }
    fn poll_write_vectored(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[io::IoSlice<'_>]) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.io).poll_write_vectored(cx, data)
    }
    fn is_write_vectored(&self) -> bool {
        self.io.is_write_vectored()
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.io).poll_shutdown(cx)
    }
}

// ---- server ---------------------------------------------------------------------------------------------------------

/// How a server is told to stop: `drain` lets exchanges finish, `force` does not.
#[derive(Clone, Default)]
pub struct Stop {
    pub drain: CancellationToken,
    pub force: CancellationToken,
}

/// Accepts until the listener fails or the server stops, then waits for the connections. Returns the listener's failure.
pub async fn serve(mut listener: Box<dyn Accept>, limits: Limits, requests: Requests, stop: Stop) -> Option<Fault> {
    let connections = TaskTracker::new();
    let room = Arc::new(Semaphore::new(limits.connections));
    let mut patience = Patience::new(listener.address());
    let failure = loop {
        // Beyond the limit nothing is accepted: clients wait in the OS's queue, which refuses them when it is full.
        let work = async {
            let place = room.clone().acquire_owned().await;
            (poll_fn(|cx| patience.poll(cx, |cx| listener.poll_accept(cx))).await, place)
        };
        let (accepted, place) = tokio::select! {
            biased;
            () = stop.force.cancelled() => break None,
            () = stop.drain.cancelled() => break None,
            accepted = work => accepted,
        };
        match accepted {
            Ok((io, peer)) => {
                let (limits, requests, stop) = (limits, requests.clone(), stop.clone());
                connections.spawn(async move {
                    let _place = place;
                    connection(io, peer, limits, requests, stop).await;
                });
            }
            // the only stream of its listener was served
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => break None,
            Err(e) => {
                stop.force.cancel();
                break Some(Fault::os(&e, &format!("listen on {}", patience.address())));
            }
        }
    };
    drop(listener);
    connections.close();
    connections.wait().await;
    failure
}

async fn connection(io: ByteStream, peer: Peer, limits: Limits, requests: Requests, stop: Stop) {
    let shared = Arc::new(Shared::default());
    let mut builder = server::Builder::new();
    builder.initial_window_size(limits.stream_window)
        .initial_connection_window_size(limits.connection_window)
        .max_concurrent_streams(limits.streams)
        .max_header_list_size(MAX_HEADER_BYTES as u32)
        .max_send_buffer_size(SEND_BUFFER)
        .data_frame_budget(SMALL_FRAMES);
    let handshake = timeout(limits.connect, builder.handshake::<_, Bytes>(io));
    let mut connection = tokio::select! {
        () = stop.force.cancelled() => return,
        () = stop.drain.cancelled() => return,
        done = handshake => match done {
            Ok(Ok(connection)) => connection,
            _ => return,
        },
    };
    let pings = connection.ping_pong();
    let silence = async {
        match pings {
            Some(pings) if !limits.keep_alive.is_zero() => watch(pings, limits).await,
            _ => std::future::pending().await,
        }
    };
    tokio::pin!(silence);
    let streams = Arc::new(Semaphore::new(limits.streams as usize));
    let mut draining = false;
    let mut place = None;
    loop {
        // A request is taken from the connection only when a handler may start.
        if place.is_none() {
            tokio::select! {
                biased;
                () = stop.force.cancelled() => return goodbye(connection, &shared).await,
                () = stop.drain.cancelled(), if !draining => {
                    draining = true;
                    connection.graceful_shutdown();
                }
                fault = &mut silence => {
                    *shared.ours.lock() = Some(fault);
                    return;
                }
                permit = streams.clone().acquire_owned() => place = permit.ok(),
                _ = poll_fn(|cx| connection.poll_closed(cx)) => return,
            }
            continue;
        }
        let accepted = tokio::select! {
            biased;
            () = stop.force.cancelled() => return goodbye(connection, &shared).await,
            // nobody reads the requests any more: the server is stopping
            () = requests.closed() => return goodbye(connection, &shared).await,
            () = stop.drain.cancelled(), if !draining => {
                draining = true;
                connection.graceful_shutdown();
                continue;
            }
            fault = &mut silence => {
                *shared.ours.lock() = Some(fault);
                return;
            }
            accepted = connection.accept() => accepted,
        };
        let Some(Ok((request, respond))) = accepted else { return };
        let Some(permit) = place.take() else { continue };
        let (head, stream) = request.into_parts();
        let source = Box::new(Receiver { stream, shared: shared.clone() });
        let responder = Box::new(Responder { respond, shared: shared.clone() });
        let (requests, peer) = (requests.clone(), peer.clone());
        // Waits for room on its own: the room is that of all connections, and this task moves this one.
        tokio::spawn(async move {
            Served::dispatch(head, "http", source, responder, peer, permit, &limits, requests, |_| {}).await;
        });
    }
}

/// A forced close still tells the peer that it was on purpose.
async fn goodbye(mut connection: server::Connection<ByteStream, Bytes>, shared: &Shared) {
    *shared.ours.lock() = Some(Fault::new(CLOSED, "the server was closed"));
    connection.abrupt_shutdown(Reason::NO_ERROR);
    let _ = timeout(GOODBYE, poll_fn(|cx| connection.poll_closed(cx))).await;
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
        "h2"
    }
    fn scheme(&self) -> &'static str {
        "http"
    }
    fn peer(&self) -> Peer {
        self.0.peer.clone()
    }
    fn fingerprint(&self) -> Option<String> {
        None
    }
    fn rebind(&self) -> Result<(), Fault> {
        Err(Fault::new(INVALID, "a byte stream cannot move to another socket"))
    }
}
