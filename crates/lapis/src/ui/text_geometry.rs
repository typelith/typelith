//! Geometry snapshot of text: after final layout, using the same line breaking as `text::emit` (`next_line`, `align_offset`, `run_width`),
//! the positions of each paragraph, line and cluster, for caret, selection, click positioning and input method geometry queries. Read-only over layout results and not part of measurement (Taffy's measure callback may break
//! lines several times with different available widths; geometry accepts only the final box width).
//!
//! Coordinates are relative to the text node's parent (the content box origin is the text node's position in the parent); offsets are UTF-16 indices into the paragraph's display text (after white-space processing).
//! Cluster boundaries are UAX #29 grapheme clusters (embedded lith-sans draws one glyph per code point, consistent with this; ligatures of platform shaping are interpolated proportionally).
//! Lines hidden by `truncate` / `line-clamp` are not produced (not clickable).
use super::text_layout::is_newline;
use super::tree::*;
use lapis_edit::geometry::{Cluster, Dir, LineGeom, ParaGeom, Rect, RunKind, RunMap, TextGeometry};
use std::sync::Arc;

/// Both layout paths emit absolute line coordinates. Split and rebase them once.
fn paragraphs(units: &[u16], lines: impl IntoIterator<Item = LineGeom>) -> Arc<[Arc<ParaGeom>]> {
    let mut paras = Vec::new();
    let mut current = Vec::new();
    let (mut start, mut top) = (0, 0.0);
    let mut dir = Dir::at(units, 0);
    for mut line in lines {
        let at = line.start as usize;
        if line.start > start && is_newline(units[at - 1]) {
            let crlf = units[start as usize..at].ends_with(&[13, 10]);
            let len = line.start - start - 1 - u32::from(crlf);
            paras.push(Arc::new(ParaGeom { start, len, top, lines: std::mem::take(&mut current).into() }.resolve_bidi(&units[start as usize..(start+len) as usize])));
            (start, top) = (line.start, line.top);
            dir = Dir::at(units, start);
        }
        line.start -= start;
        line.end -= start;
        line.top -= top;
        line.dir = dir;
        current.push(line);
    }
    paras.push(Arc::new(ParaGeom { start, len: units.len() as u32 - start, top, lines: current.into() }.resolve_bidi(&units[start as usize..])));
    paras.into()
}

