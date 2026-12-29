//! Link the library the way an embedder does, without RuntimeAllocator.
//! Count ABI traffic without actually invoking a mismatched free on regression.
use lith_abi::*;
use lith_runtime::{detached::{clone::clone_value, Scope}, gc::count::Birth, object::table};
use std::{alloc::{alloc, dealloc, Layout}, ptr, sync::atomic::{AtomicUsize, Ordering}};

static ABI_CALLS: AtomicUsize = AtomicUsize::new(0);

#[no_mangle]
unsafe extern "C" fn lithalloc_alloc(size: usize, align: usize) -> *mut u8 {
    ABI_CALLS.fetch_add(1, Ordering::Relaxed);
    alloc(Layout::from_size_align(size.max(1), align).unwrap())
}

#[no_mangle]
unsafe extern "C" fn lithalloc_free(p: *mut u8, size: usize, align: usize) {
    ABI_CALLS.fetch_add(1, Ordering::Relaxed);
    dealloc(p, Layout::from_size_align(size.max(1), align).unwrap());
}

#[test]
fn detached_tables_keep_buffers_on_the_global_allocator() {
    unsafe {
        for kind in [TYPE_MAP, TYPE_SET, TYPE_RECORD] {
            let mut scope = Scope::with_program(ptr::null());
            let t = table::new(&mut scope.heap, kind, Birth::NoZct);
            for n in 0..32 {
                let key = Value(lith_runtime::object::string::from_ascii(&mut scope.heap, &[b'k', b'A' + n], Birth::NoZct) as u64);
                assert_eq!(table::set(&mut scope.heap, t, key, key), STATUS_OK);
            }
            let root = Value(t as u64);
            let clone = clone_value(&mut scope.heap, root, &[]).unwrap();
            let original = scope.detach(root).unwrap();
            std::thread::spawn(move || drop((original, clone))).join().unwrap();
        }
    }
    assert_eq!(ABI_CALLS.load(Ordering::Relaxed), 0);
}

// There is no compiled program. MSVC wants every symbol an object refers to, also one the linker drops afterwards; none of
// these is read or called.
#[cfg(windows)]
mod no_program {
    #[no_mangle]
    static lithprog_info: u8 = 0;
    #[no_mangle]
    extern "C" fn lithprog_init() {}
    #[no_mangle]
    extern "C" fn lithprog_checkpoint() {}
    #[no_mangle]
    extern "C" fn lithprog_report() {}
    #[no_mangle]
    static lith_intl_data: u8 = 0;
    #[no_mangle]
    static lith_intl_data_len: u64 = 0;
}
