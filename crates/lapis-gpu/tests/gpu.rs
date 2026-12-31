//! Comparison of the GPU backends with the CPU reference that uses the same formulas.
//!
//! - Each scene: the CPU reference draws it in "strict order" and "reordered", which must be bit-identical (reordering only moves non-overlapping primitives); the CPU checksum is pinned as a golden value
//!   (deterministic: bit-identical across platforms).
//! - With Vulkan (lavapipe is enough): the same scene is drawn on Vulkan and compared with the CPU within a tolerance
//!   (maximum per-channel difference, fraction of pixels differing by more than 1/255); PNGs go to out/frames/gpu-<scene>.png (with -cpu.png and -diff.png). Drawing a frame twice, and again with
//!   a new backend, gives the same checksum.
//! - Without Vulkan these do not run and each prints `NOT-RUN environment <test name>`; with `LITH_UI_TEST_REQUIRE_GPU=1` (CI) they fail instead.
#![cfg_attr(not(any(feature = "vulkan", target_os = "macos", target_os = "ios")), allow(dead_code))]

use lapis_gpu::cpu::{present, CpuBackend};
#[path = "common/demo.rs"]
mod demo;
#[path = "common/not_run.rs"]
mod not_run;
use demo::SCENES;
use lapis_gpu::*;
use std::path::PathBuf;

fn opts(w: u32, h: u32) -> BackendOptions {
    BackendOptions { width: w, height: h, mono_atlas: 256, poly_atlas: 64, path_atlas: 128, ..BackendOptions::default() }
}

fn check_resize_rejection(b: &mut impl Backend) {
    let size = b.size();
    let frame = b.read_back().unwrap();
    for (w, h) in [(0, 1), (1, 0), (16385, 1), (u32::MAX, u32::MAX)] {
        assert!(b.resize(w, h).is_err());
        assert_eq!(b.size(), size);
        assert_eq!(b.read_back().unwrap(), frame);
    }
}

#[test]
fn cpu_resize_is_transactional() {
    let mut cpu = CpuBackend::new(&opts(2, 2));
    let scene = SceneBuilder::new(2, 2, Rgba::from_u32(0x123456ff), Order::Painter).finish();
    cpu.render(&scene).unwrap();
    check_resize_rejection(&mut cpu);
    cpu.resize(5, 3).unwrap();
    assert_eq!(cpu.size(), (5, 3));
    assert_eq!(cpu.pixels().len(), 5 * 3 * 4);
}

fn cpu_render(scene: &Scene) -> Vec<u8> {
    let mut b = CpuBackend::new(&opts(scene.width, scene.height));
    demo::upload_textures(&mut b).unwrap();
    b.render(scene).unwrap();
    b.read_back().unwrap()
}

#[cfg(feature = "vulkan")]
fn vulkan(w: u32, h: u32) -> Option<lapis_gpu::vulkan::VulkanBackend> {
    match lapis_gpu::vulkan::VulkanBackend::new(&opts(w, h)) {
        Ok(mut b) => {
            demo::upload_textures(&mut b).unwrap();
            Some(b)
        }
        Err(Error::Unavailable(why)) => {
            if std::env::var("LITH_UI_TEST_REQUIRE_GPU").map(|v| v == "1").unwrap_or(false) {
                panic!("LITH_UI_TEST_REQUIRE_GPU=1 but Vulkan is unavailable: {why}");
            }
            not_run::not_run(format_args!("no Vulkan device ({why})"));
            None
        }
        Err(e) => panic!("vulkan backend: {e}"),
    }
}

fn frames_dir() -> PathBuf {
    let d = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../out/frames");
    std::fs::create_dir_all(&d).unwrap();
    d
}

/// Premultiplied → unpremultiplied PNG.
fn save_png(name: &str, w: u32, h: u32, premul: &[u8]) {
    let mut px = premul.to_vec();
    for p in px.as_chunks_mut::<4>().0 {
        let a = p[3] as u32;
        if a != 0 && a != 255 {
            for ch in &mut p[..3] {
                *ch = ((*ch as u32 * 255 + a / 2) / a).min(255) as u8;
            }
        }
    }
    let f = std::fs::File::create(frames_dir().join(name)).unwrap();
    let mut enc = png::Encoder::new(std::io::BufWriter::new(f), w, h);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().unwrap().write_image_data(&px).unwrap();
}

#[derive(Debug, Clone, Copy)]
struct Diff {
    max: u8,
    /// Fraction of pixels with any channel differing
    differ: f64,
    /// Fraction of pixels with a channel differing by more than 1
    over1: f64,
}

fn diff(a: &[u8], b: &[u8]) -> Diff {
    assert_eq!(a.len(), b.len());
    let (mut max, mut n_diff, mut n_over) = (0u8, 0usize, 0usize);
    for (p, q) in a.as_chunks::<4>().0.iter().zip(b.as_chunks::<4>().0) {
        let d = p.iter().zip(q).map(|(x, y)| x.abs_diff(*y)).max().unwrap();
        max = max.max(d);
        if d > 0 {
            n_diff += 1;
        }
        if d > 1 {
            n_over += 1;
        }
    }
    let n = (a.len() / 4) as f64;
    Diff { max, differ: n_diff as f64 / n, over1: n_over as f64 / n }
}

