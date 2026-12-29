//! Unicode 17.0.0 official vectors through lapis-edit's UTF-16 interface: caret, selection and segmentation.
//! Not part of any gate. Fetch with `node tools/ext-source/run.mjs unicode --fetch`, then
//! `LITH_EXT_CACHE=<cache> cargo test -p lapis-edit --test ext_unicode -- --ignored --nocapture`.
//! Every test reports all of its differences and fails if there is any.

use lapis_edit::geometry::{monospace, Dir};
use lapis_edit::seg::{self, Bias};
use lapis_edit::{utf16, Affinity};
use std::collections::BTreeMap;

fn vectors(name: &str) -> Vec<String> {
    let cache = std::env::var("LITH_EXT_CACHE").expect("LITH_EXT_CACHE is not set");
    let dir = std::path::Path::new(&cache).join("unicode");
    let file = std::fs::read_dir(&dir)
        .expect("no unicode cache")
        .flatten()
        .map(|e| e.path().join(name))
        .find(|p| p.is_file())
        .unwrap_or_else(|| panic!("{name} is not in {}", dir.display()));
    std::fs::read_to_string(file).unwrap().lines().map(str::to_owned).collect()
}

/// Differences by kind: how many, and the first few.
#[derive(Default)]
struct Report {
    checks: u64,
    bad: BTreeMap<&'static str, (u64, Vec<String>)>,
}

impl Report {
    fn check(&mut self, ok: bool, kind: &'static str, what: impl FnOnce() -> String) {
        self.checks += 1;
        if !ok {
            let e = self.bad.entry(kind).or_default();
            e.0 += 1;
            if e.1.len() < 5 {
                e.1.push(what());
            }
        }
    }
    fn finish(self, name: &str) {
        println!("{name}: {} checks", self.checks);
        for (kind, (n, first)) in &self.bad {
            println!("{name}: {kind}: {n}\n  {}", first.join("\n  "));
        }
        assert!(self.bad.is_empty(), "{name}: differences");
    }
}

fn scalar(hex: &str) -> char {
    char::from_u32(u32::from_str_radix(hex, 16).unwrap()).unwrap()
}

/// "÷ 0020 × 0308 ÷": the text and its boundaries in UTF-16 indices.
fn break_vectors(name: &str) -> Vec<(Vec<u16>, Vec<u32>)> {
    let mut all: Vec<(Vec<u16>, Vec<u32>)> = vectors(name)
        .iter()
        .filter_map(|l| {
            let data = l.split('#').next().unwrap().trim();
            (!data.is_empty()).then(|| {
                let (mut text, mut bounds) = (vec![], vec![]);
                for (i, token) in data.split_whitespace().enumerate() {
                    match token {
                        "÷" => bounds.push(text.len() as u32),
                        "×" => {}
                        _ if i % 2 == 1 => text.extend_from_slice(scalar(token).encode_utf16(&mut [0; 2])),
                        _ => panic!("not a break vector: {l}"),
                    }
                }
                (text, bounds)
            })
        })
        .collect();
    let rows = match name {
        "GraphemeBreakTest.txt" => 766,
        "WordBreakTest.txt" => 1944,
        _ => 512,
    };
    assert_eq!(all.len(), rows, "{name}: rows");
    if canary() {
        all[0].1.push(u32::MAX);
    }
    all
}

/// Negative control: LITH_EXT_CANARY=1 spoils one official expectation, which then has to be reported.
fn canary() -> bool {
    std::env::var_os("LITH_EXT_CANARY").is_some()
}

fn shown(t: &[u16]) -> String {
    t.iter().map(|u| format!("{u:04X}")).collect::<Vec<_>>().join(" ")
}

