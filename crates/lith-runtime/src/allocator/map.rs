//! Address -> owning small page / large range, maintained incrementally by the
//! allocator (page map, large allocate / free, attach). Conservative root
//! resolution is O(1) per word and no collection rebuilds an index.
//!
//! Radix over 64 KiB granules (PAGE_SIZE) below ADDRESS_LIMIT: 12 + 10 + 10
//! bits. A leaf entry is 0 (not ours), PAGE (a small page of this allocator) or
//! a bucket id + FIRST_BUCKET: the large ranges whose inclusive [start, end]
//! intersects that granule, sorted by start. Nothing here dereferences heap
//! memory; callers read headers only after the map established ownership.
use super::PAGE_SIZE;
use crate::platform::memory::ADDRESS_LIMIT;
use std::{boxed::Box, vec, vec::Vec};

const GRANULE_BITS: u32 = PAGE_SIZE.trailing_zeros();
const LEAF_BITS: u32 = 10;
const MID_BITS: u32 = 10;
const TOP_BITS: u32 = ADDRESS_LIMIT.trailing_zeros() - GRANULE_BITS - LEAF_BITS - MID_BITS;
const LEAF: usize = 1 << LEAF_BITS;
const MID: usize = 1 << MID_BITS;
const TOP: usize = 1 << TOP_BITS;
const _: () = assert!(1 << GRANULE_BITS == PAGE_SIZE);
const _: () = assert!(ADDRESS_LIMIT.is_power_of_two());

pub const NONE: u32 = 0;
pub const PAGE: u32 = 1;
const FIRST_BUCKET: u32 = 2;

type Leaf = [u32; LEAF];
type Mid = [Option<Box<Leaf>>; MID];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LargeRange {
    /// LargeNode address (object - LARGE_PREFIX).
    pub start: usize,
    /// One past the allocation; inclusive, as the old sorted index treated it.
    pub end: usize,
    pub object: usize,
}

