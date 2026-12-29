//! D-Bus messages (spec "Message Format"): the 12-byte fixed header (endianness, type, flags, version 1, body length,
//! serial), the header fields `a(yv)`, padding to 8 and the body. A message is written little-endian; one of either byte
//! order is read and keeps its body bytes as they came (with `big_endian`), so a body can be converted without a copy
//! through `Value`s ([`crate::bincode`]). Required fields per type are checked both ways, names are validated, unknown
//! header fields are skipped (as the spec requires) and a message is at most 128 MiB.
use crate::sig;
use crate::wire::{self, valid_bus_name, valid_interface, valid_member, valid_path, Decoder, Encoder, Value};
use crate::{Error, Result};

pub const MAX_MESSAGE: usize = 1 << 27;
/// The fixed header plus the header-field array's length: what [`Message::frame_len`] needs.
pub const PREFIX: usize = 16;

pub const NO_REPLY_EXPECTED: u8 = 0x1;
pub const NO_AUTO_START: u8 = 0x2;
pub const ALLOW_INTERACTIVE_AUTHORIZATION: u8 = 0x4;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum MessageType {
    #[default]
    MethodCall = 1,
    MethodReturn = 2,
    Error = 3,
    Signal = 4,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Message {
    pub kind: MessageType,
    pub flags: u8,
    /// Assigned by the connection when sent (0 until then).
    pub serial: u32,
    pub path: Option<String>,
    pub interface: Option<String>,
    pub member: Option<String>,
    pub error_name: Option<String>,
    pub reply_serial: Option<u32>,
    pub destination: Option<String>,
    pub sender: Option<String>,
    /// The body signature ("" when there is no body).
    pub signature: String,
    pub unix_fds: Option<u32>,
    /// The descriptors travelling with the message (`h` body values index this list; `UNIX_FDS` is its length).
    #[cfg(unix)]
    pub fds: Vec<crate::fd::Fd>,
    pub body: Vec<u8>,
    /// The byte order of `body` (always little-endian for a message built here).
    pub big_endian: bool,
}

impl Message {
    pub fn method_call(destination: Option<&str>, path: &str, interface: Option<&str>, member: &str) -> Self {
        Self { kind: MessageType::MethodCall, destination: destination.map(str::to_owned), path: Some(path.to_owned()),
            interface: interface.map(str::to_owned), member: Some(member.to_owned()), ..Self::default() }
    }

    pub fn signal(path: &str, interface: &str, member: &str) -> Self {
        Self { kind: MessageType::Signal, path: Some(path.into()), interface: Some(interface.into()), member: Some(member.into()), ..Self::default() }
    }

    /// The reply to the sender of the call.
    pub fn method_return(call: &Message) -> Self {
        Self { kind: MessageType::MethodReturn, reply_serial: Some(call.serial), destination: call.sender.clone(), ..Self::default() }
    }

    /// An error reply with the conventional single string argument. D-Bus strings hold no NUL; one is written as `\0`.
    pub fn error(call: &Message, name: &str, text: &str) -> Self {
        Self { kind: MessageType::Error, error_name: Some(name.into()), ..Self::method_return(call) }
            .with_values(&[Value::str(&text.replace('\0', "\\0"))]).expect("a string body always marshals")
    }

    /// Sets the body to `values` (the signature follows from their types).
    pub fn with_values(mut self, values: &[Value]) -> Result<Self> {
        self.signature = sig::print(&values.iter().map(Value::sig).collect::<Vec<_>>());
        sig::parse(&self.signature)?;
        self.body = wire::encode_body(values)?;
        self.big_endian = false;
        Ok(self)
    }

    /// Attaches the descriptors the body's `h` values index (sets `UNIX_FDS`).
    #[cfg(unix)]
    pub fn with_fds(mut self, fds: Vec<crate::fd::Fd>) -> Self {
        self.unix_fds = if fds.is_empty() { None } else { Some(fds.len() as u32) };
        self.fds = fds;
        self
    }

    /// Sets an already marshalled little-endian body of `signature`.
    pub fn with_body(mut self, signature: &str, body: Vec<u8>) -> Result<Self> {
        sig::parse(signature)?;
        self.signature = signature.to_owned();
        self.body = body;
        self.big_endian = false;
        Ok(self)
    }

    /// The body unmarshalled by its signature.
    pub fn values(&self) -> Result<Vec<Value>> {
        wire::decode_attached(&self.signature, &self.body, self.big_endian, Some(self.unix_fds.unwrap_or(0)), false)
    }

    /// The body matches the signature (without building its large numeric arrays).
    fn check_body(&self) -> Result<()> {
        wire::decode_attached(&self.signature, &self.body, self.big_endian, Some(self.unix_fds.unwrap_or(0)), true).map(drop)
    }

    /// The first body argument when it is a string (an error message's text).
    pub fn first_string(&self) -> Option<String> {
        match self.values().ok()?.into_iter().next()? {
            Value::Str(s) => Some(s),
            _ => None,
        }
    }

    fn check(&self) -> Result<()> {
        let bad = |m: String| Err(Error::Invalid(m));
        let missing = |f: &str| Error::Invalid(format!("a {:?} without {f}", self.kind));
        match self.kind {
            MessageType::MethodCall | MessageType::Signal => {
                self.path.as_ref().ok_or_else(|| missing("PATH"))?;
                self.member.as_ref().ok_or_else(|| missing("MEMBER"))?;
                if self.kind == MessageType::Signal { self.interface.as_ref().ok_or_else(|| missing("INTERFACE"))?; }
            }
            MessageType::Error | MessageType::MethodReturn => {
                self.reply_serial.ok_or_else(|| missing("REPLY_SERIAL"))?;
                if self.kind == MessageType::Error { self.error_name.as_ref().ok_or_else(|| missing("ERROR_NAME"))?; }
            }
        }
        for (field, value, valid) in [
            ("PATH", &self.path, valid_path as fn(&str) -> bool),
            ("INTERFACE", &self.interface, valid_interface), ("ERROR_NAME", &self.error_name, valid_interface),
            ("MEMBER", &self.member, valid_member), ("DESTINATION", &self.destination, valid_bus_name), ("SENDER", &self.sender, valid_bus_name),
        ] {
            if let Some(v) = value.as_deref().filter(|v| !valid(v)) { return bad(format!("invalid {field} {v:?}")); }
        }
        if self.reply_serial == Some(0) {
            return bad("REPLY_SERIAL 0".into());
        }
        Ok(())
    }

    /// The wire bytes (little-endian). `serial` must be set (non-zero) and the body little-endian.
    pub fn encode(&self) -> Result<Vec<u8>> {
        self.check()?;
        if self.serial == 0 {
            return Err(Error::Invalid("serial 0".into()));
        }
        if self.big_endian {
            return Err(Error::Invalid("re-encoding a big-endian body (convert it first)".into()));
        }
        let body_len = u32::try_from(self.body.len()).map_err(|_| Error::Invalid("a body over 4 GiB".into()))?;
        if self.signature.contains(['h', 'v']) { self.check_body()?; }
        let fields = [
            self.path.clone().map(Value::Path), self.interface.clone().map(Value::Str),
            self.member.clone().map(Value::Str), self.error_name.clone().map(Value::Str),
            self.reply_serial.map(Value::U32), self.destination.clone().map(Value::Str),
            self.sender.clone().map(Value::Str), (!self.signature.is_empty()).then(|| Value::Signature(self.signature.clone())),
            self.unix_fds.map(Value::U32),
        ];
        let mut e = Encoder::new();
        e.u8(b'l');
        e.u8(self.kind as u8);
        e.u8(self.flags);
        e.u8(1);
        e.u32(body_len);
        e.u32(self.serial);
        let entry = sig::Sig::Struct(vec![sig::Sig::Byte, sig::Sig::Variant]);
        e.array(&entry, |e| {
            for (i, field) in fields.into_iter().enumerate() {
                let Some(v) = field else { continue };
                e.align(8);
                e.u8((i + 1) as u8);
                e.value(&Value::variant(v))?;
            }
            Ok(())
        })?;
        e.align(8);
        e.buf.extend_from_slice(&self.body);
        if e.buf.len() > MAX_MESSAGE {
            return Err(Error::Invalid("a message over 128 MiB".into()));
        }
        Ok(e.buf)
    }

    /// The total length of the message whose first [`PREFIX`] bytes are `prefix`.
    pub fn frame_len(prefix: &[u8]) -> Result<usize> {
        if prefix.len() < PREFIX {
            return Err(Error::Wire("a message prefix is 16 bytes".into()));
        }
        let big = match prefix[0] {
            b'l' => false,
            b'B' => true,
            c => return Err(Error::Wire(format!("endianness byte {c:#04x}"))),
        };
        let u = |at: usize| {
            let b: [u8; 4] = prefix[at..at + 4].try_into().unwrap();
            (if big { u32::from_be_bytes(b) } else { u32::from_le_bytes(b) }) as usize
        };
        let (body, fields) = (u(4), u(12));
        if body > MAX_MESSAGE || fields > MAX_MESSAGE {
            return Err(Error::Wire("a message over 128 MiB".into()));
        }
        let total = (PREFIX + fields).div_ceil(8) * 8 + body;
        if total > MAX_MESSAGE {
            return Err(Error::Wire("a message over 128 MiB".into()));
        }
        Ok(total)
    }

    /// Parses one complete message (exactly `buf`).
    pub fn decode(buf: &[u8]) -> Result<Message> {
        let m = Message::decode_header(buf)?;
        // the body must match its signature
        m.check_body()?;
        Ok(m)
    }

    /// `decode` without the look at the body.
    fn decode_header(buf: &[u8]) -> Result<Message> {
        if Message::frame_len(buf)? != buf.len() {
            return Err(Error::Wire("the buffer is not exactly one message".into()));
        }
        let big = buf[0] == b'B';
        let mut d = Decoder::new(buf, big);
        d.u8()?;
        let kind = match d.u8()? {
            1 => MessageType::MethodCall,
            2 => MessageType::MethodReturn,
            3 => MessageType::Error,
            4 => MessageType::Signal,
            t => return Err(Error::Wire(format!("unknown message type {t}"))),
        };
        let mut m = Message { kind, ..Message::default() };
        m.flags = d.u8()?;
        let version = d.u8()?;
        if version != 1 {
            return Err(Error::Wire(format!("protocol version {version}")));
        }
        let body_len = d.u32()? as usize;
        m.serial = d.u32()?;
        if m.serial == 0 {
            return Err(Error::Wire("serial 0".into()));
        }
        let entry = sig::Sig::Struct(vec![sig::Sig::Byte, sig::Sig::Variant]);
        d.array(&entry, |d| {
            d.align(8)?;
            let code = d.u8()?;
            let Value::Variant(v) = d.value(&sig::Sig::Variant)? else { unreachable!() };
            let v = *v;
            let wrong = || Error::Wire(format!("header field {code} has the wrong type"));
            match (code, v) {
                (1, Value::Path(s)) => m.path = Some(s),
                (2, Value::Str(s)) => m.interface = Some(s),
                (3, Value::Str(s)) => m.member = Some(s),
                (4, Value::Str(s)) => m.error_name = Some(s),
                (5, Value::U32(n)) => m.reply_serial = Some(n),
                (6, Value::Str(s)) => m.destination = Some(s),
                (7, Value::Str(s)) => m.sender = Some(s),
                (8, Value::Signature(s)) => m.signature = s,
                (9, Value::U32(n)) => m.unix_fds = Some(n),
                (1..=9, _) => return Err(wrong()),
                _ => {} // unknown fields are ignored (spec)
            }
            Ok(())
        })?;
        d.align(8)?;
        m.body = buf[d.at..].to_vec();
        if m.body.len() != body_len {
            return Err(Error::Wire("the body length does not match".into()));
        }
        m.big_endian = big;
        m.check().map_err(|e| Error::Wire(e.to_string()))?;
        Ok(m)
    }

    /// One received frame. A body that does not match its signature (dbus-daemon forwards an `h` beyond the descriptors
    /// sent) loses that message, not the connection: a reply becomes an error for its call, anything else is None.
    #[cfg(unix)]
    pub(crate) fn receive(buf: &[u8], fds: Vec<std::os::fd::OwnedFd>) -> Result<Option<Message>> {
        let mut m = Message::decode_header(buf)?;
        if let Err(bad) = m.check_body() {
            if m.reply_serial.is_none() { return Ok(None); }
            m.kind = MessageType::Error;
            m.error_name = Some("org.freedesktop.DBus.Error.InconsistentMessage".into());
            m.signature = "s".into();
            m.body = wire::encode_body(&[Value::Str(bad.to_string())])?;
            m.big_endian = false;
        }
        m.attach(fds).map(Some)
    }

    /// Takes ownership only when the header accounts for every received descriptor.
    #[cfg(unix)]
    fn attach(mut self, fds: Vec<std::os::fd::OwnedFd>) -> Result<Message> {
        let n = self.unix_fds.unwrap_or(0) as usize;
        if fds.len() != n { return Err(Error::Wire(format!("the message announces {n} fds, {} arrived", fds.len()))); }
        self.fds = fds.into_iter().map(crate::fd::Fd::new).collect();
        Ok(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `Hello` as dbus-daemon expects it from a new connection, worked out by hand.
    fn hello_bytes() -> Vec<u8> {
        let mut b: Vec<u8> = vec![b'l', 1, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0];
        let mut fields: Vec<u8> = Vec::new();
        // (1, <o "/org/freedesktop/DBus">) at offset 16
        fields.extend_from_slice(&[1, 1, b'o', 0]);
        fields.extend_from_slice(&21u32.to_le_bytes());
        fields.extend_from_slice(b"/org/freedesktop/DBus\0");
        // offset 16 + 30 = 46 → pad to 48: (2, <s "org.freedesktop.DBus">)
        fields.extend_from_slice(&[0, 0]);
        fields.extend_from_slice(&[2, 1, b's', 0]);
        fields.extend_from_slice(&20u32.to_le_bytes());
        fields.extend_from_slice(b"org.freedesktop.DBus\0");
        // 48 + 29 = 77 → pad to 80: (3, <s "Hello">)
        fields.extend_from_slice(&[0, 0, 0]);
        fields.extend_from_slice(&[3, 1, b's', 0]);
        fields.extend_from_slice(&5u32.to_le_bytes());
        fields.extend_from_slice(b"Hello\0");
        // 80 + 14 = 94 → pad to 96: (6, <s "org.freedesktop.DBus">)
        fields.extend_from_slice(&[0, 0]);
        fields.extend_from_slice(&[6, 1, b's', 0]);
        fields.extend_from_slice(&20u32.to_le_bytes());
        fields.extend_from_slice(b"org.freedesktop.DBus\0");
        // ends at 96 + 29 = 125
        b.extend_from_slice(&(fields.len() as u32).to_le_bytes());
        b.extend_from_slice(&fields);
        b.extend_from_slice(&[0, 0, 0]); // pad 125 → 128, no body
        b
    }

    #[test]
    fn hello_hand_checked() {
        let mut m = Message::method_call(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "Hello");
        m.serial = 1;
        let bytes = m.encode().unwrap();
        assert_eq!(bytes, hello_bytes());
        assert_eq!(Message::frame_len(&bytes[..16]).unwrap(), 128);
        assert_eq!(Message::decode(&bytes).unwrap(), m);
    }

    #[test]
    fn a_big_endian_reply_reads() {
        // method return, serial 7, REPLY_SERIAL 1, SIGNATURE "s", body "x"
        let mut b: Vec<u8> = vec![b'B', 2, 1, 1, 0, 0, 0, 6, 0, 0, 0, 7];
        let f: Vec<u8> = vec![5, 1, b'u', 0, 0, 0, 0, 1, 8, 1, b'g', 0, 1, b's', 0];
        b.extend_from_slice(&(f.len() as u32).to_be_bytes());
        b.extend_from_slice(&f); // 16 + 15 = 31 → pad to 32
        b.push(0);
        b.extend_from_slice(&[0, 0, 0, 1, b'x', 0]);
        let m = Message::decode(&b).unwrap();
        assert_eq!((m.kind, m.flags, m.serial, m.reply_serial, m.signature.as_str()), (MessageType::MethodReturn, NO_REPLY_EXPECTED, 7, Some(1), "s"));
        assert!(m.big_endian);
        assert_eq!(m.values().unwrap(), vec![Value::str("x")]);
    }

    #[test]
    fn unknown_fields_are_ignored_and_required_ones_checked() {
        let mut m = Message::signal("/a", "a.b", "C").with_values(&[Value::U32(1)]).unwrap();
        m.serial = 3;
        let mut bytes = m.encode().unwrap();
        assert_eq!(Message::decode(&bytes).unwrap(), m);
        // rewrite the first field code (PATH) to an unknown one: then PATH is missing → refused
        bytes[16] = 200;
        assert!(Message::decode(&bytes).is_err());
        let mut no_member = Message::method_call(None, "/", None, "X");
        no_member.member = None;
        no_member.serial = 1;
        assert!(no_member.encode().is_err());
        let mut bad_path = Message::method_call(None, "nope", None, "X");
        bad_path.serial = 1;
        assert!(bad_path.encode().is_err());
        let mut m2 = Message::method_call(Some("org.x.Y"), "/", None, "X");
        assert!(m2.encode().is_err(), "serial 0");
        m2.serial = 9;
        let mut e = m2.encode().unwrap();
        e[3] = 2;
        assert!(Message::decode(&e).is_err(), "protocol version 2");
    }

    #[test]
    fn an_error_text_may_hold_a_nul() {
        let mut call = Message::method_call(None, "/", None, "Ping");
        call.serial = 7;
        let mut reply = Message::error(&call, "org.example.Error", "bad\0name");
        reply.serial = 8;
        let read = Message::decode(&reply.encode().unwrap()).unwrap();
        assert_eq!(read.values().unwrap(), [Value::str("bad\\0name")]);
    }

    #[test]
    fn an_unknown_header_field_is_skipped() {
        let mut m = Message::method_call(None, "/", None, "Ping");
        m.serial = 2;
        let bytes = m.encode().unwrap();
        // append a field (77, <u 5>) to the field array by hand
        let flen = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
        let mut fields = bytes[16..16 + flen].to_vec();
        while !(16 + fields.len()).is_multiple_of(8) {
            fields.push(0);
        }
        fields.extend_from_slice(&[77, 1, b'u', 0, 5, 0, 0, 0]);
        let mut b = bytes[..12].to_vec();
        b.extend_from_slice(&(fields.len() as u32).to_le_bytes());
        b.extend_from_slice(&fields);
        while !b.len().is_multiple_of(8) {
            b.push(0);
        }
        assert_eq!(Message::decode(&b).unwrap(), m);
    }
}
