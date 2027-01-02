//! An in-process X server with just what the Linux kernel's X11 paths ask for (windows, properties, selections, events,
//! the core keyboard map; XKB answers as a bare extension). It has what Xvfb cannot give a test: it dies, loses a
//! client or reorders events on command, and it runs on a box without X. Its little-endian codec is its own, not x11rb's.
#![allow(dead_code)]
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex, MutexGuard};
use x11rb::protocol::xproto::{BackingStore, Depth, EventMask, Format, ImageOrder, Screen, Setup, VisualClass, Visualtype};
use x11rb::x11_utils::Serialize;

pub const ROOT: u32 = 0x100;
const VISUAL: u32 = 0x101;
pub const MIN_KEYCODE: u8 = 8;
/// XKB's major opcode and event code
pub const XKB: u8 = 135;
pub const XKB_EVENT: u8 = 85;

struct Client {
    stream: TcpStream,
    seq: u16,
}
#[derive(Default)]
pub struct State {
    clients: HashMap<u32, Client>,
    atoms: Vec<String>,
    props: HashMap<(u32, u32), (u32, u8, Vec<u8>)>,
    /// selection → (owner window, its client)
    selections: HashMap<u32, (u32, u32)>,
    /// window → the client that made it
    windows: HashMap<u32, u32>,
    masks: HashMap<(u32, u32), u32>,
    /// keycode - MIN_KEYCODE → keysyms (two columns)
    pub keysyms: Vec<[u32; 2]>,
    /// Requests seen, as `major` or, for XKB, `XKB << 8 | minor`
    pub requests: Vec<u32>,
    /// Atoms of the properties read, in order
    pub reads: Vec<u32>,
    /// Report a large property's unread tail without allocating it, once for the matching type.
    pub property_tail: Option<(u32, u32)>,
    /// How long a release of a selection is on its way; zero: not at all.
    pub release_delay: std::time::Duration,
    /// Client messages to the root window, as (window, type, data): requests to the window manager
    pub to_manager: Vec<(u32, u32, [u32; 5])>,
    /// window → the cursor it was given last (0: the parent's)
    pub cursors: HashMap<u32, u32>,
    /// cursor id → the cursor-font glyph it was created with
    pub cursor_glyphs: HashMap<u32, u16>,
    /// window → properties present when the window was first mapped
    pub props_at_map: HashMap<u32, HashMap<u32, (u32, Vec<u8>)>>,
    /// SetInputFocus fails: a window manager has not mapped the window yet
    pub refuse_focus: bool,
    dead: bool,
}

pub struct XServer {
    port: u16,
    state: Arc<Mutex<State>>,
}

fn u16at(b: &[u8], i: usize) -> u16 {
    u16::from_le_bytes([b[i], b[i + 1]])
}
fn u32at(b: &[u8], i: usize) -> u32 {
    u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]])
}
fn words(v: &[u32]) -> Vec<u8> {
    v.iter().flat_map(|w| w.to_le_bytes()).collect()
}

