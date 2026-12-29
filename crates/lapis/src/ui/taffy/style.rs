//! The style view Taffy reads: it borrows the resolved `StyleProps` and converts on read —
//! `vw / vh` to px with the current viewport, calc without a percentage term to px, the encoded modes to Taffy lengths.
//! Nothing is copied, so a viewport change only needs the affected caches cleared.

use super::super::style::*;
use super::super::tree::*;
use ::taffy::prelude::*;
use ::taffy::{
    GenericGridTemplateComponent, GridContainerStyle, GridItemStyle, GridPlacement, GridTemplateArea, GridTemplateRepetition, Line,
    TrackSizingFunction, AlignContent, AlignItems, AlignSelf, BlockContainerStyle, BlockItemStyle, BoxSizing, CoreStyle, FlexDirection, FlexWrap,
    FlexboxContainerStyle, FlexboxItemStyle, JustifyContent, OofItemStyle, Overflow, Point, Position, Rect, TextAlign,
};

/// A calc() handle: Taffy wants a non-null pointer-sized value with the low 3 bits clear.
pub(crate) fn calc_handle(k: u32) -> *const () {
    ((k as usize + 1) << 3) as *const ()
}

pub(crate) fn calc_index(p: *const ()) -> u32 {
    ((p as usize >> 3) - 1) as u32
}

/// calc() with a resolved percentage basis: px + % · basis + vw + vh + rem (the `add_calc` coefficient table).
pub(crate) fn calc_value(st: &UiStyle, vp: [f32; 2], k: u32, basis: f32) -> f32 {
    let mut r = st.calc_term(k, 0) as f32;
    let pct = st.calc_term(k, 1) as f32;
    if pct != 0.0 {
        r += pct * basis;
    }
    let vw = st.calc_term(k, 2) as f32;
    if vw != 0.0 {
        r += vw * vp[0];
    }
    let vh = st.calc_term(k, 3) as f32;
    if vh != 0.0 {
        r += vh * vp[1];
    }
    let rem = st.calc_term(k, 4) as f32;
    if rem != 0.0 {
        r += rem * st.font_scale() as f32;
    }
    r
}

/// A decoded length.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum L {
    Auto,
    Px(f32),
    Pct(f32),
    Calc(u32),
    Fit,
    MinContent,
    MaxContent,
}

impl L {
    fn lpa(self) -> LengthPercentageAuto {
        match self {
            L::Px(v) => LengthPercentageAuto::length(v),
            L::Pct(v) => LengthPercentageAuto::percent(v),
            L::Calc(k) => LengthPercentageAuto::calc(calc_handle(k)),
            _ => LengthPercentageAuto::auto(),
        }
    }
    fn lp(self) -> LengthPercentage {
        match self {
            L::Px(v) => LengthPercentage::length(v),
            L::Pct(v) => LengthPercentage::percent(v),
            L::Calc(k) => LengthPercentage::calc(calc_handle(k)),
            _ => LengthPercentage::length(0.0),
        }
    }
    fn dim(self) -> Dimension {
        match self {
            L::Px(v) => Dimension::length(v),
            L::Pct(v) => Dimension::percent(v),
            L::Calc(k) => Dimension::calc(calc_handle(k)),
            L::Fit => Dimension::fit_content(),
            L::MinContent => Dimension::min_content(),
            L::MaxContent => Dimension::max_content(),
            L::Auto => Dimension::auto(),
        }
    }
    /// The px value against `basis` (None: an unresolved percentage basis).
    pub(crate) fn px(self, st: &UiStyle, vp: [f32; 2], basis: Option<f32>) -> Option<f32> {
        match self {
            L::Px(v) => Some(v),
            L::Pct(v) => basis.map(|b| b * v),
            L::Calc(k) => basis.map(|b| calc_value(st, vp, k, b)),
            _ => None,
        }
    }
}

