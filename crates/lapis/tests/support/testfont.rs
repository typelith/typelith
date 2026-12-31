//! Minimal TrueType fonts for tests (only in tests, generated on demand, no binaries checked in; shared by the text-harfrust tests and the app font tests): the polyline outlines of lith-sans / lith-mono (src/fontdata.rs,
//! crates/lapis/data/lith-mono.txt, copied from packages/lapis-compiler/data; Liberation 2.x, SIL OFL 1.1) as glyf, plus a "CJK test font": a few ideographs / kana
//! whose glyphs are full-width boxes (advance 1 em). harfrust / fontique / read-fonts read them the same way as system fonts, and results do not depend on installed fonts.
//!
//! Tables: head, hhea, maxp (1.0), OS/2 (4), hmtx, cmap (3/10 format 12), loca (long), glyf (on-curve points only), name, post (3).
#![allow(dead_code)] // each test binary uses a part

/// One glyph: code point (None = not in cmap), advance, contours (font units, y up, each closed).
pub struct Glyph {
    pub code: Option<u32>,
    pub advance: u16,
    pub contours: Vec<Vec<(i16, i16)>>,
}

fn be16(o: &mut Vec<u8>, v: u16) {
    o.extend_from_slice(&v.to_be_bytes());
}
fn be32(o: &mut Vec<u8>, v: u32) {
    o.extend_from_slice(&v.to_be_bytes());
}

fn bbox(g: &Glyph) -> [i16; 4] {
    let mut b = [i16::MAX, i16::MAX, i16::MIN, i16::MIN];
    for p in g.contours.iter().flatten() {
        b = [b[0].min(p.0), b[1].min(p.1), b[2].max(p.0), b[3].max(p.1)];
    }
    if b[0] > b[2] {
        [0; 4]
    } else {
        b
    }
}

/// Style of a face (style name in the name table, OS/2 weight and italic bits, head macStyle).
#[derive(Clone, Copy)]
pub struct Style<'a> {
    pub subfamily: &'a str,
    pub weight: u16,
    pub italic: bool,
}

impl Style<'_> {
    pub const REGULAR: Style<'static> = Style { subfamily: "Regular", weight: 400, italic: false };
}

/// Assemble a TrueType: upem, ascent / descent (same in hhea and OS/2 typo), glyphs (number 0 should be .notdef).
pub fn build(family: &str, upem: u16, ascent: i16, descent: i16, glyphs: &[Glyph]) -> Vec<u8> {
    build_styled(family, Style::REGULAR, upem, ascent, descent, glyphs)
}