fn diff_image(a: &[u8], b: &[u8]) -> Vec<u8> {
    a.as_chunks::<4>().0.iter()
        .zip(b.as_chunks::<4>().0)
        .flat_map(|(p, q)| {
            let d = p.iter().zip(q).map(|(x, y)| x.abs_diff(*y)).max().unwrap();
            let v = if d == 0 { 0 } else { 64 + (d as u32 * 48).min(191) as u8 };
            [v, if d > 1 { 0 } else { v / 2 }, 0, 255]
        })
        .collect()
}

/// Golden checksums of the CPU reference (FNV-1a, Order::Painter). Update them here when a formula changes (and say why).
const CPU_GOLDEN: &[(&str, u32)] = &[
    ("quads", 0x615c0856),
    ("shadows", 0xe83824e8),
    ("rings", 0x74ad2bf5),
    ("glyphs", 0x7e2e1081),
    ("icons", 0xcf641474),
    ("images", 0x0f669e88),
    ("layers", 0xf32b1dc9),
    ("scroll", 0x45447f87),
    ("overlap", 0x2fe4c204),
    ("cards200", 0x2b14d165),
    ("corners", 0x81a259cf),
    // Paths: PathCover (lapis_path::mesh::raster, MAX) + PathSprite (per texel)
    ("path_ring", 0xfd2267a7),
    ("path_pie", 0x311046e6),
    ("path_stroke", 0x0f952113),
    ("path_hair", 0xb7840a2e),
    // Gradients (linear, objectBoundingBox, off-center radial, repeat, reflect) and clipPath (layer compositing multiplied by clip path coverage)
    ("path_gradient", 0x24e492de),
    ("path_clip", 0xc96db8a5),
];

#[test]
fn cpu_reorder_is_identical_and_golden() {
    let mut report = Vec::new();
    for (name, f) in SCENES {
        let painter = f(Order::Painter);
        let reorder = f(Order::Reorder);
        let a = cpu_render(&painter);
        let b = cpu_render(&reorder);
        assert!(a == b, "{name}: reordered batches changed the image ({:?})", diff(&a, &b));
        let sum = fnv1a(&a);
        report.push(format!("(\"{name}\", 0x{sum:08x}), // batches {} → {}", painter.batch_count(), reorder.batch_count()));
        save_png(&format!("gpu-{name}-cpu.png"), painter.width, painter.height, &a);
        let want = CPU_GOLDEN.iter().find(|(n, _)| n == name).map(|(_, s)| *s).unwrap();
        assert_eq!(sum, want, "{name}: CPU reference checksum changed");
    }
    eprintln!("CPU checksums:\n{}", report.join("\n"));
    assert!(CPU_GOLDEN.iter().all(|(_, s)| *s != 0), "CPU_GOLDEN not filled in:\n{}", report.join("\n"));
}

#[test]
fn reorder_reduces_batches() {
    let p = demo::scene_cards_200(Order::Painter);
    let r = demo::scene_cards_200(Order::Reorder);
    assert_eq!(p.batch_count(), 400);
    // Each row's card shadow (grown by 3σ + 1) overlaps the row above, so a row merges only into "one shadow batch + one card batch": 400 → 202 (keeping bit identity)
    assert!(r.batch_count() <= 202, "reordered batches: {}", r.batch_count());
    assert_eq!(p.primitive_count(), r.primitive_count());
}

/// Joints and mid-segment pixels of a stroked polyline (both inside the width, coverage 1) have the same color: overlapping triangles take MAX in the mask, so a half-transparent stroke does not darken at joints.
#[test]
fn path_overlap_does_not_darken() {
    let scene = demo::scene_path_stroke(Order::Painter);
    let px = cpu_render(&scene);
    let at = |x: f32, y: f32| {
        let o = ((y as u32 * scene.width + x as u32) * 4) as usize;
        [px[o], px[o + 1], px[o + 2], px[o + 3]]
    };
    let pts = demo::STROKE_PTS;
    // Mid-segment pixel: midpoint of the first segment
    let mid = at((pts[0].0 + pts[1].0) * 0.5, (pts[0].1 + pts[1].1) * 0.5);
    let bg = at(2.0, 2.0);
    assert_ne!(mid, bg, "the stroke is not drawn");
    // The middle joints (those not under the layer)
    for p in &pts[1..3] {
        assert_eq!(at(p.0, p.1), mid, "joint {p:?} differs from the middle of a segment (overlap blended twice?)");
    }
}

/// A path drawn by the lapis-gpu CPU backend = `lapis_path::mesh::raster` coverage × color (bit-identical on a transparent background); the atlas region is the raster result.
#[test]
fn cpu_path_equals_mesh_raster_times_color() {
    let (w, h) = (96u32, 80u32);
    let mesh = lapis_path::mesh::build(&demo::ring_tris(40.3, 38.6, 30.2, 17.9), 1.0);
    let color = Rgba::from_u32(0x2563ebc0);
    let mut sb = SceneBuilder::new(w, h, Rgba::TRANSPARENT, Order::Painter);
    let mut atlas = PathAtlas::new(64, 512);
    demo::draw_path(&mut sb, &mut atlas, &mesh, color, [0, 0, w as i32, h as i32], ContentMask::NONE);
    let scene = sb.finish();
    assert_eq!(scene.covers.len(), 1);
    let mut b = CpuBackend::new(&opts(w, h));
    b.render(&scene).unwrap();
    let px = b.read_back().unwrap();
    let mut cov = vec![0u8; (w * h) as usize];
    lapis_path::mesh::raster(&mesh, 0, 0, w, h, &mut cov, w as usize);
    assert!(cov.iter().filter(|&&c| c == 255).count() > 100 && cov.iter().any(|&c| c > 0 && c < 255));
    let q = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    for y in 0..h {
        for x in 0..w {
            let a = cov[(y * w + x) as usize] as f32 / 255.0;
            let c = color.scale(a);
            let want = [q(c.r), q(c.g), q(c.b), q(c.a)];
            let o = ((y * w + x) * 4) as usize;
            assert_eq!(px[o..o + 4], want, "({x}, {y}) coverage {}", cov[(y * w + x) as usize]);
        }
    }
    // Region in the atlas (relative to the top left of the mesh bounds)
    let tile = scene.covers[0].tile;
    let (side, data) = b.path_atlas();
    let (bx, by) = (mesh.bounds[0].max(0) as u32, mesh.bounds[1].max(0) as u32);
    for y in 0..tile.h {
        for x in 0..tile.w {
            assert_eq!(data[((tile.y + y) * side + tile.x + x) as usize], cov[((by + y) * w + bx + x) as usize], "atlas ({x}, {y})");
        }
    }
}

