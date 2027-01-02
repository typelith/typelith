//! X11 fallback: x11rb's pure Rust connection, `PutImage` present,
//! the server's keymap (xkb.rs), keys through the text input router and XIM
//! (xim.rs), XInput2 pointer events with smooth scroll valuators (xi2.rs) when
//! the server has XI 2.1. Covers old desktops and Xvfb CI.
use super::ime::{ImeClient, Key, Router};
use super::xi2::Scroll;
use super::xim::Xim;
use super::answer::Answers;
use super::keymap::{self, Modifiers};
use super::xkb::{self, Keyboard};
use super::{Clock, RawSurface, Surface, TitleBar, IN_CANCEL, IN_DOWN, IN_MOVE, IN_UP};
use crate::session::{self, WindowHostEndpoint};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use parking_lot::Mutex;
use rustix::event::{PollFd, PollFlags, Timespec};
use std::time::{Duration, Instant};
use x11rb::connection::{Connection, RequestConnection as _};
use x11rb::protocol::xproto::{
    self, AtomEnum, ChangeWindowAttributesAux, ConfigureWindowAux, ConnectionExt as _, CreateGCAux, CreateWindowAux,
    EventMask, ImageFormat, ImageOrder, PropMode, VisualClass, WindowClass,
};
use x11rb::errors::ConnectionError;
use x11rb::protocol::sync::{self, ConnectionExt as _, Int64};
use x11rb::protocol::Event;
use x11rb::rust_connection::RustConnection;
use x11rb::wrapper::ConnectionExt as _;

use super::popup::Popup;
enum MenuCommand {
    Open(Popup),
    Activate(u32, u32, bool),
    TitleBar(TitleBar),
}
type Queue = Arc<crossbeam_queue::SegQueue<MenuCommand>>;
fn post_menu(conn: &RustConnection, window: u32, show: u32, queue: &Queue, cmd: MenuCommand) {
    queue.push(cmd);
    let wake = xproto::ClientMessageEvent::new(32, window, show, [0u32; 5]);
    let _ = conn.send_event(false, window, EventMask::NO_EVENT, wake);
    let _ = conn.flush();
}

const FPS: f64 = 60.;
/// Two presses on the title bar this close in time and space toggle maximize (ms, device px).
const DOUBLE_MS: u32 = 400;
const DOUBLE_PX: i32 = 5;
const MOVERESIZE_MOVE: u32 = 8;

fn wm_supports(conn: &RustConnection, root: u32, net_supported: u32, target: u32) -> bool {
    conn.get_property(false, root, net_supported, AtomEnum::ATOM, 0, 1 << 16)
        .ok()
        .and_then(|c| c.reply().ok())
        .and_then(|r| r.value32().map(|mut atoms| atoms.any(|a| a == target)))
        .unwrap_or(false)
}

fn apply_window_state(conn: &RustConnection, root: u32, window: u32, a: StateAtoms, state: u8) -> Result<(), x11rb::errors::ReplyError> {
    let tell = |kind: u32, data: [u32; 5]| super::activate::tell_manager(conn, root, window, kind, data);
    match state {
        2 => tell(a.wm_change_state, [3, 0, 0, 0, 0]),
        0 => {
            conn.map_window(window)?;
            tell(a.net_wm_state, [0, a.fullscreen, 0, 1, 0])?;
            tell(a.net_wm_state, [0, a.max_vert, a.max_horz, 1, 0])
        }
        1 => {
            conn.map_window(window)?;
            tell(a.net_wm_state, [0, a.fullscreen, 0, 1, 0])?;
            tell(a.net_wm_state, [1, a.max_vert, a.max_horz, 1, 0])
        }
        _ => {
            conn.map_window(window)?;
            tell(a.net_wm_state, [1, a.fullscreen, 0, 1, 0])
        }
    }
}

/// The cursor the program asked for, and the edge of the window under the pointer, whose cursor goes before it.
#[derive(Clone, Copy, Default, PartialEq)]
struct CursorState {
    app: u32,
    edge: Option<usize>,
}

fn change_cursor(conn: &RustConnection, window: u32, state: &Mutex<CursorState>, change: impl FnOnce(&mut CursorState)) {
    let mut state = state.lock();
    let before = *state;
    change(&mut state);
    if *state == before {
        return;
    }
    let glyph = state.edge.map_or_else(|| cursor_glyph(state.app), |e| Some(EDGE_GLYPHS[e]));
    let set = || -> Result<(), Box<dyn std::error::Error>> {
        let cursor = match glyph {
            // A cursor whose mask has no pixel.
            None if state.app == super::C_NONE => {
                let (pixmap, gc, cursor) = (conn.generate_id()?, conn.generate_id()?, conn.generate_id()?);
                conn.create_pixmap(1, pixmap, window, 1, 1)?;
                conn.create_gc(gc, pixmap, &CreateGCAux::new().foreground(0))?;
                conn.poly_fill_rectangle(pixmap, gc, &[xproto::Rectangle { x: 0, y: 0, width: 1, height: 1 }])?;
                conn.create_cursor(cursor, pixmap, pixmap, 0, 0, 0, 0, 0, 0, 0, 0)?;
                conn.free_gc(gc)?;
                conn.free_pixmap(pixmap)?;
                cursor
            }
            Some(g) => {
                let font = conn.generate_id()?;
                let cursor = conn.generate_id()?;
                conn.open_font(font, b"cursor")?;
                conn.create_glyph_cursor(cursor, font, font, g, g + 1, 0, 0, 0, 0xffff, 0xffff, 0xffff)?;
                conn.close_font(font)?;
                cursor
            }
            None => 0,
        };
        conn.change_window_attributes(window, &ChangeWindowAttributesAux::new().cursor(cursor))?;
        if cursor != 0 {
            conn.free_cursor(cursor)?;
        }
        conn.flush()?;
        Ok(())
    };
    let _ = set();
}

#[derive(Clone, Copy)]
struct StateAtoms {
    wm_state: u32,
    wm_change_state: u32,
    net_wm_state: u32,
    hidden: u32,
    max_vert: u32,
    max_horz: u32,
    fullscreen: u32,
}

