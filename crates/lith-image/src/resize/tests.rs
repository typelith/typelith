use super::*;
use image::{GenericImageView, Rgba};

const RED: [u8; 3] = [220, 30, 30];
const BLUE: [u8; 3] = [30, 30, 220];

/// Red with a blue top-left quarter.
fn picture(width: u32, height: u32) -> RgbImage {
    RgbImage::from_fn(width, height, |x, y| image::Rgb(if x < width / 2 && y < height / 2 { BLUE } else { RED }))
}

fn photo(width: u32, height: u32, progressive: bool) -> Vec<u8> {
    Encoder::new(&picture(width, height), width as usize, height as usize, PixelFormat::Rgb).progressive(progressive).encode().unwrap()
}

/// A JPEG segment right after the start marker.
fn with_segment(jpeg: &[u8], marker: u8, body: &[u8]) -> Vec<u8> {
    let mut out = vec![0xff, 0xd8, 0xff, marker];
    out.extend_from_slice(&(body.len() as u16 + 2).to_be_bytes());
    out.extend_from_slice(body);
    out.extend_from_slice(&jpeg[2..]);
    out
}

fn exif(orientation: u8) -> Vec<u8> {
    let mut body = b"Exif\0\0II*\0\x08\0\0\0\x01\0\x12\x01\x03\0\x01\0\0\0".to_vec();
    body.extend_from_slice(&[orientation, 0, 0, 0, 0, 0, 0, 0]);
    body
}

fn png(pixels: impl Into<DynamicImage>) -> Vec<u8> {
    encode(pixels.into(), Format::Png, None).unwrap().data
}

fn open(out: &Output, kind: ImageFormat) -> DynamicImage {
    assert_eq!(image::guess_format(&out.data).unwrap(), kind);
    let pixels = match kind {
        ImageFormat::Jpeg => jpeg(&out.data, u32::MAX).unwrap().pixels,
        _ => image::load_from_memory_with_format(&out.data, kind).unwrap(),
    };
    assert_eq!(pixels.dimensions(), (out.width, out.height));
    pixels
}

fn near(pixels: &DynamicImage, x: u32, y: u32, want: [u8; 3]) {
    let got = pixels.get_pixel(x, y).0;
    assert!(got[..3].iter().zip(want).all(|(a, b)| a.abs_diff(b) < 12), "({x}, {y}) is {got:?}, not {want:?}");
}

#[test]
fn a_photo_beyond_16_megapixels_shrinks() {
    for progressive in [false, true] {
        let out = resize(&photo(6000, 4000, progressive), 512, Format::Jpeg(85)).unwrap();
        assert_eq!((out.width, out.height), (512, 341));
        let p = open(&out, ImageFormat::Jpeg);
        near(&p, 20, 20, BLUE);
        near(&p, 490, 20, RED);
        near(&p, 20, 320, RED);
    }
}

#[test]
fn every_exif_orientation_ends_upright() {
    // where the blue quarter is once the picture is upright: (right, bottom)
    let corners = [(1, false, false), (2, true, false), (3, true, true), (4, false, true), (5, false, false), (6, true, false), (7, true, true), (8, false, true)];
    for (orientation, right, bottom) in corners {
        let out = resize(&with_segment(&photo(800, 400, false), 0xe1, &exif(orientation)), 200, Format::Png).unwrap();
        let turned = orientation >= 5;
        assert_eq!((out.width, out.height), if turned { (100, 200) } else { (200, 100) }, "orientation {orientation}");
        let p = open(&out, ImageFormat::Png);
        for (r, b) in [(false, false), (false, true), (true, false), (true, true)] {
            let at = |far: bool, side: u32| if far { side - 10 } else { 10 };
            near(&p, at(r, out.width), at(b, out.height), if (r, b) == (right, bottom) { BLUE } else { RED });
        }
    }
}

#[test]
fn formats_convert_and_small_images_keep_their_size() {
    for (format, kind) in [(Format::Jpeg(90), ImageFormat::Jpeg), (Format::Png, ImageFormat::Png), (Format::Webp, ImageFormat::WebP)] {
        let from_png = resize(&png(picture(300, 200)), 1000, format).unwrap();
        assert_eq!((from_png.width, from_png.height), (300, 200));
        let p = open(&from_png, kind);
        near(&p, 10, 10, BLUE);
        near(&p, 290, 190, RED);
        let from_webp = resize(&resize(&png(picture(300, 200)), 300, Format::Webp).unwrap().data, 30, format).unwrap();
        assert_eq!((from_webp.width, from_webp.height), (30, 20));
        near(&open(&from_webp, kind), 2, 2, BLUE);
    }
    // a line does not vanish
    let line = resize(&png(picture(2000, 1)), 10, Format::Png).unwrap();
    assert_eq!((line.width, line.height), (10, 1));
}

