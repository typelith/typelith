//! Single Render producer → UI snapshots. Completion records have independent
//! storage and their original positions; the consumer merges the two streams
//! without reordering a start/end pair or guessing a completion from a clock.
#![forbid(unsafe_code)]
use crate::wire::{Event, CompositorEventKind};
use parking_lot::Mutex;
use std::collections::VecDeque;

#[derive(Clone, Copy)]
pub(crate) struct EventBatch {
    end: u64,
}

struct Queued {
    event: Event,
    #[cfg(feature = "os-tester")]
    input_seq: u64,
}

struct Pending {
    head: u64,
    frozen: u64,
    ordinary: VecDeque<Queued>,
    completions: VecDeque<(u64, Queued)>,
}

impl Pending {
    fn tail(&self) -> u64 {
        self.head + self.ordinary.len() as u64 + self.completions.len() as u64
    }
}

pub(crate) struct Events {
    pending: Mutex<Pending>,
    capacity: usize,
}

impl Events {
    pub(super) fn new(capacity: usize) -> Self {
        Self {
            pending: Mutex::new(Pending {
                head: 0,
                frozen: 0,
                ordinary: VecDeque::with_capacity(capacity),
                completions: VecDeque::new(),
            }),
            capacity,
        }
    }
    pub(crate) fn has_pending(&self) -> bool {
        let q = self.pending.lock();
        !q.ordinary.is_empty() || !q.completions.is_empty()
    }
    pub(crate) fn push(&self, e: Event) {
        let mut q = self.pending.lock();
        let tail = q.tail();
        let queued = Queued {
            event: e,
            #[cfg(feature = "os-tester")]
            input_seq: crate::telemetry::emitting(),
        };
        if matches!(e.kind, CompositorEventKind::AnimationEnd | CompositorEventKind::Removed | CompositorEventKind::ValueEnd | CompositorEventKind::ExitSettled | CompositorEventKind::MenuResult) {
            q.completions.push_back((tail, queued));
            return;
        }
        // A free-running renderer can emit many frames while UI sleeps. Only
        // collapse adjacent snapshots of the same scene outside a frozen batch.
        if e.kind == CompositorEventKind::Frame && q.ordinary.len() >= self.capacity && tail > q.frozen
            && q.completions.back().is_none_or(|(i, _)| *i + 1 < tail)
        {
            if let Some(last) = q.ordinary.back_mut() {
                if (last.event.kind, last.event.id, last.event.seq) == (e.kind, e.id, e.seq) {
                    *last = queued;
                    return;
                }
            }
        }
        q.ordinary.push_back(queued);
    }
    #[cfg_attr(not(feature = "rt"), allow(dead_code))]
    pub(super) fn snapshot(&self, limit: u32) -> EventBatch {
        let mut q = self.pending.lock();
        let end = q.tail().min(q.head + u64::from(limit));
        q.frozen = q.frozen.max(end);
        EventBatch { end }
    }
    pub(super) fn pop(&self, batch: Option<EventBatch>) -> Option<Event> {
        let mut q = self.pending.lock();
        if batch.is_some_and(|b| q.head >= b.end) {
            return None;
        }
        let event = if q.completions.front().is_some_and(|(i, _)| *i == q.head) {
            q.completions.pop_front()?.1
        } else {
            q.ordinary.pop_front()?
        };
        q.head += 1;
        #[cfg(feature = "os-tester")]
        crate::telemetry::dequeued(event.input_seq);
        Some(event.event)
    }
}
