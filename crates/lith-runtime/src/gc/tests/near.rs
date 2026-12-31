//! `LITH_GC=verify-stack=N`: the stack words beside an object that it reports, and those that it leaves alone.
use super::*;

#[test]
fn near_miss_ignores_free_slots_and_allocator_page_header() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let first = node(&mut h, Birth::Normal);
        let second = node(&mut h, Birth::Normal);
        count::dispose(&mut h,first,&Graph,&Roots::default());
        let index = Index::new(&h.allocator);
        debug::on_scan(&mut h.gc, &index, first as usize + 8, 0, false);
        let page = crate::allocator::page_of(second);
        debug::on_scan(&mut h.gc, &index, page as usize + 16, 0, false);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!((*second).type_id(), TYPE_NONE);
        assert_eq!(h.gc.debug.stats.near_misses, 0);
    }
}

/// A dead slot holding the lowered-isRef form (ref - HEAP_REF_MIN) of a
/// quarantined block lies just below its page. Roots::word resolves that form
/// to the freed block and rejects it; it must not be blamed on the page's first
/// block when that unrelated object dies.
#[test]
fn near_miss_ignores_lowered_ref_of_quarantined_block() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let first = node(&mut h, Birth::Normal);
        let second = node(&mut h, Birth::Normal);
        let page = crate::allocator::page_of(first) as usize;
        assert_eq!(first as usize, page + crate::allocator::PAGE_HEADER);
        count::dispose(&mut h,second,&Graph,&Roots::default());
        let stale = second as usize - HEAP_REF_MIN as usize;
        assert!(stale < page && stale + 4096 > page);
        let index = Index::new(&h.allocator);
        debug::on_scan(&mut h.gc, &index, stale, 0, false);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!((*first).type_id(), TYPE_NONE);
        assert_eq!(h.gc.debug.stats.near_misses, 0);
    }
}

/// A dead slot whose lowered-isRef form names the page header itself
/// (word == page - HEAP_REF_MIN) is allocator bookkeeping, not a near miss of
/// the first block.
#[test]
fn near_miss_ignores_lowered_page_header() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let first = node(&mut h, Birth::Normal);
        let page = crate::allocator::page_of(first) as usize;
        let index = Index::new(&h.allocator);
        debug::on_scan(&mut h.gc, &index, page - HEAP_REF_MIN as usize, 0, false);
        debug::on_scan(&mut h.gc, &index, page - HEAP_REF_MIN as usize + 56, 0, false);
        run(&mut h, Strength::Zct, &[]);
        assert_eq!((*first).type_id(), TYPE_NONE);
        assert_eq!(h.gc.debug.stats.near_misses, 0);
    }
}

/// The parent keeps the pthread_t of a Worker on its stack. It points near the end of the stack of the Worker, which the
/// system likes to map directly below the page that was mapped last. The padding of the page lies between them.
#[cfg(unix)]
#[test]
fn near_miss_ignores_the_handle_of_a_thread_beside_the_heap() {
    use std::{os::unix::thread::JoinHandleExt, sync::mpsc, thread};
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let (mut threads, mut stop, mut words) = (Vec::new(), Vec::new(), Vec::new());
        // Each size has a page of its own, and no other test starts threads with these stacks.
        for i in 1..=8 {
            assert!(!h.allocate(TYPE_CAPTURED_SCALAR, i * 16, Birth::Normal).is_null());
            let (send, receive) = mpsc::channel::<()>();
            let thread = thread::Builder::new().stack_size((3 << 20) + (i << 16)).spawn(move || { let _ = receive.recv(); }).unwrap();
            // How far the handle lies from the end depends on the thread-local data of the program.
            words.extend((0..=16).map(|k| thread.as_pthread_t() as usize + k * 256));
            threads.push(thread);
            stop.push(send);
        }
        run(&mut h, Strength::Zct, &words);
        assert_eq!(h.allocator.objects().count(), 0);
        assert_eq!(h.gc.debug.stats.near_misses, 0);
        drop(stop);
        threads.into_iter().for_each(|t| t.join().unwrap());
    }
}

/// The same word below the page still reports the first block when its lowered
/// form names no freed object (here a never-used slot): the page-header rule only
/// exempts quarantined blocks.
#[test]
#[should_panic(expected = "GC verification failed")]
fn near_miss_below_page_still_reports_first_block() {
    unsafe {
        let mut h = heap();
        debug::set_flags(&mut h, debug::VERIFY_STACK);
        let first = node(&mut h, Birth::Normal);
        let second = node(&mut h, Birth::Normal);
        count::pin(value(second));
        let unused = second as usize + 4 * (*crate::allocator::page_of(first)).block_size as usize;
        let index = Index::new(&h.allocator);
        debug::on_scan(&mut h.gc, &index, unused - HEAP_REF_MIN as usize, 0, false);
        run(&mut h, Strength::Zct, &[]);
    }
}

#[cfg(unix)]
#[test]
fn near_trap_is_delivered_at_scan_time() {
    use std::os::unix::process::ExitStatusExt;
    if std::env::var_os("LITH_TEST_GC_NEAR_CHILD").is_some() {
        unsafe {
            let mut h = heap();
            debug::set_flags(&mut h, debug::VERIFY_STACK | debug::NEAR_TRAP);
            let p = node(&mut h, Birth::Normal);
            let index = Index::new(&h.allocator);
            let word = crate::allocator::page_of(p) as usize - 16;
            debug::on_scan(&mut h.gc, &index, word, 0, false);
        }
        panic!("missing near trap");
    }
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "gc::tests::near::near_trap_is_delivered_at_scan_time"])
        .env("LITH_TEST_GC_NEAR_CHILD", "1")
        .output()
        .unwrap();
    assert_eq!(child.status.signal(), Some(nix::sys::signal::Signal::SIGTRAP as i32));
}
