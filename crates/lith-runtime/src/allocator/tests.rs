use super::*;

fn object(heap: &mut Allocator, size: usize) -> *mut ObjectHeader {
    let p = heap.allocate(size);
    assert!(!p.is_null());
    unsafe {
        (*p).type_and_flags |= 20;
    }
    p
}
#[test]
fn charged_bytes_include_reuse_but_exclude_adoption() {
    let mut heap = Allocator::new();
    let a = object(&mut heap, 17);
    unsafe { heap.free(a) };
    object(&mut heap, 17);
    object(&mut heap, SMALL_MAX + 1);
    let mut other = Allocator::new();
    object(&mut other, 64);
    heap.attach(other.detach());
    assert_eq!(heap.allocated_bytes, (32 + 32 + SMALL_MAX + 1) as u64);
    assert_eq!(heap.live_bytes, 32 + SMALL_MAX + 1 + 64);
}
#[test]
fn every_class_zeroes_and_reuses_blocks() {
    let mut heap = Allocator::new();
    for size in 0..=SMALL_MAX {
        let p = object(&mut heap, size);
        let rounded = size.max(16).div_ceil(16) * 16;
        unsafe {
            assert_eq!((*page_of(p)).block_size as usize, rounded);
            assert_eq!(heap.allocation_size(p), rounded);
            assert!(
                core::slice::from_raw_parts(p.cast::<u8>().add(8), rounded - 8)
                    .iter()
                    .all(|b| *b == 0)
            );
            ptr::write_bytes(p.cast::<u8>().add(8), 0xff, rounded - 8);
            (*p).ref_count = 37;
            heap.free(p);
            assert_eq!((*p).type_and_flags, 0);
            assert_eq!((*p).ref_count, 0);
        }
        let q = object(&mut heap, size);
        assert_eq!(p, q);
        unsafe {
            assert_eq!((*q).ref_count, 0);
            assert_eq!((*q).type_and_flags, 20);
            heap.free(q);
        }
    }
    // Sequential classes can now share one page. Concurrent classes cannot.
    assert_eq!(heap.page_count(), 1);
    let concurrent: Vec<_> = (1..=CLASS_COUNT).map(|c| object(&mut heap, c * 16)).collect();
    assert_eq!(heap.page_count(), CLASS_COUNT);
    for p in concurrent {
        unsafe { heap.free(p) };
    }
    assert_eq!(heap.live_bytes, 0);
    assert_eq!(heap.objects().count(), 0);
}
#[test]
fn recycled_slots_precede_the_unlinked_page_suffix() {
    let mut heap = Allocator::new();
    let size = 48;
    let capacity = (PAGE_SIZE - PAGE_HEADER) / size;
    let mut live = Vec::new();
    for i in 0..capacity {
        let p = object(&mut heap, size);
        assert_eq!(p as usize, page_of(p) as usize + PAGE_HEADER + i * size);
        live.push(p);
        if i % 17 == 16 {
            let old = live[i / 2];
            unsafe { heap.free(old) };
            assert_eq!(object(&mut heap, size), old);
        }
    }
    assert_eq!(heap.page_count(), 1);
    assert_eq!(heap.objects().count(), capacity);
    object(&mut heap, size);
    assert_eq!(heap.page_count(), 2);
}
#[test]
fn page_exhaustion_enumeration_and_alignment() {
    let mut heap = Allocator::new();
    let capacity = (PAGE_SIZE - PAGE_HEADER) / 512;
    let objects: Vec<_> = (0..capacity + 1).map(|_| object(&mut heap, 512)).collect();
    assert_eq!(heap.page_count(), 2);
    assert_eq!(heap.objects().count(), objects.len());
    for &p in &objects {
        let page = page_of(p);
        assert_eq!(page as usize % PAGE_SIZE, 0);
        assert!(heap.contains_page(page));
        unsafe {
            assert_eq!(page_of(p.cast::<u8>().add(511).cast()), page);
        }
    }
    unsafe {
        for &p in &objects {
            heap.free(p);
        }
    }
    assert_eq!(heap.live_bytes, 0);
    assert_eq!(heap.objects().count(), 0);
    for _ in 0..objects.len() {
        object(&mut heap, 512);
    }
    assert_eq!(heap.page_count(), 2);
}
#[test]
fn large_list_unlinks_head_middle_tail() {
    let mut heap = Allocator::new();
    let sizes = [513, 65536, 100000, 1024];
    let objects: Vec<_> = sizes.iter().map(|&n| object(&mut heap, n)).collect();
    assert_eq!(heap.page_count(), 0);
    assert_eq!(heap.large_count(), 4);
    for i in [1, 0, 3, 2] {
        let p = objects[i];
        unsafe {
            assert_ne!((*p).type_and_flags & HF_LARGE_BLOCK, 0);
            assert_eq!(heap.allocation_size(p), sizes[i]);
            assert_eq!(p as usize % 16, 0);
            heap.free(p);
        }
        assert_eq!(heap.objects().count(), heap.large_count());
    }
    assert_eq!(heap.live_bytes, 0);
    assert!(heap.allocate(usize::MAX).is_null());
}
#[test]
fn detach_attach_preserves_addresses_and_free_lists() {
    let mut source = Allocator::new();
    let a = object(&mut source, 24);
    let freed = object(&mut source, 24);
    let b = object(&mut source, 900);
    unsafe {
        source.free(freed);
    }
    let set = source.detach();
    assert_eq!(source.page_count(), 0);
    assert_eq!(source.large_count(), 0);
    assert_eq!(source.live_bytes, 0);
    assert_eq!(set.page_count(), 1);
    assert_eq!(set.large_count(), 1);
    let mut target = Allocator::new();
    let c = object(&mut target, 24);
    let d = object(&mut target, 1000);
    target.attach(set);
    assert_eq!(target.objects().count(), 4);
    assert_eq!(object(&mut target, 24), freed);
    unsafe {
        for p in [a, b, c, d, freed] {
            target.free(p);
        }
    }
    assert_eq!(target.live_bytes, 0);
    assert_eq!(target.large_count(), 0);
    // Empty sets and repeated moves cannot leave links to the old owner.
    target.attach(source.detach());
    source.attach(target.detach());
    drop(target);
    assert_eq!(source.page_count(), 2);
    assert!(!object(&mut source, 24).is_null());
}

