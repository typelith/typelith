//! CPU reference backend with the same formulas: executes **the same formulas** as the shaders ([`crate::math`]), per pixel in scalar f32, quantizing to 8 bits after each blend
//! (like an RGBA8 render target). Deterministic: only the four operations, sqrt, floor / ceil / round and its own exp, and Rust does not fuse multiply-adds,
//! so it is bit-identical on every platform. GPU backends are compared with it within a tolerance; it is the golden reference of scene tests.
//!
//! Draw order is the same as on the GPU: passes in order (layers first, main target last), batches within a pass, instances within a batch. Texture sampling matches hardware: bilinear with texel centers at
//! i + 0.5; atlases and images clamp to edge (CLAMP_TO_EDGE), outside a layer is transparent (CLAMP_TO_BORDER + transparent black).
//!
//! Paths: the mask pass runs first. The atlas regions used this frame are zeroed, then `lapis_path::mesh::raster` (the only CPU rasterizer) draws them with MAX into the R8
//! path mask atlas. PathSprite samples per texel (no bilinear) with a solid or gradient paint (`math::path_paint`). Layer compositing may also multiply by a clip path's
//! coverage (clipPath, per texel).

use crate::backend::*;
use crate::image::{self, Level};
use crate::math::{self, PixRect};
use crate::prim::*;
use crate::scene::{Batch, Pass, Scene, Target, TextureId};
use std::collections::{HashMap, HashSet};
use std::time::Instant;

mod damage;
use damage::{mix, mix_bytes, Tiles};

struct Tex {
    width: u32,
    height: u32,
    /// 1 (R8) or 4 (RGBA) bytes per texel
    channels: u32,
    data: Vec<u8>,
}

impl Tex {
    fn new(width: u32, height: u32, channels: u32) -> Tex {
        let len = (width as usize)
            .checked_mul(height as usize)
            .and_then(|px| px.checked_mul(channels as usize))
            .expect("texture size");
        Tex { width, height, channels, data: vec![0; len] }
    }

    #[inline]
    fn byte(&self, x: i32, y: i32, c: u32, border: bool) -> f32 {
        if border && (x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32) {
            return 0.0;
        }
        let xx = x.clamp(0, self.width as i32 - 1) as u32;
        let yy = y.clamp(0, self.height as i32 - 1) as u32;
        self.data[((yy * self.width + xx) * self.channels + c) as usize] as f32
    }

    fn texel(&self, x: i32, y: i32, c: u32, border: bool) -> f32 {
        self.byte(x, y, c, border) / 255.
    }

    /// Bilinear sample (texel coordinates); with `border`, outside is 0, otherwise clamp to edge.
    fn sample(&self, u: f32, v: f32, border: bool, byte_weight: Option<f32>) -> [f32; 4] {
        let (iu, iv, fu, fv) = math::bilinear(u, v);
        // A command image or layer interpolates bytes before rounding.
        // Normalized lerps can turn an exact half-byte into a value just below it.
        let weights = byte_weight.map(|k| [
            (1. - fu) * (1. - fv) * k, fu * (1. - fv) * k,
            (1. - fu) * fv * k, fu * fv * k,
        ]);
        let mut out = [0.0f32; 4];
        for c in 0..self.channels {
            let p00 = self.byte(iu, iv, c, border);
            let p10 = self.byte(iu + 1, iv, c, border);
            let p01 = self.byte(iu, iv + 1, c, border);
            let p11 = self.byte(iu + 1, iv + 1, c, border);
            if let Some([a, b, d, e]) = weights {
                let byte = p00 * a + p10 * b + p01 * d + p11 * e;
                out[c as usize] = byte.round() / 255.;
                continue;
            }
            let [p00, p10, p01, p11] = [p00, p10, p01, p11].map(|v| v / 255.);
            let top = p00 + (p10 - p00) * fu;
            let bot = p01 + (p11 - p01) * fu;
            out[c as usize] = top + (bot - top) * fv;
        }
        out
    }
}

