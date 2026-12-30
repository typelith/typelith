//! `lith:native:dbus` (feature `native`): the entry points the TS `DBusTransport` (`packages/bindgen-dbus`, the module's only
//! importer) performs a `lith bindgen dbus` member table through. Flat scalars and bytes only: the TS side keeps the
//! member table, the proxy handles and the match bookkeeping.
//!
//! A call answers with a `lith bindgen` reply envelope (runtime/transport.ts): u8 0 + the Bincode-LE of the out
//! signature, or u8 1 + str code + str message. A D-Bus error reply, a lost connection and a body that does not convert
//! are all envelopes, so the promise never rejects; the code is the D-Bus error name (`PERMISSION_DENIED` for
//! `AccessDenied` / `AuthFailed`, `INTERNAL` for failures of this side) and the generated module raises `PlatformError`.
//!
//! Signals go to a [`DBusListener`]'s Port (open only while the TS side has live matches, so the program can exit),
//! with descriptor-bearing bodies claimed only after TS checks the subscription and signature.
//!
//! The user's staticlib must name this crate (`pub use lith_dbus;`, as `lith-prebuild` does on Linux), otherwise rustc
//! does not link it and the exports are dropped.
use crate::bincode::{
    body_from_bincode_fds, body_to_bincode_fds, values_from_bincode, values_from_bincode_fds, values_to_bincode,
    values_to_bincode_fds,
};
use crate::blocking::blocking;
use crate::exports::{Event, Exporter};
use crate::secret::SecretSession;
use crate::Fd;
use crate::client::{Client, Reply};
use crate::conn::{session_address, system_address};
use crate::message::NO_REPLY_EXPECTED;
use crate::wire::Value;
use crate::{Error, Message};
use lith::{OwnedBytes, Pinned, Port, Scope, SysError};
use nix::poll::{poll, PollFd, PollFlags, PollTimeout};
use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::os::fd::{AsFd, OwnedFd};
use std::sync::atomic::{AtomicU32, Ordering};
use parking_lot::Mutex;
use std::sync::Arc;

lith::native_module!(name = "dbus", owner = "@typelith/bindgen-dbus");

const PROPERTIES: &str = "org.freedesktop.DBus.Properties";

fn failure(e: Error) -> SysError {
    SysError::new("EDBUS", "dbus", e.to_string())
}

fn envelope_err(code: &str, message: &str) -> Vec<u8> {
    let mut out = vec![1u8];
    for s in [code, message] {
        out.extend_from_slice(&(s.len() as u64).to_le_bytes());
        out.extend_from_slice(s.as_bytes());
    }
    out
}

fn envelope_of(e: &Error) -> Vec<u8> {
    match e {
        Error::Remote { name, message } => {
            let code = match name.as_str() {
                "org.freedesktop.DBus.Error.AccessDenied" | "org.freedesktop.DBus.Error.AuthFailed" => "PERMISSION_DENIED",
                other => other,
            };
            let text = if code == name { message.clone() } else { format!("{name}: {message}") };
            envelope_err(code, &text)
        }
        other => envelope_err("INTERNAL", &other.to_string()),
    }
}

/// Stage unique non-zero FD IDs under `FDS` lock and publish them only after `encode` succeeds.
fn with_staged_fds(has_fds: bool, encode: impl FnOnce(&mut dyn FnMut(&Fd) -> u32) -> crate::Result<Vec<u8>>) -> crate::Result<(Vec<u8>, Vec<u32>)> {
    if !has_fds {
        return Ok((encode(&mut |_| 0)?, Vec::new()));
    }
    let mut table = FDS.lock();
    let mut handles: Vec<(u32, Fd)> = Vec::new();
    let mut overflow = false;
    let body = encode(&mut |fd| match next_free_fd_id(&table, &handles) {
        Some(id) => { handles.push((id, fd.clone())); id }
        None => { overflow = true; 0 }
    })?;
    if overflow {
        return Err(Error::Invalid("fd handle table exhausted".into()));
    }
    let ids = handles.iter().map(|(id, _)| *id).collect();
    table.extend(handles);
    Ok((body, ids))
}

