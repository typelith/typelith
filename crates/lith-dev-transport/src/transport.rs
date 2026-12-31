//! Authenticated records. The caller supplies a connected LITH_DEV_ENDPOINT stream and
//! the 32 raw LITH_DEV_KEY bytes. No environment or hot/inspect dispatch here.
#![forbid(unsafe_code)]

use lith_core::dev_link;
use lith_crypto::{
    algorithms::{sha256, timing_safe_equal},
    fill_random,
};
use std::{
    io::{self, ErrorKind, Read, Write},
    net::{Shutdown, SocketAddr, TcpStream},
    time::Duration,
};

type Key = [u8; 32];
pub use lith_core::dev_link::MAX_BODY;
const TAG: usize = 32;
const DOMAIN: &[u8] = b"lith-dev-v1";

/// A parsed target always has a PSK, including on loopback. Never log it.
pub struct Endpoint {
    address: SocketAddr,
    key: Key,
}

impl Endpoint {
    pub fn parse(endpoint: &str, key: &str) -> io::Result<Self> {
        let address: SocketAddr = endpoint
            .strip_prefix("tcp://")
            .filter(|s| !s.contains('%'))
            .ok_or_else(invalid)?
            .parse()
            .map_err(|_| invalid())?;
        if address.port() == 0 || address.ip().is_unspecified() || key.len() != 64 {
            return Err(invalid());
        }
        let mut raw = [0; 32];
        for (out, pair) in raw.iter_mut().zip(key.as_bytes().as_chunks::<2>().0) {
            let digit = |b: u8| (b as char).to_digit(16).ok_or_else(invalid);
            *out = (digit(pair[0])? * 16 + digit(pair[1])?) as u8;
        }
        Ok(Self { address, key: raw })
    }

    /// The driver runs on this machine. A device reaches a remote one over loopback as well (`adb reverse`, the iOS simulator).
    pub fn is_local(&self) -> bool {
        self.address.ip().is_loopback() && !cfg!(any(target_os = "android", target_os = "ios"))
    }

    pub fn connect(&self) -> io::Result<Transport> {
        let socket = TcpStream::connect_timeout(&self.address, Duration::from_secs(5))?;
        Transport::handshake(socket, Side::Client, &self.key)
    }
}

pub enum Side {
    Client,
    Server,
}

fn invalid() -> io::Error {
    ErrorKind::InvalidData.into()
}

fn proof(key: &Key, stage: u8, transcript: &[u8]) -> Vec<u8> {
    sha256().hmac(key, &[DOMAIN, &[stage], transcript].concat())
}

fn verify(socket: &mut TcpStream, expected: &[u8]) -> io::Result<()> {
    let mut mac = [0; TAG];
    socket.read_exact(&mut mac)?;
    if timing_safe_equal(expected, &mac) {
        Ok(())
    } else {
        Err(invalid())
    }
}

struct Direction {
    key: Key,
    sequence: u64,
}

impl Direction {
    // The sequence is authenticated but never appears on the wire.
    fn tag(&mut self, header: &[u8; 4], body: &[u8]) -> io::Result<Vec<u8>> {
        self.tag_parts(header, &[body])
    }

    fn tag_parts(&mut self, header: &[u8; 4], parts: &[&[u8]]) -> io::Result<Vec<u8>> {
        let seq = self.sequence.to_be_bytes();
        self.sequence = self.sequence.checked_add(1).ok_or_else(invalid)?;
        let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, &self.key);
        let mut mac = ring::hmac::Context::with_key(&key);
        mac.update(&seq);
        mac.update(header);
        for bytes in parts {
            mac.update(bytes);
        }
        Ok(mac.sign().as_ref().to_vec())
    }

    fn frame(&mut self, body: &[u8]) -> io::Result<Vec<u8>> {
        if body.len() > MAX_BODY {
            return Err(invalid());
        }
        let header = (body.len() as u32).to_be_bytes();
        let tag = self.tag(&header, body)?;
        Ok([header.as_slice(), body, &tag].concat())
    }

    fn read(&mut self, socket: &mut TcpStream) -> io::Result<Vec<u8>> {
        let mut header = [0; 4];
        socket.read_exact(&mut header)?;
        let size = u32::from_be_bytes(header) as usize;
        if size > MAX_BODY {
            return Err(invalid());
        }
        let mut body = vec![0; size];
        socket.read_exact(&mut body)?;
        verify(socket, &self.tag(&header, &body)?)?;
        Ok(body)
    }
}