/// As [`build`], with a style (font matching tests: several faces of one family).
pub fn build_styled(family: &str, style: Style<'_>, upem: u16, ascent: i16, descent: i16, glyphs: &[Glyph]) -> Vec<u8> {
    let n = glyphs.len() as u16;
    let boxes: Vec<[i16; 4]> = glyphs.iter().map(bbox).collect();
    let fb = boxes.iter().fold([i16::MAX, i16::MAX, i16::MIN, i16::MIN], |a, b| [a[0].min(b[0]), a[1].min(b[1]), a[2].max(b[2]), a[3].max(b[3])]);
    // glyf + loca
    let (mut glyf, mut loca) = (Vec::new(), Vec::new());
    let (mut max_pts, mut max_ctr) = (0u16, 0u16);
    for (g, b) in glyphs.iter().zip(&boxes) {
        be32(&mut loca, glyf.len() as u32);
        if g.contours.is_empty() {
            continue;
        }
        be16(&mut glyf, g.contours.len() as u16);
        for v in b {
            be16(&mut glyf, *v as u16);
        }
        let mut end = 0u16;
        for c in &g.contours {
            end += c.len() as u16;
            be16(&mut glyf, end - 1);
        }
        max_pts = max_pts.max(end);
        max_ctr = max_ctr.max(g.contours.len() as u16);
        be16(&mut glyf, 0); // No instructions
        let pts: Vec<(i16, i16)> = g.contours.iter().flatten().copied().collect();
        glyf.extend(std::iter::repeat_n(1u8, pts.len())); // ON_CURVE, coordinates are int16 deltas
        let mut prev = (0i16, 0i16);
        for p in &pts {
            be16(&mut glyf, p.0.wrapping_sub(prev.0) as u16);
            prev.0 = p.0;
        }
        for p in &pts {
            be16(&mut glyf, p.1.wrapping_sub(prev.1) as u16);
            prev.1 = p.1;
        }
        while glyf.len() % 4 != 0 {
            glyf.push(0);
        }
    }
    be32(&mut loca, glyf.len() as u32);
    let mut head = Vec::new();
    be32(&mut head, 0x0001_0000);
    be32(&mut head, 0x0001_0000);
    be32(&mut head, 0); // checkSumAdjustment (not checked)
    be32(&mut head, 0x5f0f_3cf5);
    be16(&mut head, 0x000b);
    be16(&mut head, upem);
    head.extend_from_slice(&[0; 16]);
    for v in fb {
        be16(&mut head, v as u16);
    }
    be16(&mut head, u16::from(style.weight >= 700) | u16::from(style.italic) << 1); // macStyle
    be16(&mut head, 8);
    be16(&mut head, 2);
    be16(&mut head, 1); // indexToLocFormat: long
    be16(&mut head, 0);
    let mut hhea = Vec::new();
    be32(&mut hhea, 0x0001_0000);
    be16(&mut hhea, ascent as u16);
    be16(&mut hhea, descent as u16);
    be16(&mut hhea, 0);
    be16(&mut hhea, glyphs.iter().map(|g| g.advance).max().unwrap_or(0));
    be16(&mut hhea, fb[0] as u16);
    be16(&mut hhea, 0);
    be16(&mut hhea, fb[2] as u16);
    be16(&mut hhea, 1);
    hhea.extend_from_slice(&[0; 12]);
    be16(&mut hhea, 0);
    be16(&mut hhea, n);
    let mut maxp = Vec::new();
    be32(&mut maxp, 0x0001_0000);
    be16(&mut maxp, n);
    be16(&mut maxp, max_pts);
    be16(&mut maxp, max_ctr);
    be16(&mut maxp, 0);
    be16(&mut maxp, 0);
    be16(&mut maxp, 2);
    maxp.extend_from_slice(&[0; 16]);
    let mut hmtx = Vec::new();
    for (g, b) in glyphs.iter().zip(&boxes) {
        be16(&mut hmtx, g.advance);
        be16(&mut hmtx, b[0] as u16);
    }
    // cmap: one 3/10 format 12, code points in order, one group each.
    let mut map: Vec<(u32, u16)> = glyphs.iter().enumerate().filter_map(|(i, g)| g.code.map(|c| (c, i as u16))).collect();
    map.sort();
    let mut cmap = Vec::new();
    be16(&mut cmap, 0);
    be16(&mut cmap, 1);
    be16(&mut cmap, 3);
    be16(&mut cmap, 10);
    be32(&mut cmap, 12);
    be16(&mut cmap, 12);
    be16(&mut cmap, 0);
    be32(&mut cmap, 16 + 12 * map.len() as u32);
    be32(&mut cmap, 0);
    be32(&mut cmap, map.len() as u32);
    for (c, g) in &map {
        be32(&mut cmap, *c);
        be32(&mut cmap, *c);
        be32(&mut cmap, *g as u32);
    }
    let mut os2 = Vec::new();
    be16(&mut os2, 4);
    be16(&mut os2, upem / 2);
    be16(&mut os2, style.weight);
    be16(&mut os2, 5);
    be16(&mut os2, 0);
    os2.extend_from_slice(&[0; 20]); // Sub/superscript and strikeout
    be16(&mut os2, 0);
    os2.extend_from_slice(&[0; 10]); // panose
    os2.extend_from_slice(&[0; 16]); // ulUnicodeRange
    os2.extend_from_slice(b"LITH");
    be16(&mut os2, if style.italic { 0x01 } else if style.weight >= 700 { 0x20 } else { 0x40 }); // fsSelection: ITALIC / BOLD / REGULAR
    be16(&mut os2, map.first().map_or(0, |m| m.0.min(0xffff)) as u16);
    be16(&mut os2, map.last().map_or(0, |m| m.0.min(0xffff)) as u16);
    be16(&mut os2, ascent as u16);
    be16(&mut os2, descent as u16);
    be16(&mut os2, 0);
    be16(&mut os2, ascent as u16);
    be16(&mut os2, (-descent) as u16);
    os2.extend_from_slice(&[0; 8]);
    os2.extend_from_slice(&[0; 10]);
    let mut post = Vec::new();
    be32(&mut post, 0x0003_0000);
    post.extend_from_slice(&[0; 28]);
    // name: family, style, full name, PostScript name (Windows UTF-16BE).
    let ps: String = family.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let sub = style.subfamily;
    let sub_ps: String = sub.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let strings = [(1u16, family.to_string()), (2, sub.to_string()), (4, format!("{family} {sub}")), (6, format!("{ps}-{sub_ps}"))];
    let mut name = Vec::new();
    be16(&mut name, 0);
    be16(&mut name, strings.len() as u16);
    be16(&mut name, 6 + 12 * strings.len() as u16);
    let mut store = Vec::new();
    for (id, s) in &strings {
        let bytes: Vec<u8> = s.encode_utf16().flat_map(|u| u.to_be_bytes()).collect();
        for v in [3u16, 1, 0x409, *id, bytes.len() as u16, store.len() as u16] {
            be16(&mut name, v);
        }
        store.extend(bytes);
    }
    name.extend(store);
    let tables: Vec<(&[u8; 4], Vec<u8>)> = vec![
        (b"OS/2", os2),
        (b"cmap", cmap),
        (b"glyf", glyf),
        (b"head", head),
        (b"hhea", hhea),
        (b"hmtx", hmtx),
        (b"loca", loca),
        (b"maxp", maxp),
        (b"name", name),
        (b"post", post),
    ];
    assemble(tables.into_iter().map(|(t, d)| (*t, d)).collect())
}

