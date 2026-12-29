//! Vulkan swapchain, shared by Android, Linux and Windows.
//!
//! - The platform kernels (`lapis-host`) create native windows; this takes only the raw handle [`RawWindow`] and creates a `VkSurfaceKHR` with the matching
//!   `VK_KHR_{wayland,xcb,win32,android}_surface`; `Headless` (`VK_EXT_headless_surface`) is for tests and windowless CI.
//! - The lifecycle is decided by [`crate::swapchain::Lifecycle`] (platform independent, unit testable) and admission by the control word of [`crate::surface::SurfaceControl`]:
//!   when the surface is invalidated the swapchain and `VkSurfaceKHR` are released here, and the caller then does `ack_drained`.
//! - Format: `R8G8B8A8_UNORM` (same as the main target, plain `vkCmdCopyImage`) or `B8G8R8A8_UNORM` (`vkCmdBlitImage` swaps the order), color space
//!   `SRGB_NONLINEAR`: the shaders blend premultiplied on UNORM, the same numbers as the CPU reference, so no `_SRGB` format (the hardware would gamma-encode again).
//!   A surface with only `_SRGB` formats returns [`Error::Unavailable`] and the kernel uses CPU presentation (`crate::cpu::present`).
//! - `FIFO` (guaranteed by the spec, naturally paced by vsync); for `preTransform` see [`crate::swapchain::choose_rotation`] (180 degrees is a flipping blit).
//! - One frame: acquire (semaphore A) → draw the scene into the main target as usual (wait for fence) → commands copy / blit the main target into the swapchain image, waiting A and signaling semaphore B[image]
//!   → present waits B[image] → wait for fence. The frame on screen is the `read_back` frame.
use super::{barrier, color_range, dev_err, HostBuf, VulkanBackend, COLOR_FORMAT};
use crate::backend::{checked_byte_len, Backend, Error, Result};
use crate::prim::Rgba;
use crate::scene::Scene;
use crate::surface::Stamp;
use crate::swapchain::{choose_extent, choose_image_count, choose_rotation, AfterAcquire, Lifecycle, Plan, Rotation, SkipReason, Status};
use ash::vk;
use std::ffi::{c_void, CStr};

/// Kinds of window system: decides which instance extensions to enable when the backend is created.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum WindowKind {
    Wayland,
    Xcb,
    Win32,
    Android,
    Headless,
}

impl WindowKind {
    fn extension(self) -> &'static CStr {
        match self {
            WindowKind::Wayland => ash::khr::wayland_surface::NAME,
            WindowKind::Xcb => ash::khr::xcb_surface::NAME,
            WindowKind::Win32 => ash::khr::win32_surface::NAME,
            WindowKind::Android => ash::khr::android_surface::NAME,
            WindowKind::Headless => ash::ext::headless_surface::NAME,
        }
    }
}

/// Raw window handles from the platform kernel. They must stay valid from `set_window` until invalidation (`Invalidating`): the kernel
/// destroys the native window only after `SurfaceControl::wait_drained` (Android `ANativeWindow_release`, Wayland `wl_surface_destroy`, `DestroyWindow`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawWindow {
    Wayland { display: *mut c_void, surface: *mut c_void },
    Xcb { connection: *mut c_void, window: u32 },
    Win32 { hinstance: isize, hwnd: isize },
    Android { window: *mut c_void },
    Headless,
}

impl RawWindow {
    pub fn kind(&self) -> WindowKind {
        match self {
            RawWindow::Wayland { .. } => WindowKind::Wayland,
            RawWindow::Xcb { .. } => WindowKind::Xcb,
            RawWindow::Win32 { .. } => WindowKind::Win32,
            RawWindow::Android { .. } => WindowKind::Android,
            RawWindow::Headless => WindowKind::Headless,
        }
    }
}

/// Result of presenting one frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Present submitted; `generation` is the swapchain generation (incremented on every create or recreate)
    Presented { generation: u64, image: u32 },
    /// The frame was not presented. On `Retired` the swapchain and `VkSurfaceKHR` are released and the caller does `ack_drained`; on `DeviceLost` switch to CPU presentation
    Skipped(SkipReason),
}

/// The swapchain and its sync objects (belonging to the `VkSurfaceKHR` of one epoch).
pub(super) struct Presenter {
    window: RawWindow,
    life: Lifecycle,
    surface_fn: ash::khr::surface::Instance,
    swapchain_fn: ash::khr::swapchain::Device,
    surface: vk::SurfaceKHR,
    swapchain: vk::SwapchainKHR,
    images: Vec<vk::Image>,
    format: vk::Format,
    extent: (u32, u32),
    rotation: Rotation,
    can_capture: bool,
    prefer_bgra: bool,
    acquired: vk::Semaphore,
    /// One per image (present waits on it; when the same image is acquired again the previous wait is done)
    rendered: Vec<vk::Semaphore>,
    capture: Option<HostBuf>,
    capture_next: bool,
    captured: Option<Vec<u8>>,
}

