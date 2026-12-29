//! Allocation in the path mask atlas: shelf packing with a 1-pixel gap between regions.
//!
//! Every frame starts over: scene generation calls [`PathAtlas::reset`] at the start of a frame and [`PathAtlas::alloc`] for each path to draw; the backend clears the whole atlas and draws it
//! in this frame's mask pass ([`crate::scene::PathCover`]). Coverage is not cached across frames.
//!
//! When something does not fit, the side doubles first (up to `max`; allocated coordinates do not change, so doubling midway is fine; the backend enlarges the texture by the scene's
//! [`crate::scene::Scene::path_atlas_extent`]). If it still does not fit at `max`, returns None and the caller must report it explicitly (never drop silently).

use crate::backend::AtlasRect;

/// Gap between regions (texels)
pub const GAP: u32 = 1;

#[derive(Clone, Debug)]
pub struct PathAtlas {
    size: u32,
    max: u32,
    /// Top left and height of the current shelf (gap included)
    x: u32,
    y: u32,
    row_h: u32,
}

impl PathAtlas {
    /// The side starts at `size` and doubles up to `max` (texels)
    pub fn new(size: u32, max: u32) -> PathAtlas {
        let size = size.max(1);
        PathAtlas { size, max: max.max(size), x: 0, y: 0, row_h: 0 }
    }

    /// Current side length (does not shrink after doubling, so the backend texture is not rebuilt back and forth)
    pub fn size(&self) -> u32 {
        self.size
    }

    /// Start of a frame: all regions are void
    pub fn reset(&mut self) {
        self.x = 0;
        self.y = 0;
        self.row_h = 0;
    }

    /// Allocates a w × h texel region; None when it does not fit (even at `max`)
    pub fn alloc(&mut self, w: u32, h: u32) -> Option<AtlasRect> {
        if w == 0 || h == 0 {
            return None;
        }
        loop {
            let (x, y, row) = if self.x <= self.size.saturating_sub(w) {
                (self.x, self.y, self.row_h)
            } else {
                (0, self.y.checked_add(self.row_h)?, 0)
            };
            if w <= self.size && h <= self.size.saturating_sub(y) {
                self.x = (x + w).saturating_add(GAP);
                self.y = y;
                self.row_h = row.max(h.saturating_add(GAP));
                return Some(AtlasRect { x, y, w, h });
            }
            if self.size == self.max { return None; }
            self.size = self.size.saturating_mul(2).min(self.max);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn disjoint(a: &AtlasRect, b: &AtlasRect) -> bool {
        a.x + a.w + GAP <= b.x || b.x + b.w + GAP <= a.x || a.y + a.h + GAP <= b.y || b.y + b.h + GAP <= a.y
    }

    #[test]
    fn shelves_do_not_overlap_and_keep_a_gap() {
        let mut a = PathAtlas::new(64, 64);
        let mut got = Vec::new();
        for i in 0..20u32 {
            if let Some(r) = a.alloc(5 + i % 7, 3 + i % 5) {
                assert!(r.x + r.w <= 64 && r.y + r.h <= 64);
                got.push(r);
            }
        }
        assert!(got.len() >= 15);
        for i in 0..got.len() {
            for j in i + 1..got.len() {
                assert!(disjoint(&got[i], &got[j]), "{:?} {:?}", got[i], got[j]);
            }
        }
        a.reset();
        assert_eq!(a.alloc(10, 10), Some(AtlasRect { x: 0, y: 0, w: 10, h: 10 }));
        assert!(a.alloc(64, 64).is_none());
        assert_eq!(a.alloc(53, 64), Some(AtlasRect { x: 11, y: 0, w: 53, h: 64 }));
    }

    #[test]
    fn grows_up_to_max_then_refuses() {
        let mut a = PathAtlas::new(16, 64);
        let r1 = a.alloc(10, 10).unwrap();
        // Does not fit → double (existing regions stay)
        let r2 = a.alloc(30, 30).unwrap();
        assert_eq!(r1, AtlasRect { x: 0, y: 0, w: 10, h: 10 });
        assert!(a.size() >= 32 && disjoint(&r1, &r2));
        assert!(a.alloc(100, 1).is_none());
        assert_eq!(a.size(), 64);
        a.reset();
        assert_eq!(a.size(), 64);
    }
}
