//! Vulkan backend (used directly, no wgpu): ash 0.38, libvulkan dlopened at run time (not linked).
//!
//! - Target: an offscreen RGBA8_UNORM image ([`RenderTarget`]). Presentation ([`swapchain`]) blits it into the swapchain image:
//!   there is one set of shading pipelines, and on-screen frames are bit-identical to `read_back` (golden frames).
//! - One pipeline per primitive (handwritten GLSL → SPIR-V at build time, shaders/vulkan/); instances live in one storage buffer per kind and `firstInstance` points at the batch
//!   start (gl_InstanceIndex includes firstInstance); one `vkCmdDraw(4, n)` per batch. Blending is premultiplied source-over (ONE, ONE_MINUS_SRC_ALPHA).
//! - Textures: mono atlas (R8), color atlas (B8G8R8A8, sampled as RGBA), one mipmapped RGBA8 texture per image, offscreen layers (a pool reused by size).
//!   One descriptor set per texture (set 1); two samplers: clamp to edge (atlases, images) and transparent border (layers).
//! - Sync: each submit waits for its fence (presentation too: acquire semaphore → blit → present semaphore, then wait for the fence). There are no
//!   multiple frames in flight with per-frame instance buffers.
//! - Uploads: host-visible staging buffer + one-shot commands, waited on. Memory: images are DEVICE_LOCAL, buffers HOST_VISIBLE | HOST_COHERENT
//!   (instance buffers are not moved to DEVICE_LOCAL on discrete GPUs).
//! - Paths: when a frame has PathCover, a mask pass runs before all passes: a render pass with a single R8_UNORM attachment (cleared),
//!   the only pipeline with vertex input (vertex = `CoverVertex`, in a per-frame host-visible vertex buffer that doubles when needed; VK_BLEND_OP_MAX), one scissor per item.
//!   The path mask atlas is a power-of-two square, rebuilt when a scene needs a larger one. PathSprite batches read it with texelFetch.

use crate::backend::*;
use crate::image;
use crate::layer_pool::LayerPool;
use crate::prim::{as_bytes, CoverVertex, Kind, Rgba};
use crate::retained::{self, Retained};
use crate::scene::{Scene, Target, TextureId};
use ash::vk;
use std::collections::HashMap;
use std::ffi::CStr;
use std::time::Instant;

mod pages;
pub mod swapchain;

mod shaders {
    pub const QUAD_VS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/quad.vert.spv"));
    pub const QUAD_FS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/quad.frag.spv"));
    pub const SHADOW_VS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/shadow.vert.spv"));
    pub const SHADOW_FS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/shadow.frag.spv"));
    pub const MONO_VS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/mono.vert.spv"));
    pub const MONO_FS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/mono.frag.spv"));
    pub const POLY_VS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/poly.vert.spv"));
    pub const POLY_FS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/poly.frag.spv"));
    pub const COMPOSITE_VS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/composite.vert.spv"));
    pub const COMPOSITE_FS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/composite.frag.spv"));
    pub const PATH_SPRITE_VS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/path_sprite.vert.spv"));
    pub const PATH_SPRITE_FS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/path_sprite.frag.spv"));
    pub const PATH_COV_VS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/path_cov.vert.spv"));
    pub const PATH_COV_FS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/path_cov.frag.spv"));
}

const COLOR_FORMAT: vk::Format = vk::Format::R8G8B8A8_UNORM;
const PATH_FORMAT: vk::Format = vk::Format::R8_UNORM;

fn dev_err(what: &str) -> impl Fn(vk::Result) -> Error + '_ {
    move |e| Error::Device(format!("{what}: {e}"))
}

