//! File operations use the existing OS leaves and settle through a runtime Port.
//!
//! Failures are Node's errors made here ([`lith_io::fs::stream::fs_error`]: the message of [`FsError::message`], a TypeError
//! for a path with a NUL byte). Stats project directly into lith:fs instances.
#![forbid(unsafe_code)]

use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
#[cfg(unix)]
use std::os::unix::fs::{FileExt, PermissionsExt};
#[cfg(windows)]
#[path = "fs_win.rs"]
mod portable;
#[cfg(windows)]
use portable::FileExt;

#[lith::class]
#[repr(C)]
pub struct Fs {}
use crate::{OwnedBytes, Pinned, Promise, Result, Scope, SysError, View};
use lith_io::fs::stream::{fs_error, FileByteSource, FileWriter};
use lith_io::{
    fs::{blocking as blocking_fs, ops, os, resolve, DirEntry, FileKind, FsError},
    Reader, Writer,
};

#[lith::methods]
impl Fs {
    pub async fn read_bytes(path: String) -> std::result::Result<Vec<u8>, SysError> {
        let full = resolve(&path, "open").map_err(fs_error)?;
        ops::read_file(&full, &path).await.map_err(fs_error)
    }

    pub fn write_bytes(
        scope: &mut Scope<'_>,
        path: String,
        source: View<u8>,
        append: bool,
        atomic: bool,
        exclusive: bool,
        mode: u32,
        completion: crate::__native::StaticCompletion,
    ) -> Result<Promise<()>> {
        let bytes = source.to_vec(scope)?;
        completion.scalar(scope, async move {
            let full = resolve(&path, "open").map_err(fs_error)?;
            if exclusive {
                return blocking(move || blocking_fs::write_file(&path, &bytes, false, true, mode)).await.map_err(Into::into);
            }
            if atomic {
                ops::replace_file(full, path, bytes, mode)
                    .await
            } else {
                ops::write_file(&full, &path, &bytes, append, mode)
                    .await
            }
            .map_err(|e| fs_error(e).into())
        })
    }

    pub async fn unlink(path: String) -> std::result::Result<(), SysError> {
        let full = resolve(&path, "unlink").map_err(fs_error)?;
        ops::remove_file(&full, &path).await.map_err(fs_error)
    }

    pub async fn read_directory(path: String) -> std::result::Result<Vec<String>, SysError> {
        let full = resolve(&path, "scandir").map_err(fs_error)?;
        let entries = ops::read_dir(&full, &path).await.map_err(fs_error)?;
        Ok(entries.into_iter().map(|entry| entry.name).collect())
    }

    /// lith:fs readStream: a byte stream over the file (opened on the first read).
    pub fn read_stream(path: String, chunk: u32) -> Reader {
        Reader::new(FileByteSource::new(path)).chunk_size((chunk as usize).min(ops::STREAM_CHUNK_MAX))
    }

    /// lith:fs writeStream: truncating, or appending (opened on the first write or the close).
    pub fn write_stream(path: String, append: bool) -> Writer {
        Writer::new(FileWriter::new(path, append))
    }
}

// ---- Synchronous operations (`lith:fs` *Sync) and the blocking-pool async ones -------------------------------------
// Leaves: lith_io::fs::blocking (std::fs). Errors are made by fs_error, as above.

/// Milliseconds retain their fractional part. The target class owns the type predicates.
#[lith::record(class = "lith:fs")]
#[allow(non_snake_case)]
pub struct Stats {
    pub dev: f64,
    pub ino: f64,
    pub mode: f64,
    pub nlink: f64,
    pub uid: f64,
    pub gid: f64,
    pub rdev: f64,
    pub size: f64,
    pub blksize: f64,
    pub blocks: f64,
    pub atimeMs: f64,
    pub mtimeMs: f64,
    pub ctimeMs: f64,
    pub birthtimeMs: f64,
}

impl From<blocking_fs::Stat> for Stats {
    fn from(s: blocking_fs::Stat) -> Self {
        Self {
            dev: s.dev,
            ino: s.ino,
            mode: s.mode,
            nlink: s.nlink,
            uid: s.uid,
            gid: s.gid,
            rdev: s.rdev,
            size: s.size,
            blksize: s.blksize,
            blocks: s.blocks,
            atimeMs: s.atime_ms,
            mtimeMs: s.mtime_ms,
            ctimeMs: s.ctime_ms,
            birthtimeMs: s.birthtime_ms,
        }
    }
}

