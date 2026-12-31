//! The network domain of the inspector behind the probes of `probe`.
use std::{sync::Arc, time::Duration};

use hyper::{body::Incoming, HeaderMap};
use lith_inspector::network::{self, Capture, Conditions, FileTransfer, Socket};

use crate::probe::{Events, FileParts, FileProbe, Probes, RequestParts, RequestProbe, SocketParts, SocketProbe};

/// Only the generated `main` of a program built for inspection names it (the row `debugger` of the manifest).
#[no_mangle]
pub extern "C" fn lith_debug_network() {
    crate::probe::register(&PROBES);
}
lith_macros::manifest!(r#"{"k":"debugger","symbol":"lith_debug_network"}"#);

static PROBES: Probes = Probes { watched: &network::WATCHED, request, socket, file };

fn fields(headers: &HeaderMap) -> impl Iterator<Item = (&str, &[u8])> {
    headers.iter().map(|(k, v)| (k.as_str(), v.as_bytes()))
}

fn request(parts: &RequestParts<'_>) -> Option<Box<dyn RequestProbe>> {
    begin(None, parts)
}

fn begin(previous: Option<Capture>, parts: &RequestParts<'_>) -> Option<Box<dyn RequestProbe>> {
    let owned: Vec<_> = fields(parts.headers).map(|(k, v)| (k.to_owned(), v.to_vec())).collect();
    let mode = match parts.redirect {
        crate::probe::REDIRECT_FOLLOW => "follow",
        crate::probe::REDIRECT_ERROR => "error",
        _ => "manual",
    };
    let capture = Capture::begin(previous, parts.method, parts.url, &owned, mode.into())?;
    Some(Box::new(Request(capture)))
}

struct Request(Capture);
impl RequestProbe for Request {
    fn before(&mut self) -> Option<(Duration, f64)> {
        let c = self.0.conditions;
        (!c.offline).then_some((c.latency, c.upload))
    }
    fn head(&mut self, r: &hyper::Response<Incoming>) -> bool {
        let reason = r
            .extensions()
            .get::<hyper::ext::ReasonPhrase>()
            .map(|v| network::header_text(v.as_bytes()))
            .unwrap_or_else(|| r.status().canonical_reason().unwrap_or_default().into());
        self.0.head(r.status().as_u16(), &reason, network::headers(fields(r.headers())))
    }
    fn data(&mut self, bytes: &[u8]) {
        self.0.data(bytes)
    }
    fn delay(&self, len: usize) -> Duration {
        Conditions::delay(self.0.conditions.download, len)
    }
    fn finish(self: Box<Self>) {
        self.0.finish()
    }
    fn fail(self: Box<Self>, error: &str) {
        self.0.fail(error)
    }
    fn events(&self) -> Events {
        Box::new(self.0.messages())
    }
    fn redirect(self: Box<Self>, parts: &RequestParts<'_>) -> Option<Box<dyn RequestProbe>> {
        begin(Some(self.0), parts)
    }
}

struct WebSocket {
    socket: Socket,
    client: bool,
}
fn socket(parts: &SocketParts<'_>) -> Option<Arc<dyn SocketProbe>> {
    let socket = Socket::new(parts.url, network::headers(fields(parts.headers)))?;
    Some(Arc::new(WebSocket { socket, client: parts.client }))
}
impl SocketProbe for WebSocket {
    fn start(&self) -> Option<Duration> {
        let c = self.socket.conditions();
        // The conditions of a client are those of the sockets the program opens, not of those it serves.
        if self.client && c.offline {
            self.socket.error("net::ERR_INTERNET_DISCONNECTED");
            return None;
        }
        Some(if self.client { c.latency } else { Duration::ZERO })
    }
    fn opened(&self, headers: &HeaderMap) {
        self.socket.handshake(101, "Switching Protocols", network::headers(fields(headers)));
    }
    fn delay(&self, sent: bool, len: usize) -> Duration {
        if !self.client {
            return Duration::ZERO;
        }
        let c = self.socket.conditions();
        Conditions::delay(if sent { c.upload } else { c.download }, len)
    }
    fn message(&self, sent: bool, binary: bool, bytes: &[u8]) {
        // A client masks what it sends.
        self.socket.message(sent, sent == self.client, binary, bytes)
    }
}

struct File(FileTransfer);
fn file(parts: &FileParts<'_>) -> Option<Box<dyn FileProbe>> {
    let transfer = FileTransfer::new(parts.method, parts.target, parts.status, parts.length)?;
    Some(Box::new(File(transfer)))
}
impl FileProbe for File {
    fn sent(&mut self, bytes: usize) {
        self.0.sent(bytes)
    }
}