// The step that the driver refuses in a test: the software driver never runs out.
#[cfg(test)]
thread_local!(static REFUSED: std::cell::Cell<&'static str> = const { std::cell::Cell::new("") });

/// Ok, but for the step that a test has refused.
fn granted(_what: &'static str) -> Result<()> {
    #[cfg(test)]
    if REFUSED.get() == _what { return Err(dev_err(_what)(vk::Result::ERROR_OUT_OF_HOST_MEMORY)); }
    Ok(())
}

struct HostBuf {
    buf: vk::Buffer,
    mem: vk::DeviceMemory,
    ptr: *mut u8,
    size: u64,
}

/// Sprites address texels of a level of the picture as it is; of a reduced one the texture begins `skip` levels down.
fn draw_reduced(scene: &Scene, reduced: &HashMap<u32, (u32, u32, u32)>) -> Scene {
    let mut scene = scene.clone();
    for p in &mut scene.passes {
        for b in p.batches.iter().filter(|b| b.kind == Kind::Poly) {
            let TextureId::Image(id) = b.texture else { continue };
            let Some(&(w, h, skip)) = reduced.get(&id) else { continue };
            for s in &mut p.polys[b.start as usize..(b.start + b.count) as usize] {
                let level = s.level as u32;
                if level < skip {
                    let ((from_w, from_h), (to_w, to_h)) = (image::level_size(w, h, level), image::level_size(w, h, skip));
                    let (x, y) = (to_w as f32 / from_w as f32, to_h as f32 / from_h as f32);
                    (s.src.x, s.src.y, s.src.w, s.src.h) = (s.src.x * x, s.src.y * y, s.src.w * x, s.src.h * y);
                }
                s.level = level.saturating_sub(skip) as f32;
            }
        }
    }
    scene
}

// Device memory is allocated and freed in two places; the tests count it.
#[cfg(test)]
thread_local!(static ALLOCATED: std::cell::Cell<i64> = const { std::cell::Cell::new(0) });

unsafe fn free_memory(device: &ash::Device, mem: vk::DeviceMemory) {
    #[cfg(test)]
    if mem != vk::DeviceMemory::null() { ALLOCATED.set(ALLOCATED.get() - 1); }
    device.free_memory(mem, None);
}

/// Null handles are what is not made yet: freeing them does nothing, so that one made in part can be freed.
#[derive(Default)]
struct Texture {
    image: vk::Image,
    mem: vk::DeviceMemory,
    view: vk::ImageView,
    set: vk::DescriptorSet,
}

/// Render target: image + framebuffer (main target, layers).
struct RenderTarget {
    tex: Texture,
    fb: vk::Framebuffer,
}

pub struct VulkanBackend {
    entry: ash::Entry,
    pdev: vk::PhysicalDevice,
    qfi: u32,
    /// Window kinds enabled at instance creation (VK_KHR_surface + each VK_KHR_*_surface) and the device VK_KHR_swapchain
    window_kinds: Vec<swapchain::WindowKind>,
    swapchain_ext: bool,
    presenter: Option<swapchain::Presenter>,
    instance: ash::Instance,
    device: ash::Device,
    queue: vk::Queue,
    mem_props: vk::PhysicalDeviceMemoryProperties,
    device_name: String,
    retained: Option<Retained>,
    /// The longest edge the device's 2D images have, and no more than the targets of the other back ends.
    max_edge: u32,
    rp_main: vk::RenderPass,
    rp_layer: vk::RenderPass,
    /// Mask pass (one R8 attachment)
    rp_path: vk::RenderPass,
    dsl_inst: vk::DescriptorSetLayout,
    dsl_tex: vk::DescriptorSetLayout,
    layout: vk::PipelineLayout,
    pipelines: [vk::Pipeline; Kind::COUNT],
    /// Mask pass pipeline (vertex input = CoverVertex, MAX blend)
    pipe_cov: vk::Pipeline,
    modules: Vec<vk::ShaderModule>,
    sampler_edge: vk::Sampler,
    sampler_border: vk::Sampler,
    pool: vk::DescriptorPool,
    inst: Vec<(HostBuf, vk::DescriptorSet)>,
    main: RenderTarget,
    mono: Texture,
    pages: [Vec<Texture>; 2],
    snapshots: [pages::Snapshots; 2],
    poly: Texture,
    /// Path mask atlas (R8, render target + sampled) and its side length
    path: RenderTarget,
    path_size: u32,
    path_verts: Option<HostBuf>,
    mono_size: u32,
    poly_size: u32,
    images: HashMap<u32, Texture>,
    /// The images held reduced: their own width and height, and how many levels were left out
    reduced: HashMap<u32, (u32, u32, u32)>,
    /// With their sizes
    external: HashMap<u32, (Texture, (u32, u32))>,
    layers: LayerPool<RenderTarget>,
    cmd_pool: vk::CommandPool,
    cmd: vk::CommandBuffer,
    fence: vk::Fence,
    staging: Option<HostBuf>,
    readback: Option<HostBuf>,
    width: u32,
    height: u32,
}

// SAFETY: the backend owns all its Vulkan objects. The non-Send parts are the mapped pointer of the host-visible buffers (HostBuf, pointing into its own memory) and
// the swapchain's raw window handles (RawWindow, which the kernel keeps alive until the surface is drained, see swapchain.rs). The whole backend is used by one thread at a time (&mut self),
// and the compositor thread takes it right after creation, so moving it to another thread is safe. It is not Sync.
unsafe impl Send for VulkanBackend {}

impl VulkanBackend {
    /// Creates instance, device, pipelines and atlases. Returns [`Error::Unavailable`] without libvulkan or a device (tests skip on it).
    pub fn new(opts: &BackendOptions) -> Result<VulkanBackend> {
        unsafe { Self::create(opts, &[]) }
    }

    /// Like [`new`](Self::new), also enabling those window extensions of `kinds` this machine has and the device VK_KHR_swapchain (for presentation, see [`swapchain`]).
    /// A missing kind is not an error: `set_window` of that kind later returns [`Error::Unavailable`] and the kernel uses CPU presentation.
    pub fn with_windows(opts: &BackendOptions, kinds: &[swapchain::WindowKind]) -> Result<VulkanBackend> {
        unsafe { Self::create(opts, kinds) }
    }

    pub fn device_name(&self) -> &str {
        &self.device_name
    }

    /// Each batch binds one descriptor from the page array, just like a
    /// regular image. No descriptor indexing extension is required.
    pub fn atlas_pages(&mut self, mono: &[Vec<u8>], poly: &[Vec<u8>]) -> Result<()> {
        self.upload_pages(AtlasKind::Mono, mono)?;
        self.upload_pages(AtlasKind::Poly, poly)
    }

    fn upload_pages(&mut self, kind: AtlasKind, pages: &[Vec<u8>]) -> Result<()> {
        let (size, format) = match kind {
            AtlasKind::Mono => (self.mono_size, vk::Format::R8_UNORM),
            AtlasKind::Poly => (self.poly_size, vk::Format::B8G8R8A8_UNORM),
        };
        for data in pages {
            check_atlas(kind, size, AtlasRect { x: 0, y: 0, w: size, h: size }, data)?;
        }
        // Rendering and uploads both wait for their submission fence. Reuse
        // active slots and release overflow as soon as the frame shrinks.
        let k = kind as usize;
        while self.pages[k].len() > pages.len() {
            let texture = self.pages[k].pop().unwrap();
            unsafe { self.free_texture(texture) };
        }
        let mut snapshots = std::mem::take(&mut self.snapshots[k]);
        let result = snapshots.sync(pages, |i, data| {
            if i == self.pages[k].len() {
                let t = unsafe { self.make_texture(size, size, 1, format, self.sampler_edge, true)? };
                if let Err(e) = unsafe { self.upload_regions(t.image, 1, true, &[(0, 0, 0, size, size, data)]) } {
                    unsafe { self.free_texture(t) };
                    return Err(e);
                }
                self.pages[k].push(t);
                return Ok(());
            }
            let image = self.pages[k][i].image;
            // Full overwrite, so previous contents can always be discarded.
            unsafe { self.upload_regions(image, 1, true, &[(0, 0, 0, size, size, data)]) }
        });
        self.snapshots[k] = snapshots;
        result
    }

    unsafe fn create(opts: &BackendOptions, kinds: &[swapchain::WindowKind]) -> Result<VulkanBackend> {
        let entry = ash::Entry::load().map_err(|e| Error::Unavailable(format!("libvulkan: {e}")))?;
        let app = vk::ApplicationInfo::default().application_name(c"lithui").api_version(vk::API_VERSION_1_1);
        // LITH_UI_VK_VALIDATION=1: enable the validation layer when present (for development; CI's lavapipe has none)
        let want_validation = std::env::var("LITH_UI_VK_VALIDATION").map(|v| v == "1").unwrap_or(false);
        let validation = c"VK_LAYER_KHRONOS_validation";
        let mut layers: Vec<*const std::ffi::c_char> = Vec::new();
        if want_validation {
            let avail = entry.enumerate_instance_layer_properties().unwrap_or_default();
            if avail.iter().any(|l| CStr::from_ptr(l.layer_name.as_ptr()) == validation) {
                layers.push(validation.as_ptr());
            }
        }
        let (inst_exts, window_kinds) = swapchain::instance_extensions(&entry, kinds);
        let inst_ext_ptrs: Vec<_> = inst_exts.iter().map(|e| e.as_ptr()).collect();
        let instance = entry
            .create_instance(&vk::InstanceCreateInfo::default().application_info(&app).enabled_layer_names(&layers).enabled_extension_names(&inst_ext_ptrs), None)
            .map_err(|e| Error::Unavailable(format!("vkCreateInstance: {e}")))?;
        let pdevs = match instance.enumerate_physical_devices() {
            Ok(p) => p,
            Err(e) => {
                instance.destroy_instance(None);
                return Err(Error::Unavailable(format!("devices: {e}")));
            }
        };
        let mut pick = None;
        for pd in pdevs {
            let qf = instance.get_physical_device_queue_family_properties(pd);
            if let Some(i) = qf.iter().position(|q| q.queue_flags.contains(vk::QueueFlags::GRAPHICS)) {
                pick = Some((pd, i as u32));
                break;
            }
        }
        let Some((pdev, qfi)) = pick else {
            instance.destroy_instance(None);
            return Err(Error::Unavailable("no Vulkan device with a graphics queue".into()));
        };
        let props = instance.get_physical_device_properties(pdev);
        let device_name = CStr::from_ptr(props.device_name.as_ptr()).to_string_lossy().into_owned();
        let prio = [1.0f32];
        let qci = [vk::DeviceQueueCreateInfo::default().queue_family_index(qfi).queue_priorities(&prio)];
        let swapchain_ext = !window_kinds.is_empty() && swapchain::device_has_swapchain(&instance, pdev);
        let dev_exts = if swapchain_ext { vec![ash::khr::swapchain::NAME.as_ptr()] } else { Vec::new() };
        let device = match instance
            .create_device(pdev, &vk::DeviceCreateInfo::default().queue_create_infos(&qci).enabled_extension_names(&dev_exts), None)
            .map_err(dev_err("vkCreateDevice"))
        {
            Ok(d) => d,
            Err(e) => {
                instance.destroy_instance(None);
                return Err(e);
            }
        };
        let queue = device.get_device_queue(qfi, 0);
        let mem_props = instance.get_physical_device_memory_properties(pdev);

        // Build a VulkanBackend with null handles first: if any later step fails, Drop cleans up created handles, device and instance in reverse order.
        let null_tex = || Texture { image: vk::Image::null(), mem: vk::DeviceMemory::null(), view: vk::ImageView::null(), set: vk::DescriptorSet::null() };
        let mut me = VulkanBackend {
            entry,
            pdev,
            qfi,
            window_kinds,
            swapchain_ext,
            presenter: None,
            instance,
            device,
            queue,
            mem_props,
            device_name,
            max_edge: props.limits.max_image_dimension2_d.min(16384),
            retained: None,
            rp_main: vk::RenderPass::null(),
            rp_layer: vk::RenderPass::null(),
            rp_path: vk::RenderPass::null(),
            dsl_inst: vk::DescriptorSetLayout::null(),
            dsl_tex: vk::DescriptorSetLayout::null(),
            layout: vk::PipelineLayout::null(),
            pipelines: [vk::Pipeline::null(); Kind::COUNT],
            pipe_cov: vk::Pipeline::null(),
            modules: Vec::new(),
            sampler_edge: vk::Sampler::null(),
            sampler_border: vk::Sampler::null(),
            pool: vk::DescriptorPool::null(),
            inst: Vec::new(),
            main: RenderTarget { tex: null_tex(), fb: vk::Framebuffer::null() },
            mono: null_tex(),
            pages: Default::default(),
            snapshots: Default::default(),
            poly: null_tex(),
            path: RenderTarget { tex: null_tex(), fb: vk::Framebuffer::null() },
            path_size: 0,
            path_verts: None,
            mono_size: opts.mono_atlas,
            poly_size: opts.poly_atlas,
            images: HashMap::new(),
            reduced: HashMap::new(),
            external: HashMap::new(),
            layers: LayerPool::default(),
            cmd_pool: vk::CommandPool::null(),
            cmd: vk::CommandBuffer::null(),
            fence: vk::Fence::null(),
            staging: None,
            readback: None,
            width: opts.width,
            height: opts.height,
        };

        me.rp_main = make_render_pass(&me.device, COLOR_FORMAT, vk::ImageLayout::TRANSFER_SRC_OPTIMAL, vk::PipelineStageFlags::TRANSFER, vk::AccessFlags::TRANSFER_READ)?;
        me.rp_layer = make_render_pass(&me.device, COLOR_FORMAT, vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL, vk::PipelineStageFlags::FRAGMENT_SHADER, vk::AccessFlags::SHADER_READ)?;
        me.rp_path = make_render_pass(&me.device, PATH_FORMAT, vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL, vk::PipelineStageFlags::FRAGMENT_SHADER, vk::AccessFlags::SHADER_READ)?;

        let b_inst = [vk::DescriptorSetLayoutBinding::default()
            .binding(0)
            .descriptor_type(vk::DescriptorType::STORAGE_BUFFER)
            .descriptor_count(1)
            .stage_flags(vk::ShaderStageFlags::VERTEX | vk::ShaderStageFlags::FRAGMENT)];
        me.dsl_inst = me.device.create_descriptor_set_layout(&vk::DescriptorSetLayoutCreateInfo::default().bindings(&b_inst), None).map_err(dev_err("dsl"))?;
        let b_tex = [vk::DescriptorSetLayoutBinding::default()
            .binding(0)
            .descriptor_type(vk::DescriptorType::COMBINED_IMAGE_SAMPLER)
            .descriptor_count(1)
            .stage_flags(vk::ShaderStageFlags::FRAGMENT)];
        me.dsl_tex = me.device.create_descriptor_set_layout(&vk::DescriptorSetLayoutCreateInfo::default().bindings(&b_tex), None).map_err(dev_err("dsl"))?;
        // set 2: path mask atlas (composite.glsl reads the clip path coverage), bound once at the start of each pass
        let set_layouts = [me.dsl_inst, me.dsl_tex, me.dsl_tex];
        let pcr = [vk::PushConstantRange { stage_flags: vk::ShaderStageFlags::VERTEX | vk::ShaderStageFlags::FRAGMENT, offset: 0, size: 8 }];
        me.layout = me.device
            .create_pipeline_layout(&vk::PipelineLayoutCreateInfo::default().set_layouts(&set_layouts).push_constant_ranges(&pcr), None)
            .map_err(dev_err("pipeline layout"))?;

        for k in Kind::ALL {
            let (vs, fs) = match k {
                Kind::Quad => (shaders::QUAD_VS, shaders::QUAD_FS),
                Kind::Shadow => (shaders::SHADOW_VS, shaders::SHADOW_FS),
                Kind::Mono => (shaders::MONO_VS, shaders::MONO_FS),
                Kind::Poly => (shaders::POLY_VS, shaders::POLY_FS),
                Kind::Composite => (shaders::COMPOSITE_VS, shaders::COMPOSITE_FS),
                Kind::Path => (shaders::PATH_SPRITE_VS, shaders::PATH_SPRITE_FS),
            };
            let vm = make_module(&me.device, vs)?;
            me.modules.push(vm);
            let fm = make_module(&me.device, fs)?;
            me.modules.push(fm);
            me.pipelines[k as usize] = make_pipeline(&me.device, me.layout, me.rp_main, vm, fm, false)?;
        }
        me.pipe_cov = {
            let vm = make_module(&me.device, shaders::PATH_COV_VS)?;
            me.modules.push(vm);
            let fm = make_module(&me.device, shaders::PATH_COV_FS)?;
            me.modules.push(fm);
            make_pipeline(&me.device, me.layout, me.rp_path, vm, fm, true)?
        };

        me.sampler_edge = me.device
            .create_sampler(
                &vk::SamplerCreateInfo::default()
                    .mag_filter(vk::Filter::LINEAR)
                    .min_filter(vk::Filter::LINEAR)
                    .mipmap_mode(vk::SamplerMipmapMode::NEAREST)
                    .address_mode_u(vk::SamplerAddressMode::CLAMP_TO_EDGE)
                    .address_mode_v(vk::SamplerAddressMode::CLAMP_TO_EDGE)
                    .address_mode_w(vk::SamplerAddressMode::CLAMP_TO_EDGE)
                    .max_lod(image::MAX_LEVELS as f32),
                None,
            )
            .map_err(dev_err("sampler"))?;
        me.sampler_border = me.device
            .create_sampler(
                &vk::SamplerCreateInfo::default()
                    .mag_filter(vk::Filter::LINEAR)
                    .min_filter(vk::Filter::LINEAR)
                    .mipmap_mode(vk::SamplerMipmapMode::NEAREST)
                    .address_mode_u(vk::SamplerAddressMode::CLAMP_TO_BORDER)
                    .address_mode_v(vk::SamplerAddressMode::CLAMP_TO_BORDER)
                    .address_mode_w(vk::SamplerAddressMode::CLAMP_TO_BORDER)
                    .border_color(vk::BorderColor::FLOAT_TRANSPARENT_BLACK),
                None,
            )
            .map_err(dev_err("sampler"))?;

        // Textures alive at once: an image id has 16 bits of index, so the pool never refuses one the image table has taken.
        const TEXTURE_SETS: u32 = 1 << 16;
        let sizes = [
            vk::DescriptorPoolSize { ty: vk::DescriptorType::STORAGE_BUFFER, descriptor_count: 16 },
            vk::DescriptorPoolSize { ty: vk::DescriptorType::COMBINED_IMAGE_SAMPLER, descriptor_count: TEXTURE_SETS },
        ];
        me.pool = me.device
            .create_descriptor_pool(
                &vk::DescriptorPoolCreateInfo::default().flags(vk::DescriptorPoolCreateFlags::FREE_DESCRIPTOR_SET).max_sets(TEXTURE_SETS + 16).pool_sizes(&sizes),
                None,
            )
            .map_err(dev_err("descriptor pool"))?;

        me.cmd_pool = me.device
            .create_command_pool(&vk::CommandPoolCreateInfo::default().queue_family_index(qfi).flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER), None)
            .map_err(dev_err("command pool"))?;
        me.cmd = me.device
            .allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(me.cmd_pool).command_buffer_count(1))
            .map_err(dev_err("command buffer"))?[0];
        me.fence = me.device.create_fence(&vk::FenceCreateInfo::default(), None).map_err(dev_err("fence"))?;
        me.main = me.make_target(opts.width, opts.height, false)?;
        me.mono = me.make_texture(opts.mono_atlas, opts.mono_atlas, 1, vk::Format::R8_UNORM, me.sampler_edge, true)?;
        me.poly = me.make_texture(opts.poly_atlas, opts.poly_atlas, 1, vk::Format::B8G8R8A8_UNORM, me.sampler_edge, true)?;
        // Clear both atlases (only then do they have the SHADER_READ_ONLY layout)
        let (mi, pi) = (me.mono.image, me.poly.image);
        me.one_shot(|d, cmd| {
            for img in [mi, pi] {
                barrier(d, cmd, img, 1, vk::ImageLayout::UNDEFINED, vk::ImageLayout::TRANSFER_DST_OPTIMAL);
                let range = [color_range(1)];
                d.cmd_clear_color_image(cmd, img, vk::ImageLayout::TRANSFER_DST_OPTIMAL, &vk::ClearColorValue { float32: [0.0; 4] }, &range);
                barrier(d, cmd, img, 1, vk::ImageLayout::TRANSFER_DST_OPTIMAL, vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL);
            }
        })?;
        me.ensure_path_atlas(opts.path_atlas.max(1))?;
        for _ in Kind::ALL {
            let set = me.alloc_set(me.dsl_inst)?;
            let b = me.host_buffer(64 * 1024, vk::BufferUsageFlags::STORAGE_BUFFER)?;
            me.write_buffer_set(set, b.buf, b.size);
            me.inst.push((b, set));
        }
        Ok(me)
    }

    unsafe fn alloc(&self, req: vk::MemoryRequirements, want: vk::MemoryPropertyFlags) -> Result<vk::DeviceMemory> {
        let mp = &self.mem_props;
        let idx = (0..mp.memory_type_count)
            .find(|&i| req.memory_type_bits & (1 << i) != 0 && mp.memory_types[i as usize].property_flags.contains(want))
            .ok_or_else(|| Error::Device(format!("no memory type for flags {:#x}", want.as_raw())))?;
        let mem = self.device.allocate_memory(&vk::MemoryAllocateInfo::default().allocation_size(req.size).memory_type_index(idx), None).map_err(dev_err("vkAllocateMemory"))?;
        #[cfg(test)]
        ALLOCATED.set(ALLOCATED.get() + 1);
        Ok(mem)
    }

    unsafe fn host_buffer(&self, size: u64, usage: vk::BufferUsageFlags) -> Result<HostBuf> {
        let d = &self.device;
        let buf = d.create_buffer(&vk::BufferCreateInfo::default().size(size).usage(usage), None).map_err(dev_err("buffer"))?;
        let mut b = HostBuf { buf, mem: vk::DeviceMemory::null(), ptr: std::ptr::null_mut(), size };
        match self.map_buffer(&mut b) {
            Ok(()) => Ok(b),
            Err(e) => {
                self.free_buffer(b);
                Err(e)
            }
        }
    }

    unsafe fn map_buffer(&self, b: &mut HostBuf) -> Result<()> {
        let d = &self.device;
        b.mem = self.alloc(d.get_buffer_memory_requirements(b.buf), vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT)?;
        d.bind_buffer_memory(b.buf, b.mem, 0).map_err(dev_err("bind buffer"))?;
        granted("map")?;
        b.ptr = d.map_memory(b.mem, 0, b.size, vk::MemoryMapFlags::empty()).map_err(dev_err("map"))? as *mut u8;
        Ok(())
    }

    unsafe fn free_buffer(&self, b: HostBuf) {
        if !b.ptr.is_null() { self.device.unmap_memory(b.mem); }
        self.device.destroy_buffer(b.buf, None);
        free_memory(&self.device, b.mem);
    }

    unsafe fn alloc_set(&self, dsl: vk::DescriptorSetLayout) -> Result<vk::DescriptorSet> {
        let l = [dsl];
        #[cfg(test)]
        if dsl == self.dsl_inst { granted("instance descriptor")?; }
        granted("descriptor set")?;
        Ok(self.device.allocate_descriptor_sets(&vk::DescriptorSetAllocateInfo::default().descriptor_pool(self.pool).set_layouts(&l)).map_err(dev_err("descriptor set"))?[0])
    }

    unsafe fn write_buffer_set(&self, set: vk::DescriptorSet, buf: vk::Buffer, size: u64) {
        let bi = [vk::DescriptorBufferInfo { buffer: buf, offset: 0, range: size }];
        let w = [vk::WriteDescriptorSet::default().dst_set(set).dst_binding(0).descriptor_type(vk::DescriptorType::STORAGE_BUFFER).buffer_info(&bi)];
        self.device.update_descriptor_sets(&w, &[]);
    }

    /// A sampled texture (also a render target with `attachment`). Its descriptor set has `sampler` bound.
    unsafe fn make_texture(&self, w: u32, h: u32, levels: u32, format: vk::Format, sampler: vk::Sampler, transfer_dst: bool) -> Result<Texture> {
        self.make_image(w, h, levels, format, sampler, vk::ImageUsageFlags::SAMPLED | if transfer_dst { vk::ImageUsageFlags::TRANSFER_DST } else { vk::ImageUsageFlags::empty() })
    }

    unsafe fn make_image(&self, w: u32, h: u32, levels: u32, format: vk::Format, sampler: vk::Sampler, usage: vk::ImageUsageFlags) -> Result<Texture> {
        let d = &self.device;
        let image = d
            .create_image(
                &vk::ImageCreateInfo::default()
                    .image_type(vk::ImageType::TYPE_2D)
                    .format(format)
                    .extent(vk::Extent3D { width: w, height: h, depth: 1 })
                    .mip_levels(levels)
                    .array_layers(1)
                    .samples(vk::SampleCountFlags::TYPE_1)
                    .tiling(vk::ImageTiling::OPTIMAL)
                    .usage(usage),
                None,
            )
            .map_err(dev_err("vkCreateImage"))?;
        let mut t = Texture { image, ..Default::default() };
        match self.fill_texture(&mut t, levels, format, sampler, usage) {
            Ok(()) => Ok(t),
            Err(e) => {
                self.free_texture(t);
                Err(e)
            }
        }
    }

    /// The memory, the view and, for one that is sampled, the descriptors of the image of `t`.
    unsafe fn fill_texture(&self, t: &mut Texture, levels: u32, format: vk::Format, sampler: vk::Sampler, usage: vk::ImageUsageFlags) -> Result<()> {
        let d = &self.device;
        t.mem = self.alloc(d.get_image_memory_requirements(t.image), vk::MemoryPropertyFlags::DEVICE_LOCAL)?;
        d.bind_image_memory(t.image, t.mem, 0).map_err(dev_err("bind image"))?;
        t.view = d
            .create_image_view(&vk::ImageViewCreateInfo::default().image(t.image).view_type(vk::ImageViewType::TYPE_2D).format(format).subresource_range(color_range(levels)), None)
            .map_err(dev_err("image view"))?;
        if usage.contains(vk::ImageUsageFlags::SAMPLED) {
            t.set = self.alloc_set(self.dsl_tex)?;
            let ii = [vk::DescriptorImageInfo { sampler, image_view: t.view, image_layout: vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL }];
            let wr = [vk::WriteDescriptorSet::default().dst_set(t.set).dst_binding(0).descriptor_type(vk::DescriptorType::COMBINED_IMAGE_SAMPLER).image_info(&ii)];
            d.update_descriptor_sets(&wr, &[]);
        }
        Ok(())
    }

    /// `tex` as the target of the render pass `rp`.
    unsafe fn attach(&self, tex: Texture, rp: vk::RenderPass, w: u32, h: u32) -> Result<RenderTarget> {
        let views = [tex.view];
        let info = vk::FramebufferCreateInfo::default().render_pass(rp).attachments(&views).width(w).height(h).layers(1);
        match granted("framebuffer").and_then(|()| self.device.create_framebuffer(&info, None).map_err(dev_err("framebuffer"))) {
            Ok(fb) => Ok(RenderTarget { tex, fb }),
            Err(e) => {
                self.free_texture(tex);
                Err(e)
            }
        }
    }

    unsafe fn free_texture(&self, t: Texture) {
        if t.set != vk::DescriptorSet::null() {
            let _ = self.device.free_descriptor_sets(self.pool, &[t.set]);
        }
        self.device.destroy_image_view(t.view, None);
        self.device.destroy_image(t.image, None);
        free_memory(&self.device, t.mem);
    }

    /// Render target: the main target (TRANSFER_SRC for readback) or a layer (sampled later: SAMPLED + transparent border sampler).
    unsafe fn make_target(&self, w: u32, h: u32, layer: bool) -> Result<RenderTarget> {
        let usage = vk::ImageUsageFlags::COLOR_ATTACHMENT | if layer { vk::ImageUsageFlags::SAMPLED } else { vk::ImageUsageFlags::TRANSFER_SRC };
        let tex = self.make_image(w, h, 1, COLOR_FORMAT, self.sampler_border, usage)?;
        self.attach(tex, if layer { self.rp_layer } else { self.rp_main }, w, h)
    }

    unsafe fn free_target(&self, rt: RenderTarget) {
        free_target_parts(&self.device, self.pool, rt);
    }

    /// Path mask atlas at least `need` texels square (power of two): rebuilt when too small (the previous frame's fence was waited on, so nobody uses the old one). The new image is cleared and put in SHADER_READ_ONLY
    /// (the layout the descriptor set requires; the mask pass clears from UNDEFINED every frame).
    unsafe fn ensure_path_atlas(&mut self, need: u32) -> Result<()> {
        if need <= self.path_size {
            return Ok(());
        }
        let side = need.next_power_of_two();
        let usage = vk::ImageUsageFlags::COLOR_ATTACHMENT | vk::ImageUsageFlags::SAMPLED | vk::ImageUsageFlags::TRANSFER_DST;
        let tex = self.make_image(side, side, 1, PATH_FORMAT, self.sampler_edge, usage)?;
        let made = self.attach(tex, self.rp_path, side, side)?;
        let img = made.tex.image;
        if let Err(e) = granted("path clear").and_then(|()| {
            self.one_shot(|d, cmd| {
                barrier(d, cmd, img, 1, vk::ImageLayout::UNDEFINED, vk::ImageLayout::TRANSFER_DST_OPTIMAL);
                let range = [color_range(1)];
                d.cmd_clear_color_image(cmd, img, vk::ImageLayout::TRANSFER_DST_OPTIMAL, &vk::ClearColorValue { float32: [0.0; 4] }, &range);
                barrier(d, cmd, img, 1, vk::ImageLayout::TRANSFER_DST_OPTIMAL, vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL);
            })
        }) {
            self.free_target(made);
            return Err(e);
        }
        let old = std::mem::replace(&mut self.path, made);
        if old.fb != vk::Framebuffer::null() {
            self.free_target(old);
        }
        self.path_size = side;
        Ok(())
    }

    /// Mask pass vertices: copied into the host-visible vertex buffer (doubled when too small)
    unsafe fn upload_cover_vertices(&mut self, v: &[CoverVertex]) -> Result<()> {
        let bytes = as_bytes(v);
        let need = bytes.len() as u64;
        if self.path_verts.as_ref().map(|b| b.size < need).unwrap_or(true) {
            if let Some(b) = self.path_verts.take() {
                self.free_buffer(b);
            }
            self.path_verts = Some(self.host_buffer(need.next_power_of_two().max(64 * 1024), vk::BufferUsageFlags::VERTEX_BUFFER)?);
        }
        let b = self.path_verts.as_ref().unwrap();
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), b.ptr, bytes.len());
        Ok(())
    }

    /// Records some commands, submits, waits (for uploads and readback).
    unsafe fn one_shot(&self, f: impl FnOnce(&ash::Device, vk::CommandBuffer)) -> Result<()> {
        let d = &self.device;
        d.reset_command_buffer(self.cmd, vk::CommandBufferResetFlags::empty()).map_err(dev_err("reset"))?;
        d.begin_command_buffer(self.cmd, &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT)).map_err(dev_err("begin"))?;
        f(d, self.cmd);
        d.end_command_buffer(self.cmd).map_err(dev_err("end"))?;
        self.submit_wait()
    }

    unsafe fn submit_wait(&self) -> Result<()> {
        let d = &self.device;
        let cmds = [self.cmd];
        d.queue_submit(self.queue, &[vk::SubmitInfo::default().command_buffers(&cmds)], self.fence).map_err(dev_err("vkQueueSubmit"))?;
        d.wait_for_fences(&[self.fence], true, u64::MAX).map_err(dev_err("vkWaitForFences"))?;
        d.reset_fences(&[self.fence]).map_err(dev_err("reset fence"))?;
        Ok(())
    }

    unsafe fn ensure_staging(&mut self, n: u64) -> Result<()> {
        if self.staging.as_ref().map(|b| b.size >= n).unwrap_or(false) {
            return Ok(());
        }
        if let Some(b) = self.staging.take() {
            self.free_buffer(b);
        }
        self.staging = Some(self.host_buffer(n.next_power_of_two().max(64 * 1024), vk::BufferUsageFlags::TRANSFER_SRC)?);
        Ok(())
    }

    /// Copies regions (each: mip level, x, y, w, h, bytes) through a staging buffer into a texture; with `fresh` the texture starts from UNDEFINED (a new image).
    unsafe fn upload_regions(&mut self, image: vk::Image, levels: u32, fresh: bool, regions: &[(u32, u32, u32, u32, u32, &[u8])]) -> Result<()> {
        let total: u64 = regions.iter().map(|r| (r.5.len() as u64 + 15) & !15).sum();
        self.ensure_staging(total)?;
        let st = self.staging.as_ref().unwrap();
        let (sbuf, sptr) = (st.buf, st.ptr);
        let mut copies = Vec::new();
        let mut off = 0u64;
        for &(level, x, y, w, h, bytes) in regions {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), sptr.add(off as usize), bytes.len());
            copies.push(vk::BufferImageCopy {
                buffer_offset: off,
                buffer_row_length: 0,
                buffer_image_height: 0,
                image_subresource: vk::ImageSubresourceLayers { aspect_mask: vk::ImageAspectFlags::COLOR, mip_level: level, base_array_layer: 0, layer_count: 1 },
                image_offset: vk::Offset3D { x: x as i32, y: y as i32, z: 0 },
                image_extent: vk::Extent3D { width: w, height: h, depth: 1 },
            });
            off += (bytes.len() as u64 + 15) & !15;
        }
        self.one_shot(|d, cmd| {
            let from = if fresh { vk::ImageLayout::UNDEFINED } else { vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL };
            barrier(d, cmd, image, levels, from, vk::ImageLayout::TRANSFER_DST_OPTIMAL);
            d.cmd_copy_buffer_to_image(cmd, sbuf, image, vk::ImageLayout::TRANSFER_DST_OPTIMAL, &copies);
            barrier(d, cmd, image, levels, vk::ImageLayout::TRANSFER_DST_OPTIMAL, vk::ImageLayout::SHADER_READ_ONLY_OPTIMAL);
        })
    }

    /// The n-th layer of this frame: finds a free one of the same size in the pool, else evicts by LRU and creates one.
    unsafe fn take_layer(&mut self, w: u32, h: u32) -> Result<usize> {
        if let Some(i) = self.layers.acquire(w, h) {
            return Ok(i);
        }
        let (device, pool) = (&self.device, self.pool);
        self.layers.evict_for_insert(w, h, |rt| free_target_parts(device, pool, rt));
        let rt = self.make_target(w, h, true)?;
        Ok(self.layers.insert(w, h, rt))
    }

    pub fn layer_pool_stats(&self) -> (usize, u64) {
        (self.layers.len(), self.layers.total_bytes())
    }

    unsafe fn render_scene(&mut self, scene: &Scene, damage: Option<crate::math::PixRect>) -> Result<FrameStats> {
        let t0 = Instant::now();
        if (scene.width, scene.height) != (self.width, self.height) {
            return Err(Error::Invalid(format!("scene {}×{} on target {}×{}", scene.width, scene.height, self.width, self.height)));
        }
        let turned = (!self.reduced.is_empty()).then(|| draw_reduced(scene, &self.reduced));
        let scene = turned.as_ref().unwrap_or(scene);
        // 1. Instances: one array per kind (passes in order); record where each pass starts
        let (bases, bytes) = scene.pack_instances();
        for k in 0..Kind::COUNT {
            let need = bytes[k].len() as u64;
            if need > self.inst[k].0.size {
                let nb = self.host_buffer(need.next_power_of_two(), vk::BufferUsageFlags::STORAGE_BUFFER)?;
                let set = self.inst[k].1;
                self.write_buffer_set(set, nb.buf, nb.size);
                let old = std::mem::replace(&mut self.inst[k].0, nb);
                self.free_buffer(old);
            }
            std::ptr::copy_nonoverlapping(bytes[k].as_ptr(), self.inst[k].0.ptr, bytes[k].len());
        }
        // Atlas and vertices of the mask pass (one_shot uses self.cmd, so before recording this frame's commands)
        if !scene.covers.is_empty() {
            self.ensure_path_atlas(scene.path_atlas_extent())?;
            self.upload_cover_vertices(&scene.cover_vertices)?;
        }
        // 2. Layer targets
        self.layers.begin_frame();
        let mut layer_slot: HashMap<u32, usize> = HashMap::new();
        for p in &scene.passes {
            if let Target::Layer { index, width, height } = p.target() {
                let s = self.take_layer(width, height)?;
                layer_slot.insert(index, s);
            }
        }
        // 3. Record commands
        let d = &self.device;
        let cmd = self.cmd;
        d.reset_command_buffer(cmd, vk::CommandBufferResetFlags::empty()).map_err(dev_err("reset"))?;
        d.begin_command_buffer(cmd, &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT)).map_err(dev_err("begin"))?;
        let mut stats = FrameStats::default();
        // Mask pass: before all passes; cleared whole, each item scissored to its region
        if !scene.covers.is_empty() {
            let side = self.path_size;
            let area = vk::Rect2D { offset: vk::Offset2D { x: 0, y: 0 }, extent: vk::Extent2D { width: side, height: side } };
            let cv = [vk::ClearValue { color: vk::ClearColorValue { float32: [0.0; 4] } }];
            d.cmd_begin_render_pass(cmd, &vk::RenderPassBeginInfo::default().render_pass(self.rp_path).framebuffer(self.path.fb).render_area(area).clear_values(&cv), vk::SubpassContents::INLINE);
            d.cmd_set_viewport(cmd, 0, &[vk::Viewport { x: 0.0, y: 0.0, width: side as f32, height: side as f32, min_depth: 0.0, max_depth: 1.0 }]);
            d.cmd_bind_pipeline(cmd, vk::PipelineBindPoint::GRAPHICS, self.pipe_cov);
            let vp = [side as f32, side as f32];
            d.cmd_push_constants(cmd, self.layout, vk::ShaderStageFlags::VERTEX | vk::ShaderStageFlags::FRAGMENT, 0, as_bytes(&vp));
            d.cmd_bind_vertex_buffers(cmd, 0, &[self.path_verts.as_ref().unwrap().buf], &[0]);
            for c in &scene.covers {
                let t = c.tile;
                if c.count < 3 || t.w == 0 || t.h == 0 || t.x + t.w > side || t.y + t.h > side {
                    continue;
                }
                d.cmd_set_scissor(cmd, 0, &[vk::Rect2D { offset: vk::Offset2D { x: t.x as i32, y: t.y as i32 }, extent: vk::Extent2D { width: t.w, height: t.h } }]);
                d.cmd_draw(cmd, c.count, 1, c.first, 0);
            }
            d.cmd_end_render_pass(cmd);
        }
        for (pi, p) in scene.passes.iter().enumerate() {
            let (rp, fb, w, h, clear) = match p.target() {
                Target::Main => (self.rp_main, self.main.fb, self.width, self.height, scene.clear),
                Target::Layer { index, width, height } => (self.rp_layer, self.layers.get(layer_slot[&index]).fb, width, height, Rgba::TRANSPARENT),
            };
            // Full redraws discard the old image, including the first frame
            // after resize. Partial draws start in the last present layout.
            if p.target() == Target::Main && damage.is_none() {
                barrier(d, cmd, self.main.tex.image, 1, vk::ImageLayout::UNDEFINED, vk::ImageLayout::TRANSFER_SRC_OPTIMAL);
            }
            let area = match damage {
                Some(r) => vk::Rect2D {
                    offset: vk::Offset2D { x: r.x0, y: r.y0 },
                    extent: vk::Extent2D { width: (r.x1 - r.x0) as u32, height: (r.y1 - r.y0) as u32 },
                },
                None => vk::Rect2D { offset: vk::Offset2D::default(), extent: vk::Extent2D { width: w, height: h } },
            };
            let cv = [vk::ClearValue { color: vk::ClearColorValue { float32: [clear.r, clear.g, clear.b, clear.a] } }];
            d.cmd_begin_render_pass(cmd, &vk::RenderPassBeginInfo::default().render_pass(rp).framebuffer(fb).render_area(area).clear_values(&cv), vk::SubpassContents::INLINE);
            d.cmd_set_viewport(cmd, 0, &[vk::Viewport { x: 0.0, y: 0.0, width: w as f32, height: h as f32, min_depth: 0.0, max_depth: 1.0 }]);
            d.cmd_set_scissor(cmd, 0, &[area]);
            let vp = [w as f32, h as f32];
            d.cmd_push_constants(cmd, self.layout, vk::ShaderStageFlags::VERTEX | vk::ShaderStageFlags::FRAGMENT, 0, as_bytes(&vp));
            let mut bound: Option<Kind> = None;
            let mut bound_tex = vk::DescriptorSet::null();
            // clipPath coverage (set 2 of composite.glsl); without a path atlas this frame has no clipped layers either
            if self.path.tex.set != vk::DescriptorSet::null() {
                d.cmd_bind_descriptor_sets(cmd, vk::PipelineBindPoint::GRAPHICS, self.layout, 2, &[self.path.tex.set], &[]);
            }
            for b in &p.batches {
                let k = b.kind as usize;
                if bound != Some(b.kind) {
                    d.cmd_bind_pipeline(cmd, vk::PipelineBindPoint::GRAPHICS, self.pipelines[k]);
                    d.cmd_bind_descriptor_sets(cmd, vk::PipelineBindPoint::GRAPHICS, self.layout, 0, &[self.inst[k].1], &[]);
                    bound = Some(b.kind);
                }
                let set = match b.texture {
                    TextureId::MonoPage(i) => page_set(&self.pages, AtlasKind::Mono, i)?,
                    TextureId::PolyPage(i) => page_set(&self.pages, AtlasKind::Poly, i)?,
                    TextureId::External(slot) => match self.external.get(&slot) {
                        Some((t, _)) => t.set,
                        None => continue, // no frame yet
                    },
                    TextureId::DestinationOut =>
                        return Err(Error::Invalid("Darwin slots require Metal".into())),
                    TextureId::None => vk::DescriptorSet::null(),
                    TextureId::MonoAtlas => self.mono.set,
                    TextureId::PolyAtlas => self.poly.set,
                    TextureId::Image(id) => match self.images.get(&id) {
                        Some(t) => t.set,
                        None => continue, // no such image: not drawn (like the CPU reference)
                    },
                    TextureId::Layer(i) => self.layers.get(layer_slot[&i]).tex.set,
                    TextureId::PathAtlas => self.path.tex.set,
                };
                if set != vk::DescriptorSet::null() && set != bound_tex {
                    d.cmd_bind_descriptor_sets(cmd, vk::PipelineBindPoint::GRAPHICS, self.layout, 1, &[set], &[]);
                    bound_tex = set;
                }
                d.cmd_draw(cmd, 4, b.count, 0, bases[pi][k] + b.start);
                stats.batches += 1;
                stats.instances += b.count;
            }
            d.cmd_end_render_pass(cmd);
            stats.passes += 1;
        }
        d.end_command_buffer(cmd).map_err(dev_err("end"))?;
        self.submit_wait()?;
        let (device, pool) = (&self.device, self.pool);
        self.layers.evict_idle(|rt| free_target_parts(device, pool, rt));
        stats.micros = t0.elapsed().as_micros() as u64;
        Ok(stats)
    }
}

