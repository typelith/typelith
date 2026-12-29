//! Shared arithmetic handles used by both the standalone edit core and Lapis.
pub const SLOT_BASE: u64 = 16_777_216;
pub const MAX_GEN: u32 = 536_870_911;
const PAGE: usize = 4096;

pub trait Handle: Copy + Eq {
    fn new(slot: u32, generation: u32) -> Option<Self>;
    fn slot(self) -> u32;
    fn generation(self) -> u32;
}

macro_rules! handles {
    ($($name:ident),+) => {$(
        #[derive(Debug, PartialEq, Eq, Hash, Clone, Copy)]
        #[repr(transparent)]
        pub struct $name(u64);

        impl $name {
            pub fn new(slot: u32, generation: u32) -> Option<Self> {
                if slot == 0 || u64::from(slot) >= SLOT_BASE || !(1..=MAX_GEN).contains(&generation) {
                    return None;
                }
                Some(Self(u64::from(generation) * SLOT_BASE + u64::from(slot)))
            }
            pub fn from_number(value: f64) -> Option<Self> {
                let raw = value as u64;
                if raw as f64 != value || raw >= 1_u64 << 53 {
                    return None;
                }
                Self::new((raw % SLOT_BASE) as u32, (raw / SLOT_BASE) as u32)
            }
            pub fn raw(self) -> u64 { self.0 }
            pub fn slot(self) -> u32 { (self.0 % SLOT_BASE) as u32 }
            pub fn generation(self) -> u32 { (self.0 / SLOT_BASE) as u32 }
        }
        impl Handle for $name {
            fn new(slot: u32, generation: u32) -> Option<Self> { Self::new(slot, generation) }
            fn slot(self) -> u32 { self.slot() }
            fn generation(self) -> u32 { self.generation() }
        }
    )+}
}

handles!(NodeHandle, ImageHandle, ValueHandle, EditSessionId, AnimTicket);

/// Positive: occupied. Negative: next generation of a vacant slot. Zero:
/// never allocated, or permanently retired. No mutation on stale release.
pub struct HandlePool<H> {
    pages: Vec<Box<[i32; PAGE]>>,
    free: Vec<u32>,
    next: u32,
    ty: std::marker::PhantomData<H>,
}

impl<H> Default for HandlePool<H> {
    fn default() -> Self {
        Self { pages: Vec::new(), free: Vec::new(), next: 1, ty: std::marker::PhantomData }
    }
}

impl<H: Handle> HandlePool<H> {
    pub fn allocate(&mut self) -> Option<H> {
        self.allocate_below(SLOT_BASE as u32)
    }

    pub fn allocate_below(&mut self, limit: u32) -> Option<H> {
        let slot = if let Some(slot) = self.free.pop() {
            slot
        } else {
            if self.next >= limit || self.next as u64 == SLOT_BASE { return None; }
            let slot = self.next;
            self.next += 1;
            if self.pages.len() == slot as usize / PAGE {
                self.pages.push(Box::new([0; PAGE]));
            }
            slot
        };
        let entry = &mut self.pages[slot as usize / PAGE][slot as usize % PAGE];
        *entry = (-*entry).max(1);
        H::new(slot, *entry as u32)
    }

    pub fn current(&self, slot: u32) -> Option<H> {
        let i = slot as usize;
        let generation = self.pages.get(i / PAGE)?[i % PAGE];
        H::new(slot, generation as u32)
    }

    pub fn contains(&self, handle: H) -> bool {
        let i = handle.slot() as usize;
        self.pages.get(i / PAGE).is_some_and(|p| p[i % PAGE] == handle.generation() as i32)
    }

    pub fn release(&mut self, handle: H) -> bool {
        self.release_through(handle, MAX_GEN)
    }

    /// Shorter native ID domains must retire before a narrowing conversion
    /// could revive an old ID. The JS handle itself never wraps.
    pub fn release_through(&mut self, handle: H, last_generation: u32) -> bool {
        if !self.contains(handle) { return false; }
        let i = handle.slot() as usize;
        let entry = &mut self.pages[i / PAGE][i % PAGE];
        if handle.generation() >= last_generation.min(MAX_GEN) {
            *entry = 0;
        } else {
            *entry = -(*entry + 1);
            self.free.push(handle.slot());
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arithmetic_handles_survive_signed_and_unsigned_word_boundaries() {
        for generation in [1, 127, 128, 255, 256, 257, MAX_GEN] {
            let h = NodeHandle::new(0xffffff, generation).unwrap();
            assert_eq!(NodeHandle::from_number(h.raw() as f64), Some(h));
            assert_eq!(h.generation(), generation);
            assert_eq!(h.slot(), 0xffffff);
        }
        assert_eq!(NodeHandle::new(0xffffff, MAX_GEN).unwrap().raw(), (1 << 53) - 1);
        for invalid in [-1., 0., 1., f64::NAN, f64::INFINITY, 16_777_216., 16_777_217.5, 9_007_199_254_740_992.] {
            assert_eq!(NodeHandle::from_number(invalid), None);
        }
    }

    #[test]
    fn stale_release_never_frees_a_new_owner_or_revives_retired_slot() {
        let mut pool = HandlePool::<ValueHandle>::default();
        let first = pool.allocate().unwrap();
        for generation in 1..=512 {
            let h = ValueHandle::new(first.slot(), generation).unwrap();
            assert!(pool.release(h));
            assert!(!pool.release(h));
            let next = pool.allocate().unwrap();
            assert_eq!(next.slot(), first.slot());
            assert!(!pool.release(first));
            assert!(pool.contains(next));
        }
        pool.pages[0][1] = MAX_GEN as i32;
        let last = ValueHandle::new(1, MAX_GEN).unwrap();
        assert!(pool.release(last));
        assert!(!pool.contains(last));
        for _ in 0..PAGE {
            assert_ne!(pool.allocate().unwrap().slot(), 1);
        }
        assert_eq!(pool.pages.len(), 2);
    }
}
