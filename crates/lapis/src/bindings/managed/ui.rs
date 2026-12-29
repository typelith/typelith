use super::LapisCompositor;
use crate::ui::extras::Anchor;
use crate::wire::AnchorFlag;
use lith::{Pinned, Scope};

#[derive(Default)]
pub(super) struct Observations {
    next: u64,
    targets: std::collections::HashMap<i64, Observation>,
}

struct Observation {
    order: u64,
    border: bool,
    last: [f64; 2],
}

impl LapisCompositor {
    pub(crate) fn create_text_units(&mut self, units: Vec<u16>) -> f64 { #[cfg(feature = "inspect")] if true { return self.inspect_created_text(units); }
        self.ui.create_text(units) as f64
    }

    pub(crate) fn node_text_units(&self, node: f64) -> &[u16] {
        self.ui.text(node as i64)
    }

}

#[cfg(feature = "rt")]
#[lith::methods]
impl LapisCompositor {
    #[lith(receiver)]
    pub fn create_text(
        this: Pinned<LapisCompositor>,
        scope: &mut Scope<'_>,
        value: Pinned<lith::String>,
    ) -> lith::Result<f64> {
        let units = value.get(scope)?.to_utf16()?;
        this.get(scope)?
            .with_mut(scope, |host| host.create_text_units(units))
    }

    #[lith(receiver)]
    pub fn node_text(
        this: Pinned<LapisCompositor>,
        scope: &mut Scope<'_>,
        node: f64,
    ) -> lith::Result<Pinned<lith::String>> {
        let units = this
            .get(scope)?
            .with(scope, |host| host.node_text_units(node).to_vec())?;
        lith::String::from_utf16(scope, &units)?.pin()
    }

}

#[cfg_attr(feature = "rt", lith::methods)]
impl LapisCompositor {
    /// A repeated observe restarts initial delivery at the end of this observer.
    pub fn observe_resize(&mut self, id: u32, node: f64, border: bool) {
        let group = self.resize.entry(id).or_default();
        group.next += 1;
        group.targets.insert(node as i64, Observation { order: group.next, border, last: [-1.; 2] });
    }

    /// A null handle disconnects the observer. Return whether it still has targets.
    pub fn unobserve_resize(&mut self, id: u32, node: f64) -> bool {
        if let Some(group) = self.resize.get_mut(&id) {
            group.targets.remove(&(node as i64));
            if node != 0. && !group.targets.is_empty() { return true; }
            self.resize.remove(&id);
        }
        false
    }

    /// One post-layout read per observer. Emit only changed entries, in
    /// registration order. A zero sentinel means the last target was freed.
    pub fn resize_entries(&mut self, id: u32) -> Vec<f64> {
        let Some(group) = self.resize.get_mut(&id) else { return vec![0.]; };
        let mut changes = Vec::new();
        group.targets.retain(|&h, o| {
            if !self.ui.valid(h) { return false; }
            let [_, _, w, height] = self.ui.node_box(h);
            if o.border && o.last == [w, height] { return true; }
            // The padding as layout resolved it, and each side's own border.
            let i = self.ui.index(h);
            let [pt, pr, pb, pl] = [0, 1, 2, 3].map(|k| self.ui.pad_at(i, k));
            let [bt, br, bb, bl] = crate::ui::style::border_sides(self.ui.style(h)).map(f64::from);
            let cw = (w - pl - pr - bl - br).max(0.);
            let ch = (height - pt - pb - bt - bb).max(0.);
            let size = if o.border { [w, height] } else { [cw, ch] };
            if o.last != size {
                o.last = size;
                changes.push((o.order, [h as f64, pl, pt, cw, ch, w, height]));
            }
            true
        });
        if group.targets.is_empty() {
            self.resize.remove(&id);
            return vec![0.];
        }
        changes.sort_unstable_by_key(|c| c.0);
        changes.into_iter().flat_map(|(_, row)| row).collect()
    }

    #[lith::fast]
    pub fn remove_node(&mut self, node: f64) {
        self.ui.remove(node as i64);
    }

    #[lith::fast]
    #[lith::inlinable]
    pub fn create_element(&mut self, kind: f64) -> Result<f64, lith::Error> {
        // Through Marker without 4 (text): the kinds Ui::create_element builds (a TypeError, not its assert)
        let k = kind as i32;
        if !(1..=crate::ui::tree::K_MARKER as i32).contains(&k) || k == 4 || f64::from(k) != kind {
            return Err(lith::Error::Type { expected: "", actual: format!("lapis: unknown element kind {kind}") });
        } #[cfg(feature = "inspect")] if true { return Ok(self.inspect_created_element(k)); }
        Ok(self.ui.create_element(k) as f64)
    }

