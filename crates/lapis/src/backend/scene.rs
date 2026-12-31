//! Compositor clip and atlas state. Primitives go directly into SceneBuilder.
use lapis_gpu::num::{max32, min32, pixel::{fmin, sat}};
use lapis_gpu::{
    Affine, AtlasRect, Bounds, ContentMask, Corners, Edges, LayerDesc, MonoSprite, Order, PathAtlas, PolySprite, Quad, Rgba, Scene, SceneBuilder,
    TextureId,
};

pub fn corners([tl, tr, br, bl]: Radii) -> Corners {
    Corners { tl, tr, br, bl }
}
pub fn bounds([x, y, u, v]: [f32; 4]) -> Bounds {
    Bounds::new(x, y, u - x, v - y)
}

#[derive(Clone, Copy, Debug)]
pub struct Rounded {
    pub bounds: [f32; 4],
    pub radii: Radii,
}

#[derive(Default)]
pub struct Clips {
    rect: [i32; 4],
    rounded: Vec<Rounded>,
    isolated: bool,
}

pub struct FrameBuilder {
    pub scene: SceneBuilder,
    clips: Clips,
    parents: Vec<Clips>,
    paths: PathAtlas,
    mono_used: bool,
    color_used: bool,
    spare_mono: Vec<Vec<u8>>,
    spare_color: Vec<Vec<u8>>,
    pub mono_pages: Vec<Vec<u8>>,
    pub color_pages: Vec<Vec<u8>>,
}
impl Default for FrameBuilder {
    fn default() -> Self {
        Self {
            scene: SceneBuilder::new(0, 0, Rgba::TRANSPARENT, Order::Reorder),
            clips: Clips::default(),
            parents: Vec::new(),
            paths: PathAtlas::new(2048, 8192),
            mono_used: false,
            color_used: false,
            spare_mono: Vec::new(),
            spare_color: Vec::new(),
            mono_pages: Vec::new(),
            color_pages: Vec::new(),
        }
    }
}