pub struct CpuBackend {
    width: u32,
    height: u32,
    fb: Vec<u32>,
    rgba8_sources: bool,
    /// What the framebuffer holds; None before the first frame.
    retained: Option<Tiles>,
    /// The layers of the last frame by the hash of what drew them.
    kept_layers: HashMap<u64, Tex>,
    /// Counts the uploads: the version of an image, of a part of an atlas and so on is the count at its last one.
    uploads: u64,
    versions: HashMap<(u8, u32), u64>,
    /// The hash of the cover passes the path atlas holds.
    covered: u64,
    #[cfg(test)]
    repainted: usize,
    pages: [Vec<Tex>;2],
    page_hashes: [Vec<u64>; 2],
    mono: Tex,
    poly: Tex,
    path: Tex,
    images: HashMap<u32, Vec<Tex>>,
    external: HashMap<u32, Tex>,
}

impl CpuBackend {
    pub fn new(opts: &BackendOptions) -> CpuBackend {
        let fb_len = (opts.width as usize).checked_mul(opts.height as usize).expect("framebuffer size");
        CpuBackend {
            width: opts.width,
            height: opts.height,
            fb: vec![0; fb_len],
            rgba8_sources: false,
            retained: None,
            kept_layers: HashMap::new(),
            uploads: 0,
            versions: HashMap::new(),
            covered: 0,
            #[cfg(test)]
            repainted: 0,
            pages:Default::default(),
            page_hashes: Default::default(),
            mono: Tex::new(opts.mono_atlas, opts.mono_atlas, 1),
            poly: Tex::new(opts.poly_atlas, opts.poly_atlas, 4),
            path: Tex::new(opts.path_atlas.max(1), opts.path_atlas.max(1), 1),
            images: HashMap::new(),
            external: HashMap::new(),
        }
    }

    /// Lapis paint commands use straight RGBA8. Round their effective alpha
    /// before premultiplication, and texture samples after interpolation.
    pub fn with_rgba8_sources(mut self) -> Self {
        self.retained = None;
        self.rgba8_sources = true;
        self
    }

    // Glyphs and solid path masks use the command raster's 8-bit fixed
    // point opacity. Quantize the mask product before premultiplication.
    fn masked(&self, color: Rgba, coverage: f32) -> Rgba {
        if self.rgba8_sources && color.a > 0. {
            let alpha = ((coverage * 255.).round() as u32 * (color.a * 256.) as u32) >> 8;
            return color.scale(alpha as f32 / (255. * color.a));
        }
        color.scale(coverage)
    }

    #[cfg(test)]
    pub(crate) fn repainted(&self) -> usize {
        self.repainted
    }

    pub fn atlas_pages(&mut self,mono:&[Vec<u8>],poly:&[Vec<u8>])->Result<()> {
        for (kind,src,live) in [(0,mono,&self.mono),(1,poly,&self.poly)] {
            let pages=&mut self.pages[kind];
            pages.clear();
            self.page_hashes[kind].clear();
            for data in src {
                if data.len()!=live.data.len(){return Err(Error::Invalid("atlas page size".into()))}
                let mut data=data.clone();
                if kind==1 { for px in data.as_chunks_mut::<4>().0{px.swap(0,2);} }
                self.page_hashes[kind].push(mix_bytes(0, &data));
                pages.push(Tex {width:live.width,height:live.height,channels:live.channels,data});
            }
        }
        Ok(())
    }

    /// Framebuffer (premultiplied RGBA8).
    pub fn pixels(&self) -> &[u8] {
        bytemuck::cast_slice(&self.fb)
    }

    /// Path mask atlas (R8, `size()`² bytes; for tests)
    pub fn path_atlas(&self) -> (u32, &[u8]) {
        (self.path.width, &self.path.data)
    }

    /// Mask pass: grows the atlas if needed, zeroes the used regions, rasterizes each item with MAX
    fn cover_pass(&mut self, scene: &Scene) {
        if scene.covers.is_empty() {
            return;
        }
        let need = scene.path_atlas_extent();
        if need > self.path.width {
            let side = need.next_power_of_two();
            self.path = Tex::new(side, side, 1);
        }
        let stride = self.path.width as usize;
        for c in &scene.covers {
            let t = c.tile;
            for y in t.y..t.y + t.h {
                let o = y as usize * stride + t.x as usize;
                self.path.data[o..o + t.w as usize].fill(0);
            }
        }
        let mut mesh = lapis_path::CoverMesh::default();
        for c in &scene.covers {
            let t = c.tile;
            mesh.vertices.clear();
            mesh.vertices.extend_from_slice(&scene.cover_vertices[c.first as usize..(c.first + c.count) as usize]);
            let o = t.y as usize * stride + t.x as usize;
            lapis_path::mesh::raster(&mesh, t.x as i32, t.y as i32, t.w, t.h, &mut self.path.data[o..], stride);
        }
    }
}