/// Tables → sfnt (table directory sorted by tag, checksums computed, table data 4-byte aligned).
pub fn assemble(mut tables: Vec<([u8; 4], Vec<u8>)>) -> Vec<u8> {
    tables.sort_by_key(|t| t.0);
    let nt = tables.len() as u16;
    let mut out = Vec::new();
    be32(&mut out, 0x0001_0000);
    be16(&mut out, nt);
    let sr = 16 * (1u16 << (15 - nt.leading_zeros()));
    be16(&mut out, sr);
    be16(&mut out, 15 - nt.leading_zeros() as u16);
    be16(&mut out, nt * 16 - sr);
    let mut offset = 12 + 16 * nt as u32;
    let mut body = Vec::new();
    for (tag, data) in &tables {
        let sum = data.chunks(4).fold(0u32, |s, c| {
            let mut w = [0u8; 4];
            w[..c.len()].copy_from_slice(c);
            s.wrapping_add(u32::from_be_bytes(w))
        });
        out.extend_from_slice(tag);
        be32(&mut out, sum);
        be32(&mut out, offset);
        be32(&mut out, data.len() as u32);
        body.extend_from_slice(data);
        while body.len() % 4 != 0 {
            body.push(0);
        }
        offset = 12 + 16 * nt as u32 + body.len() as u32;
    }
    out.extend(body);
    out
}

/// Hollow box (.notdef and the CJK test glyph): outer [x0, x1] × [y0, y1], stroke width t. Outer ring clockwise, inner counterclockwise (TrueType direction).
pub fn frame(x0: i16, y0: i16, x1: i16, y1: i16, t: i16) -> Vec<Vec<(i16, i16)>> {
    vec![vec![(x0, y0), (x0, y1), (x1, y1), (x1, y0)], vec![(x0 + t, y0 + t), (x1 - t, y0 + t), (x1 - t, y1 - t), (x0 + t, y1 - t)]]
}

/// Polyline tables of the embedded fonts (same format as fontdata.rs / fonts::FontData) → glyphs; advance(i) is the advance of glyph i.
fn from_polylines(first_contour: &[u16], contour_ends: &[u16], points: &[i16], advance: impl Fn(usize) -> u16) -> Vec<Glyph> {
    let upem = lapis::fontdata::UNITS_PER_EM as i16;
    let mut glyphs = vec![Glyph { code: None, advance: (upem / 2) as u16, contours: frame(100, 0, (upem / 2) - 100, upem * 3 / 4, 100) }];
    for g in 0..lapis::fontdata::GLYPH_COUNT as usize {
        let mut contours = Vec::new();
        for c in first_contour[g] as usize..first_contour[g + 1] as usize {
            let start = if c > 0 { contour_ends[c - 1] as usize } else { 0 };
            let end = contour_ends[c] as usize;
            let mut pts: Vec<(i16, i16)> = (start..end).map(|k| (points[k * 2], points[k * 2 + 1])).collect();
            // Drop the repeated end point when the polyline is closed (glyf contours close by themselves).
            if pts.len() > 1 && pts.first() == pts.last() {
                pts.pop();
            }
            if pts.len() >= 3 {
                contours.push(pts);
            }
        }
        glyphs.push(Glyph { code: Some(lapis::fontdata::FIRST_CODE + g as u32), advance: advance(g), contours });
    }
    glyphs
}

/// lith-sans (ASCII 32..126, advances as ADVANCES in fontdata.rs).
pub fn lith_sans() -> Vec<u8> {
    use lapis::fontdata::*;
    let glyphs = from_polylines(&FIRST_CONTOUR, &CONTOUR_ENDS, &POINTS, |g| ADVANCES[g]);
    build("Lith Sans", UNITS_PER_EM as u16, ASCENT as i16, DESCENT as i16, &glyphs)
}

