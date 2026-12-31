//! Single-owner, non-moving size-class allocator. No collection or locks here.
use crate::{debug_hooks, platform::memory::{self, Region}};
use std::{collections::BTreeMap, vec::Vec};
use core::{mem, ptr};
use lith_abi::{ObjectHeader, HF_LARGE_BLOCK, HF_STATIC, TYPE_ID_MASK};
use map::{AddressMap, LargeRange};

pub mod map;

pub const PAGE_SIZE: usize = 65536;
pub const PAGE_HEADER: usize = 64;
pub const SMALL_MAX: usize = 512;
pub const CLASS_COUNT: usize = SMALL_MAX / 16;
const KEEP_EMPTY_PAGES: usize = 64;
const IN_PARTIAL: u16 = 1;
// Freeing from a full page always leaves another live block.
const _: () = assert!((PAGE_SIZE - PAGE_HEADER) / SMALL_MAX >= 2);

#[repr(C)]
pub struct Page {
    pub next: *mut Page,
    pub prev_partial: *mut Page,
    pub next_partial: *mut Page,
    pub free_head: *mut ObjectHeader,
    pub block_size: u32,
    pub block_count: u32,
    pub live_count: u32,
    /// Allocated blocks of this page held in the GC's verify-stack quarantine (retired: poisoned, type id 0, never
    /// yielded by `objects`), counted by gc::debug's retire / trim. `objects` scans a page only up to its last block
    /// that can be yielded, and skips a page whose allocations are all retired.
    pub retired_count: u32,
    pub gc_base: u32,
    pub size_class: u16,
    pub page_flags: u16,
    reserved: [u8; 8],
}
#[repr(C, align(16))]
pub struct LargeNode {
    pub prev: *mut LargeNode,
    pub next: *mut LargeNode,
    pub total_bytes: usize,
    pub gc_index: u32,
    reserved: u32,
}
const _: () = assert!(mem::size_of::<Page>() == PAGE_HEADER);
pub const LARGE_PREFIX: usize = mem::size_of::<LargeNode>();
const _: () = assert!(LARGE_PREFIX == 32 && mem::align_of::<LargeNode>() == 16);

impl LargeNode {
    fn range(&self) -> LargeRange {
        let start = ptr::from_ref(self) as usize;
        LargeRange { start, end: start + self.total_bytes, object: start + LARGE_PREFIX }
    }
}

/// Only call for small-page addresses; large objects have no Page header.
#[inline(always)]
pub fn page_of(address: *const ObjectHeader) -> *mut Page {
    ((address as usize) & !(PAGE_SIZE - 1)) as *mut Page
}

/// The page of its region: alone, or in the middle of the padding of `set_guarded`.
fn page_in(region: &Region) -> *mut Page {
    unsafe { region.as_ptr().add((region.len() - PAGE_SIZE) / 2).cast() }
}

/// Called only with an empty free list. Every previously linked block is
/// then live (including quarantined blocks), so live_count is also the
/// start of the untouched suffix. Avoid touching a whole page on first use.
#[cold]
unsafe fn link_batch(page: *mut Page) {
    let stride = (*page).block_size as usize;
    let start = (*page).live_count as usize;
    let count = ((*page).block_count as usize - start).min(64);
    debug_assert_ne!(count, 0);
    let mut block = page.cast::<u8>().add(PAGE_HEADER + start * stride);
    (*page).free_head = block.cast();
    for _ in 1..count {
        let next = block.add(stride);
        block.add(8).cast::<*mut ObjectHeader>().write(next.cast());
        block = next;
    }
    block.add(8).cast::<*mut ObjectHeader>().write(ptr::null_mut());
}

