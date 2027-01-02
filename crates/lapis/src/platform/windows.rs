//! Windows window: lapis_host::windows's Win32 kernel connected to the compositor, shaped like linux.rs.
//!
//! - [`Window`] wraps the kernel window with the same method names as `apple_window::Window` / `linux::Window` (lib.rs only selects it under cfg lapis_window), plus the generation control word
//!   of the presentation surface (lapis-gpu [`SurfaceControl`]): `invalidate` only makes T0 stop touching the surface (Vulkan drops the swapchain on the next frame and acks);
//!   the HWND is destroyed in `close`, after the compositor has been joined (the kernel's invalidate destroys it, so only close calls that), so a swapchain never outlives its HWND.
//!   The close button (WM_CLOSE) only asks the session to close and destroys nothing.
//! - CPU present: [`Sink`] is a [`FrameSink`] on the kernel's DIB section ([`windows::Dib`], B G R X in memory): the compositor's frame buffer is written straight into the DIB with `write_pixels`,
//!   then [`windows::Window::blit`] (`BitBlt`) to the client area, without another scratch frame.
//! - Vulkan (cfg lapis_vulkan = features vulkan + text-harfrust): [`Window::raw_window`] gives lapis-gpu's swapchain
//!   `RawWindow::Win32 { hinstance, hwnd }` (`VK_KHR_win32_surface`); [`Layer`] as on Linux.
use super::present::present_frame;
use lapis_gpu::cpu::present::{FrameSink, PixelLayout, SinkBuffer};
#[cfg(lapis_vulkan)]
use lapis_gpu::surface::Stamp;
use lapis_gpu::surface::SurfaceControl;
use lapis_host::windows;

pub struct Window {
    pub(super) inner: windows::Window,
    control: SurfaceControl,
    /// DIB of CPU present (rebuilt only when the frame's device pixel size changes).
    dib: parking_lot::Mutex<Option<windows::Dib>>,
}

impl Window {
    pub fn open_with(w: i32, h: i32, clear: u32, custom_title_bar: bool) -> Result<Self, &'static str> {
        let inner = windows::Window::open_with(w, h, clear, custom_title_bar)?;
        let control = Self::active_control()?;
        Ok(Window { inner, control, dib: Default::default() })
    }
    #[cfg(feature = "rt")]
    pub fn popup_menu(&self, menu: lapis_host::menu::Menu) -> bool {
        self.inner.popup_menu(menu)
    }
    #[cfg(feature = "rt")]
    pub fn activate(&self, action: Option<&str>) -> bool {
        self.inner.activate(action)
    }
    #[cfg(feature = "rt")]
    pub fn set_title(&self, title: &str) -> bool {
        self.inner.set_title(title)
    }
    #[cfg(feature = "rt")]
    pub fn protect_from_capture(&self, on: bool) -> u32 {
        self.inner.protect_from_capture(on)
    }
    #[cfg(feature = "rt")]
    pub fn set_state(&self, state: u8) -> bool {
        self.inner.set_state(state)
    }
    #[cfg(feature = "rt")]
    pub fn resize(&self, w: i32, h: i32) -> bool {
        self.inner.resize(w, h)
    }
    #[cfg(feature = "rt")]
    pub fn title_bar(&self, ask: lapis_host::TitleBar) -> bool {
        self.inner.title_bar(ask)
    }
    pub(super) fn control(&self) -> &SurfaceControl {
        &self.control
    }
    /// CPU present: a premultiplied RGBA8 frame of `w × h` written into the DIB through [`Sink`] and BitBlt'ed.
    pub(super) fn present_pixels(&self, px: &[u32], w: i32, h: i32) -> bool {
        let mut dib = self.dib.lock();
        let mut sink = Sink { window: &self.inner, dib: &mut dib };
        present_frame(px, w as u32, h as u32, &mut sink).unwrap_or(false)
    }
    pub(super) fn release_buffers(&self) {
        self.dib.lock().take();
    }
}

/// [`FrameSink`] on the kernel DIB section: B G R X, stride `4 × width` (GDI ignores alpha).
struct Sink<'a> {
    window: &'a windows::Window,
    dib: &'a mut Option<windows::Dib>,
}

impl FrameSink for Sink<'_> {
    fn size(&self) -> (u32, u32) {
        self.window.device_size().map_or((0, 0), |(w, h)| (w.max(0) as u32, h.max(0) as u32))
    }
    fn layout(&self) -> PixelLayout {
        PixelLayout::Bgrx8
    }
    fn lock(&mut self, width: u32, height: u32) -> lapis_gpu::Result<Option<SinkBuffer<'_>>> {
        let (w, h) = (width as i32, height as i32);
        if self.dib.as_ref().is_none_or(|d| d.size() != (w, h)) {
            // Drop the old one before creating the new one (GDI objects are limited per process).
            *self.dib = None;
            *self.dib = windows::Dib::new(w, h);
        }
        let dib = self.dib.as_mut().ok_or_else(|| lapis_gpu::Error::Invalid(format!("DIB section {width}×{height}")))?;
        let stride = dib.stride();
        Ok(Some(SinkBuffer { bytes: dib.bytes_mut(), stride }))
    }
    fn present(&mut self) -> lapis_gpu::Result<()> {
        match self.dib.as_ref() {
            Some(dib) if self.window.blit(dib) => Ok(()),
            _ => Err(lapis_gpu::Error::Device("the window did not take the frame".into())),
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
    pub fn layer(&self) -> Option<Layer<'_>> {
        let (w, h) = self.inner.device_size()?;
        Some(Layer { window: self, stamp: self.control.load(), extent: (w.max(0) as u32, h.max(0) as u32) })
    }

    /// Raw window for the swapchain: `HINSTANCE` and `HWND` (valid between window open and close).
    pub fn raw_window(&self) -> Result<lapis_gpu::vulkan::swapchain::RawWindow, String> {
        let windows::RawSurface { hinstance, hwnd } = self.inner.raw().ok_or("the window is closed")?;
        Ok(lapis_gpu::vulkan::swapchain::RawWindow::Win32 { hinstance, hwnd })
    }
}
