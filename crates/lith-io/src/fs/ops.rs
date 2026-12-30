//! The file operations themselves (tokio::fs). Errors are structured [`FsError`]; the `path` field is the guest's path.

use std::fs::File;
use std::io::{self, IoSlice, Write};
use std::path::{Path, PathBuf};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use super::{DirEntry, FileKind, FsError};

use super::err;

pub use crate::errno_name;

pub fn io_error(e: &io::Error, syscall: &'static str, path: &str) -> FsError {
    match e.raw_os_error() {
        Some(n) => err(errno_name(n), n, syscall, path),
        None => {
            use crate::errno::posix;
            let (name, n) = match e.kind() {
                io::ErrorKind::NotFound => ("ENOENT", posix::ENOENT),
                io::ErrorKind::PermissionDenied => ("EACCES", posix::EACCES),
                io::ErrorKind::AlreadyExists => ("EEXIST", posix::EEXIST),
                io::ErrorKind::InvalidInput => ("EINVAL", posix::EINVAL),
                _ => return err("E_UNKNOWN", 0, syscall, path),
            };
            err(name, n, syscall, path)
        }
    }
}

pub async fn read_file(p: &Path, guest: &str) -> Result<Vec<u8>, FsError> {
    let f = match tokio::fs::File::open(p).await {
        Ok(f) => f,
        Err(e) => {
            if e.kind() == io::ErrorKind::PermissionDenied && tokio::fs::metadata(p).await.is_ok_and(|m| m.is_dir()) {
                return Err(err("EISDIR", crate::errno::posix::EISDIR, "read", guest));
            }
            return Err(io_error(&e, "open", guest));
        }
    };
    let meta = f.metadata().await.map_err(|e| io_error(&e, "fstat", guest))?;
    if meta.is_dir() {
        return Err(err("EISDIR", crate::errno::posix::EISDIR, "read", guest));
    }
    let too_large = || err("EFBIG", crate::errno::posix::EFBIG, "read", guest);
    if meta.is_file() && meta.len() > MAX_BUFFER {
        return Err(too_large());
    }
    // Leave room for read_to_end's EOF probe. Bound speculative allocation
    // even when a sparse file shrinks between fstat and read.
    let reserve = if meta.is_file() { meta.len().min(8 << 20) as usize + 32 } else { 0 };
    let mut data = Vec::with_capacity(reserve);
    f.take(MAX_BUFFER + 1).read_to_end(&mut data).await.map_err(|e| io_error(&e, "read", guest))?;
    if data.len() as u64 > MAX_BUFFER {
        return Err(too_large());
    }
    Ok(data)
}

/// Length limit of an ArrayBuffer (Node's readFile also fails at 2 GiB).
const MAX_BUFFER: u64 = i32::MAX as u64;

fn write_all_vectored(f: &mut File, iov: &[&[u8]], guest: &str) -> Result<(), FsError> {
    let mut slices: Vec<IoSlice<'_>> = iov.iter().filter(|b| !b.is_empty()).map(|b| IoSlice::new(b)).collect();
    let mut rest = &mut slices[..];
    while !rest.is_empty() {
        match f.write_vectored(rest) {
            Ok(0) => return Err(io_error(&io::Error::from(io::ErrorKind::WriteZero), "write", guest)),
            Ok(n) => IoSlice::advance_slices(&mut rest, n),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(io_error(&e, "write", guest)),
        }
    }
    Ok(())
}

static NEXT_TEMP_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// Generates a unique temporary file path in the same directory (atomic writes create it with `O_EXCL`; the rename is atomic within one file system).
pub fn temp_path(p: &Path) -> PathBuf {
    let seq = NEXT_TEMP_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let suffix = format!(".tmp.{}.{seq}", std::process::id());
    // When the target name plus suffix exceeds the file name limit (255), use a short name, still in the same directory
    if p.file_name().is_some_and(|name| name.len() + suffix.len() > 255) {
        return p.with_file_name(format!("lith{suffix}"));
    }
    let mut s = p.as_os_str().to_owned();
    s.push(suffix);
    PathBuf::from(s)
}