/// The reply's body as the Bincode-LE of `out` (the reply must carry exactly that signature), plus registered FD handles.
fn reply_bincode_with_handles(reply: &Message, out: &str) -> crate::Result<(Vec<u8>, Vec<u32>)> {
    if reply.signature != out {
        return Err(Error::Wire(format!("the reply's signature is \"{}\", the interface says \"{out}\"", reply.signature)));
    }
    with_staged_fds(!reply.fds.is_empty(), |reg| body_to_bincode_fds(out, &reply.body, reply.big_endian, &reply.fds, reg))
}

fn reply_bincode(reply: &Message, out: &str) -> crate::Result<Vec<u8>> {
    reply_bincode_with_handles(reply, out).map(|(body, _)| body)
}

fn values_bincode_with_handles(values: &[Value], fds: &[Fd]) -> crate::Result<(Vec<u8>, Vec<u32>)> {
    if fds.is_empty() {
        return Ok((values_to_bincode(values)?, Vec::new()));
    }
    with_staged_fds(true, |reg| values_to_bincode_fds(values, fds, reg))
}

/// `timeout_ms` 0: wait as long as the other side takes (a call may be waiting for a person).
async fn settle(client: &Client, timeout_ms: u32, reply: crate::Result<Reply>, out: impl FnOnce(Message) -> crate::Result<Vec<u8>>) -> Vec<u8> {
    let result = match reply {
        Ok(r) if timeout_ms == 0 => r.await.and_then(out),
        Ok(r) => match tokio::time::timeout(std::time::Duration::from_millis(timeout_ms.into()), r).await {
            Ok(answered) => answered.and_then(out),
            Err(_) => {
                client.forget_abandoned();
                Err(Error::Remote { name: "org.freedesktop.DBus.Error.NoReply".into(), message: format!("no reply within {timeout_ms} ms") })
            }
        },
        Err(e) => Err(e),
    };
    match result {
        Ok(bytes) => [&[0u8][..], &bytes].concat(),
        Err(e) => envelope_of(&e),
    }
}

// The descriptor table: a `h` of a Bincode buffer is a handle (u32, never 0) into it, so no raw descriptor number ever
// reaches TypeScript and nothing needs `unsafe` to wrap one. A handle the TS side receives is its to `DBusFd.close`; one it
// sends stays in the table (the message carries a duplicate of it) until it is closed.
static FDS: std::sync::LazyLock<Mutex<HashMap<u32, Fd>>> = std::sync::LazyLock::new(Default::default);
static NEXT_FD: AtomicU32 = AtomicU32::new(1);
/// What wakes the reads of a handle: a byte nobody takes, written when it is closed.
type Wake = Arc<(std::io::PipeReader, std::io::PipeWriter)>;
static READING: std::sync::LazyLock<Mutex<HashMap<u32, Wake>>> = std::sync::LazyLock::new(Default::default);

fn next_free_fd_id(table: &HashMap<u32, Fd>, reserved: &[(u32, Fd)]) -> Option<u32> {
    for _ in 0..u32::MAX {
        let id = NEXT_FD.fetch_add(1, Ordering::Relaxed);
        if id != 0 && !table.contains_key(&id) && !reserved.iter().any(|(r, _)| *r == id) {
            return Some(id);
        }
    }
    None
}

fn fd_register(fd: &Fd) -> crate::Result<u32> {
    let mut table = FDS.lock();
    let id = next_free_fd_id(&table, &[]).ok_or_else(|| Error::Invalid("fd handle table exhausted".into()))?;
    table.insert(id, fd.clone());
    Ok(id)
}

fn unregister_fds(ids: &[u32]) {
    if ids.is_empty() {
        return;
    }
    let mut table = FDS.lock();
    for id in ids {
        table.remove(id);
    }
}

fn fd_lookup(id: u32) -> crate::Result<Fd> {
    FDS.lock().get(&id).cloned().ok_or_else(|| Error::Invalid(format!("no fd handle {id}")))
}

