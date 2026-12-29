//! Unicode 17.0.0 LineBreakTest and BidiCharacterTest strings through the line breaker and the text geometry of a real
//! textarea. Lapis breaks by its own CSS-like rules, not by UAX #14, so the official break marks are only counted; what
//! fails is a line that cuts a grapheme or loses text, and a caret or hit test that leaves the grapheme boundaries.
//! Not part of any gate: `LITH_EXT_CACHE=<cache> cargo test -p lapis --lib ext_unicode -- --ignored --nocapture`.
use super::font_key::{OWRAP_SHIFT, OW_BREAK_WORD};
use super::text_layout::is_newline;
use super::tree::*;
use lapis_edit::selection::Affinity;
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

fn units(hex: &str) -> Vec<u16> {
    let c = char::from_u32(u32::from_str_radix(hex, 16).unwrap()).unwrap();
    c.encode_utf16(&mut [0; 2]).to_vec()
}

#[derive(Default)]
struct Report(BTreeMap<&'static str, (u64, Vec<String>)>);

impl Report {
    fn add(&mut self, kind: &'static str, what: impl FnOnce() -> String) {
        let e = self.0.entry(kind).or_default();
        e.0 += 1;
        if e.1.len() < 5 {
            e.1.push(what());
        }
    }
    fn print(&self) {
        for (kind, (n, first)) in &self.0 {
            println!("{kind}: {n}\n  {}", first.join("\n  "));
        }
    }
}

fn shown(t: &[u16]) -> String {
    t.iter().map(|u| format!("{u:04X}")).collect::<Vec<_>>().join(" ")
}

#[test]
#[ignore = "external vectors"]
fn line_breaks_keep_graphemes_and_text() {
    let mut ui = Ui::default();
    ui.set_measure(Some(Box::new(EmbeddedFont)));
    let (mut bad, mut choices) = (Report::default(), Report::default());
    let normal = 400.0;
    let breaking = f64::from(400 | (OW_BREAK_WORD << OWRAP_SHIFT));
    let mut rows = 0;
    for line in vectors("LineBreakTest.txt") {
        let data = line.split('#').next().unwrap().trim();
        if data.is_empty() {
            continue;
        }
        rows += 1;
        let (mut t, mut allowed) = (vec![], vec![]);
        for token in data.split_whitespace() {
            match token {
                "÷" => allowed.push(t.len() as u32),
                "×" => {}
                hex => t.extend(units(hex)),
            }
        }
        let n = t.len() as u32;
        let graphemes = lapis_edit::seg::grapheme_boundaries(&t);
        for (fk, w) in [(normal, 0.0), (breaking, 0.0), (breaking, 30.0)] {
            let mut start = 0;
            let mut steps = 0;
            while start < n {
                let l = ui.next_line(&t, start, w, 16.0, fk);
                let what = || format!("{} fk {fk} w {w} from {start}: {l:?}", shown(&t));
                if !(start <= l.end && l.end <= l.next && l.next <= n && l.next > start) {
                    bad.add("line does not advance", what);
                    break;
                }
                if t[l.end as usize..l.next as usize].iter().any(|&u| u != 32 && !is_newline(u)) {
                    bad.add("text lost between lines", what);
                }
                for cut in [l.end, l.next] {
                    if !graphemes.contains(&cut) {
                        // A space (or the line's end of spaces) before a combining mark: CSS breaks after the space.
                        if t[cut as usize - 1] == 32 {
                            choices.add("break between a space and the mark that joins it", what);
                        } else {
                            bad.add("line cuts a grapheme", what);
                        }
                    }
                }
                if fk == normal && l.next < n && !allowed.contains(&l.next) && !is_newline(t[l.next as usize - 1]) {
                    choices.add("break where UAX #14 forbids one (Lapis: spaces, CJK and its own punctuation list)", what);
                }
                start = l.next;
                steps += 1;
                assert!(steps <= n + 1);
            }
        }
        ui.text_min_content(&t, 16.0, normal);
        ui.text_lines(&t, 30.0, 16.0, breaking);
    }
    println!("LineBreakTest: {rows} strings");
    choices.print();
    bad.print();
    assert!(bad.0.is_empty());
}

fn field(t: &[u16], width: f64) -> (Ui, i64) {
    let mut ui = Ui::default();
    ui.set_measure(Some(Box::new(EmbeddedFont)));
    let root = ui.create_element(1);
    let area = ui.create_element(K_TEXTAREA as i32);
    let text = ui.create_text(t.to_vec());
    ui.insert(root, area, 0);
    ui.insert(area, text, 0);
    ui.set_field_text(area, t.to_vec()).unwrap();
    ui.set_style_value(area, 0, 1, width);
    ui.layout(root, 400.0, 400.0);
    (ui, text)
}

/// Every caret position, hit test and vertical move of a laid out field stays on grapheme boundaries.
fn walk(bad: &mut Report, t: &[u16], width: f64) {
    let (mut ui, node) = field(t, width);
    let (g, shown_units) = ui.text_geometry(node).unwrap();
    let what = |x: String| format!("{} width {width}: {x}", shown(t));
    if shown_units != t {
        bad.add("display text differs", || what(shown(&shown_units)));
        return;
    }
    let graphemes = lapis_edit::seg::grapheme_boundaries(t);
    let on = |p: u32| graphemes.contains(&p);
    for &pos in &graphemes {
        for affinity in [Affinity::Upstream, Affinity::Downstream] {
            let c = g.caret_rect(pos, affinity);
            if !(c.x.is_finite() && c.y.is_finite() && c.h > 0.0) {
                bad.add("caret rect", || what(format!("@{pos} {c:?}")));
            }
            let (hit, _) = g.closest_position(c.x, c.y + c.h / 2.0);
            if !on(hit) {
                bad.add("hit test inside a grapheme", || what(format!("@{pos} {c:?} -> {hit}")));
            }
            let back = g.caret_rect(hit, affinity);
            if (back.x - c.x).abs() > 0.5 && (g.caret_rect(hit, Affinity::Upstream).x - c.x).abs() > 0.5 && (g.caret_rect(hit, Affinity::Downstream).x - c.x).abs() > 0.5 {
                bad.add("a click on the caret moves it", || what(format!("@{pos} x {} -> {hit} x {}", c.x, back.x)));
            }
            for lines in [-1, 1] {
                let (to, _, _) = g.vertical(pos, affinity, None, lines);
                if !on(to) {
                    bad.add("vertical move inside a grapheme", || what(format!("@{pos} {lines} -> {to}")));
                }
            }
            let r = g.line_range(pos, affinity);
            let end = g.line_visual_end(pos, affinity);
            if r.start > r.end || !on(end) {
                bad.add("line range", || what(format!("@{pos} {r:?} end {end}")));
            }
        }
    }
    let len = t.len() as u32;
    for r in g.selection_rects(0..len) {
        if !(r.rect.w >= 0.0 && r.rect.w.is_finite()) {
            bad.add("selection rect", || what(format!("{r:?}")));
        }
    }
    let mut y = -5.0;
    while y < 80.0 {
        let mut x = -5.0;
        while x < width as f32 + 20.0 {
            let (hit, _) = g.closest_position(x, y);
            if !on(hit) {
                bad.add("hit test inside a grapheme", || what(format!("point {x},{y} -> {hit}")));
            }
            x += 3.0;
        }
        y += 9.0;
    }
}

#[test]
#[ignore = "external vectors"]
fn geometry_of_line_break_and_bidi_strings() {
    let mut bad = Report::default();
    let mut texts = vec![];
    for (i, line) in vectors("LineBreakTest.txt").iter().enumerate() {
        let data = line.split('#').next().unwrap().trim();
        if !data.is_empty() && i % 20 == 0 {
            texts.push(data.split_whitespace().filter(|t| *t != "÷" && *t != "×").flat_map(units).collect::<Vec<u16>>());
        }
    }
    for (i, line) in vectors("BidiCharacterTest.txt").iter().enumerate() {
        if !line.starts_with('#') && i % 100 == 0 {
            if let Some((chars, _)) = line.split_once(';') {
                texts.push(chars.split_whitespace().flat_map(units).collect());
            }
        }
    }
    for extra in ["a👨‍👩‍👧‍👦b 🇨🇳🇺🇸 e\u{301} שלום abc مرحبا 123 क्षि 한국어 中文。", "abc \u{2067}אבג def\u{2069} ghi\u{2029}אבג\u{2028}x"] {
        texts.push(extra.encode_utf16().collect());
    }
    for t in &texts {
        for width in [40.0, 400.0] {
            walk(&mut bad, t, width);
        }
    }
    println!("geometry: {} strings", texts.len());
    bad.print();
    assert!(bad.0.is_empty());
}
