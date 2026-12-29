//! Direct OS mappings for GC pages; no call to the selected system allocator.
//! A successful mapping is zero-filled, 64 KiB aligned, and wholly below 2^48.
//! Failure to obtain a low address is reported, never silently truncated.

use super::{last_error, Error, Result};
use core::ptr::NonNull;

pub const ALIGNMENT: usize = 64 * 1024;
pub const ADDRESS_LIMIT: usize = 1 << 48;

/// On Linux with THP=always, touching one small allocation on each executor
/// thread can fault in a full 2 MiB per arena. Prefer base pages for sparse
/// heaps, while preserving explicit huge-page advice where supported.
#[cfg(target_os = "linux")]
pub fn prefer_base_pages() {
    const EXCEPT_ADVISED: libc::c_ulong = 1 << 1;
    // SAFETY: these prctl operations take only scalar arguments. Page policy
    // is optional and must not prevent startup on older or restricted kernels.
    unsafe {
        if libc::prctl(libc::PR_GET_THP_DISABLE, 0usize, 0usize, 0usize, 0usize) == 0
            && libc::prctl(libc::PR_SET_THP_DISABLE, 1usize, EXCEPT_ADVISED, 0usize, 0usize) < 0
        {
            libc::prctl(libc::PR_SET_THP_DISABLE, 1usize, 0usize, 0usize, 0usize);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Protection {
    None,
    Read,
    ReadWrite,
}

/// An owned OS region. No Rust references to its contents are manufactured.
#[derive(Debug)]
pub struct Region {
    address: NonNull<u8>,
    length: usize,
}
// Transferring/sharing a mapping does not itself access its bytes. Dereferencing
// as_ptr or changing protection remains unsafe and needs external coordination.
unsafe impl Send for Region {}
unsafe impl Sync for Region {}

impl Region {
    pub fn as_ptr(&self) -> *mut u8 {
        self.address.as_ptr()
    }
    pub fn len(&self) -> usize {
        self.length
    }
    pub fn is_empty(&self) -> bool {
        false
    }

    /// Change protection on an OS-page-aligned subrange (not necessarily 64 KiB).
    ///
    /// # Safety
    /// No access may conflict with the new protection, including on other threads.
    pub unsafe fn protect(
        &self,
        offset: usize,
        length: usize,
        protection: Protection,
    ) -> Result<()> {
        let page = page_size()?;
        if length == 0
            || !offset.is_multiple_of(page)
            || !length.is_multiple_of(page)
            || offset
                .checked_add(length)
                .is_none_or(|end| end > self.length)
        {
            return Err(Error::InvalidInput);
        }
        let address = self.as_ptr().add(offset).cast();
        #[cfg(unix)]
        if libc::mprotect(address, length, native_protection(protection)) != 0 {
            return Err(last_error());
        }
        #[cfg(windows)]
        {
            let mut previous = 0;
            if windows_sys::Win32::System::Memory::VirtualProtect(
                address,
                length,
                native_protection(protection),
                &mut previous,
            ) == 0
            {
                return Err(last_error());
            }
        }
        Ok(())
    }

    /// Discard unused pages. Caller must exclude concurrent accesses.
    pub unsafe fn discard(&self) {
        #[cfg(unix)]
        libc::madvise(self.as_ptr().cast(), self.len(), libc::MADV_DONTNEED);
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Memory::{VirtualFree, MEM_DECOMMIT};
            assert_ne!(
                VirtualFree(self.as_ptr().cast(), self.len(), MEM_DECOMMIT),
                0,
                "GC retired mapping decommit"
            );
        }
    }

    /// Explicitly release the mapping. On error ownership remains with caller.
    ///
    /// # Safety
    /// No outstanding pointer may be used after successful unmapping.
    pub unsafe fn unmap(self) -> core::result::Result<(), (Error, Self)> {
        match release(self.as_ptr(), self.length) {
            Ok(()) => {
                core::mem::forget(self);
                Ok(())
            }
            Err(error) => Err((error, self)),
        }
    }
}

impl Drop for Region {
    fn drop(&mut self) {
        unsafe {
            let _ = release(self.as_ptr(), self.length);
        }
    }
}

pub fn page_size() -> Result<usize> {
    #[cfg(unix)]
    {
        use nix::unistd::{sysconf, SysconfVar};
        sysconf(SysconfVar::PAGE_SIZE)
            .map_err(|error| Error::System(error as u32))?
            .and_then(|size| usize::try_from(size).ok())
            .filter(|size| *size > 0)
            .ok_or(Error::InvalidInput)
    }
    #[cfg(windows)]
    {
        let mut info = unsafe { core::mem::zeroed() };
        unsafe {
            windows_sys::Win32::System::SystemInformation::GetSystemInfo(&mut info);
        }
        Ok(info.dwPageSize as usize)
    }
}

/// Map a nonzero multiple of 64 KiB. The OS chooses an address; high mappings
/// are released and retried with low hints. Hints never replace existing pages.
pub fn map(length: usize) -> Result<Region> {
    if length == 0 || !length.is_multiple_of(ALIGNMENT) || length >= ADDRESS_LIMIT {
        return Err(Error::InvalidInput);
    }
    // Low hints also handle Linux configurations whose default mmap base is
    // above 48 bits. Never use MAP_FIXED, which could destroy a live mapping.
    for hint in [0, 1usize << 32, 1usize << 36, 1usize << 40, 1usize << 44] {
        if let Some(region) = map_at_hint(length, hint)? {
            return Ok(region);
        }
    }
    Err(Error::AddressOutOfRange)
}

fn map_at_hint(length: usize, hint: usize) -> Result<Option<Region>> {
    #[cfg(unix)]
    unsafe {
        let total = length.checked_add(ALIGNMENT).ok_or(Error::InvalidInput)?;
        let raw = libc::mmap(
            hint as *mut _,
            total,
            libc::PROT_READ | libc::PROT_WRITE,
            libc::MAP_PRIVATE | libc::MAP_ANON,
            -1,
            0,
        );
        if raw == libc::MAP_FAILED {
            return Err(last_error());
        }
        let base = raw as usize;
        let aligned = (base + ALIGNMENT - 1) & !(ALIGNMENT - 1);
        if aligned == 0
            || aligned
                .checked_add(length)
                .is_none_or(|end| end > ADDRESS_LIMIT)
        {
            libc::munmap(raw, total);
            return Ok(None);
        }
        let prefix = aligned - base;
        let suffix = total - prefix - length;
        // Both trims are whole OS pages on all supported targets.
        if prefix != 0 && libc::munmap(raw, prefix) != 0 {
            let error = last_error();
            libc::munmap(raw, total);
            return Err(error);
        }
        if suffix != 0 && libc::munmap((aligned + length) as *mut _, suffix) != 0 {
            let error = last_error();
            libc::munmap(aligned as *mut _, total - prefix);
            return Err(error);
        }
        Ok(Some(Region {
            address: NonNull::new_unchecked(aligned as *mut u8),
            length,
        }))
    }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Memory::*;
        let raw = VirtualAlloc(
            hint as *const _,
            length,
            MEM_RESERVE | MEM_COMMIT,
            PAGE_READWRITE,
        );
        if raw.is_null() {
            // A nonzero hint is an exact reservation on Windows; it may collide.
            return if hint == 0 {
                Err(last_error())
            } else {
                Ok(None)
            };
        }
        let base = raw as usize;
        if base % ALIGNMENT != 0
            || base
                .checked_add(length)
                .is_none_or(|end| end > ADDRESS_LIMIT)
        {
            VirtualFree(raw, 0, MEM_RELEASE);
            return Ok(None);
        }
        Ok(Some(Region {
            address: NonNull::new_unchecked(raw.cast()),
            length,
        }))
    }
}

unsafe fn release(address: *mut u8, length: usize) -> Result<()> {
    #[cfg(unix)]
    if libc::munmap(address.cast(), length) != 0 {
        return Err(last_error());
    }
    #[cfg(windows)]
    {
        let _ = length;
        if windows_sys::Win32::System::Memory::VirtualFree(
            address.cast(),
            0,
            windows_sys::Win32::System::Memory::MEM_RELEASE,
        ) == 0
        {
            return Err(last_error());
        }
    }
    Ok(())
}

#[cfg(unix)]
fn native_protection(protection: Protection) -> i32 {
    match protection {
        Protection::None => libc::PROT_NONE,
        Protection::Read => libc::PROT_READ,
        Protection::ReadWrite => libc::PROT_READ | libc::PROT_WRITE,
    }
}
#[cfg(windows)]
fn native_protection(protection: Protection) -> u32 {
    use windows_sys::Win32::System::Memory::*;
    match protection {
        Protection::None => PAGE_NOACCESS,
        Protection::Read => PAGE_READONLY,
        Protection::ReadWrite => PAGE_READWRITE,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mappings_are_aligned_low_zero_filled_and_writable_to_the_last_byte() {
        #[cfg_attr(not(unix), allow(unused_variables))]
        for (round, length) in [ALIGNMENT, 3 * ALIGNMENT].into_iter().cycle().take(32).enumerate() {
            // The OS places mappings next to each other: pages in between move the next one off a 64 KiB boundary.
            #[cfg(unix)]
            {
                let spacer = page_size().unwrap() * (1 + round % 3);
                // SAFETY: fresh anonymous pages that nothing accesses. They live as long as the test process.
                let at = unsafe { libc::mmap(core::ptr::null_mut(), spacer, libc::PROT_NONE, libc::MAP_PRIVATE | libc::MAP_ANON, -1, 0) };
                assert_ne!(at, libc::MAP_FAILED);
            }
            let region = map(length).unwrap();
            let base = region.as_ptr() as usize;
            assert_eq!((base % ALIGNMENT, region.len()), (0, length));
            assert!(base != 0 && base + length <= ADDRESS_LIMIT, "{base:#x}");
            // SAFETY: the region is owned here and mapped read-write over its whole length.
            unsafe {
                assert!((0..length).all(|i| region.as_ptr().add(i).read() == 0));
                region.as_ptr().write(1);
                region.as_ptr().add(length - 1).write(2);
                assert_eq!((region.as_ptr().read(), region.as_ptr().add(length - 1).read()), (1, 2));
                region.unmap().unwrap();
            }
        }
    }

    #[test]
    fn lengths_that_are_not_whole_low_64k_units_are_refused() {
        for length in [0, 1, ALIGNMENT - 1, ALIGNMENT + 1, ADDRESS_LIMIT, usize::MAX & !(ALIGNMENT - 1)] {
            assert!(matches!(map(length), Err(Error::InvalidInput)), "{length:#x}");
        }
    }

    #[test]
    fn protection_stays_inside_the_region_and_on_page_boundaries() {
        let page = page_size().unwrap();
        let region = map(ALIGNMENT).unwrap();
        for (offset, length) in [(0, 0), (1, page), (0, page - 1), (0, ALIGNMENT + page), (ALIGNMENT, page), (usize::MAX & !(page - 1), page)] {
            // SAFETY: every one of these is refused before the OS is asked.
            let result = unsafe { region.protect(offset, length, Protection::None) };
            assert!(matches!(result, Err(Error::InvalidInput)), "{offset:#x}+{length:#x}");
        }
    }

    /// The kernel reports EFAULT for a buffer the process may not access, so the protection is observed without a signal.
    #[cfg(unix)]
    #[test]
    fn protection_is_enforced_on_exactly_the_requested_pages() {
        use std::os::fd::AsRawFd;
        let (reader, writer) = std::io::pipe().unwrap();
        let page = page_size().unwrap();
        // Four units: with 64 KiB OS pages the protected page still has a neighbour on each side.
        let region = map(4 * ALIGNMENT).unwrap();
        let at = |offset: usize| region.as_ptr().wrapping_add(offset).cast();
        // SAFETY: the pipe and the region outlive the calls; an inaccessible buffer is an error return, not a fault.
        let readable = |offset| unsafe {
            let sent = libc::write(writer.as_raw_fd(), at(offset), 1) == 1;
            let mut sink = 0u8;
            assert!(!sent || libc::read(reader.as_raw_fd(), (&raw mut sink).cast(), 1) == 1);
            sent
        };
        // SAFETY: as above; a refused read leaves its byte in the pipe, which is then drained.
        let writable = |offset| unsafe {
            assert_eq!(libc::write(writer.as_raw_fd(), [7u8].as_ptr().cast(), 1), 1);
            let stored = libc::read(reader.as_raw_fd(), at(offset), 1) == 1;
            let mut sink = 0u8;
            assert!(stored || libc::read(reader.as_raw_fd(), (&raw mut sink).cast(), 1) == 1);
            stored
        };
        for (protection, expected) in [(Protection::None, (false, false)), (Protection::Read, (true, false)), (Protection::ReadWrite, (true, true))] {
            // SAFETY: nothing else accesses the region.
            unsafe { region.protect(page, page, protection).unwrap() };
            assert_eq!((readable(page), writable(page)), expected, "{protection:?} first byte");
            assert_eq!((readable(2 * page - 1), writable(2 * page - 1)), expected, "{protection:?} last byte");
            for neighbour in [page - 1, 2 * page] {
                assert_eq!((readable(neighbour), writable(neighbour)), (true, true), "{protection:?} neighbour {neighbour:#x}");
            }
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn discarded_pages_read_as_zero_again() {
        let region = map(ALIGNMENT).unwrap();
        // SAFETY: the region is owned here and stays mapped read-write.
        unsafe {
            region.as_ptr().write_bytes(0xa5, ALIGNMENT);
            region.discard();
            assert!((0..ALIGNMENT).all(|i| region.as_ptr().add(i).read() == 0));
        }
    }
}
