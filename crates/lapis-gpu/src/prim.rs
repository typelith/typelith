//! Primitives: GPUI-style instanced primitives, `#[repr(C)]`, made entirely of 16-byte vec4s, byte-identical to the shaders' std430 structs
//! (shaders/vulkan/common.glsl; the sizes are pinned by the compile-time assertions below).
//!
//! Conventions:
//! - Coordinates are **target device pixels** (origin at the top left of the main target or layer, y down), f32. The center of pixel (x, y) is (x + 0.5, y + 0.5).
//! - Colors are **premultiplied** RGBA, f32 in 0..1 (sRGB bytes divided by 255 directly, no gamma).
//! - Each primitive carries a [`ContentMask`]: a whole-pixel axis-aligned clip rect plus an optional rounded clip rect (the inner edge of the nearest rounded ancestor).

/// Axis-aligned rect: origin + size.
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, Default, PartialEq)]
pub struct Bounds {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
}

impl Bounds {
    pub const fn new(x: f32, y: f32, w: f32, h: f32) -> Self {
        Bounds { x, y, w, h }
    }
    pub const ZERO: Bounds = Bounds { x: 0.0, y: 0.0, w: 0.0, h: 0.0 };
}

/// Four corner radii: top-left, top-right, bottom-right, bottom-left (CSS border-radius order).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, Default, PartialEq)]
pub struct Corners {
    pub tl: f32,
    pub tr: f32,
    pub br: f32,
    pub bl: f32,
}

impl Corners {
    pub const fn all(r: f32) -> Self {
        Corners { tl: r, tr: r, br: r, bl: r }
    }
    pub const ZERO: Corners = Corners::all(0.0);
}

/// Four edge widths: top, right, bottom, left (CSS border-width order).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, Default, PartialEq)]
pub struct Edges {
    pub top: f32,
    pub right: f32,
    pub bottom: f32,
    pub left: f32,
}

impl Edges {
    pub const fn all(w: f32) -> Self {
        Edges { top: w, right: w, bottom: w, left: w }
    }
    pub const ZERO: Edges = Edges::all(0.0);
}

