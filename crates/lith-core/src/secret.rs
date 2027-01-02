//! Secret byte storage in anonymous OS pages, shared across small keys.
//!
//! Each page is locked against swap (`mlock`, `VirtualLock`) and omitted from core dumps
//! (`MADV_DONTDUMP`) on a best-effort basis so low `RLIMIT_MEMLOCK` budgets (often 64 KiB)
//! never fail an allocation. Small secrets share 64-byte granules of a page; dropping a
//! secret volatile-zeroes its granules before releasing them back to the pool.

use core::{fmt, ops::Deref, ptr::NonNull};
use parking_lot::Mutex;
use std::sync::OnceLock;
use zeroize::Zeroize;

const GRANULE: usize = 64;

fn page_len() -> usize {
    static PAGE: OnceLock<usize> = OnceLock::new();
    *PAGE.get_or_init(|| crate::platform::memory::page_size().unwrap_or(4096).max(4096).next_power_of_two())
}

enum Backing {
    Empty,
    Pooled { arena_id: u64, base: NonNull<u8>, offset: usize, granules: usize },
    Dedicated { base: NonNull<u8>, map_len: usize, locked: bool },
}

/// Immutable secret bytes stored off the general heap and zeroed on drop.
/// Share across threads or in-flight operations with `Arc<Secret>` rather than cloning bytes.
pub struct Secret {
    ptr: NonNull<u8>,
    len: usize,
    backing: Backing,
}

// SAFETY: After initialization, Secret exposes only shared &[u8] reads; Drop zeroizes its
// exclusively owned granules before synchronizing pool release through POOL's Mutex.
unsafe impl Send for Secret {}
unsafe impl Sync for Secret {}

impl Secret {
    /// Allocates `len` zeroed bytes in a secret page and runs `init` in place.
    /// If `init` fails, any partial bytes written are volatile-zeroed before returning.
    pub fn try_init<E>(len: usize, init: impl FnOnce(&mut [u8]) -> Result<(), E>) -> Result<Self, E> {
        if len == 0 {
            init(&mut [])?;
            return Ok(Self { ptr: NonNull::dangling(), len: 0, backing: Backing::Empty });
        }
        let secret = Self::allocate(len);
        // SAFETY: `secret` just allocated `len` exclusively owned, zero-initialized bytes at `ptr`.
        let slice = unsafe { core::slice::from_raw_parts_mut(secret.ptr.as_ptr(), len) };
        init(slice)?;
        Ok(secret)
    }

    pub fn init(len: usize, init: impl FnOnce(&mut [u8])) -> Self {
        let Ok(secret) = Self::try_init::<core::convert::Infallible>(len, |out| { init(out); Ok(()) });
        secret
    }

    pub fn copy_from_slice(bytes: &[u8]) -> Self {
        Self::init(bytes.len(), |out| out.copy_from_slice(bytes))
    }

    /// Copies `bytes` into a secret page and volatile-zeroes `bytes`.
    pub fn take_slice(bytes: &mut [u8]) -> Self {
        let secret = Self::copy_from_slice(bytes);
        bytes.zeroize();
        secret
    }

    pub fn as_slice(&self) -> &[u8] {
        if self.len == 0 { return &[]; }
        // SAFETY: `ptr` points to `len` initialized, immutable bytes alive until Drop.
        unsafe { core::slice::from_raw_parts(self.ptr.as_ptr(), self.len) }
    }

    fn allocate(len: usize) -> Self {
        let page = page_len();
        if len <= page / 2 {
            let granules = len.div_ceil(GRANULE);
            let (arena_id, base, offset) = POOL.lock().alloc(page, granules);
            // SAFETY: `offset + granules * GRANULE <= page` within the mapped arena `base`.
            let ptr = unsafe { NonNull::new_unchecked(base.as_ptr().add(offset)) };
            return Self { ptr, len, backing: Backing::Pooled { arena_id, base, offset, granules } };
        }
        let map_len = len.checked_next_multiple_of(page).expect("secret allocation size overflow");
        let (base, locked) = map_secret(map_len);
        Self { ptr: base, len, backing: Backing::Dedicated { base, map_len, locked } }
    }
}