unsafe fn free_target_parts(device: &ash::Device, pool: vk::DescriptorPool, rt: RenderTarget) {
    device.destroy_framebuffer(rt.fb, None);
    if rt.tex.set != vk::DescriptorSet::null() {
        let _ = device.free_descriptor_sets(pool, &[rt.tex.set]);
    }
    device.destroy_image_view(rt.tex.view, None);
    device.destroy_image(rt.tex.image, None);
    free_memory(device, rt.tex.mem);
}

unsafe fn make_module(d: &ash::Device, spv: &[u8]) -> Result<vk::ShaderModule> {
    let code: Vec<u32> = spv.as_chunks::<4>().0.iter().map(|c| u32::from_le_bytes(*c)).collect();
    d.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&code), None).map_err(dev_err("shader module"))
}

/// A render pass with one color attachment (`format`): clears the render area at start, transitions to `final_layout` at end, and makes the writes visible to the later `dst` stage.
unsafe fn make_render_pass(d: &ash::Device, format: vk::Format, final_layout: vk::ImageLayout, dst_stage: vk::PipelineStageFlags, dst_access: vk::AccessFlags) -> Result<vk::RenderPass> {
    let att = [vk::AttachmentDescription::default()
        .format(format)
        .samples(vk::SampleCountFlags::TYPE_1)
        .load_op(vk::AttachmentLoadOp::CLEAR)
        .store_op(vk::AttachmentStoreOp::STORE)
        .stencil_load_op(vk::AttachmentLoadOp::DONT_CARE)
        .stencil_store_op(vk::AttachmentStoreOp::DONT_CARE)
        .initial_layout(if final_layout == vk::ImageLayout::TRANSFER_SRC_OPTIMAL { final_layout } else { vk::ImageLayout::UNDEFINED })
        .final_layout(final_layout)];
    let cref = [vk::AttachmentReference { attachment: 0, layout: vk::ImageLayout::COLOR_ATTACHMENT_OPTIMAL }];
    let sub = [vk::SubpassDescription::default().pipeline_bind_point(vk::PipelineBindPoint::GRAPHICS).color_attachments(&cref)];
    let deps = [
        // Write only after the previous frame's reads (sampling / copy) of this image are done
        vk::SubpassDependency {
            src_subpass: vk::SUBPASS_EXTERNAL,
            dst_subpass: 0,
            src_stage_mask: vk::PipelineStageFlags::FRAGMENT_SHADER | vk::PipelineStageFlags::TRANSFER | vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT,
            dst_stage_mask: vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT,
            src_access_mask: vk::AccessFlags::empty(),
            dst_access_mask: vk::AccessFlags::COLOR_ATTACHMENT_WRITE,
            dependency_flags: vk::DependencyFlags::empty(),
        },
        vk::SubpassDependency {
            src_subpass: 0,
            dst_subpass: vk::SUBPASS_EXTERNAL,
            src_stage_mask: vk::PipelineStageFlags::COLOR_ATTACHMENT_OUTPUT,
            dst_stage_mask: dst_stage,
            src_access_mask: vk::AccessFlags::COLOR_ATTACHMENT_WRITE,
            dst_access_mask: dst_access,
            dependency_flags: vk::DependencyFlags::empty(),
        },
    ];
    d.create_render_pass(&vk::RenderPassCreateInfo::default().attachments(&att).subpasses(&sub).dependencies(&deps), None).map_err(dev_err("render pass"))
}

