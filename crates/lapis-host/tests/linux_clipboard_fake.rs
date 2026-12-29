//! The X11 clipboard backend against the in-process X server of `support/xserver.rs`, with a second client that is slow or
//! late on purpose (LX-17). `linux_clipboard.rs` keeps the path against a real server and xclip.
#![cfg(target_os = "linux")]
#[path = "support/xserver.rs"]
mod xserver;
use lapis_host::clipboard::{self, Content, Kind};
use std::time::Duration;
use x11rb::connection::Connection as _;
use x11rb::protocol::xproto::{
    AtomEnum, ConnectionExt as _, CreateWindowAux, EventMask, PropMode, Property, SelectionNotifyEvent, WindowClass,
    SELECTION_NOTIFY_EVENT,
};
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;
use x11rb::CURRENT_TIME;
use xserver::{until, XServer, ROOT};

struct Peer(RustConnection, u32);
impl Peer {
    fn new(server: &XServer) -> Self {
        let (conn, _) = x11rb::connect(Some(&server.display())).unwrap();
        let window = conn.generate_id().unwrap();
        let aux = CreateWindowAux::new().event_mask(EventMask::PROPERTY_CHANGE);
        conn.create_window(0, window, ROOT, 0, 0, 1, 1, 0, WindowClass::INPUT_OUTPUT, 0, &aux).unwrap();
        Peer(conn, window)
    }
    fn atom(&self, name: &str) -> u32 {
        self.0.intern_atom(false, name.as_bytes()).unwrap().reply().unwrap().atom
    }
    fn wait<T>(&self, what: &str, mut f: impl FnMut(Event) -> Option<T>) -> T {
        self.0.flush().unwrap();
        until(what, || self.0.poll_for_event().unwrap().and_then(&mut f))
    }
    /// The property's type and bytes; deletes it.
    fn take(&self, property: u32) -> (u32, Vec<u8>) {
        let r = self.0.get_property(true, self.1, property, AtomEnum::ANY, 0, 1 << 20).unwrap().reply().unwrap();
        (r.type_, r.value)
    }
}

/// One test: the backend is picked once per process.
#[test]
fn a_big_transfer_survives_what_happens_around_it() {
    let server = XServer::start();
    std::env::set_var("DISPLAY", server.display());
    std::env::set_var("LITH_CLIPBOARD", "x11");
    std::env::remove_var("WAYLAND_DISPLAY");
    let clipboard = clipboard::system().expect("an X11 clipboard backend");
    let text = |s: &str| Content { text: Some(s.into()), ..Content::default() };
    let peer = Peer::new(&server);
    let (selection, png, incr, property) = (peer.atom("CLIPBOARD"), peer.atom("image/png"), peer.atom("INCR"), peer.atom("PEER"));

    // another copy while a program is still taking the first one's chunks
    let image: Vec<u8> = (0..300_000).map(|i| (i % 251) as u8).collect();
    clipboard.write(&Content { png: Some(image.clone()), ..Content::default() }).unwrap();
    peer.0.convert_selection(peer.1, selection, png, property, CURRENT_TIME).unwrap();
    peer.wait("the answer", |e| matches!(e, Event::SelectionNotify(e) if e.property == property).then_some(()));
    clipboard.write(&text("second")).unwrap();
    assert!(clipboard.owns());
    assert_eq!(peer.take(property).0, incr);
    let mut got = Vec::new();
    loop {
        peer.wait("the next chunk", |e| {
            matches!(e, Event::PropertyNotify(e) if e.atom == property && e.state == Property::NEW_VALUE).then_some(())
        });
        let (_, chunk) = peer.take(property);
        if chunk.is_empty() { break; }
        got.extend(chunk);
    }
    assert!(got == image, "{} of {} bytes", got.len(), image.len());

    // the news of an owner before our own last write
    server.state().late_selection_clear("CLIPBOARD");
    assert_eq!(clipboard.read(Kind::Text).unwrap().as_deref(), Some(&b"second"[..]));

    // A release has taken effect when `clear` returns, however late the server gets to it.
    server.state().release_delay = Duration::from_millis(100);

    // An oversized direct property or INCR chunk cancels this request only, including a transfer we own.
    for data in [vec![1, 2, 3], image] {
        clipboard.write(&Content { png: Some(data.clone()), ..Content::default() }).unwrap();
        server.state().property_tail = Some((png, u32::try_from(clipboard::LARGEST).unwrap()));
        assert!(clipboard.read(Kind::Png).unwrap_err().to_string().contains("too much"));
        assert_eq!(clipboard.read(Kind::Png).unwrap().as_deref(), Some(data.as_slice()));
        clipboard.clear().unwrap();
        assert_eq!(peer.0.get_selection_owner(selection).unwrap().reply().unwrap().owner, x11rb::NONE);
    }

    // an owner that takes longer than one wait in all, but never for one chunk
    peer.0.set_selection_owner(peer.1, selection, CURRENT_TIME).unwrap();
    peer.0.flush().unwrap();
    until("the peer to own the selection", || clipboard_owner(&peer, selection));
    assert!(!clipboard.owns());
    let reader = std::thread::spawn(move || clipboard.read(Kind::Png));
    let targets = peer.atom("TARGETS");
    let request = |target: u32| {
        let r = peer.wait("a request", |e| match e {
            Event::SelectionRequest(r) if r.target == target => Some(r),
            _ => None,
        });
        let watch = x11rb::protocol::xproto::ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE);
        peer.0.change_window_attributes(r.requestor, &watch).unwrap();
        r
    };
    let notify = |r: &x11rb::protocol::xproto::SelectionRequestEvent| {
        let e = SelectionNotifyEvent {
            response_type: SELECTION_NOTIFY_EVENT, sequence: 0, time: r.time, requestor: r.requestor, selection, target: r.target, property: r.property,
        };
        peer.0.send_event(false, r.requestor, EventMask::NO_EVENT, e).unwrap();
        peer.0.flush().unwrap();
    };
    let r = request(targets);
    peer.0.change_property32(PropMode::REPLACE, r.requestor, r.property, AtomEnum::ATOM, &[png]).unwrap();
    notify(&r);
    let r = request(png);
    peer.0.change_property32(PropMode::REPLACE, r.requestor, r.property, incr, &[3]).unwrap();
    notify(&r);
    for chunk in [&b"a"[..], b"b", b"c", b""] {
        peer.wait("the reader to take a chunk", |e| {
            matches!(e, Event::PropertyNotify(e) if e.window == r.requestor && e.state == Property::DELETE).then_some(())
        });
        std::thread::sleep(Duration::from_millis(900));
        peer.0.change_property8(PropMode::REPLACE, r.requestor, r.property, png, chunk).unwrap();
        peer.0.flush().unwrap();
    }
    assert_eq!(reader.join().unwrap().unwrap().as_deref(), Some(&b"abc"[..]));
}

fn clipboard_owner(peer: &Peer, selection: u32) -> Option<()> {
    let owner = peer.0.get_selection_owner(selection).unwrap().reply().unwrap().owner;
    (owner == peer.1).then_some(())
}
