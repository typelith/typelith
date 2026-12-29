//! Mip chain and level selection of images (shared by both backends): each level's side is half the previous one rounded down (the size GPU textures require), and each pixel is the
//! area average (rounded) of the region of the previous level it covers: 2 pixels for an even side; 3 for an odd side, with the two ends weighted by the covered part. Drawing below half size moves to a smaller level (each level's
//! scale stays at or above [0.5, 1)).
//! The GPU samples with an explicit level (textureLod + nearest mip) instead of choosing by derivatives, so both sides read the same level.

pub const MAX_LEVELS: usize = 12;

#[derive(Clone, Debug)]
pub struct Level<'a> {
    pub width: u32,
    pub height: u32,
    /// Premultiplied RGBA8, row by row
    pub rgba: std::borrow::Cow<'a, [u8]>,
}

/// Level 0 is the original image; continues until 1×1 or MAX_LEVELS levels.
pub fn mip_chain(width: u32, height: u32, rgba: &[u8]) -> Vec<Level<'_>> {
    assert_eq!(Some(rgba.len()), (width as usize).checked_mul(height as usize).and_then(|px| px.checked_mul(4)), "image size");
    let mut levels = vec![Level {
        width,
        height,
        rgba: rgba.into(),
    }];
    while levels.len() < MAX_LEVELS {
        let src = levels.last().unwrap();
        let (sw, sh) = (src.width, src.height);
        if sw <= 1 || sh <= 1 {
            break;
        }
        let (w, h) = level_size(sw, sh, 1);
        let dst_len = (w as usize).checked_mul(h as usize).and_then(|px| px.checked_mul(4)).expect("mip level size");
        let mut dst = vec![0u8; dst_len];
        downsample(sw, sh, &src.rgba, &mut dst);
        levels.push(Level {
            width: w,
            height: h,
            rgba: dst.into(),
        });
    }
    levels
}

/// Generate one level in caller-owned storage. The CPU builds levels
/// lazily, the GPU back ends upload an eager chain of the same levels.
pub fn downsample(sw: u32, sh: u32, src: &[u8], dst: &mut [u8]) {
    let (w, h) = level_size(sw, sh, 1);
    assert_eq!(Some(src.len()), (sw as usize).checked_mul(sh as usize).and_then(|px| px.checked_mul(4)));
    assert_eq!(Some(dst.len()), (w as usize).checked_mul(h as usize).and_then(|px| px.checked_mul(4)));
    let columns: Vec<_> = (0..w).map(|x| covered(sw, x)).collect();
    for y in 0..h {
        let rows = covered(sh, y);
        for (x, columns) in columns.iter().enumerate() {
            let (mut sum, mut area) = ([0u64; 4], 0);
            for &(sy, high) in rows.iter().filter(|r| r.1 != 0) {
                for &(sx, wide) in columns.iter().filter(|c| c.1 != 0) {
                    let part = u64::from(high) * u64::from(wide);
                    area += part;
                    let at = (sy as usize * sw as usize + sx as usize) * 4;
                    for (sum, &c) in sum.iter_mut().zip(&src[at..at + 4]) { *sum += part * u64::from(c); }
                }
            }
            let at = (y as usize * w as usize + x) * 4;
            for (dst, sum) in dst[at..at + 4].iter_mut().zip(sum) { *dst = ((sum + area / 2) / area) as u8; }
        }
    }
}

/// The pixels of an edge of `side` that pixel `x` of the next level covers, and how much of each (in the same unit for all of them).
fn covered(side: u32, x: u32) -> [(u32, u32); 3] {
    let half = side >> 1;
    if side == 1 { return [(0, 1), (0, 0), (0, 0)]; }
    if side & 1 == 0 { return [(2 * x, 1), (2 * x + 1, 1), (0, 0)]; }
    [(2 * x, half - x), (2 * x + 1, half), (2 * x + 2, x + 1)]
}

fn halved(side: u32, k: u32) -> u32 {
    side.checked_shr(k).unwrap_or(0).max(1)
}

/// Which level to use when the image (w × h) is drawn at dw × dh.
pub fn pick_level(w: u32, h: u32, dw: f32, dh: f32, levels: usize) -> u32 {
    let mut k = 0usize;
    let mut sc = (dw / w as f32).min(dh / h as f32);
    let (mut lw, mut lh) = (w, h);
    while sc < 0.5 && k + 1 < levels && lw > 1 && lh > 1 {
        k += 1;
        sc *= 2.0;
        (lw, lh) = level_size(lw, lh, 1);
    }
    k as u32
}

/// Size of level k.
pub fn level_size(w: u32, h: u32, k: u32) -> (u32, u32) {
    (halved(w, k), halved(h, k))
}
