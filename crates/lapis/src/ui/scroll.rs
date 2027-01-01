//! Scroll requests are resolved after layout. Pending reads are generation keyed;
//! they last until a presented frame has the scroll, then reads are of that frame.
use super::{
    hit_test::{clamp_scroll, max_scroll},
    motion_params,
    scene::{Command, group_id, reveal},
    tree::Ui,
};
use crate::{
    transport::Transport,
    wire::{AnimFlag, AnimateRec, Motion, Prop},
};
use std::{collections::HashMap, sync::Arc};
#[derive(Clone)]
struct Request {
    handle: i64,
    into_view: bool,
    /// a `scrollBy`: the next one steps from its target
    relative: bool,
    /// The content moved by `target`: added to wherever the axis is when the scene arrives, which may be further than was read here.
    shift: bool,
    axes: u32,
    target: [f64; 2],
    align: [u32; 2],
    smooth: bool,
}
/// Among the axes of `scroll_to`: see `Request::shift`.
const SHIFT: u32 = 4;
/// Boxes are kept in scroll-content coordinates, with generation-tagged handles.
/// Selection happens at the next submission using the *current* presented scroll,
/// so wheel scrolling between layouts does not pin the previously visible row.
#[derive(Clone)]
struct AnchorBox {
    handle: i64,
    rect: [f64; 4],
}
#[derive(Clone)]
struct LayoutSnapshot {
    max: [f64; 2],
    viewport: [f64; 2],
    boxes: Vec<AnchorBox>,
}
/// The value bound on a scroll container. scrollTo / scrollIntoView on a bound axis become writes to the value (synced containers move together);
/// quiet: only a reader and TS does not watch its scroll events (no onScroll), so Scrollable carries ScrollFlag.Quiet
#[derive(Clone, Copy, Default)]
struct Binding {
    vids: [u32; 2],
    quiet: bool,
}
#[derive(Clone, Default)]
pub struct ScrollState {
    requests: Vec<Request>,
    pending: HashMap<i64, [Option<f64>; 2]>,
    /// The offsets last sent, each with the transaction that carries it: the position until a presented frame has it.
    sent: HashMap<i64, [Option<(f64, u64)>; 2]>,
    anchors: Arc<HashMap<i64, LayoutSnapshot>>,
    bound: HashMap<i64, Binding>,
}
fn is_scroller(ui: &Ui, h: i64) -> bool {
    ui.valid(h) && ui.kind(h) != 4 && ui.style(h).overflow_y == 1
}
pub(crate) fn viewport(ui: &Ui, h: i64, k: usize, transport: Option<&Transport>) -> f64 {
    let size = ui.node_box(h)[k + 2];
    if k == 1 && ui.avoidance(ui.index(h)) == super::environment::Avoidance::Scroll {
        if let Some(r) = transport.and_then(|t| t.presented_node(h))
            .filter(|r| r.flags & 1 != 0 && r.scaleY > 0.) {
            return f64::from(r.h / r.scaleY).clamp(0., size);
        }
    }
    size
}
pub(crate) fn limit(ui: &Ui, h: i64, k: usize, transport: Option<&Transport>) -> f64 {
    max_scroll(
        ui.extent(h)[k],
        viewport(ui, h, k, transport),
        ui.style(h).overflow_x as u32 & (1 << k) != 0,
    )
}
impl ScrollState {