fn read_window_state(conn: &RustConnection, window: u32, a: StateAtoms) -> u8 {
    let atoms: Vec<u32> = conn
        .get_property(false, window, a.net_wm_state, AtomEnum::ATOM, 0, 64)
        .ok()
        .and_then(|c| c.reply().ok())
        .and_then(|r| r.value32().map(Iterator::collect))
        .unwrap_or_default();
    let iconic = conn
        .get_property(false, window, a.wm_state, AtomEnum::ANY, 0, 2)
        .ok()
        .and_then(|c| c.reply().ok())
        .and_then(|r| r.value32().and_then(|mut v| v.next()))
        == Some(3);
    if iconic || atoms.contains(&a.hidden) {
        2
    } else if atoms.contains(&a.fullscreen) {
        3
    } else if atoms.contains(&a.max_vert) && atoms.contains(&a.max_horz) {
        1
    } else {
        0
    }
}

struct X11 {
    menus: Queue,
    show: u32,
    conn: Arc<RustConnection>,
    display: String,
    window: u32,
    root: u32,
    atoms: StateAtoms,
    net_supported: u32,
    gtk_menu: u32,
    custom_title_bar: bool,
    gc: u32,
    depth: u8,
    scale: f64,
    clock: Arc<Clock>,
    mapped: Arc<AtomicBool>,
    obscured: Arc<AtomicBool>,
    exposed: Arc<AtomicBool>,
    closed: Arc<AtomicBool>,
    cursor: Arc<Mutex<CursorState>>,
    extent: Arc<AtomicU64>,
    sync: Arc<FrameSync>,
    staging: Mutex<Vec<u8>>,
}

fn err<E: std::fmt::Debug>(what: &'static str) -> impl FnOnce(E) -> &'static str {
    move |_| what
}

/// `Xft.dpi` from the root window's RESOURCE_MANAGER, as desktops publish it.
fn xft_scale(conn: &RustConnection, root: u32) -> f64 {
    let Ok(Ok(reply)) = conn
        .get_property(false, root, AtomEnum::RESOURCE_MANAGER, AtomEnum::STRING, 0, 1 << 16)
        .map(|c| c.reply())
    else {
        return 1.;
    };
    parse_xft_dpi(&String::from_utf8_lossy(&reply.value)).map_or(1., |dpi| (dpi / 96.).max(1.))
}

pub(crate) fn parse_xft_dpi(resources: &str) -> Option<f64> {
    resources.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        (key.trim() == "Xft.dpi")
            .then(|| value.trim().parse::<f64>().ok())
            .flatten()
            .filter(|d| d.is_finite() && *d > 0.)
    })
}

/// `_NET_WM_SYNC_REQUEST` (EWMH): the window manager shows a new frame of the window once the counter has the value it asked for.
struct FrameSync {
    conn: Arc<RustConnection>,
    session: Arc<WindowHostEndpoint>,
    /// None: a server without the extension
    counter: Option<u32>,
    answers: Answers<Int64>,
}
impl FrameSync {
    fn new(conn: &Arc<RustConnection>, session: &Arc<WindowHostEndpoint>) -> Self {
        let create = || -> Result<Option<u32>, Box<dyn std::error::Error>> {
            if conn.extension_information(sync::X11_EXTENSION_NAME)?.is_none() { return Ok(None); }
            conn.sync_initialize(3, 1)?.reply()?;
            let counter = conn.generate_id()?;
            conn.sync_create_counter(counter, Int64::default())?.check()?;
            Ok(Some(counter))
        };
        Self { conn: conn.clone(), session: session.clone(), counter: create().unwrap_or(None), answers: Answers::new(session.clone()) }
    }
    fn send(&self, value: Int64) {
        if let Some(counter) = self.counter {
            let _ = self.conn.sync_set_counter(counter, value);
            let _ = self.conn.flush();
        }
    }
    fn drawn(&self) {
        if let Some(s) = self.session.scene() { self.answers.drawn(s.seq, |v| self.send(v)); }
    }
}

