//! A shared D-Bus client over [`Connection`]: one reader thread per connection hands each method reply to the call
//! waiting on its serial (a [`Reply`] future: no executor or async runtime needed) and every signal to a handler, so
//! calls may overlap and signals arrive while calls wait. The handlers are dropped when the connection
//! ends (so what they own can tell its owner). A method call addressed to us goes to the method handler
//! ([`Client::set_method_handler`], e.g. [`crate::server::serve`]) and is answered with
//! `org.freedesktop.DBus.Error.UnknownMethod` while none is set. This is what
//! `dbus` of `lith:ffi` (crates/lith-bus-rt) and `lapis-host` run on it.
use crate::conn::{send_bytes, Connection, MatchRule, BUS_NAME, BUS_PATH};
use crate::message::NO_REPLY_EXPECTED;
use crate::wire::Value;
use crate::{Error, Message, MessageType, Result};
use std::collections::HashMap;
use std::future::Future;
use std::net::Shutdown;
use crate::socket::UnixStream;
use std::pin::Pin;
use parking_lot::Mutex;
use std::sync::{mpsc, Arc};
use std::task::{Context, Poll};
use tokio::sync::oneshot;

/// What receives the signals of a connection (on its reader thread).
pub type SignalHandler = Box<dyn FnMut(Message) + Send>;
/// What answers the method calls addressed to a connection (on its reader thread): the reply (a method return or an
/// error made from the call), sent unless the call said `NO_REPLY_EXPECTED`. It runs on the thread that reads the
/// replies, so it must never wait for a reply on the same connection.
pub type MethodHandler = Box<dyn FnMut(&Message) -> Message + Send>;

/// What receives the method calls addressed to a connection when it answers them later, from any thread: it gets the call
/// and the [`Responder`] to answer it with. It runs on the reader thread, so it must return promptly (hand the call on).
pub type CallHandler = Arc<dyn Fn(Message, Responder) + Send + Sync>;

/// The right to answer one method call, kept while the answer is worked out elsewhere. Dropped unused, it answers
/// `UnknownMethod`, so no caller waits for an object that went away.
pub struct Responder {
    shared: std::sync::Weak<Shared>,
    reader: std::thread::ThreadId,
    /// The answer when none is given; None: answered, or the call said `NO_REPLY_EXPECTED`
    unanswered: Option<Message>,
}

impl Responder {
    fn new(shared: &Arc<Shared>, call: &Message) -> Responder {
        Responder { shared: Arc::downgrade(shared), reader: std::thread::current().id(), unanswered: (call.flags & NO_REPLY_EXPECTED == 0).then(|| unknown(call)) }
    }

    /// Sends `reply` (made with [`Message::method_return`] / [`Message::error`] from the call), unless the call said
    /// `NO_REPLY_EXPECTED` or the connection is gone.
    pub fn reply(mut self, reply: Message) -> Result<()> {
        if self.unanswered.take().is_none() {
            return Ok(());
        }
        self.send(reply)
    }

    fn send(&self, reply: Message) -> Result<()> {
        let Some(shared) = self.shared.upgrade() else { return Ok(()) };
        if std::thread::current().id() == self.reader {
            shared.queue_reply(reply);
            return Ok(());
        }
        match shared.answer(reply) {
            Err(Error::Io(_)) | Ok(()) => Ok(()),
            Err(e) => Err(e),
        }
    }
}

impl Drop for Responder {
    fn drop(&mut self) {
        if let Some(reply) = self.unanswered.take() {
            let _ = self.send(reply);
        }
    }
}

/// The reply to one call. A dropped connection also closes its pending senders.
pub struct Reply(oneshot::Receiver<Result<Message>>);

fn received(value: std::result::Result<Result<Message>, oneshot::error::RecvError>) -> Result<Message> {
    value.unwrap_or_else(|_| Err(Error::Io("the connection is gone".into())))
}

impl Future for Reply {
    type Output = Result<Message>;
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<Message>> {
        Pin::new(&mut self.0).poll(cx).map(received)
    }
}

impl Reply {
    /// Blocks a synchronous caller outside a Tokio runtime.
    pub fn wait(self) -> Result<Message> {
        received(self.0.blocking_recv())
    }
}

