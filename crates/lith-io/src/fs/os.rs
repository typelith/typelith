//! What `lith:fs` reads and sets differently per OS: creation modes and the `Stat` fields. Unix uses the `std::os::unix`
//! extensions as before; Windows follows libuv (Node's `fs.stat` there): the permission bits come from the read-only
//! attribute (`0o444` read-only, `0o666` otherwise, `0o111` added for directories), the type bits are the POSIX ones
//! (`S_IFDIR` / `S_IFREG` / `S_IFLNK`), `nlink` is 1, `blksize` 4096 and `blocks` the 512-byte blocks of the size;
//! `dev` / `ino` / `uid` / `gid` / `rdev` are 0 (std exposes the volume serial and file index only on nightly
//! `windows_by_handle`) and `ctime` is the modification time (std has no change time on Windows).
#[cfg(unix)]
use nix::fcntl::OFlag;
use std::fs;

use super::blocking::{Stat, StatFs};
use super::{FsError, err};

fn ms_of(t: std::io::Result<std::time::SystemTime>) -> f64 {
    t.ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as f64 * 1e3 + d.subsec_nanos() as f64 / 1e6)
        .unwrap_or(0.0)
}

/// The modes of new files and directories unless the program gives one.
pub const FILE_MODE: u32 = 0o666;
pub const DIR_MODE: u32 = 0o777;

/// The target's flag values are also the allowlist for numeric open.
#[cfg(unix)]
const OPEN_FLAGS: &[(&str, OFlag)] = &[
    ("O_RDONLY", OFlag::O_RDONLY), ("O_WRONLY", OFlag::O_WRONLY), ("O_RDWR", OFlag::O_RDWR),
    ("O_CREAT", OFlag::O_CREAT), ("O_EXCL", OFlag::O_EXCL), ("O_TRUNC", OFlag::O_TRUNC),
    ("O_APPEND", OFlag::O_APPEND), ("O_NOFOLLOW", OFlag::O_NOFOLLOW), ("O_DIRECTORY", OFlag::O_DIRECTORY),
];

#[cfg(unix)]
pub fn open_flag(name: &str) -> Result<i32, FsError> {
    OPEN_FLAGS.iter().find(|(key, _)| *key == name).map(|(_, flag)| flag.bits())
        .ok_or_else(|| err("EINVAL", crate::errno::posix::EINVAL, "open", ""))
}

#[cfg(unix)]
pub fn numeric_open_options(path: &str, flags: f64) -> Result<fs::OpenOptions, FsError> {
    use std::os::unix::fs::OpenOptionsExt;
    let bits = flags as i32;
    let allowed = OPEN_FLAGS.iter().fold(0, |bits, (_, flag)| bits | flag.bits());
    let access_mask = (OFlag::O_WRONLY | OFlag::O_RDWR).bits();
    let access = bits & access_mask;
    if f64::from(bits) != flags || bits & !allowed != 0 || access == access_mask {
        return Err(err("EINVAL", crate::errno::posix::EINVAL, "open", path));
    }
    // OpenOptions takes the access mode separately. The kernel checks the final
    // component and opens it in the same syscall, even for O_NOFOLLOW.
    let mut options = fs::OpenOptions::new();
    options.read(access != OFlag::O_WRONLY.bits()).write(access != OFlag::O_RDONLY.bits())
        .custom_flags(bits & !access_mask);
    Ok(options)
}

#[cfg(windows)]
pub fn open_flag(_name: &str) -> Result<i32, FsError> {
    Err(err("ENOTSUP", 0, "open", ""))
}

#[cfg(windows)]
pub fn numeric_open_options(path: &str, _flags: f64) -> Result<fs::OpenOptions, FsError> {
    Err(err("ENOTSUP", 0, "open", path))
}

/// A file this creates gets `mode` less the umask on Unix. On Windows, as in Node, it is read-only when the owner may not write.
pub fn file_mode(oo: &mut fs::OpenOptions, mode: u32) {
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(oo, mode);
    #[cfg(windows)]
    if mode & 0o200 == 0 {
        const FILE_ATTRIBUTE_READONLY: u32 = 1;
        std::os::windows::fs::OpenOptionsExt::attributes(oo, FILE_ATTRIBUTE_READONLY);
    }
}

/// Directories this creates get `mode` less the umask on Unix; Windows ignores it, as Node does.
pub fn dir_mode(b: &mut fs::DirBuilder, mode: u32) {
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(b, mode);
    #[cfg(windows)]
    let _ = (b, mode);
}

/// Whether both paths lead to one regular file (a hard link, a symbolic link or another spelling).
#[cfg(unix)]
pub fn same_file(a: &std::path::Path, b: &std::path::Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(a), Ok(b)) => a.is_file() && (a.dev(), a.ino()) == (b.dev(), b.ino()),
        _ => false,
    }
}