#[test]
fn guarded_pages_have_padding_and_transfer() {
    let mut a = Allocator::new();
    a.set_guarded(true);
    let guarded = object(&mut a, 16);
    let region = &a.regions[0];
    let page = page_of(guarded) as usize;
    assert!(page - region.as_ptr() as usize >= 4096);
    assert!(region.as_ptr() as usize + region.len() - (page + PAGE_SIZE) >= 4096);
    a.set_guarded(false);
    let mut b = Allocator::new();
    b.attach(a.detach());
    assert!(b.owns_object(guarded));
    let more: Vec<_> = (0..KEEP_EMPTY_PAGES + 2).map(|_| object(&mut b, 512)).collect();
    unsafe {
        b.free(guarded);
        more.into_iter().for_each(|p| b.free(p));
    }
    b.trim_empty_pages();
    assert_eq!(b.objects().count(), 0);
    assert_eq!(b.regions.len(), b.page_count());
}

#[test]
fn guarded_large_padding_retirement_and_transfer() {
    let mut a = Allocator::new();
    let ordinary = object(&mut a, 600);
    a.set_guarded(true);
    let guarded = object(&mut a, 700);
    let key = guarded as usize - LARGE_PREFIX;
    let region = &a.large_regions[&key];
    assert_eq!(key - region.as_ptr() as usize, 4096);
    assert!(region.as_ptr() as usize + region.len() - (guarded as usize + 700) >= 4096);
    unsafe {
        assert_eq!(a.allocation_size(guarded), 700);
    }
    a.set_guarded(false);
    let pages = a.detach();
    let mut b = Allocator::new();
    b.attach(pages);
    unsafe {
        b.free(ordinary);
        assert_eq!(b.retired_bytes(), 0);
        b.free(guarded);
    }
    assert_eq!(b.live_bytes, 0);
    assert_eq!(b.large_count(), 0);
    assert_eq!(b.objects().count(), 0);
    assert_eq!(b.retired_bytes(), PAGE_SIZE);
    a.attach(b.detach());
    assert_eq!(a.retired_bytes(), PAGE_SIZE);
    assert_eq!(b.retired_bytes(), 0);
}

