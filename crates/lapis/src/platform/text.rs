pub use lapis_host::apple_text::*;

#[cfg(test)]
mod tests {
    use super::*;

    // With LITH_SHOTS=<dir>, save the bitmap as PGM for a look.
    fn dump_pgm(name: &str, b: &Bitmap) {
        if let Ok(dir) = std::env::var("LITH_SHOTS") {
            let mut v = format!("P5\n{} {}\n255\n", b.w, b.h).into_bytes();
            v.extend_from_slice(&b.px);
            std::fs::write(format!("{dir}/{name}.pgm"), v).unwrap();
        }
    }

    #[test]
    fn system_font_measures_latin() {
        let f = font("", 400, false, 0);
        assert!(f > 0);
        assert_eq!(font("", 400, false, 0), f, "same request, same font id");
        let s = shape(f, 13.0, "Save");
        assert_eq!(s.adv.len(), 4);
        let sum: f32 = s.adv.iter().sum();
        eprintln!("Save 13px width {} adv {:?}", s.width, s.adv);
        assert!(s.width > 20.0 && s.width < 40.0, "width of Save at 13px: {}", s.width);
        assert!((sum as f64 - s.width).abs() < 0.01, "per-unit advances add up: {sum} vs {}", s.width);
        assert!(s.glyph.iter().all(|&g| g != u32::MAX) && s.face.iter().all(|&g| g != u32::MAX));
        let b = shape(font("", 700, false, 0), 13.0, "Save");
        assert!(b.width > s.width, "bold is wider: {} vs {}", b.width, s.width);
        let m = metrics(f, 16.0).expect("metrics");
        assert!(m[0] > 10.0 && m[1] > 2.0, "ascent / descent at 16px: {m:?}");
    }

    #[test]
    fn fallback_clusters_and_surrogates() {
        let f = font("", 400, false, 0);
        // Chinese lands in a fallback font: one code unit per character, about 1 em wide.
        let cjk = shape(f, 16.0, "汉字");
        eprintln!("cjk 16px adv {:?} face {:?}", cjk.adv, cjk.face);
        assert!(cjk.adv.iter().all(|&a| a > 12.0 && a < 20.0), "{:?}", cjk.adv);
        assert!(cjk.face[0] != u32::MAX && cjk.face[0] == cjk.face[1]);
        let latin = shape(f, 16.0, "a");
        assert!(latin.face[0] != cjk.face[0], "CJK uses a fallback face");
        // e + combining acute: one cluster, the second code unit has width 0 (or merges into the first).
        let comb = shape(f, 16.0, "e\u{301}");
        assert!(comb.adv[0] > 0.0);
        // Emoji is a surrogate pair: the second code unit has width 0 and no glyph.
        let emoji = shape(f, 16.0, "😀");
        assert_eq!(emoji.adv.len(), 2);
        assert!(emoji.adv[0] > 0.0 && emoji.adv[1] == 0.0 && emoji.glyph[1] == u32::MAX, "{:?} {:?}", emoji.adv, emoji.glyph);
    }

    #[test]
    fn the_fixed_pitch_font_has_bold_and_italic_faces_of_one_width() {
        let look = |weight: u32, italic: bool| {
            let s = shape(font("ui-monospace", weight, italic, 0), 32.0, "a");
            (s.adv[0], raster(s.face[0], s.glyph[0], 32.0, 1.0, 0, 0).unwrap().px)
        };
        let looks = [look(400, false), look(700, false), look(400, true), look(700, true)];
        for (i, a) in looks.iter().enumerate() {
            assert!((a.0 - looks[0].0).abs() < 0.01, "face {i} is {} wide, not {}", a.0, looks[0].0);
            assert!(looks[..i].iter().all(|b| b.1 != a.1), "face {i} looks like one before it");
        }
    }

    #[test]
    fn raster_glyph() {
        let f = font("", 400, false, 0);
        let s = shape(f, 32.0, "A ");
        let a = raster(s.face[0], s.glyph[0], 32.0, 1.0, 0, 0).expect("raster");
        assert!(a.w > 15 && a.h > 20, "A at 32px: {}×{}", a.w, a.h);
        assert!(a.top > 20 && a.left <= 2, "A box: left {} top {}", a.left, a.top);
        eprintln!("A 32px: {}x{} left {} top {}", a.w, a.h, a.left, a.top);
        dump_pgm("A", &a);
        let ink: u64 = a.px.iter().map(|&p| p as u64).sum();
        assert!(ink > 255 * 50, "A has ink: {ink}");
        assert!(a.px.iter().any(|&p| p > 0 && p < 255), "antialiased edges");
        let again = raster(s.face[0], s.glyph[0], 32.0, 1.0, 0, 0).unwrap();
        assert_eq!(a.px, again.px, "deterministic");
        // Space: empty bitmap.
        let sp = raster(s.face[1], s.glyph[1], 32.0, 1.0, 0, 0).unwrap();
        assert_eq!((sp.w, sp.h, sp.px.len()), (0, 0, 0));
        // Chinese glyphs draw too.
        let c = shape(f, 24.0, "字");
        let cb = raster(c.face[0], c.glyph[0], 24.0, 1.0, 0, 0).unwrap();
        eprintln!("zi 24px: {}x{} left {} top {}", cb.w, cb.h, cb.left, cb.top);
        dump_pgm("zi", &cb);
        assert!(cb.w > 15 && cb.h > 15);
        assert!(raster(u32::MAX - 1, 0, 16.0, 1.0, 0, 0).is_none());
    }

    #[test]
    fn retina_subpixel_and_color_emoji() {
        let f = font("", 400, false, 0);
        let s = shape(f, 13.0, "e");
        let one = raster(s.face[0], s.glyph[0], 13.0, 1.0, 0, 0).unwrap();
        let two = raster(s.face[0], s.glyph[0], 13.0, 2.0, 0, 0).unwrap();
        assert!(two.w >= 2 * one.w - 3 && two.h >= 2 * one.h - 3, "2× is twice as big: {}×{} vs {}×{}", two.w, two.h, one.w, one.h);
        let ink = |b: &Bitmap| b.px.iter().map(|&p| p as u64).sum::<u64>();
        let shifted = raster(s.face[0], s.glyph[0], 13.0, 2.0, 2, 0).unwrap();
        assert!(shifted.px != two.px, "a half-pixel shift changes the bitmap");
        assert!((ink(&shifted) as f64 - ink(&two) as f64).abs() < ink(&two) as f64 * 0.05, "shift keeps the ink");
        let light = raster(s.face[0], s.glyph[0], 13.0, 2.0, 0, 4).unwrap();
        assert!(ink(&light) >= ink(&two), "stem darkening for light text: {} vs {}", ink(&light), ink(&two));
        // Foreground color → stroke emboldening step (crate::systext::stem_level, shared by both text backends).
        assert_eq!(crate::systext::stem_level(0x000000ff), 0);
        assert_eq!(crate::systext::stem_level(0xffffffff), 4);
        let e = shape(f, 16.0, "😀");
        assert!(face_is_color(e.face[0]), "emoji face is a color font");
        assert!(!face_is_color(s.face[0]));
        let c = raster_color(e.face[0], e.glyph[0], 16.0, 2.0).expect("color raster");
        assert_eq!(c.px.len(), (c.w * c.h * 4) as usize);
        let colored = c.px.chunks_exact(4).filter(|p| p[3] > 0 && (p[0] != p[1] || p[1] != p[2])).count();
        assert!(colored > 100, "emoji has colored pixels: {colored}");
    }
}
