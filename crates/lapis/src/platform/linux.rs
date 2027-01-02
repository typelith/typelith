//! Linux window: lapis_host::linux's Wayland / X11 kernel connected to the compositor.
//!
//! - [`Window`] wraps the kernel window with the same method names as `apple_window::Window` (lib.rs only selects it under cfg lapis_window), plus the generation control word of the presentation surface
//!   (lapis-gpu [`SurfaceControl`]): `invalidate` only makes T0 stop touching the surface (Vulkan drops the swapchain on the next frame and acks); the native window is destroyed
//!   in `close`, after the compositor has been joined, so a swapchain never outlives its `wl_surface` / X window.
//! - CPU present: [`Sink`] is a [`FrameSink`] on the kernel's bitmap present (`wl_shm` / `PutImage`); the compositor's frame buffer is written through `write_pixels`.
//! - Vulkan (cfg lapis_vulkan = features vulkan + text-harfrust): [`Window::raw_window`] gives lapis-gpu's swapchain the raw handles; X11 opens a separate libxcb connection (`VK_KHR_xcb_surface`
//!   wants `xcb_connection_t*`, while the kernel's own connection is pure-Rust x11rb). [`Layer`] is the control word read at the start of a frame and the window's device pixel size (counterpart of Metal's `MetalLayer`).
//! - Text input: while the kernel window is open it registers the Linux editing platform with the session, and lib's compositor implementation (the same `TextInputHandler` as macOS) takes over keys and the input method
//!   (Wayland `zwp_text_input_v3`; on X11, GTK-style key bindings first).
use super::present::present_frame;
use lapis_gpu::cpu::present::{FrameSink, PixelLayout, SinkBuffer};
use lapis_gpu::surface::SurfaceControl;
#[cfg(lapis_vulkan)]
use lapis_gpu::surface::Stamp;
use lapis_host::linux;

pub struct Window {
    pub(super) inner: linux::Window,
    control: SurfaceControl,
    /// Scratch frame of CPU present (premultiplied RGBA8; the kernel's present wants u32).
    staging: parking_lot::Mutex<Vec<u32>>,
    #[cfg(lapis_vulkan)]
    xcb: parking_lot::Mutex<Option<std::sync::Arc<linux::XcbConnection>>>,
}

impl Window {
    pub fn open(w: i32, h: i32, clear: u32) -> Result<Self, &'static str> {
        Self::open_with(w, h, clear, false)
    }
    pub fn open_with(w: i32, h: i32, clear: u32, custom_title_bar: bool) -> Result<Self, &'static str> {
        let inner = linux::Window::open_with(w, h, clear, custom_title_bar)?;
        let control = Self::active_control()?;
        inner.set_title_label(menu_label);
        Ok(Window {
            inner,
            control,
            staging: Default::default(),
            #[cfg(lapis_vulkan)]
            xcb: Default::default(),
        })
    }
    #[cfg(feature = "rt")]
    pub fn popup_menu(&self, menu: lapis_host::menu::Menu) -> bool {
        self.inner.popup_menu(menu, menu_label)
    }
    #[cfg(feature = "rt")]
    pub fn set_title(&self, title: &str) -> bool {
        self.inner.set_title(title)
    }
    #[cfg(feature = "rt")]
    pub fn title_bar(&self, ask: linux::TitleBar) -> bool {
        self.inner.title_bar(ask)
    }
    #[cfg(feature = "rt")]
    pub fn activate(&self, action: Option<&str>) -> bool {
        self.inner.activate(action)
    }
    #[cfg(feature = "rt")]
    pub fn set_state(&self, state: u8) -> bool {
        self.inner.set_state(state)
    }
    #[cfg(feature = "rt")]
    pub fn resize(&self, w: i32, h: i32) -> bool {
        self.inner.resize(w, h)
    }
    pub(super) fn control(&self) -> &SurfaceControl {
        &self.control
    }
    /// CPU present: a premultiplied RGBA8 frame of `w × h` handed to the kernel through [`Sink`].
    pub(super) fn present_pixels(&self, px: &[u32], w: i32, h: i32) -> bool {
        let mut staging = self.staging.lock();
        let mut sink = Sink { window: &self.inner, staging: &mut staging, locked: (0, 0) };
        present_frame(px, w as u32, h as u32, &mut sink).unwrap_or(false)
    }
    pub fn answer_late(&self) -> Option<std::time::Duration> {
        self.inner.answer_late()
    }
    pub(super) fn release_buffers(&self) {
        #[cfg(lapis_vulkan)]
        self.xcb.lock().take();
    }
}

/// [`FrameSink`] on the kernel window: its present takes premultiplied RGBA8 (and converts to `wl_shm` ARGB8888 / X BGRX itself).
struct Sink<'a> {
    window: &'a linux::Window,
    staging: &'a mut Vec<u32>,
    /// Width and height of the last lock.
    locked: (i32, i32),
}

