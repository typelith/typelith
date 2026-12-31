//! Repaint only what changed when a frame is one self-contained quad pass, as a blinking caret is. Textures, offscreen
//! passes and destination-out carry no revision to compare, so any other scene repaints everything and drops the baseline.
//! A backend keeps the baseline only once its target holds the frame, and drops it when the target is resized.
use crate::math::{raster_rect, to_pix, PixRect};
use crate::{Batch, Kind, Quad, Rgba, Scene, Target, TextureId};

#[derive(Default)]
pub(crate) struct Retained {
    clear: Rgba,
    quads: Vec<Quad>,
}

pub(crate) fn independent(scene: &Scene) -> Option<&[Quad]> {
    let [p] = scene.passes.as_slice() else { return None };
    if p.target() != Target::Main || !scene.covers.is_empty() { return None; }
    let expected = Batch { kind: Kind::Quad, texture: TextureId::None, start: 0, count: p.quads.len() as u32 };
    if p.batches != [expected] && !(p.batches.is_empty() && p.quads.is_empty()) { return None; }
    Some(&p.quads)
}

impl Retained {
    pub(crate) fn remember(&mut self, clear: Rgba, quads: &[Quad]) {
        self.clear = clear;
        self.quads.clear();
        self.quads.extend_from_slice(quads);
    }

    /// The pixels under every quad between the common head and tail of the two lists, each grown by `pad` as its rasterizer
    /// grows it; None repaints everything.
    pub(crate) fn damage(&self, scene: &Scene, next: &[Quad], pad: f32) -> Option<PixRect> {
        if self.clear != scene.clear { return None; }
        let old = &self.quads;
        let head = old.iter().zip(next).take_while(|(a, b)| a == b).count();
        let tail = old[head..].iter().rev().zip(next[head..].iter().rev()).take_while(|(a, b)| a == b).count();
        let (w, h) = (scene.width, scene.height);
        let mut area = PixRect { x0: w as i32, y0: h as i32, x1: 0, y1: 0 };
        for q in old[head..old.len() - tail].iter().chain(&next[head..next.len() - tail]) {
            let b = q.bounds;
            let r = to_pix(raster_rect(b.x, b.y, b.x + b.w, b.y + b.h, pad, &q.mask), w, h);
            if !r.is_empty() {
                area = PixRect { x0: area.x0.min(r.x0), y0: area.y0.min(r.y0), x1: area.x1.max(r.x1), y1: area.y1.max(r.y1) };
            }
        }
        Some(area)
    }
}

/// The scene whose quads touch `area`: drawn inside it, over the retained frame.
#[cfg(any(feature = "vulkan", test))]
pub(crate) fn replay(scene: &Scene, quads: &[Quad], area: PixRect) -> Scene {
    let (w, h) = (scene.width, scene.height);
    let mut b = crate::SceneBuilder::new(w, h, scene.clear, crate::Order::Painter);
    for q in quads {
        if area.overlaps(&crate::math::quad_rect(q, w, h)) { b.quad(*q); }
    }
    b.finish()
}

/// What a GPU does with the damage (scissored replay over the retained frame), with the reference rasterizer: every frame
/// must equal the full one, at the reference's own pad and at the GPU's.
#[test]
fn a_replay_over_the_retained_frame_equals_the_full_frame() {
    use crate::{cpu::CpuBackend, Backend, BackendOptions, Bounds, ContentMask, Corners, Order, SceneBuilder};
    const W: u32 = 64;
    let render = |scene: &Scene| {
        let mut cpu = CpuBackend::new(&BackendOptions { width: W, height: W, mono_atlas: 1, poly_atlas: 1, path_atlas: 1, ..BackendOptions::default() });
        cpu.render(scene).unwrap();
        cpu.pixels().to_vec()
    };
    let quad = |x: f32, y: f32, w: f32, color: u32| Quad::fill(Bounds::new(x, y, w, 9.5), Corners::ZERO, Rgba::from_u32(color).scale(0.7), ContentMask::NONE);
    let base: Vec<Quad> = (0..6).map(|i| quad(i as f32 * 8.3, i as f32 * 7.7, 14.4, 0x3377bbff + i * 0x10_0000)).collect();
    let edit = |f: &dyn Fn(&mut Vec<Quad>)| { let mut q = base.clone(); f(&mut q); q };
    let mut clipped = quad(20.5, 20.5, 30., 0xff0000ff);
    clipped.mask.x1 = 33.25;
    let frames = [
        base.clone(),
        edit(&|q| q.insert(3, quad(2.5, 40.25, 5., 0xffffffff))),
        edit(&|q| q.insert(3, quad(6.5, 40.25, 5., 0xffffffff))),
        edit(&|q| { q.remove(1); }),
        edit(&|q| q.swap(1, 2)),
        edit(&|q| q.insert(0, clipped)),
        edit(&|q| q[5].background = Rgba::from_u32(0x00ff00ff)),
        edit(&|q| q.truncate(2)),
        Vec::new(),
        base.clone(),
    ];
    for pad in [0., 1.] {
        let mut retained: Option<(Retained, Vec<u8>)> = None;
        for (i, quads) in frames.iter().enumerate() {
            let mut b = SceneBuilder::new(W, W, Rgba::from_u32(0x112233ff), Order::Painter);
            for q in quads { b.quad(*q); }
            let scene = b.finish();
            let (next, full) = (independent(&scene).unwrap(), render(&scene));
            if let Some((r, mut pixels)) = retained.take() {
                let area = r.damage(&scene, next, pad).unwrap();
                if i == 1 { assert!(area.x1 <= 9 && area.y0 >= 39, "an insertion leaves the quads after it alone: {area:?}"); }
                let patch = render(&replay(&scene, next, area));
                for y in area.y0..area.y1 {
                    let row = |x: i32| ((y * W as i32 + x) * 4) as usize;
                    pixels[row(area.x0)..row(area.x1)].copy_from_slice(&patch[row(area.x0)..row(area.x1)]);
                }
                assert!(pixels == full, "frame {i}, pad {pad}");
            }
            let mut r = Retained::default();
            r.remember(scene.clear, next);
            assert!(r.damage(&scene, next, pad).unwrap().is_empty());
            retained = Some((r, full));
        }
    }
}