/// The style view of one node (`LayoutPartialTree::CoreContainerStyle` and the other style traits).
pub(crate) struct LayoutStyle<'a> {
    pub(crate) s: &'a StyleProps,
    pub(crate) st: &'a UiStyle,
    pub(crate) vp: [f32; 2],
    /// The layout root: viewport-sized, no margins, positioned at (0, 0) at exactly the
    /// viewport size; the containing block of `absolute` descendants.
    pub(crate) root: bool,
    pub(crate) kind: u32,
    /// An image's natural aspect ratio (a replaced element).
    pub(crate) ratio: Option<f32>,
    /// An inline component: the containing block of its `absolute` descendants, as if `relative`.
    pub(crate) atom: bool,
    /// The limit of a `Fit` overlay: (0 width, 1 height), the length, and what a percentage maximum is of.
    pub(crate) limit: Option<(usize, f32, f32)>,
}

impl LayoutStyle<'_> {
    /// calc(): without a percentage term the value is definite whatever the basis, so it is resolved here (Taffy treats a
    /// calc handle with an unresolved basis as auto); with one, Taffy calls back with the basis (`resolve_calc_value`).
    fn calc(&self, k: u32) -> L {
        if self.st.calc_term(k, 1) == 0.0 {
            L::Px(calc_value(self.st, self.vp, k, 0.0))
        } else {
            L::Calc(k)
        }
    }

    /// width / height (`SIZE_*` / `U_*`).
    pub(crate) fn size_len(&self, mode: u8, v: f64) -> L {
        match mode as u32 {
            SIZE_FIXED => L::Px(v as f32),
            SIZE_PCT => L::Pct(v as f32),
            SIZE_FIT => L::Fit,
            U_VW => L::Px(v as f32 * self.vp[0]),
            U_VH => L::Px(v as f32 * self.vp[1]),
            U_MIN => L::MinContent,
            U_MAX => L::MaxContent,
            U_CALC => self.calc(v as u32),
            _ => L::Auto,
        }
    }

    /// inset / min / max / flex-basis (`LEN_*`): px, %, vw, vh, calc; anything else is auto (min) or none (max).
    pub(crate) fn len(&self, mode: u8, v: f64) -> L {
        match mode as u32 {
            LEN_PX => L::Px(v as f32),
            LEN_PCT => L::Pct(v as f32),
            U_VW => L::Px(v as f32 * self.vp[0]),
            U_VH => L::Px(v as f32 * self.vp[1]),
            U_CALC => self.calc(v as u32),
            _ => L::Auto,
        }
    }

    /// margin / padding / gap (`PAD_MODE`): the value is plain px unless the node's `rel` bit says the side is relative.
    pub(crate) fn box_len(&self, rel: u32, mode: u8, v: f64) -> L {
        if self.s.rel as u32 & rel == 0 {
            return if mode as u32 == MAR_AUTO { L::Auto } else { L::Px(v as f32) };
        }
        match mode as u32 {
            0 | 1 => L::Px(v as f32),
            LEN_PCT => L::Pct(v as f32),
            U_VW => L::Px(v as f32 * self.vp[0]),
            U_VH => L::Px(v as f32 * self.vp[1]),
            U_CALC => self.calc(v as u32),
            _ => L::Auto,
        }
    }

    pub(crate) fn pads(&self) -> [L; 4] {
        let s = self.s;
        let sides = [(s.pad_t_mode, s.pad_t), (s.pad_r_mode, s.pad_r),
                     (s.pad_b_mode, s.pad_b), (s.pad_l_mode, s.pad_l)];
        std::array::from_fn(|edge| {
            let (mode, extra) = sides[edge];
            match super::super::environment::EnvironmentLength::decode(edge, mode, extra) {
                Some(value) => L::Px(value.resolve(self.st.environment) as f32),
                None => self.box_len(REL_PAD, mode, extra),
            }
        })
    }

    /// Padding + border, horizontal and vertical, with percentages against `basis` (the containing block's width).
    pub(crate) fn pad_border(&self, basis: Option<f32>) -> [f32; 2] {
        if self.kind == K_TEXT {
            return [0.0; 2];
        }
        let p = self.pads().map(|l| l.px(self.st, self.vp, basis).unwrap_or(0.0));
        let b = super::super::style::border_sides(self.s);
        [p[1] + p[3] + b[1] + b[3], p[0] + p[2] + b[0] + b[2]]
    }

    /// Padding + border per side [top, right, bottom, left], percentages against `basis` (the containing block's width).
    pub(crate) fn pad_border_sides(&self, basis: Option<f32>) -> [f32; 4] {
        if self.kind == K_TEXT {
            return [0.0; 4];
        }
        let p = self.pads().map(|l| l.px(self.st, self.vp, basis).unwrap_or(0.0));
        let b = super::super::style::border_sides(self.s);
        [p[0] + b[0], p[1] + b[1], p[2] + b[2], p[3] + b[3]]
    }

    /// The offset `position: relative` adds ([x, y]; percentages against the containing block's content size).
    pub(crate) fn relative_offset(&self, cb: [Option<f32>; 2]) -> [f32; 2] {
        if self.kind == K_TEXT || self.root || self.s.position as u32 != POS_RELATIVE {
            return [0.0; 2];
        }
        let s = self.s;
        let px = |mode: u8, v: f64, basis: Option<f32>| self.len(mode, v).px(self.st, self.vp, basis);
        let x = px(s.inset_l_mode, s.inset_l, cb[0]).or_else(|| px(s.inset_r_mode, s.inset_r, cb[0]).map(|r| -r)).unwrap_or(0.0);
        let y = px(s.inset_t_mode, s.inset_t, cb[1]).or_else(|| px(s.inset_b_mode, s.inset_b, cb[1]).map(|b| -b)).unwrap_or(0.0);
        [x, y]
    }

    fn align(v: u32) -> AlignItems {
        match v {
            ALIGN_START => AlignItems::FLEX_START,
            ALIGN_CENTER => AlignItems::CENTER,
            ALIGN_END => AlignItems::FLEX_END,
            ALIGN_BASELINE => AlignItems::BASELINE,
            _ => AlignItems::STRETCH,
        }
    }

    fn content(v: u32) -> AlignContent {
        match v {
            1 => AlignContent::FLEX_START,
            2 => AlignContent::CENTER,
            3 => AlignContent::FLEX_END,
            4 => AlignContent::SPACE_BETWEEN,
            5 => AlignContent::SPACE_AROUND,
            6 => AlignContent::SPACE_EVENLY,
            7 => AlignContent::STRETCH,
            _ => AlignContent::NORMAL,
        }
    }

    /// `align-content` of a block container. The text of a one-line field is in the middle of its content box, as a browser puts it
    /// (at the top when it is taller).
    fn block_content(&self) -> AlignContent {
        if self.kind == K_INPUT && self.s.align_content == 0 { AlignContent::SAFE_CENTER } else { Self::content(self.s.align_content as u32) }
    }

    fn overflow_axis(v: u8) -> Overflow {
        match v {
            1 => Overflow::Scroll,
            2 => Overflow::Hidden,
            _ => Overflow::Visible,
        }
    }

    fn is_leaf(&self) -> bool {
        matches!(self.kind, K_TEXT | K_ICON | K_IMAGE | crate::ui::tree::K_PATH | crate::ui::tree::K_SVG)
    }
}

