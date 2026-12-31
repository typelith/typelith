//! Scene: primitives arrive in draw order (painter's order), grouped into passes by target (offscreen layers first, main target last); within a pass
//! adjacent primitives of the same kind and texture merge into one batch (one instanced draw). Optional reordering (as GPUI does): each primitive's "order" = the largest order of the
//! earlier primitives overlapping it + 1, then sort by (order, kind, texture, original order). Non-overlapping primitives give the same result in any order, so the picture is bit-identical
//! and the batch count drops from "cards × kinds" to "stacking depth × kinds".
//!
//! Paths take two steps: a [`PathCover`] (triangles → a region of R8 coverage in the path mask atlas, MAX blend) belongs to the whole scene, and the backend draws all of them before every pass
//! (the mask pass); a [`PathSprite`] is an ordinary primitive (coverage × color → target) that enters its pass in draw order.

use crate::backend::AtlasRect;
use crate::math::{self, PixRect};
use crate::prim::*;

/// Texture: mono atlas (R8), color atlas (BGRA8), image, the n-th offscreen layer of this frame, path mask atlas (R8, drawn by this frame's PathCovers).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum TextureId {
    None,
    MonoAtlas,
    MonoPage(u32),
    PolyPage(u32),
    PolyAtlas,
    Image(u32),
    External(u32),
    DestinationOut,
    Layer(u32),
    PathAtlas,
}

/// One batch: instances `[start, start + count)` of kind `kind` (indices into this pass's instance array of that kind), with one texture.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Batch {
    pub kind: Kind,
    pub texture: TextureId,
    pub start: u32,
    pub count: u32,
}

/// Target of a pass: the main target, or offscreen layer number `index` (w × h texels, cleared to transparent).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    Main,
    Layer { index: u32, width: u32, height: u32 },
}

#[derive(Clone, Debug, Default)]
pub struct Pass {
    pub target: Option<Target>,
    pub quads: Vec<Quad>,
    pub shadows: Vec<Shadow>,
    pub monos: Vec<MonoSprite>,
    pub polys: Vec<PolySprite>,
    pub composites: Vec<Composite>,
    pub paths: Vec<PathSprite>,
    pub batches: Vec<Batch>,
}

impl Pass {
    pub fn target(&self) -> Target {
        self.target.unwrap_or(Target::Main)
    }
    pub fn size(&self, main: (u32, u32)) -> (u32, u32) {
        match self.target() {
            Target::Main => main,
            Target::Layer { width, height, .. } => (width, height),
        }
    }
    pub fn instance_count(&self, k: Kind) -> usize {
        match k {
            Kind::Quad => self.quads.len(),
            Kind::Shadow => self.shadows.len(),
            Kind::Mono => self.monos.len(),
            Kind::Poly => self.polys.len(),
            Kind::Composite => self.composites.len(),
            Kind::Path => self.paths.len(),
        }
    }
}

/// One item of the mask pass: draws `Scene::cover_vertices[first .. first + count]` (triangle list, translated into atlas texel coordinates) with MAX
/// into `tile` of the path mask atlas (scissored to it). The atlas is cleared every frame (no cross-frame coverage cache).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PathCover {
    pub tile: AtlasRect,
    pub first: u32,
    pub count: u32,
}

/// What one frame draws. `passes` are in execution order: each layer's pass precedes the pass that uses it.
#[derive(Clone, Debug)]
pub struct Scene<P = Pass> {
    pub width: u32,
    pub height: u32,
    pub clear: Rgba,
    pub passes: Vec<P>,
    /// Mask pass: runs before all passes
    pub covers: Vec<PathCover>,
    pub cover_vertices: Vec<CoverVertex>,
    /// Gradient color ramps: PathSprite's `paint[2]` = index × 256 (word offset). GPU backends put them at the start of the Path instance buffer
    /// ([`Scene::ramp_bytes`]) and the shader reads them by word offset
    pub ramps: Vec<lapis_path::paint::Ramp>,
}

