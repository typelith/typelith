//! Inline rich text: paragraphs made of styled spans.
//!
//! A paragraph owner is an outermost `Text` (kind 2, `display` block). Its content — text nodes, nested `Text` and `<Link>`
//! (inline spans) and any other element (an inline component) — is flattened in document order into one
//! item list: text items (a text node's slice of the paragraph text, with its own font), span open / close (the
//! span's left / right margin + padding, taking part in line breaking), breaks (a forced line break, `\n` in the paragraph
//! text) and atomic items (an inline component: U+FFFC in the paragraph text, one unbreakable unit sized by the layout
//! backend, `AtomSizes`).
//! The paragraph text is white-space collapsed across items (CSS Text 3), so `a ` + ` b` keeps one space.
//!
//! The owner is a Taffy leaf (`taffy/para.rs`). A paragraph with no spans and no breaks (a uniform paragraph) is measured,
//! painted and hit-tested exactly as before (the same line breaker over the same width function); a rich paragraph
//! goes through `Para` here: the item-aware width (`Para::width`), the same greedy line breaker (`next_line_by`), CSS 2.1
//! CSS 2.1 §10.8 line boxes (`Para::line_box`) and the final layout table `ParaLayout` (pieces, per-line fragment rects, the
//! ellipsis) that painting (`paint.rs`), hit testing and the text geometry read.
//!
//! Text nodes and spans of a rich paragraph get the owner's content box as their box: every glyph, fragment
//! rect and decoration line is in paragraph-local coordinates (the owner's content box origin).
use super::style::*;
use super::text_layout::is_newline;
use super::tree::*;
use std::sync::Arc;

pub(crate) mod paint;
#[cfg(test)]
mod tests;

/// Element kind of `Text` (and of an inline span).
pub(crate) const K_TEXT_EL: u32 = 2;

/// The paragraph text of an inline component (U+FFFC, OBJECT REPLACEMENT CHARACTER).
pub(crate) const OBJ: u16 = 0xfffc;

/// `verticalAlign` values (field `verticalAlign`; `VA_LEN` takes `verticalAlignLen`, px up).
#[allow(dead_code)]
pub(crate) const VA_BASELINE: u8 = 0;
pub(crate) const VA_SUB: u8 = 1;
pub(crate) const VA_SUPER: u8 = 2;
pub(crate) const VA_TOP: u8 = 3;
pub(crate) const VA_MIDDLE: u8 = 4;
pub(crate) const VA_BOTTOM: u8 = 5;
pub(crate) const VA_TEXT_TOP: u8 = 6;
pub(crate) const VA_TEXT_BOTTOM: u8 = 7;
pub(crate) const VA_LEN: u8 = 8;

/// One inline box: the root inline box (the owner, index 0) or a span.
#[derive(Clone, Debug)]
pub(crate) struct IBox {
    pub node: u32,
    /// Parent box index (the root's is 0).
    pub parent: u32,
    /// The box's own font (fs, lh, fk) and its font id.
    pub font: [f64; 3],
    pub fid: u32,
    /// The font the node inherits (its parent box's own font id; a span's `Node::font`).
    pub inh: u32,
    pub asc: f32,
    pub desc: f32,
    /// Horizontal margin and padding (taking part in layout) and vertical padding (background only).
    pub mar_l: f32,
    pub mar_r: f32,
    pub pad_l: f32,
    pub pad_r: f32,
    pub pad_t: f32,
    pub pad_b: f32,
    pub valign: u8,
    pub valign_len: f32,
    /// Paragraph offsets of the box's start and end (the root: 0 and the text length).
    pub open: u32,
    pub close: u32,
}

impl IBox {
    fn half_leading(&self) -> f32 {
        (self.font[1] as f32 - (self.asc + self.desc)) / 2.0
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Item {
    /// A text node's slice `[s, e)` of the paragraph text, inside box `bx`.
    Text { node: u32, s: u32, e: u32, bx: u32 },
    Open(u32),
    Close(u32),
    /// An inline component: the paragraph text has U+FFFC at `at`; `k` indexes `Para::atoms`.
    Atomic { node: u32, at: u32, k: u32 },
}

/// An inline component of a paragraph: its node, offset, parent inline box and `vertical-align`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Atom {
    pub node: u32,
    pub at: u32,
    pub parent: u32,
    pub valign: u8,
    pub valign_len: f32,
}

/// An inline component's measured size: the border box, the margins [top, right, bottom, left] and the
/// inline baseline from the top of the margin box.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct AtomSize {
    pub w: f32,
    pub h: f32,
    pub mar: [f32; 4],
    pub base: f32,
}

impl AtomSize {
    /// The margin box width (what the component takes on its line).
    #[inline]
    pub(crate) fn outer_w(&self) -> f32 {
        self.mar[3] + self.w + self.mar[1]
    }
    #[inline]
    pub(crate) fn outer_h(&self) -> f32 {
        self.mar[0] + self.h + self.mar[2]
    }
}

/// The sizes of a paragraph's inline components for one measurement (they depend on the percentage basis and on the
/// sizing mode, not on the line they land on), with the prefix sums the width function reads.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct AtomSizes {
    pub list: Vec<AtomSize>,
    /// `prefix[p]`: the margin-box widths of the components at offsets below p (empty when there are none).
    prefix: Vec<f32>,
}

impl AtomSizes {
    pub(crate) fn new(para: &Para, list: Vec<AtomSize>) -> AtomSizes {
        if para.atoms.is_empty() {
            return AtomSizes { list, prefix: vec![] };
        }
        let n = para.units.len();
        let mut at = vec![0.0f32; n + 1];
        for (a, s) in para.atoms.iter().zip(&list) {
            at[a.at as usize] += s.outer_w();
        }
        let mut prefix = vec![0.0f32; n + 2];
        for p in 0..=n {
            prefix[p + 1] = prefix[p] + at[p];
        }
        AtomSizes { list, prefix }
    }
    /// The components' widths at offsets in `[a, b)`.
    #[inline]
    fn span(&self, a: u32, b: u32) -> f32 {
        if self.prefix.is_empty() {
            0.0
        } else {
            self.prefix[b as usize] - self.prefix[a as usize]
        }
    }
}

