//! Taffy's low-level traits on Lapis's node tree: `Tl` borrows the `Ui` for one layout run.
//!
//! What Lapis adds around Taffy's algorithms (`compute`):
//! - the font is a computed value: inherited from the parent's own font, checked before the cache;
//! - text runs: only the head of a run is a Taffy child; it measures the whole run, the followers copy its box;
//! - text, icons, images and field-sizing inputs are measured leaves; `@container` nodes resolve their container bits;
//! - `display: none` children are not Taffy children: their box is zeroed and their subtree keeps its boxes;
//! - written boxes are quantized to 1/64 px, `translate` is added, `absolute` boxes are made relative to the tree parent
//!   and `fixed` boxes stay in window coordinates.

use super::super::style::{REL_PAD, U_MAX, U_MIN};
use super::super::text_layout::is_newline;
use super::super::tree::*;
use super::style::{calc_index, calc_value, LayoutStyle};
use super::q;
use ::taffy::{
    compute_block_layout, compute_cached_layout, compute_flexbox_layout, compute_grid_layout, compute_leaf_layout, compute_oof_layout,
    compute_root_layout, AvailableSpace, BlockContext, CacheTree, Layout, LayoutBlockContainer, LayoutContainingBlock,
    LayoutFlexboxContainer, LayoutGridContainer, LayoutInput, LayoutOutput, LayoutPartialTree, NodeId, RequestedAxis, RunMode, Size, SizingMode,
    TraversePartialTree,
};

// Paragraph owners: `para_leaf`.
#[path = "para.rs"]
mod para;

pub(crate) struct Tl<'a> {
    ui: &'a mut Ui,
    root: u32,
    /// The node whose keyword width is being measured (`keyword_width` must not resolve it again inside that measurement).
    measuring: u32,
}

/// One Taffy layout of the tree under slot `r` at the viewport size.
pub(crate) fn run(ui: &mut Ui, r: u32, width: f64, height: f64) {
    let mut t = Tl { ui, root: r, measuring: 0 };
    let avail = Size { width: AvailableSpace::Definite(width as f32), height: AvailableSpace::Definite(height as f32) };
    compute_root_layout(&mut t, NodeId::from(r as usize), avail);
}

/// Wrapping tolerance for widths that went through f32 or were rounded to a layout unit (`WRAP_FIT`).
const FIT: f64 = WRAP_FIT;

#[inline]
fn ix(n: NodeId) -> u32 {
    usize::from(n) as u32
}

fn nid(c: &u32) -> NodeId {
    NodeId::from(*c as usize)
}

/// Memo key parts (`text_memo`): a tag and the f32 bits of an optional length or an available space.
fn opt_bits(v: Option<f32>) -> [u32; 2] {
    v.map_or([0, 0], |v| [1, v.to_bits()])
}

fn avail_bits(a: AvailableSpace) -> [u32; 2] {
    match a {
        AvailableSpace::Definite(v) => [1, v.to_bits()],
        AvailableSpace::MinContent => [2, 0],
        AvailableSpace::MaxContent => [3, 0],
    }
}