struct Writer {
    stream: UnixStream,
    next_serial: u32,
    unix_fd: bool,
}

struct Shared {
    /// To shut the socket down while a write holds `writer`
    socket: UnixStream,
    /// The reader thread: what it sends goes through the reply queue.
    reader: std::sync::OnceLock<std::thread::ThreadId>,
    writer: Mutex<Writer>,
    pending: Mutex<Pending>,
    handler: Mutex<Option<SignalHandler>>,
    methods: Mutex<Option<MethodHandler>>,
    calls: Mutex<Calls>,
}

#[derive(Default)]
struct Calls {
    next: u64,
    /// The last one gets the calls
    handlers: Vec<(u64, CallHandler)>,
}

#[derive(Default)]
struct Pending {
    replies: Option<mpsc::SyncSender<Message>>,
    slots: HashMap<u32, oneshot::Sender<Result<Message>>>,
    /// Why the connection ended, set by `close` or by the reader that stopped: every later call fails with it.
    closed: Option<Error>,
}

impl Shared {
    // The only reader must never wait for a write or for space on the reply queue.
    fn queue_reply(&self, reply: Message) {
        if self.pending.lock().replies.as_ref().is_some_and(|q| q.try_send(reply).is_err()) {
            // The peer stopped reading. End the connection rather than lose a reply.
            let _ = self.socket.shutdown(Shutdown::Both);
        }
    }

    fn send(&self, m: Message) -> Result<u32> {
        self.send_as(m, |_| Ok(()))
    }

    /// Sends a reply. One that cannot be sent (too large, descriptors not agreed) goes out as an error, so its caller
    /// does not wait for ever; the reason is also returned.
    fn answer(&self, reply: Message) -> Result<()> {
        let call = Message { serial: reply.reply_serial.unwrap_or(0), sender: reply.destination.clone(), ..Message::default() };
        match self.send(reply) {
            Ok(_) => Ok(()),
            Err(e @ Error::Io(_)) => Err(e),
            Err(e) => {
                self.send(Message::error(&call, "org.freedesktop.DBus.Error.Failed", &e.to_string()))?;
                Err(e)
            }
        }
    }

    /// `sending` is told the serial before the first byte goes out. A write waits as long as the peer does not read, so
    /// nothing else may be locked around it.
    fn send_as(&self, mut m: Message, sending: impl FnOnce(u32) -> Result<()>) -> Result<u32> {
        let mut w = self.writer.lock();
        let serial = w.next_serial;
        w.next_serial = w.next_serial.checked_add(1).unwrap_or(1);
        m.serial = serial;
        let bytes = m.encode()?;
        sending(serial)?;
        send_bytes(&w.stream, w.unix_fd, &m, &bytes)?;
        Ok(serial)
    }

    fn ended(&self) -> bool {
        self.pending.lock().closed.is_some()
    }

    fn drop_handlers(&self) {
        // taken out first: dropping one may come back here
        let handlers = (self.handler.lock().take(), self.methods.lock().take(), std::mem::take(&mut self.calls.lock().handlers));
        drop(handlers);
    }

    /// A handler set after the connection ended is dropped like the ones before.
    fn handler_set(&self) {
        if self.ended() {
            self.drop_handlers();
        }
    }
}

impl Drop for Shared {
    fn drop(&mut self) {
        let _ = self.socket.shutdown(Shutdown::Both);
    }
}

/// A bus connection shared by any number of threads; dropping the last clone shuts the socket down (or call [`Client::close`] earlier).
#[derive(Clone)]
pub struct Client {
    shared: Arc<Shared>,
    unique_name: String,
}

impl Client {
    /// Connects to `address`, says `Hello` and starts the reader thread. Signals go to the handler set with
    /// [`Client::set_signal_handler`] (dropped while none is set).
    pub fn open(address: &str) -> Result<Client> {
        let conn = Connection::open(address)?;
        Client::start(conn)
    }

