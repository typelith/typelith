//! Rust unit tests for the Taffy backend: the trait implementation on Lapis's own tree, the box conventions
//! Lapis keeps (parent-relative boxes, `fixed` in window coordinates, `translate`, inline runs, `display: none`), 1/64 px
//! quantization, and incremental layout equal to a fresh layout.
use super::*;
use crate::ui::style::{SV_LINE_CLAMP, SV_TX};

// style-fields.json `props` ids used below (inline style values; mode 1 = px or an enum value).
const W: u32 = 0;
const H: u32 = 1;
const LEFT: u32 = 2;
const TOP: u32 = 3;
const POSITION: u32 = 9;
const GROW: u32 = 15;
const PAD_T: u32 = 17;
const PAD_R: u32 = 18;
const PAD_B: u32 = 19;
const PAD_L: u32 = 20;
const MAR_T: u32 = 21;
const MAR_B: u32 = 23;
const COL_GAP: u32 = 26;
const DISPLAY: u32 = 27;
const DIR: u32 = 28;
const ALIGN: u32 = 29;
const JUSTIFY: u32 = 30;
const WRAP: u32 = 32;
const CONTENT: u32 = 33;
const PX: u32 = 1;
const PCT: u32 = 2;
const VW: u32 = 4;
const CALC: u32 = 7;

fn taffy_ui() -> Ui {
    Ui::default()
}

fn el(u: &mut Ui, parent: i64) -> i64 {
    let c = u.create_element(1);
    if parent != 0 {
        u.insert(parent, c, 0);
    }
    c
}

fn text(u: &mut Ui, parent: i64, s: &str) -> i64 {
    let t = u.create_text(s.encode_utf16().collect::<Vec<_>>());
    u.insert(parent, t, 0);
    t
}

fn sv(u: &mut Ui, h: i64, prop: u32, v: f64) {
    u.set_style_value(h, prop, PX, v);
}

fn pad(u: &mut Ui, h: i64, v: f64) {
    for p in [PAD_T, PAD_R, PAD_B, PAD_L] {
        sv(u, h, p, v);
    }
}

#[test]
fn style_access_borrows_the_resolved_style() {
    let mut u = Ui::default();
    let (a, b) = (el(&mut u, 0), el(&mut u, 0));
    assert!(std::ptr::eq(u.props_at(u.index(a)), u.props_at(u.index(b))));
}

#[test]
fn quantize_to_layout_units() {
    assert_eq!(q(f32::MAX), f32::MAX);
    assert_eq!(q(16.5), 16.5);
    assert_eq!(q(100.0 / 3.0), 2133.0 / 64.0);
    assert_eq!(q(-0.3), -19.0 / 64.0);
}

#[test]
fn flex_row_grow_gap_padding() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    sv(&mut u, r, DISPLAY, 1.0);
    pad(&mut u, r, 10.0);
    sv(&mut u, r, COL_GAP, 5.0);
    let a = el(&mut u, r);
    let b = el(&mut u, r);
    let c = el(&mut u, r);
    sv(&mut u, a, W, 50.0);
    sv(&mut u, a, H, 20.0);
    sv(&mut u, b, GROW, 1.0);
    sv(&mut u, b, H, 20.0);
    sv(&mut u, c, W, 40.0);
    sv(&mut u, c, H, 20.0);
    u.layout(r, 300.0, 100.0);
    assert_eq!(u.node_box(r), [0.0, 0.0, 300.0, 100.0]);
    assert_eq!(u.node_box(a), [10.0, 10.0, 50.0, 20.0]);
    assert_eq!(u.node_box(b), [65.0, 10.0, 180.0, 20.0]);
    assert_eq!(u.node_box(c), [250.0, 10.0, 40.0, 20.0]);
    // the participating children are a Taffy-side list on the container
    assert_eq!(u.taffy.nodes[u.index(r) as usize].kids.len(), 3);
}

