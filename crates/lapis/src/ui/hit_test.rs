//! Logical-layout picking, matching UI paint order and presented scroll offsets.
//! Integration point: a live tree adapter supplies validated node ids and
//! safe presented snapshots. Anchors are resolved by the adapter in root space.
#[derive(Clone, Copy, Default)]
pub struct Node {
    pub rect: [f64; 4],
    pub hidden: bool,
    pub inert: bool,
    pub pass: bool,
    pub text: bool,
    pub positioned: bool,
    /// z-index (only meaningful when `positioned`).
    pub z: f32,
    /// A node below may be outside the box of this one.
    pub absolute_subtree: bool,
    /// 0 visible, 1 auto, 2 hidden (same as StyleProps).
    pub overflow: u8,
    /// Own `pointer-events`: None when unset (inherited from the parent), Some(true) for none, Some(false) for auto.
    pub pointer_none: Option<bool>,
    /// Own `visibility`: None when unset (inherited), Some(true) for hidden, Some(false) for visible.
    pub invisible: Option<bool>,
    /// `position: fixed`: `rect` is in window coordinates; not moved by ancestor scrolling, not clipped by ancestors.
    pub fixed: bool,
    /// `touch-target`: a finger hits it as if it were at least this long each way (0: only its box).
    pub touch_min: f64,
    /// A node below may have `touch_min`.
    pub touch_subtree: bool,
}
// Computed styles use x for axis locks when y is auto. Preserve that scroll mode.
pub(super) fn overflow(s: &StyleProps) -> u8 {
    if s.overflow_y == 1 { 1 } else { s.overflow_x | s.overflow_y }
}

impl Node {
    pub(crate) fn styled(s: &StyleProps, f: u32, text: bool, inline_clipped: bool) -> Self {
        Self {
            hidden: !text && (s.display as u32 == DISPLAY_NONE || inline_clipped),
            inert: f & F_INERT != 0,
            pass: f & F_PASS != 0,
            text,
            positioned: !text && s.position != 0,
            z: if text { 0.0 } else { s.z_index },
            absolute_subtree: f & F_ABSSUB != 0,
            overflow: overflow(s),
            pointer_none: if !text && s.mask3 & super::style::M_POINTEREVENTS != 0 { Some(pointer_events_none(s, false)) } else { None },
            invisible: if !text && s.mask3 & super::style::M_VISIBILITY != 0 { Some(visibility_hidden(s, false)) } else { None },
            fixed: !text && s.position as u32 == super::tree::POS_FIXED,
            touch_min: if text { 0.0 } else { s.touch_min as f64 },
            touch_subtree: f & super::tree::F_TOUCHSUB != 0,
            ..Default::default()
        }
    }
}

