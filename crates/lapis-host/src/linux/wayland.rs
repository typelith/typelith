//! Wayland main path: xdg-shell toplevel, wl_shm double buffer,
//! wp-fractional-scale-v1 + wp-viewporter, server-side xdg-decoration,
//! cursor-shape-v1, seat pointer, touch and keyboard. Where there is no
//! xdg-decoration the window draws its own title bar ([`decoration`]). libwayland-client is
//! dlopen'ed on connect, so a box without it simply reports no display.
//! wl_surface.frame is the clock: an occluded surface stops receiving it (the
//! Vulkan path arms it through `prepare_gpu_frame`). Keys decode through the
//! compositor's XKB keymap (libxkbcommon dlopen'ed) and go through the text
//! input router; zwp_text_input_v3 carries the IME.
use super::ime::{Key, Router};
use super::keymap::{self, Modifiers};
use super::text_input::TextInput;
use super::answer::Answers;
use super::{Clock, RawSurface, Surface, IN_CANCEL, IN_DOWN, IN_MOVE, IN_UP};
use crate::input::Touches;
use crate::session::{self, WindowHostEndpoint};
use std::ffi::c_void;
use std::fs::File;
use std::os::unix::fs::FileExt;
use std::os::fd::AsFd;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;
use parking_lot::Mutex;
use std::time::{Duration, Instant};
use wayland_client::globals::{registry_queue_init, GlobalListContents};
use wayland_client::protocol::{
    wl_buffer, wl_callback, wl_compositor, wl_keyboard, wl_pointer, wl_registry, wl_seat, wl_shm, wl_shm_pool,
    wl_subcompositor, wl_subsurface, wl_surface, wl_touch,
};
use wayland_client::{delegate_noop, Connection, Dispatch, Proxy, QueueHandle, WEnum};
use wayland_protocols::wp::cursor_shape::v1::client::{wp_cursor_shape_device_v1, wp_cursor_shape_manager_v1};
use wayland_protocols::wp::fractional_scale::v1::client::{wp_fractional_scale_manager_v1, wp_fractional_scale_v1};
use wayland_protocols::wp::text_input::zv3::client::{zwp_text_input_manager_v3, zwp_text_input_v3};
use wayland_protocols::wp::pointer_gestures::zv1::client::{zwp_pointer_gesture_pinch_v1, zwp_pointer_gestures_v1};
use wayland_protocols::wp::viewporter::client::{wp_viewport, wp_viewporter};
use wayland_protocols::xdg::activation::v1::client::{xdg_activation_token_v1, xdg_activation_v1};
use wayland_protocols::xdg::decoration::zv1::client::{zxdg_decoration_manager_v1, zxdg_toplevel_decoration_v1};
use super::popup::{Popup, WIDTH};
use wayland_protocols::xdg::shell::client::{xdg_popup, xdg_positioner, xdg_surface, xdg_toplevel, xdg_wm_base};

mod decoration;
pub(crate) use decoration::Label;
use decoration::By;
use super::TitleBar;

const FPS: f64 = 60.;

#[derive(Clone, Copy)]
struct Geometry {
    w: i32,
    h: i32,
    scale120: u32,
    configured: bool,
}

struct Slot {
    buffer: wl_buffer::WlBuffer,
    busy: Arc<AtomicBool>,
    offset: u64,
}
/// Shared CPU upload path for the toplevel and native menus. Each owns
/// two buffers; only wl_buffer.release permits reusing their storage.
struct Pool {
    size: (i32, i32),
    file: File,
    slots: [Slot; 2],
    staging: Vec<u8>,
}
impl Pool {
    fn new(shm: &wl_shm::WlShm, qh: &QueueHandle<Pump>, w: i32, h: i32) -> std::io::Result<Self> {
        let frame = i64::from(w) * i64::from(h) * 4;
        let bytes = i32::try_from(frame * 2).map_err(|_| std::io::ErrorKind::InvalidInput)?;
        let file = File::from(rustix::fs::memfd_create("lapis-shm", rustix::fs::MemfdFlags::CLOEXEC)?);
        file.set_len(bytes as u64)?;
        let pool = shm.create_pool(file.as_fd(), bytes, qh, ());
        let slots = std::array::from_fn(|i| {
            let offset = frame * i as i64;
            let busy = Arc::new(AtomicBool::new(false));
            let buffer = pool.create_buffer(offset as i32, w, h, w * 4, wl_shm::Format::Argb8888, qh, busy.clone());
            Slot { buffer, busy, offset: offset as u64 }
        });
        // Buffers retain the mapping independently of the protocol pool.
        pool.destroy();
        Ok(Self { size: (w, h), file, slots, staging: Vec::new() })
    }

    fn upload(&mut self, fill: impl FnOnce(&mut Vec<u8>)) -> std::io::Result<Option<wl_buffer::WlBuffer>> {
        let Some(slot) = self.slots.iter().find(|s| !s.busy.load(Ordering::Acquire)) else { return Ok(None) };
        fill(&mut self.staging);
        self.file.write_all_at(&self.staging, slot.offset)?;
        slot.busy.store(true, Ordering::Release);
        Ok(Some(slot.buffer.clone()))
    }
}
impl Drop for Pool {
    fn drop(&mut self) {
        for slot in &self.slots { slot.buffer.destroy(); }
    }
}

/// State both the pump and T0 read. Each mutex guards plain data only.
/// What answers an `xdg_surface.configure`.
#[derive(Clone, Copy)]
struct Configured {
    serial: u32,
    /// Of the window with its own title bar. It goes with the picture of that size, as the acknowledgement does.
    geometry: Option<[i32; 4]>,
}
impl Configured {
    fn answer(self, surface: &xdg_surface::XdgSurface) {
        if let Some([x, y, w, h]) = self.geometry { surface.set_window_geometry(x, y, w, h); }
        surface.ack_configure(self.serial);
    }
}

struct Shared {
    geometry: Mutex<Geometry>,
    clock: Clock,
    closed: AtomicBool,
    enter_serial: AtomicU32,
    cursor: AtomicU32,
    cursor_device: Mutex<Option<wp_cursor_shape_device_v1::WpCursorShapeDeviceV1>>,
    answers: Answers<Configured>,
    /// The pointer of `cursor_device`: hiding the cursor is its request.
    pointer: Mutex<Option<wl_pointer::WlPointer>>,
    /// What the own title bar shows, and the rasterizer of its text.
    title: Mutex<(String, Option<Label>)>,
    /// What the window looks like changed without its content: one more picture brings it along.
    exposed: AtomicBool,
}
impl Shared {
    fn geometry(&self) -> Geometry {
        *self.geometry.lock()
    }
    fn apply_cursor(&self) {
        let device = self.cursor_device.lock().clone();
        let serial = self.enter_serial.load(Ordering::Acquire);
        if let (Some(device), true) = (device, serial != 0) {
            // Hidden only where a shape can bring it back.
            match self.cursor.load(Ordering::Acquire) {
                super::C_NONE => if let Some(pointer) = &*self.pointer.lock() { pointer.set_cursor(serial, None, 0, 0) },
                kind => device.set_shape(serial, cursor_shape(kind)),
            }
        }
    }
}

