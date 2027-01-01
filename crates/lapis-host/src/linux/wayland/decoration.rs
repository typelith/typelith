//! The title bar the window draws where the compositor offers no xdg-decoration (GNOME). Two subsurfaces of the
//! content, whose size and coordinates stay the app's own: the bar above it, and behind it a clear frame whose rim
//! resizes. A mouse and a finger act alike. An app that draws the title bar itself keeps the frame alone, on any compositor.
use super::{MenuTag, Pool, Pump};
use crate::linux::device_px;
use wayland_client::protocol::{wl_shm, wl_subcompositor, wl_subsurface, wl_surface};
use wayland_client::QueueHandle;
use wayland_protocols::wp::cursor_shape::v1::client::wp_cursor_shape_device_v1::Shape;
use wayland_protocols::wp::viewporter::client::{wp_viewport, wp_viewporter};
use wayland_protocols::xdg::shell::client::xdg_toplevel::ResizeEdge;

/// Points: the bar's height (a menu row's, so the same label rasterizer serves both), a button's width, the rim
/// that resizes, and how far from a corner the rim resizes both ways.
const BAR: i32 = 30;
const BUTTON: f64 = 32.;
const EDGE: i32 = 8;
const CORNER: f64 = 16.;
/// Two presses on the title this close in time maximize (ms).
const DOUBLE: u32 = 400;

/// `label(text, width, height, scale)`: the coverage mask of one row in device pixels.
pub(crate) type Label = fn(&str, usize, usize, f64) -> Vec<u8>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Part {
    Title,
    Minimize,
    Maximize,
    Close,
}
/// Three buttons at the right end; a narrow window shares its width among them, so they never overlap.
fn button_width(w: i32) -> f64 {
    BUTTON.min(f64::from(w) / 3.)
}
fn part(w: i32, x: f64) -> Part {
    let from_right = ((f64::from(w) - x) / button_width(w)).ceil() as i64;
    match from_right {
        ..=1 => Part::Close,
        2 => Part::Maximize,
        3 => Part::Minimize,
        _ => Part::Title,
    }
}
/// The edges (`xdg_toplevel.resize_edge` bits) at a point of a frame of `w` x `h`.
fn edges(w: f64, h: f64, x: f64, y: f64) -> u32 {
    u32::from(y < CORNER) | u32::from(y >= h - CORNER) << 1 | u32::from(x < CORNER) << 2 | u32::from(x >= w - CORNER) << 3
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Over {
    Bar,
    Frame,
}

/// Who draws the title bar.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum By {
    Compositor,
    Window,
    App,
}
impl By {
    fn bar(self) -> i32 {
        if self == By::Window { BAR } else { 0 }
    }
}

/// What a press or release asks of the compositor or the session.
pub(super) enum Action {
    Move,
    Resize(ResizeEdge),
    /// The window menu, at a point of the window geometry.
    Menu(i32, i32),
    Minimize,
    Maximize,
    Close,
}