fn open_unique_temp(p: &Path, guest: &str, mode: u32) -> Result<(File, PathBuf, String), FsError> {
    const MAX_ATTEMPTS: usize = 64;
    for attempt in 0..MAX_ATTEMPTS {
        let tmp = temp_path(p);
        let tmp_guest = format!("{guest}.tmp");
        let mut oo = std::fs::OpenOptions::new();
        oo.write(true).create_new(true);
        super::os::file_mode(&mut oo, mode);
        match oo.open(&tmp) {
            Ok(file) => return Ok((file, tmp, tmp_guest)),
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists && attempt + 1 < MAX_ATTEMPTS => continue,
            Err(e) => return Err(io_error(&e, "open", &tmp_guest)),
        }
    }
    unreachable!()
}

/// An atomic write changes the file a link points to, like a plain write (Node's `writeFile`): the link stays; if the pointed-to file does not exist yet it is created there.
fn followed(p: &Path, guest: &str) -> Result<PathBuf, FsError> {
    // A link loop is reported by the system as ELOOP
    if let Err(e) = std::fs::metadata(p) {
        if e.kind() != io::ErrorKind::NotFound {
            return Err(io_error(&e, "open", guest));
        }
    }
    let mut at = p.to_path_buf();
    for _ in 0..40 {
        let Ok(to) = std::fs::read_link(&at) else { break };
        at = at.parent().unwrap_or(Path::new("")).join(to);
    }
    Ok(at)
}

/// Permission bits when overwriting a file: if owner or group could not be kept, drop the corresponding setuid / setgid; if the group changed, group permissions are reduced to no more than others'.
#[cfg(unix)]
pub fn kept_mode(mode: u32, same_owner: bool, same_group: bool) -> u32 {
    let mut kept = mode & 0o7777;
    if !same_owner {
        kept &= !0o4000;
    }
    if !same_group {
        kept &= !0o2070 | ((kept & 0o007) << 3);
    }
    kept
}

/// The temporary file takes over the owner and permissions of the original (not ACLs or extended attributes). Only a privileged process can change the owner.
#[cfg(unix)]
fn keep_access(file: &File, old: &std::fs::Metadata) -> io::Result<()> {
    use std::os::unix::fs::{MetadataExt, PermissionsExt, fchown};
    // Owner before permissions: changing the owner clears setuid / setgid
    if fchown(file, Some(old.uid()), Some(old.gid())).is_err() {
        let _ = fchown(file, None, Some(old.gid()));
    }
    let new = file.metadata()?;
    let mode = kept_mode(old.mode(), new.uid() == old.uid(), new.gid() == old.gid());
    file.set_permissions(std::fs::Permissions::from_mode(mode))
}

/// The rename is recorded in the directory: unless the directory reaches disk, a power cut brings back the old name. The rename already took effect, so failing here is not a write failure.
fn sync_parent(p: &Path) {
    #[cfg(unix)]
    if let Ok(dir) = std::fs::File::open(p.parent().filter(|d| !d.as_os_str().is_empty()).unwrap_or(Path::new("."))) {
        let _ = dir.sync_all();
    }
    #[cfg(not(unix))]
    let _ = p;
}