/// Where an inline component landed, paragraph-local: its border box, or clipped (after the last `line-clamp` line,
/// or cut by the ellipsis: no box, not painted, not hit, not focusable).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct AtomPlace {
    pub node: u32,
    pub line: u32,
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    pub clipped: bool,
}

/// A shaping run: adjacent text items with the same face, size and tracking.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Run {
    pub s: u32,
    pub e: u32,
    pub fs: f64,
    pub fk: f64,
}

/// A paragraph's width-independent preparation: flattened items, collapsed text, boxes, shaping runs, edges.
#[derive(Debug)]
pub(crate) struct Para {
    pub owner: u32,
    pub units: Vec<u16>,
    pub items: Vec<Item>,
    pub boxes: Vec<IBox>,
    pub runs: Vec<Run>,
    /// Inline components in document order (`Item::Atomic::k`).
    pub atoms: Vec<Atom>,
    /// Prefix sums of the edge widths: `opens[p]` = the open edges at offsets below p, `closes[p]` the close edges below p.
    opens: Vec<f32>,
    closes: Vec<f32>,
    /// The owner's own font key (paragraph-level bits: white-space, wrapping, alignment, clamp).
    pub fk: f64,
    /// Spans: painted, hit-tested and measured through this module (else the uniform path).
    pub rich: bool,
}

/// Horizontal / vertical edges of a span (resolved by the layout backend).
#[derive(Clone, Copy, Default)]
pub(crate) struct Edges {
    pub mar_l: f32,
    pub mar_r: f32,
    pub pad_l: f32,
    pub pad_r: f32,
    pub pad_t: f32,
    pub pad_b: f32,
}

/// One line of a rich paragraph: `[start, end)` is drawn (trailing spaces hang), `next` starts the next line.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Line {
    pub start: u32,
    pub end: u32,
    pub next: u32,
    pub width: f32,
    pub top: f32,
    pub height: f32,
    /// Baseline of the root inline box, from the line top.
    pub base: f32,
    /// `text-align` offset.
    pub x: f32,
}

/// A text item's slice on one line (`pieces`): glyphs `[s, e)` from `x`, baseline at `y`, inside box `bx`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Piece {
    pub node: u32,
    pub bx: u32,
    pub line: u32,
    pub s: u32,
    pub e: u32,
    pub run: u32,
    pub x: f32,
    pub w: f32,
    pub y: f32,
}

/// A box's slice on one line (`FragRect`): background range `[x0, x1)` (padding included, margins not), text
/// extent `[tx0, tx1)` (for decorations; empty when the box has no text on the line), baseline, content area top / bottom.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Frag {
    pub bx: u32,
    pub node: u32,
    pub line: u32,
    pub x0: f32,
    pub x1: f32,
    pub tx0: f32,
    pub tx1: f32,
    pub base: f32,
    pub top: f32,
    pub bottom: f32,
    pub first: bool,
    pub last: bool,
}

/// The final layout of a rich paragraph, in paragraph-local coordinates.
#[derive(Debug)]
pub(crate) struct ParaLayout {
    pub owner: u32,
    pub units: Vec<u16>,
    pub boxes: Vec<IBox>,
    pub runs: Vec<Run>,
    pub items: Vec<Item>,
    pub width: f32,
    pub height: f32,
    pub lines: Vec<Line>,
    pub pieces: Vec<Piece>,
    pub frags: Vec<Frag>,
    /// `line-clamp` / `truncate`: the ellipsis (x, baseline y), drawn in the owner's font and color.
    pub ellipsis: Option<[f32; 2]>,
    /// Inline components (one per `Para::atoms`, same order).
    pub atoms: Vec<AtomPlace>,
    /// Generation-stamped handles of nodes present when this layout was stored.
    pub handles: std::collections::HashMap<u32, i64>,
    /// The content box origin in the owner's box (padding + border): paragraph-local → the owner's group coordinates.
    pub origin: [f32; 2],
}

impl ParaLayout {
    /// The fragment rects of node `n` (a span: one per line it is on; a text node: one per piece, its parent box's content
    /// area), in paragraph-local coordinates [x, y, w, h].
    pub(crate) fn rects_of(&self, n: u32) -> Vec<[f32; 4]> {
        let mut out = vec![];
        for f in &self.frags {
            if f.node == n && f.bx != 0 {
                let b = &self.boxes[f.bx as usize];
                out.push([f.x0, f.top - b.pad_t, f.x1 - f.x0, f.bottom - f.top + b.pad_t + b.pad_b]);
            }
        }
        for p in &self.pieces {
            if p.node == n {
                let b = &self.boxes[p.bx as usize];
                out.push([p.x, p.y - b.asc, p.w, b.asc + b.desc]);
            }
        }
        out
    }

    /// The node under a point (`para_pick`), paragraph-local: the last-painted fragment containing it — a text node's
    /// piece (its parent box's content area) or a span's rect (padding included). None: the owner itself.
    pub(crate) fn pick(&self, point: impl Fn(u32) -> Option<[f64; 2]>) -> Option<u32> {
        let inside = |node, r: [f32; 4]| {
            let Some([x, y]) = point(node) else { return false };
            let r = r.map(f64::from);
            x >= r[0] && y >= r[1] && x < r[0] + r[2] && y < r[1] + r[3]
        };
        // paint order: a span's background is under its own text (pieces after the frags that contain them)
        for p in self.pieces.iter().rev() {
            let b = &self.boxes[p.bx as usize];
            if inside(p.node, [p.x, p.y - b.asc, p.w, b.asc + b.desc]) {
                return Some(p.node);
            }
        }
        for f in self.frags.iter().rev() {
            if f.bx == 0 {
                continue;
            }
            let b = &self.boxes[f.bx as usize];
            if inside(f.node, [f.x0, f.top - b.pad_t, f.x1 - f.x0, f.bottom - f.top + b.pad_t + b.pad_b]) {
                return Some(f.node);
            }
        }
        None
    }
}

// A greedy line probes many right endpoints from one left edge. Prefixes
// restart there so each f32 addition rounds exactly as in a fresh scan.
#[derive(Default)]
struct LineWidths {
    runs: Vec<(Option<super::tree::RunMeasure>, f32)>,
    start: u32,
    completed: usize,
    #[cfg(test)]
    visits: usize,
}