fn single_value(signature: &str, mut values: Vec<Value>) -> crate::Result<Value> {
    if values.len() != 1 { return Err(Error::Invalid(format!("a property is one value, \"{signature}\" is not"))); }
    Ok(values.pop().unwrap())
}

fn property_value(signature: &str, body: &[u8]) -> crate::Result<Value> {
    single_value(signature, values_from_bincode(signature, body)?)
}

fn property_value_fds(signature: &str, body: &[u8]) -> crate::Result<(Value, Vec<Fd>)> {
    let (values, fds) = values_from_bincode_fds(signature, body, &mut fd_lookup)?;
    Ok((single_value(signature, values)?, fds))
}

fn opt(s: String) -> Option<String> {
    if s.is_empty() { None } else { Some(s) }
}

/// One bus connection (session, system or an address), shared by every proxy of that bus.
#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct DBusConnection {
    client: Client,
}

impl lith::ValueCodec for DBusConnection {
    fn encode<'h>(self, scope: &lith::Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
        Ok(self.into_managed(scope)?.erase())
    }
    fn decode(value: lith::Managed<'_, lith::Any>) -> lith::Result<Self> {
        let scope = value.decode_scope();
        value.downcast::<DBusConnection>()?.with(&scope, |v| v.clone())
    }
}

#[lith::methods]
impl DBusConnection {
    /// Connects and says `Hello` (synchronously: a local socket). `kind`: 0 session, 1 system, 2 `address`.
    pub fn open(kind: u32, address: String) -> Result<DBusConnection, SysError> {
        let address = match kind {
            0 => session_address().map_err(failure)?,
            1 => system_address(),
            2 => address,
            _ => return Err(SysError::new("EINVAL", "dbus", format!("unknown bus kind {kind}"))),
        };
        Ok(DBusConnection { client: Client::open(&address).map_err(failure)? })
    }

    /// Exporting an optional desktop service must not wait for the bus handshake on the interface thread.
    pub async fn open_session() -> Result<DBusConnection, SysError> {
        blocking(|| DBusConnection::open(0, String::new())).await
    }

    /// The unique name the bus gave the connection (`:1.42`).
    pub fn unique_name(&self) -> String {
        self.client.unique_name().to_owned()
    }

    /// The connection has ended (closed here, or by the bus): every call answers with an error envelope.
    pub fn closed(&self) -> bool {
        self.client.closed()
    }

    /// Shuts the connection down (waiting calls answer with an error envelope).
    pub fn close(&self) {
        self.client.close();
    }

    /// A method call: `body` is the Bincode-LE of `input`; the envelope carries the Bincode-LE of `output`.
    #[allow(clippy::too_many_arguments)]
    pub async fn call(
        conn: DBusConnection,
        destination: String,
        path: String,
        interface: String,
        member: String,
        input: String,
        body: Vec<u8>,
        output: String,
        no_reply: bool,
        timeout_ms: u32,
    ) -> Result<Vec<u8>, SysError> {
        let message = Message::method_call(opt(destination).as_deref(), &path, opt(interface).as_deref(), &member);
        let reply = body_from_bincode_fds(&input, &body, &mut fd_lookup).and_then(|(b, fds)| message.with_body(&input, b).map(|m| m.with_fds(fds))).map(|mut m| {
            if no_reply {
                m.flags |= NO_REPLY_EXPECTED;
            }
            conn.client.call(m)
        });
        Ok(settle(&conn.client, timeout_ms, reply, |r| if no_reply { Ok(Vec::new()) } else { reply_bincode(&r, &output) }).await)
    }

