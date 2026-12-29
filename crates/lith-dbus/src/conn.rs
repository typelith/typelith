//! A D-Bus connection over a `std` unix socket: bus addresses (`unix:path=` / `unix:abstract=`, `;`-separated
//! alternatives, `%xx` escapes), SASL `EXTERNAL`, `Hello`, serial assignment, method calls that wait for their reply
//! while queueing whatever else arrives, signals, and `AddMatch` / `RemoveMatch` rules with local matching.
use crate::message::{Message, MessageType, PREFIX};
use crate::wire::Value;
use crate::{auth, Error, Result};
use crate::fd::Fd;
use lith_core::platform::fdpass;
use std::collections::VecDeque;
use std::os::fd::OwnedFd;
use std::os::unix::net::UnixStream;
use std::path::PathBuf;
use std::time::Duration;

pub const BUS_NAME: &str = "org.freedesktop.DBus";
pub const BUS_PATH: &str = "/org/freedesktop/DBus";
/// How long a bus may take over each step of the handshake (opening is synchronous).
const HANDSHAKE: Duration = Duration::from_secs(25);

/// One transport of a bus address this core can open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Address {
    Path(PathBuf),
    /// A Linux abstract-namespace socket name (without the leading NUL).
    Abstract(Vec<u8>),
}

fn unescape(v: &str) -> Result<Vec<u8>> {
    let b = v.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = b.get(i + 1..i + 3).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u8::from_str_radix(h, 16).ok());
            out.push(hex.ok_or_else(|| Error::Address(format!("a bad %-escape in \"{v}\"")))?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    Ok(out)
}

/// The unix transports of a D-Bus address string, in order (others, e.g. `tcp:`, are skipped).
pub fn parse_address(s: &str) -> Result<Vec<Address>> {
    let mut out = Vec::new();
    for part in s.split(';').filter(|p| !p.is_empty()) {
        let (transport, keys) = part.split_once(':').ok_or_else(|| Error::Address(format!("\"{part}\" has no transport")))?;
        if transport != "unix" {
            continue;
        }
        let mut addr = None;
        for kv in keys.split(',').filter(|k| !k.is_empty()) {
            let (k, v) = kv.split_once('=').ok_or_else(|| Error::Address(format!("\"{kv}\" is not key=value")))?;
            let v = unescape(v)?;
            match k {
                "path" => addr = Some(Address::Path(PathBuf::from(String::from_utf8(v).map_err(|_| Error::Address("a non-UTF-8 path".into()))?))),
                "abstract" => addr = Some(Address::Abstract(v)),
                _ => {} // guid=, and server-only keys
            }
        }
        if let Some(a) = addr {
            out.push(a);
        }
    }
    if out.is_empty() {
        return Err(Error::Address(format!("no unix:path= or unix:abstract= transport in \"{s}\"")));
    }
    Ok(out)
}

/// The session bus address: `DBUS_SESSION_BUS_ADDRESS`, else `$XDG_RUNTIME_DIR/bus`.
pub fn session_address() -> Result<String> {
    if let Ok(a) = std::env::var("DBUS_SESSION_BUS_ADDRESS") {
        return Ok(a);
    }
    match std::env::var("XDG_RUNTIME_DIR") {
        Ok(d) => Ok(format!("unix:path={d}/bus")),
        Err(_) => Err(Error::Address("neither DBUS_SESSION_BUS_ADDRESS nor XDG_RUNTIME_DIR is set".into())),
    }
}

/// The system bus address: `DBUS_SYSTEM_BUS_ADDRESS`, else the well-known socket.
pub fn system_address() -> String {
    std::env::var("DBUS_SYSTEM_BUS_ADDRESS").unwrap_or_else(|_| "unix:path=/var/run/dbus/system_bus_socket".into())
}

fn open_one(a: &Address) -> std::io::Result<UnixStream> {
    match a {
        Address::Path(p) => UnixStream::connect(p),
        #[cfg(any(target_os = "linux", target_os = "android"))]
        Address::Abstract(name) => {
            #[cfg(target_os = "linux")]
            use std::os::linux::net::SocketAddrExt;
            #[cfg(target_os = "android")]
            use std::os::android::net::SocketAddrExt;
            UnixStream::connect_addr(&std::os::unix::net::SocketAddr::from_abstract_name(name)?)
        }
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        Address::Abstract(_) => Err(std::io::Error::new(std::io::ErrorKind::Unsupported, "abstract sockets are Linux-only")),
    }
}

/// SASL EXTERNAL requires the effective identity, independent of procfs.
pub fn current_uid() -> Option<u32> { Some(nix::unistd::geteuid().as_raw()) }