/// Primitive pipeline: no vertex input, instances from a storage buffer, premultiplied source-over. `cover` is the mask pass pipeline: vertex input = `CoverVertex` (48 bytes),
/// triangle list, R8 attachment, dst = max(dst, src)
unsafe fn make_pipeline(d: &ash::Device, layout: vk::PipelineLayout, rp: vk::RenderPass, vs: vk::ShaderModule, fs: vk::ShaderModule, cover: bool) -> Result<vk::Pipeline> {
    let stages = [
        vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::VERTEX).module(vs).name(c"main"),
        vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::FRAGMENT).module(fs).name(c"main"),
    ];
    let bind = [vk::VertexInputBindingDescription { binding: 0, stride: std::mem::size_of::<CoverVertex>() as u32, input_rate: vk::VertexInputRate::VERTEX }];
    // CoverVertex: x y | d0 d1 d2 | kind | seg[4] | hair | pad (offsets in bytes)
    let attr = [(vk::Format::R32G32_SFLOAT, 0), (vk::Format::R32G32B32_SFLOAT, 8), (vk::Format::R32_SFLOAT, 20), (vk::Format::R32G32B32A32_SFLOAT, 24), (vk::Format::R32_SFLOAT, 40)];
    let attr: [_; 5] = std::array::from_fn(|i| vk::VertexInputAttributeDescription { location: i as u32, binding: 0, format: attr[i].0, offset: attr[i].1 });
    let mut vi = vk::PipelineVertexInputStateCreateInfo::default();
    if cover {
        vi = vi.vertex_binding_descriptions(&bind).vertex_attribute_descriptions(&attr);
    }
    let (topology, dst, op, channels) = if cover {
        (vk::PrimitiveTopology::TRIANGLE_LIST, vk::BlendFactor::ONE, vk::BlendOp::MAX, vk::ColorComponentFlags::R)
    } else {
        (vk::PrimitiveTopology::TRIANGLE_STRIP, vk::BlendFactor::ONE_MINUS_SRC_ALPHA, vk::BlendOp::ADD, vk::ColorComponentFlags::RGBA)
    };
    let ia = vk::PipelineInputAssemblyStateCreateInfo::default().topology(topology);
    let vp = vk::PipelineViewportStateCreateInfo::default().viewport_count(1).scissor_count(1);
    let rs = vk::PipelineRasterizationStateCreateInfo::default().polygon_mode(vk::PolygonMode::FILL).cull_mode(vk::CullModeFlags::NONE).line_width(1.0);
    let ms = vk::PipelineMultisampleStateCreateInfo::default().rasterization_samples(vk::SampleCountFlags::TYPE_1);
    let blend = [vk::PipelineColorBlendAttachmentState::default()
        .blend_enable(true)
        .src_color_blend_factor(vk::BlendFactor::ONE)
        .dst_color_blend_factor(dst)
        .color_blend_op(op)
        .src_alpha_blend_factor(vk::BlendFactor::ONE)
        .dst_alpha_blend_factor(dst)
        .alpha_blend_op(op)
        .color_write_mask(channels)];
    let cb = vk::PipelineColorBlendStateCreateInfo::default().attachments(&blend);
    let dynamic = [vk::DynamicState::VIEWPORT, vk::DynamicState::SCISSOR];
    let ds = vk::PipelineDynamicStateCreateInfo::default().dynamic_states(&dynamic);
    let ci = [vk::GraphicsPipelineCreateInfo::default()
        .stages(&stages)
        .vertex_input_state(&vi)
        .input_assembly_state(&ia)
        .viewport_state(&vp)
        .rasterization_state(&rs)
        .multisample_state(&ms)
        .color_blend_state(&cb)
        .dynamic_state(&ds)
        .layout(layout)
        .render_pass(rp)];
    d.create_graphics_pipelines(vk::PipelineCache::null(), &ci, None).map_err(|(_, e)| Error::Device(format!("pipeline: {e}"))).and_then(|v| {
        let p = v[0];
        if let Err(e) = granted("pipeline") {
            d.destroy_pipeline(p, None);
            return Err(e);
        }
        Ok(p)
    })
}