    fn start(conn: Connection) -> Result<Client> {
        let unique_name = conn.unique_name.clone().unwrap_or_default();
        let (stream, next_serial, queued, mut frames, unix_fd) = conn.into_parts();
        let reader = stream.try_clone()?;
        let (replies, outgoing) = mpsc::sync_channel(256);
        let shared = Arc::new(Shared {
            socket: stream.try_clone()?,
            reader: std::sync::OnceLock::new(),
            writer: Mutex::new(Writer { stream, next_serial, unix_fd }),
            pending: Mutex::new(Pending { replies: Some(replies), ..Pending::default() }),
            handler: Mutex::new(None),
            methods: Mutex::new(None),
            calls: Mutex::default(),
        });
        let writer = Arc::downgrade(&shared);
        std::thread::Builder::new().name("lith-dbus-replies".into()).spawn(move || {
            for reply in outgoing {
                let Some(shared) = writer.upgrade() else { return };
                if matches!(shared.answer(reply), Err(Error::Io(_))) { return; }
            }
        })?;
        let weak = Arc::downgrade(&shared);
        std::thread::Builder::new().name("lith-dbus".into()).spawn(move || {
            let mut queued = queued.into_iter();
            let why = loop {
                let m = match queued.next() {
                    Some(m) => Ok(m),
                    None => frames.read(&reader),
                };
                let Some(shared) = weak.upgrade() else { return };
                shared.reader.get_or_init(|| std::thread::current().id());
                match m {
                    Ok(m) => dispatch(&shared, m),
                    Err(e) => break e,
                }
            };
            if let Some(shared) = weak.upgrade() {
                let _ = shared.socket.shutdown(Shutdown::Both);
                let (why, slots) = {
                    let mut p = shared.pending.lock();
                    let why = p.closed.get_or_insert(why).clone();
                    p.replies = None; // wake the reply writer even if Client handles remain
                    (why, std::mem::take(&mut p.slots))
                };
                for slot in slots.into_values() {
                    let _ = slot.send(Err(why.clone()));
                }
                shared.drop_handlers();
            }
        })?;
        Ok(Client { shared, unique_name })
    }

    /// The unique name the bus gave this connection (`:1.42`).
    pub fn unique_name(&self) -> &str {
        &self.unique_name
    }

    /// The connection has ended: every call fails.
    pub fn closed(&self) -> bool {
        self.shared.ended()
    }

    /// Replaces the signal handler (`None` drops signals). The handler runs on the reader thread.
    pub fn set_signal_handler(&self, handler: Option<SignalHandler>) {
        let old = std::mem::replace(&mut *self.shared.handler.lock(), handler);
        drop(old);
        self.shared.handler_set();
    }

    /// Adds a call handler: the last one added gets every call addressed to us, before the method handler, until
    /// [`Client::remove_call_handler`] gives them back to the one before it.
    pub fn add_call_handler(&self, handler: CallHandler) -> u64 {
        let id = {
            let mut calls = self.shared.calls.lock();
            calls.next += 1;
            let id = calls.next;
            calls.handlers.push((id, handler));
            id
        };
        self.shared.handler_set();
        id
    }

    pub fn remove_call_handler(&self, id: u64) {
        let removed = {
            let handlers = &mut self.shared.calls.lock().handlers;
            handlers.iter().position(|(i, _)| *i == id).map(|i| handlers.remove(i))
        };
        drop(removed);
    }

    /// Replaces the method handler (`None`: every call addressed to us is answered `UnknownMethod`).
    pub fn set_method_handler(&self, handler: Option<MethodHandler>) {
        *self.shared.methods.lock() = handler;
        self.shared.handler_set();
    }

    /// Sends a method call; the future is its reply. With `NO_REPLY_EXPECTED` set it completes once the call is sent,
    /// with an empty method return.
    pub fn call(&self, m: Message) -> Reply {
        let no_reply = m.flags & NO_REPLY_EXPECTED != 0;
        let (tx, rx) = oneshot::channel();
        let (mut tx, mut slot) = (Some(tx), None);
        let sent = self.shared.send_as(m, |serial| {
            let mut p = self.shared.pending.lock();
            if let Some(error) = &p.closed {
                return Err(error.clone());
            }
            if !no_reply {
                p.slots.extend(tx.take().map(|tx| (serial, tx)));
                slot = Some(serial);
            }
            Ok(())
        });
        let result = match sent {
            Ok(_) if !no_reply => return Reply(rx),
            Ok(serial) => {
                let mut done = Message::method_call(None, "/", None, "None");
                done.kind = MessageType::MethodReturn;
                done.reply_serial = Some(serial);
                Ok(done)
            }
            Err(e) => Err(e),
        };
        // a slot that is gone was settled when the connection ended
        if let Some(tx) = tx.or_else(|| self.shared.pending.lock().slots.remove(&slot?)) {
            let _ = tx.send(result);
        }
        Reply(rx)
    }

