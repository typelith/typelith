#![allow(dead_code)] // three users (tests/gpu.rs, two benches), each uses part of it
//! Scenes for tests and measurement (shared by tests/gpu.rs and examples/bench.rs; not a product interface). Each scene covers one primitive kind,
//! and texture contents (the "glyphs", icons and images in the atlases) are generated with deterministic integer arithmetic.

use lapis_gpu::backend::{AtlasKind, AtlasRect, Backend, Result};
use lapis_gpu::image;
use lapis_gpu::path_atlas::PathAtlas;
use lapis_gpu::prim::*;
use lapis_path::mesh::{self as pmesh, CoverMesh};
use lapis_path::paint::{Gradient, Stop, LINEAR, PAD, RADIAL, REFLECT, REPEAT};
use lapis_gpu::scene::{LayerDesc, Order, Scene, SceneBuilder, TextureId};

pub const IMAGE_ID: u32 = 7;
pub const IMAGE_W: u32 = 96;
pub const IMAGE_H: u32 = 64;

/// Atlas regions: three "glyphs" (ring, vertical bar, triangle) and a 24×24 icon (check mark), plus a 16×16 block of the color atlas.
pub const GLYPH_O: AtlasRect = AtlasRect { x: 1, y: 1, w: 12, h: 14 };
pub const GLYPH_I: AtlasRect = AtlasRect { x: 15, y: 1, w: 4, h: 14 };
pub const GLYPH_A: AtlasRect = AtlasRect { x: 21, y: 1, w: 12, h: 14 };
pub const ICON_CHECK: AtlasRect = AtlasRect { x: 1, y: 17, w: 24, h: 24 };
pub const POLY_TILE: AtlasRect = AtlasRect { x: 2, y: 2, w: 16, h: 16 };

fn tile_rect(r: AtlasRect) -> Bounds {
    Bounds::new(r.x as f32, r.y as f32, r.w as f32, r.h as f32)
}

/// Coverage mask: 4×4 subsamples per texel, integer counts (deterministic).
fn mask(w: u32, h: u32, inside: impl Fn(i32, i32) -> bool) -> Vec<u8> {
    let mut out = vec![0u8; (w * h) as usize];
    for y in 0..h {
        for x in 0..w {
            let mut n = 0u32;
            for sy in 0..4 {
                for sx in 0..4 {
                    // Subsample coordinates ×8 (integers): (8x + 2sx + 1, 8y + 2sy + 1)
                    if inside((x * 8 + sx * 2 + 1) as i32, (y * 8 + sy * 2 + 1) as i32) {
                        n += 1;
                    }
                }
            }
            out[(y * w + x) as usize] = ((n * 255 + 8) / 16) as u8;
        }
    }
    out
}

pub fn glyph_o() -> Vec<u8> {
    let (cx, cy) = (6 * 8, 7 * 8);
    mask(12, 14, |x, y| {
        let d = (x - cx) * (x - cx) * 49 / 36 + (y - cy) * (y - cy);
        (34 * 34..=52 * 52).contains(&d)
    })
}

pub fn glyph_i() -> Vec<u8> {
    mask(4, 14, |x, y| (6..26).contains(&x) && (4..108).contains(&y))
}

pub fn glyph_a() -> Vec<u8> {
    // Triangle outline (line width about 2.5 pixels)
    mask(12, 14, |x, y| {
        let left = (y - 4) * 48 - (48 - x) * 104 >= 0; // right of the left edge
        let right = (y - 4) * 48 - (x - 48) * 104 >= 0; // left of the right edge
        let bottom = y < 108;
        let inner_l = (y - 34) * 48 - (48 - x) * 104 >= 20 * 104;
        let inner_r = (y - 34) * 48 - (x - 48) * 104 >= 20 * 104;
        let inner_b = y < 88;
        left && right && bottom && !(inner_l && inner_r && inner_b)
    })
}

pub fn icon_check() -> Vec<u8> {
    // Two thick segments: (4, 13) → (9, 18) → (20, 6), width 3 (coordinates ×8)
    let seg = |px: i32, py: i32, ax: i32, ay: i32, bx: i32, by: i32, hw: i32| -> bool {
        let (dx, dy) = (bx - ax, by - ay);
        let t_num = (px - ax) * dx + (py - ay) * dy;
        let len2 = dx * dx + dy * dy;
        let (qx, qy) = if t_num <= 0 {
            (ax, ay)
        } else if t_num >= len2 {
            (bx, by)
        } else {
            (ax + dx * t_num / len2, ay + dy * t_num / len2)
        };
        (px - qx) * (px - qx) + (py - qy) * (py - qy) <= hw * hw
    };
    mask(24, 24, |x, y| seg(x, y, 32, 104, 72, 144, 12) || seg(x, y, 72, 144, 160, 48, 12))
}

/// Color atlas block (BGRA, premultiplied): four colors in four quadrants, a transparent hole in the middle.
pub fn poly_tile_bgra() -> Vec<u8> {
    let mut v = Vec::new();
    for y in 0..16u32 {
        for x in 0..16u32 {
            let (r, g, b) = match (x < 8, y < 8) {
                (true, true) => (230, 60, 60),
                (false, true) => (60, 200, 90),
                (true, false) => (60, 110, 230),
                (false, false) => (240, 200, 40),
            };
            let hole = (x as i32 - 8).pow(2) + (y as i32 - 8).pow(2) < 9;
            let a: u32 = if hole { 0 } else { 255 };
            v.extend_from_slice(&[(b * a / 255) as u8, (g * a / 255) as u8, (r * a / 255) as u8, a as u8]);
        }
    }
    v
}

