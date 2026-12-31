use super::*;

impl Comp {
    /// One pointer sample goes to gesture recognition. On press, find the candidates under the pointer in presented geometry (innermost first: groups with gestures bound; for touch also scrollable
    /// containers). The recognizer writes values and emits start / end events and the wheel phases of touch drag scrolling.
    pub(crate) fn pointer_input(&mut self, e: &Input) {
        let phase = e.phase & 0xff;
        let touch = (e.phase & PointerFlag::Touch) != 0;
        let (x, y) = (e.dx, e.dy);
        match phase {
            PointerPhase::Down => {
                if !self.gestures.has_binds() && !touch {
                    return;
                }
                let cands = self.gesture_cands(x, y, touch);
                if touch {
                    let stopped = cands.iter().find_map(|c| match *c {
                        Cand::Scroll { node, .. } => Some(node),
                        _ => None,
                    }).is_some_and(|n| self.stop_scroll(n, e.id));
                    self.gestures.down(&mut self.values, e.id, e.press, x, y, e.time, cands);
                    self.refresh_scroll_ranges();
                    if stopped { self.gestures.suppress_tap(e.id); }
                } else {
                    self.gestures.mouse_down(&mut self.values, e.id, e.press, x, y, e.time, cands);
                }
            }
            PointerPhase::Move => {
                if self.gestures.idle() {
                    return;
                }
                if touch { self.refresh_scroll_ranges(); }
                self.gestures.moved(&mut self.values, e.id, x, y, e.time);
            }
            PointerPhase::Up | PointerPhase::Cancel => {
                if self.gestures.idle() {
                    return;
                }
                if touch { self.refresh_scroll_ranges(); }
                self.gestures.up(&mut self.values, e.id, x, y, e.time, phase == PointerPhase::Cancel);
            }
            _ => return,
        }
        self.flush_gestures();
        if touch && matches!(phase, PointerPhase::Up | PointerPhase::Cancel) {
            self.release_stopped_scroll(e.id);
        }
    }

    fn refresh_scroll_ranges(&mut self) {
        for node in self.gestures.scroll_nodes() {
            if self.nodes[node as usize].flags & (LIVE | SCROLL | EXITING) != (LIVE | SCROLL) { continue; }
            let max = [0, 1].map(|k| self.nodes[node as usize].clamp_axis(k, f64::MAX));
            let flags = self.nodes[node as usize].scroll.as_ref().unwrap().lock;
            self.gestures.scroll_range(node, [0, 1].map(|k| self.raw_scroll(node, k)), max, flags);
        }
    }

    /// A trackpad magnify / rotate sample (lith_platform_gesture). True: a pinch binding under the pointer took
    /// it and T0 wrote the value; false: the UI gets it (callback pinch, `gesture*` events).
    #[cfg_attr(not(lapis_window), allow(dead_code))]
    pub(crate) fn trackpad_gesture(&mut self, kind: u32, phase: u32, delta: f64, x: f64, y: f64) -> bool {
        let cands = if phase == crate::gesture::TRACKPAD_BEGIN && self.gestures.has_binds() { self.gesture_cands(x, y, false) } else { Vec::new() };
        let taken = self.gestures.trackpad(&mut self.values, kind, phase, delta, &cands);
        if taken { self.dirty = true; }
        taken
    }

    // Touch delivery and recognition use one ordered stream, even when
    // Down, a winning Move and Up arrive in the same compositor frame.
    /// `detail` carries the sample (pressure, radius, buttons, modifiers, pointer, device) to the UI's PointerEvent.
    pub(crate) fn touch_sample(&mut self, e: &Input, primary: bool, detail: crate::wire::PointerDetail) {
        let phase = e.phase & 255;
        let flags = 0x10000 | detail.device | if primary { 256 } else { 0 };
        if phase == PointerPhase::Down {
            self.pointer_devices.insert(e.id, detail.device);
            self.side.emit_detail(lapis_host::IN_DOWN, e.id, 0, e.press, flags, e.dx, e.dy, detail);
        }
        self.pointer_input(e);
        let kind = match phase {
            PointerPhase::Move => 16,
            PointerPhase::Up => 18,
            // Physical Cancel is emitted by lose_tap, exactly once.
            _ => {
                if phase == PointerPhase::Cancel { self.pointer_devices.remove(&e.id); }
                return;
            }
        };
        self.side.emit_detail(kind, e.id, 0, e.press, flags, e.dx, e.dy, detail);
        if phase == PointerPhase::Up { self.pointer_devices.remove(&e.id); }
    }

