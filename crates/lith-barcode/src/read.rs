//! Finding a QR code in a grey picture. The picture is untrusted: the reader may panic over it (caught here), and the size, the time and the text
//! are limited. The steps are those of rxing's `QrReader`, whose loop has no end to it: a picture full of finder patterns took 16 s.
use rxing::common::{DetectorRXingResult, HybridBinarizer};
use rxing::qrcode::cpp_port::decoder::Decode;
use rxing::qrcode::cpp_port::detector::{FindFinderPatterns, GenerateFinderPatternSets, SampleQR};
use rxing::{BinaryBitmap, Luma8LuminanceSource};
use std::cmp::Reverse;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::time::{Duration, Instant};

/// Of the finder patterns in a picture only the largest are looked at. A code has three; noise makes some dozens of small ones.
const MAX_PATTERNS: usize = 128;
/// After this time [`look`] begins with no other candidate. A camera sends the next frame soon; a picture that takes longer is dropped.
const TIME: Duration = Duration::from_millis(100);
/// 4096 × 4096: more than any picture a caller has a reason to pass; a scanner uses about 1280 × 720.
const MAX_SIDE: usize = 4096;
/// The largest QR code holds 7089 digits or 2953 bytes.
const MAX_TEXT: usize = 7089;

pub struct Luma<'a> {
    data: &'a [u8],
    width: usize,
    height: usize,
    stride: usize,
}
impl<'a> Luma<'a> {
    /// None if `data` does not hold the picture. The last row may end at its last pixel, as camera planes do.
    pub fn new(data: &'a [u8], width: usize, height: usize, stride: usize) -> Option<Self> {
        let ok = (1..=MAX_SIDE).contains(&width) && (1..=MAX_SIDE).contains(&height) && stride >= width && stride <= 4 * MAX_SIDE
            && data.len() >= stride * (height - 1) + width;
        ok.then_some(Self { data, width, height, stride })
    }
    fn rows(&self) -> impl Iterator<Item = &'a [u8]> + use<'a> {
        let (data, width, stride) = (self.data, self.width, self.stride);
        (0..self.height).map(move |y| &data[y * stride..y * stride + width])
    }
    fn full(&self, flip: u8) -> Vec<u8> {
        self.rows().flatten().map(|p| p ^ flip).collect()
    }
    /// Half the size without the thin lines of the other colour that a terminal leaves between its rows: up to three pixels, dark ones if
    /// `lightest`. Each pixel is the lightest of four; then the lightest of its neighbours; then the darkest, so that nothing else grows.
    fn half(&self, lightest: bool, flip: u8) -> Vec<u8> {
        let (width, height) = (self.width / 2, self.height / 2);
        // The darkest of a picture is the lightest of its negative.
        let negative = if lightest { 0 } else { 0xff };
        let mut out = Vec::with_capacity(width * height);
        for y in 0..height {
            let row = |y: usize| self.data[y * self.stride..][..width * 2].as_chunks::<2>().0;
            out.extend(row(2 * y).iter().zip(row(2 * y + 1)).map(|(a, b)| (a[0] ^ negative).max(a[1] ^ negative).max(b[0] ^ negative).max(b[1] ^ negative)));
        }
        if width > 1 && height > 1 {
            // In place: each pixel with the ones to its right and below it, then with those to its left and above it.
            for y in 0..height {
                let (row, below) = out[y * width..].split_at_mut(width);
                if let Some(below) = below.get(..width) { row.iter_mut().zip(below).for_each(|(p, q)| *p = (*p).max(*q)); }
                for x in 1..width { row[x - 1] = row[x - 1].max(row[x]); }
            }
            for y in (0..height).rev() {
                let (above, row) = out.split_at_mut(y * width);
                let row = &mut row[..width];
                if y > 0 { row.iter_mut().zip(&above[(y - 1) * width..]).for_each(|(p, q)| *p = (*p).min(*q)); }
                for x in (1..width).rev() { row[x] = row[x].min(row[x - 1]); }
            }
        }
        out.iter_mut().for_each(|p| *p ^= flip ^ negative);
        out
    }
}

/// One way to look at the picture. The codes of terminals are light on dark, or dark on light with a gap in either color.
#[derive(Clone, Copy)]
pub struct Look {
    scale: Scale,
    light_code: bool,
}
#[derive(Clone, Copy)]
enum Scale {
    Full,
    HalfLightest,
    HalfDarkest,
}
const fn both(scale: Scale) -> [Look; 2] {
    [Look { scale, light_code: false }, Look { scale, light_code: true }]
}
/// A camera's frames get these by turns, a pair each.
pub const LOOKS: [[Look; 2]; 3] = [both(Scale::HalfLightest), both(Scale::Full), both(Scale::HalfDarkest)];

#[cfg(any(target_os = "android", test))]
pub fn look(luma: &Luma, how: Look) -> Option<String> {
    look_within(luma, how, TIME)
}

/// [`look`] with another time to try the candidates in; the tests of what is read set none, so that a busy machine reads the same.
fn look_within(luma: &Luma, Look { scale, light_code }: Look, time: Duration) -> Option<String> {
    let flip = if light_code { 0xff } else { 0 };
    let (pixels, width, height, smallest) = match scale {
        Scale::Full => (luma.full(flip), luma.width, luma.height, 2),
        half => (luma.half(matches!(half, Scale::HalfLightest), flip), luma.width / 2, luma.height / 2, 1),
    };
    let text = catch_unwind(AssertUnwindSafe(|| find(pixels, width as u32, height as u32, smallest, time))).ok()??;
    (!text.is_empty() && text.encode_utf16().count() <= MAX_TEXT).then_some(text)
}

/// `smallest`: a module's size in pixels. The time to find the patterns grows with the square of their number, and a picture has room for
/// four times as many of one pixel as of two, which no camera shows sharply enough to be read.
fn find(pixels: Vec<u8>, width: u32, height: u32, smallest: u32, time: Duration) -> Option<String> {
    let start = Instant::now();
    let picture = BinaryBitmap::new(HybridBinarizer::new(Luma8LuminanceSource::new(pixels, width, height).ok()?));
    let bits = picture.get_black_matrix();
    let mut patterns = FindFinderPatterns(bits, true, smallest);
    patterns.sort_by_key(|p| Reverse(p.size));
    patterns.truncate(MAX_PATTERNS);
    GenerateFinderPatternSets(&mut patterns).iter().take_while(|_| start.elapsed() < time).find_map(|set| {
        let code = SampleQR(bits, set).ok()?;
        let read = Decode(code.getBits()).ok().filter(|r| r.isValid())?;
        Some(read.text().to_string())
    })
}

pub fn read(luma: &Luma) -> Option<String> {
    read_within(luma, TIME)
}

fn read_within(luma: &Luma, time: Duration) -> Option<String> {
    LOOKS.as_flattened().iter().find_map(|&l| look_within(luma, l, time))
}

#[cfg(test)]
mod tests;