impl Scene {
    #[cfg(any(feature = "vulkan", all(feature = "metal", any(target_os = "macos", target_os = "ios"))))]
    pub(crate) fn pack_instances(&self) -> (Vec<[u32; Kind::COUNT]>, [Vec<u8>; Kind::COUNT]) {
        use crate::prim::as_bytes;
        let mut bases = vec![[0u32; Kind::COUNT]; self.passes.len()];
        let mut bytes: [Vec<u8>; Kind::COUNT] = Default::default();
        // Gradient ramps go at the start of the Path instance buffer (padded to a multiple of PathSprite; PathSprite.paint[2] is a word offset from the buffer start)
        bytes[Kind::Path as usize] = self.ramp_bytes();
        for (pi, p) in self.passes.iter().enumerate() {
            for k in Kind::ALL {
                let size = k.stride();
                bases[pi][k as usize] = (bytes[k as usize].len() / size) as u32;
                let src = match k {
                    Kind::Quad => as_bytes(&p.quads),
                    Kind::Shadow => as_bytes(&p.shadows),
                    Kind::Mono => as_bytes(&p.monos),
                    Kind::Poly => as_bytes(&p.polys),
                    Kind::Composite => as_bytes(&p.composites),
                    Kind::Path => as_bytes(&p.paths),
                };
                bytes[k as usize].extend_from_slice(src);
            }
        }
        (bases, bytes)
    }

    /// Atlas extent (texels, side of a square) used by this frame's path mask regions: a smaller backend atlas is grown ([`crate::path_atlas::PathAtlas`] doubles)
    pub fn path_atlas_extent(&self) -> u32 {
        self.covers.iter().map(|c| c.tile.x.saturating_add(c.tile.w).max(c.tile.y.saturating_add(c.tile.h))).max().unwrap_or(0)
    }

    /// Ramps at the start of the Path instance buffer: 1024 bytes each, total padded to a multiple of the PathSprite size (instance indices count from after the padding, word offsets from the buffer start)
    pub fn ramp_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.ramps.len() * 1024 + 160);
        for r in &self.ramps {
            for w in r {
                out.extend_from_slice(&w.to_le_bytes());
            }
        }
        let size = std::mem::size_of::<PathSprite>();
        out.resize(out.len().div_ceil(size) * size, 0);
        out
    }

    pub fn batch_count(&self) -> usize {
        self.passes.iter().map(|p| p.batches.len()).sum()
    }
    pub fn primitive_count(&self) -> usize {
        self.passes.iter().map(|p| Kind::ALL.iter().map(|k| p.instance_count(*k)).sum::<usize>()).sum()
    }
    pub fn layer_count(&self) -> usize {
        self.passes.len().saturating_sub(1)
    }
}

#[derive(Clone, Copy, Debug)]
enum Prim {
    Quad(Quad),
    Hole(Quad),
    Shadow(Shadow),
    Mono(MonoSprite, TextureId),
    Poly(PolySprite, TextureId),
    Composite(Composite, u32),
    Path(PathSprite),
}

impl Prim {
    fn kind(&self) -> Kind {
        match self {
            Prim::Quad(_) | Prim::Hole(_) => Kind::Quad,
            Prim::Shadow(_) => Kind::Shadow,
            Prim::Mono(..) => Kind::Mono,
            Prim::Poly(..) => Kind::Poly,
            Prim::Composite(..) => Kind::Composite,
            Prim::Path(_) => Kind::Path,
        }
    }
    fn texture(&self) -> TextureId {
        match self {
            Prim::Hole(_) => TextureId::DestinationOut,
            Prim::Mono(_, tex) => *tex,
            Prim::Poly(_, t) => *t,
            Prim::Composite(_, i) => TextureId::Layer(*i),
            Prim::Path(_) => TextureId::PathAtlas,
            _ => TextureId::None,
        }
    }
    fn rect(&self, w: u32, h: u32) -> PixRect {
        match self {
            Prim::Quad(q) | Prim::Hole(q) => math::quad_rect(q, w, h),
            Prim::Shadow(s) => math::shadow_rect(s, w, h),
            Prim::Mono(m, _) => math::mono_rect(m, w, h),
            Prim::Poly(p, _) => math::poly_rect(p, w, h),
            Prim::Composite(c, _) => math::composite_rect(c, w, h),
            Prim::Path(p) => math::path_rect(p, w, h),
        }
    }
}

/// Description of an offscreen layer: `rect` is its whole-pixel rect on the parent target (layer texel (0, 0) is at parent (x, y); primitives inside use layer coordinates,
/// i.e. parent coordinates minus (x, y)); `transform` acts on parent coordinates (e.g. rotation about the box center); `opacity` is the opacity of the whole layer;
/// `mask` is the clip when compositing into the parent. `clip` (clipPath): a layer-sized region of coverage in the path mask atlas, multiplied in at compositing (layer texel
/// (u, v) matches (x + u, y + v) of the region; the same frame needs the [`SceneBuilder::path_cover`] that draws it).
#[derive(Clone, Copy, Debug)]
pub struct LayerDesc {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub transform: Affine,
    pub opacity: f32,
    pub mask: ContentMask,
    pub clip: Option<AtlasRect>,
}