/// Scene generation: the path mask translation is integral (coordinates stay on the 1/256 grid), region and sprite have equal size, and reordering does not change the mask pass
#[test]
fn path_cover_translates_mesh_into_the_tile() {
    let mesh = lapis_path::mesh::build(&demo::pie_tris(30.3, 20.7, 15.0), 1.0);
    let mut sb = SceneBuilder::new(64, 48, Rgba::TRANSPARENT, Order::Reorder);
    let tile = AtlasRect { x: 100, y: 7, w: 20, h: 12 };
    sb.path_cover(tile, &mesh, (25, 9));
    let scene = sb.finish();
    assert_eq!(scene.covers, vec![PathCover { tile, first: 0, count: mesh.vertices.len() as u32 }]);
    assert_eq!(scene.path_atlas_extent(), 120);
    for (a, b) in scene.cover_vertices.iter().zip(&mesh.vertices) {
        assert_eq!((a.x - b.x, a.y - b.y), (75.0, -2.0));
        assert_eq!(a.x * 256.0, (a.x * 256.0).round());
        assert_eq!(a.d, b.d);
        if b.kind != 0.0 {
            assert_eq!(a.seg, [b.seg[0] + 75.0, b.seg[1] - 2.0, b.seg[2] + 75.0, b.seg[3] - 2.0]);
        }
    }
}

/// Tolerance: maximum per-channel difference ≤ MAX_DIFF; pixels differing by more than 1/255 ≤ MAX_OVER1.
/// Measured on lavapipe: maximum difference 2; pixels differing by > 1 at most 0.77% (cards200: shadow and card blend twice, and llvmpipe blends in 8-bit fixed point),
/// texture sampling scenes 0.09–0.16% (bilinear weights are 8-bit fixed point).
const MAX_DIFF: u8 = 2;
const MAX_OVER1: f64 = 0.01;

#[cfg(feature = "vulkan")]
#[test]
fn vulkan_matches_cpu_reference() {
    let mut lines = Vec::new();
    let mut bad = Vec::new();
    for (name, f) in SCENES {
        let scene = f(Order::Reorder);
        let Some(mut vk) = vulkan(scene.width, scene.height) else { return };
        let cpu = cpu_render(&scene);
        vk.render(&scene).unwrap();
        let gpu = vk.read_back().unwrap();
        save_png(&format!("gpu-{name}.png"), scene.width, scene.height, &gpu);
        let d = diff(&gpu, &cpu);
        if d.max > 0 {
            save_png(&format!("gpu-{name}-diff.png"), scene.width, scene.height, &diff_image(&gpu, &cpu));
        }
        lines.push(format!("{name:9} max {:3}  differ {:7.4}%  >1 {:7.4}%  ({})", d.max, d.differ * 100.0, d.over1 * 100.0, vk.name()));
        if d.max > MAX_DIFF || d.over1 > MAX_OVER1 {
            bad.push(*name);
        }
    }
    eprintln!("vulkan vs cpu:\n{}", lines.join("\n"));
    assert!(bad.is_empty(), "over tolerance: {bad:?}\n{}", lines.join("\n"));
}

#[cfg(feature = "vulkan")]
#[test]
fn vulkan_is_deterministic() {
    for (name, f) in SCENES {
        let scene = f(Order::Reorder);
        let Some(mut vk) = vulkan(scene.width, scene.height) else { return };
        vk.render(&scene).unwrap();
        let a = fnv1a(&vk.read_back().unwrap());
        vk.render(&scene).unwrap();
        let b = fnv1a(&vk.read_back().unwrap());
        drop(vk);
        let mut vk2 = vulkan(scene.width, scene.height).unwrap();
        vk2.render(&scene).unwrap();
        let c = fnv1a(&vk2.read_back().unwrap());
        assert!(a == b && b == c, "{name}: {a:08x} {b:08x} {c:08x}");
    }
}