impl FrameBuilder {
    #[cfg(test)]
    pub(crate) fn limit_paths(&mut self, size: u32) {
        self.paths = PathAtlas::new(size, size);
    }
    pub fn begin(&mut self, w: i32, h: i32) {
        self.scene = SceneBuilder::new(w as u32, h as u32, Rgba::TRANSPARENT, Order::Reorder);
        self.set_clip([0, 0, w, h]);
        self.paths.reset();
    }
    pub fn platform_clip(&self) -> Result<Option<Rounded>, &'static str> {
        if self.clips.isolated || self.clips.rounded.len() > 1 {
            return Err("nested-rounded");
        }
        if !self.parents.is_empty() {
            return Err("offscreen");
        }
        Ok(self.clips.rounded.last().copied())
    }
    pub fn set_clip(&mut self, rect: [i32; 4]) {
        self.clips.rect = rect;
    }
    pub fn clip_rect(&self) -> [i32; 4] {
        self.clips.rect
    }
    pub fn mask(&self) -> ContentMask {
        let [x, y, u, v] = self.clips.rect.map(|v| v as f32);
        let mask = ContentMask::rect(x, y, u, v);
        match self.clips.rounded.last() {
            Some(r) => mask.with_rounded(bounds(r.bounds), corners(r.radii)),
            None => mask,
        }
    }
    /// A filled box, or with `inset` > 0 only its border of that width.
    pub fn rect(&mut self, b: [f32; 4], r: Radii, color: u32, opacity: f32, inset: f32) {
        if inset > 0. {
            return self.border(b, r, color, opacity, [inset; 4]);
        }
        let [x, y, u, v] = b;
        let quad = Quad::fill(bounds(b), corners(fit_radii(x, y, u, v, r)), Rgba::from_u32(color).scale(opacity), self.mask());
        self.scene.quad(quad);
    }
    /// The border of a box, `[top, right, bottom, left]` wide: between the rounded box and the one inside, so that a curve goes on where
    /// a side has no width.
    pub fn border(&mut self, b: [f32; 4], r: Radii, color: u32, opacity: f32, [top, right, bottom, left]: [f32; 4]) {
        let [x, y, u, v] = b;
        let quad = Quad {
            bounds: bounds(b),
            radii: corners(fit_radii(x, y, u, v, r)),
            background: Rgba::TRANSPARENT,
            border_color: Rgba::from_u32(color).scale(opacity),
            border: Edges { top, right, bottom, left },
            mask: self.mask(),
        };
        self.scene.quad(quad);
    }
    pub fn mono(&mut self, sprite: MonoSprite) {
        self.mono_used = true;
        self.scene.mono_page(Some(self.mono_pages.len() as u32), sprite);
    }
    pub fn color(&mut self, sprite: PolySprite) {
        self.color_used = true;
        self.scene.poly(TextureId::PolyPage(self.color_pages.len() as u32), sprite);
    }
    pub fn cover(&mut self, mesh: &lapis_path::CoverMesh, x: i32, y: i32, w: u32, h: u32) -> Option<AtlasRect> {
        let Some(tile) = self.paths.alloc(w, h) else {
            eprintln!("lith: lapis: path atlas full (8192² max)");
            return None;
        };
        self.scene.path_cover(tile, mesh, (x, y));
        Some(tile)
    }
    /// Resets can also happen between frames. Only preserve pages that
    /// have a reader in a pass of this frame, including already closed layers.
    pub fn seal_mono(&mut self, pixels: &mut Vec<u8>) {
        if std::mem::take(&mut self.mono_used) {
            let mut fresh = self.spare_mono.pop().unwrap_or_default();
            fresh.resize(pixels.len(), 0);
            self.mono_pages.push(std::mem::replace(pixels, fresh));
        }
    }
    pub fn seal_color(&mut self, pixels: &mut Vec<u8>) {
        if std::mem::take(&mut self.color_used) {
            let mut fresh = self.spare_color.pop().unwrap_or_default();
            fresh.resize(pixels.len(), 0);
            self.color_pages.push(std::mem::replace(pixels, fresh));
        }
    }
    pub fn push_clip(&mut self, bounds: [f32; 4], radii: Radii) {
        // The hardware mask holds one curve. Only isolate when the inner
        // box can touch a corner square of the current rounded ancestor.
        if let Some(outer) = self.clips.rounded.last() {
            let [l, t, r, b] = outer.bounds;
            let [tl, tr, br, bl] = outer.radii;
            let [x, y, u, v] = bounds;
            let safe = x >= l
                && y >= t
                && u <= r
                && v <= b
                && (x >= l + tl || y >= t + tl)
                && (u <= r - tr || y >= t + tr)
                && (u <= r - br || v <= b - br)
                && (x >= l + bl || v <= b - bl);
            if !safe {
                // Preserve device coordinates for paths, fixed nodes and glyphs.
                let clip = self.clips.rect;
                let (w, h) = self.scene.target_size();
                self.push_layer(0, 0, w as i32, h as i32);
                self.clips.isolated = true;
                self.set_clip(clip);
            }
        }
        let [x, y, u, v] = bounds;
        self.clips.rounded.push(Rounded {
            bounds,
            radii: fit_radii(x, y, u, v, radii),
        });
    }
    pub fn pop_clip(&mut self) {
        self.clips.rounded.pop().expect("missing rounded clip");
        if self.clips.isolated && self.clips.rounded.is_empty() {
            self.pop_layer();
        }
    }
    /// Out of the rounded clips, and of the layers that are only there for them, to draw what they do not clip. A layer that is
    /// left is drawn; `enter_clips` goes on in another one.
    pub fn leave_clips(&mut self) -> Vec<Clips> {
        let mut left = Vec::new();
        while self.clips.isolated {
            let layer = self.parents.pop().expect("missing layer");
            left.push(std::mem::replace(&mut self.clips, layer));
            self.scene.pop_layer();
        }
        left.push(Clips { rect: self.clips.rect, rounded: std::mem::take(&mut self.clips.rounded), isolated: false });
        left
    }
    pub fn enter_clips(&mut self, mut left: Vec<Clips>) {
        self.clips = left.pop().expect("the clips that were left");
        let (w, h) = self.scene.target_size();
        while let Some(clips) = left.pop() {
            self.push_layer(0, 0, w as i32, h as i32);
            self.clips = clips;
        }
    }
    pub fn push_layer(&mut self, x: i32, y: i32, w: i32, h: i32) {
        self.scene.push_layer(LayerDesc {
            x,
            y,
            width: w as u32,
            height: h as u32,
            transform: Affine::IDENTITY,
            opacity: 1.,
            mask: self.mask(),
            clip: None,
        });
        self.parents.push(std::mem::take(&mut self.clips));
        self.set_clip([0, 0, w, h]);
    }
    pub fn restore_clips(&mut self) {
        assert!(self.clips.rounded.is_empty());
        self.clips = self.parents.pop().expect("missing layer");
    }
    pub fn pop_layer(&mut self) {
        self.restore_clips();
        self.scene.pop_layer();
    }
    pub fn finish(&mut self, clear: u32) -> Scene {
        assert!(self.parents.is_empty() && self.clips.rounded.is_empty());
        let mut scene = std::mem::replace(&mut self.scene, SceneBuilder::new(0, 0, Rgba::TRANSPARENT, Order::Reorder)).finish();
        scene.clear = Rgba::from_u32(clear);
        // Only the final page of each atlas is still live. Layers may have
        // closed before a subsequent glyph sealed their page.
        for b in scene.passes.iter_mut().flat_map(|p| &mut p.batches) {
            b.texture = match b.texture {
                TextureId::MonoPage(i) if i as usize == self.mono_pages.len() => TextureId::MonoAtlas,
                TextureId::PolyPage(i) if i as usize == self.color_pages.len() => TextureId::PolyAtlas,
                t => t,
            };
        }
        scene
    }
    pub fn recycle(&mut self) {
        self.mono_used = false;
        self.color_used = false;
        // Bound idle atlas storage to four overflow pages per format.
        self.spare_mono.extend(self.mono_pages.drain(..).take(4 - self.spare_mono.len()));
        self.spare_color.extend(self.color_pages.drain(..).take(4 - self.spare_color.len()));
    }
}
/// Corner radii [top left, top right, bottom right, bottom left] (device pixels). When all four are equal the result is bit-identical to a single radius.
pub type Radii = [f32; 4];