/// The room on the file system of a path, in blocks of `bsize` bytes.
#[lith::record(class = "lith:fs")]
pub struct StatFs {
    pub r#type: f64,
    pub bsize: f64,
    pub blocks: f64,
    pub bfree: f64,
    pub bavail: f64,
    pub files: f64,
    pub ffree: f64,
}

impl From<blocking_fs::StatFs> for StatFs {
    fn from(s: blocking_fs::StatFs) -> Self {
        Self { r#type: s.kind, bsize: s.bsize, blocks: s.blocks, bfree: s.bfree, bavail: s.bavail, files: s.files, ffree: s.ffree }
    }
}

/// One byte per kind and n+1 little-endian UTF-8 byte offsets.
#[lith::record]
pub struct DirentBatch {
    kinds: OwnedBytes,
    name_offsets: OwnedBytes,
    name_bytes: OwnedBytes,
}

fn names(list: Vec<DirEntry>) -> Vec<String> {
    list.into_iter().map(|e| e.name).collect()
}

fn dirents(list: Vec<DirEntry>) -> std::result::Result<DirentBatch, SysError> {
    let mut kinds = Vec::with_capacity(list.len());
    let mut offsets = Vec::with_capacity((list.len() + 1) * 4);
    let mut names = Vec::new();
    offsets.extend_from_slice(&0u32.to_le_bytes());
    for entry in list {
        kinds.push(match entry.kind {
            FileKind::File => 1, FileKind::Dir => 2, FileKind::Symlink => 3, FileKind::Other => 0,
        });
        names.extend_from_slice(entry.name.as_bytes());
        let end = u32::try_from(names.len()).map_err(|_| SysError::new("EOVERFLOW", "scandir", "directory names exceed 4 GiB"))?;
        offsets.extend_from_slice(&end.to_le_bytes());
    }
    Ok(DirentBatch {
        kinds: OwnedBytes::from_vec(kinds),
        name_offsets: OwnedBytes::from_vec(offsets),
        name_bytes: OwnedBytes::from_vec(names),
    })
}

// Expand the impl before #[lith::methods] so both entry points are visible
// to the binding generator. Only scheduling and error conversion differ.
macro_rules! fs_pair {
    ($(#[$attr:meta])* $sync:ident, $name:ident ($($arg:ident: $ty:ident),*) -> [$($out:tt)*], $work:expr) => {
        #[lith::methods]
        impl Fs {
            $(#[$attr])*
            pub fn $sync($($arg: $ty),*) -> std::result::Result<$($out)*, SysError> {
                $work.map_err(fs_error)
            }
            $(#[$attr])*
            pub async fn $name($($arg: $ty),*) -> std::result::Result<$($out)*, SysError> {
                blocking(move || $work).await
            }
        }
    };
}

fs_pair!(#[lith(record)] stat_sync, stat(path: String, follow: bool) -> [Stats],
    blocking_fs::stat(&path, follow, true).map(|s| s.expect("required stat").into()));
fs_pair!(#[lith(record)] statfs_sync, statfs(path: String) -> [StatFs], blocking_fs::statfs(&path).map(Into::into));
fs_pair!(make_directory_sync, make_directory(path: String, recursive: bool, mode: u32) -> [Option<String>], blocking_fs::mkdir(&path, recursive, mode));
fs_pair!(remove_sync, remove(path: String, recursive: bool, force: bool) -> [()], blocking_fs::rm(&path, recursive, force));
fs_pair!(remove_directory_sync, remove_directory(path: String) -> [()], blocking_fs::rmdir(&path));
fs_pair!(link_sync, link(from: String, to: String) -> [()], blocking_fs::link(&from, &to));
fs_pair!(exchange_sync, exchange(a: String, b: String) -> [()], blocking_fs::exchange(&a, &b));
fs_pair!(rename_no_replace_sync, rename_no_replace(from: String, to: String) -> [()], blocking_fs::rename_no_replace(&from, &to));
fs_pair!(rename_sync, rename(from: String, to: String) -> [()], blocking_fs::rename(&from, &to));
fs_pair!(copy_file_sync, copy_file(from: String, to: String, exclusive: bool, reflink: bool) -> [()],
    blocking_fs::copy_file(&from, &to, exclusive, reflink));
fs_pair!(set_times_sync, set_times(path: String, atime: f64, mtime: f64) -> [()], blocking_fs::utimes(&path, atime, mtime));
fs_pair!(symbolic_link_sync, symbolic_link(target: String, path: String) -> [()], symbolic_link(target, path));
fs_pair!(read_link_sync, read_link(path: String) -> [String], read_link(path));
fs_pair!(change_mode_sync, change_mode(path: String, mode: u32) -> [()], change_mode(path, mode));

/// Runs a blocking file operation on the shared runtime's blocking pool (the async `stat`, `mkdir`, `rm` … of lith:fs).
async fn blocking<T: Send + 'static>(work: impl FnOnce() -> std::result::Result<T, FsError> + Send + 'static) -> std::result::Result<T, SysError> {
    lith_core::exec::shared_runtime()
        .spawn_blocking(work)
        .await
        .map_err(|error| SysError::new("E_IO", "fs", error.to_string()))?
        .map_err(fs_error)
}

#[lith::methods]
impl Fs {
    pub fn read_bytes_sync(path: String) -> std::result::Result<Vec<u8>, SysError> {
        blocking_fs::read_file(&path).map_err(fs_error)
    }

    pub fn write_bytes_sync(scope: &mut Scope<'_>, path: String, source: View<u8>, append: bool, exclusive: bool, mode: u32) -> Result<()> {
        source.with_read(scope, |data| blocking_fs::write_file(&path, data, append, exclusive, mode))?
            .map_err(|e| fs_error(e).into())
    }

    pub fn exists_sync(path: String) -> bool {
        blocking_fs::exists(&path)
    }

    /// read_directorySync: the entry names, sorted.
    pub fn read_directory_sync(path: String) -> std::result::Result<Vec<String>, SysError> {
        blocking_fs::read_dir(&path).map(names).map_err(fs_error)
    }

    /// read_directoryEntriesSync: the entries, sorted by name.
    #[lith(record)]
    pub fn read_directory_entries_sync(path: String) -> std::result::Result<DirentBatch, SysError> {
        dirents(blocking_fs::read_dir(&path).map_err(fs_error)?)
    }

    /// read_directoryEntries, without blocking.
    #[lith(record)]
    pub async fn read_directory_entries(path: String) -> std::result::Result<DirentBatch, SysError> {
        dirents(blocking(move || blocking_fs::read_dir(&path)).await?)
    }

    pub fn unlink_sync(path: String) -> std::result::Result<(), SysError> {
        blocking_fs::unlink(&path).map_err(fs_error)
    }

    pub fn real_path_sync(path: String) -> std::result::Result<String, SysError> {
        blocking_fs::realpath(&path, false).map_err(fs_error)
    }

    pub async fn real_path(path: String) -> std::result::Result<String, SysError> {
        blocking(move || blocking_fs::realpath(&path, true)).await
    }
}

// ---- watch ------------------------------------------------------

/// One change under a watched path: lith:fs's `{ eventType, filename }` (Node's fs.watch event).
#[cfg(feature = "vfs")]
#[lith::record]
pub struct DirectoryChange {
    event_type: String,
    filename: String,
}

/// A watch and the Port its changes go to (both None once closed).
#[cfg(feature = "vfs")]
#[lith::class]
#[repr(C)]
pub struct DirectoryWatcher {
    watch: Option<lith_io::fs::watch::FsWatch>,
    port: Option<crate::Port<DirectoryChange>>,
}

fn debounce_duration(debounce_ms: f64) -> std::time::Duration {
    if debounce_ms > 0. && debounce_ms.is_finite() {
        std::time::Duration::try_from_secs_f64(debounce_ms / 1000.).unwrap_or(std::time::Duration::MAX)
    } else {
        std::time::Duration::ZERO
    }
}

#[cfg(feature = "vfs")]
#[lith::methods]
impl Fs {
    /// Watches `path` (lith_io::fs::watch: FSEvents / inotify); changes go to `changes`
    /// until fs_watch_close. `debounce_ms` merges a path's events (negative: none). A path that cannot be watched throws Node's
    /// error (`ENOENT: no such file or directory, watch '…'`) and closes the Port. The Port keeps the program running while the
    /// watch is open, as Node's fs.watch does.
    #[lith(record_port)]
    pub fn watch(
        scope: &mut Scope<'_>,
        path: String,
        recursive: bool,
        debounce_ms: f64,
        changes: crate::Port<DirectoryChange>,
    ) -> Result<Pinned<DirectoryWatcher>> {
        let debounce = debounce_duration(debounce_ms);
        let poster = parking_lot::Mutex::new(changes.clone());
        let watched = lith_io::fs::watch::watch(&path, recursive, debounce, move |kind, name| {
            poster.lock().post(DirectoryChange { event_type: kind.as_str().into(), filename: name.to_string() });
        });
        let watch = match watched {
            Ok(w) => w,
            Err(e) => {
                changes.close(scope)?;
                return Err(fs_error(e).into());
            }
        };
        DirectoryWatcher { watch: Some(watch), port: Some(changes) }.into_managed(scope)?.pin()
    }
}

#[cfg(feature = "vfs")]
#[lith::methods]
impl DirectoryWatcher {
    #[lith(receiver)]
    pub fn close(watch: Pinned<DirectoryWatcher>, scope: &mut Scope<'_>) -> Result<()> {
        let (stopped, port) = watch.get(scope)?.with_mut(scope, |w| (w.watch.take(), w.port.take()))?;
        drop(stopped);
        if let Some(port) = port {
            port.close(scope)?;
        }
        Ok(())
    }
}

/// A file that several operations may use at once, each at its own offset or (`None`) at the file pointer, which only the
/// latter move. On Windows every operation moves the pointer (`fs_win.rs`), so there they take turns.
struct OpenFile {
    file: File,
    #[cfg(windows)]
    pointer: parking_lot::Mutex<()>,
}

impl OpenFile {
    fn new(file: File) -> Self {
        Self { file, #[cfg(windows)] pointer: parking_lot::Mutex::new(()) }
    }

    fn read(&self, buf: &mut [u8], offset: Option<u64>) -> std::io::Result<usize> {
        #[cfg(windows)]
        let _turn = self.pointer.lock();
        match offset {
            Some(at) => self.file.read_at(buf, at),
            None => std::io::Read::read(&mut &self.file, buf),
        }
    }

    fn write(&self, buf: &[u8], offset: Option<u64>) -> std::io::Result<usize> {
        #[cfg(windows)]
        let _turn = self.pointer.lock();
        match offset {
            Some(at) => self.file.write_at(buf, at),
            None => std::io::Write::write(&mut &self.file, buf),
        }
    }
}

#[lith::class]
#[repr(C)]
pub struct FileDescriptor {
    file: Option<std::sync::Arc<OpenFile>>,
    path: String,
}

lith_core::native_by_value!(FileDescriptor);

fn read_region(file: &OpenFile, offset: Option<u64>, length: usize, path: &str) -> std::result::Result<Vec<u8>, FsError> {
    let mut result = Vec::new();
    result.try_reserve_exact(length).map_err(|_| lith_io::fs::err("ENOMEM", 0, "read", path))?;
    result.resize(length, 0);
    let mut total = 0;
    while total < length {
        match file.read(&mut result[total..], offset.map(|start| start + total as u64)) {
            Ok(0) => break,
            Ok(count) => total += count,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(ops::io_error(&e, "read", path)),
        }
        if offset.is_none() { break; }
    }
    result.truncate(total);
    Ok(result)
}

const MAX_SAFE_INT: f64 = 9_007_199_254_740_991.0;

fn check_u64(n: f64, syscall: &'static str, path: &str) -> std::result::Result<u64, FsError> {
    if !n.is_finite() || n < 0.0 || n.fract() != 0.0 || n > MAX_SAFE_INT {
        return Err(lith_io::fs::err("EINVAL", 0, syscall, path));
    }
    Ok(n as u64)
}

fn check_position(position: f64, syscall: &'static str, path: &str) -> std::result::Result<Option<u64>, FsError> {
    if position == -1.0 {
        return Ok(None);
    }
    check_u64(position, syscall, path).map(Some)
}

#[lith::methods]
impl Fs {
    pub async fn read_range(path: String, offset: f64, length: f64) -> std::result::Result<Vec<u8>, SysError> {
        let start = check_u64(offset, "read", &path).map_err(fs_error)?;
        let take = check_u64(length, "read", &path).map_err(fs_error)?;
        blocking(move || {
            let mut file = File::open(resolve(&path, "open")?).map_err(|e| ops::io_error(&e, "open", &path))?;
            if start > 0 {
                file.seek(SeekFrom::Start(start)).map_err(|e| ops::io_error(&e, "read", &path))?;
            }
            // to the end of the file, whatever size it states (procfs states 0)
            let mut out = Vec::new();
            file.take(take).read_to_end(&mut out).map_err(|e| ops::io_error(&e, "read", &path))?;
            Ok(out)
        }).await
    }

    pub async fn open(path: String, read: bool, write: bool, append: bool, truncate: bool, create: bool, exclusive: bool, mode: u32) -> std::result::Result<FileDescriptor, SysError> {
        let mut options = OpenOptions::new();
        options.read(read).write(write).append(append).truncate(truncate).create(create).create_new(exclusive);
        blocking(move || FileDescriptor::open(path, options, mode)).await
    }

    pub fn open_flag(name: String) -> std::result::Result<i32, SysError> {
        os::open_flag(&name).map_err(fs_error)
    }

    pub async fn open_numeric(path: String, flags: f64, mode: u32) -> std::result::Result<FileDescriptor, SysError> {
        let options = os::numeric_open_options(&path, flags).map_err(fs_error)?;
        blocking(move || FileDescriptor::open(path, options, mode)).await
    }

    pub fn replace_sync(scope: &mut Scope<'_>, path: String, source: View<u8>, mode: u32) -> Result<()> {
        let full = resolve(&path, "open").map_err(fs_error)?;
        source.with_read(scope, |data| ops::replace_vectored_file(&full, &path, &[data], mode))?
            .map_err(|e| fs_error(e).into())
    }
}

impl FileDescriptor {
    fn open(path: String, mut options: OpenOptions, mode: u32) -> std::result::Result<Self, FsError> {
        os::file_mode(&mut options, mode);
        let file = options.open(resolve(&path, "open")?).map_err(|e| ops::io_error(&e, "open", &path))?;
        Ok(Self { file: Some(std::sync::Arc::new(OpenFile::new(file))), path })
    }

    fn acquire(this: Pinned<FileDescriptor>, scope: &mut Scope<'_>) -> Result<(std::sync::Arc<OpenFile>, String)> {
        this.get(scope)?.with(scope, |d| d.file.clone().map(|file| (file, d.path.clone())))?
            .ok_or_else(|| SysError::new("EBADF", "file", "file closed").into())
    }
}

#[lith::methods]
impl FileDescriptor {
    pub fn fd(&self) -> i32 {
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            self.file.as_ref().map_or(-1, |file| file.file.as_raw_fd())
        }
        #[cfg(windows)]
        { -1 }
    }

    pub fn close(&mut self) { self.file.take(); }

    #[lith(receiver)]
    pub fn read(this: Pinned<FileDescriptor>, scope: &mut Scope<'_>, length: u32, position: f64, completion: crate::__native::StaticCompletion) -> Result<Promise<Vec<u8>>> {
        let (file, path) = Self::acquire(this, scope)?;
        completion.scalar(scope, async move {
            blocking(move || {
                let pos = check_position(position, "read", &path)?;
                read_region(&file, pos, length as usize, &path)
            })
                .await.map_err(Into::into)
        })
    }

    #[lith(receiver)]
    pub fn write(this: Pinned<FileDescriptor>, scope: &mut Scope<'_>, source: View<u8>, position: f64, completion: crate::__native::StaticCompletion) -> Result<Promise<f64>> {
        let (file, path) = Self::acquire(this, scope)?;
        let bytes = source.to_vec(scope)?;
        completion.scalar(scope, async move {
            blocking(move || {
                let pos = check_position(position, "write", &path)?;
                file.write(&bytes, pos).map(|count| count as f64).map_err(|e| ops::io_error(&e, "write", &path))
            }).await.map_err(Into::into)
        })
    }

    /// What was written is on the disk; `data`: without the times and other facts reading does not need.
    #[lith(receiver)]
    pub fn sync(this: Pinned<FileDescriptor>, scope: &mut Scope<'_>, data: bool, completion: crate::__native::StaticCompletion) -> Result<Promise<()>> {
        let (file, path) = Self::acquire(this, scope)?;
        completion.scalar(scope, async move {
            blocking(move || {
                let done = if data { file.file.sync_data() } else { file.file.sync_all() };
                done.map_err(|e| ops::io_error(&e, if data { "fdatasync" } else { "fsync" }, &path))
            }).await.map_err(Into::into)
        })
    }
}

fn symbolic_link(target: String, path: String) -> std::result::Result<(), FsError> {
    let (target_path, link_path) = (resolve(&target, "symlink")?, resolve(&path, "symlink")?);
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(&target_path, &link_path);
    #[cfg(windows)]
    // a relative target is relative to the directory of the link, not to the working directory
    let made = if std::path::Path::new(&link_path).parent().unwrap_or(std::path::Path::new("")).join(&target_path).is_dir() { std::os::windows::fs::symlink_dir(&target_path, &link_path) } else { std::os::windows::fs::symlink_file(&target_path, &link_path) };
    made.map_err(|e| ops::io_error(&e, "symlink", &target).to(&path))
}

fn read_link(path: String) -> std::result::Result<String, FsError> {
    std::fs::read_link(resolve(&path, "readlink")?).map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| ops::io_error(&e, "readlink", &path))
}

fn change_mode(path: String, mode: u32) -> std::result::Result<(), FsError> {
    let target = resolve(&path, "chmod")?;
    #[cfg(unix)]
    let permissions = Ok::<_, std::io::Error>(std::fs::Permissions::from_mode(mode));
    #[cfg(windows)]
    let permissions = portable::permissions(target.as_ref(), mode);
    permissions.and_then(|p| std::fs::set_permissions(&target, p)).map_err(|e| ops::io_error(&e, "chmod", &path))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    /// procfs states a size of 0: a range read reads what is there.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_range_of_a_file_that_states_no_size() {
        let read = lith_core::exec::shared_runtime().block_on(Fs::read_range("/proc/self/status".into(), 6.0, 1e9)).unwrap();
        assert!(read.len() > 100, "{}", read.len());
    }

    fn containing(bytes: &[u8]) -> OpenFile {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(bytes).unwrap();
        file.rewind().unwrap();
        OpenFile::new(file)
    }

    #[test]
    fn fd_borrows_the_file_shared_with_pending_io() {
        let file = std::sync::Arc::new(containing(b"abc"));
        let weak = std::sync::Arc::downgrade(&file);
        let mut handle = FileDescriptor { file: Some(file.clone()), path: String::new() };
        let fd = handle.fd();
        #[cfg(unix)]
        assert_eq!(fd, std::os::fd::AsRawFd::as_raw_fd(&file.file));
        #[cfg(windows)]
        assert_eq!(fd, -1);
        file.write(b"X", Some(1)).unwrap();
        assert_eq!(handle.fd(), fd);
        #[cfg(target_os = "linux")]
        assert_eq!(std::fs::read(format!("/proc/self/fd/{fd}")).unwrap(), b"aXc");
        drop(file);
        handle.close();
        assert_eq!(handle.fd(), -1);
        assert!(weak.upgrade().is_none());
    }

    #[cfg(unix)]
    #[test]
    fn numeric_open_checks_the_final_component_and_rejects_unknown_bits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("file");
        let link = dir.path().join("link");
        std::fs::write(&path, b"abc").unwrap();
        std::os::unix::fs::symlink(&path, &link).unwrap();
        let open = |path: &std::path::Path, flags| {
            let name = path.to_str().unwrap();
            let options = os::numeric_open_options(name, flags)?;
            FileDescriptor::open(name.into(), options, os::FILE_MODE)
        };
        let nofollow = os::open_flag("O_NOFOLLOW").unwrap();
        let directory = os::open_flag("O_DIRECTORY").unwrap();
        assert_eq!(open(&link, f64::from(nofollow)).err().unwrap().code, "ELOOP");
        assert_eq!(open(&path, f64::from(directory)).err().unwrap().code, "ENOTDIR");
        for flags in [3., 0.5, 0x4000_0000 as f64, 4294967296.] {
            assert_eq!(open(&path, flags).err().unwrap().code, "EINVAL");
        }
        let mut handle = open(dir.path(), f64::from(nofollow | directory)).unwrap();
        assert!(handle.fd() >= 0);
        handle.close();
        assert_eq!(handle.fd(), -1);
    }

    #[test]
    fn positional_reads_stop_at_eof_and_preserve_descriptor_position() {
        let mut file = containing(b"abcdef");
        assert_eq!(read_region(&file, Some(4), 9, "test").unwrap(), b"ef");
        assert_eq!(file.file.stream_position().unwrap(), 0);
        assert_eq!(read_region(&file, None, 2, "test").unwrap(), b"ab");
        assert_eq!(file.file.stream_position().unwrap(), 2);
        assert!(read_region(&file, Some(10), 4, "test").unwrap().is_empty());
    }

    #[test]
    fn operations_at_an_offset_do_not_move_the_sequential_ones() {
        let mut file = containing(b"abcdef");
        assert_eq!(file.write(b"X", Some(2)).unwrap(), 1);
        assert_eq!(file.write(b"Y", None).unwrap(), 1);
        assert_eq!(read_region(&file, Some(0), 9, "test").unwrap(), b"YbXdef");
        assert_eq!(read_region(&file, None, 2, "test").unwrap(), b"bX");
        assert_eq!(file.write(b"Z", Some(9)).unwrap(), 1);
        assert_eq!(file.write(b"W", None).unwrap(), 1);
        assert_eq!(read_region(&file, Some(0), 20, "test").unwrap(), b"YbXWef\0\0\0Z");
        assert_eq!(file.file.stream_position().unwrap(), 4);
    }

    #[test]
    fn sequential_writes_stay_in_sequence_beside_concurrent_reads_at_an_offset() {
        let file = containing(b"");
        std::thread::scope(|threads| {
            let reads = threads.spawn(|| for at in 0..2000 { file.read(&mut [0; 7], Some(at % 90)).unwrap(); });
            for i in 0..2000u32 { assert_eq!(file.write(&i.to_le_bytes(), None).unwrap(), 4); }
            reads.join().unwrap();
        });
        let expected: Vec<u8> = (0..2000u32).flat_map(u32::to_le_bytes).collect();
        assert_eq!(read_region(&file, Some(0), 9000, "test").unwrap(), expected);
    }

    #[test]
    fn entries_preserve_order_and_type() {
        let e = |name: &str, kind| DirEntry { name: name.into(), kind };
        let list = vec![e("\u{1F600}", FileKind::File), e("b", FileKind::Dir), e("\u{FF61}", FileKind::Symlink), e("a", FileKind::Other)];
        assert_eq!(names(list.clone()), vec!["\u{1F600}", "b", "\u{FF61}", "a"]);
        let d = dirents(list).unwrap();
        assert_eq!(d.kinds.as_slice(), &[1, 2, 3, 0]);
        let offsets: Vec<_> = d.name_offsets.as_slice().as_chunks::<4>().0.iter()
            .map(|b| u32::from_le_bytes(*b)).collect();
        assert_eq!(offsets, [0, 4, 5, 8, 9]);
        assert_eq!(d.name_bytes.as_slice(), "😀b｡a".as_bytes());
        let empty = dirents(vec![]).unwrap();
        assert_eq!(empty.name_offsets.as_slice(), &[0; 4]);
        assert!(empty.kinds.is_empty() && empty.name_bytes.is_empty());
    }

    #[test]
    fn offset_length_and_position_reject_non_finite_negative_fractional_and_unsafe_floats() {
        assert_eq!(check_position(-1.0, "read", "f").unwrap(), None);
        assert_eq!(check_position(0.0, "read", "f").unwrap(), Some(0));
        assert_eq!(check_position(MAX_SAFE_INT, "read", "f").unwrap(), Some(MAX_SAFE_INT as u64));
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -2.0, -0.5, 1.5, 1e30] {
            assert_eq!(check_u64(bad, "read", "f").unwrap_err().code, "EINVAL", "{bad}");
            assert_eq!(check_position(bad, "write", "f").unwrap_err().code, "EINVAL", "{bad}");
        }
        let rt = lith_core::exec::shared_runtime();
        let err = rt.block_on(Fs::read_range("f".into(), -2.0, 4.0)).unwrap_err();
        assert!(err.message.contains("EINVAL"), "{}", err.message);
        let err = rt.block_on(Fs::read_range("f".into(), 0.0, f64::INFINITY)).unwrap_err();
        assert!(err.message.contains("EINVAL"), "{}", err.message);
        assert_eq!(debounce_duration(1e300), std::time::Duration::MAX);
        assert_eq!(debounce_duration(-10.0), std::time::Duration::ZERO);
    }
}
