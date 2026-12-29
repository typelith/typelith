//! Physical wheel streams never transfer AppKit momentum to a different target.
use super::*;

const MOMENTUM: u32 = 4;
const MOMENTUM_END: u32 = 5;
const CANCEL: u32 = 6;

const RUBBER_BAND_COEFF: f64 = 0.55;

fn rubber_band(x: f64, d: f64) -> f64 {
    RUBBER_BAND_COEFF * x * d / (d + RUBBER_BAND_COEFF * x.abs())
}

fn rubber_band_inv(y: f64, d: f64) -> f64 {
    let denom = RUBBER_BAND_COEFF * (d - y.abs());
    if denom <= 1e-6 { y.signum() * 1e6 } else { y * d / denom }
}

#[derive(Default, Clone, Copy)]
pub(super) struct Axis {
    velocity: f64,
    // Uncompressed displacement beyond either edge. Never written to a MotionValue.
    excess: f64,
    held: bool,
    frozen_by: Option<u32>,
    physical: bool,
    elastic: bool,
    momentum_bounced: bool,
}

impl Axis {
    fn moving(&self) -> bool {
        self.velocity != 0. || self.excess != 0.
    }

    fn step(&mut self, logical: f64, max: f64, friction: f64, axis_len: f64, dt: f64) -> f64 {
        if self.excess != 0. {
            self.velocity = 0.;
            if dt <= 0. { return logical; }
            let vis = rubber_band(self.excess, axis_len) * (-18. * dt).exp();
            self.excess = if vis.abs() < 0.01 { 0. } else { rubber_band_inv(vis, axis_len) };
            return logical;
        }
        let decay = libm::pow(friction, dt);
        // A WLS sample is instantaneous velocity. WheelPhase deltas instead
        // describe mean speed over a tick, so their displacement is v * dt.
        let duration = if self.physical && friction < 1. {
            (decay - 1.) / friction.ln()
        } else { dt };
        let want = logical + self.velocity * duration;
        let next = want.clamp(0., max);
        self.velocity *= decay;
        if next != want {
            if self.elastic { self.excess = want - next; }
            self.velocity = 0.;
        }
        if self.velocity.abs() < 5. { self.velocity = 0.; }
        next
    }
}

impl Node {
    pub(super) fn logical_scroll(&self, k: usize) -> f64 {
        self.clamp_axis(k, self.value(Prop::ScrollX + k as u32) - self.stretch(k))
    }

    /// A finger or a trackpad stream holds the axis, or it is still past an edge.
    pub(super) fn gripped(&self, k: usize) -> bool {
        let a = &self.scroll.as_ref().unwrap().axes[k];
        a.held || a.frozen_by.is_some() || a.excess != 0.
    }

    fn axis_len(&self, k: usize) -> f64 {
        (if k == 0 { self.fw() } else { self.fh() }).max(120.)
    }

    pub(super) fn stretch(&self, k: usize) -> f64 {
        rubber_band(self.scroll.as_ref().unwrap().axes[k].excess, self.axis_len(k))
    }
}

#[derive(Clone, Copy)]
pub(super) struct Owner {
    node: u32,
    id: u32,
    generation: u32,
    point: [f64; 2],
    /// The first movement, which chose the scroller; zero until there is one.
    delta: [f64; 2],
}

#[derive(Default, Clone, Copy)]
pub(super) enum WheelStream {
    #[default]
    Idle,
    Direct(Owner),
    Momentum(Owner),
    /// The UI scrolls, or not: it gets the whole stream, its end included
    Ui,
    SuppressedUntilEnd,
}

impl WheelStream {
    fn owner(self) -> Option<Owner> {
        match self {
            Self::Direct(o) | Self::Momentum(o) => Some(o),
            _ => None,
        }
    }
}

/// What T0 did with a native wheel sample. One meaning per variant, no Option rewrite in the bridge.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum WheelDisposition {
    /// Scrolled on T0, or deliberately swallowed (suppressed momentum, cancel).
    Consumed,
    /// The UI gets the sample; the full UI handle of the scroller T0 already moved, 0 when none.
    ForwardToUi(u64),
}