#[cfg(unix)]
#[test]
fn retired_large_access_faults() {
    use std::os::unix::process::ExitStatusExt;
    if std::env::var_os("LITH_TEST_RETIRED_CHILD").is_some() {
        let mut a = Allocator::new();
        a.set_guarded(true);
        let p = object(&mut a, 1024);
        unsafe {
            a.free(p);
            core::ptr::read_volatile(p);
        }
        panic!("retired mapping remained readable");
    }
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "allocator::tests::retired_large_access_faults"])
        .env("LITH_TEST_RETIRED_CHILD", "1")
        .output()
        .unwrap();
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    assert!(matches!(child.status.signal(), Some(n) if n == nix::sys::signal::Signal::SIGBUS as i32 || n == nix::sys::signal::Signal::SIGSEGV as i32));
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    assert_eq!(child.status.signal(), Some(nix::sys::signal::Signal::SIGSEGV as i32));
}
#[test]
fn address_map_granules_pages_and_large_ranges() {
    use map::{AddressMap, LargeRange, NONE, PAGE};
    let mut m = AddressMap::new();
    let page = 0x7000_0000usize;
    let range = |start: usize, end: usize| LargeRange {
        start,
        end,
        object: start + LARGE_PREFIX,
    };
    // A range spanning three granules resolves everywhere, inclusive end.
    let a = range(page - 3 * PAGE_SIZE + 100, page - PAGE_SIZE + 200);
    m.insert_large(a);
    for w in [a.start, a.start + 1, a.start + PAGE_SIZE, a.end - 1, a.end] {
        assert_eq!(m.large(w), Some(a), "{w:#x}");
    }
    assert_eq!(m.large(a.start - 1), None);
    assert_eq!(m.large(a.end + 1), None);
    // Ranges sharing a granule; the touching point goes to the later start.
    let b = range(a.end, a.end + 600);
    m.insert_large(b);
    assert_eq!(m.large(a.end), Some(b));
    assert_eq!(m.large(a.end - 1), Some(a));
    assert_eq!(m.large_near(b.end + 10, 4096), Some(b));
    assert_eq!(m.large_near(a.start - 10, 4096), Some(a));
    m.remove_large(a.start, a.end);
    assert_eq!(m.large(a.start + PAGE_SIZE), None);
    assert_eq!(m.entry(a.start), NONE);
    assert_eq!(m.large(b.start + 1), Some(b));
    m.remove_large(b.start, b.end);
    assert_eq!(m.entry(b.start), NONE);
    // A large range whose one-past end is a page address, in both orders: the
    // page owns the granule, and removal skips it.
    let c = range(page - 1000, page);
    m.insert_large(c);
    m.insert_page(page);
    assert_eq!(m.entry(page), PAGE);
    assert_eq!(m.large(page - 1), Some(c));
    m.remove_large(c.start, c.end);
    assert_eq!(m.entry(page - 1), NONE);
    assert_eq!(m.entry(page), PAGE);
    let next = page + PAGE_SIZE;
    m.insert_page(next);
    let e = range(next + PAGE_SIZE + 64, next + 2 * PAGE_SIZE);
    m.insert_page(next + 2 * PAGE_SIZE);
    m.insert_large(e);
    assert_eq!(m.entry(next + 2 * PAGE_SIZE), PAGE);
    assert_eq!(m.large(e.end - 1), Some(e));
    m.remove_large(e.start, e.end);
    assert_eq!(m.entry(e.start), NONE);
    // Far addresses and the address limit are never ours.
    assert_eq!(m.entry(crate::platform::memory::ADDRESS_LIMIT), NONE);
    assert_eq!(m.entry(usize::MAX), NONE);
    assert_eq!(m.entry(0x1234_5678_0000), NONE);
}
#[test]
fn block_of_tracks_pages_large_frees_and_attach() {
    let mut a = Allocator::new();
    let small = object(&mut a, 40);
    let large = object(&mut a, 5000);
    assert_eq!(a.block_of(small as usize + 47), Some(small));
    assert_eq!(a.block_of(large as usize - LARGE_PREFIX), Some(large));
    assert_eq!(a.block_of(large as usize - 16), Some(large));
    assert_eq!(a.block_of(large as usize + 5000), Some(large));
    assert_eq!(a.block_of(page_of(small) as usize), None); // page header
    assert!(a.contains_page(page_of(small)));
    unsafe { a.free(large) };
    assert_eq!(a.block_of(large as usize), None);
    let mut b = Allocator::new();
    let other = object(&mut b, 5000);
    b.attach(a.detach());
    assert_eq!(a.block_of(small as usize), None);
    assert!(!a.contains_page(page_of(small)));
    assert_eq!(b.block_of(small as usize), Some(small));
    assert_eq!(b.block_of(other as usize + 100), Some(other));
    assert!(b.contains_page(page_of(small)));
}

