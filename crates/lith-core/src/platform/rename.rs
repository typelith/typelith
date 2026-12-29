//! Both operations require one OS call. Never retry with an ordinary rename.
use std::io;
use std::path::Path;

pub enum AtomicRename {
    NoReplace,
    Exchange,
}

impl AtomicRename {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub fn apply(self, from: &Path, to: &Path) -> io::Result<()> {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;

        let from = CString::new(from.as_os_str().as_bytes())?;
        let to = CString::new(to.as_os_str().as_bytes())?;
        #[cfg(target_os = "linux")]
        let rc = {
            let flags = match self {
                Self::NoReplace => libc::RENAME_NOREPLACE,
                Self::Exchange => libc::RENAME_EXCHANGE,
            };
            // SAFETY: both C strings live through the call. Use the syscall even on libc without renameat2.
            unsafe { libc::syscall(libc::SYS_renameat2, libc::AT_FDCWD, from.as_ptr(), libc::AT_FDCWD, to.as_ptr(), flags) }
        };
        #[cfg(target_os = "macos")]
        let rc = {
            let flags = match self {
                Self::NoReplace => libc::RENAME_EXCL,
                Self::Exchange => libc::RENAME_SWAP,
            };
            // SAFETY: both C strings live through the call.
            unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), flags) }
        };
        if rc == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::EINVAL | libc::ENOSYS | libc::EOPNOTSUPP) => Err(io::Error::from_raw_os_error(libc::ENOTSUP)),
            _ => Err(error),
        }
    }

    #[cfg(windows)]
    pub fn apply(self, from: &Path, to: &Path) -> io::Result<()> {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::{
            ERROR_CALL_NOT_IMPLEMENTED, ERROR_INVALID_FUNCTION, ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED,
        };
        use windows_sys::Win32::Storage::FileSystem::MoveFileExW;

        if let Self::Exchange = self {
            return Err(io::Error::from_raw_os_error(ERROR_NOT_SUPPORTED as i32));
        }
        let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<_>>();
        let (from, to) = (wide(from), wide(to));
        if from[..from.len() - 1].contains(&0) || to[..to.len() - 1].contains(&0) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        // SAFETY: live NUL-terminated paths. Zero flags forbid both replacement and cross-volume copying.
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } != 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        match error.raw_os_error().map(|n| n as u32) {
            Some(ERROR_INVALID_PARAMETER | ERROR_INVALID_FUNCTION | ERROR_CALL_NOT_IMPLEMENTED) => {
                Err(io::Error::from_raw_os_error(ERROR_NOT_SUPPORTED as i32))
            }
            _ => Err(error),
        }
    }

    #[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
    pub fn apply(self, _from: &Path, _to: &Path) -> io::Result<()> {
        Err(io::Error::from_raw_os_error(libc::ENOTSUP))
    }
}
