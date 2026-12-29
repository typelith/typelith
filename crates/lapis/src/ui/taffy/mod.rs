//! Taffy layout backend: the layout engine.
//!
//! Taffy's low-level traits are implemented on Lapis's own node tree: there is no mirrored `TaffyTree`.
//! Each layout slot has a side-table row (`TNode`) with Taffy's per-node cache, the children that take part in layout,
//! the computed font, and the box Taffy wrote. Boxes are quantized to 1/64 px when written; Taffy's
//! cache keeps the unrounded values, so incremental and fresh layout stay bit-identical.
//!
//! `LITH_UI_LAYOUT_VERIFY=1` checks incremental layout against a fresh layout.

mod style;
mod tree;

#[cfg(test)]
mod tests;

use super::tree::*;
use ::taffy::Cache;

/// One slot's Taffy state.
#[derive(Default)]
pub(crate) struct TNode {
    pub(crate) cache: Cache,
    /// The children Taffy sees (`TraversePartialTree`): not `display: none`, not followers of an inline text run.
    pub(crate) kids: Vec<u32>,
    pub(crate) kids_ok: bool,
    /// Font id inherited from the parent (what `Node::font` holds; 0 = not computed yet).
    pub(crate) font: u32,
    /// Font id of the node's own computed font (what its children inherit; 0 = recompute).
    pub(crate) own: u32,
    /// The box Taffy wrote ([x, y, w, h], relative to the parent; `fixed` in window coordinates) and the extent.
    pub(crate) bx: [f32; 4],
    /// Before translate. Reapplying a translation from this position avoids accumulating rounding errors.
    pub(crate) origin: [f32; 2],
    pub(crate) ext: [f32; 2],
    /// Text leaf: the text size measured by the last full layout. Field-sizing input: the field text's natural size
    /// plus padding and border (it stays the scroll extent when min / max clamp the box).
    pub(crate) content: Option<[f32; 2]>,
    /// The resolved end margins (right, bottom) of the last full layout, for the parent's extent.
    pub(crate) margin_end: [f32; 2],
    /// A container's flow extent from its last full layout (`after_perform`): the end of the in-flow children's margin
    /// boxes plus its end padding and border, at least its own size.
    pub(crate) flow_ext: [f32; 2],
    /// How far a container's visible content reached from its border box origin in that layout.
    pub(crate) flow_far: [f32; 2],
    /// How far the node and what shows outside it reach: its size when it clips (a parent's scroll extent counts this).
    pub(crate) reach: [f32; 2],
    /// Text leaf: the last text measurements (`measure_text`), keyed by the known size and available space bits. Taffy
    /// measures a leaf and then lays it out with the same constraints (its cache keeps the two run modes apart), and text
    /// measurement is the expensive part of both. Cleared with `cache` (`clear`): text, font and style changes all clear it.
    pub(crate) text_memo: [Option<([[u32; 2]; 4], [f32; 2], [f32; 2])>; 2],
    /// A paragraph owner: a leaf measured by its paragraph; `para` is its width-independent preparation
    /// (cleared with `cache`: any change inside the paragraph clears the owner's cache through `taffy_mark`).
    pub(crate) is_para: bool,
    pub(crate) para: Option<std::sync::Arc<super::inline::Para>>,
    /// A paragraph owner: its inline components' sizes per measurement (sizing mode and percentage basis).
    pub(crate) atom_memo: Vec<([u32; 2], std::sync::Arc<super::inline::AtomSizes>)>,
    /// An inline component of a paragraph: set when its owner flattens the paragraph, cleared when it is no
    /// longer one (its own change, or its parent laid out as an ordinary container).
    pub(crate) is_atom: bool,
    /// A measurement laid out an inline component below this node (for its baseline) after this node's cached full
    /// layout was stored: that layout no longer matches the boxes below it, so the next full layout runs again (`cache_get`).
    pub(crate) relayout: bool,
}