#[test]
fn transparency_does_not_tint_edges_and_is_white_in_jpeg() {
    let half = RgbaImage::from_fn(400, 400, |x, _| Rgba(if x < 201 { [255, 0, 0, 255] } else { [0, 255, 0, 0] }));
    let out = open(&resize(&png(half.clone()), 50, Format::Png).unwrap(), ImageFormat::Png).into_rgba8();
    assert_eq!((out.get_pixel(5, 5).0, out.get_pixel(45, 5).0[3]), ([255, 0, 0, 255], 0));
    assert!(out.pixels().any(|p| p[3] > 0 && p[3] < 255), "the edge is soft");
    assert!(out.pixels().all(|p| p[1] == 0), "invisible green shows");
    let flat = open(&resize(&png(half), 50, Format::Jpeg(95)).unwrap(), ImageFormat::Jpeg);
    near(&flat, 5, 5, [255, 0, 0]);
    near(&flat, 45, 5, [255, 255, 255]);
}

#[test]
fn the_profile_stays_and_other_metadata_goes() {
    let mut profile = b"ICC_PROFILE\0\x01\x01".to_vec();
    profile.extend_from_slice(&[7; 200]);
    let tagged = with_segment(&with_segment(&photo(400, 400, false), 0xe2, &profile), 0xe1, &exif(1));
    for format in [Format::Jpeg(80), Format::Png, Format::Webp] {
        let out = resize(&tagged, 100, format).unwrap().data;
        assert!(!out.windows(4).any(|w| w == b"Exif"), "{format:?}");
        let kept = match format {
            Format::Jpeg(_) => jpeg(&out, 100).unwrap().profile,
            Format::Png => other(&out, ImageFormat::Png).unwrap().profile,
            Format::Webp => other(&out, ImageFormat::WebP).unwrap().profile,
        };
        assert_eq!(kept.as_deref(), Some(&[7; 200][..]), "{format:?}");
    }
}

#[test]
fn hostile_sizes_and_broken_files_are_refused() {
    let code = |input: &[u8]| resize(input, 100, Format::Png).err().map(|e| e.code);
    // a tiny file that claims 65500 x 65500 pixels
    let mut bomb = photo(16, 16, true);
    let frame = bomb.windows(2).position(|w| w == [0xff, 0xc2]).unwrap();
    bomb[frame + 5..frame + 9].copy_from_slice(&[0xff, 0xdc, 0xff, 0xdc]);
    assert_eq!(code(&bomb), Some(SIZE));
    let mut bomb = png(picture(16, 16));
    bomb[16..24].copy_from_slice(&[0, 0, 0xea, 0x60, 0, 0, 0xea, 0x60]);
    assert!(matches!(code(&bomb), Some(SIZE | DATA)), "{:?}", code(&bomb));
    // 100 MB of gray as decoded, 300 MB once it has colour
    assert_eq!(code(&{
        let mut data = Vec::new();
        image::codecs::png::PngEncoder::new(&mut data).write_image(&vec![0; 100_000_000], 10_000, 10_000, ExtendedColorType::L8).unwrap();
        data
    }), Some(SIZE));

    let whole = png(picture(64, 64));
    assert_eq!(code(&whole[..whole.len() / 2]), Some(DATA));
    assert_eq!(code(&photo(64, 64, false)[..100]), Some(DATA));
    for unknown in [&b""[..], b"hello", b"\0\0\0\x18ftypheic\0\0\0\0", b"BM\0\0\0\0"] {
        assert_eq!(code(unknown), Some(TYPE));
    }
    assert_eq!(resize(&whole, 0, Format::Png).unwrap_err().code, "EINVAL");
}

/// Whatever the bytes, the answer is an image or an error, never a crash.
#[test]
fn damaged_bytes_never_crash() {
    let gif = {
        let mut data = Vec::new();
        image::codecs::gif::GifEncoder::new(&mut data).encode(&RgbaImage::from_pixel(40, 30, Rgba([9, 9, 9, 255])), 40, 30, ExtendedColorType::Rgba8).unwrap();
        data
    };
    let webp = resize(&png(picture(40, 30)), 40, Format::Webp).unwrap().data;
    let mut seed = 1u32;
    let mut next = move || { seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5; seed as usize };
    for file in [photo(40, 30, false), photo(40, 30, true), png(picture(40, 30)), gif, webp] {
        assert_eq!(resize(&file, 20, Format::Png).map(|o| (o.width, o.height)).unwrap(), (20, 15));
        for _ in 0..200 {
            let mut hurt = file.clone();
            for _ in 0..1 + next() % 4 {
                let at = next() % hurt.len();
                hurt[at] = next() as u8;
            }
            hurt.truncate(hurt.len() - next() % 8);
            let _ = resize(&hurt, 20, Format::Png);
        }
    }
}