/// Premultiplied RGBA (0..1).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, Default, PartialEq)]
pub struct Rgba {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl Rgba {
    pub const TRANSPARENT: Rgba = Rgba { r: 0.0, g: 0.0, b: 0.0, a: 0.0 };
    /// 0xRRGGBBAA (not premultiplied, as in the command protocol) → premultiplied.
    pub fn from_u32(c: u32) -> Rgba {
        let a = (c & 255) as f32 / 255.0;
        Rgba { r: ((c >> 24) & 255) as f32 / 255.0 * a, g: ((c >> 16) & 255) as f32 / 255.0 * a, b: ((c >> 8) & 255) as f32 / 255.0 * a, a }
    }
    /// Multiplies by one more opacity (group opacity multiplied per primitive).
    pub fn scale(self, k: f32) -> Rgba {
        Rgba { r: self.r * k, g: self.g * k, b: self.b * k, a: self.a * k }
    }
}

/// Clip: `rect` is the whole-pixel [x0, x1) × [y0, y1) (only pixels whose center falls inside are drawn; values must be integral, `ContentMask::rect` rounds),
/// and when `rrect` has width > 0 the coverage of that rounded rect is multiplied in (antialiased rounded clip; two or more nested rounded clips are turned into layers by scene generation).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, PartialEq)]
pub struct ContentMask {
    pub x0: f32,
    pub y0: f32,
    pub x1: f32,
    pub y1: f32,
    pub rrect: Bounds,
    pub radii: Corners,
}

impl ContentMask {
    /// No clip (the whole target; a very large integer).
    pub const NONE: ContentMask = ContentMask { x0: -1.0e7, y0: -1.0e7, x1: 1.0e7, y1: 1.0e7, rrect: Bounds::ZERO, radii: Corners::ZERO };
    /// Whole-pixel rect clip (the caller decides how to round outward to pixel edges; here floor(x + 0.5)).
    pub fn rect(x0: f32, y0: f32, x1: f32, y1: f32) -> ContentMask {
        ContentMask { x0: (x0 + 0.5).floor(), y0: (y0 + 0.5).floor(), x1: (x1 + 0.5).floor(), y1: (y1 + 0.5).floor(), rrect: Bounds::ZERO, radii: Corners::ZERO }
    }
    pub fn with_rounded(mut self, b: Bounds, r: Corners) -> ContentMask {
        self.rrect = b;
        self.radii = r;
        self
    }
    /// Intersection with another clip (rects intersect; the rounded clip is `other`'s, keeping its own when other has none).
    pub fn intersect(&self, other: &ContentMask) -> ContentMask {
        let mut m = *self;
        m.x0 = m.x0.max(other.x0);
        m.y0 = m.y0.max(other.y0);
        m.x1 = m.x1.min(other.x1);
        m.y1 = m.y1.min(other.y1);
        if other.rrect.w > 0.0 {
            m.rrect = other.rrect;
            m.radii = other.radii;
        }
        m
    }
}

impl Default for ContentMask {
    fn default() -> Self {
        ContentMask::NONE
    }
}

/// Rounded rect: background + border (corner radii, edge widths, one border color). ring / outline are this too: transparent background, border only, bounds grown outward
/// ([`Quad::ring`]). The border is drawn over the background (CSS background-clip: border-box).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, PartialEq)]
pub struct Quad {
    pub bounds: Bounds,
    pub radii: Corners,
    pub background: Rgba,
    pub border_color: Rgba,
    pub border: Edges,
    pub mask: ContentMask,
}

impl Quad {
    pub fn fill(bounds: Bounds, radii: Corners, background: Rgba, mask: ContentMask) -> Quad {
        Quad { bounds, radii, background, border_color: Rgba::TRANSPARENT, border: Edges::ZERO, mask }
    }
    /// Tailwind ring: a band `width` wide, `offset` outside the border box (the color of the `offset` band is drawn as another ring). Corners as in CSS spread:
    /// the radius grows by the outset and square corners stay square.
    pub fn ring(b: Bounds, r: Corners, offset: f32, width: f32, color: Rgba, mask: ContentMask) -> Quad {
        let e = offset + width;
        let grow = |v: f32| if v > 0.0 { v + e } else { 0.0 };
        Quad {
            bounds: Bounds::new(b.x - e, b.y - e, b.w + 2.0 * e, b.h + 2.0 * e),
            radii: Corners { tl: grow(r.tl), tr: grow(r.tr), br: grow(r.br), bl: grow(r.bl) },
            background: Rgba::TRANSPARENT,
            border_color: color,
            border: Edges::all(width),
            mask,
        }
    }
}

/// Shadow: analytic Gaussian blur of a rounded rect (offset and spread already applied) with GPUI's erf formula. `sigma` is the Gaussian standard deviation
/// (CSS blur radius B → σ = B / 2). When `cutout` has width > 0, that rounded rect's coverage is subtracted (a CSS outer shadow is clipped by the element's border box).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, PartialEq)]
pub struct Shadow {
    pub bounds: Bounds,
    pub radii: Corners,
    pub color: Rgba,
    pub sigma: f32,
    pub _pad: [f32; 3],
    pub cutout: Bounds,
    pub cutout_radii: Corners,
    pub mask: ContentMask,
}

impl Shadow {
    pub fn new(bounds: Bounds, radii: Corners, sigma: f32, color: Rgba, mask: ContentMask) -> Shadow {
        Shadow { bounds, radii, color, sigma, _pad: [0.0; 3], cutout: Bounds::ZERO, cutout_radii: Corners::ZERO, mask }
    }
    pub fn with_cutout(mut self, b: Bounds, r: Corners) -> Shadow {
        self.cutout = b;
        self.cutout_radii = r;
        self
    }

