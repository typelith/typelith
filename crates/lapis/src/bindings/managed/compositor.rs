use super::{transport_error, word};
use crate::{
    bindings::compositor::{Session, WakePort},
    icons::Icons,
    probe::cold,
    transport::{Config, EventBatch, Transaction, Transport},
    ui::{
        producer::Producer,
        tree::Ui,
    },
    wire::*,
};
use lith::{Pinned, Scope};

#[lith::class]
#[repr(C)]
pub struct LapisCompositor {
    // accessibility.enable() and edit setup can precede run().
    next_menu: u32,
    /// The scheme the system bars were told.
    #[cfg(any(target_os = "android", target_os = "ios"))]
    bars: Option<bool>,
    pub(super) sent_epoch: u64,
    pub(super) surface: Option<lapis_host::metrics::MetricsSnapshot>,
    /// The WindowMetrics mirror page `Window.*` reads (lith::sab), republished with every new snapshot.
    window_metrics: Option<lith::SharedBytes>,
    pub(super) host: std::sync::Arc<lapis_host::session::WindowHostEndpoint>,
    pub(super) session: Option<Session>,
    wake: Option<WakePort>,
    pub(super) tx: Transaction,
    pub(super) motion: Motion,
    pub(super) reduced: bool,
    pub(super) custom_title_bar: bool,
    pub(super) event_batch: Option<EventBatch>,
    pub(super) mode: u32,
    pub(super) ui_commit: Option<crate::segments::UiCommitSeg>,
    pub(super) events: Option<crate::segments::EventSeg>,
    pub(super) pending_scene: Option<super::scene::PendingScene>,
    pub(super) ui: Ui,
    pub(super) resize: std::collections::HashMap<u32, super::ui::Observations>,
    pub(super) scene: Producer,
    pub(super) root: i64,
    pub(super) icons: Icons,
    /// lith-mono, registered on demand.
    pub(super) fonts: crate::fonts::Fonts,
    pub(super) image_error: u32,
    /// Text editing: the fields' EditCore and the headless virtual platform.
    pub(super) edit: super::edit::EditHost,
    /// UI worker side of MotionValue (values.rs).
    pub(super) mv: super::values::Values,
    /// Decode thread and cache directory of the session.
    pub(super) assets: crate::assets::Assets,
    /// Semantic records, geometry and AccessKit updates (a11y.rs).
    pub(super) a11y: super::a11y::A11y,
    pub(super) probe: Option<Box<dyn crate::probe::DocumentProbe>>,
}

