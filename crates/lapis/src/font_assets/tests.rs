//! Unit tests: CSS-like matching, parsing of registrations, WOFF / WOFF2 decompression, and fonts registered from memory with the default text backend of this build.
use super::*;
use crate::testfont::{self, ASSET_REGULAR};
#[cfg(any(target_os = "macos", target_os = "ios"))]
use crate::testfont::{ASSET_BOLD, ASSET_ITALIC};

fn face(weight: [f32; 2], slope: Slope) -> Face {
    Face { path: format!("/f/{}-{}-{:?}.ttf", weight[0], weight[1], slope), index: 0, weight, slope, stretch: [100.0, 100.0] }
}

fn pick(faces: &[Face], weight: f32, italic: bool) -> (usize, Option<f32>, bool, bool) {
    let c = choose(faces, weight, italic, 100.0).unwrap();
    (c.face, c.wght, c.synth_italic, c.synth_bold)
}

#[test]
fn css_weight_matching() {
    // Static faces 300 / 400 / 600 / 700 (the example of CSS Fonts 4 §5.2).
    let faces = [face([300.0; 2], Slope::Normal), face([400.0; 2], Slope::Normal), face([600.0; 2], Slope::Normal), face([700.0; 2], Slope::Normal)];
    assert_eq!(pick(&faces, 400.0, false).0, 1, "exact");
    // Between 400 and 500: up to 500 first, then down.
    assert_eq!(pick(&faces, 450.0, false).0, 1, "450: nothing in (450, 500], so the closest lighter");
    let with500 = [face([400.0; 2], Slope::Normal), face([500.0; 2], Slope::Normal), face([300.0; 2], Slope::Normal)];
    assert_eq!(pick(&with500, 420.0, false).0, 1, "420: 500 before 400");
    assert_eq!(pick(&faces, 500.0, false).0, 1, "500: lighter (400) before heavier (600)");
    // < 400: down first.
    assert_eq!(pick(&faces, 350.0, false).0, 0, "350 → 300");
    assert_eq!(pick(&faces, 200.0, false).0, 0, "200: nothing lighter, the lightest heavier");
    // > 500: up first.
    assert_eq!(pick(&faces, 650.0, false).0, 3, "650 → 700");
    assert_eq!(pick(&faces, 900.0, false).0, 3, "900: nothing heavier, the heaviest");
    let no_bold = [face([300.0; 2], Slope::Normal), face([400.0; 2], Slope::Normal)];
    // Synthetic bold: ≥ 600 wanted, chosen < 600.
    assert_eq!(pick(&no_bold, 700.0, false), (1, None, false, true));
    assert_eq!(pick(&faces, 700.0, false), (3, None, false, false));
    assert_eq!(pick(&faces, 550.0, false), (2, None, false, false), "550 → 600, no synthesis below 600");
}

#[test]
fn css_style_matching_and_variable_ranges() {
    let faces = [face([400.0; 2], Slope::Normal), face([700.0; 2], Slope::Normal), face([400.0; 2], Slope::Italic)];
    assert_eq!(pick(&faces, 400.0, true), (2, None, false, false), "the italic face");
    // Slope before weight: italic 700 uses the italic 400 face with synthetic bold.
    assert_eq!(pick(&faces, 700.0, true), (2, None, false, true));
    // No italic face: synthetic italic.
    let upright = [face([400.0; 2], Slope::Normal), face([700.0; 2], Slope::Normal)];
    assert_eq!(pick(&upright, 700.0, true), (1, None, true, false));
    // oblique is between the two.
    let obl = [face([400.0; 2], Slope::Normal), face([400.0; 2], Slope::Oblique)];
    assert_eq!(pick(&obl, 400.0, true), (1, None, false, false), "italic wanted: oblique before normal");
    let only_italic = [face([400.0; 2], Slope::Italic), face([400.0; 2], Slope::Oblique)];
    assert_eq!(pick(&only_italic, 400.0, false).0, 1, "normal wanted: oblique before italic");
    // Variable font: the range contains the wanted weight, and the weight axis is set to it.
    let var = [face([100.0, 900.0], Slope::Normal), face([100.0, 900.0], Slope::Italic)];
    assert_eq!(pick(&var, 650.0, false), (0, Some(650.0), false, false));
    assert_eq!(pick(&var, 300.0, true), (1, Some(300.0), false, false));
    let narrow_var = [face([300.0, 500.0], Slope::Normal)];
    assert_eq!(pick(&narrow_var, 800.0, false), (0, Some(500.0), false, true), "clamped to the axis, bold synthesized");
    // Width before slope: with 100% wanted, pick by width first, then slope.
    let mut cond = face([400.0; 2], Slope::Italic);
    cond.stretch = [75.0, 75.0];
    let mut wide = face([400.0; 2], Slope::Normal);
    wide.stretch = [125.0, 125.0];
    assert_eq!(pick(&[wide.clone(), cond.clone()], 400.0, false).0, 1, "100% wanted: narrower first even if italic");
    assert!(choose(&[], 400.0, false, 100.0).is_none());
}