impl TNode {
    /// Clears Taffy's cache and the measurements kept beside it.
    #[inline]
    pub(crate) fn clear(&mut self) {
        self.clear_sizes();
        self.para = None;
    }
    /// Clears the cached sizes but keeps a paragraph's preparation: a change inside one of its inline components changes
    /// their sizes, not the paragraph's items.
    #[inline]
    pub(crate) fn clear_sizes(&mut self) {
        self.cache.clear();
        self.relayout = false;
        self.text_memo = [None, None];
        self.atom_memo.clear();
    }
}

/// A TNode contains a large cache. Keep the rows dense even when mount anchors
/// interleave every pair of elements. The small index uses the Ui slot directly.
#[derive(Default)]
pub(crate) struct LayoutRows {
    slots: Vec<u32>,
    rows: Vec<TNode>,
    free: Vec<u32>,
}

impl LayoutRows {
    fn len(&self) -> usize { self.slots.len() }

    #[cfg(any(feature = "rt", test))]
    pub(crate) fn get(&self, slot: usize) -> Option<&TNode> {
        self.rows.get(*self.slots.get(slot)? as usize)
    }

    fn get_mut(&mut self, slot: usize) -> Option<&mut TNode> {
        self.rows.get_mut(*self.slots.get(slot)? as usize)
    }

    // New slots are populated lazily by taffy_prepare. Reused slots already
    // inside the prepared range may need a row immediately for invalidation.
    pub(crate) fn reuse(&mut self, slot: u32, kind: u32) {
        if matches!(kind, K_FREE | K_MARKER) { return; }
        let Some(entry) = self.slots.get_mut(slot as usize) else { return };
        *entry = self.free.pop().unwrap_or_else(|| {
            self.rows.push(TNode::default());
            (self.rows.len() - 1) as u32
        });
    }

    pub(crate) fn release(&mut self, slot: u32) {
        if let Some(row) = self.get_mut(slot as usize) {
            *row = TNode::default();
            self.free.push(std::mem::replace(&mut self.slots[slot as usize], u32::MAX));
        }
    }
}

impl std::ops::Index<usize> for LayoutRows {
    type Output = TNode;
    fn index(&self, slot: usize) -> &TNode { &self.rows[self.slots[slot] as usize] }
}

impl std::ops::IndexMut<usize> for LayoutRows {
    fn index_mut(&mut self, slot: usize) -> &mut TNode { &mut self.rows[self.slots[slot] as usize] }
}

/// The Taffy backend's session state.
pub(crate) struct State {
    pub(crate) verify: bool,
    pub(crate) nodes: LayoutRows,
    /// The layout root of the last layout (its style is overridden: viewport size, no margins, positioned).
    pub(crate) root: u32,

}

impl State {
    pub(crate) fn from_env() -> State {
        let mut s = State::new();
        s.verify = std::env::var("LITH_UI_LAYOUT_VERIFY").is_ok_and(|v| v == "1");
        s
    }

    pub(crate) fn new() -> State {
        State { verify: false, nodes: LayoutRows::default(), root: 0 }
    }

    /// The side table is in use after the first layout.
    #[inline]
    pub(crate) fn active(&self) -> bool {
        !self.nodes.rows.is_empty()
    }

    pub(crate) fn invalidate_all(&mut self) {
        for n in &mut self.nodes.rows {
            n.clear();
            n.kids_ok = false;
            n.own = 0;
        }
    }

    pub(crate) fn mark_live_fonts(&self, live: &mut [bool]) {
        for &row_idx in &self.nodes.slots {
            let Some(n) = self.nodes.rows.get(row_idx as usize) else { continue };
            if let Some(slot) = live.get_mut(n.font as usize) { *slot = true; }
            if let Some(slot) = live.get_mut(n.own as usize) { *slot = true; }
            if let Some(p) = &n.para {
                for b in &p.boxes {
                    if let Some(slot) = live.get_mut(b.fid as usize) { *slot = true; }
                    if let Some(slot) = live.get_mut(b.inh as usize) { *slot = true; }
                }
            }
        }
    }

