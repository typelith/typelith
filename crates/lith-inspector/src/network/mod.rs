//! CDP Network. Snapshot the owner-thread session before crossing into Tokio.
//! Background jobs only own bytes and protocol values, never isolate pointers.
mod body;
mod conditions;
use super::{
    dev::{ErrorCode, Reply, RpcError},
    Output,
};
use crate::{value, Fields, Value};
use base64::{engine::general_purpose::STANDARD, Engine};
pub use conditions::Conditions;
use parking_lot::Mutex;
use std::{
    cell::RefCell,
    io,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, LazyLock,
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};

/// Set from the first client that enables the domain on. The transports look at nothing else before that.
/// Set by the first client that enables the domain.
pub static WATCHED: AtomicBool = AtomicBool::new(false);

thread_local! {static CURRENT:RefCell<Option<Network>>=const{RefCell::new(None)};}
static EPOCH: LazyLock<u128> = LazyLock::new(|| {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos()
});
static START: LazyLock<Instant> = LazyLock::new(Instant::now);
fn now() -> f64 {
    START.elapsed().as_secs_f64()
}
fn wall() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}

#[derive(Clone)]
pub struct Network(Arc<Mutex<State>>);
struct State {
    isolate: u32,
    seq: u64,
    owners: Vec<String>,
    writer: Option<Arc<Output>>,
    rules: conditions::Rules,
}
impl Network {
    fn left_out(&self, owners: &[String], count: usize, what: &'static str) {
        self.submit(owners, |w, owners| {
            for owner in owners {
                let _ = w.lost(&owner, count as u64, what);
            }
        });
    }
    /// The first `MESSAGE` bytes of a message; its clients are told how much is left out.
    fn cut(&self, owners: &[String], mut data: String, what: &'static str) -> String {
        if data.len() > MESSAGE {
            let end = data.floor_char_boundary(MESSAGE);
            self.left_out(owners, data.len() - end, what);
            data.truncate(end);
        }
        data
    }
    pub(super) fn install(isolate: u32, writer: Arc<Output>) -> io::Result<Self> {
        let n = Self(Arc::new(Mutex::new(State {
            isolate,
            seq: 0,
            owners: vec![],
            writer: Some(writer),
            rules: Default::default(),
        })));
        CURRENT.set(Some(n.clone()));
        Ok(n)
    }
    pub(super) fn close(&self) {
        let _ = CURRENT.try_with(|n| n.replace(None));
        self.0.lock().writer = None;
    }
    pub fn disable(&self, owner: &str) {
        let mut s = self.0.lock();
        s.owners.retain(|o| o != owner);
        s.rules.disconnect(owner);
    }
    pub fn command(&self, owner: &str, method: &str, p: &Value) -> Reply {
        if method == "Network.disable" {
            self.disable(owner);
            return Ok(value!({}));
        }
        let mut s = self.0.lock();
        match method {
            "Network.enable" => {
                if !s.owners.iter().any(|o| o == owner) {
                    s.owners.push(owner.into())
                }
                WATCHED.store(true, Ordering::Relaxed);
                Ok(value!({}))
            }
            "Network.getResponseBody" => {
                let id = p
                    .field("requestId")
                    .as_str()
                    .ok_or_else(|| RpcError::new(ErrorCode::InvalidParams, "Missing requestId"))?;
                if !s.owners.iter().any(|o| o == owner)
                    || !id.starts_with(&format!("{}.{}.", *EPOCH, s.isolate))
                {
                    return Err(RpcError::new(ErrorCode::Unavailable, "Unknown request"));
                }
                drop(s);
                body::POOL
                    .lock()
                    .get(id)
                    .map_err(|e| RpcError::new(ErrorCode::Unavailable, e))
            }
            _ => s.rules.command(owner, method, p),
        }
    }
    /// Enqueues under the lock, so that the events of all threads keep their order. For those of `owners` that still have
    /// the domain enabled.
    fn submit(&self, owners: &[String], job: impl FnOnce(&Output, Vec<String>)) {
        let s = self.0.lock();
        let owners: Vec<_> = owners.iter().filter(|o| s.owners.contains(o)).cloned().collect();
        if let Some(writer) = s.writer.as_ref().filter(|_| !owners.is_empty()) {
            job(writer, owners);
        }
    }
}
fn event(owners: &[String], method: &str, params: Value) -> crate::dev::Event<'static> {
    crate::dev::Event {
        owner: owners.into(),
        method: format!("Network.{method}").into(),
        params,
    }
}