impl State {
    pub fn atom(&mut self, name: &str) -> u32 {
        // 1..=68 are the predefined atoms; the few used by name here keep their numbers through AtomEnum.
        let i = self.atoms.iter().position(|a| a == name).unwrap_or_else(|| {
            self.atoms.push(name.into());
            self.atoms.len() - 1
        });
        i as u32 + 100
    }
    /// A 32-byte event (or error) to one client, stamped with its sequence number.
    fn post(&mut self, client: u32, mut event: Vec<u8>) {
        event.resize(32, 0);
        if let Some(c) = self.clients.get_mut(&client) {
            event[2..4].copy_from_slice(&c.seq.to_le_bytes());
            let _ = c.stream.write_all(&event);
        }
    }
    fn reply(&mut self, client: u32, data: u8, fields: &[u8], tail: &[u8]) {
        let mut b = vec![1, data, 0, 0];
        b.extend_from_slice(&(tail.len().div_ceil(4) as u32).to_le_bytes());
        b.extend_from_slice(fields);
        b.resize(32, 0);
        b.extend_from_slice(tail);
        while b.len() % 4 != 0 {
            b.push(0);
        }
        if let Some(c) = self.clients.get_mut(&client) {
            b[2..4].copy_from_slice(&c.seq.to_le_bytes());
            let _ = c.stream.write_all(&b);
        }
    }
    /// To every client that selected `mask` on `window`.
    fn notify(&mut self, window: u32, mask: EventMask, event: &[u8]) {
        let to: Vec<u32> = self.masks.iter()
            .filter(|((w, _), m)| *w == window && *m & u32::from(mask) != 0)
            .map(|((_, c), _)| *c).collect();
        for c in to {
            self.post(c, event.to_vec());
        }
    }
    /// To the window's own client (what a zero event mask in SendEvent means).
    pub fn post_owner(&mut self, window: u32, event: Vec<u8>) {
        if let Some(c) = self.windows.get(&window).copied() {
            self.post(c, event);
        }
    }
    fn property_notify(&mut self, window: u32, atom: u32, deleted: bool) {
        let mut e = vec![28, 0, 0, 0];
        e.extend(words(&[window, atom, 1]));
        e.push(deleted.into());
        self.notify(window, EventMask::PROPERTY_CHANGE, &e);
    }
    pub fn exists(&self, window: u32) -> bool {
        self.windows.contains_key(&window)
    }
    pub fn destroy(&mut self, window: u32) {
        let mut e = vec![17, 0, 0, 0];
        e.extend(words(&[window, window]));
        self.notify(window, EventMask::STRUCTURE_NOTIFY, &e);
        self.windows.remove(&window);
        self.masks.retain(|(w, _), _| *w != window);
        self.props.retain(|(w, _), _| *w != window);
        self.selections.retain(|_, (w, _)| *w != window);
    }
    fn gone(&mut self, client: u32) {
        self.clients.remove(&client);
        self.masks.retain(|(_, c), _| *c != client);
        let mine: Vec<u32> = self.windows.iter().filter(|(_, c)| **c == client).map(|(w, _)| *w).collect();
        for w in mine {
            self.destroy(w);
        }
    }
    fn attributes(&mut self, client: u32, window: u32, mask: u32, values: &[u8]) {
        if mask & 0x4000 != 0 {
            let at = (mask & 0x3fff).count_ones() as usize * 4;
            self.cursors.insert(window, u32at(values, at));
        }
        if mask & 0x800 != 0 {
            let at = (mask & 0x7ff).count_ones() as usize * 4;
            self.masks.insert((window, client), u32at(values, at));
        }
    }
    fn request(&mut self, client: u32, r: &[u8]) {
        if let Some(c) = self.clients.get_mut(&client) {
            c.seq = c.seq.wrapping_add(1);
        }
        let seen = if r[0] == XKB { u32::from(XKB) << 8 | u32::from(r[1]) } else { r[0].into() };
        self.requests.push(seen);
        match r[0] {
            1 => {
                let window = u32at(r, 4);
                self.windows.insert(window, client);
                self.attributes(client, window, u32at(r, 28), &r[32..]);
            }
            2 => self.attributes(client, u32at(r, 4), u32at(r, 8), &r[12..]),
            4 => self.destroy(u32at(r, 4)),
            8 => {
                let window = u32at(r, 4);
                self.props_at_map.entry(window).or_insert_with(|| {
                    self.props
                        .iter()
                        .filter(|((w, _), _)| *w == window)
                        .map(|((_, a), (ty, _, data))| (*a, (*ty, data.clone())))
                        .collect()
                });
                let mut e = vec![19, 0, 0, 0];
                e.extend(words(&[window, window]));
                self.notify(window, EventMask::STRUCTURE_NOTIFY, &e);
                self.expose(window);
            }
            12 => {
                let (window, mask) = (u32at(r, 4), u32::from(u16at(r, 8)));
                if mask & 12 == 12 {
                    let w = u32at(&r[12..], (mask & 3).count_ones() as usize * 4) as u16;
                    let h = u32at(&r[12..], (mask & 7).count_ones() as usize * 4) as u16;
                    self.resize(window, w, h);
                }
            }
            16 => {
                let n = u16at(r, 4) as usize;
                let atom = self.atom(std::str::from_utf8(&r[8..8 + n]).unwrap());
                self.reply(client, 0, &words(&[atom]), &[]);
            }
            18 => {
                let (window, atom) = (u32at(r, 4), u32at(r, 8));
                let bytes = u32at(r, 20) as usize * (r[16] as usize / 8);
                self.set_property(window, atom, u32at(r, 12), r[16], r[24..24 + bytes].to_vec());
            }
            19 => {
                let key = (u32at(r, 4), u32at(r, 8));
                if self.props.remove(&key).is_some() {
                    self.property_notify(key.0, key.1, true);
                }
            }
            20 => {
                let key = (u32at(r, 4), u32at(r, 8));
                self.reads.push(key.1);
                let Some((ty, format, data)) = self.props.get(&key).cloned() else {
                    return self.reply(client, 0, &[], &[]);
                };
                let from = (u32at(r, 16) as usize * 4).min(data.len());
                let to = (from + u32at(r, 20) as usize * 4).min(data.len());
                let part = &data[from..to];
                let mut after = u32::try_from(data.len() - to).unwrap();
                if let Some((_, bytes)) = self.property_tail.filter(|&(target, _)| target == ty) {
                    after += bytes;
                    self.property_tail = None;
                }
                self.reply(client, format, &words(&[ty, after, (part.len() / (format as usize / 8)) as u32]), part);
                if r[1] != 0 && after == 0 {
                    self.props.remove(&key);
                    self.property_notify(key.0, key.1, true);
                }
            }
            22 => {
                let (owner, selection) = (u32at(r, 4), u32at(r, 8));
                let old = if owner == 0 { self.selections.remove(&selection) } else { self.selections.insert(selection, (owner, client)) };
                if let Some((w, c)) = old.filter(|(w, _)| *w != owner) {
                    self.selection_clear(c, w, selection);
                }
            }
            23 => {
                let owner = self.selections.get(&u32at(r, 4)).map_or(0, |o| o.0);
                self.reply(client, 0, &words(&[owner]), &[]);
            }
            24 => {
                let (requestor, selection, target, property) = (u32at(r, 4), u32at(r, 8), u32at(r, 12), u32at(r, 16));
                if let Some((owner, c)) = self.selections.get(&selection).copied() {
                    let mut e = vec![30, 0, 0, 0];
                    e.extend(words(&[u32at(r, 20), owner, requestor, selection, target, property]));
                    self.post(c, e);
                } else {
                    let mut e = vec![31, 0, 0, 0];
                    e.extend(words(&[u32at(r, 20), requestor, selection, target, 0]));
                    self.post(client, e);
                }
            }
            25 if u32at(r, 4) == ROOT => {
                let e = &r[12..44];
                self.to_manager.push((u32at(e, 4), u32at(e, 8), std::array::from_fn(|i| u32at(e, 12 + i * 4))));
            }
            15 => self.reply(client, 0, &words(&[ROOT, ROOT, 0]), &[]),
            25 => {
                let mut e = r[12..44].to_vec();
                e[0] |= 0x80;
                if self.windows.contains_key(&u32at(r, 4)) {
                    self.post_owner(u32at(r, 4), e);
                } else {
                    // BadWindow, which a client that keeps talking to a dead peer gets back
                    let mut error = vec![0, 3, 0, 0];
                    error.extend(words(&[u32at(r, 4)]));
                    error.extend([0, 0, 25]);
                    self.post(client, error);
                }
            }
            26 | 31 => self.reply(client, 0, &[], &[]),
            40 => self.reply(client, 1, &[], &[]),
            42 if self.refuse_focus => {
                // BadMatch, some time after the client went on
                let mut error = vec![0, 8, 0, 0];
                error.extend(words(&[u32at(r, 4)]));
                error.extend([0, 0, 42]);
                self.post(client, error);
            }
            43 => self.reply(client, 0, &words(&[ROOT]), &[]),
            94 => {
                self.cursor_glyphs.insert(u32at(r, 4), u16at(r, 16));
            }
            98 => {
                let n = u16at(r, 4) as usize;
                let known = &r[8..8 + n] == b"XKEYBOARD";
                self.reply(client, 0, &if known { [1, XKB, XKB_EVENT, 137] } else { [0; 4] }, &[]);
            }
            101 => {
                let (first, count) = ((r[4] - MIN_KEYCODE) as usize, r[5] as usize);
                let syms: Vec<u32> = (first..first + count).flat_map(|i| self.keysyms.get(i).copied().unwrap_or_default()).collect();
                self.reply(client, 2, &[], &words(&syms));
            }
            XKB if r[1] == 0 => self.reply(client, 1, &[1, 0, 0, 0], &[]),
            XKB if r[1] == 21 => self.reply(client, 3, &words(&[1, 1]), &[]),
            // libxkbcommon-x11, where installed, asks for the whole keymap: BadRequest, as from a server that has none.
            // Without an answer it would wait forever. (1 is SelectEvents, which has no reply.)
            XKB if r[1] != 1 => {
                let mut error = vec![0, 1, 0, 0, 0, 0, 0, 0];
                error.extend([r[1], 0, XKB]);
                self.post(client, error);
            }
            // Requests without a reply: GCs, images, fonts, focus, grabs released, XKB SelectEvents …
            _ => {}
        }
    }
    /// A property's type and bytes.
    pub fn property(&self, window: u32, atom: u32) -> Option<(u32, Vec<u8>)> {
        self.props.get(&(window, atom)).map(|(ty, _, data)| (*ty, data.clone()))
    }
    pub fn set_property(&mut self, window: u32, atom: u32, ty: u32, format: u8, data: Vec<u8>) {
        self.props.insert((window, atom), (ty, format, data));
        self.property_notify(window, atom, false);
    }
    pub fn selection_clear(&mut self, client: u32, window: u32, selection: u32) {
        let mut e = vec![29, 0, 0, 0];
        e.extend(words(&[1, window, selection]));
        self.post(client, e);
    }
    /// The owner of `selection` hears only now that it lost it once, before it took it again.
    pub fn late_selection_clear(&mut self, selection: &str) {
        let atom = self.atom(selection);
        let (window, client) = self.selections[&atom];
        self.selection_clear(client, window, atom);
    }
    /// A FocusIn (9) / FocusOut (10) with its mode (0 normal, 1 grab, 2 ungrab).
    pub fn focus(&mut self, window: u32, kind: u8, mode: u8) {
        let mut e = vec![kind, 3, 0, 0];
        e.extend(words(&[window]));
        e.push(mode);
        self.post_owner(window, e);
    }
    /// ConfigureNotify: the window has another size.
    pub fn resize(&mut self, window: u32, width: u16, height: u16) {
        let mut e = vec![22, 0, 0, 0];
        e.extend(words(&[window, window, 0, 0]));
        for v in [width, height, 0, 0] { e.extend(v.to_le_bytes()); }
        self.post_owner(window, e);
    }
    /// The whole of a window has to be drawn again.
    pub fn expose(&mut self, window: u32) {
        let mut e = vec![12, 0, 0, 0];
        e.extend(words(&[window, 0, 0, 0]));
        self.post_owner(window, e);
    }
    /// XkbNewKeyboardNotify: what a client that uses XKB gets instead of MappingNotify.
    pub fn new_keyboard(&mut self, window: u32) {
        self.post_owner(window, vec![XKB_EVENT, 0]);
    }
    pub fn key(&mut self, window: u32, code: u8, state: u16, down: bool) {
        let mut e = vec![if down { 2 } else { 3 }, code, 0, 0];
        e.extend(words(&[1, ROOT, window, 0, 0, 0]));
        e.extend(state.to_le_bytes());
        e.push(1);
        self.post_owner(window, e);
    }
    pub fn motion(&mut self, window: u32, time: u32, root: (i16, i16), at: (i16, i16)) {
        self.pointer_event(6, 0, window, time, root, at, 1);
    }
    pub fn button(&mut self, window: u32, detail: u8, time: u32, root: (i16, i16), at: (i16, i16), down: bool) {
        self.pointer_event(if down { 4 } else { 5 }, detail, window, time, root, at, 1);
    }
    pub fn leave(&mut self, window: u32, time: u32, root: (i16, i16), at: (i16, i16)) {
        self.pointer_event(8, 0, window, time, root, at, 0);
    }
    fn pointer_event(&mut self, code: u8, detail: u8, window: u32, time: u32, root: (i16, i16), at: (i16, i16), tail: u8) {
        let mut e = vec![code, detail, 0, 0];
        e.extend(words(&[time, ROOT, window, 0]));
        for v in [root.0, root.1, at.0, at.1] {
            e.extend(v.to_le_bytes());
        }
        e.extend(0u16.to_le_bytes());
        e.push(tail);
        self.post_owner(window, e);
    }
}