/// The positional functions agree with the boundaries of the whole text at every UTF-16 index.
fn positions(report: &mut Report, t: &[u16], bounds: &[u32]) {
    let len = t.len() as u32;
    for pos in 0..=len {
        let on = bounds.contains(&pos);
        let prev = bounds.iter().rev().copied().find(|&b| b < pos).unwrap_or(0);
        let next = bounds.iter().copied().find(|&b| b > pos).unwrap_or(len);
        let at = || format!("{} @{pos}", shown(t));
        report.check(seg::is_grapheme_boundary(t, pos) == on, "is_grapheme_boundary", at);
        report.check(seg::prev_grapheme(t, pos) == prev, "prev_grapheme", at);
        report.check(seg::next_grapheme(t, pos) == next, "next_grapheme", at);
        let (back, fwd) = if on { (pos, pos) } else { (prev, next) };
        report.check(seg::align(t, pos, Bias::Backward) == back && seg::align(t, pos, Bias::Forward) == fwd, "align", at);
    }
}

#[test]
#[ignore = "external vectors"]
fn graphemes() {
    let mut r = Report::default();
    let all = break_vectors("GraphemeBreakTest.txt");
    for (t, bounds) in &all {
        r.check(&seg::grapheme_boundaries(t) == bounds, "grapheme_boundaries", || format!("{} want {bounds:?} got {:?}", shown(t), seg::grapheme_boundaries(t)));
        positions(&mut r, t, bounds);
        // Each boundary-to-boundary step of the line breaker.
        for w in bounds.windows(2) {
            let got = seg::grapheme_end_in(t, w[0] as usize, t.len());
            r.check(got == w[1], "grapheme_end_in", || format!("{} from {} got {got}", shown(t), w[0]));
        }
    }
    // Long documents with every kind of line end between the vectors: the windows of the positional functions.
    for (n, group) in all.chunks(12).enumerate() {
        let mut t = vec![];
        for (i, (v, _)) in group.iter().enumerate() {
            t.extend_from_slice(v);
            t.extend(utf16(["", "\n", "\r\n", "\r", "\r\r\n", "\n\n\n", "\u{2028}"][(n + i) % 7]));
        }
        let bounds = seg::grapheme_boundaries(&t);
        positions(&mut r, &t, &bounds);
    }
    r.finish("graphemes");
}

#[test]
#[ignore = "external vectors"]
fn words_and_sentences() {
    let mut r = Report::default();
    // word_segments cuts runs of these into graphemes on purpose (seg.rs, "no dictionary").
    let complex = |t: &[u16]| {
        char::decode_utf16(t.iter().copied()).flatten().any(|c| matches!(c as u32, 0x2E80..=0x9FFF | 0xF900..=0xFAFF | 0xFF66..=0xFF9F | 0x20000..=0x3FFFF | 0x0E00..=0x0EFF | 0x1000..=0x109F | 0x1780..=0x17FF))
    };
    let mut skipped = 0;
    for (t, bounds) in &break_vectors("WordBreakTest.txt") {
        let segments = seg::word_segments(t);
        let mut got: Vec<u32> = segments.iter().map(|s| s.0).collect();
        got.push(t.len() as u32);
        if complex(t) {
            skipped += 1;
        } else {
            r.check(&got == bounds, "word_segments", || format!("{} want {bounds:?} got {got:?}", shown(t)));
        }
        let graphemes = seg::grapheme_boundaries(t);
        for pos in 0..=t.len() as u32 {
            let (a, b) = seg::word_at(t, pos);
            let (p, n) = (seg::prev_word_start(t, pos), seg::next_word_end(t, pos));
            r.check(a <= b && b <= t.len() as u32 && p <= pos && n >= pos, "word motion order", || format!("{} @{pos}: {a}..{b} {p} {n}", shown(t)));
            // A caret must not land inside a grapheme (a surrogate pair least of all).
            r.check([a, b, p, n].iter().all(|x| *x == pos || graphemes.contains(x)), "word motion inside a grapheme", || {
                format!("{} @{pos}: word_at {a}..{b} prev {p} next {n}, graphemes {graphemes:?}", shown(t))
            });
        }
    }
    println!("words: {skipped} vectors with dictionary scripts not compared");
    for (t, bounds) in &break_vectors("SentenceBreakTest.txt") {
        let mut got: Vec<u32> = seg::sentence_segments(t).iter().map(|s| s.0).collect();
        got.push(t.len() as u32);
        r.check(&got == bounds, "sentence_segments", || format!("{} want {bounds:?} got {got:?}", shown(t)));
    }
    r.finish("words and sentences");
}