impl CoreStyle for LayoutStyle<'_> {
    type CustomIdent = String;

    fn is_block(&self) -> bool {
        !self.is_leaf() && !matches!(self.s.display as u32, DISPLAY_FLEX | DISPLAY_GRID)
    }
    fn is_compressible_replaced(&self) -> bool {
        // Images, and form controls sized by their text (`field-sizing: content`): an auto width is their intrinsic width,
        // not stretched by block layout (as in CSS).
        matches!(self.kind, K_IMAGE | crate::ui::tree::K_PATH | crate::ui::tree::K_SVG) || (matches!(self.kind, K_INPUT | K_TEXTAREA) && self.s.field_sizing != 0)
    }
    fn is_replaced(&self) -> bool {
        matches!(self.kind, K_IMAGE | crate::ui::tree::K_PATH | crate::ui::tree::K_SVG)
    }
    fn box_sizing(&self) -> BoxSizing {
        // Native has always sized border boxes.
        BoxSizing::BorderBox
    }
    fn overflow(&self) -> Point<Overflow> {
        if self.kind == K_TEXT {
            return Point { x: Overflow::Visible, y: Overflow::Visible };
        }
        let (x, y) = (Self::overflow_axis(self.s.overflow_x), Self::overflow_axis(self.s.overflow_y));
        // CSS Overflow 3: `visible` computes to `auto` when the other axis is neither visible nor clip.
        let other = |o: Overflow, p: Overflow| if o == Overflow::Visible && p.is_scroll_container() { Overflow::Scroll } else { o };
        Point { x: other(x, y), y: other(y, x) }
    }
    fn position(&self) -> Position {
        if self.root {
            return Position::Relative;
        }
        if self.kind == K_TEXT {
            return Position::Static;
        }
        match self.s.position as u32 {
            POS_STATIC if self.atom => Position::Relative,
            POS_RELATIVE => Position::Relative,
            POS_ABSOLUTE => Position::Absolute,
            3 => Position::Sticky,
            POS_FIXED => Position::Fixed,
            _ => Position::Static,
        }
    }
    fn inset(&self) -> Rect<LengthPercentageAuto> {
        if self.root || self.kind == K_TEXT {
            return Rect { left: LengthPercentageAuto::auto(), right: LengthPercentageAuto::auto(), top: LengthPercentageAuto::auto(), bottom: LengthPercentageAuto::auto() };
        }
        let s = self.s;
        Rect {
            left: self.len(s.inset_l_mode, s.inset_l).lpa(),
            right: self.len(s.inset_r_mode, s.inset_r).lpa(),
            top: self.len(s.inset_t_mode, s.inset_t).lpa(),
            bottom: self.len(s.inset_b_mode, s.inset_b).lpa(),
        }
    }
    fn size(&self) -> Size<Dimension> {
        if self.root {
            return Size { width: Dimension::length(self.vp[0]), height: Dimension::length(self.vp[1]) };
        }
        if self.kind == K_TEXT {
            return Size { width: Dimension::auto(), height: Dimension::auto() };
        }
        let s = self.s;
        Size { width: self.size_len(s.w_mode, s.w).dim(), height: self.size_len(s.h_mode, s.h).dim() }
    }
    fn min_size(&self) -> Size<LengthPercentageAuto> {
        if self.kind == K_TEXT {
            return Size { width: LengthPercentageAuto::auto(), height: LengthPercentageAuto::auto() };
        }
        let s = self.s;
        Size { width: self.len(s.min_w_mode, s.min_w).lpa(), height: self.len(s.min_h_mode, s.min_h).lpa() }
    }
    fn max_size(&self) -> Size<LengthPercentageAuto> {
        if self.kind == K_TEXT {
            return Size { width: LengthPercentageAuto::auto(), height: LengthPercentageAuto::auto() };
        }
        let s = self.s;
        let mut max = [self.len(s.max_w_mode, s.max_w), self.len(s.max_h_mode, s.max_h)];
        if let Some((axis, limit, basis)) = self.limit {
            let own = max[axis].px(self.st, self.vp, Some(basis)).unwrap_or(limit);
            max[axis] = L::Px(own.min(limit));
        }
        Size { width: max[0].lpa(), height: max[1].lpa() }
    }
    fn aspect_ratio(&self) -> Option<f32> {
        self.ratio
    }
    fn margin(&self) -> Rect<LengthPercentageAuto> {
        let zero = LengthPercentageAuto::length(0.0);
        if self.root || self.kind == K_TEXT {
            return Rect { left: zero, right: zero, top: zero, bottom: zero };
        }
        let s = self.s;
        Rect {
            left: self.box_len(REL_LEN, s.mar_l_mode, s.mar_l).lpa(),
            right: self.box_len(REL_LEN, s.mar_r_mode, s.mar_r).lpa(),
            top: self.box_len(REL_LEN, s.mar_t_mode, s.mar_t).lpa(),
            bottom: self.box_len(REL_LEN, s.mar_b_mode, s.mar_b).lpa(),
        }
    }
    fn padding(&self) -> Rect<LengthPercentage> {
        if self.kind == K_TEXT {
            let z = LengthPercentage::length(0.0);
            return Rect { left: z, right: z, top: z, bottom: z };
        }
        let [t, r, b, l] = self.pads();
        Rect { left: l.lp(), right: r.lp(), top: t.lp(), bottom: b.lp() }
    }
    fn border(&self) -> Rect<LengthPercentage> {
        if self.kind == K_TEXT {
            let z = LengthPercentage::length(0.0);
            return Rect { left: z, right: z, top: z, bottom: z };
        }
        let [t, r, b, l] = super::super::style::border_sides(self.s).map(LengthPercentage::length);
        Rect { left: l, right: r, top: t, bottom: b }
    }
}

