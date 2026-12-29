//! Virtual file system (feature `vfs`): a subset of Node `node:vfs` (26.12.1, an experimental interface that may change). A [`VirtualFileSystem`] wraps one source
//! ([`Provider`]): memory ([`MemoryProvider`]), real directory ([`RealFSProvider`]) or zip ([`ZipProvider`]). Synchronous and thread safe
//! (`Clone + Send + Sync`, clones share content); callers put blocking reads and writes on a background thread.
//!
//! Names are Node's in snake_case. Paths are rooted at `/`, case sensitive, relative paths start at the root, `..` is folded literally and cannot leave the root. Failure is
//! [`VfsError`]: the error shape of `lith:fs`, with `path` the normalized path in the virtual file system (Node's `RealFSProvider` reports the host path).
//!
//! As in Node: this is neither a sandbox nor a permission mechanism. `RealFSProvider` rejects paths resolving outside the root (`..` and symlinks; Node 26.12.1 actually lets
//! links through, this does not), but changes to the tree between check and open are outside the protection.
//!
//! Other differences from Node: no `mount()`, `ComposableProvider`, `registerProvider`, callbacks and `promises`, fds or streams; only the methods below exist;
//! only the memory source has a read-only switch (as in Node); zip is always read-only and entry times are 0; `readdir` always sorts by name (Node's memory source keeps insertion order).
//!
//! ```
//! # use {lith_core_test_program as _, lith_runtime as _};
//! use lith_io::vfs::{self, MemoryProvider};
//! let files = vfs::create(MemoryProvider::new());
//! files.mkdir_sync("/dir", true).unwrap();
//! files.write_file_sync("/dir/a.txt", b"hello").unwrap();
//! assert_eq!(&*files.read_file_sync("/dir/a.txt").unwrap(), b"hello");
//! ```
#![forbid(unsafe_code)]

mod bytes;
mod error;
mod memory;
pub(crate) mod path;
mod real;
mod zip;

#[cfg(test)]
mod tests;

pub use bytes::Bytes;
pub use error::VfsError;
pub use memory::MemoryProvider;
pub use real::RealFSProvider;
pub use zip::ZipProvider;
pub use crate::fs::blocking::Stat;
pub use crate::fs::watch::WatchKind;
pub use crate::fs::{DirEntry, FileKind, FsError};

pub type Result<T> = std::result::Result<T, VfsError>;

/// A source.
#[derive(Clone, Debug)]
#[non_exhaustive]
pub enum Provider {
    Memory(MemoryProvider),
    RealFS(RealFSProvider),
    Zip(ZipProvider),
}

impl From<MemoryProvider> for Provider {
    fn from(p: MemoryProvider) -> Provider {
        Provider::Memory(p)
    }
}
impl From<RealFSProvider> for Provider {
    fn from(p: RealFSProvider) -> Provider {
        Provider::RealFS(p)
    }
}
impl From<ZipProvider> for Provider {
    fn from(p: ZipProvider) -> Provider {
        Provider::Zip(p)
    }
}

/// Node's `vfs.create(provider)`.
pub fn create(provider: impl Into<Provider>) -> VirtualFileSystem {
    VirtualFileSystem::new(provider)
}

/// Handle of [`VirtualFileSystem::watch`] (Node's `FSWatcher`): dropping it or [`FSWatcher::close`] stops it.
pub struct FSWatcher(#[allow(dead_code)] Box<dyn Send>);

impl FSWatcher {
    pub fn close(self) {}
}

impl std::fmt::Debug for FSWatcher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("FSWatcher")
    }
}

/// Synthetic `Stats` (memory and zip), field values as in Node.
fn synthetic_stat(dir: bool, size: u64, time_ms: f64) -> Stat {
    let size = if dir { 4096 } else { size };
    Stat {
        dev: 4085.0,
        ino: 0.0,
        mode: f64::from(if dir { 0o040_755u32 } else { 0o100_644 }),
        nlink: 1.0,
        uid: 0.0,
        gid: 0.0,
        rdev: 0.0,
        size: size as f64,
        blksize: 4096.0,
        blocks: size.div_ceil(512) as f64,
        atime_ms: time_ms,
        mtime_ms: time_ms,
        ctime_ms: time_ms,
        birthtime_ms: time_ms,
    }
}

