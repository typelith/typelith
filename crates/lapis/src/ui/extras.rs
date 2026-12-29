//! Rare node data, owned entirely by Rust.
#![forbid(unsafe_code)]
use crate::wire::AnchorFlag;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InlineItem {
    pub prop: u32,
    pub mode: u32,
    pub value: f64,
}

#[derive(Clone, Debug, Default)]
pub struct InlineStyle {
    items: Vec<InlineItem>,
    capacity: usize,
}
impl InlineStyle {
    pub fn items(&self) -> &[InlineItem] {
        &self.items
    }
    pub fn find(&self, prop: u32) -> Option<&InlineItem> {
        self.items
            .binary_search_by_key(&prop, |i| i.prop)
            .ok()
            .map(|at| &self.items[at])
    }
    /// Removal with mode=0 is expressed by remove.
    pub fn set(&mut self, prop: u32, mode: u32, value: f64) {
        assert!(prop < 256 && mode != 0 && mode < (1 << 24));
        let item = InlineItem { prop, mode, value };
        match self.items.binary_search_by_key(&prop, |i| i.prop) {
            Ok(at) => self.items[at] = item,
            Err(at) => {
                if self.items.len() == self.capacity {
                    self.capacity = if self.capacity == 0 {
                        2
                    } else {
                        self.capacity * 2
                    };
                }
                self.items.insert(at, item);
            }
        }
    }
    pub fn remove(&mut self, prop: u32) {
        if let Ok(at) = self.items.binary_search_by_key(&prop, |i| i.prop) {
            self.items.remove(at);
        }
        if self.items.is_empty() {
            self.release();
        }
    }
    pub fn release(&mut self) {
        self.items = Vec::new();
        self.capacity = 0;
    }
    pub fn count(&self) -> u32 {
        self.items.len() as u32
    }
    /// Memory accounting (without Rust container headers); 0 for an empty list.
    pub fn bytes_of(&self) -> usize {
        if self.capacity == 0 {
            0
        } else {
            8 + self.capacity * 16
        }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Anchor {
    pub handle: u64,
    pub placement: u32,
    pub gap: f32,
    pub padding: f32,
    /// With `AnchorFlag::Rect`: the target, from the origin of `handle`.
    pub rect: [f32; 4],
}
/// The limit of a `Fit` overlay, set after a layout for the next one.
#[derive(Clone, Copy, Debug)]
struct Fit {
    limit: f32,
    /// The rooms when it was last looked at.
    rooms: [f32; 2],
    /// The target is moving: the limit waits for it to stop.
    held: bool,
}
#[derive(Default)]
struct Extra {
    inline: InlineStyle,
    anchor: Anchor,
    fit: Option<Box<Fit>>,
    avoidance: super::environment::Avoidance,
}

pub struct NodeExtras {
    records: Vec<Option<Extra>>,
    free: Vec<u32>,
    live: u32,

}
impl NodeExtras {
    pub fn new() -> Self {
        Self {
            records: vec![None],
            free: Vec::new(),
            live: 0,
        }
    }
    pub fn create(&mut self) -> u32 {
        let id = if let Some(id) = self.free.pop() {
            self.records[id as usize] = Some(Extra::default());
            id
        } else {
            let id = self.records.len() as u32;
            self.records.push(Some(Extra::default()));
            id
        };
        self.live += 1;
        id
    }
    fn record(&self, id: u32) -> &Extra {
        self.records[id as usize].as_ref().expect("live extras id")
    }
    fn record_mut(&mut self, id: u32) -> &mut Extra {
        self.records[id as usize].as_mut().expect("live extras id")
    }
    pub fn destroy(&mut self, id: u32) {
        let Some(_) = self.records.get_mut(id as usize).and_then(Option::take) else {
            return;
        };
        self.free.push(id);
        self.live -= 1;
    }
    pub fn inline(&self, id: u32) -> &InlineStyle {
        &self.record(id).inline
    }
    pub fn inline_mut(&mut self, id: u32) -> &mut InlineStyle {
        &mut self.record_mut(id).inline
    }
    pub(crate) fn avoidance(&self, id: u32) -> super::environment::Avoidance {
        if id == 0 { Default::default() } else { self.record(id).avoidance }
    }
    pub(crate) fn set_avoidance(&mut self, id: u32, mode: super::environment::Avoidance) {
        self.record_mut(id).avoidance = mode;
    }
    pub fn anchor(&self, id: u32) -> Anchor {
        self.record(id).anchor
    }
    pub fn set_anchor(&mut self, id: u32, anchor: Anchor) {
        let record = self.record_mut(id);
        record.anchor = anchor;
        if anchor.placement & AnchorFlag::Fit == 0 { record.fit = None; }
    }
    pub(crate) fn fit_limit(&self, id: u32) -> Option<f32> {
        if id == 0 { None } else { self.record(id).fit.as_ref().map(|fit| fit.limit) }
    }
    /// The rooms of a `Fit` overlay after a layout, `first`: the frame's first one. True when its limit changed.
    /// Scrolling moves the target without a layout, so the limit waits until the target is where it was a frame before;
    /// a window, keyboard or target of another size (the sum of the rooms changes) does not wait.
    fn fit(&mut self, id: u32, rooms: [f32; 2], limit: f32, first: bool) -> bool {
        const STEP: f32 = 1.0 / 64.0;
        let record = self.record_mut(id);
        let Some(fit) = &mut record.fit else {
            record.fit = Some(Box::new(Fit { limit, rooms, held: false }));
            return true;
        };
        let [own, opposite] = [rooms[0] - fit.rooms[0], rooms[1] - fit.rooms[1]];
        if (own + opposite).abs() >= STEP { fit.held = false; } else if first { fit.held = own.abs() >= STEP; }
        fit.rooms = rooms;
        if fit.held || (limit - fit.limit).abs() < STEP { return false; }
        fit.limit = limit;
        true
    }
    fn fit_held(&self, id: u32) -> bool {
        id != 0 && self.record(id).fit.as_ref().is_some_and(|fit| fit.held)
    }
    pub fn live_count(&self) -> u32 {
        self.live
    }
    pub fn inline_mem_bytes(&self) -> usize {
        self.records
            .iter()
            .flatten()
            .map(|r| r.inline.bytes_of())
            .sum()
    }
}

impl super::tree::Ui {
    /// Update the limit of overlay `i` (see `NodeExtras::fit`); a new one needs another layout.
    pub(crate) fn fit(&mut self, i: u32, rooms: [f32; 2], limit: f32, first: bool) -> bool {
        let id = self.nodes[i as usize].extras;
        let changed = self.extras.fit(id, rooms, limit, first);
        if changed { self.mark_layout(i); }
        changed
    }
    /// The limit of overlay `i` waits for its target to stop.
    pub(crate) fn fit_held(&self, i: u32) -> bool {
        self.extras.fit_held(self.nodes[i as usize].extras)
    }
}

impl Default for NodeExtras {
    fn default() -> Self {
        Self::new()
    }
}