pub(super) fn instance_extensions(entry: &ash::Entry, kinds: &[WindowKind]) -> (Vec<&'static CStr>, Vec<WindowKind>) {
    if kinds.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let avail = unsafe { entry.enumerate_instance_extension_properties(None) }.unwrap_or_default();
    let has = |n: &CStr| avail.iter().any(|e| e.extension_name_as_c_str().map(|c| c == n).unwrap_or(false));
    if !has(ash::khr::surface::NAME) {
        return (Vec::new(), Vec::new());
    }
    let mut kinds_on: Vec<WindowKind> = kinds.iter().copied().filter(|k| has(k.extension())).collect();
    kinds_on.dedup();
    if kinds_on.is_empty() {
        return (Vec::new(), Vec::new());
    }
    let mut exts = vec![ash::khr::surface::NAME];
    exts.extend(kinds_on.iter().map(|k| k.extension()));
    (exts, kinds_on)
}

pub(super) fn device_has_swapchain(instance: &ash::Instance, pdev: vk::PhysicalDevice) -> bool {
    let avail = unsafe { instance.enumerate_device_extension_properties(pdev) }.unwrap_or_default();
    avail.iter().any(|e| e.extension_name_as_c_str().map(|c| c == ash::khr::swapchain::NAME).unwrap_or(false))
}

/// Swapchain creation failed: a VkResult (classified by [`status`]; surface lost / device lost / out of date are the lifecycle's business) or another error.
enum BuildErr {
    Vk(vk::Result, &'static str),
    Other(Error),
}

impl From<Error> for BuildErr {
    fn from(e: Error) -> Self {
        BuildErr::Other(e)
    }
}

fn vkb(what: &'static str) -> impl Fn(vk::Result) -> BuildErr {
    move |r| BuildErr::Vk(r, what)
}

fn status(e: vk::Result) -> Result<Status> {
    Ok(match e {
        vk::Result::SUBOPTIMAL_KHR => Status::Suboptimal,
        vk::Result::ERROR_OUT_OF_DATE_KHR => Status::OutOfDate,
        vk::Result::TIMEOUT | vk::Result::NOT_READY => Status::NotReady,
        vk::Result::ERROR_SURFACE_LOST_KHR => Status::SurfaceLost,
        vk::Result::ERROR_DEVICE_LOST => Status::DeviceLost,
        other => return Err(Error::Device(format!("swapchain: {other}"))),
    })
}

/// Chooses the swapchain format: the main target's format first (direct copy), then BGRA (blit swaps the order); reversed with `prefer_bgra` (platforms whose compositor is natively BGRA,
/// and it lets tests take the blit path). A single `UNDEFINED` entry = any.
pub fn choose_format(formats: &[vk::SurfaceFormatKHR], prefer_bgra: bool) -> Option<vk::SurfaceFormatKHR> {
    let srgb = vk::ColorSpaceKHR::SRGB_NONLINEAR;
    let order = if prefer_bgra { [vk::Format::B8G8R8A8_UNORM, COLOR_FORMAT] } else { [COLOR_FORMAT, vk::Format::B8G8R8A8_UNORM] };
    if formats.len() == 1 && formats[0].format == vk::Format::UNDEFINED {
        return Some(vk::SurfaceFormatKHR { format: order[0], color_space: srgb });
    }
    order
        .into_iter()
        .find_map(|want| formats.iter().copied().find(|f| f.format == want && f.color_space == srgb))
}

/// Prefer an opaque window; when only transparent is possible use premultiplied (matches the main target), else INHERIT / any.
pub fn choose_composite_alpha(supported: vk::CompositeAlphaFlagsKHR) -> vk::CompositeAlphaFlagsKHR {
    for c in [vk::CompositeAlphaFlagsKHR::OPAQUE, vk::CompositeAlphaFlagsKHR::PRE_MULTIPLIED, vk::CompositeAlphaFlagsKHR::INHERIT] {
        if supported.contains(c) {
            return c;
        }
    }
    vk::CompositeAlphaFlagsKHR::from_raw(supported.as_raw() & supported.as_raw().wrapping_neg())
}

fn rotation_of(t: vk::SurfaceTransformFlagsKHR) -> Rotation {
    if t.contains(vk::SurfaceTransformFlagsKHR::ROTATE_90) {
        Rotation::Rotate90
    } else if t.contains(vk::SurfaceTransformFlagsKHR::ROTATE_180) {
        Rotation::Rotate180
    } else if t.contains(vk::SurfaceTransformFlagsKHR::ROTATE_270) {
        Rotation::Rotate270
    } else {
        Rotation::Identity
    }
}

fn transform_of(r: Rotation) -> vk::SurfaceTransformFlagsKHR {
    match r {
        Rotation::Identity => vk::SurfaceTransformFlagsKHR::IDENTITY,
        Rotation::Rotate90 => vk::SurfaceTransformFlagsKHR::ROTATE_90,
        Rotation::Rotate180 => vk::SurfaceTransformFlagsKHR::ROTATE_180,
        Rotation::Rotate270 => vk::SurfaceTransformFlagsKHR::ROTATE_270,
    }
}

impl VulkanBackend {
    /// Native window of the swapchain (call after the kernel attaches a new surface; the new epoch from `SurfaceControl::attach` replaces the old swapchain and `VkSurfaceKHR` next frame).
    /// `None` releases the current one. Returns [`Error::Unavailable`] when the window kind was not enabled at backend creation or the device lacks VK_KHR_swapchain.
    pub fn set_window(&mut self, window: Option<RawWindow>) -> Result<()> {
        let Some(window) = window else {
            unsafe { self.drop_presenter() };
            return Ok(());
        };
        if !self.swapchain_ext || !self.window_kinds.contains(&window.kind()) {
            return Err(Error::Unavailable(format!("{:?} surfaces are not enabled on this device (enabled: {:?})", window.kind(), self.window_kinds)));
        }
        match &mut self.presenter {
            // Same backend, new window: the old swapchain and surface are released in the next frame's Create (the surface belongs to the old epoch)
            Some(p) => p.window = window,
            None => {
                self.presenter = Some(Presenter {
                    window,
                    life: Lifecycle::new(),
                    surface_fn: ash::khr::surface::Instance::new(&self.entry, &self.instance),
                    swapchain_fn: ash::khr::swapchain::Device::new(&self.instance, &self.device),
                    surface: vk::SurfaceKHR::null(),
                    swapchain: vk::SwapchainKHR::null(),
                    images: Vec::new(),
                    format: vk::Format::UNDEFINED,
                    extent: (0, 0),
                    rotation: Rotation::Identity,
                    can_capture: false,
                    prefer_bgra: false,
                    acquired: vk::Semaphore::null(),
                    rendered: Vec::new(),
                    capture: None,
                    capture_next: false,
                    captured: None,
                })
            }
        }
        Ok(())
    }