/// All four corners the same.
#[inline]
pub fn uniform(r: &Radii) -> bool {
    r[1] == r[0] && r[2] == r[0] && r[3] == r[0]
}

/// Some corner is greater than 0.
#[inline]
pub fn any_round(r: &Radii) -> bool {
    r.iter().any(|&v| v > 0.0)
}

/// Radii used for drawing: as CSS border-radius, when two adjacent corners on an edge of [x0, x1) × [y0, y1) add to more than the edge, all four shrink by one factor (CSS Backgrounds 3
/// §5.5); negative counts as 0. Equal corners give min(r, width / 2, height / 2) bit for bit (golden images with equal corners are unchanged).
pub fn fit_radii(x0: f32, y0: f32, x1: f32, y1: f32, r: Radii) -> Radii {
    let w = x1 - x0;
    let h = y1 - y0;
    if uniform(&r) {
        return [fmin(r[0], fmin(w / 2.0, h / 2.0)); 4];
    }
    let r = r.map(|v| if v > 0.0 { v } else { 0.0 });
    let mut f = 1.0f32;
    for (len, a, b) in [(w, r[0], r[1]), (w, r[3], r[2]), (h, r[0], r[3]), (h, r[1], r[2])] {
        let sum = a + b;
        if sum > len && sum > 0.0 {
            f = fmin(f, if len > 0.0 { len / sum } else { 0.0 });
        }
    }
    if f < 1.0 { r.map(|v| v * f) } else { r }
}