#[test]
fn justify_and_align() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    sv(&mut u, r, DISPLAY, 1.0);
    sv(&mut u, r, JUSTIFY, 1.0); // center
    sv(&mut u, r, ALIGN, 3.0); // end
    let a = el(&mut u, r);
    sv(&mut u, a, W, 40.0);
    sv(&mut u, a, H, 20.0);
    u.layout(r, 100.0, 50.0);
    assert_eq!(u.node_box(a), [30.0, 30.0, 40.0, 20.0]);
}

#[test]
fn thirds_are_quantized_to_one_64th() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    sv(&mut u, r, DISPLAY, 1.0);
    let kids: Vec<i64> = (0..3).map(|_| el(&mut u, r)).collect();
    for &k in &kids {
        sv(&mut u, k, GROW, 1.0);
    }
    u.layout(r, 100.0, 10.0);
    for &k in &kids {
        let b = u.node_box(k);
        assert_eq!(b[2] * 64.0, (b[2] * 64.0).round(), "width {} is not a multiple of 1/64", b[2]);
        assert!((b[2] - 100.0 / 3.0).abs() <= 1.0 / 64.0);
    }
}

#[test]
fn block_children_stretch_and_margins_collapse() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    let a = el(&mut u, r);
    let b = el(&mut u, r);
    sv(&mut u, a, H, 30.0);
    sv(&mut u, a, MAR_B, 10.0);
    sv(&mut u, b, H, 20.0);
    sv(&mut u, b, MAR_T, 15.0);
    u.layout(r, 200.0, 100.0);
    assert_eq!(u.node_box(a), [0.0, 0.0, 200.0, 30.0]);
    // CSS block layout: adjoining margins collapse to the larger one
    assert_eq!(u.node_box(b), [0.0, 45.0, 200.0, 20.0]);
}

#[test]
fn absolute_boxes_are_parent_relative_and_fixed_boxes_window_relative() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    let mid = el(&mut u, r);
    pad(&mut u, mid, 10.0);
    sv(&mut u, mid, H, 50.0);
    let inner = el(&mut u, mid);
    sv(&mut u, inner, H, 20.0);
    // absolute: the containing block is the root (no positioned ancestor); the box is relative to the tree parent `inner`
    let abs = el(&mut u, inner);
    sv(&mut u, abs, POSITION, 2.0);
    sv(&mut u, abs, LEFT, 7.0);
    sv(&mut u, abs, TOP, 3.0);
    sv(&mut u, abs, W, 10.0);
    sv(&mut u, abs, H, 10.0);
    // fixed: window coordinates whatever the parent
    let fixed = el(&mut u, inner);
    sv(&mut u, fixed, POSITION, 4.0);
    sv(&mut u, fixed, LEFT, 4.0);
    sv(&mut u, fixed, TOP, 6.0);
    sv(&mut u, fixed, W, 8.0);
    sv(&mut u, fixed, H, 8.0);
    // a relative ancestor is the containing block of an absolute descendant
    let rel = el(&mut u, r);
    sv(&mut u, rel, POSITION, 1.0);
    sv(&mut u, rel, H, 40.0);
    pad(&mut u, rel, 5.0);
    let st = el(&mut u, rel);
    sv(&mut u, st, H, 10.0);
    let abs2 = el(&mut u, st);
    sv(&mut u, abs2, POSITION, 2.0);
    sv(&mut u, abs2, LEFT, 1.0);
    sv(&mut u, abs2, TOP, 2.0);
    sv(&mut u, abs2, W, 3.0);
    sv(&mut u, abs2, H, 3.0);
    u.layout(r, 200.0, 200.0);
    assert_eq!(u.node_box(mid), [0.0, 0.0, 200.0, 50.0]);
    assert_eq!(u.node_box(inner), [10.0, 10.0, 180.0, 20.0]);
    assert_eq!(u.node_box(abs), [-3.0, -7.0, 10.0, 10.0]);
    assert_eq!(u.node_box(fixed), [4.0, 6.0, 8.0, 8.0]);
    assert_eq!(u.node_box(rel), [0.0, 50.0, 200.0, 40.0]);
    assert_eq!(u.node_box(st), [5.0, 5.0, 190.0, 10.0]);
    assert_eq!(u.node_box(abs2), [1.0 - 5.0, 2.0 - 5.0, 3.0, 3.0]);
    // the absolute-subtree marks hit testing follows
    assert_ne!(u.flags_of(u.index(inner)) & F_ABSSUB, 0);
    assert_ne!(u.flags_of(u.index(mid)) & F_ABSSUB, 0);
}

