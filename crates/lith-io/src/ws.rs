//! Shared frame engine. Retain Hyper's buffered Upgraded on both ends.
//! The two directions get their own Tungstenite context over one split transport,
//! so a peer `Close` never refuses data frames that were queued before it.
use std::future::Future;
use crate::net::NetError;
use hyper::{Request, body::Incoming, header::{HeaderMap, HeaderValue}};
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, handshake::derive_accept_key};
use hyper_util::rt::TokioIo;
use parking_lot::Mutex;
use std::sync::Arc;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::sync::{mpsc, oneshot, Notify};
use tokio_tungstenite::{WebSocketStream, tungstenite::protocol::{Role, WebSocketConfig}};
use futures_util::{SinkExt, StreamExt};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio_tungstenite::tungstenite::{Error, Message, protocol::{CloseFrame, frame::coding::CloseCode}};

pub(crate) const PROTOCOL: &str = "sec-websocket-protocol";

pub(crate) fn failure(e: impl std::fmt::Display) -> NetError {
    NetError::new("E_WEBSOCKET", "websocket", "", e.to_string())
}

pub(crate) fn single<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(value)
}

pub(crate) fn protocols(value: &str) -> Option<Vec<&str>> {
    let mut result = Vec::new();
    for token in value.split(',').map(str::trim) {
        if hyper::header::HeaderName::from_bytes(token.as_bytes()).is_err() || result.iter().any(|seen: &&str| seen.eq_ignore_ascii_case(token)) {
            return None;
        }
        result.push(token);
    }
    Some(result)
}