impl LapisCompositor {
    pub(super) fn enter_host(&self) -> lapis_host::session::Scope {
        lapis_host::session::enter(self.host.clone())
    }
    /// The presented row of `id` as the presented window's ten numbers (flags, x, y, w, h, scaleX, scaleY, opacity,
    /// scrollX, scrollY); None when the compositor has not presented it.
    fn presented_row(&self, id: f64) -> Option<[f64; 10]> {
        let p = self.transport()?.presented(word(id))?;
        if id != p.id as f64 + p.reserved as f64 * 4294967296. { return None; }
        Some([p.flags as f64, p.x as f64, p.y as f64, p.w as f64, p.h as f64, p.scaleX as f64, p.scaleY as f64, p.opacity as f64, p.scrollX as f64, p.scrollY as f64])
    }
    pub(super) fn session(&self) -> Result<&Session, String> {
        self.session
            .as_ref()
            .ok_or_else(|| "lapis: the compositor is stopped".into())
    }
    /// app.textWidth: the same text backend as layout.
    pub(crate) fn text_width_units(&self, units: &[u16], size: f64, weight: f64) -> f64 {
        self.scene.text_width(units, size, weight)
    }
    pub(super) fn transport(&self) -> Option<&Transport> {
        self.session.as_ref()?.read_transport().ok()
    }
    pub(super) fn transport_mut(&mut self) -> Result<&mut Transport, String> {
        self.session
            .as_mut()
            .ok_or_else(|| "lapis: the compositor is stopped".to_owned())?
            .transport()
    }
    fn begin(&mut self, mut config: Config, wake: Option<&WakePort>) -> Result<(), String> {
        if self.running() {
            return Err("lapis: a compositor is already running".into());
        }
        config.custom_title_bar = self.custom_title_bar;
        #[cfg(all(target_os = "linux", lapis_window))]
        if wake.is_some() && crate::wants_window(config.mode) { lapis_host::linux::prepare(); }
        #[cfg(feature = "os-tester")]
        {
            let ui = self.host.ui::<crate::a11y::SessionUi>();
            ui.telemetry.init(self.host.id);
            ui.telemetry.quota.set(self.ui.images.image_lease_bytes()).ok();
        }
        let mut session = Session::prepare_for(config, self.host.clone())?;
        if let Some(wake) = wake {
            session.attach_port(wake.clone())?;
        }
        let mut tx = Transaction::new();
        tx.set_reduced_motion(self.reduced);
        if let Some(data) = self.icons.data().filter(|data| data.offsets.len() > 1) {
            tx.upload_icons(data).map_err(transport_error)?;
        }
        if let Some(font) = self.fonts.mono() {
            tx.upload_font(font).map_err(transport_error)?;
        }
        // Values created before the compositor started (module top-level motionValue): their commands are appended and applied with the first transaction.
        tx.append(std::mem::take(&mut self.tx));
        if wake.is_some() {
            session.begin_with_window()?;
        } else {
            session.begin()?;
        }
        self.session = Some(session);
        self.wake = wake.cloned();
        self.tx = tx;
        self.motion = Motion::default();
        self.event_batch = None;
        self.mode = config.mode;
        Ok(())
    }
    pub(super) fn shut_down(&mut self) -> Option<WakePort> {
        self.ui_commit = None;
        self.events = None;
        self.pending_scene = None;
        if self.session.take().is_some() {
            self.sent_epoch = 0;
            self.surface = None;
            self.host = Default::default();
            self.ui.attach_host(Some(self.host.clone()));
            self.edit.reset_platform();
        }
        self.assets.reset();
        self.custom_title_bar = false;
        self.tx = Transaction::new();
        self.wake.take()
    }
    pub(crate) fn start_notified_host(
        this: Pinned<Self>,
        scope: &mut Scope<'_>,
        width: f64,
        height: f64,
        mode: f64,
        clear_color: f64,
        max_slots: f64,
        wake: WakePort,
    ) -> lith::Result<()> {
        let config = config(width, height, mode, clear_color, max_slots);
        let result = this
            .get(scope)?
            .with_mut(scope, |value| value.begin(config, Some(&wake)))?;
        if result.is_err() {
            wake.close(scope)?;
        }
        result.map_err(Into::into)
    }
    pub(crate) fn stop_host(this: Pinned<Self>, scope: &mut Scope<'_>) -> lith::Result<()> {
        if let Some(wake) = this.get(scope)?.with_mut(scope, Self::shut_down)? {
            wake.close(scope)?;
        }
        Ok(())
    }
    pub(super) fn new() -> Self {
        let host: std::sync::Arc<lapis_host::session::WindowHostEndpoint> = Default::default();
        let mut ui = Ui::new();
        ui.attach_host(Some(host.clone()));
        Self {
            next_menu: 0,
            #[cfg(any(target_os = "android", target_os = "ios"))]
            bars: None,
            sent_epoch: 0,
            surface: None,
            window_metrics: None,
            host,
            session: None,
            wake: None,
            tx: Transaction::new(),
            motion: Motion::default(),
            reduced: false,
            custom_title_bar: false,
            event_batch: None,
            ui_commit: None,
            events: None,
            pending_scene: None,
            mode: Mode::Step,
            ui,
            resize: Default::default(),
            scene: Producer::default(),
            root: 0,
            icons: Icons::default(),
            fonts: crate::fonts::Fonts::default(),
            image_error: 0,
            edit: Default::default(),
            mv: super::values::Values::session(),
            assets: Default::default(),
            a11y: Default::default(),
            probe: crate::probe::document(),
        }
    }
}

#[cfg_attr(feature = "rt", lith::export)]
pub fn create_lapis_host(scope: &mut Scope<'_>) -> lith::Result<Pinned<LapisCompositor>> {
    LapisCompositor::new().into_managed(scope)?.pin()
}

