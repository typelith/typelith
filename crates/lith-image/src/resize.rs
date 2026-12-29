//! Shrinks an encoded image. JPEG is decoded at a fraction of its size, so a photo far beyond what could be held whole works.
use image::imageops::{self, FilterType};
use image::metadata::Orientation;
use image::{ColorType, DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, ImageFormat, ImageReader, Limits, RgbImage, RgbaImage};
use libjpeg_turbo_rs::{DecodeLimits, Decoder, Encoder, PixelFormat, ScalingFactor, Subsampling};
use std::io::Cursor;

/// The type is not one of PNG, JPEG, WebP and GIF.
pub const TYPE: &str = "ERR_IMAGE_TYPE";
/// The image needs more memory than one may use.
pub const SIZE: &str = "ERR_IMAGE_SIZE";
/// The bytes are not a valid image of their type.
pub const DATA: &str = "ERR_IMAGE_DATA";

/// What decoding one image may allocate, checked from its header before anything is allocated.
pub const MAX_MEMORY: u64 = 256 << 20;
const MAX_FILE: usize = 64 << 20;
/// A colour profile is a few KB; one this large is not worth carrying along.
const MAX_PROFILE: usize = 1 << 20;

#[derive(Debug)]
pub struct Failure {
    pub code: &'static str,
    pub message: String,
}

fn fail<T>(code: &'static str, message: impl Into<String>) -> Result<T, Failure> {
    Err(Failure { code, message: message.into() })
}

fn damaged(e: impl std::fmt::Display) -> Failure {
    Failure { code: DATA, message: format!("the image is damaged: {e}") }
}

fn too_large(width: usize, height: usize) -> Failure {
    Failure { code: SIZE, message: format!("an image of {width} x {height} pixels needs more memory than is allowed for one image") }
}

#[derive(Debug, Clone, Copy)]
pub enum Format {
    /// Quality 1 to 100. Transparent parts become white.
    Jpeg(u8),
    Png,
    /// Lossless.
    Webp,
}

#[derive(Debug)]
pub struct Output {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

struct Source {
    pixels: DynamicImage,
    orientation: Orientation,
    profile: Option<Vec<u8>>,
}

/// `input` upright, at most `max_side` pixels on its longer side (never enlarged), encoded as `format`. Its colour profile is
/// kept; the rest of its metadata (place, camera) is not.
pub fn resize(input: &[u8], max_side: u32, format: Format) -> Result<Output, Failure> {
    if input.len() > MAX_FILE {
        return fail(SIZE, format!("the image file has {} bytes, more than {MAX_FILE}", input.len()));
    }
    if max_side == 0 {
        return fail("EINVAL", "the side of an image is at least 1 pixel");
    }
    let kind = match image::guess_format(input) {
        Ok(kind @ (ImageFormat::Png | ImageFormat::Jpeg | ImageFormat::WebP | ImageFormat::Gif)) => kind,
        _ => return fail(TYPE, "not a PNG, JPEG, WebP or GIF image; convert it to one of these"),
    };
    let source = if kind == ImageFormat::Jpeg { jpeg(input, max_side)? } else { other(input, kind)? };
    let mut pixels = shrink(source.pixels, max_side);
    pixels.apply_orientation(source.orientation);
    encode(pixels, format, source.profile.filter(|p| p.len() <= MAX_PROFILE))
}

fn jpeg(input: &[u8], max_side: u32) -> Result<Source, Failure> {
    let limits = DecodeLimits { max_scans: 256, ..DecodeLimits::default() };
    let mut decoder = Decoder::new_with_limits(input, limits).map_err(damaged)?;
    let frame = decoder.header();
    let (width, height) = (frame.width(), frame.height());
    if width == 0 || height == 0 {
        return Err(damaged("it has no pixels"));
    }
    // The smallest size the decoder offers that is still at least the wanted one.
    let wanted = (max_side as usize).min(width.max(height));
    let scale = if frame.is_lossless || frame.precision != 8 { None } else {
        ScalingFactor::SUPPORTED.into_iter().filter(|s| s.block_size() <= 8 && s.scale_dim(width.max(height)) >= wanted).min_by_key(|s| s.block_size())
    }.unwrap_or_default();
    let output = (scale.scale_dim(width) * scale.scale_dim(height)) as u64;
    // Planes and packed output, and for a progressive image two bytes per coefficient of the whole picture.
    let sampling = |c: &libjpeg_turbo_rs::common::types::ComponentInfo| u64::from(c.horizontal_sampling) * u64::from(c.vertical_sampling);
    let full = frame.components.iter().map(sampling).max().unwrap_or(1).max(1);
    let coefficients = if frame.is_progressive || decoder.has_multiple_scans() {
        (width * height) as u64 * 2 * frame.components.iter().map(sampling).sum::<u64>() / full
    } else { 0 };
    if output * (3 + 2 * frame.components.len() as u64) + coefficients > MAX_MEMORY {
        return Err(too_large(width, height));
    }
    let colour = frame.components.len() == 3;
    let orientation = decoder.exif_orientation().and_then(Orientation::from_exif).unwrap_or(Orientation::NoTransforms);
    let profile = if colour { decoder.icc_profile().ok().flatten() } else { None };
    decoder.set_scale(scale);
    decoder.set_output_format(PixelFormat::Rgb);
    let image = decoder.decode_image().map_err(damaged)?;
    let pixels = RgbImage::from_raw(image.width as u32, image.height as u32, image.data).ok_or_else(|| damaged("it ends early"))?;
    Ok(Source { pixels: pixels.into(), orientation, profile })
}

fn other(input: &[u8], kind: ImageFormat) -> Result<Source, Failure> {
    let mut limits = Limits::default();
    limits.max_alloc = Some(MAX_MEMORY);
    let mut reader = ImageReader::with_format(Cursor::new(input), kind);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|e| match e {
        image::ImageError::Limits(_) => Failure { code: SIZE, message: "the image needs more memory than is allowed for one image".into() },
        e => damaged(e),
    })?;
    let (width, height) = decoder.dimensions();
    if width == 0 || height == 0 {
        return Err(damaged("it has no pixels"));
    }
    // gray becomes three or four bytes a pixel on the way to the output
    let converted = u64::from(width) * u64::from(height) * if decoder.color_type().has_alpha() { 4 } else { 3 };
    if decoder.total_bytes().max(converted) > MAX_MEMORY {
        return Err(too_large(width as usize, height as usize));
    }
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let colour = matches!(decoder.color_type(), ColorType::Rgb8 | ColorType::Rgba8 | ColorType::Rgb16 | ColorType::Rgba16);
    let profile = if colour { decoder.icc_profile().ok().flatten() } else { None };
    Ok(Source { pixels: DynamicImage::from_decoder(decoder).map_err(damaged)?, orientation, profile })
}

