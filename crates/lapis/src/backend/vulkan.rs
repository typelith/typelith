//! The Vulkan GPU device (Linux, Windows, Android): wraps lapis-gpu's [`VulkanBackend`] as the calls backend/gpu.rs uses (as with `MetalBackend`:
//! begin_frame / atlas_pages / render_to / read_drawable / wait_us plus [`lapis_gpu::Backend`]), presenting through a swapchain in a window.
//! Whether the window can be presented to is settled before the first frame (if not, [`VulkanDev::new`] returns Err). Later, a lost device, a failed present or repeated surface loss sets [`VulkanDev::lost`],
//! and [`super::Backend`] switches to CPU raster + presenting the window's bitmap.
use crate::platform::{Layer, Window};
use lapis_gpu::swapchain::SkipReason;
use lapis_gpu::vulkan::VulkanBackend;
use lapis_gpu::vulkan::swapchain::Outcome;
use lapis_gpu::{AtlasKind, AtlasRect, Backend as _, BackendOptions, Error, FrameStats, Result, Scene};

pub struct VulkanDev {
    vk: VulkanBackend,
    lost: Option<String>,
    /// Frames in a row that found the surface of the window lost. Android takes a surface away and gives another one (background,
    /// rotation, split screen): each window starts from none.
    surface_lost: u8,
    #[cfg(test)]
    fail: Option<&'static str>,
}

