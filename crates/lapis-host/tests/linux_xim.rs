//! The X11 window's XIM client against an in-process fake XIM
//! server under Xvfb, or under the in-process X server of `support/xserver.rs` (no IBus / Fcitx here). The fake speaks the X transport
//! (selection TRANSPORT, _XIM_XCONNECT, long messages by property, one reply
//! by property) and the on-the-spot subset: pinyin "n" "i" → preedit, Space →
//! commit a Chinese character as COMPOUND_TEXT, BackSpace handed back by FORWARD_EVENT.
//! `cargo test -p lapis-host --test linux_xim [-- --ignored]`.
#![cfg(target_os = "linux")]
use lapis_host::linux::{drain_inputs, Window};
use lapis_host::text_edit::{self, TextInputHandler, NOT_FOUND, ROUTE_IME, ROUTE_TS};
#[path = "support/xserver.rs"]
mod xserver;
use std::sync::mpsc;
use std::sync::Arc;
use parking_lot::Mutex;
use std::time::{Duration, Instant};
use x11rb::connection::Connection;
use x11rb::protocol::xproto::{
    AtomEnum, ClientMessageEvent, ConnectionExt as _, CreateWindowAux, EventMask, InputFocus, PropMode, SelectionNotifyEvent,
    WindowClass, SELECTION_NOTIFY_EVENT,
};
use x11rb::protocol::xtest::ConnectionExt as _;
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

#[path = "support/xvfb.rs"]
mod xvfb;

