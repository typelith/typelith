//! The transfer owns a redirect until std decides to follow or reject it.
//! After the last head, ownership moves to the stream, including on cancellation.
use super::*;
pub use lith_inspector::network::sse;
use lith_inspector::network::{self, Capture, Conditions};
use parking_lot::Mutex;
use std::sync::Arc;

#[derive(Default, Clone)]
pub struct Slot(Arc<Mutex<Option<Capture>>>);
impl Slot {
    pub fn take(&self) -> Option<Capture> {
        self.0.lock().take()
    }
    pub fn begin(&self, request: Option<&Request>, old: Option<Capture>, mode: String) -> String {
        let Some(r) = request else {
            return String::new();
        };
        let fields: Vec<_> = r.headers.iter().map(|(k, v)| (k.as_str().to_owned(), v.as_bytes().to_vec())).collect();
        let trace = Capture::begin(old, &r.method, &r.url, &fields, mode);
        let id = trace.as_ref().map(Capture::id).unwrap_or_default();
        *self.0.lock() = trace;
        id
    }
}
pub(super) struct Head {
    headers: lith_inspector::Value,
    reason: String,
}
impl Head {
    pub fn new(r: &hyper::Response<Incoming>) -> Self {
        let reason = r
            .extensions()
            .get::<hyper::ext::ReasonPhrase>()
            .map(|v| network::header_text(v.as_bytes()))
            .unwrap_or_else(|| r.status().canonical_reason().unwrap_or_default().into());
        Self {
            headers: network::headers(r.headers().iter().map(|(k, v)| (k.as_str(), v.as_bytes()))),
            reason,
        }
    }
}
pub(super) struct Stream {
    pub capture: Capture,
    pub delay: Option<Pin<Box<tokio::time::Sleep>>>,
}
impl Stream {
    pub fn ready(&mut self, cx: &mut Context<'_>, len: usize) -> Poll<()> {
        let rate = self.capture.conditions.download;
        if rate <= 0. {
            return Poll::Ready(());
        }
        self.delay
            .get_or_insert_with(|| Box::pin(tokio::time::sleep(Conditions::delay(rate, len))))
            .as_mut()
            .poll(cx)
    }
}

pub(super) async fn fetch(pool: &Pool, mut request: Request) -> Result<Response, NetError> {
    let slot = request.trace.clone();
    let Some(mut capture) = slot.take() else {
        return exchange(pool, request, Timeouts::default()).await;
    };
    let c = capture.conditions;
    if c.offline {
        capture.fail("net::ERR_INTERNET_DISCONNECTED");
        return Err(err("ENETUNREACH", "fetch", "", "Network offline"));
    }
    if !c.latency.is_zero() {
        tokio::time::sleep(c.latency).await
    }
    if let Some(body) = &mut request.body {
        body.throttle.rate = c.upload
    }
    let mut r = match exchange(pool, request, Timeouts::default()).await {
        Ok(r) => r,
        Err(e) => {
            capture.fail(&e.to_string());
            return Err(e);
        }
    };
    if capture.head(
        r.status,
        &r.head.reason,
        std::mem::replace(&mut r.head.headers, lith_inspector::Value::Null),
    ) {
        *slot.0.lock() = Some(capture);
        return Ok(r);
    }
    match &mut r.body {
        Body::Empty => capture.finish(),
        Body::Bytes(bytes) => {
            if c.download > 0. {
                tokio::time::sleep(Conditions::delay(c.download, bytes.len())).await
            }
            capture.data(bytes);
            capture.finish()
        }
        Body::Stream(reader) => {
            for early in &reader.0.early {
                capture.data(early)
            }
            reader.0.trace = Some(Stream {
                capture,
                delay: None,
            });
        }
    }
    Ok(r)
}
