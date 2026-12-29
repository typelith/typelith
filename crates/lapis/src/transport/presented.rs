//! One Render writer. A reader retains the control page and each requested 4096-slot page for the session; growth
//! never moves an old page. The layout is [`PresentedPages`] (the Lapis host reads it with the generated
//! PresentedReader): a seqlock control page (version, schema version, scene sequence) and row pages.
//!
//! A reader that meets the write of a frame does not wait for it and does not take it for a missing row: it reads the
//! frame before, of which Render keeps a second copy. Render writes one copy at a time, so one of them is complete
//! (`mirror::read_pair`; its loom model is in lith-core). Both copies count the same frames, so reads that belong together
//! can ask for the frame of the first of them (`Transport::in_frame`).
use crate::wire::{Presented, ValuePresented};
use lith_core::sab::{mirror, schema::{Pages, Row}, Words};
use std::sync::{OnceLock, atomic::Ordering};

mod definition {
    include!("presented.gen.rs");
}

const PRESENTED: Pages = definition::Presented::SCHEMA;
const SLOTS: usize = PRESENTED.page_rows;
const PAGES: usize = (1 << 24) / SLOTS;
const NODE: usize = Presented::WORDS;
const VALUE: usize = ValuePresented::WORDS;
const SCENE: usize = definition::Presented::SCENE_SEQUENCE_LOW;

// Rust-only headless builds do not link a JS heap or lithrt_shared_new.
pub(super) struct Block {
    #[cfg(feature = "rt")]
    bytes: lith::SharedBytes,
    #[cfg(not(feature = "rt"))]
    words: Box<[std::sync::atomic::AtomicU32]>,
}

impl Block {
    fn new(count: usize) -> Self {
        Self {
            #[cfg(feature = "rt")]
            bytes: lith::SharedBytes::new(count * 4).expect("lapis: allocate presented page"),
            #[cfg(not(feature = "rt"))]
            words: (0..count).map(|_| 0.into()).collect(),
        }
    }
    #[cfg(feature = "rt")]
    fn words(&self) -> &lith::SharedBytes { &self.bytes }
    #[cfg(not(feature = "rt"))]
    fn words(&self) -> &[std::sync::atomic::AtomicU32] { &self.words }
    #[inline]
    fn load(&self, i: usize, order: Ordering) -> u32 { self.words().load(4 * i, order).unwrap() }
}

/// One copy of the rows, under its own seqlock.
struct Rows {
    control: Block,
    nodes: Box<[OnceLock<Block>]>,
    values: Box<[OnceLock<Block>]>,
}

#[derive(Default)]
pub(crate) struct PresentedSab {
    /// The copy the host reads too.
    live: Rows,
    /// The same rows, written after `live` is complete: the frame before while `live` is being written.
    last: Rows,
}

/// A row Render wrote in this frame: in the value table or the node table, and its slot.
pub(super) type Written = (bool, u32);

impl Default for Rows {
    fn default() -> Self {
        let table = || (0..PAGES).map(|_| OnceLock::new()).collect::<Box<[_]>>();
        let control = Block::new(PRESENTED.control_bytes() / 4);
        mirror::stamp(control.words(), 0, PRESENTED.version()).unwrap();
        Self { control, nodes: table(), values: table() }
    }
}

impl Presented {
    /// The row words in schema order (also the renderer's change test).
    pub(crate) fn words(&self) -> [u32; NODE] {
        let mut words = [0; NODE];
        Row::encode(self, &mut words);
        words
    }
}

impl Rows {
    fn table(&self, values: bool) -> &[OnceLock<Block>] {
        if values { &self.values } else { &self.nodes }
    }
    fn page(&self, values: bool, index: usize) -> Option<&Block> {
        let entry = self.table(values).get(index)?;
        Some(entry.get_or_init(|| Block::new(SLOTS * if values { VALUE } else { NODE })))
    }
    fn begin(&self) {
        mirror::begin(self.control.words(), 0).unwrap();
    }
    fn end(&self, scene: u64) {
        let c = self.control.words();
        c.store(SCENE, scene as u32, Ordering::Relaxed).unwrap();
        c.store(SCENE + 4, (scene >> 32) as u32, Ordering::Relaxed).unwrap();
        mirror::end(c, 0, Ordering::Release).unwrap();
    }
    fn write(&self, values: bool, slot: u32, words: &[u32]) {
        let page = self.page(values, slot as usize / SLOTS).unwrap();
        let start = (slot as usize % SLOTS) * words.len();
        for (i, &word) in words.iter().enumerate() {
            page.words().store(4 * (start + i), word, Ordering::Relaxed).unwrap();
        }
    }
}

/// A row of one complete frame.
pub(super) struct Read<R> {
    pub row: R,
    /// The version of that frame, the same in both copies.
    pub frame: u32,
    /// The newest scene that frame shows.
    pub scene: u64,
}