struct Wayland {
    conn: Connection,
    session: Arc<WindowHostEndpoint>,
    xdg_surface: xdg_surface::XdgSurface,
    qh: QueueHandle<Pump>,
    shm: wl_shm::WlShm,
    surface: wl_surface::WlSurface,
    toplevel: xdg_toplevel::XdgToplevel,
    activation: Option<xdg_activation_v1::XdgActivationV1>,
    viewport: Option<wp_viewport::WpViewport>,
    pool: Mutex<Option<Pool>>,
    shared: Arc<Shared>,
    custom_title_bar: bool,
}

fn err<E: std::fmt::Debug>(what: &'static str) -> impl FnOnce(E) -> &'static str {
    move |_| what
}

fn has_state(states: &[u8], n: u32) -> bool {
    states.as_chunks::<4>().0.iter().any(|s| u32::from_ne_bytes(*s) == n)
}

fn window_state(states: &[u8]) -> u8 {
    if has_state(states, 2) { 3 } else if has_state(states, 1) { 1 } else { 0 }
}

pub(super) fn open(
    w: i32,
    h: i32,
    clear: u32,
    custom_title_bar: bool,
    session: Arc<WindowHostEndpoint>,
    router: Arc<Router>,
) -> Result<Arc<dyn Surface>, &'static str> {
    let _ = clear; // The first presented frame is the clear frame.
    let conn = Connection::connect_to_env().map_err(err("cannot connect to the Wayland compositor (libwayland-client or socket missing)"))?;
    let (globals, mut queue) = registry_queue_init::<Pump>(&conn).map_err(err("Wayland registry failed"))?;
    let qh = queue.handle();
    let compositor: wl_compositor::WlCompositor =
        globals.bind(&qh, 4..=6, ()).map_err(err("Wayland compositor lacks wl_compositor v4"))?;
    let shm: wl_shm::WlShm = globals.bind(&qh, 1..=1, ()).map_err(err("Wayland compositor lacks wl_shm"))?;
    let wm_base: xdg_wm_base::XdgWmBase =
        globals.bind(&qh, 1..=5, ()).map_err(err("Wayland compositor lacks xdg_wm_base"))?;
    let seat: Option<wl_seat::WlSeat> = globals.bind(&qh, 1..=5, ()).ok();
    let fractional: Option<wp_fractional_scale_manager_v1::WpFractionalScaleManagerV1> =
        globals.bind(&qh, 1..=1, ()).ok();
    let viewporter: Option<wp_viewporter::WpViewporter> = globals.bind(&qh, 1..=1, ()).ok();
    let decorations: Option<zxdg_decoration_manager_v1::ZxdgDecorationManagerV1> =
        globals.bind(&qh, 1..=1, ()).ok();
    let cursor_shapes: Option<wp_cursor_shape_manager_v1::WpCursorShapeManagerV1> =
        globals.bind(&qh, 1..=1, ()).ok();
    let text_inputs: Option<zwp_text_input_manager_v3::ZwpTextInputManagerV3> = globals.bind(&qh, 1..=1, ()).ok();
    // touchpad pinch / rotate (zwp_pointer_gesture_pinch_v1)
    let gestures: Option<zwp_pointer_gestures_v1::ZwpPointerGesturesV1> = globals.bind(&qh, 1..=3, ()).ok();

    let activation: Option<xdg_activation_v1::XdgActivationV1> = globals.bind(&qh, 1..=1, ()).ok();

    // Only without the compositor's decorations, or when the app draws the title bar from the start.
    let own_title_bar = viewporter.is_some()
        && globals.contents().with_list(|l| l.iter().any(|g| g.interface == wl_subcompositor::WlSubcompositor::interface().name));
    if custom_title_bar && !own_title_bar {
        return Err(super::ERR_UNSUPPORTED_TITLE_BAR);
    }
    let subcompositor: Option<wl_subcompositor::WlSubcompositor> =
        if custom_title_bar || decorations.is_none() { globals.bind(&qh, 1..=1, ()).ok() } else { None };

    let shared = Arc::new(Shared {
        geometry: Mutex::new(Geometry { w, h, scale120: 120, configured: false }),
        clock: Clock::default(),
        closed: AtomicBool::new(false),
        enter_serial: AtomicU32::new(0),
        cursor: AtomicU32::new(1),
        cursor_device: Mutex::new(None),
        answers: Answers::new(session.clone()),
        pointer: Mutex::new(None),
        title: Mutex::new((super::app_name(), None)),
        exposed: AtomicBool::new(false),
    });
    let surface = compositor.create_surface(&qh, ());
    let xdg_surface = wm_base.get_xdg_surface(&surface, &qh, ());
    let toplevel = xdg_surface.get_toplevel(&qh, ());
    toplevel.set_title(super::app_name());
    toplevel.set_app_id(super::app_name());
    let decoration = decorations.as_ref().map(|d| {
        let decoration = d.get_toplevel_decoration(&toplevel, &qh, ());
        decoration.set_mode(if custom_title_bar {
            zxdg_toplevel_decoration_v1::Mode::ClientSide
        } else {
            zxdg_toplevel_decoration_v1::Mode::ServerSide
        });
        decoration
    });
    let viewport = viewporter.as_ref().map(|v| v.get_viewport(&surface, &qh, ()));
    // Fractional scale needs a viewport to map the device buffer back to points.
    let fractional_scale = fractional
        .as_ref()
        .filter(|_| viewport.is_some())
        .map(|f| f.get_fractional_scale(&surface, &qh, ()));
    // The bar's buffers are stretched to their points.
    let bar = subcompositor.as_ref().zip(viewporter.as_ref())
        .map(|(s, v)| decoration::Bar::new(&compositor, s, v, &surface, (w, h), if custom_title_bar { By::App } else { By::Window }, &qh));
    surface.commit();

    let session_for_repeat = session.clone();
    let own_session = session.clone();
    let mut pump = Pump {
        compositor, parent: xdg_surface.clone(), shm: shm.clone(), toplevel: toplevel.clone(), decoration,
        viewporter, serial: 0, popup: None, over_popup: false, bar, states: Vec::new(), floating: (w, h), queue: qh.clone(),
        shared: shared.clone(),
        session,
        _wm_base: wm_base,
        surface: surface.clone(),
        cursor_shapes,
        _seat: seat,
        primary_pointer: 0,
        pointer: None,
        gestures,
        pinch: None,
        pinch_scale: 1.0,
        touch: None,
        touches: Default::default(),
        touch_on_menu: None,
        keyboard: None,
        fractional: fractional_scale.is_some(),
        _fractional_scale: fractional_scale,
        pending: None,
        at: (-1., -1.),
        axis: Axis::default(),
        mods: Modifiers::default(),
        repeat: super::repeat::Repeat::start(session_for_repeat, router.clone())
            .map_err(err("cannot start the key repeat thread"))?,
        router,
        xkb: None,
        conn: conn.clone(),
        text_inputs,
        text_input: None,
        exit: false,
    };
    // The initial configure precedes the first buffer (xdg-shell).
    queue.roundtrip(&mut pump).map_err(err("Wayland initial roundtrip failed"))?;
    std::thread::Builder::new()
        .name("lith-wayland".into())
        .spawn(move || {
            let session = pump.session.clone();
            let _scope = session::enter(session);
            while !pump.exit {
                if let Err(e) = queue.blocking_dispatch(&mut pump) {
                    if !pump.shared.closed.load(Ordering::Acquire) {
                        eprintln!("lapis: lost the Wayland display: {e} {:?}", pump.conn.protocol_error());
                    }
                    break;
                }
            }
            pump.finish_popup(0);
            pump.router.set_ime(None);
            if pump.shared.closed.swap(true, Ordering::AcqRel) {
                if let Some(bar) = pump.bar.take() { bar.destroy(); }
                if let Some(d) = pump.decoration.take() { d.destroy(); }
                pump.toplevel.destroy();
                pump.parent.destroy();
                pump.surface.destroy();
                let _ = pump.conn.flush();
                pump.shared.clock.close();
            } else {
                // The proxies stay: T0's swapchain may hold the wl_surface until the session stops it.
                super::lost(&pump.shared.clock, &pump.session);
            }
        })
        .map_err(err("cannot start the Wayland event thread"))?;
    Ok(Arc::new(Wayland {
        conn,
        session: own_session,
        xdg_surface,
        qh,
        shm,
        surface,
        toplevel,
        activation,
        viewport,
        pool: Mutex::new(None),
        shared,
        custom_title_bar,
    }))
}