/// Point `(px, py)` lies inside `[x0, x1) × [y0, y1)` clipped by CSS-fitted corner `radii`.
pub fn rounded_rect_contains([x0, y0, x1, y1]: [f32; 4], radii: Radii, px: f32, py: f32) -> bool {
    if !(px >= x0 && px < x1 && py >= y0 && py < y1) {
        return false;
    }
    if !any_round(&radii) {
        return true;
    }
    let [tl, tr, br, bl] = fit_radii(x0, y0, x1, y1, radii);
    if tl > 0.0 && px < x0 + tl && py < y0 + tl {
        let (dx, dy) = (x0 + tl - px, y0 + tl - py);
        if dx * dx + dy * dy > tl * tl {
            return false;
        }
    }
    if tr > 0.0 && px > x1 - tr && py < y0 + tr {
        let (dx, dy) = (px - (x1 - tr), y0 + tr - py);
        if dx * dx + dy * dy > tr * tr {
            return false;
        }
    }
    if br > 0.0 && px > x1 - br && py > y1 - br {
        let (dx, dy) = (px - (x1 - br), py - (y1 - br));
        if dx * dx + dy * dy > br * br {
            return false;
        }
    }
    if bl > 0.0 && px < x0 + bl && py > y1 - bl {
        let (dx, dy) = (x0 + bl - px, py - (y1 - bl));
        if dx * dx + dy * dy > bl * bl {
            return false;
        }
    }
    true
}

/// Inner overflow clip test matching `Comp::paint_node`: outer radii are fitted to the full border box
/// `[x0, y0, x1, y0 + full_h]`, borders `[top, right, bottom, left]` are inset from `[x0, y0, x1, y1]`,
/// and inner corner radii subtract the narrowest border side.
pub fn inner_clip_contains(
    [x0, y0, x1, y1]: [f32; 4],
    full_h: f32,
    radii: Radii,
    [bt, br, bb, bl]: [f32; 4],
    px: f32,
    py: f32,
) -> bool {
    let r = if uniform(&radii) { radii } else { fit_radii(x0, y0, x1, y0 + full_h, radii) };
    let bi = bt.min(br).min(bb).min(bl);
    let ri = r.map(|v| (v - bi).max(0.0));
    rounded_rect_contains([x0 + bl, y0 + bt, x1 - br, y1 - bb], ri, px, py)
}

/// Rectangular clip on the tree walk side (target size and current clip).
#[derive(Clone, Copy, Debug)]
pub struct ClipState {
    pub w: i32,
    pub h: i32,
    pub x0: i32,
    pub y0: i32,
    pub x1: i32,
    pub y1: i32,
}

impl ClipState {
    pub fn new(w: i32, h: i32) -> Self {
        ClipState {
            w,
            h,
            x0: 0,
            y0: 0,
            x1: w,
            y1: h,
        }
    }

    /// Clamp to the target.
    pub fn set(&mut self, x0: i32, y0: i32, x1: i32, y1: i32) -> [i32; 4] {
        self.x0 = max32(x0, 0);
        self.y0 = max32(y0, 0);
        // Nothing in between is an empty rectangle, not one with its edges the wrong way round
        self.x1 = max32(min32(x1, self.w), self.x0);
        self.y1 = max32(min32(y1, self.h), self.y0);
        [self.x0, self.y0, self.x1, self.y1]
    }

    /// Only what is also within `to`, rounded to whole pixels.
    pub fn narrow(&mut self, to: [f32; 4]) -> [i32; 4] {
        let [x0, y0, x1, y1] = to.map(|v| sat((v + 0.5).floor()));
        self.set(max32(self.x0, x0), max32(self.y0, y0), min32(self.x1, x1), min32(self.y1, y1))
    }

