//! Zip source: a hand-written reader. On open it finds the end of central directory (EOCD), reads the whole central directory and indexes "path → entry"; entries are read on demand:
//! the local file header gives the data offset, stored (method 0) entries are taken directly, deflate (method 8) entries are decompressed with [`crate::inflate`], and the CRC-32 is checked last.
//!
//! Rejected on open (EINVAL): no EOCD, zip64 (a zip64 locator record, fields of 0xFFFF / 0xFFFFFFFF, or an entry with a zip64
//! extra field), multi-disk, encrypted (general purpose flag bit 0 / 6, or method 99), other compression methods, names not UTF-8, unsafe names (starting with `/`, containing `..`),
//! duplicate names, a path that is both file and directory, central directory out of bounds or truncated. When reading an entry: bad local header, data out of bounds, decompression failure, size or CRC mismatch.
use super::{path, synthetic_stat, Bytes, DirEntry, FileKind, Result, Stat, VfsError};
use std::sync::Arc;
use std::collections::{BTreeMap, HashMap};
use std::fs::File;
use std::path::Path;

const EOCD_SIG: u32 = 0x0605_4b50;
const ZIP64_LOCATOR_SIG: u32 = 0x0706_4b50;
const CENTRAL_SIG: u32 = 0x0201_4b50;
const LOCAL_SIG: u32 = 0x0403_4b50;
const EOCD_LEN: usize = 22;
const CENTRAL_LEN: usize = 46;
const LOCAL_LEN: usize = 30;

/// Read-only source over a zip archive (Node's `new ZipProvider(zlib.ZipBuffer | zlib.ZipFile)`, without writing); `Clone` shares the archive.
#[derive(Clone)]
pub struct ZipProvider(Arc<ZipSource>);

impl std::fmt::Debug for ZipProvider {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ZipProvider")
    }
}

impl ZipProvider {
    /// A zip on disk (Node's `ZipFile`): only the central directory is read on open; entries are read on demand by offset.
    pub fn open(path: impl AsRef<Path>) -> Result<ZipProvider> {
        Ok(ZipProvider(Arc::new(ZipSource::open_file(path.as_ref())?)))
    }
    /// A zip in memory (Node's `ZipBuffer`); a stored (uncompressed) entry reads as a slice of `bytes`, without copying.
    pub fn from_buffer(bytes: impl Into<Bytes>) -> Result<ZipProvider> {
        let failed = |e: VfsError| e.at("open", "");
        Ok(ZipProvider(Arc::new(ZipSource::open_bytes(bytes.into()).map_err(failed)?)))
    }
    pub(crate) fn stat(&self, rel: &str) -> Result<Stat> {
        self.0.stat(rel)
    }
    pub(crate) fn read(&self, rel: &str) -> Result<Bytes> {
        self.0.read(rel)
    }
    pub(crate) fn readdir(&self, rel: &str) -> Result<Vec<DirEntry>> {
        self.0.readdir(rel)
    }
    /// Names of all file entries (sorted; used by `lith:archive`).
    #[cfg(feature = "compress")]
    pub(crate) fn file_names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.0.files.keys().cloned().collect();
        names.sort();
        names
    }
}

enum Backing {
    Memory(Bytes),
    File { file: File, len: u64 },
}

impl Backing {
    fn len(&self) -> u64 {
        match self {
            Backing::Memory(b) => b.len() as u64,
            Backing::File { len, .. } => *len,
        }
    }
    /// `[off, off + len)`; reports "truncated" when past the archive.
    fn read_at(&self, off: u64, len: usize) -> Result<Bytes> {
        let end = off.checked_add(len as u64).filter(|&e| e <= self.len());
        let Some(end) = end else { return Err(VfsError::bad_zip("truncated archive")) };
        match self {
            Backing::Memory(b) => Ok(b.slice(off as usize..end as usize).expect("checked range")),
            Backing::File { file, .. } => {
                let mut buf = vec![0; len];
                read_exact_at(file, &mut buf, off).map_err(|e| {
                    if e.kind() == std::io::ErrorKind::UnexpectedEof {
                        VfsError::bad_zip("truncated archive")
                    } else {
                        VfsError::io(&e)
                    }
                })?;
                Ok(Bytes::from(buf))
            }
        }
    }
}

use crate::read_exact_at;

#[derive(Clone, Copy)]
struct ZipEntry {
    /// Offset of the local file header
    local: u64,
    method: u16,
    crc: u32,
    compressed: u64,
    size: u64,
}

struct ZipSource {
    backing: Backing,
    files: HashMap<String, ZipEntry>,
    /// Directory (relative path, root is "") → child entries (sorted)
    dirs: HashMap<String, Vec<DirEntry>>,
}