pub(super) fn open(
    w: i32,
    h: i32,
    clear: u32,
    custom_title_bar: bool,
    session: Arc<WindowHostEndpoint>,
    router: Arc<Router>,
) -> Result<Arc<dyn Surface>, &'static str> {
    let display = std::env::var("DISPLAY").unwrap_or_default();
    let (conn, screen_num) = x11rb::connect(None).map_err(err("cannot connect to the X server"))?;
    let conn = Arc::new(conn);
    let setup = conn.setup();
    let screen = &setup.roots[screen_num];
    let (root, depth, visual) = (screen.root, screen.root_depth, screen.root_visual);
    // PutImage writes the swizzled words verbatim: require the common
    // little-endian 24/32-bit TrueColor layout and say so otherwise.
    let true_color = screen
        .allowed_depths
        .iter()
        .flat_map(|d| d.visuals.iter())
        .find(|v| v.visual_id == visual)
        .is_some_and(|v| {
            v.class == VisualClass::TRUE_COLOR
                && (v.red_mask, v.green_mask, v.blue_mask) == (0xff0000, 0xff00, 0xff)
        });
    let bpp32 = setup
        .pixmap_formats
        .iter()
        .any(|f| f.depth == depth && f.bits_per_pixel == 32);
    if !true_color || !bpp32 || !matches!(depth, 24 | 32) || setup.image_byte_order != ImageOrder::LSB_FIRST {
        return Err("unsupported X11 visual (needs LSB 24/32-bit TrueColor)");
    }
    let scale = xft_scale(&conn, root);
    let (pw, ph) = ((w as f64 * scale).round() as u16, (h as f64 * scale).round() as u16);
    let window = conn.generate_id().map_err(err("X11 id exhausted"))?;
    let events = EventMask::EXPOSURE
        | EventMask::STRUCTURE_NOTIFY
        | EventMask::VISIBILITY_CHANGE
        | EventMask::FOCUS_CHANGE
        | EventMask::PROPERTY_CHANGE
        | EventMask::KEY_PRESS
        | EventMask::KEY_RELEASE
        | EventMask::BUTTON_PRESS
        | EventMask::BUTTON_RELEASE
        | EventMask::POINTER_MOTION
        | EventMask::ENTER_WINDOW
        | EventMask::LEAVE_WINDOW;
    let fill = super::to_bgra(clear) & 0x00ff_ffff;
    conn.create_window(
        depth,
        window,
        root,
        0,
        0,
        pw,
        ph,
        0,
        WindowClass::INPUT_OUTPUT,
        visual,
        &CreateWindowAux::new().background_pixel(fill).event_mask(events),
    )
    .map_err(err("X11 window creation failed"))?;
    let atom = |name: &[u8]| -> Result<u32, &'static str> {
        Ok(conn
            .intern_atom(false, name)
            .map_err(err("X11 atom"))?
            .reply()
            .map_err(err("X11 atom"))?
            .atom)
    };
    let (protocols, delete) = (atom(b"WM_PROTOCOLS")?, atom(b"WM_DELETE_WINDOW")?);
    let atoms = StateAtoms {
        wm_state: atom(b"WM_STATE")?,
        wm_change_state: atom(b"WM_CHANGE_STATE")?,
        net_wm_state: atom(b"_NET_WM_STATE")?,
        hidden: atom(b"_NET_WM_STATE_HIDDEN")?,
        max_vert: atom(b"_NET_WM_STATE_MAXIMIZED_VERT")?,
        max_horz: atom(b"_NET_WM_STATE_MAXIMIZED_HORZ")?,
        fullscreen: atom(b"_NET_WM_STATE_FULLSCREEN")?,
    };
    let (sync_request, sync_counter) = (atom(b"_NET_WM_SYNC_REQUEST")?, atom(b"_NET_WM_SYNC_REQUEST_COUNTER")?);
    let (net_supported, moveresize, gtk_menu) = (
        atom(b"_NET_SUPPORTED")?,
        atom(b"_NET_WM_MOVERESIZE")?,
        atom(b"_GTK_SHOW_WINDOW_MENU")?,
    );
    let motif_hints = if custom_title_bar { Some(atom(b"_MOTIF_WM_HINTS")?) } else { None };
    let sync = Arc::new(FrameSync::new(&conn, &session));
    let (net_name, utf8) = (atom(b"_NET_WM_NAME")?, atom(b"UTF8_STRING")?);
    let name = super::app_name();
    let title = name.as_bytes();
    // Whose window it is. The process means something only together with the machine it runs on.
    let (net_pid, host) = (atom(b"_NET_WM_PID")?, std::fs::read_to_string("/proc/sys/kernel/hostname").unwrap_or_default());
    let class = format!("{name}\0{name}\0");
    let gc = conn.generate_id().map_err(err("X11 id exhausted"))?;
    let setup_window = || -> Result<(), x11rb::errors::ConnectionError> {
        if let Some(motif) = motif_hints {
            // MWM_HINTS_DECORATIONS (1 << 1) with decorations = 0, set before MapWindow so no frame flashes.
            conn.change_property32(PropMode::REPLACE, window, motif, motif, &[2, 0, 0, 0, 0])?;
        }
        match sync.counter {
            Some(counter) => {
                conn.change_property32(PropMode::REPLACE, window, protocols, AtomEnum::ATOM, &[delete, sync_request])?;
                conn.change_property32(PropMode::REPLACE, window, sync_counter, AtomEnum::CARDINAL, &[counter])?;
            }
            None => { conn.change_property32(PropMode::REPLACE, window, protocols, AtomEnum::ATOM, &[delete])?; }
        }
        conn.change_property8(PropMode::REPLACE, window, AtomEnum::WM_NAME, AtomEnum::STRING, title)?;
        conn.change_property8(PropMode::REPLACE, window, net_name, utf8, title)?;
        conn.change_property8(PropMode::REPLACE, window, AtomEnum::WM_CLASS, AtomEnum::STRING, class.as_bytes())?;
        if !host.trim_end().is_empty() {
            conn.change_property8(PropMode::REPLACE, window, AtomEnum::WM_CLIENT_MACHINE, AtomEnum::STRING, host.trim_end().as_bytes())?;
            conn.change_property32(PropMode::REPLACE, window, net_pid, AtomEnum::CARDINAL, &[std::process::id()])?;
        }
        conn.create_gc(gc, window, &CreateGCAux::new())?;
        conn.map_window(window)?;
        conn.flush()
    };
    setup_window().map_err(err("X11 window setup failed"))?;
    keyboard_events(&conn);
    // The root window's properties: the keyboard rules below, and the input methods (xim.rs).
    let _ = conn.change_window_attributes(root, &ChangeWindowAttributesAux::new().event_mask(EventMask::PROPERTY_CHANGE));
    let rules = atom(b"_XKB_RULES_NAMES")?;
    let keys = keymap(&conn, &display, root, rules);
    // XI2 pointer events replace the core ones on this window (no double delivery).
    let scroll = Scroll::enable(&conn, window);
    if scroll.is_some() {
        let core = events.remove(EventMask::POINTER_MOTION | EventMask::BUTTON_PRESS | EventMask::BUTTON_RELEASE);
        let _ = conn.change_window_attributes(window, &ChangeWindowAttributesAux::new().event_mask(core));
        let _ = conn.flush();
    }
    // XIM (XMODIFIERS=@im=…): the handshake runs on the pump as its events arrive.
    let xim = Xim::start(conn.clone(), session.clone(), &router, root, window, scale);
    if let Some(x) = &xim {
        router.set_ime(Some(x.clone()));
    }

    let clock = Arc::new(Clock::default());
    let mapped = Arc::new(AtomicBool::new(false));
    let extent = Arc::new(AtomicU64::new(pack(pw, ph)));
    let obscured = Arc::new(AtomicBool::new(false));
    let exposed = Arc::new(AtomicBool::new(false));
    let closed = Arc::new(AtomicBool::new(false));
    let initial_state = read_window_state(&conn, window, atoms);
    let window_state = Arc::new(AtomicU8::new(initial_state));
    super::publish(&session, w as f64, h as f64, scale, FPS, 0, initial_state);
    let menus = Queue::default();
    let show = atom(b"_LAPIS_POPUP")?;
    let acted = atom(super::activate::ACTED)?;
    let cursor = Arc::new(Mutex::new(CursorState::default()));
    let pump = Pump {
        menus: menus.clone(), show, acted, atoms, moveresize, gtk_menu, custom_title_bar,
        popup: None, gc, depth, menu_pixels: Vec::new(),
        conn: conn.clone(),
        window,
        root,
        delete,
        protocols,
        sync_request,
        sync: sync.clone(),
        asked: Int64::default(),
        scale,
        session,
        display: display.clone(),
        rules,
        keys,
        mods: Modifiers::default(),
        router,
        xim,
        scroll,
        cursor: cursor.clone(),
        pointer: PointerState::default(),
        mapped: mapped.clone(),
        obscured: obscured.clone(),
        exposed: exposed.clone(),
        clock: clock.clone(),
        extent: extent.clone(),
        window_state,
        closed: closed.clone(),
    };
    std::thread::Builder::new()
        .name("lith-x11".into())
        .spawn(move || pump.run())
        .map_err(err("cannot start the X11 event thread"))?;
    Ok(Arc::new(X11 {
        menus, show,
        conn,
        display,
        window,
        root,
        atoms,
        net_supported,
        gtk_menu,
        custom_title_bar,
        gc,
        depth,
        scale,
        clock,
        mapped,
        obscured,
        exposed,
        closed,
        cursor,
        extent,
        sync,
        staging: Mutex::new(Vec::new()),
    }))
}