impl Tl<'_> {
    #[inline]
    fn t(&self, i: u32) -> &super::TNode {
        &self.ui.taffy.nodes[i as usize]
    }

    #[inline]
    fn tm(&mut self, i: u32) -> &mut super::TNode {
        &mut self.ui.taffy.nodes[i as usize]
    }

    fn view(&self, i: u32) -> LayoutStyle<'_> {
        let ui = &*self.ui;
        let kind = ui.kind_of(i);
        let ratio = if kind == K_IMAGE || kind == super::super::tree::K_PATH || kind == super::super::tree::K_SVG {
            let (w, h) = (ui.natural_size(i, 0) as f32, ui.natural_size(i, 1) as f32);
            if w > 0.0 && h > 0.0 { Some(w / h) } else { None }
        } else {
            None
        };
        let atom = self.t(i).is_atom;
        let limit = ui.extras.fit_limit(ui.nodes[i as usize].extras).map(|length| {
            let axis = usize::from(ui.extras.anchor(ui.nodes[i as usize].extras).placement & 3 < 2);
            (axis, length, ui.box_at(ui.link(0, i), 2 + axis as u32) as f32)
        });
        let mut v = LayoutStyle { s: ui.props_at(i), st: &ui.styles, vp: [ui.vp_w as f32, ui.vp_h as f32], root: i == self.root, kind, ratio, atom, limit };
        // An image with both a width and a height has no use for its ratio (CSS Sizing 4 §5.1: the ratio only transfers to
        // an auto size). Taffy 0.15.1's leaf layout still takes height = max(height, width / ratio), which overrides the
        // explicit height in a full layout while its measurement returns the explicit size (a 96 x 64 photo came out 96 x 72
        // inside its 96 x 64 tile). The measure function keeps the natural ratio when only one side is known.
        if v.ratio.is_some() {
            let size = ::taffy::CoreStyle::size(&v);
            if !size.width.is_auto() && !size.height.is_auto() {
                v.ratio = None;
            }
        }
        v
    }

    fn calc(&self, v: *const (), basis: f32) -> f32 {
        calc_value(&self.ui.styles, [self.ui.vp_w as f32, self.ui.vp_h as f32], calc_index(v), basis)
    }

    /// The font a node inherits is its parent's own font; a node's own font is its style applied to that.
    /// A changed inherited font clears the node's cache (a changed own style already did, through `mark_layout`).
    fn check_font(&mut self, i: u32) {
        let inh = if i == self.root {
            let f = self.ui.styles.font_scale();
            self.ui.font_id([16.0 * f, 24.0 * f, 400.0])
        } else {
            self.own_of(self.ui.link(0, i))
        };
        let t = self.t(i);
        if t.font == inh && t.own != 0 {
            return;
        }
        let kind = self.ui.kind_of(i);
        let own = if kind == K_TEXT {
            inh
        } else {
            let [fs, lh, fk] = self.ui.font_at(inh);
            let f = self.ui.own_font(self.ui.props_at(i), kind, fs, lh, fk);
            self.ui.font_id(f)
        };
        let t = self.tm(i);
        if t.font != inh {
            t.clear();
        }
        t.font = inh;
        t.own = own;
    }

    fn own_of(&mut self, p: u32) -> u32 {
        if self.t(p).own == 0 || self.t(p).font == 0 {
            self.check_font(p);
        }
        self.t(p).own
    }

    /// The children Taffy sees: in-flow and positioned children, without `display: none` and without inline-run followers.
    fn ensure_kids(&mut self, i: u32) {
        if self.t(i).kids_ok {
            return;
        }
        let mut kids = std::mem::take(&mut self.tm(i).kids);
        kids.clear();
        // a paragraph owner is a leaf: its text nodes and spans are laid out by its paragraph
        let para = self.ui.kind_of(i) == super::super::inline::K_TEXT_EL && self.ui.is_para_owner(i);
        if self.tm(i).is_para != para {
            self.tm(i).para = None;
            self.tm(i).is_para = para;
        }
        if para {
            let t = self.tm(i);
            t.kids = kids;
            t.kids_ok = true;
            return;
        }
        if self.ui.paras.contains_key(&i) {
            self.ui.drop_para(i);
        }
        let mut c = self.ui.link(1, i);
        while c != 0 {
            let ui = &*self.ui;
            let take = if ui.kind_of(c) == K_TEXT { !ui.inline_follower(c) } else { ui.props_at(c).display as u32 != DISPLAY_NONE };
            if take && !self.boxless(c) {
                kids.push(c);
            }
            // not inside a paragraph (any more): an ordinary child, not an inline component
            if let Some(t) = self.ui.taffy.nodes.get_mut(c as usize) {
                t.is_atom = false;
            }
            c = self.ui.link(3, c);
        }
        let t = self.tm(i);
        t.kids = kids;
        t.kids_ok = true;
    }

    /// `@container`: inline-size containment — without a known width the node's intrinsic width is its padding +
    /// border — and the container bits are resolved for the content width before the cache is consulted.
    fn container(&mut self, i: u32, inputs: &mut LayoutInput) {
        let parent_w = inputs.parent_size.width;
        let view = self.view(i);
        let pbw = view.pad_border(parent_w)[0];
        let w = match inputs.known_dimensions.width {
            Some(w) => w,
            None => {
                let styled = if inputs.sizing_mode == SizingMode::InherentSize {
                    view.size_len(view.s.w_mode, view.s.w).px(view.st, view.vp, parent_w)
                } else {
                    None
                };
                match styled {
                    Some(w) => w.max(pbw),
                    None => {
                        inputs.known_dimensions.width = Some(pbw);
                        pbw
                    }
                }
            }
        };
        self.ui.resolve_container(i, (w - pbw).max(0.0).into());
    }

    fn compute(&mut self, n: NodeId, mut inputs: LayoutInput, ctx: Option<&mut BlockContext<'_>>) -> LayoutOutput {
        if inputs.run_mode == RunMode::PerformHiddenLayout {
            return LayoutOutput::HIDDEN;
        }
        let i = ix(n);
        self.check_font(i);
        if self.ui.kind_of(i) != K_TEXT && self.ui.props_at(i).container_type != 0 {
            self.container(i, &mut inputs);
        }
        self.ensure_kids(i);
        if inputs.known_dimensions.width.is_none() && i != self.measuring && self.ui.kind_of(i) != K_TEXT {
            self.keyword_width(n, &mut inputs);
        }
        compute_cached_layout(self, n, inputs, move |t, n, inputs| t.uncached(n, inputs, ctx))
    }

    /// `w-min` / `w-max` / `w-fit` (sizing keywords). Taffy 0.15.1 resolves a keyword width only where it measures that
    /// width: a flex column then sizes the item's height at the container's available width instead of at the keyword
    /// width (`w-max` text wraps at the column's width; Chrome does not). Resolve the width here — the min-content or
    /// max-content width, or fit-content against the available width — clamp it by min / max-width, and pass it as known.
    /// Also when Taffy measures the item's content size (a flex base size): an item's min- and max-content contributions
    /// are its keyword width (CSS Sizing 3 §5.2).
    fn keyword_width(&mut self, n: NodeId, inputs: &mut LayoutInput) {
        let i = ix(n);
        let parent_w = inputs.parent_size.width;
        let (constraint, min, max) = {
            let v = self.view(i);
            let s = v.s;
            let constraint = match s.w_mode as u32 {
                U_MIN => AvailableSpace::MinContent,
                U_MAX => AvailableSpace::MaxContent,
                SIZE_FIT => inputs.available_space.width,
                _ => return,
            };
            let min = v.len(s.min_w_mode, s.min_w).px(v.st, v.vp, parent_w);
            let max = v.len(s.max_w_mode, s.max_w).px(v.st, v.vp, parent_w);
            (constraint, min, max)
        };
        let outer = std::mem::replace(&mut self.measuring, i);
        let measured = self.compute(
            n,
            LayoutInput {
                run_mode: RunMode::ComputeSize,
                sizing_mode: SizingMode::ContentSize,
                axis: RequestedAxis::Horizontal,
                known_dimensions: Size::NONE,
                known_dimensions_are_definite: inputs.known_dimensions_are_definite,
                parent_size: inputs.parent_size,
                available_space: Size { width: constraint, height: inputs.available_space.height },
                vertical_margins_are_collapsible: inputs.vertical_margins_are_collapsible,
            },
            None,
        );
        self.measuring = outer;
        let mut w = measured.size.width;
        if let Some(m) = max {
            w = w.min(m);
        }
        if let Some(m) = min {
            w = w.max(m);
        }
        inputs.known_dimensions.width = Some(w);
    }

    fn uncached(&mut self, n: NodeId, inputs: LayoutInput, ctx: Option<&mut BlockContext<'_>>) -> LayoutOutput {
        let i = ix(n);
        self.ui.computations += 1;
        self.ensure_kids(i);
        let kind = self.ui.kind_of(i);
        if kind == K_TEXT {
            return self.text_leaf(i, inputs);
        }
        // <Path> as an image (replaced element, natural size from viewBox)
        if kind == K_ICON || kind == K_IMAGE || kind == super::super::tree::K_PATH || kind == super::super::tree::K_SVG {
            return self.replaced_leaf(i, inputs);
        }
        if self.t(i).is_para {
            return self.para_leaf(i, inputs);
        }
        let mut inputs = inputs;
        if matches!(kind, K_INPUT | K_TEXTAREA) && self.ui.props_at(i).field_sizing != 0 {
            // field-sizing: content: sized as a leaf from the field text; the host's painted children are then laid out in that box.
            let out = self.field_leaf(i, inputs);
            if inputs.run_mode != RunMode::PerformLayout {
                return out;
            }
            inputs.known_dimensions = Size { width: Some(out.size.width), height: Some(out.size.height) };
        }
        let display = self.ui.props_at(i).display as u32;
        let mut out = if self.t(i).kids.is_empty() {
            // A childless container is a leaf with no content (as TaffyTree does).
            let view = self.view(i);
            compute_leaf_layout(inputs, &view, |v, b| self.calc(v, b), |_, _| Size::ZERO)
        } else if display == DISPLAY_FLEX {
            compute_flexbox_layout(self, n, inputs)
        } else if display == DISPLAY_GRID {
            compute_grid_layout(self, n, inputs)
        } else {
            compute_block_layout(self, n, inputs, ctx)
        };
        if inputs.run_mode == RunMode::PerformLayout {
            compute_oof_layout(self, n, &mut out);
            self.after_perform(i, out.size, inputs.parent_size.width);
        }
        out
    }

    /// Runs Taffy's leaf algorithm with a measure function that needs `&mut Ui`: a first pass records what Taffy asks
    /// (the leaf algorithm itself is pure), the measurement runs with the `Ui` free, a second pass returns it.
    fn leaf(&mut self, i: u32, inputs: LayoutInput, measure: impl FnOnce(&mut Self, Size<Option<f32>>, Size<AvailableSpace>) -> [f32; 2]) -> (LayoutOutput, Option<[f32; 2]>) {
        let mut asked = None;
        let probe = {
            let view = self.view(i);
            compute_leaf_layout(inputs, &view, |v, b| self.calc(v, b), |k, a| {
                asked = Some((k, a));
                Size::ZERO
            })
        };
        let Some((k, a)) = asked else { return (probe, None) };
        // A full layout hands the measure function no known size (it is folded into the available space), so a stretched
        // width would read as a fit-content request: give the measurement the sizes the leaf was laid out with.
        let k = if inputs.run_mode == RunMode::PerformLayout { inputs.known_dimensions } else { k };
        let m = measure(self, k, a);
        let view = self.view(i);
        let out = compute_leaf_layout(inputs, &view, |v, b| self.calc(v, b), |_, _| Size { width: m[0], height: m[1] });
        (out, Some(m))
    }

    fn text_leaf(&mut self, i: u32, inputs: LayoutInput) -> LayoutOutput {
        let [fs, lh, fk] = self.ui.font_at(self.t(i).font);
        let mut own = None;
        let (mut out, _) = self.leaf(i, inputs, |t, k, a| {
            let key = [opt_bits(k.width), opt_bits(k.height), avail_bits(a.width), avail_bits(a.height)];
            let memo = t.t(i).text_memo;
            let (size, text) = match memo.iter().flatten().find(|m| m.0 == key) {
                Some(&(_, size, text)) => (size, text),
                None => {
                    let (size, text) = t.measure_text(i, fs, lh, fk, k, a);
                    let m = &mut t.tm(i).text_memo;
                    m[1] = m[0];
                    m[0] = Some((key, size, text));
                    (size, text)
                }
            };
            own = Some(text);
            size
        });
        if inputs.run_mode == RunMode::PerformLayout && own.is_some() {
            self.tm(i).content = own;
        }
        out.baselines.first = Some(super::super::text::baseline(fs, lh) as f32);
        out
    }

    /// A text run. Its width is the known width, else fit-content against a definite available width
    /// (min(max-content, max(min-content, available)) — the box does not shrink to the widest wrapped line, as in CSS),
    /// min-content (the longest unbreakable piece) or max-content (only explicit line breaks); `nowrap` is one line. The
    /// height is lines × line height at that width, at most `line-clamp` lines (`text_lines`). The returned size is the box's
    /// content size; the text's own size (widest line, height) is what `measure_text` also returns for the extent.
    fn measure_text(&mut self, i: u32, fs: f64, lh: f64, fk: f64, k: Size<Option<f32>>, a: Size<AvailableSpace>) -> ([f32; 2], [f32; 2]) {
        let lh = lh as f32;
        let raw = self.ui.inline_text(i);
        let t = display_text(&raw, fk).into_owned();
        let n = t.len() as u32;
        let ui = &mut *self.ui;
        let max_content = |ui: &mut Ui| {
            if t.iter().any(|&c| is_newline(c)) {
                let r = ui.text_lines(&t, f64::NAN, fs, fk);
                (r[1] as f32, r[0] as f32)
            } else {
                (ui.run_width(&t, 0, n, fs, fk) as f32, 1.0)
            }
        };
        if fk_nowrap(fk) {
            let w = ui.run_width(&t, 0, n, fs, fk) as f32;
            return ([w, lh], [w, lh]);
        }
        let width = match (k.width, a.width) {
            (Some(w), _) => Some(w),
            (None, AvailableSpace::Definite(avail)) => {
                let (mc, _) = max_content(ui);
                Some(if mc <= avail + FIT as f32 { mc } else { (ui.text_min_content(&t, fs, fk) as f32).max(avail) })
            }
            (None, AvailableSpace::MinContent) => Some(ui.text_min_content(&t, fs, fk) as f32),
            (None, AvailableSpace::MaxContent) => None,
        };
        let Some(width) = width else {
            let (w, lines) = max_content(ui);
            return ([w, lines * lh], [w, lines * lh]);
        };
        // Taffy hands widths back as f32: a width that is the text's own width can come back a hair narrower. Wrapping
        // tolerates less than a layout unit (1/64 px) so such a width does not break a line.
        let r = ui.text_lines(&t, f64::from(width) + FIT, fs, fk);
        ([width, r[0] as f32 * lh], [r[1] as f32, r[0] as f32 * lh])
    }

    /// Icons are a font-size square; images have their natural size (keeping the ratio when one side is known).
    fn replaced_leaf(&mut self, i: u32, inputs: LayoutInput) -> LayoutOutput {
        let kind = self.ui.kind_of(i);
        let fs = self.ui.font_at(self.t(i).own)[0] as f32;
        let (nw, nh) = (self.ui.natural_size(i, 0) as f32, self.ui.natural_size(i, 1) as f32);
        let parent_w = inputs.parent_size.width;
        self.leaf(i, inputs, |t, k, _| {
            if kind == K_ICON {
                return [fs, fs];
            }
            if !(nw > 0.0 && nh > 0.0) {
                return [0.0, 0.0];
            }
            let pb = t.view(i).pad_border(parent_w);
            match (k.width, k.height) {
                (Some(w), _) => {
                    let w = (w - pb[0]).max(0.0);
                    [w, w * nh / nw]
                }
                (None, Some(h)) => {
                    let h = (h - pb[1]).max(0.0);
                    [h * nw / nh, h]
                }
                _ => [nw, nh],
            }
        })
        .0
    }

    /// `field-sizing: content`: the field text's size (`field_size`) is the content size; Taffy adds padding and
    /// border and applies min / max. The intrinsic width is the unwrapped text width; a textarea wraps at its final width.
    fn field_leaf(&mut self, i: u32, inputs: LayoutInput) -> LayoutOutput {
        let [fs, lh, fk] = self.ui.font_at(self.t(i).own);
        let multiline = self.ui.kind_of(i) == K_TEXTAREA;
        let text = self.ui.text(self.ui.handle_of(i)).to_vec();
        let parent_w = inputs.parent_size.width;
        let perform = inputs.run_mode == RunMode::PerformLayout;
        let mut wrapped = [0.0; 2];
        let (out, m) = self.leaf(i, inputs, |t, k, a| {
            let pb = t.view(i).pad_border(parent_w);
            let width = match (k.width, a.width) {
                (Some(w), _) => (w - pb[0]).max(0.0) as f64,
                // a full layout's available width is the box's content width
                (None, AvailableSpace::Definite(w)) if perform => w as f64,
                _ => f64::NAN,
            };
            wrapped = t.ui.field_size(&text, width + FIT, fs, lh, fk, multiline);
            let natural = if k.width.is_some() || width.is_nan() { wrapped[0] } else { t.ui.field_size(&text, f64::NAN, fs, lh, fk, multiline)[0] };
            [natural as f32, wrapped[1] as f32]
        });
        if perform && m.is_some() {
            let pb = self.view(i).pad_border(parent_w);
            self.tm(i).content = Some([wrapped[0] as f32 + pb[0], wrapped[1] as f32 + pb[1]]);
        }
        out
    }

    /// After a container's full layout: inline-run followers copy their head's box, `display: none` children and empty texts
    /// get a zero box, the mark of content outside the box (`F_ABSSUB`, read by hit testing) is recomputed, and the flow
    /// extent is measured.
    ///
    /// The extent keeps the Lapis rule (scrolling and hit testing read it): the end of the in-flow children's margin
    /// boxes (before `translate` and relative offsets) plus the end padding and border, at least the box. As in CSS it also
    /// reaches what shows outside those boxes (`reach`) and the absolute boxes this node is the containing block of.
    fn after_perform(&mut self, i: u32, size: Size<f32>, parent_w: Option<f32>) {
        let (pb, inner) = {
            let v = self.view(i);
            let pb = v.pad_border_sides(parent_w);
            let (w, h) = (size.width, size.height);
            (pb, [Some((w - pb[1] - pb[3]).max(0.0)), Some((h - pb[0] - pb[2]).max(0.0))])
        };
        let mut end = [0.0f32; 2];
        let mut far = [0.0f32; 2];
        for k in 0..self.t(i).kids.len() {
            let c = self.t(i).kids[k];
            let (off, flow) = if self.ui.kind_of(c) == K_TEXT {
                ([0.0; 2], true)
            } else {
                let v = self.view(c);
                let flow = !matches!(v.s.position as u32, POS_ABSOLUTE | POS_FIXED);
                (v.relative_offset(inner), flow)
            };
            if !flow {
                continue;
            }
            let t = self.t(c);
            for k in 0..2 {
                let at = t.origin[k] - off[k];
                end[k] = end[k].max(at + t.bx[k + 2] + t.margin_end[k]);
                far[k] = far[k].max(at + t.reach[k]);
            }
        }
        let (w, h) = (q(size.width), q(size.height));
        let clips = self.clips(i);
        let mut sub = false;
        let mut c = self.ui.link(1, i);
        while c != 0 {
            if self.ui.kind_of(c) == K_TEXT {
                if !self.ui.inline_follower(c) {
                    if self.boxless(c) {
                        let mut f = c;
                        while f != 0 && self.ui.kind_of(f) == K_TEXT {
                            self.zero(f);
                            f = self.ui.link(3, f);
                        }
                    } else {
                        self.sync_inline(c);
                    }
                }
            } else {
                let s = self.ui.props_at(c);
                if s.display as u32 == DISPLAY_NONE {
                    self.zero(c);
                } else if matches!(s.position as u32, POS_ABSOLUTE | POS_FIXED) || self.ui.flags_of(c) & F_ABSSUB != 0 {
                    sub = true;
                } else if !clips {
                    let transformed = s.rotate != 0.0 || s.scale_x.abs() > 1.0 || s.scale_y.abs() > 1.0;
                    let t = self.t(c);
                    sub |= transformed || t.bx[0] < 0.0 || t.bx[1] < 0.0 || t.bx[0] + t.reach[0] > w || t.bx[1] + t.reach[1] > h;
                }
            }
            c = self.ui.link(3, c);
        }
        let f = self.ui.flags_of(i);
        self.ui.set_flags(i, if sub { f | F_ABSSUB } else { f & !F_ABSSUB });
        // Absolute boxes are placed by their containing block, after the static nodes between have been measured. Any
        // below `i` has set `sub`.
        if sub && (i == self.root || self.t(i).is_atom || self.ui.props_at(i).position as u32 != POS_STATIC) {
            self.absolute_reach(i, [0.0; 2], &mut far);
        }
        let t = self.tm(i);
        t.flow_ext = [w.max(end[0] + pb[1]).max(far[0]), h.max(end[1] + pb[2]).max(far[1])];
        t.flow_far = far;
    }

    /// A text of no characters makes no box, as in CSS; the text of a field keeps its line, where the caret is.
    fn boxless(&self, c: u32) -> bool {
        if self.ui.kind_of(c) != K_TEXT {
            return false;
        }
        let mut run = c;
        while run != 0 && self.ui.kind_of(run) == K_TEXT {
            if !self.ui.text_at(run).is_empty() {
                return false;
            }
            run = self.ui.link(3, run);
        }
        let mut p = self.ui.link(0, c);
        while p != 0 && !matches!(self.ui.kind_of(p), K_INPUT | K_TEXTAREA) {
            p = self.ui.link(0, p);
        }
        p == 0
    }

    /// Whether nothing shows outside the box of `i`.
    fn clips(&self, i: u32) -> bool {
        let s = self.ui.props_at(i);
        s.overflow_x != 0 || s.overflow_y != 0 || matches!(self.ui.kind_of(i), K_INPUT | K_TEXTAREA)
    }

    /// The far edges of the absolute boxes below the static node `p` (at `at` from the containing block).
    fn absolute_reach(&self, p: u32, at: [f32; 2], far: &mut [f32; 2]) {
        for &c in &self.t(p).kids {
            if self.ui.kind_of(c) == K_TEXT {
                continue;
            }
            let t = self.t(c);
            match self.ui.props_at(c).position as u32 {
                POS_ABSOLUTE => {
                    for k in 0..2 {
                        far[k] = far[k].max(at[k] + t.bx[k] + t.reach[k]);
                    }
                }
                POS_STATIC if !t.is_atom && self.ui.flags_of(c) & F_ABSSUB != 0 && !self.clips(c) => {
                    self.absolute_reach(c, [at[0] + t.bx[0], at[1] + t.bx[1]], far);
                }
                _ => {}
            }
        }
    }

    fn sync_inline(&mut self, head: u32) {
        let (b, e, f) = {
            let t = self.t(head);
            (t.bx, t.ext, t.font)
        };
        let mut c = self.ui.link(3, head);
        while c != 0 && self.ui.kind_of(c) == K_TEXT {
            let t = self.tm(c);
            t.font = f;
            t.own = f;
            if self.ui.font_of(c) != f {
                self.ui.touch(c, D_TEXT);
            }
            self.put(c, b, e, f, [0.0; 2]);
            c = self.ui.link(3, c);
        }
    }

    fn zero(&mut self, c: u32) {
        let t = self.tm(c);
        t.bx = [0.0; 4];
        t.origin = [0.0; 2];
        t.ext = [0.0; 2];
        t.reach = [0.0; 2];
        self.ui.zero_box(c);
    }

    /// Writes a box: the side table always, the node (with `D_BOX` when it changed, extent and font) including extent and font.
    fn put(&mut self, i: u32, mut b: [f32; 4], ext: [f32; 2], font: u32, translate: [f32; 2]) {
        let origin = [b[0], b[1]];
        b[0] += translate[0];
        b[1] += translate[1];
        let t = self.tm(i);
        t.origin = origin;
        t.bx = b;
        t.ext = ext;
        t.reach = [b[2], b[3]];
        let ui = &mut *self.ui;
        ui.write_box(i, b);
        ui.nodes[i as usize].extent = ext;
        ui.set_font_of(i, font);
    }

    fn write(&mut self, i: u32, l: &Layout) {
        let kind = self.ui.kind_of(i);
        let (mut x, mut y) = (q(l.location.x), q(l.location.y));
        let (w, h) = (q(l.size.width), q(l.size.height));
        let mut translate = [0.0; 2];
        if i == self.root {
            x = 0.0;
            y = 0.0;
        } else if kind != K_TEXT {
            let s = self.ui.props_at(i);
            translate = [s.tx as f32, s.ty as f32];
            let pos = s.position as u32;
            if pos == POS_ABSOLUTE {
                // Taffy places an absolute box against its containing block (the nearest positioned ancestor or the root);
                // Lapis boxes are relative to the tree parent: subtract the static ancestors in between. An inline
                // component is a containing block too (`LayoutStyle::atom`): the walk stops there, its
                // box is written after this one (`place_atom`) and the paragraph owner above it is a Taffy leaf.
                let mut p = self.ui.link(0, i);
                while p != 0 && p != self.root && self.ui.props_at(p).position as u32 == POS_STATIC && !self.t(p).is_atom {
                    // before its `translate`: the box moves with its parent's, as in CSS
                    x -= self.t(p).origin[0];
                    y -= self.t(p).origin[1];
                    p = self.ui.link(0, p);
                }
            }
        }
        let content = self.t(i).content;
        self.tm(i).margin_end = [l.margin.right, l.margin.bottom];
        let ext = if kind == K_TEXT {
            content.map_or([w, h], |m| [q(m[0]), q(m[1])])
        } else {
            let f = if matches!(kind, K_ICON | K_IMAGE) || (self.t(i).kids.is_empty() && !self.t(i).is_para) { [w, h] } else { self.t(i).flow_ext };
            let mut e = [w.max(f[0]), h.max(f[1])];
            if let Some(m) = content.filter(|_| matches!(kind, K_INPUT | K_TEXTAREA)) {
                e = [e[0].max(q(m[0])), e[1].max(q(m[1]))];
            }
            e
        };
        let font = self.t(i).font;
        self.put(i, [x, y, w, h], ext, font, translate);
        if kind != K_TEXT && !self.clips(i) {
            // a leaf's extent is its content (a paragraph's lines)
            let far = if self.t(i).kids.is_empty() { ext } else { self.t(i).flow_far };
            self.tm(i).reach = [w.max(far[0]), h.max(far[1])];
        }
        // Percentage paddings resolve against the containing block: paint reads them back (`pad_at`: an image's object-fit
        // rect, an icon's size).
        if kind != K_TEXT && self.ui.props_at(i).rel as u32 & REL_PAD != 0 {
            let p = l.padding;
            self.ui.keep_pads(i, &[q(p.top), q(p.right), q(p.bottom), q(p.left)]);
        }
    }
}