fn intersect(a: PixRect, b: PixRect) -> PixRect {
    PixRect { x0: a.x0.max(b.x0), y0: a.y0.max(b.y0), x1: a.x1.min(b.x1), y1: a.y1.min(b.y1) }
}

/// Keys of `CpuBackend::versions`: what, and which one.
const IMAGE: u8 = 0;
const EXTERNAL: u8 = 1;

fn atlas_key(kind: AtlasKind) -> u8 {
    match kind {
        AtlasKind::Mono => 2,
        AtlasKind::Poly => 3,
    }
}

/// The 32×32 cells of an atlas `width` wide that the texels `[x0, y0, x1, y1]` lie in.
fn cells(width: u32, [x0, y0, x1, y1]: [i32; 4]) -> impl Iterator<Item = u32> {
    let columns = width.div_ceil(32);
    let last = |v: i32| (v.max(1) as u32 - 1) / 32;
    let (rows, across) = (y0.max(0) as u32 / 32..=last(y1), x0.max(0) as u32 / 32..=last(x1));
    rows.flat_map(move |y| across.clone().map(move |x| y * columns + x))
}

/// source-over on one target (main target or layer): dst = src + dst·(1 − src.a), quantized to 8 bits (rounded).
#[inline]
fn blend(px: &mut [u8], c: Rgba) {
    let k = 1.0 - c.a;
    let src = [c.r, c.g, c.b, c.a];
    for i in 0..4 {
        let d = px[i] as f32 / 255.0;
        let v = src[i] + d * k;
        px[i] = (math::clamp(v, 0.0, 1.0) * 255.0).round() as u8;
    }
}

fn source(c: Rgba, straight: bool) -> Rgba {
    if c.a <= 0. { return Rgba::TRANSPARENT; }
    let a = (c.a * 255.).round();
    let channel = |v: f32| if straight {
        ((v / c.a * 255.).round() * a / 255.).round() / 255.
    } else {
        (v * 255.).round() / 255.
    };
    Rgba { r:channel(c.r), g:channel(c.g), b:channel(c.b), a:a / 255. }
}

fn each_pixel(buf: &mut [u8], tw: u32, r: PixRect, mask: &ContentMask, quantize: bool, straight: bool, mut f: impl FnMut(f32, f32) -> Rgba) {
    for y in r.y0..r.y1 {
        let py = y as f32 + 0.5;
        for x in r.x0..r.x1 {
            let c = f(x as f32 + 0.5, py);
            if c.a == 0.0 && c.r == 0.0 && c.g == 0.0 && c.b == 0.0 {
                continue; // unchanged by blending (0 + d·1)
            }
            let o = ((y as u32 * tw + x as u32) * 4) as usize;
            let px = &mut buf[o..o + 4];
            let coverage = math::mask_coverage(mask, x as f32 + 0.5, py);
            if !quantize {
                blend(px, c.scale(coverage));
                continue;
            }
            let before = [px[0], px[1], px[2], px[3]];
            blend(px, source(c, straight));
            if coverage < 1. {
                let a = (coverage * 255.).round() as u32;
                for (v, d) in px.iter_mut().zip(before) {
                    *v = (((*v as u32 * a + 127) / 255) + ((d as u32 * (255-a) + 127) / 255)) as u8;
                }
            }
        }
    }
}

// Shared by the packed reference and the iOS software fallback.
fn erase_quad(buf: &mut [u8], width: u32, rect: PixRect, q: &Quad) {
    for y in rect.y0..rect.y1 {
        for x in rect.x0..rect.x1 {
            let k = 1. - math::quad_color(q, x as f32 + 0.5, y as f32 + 0.5).a;
            let offset = ((y as u32 * width + x as u32) * 4) as usize;
            for channel in &mut buf[offset..offset + 4] {
                *channel = (*channel as f32 * k).round() as u8;
            }
        }
    }
}