    /// Update both copies of the translated coordinate from the same rounded origin.
    pub(crate) fn translate(&mut self, i: u32, k: usize, value: f32) -> Option<f32> {
        let n = self.nodes.get_mut(i as usize)?;
        n.bx[k] = n.origin[k] + value;
        Some(n.bx[k])
    }
}

/// Quantize a Taffy length to 1/64 px (Chrome's LayoutUnit).
#[inline]
pub(crate) fn q(v: f32) -> f32 {
    // Beyond 2^17 the spacing is already at least 1/64. Avoid overflowing the scale step.
    if v.abs() >= 131072.0 { v } else { (v * 64.0).round() / 64.0 }
}

impl Ui {
    /// `mark_layout` for the Taffy side table: the node's cache and every ancestor's (an ancestor's cached sizes include
    /// this subtree), the child lists of the node and its parent (display / inline-run membership may have changed),
    /// and the node's own font (its style changed).
    pub(crate) fn taffy_mark(&mut self, i: u32) {
        // A slot allocated since the last layout has no row yet (it gets a fresh one), but its ancestors' caches must go.
        if let Some(n) = self.taffy.nodes.get_mut(i as usize) {
            n.clear();
            n.kids_ok = false;
            n.own = 0;
            n.is_atom = false;
        }
        let mut p = self.link(0, i);
        if let Some(n) = self.taffy.nodes.get_mut(p as usize) {
            n.kids_ok = false;
        }
        // a change inside an inline component (below it, not the component itself) changes its size, not the items of
        // the paragraph around it: the owner keeps its preparation
        let mut in_atom = false;
        while p != 0 && (p as usize) < self.taffy.nodes.len() {
            if in_atom {
                self.taffy.nodes[p as usize].clear_sizes();
            } else {
                self.taffy.nodes[p as usize].clear();
            }
            in_atom |= self.taffy.nodes[p as usize].is_atom;
            // a change anywhere inside a paragraph can change whether its owner still is one
            if self.kind_of(p) == super::inline::K_TEXT_EL {
                self.taffy.nodes[p as usize].kids_ok = false;
            }
            p = self.link(0, p);
        }
    }

    fn taffy_prepare(&mut self, r: u32) {
        let from = self.taffy.nodes.len();
        if from < self.nodes.len() {
            self.taffy.nodes.slots.resize(self.nodes.len(), u32::MAX);
            for i in from as u32..self.nodes.len() as u32 {
                self.taffy.nodes.reuse(i, self.kind_of(i));
            }
        }
        if self.taffy.root != r {
            // The old and new roots' styles are read differently (viewport size, no margins): drop their cached results.
            let old = self.taffy.root;
            self.taffy.root = r;
            if old != 0 && (old as usize) < self.nodes.len() && !matches!(self.kind_of(old), K_FREE | K_MARKER) {
                self.taffy_mark(old);
            }
            self.taffy_mark(r);
        }
    }

    /// Taffy writes the node boxes.
    pub(crate) fn taffy_layout(&mut self, r: u32, width: f64, height: f64) {
        self.taffy_prepare(r);
        tree::run(self, r, width, height);
        if self.taffy.verify {
            self.taffy_verify(r, width, height);
        }
    }

    /// The boxes and extents Taffy wrote for the laid-out tree under `r` (a `display: none` node's subtree is skipped:
    /// it keeps its earlier boxes).
    pub(crate) fn taffy_boxes(&self, r: u32) -> Vec<(u32, [f32; 6])> {
        let mut out = Vec::new();
        let mut stack = vec![r];
        while let Some(i) = stack.pop() {
            let t = &self.taffy.nodes[i as usize];
            out.push((i, [t.bx[0], t.bx[1], t.bx[2], t.bx[3], t.ext[0], t.ext[1]]));
            if self.hidden_at(i) {
                continue;
            }
            let mut c = self.link(1, i);
            while c != 0 {
                stack.push(c);
                c = self.link(3, c);
            }
        }
        out
    }