struct Side {
    surface: wl_surface::WlSurface,
    sub: wl_subsurface::WlSubsurface,
    viewport: wp_viewport::WpViewport,
    pool: Option<Pool>,
}
impl Side {
    fn new(
        compositor: &super::wl_compositor::WlCompositor,
        subcompositor: &wl_subcompositor::WlSubcompositor,
        viewporter: &wp_viewporter::WpViewporter,
        parent: &wl_surface::WlSurface,
        at: (i32, i32),
        qh: &QueueHandle<Pump>,
    ) -> Self {
        let surface = compositor.create_surface(qh, MenuTag);
        let sub = subcompositor.get_subsurface(&surface, parent, qh, ());
        sub.set_position(at.0, at.1);
        // It repaints on its own: the content commits on another thread.
        sub.set_desync();
        let viewport = viewporter.get_viewport(&surface, qh, ());
        Side { surface, sub, viewport, pool: None }
    }
    /// Shows `w` x `h` points from a buffer of `px` device pixels; false while both buffers are in use.
    fn show(&mut self, shm: &wl_shm::WlShm, qh: &QueueHandle<Pump>, (w, h): (i32, i32), px: (i32, i32), fill: impl FnOnce(&mut [u8])) -> bool {
        if self.pool.as_ref().is_none_or(|p| p.size != px) {
            self.pool = Pool::new(shm, qh, px.0, px.1).ok();
        }
        let Some(pool) = &mut self.pool else { return true };
        let Ok(Some(buffer)) = pool.upload(|data| {
            data.clear();
            data.resize(px.0 as usize * px.1 as usize * 4, 0);
            fill(data);
        }) else {
            return false;
        };
        self.viewport.set_destination(w, h);
        self.surface.attach(Some(&buffer), 0, 0);
        self.surface.damage_buffer(0, 0, px.0, px.1);
        self.surface.commit();
        true
    }
    fn hide(&mut self) {
        self.surface.attach(None, 0, 0);
        self.surface.commit();
    }
    fn destroy(self) {
        self.viewport.destroy();
        self.sub.destroy();
        self.surface.destroy();
    }
}

/// What the buffers on screen were painted from.
#[derive(Clone, PartialEq, Eq)]
struct Drawn {
    by: By,
    size: (i32, i32),
    scale120: u32,
    title: String,
    dark: bool,
    active: bool,
    maximized: bool,
    fullscreen: bool,
}

pub(super) struct Bar {
    bar: Side,
    frame: Side,
    by: By,
    maximized: bool,
    fullscreen: bool,
    active: bool,
    /// The content's size while neither maximized nor fullscreen: what a configure without a size returns to.
    floating: (i32, i32),
    drawn: Option<Drawn>,
    /// Its commits wait for the content's: the size changed, and the two are to change together.
    together: bool,
    /// Where the pointer is, when on the bar or frame.
    over: Option<(Over, f64, f64)>,
    /// The serial of the pointer's last enter, which a cursor shape names.
    entered: u32,
    /// The button pressed, and the contact that pressed it (None: the pointer).
    pressed: Option<(Part, Option<i32>, f64, f64)>,
    last_title_press: Option<u32>,
}