fn u16_at(b: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([b[at], b[at + 1]])
}
fn u32_at(b: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

/// An entry's name → normalized relative path and whether it is a directory (ends with `/`). `None`: the name normalizes to empty (such as `./`) and is skipped.
fn entry_name(raw: &[u8]) -> Result<Option<(String, bool)>> {
    let name = std::str::from_utf8(raw).map_err(|_| VfsError::bad_zip("entry name is not UTF-8"))?;
    if name.starts_with('/') || name.contains('\0') {
        return Err(VfsError::bad_zip("unsafe entry name"));
    }
    let is_dir = name.ends_with('/');
    let rel = path::entry(name).ok_or_else(|| VfsError::bad_zip("unsafe entry name"))?;
    Ok(if rel.is_empty() { None } else { Some((rel, is_dir)) })
}

impl ZipSource {
    fn open_file(p: &Path) -> Result<ZipSource> {
        let shown = p.to_string_lossy().into_owned();
        let file = File::open(p).map_err(|e| {
            if e.kind() == std::io::ErrorKind::PermissionDenied && std::fs::metadata(p).is_ok_and(|m| m.is_dir()) {
                return VfsError::is_dir().at("open", &shown);
            }
            VfsError::io(&e).at("open", &shown)
        })?;
        let md = file.metadata().map_err(|e| VfsError::io(&e).at("open", &shown))?;
        if md.is_dir() {
            return Err(VfsError::is_dir().at("open", &shown));
        }
        ZipSource::open(Backing::File { file, len: md.len() }).map_err(|e| e.at("open", &shown))
    }

    fn open_bytes(bytes: Bytes) -> Result<ZipSource> {
        ZipSource::open(Backing::Memory(bytes))
    }

    fn open(backing: Backing) -> Result<ZipSource> {
        let len = backing.len();
        if len < EOCD_LEN as u64 {
            return Err(VfsError::bad_zip("end of central directory not found"));
        }
        // The EOCD is within the last 22 + 65535 (maximum comment length) bytes; search backwards for the signature whose comment length reaches exactly the end of file
        let tail_len = len.min((EOCD_LEN + 0xffff) as u64) as usize;
        let tail_off = len - tail_len as u64;
        let tail = backing.read_at(tail_off, tail_len)?;
        let eocd = (0..=tail_len - EOCD_LEN)
            .rev()
            .find(|&i| u32_at(&tail, i) == EOCD_SIG && i + EOCD_LEN + usize::from(u16_at(&tail, i + 20)) == tail_len)
            .ok_or_else(|| VfsError::bad_zip("end of central directory not found"))?;
        let e = &tail[eocd..eocd + EOCD_LEN];
        let eocd_off = tail_off + eocd as u64;
        let (disk, cd_disk, n_disk, n_total) = (u16_at(e, 4), u16_at(e, 6), u16_at(e, 8), u16_at(e, 10));
        let (cd_size, cd_off) = (u32_at(e, 12), u32_at(e, 16));
        let has_locator = eocd >= 20 && u32_at(&tail, eocd - 20) == ZIP64_LOCATOR_SIG;
        if has_locator || n_disk == 0xffff || n_total == 0xffff || cd_size == 0xffff_ffff || cd_off == 0xffff_ffff {
            return Err(VfsError::bad_zip("zip64 archives are not supported"));
        }
        if disk != 0 || cd_disk != 0 || n_disk != n_total {
            return Err(VfsError::bad_zip("multi-volume archives are not supported"));
        }
        if u64::from(cd_off) + u64::from(cd_size) > eocd_off {
            return Err(VfsError::bad_zip("central directory out of range"));
        }
        let cd = backing.read_at(u64::from(cd_off), cd_size as usize)?;

        let mut files: HashMap<String, ZipEntry> = HashMap::new();
        let mut explicit_dirs: Vec<String> = Vec::new();
        let mut at = 0usize;
        for _ in 0..n_total {
            if at + CENTRAL_LEN > cd.len() || u32_at(&cd, at) != CENTRAL_SIG {
                return Err(VfsError::bad_zip("truncated central directory"));
            }
            let h = &cd[at..at + CENTRAL_LEN];
            let (flags, method) = (u16_at(h, 8), u16_at(h, 10));
            let (crc, compressed, size) = (u32_at(h, 16), u32_at(h, 20), u32_at(h, 24));
            let (name_len, extra_len, comment_len) =
                (usize::from(u16_at(h, 28)), usize::from(u16_at(h, 30)), usize::from(u16_at(h, 32)));
            let (disk_start, local) = (u16_at(h, 34), u32_at(h, 42));
            let next = at + CENTRAL_LEN + name_len + extra_len + comment_len;
            if next > cd.len() {
                return Err(VfsError::bad_zip("truncated central directory"));
            }
            let name = &cd[at + CENTRAL_LEN..at + CENTRAL_LEN + name_len];
            let extra = &cd[at + CENTRAL_LEN + name_len..at + CENTRAL_LEN + name_len + extra_len];
            at = next;

            if flags & 0x41 != 0 || method == 99 {
                return Err(VfsError::bad_zip("encrypted entries are not supported"));
            }
            if compressed == 0xffff_ffff || size == 0xffff_ffff || local == 0xffff_ffff || has_zip64_extra(extra) {
                return Err(VfsError::bad_zip("zip64 archives are not supported"));
            }
            if disk_start != 0 {
                return Err(VfsError::bad_zip("multi-volume archives are not supported"));
            }
            let Some((rel, is_dir)) = entry_name(name)? else { continue };
            if is_dir {
                explicit_dirs.push(rel);
                continue;
            }
            if method != 0 && method != 8 {
                return Err(VfsError::bad_zip(&format!("unsupported compression method {method}")));
            }
            if method == 0 && compressed != size {
                return Err(VfsError::bad_zip("stored entry sizes differ"));
            }
            let entry = ZipEntry {
                local: u64::from(local),
                method,
                crc,
                compressed: u64::from(compressed),
                size: u64::from(size),
            };
            if files.insert(rel, entry).is_some() {
                return Err(VfsError::bad_zip("duplicate entry"));
            }
        }

        // Directories: explicit directory entries and all parents implied by file paths
        let mut tree: Tree = BTreeMap::new();
        tree.insert(String::new(), BTreeMap::new());
        for rel in files.keys() {
            add_path(&mut tree, rel, FileKind::File)?;
        }
        for rel in &explicit_dirs {
            add_path(&mut tree, rel, FileKind::Dir)?;
            tree.entry(rel.clone()).or_default();
        }
        // A file that is also the parent of a directory ("a" and "a/b")
        if files.keys().any(|f| tree.contains_key(f)) {
            return Err(VfsError::bad_zip("entry is both a file and a directory"));
        }
        let dirs = tree
            .into_iter()
            .map(|(dir, children)| (dir, children.into_iter().map(|(name, kind)| DirEntry { name, kind }).collect()))
            .collect();
        Ok(ZipSource { backing, files, dirs })
    }

    fn stat(&self, rel: &str) -> Result<Stat> {
        if let Some(e) = self.files.get(rel) {
            return Ok(synthetic_stat(false, e.size, 0.0));
        }
        if self.dirs.contains_key(rel) {
            return Ok(synthetic_stat(true, 0, 0.0));
        }
        Err(VfsError::not_found())
    }


    fn readdir(&self, rel: &str) -> Result<Vec<DirEntry>> {
        if let Some(children) = self.dirs.get(rel) {
            return Ok(children.clone());
        }
        if self.files.contains_key(rel) {
            return Err(VfsError::not_dir());
        }
        Err(VfsError::not_found())
    }

    fn read(&self, rel: &str) -> Result<Bytes> {
        let Some(e) = self.files.get(rel).copied() else {
            if self.dirs.contains_key(rel) {
                return Err(VfsError::is_dir());
            }
            return Err(VfsError::not_found());
        };
        let header = self.backing.read_at(e.local, LOCAL_LEN)?;
        if u32_at(&header, 0) != LOCAL_SIG {
            return Err(VfsError::bad_zip("bad local file header"));
        }
        let data_off = e.local + LOCAL_LEN as u64 + u64::from(u16_at(&header, 26)) + u64::from(u16_at(&header, 28));
        let compressed = usize::try_from(e.compressed).map_err(|_| VfsError::bad_zip("entry too large"))?;
        let size = usize::try_from(e.size).map_err(|_| VfsError::bad_zip("entry too large"))?;
        let raw = self.backing.read_at(data_off, compressed)?;
        let data = if e.method == 0 {
            raw
        } else {
            Bytes::from(crate::inflate::inflate(&raw, size).map_err(|_| VfsError::bad_zip("corrupt deflate data"))?)
        };
        if crate::crc32(&data, 0) != e.crc {
            return Err(VfsError::bad_zip("CRC-32 mismatch"));
        }
        Ok(data)
    }
}

type Tree = BTreeMap<String, BTreeMap<String, FileKind>>;

/// Registers `rel` and its parents in the directory tree; fails when one path has conflicting kinds.
fn add_path(tree: &mut Tree, rel: &str, kind: FileKind) -> Result<()> {
    let (mut child, mut kind) = (rel, kind);
    loop {
        let (parent, name) = path::split_last(child);
        let slot = tree.entry(parent.to_string()).or_default();
        match slot.get(name) {
            Some(k) if *k != kind => return Err(VfsError::bad_zip("entry is both a file and a directory")),
            Some(_) => return Ok(()),
            None => {
                slot.insert(name.to_string(), kind);
            }
        }
        if parent.is_empty() {
            return Ok(());
        }
        child = parent;
        kind = FileKind::Dir;
    }
}

/// Whether the extra fields contain zip64 extended information (header ID 0x0001)
fn has_zip64_extra(mut extra: &[u8]) -> bool {
    while extra.len() >= 4 {
        let (id, len) = (u16_at(extra, 0), usize::from(u16_at(extra, 2)));
        if id == 0x0001 {
            return true;
        }
        extra = extra.get(4 + len..).unwrap_or(&[]);
    }
    false
}