#[test]
fn parses_the_registration() {
    let text = r#"[{"id":0,"faces":[{"path":"/fonts/a.ttf","weight":[100,900],"style":"normal","stretch":[100,100]},{"path":"/fonts/a-i.woff2","index":0,"weight":400,"style":"italic"}]},{"id":5,"mono":true,"faces":[{"path":"/m.ttc","index":2}]}]"#;
    let fams = parse_families(text).unwrap();
    assert_eq!(fams.len(), 2);
    assert_eq!(fams[0].0, 0);
    assert_eq!(fams[0].1.faces[0].weight, [100.0, 900.0]);
    assert_eq!(fams[0].1.faces[1].slope, Slope::Italic);
    assert_eq!(fams[0].1.faces[1].weight, [400.0, 400.0]);
    assert_eq!((fams[1].0, fams[1].1.mono, fams[1].1.faces[0].index, fams[1].1.faces[0].weight), (5, true, 2, [400.0, 400.0]));
    assert!(parse_families(r#"[{"id":64,"faces":[]}]"#).is_err());
    assert!(parse_families(r#"[{"id":1,"faces":[{"path":"/a","style":"slanted"}]}]"#).is_err());
    assert!(parse_families("{").is_err());
}

#[test]
fn decodes_woff_and_woff2() {
    let ttf = testfont::lith_asset(ASSET_REGULAR);
    assert_eq!(decode(&ttf).unwrap(), ttf, "sfnt passes through");
    let tables = testfont::sfnt_tables(&ttf);
    for (what, wrapped) in [("WOFF", testfont::woff1_stored(&ttf)), ("WOFF2", testfont::woff2_uncompressed(&ttf))] {
        let out = decode(&wrapped).unwrap_or_else(|e| panic!("{what}: {e}"));
        let mut got = testfont::sfnt_tables(&out);
        let mut want = tables.clone();
        got.sort();
        want.sort();
        // head's checkSumAdjustment is recomputed by the decoder; other tables are byte-identical.
        for ((gt, gd), (wt, wd)) in got.iter().zip(&want) {
            assert_eq!(gt, wt, "{what}");
            if gt != b"head" {
                assert_eq!(gd, wd, "{what}: table {}", String::from_utf8_lossy(gt));
            }
        }
        assert_eq!(got.len(), want.len(), "{what}");
    }
    // WOFF2 / WOFF of the asset bundle test (copied from the root tests/lapis/assets-app/fonts, generated by tests/lapis/assets-app/gen-fonts.mjs: real brotli / zlib compression).
    for name in ["AppSans-Bold.woff2", "AppSans-Italic.woff"] {
        let bytes = std::fs::read(format!("{}/tests/fixtures/fonts/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap();
        let out = decode(&bytes).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(&out[..4], &[0, 1, 0, 0], "{name}");
        assert!(testfont::sfnt_tables(&out).iter().any(|t| &t.0 == b"glyf"), "{name}");
    }
    assert!(decode(b"wOF2garbage").unwrap_err().contains("WOFF2"));
    assert!(decode(b"wOFFgarbage").unwrap_err().contains("WOFF"));
    assert!(decode(b"PNG\x89....").is_err());
}

/// Registered from memory with the default text backend of this build (CoreText on macOS; for harfrust see tests/font_assets_harfrust.rs):
/// three faces of family 40 (Regular TTF, Bold WOFF2, Italic WOFF); the measured width says which face was chosen.
#[cfg(any(target_os = "macos", target_os = "ios"))]
#[test]
fn registers_through_the_default_text_backend() {
    let files = [
        ("/fonts/r.ttf", testfont::lith_asset(ASSET_REGULAR)),
        ("/fonts/b.woff2", testfont::woff2_uncompressed(&testfont::lith_asset(ASSET_BOLD))),
        ("/fonts/i.woff", testfont::woff1_stored(&testfont::lith_asset(ASSET_ITALIC))),
    ];
    for (path, data) in files {
        register_bytes(path, &data).unwrap();
    }
    let spec = r#"[{"id":40,"faces":[{"path":"/fonts/r.ttf","weight":400},{"path":"/fonts/b.woff2","weight":700},{"path":"/fonts/i.woff","weight":400,"style":"italic"}]},{"id":41,"faces":[{"path":"/fonts/missing.ttf"}]}]"#;
    for (id, fam) in parse_families(spec).unwrap() {
        define(id, fam);
    }
    let width = |f: u32| {
        let units: Vec<u16> = "abcd".encode_utf16().collect();
        crate::systext::shape_units(f, 16.0, &units).width
    };
    let reg = font(40, 400, false, 0).expect("regular registers");
    let bold = font(40, 700, false, 0).expect("bold registers");
    let ital = font(40, 400, true, 0).expect("italic registers");
    assert_eq!(font(40, 400, false, 0), Some(reg), "cached");
    let em = |s| testfont::asset_advance(s) * 16.0 * 4.0;
    assert!((width(reg) - em(ASSET_REGULAR)).abs() < 0.01, "regular {}", width(reg));
    assert!((width(bold) - em(ASSET_BOLD)).abs() < 0.01, "bold (from WOFF2) {}", width(bold));
    assert!((width(ital) - em(ASSET_ITALIC)).abs() < 0.01, "italic (from WOFF) {}", width(ital));
    // 800 → Bold; 300 → Regular (nothing lower, the nearest higher).
    assert!((width(font(40, 800, false, 0).unwrap()) - em(ASSET_BOLD)).abs() < 0.01);
    assert!((width(font(40, 300, false, 0).unwrap()) - em(ASSET_REGULAR)).abs() < 0.01);
    // Bold italic: the italic face (slope before weight); synthetic bold does not change widths.
    assert!((width(font(40, 700, true, 0).unwrap()) - em(ASSET_ITALIC)).abs() < 0.01);
    // Characters missing from the main face fall back to the system (not the .notdef width).
    let units: Vec<u16> = "a汉".encode_utf16().collect();
    let s = crate::systext::shape_units(reg, 16.0, &units);
    assert!(s.face[1] != s.face[0] && s.glyph[1] != u32::MAX, "CJK falls back to a system face: {:?}", s.face);
    // Missing file: system font (None), not blank.
    assert_eq!(font(41, 400, false, 0), None);
    assert_eq!(font(42, 400, false, 0), None, "no family registered");
    // Glyphs with synthetic italic and bold differ from the original face (sheared / stroked).
    let glyph_of = |f: u32| {
        let s = crate::systext::shape_units(f, 32.0, &[b'H' as u16]);
        crate::systext::raster(s.face[0], s.glyph[0], 32.0, 1.0, 0, 0).unwrap()
    };
    let ink = |b: &crate::systext::Bitmap| b.px.iter().map(|&p| p as u64).sum::<u64>();
    let plain = glyph_of(reg);
    let only_upright = r#"[{"id":43,"faces":[{"path":"/fonts/r.ttf","weight":400}]}]"#;
    for (id, fam) in parse_families(only_upright).unwrap() {
        define(id, fam);
    }
    let slanted = glyph_of(font(43, 400, true, 0).unwrap());
    let heavy = glyph_of(font(43, 700, false, 0).unwrap());
    assert!(slanted.w > plain.w, "synthetic italic is sheared: {} vs {}", slanted.w, plain.w);
    assert!(ink(&heavy) > ink(&plain) * 11 / 10, "synthetic bold has more ink: {} vs {}", ink(&heavy), ink(&plain));
}