impl FlexboxContainerStyle for LayoutStyle<'_> {
    fn flex_direction(&self) -> FlexDirection {
        if self.s.dir as u32 == DIR_COL { FlexDirection::Column } else { FlexDirection::Row }
    }
    fn flex_wrap(&self) -> FlexWrap {
        if self.s.wrap == 1 { FlexWrap::Wrap } else { FlexWrap::NoWrap }
    }
    fn gap(&self) -> Size<LengthPercentage> {
        let s = self.s;
        Size { width: self.box_len(REL_GAP, s.gap_x_mode, s.gap_x).lp(), height: self.box_len(REL_GAP, s.gap_y_mode, s.gap_y).lp() }
    }
    fn align_content(&self) -> AlignContent {
        Self::content(self.s.align_content as u32)
    }
    fn align_items(&self) -> AlignItems {
        Self::align(self.s.align as u32)
    }
    fn justify_content(&self) -> JustifyContent {
        match self.s.justify as u32 {
            JUSTIFY_CENTER => JustifyContent::CENTER,
            JUSTIFY_END => JustifyContent::FLEX_END,
            JUSTIFY_BETWEEN => JustifyContent::SPACE_BETWEEN,
            JUSTIFY_AROUND => JustifyContent::SPACE_AROUND,
            JUSTIFY_EVENLY => JustifyContent::SPACE_EVENLY,
            _ => JustifyContent::NORMAL,
        }
    }
}

