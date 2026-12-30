//! HTTP heads settle once. Only the request/response byte streams and the
//! listener use the stream kernel. A transfer owns one cancellable exchange.
#![forbid(unsafe_code)]
use crate::{Error, Result, OwnedBytes, Pinned, Promise, Scope, SysError};
use lith_core::kernel::StaticCompletion;
use lith_io::{http_client::{self, headers}, http_server, Reader, Stream, Writer};
use parking_lot::Mutex;
use std::sync::Arc;

// A thread can enter a different isolate later. The kernel validates the
// shutdown-aware lease on each checkout, including after address reuse.
// An immediate owns no managed allocation and roots no request or response.
fn client(scope: &Scope<'_>) -> Result<http_client::Pool> {
    thread_local! {
        static CLIENT: std::cell::RefCell<Option<(Pinned<crate::Any>, http_client::Pool)>> = const { std::cell::RefCell::new(None) };
    }
    CLIENT.with(|slot| {
        let mut slot = slot.borrow_mut();
        if let Some((owner, pool)) = slot.as_ref() {
            if owner.get(scope).is_ok() { return Ok(pool.clone()); }
        }
        let owner = scope.immediate(crate::Immediate::Undefined).pin()?;
        let pool = http_client::Pool::default();
        *slot = Some((owner, pool.clone()));
        Ok(pool)
    })
}

#[lith::record]
pub struct HttpResponseHead {
    status: u32,
    headers: OwnedBytes,
    bytes: Option<OwnedBytes>,
    /// A client of the inspector watches this request.
    watched: bool,
}

#[lith::class]
#[repr(C)]
pub struct HttpTransfer {
    /// Set while a client of the inspector watches the request.
    trace: Option<http_client::Watched>,
    request: Option<http_client::Request>,
    upload: Option<http_server::ResponseWriter>,
    reader: Arc<Mutex<Option<http_client::BodyReader>>>,
    cancel: http_server::CancellationToken,
}
lith_core::native_by_value!(HttpTransfer);
#[lith::methods]
impl HttpTransfer {
    pub fn upload(&mut self) -> Option<Writer> { self.upload.take().map(Writer::new) }
    pub fn cancel(&self) {
        self.cancel.cancel();
        self.reader.lock().take();
    }
    pub fn body(&self) -> Option<Reader> {
        self.reader.lock().take().map(Reader::new)
    }
    #[lith(receiver)]
    #[lith(record)]
    pub fn head(this: Pinned<HttpTransfer>, scope: &mut Scope<'_>, completion: StaticCompletion, redirect: u32) -> Result<Promise<HttpResponseHead>> {
        let (request, cancel, reader, watched) = this.get(scope)?.with_mut(scope, |t| {
            let mut request = t.request.take();
            if let Some(r) = &mut request {
                // One load and a branch that is not taken while no client watches.
                r.trace = http_client::Watched::begin(t.trace.take(), &r.method, &r.url, &r.headers, redirect);
                t.trace.clone_from(&r.trace);
            }
            (request, t.cancel.clone(), t.reader.clone(), t.trace.is_some())
        })?;
        let request = request.ok_or_else(|| Error::Message("request already sent".into()))?;
        let pool = client(scope)?;
        completion.record(scope, async move {
            let response = cancel.run_until_cancelled(pool.fetch(request)).await
                .ok_or_else(|| SysError::new("ECANCELED", "fetch", "request aborted"))?.map_err(SysError::from)?;
            let bytes = match response.body {
                http_client::Body::Empty => Some(OwnedBytes::from_vec(Vec::new())),
                http_client::Body::Bytes(bytes) => Some(OwnedBytes::from_vec(bytes.into())),
                http_client::Body::Stream(stream) => {
                    let mut slot = reader.lock();
                    if !cancel.is_cancelled() { *slot = Some(stream); }
                    None
                }
            };
            Ok(HttpResponseHead { status: response.status.into(), headers: OwnedBytes::from_vec(response.headers), bytes, watched })
        })
    }
}