impl CpuBackend {
    /// Each primitive of a batch: where it can draw, and a hash that changes when what it draws may.
    fn items(&self, pass: &Pass, b: &Batch, (tw, th): (u32, u32), (covers, ramps): (u64, u64), layers: &HashMap<u32, u64>, mut f: impl FnMut(PixRect, u64)) {
        let range = b.start as usize..(b.start + b.count) as usize;
        let version = |what: u8, which: u32| self.versions.get(&(what, which)).copied().unwrap_or(0);
        let atlas = |kind: AtlasKind, width: u32, r: &Bounds| {
            // Bilinear samples reach one texel around.
            let texels = [r.x as i32 - 1, r.y as i32 - 1, (r.x + r.w).ceil() as i32 + 1, (r.y + r.h).ceil() as i32 + 1];
            let inside = texels.map(|v| v.clamp(0, width as i32));
            cells(width, inside).fold(0, |h, c| mix(h, version(atlas_key(kind), c)))
        };
        let page = |kind: usize, i: u32| self.page_hashes[kind].get(i as usize).copied().unwrap_or(0);
        let (texture, sampled) = match b.texture {
            TextureId::None => (0, 0),
            TextureId::DestinationOut => (1, 0),
            TextureId::MonoAtlas => (2, 0),
            TextureId::PolyAtlas => (3, 0),
            TextureId::MonoPage(i) => (4, page(0, i)),
            TextureId::PolyPage(i) => (5, page(1, i)),
            TextureId::Image(id) => (6, mix(u64::from(id), version(IMAGE, id))),
            TextureId::External(slot) => (7, mix(u64::from(slot), version(EXTERNAL, slot))),
            TextureId::Layer(i) => (8, layers.get(&i).copied().unwrap_or(0)),
            TextureId::PathAtlas => (9, mix(covers, ramps)),
        };
        let seed = mix(mix(b.kind as u64, texture), sampled);
        match b.kind {
            Kind::Quad => pass.quads[range].iter().for_each(|q| f(math::quad_rect(q, tw, th), mix_bytes(seed, bytemuck::bytes_of(q)))),
            Kind::Shadow => pass.shadows[range].iter().for_each(|s| f(math::shadow_rect(s, tw, th), mix_bytes(seed, bytemuck::bytes_of(s)))),
            Kind::Mono => pass.monos[range].iter().for_each(|m| {
                let seed = if b.texture == TextureId::MonoAtlas { mix(seed, atlas(AtlasKind::Mono, self.mono.width, &m.tile)) } else { seed };
                f(math::mono_rect(m, tw, th), mix_bytes(seed, bytemuck::bytes_of(m)));
            }),
            Kind::Poly => pass.polys[range].iter().for_each(|p| {
                let seed = if b.texture == TextureId::PolyAtlas { mix(seed, atlas(AtlasKind::Poly, self.poly.width, &p.src)) } else { seed };
                f(math::poly_rect(p, tw, th), mix_bytes(seed, bytemuck::bytes_of(p)));
            }),
            Kind::Path => pass.paths[range].iter().for_each(|p| f(math::path_rect(p, tw, th), mix_bytes(seed, bytemuck::bytes_of(p)))),
            Kind::Composite => pass.composites[range].iter().for_each(|c| {
                // A clipPath reads the path atlas.
                let seed = if c.clip.w > 0.0 { mix(seed, covers) } else { seed };
                f(math::composite_rect(c, tw, th), mix_bytes(seed, bytemuck::bytes_of(c)));
            }),
        }
    }