    pub fn empty(&self) -> bool {
        self.x0 >= self.x1 || self.y0 >= self.y1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_masks_reject_nested_curves_and_offscreen_composition() {
        let mut frame = FrameBuilder::default();
        frame.begin(400, 300);
        assert!(frame.platform_clip().unwrap().is_none());
        frame.push_clip([10., 20., 300., 230.], [20.; 4]);
        assert_eq!(frame.platform_clip().unwrap().unwrap().radii, [20.; 4]);
        frame.push_clip([20., 30., 250., 210.], [10.; 4]);
        assert_eq!(frame.platform_clip().unwrap_err(), "nested-rounded");
        frame.pop_clip();
        frame.push_layer(0, 0, 100, 100);
        assert_eq!(frame.platform_clip().unwrap_err(), "offscreen");
    }

    #[test]
    fn nested_clip_inside_safe_strip_needs_no_layer() {
        let mut frame = FrameBuilder::default();
        frame.begin(100, 100);
        frame.push_clip([0., 0., 100., 100.], [40.; 4]);
        frame.push_clip([40., 0., 60., 100.], [5.; 4]);
        frame.pop_clip();
        frame.pop_clip();
        assert_eq!(frame.finish(0).passes.len(), 1);
    }

    #[test]
    fn fit_radii_scales_unequal_corners_like_css() {
        // Equal corners: min(r, width / 2, height / 2).
        assert_eq!(fit_radii(0.0, 0.0, 100.0, 40.0, [9999.0; 4]), [20.0; 4]);
        assert_eq!(fit_radii(0.0, 0.0, 100.0, 40.0, [6.0; 4]), [6.0; 4]);
        // rounded-t-full: adjacent corners on each edge do not exceed it; one factor for all four (the left edge 9999 + 0 > 40 sets it).
        assert_eq!(fit_radii(0.0, 0.0, 100.0, 40.0, [9999.0, 9999.0, 0.0, 0.0]), [40.0, 40.0, 0.0, 0.0]);
        // Unchanged when it fits; negative counts as 0.
        assert_eq!(fit_radii(0.0, 0.0, 100.0, 40.0, [30.0, 10.0, -2.0, 0.0]), [30.0, 10.0, 0.0, 0.0]);
        // Top edge 60 + 60 > 100: scale by 100 / 120.
        let r = fit_radii(0.0, 0.0, 100.0, 200.0, [60.0, 60.0, 0.0, 0.0]);
        assert!((r[0] - 50.0).abs() < 1e-9 && (r[1] - 50.0).abs() < 1e-9 && r[2] == 0.0);
        assert!(uniform(&[1.0; 4]) && !uniform(&[1.0, 1.0, 1.0, 0.0]));
        assert!(any_round(&[0.0, 0.0, 0.5, 0.0]) && !any_round(&[0.0, -1.0, 0.0, 0.0]));
    }

    #[test]
    fn inner_clip_contains_respects_borders_and_css_radii() {
        assert!(!inner_clip_contains([0.0, 0.0, 100.0, 100.0], 100.0, [50.0; 4], [0.0; 4], 2.0, 2.0));
        assert!(inner_clip_contains([0.0, 0.0, 100.0, 100.0], 100.0, [50.0; 4], [0.0; 4], 50.0, 50.0));
        assert!(!inner_clip_contains([0.0, 0.0, 100.0, 100.0], 100.0, [0.0; 4], [10.0, 0.0, 0.0, 12.0], 8.0, 50.0));
        assert!(inner_clip_contains([0.0, 0.0, 100.0, 100.0], 100.0, [0.0; 4], [10.0, 0.0, 0.0, 12.0], 13.0, 11.0));
    }
}

#[test]
#[should_panic(expected = "missing layer")]
fn rejects_orphan_composite() {
    FrameBuilder::default().pop_layer();
}

#[test]
fn atlas_reuses_multiple_pages_without_mutating_readers() {
    let mut b = FrameBuilder::default();
    let mut pixels = vec![0u8; 64];
    let mut first = Vec::new();
    for frame in 0..2 {
        b.begin(10, 10);
        for i in 0..4 {
            pixels.fill(i);
            b.mono_used = true;
            b.seal_mono(&mut pixels);
        }
        for (i, page) in b.mono_pages.iter().enumerate() {
            assert_eq!(page, &[i as u8; 64]);
        }
        if frame == 0 {
            first.extend(b.mono_pages.iter().map(|p| p.as_ptr()));
        } else {
            // The first sealed buffer was the active page at frame start.
            let reused = b.mono_pages[1..].iter().filter(|p| first.contains(&p.as_ptr())).count();
            assert_eq!(reused, 3);
        }
        b.finish(0);
        b.recycle();
        assert_eq!(b.spare_mono.len(), 4);
    }
}
