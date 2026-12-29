//! LRU offscreen layer cache pool with capacity, memory budget, and idle-age eviction.
//! Keeps GPU render-target memory and descriptor sets bounded across resize/scale animations.

pub const DEFAULT_MAX_LAYERS: usize = 64;
pub const DEFAULT_MAX_BYTES: u64 = 64 * 1024 * 1024;
pub const DEFAULT_MAX_IDLE_FRAMES: u64 = 60;

struct Entry<T> {
    width: u32,
    height: u32,
    bytes: u64,
    last_used_frame: u64,
    in_use: bool,
    value: T,
}

pub struct LayerPool<T> {
    entries: Vec<Option<Entry<T>>>,
    live_count: usize,
    total_bytes: u64,
    frame: u64,
    max_layers: usize,
    max_bytes: u64,
    max_idle_frames: u64,
}

impl<T> Default for LayerPool<T> {
    fn default() -> Self {
        Self::new(DEFAULT_MAX_LAYERS, DEFAULT_MAX_BYTES, DEFAULT_MAX_IDLE_FRAMES)
    }
}

impl<T> LayerPool<T> {
    pub fn new(max_layers: usize, max_bytes: u64, max_idle_frames: u64) -> Self {
        Self {
            entries: Vec::new(),
            live_count: 0,
            total_bytes: 0,
            frame: 0,
            max_layers,
            max_bytes,
            max_idle_frames,
        }
    }

    #[inline]
    pub fn layer_bytes(width: u32, height: u32) -> u64 {
        (width as u64) * (height as u64) * 4
    }

    /// Marks the start of a new frame: increments the frame counter and releases all layers for reuse.
    pub fn begin_frame(&mut self) {
        self.frame = self.frame.wrapping_add(1);
        for e in self.entries.iter_mut().flatten() {
            e.in_use = false;
        }
    }


    /// A later pass on the same queue may overwrite this texture once the last
    /// composite sampling it has been encoded. The command buffer retains it.
    pub fn release_after_read(&mut self, slot: usize) {
        self.entries[slot].as_mut().unwrap().in_use = false;
    }

    /// Reuses an unused layer matching `(width, height)`, marking it in-use for the current frame.
    pub fn acquire(&mut self, width: u32, height: u32) -> Option<usize> {
        let mut best: Option<(usize, u64)> = None;
        for (idx, slot) in self.entries.iter().enumerate() {
            if let Some(e) = slot {
                if !e.in_use
                    && e.width == width
                    && e.height == height
                    && best.is_none_or(|(_, f)| e.last_used_frame > f)
                {
                    best = Some((idx, e.last_used_frame));
                }
            }
        }
        let (idx, _) = best?;
        let e = self.entries[idx].as_mut().unwrap();
        e.in_use = true;
        e.last_used_frame = self.frame;
        Some(idx)
    }

    /// Evicts least-recently-used idle entries if inserting `(width, height)` would exceed caps.
    pub fn evict_for_insert(&mut self, width: u32, height: u32, mut destroy: impl FnMut(T)) {
        let add_bytes = Self::layer_bytes(width, height);
        while self.live_count >= self.max_layers || self.total_bytes.saturating_add(add_bytes) > self.max_bytes {
            let Some(victim) = self.lru_unused_slot() else { break };
            self.remove_slot(victim, &mut destroy);
        }
    }

    /// Inserts a newly allocated layer into a free slot (never shifting existing in-use indices).
    pub fn insert(&mut self, width: u32, height: u32, value: T) -> usize {
        let bytes = Self::layer_bytes(width, height);
        let entry = Entry {
            width,
            height,
            bytes,
            last_used_frame: self.frame,
            in_use: true,
            value,
        };
        self.live_count += 1;
        self.total_bytes += bytes;
        if let Some(slot) = self.entries.iter().position(Option::is_none) {
            self.entries[slot] = Some(entry);
            slot
        } else {
            self.entries.push(Some(entry));
            self.entries.len() - 1
        }
    }

    /// Evicts unused entries older than `max_idle_frames` or exceeding pool capacity/byte budgets.
    pub fn evict_idle(&mut self, mut destroy: impl FnMut(T)) {
        for idx in 0..self.entries.len() {
            let stale = match &self.entries[idx] {
                Some(e) if !e.in_use => self.frame.saturating_sub(e.last_used_frame) > self.max_idle_frames,
                _ => false,
            };
            if stale {
                self.remove_slot(idx, &mut destroy);
            }
        }
        // What this frame drew with stays, over the budget or not: the next frame would make it again.
        while self.live_count > self.max_layers || self.total_bytes > self.max_bytes {
            let old = self.lru_unused_slot().filter(|&i| self.entries[i].as_ref().is_some_and(|e| e.last_used_frame != self.frame));
            let Some(victim) = old else { break };
            self.remove_slot(victim, &mut destroy);
        }
    }

    #[inline]
    pub fn get(&self, slot: usize) -> &T {
        &self.entries[slot].as_ref().expect("layer slot empty").value
    }

    pub fn len(&self) -> usize {
        self.live_count
    }

    pub fn is_empty(&self) -> bool {
        self.live_count == 0
    }

    pub fn total_bytes(&self) -> u64 {
        self.total_bytes
    }

    pub fn drain(&mut self) -> Vec<T> {
        self.live_count = 0;
        self.total_bytes = 0;
        self.entries.drain(..).flatten().map(|e| e.value).collect()
    }