impl LineWidths {
    fn new(count: usize) -> Self {
        Self { runs: (0..count).map(|_| (None, 0.)).collect(), ..Self::default() }
    }
}

impl Para {
    /// Width of the paragraph text `[a, b)`: glyph advances of each shaping run in its own font, the inline
    /// components' margin boxes (`az`), plus the open edges at offsets in `[a, b)` (a span's left margin and padding stick
    /// to the text after them) and the close edges at offsets in `(a, b]` (the right ones stick to the text before them).
    pub(crate) fn width(&self, ui: &mut Ui, az: &AtomSizes, a: u32, b: u32) -> f32 {
        self.width_with(ui, az, a, b, &mut LineWidths::default())
    }

    fn width_with(&self, ui: &mut Ui, az: &AtomSizes, a: u32, b: u32, cache: &mut LineWidths) -> f32 {
        if b <= a {
            return 0.0;
        }
        self.glyphs_with(ui, a, b, cache) + az.span(a, b) + (self.opens[b as usize] - self.opens[a as usize]) + (self.closes[b as usize + 1] - self.closes[a as usize + 1])
    }

    /// Glyph advances (with letter-spacing) of `[a, b)` only.
    fn glyphs_with(&self, ui: &mut Ui, a: u32, b: u32, cache: &mut LineWidths) -> f32 {
        let mut w = 0.0;
        let first = self.runs.partition_point(|r| r.e <= a);
        if cache.start != a {
            cache.start = a;
            cache.completed = 0;
        }
        let mut resume = first;
        if first < cache.completed {
            resume += self.runs[first..cache.completed].partition_point(|r| r.e <= b);
            if resume > first { w = cache.runs[resume - 1].1; }
        }
        for (index, r) in self.runs.iter().enumerate().skip(resume) {
            if r.s >= b { break; }
            let t = &self.units[r.s as usize..r.e as usize];
            let (lo, hi) = (a.max(r.s) - r.s, b.min(r.e) - r.s);
            #[cfg(test)]
            { cache.visits += 1; }
            if let Some((slot, prefix)) = cache.runs.get_mut(index) {
                w += slot.get_or_insert_with(|| ui.measure_run(t, r.fs, r.fk)).width(ui, t, lo, hi, r.fs, r.fk) as f32;
                if r.e <= b {
                    *prefix = w;
                    cache.completed = index + 1;
                }
            } else {
                w += ui.run_width(t, lo, hi, r.fs, r.fk) as f32;
            }
        }
        w
    }

    /// The paragraph-level font key the breaker reads; a `nowrap` paragraph with forced breaks keeps them (CSS: `<br>`
    /// breaks a `white-space: nowrap` line), which the breaker gets as "no width limit".
    fn break_fk(&self) -> (f64, bool) {
        let nowrap = fk_nowrap(self.fk);
        if nowrap && self.units.iter().any(|&c| is_newline(c)) {
            ((self.fk as u64 & !(NOWRAP_KEY as u64)) as f64, true)
        } else {
            (self.fk, false)
        }
    }

    /// Greedy line breaking at width `w` (NaN: only forced breaks), at most `line-clamp` lines when `clamp`.
    pub(crate) fn break_lines(&self, ui: &mut Ui, az: &AtomSizes, w: f32, clamp: bool) -> Vec<(u32, u32, u32, f32)> {
        let n = self.units.len() as u32;
        let mut out = vec![];
        if n == 0 {
            if self.opens[0] + self.closes[1] > 0.0 {
                out.push((0, 0, 0, self.opens[0] + self.closes[1]));
            }
            return out;
        }
        let (fk, unlimited) = self.break_fk();
        let w = if unlimited { f32::NAN } else { w };
        let limit = if clamp && !fk_nowrap(self.fk) { fk_clamp(self.fk) } else { 0 };
        let mut s = 0u32;
        let units = &self.units;
        let mut breaks = super::text_layout::LineCursor::default();
        let mut runs = LineWidths::new(self.runs.len());
        loop {
            let line = ui.next_line_by(units, &mut breaks, s, w.into(), fk, &mut |ui: &mut Ui, a, b| self.width_with(ui, az, a, b, &mut runs).into());
            let next = line.next;
            out.push((s, line.end, next, line.width as f32));
            if next >= n || out.len() as u32 == limit {
                break;
            }
            s = next;
        }
        if !fk_nowrap(fk) && is_newline(units[n as usize - 1]) && out.len() as u32 != limit {
            out.push((n, n, n, 0.0));
        }
        out
    }

    /// min-content (the widest unbreakable piece, edges and inline components' min-content contributions included) and
    /// max-content (the widest forced line, components at their max-content size).
    pub(crate) fn intrinsic(&self, ui: &mut Ui, min_az: &AtomSizes, max_az: &AtomSizes) -> [f32; 2] {
        let n = self.units.len() as u32;
        let (fk, _) = self.break_fk();
        let units = &self.units;
        let mx = self.break_lines(ui, max_az, f32::NAN, false).iter().fold(0.0f32, |m, l| m.max(l.3));
        if fk_nowrap(self.fk) {
            return [mx, mx];
        }
        let mut mn = ui.text_min_content_by(units, fk, &mut |ui: &mut Ui, a, b| self.width(ui, min_az, a, b).into()) as f32;
        if n == 0 {
            mn = mx;
        }
        [mn, mx]
    }

    /// Does box `b` take part in the line `[start, next)` (`last`: the last line, which also holds offset n)?
    fn on_line(&self, b: usize, start: u32, next: u32, last: bool) -> bool {
        if b == 0 {
            return true;
        }
        let x = &self.boxes[b];
        let next = if last { u32::MAX } else { next };
        (x.open < next && x.close > start) || (x.open >= start && x.open < next)
    }

    /// The baseline shift of an inline box or component against its parent box's baseline (positive down), for every
    /// value but top / bottom: `asc` / `desc` are its extent above / below its baseline (a component: its margin box), `hl`
    /// its half-leading (0 for a component).
    fn shift_of(&self, parent: u32, valign: u8, len: f32, asc: f32, desc: f32, hl: f32) -> f32 {
        let p = &self.boxes[parent as usize];
        match valign {
            VA_SUB => p.font[0] as f32 / 5.0 + 1.0,
            VA_SUPER => -(p.font[0] as f32 / 3.0 + 1.0),
            VA_LEN => -len,
            // the box's vertical midpoint at the parent's baseline raised by half the parent's x-height (0.5 em: the
            // embedded faces have no x-height metric)
            VA_MIDDLE => -(p.font[0] as f32 * 0.25) - (desc - asc) / 2.0,
            VA_TEXT_TOP => -p.asc + asc + hl,
            VA_TEXT_BOTTOM => p.desc - desc - hl,
            _ => 0.0,
        }
    }