#[derive(Clone)]
struct Request {
    net: Network,
    id: String,
    /// The clients that were there when it started. One that comes later sees nothing of it.
    owners: Arc<[String]>,
}
impl Request {
    fn new() -> Option<Self> {
        let net = CURRENT.with_borrow(Clone::clone)?;
        let mut s = net.0.lock();
        if s.owners.is_empty() && s.rules.is_empty() {
            return None;
        }
        s.seq += 1;
        let id = format!("{}.{}.{}", *EPOCH, s.isolate, s.seq);
        let owners = s.owners.as_slice().into();
        drop(s);
        Some(Self { net, id, owners })
    }
    fn stamp(&self, params: &mut Value) {
        *params.slot("requestId") = value!(self.id);
        *params.slot("timestamp") = value!(now());
    }
    /// What happens while a request runs; a client that falls behind loses the oldest.
    fn event(&self, method: &'static str, mut params: Value) {
        self.stamp(&mut params);
        self.net.submit(&self.owners, |w, owners| {
            let _ = w.stream_event(event(&owners, method, params));
        });
    }
    /// The end of a request, which is never left out.
    fn end(&self, method: &'static str, mut params: Value) {
        self.stamp(&mut params);
        self.net.submit(&self.owners, |w, owners| {
            let _ = w.event(event(&owners, method, params));
        });
    }
}
/// What one message may bring into the queue of a client.
const MESSAGE: usize = 1 << 20;

/// HTTP fields and reason phrases preserve each octet as one code point,
/// including obs-text (the same ByteString mapping used by Fetch).
pub fn header_text(bytes: &[u8]) -> String {
    bytes.iter().copied().map(char::from).collect()
}

pub fn headers<'a>(fields: impl Iterator<Item = (&'a str, &'a [u8])>) -> Value {
    let mut map = std::collections::BTreeMap::new();
    for (name, v) in fields {
        let name = name.to_ascii_lowercase();
        let value = header_text(v);
        let joined = match map.get(&name).and_then(Value::as_str) {
            Some(old) => format!("{old}\n{value}"),
            None => value,
        };
        map.insert(name, Value::Text(joined.into()));
    }
    Value::Map(map.into_iter().map(|(k, v)| (k.into(), v)).collect())
}