pub trait HitTree {
    fn node(&self, id: u32) -> Node;
    fn first_child(&self, id: u32) -> u32;
    /// Return None if siblings need explicit stacking-order sorting.
    fn reverse_hits(&self, _id: u32, _visit: &mut dyn FnMut(u32) -> u32) -> Option<u32> { None }
    fn next_sibling(&self, id: u32) -> u32;
    fn parent(&self, id: u32) -> u32;
    /// The node's own `scale` and `rotate` (degrees), when it has either. `Node::rect` is the box without them.
    fn transform(&self, _id: u32) -> Option<([f64; 2], f64)> {
        None
    }
    fn scroll(&self, id: u32) -> [f64; 2];
    fn anchor_position(&self, id: u32) -> Option<[f64; 2]>;
    /// A rich paragraph's owner: the node under (x, y) (owner box coordinates) from its fragment table —
    /// `Some(Some(n))` a text node or span, `Some(None)` no fragment (the owner itself); `None`: not a rich paragraph
    /// (search the children by their boxes).
    fn para_pick(&self, _id: u32, _x: f64, _y: f64) -> Option<Option<u32>> {
        None
    }
    /// A rich paragraph's inline components that were placed (not the ones `line-clamp` cut), in paint order.
    fn para_atoms(&self, _id: u32) -> Vec<u32> {
        vec![]
    }
    /// Precise test after the box filter (`<Path>` hits by geometry; (x, y) relative to the top left of the node box). Default: the whole box.
    fn shape_hit(&self, _id: u32, _x: f64, _y: f64) -> bool {
        true
    }
    /// Clip path (clipPath): a point outside it hits neither the node nor its subtree. Default: no clip path.
    fn clip_hit(&self, _id: u32, _x: f64, _y: f64) -> bool {
        true
    }
    /// Inner border and rounded overflow clip: a point outside the inner rounded area of a clipping container (`overflow != 0`) hits no non-fixed subtree.
    fn overflow_clip_hit(&self, _id: u32, _x: f64, _y: f64) -> bool {
        true
    }
}
pub fn hit_test(tree: &impl HitTree, root: u32, x: f64, y: f64) -> u32 {
    if root == 0 {
        return 0;
    }
    let r = tree.node(root).rect;
    hit(tree, root, x - r[0], y - r[1], x, y, false, false, false)
}
/// `none` / `invisible`: the inherited `pointer-events` is none / `visibility` is hidden. Such a node is never the target,
/// but its subtree is still searched.
#[allow(clippy::too_many_arguments)]
fn hit(tree: &impl HitTree, id: u32, x: f64, y: f64, gx: f64, gy: f64, none: bool, invisible: bool, clipped: bool) -> u32 {
    let n = tree.node(id);
    if n.hidden || n.inert {
        return 0;
    }
    let none = n.pointer_none.unwrap_or(none);
    let invisible = n.invisible.unwrap_or(invisible);
    let Some([x, y]) = untransformed(tree, id, &n, [x, y]) else { return 0 };
    let inside = !clipped && !(x < 0.0 || y < 0.0 || x >= n.rect[2] || y >= n.rect[3]);
    if !inside && (n.text || !n.absolute_subtree) {
        return 0;
    }
    if !n.text && !tree.clip_hit(id, x, y) {
        return 0;
    }
    let mut best = if inside && !n.pass && !none && !invisible && tree.shape_hit(id, x, y) { id } else { 0 };
    let clipped_below = clipped || (n.overflow != 0 && (!inside || !tree.overflow_clip_hit(id, x, y)));
    // a rich paragraph: its text nodes and spans all have the paragraph's content box; the fragment table decides
    if let Some(pick) = tree.para_pick(id, x, y) {
        if clipped_below {
            return best;
        }
        // Both text fragments and atomic children bypass ordinary span traversal.
        let chain = |mut c| {
            let mut path = vec![];
            while c != 0 && c != id {
                path.push(c);
                c = tree.parent(c);
            }
            path.into_iter().rev().map(|c| (c, tree.node(c)))
        };
        if let Some(t) = pick {
            let (mut no, mut inv) = (none, invisible);
            for (c, span) in chain(t) {
                if span.hidden || span.inert { break; }
                no = span.pointer_none.unwrap_or(no);
                inv = span.invisible.unwrap_or(inv);
                if !no && !inv && !span.pass { best = c; }
            }
        }
        'atoms: for c in tree.para_atoms(id) {
            let (mut no, mut inv, mut cx, mut cy) = (none, invisible, x, y);
            for (_, span) in chain(tree.parent(c)) {
                if span.hidden || span.inert { continue 'atoms; }
                no = span.pointer_none.unwrap_or(no);
                inv = span.invisible.unwrap_or(inv);
                cx -= span.rect[0];
                cy -= span.rect[1];
            }
            let r = tree.node(c).rect;
            let t = hit(tree, c, cx - r[0], cy - r[1], gx, gy, no, inv, clipped);
            if t != 0 { best = t; }
        }
        return best;
    }
    let inner = inner_point(tree, id, &n, x, y);
    let visit = |c, child: Node| {
        let [cx, cy] = child_point(tree, c, &child, inner, [gx, gy]);
        hit(tree, c, cx, cy, gx, gy, none, invisible, !child.fixed && clipped_below)
    };
    if let Some(found) = tree.reverse_hits(id, &mut |c| visit(c, tree.node(c))) {
        return if found != 0 { found } else { best };
    }
    // The last hit wins.
    for (_, c, child) in painted_children(tree, id).into_iter().rev() {
        let found = visit(c, child);
        if found != 0 { return found; }
    }
    best
}
/// (x, y) of node `id`, relative to its box, seen through its transform.
fn untransformed(tree: &impl HitTree, id: u32, n: &Node, at: [f64; 2]) -> Option<[f64; 2]> {
    match tree.transform(id) {
        Some((scale, degrees)) => crate::anchor::untransform(at, [n.rect[2] / 2.0, n.rect[3] / 2.0], scale, degrees),
        None => Some(at),
    }
}
/// (x, y) of node `id` in the coordinates of its children: scrolled.
fn inner_point(tree: &impl HitTree, id: u32, n: &Node, x: f64, y: f64) -> [f64; 2] {
    let [ox, oy] = if !n.text && n.overflow == 1 { tree.scroll(id) } else { [0.0; 2] };
    [x + ox, y + oy]
}
/// The point `inner` of the parent, `window` in the window, in the coordinates of the child `c`.
fn child_point(tree: &impl HitTree, c: u32, child: &Node, inner: [f64; 2], window: [f64; 2]) -> [f64; 2] {
    if let Some([ax, ay]) = tree.anchor_position(c) {
        [window[0] - ax, window[1] - ay]
    } else {
        let [x, y] = if child.fixed { window } else { inner };
        [x - child.rect[0], y - child.rect[1]]
    }
}
/// Paint order: layers by `paint_key`, tree order within a layer.
fn painted_children(tree: &impl HitTree, id: u32) -> Vec<(i64, u32, Node)> {
    let mut children = Vec::new();
    let mut c = tree.first_child(id);
    while c != 0 {
        let child = tree.node(c);
        children.push((super::style::paint_key(child.positioned, child.z), c, child));
        c = tree.next_sibling(c);
    }
    children.sort_by_key(|entry| entry.0);
    children
}