enum WheelRoute {
    Scroller(u32),
    Blocked,
    Miss,
    /// A wheel listener is on the path: the UI decides first.
    Ask,
}

impl Comp {
    /// The nearest scroller from `n` up that can still move the way `delta` mainly goes: a table that scrolls sideways leaves
    /// a vertical wheel to the page, and a list at its end hands it on. The nearest of all when none can.
    fn wheel_scroller(&self, mut n: u32, delta: [f64; 2]) -> u32 {
        let k = usize::from(delta[1].abs() >= delta[0].abs());
        let mut nearest = 0;
        while n != 0 {
            let node = &self.nodes[n as usize];
            if let (true, Some(s)) = (node.flags & SCROLL != 0, &node.scroll) {
                let max = node.clamp_axis(k, f64::MAX);
                let at = self.raw_scroll(n, k);
                let room = if delta[k] > 0. { at < max - 0.5 } else { at > 0.5 };
                if delta == [0.; 2] || (max > 0. && room) || ScrollFlag::overscroll(s.lock, k) != 0 { return n; }
                if nearest == 0 { nearest = n; }
            }
            n = node.parent;
        }
        nearest
    }

    fn wheel_route(&self, x: f64, y: f64, delta: [f64; 2]) -> WheelRoute {
        if self.root == 0 { return WheelRoute::Miss; }
        let hit = self.gesture_hit(self.root, x * self.scale, y * self.scale, 0);
        let mut n = hit;
        while n != 0 {
            let node = &self.nodes[n as usize];
            // onWheel anywhere on the path may prevent the scroll, also above the scroller (the event bubbles).
            if node.flags & WHEEL != 0 {
                return WheelRoute::Ask;
            }
            n = node.parent;
        }
        let scroller = self.wheel_scroller(hit, delta);
        if scroller != 0 { WheelRoute::Scroller(scroller) }
        else if hit == 0 || hit == self.root { WheelRoute::Miss } else { WheelRoute::Blocked }
    }

    /// Discrete ticks are optimistic. The UI may prevent or retarget them.
    pub fn wheel_at(&mut self, x: f64, y: f64, dx: f64, dy: f64) -> u32 {
        let WheelRoute::Scroller(n) = self.wheel_route(x, y, [dx, dy]) else { return 0 };
        let id = self.nodes[n as usize].id;
        self.input(&Input { kind: InputKind::Wheel, id, phase: WheelPhase::Discrete, time: self.now, dx, dy, ..Input::default() });
        id
    }

    // Called on unmap, disable and binding changes before the slot can be reused.
    pub(super) fn invalidate_scroll(&mut self, n: u32) {
        if self.wheel.owner().is_some_and(|o| o.node == n) {
            self.wheel = WheelStream::SuppressedUntilEnd;
        }
        if self.nodes[n as usize].flags & SCROLL == 0 { return; }
        for prop in [Prop::ScrollX, Prop::ScrollY] {
            let vid = self.values.bound_vid(n, prop);
            if matches!(self.values.writer(vid), Some(Writer::User { source, .. }) if source == n) {
                self.values.stop(vid);
                self.values.user_release(vid, n);
            }
        }
        let node = &mut self.nodes[n as usize];
        node.scroll.as_mut().unwrap().axes = Default::default();
        node.clamp_scroll(&mut self.anim_pool);
    }

    /// Whether the stream of `o` still gets to its scroller: it is under the point, with no listener and nothing in the way.
    /// Which scroller a new stream would take does not matter: this one may be at its end by now.
    fn wheel_reaches(&self, o: Owner) -> bool {
        let mut n = self.gesture_hit(self.root, o.point[0] * self.scale, o.point[1] * self.scale, 0);
        let mut found = false;
        while n != 0 {
            if self.nodes[n as usize].flags & WHEEL != 0 { return false; }
            found |= n == o.node;
            n = self.nodes[n as usize].parent;
        }
        found
    }

    pub(super) fn validate_wheel(&mut self) {
        let Some(o) = self.wheel.owner() else { return };
        if self.lookup(o.id) != o.node || self.node_high.get(&o.node).copied().unwrap_or(0) != o.generation {
            self.wheel = WheelStream::SuppressedUntilEnd;
        } else if !self.wheel_reaches(o) {
            self.invalidate_scroll(o.node);
        }
    }