/// Keep driving HTTP/1 until OnUpgrade takes ownership of the buffered transport.
async fn upgrade<S: AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static>(
    stream: S, request: hyper::Request<()>,
) -> Result<hyper::Response<Incoming>, hyper::Error> {
    let (mut sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
    tokio::spawn(connection.with_upgrades());
    sender.send_request(request.map(|_| http_body_util::Empty::<bytes::Bytes>::new())).await
}

impl Socket {
    pub fn connect(url: String, offered: String) -> Result<Self, NetError> {
        #[cfg(feature = "inspect")] let target = url.clone();
        let mut request = url.into_client_request().map_err(failure)?;
        let uri = request.uri();
        let secure = match uri.scheme_str() {
            Some("wss") => true, Some("ws") => false,
            _ => return Err(failure("expected ws or wss")),
        };
        let host = uri.host().ok_or_else(|| failure("missing hostname"))?.trim_matches(['[', ']']).to_owned();
        let port = uri.port_u16().unwrap_or(if secure {443} else {80});
        *request.uri_mut() = uri.path_and_query().map_or("/", |p| p.as_str()).parse().map_err(failure)?;
        if !offered.is_empty() {
            protocols(&offered).ok_or_else(|| failure("invalid protocols"))?;
            request.headers_mut().insert(PROTOCOL, HeaderValue::from_str(&offered).map_err(failure)?);
        }
        #[cfg(feature = "inspect")] let trace = socket_trace(&target, request.headers(), Role::Client);
        let abort = Arc::new(Notify::new());
        let aborted = abort.clone();
        let mut socket = Self::start(MAX_MESSAGE, async move {
            let open = async {
                let stream = crate::http_common::dial(&host, port, secure).await?;
                client(stream, request, offered).await
            };
            // WHATWG: close() while connecting fails the connection instead of waiting for the handshake.
            tokio::select! {
                opened = tokio::time::timeout(crate::http_common::TIMEOUT, open) => opened.map_err(failure)?,
                _ = aborted.notified() => Err(failure("closed while connecting")),
            }
        }, #[cfg(feature = "inspect")] trace);
        socket.abort = Some(abort);
        Ok(socket)
    }
}

async fn client<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
    stream: S, request: Request<()>, offered: String,
) -> Result<(Frames, String), NetError> {
    let accept = derive_accept_key(request.headers()["sec-websocket-key"].as_bytes());
    let mut response = upgrade(stream, request).await.map_err(failure)?;
    let headers = response.headers();
    if response.status() != 101 || response.version() != hyper::Version::HTTP_11
        || !single(headers, "upgrade").is_some_and(|v| v.eq_ignore_ascii_case("websocket"))
        || !single(headers, "connection").is_some_and(|v| v.split(',').any(|s| s.trim().eq_ignore_ascii_case("upgrade")))
        || single(headers, "sec-websocket-accept") != Some(accept.as_str())
        || headers.contains_key("sec-websocket-extensions")
    { return Err(failure("invalid upgrade response")); }
    let protocol = match single(headers, PROTOCOL) {
        Some(p) if !p.is_empty() && offered.split(',').any(|s| s.trim() == p) => p.to_owned(),
        None if offered.is_empty() && !headers.contains_key(PROTOCOL) => String::new(),
        _ => return Err(failure("invalid negotiated protocol")),
    };
    #[cfg(feature = "inspect")]
    observe_response(headers);
    Ok((frames(hyper::upgrade::on(&mut response), Role::Client, MAX_MESSAGE).await?, protocol))
}

#[cfg(feature = "inspect")]
pub(crate) fn socket_trace(url: &str, headers: &HeaderMap, role: Role) -> Option<(lith_inspector::network::Socket, Role)> {
    let fields = lith_inspector::network::headers(headers.iter().map(|(k,v)| (k.as_str(),v.as_bytes())));
    lith_inspector::network::Socket::new(url, fields).map(|socket| (socket, role))
}

#[cfg(feature = "inspect")]
pub(crate) fn observe_response(headers: &HeaderMap) {
    let _ = crate::ws::TRACE.try_with(|trace| {
        if let Some((socket, _)) = trace {
            socket.handshake(101, "Switching Protocols",
                lith_inspector::network::headers(headers.iter().map(|(k,v)| (k.as_str(),v.as_bytes()))));
        }
    });
}

pub(crate) struct Frames<S = TokioIo<hyper::upgrade::Upgraded>> {
    io: S,
    role: Role,
    max: usize,
}
/// The default limit of one message, sent or received, and of the bytes queued to be sent. A server can set its own.
pub(crate) const MAX_MESSAGE: usize = 16 << 20;

pub(crate) async fn frames(pending: hyper::upgrade::OnUpgrade, role: Role, max: usize) -> Result<Frames, NetError> {
    Ok(Frames { io: TokioIo::new(pending.await.map_err(failure)?), role, max })
}

fn config(max: usize) -> WebSocketConfig {
    WebSocketConfig::default()
        .max_frame_size(Some(max))
        .max_message_size(Some(max))
        .write_buffer_size(0)
        .max_write_buffer_size(max + 512)
}

// Reserve space for an entire fragmented message before polling the stream.
// The other half can remain in the JS mailbox. Item limits also bound empty frames.

// Every queued message holds at least 14 bytes of credit, so the bytes always run out before the slots.
const fn outbound_budget(max: usize) -> usize { max + 14 }
const fn command_slots(max: usize) -> usize { outbound_budget(max) / 14 }
#[cfg(test)]
const MAX_COMMANDS: usize = command_slots(MAX_MESSAGE);

pub enum Event {
    Open(String),
    Text(String),
    Binary(Vec<u8>),
    // (code, reason, clean): `clean` is false when the reply Close could not be written.
    Close(u16, String, bool),
}

pub type BinaryWrite = oneshot::Sender<Vec<u8>>;

enum Payload {
    Ready(Message),
    Blob(oneshot::Receiver<Vec<u8>>, usize),
}

struct Command {
    message: Payload,
    _credit: Option<OwnedSemaphorePermit>,
}

// The last field is dropped once JS takes a peer's Close: the reply waits for
// everything JS sent before it saw that Close.
type Delivery = Result<(Event, Option<OwnedSemaphorePermit>, Option<oneshot::Sender<()>>), NetError>;

struct Inbox {
    events: mpsc::Receiver<Delivery>,
    // The JS pump asks for the next event after dispatching the previous one.
    dispatched: Option<OwnedSemaphorePermit>,
}

pub struct Socket {
    commands: mpsc::Sender<Command>,
    inbox: Arc<tokio::sync::Mutex<Inbox>>,
    credit: Arc<Semaphore>,
    buffered: Arc<AtomicUsize>,
    // Sealed once JS has taken the peer's Close: later sends are ignored
    // like WHATWG send() in CLOSING and only count towards bufferedAmount. The lock
    // makes the seal atomic against an enqueue, so the drain boundary is exact.
    sealed: Arc<Mutex<bool>>,
    discarded: AtomicU64,
    closed: AtomicBool,
    closing: Arc<Notify>,
    max: usize,
    abort: Option<Arc<Notify>>, // a client that may still be connecting
}
impl Socket {
    pub(super) fn start<S: AsyncRead + AsyncWrite + Unpin + Send + 'static>(
        max: usize,
        connect: impl Future<Output = Result<(Frames<S>, String), NetError>> + Send + 'static,
        #[cfg(feature = "inspect")] trace: Option<(lith_inspector::network::Socket, Role)>,
    ) -> Self {
        let (commands, rx) = mpsc::channel(command_slots(max) + 1);
        let (tx, events) = mpsc::channel(16);
        let buffered = Arc::new(AtomicUsize::new(0));
        let pending = buffered.clone();
        let closing = Arc::new(Notify::new());
        let deadline = closing.clone();
        lith_core::exec::shared_runtime().spawn(async move {
            let run = async {
                let (frames, protocol) = connect.await?;
                tx.send(Ok((Event::Open(protocol), None, None))).await.map_err(failure)?;
                drive(frames, rx, &tx, pending, deadline).await
            }; #[cfg(feature = "inspect")] let run = traced(trace, run);
            tokio::select! {
                _ = tx.closed() => (),
                result = run => if let Err(e) = result { let _ = tx.send(Err(e)).await; }
            }
        });
        Self {
            commands, buffered, credit: Arc::new(Semaphore::new(outbound_budget(max))), max,
            inbox: Arc::new(tokio::sync::Mutex::new(Inbox { events, dispatched: None })),
            sealed: Arc::new(Mutex::new(false)), discarded: AtomicU64::new(0),
            closed: AtomicBool::new(false), closing, abort: None,
        }
    }

    pub fn receive(&self) -> impl Future<Output = Result<Event, NetError>> + use<> {
        let inbox = self.inbox.clone();
        let sealed = self.sealed.clone();
        async move {
            let mut inbox = inbox.lock().await;
            inbox.dispatched = None;
            let (event, permit, seen) = inbox.events.recv().await.ok_or_else(|| failure("socket closed"))??;
            let mut event = event;
            if let Some(seen) = seen {
                // Taking the peer Close lets the writer drain and reply. Keep the
                // receive alive until drive drops its sole sender, or reports a
                // write error. JS can exit the process as soon as onclose runs.
                *sealed.lock() = true;
                drop(seen);
                // A failed reply keeps the peer's code and reason; only wasClean drops.
                let clean = match inbox.events.recv().await {
                    None => true,
                    Some(Err(_)) => false,
                    Some(Ok(_)) => return Err(failure("unexpected event after WebSocket Close")),
                };
                if let Event::Close(code, reason, _) = event { event = Event::Close(code, reason, clean); }
            }
            inbox.dispatched = permit;
            Ok(event)
        }
    }

    pub fn buffered_amount(&self) -> u64 {
        self.buffered.load(Ordering::Relaxed) as u64 + self.discarded.load(Ordering::Relaxed)
    }

    // True once JS took the peer's Close, or a send went over the budget: the socket is CLOSING.
    pub fn closing(&self) -> bool {
        *self.sealed.lock()
    }

    // Ok(false): sealed or the connection is gone, the data was ignored (counted in bufferedAmount only).
    // A message over the budget does not fail send() (WHATWG): the connection is closed with 1009 and the message is
    // ignored, like every later one. The budget is `max` bytes queued, plus 14 bytes of framing each.
    fn enqueue(&self, message: Payload, len: usize) -> Result<bool, NetError> {
        let mut sealed = self.sealed.lock();
        let permit = if *sealed || len > self.max { None } else { self.credit.clone().try_acquire_many_owned((len + 14) as u32).ok() };
        // No slot: the writer is gone (the connection failed). The bytes run out before the slots do.
        let room = permit.and_then(|permit| Some((permit, self.commands.try_reserve().ok()?)));
        let Some((permit, slot)) = room else {
            if !std::mem::replace(&mut *sealed, true) { self.close(1009, "outbound budget exceeded".into())?; }
            self.discarded.fetch_add(len as u64, Ordering::Relaxed);
            return Ok(false);
        };
        self.buffered.fetch_add(len, Ordering::Relaxed);
        slot.send(Command { message, _credit: Some(permit) });
        Ok(true)
    }

    pub fn text(&self, text: String) -> Result<(), NetError> {
        let len = text.len();
        self.enqueue(Payload::Ready(Message::Text(text.into())), len).map(drop)
    }
    pub fn binary(&self, bytes: Vec<u8>) -> Result<(), NetError> {
        let len = bytes.len();
        self.enqueue(Payload::Ready(Message::Binary(bytes.into())), len).map(drop)
    }
    // Reserve before reading a lazy Blob. Later sends and close cannot overtake it.
    pub fn blob(&self, len: usize) -> Result<BinaryWrite, NetError> {
        let (tx, rx) = oneshot::channel();
        self.enqueue(Payload::Blob(rx, len), len)?; // sealed: rx is dropped and finish() is a no-op
        Ok(tx)
    }
    // WHATWG close(): only the first call starts the closing handshake; later calls,
    // and calls after the connection is gone, do nothing. The last command slot is
    // kept free for this frame, so the queue is never full here.
    pub fn close(&self, code: u16, reason: String) -> Result<(), NetError> {
        if self.closed.swap(true, Ordering::AcqRel) { return Ok(()); }
        self.closing.notify_one();
        if let Some(abort) = &self.abort { abort.notify_one(); }
        // 0: a Close without a body, which the peer reads as 1005.
        let frame = (code != 0).then(|| CloseFrame { code: code.into(), reason: reason.into() });
        let _ = self.commands.try_send(Command { message: Payload::Ready(Message::Close(frame)), _credit: None });
        Ok(())
    }
}