impl FrameSink for Sink<'_> {
    fn size(&self) -> (u32, u32) {
        self.window.device_size().map_or((0, 0), |(w, h)| (w.max(0) as u32, h.max(0) as u32))
    }
    fn layout(&self) -> PixelLayout {
        PixelLayout::Rgba8
    }
    fn lock(&mut self, width: u32, height: u32) -> lapis_gpu::Result<Option<SinkBuffer<'_>>> {
        let n = width as usize * height as usize;
        // The caller writes all of it: what the last frame of this size left needs no clearing.
        if self.staging.len() != n {
            self.staging.clear();
            self.staging.try_reserve(n).map_err(|_| lapis_gpu::Error::Invalid(format!("staging {width}×{height}")))?;
            self.staging.resize(n, 0);
        }
        self.locked = (width as i32, height as i32);
        Ok(Some(SinkBuffer { bytes: bytemuck::cast_slice_mut(self.staging.as_mut_slice()), stride: width as usize * 4 }))
    }
    fn present(&mut self) -> lapis_gpu::Result<()> {
        let (w, h) = self.locked;
        if self.window.present(self.staging, w, h) {
            Ok(())
        } else {
            Err(lapis_gpu::Error::Device("the window did not take the frame".into()))
        }
    }
}

/// One frame of the Vulkan swapchain: the control word read at the start and the window's current device pixel size (counterpart of `MetalLayer`).
#[cfg(lapis_vulkan)]
pub struct Layer<'a> {
    pub window: &'a Window,
    pub stamp: Stamp,
    pub extent: (u32, u32),
}

#[cfg(lapis_vulkan)]
impl Window {
    /// Start of a frame (before the swapchain presents): on Wayland first request the next `wl_surface.frame` and set viewport / buffer scale;
    /// the swapchain's own commit applies them together (so the clock, stopping on full occlusion and fractional scaling hold on the Vulkan path too).
    pub fn layer(&self) -> Option<Layer<'_>> {
        self.inner.prepare_gpu_frame();
        let (w, h) = self.inner.device_size()?;
        Some(Layer { window: self, stamp: self.control.load(), extent: (w.max(0) as u32, h.max(0) as u32) })
    }

    /// This frame was presented: the Wayland frame callback takes effect with its commit, so wait for the compositor's callback from now on. Skipped frames do not count, or the window would be taken as covered and stop drawing.
    pub fn frame_presented(&self) {
        self.inner.gpu_frame_presented();
    }

    /// Raw window for the swapchain: Wayland `wl_display*` / `wl_surface*`; X11 the window and a separate libxcb connection (disconnected with window close).
    pub fn raw_window(&self) -> Result<lapis_gpu::vulkan::swapchain::RawWindow, String> {
        use lapis_gpu::vulkan::swapchain::RawWindow;
        match self.inner.raw().ok_or("the window is closed")? {
            linux::RawSurface::Wayland { display, surface } => Ok(RawWindow::Wayland { display, surface }),
            linux::RawSurface::X11 { display, window } => {
                let mut xcb = self.xcb.lock();
                let conn = match xcb.as_ref() {
                    Some(c) => c.clone(),
                    None => xcb.insert(std::sync::Arc::new(linux::XcbConnection::connect(&display)?)).clone(),
                };
                Ok(RawWindow::Xcb { connection: conn.raw(), window })
            }
        }
    }
}

/// One row of a native menu, `w × h` device pixels at `scale`. Rasterized on the engine
/// thread before dispatch to the display pump. The title bar of a window that
/// draws its own uses it on the pump's thread.
fn menu_label(text: &str, w: usize, h: usize, scale: f64) -> Vec<u8> {
    let mut mask = vec![0; w * h];
    let mut stamp = |x: i32, y: i32, width: usize, data: &[u8]| {
        for (k, &a) in data.iter().enumerate() {
            let (x, y) = (x + (k % width) as i32, y + (k / width) as i32);
            if (0..w as i32).contains(&x) && (0..h as i32).contains(&y) {
                let p = &mut mask[y as usize * w + x as usize];
                *p = a.max(*p);
            }
        }
    };
    let mut pen = 12. * scale;
    let base = (20. * scale).round() as i32;
    #[cfg(lapis_text)]
    {
        use crate::systext::*;
        let run = shape_units(font("", 400, false, 0), 14., &text.encode_utf16().collect::<Vec<_>>());
        for i in 0..run.glyph.len() {
            if pen >= w as f64 {
                break;
            }
            if run.glyph[i] != u32::MAX {
                if let Some(b) = raster(run.face[i], run.glyph[i], 14., scale, 0, 0) {
                    stamp(pen.round() as i32 + b.left, base - b.top, b.w as usize, &b.px);
                }
            }
            pen += run.adv[i] as f64 * scale;
        }
    }
    #[cfg(not(lapis_text))]
    {
        use crate::atlas::*;
        let mut atlas = Atlas::new();
        for c in text.chars() {
            if pen >= w as f64 {
                break;
            }
            let glyph = glyph_of(c as u32);
            if atlas.rasterize_glyph(0, glyph, 14. * scale, 0.) {
                let e = atlas.entry(0);
                for y in 0..e.h as i32 {
                    let start = ((e.y as i32 + y) * ATLAS + e.x as i32) as usize;
                    stamp(
                        pen.round() as i32 + e.left as i32,
                        base - e.top as i32 + y,
                        e.w as usize,
                        &atlas.pixels[start..start + e.w as usize],
                    );
                }
            }
            pen += advance(glyph, 14. * scale);
        }
    }
    mask
}