/// Image: horizontal gradient + checkerboard + a half-transparent border ring (premultiplied RGBA).
pub fn test_image() -> Vec<u8> {
    let mut v = Vec::new();
    for y in 0..IMAGE_H {
        for x in 0..IMAGE_W {
            let check = ((x / 8) + (y / 8)) % 2 == 0;
            let r = x * 255 / (IMAGE_W - 1);
            let g = y * 255 / (IMAGE_H - 1);
            let b = if check { 200 } else { 40 };
            let a: u32 = if x < 4 || y < 4 || x >= IMAGE_W - 4 || y >= IMAGE_H - 4 { 128 } else { 255 };
            v.extend_from_slice(&[(r * a / 255) as u8, (g * a / 255) as u8, (b * a / 255) as u8, a as u8]);
        }
    }
    v
}

/// Uploads the textures above to a backend (both backends get the same).
pub fn upload_textures(b: &mut dyn Backend) -> Result<()> {
    b.update_atlas(AtlasKind::Mono, GLYPH_O, &glyph_o())?;
    b.update_atlas(AtlasKind::Mono, GLYPH_I, &glyph_i())?;
    b.update_atlas(AtlasKind::Mono, GLYPH_A, &glyph_a())?;
    b.update_atlas(AtlasKind::Mono, ICON_CHECK, &icon_check())?;
    b.update_atlas(AtlasKind::Poly, POLY_TILE, &poly_tile_bgra())?;
    b.upload_image(IMAGE_ID, IMAGE_W, IMAGE_H, &test_image())?;
    Ok(())
}

fn c(v: u32) -> Rgba {
    Rgba::from_u32(v)
}

const BG: u32 = 0xf3f4f6ff;

/// Rounded rect + border: different radii per corner, different widths per side, half-transparent border and background, sub-pixel positions, very small and very flat rects.
pub fn scene_quads(order: Order) -> Scene {
    let mut s = SceneBuilder::new(256, 192, c(BG), order);
    let m = ContentMask::NONE;
    s.quad(Quad { border: Edges::all(1.0), border_color: c(0xd1d5dbff), ..Quad::fill(Bounds::new(10.25, 10.5, 100.0, 60.0), Corners::all(12.0), c(0xffffffff), m) });
    s.quad(Quad {
        border: Edges { top: 2.0, right: 4.0, bottom: 6.0, left: 1.0 },
        border_color: c(0x3b82f6ff),
        ..Quad::fill(Bounds::new(130.0, 10.0, 110.0, 70.0), Corners { tl: 0.0, tr: 20.0, br: 6.0, bl: 30.0 }, c(0xfef3c7ff), m)
    });
    s.quad(Quad { border: Edges::all(3.0), border_color: c(0xef444480), ..Quad::fill(Bounds::new(20.6, 90.3, 90.0, 80.0), Corners::all(40.0), c(0x10b98140), m) });
    s.quad(Quad::fill(Bounds::new(130.4, 100.0, 0.6, 50.0), Corners::ZERO, c(0x111827ff), m));
    s.quad(Quad::fill(Bounds::new(140.0, 100.5, 90.0, 1.5), Corners::ZERO, c(0x111827ff), m));
    s.quad(Quad { border: Edges::all(1.0), border_color: c(0x6b7280ff), ..Quad::fill(Bounds::new(150.0, 120.0, 80.0, 50.0), Corners::all(100.0), Rgba::TRANSPARENT, m) });
    s.finish()
}

/// Shadows: several blurs, spreads, offsets, an outer shadow clipped by its own box, an unblurred shadow, large corners.
pub fn scene_shadows(order: Order) -> Scene {
    let mut s = SceneBuilder::new(256, 192, c(BG), order);
    let m = ContentMask::NONE;
    let card = |s: &mut SceneBuilder, b: Bounds, r: f32, blur: f32, spread: f32, dy: f32, col: u32, bg: u32| {
        let sb = Bounds::new(b.x - spread, b.y + dy - spread, b.w + 2.0 * spread, b.h + 2.0 * spread);
        let rr = Corners::all(r + spread.max(0.0));
        s.shadow(Shadow::new(sb, rr, blur / 2.0, c(col), m).with_cutout(b, Corners::all(r)));
        s.quad(Quad::fill(b, Corners::all(r), c(bg), m));
    };
    card(&mut s, Bounds::new(16.0, 16.0, 90.0, 50.0), 8.0, 3.0, 0.0, 1.0, 0x0000001a, 0xffffffff);
    card(&mut s, Bounds::new(140.0, 16.0, 90.0, 50.0), 12.0, 24.0, -4.0, 8.0, 0x00000040, 0xffffffff);
    card(&mut s, Bounds::new(16.5, 100.25, 90.0, 60.0), 0.0, 8.0, 2.0, 0.0, 0x3b82f680, 0x00000000);
    s.shadow(Shadow::new(Bounds::new(150.0, 100.0, 70.0, 50.0), Corners::all(25.0), 0.0, c(0x000000ff), m));
    s.shadow(Shadow::new(Bounds::new(170.0, 120.0, 60.0, 60.0), Corners::all(30.0), 6.0, c(0xef4444c0), m));
    s.finish()
}

/// ring: Tailwind ring-2 ring-offset-2 (a ring in background color + a ring), square and rounded, and a transparent box with only a ring.
pub fn scene_rings(order: Order) -> Scene {
    let mut s = SceneBuilder::new(256, 128, c(0xffffffff), order);
    let m = ContentMask::NONE;
    let b1 = Bounds::new(20.0, 30.0, 80.0, 40.0);
    let r1 = Corners::all(8.0);
    s.quad(Quad::ring(b1, r1, 2.0, 2.0, c(0x6366f1ff), m));
    s.quad(Quad::ring(b1, r1, 0.0, 2.0, c(0xffffffff), m));
    s.quad(Quad::fill(b1, r1, c(0xe0e7ffff), m));
    let b2 = Bounds::new(130.5, 30.5, 100.0, 50.0);
    s.quad(Quad::ring(b2, Corners::ZERO, 0.0, 3.0, c(0xf59e0bc0), m));
    s.quad(Quad::ring(Bounds::new(40.0, 90.0, 180.0, 20.0), Corners::all(10.0), 1.5, 1.0, c(0x111827ff), m));
    s.finish()
}