/// One ordered CBOR stream. Any I/O or authentication failure is terminal,
/// including partial writes. Only an authenticated empty record means close.
pub struct Transport {
    socket: TcpStream,
    tx: Direction,
    rx: Option<Direction>,
    closed: bool,
}

struct Stopper(TcpStream);

impl dev_link::Stopper for Stopper {
    fn stop(&self) {
        let _ = self.0.shutdown(Shutdown::Both);
    }
}

/// Unique receive direction. No key or nonce state is duplicated.
pub struct Reader {
    socket: TcpStream,
    rx: Option<Direction>,
}

impl Reader {
    pub fn receive(&mut self) -> io::Result<Option<Vec<u8>>> {
        match self.rx.as_mut().ok_or(ErrorKind::NotConnected)?.read(&mut self.socket) {
            Ok(data) if !data.is_empty() => Ok(Some(data)),
            other => {
                self.rx = None;
                let _ = self.socket.shutdown(Shutdown::Both);
                other.map(|_| None)
            }
        }
    }
}

impl dev_link::Sender for Transport {
    fn send(&mut self, body: &[u8]) -> io::Result<()> { self.send(body) }
    fn stopper(&self) -> io::Result<Box<dyn dev_link::Stopper>> { Ok(Box::new(Stopper(self.socket.try_clone()?))) }
    fn close(self: Box<Self>) -> io::Result<()> { (*self).close() }
}
impl dev_link::Receiver for Reader {
    fn receive(&mut self) -> io::Result<Option<Vec<u8>>> { self.receive() }
}

impl Transport {
    pub fn split(mut self) -> io::Result<dev_link::Link> {
        let reader = self.take_reader()?;
        Ok((Box::new(self), Box::new(reader)))
    }

    pub fn handshake(mut socket: TcpStream, side: Side, key: &Key) -> io::Result<Self> {
        socket.set_nodelay(true)?;
        let read = socket.read_timeout()?;
        let write = socket.write_timeout()?;
        let timeout = Duration::from_secs(5);
        socket.set_read_timeout(Some(read.unwrap_or(timeout).min(timeout)))?;
        socket.set_write_timeout(Some(write.unwrap_or(timeout).min(timeout)))?;
        let mut challenges = [0; 64];
        let client = matches!(side, Side::Client);
        let local = if client {
            &mut challenges[..32]
        } else {
            &mut challenges[32..]
        };
        if !fill_random(local) {
            return Err(io::Error::other("challenge RNG"));
        }
        if client {
            socket.write_all(&challenges[..32])?;
            socket.write_all(&proof(key, 1, &challenges[..32]))?;
            socket.read_exact(&mut challenges[32..])?;
            verify(&mut socket, &proof(key, 2, &challenges))?;
            socket.write_all(&proof(key, 3, &challenges))?;
        } else {
            socket.read_exact(&mut challenges[..32])?;
            verify(&mut socket, &proof(key, 1, &challenges[..32]))?;
            socket.write_all(&challenges[32..])?;
            socket.write_all(&proof(key, 2, &challenges))?;
            verify(&mut socket, &proof(key, 3, &challenges))?;
        }
        socket.set_read_timeout(read)?;
        socket.set_write_timeout(write)?;
        let keys = sha256()
            .hkdf(key, &challenges, DOMAIN, 64)
            .map_err(|_| invalid())?;
        let ([client_key, server_key], []) = keys.as_chunks::<32>() else {
            return Err(invalid());
        };
        let c2s = Direction {
            key: *client_key,
            sequence: 0,
        };
        let s2c = Direction {
            key: *server_key,
            sequence: 0,
        };
        let (tx, rx) = if client { (c2s, s2c) } else { (s2c, c2s) };
        Ok(Self {
            socket,
            tx,
            rx: Some(rx),
            closed: false,
        })
    }

    pub fn take_reader(&mut self) -> io::Result<Reader> {
        Ok(Reader {
            socket: self.socket.try_clone()?,
            rx: Some(self.rx.take().ok_or_else(invalid)?),
        })
    }

