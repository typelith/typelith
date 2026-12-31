//! Wayland clipboard through ext-data-control-v1 or its older form wlr-data-control (compositors that let a client manage
//! the selection without keyboard focus: wlroots, KDE Plasma, ...), on a connection and thread of its own. A compositor
//! without both (GNOME's Mutter, Weston) gives `open()` = `None`: the plain `wl_data_device` needs the serial of a focused surface's input event,
//! which only a window can supply, so those sessions use the X11 backend through Xwayland or have no system clipboard.
//! The event thread keeps the current selection's offer and its MIME list; a read hands the compositor one end of a socket
//! pair (`receive`) and reads the other end; a write keeps a data source alive and answers every `send` request from its data
//! until the compositor says `cancelled` (somebody else copied).
use super::mime;
use crate::clipboard::{Backend, Content, Error, Kind, LARGEST};
use std::collections::HashMap;
use rustix::event::{poll, PollFd, PollFlags, Timespec};
use rustix::io::Errno;
use std::os::fd::{AsFd, OwnedFd};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use parking_lot::Mutex;
use std::time::{Duration, Instant};
use wayland_client::backend::{smallvec::smallvec, protocol::{Argument, Message}, ObjectId};
use wayland_client::globals::{registry_queue_init, GlobalList, GlobalListContents};
use wayland_client::protocol::{wl_registry, wl_seat};
use wayland_client::{delegate_noop, event_created_child, Connection, Dispatch, Proxy, QueueHandle};
use wayland_protocols::ext::data_control::v1::client::{
    ext_data_control_device_v1 as device, ext_data_control_manager_v1 as manager, ext_data_control_offer_v1 as offer,
    ext_data_control_source_v1 as source,
};

const TIMEOUT: Duration = Duration::from_millis(2500);

/// A reader of our data that takes nothing for this long has given up.
const STALLED: Duration = Duration::from_secs(30);

fn ready(fd: &impl AsFd, events: PollFlags, until: Instant) -> bool {
    loop {
        let left = until.saturating_duration_since(Instant::now());
        let left = Timespec { tv_sec: left.as_secs() as _, tv_nsec: left.subsec_nanos() as _ };
        match poll(&mut [PollFd::new(fd, events)], Some(&left)) {
            Err(Errno::INTR) => {}
            r => return r.is_ok_and(|n| n > 0),
        }
    }
}

