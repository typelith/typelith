use lapis::image::{self, Decoded, ImageTable};
const ROOT: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/images/"
);
#[test]
fn legacy_pixel_goldens() {
    // Captured from the unchanged UiImage native implementation (f7255cb2).
    for (name, w, h, hash) in [
        ("alpha.png", 32, 32, 3921458965),
        ("palette.png", 16, 16, 3874090437),
        ("gray16.png", 20, 12, 3799871397),
        ("interlaced.png", 23, 17, 1321565291),
        ("photo.png", 64, 48, 1228869666),
        ("photo.jpg", 64, 48, 1548235574),
        ("gray.jpg", 24, 20, 3385308421),
    ] {
        let d = image::decode(&std::fs::read(format!("{ROOT}{name}")).unwrap()).unwrap();
        assert_eq!(
            (d.width, d.height, image::checksum(&d.pixels)),
            (w, h, hash),
            "{name}"
        );
    }
}
fn one() -> Decoded {
    Decoded {
        width: 1,
        height: 1,
        pixels: vec![0x80402010],
    }
}
#[test]
fn upload_release_and_reuse() {
    let mut ui = ImageTable::default();
    let mut comp = lapis::images::Images::default();
    let id = ui.add(one()).unwrap();
    assert_eq!(id, 0x10001);
    ui.add_ref(id);
    ui.add_ref(id);
    assert!(ui.needs_upload(id));
    let packet = ui.take_upload(id).unwrap();
    assert!(!ui.needs_upload(id));
    assert!(ui.take_upload(id).is_none());
    assert_eq!(ui.pixel(id, 0), None);
    comp.upload_owned(packet);
    assert_eq!(comp.level(id, 0).unwrap(), &[0x80402010]);
    comp.add_ref(id);
    ui.release(id);
    assert!(ui.valid(id));
    assert!(ui.take_releases().is_empty());
    ui.release(id);
    ui.release(id);
    assert_eq!(ui.take_releases(), vec![id]);
    assert!(ui.take_releases().is_empty());
    let next = ui.add(one()).unwrap();
    assert_eq!(next, 0x20001);
    assert!(!ui.valid(id));
    ui.release(id);
    assert!(ui.valid(next));
    comp.unref(id);
    assert!(comp.find(id).is_some());
    comp.unref(id);
    assert!(comp.find(id).is_none());
    ui.release(next);
    assert!(ui.take_releases().is_empty());
    assert!(!ui.valid(next));
}
#[test]
fn canceled_upload_and_reset() {
    let mut ui = ImageTable::default();
    let id = ui.add(one()).unwrap();
    drop(ui.take_upload(id));
    ui.release(id);
    assert_eq!(ui.take_releases(), vec![id]);
    let id = ui.add(one()).unwrap();
    ui.reset();
    assert!(!ui.valid(id));
    assert!(ui.take_releases().is_empty());
    let next = ui.add(one()).unwrap();
    assert_ne!(id, next);
    assert_eq!(ui.pixel(next, 1), None);
    drop(ui.take_upload(next));
    ui.reset();
}
#[test]
fn decoder_errors_and_file_boundary() {
    for (name, code) in [("progressive.jpg", 23), ("garbage.png", 1)] {
        assert_eq!(
            image::decode(&std::fs::read(format!("{ROOT}{name}")).unwrap())
                .unwrap_err()
                .0,
            code
        );
    }
    assert_eq!(image::decode(b"garbage").unwrap_err().0, 1);
    assert_eq!(image::decode_data("data:,abc").unwrap_err().0, 5);
    for code in 1..=3 {
        assert_eq!(
            image::decode_file("x", |_| Err(code)).unwrap_err().0,
            100 + code
        );
    }
}
#[test]
fn all_truncations_are_bounded() {
    for name in [
        "alpha.png",
        "palette.png",
        "gray16.png",
        "interlaced.png",
        "photo.jpg",
        "gray.jpg",
    ] {
        let data = std::fs::read(format!("{ROOT}{name}")).unwrap();
        for n in 0..data.len() {
            let _ = image::decode(&data[..n]);
        }
    }
}
#[test]
fn icons_registration_and_shared_lifetime() {
    let mut icons = lapis::icons::Icons::default();
    let upload = icons.register("t").unwrap();
    assert_eq!(upload.offsets, vec![0, 0]);
    assert!(icons.register("t").is_err());
    assert_eq!(icons.art(0, 24.0), "");
    assert_eq!(icons.checksum(-1, 24.0), 0);
    assert_eq!(icons.checksum(0, f64::NAN), 0);
    assert_eq!(icons.checksum(0, 513.0), 0);
    drop(icons);
    assert_eq!(std::sync::Arc::strong_count(&upload), 1);
}
#[test]
fn font_and_anchor_reuse() {
    use lapis::{fontdata as f, text_resources as t};
    // Non-ASCII gives placeholder glyphs (wide / narrow box, zero width), not `?`; control characters stay `?`
    assert_eq!(t::glyph_of(0x1f600), t::GLYPH_WIDE);
    assert_eq!(t::glyph_of(0xe9), t::GLYPH_NARROW);
    assert_eq!(t::glyph_of(9), t::glyph_of(63));
    for cp in 32..127 {
        assert_eq!(
            t::advance(t::glyph_of(cp), 24.0),
            f::ADVANCES[(cp - 32) as usize] as f64 * 24.0 / f::UNITS_PER_EM as f64
        );
    }
    assert_eq!(
        t::ascent(24.0),
        f::ASCENT as f64 * 24.0 / f::UNITS_PER_EM as f64
    );
    assert_eq!(
        t::descent(24.0),
        -(f::DESCENT as f64) * 24.0 / f::UNITS_PER_EM as f64
    );
    assert_eq!(t::bold_offset(0.0), 1.0);
    assert_eq!(t::bold_offset(48.0), 2.0);
    assert_eq!(
        lapis::anchor::compute([90.0, 90.0, 10.0, 10.0], [20.0, 20.0], [100.0, 100.0], 48, 2.0, 4.0),
        lapis::anchor::Placed { origin: [76.0, 68.0], side: 1 }
    );
}