impl Wayland {
    /// The size of the picture that is presented next. Mapped to a newer one it would be stretched.
    fn picture(&self) -> Geometry {
        let g = self.shared.geometry();
        self.session.scene().map_or(g, |s| Geometry {
            w: s.width.round() as i32, h: s.height.round() as i32, scale120: (s.scale * 120.).round() as u32, ..g
        })
    }
    /// The commit that follows brings the picture of the newest size it covers.
    fn answer(&self) {
        if let Some(s) = self.session.scene() { self.shared.answers.drawn(s.seq, |c| c.answer(&self.xdg_surface)); }
    }
    /// The device-pixel buffer → point mapping: the viewport (fractional scale) or an integer buffer scale.
    fn map_buffer(&self, g: Geometry) {
        match &self.viewport {
            Some(v) => v.set_destination(g.w, g.h),
            None => self.surface.set_buffer_scale(((g.scale120 + 60) / 120).max(1) as i32),
        }
    }
}

impl Surface for Wayland {
    fn scale(&self) -> f64 {
        self.shared.geometry().scale120 as f64 / 120.
    }
    fn fps(&self) -> f64 {
        FPS
    }
    fn visible(&self) -> bool {
        let g = self.shared.geometry();
        g.configured && !self.shared.closed.load(Ordering::Acquire) && !self.shared.clock.occluded(Duration::try_from_secs_f64(1. / FPS).unwrap_or(Duration::from_millis(16)))
    }
    fn clock(&self) -> &Clock {
        &self.shared.clock
    }
    fn popup(&self, popup: Popup) {
        self.conn.display().sync(&self.qh, Tag::Popup(Box::new(Mutex::new(Some(popup)))));
        let _ = self.conn.flush();
    }
    fn set_cursor(&self, kind: u32) {
        if self.shared.cursor.swap(kind, Ordering::AcqRel) != kind {
            self.shared.apply_cursor();
            let _ = self.conn.flush();
        }
    }
    fn set_title(&self, title: &str) {
        self.toplevel.set_title(title.into());
        self.shared.title.lock().0 = title.into();
        self.conn.display().sync(&self.qh, Tag::Decorate);
        let _ = self.conn.flush();
    }
    fn set_label(&self, label: Label) {
        self.shared.title.lock().1 = Some(label);
        self.conn.display().sync(&self.qh, Tag::Decorate);
        let _ = self.conn.flush();
    }
    fn title_bar(&self, ask: TitleBar) -> bool {
        if !self.custom_title_bar || self.shared.closed.load(Ordering::Acquire) { return false; }
        self.conn.display().sync(&self.qh, Tag::TitleBar(ask));
        self.conn.flush().is_ok()
    }
    fn set_state(&self, state: u8) -> bool {
        if state > 3 || self.shared.closed.load(Ordering::Acquire) { return false; }
        self.conn.display().sync(&self.qh, Tag::SetState(state));
        self.conn.flush().is_ok()
    }
    fn resize(&self, w: i32, h: i32) -> bool {
        if self.shared.closed.load(Ordering::Acquire) { return false; }
        self.conn.display().sync(&self.qh, Tag::Resize(w, h));
        self.conn.flush().is_ok()
    }
    fn take_exposed(&self) -> bool {
        self.shared.exposed.swap(false, Ordering::AcqRel)
    }
    fn activate(&self, action: Option<&str>) -> bool {
        let Some(activation) = &self.activation else { return false };
        match action.filter(|t| !t.is_empty()) {
            Some(token) => activation.activate(token.into(), &self.surface),
            // A token that names no user action: the compositor marks the window as urgent.
            None => activation.get_activation_token(&self.qh, (activation.clone(), self.surface.clone())).commit(),
        }
        self.conn.flush().is_ok()
    }
    fn present(&self, px: &[u32], w: i32, h: i32) -> bool {
        let g = self.picture();
        if !g.configured || self.shared.closed.load(Ordering::Acquire) {
            return false;
        }
        let buffer = {
            let mut pool = self.pool.lock();
            if pool.as_ref().is_none_or(|p| p.size != (w, h)) {
                *pool = Pool::new(&self.shm, &self.qh, w, h).ok();
            }
            let Some(pool) = pool.as_mut() else { return false };
            let Ok(Some(buffer)) = pool.upload(|dst| super::bgra_bytes(&px[..(w*h) as usize], dst)) else {
                return false;
            };
            buffer
        };
        self.surface.attach(Some(&buffer), 0, 0);
        self.surface.damage_buffer(0, 0, w, h);
        self.answer();
        self.map_buffer(g);
        self.shared.clock.request();
        self.surface.frame(&self.qh, Tag::Frame);
        self.surface.commit();
        self.shared.clock.commit();
        self.conn.flush().is_ok()
    }
    fn prepare_gpu_frame(&self) {
        let g = self.picture();
        if !g.configured || self.shared.closed.load(Ordering::Acquire) {
            return;
        }
        // Double-buffered: the swapchain's own wl_surface.commit applies both,
        // because our requests are flushed before vkQueuePresentKHR writes its commit.
        self.answer();
        self.map_buffer(g);
        if self.shared.clock.request() {
            self.surface.frame(&self.qh, Tag::Frame);
        }
        let _ = self.conn.flush();
    }
    fn gpu_frame_presented(&self) {
        self.shared.clock.commit();
    }
    fn answer_late(&self) -> Option<Duration> {
        self.shared.answers.overdue(Instant::now(), self.visible(), |c| {
            c.answer(&self.xdg_surface);
            let _ = self.conn.flush();
        })
    }
    fn raw(&self) -> RawSurface {
        RawSurface::Wayland {
            display: self.conn.backend().display_ptr().cast::<c_void>(),
            surface: self.surface.id().as_ptr().cast::<c_void>(),
        }
    }
    fn device_size(&self) -> (i32, i32) {
        let g = self.picture();
        (super::device_px(g.w, g.scale120), super::device_px(g.h, g.scale120))
    }
    fn close(&self) {
        if self.shared.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        self.shared.clock.close();
        self.pool.lock().take();
        if let Some(v) = &self.viewport {
            v.destroy();
        }
        // The pump destroys popup roles before their xdg parent.
        self.conn.display().sync(&self.qh, Tag::Close);
        let _ = self.conn.flush();
    }
}

