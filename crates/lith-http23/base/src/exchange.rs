//! One request and its response, the same for both protocols. The task that owns the sending half of a stream is the only
//! one to use it: it waits for the next piece of the body and for the peer's reset at once.
use crate::{body::{Body, Incoming, Outbound, Part}, carrier::Peer, fault::{Fault, Latch, CANCELLED, INVALID, PROTOCOL}};
use bytes::Bytes;
use http::{header, HeaderMap, HeaderName, HeaderValue};
use std::{future::Future, pin::Pin, sync::Arc, time::Duration};
use tokio::sync::{mpsc, oneshot, OwnedSemaphorePermit};
use tokio_util::sync::CancellationToken;

/// Header sections beyond this are refused, in both directions.
pub const MAX_HEADER_BYTES: usize = 32 << 10;
pub const MAX_HEADERS: usize = 128;
/// A head and a small body are often sent at once but in several packets: how long the head waits for the rest.
pub const SETTLE: Duration = Duration::from_millis(5);

/// What one side may keep in flight and how it finds out that the other is gone.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub stream_window: u32,
    pub connection_window: u32,
    pub streams: u32,
    pub connections: usize,
    pub body: u64,
    /// Zero: no probes.
    pub keep_alive: Duration,
    pub idle: Duration,
    pub connect: Duration,
}

/// Why this side resets a stream.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reset {
    Cancel,
    Internal,
}

pub type Later<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

// The protocols behind trait objects: a program that uses one of them does not contain the other.

/// The sending half of a stream after its head.
pub trait SendBody: Send {
    /// Resolves when `data` is within the peer's flow control and the send buffer; with `end`, on HTTP/3, when the peer
    /// has acknowledged all of it.
    fn send(&mut self, data: Bytes, end: bool) -> Later<'_, Result<(), Fault>>;
    /// Resolves when the peer no longer wants the rest.
    fn stopped(&mut self) -> Later<'_, Fault>;
    fn reset(self: Box<Self>, why: Reset);
}
pub type Sender = Box<dyn SendBody>;

/// Sends a body to its end. The outcome is the peer's or the connection's fault; `cancelled` and a failed body reset the
/// stream here.
pub(crate) async fn pump(mut sender: Sender, body: Outbound, cancelled: CancellationToken) -> Result<(), Fault> {
    enum Stop {
        Peer(Fault),
        Here(Reset, Fault),
    }
    let stop = {
        let work = async {
            let mut queue = match body {
                Outbound::Empty => return sender.send(Bytes::new(), true).await.map_err(Stop::Peer),
                Outbound::Whole(data) => return sender.send(data, true).await.map_err(Stop::Peer),
                Outbound::Stream(queue) => queue,
            };
            loop {
                let part = tokio::select! {
                    biased;
                    part = queue.recv() => part,
                    fault = sender.stopped() => return Err(Stop::Peer(fault)),
                };
                match part {
                    Some(Part::Data(data)) => sender.send(data, false).await.map_err(Stop::Peer)?,
                    Some(Part::End) => return sender.send(Bytes::new(), true).await.map_err(Stop::Peer),
                    None => return Err(Stop::Here(Reset::Internal, Fault::new(CANCELLED, "the body failed"))),
                }
            }
        };
        tokio::select! {
            biased;
            () = cancelled.cancelled() => Err(Stop::Here(Reset::Cancel, Fault::cancelled())),
            done = work => done,
        }
    };
    match stop {
        Ok(()) => Ok(()),
        Err(Stop::Peer(fault)) => Err(fault),
        Err(Stop::Here(why, fault)) => {
            sender.reset(why);
            Err(fault)
        }
    }
}

// ---- server ---------------------------------------------------------------------------------------------------------

/// The sending half of a stream before the response's head.
pub trait Respond: Send {
    fn stopped(&mut self) -> Later<'_, Fault>;
    fn head(self: Box<Self>, head: http::Response<()>, end: bool) -> Later<'static, Result<Sender, Fault>>;
    fn reset(self: Box<Self>, why: Reset);
}
pub type Responder = Box<dyn Respond>;

pub struct Reply {
    pub head: http::Response<()>,
    pub body: Outbound,
}

/// Held while a handler may be working on a request, whatever the peer does: a peer that resets its requests at once
/// cannot have more handlers running than one that waits.
pub type Permit = Arc<OwnedSemaphorePermit>;

