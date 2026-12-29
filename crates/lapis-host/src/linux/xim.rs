//! X11 IME fallback: a minimal XIM client over x11rb (x11rb has
//! no XIM and no XIM crate is used), so IBus / Fcitx5's XIM
//! frontends reach the session's synchronous input handler.
//!
//! Subset: X transport 0.0 (a ClientMessage of 20 bytes, or a property for longer
//! messages; replies also in `_XIM_MOREDATA` chunks), protocol 1.0
//! in little-endian, static event flow. On-the-spot input style
//! (XIMPreeditCallbacks | XIMStatusNothing): PREEDIT_START / DRAW / CARET /
//! DONE become marked text, COMMIT becomes inserted text; the candidate window
//! follows `spotLocation` (preeditAttributes). Keys go to the server by
//! FORWARD_EVENT when its event mask asks for KeyPress; keys it hands back
//! run the key bindings. Strings are COMPOUND_TEXT: every charset
//! encoding_rs knows decodes; CNS 11643 becomes U+FFFD.
//! The server is chosen by `XMODIFIERS=@im=<name>`; without it there is no XIM.
//! It may start late, die and come back: `XIM_SERVERS` on the root window announces it, its window's end is the end of the session.
use super::composition::Composition;
use super::ime::{self, ImeClient, Key, Router};
use crate::session::{self, WindowHostEndpoint};
use crate::text_edit::{self, NOT_FOUND};
use std::sync::Arc;
use std::time::{Duration, Instant};
use parking_lot::Mutex;
use x11rb::connection::Connection as _;
use x11rb::protocol::xproto::{
    AtomEnum, ChangeWindowAttributesAux, ClientMessageEvent, ConnectionExt as _, CreateWindowAux, EventMask, PropMode, WindowClass,
};
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

pub(crate) mod op {
    pub const CONNECT: u8 = 1;
    pub const CONNECT_REPLY: u8 = 2;
    pub const ERROR: u8 = 20;
    pub const OPEN: u8 = 30;
    pub const OPEN_REPLY: u8 = 31;
    pub const REGISTER_TRIGGERKEYS: u8 = 34;
    pub const SET_EVENT_MASK: u8 = 37;
    pub const ENCODING_NEGOTIATION: u8 = 38;
    pub const ENCODING_NEGOTIATION_REPLY: u8 = 39;
    pub const CREATE_IC: u8 = 50;
    pub const CREATE_IC_REPLY: u8 = 51;
    pub const SET_IC_VALUES: u8 = 54;
    pub const SET_IC_VALUES_REPLY: u8 = 55;
    pub const SET_IC_FOCUS: u8 = 58;
    pub const UNSET_IC_FOCUS: u8 = 59;
    pub const FORWARD_EVENT: u8 = 60;
    pub const SYNC: u8 = 61;
    pub const SYNC_REPLY: u8 = 62;
    pub const COMMIT: u8 = 63;
    pub const RESET_IC: u8 = 64;
    pub const RESET_IC_REPLY: u8 = 65;
    pub const PREEDIT_START: u8 = 73;
    pub const PREEDIT_START_REPLY: u8 = 74;
    pub const PREEDIT_DRAW: u8 = 75;
    pub const PREEDIT_CARET: u8 = 76;
    pub const PREEDIT_CARET_REPLY: u8 = 77;
    pub const PREEDIT_DONE: u8 = 78;
}

/// XIMPreeditCallbacks | XIMStatusNothing
const STYLE_ON_THE_SPOT: u32 = 0x0002 | 0x0400;
/// XIMPreeditNothing | XIMStatusNothing (the server draws everything)
const STYLE_ROOT: u32 = 0x0008 | 0x0400;
/// X KeyPressMask
const KEY_PRESS_MASK: u32 = 1;

/// A little-endian XIM message under construction.
#[derive(Default)]
pub(crate) struct W(pub Vec<u8>);
impl W {
    pub fn u8(&mut self, v: u8) -> &mut Self {
        self.0.push(v);
        self
    }
    pub fn u16(&mut self, v: u16) -> &mut Self {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    pub fn u32(&mut self, v: u32) -> &mut Self {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    pub fn bytes(&mut self, b: &[u8]) -> &mut Self {
        self.0.extend_from_slice(b);
        self
    }
    pub fn pad4(&mut self) -> &mut Self {
        while !self.0.len().is_multiple_of(4) {
            self.0.push(0);
        }
        self
    }
    /// Header (opcode, 0, length in 4-byte units) + the padded body.
    pub fn message(&mut self, opcode: u8) -> Vec<u8> {
        self.pad4();
        let mut m = vec![opcode, 0];
        m.extend_from_slice(&((self.0.len() / 4) as u16).to_le_bytes());
        m.extend_from_slice(&self.0);
        m
    }
}

/// A little-endian reader that yields 0 past the end (a short message parses as empty fields).
pub(crate) struct R<'a> {
    b: &'a [u8],
    at: usize,
}
impl<'a> R<'a> {
    pub fn new(b: &'a [u8]) -> Self {
        R { b, at: 0 }
    }
    pub fn u8(&mut self) -> u8 {
        let v = self.b.get(self.at).copied().unwrap_or(0);
        self.at += 1;
        v
    }
    pub fn u16(&mut self) -> u16 {
        u16::from_le_bytes([self.u8(), self.u8()])
    }
    pub fn u32(&mut self) -> u32 {
        u32::from_le_bytes([self.u8(), self.u8(), self.u8(), self.u8()])
    }
    pub fn take(&mut self, n: usize) -> &'a [u8] {
        let s = self.at.min(self.b.len());
        let e = (self.at + n).min(self.b.len());
        self.at += n;
        &self.b[s..e]
    }
    pub fn left(&self) -> usize {
        self.b.len().saturating_sub(self.at)
    }
}

/// XIMATTR / XICATTR lists of XIM_OPEN_REPLY: (id, name).
fn attr_list(b: &[u8]) -> Vec<(u16, String)> {
    let mut r = R::new(b);
    let mut out = Vec::new();
    while r.left() >= 6 {
        let id = r.u16();
        let _ty = r.u16();
        let n = r.u16() as usize;
        let name = String::from_utf8_lossy(r.take(n)).into_owned();
        // pad(2 + n)
        r.take((4 - (2 + n) % 4) % 4);
        out.push((id, name));
    }
    out
}

/// The character of a keysym: Latin-1 and Unicode keysyms say it themselves, the older ones are in libxkbcommon.
fn keysym_char(sym: u32) -> Option<char> {
    match sym {
        0x20..=0x7e | 0xa0..=0xff => char::from_u32(sym),
        0x0100_0100..=0x0110_ffff => char::from_u32(sym - 0x0100_0000),
        _ => super::xkb::keysym_char(sym),
    }
}