#[test]
fn translate_moves_the_box_and_the_fast_path_keeps_the_taffy_box() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    let a = el(&mut u, r);
    sv(&mut u, a, H, 10.0);
    u.set_style_value(a, SV_TX, PX, 5.0);
    u.layout(r, 100.0, 100.0);
    assert_eq!(u.node_box(a), [5.0, 0.0, 100.0, 10.0]);
    u.set_style_value(a, SV_TX, PX, 9.0);
    assert_eq!(u.node_box(a), [9.0, 0.0, 100.0, 10.0]);
    assert_eq!(u.taffy.nodes[u.index(a) as usize].bx, [9.0, 0.0, 100.0, 10.0]);
    u.layout(r, 100.0, 100.0);
    assert_eq!(u.node_box(a), [9.0, 0.0, 100.0, 10.0]);
}

#[test]
fn translating_back_restores_the_fractional_layout_origin() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    let a = el(&mut u, r);
    sv(&mut u, r, PAD_L, 0.25);
    sv(&mut u, a, H, 10.0);
    sv(&mut u, a, SV_TX, 0.5);
    u.layout(r, 100.0, 100.0);
    let before = u.node_box(a);
    assert_eq!(before[0], 0.75);
    sv(&mut u, a, SV_TX, 8388608.0);
    sv(&mut u, a, SV_TX, 0.5);
    assert_eq!(u.node_box(a), before);
    u.taffy.verify = true;
    u.layout(r, 100.0, 100.0);
    assert_eq!(u.node_box(a), before);
}

#[test]
fn text_leaf_wraps_and_inline_runs_share_the_head_box() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    // headless measurement: 0.6 em per code unit, 16 px font → 9.6 px; line height 24
    let t = text(&mut u, r, "hello world");
    u.layout(r, 100.0, 100.0);
    assert_eq!(u.node_box(t), [0.0, 0.0, 100.0, 48.0]);
    assert_eq!(u.extent(t)[1], 48.0);
    // two adjacent text nodes are one run: the follower is not a Taffy child and copies the head's box
    let row = el(&mut u, r);
    sv(&mut u, row, DISPLAY, 1.0);
    let h1 = u.create_text("ab".encode_utf16().collect::<Vec<_>>());
    let h2 = u.create_text("cd".encode_utf16().collect::<Vec<_>>());
    u.insert(row, h1, 0);
    u.insert(row, h2, 0);
    u.layout(r, 100.0, 100.0);
    assert_eq!(u.taffy.nodes[u.index(row) as usize].kids, vec![u.index(h1)]);
    assert_eq!(u.node_box(h1), u.node_box(h2));
    assert_eq!(u.node_box(h1)[2], q((4.0 * 9.6) as f32) as f64);
    assert_eq!(u.font_key(h2), u.font_key(h1));
}

#[test]
fn line_clamp_limits_the_text_height() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    let p = el(&mut u, r);
    let t = text(&mut u, p, "aa bb cc dd ee ff gg");
    sv(&mut u, p, W, 30.0);
    u.layout(r, 200.0, 200.0);
    let full = u.node_box(t)[3];
    assert!(full > 48.0);
    u.set_style_value(p, SV_LINE_CLAMP, PX, 2.0);
    u.layout(r, 200.0, 200.0);
    assert_eq!(u.node_box(t)[3], 48.0);
}

#[test]
fn display_none_is_skipped_and_zeroed() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    sv(&mut u, r, DISPLAY, 1.0);
    let a = el(&mut u, r);
    let b = el(&mut u, r);
    let inside = el(&mut u, b);
    sv(&mut u, a, W, 30.0);
    sv(&mut u, b, W, 40.0);
    sv(&mut u, inside, H, 7.0);
    u.layout(r, 100.0, 50.0);
    assert_eq!(u.node_box(b), [30.0, 0.0, 40.0, 50.0]);
    let kept = u.node_box(inside);
    sv(&mut u, b, DISPLAY, 2.0);
    u.layout(r, 100.0, 50.0);
    assert_eq!(u.node_box(b), [0.0, 0.0, 0.0, 0.0]);
    assert_eq!(u.taffy.nodes[u.index(r) as usize].kids, vec![u.index(a)]);
    // the hidden subtree keeps its last boxes (it is not laid out)
    assert_eq!(u.node_box(inside), kept);
}