impl FlexboxItemStyle for LayoutStyle<'_> {
    fn flex_basis(&self) -> Dimension {
        if self.kind == K_TEXT {
            return Dimension::auto();
        }
        let s = self.s;
        match s.basis_mode as u32 {
            U_MIN => Dimension::min_content(),
            U_MAX => Dimension::max_content(),
            _ => self.len(s.basis_mode, s.basis).dim(),
        }
    }
    fn flex_grow(&self) -> f32 {
        if self.kind == K_TEXT { 0.0 } else { self.s.grow as f32 }
    }
    fn flex_shrink(&self) -> f32 {
        if self.kind == K_TEXT { 1.0 } else { self.s.shrink as f32 }
    }
    fn align_self(&self) -> Option<AlignSelf> {
        if self.kind == K_TEXT || self.s.align_self == 0 {
            None
        } else {
            Some(Self::align(self.s.align_self as u32 - 1))
        }
    }
}

/// One `repeat(N, minmax(0, 1fr))` track of a `grid-cols-N` / `grid-rows-N` (NATIVE-GRID-1); the N tracks are written out, not a repeat().
type GridTrack<'a> = GenericGridTemplateComponent<String, &'a GridTemplateRepetition<String>>;
type GridTracks<'a> = std::iter::Map<std::ops::Range<u16>, fn(u16) -> GridTrack<'a>>;

fn even_track<'a>(_: u16) -> GridTrack<'a> {
    GenericGridTemplateComponent::Single(flex::<f32, TrackSizingFunction>(1.0))
}