    /// The line box of `[start, next)` (CSS 2.1 §10.8): height, root baseline from the line top, and the baseline shift
    /// from the root baseline of each box, then of each inline component (`boxes.len() + k`). The root inline box (the
    /// strut) is always there: a line with nothing taller is exactly the owner's line height with the single-font baseline
    /// (`baseline_face`), bit for bit. A component's extent is its margin box around its inline baseline.
    pub(crate) fn line_box(&self, az: &AtomSizes, start: u32, next: u32, last: bool) -> (f32, f32, Vec<f32>) {
        let nb = self.boxes.len();
        let na = if az.list.len() == self.atoms.len() { self.atoms.len() } else { 0 };
        let total = nb + na;
        let root = &self.boxes[0];
        let lh = root.font[1] as f32;
        let base0 = (lh - (root.asc + root.desc)) / 2.0 + root.asc;
        let mut shifts = vec![0.0f32; total];
        let mut on = vec![false; total];
        // the top / bottom aligned box a box is laid out with (0: none), and the extents of each such group
        let mut group = vec![0usize; total];
        let mut ext = vec![(f32::INFINITY, f32::NEG_INFINITY); total];
        let mut top_aligned = vec![false; total];
        let (mut min_top, mut max_bot) = (-base0, lh - base0);
        let (r_top, r_bot) = (min_top, max_bot);
        let end = if last { u32::MAX } else { next };
        for b in 1..total {
            // (parent, valign, length, extent above / below the baseline, half-leading)
            let (p, va, len, asc, desc, hl) = if b < nb {
                if !self.on_line(b, start, next, last) {
                    continue;
                }
                let x = &self.boxes[b];
                (x.parent as usize, x.valign, x.valign_len, x.asc, x.desc, x.half_leading())
            } else {
                let a = &self.atoms[b - nb];
                if a.at < start || a.at >= end {
                    continue;
                }
                let s = &az.list[b - nb];
                (a.parent as usize, a.valign, a.valign_len, s.base, s.outer_h() - s.base, 0.0)
            };
            on[b] = true;
            let (sh, g) = if matches!(va, VA_TOP | VA_BOTTOM) { (0.0, b) } else { (shifts[p] + self.shift_of(p as u32, va, len, asc, desc, hl), group[p]) };
            top_aligned[b] = va == VA_TOP;
            shifts[b] = sh;
            group[b] = g;
            let (t, bt) = (sh - asc - hl, sh + desc + hl);
            if g == 0 {
                min_top = min_top.min(t);
                max_bot = max_bot.max(bt);
            } else {
                ext[g] = (ext[g].0.min(t), ext[g].1.max(bt));
            }
        }
        let mut ext_top = if min_top < r_top { r_top - min_top } else { 0.0 };
        let ext_bot = if max_bot > r_bot { max_bot - r_bot } else { 0.0 };
        let mut height = if ext_top == 0.0 && ext_bot == 0.0 { lh } else { lh + ext_top + ext_bot };
        // top / bottom: after the others; a group taller than the line grows it (top: downwards, bottom: upwards)
        let mut place = vec![0.0f32; total];
        for b in 1..total {
            if !on[b] || group[b] != b {
                continue;
            }
            let (t, bt) = ext[b];
            let h = bt - t;
            if top_aligned[b] {
                if h > height {
                    height = h;
                }
            } else if h > height {
                ext_top += h - height;
                height = h;
            }
        }
        let base = base0 + ext_top;
        for b in 1..total {
            if !on[b] || group[b] != b {
                continue;
            }
            let (t, bt) = ext[b];
            // shift from the root baseline so that the group's top is the line top / its bottom the line bottom
            place[b] = if top_aligned[b] { -t - base } else { height - bt - base };
        }
        for b in 1..total {
            if on[b] && group[b] != 0 {
                shifts[b] += place[group[b]];
            }
        }
        (height, base, shifts)
    }

    /// Lines with their boxes: positions and heights (`top` accumulates the line heights; while every line is the owner's
    /// line height it is exactly `k × lh`, as the single-font layout).
    pub(crate) fn lines(&self, ui: &mut Ui, az: &AtomSizes, w: f32, clamp: bool) -> (Vec<Line>, Vec<Vec<f32>>) {
        let broken = self.break_lines(ui, az, w, clamp);
        let lh = self.boxes[0].font[1] as f32;
        let mut extra = 0.0;
        let mut out = Vec::with_capacity(broken.len());
        let mut shifts = Vec::with_capacity(broken.len());
        let count = broken.len();
        for (k, &(start, end, next, width)) in broken.iter().enumerate() {
            let (height, base, sh) = self.line_box(az, start, next, k + 1 == count);
            let top = if extra == 0.0 { k as f32 * lh } else { k as f32 * lh + extra };
            if height != lh {
                extra += height - lh;
            }
            out.push(Line { start, end, next, width, top, height, base, x: 0.0 });
            shifts.push(sh);
        }
        (out, shifts)
    }

    /// The text size at width `w` (NaN: max-content), at most `line-clamp` lines: [widest line, total height].
    pub(crate) fn size(&self, ui: &mut Ui, az: &AtomSizes, w: f32) -> [f32; 2] {
        let (lines, _) = self.lines(ui, az, w, true);
        let wide = lines.iter().fold(0.0f32, |m, l| m.max(l.width));
        let h = lines.last().map_or(0.0, |l| l.top + l.height);
        [wide, h]
    }

