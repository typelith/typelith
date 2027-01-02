//! Android window: lapis_host::android's SurfaceView kernel connected to the compositor, with the same method names as `Window` in linux.rs;
//! lib.rs only selects it under cfg lapis_window. lapis-gpu depends on lapis-host, so the kernel provides only primitives and the glue is here:
//!
//! - [`SurfaceBridge`]: the kernel's surface lifecycle (OS main thread) → the generation control word of presentation (lapis-gpu [`SurfaceControl`]).
//! - CPU present: [`AndroidSink`] is a [`FrameSink`] on `ANativeWindow_lock`; the compositor's frame buffer is written into it via platform/present.rs.
//! - Vulkan (cfg lapis_vulkan): the surface arrives after open and each generation is a new `ANativeWindow*`, so [`Layer`] carries the new generation's window
//!   (`rebind`) and backend/vulkan.rs calls `set_window` on that frame; when the control word asks to release the surface, `layer` still returns one (size 0) and the swapchain retires and acks.
//! - Text: open passes the system locale to text_harfrust (`set_locale`) and installs AFontMatcher as platform matching after the fallback chain (`set_matcher`).
use super::present::present_frame;
use lapis_gpu::cpu::present::{FrameSink, PixelLayout, SinkBuffer};
#[cfg(lapis_vulkan)]
use lapis_gpu::surface::Stamp;
use lapis_gpu::surface::{Phase, SurfaceControl};
use lapis_host::android::{self, LockedBuffer, SurfaceListener};
#[cfg(lapis_vulkan)]
use lapis_host::android::RawSurface;
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(lapis_vulkan)]
use std::sync::atomic::AtomicU64;
use std::sync::Arc;
use std::time::Duration;

pub struct Window {
    pub(super) inner: android::Window,
    bridge: Arc<SurfaceBridge>,
    /// Last kernel generation handed to the swapchain ([`Layer::rebind`]).
    #[cfg(lapis_vulkan)]
    bound: AtomicU64,
}

impl Window {
    pub fn open(w: i32, h: i32, clear: u32) -> Result<Self, &'static str> {
        let inner = android::Window::open(w, h, clear)?;
        let bridge = SurfaceBridge::new(Arc::new(SurfaceControl::new()));
        inner.set_listener(bridge.clone());
        // The Activity already had a surface before the window opened: the listener missed attached.
        if inner.raw().is_some() {
            bridge.control.attach();
            bridge.lifecycle();
        }
        #[cfg(feature = "text-harfrust")]
        install_text(inner.locale());
        Ok(Window {
            inner,
            bridge,
            #[cfg(lapis_vulkan)]
            bound: AtomicU64::new(u64::MAX),
        })
    }
    #[cfg(feature = "rt")]
    pub fn haptic(&self, kind: u32) { self.inner.haptic(kind); }
    #[cfg(feature = "rt")]
    pub fn popup_menu(&self, menu: lapis_host::menu::Menu) -> bool {
        self.inner.popup_menu(menu)
    }
    #[cfg(feature = "rt")]
    pub fn set_title(&self, title: &str) -> bool {
        self.inner.set_title(title)
    }
    #[cfg(feature = "rt")]
    pub fn protect_from_capture(&self, on: bool) -> u32 {
        self.inner.protect_from_capture(on)
    }
    pub(super) fn control(&self) -> &SurfaceControl {
        &self.bridge.control
    }
    /// CPU present: a premultiplied RGBA8 frame of `w × h` goes through [`AndroidSink`] into the `ANativeWindow` buffer.
    pub(super) fn present_pixels(&self, px: &[u32], w: i32, h: i32) -> bool {
        present_frame(px, w as u32, h as u32, &mut AndroidSink::new(&self.inner)).unwrap_or(false)
    }
    pub(super) fn release_buffers(&self) {}
}

/// Han fallback considers the app language; AFontMatcher always uses the full system language list.
#[cfg(feature = "text-harfrust")]
fn install_text(locales: String) {
    crate::text_harfrust::set_locale(locales.split(',').next().unwrap_or_default().trim());
    crate::text_harfrust::set_matcher(Box::new(move |family, weight, italic, cp| {
        let text = char::from_u32(cp)?.to_string();
        let family = match family {
            "" => "sans-serif",
            "ui-monospace" => "monospace",
            f => f,
        };
        let (path, index, _) = android::font_match(family, weight.clamp(1, 1000) as u16, italic, &locales, &text)?;
        Some((path.into(), index))
    }));
}

/// One frame of the Vulkan swapchain: the control word read at the start, the window's current device pixel size, and the new window when the kernel replaced the surface (counterpart of `Layer` in linux.rs).
#[cfg(lapis_vulkan)]
pub struct Layer<'a> {
    pub window: &'a Window,
    pub stamp: Stamp,
    pub extent: (u32, u32),
    /// An `ANativeWindow*` the swapchain has not seen before this frame (`set_window`).
    pub rebind: Option<lapis_gpu::vulkan::swapchain::RawWindow>,
}

