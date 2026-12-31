//! Metal backend (Apple platforms talk to Metal directly). The device side is in crate::apple_metal;
//! this implements [`Backend`]: flattens the scene into passes / batches / one instance array per kind and hands them over (like render_scene in src/vulkan/mod.rs).
//! Shaders are handwritten MSL (shaders/metal/lithui.metal), compiled at run time when the backend is created (no offline metal compiler needed).
//! Paths: the scene's mask pass (`Scene::covers` + `cover_vertices`) is handed over as [`LgmCover`]s, and the device runs it before all passes.

use crate::backend::*;
use crate::image;
use crate::prim::{as_bytes, CoverVertex};
use crate::scene::{Scene, Target, TextureId};
use std::collections::HashSet;
use std::time::Instant;

const MSL: &str = include_str!("../../shaders/metal/lithui.metal");

use crate::apple_metal::{Device, LgmPass, LgmBatch, LgmCover};
use std::ffi::c_void;

pub struct MetalLayer<'a> {
    raw: *mut c_void,
    lease: std::marker::PhantomData<&'a ()>,
}

impl<'a> MetalLayer<'a> {
    /// # Safety
    /// The lease must retain this CAMetalLayer exclusively for its lifetime.
    pub unsafe fn borrow<T>(_lease: &'a T, raw: *mut c_void) -> Self {
        Self { raw, lease: std::marker::PhantomData }
    }

    pub(crate) fn raw(&self) -> *mut c_void { self.raw }
}

pub struct MetalBackend {
    device: Device,
    name: String,
    width: u32,
    height: u32,
    mono_size: u32,
    poly_size: u32,
    images: HashSet<u32>,
}

impl MetalBackend {
    /// Creates the device, compiles shaders, builds pipelines and atlases. Returns [`Error::Unavailable`] without a Metal device (tests skip on it).
    pub fn new(opts: &BackendOptions) -> Result<MetalBackend> {
        // SAFETY: null selects an independent offscreen queue.
        unsafe { Self::with_host(opts, std::ptr::null()) }
    }

    /// # Safety
    /// Supply a static LgmHost table, or null for standalone offscreen use.
    pub unsafe fn with_host(opts: &BackendOptions, host: *const c_void) -> Result<MetalBackend> {
        let device = Device::new(host, opts.width, opts.height, opts.mono_atlas, opts.poly_atlas, opts.path_atlas, opts.present, MSL).map_err(|e| match e.strip_prefix("unavailable: ") {
            Some(s) => Error::Unavailable(s.to_string()),
            None => Error::Device(e.strip_prefix("device: ").unwrap_or(&e).to_string()),
        })?;
        let name = device.name();
        Ok(MetalBackend {
            device,
            name,
            width: opts.width,
            height: opts.height,
            mono_size: opts.mono_atlas,
            poly_size: opts.poly_atlas,
            images: HashSet::new(),
        })
    }

    pub fn begin_frame(&mut self, layer: Option<&MetalLayer<'_>>) -> bool {
        self.device.begin(layer)
    }

    pub fn atlas_pages(&mut self, mono:&[Vec<u8>],poly:&[Vec<u8>])->Result<()> {
        self.device.atlas_pages(mono,poly).map_err(Error::Device)
    }

    pub fn device_name(&self) -> &str {
        &self.name
    }

    /// Draws straight into a window: layer is a CAMetalLayer (valid during the call); the main pass draws into its drawable and presents, with no offscreen target or readback.
    /// With readback the same frame copies the drawable out (read with [`read_drawable`](Self::read_drawable)) and waits for the GPU; otherwise it does not wait, and frame leases protect in-flight buffers.
    /// Ok(false) when no drawable was obtained (the frame is not shown)
    pub fn render_to(&mut self, scene: &Scene, layer: &MetalLayer<'_>, readback: bool) -> Result<bool> {
        self.submit(scene, Some((layer, readback))).map(|(_, drawn)| drawn)
    }

    /// 0 when the surface changed since [`begin_frame`](Self::begin_frame): the frame is to be dropped, not reported.
    pub fn current(&self) -> bool {
        self.device.current()
    }

    /// Time the last render_to spent waiting for a drawable (microseconds; for the performance log)
    pub fn wait_us(&self) -> f64 {
        self.device.wait_us()
    }

    pub fn layer_pool_stats(&self) -> (usize, u64) {
        self.device.layer_pool_stats()
    }

    /// The drawable read back by the last render_to(readback = true): premultiplied RGBA8, row by row, tightly packed (like read_back); out holds at least w × h × 4 bytes
    pub fn read_drawable(&mut self, out: &mut [u8]) -> Result<()> {
        if out.len() < (self.width * self.height * 4) as usize {
            return Err(Error::Invalid("read_drawable: buffer too small".into()));
        }
        if !self.device.read(out, true) {
            return Err(Error::Device("read drawable".into()));
        }
        Ok(())
    }