fn until<T>(what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(v) = f() {
            return v;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// The tests here share the process's environment.
static ENVIRONMENT: Mutex<()> = Mutex::new(());

/// One text field: text, caret, marked range; every edit logged.
#[derive(Default)]
struct Field {
    session: u64,
    /// Keys that the window has sent on
    keys: std::sync::atomic::AtomicUsize,
    secure: std::sync::atomic::AtomicBool,
    /// How far the text is scrolled
    scrolled: std::sync::atomic::AtomicU32,
    s: Mutex<(Vec<u16>, usize, Option<(usize, usize)>, Vec<String>)>,
}
impl Field {
    fn text(&self) -> String {
        String::from_utf16_lossy(&self.s.lock().0)
    }
    fn top(&self) -> f64 {
        10. - f64::from(self.scrolled.load(std::sync::atomic::Ordering::SeqCst))
    }
    fn log(&self) -> Vec<String> {
        self.s.lock().3.clone()
    }
    /// The user presses elsewhere in the text: the composition stays as it is shown, as ordinary text.
    fn finish(&self) {
        self.s.lock().2 = None;
        text_edit::invalidate_character_coordinates();
    }
    /// The app takes the composition out of the text.
    fn cancel(&self) {
        {
            let mut s = self.s.lock();
            let (a, b) = s.2.take().unwrap();
            s.0.drain(a..b);
            s.1 = a;
        }
        text_edit::invalidate_character_coordinates();
    }
}
impl TextInputHandler for Field {
    fn traits(&self) -> Option<text_edit::LithTextTraits> {
        Some(text_edit::LithTextTraits {
            flags: self.secure.load(std::sync::atomic::Ordering::SeqCst) as u32,
            ..Default::default()
        })
    }
    fn active(&self) -> u32 {
        1
    }
    fn has_marked_text(&self) -> bool {
        self.s.lock().2.is_some()
    }
    fn marked_range(&self) -> (u64, u64) {
        self.s.lock().2.map_or((NOT_FOUND, 0), |(a, b)| (a as u64, (b - a) as u64))
    }
    fn selected_range(&self) -> (u64, u64) {
        (self.s.lock().1 as u64, 0)
    }
    fn substring(&self, a: u64, n: u64) -> Option<(Vec<u16>, (u64, u64))> {
        let s = self.s.lock();
        Some((s.0.get(a as usize..a.checked_add(n)? as usize)?.to_vec(), (a, n)))
    }
    fn replace_preedit(&self, start: u32, end: u32, text: &[u16]) {
        let mut s = self.s.lock();
        let (a, b) = s.2.unwrap();
        s.0.splice(start as usize..end as usize, text.iter().copied());
        let b = b - (end - start) as usize + text.len();
        s.2 = Some((a, b));
        s.1 = start as usize + text.len();
        let t = String::from_utf16_lossy(&s.0[a..b]);
        let caret = s.1 - a;
        s.3.push(format!("mark {t} {caret}"));
    }
    fn set_marked_text(&self, text: &[u16], sel: (u64, u64), _: (u64, u64)) {
        let mut s = self.s.lock();
        let (a, b) = s.2.unwrap_or((s.1, s.1));
        s.0.splice(a..b, text.iter().copied());
        s.2 = (!text.is_empty()).then_some((a, a + text.len()));
        s.1 = a + sel.0 as usize;
        let t = String::from_utf16_lossy(text);
        s.3.push(format!("mark {t} {}", sel.0));
    }
    fn insert_text(&self, text: &[u16], _: (u64, u64)) {
        let mut s = self.s.lock();
        let (a, b) = s.2.take().unwrap_or((s.1, s.1));
        s.0.splice(a..b, text.iter().copied());
        s.1 = a + text.len();
        let t = String::from_utf16_lossy(text);
        s.3.push(format!("insert {t}"));
    }
    fn active_session(&self) -> u64 {
        self.session
    }
    fn unmark_text(&self) {
        self.s.lock().2 = None;
    }
    fn intent(&self, intent: Option<lapis_edit::keymap::EditIntent>) -> bool {
        let mut s = self.s.lock();
        s.3.push(format!("{intent:?}"));
        if intent == Some(lapis_edit::keymap::EditIntent::DeleteBackward) && s.1 > 0 {
            let c = s.1;
            s.0.remove(c - 1);
            s.1 -= 1;
            return true;
        }
        false
    }
    fn first_rect(&self, loc: u64, len: u64) -> Option<([f64; 4], (u64, u64))> {
        Some(([20. + loc as f64 * 8., self.top(), len as f64 * 8., 16.], (loc, len)))
    }
    fn character_index(&self, _: f64, _: f64) -> u64 {
        NOT_FOUND
    }
    fn visible_rect(&self) -> Option<[f64; 4]> {
        None
    }
    fn caret_rect(&self) -> Option<[f64; 4]> {
        Some([20. + self.s.lock().1 as f64 * 8., self.top(), 1., 16.])
    }
    fn route(&self, flags: u32, _: u32, _: bool) -> u32 {
        // T0's rule 1: printable keys with an IME source go to the IME; the rest too (no key listeners).
        if flags & text_edit::MOD_SHORTCUT != 0 {
            ROUTE_TS
        } else {
            ROUTE_IME
        }
    }
    fn begin_key(&self) {}
    fn end_key(&self) -> u32 {
        self.keys.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        0
    }
    fn menu_state(&self) -> u32 {
        0
    }
    fn window_key(&self, _: bool) {}
    fn take_key_reply(&self) -> Option<(u64, bool)> {
        None
    }
}

// ───────── the fake XIM server (its own little-endian codec, independent of the client's) ─────────

fn le16(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}

fn message(opcode: u8, mut body: Vec<u8>) -> Vec<u8> {
    while !body.len().is_multiple_of(4) {
        body.push(0);
    }
    let mut m = vec![opcode, 0];
    m.extend_from_slice(&((body.len() / 4) as u16).to_le_bytes());
    m.extend(body);
    m
}

fn attrs(list: &[(u16, u16, &str)]) -> Vec<u8> {
    let mut v = Vec::new();
    for (id, ty, name) in list {
        v.extend_from_slice(&id.to_le_bytes());
        v.extend_from_slice(&ty.to_le_bytes());
        v.extend_from_slice(&(name.len() as u16).to_le_bytes());
        v.extend_from_slice(name.as_bytes());
        while v.len() % 4 != 0 {
            v.push(0);
        }
    }
    v
}

struct Atoms {
    protocol: u32,
    moredata: u32,
    xconnect: u32,
    transport: u32,
    data: u32,
}

/// How an input method treats a reset. Without the focus it does nothing, and it shows its composition again when it has
/// the focus back: IBus does both.
#[derive(Clone, Default)]
struct Engine {
    /// Commits the composition; else it only clears it (Rime).
    commits: bool,
    /// The answer to the reset comes before what the reset does (IBus).
    early: bool,
    /// Keeps the keys that have no symbol.
    keeps: bool,
    /// Never answers a reset.
    silent: bool,
    /// Commits the composition when it loses the focus (ibus-hangul).
    leaves: bool,
    /// What a reset does comes after the marker key that followed it (ibus-hangul).
    late: bool,
    /// The server is busy while this is held.
    busy: Arc<Mutex<()>>,
    /// Another client has the focus already. When this one has it again, the engine gets no reset until the test lets it back.
    away: Arc<std::sync::atomic::AtomicBool>,
    /// What comes of a panel, without a key, when the focus is back: a text to insert, and whether that comes at once or
    /// after the reset.
    panel: Arc<Mutex<Option<Panel>>>,
}
#[derive(Clone, Copy, PartialEq)]
enum Panel { Now, Later, OnSpot, Draw }

struct Fake {
    engine: Engine,
    focused: bool,
    /// The focus has come back while the engine was away (`Engine::away`).
    left: bool,
    /// What the last reset does, for `Engine::late`.
    after: Option<String>,
    /// A q was typed.
    owed: bool,
    conn: RustConnection,
    atoms: Atoms,
    client: u32,
    comm: u32,
    /// keycode → keysym (column 0)
    syms: Vec<u32>,
    min: u8,
    per: usize,
    preedit: String,
    sent_by_property: bool,
    tx: mpsc::Sender<String>,
}

impl Fake {
    fn send(&mut self, msg: Vec<u8>) {
        let chunks: Vec<&[u8]> = msg.chunks(20).collect();
        for (i, c) in chunks.iter().enumerate() {
            let mut data = [0u8; 20];
            data[..c.len()].copy_from_slice(c);
            let ty = if i + 1 == chunks.len() { self.atoms.protocol } else { self.atoms.moredata };
            let ev = ClientMessageEvent::new(8, self.client, ty, data);
            self.conn.send_event(false, self.client, EventMask::NO_EVENT, ev).unwrap();
        }
        self.conn.flush().unwrap();
    }
    /// Large data through a property on the client's window (transport 0.0 still allows it).
    fn send_by_property(&mut self, msg: Vec<u8>) {
        self.conn.change_property8(PropMode::REPLACE, self.client, self.atoms.data, AtomEnum::STRING, &msg).unwrap();
        let ev = ClientMessageEvent::new(32, self.client, self.atoms.protocol, [msg.len() as u32, self.atoms.data, 0, 0, 0]);
        self.conn.send_event(false, self.client, EventMask::NO_EVENT, ev).unwrap();
        self.conn.flush().unwrap();
        self.sent_by_property = true;
    }
    fn draw(&mut self, caret: i32, first: i32, len: i32, text: Option<&str>) {
        let mut b = vec![1, 0, 7, 0];
        for v in [caret, first, len] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.extend_from_slice(&(if text.is_none() { 1u32 } else { 2 }).to_le_bytes());
        if let Some(t) = text {
            b.extend_from_slice(&(t.len() as u16).to_le_bytes());
            b.extend_from_slice(t.as_bytes());
            while (b.len() - 20) % 4 != 0 {
                b.push(0);
            }
            b.extend_from_slice(&[0, 0, 0, 0]); // no feedbacks
        }
        self.send(message(75, b));
    }
    fn commit(&mut self, text: &str) {
        let ct = format!("\x1b%G{text}\x1b%@");
        let mut b = vec![1, 0, 7, 0, 2, 0];
        b.extend_from_slice(&(ct.len() as u16).to_le_bytes());
        b.extend_from_slice(ct.as_bytes());
        self.send(message(63, b));
    }
    fn clear(&mut self, n: usize) {
        self.draw(0, 0, n as i32, None);
        self.send(message(78, vec![1, 0, 7, 0]));
    }
    fn forget(&mut self, text: String) {
        self.clear(text.len());
        if self.engine.commits { self.commit(&text); }
    }
    fn reset(&mut self) {
        let _ = self.tx.send("reset".into());
        if std::mem::take(&mut self.owed) { self.commit("q"); }
        let answer = message(65, vec![1, 0, 7, 0, 0, 0, 0, 0]);
        if self.engine.early && !self.engine.silent { self.send(answer.clone()); }
        let there = !self.engine.away.load(std::sync::atomic::Ordering::SeqCst);
        if self.focused && there && !self.preedit.is_empty() {
            let text = std::mem::take(&mut self.preedit);
            if self.engine.late { self.after = Some(text) } else { self.forget(text); }
        }
        if !self.engine.early && !self.engine.silent { self.send(answer); }
        // No marker key follows then.
        if self.engine.keeps { self.panel(Panel::Later); }
    }
    fn panel(&mut self, when: Panel) {
        if self.engine.panel.lock().take_if(|p| *p == when).is_none() { return; }
        if when == Panel::Draw {
            self.preedit = "n".into();
            self.draw(1, 0, 0, Some("n"));
        } else {
            self.commit("x");
        }
    }
    fn handle(&mut self, opcode: u8, body: &[u8]) {
        match opcode {
            64 => self.reset(),
            1 => self.send(message(2, vec![1, 0, 0, 0])),
            30 => {
                let im = attrs(&[(0, 10, "queryInputStyle")]);
                let ic = attrs(&[(1, 3, "inputStyle"), (2, 5, "clientWindow"), (3, 5, "focusWindow"), (4, 0x7fff, "preeditAttributes"), (5, 9, "spotLocation")]);
                let mut b = vec![1, 0];
                b.extend_from_slice(&(im.len() as u16).to_le_bytes());
                b.extend(im);
                b.extend_from_slice(&(ic.len() as u16).to_le_bytes());
                b.extend_from_slice(&[0, 0]);
                b.extend(ic);
                self.send_by_property(message(31, b));
                // Forward KeyPress | KeyRelease, no sync events.
                self.send(message(37, vec![1, 0, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0]));
            }
            38 => self.send(message(39, vec![1, 0, 0, 0, 0, 0, 0, 0])),
            50 => {
                // im, n, inputStyle attribute first: id 1, len 4, value
                let style = u32::from_le_bytes([body[8], body[9], body[10], body[11]]);
                let _ = self.tx.send(format!("style {style:#x}"));
                self.send(message(51, vec![1, 0, 7, 0]));
            }
            59 => {
                self.focused = false;
                if self.engine.leaves && !self.preedit.is_empty() {
                    let text = std::mem::take(&mut self.preedit);
                    self.commit(&text);
                    self.clear(text.len());
                }
                if !self.preedit.is_empty() { self.clear(self.preedit.len()); }
                drop(self.tx.send("unfocus".into()));
            }
            58 => {
                self.focused = true;
                self.left |= self.engine.away.load(std::sync::atomic::Ordering::SeqCst);
                let text = self.preedit.clone();
                // IBus can clear it and show it once more by the time the engine is back.
                for again in [false, true] {
                    if text.is_empty() || again && !self.left { break; }
                    if again { self.clear(text.len()); }
                    self.send(message(73, vec![1, 0, 7, 0]));
                    self.draw(text.len() as i32, 0, 0, Some(&text));
                }
                self.panel(Panel::Now);
                drop(self.tx.send("focus".into()));
            }
            54 => {
                // im, ic, n, unused, [preeditAttributes id, len, [spotLocation id, 4, x, y]]
                let (x, y) = (le16(body, 16) as i16, le16(body, 18) as i16);
                let _ = self.tx.send(format!("spot {x} {y}"));
                self.panel(Panel::OnSpot);
                self.panel(Panel::Draw);
                self.send(message(55, vec![1, 0, 7, 0]));
            }
            60 => {
                let ev = &body[8..40];
                let code = ev[1];
                let sym = self.syms.get((code - self.min) as usize * self.per).copied().unwrap_or(0);
                let _ = self.tx.send(if sym == 0 { "marker" } else { "forward" }.into());
                if ev[0] & 0x7f != 2 {
                    // Releases are nothing to an engine.
                    if !self.engine.keeps {
                        let mut b = vec![1, 0, 7, 0, 0, 0, 0, 0];
                        b.extend_from_slice(ev);
                        self.send(message(60, b));
                    }
                    if let Some(text) = self.after.take() { self.forget(text); }
                    self.panel(Panel::Later);
                    return;
                }
                match sym {
                    // IBus draws all of its composition each time.
                    0x6e | 0x69 if self.left => {
                        let old = self.preedit.len();
                        self.preedit.push(if sym == 0x6e { 'n' } else { 'i' });
                        let text = self.preedit.clone();
                        self.draw(text.len() as i32, 0, old as i32, Some(&text));
                    }
                    0x6e | 0x69 if self.preedit.len() < 2 => {
                        if self.preedit.is_empty() {
                            self.send(message(73, vec![1, 0, 7, 0]));
                        }
                        let c = if sym == 0x6e { "n" } else { "i" };
                        let at = self.preedit.len() as i32;
                        self.preedit.push_str(c);
                        self.draw(at + 1, at, 0, Some(c));
                    }
                    // The letters as they are.
                    0xff0d if !self.preedit.is_empty() => {
                        let text = std::mem::take(&mut self.preedit);
                        self.clear(text.len());
                        self.commit(&text);
                    }
                    // A key the input method answers as a symbol only (XimLookupKeySym).
                    0x65 => self.send(message(63, vec![1, 0, 7, 0, 4, 0, 0, 0, sym as u8, 0, 0, 0])),
                    // Its text comes only with the next reset.
                    0x71 => self.owed = true,
                    0x20 if !self.preedit.is_empty() => {
                        let n = std::mem::take(&mut self.preedit).len();
                        self.clear(n);
                        self.commit("你");
                    }
                    _ => {
                        // Not ours: hand the key back.
                        let mut b = vec![1, 0, 7, 0, 0, 0, 0, 0];
                        b.extend_from_slice(ev);
                        let back = message(60, b);
                        if sym == 0x64 {
                            // Several messages in one event: the key, a commit, the key again.
                            let commit = message(63, vec![1, 0, 7, 0, 2, 0, 1, 0, b'x']);
                            self.send_by_property([&back[..], &commit, &back].concat());
                        } else {
                            self.send(back);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    fn run(mut self, owner: u32) {
        while let Ok(e) = self.conn.wait_for_event() {
            match e {
                Event::SelectionRequest(r) if r.target == self.atoms.transport => {
                    self.conn.change_property8(PropMode::REPLACE, r.requestor, r.property, AtomEnum::STRING, b"@transport=X/").unwrap();
                    let n = SelectionNotifyEvent {
                        response_type: SELECTION_NOTIFY_EVENT,
                        sequence: 0,
                        time: r.time,
                        requestor: r.requestor,
                        selection: r.selection,
                        target: r.target,
                        property: r.property,
                    };
                    self.conn.send_event(false, r.requestor, EventMask::NO_EVENT, n).unwrap();
                    self.conn.flush().unwrap();
                }
                Event::ClientMessage(c) if c.window == owner && c.type_ == self.atoms.xconnect => {
                    self.client = c.data.as_data32()[0];
                    let ev = ClientMessageEvent::new(32, self.client, self.atoms.xconnect, [self.comm, 0, 0, 20, 0]);
                    self.conn.send_event(false, self.client, EventMask::NO_EVENT, ev).unwrap();
                    self.conn.flush().unwrap();
                }
                // Like IBus: transport 0.0 has no _XIM_MOREDATA chunks from a client.
                Event::ClientMessage(c) if c.window == self.comm && c.type_ == self.atoms.protocol => {
                    let busy = self.engine.busy.clone();
                    let _busy = busy.lock();
                    let buf = if c.format == 8 {
                        c.data.as_data8().to_vec()
                    } else {
                        let d = c.data.as_data32();
                        self.conn.get_property(true, self.comm, d[1], AtomEnum::ANY, 0, d[0].div_ceil(4)).unwrap().reply().unwrap().value
                    };
                    let len = le16(&buf, 2) as usize * 4;
                    self.handle(buf[0], &buf[4..4 + len]);
                }
                _ => {}
            }
        }
    }
}

fn start_fake(display: &str, tx: mpsc::Sender<String>) {
    start_engine(display, tx, Engine::default());
}
fn start_engine(display: &str, tx: mpsc::Sender<String>, engine: Engine) {
    let (conn, screen) = x11rb::connect(Some(display)).unwrap();
    let root = conn.setup().roots[screen].root;
    let atom = |n: &str| conn.intern_atom(false, n.as_bytes()).unwrap().reply().unwrap().atom;
    let atoms = Atoms {
        protocol: atom("_XIM_PROTOCOL"),
        moredata: atom("_XIM_MOREDATA"),
        xconnect: atom("_XIM_XCONNECT"),
        transport: atom("TRANSPORT"),
        data: atom("_LITH_XIM_DATA"),
    };
    let (servers, name) = (atom("XIM_SERVERS"), atom("@server=lithfake"));
    let owner = conn.generate_id().unwrap();
    let comm = conn.generate_id().unwrap();
    for w in [owner, comm] {
        conn.create_window(0, w, root, 0, 0, 1, 1, 0, WindowClass::INPUT_ONLY, 0, &CreateWindowAux::new()).unwrap();
    }
    conn.set_selection_owner(owner, name, x11rb::CURRENT_TIME).unwrap();
    conn.change_property32(PropMode::REPLACE, root, servers, AtomEnum::ATOM, &[name]).unwrap();
    let setup = conn.setup();
    let (min, max) = (setup.min_keycode, setup.max_keycode);
    let map = conn.get_keyboard_mapping(min, max - min + 1).unwrap().reply().unwrap();
    conn.flush().unwrap();
    let fake = Fake {
        engine,
        focused: false,
        left: false,
        after: None,
        owed: false,
        conn,
        atoms,
        client: 0,
        comm,
        per: map.keysyms_per_keycode as usize,
        syms: map.keysyms,
        min,
        preedit: String::new(),
        sent_by_property: false,
        tx,
    };
    std::thread::spawn(move || fake.run(owner));
}

#[test]
#[ignore = "NOT RUN: no Xvfb on the gate hosts: cargo test -p lapis-host --test linux_xim -- --ignored"]
fn xim_preedit_commit_and_handed_back_keys_reach_the_session() {
    let _turn = ENVIRONMENT.lock();
    let (_server, display) = xvfb::start();
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", &display);
    std::env::set_var("XMODIFIERS", "@im=lithfake");
    let (tx, rx) = mpsc::channel();
    start_fake(&display, tx);

    let field = Arc::new(Field::default());
    text_edit::set_handler(Some(field.clone()));
    let window = Window::open(64, 48, 0xff00_00ff).expect("X11 window");
    let Some(lapis_host::linux::RawSurface::X11 { window: id, .. }) = window.raw() else { panic!("X11 surface") };
    let (probe, _) = x11rb::connect(Some(&display)).unwrap();
    until("map", || window.visible().then_some(()));
    probe.set_input_focus(InputFocus::PARENT, id, x11rb::CURRENT_TIME).unwrap();
    probe.flush().unwrap();
    let mut seen = Vec::new();
    let mut wait = |what: &str| {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !seen.iter().any(|s: &String| s.starts_with(what)) {
            let left = deadline.checked_duration_since(Instant::now()).unwrap_or_else(|| panic!("no {what}: {seen:?}"));
            if let Ok(s) = rx.recv_timeout(left) {
                seen.push(s);
            }
        }
        seen.iter().find(|s| s.starts_with(what)).unwrap().clone()
    };
    assert_eq!(wait("style"), "style 0x402", "on-the-spot: XIMPreeditCallbacks | XIMStatusNothing");
    wait("focus");
    // The caret (20 + 0·8, 10 + 16) in device pixels.
    assert_eq!(wait("spot"), "spot 20 26");

    let setup = probe.setup();
    let map = probe.get_keyboard_mapping(setup.min_keycode, setup.max_keycode - setup.min_keycode + 1).unwrap().reply().unwrap();
    let per = map.keysyms_per_keycode as usize;
    let code = |sym: u32| map.keysyms.chunks(per).position(|s| s[0] == sym).expect("keysym") as u8 + setup.min_keycode;
    let root = setup.roots[0].root;
    let tap = |sym: u32| {
        probe.xtest_fake_input(2, code(sym), 0, root, 0, 0, 0).unwrap();
        probe.xtest_fake_input(3, code(sym), 0, root, 0, 0, 0).unwrap();
        probe.flush().unwrap();
    };
    tap(0x6e);
    until("preedit n", || (field.text() == "n").then_some(()));
    tap(0x69);
    until("preedit ni", || (field.text() == "ni" && field.has_marked_text()).then_some(()));
    tap(0x20);
    until("commit 你", || (field.text() == "你" && !field.has_marked_text()).then_some(()));
    tap(0xff08);
    until("BackSpace handed back", || field.text().is_empty().then_some(()));
    let log = field.log();
    assert_eq!(&log[..2], ["mark n 1", "mark ni 2"], "{log:?}");
    assert!(log.contains(&"insert 你".to_string()) && log.last().unwrap() == "Some(DeleteBackward)", "{log:?}");
    // TS saw every press as a platform key (the IME had it); the handed-back BackSpace needed no second keydown.
    let downs: Vec<_> = drain_inputs().into_iter().filter(|e| e.kind == 20).map(|e| e.seq & 0x100).collect();
    assert_eq!(downs, vec![0x100; 4]);
    tap(0x64);
    until("every message of one event, in order", || (field.text() == "dxd").then_some(()));
    // A secure field must take even an XIM trigger key as raw text, including
    // the interval before the next frame tells the server to unset focus.
    field.secure.store(true, std::sync::atomic::Ordering::SeqCst);
    tap(0x6e);
    until("raw n", || (field.text() == "dxdn" && !field.has_marked_text()).then_some(()));
    window.wait_vsync(None);
    wait("unfocus");
    assert_eq!(seen.iter().filter(|s| *s == "forward").count(), 5);
    window.close();
    text_edit::set_handler(None);
}

/// The window rests, so its thread sleeps until something wakes it; a timer then takes the focus away.
#[test]
fn a_focus_change_reaches_the_input_method_of_a_window_at_rest() {
    let _turn = ENVIRONMENT.lock();
    let server = xserver::XServer::start();
    server.state().keysyms = vec![[0; 2]; 120];
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", server.display());
    std::env::set_var("XMODIFIERS", "@im=lithfake");
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    let _scope = lapis_host::session::enter(session.clone());
    text_edit::set_handler(Some(Arc::new(Field::default())));
    let window = Window::open(64, 48, 0xff00_00ff).expect("X11 window");
    let Some(lapis_host::linux::RawSurface::X11 { window: id, .. }) = window.raw() else { panic!("X11 surface") };
    server.state().focus(id, 9, 0);
    let (tx, rx) = mpsc::channel();
    start_fake(&server.display(), tx);
    while rx.recv_timeout(Duration::from_secs(10)).expect("the input method gets the focus") != "focus" {}
    // What the window reported while it opened is over.
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(window.try_pause_vsync(window.vsync_wake_seq()), lapis_host::PauseResult::Paused);
    std::thread::scope(|s| {
        let rest = s.spawn(|| {
            let t = Instant::now();
            assert!(!window.wait_vsync(Some(Duration::from_secs(10))).1);
            t.elapsed()
        });
        std::thread::sleep(Duration::from_secs(1));
        text_edit::set_handler(None);
        let t = Instant::now();
        window.wake_vsync();
        while rx.recv_timeout(Duration::from_secs(10)).expect("the input method loses the focus") != "unfocus" {}
        assert!(t.elapsed() < Duration::from_millis(500), "after {:?}", t.elapsed());
        assert!(rest.join().unwrap() >= Duration::from_millis(900), "it slept until then");
    });
    window.close();
}

/// LX-05: an input method that starts late is used, one that goes away gives the keys back, one that returns is used again.
#[test]
fn keys_follow_an_input_method_that_starts_dies_and_restarts() {
    let _one = ENVIRONMENT.lock();
    let server = xserver::XServer::start();
    {
        // evdev codes + 8 of n and i, as a real server's keymap has them
        let mut s = server.state();
        s.keysyms = vec![[0; 2]; 120];
        s.keysyms[49] = [0x6e, 0x4e];
        s.keysyms[23] = [0x69, 0x49];
    }
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", server.display());
    std::env::set_var("XMODIFIERS", "@im=lithfake");
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    let _scope = lapis_host::session::enter(session);
    let field = Arc::new(Field::default());
    text_edit::set_handler(Some(field.clone()));
    let window = Window::open(64, 48, 0xff00_00ff).expect("X11 window");
    let Some(lapis_host::linux::RawSurface::X11 { window: id, .. }) = window.raw() else { panic!("X11 surface") };
    let tap = |code: u8| {
        let mut s = server.state();
        s.key(id, code, 0, true);
        s.key(id, code, 0, false);
    };
    let (n, i) = (57, 31);
    let composing = |text: &str| (field.text() == text && field.has_marked_text()).then_some(());
    let typed = |text: &str| (field.text() == text && !field.has_marked_text()).then_some(());
    server.state().focus(id, 9, 0);
    tap(n);
    until("n without an input method", || typed("n"));

    let (tx, rx) = mpsc::channel();
    let focus = || while rx.recv_timeout(Duration::from_secs(10)).expect("the input method gets the focus") != "focus" {};
    start_fake(&server.display(), tx.clone());
    focus();
    tap(n);
    until("a composition", || composing("nn"));

    // It crashes in the middle of the composition: nobody will finish that text.
    server.disconnect_selection("@server=lithfake");
    until("the composition to end", || typed("n"));
    tap(i);
    until("i without an input method", || typed("ni"));

    start_fake(&server.display(), tx.clone());
    focus();
    tap(n);
    until("a composition in the new server", || composing("nin"));
    window.close();
    text_edit::set_handler(None);
}

const N: u8 = 57;
const I: u8 = 31;
const SPACE: u8 = 65;
const RETURN: u8 = 36;
const Q: u8 = 24;

/// A window whose input method is `engine`, with a field that has the focus.
struct Rig {
    window: Window,
    id: u32,
    engine: Engine,
    told: mpsc::Receiver<String>,
    server: xserver::XServer,
    _scope: lapis_host::session::Scope,
    _one: parking_lot::MutexGuard<'static, ()>,
}
impl Rig {
    fn new(engine: Engine, field: &Arc<Field>) -> Rig {
        let one = ENVIRONMENT.lock();
        let server = xserver::XServer::start();
        {
            let mut s = server.state();
            s.keysyms = vec![[0; 2]; 120];
            for (code, sym) in [(N, 0x6e), (I, 0x69), (SPACE, 0x20), (RETURN, 0xff0d), (Q, 0x71)] { s.keysyms[code as usize - 8] = [sym, sym]; }
        }
        std::env::remove_var("WAYLAND_DISPLAY");
        std::env::set_var("LITH_LINUX_DISPLAY", "x11");
        std::env::set_var("DISPLAY", server.display());
        std::env::set_var("XMODIFIERS", "@im=lithfake");
        let scope = lapis_host::session::enter(Arc::new(lapis_host::session::WindowHostEndpoint::default()));
        text_edit::set_handler(Some(field.clone()));
        let (tx, told) = mpsc::channel();
        start_engine(&server.display(), tx, engine.clone());
        let window = Window::open(64, 48, 0xff00_00ff).expect("X11 window");
        let Some(lapis_host::linux::RawSurface::X11 { window: id, .. }) = window.raw() else { panic!("X11 surface") };
        let rig = Rig { window, id, engine, told, server, _scope: scope, _one: one };
        rig.window_focus(true);
        rig
    }
    fn window_focus(&self, on: bool) {
        self.server.state().focus(self.id, if on { 9 } else { 10 }, 0);
        self.wait(if on { "focus" } else { "unfocus" });
    }
    fn back(&self) {
        self.engine.away.store(false, std::sync::atomic::Ordering::SeqCst);
    }
    fn wait(&self, what: &str) {
        while self.told.recv_timeout(Duration::from_secs(10)).unwrap_or_else(|_| panic!("the server got no {what}")) != what {}
    }
    /// Presses the keys and waits until the window has sent them on.
    fn keys(&self, field: &Field, codes: &[u8]) {
        let sent = || field.keys.load(std::sync::atomic::Ordering::SeqCst);
        for code in codes {
            let before = sent();
            let mut s = self.server.state();
            s.key(self.id, *code, 0, true);
            s.key(self.id, *code, 0, false);
            drop(s);
            until("the key to go out", || (sent() > before).then_some(()));
        }
    }
    fn compose(&self, field: &Field, before: &str) {
        self.keys(field, &[N, I]);
        shows(field, &format!("{before}ni"), true);
    }
}
impl Drop for Rig {
    fn drop(&mut self) {
        self.window.close();
        text_edit::set_handler(None);
    }
}
#[track_caller]
fn shows(field: &Field, text: &str, composing: bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while (field.text().as_str(), field.has_marked_text()) != (text, composing) {
        assert!(Instant::now() < deadline, "{text:?} expected, composing {composing}: {:?} {:?}", field.text(), field.log());
        std::thread::sleep(Duration::from_millis(5));
    }
}
fn field(session: u64) -> Arc<Field> {
    Arc::new(Field { session, ..Default::default() })
}
/// Rime under IBus, engines that commit on a reset with either order of the answer, and one that keeps the marker key.
fn engines() -> Vec<Engine> {
    let mut all = Vec::new();
    for commits in [false, true] {
        for early in [false, true] { all.push(Engine { commits, early, ..Default::default() }); }
        all.push(Engine { commits, early: true, late: true, ..Default::default() });
        all.push(Engine { commits, keeps: true, ..Default::default() });
    }
    all
}
/// An engine that keeps the marker key counts as such only after its time to answer.
fn settle(rig: &Rig) {
    if rig.engine.keeps { std::thread::sleep(Duration::from_millis(1100)); }
}

#[test]
fn a_commit_on_focus_out_does_not_go_to_a_field_activated_while_away() {
    let (a, b) = (field(1), field(2));
    let rig = Rig::new(Engine { leaves: true, ..Default::default() }, &a);
    {
        let _busy = rig.engine.busy.lock();
        rig.keys(&a, &[N, I]);
        drain_inputs();
        rig.server.state().focus(rig.id, 10, 0);
        rig.server.state().key(rig.id, SPACE, 0, false);
        until("the release after FocusOut", || {
            drain_inputs().iter().any(|e| e.kind == lapis_host::IN_KEYUP && e.id == u64::from(' ')).then_some(())
        });
        text_edit::set_handler(Some(b.clone()));
        text_edit::invalidate_character_coordinates();
    }
    rig.wait("unfocus");
    rig.window_focus(true);
    rig.compose(&b, "");
    assert_eq!(b.log(), ["mark n 1", "mark ni 2"]);
}

#[test]
fn a_panel_commit_from_a_field_that_never_sent_a_key_stays_out_of_the_next_field() {
    let (a, b) = (field(1), field(2));
    let rig = Rig::new(Engine::default(), &a);
    rig.wait("spot 20 26");
    {
        let _busy = rig.engine.busy.lock();
        *rig.engine.panel.lock() = Some(Panel::OnSpot);
        a.scrolled.store(1, std::sync::atomic::Ordering::SeqCst);
        text_edit::invalidate_character_coordinates();
        text_edit::set_handler(Some(b.clone()));
        text_edit::invalidate_character_coordinates();
    }
    rig.wait("spot 20 25");
    rig.compose(&b, "");
    assert_eq!(b.log(), ["mark n 1", "mark ni 2"]);
}

#[test]
fn a_composition_the_app_ends_is_in_the_text_once() {
    for engine in engines() {
        let f = field(1);
        let rig = Rig::new(engine, &f);
        settle(&rig);
        rig.compose(&f, "");
        f.finish();
        // The same word again at once, then a commit of it.
        rig.compose(&f, "ni");
        f.finish();
        rig.compose(&f, "nini");
        rig.keys(&f, &[SPACE]);
        shows(&f, "nini你", false);
    }
}

#[test]
fn a_composition_goes_on_while_the_window_scrolls_and_changes_its_size() {
    for engine in engines() {
        let f = field(1);
        let rig = Rig::new(engine, &f);
        settle(&rig);
        rig.compose(&f, "");
        rig.told.try_iter().for_each(drop);
        for i in 1..=5 {
            f.scrolled.store(i, std::sync::atomic::Ordering::SeqCst);
            rig.server.state().resize(rig.id, 64 + i as u16 * 16, 48 + i as u16 * 8);
            text_edit::invalidate_character_coordinates();
        }
        // The candidates follow the text.
        rig.wait("spot 20 21");
        assert_eq!((f.text().as_str(), f.has_marked_text()), ("ni", true));
        rig.keys(&f, &[SPACE]);
        shows(&f, "你", false);
        rig.compose(&f, "你");
        rig.keys(&f, &[SPACE]);
        shows(&f, "你你", false);
        assert!(!rig.told.try_iter().any(|m| m == "reset"), "{:?}", f.log());
    }
}

#[test]
fn a_composition_stays_in_the_field_that_loses_the_focus() {
    for engine in engines() {
        let (a, b) = (field(1), field(2));
        let rig = Rig::new(engine, &a);
        settle(&rig);
        rig.compose(&a, "");
        a.unmark_text();
        // As for a press on a button: no field, then the other one.
        text_edit::set_handler(None);
        text_edit::discard_marked_text();
        rig.wait("unfocus");
        text_edit::set_handler(Some(b.clone()));
        text_edit::invalidate_character_coordinates();
        rig.compose(&b, "");
        b.unmark_text();
        text_edit::set_handler(Some(a.clone()));
        text_edit::invalidate_character_coordinates();
        rig.compose(&a, "ni");
        rig.keys(&a, &[SPACE]);
        shows(&a, "ni你", false);
        assert_eq!(b.text(), "ni");
    }
}

/// A window with a composition loses the keyboard and gets it back. `away`: the other window's focus comes to the server
/// before anything this one sends then, and the engine is back only with [`Rig::back`]. What the server showed again has come.
fn back_with(engine: &Engine, away: bool, panel: Option<Panel>) -> (Arc<Field>, Rig) {
    let f = field(1);
    let rig = Rig::new(Engine { away: Default::default(), panel: Default::default(), ..engine.clone() }, &f);
    settle(&rig);
    rig.compose(&f, "");
    rig.engine.away.store(away, std::sync::atomic::Ordering::SeqCst);
    *rig.engine.panel.lock() = panel;
    rig.window_focus(false);
    shows(&f, "ni", !engine.leaves);
    let shown = || f.log().iter().filter(|l| *l == "mark ni 2").count();
    let all = shown() + if engine.leaves { 0 } else if away { 2 } else { 1 };
    rig.window_focus(true);
    until("what the server shows again", || (shown() >= all).then_some(()));
    (f, rig)
}
/// The composition goes on where it was, however soon the keys come.
#[test]
fn a_composition_goes_on_after_another_window_had_the_keyboard() {
    let leaves = Engine { leaves: true, ..Default::default() };
    for (engine, soon) in engines().iter().chain([&leaves]).flat_map(|e| [(e, false), (e, true)]) {
        let (f, rig) = back_with(engine, true, None);
        if !soon { rig.back(); }
        rig.keys(&f, &[N, I]);
        shows(&f, "nini", true);
        rig.back();
        rig.keys(&f, &[RETURN]);
        shows(&f, "nini", false);
        rig.compose(&f, "nini");
        rig.keys(&f, &[SPACE]);
        shows(&f, "nini你", false);
    }
}
/// The app is slow, and gets to the rest of the letters when another window has the keyboard.
#[test]
fn letters_that_wait_until_the_window_has_no_keyboard_follow_the_composition() {
    for engine in engines() {
        let f = field(1);
        let rig = Rig::new(engine, &f);
        settle(&rig);
        rig.compose(&f, "");
        rig.window_focus(false);
        rig.keys(&f, &[N, I]);
        shows(&f, "nini", false);
        rig.window_focus(true);
        rig.compose(&f, "nini");
        rig.keys(&f, &[SPACE]);
        shows(&f, "nini你", false);
    }
}
/// The input method is slow, and the user goes on: what it clears and shows when the keyboard leaves and returns, and what
/// it commits on the reset, comes when the next keys are out already. It is all of the first composition.
#[test]
fn a_slow_answer_to_the_return_of_the_keyboard_adds_nothing_to_the_text() {
    for engine in engines() {
        let f = field(1);
        let rig = Rig::new(engine, &f);
        settle(&rig);
        rig.compose(&f, "");
        {
            let _busy = rig.engine.busy.lock();
            rig.server.state().focus(rig.id, 10, 0);
            rig.keys(&f, &[N, I]);
            shows(&f, "nini", false);
            rig.server.state().focus(rig.id, 9, 0);
            rig.keys(&f, &[N, I]);
        }
        shows(&f, "ninini", true);
        rig.keys(&f, &[SPACE]);
        shows(&f, "nini你", false);
    }
}
/// The press that brings the window back ends the composition. The first reset is too early for the engine.
#[test]
fn a_press_that_brings_the_window_back_ends_its_composition() {
    for (engine, away) in engines().iter().flat_map(|e| [(e, false), (e, true)]) {
        let (f, rig) = back_with(engine, away, None);
        f.unmark_text();
        text_edit::discard_marked_text();
        // The engine is still away, and does nothing with it.
        rig.wait("reset");
        rig.back();
        rig.compose(&f, "ni");
        rig.keys(&f, &[RETURN]);
        shows(&f, "nini", false);
    }
}
/// A panel, a keyboard on the screen, a voice or a pen brings text without a key.
#[test]
fn text_that_comes_without_a_key_when_the_keyboard_is_back_is_kept() {
    for (engine, away) in engines().iter().flat_map(|e| [(e, false), (e, true)]) {
        for press in [false, true] {
            let (f, _rig) = back_with(engine, away, Some(if press { Panel::Later } else { Panel::Now }));
            if press {
                f.unmark_text();
                text_edit::discard_marked_text();
            }
            until("the text of the panel", || f.text().contains('x').then_some(()));
        }
    }
}

#[test]
fn a_panel_can_start_a_composition_after_the_reset_on_refocus() {
    let (f, rig) = back_with(&Engine::default(), false, None);
    f.finish();
    // What the server draws in the first moment is the old one.
    std::thread::sleep(Duration::from_millis(1100));
    *rig.engine.panel.lock() = Some(Panel::Draw);
    f.scrolled.store(1, std::sync::atomic::Ordering::SeqCst);
    text_edit::invalidate_character_coordinates();
    shows(&f, "nin", true);
    rig.keys(&f, &[I, SPACE]);
    shows(&f, "ni你", false);
}

/// Space went out, and the user pressed elsewhere before the server took it.
#[test]
fn a_commit_on_its_way_is_not_added_to_the_text_the_app_wrote() {
    for engine in engines() {
        let f = field(1);
        let rig = Rig::new(engine, &f);
        settle(&rig);
        rig.compose(&f, "");
        {
            let _busy = rig.engine.busy.lock();
            rig.keys(&f, &[SPACE]);
            f.finish();
            rig.keys(&f, &[N, I, SPACE]);
        }
        // The space's commit goes, the one of the keys after the press stays.
        shows(&f, "ni你", false);
        rig.compose(&f, "ni你");
    }
}

/// The user goes on at once and types the same word again, before the server has even seen the reset.
#[test]
fn the_same_word_typed_again_at_once_is_kept() {
    for engine in engines() {
        for other_field in [false, true] {
            let (a, b) = (field(1), field(2));
            let rig = Rig::new(engine.clone(), &a);
            settle(&rig);
            rig.compose(&a, "");
            let to = if other_field { &b } else { &a };
            for round in 0..2 {
                {
                    let _busy = rig.engine.busy.lock();
                    if round == 0 {
                        if other_field {
                            a.unmark_text();
                            text_edit::set_handler(Some(b.clone()));
                            text_edit::invalidate_character_coordinates();
                        } else {
                            a.finish();
                        }
                    }
                    rig.keys(to, &[N, I, RETURN]);
                }
                let before = if other_field { "" } else { "ni" };
                shows(to, &format!("{before}{}", "ni".repeat(round + 1)), false);
            }
            assert_eq!(a.text(), if other_field { "ni" } else { "ninini" });
        }
    }
}

/// Within the first second it is not known yet whether the server hands the marker key back. The first field had the focus
/// for a moment only.
#[test]
fn keys_for_the_second_field_count_at_once() {
    for (commits, waits) in [(false, false), (false, true), (true, false), (true, true)] {
        let (a, b) = (field(1), field(2));
        let rig = Rig::new(Engine { commits, keeps: true, ..Default::default() }, &a);
        rig.keys(&a, &[N, I]);
        if waits { shows(&a, "ni", true); }
        a.unmark_text();
        text_edit::set_handler(Some(b.clone()));
        text_edit::invalidate_character_coordinates();
        rig.keys(&b, &[N, I, SPACE]);
        shows(&b, "你", false);
        // A key that the server hands back is for this field too.
        rig.keys(&b, &[RETURN]);
        until("the return key", || b.log().iter().any(|l| l.contains("Newline")).then_some(()));
        if waits { assert_eq!(a.text(), "ni"); }
    }
}

/// LH-16: the server answers a key only after the user has gone on to another field.
#[test]
fn late_text_does_not_land_in_the_field_that_was_clicked_since() {
    for engine in engines().into_iter().chain([Engine { keeps: true, silent: true, ..Default::default() }]) {
        let (a, b) = (field(1), field(2));
        let rig = Rig::new(engine, &a);
        settle(&rig);
        rig.keys(&a, &[Q]);
        text_edit::set_handler(Some(b.clone()));
        text_edit::invalidate_character_coordinates();
        rig.wait("reset");
        if rig.engine.silent { std::thread::sleep(Duration::from_millis(1100)); }
        rig.compose(&b, "");
        assert_eq!((a.text().as_str(), b.text().as_str()), ("", "ni"));
    }
}

#[test]
fn a_commit_of_text_the_app_took_out_is_kept() {
    let f = field(1);
    let rig = Rig::new(Engine { commits: true, early: true, ..Default::default() }, &f);
    rig.compose(&f, "");
    f.cancel();
    shows(&f, "ni", false);
}

/// It is known after the first time: the next field takes what is typed at once.
#[test]
fn a_server_that_never_answers_a_reset_holds_up_only_the_first_field_after_it() {
    let (a, b) = (field(1), field(2));
    let rig = Rig::new(Engine { keeps: true, silent: true, ..Default::default() }, &a);
    let go = |to: &Arc<Field>| {
        text_edit::set_handler(Some(to.clone()));
        text_edit::invalidate_character_coordinates();
        rig.wait("reset");
    };
    rig.keys(&a, &[Q]);
    go(&b);
    std::thread::sleep(Duration::from_millis(1100));
    rig.compose(&b, "");
    b.unmark_text();
    go(&a);
    rig.keys(&a, &[N, I, SPACE]);
    shows(&a, "你", false);
    go(&b);
    rig.keys(&b, &[N, I, SPACE]);
    shows(&b, "ni你", false);
}

#[test]
fn a_server_that_never_answers_a_reset_gets_and_gives_keys() {
    let f = field(1);
    let rig = Rig::new(Engine { keeps: true, silent: true, ..Default::default() }, &f);
    rig.compose(&f, "");
    f.finish();
    std::thread::sleep(Duration::from_millis(1100));
    rig.compose(&f, "ni");
    rig.keys(&f, &[SPACE]);
    shows(&f, "ni你", false);
}

/// The marker key is for the server only: the app sees no key, and no modifier or shortcut comes of it.
#[test]
fn the_marker_key_reaches_neither_the_app_nor_the_text() {
    let f = field(1);
    let rig = Rig::new(Engine::default(), &f);
    rig.compose(&f, "");
    drain_inputs();
    f.finish();
    // The one that asks whether the server hands it back, and the one after the reset.
    rig.wait("marker");
    rig.wait("marker");
    rig.compose(&f, "ni");
    // `n` and `i`, which went through the input method; the server here has no names for them.
    let keys: Vec<_> = drain_inputs().into_iter().filter(|e| e.kind == 20).map(|e| (e.a as u32, e.seq & 0xff)).collect();
    assert_eq!(keys, [(0, 0), (0, 0)]);
    assert!(f.log().iter().all(|l| l.starts_with("mark ")), "{:?}", f.log());
}

/// 15-33: a commit that carries a keysym and no string is typed all the same.
#[test]
fn a_commit_of_a_keysym_alone_is_typed() {
    let _one = ENVIRONMENT.lock();
    let server = xserver::XServer::start();
    {
        let mut s = server.state();
        s.keysyms = vec![[0; 2]; 120];
        s.keysyms[18] = [0x65, 0x45];
    }
    std::env::remove_var("WAYLAND_DISPLAY");
    std::env::set_var("LITH_LINUX_DISPLAY", "x11");
    std::env::set_var("DISPLAY", server.display());
    std::env::set_var("XMODIFIERS", "@im=lithfake");
    let session = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    let _scope = lapis_host::session::enter(session);
    let field = Arc::new(Field::default());
    text_edit::set_handler(Some(field.clone()));
    let window = Window::open(64, 48, 0xff00_00ff).expect("X11 window");
    let Some(lapis_host::linux::RawSurface::X11 { window: id, .. }) = window.raw() else { panic!("X11 surface") };
    server.state().focus(id, 9, 0);
    let (tx, rx) = mpsc::channel();
    start_fake(&server.display(), tx);
    while rx.recv_timeout(Duration::from_secs(10)).expect("the input method gets the focus") != "focus" {}
    {
        let mut s = server.state();
        s.key(id, 26, 0, true);
        s.key(id, 26, 0, false);
    }
    until("the symbol's character", || (field.text() == "e").then_some(()));
    window.close();
    text_edit::set_handler(None);
}
