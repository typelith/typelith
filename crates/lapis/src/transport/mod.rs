//! Session-owned frame queue, input, events and presented state.
pub(crate) mod frame;
mod dump;
mod events;
pub(crate) use events::{EventBatch, Events};
pub(crate) mod presented;
pub(crate) mod region;
pub mod tx;

use crate::{source::Notifications, wire};
pub use region::Config;
use std::sync::Arc;
pub use tx::Transaction;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    InvalidConfig,
    RecordTooLarge,
    RingFull,
    /// The slot of a new node is past `Config::max_slots`
    TooManyNodes,
    Stopped,
    InvalidResource,
}
pub type Result<T> = std::result::Result<T, Error>;

pub struct Transport {
    _thread: std::marker::PhantomData<std::rc::Rc<()>>,
    region: region::Region,
    seq: u64,
    coalesced: u32,
    pub(crate) owner: std::sync::Weak<crate::Instance>,
    pub(crate) frames: tx::Frames,
    pub(crate) notifications: Arc<Notifications>,
    events: Arc<Events>,
    pinned: std::cell::Cell<Option<presented::Pinned>>,
}
impl Transport {
    pub fn new(config: Config) -> Result<Self> {
        Ok(Self {
            _thread: std::marker::PhantomData,
            region: region::Region::new(config)?,
            seq: 0,
            coalesced: 0,
            owner: Default::default(),
            frames: Default::default(),
            notifications: Arc::new(Notifications::default()),
            events: Arc::new(Events::new(config.event_capacity as usize)),
            pinned: Default::default(),
        })
    }
    pub fn sequence(&self) -> u64 {
        self.seq
    }
    pub(crate) fn max_slots(&self) -> u32 {
        self.region.config.max_slots
    }
    pub fn coalesced(&self) -> u32 {
        self.coalesced
    }
    pub fn dropped_inputs(&self) -> u32 {
        self.region.dropped_inputs()
    }
    pub fn frames_done(&self) -> u32 {
        self.region.frames_done()
    }
    pub fn input(&mut self, input: wire::Input) -> bool {
        self.region.input(input)
    }
    /// [`Self::presented`] for a node of the UI: a row belongs to its whole handle, the short id comes round after 256 nodes in one slot.
    pub fn presented_node(&self, handle: i64) -> Option<wire::Presented> { self.presented_node_in(handle).0 }
    /// The same, with the newest scene that frame shows.
    pub(crate) fn presented_node_in(&self, handle: i64) -> (Option<wire::Presented>, u64) {
        let (row, scene) = self.presented_in(crate::ui::scene::group_id(handle as u32));
        (row.filter(|row| i64::from(row.reserved) == handle >> 32), scene)
    }
    /// Retain read-only access to the live presentation pages. Once the session
    /// has stopped and joined its writer, these hold the last published frame.
    pub fn presented_reader(&self) -> impl Fn(u32) -> Option<wire::Presented> + 'static {
        let pages = self.region.presented_sab.clone();
        let max_slots = self.region.config.max_slots;
        move |id| pages.node_row(id, max_slots)
    }
    pub fn acknowledge(&self) {
        self.notifications.acknowledge();
    }
    pub fn poll(&mut self) -> Option<wire::Event> {
        self.poll_batch(None)
    }
    /// Snapshot the available events so an actively producing renderer cannot
    /// extend a single isolate drain indefinitely.
    #[cfg_attr(not(feature = "rt"), allow(dead_code))]
    pub(crate) fn event_batch(&self, limit: u32) -> EventBatch {
        self.events.snapshot(limit)
    }
    pub(crate) fn poll_batch(&mut self, batch: Option<EventBatch>) -> Option<wire::Event> {
        self.events.pop(batch)
    }
    pub(crate) fn side(&self) -> Side {
        let c = self.region.config;
        Side {
            frames: self.frames.clone(),
            notifications: self.notifications.clone(),
            events: self.events.clone(),
            control: self.region.control.clone(),
            presented: self.region.presented_sab.clone(),
            written: Default::default(),
            max_slots: c.max_slots,
            max_values: c.max_values,
            width: c.width,
            height: c.height,
            mode: c.mode,
            clear_color: c.clear_color,
            custom_title_bar: c.custom_title_bar,
        }
    }
}

/// The compositor thread's end of the session: frames, input, events and the presented pages. The session owns the
/// other end and joins this thread before dropping it.
pub struct Side {
    pub(crate) frames: tx::Frames,
    notifications: Arc<Notifications>,
    events: Arc<Events>,
    control: Arc<region::Control>,
    presented: Arc<presented::PresentedSab>,
    /// The rows of the frame being published.
    written: std::cell::RefCell<Vec<presented::Written>>,
    pub max_slots: u32,
    pub max_values: u32,
    pub width: u32,
    pub height: u32,
    pub mode: u32,
    pub clear_color: u32,
    pub custom_title_bar: bool,
}

impl Side {
    /// The next input, in arrival order; None when the queue is empty.
    pub fn next_input(&self) -> Option<wire::Input> {
        self.control.next_input()
    }
    pub(crate) fn has_pending_events(&self) -> bool {
        self.events.has_pending()
    }
    pub fn emit(&self, kind: u32, id: u32, frame: u32, seq: u32, a: f64, b: f64) {
        self.emit_wide(kind, id, 0, frame, seq, a, b);
    }
    pub(crate) fn emit_wide(&self, kind: u32, id: u32, high: u32, frame: u32, seq: u32, a: f64, b: f64) {
        self.emit_detail(kind, id, high, frame, seq, a, b, wire::PointerDetail::default());
    }
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn emit_detail(&self, kind: u32, id: u32, high: u32, frame: u32, seq: u32, a: f64, b: f64, detail: wire::PointerDetail) {
        self.events.push(wire::Event { kind, id, high, frame, seq, a, b, detail });
    }
    pub fn begin_publish(&self) {
        self.presented.begin();
    }
    pub fn end_publish(&self, applied_seq: u64) {
        let mut written = self.written.borrow_mut();
        self.presented.end(applied_seq, &written);
        written.clear();
    }
    pub fn publish_row(&self, slot: u32, row: &wire::Presented) {
        if slot < self.max_slots {
            self.presented.publish_node(slot, row);
            self.written.borrow_mut().push((false, slot));
        }
    }
    pub fn publish_value_row(&self, slot: u32, row: &wire::ValuePresented) {
        if slot < self.max_values {
            self.presented.publish_value(slot, row);
            self.written.borrow_mut().push((true, slot));
        }
    }
    /// Publish the frame number and notify the isolate that holds the session.
    pub fn frame_done(&self, frames: u32) {
        self.control.frame_done(frames);
        self.notifications.publish();
    }
}

impl Drop for Transport {
    fn drop(&mut self) {
        self.notifications.close();
        if let Some(instance) = self.owner.upgrade() {
            crate::stop_inst(&instance);
        }
    }
}

#[cfg(test)]
mod tests;

impl Transport {
    /// The rows T0 presents, readable from any thread, and how many there can be.
    #[allow(dead_code)] // only a debugger asks
    pub(crate) fn presented_rows(&self) -> (Arc<presented::PresentedSab>, u32) {
        (self.region.presented_sab.clone(), self.region.config.max_slots)
    }
}