    /// The pointer driving node `node`'s gesture and its device (a mouse when no contact drives it).
    fn gesture_pointer(&self, node: u32) -> crate::wire::PointerDetail {
        let pointer = self.gestures.pointer_of(node).unwrap_or(0);
        let device = self.pointer_devices.get(&pointer).copied().unwrap_or(0);
        crate::wire::PointerDetail { pointer, device, ..Default::default() }
    }

    /// What the recognizer asked for: start / end events (frame = GestureKind, plus 256 on cancel) and touch drag scrolling.
    pub(super) fn flush_gestures(&mut self) {
        for o in std::mem::take(&mut self.gestures.out) {
            match o {
                GestureOut::TapCancel { pointer, press } => {
                    self.side.emit(CompositorEventKind::PointerCancel, pointer, press, 0, 0., 0.);
                }
                GestureOut::Start { node, kind, a, b } => {
                    #[cfg(target_vendor = "apple")]
                    if self.gestures.binding(node, kind).is_some_and(|b| b.flags & GestureFlag::HapticOnStart != 0) {
                        if let Some(window) = self.effect_window.upgrade() {
                            use lapis_host::apple_window::{Producer, SurfaceEffect};
                            window.effect(Producer::Render, SurfaceEffect::Haptic { style: 1, anchor: 0 });
                        }
                    }
                    let id = self.nodes[node as usize].id;
                    let pointer = self.gesture_pointer(node);
                    self.gesture_pointers.insert(node, pointer);
                    self.side.emit_detail(CompositorEventKind::GestureStart, id, self.node_high.get(&self.lookup(id)).copied().unwrap_or(0), kind, self.applied_seq as u32, a, b, pointer);
                }
                GestureOut::End { node, kind, a, b, cancelled } => {
                    let id = self.nodes[node as usize].id;
                    let pointer = self.gesture_pointers.remove(&node).unwrap_or_else(|| self.gesture_pointer(node));
                    self.side.emit_detail(CompositorEventKind::GestureEnd, id, self.node_high.get(&self.lookup(id)).copied().unwrap_or(0), kind | if cancelled { 256 } else { 0 }, self.applied_seq as u32, a, b, pointer);
                }
                GestureOut::Wheel { node, dx, dy, phase, time, release } => {
                    if (self.nodes[node as usize].flags & (LIVE | SCROLL)) == (LIVE | SCROLL) {
                        self.touch_wheel(node, dx, dy, phase, time, release);
                    }
                }
            }
        }
    }

    /// Gesture candidates under a point: along the ancestor chain of the deepest, topmost node up to the root, groups with gestures bound and (for touch) scrollable containers.
    pub(super) fn gesture_cands(&self, x: f64, y: f64, touch: bool) -> Vec<crate::gesture::Cand> {
        let mut out = Vec::new();
        if self.root == 0 {
            return out;
        }
        let mut n = self.gesture_hit(self.root, x * self.scale, y * self.scale, 0);
        let mut depth = 0;
        while n != 0 && depth < 512 {
            let kinds = self.gestures.kinds(n);
            if kinds & 1 != 0 {
                out.push(Cand::Drag(n));
            }
            if kinds & 2 != 0 {
                out.push(Cand::Pinch(n));
            }
            let node = &self.nodes[n as usize];
            if touch && (node.flags & SCROLL) != 0 {
                let lock = node.scroll.as_ref().map_or(0, |s| s.lock);
                let mut axes = 0;
                if (lock & ScrollFlag::LockX) == 0 && (node.clamp_axis(0, f64::MAX) > 0.0 || ScrollFlag::overscroll(lock, 0) != 0) {
                    axes |= 1;
                }
                if (lock & ScrollFlag::LockY) == 0 && (node.clamp_axis(1, f64::MAX) > 0.0 || ScrollFlag::overscroll(lock, 1) != 0) {
                    axes |= 2;
                }
                if axes != 0 {
                    out.push(Cand::Scroll { node: n, axes });
                }
            }
            n = node.parent;
            depth += 1;
        }
        out
    }