    /// AppKit supplies its own decaying deltas, so there is no second local fling. A stream that missed
    /// every T0 scroller goes to the UI whole (end included); suppressed momentum never does.
    pub(crate) fn native_wheel(&mut self, x: f64, y: f64, dx: f64, dy: f64, phase: u32) -> WheelDisposition {
        if phase == WheelPhase::Discrete {
            let id = self.wheel_at(x, y, dx, dy);
            return WheelDisposition::ForwardToUi(self.node_handle(id));
        }
        if phase == CANCEL {
            if let Some(o) = self.wheel.owner() { self.invalidate_scroll(o.node); }
            return match std::mem::take(&mut self.wheel) {
                WheelStream::Ui => WheelDisposition::ForwardToUi(0),
                _ => WheelDisposition::Consumed,
            };
        }
        // Fingers can land before they move: the first movement chooses the scroller.
        let undecided = [dx, dy] != [0.; 2] && self.wheel.owner().is_some_and(|o| o.delta == [0.; 2]);
        if phase == WheelPhase::Begin || (phase == WheelPhase::Update && (matches!(self.wheel, WheelStream::Idle) || undecided)) {
            if let Some(o) = self.wheel.owner() { self.invalidate_scroll(o.node); }
            self.wheel = match self.wheel_route(x, y, [dx, dy]) {
                WheelRoute::Scroller(node) => WheelStream::Direct(Owner {
                    node, id: self.nodes[node as usize].id,
                    generation: self.node_high.get(&node).copied().unwrap_or(0), point: [x, y], delta: [dx, dy],
                }),
                WheelRoute::Blocked => WheelStream::SuppressedUntilEnd,
                WheelRoute::Miss | WheelRoute::Ask => WheelStream::Ui,
            };
        }
        if matches!(self.wheel, WheelStream::Ui) {
            if phase == WheelPhase::End || phase == MOMENTUM_END { self.wheel = WheelStream::Idle; }
            return WheelDisposition::ForwardToUi(0);
        }
        if let Some(mut o) = self.wheel.owner() {
            o.point = [x, y];
            self.wheel = if phase == MOMENTUM || phase == MOMENTUM_END {
                WheelStream::Momentum(o)
            } else { WheelStream::Direct(o) };
            self.validate_wheel();
        }
        let owner = self.wheel.owner();
        if let Some(o) = owner {
            let step = match phase {
                WheelPhase::End | MOMENTUM_END => WheelPhase::End,
                _ => phase,
            };
            self.scroll_input(o.node, [dx, dy], step, self.now, Some([0.; 2]));
        }
        let suppressed = matches!(self.wheel, WheelStream::SuppressedUntilEnd);
        if phase == MOMENTUM_END { self.wheel = WheelStream::Idle; }
        if owner.is_none() && !suppressed && (dx != 0.0 || dy != 0.0) {
            WheelDisposition::ForwardToUi(0)
        } else {
            WheelDisposition::Consumed
        }
    }

    pub(super) fn input(&mut self, e: &Input) {
        if e.kind == InputKind::Pointer {
            if e.phase & PointerFlag::Touch != 0 {
                let detail = crate::wire::PointerDetail { pointer: e.id, device: 1, ..Default::default() };
                self.touch_sample(e, e.id == 0, detail);
            } else {
                self.pointer_input(e);
            }
        } else if e.kind == InputKind::Wheel {
            let mut n = self.lookup(e.id);
            // A trackpad stream stays with the scroller it started on.
            let mut held = if matches!(e.phase, WheelPhase::Update | WheelPhase::End | CANCEL) { n } else { 0 };
            while held != 0 && !self.nodes[held as usize].scroll.as_ref().is_some_and(|s| s.axes.iter().any(|a| a.held)) {
                held = self.nodes[held as usize].parent;
            }
            if n != 0 { n = if held != 0 { held } else { self.wheel_scroller(n, [e.dx, e.dy]) }; }
            if n != 0 && self.nodes[n as usize].flags & SCROLL != 0 {
                self.scroll_input(n, [e.dx, e.dy], if e.phase == CANCEL { WheelPhase::Update } else { e.phase }, e.time, None);
            }
            if e.phase == WheelPhase::End || e.phase == CANCEL { self.let_go(e); }
        }
    }