    /// `org.freedesktop.DBus.Properties.Get`: the envelope carries the Bincode-LE of the value (of type `output`).
    #[allow(clippy::too_many_arguments)]
    pub async fn get_property(conn: DBusConnection, destination: String, path: String, interface: String, name: String, output: String, timeout_ms: u32) -> Result<Vec<u8>, SysError> {
        let reply = Message::method_call(opt(destination).as_deref(), &path, Some(PROPERTIES), "Get")
            .with_values(&[Value::Str(interface), Value::Str(name)])
            .map(|m| conn.client.call(m));
        Ok(settle(&conn.client, timeout_ms, reply, |r| match r.values()?.as_slice() {
            [Value::Variant(v)] if v.sig().to_string() == output => values_to_bincode(std::slice::from_ref(v)),
            [Value::Variant(v)] => Err(Error::Wire(format!("the property's type is \"{}\", the interface says \"{output}\"", v.sig()))),
            _ => Err(Error::Wire("Properties.Get's reply is not one variant".into())),
        })
        .await)
    }

    /// `org.freedesktop.DBus.Properties.Set` of the value whose Bincode-LE (of type `input`) is `body`.
    #[allow(clippy::too_many_arguments)]
    pub async fn set_property(conn: DBusConnection, destination: String, path: String, interface: String, name: String, input: String, body: Vec<u8>, timeout_ms: u32) -> Result<Vec<u8>, SysError> {
        let reply = property_value(&input, &body)
            .and_then(|value| {
                Message::method_call(opt(destination).as_deref(), &path, Some(PROPERTIES), "Set")
                    .with_values(&[Value::Str(interface), Value::Str(name), Value::variant(value)])
            })
            .map(|m| conn.client.call(m));
        Ok(settle(&conn.client, timeout_ms, reply, |_| Ok(Vec::new())).await)
    }

    /// `AddMatch` / `RemoveMatch` with a rule text the TS side built.
    pub async fn add_match(conn: DBusConnection, rule: String) -> Result<Vec<u8>, SysError> {
        conn.change_match("AddMatch", rule).await
    }
    pub async fn remove_match(conn: DBusConnection, rule: String) -> Result<Vec<u8>, SysError> {
        conn.change_match("RemoveMatch", rule).await
    }
}

impl DBusConnection {
    async fn change_match(self, member: &str, rule: String) -> Result<Vec<u8>, SysError> {
        use crate::conn::{BUS_NAME, BUS_PATH};
        let reply = Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), member)
            .with_values(&[Value::Str(rule)]).map(|m| self.client.call(m));
        Ok(settle(&self.client, 0, reply, |_| Ok(Vec::new())).await)
    }
}

/// An FD-bearing signal stays in the listener until TS finishes dispatch.
#[lith::record]
pub struct DBusSignal {
    sender: String,
    path: String,
    interface: String,
    member: String,
    signature: String,
    body: OwnedBytes,
    error: String,
    pub ticket: u32,
}

#[derive(Default)]
pub struct PendingSignals {
    next: u32,
    messages: HashMap<u32, Message>,
}

impl PendingSignals {
    pub fn post(&mut self, mut m: Message) -> DBusSignal {
        let mut signal = DBusSignal {
            sender: m.sender.take().unwrap_or_default(), path: m.path.take().unwrap_or_default(),
            interface: m.interface.take().unwrap_or_default(), member: m.member.take().unwrap_or_default(),
            signature: m.signature.clone(), body: OwnedBytes::from_vec(Vec::new()), error: String::new(), ticket: 0,
        };
        if m.fds.is_empty() {
            (signal.body, signal.error) = event_body(reply_bincode(&m, &m.signature));
        } else {
            loop {
                self.next = self.next.wrapping_add(1).max(1);
                if !self.messages.contains_key(&self.next) {
                    break;
                }
            }
            signal.ticket = self.next;
            self.messages.insert(self.next, m);
        }
        signal
    }

    pub fn finish(&mut self, ticket: u32) { self.messages.remove(&ticket); }

    // Each matching subscriber gets independently closeable handles.
    pub fn claim(&self, ticket: u32) -> crate::Result<Vec<u8>> {
        let m = self.messages.get(&ticket).ok_or_else(|| Error::Invalid("expired signal".into()))?;
        reply_bincode(m, &m.signature)
    }
}

/// Posts to a listener. Dropped with the signal handler, it posts the last event: no interface, the connection ended.
struct SignalPoster(Port<DBusSignal>);