/// CSS cursor kinds (macos.m `C_*`) → cursor-shape-v1.
fn cursor_shape(kind: u32) -> wp_cursor_shape_device_v1::Shape {
    use wp_cursor_shape_device_v1::Shape as S;
    match kind {
        2 => S::Pointer,
        3 => S::Text,
        4 => S::Move,
        5 => S::Wait,
        6 => S::Help,
        7 => S::NotAllowed,
        8 => S::Grab,
        9 => S::Grabbing,
        10 => S::Crosshair,
        11 => S::Progress,
        13 => S::ContextMenu,
        14 => S::Cell,
        15 => S::Copy,
        16 => S::Alias,
        17 => S::NoDrop,
        18 => S::AllScroll,
        19 => S::ColResize,
        20 => S::RowResize,
        21 => S::ZoomIn,
        22 => S::ZoomOut,
        _ => S::Default,
    }
}

enum Tag {
    Popup(Box<Mutex<Option<Popup>>>),
    Activate(u32,u32,bool),
    Frame,
    Close,
    /// The title changed.
    Decorate,
    TitleBar(TitleBar),
    SetState(u8),
    Resize(i32, i32),
}

/// Axis events of one wl_pointer.frame.
#[derive(Default)]
struct Axis {
    dx: f64,
    dy: f64,
    notches: (i32, i32),
    finger: bool,
    stop: bool,
    scrolling: bool,
}

/// Owned by the pump thread; the event queue dispatches into it.
struct Pump {
    compositor: wl_compositor::WlCompositor,
    parent: xdg_surface::XdgSurface,
    toplevel: xdg_toplevel::XdgToplevel,
    decoration: Option<zxdg_toplevel_decoration_v1::ZxdgToplevelDecorationV1>,
    shm: wl_shm::WlShm,
    viewporter: Option<wp_viewporter::WpViewporter>,
    serial: u32,
    popup: Option<PopupWindow>,
    over_popup: bool,
    /// The own title bar and the rim that resizes; None where the compositor decorates and the app did not ask for customTitleBar.
    bar: Option<decoration::Bar>,
    states: Vec<u8>,
    /// The content's size while neither maximized nor fullscreen.
    floating: (i32, i32),
    queue: QueueHandle<Pump>,
    shared: Arc<Shared>,
    session: Arc<WindowHostEndpoint>,
    _wm_base: xdg_wm_base::XdgWmBase,
    surface: wl_surface::WlSurface,
    cursor_shapes: Option<wp_cursor_shape_manager_v1::WpCursorShapeManagerV1>,
    _seat: Option<wl_seat::WlSeat>,
    primary_pointer: u8,
    pointer: Option<wl_pointer::WlPointer>,
    gestures: Option<zwp_pointer_gestures_v1::ZwpPointerGesturesV1>,
    pinch: Option<zwp_pointer_gesture_pinch_v1::ZwpPointerGesturePinchV1>,
    /// The pinch's cumulative scale at the previous update (the protocol's scale is relative to the begin).
    pinch_scale: f64,
    touch: Option<wl_touch::WlTouch>,
    touches: Touches,
    /// The contact that went down on the open menu; lifting it picks the row.
    touch_on_menu: Option<i32>,
    keyboard: Option<wl_keyboard::WlKeyboard>,
    fractional: bool,
    _fractional_scale: Option<wp_fractional_scale_v1::WpFractionalScaleV1>,
    pending: Option<(i32, i32)>,
    at: (f64, f64),
    axis: Axis,
    mods: Modifiers,
    repeat: super::repeat::RepeatGuard,
    router: Arc<Router>,
    /// The compositor's keymap; None until wl_keyboard.keymap (or without libxkbcommon)
    xkb: Option<super::xkb::Keyboard>,
    conn: Connection,
    text_inputs: Option<zwp_text_input_manager_v3::ZwpTextInputManagerV3>,
    text_input: Option<Arc<TextInput>>,
    exit: bool,
}
impl Pump {
    fn geometry(&mut self, f: impl FnOnce(&mut Geometry)) {
        let g = {
            let mut g = self.shared.geometry.lock();
            f(&mut g);
            *g
        };
        if g.configured {
            super::publish(&self.session, g.w as f64, g.h as f64, g.scale120 as f64 / 120., FPS, self.primary_pointer, window_state(&self.states));
            self.shared.clock.wake();
        }
        self.decorate();
    }
    /// Repaints the own title bar if anything it shows changed.
    fn decorate(&mut self) {
        let g = self.shared.geometry();
        let Some(bar) = self.bar.as_mut().filter(|_| g.configured) else { return };
        let dark = self.session.metrics().is_some_and(|m| m.dark);
        let (title, label) = self.shared.title.lock().clone();
        bar.update(&self.shm, &self.queue, (g.w, g.h), g.scale120, &title, dark, label);
    }
    fn title_bar(&mut self, ask: TitleBar) {
        use decoration::Action;
        match ask {
            TitleBar::Move => {
                // The compositor keeps the release of the button to itself.
                let (x, y) = self.at;
                super::push_input(IN_CANCEL, 0, self.mods.bits(), x, y);
                self.decoration_action(Some(Action::Move));
            }
            TitleBar::Menu => self.decoration_action(Some(Action::Menu(self.at.0 as i32, self.at.1 as i32))),
        }
    }
    fn set_state(&mut self, state: u8) {
        let fullscreen = has_state(&self.states, 2);
        let maximized = has_state(&self.states, 1);
        match state {
            0 => {
                if fullscreen { self.toplevel.unset_fullscreen(); }
                if maximized { self.toplevel.unset_maximized(); }
            }
            1 => {
                if fullscreen { self.toplevel.unset_fullscreen(); }
                self.toplevel.set_maximized();
            }
            2 => self.toplevel.set_minimized(),
            3 => self.toplevel.set_fullscreen(None),
            _ => {}
        }
    }
    fn resize(&mut self, w: i32, h: i32) {
        self.floating = (w, h);
        if let Some(bar) = &mut self.bar {
            bar.set_floating((w, h));
        }
        if !has_state(&self.states, 1) && !has_state(&self.states, 2) {
            if let Some(bar) = &self.bar {
                let geometry = [0, -bar.top(), w, h + bar.top()];
                if !self.shared.answers.revise(|c| c.geometry = Some(geometry)) {
                    self.parent.set_window_geometry(0, -bar.top(), w, h + bar.top());
                }
            }
            self.shared.exposed.store(true, Ordering::Release);
            self.geometry(|g| (g.w, g.h) = (w, h));
        }
    }
    fn decoration_action(&mut self, action: Option<decoration::Action>) {
        use decoration::Action;
        let (Some(action), Some(seat)) = (action, &self._seat) else { return };
        match action {
            Action::Move => self.toplevel._move(seat, self.serial),
            Action::Resize(edge) => self.toplevel.resize(seat, self.serial, edge),
            Action::Menu(x, y) => self.toplevel.show_window_menu(seat, self.serial, x, y),
            Action::Minimize => self.toplevel.set_minimized(),
            Action::Maximize => {
                if self.bar.as_ref().is_some_and(|b| b.maximized()) { self.toplevel.unset_maximized() } else { self.toplevel.set_maximized() }
            }
            // The app may refuse, as with the compositor's own button.
            Action::Close => self.session.request_close(),
        }
    }
    /// The pointer's events on the own title bar and frame; true when the event was one.
    fn decoration_pointer(&mut self, e: &wl_pointer::Event) -> bool {
        use wl_pointer::Event as E;
        // An open menu takes the buttons and the wheel; where the pointer is, is kept either way.
        let menu = self.popup.is_some();
        let Some(bar) = &mut self.bar else { return false };
        let mut action = None;
        let ours = match e {
            E::Enter { serial, surface, surface_x, surface_y } => bar.enter(surface, *serial, *surface_x, *surface_y),
            E::Leave { .. } => bar.leave(),
            E::Motion { surface_x, surface_y, .. } => bar.motion(*surface_x, *surface_y),
            E::Button { serial, time, button, state } if bar.hovered() && !menu => {
                let down = matches!(state, WEnum::Value(wl_pointer::ButtonState::Pressed));
                if down { self.serial = *serial; }
                action = bar.button(*button, down, *time);
                true
            }
            E::Axis { .. } | E::AxisDiscrete { .. } => bar.hovered() && !menu,
            // A scroll that began on the content still ends there.
            E::AxisStop { .. } => bar.hovered() && !menu && !self.axis.scrolling,
            _ => false,
        };
        if ours {
            // The app's cursor is not for here.
            self.shared.enter_serial.store(0, Ordering::Release);
            let device = self.shared.cursor_device.lock().clone();
            if let (Some(device), Some((serial, shape))) = (device, bar.cursor()) {
                device.set_shape(serial, shape);
            }
        }
        self.decoration_action(action);
        ours
    }
    /// One sample of the magnify or rotate stream at the pointer.
    fn gesture(&self, kind: u8, phase: u8, delta: f64, time_ms: u32) {
        let (x, y) = self.at;
        crate::input::push_gesture(crate::input::LithPlatformGesture {
            kind, phase, modifiers: self.mods.bits(), x_pt: x as f32, y_pt: y as f32, delta: delta as f32,
            timestamp_ns: u64::from(time_ms) * 1_000_000, ..Default::default()
        });
    }
    fn wheel(&mut self) {
        let a = std::mem::take(&mut self.axis);
        let (x, y) = self.at;
        let mods = self.mods.bits();
        if a.notches != (0, 0) && !a.finger {
            // One wheel notch is three 16-point lines, as on GTK.
            let (nx, ny) = a.notches;
            crate::input::lith_platform_wheel(x, y, nx as f64 * 48., ny as f64 * 48., 0, 0, mods);
            return;
        }
        if a.dx == 0. && a.dy == 0. && !a.stop {
            return;
        }
        // Touchpad phases as on macOS: 1 began, 2 changed, 3 ended.
        let phase = if a.stop { 3 } else if a.scrolling { 2 } else { 1 };
        self.axis.scrolling = !a.stop;
        self.axis.finger = a.finger && !a.stop;
        crate::input::lith_platform_wheel(x, y, a.dx, a.dy, phase, u32::from(a.finger), mods);
    }
}

