//! Window and offscreen submission for Metal and Vulkan.
#[cfg(lapis_vulkan)]
use super::vulkan::VulkanDev as Device;
use super::{FrameOutcome, Resources, Uploads, options};
#[cfg(target_vendor = "apple")]
use lapis_gpu::metal::MetalBackend as Device;
use lapis_gpu::{Backend as _, Scene};
/// The window a submission borrows its layer from.
#[cfg(target_vendor = "apple")]
type Window = lapis_host::apple_window::Window;
#[cfg(lapis_vulkan)]
type Window = crate::platform::Window;
#[cfg(target_vendor = "apple")]
const API: &str = "Metal";

#[cfg(target_vendor = "apple")]
#[allow(unsafe_code)]
fn borrow_layer<'a>(lease: &'a lapis_host::apple_window::MetalLayer<'_>) -> lapis_gpu::metal::MetalLayer<'a> {
    // SAFETY: Window::layer holds the encoding lease and retains this layer.
    unsafe { lapis_gpu::metal::MetalLayer::borrow(lease, lease.raw()) }
}
#[cfg(lapis_vulkan)]
const API: &str = "Vulkan";
pub struct GpuBackend {
    mt: Device,
    uploads: Uploads,
    fb: Vec<u32>,
    failed: bool,
    /// Shared window; each submission borrows its layer.
    window: Option<std::sync::Arc<Window>>,
    /// Read this frame back (meaningful only in a window).
    readback: bool,
    /// The window is visible (not fully occluded).
    visible: bool,
    previous_complete: bool,
}

impl GpuBackend {
    /// Err (reason) without a Metal / Vulkan device (or when shaders fail to compile or no swapchain can be made): the caller decides between CPU and error.
    /// None renders offscreen; a window lends its layer for each submission.
    pub fn new(w: i32, h: i32, window: Option<std::sync::Arc<Window>>) -> Result<GpuBackend, String> {
        if w <= 0 || h <= 0 {
            return Err(format!("empty target {w}x{h}"));
        }
        let opts = options(w, h);
        let mut fb = Vec::new();
        lapis_gpu::backend::reserve_frame(&mut fb, w, h).map_err(|e| e.to_string())?;
        #[cfg(target_vendor = "apple")]
        #[allow(unsafe_code)]
        // SAFETY: metal_host returns the static LgmHost table of the Apple presenter.
        let device = unsafe { Device::with_host(&opts, lapis_host::apple_window::metal_host()) };
        #[cfg(lapis_vulkan)]
        let device = Device::new(&opts, window.as_deref());
        match device {
            Ok(mt) => {
                // For tests: LITH_UI_BACKEND_LOG=1 says whether Metal or Vulkan is used.
                if std::env::var_os("LITH_UI_BACKEND_LOG").is_some() {
                    eprintln!("lith: lapis: {API} renderer ({w}x{h})");
                }
                Ok(GpuBackend {
                    mt,

                    uploads: Uploads::default(),
                    fb,
                    failed: false,
                    window,
                    readback: false,
                    visible: true,
                    previous_complete: true,
                })
            }
            Err(e) => Err(format!("{e:?}")),
        }
    }

    // Capacity was reserved before changing the Metal target. Live window
    // resizing without capture never needs to touch those pages.
    fn prepare_readback(&mut self) {
        let (w, h) = self.mt.size();
        self.fb.resize((w * h) as usize, 0);
    }

    /// The Vulkan device was lost or the scene uses something it does not support ([`super::Backend`] then switches to the CPU).
    #[cfg(lapis_vulkan)]
    pub(crate) fn lost(&self) -> bool {
        self.mt.lost()
    }

    #[cfg(lapis_vulkan)]
    pub(super) fn why(&self) -> String {
        self.mt.why().to_string()
    }

    /// The kernel wants the native surface back: drop the swapchain, then tell the waiting main thread.
    #[cfg(lapis_vulkan)]
    pub(super) fn release_surface(&mut self) {
        if let Some((window, epoch)) = self.window.as_ref().and_then(|w| Some((w, w.surface_wanted_back()?))) {
            self.mt.retire();
            window.ack_drained(epoch);
        }
    }

    #[cfg(target_os = "android")]
    pub(super) fn window(&self) -> Option<std::sync::Arc<Window>> {
        self.window.clone()
    }

    fn report(&mut self, what: &str, e: lapis_gpu::Error) {
        // [`super::Backend`] says why it leaves the device.
        #[cfg(lapis_vulkan)]
        if self.mt.lost() {
            return;
        }
        // The surface was resized, covered or taken down while the frame was made: it is dropped, and the next one is drawn.
        #[cfg(target_vendor = "apple")]
        if !self.mt.current() {
            return;
        }
        if !self.failed {
            eprintln!("lith: lapis: {API} {what} failed: {e:?}");
            self.failed = true;
        }
    }