    /// The deepest, topmost node (later-painted wins within a level) at (x, y) (device pixels) in presented geometry: its own box contains the point, or its subtree does. Scroll containers and clipping groups
    /// hit their subtree only inside their own box (fixed descendants are not clipped by them). Exiting groups do not count.
    pub(super) fn gesture_hit(&self, n: u32, x: f64, y: f64, depth: u32) -> u32 {
        self.with_project_cache(|| self.hit_below(n, x, y, depth, false))
    }

    fn inner_clip_hit(&self, n: u32, b: [f64; 6], px: f32, py: f32) -> bool {
        let node = &self.nodes[n as usize];
        let sides = node.borders();
        let raw_r = node.radii();
        if sides == [0.0; 4] && !any_round(&raw_r) {
            return true;
        }
        let (nkx, nky) = (b[4] as f32, b[5] as f32);
        let k = crate::num::pixel::fmin(nkx.abs(), nky.abs());
        let (mut x0, mut x1) = (b[0] as f32, (b[0] + b[2]) as f32);
        let (mut y0, mut y1) = (b[1] as f32, (b[1] + b[3]) as f32);
        if x0 > x1 {
            std::mem::swap(&mut x0, &mut x1);
        }
        if y0 > y1 {
            std::mem::swap(&mut y0, &mut y1);
        }
        let snap = self.snap;
        if snap {
            x0 = snap::edge(x0);
            y0 = snap::edge(y0);
            x1 = snap::edge(x1);
            y1 = snap::edge(y1);
        }
        let bw = |w: f32| if snap { snap::border(w) } else { w };
        let borders = sides.map(|v| if v > 0.0 { bw(v * k) } else { 0.0 });
        let full_w = if node.active(Prop::ClipW) { node.value(Prop::ClipW).max(0.0) as f32 } else { node.w };
        let full_h = if node.active(Prop::ClipH) { node.value(Prop::ClipH).max(0.0) as f32 } else { node.h };
        let _ = full_w;
        let full_dev_h = (full_h * nky.abs()).max(y1 - y0);
        crate::scene::inner_clip_contains([x0, y0, x1, y1], full_dev_h, raw_r.map(|v| v * k), borders, px, py)
    }

    /// `clipped`: (x, y) is outside a box around `n` that clips, so that only fixed nodes are there.
    fn hit_below(&self, n: u32, x: f64, y: f64, depth: u32, clipped: bool) -> u32 {
        let node = &self.nodes[n as usize];
        if depth > 512 || (node.flags & (LIVE | HAS_BOX)) != (LIVE | HAS_BOX) || (node.flags & (EXITING | INERT)) != 0 {
            return 0;
        }
        let b = self.screen_box(n, 0).map(f64::from);
        let clipped = clipped && node.flags & FIXED == 0;
        // `screen_box` has the scales (negative: mirrored); a rotation is taken off the point, for this node and below
        let degrees = node.add_loop(Prop::Rotate, self.now) as f64;
        let [x, y] = crate::anchor::untransform([x, y], [b[0] + b[2] / 2.0, b[1] + b[3] / 2.0], [1.0; 2], degrees).unwrap_or([x, y]);
        let within = |v: f64, at: f64, length: f64| v >= at + length.min(0.0) && v < at + length.max(0.0);
        let inside = !clipped && within(x, b[0], b[2]) && within(y, b[1], b[3]);
        let clips = node.flags & (CLIP | SCROLL) != 0 || node.active(Prop::ClipW) || node.active(Prop::ClipH);
        let clipped_below = clipped || (clips && (!inside || !self.inner_clip_hit(n, b, x as f32, y as f32)));
        if !inside && (node.first == 0 || clipped_below && !self.holds_fixed(n)) {
            return 0;
        }
        // screen_box includes the device and ancestor scales. Path matrices
        // map into local layout points, including SVG group transforms.
        let local = || [((x - b[0]) / b[4]) as f32, ((y - b[1]) / b[5]) as f32];
        if node.clip_path.as_ref().is_some_and(|clip| !clip.contains(local())) {
            return 0;
        }
        let mut best = 0;
        if !clipped_below || self.holds_fixed(n) {
            let mut c = node.first;
            while c != 0 {
                let t = self.hit_below(c, x, y, depth + 1, clipped_below);
                if t != 0 {
                    best = t;
                }
                c = self.nodes[c as usize].next;
            }
        }
        if best == 0 && inside && node.flags & HIT_THROUGH == 0
            && node.path.as_ref().is_none_or(|path| path.contains(local())) {
            return n;
        }
        best
    }

}