    /// The final layout at content width `w`: lines aligned, pieces, fragments, the inline components' places, the
    /// ellipsis of `truncate` / `line-clamp` (`truncate`: the owner has text-overflow ellipsis). The ellipsis cuts whole
    /// clusters and whole components (no half button).
    pub(crate) fn layout(&self, ui: &mut Ui, az: &AtomSizes, w: f32, truncate: bool) -> ParaLayout {
        let fit = w + PAINT_WRAP_FIT as f32;
        let (mut lines, shifts) = self.lines(ui, az, fit, true);
        let n = self.units.len() as u32;
        let root = &self.boxes[0];
        let nb = self.boxes.len();
        let mut pieces = vec![];
        let mut measured: Option<(usize, super::tree::RunMeasure)> = None;
        let mut frags: Vec<Frag> = vec![];
        let mut ellipsis = None;
        let sized = az.list.len() == self.atoms.len();
        let mut atoms: Vec<AtomPlace> = self.atoms.iter().map(|a| AtomPlace { node: a.node, line: 0, x: 0.0, y: 0.0, w: 0.0, h: 0.0, clipped: true }).collect();
        let clamp = if fk_nowrap(self.fk) { 0 } else { fk_clamp(self.fk) };
        let count = lines.len();
        for li in 0..count {
            let l = lines[li];
            let last = li + 1 == count;
            // truncation: the last clamped line with text after it, or one nowrap line wider than the box
            let more = clamp != 0 && li as u32 + 1 == clamp && l.next < n;
            let over = truncate && fk_nowrap(self.fk) && count == 1 && l.width > fit;
            let mut end = l.end;
            let mut ell_w = 0.0;
            if more || over {
                ell_w = ui.run_width(&[46, 46, 46], 0, 3, root.font[0], root.font[2]) as f32;
                let mut cut = l.start;
                let lim = if more { l.end } else { n };
                while cut < lim {
                    let nx = ui.cp_end(&self.units, cut, lim);
                    if self.width(ui, az, l.start, nx) + ell_w > fit {
                        break;
                    }
                    cut = nx;
                }
                while cut > l.start && self.units[cut as usize - 1] == 32 {
                    cut -= 1;
                }
                end = cut;
            }
            let lw = if more || over { self.width(ui, az, l.start, end) + ell_w } else { l.width };
            let off = align_offset(self.fk, w.into(), lw.into()) as f32;
            lines[li].x = off;
            let base_y = l.top + l.base;
            let sh = &shifts[li];
            let next = if last { u32::MAX } else { l.next };
            // per box on this line: frag index
            let mut fi = vec![usize::MAX; nb];
            let frag = |frags: &mut Vec<Frag>, fi: &mut Vec<usize>, b: usize, x: f32| -> usize {
                if fi[b] == usize::MAX {
                    let bx = &self.boxes[b];
                    let base = base_y + sh[b];
                    fi[b] = frags.len();
                    frags.push(Frag {
                        bx: b as u32,
                        node: bx.node,
                        line: li as u32,
                        x0: x,
                        x1: x,
                        tx0: f32::NAN,
                        tx1: f32::NAN,
                        base,
                        top: base - bx.asc,
                        bottom: base + bx.desc,
                        first: false,
                        last: false,
                    });
                }
                fi[b]
            };
            // every box on the line gets a fragment (in box order: parents before children, the paint order of the
            // backgrounds), so the root's is index 0 of the line
            for b in 0..nb {
                if self.on_line(b, l.start, l.next, last) {
                    frag(&mut frags, &mut fi, b, off);
                }
            }
            let mut x = off;
            let mut started = vec![false; nb];
            let extend = |frags: &mut Vec<Frag>, fi: &Vec<usize>, mut b: usize, x0: f32, x1: f32, text: bool, started: &mut Vec<bool>| loop {
                if fi[b] != usize::MAX {
                    let f = &mut frags[fi[b]];
                    if !started[b] {
                        f.x0 = x0;
                        f.x1 = x1;
                        started[b] = true;
                    } else {
                        f.x0 = f.x0.min(x0);
                        f.x1 = f.x1.max(x1);
                    }
                    if text {
                        f.tx0 = if f.tx0.is_nan() { x0 } else { f.tx0.min(x0) };
                        f.tx1 = if f.tx1.is_nan() { x1 } else { f.tx1.max(x1) };
                    }
                }
                if b == 0 {
                    break;
                }
                b = self.boxes[b].parent as usize;
            };
            for item in &self.items {
                match *item {
                    Item::Open(b) => {
                        let bx = &self.boxes[b as usize];
                        if bx.open >= l.start && bx.open < next && !((more || over) && bx.open >= end) {
                            x += bx.mar_l;
                            let p = bx.parent as usize;
                            extend(&mut frags, &fi, p, x, x, false, &mut started);
                            if fi[b as usize] != usize::MAX {
                                let f = &mut frags[fi[b as usize]];
                                f.first = true;
                                f.x0 = x;
                                f.x1 = x;
                                started[b as usize] = true;
                            }
                            x += bx.pad_l;
                            extend(&mut frags, &fi, b as usize, x, x, false, &mut started);
                        }
                    }
                    Item::Close(b) => {
                        let bx = &self.boxes[b as usize];
                        // a close edge sticks to the text before it: the line holding offset close - 1 (an empty span:
                        // its open's line); truncation drops the edges after the cut
                        let here = if bx.close == bx.open { bx.open >= l.start && bx.open < next } else { bx.close > l.start && (last || bx.close <= l.next) };
                        if here && !((more || over) && bx.close > end) {
                            x += bx.pad_r;
                            extend(&mut frags, &fi, b as usize, x, x, false, &mut started);
                            if fi[b as usize] != usize::MAX {
                                frags[fi[b as usize]].last = true;
                            }
                            x += bx.mar_r;
                            extend(&mut frags, &fi, bx.parent as usize, x, x, false, &mut started);
                        }
                    }
                    Item::Text { node, s, e, bx } => {
                        let (cs, ce) = (s.max(l.start), e.min(end));
                        if cs >= ce {
                            continue;
                        }
                        // the shaping runs inside [cs, ce): one piece per run, so painting can reuse the run's shaping
                        let first = self.runs.partition_point(|r| r.e <= cs);
                        for (ri, r) in self.runs.iter().enumerate().skip(first).take_while(|(_, r)| r.s < ce) {
                            let (ps, pe) = (cs.max(r.s), ce.min(r.e));
                            let t = &self.units[r.s as usize..r.e as usize];
                            if measured.as_ref().is_none_or(|(at, _)| *at != ri) {
                                measured = Some((ri, ui.measure_run(t, r.fs, r.fk)));
                            }
                            let pw = measured.as_ref().unwrap().1.width(ui, t, ps - r.s, pe - r.s, r.fs, r.fk) as f32;
                            pieces.push(Piece { node, bx, line: li as u32, s: ps, e: pe, run: ri as u32, x, w: pw, y: base_y + sh[bx as usize] });
                            extend(&mut frags, &fi, bx as usize, x, x + pw, true, &mut started);
                            x += pw;
                        }
                    }
                    Item::Atomic { at, k, .. } => {
                        // on this line, before the ellipsis cut: its margin box from x, its inline baseline on its own shift
                        if !sized || at < l.start || at >= end || at >= next {
                            continue;
                        }
                        let a = &self.atoms[k as usize];
                        let s = &az.list[k as usize];
                        let y = base_y + sh[nb + k as usize] - s.base;
                        atoms[k as usize] = AtomPlace { node: a.node, line: li as u32, x: x + s.mar[3], y: y + s.mar[0], w: s.w, h: s.h, clipped: false };
                        extend(&mut frags, &fi, a.parent as usize, x, x + s.outer_w(), false, &mut started);
                        x += s.outer_w();
                    }
                }
            }
            if more || over {
                ellipsis = Some([off + self.width(ui, az, l.start, end), base_y]);
            }
        }
        let height = lines.last().map_or(0.0, |l| l.top + l.height);
        ParaLayout {
            owner: self.owner,
            units: self.units.clone(),
            boxes: self.boxes.clone(),
            runs: self.runs.clone(),
            items: self.items.clone(),
            width: w,
            height,
            lines,
            pieces,
            frags,
            ellipsis,
            atoms,
            handles: Default::default(),
            origin: [0.0; 2],
        }
    }
}