    /// Prefer BGRA for the swapchain (see [`choose_format`]); takes effect at the next create or recreate.
    pub fn prefer_bgra(&mut self, on: bool) {
        if let Some(p) = &mut self.presenter {
            p.prefer_bgra = on;
            p.life.mark_stale();
        }
    }

    /// Swapchain generation, image size, format and rotation (for tests and logs).
    pub fn swapchain_info(&self) -> Option<(u64, (u32, u32), vk::Format, Rotation)> {
        self.presenter.as_ref().filter(|p| p.swapchain != vk::SwapchainKHR::null()).map(|p| (p.life.generation(), p.extent, p.format, p.rotation))
    }

    /// Reads the swapchain image back at the next presentation (after the blit, before present); get it with [`take_captured`](Self::take_captured). For golden frame tests.
    /// Not read when the surface does not support TRANSFER_SRC.
    pub fn capture_next_present(&mut self) {
        if let Some(p) = &mut self.presenter {
            p.capture_next = true;
        }
    }

    /// The read-back swapchain image (bytes in swapchain format, row by row, tightly packed)
    pub fn take_captured(&mut self) -> Option<Vec<u8>> {
        self.presenter.as_mut().and_then(|p| p.captured.take())
    }

    /// Draws and presents one frame. `stamp` is the control word read at the start of the frame, `window` the window's current device pixel size. The scene draws into the main target (size set by the compositor thread);
    /// when it differs from the swapchain size (transition frames of a resize), the overlap is copied and the rest filled with the background, without stretching.
    pub fn present_frame(&mut self, stamp: Stamp, window: (u32, u32), scene: &Scene) -> Result<Outcome> {
        let Some(mut p) = self.presenter.take() else {
            return Err(Error::Invalid("present_frame without set_window".into()));
        };
        let r = unsafe { self.present_with(&mut p, stamp, window, scene) };
        self.presenter = Some(p);
        r
    }