/// A file system over one source.
#[derive(Clone, Debug)]
pub struct VirtualFileSystem(Provider);

impl VirtualFileSystem {
    pub fn new(provider: impl Into<Provider>) -> VirtualFileSystem {
        VirtualFileSystem(provider.into())
    }
    pub fn provider(&self) -> &Provider {
        &self.0
    }
    pub fn readonly(&self) -> bool {
        match &self.0 {
            Provider::Memory(p) => p.readonly(),
            Provider::RealFS(_) => false,
            Provider::Zip(_) => true,
        }
    }

    /// Normalizes `path` and fills the source's error with `syscall` and the normalized full path.
    fn at<T>(syscall: &'static str, path: &str, f: impl FnOnce(&str) -> Result<T>) -> Result<T> {
        let rel = path::normalize(path).map_err(|e| e.at(syscall, path))?;
        f(&rel).map_err(|e| e.at(syscall, &format!("/{rel}")))
    }

    pub fn read_file_sync(&self, path: &str) -> Result<Bytes> {
        Self::at("open", path, |rel| match &self.0 {
            Provider::Memory(p) => p.read(rel),
            Provider::RealFS(p) => p.read(rel),
            Provider::Zip(p) => p.read(rel),
        })
    }
    /// Creates or replaces wholly; the parent directory must exist.
    pub fn write_file_sync(&self, path: &str, data: impl AsRef<[u8]>) -> Result<()> {
        Self::at("open", path, |rel| match &self.0 {
            Provider::Memory(p) => p.write(rel, data.as_ref()),
            Provider::RealFS(p) => p.write(rel, data.as_ref()),
            Provider::Zip(_) => Err(VfsError::read_only()),
        })
    }
    pub fn stat_sync(&self, path: &str) -> Result<Stat> {
        Self::at("stat", path, |rel| match &self.0 {
            Provider::Memory(p) => p.stat(rel),
            Provider::RealFS(p) => p.stat(rel),
            Provider::Zip(p) => p.stat(rel),
        })
    }
    /// Directory entries, sorted by name.
    pub fn readdir_sync(&self, path: &str) -> Result<Vec<DirEntry>> {
        Self::at("scandir", path, |rel| match &self.0 {
            Provider::Memory(p) => p.readdir(rel),
            Provider::RealFS(p) => p.readdir(rel),
            Provider::Zip(p) => p.readdir(rel),
        })
    }
    pub fn exists_sync(&self, path: &str) -> bool {
        self.stat_sync(path).is_ok()
    }
    /// `recursive`: creates all missing parents, an existing directory is not an error, returns the first directory created; otherwise returns `None`.
    pub fn mkdir_sync(&self, path: &str, recursive: bool) -> Result<Option<String>> {
        Self::at("mkdir", path, |rel| match &self.0 {
            Provider::Memory(p) => p.mkdir(rel, recursive),
            Provider::RealFS(p) => p.mkdir(rel, recursive),
            Provider::Zip(_) => Err(VfsError::read_only()),
        })
    }
    /// Node's `watch(filename, {recursive}, listener)`: `listener` receives the event kind and the name relative to the watched directory (the file name when watching a file)
    /// and is called on the notification thread. A real directory goes through the watcher of `lith:fs` (the path must exist); the memory source notifies synchronously on the writing thread (the path may not exist yet);
    /// zip does not support it (`ERR_METHOD_NOT_IMPLEMENTED`).
    pub fn watch(
        &self,
        path: &str,
        recursive: bool,
        listener: impl Fn(WatchKind, &str) + Send + Sync + 'static,
    ) -> Result<FSWatcher> {
        Self::at("watch", path, |rel| match &self.0 {
            Provider::Memory(p) => Ok(p.watch(rel, recursive, listener)),
            Provider::RealFS(p) => p.watch(rel, recursive, listener),
            Provider::Zip(_) => Err(VfsError::new("ERR_METHOD_NOT_IMPLEMENTED", 0)),
        })
    }
}