impl Bar {
    pub(super) fn new(
        compositor: &super::wl_compositor::WlCompositor,
        subcompositor: &wl_subcompositor::WlSubcompositor,
        viewporter: &wp_viewporter::WpViewporter,
        parent: &wl_surface::WlSurface,
        size: (i32, i32),
        by: By,
        qh: &QueueHandle<Pump>,
    ) -> Self {
        let bar = Side::new(compositor, subcompositor, viewporter, parent, (0, -BAR), qh);
        let frame = Side::new(compositor, subcompositor, viewporter, parent, (-EDGE, -EDGE - by.bar()), qh);
        frame.sub.place_below(parent);
        Bar {
            bar, frame, by, maximized: false, fullscreen: false, active: false, floating: size,
            drawn: None, together: false, over: None, entered: 0, pressed: None, last_title_press: None,
        }
    }
    /// Points the bar takes above the content.
    pub(super) fn top(&self) -> i32 {
        if self.fullscreen { 0 } else { self.height() }
    }
    fn height(&self) -> i32 {
        self.by.bar()
    }
    pub(super) fn by(&self) -> By {
        self.by
    }
    /// Another one draws the bar from now on. The content's size after it: a floating window keeps the content, any other its own size.
    pub(super) fn hand_over(&mut self, by: By, now: (i32, i32)) -> (i32, i32) {
        let window = now.1 + self.top();
        self.by = by;
        self.pressed = None;
        self.frame.sub.set_position(-EDGE, -self.height() - EDGE);
        if self.maximized || self.fullscreen { (now.0, (window - self.top()).max(1)) } else { now }
    }
    /// The states of an `xdg_toplevel.configure`.
    pub(super) fn states(&mut self, states: &[u8]) {
        let has = |n: u32| states.as_chunks::<4>().0.iter().any(|s| u32::from_ne_bytes(*s) == n);
        (self.maximized, self.fullscreen, self.active) = (has(1), has(2), has(4));
    }
    /// The content's size after a configure that asked for the window geometry `asked`, if it named one.
    pub(super) fn content(&mut self, asked: Option<(i32, i32)>, now: (i32, i32)) -> (i32, i32) {
        let floating = !self.maximized && !self.fullscreen;
        let size = match asked {
            Some((w, h)) => (w, (h - self.top()).max(1)),
            None if floating => self.floating,
            None => now,
        };
        if floating { self.floating = size; }
        size
    }
    /// Repaints what differs from the buffers on screen.
    pub(super) fn update(&mut self, shm: &wl_shm::WlShm, qh: &QueueHandle<Pump>, size: (i32, i32), scale120: u32, title: &str, dark: bool, label: Option<Label>) {
        let next = Drawn {
            by: self.by, size, scale120, title: title.to_owned(), dark,
            active: self.active, maximized: self.maximized, fullscreen: self.fullscreen,
        };
        if self.drawn.as_ref() == Some(&next) {
            return;
        }
        let resized = self.drawn.as_ref().is_none_or(|d| (d.by, d.size, d.scale120, d.fullscreen) != (self.by, size, scale120, next.fullscreen));
        if resized && !self.together {
            self.together = true;
            for side in [&self.bar, &self.frame] { side.sub.set_sync(); }
        }
        let (w, h) = size;
        let scale = f64::from(scale120) / 120.;
        let mut done = true;
        if next.fullscreen || self.by != By::Window {
            self.bar.hide();
        } else {
            let px = (device_px(w, scale120), device_px(BAR, scale120));
            done &= self.bar.show(shm, qh, (w, BAR), px, |data| paint(data, px, scale, &next, label));
        }
        if next.fullscreen || next.maximized || self.by == By::Compositor {
            self.frame.hide();
        } else {
            // Clear all over: one pixel, stretched.
            done &= self.frame.show(shm, qh, (w + 2 * EDGE, h + self.by.bar() + 2 * EDGE), (1, 1), |_| {});
        }
        self.drawn = done.then_some(next);
    }
    /// The content shows its newest size: from here the bar repaints on its own again.
    pub(super) fn content_shown(&mut self) {
        if std::mem::take(&mut self.together) {
            for side in [&self.bar, &self.frame] { side.sub.set_desync(); }
        }
    }
    fn on(&self, surface: &wl_surface::WlSurface) -> Option<Over> {
        if surface == &self.bar.surface {
            Some(Over::Bar)
        } else if surface == &self.frame.surface {
            Some(Over::Frame)
        } else {
            None
        }
    }
    fn edges_at(&self, x: f64, y: f64) -> u32 {
        let (w, h) = self.drawn.as_ref().map_or(self.floating, |d| d.size);
        edges(f64::from(w + 2 * EDGE), f64::from(h + self.height() + 2 * EDGE), x, y)
    }
    fn width(&self) -> i32 {
        self.drawn.as_ref().map_or(self.floating.0, |d| d.size.0)
    }
    /// The pointer came onto a surface; true when it is one of ours.
    pub(super) fn enter(&mut self, surface: &wl_surface::WlSurface, serial: u32, x: f64, y: f64) -> bool {
        self.entered = serial;
        self.over = self.on(surface).map(|o| (o, x, y));
        self.over.is_some()
    }
    /// True when the pointer was on one of ours.
    pub(super) fn leave(&mut self) -> bool {
        self.pressed = self.pressed.filter(|p| p.1.is_some());
        self.over.take().is_some()
    }
    /// True when the pointer is on one of ours.
    pub(super) fn motion(&mut self, x: f64, y: f64) -> bool {
        if let Some(o) = &mut self.over {
            (o.1, o.2) = (x, y);
        }
        self.over.is_some()
    }
    pub(super) fn hovered(&self) -> bool {
        self.over.is_some()
    }
    /// The cursor where the pointer is on the bar or frame.
    pub(super) fn cursor(&self) -> Option<(u32, Shape)> {
        let (over, x, y) = self.over?;
        let shape = match (over, self.edges_at(x, y)) {
            (Over::Frame, 1) => Shape::NResize,
            (Over::Frame, 2) => Shape::SResize,
            (Over::Frame, 4) => Shape::WResize,
            (Over::Frame, 8) => Shape::EResize,
            (Over::Frame, 5) => Shape::NwResize,
            (Over::Frame, 9) => Shape::NeResize,
            (Over::Frame, 6) => Shape::SwResize,
            (Over::Frame, 10) => Shape::SeResize,
            _ => Shape::Default,
        };
        Some((self.entered, shape))
    }
    pub(super) fn maximized(&self) -> bool {
        self.maximized
    }
    fn press(&mut self, over: Over, contact: Option<i32>, x: f64, y: f64, time: u32) -> Option<Action> {
        if over == Over::Frame {
            return ResizeEdge::try_from(self.edges_at(x, y)).ok().filter(|e| *e != ResizeEdge::None).map(Action::Resize);
        }
        match part(self.width(), x) {
            Part::Title => {
                if self.last_title_press.replace(time).is_some_and(|last| time.wrapping_sub(last) < DOUBLE) {
                    self.last_title_press = None;
                    Some(Action::Maximize)
                } else {
                    Some(Action::Move)
                }
            }
            button => {
                self.pressed = Some((button, contact, x, y));
                None
            }
        }
    }
    /// A button acts when it is let go where it was pressed.
    fn release(&mut self, contact: Option<i32>, x: f64, y: f64) -> Option<Action> {
        let (button, ..) = self.pressed.take_if(|p| p.1 == contact)?;
        let on_bar = (0. ..f64::from(self.width())).contains(&x) && (0. ..f64::from(BAR)).contains(&y);
        if !on_bar || part(self.width(), x) != button {
            return None;
        }
        Some(match button {
            Part::Minimize => Action::Minimize,
            Part::Maximize => Action::Maximize,
            _ => Action::Close,
        })
    }
    /// The pointer's button `button` (linux BTN_*) on the bar or frame.
    pub(super) fn button(&mut self, button: u32, down: bool, time: u32) -> Option<Action> {
        let (over, x, y) = self.over?;
        match (button, down) {
            (0x110, true) => self.press(over, None, x, y, time),
            (0x110, false) => self.release(None, x, y),
            (0x111, true) if over == Over::Bar => Some(Action::Menu(x as i32, y as i32)),
            _ => None,
        }
    }
    /// A finger went down; true when on one of ours.
    pub(super) fn touch_down(&mut self, surface: &wl_surface::WlSurface, id: i32, x: f64, y: f64, time: u32) -> (bool, Option<Action>) {
        match self.on(surface) {
            Some(over) => (true, self.press(over, Some(id), x, y, time)),
            None => (false, None),
        }
    }
    /// True for the finger that holds a button.
    pub(super) fn touch_motion(&mut self, id: i32, x: f64, y: f64) -> bool {
        match &mut self.pressed {
            Some(p) if p.1 == Some(id) => {
                (p.2, p.3) = (x, y);
                true
            }
            _ => false,
        }
    }
    pub(super) fn touch_up(&mut self, id: i32) -> (bool, Option<Action>) {
        match self.pressed {
            Some((_, Some(held), x, y)) if held == id => (true, self.release(Some(id), x, y)),
            _ => (false, None),
        }
    }
    /// The compositor took the fingers over.
    pub(super) fn touch_cancel(&mut self) {
        self.pressed = self.pressed.filter(|p| p.1.is_none());
    }
    pub(super) fn destroy(self) {
        self.bar.destroy();
        self.frame.destroy();
    }
}