// PutImage has a 24-byte header. Both surfaces use the server's request limit.
fn upload(conn: &RustConnection, window: u32, gc: u32, depth: u8, width: u16, bytes: &[u8]) -> bool {
    let stride = usize::from(width) * 4;
    let rows = (conn.maximum_request_bytes().saturating_sub(24) / stride).max(1);
    for (i, chunk) in bytes.chunks(rows * stride).enumerate() {
        let y = (i * rows) as i16;
        let n = (chunk.len() / stride) as u16;
        if conn.put_image(ImageFormat::Z_PIXMAP, window, gc, width, n, 0, y, 0, depth, chunk).is_err() {
            return false;
        }
    }
    conn.flush().is_ok()
}

impl Surface for X11 {
    fn take_exposed(&self) -> bool {
        self.exposed.swap(false, Ordering::AcqRel)
    }
    fn scale(&self) -> f64 {
        self.scale
    }
    fn fps(&self) -> f64 {
        FPS
    }
    fn visible(&self) -> bool {
        self.mapped.load(Ordering::Acquire) && !self.obscured.load(Ordering::Acquire)
    }
    /// No Present extension yet: one display period per tick.
    fn clock(&self) -> &Clock {
        &self.clock
    }
    fn popup(&self, popup: Popup) {
        post_menu(&self.conn, self.window, self.show, &self.menus, MenuCommand::Open(popup));
    }
    fn set_cursor(&self, kind: u32) {
        change_cursor(&self.conn, self.window, &self.cursor, |c| c.app = kind);
    }
    fn title_bar(&self, ask: TitleBar) -> bool {
        if !self.custom_title_bar || self.closed.load(Ordering::Acquire) {
            return false;
        }
        if ask == TitleBar::Menu && !wm_supports(&self.conn, self.root, self.net_supported, self.gtk_menu) {
            return false;
        }
        post_menu(&self.conn, self.window, self.show, &self.menus, MenuCommand::TitleBar(ask));
        true
    }
    fn set_title(&self, title: &str) {
        let set = || -> Result<(), Box<dyn std::error::Error>> {
            let name = self.conn.intern_atom(false, b"_NET_WM_NAME")?.reply()?.atom;
            let utf8 = self.conn.intern_atom(false, b"UTF8_STRING")?.reply()?.atom;
            for property in [AtomEnum::WM_NAME.into(), name] {
                self.conn.change_property8(PropMode::REPLACE, self.window, property, utf8, title.as_bytes())?;
            }
            self.conn.flush()?;
            Ok(())
        };
        let _ = set();
    }
    fn activate(&self, action: Option<&str>) -> bool {
        super::activate::request(&self.conn, self.window, action).is_ok()
    }
    fn set_state(&self, state: u8) -> bool {
        if self.closed.load(Ordering::Acquire) || state > 3 {
            return false;
        }
        apply_window_state(&self.conn, self.root, self.window, self.atoms, state).is_ok()
    }
    fn resize(&self, w: i32, h: i32) -> bool {
        if self.closed.load(Ordering::Acquire) {
            return false;
        }
        let pw = (w as f64 * self.scale).round().clamp(1., u16::MAX as f64) as u32;
        let ph = (h as f64 * self.scale).round().clamp(1., u16::MAX as f64) as u32;
        self.conn
            .configure_window(self.window, &ConfigureWindowAux::new().width(pw).height(ph))
            .and_then(|_| self.conn.flush())
            .is_ok()
    }
    fn present(&self, px: &[u32], w: i32, h: i32) -> bool {
        if self.closed.load(Ordering::Acquire) {
            return false;
        }
        let mut bytes = std::mem::take(&mut *self.staging.lock());
        super::bgra_bytes(&px[..(w * h) as usize], &mut bytes);
        let ok = upload(&self.conn, self.window, self.gc, self.depth, w as u16, &bytes);
        *self.staging.lock() = bytes;
        self.sync.drawn();
        ok
    }
    fn gpu_frame_presented(&self) {
        self.sync.drawn();
    }
    fn answer_late(&self) -> Option<Duration> {
        self.sync.answers.overdue(Instant::now(), self.visible(), |v| self.sync.send(v))
    }
    fn raw(&self) -> RawSurface {
        RawSurface::X11 {
            display: self.display.clone(),
            window: self.window,
        }
    }
    fn device_size(&self) -> (i32, i32) {
        let e = self.extent.load(Ordering::Acquire);
        ((e >> 32) as i32, e as u32 as i32)
    }
    fn close(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        self.clock.close();
        // DestroyNotify wakes and ends the pump.
        let _ = self.conn.destroy_window(self.window);
        let _ = self.conn.flush();
    }
}