/// Unique ownership makes finish, failure, cancellation and drop mutually exclusive.
pub struct Capture {
    req: Request,
    url: String,
    kind: &'static str,
    start: f64,
    response: Option<Value>,
    mode: String,
    encoding: String,
    text: bool,
    total: u64,
    terminal: bool,
    pub conditions: Conditions,
}
impl Capture {
    pub fn begin(
        previous: Option<Self>,
        method: &str,
        url: &str,
        fields: &[(String, Vec<u8>)],
        mode: String,
    ) -> Option<Self> {
        let (req, redirect) = if let Some(mut old) = previous {
            old.terminal = true;
            (old.req.clone(), old.response.take())
        } else {
            (Request::new()?, None)
        };
        let conditions = req.net.0.lock().rules.select(url);
        let headers = headers(fields.iter().map(|(k, v)| (k.as_str(), v.as_slice())));
        let kind = if mode == "sendfile" {
            "Other"
        } else if headers.field("accept").as_str() == Some("text/event-stream") {
            "EventSource"
        } else {
            "Fetch"
        };
        let start = now();
        let mut params = value!({"loaderId":"","documentURL":url,"request":{"url":url,"method":method,
            "headers":headers,"initialPriority":"Medium","referrerPolicy":"no-referrer"},
            "wallTime":wall(),"initiator":{"type":"other"},"redirectHasExtraInfo":false,"type":kind});
        if let Some(r) = redirect {
            *params.slot("redirectResponse") = r
        }
        req.event("requestWillBeSent", params);
        Some(Self {
            req,
            url: url.into(),
            kind,
            start,
            response: None,
            mode,
            encoding: String::new(),
            text: false,
            total: 0,
            terminal: false,
            conditions,
        })
    }
    pub fn id(&self) -> String {
        self.req.id.clone()
    }
    /// Tells of the messages of an `EventSource` response, also after it has ended, to the clients that saw it start.
    pub fn messages(&self) -> impl Fn(String, String, String) + Send + Sync + 'static {
        let req = self.req.clone();
        move |name, event_id, data| {
            let data = req.net.cut(&req.owners, data, "bytes of EventSource messages");
            req.event("eventSourceMessageReceived", value!({"eventName":name,"eventId":event_id,"data":data}));
        }
    }
    /// True when std owns the next decision (follow or reject).
    pub fn head(&mut self, status: u16, reason: &str, headers: Value) -> bool {
        let mime = headers.field("content-type").as_str().unwrap_or_default();
        let mut parts = mime.split(';');
        let mime = parts.next().unwrap().trim().to_ascii_lowercase();
        let charset = parts
            .find_map(|s| {
                s.trim()
                    .split_once('=')
                    .filter(|(k, _)| k.eq_ignore_ascii_case("charset"))
                    .map(|(_, v)| v.trim_matches('"'))
            })
            .unwrap_or("");
        self.text = mime.is_empty()
            || mime.starts_with("text/")
            || ["json", "xml", "javascript", "x-www-form-urlencoded"]
                .iter()
                .any(|t| mime.ends_with(t));
        self.encoding = headers
            .field("content-encoding")
            .as_str()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase();
        let timing = value!({"requestTime":self.start,"proxyStart":-1,"proxyEnd":-1,"dnsStart":-1,"dnsEnd":-1,
            "connectStart":-1,"connectEnd":-1,"sslStart":-1,"sslEnd":-1,"workerStart":-1,"workerReady":-1,
            "workerFetchStart":-1,"workerRespondWithSettled":-1,"sendStart":-1,"sendEnd":-1,
            "pushStart":-1,"pushEnd":-1,"receiveHeadersStart":-1,"receiveHeadersEnd":(now()-self.start)*1000.});
        let response = value!({"url":self.url,"status":status,"statusText":reason,"headers":headers,"mimeType":mime,
          "charset":charset,"connectionReused":false,"connectionId":0,"encodedDataLength":0,"securityState":"unknown","timing":timing});
        if matches!(status, 301 | 302 | 303 | 307 | 308)
            && (self.mode == "error"
                || self.mode == "follow" && headers.field("location").as_str().is_some())
        {
            self.response = Some(response);
            return true;
        }
        body::POOL.lock().begin(self.id());
        self.req.event(
            "responseReceived",
            value!({"loaderId":"","type":self.kind,"response":response,"hasExtraInfo":false}),
        );
        false
    }
    pub fn data(&mut self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        self.total += bytes.len() as u64;
        body::POOL.lock().append(&self.req.id, bytes);
        if self.encoding.is_empty() || self.encoding == "identity" {
            self.req.event(
                "dataReceived",
                value!({"dataLength":bytes.len(),"encodedDataLength":bytes.len()}),
            );
        }
    }
    pub fn finish(mut self) {
        self.terminal = true;
        let (id, encoding, text, total, time) = (
            self.id(),
            std::mem::take(&mut self.encoding),
            self.text,
            self.total,
            now(),
        );
        self.req.net.submit(&self.req.owners, move |writer, owners| {
            // The sender thread inflates the body.
            let _ = writer.later(move |send| {
                let len = body::finish(&id, &encoding, text);
                if total > 0 && !encoding.is_empty() && encoding != "identity" {
                    let data = value!({"requestId":id,"timestamp":time,"dataLength":len,"encodedDataLength":total});
                    send(crate::dev::rpc::event_frame(event(&owners, "dataReceived", data))?)?;
                }
                let end = value!({"requestId":id,"timestamp":time,"encodedDataLength":total});
                send(crate::dev::rpc::event_frame(event(&owners, "loadingFinished", end))?)
            });
        })
    }
    pub fn fail(mut self, error: &str) {
        self.failed(error, false)
    }
    fn failed(&mut self, error: &str, canceled: bool) {
        self.terminal = true;
        body::POOL
            .lock()
            .fail(&self.req.id, "Response failed or canceled");
        self.req.end(
            "loadingFailed",
            value!({"errorText":error,"canceled":canceled,"type":self.kind}),
        );
    }
}
impl Drop for Capture {
    fn drop(&mut self) {
        if !self.terminal {
            self.failed("Canceled or body dropped", true)
        }
    }
}