    /// LITH_UI_LAYOUT_VERIFY=1: after an incremental layout, clear every Taffy cache, lay out again from scratch,
    /// and compare every box. A difference means a cache that should have been cleared was not: report it and panic.
    fn taffy_verify(&mut self, r: u32, width: f64, height: f64) {
        let before = self.taffy_boxes(r);
        // The rich paragraphs' fragment tables too (lines, pieces, fragments, inline components, ellipsis)
        let paras_before = self.para_tables(&before);
        self.taffy.invalidate_all();
        tree::run(self, r, width, height);
        let after = self.taffy_boxes(r);
        let paras_after = self.para_tables(&after);
        let mut bad = Vec::new();
        for ((i, a), (_, b)) in before.iter().zip(&after) {
            if a != b {
                bad.push(format!("  node {} ({}) kind {} style {}: incremental {a:?} fresh {b:?}", self.handle_of(*i), self.node_path(*i, r), self.kind_of(*i), self.style_base(*i)));
            }
        }
        for ((i, a), (_, b)) in paras_before.iter().zip(&paras_after) {
            if a != b {
                bad.push(format!("  paragraph {} ({}): incremental fragment table {a} fresh {b}", self.handle_of(*i), self.node_path(*i, r)));
            }
        }
        if paras_before.len() != paras_after.len() {
            bad.push(format!("  rich paragraphs: incremental {} fresh {}", paras_before.len(), paras_after.len()));
        }
        if before.len() != after.len() || !bad.is_empty() {
            panic!("lapis: LITH_UI_LAYOUT_VERIFY: incremental Taffy layout differs from a fresh layout:\n{}", bad.join("\n"));
        }
    }

    /// The fragment tables of the rich paragraphs among `boxes` (owner, table as text) for `taffy_verify`.
    fn para_tables(&self, boxes: &[(u32, [f32; 6])]) -> Vec<(u32, String)> {
        boxes
            .iter()
            .filter_map(|(i, _)| self.paras.get(i).map(|pl| (*i, format!("{:?} {:?} {:?} {:?} {:?} {:?} {}", pl.lines, pl.pieces, pl.frags, pl.atoms, pl.ellipsis, pl.origin, pl.width))))
            .collect()
    }

    /// Child-index path from the layout root (`0/2/1`), for reports.
    pub(crate) fn node_path(&self, mut i: u32, r: u32) -> String {
        let mut parts = Vec::new();
        while i != r && i != 0 {
            let p = self.link(0, i);
            if p == 0 {
                break;
            }
            let mut k = 0;
            let mut c = self.link(1, p);
            while c != 0 && c != i {
                k += 1;
                c = self.link(3, c);
            }
            parts.push(k.to_string());
            i = p;
        }
        parts.reverse();
        if parts.is_empty() { "root".into() } else { parts.join("/") }
    }

}

impl Ui {
    pub fn layout(&mut self, root: i64, width: f64, height: f64) {
        let r = self.need(root);
        assert_ne!(self.kind_of(r), K_MARKER, "lapis: marker cannot be a layout root");
        self.layout_root = r;
        if width != self.vp_w || height != self.vp_h {
            self.vp_w = width;
            self.vp_h = height;
            self.viewport_changed();
        }
        #[cfg(test)]
        { self.layout_passes += 1; }
        if let Some(hook) = &mut self.measure_hook { hook.begin_layout(); }
        self.taffy_layout(r, width, height);
        // Shapes of <Svg> take no part in flex and are placed by geometry.
        self.place_shapes();
        self.gc_fonts_if_needed();
    }

}