/// Glyphs: a row of "glyphs" (whole-pixel origins, per texel), synthetic bold (drawn again offset by 1 pixel), sub-pixel origins, magnification.
pub fn scene_glyphs(order: Order) -> Scene {
    let mut s = SceneBuilder::new(200, 80, c(0xffffffff), order);
    let m = ContentMask::NONE;
    let tiles = [GLYPH_O, GLYPH_I, GLYPH_A, GLYPH_O, GLYPH_A, GLYPH_I];
    let line = |s: &mut SceneBuilder, x0: f32, y: f32, scale: f32, bold: bool, col: u32| {
        let mut x = x0;
        for t in tiles {
            let b = Bounds::new(x, y, t.w as f32 * scale, t.h as f32 * scale);
            s.mono(MonoSprite { bounds: b, tile: tile_rect(t), color: c(col), mask: m });
            if bold {
                s.mono(MonoSprite { bounds: Bounds::new(x + 1.0, y, b.w, b.h), tile: tile_rect(t), color: c(col), mask: m });
            }
            x += (t.w as f32 + 2.0) * scale;
        }
    };
    line(&mut s, 8.0, 8.0, 1.0, false, 0x111827ff);
    line(&mut s, 100.0, 8.0, 1.0, true, 0x111827ff);
    line(&mut s, 8.3, 30.6, 1.0, false, 0x2563ebff);
    line(&mut s, 100.0, 30.0, 2.0, false, 0xdc2626c0);
    s.finish()
}

/// Icons: the 24-pixel icon scaled to 16 and to 40, a color atlas block, an icon in a button clipped by the rounded corner.
pub fn scene_icons(order: Order) -> Scene {
    let mut s = SceneBuilder::new(160, 80, c(BG), order);
    let m = ContentMask::NONE;
    let t = tile_rect(ICON_CHECK);
    s.mono(MonoSprite { bounds: Bounds::new(8.0, 8.0, 24.0, 24.0), tile: t, color: c(0x16a34aff), mask: m });
    s.mono(MonoSprite { bounds: Bounds::new(40.0, 12.0, 16.0, 16.0), tile: t, color: c(0x111827ff), mask: m });
    s.mono(MonoSprite { bounds: Bounds::new(64.5, 4.5, 40.0, 40.0), tile: t, color: c(0x7c3aedff), mask: m });
    s.poly(TextureId::PolyAtlas, PolySprite { bounds: Bounds::new(112.0, 8.0, 16.0, 16.0), src: tile_rect(POLY_TILE), opacity: 1.0, level: 0.0, _pad: [0.0; 2], mask: m });
    s.poly(TextureId::PolyAtlas, PolySprite { bounds: Bounds::new(132.0, 8.0, 24.0, 24.0), src: tile_rect(POLY_TILE), opacity: 0.5, level: 0.0, _pad: [0.0; 2], mask: m });
    // Icon in a button (radius 12) sticking half out: clipped to the button's padding box + inner corner
    let btn = Bounds::new(8.0, 48.0, 60.0, 24.0);
    s.quad(Quad::fill(btn, Corners::all(12.0), c(0x2563ebff), m));
    let clip = ContentMask::rect(btn.x, btn.y, btn.x + btn.w, btn.y + btn.h).with_rounded(btn, Corners::all(12.0));
    s.mono(MonoSprite { bounds: Bounds::new(0.0, 44.0, 32.0, 32.0), tile: t, color: c(0xffffffff), mask: clip });
    s.finish()
}

/// Images: object-fit cover (target larger than the content box, clipped to content box + corners), contain (letterbox), shrunk to 1/4 (mip level 2), half-transparent.
pub fn scene_images(order: Order) -> Scene {
    let mut s = SceneBuilder::new(256, 160, c(BG), order);
    let full = Bounds::new(0.0, 0.0, IMAGE_W as f32, IMAGE_H as f32);
    let sprite = |b: Bounds, src: Bounds, level: u32, opacity: f32, mask: ContentMask| PolySprite { bounds: b, src, opacity, level: level as f32, _pad: [0.0; 2], mask };
    // cover: box 80×80, image 96×64 → scaled by height to 120×80, centered horizontally
    let boxb = Bounds::new(10.0, 10.0, 80.0, 80.0);
    let cover = Bounds::new(boxb.x - 20.0, boxb.y, 120.0, 80.0);
    let m = ContentMask::rect(boxb.x, boxb.y, boxb.x + boxb.w, boxb.y + boxb.h).with_rounded(boxb, Corners::all(16.0));
    s.quad(Quad::fill(boxb, Corners::all(16.0), c(0xe5e7ebff), ContentMask::NONE));
    s.poly(TextureId::Image(IMAGE_ID), sprite(cover, full, 0, 1.0, m));
    // contain: box 100×80, image scaled by width to 100×66.67, centered vertically
    let box2 = Bounds::new(110.5, 10.0, 100.0, 80.0);
    let contain = Bounds::new(box2.x, box2.y + (80.0 - 100.0 * 64.0 / 96.0) / 2.0, 100.0, 100.0 * 64.0 / 96.0);
    let m2 = ContentMask::rect(box2.x, box2.y, box2.x + box2.w, box2.y + box2.h).with_rounded(box2, Corners::all(10.0));
    s.quad(Quad::fill(box2, Corners::all(10.0), c(0x1f2937ff), ContentMask::NONE));
    s.poly(TextureId::Image(IMAGE_ID), sprite(contain, full, 0, 1.0, m2));
    // Shrink: 24×16 → level 2 (the 24×16 mip is exactly 1:1)
    let lvl = image::pick_level(IMAGE_W, IMAGE_H, 24.0, 16.0, image::MAX_LEVELS);
    let (lw, lh) = image::level_size(IMAGE_W, IMAGE_H, lvl);
    s.poly(TextureId::Image(IMAGE_ID), sprite(Bounds::new(10.0, 110.0, 24.0, 16.0), Bounds::new(0.0, 0.0, lw as f32, lh as f32), lvl, 1.0, ContentMask::NONE));
    // Shrink to 40×27 (level 1), half-transparent, sub-pixel position
    let lvl1 = image::pick_level(IMAGE_W, IMAGE_H, 40.0, 26.7, image::MAX_LEVELS);
    let (lw1, lh1) = image::level_size(IMAGE_W, IMAGE_H, lvl1);
    s.poly(TextureId::Image(IMAGE_ID), sprite(Bounds::new(50.3, 105.6, 40.0, 26.7), Bounds::new(0.0, 0.0, lw1 as f32, lh1 as f32), lvl1, 0.6, ContentMask::NONE));
    // Magnify 2×
    s.poly(TextureId::Image(IMAGE_ID), sprite(Bounds::new(110.0, 100.0, 64.0, 48.0), Bounds::new(8.0, 8.0, 32.0, 24.0), 0, 1.0, ContentMask::NONE));
    s.finish()
}