impl Ui {
    /// Geometry and display text of the inline run containing text node h; None when not a valid text node.
    pub fn text_geometry(&mut self, h: i64) -> Option<(TextGeometry, Vec<u16>)> {
        if !self.valid(h) {
            return None;
        }
        let i = self.need(h);
        if self.kind_of(i) != K_TEXT {
            return None;
        }
        // a rich paragraph: one geometry over all its fragments
        if let Some(pl) = self.para_layout_of(i).filter(|pl| pl.owner != i) {
            return Some(self.rich_geometry(i, &pl));
        }
        let [fs, lh, fk] = self.font_key(h);
        let (units, _, _) = self.inline_slice(i, fk);
        let head = self.inline_head(i);
        let w = self.box_at(head, 2);
        let len = units.len() as u32;
        let clamp = if fk_nowrap(fk) { 0 } else { fk_clamp(fk) };
        let face = super::text::face_of(fk_face(fk));
        let base = super::text::baseline_face(face, fs, lh);
        // Measured once: a shape too long for the shape cache is made anew each time it is asked for.
        let run = self.measure_run(&units, fs, fk);
        let mut breaks = super::text_layout::LineCursor::default();
        let (mut cursor, mut line) = (Some(0), 0);
        let paras = paragraphs(&units, std::iter::from_fn(|| {
            if clamp != 0 && line == clamp { return None; }
            let start = cursor?;
            // the same tolerance as painting (`PAINT_WRAP_FIT`: boxes are rounded to 1/64 px), so the lines are the painted ones
            let laid = if start == len { super::text_layout::Line { end: start, width: 0.0, next: len } } else {
                self.next_line_by(&units, &mut breaks, start, w + super::tree::PAINT_WRAP_FIT, fk, &mut |ui: &mut Self, a, b| run.width(ui, &units, a, b, fs, fk))
            };
            let next = laid.next;
            let end = laid.end.clamp(start, len);
            let lw = laid.width;
            let offset = align_offset(fk, w, lw);
            let slice = &units[start as usize..end as usize];
            let bounds_g = lapis_edit::seg::grapheme_boundaries(slice);
            let mut clusters = Vec::with_capacity(bounds_g.len());
            let run = self.measure_run(slice, fs, fk);
            for pair in bounds_g.windows(2) {
                let x0 = run.width(self, slice, 0, pair[0], fs, fk);
                let x1 = run.width(self, slice, 0, pair[1], fs, fk);
                clusters.push(Cluster { off: pair[0], len: pair[1] - pair[0], x: x0 as f32, w: (x1 - x0) as f32 });
            }
            let geom = LineGeom {
                start, end, top: (line as f64 * lh) as f32, baseline: base as f32, height: lh as f32,
                x: offset as f32, width: lw as f32, dir: Dir::Ltr, visual: Box::default(), clusters: clusters.into(),
            };
            line += 1;
            // A trailing hard break leaves one more empty line for the caret.
            cursor = (next < len || (start < len && is_newline(units[len as usize - 1]))).then_some(next);
            Some(geom)
        }));
        // Fragments of an inline run: each text node's [a, b) in the paragraph text.
        let mut runs = vec![];
        let mut c = head;
        while c != 0 && self.kind_of(c) == K_TEXT {
            let (_, a, b) = self.inline_slice(c, fk);
            runs.push(RunMap { para: 0, para_off: a, len: b - a, kind: RunKind::Text { node: self.handle_of(c), node_off: 0 } });
            c = self.link(3, c);
        }
        let content = Rect::new(self.box_at(head, 0) as f32, self.box_at(head, 1) as f32, w as f32, self.box_at(head, 3) as f32);
        Some((
            TextGeometry { owner: self.handle_of(head), text_rev: 0, layout_seq: 0, content, paragraphs: paras, runs: runs.into() },
            units,
        ))
    }
}