/// Everything up to the writer's close, or `None` when that takes longer than `limit`. More than `LARGEST` is an error.
fn receive(from: &impl AsFd, limit: Duration) -> std::io::Result<Option<Vec<u8>>> {
    if let Ok(flags) = rustix::fs::fcntl_getfl(from) {
        let _ = rustix::fs::fcntl_setfl(from, flags | rustix::fs::OFlags::NONBLOCK);
    }
    let (until, mut bytes, mut chunk) = (Instant::now() + limit, Vec::new(), vec![0; 1 << 16]);
    while ready(from, PollFlags::IN, until) {
        match rustix::io::read(from, &mut chunk[..]) {
            Ok(0) => return Ok(Some(bytes)),
            Ok(n) if bytes.len() + n > LARGEST => return Err(std::io::Error::other("the clipboard holds too much")),
            Ok(n) => bytes.extend_from_slice(&chunk[..n]),
            Err(Errno::INTR | Errno::AGAIN) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(None)
}

/// Writes `data` unless the reader goes away or takes nothing for `stalled`.
fn send(to: OwnedFd, mut data: &[u8], stalled: Duration) {
    let Ok(flags) = rustix::fs::fcntl_getfl(&to) else { return };
    let _ = rustix::fs::fcntl_setfl(&to, flags | rustix::fs::OFlags::NONBLOCK);
    while !data.is_empty() && ready(&to, PollFlags::OUT, Instant::now() + stalled) {
        match rustix::io::write(&to, data) {
            Ok(n) => data = &data[n..],
            Err(Errno::INTR | Errno::AGAIN) => {}
            Err(_) => return,
        }
    }
}

fn fail<E: std::fmt::Display>(e: E) -> Error {
    Error::Failed(e.to_string())
}

#[derive(Default)]
struct Selection {
    offer: Option<offer::ExtDataControlOfferV1>,
    mimes: Vec<String>,
}

impl Drop for Selection {
    fn drop(&mut self) {
        if let Some(offer) = self.offer.take() {
            offer.destroy();
        }
    }
}

/// What one data source serves; it goes with the source.
type Offers = Vec<(String, Arc<Vec<u8>>)>;
/// The data source of our last write, until the compositor cancels it (somebody else copied).
type Source = Arc<Mutex<Option<source::ExtDataControlSourceV1>>>;

fn source_offers(content: &Content) -> Offers {
    mime::offers(content).into_iter().map(|(n, b)| (n.to_string(), Arc::new(b))).collect()
}

enum Snapshot {
    Local(Arc<Vec<u8>>),
    Remote(offer::ExtDataControlOfferV1, &'static str),
}

impl Selection {
    fn snapshot(&self, local: Option<&Offers>, kind: Kind) -> Option<Snapshot> {
        let names = mime::names(kind);
        // The selection event can still be in flight when Writer hands the clipboard over.
        // While we own it, even a missing format is decided by what this source serves.
        if let Some(offers) = local {
            return offers.iter().find(|(m, _)| names.contains(&m.as_str())).map(|(_, data)| Snapshot::Local(data.clone()));
        }
        let &name = names.iter().find(|n| self.mimes.iter().any(|m| m == **n))?;
        Some(Snapshot::Remote(self.offer.clone()?, name))
    }
}

struct State {
    /// MIME types announced per offer object, until the device says which one is the selection.
    pending: HashMap<u32, Vec<String>>,
    selection: Arc<Mutex<Selection>>,
    source: Source,
    dead: Arc<AtomicBool>,
}

pub(in crate::linux) struct Wayland {
    conn: Connection,
    qh: QueueHandle<State>,
    manager: manager::ExtDataControlManagerV1,
    device: device::ExtDataControlDeviceV1,
    selection: Arc<Mutex<Selection>>,
    source: Source,
    dead: Arc<AtomicBool>,
}

/// ext-data-control is wlr-data-control under other names: the same messages in the same order. wlroots before 0.19 has the old one
/// alone (Sway of Ubuntu 24.04), so it is bound by its own name and spoken to as the new one.
fn data_control(conn: &Connection, globals: &GlobalList, qh: &QueueHandle<State>) -> Option<manager::ExtDataControlManagerV1> {
    if let Ok(manager) = globals.bind(qh, 1..=1, ()) { return Some(manager); }
    const WLR: &std::ffi::CStr = c"zwlr_data_control_manager_v1";
    let name = globals.contents().with_list(|all| all.iter().find(|g| g.interface.as_bytes() == WLR.to_bytes()).map(|g| g.name))?;
    let bind = Message {
        sender_id: globals.registry().id(),
        opcode: wl_registry::REQ_BIND_OPCODE,
        args: smallvec![Argument::Uint(name), Argument::Str(Some(Box::new(WLR.into()))), Argument::Uint(1), Argument::NewId(ObjectId::null())],
    };
    let data = qh.make_data::<manager::ExtDataControlManagerV1, ()>(());
    let id = conn.backend().send_request(bind, Some(data), Some((manager::ExtDataControlManagerV1::interface(), 1))).ok()?;
    manager::ExtDataControlManagerV1::from_id(conn, id).ok()
}

pub(super) fn open() -> Option<Wayland> {
    let conn = Connection::connect_to_env().ok()?;
    let (globals, mut queue) = registry_queue_init::<State>(&conn).ok()?;
    let qh = queue.handle();
    let manager = data_control(&conn, &globals, &qh)?;
    let seat: wl_seat::WlSeat = globals.bind(&qh, 1..=1, ()).ok()?;
    let device = manager.get_data_device(&seat, &qh, ());
    let selection = Arc::new(Mutex::new(Selection::default()));
    let source = Source::default();
    let dead = Arc::new(AtomicBool::new(false));
    let mut state = State { pending: HashMap::new(), selection: selection.clone(), source: source.clone(), dead: dead.clone() };
    // the device announces the current selection right after it is created
    queue.roundtrip(&mut state).ok()?;
    queue.roundtrip(&mut state).ok()?;
    let thread_dead = dead.clone();
    std::thread::Builder::new()
        .name("lith-clipboard-wayland".into())
        .spawn(move || {
            while queue.blocking_dispatch(&mut state).is_ok() {}
            thread_dead.store(true, Ordering::Release);
        })
        .ok()?;
    Some(Wayland { conn, qh, manager, device, selection, source, dead })
}

impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for State {
    fn event(_: &mut Self, _: &wl_registry::WlRegistry, _: wl_registry::Event, _: &GlobalListContents, _: &Connection, _: &QueueHandle<Self>) {}
}
delegate_noop!(State: ignore wl_seat::WlSeat);
delegate_noop!(State: manager::ExtDataControlManagerV1);

impl Dispatch<device::ExtDataControlDeviceV1, ()> for State {
    fn event(s: &mut Self, _: &device::ExtDataControlDeviceV1, e: device::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        match e {
            device::Event::DataOffer { id } => {
                s.pending.insert(id.id().protocol_id(), Vec::new());
            }
            device::Event::Selection { id } => {
                let mimes = id.as_ref().and_then(|o| s.pending.remove(&o.id().protocol_id())).unwrap_or_default();
                *s.selection.lock() = Selection { offer: id, mimes };
            }
            // not read here, but every text selected on the desktop makes an offer
            device::Event::PrimarySelection { id: Some(offer) } => {
                s.pending.remove(&offer.id().protocol_id());
                offer.destroy();
            }
            device::Event::Finished => s.dead.store(true, Ordering::Release),
            _ => {}
        }
    }
    event_created_child!(State, device::ExtDataControlDeviceV1, [
        device::EVT_DATA_OFFER_OPCODE => (offer::ExtDataControlOfferV1, ()),
    ]);
}

impl Dispatch<offer::ExtDataControlOfferV1, ()> for State {
    fn event(s: &mut Self, o: &offer::ExtDataControlOfferV1, e: offer::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let offer::Event::Offer { mime_type } = e {
            s.pending.entry(o.id().protocol_id()).or_default().push(mime_type);
        }
    }
}

impl Dispatch<source::ExtDataControlSourceV1, Offers> for State {
    fn event(s: &mut Self, source: &source::ExtDataControlSourceV1, e: source::Event, offers: &Offers, _: &Connection, _: &QueueHandle<Self>) {
        match e {
            source::Event::Send { mime_type, fd } => {
                let data = offers.iter().find(|(m, _)| *m == mime_type).map(|(_, d)| d.clone());
                // the reader may be slow: never write on the event thread
                std::thread::spawn(move || {
                    if let Some(d) = data {
                        send(fd, &d, STALLED);
                    }
                });
            }
            source::Event::Cancelled => {
                s.source.lock().take_if(|current| &*current == source);
                source.destroy();
            }
            _ => {}
        }
    }
}

impl Wayland {
    fn alive(&self) -> Result<(), Error> {
        if self.dead.load(Ordering::Acquire) { Err(Error::Failed("the Wayland connection is gone".into())) } else { Ok(()) }
    }

    fn snapshot(&self, kind: Kind) -> Result<Option<Snapshot>, Error> {
        self.alive()?;
        let source = self.source.lock();
        let local = source.as_ref().and_then(|s| s.data::<Offers>());
        Ok(self.selection.lock().snapshot(local, kind))
    }
}

impl Backend for Wayland {
    fn name(&self) -> &'static str {
        "wayland"
    }

    fn has(&self, kind: Kind) -> Result<bool, Error> {
        Ok(self.snapshot(kind)?.is_some())
    }

    fn read(&self, kind: Kind) -> Result<Option<Vec<u8>>, Error> {
        let (offer, name) = match self.snapshot(kind)? {
            None => return Ok(None),
            Some(Snapshot::Local(data)) => {
                if data.len() > LARGEST { return Err(Error::Failed("the clipboard holds too much".into())); }
                let bytes = (*data).clone();
                return Ok(if kind == Kind::Url { mime::first_uri(bytes) } else { Some(bytes) });
            }
            Some(Snapshot::Remote(offer, name)) => (offer, name),
        };
        let (ours, theirs) = std::io::pipe().map_err(fail)?;
        let theirs = OwnedFd::from(theirs);
        offer.receive(name.to_string(), theirs.as_fd());
        self.conn.flush().map_err(fail)?;
        // the compositor has its copy of the write end: ours going away leaves it the only writer, and its close is our end of file
        drop(theirs);
        let bytes = receive(&ours, TIMEOUT)
            .map_err(|e| Error::Failed(format!("reading the selection: {e}")))?
            .ok_or_else(|| Error::Failed("the clipboard owner did not finish writing".into()))?;
        Ok(if kind == Kind::Url { mime::first_uri(bytes) } else { Some(mime::to_utf8(name, bytes)) })
    }

    fn write(&self, content: &Content) -> Result<(), Error> {
        self.alive()?;
        let offers = source_offers(content);
        let names: Vec<String> = offers.iter().map(|(n, _)| n.clone()).collect();
        let source = self.manager.create_data_source(&self.qh, offers);
        for name in names {
            source.offer(name);
        }
        let old = self.source.lock().replace(source.clone());
        self.device.set_selection(Some(&source));
        if let Some(old) = old {
            old.destroy();
        }
        self.conn.flush().map_err(fail)?;
        Ok(())
    }

    fn owns(&self) -> bool {
        self.alive().is_ok() && self.source.lock().is_some()
    }

    fn clear(&self) -> Result<(), Error> {
        self.alive()?;
        self.device.set_selection(None);
        // the compositor does not echo our own clear back to us
        *self.selection.lock() = Selection::default();
        if let Some(old) = self.source.lock().take() {
            old.destroy();
        }
        self.conn.flush().map_err(fail)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    #[test]
    fn a_copy_is_readable_before_its_selection_event() {
        let sel = Selection::default();
        let content = Content { text: Some("A".into()), html: Some("<b>A</b>".into()), png: Some(vec![1, 2]), ..Default::default() };
        let offers = source_offers(&content);
        let formats: [(Kind, &[u8]); 3] = [(Kind::Text, b"A"), (Kind::Html, b"<b>A</b>"), (Kind::Png, &[1, 2])];
        for (kind, expected) in formats {
            let Some(Snapshot::Local(data)) = sel.snapshot(Some(&offers), kind) else { panic!("missing {kind:?}") };
            assert_eq!(data.as_slice(), expected);
            assert!(sel.snapshot(None, kind).is_none(), "the source was cancelled");
        }
    }

    #[test]
    fn a_pipe_whose_other_end_does_nothing_is_given_up() {
        let short = Duration::from_millis(50);
        let (ours, mut theirs) = std::io::pipe().unwrap();
        theirs.write_all(b"half").unwrap();
        assert_eq!(receive(&ours, short).unwrap(), None);
        drop(ours);
        assert!(theirs.write_all(b"x").is_err(), "nobody holds the reading end");

        let (mut theirs, ours) = std::io::pipe().unwrap();
        send(ours.into(), &vec![1; 1 << 20], short);
        let mut got = Vec::new();
        std::io::Read::read_to_end(&mut theirs, &mut got).unwrap(); // ends: our end is closed
        assert!(!got.is_empty() && got.len() < 1 << 20);
    }

    #[test]
    fn data_larger_than_a_pipe_arrives_whole() {
        let data: Vec<u8> = (0..3 << 20).map(|i| (i * 31 % 251) as u8).collect();
        let (ours, theirs) = std::io::pipe().unwrap();
        let copy = data.clone();
        let writer = std::thread::spawn(move || send(theirs.into(), &copy, STALLED));
        assert_eq!(receive(&ours, TIMEOUT).unwrap(), Some(data));
        writer.join().unwrap();
    }
}