/// COMPOUND_TEXT → text. A server sends each character in the first charset of its locale that has it, so
/// Chinese arrives as GB2312, JIS X 0208 or KS C 5601 before it arrives as UTF-8. CNS 11643 becomes U+FFFD.
pub(crate) fn decode_ctext(b: &[u8]) -> String {
    use encoding_rs::{Encoding, EUC_JP, EUC_KR, GBK};
    fn put(out: &mut String, charset: &'static Encoding, bytes: &[u8]) {
        out.push_str(&charset.decode_without_bom_handling(bytes).0);
    }
    /// One character of a set named by the final byte of its designation; `wide` sets take two bytes.
    fn one(out: &mut String, wide: bool, set: u8, c: &[u8]) {
        let (a, b) = (c[0] | 0x80, c.get(1).map_or(0, |b| b | 0x80));
        match (wide, set) {
            (true, b'A') => put(out, GBK, &[a, b]),
            (true, b'B') => put(out, EUC_JP, &[a, b]),
            (true, b'C') => put(out, EUC_KR, &[a, b]),
            (true, b'D') => put(out, EUC_JP, &[0x8f, a, b]),
            // JIS X 0201 katakana
            (false, b'I') => put(out, EUC_JP, &[0x8e, a]),
            _ => out.push('\u{fffd}'),
        }
    }
    /// The right halves of ISO 8859, by final byte.
    fn latin(set: u8) -> Option<&'static Encoding> {
        Encoding::for_label(match set {
            b'B' => b"iso-8859-2",
            b'C' => b"iso-8859-3",
            b'D' => b"iso-8859-4",
            b'F' => b"iso-8859-7",
            b'G' => b"iso-8859-6",
            b'H' => b"iso-8859-8",
            b'L' => b"iso-8859-5",
            b'M' => b"iso-8859-9",
            _ => return None,
        })
    }
    let mut out = String::new();
    // (two bytes a character, final byte); the left half starts as ASCII and the right one as Latin-1.
    let (mut left, mut right) = ((false, b'B'), (false, b'A'));
    // The right half holds a 96-character set (ISO 8859).
    let mut iso = true;
    let mut i = 0;
    while i < b.len() {
        let rest = &b[i..];
        if rest.starts_with(b"\x1b%G") {
            let text = &rest[3..];
            let end = text.windows(3).position(|w| w == b"\x1b%@").unwrap_or(text.len());
            out.push_str(&String::from_utf8_lossy(&text[..end]));
            i += (3 + end + 3).min(rest.len());
        } else if rest.starts_with(b"\x1b%/") && rest.len() >= 6 {
            // Extended segment: a charset by name, up to STX, then its bytes.
            let len = (rest[4] & 0x7f) as usize * 128 + (rest[5] & 0x7f) as usize;
            let body = &rest[6..(6 + len).min(rest.len())];
            let split = body.iter().position(|&c| c == 2).unwrap_or(body.len());
            let name = String::from_utf8_lossy(&body[..split]).to_lowercase();
            let text = body.get(split + 1..).unwrap_or(&[]);
            let label = if name.starts_with("big5") { "big5" } else { name.strip_suffix("-0").unwrap_or(&name) };
            match Encoding::for_label(label.as_bytes()) {
                Some(charset) => put(&mut out, charset, text),
                None => out.push('\u{fffd}'),
            }
            i += 6 + body.len();
        } else if rest[0] == 0x1b {
            // Designation: intermediates 0x20..=0x2f, then a final byte.
            let n = rest[1..].iter().take_while(|c| (0x20..=0x2f).contains(*c)).count();
            let set = rest.get(1 + n).copied().unwrap_or(0);
            let wide = rest.get(1) == Some(&b'$');
            match rest[1..1 + n].last() {
                Some(b')') => (right, iso) = ((wide, set), false),
                Some(b'-') => (right, iso) = ((wide, set), true),
                Some(b'(' | b'$') => left = (wide, set),
                _ => {}
            }
            i += 2 + n;
        } else {
            let c = rest[0];
            let (wide, set) = if c < 0x80 { left } else { right };
            if c & 0x7f < 0x20 {
                if c < 0x80 { out.push(c as char); }
                i += 1;
            } else if wide {
                let n = rest.len().min(2);
                if n == 2 { one(&mut out, true, set, &rest[..2]); }
                i += n;
            } else {
                match latin(set) {
                    _ if c < 0x80 && matches!(set, b'B' | b'J') => out.push(c as char),
                    _ if c >= 0x80 && iso && set == b'A' => out.push(c as char),
                    Some(charset) if c >= 0x80 && iso => put(&mut out, charset, &[c]),
                    _ => one(&mut out, false, set, &rest[..1]),
                }
                i += 1;
            }
        }
    }
    out
}

/// What the server says about the text.
#[derive(Clone, Copy, PartialEq)]
enum Says { Commit, Preedit, End }

/// What the client knows of the server.
#[derive(Default)]
struct Session {
    /// The last thing the server said about the text was a commit to this field.
    committed: bool,
    /// The server's communication window (after _XIM_XCONNECT)
    server: u32,
    im: u16,
    ic: u16,
    attrs_im: Vec<(u16, String)>,
    attrs_ic: Vec<(u16, String)>,
    forward_mask: u32,
    style: u32,
    /// The server is ready for keys (XIM_CREATE_IC_REPLY arrived)
    ready: bool,
    focused: bool,
    spot: Option<(i16, i16)>,
    /// Chunks of a multi-ClientMessage message
    partial: Vec<u8>,
    /// The field that owns the input context, even while another window has the keyboard.
    editor: Option<u64>,
    held: Held,
}

/// Resets, and what the server has made of them. IBus ignores a reset without the focus and shows the old composition again
/// at the next one, so a reset goes out before UNSET_IC_FOCUS and before the next key.
///
/// IBus answers RESET_IC before its engine has seen it. The release of a key without a symbol follows each reset instead:
/// the server hands it back in the order of the keys, and engines leave releases alone (a press without a symbol switches
/// ibus-hangul off). What arrived before that is from before the reset ([`Held::old`]). What the engine committed on the
/// reset can come a moment later still, so a second one goes out then: until it is back, the text that the app wrote is
/// not taken again.
#[derive(Default)]
struct Held {
    text: Composition,
    /// The server got a key or drew something since the last reset: it may hold a composition.
    dirty: bool,
    /// The app ended the composition, and the reset is not sent yet.
    ended: bool,
    /// The window has the focus back, and no key went out since. The server may hold a composition from before.
    back: bool,
    /// A reset went out at that time. It can be too early for the engine: there is one more before the next key, and what
    /// the server draws in the first moment is the composition that is over. After that a panel can begin another one.
    again: bool,
    /// The reset that went out when the window came back. The server clears its composition when the window loses the
    /// keyboard and shows it when that returns: none of this is a new one, even if it is read after the next keys went out.
    came_back: u32,
    /// The server cleared its composition while the window was away. The text has it still.
    emptied: bool,
    /// Resets sent, and those the server is done with.
    resets: u32,
    seen: Seen,
    /// The last of them when the focus came to this field. One input context serves every field in turn, and nothing in a
    /// message says which: what is from before that belongs to another one.
    field: u32,
    sent: Option<Instant>,
    /// The server left a reset without an answer: nothing waits for one until it answers again. Without waiting, late text
    /// cannot be told from new, and it can land in the next field.
    silent: bool,
    /// Whether the server hands the marker key back (None: not known yet), and when it was asked.
    marks: Option<bool>,
    asked: Option<Instant>,
    /// Replies to resets that came before that was known. They count if it does not.
    replies: u32,
    /// Keys went out before the marker key was asked for, and after.
    keyed: (bool, bool),
}
/// How many resets the server had handled, and how many of them can have no more consequences.
#[derive(Clone, Copy, Default)]
struct Seen { done: u32, settled: u32 }