impl TraversePartialTree for Tl<'_> {
    type ChildIter<'a>
        = std::iter::Map<std::slice::Iter<'a, u32>, fn(&u32) -> NodeId>
    where
        Self: 'a;
    fn child_ids(&self, n: NodeId) -> Self::ChildIter<'_> {
        self.t(ix(n)).kids.iter().map(nid as fn(&u32) -> NodeId)
    }
    fn child_count(&self, n: NodeId) -> usize {
        self.t(ix(n)).kids.len()
    }
    fn get_child_id(&self, n: NodeId, k: usize) -> NodeId {
        NodeId::from(self.t(ix(n)).kids[k] as usize)
    }
}

impl LayoutPartialTree for Tl<'_> {
    type CoreContainerStyle<'a>
        = LayoutStyle<'a>
    where
        Self: 'a;
    type CustomIdent = String;
    fn get_core_container_style(&self, n: NodeId) -> LayoutStyle<'_> {
        self.view(ix(n))
    }
    fn resolve_calc_value(&self, v: *const (), basis: f32) -> f32 {
        self.calc(v, basis)
    }
    fn set_unrounded_layout(&mut self, n: NodeId, l: &Layout) {
        self.write(ix(n), l);
    }
    fn compute_child_layout(&mut self, n: NodeId, inputs: LayoutInput) -> LayoutOutput {
        self.compute(n, inputs, None)
    }
}