impl Dispatch<wl_registry::WlRegistry, GlobalListContents> for Pump {
    fn event(_: &mut Self, _: &wl_registry::WlRegistry, _: wl_registry::Event, _: &GlobalListContents, _: &Connection, _: &QueueHandle<Self>) {}
}
delegate_noop!(Pump: wl_compositor::WlCompositor);
delegate_noop!(Pump: wl_subcompositor::WlSubcompositor);
delegate_noop!(Pump: wl_subsurface::WlSubsurface);
delegate_noop!(Pump: ignore wl_shm::WlShm);
delegate_noop!(Pump: wl_shm_pool::WlShmPool);
delegate_noop!(Pump: wp_viewporter::WpViewporter);
delegate_noop!(Pump: wp_viewport::WpViewport);
delegate_noop!(Pump: wp_fractional_scale_manager_v1::WpFractionalScaleManagerV1);
delegate_noop!(Pump: zxdg_decoration_manager_v1::ZxdgDecorationManagerV1);
delegate_noop!(Pump: ignore zxdg_toplevel_decoration_v1::ZxdgToplevelDecorationV1);
delegate_noop!(Pump: wp_cursor_shape_manager_v1::WpCursorShapeManagerV1);
delegate_noop!(Pump: wp_cursor_shape_device_v1::WpCursorShapeDeviceV1);
delegate_noop!(Pump: zwp_text_input_manager_v3::ZwpTextInputManagerV3);
delegate_noop!(Pump: zwp_pointer_gestures_v1::ZwpPointerGesturesV1);
delegate_noop!(Pump: xdg_activation_v1::XdgActivationV1);

impl Dispatch<xdg_activation_token_v1::XdgActivationTokenV1, (xdg_activation_v1::XdgActivationV1, wl_surface::WlSurface)> for Pump {
    fn event(_: &mut Self, t: &xdg_activation_token_v1::XdgActivationTokenV1, e: xdg_activation_token_v1::Event,
             (activation, surface): &(xdg_activation_v1::XdgActivationV1, wl_surface::WlSurface), _: &Connection, _: &QueueHandle<Self>) {
        if let xdg_activation_token_v1::Event::Done { token } = e {
            activation.activate(token, surface);
            t.destroy();
        }
    }
}

/// The touchpad pinch as the magnify and rotate streams macOS sends: begin / update / end (or cancel) of both,
/// magnify's step m from the protocol's cumulative scale (scale *= 1 + m), rotation in clockwise degrees per update.
impl Dispatch<zwp_pointer_gesture_pinch_v1::ZwpPointerGesturePinchV1, ()> for Pump {
    fn event(p: &mut Self, _: &zwp_pointer_gesture_pinch_v1::ZwpPointerGesturePinchV1, e: zwp_pointer_gesture_pinch_v1::Event,
             _: &(), _: &Connection, _: &QueueHandle<Self>) {
        use crate::input::{GESTURE_BEGIN, GESTURE_CANCEL, GESTURE_END, GESTURE_MAGNIFY, GESTURE_ROTATE, GESTURE_UPDATE};
        use zwp_pointer_gesture_pinch_v1::Event as E;
        match e {
            E::Begin { time, .. } => {
                p.pinch_scale = 1.0;
                p.gesture(GESTURE_MAGNIFY, GESTURE_BEGIN, 0.0, time);
                p.gesture(GESTURE_ROTATE, GESTURE_BEGIN, 0.0, time);
            }
            E::Update { time, scale, rotation, .. } => {
                let step = if p.pinch_scale > 0.0 { scale / p.pinch_scale - 1.0 } else { 0.0 };
                p.pinch_scale = scale;
                p.gesture(GESTURE_MAGNIFY, GESTURE_UPDATE, step, time);
                p.gesture(GESTURE_ROTATE, GESTURE_UPDATE, rotation, time);
            }
            E::End { time, cancelled, .. } => {
                let phase = if cancelled != 0 { GESTURE_CANCEL } else { GESTURE_END };
                p.gesture(GESTURE_MAGNIFY, phase, 0.0, time);
                p.gesture(GESTURE_ROTATE, phase, 0.0, time);
            }
            _ => {}
        }
    }
}