/// What a finger hits. The boxes decide first, as for a mouse. Only where they give
/// the background of something (or nothing), the nearest `touch-target` on it takes the touch if the point is in its enlarged box; of two
/// that are as near, the one painted last. So the enlarged box never takes anything from the box of a neighbour.
pub fn touch_test(tree: &impl HitTree, root: u32, x: f64, y: f64) -> u32 {
    let hit = hit_test(tree, root, x, y);
    if root == 0 { return 0; }
    let r = tree.node(root).rect;
    // Bare text is no box of its own: it is in the background.
    let ground = if hit != 0 && tree.node(hit).text { tree.parent(hit) } else { hit };
    let mut near = Near { tree, ground, window: [x, y], best: (f64::INFINITY, hit) };
    near.visit(root, [x - r[0], y - r[1]], Inherited { below: ground == 0, ..Default::default() });
    near.best.1
}
#[derive(Clone, Copy, Default)]
struct Inherited { none: bool, invisible: bool, clipped: bool, below: bool }
struct Near<'a, T> { tree: &'a T, ground: u32, window: [f64; 2], best: (f64, u32) }
impl<T: HitTree> Near<'_, T> {
    fn visit(&mut self, id: u32, at: [f64; 2], outer: Inherited) {
        let n = self.tree.node(id);
        if n.hidden || n.inert || n.text { return; }
        let Some([x, y]) = untransformed(self.tree, id, &n, at) else { return };
        let none = n.pointer_none.unwrap_or(outer.none);
        let invisible = n.invisible.unwrap_or(outer.invisible);
        let [_, _, w, h] = n.rect;
        if n.touch_min > 0.0 && outer.below && !outer.clipped && !n.pass && !none && !invisible {
            // How far the point is outside the box along an axis, if the enlarged box still has it.
            let outside = |at: f64, size: f64| {
                let more = ((n.touch_min - size) / 2.0).max(0.0);
                (at >= -more && at < size + more).then_some((-at).max(at - size).max(0.0))
            };
            if let (Some(dx), Some(dy)) = (outside(x, w), outside(y, h)) {
                let distance = dx.hypot(dy);
                // In its box, a clip path has cut the point away: the hit test did not find it there.
                if distance <= self.best.0 && (distance > 0.0 || self.tree.clip_hit(id, x, y)) { self.best = (distance, id); }
            }
        }
        if !n.touch_subtree || !self.tree.clip_hit(id, x, y) { return; }
        let inside = x >= 0.0 && y >= 0.0 && x < w && y < h;
        let clipped = outer.clipped || (n.overflow != 0 && (!inside || !self.tree.overflow_clip_hit(id, x, y)));
        let inner = inner_point(self.tree, id, &n, x, y);
        for (_, c, child) in painted_children(self.tree, id) {
            let at = child_point(self.tree, c, &child, inner, self.window);
            self.visit(c, at, Inherited { none, invisible, clipped: clipped && !child.fixed, below: outer.below || id == self.ground });
        }
    }
}
pub fn scroll_target(tree: &impl HitTree, mut id: u32) -> u32 {
    while id != 0 {
        let n = tree.node(id);
        if !n.text && n.overflow == 1 {
            return id;
        }
        id = tree.parent(id);
    }
    0
}
pub fn max_scroll(extent: f64, size: f64, locked: bool) -> f64 {
    let m = extent - size;
    if !locked && m > 0.0 {
        m
    } else {
        0.0
    }
}
pub fn clamp_scroll(value: f64, max: f64) -> f64 {
    if value < 0.0 || value.is_nan() {
        0.0
    } else if value > max {
        max
    } else {
        value
    }
}