/// XKB detectable autorepeat: a held key repeats as KeyPress only, as AppKit
/// repeats keyDown, instead of synthetic KeyRelease / KeyPress pairs. With XKB
/// in use the server also reports a changed keymap through XKB's own events.
/// Best effort: a server without XKB keeps the core behaviour.
fn keyboard_events(conn: &RustConnection) {
    use x11rb::protocol::xkb::{self, ConnectionExt as _};
    let supported = conn
        .xkb_use_extension(1, 0)
        .ok()
        .and_then(|c| c.reply().ok())
        .is_some_and(|r| r.supported);
    if supported {
        let flag = xkb::PerClientFlag::DETECTABLE_AUTO_REPEAT;
        let none = xkb::BoolCtrl::from(0u32);
        let device = xkb::ID::USE_CORE_KBD.into();
        let _ = conn.xkb_per_client_flags(device, flag, flag, none, none, none).map(|c| c.reply());
        let changes = xkb::EventType::NEW_KEYBOARD_NOTIFY | xkb::EventType::MAP_NOTIFY;
        let map = xkb::MapPart::KEY_TYPES | xkb::MapPart::KEY_SYMS | xkb::MapPart::MODIFIER_MAP;
        let _ = conn.xkb_select_events(device, xkb::EventType::from(0u16), changes, map, map, &xkb::SelectEventsAux::new());
    }
}

/// The user's keymap: the server's own, or the one its rules name; None without libxkbcommon.
fn keymap(conn: &RustConnection, display: &str, root: u32, rules: u32) -> Option<Keyboard> {
    Keyboard::from_x11(display).or_else(|| {
        let names = conn.get_property(false, root, rules, AtomEnum::STRING, 0, 1024).ok()?.reply().ok()?.value;
        Keyboard::from_rules(&names)
    })
}

fn pack(w: u16, h: u16) -> u64 {
    (u64::from(w) << 32) | u64::from(h)
}

/// CSS cursor kinds (macos.m `C_*`) → X cursor-font glyphs.
fn cursor_glyph(kind: u32) -> Option<u16> {
    Some(match kind {
        2 => 60,             // pointer: hand2
        3 => 152,            // text: xterm
        4 | 18 => 52,        // move, all-scroll: fleur
        5 | 11 => 150,       // wait, progress: watch
        6 => 92,             // help: question_arrow
        7 | 17 => 0,         // not-allowed, no-drop: X_cursor
        8 | 9 => 58,         // grab, grabbing: hand1
        10 | 14 => 34,       // crosshair, cell
        19 => 108,           // col-resize: sb_h_double_arrow
        20 => 116,           // row-resize: sb_v_double_arrow
        _ => return None,    // default: inherit the root cursor
    })
}

/// `edges::edge` → the glyph of the X cursor font (`<X11/cursorfont.h>`), from the top left corner clockwise.
const EDGE_GLYPHS: [u16; 8] = [134, 138, 136, 96, 14, 16, 12, 70];

#[derive(Default)]
struct PointerState {
    at: (f64, f64),
    root: (i32, i32),
    device: u32,
    press: (u32, i32, i32),
    primary_down: bool,
    last_move: Option<(u32, i32, i32)>,
}

