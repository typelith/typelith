//! Where a debugger hangs into the network of a program. Every transport holds at most one probe in a nullable slot and calls
//! it behind one branch. A program without a debugger has no table, and while no client watches, no slot is filled and
//! nothing is copied for one.
use std::{sync::atomic::{AtomicBool, Ordering}, sync::Arc, sync::OnceLock, time::Duration};

use hyper::{body::Incoming, HeaderMap};
use parking_lot::Mutex;

/// The one table of a debugger: what makes the probes.
pub struct Probes {
    /// True once a client has enabled the network domain. No probe is asked for before that.
    pub(crate) watched: &'static AtomicBool,
    /// A request of `fetch` that is about to be sent.
    pub(crate) request: fn(&RequestParts<'_>) -> Option<Box<dyn RequestProbe>>,
    pub(crate) socket: fn(&SocketParts<'_>) -> Option<Arc<dyn SocketProbe>>,
    /// A file that answers a request of a server.
    pub(crate) file: fn(&FileParts<'_>) -> Option<Box<dyn FileProbe>>,
}

static PROBES: OnceLock<&'static Probes> = OnceLock::new();

/// Before `main` runs any of the program. What exists already does not see a table that comes later.
pub fn register(probes: &'static Probes) {
    assert!(PROBES.set(probes).is_ok(), "lith-io: a debugger is registered already");
}
/// The table, while a client watches the network.
#[inline]
pub(crate) fn table() -> Option<&'static Probes> {
    // Both kinds of the runtime are built from this source still. The one with the debugger has it from the start.
    #[cfg(lith_inspect)]
    PROBES.get_or_init(|| &crate::inspect::PROBES);
    PROBES.get().copied().filter(|p| p.watched.load(Ordering::Relaxed))
}

#[cfg_attr(not(lith_inspect), allow(dead_code))]
pub(crate) struct RequestParts<'a> {
    pub method: &'a str,
    pub url: &'a str,
    pub headers: &'a HeaderMap,
    /// What `fetch` does with a redirect: [`REDIRECT_MANUAL`], [`REDIRECT_FOLLOW`] or [`REDIRECT_ERROR`].
    pub redirect: u32,
}
pub const REDIRECT_MANUAL: u32 = 0;
pub const REDIRECT_FOLLOW: u32 = 1;
pub const REDIRECT_ERROR: u32 = 2;

#[cfg_attr(not(lith_inspect), allow(dead_code))]
pub(crate) struct SocketParts<'a> {
    pub url: &'a str,
    pub headers: &'a HeaderMap,
    pub client: bool,
}
#[cfg_attr(not(lith_inspect), allow(dead_code))]
pub(crate) struct FileParts<'a> {
    pub method: &'a str,
    pub target: &'a str,
    pub status: u16,
    pub length: u64,
}

/// Dropping a probe reports a request that was canceled.
pub(crate) trait RequestProbe: Send {
    /// The latency to add and the upload rate to keep, 0 for none. None: the client has the network off.
    fn before(&mut self) -> Option<(Duration, f64)>;
    /// True: the head is a redirect that std has yet to follow or reject, and the probe waits for that.
    fn head(&mut self, response: &hyper::Response<Incoming>) -> bool;
    fn data(&mut self, bytes: &[u8]);
    /// How long `len` bytes of the response are held back.
    fn delay(&self, len: usize) -> Duration;
    fn finish(self: Box<Self>);
    fn fail(self: Box<Self>, error: &str);
    /// Reports the events of an `EventSource` that reads this response: their type, id and data.
    fn events(&self) -> Events;
    /// The next hop of the same request.
    fn redirect(self: Box<Self>, parts: &RequestParts<'_>) -> Option<Box<dyn RequestProbe>>;
}
pub(crate) type Events = Box<dyn Fn(String, String, String) + Send>;

pub(crate) trait SocketProbe: Send + Sync {
    /// The latency to add before connecting. None: the client has the network off.
    fn start(&self) -> Option<Duration>;
    fn opened(&self, headers: &HeaderMap);
    /// How long a message of `len` bytes is held back.
    fn delay(&self, sent: bool, len: usize) -> Duration;
    /// A complete message, after it left or before the program gets it.
    fn message(&self, sent: bool, binary: bool, bytes: &[u8]);
}

pub(crate) trait FileProbe: Send {
    /// Bytes of the file that the connection took.
    fn sent(&mut self, bytes: usize);
}

/// The probe of one request and of its redirects, shared by the native transfer and the exchange. It exists only while a
/// client watches.
#[derive(Default)]
pub struct Watch {
    pub(crate) probe: Option<Box<dyn RequestProbe>>,
    events: Option<Events>,
}
#[derive(Clone)]
pub struct Watched(Arc<Mutex<Watch>>);
impl Watched {
    #[inline]
    pub fn begin(previous: Option<Self>, method: &str, url: &str, headers: &HeaderMap, redirect: u32) -> Option<Self> {
        let table = table()?;
        Self::make(table, previous, &RequestParts { method, url, headers, redirect })
    }
    #[cold]
    fn make(table: &Probes, previous: Option<Self>, parts: &RequestParts<'_>) -> Option<Self> {
        let probe = match previous.and_then(|w| w.take()) {
            Some(probe) => probe.redirect(parts),
            None => (table.request)(parts),
        }?;
        let events = Some(probe.events());
        Some(Self(Arc::new(Mutex::new(Watch { probe: Some(probe), events }))))
    }
    pub(crate) fn take(&self) -> Option<Box<dyn RequestProbe>> {
        self.0.lock().probe.take()
    }
    pub(crate) fn put(&self, probe: Box<dyn RequestProbe>) {
        self.0.lock().probe = Some(probe);
    }
    /// The redirect that waits is not followed.
    pub fn reject(&self) {
        if let Some(probe) = self.take() {
            probe.fail("Redirect rejected");
        }
    }
    pub fn event(&self, name: String, id: String, data: String) {
        if let Some(events) = &self.0.lock().events {
            events(name, id, data);
        }
    }
}