    fn stop(&mut self) {
        self.closed = true;
        let _ = self.socket.shutdown(Shutdown::Both);
    }

    fn write(&mut self, body: &[u8]) -> io::Result<()> {
        if self.closed {
            return Err(ErrorKind::NotConnected.into());
        }
        let result = self
            .tx
            .frame(body)
            .and_then(|frame| self.socket.write_all(&frame));
        if result.is_err() {
            self.stop();
        }
        result
    }

    pub fn send(&mut self, body: &[u8]) -> io::Result<()> {
        if body.is_empty() {
            return Err(ErrorKind::InvalidInput.into());
        }
        self.write(body)
    }

    pub fn receive(&mut self) -> io::Result<Option<Vec<u8>>> {
        if self.closed {
            return Err(ErrorKind::NotConnected.into());
        }
        match self.rx.as_mut().ok_or_else(invalid)?.read(&mut self.socket) {
            Ok(data) if !data.is_empty() => Ok(Some(data)),
            other => {
                self.stop();
                other.map(|_| None)
            }
        }
    }

    /// Match the exact deterministic CBOR surrounding a known-length bstr.
    /// The caller must discard the unpublished destination on any error.
    pub fn receive_into(&mut self, prefix: &[u8], dst: &mut [u8], suffix: &[u8]) -> io::Result<()> {
        if self.closed {
            return Err(ErrorKind::NotConnected.into());
        }
        let result = (|| {
            let rx = self.rx.as_mut().ok_or_else(invalid)?;
            let size = prefix.len().checked_add(dst.len()).and_then(|n| n.checked_add(suffix.len()))
                .filter(|n| (1..=MAX_BODY).contains(n)).ok_or_else(invalid)?;
            let header = (size as u32).to_be_bytes();
            fn expect(socket: &mut TcpStream, bytes: &[u8]) -> io::Result<()> {
                let mut scratch = [0; 128];
                for part in bytes.chunks(scratch.len()) {
                    socket.read_exact(&mut scratch[..part.len()])?;
                    if &scratch[..part.len()] != part { return Err(invalid()); }
                }
                Ok(())
            }
            expect(&mut self.socket, &header)?;
            expect(&mut self.socket, prefix)?;
            self.socket.read_exact(dst)?;
            expect(&mut self.socket, suffix)?;
            let tag = rx.tag_parts(&header, &[prefix, dst, suffix])?;
            verify(&mut self.socket, &tag)
        })();
        if result.is_err() { self.stop(); }
        result
    }

