//! Owner-thread timers. IDs never alias a reused slot, even at generation wrap.
use std::{
    collections::BinaryHeap,
    vec::Vec,
};
use core::cmp::Reverse;

pub type TimerId = u64;
struct Slot<T> {
    generation: u32,
    value: Option<T>,
    interval: u64,
    keep_alive: bool,
}
pub struct Timers<T> {
    slots: Vec<Slot<T>>,
    free: Vec<usize>,
    deadlines: BinaryHeap<Reverse<(u64, u64, TimerId)>>,
    armed: usize,
    keep_alive: usize,
    sequence: u64,
}
impl<T> Default for Timers<T> {
    fn default() -> Self {
        Self {
            slots: Vec::new(),
            free: Vec::new(),
            deadlines: BinaryHeap::new(),
            armed: 0,
            keep_alive: 0,
            sequence: 0,
        }
    }
}
impl<T: Copy> Timers<T> {
    pub fn arm(&mut self, value: T, deadline: u64, interval: u64) -> TimerId {
        let index = self.free.pop().unwrap_or_else(|| {
            self.slots.push(Slot {
                generation: 1,
                value: None,
                interval: 0,
                keep_alive: false,
            });
            self.slots.len() - 1
        });
        let slot = &mut self.slots[index];
        slot.value = Some(value);
        slot.interval = interval;
        slot.keep_alive = true;
        let id = ((slot.generation as u64) << 32) | (index as u64 + 1);
        self.armed += 1;
        self.keep_alive += 1;
        self.enqueue(deadline, id);
        id
    }
    fn enqueue(&mut self, deadline: u64, id: TimerId) {
        // A reused low slot must not jump ahead of an earlier equal-deadline
        // registration. Exhaustion is explicit rather than silently reordering.
        self.sequence = self
            .sequence
            .checked_add(1)
            .expect("timer sequence exhausted");
        self.deadlines.push(Reverse((deadline, self.sequence, id)));
    }
    fn slot(&self, id: TimerId) -> Option<&Slot<T>> {
        let index = (id as u32).checked_sub(1)? as usize;
        self.slots
            .get(index)
            .filter(|s| s.generation == (id >> 32) as u32 && s.value.is_some())
    }
    pub fn disarm(&mut self, id: TimerId) -> Option<T> {
        self.slot(id)?;
        let index = id as u32 as usize - 1;
        let slot = &mut self.slots[index];
        let value = slot.value.take();
        let keep_alive = slot.keep_alive;
        // Retire exhausted slots instead of making ancient IDs valid again.
        if slot.generation != u32::MAX {
            slot.generation += 1;
            self.free.push(index);
        }
        self.armed -= 1;
        self.keep_alive -= usize::from(keep_alive);
        // Bound cancelled heap tombstones without O(n) on every cancel.
        if self.deadlines.len() > self.armed.saturating_mul(2) + 64 {
            let heap = core::mem::take(&mut self.deadlines);
            self.deadlines = heap
                .into_iter()
                .filter(|Reverse((_, _, id))| self.slot(*id).is_some())
                .collect();
        }
        value
    }
    pub fn deadline(&mut self) -> Option<u64> {
        while let Some(&Reverse((at, _, id))) = self.deadlines.peek() {
            if self.slot(id).is_some() {
                return Some(at);
            }
            self.deadlines.pop();
        }
        None
    }
    /// Returns (value, removed). One-shots transfer ownership to the caller.
    /// Intervals retain their registration and requeue the same ID before dispatch,
    /// so the caller must hold a separate reference across a self-cancelling call.
    /// Measure from dispatch start, skipping missed ticks without callback-end drift.
    pub fn due(&mut self, now: u64) -> Option<(T, bool)> {
        if self.deadline()? > now {
            return None;
        }
        let Reverse((_, _, id)) = self.deadlines.pop()?;
        let slot = self.slot(id)?;
        let value = slot.value?;
        let interval = slot.interval;
        if interval == 0 {
            self.disarm(id);
        } else {
            self.enqueue(now.saturating_add(interval), id);
        }
        Some((value, interval == 0))
    }
    /// Whether the loop waits for this timer (a new one: yes). One that it does not wait for is still due on time while
    /// something else keeps the loop running.
    pub fn set_keep_alive(&mut self, id: TimerId, keep: bool) -> bool {
        if self.slot(id).is_none() {
            return false;
        }
        let slot = &mut self.slots[id as u32 as usize - 1];
        self.keep_alive -= usize::from(slot.keep_alive);
        slot.keep_alive = keep;
        self.keep_alive += usize::from(keep);
        true
    }
    pub fn keep_alive(&self) -> usize {
        self.keep_alive
    }
    pub fn is_empty(&self) -> bool {
        self.armed == 0
    }
    pub fn drain(&mut self) -> impl Iterator<Item = T> + '_ {
        self.deadlines.clear();
        self.free.clear();
        self.armed = 0;
        self.keep_alive = 0;
        self.slots.iter_mut().filter_map(|s| s.value.take())
    }
}