fn setup(client: u32) -> Vec<u8> {
    let visual = Visualtype {
        visual_id: VISUAL, class: VisualClass::TRUE_COLOR, bits_per_rgb_value: 8, colormap_entries: 256,
        red_mask: 0xff0000, green_mask: 0xff00, blue_mask: 0xff,
    };
    let screen = Screen {
        root: ROOT, default_colormap: 0x102, white_pixel: 0xffffff, black_pixel: 0, current_input_masks: EventMask::NO_EVENT,
        width_in_pixels: 640, height_in_pixels: 480, width_in_millimeters: 160, height_in_millimeters: 120,
        min_installed_maps: 1, max_installed_maps: 1, root_visual: VISUAL, backing_stores: BackingStore::NOT_USEFUL,
        save_unders: false, root_depth: 24, allowed_depths: vec![Depth { depth: 24, visuals: vec![visual] }],
    };
    let mut s = Setup {
        status: 1, protocol_major_version: 11, protocol_minor_version: 0, length: 0, release_number: 1,
        resource_id_base: client << 21, resource_id_mask: 0x1f_ffff, motion_buffer_size: 0, maximum_request_length: 0xffff,
        image_byte_order: ImageOrder::LSB_FIRST, bitmap_format_bit_order: ImageOrder::LSB_FIRST,
        bitmap_format_scanline_unit: 32, bitmap_format_scanline_pad: 32, min_keycode: MIN_KEYCODE, max_keycode: 255,
        vendor: b"lith".to_vec(), pixmap_formats: vec![Format { depth: 24, bits_per_pixel: 32, scanline_pad: 32 }], roots: vec![screen],
    };
    s.length = ((s.serialize().len() - 8) / 4) as u16;
    s.serialize()
}