    #[lith::fast]
    pub fn valid(&self, node: f64) -> bool {
        crate::segments::NodeHandle::from_number(node).and_then(|h| self.ui.resolve(h)).is_some()
    }
    #[lith::fast]
    pub fn kind(&self, node: f64) -> u32 {
        self.ui.kind(node as i64)
    }
    #[lith::fast]
    pub fn parent(&self, node: f64) -> f64 {
        self.ui.parent(node as i64) as f64
    }
    #[lith::fast]
    pub fn first_child(&self, node: f64) -> f64 {
        self.ui.mount_link(node as i64, 1) as f64
    }
    #[lith::fast]
    pub fn next_sibling(&self, node: f64) -> f64 {
        self.ui.mount_link(node as i64, 3) as f64
    }
    #[lith::fast]
    pub fn live_count(&self) -> u32 {
        self.ui.live_count()
    }
    #[lith::fast]
    pub fn node_box(&self, node: f64, field: f64) -> f64 {
        let node = node as i64;
        match field as i32 {
            field @ 0..=3 => self.ui.node_box(node)[field as usize],
            field @ 4..=5 => self.ui.extent(node)[field as usize - 4],
            _ => 0.0,
        }
    }
    /// The per-line rects [x, y, w, h]* of a span or text node inside a rich paragraph, in the node's own box
    /// coordinates (its box is the paragraph's content box); empty for any other node.
    pub fn inline_rects(&self, node: f64) -> Vec<f64> {
        let node = node as i64;
        if !self.ui.valid(node) {
            return vec![];
        }
        self.ui.inline_rects(self.ui.index(node)).into_iter().flatten().collect()
    }
    #[lith::fast]
    pub fn layout(&mut self, root: f64, width: f64, height: f64) { #[cfg(feature = "inspect")] self.inspect.apply(&mut self.ui);
        if self.host.take_fonts_changed() { self.ui.fonts_changed(); }
        self.ui.layout(root as i64, width, height);
        self.finish_edit_layout();
    }
    #[lith::fast]
    pub fn layout_hit_test(&mut self, root: f64, x: f64, y: f64) -> f64 {
        self.ui.hit_test(root as i64, x, y) as f64
    }