fn color_range(levels: u32) -> vk::ImageSubresourceRange {
    vk::ImageSubresourceRange { aspect_mask: vk::ImageAspectFlags::COLOR, base_mip_level: 0, level_count: levels, base_array_layer: 0, layer_count: 1 }
}

/// Layout transition (for uploads and clears; everything via ALL_COMMANDS, the cost does not matter in one-shot commands).
unsafe fn barrier(d: &ash::Device, cmd: vk::CommandBuffer, image: vk::Image, levels: u32, from: vk::ImageLayout, to: vk::ImageLayout) {
    let b = [vk::ImageMemoryBarrier::default()
        .src_access_mask(vk::AccessFlags::MEMORY_WRITE | vk::AccessFlags::MEMORY_READ)
        .dst_access_mask(vk::AccessFlags::MEMORY_WRITE | vk::AccessFlags::MEMORY_READ)
        .old_layout(from)
        .new_layout(to)
        .src_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .dst_queue_family_index(vk::QUEUE_FAMILY_IGNORED)
        .image(image)
        .subresource_range(color_range(levels))];
    d.cmd_pipeline_barrier(cmd, vk::PipelineStageFlags::ALL_COMMANDS, vk::PipelineStageFlags::ALL_COMMANDS, vk::DependencyFlags::empty(), &[], &[], &b);
}