#[test]
fn peak_reuses_every_mapping_across_classes_then_trims() {
    let mut heap = Allocator::new();
    let peak = 64 * 1024 * 1024;
    let mut blocks: Vec<_> = (0..peak / 64).map(|_| object(&mut heap, 64)).collect();
    assert_eq!(heap.live_bytes, peak);
    let mappings: Vec<_> = heap.regions.iter().map(Region::as_ptr).collect();
    for p in blocks.drain(..) {
        unsafe { heap.free(p) };
    }
    assert_eq!(heap.empty_pages.len(), mappings.len());
    // No trim or release intervenes. Every successful mmap appends a Region.
    let capacity = mappings.len() * ((PAGE_SIZE - PAGE_HEADER) / 96);
    blocks.extend((0..capacity).map(|_| object(&mut heap, 96)));
    assert!(heap.empty_pages.is_empty());
    assert!(heap.regions.iter().map(Region::as_ptr).eq(mappings.iter().copied()));
    assert_eq!(heap.objects().count(), capacity);
    for p in blocks {
        unsafe { heap.free(p) };
    }
    heap.trim_empty_pages();
    assert_eq!(heap.page_count(), KEEP_EMPTY_PAGES);
    assert!(heap.regions.iter().map(Region::len).sum::<usize>() <= 4 * 1024 * 1024);
    assert_eq!(mappings.iter().filter(|p| heap.contains_page(p.cast())).count(), KEEP_EMPTY_PAGES);
    assert_eq!(heap.objects().count(), 0);
    assert_eq!(heap.live_bytes, 0);
}

#[test]
fn reclass_clears_old_payload_at_new_slot_headers() {
    let mut heap = Allocator::new();
    let old = object(&mut heap, 512);
    unsafe {
        ptr::write_bytes(old.cast::<u8>().add(8), 0xff, 504);
        heap.free(old);
        let first = object(&mut heap, 96);
        assert_eq!(first, old);
        let second = first.cast::<u8>().add(96).cast::<ObjectHeader>();
        assert_eq!(heap.block_of(second as usize), Some(second));
        assert_eq!((*second).type_and_flags, 0);
        assert_eq!((*page_of(first)).gc_base, u32::MAX);
    }
}

#[test]
fn remove_page_restores_only_still_live_one_past_ranges() {
    let page = 8 * PAGE_SIZE;
    let start = page - 2 * PAGE_SIZE;
    let range = LargeRange { start, end: page, object: start + LARGE_PREFIX };
    for page_first in [false, true] {
        for large_first_free in [false, true] {
            let mut map = AddressMap::new();
            if page_first {
                map.insert_page(page);
                map.insert_large(range);
            } else {
                map.insert_large(range);
                map.insert_page(page);
            }
            assert_eq!(map.entry(page), map::PAGE);
            if large_first_free {
                map.remove_large(start, page);
            }
            map.remove_page(page);
            if !large_first_free {
                assert_eq!(map.large(page), Some(range));
                assert_eq!(map.large(page + 1), None);
                map.remove_large(start, page);
            }
            assert_eq!(map.entry(page), map::NONE);
            assert_eq!(map.entry(page - 1), map::NONE);
        }
    }
}

#[test]
fn trim_after_attach_preserves_live_pages_and_partial_links() {
    let mut source = Allocator::new();
    let mut target = Allocator::new();
    let a = object(&mut source, 64);
    let b = object(&mut target, 64);
    let count = (KEEP_EMPTY_PAGES + 2) * ((PAGE_SIZE - PAGE_HEADER) / SMALL_MAX);
    let blocks: Vec<_> = (0..count).map(|_| object(&mut source, SMALL_MAX)).collect();
    for p in blocks {
        unsafe { source.free(p) };
    }
    target.attach(source.detach());
    target.trim_empty_pages();
    assert_eq!(target.page_count(), KEEP_EMPTY_PAGES + 2);
    assert_eq!(target.objects().collect::<Vec<_>>(), [a, b]);
    // Unlink the receiver's page from behind the adopted partial head.
    unsafe { target.free(b) };
    let c = object(&mut target, 64);
    assert_eq!(page_of(c), page_of(a));
    assert_eq!(target.block_of(a as usize), Some(a));
    target.trim_empty_pages();
    assert!(!target.contains_page(page_of(b)));
    assert_eq!(target.objects().count(), 2);
}

#[test]
#[should_panic]
fn detach_rejects_active_small_snapshot() {
    let mut heap = Allocator::new();
    let p = object(&mut heap, 64);
    unsafe { (*page_of(p)).gc_base = 0 };
    heap.detach();
}

#[test]
#[should_panic]
fn detach_rejects_active_large_snapshot() {
    let mut heap = Allocator::new();
    let p = object(&mut heap, SMALL_MAX + 1);
    unsafe { (*p.cast::<LargeNode>().sub(1)).gc_index = 0 };
    heap.detach();
}