impl Drop for SignalPoster {
    fn drop(&mut self) {
        self.0.post(PendingSignals::default().post(Message::signal("/", "", "")));
    }
}

/// Forwards a connection's signals to a Port while open (an open Port keeps the program alive). A signal
/// without an interface is the last one: the connection ended.
#[lith::class]
#[repr(C)]
pub struct DBusListener {
    client: Option<Client>,
    port: Option<Port<DBusSignal>>,
    pending: Arc<Mutex<PendingSignals>>,
}

#[lith::methods]
impl DBusListener {
    #[lith(record_port)]
    pub fn open(scope: &mut Scope<'_>, conn: Pinned<DBusConnection>, events: Port<DBusSignal>) -> lith::Result<Pinned<DBusListener>> {
        let client = conn.get(scope)?.with(scope, |c| c.client.clone())?;
        let poster = SignalPoster(events.clone());
        let pending = Arc::new(Mutex::new(PendingSignals::default()));
        let queue = pending.clone();
        client.set_signal_handler(Some(Box::new(move |m: Message| {
            let signal = queue.lock().post(m);
            poster.0.post(signal);
        })));
        DBusListener { client: Some(client), port: Some(events), pending }.into_managed(scope)?.pin()
    }

    pub fn claim(&self, ticket: u32) -> Result<Vec<u8>, SysError> {
        self.pending.lock().claim(ticket).map_err(failure)
    }

    pub fn finish(&self, ticket: u32) {
        self.pending.lock().finish(ticket);
    }

    /// Stops forwarding (again: no effect).
    #[lith(receiver)]
    pub fn close(listener: Pinned<DBusListener>, scope: &mut Scope<'_>) -> lith::Result<()> {
        let (client, port) = listener.get(scope)?.with_mut(scope, |l| {
            l.pending = Arc::default();
            (l.client.take(), l.port.take())
        })?;
        if let Some(client) = client {
            client.set_signal_handler(None);
        }
        if let Some(port) = port {
            port.close(scope)?;
        }
        Ok(())
    }
}

/// What a program does with the descriptors of a `h` value: the handles `lith:native:dbus` gives and takes. Every call
/// answers like [`DBusConnection::call`] does only where it returns bytes; `Result` ones raise.
#[lith::class]
#[repr(C)]
pub struct DBusFd {
    _unused: u8,
}

fn fd_failure(what: &str, e: std::io::Error) -> SysError {
    SysError::new("EIO", "dbus-fd", format!("{what}: {e}"))
}

#[lith::methods]
impl DBusFd {
    /// Opens `path` (`write`: for writing too, created if missing; `path_only`: an `O_PATH` descriptor, which the portals
    /// that take a file by descriptor, such as `Trash.TrashFile`, require and which cannot be read); returns the handle.
    pub fn open(path: String, write: bool, path_only: bool) -> Result<u32, SysError> {
        use std::os::unix::fs::OpenOptionsExt;
        let f = std::fs::OpenOptions::new().read(true).write(write && !path_only).create(write && !path_only).truncate(false).custom_flags(if path_only { 0o10000000 } else { 0 }).open(&path).map_err(|e| fd_failure(&path, e))?;
        fd_register(&Fd::new(OwnedFd::from(f))).map_err(failure)
    }

    /// A pipe: the read handle in the low 32 bits, the write handle in the high ones.
    pub fn pipe() -> Result<u64, SysError> {
        let (r, w) = std::io::pipe().map_err(|e| fd_failure("pipe", e))?;
        let rh = fd_register(&Fd::new(OwnedFd::from(r))).map_err(failure)?;
        let wh = match fd_register(&Fd::new(OwnedFd::from(w))) {
            Ok(id) => id,
            Err(e) => {
                unregister_fds(&[rh]);
                return Err(failure(e));
            }
        };
        Ok(rh as u64 | (wh as u64) << 32)
    }

