//! UI-side image decoding. Pixels are premultiplied RGBA8 (0xAABBGGRR).
//! No managed heap or global state.
#![forbid(unsafe_code)]
#[cfg(not(feature = "inspect"))]
pub(crate) use table::Lease;
#[cfg(feature = "inspect")]
pub(crate) use table::RenderLease as Lease;
mod table;
#[cfg(feature = "rt")]
pub(crate) mod workers;
pub use table::{ImageTable, Upload};
#[cfg(feature = "rt")]
pub(crate) use table::Admission;

pub const MAX_DIM: u32 = 16384;
pub const MAX_PIXELS: usize = 16 * 1024 * 1024;
pub const MAX_FILE: usize = 32 * 1024 * 1024;
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Error(pub u32);
pub type Result<T> = std::result::Result<T, Error>;
#[cfg(feature = "rt")]
pub use workers::{ExternalDecoder, register_external_decoder};
#[derive(Debug)]
pub struct Decoded {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<u32>,
}
// Bound compressed input, codec workspace and decoded output independently.
// Leave room for a second buffer during EXIF transforms and for the final
// premultiplied allocation. Limits alone do not enforce a pixel product.
const WORKSPACE: u64 = 128 << 20;
const MAX_DECODE: u64 = 256 << 20;
pub(crate) fn check_size(w: u32, h: u32, code: u32) -> Result<u64> {
    let count = u64::from(w) * u64::from(h);
    if count == 0 || w > MAX_DIM || h > MAX_DIM || count > MAX_PIXELS as u64 {
        return Err(Error(code));
    }
    Ok(count)
}

// Historical PNG producers used an all-zero CRC field to mean absent.
// Supply missing checksums only on those streams. A nonzero bad CRC still
// reaches the decoder unchanged. No pixel/filter processing happens here.
fn png_stream(bytes: &[u8]) -> Result<std::borrow::Cow<'_, [u8]>> {
    use std::borrow::Cow;
    let mut stream = Cow::Borrowed(bytes);
    let mut pos = 8;
    let mut palette = false;
    while let Some(header) = bytes.get(pos..pos + 8) {
        let len = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
        let end = (pos + 8).checked_add(len).filter(|n| *n <= bytes.len() - 4).ok_or(Error(10))?;
        match &header[4..] {
            b"IHDR" if len == 13 => {
                let h = &bytes[pos + 8..end];
                check_size(
                    u32::from_be_bytes(h[..4].try_into().unwrap()),
                    u32::from_be_bytes(h[4..8].try_into().unwrap()),
                    11,
                )?;
                if h[12] > 1 {
                    return Err(Error(10));
                }
                if !matches!(h[8], 1 | 2 | 4 | 8 | 16) {
                    return Err(Error(11));
                }
                palette = h[9] == 3;
            }
            b"PLTE" => palette = false,
            b"IDAT" if palette => return Err(Error(12)),
            _ => {}
        }
        if bytes[end..end + 4] == [0; 4] {
            stream.to_mut()[end..end + 4].copy_from_slice(&crc32fast::hash(&bytes[pos + 4..end]).to_be_bytes());
        }
        pos = end + 4;
    }
    Ok(stream)
}

// Preserve the public SOF diagnostics even for a truncated scan. Skip APP
// segments by length so embedded thumbnails cannot determine frame policy.
fn jpeg_frame(bytes: &[u8]) -> Result<()> {
    let mut rest = &bytes[2..];
    while let [0xff, marker, hi, lo, ..] = rest {
        if *marker == 0xff {
            rest = &rest[1..];
            continue;
        }
        let len = usize::from(u16::from_be_bytes([*hi, *lo]));
        if len < 2 {
            break;
        }
        let data = rest.get(4..2 + len).ok_or(Error(20))?;
        match marker {
            0xc0 | 0xc1 => {
                if data.first() != Some(&8) {
                    return Err(Error(21));
                }
                if !matches!(data.get(5), Some(1 | 3)) {
                    return Err(Error(22));
                }
                return Ok(());
            }
            0xc2..=0xcf if !matches!(marker, 0xc4 | 0xc8 | 0xcc) => return Err(Error(23)),
            0xda => break,
            _ => rest = &rest[2 + len..],
        }
    }
    Err(Error(20))
}

