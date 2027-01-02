#![forbid(unsafe_code)]
use crate::{
    transport::{Config, Transaction, Transport},
    wire,
};
use std::sync::Arc;

#[cfg(feature = "rt")]
pub(crate) type WakePort = lith::Port<f64>;

/// One isolate-affine session, owning the producer storage until stop + join.
pub struct CompositorSession {
    host: Arc<lapis_host::session::WindowHostEndpoint>,
    transport: Option<Transport>,
    instance: Option<Arc<crate::Instance>>,
    prepared: bool,
}
pub use CompositorSession as Session;
impl CompositorSession {
    pub fn prepare(config: Config) -> Result<Self, String> {
        Self::prepare_for(config, Arc::default())
    }
    pub(super) fn prepare_for(config: Config, host: Arc<lapis_host::session::WindowHostEndpoint>) -> Result<Self, String> {
        let transport = Transport::new(config).map_err(|e| format!("lapis: {e:?}"))?;
        #[cfg(lapis_text)]
        crate::systext::inherit(&host);
        Ok(Self {
            host,
            transport: Some(transport),
            instance: None,
            prepared: true,
        })
    }
    /// The host session this compositor wakes and its worker runs in.
    pub fn host(&self) -> &Arc<lapis_host::session::WindowHostEndpoint> {
        &self.host
    }
    /// Ask T0 for one notified frame (requestAnimationFrame, or UI writes
    /// buffered while the frame loop is parked waiting for T0).
    pub fn request_frame(&self) {
        self.host.wake();
    }
    pub(crate) fn enter(&self) -> lapis_host::session::Scope {
        lapis_host::session::enter(self.host.clone())
    }
    pub fn start(config: Config) -> Result<Self, String> {
        let mut session = Self::prepare(config)?;
        session.begin()?;
        Ok(session)
    }
    /// Set the renderer explicitly, without reading LITH_UI_RENDERER / LITH_UI_SCALE: Rust golden frame tests pin `Display::reference()`.
    pub fn start_with(config: Config, display: crate::Display) -> Result<Self, String> {
        let mut session = Self::prepare(config)?;
        session.begin_on(true, false, Ok(display))?;
        Ok(session)
    }
    pub fn begin(&mut self) -> Result<(), String> {
        self.begin_inner(false)
    }
    fn begin_inner(&mut self, fail_spawn: bool) -> Result<(), String> {
        self.begin_inner_on(true, fail_spawn)
    }
    #[cfg(feature = "rt")]
    pub(crate) fn begin_with_window(&mut self) -> Result<(), String> {
        self.begin_inner_on(false, false)
    }
    fn begin_inner_on(&mut self, headless: bool, fail_spawn: bool) -> Result<(), String> {
        // Renderer and scale are read once at compositor start; an invalid value fails the start.
        self.begin_on(headless, fail_spawn, crate::Display::from_env())
    }
    fn begin_on(&mut self, headless: bool, fail_spawn: bool, display: Result<crate::Display, String>) -> Result<(), String> {
        if !self.prepared {
            return Err("lapis: session is not prepared".into());
        }
        let t = self.transport.as_ref().unwrap();
        let _scope = self.enter();
        let instance = display.and_then(|display| crate::start_side(t.side(), headless, fail_spawn, display));
        self.prepared = false;
        match instance {
            Ok(i) => {
                let worker = Arc::downgrade(&i);
                let wake = Arc::downgrade(&t.notifications);
                let notify = wake.clone();
                let host = Arc::downgrade(&self.host);
                // The request goes the way of the input before it. The notice comes at once: TS gives that way a limit.
                let ask: Option<Arc<dyn Fn() + Send + Sync>> = if headless { None } else {
                    Some(Arc::new(move || {
                        if let Some(host) = host.upgrade() {
                            lapis_host::session::with(&host, || lapis_host::input::push_input(lapis_host::IN_CLOSE, 0, 0, 0., 0.));
                        }
                        if let Some(w) = notify.upgrade() { w.publish(); }
                    }))
                };
                self.host.install_close(ask, move || {
                    // AppKit/UIScene requests retirement. Only the owner drains.
                    if let Some(i) = worker.upgrade() { crate::invalidate(&i); }
                    if let Some(w) = wake.upgrade() { w.close(); }
                });
                self.transport.as_mut().unwrap().owner = Arc::downgrade(&i);
                self.instance = Some(i);
                Ok(())
            }
            Err(e) => {
                self.transport.take();
                Err(e)
            }
        }
    }
    pub fn running(&self) -> bool {
        self.instance.as_ref().is_some_and(crate::is_running)
    }
    fn live(&self) -> Result<&crate::Instance, String> {
        self.instance
            .as_ref()
            .filter(|i| crate::is_running(i))
            .map(AsRef::as_ref)
            .ok_or_else(|| "lapis: session stopped".into())
    }
    /// What `f` finds on T0 between two frames, also while the picture rests or is stepped by hand. T0 needs nothing of the caller's
    /// thread for it. None: no T0, or no answer within `limit`.
    pub fn ask<T: Send + 'static>(&self, limit: std::time::Duration, f: impl FnOnce(&mut crate::compositor::Comp) -> T + Send + 'static) -> Option<T> {
        crate::query(self.live().ok()?, Some(limit), f).ok()
    }
    pub fn transport(&mut self) -> Result<&mut Transport, String> {
        self.live()?;
        Ok(self.transport.as_mut().unwrap())
    }
    pub fn read_transport(&self) -> Result<&Transport, String> {
        self.live()?;
        Ok(self.transport.as_ref().unwrap())
    }
    pub fn commit(&mut self, tx: &mut Transaction) -> Result<u64, String> {
        let _scope = self.enter();
        let t = self.transport()?;
        let before = t.sequence();
        let seq = t.commit(tx).map_err(|e| format!("lapis: {e:?}"))?;
        if seq != before { self.host.wake(); }
        Ok(seq)
    }
    /// Immediately revoke access and stop notifications. The render worker
    /// tears down its scene asynchronously while this session owns the region.
    pub fn close(&mut self) {
        let _scope = self.enter();
        self.prepared = false;
        if self.instance.is_some() { self.host.finish_close(); }
        if let Some(t) = &self.transport { t.notifications.close(); }
        if let Some(i) = &self.instance { crate::invalidate(i); }
    }
    /// Nonblocking completion check for an isolate driving its own loop.
    pub fn try_drain(&mut self) -> bool {
        if self.prepared { return false; }
        if let Some(i) = &self.instance {
            if crate::is_running(i) || i.worker.lock().as_ref().is_some_and(|w| !w.is_finished()) {
                return false;
            }
        }
        self.stop();
        true
    }
    /// Synchronous drain for native callers and the Drop fallback.
    pub fn stop(&mut self) {
        self.close();
        if let Some(i) = self.instance.take() {
            crate::stop_inst(&i);
        }
        self.transport.take();
        self.prepared = false;
    }
    pub fn abandon(&mut self) {
        if self.prepared {
            self.stop();
        }
    }
    pub fn step(&self, dt_ms: f64) -> Result<f64, String> {
        let i = self.live()?;
        if i.mode != wire::Mode::Step {
            return Err("lapis: step needs step mode".into());
        }
        Ok(crate::step_inst(i, dt_ms))
    }
    /// Native callers only. TS/Node frame loops use the persistent Port, never
    /// block the isolate waiting for a callback or another event source.
    pub fn wait_frame(&self) -> Result<f64, String> {
        let i = self.live()?;
        if i.mode == wire::Mode::Step {
            return Err("lapis: use step in step mode".into());
        }
        Ok(crate::wait_frame_inst(i))
    }
    pub fn frames_done(&self) -> Result<u32, String> {
        Ok(self.live()?.ctl.lock().frames_done)
    }
    pub fn capture(&self, path: &str) -> Result<(), String> {
        self.live()?.ctl.lock().capture = Some(path.into());
        self.host.wake();
        Ok(())
    }
    pub fn want_checksum(&self, on: bool) -> Result<(), String> {
        self.live()?.ctl.lock().want_checksum = on;
        Ok(())
    }
    pub fn checksum(&self) -> Result<u32, String> {
        Ok(self.live()?.ctl.lock().last_checksum)
    }
    pub fn device_scale(&self) -> Result<f64, String> {
        Ok(crate::device_scale_inst(self.live()?))
    }
    /// The window's mouse pointer: handed to the platform when there is a window (NSCursor on macOS, cursor-shape / X cursor font on Linux); no-op without a window (headless, Node).
    #[cfg(all(feature = "rt", lapis_window))]
    pub(crate) fn set_cursor(&self, kind: u32) {
        if let Some(window) = self.instance.as_ref().and_then(|i| i.window.as_ref()) {
            window.set_cursor(kind);
        }
    }
    #[cfg(all(feature = "rt", lapis_window))]
    pub(crate) fn has_window(&self) -> bool {
        self.instance.as_ref().is_some_and(|i| i.window.is_some())
    }
    #[cfg(feature = "rt")]
    pub(crate) fn window_error(&self) -> Option<&str> {
        self.instance.as_ref().and_then(|i| i.window_error.as_deref())
    }
    #[cfg(all(feature = "rt", target_os = "android"))]
    pub(crate) fn haptic(&self, kind: u32) {
        if let Some(window) = self.instance.as_ref().and_then(|i| i.window.as_ref()) {
            window.haptic(kind);
        }
    }
    #[cfg(all(feature = "rt", lapis_window))]
    pub(crate) fn popup_menu(&self, menu: lapis_host::menu::Menu) -> bool {
        self.instance.as_ref().and_then(|i| i.window.as_ref()).is_some_and(|w| w.popup_menu(menu))
    }
    #[cfg(all(feature = "rt", any(target_os = "linux", target_os = "macos", windows, target_os = "android")))]
    pub fn set_title(&self, title: &str) -> bool {
        self.instance.as_ref().and_then(|i| i.window.as_ref()).is_some_and(|w| w.set_title(title))
    }
    #[cfg(all(feature = "rt", any(windows, target_os = "android")))]
    pub fn protect_from_capture(&self, on: bool) -> u32 {
        self.instance.as_ref().and_then(|i| i.window.as_ref()).map_or(0, |w| w.protect_from_capture(on))
    }
    #[cfg(all(feature = "rt", any(target_os = "linux", target_os = "macos", windows)))]
    pub fn title_bar(&self, ask: lapis_host::TitleBar) -> bool {
        self.instance.as_ref().and_then(|i| i.window.as_ref()).is_some_and(|w| w.title_bar(ask))
    }
    #[cfg(all(feature = "rt", any(target_os = "linux", windows)))]
    pub fn set_window_state(&self, state: u8) -> u32 {
        self.instance.as_ref().and_then(|i| i.window.as_ref()).is_some_and(|w| w.set_state(state)).into()
    }
    #[cfg(all(feature = "rt", target_os = "macos"))]
    pub fn set_window_state(&self, state: u8) -> u32 {
        self.instance.as_ref().and_then(|i| i.window.as_ref()).map_or(0, |w| w.set_state(state))
    }
    #[cfg(all(feature = "rt", target_os = "macos"))]
    pub fn window_state_status(&self) -> u32 {
        self.instance.as_ref().and_then(|i| i.window.as_ref()).map_or(0, |w| w.state_status())
    }
    #[cfg(all(feature = "rt", any(target_os = "linux", target_os = "macos", windows)))]
    pub fn resize_window(&self, w: i32, h: i32) -> bool {
        self.instance.as_ref().and_then(|i| i.window.as_ref()).is_some_and(|win| win.resize(w, h))
    }
    #[cfg(all(feature = "rt", any(target_os = "linux", target_os = "macos", windows)))]
    pub fn activate(&self, action: Option<&str>) -> bool {
        self.instance.as_ref().and_then(|i| i.window.as_ref()).is_some_and(|w| w.activate(action))
    }
    #[cfg(target_vendor = "apple")]
    pub fn surface_effect(&self, effect: lapis_host::apple_window::SurfaceEffect) -> bool {
        self.instance.as_ref().and_then(|i| i.window.as_ref())
            .is_some_and(|w| w.effect(lapis_host::apple_window::Producer::Ui, effect))
    }
    pub fn platform_text(&self) -> Result<bool, String> {
        Ok(crate::platform_text_inst(self.live()?))
    }
    pub fn pixel(&self, x: i32, y: i32) -> Result<u32, String> {
        Ok(crate::pixel_inst(self.live()?, x, y))
    }
    pub fn paint_state(&self, id: u32, k: u32) -> Result<f64, String> {
        crate::paint_inst(self.live()?, id, k)
    }

    /// Supply a persistent (not ONCE) Port created by M's isolate adapter. The
    /// adapter acknowledges then drains Transport before invoking the TS Function.
    #[cfg(feature = "rt")]
    pub fn attach_port(&mut self, port: WakePort) -> Result<(), String> {
        if !self.prepared {
            return Err("lapis: attach port before begin".into());
        }
        if self
            .transport
            .as_ref()
            .unwrap()
            .notifications
            .attach(Box::new(port))
        {
            Ok(())
        } else {
            Err("lapis: port already attached".into())
        }
    }
}
impl Drop for CompositorSession {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests;