    /// Draws the part of a batch that is inside `clip`.
    fn draw_batch(&self, buf: &mut [u8], tw: u32, th: u32, pass: &Pass, b: &Batch, clip: PixRect, layers: &HashMap<u32, Tex>, ramps: &[lapis_path::paint::Ramp]) {
        let range = b.start as usize..(b.start + b.count) as usize;
        match b.kind {
            Kind::Quad => {
                for q in &pass.quads[range] {
                    let r = intersect(math::quad_rect(q, tw, th), clip);
                    if b.texture == TextureId::DestinationOut {
                        erase_quad(buf, tw, r, q);
                    } else {
                        each_pixel(buf, tw, r, &q.mask, self.rgba8_sources, true, |x, y| math::quad_fill(q, x, y, self.rgba8_sources));
                    }
                }
            }
            Kind::Shadow => {
                for s in &pass.shadows[range] {
                    each_pixel(buf, tw, intersect(math::shadow_rect(s, tw, th), clip), &s.mask, self.rgba8_sources, true, |x, y| s.color.scale(math::shadow_fill(s, x, y)));
                }
            }
            Kind::Mono => {
                let tex = match b.texture {
                    TextureId::MonoPage(i) => self.pages[0].get(i as usize),
                    _ => Some(&self.mono),
                };
                let Some(tex) = tex else { return };
                for m in &pass.monos[range] {
                    each_pixel(buf, tw, intersect(math::mono_rect(m, tw, th), clip), &m.mask, self.rgba8_sources, true, |x, y| {
                        let (u, v) = math::sprite_uv(&m.bounds, &m.tile, x, y);
                        let a = tex.sample(u, v, false, None)[0];
                        self.masked(m.color, a * math::rect_coverage(&m.bounds, x, y))
                    });
                }
            }
            Kind::Poly => {
                for p in &pass.polys[range] {
                    let tex = match b.texture {
                        TextureId::PolyAtlas => Some(&self.poly),
                        TextureId::PolyPage(i) => self.pages[1].get(i as usize),
                        TextureId::Image(id) => self.images.get(&id).and_then(|l| l.get(p.level as usize).or(l.last())),
                        TextureId::External(slot) => self.external.get(&slot),
                        _ => None,
                    };
                    let Some(tex) = tex else { continue };
                    each_pixel(buf, tw, intersect(math::poly_rect(p, tw, th), clip), &p.mask, self.rgba8_sources, false, |x, y| {
                        let image = self.rgba8_sources && matches!(b.texture, TextureId::Image(_) | TextureId::External(_));
                        let (u, v) = if image && p.src == Bounds::new(0., 0., tex.width as f32, tex.height as f32) {
                            // Full-image samples clamp texel indices, keeping the fractional weights.
                            math::sprite_coords(&p.bounds, &p.src, x, y)
                        } else {
                            math::sprite_uv(&p.bounds, &p.src, x, y)
                        };
                        let weight = image.then(|| p.opacity * math::pixel_area(&p.bounds, x, y));
                        let s = tex.sample(u, v, false, weight);
                        let k = if image { 1. } else { p.opacity * math::rect_coverage(&p.bounds, x, y) };
                        Rgba { r: s[0], g: s[1], b: s[2], a: s[3] }.scale(k)
                    });
                }
            }
            Kind::Path => {
                for p in &pass.paths[range] {
                    each_pixel(buf, tw, intersect(math::path_rect(p, tw, th), clip), &p.mask, self.rgba8_sources, p.paint[0] == 0., |x, y| {
                        let (u, v) = math::texel_of(&p.bounds, &p.tile, x, y);
                        let a = self.path.texel(u, v, 0, false);
                        let paint = math::path_paint(p, ramps, x, y);
                        let coverage = a * math::rect_coverage(&p.bounds, x, y);
                        if p.paint[0] == 0. { self.masked(paint, coverage) } else { paint.scale(coverage) }
                    });
                }
            }
            Kind::Composite => {
                let TextureId::Layer(i) = b.texture else { return };
                let Some(tex) = layers.get(&i) else { return };
                for c in &pass.composites[range] {
                    each_pixel(buf, tw, intersect(math::composite_rect(c, tw, th), clip), &c.mask, self.rgba8_sources, false, |x, y| {
                        let (x, y) = (x - c.fwd_t[0] * c.pivoted, y - c.fwd_t[1] * c.pivoted);
                        let u = c.inv[0] * x + c.inv[2] * y + c.inv_t[0];
                        let v = c.inv[1] * x + c.inv[3] * y + c.inv_t[1];
                        let s = tex.sample(u, v, true, self.rgba8_sources.then_some(1.));
                        let mut k = c.opacity;
                        // clipPath: multiply by the clip path coverage at floor(layer coordinate), 0 outside the layer
                        if c.clip.w > 0.0 {
                            let (fu, fv) = (u.floor(), v.floor());
                            k *= if fu < 0.0 || fv < 0.0 || fu >= c.clip.w || fv >= c.clip.h {
                                0.0
                            } else {
                                self.path.texel((c.clip.x + fu) as i32, (c.clip.y + fv) as i32, 0, false)
                            };
                        }
                        Rgba { r: s[0], g: s[1], b: s[2], a: s[3] }.scale(k)
                    });
                }
            }
        }
    }
}