use crate::{anchor, wire::AnchorFlag};

#[cfg(test)]
thread_local! {
    /// How often a hit test asked for the values of a node in `Ui::moves`.
    pub(crate) static SHIFTS: std::cell::Cell<u32> = const { std::cell::Cell::new(0) };
}

/// Adapter: ids inside HitTree are live node slots; the public result is a
/// generation-tagged UI handle. No presented pointer escapes Transport.
pub struct UiHitTree<'a> {
    pub ui: &'a super::tree::Ui,
    pub transport: Option<&'a crate::transport::Transport>,
    pub root: i64,
}
impl UiHitTree<'_> {
    pub fn pick(&self, x: f64, y: f64) -> i64 {
        self.handle(self.in_frame(|| hit_test(self, self.ui.index(self.root), x, y)))
    }
    /// The same for a finger ([`touch_test`]).
    pub fn touch(&self, x: f64, y: f64) -> i64 {
        self.handle(self.in_frame(|| touch_test(self, self.ui.index(self.root), x, y)))
    }
    /// The scroll positions and boxes `read` uses are of one presented frame.
    pub(crate) fn in_frame<R>(&self, mut read: impl FnMut() -> R) -> R {
        let mut read = || {
            let outer = self.ui.places.replace(Some(Default::default()));
            let result = read();
            self.ui.places.replace(outer);
            result
        };
        match self.transport { Some(t) => t.in_frame(read), None => read() }
    }
    fn handle(&self, slot: u32) -> i64 {
        if slot == 0 { 0 } else { self.ui.handle_of(slot) }
    }
    /// An adjusted overlay's published origin is authoritative once drawn. This
    /// also follows target transforms/animation, which the logical layout does
    /// not contain. Before the first frame, use the same placement calculation.
    fn presented_position(&self, id: u32) -> Option<[f64; 2]> {
        let h = self.ui.handle_of(id);
        if self.ui.anchor(h).handle == 0 && self.ui.style(h).position != 3
            && self.ui.avoidance(id) != super::environment::Avoidance::Dock {
            return None;
        }
        self.transport
            .and_then(|t| t.presented_node(h))
            .filter(|p| p.flags & 1 != 0)
            .map(|p| [p.x as f64, p.y as f64])
    }
    /// The node's own presented scale and that of everything around it (a row holds their product).
    fn presented_scale(&self, id: u32) -> Option<([f64; 2], [f64; 2])> {
        let row = |i: u32| self.transport.and_then(|t| t.presented_node(self.ui.handle_of(i))).filter(|p| p.flags & 1 != 0)
            .map(|p| [p.scaleX as f64, p.scaleY as f64]);
        let all = row(id)?;
        let parent = self.ui.link(0, id);
        let around = if parent == 0 { None } else { row(parent) }.unwrap_or([1.0; 2]);
        (around[0] != 0.0 && around[1] != 0.0).then(|| ([all[0] / around[0], all[1] / around[1]], around))
    }
    pub fn absolute_position(&self, id: u32, depth: u32) -> [f64; 2] {
        if id == 0 {
            return [0.0; 2];
        }
        let root_scope = self.ui.places.borrow().is_none();
        if root_scope {
            self.ui.places.replace(Some(Default::default()));
        }
        let pos = self.out_of_flow(id, depth).unwrap_or_else(|| self.moved(id, self.normal_position(id, depth)));
        if root_scope {
            self.ui.places.replace(None);
        }
        pos
    }
    fn shift(&self, by: [u32; 2]) -> [f64; 2] {
        if by == [0; 2] { return [0.0; 2]; }
        #[cfg(test)]
        SHIFTS.set(SHIFTS.get() + 1);
        super::moves::shift(self.transport, by)
    }
    fn moved(&self, id: u32, pos: [f64; 2]) -> [f64; 2] {
        let Some(m) = self.ui.moves(id) else { return pos };
        let by = self.shift(m.by);
        [pos[0] + by[0], pos[1] + by[1]]
    }
    /// Where something other than the flow puts a node: an anchor, a sticky edge, the compositor.
    fn out_of_flow(&self, id: u32, depth: u32) -> Option<[f64; 2]> {
        self.presented_position(id).or_else(|| {
            let h = self.ui.handle_of(id);
            if depth >= 64 || (self.ui.anchor(h).handle == 0 && self.ui.style(h).position != 3) { return None; }
            // Each asks for its parent and its scroller or target, which ask for theirs: once, or nested ones take for ever.
            if let Some(known) = self.ui.places.borrow().as_ref().and_then(|p| p.get(&id)).copied() { return known; }
            if let Some(places) = self.ui.places.borrow_mut().as_mut() { places.insert(id, None); }
            let pos = self.anchor_at(id, depth + 1).or_else(|| self.sticky_at(id, depth + 1)).map(|pos| self.moved(id, pos));
            if let Some(places) = self.ui.places.borrow_mut().as_mut() { places.insert(id, pos); }
            pos
        })
    }
    /// `absolute_position` for many nodes of one layout: `known` keeps the positions of the ancestors they share.
    pub(crate) fn position_among(&self, id: u32, known: &mut std::collections::HashMap<u32, [f64; 2]>) -> [f64; 2] {
        if let Some(pos) = known.get(&id) {
            return *pos;
        }
        let p = self.ui.link(0, id);
        let pos = if id == 0 || p == 0 || self.node(id).fixed {
            self.absolute_position(id, 0)
        } else if let Some(pos) = self.out_of_flow(id, 0) {
            pos
        } else {
            let parent = self.position_among(p, known);
            let scroll = if self.node(p).overflow == 1 { self.scroll(p) } else { [0.0; 2] };
            self.moved(id, [self.ui.box_at(id, 0) + (parent[0] - scroll[0]), self.ui.box_at(id, 1) + (parent[1] - scroll[1])])
        };
        known.insert(id, pos);
        pos
    }
    /// Without the node's own `translate`, with that of the nodes around it.
    fn normal_position(&self, id: u32, depth: u32) -> [f64; 2] {
        let mut pos = [self.ui.box_at(id, 0), self.ui.box_at(id, 1)];
        let p = self.ui.link(0, id);
        // fixed: the box is already in window coordinates
        if p != 0 && !self.node(id).fixed {
            let parent = if depth < 64 {
                self.absolute_position(p, depth + 1)
            } else {
                // Cyclic anchors fall back to flow coordinates; the UI tree
                // itself is acyclic. Do not recurse through anchor dependencies.
                let mut result = [0.0; 2];
                let mut c = p;
                while c != 0 {
                    let at = self.moved(c, [self.ui.box_at(c, 0), self.ui.box_at(c, 1)]);
                    result[0] += at[0];
                    result[1] += at[1];
                    let a = self.ui.link(0, c);
                    if a != 0 && self.node(a).overflow == 1 {
                        let scroll = self.scroll(a);
                        result[0] -= scroll[0];
                        result[1] -= scroll[1];
                    }
                    c = a;
                }
                result
            };
            let scroll = if self.node(p).overflow == 1 { self.scroll(p) } else { [0.0; 2] };
            pos[0] += parent[0] - scroll[0];
            pos[1] += parent[1] - scroll[1];
        }
        pos
    }
    fn sticky_at(&self, id: u32, depth: u32) -> Option<[f64; 2]> {
        let (scroll, rec) = sticky_geometry(self.ui, id)?;
        let p = self.ui.link(0, id);
        let parent_pos = self.absolute_position(p, depth);
        let sp = if scroll == p { parent_pos } else { self.absolute_position(scroll, depth) };
        let [bt, br, bb, bl] = super::style::border_sides(self.ui.style(self.ui.handle_of(scroll))).map(f64::from);
        let viewport = [sp[0] + bl, sp[1] + bt,
            (self.ui.box_at(scroll, 2) - bl - br).max(0.0),
            (self.ui.box_at(scroll, 3) - bt - bb).max(0.0)];
        let mut pp = parent_pos;
        if self.node(p).overflow == 1 {
            let offset = self.scroll(p);
            pp[0] -= offset[0]; pp[1] -= offset[1];
        }
        let normal = [self.ui.box_at(id, 0) + pp[0], self.ui.box_at(id, 1) + pp[1]];
        Some(crate::anchor::sticky(
            normal.map(|v| v as f32),
            [self.ui.box_at(id, 2) as f32, self.ui.box_at(id, 3) as f32],
            viewport.map(|v| v as f32),
            [pp[0] as f32 + rec.minX, pp[1] as f32 + rec.minY, rec.maxX - rec.minX, rec.maxY - rec.minY],
            [rec.top, rec.right, rec.bottom, rec.left],
        ).map(f64::from))
    }

    fn anchor_at(&self, id: u32, depth: u32) -> Option<[f64; 2]> {
        let a = self.ui.anchor(self.ui.handle_of(id));
        let origin = if a.placement & AnchorFlag::Arrow == 0 {
            self.placed(id, depth)?.1.origin
        } else {
            let overlay = self.ui.index(a.handle as i64);
            let (target, placed) = self.placed(overlay, depth)?;
            let [x, y] = self.absolute_position(overlay, depth).map(|v| v as f32);
            let [w, h] = self.size(overlay);
            let size = self.size(id);
            let radii = super::style::corner_radii(self.ui.style(self.ui.handle_of(overlay)));
            let extent = anchor::extent(size, self.ui.style(self.ui.handle_of(id)).rotate as f32);
            anchor::arrow([x, y, w, h], target, placed.side, radii, size, extent)
        };
        Some(origin.map(f64::from))
    }
    /// The side of its target overlay `id` is placed on.
    pub fn side(&self, id: u32) -> Option<u32> {
        self.in_frame(|| self.placed(id, 0)).map(|(_, placed)| placed.side)
    }
    /// The rooms of overlay `id` and its length limit, when it is a `Fit` one.
    pub fn fit(&self, id: u32) -> Option<([f32; 2], f32)> {
        let (a, target, window) = self.in_frame(|| self.target(id, 0))?;
        if a.placement & AnchorFlag::Fit == 0 { return None; }
        let rooms = anchor::rooms(target, window, a.placement, a.gap, a.padding);
        Some((rooms, anchor::limit(rooms, a.placement)))
    }
    /// The target box and the placement of overlay `id`.
    fn placed(&self, id: u32, depth: u32) -> Option<([f32; 4], anchor::Placed)> {
        let (a, target, window) = self.target(id, depth)?;
        Some((target, anchor::compute(target, self.size(id), window, a.placement, a.gap, a.padding)))
    }
    /// The anchor of overlay `id`, its target box and the window it is placed in.
    fn target(&self, id: u32, depth: u32) -> Option<(super::extras::Anchor, [f32; 4], [f32; 2])> {
        if id == 0 { return None; }
        let a = self.ui.anchor(self.ui.handle_of(id));
        let node = self.ui.index(a.handle as i64);
        if node == 0 { return None; }
        let [x, y] = self.absolute_position(node, depth).map(|v| v as f32);
        let target = if a.placement & AnchorFlag::Rect == 0 {
            let [w, h] = self.size(node);
            [x, y, w, h]
        } else {
            [x + a.rect[0], y + a.rect[1], a.rect[2], a.rect[3]]
        };
        let root = self.ui.index(self.root);
        let mut window = if root == 0 { [0.0; 2] } else { self.size(root) };
        if a.placement & AnchorFlag::Fit != 0 { window[1] -= self.ui.styles.environment.keyboard; }
        Some((a, target, window))
    }
    fn size(&self, id: u32) -> [f32; 2] {
        [self.ui.box_at(id, 2) as f32, self.ui.box_at(id, 3) as f32]
    }
}
impl HitTree for UiHitTree<'_> {
    fn node(&self, id: u32) -> Node {
        let s = self.ui.style(self.ui.handle_of(id));
        let f = self.ui.flags_of(id);
        let text = self.ui.kind_of(id) == K_TEXT;
        let moves = self.ui.moves(id);
        let styled = Node::styled(s, f, text, self.ui.inline_clipped(id));
        Node {
            positioned: !text && self.ui.layered(id, s),
            rect: {
                let h = self.ui.handle_of(id);
                let mut rect = self.ui.node_box(h);
                rect[3] = super::scroll::viewport(self.ui, h, 1, self.transport);
                if let Some(m) = moves {
                    let by = self.shift(m.by);
                    rect[0] += by[0];
                    rect[1] += by[1];
                }
                rect
            },
            absolute_subtree: styled.absolute_subtree || moves.is_some_and(|m| m.below > 0),
            ..styled
        }
    }
    fn reverse_hits(&self, id: u32, visit: &mut dyn FnMut(u32) -> u32) -> Option<u32> {
        let mut child = self.ui.link(1, id);
        let mut last = i64::MIN;
        while child != 0 {
            let key = self.ui.paint_key(child);
            if key < last { return None; }
            last = key;
            child = self.ui.link(3, child);
        }
        child = self.ui.link(2, id);
        while child != 0 {
            let found = visit(child);
            if found != 0 { return Some(found); }
            child = self.ui.link(4, child);
        }
        Some(0)
    }
    fn first_child(&self, id: u32) -> u32 {
        self.ui.link(1, id)
    }
    fn shape_hit(&self, id: u32, x: f64, y: f64) -> bool {
        self.ui.path_hit(id, x, y)
    }
    fn clip_hit(&self, id: u32, x: f64, y: f64) -> bool {
        self.ui.paths.is_empty() || self.ui.clip_hit(id, x, y)
    }
    fn overflow_clip_hit(&self, id: u32, x: f64, y: f64) -> bool {
        let h = self.ui.handle_of(id);
        let s = self.ui.style(h);
        let borders = super::style::border_sides(s);
        let radii = super::style::corner_radii(s);
        if borders == [0.0; 4] && !crate::scene::any_round(&radii) {
            return true;
        }
        let rect = self.ui.node_box(h);
        let view_h = super::scroll::viewport(self.ui, h, 1, self.transport) as f32;
        crate::scene::inner_clip_contains(
            [0.0, 0.0, rect[2] as f32, view_h],
            rect[3] as f32,
            radii,
            borders,
            x as f32,
            y as f32,
        )
    }
    fn next_sibling(&self, id: u32) -> u32 {
        self.ui.link(3, id)
    }
    fn parent(&self, id: u32) -> u32 {
        self.ui.link(0, id)
    }
    /// The presented scale where the node has been drawn (it follows animations and bound values); else the style's.
    fn transform(&self, id: u32) -> Option<([f64; 2], f64)> {
        if self.ui.kind_of(id) == K_TEXT { return None; }
        let s = self.ui.style(self.ui.handle_of(id));
        let scale = self.presented_scale(id).map_or([s.scale_x as f64, s.scale_y as f64], |(own, _)| own);
        let degrees = s.rotate as f64;
        (scale != [1.0; 2] || degrees != 0.0).then_some((scale, degrees))
    }
    fn scroll(&self, id: u32) -> [f64; 2] {
        self.transport
            .and_then(|t| t.presented_node(self.ui.handle_of(id)))
            .map(|p| [p.scrollX as f64, p.scrollY as f64])
            .unwrap_or([0.0; 2])
    }
    fn anchor_position(&self, id: u32) -> Option<[f64; 2]> {
        let [x, y] = self.out_of_flow(id, 0)?;
        // a presented origin is that of the scaled box; `node` and `transform` speak of the box before its scale
        match self.presented_position(id).and_then(|_| self.presented_scale(id)) {
            Some(([sx, sy], [kx, ky])) => Some([x - self.ui.box_at(id, 2) * (1.0 - sx) / 2.0 * kx,
                y - self.ui.box_at(id, 3) * (1.0 - sy) / 2.0 * ky]),
            None => Some([x, y]),
        }
    }
    fn para_pick(&self, id: u32, x: f64, y: f64) -> Option<Option<u32>> {
        let pl = self.ui.paras.get(&id)?;
        let moving = self.ui.moves(id).is_some_and(|m| m.below > 0);
        Some(pl.pick(|mut node| {
            if !self.ui.live_in_para(pl, node) {
                return None;
            }
            // Fragment coordinates already include layout through the spans, but not their compositor translations.
            let mut offset = [0.0; 2];
            if moving {
                while node != id && node != 0 {
                    offset = self.moved(node, offset);
                    node = self.parent(node);
                }
            }
            Some([x - offset[0] - f64::from(pl.origin[0]), y - offset[1] - f64::from(pl.origin[1])])
        }))
    }
    fn para_atoms(&self, id: u32) -> Vec<u32> {
        self.ui.paras.get(&id).map_or(vec![], |pl| {
            pl.atoms.iter().filter(|a| !a.clipped && self.ui.live_in_para(pl, a.node)).map(|a| a.node).collect()
        })
    }
}

