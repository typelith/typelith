//! Lith.readMemory. Only the OS interprets the source address, always
//! in the current process. The inspector must authorize the target and
//! pin/pause it when a consistent snapshot is needed. Reads are not atomic.

/// Bound the allocation before touching any target pages. Larger inspector
/// requests can page through the range one chunk at a time.
pub const MAX_READ: usize = 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
#[non_exhaustive]
pub enum ProbeError {
    TooLarge,
    AddressOverflow,
    /// errno, Mach kern_return_t or Win32 GetLastError, respectively.
    System(i32),
    ShortRead {
        copied: usize,
    },
    Unsupported,
}

/// Return all requested bytes or an error. Never publish a partial buffer.
pub fn read(address: usize, length: usize) -> Result<Vec<u8>, ProbeError> {
    if length > MAX_READ {
        return Err(ProbeError::TooLarge);
    }
    address
        .checked_add(length)
        .ok_or(ProbeError::AddressOverflow)?;
    if length == 0 {
        return Ok(Vec::new());
    }
    let mut bytes = vec![0; length];
    let copied = copy_from_self(address, &mut bytes)?;
    if copied != length {
        return Err(ProbeError::ShortRead { copied });
    }
    Ok(bytes)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn copy_from_self(address: usize, out: &mut [u8]) -> Result<usize, ProbeError> {
    let dst = libc::iovec {
        iov_base: out.as_mut_ptr().cast(),
        iov_len: out.len(),
    };
    let src = libc::iovec {
        iov_base: address as *mut _,
        iov_len: out.len(),
    };
    // SAFETY: both descriptors and the entire destination live through
    // the syscall. The kernel validates the remote iovec against our PID.
    let n = unsafe { libc::process_vm_readv(libc::getpid(), &dst, 1, &src, 1, 0) };
    usize::try_from(n)
        .map_err(|_| ProbeError::System(std::io::Error::last_os_error().raw_os_error().unwrap()))
}

#[cfg(target_vendor = "apple")]
fn copy_from_self(address: usize, out: &mut [u8]) -> Result<usize, ProbeError> {
    unsafe extern "C" {
        static mach_task_self_: u32;
        fn mach_vm_read_overwrite(
            task: u32,
            address: u64,
            size: u64,
            data: u64,
            copied: *mut u64,
        ) -> i32;
    }
    let mut copied = 0;
    // SAFETY: the self task port is supplied by libSystem. Both output
    // pointers stay writable for their specified sizes throughout the call.
    let status = unsafe {
        mach_vm_read_overwrite(
            mach_task_self_,
            address as u64,
            out.len() as u64,
            out.as_mut_ptr() as u64,
            &mut copied,
        )
    };
    if status != 0 {
        return Err(ProbeError::System(status));
    }
    Ok(copied as usize)
}

#[cfg(windows)]
fn copy_from_self(address: usize, out: &mut [u8]) -> Result<usize, ProbeError> {
    use windows_sys::Win32::System::{
        Diagnostics::Debug::ReadProcessMemory, Threading::GetCurrentProcess,
    };
    let mut copied = 0;
    // SAFETY: the pseudo-handle is valid for this process. The OS checks
    // the source and writes at most out.len() bytes into the live slice.
    let ok = unsafe {
        ReadProcessMemory(
            GetCurrentProcess(),
            address as *const _,
            out.as_mut_ptr().cast(),
            out.len(),
            &mut copied,
        )
    };
    if ok == 0 {
        return Err(ProbeError::System(
            std::io::Error::last_os_error().raw_os_error().unwrap(),
        ));
    }
    Ok(copied)
}

#[cfg(not(any(
    target_os = "linux",
    target_os = "android",
    target_vendor = "apple",
    windows
)))]
fn copy_from_self(_: usize, _: &mut [u8]) -> Result<usize, ProbeError> {
    Err(ProbeError::Unsupported)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_before_allocation() {
        assert_eq!(read(usize::MAX, 0), Ok(vec![]));
        assert_eq!(read(1, MAX_READ + 1), Err(ProbeError::TooLarge));
        assert_eq!(read(usize::MAX - 1, 3), Err(ProbeError::AddressOverflow));
    }

    #[cfg(any(
        target_os = "linux",
        target_os = "android",
        target_vendor = "apple",
        windows
    ))]
    #[test]
    fn exact_unaligned_slice_and_unmapped_address() {
        let bytes = b"abc\0def";
        assert_eq!(read(bytes.as_ptr() as usize + 1, 4), Ok(b"bc\0d".to_vec()));
        assert!(matches!(read(1, 4), Err(ProbeError::System(_))));
    }

    #[cfg(any(target_os = "linux", target_os = "android", target_vendor = "apple"))]
    #[test]
    fn guard_page_never_returns_partial_data() {
        // SAFETY: reserve two private pages and change only the second
        // page within that mapping. Release both before checking results.
        let (prefix, crossing) = unsafe {
            let size = libc::sysconf(libc::_SC_PAGESIZE);
            assert!(size > 0);
            let page = size as usize;
            let base = libc::mmap(
                std::ptr::null_mut(),
                page * 2,
                libc::PROT_READ,
                libc::MAP_PRIVATE | libc::MAP_ANON,
                -1,
                0,
            );
            assert_ne!(base, libc::MAP_FAILED);
            let guard = base.byte_add(page);
            assert_eq!(libc::mprotect(guard, page, libc::PROT_NONE), 0);
            let prefix = read(guard as usize - 1, 1);
            let crossing = read(guard as usize - 1, 2);
            assert_eq!(libc::munmap(base, page * 2), 0);
            (prefix, crossing)
        };
        assert_eq!(prefix, Ok(vec![0]));
        assert!(matches!(
            crossing,
            Err(ProbeError::ShortRead { copied: 1 } | ProbeError::System(_))
        ));
    }
}