/// lith-mono (crates/lapis/data/lith-mono.txt, copied from packages/lapis-compiler/data; every glyph has width MONO_ADVANCE).
pub fn lith_mono() -> Vec<u8> {
    use lapis::text_resources::{MONO_ADVANCE, MONO_ASCENT, MONO_DESCENT};
    let data: Vec<u16> = include_str!("../../data/lith-mono.txt").encode_utf16().collect();
    let f = lapis::fonts::parse(&data).expect("lith-mono parses");
    let glyphs = from_polylines(&f.first_contour, &f.contour_ends, &f.points, |_| MONO_ADVANCE);
    build("Lith Mono", lapis::fontdata::UNITS_PER_EM as u16, MONO_ASCENT, MONO_DESCENT, &glyphs)
}

/// Impostor fonts for system font discovery tests: any family name; every character of `chars` is a box with advance `advance` (upem 1000), so measuring the width tells which one was used.
pub fn named(family: &str, chars: &str, advance: u16) -> Vec<u8> {
    let mut glyphs = vec![Glyph { code: None, advance, contours: frame(50, -80, advance as i16 - 50, 800, 60) }];
    for c in chars.chars() {
        glyphs.push(Glyph { code: Some(c as u32), advance, contours: frame(40, -60, advance as i16 - 40, 820, 80) });
    }
    build(family, 1000, 880, -120, &glyphs)
}

/// Characters of the CJK test font (each a full-width box, advance 1 em = 1000 units).
pub const CJK_CHARS: &str = "汉字中文あア한、。";

/// "Lith Test CJK": upem 1000, ascent 880 / descent −120, glyphs are 1 em wide boxes.
pub fn lith_test_cjk() -> Vec<u8> {
    let mut glyphs = vec![Glyph { code: None, advance: 1000, contours: frame(100, -80, 900, 800, 60) }];
    for c in CJK_CHARS.chars() {
        glyphs.push(Glyph { code: Some(c as u32), advance: 1000, contours: frame(60, -60, 940, 820, 80) });
    }
    build("Lith Test CJK", 1000, 880, -120, &glyphs)
}

/// The test family "Lith Asset": lith-sans outlines, every glyph the same width but different per face, so the measured width tells the face used
/// ([`asset_advance`]): Regular 400 0.5 em per character, Bold 700 0.75 em, Italic 400 0.625 em.
pub fn lith_asset(style: Style<'_>) -> Vec<u8> {
    use lapis::fontdata::*;
    let advance = (asset_advance(style) * UNITS_PER_EM as f64) as u16;
    let glyphs = from_polylines(&FIRST_CONTOUR, &CONTOUR_ENDS, &POINTS, |_| advance);
    build_styled("Lith Asset", style, UNITS_PER_EM as u16, ASCENT as i16, DESCENT as i16, &glyphs)
}

/// Advance per character (em) of the "Lith Asset" faces.
pub fn asset_advance(style: Style<'_>) -> f64 {
    if style.italic {
        0.625
    } else if style.weight >= 600 {
        0.75
    } else {
        0.5
    }
}

pub const ASSET_REGULAR: Style<'static> = Style::REGULAR;
pub const ASSET_BOLD: Style<'static> = Style { subfamily: "Bold", weight: 700, italic: false };
pub const ASSET_ITALIC: Style<'static> = Style { subfamily: "Italic", weight: 400, italic: true };

/// Tables of an sfnt: [(tag, data)] in directory order.
pub fn sfnt_tables(sfnt: &[u8]) -> Vec<([u8; 4], Vec<u8>)> {
    let be32 = |i: usize| u32::from_be_bytes([sfnt[i], sfnt[i + 1], sfnt[i + 2], sfnt[i + 3]]);
    let n = u16::from_be_bytes([sfnt[4], sfnt[5]]) as usize;
    (0..n)
        .map(|k| {
            let e = 12 + 16 * k;
            let (off, len) = (be32(e + 8) as usize, be32(e + 12) as usize);
            ([sfnt[e], sfnt[e + 1], sfnt[e + 2], sfnt[e + 3]], sfnt[off..off + len].to_vec())
        })
        .collect()
}

