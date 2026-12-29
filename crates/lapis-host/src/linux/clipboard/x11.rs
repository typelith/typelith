//! The X11 CLIPBOARD selection (ICCCM §2) on a connection and thread of its own: a hidden window owns the selection while
//! the program has something to offer and answers `SelectionRequest`s (TARGETS, each offered format, INCR for big ones);
//! reads ask the current owner through `ConvertSelection` and take the answer from the window's property (INCR included).
//! One connection is shared by the event thread and the callers (x11rb's `RustConnection` is thread safe); a caller waits
//! on a channel the event thread feeds with `SelectionNotify` and `PropertyNotify`.
use super::mime;
use crate::clipboard::{Backend, Content, Error, Kind, LARGEST};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Arc;
use parking_lot::Mutex;
use std::time::{Duration, Instant};
use x11rb::connection::{Connection, RequestConnection as _};
use x11rb::protocol::xproto::{
    Atom, AtomEnum, ChangeWindowAttributesAux, ConnectionExt as _, CreateWindowAux, EventMask, PropMode, Property,
    SelectionNotifyEvent, SelectionRequestEvent, Window, WindowClass, SELECTION_NOTIFY_EVENT,
};
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;
use x11rb::{CURRENT_TIME, NONE};

/// How long a read waits for the owner's answer, and for each chunk of a big one (a hung owner must not hang a UI thread for ever).
const TIMEOUT: Duration = Duration::from_millis(2500);
const INCR_IDLE: Duration = Duration::from_secs(30);

fn fail<E: std::fmt::Display>(e: E) -> Error {
    Error::Failed(e.to_string())
}

/// What the event thread tells a waiting reader.
enum Wake {
    /// `SelectionNotify`: the owner's answer (`property == NONE`: refused or nobody owns the selection).
    Notify { target: Atom, property: Atom },
    /// The property of our window got a new value (an INCR chunk).
    Chunk(Atom),
}

/// One INCR transfer to a requestor, advanced each time it deletes the property.
struct Transfer {
    requestor: Window,
    property: Atom,
    target: Atom,
    data: Arc<Vec<u8>>,
    sent: usize,
    last_progress: Instant,
}

#[derive(Default)]
struct Owned {
    offers: Vec<(Atom, Arc<Vec<u8>>)>,
    transfers: Vec<Transfer>,
}

impl Owned {
    fn expire(&mut self, now: Instant) {
        self.transfers.retain(|t| now.duration_since(t.last_progress) <= INCR_IDLE);
    }
}

struct Shared {
    conn: RustConnection,
    win: Window,
    clipboard: Atom,
    targets: Atom,
    incr: Atom,
    prop: Atom,
    atoms: Mutex<HashMap<String, Atom>>,
    owned: Mutex<Owned>,
    reading: Mutex<()>,
    waiter: Mutex<Option<(Window, Sender<Wake>)>>,
    limit: usize,
    dead: AtomicBool,
}

pub(in crate::linux) struct X11(Arc<Shared>);

fn hidden_window(conn: &RustConnection, parent: Window) -> Result<Window, Error> {
    let win = conn.generate_id().map_err(fail)?;
    conn.create_window(
        0, win, parent, 0, 0, 1, 1, 0, WindowClass::INPUT_OUTPUT, 0,
        &CreateWindowAux::new().event_mask(EventMask::PROPERTY_CHANGE),
    ).map_err(fail)?;
    Ok(win)
}

pub(super) fn open() -> Option<X11> {
    let (conn, screen) = RustConnection::connect(None).ok()?;
    let root = conn.setup().roots[screen].root;
    let win = hidden_window(&conn, root).ok()?;
    let intern = |name: &str| conn.intern_atom(false, name.as_bytes()).ok()?.reply().ok().map(|r| r.atom);
    let (clipboard, targets, incr, prop) = (intern("CLIPBOARD")?, intern("TARGETS")?, intern("INCR")?, intern("LITH_CLIPBOARD")?);
    let limit = (conn.maximum_request_bytes() / 4).clamp(4096, 1 << 18);
    let shared = Arc::new(Shared {
        win,
        clipboard,
        targets,
        incr,
        prop,
        limit,
        conn,
        atoms: Mutex::default(),
        owned: Mutex::default(),
        reading: Mutex::new(()),
        waiter: Mutex::new(None),
        dead: AtomicBool::new(false),
    });
    shared.conn.flush().ok()?;
    let thread = shared.clone();
    std::thread::Builder::new().name("lith-clipboard-x11".into()).spawn(move || thread.run()).ok()?;
    Some(X11(shared))
}

