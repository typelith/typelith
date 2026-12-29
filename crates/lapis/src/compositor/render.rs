//! Compositor thread: walk the group tree into the draw list (boxes, paths, images, glyphs, icons) and publish presented state.
use super::*;
use crate::scene::{bounds, corners};
use lapis_gpu::{Bounds, MonoSprite, PathSprite, PolySprite, Rgba, Shadow, TextureId};
use lapis_gpu::image::{level_size, pick_level, MAX_LEVELS};
use lapis_gpu::num::pixel::{fmax, fmin, nearest, sat};

/// The size, in device pixels, a glyph is rasterized at, and how much its bitmap is then enlarged: one far past what the
/// atlas can hold is made smaller and drawn larger, so that it is seen.
fn atlas_size(size: f32) -> (f32, f32) {
    if size > 896. { (640., size / 640.) } else { (size, 1.) }
}

/// Where the bitmap at `[left, top]` of the pen, `[w, h]` large, is drawn when enlarged `zoom` times.
fn entry_bounds([left, top]: [i16; 2], [w, h]: [u16; 2], px: i32, py: i32, zoom: f32) -> Bounds {
    Bounds::new(px as f32 + f32::from(left) * zoom, py as f32 + f32::from(top) * zoom, f32::from(w) * zoom, f32::from(h) * zoom)
}

fn union(a: [f32; 4], b: [f32; 4]) -> [f32; 4] {
    [fmin(a[0], b[0]), fmin(a[1], b[1]), fmax(a[2], b[2]), fmax(a[3], b[3])]
}

/// The box around `b` turned about `[cx, cy]`.
fn turned(b: [f32; 4], [cx, cy]: [f32; 2], cos: f32, sin: f32) -> [f32; 4] {
    [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]].into_iter().fold([f32::MAX, f32::MAX, f32::MIN, f32::MIN], |out, [x, y]| {
        let (dx, dy) = (x - cx, y - cy);
        let p = [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos];
        union(out, [p[0], p[1], p[0], p[1]])
    })
}

impl Comp {
    // Painting and anchor resolution share one projection. Subtract scroll in
    // logical coordinates before scaling or rounding to device pixels.
    fn project(&self, n: u32, [ox, oy, kx, ky]: [f32; 4], depth: u32) -> [f32; 6] {
        let node = &self.nodes[n as usize];
        let scale = self.scale as f32;
        let [dx, dy] = if node.parent != 0 && node.flags & FIXED == 0 {
            let p = &self.nodes[node.parent as usize];
            [p.value(Prop::ScrollX), p.value(Prop::ScrollY)]
        } else { [0.; 2] };
        let px = |x: f32| ox + kx * (f64::from(x) - dx) as f32;
        let py = |y: f32| oy + ky * (f64::from(y) - dy) as f32;
        let mut pos = [px(node.x), py(node.y)];
        let w = if node.active(Prop::ClipW) { node.value(Prop::ClipW).max(0.0) as f32 } else { node.w };
        let h = if node.active(Prop::ClipH) { node.value(Prop::ClipH).max(0.0) as f32 } else { node.h };
        if depth < 64 {
            if let Some(a) = &node.anchor {
                if a.mode & AnchorFlag::Arrow != 0 {
                    pos = self.arrow_origin(n, a.anchor, [w * kx, h * ky], depth).unwrap_or(pos);
                } else if let Some((_, placed)) = self.placed(n, [w * kx, h * ky], depth) {
                    pos = placed.origin;
                } else if let Some(sticky) = &a.sticky {
                    let scroller = self.lookup(sticky.scroll);
                    if scroller != 0 && scroller != n {
                        let sc = self.screen_box(scroller, depth + 1);
                        let [bt, br, bb, bl] = self.nodes[scroller as usize].borders();
                        pos = anchor::sticky(pos, [w * kx, h * ky],
                            [sc[0] + bl * sc[4], sc[1] + bt * sc[5], sc[2] - (bl + br) * sc[4], sc[3] - (bt + bb) * sc[5]],
                            [px(sticky.minX), py(sticky.minY),
                                (sticky.maxX - sticky.minX) * kx, (sticky.maxY - sticky.minY) * ky],
                            [sticky.top * sc[5], sticky.right * sc[4], sticky.bottom * sc[5], sticky.left * sc[4]]);
                    }
                }
            }
        }
        if node.endless() { self.endless.set(true); }
        let sx = node.mul_loop(Prop::ScaleX, self.now);
        let sy = node.mul_loop(Prop::ScaleY, self.now);
        pos[0] += kx * (node.add_loop(Prop::X, self.now) + w * (1.0 - sx) / 2.0);
        pos[1] += ky * (node.add_loop(Prop::Y, self.now) + h * (1.0 - sy) / 2.0);
        if node.flags & DOCK != 0 { pos[1] -= self.environment.dock as f32 * scale; }
        [pos[0], pos[1], w, h, kx * sx, ky * sy]
    }

    /// The target box and the placement of overlay `n`, whose box is `size`, in device pixels.
    fn placed(&self, n: u32, size: [f32; 2], depth: u32) -> Option<([f32; 4], anchor::Placed)> {
        let a = self.nodes[n as usize].anchor.as_ref()?;
        let node = self.lookup(a.anchor);
        if node == 0 || node == n { return None; }
        let [x, y, w, h, kx, ky] = self.screen_box(node, depth + 1);
        let target = if a.mode & AnchorFlag::Rect == 0 { [x, y, w, h] }
            else { [x + a.rect[0] * kx, y + a.rect[1] * ky, a.rect[2] * kx, a.rect[3] * ky] };
        let scale = self.scale as f32;
        let mut window = self.nodes.get(self.root as usize).map_or([0.; 2], |r| [r.w * scale, r.h * scale]);
        if a.mode & AnchorFlag::Fit != 0 { window[1] -= self.environment.bottom as f32 * scale; }
        Some((target, anchor::compute(target, size, window, a.mode, a.gap * scale, a.pad * scale)))
    }

    /// The origin of arrow `n`, whose box is `size`, on the overlay `id` around it.
    fn arrow_origin(&self, n: u32, id: u32, size: [f32; 2], depth: u32) -> Option<[f32; 2]> {
        // By walking up, not by lookup(): an exiting overlay keeps its arrow after its id is released.
        let mut overlay = self.nodes[n as usize].parent;
        while overlay != 0 && self.nodes[overlay as usize].id != id { overlay = self.nodes[overlay as usize].parent; }
        if overlay == 0 { return None; }
        let node = &self.nodes[overlay as usize];
        let [x, y, w, h, kx, ky] = self.project_screen(overlay, depth + 1);
        // the side is the one the overlay itself is placed with: from its box before its own scale
        let [_, _, px, py] = self.parent_frame(overlay, depth + 1);
        let (target, placed) = self.placed(overlay, [w * px, h * py], depth + 1)?;
        let radii = node.radii().map(|r| r * fmin(kx.abs(), ky.abs()));
        let degrees = self.nodes[n as usize].add_loop(Prop::Rotate, self.now);
        Some(anchor::arrow([x, y, w * kx, h * ky], target, placed.side, radii, size, anchor::extent(size, degrees)))
    }

    /// Overlay `n` is drawn in this frame: note its side when the UI thread does not know it yet.
    fn note_side(&mut self, n: u32) {
        let node = &self.nodes[n as usize];
        let Some(a) = &node.anchor else { return };
        if a.anchor == 0 || a.mode & AnchorFlag::Arrow != 0 || node.flags & EXITING != 0 { return; }
        let [_, _, w, h, ..] = self.project_screen(n, 0);
        let [_, _, kx, ky] = self.parent_frame(n, 0);
        if let Some((_, placed)) = self.placed(n, [w * kx, h * ky], 0) {
            if a.reported != Some(placed.side) { self.sides.push((n, placed.side)); }
        }
    }