/// One paragraph laid out on one monospace line, against the official levels and visual order.
/// `levels` has None for the characters rule X9 removes; `order` lists the others left to right.
fn bidi_case(r: &mut Report, chars: &[char], paragraph: u8, levels: &[Option<u8>], order: &[usize], source: &str) {
    let mut t = vec![];
    let spans: Vec<(u32, u32)> = chars
        .iter()
        .map(|c| {
            let a = t.len() as u32;
            t.extend_from_slice(c.encode_utf16(&mut [0; 2]));
            (a, t.len() as u32)
        })
        .collect();
    let what = |x: String| format!("{source}: {x}");
    let want_dir = if paragraph == 1 { Dir::Rtl } else { Dir::Ltr };
    r.check(Dir::paragraph(&t) == want_dir, "Dir::paragraph", || what(format!("want {want_dir:?}")));
    let g = monospace(&t, 10.0, 20.0, &[]);
    let mut rects = vec![];
    for (i, &(a, b)) in spans.iter().enumerate() {
        let parts = g.selection_rects(a..b);
        r.check(parts.len() == 1 && (parts[0].rect.w - 10.0).abs() < 1e-3, "one rect per character", || what(format!("char {i}: {parts:?}")));
        rects.push(parts.first().map(|p| (p.rect.x, p.rect.w, p.dir)));
    }
    let mut got: Vec<usize> = (0..chars.len()).filter(|&i| levels[i].is_some()).collect();
    got.sort_by(|&x, &y| rects[x].map_or(0.0, |v| v.0).total_cmp(&rects[y].map_or(0.0, |v| v.0)));
    r.check(got == order, "visual order", || what(format!("want {order:?} got {got:?}")));
    for (i, &(a, b)) in spans.iter().enumerate() {
        let (Some(level), Some((x, w, dir))) = (levels[i], rects[i]) else { continue };
        let rtl = level % 2 == 1;
        r.check((dir == Dir::Rtl) == rtl, "selection direction", || what(format!("char {i} level {level} got {dir:?}")));
        // A click in either half of a character lands on the logical edge that is drawn there.
        for (at, want) in [(x + w * 0.25, if rtl { b } else { a }), (x + w * 0.75, if rtl { a } else { b })] {
            let got = g.closest_position(at, 10.0).0;
            r.check(got == want, "closest_position", || what(format!("char {i} ({a}..{b}, level {level}) x {at}: want {want} got {got}")));
        }
        let hit = g.character_range_at(x + w * 0.5, 10.0);
        r.check(hit == Some(a..b), "character_range_at", || what(format!("char {i}: want {a}..{b} got {hit:?}")));
    }
    // The caret before a character stands on an edge of it or of the one before.
    for (i, &(a, _)) in spans.iter().enumerate() {
        let x = g.caret_rect(a, Affinity::Downstream).x;
        let edge = |j: usize| rects[j].is_some_and(|(l, w, _)| (x - l).abs() < 1e-3 || (x - l - w).abs() < 1e-3);
        r.check(edge(i) || (i > 0 && edge(i - 1)), "caret at an edge", || what(format!("before char {i}: x {x}")));
    }
}

/// Rules P2 / P3: the paragraph level from the first strong character outside isolates.
fn first_strong(chars: &[char]) -> u8 {
    let mut isolate = 0u32;
    for &c in chars {
        use unicode_bidi::BidiClass::*;
        match unicode_bidi::bidi_class(c) {
            LRI | RLI | FSI => isolate += 1,
            PDI => isolate = isolate.saturating_sub(1),
            L if isolate == 0 => return 0,
            R | AL if isolate == 0 => return 1,
            _ => {}
        }
    }
    0
}

fn level_list(field: &str) -> Vec<Option<u8>> {
    field.split_whitespace().map(|x| (x != "x").then(|| x.parse().unwrap())).collect()
}

fn index_list(field: &str) -> Vec<usize> {
    field.split_whitespace().map(|x| x.parse().unwrap()).collect()
}