// ───────── Metal (macOS): the same three tests as Vulkan; skipped without a Metal device, fail with `LITH_UI_TEST_REQUIRE_GPU=1` ─────────

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn metal(w: u32, h: u32) -> Option<lapis_gpu::metal::MetalBackend> {
    match lapis_gpu::metal::MetalBackend::new(&opts(w, h)) {
        Ok(mut b) => {
            demo::upload_textures(&mut b).unwrap();
            Some(b)
        }
        Err(Error::Unavailable(why)) => {
            if std::env::var("LITH_UI_TEST_REQUIRE_GPU").map(|v| v == "1").unwrap_or(false) {
                panic!("LITH_UI_TEST_REQUIRE_GPU=1 but Metal is unavailable: {why}");
            }
            not_run::not_run(format_args!("no Metal device ({why})"));
            None
        }
        Err(e) => panic!("metal backend: {e}"),
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
#[test]
fn metal_matches_cpu_reference() {
    let mut lines = Vec::new();
    let mut bad = Vec::new();
    for (name, f) in SCENES {
        let scene = f(Order::Reorder);
        let Some(mut mt) = metal(scene.width, scene.height) else { return };
        let cpu = cpu_render(&scene);
        mt.render(&scene).unwrap();
        let gpu = mt.read_back().unwrap();
        save_png(&format!("gpu-{name}-metal.png"), scene.width, scene.height, &gpu);
        let d = diff(&gpu, &cpu);
        if d.max > 0 {
            save_png(&format!("gpu-{name}-metal-diff.png"), scene.width, scene.height, &diff_image(&gpu, &cpu));
        }
        lines.push(format!("{name:9} max {:3}  differ {:7.4}%  >1 {:7.4}%  ({})", d.max, d.differ * 100.0, d.over1 * 100.0, mt.name()));
        if d.max > MAX_DIFF || d.over1 > MAX_OVER1 {
            bad.push(*name);
        }
    }
    eprintln!("metal vs cpu:\n{}", lines.join("\n"));
    assert!(bad.is_empty(), "over tolerance: {bad:?}\n{}", lines.join("\n"));
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
#[test]
fn metal_is_deterministic() {
    for (name, f) in SCENES {
        let scene = f(Order::Reorder);
        let Some(mut mt) = metal(scene.width, scene.height) else { return };
        mt.render(&scene).unwrap();
        let a = fnv1a(&mt.read_back().unwrap());
        mt.render(&scene).unwrap();
        let b = fnv1a(&mt.read_back().unwrap());
        drop(mt);
        let mut mt2 = metal(scene.width, scene.height).unwrap();
        mt2.render(&scene).unwrap();
        let c = fnv1a(&mt2.read_back().unwrap());
        assert!(a == b && b == c, "{name}: {a:08x} {b:08x} {c:08x}");
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
#[test]
fn metal_resources() {
    let Some(mut mt) = metal(64, 64) else { return };
    mt.resize(256, 160).unwrap();
    let scene = demo::scene_images(Order::Painter);
    mt.render(&scene).unwrap();
    check_resize_rejection(&mut mt);
    let white = vec![255u8; (demo::IMAGE_W * demo::IMAGE_H * 4) as usize];
    mt.upload_image(demo::IMAGE_ID, demo::IMAGE_W, demo::IMAGE_H, &white).unwrap();
    let mut cpu = CpuBackend::new(&opts(256, 160));
    demo::upload_textures(&mut cpu).unwrap();
    cpu.upload_image(demo::IMAGE_ID, demo::IMAGE_W, demo::IMAGE_H, &white).unwrap();
    mt.render(&scene).unwrap();
    cpu.render(&scene).unwrap();
    let d = diff(&mt.read_back().unwrap(), &cpu.read_back().unwrap());
    assert!(d.max <= MAX_DIFF && d.over1 <= MAX_OVER1, "after replace: {d:?}");
    mt.release_image(demo::IMAGE_ID);
    cpu.release_image(demo::IMAGE_ID);
    mt.render(&scene).unwrap();
    cpu.render(&scene).unwrap();
    let d = diff(&mt.read_back().unwrap(), &cpu.read_back().unwrap());
    assert!(d.max <= MAX_DIFF && d.over1 <= MAX_OVER1, "after release: {d:?}");
    assert!(matches!(mt.update_atlas(AtlasKind::Mono, AtlasRect { x: 250, y: 0, w: 10, h: 1 }, &[0; 10]), Err(Error::Invalid(_))));
}

/// `px` (w × h) drawn whole over dw × dh device pixels, from the level the scene takes for it.
fn draw_reduced(b: &mut impl Backend, (w, h): (u32, u32), (dw, dh): (u32, u32), px: &[u8]) -> (u32, Vec<u8>) {
    let level = image::pick_level(w, h, dw as f32, dh as f32, image::MAX_LEVELS);
    let (lw, lh) = image::level_size(w, h, level);
    b.upload_image(7, w, h, px).unwrap_or_else(|e| panic!("{w}x{h}: {e}"));
    let mut sb = SceneBuilder::new(64, 64, Rgba::TRANSPARENT, Order::Painter);
    sb.poly(TextureId::Image(7), PolySprite {
        bounds: Bounds::new(0., 0., dw as f32, dh as f32), src: Bounds::new(0., 0., lw as f32, lh as f32),
        opacity: 1., level: level as f32, _pad: [0.; 2], mask: ContentMask::rect(0., 0., 64., 64.),
    });
    b.render(&sb.finish()).unwrap();
    let frame = b.read_back().unwrap();
    b.release_image(7);
    (level, (0..dh).flat_map(|y| frame[(y * 64 * 4) as usize..][..(dw * 4) as usize].to_vec()).collect())
}
/// Black but for one last column (or row) of white.
fn last_line_white(w: u32, h: u32, column: bool) -> Vec<u8> {
    (0..w * h).flat_map(|i| if if column { i % w == w - 1 } else { i / w == h - 1 } { [255; 4] } else { [0, 0, 0, 255] }).collect()
}

/// Every texel of an odd edge counts for its area: a fifth of the picture is white, and so is a fifth of what is drawn.
#[test]
fn an_odd_edge_is_kept_in_a_reduced_image() {
    let mut cpu = CpuBackend::new(&opts(64, 64));
    for column in [true, false] {
        let (level, px) = draw_reduced(&mut cpu, (5, 5), (2, 2), &last_line_white(5, 5, column));
        assert_eq!(level, 1);
        let red: Vec<u8> = px.chunks(4).map(|p| p[0]).collect();
        assert_eq!(red, if column { [0, 102, 0, 102] } else { [0, 0, 102, 102] });
    }
}

/// The levels below the first as well, at odd sizes too: their last column and row are where the back ends used to part.
#[cfg(any(feature = "vulkan", target_os = "macos", target_os = "ios"))]
fn check_reduced_images(b: &mut impl Backend) {
    let mut cpu = CpuBackend::new(&opts(64, 64));
    for (w, h, dw, dh, least) in [(5, 5, 2, 2, 1), (5, 3, 16, 16, 0), (160, 160, 16, 16, 0), (160, 160, 2, 2, 6), (96, 40, 7, 3, 3), (37, 61, 9, 15, 2), (61, 37, 3, 2, 4)] {
        let noise = (0..w * h).flat_map(|i| [(i % 251) as u8, (i % 13 * 19) as u8, 128, 255]).collect();
        for px in [noise, last_line_white(w, h, true), last_line_white(w, h, false)] {
            let (level, expected) = draw_reduced(&mut cpu, (w, h), (dw, dh), &px);
            assert!(level >= least, "{w}x{h}: level {level}");
            let d = diff(&draw_reduced(b, (w, h), (dw, dh), &px).1, &expected);
            assert!(d.max <= MAX_DIFF && d.over1 <= MAX_OVER1, "{w}x{h} to {dw}x{dh}, level {level}: {d:?}");
        }
    }
}

#[cfg(feature = "vulkan")]
#[test]
fn vulkan_reduced_images_match_cpu() {
    let Some(mut vk) = vulkan(64, 64) else { return };
    check_reduced_images(&mut vk);
}

// 160 × 160 also has as many levels as Metal allows: one more, and the texture descriptor's validation aborts.
#[cfg(any(target_os = "macos", target_os = "ios"))]
#[test]
fn metal_reduced_images_match_cpu() {
    let Some(mut mt) = metal(64, 64) else { return };
    check_reduced_images(&mut mt);
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
#[test]
fn metal_layer_pool_is_bounded_and_matches_reorder() {
    let Some(mut mt) = metal(256, 256) else { return };
    for i in 0..120u32 {
        let lw = 32 + (i % 90);
        let lh = 32 + (i % 90);
        let mut sb = SceneBuilder::new(256, 256, Rgba::TRANSPARENT, Order::Reorder);
        sb.push_layer(LayerDesc {
            x: 10,
            y: 10,
            width: lw,
            height: lh,
            transform: Affine::IDENTITY,
            opacity: 0.75,
            mask: ContentMask::rect(0.0, 0.0, 256.0, 256.0),
            clip: None,
        });
        sb.quad(Quad::fill(
            Bounds::new(0.0, 0.0, lw as f32, lh as f32),
            Corners::all(4.0),
            Rgba::from_u32(0x3b82f6ff),
            ContentMask::rect(0.0, 0.0, lw as f32, lh as f32),
        ));
        sb.pop_layer();
        let scene = sb.finish();
        mt.render(&scene).unwrap();
        let (count, bytes) = mt.layer_pool_stats();
        assert!(count <= lapis_gpu::layer_pool::DEFAULT_MAX_LAYERS, "metal layer pool count {count} exceeded cap");
        assert!(bytes <= lapis_gpu::layer_pool::DEFAULT_MAX_BYTES, "metal layer pool bytes {bytes} exceeded cap");
    }
}

/// Resource lifetime: after resize, image replacement, image release and partial atlas updates, later frames stay within tolerance of a fresh CPU reference.
#[cfg(feature = "vulkan")]
#[test]
fn vulkan_resources() {
    let Some(mut vk) = vulkan(64, 64) else { return };
    vk.resize(256, 160).unwrap();
    let scene = demo::scene_images(Order::Painter);
    vk.render(&scene).unwrap();
    // Replace with another image (same id): opaque white
    let white = vec![255u8; (demo::IMAGE_W * demo::IMAGE_H * 4) as usize];
    vk.upload_image(demo::IMAGE_ID, demo::IMAGE_W, demo::IMAGE_H, &white).unwrap();
    let mut cpu = CpuBackend::new(&opts(256, 160));
    demo::upload_textures(&mut cpu).unwrap();
    cpu.upload_image(demo::IMAGE_ID, demo::IMAGE_W, demo::IMAGE_H, &white).unwrap();
    vk.render(&scene).unwrap();
    cpu.render(&scene).unwrap();
    let d = diff(&vk.read_back().unwrap(), &cpu.read_back().unwrap());
    assert!(d.max <= MAX_DIFF && d.over1 <= MAX_OVER1, "after replace: {d:?}");
    // Release the image: neither side draws it
    vk.release_image(demo::IMAGE_ID);
    cpu.release_image(demo::IMAGE_ID);
    vk.render(&scene).unwrap();
    cpu.render(&scene).unwrap();
    let d = diff(&vk.read_back().unwrap(), &cpu.read_back().unwrap());
    assert!(d.max <= MAX_DIFF && d.over1 <= MAX_OVER1, "after release: {d:?}");
    // An out-of-range atlas region is an argument error
    assert!(matches!(vk.update_atlas(AtlasKind::Mono, AtlasRect { x: 250, y: 0, w: 10, h: 1 }, &[0; 10]), Err(Error::Invalid(_))));
    assert!(matches!(vk.update_atlas(AtlasKind::Mono, AtlasRect { x: u32::MAX, y: 0, w: 10, h: 1 }, &[0; 10]), Err(Error::Invalid(_))), "no wrap around");
    check_resize_rejection(&mut vk);
    check_oversized_images(&mut vk);
}

/// Lavapipe and the GPUs of today stop at 16384 or less. A longer picture is held reduced, and the device goes on; sprites made for any
/// level of the picture, also one the device does not hold, show what they would show.
#[cfg(feature = "vulkan")]
fn check_oversized_images(vk: &mut lapis_gpu::vulkan::VulkanBackend) {
    let (w, h) = (16385u32, 4u32);
    // Red left half, blue right half
    let wide: Vec<u8> = (0..w * h).flat_map(|i| if i % w < w / 2 { [255, 0, 0, 255] } else { [0, 0, 255, 255] }).collect();
    let mut cpu = CpuBackend::new(&opts(256, 160));
    vk.upload_image(5, w, h, &wide).unwrap();
    cpu.upload_image(5, w, h, &wide).unwrap();
    let mut sb = SceneBuilder::new(256, 160, Rgba::TRANSPARENT, Order::Painter);
    for (y, level, size) in [(0., 0., (16385., 4.)), (20., 1., (8192., 2.)), (40., 2., (4096., 1.))] {
        sb.poly(TextureId::Image(5), PolySprite {
            bounds: Bounds::new(0., y, 64., 10.), src: Bounds::new(0., 0., size.0, size.1),
            opacity: 1., level, _pad: [0.; 2], mask: ContentMask::NONE,
        });
    }
    let scene = sb.finish();
    vk.render(&scene).unwrap();
    cpu.render(&scene).unwrap();
    let d = diff(&vk.read_back().unwrap(), &cpu.read_back().unwrap());
    assert!(d.max <= MAX_DIFF && d.over1 <= MAX_OVER1, "oversized: {d:?}");
    vk.release_image(5);
    // One that no level of fits is left out, alone
    let line = vec![255u8; 16385 * 4];
    vk.upload_image(6, 16385, 1, &line).unwrap();
}

/// In-memory platform bitmap (row pitch deliberately not tight), recording each presented content.
struct VecSink {
    size: (u32, u32),
    layout: present::PixelLayout,
    stride: usize,
    buf: Vec<u8>,
    presented: Vec<Vec<u8>>,
    busy: bool,
}

impl present::FrameSink for VecSink {
    fn size(&self) -> (u32, u32) {
        self.size
    }
    fn layout(&self) -> present::PixelLayout {
        self.layout
    }
    fn lock(&mut self, w: u32, h: u32) -> Result<Option<present::SinkBuffer<'_>>> {
        if self.busy {
            return Ok(None);
        }
        self.stride = w as usize * 4 + 12;
        self.buf.clear();
        self.buf.resize(self.stride * h as usize, 0x5a);
        Ok(Some(present::SinkBuffer { bytes: &mut self.buf, stride: self.stride }))
    }
    fn present(&mut self) -> Result<()> {
        self.presented.push(self.buf.clone());
        Ok(())
    }
}

/// Bitmap → premultiplied RGBA8 (tightly packed); the alpha of X orders stays as is (0xff).
fn unswizzle(sink: &VecSink, w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    for y in 0..h as usize {
        for px in sink.presented.last().unwrap()[y * sink.stride..][..w as usize * 4].as_chunks::<4>().0 {
            match sink.layout {
                present::PixelLayout::Rgba8 | present::PixelLayout::Rgbx8 => out.extend_from_slice(px),
                present::PixelLayout::Bgra8 | present::PixelLayout::Bgrx8 => out.extend_from_slice(&[px[2], px[1], px[0], px[3]]),
            }
        }
    }
    out
}

/// Golden frames of CPU presentation: each scene written into a bitmap in four pixel orders and converted back matches the CPU reference golden checksum
/// (X orders: the reference frame's alpha replaced with 0xff); nothing is presented when the phase does not admit, when minimized, or with no free buffer.
#[test]
fn cpu_present_matches_golden_in_every_layout() {
    use lapis_gpu::surface::{Phase, SurfaceControl};
    use lapis_gpu::swapchain::SkipReason;
    let control = SurfaceControl::new();
    control.attach();
    control.set_phase(Phase::Active).unwrap();
    let mut p = present::CpuPresenter::new(&opts(8, 8));
    demo::upload_textures(p.backend()).unwrap();
    for (name, f) in SCENES {
        let scene = f(Order::Reorder);
        let want = CPU_GOLDEN.iter().find(|(n, _)| n == name).map(|(_, s)| *s).unwrap();
        let reference = cpu_render(&scene);
        for layout in present::PixelLayout::ALL {
            let mut sink = VecSink { size: (scene.width, scene.height), layout, stride: 0, buf: Vec::new(), presented: Vec::new(), busy: false };
            assert_eq!(p.present(control.load(), &scene, &mut sink).unwrap(), present::Outcome::Presented);
            let got = unswizzle(&sink, scene.width, scene.height);
            if matches!(layout, present::PixelLayout::Rgba8 | present::PixelLayout::Bgra8) {
                assert_eq!(fnv1a(&got), want, "{name} {layout:?}");
            } else {
                let mut opaque = reference.clone();
                opaque.as_chunks_mut::<4>().0.iter_mut().for_each(|px| px[3] = 0xff);
                assert!(got == opaque, "{name} {layout:?}");
            }
        }
    }
    let scene = demo::scene_quads(Order::Painter);
    let mut sink = VecSink { size: (scene.width, scene.height), layout: present::PixelLayout::Bgra8, stride: 0, buf: Vec::new(), presented: Vec::new(), busy: true };
    assert_eq!(p.present(control.load(), &scene, &mut sink).unwrap(), present::Outcome::Skipped(SkipReason::NoBuffer));
    sink.busy = false;
    sink.size = (0, 0);
    assert_eq!(p.present(control.load(), &scene, &mut sink).unwrap(), present::Outcome::Skipped(SkipReason::Minimized));
    sink.size = (scene.width, scene.height);
    control.set_phase(Phase::Occluded).unwrap();
    assert_eq!(p.present(control.load(), &scene, &mut sink).unwrap(), present::Outcome::Skipped(SkipReason::NotAdmitted));
    let gone = control.invalidate();
    assert_eq!(p.present(control.load(), &scene, &mut sink).unwrap(), present::Outcome::Skipped(SkipReason::Retired));
    assert!(control.ack_drained(gone));
    assert!(sink.presented.is_empty());
}

#[cfg(feature = "vulkan")]
#[test]
fn vulkan_caret_replay_matches_full_frames() {
    let Some(mut vk) = vulkan(640, 480) else { return };
    let mut instances = Vec::new();
    for x in [Some(12.), None, Some(12.), Some(12.), Some(20.), None] {
        let mut b = SceneBuilder::new(640, 480, Rgba::from_u32(0x112233ff), Order::Painter);
        for i in 0..100 {
            let rect = Bounds::new((i % 10 * 64) as f32, (i / 10 * 48) as f32, 40., 36.);
            b.quad(Quad::fill(rect, Corners::ZERO, Rgba::from_u32(0x557799ff), ContentMask::NONE));
        }
        if let Some(x) = x {
            b.quad(Quad::fill(Bounds::new(x, 5., 2., 20.), Corners::ZERO, Rgba::from_u32(0xffffffff), ContentMask::NONE));
        }
        let scene = b.finish();
        instances.push(vk.render(&scene).unwrap().instances);
        let pixels = vk.read_back().unwrap();
        assert!(pixels == cpu_render(&scene), "caret at {x:?}");
    }
    eprintln!("caret instances {instances:?}");
    assert_eq!(instances, [101, 1, 2, 0, 2, 1]);
}

fn asymmetric_shadow(mut device: impl Backend) {
    let mut sb = SceneBuilder::new(32, 32, Rgba::TRANSPARENT, Order::Painter);
    let b = Bounds::new(8., 8., 16., 16.);
    let r = Corners { tl: 10., ..Corners::ZERO };
    sb.shadow(Shadow::new(b, r, 2., Rgba::from_u32(255), ContentMask::rect(0., 0., 32., 32.)).with_box_interior(b, r));
    device.render(&sb.finish()).unwrap();
    let pixels = device.read_back().unwrap();
    let a = |x: usize, y: usize| pixels[4 * (32 * y + x) + 3];
    // A half-height clamp to 8 would leave alpha 20 here.
    assert!(a(8, 8) > 0 && a(8, 8) < 15, "{}", a(8, 8));
    assert!(a(8, 8) < a(23, 8), "{} vs {}", a(8, 8), a(23, 8));
    assert!(a(7, 7) < a(24, 7));
    assert_eq!(a(7, 24), a(24, 24));
    assert_eq!(a(16, 20), 0);
}

#[test]
fn asymmetric_shadow_cpu() {
    asymmetric_shadow(CpuBackend::new(&opts(32, 32)));
}

#[cfg(target_os = "macos")]
#[test]
fn asymmetric_shadow_metal() {
    if let Some(device) = metal(32, 32) { asymmetric_shadow(device); }
}

#[cfg(feature = "vulkan")]
#[test]
fn asymmetric_shadow_vulkan() {
    if let Some(device) = vulkan(32, 32) { asymmetric_shadow(device); }
}

#[test]
fn fractional_rule_covers_only_its_area() {
    let mut sb = SceneBuilder::new(3, 1, Rgba::TRANSPARENT, Order::Painter);
    sb.quad(Quad::fill(Bounds::new(0.5, 0.25, 2., 0.5), Corners::ZERO, Rgba::from_u32(u32::MAX), ContentMask::NONE));
    let mut cpu = CpuBackend::new(&opts(3, 1));
    cpu.render(&sb.finish()).unwrap();
    assert_eq!(cpu.pixels(), &[64,64,64,64,128,128,128,128,64,64,64,64]);
}

#[test]
fn rgba8_mask_uses_fixed_point_opacity() {
    let mut cpu = CpuBackend::new(&opts(1, 1)).with_rgba8_sources();
    cpu.update_atlas(AtlasKind::Mono, AtlasRect { x: 0, y: 0, w: 1, h: 1 }, &[127]).unwrap();
    let mut sb = SceneBuilder::new(1, 1, Rgba::TRANSPARENT, Order::Painter);
    let bounds = Bounds::new(0., 0., 1., 1.);
    sb.mono(MonoSprite { bounds, tile: bounds, color: Rgba::from_u32(u32::MAX).scale(0.5), mask: ContentMask::NONE });
    cpu.render(&sb.finish()).unwrap();
    // The command raster multiplies R8 coverage by floor(opacity * 256).
    assert_eq!(cpu.pixels(), &[63; 4]);
}

#[test]
fn rgba8_image_corner_uses_both_edge_spans() {
    let mut cpu = CpuBackend::new(&opts(1, 1)).with_rgba8_sources();
    cpu.upload_image(1, 1, 1, &[255; 4]).unwrap();
    let mut sb = SceneBuilder::new(1, 1, Rgba::TRANSPARENT, Order::Painter);
    sb.poly(TextureId::Image(1), PolySprite {
        bounds: Bounds::new(0.25, 0.25, 2., 2.), src: Bounds::new(0., 0., 1., 1.),
        opacity: 1., level: 0., _pad: [0.; 2], mask: ContentMask::NONE,
    });
    cpu.render(&sb.finish()).unwrap();
    assert_eq!(cpu.pixels(), &[143; 4]); // 0.75 × 0.75 × 255
}

#[test]
fn rgba8_image_rounds_after_interpolation() {
    let mut cpu = CpuBackend::new(&opts(1, 1)).with_rgba8_sources();
    cpu.upload_image(1, 2, 1, &[14, 0, 0, 255, 3, 0, 0, 255]).unwrap();
    let mut sb = SceneBuilder::new(1, 1, Rgba::TRANSPARENT, Order::Painter);
    sb.poly(TextureId::Image(1), PolySprite {
        bounds: Bounds::new(0., 0., 1., 1.), src: Bounds::new(0., 0., 2., 1.),
        opacity: 1., level: 0., _pad: [0.; 2], mask: ContentMask::NONE,
    });
    cpu.render(&sb.finish()).unwrap();
    assert_eq!(cpu.pixels(), &[9, 0, 0, 255]);
}

#[test]
fn rgba8_ring_subtracts_inner_pixel_area() {
    let mut cpu = CpuBackend::new(&opts(2, 2)).with_rgba8_sources();
    let mut sb = SceneBuilder::new(2, 2, Rgba::TRANSPARENT, Order::Painter);
    sb.quad(Quad::ring(Bounds::new(0.75, 0.75, 1., 1.), Corners::ZERO, 0., 0.5, Rgba::from_u32(u32::MAX), ContentMask::NONE));
    cpu.render(&sb.finish()).unwrap();
    // The first pixel contains 3/4 × 3/4 of the outer box and 1/4 × 1/4 of the hole.
    assert_eq!(&cpu.pixels()[..4], &[128; 4]);
}

#[test]
fn rgba8_partial_highlight_keeps_square_end() {
    let mut cpu = CpuBackend::new(&opts(4, 2)).with_rgba8_sources();
    let mut sb = SceneBuilder::new(4, 2, Rgba::TRANSPARENT, Order::Painter);
    sb.quad(Quad::fill(Bounds::new(0.25, 0.25, 3.5, 2.), Corners { tl: 1., bl: 1., ..Corners::ZERO },
        Rgba::from_u32(u32::MAX), ContentMask::NONE));
    cpu.render(&sb.finish()).unwrap();
    assert_eq!(&cpu.pixels()[12..16], &[143; 4]);
    assert!(cpu.pixels()[3] < 143);
}

/// A picture that is replaced (a camera): the new one shows, also in another size; without one nothing does.
fn external_pictures(mut b: impl Backend) {
    let mut s = SceneBuilder::new(16, 8, Rgba::from_u32(0x000000ff), Order::Painter);
    s.poly(TextureId::External(7), PolySprite {
        bounds: Bounds::new(4., 0., 8., 8.), src: Bounds::new(1., 0., 2., 2.), opacity: 1., level: 0., _pad: [0.; 2],
        mask: ContentMask::rect(0., 0., 16., 8.),
    });
    let scene = s.finish();
    let middle = |b: &mut dyn Backend| {
        b.render(&scene).unwrap();
        let px = b.read_back().unwrap();
        assert_eq!(px[..4], [0, 0, 0, 255], "outside");
        <[u8; 4]>::try_from(&px[(4 * 16 + 8) * 4..][..4]).unwrap()
    };
    assert_eq!(middle(&mut b), [0, 0, 0, 255], "no picture yet");
    b.upload_external(7, 4, 2, &[255, 0, 0, 255].repeat(8)).unwrap();
    assert_eq!(middle(&mut b), [255, 0, 0, 255]);
    b.upload_external(7, 4, 2, &[0, 255, 0, 255].repeat(8)).unwrap();
    assert_eq!(middle(&mut b), [0, 255, 0, 255]);
    b.upload_external(7, 6, 4, &[0, 0, 255, 255].repeat(24)).unwrap();
    assert_eq!(middle(&mut b), [0, 0, 255, 255]);
    assert!(b.upload_external(7, 6, 4, &[0; 95]).is_err());
    b.release_external(7);
    assert_eq!(middle(&mut b), [0, 0, 0, 255], "released");
}
#[test]
fn external_pictures_cpu() {
    external_pictures(CpuBackend::new(&opts(16, 8)));
}
#[cfg(feature = "vulkan")]
#[test]
fn external_pictures_vulkan() {
    if let Some(b) = vulkan(16, 8) { external_pictures(b); }
}

/// 14-07: more pictures than one descriptor pool holds; the device takes them all and is still there.
#[cfg(feature = "vulkan")]
#[test]
fn more_images_than_one_descriptor_pool() {
    let Some(mut b) = vulkan(16, 16) else { return };
    for id in 0..5000u32 {
        b.upload_image(1000 + id, 1, 1, &[0, 0, 0, 255]).unwrap_or_else(|e| panic!("image {id}: {e}"));
    }
}