impl PresentedSab {
    pub(super) fn page(&self, values: bool, index: usize) -> Option<&Block> {
        self.live.page(values, index)
    }
    pub(crate) fn begin(&self) {
        self.live.begin();
    }
    /// The frame is complete. Then the rows it wrote go to the other copy.
    pub(super) fn end(&self, scene: u64, written: &[Written]) {
        self.live.end(scene);
        self.last.begin();
        for &(values, slot) in written {
            let n = if values { VALUE } else { NODE };
            let page = self.live.page(values, slot as usize / SLOTS).unwrap();
            let start = (slot as usize % SLOTS) * n;
            let mut words = [0; if NODE > VALUE { NODE } else { VALUE }];
            for (i, word) in words[..n].iter_mut().enumerate() { *word = page.load(start + i, Ordering::Relaxed); }
            self.last.write(values, slot, &words[..n]);
        }
        self.last.end(scene);
    }
    pub(crate) fn publish_node(&self, slot: u32, p: &Presented) {
        self.live.write(false, slot, &p.words());
    }
    pub(crate) fn publish_value(&self, slot: u32, p: &ValuePresented) {
        let mut words = [0; VALUE];
        p.encode(&mut words);
        self.live.write(true, slot, &words);
    }
    pub(crate) fn node_row(&self, id: u32, max_slots: u32) -> Option<Presented> {
        let slot = id & 0xffffff;
        if slot == 0 || slot >= max_slots {
            return None;
        }
        self.read(false, slot, None).map(|read| read.row).filter(|row: &Presented| row.id == id)
    }
    /// The row of `slot` (below 2^24) in the newest complete frame, or in `frame`: None when that one is gone.
    pub(super) fn read<R: Row>(&self, values: bool, slot: u32, frame: Option<u32>) -> Option<Read<R>> {
        let copies = [&self.live, &self.last];
        let start = (slot as usize % SLOTS) * R::WORDS;
        let (frame, (words, scene)) = mirror::read_pair(copies.map(|c| c.control.words()), frame, |copy| {
            let words = match copies[copy].table(values)[slot as usize / SLOTS].get() {
                Some(page) => (0..R::WORDS).map(|i| page.load(start + i, Ordering::Relaxed)).collect(),
                None => vec![0; R::WORDS],
            };
            let scene = |i| u64::from(copies[copy].control.load(SCENE / 4 + i, Ordering::Relaxed));
            Ok((words, scene(0) | scene(1) << 32))
        }).unwrap()?;
        Some(Read { row: R::decode(&words), frame, scene })
    }
    /// The bytes of the row pages in use.
    #[cfg(test)]
    pub(crate) fn page_bytes(&self) -> usize {
        [&self.live, &self.last].iter().map(|c| {
            let used = |table: &[OnceLock<Block>]| table.iter().filter(|page| page.get().is_some()).count();
            4 * SLOTS * (used(&c.nodes) * NODE + used(&c.values) * VALUE)
        }).sum()
    }
}

/// The frame that the reads of one [`super::Transport::in_frame`] come from.
#[derive(Clone, Copy, Default)]
pub(super) struct Pinned {
    /// The frame of the first read.
    frame: Option<u32>,
    /// It was gone before the last read.
    lost: bool,
}

impl super::Transport {
    /// Everything `read` reads comes from one frame. When Render replaces that frame meanwhile (it completes the next one
    /// and begins the one after or its copy), `read` runs again. A `read` that takes as long as a frame would never end:
    /// after four times each of its rows is just the newest.
    pub fn in_frame<R>(&self, mut read: impl FnMut() -> R) -> R {
        if self.pinned.get().is_some() { return read(); }
        for _ in 0..4 {
            self.pinned.set(Some(Pinned::default()));
            let result = read();
            if self.pinned.take().is_some_and(|pinned| !pinned.lost) { return result; }
        }
        read()
    }
    fn read<R: Row>(&self, values: bool, slot: u32) -> Read<R> {
        let sab = &self.region.presented_sab;
        let pinned = self.pinned.get();
        if let Some(frame) = pinned.filter(|p| !p.lost).and_then(|p| p.frame) {
            if let Some(read) = sab.read(values, slot, Some(frame)) { return read; }
            self.pinned.set(Some(Pinned { frame: None, lost: true }));
        }
        let read = sab.read(values, slot, None).unwrap();
        if pinned.is_some_and(|p| !p.lost && p.frame.is_none()) {
            self.pinned.set(Some(Pinned { frame: Some(read.frame), lost: false }));
        }
        read
    }
    /// The row of the last complete frame; None when that frame has no such id. It does not wait for Render.
    pub fn presented(&self, id: u32) -> Option<Presented> {
        self.presented_in(id).0
    }
    /// The same, with the newest scene that frame shows.
    pub(crate) fn presented_in(&self, id: u32) -> (Option<Presented>, u64) {
        let slot = id & 0xffffff;
        if slot == 0 || slot >= self.region.config.max_slots { return (None, 0); }
        let read = self.read::<Presented>(false, slot);
        (Some(read.row).filter(|row| row.id == id), read.scene)
    }
    /// One row of the presented value table (None when the slot is out of range).
    pub fn value_row(&self, slot: u32) -> Option<ValuePresented> {
        (slot != 0 && slot < self.region.config.max_values).then(|| self.read(true, slot).row)
    }
}