#[cfg(feature = "rt")]
#[lith::methods]
impl LapisCompositor {
    #[lith(receiver)]
    pub fn start_notified(
        this: Pinned<LapisCompositor>,
        scope: &mut Scope<'_>,
        width: f64,
        height: f64,
        mode: f64,
        clear_color: f64,
        max_slots: f64,
        wake: lith::Port<f64>,
    ) -> lith::Result<()> {
        Self::start_notified_host(this, scope, width, height, mode, clear_color, max_slots, wake)
    }
    #[lith(receiver)]
    pub fn watch_scenes(this: Pinned<LapisCompositor>, scope: &mut Scope<'_>, notify: lith::Port<f64>) -> lith::Result<bool> {
        let port = notify.clone();
        let ok = this.get(scope)?.with_mut(scope, |value| {
            value.host.watch_scenes(move |id| { port.post(id); })
        })?;
        if !ok { notify.close(scope)?; }
        Ok(ok)
    }
    #[lith(receiver)]
    pub fn stop(this: Pinned<LapisCompositor>, scope: &mut Scope<'_>) -> lith::Result<()> {
        Self::stop_host(this, scope)
    }
    /// The presented window: the last presented row of `id` into `out` (ten numbers, see `presented_row`); false, and
    /// `out` untouched, when there is none.
    #[lith(receiver)]
    pub fn read_presented(this: Pinned<LapisCompositor>, scope: &mut Scope<'_>, id: f64, out: lith::ViewMut<f64>) -> lith::Result<bool> {
        let Some(row) = this.get(scope)?.with(scope, |value| value.presented_row(id))? else { return Ok(false) };
        out.copy_from(scope, &row)?;
        Ok(true)
    }
    #[lith(receiver)]
    pub fn set_text(
        this: Pinned<LapisCompositor>,
        scope: &mut Scope<'_>,
        id: f64,
        value: Pinned<lith::String>,
        x: f64,
        y: f64,
        size: f64,
        color: f64,
    ) -> lith::Result<()> {
        let units = value.get(scope)?.to_utf16()?;
        this.get(scope)?
            .with_mut(scope, |value| {
                let glyphs = crate::ui::text::run(&units, x, y as f32, size, 0.0);
                value.tx.glyphs(
                    word(id),
                    GlyphsRec {
                        color: word(color),
                        size: size as f32,
                        ..GlyphsRec::default()
                    },
                    &glyphs,
                ).map_err(transport_error)
            })?
            .map_err(Into::into)
    }
}

#[cfg_attr(feature = "rt", lith::methods)]
impl LapisCompositor {
    pub fn bind_back(&self, can_consume: bool, horizontal: bool) {
        self.host.back.publish(can_consume, horizontal);
    }

    pub fn native_window(&self) -> String {
        self.host.native_window().to_string()
    }

    pub fn presented_control(&self) -> Result<lith::SharedBytes, String> {
        Ok(self.session()?.read_transport()?.presented_control())
    }
    pub fn presented_page(&self, values: bool, index: f64) -> Result<lith::SharedBytes, String> {
        if !(0.0..4096.0).contains(&index) || index.fract() != 0.0 {
            return Err("lapis: invalid page".into());
        }
        self.session()?.read_transport()?.presented_page(values, index as usize)
            .ok_or_else(|| "lapis: page exceeds slot limit".into())
    }
    #[lith::fast]
    pub fn version() -> u32 {
        crate::ABI_VERSION
    }
    #[lith::fast]
    pub fn wire_version() -> u32 {
        WIRE_VERSION
    }

    pub fn select_scene(&self, id: u32) {
        self.host.scene.store(id.into(), std::sync::atomic::Ordering::Release);
    }
    pub fn start(
        &mut self,
        width: f64,
        height: f64,
        mode: f64,
        clear_color: f64,
        max_slots: f64,
    ) -> Result<(), String> {
        self.begin(config(width, height, mode, clear_color, max_slots), None)
    }

    /// The WindowMetrics mirror page (lith::sab, [`WindowMetrics`]): TS reads it with the generated
    /// WindowMetricsReader; the latest snapshot is on it already.
    pub fn window_metrics_buffer(&mut self) -> lith::Result<lith::SharedBytes> {
        if self.window_metrics.is_none() {
            let page = lith::SharedBytes::new(WINDOW_METRICS.bytes())?;
            lith_core::sab::mirror::init(&page, 0, &WINDOW_METRICS)?;
            if let Some(m) = &self.surface { publish_window_metrics(&page, m)?; }
            self.window_metrics = Some(page);
        }
        Ok(self.window_metrics.clone().unwrap())
    }

    /// Take the host's new metrics snapshot: one publication feeds the style resolver, the reactive window and the
    /// WindowMetrics page. False when there is no snapshot newer than the last one taken.
    pub fn surface_metrics(&mut self) -> lith::Result<bool> {
        let Some(m) = self.host.metrics() else { return Ok(false) };
        if self.surface.is_some_and(|old| old.seq == m.seq) { return Ok(false); }
        self.surface = Some(m);
        if let Some(page) = &self.window_metrics { publish_window_metrics(page, &m)?; }
        self.ui.set_insets(crate::ui::environment::Insets {
            safe: m.safe_area, keyboard: m.keyboard.target_bottom,
        });
        Ok(true)
    }