    fn bus_call(&self, member: &str, args: &[Value]) -> Result<Reply> {
        Ok(self.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), member).with_values(args)?))
    }
    pub fn add_match(&self, rule: &MatchRule) -> Result<Reply> {
        self.bus_call("AddMatch", &[Value::Str(rule.text())])
    }
    pub fn remove_match(&self, rule: &MatchRule) -> Result<Reply> {
        self.bus_call("RemoveMatch", &[Value::Str(rule.text())])
    }

    /// Emits a signal (no reply). From a handler on the reader thread it is queued behind the replies, since that thread
    /// must never wait for a write.
    pub fn emit(&self, m: Message) -> Result<()> {
        if self.shared.reader.get() == Some(&std::thread::current().id()) {
            self.shared.queue_reply(m);
            return Ok(());
        }
        self.shared.send(m).map(|_| ())
    }

    /// Frees the slots of calls whose [`Reply`] was dropped (a caller that stopped waiting).
    pub fn forget_abandoned(&self) {
        self.shared.pending.lock().slots.retain(|_, slot| !slot.is_closed());
    }

    /// Shuts the socket down: the reader thread ends and every waiting call fails, also one still being written. The connection
    /// counts as ended at once, not when the reader has seen it.
    pub fn close(&self) {
        self.shared.pending.lock().closed.get_or_insert_with(|| Error::Io("the connection closed".into()));
        let _ = self.shared.socket.shutdown(Shutdown::Both);
    }
}

fn unknown(m: &Message) -> Message {
    let text = format!("no object exports {}.{} here", m.interface.as_deref().unwrap_or(""), m.member.as_deref().unwrap_or(""));
    Message::error(m, "org.freedesktop.DBus.Error.UnknownMethod", &text)
}

fn dispatch(shared: &Arc<Shared>, m: Message) {
    match m.kind {
        MessageType::MethodReturn | MessageType::Error => {
            let Some(serial) = m.reply_serial else { return };
            let Some(slot) = shared.pending.lock().slots.remove(&serial) else { return };
            let value = if m.kind == MessageType::Error {
                Err(Error::Remote { name: m.error_name.clone().unwrap_or_default(), message: m.first_string().unwrap_or_default() })
            } else {
                Ok(m)
            };
            let _ = slot.send(value);
        }
        MessageType::Signal => {
            if let Some(h) = shared.handler.lock().as_mut() {
                h(m);
            }
        }
        MessageType::MethodCall => {
            let handler = shared.calls.lock().handlers.last().map(|(_, h)| h.clone());
            if let Some(h) = handler {
                let responder = Responder::new(shared, &m);
                h(m, responder);
                return;
            }
            let reply = match shared.methods.lock().as_mut() {
                Some(h) => h(&m),
                None => unknown(&m),
            };
            if m.flags & NO_REPLY_EXPECTED == 0 {
                shared.queue_reply(reply);
            }
        }
    }
}