    pub(super) fn report_sides(&mut self) {
        for (n, side) in std::mem::take(&mut self.sides) {
            let node = &mut self.nodes[n as usize];
            if let Some(a) = &mut node.anchor { a.reported = Some(side); }
            let id = node.id;
            self.emit(CompositorEventKind::AnchorSide, id, f64::from(side), 0.0);
        }
    }

    // ───────── Tree walk into the draw list ─────────

    pub(super) fn render(&mut self, n: u32, ox: f32, oy: f32, kx: f32, ky: f32, opacity: f32) {
        let now = self.now;
        let node = &self.nodes[n as usize];
        if (node.flags & HAS_BOX) == 0 {
            return;
        }
        if (node.flags & FIXED) != 0 {
            // fixed: from the window origin (in the current layer's coordinates) with the whole target as the clip; the
            // ancestors' opacity still applies
            let saved = self.clip;
            let left = self.list.leave_clips();
            let p = self.clip.set(0, 0, saved.w, saved.h);
            self.list.set_clip(p);
            self.render_at(n, -self.layer_dx, -self.layer_dy, self.scale as f32, self.scale as f32, opacity, now);
            self.list.enter_clips(left);
            let p = self.clip.set(saved.x0, saved.y0, saved.x1, saved.y1);
            self.list.set_clip(p);
            return;
        }
        self.render_at(n, ox, oy, kx, ky, opacity, now);
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn render_at(&mut self, n: u32, ox: f32, oy: f32, kx: f32, ky: f32, opacity: f32, now: f64) {
        self.note_side(n);
        let node = &self.nodes[n as usize];
        let o = opacity * fmax(0.0, fmin(1.0, node.mul_loop(Prop::Opacity, now)));
        let [nox, noy, w, h, nkx, nky] = if node.anchor.is_some() {
            // Anchors are resolved in screen space, independent of paint order.
            let [x, y, w, h, sx, sy] = self.project_screen(n, 0);
            [x - self.layer_dx, y - self.layer_dy, w, h, sx, sy]
        } else {
            self.project(n, [ox, oy, kx, ky], 0)
        };
        let rot = color::wrap_deg(node.add_loop(Prop::Rotate, now));
        if rot != 0.0 && o > 0.002 {
            self.render_rotated(n, nox, noy, nkx, nky, w, h, o, rot);
        } else {
            self.paint_clipped(n, nox, noy, nkx, nky, w, h, o);
        }
    }

    /// [x, y, width, height, scaleX, scaleY] in device pixels. Only anchor
    /// dependency traversal is bounded; ordinary parent chains remain valid.
    pub(super) fn screen_box(&self, n: u32, depth: u32) -> [f32; 6] {
        let [x, y, w, h, sx, sy] = self.project_screen(n, depth);
        [x, y, w * sx, (h - self.nodes[n as usize].overlap() as f32).max(0.) * sy, sx, sy]
    }

    pub(super) fn with_project_cache<R>(&self, f: impl FnOnce() -> R) -> R {
        if self.project_cache.borrow().is_some() {
            return f();
        }
        *self.project_cache.borrow_mut() = Some(std::collections::HashMap::new());
        let out = f();
        *self.project_cache.borrow_mut() = None;
        out
    }

    fn project_flow(&self, n: u32) -> [f32; 6] {
        let node = &self.nodes[n as usize];
        let [ox, oy, kx, ky] = if node.parent == 0 || node.flags & FIXED != 0 {
            let scale = self.scale as f32;
            [0.0, 0.0, scale, scale]
        } else {
            let [px, py, _, _, sx, sy] = self.project_flow(node.parent);
            [px, py, sx, sy]
        };
        self.project(n, [ox, oy, kx, ky], 64)
    }

    fn project_screen(&self, n: u32, depth: u32) -> [f32; 6] {
        self.with_project_cache(|| {
            if let Some(cached) = self.project_cache.borrow().as_ref().and_then(|c| c.get(&n)).copied() {
                return cached.unwrap_or_else(|| self.project_flow(n));
            }
            if let Some(c) = self.project_cache.borrow_mut().as_mut() {
                c.insert(n, None);
            }
            let res = self.project(n, self.parent_frame(n, depth), depth);
            if let Some(c) = self.project_cache.borrow_mut().as_mut() {
                c.insert(n, Some(res));
            }
            res
        })
    }

    /// Whether `n` or a node below it is fixed: the clips around it do not hide that one.
    pub(super) fn holds_fixed(&self, n: u32) -> bool {
        self.fixed.iter().any(|&f| std::iter::successors(Some(f), |&p| Some(self.nodes[p as usize].parent)).take_while(|&p| p != 0).any(|p| p == n))
    }

    /// The origin and scale of the coordinates node `n` is laid out in.
    fn parent_frame(&self, n: u32, depth: u32) -> [f32; 4] {
        let node = &self.nodes[n as usize];
        if node.parent == 0 || node.flags & FIXED != 0 {
            let scale = self.scale as f32;
            return [0.0, 0.0, scale, scale];
        }
        let [x, y, _, _, sx, sy] = self.project_screen(node.parent, depth + 1);
        [x, y, sx, sy]
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn render_rotated(&mut self, n: u32, nox: f32, noy: f32, nkx: f32, nky: f32, w: f32, h: f32, o: f32, rot: f32) {
        let x0 = fmin(nox, nox + nkx * w);
        let y0 = fmin(noy, noy + nky * h);
        let x1 = fmax(nox, nox + nkx * w);
        let y1 = fmax(noy, noy + nky * h);
        let (cx, cy) = ((x0 + x1) / 2., (y0 + y1) / 2.);
        let (cos, sin) = (color::cos_deg(rot), color::sin_deg(rot));
        let mut b = self.ink(n, [nox, noy, w, h, nkx, nky]);
        // The layer holds only what the turn brings into the clip, with a little around it for sampling.
        let (c, whole) = (self.clip, b);
        let seen = turned([c.x0 as f32, c.y0 as f32, c.x1 as f32, c.y1 as f32], [cx, cy], cos, -sin);
        b = [fmax(b[0], seen[0] - 2.), fmax(b[1], seen[1] - 2.), fmin(b[2], seen[2] + 2.), fmin(b[3], seen[3] + 2.)];
        if b[2] <= b[0] || b[3] <= b[1] {
            // None of it is seen: it is still painted, for what painting records, into one pixel out of sight.
            b = [whole[0], whole[1], whole[0] + 1., whole[1] + 1.];
        }
        let lx = sat(b[0].floor());
        let ly = sat(b[1].floor());
        let lw = sat(b[2].ceil()) - lx;
        let lh = sat(b[3].ceil()) - ly;
        if lw <= 0 || lh <= 0 {
            return;
        }
        if lw > 4096 || lh > 4096 {
            static TOO_BIG: std::sync::Once = std::sync::Once::new();
            TOO_BIG.call_once(|| eprintln!("lith: lapis: rotated region {lw}x{lh} exceeds 4096²; drawn without the rotation"));
            self.paint_clipped(n, nox, noy, nkx, nky, w, h, o);
            return;
        }
        self.list.push_layer(lx,ly,lw,lh);
        let saved = self.clip;
        self.clip = ClipState::new(lw, lh);
        self.layer_dx += lx as f32;
        self.layer_dy += ly as f32;
        self.paint_clipped(n, nox - lx as f32, noy - ly as f32, nkx, nky, w, h, o);
        self.layer_dx -= lx as f32;
        self.layer_dy -= ly as f32;
        self.clip = saved;
        self.list.restore_clips();
        self.list.scene.pop_rotated(cx, cy, cos, sin);
    }

    /// The box in which `n`, placed at `[x, y, w, h, kx, ky]`, and the nodes below it put pixels, before its own turn: each child
    /// where `render_at` draws it, with its shadow, ring, path and turn.
    fn ink(&self, n: u32, [x, y, w, h, kx, ky]: [f32; 6]) -> [f32; 4] {
        let node = &self.nodes[n as usize];
        let k = fmin(kx.abs(), ky.abs());
        let mut out = 0.0;
        if (node.color_field(G_SHADOW) & 255) != 0 {
            out = (node.scalar(P_SHX).abs() + node.scalar(P_SHY).abs() + fmax(node.scalar(P_SPREAD), 0.0) + node.scalar(P_BLUR) * 1.5) * k;
        }
        if node.scalar(P_RINGW) > 0.0 {
            out = fmax(out, (node.scalar(P_RINGW) + node.scalar(P_RINGOFF)) * k);
        }
        let (x1, y1) = (x + kx * w, y + ky * h);
        let mut b = [fmin(x, x1) - out - 2.0, fmin(y, y1) - out - 2.0, fmax(x, x1) + out + 2.0, fmax(y, y1) + out + 2.0];
        // Path strokes may extend beyond the box.
        if let Some(p) = node.path.as_ref().and_then(|p| p.local_bounds()) {
            let (ax, bx) = (x + kx * p[0], x + kx * p[2]);
            let (ay, by) = (y + ky * p[1], y + ky * p[3]);
            b = union(b, [fmin(ax, bx) - 2.0, fmin(ay, by) - 2.0, fmax(ax, bx) + 2.0, fmax(ay, by) + 2.0]);
        }
        if (node.flags & (CLIP | SCROLL)) != 0 {
            return b;
        }
        let mut c = node.first;
        while c != 0 {
            b = union(b, self.ink_child(c, [x, y, kx, ky]).unwrap_or(b));
            c = self.nodes[c as usize].next;
        }
        for layer in self.retiring.iter().filter(|layer| layer.parent == n) {
            b = union(b, self.ink_child(layer.node, [x, y, kx, ky]).unwrap_or(b));
        }
        b
    }

    /// The ink of child `c` of a node placed at `frame`, turned as the child is.
    fn ink_child(&self, c: u32, frame: [f32; 4]) -> Option<[f32; 4]> {
        let child = &self.nodes[c as usize];
        if (child.flags & HAS_BOX) == 0 {
            return None;
        }
        let at = if child.anchor.is_some() {
            let [ax, ay, w, h, sx, sy] = self.project_screen(c, 0);
            [ax - self.layer_dx, ay - self.layer_dy, w, h, sx, sy]
        } else if child.flags & FIXED != 0 {
            let scale = self.scale as f32;
            self.project(c, [-self.layer_dx, -self.layer_dy, scale, scale], 0)
        } else {
            self.project(c, frame, 0)
        };
        let mut inner = self.ink(c, at);
        let rot = color::wrap_deg(child.add_loop(Prop::Rotate, self.now));
        if rot != 0.0 {
            let [x, y, w, h, kx, ky] = at;
            inner = turned(inner, [x + kx * w / 2., y + ky * h / 2.], color::cos_deg(rot), color::sin_deg(rot));
        }
        Some(inner)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_node(&mut self, n: u32, nox: f32, noy: f32, nkx: f32, nky: f32, w: f32, h: f32, o: f32) {
        let x0 = nox;
        let y0 = noy;
        let x1 = nox + nkx * w;
        let y1 = noy + nky * h;
        let (frame_no, ldx, ldy) = (self.frame_no, self.layer_dx, self.layer_dy);
        let node = &mut self.nodes[n as usize];
        node.frame = frame_no;
        node.sx = x0 + ldx;
        node.sy = y0 + ldy;
        node.sw = x1 - x0;
        node.sh = y1 - y0 - nky * node.overlap() as f32;
        node.ssx = nkx;
        node.ssy = nky;
        node.sop = o;
        if o <= 0.002 {
            return;
        }
        let node = &self.nodes[n as usize];
        let k = fmin(nkx.abs(), nky.abs());
        // Pixel snapping (fractional scales only): drawn boxes and border widths snap to device pixels; the presented table (above) keeps the unsnapped values.
        let snap = self.snap;
        let (x0, y0, x1, y1) = if snap { (snap::edge(x0), snap::edge(y0), snap::edge(x1), snap::edge(y1)) } else { (x0, y0, x1, y1) };
        // Per-corner radii: when unequal, first scale them to fit as CSS does (ring, shadow and inner radius then use the scaled radii, as in CSS); when equal, keep them as is
        // and let the backend clamp to half of width and height.
        let r = node.radii().map(|v| v * k);
        let r = if uniform(&r) { r } else { fit_radii(x0, y0, x1, y1, r) };
        let bw = |w: f32| if snap { snap::border(w) } else { w };
        if node.deco.is_some() {
            // Without Deco the shadow color and ring width are 0: not drawn.
            let shadow_color = node.color_field(G_SHADOW);
            if (shadow_color & 255) != 0 {
                let sp = node.scalar(P_SPREAD) * k;
                let (shx, shy) = (node.scalar(P_SHX), node.scalar(P_SHY));
                let (dx, dy) = (shx * nkx, shy * nky);
                let b = [x0 + dx - sp, y0 + dy - sp, x1 + dx + sp, y1 + dy + sp];
                let radii = r.map(|v| v + fmax(sp, 0.));
                let blur = node.scalar(P_BLUR) * k;
                if blur <= 0.5 {
                    self.list.rect(b, radii, shadow_color, o, 0.);
                } else if b[2] > b[0] && b[3] > b[1] {
                    let rc = corners(fit_radii(b[0], b[1], b[2], b[3], radii));
                    let color = Rgba::from_u32(shadow_color).scale(o);
                    self.list.scene.shadow(Shadow::new(bounds(b), rc, blur / 2., color, self.list.mask())
                        .with_box_interior(bounds([x0, y0, x1, y1]), corners(r)));
                }
            }
            let ring_width = node.scalar(P_RINGW);
            if ring_width > 0.0 {
                let ro = bw(node.scalar(P_RINGOFF) * k);
                let rw = bw(ring_width * k);
                let ring_color = node.color_field(G_RING);
                if (ring_color & 255) != 0 {
                    self.list.rect([x0 - ro - rw, y0 - ro - rw, x1 + ro + rw, y1 + ro + rw],
                        r.map(|v| if v > 0. { v + ro + rw } else { 0. }), ring_color, o, rw);
                }
                let ring_offset_color = node.color_field(G_RING_OFFSET);
                if ro > 0.0 && (ring_offset_color & 255) != 0 {
                    self.list.rect([x0 - ro, y0 - ro, x1 + ro, y1 + ro], r.map(|v| if v > 0.0 { v + ro } else { 0.0 }), ring_offset_color, o, ro);
                }
            }
        }
        if (node.background & 255) != 0 {
            self.list.rect([x0, y0, x1, y1], r, node.background, o, 0.0);
        }
        let sides = node.borders();
        if sides.iter().any(|&b| b > 0.0) && (node.border_color & 255) != 0 {
            let color = node.border_color;
            let widths = sides.map(|v| if v > 0.0 { bw(v * k) } else { 0.0 });
            if any_round(&r) || sides.iter().all(|&b| b == sides[0]) {
                self.list.border([x0, y0, x1, y1], r, color, o, widths);
            } else {
                // Square corners: only the pixels of the sides, which do not overlap (a line below a row is not the work of the whole row).
                let [t, rw, b, l] = widths;
                for (ex0, ey0, ex1, ey1, w) in [(x0, y0, x1, y0 + t, t), (x0, y1 - b, x1, y1, b), (x0, y0 + t, x0 + l, y1 - b, l), (x1 - rw, y0 + t, x1, y1 - b, rw)] {
                    if w > 0.0 && ex1 > ex0 && ey1 > ey0 {
                        self.list.rect([ex0, ey0, ex1, ey1], [0.0; 4], color, o, 0.0);
                    }
                }
            }
        }
        if node.image.is_some() {
            self.image(n, nox, noy, nkx, nky, x0, y0, x1, y1, r, k, o);
        }
        if self.nodes[n as usize].path.is_some() {
            self.path(n, nox, noy, nkx, nky, o);
        }
        let node = &self.nodes[n as usize];
        let clip = (node.flags & (CLIP | SCROLL)) != 0 || node.active(Prop::ClipW) || node.active(Prop::ClipH);
        let saved = self.clip;
        let mut corners = false;
        if clip {
            let [bt, br, bb, bl] = node.borders().map(|v| if v > 0.0 { bw(v * k) } else { 0.0 });
            // Inner radius uses the narrowest side: it can only be rounder than the CSS inner radius (clips a bit more), never draws onto the border.
            let bi = bt.min(br).min(bb).min(bl);
            let qx0 = x0 + bl;
            let qy0 = y0 + bt;
            let qx1 = x1 - br;
            let qy1 = y1 - bb - nky * node.overlap() as f32;
            let p = self.clip.set(
                max32(saved.x0, sat((qx0 + 0.5).floor())),
                max32(saved.y0, sat((qy0 + 0.5).floor())),
                min32(saved.x1, sat((qx1 + 0.5).floor())),
                min32(saved.y1, sat((qy1 + 0.5).floor())),
            );
            self.list.set_clip(p);
            if self.clip.empty() && !self.holds_fixed(n) {
                let p = self.clip.set(saved.x0, saved.y0, saved.x1, saved.y1);
                self.list.set_clip(p);
                return;
            }
            let ri = r.map(|v| v - bi);
            if any_round(&ri) {
                self.list.push_clip([qx0, qy0, qx1, qy1], ri);
                corners = true;
            }
        }
        if self.slots.is_some() {
            self.paint_slot(n, [x0,y0,x1,y1], r, o);
        }
        if !self.inline.is_empty() {
            self.inline.draw(n, nox, noy, nkx, nky, o, &mut self.list);
        }
        if !self.edit.is_empty() {
            self.edit.under(n, nox, noy, nkx, nky, o, &mut self.list);
        }
        if self.nodes[n as usize].text.is_some() {
            self.text(n, nox, noy, nkx, nky, o);
        }
        let mut c = self.nodes[n as usize].first;
        while c != 0 {
            self.paint_exiting(n, c, [nox, noy, nkx, nky], o);
            if !self.clip.empty() || self.holds_fixed(c) {
                self.render(c, nox, noy, nkx, nky, o);
            }
            c = self.nodes[c as usize].next;
        }
        self.paint_exiting(n, 0, [nox, noy, nkx, nky], o);
        if !self.edit.is_empty() {
            self.edit.over(n, nox, noy, nkx, nky, o, self.now, &mut self.list);
            let c = self.clip;
            self.edit.publish(n, nox.into(), noy.into(), nkx.into(), nky.into(), [c.x0, c.y0, c.x1, c.y1], self.scale);
        }
        if corners {
            self.list.pop_clip();
        }
        if clip {
            let p = self.clip.set(saved.x0, saved.y0, saved.x1, saved.y1);
            self.list.set_clip(p);
        }
    }

    /// The children of `n` on their way out that stand before child `before`; with 0, those whose place is at the end.
    fn paint_exiting(&mut self, n: u32, before: u32, [nox, noy, nkx, nky]: [f32; 4], o: f32) {
        for i in 0..self.retiring.len() {
            let RetiringLayer { node, parent, next, .. } = self.retiring[i];
            let at_end = next == 0 || self.nodes[next as usize].parent != n;
            if parent != n || !(next == before && !at_end || before == 0 && at_end) || self.clip.empty() { continue; }
            let p = &self.nodes[n as usize];
            let (sx, sy) = (p.value(Prop::ScrollX) as f32, p.value(Prop::ScrollY) as f32);
            self.render(node, nox - nkx * sx, noy - nky * sy, nkx, nky, o);
        }
    }

    #[allow(clippy::too_many_arguments)]
    /// The group's path (fill first, stroke after). Trim and dash offset take the channel values (plus keyframes: StrokeStart / DashOffset additive, StrokeEnd multiplicative).
    pub(super) fn path(&mut self, n: u32, nox: f32, noy: f32, nkx: f32, nky: f32, o: f32) {
        let now = self.now;
        let device_scale = self.scale as f32;
        let node = &mut self.nodes[n as usize];
        let start = node.add_loop(Prop::StrokeStart, now);
        let end = node.mul_loop(Prop::StrokeEnd, now);
        let dash_offset = node.add_loop(Prop::DashOffset, now);
        let Some(pb) = node.path.as_mut() else { return };
        let m = pb.geometry.m;
        let xf = lapis_path::Affine {
            a: nkx * m[0],
            b: nky * m[1],
            c: nkx * m[2],
            d: nky * m[3],
            tx: nox + nkx * m[4],
            ty: noy + nky * m[5],
        };
        let clip = [self.clip.x0 as f32, self.clip.y0 as f32, self.clip.x1 as f32, self.clip.y1 as f32];
        let f = crate::path_node::Frame { xf, clip, device_scale, start, end, dash_offset };
        let (fill, stroke) = crate::path_node::meshes(pb, &f);
        let (fc, sc) = (pb.fill, pb.stroke);
        let grads = [pb.fill_grad.clone(), pb.stroke_grad.clone()];
        let bbox = pb.user_bounds();
        for ((mesh, color), grad) in [(fill, fc), (stroke, sc)].into_iter().zip(grads) {
            let Some(mesh) = mesh else { continue };
            if mesh.is_empty() {
                continue;
            }
            let [bx0, by0, bx1, by1] = mesh.bounds;
            if bx1 <= self.clip.x0 || by1 <= self.clip.y0 || bx0 >= self.clip.x1 || by0 >= self.clip.y1 {
                continue;
            }
            // Gradient paint (device pixels → user units → gradient space); of the color only alpha remains.
            let (x, y) = (bx0.max(self.clip.x0), by0.max(self.clip.y0));
            let (w, h) = ((bx1.min(self.clip.x1) - x) as u32, (by1.min(self.clip.y1) - y) as u32);
            let Some(tile) = self.list.cover(&mesh, x, y, w, h) else { continue };
            let sprite = PathSprite::solid(
                Bounds::new(x as f32, y as f32, w as f32, h as f32),
                Bounds::new(tile.x as f32, tile.y as f32, w as f32, h as f32),
                Rgba::from_u32(color).scale(o), self.list.mask(),
            );
            if let Some(g) = grad {
                let (Some(dev_inv), Some(u2g)) = (xf.invert(), g.user_to_gradient(bbox)) else { continue };
                self.list.scene.path_gradient(sprite, &dev_inv.then(&u2g), &g, o * (color & 255) as f32 / 255.);
            } else {
                self.list.scene.path(sprite);
            }
        }
    }

    /// clipPath: a group with a clip path is drawn with its subtree into a layer (layer = mesh bounds of the clip path ∩ current clip), and compositing the layer multiplies by the
    /// path's coverage (the mesh is in layer coordinates). An empty clip draws nothing; a layer over 4096² draws unclipped and reports it once.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn paint_clipped(&mut self, n: u32, nox: f32, noy: f32, nkx: f32, nky: f32, w: f32, h: f32, o: f32) {
        let Some(cb) = self.nodes[n as usize].clip_path.as_mut() else {
            self.paint_node(n, nox, noy, nkx, nky, w, h, o);
            return;
        };
        let m = cb.m;
        let xf = lapis_path::Affine {
            a: nkx * m[0],
            b: nky * m[1],
            c: nkx * m[2],
            d: nky * m[3],
            tx: nox + nkx * m[4],
            ty: noy + nky * m[5],
        };
        let Some(mut mesh) = cb.mesh(&xf) else { return };
        let b = mesh.bounds;
        let (lx, ly) = (max32(b[0], self.clip.x0), max32(b[1], self.clip.y0));
        let (lw, lh) = (min32(b[2], self.clip.x1) - lx, min32(b[3], self.clip.y1) - ly);
        if mesh.is_empty() || lw <= 0 || lh <= 0 {
            return;
        }
        if lw > 4096 || lh > 4096 {
            static TOO_BIG: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
            if !TOO_BIG.swap(true, std::sync::atomic::Ordering::Relaxed) {
                eprintln!("lith: lapis: clipPath region {lw}x{lh} exceeds 4096²; drawn without the clip");
            }
            self.paint_node(n, nox, noy, nkx, nky, w, h, o);
            return;
        }
        mesh.translate(-lx, -ly);
        // No room (`cover` says so): the group without its clip, which can still be used, not a hole
        let Some(tile) = self.list.cover(&mesh, 0, 0, lw as u32, lh as u32) else {
            self.paint_node(n, nox, noy, nkx, nky, w, h, o);
            return;
        };
        self.list.push_layer(lx,ly,lw,lh);
        let saved = self.clip;
        self.clip = ClipState::new(lw, lh);
        self.layer_dx += lx as f32;
        self.layer_dy += ly as f32;
        self.paint_node(n, nox - lx as f32, noy - ly as f32, nkx, nky, w, h, o);
        self.layer_dx -= lx as f32;
        self.layer_dy -= ly as f32;
        self.clip = saved;
        self.list.scene.set_layer_clip(Some(tile));
        self.list.pop_layer();
    }

    pub(super) fn image(&mut self, n: u32, nox: f32, noy: f32, nkx: f32, nky: f32, x0: f32, y0: f32, x1: f32, y1: f32, r: Radii, k: f32, o: f32) {
        let node = &self.nodes[n as usize];
        let im = node.image.as_ref().unwrap();
        let saved = self.clip;
        let p = self.clip.set(
            max32(saved.x0, sat((nox + nkx * im.cx0 + 0.5).floor())),
            max32(saved.y0, sat((noy + nky * im.cy0 + 0.5).floor())),
            min32(saved.x1, sat((nox + nkx * im.cx1 + 0.5).floor())),
            min32(saved.y1, sat((noy + nky * im.cy1 + 0.5).floor())),
        );
        self.list.set_clip(p);
        if !self.clip.empty() {
            let snap = self.snap;
            let [bt, br, bb, bl] = node.borders().map(|v| if v > 0.0 { if snap { snap::border(v * k) } else { v * k } } else { 0.0 });
            let bi = bt.min(br).min(bb).min(bl);
            let ri = r.map(|v| v - bi);
            let corners = any_round(&ri);
            if corners {
                self.list.push_clip([x0 + bl, y0 + bt, x1 - br, y1 - bb], ri);
            }
            let (dx, dy, dw, dh) = (im.dx, im.dy, im.dw, im.dh);
            let dst = bounds([nox + nkx * dx, noy + nky * dy, nox + nkx * (dx + dw), noy + nky * (dy + dh)]);
            if let Some(image) = self.images.find(im.image).filter(|_| dst.w > 0. && dst.h > 0.) {
                let level = pick_level(image.w, image.h, dst.w, dst.h, MAX_LEVELS);
                let (w, h) = level_size(image.w, image.h, level);
                self.list.scene.poly(TextureId::Image(im.image), PolySprite {
                    bounds: dst, src: Bounds::new(0., 0., w as f32, h as f32),
                    opacity: o, level: level as f32, _pad: [0.; 2], mask: self.list.mask(),
                });
            }
            if corners {
                self.list.pop_clip();
            }
        }
        let p = self.clip.set(saved.x0, saved.y0, saved.x1, saved.y1);
        self.list.set_clip(p);
    }

    /// One glyph: pen position (pen_x, pen_y) (device pixels, baseline), font size (device pixels).
    pub(super) fn glyph(&mut self, glyph: u32, pen_x: f32, pen_y: f32, size: f32, color: u32, opacity: f32, italic: bool) {
        // GLYPH_COUNT.. are lith-mono glyphs; beyond them are the placeholder glyphs for non-ASCII (atlas::GLYPH_WIDE / GLYPH_NARROW).
        if glyph >= 2 * GLYPH_COUNT && !crate::atlas::is_placeholder(glyph) {
            return;
        }
        let (size, zoom) = atlas_size(size);
        let size_key = sat(nearest(size * 4.0)) as u32;
        if size_key == 0 {
            return;
        }
        let e = self.glyph_entry(glyph, size_key, italic);
        if e.w == 0 {
            return;
        }
        let px = sat((pen_x + 0.5).floor());
        let py = sat((pen_y + 0.5).floor());
        self.mask(&e, px, py, zoom, color, opacity);
    }

    pub(super) fn mask(&mut self, e: &Entry, px: i32, py: i32, zoom: f32, color: u32, opacity: f32) {
        let bounds = entry_bounds([e.left, e.top], [e.w, e.h], px, py, zoom);
        let tile = Bounds::new(e.x as f32, e.y as f32, e.w as f32, e.h as f32);
        self.list.mono(MonoSprite { bounds, tile, color: Rgba::from_u32(color).scale(opacity), mask: self.list.mask() });
    }

    pub(super) fn glyph_entry(&mut self, glyph: u32, size_key: u32, italic: bool) -> Entry {
        loop {
            // Synthetic italic glyphs have their own atlas entries (the OBLIQUE_KEY bit; icons use the top bit).
            let key = (size_key << 8) | (glyph + 1) | if italic { OBLIQUE_KEY } else { 0 };
            let i = self.atlas.probe(key);
            if self.atlas.entry(i).key == key {
                return self.atlas.entry(i);
            }
            if self.atlas.crowded() {
                self.atlas_reset();
                continue;
            }
            if !self.atlas.rasterize_glyph(i, glyph, size_key as f64 / 4.0, if italic { text_resources::OBLIQUE } else { 0.0 }) {
                self.atlas_reset();
                continue;
            }
            self.atlas.claim(i, key);
            return self.atlas.entry(i);
        }
    }

    /// One glyph of a platform font (as GPUI does: rasterized in device pixels, four subpixel x positions, strokes emboldened by foreground color, color fonts through the color atlas).
    /// size is the font size in device pixels (= point size × scale × element zoom); rasterizing converts back to points and scales by scale (layout used the point size).
    #[cfg(lapis_text)]
    #[allow(clippy::too_many_arguments)]
    pub(super) fn text_glyph(&mut self, face: u32, glyph: u32, pen_x: f32, pen_y: f32, size: f32, color: u32, opacity: f32) {
        let (size, zoom) = atlas_size(size);
        let size_key = sat(nearest(size * 4.0)) as u32;
        if size_key == 0 {
            return;
        }
        let scale = self.scale;
        let size_pt = size_key as f64 / 4.0 / scale;
        let is_color = match self.color_faces.get(&face) {
            Some(&c) => c,
            None => {
                let c = crate::systext::face_is_color(face);
                self.color_faces.insert(face, c);
                c
            }
        };
        if is_color {
            self.color_glyph(face, glyph, pen_x, pen_y, zoom, size_key, size_pt, opacity);
            return;
        }
        // x snaps to the nearest 1/4 device pixel: the integer part is the bitmap origin, the remainder is the subpixel step; y rounds.
        let q = sat((pen_x * 4.0 + 0.5).floor());
        let ix = q.div_euclid(4);
        let sub = q.rem_euclid(4) as u32;
        let level = crate::systext::stem_level(color);
        let var = sub | (level << 2);
        let idx = match self.text_ids.get(&(face, glyph, var)) {
            Some(&v) => v,
            None => {
                if self.text_ids.len() + 1 >= (1 << 17) {
                    // Out of small numbers: keys would collide, so clear the atlas too.
                    self.text_ids.clear();
                    self.atlas_reset();
                }
                let v = self.text_ids.len() as u32 + 1;
                self.text_ids.insert((face, glyph, var), v);
                v
            }
        };
        let key = TEXT_KEY | (size_key << 17) | idx;
        let mut i = self.atlas.probe(key);
        let e = if self.atlas.entry(i).key == key {
            self.atlas.entry(i)
        } else {
            let Some(b) = crate::systext::raster(face, glyph, size_pt, scale, sub, level) else { return };
            if self.atlas.crowded() {
                self.atlas_reset();
                i = self.atlas.probe(key);
            }
            // The platform bbox is y-up (top = distance above the baseline); the atlas entry's top is a y-down offset.
            if !self.atlas.bitmap_to_atlas(i, b.w, b.h, b.left, -b.top, &b.px) {
                self.atlas_reset();
                i = self.atlas.probe(key);
                if !self.atlas.bitmap_to_atlas(i, b.w, b.h, b.left, -b.top, &b.px) {
                    self.atlas.set_empty(i);
                }
            }
            self.atlas.claim(i, key);
            self.atlas.entry(i)
        };
        if e.w == 0 {
            return;
        }
        let py = sat((pen_y + 0.5).floor());
        self.mask(&e, ix, py, zoom, color, opacity);
    }

    /// Color glyph (emoji): premultiplied RGBA goes into the color atlas and emits a PolySprite (no tint, no subpixel offset, origin rounded, as GPUI does).
    #[cfg(lapis_text)]
    #[allow(clippy::too_many_arguments)]
    pub(super) fn color_glyph(&mut self, face: u32, glyph: u32, pen_x: f32, pen_y: f32, zoom: f32, size_key: u32, size_pt: f64, opacity: f32) {
        let key = (face, glyph, size_key);
        let e = match self.atlas.color.map.get(&key) {
            Some(&e) => e,
            None => {
                let Some(b) = crate::systext::raster_color(face, glyph, size_pt, self.scale) else { return };
                match self.atlas.color.put(key, b.w, b.h, b.left, -b.top, &b.px) {
                    Some(e) => e,
                    None => {
                        // Full: hand the existing primitives to the backend first, then clear (like atlas_reset of the glyph atlas).
                        self.list.seal_color(&mut self.atlas.color.pixels);
                        self.atlas.color.reset();
                        match self.atlas.color.put(key, b.w, b.h, b.left, -b.top, &b.px) {
                            Some(e) => e,
                            None => return,
                        }
                    }
                }
            }
        };
        if e.w == 0 {
            return;
        }
        let px = sat((pen_x + 0.5).floor());
        let py = sat((pen_y + 0.5).floor());
        let bounds = entry_bounds([e.left, e.top], [e.w, e.h], px, py, zoom);
        let tile = Bounds::new(e.x as f32, e.y as f32, e.w as f32, e.h as f32);
        self.list.color(PolySprite { bounds, src: tile, opacity, level: 0., _pad: [0.; 2], mask: self.list.mask() });
    }

    /// Text decorations of one line: [x0, x1) in group local coordinates, y the baseline. Top and thickness come from lith-sans metrics,
    /// thickness at least one device pixel and the top aligned to a whole pixel (as browsers do, so a line does not smear into two gray rows).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn decorations(&mut self, flags: u32, x0: f32, x1: f32, y: f32, font_size: f32, color: u32, nox: f32, noy: f32, nkx: f32, nky: f32, o: f32) {
        let base = noy + nky * y;
        // lith-mono (faces 3 / 4) uses its own underline metrics and ascent; strikethrough is the same for both fonts.
        let mono = matches!(flags & 0xff, 3 | 4);
        let (under_top, under_thick) = if mono {
            (text_resources::MONO_UNDERLINE_TOP, text_resources::MONO_UNDERLINE_THICKNESS)
        } else {
            (text_resources::UNDERLINE_TOP, text_resources::UNDERLINE_THICKNESS)
        };
        let face = if mono { text_resources::FACE_MONO } else { text_resources::FACE_SANS };
        // Overline uses the underline thickness (fonts have no overline metrics).
        for (bit, top, thickness) in [
            (GLYPH_UNDERLINE, under_top as f32 * font_size, under_thick),
            (GLYPH_LINE_THROUGH, text_resources::STRIKEOUT_TOP as f32 * font_size, text_resources::STRIKEOUT_THICKNESS),
            (GLYPH_OVERLINE, -text_resources::face_ascent(face, font_size.into()) as f32, under_thick),
        ] {
            if flags & bit != 0 {
                let thick = (thickness as f32 * font_size * nky).round().max(1.0);
                let y0 = (base + nky * top).round();
                self.list.rect([nox + nkx * x0, y0, nox + nkx * x1, y0 + thick], [0.0; 4], color, o, 0.0);
            }
        }
    }

    /// Icon (GlyphsRec.font = 2): the glyph number is the icon number, the origin is the top-left of the icon box, size is the side length.
    pub(super) fn icons(&mut self, t: &TextBlock, color: u32, nox: f32, noy: f32, nkx: f32, nky: f32, o: f32) {
        let size = t.font_size * nky;
        for g in &t.glyphs {
            self.icon(g.glyph, nox + nkx * g.x, noy + nky * g.y, size, color, o);
        }
    }

    /// Glyphs of a text node (embedded fonts, icons, platform glyph runs). TextBlock is taken out meanwhile (drawing glyphs only touches the atlas and the draw list).
    pub(super) fn text(&mut self, n: u32, nox: f32, noy: f32, nkx: f32, nky: f32, o: f32) {
        let t = self.nodes[n as usize].text.take().unwrap();
        let color = self.nodes[n as usize].text_color;
        let font_size = t.font_size;
        if !t.glyphs.is_empty() && t.font == 2 {
            self.icons(&t, color, nox, noy, nkx, nky, o);
        } else if !t.glyphs.is_empty() {
            let size = font_size * nky;
            // Face (low 8 bits): 0 / 1 lith-sans (1 synthetic bold), 3 / 4 lith-mono (4 synthetic bold, glyph number plus GLYPH_COUNT).
            let face = t.font & 0xff;
            let bold = if face == 1 || face == 4 { nkx * bold_offset(font_size.into()) as f32 } else { 0.0 };
            let base_glyph = if face >= 3 { GLYPH_COUNT } else { 0 };
            let italic = t.font & GLYPH_ITALIC != 0;
            let mut line_start = None;
            for g in &t.glyphs {
                if g.glyph == GLYPH_LINE_END {
                    if let Some(x0) = line_start.take() {
                        self.decorations(t.font, x0, g.x, g.y, font_size, color, nox, noy, nkx, nky, o);
                    }
                    continue;
                }
                line_start.get_or_insert(g.x);
                // Placeholder glyphs (boxes for non-ASCII) are the same in both faces, without the lith-mono offset; zero-width ones are not drawn.
                let glyph = if crate::atlas::is_placeholder(g.glyph) {
                    if g.glyph == crate::atlas::GLYPH_ZERO {
                        continue;
                    }
                    g.glyph
                } else if g.glyph >= GLYPH_COUNT {
                    continue;
                } else {
                    base_glyph + g.glyph
                };
                self.glyph(glyph, nox + nkx * g.x, noy + nky * g.y, size, color, o, italic);
                if bold > 0.0 {
                    self.glyph(glyph, nox + nkx * g.x + bold, noy + nky * g.y, size, color, o, italic);
                }
            }
        }
        #[cfg(lapis_text)]
        if !t.runs.is_empty() {
            let size = font_size * nky;
            let mut line_start = None;
            for g in &t.runs {
                if g.face == GLYPH_LINE_END {
                    if let Some(x0) = line_start.take() {
                        self.decorations(t.font, x0, g.x, g.y, font_size, color, nox, noy, nkx, nky, o);
                    }
                    continue;
                }
                line_start.get_or_insert(g.x);
                self.text_glyph(g.face, g.glyph, nox + nkx * g.x, noy + nky * g.y, size, color, o);
            }
        }
        self.nodes[n as usize].text = Some(t);
    }

    pub(super) fn icon(&mut self, icon: u32, x: f32, y: f32, size: f32, color: u32, opacity: f32) {
        if icon >= self.atlas.icon_count() {
            return;
        }
        let size_key = sat(nearest(size * 4.0)) as u32;
        if size_key == 0 || size_key > MAX_ICON_SIZE_KEY {
            return;
        }
        let key = ICON_KEY | (size_key << 16) | (icon + 1);
        let mut i = self.atlas.probe(key);
        let e = if self.atlas.entry(i).key == key {
            self.atlas.entry(i)
        } else {
            if self.atlas.crowded() {
                self.atlas_reset();
                i = self.atlas.probe(key);
            }
            if !self.atlas.icon_to_atlas(i, icon, size_key as f64 / 4.0) {
                self.atlas_reset();
                i = self.atlas.probe(key);
                if !self.atlas.icon_to_atlas(i, icon, size_key as f64 / 4.0) {
                    self.atlas.set_empty(i);
                }
            }
            self.atlas.claim(i, key);
            self.atlas.entry(i)
        };
        if e.w == 0 {
            return;
        }
        let px = sat((x + 0.5).floor());
        let py = sat((y + 0.5).floor());
        self.mask(&e, px, py, 1., color, opacity);
    }

    // ───────── Presented state ─────────

    pub(super) fn presented_rows(&self) -> impl Iterator<Item = (u32, Presented)> + '_ {
        (1..self.nodes.len()).filter_map(move |i| {
            let node = &self.nodes[i];
            if (node.flags & LIVE) == 0 || (node.flags & EXITING) != 0 {
                return None;
            }
            let slot = node.id & 0xffffff;
            if slot == 0 || slot >= self.max_slots || self.slot_map[slot as usize] != i as u32 {
                return None;
            }
            let row = Presented {
                id: node.id,
                flags: if node.frame == self.frame_no { 1 } else { 0 },
                x: node.sx,
                y: node.sy,
                w: node.sw,
                h: node.sh,
                scaleX: node.ssx,
                scaleY: node.ssy,
                opacity: node.sop,
                scrollX: node.value(Prop::ScrollX) as f32,
                scrollY: node.value(Prop::ScrollY) as f32,
                reserved: self.node_high.get(&(i as u32)).copied().unwrap_or(0),
            };
            // The presented table is in points (the UI worker's hit testing and screenX use it): convert device pixels back.
            let row = if self.scale != 1.0 {
                let k = self.scale as f32;
                Presented { x: row.x / k, y: row.y / k, w: row.w / k, h: row.h / k, scaleX: row.scaleX / k, scaleY: row.scaleY / k, ..row }
            } else {
                row
            };
            Some((slot, row))
        })
    }