    #[lith::fast]
    pub fn running(&self) -> bool {
        self.session.as_ref().is_some_and(Session::running)
    }
    #[lith::fast]
    pub fn close_requested(&self) -> bool {
        self.host.close_requested()
    }
    #[lith::fast]
    pub fn cancel_close(&self) {
        self.host.cancel_close();
    }
    #[lith::fast]
    pub fn acknowledge(&self) {
        if let Some(transport) = self.transport() {
            transport.acknowledge();
        }
    }
    pub fn step(&self, dt_ms: f64) -> Result<f64, String> {
        self.session()?.step(dt_ms)
    }
    /// Supported UI routes (not hardware availability). Step mode has no window.
    pub fn ux_capabilities(&self) -> u32 {
        #[cfg(lapis_window)]
        if self.session.as_ref().is_some_and(Session::has_window) {
            return u32::from(cfg!(any(target_vendor = "apple", target_os = "android")))
                | (u32::from(cfg!(target_os = "macos")) << 1);
        }
        0
    }

    /// The system bars lie over the interface: their icons contrast with its colors.
    #[cfg(any(target_os = "android", target_os = "ios"))]
    pub(super) fn system_bars(&mut self, dark: bool) {
        let Some(session) = self.session.as_ref().filter(|_| self.bars != Some(dark)) else { return };
        #[cfg(target_os = "android")]
        let told = session.has_window();
        #[cfg(target_os = "android")]
        if told { lapis_host::android::color_scheme(dark); }
        // UIStatusBarStyleLightContent (1), UIStatusBarStyleDarkContent (3)
        #[cfg(target_os = "ios")]
        let told = session.surface_effect(lapis_host::apple_window::SurfaceEffect::StatusBar(if dark { 1 } else { 3 }));
        if told { self.bars = Some(dark); }
    }

    /// The language the app is shown in (BCP 47), for every window of the process; empty follows the system again.
    pub fn set_language(&self, tag: &str) {
        lapis_host::language::set_app(tag);
        #[cfg(feature = "text-harfrust")]
        crate::text_harfrust::set_locale(&lapis_host::language::system());
        crate::font_assets::changed();
        self.host.fonts_changed();
    }

    /// The language (BCP 47) of the few labels Lapis writes itself: the app's, else the system's. Empty when it is unknown, and
    /// for the system's without a window, so that a run without one is the same on every machine.
    pub fn system_language(&self) -> String {
        if let Some(tag) = lapis_host::language::app() { return tag; }
        #[cfg(lapis_window)]
        if self.session.as_ref().is_some_and(Session::has_window) {
            return lapis_host::language::system();
        }
        String::new()
    }

    pub fn haptic(&self, kind: f64) {
        if !self.reduced && (0.0..=6.0).contains(&kind) && kind.fract() == 0.0 {
            #[cfg(target_vendor = "apple")]
            if let Some(session) = &self.session {
                session.surface_effect(lapis_host::apple_window::SurfaceEffect::Haptic { style: kind as u32, anchor: 0 });
            }
            #[cfg(target_os = "android")]
            if let Some(session) = &self.session { session.haptic(kind as u32); }
        }
    }

    pub fn set_menu_bar(&mut self, rows: Vec<f64>, strings: Vec<String>) -> f64 {
        #[cfg(target_os = "macos")]
        if let Some(session) = &self.session {
            use lapis_host::apple_window::SurfaceEffect::MenuBar;
            if rows.is_empty() && strings.is_empty() {
                session.surface_effect(MenuBar(None));
            } else {
                self.next_menu = self.next_menu.wrapping_add(1).max(1);
                if let Some(menu) = lapis_host::menu::Menu::bar(&self.host, self.next_menu, &rows, strings) {
                    if session.surface_effect(MenuBar(Some(menu))) { return self.next_menu.into(); }
                }
            }
        }
        #[cfg(not(target_os = "macos"))]
        let _ = (rows, strings);
        0.
    }