impl Shared {
    // Stalled transfers keep their bytes until the next owner event, write or clear.
    fn owned(&self) -> parking_lot::MutexGuard<'_, Owned> {
        let mut owned = self.owned.lock();
        owned.expire(Instant::now());
        owned
    }

    fn atom(&self, name: &str) -> Result<Atom, Error> {
        if let Some(a) = self.atoms.lock().get(name) {
            return Ok(*a);
        }
        let a = self.conn.intern_atom(false, name.as_bytes()).map_err(fail)?.reply().map_err(fail)?.atom;
        self.atoms.lock().insert(name.to_string(), a);
        Ok(a)
    }

    fn alive(&self) -> Result<(), Error> {
        if self.dead.load(Ordering::Acquire) { Err(Error::Failed("the X connection is gone".into())) } else { Ok(()) }
    }

    fn owner(&self) -> Result<Window, Error> {
        Ok(self.conn.get_selection_owner(self.clipboard).map_err(fail)?.reply().map_err(fail)?.owner)
    }

    // ---- the event thread: the owner side and the wake-ups of readers ----

    fn run(&self) {
        while let Ok(event) = self.conn.wait_for_event() {
            match event {
                Event::SelectionRequest(e) if e.selection == self.clipboard => {
                    let _ = self.serve(&e);
                    let _ = self.conn.flush();
                }
                Event::SelectionClear(e) if e.selection == self.clipboard => {
                    let mut owned = self.owned();
                    // it may tell of an owner before our own last `write`
                    if self.owner().is_ok_and(|w| w != self.win) {
                        owned.offers.clear();
                    }
                }
                Event::DestroyNotify(e) => self.owned().transfers.retain(|t| t.requestor != e.window),
                Event::SelectionNotify(e) => self.wake(e.requestor, Wake::Notify { target: e.target, property: e.property }),
                Event::PropertyNotify(e) if e.state == Property::NEW_VALUE => self.wake(e.window, Wake::Chunk(e.atom)),
                Event::PropertyNotify(e) if e.state == Property::DELETE => {
                    let _ = self.advance(e.window, e.atom);
                    let _ = self.conn.flush();
                }
                _ => {}
            }
        }
        self.dead.store(true, Ordering::Release);
        self.wake(NONE, Wake::Notify { target: NONE, property: NONE });
    }

    fn wake(&self, window: Window, w: Wake) {
        if let Some((requestor, tx)) = self.waiter.lock().as_ref() {
            if window == NONE || window == *requestor {
                let _ = tx.send(w);
            }
        }
    }

    /// Answers one `SelectionRequest`: the property it names gets the data (or INCR), then the requestor is told.
    fn serve(&self, e: &SelectionRequestEvent) -> Result<(), Error> {
        let property = if e.property == NONE { e.target } else { e.property };
        let answered = self.fill(e, property)?;
        let reply = SelectionNotifyEvent {
            response_type: SELECTION_NOTIFY_EVENT, sequence: 0, time: e.time, requestor: e.requestor, selection: e.selection,
            target: e.target, property: if answered { property } else { NONE },
        };
        self.conn.send_event(false, e.requestor, EventMask::NO_EVENT, reply).map_err(fail)?;
        Ok(())
    }

    fn fill(&self, e: &SelectionRequestEvent, property: Atom) -> Result<bool, Error> {
        let mut owned = self.owned();
        if owned.offers.is_empty() {
            return Ok(false);
        }
        if e.target == self.targets {
            let mut list = vec![self.targets];
            list.extend(owned.offers.iter().map(|(a, _)| *a));
            self.conn.change_property32(PropMode::REPLACE, e.requestor, property, AtomEnum::ATOM, &list).map_err(fail)?;
            return Ok(true);
        }
        let Some((_, data)) = owned.offers.iter().find(|(a, _)| *a == e.target).cloned() else { return Ok(false) };
        if data.len() <= self.limit {
            self.conn.change_property8(PropMode::REPLACE, e.requestor, property, e.target, &data).map_err(fail)?;
            return Ok(true);
        }
        // INCR: announce the size, then one chunk per deletion of the property by the requestor
        self.conn
            .change_window_attributes(e.requestor, &ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE | EventMask::STRUCTURE_NOTIFY))
            .map_err(fail)?;
        self.conn.change_property32(PropMode::REPLACE, e.requestor, property, self.incr, &[data.len().min(u32::MAX as usize) as u32]).map_err(fail)?;
        owned.transfers.retain(|t| !(t.requestor == e.requestor && t.property == property));
        owned.transfers.push(Transfer { requestor: e.requestor, property, target: e.target, data, sent: 0, last_progress: Instant::now() });
        Ok(true)
    }

    /// The requestor deleted `property`: the next INCR chunk (an empty one ends the transfer).
    fn advance(&self, window: Window, property: Atom) -> Result<(), Error> {
        let mut owned = self.owned();
        let Some(i) = owned.transfers.iter().position(|t| t.requestor == window && t.property == property) else { return Ok(()) };
        let t = &mut owned.transfers[i];
        let end = (t.sent + self.limit).min(t.data.len());
        self.conn.change_property8(PropMode::REPLACE, window, property, t.target, &t.data[t.sent..end]).map_err(fail)?;
        if t.sent == end {
            owned.transfers.remove(i);
        } else {
            t.sent = end;
            t.last_progress = Instant::now();
        }
        Ok(())
    }

    // ---- the reader side ----

    /// Asks the owner for `target`; `None` when nobody owns the selection or the owner refuses it.
    fn convert(&self, target: Atom) -> Result<Option<Vec<u8>>, Error> {
        self.alive()?;
        let _one_at_a_time = self.reading.lock();
        // A requestor lives for one conversion. Destroying it cancels INCR without asking for another chunk
        // or giving a late answer a way to reach the next reader. The selection owner window stays alive.
        let window = hidden_window(&self.conn, self.win)?;
        let (tx, rx) = channel();
        *self.waiter.lock() = Some((window, tx));
        let result = self.convert_with(window, target, &rx);
        *self.waiter.lock() = None;
        if result.is_err() {
            self.owned().transfers.retain(|t| t.requestor != window);
        }
        self.conn.destroy_window(window).map_err(fail)?;
        self.conn.flush().map_err(fail)?;
        result
    }

    fn convert_with(&self, window: Window, target: Atom, rx: &std::sync::mpsc::Receiver<Wake>) -> Result<Option<Vec<u8>>, Error> {
        let mut deadline = Instant::now() + TIMEOUT;
        let wait = |deadline: Instant| rx.recv_timeout(deadline.saturating_duration_since(Instant::now()));
        self.conn.convert_selection(window, self.clipboard, target, self.prop, CURRENT_TIME).map_err(fail)?;
        self.conn.flush().map_err(fail)?;
        loop {
            match wait(deadline) {
                Ok(Wake::Notify { target: t, property }) if t == target || t == NONE => {
                    if property == NONE {
                        self.alive()?;
                        return Ok(None);
                    }
                    break;
                }
                Ok(_) => {}
                Err(RecvTimeoutError::Timeout) => return Err(Error::Failed("the clipboard owner did not answer".into())),
                Err(RecvTimeoutError::Disconnected) => return Err(Error::Failed("the clipboard wait was dropped".into())),
            }
        }
        let mut data = Vec::new();
        let kind = self.take_property(window, &mut data)?;
        if kind != self.incr {
            return Ok(Some(data));
        }
        // INCR: the property was deleted by the read above, which asks the owner for the first chunk; each chunk is a new value
        data.clear();
        deadline = Instant::now() + TIMEOUT;
        loop {
            match wait(deadline) {
                Ok(Wake::Chunk(p)) if p == self.prop => {
                    let before = data.len();
                    self.take_property(window, &mut data)?;
                    if data.len() == before {
                        return Ok(Some(data));
                    }
                    deadline = Instant::now() + TIMEOUT;
                }
                Ok(Wake::Notify { target: NONE, .. }) => return Err(Error::Failed("the X connection is gone".into())),
                Ok(_) => {}
                Err(RecvTimeoutError::Timeout) => return Err(Error::Failed("the clipboard owner stopped in the middle of a transfer".into())),
                Err(RecvTimeoutError::Disconnected) => return Err(Error::Failed("the clipboard wait was dropped".into())),
            }
        }
    }

    /// Append a property only within the remaining budget. Deletion acknowledges a complete, accepted chunk.
    fn take_property(&self, window: Window, out: &mut Vec<u8>) -> Result<Atom, Error> {
        let mut offset = 0u32;
        let kind = loop {
            let left = LARGEST - out.len();
            let words = u32::try_from(left.div_ceil(4).min(1 << 20)).map_err(fail)?;
            let r = self.conn.get_property(false, window, self.prop, AtomEnum::ANY, offset, words).map_err(fail)?.reply().map_err(fail)?;
            // INCR's first word gives a lower bound. Still check the actual size on every chunk.
            let minimum = if r.type_ == self.incr { r.value32().and_then(|mut v| v.next()).unwrap_or(0) } else { 0 };
            if r.value.len().saturating_add(usize::try_from(r.bytes_after).map_err(fail)?) > left
                || usize::try_from(minimum).map_err(fail)? > left
            {
                return Err(Error::Failed("the clipboard holds too much".into()));
            }
            offset += u32::try_from(r.value.len().div_ceil(4)).map_err(fail)?;
            out.extend_from_slice(&r.value);
            if r.bytes_after == 0 || r.value.is_empty() {
                break r.type_;
            }
        };
        self.conn.delete_property(window, self.prop).map_err(fail)?;
        self.conn.flush().map_err(fail)?;
        Ok(kind)
    }

    fn offered(&self) -> Result<Vec<Atom>, Error> {
        let Some(raw) = self.convert(self.targets)? else { return Ok(Vec::new()) };
        Ok(raw.as_chunks::<4>().0.iter().map(|c| u32::from_ne_bytes(*c)).collect())
    }
}