impl Deref for Secret {
    type Target = [u8];
    fn deref(&self) -> &[u8] { self.as_slice() }
}
impl AsRef<[u8]> for Secret {
    fn as_ref(&self) -> &[u8] { self.as_slice() }
}
impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { write!(f, "Secret({} bytes)", self.len) }
}

impl Drop for Secret {
    fn drop(&mut self) {
        match self.backing {
            Backing::Empty => {}
            Backing::Dedicated { base, map_len, locked } => {
                // SAFETY: Dedicated owns `map_len` writable bytes at `base` until unmapped below.
                unsafe {
                    core::slice::from_raw_parts_mut(base.as_ptr(), map_len).zeroize();
                    unmap_secret(base.as_ptr(), map_len, locked);
                }
            }
            Backing::Pooled { arena_id, base, offset, granules } => {
                // Zeroize before releasing the bitmap bits: this Secret still exclusively owns
                // these granules, and arena.used_granules > 0 prevents unmapping until POOL.free runs.
                // SAFETY: `offset .. offset + granules * GRANULE` is exclusively owned by `self`.
                unsafe {
                    core::slice::from_raw_parts_mut(base.as_ptr().add(offset), granules * GRANULE).zeroize();
                }
                POOL.lock().free(arena_id, offset / GRANULE, granules);
            }
        }
    }
}

struct Arena {
    id: u64,
    base: NonNull<u8>,
    map_len: usize,
    locked: bool,
    total_granules: usize,
    used_granules: usize,
    words: Box<[u64]>,
}

// SAFETY: Arena owns a process-wide anonymous OS mapping; access to its bitmap and lifetime
// is serialized by POOL's Mutex.
unsafe impl Send for Arena {}

impl Arena {
    fn new(id: u64, page: usize) -> Self {
        let (base, locked) = map_secret(page);
        let total_granules = page / GRANULE;
        Self { id, base, map_len: page, locked, total_granules, used_granules: 0, words: vec![0u64; total_granules.div_ceil(64)].into_boxed_slice() }
    }

    fn set_range(&mut self, start: usize, count: usize, used: bool) {
        for idx in start..start + count {
            let mask = 1u64 << (idx % 64);
            if used { self.words[idx / 64] |= mask; } else { self.words[idx / 64] &= !mask; }
        }
    }

    fn try_alloc(&mut self, granules: usize) -> Option<usize> {
        if self.total_granules - self.used_granules < granules { return None; }
        let (mut run, mut start, mut idx) = (0usize, 0usize, 0usize);
        while idx < self.total_granules {
            if idx.is_multiple_of(64) && run == 0 && self.words[idx / 64] == u64::MAX {
                idx += 64;
                start = idx;
                continue;
            }
            if (self.words[idx / 64] & (1u64 << (idx % 64))) != 0 {
                run = 0;
                idx += 1;
                start = idx;
            } else {
                run += 1;
                idx += 1;
                if run == granules {
                    self.set_range(start, granules, true);
                    self.used_granules += granules;
                    return Some(start * GRANULE);
                }
            }
        }
        None
    }
}

struct Pool {
    next_id: u64,
    arenas: Vec<Arena>,
}

static POOL: Mutex<Pool> = Mutex::new(Pool { next_id: 1, arenas: Vec::new() });

impl Pool {
    fn alloc(&mut self, page: usize, granules: usize) -> (u64, NonNull<u8>, usize) {
        for arena in &mut self.arenas {
            if let Some(offset) = arena.try_alloc(granules) {
                return (arena.id, arena.base, offset);
            }
        }
        let id = self.next_id;
        self.next_id += 1;
        let mut arena = Arena::new(id, page);
        let offset = arena.try_alloc(granules).expect("fresh arena fits half-page allocation");
        let base = arena.base;
        self.arenas.push(arena);
        (id, base, offset)
    }

    fn free(&mut self, arena_id: u64, start_granule: usize, granules: usize) {
        let Some(pos) = self.arenas.iter().position(|a| a.id == arena_id) else { return };
        self.arenas[pos].set_range(start_granule, granules, false);
        self.arenas[pos].used_granules -= granules;
        if self.arenas[pos].used_granules != 0 { return; }
        // Keep one warm empty arena (preferring a locked one); unmap surplus empty arenas so locked quota is returned.
        if self.arenas.iter().filter(|a| a.used_granules == 0).count() <= 1 { return; }
        let drop_pos = self.arenas.iter().position(|a| a.used_granules == 0 && !a.locked).unwrap_or(pos);
        let removed = self.arenas.swap_remove(drop_pos);
        // SAFETY: Every freed slot in `removed` was zeroized on drop and `used_granules == 0`.
        unsafe { unmap_secret(removed.base.as_ptr(), removed.map_len, removed.locked) };
    }
}