    #[cfg(all(test, lapis_vulkan))]
    pub(super) fn device(&mut self) -> &mut Device {
        &mut self.mt
    }

    pub(super) fn size(&self) -> (i32, i32) {
        let (w, h) = self.mt.size();
        (w as i32, h as i32)
    }

    pub(super) fn uploads(&self) -> &Uploads { &self.uploads }

    pub(super) fn evict_images(&mut self, images: &crate::images::Images) {
        self.uploads.evict(&mut self.mt, images);
    }

    pub(super) fn previous_complete(&self) -> bool {
        self.previous_complete
    }

    pub(super) fn draw(&mut self, scene: &Scene, res: &mut Resources) -> FrameOutcome {
        self.previous_complete = false;
        let window = self.window.clone();
        let layer = if let Some(w) = &window {
            if !self.visible {
                if !self.readback {
                    return FrameOutcome::Dropped;
                }
                None
            } else {
                let Some(layer) = w.layer() else { return FrameOutcome::Dropped };
                Some(layer)
            }
        } else {
            None
        };
        #[cfg(target_vendor = "apple")]
        let layer = layer.as_ref().map(borrow_layer);
        if !self.mt.begin_frame(layer.as_ref()) {
            return FrameOutcome::Dropped;
        }
        if let Err(e) = self
            .mt
            .atlas_pages(res.mono_pages, res.color_pages)
            .and_then(|_| self.uploads.sync(&mut self.mt, scene, res))
        {
            self.report("upload", e);
            return FrameOutcome::Dropped;
        }
        if let Some(layer) = layer {
            match self.mt.render_to(scene, &layer, self.readback) {
                Ok(true) => {
                    // The command buffer owns native resources. No GPU command
                    // references Rust scene, image or atlas storage after encode.
                    self.previous_complete = true;
                    if self.readback {
                        self.prepare_readback();
                        let bytes = bytemuck::cast_slice_mut(&mut self.fb);
                        if let Err(e) = self.mt.read_drawable(bytes) {
                            self.report("read back", e);
                            return FrameOutcome::Dropped;
                        }
                    }
                    self.failed = false;
                    return FrameOutcome::Submitted;
                }
                Ok(false) => return FrameOutcome::Dropped,
                Err(e) => {
                    self.report("render", e);
                    return FrameOutcome::Dropped;
                }
            }
        }
        if let Err(e) = self.mt.render(scene) {
            self.report("render", e);
            return FrameOutcome::Dropped;
        }
        self.previous_complete = true;
        match self.mt.read_back() {
            Ok(bytes) => {
                self.prepare_readback();
                for (o, c) in self.fb.iter_mut().zip(bytes.as_chunks::<4>().0) {
                    *o = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
                }
                self.failed = false;
                FrameOutcome::Submitted
            }
            Err(e) => {
                self.report("read back", e);
                FrameOutcome::Dropped
            }
        }
    }

    pub(super) fn read_back(&mut self) -> &[u32] {
        self.prepare_readback();
        &self.fb
    }

    pub(super) fn resize(&mut self, w: i32, h: i32) -> lapis_gpu::Result<()> {
        if (w, h) == self.size() {
            return Ok(());
        }
        // The previous draw may belong to an expired surface generation.
        let layer = self
            .window
            .as_ref()
            .map(|window| window.layer().ok_or_else(|| lapis_gpu::Error::Device("resize: layer unavailable".into())))
            .transpose()?;
        #[cfg(target_vendor = "apple")]
        let layer = layer.as_ref().map(borrow_layer);
        if !self.mt.begin_frame(layer.as_ref()) {
            return Err(lapis_gpu::Error::Device("resize: surface unavailable".into()));
        }
        lapis_gpu::backend::reserve_frame(&mut self.fb, w, h)?;
        self.mt.resize(w as u32, h as u32)?;
        self.fb.clear();
        Ok(())
    }

    pub(super) fn set_readback(&mut self, on: bool) {
        self.readback = on;
    }

    pub(super) fn set_visible(&mut self, on: bool) {
        self.visible = on;
    }

    pub(super) fn can_draw(&self) -> bool {
        self.visible || self.readback || self.window.is_none()
    }

    pub(super) fn presents(&self) -> bool {
        self.window.is_some()
    }

    pub(super) fn wait_us(&self) -> f64 {
        if self.window.is_some() { self.mt.wait_us() } else { 0.0 }
    }
}