struct Pump {
    menus: Queue,
    show: u32,
    acted: u32,
    atoms: StateAtoms,
    moveresize: u32,
    gtk_menu: u32,
    custom_title_bar: bool,
    gc: u32,
    depth: u8,
    popup: Option<(u32, Popup)>,
    menu_pixels: Vec<u8>,
    conn: Arc<RustConnection>,
    window: u32,
    root: u32,
    delete: u32,
    protocols: u32,
    sync_request: u32,
    sync: Arc<FrameSync>,
    /// The value the window manager asked for last
    asked: Int64,
    scale: f64,
    session: Arc<WindowHostEndpoint>,
    display: String,
    /// `_XKB_RULES_NAMES`
    rules: u32,
    keys: Option<Keyboard>,
    mods: Modifiers,
    router: Arc<Router>,
    xim: Option<Arc<Xim>>,
    scroll: Option<Scroll>,
    cursor: Arc<Mutex<CursorState>>,
    pointer: PointerState,
    mapped: Arc<AtomicBool>,
    obscured: Arc<AtomicBool>,
    exposed: Arc<AtomicBool>,
    clock: Arc<Clock>,
    extent: Arc<AtomicU64>,
    window_state: Arc<AtomicU8>,
    closed: Arc<AtomicBool>,
}
impl Pump {
    fn run(mut self) {
        let session = self.session.clone();
        let _scope = session::enter(session);
        let mut lost = None;
        loop {
            match self.next_event() {
                Ok(event) => if !self.event(event) { break },
                Err(e) => break lost = Some(e),
            }
        }
        self.finish_menu(0);
        self.mapped.store(false, Ordering::Release);
        self.router.set_ime(None);
        if self.closed.swap(true, Ordering::AcqRel) {
            self.clock.close();
        } else {
            if let Some(e) = lost { eprintln!("lapis: lost the X display: {e}"); }
            super::lost(&self.clock, &self.session);
        }
    }
    fn next_event(&self) -> Result<Event, ConnectionError> {
        self.router.next_event(Instant::now, || self.conn.poll_for_event(), |left| {
            let Some(left) = left else { return self.conn.wait_for_event().map(Some) };
            // An event that another thread read meanwhile is found when the time is over.
            let mut fd = [PollFd::new(self.conn.stream(), PollFlags::IN)];
            let _ = rustix::event::poll(&mut fd, Timespec::try_from(left).ok().as_ref());
            Ok(None)
        })
    }
    /// The window's top-left in root coordinates, for AT-SPI's `COORD_SCREEN`. A reparenting window
    /// manager's ConfigureNotify carries parent-relative or synthetic root coordinates, so ask the server instead
    /// (one round trip per configure / map; moving the frame sends us a synthetic ConfigureNotify, ICCCM §4.1.5).
    fn track_origin(&self) {
        let reply = self.conn.translate_coordinates(self.window, self.root, 0, 0).ok().and_then(|c| c.reply().ok());
        if let Some(r) = reply {
            crate::a11y::set_screen_origin(&self.session, f64::from(r.dst_x), f64::from(r.dst_y));
        }
    }
    fn publish(&self) {
        let e = self.extent.load(Ordering::Acquire);
        let s = self.scale;
        let state = self.window_state.load(Ordering::Acquire);
        super::publish(&self.session, ((e >> 32) as i32) as f64 / s, (e as u32 as i32) as f64 / s, s, FPS, 0, state);
        self.clock.wake();
    }
    fn load_keymap(&mut self) {
        self.keys = keymap(&self.conn, &self.display, self.root, self.rules);
    }
    /// A core key event → the router's key; `compose` as in [`xkb::decode`]. Id 0: no key the app knows.
    fn decode(&mut self, (code, state, time): (u8, u16, u32), compose: bool) -> Key {
        if let Some(k) = &mut self.keys { k.set_x11_state(state); }
        let mods = keymap::x11_mods(state) | self.mods.bits();
        let evdev = u32::from(code).saturating_sub(xkb::EVDEV_OFFSET);
        Key { code: code.into(), x11: Some((code, state, time)), ..xkb::decode(self.keys.as_ref(), evdev, mods, compose).0 }
    }
    fn key(&mut self, event: (u8, u16, u32), down: bool) {
        // The input method composes dead keys itself, or hands them back.
        let ime = self.xim.clone().filter(|x| x.takes_keys());
        let k = self.decode(event, down && ime.is_none());
        let bit = self.mods.update(event.0.into(), k.id, down);
        // The state is the one before the event: a modifier that goes up is still in it.
        let before = keymap::x11_mods(event.1) & if down { !0 } else { !bit };
        let k = Key { mods: before | self.mods.bits(), ..k };
        match (k.id, ime) {
            (0, Some(_)) if down => self.router.key_down(k),
            (0, _) => {}
            _ if down => self.router.key_down(k),
            _ => self.router.key_up(k),
        }
    }
    fn at(&self, x: i16, y: i16) -> (f64, f64) {
        (x as f64 / self.scale, y as f64 / self.scale)
    }
    fn at16(&self, x: i32, y: i32) -> (f64, f64) {
        (x as f64 / 65536. / self.scale, y as f64 / 65536. / self.scale)
    }
    fn root16(x: i32, y: i32) -> (i32, i32) {
        ((x as f64 / 65536.).round() as i32, (y as f64 / 65536.).round() as i32)
    }
    fn edge_at(&self, x: f64, y: f64) -> Option<usize> {
        if !self.custom_title_bar || self.popup.is_some() || self.window_state.load(Ordering::Acquire) != 0 {
            return None;
        }
        let e = self.extent.load(Ordering::Acquire);
        let (w, h) = (((e >> 32) as i32) as f64 / self.scale, (e as u32 as i32) as f64 / self.scale);
        crate::edges::edge(w, h, x, y)
    }
    fn set_edge_cursor(&self, edge: Option<usize>) {
        change_cursor(&self.conn, self.window, &self.cursor, |c| c.edge = edge);
    }
    fn motion(&mut self, (x, y): (f64, f64), root: (i32, i32), device: u32, mods: u32) {
        self.pointer.at = (x, y);
        self.pointer.root = root;
        self.pointer.device = device;
        let edge = if self.pointer.primary_down { None } else { self.edge_at(x, y) };
        self.set_edge_cursor(edge);
        if edge.is_some() {
            super::push_input(IN_MOVE, 0, mods, -1., -1.);
        } else {
            super::push_input(IN_MOVE, 0, mods, x, y);
        }
    }
    fn title_bar(&mut self, ask: TitleBar) {
        if !self.custom_title_bar {
            return;
        }
        let was_down = std::mem::replace(&mut self.pointer.primary_down, false);
        if was_down {
            let (x, y) = self.pointer.at;
            super::push_input(IN_CANCEL, 0, self.mods.bits(), x, y);
        }
        match ask {
            TitleBar::Move => {
                let (time, px, py) = self.pointer.press;
                let double = time != 0
                    && self.pointer.last_move.is_some_and(|(last_t, lx, ly)| {
                        // A program may ask twice for one press.
                        (1..DOUBLE_MS).contains(&time.wrapping_sub(last_t)) && (px - lx).abs() <= DOUBLE_PX && (py - ly).abs() <= DOUBLE_PX
                    });
                if double {
                    self.pointer.last_move = None;
                    let _ = self.conn.ungrab_pointer(x11rb::CURRENT_TIME);
                    let next = if self.window_state.load(Ordering::Acquire) == 1 { 0 } else { 1 };
                    let _ = apply_window_state(&self.conn, self.root, self.window, self.atoms, next);
                } else {
                    if time != 0 {
                        self.pointer.last_move = Some((time, px, py));
                    }
                    if was_down {
                        let (rx, ry) = self.pointer.root;
                        let _ = self.conn.ungrab_pointer(x11rb::CURRENT_TIME);
                        let _ = super::activate::tell_manager(
                            &self.conn,
                            self.root,
                            self.window,
                            self.moveresize,
                            [rx as u32, ry as u32, MOVERESIZE_MOVE, 1, 1],
                        );
                    }
                }
            }
            TitleBar::Menu => {
                let (rx, ry) = self.pointer.root;
                let _ = self.conn.ungrab_pointer(x11rb::CURRENT_TIME);
                let _ = super::activate::tell_manager(
                    &self.conn,
                    self.root,
                    self.window,
                    self.gtk_menu,
                    [self.pointer.device, rx as u32, ry as u32, 0, 0],
                );
            }
        }
    }
    /// A pointer button (core or XI2): resize edges on a custom-title-bar frame, wheel notches for 4–7, DOM buttons for the rest.
    fn button(&mut self, detail: u32, down: bool, (x, y): (f64, f64), root: (i32, i32), time: u32, device: u32, mods: u32) {
        use super::push_input as push;
        self.pointer.at = (x, y);
        self.pointer.root = root;
        self.pointer.device = device;
        if detail == 1 {
            if down {
                if let Some(dir) = self.edge_at(x, y) {
                    self.pointer.primary_down = false;
                    self.pointer.last_move = None;
                    let _ = self.conn.ungrab_pointer(x11rb::CURRENT_TIME);
                    let _ = super::activate::tell_manager(
                        &self.conn,
                        self.root,
                        self.window,
                        self.moveresize,
                        [root.0 as u32, root.1 as u32, dir as u32, 1, 1],
                    );
                    return;
                }
                self.pointer.primary_down = true;
                self.pointer.press = (time, root.0, root.1);
            } else {
                if !std::mem::replace(&mut self.pointer.primary_down, false) {
                    return;
                }
                let edge = self.edge_at(x, y);
                self.set_edge_cursor(edge);
            }
        }
        match detail {
            4..=7 if down => {
                // One wheel notch is three 16-point lines, as on GTK.
                let n = super::xi2::NOTCH;
                let (dx, dy) = match detail {
                    4 => (0., -n),
                    5 => (0., n),
                    6 => (-n, 0.),
                    _ => (n, 0.),
                };
                crate::input::lith_platform_wheel(x, y, dx, dy, 0, 0, mods);
            }
            4..=7 => {}
            b => {
                // X 1 left 2 middle 3 right 8 back 9 forward → DOM 0 1 2 3 4.
                let button = match b {
                    1 => 0,
                    2 => 1,
                    3 => 2,
                    8 => 3,
                    9 => 4,
                    _ => return,
                };
                push(if down { IN_DOWN } else { IN_UP }, button, mods, x, y);
            }
        }
    }
    fn open_menu(&mut self, mut popup: Popup) -> Result<(), Box<dyn std::error::Error>> {
        if self.popup.is_some() {
            return Ok(());
        }
        let conn = &self.conn;
        let screen = conn
            .setup()
            .roots
            .iter()
            .find(|s| s.root == self.root)
            .ok_or("screen")?;
        let [x, y] = popup.menu.point;
        let at = conn
            .translate_coordinates(self.window, self.root, (x * self.scale) as i16, (y * self.scale) as i16)?
            .reply()?;
        let id = conn.generate_id()?;
        let (width, height) = popup.pixels();
        let events = EventMask::EXPOSURE | EventMask::BUTTON_PRESS | EventMask::POINTER_MOTION;
        conn.create_window(
            self.depth,
            id,
            self.root,
            at.dst_x
                .clamp(0, screen.width_in_pixels.saturating_sub(width as u16) as i16),
            at.dst_y
                .clamp(0, screen.height_in_pixels.saturating_sub(height as u16) as i16),
            width as u16,
            height as u16,
            0,
            WindowClass::INPUT_OUTPUT,
            screen.root_visual,
            &CreateWindowAux::new().override_redirect(1).event_mask(events),
        )?
        .check()?;
        let (sender, window, show, request) = (self.conn.clone(), self.window, self.show, popup.menu.request);
        let queue = self.menus.clone();
        popup.accessible(Arc::new(move |item, click| {
            post_menu(
                &sender,
                window,
                show,
                &queue,
                MenuCommand::Activate(request, item, click),
            );
        }));
        self.popup = Some((id, popup));
        conn.map_window(id)?.check()?;
        let mode = xproto::GrabMode::ASYNC;
        if conn
            .grab_pointer(
                false,
                id,
                EventMask::BUTTON_PRESS | EventMask::BUTTON_RELEASE | EventMask::POINTER_MOTION,
                mode,
                mode,
                0u32,
                0u32,
                0u32,
            )?
            .reply()?
            .status
            != xproto::GrabStatus::SUCCESS
            || conn.grab_keyboard(false, id, 0u32, mode, mode)?.reply()?.status != xproto::GrabStatus::SUCCESS
        {
            return Err("menu grab".into());
        }
        Ok(())
    }
    fn finish_menu(&mut self, row: u64) {
        if let Some((id, p)) = self.popup.take() {
            // Unmapping the grab window releases both active grabs.
            let _ = self.conn.destroy_window(id);
            let _ = self.conn.flush();
            p.finish(row);
        }
    }
    fn menu_event(&mut self, event: &Event) -> bool {
        let mut activate = None;
        if matches!(event, Event::ClientMessage(e) if e.type_ == self.show) {
            match self.menus.pop() {
                Some(MenuCommand::Open(p)) => {
                    if self.open_menu(p).is_err() {
                        self.finish_menu(0);
                    }
                    return true;
                }
                Some(MenuCommand::Activate(request, item, click)) => activate = Some((request, item, click)),
                Some(MenuCommand::TitleBar(ask)) => {
                    self.title_bar(ask);
                    return true;
                }
                None => return true,
            }
        }
        let Some((id, p)) = &mut self.popup else { return false };
        let result = match event {
            Event::ClientMessage(_) if activate.is_some() => {
                let (request, item, click) = activate.unwrap();
                if request != p.menu.request {
                    return true;
                }
                p.activate(item, click)
            }
            Event::Expose(e) if e.window == *id => None,
            Event::MotionNotify(e) if e.event == *id => {
                p.motion(f64::from(e.event_x) / p.scale, f64::from(e.event_y) / p.scale);
                None
            }
            Event::ButtonPress(e) if e.event == *id => {
                p.motion(f64::from(e.event_x) / p.scale, f64::from(e.event_y) / p.scale);
                let (width, height) = p.pixels();
                if !(0..width as i16).contains(&e.event_x) || !(0..height as i16).contains(&e.event_y) {
                    Some(0)
                } else {
                    p.key(match e.detail {
                        4 => keymap::K_UP,
                        5 => keymap::K_DOWN,
                        _ => keymap::K_ENTER,
                    })
                }
            }
            Event::KeyPress(e) if e.event == *id => {
                if let Some(k) = &mut self.keys { k.set_x11_state(e.state.into()); }
                p.key(xkb::decode(self.keys.as_ref(), u32::from(e.detail).saturating_sub(xkb::EVDEV_OFFSET), 0, false).0.id)
            }
            Event::ButtonRelease(e) if e.event == *id => return true,
            Event::KeyRelease(e) if e.event == *id => return true,
            _ => return false,
        };
        if let Some(row) = result {
            self.finish_menu(row);
        } else {
            p.paint(&mut self.menu_pixels);
            if !upload(&self.conn, *id, self.gc, self.depth, p.pixels().0 as u16, &self.menu_pixels) {
                self.finish_menu(0);
            }
        }
        true
    }