/// How long the server has to be done with a reset.
const RESET_ANSWER: Duration = Duration::from_secs(1);

impl Held {
    /// Notices that the app ended the composition. `h`: the field that has the focus.
    fn look(&mut self, h: Option<&dyn crate::text_edit::TextInputHandler>) {
        self.ended |= self.text.ended(h, self.resets + 1, true);
    }
    /// The server has drawn into `h`: see [`Composition::draw`].
    fn draw(&mut self, h: &dyn crate::text_edit::TextInputHandler, went_on: Option<(u64, Vec<u16>)>) {
        self.text.draw(h, went_on);
        self.dirty |= self.text.shown();
    }
    /// Whether what arrived at `seen` is from before the last reset.
    fn old(&self, seen: Seen) -> bool {
        seen.done < self.resets + u32::from(self.ended)
    }
    /// What to insert for a commit that arrived at `seen`.
    fn commit(&mut self, seen: Seen, text: Vec<u16>) -> Vec<u16> {
        if !self.old(seen) { self.text.changes(false); }
        self.text.commit(text, |reset| seen.done < reset, |reset| seen.settled < reset)
    }
    /// A reset goes out: its number.
    fn reset(&mut self) -> u32 {
        // Keep the oldest unanswered reset's deadline until the server makes progress.
        if self.seen.done == self.resets { self.sent = Some(Instant::now()); }
        self.resets += 1;
        (self.ended, self.dirty) = (false, false);
        self.again = self.back;
        if self.back { self.came_back = self.resets; }
        if self.silent { self.seen = Seen { done: self.resets, settled: self.resets }; }
        self.resets
    }
    /// One more reset about the same text.
    fn once_more(&mut self) -> u32 {
        self.back = false;
        let n = self.reset();
        self.text.renumber(n);
        n
    }
    /// The server hands no marker key back: its replies count.
    fn unmarked(&mut self) {
        self.marks = Some(false);
        for _ in 0..std::mem::take(&mut self.replies) { self.replied(); }
    }
    /// The server has sent what comes of a key. It answers in order, so the marker key that went out before all of them does
    /// not come back. If it does after all, [`Self::returned`] knows better.
    fn heard(&mut self) {
        if self.marks.is_none() && self.keyed == (false, true) { self.unmarked(); }
    }
    /// The server has answered a reset, and it hands no marker key back.
    fn replied(&mut self) {
        self.silent = false;
        let done = (self.seen.done + 1).min(self.resets);
        if done > self.seen.done { self.sent = Some(Instant::now()); }
        self.seen = Seen { done, settled: done };
    }
    /// Whether what the server draws is still the composition that ended when the window came back.
    fn over(&self, seen: Seen) -> bool {
        seen.done < self.came_back || self.ended && self.back
            || self.again && (seen.settled < self.resets || self.sent.is_some_and(|t| t.elapsed() <= RESET_ANSWER))
    }
    /// Marker `n` is back. The next one to send: two follow each reset.
    fn returned(&mut self, n: u32) -> Option<u32> {
        let late = self.marks.replace(true) == Some(false);
        self.replies = 0;
        let reset = n / 2;
        // Resets went out without a marker key in the meantime.
        if late && reset < self.resets { return Some(2 * self.resets); }
        if reset > 0 { self.silent = false; }
        if n % 2 == 1 {
            self.seen.settled = self.seen.settled.max(reset);
            return None;
        }
        if reset > self.seen.done {
            self.seen.done = reset;
            self.sent = Some(Instant::now());
        }
        (reset > 0 && reset == self.resets).then_some(n + 1)
    }
    /// The time of a server that says nothing. True: this has to be reported.
    fn expire(&mut self) -> bool {
        let late = |t: Option<Instant>| t.is_some_and(|t| t.elapsed() > RESET_ANSWER);
        let mut said = false;
        if self.marks.is_none() && late(self.asked) {
            self.unmarked();
            said = true;
        }
        if self.seen.done < self.resets && late(self.sent) {
            self.seen = Seen { done: self.resets, settled: self.resets };
            self.silent = true;
            said = true;
        }
        said
    }
}

fn scalar_offset(text: &[u16], count: i32) -> u64 {
    char::decode_utf16(text.iter().copied()).take(count.max(0) as usize)
        .map(|c| c.map_or(1, |ch| ch.len_utf16() as u64)).sum()
}

fn scalar_count(text: &[u16]) -> i32 {
    char::decode_utf16(text.iter().copied()).count() as i32
}

fn apply_preedit_caret(h: &dyn text_edit::TextInputHandler, pos: i32, dir: u16) -> Option<u32> {
    let (base, len) = h.marked_range();
    if base == NOT_FOUND {
        return None;
    }
    let (current, _) = h.substring(base, len)?;
    let total = scalar_count(&current);
    let cur_units = h.selected_range().0.saturating_sub(base).min(current.len() as u64) as usize;
    let cur = scalar_count(&current[..cur_units]);
    let target = match dir {
        0 => cur.saturating_add(pos.max(1)),
        1 => cur.saturating_sub(pos.max(1)),
        8 => 0,
        9 => total,
        11 => cur,
        _ => pos,
    }
    .clamp(0, total);
    let at = base + scalar_offset(&current, target);
    if h.selected_range() != (at, 0) {
        h.set_selected_range(at, at);
    }
    Some(target as u32)
}

/// A delayed letter follows the preedit when the IME no longer takes keys. Unmarking for a command like Tab would
/// mark the key as handled even if the command itself is unhandled.
fn before_fallback(h: &dyn text_edit::TextInputHandler, key: &Key) {
    if key.intent() == Some(text_edit::EditIntent::InsertText) && h.has_marked_text() { h.unmark_text(); }
}

pub(crate) struct Xim {
    conn: Arc<RustConnection>,
    session: Arc<WindowHostEndpoint>,
    router: std::sync::Weak<Router>,
    /// Our communication window
    comm: u32,
    /// The application window (clientWindow / focusWindow)
    window: u32,
    root: u32,
    scale: f64,
    /// `XIM_SERVERS` on the root window, and the selection `@server=<name>` our server owns
    servers: u32,
    selection: u32,
    atoms: Atoms,
    state: Arc<Mutex<Session>>,
    /// Held while focus, resets and keys go out: the UI's thread and the window's both send them, and their order counts.
    order: Mutex<()>,
    /// A key that no layout has a symbol for (0: there is none). See [`Held`].
    marker: u8,
    window_focus: std::sync::atomic::AtomicBool,
    /// Properties for messages over 20 bytes, used in turn.
    data: Vec<u32>,
    sent: std::sync::atomic::AtomicU32,
}

