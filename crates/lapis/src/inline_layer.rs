//! Inline span painting on the compositor: per-line backgrounds of nested `Text` (rounded at the two ends),
//! decoration lines of the declaring element (solid, double, dotted, dashed; wavy is drawn solid) and focus rings.
//!
//! The UI worker computes shapes from the paragraph's fragment table (group local coordinates, points) and sends them as wire `InlinePaint` (opcode 61); they hang on the group here and are drawn after the group's paint block
//! and before its children, so a span's background is below its own text and above the text of earlier siblings (tree order, as CSS orders inline backgrounds).
#![forbid(unsafe_code)]

use crate::scene::FrameBuilder;
use crate::wire::{InlineLineStyle, InlineShape, InlineShapeKind};
use std::collections::HashMap;

/// Group (node index) → shapes. Empty without rich text, so the tree walk skips it with one check.
#[derive(Default)]
pub struct InlineLayers {
    map: HashMap<u32, Vec<InlineShape>>,
}

impl InlineLayers {
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.map.is_empty()
    }
    /// An InlinePaint arrived; removed when there are no shapes. A shape with invalid numbers (non-finite, negative size) is dropped.
    pub fn set(&mut self, n: u32, shapes: &[InlineShape]) {
        let ok = |s: &InlineShape| [s.x, s.y, s.w, s.h, s.a, s.b, s.c, s.d].iter().all(|v| v.is_finite()) && s.w >= 0.0 && s.h >= 0.0;
        let v: Vec<InlineShape> = shapes.iter().filter(|s| ok(s)).copied().collect();
        if v.is_empty() {
            self.map.remove(&n);
        } else {
            self.map.insert(n, v);
        }
    }
    pub fn remove(&mut self, n: u32) {
        if !self.map.is_empty() {
            self.map.remove(&n);
        }
    }
    /// After the group's paint block and before its children (group origin at device pixels (ox, oy), (kx, ky) device pixels per point). The top of a decoration line aligns to a whole pixel,
    /// thickness at least one device pixel (as decorations in glyph records).
    #[allow(clippy::too_many_arguments)]
    pub fn draw(&self, n: u32, ox: f32, oy: f32, kx: f32, ky: f32, o: f32, out: &mut FrameBuilder) {
        let Some(shapes) = self.map.get(&n) else {
            return;
        };
        let k = kx.abs().min(ky.abs());
        for s in shapes {
            if s.color & 255 == 0 {
                continue;
            }
            let x0 = ox + kx * s.x;
            let y0 = oy + ky * s.y;
            let x1 = x0 + kx * s.w;
            match s.kind {
                InlineShapeKind::Rect => {
                    let y1 = y0 + ky * s.h;
                    let r = [s.a, s.b, s.c, s.d].map(|v| v.max(0.0) * k);
                    out.rect([x0, y0, x1, y1], r, s.color, o, 0.0);
                }
                InlineShapeKind::Cells => {
                    let edge = |v: f32| (v + 0.5).floor();
                    out.rect([edge(x0), edge(y0), edge(x1), edge(y0 + ky * s.h)], [0.0; 4], s.color, o, 0.0);
                }
                InlineShapeKind::Line => {
                    let thick = (ky * s.h).round().max(1.0);
                    let top = y0.round();
                    let [cx0, cy0, cx1, cy1] = out.clip_rect();
                    let mut rect = |a: f32, b: f32, t: f32| out.rect([a, t, b, t + thick], [0.0; 4], s.color, o, 0.0);
                    match s.a as u32 {
                        InlineLineStyle::Double => {
                            rect(x0, x1, top);
                            rect(x0, x1, top + 2.0 * thick);
                        }
                        InlineLineStyle::Dotted | InlineLineStyle::Dashed => {
                            if top + thick <= cy0 as f32 || top >= cy1 as f32 {
                                continue;
                            }
                            let (lx0, lx1) = (x0.min(x1), x0.max(x1));
                            let vis_x0 = f64::from(lx0).max(f64::from(cx0));
                            let vis_x1 = f64::from(lx1).min(f64::from(cx1));
                            if vis_x0 >= vis_x1 {
                                continue;
                            }
                            let dash = f64::from(if s.a as u32 == InlineLineStyle::Dotted { thick } else { 3.0 * thick });
                            let step = dash + f64::from(thick);
                            if !(step > 0.0 && step.is_finite()) {
                                continue;
                            }
                            let base = f64::from(lx0);
                            let start_idx = ((vis_x0 - base) / step).floor().max(0.0);
                            let end_idx = ((vis_x1 - base) / step).ceil().max(start_idx);
                            let count = ((end_idx - start_idx) as u64).min(4096);
                            for k in 0..count {
                                let idx = start_idx + k as f64;
                                let seg_x0 = (base + idx * step).max(vis_x0) as f32;
                                let seg_x1 = (base + idx * step + dash).min(vis_x1) as f32;
                                if seg_x1 > seg_x0 {
                                    rect(seg_x0, seg_x1, top);
                                }
                            }
                        }
                        // Solid; Wavy until the Path primitive
                        _ => rect(x0, x1, top),
                    }
                }
                InlineShapeKind::Ring => {
                    let y1 = y0 + ky * s.h;
                    let (w, off) = ((s.a * k).max(0.0), (s.b * k).max(0.0));
                    let g = w + off;
                    out.rect([x0 - g, y0 - g, x1 + g, y1 + g], [0.0; 4], s.color, o, w);
                }
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shape(kind: u32, x: f32, y: f32, w: f32, h: f32, a: f32) -> InlineShape {
        InlineShape { kind, color: 0xff0000ff, x, y, w, h, a, ..Default::default() }
    }
    fn rects(out: &mut FrameBuilder) -> Vec<(f32, f32, f32, f32)> {
        out.finish(0).passes[0].quads.iter().map(|q| {
            let b = q.bounds;
            (b.x, b.y, b.x + b.w, b.y + b.h)
        })
            .collect()
    }

    #[test]
    fn backgrounds_and_decoration_styles_in_device_pixels() {
        let mut l = InlineLayers::default();
        l.set(
            4,
            &[
                shape(InlineShapeKind::Rect, 1.0, 2.0, 10.0, 5.0, 2.0),
                shape(InlineShapeKind::Line, 0.0, 10.2, 8.0, 1.0, InlineLineStyle::Solid as f32),
                shape(InlineShapeKind::Line, 0.0, 20.0, 8.0, 1.0, InlineLineStyle::Double as f32),
                shape(InlineShapeKind::Line, 0.0, 30.0, 7.0, 1.0, InlineLineStyle::Dashed as f32),
                shape(InlineShapeKind::Line, 0.0, 40.0, 5.0, 1.0, InlineLineStyle::Dotted as f32),
                shape(InlineShapeKind::Line, 0.0, 50.0, 8.0, 1.0, InlineLineStyle::Wavy as f32),
            ],
        );
        let mut out = FrameBuilder::default();
        out.begin(256, 256);
        l.draw(4, 100.0, 0.0, 2.0, 2.0, 1.0, &mut out);
        let r = rects(&mut out);
        assert_eq!(r[0], (102.0, 4.0, 122.0, 14.0));
        // solid: top rounded to the device pixel, 2 device px thick (1 pt at 2x)
        assert_eq!(r[1], (100.0, 20.0, 116.0, 22.0));
        // double: two lines, a thickness apart
        assert_eq!(r[2], (100.0, 40.0, 116.0, 42.0));
        assert_eq!(r[3], (100.0, 44.0, 116.0, 46.0));
        // dashed: 3 × thickness on, 1 × off; dotted: thickness-square dots, a thickness apart
        assert_eq!(&r[4..6], &[(100.0, 60.0, 106.0, 62.0), (108.0, 60.0, 114.0, 62.0)]);
        assert_eq!(&r[6..9], &[(100.0, 80.0, 102.0, 82.0), (104.0, 80.0, 106.0, 82.0), (108.0, 80.0, 110.0, 82.0)]);
        // wavy: solid until the Path primitive
        assert_eq!(*r.last().unwrap(), (100.0, 100.0, 116.0, 102.0));
        // the empty record removes the layer
        l.set(4, &[]);
        assert!(l.is_empty());
    }

    #[test]
    fn dotted_and_dashed_lines_clip_and_terminate_at_large_coordinates() {
        let mut l = InlineLayers::default();
        let big = 67_108_864.0_f32; // 2^26: f32 ULP is 8.0 > step (2.0)
        l.set(
            1,
            &[
                shape(InlineShapeKind::Line, big, 10.0, 1024.0, 1.0, InlineLineStyle::Dotted as f32),
                shape(InlineShapeKind::Line, -5000.0, 20.0, 10_000.0, 1.0, InlineLineStyle::Dashed as f32),
            ],
        );
        let mut out = FrameBuilder::default();
        out.begin(100, 100);
        l.draw(1, 0.0, 0.0, 1.0, 1.0, 1.0, &mut out);
        let r = rects(&mut out);
        assert!(!r.is_empty() && r.len() <= 30, "clipped to [0, 100]: got {} segments", r.len());
        assert!(r.iter().all(|&(x0, _, x1, _)| x0 >= 0.0 && x1 <= 100.0 && x1 > x0));

        // Even when the clip itself sits at 2^26, f64 index stepping terminates cleanly.
        let mut out2 = FrameBuilder::default();
        out2.begin(100, 100);
        out2.set_clip([67_108_864, 0, 67_108_964, 100]);
        l.draw(1, 0.0, 0.0, 1.0, 1.0, 1.0, &mut out2);
        let r2 = rects(&mut out2);
        assert!(r2.len() <= 4096);
    }
}
