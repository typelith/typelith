//! Paragraph owners on Taffy: an outermost `Text` with inline content is a Taffy leaf whose measure
//! function lays out its paragraph; the text nodes and spans inside are not Taffy children (`ensure_kids` gives none).
//!
//! A uniform paragraph (only text nodes) is measured exactly as its text run was as a Taffy child (`measure_text`, the
//! same line breaker and widths) and its text nodes get the box the block layout gave them (the content box origin, the
//! content width, the text height), so every existing layout, scene and pixel golden stays bit for bit. A rich
//! paragraph (spans, inline components) is measured by `inline::Para` and its final layout is kept for painting
//! and hit testing.
//!
//! Inline components are not Taffy children of the owner: each is its own Taffy subtree, measured here
//! with `compute` (shrink-to-fit width, CSS 2.1 §10.3.9, unless it has a width; then its height; then a full layout at that
//! size for its baseline), placed by our line breaker and laid out once more (a cache hit) at its final position.
//! Their sizes are kept per sizing mode on the owner (`atom_memo`), beside Taffy's own per-node caches and the paragraph
//! preparation.
use super::super::super::inline::{AtomSize, AtomSizes, Edges, Para, K_TEXT_EL};
use super::super::super::style::REL_LEN;
use super::super::style::L;
use super::*;
use std::sync::Arc;