fn file_interval(offset: f64, length: f64) -> Result<(u64, u64)> {
    if offset < 0.0 || length < 0.0 || offset.fract() != 0.0 || length.fract() != 0.0 || offset + length > 9007199254740991.0 {
        return Err(crate::SysError::new("EINVAL", "write", "invalid file range").into());
    }
    Ok((offset as u64, length as u64))
}

fn transfer(method: String, url: String, block: Vec<u8>, body: Option<http_server::Outgoing>, upload: Option<http_server::ResponseWriter>) -> Result<HttpTransfer> {
    let headers = headers::outbound(&block).map_err(SysError::from)?;
    Ok(HttpTransfer {
        request: Some(http_client::Request { method, url, headers, body, trace: None }),
        trace: None,
        upload,
        reader: Arc::default(),
        cancel: http_server::CancellationToken::new(),
    })
}

#[lith::class]
#[repr(C)]
pub struct HttpListener {
    #[lith(readonly)]
    pub port: u32,
    address: String,
    requests: Option<http_server::Requests>,
    drain: http_server::CancellationToken,
    tls: Option<http_server::Config>,
}
lith_core::native_by_value!(HttpListener);

#[lith::methods]
impl HttpListener {
    pub fn set_tls(&mut self, cert: String, key: String) -> Result<()> {
        let tls = self.tls.as_mut().ok_or_else(|| SysError::new("EINVAL", "setTls", "server started without TLS"))?;
        Ok(tls.set_tls(&cert, &key).map_err(SysError::from)?)
    }
    pub fn drain(&self) { self.drain.cancel(); }
    pub fn address(&self) -> String {
        self.address.clone()
    }
    /// The requests, once (cancelling the stream closes the listener and aborts the requests in progress).
    pub fn requests(&mut self) -> Option<Stream<HttpExchange>> {
        let requests = self.requests.take()?;
        Some(http_server::exchanges(requests, |exchange| HttpExchange { exchange }))
    }
}

#[lith::class]
#[repr(C)]
pub struct Http {}

#[lith::methods]
impl Http {
    pub fn fetch(method: String, url: String, block: Vec<u8>, body: Option<Vec<u8>>) -> Result<HttpTransfer> {
        transfer(method, url, block, body.map(Into::into), None)
    }

    pub fn fetch_stream(method: String, url: String, block: Vec<u8>) -> Result<HttpTransfer> {
        let (body, writer) = http_server::Outgoing::channel();
        transfer(method, url, block, Some(body), Some(writer))
    }

    pub fn fetch_file(method: String, url: String, block: Vec<u8>, path: String, offset: f64, length: f64) -> Result<HttpTransfer> {
        let (offset, length) = file_interval(offset, length)?;
        transfer(method, url, block, Some(http_server::Outgoing::file(path, offset, length)), None)
    }

    /// Binds a numeric IP and port (0: any free port); `connections` and `body` are limits (0: the defaults).
    pub fn listen(host: String, port: u32, connections: u32, body: f64, cert: Option<String>, key: Option<String>) -> std::result::Result<HttpListener, crate::SysError> {
        if !body.is_finite() || body < 0.0 || body.fract() != 0.0 || body > 9_007_199_254_740_991.0 {
            return Err(crate::SysError::new("EINVAL", "listen", "invalid body limit"));
        }
        let body = body as u64;
        let port = u16::try_from(port).map_err(|_| crate::SysError::new("EINVAL", "bind", "port must be in 0..65535"))?;
        let mut cfg = http_server::config(&host, port, connections, body).map_err(crate::SysError::from)?;
        let tls = match (cert, key) {
            (None, None) => None,
            (Some(cert), Some(key)) => {
                cfg.set_tls(&cert, &key).map_err(SysError::from)?;
                Some(cfg.clone())
            }
            _ => return Err(SysError::new("EINVAL", "listen", "TLS requires a certificate and key")),
        };
        let (address, requests) = http_server::listen(cfg).map_err(crate::SysError::from)?;
        Ok(HttpListener { tls, port: u32::from(address.port()), address: address.ip().to_string(), drain: requests.drain_token(), requests: Some(requests) })
    }
}

