//! Memory source (Node's `MemoryProvider`): relative path → file or directory. The root always exists.
use super::{path, synthetic_stat, Bytes, DirEntry, FSWatcher, FileKind, Result, Stat, VfsError, WatchKind};
use parking_lot::{Mutex, RwLock};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

struct Node {
    /// None for a directory
    data: Option<Bytes>,
    mtime_ms: f64,
}

type Nodes = BTreeMap<String, Node>;
type Sink = Arc<dyn Fn(WatchKind, &str) + Send + Sync>;
type Subscribers = Arc<Mutex<(u64, Vec<(u64, Sink)>)>>;

struct Inner {
    nodes: RwLock<Nodes>,
    created_ms: f64,
    readonly: AtomicBool,
    subs: Subscribers,
}

/// A file tree in memory; `Clone` shares the content.
#[derive(Clone)]
pub struct MemoryProvider(Arc<Inner>);

impl std::fmt::Debug for MemoryProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("MemoryProvider")
    }
}

impl Default for MemoryProvider {
    fn default() -> Self {
        MemoryProvider::new()
    }
}

struct Unsubscribe(Subscribers, u64, Arc<AtomicBool>);
impl Drop for Unsubscribe {
    fn drop(&mut self) {
        self.2.store(true, Ordering::Release);
        self.0.lock().1.retain(|(id, _)| *id != self.1);
    }
}

fn now_ms() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0)
}

/// The prefixes of `rel` ("a/b" → "a", "a/b").
fn prefixes(rel: &str) -> impl Iterator<Item = &str> {
    rel.match_indices('/').map(|(i, _)| &rel[..i]).chain((!rel.is_empty()).then_some(rel))
}

/// Writing requires all parent directories to exist.
fn parents(nodes: &Nodes, rel: &str) -> Result<()> {
    for p in prefixes(path::split_last(rel).0) {
        match nodes.get(p) {
            Some(Node { data: None, .. }) => {}
            Some(_) => return Err(VfsError::not_dir()),
            None => return Err(VfsError::not_found()),
        }
    }
    Ok(())
}

impl MemoryProvider {
    pub fn new() -> MemoryProvider {
        MemoryProvider(Arc::new(Inner {
            nodes: RwLock::default(),
            created_ms: now_ms(),
            readonly: AtomicBool::new(false),
            subs: Subscribers::default(),
        }))
    }
    /// Later writes report EROFS; cannot be undone (as in Node).
    pub fn set_read_only(&self) {
        self.0.readonly.store(true, Ordering::Release);
    }
    pub fn readonly(&self) -> bool {
        self.0.readonly.load(Ordering::Acquire)
    }

    pub(super) fn stat(&self, rel: &str) -> Result<Stat> {
        if rel.is_empty() {
            return Ok(synthetic_stat(true, 0, self.0.created_ms));
        }
        let nodes = self.0.nodes.read();
        let n = nodes.get(rel).ok_or_else(VfsError::not_found)?;
        Ok(synthetic_stat(n.data.is_none(), n.data.as_ref().map_or(0, |d| d.len() as u64), n.mtime_ms))
    }
    pub(super) fn read(&self, rel: &str) -> Result<Bytes> {
        if rel.is_empty() {
            return Err(VfsError::is_dir());
        }
        let nodes = self.0.nodes.read();
        nodes.get(rel).ok_or_else(VfsError::not_found)?.data.clone().ok_or_else(VfsError::is_dir)
    }
    pub(super) fn readdir(&self, rel: &str) -> Result<Vec<DirEntry>> {
        let nodes = self.0.nodes.read();
        if !rel.is_empty() && nodes.get(rel).ok_or_else(VfsError::not_found)?.data.is_some() {
            return Err(VfsError::not_dir());
        }
        let prefix = if rel.is_empty() { String::new() } else { format!("{rel}/") };
        Ok(nodes
            .range(prefix.clone()..)
            .map_while(|(k, n)| Some((k.strip_prefix(&prefix)?, n)))
            .filter(|(name, _)| !name.contains('/'))
            .map(|(name, n)| DirEntry {
                name: name.to_string(),
                kind: if n.data.is_none() { FileKind::Dir } else { FileKind::File },
            })
            .collect())
    }
    pub(super) fn write(&self, rel: &str, data: &[u8]) -> Result<()> {
        if self.readonly() {
            return Err(VfsError::read_only());
        }
        let kind = {
            let mut nodes = self.0.nodes.write();
            if rel.is_empty() || nodes.get(rel).is_some_and(|n| n.data.is_none()) {
                return Err(VfsError::is_dir());
            }
            parents(&nodes, rel)?;
            let old = nodes.insert(rel.to_string(), Node { data: Some(data.into()), mtime_ms: now_ms() });
            if old.is_some() { WatchKind::Change } else { WatchKind::Rename }
        };
        self.notify(kind, rel);
        Ok(())
    }
    pub(super) fn mkdir(&self, rel: &str, recursive: bool) -> Result<Option<String>> {
        if self.readonly() {
            return Err(VfsError::read_only());
        }
        let mut made = Vec::new();
        let result = {
            let mut nodes = self.0.nodes.write();
            if !recursive {
                if rel.is_empty() || nodes.contains_key(rel) {
                    return Err(VfsError::exists());
                }
                parents(&nodes, rel)?;
            }
            for p in prefixes(rel) {
                match nodes.get(p) {
                    Some(Node { data: None, .. }) => {}
                    Some(_) => return Err(if p == rel { VfsError::exists() } else { VfsError::not_dir() }),
                    None => {
                        nodes.insert(p.to_string(), Node { data: None, mtime_ms: now_ms() });
                        made.push(p);
                    }
                }
            }
            made.first().filter(|_| recursive).map(|p| format!("/{p}"))
        };
        for p in made {
            self.notify(WatchKind::Rename, p);
        }
        Ok(result)
    }

    /// Calls subscribers outside the lock: a callback may read this source again.
    fn notify(&self, kind: WatchKind, rel: &str) {
        let sinks: Vec<Sink> = self.0.subs.lock().1.iter().map(|(_, s)| s.clone()).collect();
        for sink in sinks {
            sink(kind, rel);
        }
    }
    pub(super) fn watch(
        &self,
        watched: &str,
        recursive: bool,
        listener: impl Fn(WatchKind, &str) + Send + Sync + 'static,
    ) -> FSWatcher {
        let closed = Arc::new(AtomicBool::new(false));
        let stop = closed.clone();
        let watched = watched.to_string();
        let sink: Sink = Arc::new(move |kind, rel: &str| {
            let name = if rel == watched {
                path::split_last(rel).1
            } else {
                let under = if watched.is_empty() { Some(rel) } else { rel.strip_prefix(&watched).and_then(|r| r.strip_prefix('/')) };
                match under {
                    Some(name) if recursive || !name.contains('/') => name,
                    _ => return,
                }
            };
            if !stop.load(Ordering::Acquire) {
                listener(kind, name);
            }
        });
        let mut subs = self.0.subs.lock();
        subs.0 += 1;
        let id = subs.0;
        subs.1.push((id, sink));
        FSWatcher(Box::new(Unsubscribe(self.0.subs.clone(), id, closed)))
    }
}