    /// Compare the last submitted layout with this layout. Explicit scroll requests
    /// win; compensation is an immediate scroll command in the same transaction.
    /// auto=0 preserves a visible row, none=1 excludes the subtree, end=2 also pins
    /// initial content / append while already at the end (within half a pixel).
    pub fn anchor_layout(
        &mut self,
        ui: &Ui,
        root: i64,
        transport: Option<&Transport>,
    ) {
        let mut next = HashMap::new();
        if !ui.valid(root) {
            if !self.anchors.is_empty() { self.anchors = Arc::default(); }
            return;
        }
        let mut stack = vec![root];
        while let Some(h) = stack.pop() {
            let style = ui.style(h);
            if style.display == 2 || style.overflow_anchor == 1 {
                continue;
            }
            let mut child = ui.first_child(h);
            while child != 0 {
                stack.push(child);
                child = ui.next_sibling(child);
            }
            if !is_scroller(ui, h) {
                continue;
            }
            let current = snapshot(ui, h, transport);
            let old = self.anchors.get(&h);
            // `scrollIntoView` moves the containers around its target only. The target may be gone since it was asked for.
            let explicit = self.requests.iter().any(|r| if r.into_view {
                ui.valid(r.handle) && std::iter::successors(Some(ui.parent(r.handle)), |&p| (p != 0).then(|| ui.parent(p))).any(|p| p == h)
            } else {
                r.handle == h
            });
            if !explicit {
                let before = [self.current(h, 0, transport), self.current(h, 1, transport)];
                let mut target = before;
                let mut axes = 0;
                for k in 0..2 {
                    // Like browsers (Chromium; Firefox 75, bug 1615955), an axis at scroll offset 0 is not anchored:
                    // zero is a stable, observable position (pull-to-refresh, lists that start at the top).
                    let delta = if before[k].abs() < 0.000001 { None } else { old.and_then(|old| anchor_delta(old, &current, k, before)) };
                    let end = k == 1
                        && style.overflow_anchor == 2
                        && old.is_none_or(|old| target[k] >= old.max[k] - 0.5);
                    let wanted = if end {
                        current.max[k]
                    } else {
                        target[k] + delta.unwrap_or(0.0)
                    };
                    let wanted = clamp_scroll(wanted, current.max[k]);
                    // A shrinking scroller is already clamped by the compositor; only a real compensation is a command.
                    if (wanted - clamp_scroll(target[k], current.max[k])).abs() > 0.000001 {
                        axes |= 1 << k;
                        target[k] = wanted;
                    }
                }
                if axes != 0 {
                    self.scroll_to(ui, transport, h, target, axes, false, false);
                }
            }
            next.insert(h, current);
        }
        self.anchors = Arc::new(next);
    }

    /// Bind value vid to axis k (0 = x, 1 = y) of container h (0 = unbind); quiet: see [`Binding`]
    pub fn bind(&mut self, h: i64, k: usize, vid: u32, quiet: bool) {
        if k > 1 {
            return;
        }
        let b = self.bound.entry(h).or_default();
        b.vids[k] = vid;
        b.quiet = quiet;
        if b.vids == [0, 0] {
            self.bound.remove(&h);
        }
    }

    /// Bound value id (0 when none)
    pub fn bound_value(&self, h: i64, k: usize) -> u32 {
        self.bound.get(&h).map_or(0, |b| b.vids[k.min(1)])
    }

    /// Whether Scrollable carries ScrollFlag.Quiet
    pub fn quiet(&self, h: i64) -> bool {
        self.bound.get(&h).is_some_and(|b| b.quiet)
    }

    /// Upper bound of the scroll range of the containers bound to vid (last layout; lower bounds are 0). union = false: intersection (scrollRange(v); +∞ without a bound container);
    /// true: union (for the development warning when a TS write exceeds all containers; 0 without any)
    pub fn range(&self, ui: &Ui, transport: Option<&Transport>, vid: u32, union: bool) -> f64 {
        let mut max = if union { 0.0 } else { f64::INFINITY };
        if vid == 0 {
            return max;
        }
        for (&h, b) in &self.bound {
            for (k, &bvid) in b.vids.iter().enumerate() {
                if bvid == vid && is_scroller(ui, h) {
                    let m = limit(ui, h, k, transport);
                    max = if union { max.max(m) } else { max.min(m) };
                }
            }
        }
        max
    }

    pub fn current(&self, h: i64, k: usize, transport: Option<&Transport>) -> f64 {
        if k > 1 {
            return 0.0;
        }
        if let Some(offset) = self.pending.get(&h).and_then(|p| p[k]) { return offset; }
        self.submitted(h, k, transport)
    }
    fn submitted(&self, h: i64, k: usize, transport: Option<&Transport>) -> f64 {
        let Some(t) = transport else { return 0.0 };
        let (row, scene) = t.presented_node_in(h);
        match self.sent.get(&h).and_then(|s| s[k]) {
            Some((offset, seq)) if scene < seq && seq <= t.sequence() + 1 => offset,
            _ => row.map_or(0.0, |p| f64::from(if k == 0 { p.scrollX } else { p.scrollY })),
        }
    }
    pub(super) fn request_count(&self) -> usize { self.requests.len() }

