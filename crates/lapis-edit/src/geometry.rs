//! Geometry snapshots: after final layout T1 publishes a grapheme-level [`TextGeometry`] (chunked by paragraph, shared by `Arc`) and T0 publishes
//! a [`FieldTransform`]. Main computes `firstRect`, `closestPosition`, `selectionRects` and `characterIndexForPoint` synchronously on these two snapshots
//! (O(log n): binary search paragraph → line → grapheme). Coordinates are field-local first (origin at the content box's top left); `to_window` gives window coordinates.

use crate::selection::Affinity;
use std::ops::Range;
use std::sync::Arc;

pub use lapis_path::{Affine as Affine2, Rect};

use icu_properties::{props::BidiClass, CodePointMapData, CodePointMapDataBorrowed};

/// Bidi_Class of the same Unicode version as the segmentation data: unicode-bidi's own tables are older, and a mark that is
/// new to them would cut a direction run inside its grapheme.
const BIDI: CodePointMapDataBorrowed<'static, BidiClass> = CodePointMapData::<BidiClass>::new();

/// Base writing direction of a paragraph.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Dir {
    #[default]
    Ltr,
    Rtl,
}

impl Dir {
    pub fn paragraph(text: &[u16]) -> Self {
        for ch in char::decode_utf16(text.iter().copied()).flatten() {
            match BIDI.get(ch) {
                BidiClass::RightToLeft | BidiClass::ArabicLetter => return Self::Rtl,
                BidiClass::LeftToRight => return Self::Ltr,
                _ => {}
            }
        }
        Self::Ltr
    }

    pub fn at(text: &[u16], pos: u32) -> Self {
        let (start, end) = crate::seg::hard_line(text, pos.min(text.len() as u32));
        Self::paragraph(&text[start as usize..end as usize])
    }
}