/// One request and its response.
#[lith::class]
#[repr(C)]
pub struct HttpExchange {
    exchange: http_server::Exchange,
}
lith_core::native_by_value!(HttpExchange);

#[lith::methods]
impl HttpExchange {
    pub fn method(&self) -> String {
        self.exchange.method.clone()
    }
    pub fn target(&self) -> String {
        self.exchange.target.clone()
    }
    pub fn headers(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.exchange.headers)
    }
    /// The request body as a byte stream with default reads of `chunk` bytes.
    pub fn body(&mut self, chunk: u32) -> Option<Reader> {
        let reader = match self.exchange.take_body() {
            http_server::RequestBody::Stream(reader) => Reader::new(reader),
            http_server::RequestBody::Bytes(bytes) => Reader::new(std::io::Cursor::new(bytes)),
            http_server::RequestBody::Empty => return None,
        };
        Some(reader.chunk_size(chunk as usize))
    }
    #[lith(receiver)]
    pub fn closed(this: Pinned<HttpExchange>, scope: &mut Scope<'_>, completion: StaticCompletion) -> Result<Promise<()>> {
        let wait = this.get(scope)?.with(scope, |x| x.exchange.closed().wait())?;
        completion.scalar(scope, async move { Ok(wait.await.map_err(SysError::from)?) })
    }
    /// Whether the connection has failed. Set before a read of the request body reports the same failure.
    pub fn failed(&self) -> bool {
        self.exchange.closed().error().is_some()
    }
    /// Send an already normalized file interval without crossing JS with body bytes.
    pub fn respond_file(
        &mut self,
        status: u32,
        block: Vec<u8>,
        path: String,
        offset: f64,
        length: f64,
    ) -> Result<()> {
        let status = u16::try_from(status).map_err(|_| crate::SysError::new("EINVAL", "write", "invalid status"))?;
        let (offset, length) = file_interval(offset, length)?;
        self.exchange.respond_file(status, headers::outbound(&block).map_err(SysError::from)?, path, offset, length)
            .map_err(crate::SysError::from)?;
        Ok(())
    }
    /// The response head with the whole body (`body`; required, and empty, for HEAD, 204, 205 and 304), or else a
    /// writer for the body. Closing the writer ends the response; aborting or dropping it aborts the connection.
    pub fn respond(
        &mut self,
        status: u32,
        block: Vec<u8>,
        body: Option<Vec<u8>>,
    ) -> Result<Option<Writer>> {
        let status = u16::try_from(status).map_err(|_| Error::Message("invalid response status or header count".into()))?;
        let headers = headers::response(&block, self.exchange.states_length(status)).map_err(SysError::from)?;
        let writer = self.exchange.respond(status, headers, body).map_err(crate::SysError::from)?;
        Ok(writer.map(Writer::new))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn header_block_preserves_pairs_and_rejects_truncation() {
        // Both positional lists have been retired. Preserve the original
        // round-trip and malformed pair coverage through the actual boundary.
        let mut block = b"\x02\x00\x01\x00\x01\x00\x00\x00a1\x01\x00\x01\x00\x00\x00b2".to_vec();
        let fields = headers::outbound(&block).unwrap();
        assert_eq!(fields.iter().map(|(k, v)| (k.as_str(), v.as_bytes())).collect::<Vec<_>>(), [("a", &b"1"[..]), ("b", &b"2"[..])]);
        block.pop();
        assert!(headers::outbound(&block).is_err());
    }
}

use http_server::websocket::{Event, Socket};

#[lith::class]
#[repr(C)]
pub struct WebSocketHandle { socket: Socket }
#[lith::class]
#[repr(C)]
pub struct WebSocketWrite { pending: Option<http_server::websocket::BinaryWrite> }
lith_core::native_by_value!(WebSocketHandle, WebSocketWrite);