// Reader to writer. Pongs and the reply Close are written by the writer's own
// context, after the data frames that were queued ahead of them.
enum Control {
    Pong(tokio_tungstenite::tungstenite::Bytes),
    PeerClose(Option<CloseFrame>, oneshot::Receiver<()>),
    Fail(Option<CloseCode>),
}

/// Allow queued data to drain while writes keep completing. Only the Close
/// write and the peer's answer share the shorter handshake deadline.
const DRAIN_TIMEOUT: std::time::Duration = crate::http_common::TIMEOUT;
const CLOSE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

enum Exit {
    // Every Socket handle is gone: nobody can send or receive any more.
    Abandoned,
    // A Close frame was written, or the transport failed.
    Done,
}
#[cfg(not(feature = "inspect"))]
async fn put<S: AsyncRead + AsyncWrite + Unpin>(sink: &mut WebSocketStream<S>, message: Message) -> Result<(), NetError> {
    match sink.send(message).await {
        Ok(()) | Err(Error::ConnectionClosed) => Ok(()),
        Err(e) => Err(failure(e)),
    }
}

// Write one queued command. Returns true once it was the local Close.
async fn write<S: AsyncRead + AsyncWrite + Unpin>(
    sink: &mut WebSocketStream<S>, command: Command, buffered: &AtomicUsize, handshake: &Notify,
) -> Result<bool, NetError> {
    let message = match command.message {
        Payload::Ready(m) => m,
        Payload::Blob(rx, len) => blob(rx.await, len)?,
    };
    let close = message.is_close();
    if close { handshake.notify_one(); }
    let len = message.len();
    put(sink, message).await?;
    if !close { buffered.fetch_sub(len, Ordering::Relaxed); }
    Ok(close)
}

fn blob(bytes: Result<Vec<u8>, oneshot::error::RecvError>, len: usize) -> Result<Message, NetError> {
    let bytes = bytes.map_err(failure)?;
    if bytes.len() != len { return Err(failure("Blob length changed")); }
    Ok(Message::Binary(bytes.into()))
}