/// One grapheme cluster: `off` is the UTF-16 offset relative to the line start, `x` is relative to the line start (letterSpacing and alignment included).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cluster {
    pub off: u32,
    pub len: u32,
    pub x: f32,
    pub w: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LineGeom {
    /// UTF-16 offset in the paragraph; `end` excludes hanging soft-wrap whitespace at the line end
    pub start: u32,
    pub end: u32,
    /// Relative to the paragraph top
    pub top: f32,
    pub baseline: f32,
    pub height: f32,
    /// x of the line start (after alignment), relative to the content box
    pub x: f32,
    pub width: f32,
    pub dir: Dir,
    pub clusters: Box<[Cluster]>,
    /// Visual order, with logical paragraph offsets. Empty for a uniform line.
    pub visual: Box<[VisualRun]>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct VisualRun {
    span: Range<u32>,
    left: f32,
    right: f32,
    logical: f32,
    dir: Dir,
}

impl VisualRun {
    fn x(&self, logical: f32) -> f32 {
        let dx = logical - self.logical;
        if self.dir == Dir::Rtl { self.right - dx } else { self.left + dx }
    }
}

impl LineGeom {
    fn visual_at(&self, x: f32) -> Option<&VisualRun> {
        self.visual.get(self.visual.partition_point(|r| r.right <= x)).or_else(|| self.visual.last())
    }
    fn local_x(&self, x: f32) -> f32 {
        if let Some(run) = self.visual_at(x) {
            let dx = if run.dir == Dir::Rtl { run.right - x } else { x - run.left };
            run.logical - self.x + dx.clamp(0., run.right - run.left)
        } else if self.dir == Dir::Rtl { self.width - (x - self.x) } else { x - self.x }
    }

    /// x (relative to the content box) at offset rel in the line (paragraph-relative). Inside a cluster (ligature) it interpolates proportionally.
    pub fn x_at(&self, rel: u32) -> f32 {
        let x = self.logical_x(rel);
        if let Some(run) = self.visual.iter().find(|r| r.span.contains(&rel) || rel >= self.end && r.span.end == self.end) {
            return run.x(x);
        }
        if self.dir == Dir::Rtl { self.x + self.width - (x - self.x) } else { x }
    }
    fn logical_x(&self, rel: u32) -> f32 {
        if rel <= self.start || self.clusters.is_empty() {
            return self.x + if rel <= self.start { 0.0 } else { self.width };
        }
        if rel >= self.end {
            return self.x + self.width;
        }
        let off = rel - self.start;
        let k = self.clusters.partition_point(|c| c.off + c.len <= off);
        match self.clusters.get(k) {
            Some(c) if c.off >= off => self.x + c.x,
            Some(c) => self.x + c.x + c.w * (off - c.off) as f32 / c.len.max(1) as f32,
            None => self.x + self.width,
        }
    }
    /// Grapheme boundary nearest to point x (relative to the content box), as a paragraph offset.
    pub fn offset_at(&self, x: f32) -> u32 {
        let lx = self.local_x(x);
        if self.clusters.is_empty() || lx <= 0.0 {
            return self.start;
        }
        let k = self.clusters.partition_point(|c| c.x + c.w <= lx);
        match self.clusters.get(k) {
            Some(c) => {
                if lx < c.x + c.w / 2.0 {
                    self.start + c.off
                } else {
                    self.start + c.off + c.len
                }
            }
            None => self.end,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct ParaGeom {
    /// Start and length of the paragraph in the whole text (excluding the trailing newline)
    pub start: u32,
    pub len: u32,
    /// Relative to the content box top
    pub top: f32,
    pub lines: Box<[LineGeom]>,
}

impl ParaGeom {
    /// Resolve embedding levels once per paragraph. Widths stay in shaping order.
    pub fn resolve_bidi(mut self, text: &[u16]) -> Self {
        use unicode_bidi::utf16::ParagraphBidiInfo;
        if text.iter().all(|&u| u < 128) { return self; }
        let info = ParagraphBidiInfo::new_with_data_source(&BIDI, text, None);
        for l in &mut self.lines {
            if l.start >= l.end || l.end as usize > text.len() { continue; }
            let (levels, runs) = info.visual_runs(l.start as usize..l.end as usize);
            if runs.len() == 1 {
                l.dir = if levels[runs[0].start].is_rtl() { Dir::Rtl } else { Dir::Ltr };
                continue;
            }
            let mut left = l.x;
            l.visual = runs.into_iter().map(|r| {
                let span = r.start as u32..r.end as u32;
                let logical = l.logical_x(span.start);
                let right = left + (l.logical_x(span.end) - logical).max(0.);
                let dir = if levels[r.start].is_rtl() { Dir::Rtl } else { Dir::Ltr };
                let run = VisualRun { span, left, right, logical, dir };
                left = right;
                run
            }).collect();
        }
        self
    }

    pub fn height(&self) -> f32 {
        self.lines.last().map_or(0.0, |l| l.top + l.height)
    }
    /// The line holding paragraph offset rel (affinity decides at a soft wrap).
    fn line_index(&self, rel: u32, affinity: Affinity) -> usize {
        let k = self.lines.partition_point(|l| l.start <= rel).saturating_sub(1);
        if k > 0 && affinity == Affinity::Upstream && self.lines[k].start == rel {
            return k - 1;
        }
        k
    }
}

/// Segment mapping between paragraph offsets and (text node, offset in node). An input field has a single entry.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RunMap {
    pub para: u32,
    pub para_off: u32,
    pub len: u32,
    pub kind: RunKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunKind {
    Text { node: i64, node_off: u32 },
    /// Inline component (U+FFFC, one unit; selectable only as a whole, no endpoint inside it)
    Atomic { node: i64 },
}

#[derive(Clone, Debug, PartialEq)]
pub struct TextGeometry {
    /// The input node, or the block holding static text
    pub owner: i64,
    /// Input: the EditCore rev the layout is based on; static text: the Ui's text version
    pub text_rev: u64,
    pub layout_seq: u64,
    /// Content box in field-local coordinates (the full unclipped text layout)
    pub content: Rect,
    pub paragraphs: Arc<[Arc<ParaGeom>]>,
    pub runs: Arc<[RunMap]>,
}

/// Selection rect (one per line).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct SelRect {
    pub rect: Rect,
    pub is_start: bool,
    pub is_end: bool,
    pub dir: Dir,
}

impl TextGeometry {
    /// The number of this layout: the one of `old` when nothing moved. That reads all the text, so it is for whoever uses the
    /// number; without `compare` every layout has a new one.
    pub fn follow(&mut self, old: Option<&TextGeometry>, compare: bool) {
        let same = |o: &TextGeometry| compare && o.content == self.content && o.paragraphs == self.paragraphs;
        self.layout_seq = old.map_or(1, |o| o.layout_seq + u64::from(!same(o)));
    }
    pub fn empty(owner: i64) -> Self {
        TextGeometry {
            owner,
            text_rev: 0,
            layout_seq: 0,
            content: Rect::default(),
            paragraphs: Arc::from(Vec::<Arc<ParaGeom>>::new()),
            runs: Arc::from(Vec::<RunMap>::new()),
        }
    }
    /// Total text length (end of the last paragraph).
    pub fn text_len(&self) -> u32 {
        self.paragraphs.last().map_or(0, |p| p.start + p.len)
    }
    fn para_index(&self, pos: u32) -> Option<usize> {
        if self.paragraphs.is_empty() {
            return None;
        }
        Some(self.paragraphs.partition_point(|p| p.start <= pos).saturating_sub(1))
    }
    fn locate(&self, pos: u32, affinity: Affinity) -> Option<(usize, usize, u32)> {
        let pi = self.para_index(pos)?;
        let p = &self.paragraphs[pi];
        let rel = pos.saturating_sub(p.start).min(p.len);
        if p.lines.is_empty() {
            return None;
        }
        Some((pi, p.line_index(rel, affinity), rel))
    }
    fn line_top(&self, pi: usize, li: usize) -> f32 {
        let p = &self.paragraphs[pi];
        self.content.y + p.top + p.lines[li].top
    }
    pub(crate) fn avg_advance(&self, pos: u32) -> f32 {
        let Some((pi, li, _)) = self.locate(pos, Affinity::Downstream) else { return 0.0 };
        let l = &self.paragraphs[pi].lines[li];
        if l.end > l.start { l.width / (l.end - l.start) as f32 } else { l.height * 0.5 }
    }
    /// Full display line including hanging spaces and the entire hard break.
    pub fn line_utf16_span(&self, pi: usize, li: usize, total: u32) -> Range<u32> {
        let p = &self.paragraphs[pi];
        let start = p.start + p.lines[li].start;
        let end = p.lines.get(li + 1).map(|l| p.start + l.start)
            .or_else(|| self.paragraphs.get(pi + 1).map(|next| next.start))
            .unwrap_or(p.start + p.len);
        start..end.min(total).max(start)
    }
    /// Caret rect (width 0; the caller widens it by device pixels). At a line end / soft wrap, affinity picks the previous line end or the next line start.
    pub fn caret_rect(&self, pos: u32, affinity: Affinity) -> Rect {
        let Some((pi, li, rel)) = self.locate(pos, affinity) else {
            return Rect::new(self.content.x, self.content.y, 0.0, 0.0);
        };
        let l = &self.paragraphs[pi].lines[li];
        Rect::new(self.content.x + l.x_at(rel), self.line_top(pi, li), 0.0, l.height)
    }
    /// macOS `firstRectForCharacterRange:` / iOS `firstRect(for:)`: the rect of range on its first line, and the actual range cut at that line end.
    pub fn first_rect(&self, range: Range<u32>) -> (Rect, Range<u32>) {
        let Some((pi, li, rel)) = self.locate(range.start, Affinity::Downstream) else {
            return (Rect::new(self.content.x, self.content.y, 0.0, 0.0), range.start..range.start);
        };
        let p = &self.paragraphs[pi];
        let l = &p.lines[li];
        if let Some(run) = l.visual.iter().find(|r| r.span.contains(&rel)) {
            let end = range.end.min(p.start + run.span.end).max(range.start);
            let x = run.x(l.logical_x(rel));
            let y = run.x(l.logical_x(end - p.start));
            return (Rect::new(self.content.x + x.min(y), self.line_top(pi, li), (x-y).abs(), l.height), range.start..end);
        }
        let end = range.end.min(self.line_utf16_span(pi, li, self.text_len()).end).max(range.start);
        (self.line_rect(pi, li, rel..end - p.start, false), range.start..end)
    }
    fn line_rect(&self, pi: usize, li: usize, r: Range<u32>, highlight: bool) -> Rect {
        let p = &self.paragraphs[pi];
        let l = &p.lines[li];
        let x0 = l.x_at(r.start);
        let mut x1 = l.x_at(r.end);
        if highlight && r.end > p.len {
            x1 += l.height * if l.dir == Dir::Rtl { -0.25 } else { 0.25 };
        }
        Rect::new(self.content.x + x0.min(x1), self.line_top(pi, li), (x1 - x0).abs(), l.height)
    }
    /// Selection rects: split by line, marking first and last. When the selection crosses a paragraph-ending newline that line gets a small extra piece (like browsers).
    pub fn selection_rects(&self, range: Range<u32>) -> Vec<SelRect> {
        let mut out = vec![];
        let Some((first, line, _)) = self.locate(range.start, Affinity::Downstream) else { return out };
        for pi in first..self.paragraphs.len() {
            let p = &self.paragraphs[pi];
            for li in (if pi == first { line } else { 0 })..p.lines.len() {
                let span = self.line_utf16_span(pi, li, self.text_len());
                if span.start >= range.end { return out; }
                let s = range.start.max(span.start);
                let e = range.end.min(span.end);
                let l = &p.lines[li];
                if !l.visual.is_empty() {
                    for run in &l.visual {
                        let a = s.max(p.start + run.span.start);
                        let b = e.min(if run.span.end == l.end { span.end } else { p.start + run.span.end });
                        if a >= b { continue; }
                        let x = run.x(l.logical_x(a - p.start));
                        let y = run.x(l.logical_x(b - p.start));
                        out.push(SelRect {
                            rect: Rect::new(self.content.x + x.min(y), self.line_top(pi, li), (x-y).abs(), l.height),
                            is_start: a == range.start, is_end: b == range.end, dir: run.dir,
                        });
                    }
                } else if s < e {
                    out.push(SelRect {
                        rect: self.line_rect(pi, li, s - p.start..e - p.start, true),
                        is_start: s == range.start,
                        is_end: e == range.end,
                        dir: p.lines[li].dir,
                    });
                }
            }
        }
        out
    }
    /// Side-by-side blocks (table cells in a flex-row) share the same `top`: the blocks of `pi`'s row.
    fn row_of(&self, pi: usize) -> Range<usize> {
        let top = self.paragraphs[pi].top;
        let other = |p: &Arc<ParaGeom>| (p.top - top).abs() >= 1.0;
        let start = self.paragraphs[..pi].iter().rposition(other).map_or(0, |i| i + 1);
        let end = self.paragraphs[pi..].iter().position(other).map_or(self.paragraphs.len(), |i| pi + i);
        start..end
    }
    /// The block of `pi`'s row whose horizontal start best matches `lx`.
    fn column_at(&self, pi: usize, lx: f32) -> usize {
        let row = self.row_of(pi);
        let first = row.start;
        row.rev().find(|&i| self.paragraphs[i].lines.first().is_some_and(|l| l.x <= lx)).unwrap_or(first)
    }
    fn line_at(&self, x: f32, y: f32) -> Option<(usize, usize)> {
        if self.paragraphs.is_empty() {
            return None;
        }
        let ly = y - self.content.y;
        let lx = x - self.content.x;
        let pi = self.column_at(self.paragraphs.partition_point(|p| p.top <= ly).saturating_sub(1), lx);
        let p = &self.paragraphs[pi];
        if p.lines.is_empty() {
            return None;
        }
        let rel = ly - p.top;
        let li = p.lines.partition_point(|l| l.top <= rel).saturating_sub(1);
        Some((pi, li))
    }
    /// Hit testing (`closest_position`): nearest grapheme boundary and affinity (a point past the end of a wrapped line belongs to that line end).
    pub fn closest_position(&self, x: f32, y: f32) -> (u32, Affinity) {
        let Some((pi, li)) = self.line_at(x, y) else {
            return (0, Affinity::Downstream);
        };
        let p = &self.paragraphs[pi];
        let l = &p.lines[li];
        if pi + 1 == self.paragraphs.len() && li + 1 == p.lines.len() && y > self.line_top(pi, li) + l.height {
            return (p.start + l.end, Affinity::Upstream);
        }
        let rel = l.offset_at(x - self.content.x);
        let soft_end = li + 1 < p.lines.len();
        let aff = if soft_end && rel >= l.end { Affinity::Upstream } else { Affinity::Downstream };
        let rel = if soft_end && rel >= l.end { p.lines[li + 1].start.min(rel.max(l.end)) } else { rel };
        (p.start + rel, aff)
    }
    /// iOS `characterRange(at:)`: the grapheme under the point (None outside the text).
    pub fn character_range_at(&self, x: f32, y: f32) -> Option<Range<u32>> {
        let (pi, li) = self.line_at(x, y)?;
        let p = &self.paragraphs[pi];
        let l = &p.lines[li];
        let ly = y - self.content.y - p.top - l.top;
        if ly < 0.0 || ly > l.height {
            return None;
        }
        let lx = l.local_x(x - self.content.x);
        let k = l.clusters.partition_point(|c| c.x + c.w <= lx);
        let c = l.clusters.get(k)?;
        if lx < c.x {
            return None;
        }
        let s = p.start + l.start + c.off;
        Some(s..s + c.len)
    }
    /// Vertical movement (`vertical`): moves `lines` lines from pos (negative is up), keeping goal_x (sticky column). At the top / bottom it stops at the start / end of that paragraph. Side-by-side paragraphs (a table row) count as one line; goal_x picks the column.
    pub fn vertical(&self, pos: u32, affinity: Affinity, goal_x: Option<f32>, lines: i32) -> (u32, Affinity, f32) {
        let Some((mut pi, mut li, rel)) = self.locate(pos, affinity) else {
            return (pos, affinity, 0.0);
        };
        let gx = goal_x.unwrap_or_else(|| self.content.x + self.paragraphs[pi].lines[li].x_at(rel));
        let mut n = lines;
        while n > 0 {
            if li + 1 < self.paragraphs[pi].lines.len() {
                li += 1;
            } else {
                let next = self.row_of(pi).end;
                if next == self.paragraphs.len() {
                    let p = &self.paragraphs[pi];
                    return (p.start + p.len, Affinity::Downstream, gx);
                }
                pi = self.column_at(next, gx - self.content.x);
                li = 0;
            }
            n -= 1;
        }
        while n < 0 {
            if li > 0 {
                li -= 1;
            } else {
                let first = self.row_of(pi).start;
                if first == 0 {
                    return (self.paragraphs[pi].start, Affinity::Downstream, gx);
                }
                pi = self.column_at(first - 1, gx - self.content.x);
                li = self.paragraphs[pi].lines.len() - 1;
            }
            n += 1;
        }
        let p = &self.paragraphs[pi];
        let l = &p.lines[li];
        let rel = l.offset_at(gx - self.content.x);
        let soft_end = li + 1 < p.lines.len();
        let aff = if soft_end && rel >= l.end { Affinity::Upstream } else { Affinity::Downstream };
        let rel = if soft_end && rel >= l.end { p.lines[li + 1].start } else { rel.min(p.len) };
        (p.start + rel, aff, gx)
    }
    /// The [start, end) of a soft (displayed) line: end is the next line's start (or the paragraph end).
    pub fn line_range(&self, pos: u32, affinity: Affinity) -> Range<u32> {
        let Some((pi, li, _)) = self.locate(pos, affinity) else {
            return pos..pos;
        };
        let p = &self.paragraphs[pi];
        self.line_utf16_span(pi, li, p.start + p.len)
    }
    /// Visual line end (without hanging whitespace): where the End key lands.
    pub fn line_visual_end(&self, pos: u32, affinity: Affinity) -> u32 {
        let Some((pi, li, _)) = self.locate(pos, affinity) else { return pos };
        let p = &self.paragraphs[pi];
        p.start + p.lines[li].end
    }
    /// The [start, end) of a paragraph (hard line).
    pub fn para_range(&self, pos: u32) -> Range<u32> {
        match self.para_index(pos) {
            Some(pi) => {
                let p = &self.paragraphs[pi];
                p.start..p.start + p.len
            }
            None => pos..pos,
        }
    }
}

/// Published by T0 each frame (on change): field-to-window transform (including ancestors' presented scroll, transform animation, anchoring) and visible clip.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct FieldTransform {
    pub owner: i64,
    pub frame_seq: u64,
    pub to_window: Affine2,
    pub clip: Rect,
    pub visible: bool,
}

impl FieldTransform {
    /// Field-local rect → window coordinates (clipped to the visible area).
    pub fn to_window_rect(self, r: &Rect) -> Rect {
        self.to_window.apply_rect(r)
    }
    /// Window point → field-local.
    pub fn to_local(self, x: f32, y: f32) -> Option<(f32, f32)> {
        self.to_window.invert().map(|m| m.apply(x, y))
    }
}

/// Constructor for tests and glue: monospaced glyphs, lines cut at the given paragraph offsets, one cluster per code point (a surrogate pair is one).
pub fn monospace(text: &[u16], advance: f32, line_height: f32, wraps: &[u32]) -> TextGeometry {
    let mut paras = vec![];
    let mut start = 0usize;
    let mut top = 0.0f32;
    let mut i = 0usize;
    loop {
        let at_end = i >= text.len();
        if at_end || text[i] == 10 {
            let len = (i - start) as u32;
            let dir = Dir::paragraph(&text[start..i]);
            let mut breaks: Vec<u32> = wraps.iter().copied().filter(|&w| w > start as u32 && w < i as u32).map(|w| w - start as u32).collect();
            breaks.insert(0, 0);
            let mut lines = vec![];
            for (k, &ls) in breaks.iter().enumerate() {
                let le = breaks.get(k + 1).copied().unwrap_or(len);
                let mut clusters = vec![];
                let mut x = 0.0;
                let mut off = ls;
                while off < le {
                    let u = text[start + off as usize];
                    let n = if (0xd800..=0xdbff).contains(&u) { 2 } else { 1 };
                    clusters.push(Cluster { off: off - ls, len: n, x, w: advance });
                    x += advance;
                    off += n;
                }
                lines.push(LineGeom { start: ls, end: le, top: k as f32 * line_height, baseline: line_height * 0.8, height: line_height, x: 0.0, width: x, dir, visual: Box::default(), clusters: clusters.into() });
            }
            let p = ParaGeom { start: start as u32, len, top, lines: lines.into() }.resolve_bidi(&text[start..i]);
            top += p.height();
            paras.push(Arc::new(p));
            if at_end {
                break;
            }
            start = i + 1;
        }
        i += 1;
    }
    TextGeometry { owner: 0, text_rev: 0, layout_seq: 0, content: Rect::default(), paragraphs: paras.into(), runs: Arc::from(vec![]) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utf16;

    #[test]
    fn caret_first_rect_and_selection_rects_on_wrapped_lines() {
        // "hello world\nxy": the first paragraph wraps at 6
        let t = utf16("hello world\nxy");
        let g = monospace(&t, 10.0, 20.0, &[6]);
        assert_eq!(g.caret_rect(0, Affinity::Downstream), Rect::new(0.0, 0.0, 0.0, 20.0));
        // At a soft wrap: Downstream is at the next line start, Upstream at the previous line end
        assert_eq!(g.caret_rect(6, Affinity::Downstream), Rect::new(0.0, 20.0, 0.0, 20.0));
        assert_eq!(g.caret_rect(6, Affinity::Upstream), Rect::new(60.0, 0.0, 0.0, 20.0));
        assert_eq!(g.caret_rect(13, Affinity::Downstream), Rect::new(10.0, 40.0, 0.0, 20.0));
        let (r, actual) = g.first_rect(2..9);
        assert_eq!((r, actual), (Rect::new(20.0, 0.0, 40.0, 20.0), 2..6));
        let rects = g.selection_rects(2..13);
        assert_eq!(rects.len(), 3);
        assert!(rects[0].is_start && !rects[0].is_end);
        assert_eq!(rects[1].rect.y, 20.0);
        assert!(rects[2].is_end);
        let newline = g.selection_rects(11..12);
        assert!(newline[0].is_start && newline[0].is_end);
    }

    #[test]
    fn closest_position_vertical_and_ranges() {
        let t = utf16("hello world\nxy");
        let g = monospace(&t, 10.0, 20.0, &[6]);
        assert_eq!(g.closest_position(24.0, 5.0), (2, Affinity::Downstream));
        assert_eq!(g.closest_position(26.0, 5.0), (3, Affinity::Downstream));
        // A point past the end of a wrapped line belongs to the previous line end
        assert_eq!(g.closest_position(500.0, 5.0), (6, Affinity::Upstream));
        assert_eq!(g.closest_position(500.0, 45.0), (14, Affinity::Downstream));
        assert_eq!(g.character_range_at(12.0, 5.0), Some(1..2));
        assert_eq!(g.character_range_at(12.0, 500.0), None);
        // Vertical movement keeps the column
        let (p, _, gx) = g.vertical(3, Affinity::Downstream, None, 1);
        assert_eq!((p, gx), (9, 30.0));
        let (p, _, _) = g.vertical(9, Affinity::Downstream, Some(30.0), 1);
        assert_eq!(p, 14);
        let (p, _, _) = g.vertical(14, Affinity::Downstream, Some(30.0), -2);
        assert_eq!(p, 3);
        assert_eq!(g.vertical(1, Affinity::Downstream, None, -1).0, 0);
        assert_eq!(g.line_range(8, Affinity::Downstream), 6..11);
        assert_eq!(g.para_range(8), 0..11);
        assert_eq!(g.para_range(13), 12..14);
    }

    #[test]
    fn vertical_moves_by_row_in_a_table() {
        // A line, two rows of two cells, a line.
        let table = |rows: &[(f32, f32)], text: &str| {
            let mut g = monospace(&utf16(text), 10.0, 20.0, &[]);
            g.paragraphs = g.paragraphs.iter().zip(rows).map(|(p, &(top, x))| {
                let mut p = (**p).clone();
                p.top = top;
                p.lines[0].x = x;
                Arc::new(p)
            }).collect();
            g
        };
        let rows = [(0.0, 0.0), (20.0, 0.0), (20.0, 100.0), (40.0, 0.0), (40.0, 100.0), (60.0, 0.0)];
        let g = table(&rows, "p\nab\ncd\nef\ngh\nq");
        let line = |pos, x, n| g.para_range(g.vertical(pos, Affinity::Downstream, x, n).0).start;
        let (above, ab, cd, ef, gh, below) = (0, 2, 5, 8, 11, 14);
        assert_eq!(line(ab, None, 1), ef); // the cell below, not the one to the right
        assert_eq!(line(cd, None, 1), gh);
        assert_eq!(line(gh, None, -1), cd);
        assert_eq!(line(ef, None, 1), below);
        assert_eq!(line(gh, None, 1), below);
        assert_eq!(line(cd, None, -1), above);
        assert_eq!(line(below, Some(110.0), -1), gh); // the goal column picks the cell
        assert_eq!(line(ab, None, 2), below);
        let g = table(&rows[..5], "p\nab\ncd\nef\ngh");
        assert_eq!(g.vertical(ef, Affinity::Downstream, None, 1).0, ef + 2); // nothing below: the end of this cell
    }

    #[test]
    fn affine_inverse_round_trips() {
        let m = Affine2 { a: 2.0, b: 0.0, c: 0.0, d: 2.0, tx: 10.0, ty: 5.0 };
        let inv = m.invert().unwrap();
        let (x, y) = m.apply(3.0, 4.0);
        let (bx, by) = inv.apply(x, y);
        assert!((bx - 3.0).abs() < 1e-5 && (by - 4.0).abs() < 1e-5);
        let ft = FieldTransform { to_window: m, ..Default::default() };
        assert_eq!(ft.to_window_rect(&Rect::new(0.0, 0.0, 1.0, 1.0)), Rect::new(10.0, 5.0, 2.0, 2.0));
    }

    #[test]
    fn run_maps_translate_between_paragraph_and_node_offsets() {
        use crate::rich::{Leaf, Point, Rules, SurfaceSelection};
        let mut t = crate::surface::MainEditState::new();
        let sid = t.open_surface(vec![
            Leaf { id: 7, block: 1, text: Some(utf16("ab")), line_break: false },
            Leaf { id: 8, block: 1, text: None, line_break: false },
            Leaf { id: 9, block: 1, text: Some(utf16("cd")), line_break: false },
        ], Rules::default()).unwrap();
        let (s, c) = t.editable(sid).unwrap();
        assert_eq!(c.text(), utf16("ab\u{fffc}cd"));
        s.layout(c, monospace(&c.text(), 10.0, 20.0, &[]));
        assert_eq!(c.geometry().unwrap().runs.as_ref(), &[
            RunMap { para: 0, para_off: 0, len: 2, kind: RunKind::Text { node: 7, node_off: 0 } },
            RunMap { para: 0, para_off: 2, len: 1, kind: RunKind::Atomic { node: 8 } },
            RunMap { para: 0, para_off: 3, len: 2, kind: RunKind::Text { node: 9, node_off: 0 } },
        ]);
        let caret = |leaf, offset| {
            let head = Point { leaf, offset };
            SurfaceSelection::Text { anchor: head, head }
        };
        for (pos, leaf) in [(1, 7), (4, 9)] {
            c.set_selection(pos, pos, Affinity::Downstream, crate::Origin::Program);
            assert_eq!(s.selection(c), caret(leaf, 1));
        }
        assert!(s.select(c, 0, caret(9, 2)));
        assert_eq!(c.selection().range(), 5..5);
        assert!(!s.select(c, 0, caret(8, 0)));
    }

    #[test]
    fn side_by_side_table_cells_hit_test_by_x() {
        // Two table cells on the same row (`top = 40.0`): left cell at x=8 ("ab"), right cell at x=208 (empty).
        let left_g = monospace(&utf16("ab"), 10.0, 20.0, &[]);
        let right_g = monospace(&[], 10.0, 20.0, &[]);
        let mut p0 = (*left_g.paragraphs[0]).clone();
        p0.start = 0;
        p0.top = 40.0;
        p0.lines[0].x = 8.0;
        let mut p1 = (*right_g.paragraphs[0]).clone();
        p1.start = 3;
        p1.top = 40.0;
        p1.lines[0].x = 208.0;
        let mut g = TextGeometry::empty(1);
        g.paragraphs = Arc::from(vec![Arc::new(p0), Arc::new(p1)]);
        // Clicking inside left cell ("a" / empty space to the right of "ab") stays in left cell.
        assert_eq!(g.closest_position(12.0, 48.0).0, 0);
        assert_eq!(g.closest_position(120.0, 48.0).0, 2);
        // Clicking inside empty right cell lands in right cell (offset 3).
        assert_eq!(g.closest_position(250.0, 48.0).0, 3);
    }
}