    /// A Lapis box paints its corner bands over the blurred silhouette.
    pub fn with_box_interior(self, b: Bounds, r: Corners) -> Shadow {
        // Exclude only whole pixels between the two corner bands. The box
        // paints over the shadow in the bands, including its square corners.
        let x = b.x.ceil();
        let y = (b.y + r.tl.max(r.tr)).ceil();
        let w = (b.x + b.w).floor() - x;
        let h = (b.y + b.h - r.bl.max(r.br)).floor() - y;
        self.with_cutout(if w > 0. && h > 0. { Bounds::new(x, y, w, h) } else { Bounds::ZERO }, Corners::ZERO)
    }
}

/// Mono sprite: a region of the mono atlas (R8) × color. Glyphs and icons (synthetic bold = the same glyph drawn again, offset).
/// `tile` is the texel rect in the atlas; when `bounds` has the same size as `tile` and sits on whole pixels, sampling is per texel (glyph origins align to whole pixels).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, PartialEq)]
pub struct MonoSprite {
    pub bounds: Bounds,
    pub tile: Bounds,
    pub color: Rgba,
    pub mask: ContentMask,
}

/// Path sprite: a region of coverage in the path mask atlas (R8, [`crate::scene::TextureId::PathAtlas`]) × paint × clip,
/// premultiplied source-over. The coverage is drawn into the atlas by this frame's [`crate::scene::PathCover`] (MAX blend). Sampling is **per texel** (no bilinear; `bounds` has the
/// same size as `tile` and sits on whole pixels).
///
/// Paint: `paint[0]` = 0 solid (`color`, premultiplied); 1 linear gradient, 2 radial gradient: the device pixel center goes back to gradient space through `inv` / `inv_t`,
/// t follows from `geom` (formulas in [`lapis_path::paint`]), `paint[1]` is the spread, `paint[2]` is the **word offset** of the color ramp in the Path instance buffer
/// (ramps sit at the start of the buffer, see [`crate::scene::Scene::ramp_bytes`]), `paint[3]` is the radial radius; the gradient result is multiplied by `color.a` (opacity).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, PartialEq)]
pub struct PathSprite {
    pub bounds: Bounds,
    pub tile: Bounds,
    pub color: Rgba,
    pub mask: ContentMask,
    /// [kind, spread, word offset of the ramp, radial radius]
    pub paint: [f32; 4],
    /// Linear part a b c d of device pixels → gradient space
    pub inv: [f32; 4],
    /// Translation tx ty (the last two unused)
    pub inv_t: [f32; 4],
    /// Linear [x1, y1, x2, y2]; radial [fx, fy, cx, cy]
    pub geom: [f32; 4],
}

impl PathSprite {
    /// Solid
    pub fn solid(bounds: Bounds, tile: Bounds, color: Rgba, mask: ContentMask) -> PathSprite {
        PathSprite { bounds, tile, color, mask, paint: [0.0; 4], inv: [1.0, 0.0, 0.0, 1.0], inv_t: [0.0; 4], geom: [0.0; 4] }
    }
}

/// Vertex of the coverage mesh (48 bytes, the GPU vertex buffer layout; defined in lapis-path and shared by the three backends)
pub use lapis_path::mesh::CoverVertex;

/// Color sprite: an image (one texture each, with mips) or a region of the color atlas (BGRA8). object-fit is computed by scene generation:
/// `bounds` is the target rect `src` maps to (larger than the content box for cover), clipping is left to `mask` (content box + inner corners).
/// `src` is the texel rect of mip level `level` (chosen by [`crate::image::pick_level`]).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, PartialEq)]
pub struct PolySprite {
    pub bounds: Bounds,
    pub src: Bounds,
    pub opacity: f32,
    pub level: f32,
    pub _pad: [f32; 2],
    pub mask: ContentMask,
}

/// Layer compositing: draws an offscreen layer ([`crate::scene::SceneBuilder::push_layer`]) onto the parent target through a 2×3 transform (rotation, scale), sampled bilinearly,
/// transparent outside the layer. Normally fwd_t and inv_t are affine translations. When a pure rotation gives a pivot, they are the pivot in the parent target and in the layer;
/// the forward transform is fwd_t + fwd × (p − inv_t), the inverse inv_t + inv × (p − fwd_t).
#[repr(C)]
#[derive(bytemuck::Pod, bytemuck::Zeroable, Clone, Copy, Debug, PartialEq)]
pub struct Composite {
    pub fwd: [f32; 4],
    pub fwd_t: [f32; 2],
    pub size: [f32; 2],
    pub inv: [f32; 4],
    pub inv_t: [f32; 2],
    pub opacity: f32,
    pub pivoted: f32,
    pub mask: ContentMask,
    /// Clip path coverage (clipPath): a region of the path mask atlas (texel rect, same size as the layer; layer texel (u, v) matches
    /// (x + u, y + v)); width = 0 means none. Compositing multiplies the layer color by this region's coverage at floor(layer coordinate) (0 outside the layer)
    pub clip: Bounds,
}

pub use lapis_path::Affine;

/// Primitive kind (= pipeline; one of the batch keys).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
#[repr(u8)]
pub enum Kind {
    Shadow = 0,
    Quad = 1,
    Mono = 2,
    Poly = 3,
    Composite = 4,
    Path = 5,
}

impl Kind {
    pub const COUNT: usize = 6;
    pub const ALL: [Kind; Kind::COUNT] = [Kind::Shadow, Kind::Quad, Kind::Mono, Kind::Poly, Kind::Composite, Kind::Path];

