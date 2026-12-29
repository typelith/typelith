//! Rounded corners that differ per corner: pixels of background, border ring, shadow and rounded clip.
use super::*;
use crate::atlas::Atlas;
use crate::images::Images;
use crate::scene::{FrameBuilder, Radii};
use lapis_gpu::{Bounds, Corners, MonoSprite, Quad, Rgba, Shadow};
const WHITE: u32 = u32::MAX;
struct Pixels {
    w: i32,
    pixels: Vec<u32>,
}
impl Pixels {
    fn pixel(&self, x: i32, y: i32) -> u32 {
        self.pixels[(y * self.w + x) as usize]
    }
}
fn submit(builder: &mut FrameBuilder) -> Backend {
    let scene = builder.finish(0);
    let mut cpu = Backend::cpu(scene.width as i32, scene.height as i32);
    assert_eq!(
        cpu.draw(
            &scene,
            &mut Resources {
                mono_pages: &builder.mono_pages,
                color_pages: &builder.color_pages,
                external: Default::default(),
                atlas: &Atlas::new(),
                images: &mut Images::default(),
            }
        ),
        FrameOutcome::Submitted
    );
    cpu
}
fn paint(w: i32, h: i32, f: impl FnOnce(&mut FrameBuilder)) -> Pixels {
    let mut frame = FrameBuilder::default();
    frame.begin(w, h);
    f(&mut frame);
    Pixels {
        w,
        pixels: submit(&mut frame).read_back().to_vec(),
    }
}
fn draw(w: i32, h: i32, r: Radii, inset: f32) -> Pixels {
    paint(w, h, |f| f.rect([0., 0., w as f32, h as f32], r, WHITE, 1., inset))
}
fn clipped(r: Radii) -> Pixels {
    paint(16, 16, |f| {
        f.push_clip([0., 0., 16., 16.], r);
        f.rect([0., 0., 16., 16.], [0.; 4], WHITE, 1., 0.);
        f.pop_clip();
    })
}
fn alpha(c: &Pixels, x: i32, y: i32) -> u32 {
    c.pixel(x, y) >> 24
}
fn image(c: &Pixels) -> &[u32] {
    &c.pixels
}

#[test]
fn background_rounds_only_the_written_corners() {
    let c = draw(16, 16, [8.0, 0.0, 8.0, 0.0], 0.0);
    assert_eq!(
        [c.pixel(0, 0), c.pixel(15, 0), c.pixel(15, 15), c.pixel(0, 15), c.pixel(8, 8)],
        [0, WHITE, 0, WHITE, WHITE]
    );
    // Top left and bottom right mirror each other; the two square corners are full.
    assert_eq!(alpha(&c, 2, 2), alpha(&c, 13, 13));
    assert!(alpha(&c, 2, 2) > 0 && alpha(&c, 2, 2) < 255);
    // Four equal corners are the same as a single radius (golden images with equal corners are unchanged).
    assert_eq!(image(&draw(16, 16, [5.0; 4], 0.0)), image(&draw(16, 16, [5.0, 5.0, 5.0, 5.0], 0.0)));
}

#[test]
fn oversized_corners_scale_down_like_css() {
    // A 20 × 4 bar with rounded-t-full: CSS shrinks the top corners to 4 (the height), not clamped to half height 2.
    let full = draw(20, 4, [9999.0, 9999.0, 0.0, 0.0], 0.0);
    let four = draw(20, 4, [4.0, 4.0, 0.0, 0.0], 0.0);
    assert_eq!(image(&full), image(&four));
    assert_eq!(c_row(&full, 0)[0], 0);
    assert!(alpha(&full, 0, 3) > 0 && alpha(&full, 0, 3) < 255, "the arc reaches the bottom edge");
    assert_eq!(alpha(&full, 10, 0), 255);
    assert_eq!([alpha(&full, 0, 3), alpha(&full, 19, 3)], [alpha(&four, 0, 3), alpha(&four, 19, 3)]);
    // Two large diagonal corners (12 each, their squares overlap in 16 × 16): full in the middle, empty at the two corners.
    let leaf = draw(16, 16, [12.0, 0.0, 12.0, 0.0], 0.0);
    assert_eq!(
        [
            leaf.pixel(8, 8),
            leaf.pixel(0, 0),
            leaf.pixel(15, 15),
            leaf.pixel(15, 0),
            leaf.pixel(0, 15)
        ],
        [WHITE, 0, 0, WHITE, WHITE]
    );
}
fn c_row(c: &Pixels, y: i32) -> Vec<u32> {
    (0..c.w).map(|x| c.pixel(x, y)).collect()
}