    /// Shared by render and render_to: flattens the scene and hands it to the device. With to = Some((CAMetalLayer, readback)) it draws into the window drawable; the returned bool is "drawn"
    /// (false when render_to got no drawable)
    fn submit(&mut self, scene: &Scene, to: Option<(&MetalLayer<'_>, bool)>) -> Result<(FrameStats, bool)> {
        let t0 = Instant::now();
        if (scene.width, scene.height) != (self.width, self.height) {
            return Err(Error::Invalid(format!("scene {}×{} on target {}×{}", scene.width, scene.height, self.width, self.height)));
        }
        // Instances: one array per kind (passes in order); record where each pass starts
        let (bases, bytes) = scene.pack_instances();
        let mut passes = Vec::with_capacity(scene.passes.len());
        let mut batches = Vec::new();
        let mut stats = FrameStats::default();
        for (pi, p) in scene.passes.iter().enumerate() {
            let (layer, w, h, clear) = match p.target() {
                Target::Main => (u32::MAX, self.width, self.height, scene.clear),
                Target::Layer { index, width, height } => (index, width, height, crate::Rgba::TRANSPARENT),
            };
            let off = batches.len() as u32;
            for b in &p.batches {
                let (tex_kind, tex_id) = match b.texture {
                    TextureId::None => (0, 0),
                    TextureId::MonoAtlas => (1, 0),
                    TextureId::MonoPage(i) => (1, i.checked_add(1).ok_or_else(||Error::Invalid("mono page".into()))?),
                    TextureId::PolyPage(i) => (2, i.checked_add(1).ok_or_else(||Error::Invalid("poly page".into()))?),
                    TextureId::PolyAtlas => (2, 0),
                    TextureId::Image(id) => {
                        if !self.images.contains(&id) {
                            continue; // no such image: not drawn (like the CPU reference)
                        }
                        (3, id)
                    }
                    TextureId::Layer(i) => (4, i),
                    TextureId::PathAtlas => (5, 0),
                    TextureId::External(id) => (6, id),
                    TextureId::DestinationOut => (7, 0),
                };
                let k = b.kind as usize;
                batches.push(LgmBatch { kind: b.kind as u32, tex_kind, tex_id, first: bases[pi][k] + b.start, count: b.count });
                stats.batches += 1;
                stats.instances += b.count;
            }
            passes.push(LgmPass { layer, w, h, _pad: 0, clear: [clear.r, clear.g, clear.b, clear.a], batch_off: off, batch_n: batches.len() as u32 - off });
            stats.passes += 1;
        }
        // Mask pass
        let covers: Vec<LgmCover> = scene.covers.iter().map(|c| LgmCover { x: c.tile.x, y: c.tile.y, w: c.tile.w, h: c.tile.h, first: c.first, count: c.count }).collect();
        let vbytes = as_bytes::<CoverVertex>(&scene.cover_vertices);
        let drawn = self.device.submit(&passes, &batches, std::array::from_fn(|i| bytes[i].as_slice()), &covers, scene.path_atlas_extent(), vbytes, to).map_err(Error::Device)?;
        stats.micros = t0.elapsed().as_micros() as u64;
        Ok((stats, drawn))
    }
}

impl Backend for MetalBackend {
    fn name(&self) -> String {
        format!("metal ({})", self.name)
    }

    fn resize(&mut self, width: u32, height: u32) -> Result<()> {
        if !self.device.resize(width, height) {
            return Err(Error::Device(format!("resize to {width}×{height}")));
        }
        self.width = width;
        self.height = height;
        Ok(())
    }

    fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn update_atlas(&mut self, kind: AtlasKind, rect: AtlasRect, bytes: &[u8]) -> Result<()> {
        let size = match kind {
            AtlasKind::Mono => self.mono_size,
            AtlasKind::Poly => self.poly_size,
        };
        check_atlas(kind, size, rect, bytes)?;
        if rect.w == 0 || rect.h == 0 {
            return Ok(());
        }
        let k = if kind == AtlasKind::Mono { 0 } else { 1 };
        if !self.device.update_atlas(k, rect.x, rect.y, rect.w, rect.h, bytes) {
            return Err(Error::Device(format!("update_atlas {kind:?} {rect:?}")));
        }
        Ok(())
    }

    fn upload_image(&mut self, id: u32, width: u32, height: u32, rgba: &[u8]) -> Result<()> {
        check_image_bytes(id, width, height, rgba)?;
        let levels = image::mip_chain(width, height, rgba);
        let lv: Vec<_> = levels.iter().map(|l| (l.width, l.height, l.rgba.as_ref())).collect();
        if !self.device.upload_image(id, &lv) {
            return Err(Error::Device(format!("image {id}: texture")));
        }
        self.images.insert(id);
        Ok(())
    }

    fn release_image(&mut self, id: u32) {
        if self.images.remove(&id) {
            self.device.release_image(id);
        }
    }

    fn upload_external(&mut self, _slot: u32, _width: u32, _height: u32, _rgba: &[u8]) -> Result<()> {
        Err(Error::Invalid("Metal draws the slots of external_texture.h".into()))
    }

    fn release_external(&mut self, _slot: u32) {}

    fn render(&mut self, scene: &Scene) -> Result<FrameStats> {
        self.submit(scene, None).and_then(|(st,submitted)| {
            if submitted { Ok(st) } else { Err(Error::Device("offscreen frame revoked".into())) }
        })
    }

    fn read_back(&mut self) -> Result<Vec<u8>> {
        let len = checked_byte_len(self.width, self.height, 4)
            .ok_or_else(|| Error::Invalid(format!("target size {}×{}", self.width, self.height)))?;
        let mut out = vec![0u8; len];
        if !self.device.read(&mut out, false) {
            return Err(Error::Device("read back".into()));
        }
        Ok(out)
    }
}