    pub const fn stride(self) -> usize {
        match self {
            Kind::Shadow => std::mem::size_of::<Shadow>(),
            Kind::Quad => std::mem::size_of::<Quad>(),
            Kind::Mono => std::mem::size_of::<MonoSprite>(),
            Kind::Poly => std::mem::size_of::<PolySprite>(),
            Kind::Composite => std::mem::size_of::<Composite>(),
            Kind::Path => std::mem::size_of::<PathSprite>(),
        }
    }
}

const _: () = {
    assert!(std::mem::size_of::<ContentMask>() == 48);
    assert!(std::mem::size_of::<Quad>() == 128);
    assert!(std::mem::size_of::<Shadow>() == 144);
    assert!(std::mem::size_of::<MonoSprite>() == 96);
    assert!(std::mem::size_of::<PolySprite>() == 96);
    assert!(std::mem::size_of::<Composite>() == 128);
    assert!(std::mem::size_of::<PathSprite>() == 160);
    assert!(std::mem::size_of::<CoverVertex>() == 48);
};

/// An instance array viewed as bytes (for upload to the GPU storage buffer).
///
/// `Copy` does not guarantee all bytes are initialized. In the example below there are 3 padding bytes between tag and x.
/// ```compile_fail,E0277
/// use lapis_gpu::prim::as_bytes;
/// #[repr(C)]
/// #[derive(Clone, Copy)]
/// struct Padded { tag: u8, x: f32 }
/// let _ = as_bytes(&[Padded { tag: 1, x: 2.0 }]);
/// ```
pub fn as_bytes<T: bytemuck::Pod>(v: &[T]) -> &[u8] {
    bytemuck::cast_slice(v)
}

#[test]
fn upload_vertex_bytes() {
    let vertices = [CoverVertex::default(), CoverVertex { x: 1.5, ..Default::default() }];
    assert!(as_bytes(&vertices[..0]).is_empty());
    let bytes = as_bytes(&vertices);
    let stride = std::mem::size_of::<CoverVertex>();
    assert_eq!(bytes.len(), 2 * stride);
    assert_eq!(&bytes[stride..stride + 4], &1.5f32.to_ne_bytes());
}