impl Backend for VulkanBackend {
    fn name(&self) -> String {
        format!("vulkan ({})", self.device_name)
    }

    fn resize(&mut self, width: u32, height: u32) -> Result<()> {
        // Outside every back end's range the caller is wrong; past only this device's it goes on without the device.
        if !(1..=16384).contains(&width) || !(1..=16384).contains(&height) {
            return Err(Error::Invalid(format!("target size {width}×{height}")));
        }
        if width.max(height) > self.max_edge {
            return Err(Error::Device(format!("target {width}×{height} is longer than the device's {}", self.max_edge)));
        }
        unsafe {
            self.device.device_wait_idle().map_err(dev_err("idle"))?;
            let nt = self.make_target(width, height, false)?;
            self.retained = None;
            let old = std::mem::replace(&mut self.main, nt);
            self.free_target(old);
            if let Some(b) = self.readback.take() {
                self.free_buffer(b);
            }
        }
        self.width = width;
        self.height = height;
        Ok(())
    }

    fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn update_atlas(&mut self, kind: AtlasKind, rect: AtlasRect, bytes: &[u8]) -> Result<()> {
        let (size, image) = match kind {
            AtlasKind::Mono => (self.mono_size, self.mono.image),
            AtlasKind::Poly => (self.poly_size, self.poly.image),
        };
        check_atlas(kind, size, rect, bytes)?;
        if rect.w == 0 || rect.h == 0 {
            return Ok(());
        }
        unsafe { self.upload_regions(image, 1, false, &[(0, rect.x, rect.y, rect.w, rect.h, bytes)]) }
    }