/// A request for the handler.
pub struct Served {
    pub method: String,
    pub url: String,
    pub headers: String,
    pub peer: Peer,
    pub body: Body,
    pub ended: Latch,
    pub reply: Option<oneshot::Sender<Reply>>,
    pub permit: Option<Permit>,
}

impl Served {
    pub async fn dispatch(head: http::request::Parts, scheme: &str, source: Box<dyn crate::body::Source>, mut responder: Responder,
        peer: Peer, permit: OwnedSemaphorePermit, limits: &Limits, requests: Requests, track: impl FnOnce(&Incoming)) {
        // The queue is shared by all connections. Leave the body in its receive window until there is room.
        let slot = tokio::select! {
            biased;
            _ = responder.stopped() => return,
            slot = requests.reserve_owned() => match slot {
                Ok(slot) => slot,
                Err(_) => return,
            },
        };
        let length = content_length(&head.headers);
        let refused = match &length {
            Err(_) => Some(400),
            Ok(Some(n)) if *n > limits.body => Some(413),
            _ => None,
        };
        // The URL is put together from text: an authority that is more than a host and a port would move the path.
        let authority = head.uri.authority().map(|a| a.as_str().as_bytes())
            .or_else(|| head.headers.get(header::HOST).map(|h| h.as_bytes()))
            .unwrap_or(b"localhost");
        let authority = std::str::from_utf8(authority).ok().filter(|a| !a.contains('@') && a.parse::<http::uri::Authority>().is_ok());
        let refused = refused.or(authority.is_none().then_some(400));
        if let Some(status) = refused {
            let mut head = http::Response::new(());
            *head.status_mut() = http::StatusCode::from_u16(status).unwrap_or(http::StatusCode::BAD_REQUEST);
            drop(slot);
            let _ = responder.head(head, true).await;
            return;
        }
        let permit: Permit = Arc::new(permit);
        let ended = Latch::default();
        let body = Incoming::new(source, length.ok().flatten(), limits.body).settled(matches!(head.method.as_str(), "GET" | "HEAD" | "DELETE"), SETTLE).await;
        let (reply, replied) = oneshot::channel();
        let incoming = match &body {
            Body::Stream(b) => {
                track(b);
                Some(b.clone())
            }
            _ => None,
        };
        let Some(authority) = authority else { return };
        let path = head.uri.path_and_query().map_or("/", |p| p.as_str());
        let url = format!("{scheme}://{authority}{}{path}", if path.starts_with('/') { "" } else { "/" });
        let served = Self { method: head.method.to_string(), url, headers: to_lines(&head.headers), peer, body, ended: ended.clone(), reply: Some(reply), permit: Some(permit.clone()) };
        drop(head);
        // A reset may have arrived while the body was settling.
        tokio::select! {
            biased;
            _ = responder.stopped() => return,
            () = async { slot.send(served); } => {}
        }
        answer(responder, replied, ended, incoming, permit).await;
    }
}

async fn answer(mut responder: Responder, reply: oneshot::Receiver<Reply>, ended: Latch, body: Option<Incoming>, _permit: Permit) {
    let reply = tokio::select! {
        reply = reply => reply.ok(),
        fault = responder.stopped() => {
            ended.end(Some(fault.clone()));
            if let Some(body) = body { body.fail(fault.into()); }
            return;
        }
    };
    let Some(Reply { head, body: outbound }) = reply else {
        // the program dropped the exchange: it is stopping
        responder.reset(Reset::Internal);
        ended.end(Some(Fault::cancelled()));
        return;
    };
    let outcome = match outbound {
        Outbound::Empty => responder.head(head, true).await.map(drop),
        outbound => match responder.head(head, false).await {
            Ok(sender) => pump(sender, outbound, CancellationToken::new()).await,
            Err(fault) => Err(fault),
        },
    };
    if let Some(body) = body {
        match &outcome {
            Ok(()) => body.end_if_untouched(),
            Err(fault) => body.fail(fault.clone().into()),
        }
    }
    ended.end(outcome.err());
}

// ---- client ---------------------------------------------------------------------------------------------------------

pub struct Answer {
    pub status: u16,
    pub headers: String,
    pub body: Body,
}