impl LayoutStyle<'_> {
    fn tracks<'a>(&'a self, n: u8) -> GridTracks<'a> {
        (0..n as u16).map(even_track as fn(u16) -> GridTrack<'a>)
    }

    /// `col-span-N` / `row-span-N`: 0 is one track, a negative value (`full`) runs from the first line to the last.
    fn grid_line(span: f32) -> Line<GridPlacement<String>> {
        if span < 0.0 {
            Line { start: line(1), end: line(-1) }
        } else {
            Line { start: GridPlacement::Auto, end: GridPlacement::Span(span.max(1.0) as u16) }
        }
    }
}

impl GridContainerStyle for LayoutStyle<'_> {
    type Repetition<'a>
        = &'a GridTemplateRepetition<String>
    where
        Self: 'a;
    type TemplateTrackList<'a>
        = GridTracks<'a>
    where
        Self: 'a;
    type AutoTrackList<'a>
        = std::iter::Copied<std::slice::Iter<'a, TrackSizingFunction>>
    where
        Self: 'a;
    type TemplateLineNames<'a>
        = std::iter::Map<std::slice::Iter<'a, Vec<String>>, fn(&Vec<String>) -> std::slice::Iter<'_, String>>
    where
        Self: 'a;
    type GridTemplateAreas<'a>
        = std::iter::Cloned<std::slice::Iter<'a, GridTemplateArea<String>>>
    where
        Self: 'a;

    fn grid_template_rows(&self) -> Option<Self::TemplateTrackList<'_>> {
        Some(self.tracks(self.s.grid_rows))
    }
    fn grid_template_columns(&self) -> Option<Self::TemplateTrackList<'_>> {
        Some(self.tracks(self.s.grid_cols))
    }
    // Implicit tracks are `auto` (the Tailwind default: rows grow with their content).
    fn grid_auto_rows(&self) -> Self::AutoTrackList<'_> {
        [].iter().copied()
    }
    fn grid_auto_columns(&self) -> Self::AutoTrackList<'_> {
        [].iter().copied()
    }
    fn grid_template_areas(&self) -> Option<Self::GridTemplateAreas<'_>> {
        None
    }
    fn grid_template_column_names(&self) -> Option<Self::TemplateLineNames<'_>> {
        None
    }
    fn grid_template_row_names(&self) -> Option<Self::TemplateLineNames<'_>> {
        None
    }
    fn gap(&self) -> Size<LengthPercentage> {
        FlexboxContainerStyle::gap(self)
    }
    fn align_content(&self) -> AlignContent {
        Self::content(self.s.align_content as u32)
    }
    fn justify_content(&self) -> JustifyContent {
        FlexboxContainerStyle::justify_content(self)
    }
    fn align_items(&self) -> AlignItems {
        Self::align(self.s.align as u32)
    }
}

impl GridItemStyle for LayoutStyle<'_> {
    fn grid_row(&self) -> Line<GridPlacement<String>> {
        Self::grid_line(self.s.row_span)
    }
    fn grid_column(&self) -> Line<GridPlacement<String>> {
        Self::grid_line(self.s.col_span)
    }
    fn align_self(&self) -> Option<AlignSelf> {
        FlexboxItemStyle::align_self(self)
    }
}

impl BlockContainerStyle for LayoutStyle<'_> {
    fn text_align(&self) -> TextAlign {
        TextAlign::Auto
    }
    fn align_content(&self) -> AlignContent {
        self.block_content()
    }
}

impl BlockItemStyle for LayoutStyle<'_> {
    fn align_self(&self) -> Option<AlignSelf> {
        FlexboxItemStyle::align_self(self)
    }
    fn align_content(&self) -> AlignContent {
        if self.kind == K_TEXT { AlignContent::NORMAL } else { self.block_content() }
    }
}

impl OofItemStyle for LayoutStyle<'_> {
    fn align_self(&self) -> Option<AlignSelf> {
        FlexboxItemStyle::align_self(self)
    }
}