#[cfg(lapis_vulkan)]
impl Window {
    pub fn layer(&self) -> Option<Layer<'_>> {
        let stamp = self.bridge.control.load();
        if stamp.phase.must_release() {
            return Some(Layer { window: self, stamp, extent: (0, 0), rebind: None });
        }
        let (w, h) = self.inner.device_size()?;
        let rebind = match self.inner.raw()? {
            RawSurface::Android { window, epoch } => (self.bound.swap(epoch, Ordering::AcqRel) != epoch)
                .then_some(lapis_gpu::vulkan::swapchain::RawWindow::Android { window }),
        };
        Some(Layer { window: self, stamp, extent: (w.max(0) as u32, h.max(0) as u32), rebind })
    }

    /// Attached when the GPU backend has built the swapchain: the surface has mostly not arrived, and [`Layer::rebind`] of the first frame gives the window. From then on surfaceDestroyed waits for T0 to drop the swapchain.
    pub fn take_gpu(&self) {
        self.bridge.gpu.store(true, Ordering::Release);
    }

    /// Switched to CPU present and the swapchain is gone: do not wait for T0 any more; release a wait in progress now.
    pub fn leave_gpu(&self) {
        self.bridge.gpu.store(false, Ordering::Release);
        if let Some(epoch) = self.surface_wanted_back() {
            self.ack_drained(epoch);
        }
    }
}

/// The kernel's lifecycle → the presenter's generation control word.
pub struct SurfaceBridge {
    pub control: Arc<SurfaceControl>,
    /// A swapchain uses the surface (Vulkan): only then surfaceDestroyed waits for T0 to drain; CPU present buffers are waited on by the kernel's inflight count.
    gpu: AtomicBool,
}

impl SurfaceBridge {
    pub fn new(control: Arc<SurfaceControl>) -> Arc<Self> {
        Arc::new(Self { control, gpu: AtomicBool::new(false) })
    }
}

impl SurfaceListener for SurfaceBridge {
    fn attached(&self, _window: *mut std::ffi::c_void, _width: i32, _height: i32) {
        // T0 reads the window from `Window::raw` for the new epoch.
        self.control.attach();
        self.lifecycle();
    }
    fn resized(&self, _width: i32, _height: i32) {
        // Same epoch: the swapchain sees the new extent (SUBOPTIMAL /
        // OUT_OF_DATE) and recreates; frames keep flowing meanwhile.
        if android::shows() {
            let _ = self.control.set_phase(Phase::Resizing);
        }
        self.lifecycle();
    }
    fn lifecycle(&self) {
        self.control.follow(android::shows);
    }
    fn locale(&self, _tags: String) {
        #[cfg(feature = "text-harfrust")]
        {
            install_text(_tags);
            crate::font_assets::changed();
        }
    }
    fn destroying(&self, timeout: Duration) -> bool {
        let epoch = self.control.invalidate();
        // After the invalidation: a T0 woken before it would find nothing to do and sleep on.
        android::wake();
        let drained = !self.gpu.load(Ordering::Acquire) || self.control.wait_drained(epoch, timeout);
        self.control.destroy();
        drained
    }
}

/// The CPU present fallback's sink: one locked `ANativeWindow` buffer per frame.
pub struct AndroidSink<'w> {
    window: &'w android::Window,
    locked: Option<LockedBuffer<'static>>,
}

impl<'w> AndroidSink<'w> {
    pub fn new(window: &'w android::Window) -> Self {
        Self { window, locked: None }
    }
}

impl FrameSink for AndroidSink<'_> {
    fn size(&self) -> (u32, u32) {
        self.window.device_size().map_or((0, 0), |(w, h)| (w.max(0) as u32, h.max(0) as u32))
    }
    fn layout(&self) -> PixelLayout {
        match &self.locked {
            Some(b) if b.opaque() => PixelLayout::Rgbx8,
            _ => PixelLayout::Rgba8,
        }
    }
    fn lock(&mut self, width: u32, height: u32) -> lapis_gpu::Result<Option<SinkBuffer<'_>>> {
        // A buffer left from a frame that never presented is posted as is.
        self.locked = None;
        let (Ok(w), Ok(h)) = (i32::try_from(width), i32::try_from(height)) else {
            return Err(lapis_gpu::Error::Invalid(format!("sink size {width}×{height}")));
        };
        self.locked = self.window.lock(w, h);
        Ok(self.locked.as_mut().map(|b| {
            let stride = b.stride();
            SinkBuffer { bytes: b.bytes(), stride }
        }))
    }
    fn present(&mut self) -> lapis_gpu::Result<()> {
        let Some(b) = self.locked.take() else {
            return Err(lapis_gpu::Error::Invalid("present without a locked buffer".into()));
        };
        if b.post() { Ok(()) } else { Err(lapis_gpu::Error::Device("ANativeWindow_unlockAndPost failed".into())) }
    }
}
