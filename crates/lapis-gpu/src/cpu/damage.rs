//! What the CPU back end has to paint again. A pixel is the clear color and, in the order they are drawn, everything whose
//! raster rectangle holds it: the window is cut into tiles, each keeps a hash of that list for itself, and a tile whose hash
//! is the one of the last frame still holds its pixels. A primitive's hash is its own bytes and the version of what it samples.
use crate::math::PixRect;

const TILE: i32 = 32;

pub(super) fn mix(h: u64, v: u64) -> u64 {
    let x = (h ^ v).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    x ^ (x >> 29)
}

pub(super) fn mix_bytes(h: u64, bytes: &[u8]) -> u64 {
    let (words, rest) = bytes.as_chunks::<8>();
    let h = words.iter().fold(mix(h, bytes.len() as u64), |h, w| mix(h, u64::from_le_bytes(*w)));
    rest.iter().fold(h, |h, &b| mix(h, u64::from(b)))
}

#[derive(PartialEq)]
pub(super) struct Tiles {
    width: i32,
    height: i32,
    hashes: Vec<u64>,
}

impl Tiles {
    pub(super) fn new(width: u32, height: u32, clear: u64) -> Tiles {
        let (width, height) = (width as i32, height as i32);
        let count = (width as usize).div_ceil(TILE as usize) * (height as usize).div_ceil(TILE as usize);
        Tiles { width, height, hashes: vec![clear; count] }
    }

    fn columns(&self) -> i32 {
        (self.width + TILE - 1) / TILE
    }

    /// Something of hash `item` is drawn into `r`, over what is there so far.
    pub(super) fn add(&mut self, r: PixRect, item: u64) {
        if r.is_empty() {
            return;
        }
        let columns = self.columns();
        for y in r.y0 / TILE..=(r.y1 - 1) / TILE {
            for x in r.x0 / TILE..=(r.x1 - 1) / TILE {
                let h = &mut self.hashes[(y * columns + x) as usize];
                *h = mix(*h, item);
            }
        }
    }

