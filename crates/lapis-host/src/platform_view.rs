//! One per-frame, device-pixel hit index. Each tile stores painter order.
//! Main owns the accepted Arc and never enters the session binding lock.
use std::collections::HashMap;
use std::sync::Arc;
use parking_lot::Mutex;

const TILE: usize = 64;

/// Layout shared with native/ios_platform_view.m. Coordinates are [left, top, right, bottom).
/// A zero node blocks hits in the canvas, nonzero is a full generational ID.
#[derive(Clone, Copy, Default)]
#[repr(C)]
pub struct Geometry {
    pub node: u64,
    pub bounds: [f64; 4],
    pub radius: f64,
    pub clip: [f64; 4],
    pub rounded: [f64; 4],
    pub clip_radius: f64,
}
fn inside([l, t, r, b]: [f64; 4], radius: f64, x: f64, y: f64) -> bool {
    if !(l <= x && x < r && t <= y && y < b) {
        return false;
    }
    if radius == 0. {
        return true;
    }
    let dx = (radius - (x - l).min(r - x)).max(0.);
    let dy = (radius - (y - t).min(b - y)).max(0.);
    dx * dx + dy * dy <= radius * radius
}
pub struct HitSnapshot {
    entries: Vec<Geometry>,
    pub(crate) slots: Vec<Geometry>,
    cols: usize,
    rows: usize,
    tiles: HashMap<(usize, usize), Vec<usize>>,
}
impl HitSnapshot {
    pub fn new(w: usize, h: usize) -> Self {
        Self {
            cols: w.div_ceil(TILE),
            rows: h.div_ceil(TILE),
            entries: Vec::new(),
            slots: Vec::new(),
            tiles: HashMap::new(),
        }
    }
    pub fn has_slots(&self) -> bool { !self.slots.is_empty() }
    pub fn push(&mut self, g: Geometry, interactive: bool) {
        let [l, t, r, b] = g.bounds;
        let [cl, ct, cr, cb] = g.clip;
        let (l, t, r, b) = (l.max(cl), t.max(ct), r.min(cr), b.min(cb));
        if !(r > l && b > t) {
            return;
        }
        if g.node != 0 {
            self.slots.push(g);
        }
        if !interactive || self.slots.is_empty() {
            return;
        }
        let index = self.entries.len();
        self.entries.push(g);
        for row in (t as usize / TILE)..self.rows.min((b.ceil() as usize).div_ceil(TILE)) {
            for col in (l as usize / TILE)..self.cols.min((r.ceil() as usize).div_ceil(TILE)) {
                self.tiles.entry((col, row)).or_default().push(index);
            }
        }
    }
    pub fn hit(&self, x: f64, y: f64) -> u64 {
        let Some(tile) = self.tiles.get(&(x as usize / TILE, y as usize / TILE)) else {
            return 0;
        };
        for &i in tile.iter().rev() {
            let g = self.entries[i];
            if inside(g.bounds, g.radius, x, y)
                && inside(g.clip, 0., x, y)
                && (g.clip_radius == 0. || inside(g.rounded, g.clip_radius, x, y))
            {
                return g.node;
            }
        }
        0
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Binding {
    Underlay,
    External(u32),
}
#[derive(Default, Clone)]
pub struct Bindings {
    pub(crate) revision: u64,
    nodes: HashMap<u64, Binding>,
}
impl Bindings {
    pub fn get(&self, node: u64) -> Option<Binding> {
        self.nodes.get(&node).copied()
    }
    /// The external slots that some node shows.
    pub fn external(&self) -> impl Iterator<Item = u32> + use<'_> {
        self.external_nodes().map(|(_, slot)| slot)
    }
    pub fn external_nodes(&self) -> impl Iterator<Item = (u64, u32)> + use<'_> {
        self.nodes.iter().filter_map(|(&node, b)| match b {
            Binding::External(slot) => Some((node, *slot)),
            Binding::Underlay => None,
        })
    }
    pub fn view_revision(&self) -> u64 {
        if self.nodes.values().any(|v| *v == Binding::Underlay) {
            self.revision
        } else {
            0
        }
    }
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }
}
#[derive(Default)]
pub struct Registry(Mutex<Arc<Bindings>>);
impl Registry {
    pub fn snapshot(&self) -> Arc<Bindings> {
        self.0.lock().clone()
    }
    fn set(&self, node: u64, binding: Option<Binding>, platform: bool) -> bool {
        if node == 0 {
            return false;
        }
        let mut state = self.0.lock();
        if let Some(old) = state.get(node) {
            if (old == Binding::Underlay) != platform {
                return false;
            }
        }
        let b = Arc::make_mut(&mut state);
        match binding {
            Some(value) => {
                b.nodes.insert(node, value);
            }
            None => {
                b.nodes.remove(&node);
            }
        }
        if platform {
            b.revision += 1;
        }
        true
    }
    /// Attach a producer to a generational Lapis node within this session.
    pub fn bind_external(&self, node: u64, slot: Option<u32>) -> bool {
        slot != Some(0) && self.set(node, slot.map(Binding::External), false)
    }
    #[cfg(any(target_os = "ios", test))]
    pub(crate) fn bind_view(&self, node: u64, attach: bool) -> bool {
        self.set(node, attach.then_some(Binding::Underlay), true)
    }
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiles_keep_exact_clips_and_reverse_paint_order() {
        let mut hits = HitSnapshot::new(320, 240);
        let mut shape = Geometry {
            bounds: [0., 0., 260., 180.],
            radius: 20.,
            clip: [0., 0., 220., 180.],
            rounded: [0., 0., 260., 160.],
            clip_radius: 30.,
            node: 1,
        };
        hits.push(shape, true);
        shape.node = 2;
        shape.bounds = [90., 60., 200., 170.];
        hits.push(shape, true);
        shape.node = 0; // canvas above the second underlay
        shape.bounds = [120., 90., 140., 110.];
        shape.radius = 0.;
        hits.push(shape, true);
        assert_eq!(hits.hit(2., 2.), 0);
        assert_eq!(hits.hit(221., 42.), 0);
        assert_eq!(hits.hit(48., 165.), 0);
        assert_eq!(hits.hit(90., 60.), 1);
        assert_eq!(hits.hit(100., 100.), 2);
        assert_eq!(hits.hit(130., 100.), 0);
        assert_eq!(hits.hit(200., 100.), 1);
        assert_eq!(hits.hit(f64::NAN, 1.), 0);
    }

    #[test]
    fn pass_through_and_rebinding() {
        let mut hits = HitSnapshot::new(64, 64);
        let mut shape = Geometry {
            bounds: [0., 0., 64., 64.],
            clip: [0., 0., 64., 64.],
            node: (1 << 32) + 5,
            ..Default::default()
        };
        hits.push(shape, true);
        shape.node = 5;
        hits.push(shape, false);
        assert_eq!(hits.hit(2., 1.), (1 << 32) + 5);
        assert_eq!(hits.hit(64., 1.), 0);
        assert_eq!(hits.slots.len(), 2);
    }
}

#[test]
fn view_bindings_are_per_session_and_revisioned() {
    let a = Registry::default();
    let b = Registry::default();
    assert!(a.bind_view(7, true));
    let accepted = a.snapshot();
    assert!(!a.bind_external(7, Some(2)));
    assert!(b.bind_external(7, Some(2)));
    assert_eq!(b.snapshot().view_revision(), 0);
    assert!(a.bind_view(7, false));
    assert!(a.bind_view(7, true));
    assert_ne!(accepted.view_revision(), a.snapshot().view_revision());
    assert!(accepted.get(7) == Some(Binding::Underlay));
}