    pub(super) fn snapshot_rows(&self) -> RowPages {
        let mut pages = self.published.clone();
        for &slot in &self.cleared {
            if self.slot_map[slot as usize] == 0 {
                pages.set(slot, Presented::default());
            }
        }
        for (slot, row) in self.presented_rows() {
            pages.set(slot, row);
        }
        pages
    }

    pub(super) fn publish(&mut self, snapshot: RowPages) {
        self.side.begin_publish();
        self.cleared.clear();
        snapshot.changes(&self.published, |slot, row| self.side.publish_row(slot, row));
        self.published = snapshot;
        // Presented value table: same seqlock.
        let side = &self.side;
        self.values.finish(|slot, row| {
            let mut row = *row;
            row.reserved = self.value_high.get(&row.vid).copied().unwrap_or(0);
            side.publish_value_row(slot, &row);
        });
        self.side.end_publish(self.applied_seq);
        self.flush_value_events();
        // With a screen reader on, give the presented offsets of watched scroll containers to Platform Main's scroll correction (only a few groups; otherwise one more atomic read).
        if crate::a11y::watching() {
            crate::a11y::publish_scrolls(|handle| {
                let group = crate::ui::scene::group_id(handle as u32);
                let i = self.lookup(group);
                if i == 0 || self.node_handle(group) != handle { return None; }
                let node = self.nodes.get(i as usize).filter(|n| n.flags & LIVE != 0)?;
                Some([node.value(Prop::ScrollX), node.value(Prop::ScrollY)])
            });
        }
    }
}