impl LayoutFlexboxContainer for Tl<'_> {
    type FlexboxContainerStyle<'a>
        = LayoutStyle<'a>
    where
        Self: 'a;
    type FlexboxItemStyle<'a>
        = LayoutStyle<'a>
    where
        Self: 'a;
    fn get_flexbox_container_style(&self, n: NodeId) -> LayoutStyle<'_> {
        self.view(ix(n))
    }
    fn get_flexbox_child_style(&self, n: NodeId) -> LayoutStyle<'_> {
        self.view(ix(n))
    }
}

impl LayoutGridContainer for Tl<'_> {
    type GridContainerStyle<'a>
        = LayoutStyle<'a>
    where
        Self: 'a;
    type GridItemStyle<'a>
        = LayoutStyle<'a>
    where
        Self: 'a;
    fn get_grid_container_style(&self, n: NodeId) -> LayoutStyle<'_> {
        self.view(ix(n))
    }
    fn get_grid_child_style(&self, n: NodeId) -> LayoutStyle<'_> {
        self.view(ix(n))
    }
}

impl LayoutBlockContainer for Tl<'_> {
    type BlockContainerStyle<'a>
        = LayoutStyle<'a>
    where
        Self: 'a;
    type BlockItemStyle<'a>
        = LayoutStyle<'a>
    where
        Self: 'a;
    fn get_block_container_style(&self, n: NodeId) -> LayoutStyle<'_> {
        self.view(ix(n))
    }
    fn get_block_child_style(&self, n: NodeId) -> LayoutStyle<'_> {
        self.view(ix(n))
    }
    fn compute_block_child_layout(&mut self, n: NodeId, inputs: LayoutInput, ctx: Option<&mut BlockContext<'_>>) -> LayoutOutput {
        self.compute(n, inputs, ctx)
    }
}

impl LayoutContainingBlock for Tl<'_> {
    type OofItemStyle<'a>
        = LayoutStyle<'a>
    where
        Self: 'a;
    fn get_oof_item_style(&self, n: NodeId) -> LayoutStyle<'_> {
        self.view(ix(n))
    }
    // Boxes are converted to parent-relative coordinates when they are written (`write`), so the hoisted lists are not kept.
    fn clear_hoisted_children(&mut self, _: NodeId) {}
    fn add_hoisted_children(&mut self, _: NodeId, _: &[NodeId]) {}
}

impl CacheTree for Tl<'_> {
    fn cache_get(&mut self, n: NodeId, input: &LayoutInput) -> Option<LayoutOutput> {
        let t = self.tm(ix(n));
        if t.relayout && input.run_mode == RunMode::PerformLayout {
            return None;
        }
        t.cache.get(input)
    }
    fn cache_store(&mut self, n: NodeId, input: &LayoutInput, out: LayoutOutput) {
        let t = self.tm(ix(n));
        if input.run_mode == RunMode::PerformLayout {
            t.relayout = false;
        }
        t.cache.store(input, out)
    }
    fn cache_clear(&mut self, n: NodeId) {
        self.tm(ix(n)).clear();
    }
}
