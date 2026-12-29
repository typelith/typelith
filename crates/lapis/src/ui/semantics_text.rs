//! Text ranges of inputs (UI worker side): AccessKit's standard fields. Under an input, one virtual `TextRun` node per line
//! (`value`, `character_lengths`, `character_positions` / `character_widths`, `word_starts`: UAX #29 word starts, as the editor's `seg`), and the input carries `text_selection`.
//! Geometry comes from the `TextGeometry` the UI worker publishes (`LineGeom.clusters`), selection from `EditCore`; macOS (`accesskit_macos`) and
//! Linux (AT-SPI) read the same fields. A grapheme cluster is a character; hanging trailing space and the paragraph's final newline each count as one (width 0).
//!
//! - **Virtual ids**: bit 62 = text line, bits 27–61 are the input's `NodeId`, low 27 bits the line number (a line occupies at least one UTF-16 unit).
//! - **Password fields**: characters are dots (one per grapheme cluster); the plain text never enters the tree.
//! - **Conversion table** ([`RunTable`]): UTF-16 offset of each character start per line, used to convert a screen reader's `SetTextSelection` back to `EditCore` offsets.
use accesskit::{Node, NodeId, Rect, Role, TextDirection, TextPosition, TextSelection};
use lapis_edit::geometry::TextGeometry;
use std::sync::Arc;

/// Text state of an input's edit field (`Geometry::text`).
#[derive(Clone, Debug)]
pub struct FieldText {
    pub geometry: Arc<TextGeometry>,
    /// Text the geometry offsets refer to (UTF-16); for password fields only the cluster boundaries are used
    pub text: Vec<u16>,
    pub secure: bool,
    /// Node showing the text (handle; 0 = unknown): geometry coordinates are its parent's (the wrapper; TS moves it with `left: -scrollX` when a single-line input scrolls horizontally)
    pub text_node: i64,
    /// Selection (UTF-16, `EditCore` offsets)
    pub anchor: u32,
    pub focus: u32,
}

impl FieldText {
    /// Reassemble only when this key changes: layout number, text version it is based on, selection.
    pub fn key(&self) -> (u64, u64, u32, u32, usize) {
        (self.geometry.layout_seq, self.geometry.text_rev, self.anchor, self.focus, self.text.len())
    }
}

/// Conversion table of one line: UTF-16 offsets of character starts, plus the line end (start of the next line).
#[derive(Clone, Debug, PartialEq)]
pub struct RunTable {
    pub id: NodeId,
    pub starts: Vec<u32>,
}

impl RunTable {
    fn end(&self) -> u32 {
        *self.starts.last().unwrap_or(&0)
    }
}

const RUN: u64 = 1 << 62;
const LINE_BITS: u32 = 27;

/// Virtual id of line `line` of input `owner`.
pub fn run_id(owner: NodeId, line: usize) -> NodeId {
    NodeId(RUN | owner.0 << LINE_BITS | line as u64)
}

/// Whether this is the virtual id of a text line.
pub fn is_run_id(id: NodeId) -> bool {
    id.0 & RUN != 0
}

/// UTF-16 offset → text position (at the junction of two lines the start of the later one; past the end, the end of the last line).
pub fn position(runs: &[RunTable], p: u32) -> Option<TextPosition> {
    let last = runs.last()?;
    for r in runs {
        if p < r.end() {
            let k = r.starts.partition_point(|s| *s <= p).saturating_sub(1);
            return Some(TextPosition { node: r.id, character_index: k.min(r.starts.len() - 1) });
        }
    }
    Some(TextPosition { node: last.id, character_index: last.starts.len().saturating_sub(1) })
}

/// Text position → UTF-16 offset (converts a screen reader's `SetTextSelection`).
pub fn offset(runs: &[RunTable], pos: TextPosition) -> Option<u32> {
    let r = runs.iter().find(|r| r.id == pos.node)?;
    r.starts.get(pos.character_index.min(r.starts.len() - 1)).copied()
}