/// Compares the volume and the file index, which std does not expose on Windows.
#[cfg(windows)]
pub fn same_file(a: &std::path::Path, b: &std::path::Path) -> bool {
    fs::metadata(a).is_ok_and(|m| m.is_file()) && same_file::is_same_file(a, b).unwrap_or(false)
}

#[cfg(unix)]
pub fn statfs_of(p: &std::path::Path) -> std::io::Result<StatFs> {
    // statfs(2), as Node: every count is in blocks of `f_bsize`. (statvfs(3) counts in `f_frsize`, and its counts are 32 bits wide on Apple's
    // systems.) `f_bsize` is u32 there and a long on Linux and Android, the counts are 64 bits on all: hence the casts.
    let s = nix::sys::statfs::statfs(p)?;
    // `f_type` is a magic number on Linux and Android. Apple's has an index that differs between releases and that nix does not give: 0.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    let kind = s.filesystem_type().0 as f64;
    #[cfg(not(any(target_os = "linux", target_os = "android")))]
    let kind = 0.0;
    Ok(StatFs {
        kind,
        bsize: s.block_size() as f64,
        blocks: s.blocks() as f64,
        bfree: s.blocks_free() as f64,
        bavail: s.blocks_available() as f64,
        files: s.files() as f64,
        ffree: s.files_free() as f64,
    })
}

#[cfg(windows)]
fn volume_directory(p: &std::path::Path) -> std::io::Result<std::path::PathBuf> {
    // Windows asks for a directory on the target volume, even for a relative path or a link.
    let mut dir = fs::canonicalize(p)?;
    if !dir.metadata()?.is_dir() {
        dir.pop();
    }
    Ok(dir)
}

#[cfg(windows)]
pub fn statfs_of(p: &std::path::Path) -> std::io::Result<StatFs> {
    let s = lith_core::platform::disk::space(&volume_directory(p)?)?;
    let clusters = f64::from(s.free);
    Ok(StatFs { kind: 0.0, bsize: s.cluster as f64, blocks: f64::from(s.total), bfree: clusters, bavail: clusters, files: 0.0, ffree: 0.0 })
}

#[cfg(unix)]
pub fn stat_of(m: &fs::Metadata) -> Stat {
    use std::os::unix::fs::MetadataExt;
    let ms = |sec: i64, nsec: i64| sec as f64 * 1e3 + nsec as f64 / 1e6;
    Stat {
        dev: m.dev() as f64,
        ino: m.ino() as f64,
        mode: m.mode() as f64,
        nlink: m.nlink() as f64,
        uid: m.uid() as f64,
        gid: m.gid() as f64,
        rdev: m.rdev() as f64,
        size: m.size() as f64,
        blksize: m.blksize() as f64,
        blocks: m.blocks() as f64,
        atime_ms: ms(m.atime(), m.atime_nsec()),
        mtime_ms: ms(m.mtime(), m.mtime_nsec()),
        ctime_ms: ms(m.ctime(), m.ctime_nsec()),
        birthtime_ms: ms_of(m.created()),
    }
}

#[cfg(windows)]
pub fn stat_of(m: &fs::Metadata) -> Stat {
    const S_IFDIR: u32 = 0o040000;
    const S_IFREG: u32 = 0o100000;
    const S_IFLNK: u32 = 0o120000;
    let t = m.file_type();
    let kind = if t.is_symlink() { S_IFLNK } else if t.is_dir() { S_IFDIR } else { S_IFREG };
    let mut mode = kind | if m.permissions().readonly() { 0o444 } else { 0o666 };
    if t.is_dir() {
        mode |= 0o111;
    }
    let size = m.len();
    Stat {
        dev: 0.0,
        ino: 0.0,
        mode: mode as f64,
        nlink: 1.0,
        uid: 0.0,
        gid: 0.0,
        rdev: 0.0,
        size: size as f64,
        blksize: 4096.0,
        blocks: size.div_ceil(512) as f64,
        atime_ms: ms_of(m.accessed()),
        mtime_ms: ms_of(m.modified()),
        ctime_ms: ms_of(m.modified()),
        birthtime_ms: ms_of(m.created()),
    }
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn a_bare_filename_resolves_to_the_current_directory() {
        let dir = super::volume_directory(std::path::Path::new("Cargo.toml")).unwrap();
        assert_eq!(dir, std::fs::canonicalize(".").unwrap());
    }

    #[test]
    fn modes_follow_libuv() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        assert_eq!(super::stat_of(&std::fs::metadata(dir).unwrap()).mode as u32, 0o040777);
        let f = dir.join("f");
        std::fs::write(&f, b"abc").unwrap();
        let mut p = std::fs::metadata(&f).unwrap().permissions();
        assert_eq!(super::stat_of(&std::fs::metadata(&f).unwrap()).mode as u32, 0o100666);
        p.set_readonly(true);
        std::fs::set_permissions(&f, p.clone()).unwrap();
        assert_eq!(super::stat_of(&std::fs::metadata(&f).unwrap()).mode as u32, 0o100444);
        p.set_readonly(false);
        std::fs::set_permissions(&f, p).unwrap();
    }
}