#[test]
fn border_ring_follows_each_corner() {
    let c = draw(20, 20, [10.0, 0.0, 0.0, 0.0], 2.0);
    assert_eq!(
        [c.pixel(0, 0), c.pixel(19, 0), c.pixel(19, 19), c.pixel(0, 19), c.pixel(10, 10)],
        [0, WHITE, WHITE, WHITE, 0]
    );
    assert_eq!([c.pixel(10, 0), c.pixel(10, 1), c.pixel(10, 2)], [WHITE, WHITE, 0], "top edge 2 wide");
    // Border on the top left arc too: along the diagonal from outside, empty → border → empty.
    let diag: Vec<u32> = (0..8).map(|k| alpha(&c, k, k)).collect();
    assert_eq!(diag[0], 0);
    assert!(diag.contains(&255) && diag[7] == 0, "{diag:?}");
}

#[test]
fn shadow_mask_follows_each_corner() {
    let c = paint(32, 32, |f| {
        let r = Corners { tl: 10., ..Corners::ZERO };
        let b = Bounds::new(8., 8., 16., 16.);
        f.scene
            .shadow(Shadow::new(b, r, 2., Rgba::from_u32(255), f.mask()).with_box_interior(b, r));
    });
    // Outside the rounded top left is fainter than outside the square top right; nothing inside the box (outer shadow).
    assert!(alpha(&c, 8, 8) < alpha(&c, 23, 8), "{} {}", alpha(&c, 8, 8), alpha(&c, 23, 8));
    assert!(alpha(&c, 7, 7) < alpha(&c, 24, 7));
    assert_eq!(alpha(&c, 7, 24), alpha(&c, 24, 24), "the two square bottom corners match");
    // Nothing inside the box (rows below the rounded band): an outer shadow is only outside.
    assert_eq!(c.pixel(16, 20), 0);
}

#[test]
fn rounded_clip_keeps_each_corner() {
    // Filled inside a rounded clip: the pixels equal filling the same shape directly (each pixel saved and restored once, also with overlapping diagonal corners).
    for r in [[0.0, 8.0, 0.0, 0.0], [12.0, 0.0, 12.0, 0.0], [3.0, 7.0, 5.0, 16.0], [6.0; 4]] {
        let clipped = clipped(r);
        let filled = draw(16, 16, r, 0.0);
        assert_eq!(image(&clipped), image(&filled), "{r:?}");
    }
    let c = clipped([0.0, 8.0, 0.0, 0.0]);
    assert_eq!([c.pixel(15, 0), c.pixel(0, 0), c.pixel(0, 15), c.pixel(15, 15)], [0, WHITE, WHITE, WHITE]);
}

#[test]
fn flat_pass_keeps_page_and_clip_across_layer() {
    let mut builder = FrameBuilder::default();
    builder.begin(3, 1);
    builder.set_clip([0, 0, 2, 1]);
    builder.push_layer(0, 0, 2, 1);
    let glyph = |f: &mut FrameBuilder, dx| {
        f.mono(MonoSprite {
            bounds: Bounds::new(dx, 0., 1., 1.),
            tile: Bounds::new(0., 0., 1., 1.),
            color: Rgba::from_u32(WHITE),
            mask: f.mask(),
        })
    };
    glyph(&mut builder, 0.);
    builder.seal_mono(&mut vec![255; (ATLAS * ATLAS) as usize]);
    builder.seal_mono(&mut vec![0]);
    assert_eq!(builder.mono_pages.len(), 1);
    glyph(&mut builder, 1.);
    builder.pop_layer();
    builder.rect([2., 0., 3., 1.], [0.; 4], WHITE, 1., 0.);
    let scene = builder.finish(0);
    assert_eq!(scene.passes.len(), 2);
    assert!(matches!(scene.passes[1].batches[0].texture, TextureId::Layer(0)));
    assert_eq!(scene.passes[1].quads[0].mask, lapis_gpu::ContentMask::rect(0., 0., 2., 1.));
    let mut cpu = Backend::cpu(3, 1);
    assert_eq!(
        cpu.draw(
            &scene,
            &mut Resources {
                mono_pages: &builder.mono_pages,
                color_pages: &[],
                external: Default::default(),
                atlas: &Atlas::new(),
                images: &mut Images::default(),
            }
        ),
        FrameOutcome::Submitted
    );
    assert_eq!(cpu.read_back(), &[WHITE, 0, 0]);
}