struct Open {
    prims: Vec<Prim>,
    width: u32,
    height: u32,
    layer: Option<(u32, LayerDesc)>,
}

/// Batching mode.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Order {
    /// Strictly in arrival order; merge only adjacent primitives of the same kind and texture.
    Painter,
    /// Non-overlapping primitives may move earlier (bit-identical result, fewer batches).
    Reorder,
}

pub struct SceneBuilder {
    width: u32,
    height: u32,
    clear: Rgba,
    stack: Vec<Open>,
    done: Vec<Pass>,
    layers: u32,
    order: Order,
    covers: Vec<PathCover>,
    cover_vertices: Vec<CoverVertex>,
    ramps: Vec<lapis_path::paint::Ramp>,
}

impl SceneBuilder {
    pub fn new(width: u32, height: u32, clear: Rgba, order: Order) -> Self {
        SceneBuilder { width, height, clear, stack: vec![Open { prims: Vec::new(), width, height, layer: None }], done: Vec::new(), layers: 0, order, covers: Vec::new(), cover_vertices: Vec::new(), ramps: Vec::new() }
    }

    fn top(&mut self) -> &mut Open {
        self.stack.last_mut().unwrap()
    }

    /// Size of the current target (the layer's size inside a layer).
    pub fn target_size(&self) -> (u32, u32) {
        let t = self.stack.last().unwrap();
        (t.width, t.height)
    }

    /// Main-pass painter-order barrier. Reuse the coverage and masks of
    /// quads, with a dedicated destination-out pipeline.
    pub fn destination_out(&mut self, quad: Quad) {
        self.top().prims.push(Prim::Hole(quad));
    }
    pub fn quad(&mut self, q: Quad) {
        self.top().prims.push(Prim::Quad(q));
    }
    pub fn shadow(&mut self, s: Shadow) {
        self.top().prims.push(Prim::Shadow(s));
    }
    pub fn mono(&mut self, m: MonoSprite) {
        self.mono_page(None,m);
    }
    pub fn mono_page(&mut self, page:Option<u32>, m:MonoSprite) {
        let texture=page.map_or(TextureId::MonoAtlas,TextureId::MonoPage);
        self.top().prims.push(Prim::Mono(m,texture));
    }
    pub fn poly(&mut self, texture: TextureId, p: PolySprite) {
        self.top().prims.push(Prim::Poly(p, texture));
    }

    /// Path coverage (one mask pass item): translates `mesh` (device pixels) by whole pixels so that device pixel `origin` lands at the top left of atlas region `tile`, then clips to `tile`.
    /// The translation is integral, so coordinates snapped to 1/256 stay on the grid (f32 is exact for |coordinate| < 2¹⁵). The paired [`path`](Self::path) has
    /// `bounds` = (origin, tile size). Does nothing for an empty mesh or region.
    pub fn path_cover(&mut self, tile: AtlasRect, mesh: &lapis_path::CoverMesh, origin: (i32, i32)) {
        if mesh.vertices.len() < 3 || tile.w == 0 || tile.h == 0 {
            return;
        }
        let (dx, dy) = ((tile.x as i64 - origin.0 as i64) as f32, (tile.y as i64 - origin.1 as i64) as f32);
        let first = self.cover_vertices.len() as u32;
        let n = mesh.vertices.len() / 3 * 3;
        self.cover_vertices.extend(mesh.vertices[..n].iter().map(|v| {
            let mut v = *v;
            v.x += dx;
            v.y += dy;
            if v.kind != 0.0 {
                v.seg = [v.seg[0] + dx, v.seg[1] + dy, v.seg[2] + dx, v.seg[3] + dy];
            }
            v
        }));
        self.covers.push(PathCover { tile, first, count: n as u32 });
    }

    /// Path shading: a region of the path mask atlas × color (drawn into the current target; the same frame needs the [`path_cover`](Self::path_cover) that draws the region)
    pub fn path(&mut self, p: PathSprite) {
        self.top().prims.push(Prim::Path(p));
    }

