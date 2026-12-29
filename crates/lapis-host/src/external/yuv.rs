//! Camera and decoder YUV to upright RGBA in one pass. Coefficients in Q16 fixed point.

impl Format {
    fn coefficients(self) -> [i32; 6] {
        if self.matrix == 2020 {
            return if self.full { [0, 65536, 96639, 10784, 37444, 123299] }
                else { [16, 76309, 110014, 12277, 42626, 140363] };
        }
        // Black, luma gain, Cr to R, Cb and Cr to subtract from G, Cb to B.
        match (self.matrix == 709, self.full) {
            (false, true) => [0, 65536, 91881, 22554, 46802, 116130],
            (true, true) => [0, 65536, 103206, 12276, 30679, 121609],
            (false, false) => [16, 76309, 104597, 25675, 53279, 132201],
            (true, false) => [16, 76309, 117489, 13975, 34925, 138438],
        }
    }
}

#[derive(Clone, Copy)]
pub struct Plane<'a> {
    pub data: &'a [u8],
    pub stride: usize,
    /// Bytes between samples in a row, including the other component for interleaved chroma.
    pub step: usize,
}
impl Plane<'_> {
    fn holds(&self, width: usize, height: usize, bytes: usize) -> bool {
        if !(bytes..=1 << 16).contains(&self.step) || self.stride > 1 << 16 { return false; }
        let row = (width - 1) * self.step + bytes;
        self.stride >= row && self.data.len() >= self.stride * (height - 1) + row
    }
}
pub struct Picture<'a> {
    pub width: usize,
    pub height: usize,
    pub y: Plane<'a>,
    pub u: Plane<'a>,
    pub v: Plane<'a>,
}

#[derive(Clone, Copy)]
pub struct Format {
    pub bits: u32,
    pub chroma_w: u32,
    pub chroma_h: u32,
    pub matrix: u32,
    pub full: bool,
}

/// Where a pixel of the result comes from: `start + x · across + y · down` in the camera's picture.
struct Walk {
    start: [isize; 2],
    across: [isize; 2],
    down: [isize; 2],
}