async fn drive<S: AsyncRead + AsyncWrite + Unpin + Send>(
    frames: Frames<S>, mut commands: mpsc::Receiver<Command>, tx: &mpsc::Sender<Delivery>, buffered: Arc<AtomicUsize>, closing: Arc<Notify>,
) -> Result<(), NetError> {
    let Frames { io, role, max } = frames;
    let (input, output) = tokio::io::split(io);
    // The writer's context never reads, so it stays able to send data until it
    // writes a Close itself. The reader's automatic replies go nowhere: the writer
    // sends them in order instead.
    let mut sink = WebSocketStream::from_raw_socket(tokio::io::join(tokio::io::empty(), output), role, Some(config(max))).await;
    let mut stream = WebSocketStream::from_raw_socket(tokio::io::join(input, tokio::io::sink()), role, Some(config(max))).await;
    let inbound = Arc::new(Semaphore::new(max * 2));
    let (control, mut flush) = mpsc::channel::<Control>(1);
    let progress = Notify::new();
    let handshake = Notify::new();
    let deadline = async {
        let drain = async {
            closing.notified().await;
            while tokio::time::timeout(DRAIN_TIMEOUT, progress.notified()).await.is_ok() {}
        };
        tokio::select! {
            _ = drain => return failure("WebSocket outbound queue stalled"),
            _ = handshake.notified() => (),
        }
        tokio::time::sleep(CLOSE_TIMEOUT).await;
        failure("WebSocket closing handshake timed out")
    };
    tokio::pin!(deadline);
    let (progress, handshake) = (&progress, &handshake);
    // A slow TCP writer or a pending Blob must not prevent reads, or vice versa.
    let writer = async move {
        let mut head: Option<Command> = None; // a Blob whose bytes are still being read
        let mut peer: Option<(Option<CloseFrame>, oneshot::Receiver<()>)> = None;
        loop {
            tokio::select! {
                biased;
                // JS has taken the peer's Close: drain what it queued before, then answer.
                _ = async { if let Some((_, seen)) = peer.as_mut() { let _ = seen.await; } }, if peer.is_some() => {
                    let (reply, _) = peer.take().unwrap();
                    for command in head.take().into_iter().chain(std::iter::from_fn(|| commands.try_recv().ok())) {
                        if write(&mut sink, command, &buffered, handshake).await? { return Ok(Exit::Done); }
                        progress.notify_one();
                    }
                    handshake.notify_one();
                    put(&mut sink, Message::Close(reply)).await?;
                    return Ok(Exit::Done);
                }
                signal = flush.recv(), if peer.is_none() => match signal {
                    Some(Control::Pong(data)) => put(&mut sink, Message::Pong(data)).await?,
                    Some(Control::PeerClose(reply, seen)) => peer = Some((reply, seen)),
                    Some(Control::Fail(code)) => {
                        if let Some(code) = code {
                            handshake.notify_one();
                            put(&mut sink, Message::Close(Some(CloseFrame { code, reason: "".into() }))).await?;
                        }
                        return Ok(Exit::Done);
                    }
                    None => return Ok(Exit::Done),
                },
                bytes = async {
                    match head.as_mut().map(|c| &mut c.message) {
                        Some(Payload::Blob(rx, _)) => rx.await,
                        _ => std::future::pending().await,
                    }
                }, if head.is_some() => {
                    let Some(Command { message: Payload::Blob(_, len), _credit }) = head.take() else { unreachable!() };
                    put(&mut sink, blob(bytes, len)?).await?;
                    buffered.fetch_sub(len, Ordering::Relaxed);
                    progress.notify_one();
                }
                command = commands.recv(), if head.is_none() => {
                    let Some(command) = command else { return Ok(Exit::Abandoned); };
                    if matches!(command.message, Payload::Blob(..)) { head = Some(command); continue; }
                    if write(&mut sink, command, &buffered, handshake).await? { return Ok(Exit::Done); }
                    progress.notify_one();
                }
            }
        }
    };
    let closing = closing.clone();
    // Err((error, linger)): linger while the writer sends the failure's Close code.
    let reader = async move {
        loop {
            // Once the writer has sent a Close (it is gone), JS discards every message,
            // so read without waiting for mailbox room: a full, unread mailbox must not
            // keep the socket open (CLOSING).
            let reserved = tokio::select! {
                biased;
                _ = control.closed() => None,
                reserved = async { Ok::<_, NetError>((
                    tx.reserve().await.map_err(failure)?,
                    inbound.clone().acquire_many_owned(max as u32).await.map_err(failure)?,
                )) } => match reserved {
                    Ok(reserved) => Some(reserved),
                    Err(e) => return Err((e, false)),
                },
            };
            let Some(next) = stream.next().await else { return Err((failure("unexpected EOF"), false)); };
            let code = match &next {
                Err(Error::Capacity(_)) => Some(CloseCode::Size),
                Err(Error::Utf8(_)) => Some(CloseCode::Invalid),
                Err(Error::Protocol(_)) => Some(CloseCode::Protocol),
                _ => None,
            };
            let message = match next {
                Ok(message) => message,
                Err(e) => {
                    if code.is_some() { closing.notify_one(); }
                    let linger = code.is_some() && control.send(Control::Fail(code)).await.is_ok();
                    return Err((failure(e), linger));
                }
            };
            #[cfg(feature = "inspect")]
            receive_message(&message).await;
            let event = match message {
                Message::Text(text) => Event::Text(text.to_string()),
                Message::Binary(bytes) => Event::Binary(bytes.to_vec()),
                Message::Ping(data) => { let _ = control.send(Control::Pong(data)).await; continue; }
                Message::Close(frame) => {
                    closing.notify_one();
                    let (code, reason) = frame.as_ref().map_or((1005, String::new()), |f| (f.code.into(), f.reason.to_string()));
                    let Some((slot, _)) = reserved else { return Ok(Some(Event::Close(code, reason, true))) };
                    let (seen, wait) = oneshot::channel();
                    slot.send(Ok((Event::Close(code, reason, true), None, Some(seen))));
                    let _ = control.send(Control::PeerClose(frame, wait)).await;
                    return Ok(None);
                }
                _ => continue,
            };
            if let Some((slot, mut credit)) = reserved {
                let permit = credit.split(event_len(&event));
                slot.send(Ok((event, permit, None)));
            }
        }
    };
    let (mut writer, mut reader) = (Box::pin(writer), Box::pin(reader));
    let mut read = None;
    let written = loop {
        tokio::select! {
            e = &mut deadline => return Err(e),
            written = &mut writer => break written,
            result = &mut reader, if read.is_none() => {
                // A transport failure gives the writer nothing more to do.
                if let Err((e, false)) = result { return Err(e); }
                read = Some(result);
            }
        }
    };
    match written {
        Err(e) => return Err(e),
        Ok(Exit::Abandoned) => return Ok(()),
        Ok(Exit::Done) => {}
    }
    // The writer finished its Close: wait for the peer's Close or EOF only.
    drop(writer);
    let read = match read {
        Some(read) => read,
        None => tokio::select! {
            e = &mut deadline => return Err(e),
            read = &mut reader => read,
        },
    };
    // Both halves are gone now, so the transport closes before the final event
    // waits for room in the mailbox.
    drop(reader);
    if let Some(event) = read.map_err(|(e, _)| e)? {
        tx.send(Ok((event, None, None))).await.map_err(failure)?;
    }
    Ok(())
}