/// Never read past a frame boundary. All SCM_RIGHTS received with these bytes
/// belong to this frame, including when its type is unknown or decoding fails.
#[derive(Default)]
pub struct FrameState {
    buf: Vec<u8>,
    fds: Vec<OwnedFd>,
}

impl FrameState {
    pub fn read(&mut self, stream: &UnixStream) -> Result<Message> {
        loop {
            let end = if self.buf.len() < PREFIX { PREFIX } else { Message::frame_len(&self.buf)? };
            let at = self.buf.len();
            if at == end {
                let bytes = std::mem::take(&mut self.buf);
                let fds = std::mem::take(&mut self.fds);
                if !(1..=4).contains(&bytes[1]) { continue; }
                match Message::receive(&bytes, fds)? {
                    Some(m) => return Ok(m),
                    None => continue,
                }
            }
            self.buf.resize(end.min(at + 65536), 0);
            let result = fdpass::recv(stream, &mut self.buf[at..], &mut self.fds);
            self.buf.truncate(at + result.as_ref().copied().unwrap_or(0));
            if result? == 0 { return Err(Error::Io("the connection closed".into())); }
        }
    }
}

/// Writes the encoded `m` to `stream`, its descriptors riding with the first byte.
pub fn send_bytes(stream: &UnixStream, unix_fd: bool, m: &Message, bytes: &[u8]) -> Result<()> {
    if !m.fds.is_empty() && !unix_fd {
        return Err(Error::Unsupported("the bus did not agree to unix file descriptors on this connection".into()));
    }
    let fds: Vec<_> = m.fds.iter().map(Fd::as_fd).collect();
    fdpass::send_all(stream, bytes, &fds)?;
    Ok(())
}

/// A match rule (spec "Match Rules"): `type='signal'` plus the keys given.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct MatchRule {
    pub sender: Option<String>,
    pub interface: Option<String>,
    pub member: Option<String>,
    pub path: Option<String>,
}

impl MatchRule {
    /// The rule text, values quoted (`'` itself is written `'\''`).
    pub fn text(&self) -> String {
        let q = |v: &str| format!("'{}'", v.replace('\'', "'\\''"));
        let mut s = String::from("type='signal'");
        for (k, v) in [("sender", &self.sender), ("interface", &self.interface), ("member", &self.member), ("path", &self.path)] {
            if let Some(v) = v {
                s.push_str(&format!(",{k}={}", q(v)));
            }
        }
        s
    }
    /// `m` is a signal this rule selects. A `sender` given as a well-known name is compared to the message's sender
    /// verbatim: the bus rewrites it to the unique name, so match by interface / member / path or the unique name.
    pub fn matches(&self, m: &Message) -> bool {
        let eq = |want: &Option<String>, got: &Option<String>| want.as_ref().is_none_or(|w| got.as_ref() == Some(w));
        m.kind == MessageType::Signal && eq(&self.sender, &m.sender) && eq(&self.interface, &m.interface) && eq(&self.member, &m.member) && eq(&self.path, &m.path)
    }
}

pub struct Connection {
    stream: UnixStream,
    next_serial: u32,
    inbox: VecDeque<Message>,
    state: FrameState,
    /// The server agreed to unix file descriptors (`NEGOTIATE_UNIX_FD`): messages may carry them.
    pub unix_fd: bool,
    pub guid: String,
    pub unique_name: Option<String>,
}

impl Connection {
    /// A connection that is authenticated already.
    #[cfg(test)]
    pub(crate) fn over(stream: UnixStream) -> Connection {
        Connection { stream, next_serial: 1, inbox: VecDeque::new(), state: FrameState::default(), unix_fd: true, guid: String::new(), unique_name: None }
    }

    /// Opens the first address that connects and authenticates (no `Hello` yet).
    pub fn connect(address: &str) -> Result<Connection> {
        Connection::connect_within(address, HANDSHAKE)
    }

    /// An address that cannot be connected to, refuses or does not answer within `limit` gives way to the next.
    fn connect_within(address: &str, limit: Duration) -> Result<Connection> {
        let mut last = Error::Io(String::new());
        for a in parse_address(address)? {
            let tried = open_one(&a).map_err(Error::from).and_then(|mut stream| {
                stream.set_read_timeout(Some(limit))?;
                let (guid, unix_fd) = auth::external_negotiate(&mut stream, current_uid(), true)?;
                stream.set_read_timeout(None)?;
                Ok(Connection { stream, next_serial: 1, inbox: VecDeque::new(), state: FrameState::default(), unix_fd, guid, unique_name: None })
            });
            match tried {
                Ok(c) => return Ok(c),
                Err(e) => last = Error::Io(format!("{a:?}: {e}")),
            }
        }
        Err(last)
    }