fn premul_clear(c: Rgba) -> [u8; 4] {
    let q = |v: f32| (math::clamp(v, 0.0, 1.0) * 255.0).round() as u8;
    [q(c.r), q(c.g), q(c.b), q(c.a)]
}

impl Backend for CpuBackend {
    fn name(&self) -> String {
        "cpu-reference".into()
    }

    fn resize(&mut self, width: u32, height: u32) -> Result<()> {
        let len = reserve_storage(&mut self.fb, width, height, 1)?;
        self.retained = None;
        self.fb.clear();
        self.fb.resize(len, 0);
        self.width = width;
        self.height = height;
        Ok(())
    }

    fn size(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    fn update_atlas(&mut self, kind: AtlasKind, rect: AtlasRect, bytes: &[u8]) -> Result<()> {
        self.uploads += 1;
        let width = if kind == AtlasKind::Mono { self.mono.width } else { self.poly.width };
        check_atlas(kind, width, rect, bytes)?;
        for cell in cells(width, [rect.x as i32, rect.y as i32, (rect.x + rect.w) as i32, (rect.y + rect.h) as i32]) {
            self.versions.insert((atlas_key(kind), cell), self.uploads);
        }
        let tex = match kind {
            AtlasKind::Mono => &mut self.mono,
            AtlasKind::Poly => &mut self.poly,
        };
        let ch = tex.channels as usize;
        for y in 0..rect.h as usize {
            for x in 0..rect.w as usize {
                let s = (y * rect.w as usize + x) * ch;
                let d = ((rect.y as usize + y) * tex.width as usize + rect.x as usize + x) * ch;
                if ch == 4 {
                    // BGRA → internal RGBA (on the GPU the B8G8R8A8 view does the swap)
                    tex.data[d] = bytes[s + 2];
                    tex.data[d + 1] = bytes[s + 1];
                    tex.data[d + 2] = bytes[s];
                    tex.data[d + 3] = bytes[s + 3];
                } else {
                    tex.data[d] = bytes[s];
                }
            }
        }
        Ok(())
    }

    fn upload_image(&mut self, id: u32, width: u32, height: u32, rgba: &[u8]) -> Result<()> {
        check_image_bytes(id, width, height, rgba)?;
        self.uploads += 1;
        self.versions.insert((IMAGE, id), self.uploads);
        let levels = image::mip_chain(width, height, rgba);
        self.images.insert(id, levels.into_iter().map(|Level { width, height, rgba }| Tex { width, height, channels: 4, data: rgba.into_owned() }).collect());
        Ok(())
    }

    fn release_image(&mut self, id: u32) {
        self.images.remove(&id);
        self.versions.remove(&(IMAGE, id));
    }

    fn upload_external(&mut self, slot: u32, width: u32, height: u32, rgba: &[u8]) -> Result<()> {
        check_external(slot, width, height, rgba)?;
        self.uploads += 1;
        self.versions.insert((EXTERNAL, slot), self.uploads);
        self.external.insert(slot, Tex { width, height, channels: 4, data: rgba.to_vec() });
        Ok(())
    }

    fn release_external(&mut self, slot: u32) {
        self.external.remove(&slot);
        self.versions.remove(&(EXTERNAL, slot));
    }

    fn render(&mut self, scene: &Scene) -> Result<FrameStats> {
        let t = Instant::now();
        if (scene.width, scene.height) != (self.width, self.height) {
            return Err(Error::Invalid(format!("scene {}×{} on target {}×{}", scene.width, scene.height, self.width, self.height)));
        }
        for pass in &scene.passes {
            for b in &pass.batches {
                match b.texture {
                    TextureId::MonoPage(i) if i as usize >= self.pages[0].len() => {
                        return Err(Error::Invalid(format!("missing atlas page {i}")));
                    }
                    TextureId::PolyPage(i) if i as usize >= self.pages[1].len() => {
                        return Err(Error::Invalid(format!("missing atlas page {i}")));
                    }
                    _ => {}
                }
            }
        }
        let covers = scene.covers.iter().fold(0, |h, c| {
            let vertices = &scene.cover_vertices[c.first as usize..(c.first + c.count) as usize];
            let t = c.tile;
            let h = [t.x, t.y, t.w, t.h].iter().fold(h, |h, &v| mix(h, u64::from(v)));
            mix_bytes(h, bytemuck::cast_slice(vertices))
        });
        let ramps = mix_bytes(0, bytemuck::cast_slice(&scene.ramps));
        // Layers come before what composites them, so each has its hash when a composite of it is hashed.
        let mut hashes: HashMap<u32, u64> = HashMap::new();
        let clear = premul_clear(scene.clear);
        let mut tiles = Tiles::new(self.width, self.height, u64::from(u32::from_ne_bytes(clear)));
        for pass in &scene.passes {
            match pass.target() {
                Target::Main => {
                    for b in &pass.batches {
                        self.items(pass, b, (self.width, self.height), (covers, ramps), &hashes, |r, h| tiles.add(r, h));
                    }
                }
                Target::Layer { index, width, height } => {
                    let mut hash = mix(u64::from(width), u64::from(height));
                    for b in &pass.batches {
                        self.items(pass, b, (width, height), (covers, ramps), &hashes, |_, h| hash = mix(hash, h));
                    }
                    hashes.insert(index, hash);
                }
            }
        }
        let damage = tiles.changed(self.retained.as_ref());
        #[cfg(test)]
        { self.repainted = damage.iter().map(|r| ((r.x1 - r.x0) * (r.y1 - r.y0)) as usize).sum(); }
        let mut stats = FrameStats::default();
        if damage.is_empty() {
            return Ok(stats);
        }
        // The path atlas keeps its tiles from one frame to the next.
        if covers != self.covered {
            self.cover_pass(scene);
            self.covered = covers;
        }
        // The layers that a composite in the damage shows, itself or through another layer.
        let mut needed = HashSet::new();
        for pass in scene.passes.iter().rev() {
            let shown = |r: PixRect| match pass.target() {
                Target::Main => damage.iter().any(|d| !intersect(r, *d).is_empty()),
                Target::Layer { index, .. } => needed.contains(&index),
            };
            let mut found = Vec::new();
            for b in &pass.batches {
                let TextureId::Layer(i) = b.texture else { continue };
                let (tw, th) = match pass.target() {
                    Target::Main => (self.width, self.height),
                    Target::Layer { width, height, .. } => (width, height),
                };
                if pass.composites[b.start as usize..(b.start + b.count) as usize].iter().any(|c| shown(math::composite_rect(c, tw, th))) {
                    found.push(i);
                }
            }
            needed.extend(found);
        }
        let mut pixels = std::mem::take(&mut self.fb);
        let fb: &mut [u8] = bytemuck::cast_slice_mut(&mut pixels);
        for r in &damage {
            for y in r.y0..r.y1 {
                let row = y as usize * self.width as usize;
                fb[(row + r.x0 as usize) * 4..(row + r.x1 as usize) * 4].as_chunks_mut::<4>().0.fill(clear);
            }
        }
        let mut layers: HashMap<u32, Tex> = HashMap::new();
        for pass in &scene.passes {
            stats.passes += 1;
            stats.batches += pass.batches.len() as u32;
            stats.instances += pass.batches.iter().map(|b| b.count).sum::<u32>();
            match pass.target() {
                Target::Main => {
                    for r in &damage {
                        for b in &pass.batches {
                            self.draw_batch(fb, self.width, self.height, pass, b, *r, &layers, &scene.ramps);
                        }
                    }
                }
                Target::Layer { index, width, height } => {
                    if !needed.contains(&index) {
                        continue;
                    }
                    let tex = self.kept_layers.remove(&hashes[&index]).unwrap_or_else(|| {
                        let mut tex = Tex::new(width, height, 4);
                        let all = PixRect { x0: 0, y0: 0, x1: width as i32, y1: height as i32 };
                        for b in &pass.batches {
                            self.draw_batch(&mut tex.data, width, height, pass, b, all, &layers, &scene.ramps);
                        }
                        tex
                    });
                    layers.insert(index, tex);
                }
            }
        }
        // Kept for the next frame: what was used now, and what the scene still shows outside the damage.
        let mut kept: HashMap<u64, Tex> = layers.into_iter().map(|(i, tex)| (hashes[&i], tex)).collect();
        for h in hashes.values() {
            if let Some(tex) = self.kept_layers.remove(h) {
                kept.insert(*h, tex);
            }
        }
        self.kept_layers = kept;
        self.fb = pixels;
        self.retained = Some(tiles);
        stats.micros = t.elapsed().as_micros() as u64;
        Ok(stats)
    }

    fn read_back(&mut self) -> Result<Vec<u8>> {
        Ok(self.pixels().to_vec())
    }
}

pub mod present;

#[test]
fn removing_a_wide_quad_clears_its_outer_column() {
    use crate::{Order, SceneBuilder};
    let opts = BackendOptions { width: 4, height: 4, mono_atlas: 1, poly_atlas: 1, path_atlas: 1, ..BackendOptions::default() };
    let mut cpu = CpuBackend::new(&opts);
    let mut frame = SceneBuilder::new(4, 4, Rgba::TRANSPARENT, Order::Painter);
    frame.quad(Quad::fill(Bounds::new(1., 0., 16_777_216., 4.), Corners::ZERO, Rgba::from_u32(u32::MAX), ContentMask::NONE));
    cpu.render(&frame.finish()).unwrap();
    assert_eq!(cpu.pixels()[3], 128);
    let empty = SceneBuilder::new(4, 4, Rgba::TRANSPARENT, Order::Painter).finish();
    cpu.render(&empty).unwrap();
    let mut fresh = CpuBackend::new(&opts);
    fresh.render(&empty).unwrap();
    assert_eq!(cpu.pixels(), fresh.pixels());
}

#[test]
fn caret_damage_matches_full_replay() {
    use crate::{Order, SceneBuilder};
    let opts = BackendOptions { width: 640, height: 480, mono_atlas: 1, poly_atlas: 1, path_atlas: 1, ..BackendOptions::default() };
    let mut cpu = CpuBackend::new(&opts).with_rgba8_sources();
    // What is painted again is whole tiles of 32 pixels: the two that the caret crosses, or nothing.
    for (caret, pixels) in [(None, 640*480), (Some(20.), 32*64), (Some(20.), 0), (Some(24.), 32*64), (None, 32*64)] {
        let mut frame = SceneBuilder::new(640, 480, Rgba::from_u32(0x111111ff), Order::Reorder);
        let rect = |x, w, color| Quad::fill(Bounds::new(x, 12., w, 20.), Corners::ZERO, Rgba::from_u32(color).scale(0.8), ContentMask::NONE);
        frame.quad(rect(0., 640., 0x123456ff));
        if let Some(x) = caret { frame.quad(rect(x, 2., 0xffffffff)); }
        frame.quad(rect(21., 2., 0xff000088));
        let scene = frame.finish();
        cpu.render(&scene).unwrap();
        let mut full = CpuBackend::new(&opts).with_rgba8_sources();
        full.render(&scene).unwrap();
        assert_eq!(cpu.pixels(), full.pixels());
        assert_eq!(cpu.repainted, pixels);
    }
}

#[test]
fn missing_mono_or_poly_atlas_page_returns_invalid_instead_of_panicking() {
    use crate::{Order, SceneBuilder};
    let opts = BackendOptions { width: 8, height: 8, mono_atlas: 4, poly_atlas: 4, path_atlas: 4, ..BackendOptions::default() };
    let mut cpu = CpuBackend::new(&opts);
    assert!(matches!(cpu.upload_image(1, 65536, 65536, &[]), Err(Error::Invalid(_))));

    let mut frame = SceneBuilder::new(8, 8, Rgba::TRANSPARENT, Order::Painter);
    frame.mono_page(
        Some(0),
        MonoSprite {
            bounds: Bounds::new(0., 0., 2., 2.),
            tile: Bounds::new(0., 0., 2., 2.),
            color: Rgba::from_u32(0xffffffff),
            mask: ContentMask::NONE,
        },
    );
    assert!(matches!(cpu.render(&frame.finish()), Err(Error::Invalid(_))));

    let mut poly_frame = SceneBuilder::new(8, 8, Rgba::TRANSPARENT, Order::Painter);
    poly_frame.poly(
        TextureId::PolyPage(0),
        PolySprite {
            bounds: Bounds::new(0., 0., 2., 2.),
            src: Bounds::new(0., 0., 2., 2.),
            opacity: 1.0,
            level: 0.0,
            _pad: [0.0; 2],
            mask: ContentMask::NONE,
        },
    );
    assert!(matches!(cpu.render(&poly_frame.finish()), Err(Error::Invalid(_))));
}