impl Dispatch<zwp_text_input_v3::ZwpTextInputV3, ()> for Pump {
    fn event(p: &mut Self, _: &zwp_text_input_v3::ZwpTextInputV3, e: zwp_text_input_v3::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let Some(t) = &p.text_input {
            t.event(e);
        }
    }
}

impl Dispatch<wl_buffer::WlBuffer, Arc<AtomicBool>> for Pump {
    fn event(p: &mut Self, _: &wl_buffer::WlBuffer, e: wl_buffer::Event, busy: &Arc<AtomicBool>, _: &Connection, _: &QueueHandle<Self>) {
        if let wl_buffer::Event::Release = e {
            busy.store(false, Ordering::Release);
            if p.popup.as_ref().is_some_and(|w| w.dirty) { p.paint_popup(); }
            p.decorate();
        }
    }
}

impl Dispatch<wl_callback::WlCallback, Tag> for Pump {
    fn event(p: &mut Self, _: &wl_callback::WlCallback, e: wl_callback::Event, tag: &Tag, _: &Connection, qh: &QueueHandle<Self>) {
        if let wl_callback::Event::Done { .. } = e {
            match tag {
                Tag::Frame => {
                    p.shared.clock.frame();
                    if !p.shared.answers.owing() {
                        if let Some(bar) = &mut p.bar { bar.content_shown(); }
                    }
                    // The app drew again: the desktop may have turned dark or light.
                    p.decorate();
                }
                Tag::Activate(request,pos,click) => {
                    if let Some(w) = p.popup.as_mut().filter(|w| w.menu.menu.request == *request) {
                        if let Some(row) = w.menu.activate(*pos,*click) { p.finish_popup(row); }
                        else { p.paint_popup(); }
                    }
                }
                Tag::Popup(slot) => {
                    let menu = slot.lock().take();
                    if let Some(menu) = menu { p.open_popup(menu, qh); }
                }
                Tag::Close => p.exit = true,
                Tag::Decorate => p.decorate(),
                Tag::TitleBar(ask) => p.title_bar(*ask),
                Tag::SetState(state) => p.set_state(*state),
                Tag::Resize(w, h) => p.resize(*w, *h),
            }
        }
    }
}

impl Dispatch<wl_surface::WlSurface, ()> for Pump {
    fn event(p: &mut Self, _: &wl_surface::WlSurface, e: wl_surface::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let wl_surface::Event::PreferredBufferScale { factor } = e {
            if !p.fractional && factor > 0 {
                p.geometry(|g| g.scale120 = factor as u32 * 120);
            }
        }
    }
}

impl Dispatch<wp_fractional_scale_v1::WpFractionalScaleV1, ()> for Pump {
    fn event(p: &mut Self, _: &wp_fractional_scale_v1::WpFractionalScaleV1, e: wp_fractional_scale_v1::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let wp_fractional_scale_v1::Event::PreferredScale { scale } = e {
            if scale > 0 {
                p.geometry(|g| g.scale120 = scale);
            }
        }
    }
}

impl Dispatch<xdg_wm_base::XdgWmBase, ()> for Pump {
    fn event(_: &mut Self, base: &xdg_wm_base::XdgWmBase, e: xdg_wm_base::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let xdg_wm_base::Event::Ping { serial } = e {
            base.pong(serial);
        }
    }
}

impl Dispatch<xdg_surface::XdgSurface, ()> for Pump {
    fn event(p: &mut Self, s: &xdg_surface::XdgSurface, e: xdg_surface::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        if let xdg_surface::Event::Configure { serial } = e {
            let floating = !has_state(&p.states, 1) && !has_state(&p.states, 2);
            let mut size = p.pending.take();
            let mut geometry = None;
            if let Some(bar) = &mut p.bar {
                // The configure speaks of the window geometry, the bar included.
                let now = p.shared.geometry();
                let (w, h) = bar.content(size, (now.w, now.h));
                size = Some((w, h));
                geometry = Some([0, -bar.top(), w, h + bar.top()]);
                if floating { p.floating = (w, h); }
            } else if let Some(asked) = size {
                if floating { p.floating = asked; }
            } else if floating {
                size = Some(p.floating);
            }
            p.geometry(|g| {
                if let Some((w, h)) = size {
                    (g.w, g.h) = (w, h);
                }
                g.configured = true;
            });
            p.shared.answers.owe(Instant::now(), Configured { serial, geometry }, |c| c.answer(s));
        }
    }
}

impl Dispatch<xdg_toplevel::XdgToplevel, ()> for Pump {
    fn event(p: &mut Self, _: &xdg_toplevel::XdgToplevel, e: xdg_toplevel::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        match e {
            xdg_toplevel::Event::Configure { width, height, states } => {
                if let Some(bar) = &mut p.bar { bar.states(&states); }
                p.states = states;
                // 0 x 0 leaves the size to the client.
                if width > 0 && height > 0 { p.pending = Some((width, height)); }
            }
            xdg_toplevel::Event::Close => p.session.request_close(),
            _ => {}
        }
    }
}

impl Dispatch<wl_seat::WlSeat, ()> for Pump {
    fn event(p: &mut Self, seat: &wl_seat::WlSeat, e: wl_seat::Event, _: &(), _: &Connection, qh: &QueueHandle<Self>) {
        let wl_seat::Event::Capabilities { capabilities: WEnum::Value(caps) } = e else { return };
        let fine = caps.contains(wl_seat::Capability::Pointer);
        p.primary_pointer = if fine { 0 } else if caps.contains(wl_seat::Capability::Touch) { 1 } else { 2 };
        p.geometry(|_| {});
        if !fine {
            if let Some(pointer) = p.pointer.take() {
                p.shared.pointer.lock().take();
                if let Some(device) = p.shared.cursor_device.lock().take() {
                    device.destroy();
                }
                if let Some(pinch) = p.pinch.take() {
                    pinch.destroy();
                }
                if pointer.version() >= 3 { pointer.release(); }
            }
        } else if p.pointer.is_none() {
            let pointer = seat.get_pointer(qh, ());
            if let Some(m) = &p.cursor_shapes {
                *p.shared.cursor_device.lock() = Some(m.get_pointer(&pointer, qh, ()));
                *p.shared.pointer.lock() = Some(pointer.clone());
            }
            if let Some(g) = &p.gestures {
                p.pinch = Some(g.get_pinch_gesture(&pointer, qh, ()));
            }
            p.pointer = Some(pointer);
        }
        if !caps.contains(wl_seat::Capability::Touch) {
            if let Some(touch) = p.touch.take() {
                p.touch_cancel();
                if touch.version() >= 3 { touch.release(); }
            }
        } else if p.touch.is_none() {
            p.touch = Some(seat.get_touch(qh, ()));
        }
        if !caps.contains(wl_seat::Capability::Keyboard) {
            // Unplugged: the object is dead for good, and a held key sends no release.
            if let Some(keyboard) = p.keyboard.take() {
                p.keyboard_left();
                if keyboard.version() >= 3 { keyboard.release(); }
            }
        } else if p.keyboard.is_none() {
            p.keyboard = Some(seat.get_keyboard(qh, ()));
        }
        if let (Some(m), None) = (&p.text_inputs, &p.text_input) {
            let t = Arc::new(TextInput::new(m.get_text_input(seat, qh, ()), p.conn.clone(), p.session.clone(), &p.router));
            p.router.set_ime(Some(t.clone()));
            p.text_input = Some(t);
        }
    }
}