impl Picture<'_> {
    /// Android flexible 8-bit 4:2:0 or P010. Padding after the last sample may be absent.
    pub fn valid(&self) -> bool {
        let bytes = self.y.step;
        let side = |n: usize| (1..=8192).contains(&n) && (bytes == 2 || n.is_multiple_of(2));
        matches!(bytes, 1 | 2) && side(self.width) && side(self.height) && self.y.holds(self.width, self.height, bytes)
            && [self.u, self.v].iter().all(|p| (bytes == 1 || p.step == 4 && p.stride >= 4 * self.width.div_ceil(2))
                && p.holds(self.width.div_ceil(2), self.height.div_ceil(2), bytes))
    }
    // MediaPlayer cannot request smaller buffers. Subsample directly into the slot,
    // before allocating any RGBA at decoder resolution. Preserve the natural aspect.
    fn step(&self) -> usize {
        self.width.max(self.height).div_ceil(1920).max(self.width.min(self.height).div_ceil(1088))
    }
    /// The output size after `turns` clockwise quarters.
    pub fn turned(&self, turns: u32) -> (u32, u32) {
        let step = self.step();
        let (w, h) = (self.width.div_ceil(step) as u32, self.height.div_ceil(step) as u32);
        if turns % 2 == 1 { (h, w) } else { (w, h) }
    }
    /// `mirror`: left and right change places after the turn, as a user expects of a camera that looks at them.
    /// `out` holds the turned size; the picture is [`valid`](Self::valid).
    pub fn draw(&self, turns: u32, mirror: bool, matrix: u32, full: bool, out: &mut [u8]) {
        let format = Format { bits: 8, chroma_w: 1, chroma_h: 1, matrix, full };
        if self.y.step == 2 {
            self.convert::<6>(turns, mirror, Format { bits: 10, ..format }, out)
        } else {
            self.draw_format(turns, mirror, format, out)
        }
    }
    /// Planes cover the coded size (rounded up for subsampled chroma). Both empty means grey.
    pub fn draw_format(&self, turns: u32, mirror: bool, format: Format, out: &mut [u8]) {
        self.convert::<0>(turns, mirror, format, out)
    }
    fn convert<const LOW_PADDING: u32>(&self, turns: u32, mirror: bool, format: Format, out: &mut [u8]) {
        let [black, gain, rv, gu, gv, bu] = format.coefficients();
        let shift = format.bits - 8;
        let sample = |p: &Plane, x: usize, y: usize| {
            let i = y * p.stride + x * p.step;
            if shift == 0 { i32::from(p.data[i]) }
            else { i32::from(u16::from_le_bytes([p.data[i], p.data[i + 1]]) >> LOW_PADDING) & ((1 << format.bits) - 1) }
        };
        let (w, h) = (self.width as isize, self.height as isize);
        let mut walk = match turns % 4 {
            0 => Walk { start: [0, 0], across: [1, 0], down: [0, 1] },
            1 => Walk { start: [0, h - 1], across: [0, -1], down: [1, 0] },
            2 => Walk { start: [w - 1, h - 1], across: [-1, 0], down: [0, -1] },
            _ => Walk { start: [w - 1, 0], across: [0, 1], down: [-1, 0] },
        };
        let row = self.turned(turns).0 as usize;
        let step = self.step() as isize;
        for axis in 0..2 {
            walk.across[axis] *= step;
            walk.down[axis] *= step;
        }
        if mirror {
            for i in 0..2 {
                walk.start[i] += walk.across[i] * (row as isize - 1);
                walk.across[i] = -walk.across[i];
            }
        }
        for (dy, line) in out.chunks_exact_mut(row * 4).enumerate() {
            let [mut x, mut y] = [0, 1].map(|i| walk.start[i] + walk.down[i] * dy as isize);
            for pixel in line.as_chunks_mut::<4>().0 {
                let (sx, sy) = (x as usize, y as usize);
                let chroma = |p: &Plane| if p.data.is_empty() { 0 } else {
                    sample(p, sx >> format.chroma_w, sy >> format.chroma_h) - (128 << shift)
                };
                let l = (sample(&self.y, sx, sy) - (black << shift)) * gain;
                let (u, v) = (chroma(&self.u), chroma(&self.v));
                let byte = |n: i32| ((n + (1 << (15 + shift))) >> (16 + shift)).clamp(0, 255) as u8;
                *pixel = [byte(l + rv * v), byte(l - gu * u - gv * v), byte(l + bu * u), 255];
                x += walk.across[0];
                y += walk.across[1];
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decoder_depth_subsampling_grey_and_bt2020() {
        let y = [0, 0, 0, 2, 255, 3, 0, 2];
        let uv = [0, 2, 0, 3, 0, 1, 0, 2];
        let plane = |data| Plane { data, stride: 4, step: 2 };
        let mut p = Picture { width: 2, height: 2, y: plane(&y), u: plane(&[]), v: plane(&[]) };
        let mut output = [0; 16];
        let mut format = Format { bits: 10, chroma_w: 0, chroma_h: 0, matrix: 2020, full: true };
        p.draw_format(0, false, format, &mut output);
        assert_eq!(&output[..12], &[0,0,0,255, 128,128,128,255, 255,255,255,255]);
        p.v = plane(&uv);
        p.u = plane(&uv);
        p.draw_format(0, false, format, &mut output);
        assert_eq!(&output[4..8], &[222,81,248,255]);
        format.chroma_w = 1;
        p.draw_format(0, false, format, &mut output);
        assert_eq!(&output[4..8], &[128,128,128,255]);
        assert!(output[12] < 40);
        format.chroma_h = 1;
        p.draw_format(0, false, format, &mut output);
        assert_eq!(&output[12..], &[128,128,128,255]);
    }

    #[test]
    fn p010_matches_low_aligned_bt2020_on_odd_cropped_planes() {
        // 5 x 3. The last row has no trailing padding, and V starts two bytes into UV.
        let words = |samples: &[u16], shift: u32| samples.iter()
            .flat_map(|&s| (s << shift).to_le_bytes()).collect::<Vec<_>>();
        for full in [true, false] {
            let (black, white) = if full { (0, 1023) } else { (64, 940) };
            let y = [black, white, 512, 512, 512, black, white, 512, 512, 512, 294, 294, 658, 658, 116];
            let u = [512, 768, 256, 387, 189, 960];
            let v = [512, 768, 256, 960, 100, 476];
            let mut expected = [0; 60];
            Picture { width: 5, height: 3,
                y: Plane { data: &words(&y, 0), stride: 10, step: 2 },
                u: Plane { data: &words(&u, 0), stride: 6, step: 2 },
                v: Plane { data: &words(&v, 0), stride: 6, step: 2 },
            }.draw_format(0, false, Format { bits: 10, chroma_w: 1, chroma_h: 1, matrix: 2020, full }, &mut expected);
            let luma = words(&[&y[..5], &[42], &y[5..10], &[42], &y[10..]].concat(), 6);
            let uv = words(&[512,512, 768,768, 256,256, 42,42, 387,960, 189,100, 960,476], 6);
            let chroma = |data| Plane { data, stride: 16, step: 4 };
            let mut p = Picture { width: 5, height: 3, y: Plane { data: &luma, stride: 12, step: 2 },
                u: chroma(uv.as_slice()), v: chroma(&uv[2..]) };
            assert!(p.valid());
            let mut actual = [0; 60];
            p.draw(0, false, 2020, full, &mut actual);
            assert_eq!(actual, expected);
            assert_eq!(&actual[..8], &[0,0,0,255, 255,255,255,255]);
            if full {
                assert_eq!(&actual[8..12], &[222,81,248,255]);
            } else {
                for (x, rgb) in [(0, [255,0,0]), (2, [0,255,0]), (4, [0,0,255])] {
                    assert_eq!(&actual[40 + x * 4..43 + x * 4], &rgb);
                }
            }
            p.v.data = &uv[2..uv.len() - 1];
            assert!(!p.valid());
            p.v = chroma(&uv[2..]);
            p.u.step = 2;
            assert!(!p.valid());
            p.u.step = 4;
            p.u.stride = 10; // The last Cr would overlap the next Cb.
            assert!(!p.valid());
            p.u.stride = 16;
            p.y.stride = 9;
            assert!(!p.valid());
            p.y.stride = 12;
            p.y.data = &luma[..luma.len() - 1];
            assert!(!p.valid());
        }
    }

    #[test]
    #[ignore = "benchmark: run by hand, in release mode"]
    fn conversion_1080p() {
        let y = vec![90; 1920 * 1080];
        let uv = vec![120; y.len() / 4];
        let color = Plane { data: &uv, stride: 960, step: 1 };
        let p = Picture { width: 1920, height: 1080, y: Plane { data: &y, stride: 1920, step: 1 }, u: color, v: color };
        let mut out = vec![0; y.len() * 4];
        let start = std::time::Instant::now();
        for _ in 0..60 { p.draw(0, false, 601, true, std::hint::black_box(&mut out)); }
        eprintln!("1080p 8-bit 4:2:0: {:.2} ms/frame", start.elapsed().as_secs_f64() * 1000. / 60.);
    }

    #[test]
    fn oversized_frames_sample_the_original_planes() {
        let y = vec![235; 1922 * 2];
        let uv = vec![128; 1922];
        let mut p = picture(&y, &uv);
        p.width = 1922;
        p.y.stride = 1922;
        p.u.stride = 1922;
        p.v.stride = 1922;
        assert!(p.valid());
        assert_eq!(p.turned(1), (1, 961));
        let mut out = vec![0; 961 * 4];
        p.draw(1, true, 709, false, &mut out);
        assert!(out.iter().all(|&c| c == 255));
    }

    #[test]
    fn video_matrix_and_range() {
        for (matrix, full, rgb) in [
            (601, false, [249, 30, 0]), (709, false, [255, 46, 0]), (2020, false, [255, 33, 0]),
            (601, true, [233, 41, 0]), (709, true, [251, 55, 0]), (2020, true, [240, 43, 0]),
        ] {
            let mut out = [0; 32];
            picture(&[90; 10], &[60, 230, 60, 230]).draw(0, false, matrix, full, &mut out);
            assert_eq!(&out[..3], &rgb, "matrix={matrix}, full={full}");
        }
    }

    /// 4 × 2, red on the left and blue on the right; the second row darker. The color planes share their memory, as on most phones.
    fn frame() -> (Vec<u8>, Vec<u8>) {
        (vec![76, 76, 29, 29, 0, 99, 40, 40, 20, 20, 9, 9], vec![85, 255, 255, 107])
    }
    fn picture<'a>(y: &'a [u8], uv: &'a [u8]) -> Picture<'a> {
        let color = |data| Plane { data, stride: 4, step: 2 };
        Picture { width: 4, height: 2, y: Plane { data: y, stride: 6, step: 1 }, u: color(uv), v: color(&uv[1..]) }
    }
    /// Red, dark red, blue, dark blue as letters
    fn letters(p: &Picture, turns: u32, mirror: bool) -> Vec<String> {
        let (w, h) = p.turned(turns);
        let mut out = vec![0; (w * h * 4) as usize];
        p.draw(turns, mirror, 601, true, &mut out);
        out.chunks(w as usize * 4).map(|row| row.chunks(4).map(|c| match (c[0] > 100, c[2] > 100, c[1]) {
            (true, false, _) => if c[0] > 250 { 'R' } else { 'r' },
            (false, true, _) => if c[2] > 250 { 'B' } else { 'b' },
            _ => '?',
        }).collect()).collect()
    }

    #[test]
    fn colors_turns_and_mirroring() {
        let (y, uv) = frame();
        let p = picture(&y, &uv);
        assert!(p.valid());
        let mut out = vec![0; 32];
        p.draw(0, false, 601, true, &mut out);
        assert!(out[0] >= 253 && out[1] <= 2 && out[2] <= 2 && out[3] == 255, "red: {:?}", &out[..4]);
        assert!(out[8] <= 2 && out[9] <= 2 && out[10] >= 253, "blue: {:?}", &out[8..12]);
        assert_eq!(letters(&p, 0, false), ["RRBB", "rrbb"]);
        assert_eq!(letters(&p, 1, false), ["rR", "rR", "bB", "bB"]);
        assert_eq!(letters(&p, 2, false), ["bbrr", "BBRR"]);
        assert_eq!(letters(&p, 3, false), ["Bb", "Bb", "Rr", "Rr"]);
        assert_eq!(letters(&p, 0, true), ["BBRR", "bbrr"]);
        assert_eq!(letters(&p, 1, true), ["Rr", "Rr", "Bb", "Bb"]);
    }

    #[test]
    fn short_planes_are_refused() {
        let (y, uv) = frame();
        // The last row of each plane ends at its last sample.
        assert!(picture(&y[..10], &uv).valid());
        assert!(!picture(&y[..9], &uv).valid());
        assert!(!picture(&y, &uv[..3]).valid());
        let p = picture(&y, &uv);
        assert!(!Picture { width: 0, ..p }.valid());
        assert!(!Picture { width: 3, ..picture(&y, &uv) }.valid());
        assert!(!Picture { y: Plane { data: &y, stride: 3, step: 1 }, ..picture(&y, &uv) }.valid());
        assert!(!Picture { height: usize::MAX - 1, ..picture(&y, &uv) }.valid());
    }
}