    /// Zero means unsupported, invalid or no window. Accepted requests complete
    /// through the same input stream as the press that opened the menu.
    pub fn popup_menu(&mut self, rows: Vec<f64>, strings: Vec<String>, x: f64, y: f64) -> f64 {
        #[cfg(lapis_window)]
        if let Some(session) = &self.session {
            self.next_menu = self.next_menu.wrapping_add(1).max(1);
            if let Some(menu) = lapis_host::menu::Menu::decode(&self.host, self.next_menu, [x,y], &rows, strings) {
                if session.popup_menu(menu) { return self.next_menu.into(); }
            }
        }
        #[cfg(not(lapis_window))]
        let _ = (rows, strings, x, y);
        0.
    }
    pub fn set_custom_title_bar(&mut self, on: bool) {
        self.custom_title_bar = on;
    }
    pub fn has_window(&self) -> bool {
        #[cfg(lapis_window)]
        if let Some(session) = &self.session { return session.has_window(); }
        false
    }
    pub fn window_error(&self) -> String {
        self.session.as_ref().and_then(Session::window_error).unwrap_or_default().to_owned()
    }
    /// Sets the window's title. 0: unsupported or no window; 1: applied; 2: platform failure on a live window.
    pub fn set_title(&self, title: String) -> u32 {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if let Some(session) = &self.session {
            return u32::from(session.set_title(&title));
        }
        #[cfg(any(windows, target_os = "android"))]
        if let Some(session) = &self.session {
            if !session.has_window() { return 0; }
            return if session.set_title(&title) { 1 } else { 2 };
        }
        let _ = title;
        0
    }
    /// 0: unsupported or no window; 1: enforced; 2: limited; 3: platform failure on a live window.
    pub fn protect_from_capture(&self, on: bool) -> u32 {
        #[cfg(any(windows, target_os = "android"))]
        if let Some(session) = &self.session { return session.protect_from_capture(on); }
        let _ = on;
        0
    }
    /// Custom title bar interactions: 0 move with the held pointer, 1 show the desktop window menu.
    pub fn title_bar(&self, ask: f64) -> bool {
        #[cfg(target_os = "linux")]
        if let (Some(session), Some(ask)) = (&self.session, lapis_host::linux::TitleBar::from_index(ask as u32)) { return session.title_bar(ask); }
        let _ = ask;
        false
    }
    /// 0: no window; 1: applied; 2: not implemented on this platform; 3: platform failure.
    pub fn set_window_state(&self, state: f64) -> u32 {
        #[cfg(target_os = "linux")]
        {
            let Some(session) = &self.session else { return 0 };
            if !session.has_window() { return 0; }
            return if (0.0..=3.0).contains(&state) && state.fract() == 0.0 && session.set_window_state(state as u8) { 1 } else { 3 };
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = state;
            2
        }
    }
    /// 0: no window; 1: applied; 2: not implemented on this platform; 3: platform failure.
    pub fn resize_window(&self, width: f64, height: f64) -> u32 {
        #[cfg(target_os = "linux")]
        {
            let Some(session) = &self.session else { return 0 };
            if !session.has_window() { return 0; }
            return if session.resize_window(width.round() as i32, height.round() as i32) { 1 } else { 3 };
        }
        #[cfg(not(target_os = "linux"))]
        {
            let _ = (width, height);
            2
        }
    }
    /// Brings the window to the front after a user action, whose activation token is `token` (empty: none was given); without one it
    /// only asks for attention. False without a window, and where the platform or the display has no way to do it.
    pub fn activate(&self, user_action: bool, token: String) -> bool {
        #[cfg(any(target_os = "linux", target_os = "macos", windows))]
        if let Some(session) = &self.session { return session.activate(user_action.then_some(&token)); }
        let _ = (user_action, token);
        false
    }
    /// The window's mouse pointer: kind is a CURSOR ordinal; no-op without a window (the host remembers the current value, UiApp.cursor).
    #[lith::fast]
    pub fn set_cursor(&self, kind: f64) {
        let _ = kind;
        // A debugger reports the shape the app asked for, window or not.
        if let Some(p) = self.probe.as_deref().filter(|_| (0.0..256.0).contains(&kind)) {
            cold(|| p.cursor(kind as u32));
        }
        #[cfg(lapis_window)]
        if let Some(session) = &self.session {
            if kind.is_finite() && (0.0..256.0).contains(&kind) {
                session.set_cursor(kind as u32);
            }
        }
    }
    pub fn frames_done(&self) -> Result<u32, String> {
        self.session()?.frames_done()
    }
    /// Shows the frames of an external slot in a node (`external.ts`); slot 0: nothing any more.
    pub fn bind_external(&self, node: f64, slot: u32) -> bool {
        lapis_host::external::bind(&self.host, node as u64, (slot != 0).then_some(slot))
    }
    /// One notified frame: requestAnimationFrame, or UI writes the
    /// parked frame loop buffered. Level-triggered; repeated calls coalesce.
    #[lith::fast]
    pub fn request_frame(&self) {
        if let Some(session) = &self.session { session.request_frame(); }
    }
    pub fn capture(&self, path: &str) -> Result<(), String> {
        self.session()?.capture(path)
    }
    pub fn want_checksum(&self, on: bool) -> Result<(), String> {
        self.session()?.want_checksum(on)
    }
    pub fn checksum(&self) -> Result<u32, String> {
        self.session()?.checksum()
    }
    pub fn device_scale(&self) -> Result<f64, String> {
        self.session()?.device_scale()
    }
    pub fn pixel(&self, x: f64, y: f64) -> Result<u32, String> {
        Ok(self.session()?.pixel(x as i32, y as i32)?.swap_bytes())
    }
    pub fn paint_state(&self, id: f64, k: f64) -> Result<f64, String> {
        self.session()?.paint_state(word(id), k as i32 as u32)
    }
    #[lith::fast]
    pub fn motion(&mut self, kind: f64, duration: f64, p0: f64, p1: f64, p2: f64, p3: f64) {
        self.motion = Motion {
            kind: kind as i32 as u32,
            duration: duration as f32,
            p0: p0 as f32,
            p1: p1 as f32,
            p2: p2 as f32,
            p3: p3 as f32,
        };
    }
    #[lith::fast]
    pub fn set_reduced_motion(&mut self, on: bool) {
        self.reduced = on;
        self.tx.set_reduced_motion(on);
    }