#[test]
fn replies_work_without_a_runtime() {
    let (tx, rx) = oneshot::channel();
    let mut reply = Reply(rx);
    let mut cx = Context::from_waker(std::task::Waker::noop());
    assert!(Pin::new(&mut reply).poll(&mut cx).is_pending());
    drop(tx);
    assert!(matches!(Pin::new(&mut reply).poll(&mut cx), Poll::Ready(Err(Error::Io(_)))));

    let (tx, rx) = oneshot::channel();
    let worker = std::thread::spawn(move || tx.send(Err(Error::Io("disconnected".into()))).unwrap());
    assert!(matches!(Reply(rx).wait(), Err(Error::Io(reason)) if reason == "disconnected"));
    worker.join().unwrap();
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::conn::FrameState;
    use std::io::Write;
    use std::time::Duration;

    /// A client and the other end of its connection.
    pub(crate) fn pair() -> (Client, UnixStream) {
        let (near, far) = UnixStream::pair().unwrap();
        far.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        (Client::start(Connection::over(near)).unwrap(), far)
    }

    pub(crate) fn responder(client: &Client, call: &Message) -> Responder {
        Responder::new(&client.shared, call)
    }

    fn within<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> T {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || tx.send(work()));
        rx.recv_timeout(Duration::from_secs(5)).expect("did not end")
    }

    #[test]
    fn a_reply_that_cannot_be_sent_becomes_an_error_and_a_lost_peer_fails_calls_at_once() {
        let (near, far) = UnixStream::pair().unwrap();
        far.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        let mut connection = Connection::over(near);
        connection.unix_fd = false;
        let client = Client::start(connection).unwrap();
        let mut call = Message::method_call(None, "/", None, "Open");
        call.serial = 7;
        let fd = crate::Fd::new(std::io::pipe().unwrap().0.into());
        let reply = Message::method_return(&call).with_values(&[Value::Fd(0)]).unwrap().with_fds(vec![fd]);
        let responder = responder(&client, &call);
        assert!(within(move || responder.reply(reply)).is_err());
        let got = FrameState::default().read(&far).unwrap();
        assert_eq!((got.kind, got.reply_serial), (MessageType::Error, Some(7)));
        let pending = client.call(Message::method_call(None, "/", None, "Never"));
        drop(far);
        assert!(within(move || pending.wait()).is_err());
    }

    #[test]
    fn a_write_the_peer_does_not_take_holds_up_neither_replies_nor_close() {
        let (client, mut far) = pair();
        let exporter = crate::exports::Exporter::new(client.clone(), Box::new(|_| {}));
        let decl = crate::exports::Declaration { name: "org.example.X".into(), properties: vec![("V".into(), "u".into(), true)], ..Default::default() };
        exporter.declare("/x", &decl).unwrap();
        let first = client.call(Message::method_call(None, "/", None, "First"));
        let asked = FrameState::default().read(&far).unwrap();
        let writer = client.clone();
        let big = Message::method_call(None, "/", None, "Big").with_values(&[Value::Str("x".repeat(8 << 20))]).unwrap();
        let blocked = std::thread::spawn(move || writer.call(big).wait());
        // the write is under way once its first bytes are here, and stops when the socket is full
        std::io::Read::read_exact(&mut far, &mut [0; 16]).unwrap();
        let mut incoming = Message::method_call(None, "/", None, "Unknown");
        incoming.serial = 2;
        far.write_all(&incoming.encode().unwrap()).unwrap();
        // a Set announces PropertiesChanged from the reader thread
        let set = [Value::str("org.example.X"), Value::str("V"), Value::variant(Value::U32(1))];
        let mut incoming = Message::method_call(None, "/x", Some("org.freedesktop.DBus.Properties"), "Set").with_values(&set).unwrap();
        incoming.serial = 3;
        far.write_all(&incoming.encode().unwrap()).unwrap();
        let mut answer = Message::method_return(&asked);
        answer.serial = 1;
        far.write_all(&answer.encode().unwrap()).unwrap();
        assert_eq!(within(move || first.wait()).unwrap().reply_serial, Some(asked.serial));
        within(move || client.close());
        assert!(within(move || blocked.join().unwrap()).is_err());
    }

    #[test]
    fn a_closed_connection_has_ended_before_the_reader_sees_it() {
        for _ in 0..200 {
            let (client, _far) = pair();
            client.close();
            assert!(client.closed());
            assert!(matches!(client.call(Message::method_call(None, "/", None, "Any")).wait(), Err(Error::Io(why)) if why == "the connection closed"));
        }
    }

    #[test]
    fn dropping_the_last_client_shuts_the_socket_and_exits_the_reader() {
        let (client, mut far) = pair();
        far.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
        drop(client);
        let mut buf = [0u8; 8];
        let n = within(move || std::io::Read::read(&mut far, &mut buf)).unwrap();
        assert_eq!(n, 0, "Shared::drop must shutdown the socket so the reader thread and peer wake promptly");
    }
}