#[cfg(feature = "inspect")]
impl Comp {
    pub(super) fn inspect_resources(&mut self, pages: [usize; 2]) {
        use crate::inspect::resources::allocation;
        use lith_inspector::dev::ResourceKind::{GlyphAtlas, GpuTexture};
        let Some(shared) = &self.inspect else { return };
        let mut rows = self.images.inspect_resources();
        // Only report device mirrors when presentation or a retained upload
        // establishes GPU use. A reference frame has just the host atlas.
        let gpu = self.backend.presents() || rows.iter().any(|r| r.kind == GpuTexture);
        let mut atlas = |kind: u32, bytes: usize| {
            rows.push(allocation(GlyphAtlas, kind, bytes, None));
            if gpu {
                for page in 0..=pages[kind as usize] {
                    let mut mirror = allocation(GlyphAtlas, 2 + 2 * page as u32 + kind, bytes, None);
                    mirror.estimated = true;
                    rows.push(mirror);
                }
            }
        };
        atlas(0, self.atlas.pixels.len());
        #[cfg(lapis_text)]
        atlas(1, self.atlas.color.pixels.len());
        shared.publish_textures(self.applied_seq, rows);
    }

    fn inspect_wheel(&mut self, x: f64, y: f64, dx: f64, dy: f64) {
        let id = self.wheel_at(x, y, dx, dy);
        self.side.emit(16, 0, 0, 0, x, y);
        self.side.emit_wide(19, id, (self.node_handle(id) >> 32) as u32, 0, 0, dx, dy);
        self.dirty = true;
    }