#[test]
fn viewport_units_percent_and_calc() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    let a = el(&mut u, r);
    u.set_style_value(a, W, VW, 50.0);
    sv(&mut u, a, H, 10.0);
    let k = u.add_calc(4.0, 0.5, 0.0, 0.0, 0.0);
    let b = el(&mut u, r);
    u.set_style_value(b, W, CALC, k as f64);
    sv(&mut u, b, H, 10.0);
    // calc without a percentage term is definite even against an indefinite basis (a height in an auto-height block)
    let k2 = u.add_calc(3.0, 0.0, 0.1, 0.0, 0.0);
    let c = el(&mut u, r);
    u.set_style_value(c, H, CALC, k2 as f64);
    let d = el(&mut u, r);
    u.set_style_value(d, W, PCT, 25.0);
    sv(&mut u, d, H, 1.0);
    u.layout(r, 200.0, 100.0);
    assert_eq!(u.node_box(a)[2], 100.0);
    assert_eq!(u.node_box(b)[2], 104.0);
    assert_eq!(u.node_box(c)[3], 23.0);
    assert_eq!(u.node_box(d)[2], 50.0);
    // a viewport change re-resolves vw
    u.layout(r, 300.0, 100.0);
    assert_eq!(u.node_box(a)[2], 150.0);
    assert_eq!(u.node_box(c)[3], 33.0);
    assert_eq!(u.node_box(d)[2], 75.0);
}

#[test]
fn unchanged_layout_computes_nothing() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    sv(&mut u, r, DISPLAY, 1.0);
    let a = el(&mut u, r);
    text(&mut u, a, "some words here");
    let b = el(&mut u, r);
    sv(&mut u, b, GROW, 1.0);
    u.layout(r, 200.0, 100.0);
    let n = u.computations;
    assert!(n > 0);
    u.clear_dirty();
    u.layout(r, 200.0, 100.0);
    assert_eq!(u.computations, n);
    assert!(u.dirty().is_empty());
    sv(&mut u, b, PAD_L, 3.0);
    u.layout(r, 200.0, 100.0);
    assert!(u.computations > n);
}

#[test]
fn incremental_layout_matches_fresh_boxes() {
    fn build(u: &mut Ui) -> Vec<i64> {
        let r = el(u, 0);
        let a = el(u, r);
        sv(u, a, H, 30.0);
        sv(u, a, MAR_B, 10.0);
        let b = el(u, r);
        sv(u, b, H, 20.0);
        sv(u, b, MAR_T, 15.0);
        let t = text(u, b, "hello there");
        vec![r, a, b, t]
    }
    let mut ui = Ui::default();
    ui.taffy.verify = true;
    let hs = build(&mut ui);
    ui.layout(hs[0], 200.0, 100.0);
    assert_eq!(ui.node_box(hs[2])[1], 45.0);
    ui.layout(hs[0], 200.0, 100.0);
    assert_eq!(ui.node_box(hs[2])[1], 45.0);
}

#[derive(Clone)]
struct Spec {
    parent: usize,
    text: Option<String>,
    props: Vec<(u32, u32, f64)>,
}

fn build_specs(u: &mut Ui, specs: &[Spec]) -> Vec<i64> {
    let mut hs: Vec<i64> = Vec::new();
    for (k, s) in specs.iter().enumerate() {
        let h = match &s.text {
            Some(t) => u.create_text(t.encode_utf16().collect::<Vec<_>>()),
            None => u.create_element(1),
        };
        if k > 0 {
            u.insert(hs[s.parent], h, 0);
        }
        for &(p, m, v) in &s.props {
            u.set_style_value(h, p, m, v);
        }
        hs.push(h);
    }
    hs
}