/// WOFF 1.0: tables uncompressed (compLength = origLength, allowed by the spec).
pub fn woff1_stored(sfnt: &[u8]) -> Vec<u8> {
    let tables = sfnt_tables(sfnt);
    let n = tables.len();
    let mut dir = Vec::new();
    let mut body = Vec::new();
    let start = 44 + 20 * n;
    for (tag, data) in &tables {
        dir.extend_from_slice(tag);
        be32(&mut dir, (start + body.len()) as u32);
        be32(&mut dir, data.len() as u32);
        be32(&mut dir, data.len() as u32);
        be32(&mut dir, 0);
        body.extend_from_slice(data);
        while body.len() % 4 != 0 {
            body.push(0);
        }
    }
    let total = 12 + 16 * n + tables.iter().map(|(_, d)| d.len().div_ceil(4) * 4).sum::<usize>();
    let mut out = Vec::new();
    out.extend_from_slice(b"wOFF");
    out.extend_from_slice(&sfnt[0..4]);
    be32(&mut out, (start + body.len()) as u32);
    be16(&mut out, n as u16);
    be16(&mut out, 0);
    be32(&mut out, total as u32);
    be16(&mut out, 1);
    be16(&mut out, 0);
    out.extend_from_slice(&[0; 20]);
    out.extend(dir);
    out.extend(body);
    out
}

/// WOFF2: null transform for glyf / loca (version 3), table data as one uncompressed brotli stream (ISUNCOMPRESSED meta-blocks; valid brotli, no compressor needed in tests).
pub fn woff2_uncompressed(sfnt: &[u8]) -> Vec<u8> {
    const KNOWN: [&[u8; 4]; 13] = [b"cmap", b"head", b"hhea", b"hmtx", b"maxp", b"name", b"OS/2", b"post", b"cvt ", b"fpgm", b"glyf", b"loca", b"prep"];
    let mut tables = sfnt_tables(sfnt);
    // loca follows glyf directly (WOFF2 requirement).
    if let (Some(g), Some(l)) = (tables.iter().position(|t| &t.0 == b"glyf"), tables.iter().position(|t| &t.0 == b"loca")) {
        let loca = tables.remove(l);
        let g = if l < g { g - 1 } else { g };
        tables.insert(g + 1, loca);
    }
    let base128 = |o: &mut Vec<u8>, mut v: u32| {
        let mut bytes = vec![(v & 0x7f) as u8];
        v >>= 7;
        while v > 0 {
            bytes.push((v & 0x7f) as u8 | 0x80);
            v >>= 7;
        }
        bytes.reverse();
        o.extend(bytes);
    };
    let mut dir = Vec::new();
    let mut stream = Vec::new();
    for (tag, data) in &tables {
        let known = KNOWN.iter().position(|k| *k == tag);
        let null_xform = if tag == b"glyf" || tag == b"loca" { 3u8 << 6 } else { 0 };
        match known {
            Some(i) => dir.push(i as u8 | null_xform),
            None => {
                dir.push(63);
                dir.extend_from_slice(tag);
            }
        }
        base128(&mut dir, data.len() as u32);
        stream.extend_from_slice(data);
    }
    // brotli: WBITS = 16 (one 0 bit), one uncompressed meta-block (ISLAST 0, MNIBBLES, MLEN − 1, ISUNCOMPRESSED 1, padded to a byte), then an empty last block.
    // MNIBBLES takes the fewest of 4..6 (with more than 4, the top nibble must not be 0).
    let mut bits: Vec<bool> = vec![false, false];
    let push = |bits: &mut Vec<bool>, v: u32, n: u32| (0..n).for_each(|k| bits.push(v >> k & 1 != 0));
    let m = stream.len() as u32 - 1;
    assert!(m < 1 << 24, "one meta-block holds at most 16 MiB");
    let nibbles = if m < 1 << 16 { 4 } else if m < 1 << 20 { 5 } else { 6 };
    push(&mut bits, nibbles - 4, 2);
    push(&mut bits, m, nibbles * 4);
    bits.push(true);
    let to_bytes = |bits: &[bool]| -> Vec<u8> { bits.chunks(8).map(|c| c.iter().enumerate().fold(0u8, |b, (k, &on)| b | (on as u8) << k)).collect() };
    let mut brotli = to_bytes(&bits);
    brotli.extend_from_slice(&stream);
    brotli.push(0b11); // ISLAST, ISLASTEMPTY
    let total = 12 + 16 * tables.len() + tables.iter().map(|(_, d)| d.len().div_ceil(4) * 4).sum::<usize>();
    let mut out = Vec::new();
    out.extend_from_slice(b"wOF2");
    out.extend_from_slice(&sfnt[0..4]);
    be32(&mut out, 0); // length: filled in last
    be16(&mut out, tables.len() as u16);
    be16(&mut out, 0);
    be32(&mut out, total as u32);
    be32(&mut out, brotli.len() as u32);
    be16(&mut out, 1);
    be16(&mut out, 0);
    out.extend_from_slice(&[0; 20]);
    out.extend(dir);
    out.extend(brotli);
    while out.len() % 4 != 0 {
        out.push(0);
    }
    let len = out.len() as u32;
    out[8..12].copy_from_slice(&len.to_be_bytes());
    out
}