    /// Draws nothing, only releases the swapchain and `VkSurfaceKHR` (the `Retired` path of a frame): the main thread is waiting to destroy the native window and usually there is no frame to draw
    pub fn retire(&mut self) {
        if let Some(mut p) = self.presenter.take() {
            // SAFETY: the presenter is out of `self`, and `release` waits for the device before it destroys anything.
            unsafe { self.release(&mut p, true) };
            p.life.retired();
            self.presenter = Some(p);
        }
    }

    unsafe fn present_with(&mut self, p: &mut Presenter, stamp: Stamp, window: (u32, u32), scene: &Scene) -> Result<Outcome> {
        match p.life.begin_frame(stamp, window) {
            Plan::Skip(why) => return Ok(Outcome::Skipped(why)),
            Plan::Retire => {
                self.release(p, true);
                p.life.retired();
                return Ok(Outcome::Skipped(SkipReason::Retired));
            }
            Plan::Create { epoch, extent } => {
                self.release(p, true);
                if let Err(e) = self.build(p, extent) {
                    return self.build_failed(p, e);
                }
                p.life.created(epoch, extent);
            }
            Plan::Recreate { extent } => {
                if let Err(e) = self.build(p, extent) {
                    return self.build_failed(p, e);
                }
                p.life.created(p.life.epoch(), extent);
            }
            Plan::Acquire => {}
        }
        let acquired = p.swapchain_fn.acquire_next_image(p.swapchain, u64::MAX, p.acquired, vk::Fence::null());
        let (index, st) = match acquired {
            Ok((i, false)) => (i, Status::Ok),
            Ok((i, true)) => (i, Status::Suboptimal),
            Err(e) => (0, status(e)?),
        };
        if p.life.on_acquire(st) == AfterAcquire::Drop {
            return Ok(Outcome::Skipped(if p.life.device_lost() { SkipReason::DeviceLost } else { SkipReason::NoBuffer }));
        }
        // An image was acquired and semaphore A signaled: any later failure must recreate (A cannot be reused), and Recreate brings new sync objects
        let r = self.render_and_blit(p, index, scene);
        match r {
            Ok(st) => {
                p.life.on_present(st);
                Ok(match st {
                    Status::Ok | Status::Suboptimal => Outcome::Presented { generation: p.life.generation(), image: index },
                    Status::DeviceLost => Outcome::Skipped(SkipReason::DeviceLost),
                    Status::SurfaceLost => Outcome::Skipped(SkipReason::SurfaceLost),
                    Status::OutOfDate | Status::NotReady => Outcome::Skipped(SkipReason::NoBuffer),
                })
            }
            Err(e) => {
                p.life.on_present(Status::OutOfDate);
                Err(e)
            }
        }
    }

    unsafe fn render_and_blit(&mut self, p: &mut Presenter, index: u32, scene: &Scene) -> Result<Status> {
        if (scene.width, scene.height) != (self.width, self.height) {
            self.resize(scene.width, scene.height)?;
        }
        self.render(scene)?;
        self.blit_and_present(p, index, scene.clear)
    }

    unsafe fn build_failed(&mut self, p: &mut Presenter, e: BuildErr) -> Result<Outcome> {
        let sync_destroyed = |p: &mut Presenter| {
            if p.swapchain == vk::SwapchainKHR::null() {
                if p.surface == vk::SurfaceKHR::null() {
                    p.life.retired();
                } else {
                    p.life.create_failed(Status::OutOfDate);
                }
            }
        };
        let st = match e {
            BuildErr::Other(e) => {
                sync_destroyed(p);
                return Err(e);
            }
            BuildErr::Vk(r, what) => match status(r) {
                Ok(st @ (Status::SurfaceLost | Status::DeviceLost | Status::OutOfDate)) => st,
                _ => {
                    sync_destroyed(p);
                    return Err(Error::Device(format!("{what}: {r}")));
                }
            },
        };
        if matches!(st, Status::SurfaceLost | Status::DeviceLost) {
            self.release(p, false);
        }
        p.life.create_failed(st);
        Ok(Outcome::Skipped(match st {
            Status::SurfaceLost => SkipReason::SurfaceLost,
            Status::DeviceLost => SkipReason::DeviceLost,
            _ => SkipReason::NoBuffer,
        }))
    }

    /// Whether this device can present to the window of [`set_window`](Self::set_window), asked before the first frame: an X server
    /// without DRI3 gives a surface that the queue cannot present to. [`Error::Unavailable`] says why not.
    pub fn check_window(&mut self) -> Result<()> {
        let Some(p) = &self.presenter else { return Err(Error::Invalid("check_window without set_window".into())) };
        // SAFETY: the window is alive between `set_window` and its invalidation, and the surface made here is destroyed here.
        unsafe {
            let surface = self.create_surface(&p.window).map_err(|r| Error::Unavailable(format!("vkCreate*SurfaceKHR: {r}")))?;
            let usable = self.usable(&p.surface_fn, surface, false);
            p.surface_fn.destroy_surface(surface, None);
            match usable {
                Ok(_) => Ok(()),
                Err(BuildErr::Other(e)) => Err(e),
                Err(BuildErr::Vk(r, what)) => Err(Error::Unavailable(format!("{what}: {r}"))),
            }
        }
    }