impl VulkanDev {
    /// With a window, enable its WSI extension and attach a swapchain (created at the first frame); otherwise offscreen. Android: the surface mostly arrives later,
    /// a new `ANativeWindow*` per kernel generation, attached by `Layer::rebind` in [`begin_frame`](Self::begin_frame).
    pub fn new(opts: &BackendOptions, window: Option<&Window>) -> Result<VulkanDev> {
        let vk = match window {
            #[cfg(target_os = "android")]
            Some(w) => {
                let vk = VulkanBackend::with_windows(opts, &[lapis_gpu::vulkan::swapchain::WindowKind::Android])?;
                w.take_gpu();
                vk
            }
            #[cfg(not(target_os = "android"))]
            Some(w) => {
                let raw = w.raw_window().map_err(Error::Unavailable)?;
                let mut vk = VulkanBackend::with_windows(opts, &[raw.kind()])?;
                vk.set_window(Some(raw))?;
                vk.check_window()?;
                vk
            }
            None => VulkanBackend::new(opts)?,
        };
        Ok(VulkanDev { vk, lost: None, surface_lost: 0, #[cfg(test)] fail: None })
    }

    pub fn lost(&self) -> bool {
        self.lost.is_some()
    }

    /// Why [`lost`](Self::lost).
    pub fn why(&self) -> &str {
        self.lost.as_deref().unwrap_or("")
    }

    /// A lost surface is made again for the next frame; one that is lost every time never shows anything.
    fn surface_is_lost(&mut self) -> Result<bool> {
        self.surface_lost += 1;
        if self.surface_lost < 3 {
            return Ok(false);
        }
        self.note(Err(Error::Device("the surface is lost again and again".into())))
    }

    /// Whatever the device could not do, the next frame would ask of it again
    fn note<T>(&mut self, result: Result<T>) -> Result<T> {
        if let Err(e @ (Error::Device(_) | Error::Unavailable(_))) = &result {
            self.lost.get_or_insert_with(|| format!("{e:?}"));
        }
        result
    }

    pub fn begin_frame(&mut self, _layer: Option<&Layer<'_>>) -> bool {
        #[cfg(target_os = "android")]
        if let Some(raw) = _layer.and_then(|l| l.rebind.clone()) {
            if let Err(e) = self.vk.set_window(Some(raw)) {
                eprintln!("lith: lapis: the Vulkan swapchain cannot take the Android surface ({e})");
                self.lost = Some("no swapchain for the surface".into());
            }
            self.surface_lost = 0;
        }
        !self.lost()
    }

    pub fn retire(&mut self) {
        self.surface_lost = 0;
        self.vk.retire();
    }

    pub fn atlas_pages(&mut self, mono: &[Vec<u8>], poly: &[Vec<u8>]) -> Result<()> {
        let result = self.vk.atlas_pages(mono, poly);
        self.note(result)
    }

    /// Draw into the main target and blit to the swapchain image (the presented frame is the read_back frame). Ok(false) when the frame was not presented; ack to the kernel once the surface is released.
    pub fn render_to(&mut self, scene: &Scene, layer: &Layer<'_>, _readback: bool) -> Result<bool> {
        match self.vk.present_frame(layer.stamp, layer.extent, scene) {
            Ok(Outcome::Presented { .. }) => {
                #[cfg(target_os = "linux")]
                layer.window.frame_presented();
                self.surface_lost = 0;
                Ok(true)
            }
            Ok(Outcome::Skipped(SkipReason::Retired)) => {
                self.surface_lost = 0;
                layer.window.ack_drained(layer.stamp.epoch);
                Ok(false)
            }
            Ok(Outcome::Skipped(SkipReason::DeviceLost)) => self.note(Err(Error::Device("device lost".into()))),
            // one that the window is being taken from says nothing about the device
            Ok(Outcome::Skipped(SkipReason::SurfaceLost)) if layer.window.surface_wanted_back().is_none() => self.surface_is_lost(),
            Ok(Outcome::Skipped(_)) => Ok(false),
            Err(e) => self.note(Err(e)),
        }
    }

    /// The last presented frame (the main target, same frame as the swapchain image).
    pub fn read_drawable(&mut self, out: &mut [u8]) -> Result<()> {
        let px = self.read_back()?;
        let dst = out
            .get_mut(..px.len())
            .ok_or_else(|| Error::Invalid("read_drawable: buffer too small".into()))?;
        dst.copy_from_slice(&px);
        Ok(())
    }

    pub fn wait_us(&self) -> f64 {
        0.0
    }
}

impl lapis_gpu::Backend for VulkanDev {
    fn name(&self) -> String {
        self.vk.name()
    }
    fn resize(&mut self, w: u32, h: u32) -> Result<()> {
        #[cfg(test)]
        if self.fail == Some("resize") { return self.note(Err(Error::Device("resize".into()))); }
        let result = self.vk.resize(w, h);
        self.note(result)
    }
    fn size(&self) -> (u32, u32) {
        self.vk.size()
    }
    fn update_atlas(&mut self, kind: AtlasKind, rect: AtlasRect, bytes: &[u8]) -> Result<()> {
        let result = self.vk.update_atlas(kind, rect, bytes);
        self.note(result)
    }
    fn upload_image(&mut self, id: u32, w: u32, h: u32, rgba: &[u8]) -> Result<()> {
        #[cfg(test)]
        match self.fail {
            Some("image") => return self.note(Err(Error::Device("image".into()))),
            Some("present") => return self.note(Err(Error::Unavailable("present".into()))),
            _ => {}
        }
        let result = self.vk.upload_image(id, w, h, rgba);
        self.note(result)
    }
    fn release_image(&mut self, id: u32) {
        self.vk.release_image(id)
    }
    fn upload_external(&mut self, slot: u32, w: u32, h: u32, rgba: &[u8]) -> Result<()> {
        let result = self.vk.upload_external(slot, w, h, rgba);
        self.note(result)
    }
    fn release_external(&mut self, slot: u32) {
        self.vk.release_external(slot)
    }
    fn render(&mut self, scene: &Scene) -> Result<FrameStats> {
        let result = self.vk.render(scene);
        self.note(result)
    }
    fn read_back(&mut self) -> Result<Vec<u8>> {
        let result = self.vk.read_back();
        #[cfg(test)]
        let result = if self.fail == Some("read_back") { Err(Error::Device("read back".into())) } else { result };
        self.note(result)
    }
}

#[cfg(test)]
use crate::not_run;

#[test]
fn three_cjk_pages() {
    use lapis_gpu::{Bounds, ContentMask, MonoSprite, Order, Rgba, SceneBuilder};
    let opts = BackendOptions {
        width: 15,
        height: 5,
        mono_atlas: 5,
        poly_atlas: 5,
        path_atlas: 8,
        ..BackendOptions::default()
    };
    // The Chinese digits one, two and three, rasterized by hand, each at the same address in a different page.
    let pages: Vec<Vec<u8>> = [[2, 2, 2], [1, 3, 3], [0, 2, 4]]
        .map(|rows| (0..25).map(|i| if rows.contains(&(i / 5)) { 255 } else { 0 }).collect())
        .into();
    let mut sb = SceneBuilder::new(15, 5, Rgba::TRANSPARENT, Order::Reorder);
    for i in 0..3 {
        sb.mono_page(
            Some(i),
            MonoSprite {
                bounds: Bounds::new((i * 5) as f32, 0., 5., 5.),
                tile: Bounds::new(0., 0., 5., 5.),
                color: Rgba::from_u32(u32::MAX),
                mask: ContentMask::rect(0., 0., 15., 5.),
            },
        );
    }
    let scene = sb.finish();
    let mut cpu = lapis_gpu::cpu::CpuBackend::new(&opts);
    cpu.atlas_pages(&pages, &[]).unwrap();
    cpu.render(&scene).unwrap();
    for (i, pixel) in cpu.pixels().as_chunks::<4>().0.iter().enumerate() {
        assert_eq!(pixel, &[pages[i % 15 / 5][i / 15 * 5 + i % 5]; 4]);
    }
    let mut dev = match VulkanDev::new(&opts, None) {
        Err(Error::Unavailable(why)) if std::env::var("LITH_UI_TEST_REQUIRE_GPU").as_deref() != Ok("1") => {
            not_run::not_run(format_args!("no Vulkan device ({why})"));
            return;
        }
        result => result.unwrap(),
    };
    dev.atlas_pages(&pages, &[]).unwrap();
    dev.render(&scene).unwrap();
    assert!(!dev.lost());
    assert_eq!(dev.read_back().unwrap(), cpu.pixels());
}

#[cfg(test)]
fn device(w: i32, h: i32) -> Option<super::gpu::GpuBackend> {
    match super::gpu::GpuBackend::new(w, h, None) {
        Err(why) if why.starts_with("Unavailable(") && std::env::var("LITH_UI_TEST_REQUIRE_GPU").as_deref() != Ok("1") => {
            not_run::not_run(format_args!("no Vulkan device ({why})"));
            None
        }
        made => Some(made.unwrap()),
    }
}

/// The frame the device could not draw is drawn on the CPU, and so are the ones after it: a device that fails, and one that
/// cannot do it at all (an X server without DRI3 has no surface its queue can present to).
#[test]
fn a_device_that_cannot_take_an_image_is_left() {
    for fail in ["image", "present"] {
        left_at(fail);
    }
}

#[cfg(test)]
fn left_at(fail: &'static str) {
    use super::{Device, FrameOutcome, Resources};
    use lapis_gpu::{Bounds, ContentMask, Order, PolySprite, Rgba, SceneBuilder, TextureId};
    let Some(gpu) = device(2, 1) else { return };
    let mut backend = super::Backend::gpu(gpu);
    let (mut table, mut images) = (crate::image::ImageTable::default(), crate::images::Images::default());
    let atlas = crate::atlas::Atlas::new();
    let colors = [0xff112233, 0xff445566];
    let mut ids = Vec::new();
    // the first frame has one image, which the device takes; the second has one more, which it does not
    for (n, on_cpu) in [(1, false), (2, true), (2, true)] {
        if ids.len() < n {
            let id = table.add(crate::image::Decoded { width: 1, height: 1, pixels: vec![colors[n - 1]] }).unwrap();
            images.upload_owned(table.take_upload(id).unwrap());
            ids.push(id);
        }
        if let (2, Device::Gpu(gpu)) = (n, &mut backend.0) { gpu.device().fail = Some(fail); }
        let mut sb = SceneBuilder::new(2, 1, Rgba::TRANSPARENT, Order::Reorder);
        for (i, &id) in ids.iter().enumerate() {
            sb.poly(TextureId::Image(id), PolySprite {
                bounds: Bounds::new(i as f32, 0., 1., 1.),
                src: Bounds::new(0., 0., 1., 1.),
                opacity: 1.,
                mask: ContentMask::rect(0., 0., 2., 1.),
                ..bytemuck::Zeroable::zeroed()
            });
        }
        let mut res = Resources { mono_pages: &[], color_pages: &[], atlas: &atlas, images: &mut images, external: Default::default() };
        assert_eq!(backend.draw(&sb.finish(), &mut res), FrameOutcome::Submitted);
        assert_eq!(matches!(backend.0, Device::Cpu(..)), on_cpu);
        assert_eq!(backend.read_back()[..n], colors[..n]);
    }
}

#[test]
fn a_surface_that_is_lost_three_frames_in_a_row_is_left() {
    let Some(mut gpu) = device(2, 1) else { return };
    let dev = gpu.device();
    assert!(matches!((dev.surface_is_lost(), dev.surface_is_lost()), (Ok(false), Ok(false))));
    assert!(!dev.lost());
    assert!(dev.surface_is_lost().is_err() && dev.lost());
}

/// Losses of one window's surface do not count against the next one's.
#[test]
fn a_new_window_starts_from_no_lost_frames() {
    let Some(mut gpu) = device(2, 1) else { return };
    let dev = gpu.device();
    for _ in 0..2 {
        assert!(matches!((dev.surface_is_lost(), dev.surface_is_lost()), (Ok(false), Ok(false))));
        dev.retire();
    }
    assert!(!dev.lost());
}

#[test]
fn a_device_that_cannot_read_back_is_left() {
    use super::{Device, FrameOutcome, Resources};
    use lapis_gpu::{Order, Rgba, SceneBuilder};
    let Some(mut gpu) = device(2, 1) else { return };
    gpu.device().fail = Some("read_back");
    let mut backend = super::Backend::gpu(gpu);
    let scene = SceneBuilder::new(2, 1, Rgba::from_u32(0x112233ff), Order::Reorder).finish();
    let atlas = crate::atlas::Atlas::new();
    let mut images = crate::images::Images::default();
    let mut res = Resources { mono_pages: &[], color_pages: &[], atlas: &atlas, images: &mut images, external: Default::default() };
    assert_eq!(backend.draw(&scene, &mut res), FrameOutcome::Submitted);
    assert!(matches!(backend.0, Device::Cpu(..)));
    assert_eq!(backend.read_back(), &[u32::from_ne_bytes([0x11, 0x22, 0x33, 0xff]); 2]);
}

#[test]
fn a_device_that_cannot_resize_is_left() {
    let Some(mut gpu) = device(8, 8) else { return };
    gpu.device().fail = Some("resize");
    let mut backend = super::Backend::gpu(gpu);
    backend.resize(20, 10).unwrap();
    assert_eq!((backend.size(), backend.read_back().len()), ((20, 10), 200));
}
