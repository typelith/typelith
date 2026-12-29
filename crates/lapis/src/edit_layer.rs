//! Text editing layers on the compositor: selection, caret and composition underline of inputs (and static text blocks).
//!
//! The UI worker computes rects from the geometry snapshot (group local coordinates, points) and sends them as wire `EditLayer` (opcode 60); they hang on the group here and follow its scrolling, animation and clip:
//! selection is drawn below the group's children (below the text), caret and underline above. The caret blinks on the compositor's clock: each record resets the timer to solid on, then only the caret layer toggles by
//! `blinkOn / blinkOff`, without the UI worker or scene regeneration. When the window loses keyboard focus (window_key),
//! a caret with the Blink bit is not drawn.
//!
//! A layer with the Session bit (a field with a session view on iOS) publishes, while drawing, the group-to-window transform, visible clip and caret into the text slot ([`EditLayers::publish`]).
//! The compositor moves the session view inside the `CATransaction` that presents the same frame, so the system-drawn caret and handles do not drift against Metal-drawn text.
#![forbid(unsafe_code)]

use crate::scene::FrameBuilder;
use crate::wire::{EditLayerFlag, EditLayerRec, EditRect};
use std::collections::HashMap;
use std::sync::atomic::Ordering;

impl EditLayerRec {
    /// The system's view of session `sid` goes where this group is: each frame publishes the group's transform for it.
    pub(crate) fn session(&mut self, sid: u64, revision: u64, geometry: Option<&lapis_edit::geometry::TextGeometry>) {
        self.flags |= EditLayerFlag::Session;
        self.sessionID = sid;
        self.revision = revision;
        if let Some(g) = geometry {
            let extent = lapis_edit::ios::text_extent(g);
            self.extent = [extent.x, extent.y, extent.w, extent.h];
            self.layoutSeq = g.layout_seq;
        }
    }
}

#[derive(Clone, Debug, Default)]
struct Layer {
    /// Group id of the record (wire id; the text slot finds the session by it).
    group: u32,
    sid: u64,
    revision: u64,
    layout_seq: u64,
    extent: [f32; 4],
    flags: u32,
    sel_color: u32,
    inactive: u32,
    caret_color: u32,
    caret: [f32; 4],
    blink_on: f64,
    blink_off: f64,
    /// Start of the timer (compositor time, ms).
    epoch: f64,
    sel: Vec<[f32; 4]>,
    marks: Vec<[f32; 4]>,
}

/// The selection within one block of a document, in coordinates of the group of the block. The group of the document is under the
/// backgrounds of its blocks, and a selection painted there would not be seen on them.
struct Block {
    surface: u32,
    color: u32,
    sel: Vec<[f32; 4]>,
}

/// Group (node index) → layer. Usually empty (no focused input, no static selection), so the tree walk skips it with one check.
#[derive(Default)]
pub struct EditLayers {
    map: HashMap<u32, Layer>,
    /// Blocks of a document (node index): their part of its selection.
    blocks: HashMap<u32, Block>,
    /// A layer with the Session bit was drawn this frame.
    session_seen: bool,
    /// Latest session layer, including fully clipped fields.
    active: Option<u32>,
    /// The caret we paint. A system session can have geometry without a painted caret, and vice versa.
    caret: Option<u32>,
    sampled: Option<bool>,
    submitted: bool,
}

fn rect(r: &EditRect) -> [f32; 4] {
    [r.x, r.y, r.w, r.h]
}
fn valid(a: &[f32; 4]) -> bool {
    a.iter().all(|v| v.is_finite()) && a[2] >= 0.0 && a[3] >= 0.0
}

impl Layer {
    /// Visible now, and time left in this phase in milliseconds.
    fn caret_state(&self, now: f64) -> (bool, Option<f64>) {
        if self.flags & EditLayerFlag::Caret == 0 { return (false, None); }
        if self.flags & EditLayerFlag::Blink == 0 { return (true, None); }
        if !lapis_host::session::current().window_key.load(Ordering::Relaxed) { return (false, None); }
        if self.blink_on <= 0. || self.blink_off <= 0. { return (true, None); }
        let elapsed = now - self.epoch;
        let period = self.blink_on + self.blink_off;
        let phase = elapsed.max(0.) % period;
        let on = phase < self.blink_on;
        let end = if on { self.blink_on } else { period };
        (on, Some(end - phase - elapsed.min(0.)))
    }

    fn slot(&self) -> lapis_host::text_edit::LithEditSlot {
        lapis_host::text_edit::LithEditSlot {
            group: self.group,
            sid: self.sid,
            revision: self.revision,
            layout_seq: self.layout_seq,
            extent: self.extent.map(f64::from),
            ..Default::default()
        }
    }
}