impl Tl<'_> {
    /// The paragraph preparation of owner `i` (width-independent, kept until a change inside clears the owner's cache).
    fn para_prep(&mut self, i: u32) -> Arc<Para> {
        if let Some(p) = &self.t(i).para {
            return p.clone();
        }
        let own = self.t(i).own;
        let edges = |ui: &Ui, c: u32| -> Edges {
            let v = LayoutStyle { s: ui.props_at(c), st: &ui.styles, vp: [ui.vp_w as f32, ui.vp_h as f32], root: false, kind: K_TEXT_EL, ratio: None, atom: false, limit: None };
            let s = v.s;
            let px = |l: super::super::style::L| l.px(v.st, v.vp, None).unwrap_or(0.0);
            let [pt, pr, pb, pl] = v.pads().map(px);
            // margins: only the horizontal ones take part; `auto` is 0 as for any inline box
            let ml = px(v.box_len(REL_LEN, s.mar_l_mode, s.mar_l));
            let mr = px(v.box_len(REL_LEN, s.mar_r_mode, s.mar_r));
            Edges { mar_l: ml, mar_r: mr, pad_l: pl, pad_r: pr, pad_t: pt, pad_b: pb }
        };
        let p = Arc::new(self.ui.flatten_para(i, own, &edges));
        for a in &p.atoms {
            self.tm(a.node).is_atom = true;
        }
        // the spans' fonts now, not at the final layout: an inline component inherits its span's own font (`own_of` in
        // `check_font`) when it is measured, and a span's row may still hold the font of before a change above it
        for b in &p.boxes[1..] {
            let t = self.tm(b.node);
            t.font = b.inh;
            t.own = b.fid;
        }
        let spans: Vec<u32> = p.boxes[1..].iter().map(|b| b.node).collect();
        for s in spans {
            self.ui.check_inline_span(s);
            // a span that was a paragraph owner before (moved into this one, or its parent became a Text): Taffy no
            // longer visits it (`ensure_kids` drops an owner's table), so its old table goes here
            if self.ui.paras.contains_key(&s) {
                self.ui.drop_para(s);
            }
        }
        self.tm(i).para = Some(p.clone());
        p
    }

    /// The sizes of owner `i`'s inline components when the paragraph is measured against `avail` (a definite content
    /// width — also the percentage basis — or min / max-content), kept on the owner until a change inside clears it.
    fn atom_sizes(&mut self, i: u32, para: &Para, avail: AvailableSpace) -> Arc<AtomSizes> {
        if para.atoms.is_empty() {
            return Arc::new(AtomSizes::default());
        }
        let key = avail_bits(avail);
        if let Some((_, a)) = self.t(i).atom_memo.iter().find(|m| m.0 == key) {
            return a.clone();
        }
        let basis = match avail {
            AvailableSpace::Definite(w) => Some(w),
            _ => None,
        };
        let list: Vec<AtomSize> = para.atoms.iter().map(|a| self.atom_size(a.node, basis, avail)).collect();
        let sizes = Arc::new(AtomSizes::new(para, list));
        let memo = &mut self.tm(i).atom_memo;
        if memo.len() >= 4 {
            memo.remove(0);
        }
        memo.push((key, sizes.clone()));
        sizes
    }

    /// One inline component's size: margins (`auto` is 0, percentages against the paragraph's content width),
    /// the border-box width — its own width, else shrink-to-fit: min(max(min-content, available), max-content) clamped by
    /// min / max-width — the height at that width, and the inline baseline.
    fn atom_size(&mut self, a: u32, basis: Option<f32>, avail: AvailableSpace) -> AtomSize {
        let n = NodeId::from(a as usize);
        self.check_font(a);
        let (mar, shrink, min_w, max_w) = {
            let v = self.view(a);
            let s = v.s;
            let px = |l: L| l.px(v.st, v.vp, basis).unwrap_or(0.0);
            let mar = [
                px(v.box_len(REL_LEN, s.mar_t_mode, s.mar_t)),
                px(v.box_len(REL_LEN, s.mar_r_mode, s.mar_r)),
                px(v.box_len(REL_LEN, s.mar_b_mode, s.mar_b)),
                px(v.box_len(REL_LEN, s.mar_l_mode, s.mar_l)),
            ];
            // a percentage width without a basis (min / max-content) is cyclic: auto (CSS Sizing 3 §5.2.1)
            let shrink = match v.size_len(s.w_mode, s.w) {
                L::Auto => true,
                L::Pct(_) | L::Calc(_) => basis.is_none(),
                _ => false,
            };
            (mar, shrink, v.len(s.min_w_mode, s.min_w).px(v.st, v.vp, basis), v.len(s.max_w_mode, s.max_w).px(v.st, v.vp, basis))
        };
        let parent = Size { width: basis, height: None };
        let inner = match avail {
            AvailableSpace::Definite(w) => AvailableSpace::Definite((w - mar[1] - mar[3]).max(0.0)),
            o => o,
        };
        let mut known_w = None;
        if shrink {
            let content = |t: &mut Self, space: AvailableSpace| -> f32 {
                t.compute(
                    n,
                    LayoutInput {
                        run_mode: RunMode::ComputeSize,
                        sizing_mode: SizingMode::ContentSize,
                        axis: RequestedAxis::Horizontal,
                        known_dimensions: Size::NONE,
                        known_dimensions_are_definite: Size { width: true, height: true },
                        parent_size: parent,
                        available_space: Size { width: space, height: AvailableSpace::MaxContent },
                        vertical_margins_are_collapsible: ::taffy::Line::FALSE,
                    },
                    None,
                )
                .size
                .width
            };
            let mut w = match inner {
                AvailableSpace::Definite(v) => {
                    let (mn, mx) = (content(self, AvailableSpace::MinContent), content(self, AvailableSpace::MaxContent));
                    mn.max(v).min(mx)
                }
                o => content(self, o),
            };
            if let Some(m) = max_w {
                w = w.min(m);
            }
            if let Some(m) = min_w {
                w = w.max(m);
            }
            known_w = Some(w);
        }
        let size = self
            .compute(
                n,
                LayoutInput {
                    run_mode: RunMode::ComputeSize,
                    sizing_mode: SizingMode::InherentSize,
                    axis: RequestedAxis::Both,
                    known_dimensions: Size { width: known_w, height: None },
                    known_dimensions_are_definite: Size { width: true, height: true },
                    parent_size: parent,
                    available_space: Size { width: inner, height: AvailableSpace::MaxContent },
                    vertical_margins_are_collapsible: ::taffy::Line::FALSE,
                },
                None,
            )
            .size;
        let (w, h) = (size.width, size.height);
        // the baseline needs the component laid out (Taffy reports baselines from a full layout); the final layout at the
        // same size and basis is then a cache hit
        let out = self.atom_perform(a, [w, h], basis);
        // that full layout may be at another size than the component's final one (a min / max-content measurement): the
        // nodes above it must not reuse a cached full layout that skips placing it again (a cache hit on the owner would
        // keep the boxes inside the component from this measurement)
        let mut p = self.ui.link(0, a);
        while p != 0 && (p as usize) < self.ui.taffy.nodes.len() {
            self.tm(p).relayout = true;
            p = self.ui.link(0, p);
        }
        let base = self.atom_baseline(a, &out).map_or(mar[0] + h + mar[2], |b| mar[0] + b);
        AtomSize { w, h, mar, base }
    }

    fn atom_perform(&mut self, a: u32, size: [f32; 2], basis: Option<f32>) -> LayoutOutput {
        let [w, h] = size;
        self.compute(
            NodeId::from(a as usize),
            LayoutInput {
                run_mode: RunMode::PerformLayout,
                sizing_mode: SizingMode::InherentSize,
                axis: RequestedAxis::Both,
                known_dimensions: Size { width: Some(w), height: Some(h) },
                known_dimensions_are_definite: Size { width: true, height: true },
                parent_size: Size { width: basis, height: None },
                available_space: Size { width: AvailableSpace::Definite(w), height: AvailableSpace::Definite(h) },
                vertical_margins_are_collapsible: ::taffy::Line::FALSE,
            },
            None,
        )
    }

    /// An inline component's baseline from its border-box top (CSS Align 3 §9): a flex container's (or a field's)
    /// first baseline; a block's last line box; none (the margin-box bottom) for images, icons, boxes that clip their
    /// overflow, and boxes without a line.
    fn atom_baseline(&self, a: u32, out: &LayoutOutput) -> Option<f32> {
        let kind = self.ui.kind_of(a);
        if kind == K_ICON || kind == K_IMAGE {
            return None;
        }
        let s = self.ui.props_at(a);
        if s.overflow_x != 0 || s.overflow_y != 0 {
            return None;
        }
        if matches!(kind, K_INPUT | K_TEXTAREA) || matches!(s.display as u32, DISPLAY_FLEX | DISPLAY_GRID) {
            return out.baselines.first;
        }
        self.last_baseline(a)
    }

    /// The baseline of the last line box in `c`'s normal flow, from its border-box top (Taffy reports first baselines
    /// only): its own last line when it is a paragraph, else the last in-flow child that has one.
    fn last_baseline(&self, c: u32) -> Option<f32> {
        let t = self.t(c);
        if t.is_para {
            if let Some(pl) = self.ui.paras.get(&c) {
                return pl.lines.last().map(|l| pl.origin[1] + l.top + l.base);
            }
            // a uniform paragraph: its text node has the text's box (lines × line height)
            let k = self.ui.link(1, c);
            return if k != 0 && self.ui.kind_of(k) == K_TEXT { self.text_last_baseline(k) } else { None };
        }
        for &k in t.kids.iter().rev() {
            if self.ui.kind_of(k) == K_TEXT {
                if let Some(b) = self.text_last_baseline(k) {
                    return Some(b);
                }
                continue;
            }
            let s = self.ui.props_at(k);
            if matches!(s.position as u32, POS_ABSOLUTE | POS_FIXED) || s.display as u32 == DISPLAY_NONE {
                continue;
            }
            if let Some(b) = self.last_baseline(k) {
                return Some(self.t(k).bx[1] + b);
            }
        }
        None
    }

    fn text_last_baseline(&self, k: u32) -> Option<f32> {
        let b = self.t(k).bx;
        if b[3] <= 0.0 {
            return None;
        }
        let [fs, lh, _] = self.ui.font_at(self.t(k).font);
        Some(b[1] + b[3] - lh as f32 + super::super::super::text::baseline(fs, lh) as f32)
    }

    /// A paragraph owner (`para_leaf`).
    pub(super) fn para_leaf(&mut self, i: u32, inputs: LayoutInput) -> LayoutOutput {
        let para = self.para_prep(i);
        let [fs, lh, fk] = self.ui.font_at(self.t(i).own);
        let parent_w = inputs.parent_size.width;
        let perform = inputs.run_mode == RunMode::PerformLayout;
        let head = if para.rich { 0 } else { self.ui.link(1, i) };
        let mut own = None;
        // the measure function gets the known border-box size (as `field_leaf` / `replaced_leaf`): the text wraps in the
        // content box
        let pbs = self.view(i).pad_border(parent_w);
        let (mut out, _) = self.leaf(i, inputs, |t, k, a| {
            let k = Size { width: k.width.map(|w| (w - pbs[0]).max(0.0)), height: k.height.map(|h| (h - pbs[1]).max(0.0)) };
            let key = [opt_bits(k.width), opt_bits(k.height), avail_bits(a.width), avail_bits(a.height)];
            let memo = t.t(i).text_memo;
            let (size, text) = match memo.iter().flatten().find(|m| m.0 == key) {
                Some(&(_, size, text)) => (size, text),
                None => {
                    let (size, text) = if para.rich {
                        t.measure_rich(i, &para, fk, k, a)
                    } else if head != 0 {
                        t.measure_text(head, fs, lh, fk, k, a)
                    } else {
                        ([0.0; 2], [0.0; 2])
                    };
                    let m = &mut t.tm(i).text_memo;
                    m[1] = m[0];
                    m[0] = Some((key, size, text));
                    (size, text)
                }
            };
            own = Some(text);
            size
        });
        let sides = self.view(i).pad_border_sides(parent_w);
        if perform {
            self.para_perform(i, &para, out.size, sides, own.unwrap_or([0.0; 2]));
        }
        // the first baseline: where the block layout put its text child's (content origin + the text baseline)
        out.baselines.first = if para.rich {
            let cw = (out.size.width - sides[1] - sides[3]).max(0.0);
            // Final placement used the same fit tolerance. Preserve the
            // original f32 subtraction order when the widths round differently.
            if perform && cw == (out.size.width - (sides[3] + sides[1])).max(0.0) {
                self.ui.paras[&i].lines.first().map(|l| sides[0] + l.top + l.base)
            } else {
                let az = self.atom_sizes(i, &para, AvailableSpace::Definite(cw));
                let (lines, _) = para.lines(self.ui, &az, cw + PAINT_WRAP_FIT as f32, true);
                lines.first().map(|l| sides[0] + l.top + l.base)
            }
        } else if head != 0 {
            Some(sides[0] + super::super::super::text::baseline(fs, lh) as f32)
        } else {
            None
        };
        out
    }

    /// `measure_text` for a rich paragraph: the same fit-content rule over the paragraph's own widths and line boxes, its
    /// inline components sized for the measurement (min / max-content contributions, or against the width it lays out at).
    fn measure_rich(&mut self, i: u32, para: &Para, fk: f64, k: Size<Option<f32>>, a: Size<AvailableSpace>) -> ([f32; 2], [f32; 2]) {
        if fk_nowrap(fk) {
            let az = self.atom_sizes(i, para, k.width.map_or(AvailableSpace::MaxContent, AvailableSpace::Definite));
            let s = para.size(self.ui, &az, f32::NAN);
            return (s, s);
        }
        let width = match (k.width, a.width) {
            (Some(w), _) => Some(w),
            (None, AvailableSpace::Definite(avail)) => {
                let (mn_az, mx_az) = (self.atom_sizes(i, para, AvailableSpace::MinContent), self.atom_sizes(i, para, AvailableSpace::MaxContent));
                let [mn, mx] = para.intrinsic(self.ui, &mn_az, &mx_az);
                Some(if mx <= avail + FIT as f32 { mx } else { mn.max(avail) })
            }
            (None, AvailableSpace::MinContent) => {
                let (mn_az, mx_az) = (self.atom_sizes(i, para, AvailableSpace::MinContent), self.atom_sizes(i, para, AvailableSpace::MaxContent));
                Some(para.intrinsic(self.ui, &mn_az, &mx_az)[0])
            }
            (None, AvailableSpace::MaxContent) => None,
        };
        let Some(width) = width else {
            let az = self.atom_sizes(i, para, AvailableSpace::MaxContent);
            let s = para.size(self.ui, &az, f32::NAN);
            return (s, s);
        };
        let az = self.atom_sizes(i, para, AvailableSpace::Definite(width));
        let s = para.size(self.ui, &az, width + FIT as f32);
        ([width, s[1]], s)
    }

    /// The owner's final layout: its text nodes (and spans) get boxes, its inline components their final layout at their
    /// place on the line (cut ones a zero box); a rich paragraph's table is kept.
    fn para_perform(&mut self, i: u32, para: &Para, size: Size<f32>, sides: [f32; 4], text: [f32; 2]) {
        let [pt, pr, pb, pl] = sides;
        let (w, h) = (q(size.width), q(size.height));
        let cw = (size.width - (pl + pr)).max(0.0);
        let x0 = q(pl);
        let y0 = q(pt);
        let mut placed = vec![];
        // the inline components' margin boxes reach this far in the content box (they are part of the flow extent, as
        // the in-flow children of a block are; text overflowing its line is not, the Lapis rule)
        let mut reach = [0.0f32; 2];
        let (bw, bh, ext) = if para.rich {
            let truncate = self.ui.props_at(i).text_overflow == 1 && crate::ui::hit_test::overflow(self.ui.props_at(i)) != 0;
            let az = self.atom_sizes(i, para, AvailableSpace::Definite(cw));
            let mut layout = para.layout(self.ui, &az, cw, truncate);
            layout.origin = [x0, y0];
            let wide = layout.lines.iter().fold(0.0f32, |m, l| m.max(l.x + l.width));
            let th = layout.height;
            for (k, a) in layout.atoms.iter().enumerate() {
                placed.push((*a, az.list.get(k).copied().unwrap_or_default()));
                if !a.clipped {
                    reach = [reach[0].max(a.x + a.w + az.list[k].mar[1]), reach[1].max(a.y + a.h + az.list[k].mar[2])];
                }
            }
            self.ui.store_para(layout);
            (q(cw), q(th), [q(wide), q(th)])
        } else {
            self.ui.drop_para(i);
            (q(cw), q(text[1]), [q(text[0]), q(text[1])])
        };
        // the nodes inside: a node directly under the owner at the content origin, one under a span at (0, 0) of the span
        // (whose box is the same content box), all with the content width and the text height
        let owner_font = self.t(i).own;
        let mut stack = vec![(i, owner_font)];
        while let Some((p, inh)) = stack.pop() {
            let mut c = self.ui.link(1, p);
            let (ox, oy) = if p == i { (x0, y0) } else { (0.0, 0.0) };
            while c != 0 {
                let k = self.ui.kind_of(c);
                if k == K_TEXT {
                    let t = self.tm(c);
                    t.font = inh;
                    t.own = inh;
                    t.clear();
                    if self.ui.font_of(c) != inh {
                        self.ui.touch(c, D_TEXT);
                    }
                    self.put(c, [ox, oy, bw, bh], ext, inh, [0.0; 2]);
                } else if self.ui.hidden_at(c) {
                    self.zero(c);
                } else if k == K_TEXT_EL {
                    let own = para.boxes.iter().find(|b| b.node == c).map_or(inh, |b| b.fid);
                    let t = self.tm(c);
                    t.font = inh;
                    t.own = own;
                    self.put(c, [ox, oy, bw, bh], ext, inh, [0.0; 2]);
                    stack.push((c, own));
                } else if let Some(&(a, sz)) = placed.iter().find(|(a, _)| a.node == c) {
                    self.place_atom(c, a, sz, [ox, oy], cw);
                } else {
                    // not in the last preparation (a uniform paragraph has none): nothing to place
                    self.zero(c);
                }
                c = self.ui.link(3, c);
            }
        }
        self.tm(i).flow_ext = [w.max(x0 + bw.max(q(reach[0])) + pr), h.max(y0 + bh.max(q(reach[1])) + pb)];
        let f = self.ui.flags_of(i);
        self.ui.set_flags(i, f & !F_ABSSUB);
    }

    /// An inline component's final layout: Taffy lays out its subtree at the measured size (a cache hit after the
    /// measurement), then its box is written at its place — paragraph-local, plus the content origin when its parent is the
    /// owner — with `relative` offsets and `translate` as for any box. A component cut by `line-clamp` or the ellipsis gets
    /// a zero box.
    fn place_atom(&mut self, c: u32, a: super::super::super::inline::AtomPlace, sz: AtomSize, origin: [f32; 2], cw: f32) {
        if a.clipped {
            self.zero(c);
            return;
        }
        self.atom_perform(c, [sz.w, sz.h], Some(cw));
        let (rel, translate, pads) = {
            let v = self.view(c);
            let p = v.pads().map(|l| l.px(v.st, v.vp, Some(cw)).unwrap_or(0.0));
            (v.relative_offset([Some(cw), None]), [v.s.tx as f32, v.s.ty as f32], p)
        };
        let x = q(origin[0] + a.x + rel[0]);
        let y = q(origin[1] + a.y + rel[1]);
        let (w, h) = (q(sz.w), q(sz.h));
        self.tm(c).margin_end = [sz.mar[1], sz.mar[2]];
        let f = if self.t(c).kids.is_empty() && !self.t(c).is_para && !matches!(self.ui.kind_of(c), K_INPUT | K_TEXTAREA) { [w, h] } else { self.t(c).flow_ext };
        let mut e = [w.max(f[0]), h.max(f[1])];
        if let Some(m) = self.t(c).content.filter(|_| matches!(self.ui.kind_of(c), K_INPUT | K_TEXTAREA)) {
            e = [e[0].max(q(m[0])), e[1].max(q(m[1]))];
        }
        let font = self.t(c).font;
        self.put(c, [x, y, w, h], e, font, translate);
        if self.ui.props_at(c).rel as u32 & REL_PAD != 0 {
            self.ui.keep_pads(c, &pads.map(q));
        }
    }
}