    pub fn create(&mut self, id: f64) -> Result<(), String> {
        self.tx.create(word(id)).map_err(transport_error)
    }
    pub fn set_root(&mut self, id: f64) -> Result<(), String> {
        self.tx.set_root(word(id)).map_err(transport_error)
    }
    pub fn set_box(
        &mut self,
        id: f64,
        x: f64,
        y: f64,
        w: f64,
        h: f64,
    ) -> Result<(), String> {
        self.tx
            .set_box(
                word(id),
                BoxRec {
                    x: x as f32,
                    y: y as f32,
                    w: w as f32,
                    h: h as f32,
                    opacity: 1.0,
                    motion: self.motion,
                    ..BoxRec::default()
                },
            )
            .map_err(transport_error)
    }
    pub fn set_paint(
        &mut self,
        id: f64,
        background: f64,
        radius: f64,
    ) -> Result<(), String> {
        self.tx
            .set_paint(
                word(id),
                PaintRec {
                    background: word(background),
                    radius: radius as f32,
                    ..PaintRec::default()
                },
            )
            .map_err(transport_error)
    }
    /// Sends the frame and returns its number. -1: the frames before it still wait for T0 and leave no room. This one is kept as it
    /// is, to be committed again; T0 reports the frame that makes room.
    pub fn commit(&mut self) -> Result<f64, String> {
        let session = self.session.as_mut().ok_or_else(|| "lapis: the compositor is stopped".to_owned())?;
        if !session.read_transport()?.admits(&self.tx) {
            session.request_frame();
            return Ok(-1.);
        }
        #[cfg(feature = "os-tester")]
        let nonempty = !self.tx.is_empty();
        let layout = self.tx.layout;
        let seq = session.commit(&mut self.tx)?;
        #[cfg(feature = "os-tester")]
        self.host.ui::<crate::a11y::SessionUi>().telemetry.commit(if nonempty { seq } else { 0 });
        if let Some(m) = layout { self.sent_epoch = m.seq; }
        if let Some(next) = self.pending_scene.take() {
            self.acknowledge_scene(next, seq as u32);
            if let Some(p) = self.probe.as_deref() { cold(|| p.committed(seq)); }
        }
        Ok(seq as f64)
    }
}

use lith_core::sab::schema::{Mirror, Row};

include!("window_metrics.gen.rs");
const WINDOW_METRICS: Mirror = WindowMetrics::SCHEMA;

/// One WindowMetrics publication (the keyboard height is its target, as for the insets).
fn window_metrics_values(m: &lapis_host::metrics::MetricsSnapshot) -> WindowMetrics {
    let [t, r, b, l] = m.safe_area.map(f64::from);
    WindowMetrics {
        inner_width: m.width.into(), inner_height: m.height.into(), device_pixel_ratio: m.scale.into(), max_fps: m.max_fps.into(),
        safe_area_top: t, safe_area_right: r, safe_area_bottom: b, safe_area_left: l,
        keyboard_height: m.keyboard.target_bottom.into(), keyboard_duration_ms: m.keyboard.duration_ms.into(),
        keyboard_curve: m.keyboard.raw_curve.into(), font_scale: m.text_scale.into(), dark: m.dark, high_contrast: m.high_contrast,
        reduced_motion: m.reduce_motion, active: m.foreground, primary_pointer: m.primary_pointer.into(), can_hover: m.can_hover,
        state: m.window_state.into(),
    }
}

fn publish_window_metrics(page: &lith::SharedBytes, m: &lapis_host::metrics::MetricsSnapshot) -> lith::Result<()> {
    lith_core::sab::mirror::publish(page, 0, &window_metrics_values(m).words())?;
    Ok(())
}

#[cfg(test)]
mod window_metrics_tests {
    use super::*;
    use lith_core::sab::mirror;