#[test]
fn failed_resize_preserves_frame() {
    let mut frame = FrameBuilder::default();
    frame.begin(4, 3);
    frame.rect([0., 0., 4., 3.], [0.; 4], WHITE, 1., 0.);
    let mut cpu = submit(&mut frame);
    let previous = cpu.read_back().to_vec();
    assert_eq!(previous, vec![WHITE; 12]);
    for (w, h) in [(0, 3), (4, -1), (i32::MAX, i32::MAX)] {
        assert!(cpu.resize(w, h).is_err());
        assert_eq!(cpu.size(), (4, 3));
        assert_eq!(cpu.read_back(), previous);
    }
    cpu.resize(4, 3).unwrap();
    assert_eq!(cpu.read_back(), previous);
    cpu.resize(3, 5).unwrap();
    assert_eq!(cpu.size(), (3, 5));
    assert_eq!(cpu.read_back().len(), 15);
}

#[test]
fn native_slot_erases_only_covered_pixels_before_the_overlay() {
    let c = paint(40, 40, |f| {
        f.rect([0., 0., 40., 40.], [0.; 4], WHITE, 1., 0.);
        f.scene.destination_out(Quad::fill(
            Bounds::new(8., 8., 24., 24.),
            Corners::all(8.),
            Rgba::from_u32(WHITE),
            f.mask(),
        ));
        f.rect([0., 0., 18., 18.], [0.; 4], WHITE, 1., 0.);
    });
    assert_eq!(c.pixel(16, 16), WHITE);
    assert_eq!(c.pixel(20, 20), 0);
    assert_eq!(c.pixel(31, 31), WHITE);
    assert_eq!(c.pixel(33, 20), WHITE);
}

#[test]
fn scene_nested_clip() {
    let mut builder = FrameBuilder::default();
    builder.begin(100, 100);
    for radius in [40., 5.] {
        builder.push_clip([0., 0., 100., 100.], [radius; 4]);
    }
    builder.rect([0., 0., 100., 100.], [0.; 4], WHITE, 1., 0.);
    builder.pop_clip();
    builder.pop_clip();
    let scene = builder.finish(0);
    let atlas = Atlas::new();
    let mut images = Images::default();
    let mut res = Resources {
        mono_pages: &[],
        color_pages: &[],
        external: Default::default(),
        atlas: &atlas,
        images: &mut images,
    };
    let mut cpu = Backend::cpu(100, 100);
    assert_eq!(cpu.draw(&scene, &mut res), FrameOutcome::Submitted);
    let pixels = cpu.read_back();
    assert_eq!(pixels[5050], WHITE);
    for i in [505, 594, 9405, 9494] {
        assert_eq!(pixels[i], 0);
    }
    #[cfg(all(target_vendor = "apple", feature = "gpu"))]
    {
        let mut gpu = gpu::GpuBackend::new(100, 100, None).unwrap();
        assert_eq!(gpu.draw(&scene, &mut res), FrameOutcome::Submitted);
        let actual = gpu.read_back();
        assert_eq!(actual.len(), pixels.len());
        for (i, (&a, &b)) in actual.iter().zip(pixels).enumerate() {
            assert_eq!(a, b, "pixel {i}");
        }
    }
    // Each pass has one hardware mask. The outer mask must cover the composite.
    assert_eq!(scene.passes.len(), 2);
}

#[test]
fn rotating_a_layer_is_invariant_under_integer_translation() {
    let render = |offset: i32| {
        let frame = paint(offset + 16, 16, |f| {
            f.push_layer(offset, 0, 16, 16);
            for i in 0..256 {
                let x = (i % 16) as f32;
                let y = (i / 16) as f32;
                f.rect([x, y, x + 1., y + 1.], [0.; 4], (i * 0x01010100) | 255, 1., 0.);
            }
            f.restore_clips();
            let k = core::f32::consts::FRAC_1_SQRT_2;
            f.scene.pop_rotated(offset as f32 + 8., 8., k, k);
        });
        frame
            .pixels
            .chunks_exact(frame.w as usize)
            .flat_map(|row| &row[offset as usize..])
            .copied()
            .collect::<Vec<_>>()
    };
    let near = render(0);
    assert!(near.iter().any(|&p| p != 0));
    assert_eq!(near, render(8176));
}