    unsafe fn usable(&self, sf: &ash::khr::surface::Instance, surface: vk::SurfaceKHR, prefer_bgra: bool) -> std::result::Result<(vk::SurfaceCapabilitiesKHR, vk::SurfaceFormatKHR, Rotation), BuildErr> {
        if !sf.get_physical_device_surface_support(self.pdev, self.qfi, surface).map_err(vkb("surface support"))? {
            return Err(Error::Unavailable("the graphics queue cannot present to this surface".into()).into());
        }
        let caps = sf.get_physical_device_surface_capabilities(self.pdev, surface).map_err(vkb("surface caps"))?;
        let supported: Vec<Rotation> = [Rotation::Identity, Rotation::Rotate90, Rotation::Rotate180, Rotation::Rotate270]
            .into_iter()
            .filter(|r| caps.supported_transforms.contains(transform_of(*r)))
            .collect();
        let rotation = choose_rotation(rotation_of(caps.current_transform), &supported).ok_or_else(|| {
            Error::Unavailable(format!("no Identity or Rotate180 preTransform in 0x{:x}", caps.supported_transforms.as_raw()))
        })?;
        let formats = sf.get_physical_device_surface_formats(self.pdev, surface).map_err(vkb("surface formats"))?;
        let format = choose_format(&formats, prefer_bgra).ok_or_else(|| Error::Unavailable(format!("no UNORM RGBA / BGRA surface format: {:?}", formats.iter().map(|f| (f.format.as_raw(), f.color_space.as_raw())).collect::<Vec<_>>())))?;
        if !caps.supported_usage_flags.contains(vk::ImageUsageFlags::TRANSFER_DST) {
            return Err(Error::Unavailable("swapchain images cannot be a transfer destination".into()).into());
        }
        if format.format != COLOR_FORMAT {
            let fp = self.instance.get_physical_device_format_properties(self.pdev, format.format);
            if !fp.optimal_tiling_features.contains(vk::FormatFeatureFlags::BLIT_DST) {
                return Err(Error::Unavailable(format!("format {} cannot be a blit destination", format.format.as_raw())).into());
            }
        }
        Ok((caps, format, rotation))
    }