#[test]
fn additional_native_goldens() {
    for (name, hash) in [
        ("palette1", 1695988923),
        ("gray-alpha16", 783957320),
        ("gray1", 3025216001),
        ("gray8", 3025216001),
        ("gray-alpha8", 783957320),
        ("rgba16", 150406400),
        ("gray4", 3025216001),
        ("stored", 150406400),
        ("rgb16", 2906009824),
        ("gray2", 3025216001),
        ("fixed", 150406400),
    ] {
        let bytes = std::fs::read(format!(
            "{}/tests/fixtures/{name}.png",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap();
        let decoded = image::decode(&bytes).unwrap();
        assert_eq!(
            (
                decoded.width,
                decoded.height,
                image::checksum(&decoded.pixels)
            ),
            (2, 1, hash),
            "{name}"
        );
        let encoded = base64(&bytes);
        for data in [
            format!("data:image/png;base64,{encoded}"),
            format!(
                "data:ignored/x64,{}=ignored",
                encoded.replace('+', "-").replace('/', "_")
            ),
            format!(
                "data:;base64,\n{}",
                encoded.chars().map(|c| format!("{c} ")).collect::<String>()
            ),
        ] {
            assert_eq!(
                image::checksum(&image::decode_data(&data).unwrap().pixels),
                hash
            );
        }
    }
}
fn base64(bytes: &[u8]) -> String {
    let abc = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for part in bytes.chunks(3) {
        let v = ((part[0] as u32) << 16)
            | ((part.get(1).copied().unwrap_or(0) as u32) << 8)
            | part.get(2).copied().unwrap_or(0) as u32;
        for i in 0..4 {
            out.push(if i > part.len() {
                '='
            } else {
                abc[((v >> (18 - 6 * i)) & 63) as usize] as char
            });
        }
    }
    out
}
#[test]
fn size_limits_and_png_errors() {
    let source = include_bytes!("fixtures/stored.png");
    for (w, h) in [(16385u32, 1u32), (1, 16385), (16384, 4097)] {
        let mut b = source.to_vec();
        b[16..20].copy_from_slice(&w.to_be_bytes());
        b[20..24].copy_from_slice(&h.to_be_bytes());
        assert_eq!(image::decode(&b).unwrap_err().0, 11);
    }
    let mut b = source.to_vec();
    b[24] = 3;
    assert_eq!(image::decode(&b).unwrap_err().0, 11);
    let mut b = source.to_vec();
    b[25] = 3;
    assert_eq!(image::decode(&b).unwrap_err().0, 12);
    let mut b = source.to_vec();
    b[28] = 2;
    assert_eq!(image::decode(&b).unwrap_err().0, 10);
    // First zlib header byte.
    let mut b = source.to_vec();
    b[41] = 0;
    assert_eq!(image::decode(&b).unwrap_err().0, 13);
    // Stored block payload starts after zlib header + five-byte block header.
    let mut b = source.to_vec();
    b[48] = 5;
    assert_eq!(image::decode(&b).unwrap_err().0, 14);
    assert!(ImageTable::default()
        .add(Decoded {
            width: 2,
            height: 1,
            pixels: vec![0]
        })
        .is_err());
}
#[test]
fn extended_jpeg_and_unsupported_frames() {
    let bytes = std::fs::read(format!("{ROOT}photo.jpg")).unwrap();
    let p = bytes.windows(2).position(|v| v == [255, 192]).unwrap();
    let mut b = bytes.clone();
    b[p + 1] = 193;
    assert_eq!(
        image::checksum(&image::decode(&b).unwrap().pixels),
        1548235574
    );
    let mut b = bytes.clone();
    b[p + 4] = 12;
    assert_eq!(image::decode(&b).unwrap_err().0, 21);
    let mut b = bytes.clone();
    b[p + 9] = 4;
    assert_eq!(image::decode(&b).unwrap_err().0, 22);
    for marker in [194, 195, 197, 201, 202, 203, 205, 206, 207] {
        let mut b = bytes.clone();
        b[p + 1] = marker;
        assert_eq!(image::decode(&b).unwrap_err().0, 23);
    }
}
#[test]
fn compositor_does_not_release_reused_slot() {
    let mut ui = ImageTable::default();
    let mut comp = lapis::images::Images::default();
    let old = ui.add(one()).unwrap();
    comp.upload_owned(ui.take_upload(old).unwrap());
    ui.release(old);
    let new = ui.add(one()).unwrap();
    comp.upload_owned(ui.take_upload(new).unwrap());
    comp.unref(old);
    assert!(comp.find(new).is_some());
    assert!(comp.find(old).is_none());
    comp.clear();
    assert!(comp.find(new).is_none());
}

#[test]
fn icon_native_goldens() {
    let mut icons = lapis::icons::Icons::default();
    // Lucide x; same bytes registered by the JSX oracle's iconOf("x").
    icons.register("pR0F0qF0R0pF0F0qR0R0t").unwrap();
    for (size, hash) in [
        (12.0, 4169440277),
        (24.0, 2770884205),
        (24.125, 2770884205),
        (24.375, 3664041952),
        (32.0, 708301305),
        (512.0, 2820002557),
    ] {
        assert_eq!(icons.checksum(0, size), hash);
    }
    assert_eq!(icons.art(0,12.0),"          \n --    -- \n -@-  -@- \n  -@--@-  \n   -@@-   \n   -@@-   \n  -@--@-  \n -@-  -@- \n --    -- \n          \n");
}

#[test]
fn non_interleaved_jpeg_native_golden() {
    let d = image::decode(include_bytes!("fixtures/separate-scans.jpg")).unwrap();
    assert_eq!(
        (d.width, d.height, image::checksum(&d.pixels)),
        (9, 9, 958599512)
    );
}

#[test]
fn utf16_surrogates_are_not_lossy() {
    let fixture = include_bytes!("fixtures/stored.png");
    let mut units = "data:;base64,".encode_utf16().collect::<Vec<_>>();
    units.push(0xd800);
    units.extend(base64(fixture).encode_utf16());
    assert_eq!(
        image::checksum(&image::decode_data_units(&units).unwrap().pixels),
        150406400
    );
    let path = [b'a' as u16, 0x7ff, 0xd83d, 0xde00, 0xd800, 0];
    let d = image::decode_file_units(&path, |bytes| {
        assert_eq!(
            bytes,
            &[0x61, 0xdf, 0xbf, 0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80, 0xed, 0xa0, 0x80, 0]
        );
        Ok(fixture.to_vec())
    })
    .unwrap();
    assert_eq!(image::checksum(&d.pixels), 150406400);
    let mut icons = lapis::icons::Icons::default();
    let packet = icons.register_units(&[0xd800, 0x174, 116]).unwrap();
    assert_eq!(packet.data, vec![0, 0x74]);
    assert_eq!(packet.offsets, vec![0, 2]);
}
