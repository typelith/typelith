//! The compositor owns one device and its texture upload cursors.
#[cfg(test)]
mod corner_tests;
#[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
pub mod gpu;
pub mod scene;
#[cfg(lapis_vulkan)]
pub mod vulkan;

use crate::{
    atlas::{ATLAS, Atlas, COLOR_ATLAS},
    images::Images,
};
use lapis_gpu::{AtlasKind, AtlasRect, Backend as Raster, BackendOptions, Scene, TextureId, cpu::CpuBackend};
use std::{collections::HashMap, sync::Arc};

pub type ExternalFrames = HashMap<u32, Option<Arc<lapis_host::external::Frame>>>;

pub struct Resources<'a> {
    pub mono_pages: &'a [Vec<u8>],
    pub color_pages: &'a [Vec<u8>],
    pub atlas: &'a Atlas,
    pub images: &'a mut Images,
    pub external: ExternalFrames,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameOutcome {
    Submitted,
    Dropped,
    Idle,
}

fn options(w: i32, h: i32) -> BackendOptions {
    BackendOptions {
        width: w as u32,
        height: h as u32,
        mono_atlas: ATLAS as u32,
        poly_atlas: COLOR_ATLAS as u32,
        path_atlas: 1,
        validation: lapis_host::debug::words().has("vk-validation"),
        present: lapis_host::debug::lith_ui_debug_present(),
    }
}

#[derive(Default)]
struct Uploads {
    mono: (u32, usize),
    #[cfg(lapis_text)]
    color: (u32, usize),
    images: HashMap<u32, Arc<crate::image::Lease>>,
    /// Slot → the frame the device has
    external: HashMap<u32, u64>,
    scratch: Vec<u8>,
}

impl Uploads {
    fn atlas(
        &mut self,
        device: &mut impl Raster,
        kind: AtlasKind,
        pixels: &[u8],
        (reset, end, rects): (u32, usize, &[[u16; 4]]),
    ) -> lapis_gpu::Result<(u32, usize)> {
        let (stride, bpp) = match kind {
            AtlasKind::Mono => (ATLAS as usize, 1),
            AtlasKind::Poly => (COLOR_ATLAS as usize, 4),
        };
        for &[x, y, w, h] in rects {
            self.scratch.clear();
            for row in y..y + h {
                let start = (row as usize * stride + x as usize) * bpp;
                self.scratch.extend_from_slice(&pixels[start..start + w as usize * bpp]);
            }
            device.update_atlas(
                kind,
                AtlasRect {
                    x: x.into(),
                    y: y.into(),
                    w: w.into(),
                    h: h.into(),
                },
                &self.scratch,
            )?;
        }
        Ok((reset, end))
    }
    /// Releases the device copies of images the UI thread no longer has (a reused slot also changes the id).
    fn evict(&mut self, device: &mut impl Raster, images: &Images) {
        self.images.retain(|&id, _| {
            if images.find(id).is_some() {
                return true;
            }
            device.release_image(id);
            #[cfg(feature = "os-tester")]
            crate::a11y::ui().telemetry.releases.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            false
        });
    }
    fn external(&mut self, device: &mut impl Raster, scene: &Scene, frames: &ExternalFrames) -> lapis_gpu::Result<()> {
        let shown: Vec<_> = scene.passes.iter().flat_map(|p| &p.batches).filter_map(|b| match b.texture {
            TextureId::External(slot) => Some((slot, frames.get(&slot)?.as_ref()?)),
            _ => None,
        }).collect();
        self.external.retain(|slot, _| {
            let keep = shown.iter().any(|(s, _)| s == slot);
            if !keep { device.release_external(*slot); }
            keep
        });
        for (slot, f) in shown {
            if self.external.get(&slot) != Some(&f.revision) {
                device.upload_external(slot, f.width, f.height, &f.rgba)?;
                self.external.insert(slot, f.revision);
            }
        }
        Ok(())
    }
    fn sync(&mut self, device: &mut impl Raster, scene: &Scene, res: &mut Resources) -> lapis_gpu::Result<()> {
        let atlas = res.atlas;
        self.mono = self.atlas(device, AtlasKind::Mono, &atlas.pixels, atlas.dirty_since(self.mono.0, self.mono.1))?;
        #[cfg(lapis_text)]
        {
            let c = &atlas.color;
            self.color = self.atlas(device, AtlasKind::Poly, &c.pixels, c.dirty_since(self.color.0, self.color.1))?;
        }
        self.external(device, scene, &res.external)?;
        self.evict(device, res.images);
        for batch in scene.passes.iter().flat_map(|p| &p.batches) {
            let TextureId::Image(id) = batch.texture else { continue };
            if let std::collections::hash_map::Entry::Vacant(entry) = self.images.entry(id) {
                let im = res.images.find(id).expect("scene image");
                let (w, h, lease) = (im.w, im.h, im.lease.clone());
                device.upload_image(id, w, h, bytemuck::cast_slice(res.images.level(id, 0).expect("image base")))?;
                entry.insert(lease);
                #[cfg(feature = "os-tester")]
                crate::a11y::ui().telemetry.uploads.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
        }
        Ok(())
    }
}

enum Device {
    Cpu(Box<CpuBackend>, Uploads),
    #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
    Gpu(Box<gpu::GpuBackend>),
}

pub struct Backend(Device);

impl Backend {
    pub fn cpu(w: i32, h: i32) -> Self {
        Self(Device::Cpu(Box::new(CpuBackend::new(&options(w, h)).with_rgba8_sources()), Uploads::default()))
    }
    #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
    pub fn gpu(gpu: gpu::GpuBackend) -> Self {
        Self(Device::Gpu(Box::new(gpu)))
    }