    /// Drain injected inspect wheel & pointer samples even when the window is occluded.
    pub(super) fn drain_inspect_inputs(&mut self) {
        let shared = self.inspect.get_or_insert_with(|| crate::a11y::ui().inspect.clone()).clone();
        shared.record.set_motion(self.in_motion());
        // Injected wheel ticks scroll here like platform ones (T1 may be paused); T1 hears of them after.
        for [x, y, dx, dy] in shared.take_wheels() {
            self.inspect_wheel(x, y, dx, dy);
        }
        // CDP mouse events and a drag play as platform pointer samples (the gesture track here, PointerEvents on T1).
        let (samples, drag_done) = shared.take_samples(self.now);
        if !samples.is_empty() {
            self.dirty = true;
        }
        for (phase, x, y, time) in samples {
            self.inspect_pointer(&shared, phase, x, y, time);
        }
        if drag_done {
            shared.drag_done();
        }
    }

    /// Highlight and picks against this frame's presented nodes, drawn on top.
    pub(super) fn inspect_overlay(&mut self, windowed: bool) {
        let shared = self.inspect.get_or_insert_with(|| crate::a11y::ui().inspect.clone()).clone();
        // Inspect mode follows the window's pointer (points) like Chrome's hover highlight.
        let pointer = windowed.then_some(self.pointer);
        let scale = self.scale;
        let mut draws = Vec::new();
        {
            let rect = |h: u64| -> Option<[f64; 4]> {
                let slot = (h & 0xffffff) as u32;
                if slot == 0 || slot >= self.max_slots {
                    return None;
                }
                let i = self.slot_map[slot as usize];
                let node = self.nodes.get(i as usize).filter(|n| i != 0 && n.id == h as u32)?;
                if (node.flags & LIVE) == 0 || (node.flags & EXITING) != 0
                    || self.node_high.get(&i).copied().unwrap_or(0) != (h >> 32) as u32 {
                    return None;
                }
                Some([node.sx, node.sy, node.sw, node.sh].map(|v| f64::from(v) / scale))
            };
            shared.render(&rect, pointer, &mut |r, content, border| draws.push((r, content, border)));
        }
        if draws.is_empty() {
            return;
        }
        let (cw, ch) = (self.clip.w, self.clip.h);
        let p = self.clip.set(0, 0, cw, ch);
        self.list.set_clip(p);
        let scale = scale as f32;
        for (rect, content, border) in draws {
            let [x, y, w, h] = rect.map(|v| v as f32);
            let (x0, y0, x1, y1) = (x * scale, y * scale, (x + w) * scale, (y + h) * scale);
            if (content & 255) != 0 {
                self.list.rect([x0, y0, x1, y1], [0.0; 4], content, 1.0, 0.0);
            }
            if (border & 255) != 0 {
                self.list.rect([x0, y0, x1, y1], [0.0; 4], border, 1.0, scale);
            }
        }
    }
}