/// Text line nodes and conversion tables of an input. `origin` is the top left of the geometry coordinate system (parent of the text node) in root coordinates (points; line bounds share the input's space),
/// including the horizontal scroll of a single-line input.
pub fn runs(owner: NodeId, origin: (f64, f64), t: &FieldText) -> (Vec<(NodeId, Node)>, Vec<RunTable>) {
    let g = &t.geometry;
    let (ox, oy) = (origin.0 + f64::from(g.content.x), origin.1 + f64::from(g.content.y));
    let mut nodes = Vec::new();
    let mut tables = Vec::new();
    let total = t.text.len() as u32;
    let paras = &g.paragraphs;
    let word_starts: Vec<u32> = if t.secure { Vec::new() } else { lapis_edit::seg::word_segments(&t.text).into_iter().filter(|w| w.2).map(|w| w.0).collect() };
    for (pi, p) in paras.iter().enumerate() {
        for (li, l) in p.lines.iter().enumerate() {
            let line_no = nodes.len();
            let std::ops::Range { start: a, end: b } = g.line_utf16_span(pi, li, total);
            let mut value = String::new();
            let mut lengths = Vec::new();
            let mut positions = Vec::new();
            let mut widths = Vec::new();
            let mut starts = Vec::new();
            // AccessKit lengths are bytes (u8). Split only at scalar boundaries;
            // continuation chunks share the cluster's trailing edge.
            let mut push = |mut s: u32, e: u32, mut x: f32, mut w: f32, loose: bool| {
                if s >= e { return; }
                let mut bytes = 0;
                for ch in char::decode_utf16(t.text[s as usize..e as usize].iter().copied()) {
                    let ch = ch.unwrap_or(char::REPLACEMENT_CHARACTER);
                    if loose || bytes + ch.len_utf8() > 255 { bytes = 0; }
                    if bytes == 0 {
                        starts.push(s);
                        positions.push(x);
                        widths.push(w);
                        x += w;
                        w = 0.0;
                        lengths.push(0);
                    }
                    if !t.secure || bytes == 0 {
                        let shown = if t.secure { '•' } else { ch };
                        value.push(shown);
                        bytes += shown.len_utf8();
                        *lengths.last_mut().unwrap() = bytes as u8;
                    }
                    s += ch.len_utf16() as u32;
                }
            };
            let mut at = a;
            for c in &l.clusters {
                let (s, e) = (a + c.off, a + c.off + c.len);
                if s < at || e > b || c.len == 0 { continue; }
                push(at, s, c.x, 0.0, true);
                push(s, e, c.x, c.w, false);
                at = e;
            }
            push(at, b, l.width, 0.0, true);
            // word starts: the characters where a UAX #29 word begins (the editor's segmentation; none in a password)
            let words: Vec<u8> = starts.iter().enumerate().filter(|(k, s)| *k < 256 && word_starts.binary_search(s).is_ok()).map(|(k, _)| k as u8).collect();
            starts.push(b);
            let id = run_id(owner, line_no);
            let mut n = Node::new(Role::TextRun);
            let top = oy + f64::from(p.top + l.top);
            let left = ox + f64::from(l.x);
            n.set_bounds(Rect::new(left, top, left + f64::from(l.width.max(0.0)), top + f64::from(l.height)));
            n.set_value(value);
            n.set_character_lengths(lengths);
            n.set_character_positions(positions);
            n.set_character_widths(widths);
            n.set_word_starts(words);
            n.set_text_direction(match l.dir {
                lapis_edit::geometry::Dir::Ltr => TextDirection::LeftToRight,
                lapis_edit::geometry::Dir::Rtl => TextDirection::RightToLeft,
            });
            nodes.push((id, n));
            tables.push(RunTable { id, starts });
        }
    }
    if nodes.is_empty() {
        let id = run_id(owner, 0);
        let mut n = Node::new(Role::TextRun);
        n.set_bounds(Rect::new(ox, oy, ox, oy + f64::from(g.content.h)));
        n.set_value(String::new());
        n.set_character_lengths(Vec::<u8>::new());
        nodes.push((id, n));
        tables.push(RunTable { id, starts: vec![0] });
    }
    (nodes, tables)
}

