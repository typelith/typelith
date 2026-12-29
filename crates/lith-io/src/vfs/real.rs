//! Real directory source (Node's `RealFSProvider`): writable. Every operation first resolves with `canonicalize` (`realpath`); what resolves outside the root (symlinks) and
//! links that do not resolve are treated as not existing (ENOENT). The docs of Node 26.12.1 say the same, but its implementation swallows that error and follows the link out of the root; this does not.
//!
//! Only regular files and directories are handled (reading or writing other kinds reports EIO).
use super::{path, Bytes, DirEntry, FSWatcher, Result, Stat, VfsError, WatchKind};
use crate::errno::posix;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

/// A host directory.
#[derive(Debug, Clone)]
pub struct RealFSProvider {
    /// Normalized root
    root: PathBuf,
}

fn not_regular() -> VfsError {
    VfsError::new("EIO", posix::EIO)
}

impl RealFSProvider {
    /// `root` (relative to the current directory) must be an existing directory (Node reports it only at the first operation).
    pub fn new(root: impl AsRef<Path>) -> Result<RealFSProvider> {
        let shown = root.as_ref().to_string_lossy();
        let failed = |e: std::io::Error| VfsError::io(&e).at("stat", &shown);
        let root = fs::canonicalize(root.as_ref()).map_err(failed)?;
        if !fs::metadata(&root).map_err(failed)?.is_dir() {
            return Err(VfsError::not_dir().at("stat", &shown));
        }
        Ok(RealFSProvider { root })
    }
    /// The normalized root.
    pub fn root_path(&self) -> &Path {
        &self.root
    }

    /// Root + `rel` (links not resolved). Every component must be an ordinary host name (on Windows `a\..` and `C:x` would leave the root).
    fn host(&self, rel: &str) -> Result<PathBuf> {
        let mut p = self.root.clone();
        for c in rel.split('/').filter(|c| !c.is_empty()) {
            let mut parts = Path::new(c).components();
            if !matches!((parts.next(), parts.next()), (Some(Component::Normal(n)), None) if n == c) {
                return Err(VfsError::not_found());
            }
            p.push(c);
        }
        Ok(p)
    }

    /// Resolves an existing `rel` to a normalized host path inside the root.
    fn resolve(&self, rel: &str) -> Result<PathBuf> {
        let expected = self.host(rel)?;
        match fs::canonicalize(&expected) {
            Ok(real) if real.starts_with(&self.root) => Ok(real),
            Ok(_) => Err(VfsError::not_found()),
            Err(e) if e.kind() == ErrorKind::NotFound => {
                // Windows reports NotFound also for "a path under a file"
                let under_file = expected
                    .ancestors()
                    .skip(1)
                    .take_while(|a| *a != self.root)
                    .any(|a| fs::metadata(a).is_ok_and(|m| !m.is_dir()));
                Err(if under_file { VfsError::not_dir() } else { VfsError::not_found() })
            }
            Err(e) => Err(VfsError::io(&e)),
        }
    }

    /// A place to write or create: the parent is inside the root; an existing link must resolve inside the root (a dangling link is not followed: it would create something outside the root).
    fn target(&self, rel: &str) -> Result<PathBuf> {
        self.host(rel)?;
        let (parent, name) = path::split_last(rel);
        let dir = self.resolve(parent)?;
        if !fs::metadata(&dir).map_err(|e| VfsError::io(&e))?.is_dir() {
            return Err(VfsError::not_dir());
        }
        let at = dir.join(name);
        match fs::symlink_metadata(&at) {
            Ok(m) if m.file_type().is_symlink() => self.resolve(rel),
            Ok(_) => Ok(at),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(at),
            Err(e) => Err(VfsError::io(&e)),
        }
    }

    pub(super) fn stat(&self, rel: &str) -> Result<Stat> {
        let md = fs::metadata(self.resolve(rel)?).map_err(|e| VfsError::io(&e))?;
        Ok(crate::fs::os::stat_of(&md))
    }
    pub(super) fn read(&self, rel: &str) -> Result<Bytes> {
        let p = self.resolve(rel)?;
        let md = fs::metadata(&p).map_err(|e| VfsError::io(&e))?;
        if md.is_dir() {
            // Node: `EISDIR: illegal operation on a directory, read`, without a path
            return Err(VfsError::is_dir().at("read", ""));
        }
        if !md.is_file() {
            return Err(not_regular());
        }
        fs::read(&p).map(Bytes::from).map_err(|e| VfsError::io(&e))
    }
    pub(super) fn readdir(&self, rel: &str) -> Result<Vec<DirEntry>> {
        let p = self.resolve(rel)?;
        if !fs::metadata(&p).map_err(|e| VfsError::io(&e))?.is_dir() {
            return Err(VfsError::not_dir());
        }
        let host = p.to_str().ok_or_else(|| VfsError::new("EINVAL", posix::EINVAL))?;
        let mut out = crate::fs::blocking::read_dir(host).map_err(|e| VfsError::new(e.code, e.errno))?;
        out.sort();
        Ok(out)
    }
    pub(super) fn write(&self, rel: &str, data: &[u8]) -> Result<()> {
        if rel.is_empty() {
            return Err(VfsError::is_dir());
        }
        let at = self.target(rel)?;
        match fs::metadata(&at) {
            Ok(m) if m.is_dir() => return Err(VfsError::is_dir()),
            Ok(m) if !m.is_file() => return Err(not_regular()),
            _ => {}
        }
        fs::write(&at, data).map_err(|e| VfsError::io(&e))
    }
    pub(super) fn mkdir(&self, rel: &str, recursive: bool) -> Result<Option<String>> {
        if rel.is_empty() {
            return if recursive { Ok(None) } else { Err(VfsError::exists()) };
        }
        if !recursive {
            fs::create_dir(self.target(rel)?).map_err(|e| VfsError::io(&e))?;
            return Ok(None);
        }
        let mut first = None;
        let ends = rel.match_indices('/').map(|(i, _)| i).chain([rel.len()]);
        for end in ends {
            let prefix = &rel[..end];
            let at = self.target(prefix)?;
            match fs::metadata(&at) {
                Ok(m) if m.is_dir() => {}
                Ok(_) => return Err(if end == rel.len() { VfsError::exists() } else { VfsError::not_dir() }),
                Err(_) => {
                    fs::create_dir(&at).map_err(|e| VfsError::io(&e))?;
                    first.get_or_insert_with(|| format!("/{prefix}"));
                }
            }
        }
        Ok(first)
    }
    pub(super) fn watch(
        &self,
        rel: &str,
        recursive: bool,
        listener: impl Fn(WatchKind, &str) + Send + Sync + 'static,
    ) -> Result<FSWatcher> {
        let p = self.resolve(rel)?;
        let host = p.to_str().ok_or_else(|| VfsError::new("EINVAL", posix::EINVAL))?;
        let watch = crate::fs::watch::watch(host, recursive, Duration::ZERO, listener)
            .map_err(|e| VfsError::new(e.code, e.errno))?;
        Ok(FSWatcher(Box::new(watch)))
    }
}