impl Backend for X11 {
    fn name(&self) -> &'static str {
        "x11"
    }

    fn has(&self, kind: Kind) -> Result<bool, Error> {
        let offered = self.0.offered()?;
        for name in mime::names(kind) {
            if offered.contains(&self.0.atom(name)?) {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn read(&self, kind: Kind) -> Result<Option<Vec<u8>>, Error> {
        let offered = self.0.offered()?;
        for name in mime::names(kind) {
            let atom = self.0.atom(name)?;
            if !offered.contains(&atom) {
                continue;
            }
            let Some(bytes) = self.0.convert(atom)? else { continue };
            let bytes = if kind == Kind::Url { mime::first_uri(bytes) } else { Some(mime::to_utf8(name, bytes)) };
            return Ok(bytes);
        }
        Ok(None)
    }

    fn write(&self, content: &Content) -> Result<(), Error> {
        self.0.alive()?;
        let mut offers = Vec::new();
        for (name, bytes) in mime::offers(content) {
            offers.push((self.0.atom(name)?, Arc::new(bytes)));
        }
        {
            // one step for the event thread, which asks who owns the selection under the same lock
            let mut owned = self.0.owned();
            owned.offers = offers;
            self.0.conn.set_selection_owner(self.0.win, self.0.clipboard, CURRENT_TIME).map_err(fail)?;
        }
        self.0.conn.flush().map_err(fail)?;
        if self.0.owner()? != self.0.win {
            return Err(Error::Failed("the X server did not make us the selection owner".into()));
        }
        Ok(())
    }

    fn owns(&self) -> bool {
        self.0.alive().is_ok() && self.0.owner().is_ok_and(|w| w == self.0.win)
    }

    fn clear(&self) -> Result<(), Error> {
        self.0.alive()?;
        self.0.owned().offers.clear();
        self.0.conn.set_selection_owner(NONE, self.0.clipboard, CURRENT_TIME).map_err(fail)?;
        // A round trip, as in `write`: a release still on its way would take the selection from a client that claims it next.
        self.0.owner()?;
        Ok(())
    }
}

#[test]
fn only_idle_transfers_release_their_data() {
    let start = Instant::now();
    let mut owned = Owned::default();
    for requestor in [1, 2] {
        owned.transfers.push(Transfer { requestor, property: 3, target: 4, data: Arc::new(vec![1, 2]), sent: 0, last_progress: start });
    }
    let old = Arc::downgrade(&owned.transfers[0].data);
    owned.expire(start + Duration::from_secs(30));
    assert_eq!(owned.transfers.len(), 2);
    owned.transfers[1].last_progress = start + Duration::from_secs(30);
    owned.expire(start + Duration::from_secs(31));
    assert!(old.upgrade().is_none());
    assert_eq!(owned.transfers.len(), 1);
    assert_eq!(owned.transfers[0].requestor, 2);
}