/// Eight bits per channel, with alpha only where the source has it.
fn shrink(pixels: DynamicImage, max_side: u32) -> DynamicImage {
    let (width, height) = (pixels.width(), pixels.height());
    let long = width.max(height);
    let target = |n: u32| ((u64::from(n) * u64::from(max_side) + u64::from(long) / 2) / u64::from(long)).max(1) as u32;
    let (w, h) = if long <= max_side { (width, height) } else { (target(width), target(height)) };
    // Averaging whole blocks down to twice the size first keeps the filter's memory small.
    let coarse = w.saturating_mul(2) < width && h.saturating_mul(2) < height;
    macro_rules! scaled {
        ($pixels:expr) => {{
            let mut p = $pixels;
            if coarse { p = imageops::thumbnail(&p, w * 2, h * 2); }
            if p.dimensions() != (w, h) { p = imageops::resize(&p, w, h, FilterType::Triangle); }
            p
        }};
    }
    if !pixels.color().has_alpha() {
        return scaled!(pixels.into_rgb8()).into();
    }
    let mut rgba = pixels.into_rgba8();
    if (w, h) == (width, height) {
        return rgba.into();
    }
    // Weigh colours by their alpha, or invisible pixels would tint the edges.
    for p in rgba.pixels_mut() {
        let a = u32::from(p[3]);
        for c in &mut p.0[..3] { *c = ((u32::from(*c) * a + 127) / 255) as u8; }
    }
    let mut rgba: RgbaImage = scaled!(rgba);
    for p in rgba.pixels_mut() {
        let a = u32::from(p[3]);
        for c in &mut p.0[..3] { *c = (u32::from(*c) * 255 + a / 2).checked_div(a).unwrap_or(0).min(255) as u8; }
    }
    rgba.into()
}

fn encode(pixels: DynamicImage, format: Format, profile: Option<Vec<u8>>) -> Result<Output, Failure> {
    let (width, height) = (pixels.width(), pixels.height());
    let failed = |e: &dyn std::fmt::Display| Failure { code: SIZE, message: format!("an image of {width} x {height} pixels cannot be written: {e}") };
    let mut data = Vec::new();
    match format {
        Format::Jpeg(quality) => {
            let rgb = match pixels {
                DynamicImage::ImageRgba8(rgba) => RgbImage::from_fn(width, height, |x, y| {
                    let [r, g, b, a] = rgba.get_pixel(x, y).0.map(u32::from);
                    image::Rgb([r, g, b].map(|c| ((c * a + 255 * (255 - a) + 127) / 255) as u8))
                }),
                other => other.into_rgb8(),
            };
            let mut encoder = Encoder::new(&rgb, width as usize, height as usize, PixelFormat::Rgb).quality(quality).subsampling(Subsampling::S420);
            if let Some(profile) = &profile { encoder = encoder.icc_profile(profile); }
            data = encoder.encode().map_err(|e| failed(&e))?;
        }
        Format::Png | Format::Webp => {
            let colour = if pixels.color().has_alpha() { ExtendedColorType::Rgba8 } else { ExtendedColorType::Rgb8 };
            fn write(mut encoder: impl ImageEncoder, pixels: &DynamicImage, colour: ExtendedColorType, profile: Option<Vec<u8>>) -> image::ImageResult<()> {
                if let Some(profile) = profile {
                    let _ = encoder.set_icc_profile(profile); // the picture is still right without it
                }
                encoder.write_image(pixels.as_bytes(), pixels.width(), pixels.height(), colour)
            }
            if matches!(format, Format::Png) {
                write(image::codecs::png::PngEncoder::new(&mut data), &pixels, colour, profile)
            } else {
                write(image::codecs::webp::WebPEncoder::new_lossless(&mut data), &pixels, colour, profile)
            }
            .map_err(|e| failed(&e))?;
        }
    }
    Ok(Output { width, height, data })
}

#[cfg(test)]
mod tests;