    /// Reads up to `max` bytes (waiting for at least one; empty: end of stream) without holding a runtime thread; fails
    /// when the handle is closed meanwhile.
    pub async fn read(handle: u32, max: u32) -> Result<Vec<u8>, SysError> {
        let fd = fd_lookup(handle).map_err(failure)?;
        let file = fd.try_clone().map_err(failure)?;
        let wake = {
            // under the table's lock, so a close either finds this wake or has already removed the handle
            let fds = FDS.lock();
            if !fds.contains_key(&handle) {
                return Err(failure(Error::Invalid(format!("no fd handle {handle}"))));
            }
            match READING.lock().entry(handle) {
                Entry::Occupied(e) => e.get().clone(),
                Entry::Vacant(e) => e.insert(Arc::new(std::io::pipe().map_err(|e| fd_failure("pipe", e))?)).clone(),
            }
        };
        blocking(move || {
            let mut ready = [PollFd::new(file.as_fd(), PollFlags::POLLIN), PollFd::new(wake.0.as_fd(), PollFlags::POLLIN)];
            while let Err(e) = poll(&mut ready, PollTimeout::NONE) {
                if e != nix::errno::Errno::EINTR {
                    return Err(fd_failure("poll", e.into()));
                }
            }
            if ready[1].any() == Some(true) {
                return Err(failure(Error::Invalid(format!("fd handle {handle} was closed while it was read"))));
            }
            let mut buf = vec![0u8; max as usize];
            let n = std::fs::File::from(file).read(&mut buf).map_err(|e| fd_failure("read", e))?;
            buf.truncate(n);
            Ok(buf)
        })
        .await
    }

    /// Writes all of `data`.
    pub async fn write(handle: u32, data: Vec<u8>) -> Result<(), SysError> {
        let fd = fd_lookup(handle).map_err(failure)?;
        let file = fd.try_clone().map_err(failure)?;
        blocking(move || std::fs::File::from(file).write_all(&data).map_err(|e| fd_failure("write", e))).await
    }

    /// Forgets the handle and closes the descriptor (once no message still holds it).
    pub fn close(handle: u32) -> Result<(), SysError> {
        let mut fds = FDS.lock();
        if fds.remove(&handle).is_none() {
            return Err(failure(Error::Invalid(format!("no fd handle {handle}"))));
        }
        if let Some(wake) = READING.lock().remove(&handle) {
            (&wake.1).write_all(&[0]).map_err(|e| fd_failure("close", e))?;
        }
        Ok(())
    }
}

/// A Secret Service session (`org.freedesktop.Secret.Service.OpenSession`) of a connection; the key never leaves Rust.
#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct DBusSecretSession {
    client: Client,
    destination: String,
    session: Arc<SecretSession>,
}

impl lith::ValueCodec for DBusSecretSession {
    fn encode<'h>(self, scope: &lith::Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
        Ok(self.into_managed(scope)?.erase())
    }
    fn decode(value: lith::Managed<'_, lith::Any>) -> lith::Result<Self> {
        let scope = value.decode_scope();
        value.downcast::<DBusSecretSession>()?.with(&scope, |v| v.clone())
    }
}

#[lith::methods]
impl DBusSecretSession {
    /// Opens a session with `algorithm` (`plain` or `dh-ietf1024-sha256-aes128-cbc-pkcs7`) at `destination`
    /// (`org.freedesktop.secrets`); one round trip.
    pub async fn open(conn: DBusConnection, destination: String, algorithm: String) -> Result<DBusSecretSession, SysError> {
        let session = SecretSession::open(&conn.client, &destination, &algorithm).await.map_err(failure)?;
        Ok(DBusSecretSession { client: conn.client, destination, session: Arc::new(session) })
    }
    /// The session's object path (the first member of a `Secret`).
    pub fn path(&self) -> String {
        self.session.path().to_owned()
    }
    pub fn algorithm(&self) -> String {
        self.session.algorithm().to_owned()
    }
    /// The `Secret`'s parameters and value of `value`: u32 LE length of the parameters, the parameters, the value.
    pub fn encrypt(&self, value: Vec<u8>) -> Result<Vec<u8>, SysError> {
        let (parameters, data) = self.session.encrypt(&value).map_err(failure)?;
        let mut out = (parameters.len() as u32).to_le_bytes().to_vec();
        out.extend_from_slice(&parameters);
        out.extend_from_slice(&data);
        Ok(out)
    }
    /// The plaintext of a `Secret`'s parameters and value.
    pub fn decrypt(&self, parameters: Vec<u8>, value: Vec<u8>) -> Result<Vec<u8>, SysError> {
        Ok(self.session.decrypt(&parameters, &value).map_err(failure)?.to_vec())
    }
    /// `org.freedesktop.Secret.Session.Close`, without waiting for the answer.
    pub fn close(&self) {
        self.session.close(&self.client, &self.destination);
    }
}