/// ARGB8888 in memory: blue, green, red, alpha. Flat shapes; light or dark as the desktop is.
fn paint(data: &mut [u8], (w, h): (i32, i32), scale: f64, d: &Drawn, label: Option<Label>) {
    let (back, ink): (u8, u8) = if d.dark { (48, 235) } else { (235, 40) };
    let ink = if d.active { ink } else { 128 };
    let points = d.size.0;
    let button = button_width(points);
    let title_px = (((f64::from(points) - 3. * button) * scale).floor().max(0.) as usize).min(w as usize);
    let title = label.filter(|_| title_px > 0).map(|l| l(&d.title, title_px, h as usize, scale)).unwrap_or_default();
    for (i, px) in data.as_chunks_mut::<4>().0.iter_mut().enumerate() {
        let (col, row) = (i % w as usize, i / w as usize);
        let (x, y) = ((col as f64 + 0.5) / scale, (row as f64 + 0.5) / scale);
        let part = part(points, x);
        // From the button's middle, in points; the glyphs shrink with a narrow button.
        let mid = f64::from(points) - button * match part { Part::Close => 0.5, Part::Maximize => 1.5, _ => 2.5 };
        let (dx, dy, r) = (x - mid, y - f64::from(BAR) / 2., (button / 4.).min(5.));
        let inside = dx.abs() <= r && dy.abs() <= r;
        let mark = match part {
            Part::Title => None,
            Part::Minimize => Some(dx.abs() <= r && dy.abs() <= 0.75),
            Part::Maximize => Some(inside && (r - dx.abs() <= 1.5 || r - dy.abs() <= 1.5)),
            Part::Close => Some(inside && (dx.abs() - dy.abs()).abs() <= 1.),
        };
        let alpha = match mark {
            Some(mark) => if mark { 255 } else { 0 },
            None if col < title_px => u16::from(title.get(row * title_px + col).copied().unwrap_or(0)),
            None => 0,
        };
        let shade = ((u16::from(ink) * alpha + u16::from(back) * (255 - alpha)) / 255) as u8;
        px.copy_from_slice(&[shade, shade, shade, 255]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn buttons_share_a_narrow_window_without_overlapping() {
        assert_eq!([0., 199., 200., 232., 263., 264., 295.].map(|x| part(296, x)),
            [Part::Title, Part::Title, Part::Minimize, Part::Maximize, Part::Maximize, Part::Close, Part::Close]);
        // 60 points: 20 each, and no title.
        assert_eq!([0., 19.9, 20.1, 39.9, 40.1, 59.].map(|x| part(60, x)),
            [Part::Minimize, Part::Minimize, Part::Maximize, Part::Maximize, Part::Close, Part::Close]);
    }

    #[test]
    fn the_rim_resizes_by_its_edges_and_corners() {
        let at = |x, y| edges(312., 246., x, y);
        assert_eq!([at(100., 2.), at(100., 244.), at(2., 100.), at(310., 100.)], [1, 2, 4, 8]);
        assert_eq!([at(2., 2.), at(310., 2.), at(2., 244.), at(310., 244.)], [5, 9, 6, 10]);
    }

    #[test]
    fn a_long_title_stops_before_the_buttons() {
        let d = Drawn { by: By::Window, size: (200, 100), scale120: 120, title: "long".into(), dark: false, active: true, maximized: false, fullscreen: false };
        let mut data = vec![0; 200 * 30 * 4];
        paint(&mut data, (200, 30), 1., &d, Some(|_, w, h, _| vec![255; w * h]));
        let at = |x: usize| data[(15 * 200 + x) * 4];
        // The title's room is 200 - 3 * 32; right of it is the clear part of the first button.
        assert_eq!([at(0), at(103), at(105)], [40, 40, 235]);
    }
}