fn client(state: &Mutex<State>, id: u32, mut stream: TcpStream) -> std::io::Result<()> {
    let mut head = [0; 12];
    stream.read_exact(&mut head)?;
    let auth = (u16at(&head, 6) as usize).next_multiple_of(4) + (u16at(&head, 8) as usize).next_multiple_of(4);
    stream.read_exact(&mut vec![0; auth])?;
    {
        let mut s = state.lock().unwrap();
        let mut out = stream.try_clone()?;
        out.write_all(&setup(id))?;
        s.clients.insert(id, Client { stream: out, seq: 0 });
    }
    loop {
        let mut request = vec![0; 4];
        stream.read_exact(&mut request)?;
        request.resize(u16at(&request, 2) as usize * 4, 0);
        stream.read_exact(&mut request[4..])?;
        // SetSelectionOwner(None): wait outside the lock, so that other clients are served first.
        if request[0] == 22 && u32at(&request, 4) == 0 {
            let delay = state.lock().unwrap().release_delay;
            std::thread::sleep(delay);
        }
        state.lock().unwrap().request(id, &request);
    }
}

impl XServer {
    pub fn start() -> Self {
        // x11rb ignores a socket path in DISPLAY
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let state = Arc::new(Mutex::new(State::default()));
        let shared = Arc::downgrade(&state);
        std::thread::spawn(move || {
            for (id, stream) in (1..).zip(listener.incoming()) {
                let (Some(state), Ok(stream)) = (shared.upgrade(), stream) else { return };
                if state.lock().unwrap().dead { return }
                let _ = stream.set_nodelay(true);
                std::thread::spawn(move || {
                    let _ = client(&state, id, stream);
                    state.lock().unwrap().gone(id);
                });
            }
        });
        Self { port, state }
    }
    /// The `DISPLAY` value.
    pub fn display(&self) -> String {
        format!("127.0.0.1:{}", self.port - 6000)
    }
    pub fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }
    /// The program that owns `selection` dies.
    pub fn disconnect_selection(&self, selection: &str) {
        let mut s = self.state();
        let atom = s.atom(selection);
        let (_, client) = s.selections[&atom];
        let _ = s.clients[&client].stream.shutdown(std::net::Shutdown::Both);
    }
    /// The server dies: every connection breaks at once.
    pub fn kill(&self) {
        let mut s = self.state();
        s.dead = true;
        for c in s.clients.values() {
            let _ = c.stream.shutdown(std::net::Shutdown::Both);
        }
    }
}
impl Drop for XServer {
    fn drop(&mut self) {
        self.kill();
    }
}

pub fn until<T>(what: &str, mut f: impl FnMut() -> Option<T>) -> T {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        if let Some(v) = f() {
            return v;
        }
        assert!(std::time::Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}