impl Comp {
    /// A finite animation, transition, exit or scroll inertia is in flight. Infinite loops are not motion: the recorder's
    /// "settled" test must be able to finish next to an `animate-spin`, and the clock of a window that nobody sees to stop.
    pub(crate) fn in_motion(&self) -> bool {
        self.values.finite_motion() || !self.retiring.is_empty() || self.busy.iter().any(|&i| {
            let n = &self.nodes[i as usize];
            (n.flags & LIVE) != 0 && ((n.flags & EXITING) != 0 || n.paint.is_some()
                || n.anim.as_ref().is_some_and(|b| b.chans.iter().any(|(_, c)| c.active()))
                || n.loops.as_ref().is_some_and(|l| l.iter().flatten().any(|t| t.pending)))
        })
    }
}

#[cfg(feature = "inspect")]
impl Comp {
    /// One injected mouse sample, as `platform::drain_input` handles a window's: the gesture recogniser sees it now and T1
    /// is told through the event queue (a press carries its sequence number so a veto can name it).
    fn inspect_pointer(&mut self, shared: &crate::inspect::Shared, phase: u32, x: f64, y: f64, time: f64) {
        use crate::wire::{Input, InputKind, PointerPhase};
        self.pointer = (x, y);
        shared.inject(phase, x, y);
        let kind = match phase {
            PointerPhase::Down => 17,
            PointerPhase::Up => 18,
            _ => 16,
        };
        let mut frame = 0;
        if phase == PointerPhase::Down {
            self.press = self.press.wrapping_add(1);
            frame = self.press;
        }
        self.pointer_input(&Input { kind: InputKind::Pointer, id: 0, phase, press: self.press, time, dx: x, dy: y });
        self.side.emit_wide(kind, 0, 0, frame, 0, x, y);
    }
}