/// Geometry sent to the compositor and read by the hit adapter. Recomputed after
/// layout so percentages and containing bounds also follow incremental resizes.
pub(crate) fn sticky_record(ui: &super::tree::Ui, id: u32) -> Option<crate::wire::StickyRec> {
    sticky_geometry(ui, id).map(|(_, rec)| rec)
}

fn sticky_geometry(ui: &Ui, id: u32) -> Option<(u32, crate::wire::StickyRec)> {
    let s = ui.style(ui.handle_of(id));
    if s.position != 3 { return None; }
    let p = ui.link(0, id);
    if p == 0 { return None; }
    let mut scroll = p;
    while scroll != 0 && overflow(ui.style(ui.handle_of(scroll))) == 0 {
        scroll = ui.link(0, scroll);
    }
    if scroll == 0 { return None; }
    let sc = ui.style(ui.handle_of(scroll));
    let [st, sr, sb, sl] = super::style::border_sides(sc).map(f64::from);
    let sw = (ui.box_at(scroll, 2) - sl - sr).max(0.0);
    let sh = (ui.box_at(scroll, 3) - st - sb).max(0.0);
    let ps = ui.style(ui.handle_of(p));
    // the containing block is the parent's content box
    let border = super::style::border_sides(ps).map(f64::from);
    let pb = [0, 1, 2, 3].map(|k| border[k] + ui.pad_at(p, k as u32));
    // The direct scroll container's overflowing content remains the containing
    // block; a nested section instead constrains its sticky header to that box.
    let extent = ui.extent(ui.handle_of(p));
    let width = if ps.overflow_y == 1 { ui.box_at(p, 2).max(extent[0]) } else { ui.box_at(p, 2) };
    let height = if ps.overflow_y == 1 { ui.box_at(p, 3).max(extent[1]) } else { ui.box_at(p, 3) };
    Some((scroll, crate::wire::StickyRec {
        id: super::scene::group_id(ui.handle_of(id) as u32),
        scroll: super::scene::group_id(ui.handle_of(scroll) as u32),
        top: ui.len_of(s.inset_t_mode as u32, s.inset_t, sh) as f32,
        right: ui.len_of(s.inset_r_mode as u32, s.inset_r, sw) as f32,
        bottom: ui.len_of(s.inset_b_mode as u32, s.inset_b, sh) as f32,
        left: ui.len_of(s.inset_l_mode as u32, s.inset_l, sw) as f32,
        minX: pb[3] as f32, minY: pb[0] as f32,
        maxX: (width - pb[1]).max(pb[3]) as f32, maxY: (height - pb[2]).max(pb[0]) as f32,
        ..Default::default()
    }))
}