/// Rotated, half-transparent layer: a card (shadow, corners, border, glyphs, icon) drawn into a layer, rotated 30° about the box center with opacity 0.7, then blended with the content below;
/// a smaller layer rotated −90° is nested inside.
pub fn scene_layers(order: Order) -> Scene {
    let mut s = SceneBuilder::new(240, 200, c(BG), order);
    let m = ContentMask::NONE;
    s.quad(Quad::fill(Bounds::new(0.0, 90.0, 240.0, 20.0), Corners::ZERO, c(0xfde68aff), m));
    // Layer: box (60, 50) 120×80, grown by the outer shadow + 2
    let (bx, by, bw, bh) = (60.0f32, 50.0f32, 120.0f32, 80.0f32);
    let pad = 12.0;
    let (lx, ly) = ((bx - pad).floor() as i32, (by - pad).floor() as i32);
    let (lw, lh) = ((bw + 2.0 * pad).ceil() as u32, (bh + 2.0 * pad).ceil() as u32);
    // cos 30°, sin 30° (fixed numbers, no libm)
    let (cs, sn) = (0.866_025_4f32, 0.5f32);
    s.push_layer(LayerDesc { x: lx, y: ly, width: lw, height: lh, transform: Affine::rotate_scale_about(bx + bw / 2.0, by + bh / 2.0, cs, sn, 1.0, 1.0), opacity: 0.7, mask: m, clip: None });
    let (ox, oy) = (bx - lx as f32, by - ly as f32);
    let card = Bounds::new(ox, oy, bw, bh);
    s.shadow(Shadow::new(Bounds::new(ox, oy + 2.0, bw, bh), Corners::all(10.0), 3.0, c(0x00000040), m).with_cutout(card, Corners::all(10.0)));
    s.quad(Quad { border: Edges::all(1.0), border_color: c(0xd1d5dbff), ..Quad::fill(card, Corners::all(10.0), c(0xffffffff), m) });
    let mut x = ox + 10.0;
    for t in [GLYPH_O, GLYPH_I, GLYPH_A] {
        s.mono(MonoSprite { bounds: Bounds::new(x, oy + 10.0, t.w as f32, t.h as f32), tile: tile_rect(t), color: c(0x111827ff), mask: m });
        x += t.w as f32 + 2.0;
    }
    // Nested layer: the icon square rotated −90° (cos 0, sin −1)
    let (ix, iy) = ((ox + 70.0) as i32, (oy + 30.0) as i32);
    s.push_layer(LayerDesc { x: ix, y: iy, width: 40, height: 40, transform: Affine::rotate_scale_about(ix as f32 + 20.0, iy as f32 + 20.0, 0.0, -1.0, 1.0, 1.0), opacity: 1.0, mask: m, clip: None });
    s.quad(Quad::fill(Bounds::new(2.0, 2.0, 36.0, 36.0), Corners { tl: 12.0, tr: 0.0, br: 0.0, bl: 0.0 }, c(0x2563ebff), m));
    s.mono(MonoSprite { bounds: Bounds::new(8.0, 8.0, 24.0, 24.0), tile: tile_rect(ICON_CHECK), color: c(0xffffffff), mask: m });
    s.pop_layer();
    s.pop_layer();
    // Scaled layer: 0.5×, opacity 1
    s.push_layer(LayerDesc { x: 10, y: 140, width: 60, height: 40, transform: Affine::rotate_scale_about(40.0, 160.0, 1.0, 0.0, 1.5, 0.75), opacity: 1.0, mask: m, clip: None });
    s.quad(Quad::fill(Bounds::new(4.0, 4.0, 52.0, 32.0), Corners::all(8.0), c(0x10b981ff), m));
    s.pop_layer();
    s.finish()
}