    /// A snapshot published on the page reads back field for field (and the page carries the schema version).
    #[test]
    fn a_published_snapshot_reads_back_in_schema_order() {
        let mut host = LapisCompositor::new();
        let m = lapis_host::metrics::MetricsSnapshot {
            seq: 3, width: 1280., height: 720.5, scale: 2., max_fps: 120., safe_area: [47., 0., 34., 0.], text_scale: 1.25,
            dark: true, high_contrast: false, reduce_motion: true, foreground: true, primary_pointer: 1, can_hover: false,
            window_state: 1,
            keyboard: lapis_host::metrics::KeyboardTransition { target_bottom: 291., duration_ms: 250., raw_curve: 7, ..Default::default() },
        };
        host.surface = Some(m);
        let page = host.window_metrics_buffer().unwrap();
        assert_eq!(page.atomic_load_u32(4, std::sync::atomic::Ordering::Acquire).unwrap(), WINDOW_METRICS.version());
        let mut out = vec![0; WINDOW_METRICS.data_words()];
        assert!(mirror::read(&page, 0, &mut out).unwrap());
        assert_eq!(out, window_metrics_values(&m).words());
        assert_eq!(WindowMetrics::decode(&out), window_metrics_values(&m));
        let f = |k: usize| f64::from_bits(u64::from(out[2 * k]) | u64::from(out[2 * k + 1]) << 32);
        assert_eq!((f(0), f(1), f(8), f(9), f(10), f(11)), (1280., 720.5, 291., 250., 7., 1.25));
        assert_eq!(&out[24..31], &[1, 0, 1, 1, 1, 0, 1], "dark, high_contrast, reduced_motion, active, primary_pointer, can_hover, state");
    }

    /// The page packages/lapis/test/sab/window-metrics.test.mjs reads back (two publications, even version 4).
    #[test]
    fn the_page_pins_the_typescript_fixture() {
        let sample = WindowMetrics {
            inner_width: 1280., inner_height: 720.5, device_pixel_ratio: 2., max_fps: 120., safe_area_top: 47., safe_area_bottom: 34.,
            keyboard_height: 291., keyboard_duration_ms: 250., keyboard_curve: 7., font_scale: 1.25, dark: true, reduced_motion: true,
            active: true, primary_pointer: 1, state: 1, ..Default::default()
        };
        let page: Vec<std::sync::atomic::AtomicU32> = (0..WINDOW_METRICS.bytes() / 4).map(|_| 0.into()).collect();
        mirror::init(&page[..], 0, &WINDOW_METRICS).unwrap();
        mirror::publish(&page[..], 0, &sample.words()).unwrap();
        mirror::publish(&page[..], 0, &sample.words()).unwrap();
        let bytes: Vec<u8> = page.iter().flat_map(|w| w.load(std::sync::atomic::Ordering::Relaxed).to_le_bytes()).collect();
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/lapis/test/sab/window-metrics.bin");
        if std::env::var("LITH_UPDATE_GOLDEN").as_deref() == Ok("1") { std::fs::write(path, &bytes).unwrap(); }
        assert_eq!(std::fs::read(path).unwrap(), bytes, "WindowMetrics page changed: rerun with LITH_UPDATE_GOLDEN=1");
    }
}

fn config(width: f64, height: f64, mode: f64, clear_color: f64, max_slots: f64) -> Config {
    Config {
        width: (width as i32).max(0) as u32,
        height: (height as i32).max(0) as u32,
        mode: mode as i32 as u32,
        clear_color: word(clear_color),
        max_slots: match max_slots as i32 {
            ..=0 => Config::default().max_slots,
            n => n.min(1 << 24) as u32,
        },
        ..Config::default()
    }
}

pub(super) fn loop_keys(values: &[f64]) -> Result<Vec<LoopKey>, String> {
    let (keys, suffix) = values.as_chunks::<6>();
    if !suffix.is_empty() {
        return Err("lapis: invalid keyframe data".into());
    }
    Ok(keys
        .iter()
        .map(|&[offset, value, x1, y1, x2, y2]| LoopKey {
            offset: offset as f32,
            value: value as f32,
            x1: x1 as f32,
            y1: y1 as f32,
            x2: x2 as f32,
            y2: y2 as f32,
        })
        .collect())
}

#[cfg(test)]
mod event_ring_tests {
    use super::*;
    use crate::segments::EventSeg;

    const EVENT_RECORD: usize = 6;