    /// Only the prefix present at preparation went into the submitted scene.
    pub(super) fn take_later(&mut self, base: &mut Self, prepared: usize) {
        // bound or unbound since the scene was prepared
        self.bound = std::mem::take(&mut base.bound);
        for request in base.requests.drain(prepared..) {
            if !request.into_view && request.axes != 0 {
                let pending = self.pending.entry(request.handle).or_default();
                for (axis, value) in pending.iter_mut().enumerate() {
                    if request.axes & (1 << axis) != 0 {
                        *value = base.pending[&request.handle][axis];
                    }
                }
            }
            self.requests.push(request);
        }
    }

    /// A scroll waits for the next scene.
    pub fn waiting(&self) -> bool { !self.requests.is_empty() }
    pub fn scroll_to(
        &mut self,
        ui: &Ui,
        transport: Option<&Transport>,
        h: i64,
        mut target: [f64; 2],
        axes: u32,
        relative: bool,
        smooth: bool,
    ) {
        if !is_scroller(ui, h) {
            return;
        }
        let (shift, axes) = (axes & SHIFT != 0, axes & 3);
        for (k, t) in target.iter_mut().enumerate() {
            if axes & (1 << k) != 0 {
                if shift {
                    let to = clamp_scroll(self.current(h, k, transport) + *t, limit(ui, h, k, transport));
                    self.pending.entry(h).or_insert([None; 2])[k] = Some(to);
                    continue;
                }
                if relative {
                    // steps add up until a layout has the content they step into
                    let asked = self.requests.iter().rev().find(|r| r.handle == h && r.relative && r.axes & (1 << k) != 0);
                    *t += asked.map_or_else(|| self.current(h, k, transport), |r| r.target[k].max(0.0));
                }
                self.pending.entry(h).or_insert([None; 2])[k] =
                    Some(clamp_scroll(*t, limit(ui, h, k, transport)));
            }
        }
        self.requests.push(Request {
            handle: h,
            into_view: false,
            relative,
            shift,
            axes,
            target,
            align: [0; 2],
            smooth,
        });
    }
    pub fn scroll_into_view(
        &mut self,
        ui: &Ui,
        h: i64,
        block: u32,
        inline: u32,
        smooth: bool,
    ) {
        if ui.valid(h) {
            self.requests.push(Request {
                handle: h,
                into_view: true,
                relative: false,
                shift: false,
                axes: 3,
                target: [0.0; 2],
                align: [inline, block],
                smooth,
            });
        }
    }
    pub fn flush(
        &mut self,
        ui: &Ui,
        root: i64,
        transport: Option<&Transport>,
        sent: impl Fn(i64) -> bool,
    ) -> Vec<Command> {
        let requests = std::mem::take(&mut self.requests);
        let mut out = vec![];
        // The transaction these commands go into.
        let seq = transport.map_or(0, |t| t.sequence() + 1);
        if !self.sent.is_empty() {
            self.sent.retain(|&h, axes| transport.is_some_and(|t| {
                let (_, scene) = t.presented_in(group_id(h as u32));
                axes.iter().flatten().any(|&(_, sent)| scene < sent && sent < seq)
            }));
        }
        // Where the axes are after the requests before.
        let mut done: HashMap<(i64, usize), f64> = HashMap::new();
        for q in requests {
            if !ui.valid(q.handle) {
                continue;
            }
            let mut a = q.handle;
            while a != 0 && a != root {
                a = ui.parent(a);
            }
            if a == 0 {
                continue;
            }
            if !q.into_view {
                if !is_scroller(ui, q.handle) {
                    continue;
                }
                for k in 0..2 {
                    if q.axes & (1 << k) != 0 {
                        let from = if q.shift { done.get(&(q.handle, k)).copied().unwrap_or_else(|| self.submitted(q.handle, k, transport)) } else { 0. };
                        let to = clamp_scroll(from + q.target[k], limit(ui, q.handle, k, transport));
                        done.insert((q.handle, k), to);
                        self.pending.entry(q.handle).or_insert([None; 2])[k] = Some(to);
                    }
                }
                self.send(&mut out, q.handle, q.axes, q.smooth, q.shift.then_some(q.target), seq, &sent);
            } else {
                let mut pos = [0.0; 2];
                let b = ui.node_box(q.handle);
                let mut c = q.handle;
                while c != 0 {
                    let p = ui.parent(c);
                    let cb = ui.node_box(c);
                    pos[0] += cb[0];
                    pos[1] += cb[1];
                    // a fixed box is in window coordinates and does not scroll with what is around it
                    if p == 0 || ui.style(c).position as u32 == super::tree::POS_FIXED {
                        break;
                    }
                    if is_scroller(ui, p) {
                        for k in 0..2 {
                            let cur = self.current(p, k, transport);
                            let n = reveal(
                                cur,
                                pos[k] - cur,
                                b[k + 2],
                                viewport(ui, p, k, transport),
                                { let b = super::style::border_sides(ui.style(p)).map(f64::from); if k == 0 { [b[3], b[1]] } else { [b[0], b[2]] } },
                                q.align[k],
                                limit(ui, p, k, transport),
                            );
                            self.pending.entry(p).or_insert([None; 2])[k] = Some(n);
                            pos[k] -= n;
                        }
                        self.send(&mut out, p, 3, q.smooth, None, seq, &sent);
                    }
                    c = p;
                }
            }
        }
        self.pending.clear();
        out
    }
    #[allow(clippy::too_many_arguments)]
    fn send(
        &mut self,
        out: &mut Vec<Command>,
        h: i64,
        axes: u32,
        smooth: bool,
        shift: Option<[f64; 2]>,
        seq: u64,
        sent: &impl Fn(i64) -> bool,
    ) {
        if !sent(h) {
            return;
        }
        let values = self.pending.get(&h).copied().unwrap_or([None; 2]);
        for (k, val) in values.iter().enumerate() {
            if axes & (1 << k) != 0 {
                if let (Some(offset), false) = (val, smooth) {
                    self.sent.entry(h).or_default()[k] = Some((*offset, seq));
                }
                let vid = self.bound_value(h, k);
                if vid != 0 {
                    // Bound axis: write the value (a TS write: interrupts momentum, dropped while held); smooth is the value's 300 ms curve.
                    out.push(Command::ValueWrite { vid, value: val.unwrap_or(0.0), smooth });
                    continue;
                }
                out.push(Command::Animate(AnimateRec {
                    id: group_id(h as u32),
                    prop: if k == 0 { Prop::ScrollX } else { Prop::ScrollY },
                    target: shift.map_or(val.unwrap_or(0.0), |by| by[k]) as f32,
                    flags: if shift.is_some() { AnimFlag::Shift } else { 0 },
                    motion: if smooth {
                        motion_params::curve(300.0, 0.25, 0.1, 0.25, 1.0)
                    } else {
                        Motion::default()
                    },
                    ..Default::default()
                }));
            }
        }
    }
}

