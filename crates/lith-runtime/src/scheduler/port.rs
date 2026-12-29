//! Owner-thread adapter registrations. Reserved IDs have generation zero.
use std::vec::Vec;
use lith_abi::{PortId, FIRST_DYNAMIC_PORT, PORT_KEEP_ALIVE, PORT_ONCE};
struct Slot<T> {
    generation: u32,
    adapter: Option<T>,
    flags: u32,
}
pub struct Ports<T> {
    slots: Vec<Slot<T>>,
    free: Vec<usize>,
    keep_alive: usize,
}
impl<T> Default for Ports<T> {
    fn default() -> Self {
        Self {
            slots: (0..FIRST_DYNAMIC_PORT)
                .map(|_| Slot {
                    generation: 0,
                    adapter: None,
                    flags: 0,
                })
                .collect(),
            free: Vec::new(),
            keep_alive: 0,
        }
    }
}
impl<T: Copy> Ports<T> {
    pub fn predefined(id: PortId) -> bool {
        id.0 > 0 && id.0 < FIRST_DYNAMIC_PORT as u64
    }
    pub fn open(&mut self, adapter: T, flags: u32) -> PortId {
        let index = self.free.pop().unwrap_or_else(|| {
            self.slots.push(Slot {
                generation: 1,
                adapter: None,
                flags: 0,
            });
            self.slots.len() - 1
        });
        let slot = &mut self.slots[index];
        slot.adapter = Some(adapter);
        slot.flags = flags;
        self.keep_alive += usize::from(flags & PORT_KEEP_ALIVE != 0);
        PortId(((slot.generation as u64) << 32) | index as u64)
    }
    pub fn bind(&mut self, id: PortId, adapter: T, flags: u32) -> Option<T> {
        assert!(Self::predefined(id));
        let old = self.close(id);
        let slot = &mut self.slots[id.0 as usize];
        slot.adapter = Some(adapter);
        slot.flags = flags;
        self.keep_alive += usize::from(flags & PORT_KEEP_ALIVE != 0);
        old
    }
    fn slot(&self, id: PortId) -> Option<&Slot<T>> {
        if id.0 == 0 {
            return None;
        }
        self.slots
            .get(id.0 as u32 as usize)
            .filter(|s| s.generation == (id.0 >> 32) as u32 && s.adapter.is_some())
    }
    pub fn contains(&self, id: PortId) -> bool {
        self.slot(id).is_some()
    }
    pub fn close(&mut self, id: PortId) -> Option<T> {
        self.slot(id)?;
        let index = id.0 as u32 as usize;
        let slot = &mut self.slots[index];
        self.keep_alive -= usize::from(slot.flags & PORT_KEEP_ALIVE != 0);
        let old = slot.adapter.take();
        if index >= FIRST_DYNAMIC_PORT as usize && slot.generation != u32::MAX {
            slot.generation += 1;
            self.free.push(index);
        }
        old
    }
    pub fn set_keep_alive(&mut self, id: PortId, keep: bool) -> bool {
        if self.slot(id).is_none() {
            return false;
        }
        let slot = &mut self.slots[id.0 as u32 as usize];
        self.keep_alive -= usize::from(slot.flags & PORT_KEEP_ALIVE != 0);
        slot.flags = (slot.flags & !PORT_KEEP_ALIVE) | if keep { PORT_KEEP_ALIVE } else { 0 };
        self.keep_alive += usize::from(keep);
        true
    }
    pub fn delivery(&mut self, id: PortId) -> Option<(T, bool)> {
        let slot = self.slot(id)?;
        let value = slot.adapter?;
        let once = slot.flags & PORT_ONCE != 0;
        if once {
            self.close(id);
        }
        Some((value, once))
    }
    pub fn keep_alive(&self) -> usize {
        self.keep_alive
    }
    pub fn drain(&mut self) -> impl Iterator<Item = T> + '_ {
        self.keep_alive = 0;
        self.slots.iter_mut().filter_map(|s| s.adapter.take())
    }
}