/// An event of an exported object, for the owner's Port: `kind` 0 is a method call (`id` to answer with, `body` the
/// Bincode-LE of the declared in-arguments), 1 an accepted `Properties.Set` (`member` the property, `body` its value),
/// 2 the end of the connection.
#[lith::record]
pub struct DBusExportEvent {
    kind: u32,
    id: u32,
    path: String,
    interface: String,
    member: String,
    sender: String,
    signature: String,
    body: OwnedBytes,
    error: String,
}

/// The objects a connection exports (`crates/lith-dbus` [`Exporter`]); open only while the owner listens.
#[lith::class]
#[repr(C)]
pub struct DBusExporter {
    exporter: Option<Exporter>,
    port: Option<Port<DBusExportEvent>>,
    poster: Arc<Mutex<Option<Port<DBusExportEvent>>>>,
}

fn event_body_with_handles(result: crate::Result<(Vec<u8>, Vec<u32>)>) -> (OwnedBytes, String, Vec<u32>) {
    match result {
        Ok((b, handles)) => (OwnedBytes::from_vec(b), String::new(), handles),
        Err(e) => (OwnedBytes::from_vec(Vec::new()), e.to_string(), Vec::new()),
    }
}

fn event_body(result: crate::Result<Vec<u8>>) -> (OwnedBytes, String) {
    let (b, err, _) = event_body_with_handles(result.map(|v| (v, Vec::new())));
    (b, err)
}

fn export_event_with_handles(e: Event) -> (DBusExportEvent, Vec<u32>) {
    match e {
        Event::Closed => (
            DBusExportEvent {
                kind: 2, id: 0, path: String::new(), interface: String::new(), member: String::new(), sender: String::new(),
                signature: String::new(), body: OwnedBytes::from_vec(Vec::new()), error: String::new(),
            },
            Vec::new(),
        ),
        Event::Call { id, call } => {
            let (body, error, handles) = event_body_with_handles(reply_bincode_with_handles(&call, &call.signature));
            (
                DBusExportEvent {
                    kind: 0, id: id as u32, path: call.path.unwrap_or_default(), interface: call.interface.unwrap_or_default(),
                    member: call.member.unwrap_or_default(), sender: call.sender.unwrap_or_default(), signature: call.signature, body, error,
                },
                handles,
            )
        }
        Event::Set { path, interface, name, value, fds } => {
            let (body, error, handles) = event_body_with_handles(values_bincode_with_handles(std::slice::from_ref(&value), &fds));
            (
                DBusExportEvent { kind: 1, id: 0, path, interface, member: name, sender: String::new(), signature: value.sig().to_string(), body, error },
                handles,
            )
        }
    }
}

fn exporter(this: Pinned<DBusExporter>, scope: &mut Scope<'_>) -> lith::Result<Exporter> {
    this.get(scope)?.with(scope, |e| e.exporter.clone())?.ok_or_else(|| failure(Error::Invalid("the exporter is closed".into())).into())
}