#[lith::methods]
impl WebSocketWrite {
    pub fn finish(&mut self, bytes: Option<Vec<u8>>) {
        if let (Some(tx), Some(data)) = (self.pending.take(), bytes) { let _ = tx.send(data); }
    }
}

#[lith::record]
pub struct WebSocketEvent {
    kind: String,
    code: u32,
    text: String,
    bytes: Option<OwnedBytes>,
    clean: bool,
}

#[lith::methods]
impl Http {
    pub fn connect_web_socket(url: String, protocols: String) -> Result<WebSocketHandle> {
        Ok(WebSocketHandle { socket: Socket::connect(url, protocols).map_err(crate::SysError::from)? })
    }
}
#[lith::methods]
impl HttpExchange {
    pub fn commit_upgrade(&mut self, commit: bool) -> Result<()> {
        Ok(self.exchange.finish_upgrade(commit).map_err(crate::SysError::from)?)
    }
    pub fn upgrade_web_socket(&mut self, protocol: String, max_message: f64) -> Result<WebSocketHandle> {
        Ok(WebSocketHandle { socket: self.exchange.upgrade_web_socket(protocol, max_message as usize).map_err(crate::SysError::from)? })
    }
}
#[lith::methods]
impl WebSocketHandle {
    #[lith(receiver)]
    #[lith(record)]
    pub fn receive(this: Pinned<WebSocketHandle>, scope: &mut Scope<'_>, completion: StaticCompletion) -> Result<Promise<WebSocketEvent>> {
        let pending = this.get(scope)?.with(scope, |s| s.socket.receive())?;
        completion.record(scope, async move {
            let (kind, code, text, bytes, clean) = match pending.await.map_err(SysError::from)? {
                Event::Open(protocol) => ("open", 0, protocol, None, true),
                Event::Text(text) => ("message", 0, text, None, true),
                Event::Binary(data) => ("message", 0, String::new(), Some(OwnedBytes::from_vec(data)), true),
                Event::Close(code, reason, clean) => ("close", code.into(), reason, None, clean),
            };
            Ok(WebSocketEvent { kind: kind.into(), code, text, bytes, clean })
        })
    }
    pub fn reserve_binary(&self, length: f64) -> Result<WebSocketWrite> {
        let pending = self.socket.blob(length as usize).map_err(SysError::from)?;
        Ok(WebSocketWrite { pending: Some(pending) })
    }
    pub fn buffered_amount(&self) -> f64 { self.socket.buffered_amount() as f64 }
    pub fn closing(&self) -> bool { self.socket.closing() }
    pub fn send_text(&self, text: String) -> Result<()> { Ok(self.socket.text(text).map_err(crate::SysError::from)?) }
    pub fn send_binary(&self, bytes: Vec<u8>) -> Result<()> { Ok(self.socket.binary(bytes).map_err(crate::SysError::from)?) }
    pub fn close(&self, code: u32, reason: String) -> Result<()> {
        Ok(self.socket.close(code as u16, reason).map_err(crate::SysError::from)?)
    }
}
/// What std calls only for a request that a client of the inspector watches.
#[lith::methods]
impl Http {
    pub fn inspect_redirect(scope: &mut Scope<'_>, next: Pinned<HttpTransfer>, previous: Pinned<HttpTransfer>) -> Result<()> {
        let held = previous.get(scope)?.with_mut(scope, |t| t.trace.take())?;
        next.get(scope)?.with_mut(scope, |t| t.trace = held)?;
        Ok(())
    }
}

#[lith::methods]
impl HttpTransfer {
    pub fn inspect_reject(&self) {
        if let Some(watched) = &self.trace {
            watched.reject();
        }
    }
    pub fn inspect_event(&self, name: String, event_id: String, data: String) {
        if let Some(watched) = &self.trace {
            watched.event(name, event_id, data);
        }
    }
}