const PAGE: usize = 128;
#[derive(Default, Clone)]
pub(super) struct RowPages(Vec<Option<std::sync::Arc<[Presented; PAGE]>>>);

impl RowPages {
    fn set(&mut self, slot: u32, row: Presented) {
        let index = slot as usize / PAGE;
        let offset = slot as usize % PAGE;
        if self.0.len() <= index { self.0.resize(index + 1, None); }
        let page = self.0[index].get_or_insert_with(|| std::sync::Arc::new([Presented::default(); PAGE]));
        if page[offset].words() != row.words() {
            std::sync::Arc::make_mut(page)[offset] = row;
        }
    }

    fn changes(&self, previous: &Self, mut emit: impl FnMut(u32, &Presented)) {
        for (i, page) in self.0.iter().enumerate() {
            let Some(page) = page else { continue };
            let old = previous.0.get(i).and_then(Option::as_ref);
            if old.is_some_and(|p| std::sync::Arc::ptr_eq(p, page)) { continue; }
            for (j, row) in page.iter().enumerate() {
                if old.map_or_else(Presented::default, |p| p[j]).words() != row.words() {
                    emit((i * PAGE + j) as u32, row);
                }
            }
        }
    }
}

#[test]
fn unchanged_rows_share_pages_and_dropped_changes_are_not_published() {
    let mut old = RowPages::default();
    for slot in 1..=10_000 {
        old.set(slot, Presented { id: slot, ..Default::default() });
    }
    let mut dropped = old.clone();
    dropped.set(9, Presented::default());
    let mut next = old.clone();
    for slot in 1..=10_000 {
        next.set(slot, Presented { id: slot, ..Default::default() });
    }
    next.changes(&old, |_, _| panic!("unchanged row"));
    next.set(200, Presented { id: 200, x: -0.0, ..Default::default() });
    let mut changed = Vec::new();
    next.changes(&old, |slot, row| changed.push((slot, row.x.to_bits())));
    assert_eq!(changed, [(200, (-0.0f32).to_bits())]);
    assert_eq!(old.0[0].as_ref().unwrap()[9].id, 9);
}

