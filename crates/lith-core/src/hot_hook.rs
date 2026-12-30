//! The idle hook's C boundary. Runtime scheduling remains safe Rust.
use lith_abi::{IdleContext, IdleHook};
use std::sync::atomic::{AtomicPtr, AtomicU64, Ordering};

// Read by isolate handshakes, including Workers started after the first patch.
// The main idle hook is the sole writer and publishes only successful applies.
static EPOCH: AtomicU64 = AtomicU64::new(0);
pub fn hot_epoch() -> u64 { EPOCH.load(Ordering::Acquire) }
pub fn applied() { EPOCH.fetch_add(1, Ordering::Release); }

/// The DWARF sections of one object of a patch, in the order `.debug_line`, `_info`, `_abbrev`, `_str`, `_line_str`,
/// `_str_offsets`, `_addr`: the order of their descriptors (`SEG_DWARF + i`).
pub type PatchDwarf = [&'static [u8]; DWARF_SECTIONS];
pub const DWARF_SECTIONS: usize = 7;

struct PatchTables {
    tables: PatchDwarf,
    next: *const PatchTables,
}
// Kept here and not beside the patch memory: the symbolizer of every program reads this, `jit_exec` is linked into few.
// A list that only grows, read while the receiver thread adds to it.
static PATCH_DWARF: AtomicPtr<PatchTables> = AtomicPtr::new(std::ptr::null_mut());

/// For the object of a committed patch. Its pages stay mapped like the code they describe, and no two patches share an
/// address, so a return address is in the tables of one object at most.
pub fn add_patch_dwarf(tables: PatchDwarf) {
    let node = Box::into_raw(Box::new(PatchTables { tables, next: std::ptr::null() }));
    let mut head = PATCH_DWARF.load(Ordering::Relaxed);
    loop {
        // SAFETY: the node is not published yet.
        unsafe { (*node).next = head; }
        match PATCH_DWARF.compare_exchange_weak(head, node, Ordering::Release, Ordering::Relaxed) {
            Ok(_) => return,
            Err(changed) => head = changed,
        }
    }
}

/// What stack traces of patched code are made from, the latest patch first.
pub fn patch_dwarf() -> impl Iterator<Item = PatchDwarf> {
    let mut at: *const PatchTables = PATCH_DWARF.load(Ordering::Acquire);
    std::iter::from_fn(move || {
        // SAFETY: a published node is never changed or freed.
        let node = unsafe { at.as_ref() }?;
        at = node.next;
        Some(node.tables)
    })
}

/// Environment private to the explicitly launched target, never its children.
pub const DEV_ENV: &[&str] = &["LITH_DEV_ENDPOINT", "LITH_DEV_KEY", "LITH_DEV_HOT"];

// Registration precedes main; release/acquire publishes its data with the hook.
static HOOK: AtomicPtr<()> = AtomicPtr::new(std::ptr::null_mut());
static DATA: AtomicPtr<u8> = AtomicPtr::new(std::ptr::null_mut());

pub fn hooked() -> bool { !HOOK.load(Ordering::Acquire).is_null() }

/// Register before main, as required by lith-abi's idle-hook contract. The caller
/// owns the callback and data for the duration of all event-loop invocations.
pub fn register(hook: Option<IdleHook>, data: *const u8) {
    DATA.store(data.cast_mut(), Ordering::Relaxed);
    HOOK.store(hook.map_or(std::ptr::null_mut(), |f| f as *mut ()), Ordering::Release);
}


/// Called only at the main isolate's idle point, with no program frames active.
pub fn idle(context: &IdleContext) {
    // The hook must handshake even with live Workers. The executor checks
    // the isolation requirement for each patch at publication.
    let hook = HOOK.load(Ordering::Acquire);
    if !hook.is_null() {
        // SAFETY: the registered callback obeys lith-abi's idle hook lifetime/ABI
        // contract. The runtime only calls this between macrotasks on main.
        unsafe {
            let f = std::mem::transmute::<*mut (), IdleHook>(hook);
            f(DATA.load(Ordering::Relaxed), context);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU32, Ordering};
    static CALLS: AtomicU32 = AtomicU32::new(0);
    extern "C" fn one() -> u32 { 1 }
    extern "C" fn two() -> u32 { 2 }
    extern "C" fn wake() {}
    unsafe extern "C" fn callback(data: *const u8, _: &IdleContext) {
        assert_eq!(data as usize, 42);
        CALLS.fetch_add(1, Ordering::Relaxed);
    }
    #[test]
    fn hot_hook_main_idle_with_and_without_workers_and_clear() {
        register(Some(callback), 42usize as *const u8);
        assert!(hooked());
        idle(&IdleContext { wake, isolates: two });
        assert_eq!(CALLS.load(Ordering::Relaxed), 1);
        idle(&IdleContext { wake, isolates: one });
        assert_eq!(CALLS.load(Ordering::Relaxed), 2);
        register(None, std::ptr::null());
        assert!(!hooked());
        idle(&IdleContext { wake, isolates: one });
        assert_eq!(CALLS.load(Ordering::Relaxed), 2);
    }
}
