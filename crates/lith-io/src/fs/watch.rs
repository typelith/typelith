//! Change notification of the host file system (`watch` of `lith:fs`; feature `vfs`): the native counterpart of Node's `fs.watch`.
//! The watcher is in [`super::watcher`] (notify plus per-path debouncing); `RealFSProvider` of `vfs` also watches through here.
//!
//! Events as in Node: kind `"rename"` (an entry appeared or disappeared) / `"change"` (content or metadata changed); the name is the path relative to the watched directory (the file name when watching a file;
//! "" for the directory itself). For classification see `classify` in `watcher.rs`: compared with Node, creating a file may yield one `change` more or fewer; the exact number of events
//! is not a promise across the two, "what changed" is.
#![forbid(unsafe_code)]

use super::watcher::DirWatcher;
use super::{err, ops::io_error, FsError};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// Kind of an event (like `eventType` of Node's `fs.watch`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WatchKind {
    /// Content (or metadata) of an existing file changed
    Change,
    /// An entry appeared or disappeared: create, delete, rename (one each for the old and new name)
    Rename,
}

impl WatchKind {
    /// `"change"` / `"rename"` (Node's `eventType`)
    pub fn as_str(self) -> &'static str {
        match self {
            WatchKind::Change => "change",
            WatchKind::Rename => "rename",
        }
    }
}

/// A watch: dropping it (or [`FsWatch::close`]) stops it; the callback is not called afterwards.
pub struct FsWatch {
    closed: Arc<AtomicBool>,
    _watcher: DirWatcher,
}

impl FsWatch {
    /// Stop (same as dropping).
    pub fn close(self) {}
}

impl Drop for FsWatch {
    fn drop(&mut self) {
        self.closed.store(true, Ordering::Release);
    }
}

