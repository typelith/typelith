//! The room on a volume (Windows; Unix asks through nix).
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceW;

pub struct Space {
    /// Bytes of one cluster.
    pub cluster: u64,
    pub total: u32,
    /// For the user of this process.
    pub free: u32,
}

/// Of the volume that the directory `dir` is on.
pub fn space(dir: &Path) -> io::Result<Space> {
    let mut name: Vec<u16> = dir.as_os_str().encode_wide().collect();
    // A share is only found with its last separator.
    if !matches!(name.last(), Some(&c) if c == u16::from(b'\\') || c == u16::from(b'/')) {
        name.push(u16::from(b'\\'));
    }
    name.push(0);
    let (mut sectors, mut bytes, mut free, mut total) = (0, 0, 0, 0);
    // SAFETY: the name ends with NUL and every pointer is to a live u32.
    let ok = unsafe { GetDiskFreeSpaceW(name.as_ptr(), &mut sectors, &mut bytes, &mut free, &mut total) };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(Space { cluster: u64::from(sectors) * u64::from(bytes), total, free })
}