use super::{style::*, tree::*};

impl Ui {
    pub fn hit_test(&mut self, root: i64, x: f64, y: f64) -> i64 {
        self.need(root);
        UiHitTree { ui: self, transport: None, root }.pick(x, y)
    }

    pub fn positioned(&self, c: u32) -> bool {
        self.kind_of(c) != K_TEXT && self.props_at(c).position as u32 != POS_STATIC
    }

    /// Sibling paint layer: negative z-index, then in-flow children, then positioned children by z-index.
    /// Equal keys keep tree order (CSS stacking without separate stacking contexts).
    pub fn paint_key(&self, c: u32) -> i64 {
        if self.kind_of(c) == K_TEXT {
            return -1;
        }
        let s = self.style(self.handle_of(c));
        paint_key(self.layered(c, s), s.z_index)
    }

    /// Whether `z_index` orders node `c`: a positioned one, and, as in CSS, any item of a flex or grid box that has one.
    fn layered(&self, c: u32, s: &StyleProps) -> bool {
        if s.position != 0 { return true; }
        let p = self.link(0, c);
        s.z_index != 0.0 && p != 0 && matches!(self.props_at(p).display as u32, DISPLAY_FLEX | DISPLAY_GRID)
    }

    /// Children of `i` in paint order (back to front).
    pub fn paint_order(&self, i: u32) -> Vec<u32> {
        let mut out = Vec::new();
        let mut c = self.link(1, i);
        while c != 0 {
            out.push(c);
            c = self.link(3, c);
        }
        out.sort_by_key(|&c| self.paint_key(c));
        out
    }

    pub fn hidden_at(&self, i: u32) -> bool {
        self.kind_of(i) != K_TEXT && self.props_at(i).display as u32 == DISPLAY_NONE
    }
}