#[derive(Clone, Copy)]
struct Atoms {
    transport: u32,
    xconnect: u32,
    protocol: u32,
    moredata: u32,
}

/// `XMODIFIERS=@im=<name>` → name.
pub(crate) fn server_name(modifiers: &str) -> Option<&str> {
    modifiers.split('@').find_map(|m| m.strip_prefix("im=")).map(str::trim).filter(|n| !n.is_empty() && *n != "none")
}

impl Xim {
    /// The client of the server named by XMODIFIERS, whether or not that is running yet.
    pub(crate) fn start(conn: Arc<RustConnection>, session: Arc<WindowHostEndpoint>, router: &Arc<Router>, root: u32, window: u32, scale: f64) -> Option<Arc<Self>> {
        let modifiers = std::env::var("XMODIFIERS").ok()?;
        let name = server_name(&modifiers)?;
        let atom = |n: &[u8]| conn.intern_atom(false, n).ok()?.reply().ok().map(|r| r.atom);
        let servers = atom(b"XIM_SERVERS")?;
        let selection = atom(format!("@server={name}").as_bytes())?;
        let atoms = Atoms {
            transport: atom(b"TRANSPORT")?,
            xconnect: atom(b"_XIM_XCONNECT")?,
            protocol: atom(b"_XIM_PROTOCOL")?,
            moredata: atom(b"_XIM_MOREDATA")?,
        };
        let data = (0..16).map(|i| atom(format!("_LITH_XIM_{i}").as_bytes())).collect::<Option<Vec<_>>>()?;
        let comm = conn.generate_id().ok()?;
        conn.create_window(0, comm, root, 0, 0, 1, 1, 0, WindowClass::INPUT_ONLY, 0, &CreateWindowAux::new().event_mask(EventMask::PROPERTY_CHANGE))
            .ok()?;
        let (min, max) = (conn.setup().min_keycode, conn.setup().max_keycode);
        let map = conn.get_keyboard_mapping(min, max - min + 1).ok().and_then(|c| c.reply().ok());
        let marker = map.and_then(|m| {
            m.keysyms.chunks(m.keysyms_per_keycode.max(1).into()).position(|s| s.iter().all(|s| *s == 0)).map(|i| min + i as u8)
        });
        let xim = Arc::new(Xim {
            conn,
            session,
            router: Arc::downgrade(router),
            comm,
            window,
            root,
            scale,
            servers,
            selection,
            atoms,
            state: Default::default(),
            order: Mutex::new(()),
            marker: marker.unwrap_or(0),
            window_focus: Default::default(),
            data,
            sent: Default::default(),
        });
        xim.connect();
        Some(xim)
    }

    /// Starts the transport handshake if the server is there.
    fn connect(&self) {
        let listed = self
            .conn
            .get_property(false, self.root, self.servers, AtomEnum::ATOM, 0, 1024)
            .ok()
            .and_then(|c| c.reply().ok())
            .is_some_and(|r| r.value32().is_some_and(|mut v| v.any(|a| a == self.selection)));
        if listed && self.owner() != 0 {
            let transport = self.atoms.transport;
            let _ = self.conn.convert_selection(self.comm, self.selection, transport, transport, x11rb::CURRENT_TIME);
            let _ = self.conn.flush();
        }
    }

    fn owner(&self) -> u32 {
        self.conn.get_selection_owner(self.selection).ok().and_then(|c| c.reply().ok()).map_or(0, |r| r.owner)
    }

    /// The server's window is gone: keys go to the key bindings again, and nobody will finish the marked text.
    fn lost(&self) {
        self.clear_marked();
        *self.state.lock() = Session::default();
    }

    fn clear_marked(&self) {
        self.with_handler(Says::End, move |h, state, seen| {
            {
                let held = &mut state.lock().held;
                if seen.done < held.came_back { return; }
                if held.old(seen) { return held.text.skip(true); }
                held.text.changes(false);
            }
            if h.has_marked_text() { h.set_marked_text(&[], (0, 0), (NOT_FOUND, 0)); }
        });
    }

    /// A composition stays one while another window has the keyboard, as with GTK: IBus keeps it too, and ignores a reset that
    /// comes after the focus of the other window, so it cannot be ended here.
    pub(crate) fn set_window_focus(&self, focused: bool) {
        self.window_focus.store(focused, std::sync::atomic::Ordering::Relaxed);
        self.update();
    }

    /// Sends one XIM message to the server. Transport 0.0, which _XIM_XCONNECT asked for, carries up to 20 bytes in a
    /// ClientMessage and anything longer in a property of the server's window; IBus drops a message split into chunks.
    fn send(&self, msg: &[u8]) {
        let server = self.state.lock().server;
        if server == 0 {
            return;
        }
        let ev = if msg.len() <= 20 {
            let mut data = [0u8; 20];
            data[..msg.len()].copy_from_slice(msg);
            ClientMessageEvent::new(8, server, self.atoms.protocol, data)
        } else {
            // A fresh property each time while the server may still be reading the last ones.
            let i = self.sent.fetch_add(1, std::sync::atomic::Ordering::Relaxed) as usize % self.data.len();
            let _ = self.conn.change_property8(PropMode::APPEND, server, self.data[i], AtomEnum::STRING, msg);
            ClientMessageEvent::new(32, server, self.atoms.protocol, [msg.len() as u32, self.data[i], 0, 0, 0])
        };
        let _ = self.conn.send_event(false, server, EventMask::NO_EVENT, ev);
        let _ = self.conn.flush();
    }