    /// Gradient path sprite: `p`'s region and clip as usual, with gradient `g` as paint; `inv` maps current target device pixels to gradient space, `opacity` multiplies the result.
    /// Ramps are deduplicated by content (one copy per gradient per frame)
    pub fn path_gradient(&mut self, mut p: PathSprite, inv: &lapis_path::Affine, g: &lapis_path::paint::Gradient, opacity: f32) {
        let k = match self.ramps.iter().position(|r| *r == g.ramp) {
            Some(k) => k,
            None => {
                self.ramps.push(g.ramp);
                self.ramps.len() - 1
            }
        };
        p.color = Rgba { r: 0.0, g: 0.0, b: 0.0, a: opacity };
        p.paint = [if g.kind == lapis_path::paint::RADIAL { 2.0 } else { 1.0 }, g.spread as f32, (k * lapis_path::paint::RAMP) as f32, g.r];
        p.inv = [inv.a, inv.b, inv.c, inv.d];
        p.inv_t = [inv.tx, inv.ty, 0.0, 0.0];
        p.geom = g.geom;
        self.top().prims.push(Prim::Path(p));
    }

    /// Opens an offscreen layer; later primitives are drawn into it (layer coordinates) until [`pop_layer`](Self::pop_layer). May nest.
    pub fn push_layer(&mut self, desc: LayerDesc) {
        let index = self.layers;
        self.layers += 1;
        self.stack.push(Open { prims: Vec::new(), width: desc.width.max(1), height: desc.height.max(1), layer: Some((index, desc)) });
    }

    /// Set the current layer clip before compositing.
    pub fn set_layer_clip(&mut self, clip: Option<AtlasRect>) {
        if let Some((_, d)) = self.top().layer.as_mut() {
            d.clip = clip;
        }
    }

    /// Closes the current layer: it becomes a pass, and the parent target gets a composite primitive. With a non-invertible transform (scale 0) the whole layer is not drawn.
    pub fn pop_layer(&mut self) {
        self.close_layer(None);
    }

    /// Invert a rotation about its known pivot directly, avoiding the loss
    /// of precision from inverting a translated, nearly orthogonal matrix.
    pub fn pop_rotated(&mut self, x: f32, y: f32, cos: f32, sin: f32) {
        self.close_layer(Some((x, y, cos, sin)));
    }

    fn close_layer(&mut self, rotation: Option<(f32, f32, f32, f32)>) {
        let open = self.stack.pop().expect("pop_layer without push_layer");
        let (index, d) = open.layer.expect("pop_layer on the main target");
        let pass = finish_pass(open.prims, open.width, open.height, Target::Layer { index, width: open.width, height: open.height }, self.order);
        self.done.push(pass);
        // Keep both origins separate. Folding a large window offset into
        // the inverse translation loses subpixel precision during sampling.
        let (fwd, inv, fwd_t, inv_t) = if let Some((x, y, cos, sin)) = rotation {
            ([cos, sin, -sin, cos], [cos, -sin, sin, cos], [x, y], [x - d.x as f32, y - d.y as f32])
        } else {
            let f = Affine { tx: d.x as f32, ty: d.y as f32, ..Affine::IDENTITY }.then(&d.transform);
            let Some(i) = f.invert() else { return };
            ([f.a, f.b, f.c, f.d], [i.a, i.b, i.c, i.d], [f.tx, f.ty], [i.tx, i.ty])
        };
        let c = Composite {
            fwd, inv, fwd_t, inv_t,
            size: [d.width.max(1) as f32, d.height.max(1) as f32],
            opacity: d.opacity,
            pivoted: if rotation.is_some() { 1. } else { 0. },
            mask: d.mask,
            clip: d.clip.map_or(Bounds::ZERO, |t| Bounds::new(t.x as f32, t.y as f32, t.w as f32, t.h as f32)),
        };
        self.top().prims.push(Prim::Composite(c, index));
    }

    pub fn finish(mut self) -> Scene {
        assert!(self.stack.len() == 1, "unbalanced push_layer");
        let open = self.stack.pop().unwrap();
        let main = finish_pass(open.prims, self.width, self.height, Target::Main, self.order);
        self.done.push(main);
        Scene { width: self.width, height: self.height, clear: self.clear, passes: self.done, covers: self.covers, cover_vertices: self.cover_vertices, ramps: self.ramps }
    }
}