#[lith::methods]
impl DBusExporter {
    /// Takes over the connection's incoming method calls until closed: declared objects are answered here, the rest is refused.
    #[lith(record_port)]
    pub fn open(scope: &mut Scope<'_>, conn: Pinned<DBusConnection>, events: Port<DBusExportEvent>) -> lith::Result<Pinned<DBusExporter>> {
        let client = conn.get(scope)?.with(scope, |c| c.client.clone())?;
        let poster = Arc::new(Mutex::new(Some(events.clone())));
        let sink = poster.clone();
        let exporter = Exporter::new(client, Box::new(move |e: Event| {
            let guard = sink.lock();
            let Some(port) = guard.as_ref() else { return };
            let (ev, handles) = export_event_with_handles(e);
            if port.post_owned(ev).is_err() {
                unregister_fds(&handles);
                port.cancel();
            }
        }));
        DBusExporter { exporter: Some(exporter), port: Some(events), poster }.into_managed(scope)?.pin()
    }

    /// Exports an interface declaration (`Exporter::register`'s text format) at `path`.
    #[lith(receiver)]
    pub fn register(this: Pinned<DBusExporter>, scope: &mut Scope<'_>, path: String, declaration: String) -> lith::Result<()> {
        let ex = exporter(this, scope)?;
        ex.register(&path, &declaration).map(|_| ()).map_err(|e| failure(e).into())
    }

    #[lith(receiver)]
    pub fn unregister(this: Pinned<DBusExporter>, scope: &mut Scope<'_>, path: String) -> lith::Result<()> {
        if let Some(ex) = this.get(scope)?.with(scope, |e| e.exporter.clone())? {
            ex.unregister(&path);
        }
        Ok(())
    }

    /// Pushes a property's value (the Bincode-LE of its declared type `signature`); emits `PropertiesChanged`.
    #[lith(receiver)]
    pub fn set_property(this: Pinned<DBusExporter>, scope: &mut Scope<'_>, path: String, interface: String, name: String, signature: String, body: Vec<u8>) -> lith::Result<()> {
        let ex = exporter(this, scope)?;
        property_value_fds(&signature, &body)
            .and_then(|(value, fds)| ex.set_property_with_fds(&path, &interface, &name, value, fds))
            .map_err(|e| failure(e).into())
    }

    /// Emits a declared signal (`body`: the Bincode-LE of `signature`, which must be the declared one).
    #[lith(receiver)]
    pub fn emit(this: Pinned<DBusExporter>, scope: &mut Scope<'_>, path: String, interface: String, name: String, signature: String, body: Vec<u8>) -> lith::Result<()> {
        let ex = exporter(this, scope)?;
        let sent = body_from_bincode_fds(&signature, &body, &mut fd_lookup).and_then(|(wire, fds)| {
            let values = crate::wire::decode_body(&signature, &wire, false)?;
            ex.emit(&path, &interface, &name, &values, fds)
        });
        sent.map_err(|e| failure(e).into())
    }

    /// Answers the call `id` of a `kind` 0 event: `ok` with the Bincode-LE of the declared out-arguments (`output`), or an
    /// error named `error_name` with `message`.
    #[lith(receiver)]
    pub fn complete(this: Pinned<DBusExporter>, scope: &mut Scope<'_>, id: u32, ok: bool, output: String, body: Vec<u8>, error_name: String, message: String) -> lith::Result<()> {
        let ex = exporter(this, scope)?;
        let done = if ok {
            body_from_bincode_fds(&output, &body, &mut fd_lookup).and_then(|(wire, fds)| {
                let values = crate::wire::decode_body(&output, &wire, false)?;
                ex.complete(id as u64, Ok(values), fds)
            })
        } else {
            ex.complete(id as u64, Err(crate::server::MethodError::new(&error_name, message)), Vec::new())
        };
        done.map_err(|e| failure(e).into())
    }

    /// Stops answering (the exporter before this one does again, else the connection's calls get `UnknownMethod`).
    #[lith(receiver)]
    pub fn close(this: Pinned<DBusExporter>, scope: &mut Scope<'_>) -> lith::Result<()> {
        let (ex, port, poster) = this.get(scope)?.with_mut(scope, |e| (e.exporter.take(), e.port.take(), e.poster.clone()))?;
        *poster.lock() = None;
        drop(ex);
        if let Some(port) = port {
            port.close(scope)?;
        }
        Ok(())
    }
}