impl Dispatch<wl_pointer::WlPointer, ()> for Pump {
    fn event(p: &mut Self, pointer: &wl_pointer::WlPointer, e: wl_pointer::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        use super::push_input as push;
        use wl_pointer::Event as E;
        let mods = p.mods.bits();
        if p.decoration_pointer(&e) {
            return;
        }
        match e {
            E::Enter { surface, surface_x, surface_y, .. } if p.popup.as_ref().is_some_and(|w| w.surface == surface) => {
                p.over_popup = true;
                p.popup.as_mut().unwrap().menu.motion(surface_x, surface_y);
                p.paint_popup();
            }
            E::Leave { .. } if p.over_popup => { p.over_popup = false; }
            E::Motion { surface_x, surface_y, .. } if p.over_popup => {
                if let Some(w) = &mut p.popup { w.menu.motion(surface_x,surface_y); }
                p.paint_popup();
            }
            E::Button { state, .. } if p.popup.is_some() => {
                if matches!(state, WEnum::Value(wl_pointer::ButtonState::Pressed)) {
                    if p.over_popup { p.popup_key(keymap::K_ENTER); } else { p.finish_popup(0); }
                }
            }
            E::Axis { value, .. } if p.popup.is_some() => {
                p.popup_key(if value > 0. { keymap::K_DOWN } else { keymap::K_UP });
            }
            E::Enter { serial, surface, surface_x, surface_y } if surface == p.surface => {
                p.shared.enter_serial.store(serial, Ordering::Release);
                p.shared.apply_cursor();
                p.at = (surface_x, surface_y);
                push(IN_MOVE, 0, mods, surface_x, surface_y);
            }
            E::Leave { .. } => {
                p.shared.enter_serial.store(0, Ordering::Release);
                p.at = (-1., -1.);
                push(IN_MOVE, 0, mods, -1., -1.);
            }
            E::Motion { surface_x, surface_y, .. } => {
                p.at = (surface_x, surface_y);
                push(IN_MOVE, 0, mods, surface_x, surface_y);
            }
            E::Button { serial, button, state, .. } => {
                if matches!(state, WEnum::Value(wl_pointer::ButtonState::Pressed)) { p.serial = serial; }
                // linux/input-event-codes.h BTN_* → DOM buttons.
                let b = match button {
                    0x110 => 0,
                    0x112 => 1,
                    0x111 => 2,
                    0x113 => 3,
                    0x114 => 4,
                    _ => return,
                };
                let down = matches!(state, WEnum::Value(wl_pointer::ButtonState::Pressed));
                let (x, y) = p.at;
                push(if down { IN_DOWN } else { IN_UP }, b, mods, x, y);
            }
            E::Axis { axis: WEnum::Value(axis), value, .. } => {
                match axis {
                    wl_pointer::Axis::VerticalScroll => p.axis.dy += value,
                    wl_pointer::Axis::HorizontalScroll => p.axis.dx += value,
                    _ => {}
                }
                // Before wl_seat v5 there is no wl_pointer.frame.
                if pointer.version() < 5 {
                    p.wheel();
                }
            }
            E::AxisDiscrete { axis: WEnum::Value(axis), discrete } => match axis {
                wl_pointer::Axis::VerticalScroll => p.axis.notches.1 += discrete,
                wl_pointer::Axis::HorizontalScroll => p.axis.notches.0 += discrete,
                _ => {}
            },
            E::AxisSource { axis_source: WEnum::Value(source) } => {
                p.axis.finger = matches!(source, wl_pointer::AxisSource::Finger | wl_pointer::AxisSource::Continuous);
            }
            E::AxisStop { .. } => p.axis.stop = true,
            E::Frame => p.wheel(),
            _ => {}
        }
    }
}

/// A finger is the direct pointer that Android's and iOS's contacts are.
impl Dispatch<wl_touch::WlTouch, ()> for Pump {
    fn event(p: &mut Self, _: &wl_touch::WlTouch, e: wl_touch::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        use wl_touch::Event as E;
        match e {
            E::Down { serial, time, surface, id, x, y } => {
                p.serial = serial;
                if let Some(w) = &mut p.popup {
                    if w.surface == surface {
                        w.menu.motion(x, y);
                        p.touch_on_menu = Some(id);
                        p.paint_popup();
                    } else {
                        p.finish_popup(0);
                    }
                    return;
                }
                let (ours, action) = p.bar.as_mut().map_or((false, None), |b| b.touch_down(&surface, id, x, y, time));
                p.decoration_action(action);
                if !ours && surface == p.surface {
                    p.contact(id, IN_DOWN, time, Some((x, y)));
                }
            }
            E::Motion { time, id, x, y } => {
                if p.touch_on_menu == Some(id) {
                    if let Some(w) = &mut p.popup { w.menu.motion(x, y); }
                    p.paint_popup();
                } else if !p.bar.as_mut().is_some_and(|b| b.touch_motion(id, x, y)) {
                    p.contact(id, IN_MOVE, time, Some((x, y)));
                }
            }
            E::Up { time, id, .. } => {
                if p.touch_on_menu == Some(id) {
                    p.touch_on_menu = None;
                    if p.popup.is_some() { p.popup_key(keymap::K_ENTER); }
                } else {
                    let (ours, action) = p.bar.as_mut().map_or((false, None), |b| b.touch_up(id));
                    p.decoration_action(action);
                    if !ours { p.contact(id, IN_UP, time, None); }
                }
            }
            E::Cancel => p.touch_cancel(),
            _ => {}
        }
    }
}

impl Pump {
    fn contact(&mut self, id: i32, kind: u32, time_ms: u32, at: Option<(f64, f64)>) {
        let mods = self.mods.bits();
        let sample = self.touches.sample(id, kind, crate::input::DEVICE_DIRECT, |p| {
            if let Some((x, y)) = at {
                (p.x_pt, p.y_pt) = (x as f32, y as f32);
            }
            p.timestamp_ns = u64::from(time_ms) * 1_000_000;
            p.pressure = if kind == IN_UP { 0. } else { 0.5 };
            p.modifiers = mods;
        });
        if let Some(sample) = sample {
            crate::input::lith_platform_pointer(sample);
        }
    }
    fn touch_cancel(&mut self) {
        self.touch_on_menu = None;
        if let Some(bar) = &mut self.bar { bar.touch_cancel(); }
        for sample in self.touches.cancel_all(0) {
            crate::input::lith_platform_pointer(sample);
        }
    }
}

impl Pump {
    /// No key reaches the window any more: the focus moved, or the last keyboard was unplugged.
    fn keyboard_left(&mut self) {
        self.session.set_window_key(false);
        self.geometry(|_| {});
        if let Some(x) = &mut self.xkb { x.reset_compose(); }
        self.mods.clear();
        self.repeat.set(None);
    }
    fn decode(&self, code: u32, down: bool) -> (Key, bool) {
        super::xkb::decode(self.xkb.as_ref(), code, self.mods.bits(), down)
    }
}