/// Scroll containers: a box with radius 12 and border 1 whose children (20 rows of card + text) are drawn at a scroll offset and clipped to the padding box + inner corners; outside it,
/// a list clipped by a rect only.
pub fn scene_scroll(order: Order) -> Scene {
    let mut s = SceneBuilder::new(256, 200, c(BG), order);
    let none = ContentMask::NONE;
    let boxb = Bounds::new(10.0, 10.0, 140.0, 180.0);
    s.quad(Quad { border: Edges::all(1.0), border_color: c(0xd1d5dbff), ..Quad::fill(boxb, Corners::all(12.0), c(0xffffffff), none) });
    let inner = Bounds::new(11.0, 11.0, 138.0, 178.0);
    let clip = ContentMask::rect(inner.x, inner.y, inner.x + inner.w, inner.y + inner.h).with_rounded(inner, Corners::all(11.0));
    let scroll = 37.5;
    for i in 0..20 {
        let y = 14.0 + i as f32 * 26.0 - scroll;
        let row = Bounds::new(14.0, y, 132.0, 22.0);
        s.shadow(Shadow::new(Bounds::new(14.0, y + 1.0, 132.0, 22.0), Corners::all(6.0), 1.5, c(0x0000001a), clip).with_cutout(row, Corners::all(6.0)));
        s.quad(Quad { border: Edges::all(1.0), border_color: c(0xe5e7ebff), ..Quad::fill(row, Corners::all(6.0), c(if i % 2 == 0 { 0xf9fafbff } else { 0xeff6ffff }), clip) });
        s.mono(MonoSprite { bounds: Bounds::new(20.0, (y + 4.0).floor(), 12.0, 14.0), tile: tile_rect(GLYPH_O), color: c(0x374151ff), mask: clip });
    }
    // Second container: square corners, rect clip only (sub-pixel scroll offset)
    let clip2 = ContentMask::rect(160.0, 20.0, 246.0, 150.0);
    s.quad(Quad::fill(Bounds::new(160.0, 20.0, 86.0, 130.0), Corners::ZERO, c(0xffffffff), none));
    for i in 0..12 {
        let y = 22.0 + i as f32 * 18.0 - 13.3;
        s.quad(Quad::fill(Bounds::new(164.0, y, 78.0, 14.0), Corners::all(7.0), c(0x93c5fdff), clip2));
    }
    s.finish()
}

/// Overlapping batches: interleaved shadows, cards, glyphs and images on top of each other (reordering may only move non-overlapping ones; the result must be bit-identical to no reordering).
pub fn scene_overlap(order: Order) -> Scene {
    let mut s = SceneBuilder::new(240, 160, c(BG), order);
    let m = ContentMask::NONE;
    for i in 0..12 {
        let (x, y) = (8.0 + (i % 6) as f32 * 36.0, 8.0 + (i / 6) as f32 * 70.0 + (i % 3) as f32 * 6.0);
        let b = Bounds::new(x, y, 48.0, 56.0);
        s.shadow(Shadow::new(Bounds::new(x, y + 3.0, 48.0, 56.0), Corners::all(8.0), 4.0, c(0x00000033), m));
        s.quad(Quad { border: Edges::all(1.0), border_color: c(0x9ca3afff), ..Quad::fill(b, Corners::all(8.0), c(if i % 2 == 0 { 0xffffffe0 } else { 0xdbeafee0 }), m) });
        s.mono(MonoSprite { bounds: Bounds::new(x + 4.0, y + 4.0, 12.0, 14.0), tile: tile_rect(GLYPH_A), color: c(0xdc2626ff), mask: m });
        if i % 4 == 1 {
            s.poly(TextureId::Image(IMAGE_ID), PolySprite { bounds: Bounds::new(x + 10.0, y + 24.0, 48.0, 32.0), src: Bounds::new(0.0, 0.0, 48.0, 32.0), opacity: 0.8, level: 1.0, _pad: [0.0; 2], mask: m });
        }
    }
    s.finish()
}

/// Measurement scene: 1200×1200, 200 rounded cards of 290×20 (white, 1px border, shadow with y offset 1 / blur 3),
/// all visible.
pub fn scene_cards_200(order: Order) -> Scene {
    let mut s = SceneBuilder::new(1200, 1200, c(BG), order);
    let m = ContentMask::NONE;
    for i in 0..200 {
        let b = Bounds::new(8.0 + (i % 4) as f32 * 298.0, 8.0 + (i / 4) as f32 * 23.8, 290.0, 20.0);
        let r = Corners::all(8.0);
        s.shadow(Shadow::new(Bounds::new(b.x, b.y + 1.0, b.w, b.h), r, 1.5, c(0x0000001a), m).with_cutout(b, r));
        s.quad(Quad { border: Edges::all(1.0), border_color: c(0xe5e7ebff), ..Quad::fill(b, r, c(0xffffffff), m) });
    }
    s.finish()
}

// ───────── Paths: triangles built by hand (no lyon); lapis_path::mesh::build generates the coverage mesh ─────────

/// Equally spaced points on the unit circle: by rotation recurrence (four operations only, bit-identical across platforms; no sin / cos). `c0, s0` is the start angle, `c, s` the step.
fn arc_points(n: usize, c0: f64, s0: f64, c: f64, s: f64) -> Vec<(f64, f64)> {
    let mut out = Vec::with_capacity(n + 1);
    let (mut x, mut y) = (c0, s0);
    for _ in 0..=n {
        out.push((x, y));
        (x, y) = (x * c - y * s, x * s + y * c);
    }
    out
}

/// Ring (triangles, 64 segments): center (cx, cy), outer radius ro, inner radius ri
pub fn ring_tris(cx: f64, cy: f64, ro: f64, ri: f64) -> Vec<[f32; 2]> {
    let pts = arc_points(64, 1.0, 0.0, 0.9951847266721969, 0.0980171403295606);
    let p = |r: f64, (x, y): (f64, f64)| [(cx + r * x) as f32, (cy + r * y) as f32];
    let mut t = Vec::new();
    for i in 0..64 {
        // The last segment connects back to the start (accumulated recurrence error leaves no gap)
        let (a, b) = (pts[i], if i == 63 { pts[0] } else { pts[i + 1] });
        t.extend([p(ro, a), p(ro, b), p(ri, b), p(ro, a), p(ri, b), p(ri, a)]);
    }
    t
}

/// Pie (sector): 40 segments of 5.75° from 20° (230° total), center (cx, cy), radius r
pub fn pie_tris(cx: f64, cy: f64, r: f64) -> Vec<[f32; 2]> {
    let pts = arc_points(40, 0.9396926207859084, 0.3420201433256687, 0.9949685182509117, 0.10018806161207629);
    let mut t = Vec::new();
    for i in 0..40 {
        let (a, b) = (pts[i], pts[i + 1]);
        t.extend([[cx as f32, cy as f32], [(cx + r * a.0) as f32, (cy + r * a.1) as f32], [(cx + r * b.0) as f32, (cy + r * b.1) as f32]]);
    }
    t
}