    /// Three Step frames of a subscribed value written each frame, each frame's batch drained `capacity` records at a time.
    fn frames(capacity: usize) -> Vec<Vec<f64>> {
        let config = Config { width: 16, height: 16, max_slots: 8, ring_bytes: 4096, event_capacity: 32, input_capacity: 4, ..Config::default() };
        let mut host = LapisCompositor::new();
        host.session = Some(Session::start(config).unwrap());
        host.events = Some(EventSeg::for_records(capacity));
        assert_eq!(host.events.as_ref().unwrap().capacity(), capacity);
        let mut tx = Transaction::new();
        tx.value_create(6, ValueFlag::Subscribed, 0.).unwrap();
        host.session.as_mut().unwrap().commit(&mut tx).unwrap();
        let mut frames = Vec::new();
        for frame in 1..=3 {
            tx.value_set(6, 0, f64::from(frame) * 10.).unwrap();
            host.session.as_mut().unwrap().commit(&mut tx).unwrap();
            host.step(16.).unwrap();
            let mut events = Vec::new();
            loop {
                let n = host.poll_event_segment(-1.).unwrap() as usize;
                if n != 0 {
                    let records = host.events.as_ref().unwrap().read_records();
                    assert_eq!(records.len(), n * EVENT_RECORD);
                    events.extend(records);
                }
                if n < capacity {
                    break;
                }
            }
            assert!(host.event_batch.is_none(), "a short drain ends the batch");
            frames.push(events);
        }
        host.shut_down();
        frames
    }

    /// The ring keeps queue order and batch ends: one drain per batch and one record per drain give the same events,
    /// and each frame reports the value's change (ValueChange, id 6, a = the value).
    #[test]
    fn event_ring_drains_a_batch_in_queue_order() {
        let _serial = crate::SESSION_TEST_LOCK.lock();
        // a Frame event's b is the frame's measured time (µs): not comparable between runs
        let timeless = |frames: Vec<Vec<f64>>| -> Vec<Vec<f64>> {
            frames.into_iter().map(|mut batch| {
                for r in batch.chunks_mut(EVENT_RECORD).filter(|r| r[0] == f64::from(CompositorEventKind::Frame)) {
                    r[5] = 0.;
                }
                batch
            }).collect()
        };
        let whole = timeless(frames(64));
        assert_eq!(whole, timeless(frames(1)));
        for (k, batch) in whole.iter().enumerate() {
            let change = batch.chunks(EVENT_RECORD).find(|r| r[0] == f64::from(CompositorEventKind::ValueChange));
            assert_eq!(change.map(|r| (r[1], r[4])), Some((6., (k as f64 + 1.) * 10.)), "{batch:?}");
        }
    }
}

#[cfg(all(test, feature = "rt"))]
#[test]
fn hot_tables_publish_only_valid_extensions() {
    let mut host = LapisCompositor::new();
    host.publish_tables(vec![], "p0000t").unwrap();
    let first = host.icons.data().unwrap();
    // Neither a malformed stream, a reordered ID nor invalid style input
    // may replace the atlas retained by the current session.
    for (styles, icons) in [
        (vec![], "p0000tp0t"),
        (vec![], "p1111t"),
        (vec![-3.0], "p0000tp1111t"),
    ] {
        assert!(host.publish_tables(styles, icons).is_err());
        assert!(std::sync::Arc::ptr_eq(&first, &host.icons.data().unwrap()));
    }
    host.publish_tables(vec![], "p0000tp1111t").unwrap();
    assert_eq!(host.icons.data().unwrap().offsets, [0, 5, 10]);
}

#[cfg(test)]
#[test]
fn accessibility_enabled_before_start_is_local_to_one_run() {
    let mut app = LapisCompositor::new();
    app.a11y_enable();
    let cfg = config(64., 64., Mode::Step as f64, 0., 64.);
    app.begin(cfg, None).unwrap();
    let _scope = app.session().unwrap().enter();
    assert!(crate::a11y::host().wanted());
    let id = lapis_host::session::current().id;
    app.shut_down();
    assert_ne!(app.host.id, id);
}

#[cfg(test)]
#[test]
fn a_change_of_the_system_fonts_reaches_the_next_layout() {
    let mut app = LapisCompositor::new();
    app.ui.set_measure(Some(Box::new(crate::ui::tree::EmbeddedFont)));
    let root = app.create_element(1.).unwrap();
    let text = app.ui.create_text("a".encode_utf16().collect::<Vec<_>>());
    app.ui.insert(root as i64, text, 0);
    let layout = |app: &mut LapisCompositor| {
        app.ui.clear_dirty();
        app.layout(root, 100., 100.);
        app.ui.dirty_flags(text) & crate::ui::tree::D_TEXT != 0
    };
    layout(&mut app);
    assert!(!layout(&mut app), "nothing changed");
    let woken = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let seen = woken.clone();
    app.host.set_wake(Some(std::sync::Arc::new(move || seen.store(true, std::sync::atomic::Ordering::SeqCst))));
    app.host.fonts_changed();
    assert!(woken.load(std::sync::atomic::Ordering::SeqCst) && app.host.take_frame_request(), "a window at rest gets a frame");
    assert!(layout(&mut app), "the text is drawn again");
    assert!(!layout(&mut app), "once");
}