/// Sends a request and waits for the head of its response; the request body goes on behind it. Cancelling `cancelled`
/// resets the exchange, whichever part it is in; `ended` tells writers of the request body why it stopped.
pub async fn call(client: Client, head: http::Request<()>, body: Outbound, cancelled: CancellationToken, ended: Latch) -> Result<Answer, Fault> {
    let is_head = head.method() == http::Method::HEAD;
    let outcome = tokio::select! {
        biased;
        () = cancelled.cancelled() => Err(Fault::cancelled()),
        outcome = async {
            let empty = matches!(body, Outbound::Empty);
            let (sender, response) = client.open(head, empty).await?;
            if empty {
                drop(sender);
                ended.end(None);
            } else {
                let (cancelled, ended) = (cancelled.clone(), ended.clone());
                tokio::spawn(async move { ended.end(pump(sender, body, cancelled).await.err()) });
            }
            response.head().await
        } => outcome,
    };
    let (head, source) = match outcome {
        Ok(done) => done,
        Err(fault) => {
            cancelled.cancel();
            ended.end(Some(fault.clone()));
            return Err(fault);
        }
    };
    let length = content_length(&head.headers).inspect_err(|_| cancelled.cancel())?;
    let empty = is_head || matches!(head.status.as_u16(), 204 | 205 | 304);
    let body = match Incoming::new(source, length.filter(|_| !empty), u64::MAX).settled(empty, SETTLE).await {
        Body::Stream(_) if empty => Body::Empty,
        body => body,
    };
    Ok(Answer { status: head.status.as_u16(), headers: to_lines(&head.headers), body })
}

/// The client's end of a connection.
pub trait Connection: Send + Sync {
    fn protocol(&self) -> &'static str;
    /// What `:scheme` says. HTTP/3 has no cleartext form.
    fn scheme(&self) -> &'static str;
    fn peer(&self) -> Peer;
    /// Of the server's key.
    fn fingerprint(&self) -> Option<String>;
    fn ended(&self) -> &Latch;
    /// No new requests can be made.
    fn leaving(&self) -> bool;
    fn close(&self, force: bool);
    fn rebind(&self) -> Result<(), Fault>;
    fn open(&self, head: http::Request<()>, end: bool) -> Later<'_, Result<(Sender, Response), Fault>>;
}
pub type Client = Arc<dyn Connection>;

/// The receiving half of a stream before the response's head.
pub trait Await: Send {
    fn head(self: Box<Self>) -> Later<'static, Result<(http::response::Parts, Box<dyn crate::body::Source>), Fault>>;
}
pub type Response = Box<dyn Await>;

// ---- heads ----------------------------------------------------------------------------------------------------------

fn content_length(headers: &HeaderMap) -> Result<Option<u64>, Fault> {
    let mut values = headers.get_all(header::CONTENT_LENGTH).iter();
    let Some(first) = values.next() else { return Ok(None) };
    let text = first.to_str().unwrap_or("");
    if values.any(|v| v != first) || text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return Err(Fault::new(PROTOCOL, "invalid content-length"));
    }
    text.parse().map(Some).map_err(|_| Fault::new(PROTOCOL, "invalid content-length"))
}

/// `name: value` lines; every byte of a value is one character. The cookie crumbs of h2 and h3 become one field again.
fn to_lines(headers: &HeaderMap) -> String {
    let mut lines = String::new();
    let mut field = |name: &str, values: &mut dyn Iterator<Item = &HeaderValue>, separator: &str| {
        lines.push_str(name);
        lines.push_str(": ");
        for (i, value) in values.enumerate() {
            if i > 0 {
                lines.push_str(separator);
            }
            lines.extend(value.as_bytes().iter().map(|&b| char::from(b)));
        }
        lines.push('\n');
    };
    for name in headers.keys() {
        if name == header::COOKIE {
            field("cookie", &mut headers.get_all(name).iter(), "; ");
        } else {
            for value in headers.get_all(name) {
                field(name.as_str(), &mut std::iter::once(value), "");
            }
        }
    }
    lines
}