impl EditLayers {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.map.is_empty() && self.blocks.is_empty()
    }
    /// A document: its layer, and the selection of each of its blocks.
    pub(crate) fn set_surface(&mut self, n: u32, r: &EditLayerRec, rects: &[EditRect], blocks: &[(u32, &[EditRect])], now: f64) {
        self.set(n, r, rects, now);
        self.blocks.retain(|_, b| b.surface != n);
        let color = if r.flags & EditLayerFlag::Focused != 0 { r.selColor } else { r.inactiveColor };
        for (block, rects) in blocks {
            // Text on both sides of a part with a background of its own is of one group.
            let own = self.blocks.entry(*block).or_insert_with(|| Block { surface: n, color, sel: vec![] });
            own.sel.extend(rects.iter().map(rect).filter(valid));
        }
    }
    /// An EditLayer arrived (`now` is compositor time, ms); removed when it has neither rects nor caret.
    pub fn set(&mut self, n: u32, r: &EditLayerRec, rects: &[EditRect], now: f64) {
        if r.flags & EditLayerFlag::Caret != 0 {
            self.caret = Some(n);
        } else if self.caret == Some(n) {
            self.caret = None;
        }
        if r.flags & EditLayerFlag::Session != 0 {
            self.active = Some(n);
        } else if self.active == Some(n) {
            self.active = None;
        }
        let ns = (r.nsel as usize).min(rects.len());
        let nm = (r.nmark as usize).min(rects.len() - ns);
        // A layer with the Session bit stays even without rects (on iOS the system draws caret and selection; the layer only publishes the text slot each frame).
        if ns == 0 && nm == 0 && r.flags & (EditLayerFlag::Caret | EditLayerFlag::Session) == 0 {
            self.map.remove(&n);
            return;
        }
        let l = Layer {
            group: r.id,
            sid: r.sessionID,
            revision: r.revision,
            layout_seq: r.layoutSeq,
            extent: r.extent,
            flags: r.flags,
            sel_color: r.selColor,
            inactive: r.inactiveColor,
            caret_color: r.caretColor,
            caret: [r.caretX, r.caretY, r.caretW, r.caretH],
            blink_on: if r.blinkOn.is_finite() { r.blinkOn.max(0.0) as f64 } else { 0.0 },
            blink_off: if r.blinkOff.is_finite() { r.blinkOff.max(0.0) as f64 } else { 0.0 },
            epoch: now,
            sel: rects[..ns].iter().map(rect).filter(valid).collect(),
            marks: rects[ns..ns + nm].iter().map(rect).filter(valid).collect(),
        };
        self.map.insert(n, l);
    }
    /// Keyboard avoidance follows the session's geometry even while UIKit paints the caret.
    pub(crate) fn focused_caret(&self) -> Option<(u32, [f32; 4])> {
        let n = self.active?;
        Some((n, self.map.get(&n)?.caret))
    }

    pub fn begin_frame(&mut self) {
        self.session_seen = false;
    }
    /// End of frame: mark the slot invisible (hiding the session view) when the session field was not drawn this frame (scrolled out, clipped, not in the tree).
    pub fn end_frame(&mut self) {
        if self.session_seen { return; }
        // A clipped session may have changed revision while off screen. Do
        // not reuse an old sid (or a previously visible field's transform).
        let hidden = self.active.and_then(|n| self.map.get(&n))
            .map(Layer::slot).unwrap_or_default();
        if hidden.sid != 0 || lapis_host::text_edit::slot().group != 0 {
            lapis_host::text_edit::publish_slot(hidden);
        }
    }
    /// When drawing group n (called where [`Self::over`] is): a layer with the Session bit publishes the transform from group local coordinates (points) to window coordinates (points), the visible clip
    /// (`clip` in device pixels converted to points) and the caret into the text slot; unchanged content keeps the slot's seq (the present thread stays asynchronous).
    #[allow(clippy::too_many_arguments)]
    pub fn publish(&mut self, n: u32, ox: f64, oy: f64, kx: f64, ky: f64, clip: [i32; 4], scale: f64) {
        let Some(l) = self.map.get(&n) else {
            return;
        };
        if self.active != Some(n) {
            return;
        }
        self.session_seen = true;
        let s = if scale > 0.0 { scale } else { 1.0 };
        let (a, d) = (kx / s, ky / s);
        let c = l.caret;
        let [x0, y0, x1, y1] = clip.map(f64::from);
        let visible = x1 > x0 && y1 > y0;
        lapis_host::text_edit::publish_slot(lapis_host::text_edit::LithEditSlot {
            visible: u32::from(visible),
            a,
            d,
            tx: ox / s,
            ty: oy / s,
            clip: [x0 / s, y0 / s, (x1 - x0).max(0.0) / s, (y1 - y0).max(0.0) / s],
            caret: [ox / s + a * c[0] as f64, oy / s + d * c[1] as f64, a * c[2] as f64, d * c[3] as f64],
            ..l.slot()
        });
    }
    /// The group was removed.
    pub fn remove(&mut self, n: u32) {
        if self.caret == Some(n) { self.caret = None; }
        if self.active == Some(n) { self.active = None; }
        if !self.map.is_empty() {
            self.map.remove(&n);
        }
        self.blocks.remove(&n);
    }
    /// Use the same sample for comparison, paint and submission even if focus changes during the frame.
    pub(crate) fn caret_changed(&mut self, now: f64) -> bool {
        let on = self.caret.is_some_and(|n| self.map[&n].caret_state(now).0);
        self.sampled = Some(on);
        on != self.submitted
    }
    pub(crate) fn caret_submitted(&mut self) {
        self.submitted = self.sampled.take().unwrap_or(false);
    }
    pub(crate) fn next_blink(&self, now: f64) -> Option<f64> {
        let layer = &self.map[&self.caret?];
        let (on, delay) = layer.caret_state(now);
        let delay = delay?;
        // Adding the remaining fraction to a large timestamp can round back into the same phase.
        let at = now + delay;
        Some(if layer.caret_state(at).0 == on {
            (at.next_up() - now).max(delay.next_up())
        } else { delay })
    }
    /// Before the group's children: selection (group origin at device pixels (ox, oy), (kx, ky) device pixels per point).
    #[allow(clippy::too_many_arguments)]
    pub fn under(&self, n: u32, ox: f32, oy: f32, kx: f32, ky: f32, o: f32, out: &mut FrameBuilder) {
        let own = self.map.get(&n).map(|l| (if l.flags & EditLayerFlag::Focused != 0 { l.sel_color } else { l.inactive }, &l.sel));
        let block = self.blocks.get(&n).map(|b| (b.color, &b.sel));
        for (color, r) in own.into_iter().chain(block).filter(|(color, _)| color & 255 != 0).flat_map(|(color, sel)| sel.iter().map(move |r| (color, r))) {
            let (x0, y0) = (ox + kx * r[0], oy + ky * r[1]);
            let (x1, y1) = (x0 + kx * r[2], y0 + ky * r[3]);
            out.rect([x0.round(), y0.round(), x1.round(), y1.round()], [0.0; 4], color, o, 0.0);
        }
    }
    /// After the group's children: composition underline and caret (aligned to device pixels; the caret is at least 1 device pixel wide).
    #[allow(clippy::too_many_arguments)]
    pub fn over(&self, n: u32, ox: f32, oy: f32, kx: f32, ky: f32, o: f32, now: f64, out: &mut FrameBuilder) {
        let Some(l) = self.map.get(&n) else {
            return;
        };
        let color = l.caret_color;
        if color & 255 == 0 {
            return;
        }
        for r in &l.marks {
            let (x0, y0) = (ox + kx * r[0], oy + ky * r[1]);
            let x1 = x0 + kx * r[2];
            let h = (ky * r[3]).round().max(1.0);
            let y0 = y0.round();
            out.rect([x0.round(), y0, x1.round(), y0 + h], [0.0; 4], color, o, 0.0);
        }
        if self.sampled.filter(|_| self.caret == Some(n)).unwrap_or_else(|| l.caret_state(now).0) {
            let c = l.caret;
            let x0 = (ox + kx * c[0]).round();
            let w = (kx * c[2]).round().max(1.0);
            let y0 = (oy + ky * c[1]).round();
            let y1 = (oy + ky * (c[1] + c[3])).round();
            out.rect([x0, y0, x0 + w, y1], [0.0; 4], color, o, 0.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(flags: u32, nsel: u32, nmark: u32) -> EditLayerRec {
        EditLayerRec {
            flags,
            nsel,
            nmark,
            selColor: 0x3478f659,
            inactiveColor: 0x8080804d,
            caretColor: 0x000000ff,
            caretX: 10.0,
            caretY: 2.0,
            caretW: 1.0,
            caretH: 16.0,
            blinkOn: 500.0,
            blinkOff: 500.0,
            ..Default::default()
        }
    }
    fn rects(out: &mut FrameBuilder) -> Vec<(f32, f32, f32, f32, lapis_gpu::Rgba)> {
        out.finish(0).passes[0].quads.iter().map(|q| {
            let b = q.bounds;
            (b.x, b.y, b.x + b.w, b.y + b.h, q.background)
        })
            .collect()
    }

    #[test]
    fn selection_under_caret_and_underline_over_in_device_pixels() {
        let mut l = EditLayers::default();
        let rs = [EditRect { x: 0.0, y: 0.0, w: 20.0, h: 18.0 }, EditRect { x: 20.0, y: 16.0, w: 10.0, h: 2.0 }];
        l.set(7, &rec(EditLayerFlag::Focused | EditLayerFlag::Caret, 1, 1), &rs, 0.0);
        let mut out = FrameBuilder::default();
        out.begin(256, 256);
        l.under(7, 100.0, 50.0, 2.0, 2.0, 1.0, &mut out);
        assert_eq!(rects(&mut out), vec![(100.0, 50.0, 140.0, 86.0, lapis_gpu::Rgba::from_u32(0x3478f659))]);
        out = FrameBuilder::default();
        out.begin(256, 256);
        l.over(7, 100.0, 50.0, 2.0, 2.0, 1.0, 123.0, &mut out);
        assert_eq!(rects(&mut out), vec![(140.0, 82.0, 160.0, 86.0, lapis_gpu::Rgba::from_u32(0xff)), (120.0, 54.0, 122.0, 86.0, lapis_gpu::Rgba::from_u32(0xff))]);
        // Blurred: the selection uses the inactive color and there is no caret.
        l.set(7, &rec(0, 1, 0), &rs, 0.0);
        out = FrameBuilder::default();
        out.begin(256, 256);
        l.under(7, 0.0, 0.0, 1.0, 1.0, 1.0, &mut out);
        l.over(7, 0.0, 0.0, 1.0, 1.0, 1.0, 0.0, &mut out);
        assert_eq!(rects(&mut out), vec![(0.0, 0.0, 20.0, 18.0, lapis_gpu::Rgba::from_u32(0x8080804d))]);
        // An empty record removes it; other groups are unaffected.
        l.set(7, &rec(0, 0, 0), &[], 0.0);
        assert!(l.is_empty());
    }

    #[test]
    fn the_selection_of_a_document_is_painted_in_its_blocks() {
        let mut l = EditLayers::default();
        let r = |x| EditRect { x, y: 0.0, w: 10.0, h: 18.0 };
        let paint = |l: &EditLayers, n, ox| {
            let mut out = FrameBuilder::default();
            out.begin(256, 256);
            l.under(n, ox, 0.0, 1.0, 1.0, 1.0, &mut out);
            out.finish(0).passes.first().map_or(vec![], |p| p.quads.iter().map(|q| q.bounds.x).collect())
        };
        l.set_surface(7, &rec(EditLayerFlag::Focused, 1, 0), &[r(3.0)], &[(8, &[r(0.0)]), (9, &[r(1.0), r(20.0)])], 0.0);
        assert_eq!((paint(&l, 7, 0.0), paint(&l, 8, 50.0), paint(&l, 9, 100.0)), (vec![3.0], vec![50.0], vec![101.0, 120.0]));
        l.set_surface(7, &rec(EditLayerFlag::Focused, 0, 0), &[], &[(8, &[r(0.0)]), (9, &[r(1.0)]), (8, &[r(30.0)])], 0.0);
        assert_eq!((paint(&l, 8, 0.0), paint(&l, 9, 0.0)), (vec![0.0, 30.0], vec![1.0]), "text around a part with a background");
        // What is selected now is in one of them only, and nothing of the document itself is.
        l.set_surface(7, &rec(EditLayerFlag::Focused, 0, 0), &[], &[(9, &[r(1.0)])], 0.0);
        assert!(!l.is_empty());
        assert_eq!((paint(&l, 7, 0.0), paint(&l, 8, 50.0), paint(&l, 9, 100.0)), (vec![], vec![], vec![101.0]));
        l.remove(9);
        assert!(l.is_empty());
    }

    #[test]
    fn session_layers_publish_the_text_slot_and_hide_it_when_not_drawn() {
        let mut l = EditLayers::default();
        let r = EditLayerRec { id: 0x0100_0007, sessionID: u64::MAX, revision: 42, layoutSeq: 91, extent: [0., 1., 2., 3.], flags: EditLayerFlag::Focused | EditLayerFlag::Session, ..rec(0, 0, 0) };
        l.set(7, &r, &[], 0.0);
        assert!(!l.is_empty(), "a session layer without rects stays");
        l.begin_frame();
        l.publish(7, 200.0, 100.0, 2.0, 2.0, [200, 100, 400, 140], 2.0);
        l.end_frame();
        let s = lapis_host::text_edit::slot();
        assert_eq!((s.sid, s.revision, s.layout_seq, s.extent), (u64::MAX, 42, 91, [0., 1., 2., 3.]));
        assert_eq!((s.group, s.visible, s.a, s.tx, s.ty, s.clip), (0x0100_0007, 1, 1.0, 100.0, 50.0, [100.0, 50.0, 100.0, 20.0]));
        // Not drawn this frame (scrolled out): the slot becomes invisible.
        l.begin_frame();
        l.end_frame();
        assert_eq!(lapis_host::text_edit::slot().visible, 0);
        l.set(9, &EditLayerRec { sessionID: 22, revision: 12, ..r }, &[], 0.);
        l.end_frame();
        let hidden = lapis_host::text_edit::slot();
        assert_eq!((hidden.sid, hidden.revision, hidden.visible), (22, 12, 0));
        l.remove(9);
        l.end_frame();
        assert_eq!(lapis_host::text_edit::slot().sid, 0);
        // A layer without the Session bit publishes nothing.
        let seq = lapis_host::text_edit::slot().seq;
        l.set(8, &rec(EditLayerFlag::Focused | EditLayerFlag::Caret, 0, 0), &[], 0.0);
        l.begin_frame();
        l.publish(8, 0.0, 0.0, 1.0, 1.0, [0, 0, 10, 10], 1.0);
        l.end_frame();
        assert_eq!(lapis_host::text_edit::slot().seq, seq);
    }

    #[test]
    fn next_blink_reaches_the_other_phase_even_at_a_boundary() {
        let mut layers = EditLayers::default();
        let mut r = rec(EditLayerFlag::Focused | EditLayerFlag::Caret | EditLayerFlag::Blink, 0, 0);
        assert_eq!(layers.next_blink(0.), None);
        r.blinkOn = 530.;
        r.blinkOff = 530.;
        layers.set(3, &r, &[], 1000.);
        for (now, delay) in [(900., 630.), (1000., 530.), (1529.75, 0.25), (1530., 530.),
            (1530.25, 529.75), (2059.75, 0.25), (2060., 530.), (2060.25, 529.75)] {
            assert_eq!(layers.next_blink(now), Some(delay));
        }
        for epoch in [0., 1000. / 60., 1234.56] {
            layers.set(3, &r, &[], epoch);
            for edge in [epoch + 530., epoch + 1060.] {
                for now in [edge.next_down(), edge, edge.next_up()] {
                    let delay = layers.next_blink(now).unwrap();
                    assert!(delay > 0.);
                    let layer = &layers.map[&3];
                    assert_ne!(layer.caret_state(now).0, layer.caret_state(now + delay).0);
                }
            }
        }
        for (on, off) in [(500., 0.), (0., 500.)] {
            layers.set(3, &EditLayerRec { blinkOn: on, blinkOff: off, ..r }, &[], 0.);
            assert_eq!(layers.next_blink(500.), None);
        }
        for flags in [EditLayerFlag::Caret, EditLayerFlag::Session | EditLayerFlag::Blink, 0] {
            layers.set(3, &EditLayerRec { flags, ..r }, &[], 0.);
            assert_eq!(layers.next_blink(500.), None);
        }
    }

    #[test]
    fn blink_only_toggles_the_caret_and_resets_on_each_record() {
        let mut l = EditLayers::default();
        l.set(3, &rec(EditLayerFlag::Focused | EditLayerFlag::Caret | EditLayerFlag::Blink, 0, 0), &[], 1000.0);
        let on = |l: &EditLayers, t: f64| {
            let mut out = FrameBuilder::default();
            out.begin(256, 256);
            l.over(3, 0.0, 0.0, 1.0, 1.0, 1.0, t, &mut out);
            out.finish(0).primitive_count() != 0
        };
        assert!(on(&l, 1000.0) && on(&l, 1499.0));
        assert!(!on(&l, 1500.0) && !on(&l, 1999.0));
        assert!(on(&l, 2000.0));
        // A selection change (new record) resets to solid on.
        l.set(3, &rec(EditLayerFlag::Focused | EditLayerFlag::Caret | EditLayerFlag::Blink, 0, 0), &[], 1700.0);
        assert!(on(&l, 1750.0));
        // No Blink bit: always on (headless, stepping).
        l.set(3, &rec(EditLayerFlag::Caret, 0, 0), &[], 0.0);
        assert!(on(&l, 1600.0));
        l.remove(3);
        assert!(l.is_empty());
    }
}