impl Ui {
    /// Element `i` lays out its children as one paragraph: a `Text` in the default block display whose parent is not
    /// itself a paragraph owner or span. Any content is inline: text nodes, nested `Text` / `Link` (spans) and
    /// any other element (an inline component).
    pub(crate) fn is_para_owner(&self, i: u32) -> bool {
        self.kind_of(i) == K_TEXT_EL && self.props_at(i).display as u32 == 0 && !self.in_paragraph(self.link(0, i))
    }

    /// Element `p` is a paragraph owner or an inline span (its `Text` children are spans).
    fn in_paragraph(&self, mut p: u32) -> bool {
        while p != 0 && self.kind_of(p) == K_TEXT_EL {
            if self.props_at(p).display as u32 == 0 {
                return true;
            }
            p = self.link(0, p);
        }
        false
    }

    /// `Text` element `i` is an inline span: its parent is a paragraph owner or a span.
    #[cfg(test)]
    pub(crate) fn is_inline_span(&self, i: u32) -> bool {
        self.kind_of(i) == K_TEXT_EL && self.in_paragraph(self.link(0, i))
    }

    /// The owner of a node inside the last laid-out rich paragraph (0: none).
    pub(crate) fn rich_owner(&self, i: u32) -> u32 {
        self.para_of.get(&i).copied().unwrap_or(0)
    }

    /// Whether `node` from `pl` is still the same live generation and still a descendant of `pl.owner`.
    pub(crate) fn live_in_para(&self, pl: &ParaLayout, node: u32) -> bool {
        if node == pl.owner {
            return pl.handles.get(&node).is_some_and(|&h| self.index(h) == node);
        }
        if !pl.handles.get(&node).is_some_and(|&h| self.index(h) == node) {
            return false;
        }
        let mut cur = self.link(0, node);
        while cur != 0 && cur != pl.owner {
            cur = self.link(0, cur);
        }
        cur == pl.owner
    }

    /// Reports a development warning once: kept for tests and printed to stderr in debug builds.
    pub(crate) fn inline_warn(&mut self, msg: String) {
        if self.inline_warned.insert(msg.clone()) && cfg!(debug_assertions) && !cfg!(test) {
            eprintln!("lapis: {msg}");
        }
    }

    /// The warnings reported so far (tests).
    #[cfg(test)]
    pub(crate) fn inline_warnings(&self) -> Vec<String> {
        let mut v: Vec<String> = self.inline_warned.iter().cloned().collect();
        v.sort();
        v
    }

    /// Properties an inline span ignores (block-level and paragraph-level fields); one warning per field and node.
    pub(crate) fn check_inline_span(&mut self, i: u32) {
        let s = self.props_at(i);
        let mut bad: Vec<&str> = vec![];
        if s.mask & (B_W | B_H) != 0 || s.mask2 & (C_MINW | C_MAXW | C_MINH | C_MAXH) != 0 {
            bad.push("width / height");
        }
        if s.mask & (B_MART | B_MARB) != 0 {
            bad.push("vertical margin");
        }
        if s.mask & B_DISPLAY != 0 && s.display as u32 != DISPLAY_NONE {
            bad.push("display");
        }
        if s.mask2 & C_POSITION != 0 && s.position != 0 {
            bad.push("position");
        }
        if s.mask & (B_BORDERW | B_SHADOW) != 0 || s.mask3 & (M_BORDERT | M_BORDERR | M_BORDERB | M_BORDERL) != 0 {
            bad.push("border / shadow");
        }
        if s.mask2 & (C_TRANSLATE | C_TRANSLATEY | C_ROTATE | C_SCALEX | C_SCALEY) != 0 {
            bad.push("transform");
        }
        if s.mask4 & (T_TEXTALIGN | T_OVERFLOWWRAP | T_WORDBREAK | T_LINECLAMP) != 0 || s.mask2 & (C_WS | C_TEXTOVERFLOW) != 0 {
            bad.push("paragraph-level text property");
        }
        if s.mask & (B_GROW | B_SHRINK) != 0 || s.mask2 & (C_BASIS | C_SELF) != 0 {
            bad.push("flex item property");
        }
        if !bad.is_empty() {
            let h = self.handle_of(i);
            for what in bad {
                self.inline_warn(format!("inline <Text> (node {}) ignores {what}: block-level property on an inline element", h & super::tree::IDX_MASK as i64));
            }
        }
    }