    fn upload_image(&mut self, id: u32, width: u32, height: u32, rgba: &[u8]) -> Result<()> {
        check_image_bytes(id, width, height, rgba)?;
        let mut levels = image::mip_chain(width, height, rgba);
        // A picture longer than the device takes is held from the first level that fits; `draw_reduced` turns sprites to it.
        let fits = levels.iter().position(|l| l.width.max(l.height) <= self.max_edge);
        let skip = fits.unwrap_or(0) as u32;
        levels.drain(..skip as usize);
        unsafe {
            if fits.is_none() {
                self.release_image(id);
                // Only this one is left out: the caller counts it as uploaded, so this is said once.
                eprintln!("lith: lapis: image {id}: {width}×{height} is longer than the device's {}, not drawn", self.max_edge);
                return Ok(());
            }
            let tex = self.make_texture(levels[0].width, levels[0].height, levels.len() as u32, COLOR_FORMAT, self.sampler_edge, true)?;
            let regions: Vec<_> = levels.iter().enumerate().map(|(i, l)| (i as u32, 0, 0, l.width, l.height, &l.rgba[..])).collect();
            if let Err(e) = self.upload_regions(tex.image, levels.len() as u32, true, &regions) {
                self.free_texture(tex);
                return Err(e);
            }
            if let Some(old) = self.images.insert(id, tex) {
                let _ = self.device.device_wait_idle();
                self.free_texture(old);
            }
            if skip > 0 {
                self.reduced.insert(id, (width, height, skip));
            } else {
                self.reduced.remove(&id);
            }
            Ok(())
        }
    }

    fn release_image(&mut self, id: u32) {
        self.reduced.remove(&id);
        if let Some(t) = self.images.remove(&id) {
            unsafe {
                let _ = self.device.device_wait_idle();
                self.free_texture(t);
            }
        }
    }

    fn upload_external(&mut self, slot: u32, width: u32, height: u32, rgba: &[u8]) -> Result<()> {
        check_external(slot, width, height, rgba)?;
        let same_size = self.external.get(&slot).filter(|(_, size)| *size == (width, height)).map(|(t, _)| t.image);
        match same_size {
            Some(image) => unsafe { self.upload_regions(image, 1, true, &[(0, 0, 0, width, height, rgba)]) },
            None => unsafe {
                let t = self.make_texture(width, height, 1, COLOR_FORMAT, self.sampler_edge, true)?;
                if let Err(e) = self.upload_regions(t.image, 1, true, &[(0, 0, 0, width, height, rgba)]) {
                    self.free_texture(t);
                    return Err(e);
                }
                if let Some((old, _)) = self.external.insert(slot, (t, (width, height))) {
                    let _ = self.device.device_wait_idle();
                    self.free_texture(old);
                }
                Ok(())
            },
        }
    }

    fn release_external(&mut self, slot: u32) {
        if let Some((t, _)) = self.external.remove(&slot) {
            unsafe {
                let _ = self.device.device_wait_idle();
                self.free_texture(t);
            }
        }
    }

    fn render(&mut self, scene: &Scene) -> Result<FrameStats> {
        let mut previous = self.retained.take();
        let Some(quads) = retained::independent(scene).filter(|_| (scene.width, scene.height) == self.size()) else {
            return unsafe { self.render_scene(scene, None) };
        };
        let damage = previous.as_ref().and_then(|r| r.damage(scene, quads, 1.));
        let stats = match damage {
            Some(r) if r.is_empty() => FrameStats::default(),
            Some(r) => unsafe { self.render_scene(&retained::replay(scene, quads, r), Some(r))? },
            None => unsafe { self.render_scene(scene, None)? },
        };
        previous.get_or_insert_default().remember(scene.clear, quads);
        self.retained = previous;
        Ok(stats)
    }