pub struct AddressMap {
    top: Option<Box<[Option<Box<Mid>>; TOP]>>,
    buckets: Vec<Vec<LargeRange>>,
    free_buckets: Vec<u32>,
}
impl Default for AddressMap {
    fn default() -> Self {
        Self::new()
    }
}
impl AddressMap {
    pub const fn new() -> Self {
        Self {
            top: None,
            buckets: Vec::new(),
            free_buckets: Vec::new(),
        }
    }
    #[inline(always)]
    pub fn entry(&self, address: usize) -> u32 {
        if address >= ADDRESS_LIMIT {
            return NONE;
        }
        let g = address >> GRANULE_BITS;
        let Some(top) = &self.top else {
            return NONE;
        };
        let Some(mid) = &top[g >> (LEAF_BITS + MID_BITS)] else {
            return NONE;
        };
        let Some(leaf) = &mid[(g >> LEAF_BITS) & (MID - 1)] else {
            return NONE;
        };
        leaf[g & (LEAF - 1)]
    }
    /// Large ranges touching the granule of an entry returned by `entry`.
    #[inline(always)]
    pub fn bucket(&self, entry: u32) -> &[LargeRange] {
        &self.buckets[(entry - FIRST_BUCKET) as usize]
    }
    /// The large range owning `address` (inclusive end), if any.
    #[inline]
    pub fn large(&self, address: usize) -> Option<LargeRange> {
        let entry = self.entry(address);
        if entry < FIRST_BUCKET {
            return None;
        }
        let bucket = self.bucket(entry);
        let i = bucket.partition_point(|r| r.start <= address);
        if i == 0 || address > bucket[i - 1].end {
            return None;
        }
        Some(bucket[i - 1])
    }
    /// Nearest large range ending in [address - near, address) and the nearest
    /// starting in (address, address + near], per the old sorted-index rule:
    /// predecessor (last start <= address) first, else successor.
    pub fn large_near(&self, address: usize, near: usize) -> Option<LargeRange> {
        let low = address.saturating_sub(near) >> GRANULE_BITS;
        let high = address.saturating_add(near).min(ADDRESS_LIMIT - 1) >> GRANULE_BITS;
        let mut before: Option<LargeRange> = None;
        let mut after: Option<LargeRange> = None;
        for g in low..=high {
            let entry = self.entry(g << GRANULE_BITS);
            if entry < FIRST_BUCKET {
                continue;
            }
            for &r in self.bucket(entry) {
                if r.start <= address {
                    if before.is_none_or(|b| r.start > b.start) {
                        before = Some(r);
                    }
                } else if after.is_none_or(|a| r.start < a.start) {
                    after = Some(r);
                }
            }
        }
        if let Some(b) = before {
            if address > b.end && address - b.end <= near {
                return Some(b);
            }
        }
        after.filter(|a| a.start - address <= near)
    }
    fn slot(&mut self, granule: usize) -> &mut u32 {
        let top = self.top.get_or_insert_with(|| {
            vec![None; TOP]
                .into_boxed_slice()
                .try_into()
                .unwrap_or_else(|_| unreachable!())
        });
        let mid = top[granule >> (LEAF_BITS + MID_BITS)].get_or_insert_with(|| {
            vec![None; MID]
                .into_boxed_slice()
                .try_into()
                .unwrap_or_else(|_| unreachable!())
        });
        let leaf = mid[(granule >> LEAF_BITS) & (MID - 1)].get_or_insert_with(|| {
            vec![0u32; LEAF]
                .into_boxed_slice()
                .try_into()
                .unwrap_or_else(|_| unreachable!())
        });
        &mut leaf[granule & (LEAF - 1)]
    }
    /// `page` is PAGE_SIZE-aligned and exclusively this allocator's.
    ///
    /// A large range's inclusive end (one past its storage) may equal a page
    /// address; that is the only possible sharing of a granule. The page wins,
    /// as it did in the old index (pages were searched first): such a range
    /// does not resolve its one-past word, and is skipped there on removal.
    pub fn insert_page(&mut self, page: usize) {
        debug_assert_eq!(page % PAGE_SIZE, 0);
        let entry = *self.slot(page >> GRANULE_BITS);
        if entry >= FIRST_BUCKET {
            let id = entry - FIRST_BUCKET;
            let bucket = &mut self.buckets[id as usize];
            assert!(
                bucket.iter().all(|r| r.end == page),
                "GC address map: page overlaps a large object"
            );
            bucket.clear();
            self.free_buckets.push(id);
        } else {
            assert_eq!(entry, NONE, "GC address map: page mapped twice");
        }
        *self.slot(page >> GRANULE_BITS) = PAGE;
    }
    /// Restore a displaced inclusive end from the preceding granule. The
    /// corresponding range may already have been freed while PAGE owned it.
    pub fn remove_page(&mut self, page: usize) {
        debug_assert_eq!(page % PAGE_SIZE, 0);
        let slot = self.slot(page >> GRANULE_BITS);
        assert_eq!(*slot, PAGE, "GC address map: unknown page");
        *slot = NONE;
        if let Some(range) = page.checked_sub(1).and_then(|w| self.large(w)) {
            if range.end == page {
                self.insert_range_at(page >> GRANULE_BITS, range);
            }
        }
    }
    pub fn insert_large(&mut self, range: LargeRange) {
        debug_assert!(range.start < range.end && range.end < ADDRESS_LIMIT);
        for g in range.start >> GRANULE_BITS..=range.end >> GRANULE_BITS {
            self.insert_range_at(g, range);
        }
    }
    fn insert_range_at(&mut self, g: usize, range: LargeRange) {
        let entry = *self.slot(g);
        let id = match entry {
            NONE => {
                let id = self.free_buckets.pop().unwrap_or_else(|| {
                    self.buckets.push(Vec::new());
                    (self.buckets.len() - 1) as u32
                });
                *self.slot(g) = id + FIRST_BUCKET;
                id
            }
            PAGE => {
                assert_eq!(
                    range.end,
                    g << GRANULE_BITS,
                    "GC address map: large object overlaps a page"
                );
                return;
            }
            bucket => bucket - FIRST_BUCKET,
        };
        let bucket = &mut self.buckets[id as usize];
        let i = bucket.partition_point(|r| r.start < range.start);
        bucket.insert(i, range);
    }
    pub fn remove_large(&mut self, start: usize, end: usize) {
        for g in start >> GRANULE_BITS..=end >> GRANULE_BITS {
            let entry = *self.slot(g);
            if entry == PAGE && end == g << GRANULE_BITS {
                continue;
            }
            assert!(
                entry >= FIRST_BUCKET,
                "GC address map: unknown large object"
            );
            let id = entry - FIRST_BUCKET;
            let bucket = &mut self.buckets[id as usize];
            let i = bucket
                .binary_search_by_key(&start, |r| r.start)
                .expect("GC address map: unknown large object");
            bucket.remove(i);
            if bucket.is_empty() {
                *self.slot(g) = NONE;
                self.free_buckets.push(id);
            }
        }
    }
}