#[cfg(feature = "inspect")]
#[test]
fn inspect_wheel_preserves_recycled_scroller_handle() {
    use crate::{segments::NodeHandle, transport::{frame::Topology, Config, Transaction, Transport}};

    let mut t = Transport::new(Config { width: 100, height: 100, max_slots: 16, ..Config::default() }).unwrap();
    let mut c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(100, 100)));
    let mut tx = Transaction::new();
    let handle = NodeHandle::new(2, 513).unwrap();
    let id = handle.raw() as u32;
    tx.plan(Topology { handles: vec![handle], ..Default::default() });
    tx.create(id).unwrap();
    tx.set_root(id).unwrap();
    tx.set_box(id, BoxRec { w: 100., h: 100., opacity: 1., ..Default::default() }).unwrap();
    tx.scrollable(id, ScrollRec { contentW: 100., contentH: 300., ..Default::default() }).unwrap();
    t.commit(&mut tx).unwrap();
    c.frame(16.);

    c.inspect_wheel(20., 30., 0., 10.);
    let wheel = std::iter::from_fn(|| t.poll()).find(|e| e.kind == 19).unwrap();
    assert_eq!(u64::from(wheel.id) | (u64::from(wheel.high) << 32), handle.raw());
    assert_eq!((wheel.a, wheel.b), (0., 10.));
}