/// atomic `write_file_v`: writes to a unique `O_EXCL` temporary file, `sync_all`, then renames to the target; on failure the temporary file is removed (the target is untouched).
/// If the target exists its permission bits and owner are kept (see `keep_access`); `mode` applies only to creation.
pub fn replace_vectored_file(p: &Path, guest: &str, iov: &[&[u8]], mode: u32) -> Result<(), FsError> {
    let target = followed(p, guest)?;
    let p = target.as_path();
    let old = std::fs::metadata(p).ok();
    // A temporary file that will take the original's permissions is readable only by us while being written
    let (mut file, tmp, tmp_guest) = open_unique_temp(p, guest, if old.is_some() { 0o600 } else { mode })?;
    let r = write_all_vectored(&mut file, iov, &tmp_guest)
        .and_then(|_| {
            #[cfg(unix)]
            if let Some(old) = &old {
                keep_access(&file, old).map_err(|e| io_error(&e, "chmod", &tmp_guest))?;
            }
            Ok(())
        })
        .and_then(|_| file.sync_all().map_err(|e| io_error(&e, "fsync", &tmp_guest)))
        .and_then(|_| {
            drop(file);
            std::fs::rename(&tmp, p).map_err(|e| io_error(&e, "rename", guest))
        });
    match r {
        Ok(()) => sync_parent(p),
        Err(_) => _ = std::fs::remove_file(&tmp),
    }
    r
}

pub async fn replace_file(path: PathBuf, guest: String, bytes: Vec<u8>, mode: u32) -> Result<(), FsError> {
    let display_path = guest.clone();
    tokio::task::spawn_blocking(move || replace_vectored_file(&path, &guest, &[&bytes], mode))
        .await
        .unwrap_or_else(|_| Err(err("E_UNKNOWN", 0, "write", &display_path)))
}

pub async fn write_file(p: &Path, guest: &str, data: &[u8], append: bool, mode: u32) -> Result<(), FsError> {
    let mut oo = std::fs::OpenOptions::new();
    oo.write(true).create(true);
    super::os::file_mode(&mut oo, mode);
    if append {
        oo.append(true);
    } else {
        oo.truncate(true);
    }
    let mut f = tokio::fs::OpenOptions::from(oo).open(p).await.map_err(|e| io_error(&e, "open", guest))?;
    f.write_all(data).await.map_err(|e| io_error(&e, "write", guest))?;
    // tokio::fs::File completes writes in the background; wait for them
    f.flush().await.map_err(|e| io_error(&e, "write", guest))?;
    Ok(())
}

/// Limit of the chunk size of file read streams.
pub const STREAM_CHUNK_MAX: usize = 1 << 20;

pub async fn remove_file(p: &Path, guest: &str) -> Result<(), FsError> {
    tokio::fs::remove_file(p).await.map_err(|e| io_error(&e, "unlink", guest))
}

pub async fn read_dir(p: &Path, guest: &str) -> Result<Vec<DirEntry>, FsError> {
    let e = |x: io::Error| io_error(&x, "scandir", guest);
    let mut rd = tokio::fs::read_dir(p).await.map_err(e)?;
    let mut out = Vec::new();
    while let Some(entry) = rd.next_entry().await.map_err(e)? {
        let kind = match entry.file_type().await {
            Ok(t) if t.is_symlink() => FileKind::Symlink,
            Ok(t) if t.is_dir() => FileKind::Dir,
            Ok(t) if t.is_file() => FileKind::File,
            _ => FileKind::Other,
        };
        out.push(DirEntry { name: entry.file_name().to_string_lossy().into_owned(), kind });
    }
    super::blocking::sort_entries(&mut out);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::os::FILE_MODE;

    #[tokio::test]
    async fn write_creates_appends_and_truncates() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        let p = dir.join("w");
        write_file(&p, "w", b"abcd", false, FILE_MODE).await.unwrap();
        write_file(&p, "w", b"ef", true, FILE_MODE).await.unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"abcdef");
        write_file(&p, "w", &[], false, FILE_MODE).await.unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), b"");
        assert!(write_file(dir, "dir", b"", false, FILE_MODE).await.is_err());
        let e = write_file(&dir.join("no/x"), "no/x", b"a", false, FILE_MODE).await.unwrap_err();
        assert_eq!((e.code, e.syscall), ("ENOENT", "open"));
        let dir_err = read_file(dir, "dir").await.unwrap_err();
        assert_eq!((dir_err.code, dir_err.syscall), ("EISDIR", "read"));
    }
}