/// Polyline like a stroke: each segment is a rect of width `w` (two triangles), overlapping at joints (MAX blending does not darken them)
pub fn polyline_tris(pts: &[(f32, f32)], w: f32) -> Vec<[f32; 2]> {
    let mut t = Vec::new();
    for s in pts.windows(2) {
        let ((ax, ay), (bx, by)) = (s[0], s[1]);
        let (dx, dy) = (bx - ax, by - ay);
        let len = (dx * dx + dy * dy).sqrt();
        // Extend both ends by half the width (square cap) so adjacent segments overlap at joints
        let (ux, uy) = (dx / len * w * 0.5, dy / len * w * 0.5);
        let (nx, ny) = (-uy, ux);
        let q = [[ax - ux + nx, ay - uy + ny], [bx + ux + nx, by + uy + ny], [bx + ux - nx, by + uy - ny], [ax - ux - nx, ay - uy - ny]];
        t.extend([q[0], q[1], q[2], q[0], q[2], q[3]]);
    }
    t
}

/// Joint points of the stroked polyline scene (tests/gpu.rs uses them to find "joint" and "mid-segment" pixels)
pub const STROKE_PTS: [(f32, f32); 5] = [(20.0, 100.0), (60.0, 30.0), (100.0, 100.0), (140.0, 30.0), (180.0, 100.0)];
pub const STROKE_W: f32 = 10.0;
pub const STROKE_COLOR: u32 = 0x2563eb99;

/// Draws a path (as backend/gpu.rs of crates/lapis does for Prim::Path): region = mesh bounds ∩ clip ∩ target; allocate, mask, sprite
pub fn draw_path(s: &mut SceneBuilder, atlas: &mut PathAtlas, mesh: &CoverMesh, color: Rgba, clip: [i32; 4], mask: ContentMask) {
    let (tw, th) = s.target_size();
    let b = mesh.bounds;
    let (x0, y0) = (b[0].max(clip[0]).max(0), b[1].max(clip[1]).max(0));
    let (x1, y1) = (b[2].min(clip[2]).min(tw as i32), b[3].min(clip[3]).min(th as i32));
    if mesh.is_empty() || x0 >= x1 || y0 >= y1 {
        return;
    }
    let (w, h) = ((x1 - x0) as u32, (y1 - y0) as u32);
    let tile = atlas.alloc(w, h).expect("demo: path atlas full");
    s.path_cover(tile, mesh, (x0, y0));
    s.path(PathSprite::solid(Bounds::new(x0 as f32, y0 as f32, w as f32, h as f32), Bounds::new(tile.x as f32, tile.y as f32, w as f32, h as f32), color, mask));
}

/// Like [`draw_path`] with a gradient paint: `inv` maps device pixels to gradient space
pub fn draw_path_gradient(s: &mut SceneBuilder, atlas: &mut PathAtlas, mesh: &CoverMesh, g: &Gradient, inv: &lapis_path::Affine, opacity: f32, mask: ContentMask) {
    let b = mesh.bounds;
    let (tw, th) = s.target_size();
    let (x0, y0, x1, y1) = (b[0].max(0), b[1].max(0), b[2].min(tw as i32), b[3].min(th as i32));
    if mesh.is_empty() || x0 >= x1 || y0 >= y1 {
        return;
    }
    let (w, h) = ((x1 - x0) as u32, (y1 - y0) as u32);
    let tile = atlas.alloc(w, h).expect("demo: path atlas full");
    s.path_cover(tile, mesh, (x0, y0));
    let sprite = PathSprite::solid(Bounds::new(x0 as f32, y0 as f32, w as f32, h as f32), Bounds::new(tile.x as f32, tile.y as f32, w as f32, h as f32), Rgba::TRANSPARENT, mask);
    s.path_gradient(sprite, inv, g, opacity);
}

fn rect_tris(x0: f32, y0: f32, x1: f32, y1: f32) -> Vec<[f32; 2]> {
    vec![[x0, y0], [x1, y0], [x1, y1], [x0, y0], [x1, y1], [x0, y1]]
}

fn stops(v: &[(f32, u32)]) -> Vec<Stop> {
    v.iter().map(|&(offset, color)| Stop { offset, color }).collect()
}

/// Gradients: linear (pad, half-transparent stops), a vertical gradient mapped by objectBoundingBox filled into the pie, a radial with off-center focus, repeat and reflect
pub fn scene_path_gradient(order: Order) -> Scene {
    let mut s = SceneBuilder::new(240, 140, c(BG), order);
    let mut atlas = PathAtlas::new(256, 1024);
    let id = lapis_path::Affine::IDENTITY;
    let m = ContentMask::NONE;
    let lin = Gradient::new(LINEAR, 0, PAD, [12.0, 0.0, 92.0, 0.0, 0.0, 0.0], &stops(&[(0.0, 0xf97316ff), (0.6, 0x2563ebcc), (1.0, 0x16a34a00)]));
    draw_path_gradient(&mut s, &mut atlas, &pmesh::build(&rect_tris(10.0, 10.0, 100.5, 60.25), 1.0), &lin, &id, 1.0, m);
    // The vertical gradient follows the pie's bounding box (objectBoundingBox): the inverse of bounds → 0..1
    let obb = Gradient::new(LINEAR, 1, PAD, [0.0, 0.0, 0.0, 1.0, 0.0, 0.0], &stops(&[(0.0, 0xf97316cc), (1.0, 0xf9731600)]));
    let inv = obb.user_to_gradient([120.0, 10.0, 220.0, 110.0]).unwrap();
    draw_path_gradient(&mut s, &mut atlas, &pmesh::build(&pie_tris(170.0, 60.0, 50.0), 1.0), &obb, &inv, 0.9, m);
    let rad = Gradient::new(RADIAL, 0, PAD, [50.0, 105.0, 30.0, 40.0, 95.0, 0.0], &stops(&[(0.0, 0xffffffff), (0.5, 0x7c3aedff), (1.0, 0x111827ff)]));
    draw_path_gradient(&mut s, &mut atlas, &pmesh::build(&pie_tris(50.0, 105.0, 30.0), 1.0), &rad, &id, 1.0, m);
    let rep = Gradient::new(LINEAR, 0, REPEAT, [100.0, 80.0, 112.0, 92.0, 0.0, 0.0], &stops(&[(0.0, 0xdc2626ff), (1.0, 0xfde68aff)]));
    draw_path_gradient(&mut s, &mut atlas, &pmesh::build(&rect_tris(90.0, 80.0, 150.0, 130.0), 1.0), &rep, &id, 1.0, m);
    let refl = Gradient::new(RADIAL, 0, REFLECT, [200.0, 115.0, 8.0, 200.0, 115.0, 0.0], &stops(&[(0.0, 0x0f766eff), (1.0, 0xffffff00)]));
    let rr = Bounds::new(160.0, 92.0, 76.0, 44.0);
    let mask = ContentMask::rect(rr.x, rr.y, rr.x + rr.w, rr.y + rr.h).with_rounded(rr, Corners::all(12.0));
    draw_path_gradient(&mut s, &mut atlas, &pmesh::build(&rect_tris(160.0, 92.0, 236.0, 136.0), 1.0), &refl, &id, 0.8, mask);
    s.finish()
}