    fn event(&mut self, event: Event) -> bool {
        if self.menu_event(&event) { return true; }
        use super::push_input as push;
        if let Some(x) = self.xim.clone() {
            // A key the IME did not want: the key bindings (the mods were counted at the press).
            let mut back = |event| {
                let key = self.decode(event, true);
                if key.id != 0 { self.router.unwanted(key); }
            };
            if x.event(&event, &mut back) { return true; }
        }
        match event {
            Event::ConfigureNotify(e) if e.window == self.window => {
                self.extent.store(pack(e.width, e.height), Ordering::Release);
                self.publish();
                self.sync.answers.owe(Instant::now(), self.asked, |v| self.sync.send(v));
                self.track_origin();
            }
            Event::MapNotify(e) if e.window == self.window => self.track_origin(),
            Event::UnmapNotify(e) if e.window == self.window => self.mapped.store(false, Ordering::Release),
            // Without a compositor the server keeps nothing of what was covered. A window that comes on the screen is asked for its
            // picture too, right after its MapNotify: it is seen from here on, so that both are one frame.
            Event::Expose(e) if e.window == self.window => {
                self.exposed.store(true, Ordering::Release);
                self.mapped.store(true, Ordering::Release);
                self.clock.wake();
            }
            Event::VisibilityNotify(e) => {
                self.obscured.store(e.state == xproto::Visibility::FULLY_OBSCURED, Ordering::Release);
                self.clock.wake();
            }
            Event::FocusIn(e) | Event::FocusOut(e) => {
                let focused = e.response_type & 0x7f == xproto::FOCUS_IN_EVENT;
                if !focused {
                    // The releases may go elsewhere, also under a grab.
                    self.mods.clear();
                    if let Some(k) = &mut self.keys { k.reset_compose(); }
                }
                // A grab (our own menu's, a window manager's) borrows the keyboard: the window stays active.
                if !matches!(e.mode, xproto::NotifyMode::GRAB | xproto::NotifyMode::UNGRAB) {
                    self.session.set_window_key(focused);
                    self.publish();
                    if let Some(x) = &self.xim { x.set_window_focus(focused); }
                }
            }
            Event::ClientMessage(e) if e.type_ == self.protocols && e.data.as_data32()[0] == self.delete => {
                self.session.request_close();
            }
            // The ConfigureNotify of the size follows.
            Event::ClientMessage(e) if e.type_ == self.protocols && e.data.as_data32()[0] == self.sync_request => {
                let [_, _, lo, hi, _] = e.data.as_data32();
                self.asked = Int64 { hi: hi as i32, lo };
            }
            Event::DestroyNotify(e) if e.window == self.window => return false,
            Event::MotionNotify(e) => {
                self.motion(self.at(e.event_x, e.event_y), (e.root_x.into(), e.root_y.into()), 0, keymap::x11_mods(e.state.into()));
            }
            Event::LeaveNotify(e) => {
                self.set_edge_cursor(None);
                push(IN_MOVE, 0, keymap::x11_mods(e.state.into()), -1., -1.);
            }
            Event::EnterNotify(_) => {
                if let Some(s) = &mut self.scroll {
                    s.reset();
                }
            }
            Event::ButtonPress(e) | Event::ButtonRelease(e) => {
                let down = e.response_type & 0x7f == xproto::BUTTON_PRESS_EVENT;
                self.button(
                    e.detail.into(),
                    down,
                    self.at(e.event_x, e.event_y),
                    (e.root_x.into(), e.root_y.into()),
                    e.time,
                    0,
                    keymap::x11_mods(e.state.into()),
                );
            }
            Event::XinputMotion(e) if e.event == self.window => {
                let at = self.at16(e.event_x, e.event_y);
                let mods = keymap::x11_mods(e.mods.effective as u16);
                self.motion(at, Self::root16(e.root_x, e.root_y), e.deviceid.into(), mods);
                if let Some(s) = &mut self.scroll {
                    let (dx, dy) = s.motion(e.deviceid, &e.valuator_mask, &e.axisvalues);
                    if dx != 0. || dy != 0. {
                        // Pixel-precise deltas (no phases: X11 does not say when a touchpad gesture ends).
                        crate::input::lith_platform_wheel(at.0, at.1, dx, dy, 0, 1, mods);
                    }
                }
            }
            Event::XinputButtonPress(e) | Event::XinputButtonRelease(e) if e.event == self.window => {
                let emulated = e.flags.contains(x11rb::protocol::xinput::PointerEventFlags::POINTER_EMULATED);
                // A smooth device's wheel buttons are emulated from the valuators we already scrolled by.
                if emulated && (4..=7).contains(&e.detail) && self.scroll.as_ref().is_some_and(|s| s.smooth(e.deviceid)) {
                    return true;
                }
                let down = e.event_type == x11rb::protocol::xinput::BUTTON_PRESS_EVENT;
                let mods = keymap::x11_mods(e.mods.effective as u16);
                self.button(
                    e.detail,
                    down,
                    self.at16(e.event_x, e.event_y),
                    Self::root16(e.root_x, e.root_y),
                    e.time,
                    e.deviceid.into(),
                    mods,
                );
            }
            Event::XinputDeviceChanged(_) => {
                if let Some(s) = &mut self.scroll {
                    s.load(&self.conn);
                }
            }
            Event::KeyPress(e) | Event::KeyRelease(e) => {
                let down = e.response_type & 0x7f == xproto::KEY_PRESS_EVENT;
                self.key((e.detail, e.state.into(), e.time), down);
            }
            Event::MappingNotify(_) | Event::XkbNewKeyboardNotify(_) | Event::XkbMapNotify(_) => self.load_keymap(),
            Event::PropertyNotify(e) if e.window == self.window && e.atom == self.acted => {
                let _ = super::activate::to_front(&self.conn, self.root, self.window, e.time);
            }
            Event::PropertyNotify(e) if e.window == self.window && (e.atom == self.atoms.net_wm_state || e.atom == self.atoms.wm_state) => {
                let state = read_window_state(&self.conn, self.window, self.atoms);
                if state != 0 {
                    self.set_edge_cursor(None);
                }
                if self.window_state.swap(state, Ordering::AcqRel) != state {
                    self.publish();
                }
            }
            Event::PropertyNotify(e) if e.window == self.root && e.atom == self.rules => self.load_keymap(),
            _ => {}
        }
        true
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn xft_dpi_parses_from_resource_manager() {
        let db = "Xcursor.size:\t24\nXft.dpi:\t144\nXft.antialias:\t1\n";
        assert_eq!(super::parse_xft_dpi(db), Some(144.));
        assert_eq!(super::parse_xft_dpi("Xft.dpi: nan\n"), None);
        assert_eq!(super::parse_xft_dpi("Xft.dpix: 96\n"), None);
    }
}