    pub fn size(&self) -> (i32, i32) {
        match &self.0 {
            Device::Cpu(cpu, _) => {
                let (w, h) = cpu.size();
                (w as i32, h as i32)
            }
            #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
            Device::Gpu(g) => g.size(),
        }
    }
    /// The device is lost: goes on with the CPU, in the same window.
    #[cfg(lapis_vulkan)]
    fn leave_gpu(&mut self, w: i32, h: i32) {
        #[cfg(target_os = "android")]
        let window = if let Device::Gpu(g) = &self.0 { g.window() } else { None };
        *self = Self::cpu(w, h);
        #[cfg(target_os = "android")]
        if let Some(window) = window {
            window.leave_gpu();
        }
    }
    pub fn draw(&mut self, scene: &Scene, res: &mut Resources) -> FrameOutcome {
        #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
        if let Device::Gpu(g) = &mut self.0 {
            let outcome = g.draw(scene, res);
            #[cfg(lapis_vulkan)]
            if g.lost() {
                let (w, h) = g.size();
                eprintln!("lith: lapis: Vulkan failed ({}); drawing with the CPU", g.why());
                self.leave_gpu(w, h);
                return self.draw(scene, res);
            }
            return outcome;
        }
        match &mut self.0 {
            Device::Cpu(cpu, uploads) => {
                let result = cpu
                    .atlas_pages(res.mono_pages, res.color_pages)
                    .and_then(|_| uploads.sync(&mut **cpu, scene, res))
                    .and_then(|_| cpu.render(scene));
                if let Err(e) = result {
                    eprintln!("lith: lapis: CPU render failed: {e}");
                    return FrameOutcome::Dropped;
                }
                FrameOutcome::Submitted
            }
            #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
            Device::Gpu(_) => unreachable!(),
        }
    }
    /// At the start of each frame, before deciding whether there is anything to draw or the window is visible: the main thread may be waiting to reclaim the native surface.
    #[cfg(all(lapis_window, lapis_vulkan))]
    pub fn release_surface(&mut self) {
        if let Device::Gpu(g) = &mut self.0 {
            g.release_surface();
        }
    }
    pub fn read_back(&mut self) -> &[u32] {
        match &mut self.0 {
            Device::Cpu(cpu, _) => bytemuck::cast_slice(cpu.pixels()),
            #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
            Device::Gpu(g) => g.read_back(),
        }
    }
    pub fn resize(&mut self, w: i32, h: i32) -> lapis_gpu::Result<()> {
        if self.size() == (w, h) {
            return Ok(());
        }
        match &mut self.0 {
            Device::Cpu(cpu, _) => cpu.resize(w as u32, h as u32),
            #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
            Device::Gpu(g) => {
                let result = g.resize(w, h);
                #[cfg(lapis_vulkan)]
                if g.lost() {
                    eprintln!("lith: lapis: Vulkan failed ({}); drawing with the CPU", g.why());
                    self.leave_gpu(w, h);
                    return Ok(());
                }
                result
            }
        }
    }
    /// The images the device has, some of them of no scene any more.
    #[allow(dead_code)] // only a debugger asks
    pub(crate) fn device_images(&self) -> impl Iterator<Item = (u32, &crate::image::Lease)> {
        let uploads = match &self.0 {
            Device::Cpu(_, uploads) => uploads,
            #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
            Device::Gpu(g) => g.uploads(),
        };
        uploads.images.iter().map(|(&id, lease)| (id, &**lease))
    }
    /// Drops device images retired since the last frame, without waiting for the next draw.
    pub fn evict_images(&mut self, images: &Images) {
        match &mut self.0 {
            Device::Cpu(cpu, uploads) => uploads.evict(&mut **cpu, images),
            #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
            Device::Gpu(g) => g.evict_images(images),
        }
    }
    pub fn previous_complete(&self) -> bool {
        #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
        if let Device::Gpu(g) = &self.0 {
            return g.previous_complete();
        }
        true
    }
    pub fn can_draw(&self) -> bool {
        #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
        if let Device::Gpu(g) = &self.0 {
            return g.can_draw();
        }
        true
    }
    pub fn presents(&self) -> bool {
        #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
        if let Device::Gpu(g) = &self.0 {
            return g.presents();
        }
        false
    }
    pub fn wait_us(&self) -> f64 {
        #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
        if let Device::Gpu(g) = &self.0 {
            return g.wait_us();
        }
        0.0
    }
    pub fn set_readback(&mut self, _on: bool) {
        #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
        if let Device::Gpu(g) = &mut self.0 {
            g.set_readback(_on)
        }
    }
    pub fn set_visible(&mut self, _on: bool) {
        #[cfg(any(all(target_vendor = "apple", feature = "gpu"), lapis_vulkan))]
        if let Device::Gpu(g) = &mut self.0 {
            g.set_visible(_on)
        }
    }
}

/// A frame of an external surface the device could not take is offered again with the next picture.
#[test]
fn a_refused_external_frame_is_uploaded_again() {
    use lapis_gpu::{Bounds, ContentMask, Order, PolySprite, Rgba, SceneBuilder};
    let mut sb = SceneBuilder::new(2, 2, Rgba::TRANSPARENT, Order::Painter);
    sb.poly(TextureId::External(1), PolySprite {
        bounds: Bounds::new(0., 0., 2., 2.), src: Bounds::new(0., 0., 2., 2.), opacity: 1., mask: ContentMask::rect(0., 0., 2., 2.),
        ..bytemuck::Zeroable::zeroed()
    });
    let scene = sb.finish();
    let short = lapis_host::external::Frame { width: 2, height: 2, rgba: vec![0; 3], revision: 7 };
    let frames = ExternalFrames::from([(1, Some(Arc::new(short)))]);
    let (mut uploads, mut cpu) = (Uploads::default(), CpuBackend::new(&options(2, 2)));
    for _ in 0..2 {
        assert!(uploads.external(&mut cpu, &scene, &frames).is_err());
    }
}