    fn read_back(&mut self) -> Result<Vec<u8>> {
        let n = checked_byte_len(self.width, self.height, 4)
            .ok_or_else(|| Error::Invalid(format!("target size {}×{}", self.width, self.height)))? as u64;
        unsafe {
            if self.readback.as_ref().map(|b| b.size < n).unwrap_or(true) {
                if let Some(b) = self.readback.take() {
                    self.free_buffer(b);
                }
                self.readback = Some(self.host_buffer(n, vk::BufferUsageFlags::TRANSFER_DST)?);
            }
            let rb = self.readback.as_ref().unwrap().buf;
            let (img, w, h) = (self.main.tex.image, self.width, self.height);
            // At the end of the render pass the main target is already in TRANSFER_SRC_OPTIMAL
            self.one_shot(|d, cmd| {
                let region = [vk::BufferImageCopy {
                    buffer_offset: 0,
                    buffer_row_length: 0,
                    buffer_image_height: 0,
                    image_subresource: vk::ImageSubresourceLayers { aspect_mask: vk::ImageAspectFlags::COLOR, mip_level: 0, base_array_layer: 0, layer_count: 1 },
                    image_offset: vk::Offset3D { x: 0, y: 0, z: 0 },
                    image_extent: vk::Extent3D { width: w, height: h, depth: 1 },
                }];
                d.cmd_copy_image_to_buffer(cmd, img, vk::ImageLayout::TRANSFER_SRC_OPTIMAL, rb, &region);
                let mb = [vk::MemoryBarrier::default().src_access_mask(vk::AccessFlags::TRANSFER_WRITE).dst_access_mask(vk::AccessFlags::HOST_READ)];
                d.cmd_pipeline_barrier(cmd, vk::PipelineStageFlags::TRANSFER, vk::PipelineStageFlags::HOST, vk::DependencyFlags::empty(), &mb, &[], &[]);
            })?;
            let p = self.readback.as_ref().unwrap().ptr;
            Ok(std::slice::from_raw_parts(p, n as usize).to_vec())
        }
    }
}

impl Drop for VulkanBackend {
    fn drop(&mut self) {
        unsafe {
            let _ = self.device.device_wait_idle();
            self.drop_presenter();
            for page in std::mem::take(&mut self.pages).into_iter().flatten() {
                self.free_texture(page);
            }
            for (_, t) in std::mem::take(&mut self.images) {
                self.free_texture(t);
            }
            for (_, (t, _)) in std::mem::take(&mut self.external) {
                self.free_texture(t);
            }
            for rt in self.layers.drain() {
                self.free_target(rt);
            }
            let main = std::mem::replace(&mut self.main, RenderTarget { tex: Texture { image: vk::Image::null(), mem: vk::DeviceMemory::null(), view: vk::ImageView::null(), set: vk::DescriptorSet::null() }, fb: vk::Framebuffer::null() });
            self.free_target(main);
            let null = || Texture { image: vk::Image::null(), mem: vk::DeviceMemory::null(), view: vk::ImageView::null(), set: vk::DescriptorSet::null() };
            let m = std::mem::replace(&mut self.mono, null());
            self.free_texture(m);
            let p = std::mem::replace(&mut self.poly, null());
            self.free_texture(p);
            let pa = std::mem::replace(&mut self.path, RenderTarget { tex: null(), fb: vk::Framebuffer::null() });
            if pa.fb != vk::Framebuffer::null() {
                self.free_target(pa);
            }
            if let Some(b) = self.path_verts.take() {
                self.free_buffer(b);
            }
            for (b, _) in std::mem::take(&mut self.inst) {
                self.free_buffer(b);
            }
            if let Some(b) = self.staging.take() {
                self.free_buffer(b);
            }
            if let Some(b) = self.readback.take() {
                self.free_buffer(b);
            }
            let d = &self.device;
            if self.fence != vk::Fence::null() { d.destroy_fence(self.fence, None); }
            if self.cmd_pool != vk::CommandPool::null() { d.destroy_command_pool(self.cmd_pool, None); }
            if self.pool != vk::DescriptorPool::null() { d.destroy_descriptor_pool(self.pool, None); }
            if self.sampler_edge != vk::Sampler::null() { d.destroy_sampler(self.sampler_edge, None); }
            if self.sampler_border != vk::Sampler::null() { d.destroy_sampler(self.sampler_border, None); }
            for p in self.pipelines {
                if p != vk::Pipeline::null() { d.destroy_pipeline(p, None); }
            }
            if self.pipe_cov != vk::Pipeline::null() { d.destroy_pipeline(self.pipe_cov, None); }
            for m in self.modules.drain(..) {
                if m != vk::ShaderModule::null() { d.destroy_shader_module(m, None); }
            }
            if self.layout != vk::PipelineLayout::null() { d.destroy_pipeline_layout(self.layout, None); }
            if self.dsl_inst != vk::DescriptorSetLayout::null() { d.destroy_descriptor_set_layout(self.dsl_inst, None); }
            if self.dsl_tex != vk::DescriptorSetLayout::null() { d.destroy_descriptor_set_layout(self.dsl_tex, None); }
            if self.rp_main != vk::RenderPass::null() { d.destroy_render_pass(self.rp_main, None); }
            if self.rp_layer != vk::RenderPass::null() { d.destroy_render_pass(self.rp_layer, None); }
            if self.rp_path != vk::RenderPass::null() { d.destroy_render_pass(self.rp_path, None); }
            d.destroy_device(None);
            self.instance.destroy_instance(None);
        }
    }
}

fn page_set(pages: &[Vec<Texture>; 2], kind: AtlasKind, i: u32) -> Result<vk::DescriptorSet> {
    pages[kind as usize].get(i as usize).map(|t| t.set).ok_or_else(|| Error::Invalid(format!("missing atlas page {i}")))
}

#[test]
fn atlas_page_descriptors() {
    use ash::vk::Handle;
    let pages = |first: u64| (first..first + 3).map(|id| Texture {
        image: vk::Image::null(), mem: vk::DeviceMemory::null(),
        view: vk::ImageView::null(), set: vk::DescriptorSet::from_raw(id),
    }).collect::<Vec<_>>();
    let arrays = [pages(1), pages(4)];
    for i in [2, 0, 1, 2] {
        assert_eq!(page_set(&arrays, AtlasKind::Mono, i).unwrap().as_raw(), 1 + i as u64);
        assert_eq!(page_set(&arrays, AtlasKind::Poly, i).unwrap().as_raw(), 4 + i as u64);
    }
    assert!(page_set(&arrays, AtlasKind::Mono, 3).is_err());
    assert!(page_set(&Default::default(), AtlasKind::Poly, 0).is_err());
}

#[cfg(test)]
#[path = "../../tests/common/not_run.rs"]
mod not_run;

/// What is made in part when a step is refused leaves nothing behind, and the next one is made.
#[test]
fn what_fails_halfway_leaves_nothing() {
    let opts = BackendOptions { width: 8, height: 8, mono_atlas: 8, poly_atlas: 8, path_atlas: 8 };
    let mut vk = match VulkanBackend::new(&opts) {
        Err(Error::Unavailable(why)) if std::env::var("LITH_UI_TEST_REQUIRE_GPU").as_deref() != Ok("1") => {
            not_run::not_run(format_args!("no Vulkan device ({why})"));
            return;
        }
        made => made.unwrap(),
    };
    // larger than the buffer that uploads go through, so that one is made anew
    let px = vec![255; 256 * 256 * 4];
    for step in ["map", "descriptor set", "framebuffer"] {
        let mut fail = || {
            REFUSED.set(step);
            if step == "framebuffer" { assert!(unsafe { vk.make_target(4, 4, true) }.is_err()); }
            else { assert!(vk.upload_image(1, 256, 256, &px).is_err(), "{step}"); }
            REFUSED.set("");
            ALLOCATED.get()
        };
        // the first one gives up the old buffer
        let left = fail();
        for _ in 0..3 { assert_eq!(fail(), left, "{step}"); }
    }
    vk.upload_image(1, 256, 256, &px).unwrap();
    // Same-ID replacement failure keeps the previously uploaded texture intact.
    REFUSED.set("descriptor set");
    assert!(vk.upload_image(1, 256, 256, &px).is_err());
    REFUSED.set("");
    assert!(vk.images.contains_key(&1));

    // Path atlas growth failure before clear/layout transition preserves old atlas and path_size.
    let old_path_size = vk.path_size;
    let old_path_fb = vk.path.fb;
    REFUSED.set("path clear");
    assert!(unsafe { vk.ensure_path_atlas(old_path_size * 2) }.is_err());
    REFUSED.set("");
    assert_eq!(vk.path_size, old_path_size);
    assert_eq!(vk.path.fb, old_path_fb);

    drop(vk);
    assert_eq!(ALLOCATED.get(), 0);
    for step in ["pipeline", "instance descriptor"] {
        REFUSED.set(step);
        let failed = VulkanBackend::new(&opts);
        REFUSED.set("");
        assert!(failed.is_err(), "{step}");
        assert_eq!(ALLOCATED.get(), 0);
    }
}