    /// Pump thread: an X event. Returns true when it was ours; a key the server
    /// handed back goes to `back` as `(keycode, state, time)`, in the order of the messages: one event can carry several.
    pub(crate) fn event(&self, e: &Event, back: &mut dyn FnMut((u8, u16, u32))) -> bool {
        match e {
            Event::SelectionNotify(s) if s.requestor == self.comm && s.selection == self.selection => {
                let ok = s.property != 0
                    && self
                        .conn
                        .get_property(true, self.comm, s.property, AtomEnum::ANY, 0, 1024)
                        .ok()
                        .and_then(|c| c.reply().ok())
                        .is_some_and(|r| String::from_utf8_lossy(&r.value).contains("X/"));
                let owner = self.owner();
                if ok && owner != 0 {
                    // _XIM_XCONNECT: our window and transport version 0.0
                    let ev = ClientMessageEvent::new(32, owner, self.atoms.xconnect, [self.comm, 0, 0, 0, 0]);
                    let _ = self.conn.send_event(false, owner, EventMask::NO_EVENT, ev);
                    let _ = self.conn.flush();
                }
                true
            }
            Event::ClientMessage(c) if c.window == self.comm => {
                if c.type_ == self.atoms.xconnect && c.format == 32 {
                    let server = c.data.as_data32()[0];
                    {
                        // XIM_SERVERS can change twice while one server starts: the first answer counts.
                        let mut s = self.state.lock();
                        if s.server != 0 { return true; }
                        s.server = server;
                    }
                    let watch = ChangeWindowAttributesAux::new().event_mask(EventMask::STRUCTURE_NOTIFY);
                    let _ = self.conn.change_window_attributes(server, &watch);
                    self.send(&W::default().u8(b'l').u8(0).u16(1).u16(0).u16(0).message(op::CONNECT));
                } else if c.format == 8 && (c.type_ == self.atoms.protocol || c.type_ == self.atoms.moredata) {
                    let mut s = self.state.lock();
                    s.partial.extend_from_slice(&c.data.as_data8());
                    if c.type_ == self.atoms.protocol {
                        let buf = std::mem::take(&mut s.partial);
                        drop(s);
                        self.messages(&buf, back);
                    }
                } else if c.format == 32 && c.type_ == self.atoms.protocol {
                    // Large data in a property: [length, property]
                    let d = c.data.as_data32();
                    let reply = self.conn.get_property(true, self.comm, d[1], AtomEnum::ANY, 0, d[0].div_ceil(4)).ok().and_then(|c| c.reply().ok());
                    if let Some(r) = reply {
                        self.messages(&r.value, back);
                    }
                }
                true
            }
            Event::PropertyNotify(p) if p.window == self.root && p.atom == self.servers => {
                if self.state.lock().server == 0 {
                    self.connect();
                }
                true
            }
            Event::DestroyNotify(d) if d.window != self.window => {
                if d.window == self.state.lock().server {
                    self.lost();
                }
                true
            }
            // It was gone before we could watch it.
            Event::Error(e) if e.bad_value != 0 && e.bad_value == self.state.lock().server => {
                self.lost();
                true
            }
            _ => false,
        }
    }

    /// One buffer can carry several messages (and trailing chunk padding).
    fn messages(&self, buf: &[u8], back: &mut dyn FnMut((u8, u16, u32))) {
        let mut at = 0;
        while at + 4 <= buf.len() {
            let opcode = buf[at];
            let len = u16::from_le_bytes([buf[at + 2], buf[at + 3]]) as usize * 4;
            if opcode == 0 {
                break;
            }
            let body = &buf[(at + 4).min(buf.len())..(at + 4 + len).min(buf.len())];
            self.message(opcode, body, back);
            at += 4 + len;
        }
    }

    fn ids(&self) -> (u16, u16) {
        let s = self.state.lock();
        (s.im, s.ic)
    }

    fn reply_ids(&self, opcode: u8) {
        let (im, ic) = self.ids();
        self.send(&W::default().u16(im).u16(ic).message(opcode));
    }