    /// The rectangles, none over another, of the tiles that differ from `last`; the whole window when there is no `last` of
    /// this size.
    pub(super) fn changed(&self, last: Option<&Tiles>) -> Vec<PixRect> {
        let all = PixRect { x0: 0, y0: 0, x1: self.width, y1: self.height };
        let Some(last) = last.filter(|l| (l.width, l.height) == (self.width, self.height)) else { return vec![all] };
        let columns = self.columns() as usize;
        let mut out: Vec<PixRect> = Vec::new();
        for (row, (now, then)) in self.hashes.chunks(columns).zip(last.hashes.chunks(columns)).enumerate() {
            let (y0, y1) = (row as i32 * TILE, ((row as i32 + 1) * TILE).min(self.height));
            let mut x = 0;
            while x < columns {
                if now[x] == then[x] {
                    x += 1;
                    continue;
                }
                let start = x;
                while x < columns && now[x] != then[x] {
                    x += 1;
                }
                let (x0, x1) = (start as i32 * TILE, (x as i32 * TILE).min(self.width));
                // A run under an equal one of the row above grows it.
                match out.iter_mut().rev().find(|r| (r.x0, r.x1, r.y1) == (x0, x1, y0)) {
                    Some(r) => r.y1 = y1,
                    None => out.push(PixRect { x0, y0, x1, y1 }),
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use crate::cpu::CpuBackend;
    use crate::*;

    const W: u32 = 150;
    const H: u32 = 110;

    struct Random(u64);
    impl Random {
        fn next(&mut self, below: u32) -> u32 {
            self.0 = super::mix(self.0, 1);
            (self.0 >> 33) as u32 % below
        }
        fn at(&mut self, below: u32) -> f32 {
            self.next(below * 4) as f32 / 4.
        }
        fn color(&mut self) -> Rgba {
            let alpha = [255, 255, 128, 40][self.next(4) as usize];
            Rgba::from_u32(self.next(0xffffff) << 8 | alpha)
        }
        fn rect(&mut self) -> Bounds {
            Bounds::new(self.at(W) - 10., self.at(H) - 10., 1. + self.at(60), 1. + self.at(40))
        }
        fn mask(&mut self) -> ContentMask {
            if self.next(3) == 0 { ContentMask::rect(self.at(W / 2), self.at(H / 2), self.at(W / 2) + W as f32 / 2., self.at(H / 2) + H as f32 / 2.) } else { ContentMask::NONE }
        }
    }

    /// One thing of a frame, made from a seed of its own: the same seed draws the same.
    fn draw(sb: &mut SceneBuilder, seed: u64, paths: &mut u32) {
        let mut r = Random(seed);
        let (bounds, mask, color) = (r.rect(), r.mask(), r.color());
        let radius = r.at(12);
        let radii = Corners { tl: radius, tr: radius, br: 0., bl: radius };
        match r.next(9) {
            0 => sb.quad(Quad::fill(bounds, radii, color, mask)),
            1 => sb.quad(Quad { border: Edges { top: 1., right: 2.5, bottom: 1., left: 0. }, border_color: r.color(), ..Quad::fill(bounds, radii, color, mask) }),
            2 => sb.shadow(Shadow::new(bounds, radii, r.at(6), color, mask)),
            3 => sb.mono(MonoSprite { bounds: Bounds::new(bounds.x, bounds.y, 9., 11.), tile: Bounds::new(r.next(5) as f32 * 11., r.next(5) as f32 * 11., 9., 11.), color, mask }),
            4 => sb.poly(TextureId::Image(1 + r.next(2)), PolySprite { bounds, src: Bounds::new(0., 0., 8., 8.), opacity: r.at(1), level: 0., _pad: [0.; 2], mask }),
            5 => sb.destination_out(Quad::fill(bounds, radii, color, mask)),
            6 => {
                let (side, tile) = (20, AtlasRect { x: *paths * 24, y: 0, w: 20, h: 20 });
                if tile.x + tile.w > 128 {
                    return;
                }
                *paths += 1;
                let (x, y) = (bounds.x.floor() as i32, bounds.y.floor() as i32);
                let vertex = |dx: f32, dy: f32| lapis_path::CoverVertex { x: x as f32 + dx, y: y as f32 + dy, d: [1e6; 3], ..bytemuck::Zeroable::zeroed() };
                let top = r.at(side);
                sb.path_cover(tile, &lapis_path::CoverMesh { vertices: vec![vertex(top, 0.), vertex(20., 20.), vertex(0., 20.)], bounds: [x, y, x + 20, y + 20] }, (x, y));
                sb.path(PathSprite { bounds: Bounds::new(x as f32, y as f32, 20., 20.), tile: Bounds::new(tile.x as f32, tile.y as f32, 20., 20.), color, mask, ..bytemuck::Zeroable::zeroed() });
            }
            _ => {
                sb.push_layer(LayerDesc { x: bounds.x as i32, y: bounds.y as i32, width: 40, height: 30, transform: Affine::IDENTITY, opacity: [1., 0.5][r.next(2) as usize], mask, clip: None });
                for k in 0..3 {
                    let at = Bounds::new(r.at(30), r.at(20), 12., 9.);
                    sb.quad(Quad::fill(at, radii, Rgba::from_u32(0x2080_c0a0 + k), ContentMask::NONE));
                }
                if r.next(2) == 0 {
                    sb.pop_layer();
                } else {
                    let angle = r.at(6);
                    sb.pop_rotated(bounds.x + 20., bounds.y + 15., angle.cos(), angle.sin());
                }
            }
        }
    }

    enum Upload {
        Atlas(AtlasRect, u8),
        Image(u32, u8),
    }
    fn apply(cpu: &mut CpuBackend, u: &Upload) {
        match *u {
            Upload::Atlas(rect, v) => {
                let bytes: Vec<u8> = (0..rect.w * rect.h).map(|i| (i as u8).wrapping_mul(v)).collect();
                cpu.update_atlas(AtlasKind::Mono, rect, &bytes).unwrap();
            }
            Upload::Image(id, v) => cpu.upload_image(id, 8, 8, &(0..256).map(|i| (i as u8).wrapping_mul(v) | 1).collect::<Vec<_>>()).unwrap(),
        }
    }

    /// Frames that add, take away, reorder and change things, and replace textures: what is painted over the last frame is,
    /// byte for byte, what a fresh backend paints.
    #[test]
    fn painting_the_changes_equals_painting_the_whole_frame() {
        let options = BackendOptions { width: W, height: H, mono_atlas: 64, poly_atlas: 4, path_atlas: 128, ..BackendOptions::default() };
        for seed in 0..40u64 {
            let straight = seed % 2 == 0;
            let new = || {
                let cpu = CpuBackend::new(&options);
                if straight { cpu.with_rgba8_sources() } else { cpu }
            };
            let mut r = Random(seed);
            let mut uploads = vec![Upload::Atlas(AtlasRect { x: 0, y: 0, w: 64, h: 64 }, 7), Upload::Image(1, 3), Upload::Image(2, 5)];
            let mut things: Vec<u64> = (0..12).map(|_| u64::from(r.next(u32::MAX))).collect();
            let mut kept = new();
            uploads.iter().for_each(|u| apply(&mut kept, u));
            let (mut less, mut frames) = (0, 0);
            for frame in 0..30 {
                let at = r.next(things.len() as u32) as usize;
                match r.next(8) {
                    0 => things.insert(at, u64::from(r.next(u32::MAX))),
                    1 if things.len() > 3 => drop(things.remove(at)),
                    2 => things.swap(at, 0),
                    3 => {
                        uploads.push(Upload::Atlas(AtlasRect { x: r.next(50), y: r.next(50), w: 1 + r.next(14), h: 1 + r.next(14) }, r.next(255) as u8));
                        apply(&mut kept, uploads.last().unwrap());
                    }
                    4 => {
                        uploads.push(Upload::Image(1 + r.next(2), r.next(255) as u8));
                        apply(&mut kept, uploads.last().unwrap());
                    }
                    5 => {}
                    _ => things[at] = u64::from(r.next(u32::MAX)),
                }
                let mut sb = SceneBuilder::new(W, H, Rgba::from_u32(0x1020_30ff), Order::Painter);
                let mut paths = 0;
                things.iter().for_each(|&t| draw(&mut sb, t, &mut paths));
                let scene = sb.finish();
                let mut fresh = new();
                uploads.iter().for_each(|u| apply(&mut fresh, u));
                kept.render(&scene).unwrap();
                fresh.render(&scene).unwrap();
                assert!(kept.pixels() == fresh.pixels(), "seed {seed}, frame {frame}");
                less += usize::from(kept.repainted() < (W * H) as usize);
                frames += 1;
            }
            assert!(less * 2 > frames, "seed {seed}: only {less} of {frames} frames painted less than all");
        }
    }
}