pub struct Allocator {
    /// Pages with a free block. All null while `sampled`: then every small birth calls `acquire_page`, which reports it, and the way
    /// that all other programs take has no check for a sampler.
    partial_pages: [*mut Page; CLASS_COUNT],
    /// Those pages while `sampled`.
    sampled_pages: [*mut Page; CLASS_COUNT],
    empty_pages: Vec<*mut Page>,
    pages: *mut Page,
    regions: Vec<Region>,
    large: *mut LargeNode,
    large_count: usize,
    guarded: bool,
    large_regions: BTreeMap<usize, Region>,
    retired_regions: BTreeMap<usize, Region>,
    /// Every page and live large range, kept current by map / free / attach.
    map: AddressMap,
    /// Raw frees can bypass ZCT consumption. Validate outstanding entries before reading.
    pub(crate) zct_invalidated: bool,
    pub live_bytes: usize,
    /// Cumulative GC block charges on this allocator. Reuse counts again,
    /// adoption and frees do not count as allocations.
    pub(crate) allocated_bytes: u64,
    /// A client of the inspector samples the births of this heap.
    sampled: bool,
    #[cfg(test)]
    pub(crate) allocation_requests: usize,
    #[cfg(test)]
    pub(crate) fail_at: Option<usize>,
    #[cfg(test)]
    pub(crate) whole_heap_walks: core::cell::Cell<usize>,
}
impl Default for Allocator {
    fn default() -> Self {
        Self::new()
    }
}
impl Allocator {
    pub const fn new() -> Self {
        Self {
            partial_pages: [ptr::null_mut(); CLASS_COUNT],
            sampled_pages: [ptr::null_mut(); CLASS_COUNT],
            empty_pages: Vec::new(),
            pages: ptr::null_mut(),
            regions: Vec::new(),
            large: ptr::null_mut(),
            large_count: 0,
            guarded: false,
            large_regions: BTreeMap::new(),
            retired_regions: BTreeMap::new(),
            map: AddressMap::new(),
            zct_invalidated: false,
            live_bytes: 0,
            allocated_bytes: 0,
            sampled: false,
            #[cfg(test)]
            allocation_requests: 0,
            #[cfg(test)]
            fail_at: None,
            #[cfg(test)]
            whole_heap_walks: core::cell::Cell::new(0),
        }
    }
    /// Padding around every page and large block that is mapped from now on, so that near-miss detection cannot take a
    /// pointer into a mapping beside the heap, such as the stack of a Worker, for one of the heap; ownership records
    /// survive toggles.
    pub fn set_guarded(&mut self, enabled: bool) {
        self.guarded = enabled;
    }
    pub(crate) fn guarded(&self) -> bool {
        self.guarded
    }
    pub fn retired_bytes(&self) -> usize {
        self.retired_regions.values().map(Region::len).sum()
    }
    pub fn page_count(&self) -> usize {
        self.regions.len()
    }
    pub fn large_count(&self) -> usize {
        self.large_count
    }
    pub fn contains_page(&self, page: *const Page) -> bool {
        (page as usize).is_multiple_of(PAGE_SIZE) && self.map.entry(page as usize) == map::PAGE
    }
    /// The block of this allocator containing `word` (small: its slot; large:
    /// inclusive [LargeNode, end]), or None. Reads only page headers whose
    /// ownership the map established, never the block itself: the block may be
    /// free (TYPE_NONE) and the caller must check its header.
    #[inline(always)]
    pub fn block_of(&self, word: usize) -> Option<*mut ObjectHeader> {
        match self.map.entry(word) {
            map::NONE => None,
            map::PAGE => unsafe {
                let page = page_of(word as *const ObjectHeader);
                let base = page as usize + PAGE_HEADER;
                if word < base {
                    return None;
                }
                let block = (*page).block_size as usize;
                let i = (word - base) / block;
                if i >= (*page).block_count as usize {
                    return None;
                }
                Some((base + i * block) as *mut ObjectHeader)
            },
            _ => self.map.large(word).map(|r| r.object as *mut ObjectHeader),
        }
    }
    /// Exact live object start, unlike conservative roots that allow interior
    /// addresses. Read only the slot resolved by this allocator's address map.
    #[inline]
    pub(crate) fn owns_object(&self, ptr: *const ObjectHeader) -> bool {
        self.block_of(ptr as usize).is_some_and(|block| {
            block.cast_const() == ptr && unsafe { (*block).type_and_flags & TYPE_ID_MASK != 0 }
        })
    }
    /// Exclude freed slots, interior addresses and inaccessible guard mappings
    /// before falling back to the managed-value contract for static literals.
    pub(crate) fn contains_address(&self, address: usize) -> bool {
        self.map.entry(address) == map::PAGE || self.map.large(address).is_some()
            || self.retired_regions.range(..=address).next_back()
                .is_some_and(|(&base, region)| address - base < region.len())
    }
    /// Debug near-miss support: see AddressMap::large_near.
    pub fn large_near(&self, word: usize, near: usize) -> Option<*mut ObjectHeader> {
        self.map
            .large_near(word, near)
            .map(|r| r.object as *mut ObjectHeader)
    }