    pub fn close(mut self) -> io::Result<()> {
        self.write(&[])?;
        self.stop();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn dev_endpoint_requires_a_full_key_even_on_loopback() {
        let key = "aF".repeat(32);
        for addr in ["tcp://192.0.2.1:9000", "tcp://[::1]:1"] {
            assert_eq!(Endpoint::parse(addr, &key).unwrap().key, [0xaf; 32]);
            for bad in ["", &key[..63], &"zz".repeat(32), &format!("{key} ")] {
                assert!(Endpoint::parse(addr, bad).is_err());
            }
        }
        for addr in [
            "localhost:1",
            "tcp://host:1",
            "tcp://[::]:1",
            "tcp://127.0.0.1:0",
            "tcp://127.0.0.1:4/",
        ] {
            assert!(Endpoint::parse(addr, &key).is_err());
        }
    }

    #[test]
    fn parsed_endpoint_authenticates_before_returning() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = format!("tcp://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            Transport::handshake(listener.accept().unwrap().0, Side::Server, &[7; 32])
        });
        assert!(Endpoint::parse(&addr, &"08".repeat(32))
            .unwrap()
            .connect()
            .is_err());
        assert!(server.join().unwrap().is_err());
    }

    fn pair(key: Key) -> (io::Result<Transport>, io::Result<Transport>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let server = listener.accept().unwrap().0;
        let peer = std::thread::spawn(move || Transport::handshake(server, Side::Server, &[7; 32]));
        (
            Transport::handshake(client, Side::Client, &key),
            peer.join().unwrap(),
        )
    }

    fn connected() -> (Transport, Transport) {
        let (a, b) = pair([7; 32]);
        (a.unwrap(), b.unwrap())
    }

    #[test]
    fn scatter_receive_matches_one_shot_hmac_and_poisoned_record_closes() {
        for corrupt in [false, true] {
            let (mut a, mut b) = connected();
            let mut frame = a.tx.frame(b"abcd").unwrap();
            assert_eq!(&frame[8..], sha256().hmac(&a.tx.key, &[&[0u8; 8][..], &frame[..8]].concat()));
            if corrupt { frame[5] ^= 1; }
            a.socket.write_all(&frame).unwrap();
            let mut dst = [0; 2];
            let result = b.receive_into(b"a", &mut dst, b"d");
            if corrupt {
                assert!(result.is_err());
                assert!(b.receive().is_err());
            } else {
                result.unwrap();
                assert_eq!(&dst, b"bc");
                a.send(b"next").unwrap();
                assert_eq!(b.receive().unwrap().unwrap(), b"next");
            }
        }
    }

    #[test]
    fn split_reader_timeout_is_terminal_and_fresh_connection_succeeds() {
        let (_a, mut b) = connected();
        let mut reader = b.take_reader().unwrap();
        reader.socket.set_read_timeout(Some(Duration::from_millis(20))).unwrap();
        assert!(matches!(reader.receive().unwrap_err().kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut));
        assert_eq!(reader.receive().unwrap_err().kind(), ErrorKind::NotConnected);
        let (mut a, mut b) = connected();
        a.send(b"ready").unwrap();
        assert_eq!(b.take_reader().unwrap().receive().unwrap().unwrap(), b"ready");
    }

    #[test]
    fn mutual_handshake_and_close() {
        let (mut a, mut b) = connected();
        assert!(a.socket.nodelay().unwrap() && b.socket.nodelay().unwrap());
        assert_ne!(a.tx.key, b.tx.key);
        a.send(b"request").unwrap();
        assert_eq!(b.receive().unwrap().unwrap(), b"request");
        b.send(b"response").unwrap();
        b.close().unwrap();
        assert_eq!(a.receive().unwrap().unwrap(), b"response");
        assert_eq!(a.receive().unwrap(), None);
        assert!(a.send(b"late").is_err());
    }

    #[test]
    fn wrong_key_rejected_by_both() {
        let (a, b) = pair([8; 32]);
        assert!(a.is_err() && b.is_err());
    }

    #[test]
    fn reordered_plaintext_records_are_terminal() {
        let (mut a, mut b) = connected();
        let first = a.tx.frame(b"first").unwrap();
        assert_eq!(&first[..9], b"\0\0\0\x05first");
        assert_eq!(
            &first[9..],
            sha256().hmac(&a.tx.key, &[&[0u8; 8][..], &first[..9]].concat())
        );
        let second = a.tx.frame(b"second").unwrap();
        a.socket.write_all(&second).unwrap();
        assert_eq!(b.receive().unwrap_err().kind(), ErrorKind::InvalidData);
        assert!(b.closed);
    }

    #[test]
    fn replay_is_terminal_even_across_reconnect() {
        let (mut a, mut b) = connected();
        let frame = a.tx.frame(b"once").unwrap();
        a.socket.write_all(&frame).unwrap();
        assert_eq!(b.receive().unwrap().unwrap(), b"once");
        for _ in 0..2 {
            a.socket.write_all(&frame).unwrap();
            assert_eq!(b.receive().unwrap_err().kind(), ErrorKind::InvalidData);
            assert!(b.closed);
            (a, b) = connected();
        }
    }

    #[test]
    fn tampering_truncation_and_overlong_frames_fail_closed() {
        for n in 0..5 {
            let (mut a, mut b) = connected();
            let mut frame = a.tx.frame(b"test").unwrap();
            match n {
                0 => frame[4] ^= 1,
                1 => frame.truncate(5),
                2 => frame[8] ^= 1,
                3 => frame.truncate(frame.len() - 1),
                _ => frame = u32::MAX.to_be_bytes().to_vec(),
            }
            a.socket.write_all(&frame).unwrap();
            drop(a);
            assert!(b.receive().is_err());
            assert!(b.closed);
        }
    }
}
