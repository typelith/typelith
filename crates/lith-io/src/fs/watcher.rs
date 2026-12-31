//! Directory watcher (used by `watch` of `lith:fs`, and by [`crate::vfs::RealFSProvider`] of `vfs` through [`super::watch`]): raw events of notify
//! (FSEvents on macOS, inotify on Linux) are merged by a debounce thread. Events of one path within a window become one, emitted after `debounce` of silence following the last
//! event (waiting at most [`MAX_WAIT_FACTOR`] windows, so continuous writing does not stall it forever); the kind is decided from the merged flags and the state on disk at emission
//! (see [`classify`]).
#![forbid(unsafe_code)]

use super::{err, ops::io_error, watch::WatchKind, FsError};
use crate::errno::posix;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use parking_lot::Mutex;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

/// With continuous events a batch waits at most this many windows before emission.
const MAX_WAIT_FACTOR: u32 = 10;

/// Event output: (kind, path relative to the root ("" is the root)).
pub(crate) type Sink = Arc<dyn Fn(WatchKind, &str) + Send + Sync>;

// ---- Real directories: notify and debounce ------------------------------------------------------------------------

/// Slack for file system timestamp granularity. A file's creation time comes from the kernel's coarse clock (on Linux it lags by a tick, a few ms; other file systems may be in seconds), while the
/// subscription start `started` is taken from a precise clock: a file created right after subscribing may have a creation time "before" the start. This slack is allowed in the comparison, else a creation is taken for pre-existing
/// and reported as `change` instead of `rename`.
const FS_TIME_SLACK: Duration = Duration::from_millis(20);

/// Flags of a raw event (flags of one path within a batch are OR-ed).
pub(crate) const CREATE: u8 = 1;
pub(crate) const REMOVE: u8 = 2;
pub(crate) const RENAME: u8 = 4;
pub(crate) const MODIFY: u8 = 8;

/// A raw event: path relative to the source and flags.
pub(crate) type Raw = (String, u8);

/// How a merged path is reported at emission:
/// - with a rename flag → `rename`;
/// - with a delete flag → `rename` (absent now: deleted; present: deleted and recreated, e.g. an editor's atomic save);
/// - create (and modify) flags only: absent now → not reported (the notification lags behind the disk; the following delete event reports it); present but already existing before the subscription (created before the start), or its creation already
///   reported in this subscription → `change` (FSEvents carries an earlier "created" flag into later events); else → `rename`, and record it;
/// - modify flag only: absent now → `rename` (deleted within the window and the delete event not yet here); else `change`.
pub(crate) fn classify(flags: u8, exists: bool, born_before_start: bool, seen_created: bool) -> Option<WatchKind> {
    if flags & RENAME != 0 {
        return Some(WatchKind::Rename);
    }
    if flags & REMOVE != 0 {
        return Some(WatchKind::Rename);
    }
    if flags & CREATE != 0 {
        if !exists {
            return None;
        }
        if born_before_start || seen_created {
            return Some(WatchKind::Change);
        }
        return Some(WatchKind::Rename);
    }
    Some(if exists { WatchKind::Change } else { WatchKind::Rename })
}

/// Debounce: receives raw events from `rx`, merges those of one path in a batch, and after `debounce` of silence (or once a batch has been open for `debounce × MAX_WAIT_FACTOR`) passes them to `flush`
/// in order of first appearance. When `rx` disconnects (subscription stopped) unsent events are dropped and it ends.
pub(crate) fn debounce_loop(rx: Receiver<Raw>, debounce: Duration, flush: impl FnMut(Vec<Raw>)) {
    debounce_loop_with(rx, debounce, Instant::now, flush)
}

/// [`debounce_loop`] with an injectable clock (for tests).
///
/// Each step first checks the hard limit: a batch open for `debounce × MAX_WAIT_FACTOR` is emitted however full the queue is (continuous writing must not starve a batch). Below the limit it first
/// drains the events already queued and looks at the silence only when the queue is empty: under load the debounce thread may be suspended for more than a window, waking with the wall clock expired while
/// the events that arrived meanwhile are still queued; emitting on expiry would split one burst of writes into several events.
pub(crate) fn debounce_loop_with(
    rx: Receiver<Raw>,
    debounce: Duration,
    mut clock: impl FnMut() -> Instant,
    mut flush: impl FnMut(Vec<Raw>),
) {
    let max_wait = debounce.saturating_mul(MAX_WAIT_FACTOR);
    let mut pending: Vec<Raw> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut first = clock();
    let mut last = first;
    loop {
        let got = if pending.is_empty() {
            rx.recv().map_err(|_| RecvTimeoutError::Disconnected)
        } else {
            let now = clock();
            let cap = first.checked_add(max_wait);
            if cap.is_some_and(|c| c <= now) {
                Err(RecvTimeoutError::Timeout)
            } else {
                match rx.try_recv() {
                    Ok(raw) => Ok(raw),
                    Err(mpsc::TryRecvError::Disconnected) => Err(RecvTimeoutError::Disconnected),
                    Err(mpsc::TryRecvError::Empty) => {
                        let deadline = match (last.checked_add(debounce), cap) {
                            (Some(d), Some(c)) => Some(d.min(c)),
                            (d, c) => d.or(c),
                        };
                        match deadline {
                            Some(d) if d <= now => Err(RecvTimeoutError::Timeout),
                            Some(d) => rx.recv_timeout(d - now),
                            None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
                        }
                    }
                }
            }
        };
        match got {
            Ok((rel, flags)) => {
                let now = clock();
                if pending.is_empty() {
                    first = now;
                }
                last = now;
                // one entry a path, in the order they first changed; the index keeps a burst linear
                let slot = *index.entry(rel.clone()).or_insert(pending.len());
                match pending.get_mut(slot) {
                    Some(entry) => entry.1 |= flags,
                    None => pending.push((rel, flags)),
                }
                if debounce.is_zero() {
                    index.clear();
                    flush(std::mem::take(&mut pending));
                }
            }
            Err(RecvTimeoutError::Timeout) => {
                index.clear();
                flush(std::mem::take(&mut pending))
            }
            Err(RecvTimeoutError::Disconnected) => return,
        }
    }
}