#[test]
#[ignore = "external vectors"]
fn bidi_characters() {
    let mut r = Report::default();
    let (mut run, mut skipped) = (0, 0);
    for (n, line) in vectors("BidiCharacterTest.txt").iter().enumerate() {
        if line.starts_with('#') || line.trim().is_empty() {
            continue;
        }
        let f: Vec<&str> = line.split(';').collect();
        let chars: Vec<char> = f[0].split_whitespace().map(scalar).collect();
        let level: u8 = f[2].parse().unwrap();
        // Lapis always takes the direction from the text: a forced direction that differs from that has no counterpart.
        // A line feed would split the line.
        if (f[1] != "2" && first_strong(&chars) != level) || chars.contains(&'\n') {
            skipped += 1;
            continue;
        }
        run += 1;
        let mut order = index_list(f[4]);
        if canary() && run == 1 {
            order.push(0);
        }
        bidi_case(&mut r, &chars, level, &level_list(f[3]), &order, &format!("line {} [{}]", n + 1, f[0]));
    }
    println!("BidiCharacterTest: {run} rows, {skipped} with a forced direction the text does not give");
    assert_eq!(run + skipped, 91707, "BidiCharacterTest: rows");
    r.finish("bidi characters");
}

/// BidiTest gives classes: one character per class, from the BMP or (where there is one) a surrogate pair.
fn representative(class: &str, astral: bool) -> char {
    let (bmp, sup) = match class {
        "L" => ('a', '\u{10000}'),
        "R" => ('\u{5D0}', '\u{10800}'),
        "AL" => ('\u{627}', '\u{1EE00}'),
        "AN" => ('\u{660}', '\u{10E60}'),
        "EN" => ('0', '\u{1D7CE}'),
        "NSM" => ('\u{300}', '\u{101FD}'),
        "BN" => ('\u{AD}', '\u{1D173}'),
        "ES" => ('+', '+'),
        "ET" => ('$', '$'),
        "CS" => (',', ','),
        "ON" => ('!', '\u{1F600}'),
        "WS" => (' ', ' '),
        "S" => ('\t', '\t'),
        "B" => ('\u{2029}', '\u{2029}'),
        "LRE" => ('\u{202A}', '\u{202A}'),
        "RLE" => ('\u{202B}', '\u{202B}'),
        "LRO" => ('\u{202D}', '\u{202D}'),
        "RLO" => ('\u{202E}', '\u{202E}'),
        "PDF" => ('\u{202C}', '\u{202C}'),
        "LRI" => ('\u{2066}', '\u{2066}'),
        "RLI" => ('\u{2067}', '\u{2067}'),
        "FSI" => ('\u{2068}', '\u{2068}'),
        "PDI" => ('\u{2069}', '\u{2069}'),
        _ => panic!("class {class}"),
    };
    if astral { sup } else { bmp }
}

#[test]
#[ignore = "external vectors"]
fn bidi_classes() {
    let mut r = Report::default();
    let (mut levels, mut order) = (vec![], vec![]);
    let mut run = 0;
    for (n, line) in vectors("BidiTest.txt").iter().enumerate() {
        if let Some(v) = line.strip_prefix("@Levels:") {
            levels = level_list(v);
        } else if let Some(v) = line.strip_prefix("@Reorder:") {
            order = index_list(v);
        } else if !line.starts_with('#') && !line.starts_with('@') && !line.trim().is_empty() {
            let (classes, set) = line.split_once(';').unwrap();
            // Bit 1: the direction taken from the text, the only one Lapis has.
            if set.trim().parse::<u8>().unwrap() & 1 == 0 {
                continue;
            }
            // Every 7th row, alternating BMP and surrogate-pair characters.
            if run % 7 == 0 || std::env::var_os("LITH_EXT_ALL").is_some() {
                let chars: Vec<char> = classes.split_whitespace().map(|c| representative(c, (run / 7) % 2 == 1)).collect();
                bidi_case(&mut r, &chars, first_strong(&chars), &levels, &order, &format!("line {} [{}]", n + 1, classes.trim()));
            }
            run += 1;
        }
    }
    println!("BidiTest: {run} rows with a direction from the text");
    assert!(run > 200_000, "BidiTest: only {run} rows");
    r.finish("bidi classes");
}