fn finish_pass(prims: Vec<Prim>, w: u32, h: u32, target: Target, order: Order) -> Pass {
    // Compute the pixel rect each primitive touches first; drop empty ones
    let mut items: Vec<(PixRect, Prim)> = prims.into_iter().map(|p| (p.rect(w, h), p)).filter(|(r, _)| !r.is_empty()).collect();
    // No sorting across holes, including non-overlapping triangles.
    if order == Order::Reorder && items.len() > 1 && !items.iter().any(|(_, p)| matches!(p, Prim::Hole(_))) {
        let keys = reorder_keys(&items, w, h);
        let mut idx: Vec<usize> = (0..items.len()).collect();
        idx.sort_by_key(|&i| (keys[i], items[i].1.kind(), items[i].1.texture(), i));
        let mut sorted = Vec::with_capacity(items.len());
        for i in idx {
            sorted.push(items[i]);
        }
        items = sorted;
    }
    let mut pass = Pass { target: Some(target), ..Pass::default() };
    for (_, p) in items {
        let kind = p.kind();
        let texture = p.texture();
        let start = pass.instance_count(kind) as u32;
        match p {
            Prim::Quad(q) | Prim::Hole(q) => pass.quads.push(q),
            Prim::Shadow(s) => pass.shadows.push(s),
            Prim::Mono(m, _) => pass.monos.push(m),
            Prim::Poly(q, _) => pass.polys.push(q),
            Prim::Composite(c, _) => pass.composites.push(c),
            Prim::Path(q) => pass.paths.push(q),
        }
        match pass.batches.last_mut() {
            Some(b) if b.kind == kind && b.texture == texture && b.start + b.count == start => b.count += 1,
            _ => pass.batches.push(Batch { kind, texture, start, count: 1 }),
        }
    }
    pass
}

/// Order number of each primitive: the largest number of the earlier primitives overlapping it + 1 (overlap tested exactly on whole-pixel raster rects).
/// Candidates are found with a 64-pixel grid: each cell records the primitives touching it, and only those are checked.
fn reorder_keys(items: &[(PixRect, Prim)], w: u32, h: u32) -> Vec<u32> {
    const CELL: i32 = 64;
    let gw = ((w as i32 + CELL - 1) / CELL).max(1);
    let gh = ((h as i32 + CELL - 1) / CELL).max(1);
    let mut grid: Vec<Vec<u32>> = vec![Vec::new(); (gw * gh) as usize];
    let mut keys = vec![0u32; items.len()];
    let mut visited = vec![usize::MAX; items.len()];
    let mut large = Vec::new();
    for (i, (r, _)) in items.iter().enumerate() {
        let (cx0, cy0) = ((r.x0 / CELL).clamp(0, gw - 1), (r.y0 / CELL).clamp(0, gh - 1));
        let (cx1, cy1) = (((r.x1 - 1) / CELL).clamp(0, gw - 1), ((r.y1 - 1) / CELL).clamp(0, gh - 1));
        let mut k = 0u32;
        let mut consider = |j: usize| {
            if visited[j] == i { return; }
            visited[j] = i;
            if keys[j] + 1 > k && items[j].0.overlaps(r) {
                k = keys[j] + 1;
            }
        };
        // Large primitives live outside the grid. Check all earlier items once
        // on insertion, then include this primitive in every small query.
        if (cx1 - cx0 + 1) * (cy1 - cy0 + 1) > 64 {
            (0..i).for_each(consider);
            large.push(i);
            keys[i] = k;
            continue;
        }
        for &j in &large { consider(j); }
        for cy in cy0..=cy1 {
            for cx in cx0..=cx1 {
                for &j in &grid[(cy * gw + cx) as usize] {
                    consider(j as usize);
                }
            }
        }
        keys[i] = k;
        for cy in cy0..=cy1 {
            for cx in cx0..=cx1 {
                grid[(cy * gw + cx) as usize].push(i as u32);
            }
        }
    }
    keys
}

#[test]
fn destination_out_separates_batches_and_preserves_later_overlays() {
    use crate::{Backend, BackendOptions, cpu::CpuBackend};
    let mut cpu = CpuBackend::new(&BackendOptions {
        width: 4, height: 1, mono_atlas: 1, poly_atlas: 1, path_atlas: 1, ..BackendOptions::default()
    });
    let quad = |x,w,c| Quad::fill(Bounds::new(x,0.,w,1.), Corners::ZERO,
        Rgba::from_u32(c), ContentMask::NONE);
    let mut builder = SceneBuilder::new(4,1,Rgba::TRANSPARENT,Order::Reorder);
    builder.quad(quad(0.,4.,0xff0000ff));
    builder.destination_out(quad(1.,3.,0xffffffff));
    builder.quad(quad(2.,1.,0x00ff00ff));
    let scene = builder.finish();
    assert_eq!(scene.batch_count(),3);
    assert_eq!(scene.passes[0].batches[1].texture,TextureId::DestinationOut);
    cpu.render(&scene).unwrap();
    assert_eq!(cpu.pixels(), &[255,0,0,255, 0,0,0,0, 0,255,0,255, 0,0,0,0]);
}