    fn lru_unused_slot(&self) -> Option<usize> {
        let mut victim: Option<(usize, u64)> = None;
        for (idx, slot) in self.entries.iter().enumerate() {
            if let Some(e) = slot {
                if !e.in_use && victim.is_none_or(|(_, oldest)| e.last_used_frame < oldest) {
                    victim = Some((idx, e.last_used_frame));
                }
            }
        }
        victim.map(|(idx, _)| idx)
    }

    fn remove_slot(&mut self, slot: usize, destroy: &mut impl FnMut(T)) {
        if let Some(e) = self.entries[slot].take() {
            self.live_count -= 1;
            self.total_bytes -= e.bytes;
            destroy(e.value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_reuses_layers_after_the_last_reader() {
        let mut pool = LayerPool::default();
        pool.begin_frame();
        let a = pool.insert(16, 16, 10);
        let b = pool.insert(16, 16, 20);
        assert_eq!(pool.acquire(16, 16), None);
        pool.release_after_read(a);
        assert_eq!(pool.acquire(16, 16), Some(a));
        assert_eq!(pool.acquire(16, 16), None);
        assert_eq!(*pool.get(b), 20);
        assert_eq!(pool.len(), 2);
    }

    #[test]
    fn reuses_matching_dimensions_and_tracks_lru() {
        let mut pool = LayerPool::new(4, 1024 * 1024, 10);
        let mut destroyed = Vec::new();

        pool.begin_frame();
        assert!(pool.acquire(100, 100).is_none());
        let s0 = pool.insert(100, 100, 1);
        let s1 = pool.insert(200, 100, 2);
        assert_eq!((*pool.get(s0), *pool.get(s1)), (1, 2));
        assert_eq!(pool.len(), 2);

        pool.begin_frame();
        assert_eq!(pool.acquire(100, 100), Some(s0));
        assert_eq!(pool.acquire(200, 100), Some(s1));
        assert!(pool.acquire(100, 100).is_none()); // already in use this frame
        pool.evict_idle(|v| destroyed.push(v));
        assert!(destroyed.is_empty());
    }

    #[test]
    fn evicts_lru_on_count_and_byte_caps_without_shifting_active_slots() {
        let mut pool = LayerPool::new(3, 1024, 100);
        let mut destroyed = Vec::new();

        // Frame 1: allocate 10x10 (400B) and 12x10 (480B)
        pool.begin_frame();
        let s0 = pool.insert(10, 10, "a");
        let s1 = pool.insert(12, 10, "b");
        assert_ne!(s0, s1);
        assert_eq!(pool.total_bytes(), 880);

        // Frame 2: touch s1 ("b"), making s0 ("a") the LRU entry
        pool.begin_frame();
        assert_eq!(pool.acquire(12, 10), Some(s1));

        // Frame 3: keep s1 ("b") active and insert 10x10 ("c"): exceeds 1024B -> evicts s0 ("a")
        pool.begin_frame();
        assert_eq!(pool.acquire(12, 10), Some(s1));
        pool.evict_for_insert(10, 10, |v| destroyed.push(v));
        assert_eq!(destroyed, vec!["a"]);
        let s2 = pool.insert(10, 10, "c");
        assert_eq!(*pool.get(s1), "b");
        assert_eq!(*pool.get(s2), "c");
        assert_eq!(pool.len(), 2);
        assert_eq!(pool.total_bytes(), 880);
    }

    #[test]
    fn the_layers_of_one_frame_outlive_it_over_the_budget() {
        let mut pool = LayerPool::new(8, 1000, 100);
        pool.begin_frame();
        let (a, b) = (pool.insert(10, 20, "a"), pool.insert(20, 10, "b"));
        pool.release_after_read(a);
        pool.release_after_read(b);
        let mut destroyed = Vec::new();
        pool.evict_idle(|v| destroyed.push(v));
        assert!(destroyed.is_empty());
        // One of them is drawn with again: the other goes.
        pool.begin_frame();
        assert_eq!(pool.acquire(20, 10), Some(b));
        pool.evict_idle(|v| destroyed.push(v));
        assert_eq!(destroyed, ["a"]);
    }

    #[test]
    fn evicts_idle_layers_and_caps_growth_across_animation_frames() {
        let mut pool = LayerPool::new(8, 128 * 1024, 15);
        let mut next_id = 0u64;
        let mut live = 0isize;

        for frame in 0..200u32 {
            pool.begin_frame();
            let w = 32 + (frame % 40);
            let h = 32 + (frame % 40);
            if pool.acquire(w, h).is_none() {
                pool.evict_for_insert(w, h, |_| live -= 1);
                next_id += 1;
                live += 1;
                pool.insert(w, h, next_id);
            }
            pool.evict_idle(|_| live -= 1);
            assert!(pool.len() <= 8, "pool len {} exceeded cap", pool.len());
            assert!(pool.total_bytes() <= 128 * 1024);
            assert_eq!(live as usize, pool.len());
        }

        // Advance past idle age with no layer acquisitions -> all layers evicted
        for _ in 0..20 {
            pool.begin_frame();
            pool.evict_idle(|_| live -= 1);
        }
        assert_eq!(pool.len(), 0);
        assert_eq!(pool.total_bytes(), 0);
        assert_eq!(live, 0);
    }
}