    /// Flattens the paragraph of owner `own_id`: items in document order, white-space collapsed across items, the
    /// boxes with their own fonts (computed here: Taffy does not visit the nodes inside a paragraph) and edges.
    pub(crate) fn flatten_para(&mut self, owner: u32, own_id: u32, edges: &dyn Fn(&Ui, u32) -> Edges) -> Para {
        let own = self.font_at(own_id);
        let [a0, d0] = self.font_metrics(own[0], own[2]);
        let mut boxes = vec![IBox {
            node: owner,
            parent: 0,
            font: own,
            fid: own_id,
            inh: own_id,
            asc: a0 as f32,
            desc: d0 as f32,
            mar_l: 0.0,
            mar_r: 0.0,
            pad_l: 0.0,
            pad_r: 0.0,
            pad_t: 0.0,
            pad_b: 0.0,
            valign: 0,
            valign_len: 0.0,
            open: 0,
            close: 0,
        }];
        // the raw paragraph text: (raw, marks, (item, which) per mark)
        struct Chunk {
            raw: Vec<u16>,
            marks: Vec<u32>,
            owners: Vec<(usize, u8)>,
        }
        let mut chunks: Vec<Chunk> = vec![Chunk { raw: vec![], marks: vec![], owners: vec![] }];
        let mut items: Vec<Item> = vec![];
        let mut atoms: Vec<Atom> = vec![];
        let mut stack: Vec<(u32, u32)> = vec![];
        // depth-first in document order: (element, its box)
        let mut c = self.link(1, owner);
        let mut bx = 0u32;
        let mut spans = vec![];
        loop {
            while c != 0 {
                let k = self.kind_of(c);
                if k == K_TEXT {
                    let ch = chunks.last_mut().unwrap();
                    let idx = items.len();
                    items.push(Item::Text { node: c, s: 0, e: 0, bx });
                    ch.marks.push(ch.raw.len() as u32);
                    ch.owners.push((idx, 0));
                    ch.raw.extend_from_slice(&self.text_at(c));
                    ch.marks.push(ch.raw.len() as u32);
                    ch.owners.push((idx, 1));
                } else if k != K_TEXT_EL && !self.hidden_at(c) {
                    // an inline component: one U+FFFC, sized by the layout backend; its subtree is its own
                    let s = self.props_at(c);
                    let (valign, valign_len) = if s.mask4 & T_VERTICALALIGN != 0 { (s.vertical_align, s.vertical_align_len) } else { (0, 0.0) };
                    let k = atoms.len() as u32;
                    atoms.push(Atom { node: c, at: 0, parent: bx, valign, valign_len });
                    let idx = items.len();
                    items.push(Item::Atomic { node: c, at: 0, k });
                    let ch = chunks.last_mut().unwrap();
                    ch.marks.push(ch.raw.len() as u32);
                    ch.owners.push((idx, 0));
                    ch.raw.push(OBJ);
                } else if k == K_TEXT_EL && !self.hidden_at(c) {
                    // a span: its own font from its parent box's, its edges
                    let pf = boxes[bx as usize].font;
                    let f = self.own_font(self.props_at(c), k, pf[0], pf[1], pf[2]);
                    let fid = self.font_id(f);
                    let [a, d] = self.font_metrics(f[0], f[2]);
                    let e = edges(self, c);
                    let s = self.props_at(c);
                    let (valign, valign_len) = if s.mask4 & T_VERTICALALIGN != 0 { (s.vertical_align, s.vertical_align_len) } else { (0, 0.0) };
                    let b = boxes.len() as u32;
                    boxes.push(IBox {
                        node: c,
                        parent: bx,
                        font: f,
                        fid,
                        inh: boxes[bx as usize].fid,
                        asc: a as f32,
                        desc: d as f32,
                        mar_l: e.mar_l,
                        mar_r: e.mar_r,
                        pad_l: e.pad_l,
                        pad_r: e.pad_r,
                        pad_t: e.pad_t,
                        pad_b: e.pad_b,
                        valign,
                        valign_len,
                        open: 0,
                        close: 0,
                    });
                    spans.push(c);
                    let ch = chunks.last_mut().unwrap();
                    ch.marks.push(ch.raw.len() as u32);
                    ch.owners.push((items.len(), 0));
                    items.push(Item::Open(b));
                    stack.push((c, bx));
                    bx = b;
                    c = self.link(1, c);
                    continue;
                }
                c = self.link(3, c);
            }
            let Some((el, parent_bx)) = stack.pop() else { break };
            let ch = chunks.last_mut().unwrap();
            ch.marks.push(ch.raw.len() as u32);
            ch.owners.push((items.len(), 0));
            items.push(Item::Close(bx));
            bx = parent_bx;
            c = self.link(3, el);
        }
        // collapse the white space (CSS Text 3 §4.1.2)
        let fk = own[2];
        let mut units: Vec<u16> = vec![];
        let mut pos: Vec<u32> = vec![0; items.len()];
        let mut pos_end: Vec<u32> = vec![0; items.len()];
        for mut ch in chunks {
            let col = display_text_marks(&ch.raw, fk, &mut ch.marks).into_owned();
            let base = units.len() as u32;
            let hi = col.len() as u32;
            for (m, &(idx, which)) in ch.marks.iter().zip(&ch.owners) {
                let v = (*m).min(hi) + base;
                if which == 0 {
                    pos[idx] = v;
                } else {
                    pos_end[idx] = v;
                }
            }
            units.extend_from_slice(&col);
        }
        let n = units.len() as u32;
        for (k, it) in items.iter_mut().enumerate() {
            match it {
                Item::Text { s, e, .. } => {
                    *s = pos[k];
                    *e = pos_end[k];
                }
                Item::Open(b) => boxes[*b as usize].open = pos[k],
                Item::Close(b) => boxes[*b as usize].close = pos[k],
                Item::Atomic { at, k: ak, .. } => {
                    *at = pos[k];
                    atoms[*ak as usize].at = pos[k];
                }
            }
        }
        boxes[0].close = n;
        // edges as prefix sums over offsets
        let mut open_at = vec![0.0f32; n as usize + 1];
        let mut close_at = vec![0.0f32; n as usize + 1];
        for b in &boxes[1..] {
            open_at[b.open as usize] += b.mar_l + b.pad_l;
            close_at[b.close as usize] += b.pad_r + b.mar_r;
        }
        let mut opens = vec![0.0f32; n as usize + 2];
        let mut closes = vec![0.0f32; n as usize + 2];
        for p in 0..=n as usize {
            opens[p + 1] = opens[p] + open_at[p];
            closes[p + 1] = closes[p] + close_at[p];
        }
        // shaping runs: adjacent text items with the same face, size and tracking, not across a non-zero edge
        let mut runs: Vec<Run> = vec![];
        for it in &items {
            if let Item::Text { s, e, bx, .. } = *it {
                if s >= e {
                    continue;
                }
                let f = boxes[bx as usize].font;
                let key = |r: &Run| r.fs == f[0] && fk_face(r.fk) == fk_face(f[2]) && fk_tracking(r.fk) == fk_tracking(f[2]);
                match runs.last_mut() {
                    Some(r) if r.e == s && key(r) && open_at[s as usize] == 0.0 && close_at[s as usize] == 0.0 => r.e = e,
                    _ => runs.push(Run { s, e, fs: f[0], fk: f[2] }),
                }
            }
        }
        // uniform: the owner's children are all text nodes (one inline run, measured and painted as before); any element
        // child — a span, a break, even a `display: none` one that splits the text nodes apart — makes it rich
        let mut rich = false;
        let mut c = self.link(1, owner);
        while c != 0 {
            rich |= self.kind_of(c) != K_TEXT;
            c = self.link(3, c);
        }
        let _ = spans;
        Para { owner, units, items, boxes, runs, atoms, opens, closes, fk, rich }
    }