    /// The end of a stream from the UI ends it for every scroller it has moved: the pointer may be elsewhere by now, over none of them.
    /// A canceled one leaves no speed.
    fn let_go(&mut self, e: &Input) {
        for k in 0..self.busy.len() {
            let n = self.busy[k];
            let Some(s) = &mut self.nodes[n as usize].scroll else { continue };
            if !s.axes.iter().any(|a| a.held && !a.physical) { continue; }
            if e.phase == CANCEL { s.axes.iter_mut().for_each(|a| a.velocity = 0.); }
            self.scroll_input(n, [0.; 2], WheelPhase::End, e.time, None);
        }
    }

    pub(super) fn touch_wheel(&mut self, n: u32, dx: f64, dy: f64, phase: u32, time: f64, release: Option<[f64; 2]>) {
        self.scroll_input(n, [dx, dy], phase, time, Some(release.unwrap_or_default()));
    }

    pub(super) fn raw_scroll(&self, n: u32, k: usize) -> f64 {
        let node = &self.nodes[n as usize];
        let vid = self.values.bound_vid(n, Prop::ScrollX + k as u32);
        let pos = self.values.value(vid).unwrap_or_else(|| node.logical_scroll(k));
        node.clamp_axis(k, pos) + node.scroll.as_ref().unwrap().axes[k].excess
    }

    /// Capture deceleration, smooth scrolling or bounce at its visible position.
    pub(super) fn stop_scroll(&mut self, n: u32, pointer: u32) -> bool {
        let mut stopped = false;
        for k in 0..2 {
            let prop = Prop::ScrollX + k as u32;
            let vid = self.values.bound_vid(n, prop);
            let owner = match self.values.writer(vid) {
                Some(Writer::User { held: true, .. }) => continue,
                Some(Writer::User { source, .. }) if self.values.bound_vid(source, prop) == vid => source,
                _ => n,
            };
            if self.values.is_animating(vid) {
                self.values.stop(vid);
                stopped = true;
            }
            let node = &mut self.nodes[owner as usize];
            if node.active(prop) {
                node.rest(&mut self.anim_pool, prop, node.value(prop));
                stopped = true;
            }
            if let Some(s) = &mut node.scroll {
                let a = &mut s.axes[k];
                if !a.held && a.moving() {
                    if vid != 0 { self.values.stop(vid); }
                    a.velocity = 0.;
                    a.frozen_by = (a.excess != 0.).then_some(pointer);
                    stopped = true;
                }
            }
        }
        stopped
    }

    pub(super) fn release_stopped_scroll(&mut self, pointer: u32) {
        for &n in &self.busy {
            if let Some(s) = &mut self.nodes[n as usize].scroll {
                for a in &mut s.axes {
                    if a.frozen_by == Some(pointer) { a.frozen_by = None; }
                }
            }
        }
    }