/// Selection of an input (text positions).
pub fn selection(tables: &[RunTable], t: &FieldText) -> Option<TextSelection> {
    Some(TextSelection { anchor: position(tables, t.anchor)?, focus: position(tables, t.focus)? })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use accesskit::{Node, Role, TreeId, TreeInfo, TreeUpdate};
    use lapis_edit::geometry::{Cluster, Dir, LineGeom, ParaGeom, Rect as GRect};

    fn line(start: u32, end: u32, top: f32, n: u32) -> LineGeom {
        let clusters: Vec<Cluster> = (0..n).map(|i| Cluster { off: i, len: 1, x: i as f32 * 10.0, w: 10.0 }).collect();
        LineGeom { start, end, top, baseline: top + 12.0, height: 16.0, x: 0.0, width: n as f32 * 10.0, dir: Dir::Ltr, visual: Box::default(), clusters: clusters.into() }
    }

    /// "ab cd\nx": the first paragraph wraps after "ab " (hanging space), the second is one line.
    pub(crate) fn field(anchor: u32, focus: u32) -> FieldText {
        let text: Vec<u16> = "ab cd\nx".encode_utf16().collect();
        let p0 = ParaGeom { start: 0, len: 5, top: 0.0, lines: vec![line(0, 2, 0.0, 2), line(3, 5, 16.0, 2)].into() };
        let p1 = ParaGeom { start: 6, len: 1, top: 32.0, lines: vec![line(0, 1, 0.0, 1)].into() };
        let geometry = Arc::new(TextGeometry {
            owner: 7,
            text_rev: 1,
            layout_seq: 1,
            content: GRect::new(4.0, 2.0, 100.0, 48.0),
            paragraphs: vec![Arc::new(p0), Arc::new(p1)].into(),
            runs: Vec::new().into(),
        });
        FieldText { geometry, text, secure: false, text_node: 0, anchor, focus }
    }

    #[test]
    fn lines_become_text_runs_with_character_data() {
        let t = field(4, 4);
        let (nodes, tables) = runs(NodeId(7), (10.0, 20.0), &t);
        let values: Vec<_> = nodes.iter().map(|(_, n)| n.value().unwrap().to_owned()).collect();
        assert_eq!(values, ["ab ", "cd\n", "x"]);
        assert_eq!(nodes[1].1.character_lengths(), &[1, 1, 1]);
        assert_eq!(nodes[1].1.character_positions(), Some(&[0.0, 10.0, 20.0][..]));
        assert_eq!(nodes[1].1.character_widths(), Some(&[10.0, 10.0, 0.0][..]));
        assert_eq!(nodes[0].1.word_starts(), &[0]);
        assert_eq!(nodes[1].1.word_starts(), &[0]);
        assert_eq!(nodes[2].1.word_starts(), &[0]);
        assert_eq!(nodes[1].1.bounds(), Some(Rect::new(14.0, 38.0, 34.0, 54.0)));
        assert!(nodes.iter().all(|(id, _)| is_run_id(*id)));
        assert_eq!(tables[0].starts, [0, 1, 2, 3]);
        assert_eq!(tables[1].starts, [3, 4, 5, 6]);
        let mut crlf = t.clone();
        crlf.text.insert(5, 13);
        Arc::make_mut(&mut Arc::make_mut(&mut Arc::make_mut(&mut crlf.geometry).paragraphs)[1]).start = 7;
        assert_eq!(runs(NodeId(7), (0., 0.), &crlf).0[1].1.value(), Some("cd\r\n"));
        // UTF-16 ↔ positions: a soft wrap goes to the next line's start, the end to the last line's end
        assert_eq!(position(&tables, 3), Some(TextPosition { node: tables[1].id, character_index: 0 }));
        assert_eq!(position(&tables, 5), Some(TextPosition { node: tables[1].id, character_index: 2 }));
        assert_eq!(position(&tables, 7), Some(TextPosition { node: tables[2].id, character_index: 1 }));
        for p in 0..=7 {
            assert_eq!(offset(&tables, position(&tables, p).unwrap()), Some(p), "{p}");
        }
    }

    #[test]
    fn every_line_of_a_long_text_has_its_own_id() {
        // 65536 line breaks and an "x"
        let mut t = field(0, 0);
        t.text = lapis_edit::utf16(&("\n".repeat(65536) + "x"));
        let paragraphs: Vec<_> = (0..65537).map(|i| Arc::new(ParaGeom { start: i, len: i / 65536, top: 0., lines: vec![line(0, i / 65536, 0., i / 65536)].into() })).collect();
        Arc::make_mut(&mut t.geometry).paragraphs = paragraphs.into();
        let (nodes, tables) = runs(NodeId(7), (0., 0.), &t);
        assert!(nodes.iter().all(|(id, _)| is_run_id(*id)));
        assert_eq!(nodes.iter().map(|(id, _)| *id).collect::<std::collections::HashSet<_>>().len(), 65537);
        for p in [0, 65534, 65535, 65536, 65537] {
            assert_eq!(offset(&tables, position(&tables, p).unwrap()), Some(p), "{p}");
        }
        assert_ne!(run_id(NodeId(7), 65536), run_id(NodeId(8), 0));
    }

    #[test]
    fn word_starts_follow_uax29() {
        let mut t = field(0, 0);
        t.text = "hi, (yo)".encode_utf16().collect();
        let p = ParaGeom { start: 0, len: 8, top: 0.0, lines: vec![line(0, 8, 0.0, 8)].into() };
        t.geometry = Arc::new(TextGeometry { paragraphs: vec![Arc::new(p)].into(), ..(*t.geometry).clone() });
        let (nodes, _) = runs(NodeId(7), (0.0, 0.0), &t);
        assert_eq!(nodes[0].1.value(), Some("hi, (yo)"));
        assert_eq!(nodes[0].1.word_starts(), &[0, 5], "punctuation does not start a word");
        t.text = lapis_edit::utf16(&format!("a{}", "\u{301}".repeat(128)));
        let mut l = line(0, 129, 0., 1);
        l.clusters[0].len = 129;
        Arc::make_mut(&mut t.geometry).paragraphs = vec![Arc::new(ParaGeom { start: 0, len: 129, top: 0., lines: vec![l].into() })].into();
        let (nodes, _) = runs(NodeId(7), (0., 0.), &t);
        assert_eq!(nodes[0].1.character_lengths(), &[255, 2]);
    }

    #[test]
    fn accesskit_reads_the_caret_and_the_text() {
        let t = field(1, 4);
        let (lines, tables) = runs(NodeId(2), (0.0, 0.0), &t);
        let mut root = Node::new(Role::Window);
        root.set_children(vec![NodeId(2)]);
        let mut input = Node::new(Role::MultilineTextInput);
        input.set_children(lines.iter().map(|(id, _)| *id).collect::<Vec<_>>());
        input.set_text_selection(selection(&tables, &t).unwrap());
        let mut nodes = vec![(NodeId(1), root), (NodeId(2), input)];
        nodes.extend(lines);
        let tree = accesskit_consumer::Tree::new(TreeUpdate { nodes, tree: Some(TreeInfo::new(NodeId(1))), tree_id: TreeId::ROOT, focus: NodeId(2) }, true);
        let state = tree.state();
        let n = state.node_by_tree_local_id(NodeId(2), TreeId::ROOT).unwrap();
        assert!(n.supports_text_ranges());
        assert_eq!(n.document_range().text(), "ab cd\nx");
        assert_eq!(n.text_selection_anchor().unwrap().to_global_usv_index(), 1);
        assert_eq!(n.text_selection_focus().unwrap().to_global_usv_index(), 4);
        assert_eq!(n.text_selection().unwrap().text(), "b c");
    }

    #[test]
    fn a_password_shows_bullets_only() {
        let mut t = field(0, 0);
        t.secure = true;
        t.text = vec![0; t.text.len()];
        let (nodes, _) = runs(NodeId(7), (0.0, 0.0), &t);
        assert_eq!(nodes[0].1.value(), Some("\u{2022}\u{2022}\u{2022}"));
    }
}