    pub fn register_styles(&mut self, data: Vec<f64>) -> Result<(), String> {
        self.ui.register_styles(&data).map_err(str::to_owned)
    }
    pub fn register_groups(&mut self, data: Vec<f64>) {
        self.ui.register_groups(&data);
    }
    pub fn combine_styles(&mut self, ids: Vec<f64>) -> Result<u32, String> {
        let ids: Vec<u32> = ids.into_iter().map(|id| id as i32 as u32).collect();
        self.ui.combine_styles(&ids).map_err(str::to_owned)
    }
    #[lith::fast]
    pub fn add_calc(&mut self, px: f64, pct: f64, vw: f64, vh: f64, rem: f64) -> u32 {
        self.ui.add_calc(px, pct, vw, vh, rem)
    }
    #[lith::fast]
    #[lith::inlinable]
    pub fn set_style(&mut self, node: f64, style: f64) {
        self.ui.set_style(node as i64, style as i32); #[cfg(feature = "inspect")] self.inspect_styled(node as i64);
    }
    #[lith::fast]
    pub fn set_style_flag(&mut self, node: f64, style: f64, on: bool) {
        self.ui.set_style_flag(node as i64, style as i32, on);
    }
    #[lith::fast]
    #[lith::inlinable]
    pub fn set_style_value(&mut self, node: f64, property: f64, mode: f64, value: f64) {
        self.ui.set_style_value(
            node as i64,
            property as i32 as u32,
            mode as i32 as u32,
            value,
        );
    }
    #[lith::fast]
    pub fn style_field(&self, node: f64, field: f64) -> f64 {
        self.ui.style_field(node as i64, field as i32 as u32)
    }
    #[lith::fast]
    pub fn state_bits(&self, node: f64) -> i32 {
        self.ui.state_of(self.ui.need(node as i64)) as i32
    }
    #[lith::fast]
    pub fn state_bits2(&self, node: f64) -> i32 {
        self.ui.state_of2(self.ui.need(node as i64)) as i32
    }
    #[lith::fast]
    pub fn set_state_bits(&mut self, node: f64, mask: f64, bits: f64) {
        self.ui
            .set_state_bits(node as i64, mask as i32 as u32, bits as i32 as u32);
    }
    /// The node's data-state value id (plan S6.2 (b); 0 = absent / unnamed).
    #[lith::fast]
    pub fn set_data_state(&mut self, node: f64, id: f64) {
        self.ui.set_data_state(node as i64, id as u16);
    }
    #[lith::fast]
    pub fn set_state2_bits(&mut self, node: f64, mask: f64, bits: f64) {
        self.ui
            .set_state2_bits(node as i64, mask as i32 as u32, bits as i32 as u32);
    }
    #[lith::fast]
    pub fn set_hover(&mut self, node: f64, on: bool) {
        self.ui.set_hover(node as i64, on);
    }
    /// The colour token `slot` (palette.ts order) where `node` stands: its scoped palette, else the program's table;
    /// 0 when the program registered none.
    #[lith::fast]
    pub fn theme_color(&self, node: f64, slot: f64, dark: bool) -> u32 {
        self.ui.theme_color(node as i64, slot as u8, dark)
    }
    /// Effective `cursor` of the node (inherited as in CSS): CURSOR ordinal, 0 (auto) when unset.
    /// Effective `user-select` (0 auto, 1 none, 2 text, 3 all; text for inputs, none for buttons).
    #[lith::fast]
    pub fn user_select_of(&self, node: f64) -> u32 {
        self.ui.user_select(node as i64)
    }
    #[lith::fast]
    pub fn cursor_of(&self, node: f64) -> u32 {
        self.ui.cursor(node as i64)
    }
    /// `node` is a `<Link>` (its default cursor is `pointer`, as the UA style of `a:any-link`).
    #[lith::fast]
    pub fn set_link(&mut self, node: f64, on: bool) {
        let node = node as i64;
        if self.ui.valid(node) {
            self.ui.set_link_flag(node, on);
        }
    }
    /// An inline component cut by `line-clamp` or the ellipsis (not painted, not hit, not focusable).
    #[lith::fast]
    pub fn inline_clipped(&self, node: f64) -> bool {
        let node = node as i64;
        self.ui.valid(node) && self.ui.inline_clipped(self.ui.index(node))
    }
    #[lith::fast]
    pub fn set_hit_mode(&mut self, node: f64, mode: f64) {
        self.ui.set_hit_mode(node as i64, mode as i32);
    }
    pub fn set_anchor(&mut self, node: f64, anchor: f64, placement: f64, gap: f64, padding: f64) -> Result<(), String> {
        let node = checked_handle(node)?;
        let anchor = checked_handle(anchor)?;
        let flags = placement as u32 & !63;
        if !placement.is_finite() || placement.fract() != 0.0 || placement < 0.0 || flags & !AnchorFlag::Fit != 0
            || placement as u32 & 12 == 12 || !gap.is_finite() || !padding.is_finite()
            || !(gap as f32).is_finite() || !(padding as f32).is_finite() || padding < 0.0 {
            return Err("lapis: invalid anchor placement, gap or padding".into());
        }
        self.ui.set_anchor(
            node,
            Anchor {
                handle: anchor as u64,
                placement: placement as i32 as u32,
                gap: gap as f32,
                padding: padding as f32,
                ..Anchor::default()
            },
        ).map_err(str::to_owned)
    }
    /// Aim an anchored overlay at a rectangle measured from the origin of its anchor node, instead of that node's box.
    pub fn set_anchor_rect(&mut self, node: f64, x: f64, y: f64, width: f64, height: f64) -> Result<(), String> {
        let node = checked_handle(node)?;
        if !self.ui.valid(node) { return Err("lapis: invalid anchor handle".into()); }
        let anchor = self.ui.anchor(node);
        let rect = [x, y, width, height].map(|v| v as f32);
        self.ui.set_anchor(node, Anchor { placement: anchor.placement | AnchorFlag::Rect, rect, ..anchor }).map_err(str::to_owned)
    }
    /// Keep an arrow on the edge of the overlay `overlay` around it that faces the overlay's target.
    pub fn set_anchor_arrow(&mut self, node: f64, overlay: f64) -> Result<(), String> {
        let (node, overlay) = (checked_handle(node)?, checked_handle(overlay)?);
        self.ui.set_anchor(node, Anchor { handle: overlay as u64, placement: AnchorFlag::Arrow, ..Anchor::default() })
            .map_err(str::to_owned)
    }
    #[lith::fast]
    pub fn viewport(&mut self, width: f64) {
        self.ui.set_viewport(width);
    }
    #[lith::fast]
    pub fn set_dark(&mut self, on: bool) {
        self.ui.set_dark(on);
        #[cfg(any(target_os = "android", target_os = "ios"))]
        self.system_bars(on);
    }
    /// `window-inactive:` (plan S6.1): the window lost the key / focus state.
    #[lith::fast]
    pub fn set_window_inactive(&mut self, on: bool) {
        self.ui.set_window_inactive(on);
    }
    /// The theme's `focusRing` color (0xRRGGBBAA, light and dark) for the default focus ring.
    #[lith::fast]
    pub fn set_focus_ring(&mut self, light: f64, dark: f64) {
        self.ui.set_focus_ring(super::word(light), super::word(dark));
    }
    #[lith::fast]
    pub fn is_dark(&self) -> bool {
        self.ui.is_dark()
    }
    #[lith::fast]
    pub fn set_ui_reduced_motion(&mut self, on: bool) {
        self.ui.set_reduced_motion(on);
    }
    #[lith::fast]
    pub fn set_font_scale(&mut self, scale: f64) {
        self.ui.set_font_scale(scale);
    }
    #[lith::fast]
    pub fn font_scale(&self) -> f64 {
        self.ui.font_scale()
    }
    #[lith::fast]
    pub fn set_screen_scale(&mut self, scale: f64) {
        self.ui.set_screen_scale(scale);
    }
    #[lith::fast]
    pub fn screen_scale(&self) -> f64 {
        self.ui.screen_scale()
    }
}