    fn message(&self, opcode: u8, body: &[u8], back: &mut dyn FnMut((u8, u16, u32))) {
        let mut r = R::new(body);
        match opcode {
            op::CONNECT_REPLY => {
                let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
                    .iter()
                    .find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))
                    .unwrap_or_else(|| "C".into());
                let name = &locale.as_bytes()[..locale.len().min(255)];
                self.send(&W::default().u8(name.len() as u8).bytes(name).message(op::OPEN));
            }
            op::OPEN_REPLY => {
                let im = r.u16();
                let n = r.u16() as usize;
                let attrs_im = attr_list(r.take(n));
                let n = r.u16() as usize;
                r.u16();
                let attrs_ic = attr_list(r.take(n));
                {
                    let mut s = self.state.lock();
                    (s.im, s.attrs_im, s.attrs_ic) = (im, attrs_im, attrs_ic);
                }
                let mut w = W::default();
                let enc = b"COMPOUND_TEXT";
                let mut list = W::default();
                list.u8(enc.len() as u8).bytes(enc);
                w.u16(im).u16(list.0.len() as u16).bytes(&list.0).pad4().u16(0).u16(0);
                self.send(&w.message(op::ENCODING_NEGOTIATION));
            }
            op::ENCODING_NEGOTIATION_REPLY => self.create_ic(STYLE_ON_THE_SPOT),
            op::CREATE_IC_REPLY => {
                r.u16();
                let ic = r.u16();
                {
                    let mut s = self.state.lock();
                    s.ic = ic;
                    s.ready = true;
                    s.focused = false;
                    s.spot = None;
                    if s.forward_mask == 0 {
                        // Static event flow without SET_EVENT_MASK: forward key presses.
                        s.forward_mask = KEY_PRESS_MASK;
                    }
                }
                self.update();
            }
            op::SET_EVENT_MASK => {
                r.u16();
                r.u16();
                self.state.lock().forward_mask = r.u32().max(KEY_PRESS_MASK);
            }
            op::ERROR => {
                // A server without on-the-spot: retry once with the root style.
                let retry = {
                    let s = self.state.lock();
                    !s.ready && s.style == STYLE_ON_THE_SPOT
                };
                if retry {
                    self.create_ic(STYLE_ROOT);
                }
            }
            op::SYNC => self.reply_ids(op::SYNC_REPLY),
            op::FORWARD_EVENT => {
                r.u16();
                r.u16();
                let flag = r.u16();
                r.u16();
                let ev = r.take(32);
                let time = if ev.len() == 32 { u32::from_le_bytes([ev[4], ev[5], ev[6], ev[7]]) } else { 0 };
                // A KeyPress the server did not consume: [type, keycode, seq, time, root, event, child, x, y, ex, ey, state, …]
                if ev.len() == 32 && self.is_marker(ev[1], time) {
                    let next = self.state.lock().held.returned(time - 1);
                    if let Some(n) = next { self.mark(n); }
                } else if ev.len() == 32 && ev[0] & 0x7f == 2 && self.accepts_input() {
                    self.state.lock().held.heard();
                    if self.answers_this_field() { back((ev[1], u16::from_le_bytes([ev[28], ev[29]]), time)); }
                }
                if flag & 1 != 0 {
                    self.reply_ids(op::SYNC_REPLY);
                }
            }
            op::COMMIT => {
                r.u16();
                r.u16();
                let flag = r.u16();
                let text = match flag & 6 {
                    2 => {
                        let n = r.u16() as usize;
                        Some(decode_ctext(r.take(n)))
                    }
                    // A keysym and no string.
                    4 => {
                        r.u16();
                        keysym_char(r.u32()).map(String::from)
                    }
                    6 => {
                        r.u16();
                        r.u32();
                        let n = r.u16() as usize;
                        Some(decode_ctext(r.take(n)))
                    }
                    _ => None,
                };
                if let Some(t) = text.filter(|t| !t.is_empty()) {
                    self.with_handler(Says::Commit, move |h, state, seen| {
                        let text = state.lock().held.commit(seen, t.encode_utf16().collect());
                        if !text.is_empty() { h.insert_text(&text, (NOT_FOUND, 0)); }
                    });
                }
                if flag & 1 != 0 {
                    self.reply_ids(op::SYNC_REPLY);
                }
            }
            op::PREEDIT_START => {
                let (im, ic) = self.ids();
                // No length limit
                self.send(&W::default().u16(im).u16(ic).u32(u32::MAX >> 1).message(op::PREEDIT_START_REPLY));
            }
            op::PREEDIT_DRAW => {
                r.u16();
                r.u16();
                let caret = r.u32() as i32;
                let first = r.u32() as i32;
                let mut length = r.u32() as i32;
                let status = r.u32();
                let text = if status & 1 != 0 {
                    String::new()
                } else {
                    let n = r.u16() as usize;
                    decode_ctext(r.take(n))
                };
                self.with_handler(Says::Preedit, move |h, state, seen| {
                    {
                        let held = &mut state.lock().held;
                        // The window is back, and the composition ended while it was away: the server clears and shows it once more.
                        if held.over(seen) { return; }
                        if held.old(seen) { return held.text.skip(text.is_empty()); }
                        if !text.is_empty() && held.again { (held.again, held.back) = (false, false); }
                        held.text.changes(!text.is_empty());
                        if std::mem::take(&mut held.emptied) && first == 0 { length = i32::MAX; }
                    }
                    // XIM indices count scalar values. Translate against the authoritative
                    // marked range, including surrogate pairs and a caret outside the edit.
                    let (base, len) = h.marked_range();
                    let units: Vec<u16> = text.encode_utf16().collect();
                    if base == NOT_FOUND {
                        // Nothing to clear: it must not replace what the user has selected since.
                        if units.is_empty() { return; }
                        h.set_marked_text(&units, (scalar_offset(&units, caret), 0), (NOT_FOUND, 0));
                        return state.lock().held.draw(h, None);
                    }
                    let place = base;
                    let mut old = h.substring(base, len).map(|v| v.0).unwrap_or_default();
                    let start = base + scalar_offset(&old, first);
                    let end = base + scalar_offset(&old, first.saturating_add(length.max(0)));
                    if start != end || !units.is_empty() {
                        h.replace_preedit(start as u32, end as u32, &units);
                    }
                    old.splice((start - place) as usize..(end.max(start) - place) as usize, units);
                    let (base, len) = h.marked_range();
                    if let Some((current, _)) = h.substring(base, len) {
                        let at = base + scalar_offset(&current, caret);
                        if h.selected_range() != (at, 0) { h.set_selected_range(at, at); }
                    }
                    state.lock().held.draw(h, Some((place, old)));
                });
                self.update();
            }
            op::PREEDIT_CARET => {
                r.u16();
                r.u16();
                let pos = r.u32() as i32;
                let dir = if r.left() >= 2 { r.u16() } else { 10 };
                let _style = r.u16();
                let applied = Arc::new(std::sync::atomic::AtomicU32::new(pos.max(0) as u32));
                let out = applied.clone();
                self.with_handler(Says::Preedit, move |h, state, seen| {
                    {
                        let held = &mut state.lock().held;
                        if held.over(seen) || held.old(seen) { return; }
                    }
                    if let Some(actual) = apply_preedit_caret(h, pos, dir) {
                        out.store(actual, std::sync::atomic::Ordering::Release);
                    }
                });
                self.update();
                let (im, ic) = self.ids();
                self.send(&W::default().u16(im).u16(ic).u32(applied.load(std::sync::atomic::Ordering::Acquire)).message(op::PREEDIT_CARET_REPLY));
            }
            op::PREEDIT_DONE => self.clear_marked(),
            // The app has written the text that some servers put into the reply.
            op::RESET_IC_REPLY => {
                let held = &mut self.state.lock().held;
                match held.marks {
                    Some(false) => held.replied(),
                    None => held.replies += 1,
                    Some(true) => {}
                }
            }
            // REGISTER_TRIGGERKEYS (dynamic flow; we forward statically), SET_IC_VALUES_REPLY, SYNC_REPLY …
            op::REGISTER_TRIGGERKEYS | op::SET_IC_VALUES_REPLY | op::SYNC_REPLY => {}
            _ => {}
        }
    }

    /// Runs `f` on the field the event belongs to, in order with the keys. It also gets how many resets were done when
    /// the event arrived: the event can wait here while the app ends the composition.
    fn with_handler(&self, says: Says, f: impl FnOnce(&dyn crate::text_edit::TextInputHandler, &Mutex<Session>, Seen) + Send + 'static) {
        let (focused, editor, after_commit, seen, late, mine) = {
            let mut s = self.state.lock();
            let late = s.held.expire();
            s.held.heard();
            let mine = s.held.seen.done >= s.held.field;
            (s.focused, s.editor, std::mem::replace(&mut s.committed, mine && says == Says::Commit), s.held.seen, late, mine)
        };
        if late { eprintln!("lith: xim: the input method did not answer within {} s; what it sends now counts as new", RESET_ANSWER.as_secs()); }
        if !focused && says != Says::Commit {
            self.state.lock().held.emptied = true;
            return;
        }
        if !mine { return; }
        let Some(router) = self.router.upgrade() else { return };
        let state = self.state.clone();
        let f = move |h: &dyn crate::text_edit::TextInputHandler| if Some(h.active_session()) == editor && ime::wants_ime(Some(h)) {
            state.lock().held.look(Some(h));
            f(h, &state, seen)
        };
        // One key can commit a word and change or end the composition. Those must not count as answers to the keys after it.
        let marks = says == Says::Preedit;
        session::with(&self.session, || if says == Says::End || (marks && after_commit) { router.ime_more(marks, f) } else { router.ime_event(marks, f) });
    }

    fn attr(&self, ic: bool, name: &str) -> Option<u16> {
        let s = self.state.lock();
        let list = if ic { &s.attrs_ic } else { &s.attrs_im };
        list.iter().find(|(_, n)| n == name).map(|(id, _)| *id)
    }

    fn create_ic(&self, style: u32) {
        let (Some(input_style), Some(client), Some(focus)) =
            (self.attr(true, "inputStyle"), self.attr(true, "clientWindow"), self.attr(true, "focusWindow"))
        else {
            return;
        };
        self.state.lock().style = style;
        let mut attrs = W::default();
        for (id, v) in [(input_style, style), (client, self.window), (focus, self.window)] {
            attrs.u16(id).u16(4).u32(v);
        }
        let im = self.state.lock().im;
        self.send(&W::default().u16(im).u16(attrs.0.len() as u16).bytes(&attrs.0).message(op::CREATE_IC));
    }

    // A key (including a delayed TS reply) can arrive before the next focus sync.
    fn accepts_input(&self) -> bool {
        session::with(&self.session, || ime::wants_ime(text_edit::handler().as_deref()))
    }

    /// Whether the server now answers keys of the field that has the focus.
    fn answers_this_field(&self) -> bool {
        let editor = {
            let mut s = self.state.lock();
            s.held.expire();
            s.editor.filter(|_| s.held.seen.done >= s.held.field)
        };
        session::with(&self.session, || text_edit::handler().is_some_and(|h| Some(h.active_session()) == editor))
    }

    fn is_marker(&self, code: u8, time: u32) -> bool {
        self.marker != 0 && code == self.marker && time.checked_sub(1).is_some_and(|n| n / 2 <= self.state.lock().held.resets)
    }

    /// Asks for the marker key back: the server has then handled what it got before.
    fn mark(&self, n: u32) {
        let (im, ic) = self.ids();
        let mut ev = self.key_event(self.marker, 0, n + 1);
        ev[0] = 3;
        self.send(&W::default().u16(im).u16(ic).u16(0).u16(0).bytes(&ev).message(op::FORWARD_EVENT));
    }

    fn send_reset(&self, n: u32, marks: Option<bool>) {
        self.reply_ids(op::RESET_IC);
        if marks != Some(false) { self.mark(2 * n); }
    }

    /// Under `order`, change focus and reset while the server can hear it. A panel can send text even without a key.
    fn focus(&self, h: Option<&dyn text_edit::TextInputHandler>, discard: bool) {
        let window = self.window_focus.load(std::sync::atomic::Ordering::Relaxed);
        let want = window && h.is_some();
        let (focused, reset, ask) = {
            let mut s = self.state.lock();
            if !s.ready { return; }
            s.held.look(h);
            let focused = s.focused;
            // UNSET_IC_FOCUS can still commit to the old field. Keep it until we can reset on SET_IC_FOCUS.
            let editor = if window && (want || focused) { h.map(|h| h.active_session()) } else { s.editor };
            let changed = editor != s.editor;
            if want != focused { s.held.back = want && s.held.dirty; }
            let forget = s.held.ended || (changed && s.editor.is_some()) || (discard && s.held.dirty);
            let reset = (forget && (want || focused)).then(|| (s.held.reset(), s.held.marks));
            if changed {
                s.held.field = s.held.resets;
                s.committed = false;
                s.editor = editor;
            }
            s.focused = want;
            if self.marker == 0 || s.forward_mask & KEY_PRESS_MASK == 0 { s.held.unmarked(); }
            let ask = want && s.held.marks.is_none() && s.held.asked.is_none();
            if ask { s.held.asked = Some(Instant::now()); }
            (focused, reset, ask)
        };
        if want && !focused { self.reply_ids(op::SET_IC_FOCUS); }
        if let Some((n, marks)) = reset { self.send_reset(n, marks); }
        if !want && focused { self.reply_ids(op::UNSET_IC_FOCUS); }
        if ask { self.mark(0); }
    }

    /// Focus follows window focus and an editable session; the spot follows the caret.
    fn sync(&self) {
        let _order = self.order.lock();
        let spot = session::with(&self.session, || {
            let h = text_edit::handler().filter(|h| ime::wants_ime(Some(&**h)));
            self.focus(h.as_deref(), false);
            h.as_ref().and_then(|h| ime::cursor_rect(&**h)).map(|r| {
                ((r[0] * self.scale).round() as i16, ((r[1] + r[3]) * self.scale).round() as i16)
            })
        });
        let (im, ic, want, old_spot, style) = {
            let s = self.state.lock();
            (s.im, s.ic, s.focused, s.spot, s.style)
        };
        let spot_attr = (self.attr(true, "preeditAttributes"), self.attr(true, "spotLocation"));
        if let (true, Some(p), (Some(pre), Some(loc)), true) = (want, spot, spot_attr, spot != old_spot && style == STYLE_ON_THE_SPOT) {
            self.state.lock().spot = Some(p);
            let mut nested = W::default();
            nested.u16(loc).u16(4).u16(p.0 as u16).u16(p.1 as u16);
            let mut attrs = W::default();
            attrs.u16(pre).u16(nested.0.len() as u16).bytes(&nested.0).pad4();
            self.send(&W::default().u16(im).u16(ic).u16(attrs.0.len() as u16).u16(0).bytes(&attrs.0).message(op::SET_IC_VALUES));
        }
    }

    /// The KeyPress wire event for FORWARD_EVENT.
    fn key_event(&self, code: u8, state: u16, time: u32) -> [u8; 32] {
        let mut e = W::default();
        e.u8(2).u8(code).u16(0).u32(time).u32(self.root).u32(self.window).u32(0);
        e.u16(0).u16(0).u16(0).u16(0).u16(state).u8(1).u8(0);
        e.0.try_into().unwrap_or([0; 32])
    }
}