    /// Creates the `VkSurfaceKHR` (if absent) and the swapchain (an old one is passed as `oldSwapchain` and then released).
    unsafe fn build(&mut self, p: &mut Presenter, window: (u32, u32)) -> std::result::Result<(), BuildErr> {
        let created_surface = p.surface == vk::SurfaceKHR::null();
        if created_surface {
            p.surface = self.create_surface(&p.window).map_err(vkb("vkCreate*SurfaceKHR"))?;
        }
        let drop_fresh_surface = |p: &mut Presenter| {
            if created_surface && p.surface != vk::SurfaceKHR::null() {
                p.surface_fn.destroy_surface(p.surface, None);
                p.surface = vk::SurfaceKHR::null();
            }
        };
        let (caps, format, rotation) = match self.usable(&p.surface_fn, p.surface, p.prefer_bgra) {
            Ok(v) => v,
            Err(e) => {
                drop_fresh_surface(p);
                return Err(e);
            }
        };
        let ce = caps.current_extent;
        let extent = choose_extent(
            (ce.width, ce.height),
            (caps.min_image_extent.width, caps.min_image_extent.height),
            (caps.max_image_extent.width, caps.max_image_extent.height),
            rotation.image_extent(window),
        );
        if extent.0 == 0 || extent.1 == 0 {
            drop_fresh_surface(p);
            return Err(BuildErr::Vk(vk::Result::ERROR_OUT_OF_DATE_KHR, "zero surface extent"));
        }
        let can_capture = caps.supported_usage_flags.contains(vk::ImageUsageFlags::TRANSFER_SRC);
        let usage = vk::ImageUsageFlags::TRANSFER_DST | if can_capture { vk::ImageUsageFlags::TRANSFER_SRC } else { vk::ImageUsageFlags::empty() };
        let old = p.swapchain;
        let info = vk::SwapchainCreateInfoKHR::default()
            .surface(p.surface)
            .min_image_count(choose_image_count(caps.min_image_count, caps.max_image_count))
            .image_format(format.format)
            .image_color_space(format.color_space)
            .image_extent(vk::Extent2D { width: extent.0, height: extent.1 })
            .image_array_layers(1)
            .image_usage(usage)
            .image_sharing_mode(vk::SharingMode::EXCLUSIVE)
            .pre_transform(transform_of(rotation))
            .composite_alpha(choose_composite_alpha(caps.supported_composite_alpha))
            .present_mode(vk::PresentModeKHR::FIFO)
            .clipped(true)
            .old_swapchain(old);
        let sc = match p.swapchain_fn.create_swapchain(&info, None) {
            Ok(sc) => sc,
            Err(e) => {
                // The old one is retired also when this fails: it may not be handed over a second time.
                self.release(p, created_surface);
                return Err(vkb("vkCreateSwapchainKHR")(e));
            }
        };
        // Old swapchain: its last frame's fence was waited on; the presentation engine side is handed over by oldSwapchain; idle the queue before releasing
        if let Err(e) = self.device.device_wait_idle().map_err(vkb("idle")) {
            p.swapchain_fn.destroy_swapchain(sc, None);
            self.release(p, created_surface);
            return Err(e);
        }
        self.release(p, false);
        let images = match p.swapchain_fn.get_swapchain_images(sc).map_err(vkb("swapchain images")) {
            Ok(imgs) => imgs,
            Err(e) => {
                p.swapchain_fn.destroy_swapchain(sc, None);
                drop_fresh_surface(p);
                return Err(e);
            }
        };
        let sem = || self.device.create_semaphore(&vk::SemaphoreCreateInfo::default(), None).map_err(vkb("semaphore"));
        let acquired = match sem() {
            Ok(s) => s,
            Err(e) => {
                p.swapchain_fn.destroy_swapchain(sc, None);
                drop_fresh_surface(p);
                return Err(e);
            }
        };
        let mut rendered = Vec::with_capacity(images.len());
        for _ in 0..images.len() {
            match sem() {
                Ok(s) => rendered.push(s),
                Err(e) => {
                    for s in rendered {
                        self.device.destroy_semaphore(s, None);
                    }
                    self.device.destroy_semaphore(acquired, None);
                    p.swapchain_fn.destroy_swapchain(sc, None);
                    drop_fresh_surface(p);
                    return Err(e);
                }
            }
        }
        p.swapchain = sc;
        p.images = images;
        p.format = format.format;
        p.extent = extent;
        p.rotation = rotation;
        p.can_capture = can_capture;
        p.acquired = acquired;
        p.rendered = rendered;
        Ok(())
    }

    unsafe fn create_surface(&self, w: &RawWindow) -> ash::prelude::VkResult<vk::SurfaceKHR> {
        let (e, i) = (&self.entry, &self.instance);
        match *w {
            RawWindow::Wayland { display, surface } => ash::khr::wayland_surface::Instance::new(e, i)
                .create_wayland_surface(&vk::WaylandSurfaceCreateInfoKHR::default().display(display).surface(surface), None),
            RawWindow::Xcb { connection, window } => ash::khr::xcb_surface::Instance::new(e, i)
                .create_xcb_surface(&vk::XcbSurfaceCreateInfoKHR::default().connection(connection).window(window), None),
            RawWindow::Win32 { hinstance, hwnd } => ash::khr::win32_surface::Instance::new(e, i)
                .create_win32_surface(&vk::Win32SurfaceCreateInfoKHR::default().hinstance(hinstance).hwnd(hwnd), None),
            RawWindow::Android { window } => ash::khr::android_surface::Instance::new(e, i)
                .create_android_surface(&vk::AndroidSurfaceCreateInfoKHR::default().window(window), None),
            RawWindow::Headless => ash::ext::headless_surface::Instance::new(e, i).create_headless_surface(&vk::HeadlessSurfaceCreateInfoEXT::default(), None),
        }
    }

    /// Releases the swapchain and its sync objects; with `surface`, the `VkSurfaceKHR` too.
    unsafe fn release(&mut self, p: &mut Presenter, surface: bool) {
        if p.acquired == vk::Semaphore::null() && p.swapchain == vk::SwapchainKHR::null() && p.surface == vk::SurfaceKHR::null() {
            return;
        }
        let _ = self.device.device_wait_idle();
        if p.acquired != vk::Semaphore::null() {
            self.device.destroy_semaphore(p.acquired, None);
            p.acquired = vk::Semaphore::null();
        }
        for s in p.rendered.drain(..) {
            self.device.destroy_semaphore(s, None);
        }
        if p.swapchain != vk::SwapchainKHR::null() {
            p.swapchain_fn.destroy_swapchain(p.swapchain, None);
            p.swapchain = vk::SwapchainKHR::null();
            p.images.clear();
        }
        if surface && p.surface != vk::SurfaceKHR::null() {
            p.surface_fn.destroy_surface(p.surface, None);
            p.surface = vk::SurfaceKHR::null();
        }
    }