impl Dispatch<wl_keyboard::WlKeyboard, ()> for Pump {
    fn event(p: &mut Self, _: &wl_keyboard::WlKeyboard, e: wl_keyboard::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {
        use wl_keyboard::Event as E;
        match e {
            E::Keymap { format: WEnum::Value(wl_keyboard::KeymapFormat::XkbV1), fd, size } => {
                // pread from 0: the fd's offset is shared with the compositor.
                let file = File::from(fd);
                let mut text = vec![0; size as usize];
                // A held key was read with the old one.
                p.repeat.set(None);
                p.xkb = file.read_exact_at(&mut text, 0).ok().and_then(|_| super::xkb::Keyboard::from_text(&text));
            }
            E::Modifiers { mods_depressed, mods_latched, mods_locked, group, .. } => {
                if let Some(x) = &mut p.xkb {
                    x.update_mask(mods_depressed, mods_latched, mods_locked, group);
                }
            }
            E::Enter { keys, .. } => {
                p.session.set_window_key(true);
                p.geometry(|_| {});
                p.mods.clear();
                for code in keys.as_chunks::<4>().0.iter().map(|c| u32::from_ne_bytes(*c)) {
                    p.mods.update(code, p.decode(code, false).0.id, true);
                }
            }
            E::Leave { .. } => p.keyboard_left(),
            E::RepeatInfo { rate, delay } => p.repeat.configure(rate, delay),
            E::Key { serial, key, state, .. } => {
                let down = matches!(state, WEnum::Value(wl_keyboard::KeyState::Pressed));
                if down { p.serial = serial; }
                if p.popup.is_some() {
                    let id = keymap::evdev_key(key, false);
                    p.mods.update(key, id, down);
                    if down { p.popup_key(id); }
                    return;
                }
                let (k, repeats) = p.decode(key, down);
                p.mods.update(key, k.id, down);
                let k = Key { mods: p.mods.bits(), code: key + super::xkb::EVDEV_OFFSET, ..k };
                if k.id != 0 {
                    if down {
                        p.router.key_down(k.clone());
                    } else {
                        p.router.key_up(k.clone());
                    }
                }
                // Wayland leaves autorepeat to the client (X11 servers repeat themselves).
                p.repeat.key(key, down, k, repeats);
            }
            _ => {}
        }
    }
}

struct PopupWindow {
    pool: Pool,
    dirty: bool,
    menu: Popup,
    surface: wl_surface::WlSurface,
    viewport: Option<wp_viewport::WpViewport>,
    shell: xdg_surface::XdgSurface,
    role: xdg_popup::XdgPopup,
    ready: bool,
}
struct MenuTag;
delegate_noop!(Pump: xdg_positioner::XdgPositioner);
impl Dispatch<wl_surface::WlSurface, MenuTag> for Pump {
    fn event(
        _: &mut Self,
        _: &wl_surface::WlSurface,
        _: wl_surface::Event,
        _: &MenuTag,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
    }
}
impl Dispatch<xdg_surface::XdgSurface, MenuTag> for Pump {
    fn event(
        p: &mut Self,
        shell: &xdg_surface::XdgSurface,
        e: xdg_surface::Event,
        _: &MenuTag,
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if let xdg_surface::Event::Configure { serial } = e {
            if let Some(w) = p.popup.as_mut().filter(|w| &w.shell == shell) {
                shell.ack_configure(serial);
                w.ready = true;
                p.paint_popup();
            }
        }
    }
}
impl Dispatch<xdg_popup::XdgPopup, ()> for Pump {
    fn event(
        p: &mut Self,
        role: &xdg_popup::XdgPopup,
        e: xdg_popup::Event,
        _: &(),
        _: &Connection,
        _: &QueueHandle<Self>,
    ) {
        if matches!(e, xdg_popup::Event::PopupDone) && p.popup.as_ref().is_some_and(|w| &w.role == role) {
            p.finish_popup(0);
        }
    }
}
impl Pump {
    fn open_popup(&mut self, mut menu: Popup, qh: &QueueHandle<Self>) {
        use xdg_positioner::{Anchor, ConstraintAdjustment as Adjust, Gravity};
        if self.popup.is_some() || self.shared.closed.load(Ordering::Acquire) {
            return;
        }
        self.repeat.set(None);
        let (width, height) = menu.pixels();
        let Ok(pool) = Pool::new(&self.shm, qh, width as i32, height as i32) else { return };
        let surface = self.compositor.create_surface(qh, MenuTag);
        let viewport = self.viewporter.as_ref().map(|v| v.get_viewport(&surface, qh, ()));
        match &viewport {
            Some(v) => v.set_destination(WIDTH as i32, menu.height as i32),
            None => surface.set_buffer_scale(menu.scale.round().max(1.) as i32),
        }
        let shell = self._wm_base.get_xdg_surface(&surface, qh, MenuTag);
        let position = self._wm_base.create_positioner(qh, ());
        let [x, y] = menu.menu.point;
        let g = self.shared.geometry();
        // Relative to the window geometry, which begins at the own title bar.
        let top = self.bar.as_ref().map_or(0, decoration::Bar::top);
        position.set_anchor_rect(
            (x as i32).clamp(0, (g.w - 1).max(0)),
            (y as i32).clamp(0, (g.h - 1).max(0)) + top,
            1,
            1,
        );
        position.set_size(WIDTH as i32, menu.height as i32);
        position.set_anchor(Anchor::TopLeft);
        position.set_gravity(Gravity::BottomRight);
        position.set_constraint_adjustment(Adjust::FlipY | Adjust::SlideY | Adjust::SlideX);
        let role = shell.get_popup(Some(&self.parent), &position, qh, ());
        position.destroy();
        if let Some(seat) = &self._seat {
            if self.serial != 0 {
                role.grab(seat, self.serial);
            }
        }
        surface.commit();
        let (conn, handle, request) = (self.conn.clone(), qh.clone(), menu.menu.request);
        menu.accessible(Arc::new(move |pos, click| {
            conn.display().sync(&handle, Tag::Activate(request, pos, click));
            let _ = conn.flush();
        }));
        self.popup = Some(PopupWindow {
            pool, dirty: false,
            menu,
            surface,
            viewport,
            shell,
            role,
            ready: false,
        });
    }
    fn finish_popup(&mut self, row: u64) {
        self.over_popup = false;
        if let Some(w) = self.popup.take() {
            w.role.destroy();
            w.shell.destroy();
            if let Some(v) = w.viewport { v.destroy(); }
            w.surface.destroy();
            w.menu.finish(row);
        }
    }
    fn popup_key(&mut self, key: u32) {
        if let Some(row) = self.popup.as_mut().and_then(|w| w.menu.key(key)) {
            self.finish_popup(row);
        } else {
            self.paint_popup();
        }
    }
    fn paint_popup(&mut self) {
        let Some(w) = self.popup.as_mut().filter(|w| w.ready) else { return };
        match w.pool.upload(|dst| w.menu.paint(dst)) {
            Ok(Some(buffer)) => {
                w.dirty = false;
                w.surface.attach(Some(&buffer), 0, 0);
                w.surface.damage(0, 0, WIDTH as i32, w.menu.height as i32);
                w.surface.commit();
            }
            Ok(None) => w.dirty = true,
            Err(_) => self.finish_popup(0),
        }
    }
}