/// clipPath: layer compositing multiplies by a clip path's coverage. Stripes clipped to a circle; a triangle inside a rotated layer
pub fn scene_path_clip(order: Order) -> Scene {
    let mut s = SceneBuilder::new(220, 130, c(BG), order);
    let mut atlas = PathAtlas::new(256, 1024);
    let m = ContentMask::NONE;
    let stripes = |s: &mut SceneBuilder, w: f32, h: f32| {
        s.quad(Quad::fill(Bounds::new(0.0, 0.0, w, h), Corners::ZERO, c(0xfde68aff), ContentMask::NONE));
        let mut x = 0.0;
        while x < w {
            s.quad(Quad::fill(Bounds::new(x, 0.0, 6.0, h), Corners::ZERO, c(0x2563ebff), ContentMask::NONE));
            x += 12.0;
        }
    };
    s.quad(Quad::fill(Bounds::new(4.0, 4.0, 212.0, 122.0), Corners::all(8.0), c(0xffffffff), m));
    // Layer (10, 10) 100 × 100, clipped to a circle centered at (50.3, 50.6) in the layer with radius 44.2
    let tile = atlas.alloc(100, 100).unwrap();
    s.path_cover(tile, &pmesh::build(&pie_tris(50.3, 50.6, 44.2), 1.0), (0, 0));
    s.push_layer(LayerDesc { x: 10, y: 10, width: 100, height: 100, transform: Affine::IDENTITY, opacity: 1.0, mask: m, clip: Some(tile) });
    stripes(&mut s, 100.0, 100.0);
    s.pop_layer();
    // Rotated layer (opacity 0.8) clipped to a triangle
    let tile = atlas.alloc(80, 80).unwrap();
    s.path_cover(tile, &pmesh::build(&[[40.0, 4.0], [76.0, 74.0], [4.0, 74.0]], 1.0), (0, 0));
    s.push_layer(LayerDesc {
        x: 125,
        y: 25,
        width: 80,
        height: 80,
        transform: Affine::rotate_scale_about(165.0, 65.0, 0.8, 0.6, 1.0, 1.0),
        opacity: 0.8,
        mask: m,
        clip: Some(tile),
    });
    stripes(&mut s, 80.0, 80.0);
    s.pop_layer();
    s.finish()
}

const ALL: [i32; 4] = [i32::MIN / 2, i32::MIN / 2, i32::MAX / 2, i32::MAX / 2];

/// Rings: opaque, half-transparent over a card, half cut off by a rect clip
pub fn scene_path_ring(order: Order) -> Scene {
    let mut s = SceneBuilder::new(220, 120, c(BG), order);
    // Initial side deliberately small: the allocator doubles and the backend grows the atlas
    let mut atlas = PathAtlas::new(64, 1024);
    let m = ContentMask::NONE;
    draw_path(&mut s, &mut atlas, &pmesh::build(&ring_tris(50.3, 55.7, 36.4, 22.1), 1.0), c(0x7c3aedff), ALL, m);
    s.quad(Quad::fill(Bounds::new(96.0, 20.0, 60.0, 80.0), Corners::all(6.0), c(0xfde68aff), m));
    draw_path(&mut s, &mut atlas, &pmesh::build(&ring_tris(125.6, 60.2, 30.0, 26.5), 1.0), c(0x0f766eb0), ALL, m);
    // Clip: only the right half (region = bounds ∩ clip)
    let clip = [190, 0, 220, 120];
    draw_path(&mut s, &mut atlas, &pmesh::build(&ring_tris(188.0, 60.0, 24.0, 12.0), 1.0), c(0xdc2626ff), clip, ContentMask::rect(190.0, 0.0, 220.0, 120.0));
    s.finish()
}

/// Pies: a large sector + a small sector with a rounded clip
pub fn scene_path_pie(order: Order) -> Scene {
    let mut s = SceneBuilder::new(200, 120, c(BG), order);
    let mut atlas = PathAtlas::new(256, 1024);
    draw_path(&mut s, &mut atlas, &pmesh::build(&pie_tris(60.4, 60.6, 50.0), 1.0), c(0xf97316ff), ALL, ContentMask::NONE);
    let rr = Bounds::new(120.0, 20.0, 70.0, 80.0);
    let mask = ContentMask::rect(rr.x, rr.y, rr.x + rr.w, rr.y + rr.h).with_rounded(rr, Corners::all(18.0));
    draw_path(&mut s, &mut atlas, &pmesh::build(&pie_tris(155.2, 60.1, 45.0), 1.0), c(0x2563ebcc), [120, 20, 190, 100], mask);
    s.finish()
}