struct Rng(u64);
impl Rng {
    fn next(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % n
    }
    fn prop(&mut self) -> (u32, u32, f64) {
        match self.next(17) {
            0 => (DISPLAY, PX, [0.0, 1.0, 1.0, 2.0][self.next(4) as usize]),
            1 => (DIR, PX, self.next(2) as f64),
            2 => (WRAP, PX, self.next(2) as f64),
            3 => (GROW, PX, self.next(3) as f64),
            4 => (W, PX, (10 + self.next(90)) as f64),
            5 => (H, PX, (5 + self.next(40)) as f64),
            6 => (PAD_L, PX, self.next(8) as f64),
            7 => (PAD_T, PX, self.next(8) as f64),
            8 => (MAR_T, PX, self.next(10) as f64),
            9 => (COL_GAP, PX, self.next(6) as f64),
            10 => (ALIGN, PX, self.next(5) as f64),
            11 => (JUSTIFY, PX, self.next(6) as f64),
            12 => (POSITION, PX, [0.0, 1.0, 2.0, 4.0][self.next(4) as usize]),
            13 => (LEFT, PX, self.next(20) as f64),
            14 => (W, PCT, (10 + self.next(90)) as f64),
            15 => (SV_TX, PX, self.next(5) as f64),
            _ => (SV_LINE_CLAMP, PX, self.next(3) as f64),
        }
    }
}

/// Random trees and random edits: every incremental Taffy layout equals a fresh layout (LITH_UI_DEBUG=layout-verify panics on
/// a difference) and equals the layout of the same tree built from scratch in a new session (the layout-random guarantee).
#[test]
fn incremental_equals_fresh_on_random_edits() {
    // the tree as the edits left it: the live nodes under their parents, in order
    fn fresh_tree(u: &mut Ui, specs: &[Spec], kids: &[Vec<usize>], k: usize, out: &mut [i64]) {
        let h = match &specs[k].text {
            Some(t) => u.create_text(t.encode_utf16().collect::<Vec<_>>()),
            None => u.create_element(1),
        };
        for &(p, m, v) in &specs[k].props {
            u.set_style_value(h, p, m, v);
        }
        out[k] = h;
        for &c in &kids[k] {
            fresh_tree(u, specs, kids, c, out);
            u.insert(h, out[c], 0);
        }
    }
    let words = ["a", "hello", "", "wide text", "hello world foo bar", "a b c d e f g"];
    let mut rng = Rng(0x9e37_79b9);
    for tree in 0..40 {
        let n = 3 + rng.next(25) as usize;
        let mut specs: Vec<Spec> = Vec::new();
        for k in 0..n {
            let parent = if k == 0 { 0 } else { rng.next(k as u64) as usize };
            // a text node never has children
            let parent = if specs.get(parent).is_some_and(|s| s.text.is_some()) { 0 } else { parent };
            let text = (k > 0 && rng.next(3) == 0).then(|| words[rng.next(words.len() as u64) as usize].to_string());
            let mut props = Vec::new();
            if text.is_none() {
                for _ in 0..rng.next(4) {
                    props.push(rng.prop());
                }
            }
            specs.push(Spec { parent, text, props });
        }
        let mut u = taffy_ui();
        u.taffy.verify = true;
        let mut hs = build_specs(&mut u, &specs);
        let (mut w, mut h) = (300.0, 200.0);
        u.layout(hs[0], w, h);
        let mut kids: Vec<Vec<usize>> = vec![Vec::new(); n];
        for k in 1..n {
            kids[specs[k].parent].push(k);
        }
        let mut live = vec![true; n];
        for step in 0..30 {
            let k = rng.next(specs.len() as u64) as usize;
            if !live[k] {
                continue;
            }
            match rng.next(7) {
                // removed with its subtree
                5 if k > 0 => {
                    u.remove(hs[k]);
                    kids[specs[k].parent].retain(|&c| c != k);
                    let mut gone = vec![k];
                    while let Some(x) = gone.pop() {
                        live[x] = false;
                        gone.extend_from_slice(&kids[x]);
                    }
                }
                // moved under another element, before one of its children or at the end
                6 if k > 0 => {
                    let p = rng.next(specs.len() as u64) as usize;
                    let mut a = p;
                    while a != 0 && a != k {
                        a = specs[a].parent;
                    }
                    if !live[p] || specs[p].text.is_some() || a == k {
                        continue;
                    }
                    kids[specs[k].parent].retain(|&c| c != k);
                    let at = rng.next(kids[p].len() as u64 + 1) as usize;
                    u.insert(hs[p], hs[k], kids[p].get(at).map_or(0, |&b| hs[b]));
                    kids[p].insert(at, k);
                    specs[k].parent = p;
                }
                // a node added after the first layout (its side-table row does not exist yet)
                4 if specs[k].text.is_none() => {
                    let text = (rng.next(2) == 0).then(|| words[rng.next(words.len() as u64) as usize].to_string());
                    let c = match &text {
                        Some(t) => u.create_text(t.encode_utf16().collect::<Vec<_>>()),
                        None => u.create_element(1),
                    };
                    u.insert(hs[k], c, 0);
                    kids[k].push(specs.len());
                    kids.push(Vec::new());
                    live.push(true);
                    specs.push(Spec { parent: k, text, props: Vec::new() });
                    hs.push(c);
                }
                0 if specs[k].text.is_some() => {
                    let t = words[rng.next(words.len() as u64) as usize].to_string();
                    u.set_text(hs[k], t.encode_utf16().collect::<Vec<_>>());
                    specs[k].text = Some(t);
                }
                1 => {
                    w = (100 + rng.next(400)) as f64;
                    h = (100 + rng.next(300)) as f64;
                }
                _ if specs[k].text.is_none() => {
                    let p = rng.prop();
                    u.set_style_value(hs[k], p.0, p.1, p.2);
                    specs[k].props.push(p);
                }
                _ => {}
            }
            u.layout(hs[0], w, h);
            let mut fresh = taffy_ui();
            let mut fh = vec![0; specs.len()];
            fresh_tree(&mut fresh, &specs, &kids, 0, &mut fh);
            fresh.layout(fh[0], w, h);
            for ((a, b), _) in hs.iter().zip(&fh).zip(&live).filter(|(_, live)| **live) {
                // nodes under a display: none ancestor keep stale boxes by design
                let mut x = u.parent(*a);
                let mut hidden = false;
                while x != 0 {
                    hidden |= u.style(x).display as u32 == DISPLAY_NONE;
                    x = u.parent(x);
                }
                if hidden {
                    continue;
                }
                assert_eq!(u.node_box(*a), fresh.node_box(*b), "tree {tree} step {step}: box of node {a}");
                assert_eq!(u.extent(*a), fresh.extent(*b), "tree {tree} step {step}: extent of node {a}");
            }
        }
    }
}