/// notify event → raw flags (0 for kinds of no interest).
fn flags_of(kind: &notify::EventKind) -> u8 {
    use notify::event::{EventKind as K, ModifyKind};
    match kind {
        K::Create(_) => CREATE,
        K::Remove(_) => REMOVE,
        K::Modify(ModifyKind::Name(_)) => RENAME,
        K::Modify(_) | K::Any | K::Other => MODIFY,
        K::Access(_) => 0,
    }
}

/// Host path → path relative to the source (None outside the root or not UTF-8).
fn relative_to(root: &Path, p: &Path) -> Option<String> {
    let rest = p.strip_prefix(root).ok()?;
    let mut out = String::new();
    for c in rest.components() {
        let std::path::Component::Normal(c) = c else { return None };
        if !out.is_empty() {
            out.push('/');
        }
        out.push_str(c.to_str()?);
    }
    Some(out)
}

/// One subscription to a real directory: the notify watcher (stops when dropped; its callback holds the sender of the debounce thread, so that thread ends too).
pub(crate) struct DirWatcher {
    _watcher: notify::RecommendedWatcher,
}

impl DirWatcher {
    /// Watches host path `target` (inside root `root`, existing) and passes events to `sink` (paths relative to `root`).
    pub(crate) fn start(
        root: PathBuf,
        target: &Path,
        recursive: bool,
        debounce: Duration,
        sink: Sink,
        guest: &str,
    ) -> Result<DirWatcher, FsError> {
        use notify::Watcher;
        let started = SystemTime::now();
        let (tx, rx): (Sender<Raw>, Receiver<Raw>) = mpsc::channel();
        let flush_root = root.clone();
        let mut seen: HashSet<String> = HashSet::new();
        let root_made = std::fs::symlink_metadata(&root).and_then(|m| m.created()).ok();
        let flush = move |batch: Vec<Raw>| {
            for (rel, flags) in batch {
                let host = if rel.is_empty() { flush_root.clone() } else { flush_root.join(&rel) };
                let md = std::fs::symlink_metadata(&host).ok();
                // FSEvents reports the creation of the watched directory itself when that was just before the watch
                if rel.is_empty() && flags & CREATE != 0 && flags & (REMOVE | RENAME) == 0 && root_made.is_some() && md.as_ref().and_then(|m| m.created().ok()) == root_made {
                    continue;
                }
                let born_before = md.as_ref().and_then(|m| m.created().ok()).is_some_and(|t| t.checked_add(FS_TIME_SLACK).is_some_and(|ts| ts < started));
                let kind = classify(flags, md.is_some(), born_before, seen.contains(&rel));
                if md.is_none() || flags & (REMOVE | RENAME) != 0 {
                    seen.remove(&rel);
                }
                if flags & CREATE != 0 && kind == Some(WatchKind::Rename) && md.is_some() {
                    seen.insert(rel.clone());
                }
                if let Some(kind) = kind {
                    sink(kind, &rel);
                }
            }
        };
        std::thread::Builder::new()
            .name("lith-fs-watch".into())
            .spawn(move || debounce_loop(rx, debounce, flush))
            .map_err(|e| io_error(&e, "watch", guest))?;
        let event_root = root.clone();
        let watched = target.to_path_buf();
        let tx = Mutex::new(tx);
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            let tx = tx.lock();
            match res {
                Ok(event) => {
                    if event.need_rescan() {
                        // Events were lost (queue overflow etc.): report the watched path as a whole once
                        if let Some(rel) = relative_to(&event_root, &watched) {
                            let _ = tx.send((rel, RENAME));
                        }
                    }
                    let flags = flags_of(&event.kind);
                    if flags == 0 {
                        return;
                    }
                    for p in &event.paths {
                        if let Some(rel) = relative_to(&event_root, p) {
                            let _ = tx.send((rel, flags));
                        }
                    }
                }
                Err(_) => {
                    // Watch error (e.g. the watched directory is gone): as need_rescan
                    if let Some(rel) = relative_to(&event_root, &watched) {
                        let _ = tx.send((rel, RENAME));
                    }
                }
            }
        })
        .map_err(|e| notify_error(e, guest))?;
        let mode = if recursive { notify::RecursiveMode::Recursive } else { notify::RecursiveMode::NonRecursive };
        watcher.watch(target, mode).map_err(|e| notify_error(e, guest))?;
        Ok(DirWatcher { _watcher: watcher })
    }
}

fn notify_error(e: notify::Error, guest: &str) -> FsError {
    match e.kind {
        notify::ErrorKind::Io(ref io) => io_error(io, "watch", guest),
        notify::ErrorKind::PathNotFound => err("ENOENT", posix::ENOENT, "watch", guest),
        _ => err("EIO", posix::EIO, "watch", guest),
    }
}

#[cfg(test)]
#[path = "watcher_tests.rs"]
mod tests;