fn event_len(event: &Event) -> usize {
    match event {
        Event::Text(text) => text.len(),
        Event::Binary(bytes) => bytes.len(),
        _ => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn outbound_over_budget_closes_instead_of_failing() {
        let start = || Socket::start(MAX_MESSAGE, std::future::pending::<Result<(Frames<tokio::io::DuplexStream>, String), NetError>>(), #[cfg(feature = "inspect")] None);
        let socket = start();
        for _ in 0..200 { socket.text("x".into()).unwrap(); }
        assert!(!socket.closing(), "many small messages fit");
        let socket = start();
        socket.text("€".into()).unwrap();
        assert_eq!(socket.buffered_amount(), 3);
        socket.binary(vec![0; MAX_MESSAGE - 3 - 14]).unwrap();
        assert!(!socket.closing(), "exactly full");
        socket.text(String::new()).unwrap();
        assert!(socket.closing());
        socket.text("ab".into()).unwrap();
        assert_eq!(socket.buffered_amount() as usize, MAX_MESSAGE - 14 + 2);
        // a server may set a smaller one
        let small = Socket::start(100, std::future::pending::<Result<(Frames<tokio::io::DuplexStream>, String), NetError>>(), #[cfg(feature = "inspect")] None);
        small.binary(vec![0; 101]).unwrap();
        assert!(small.closing());
    }

    #[tokio::test]
    async fn protocol_errors_send_the_wire_close_code() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        for (frame, code) in [
            (vec![0x81, 0], 1002u16), // no client mask
            (vec![0x81, 0x81, 1, 2, 3, 4, 0xfe], 1007), // masked 0xff
            (vec![0x82, 0xff, 0, 0, 0, 0, 0, 16, 0, 1, 1, 2, 3, 4], 1009),
        ] {
            let (a, mut peer) = tokio::io::duplex(128);
            let ws = Frames { io: a, role: Role::Server, max: 1 << 20 };
            let (tx, _events) = mpsc::channel(1);
            let (_send, commands) = mpsc::channel(1);
            peer.write_all(&frame).await.unwrap();
            let result = tokio::time::timeout(Duration::from_secs(3),
                drive(ws, commands, &tx, Arc::default(), Arc::default())).await.unwrap();
            assert!(result.is_err());
            assert_eq!(peer.read_u16().await.unwrap(), 0x8802);
            assert_eq!(peer.read_u16().await.unwrap(), code);
        }
    }

    #[tokio::test]
    async fn slow_dispatch_stops_transport_reads_but_not_writes() {
        let (a, b) = tokio::io::duplex(4096);
        const MAX: usize = 1 << 20; // a server's own limit
        let ws = Frames { io: a, role: Role::Server, max: MAX };
        let mut peer = WebSocketStream::from_raw_socket(b, Role::Client, None).await;
        let (tx, mut events) = mpsc::channel(16);
        let (send, commands) = mpsc::channel(1);
        let buffered = Arc::new(AtomicUsize::new(1));
        let pending = buffered.clone();
        let driver = tokio::spawn(async move { drive(ws, commands, &tx, pending, Arc::default()).await });
        let test = async {
            for id in 0..2 {
                peer.send(Message::Binary(vec![id; MAX].into())).await.unwrap();
            }
            let first = events.recv().await.unwrap().unwrap();
            let second = events.recv().await.unwrap().unwrap();
            assert_eq!(first.1.as_ref().unwrap().num_permits(), MAX);
            assert_eq!(second.1.as_ref().unwrap().num_permits(), MAX);
            peer.send(Message::Text("third".into())).await.unwrap();
            send.send(Command { message: Payload::Ready(Message::Text("x".into())), _credit: None }).await.unwrap();
            assert_eq!(peer.next().await.unwrap().unwrap(), Message::Text("x".into()));
            assert_eq!(buffered.load(Ordering::Relaxed), 0);
            assert!(events.try_recv().is_err());
            drop(first);
            assert!(matches!(events.recv().await.unwrap().unwrap().0, Event::Text(s) if s == "third"));
        };
        tokio::time::timeout(Duration::from_secs(10), test).await.unwrap();
        drop(send);
        driver.await.unwrap().unwrap();
    }

    #[tokio::test(start_paused = true)]
    async fn a_peer_that_does_not_answer_the_close_is_dropped() {
        for answers in [true, false] {
            let (a, b) = tokio::io::duplex(4096);
            let mut peer = WebSocketStream::from_raw_socket(b, Role::Client, None).await;
            let (tx, mut events) = mpsc::channel(16);
            let (send, commands) = mpsc::channel(4);
            send.try_send(ready(Message::Close(None))).ok().unwrap();
            let closing = Arc::new(Notify::new());
            closing.notify_one();
            let started = tokio::time::Instant::now();
            let driver = tokio::spawn(async move { drive(Frames { io: a, role: Role::Server, max: MAX_MESSAGE }, commands, &tx, Arc::default(), closing).await });
            // reads the Close; tungstenite queues the answer, which goes out with the next flush
            assert!(matches!(peer.next().await.unwrap().unwrap(), Message::Close(_)));
            if answers {
                let _ = peer.flush().await;
                driver.await.unwrap().unwrap();
                assert!(matches!(events.recv().await.unwrap().unwrap().0, Event::Close(_, _, true)));
            } else {
                assert!(driver.await.unwrap().is_err());
                assert_eq!(started.elapsed(), CLOSE_TIMEOUT);
            }
        }
    }

    #[tokio::test(start_paused = true)]
    async fn local_close_allows_progress_before_the_handshake() {
        let (io, b) = tokio::io::duplex(128);
        let mut peer = WebSocketStream::from_raw_socket(b, Role::Client, None).await;
        let (tx, mut events) = mpsc::channel(1);
        let (send, commands) = mpsc::channel(3);
        let (first, a) = oneshot::channel();
        let (second, b) = oneshot::channel();
        for rx in [a, b] {
            send.try_send(Command { message: Payload::Blob(rx, 1), _credit: None }).ok().unwrap();
        }
        send.try_send(ready(Message::Close(None))).ok().unwrap();
        let closing = Arc::new(Notify::new());
        closing.notify_one();
        let driver = tokio::spawn(async move {
            drive(Frames { io, role: Role::Server, max: MAX_MESSAGE }, commands, &tx, Arc::new(AtomicUsize::new(2)), closing).await
        });
        for (i, bytes) in [first, second].into_iter().enumerate() {
            tokio::time::sleep(DRAIN_TIMEOUT - Duration::from_secs(1)).await;
            bytes.send(vec![i as u8]).unwrap();
            assert_eq!(peer.next().await.unwrap().unwrap(), Message::Binary(vec![i as u8].into()));
        }
        assert!(matches!(peer.next().await.unwrap().unwrap(), Message::Close(_)));
        peer.flush().await.unwrap();
        driver.await.unwrap().unwrap();
        assert!(matches!(events.recv().await.unwrap().unwrap().0, Event::Close(_, _, true)));
    }

    #[tokio::test(start_paused = true)]
    async fn blocked_close_write_uses_the_same_deadline() {
        use tokio::io::AsyncWriteExt;
        for passive in [true, false] {
            let (io, mut peer) = tokio::io::duplex(1);
            let (tx, mut events) = mpsc::channel(1);
            let (send, commands) = mpsc::channel(1);
            let closing = Arc::new(Notify::new());
            if !passive {
                send.try_send(ready(Message::Close(None))).ok().unwrap();
                closing.notify_one();
            }
            let driver = tokio::spawn(async move {
                drive(Frames { io, role: Role::Server, max: MAX_MESSAGE }, commands, &tx, Arc::default(), closing).await
            });
            if passive {
                peer.write_all(&[0x88, 0x80, 1, 2, 3, 4]).await.unwrap();
                drop(events.recv().await.unwrap().unwrap());
            }
            // No reads: the second byte cannot be flushed.
            assert!(tokio::time::timeout(CLOSE_TIMEOUT * 2, driver).await.unwrap().unwrap().is_err());
        }
    }

    fn ready(message: Message) -> Command {
        Command { message: Payload::Ready(message), _credit: None }
    }
    fn closed<T: std::fmt::Debug>(next: Option<Result<Message, T>>) -> bool {
        // tokio-tungstenite ends the stream at ConnectionClosed.
        next.is_none()
    }

    // The last onclose callback may terminate the process. A one-byte transport
    // blocks the reply between its header bytes until the peer reads the first.
    #[tokio::test]
    async fn peer_close_waits_for_reply_flush() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (io, mut peer) = tokio::io::duplex(1);
        let socket = Socket::start(MAX_MESSAGE, async move { Ok((Frames { io, role: Role::Server, max: MAX_MESSAGE }, String::new())) }, #[cfg(feature = "inspect")] None);
        let test = async {
            assert!(matches!(socket.receive().await.unwrap(), Event::Open(_)));
            peer.write_all(&[0x88, 0x80, 1, 2, 3, 4]).await.unwrap();
            let mut close = Box::pin(socket.receive());
            tokio::select! {
                biased;
                _ = &mut close => panic!("onclose could run before the reply was flushed"),
                byte = peer.read_u8() => assert_eq!(byte.unwrap(), 0x88),
            }
            assert!(matches!(close.await.unwrap(), Event::Close(1005, _, true)));
            assert_eq!(peer.read_u8().await.unwrap(), 0);
        };
        tokio::time::timeout(Duration::from_secs(5), test).await.unwrap();
    }

    // the peer's Close arrives while the writer is still blocked on
    // queued frames. The peer must get all of them, then the reply Close.
    #[tokio::test]
    async fn peer_close_still_receives_every_queued_frame_first() {
        let (a, b) = tokio::io::duplex(64);
        let mut peer = WebSocketStream::from_raw_socket(b, Role::Client, None).await;
        let (tx, mut events) = mpsc::channel(16);
        let (send, commands) = mpsc::channel(8);
        let sent = vec![
            Message::Text("m1".into()),
            Message::Binary(vec![7; 4096].into()),
            Message::Text("m3".into()),
            Message::Binary(vec![1, 2, 3].into()),
            Message::Text("m5".into()),
        ];
        let buffered = Arc::new(AtomicUsize::new(sent.iter().map(Message::len).sum::<usize>() + 2));
        let (late, rx) = oneshot::channel();
        let mut rx = Some(rx);
        for (i, message) in sent.iter().enumerate() {
            let command = if i == 3 { Command { message: Payload::Blob(rx.take().unwrap(), 3), _credit: None } } else { ready(message.clone()) };
            send.try_send(command).ok().unwrap();
        }
        peer.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "bye".into() }))).await.unwrap();
        let pending = buffered.clone();
        let driver = tokio::spawn(async move { drive(Frames { io: a, role: Role::Server, max: MAX_MESSAGE }, commands, &tx, pending, Arc::default()).await });
        let test = async {
            tokio::time::sleep(Duration::from_millis(50)).await;
            late.send(vec![1, 2, 3]).unwrap();
            for message in &sent { assert_eq!(&peer.next().await.unwrap().unwrap(), message); }
            // The Close is in the mailbox but JS has not taken it yet: what it sends now
            // (like a send in onopen) still goes out before the reply.
            send.try_send(ready(Message::Text("m6".into()))).ok().unwrap();
            assert_eq!(peer.next().await.unwrap().unwrap(), Message::Text("m6".into()));
            let close = events.recv().await.unwrap().unwrap();
            assert!(matches!(&close.0, Event::Close(1000, r, _) if r == "bye"));
            drop(close);
            let Message::Close(Some(reply)) = peer.next().await.unwrap().unwrap() else { panic!("expected the reply Close") };
            assert_eq!((u16::from(reply.code), reply.reason.as_str()), (1000, "bye"));
            assert!(closed(peer.next().await));
            driver.await.unwrap().unwrap();
            assert_eq!(buffered.load(Ordering::Relaxed), 0);
        };
        tokio::time::timeout(Duration::from_secs(10), test).await.unwrap();
        drop(send);
    }

    // a Blob whose bytes are not ready yet holds back later data, never
    // the Pong.
    #[tokio::test]
    async fn ping_is_answered_while_a_blob_is_pending() {
        let (a, b) = tokio::io::duplex(4096);
        let mut peer = WebSocketStream::from_raw_socket(b, Role::Client, None).await;
        let (tx, mut events) = mpsc::channel(16);
        let (send, commands) = mpsc::channel(4);
        let (bytes, rx) = oneshot::channel();
        send.try_send(Command { message: Payload::Blob(rx, 3), _credit: None }).ok().unwrap();
        send.try_send(ready(Message::Text("after".into()))).ok().unwrap();
        let buffered = Arc::new(AtomicUsize::new(8));
        let pending = buffered.clone();
        let driver = tokio::spawn(async move { drive(Frames { io: a, role: Role::Server, max: MAX_MESSAGE }, commands, &tx, pending, Arc::default()).await });
        let test = async {
            peer.send(Message::Ping(vec![9].into())).await.unwrap();
            assert_eq!(peer.next().await.unwrap().unwrap(), Message::Pong(vec![9].into()));
            peer.send(Message::Text("in".into())).await.unwrap();
            assert!(matches!(events.recv().await.unwrap().unwrap().0, Event::Text(s) if s == "in"));
            assert_eq!(buffered.load(Ordering::Relaxed), 8);
            bytes.send(vec![4, 5, 6]).unwrap();
            assert_eq!(peer.next().await.unwrap().unwrap(), Message::Binary(vec![4, 5, 6].into()));
            assert_eq!(peer.next().await.unwrap().unwrap(), Message::Text("after".into()));
            assert_eq!(buffered.load(Ordering::Relaxed), 0);
        };
        tokio::time::timeout(Duration::from_secs(10), test).await.unwrap();
        drop(send);
        driver.await.unwrap().unwrap();
    }

    // CLOSING with a full mailbox that JS no longer reads, plus
    // repeated close(): the transport still closes, then the mailbox drains to Close.
    #[tokio::test]
    async fn closing_with_a_full_unread_mailbox_still_closes() {
        let (a, b) = tokio::io::duplex(1 << 16);
        let socket = Socket::start(MAX_MESSAGE, async move { Ok((Frames { io: a, role: Role::Server, max: MAX_MESSAGE }, String::new())) }, #[cfg(feature = "inspect")] None);
        let mut peer = WebSocketStream::from_raw_socket(b, Role::Client, None).await;
        let test = async {
            assert!(matches!(socket.receive().await.unwrap(), Event::Open(p) if p.is_empty()));
            for i in 0..40 { peer.send(Message::Text(i.to_string().into())).await.unwrap(); }
            tokio::time::sleep(Duration::from_millis(100)).await;
            for _ in 0..3 { socket.close(1000, "done".into()).unwrap(); }
            let Message::Close(Some(frame)) = peer.next().await.unwrap().unwrap() else { panic!("expected Close") };
            assert_eq!(u16::from(frame.code), 1000);
            // Reading on answers the Close; the socket then closes the transport.
            assert!(closed(peer.next().await));
            socket.close(1000, "again".into()).unwrap();
            let mut texts = 0;
            loop {
                match socket.receive().await.unwrap() {
                    Event::Text(s) => { assert_eq!(s, texts.to_string()); texts += 1; }
                    Event::Close(code, reason, _) => { assert_eq!((code, reason.as_str()), (1000, "done")); break; }
                    _ => panic!("unexpected event"),
                }
            }
            assert!((16..=40).contains(&texts), "{texts}");
            assert!(socket.receive().await.is_err());
            socket.close(1000, String::new()).unwrap();
        };
        tokio::time::timeout(Duration::from_secs(10), test).await.unwrap();
    }

    // once JS has taken the peer's Close the socket is sealed. A send
    // that arrives while the reply is still blocked behind a big frame is ignored: it
    // never follows the reply Close, and only counts towards bufferedAmount.
    #[tokio::test]
    async fn send_after_peer_close_is_sealed_and_never_transmitted() {
        let (a, b) = tokio::io::duplex(64);
        let mut peer = WebSocketStream::from_raw_socket(b, Role::Client, None).await;
        let socket = Socket::start(MAX_MESSAGE, async move { Ok((Frames { io: a, role: Role::Server, max: MAX_MESSAGE }, String::new())) }, #[cfg(feature = "inspect")] None);
        let test = async {
            assert!(matches!(socket.receive().await.unwrap(), Event::Open(_)));
            socket.binary(vec![7; 4096]).unwrap();
            peer.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "bye".into() }))).await.unwrap();
            let mut close = Box::pin(socket.receive());
            tokio::select! { biased; _ = &mut close => panic!("Close delivered before the drain finished"), _ = tokio::time::sleep(Duration::from_millis(100)) => {} }
            assert!(socket.closing());
            let before = socket.buffered_amount();
            socket.text("late".into()).unwrap();
            socket.binary(vec![1; 10]).unwrap();
            let pending = socket.blob(5).unwrap();
            let _ = pending.send(vec![0; 5]);
            assert_eq!(socket.buffered_amount(), before + 4 + 10 + 5);
            assert_eq!(peer.next().await.unwrap().unwrap(), Message::Binary(vec![7; 4096].into()));
            assert!(matches!(peer.next().await.unwrap().unwrap(), Message::Close(Some(f)) if u16::from(f.code) == 1000));
            assert!(closed(peer.next().await));
            assert!(matches!(close.await.unwrap(), Event::Close(1000, r, true) if r == "bye"));
        };
        tokio::time::timeout(Duration::from_secs(10), test).await.unwrap();
    }

    // the reply Close cannot be written. The peer's code and reason
    // still reach the close event; only wasClean is false.
    #[tokio::test]
    async fn failed_reply_keeps_the_peer_close_code_and_reason() {
        use tokio::io::AsyncWriteExt;
        let (a, mut peer) = tokio::io::duplex(64);
        let socket = Socket::start(MAX_MESSAGE, async move { Ok((Frames { io: a, role: Role::Server, max: MAX_MESSAGE }, String::new())) }, #[cfg(feature = "inspect")] None);
        let test = async {
            assert!(matches!(socket.receive().await.unwrap(), Event::Open(_)));
            // masked Close(1000, "bye"), then the peer vanishes.
            let key = [1u8, 2, 3, 4];
            let body: Vec<u8> = [3u8, 232, b'b', b'y', b'e'].iter().enumerate().map(|(i, v)| v ^ key[i % 4]).collect();
            peer.write_all(&[0x88, 0x85]).await.unwrap();
            peer.write_all(&key).await.unwrap();
            peer.write_all(&body).await.unwrap();
            drop(peer);
            match socket.receive().await.unwrap() {
                Event::Close(1000, reason, false) => assert_eq!(reason, "bye"),
                other => panic!("{:?}", matches!(other, Event::Close(..))),
            }
        };
        tokio::time::timeout(Duration::from_secs(10), test).await.unwrap();
    }

    // close() is a strict no-op once called, and after the connection is gone.
    #[tokio::test]
    async fn close_is_idempotent() {
        let socket = Socket::start(MAX_MESSAGE, std::future::pending::<Result<(Frames<tokio::io::DuplexStream>, String), NetError>>(), #[cfg(feature = "inspect")] None);
        for _ in 0..(MAX_COMMANDS + 3) { socket.close(1000, String::new()).unwrap(); }
        assert_eq!(socket.commands.capacity(), MAX_COMMANDS);
        let gone = Socket::start(MAX_MESSAGE, async { Err::<(Frames<tokio::io::DuplexStream>, String), _>(failure("refused")) }, #[cfg(feature = "inspect")] None);
        assert!(gone.receive().await.is_err());
        gone.close(1000, String::new()).unwrap();
        gone.close(3000, "x".into()).unwrap();
        // send() on a connection that is gone drops the message and counts it (WHATWG)
        gone.text("late".into()).unwrap();
        assert_eq!((gone.closing(), gone.buffered_amount()), (true, 4));
    }

    // Buffered_amount() must not truncate discarded counts across the 32-bit boundary.
    #[tokio::test]
    async fn discarded_buffered_amount_preserves_counts_past_u32_max() {
        use tokio::io::AsyncWriteExt;
        let (a, mut peer) = tokio::io::duplex(64);
        let socket = Socket::start(MAX_MESSAGE, async move { Ok((Frames { io: a, role: Role::Server, max: MAX_MESSAGE }, String::new())) }, #[cfg(feature = "inspect")] None);
        let test = async {
            assert!(matches!(socket.receive().await.unwrap(), Event::Open(_)));
            // Masked Close(1000) seals the socket once received.
            let key = [1u8, 2, 3, 4];
            let body = [3u8 ^ key[0], 232 ^ key[1]];
            peer.write_all(&[0x88, 0x82]).await.unwrap();
            peer.write_all(&key).await.unwrap();
            peer.write_all(&body).await.unwrap();
            assert!(matches!(socket.receive().await.unwrap(), Event::Close(1000, _, true)));
            assert!(socket.closing());
            let chunk: usize = 1 << 30;
            for _ in 0..4 {
                let _ = socket.blob(chunk).unwrap();
            }
            let _ = socket.blob(7).unwrap();
            assert_eq!(socket.buffered_amount(), 4 * (chunk as u64) + 7);
        };
        tokio::time::timeout(Duration::from_secs(5), test).await.unwrap();
    }
}

// One logical socket per drive future, independent of Tokio thread migration.
// Observe complete messages only, and only after a successful sink flush.
#[cfg(feature = "inspect")]
tokio::task_local! {
    pub(crate) static TRACE: Option<(lith_inspector::network::Socket, Role)>;
}
#[cfg(feature = "inspect")]
fn observe(message: &Message, sent: bool) {
    let bytes: &[u8] = match message {
        Message::Text(text) => text.as_bytes(),
        Message::Binary(bytes) => bytes,
        _ => return,
    };
    let _ = TRACE.try_with(|trace| {
        if let Some((socket, role)) = trace {
            socket.message(sent, sent == (*role == Role::Client), message.is_binary(), bytes);
        }
    });
}

#[cfg(feature = "inspect")]
async fn put<S: AsyncRead + AsyncWrite + Unpin>(sink: &mut WebSocketStream<S>, message: Message) -> Result<(), NetError> {
    throttle(true, message.len()).await;
    let sent = message.clone();
    match sink.send(message).await {
        Ok(()) => { observe(&sent, true); Ok(()) }
        Err(Error::ConnectionClosed) => Ok(()),
        Err(e) => Err(failure(e)),
    }
}

#[cfg(feature = "inspect")]
async fn traced(
    trace: Option<(lith_inspector::network::Socket, Role)>,
    run: impl Future<Output = Result<(), NetError>>,
) -> Result<(), NetError> {
    if let Some((socket, Role::Client)) = &trace {
        if socket.conditions().offline {
            socket.error("net::ERR_INTERNET_DISCONNECTED");
            return Err(failure("Network offline"));
        }
        if !socket.conditions().latency.is_zero() { tokio::time::sleep(socket.conditions().latency).await; }
    }
    TRACE.scope(trace, run).await
}

#[cfg(feature = "inspect")]
async fn throttle(sent: bool, len: usize) {
    let rate = TRACE.try_with(|trace| match trace {
        Some((socket, Role::Client)) if sent => socket.conditions().upload,
        Some((socket, Role::Client)) => socket.conditions().download,
        _ => 0.0,
    }).unwrap_or_default();
    if rate > 0.0 { tokio::time::sleep(lith_inspector::network::Conditions::delay(rate, len)).await; }
}

#[cfg(feature = "inspect")]
async fn receive_message(message: &Message) {
    throttle(false, message.len()).await;
    observe(message, false);
}