    /// Connects and says `Hello` (a bus connection is usable only after it).
    pub fn open(address: &str) -> Result<Connection> {
        let mut c = Connection::connect(address)?;
        c.set_timeout(Some(HANDSHAKE))?;
        c.hello()?;
        c.set_timeout(None)?;
        Ok(c)
    }
    pub fn session() -> Result<Connection> {
        Connection::open(&session_address()?)
    }
    pub fn system() -> Result<Connection> {
        Connection::open(&system_address())
    }

    pub fn set_timeout(&self, t: Option<Duration>) -> Result<()> {
        self.stream.set_read_timeout(t)?;
        Ok(())
    }

    /// `org.freedesktop.DBus.Hello`: the unique name the bus gave this connection.
    pub fn hello(&mut self) -> Result<String> {
        let reply = self.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "Hello"))?;
        match reply.values()?.as_slice() {
            [Value::Str(name)] => {
                self.unique_name = Some(name.clone());
                Ok(name.clone())
            }
            _ => Err(Error::Wire("Hello's reply is not one string".into())),
        }
    }

    /// Sends `m` with the next serial (never 0); returns that serial.
    pub fn send(&mut self, mut m: Message) -> Result<u32> {
        let serial = self.next_serial;
        self.next_serial = self.next_serial.checked_add(1).unwrap_or(1);
        m.serial = serial;
        let bytes = m.encode()?;
        send_bytes(&self.stream, self.unix_fd, &m, &bytes)?;
        Ok(serial)
    }

    /// The socket, the next serial and the messages queued so far (for [`crate::client::Client`], which reads on its
    /// own thread from here on).
    pub fn into_parts(self) -> (UnixStream, u32, VecDeque<Message>, FrameState, bool) {
        (self.stream, self.next_serial, self.inbox, self.state, self.unix_fd)
    }

    /// The next message that is not a reply someone is waiting for (queued ones first).
    pub fn next_message(&mut self) -> Result<Message> {
        self.next_matching(|_| true)
    }

    fn next_matching(&mut self, matches: impl Fn(&Message) -> bool) -> Result<Message> {
        if let Some(i) = self.inbox.iter().position(&matches) { return Ok(self.inbox.remove(i).unwrap()); }
        loop {
            let m = self.state.read(&self.stream)?;
            if matches(&m) { return Ok(m); }
            self.inbox.push_back(m);
        }
    }

    /// The next signal the rule selects; other messages stay queued.
    pub fn next_signal(&mut self, rule: &MatchRule) -> Result<Message> {
        self.next_matching(|m| rule.matches(m))
    }

    /// Waits for the reply to a serial; an error reply is Error::Remote.
    pub fn reply_to(&mut self, serial: u32) -> Result<Message> {
        let m = self.next_matching(|m| matches!(m.kind, MessageType::MethodReturn | MessageType::Error) && m.reply_serial == Some(serial))?;
        if m.kind == MessageType::Error {
            return Err(Error::Remote { name: m.error_name.clone().unwrap_or_default(), message: m.first_string().unwrap_or_default() });
        }
        Ok(m)
    }

    /// Sends a method call and waits for its reply.
    pub fn call(&mut self, m: Message) -> Result<Message> {
        let serial = self.send(m)?;
        self.reply_to(serial)
    }

    fn bus_call(&mut self, member: &str, args: &[Value]) -> Result<Message> {
        self.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), member).with_values(args)?)
    }
    pub fn add_match(&mut self, rule: &MatchRule) -> Result<()> {
        self.bus_call("AddMatch", &[Value::Str(rule.text())]).map(|_| ())
    }
    pub fn remove_match(&mut self, rule: &MatchRule) -> Result<()> {
        self.bus_call("RemoveMatch", &[Value::Str(rule.text())]).map(|_| ())
    }
    /// `RequestName` with `flags`; the bus's answer (1 = primary owner, 2 = in queue, 3 = exists, 4 = already owner).
    pub fn request_name(&mut self, name: &str, flags: u32) -> Result<u32> {
        match self.bus_call("RequestName", &[Value::str(name), Value::U32(flags)])?.values()?.as_slice() {
            [Value::U32(n)] => Ok(*n),
            _ => Err(Error::Wire("RequestName's reply is not one u32".into())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_body_that_does_not_fit_its_signature_loses_its_message_only() {
        let (mut peer, ours) = UnixStream::pair().unwrap();
        let frame = |m: Message, bad: bool| {
            let mut bytes = m.encode().unwrap();
            if bad {
                // the signature `u` read as `h`: an fd index, and no fds came
                // the last: REPLY_SERIAL is typed `u` too
                let at = bytes.windows(3).rposition(|w| w == [1, b'u', 0]).unwrap();
                bytes[at + 1] = b'h';
            }
            bytes
        };
        let body = crate::wire::encode_body(&[Value::U32(5)]).unwrap();
        let signal = Message { kind: MessageType::Signal, serial: 1, path: Some("/x".into()), interface: Some("a.b".into()), member: Some("S".into()), signature: "u".into(), body: body.clone(), ..Message::default() };
        let reply = Message { kind: MessageType::MethodReturn, serial: 2, reply_serial: Some(7), signature: "u".into(), body, ..Message::default() };
        for bytes in [frame(signal.clone(), true), frame(reply, true), frame(signal, false)] {
            std::io::Write::write_all(&mut peer, &bytes).unwrap();
        }
        let mut frames = FrameState { buf: Vec::new(), fds: Vec::new() };
        let failed = frames.read(&ours).unwrap();
        assert_eq!((failed.kind, failed.reply_serial), (MessageType::Error, Some(7)));
        assert_eq!(frames.read(&ours).unwrap().kind, MessageType::Signal);
    }

    #[test]
    fn external_identity_is_available() {
        assert!(current_uid().is_some());
    }

    #[test]
    fn addresses() {
        assert_eq!(parse_address("unix:path=/run/user/1000/bus").unwrap(), vec![Address::Path("/run/user/1000/bus".into())]);
        assert_eq!(
            parse_address("tcp:host=x,port=1;unix:abstract=/tmp/dbus-ab%2cc,guid=0123;unix:path=/a%20b").unwrap(),
            vec![Address::Abstract(b"/tmp/dbus-ab,c".to_vec()), Address::Path("/a b".into())]
        );
        assert!(parse_address("tcp:host=x").is_err());
        assert!(parse_address("unix:path=%zz").is_err());
        assert!(parse_address("nocolon").is_err());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_server_that_says_nothing_or_refuses_gives_way_to_the_next_address() {
        use std::io::{Read, Write};
        use std::os::linux::net::SocketAddrExt;
        use std::os::unix::net::{SocketAddr, UnixListener};
        let name = |n: &str| format!("lith-dbus-handshake-{}-{n}", std::process::id());
        let listen = |n: &str| UnixListener::bind_addr(&SocketAddr::from_abstract_name(name(n)).unwrap()).unwrap();
        let answer = |listener: UnixListener, lines: &'static str| {
            std::thread::spawn(move || {
                let (mut s, _) = listener.accept().unwrap();
                let _ = s.read(&mut [0; 64]).unwrap();
                s.write_all(lines.as_bytes()).unwrap();
                s
            })
        };
        let _silent = listen("silent");
        answer(listen("refuses"), "REJECTED EXTERNAL\r\n");
        let good = answer(listen("good"), "OK 0123456789abcdef0123456789abcdef\r\nAGREE_UNIX_FD\r\n");
        let address = ["silent", "refuses", "good"].map(|n| format!("unix:abstract={}", name(n))).join(";");
        let c = Connection::connect_within(&address, Duration::from_millis(100)).unwrap();
        assert!(c.unix_fd);
        drop(good.join().unwrap());
    }

    #[test]
    fn match_rules() {
        let r = MatchRule { interface: Some("org.freedesktop.portal.Request".into()), member: Some("Response".into()), path: Some("/a/b".into()), sender: None };
        assert_eq!(r.text(), "type='signal',interface='org.freedesktop.portal.Request',member='Response',path='/a/b'");
        assert_eq!(MatchRule { member: Some("it's".into()), ..Default::default() }.text(), "type='signal',member='it'\\''s'");
        let mut m = Message::signal("/a/b", "org.freedesktop.portal.Request", "Response");
        assert!(r.matches(&m));
        m.path = Some("/a/c".into());
        assert!(!r.matches(&m));
        let (a, b) = UnixStream::pair().unwrap();
        let (reader, writer) = UnixStream::pair().unwrap();
        m.serial = 1;
        let unknown = m.clone().with_fds(vec![Fd::new(writer.into())]);
        let mut bytes = unknown.encode().unwrap();
        bytes[1] = 99;
        send_bytes(&a, true, &unknown, &bytes).unwrap();
        drop(unknown);
        send_bytes(&a, true, &m, &m.encode().unwrap()).unwrap();
        let mut state = FrameState::default();
        assert_eq!(state.read(&b).unwrap(), m);
        reader.set_nonblocking(true).unwrap();
        assert_eq!(std::io::Read::read(&mut &reader, &mut [0]).ok(), Some(0), "unknown frame retained its fd");
    }
}
