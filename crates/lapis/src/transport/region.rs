//! The session state T1 shares with the compositor thread (T0): the configuration, the input queue and frame counter
//! ([`Control`]) and the presented pages. Transport is deliberately `!Send + !Sync`; only these `Arc`s cross.
#![forbid(unsafe_code)]
use super::{Error, Result};
use crate::wire::*;
use std::sync::atomic::{AtomicU32, Ordering};

#[derive(Clone, Copy)]
pub struct Config {
    pub width: u32,
    pub height: u32,
    pub mode: u32,
    pub clear_color: u32,
    pub max_slots: u32,
    /// Rows of the presented value table (upper limit of value id slots).
    pub max_values: u32,
    /// Admission budget for queued frames. Kept under its public Config name.
    pub ring_bytes: u32,
    /// Initial event capacity and pressure threshold for frame coalescing.
    pub event_capacity: u32,
    pub input_capacity: u32,
    pub custom_title_bar: bool,
}
impl Default for Config {
    fn default() -> Self {
        Self {
            width: 640,
            height: 480,
            mode: Mode::Step,
            clear_color: 0,
            max_slots: 65536,
            max_values: VALUE_CAP,
            ring_bytes: 4 * 1024 * 1024,
            event_capacity: EVENT_CAP,
            input_capacity: INPUT_CAP,
            custom_title_bar: false,
        }
    }
}

/// T1 → T0 input and the frame counter T0 publishes. A lock-free unbounded queue keeps every boundary (wheel samples,
/// non-move pointer phases) in order; only coalescible samples beyond the capacity are dropped.
#[derive(Default)]
pub(crate) struct Control {
    inputs: crossbeam_queue::SegQueue<Input>,
    /// Queued coalescible samples; boundaries do not count against the capacity.
    samples: AtomicU32,
    dropped: AtomicU32,
    frames_done: AtomicU32,
}

impl Control {
    pub(crate) fn next_input(&self) -> Option<Input> {
        let input = self.inputs.pop()?;
        if !boundary(&input) { self.samples.fetch_sub(1, Ordering::Relaxed); }
        Some(input)
    }
    pub(crate) fn frame_done(&self, frames: u32) {
        self.frames_done.store(frames, Ordering::Release);
    }
}

fn boundary(input: &Input) -> bool {
    input.kind == InputKind::Wheel || (input.kind == InputKind::Pointer && input.phase & 255 != PointerPhase::Move)
}

pub(crate) struct Region {
    pub(crate) control: std::sync::Arc<Control>,
    pub(crate) presented_sab: std::sync::Arc<super::presented::PresentedSab>,
    pub(super) config: Config,
}

impl Region {
    pub(crate) fn new(c: Config) -> Result<Self> {
        if c.width == 0
            || c.height == 0
            || c.width > 16384
            || c.height > 16384
            || c.mode > Mode::Free
            || c.max_slots == 0
            || c.max_slots > 16777216
            || c.max_values <= crate::values::system_handles().len() as u32
            || c.max_values > 16777216
            || !c.ring_bytes.is_power_of_two()
            || c.ring_bytes < 64
            || c.ring_bytes > (1 << 30)
            || !c.event_capacity.is_power_of_two()
            || c.event_capacity > (1 << 24)
            || !c.input_capacity.is_power_of_two()
            || c.input_capacity > (1 << 24)
        {
            return Err(Error::InvalidConfig);
        }
        Ok(Self { control: Default::default(), presented_sab: Default::default(), config: c })
    }

    pub(super) fn dropped_inputs(&self) -> u32 {
        self.control.dropped.load(Ordering::Relaxed)
    }

    pub(super) fn frames_done(&self) -> u32 {
        self.control.frames_done.load(Ordering::Acquire)
    }

    pub(super) fn input(&self, input: Input) -> bool {
        if !boundary(&input) {
            if self.control.samples.load(Ordering::Relaxed) >= self.config.input_capacity {
                self.control.dropped.fetch_add(1, Ordering::Relaxed);
                return false;
            }
            self.control.samples.fetch_add(1, Ordering::Relaxed);
        }
        self.control.inputs.push(input);
        true
    }
}