/// Add / replace some tables of an sfnt.
pub fn with_tables(sfnt: &[u8], extra: Vec<([u8; 4], Vec<u8>)>) -> Vec<u8> {
    let mut tables: Vec<([u8; 4], Vec<u8>)> = sfnt_tables(sfnt).into_iter().filter(|(t, _)| !extra.iter().any(|(e, _)| e == t)).collect();
    tables.extend(extra);
    assemble(tables)
}

/// Several sfnts into a TrueType collection (TTC 1.0; tables not shared, offsets from the start of the file).
pub fn ttc(fonts: &[Vec<u8>]) -> Vec<u8> {
    let n = fonts.len();
    let head = 12 + 4 * n;
    let dirs: Vec<usize> = fonts.iter().map(|f| 12 + 16 * sfnt_tables(f).len()).collect();
    let mut body_at = head + dirs.iter().sum::<usize>();
    let mut out = Vec::new();
    out.extend_from_slice(b"ttcf");
    be32(&mut out, 0x0001_0000);
    be32(&mut out, n as u32);
    let mut at = head;
    for d in &dirs {
        be32(&mut out, at as u32);
        at += d;
    }
    let mut body = Vec::new();
    for f in fonts {
        out.extend_from_slice(&f[..12]);
        for (k, (tag, data)) in sfnt_tables(f).iter().enumerate() {
            let e = 12 + 16 * k;
            out.extend_from_slice(tag);
            out.extend_from_slice(&f[e + 4..e + 8]);
            be32(&mut out, body_at as u32);
            be32(&mut out, data.len() as u32);
            body.extend_from_slice(data);
            while body.len() % 4 != 0 {
                body.push(0);
            }
            body_at = head + dirs.iter().sum::<usize>() + body.len();
        }
    }
    out.extend(body);
    out
}

/// COLRv1 paint nodes (the subset the test fonts use). Coordinates are font units; angles are COLR half-turn units (1.0 = 180°).
pub enum Paint {
    /// PaintColrLayers: n layers from first in LayerList.
    Layers { first: u32, n: u8 },
    Solid { palette: u16, alpha: f32 },
    /// PaintLinearGradient: p0, p1, p2 (rotation point); stops are (position, palette index); extend 0 pad / 1 repeat / 2 reflect.
    Linear { stops: Vec<(f32, u16)>, p: [i16; 6], extend: u8 },
    Radial { stops: Vec<(f32, u16)>, c0: (i16, i16), r0: u16, c1: (i16, i16), r1: u16 },
    Sweep { stops: Vec<(f32, u16)>, c: (i16, i16), start: f32, end: f32 },
    Glyph { glyph: u16, paint: Box<Paint> },
    Translate { dx: i16, dy: i16, paint: Box<Paint> },
    /// PaintComposite: mode is the COLR CompositeMode number (3 = SRC_OVER, 8 = DEST_OUT, 23 = MULTIPLY …).
    Composite { source: Box<Paint>, mode: u8, backdrop: Box<Paint> },
}

fn f2dot14(v: f32) -> u16 {
    ((v * 16384.0).round() as i32) as i16 as u16
}

fn be24(o: &mut Vec<u8>, v: u32) {
    o.extend_from_slice(&v.to_be_bytes()[1..]);
}

fn color_line(stops: &[(f32, u16)], extend: u8) -> Vec<u8> {
    let mut o = vec![extend];
    be16(&mut o, stops.len() as u16);
    for &(at, pal) in stops {
        be16(&mut o, f2dot14(at));
        be16(&mut o, pal);
        be16(&mut o, f2dot14(1.0));
    }
    o
}