// A nested scrollport is a candidate, but its independently scrolling contents
// belong to its own snapshot. Sticky / absolute / anchored overlays never anchor.
fn snapshot(ui: &Ui, h: i64, transport: Option<&Transport>) -> LayoutSnapshot {
    let b = ui.node_box(h);
    let mut boxes = Vec::new();
    collect_boxes(ui, h, [0.0; 2], &mut boxes);
    LayoutSnapshot {
        max: [limit(ui, h, 0, transport), limit(ui, h, 1, transport)],
        viewport: [b[2], b[3]],
        boxes,
    }
}
fn collect_boxes(
    ui: &Ui,
    parent: i64,
    offset: [f64; 2],
    out: &mut Vec<AnchorBox>,
) {
    let mut h = ui.first_child(parent);
    while h != 0 {
        let s = ui.style(h);
        if s.display != 2 && s.overflow_anchor != 1 && s.position < 2 && ui.anchor(h).handle == 0 {
            let mut rect = ui.node_box(h);
            rect[0] += offset[0];
            rect[1] += offset[1];
            // Descendants before their wrapper: a full-height wrapper is not a
            // useful anchor when rows are inserted inside it.
            if !is_scroller(ui, h) {
                collect_boxes(ui, h, [rect[0], rect[1]], out);
            }
            if rect[2] > 0.0 && rect[3] > 0.0 {
                out.push(AnchorBox { handle: h, rect });
            }
        }
        h = ui.next_sibling(h);
    }
}
fn anchor_delta(
    old: &LayoutSnapshot,
    new: &LayoutSnapshot,
    axis: usize,
    scroll: [f64; 2],
) -> Option<f64> {
    // Prefer fully visible candidates, then the partially visible leading row.
    // If the old anchor was removed, preserve the next surviving visible row.
    for full in [true, false] {
        for b in &old.boxes {
            if !(0..2).all(|k| {
                b.rect[k] < scroll[k] + old.viewport[k] && b.rect[k] + b.rect[k + 2] > scroll[k]
            }) {
                continue;
            }
            if full
                && !(b.rect[axis] >= scroll[axis]
                    && b.rect[axis] + b.rect[axis + 2] <= scroll[axis] + old.viewport[axis])
            {
                continue;
            }
            if let Some(after) = new.boxes.iter().find(|a| a.handle == b.handle) {
                return Some(after.rect[axis] - b.rect[axis]);
            }
        }
    }
    None
}