/// w-max / w-min / w-fit around wrapping text (layout-units): fit-content is min(max-content, max(min-content, available)),
/// not the widest wrapped line, and a width that is exactly the text's own width does not wrap after its f32 round trip.
#[test]
fn intrinsic_widths_of_text() {
    const FIT: u32 = 9;
    const MIN: u32 = 10;
    const MAX: u32 = 11;
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    sv(&mut u, r, DISPLAY, 1.0);
    sv(&mut u, r, DIR, 1.0);
    sv(&mut u, r, ALIGN, 1.0);
    let boxed = |u: &mut Ui, mode: u32| {
        let c = el(u, r);
        u.set_style_value(c, W, mode, 0.0);
        text(u, c, "hello world foo bar"); // 19 × 9.6 = 182.4; longest word 48
        c
    };
    let max = boxed(&mut u, MAX);
    let min = boxed(&mut u, MIN);
    let fit = boxed(&mut u, FIT);
    u.layout(r, 100.0, 400.0);
    assert_eq!(u.node_box(max), [0.0, 0.0, q(182.4) as f64, 24.0]);
    assert_eq!(u.node_box(min), [0.0, 24.0, 48.0, 96.0]);
    assert_eq!(u.node_box(fit), [0.0, 120.0, 100.0, 72.0]);
}