/// One paint node: child tables follow it, Offset24 counted from the node start.
fn paint_bytes(p: &Paint) -> Vec<u8> {
    let mut o = Vec::new();
    // Put the child table at the end of o and patch the Offset24 at `at`.
    fn child(o: &mut Vec<u8>, at: usize, data: Vec<u8>) {
        let off = o.len() as u32;
        o[at..at + 3].copy_from_slice(&off.to_be_bytes()[1..]);
        o.extend(data);
    }
    match p {
        Paint::Layers { first, n } => {
            o.extend([1, *n]);
            be32(&mut o, *first);
        }
        Paint::Solid { palette, alpha } => {
            o.push(2);
            be16(&mut o, *palette);
            be16(&mut o, f2dot14(*alpha));
        }
        Paint::Linear { stops, p, extend } => {
            o.push(4);
            be24(&mut o, 0);
            for v in p {
                be16(&mut o, *v as u16);
            }
            child(&mut o, 1, color_line(stops, *extend));
        }
        Paint::Radial { stops, c0, r0, c1, r1 } => {
            o.push(6);
            be24(&mut o, 0);
            for v in [c0.0 as u16, c0.1 as u16, *r0, c1.0 as u16, c1.1 as u16, *r1] {
                be16(&mut o, v);
            }
            child(&mut o, 1, color_line(stops, 0));
        }
        Paint::Sweep { stops, c, start, end } => {
            o.push(8);
            be24(&mut o, 0);
            for v in [c.0 as u16, c.1 as u16, f2dot14(*start), f2dot14(*end)] {
                be16(&mut o, v);
            }
            child(&mut o, 1, color_line(stops, 0));
        }
        Paint::Glyph { glyph, paint } => {
            o.push(10);
            be24(&mut o, 0);
            be16(&mut o, *glyph);
            child(&mut o, 1, paint_bytes(paint));
        }
        Paint::Translate { dx, dy, paint } => {
            o.push(14);
            be24(&mut o, 0);
            be16(&mut o, *dx as u16);
            be16(&mut o, *dy as u16);
            child(&mut o, 1, paint_bytes(paint));
        }
        Paint::Composite { source, mode, backdrop } => {
            o.push(32);
            be24(&mut o, 0);
            o.push(*mode);
            be24(&mut o, 0);
            child(&mut o, 1, paint_bytes(source));
            child(&mut o, 5, paint_bytes(backdrop));
        }
    }
    o
}

/// COLR (v0 layer records + v1 BaseGlyphList / LayerList) and CPAL (one palette, colors are RGBA).
pub fn colr_cpal(v0: &[(u16, Vec<(u16, u16)>)], v1: &[(u16, Paint)], layers: &[Paint], palette: &[[u8; 4]]) -> Vec<([u8; 4], Vec<u8>)> {
    let mut base = Vec::new();
    let mut layer_recs = Vec::new();
    let mut n_layers = 0u16;
    for (g, ls) in v0 {
        be16(&mut base, *g);
        be16(&mut base, n_layers);
        be16(&mut base, ls.len() as u16);
        for &(lg, pal) in ls {
            be16(&mut layer_recs, lg);
            be16(&mut layer_recs, pal);
        }
        n_layers += ls.len() as u16;
    }
    // BaseGlyphList
    let mut bgl = Vec::new();
    be32(&mut bgl, v1.len() as u32);
    let mut paints = Vec::new();
    let recs = 4 + 6 * v1.len();
    for (g, p) in v1 {
        be16(&mut bgl, *g);
        be32(&mut bgl, (recs + paints.len()) as u32);
        paints.extend(paint_bytes(p));
    }
    bgl.extend(paints);
    // LayerList
    let mut ll = Vec::new();
    be32(&mut ll, layers.len() as u32);
    let mut paints = Vec::new();
    let recs = 4 + 4 * layers.len();
    for p in layers {
        be32(&mut ll, (recs + paints.len()) as u32);
        paints.extend(paint_bytes(p));
    }
    ll.extend(paints);
    let mut colr = Vec::new();
    let header = 34u32;
    let base_at = header;
    let layers_at = base_at + base.len() as u32;
    let bgl_at = layers_at + layer_recs.len() as u32;
    let ll_at = bgl_at + bgl.len() as u32;
    be16(&mut colr, 1);
    be16(&mut colr, v0.len() as u16);
    be32(&mut colr, if v0.is_empty() { 0 } else { base_at });
    be32(&mut colr, if v0.is_empty() { 0 } else { layers_at });
    be16(&mut colr, n_layers);
    be32(&mut colr, bgl_at);
    be32(&mut colr, if layers.is_empty() { 0 } else { ll_at });
    be32(&mut colr, 0);
    be32(&mut colr, 0);
    be32(&mut colr, 0);
    colr.extend(base);
    colr.extend(layer_recs);
    colr.extend(bgl);
    colr.extend(ll);
    let mut cpal = Vec::new();
    be16(&mut cpal, 0);
    be16(&mut cpal, palette.len() as u16);
    be16(&mut cpal, 1);
    be16(&mut cpal, palette.len() as u16);
    be32(&mut cpal, 14);
    be16(&mut cpal, 0);
    for c in palette {
        cpal.extend([c[2], c[1], c[0], c[3]]);
    }
    vec![(*b"COLR", colr), (*b"CPAL", cpal)]
}