pub struct Socket(Request, Conditions);
impl Socket {
    pub fn new(url: &str, headers: Value) -> Option<Self> {
        let req = Request::new()?;
        // The one event of a request that has no time.
        req.net.submit(&req.owners, |w, owners| {
            let params = value!({"requestId":req.id,"url":url});
            let _ = w.stream_event(event(&owners, "webSocketCreated", params));
        });
        req.event(
            "webSocketWillSendHandshakeRequest",
            value!({"wallTime":wall(),"request":{"headers":headers}}),
        );
        let conditions = req.net.0.lock().rules.select(url);
        Some(Self(req, conditions))
    }
    pub fn conditions(&self) -> Conditions {
        self.1
    }
    pub fn error(&self, message: &str) {
        self.0
            .event("webSocketFrameError", value!({"errorMessage":message}));
    }
    pub fn handshake(&self, status: u16, reason: &str, headers: Value) {
        self.0.event(
            "webSocketHandshakeResponseReceived",
            value!({"response":{"status":status,"statusText":reason,"headers":headers}}),
        );
    }
    pub fn message(&self, sent: bool, mask: bool, binary: bool, data: &[u8]) {
        if data.len() > MESSAGE {
            self.0.net.left_out(&self.0.owners, data.len() - MESSAGE, "bytes of WebSocket messages");
        }
        let data = &data[..data.len().min(MESSAGE)];
        let payload = if binary {
            STANDARD.encode(data)
        } else {
            String::from_utf8_lossy(data).into_owned()
        };
        self.0.event(
            if sent {
                "webSocketFrameSent"
            } else {
                "webSocketFrameReceived"
            },
            value!({"response":{"opcode":if binary{2}else{1},"mask":mask,"payloadData":payload}}),
        )
    }
}
impl Drop for Socket {
    fn drop(&mut self) {
        self.0.end("webSocketClosed", value!({}))
    }
}

/// A kernel transfer reports the requested range and actual writes, never file contents.
pub struct FileTransfer {
    capture: Capture,
    remaining: u64,
}
impl FileTransfer {
    pub fn new(method: &str, target: &str, status: u16, length: u64) -> Option<Self> {
        let mut capture = Capture::begin(None, method, target, &[], "sendfile".into())?;
        capture.head(status, "", value!({"content-length":length.to_string()}));
        body::POOL
            .lock()
            .fail(&capture.req.id, "sendfile: metadata only");
        let mut transfer = Self {
            capture,
            remaining: length,
        };
        if length == 0 {
            transfer.sent(0);
        }
        Some(transfer)
    }
    pub fn sent(&mut self, bytes: usize) {
        self.remaining = self.remaining.saturating_sub(bytes as u64);
        self.capture.total += bytes as u64;
        self.capture.req.event(
            "dataReceived",
            value!({"dataLength":bytes,"encodedDataLength":bytes}),
        );
        if self.remaining == 0 && !self.capture.terminal {
            self.capture.terminal = true;
            self.capture.req.end(
                "loadingFinished",
                value!({"encodedDataLength":self.capture.total}),
            );
        }
    }
}

#[test]
fn http_fields_preserve_octets_and_repeated_names() {
    let fields = headers([("X-Raw", &[0x80, 0xff][..]), ("x-raw", &b"ok"[..])].into_iter());
    assert_eq!(fields.field("x-raw"), &value!("\u{80}ÿ\nok"));
}

#[test]
fn file_transfer_sent_saturates_when_bytes_exceed_initial_length() {
    let writer = Arc::new(Output::default());
    let net = Network::install(77, writer).unwrap();
    net.command("c1", "Network.enable", &value!({})).unwrap();
    let mut transfer = FileTransfer::new("GET", "http://localhost/f", 200, 4).unwrap();
    transfer.sent(10);
    assert_eq!(transfer.remaining, 0);
    assert_eq!(transfer.capture.total, 10);
    assert!(transfer.capture.terminal);
    transfer.sent(2);
    assert_eq!(transfer.remaining, 0);
    net.close();
}