    /// Zero-filled storage, including an ObjectHeader. Caller must initialize a
    /// nonzero type before enumeration. No collection, including on slow paths.
    #[inline(always)]
    pub fn allocate(&mut self, size: usize) -> *mut ObjectHeader {
        self.allocate_sized(size).0
    }

    /// Return the charged size together with the zeroed block, avoiding
    /// a second page or large-prefix lookup at birth.
    #[inline(always)]
    pub(crate) fn allocate_sized(&mut self, size: usize) -> (*mut ObjectHeader, usize) {
        self.allocate_for_copy(size, 0..0)
    }

    /// The caller fills the entire indicated payload range before reading or
    /// publishing it. Always initialize headers, padding and unused capacity.
    #[inline(always)]
    pub(crate) fn allocate_for_copy(&mut self, size: usize, overwrite: core::ops::Range<usize>) -> (*mut ObjectHeader, usize) {
        debug_assert!(overwrite.is_empty() || (overwrite.start >= mem::size_of::<ObjectHeader>() && overwrite.end <= size));
        #[cfg(test)]
        {
            self.allocation_requests += 1;
            if self.fail_at == Some(self.allocation_requests) {
                return (ptr::null_mut(), 0);
            }
        }
        let size = size.max(16);
        if size > SMALL_MAX {
            return (self.allocate_large(size, overwrite), size);
        }
        let class = (size - 1) / 16;
        unsafe {
            let mut page = self.partial_pages[class];
            if page.is_null() {
                page = self.acquire_page(class);
                if page.is_null() {
                    return (ptr::null_mut(), 0);
                }
            }
            let object = (*page).free_head;
            let next = object.cast::<u8>().add(8).cast::<*mut ObjectHeader>().read();
            (*page).free_head = next;
            (*page).live_count += 1;
            if next.is_null() {
                if (*page).live_count == (*page).block_count {
                    self.unlink_partial(page);
                } else {
                    link_batch(page);
                }
            }
            let block_size = (class + 1) * 16;
            self.live_bytes += block_size;
            self.allocated_bytes = self.allocated_bytes.wrapping_add(block_size as u64);
            // Reused headers and new pages are zeroed. Avoid a wide store over the birth flag load.
            let payload = object.add(1).cast::<u8>();
            match block_size {
                16 => ptr::write_bytes(payload, 0, 8),
                32 => ptr::write_bytes(payload, 0, 24),
                48 => ptr::write_bytes(payload, 0, 40),
                64 => ptr::write_bytes(payload, 0, 56),
                _ => ptr::write_bytes(payload, 0, block_size - mem::size_of::<ObjectHeader>()),
            }
            (object, block_size)
        }
    }
    /// From now on `debug_hooks::allocated` hears of every birth, or of none.
    pub(crate) fn sample(&mut self, on: bool) {
        if mem::replace(&mut self.sampled, on) != on { mem::swap(&mut self.partial_pages, &mut self.sampled_pages); }
    }
    fn partial(&mut self, class: usize) -> &mut *mut Page {
        if self.sampled { &mut self.sampled_pages[class] } else { &mut self.partial_pages[class] }
    }
    #[cold]
    unsafe fn push_partial(&mut self, page: *mut Page) {
        let head = self.partial((*page).size_class as usize);
        debug_assert_eq!((*page).page_flags, 0);
        (*page).page_flags = IN_PARTIAL;
        (*page).next_partial = *head;
        if !head.is_null() {
            (**head).prev_partial = page;
        }
        *head = page;
    }
    #[cold]
    unsafe fn unlink_partial(&mut self, page: *mut Page) {
        debug_assert_eq!((*page).page_flags, IN_PARTIAL);
        let prev = (*page).prev_partial;
        let next = (*page).next_partial;
        if prev.is_null() {
            *self.partial((*page).size_class as usize) = next;
        } else {
            (*prev).next_partial = next;
        }
        if !next.is_null() {
            (*next).prev_partial = prev;
        }
        (*page).prev_partial = ptr::null_mut();
        (*page).next_partial = ptr::null_mut();
        (*page).page_flags = 0;
    }
    /// A page whose first free block the caller takes.
    #[cold]
    unsafe fn acquire_page(&mut self, class: usize) -> *mut Page {
        let known = *self.partial(class);
        let page = if known.is_null() { self.new_page(class) } else { known };
        if self.sampled && !page.is_null() { debug_hooks::allocated((*page).free_head, (class + 1) * 16); }
        page
    }
    unsafe fn new_page(&mut self, class: usize) -> *mut Page {
        let (page, next) = if let Some(page) = self.empty_pages.pop() {
            if (*page).size_class as usize == class {
                self.push_partial(page);
                return page;
            }
            // Old payload bytes may look like live headers at the new stride.
            ptr::write_bytes(page.cast::<u8>().add(PAGE_HEADER), 0, PAGE_SIZE - PAGE_HEADER);
            (page, (*page).next)
        } else {
            if self.regions.try_reserve(1).is_err() {
                return ptr::null_mut();
            }
            let Ok(region) = memory::map(if self.guarded { 3 * PAGE_SIZE } else { PAGE_SIZE }) else {
                return ptr::null_mut();
            };
            let page = page_in(&region);
            self.map.insert_page(page as usize);
            self.regions.push(region);
            (page, mem::replace(&mut self.pages, page))
        };
        let block_size = (class + 1) * 16;
        let count = (PAGE_SIZE - PAGE_HEADER) / block_size;
        page.write(Page {
            next,
            prev_partial: ptr::null_mut(),
            next_partial: ptr::null_mut(),
            free_head: ptr::null_mut(),
            block_size: block_size as u32,
            block_count: count as u32,
            live_count: 0,
            retired_count: 0,
            gc_base: u32::MAX,
            size_class: class as u16,
            page_flags: 0,
            reserved: [0; 8],
        });
        link_batch(page);
        self.push_partial(page);
        page
    }