    fn scroll_input(&mut self, n: u32, delta: [f64; 2], phase: u32, time: f64, physical: Option<[f64; 2]>) {
        let node = &mut self.nodes[n as usize];
        let s = node.scroll.as_mut().unwrap();
        s.manual = true;
        let elapsed = time - s.last_wheel;
        s.last_wheel = time;
        for (k, d) in delta.into_iter().enumerate() {
            let prop = Prop::ScrollX + k as u32;
            let vid = self.values.bound_vid(n, prop);
            let max = node.clamp_axis(k, f64::MAX);
            let mut a = node.scroll.as_ref().unwrap().axes[k];
            if phase == WheelPhase::Begin {
                a.velocity = 0.;
                a.frozen_by = None;
                a.momentum_bounced = false;
            }
            let was_held = a.held;
            if d.is_finite() && d != 0. && max > 0. {
                let cur = self.values.value(vid).unwrap_or_else(|| node.logical_scroll(k)).clamp(0., max);
                if phase == WheelPhase::Discrete {
                    if vid == 0 {
                        let mut c = node.chan(prop);
                        let target = (c.target + d).clamp(0., max);
                        c.velocity = 0.;
                        c.kind = MotionKind::None;
                        c.start(target, &self.wheel_motion);
                        node.put(&mut self.anim_pool, prop, c);
                    } else {
                        let base = self.values.user_target(vid, n).unwrap_or(cur).clamp(0., max);
                        if !self.values.user_begin(vid, n) { continue; }
                        self.values.user_write(vid, n, cur);
                        self.values.user_animate(vid, n, (base + d).clamp(0., max), &self.wheel_motion);
                        self.values.user_release(vid, n);
                    }
                    node.scroll.as_mut().unwrap().axes[k] = Axis::default();
                    continue;
                }
                if phase == MOMENTUM {
                    if vid != 0 {
                        match self.values.writer(vid) {
                            Some(Writer::User { source, held: false }) if source == n => {}
                            Some(Writer::User { source, held: true }) if source == n => {
                                self.values.user_release(vid, n);
                            }
                            None => {
                                if !self.values.user_begin(vid, n) { continue; }
                                self.values.user_release(vid, n);
                            }
                            _ => continue,
                        }
                    }
                    a.held = false;
                    a.physical = true;
                    a.elastic = ScrollFlag::overscroll(node.scroll.as_ref().unwrap().lock, k) != 2;
                    let outward = (a.excess < 0. && d < 0.)
                        || (a.excess > 0. && d > 0.)
                        || (a.excess == 0. && ((cur <= 0. && d < 0.) || (cur >= max && d > 0.)));
                    if a.momentum_bounced && outward {
                        node.scroll.as_mut().unwrap().axes[k] = a;
                        continue;
                    }
                    if a.excess != 0. && a.excess * d > 0. {
                        a.momentum_bounced = true;
                        node.scroll.as_mut().unwrap().axes[k] = a;
                        continue;
                    }
                    if !outward {
                        a.momentum_bounced = false;
                    }
                    let raw = cur + a.excess + d;
                    let logical = raw.clamp(0., max);
                    if raw != logical {
                        a.momentum_bounced = true;
                        let cap = 0.5 * node.axis_len(k);
                        a.excess = if a.elastic { (raw - logical).clamp(-cap, cap) } else { 0. };
                    } else {
                        a.excess = 0.;
                    }
                    node.scroll.as_mut().unwrap().axes[k] = a;
                    if vid != 0 {
                        self.values.user_write(vid, n, logical);
                    } else {
                        node.rest(&mut self.anim_pool, prop, logical + node.stretch(k));
                    }
                    continue;
                }
                if vid != 0 && !was_held && !self.values.user_begin(vid, n) { continue; }
                let raw = cur + a.excess + d;
                let logical = raw.clamp(0., max);
                a.held = true;
                a.momentum_bounced = false;
                a.physical = physical.is_some();
                a.elastic = a.physical && ScrollFlag::overscroll(node.scroll.as_ref().unwrap().lock, k) != 2;
                a.excess = if a.elastic { raw - logical } else { 0. };
                if physical.is_none() && phase != WheelPhase::Begin && was_held && elapsed > 0. {
                    a.velocity = 0.8 * (d * 1000. / elapsed) + 0.2 * a.velocity;
                }
                node.scroll.as_mut().unwrap().axes[k] = a;
                if vid != 0 {
                    self.values.user_write(vid, n, logical);
                } else {
                    node.rest(&mut self.anim_pool, prop, logical + node.stretch(k));
                }
            }
            if phase == WheelPhase::End {
                if let Some(v) = physical {
                    a.velocity = if a.held && v[k].is_finite() { v[k] } else { 0. };
                }
                a.held = false;
                a.momentum_bounced = false;
                self.values.user_release(vid, n);
            }
            node.scroll.as_mut().unwrap().axes[k] = a;
        }
    }