/// A text run in a zero-width block wraps at every break opportunity (the stretched width, not fit-content), as in CSS.
#[test]
fn stretched_text_wraps_at_the_box_width() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    sv(&mut u, r, DISPLAY, 1.0);
    sv(&mut u, r, DIR, 1.0);
    let b = el(&mut u, r);
    sv(&mut u, b, W, 0.0);
    let t = text(&mut u, b, "你好。世界"); // four lines: the full stop never starts one
    u.layout(r, 300.0, 400.0);
    assert_eq!(u.node_box(t), [0.0, 0.0, 0.0, 96.0]);
    assert_eq!(u.extent(t), [q(19.2) as f64, 96.0]);
}

/// `flex-1` (basis 0%) items share the free space from a 0 content box: an item's padding and border come on top
/// (CSS Flexbox §9.2: the flex base size is the inner size), so a bordered item is wider, as in Chrome.
#[test]
fn zero_basis_items_add_their_border() {
    let mut u = taffy_ui();
    let row = el(&mut u, 0);
    sv(&mut u, row, DISPLAY, 1.0);
    sv(&mut u, row, COL_GAP, 10.0);
    let mut ks = vec![];
    for k in 0..4 {
        let c = el(&mut u, row);
        sv(&mut u, c, GROW, 1.0);
        u.set_style_value(c, 14, PCT, 0.0);
        if k == 3 {
            sv(&mut u, c, 39, 2.0); // border-2
        }
        ks.push(c);
    }
    u.layout(row, 366.0, 50.0);
    let w: Vec<f64> = ks.iter().map(|&k| u.node_box(k)[2]).collect();
    assert_eq!(w, [83.0, 83.0, 83.0, 87.0]);
}

/// Percentage paddings are kept for paint (`pad_at`: an image's object-fit rect, an icon's size), resolved against the
/// containing block's width, including after an incremental viewport change.
#[test]
fn percentage_paddings_are_kept_for_paint() {
    for verify in [false, true] {
        let mut u = Ui::default();
        u.taffy.verify = verify;
        let r = el(&mut u, 0);
        let c = el(&mut u, r);
        sv(&mut u, c, W, 100.0);
        for (p, v) in [(PAD_T, 5.0), (PAD_R, 10.0), (PAD_B, 2.5), (PAD_L, 1.0)] {
            u.set_style_value(c, p, PCT, v);
        }
        u.layout(r, 400.0, 300.0);
        let i = u.index(c);
        let pads: Vec<f64> = (0..4).map(|k| u.pad_at(i, k)).collect();
        assert_eq!(pads, [20.0, 40.0, 10.0, 4.0], "verify={verify}");
        u.layout(r, 200.0, 300.0);
        let pads: Vec<f64> = (0..4).map(|k| u.pad_at(i, k)).collect();
        assert_eq!(pads, [10.0, 20.0, 5.0, 2.0], "verify={verify} after a resize");
    }
}

#[test]
fn the_text_of_a_one_line_field_is_in_the_middle_of_its_content_box() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    // A field, one too low for its text, one with its own align-content (flex-start), and a text area.
    let boxes = [(7, 40.0, 0.0, 14.0), (7, 10.0, 0.0, 0.0), (7, 40.0, 1.0, 0.0), (8, 40.0, 0.0, 0.0)].map(|(kind, height, content, top)| {
        let field = u.create_element(kind);
        u.insert(r, field, 0);
        sv(&mut u, field, H, height);
        if content != 0.0 { sv(&mut u, field, CONTENT, content); }
        let line = el(&mut u, field);
        sv(&mut u, line, H, 12.0);
        (line, top)
    });
    u.layout(r, 200.0, 300.0);
    for (line, top) in boxes {
        assert_eq!(u.node_box(line)[1], top);
    }
}

const OVERFLOW_X: u32 = 34;
const OVERFLOW_Y: u32 = 35;

fn boxed_at(u: &mut Ui, parent: i64, values: &[(u32, f64)]) -> i64 {
    let c = el(u, parent);
    for &(prop, v) in values {
        sv(u, c, prop, v);
    }
    c
}