// New property APIs reject fractional / non-finite handles before narrowing.
fn checked_handle(value: f64) -> Result<i64, String> {
    if !value.is_finite() || value.fract() != 0.0 || !(0.0..=9_007_199_254_740_991.0).contains(&value) {
        return Err("lapis: invalid node handle".into());
    }
    Ok(value as i64)
}

/// Creation sites for the DOM domain's source table (inspect shard only).
#[cfg(feature = "inspect")]
impl LapisCompositor {
    fn inspect_created_text(&mut self, units: Vec<u16>) -> f64 {
        let h = self.ui.create_text(units);
        let host = self.inspect_host();
        self.inspect.created(&host, h);
        h as f64
    }
    fn inspect_created_element(&mut self, k: i32) -> f64 {
        let h = self.ui.create_element(k);
        let host = self.inspect_host();
        self.inspect.created(&host, h);
        h as f64
    }
    /// A class style set inside its literal's site closure names the rule's `.tsx` source.
    fn inspect_styled(&mut self, h: i64) {
        let host = self.inspect_host();
        self.inspect.styled(&host, h);
    }
}

#[cfg(test)]
#[test]
fn resize_reports_only_changes_in_registration_order() {
    let mut c = LapisCompositor::new();
    let a = c.ui.create_element(1);
    let b = c.ui.create_element(1);
    for h in [a, b, a] { c.observe_resize(1, h as f64, false); }
    c.observe_resize(2, a as f64, true);
    let ai = c.ui.index(a);
    c.ui.write_box(ai, [0., 0., 40., 20.]);
    let first = c.resize_entries(1);
    assert_eq!([first[0], first[7]], [b as f64, a as f64]);
    assert_eq!(c.resize_entries(2)[5..], [40., 20.]);
    assert!(c.resize_entries(1).is_empty());
    c.ui.set_style_value(a, 20, 1, 5.);
    assert_eq!(c.resize_entries(1), [a as f64, 5., 0., 35., 20., 40., 20.]);
    assert!(c.resize_entries(2).is_empty());
    // Percent padding is reported as layout resolved it.
    c.ui.set_style_value(a, 20, crate::ui::tree::LEN_PCT, 10.);
    c.ui.keep_pads(ai, &[0., 0., 0., 4.]);
    assert_eq!(c.resize_entries(1), [a as f64, 4., 0., 36., 20., 40., 20.]);
    assert!(c.unobserve_resize(1, b as f64));
    c.ui.remove(a);
    c.ui.create_element(1);
    assert_eq!(c.resize_entries(1), [0.]);
    assert!(!c.unobserve_resize(2, 0.));
    assert!(c.resize.is_empty());
}