fn jpeg_bitmap(bytes: &[u8]) -> Result<::image::DynamicImage> {
    use libjpeg_turbo_rs::{DecodeLimits, Decoder, PixelFormat};
    jpeg_frame(bytes)?;
    let limits = DecodeLimits {
        max_width: MAX_DIM as usize,
        max_height: MAX_DIM as usize,
        max_memory: Some(WORKSPACE),
        max_pixels: MAX_PIXELS as u64,
        max_scans: 4,
    };
    let decoder = Decoder::new_with_limits(bytes, limits)
        .map_err(|_| Error(22))?
        .with_fast_upsample(true)
        .with_output_format(PixelFormat::Rgba);
    let orientation = decoder.exif_orientation().and_then(::image::metadata::Orientation::from_exif);
    let frame = decoder.decode_image().map_err(|_| Error(20))?;
    let rgba = ::image::RgbaImage::from_raw(frame.width as u32, frame.height as u32, frame.data).ok_or(Error(20))?;
    let mut bitmap = ::image::DynamicImage::ImageRgba8(rgba);
    if let Some(o) = orientation {
        bitmap.apply_orientation(o);
    }
    Ok(bitmap)
}

fn bitmap(bytes: &[u8]) -> Result<::image::DynamicImage> {
    use ::image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
    if bytes.len() > MAX_FILE {
        return Err(Error(4));
    }
    let format = ::image::guess_format(bytes).map_err(|_| Error(1))?;
    let input = match format {
        ImageFormat::Jpeg => return jpeg_bitmap(bytes),
        ImageFormat::Png => png_stream(bytes)?,
        ImageFormat::WebP | ImageFormat::Gif | ImageFormat::Ico => std::borrow::Cow::Borrowed(bytes),
        _ => return Err(Error(1)),
    };
    let code = 11;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIM);
    limits.max_image_height = Some(MAX_DIM);
    limits.max_alloc = Some(WORKSPACE);
    let mut reader = ImageReader::with_format(std::io::Cursor::new(input), format);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| Error(code))?;
    let (w, h) = decoder.dimensions();
    let n = check_size(w, h, code)?;
    let raw = decoder.total_bytes();
    if raw > WORKSPACE || raw * 2 + n * 4 > MAX_DECODE {
        return Err(Error(code));
    }
    let orientation = decoder.orientation().map_err(|_| Error(code))?;
    let mut bitmap = DynamicImage::from_decoder(decoder).map_err(|e| {
        if format != ImageFormat::Png {
            return Error(code);
        }
        Error(if e.to_string().to_ascii_lowercase().contains("filter") { 14 } else { 13 })
    })?;
    bitmap.apply_orientation(orientation);
    Ok(bitmap)
}