/// 13-38: as in CSS, a scroller reaches what shows outside the boxes in it, and the absolute boxes it is the containing
/// block of; not what a box on the way clips.
#[test]
fn a_scroll_extent_reaches_nested_overflow_and_absolute_boxes() {
    type Case = (&'static str, &'static [(u32, f64)], &'static [(u32, f64)], &'static [(u32, f64)], [f64; 2]);
    const SCROLL: &[(u32, f64)] = &[(W, 100.0), (H, 40.0), (OVERFLOW_Y, 1.0)];
    const RELATIVE: &[(u32, f64)] = &[(W, 100.0), (H, 40.0), (OVERFLOW_Y, 1.0), (POSITION, 1.0)];
    const BELOW: &[(u32, f64)] = &[(POSITION, 2.0), (TOP, 300.0), (W, 10.0), (H, 20.0)];
    let cases: [Case; 5] = [
        ("a wide child of a stretched box", SCROLL, &[], &[(W, 400.0), (H, 10.0)], [400.0, 40.0]),
        ("a tall child of a box as high as the scroller", SCROLL, &[(H, 40.0)], &[(H, 400.0)], [100.0, 400.0]),
        ("an absolute box below a static one", RELATIVE, &[], BELOW, [100.0, 320.0]),
        ("a box that clips", SCROLL, &[(H, 20.0), (OVERFLOW_Y, 2.0), (OVERFLOW_X, 2.0)], &[(H, 400.0)], [100.0, 40.0]),
        ("an absolute box placed against a block above the scroller", SCROLL, &[], BELOW, [100.0, 40.0]),
    ];
    for (name, scroller, middle, inner, extent) in cases {
        let mut u = taffy_ui();
        let r = el(&mut u, 0);
        let s = boxed_at(&mut u, r, scroller);
        let m = boxed_at(&mut u, s, middle);
        boxed_at(&mut u, m, inner);
        u.layout(r, 500.0, 500.0);
        assert_eq!(u.extent(s), extent, "{name}");
    }
}

/// 13-12, 13-13, 13-14.
#[test]
fn content_outside_its_parent_is_hit_and_an_empty_text_makes_no_box() {
    let mut u = taffy_ui();
    let r = el(&mut u, 0);
    let low = boxed_at(&mut u, r, &[(H, 0.0)]);
    let out = boxed_at(&mut u, low, &[(H, 20.0), (W, 50.0)]);
    let still = boxed_at(&mut u, r, &[(H, 20.0), (W, 50.0), (MAR_T, 40.0)]);
    let moved = boxed_at(&mut u, still, &[(H, 10.0), (W, 10.0), (SV_TX, 1.0)]);
    u.layout(r, 200.0, 300.0);
    assert_eq!(u.hit_test(r, 5.0, 5.0), out, "beyond a parent of no height");
    // moved by the style's fast path, without a layout
    sv(&mut u, moved, SV_TX, 100.0);
    assert_eq!(u.hit_test(r, 105.0, 45.0), moved, "translated out of its parent");

    // an absolute box in a translated static box moves with it, however the layout came about
    let shifted = boxed_at(&mut u, r, &[(SV_TX, 40.0), (H, 10.0)]);
    let pinned = boxed_at(&mut u, shifted, &[(POSITION, 2.0), (LEFT, 0.0), (W, 10.0), (H, 10.0)]);
    u.layout(r, 200.0, 300.0);
    assert_eq!(u.node_box(pinned)[0], 0.0);

    let col = boxed_at(&mut u, r, &[(DISPLAY, 1.0), (DIR, 1.0)]);
    sv(&mut u, col, 25, 8.0);
    boxed_at(&mut u, col, &[(H, 10.0)]);
    let empty = text(&mut u, col, "");
    let last = boxed_at(&mut u, col, &[(H, 10.0)]);
    u.layout(r, 200.0, 300.0);
    assert_eq!((u.node_box(last)[1], u.node_box(empty)[3]), (18.0, 0.0));
    for (s, y) in [("x", 50.0), ("", 18.0)] {
        u.set_text(empty, s.encode_utf16().collect::<Vec<_>>());
        u.layout(r, 200.0, 300.0);
        assert_eq!(u.node_box(last)[1], y, "text {s:?}");
    }
}