#[cfg(test)]
mod anchoring_tests {
    use super::*;
    use crate::ui::style::{M_OVERFLOWANCHOR, StyleProps, test_tables::class_table};

    fn fixture(mode: u8) -> (Ui, i64, Vec<i64>, ScrollState) {
        let mut ui = Ui::default();
        let p = StyleProps {
            mask3: M_OVERFLOWANCHOR,
            overflow_anchor: mode,
            ..StyleProps::default()
        };
        ui.register_styles(&class_table(&[p])).unwrap();
        let root = ui.create_element(1);
        ui.set_style(root, 1);
        ui.set_style_value(root, 35, 1, 1.0);
        let mut rows = Vec::new();
        for _ in 0..10 {
            let row = ui.create_element(1);
            ui.set_style_value(row, 1, 1, 20.0);
            ui.insert(root, row, 0);
            rows.push(row);
        }
        ui.layout(root, 100.0, 60.0);
        (ui, root, rows, ScrollState::default())
    }
    fn presented(s: &mut ScrollState, h: i64, y: f64) {
        // Equivalent to the safe Transport snapshot, without a compositor thread.
        s.requests.clear();
        s.pending.insert(h, [Some(0.0), Some(y)]);
    }
    /// The scroll position right after a scroll is the new one, wherever the compositor thread is with its frames.
    #[test]
    fn a_scroll_just_asked_for_is_read_back_until_a_frame_has_it() {
        use crate::{transport::{Config, Transaction}, wire::Presented};
        let (ui, root, _, mut s) = fixture(0);
        let mut t = Transport::new(Config::default()).unwrap();
        let side = t.side();
        let id = group_id(root as u32);
        let at = |y: f32| side.publish_row(id & 0xffffff, &Presented { id, flags: 1, scaleY: 1., scrollY: y, ..Default::default() });
        side.begin_publish();
        at(10.);
        side.end_publish(0);
        s.scroll_to(&ui, Some(&t), root, [0., 80.], 2, false, false);
        assert_eq!(s.current(root, 1, Some(&t)), 80., "asked for");
        assert_eq!(s.flush(&ui, root, Some(&t), |_| true).len(), 1);
        assert_eq!(s.current(root, 1, Some(&t)), 80., "in a scene that is not committed");
        let mut tx = Transaction::new();
        tx.create(1).unwrap();
        let seq = t.commit(&mut tx).unwrap();
        // The frame under way does not have the scene yet.
        side.begin_publish();
        at(12.);
        assert_eq!(s.current(root, 1, Some(&t)), 80., "a frame before it is being written");
        side.end_publish(seq - 1);
        assert_eq!(s.current(root, 1, Some(&t)), 80., "a frame before it is complete");
        s.scroll_to(&ui, Some(&t), root, [0., 5.], 2, true, false);
        assert_eq!(s.current(root, 1, Some(&t)), 85., "a step from there");
        s.requests.clear();
        s.pending.clear();
        side.begin_publish();
        at(80.);
        assert_eq!(s.current(root, 1, Some(&t)), 80., "its frame is being written");
        side.end_publish(seq);
        side.begin_publish();
        at(30.);
        side.end_publish(seq);
        assert_eq!(s.current(root, 1, Some(&t)), 30., "the user goes on from there");
        s.flush(&ui, root, Some(&t), |_| true);
        assert!(s.sent.is_empty());
    }
    /// The compositor is ahead of what is read here: it gets the distance, and what is read is where that leads from the last frame.
    #[test]
    fn content_that_moved_is_sent_as_a_distance() {
        let (ui, root, _, mut s) = fixture(0);
        let sent = |s: &mut ScrollState| -> Vec<(u32, f32)> {
            s.flush(&ui, root, None, |_| true).iter().map(|c| match c { Command::Animate(a) => (a.flags, a.target), _ => panic!() }).collect()
        };
        s.scroll_to(&ui, None, root, [0., 30.], 2 | SHIFT, false, false);
        s.scroll_to(&ui, None, root, [0., 12.], 2 | SHIFT, false, false);
        assert_eq!(s.current(root, 1, None), 42.);
        assert_eq!(sent(&mut s), [(AnimFlag::Shift, 30.), (AnimFlag::Shift, 12.)]);
        s.scroll_to(&ui, None, root, [0., 50.], 2, false, false);
        s.scroll_to(&ui, None, root, [0., -20.], 2 | SHIFT, false, false);
        assert_eq!(s.current(root, 1, None), 30.);
        assert_eq!(sent(&mut s), [(0, 50.), (AnimFlag::Shift, -20.)]);
    }
    /// The compositor thread stops for 5 ms in the middle of each frame it publishes.
    #[test]
    fn a_frame_being_published_moves_neither_the_scroll_nor_the_row_under_the_pointer() {
        use crate::{transport::Config, ui::hit_test::UiHitTree, wire::Presented};
        let (ui, root, rows, scroll) = fixture(0);
        let t = Transport::new(Config::default()).unwrap();
        let side = t.side();
        let at = move |y: f32| Presented {
            id: group_id(root as u32), flags: 1, w: 100., h: 60., scaleX: 1., scaleY: 1., opacity: 1., scrollY: y, ..Default::default()
        };
        let slot = group_id(root as u32) & 0xffffff;
        side.begin_publish();
        side.publish_row(slot, &at(40.));
        side.end_publish(1);
        let seen = || {
            // Every frame shows the third row (40 to 60) at the top.
            let row = UiHitTree { ui: &ui, transport: Some(&t), root }.pick(10., 0.5);
            (scroll.current(root, 1, Some(&t)), rows.iter().position(|&r| r == row))
        };
        side.begin_publish();
        side.publish_row(slot, &at(45.));
        assert_eq!(seen(), (40., Some(2)), "in the middle of a frame");
        side.end_publish(2);
        assert_eq!(seen(), (45., Some(2)));
        let render = std::thread::spawn(move || {
            for n in 0..40u8 {
                side.begin_publish();
                side.publish_row(slot, &at(40. + f32::from(n % 19)));
                std::thread::sleep(std::time::Duration::from_millis(5));
                side.end_publish(3 + u64::from(n));
            }
        });
        while !render.is_finished() {
            let (y, row) = seen();
            assert!((40. ..59.).contains(&y) && row == Some(2), "{y} {row:?}");
        }
        render.join().unwrap();
        // A frame without the node: its row is gone, also while the next frame is written.
        let side = t.side();
        side.begin_publish();
        side.publish_row(slot, &Presented::default());
        side.end_publish(50);
        side.begin_publish();
        assert_eq!(scroll.current(root, 1, Some(&t)), 0.);
        side.end_publish(51);
    }
    #[test]
    fn prepend_resize_remove_keep_visible_row_and_repeated_layout_is_stable() {
        let (mut ui, root, rows, mut s) = fixture(0);
        s.anchor_layout(&ui, root, None);
        presented(&mut s, root, 40.0);
        let new = ui.create_element(1);
        ui.set_style_value(new, 1, 1, 30.0);
        ui.insert(root, new, rows[0]);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 70.0);
        let commands = s.flush(&ui, root, None, |_| true);
        assert!(
            matches!(commands.as_slice(), [Command::Animate(a)] if a.prop == Prop::ScrollY && a.target == 70.0)
        );
        presented(&mut s, root, 70.0);
        ui.set_style_value(new, 1, 1, 50.0);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 90.0);
        presented(&mut s, root, 90.0);
        ui.remove(new);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 40.0);
        presented(&mut s, root, 40.0);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 40.0);
        assert!(s.requests.is_empty());
    }
    /// scrollTo on an axis with a bound value becomes a value write (smooth too), unbound axes still Animate; Quiet and the intersection / union of scrollRange
    #[test]
    fn bound_axes_write_the_value() {
        let (ui, root, _rows, mut s) = fixture(0);
        s.bind(root, 1, 77, true);
        assert!(s.quiet(root));
        s.scroll_to(&ui, None, root, [0.0, 500.0], 2, false, true);
        let commands = s.flush(&ui, root, None, |_| true);
        assert!(matches!(commands.as_slice(), [Command::ValueWrite { vid: 77, value, smooth: true }] if *value == 140.0), "clamped to the container");
        assert_eq!(s.range(&ui, None, 5, false), f64::INFINITY, "no container bound to the value");
        assert_eq!(s.range(&ui, None, 77, false), 140.0);
        assert_eq!(s.range(&ui, None, 77, true), 140.0);
        s.bind(root, 1, 0, false);
        assert!(!s.quiet(root) && s.bound_value(root, 1) == 0);
        s.scroll_to(&ui, None, root, [0.0, 20.0], 2, false, false);
        let commands = s.flush(&ui, root, None, |_| true);
        assert!(matches!(commands.as_slice(), [Command::Animate(a)] if a.prop == Prop::ScrollY && a.target == 20.0));
        assert_eq!(s.range(&ui, None, 77, true), 0.0);
    }
    #[test]
    fn nearest_aligns_the_edge_that_is_out() {
        for (position, length, want) in [(-200., 500., 200.), (-200., 250., 150.), (50., 500., 250.), (-50., 40., 150.), (80., 40., 220.), (20., 40., 200.)] {
            assert_eq!(super::super::scene::reveal(200., position, length, 100., [0.; 2], 3, 1000.), want, "{position} {length}");
        }
    }
    /// Review 13: 03 (the keyboard), 04, 05, 06, 07.
    #[test]
    fn scrolls_asked_for_keep_their_meaning() {
        use crate::{transport::{Config, Transport}, wire::Presented};
        // end pinning with the keyboard over 20 of the 60 points
        let (mut ui, root, rows, mut s) = fixture(2);
        ui.set_style_value(root, super::super::environment::AVOIDANCE, 1, super::super::environment::Avoidance::Scroll as u32 as f64);
        let t = Transport::new(Config::default()).unwrap();
        let side = t.side();
        let id = group_id(root as u32);
        side.begin_publish();
        side.publish_row(id & 0xffffff, &Presented { id, flags: 1, h: 40., scaleY: 1., scrollY: 160., ..Default::default() });
        side.end_publish(0);
        s.anchor_layout(&ui, root, Some(&t));
        ui.set_style_value(rows[9], 1, 1, 30.0);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, Some(&t));
        assert_eq!(s.current(root, 1, Some(&t)), 170., "follows the end");

        // `scrollIntoView` of a container does not turn off its own anchoring
        let (mut ui, root, rows, mut s) = fixture(0);
        s.anchor_layout(&ui, root, None);
        presented(&mut s, root, 40.0);
        let new = ui.create_element(1);
        ui.set_style_value(new, 1, 1, 30.0);
        ui.insert(root, new, rows[0]);
        ui.layout(root, 100.0, 60.0);
        s.scroll_into_view(&ui, root, 0, 0, false);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 70.0);

        // a fixed box does not scroll what is around it
        let (mut ui, root, rows, mut s) = fixture(0);
        ui.set_style_value(rows[9], 9, 1, 4.0);
        ui.layout(root, 100.0, 60.0);
        s.scroll_into_view(&ui, rows[9], 0, 0, false);
        assert!(s.flush(&ui, root, None, |_| true).is_empty());

        // two steps before the layout that has what they step into
        let (mut ui, root, _, mut s) = fixture(0);
        presented(&mut s, root, 140.0);
        for _ in 0..10 {
            let row = ui.create_element(1);
            ui.set_style_value(row, 1, 1, 20.0);
            ui.insert(root, row, 0);
        }
        for _ in 0..2 { s.scroll_to(&ui, None, root, [0., 100.], 2, true, false); }
        ui.layout(root, 100.0, 60.0);
        let commands = s.flush(&ui, root, None, |_| true);
        assert!(matches!(commands.last(), Some(Command::Animate(a)) if a.target == 340.));

        // bound while the scene waits to be taken
        let mut prepared = s.clone();
        s.bind(root, 1, 77, false);
        prepared.take_later(&mut s, 0);
        assert_eq!(prepared.bound_value(root, 1), 77);
    }
    #[test]
    fn zero_offset_is_not_anchored() {
        let (mut ui, root, rows, mut s) = fixture(0);
        s.anchor_layout(&ui, root, None);
        presented(&mut s, root, 0.0);
        let new = ui.create_element(1);
        ui.set_style_value(new, 1, 1, 30.0);
        ui.insert(root, new, rows[0]);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 0.0);
        assert!(s.requests.is_empty());
    }
    #[test]
    fn end_pins_initial_and_append_but_preserves_scrolled_away_content() {
        let (mut ui, root, rows, mut s) = fixture(2);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 140.0);
        presented(&mut s, root, 140.0);
        ui.set_style_value(*rows.last().unwrap(), 1, 1, 50.0);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 170.0);
        presented(&mut s, root, 40.0);
        ui.set_style_value(*rows.last().unwrap(), 1, 1, 70.0);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 40.0);
    }
    #[test]
    fn none_and_explicit_scroll_do_not_get_compensated() {
        for mode in [0, 1, 2] {
            let (mut ui, root, rows, mut s) = fixture(mode);
            s.anchor_layout(&ui, root, None);
            presented(&mut s, root, 40.0);
            ui.set_style_value(rows[0], 1, 1, 40.0);
            ui.layout(root, 100.0, 60.0);
            if mode != 1 {
                s.scroll_to(&ui, None, root, [0.0, 10.0], 2, false, false);
            }
            s.anchor_layout(&ui, root, None);
            assert_eq!(
                s.current(root, 1, None),
                if mode == 1 { 40.0 } else { 10.0 }
            );
        }
    }
    #[test]
    fn removed_anchor_uses_next_survivor_and_generation_reuse_is_distinct() {
        let (mut ui, root, rows, mut s) = fixture(0);
        s.anchor_layout(&ui, root, None);
        presented(&mut s, root, 40.0);
        // asked for in the turn that takes the row away
        s.scroll_into_view(&ui, rows[2], 0, 0, false);
        ui.remove(rows[2]);
        let fresh = ui.create_element(1);
        assert_ne!(fresh, rows[2]);
        ui.set_style_value(fresh, 1, 1, 20.0);
        ui.insert(root, fresh, 0);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 20.0);
        ui.remove(root);
        s.anchor_layout(&ui, root, None);
        assert!(s.anchors.is_empty());
    }
    #[test]
    fn nested_scrollers_own_their_candidates_and_wrappers_do_not_mask_rows() {
        let (mut ui, root, rows, mut s) = fixture(0);
        let wrapper = ui.create_element(1);
        ui.insert(root, wrapper, rows[0]);
        for &row in &rows {
            ui.insert(wrapper, row, 0);
        }
        let nested = ui.create_element(1);
        ui.set_style_value(nested, 35, 1, 1.0);
        ui.set_style_value(nested, 1, 1, 40.0);
        ui.insert(root, nested, 0);
        let nested_row = ui.create_element(1);
        ui.set_style_value(nested_row, 1, 1, 100.0);
        ui.insert(nested, nested_row, 0);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert!(
            !s.anchors[&root]
                .boxes
                .iter()
                .any(|b| b.handle == nested_row)
        );
        assert!(
            s.anchors[&nested]
                .boxes
                .iter()
                .any(|b| b.handle == nested_row)
        );
        presented(&mut s, root, 40.0);
        ui.set_style_value(rows[0], 1, 1, 40.0);
        ui.layout(root, 100.0, 60.0);
        s.anchor_layout(&ui, root, None);
        assert_eq!(s.current(root, 1, None), 60.0);
    }
}