impl ImeClient for Xim {
    fn update(&self) {
        self.sync();
    }
    fn reset(&self) {
        let _order = self.order.lock();
        session::with(&self.session, || {
            let h = text_edit::handler().filter(|h| ime::wants_ime(Some(&**h)));
            // A composition that began since then stays.
            self.focus(h.as_deref(), h.as_ref().is_none_or(|h| !h.has_marked_text()));
        });
    }
    fn forward(&self, key: &Key) -> bool {
        let Some((code, state, time)) = key.x11 else { return false };
        let _order = self.order.lock();
        // A delayed key can reach a new field before the next frame synchronizes focus.
        let Some(h) = session::with(&self.session, || {
            let h = text_edit::handler().filter(|h| ime::wants_ime(Some(&**h)))?;
            self.focus(Some(&*h), false);
            Some(h)
        }) else { return false };
        let (im, ic, again, marks) = {
            let mut s = self.state.lock();
            if !s.ready { return false; }
            if !s.focused {
                // Unmarking may synchronously invalidate coordinates.
                drop(s);
                drop(_order);
                session::with(&self.session, || before_fallback(&*h, key));
                return false;
            }
            if s.forward_mask & KEY_PRESS_MASK == 0 { return false; }
            let again = std::mem::take(&mut s.held.again).then(|| s.held.once_more());
            (s.held.dirty, s.held.back) = (true, false);
            if s.held.asked.is_some() { s.held.keyed.1 = true } else { s.held.keyed.0 = true }
            (s.im, s.ic, again, s.held.marks)
        };
        if let Some(n) = again { self.send_reset(n, marks); }
        let ev = self.key_event(code, state, time);
        // Asynchronous (flag 0): the result comes back as COMMIT / PREEDIT_* or FORWARD_EVENT.
        self.send(&W::default().u16(im).u16(ic).u16(0).u16(0).bytes(&ev).message(op::FORWARD_EVENT));
        true
    }
    fn wake(&self) {
        let wake = ClientMessageEvent::new(32, self.window, self.servers, [0u32; 5]);
        let _ = self.conn.send_event(false, self.window, EventMask::NO_EVENT, wake);
        let _ = self.conn.flush();
    }
    fn takes_keys(&self) -> bool {
        if !self.accepts_input() { return false; }
        let s = self.state.lock();
        s.ready && s.focused && s.forward_mask & KEY_PRESS_MASK != 0
    }
}