pub fn decode(bytes: &[u8]) -> Result<Decoded> {
    use ::image::DynamicImage;
    let bitmap = bitmap(bytes)?;
    let (width, height) = (bitmap.width(), bitmap.height());
    let n = check_size(width, height, 11)?;
    let mut pixels = Vec::new();
    pixels.try_reserve_exact(n as usize).map_err(|_| Error(4))?;
    // PNG 16-bit channels use their high byte, matching the UI pixel contract.
    match bitmap {
        DynamicImage::ImageLuma16(b) => pixels.extend(b.pixels().map(|p| {
            let v = u32::from(p[0] >> 8);
            premul(v, v, v, 255)
        })),
        DynamicImage::ImageLumaA16(b) => pixels.extend(b.pixels().map(|p| {
            let v = u32::from(p[0] >> 8);
            premul(v, v, v, u32::from(p[1] >> 8))
        })),
        DynamicImage::ImageRgb16(b) => pixels.extend(b.pixels().map(|p| {
            let [r, g, b] = p.0.map(|v| u32::from(v >> 8));
            premul(r, g, b, 255)
        })),
        DynamicImage::ImageRgba16(b) => pixels.extend(b.pixels().map(|p| {
            let [r, g, b, a] = p.0.map(|v| u32::from(v >> 8));
            premul(r, g, b, a)
        })),
        b => pixels.extend(b.into_rgba8().pixels().map(|p| {
            let [r, g, b, a] = p.0.map(u32::from);
            premul(r, g, b, a)
        })),
    }
    Ok(Decoded { width, height, pixels })
}
/// Lenient parsing: only the final `64` before the comma is checked;
/// URL alphabet is accepted, other characters ignored, `=` ends input.
pub fn decode_data(uri: &str) -> Result<Decoded> {
    decode_units(uri.encode_utf16())
}
/// Managed strings can contain isolated surrogates; do not use lossy UTF-8.
pub fn decode_data_units(units: &[u16]) -> Result<Decoded> {
    decode_units(units.iter().copied())
}
fn decode_units(units: impl IntoIterator<Item = u16>) -> Result<Decoded> {
    let mut units = units.into_iter();
    let (mut count, mut last, mut previous) = (0, 0, 0);
    loop {
        let c = units.next().ok_or(Error(5))?;
        if c == 44 {
            break;
        }
        count += 1;
        previous = last;
        last = c;
    }
    if count < 12 || previous != 54 || last != 52 {
        return Err(Error(5));
    }
    let mut bytes = Vec::new();
    let (mut acc, mut bits) = (0u32, 0);
    for c in units {
        let v = match c {
            65..=90 => c - 65,
            97..=122 => c - 71,
            48..=57 => c + 4,
            43 | 45 => 62,
            47 | 95 => 63,
            61 => break,
            _ => continue,
        };
        acc = acc.wrapping_shl(6) | u32::from(v);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            if bytes.len() == MAX_FILE {
                return Err(Error(4));
            }
            bytes.push((acc >> bits) as u8);
        }
    }
    decode(&bytes)
}
/// The caller supplies its sandboxed reader; this layer never opens paths directly.
/// Reader errors retain the Fs codes (1 sandbox, 2 open, 3 read).
pub fn decode_file(path: &str, read: impl FnOnce(&str) -> std::result::Result<Vec<u8>, u32>) -> Result<Decoded> {
    decode(&read(path).map_err(|code| Error(100 + code))?)
}
/// Legacy Fs path encoding is per UTF-16 code unit (CESU-8, including isolated
/// surrogates). The caller must pass these bytes to its sandboxed reader unchanged.
pub fn decode_file_units(path: &[u16], read: impl FnOnce(&[u8]) -> std::result::Result<Vec<u8>, u32>) -> Result<Decoded> {
    let mut bytes = Vec::new();
    for &c in path {
        if c < 0x80 {
            bytes.push(c as u8);
        } else if c < 0x800 {
            bytes.extend_from_slice(&[(0xc0 | (c >> 6)) as u8, (0x80 | (c & 63)) as u8]);
        } else {
            bytes.extend_from_slice(&[(0xe0 | (c >> 12)) as u8, (0x80 | ((c >> 6) & 63)) as u8, (0x80 | (c & 63)) as u8]);
        }
    }
    decode(&read(&bytes).map_err(|code| Error(100 + code))?)
}
pub(crate) fn premul(r: u32, g: u32, b: u32, a: u32) -> u32 {
    let mul = |v| {
        let t = v * a + 128;
        (t + (t >> 8)) >> 8
    };
    mul(r) | (mul(g) << 8) | (mul(b) << 16) | (a << 24)
}
pub fn checksum(pixels: &[u32]) -> u32 {
    pixels
        .iter()
        .flat_map(|p| p.to_le_bytes())
        .fold(0x811c9dc5, |h, b| (h ^ u32::from(b)).wrapping_mul(16777619))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decode_rejects_64m_before_allocating_pixels() {
        let mut png = *include_bytes!("../../tests/fixtures/stored.png");
        assert_eq!(decode(&png).unwrap().pixels.len(), 2);
        png[16..20].copy_from_slice(&8192u32.to_be_bytes());
        png[20..24].copy_from_slice(&8192u32.to_be_bytes());
        let crc = crc32fast::hash(&png[12..29]);
        png[29..33].copy_from_slice(&crc.to_be_bytes());
        assert_eq!(decode(&png).unwrap_err(), Error(11));
        assert_eq!(check_size(4096, 4096, 11), Ok(MAX_PIXELS as u64));
        assert_eq!(check_size(4096, 4097, 11), Err(Error(11)));
    }
    #[test]
    fn lossless_formats_preserve_premultiplied_color() {
        use ::image::{ImageFormat, Rgba, RgbaImage};
        for fmt in [ImageFormat::WebP, ImageFormat::Gif, ImageFormat::Ico] {
            let image = RgbaImage::from_pixel(2, 2, Rgba([255, 0, 0, 255]));
            let mut buf = std::io::Cursor::new(Vec::new());
            image.write_to(&mut buf, fmt).unwrap();
            assert_eq!(decode(buf.get_ref()).unwrap().pixels, [0xff0000ff; 4], "{fmt:?}");
        }
    }
}