impl Ui {
    /// The geometry of a rich paragraph, from its final layout: hard paragraphs split at the newlines, lines
    /// with their own heights and baselines (mixed sizes), clusters from each piece's shaping run, one run per text item.
    /// Coordinates are the queried text node's parent's (the owner's, or a span's: its box is the content box at (0, 0)).
    fn rich_geometry(&mut self, i: u32, pl: &super::inline::ParaLayout) -> (TextGeometry, Vec<u16>) {
        let units = pl.units.clone();
        let o = if self.link(0, i) == pl.owner { pl.origin } else { [0.0; 2] };
        let lh = pl.boxes[0].font[1] as f32;
        let mut measured: Option<(u32, RunMeasure)> = None;
        let lines = pl.lines.iter().enumerate().map(|(k, l)| {
            let mut clusters = vec![];
            for p in pl.pieces.iter().filter(|p| p.line == k as u32) {
                let r = pl.runs[p.run as usize];
                let run = &units[r.s as usize..r.e as usize];
                let slice = &units[p.s as usize..p.e as usize];
                let x0 = p.x - l.x;
                if measured.as_ref().is_none_or(|(at, _)| *at != p.run) {
                    measured = Some((p.run, self.measure_run(run, r.fs, r.fk)));
                }
                let shape = &measured.as_ref().unwrap().1;
                for pair in lapis_edit::seg::grapheme_boundaries(slice).windows(2) {
                    let a = shape.width(self, run, p.s - r.s, p.s - r.s + pair[0], r.fs, r.fk);
                    let b = shape.width(self, run, p.s - r.s, p.s - r.s + pair[1], r.fs, r.fk);
                    clusters.push(Cluster { off: p.s - l.start + pair[0], len: pair[1] - pair[0], x: x0 + a as f32, w: (b - a) as f32 });
                }
            }
            // an inline component is one cluster (U+FFFC: a selection end never falls inside it)
            for (a, it) in pl.atoms.iter().zip(pl.items.iter().filter_map(|it| match *it {
                super::inline::Item::Atomic { at, .. } => Some(at),
                _ => None,
            })) {
                if !a.clipped && a.line == k as u32 {
                    clusters.push(Cluster { off: it - l.start, len: 1, x: a.x - l.x, w: a.w });
                }
            }
            clusters.sort_by_key(|c| c.off);
            LineGeom {
                start: l.start, end: l.end, top: l.top, baseline: l.base, height: l.height,
                x: l.x, width: l.width, dir: Dir::Ltr, visual: Box::default(), clusters: clusters.into(),
            }
        });
        let empty = pl.lines.is_empty().then(|| LineGeom {
            start: 0, end: 0, top: 0.0, baseline: lh / 2.0, height: lh, x: 0.0, width: 0.0, dir: Dir::Ltr, visual: Box::default(), clusters: Box::new([]),
        });
        let paras = paragraphs(&units, lines.chain(empty));
        let runs: Vec<RunMap> = pl
            .items
            .iter()
            .filter_map(|it| match *it {
                super::inline::Item::Text { node, s, e, .. } if self.live_in_para(pl, node) => {
                    Some(RunMap { para: 0, para_off: s, len: e - s, kind: RunKind::Text { node: self.handle_of(node), node_off: 0 } })
                }
                super::inline::Item::Atomic { node, at, .. } if self.live_in_para(pl, node) => {
                    Some(RunMap { para: 0, para_off: at, len: 1, kind: RunKind::Atomic { node: self.handle_of(node) } })
                }
                _ => None,
            })
            .collect();
        let content = Rect::new(o[0], o[1], pl.width, pl.height);
        (TextGeometry { owner: self.handle_of(i), text_rev: 0, layout_seq: 0, content, paragraphs: paras, runs: runs.into() }, units)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lapis_edit::selection::Affinity;

    fn field(value: &str, width: f64) -> (Ui, i64) {
        let mut ui = Ui::default();
        ui.set_measure(Some(Box::new(EmbeddedFont)));
        let root = ui.create_element(1);
        let area = ui.create_element(K_TEXTAREA as i32);
        let units: Vec<u16> = value.encode_utf16().collect();
        let text = ui.create_text(units.clone());
        ui.insert(root, area, 0);
        ui.insert(area, text, 0);
        ui.set_field_text(area, units).unwrap();
        ui.set_style_value(area, 0, 1, width);
        ui.layout(root, 400.0, 400.0);
        (ui, text)
    }

    #[test]
    fn geometry_follows_the_drawn_lines_paragraphs_and_wraps() {
        let (mut ui, text) = field("ab cd\n\nef", 400.0);
        let (g, units) = ui.text_geometry(text).unwrap();
        assert_eq!(String::from_utf16_lossy(&units), "ab cd\n\nef");
        // Three paragraphs: ab cd, empty, ef
        assert_eq!(g.paragraphs.len(), 3);
        assert_eq!((g.paragraphs[0].start, g.paragraphs[0].len), (0, 5));
        assert_eq!((g.paragraphs[1].start, g.paragraphs[1].len), (6, 0));
        assert_eq!((g.paragraphs[2].start, g.paragraphs[2].len), (7, 2));
        let [fs, lh, fk] = ui.font_key(text);
        let w_ab = ui.run_width(&units, 0, 2, fs, fk) as f32;
        let c = g.caret_rect(2, Affinity::Downstream);
        assert!((c.x - w_ab).abs() < 0.01);
        assert_eq!(g.caret_rect(8, Affinity::Downstream).y, (2.0 * lh) as f32);
        assert_eq!(g.closest_position(0.0, (lh * 2.5) as f32).0, 7);
        // Trailing newline: the last paragraph is empty.
        let (mut ui, text) = field("x\n", 400.0);
        let (g, _) = ui.text_geometry(text).unwrap();
        assert_eq!(g.paragraphs.len(), 2);
        assert_eq!(g.caret_rect(2, Affinity::Downstream).y, lh as f32);
        // Soft wrap: in a narrow box "aaa bbb" wraps to two lines, the second from 4.
        let narrow = ui.run_width(&units_of("aaa b"), 0, 5, fs, fk);
        let (mut ui, text) = field("aaa bbb", narrow);
        let (g, _) = ui.text_geometry(text).unwrap();
        assert_eq!(g.paragraphs.len(), 1);
        assert_eq!(g.paragraphs[0].lines.len(), 2);
        assert_eq!(g.paragraphs[0].lines[1].start, 4);
        assert_eq!(g.caret_rect(4, Affinity::Upstream).y, 0.0);
        assert_eq!(g.caret_rect(4, Affinity::Downstream).y, lh as f32);
        // Empty field: one empty line
        let (mut ui, text) = field("", 400.0);
        let (g, _) = ui.text_geometry(text).unwrap();
        assert_eq!(g.paragraphs.len(), 1);
        assert_eq!(g.caret_rect(0, Affinity::Downstream).h, lh as f32);
    }

    fn units_of(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }

    /// A rich paragraph's selection spans its fragments (one geometry, every text node in `runs`), and the
    /// clusters follow the pieces (a span's left padding moves its text).
    #[test]
    fn a_rich_paragraph_has_one_geometry_over_its_fragments() {
        use super::super::style::*;
        let mut ui = Ui::default();
        ui.set_measure(Some(Box::new(EmbeddedFont)));
        let chip = StyleProps { mask: B_PADL, pad_l: 6.0, ..StyleProps::default() };
        let mut data = vec![-2.0, 2.0, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 0.0, 1.0];
        data.extend([0.0; 7]);
        data.extend(chip.fields());
        ui.register_styles(&data).unwrap();
        let root = ui.create_element(1);
        let p = ui.create_element(2);
        ui.insert(root, p, 0);
        let a = ui.create_text(units_of("ab "));
        ui.insert(p, a, 0);
        let s = ui.create_element(2);
        ui.set_style(s, 1);
        ui.insert(p, s, 0);
        let b = ui.create_text(units_of("cd"));
        ui.insert(s, b, 0);
        ui.layout(root, 400.0, 400.0);
        let (ga, units) = ui.text_geometry(a).unwrap();
        let (gb, _) = ui.text_geometry(b).unwrap();
        assert_eq!(String::from_utf16_lossy(&units), "ab cd");
        assert_eq!(ga.runs.len(), 2);
        assert_eq!(ga.paragraphs, gb.paragraphs);
        let [fs, _, fk] = ui.font_key(a);
        let w = ui.run_width(&units_of("ab "), 0, 3, fs, fk) as f32;
        let c = &ga.paragraphs[0].lines[0].clusters;
        assert_eq!(c.len(), 5);
        assert!((c[3].x - (w + 6.0)).abs() < 1e-4, "the span's padding before 'c'");
        assert_eq!(ga.closest_position(c[3].x + 0.5, 4.0).0, 3);
    }

    #[test]
    fn clusters_keep_emoji_together() {
        let (mut ui, text) = field("😀\r\nb", 400.0);
        let (g, _) = ui.text_geometry(text).unwrap();
        assert_eq!(g.first_rect(2..5).1, 2..4);
        let (mut ui, text) = field("a😀b", 400.0);
        let (g, _) = ui.text_geometry(text).unwrap();
        let l = &g.paragraphs[0].lines[0];
        assert_eq!(l.clusters.iter().map(|c| (c.off, c.len)).collect::<Vec<_>>(), vec![(0, 1), (1, 2), (3, 1)]);
        assert_eq!(g.closest_position(l.clusters[1].x + 0.1, 1.0).0, 1);
    }
}