#[cfg(feature = "rt")]
impl super::Transport {
    pub(crate) fn presented_control(&self) -> lith::SharedBytes {
        self.region.presented_sab.live.control.bytes.clone()
    }
    pub(crate) fn presented_page(&self, values: bool, index: usize) -> Option<lith::SharedBytes> {
        let c = self.region.config;
        let limit = if values { c.max_values } else { c.max_slots };
        if index >= (limit as usize).div_ceil(SLOTS) {
            return None;
        }
        Some(self.region.presented_sab.page(values, index)?.bytes.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "rt")]
    #[test]
    fn shared_page_exports_are_live_and_survive_owner_drop() {
        let t = super::super::Transport::new(super::super::Config {
            max_slots: 4097, max_values: 4096, ..Default::default()
        }).unwrap();
        let control = t.presented_control();
        let page = t.presented_page(false, 1).unwrap();
        assert!(t.presented_page(false, 2).is_none());
        assert!(t.presented_page(true, 1).is_none());
        assert_eq!(control.len(), PRESENTED.control_bytes());
        assert_eq!(page.len(), 4 * SLOTS * NODE);
        let side = t.side();
        side.begin_publish();
        assert_eq!(control.atomic_load_u32(0, Ordering::Acquire).unwrap(), 1);
        side.publish_row(4096, &Presented { id: 4096, x: -2.5, ..Default::default() });
        side.end_publish(7);
        drop(side);
        drop(t);
        assert_eq!(control.atomic_load_u32(0, Ordering::Acquire).unwrap(), 2);
        assert_eq!(control.atomic_load_u32(SCENE, Ordering::Relaxed).unwrap(), 7);
        assert_eq!(control.atomic_load_u32(4, Ordering::Relaxed).unwrap(), PRESENTED.version());
        assert_eq!(page.atomic_load_u32(8, Ordering::Relaxed).unwrap(), (-2.5f32).to_bits());
    }

    #[test]
    fn pages_stay_live_and_reads_do_not_wait_for_render() {
        let t = super::super::Transport::new(super::super::Config {
            max_slots: 8192, max_values: 8192, ..Default::default()
        }).unwrap();
        let sab = &t.region.presented_sab;
        let old = sab.page(false, 0).unwrap();
        assert!(sab.live.nodes[1].get().is_none());
        sab.begin();
        for slot in [4095, 4096] {
            sab.publish_node(slot, &Presented { id: slot, x: slot as f32, ..Default::default() });
            sab.publish_value(slot, &ValuePresented {
                vid: slot, value: -0., velocity: f64::from_bits(0x7ff8_0000_0000_1234), ..Default::default()
            });
        }
        assert!(t.presented(4095).is_none());
        assert_eq!(t.value_row(4096).unwrap().vid, 0, "no such value in the frame before");
        sab.end(0x1234_aaaa_5555, &[(false, 4095), (false, 4096), (true, 4095), (true, 4096)]);
        let control = &sab.live.control;
        assert_eq!(control.load(0, Ordering::Acquire), 2);
        assert_eq!(control.load(SCENE / 4, Ordering::Relaxed), 0xaaaa_5555);
        assert_eq!(control.load(SCENE / 4 + 1, Ordering::Relaxed), 0x1234);
        assert_eq!(old.load(4095 * NODE, Ordering::Relaxed), 4095);
        for slot in [4095, 4096] {
            assert_eq!(t.presented(slot).unwrap().x, slot as f32);
            assert!(t.presented(slot + (1 << 24)).is_none());
            let row = t.value_row(slot).unwrap();
            assert_eq!(row.value.to_bits(), (-0.0f64).to_bits());
            assert_eq!(row.velocity.to_bits(), 0x7ff8_0000_0000_1234);
        }
        assert!(sab.page(true, PAGES).is_none());
        assert_eq!(sab.page_bytes(), 2 * 2 * 4096 * (48 + 32), "two pages of nodes and two of values, in two copies");
        // Render stands still in the middle of one copy, and of the other.
        for copy in [&sab.live, &sab.last] {
            copy.begin();
            assert_eq!(t.presented(4095).unwrap().x, 4095.);
            assert_eq!(t.value_row(4096).unwrap().vid, 4096);
            copy.end(0x1234_aaaa_5555);
        }
    }
}