    /// Run after collection snapshots are consumed. Unlink before Region::drop
    /// unmaps storage. Preserve enumeration order of all surviving pages.
    pub fn trim_empty_pages(&mut self) {
        if self.empty_pages.len() <= KEEP_EMPTY_PAGES {
            return;
        }
        for page in self.empty_pages.drain(KEEP_EMPTY_PAGES..) {
            self.map.remove_page(page as usize);
        }
        let mut link = &mut self.pages;
        unsafe {
            while !link.is_null() {
                let page = *link;
                if self.map.entry(page as usize) == map::PAGE {
                    link = &mut (*page).next;
                } else {
                    *link = (*page).next;
                }
            }
        }
        self.regions.retain(|r| self.map.entry(page_in(r) as usize) == map::PAGE);
    }
    #[cold]
    fn allocate_large(&mut self, size: usize, overwrite: core::ops::Range<usize>) -> *mut ObjectHeader {
        let Some(total) = size.checked_add(LARGE_PREFIX) else {
            return ptr::null_mut();
        };
        if total > isize::MAX as usize {
            return ptr::null_mut();
        }
        unsafe {
            // 4 KiB of padding on both sides. Retain mapping ownership off-header.
            let region = if self.guarded {
                let Some(length) = total.checked_add(8192 + PAGE_SIZE - 1) else {
                    return ptr::null_mut();
                };
                let Ok(region) = memory::map(length / PAGE_SIZE * PAGE_SIZE) else {
                    return ptr::null_mut();
                };
                Some(region)
            } else {
                None
            };
            let raw = match &region {
                Some(r) => r.as_ptr().add(4096),
                None => lithrt_alloc(total, 16),
            };
            if raw.is_null() {
                return ptr::null_mut();
            }
            if (raw as usize)
                .checked_add(total)
                .is_none_or(|end| end >= memory::ADDRESS_LIMIT)
            {
                if region.is_none() {
                    lithrt_free(raw, total, 16);
                }
                return ptr::null_mut();
            }
            let node = raw.cast::<LargeNode>();
            node.write(LargeNode {
                prev: ptr::null_mut(),
                next: self.large,
                total_bytes: total,
                gc_index: u32::MAX,
                reserved: 0,
            });
            if !self.large.is_null() {
                (*self.large).prev = node;
            }
            self.large = node;
            self.large_count += 1;
            self.map.insert_large((*node).range());
            if let Some(region) = region {
                self.large_regions.insert(node as usize, region);
            }
            let object = raw.add(LARGE_PREFIX).cast::<ObjectHeader>();
            let base = object.cast::<u8>();
            ptr::write_bytes(base, 0, overwrite.start);
            ptr::write_bytes(base.add(overwrite.end), 0, size - overwrite.end);
            (*object).type_and_flags = HF_LARGE_BLOCK;
            self.live_bytes += size;
            self.allocated_bytes = self.allocated_bytes.wrapping_add(size as u64);
            if self.sampled { debug_hooks::allocated(object, size); }
            object
        }
    }
    /// # Safety
    /// Object must be a live allocation of this heap, with no remaining users.
    /// No stale large-object candidate may be read after this call.
    #[inline(always)]
    pub unsafe fn free(&mut self, object: *mut ObjectHeader) {
        let flags = (*object).type_and_flags;
        // One test for both, so that an object of a program without a debugger pays nothing for its number
        if flags & (HF_STATIC | lith_abi::HF_NUMBERED) != 0 {
            if flags & HF_STATIC != 0 {
                return;
            }
            debug_hooks::retired(object);
        }
        if flags & lith_abi::HF_IN_ZCT != 0 {
            self.zct_invalidated = true;
        }
        if flags & HF_LARGE_BLOCK != 0 {
            self.free_large(object);
            return;
        }
        let page = page_of(object);
        let size = (*page).block_size as usize;
        (*page).live_count -= 1;
        self.live_bytes -= size;
        // Clear the header before linking the free slot.
        object.write(ObjectHeader { ref_count: 0, type_and_flags: 0 });
        let head = (*page).free_head;
        object.cast::<u8>().add(8).cast::<*mut ObjectHeader>().write(head);
        (*page).free_head = object;
        if head.is_null() {
            self.push_partial(page);
        } else if (*page).live_count == 0 && (*page).retired_count == 0 {
            self.unlink_partial(page);
            self.empty_pages.push(page);
        }
    }
    #[cold]
    unsafe fn free_large(&mut self, object: *mut ObjectHeader) {
        let node = object.cast::<LargeNode>().sub(1);
        let total = (*node).total_bytes;
        self.large_count -= 1;
        self.map.remove_large(node as usize, node as usize + total);
        if (*node).prev.is_null() {
            self.large = (*node).next;
        } else {
            (*(*node).prev).next = (*node).next;
        }
        if !(*node).next.is_null() {
            (*(*node).next).prev = (*node).prev;
        }
        self.live_bytes -= total - LARGE_PREFIX;
        if let Some(region) = self.large_regions.remove(&(node as usize)) {
            // Snapshots must be consumed before free. Reserve the address until
            // this allocator (or the receiving PageSet owner) is dropped.
            region
                .protect(0, region.len(), memory::Protection::None)
                .expect("GC retired mapping protection");
            region.discard();
            self.retired_regions.insert(region.as_ptr() as usize, region);
        } else {
            lithrt_free(node.cast(), total, 16);
        }
    }
    /// # Safety
    /// Object belongs to this allocator or pages being attached and has not been freed (retired large
    /// objects remain valid until free). Returns allocated bytes, without prefix.
    pub unsafe fn allocation_size(&self, object: *mut ObjectHeader) -> usize {
        if (*object).type_and_flags & HF_LARGE_BLOCK == 0 {
            (*page_of(object)).block_size as usize
        } else {
            (*object.cast::<LargeNode>().sub(1)).total_bytes - LARGE_PREFIX
        }
    }
    /// Small pages with allocated blocks, including verify-stack quarantine.
    pub fn occupied_pages(&self) -> impl Iterator<Item = *mut Page> + '_ {
        #[cfg(test)]
        self.whole_heap_walks.set(self.whole_heap_walks.get() + 1);
        let mut page = self.pages;
        core::iter::from_fn(move || unsafe {
            while !page.is_null() {
                let p = page;
                page = (*p).next;
                if (*p).live_count != 0 {
                    return Some(p);
                }
            }
            None
        })
    }
    /// Live large objects, as `objects` yields them after the pages.
    pub fn large_objects(&self) -> impl Iterator<Item = *mut ObjectHeader> + '_ {
        #[cfg(test)]
        self.whole_heap_walks.set(self.whole_heap_walks.get() + 1);
        let mut large = self.large;
        core::iter::from_fn(move || unsafe {
            while !large.is_null() {
                let object = large.cast::<u8>().add(LARGE_PREFIX).cast::<ObjectHeader>();
                large = (*large).next;
                if (*object).type_and_flags & TYPE_ID_MASK != 0 {
                    return Some(object);
                }
            }
            None
        })
    }
    /// Upper bound of what `objects` yields: allocated small blocks (retired
    /// ones included) plus large objects. O(pages); sizes Full's node table.
    pub fn block_count(&self) -> usize {
        #[cfg(test)]
        self.whole_heap_walks.set(self.whole_heap_walks.get() + 1);
        let mut count = self.large_count;
        let mut page = self.pages;
        while !page.is_null() {
            unsafe {
                count += (*page).live_count as usize;
                page = (*page).next;
            }
        }
        count
    }
    pub fn objects(&self) -> Objects<'_> {
        #[cfg(test)]
        self.whole_heap_walks.set(self.whole_heap_walks.get() + 1);
        Objects {
            allocator: self,
            page: self.pages,
            index: 0,
            left: 0,
            large: self.large,
        }
    }
    /// Transfers all storage and free lists, without moving objects. The caller
    /// transfers GC tables separately; only K may make a validated graph Send.
    /// Call only outside reclamation, with no outstanding GC snapshots.
    pub fn detach(&mut self) -> PageSet {
        unsafe {
            for region in &self.regions {
                assert_eq!((*page_in(region)).gc_base, u32::MAX);
            }
            let mut node = self.large;
            while !node.is_null() {
                assert_eq!((*node).gc_index, u32::MAX);
                node = (*node).next;
            }
        }
        PageSet(mem::take(self))
    }
    pub fn attach(&mut self, pages: PageSet) {
        let mut other = pages.0;
        other.sample(false);
        self.zct_invalidated |= other.zct_invalidated;
        unsafe {
            for class in 0..CLASS_COUNT {
                let head = other.partial_pages[class];
                if head.is_null() {
                    continue;
                }
                let mut tail = head;
                while !(*tail).next_partial.is_null() {
                    tail = (*tail).next_partial;
                }
                let old = mem::replace(self.partial(class), head);
                (*tail).next_partial = old;
                if !old.is_null() {
                    (*old).prev_partial = tail;
                }
            }
            if !other.pages.is_null() {
                let mut tail = other.pages;
                while !(*tail).next.is_null() {
                    tail = (*tail).next;
                }
                (*tail).next = self.pages;
                self.pages = other.pages;
                other.pages = ptr::null_mut();
            }
            if !other.large.is_null() {
                let mut tail = other.large;
                loop {
                    self.map.insert_large((*tail).range());
                    if (*tail).next.is_null() {
                        break;
                    }
                    tail = (*tail).next;
                }
                (*tail).next = self.large;
                if !self.large.is_null() {
                    (*self.large).prev = tail;
                }
                self.large = other.large;
                other.large = ptr::null_mut();
            }
        }
        for region in &other.regions {
            self.map.insert_page(page_in(region) as usize);
        }
        self.regions.append(&mut other.regions);
        self.empty_pages.append(&mut other.empty_pages);
        self.large_count += other.large_count;
        self.large_regions.append(&mut other.large_regions);
        self.retired_regions.append(&mut other.retired_regions);
        self.live_bytes += other.live_bytes;
        other.live_bytes = 0;
    }
}
impl Drop for Allocator {
    fn drop(&mut self) {
        while !self.large.is_null() {
            unsafe {
                let node = self.large;
                self.large = (*node).next;
                if !self.large_regions.contains_key(&(node as usize)) {
                    lithrt_free(node.cast(), (*node).total_bytes, 16);
                }
            }
        }
        // Region::drop unmaps the small pages, including immortal globals.
    }
}
/// Linear ownership of whole pages, large objects and allocator bookkeeping.
/// Dropping releases raw storage; object destructors must run first (K/G).
pub struct PageSet(Allocator);
impl PageSet {
    pub fn page_count(&self) -> usize {
        self.0.page_count()
    }
    pub fn large_count(&self) -> usize {
        self.0.large_count()
    }
    pub fn objects(&self) -> Objects<'_> {
        self.0.objects()
    }
}
pub struct Objects<'a> {
    allocator: &'a Allocator,
    page: *mut Page,
    index: u32,
    /// Objects of the current page not yielded yet.
    left: u32,
    large: *mut LargeNode,
}
impl Iterator for Objects<'_> {
    type Item = *mut ObjectHeader;
    fn next(&mut self) -> Option<Self::Item> {
        let _ = self.allocator;
        unsafe {
            while !self.page.is_null() {
                if self.index == 0 {
                    // Only live blocks excluding quarantined slots can be yielded.
                    self.left = (*self.page).live_count - (*self.page).retired_count;
                }
                // Adopted pages can be empty. Stop at the last non-quarantined block.
                if self.index == (*self.page).block_count || self.left == 0 {
                    self.page = (*self.page).next;
                    self.index = 0;
                    continue;
                }
                let object = self
                    .page
                    .cast::<u8>()
                    .add(PAGE_HEADER + self.index as usize * (*self.page).block_size as usize)
                    .cast::<ObjectHeader>();
                self.index += 1;
                if (*object).type_and_flags & TYPE_ID_MASK != 0 {
                    self.left -= 1;
                    return Some(object);
                }
            }
            while !self.large.is_null() {
                let object = self.large.cast::<u8>().add(LARGE_PREFIX).cast::<ObjectHeader>();
                self.large = (*self.large).next;
                if (*object).type_and_flags & TYPE_ID_MASK != 0 {
                    return Some(object);
                }
            }
        }
        None
    }
}

// These entries also back ABI RtAlloc. Tests use std's allocator with the exact
// same size/alignment contract; product bitcode always calls lithalloc_*.
#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_alloc(size: usize, align: usize) -> *mut u8 {
    #[cfg(not(test))]
    {
        lith_abi::lithalloc_alloc(size, align)
    }
    #[cfg(test)]
    {
        std::alloc::alloc(core::alloc::Layout::from_size_align(size.max(1), align).unwrap())
    }
}
#[lith_macros::inlinable]
#[allow(unused_attributes)]
#[inline(always)]
#[no_mangle]
pub unsafe extern "C" fn lithrt_free(pointer: *mut u8, size: usize, align: usize) {
    #[cfg(not(test))]
    {
        lith_abi::lithalloc_free(pointer, size, align);
    }
    #[cfg(test)]
    if !pointer.is_null() {
        std::alloc::dealloc(
            pointer,
            core::alloc::Layout::from_size_align(size.max(1), align).unwrap(),
        );
    }
}
const _: lith_abi::LithrtAllocFn = lithrt_alloc;
const _: lith_abi::LithrtFreeFn = lithrt_free;

#[cfg(test)]
mod tests;