/// Half-transparent thick polyline (segments overlap at joints: MAX blending does not darken them), drawn again inside a rotated layer (layer passes read the same frame's masks)
pub fn scene_path_stroke(order: Order) -> Scene {
    let mut s = SceneBuilder::new(200, 130, c(BG), order);
    let mut atlas = PathAtlas::new(256, 1024);
    draw_path(&mut s, &mut atlas, &pmesh::build(&polyline_tris(&STROKE_PTS, STROKE_W), 1.0), c(STROKE_COLOR), ALL, ContentMask::NONE);
    s.push_layer(LayerDesc { x: 120, y: 70, width: 60, height: 50, transform: Affine::rotate_scale_about(150.0, 95.0, 0.8, 0.6, 1.0, 1.0), opacity: 0.9, mask: ContentMask::NONE, clip: None });
    s.quad(Quad::fill(Bounds::new(0.0, 0.0, 60.0, 50.0), Corners::all(6.0), c(0xffffffff), ContentMask::NONE));
    let zig = [(6.0, 40.0), (20.0, 10.0), (34.0, 40.0), (48.0, 10.0)];
    draw_path(&mut s, &mut atlas, &pmesh::build(&polyline_tris(&zig, 5.0), 1.0), c(0x16a34a99), ALL, ContentMask::NONE);
    s.pop_layer();
    s.finish()
}

/// Hairlines (coverage × 0.5): slanted, horizontal and vertical lines built at width 1
pub fn scene_path_hair(order: Order) -> Scene {
    let mut s = SceneBuilder::new(160, 100, c(BG), order);
    let mut atlas = PathAtlas::new(256, 1024);
    let lines: [&[(f32, f32)]; 4] = [&[(10.0, 10.0), (150.0, 90.0)], &[(10.0, 50.5), (150.0, 50.5)], &[(80.5, 5.0), (80.5, 95.0)], &[(10.0, 90.0), (60.0, 20.0), (120.0, 85.0)]];
    for (i, l) in lines.iter().enumerate() {
        let color = if i % 2 == 0 { 0x111827ff } else { 0xb91c1cff };
        draw_path(&mut s, &mut atlas, &pmesh::build(&polyline_tris(l, 1.0), 0.5), c(color), ALL, ContentMask::NONE);
    }
    s.finish()
}

pub type SceneFn = fn(Order) -> Scene;

/// All test scenes (name → function).
/// Unequal corners: some corner exceeds half the width / height after CSS scaling (short rounded-t-full bars, large top-left and bottom-right corners crossing diagonally),
/// border rings, rounded clips and outer shadows with unequal corners.
pub fn scene_corners(order: Order) -> Scene {
    let mut s = SceneBuilder::new(256, 160, c(BG), order);
    let m = ContentMask::NONE;
    // Bar chart columns: rounded-t-full scaled to the height (top two corners = height, bottom two 0)
    for (k, h) in [6.0f32, 14.0, 30.0].into_iter().enumerate() {
        let b = Bounds::new(12.0 + 26.0 * k as f32, 60.0 - h, 20.0, h);
        let r = h.min(10.0);
        s.quad(Quad::fill(b, Corners { tl: r, tr: r, br: 0.0, bl: 0.0 }, c(0x3b82f6ff), m));
    }
    // Two large diagonal corners (top left and bottom right, each 0.8 of the height): the two corner squares intersect
    s.quad(Quad::fill(Bounds::new(100.5, 10.25, 60.0, 50.0), Corners { tl: 40.0, tr: 0.0, br: 40.0, bl: 0.0 }, c(0x10b981ff), m));
    // Border (ring) with unequal corners, one over half
    s.quad(Quad {
        border: Edges::all(3.0),
        border_color: c(0xef4444ff),
        ..Quad::fill(Bounds::new(175.0, 12.0, 70.0, 40.0), Corners { tl: 36.0, tr: 4.0, br: 0.0, bl: 4.0 }, c(0xfef3c7ff), m)
    });
    // Rounded clip with unequal corners: background covers the clip box
    let inner = Bounds::new(14.0, 80.0, 100.0, 64.0);
    let clip = ContentMask::rect(inner.x, inner.y, inner.x + inner.w, inner.y + inner.h).with_rounded(inner, Corners { tl: 0.0, tr: 48.0, br: 8.0, bl: 16.0 });
    s.quad(Quad::fill(Bounds::new(0.0, 70.0, 130.0, 90.0), Corners::ZERO, c(0x6366f1ff), clip));
    // Outer shadow with unequal corners (drawn only outside the box) and the box
    let card = Bounds::new(150.0, 86.0, 80.0, 50.0);
    let rc = Corners { tl: 24.0, tr: 0.0, br: 24.0, bl: 0.0 };
    s.shadow(Shadow::new(Bounds::new(card.x, card.y + 4.0, card.w, card.h), rc, 4.0, c(0x00000060), m).with_cutout(card, rc));
    s.quad(Quad::fill(card, rc, c(0xffffffff), m));
    s.finish()
}

pub const SCENES: &[(&str, SceneFn)] = &[
    ("quads", scene_quads),
    ("shadows", scene_shadows),
    ("rings", scene_rings),
    ("glyphs", scene_glyphs),
    ("icons", scene_icons),
    ("images", scene_images),
    ("layers", scene_layers),
    ("scroll", scene_scroll),
    ("overlap", scene_overlap),
    ("cards200", scene_cards_200),
    ("corners", scene_corners),
    ("path_ring", scene_path_ring),
    ("path_pie", scene_path_pie),
    ("path_stroke", scene_path_stroke),
    ("path_hair", scene_path_hair),
    ("path_gradient", scene_path_gradient),
    ("path_clip", scene_path_clip),
];