impl Drop for Xim {
    fn drop(&mut self) {
        let _ = self.conn.destroy_window(self.comm);
        let _ = self.conn.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tab_after_focus_out_still_has_its_default_action() {
        use crate::text_edit::TextInputHandler;
        let h = crate::edit_t0_test::Real::new("", &[], false);
        h.set_marked_text(&crate::edit_t0_test::utf16("ni"), (2, 0), (NOT_FOUND, 0));
        let key = Key::plain(crate::keys::K_TAB, 0);
        h.begin_key();
        before_fallback(&*h, &key);
        assert!(ime::interpret(&*h, &key, false));
        assert_eq!(h.end_key(), 2, "unhandled, so TS moves the focus");
        assert!(h.has_marked_text());
    }

    /// A paste holds up what the input method sends. When its turn comes, more resets are done, and it still belongs to the
    /// composition it was sent for.
    #[test]
    fn what_waited_behind_a_paste_counts_by_when_it_came() {
        use crate::{edit_t0_test::{utf16, Real}, text_edit::TextInputHandler};
        let r = Real::new("", &[], false);
        let mut h = Held { marks: Some(true), ..Default::default() };
        r.set_marked_text(&utf16("ni"), (2, 0), (NOT_FOUND, 0));
        h.draw(&*r, None);
        // The window is away, and the app ends the composition. It is back, the next key goes out, and the server handles all.
        r.unmark_text();
        h.look(Some(&*r));
        assert!(h.ended);
        let came = h.seen;
        h.back = true;
        h.reset();
        h.once_more();
        let last = 2 * h.resets;
        assert_eq!(h.returned(last), Some(last + 1));
        h.returned(last + 1);
        // Now the paste is over. The composition shown again is no new one, and the text of the reset is there already.
        assert!(h.over(came));
        assert_eq!(h.commit(came, utf16("ni")), utf16(""));
        // The same word from the keys that came after it is new.
        assert!(!h.over(h.seen) && !h.old(h.seen));
        assert_eq!(h.commit(h.seen, utf16("ni")), utf16("ni"));
    }

    #[test]
    fn another_reset_does_not_postpone_recovery_from_a_silent_server() {
        for marker in [false, true] {
            let mut h = Held { marks: Some(marker), ..Default::default() };
            h.reset();
            h.sent = Instant::now().checked_sub(RESET_ANSWER * 2);
            h.reset();
            assert!(h.expire());
            assert_eq!((h.seen.done, h.seen.settled), (2, 2));
            assert!(h.silent);
        }
    }

    #[test]
    fn a_silent_server_is_waited_for_again_once_it_answers() {
        for marker in [false, true] {
            let mut h = Held { marks: Some(marker), ..Default::default() };
            let waits = |h: &mut Held| { h.reset(); h.old(h.seen) };
            assert!(waits(&mut h));
            h.sent = Instant::now().checked_sub(RESET_ANSWER * 2);
            assert!(h.expire());
            assert!(!h.old(h.seen));
            assert!(!waits(&mut h), "it is not waited for a second time");
            if marker { h.returned(2 * h.resets); } else { h.replied(); }
            assert!(waits(&mut h), "it answers again");
        }
    }

    #[test]
    fn compound_text_decodes_latin1_and_utf8_segments() {
        assert_eq!(decode_ctext(b"abc"), "abc");
        assert_eq!(decode_ctext(b"caf\xe9"), "café");
        assert_eq!(decode_ctext("\x1b%G你好\x1b%@!".as_bytes()), "你好!");
        // GB2312 / JIS X 0208 / KS C 5601 in the right half, and what an en_US server sends for two Chinese characters: both sets in turn.
        assert_eq!(decode_ctext(b"\x1b$)A\xc4\xe3a\xba\xc3"), "你a好");
        assert_eq!(decode_ctext(b"\x1b$)A\xc4\xe3\x1b$)B\xb9\xa5\x1b-A\xe9"), "你好é");
        assert_eq!(decode_ctext(b"\x1b$(B\x39\x25\x1b(Ba"), "好a");
        assert_eq!(decode_ctext(b"\x1b$)C\xc7\xd1"), "한");
        assert_eq!(decode_ctext(b"\x1b-B\xe8"), "č");
        assert_eq!(decode_ctext(b"\x1b%/2\x80\x89big5-0\x02\xa7\x41a"), "你a");
        assert_eq!(decode_ctext(b"\x1b$)G\xc4\xe3a"), "\u{fffd}a");
        assert_eq!(decode_ctext(b"\x1b"), "");
        assert_eq!(decode_ctext(b"\x1b$)A\xc4"), "");
    }

    #[test]
    fn messages_are_padded_little_endian_with_word_lengths() {
        let m = W::default().u8(b'l').u8(0).u16(1).u16(0).u16(0).message(op::CONNECT);
        assert_eq!(m, [1, 0, 2, 0, b'l', 0, 1, 0, 0, 0, 0, 0]);
        let m = W::default().u8(5).bytes(b"zh_CN").message(op::OPEN);
        assert_eq!(m.len(), 4 + 8);
        assert_eq!(&m[..4], &[op::OPEN, 0, 2, 0]);
        // XICATTR list: id, type, name length, name, pad(2 + n)
        let mut l = W::default();
        l.u16(3).u16(10).u16(10).bytes(b"inputStyle").pad4();
        l.u16(4).u16(5).u16(12).bytes(b"clientWindow").pad4();
        assert_eq!(attr_list(&l.0), vec![(3, "inputStyle".into()), (4, "clientWindow".into())]);
        assert_eq!(server_name("@im=fcitx"), Some("fcitx"));
        assert_eq!(server_name("@im=none"), None);
        assert_eq!(server_name(""), None);
    }

    #[test]
    fn preedit_caret_moves_selection_by_scalar_offsets_and_clamps_reply() {
        use crate::{edit_t0_test::{utf16, Real}, text_edit::TextInputHandler};
        let r = Real::new("x", &[], false);
        r.set_selected_range(1, 1);
        r.set_marked_text(&utf16("a😀b"), (4, 0), (NOT_FOUND, 0));
        // Absolute scalar index 2 = after 'a' (1 unit) + '😀' (2 units) -> UTF-16 offset 1 + 3 = 4.
        assert_eq!(apply_preedit_caret(&*r, 2, 10), Some(2));
        assert_eq!(r.selected_range(), (4, 0));
        // Backward 1 scalar lands between 'a' and '😀' -> UTF-16 offset 1 + 1 = 2.
        assert_eq!(apply_preedit_caret(&*r, 1, 1), Some(1));
        assert_eq!(r.selected_range(), (2, 0));
        // Out-of-bounds absolute position clamps to 3 scalars ('a', '😀', 'b' = 4 UTF-16 units -> offset 5).
        assert_eq!(apply_preedit_caret(&*r, 99, 10), Some(3));
        assert_eq!(r.selected_range(), (5, 0));
    }
}