/// Watches host path `path` (directory: the whole subtree with `recursive`, else itself and direct children; file: only it). `debounce` is the window for merging events of one path
/// (0: every raw batch is emitted immediately). Events `(kind, relative name)` are passed to `f` on the notification thread. A missing `path` and the like report a Node-shaped
/// [`FsError`] (syscall `watch`).
pub fn watch(
    path: &str,
    recursive: bool,
    debounce: Duration,
    f: impl Fn(WatchKind, &str) + Send + Sync + 'static,
) -> Result<FsWatch, FsError> {
    let host = super::resolve(path, "watch")?;
    let failed = |e| io_error(&e, "watch", path);
    let (root, only) = if std::fs::metadata(&host).map_err(failed)?.is_dir() {
        (std::fs::canonicalize(&host).map_err(failed)?, None)
    } else {
        // A file: watch its parent directory (an editor's atomic save replaces the file itself) and report only it. A link is followed to its target; the name stays the given one (as in Node).
        let invalid = || err("EINVAL", crate::errno::posix::EINVAL, "watch", path);
        let target = std::fs::canonicalize(&host).map_err(failed)?;
        let name = |p: &Path| p.file_name().and_then(|n| n.to_str()).map(str::to_string).ok_or_else(invalid);
        (target.parent().ok_or_else(invalid)?.to_path_buf(), Some((name(&target)?, name(&host)?)))
    };
    let closed = Arc::new(AtomicBool::new(false));
    let stop = closed.clone();
    let recursive = recursive && only.is_none();
    let target = root.clone();
    let sink = Arc::new(move |kind: WatchKind, rel: &str| {
        let name = match &only {
            Some((target, given)) => (rel == target).then_some(given.as_str()),
            None => (recursive || !rel.contains('/')).then_some(rel),
        };
        if let Some(name) = name.filter(|_| !stop.load(Ordering::Acquire)) {
            f(kind, name);
        }
    });
    let watcher = DirWatcher::start(root, &target, recursive, debounce, sink, path)?;
    Ok(FsWatch { closed, _watcher: watcher })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use parking_lot::Mutex;

    fn start(path: &Path, recursive: bool) -> (FsWatch, mpsc::Receiver<(WatchKind, String)>) {
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        let w = watch(path.to_str().unwrap(), recursive, Duration::from_millis(20), move |k, n| {
            let _ = tx.lock().send((k, n.to_string()));
        })
        .unwrap();
        // Changes made before the FSEvents stream starts may go unreported
        std::thread::sleep(Duration::from_millis(300));
        (w, rx)
    }

    fn until(rx: &mpsc::Receiver<(WatchKind, String)>, name: &str) -> WatchKind {
        loop {
            let (k, n) = rx.recv_timeout(Duration::from_secs(10)).unwrap_or_else(|_| panic!("no event for {name}"));
            if n == name {
                return k;
            }
        }
    }

    #[test]
    fn names_are_relative_to_the_watched_directory() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().canonicalize().unwrap();
        let (w, rx) = start(&d, false);
        std::fs::write(d.join("a.txt"), b"1").unwrap();
        assert_eq!(until(&rx, "a.txt"), WatchKind::Rename);
        std::fs::remove_file(d.join("a.txt")).unwrap();
        assert_eq!(until(&rx, "a.txt"), WatchKind::Rename);
        w.close();
    }

    /// As `lith watch` does it: new directories, a watch for each, one after the other, and no pause before the first change in each.
    #[test]
    fn the_first_change_is_reported_and_nothing_from_before() {
        for round in 0..50 {
            let temp = tempfile::tempdir().unwrap();
            let base = temp.path().canonicalize().unwrap();
            let dirs: Vec<_> = (0..9).map(|i| base.join(format!("d{i}"))).collect();
            for d in &dirs {
                std::fs::create_dir(d).unwrap();
            }
            let watches: Vec<_> = dirs
                .iter()
                .map(|d| {
                    let (tx, rx) = mpsc::channel();
                    let tx = Mutex::new(tx);
                    let w = watch(d.to_str().unwrap(), false, Duration::from_millis(5), move |k, n| {
                        let _ = tx.lock().send((k, n.to_string()));
                    });
                    (w.unwrap(), rx)
                })
                .collect();
            for d in &dirs {
                std::fs::write(d.join("a.txt"), b"1").unwrap();
            }
            for (i, (_w, rx)) in watches.iter().enumerate() {
                let first = rx.recv_timeout(Duration::from_secs(10));
                assert_eq!(first, Ok((WatchKind::Rename, "a.txt".to_string())), "round {round}, watch {i} of 9");
            }
        }
    }

    #[test]
    fn recursive_names_have_the_subdirectory() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().canonicalize().unwrap();
        std::fs::create_dir_all(d.join("sub")).unwrap();
        let (_w, rx) = start(&d, true);
        std::fs::write(d.join("sub/b.txt"), b"1").unwrap();
        until(&rx, "sub/b.txt");
    }


    #[test]
    #[cfg(unix)]
    fn a_linked_file_reports_the_name_it_was_watched_by() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().canonicalize().unwrap();
        std::fs::create_dir_all(d.join("real")).unwrap();
        std::fs::write(d.join("real/target.txt"), b"1").unwrap();
        std::os::unix::fs::symlink(d.join("real/target.txt"), d.join("link.txt")).unwrap();
        let (_w, rx) = start(&d.join("link.txt"), false);
        std::fs::write(d.join("real/target.txt"), b"22").unwrap();
        // FSEvents keeps the "created" flag of a file made just before the watch, and then this is a "rename" (as in Node).
        let kind = until(&rx, "link.txt");
        if !cfg!(target_os = "macos") {
            assert_eq!(kind, WatchKind::Change);
        }
    }
    #[test]
    fn a_file_reports_its_name_and_missing_paths_fail_like_node() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().canonicalize().unwrap();
        std::fs::write(d.join("f.txt"), b"1").unwrap();
        let (_w, rx) = start(&d.join("f.txt"), false);
        std::fs::write(d.join("f.txt"), b"22").unwrap();
        until(&rx, "f.txt");
        let missing = d.join("missing");
        let e = watch(missing.to_str().unwrap(), false, Duration::ZERO, |_, _| {}).err().unwrap();
        assert_eq!(e.message(), format!("ENOENT: no such file or directory, watch '{}'", missing.display()));
    }
}