/// Palette of the color test font "Lith Test Color": red, blue, green, half-transparent black.
pub const COLOR_PALETTE: [[u8; 4]; 4] = [[255, 0, 0, 255], [0, 0, 255, 255], [0, 255, 0, 255], [0, 0, 0, 128]];

/// Code points of the color test font: v0 two layers (red square + blue square in the middle), v1 linear gradient (red left, blue right), v1 cutout (DEST_OUT: middle removed from the red square),
/// v1 translate (blue square shifted right by 250), v1 radial gradient (red center, blue rim), v1 sweep gradient, v1 PaintColrLayers (green base + half-transparent black middle).
pub const COLOR_V0: char = '\u{1F600}';
pub const COLOR_LINEAR: char = '\u{1F601}';
pub const COLOR_HOLE: char = '\u{1F602}';
pub const COLOR_SHIFT: char = '\u{1F603}';
pub const COLOR_RADIAL: char = '\u{1F604}';
pub const COLOR_SWEEP: char = '\u{1F605}';
pub const COLOR_LAYERS: char = '\u{1F606}';

/// "Lith Test Color": upem 1000, ascent 880 / descent −120. Glyph 1 = full-em square (0..1000 × 0..1000), 2 = middle square (250..750),
/// used as COLR layers; code points are the constants above; each base glyph outline is the full-em square (a mono square without COLR support).
pub fn lith_test_color() -> Vec<u8> {
    color_font("Lith Test Color")
}

/// As [`lith_test_color`] under another family name (system font discovery tests impersonate Noto Color Emoji / Segoe UI Emoji).
pub fn color_font(family: &str) -> Vec<u8> {
    let square = |x0: i16, y0: i16, x1: i16, y1: i16| vec![vec![(x0, y0), (x0, y1), (x1, y1), (x1, y0)]];
    let mut glyphs = vec![
        Glyph { code: None, advance: 1000, contours: frame(100, -80, 900, 800, 60) },
        Glyph { code: None, advance: 1000, contours: square(0, 0, 1000, 1000) },
        Glyph { code: None, advance: 1000, contours: square(250, 250, 750, 750) },
    ];
    let codes = [COLOR_V0, COLOR_LINEAR, COLOR_HOLE, COLOR_SHIFT, COLOR_RADIAL, COLOR_SWEEP, COLOR_LAYERS];
    for c in codes {
        glyphs.push(Glyph { code: Some(c as u32), advance: 1000, contours: square(0, 0, 1000, 1000) });
    }
    let base = build(family, 1000, 880, -120, &glyphs);
    let g = |c: char| 3 + codes.iter().position(|&k| k == c).unwrap() as u16;
    let solid = |palette: u16| Box::new(Paint::Solid { palette, alpha: 1.0 });
    let v1 = vec![
        (g(COLOR_LINEAR), Paint::Glyph { glyph: 1, paint: Box::new(Paint::Linear { stops: vec![(0.0, 0), (1.0, 1)], p: [0, 0, 1000, 0, 0, 1000], extend: 0 }) }),
        (g(COLOR_HOLE), Paint::Composite { source: Box::new(Paint::Glyph { glyph: 2, paint: solid(1) }), mode: 8, backdrop: Box::new(Paint::Glyph { glyph: 1, paint: solid(0) }) }),
        (g(COLOR_SHIFT), Paint::Translate { dx: 250, dy: 0, paint: Box::new(Paint::Glyph { glyph: 2, paint: solid(1) }) }),
        (g(COLOR_RADIAL), Paint::Glyph { glyph: 1, paint: Box::new(Paint::Radial { stops: vec![(0.0, 0), (1.0, 1)], c0: (500, 500), r0: 0, c1: (500, 500), r1: 500 }) }),
        (g(COLOR_SWEEP), Paint::Glyph { glyph: 1, paint: Box::new(Paint::Sweep { stops: vec![(0.0, 0), (1.0, 1)], c: (500, 500), start: -1.0, end: 1.0 }) }),
        (g(COLOR_LAYERS), Paint::Layers { first: 0, n: 2 }),
    ];
    let layers = vec![Paint::Glyph { glyph: 1, paint: solid(2) }, Paint::Glyph { glyph: 2, paint: solid(3) }];
    let v0 = vec![(g(COLOR_V0), vec![(1, 0), (2, 1)])];
    with_tables(&base, colr_cpal(&v0, &v1, &layers, &COLOR_PALETTE))
}