fn alloc_failed(len: usize) -> ! {
    std::alloc::handle_alloc_error(std::alloc::Layout::from_size_align(len, 1).expect("page-aligned secret layout"))
}

#[cfg(unix)]
fn map_secret(map_len: usize) -> (NonNull<u8>, bool) {
    // SAFETY: Anonymous private mapping of `map_len` bytes; madvise and mlock operate on the
    // newly mapped range and failure of either hint leaves the mapping valid and zero-filled.
    unsafe {
        let raw = libc::mmap(core::ptr::null_mut(), map_len, libc::PROT_READ | libc::PROT_WRITE, libc::MAP_PRIVATE | libc::MAP_ANON, -1, 0);
        if raw == libc::MAP_FAILED { alloc_failed(map_len); }
        #[cfg(any(target_os = "linux", target_os = "android"))]
        let _ = libc::madvise(raw, map_len, libc::MADV_DONTDUMP);
        #[cfg(any(target_os = "freebsd", target_os = "openbsd", target_os = "dragonfly"))]
        let _ = libc::madvise(raw, map_len, libc::MADV_NOCORE);
        let locked = libc::mlock(raw, map_len) == 0;
        (NonNull::new_unchecked(raw.cast()), locked)
    }
}

#[cfg(unix)]
unsafe fn unmap_secret(ptr: *mut u8, map_len: usize, locked: bool) {
    // SAFETY: Caller guarantees `ptr..ptr + map_len` is an unreferenced `map_secret` region.
    unsafe {
        if locked { let _ = libc::munlock(ptr.cast(), map_len); }
        let _ = libc::munmap(ptr.cast(), map_len);
    }
}

#[cfg(windows)]
fn map_secret(map_len: usize) -> (NonNull<u8>, bool) {
    use windows_sys::Win32::System::Memory::{VirtualAlloc, VirtualLock, MEM_COMMIT, MEM_RESERVE, PAGE_READWRITE};
    // SAFETY: Fresh anonymous virtual allocation; VirtualLock failure is a harmless quota hint.
    unsafe {
        let raw = VirtualAlloc(core::ptr::null(), map_len, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
        if raw.is_null() { alloc_failed(map_len); }
        let locked = VirtualLock(raw, map_len) != 0;
        (NonNull::new_unchecked(raw.cast()), locked)
    }
}

#[cfg(windows)]
unsafe fn unmap_secret(ptr: *mut u8, map_len: usize, locked: bool) {
    use windows_sys::Win32::System::Memory::{VirtualFree, VirtualUnlock, MEM_RELEASE};
    // SAFETY: Caller guarantees `ptr..ptr + map_len` is an unreferenced `map_secret` region.
    unsafe {
        if locked { let _ = VirtualUnlock(ptr.cast(), map_len); }
        let _ = VirtualFree(ptr.cast(), 0, MEM_RELEASE);
    }
}

/// Initializes `T` in a stack `MaybeUninit`, runs `f`, drops `T`, and volatile-zeroes the stack slot.
pub fn zeroize_after<T, R>(make: impl FnOnce() -> T, f: impl FnOnce(&T) -> R) -> R {
    let mut slot = core::mem::MaybeUninit::new(make());
    // SAFETY: `slot` was just initialized by `make()`.
    let out = f(unsafe { slot.assume_init_ref() });
    // SAFETY: `T` is dropped once here and never read again; `MaybeUninit<T>` imposes no validity
    // invariant after drop, so volatile-zeroing all `size_of::<T>()` bytes (including padding) is sound.
    unsafe {
        slot.assume_init_drop();
        core::slice::from_raw_parts_mut(slot.as_mut_ptr().cast::<u8>(), core::mem::size_of::<T>()).zeroize();
    }
    out
}

#[cfg(test)]
mod tests;