/// The inverse of [`to_lines`]. Fields that only concern an HTTP/1.1 connection are left out; `host` is returned apart.
pub(crate) fn from_lines(lines: &str) -> Result<(HeaderMap, Option<String>), Fault> {
    let mut headers = HeaderMap::new();
    let mut host = None;
    let mut hop = Vec::new();
    let mut size = 0;
    for line in lines.split('\n').filter(|l| !l.is_empty()) {
        let (name, value) = line.split_once(": ").ok_or_else(|| Fault::new(INVALID, "invalid header"))?;
        let bytes: Vec<u8> = value.chars().map(|c| u8::try_from(u32::from(c))).collect::<Result<_, _>>()
            .map_err(|_| Fault::new(INVALID, format!("the value of header {name} has a character beyond U+00FF")))?;
        size += name.len() + bytes.len() + 32;
        let name = HeaderName::from_bytes(name.as_bytes()).map_err(|_| Fault::new(INVALID, "invalid header name"))?;
        let value = HeaderValue::from_bytes(&bytes).map_err(|_| Fault::new(INVALID, format!("invalid value of header {name}")))?;
        match name.as_str() {
            "connection" => {
                hop.extend(value.as_bytes().split(|&b| b == b',').filter_map(|token| HeaderName::from_bytes(token.trim_ascii()).ok()));
            }
            "keep-alive" | "proxy-connection" | "transfer-encoding" | "upgrade" => {}
            "te" if value != "trailers" => {}
            "host" => host = value.to_str().ok().map(str::to_owned),
            _ => {
                headers.append(name, value);
            }
        }
        if size > MAX_HEADER_BYTES || headers.len() > MAX_HEADERS {
            return Err(Fault::new(crate::fault::TOO_LARGE, format!("more than {MAX_HEADERS} headers or {MAX_HEADER_BYTES} bytes of them")));
        }
    }
    for name in hop {
        if name == header::HOST {
            host = None;
        }
        headers.remove(name);
    }
    Ok((headers, host))
}

/// A stream can have a valid length supplied by its producer.
pub(crate) fn announce(headers: &mut HeaderMap, body: &Outbound) {
    match body {
        Outbound::Whole(data) => { headers.insert(header::CONTENT_LENGTH, data.len().into()); }
        Outbound::Empty if headers.contains_key(header::CONTENT_LENGTH) => {
            headers.insert(header::CONTENT_LENGTH, HeaderValue::from_static("0"));
        }
        Outbound::Stream(_) if content_length(headers).is_err() => { headers.remove(header::CONTENT_LENGTH); }
        _ => {}
    }
}

/// A limit on what waits for TS: requests of all connections of a server.
pub const PENDING: usize = 64;
pub type Requests = mpsc::Sender<Served>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_lines_keep_bytes_and_repeated_fields() {
        let (headers, host) = from_lines("x-a: 1\nx-a: 2\nx-b: caf\u{e9}\nhost: example\nconnection: close\n").unwrap();
        assert_eq!(host.as_deref(), Some("example"));
        assert_eq!(headers.get("x-b").unwrap().as_bytes(), b"caf\xe9");
        assert_eq!(to_lines(&headers), "x-a: 1\nx-a: 2\nx-b: caf\u{e9}\n");
        let mut crumbs = HeaderMap::new();
        crumbs.append("cookie", HeaderValue::from_static("a=1"));
        crumbs.append("cookie", HeaderValue::from_static("b=2"));
        assert_eq!(to_lines(&crumbs), "cookie: a=1; b=2\n");
    }

    #[test]
    fn only_invalid_lengths_are_discarded_for_streams() {
        let (_writer, stream) = Outbound::stream(Latch::default());
        let (mut headers, _) = from_lines("content-length: 6\n").unwrap();
        announce(&mut headers, &stream);
        assert_eq!(headers[header::CONTENT_LENGTH], "6");
        headers.append(header::CONTENT_LENGTH, HeaderValue::from_static("7"));
        announce(&mut headers, &stream);
        assert!(!headers.contains_key(header::CONTENT_LENGTH));
    }

    #[test]
    fn headers_are_checked_and_bounded() {
        assert_eq!(from_lines("x: \u{4e2d}\n").unwrap_err().code, INVALID);
        assert_eq!(from_lines("bad name: 1\n").unwrap_err().code, INVALID);
        assert_eq!(from_lines(&format!("x: {}\n", "a".repeat(MAX_HEADER_BYTES))).unwrap_err().code, crate::fault::TOO_LARGE);
        let many: String = (0..=MAX_HEADERS).map(|i| format!("x-{i}: 1\n")).collect();
        assert_eq!(from_lines(&many).unwrap_err().code, crate::fault::TOO_LARGE);
        let mut twice = HeaderMap::new();
        twice.append(header::CONTENT_LENGTH, HeaderValue::from_static("5"));
        twice.append(header::CONTENT_LENGTH, HeaderValue::from_static("6"));
        assert_eq!(content_length(&twice).unwrap_err().code, PROTOCOL);
    }
}