    /// After the owner's final layout: the nodes inside a rich paragraph get the owner's content box, their fonts,
    /// and a repaint when their pieces or fragments changed; the table is kept for painting and hit testing.
    pub(crate) fn store_para(&mut self, mut pl: ParaLayout) {
        let owner = pl.owner;
        pl.handles.clear();
        pl.handles.insert(owner, self.handle_of(owner));
        for it in &pl.items {
            match *it {
                Item::Text { node, .. } | Item::Atomic { node, .. } => {
                    pl.handles.insert(node, self.handle_of(node));
                }
                Item::Open(b) => {
                    let n = pl.boxes[b as usize].node;
                    pl.handles.insert(n, self.handle_of(n));
                }
                Item::Close(_) => {}
            }
        }
        for a in &pl.atoms {
            pl.handles.insert(a.node, self.handle_of(a.node));
        }
        let old = self.paras.get(&owner).cloned();
        // each node's pieces and fragments, gathered once: a paragraph can have thousands of nodes
        let by_node = |p: &ParaLayout| {
            let mut m: std::collections::HashMap<u32, (Vec<Piece>, Vec<Frag>)> = Default::default();
            for piece in &p.pieces { m.entry(piece.node).or_default().0.push(*piece); }
            for frag in &p.frags { m.entry(frag.node).or_default().1.push(*frag); }
            m
        };
        let before = old.as_ref().map(|o| (by_node(o), o.lines != pl.lines));
        let after = by_node(&pl);
        let changed = |n: u32| before.as_ref().is_none_or(|(b, lines)| *lines || b.get(&n) != after.get(&n));
        let mut dirty = vec![];
        for it in &pl.items {
            let n = match *it {
                Item::Text { node, .. } => node,
                Item::Open(b) => pl.boxes[b as usize].node,
                _ => continue,
            };
            if changed(n) {
                dirty.push(n);
            }
        }
        if changed(owner) || old.as_ref().is_some_and(|o| o.ellipsis != pl.ellipsis) {
            dirty.push(owner);
        }
        if let Some(o) = &old {
            for it in &o.items {
                if let Item::Text { node, .. } = *it {
                    if self.para_of.get(&node) == Some(&owner) {
                        self.para_of.remove(&node);
                    }
                }
                if let Item::Open(b) = *it {
                    let n = o.boxes[b as usize].node;
                    if self.para_of.get(&n) == Some(&owner) {
                        self.para_of.remove(&n);
                    }
                }
            }
        }
        for it in &pl.items {
            match *it {
                Item::Text { node, .. } => {
                    self.para_of.insert(node, owner);
                }
                Item::Open(b) => {
                    self.para_of.insert(pl.boxes[b as usize].node, owner);
                }
                Item::Close(_) | Item::Atomic { .. } => {}
            }
        }
        // inline components cut by line-clamp or the ellipsis: not painted, not hit, not focusable
        let mut clip_changed = vec![];
        if let Some(o) = &old {
            for a in &o.atoms {
                if a.clipped && !pl.atoms.iter().any(|b| b.node == a.node && b.clipped) && self.para_clipped.remove(&a.node) {
                    clip_changed.push(a.node);
                }
            }
        }
        for a in &pl.atoms {
            if a.clipped && self.para_clipped.insert(a.node) {
                clip_changed.push(a.node);
            }
        }
        for n in clip_changed {
            if self.kind_of(n) != K_FREE {
                self.touch(n, D_BOX | D_PAINT);
            }
        }
        for n in dirty {
            if self.kind_of(n) == K_TEXT {
                self.touch(n, D_TEXT);
            } else {
                self.touch(n, D_PAINT);
            }
        }
        self.paras.insert(owner, Arc::new(pl));
    }

    /// The owner is no longer a rich paragraph: forget its table.
    pub(crate) fn drop_para(&mut self, owner: u32) {
        if let Some(o) = self.paras.remove(&owner) {
            for it in &o.items {
                let n = match *it {
                    Item::Text { node, .. } => node,
                    Item::Open(b) => o.boxes[b as usize].node,
                    Item::Close(_) | Item::Atomic { .. } => continue,
                };
                if self.para_of.get(&n) == Some(&owner) {
                    self.para_of.remove(&n);
                    if self.kind_of(n) == K_TEXT {
                        self.touch(n, D_TEXT);
                    } else if self.kind_of(n) != K_FREE {
                        self.touch(n, D_PAINT);
                    }
                }
            }
            for a in &o.atoms {
                if self.para_clipped.remove(&a.node) && self.kind_of(a.node) != K_FREE {
                    self.touch(a.node, D_BOX | D_PAINT);
                }
            }
            self.touch(owner, D_PAINT);
        }
    }

    /// An inline component cut by `line-clamp` or the ellipsis: not painted, not hit, not focusable.
    #[inline]
    pub(crate) fn inline_clipped(&self, i: u32) -> bool {
        !self.para_clipped.is_empty() && self.para_clipped.contains(&i)
    }
}