    pub(super) unsafe fn drop_presenter(&mut self) {
        if let Some(mut p) = self.presenter.take() {
            self.release(&mut p, true);
            if let Some(b) = p.capture.take() {
                self.free_buffer(b);
            }
        }
    }

    /// Main target (in TRANSFER_SRC_OPTIMAL after the render pass) → swapchain image, present.
    unsafe fn blit_and_present(&mut self, p: &mut Presenter, index: u32, clear: Rgba) -> Result<Status> {
        let img = p.images[index as usize];
        let (sw, sh) = p.extent;
        let (mw, mh) = (self.width, self.height);
        let capture = p.capture_next && p.can_capture;
        let n = checked_byte_len(sw, sh, 4)
            .ok_or_else(|| Error::Invalid(format!("swapchain size {sw}×{sh}")))? as u64;
        if capture && p.capture.as_ref().map(|b| b.size < n).unwrap_or(true) {
            if let Some(b) = p.capture.take() {
                self.free_buffer(b);
            }
            p.capture = Some(self.host_buffer(n, vk::BufferUsageFlags::TRANSFER_DST)?);
        }
        let cap_buf = p.capture.as_ref().map(|b| b.buf).unwrap_or(vk::Buffer::null());
        let (src, copy) = (self.main.tex.image, p.format == COLOR_FORMAT && p.rotation == Rotation::Identity);
        let d = &self.device;
        let cmd = self.cmd;
        d.reset_command_buffer(cmd, vk::CommandBufferResetFlags::empty()).map_err(dev_err("reset"))?;
        d.begin_command_buffer(cmd, &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT)).map_err(dev_err("begin"))?;
        barrier(d, cmd, img, 1, vk::ImageLayout::UNDEFINED, vk::ImageLayout::TRANSFER_DST_OPTIMAL);
        let (w, h) = (sw.min(mw), sh.min(mh));
        if (w, h) != (sw, sh) {
            d.cmd_clear_color_image(cmd, img, vk::ImageLayout::TRANSFER_DST_OPTIMAL, &vk::ClearColorValue { float32: [clear.r, clear.g, clear.b, clear.a] }, &[color_range(1)]);
            barrier(d, cmd, img, 1, vk::ImageLayout::TRANSFER_DST_OPTIMAL, vk::ImageLayout::TRANSFER_DST_OPTIMAL);
        }
        let layers = vk::ImageSubresourceLayers { aspect_mask: vk::ImageAspectFlags::COLOR, mip_level: 0, base_array_layer: 0, layer_count: 1 };
        if copy {
            let region = vk::ImageCopy {
                src_subresource: layers,
                src_offset: vk::Offset3D::default(),
                dst_subresource: layers,
                dst_offset: vk::Offset3D::default(),
                extent: vk::Extent3D { width: w, height: h, depth: 1 },
            };
            d.cmd_copy_image(cmd, src, vk::ImageLayout::TRANSFER_SRC_OPTIMAL, img, vk::ImageLayout::TRANSFER_DST_OPTIMAL, &[region]);
        } else {
            let (w, h) = (w as i32, h as i32);
            // 180 degrees: swap the two corners of the destination (flip both axes)
            let dst = if p.rotation == Rotation::Rotate180 {
                [vk::Offset3D { x: sw as i32, y: sh as i32, z: 0 }, vk::Offset3D { x: sw as i32 - w, y: sh as i32 - h, z: 1 }]
            } else {
                [vk::Offset3D { x: 0, y: 0, z: 0 }, vk::Offset3D { x: w, y: h, z: 1 }]
            };
            let region = vk::ImageBlit { src_subresource: layers, src_offsets: [vk::Offset3D::default(), vk::Offset3D { x: w, y: h, z: 1 }], dst_subresource: layers, dst_offsets: dst };
            d.cmd_blit_image(cmd, src, vk::ImageLayout::TRANSFER_SRC_OPTIMAL, img, vk::ImageLayout::TRANSFER_DST_OPTIMAL, &[region], vk::Filter::NEAREST);
        }
        if capture {
            barrier(d, cmd, img, 1, vk::ImageLayout::TRANSFER_DST_OPTIMAL, vk::ImageLayout::TRANSFER_SRC_OPTIMAL);
            let region = vk::BufferImageCopy {
                buffer_offset: 0,
                buffer_row_length: 0,
                buffer_image_height: 0,
                image_subresource: layers,
                image_offset: vk::Offset3D::default(),
                image_extent: vk::Extent3D { width: sw, height: sh, depth: 1 },
            };
            d.cmd_copy_image_to_buffer(cmd, img, vk::ImageLayout::TRANSFER_SRC_OPTIMAL, cap_buf, &[region]);
            barrier(d, cmd, img, 1, vk::ImageLayout::TRANSFER_SRC_OPTIMAL, vk::ImageLayout::PRESENT_SRC_KHR);
        } else {
            barrier(d, cmd, img, 1, vk::ImageLayout::TRANSFER_DST_OPTIMAL, vk::ImageLayout::PRESENT_SRC_KHR);
        }
        d.end_command_buffer(cmd).map_err(dev_err("end"))?;
        let (waits, stages, cmds, signals) = ([p.acquired], [vk::PipelineStageFlags::TRANSFER], [cmd], [p.rendered[index as usize]]);
        let submit = vk::SubmitInfo::default().wait_semaphores(&waits).wait_dst_stage_mask(&stages).command_buffers(&cmds).signal_semaphores(&signals);
        d.queue_submit(self.queue, &[submit], self.fence).map_err(dev_err("vkQueueSubmit"))?;
        d.wait_for_fences(&[self.fence], true, u64::MAX).map_err(dev_err("vkWaitForFences"))?;
        d.reset_fences(&[self.fence]).map_err(dev_err("reset fence"))?;
        if capture {
            let b = p.capture.as_ref().unwrap();
            p.captured = Some(std::slice::from_raw_parts(b.ptr, n as usize).to_vec());
            p.capture_next = false;
        }
        let (scs, idx) = ([p.swapchain], [index]);
        let present = vk::PresentInfoKHR::default().wait_semaphores(&signals).swapchains(&scs).image_indices(&idx);
        Ok(match p.swapchain_fn.queue_present(self.queue, &present) {
            Ok(false) => Status::Ok,
            Ok(true) => Status::Suboptimal,
            Err(e) => status(e)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_and_alpha_choice() {
        let f = |format, color_space| vk::SurfaceFormatKHR { format, color_space };
        let srgb = vk::ColorSpaceKHR::SRGB_NONLINEAR;
        assert!(choose_format(&[f(vk::Format::UNDEFINED, srgb)], false).unwrap().format == COLOR_FORMAT);
        assert!(choose_format(&[f(vk::Format::B8G8R8A8_SRGB, srgb), f(vk::Format::B8G8R8A8_UNORM, srgb)], false).unwrap().format == vk::Format::B8G8R8A8_UNORM);
        assert!(choose_format(&[f(vk::Format::B8G8R8A8_UNORM, srgb), f(COLOR_FORMAT, srgb)], false).unwrap().format == COLOR_FORMAT);
        assert!(choose_format(&[f(vk::Format::B8G8R8A8_UNORM, srgb), f(COLOR_FORMAT, srgb)], true).unwrap().format == vk::Format::B8G8R8A8_UNORM);
        assert!(choose_format(&[f(COLOR_FORMAT, srgb)], true).unwrap().format == COLOR_FORMAT);
        assert!(choose_format(&[f(vk::Format::B8G8R8A8_SRGB, srgb), f(vk::Format::B8G8R8A8_UNORM, vk::ColorSpaceKHR::DISPLAY_P3_NONLINEAR_EXT)], false).is_none());
        use vk::CompositeAlphaFlagsKHR as A;
        assert!(choose_composite_alpha(A::OPAQUE | A::PRE_MULTIPLIED) == A::OPAQUE);
        assert!(choose_composite_alpha(A::PRE_MULTIPLIED | A::INHERIT) == A::PRE_MULTIPLIED);
        assert!(choose_composite_alpha(A::POST_MULTIPLIED) == A::POST_MULTIPLIED);
        assert!(rotation_of(vk::SurfaceTransformFlagsKHR::ROTATE_270) == Rotation::Rotate270);
        assert!(transform_of(rotation_of(vk::SurfaceTransformFlagsKHR::IDENTITY)) == vk::SurfaceTransformFlagsKHR::IDENTITY);
        assert_eq!(status(vk::Result::ERROR_OUT_OF_DATE_KHR).unwrap(), Status::OutOfDate);
        assert_eq!(status(vk::Result::ERROR_SURFACE_LOST_KHR).unwrap(), Status::SurfaceLost);
        assert_eq!(status(vk::Result::ERROR_DEVICE_LOST).unwrap(), Status::DeviceLost);
        assert_eq!(status(vk::Result::TIMEOUT).unwrap(), Status::NotReady);
        assert!(status(vk::Result::ERROR_OUT_OF_HOST_MEMORY).is_err());
    }
}