    /// Advance once before derived values are evaluated. Both bound and plain
    /// axes use the same state and integrator, differing only at publication.
    pub(super) fn scroll_writers(&mut self, dt: f64) {
        self.busy.sort_unstable();
        self.busy.dedup();
        for &n in &self.busy {
            let node = &mut self.nodes[n as usize];
            if node.flags & (LIVE | SCROLL | EXITING) != LIVE | SCROLL { continue; }
            for k in 0..2 {
                let s = node.scroll.as_ref().unwrap();
                let mut a = s.axes[k];
                if a.held || a.frozen_by.is_some() || !a.moving() { continue; }
                let prop = Prop::ScrollX + k as u32;
                let vid = self.values.bound_vid(n, prop);
                if vid != 0 && self.values.writer(vid) != Some(Writer::User { source: n, held: false }) {
                    continue;
                }
                let cur = self.values.value(vid).unwrap_or_else(|| node.logical_scroll(k));
                let len = node.axis_len(k);
                let next = a.step(node.clamp_axis(k, cur), node.clamp_axis(k, f64::MAX), s.friction.min(1.), len, dt);
                node.scroll.as_mut().unwrap().axes[k] = a;
                if vid != 0 {
                    self.values.user_drive(vid, n, next, a.velocity);
                } else {
                    node.rest(&mut self.anim_pool, prop, next + node.stretch(k));
                }
            }
        }
    }

    // ───────── Animation ─────────

    /// Advance animations, scroll momentum and exits: only the nodes on busy (by node number, so events come in the order of a scan over all nodes).
    pub(super) fn advance(&mut self, dt: f64) -> bool {
        let mut stepped = false;
        let mut busy = core::mem::take(&mut self.busy);
        let mut keep = 0;
        for k in 0..busy.len() {
            let i = busy[k] as usize;
            let f = self.nodes[i].flags;
            if (f & LIVE) == 0 || (f & BUSY) == 0 {
                continue;
            }
            let exiting = (f & EXITING) != 0;
            if self.nodes[i].paint.is_some() {
                stepped = true;
                let ended = self.nodes[i].step_paint(dt);
                if ended != 0 && !exiting {
                    let id = self.nodes[i].id;
                    for g in 0..COLOR_GROUPS {
                        if (ended & (1 << g)) != 0 {
                            self.emit(CompositorEventKind::AnimationEnd, id, (ColorSlot::EndBase + g) as f64, 0.0);
                        }
                    }
                }
            }
            if let Some(mut b) = self.nodes[i].anim.take() {
                let id = self.nodes[i].id;
                for (p, c) in b.chans.iter_mut() {
                    if !c.active() {
                        continue;
                    }
                    stepped = true;
                    if c.step(dt) && !exiting && *p != Prop::ClipW && *p != Prop::ClipH {
                        self.emit(CompositorEventKind::AnimationEnd, id, *p as f64, 0.0);
                    }
                }
                // Write the values of arrived channels back to the node (those f32 cannot hold stay).
                let node = &mut self.nodes[i];
                b.chans.retain(|(p, c)| c.active() || !node.store_rest(*p, c.value));
                if b.chans.is_empty() {
                    self.anim_pool.push(b);
                } else {
                    node.anim = Some(b);
                }
            }
            if (self.nodes[i].flags & KEYS) != 0 {
                stepped = true;
                self.check_keys(i, exiting);
            }
            let node = &self.nodes[i];
            if (node.flags & SCROLL) != 0 {
                let sx = node.value(Prop::ScrollX);
                let sy = node.value(Prop::ScrollY);
                let s = node.scroll.as_ref().unwrap();
                if sx as f32 != s.prev_x || sy as f32 != s.prev_y {
                    stepped = true;
                }
                // Quiet: containers that only read in synced scrolling send no event; TS watches the position through the value's subscribe.
                if (sx as f32 != s.prev_x || sy as f32 != s.prev_y) && (s.lock & ScrollFlag::Quiet) == 0 {
                    self.emit(CompositorEventKind::Scroll, node.id, sx, sy);
                }
            }
            if exiting && !self.nodes[i].exit_running() {
                stepped = true;
                self.finish_exit(i as u32);
                continue;
            }
            let node = &mut self.nodes[i];
            if node.needs_busy() {
                busy[keep] = i as u32;
                keep += 1;
            } else {
                node.flags &= !BUSY;
            }
        }
        busy.truncate(keep);
        self.busy = busy;
        stepped
    }
}
