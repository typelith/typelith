//! Synchronous (blocking) file operations: the `*Sync` functions of `lith:fs` and the async versions of stat / mkdir / rm / rename / realpath / copyFile and others
//! (the async versions call these on tokio's blocking pool). Uses `std::fs` and system primitives, not tokio.
//!
//! Failure is a structured [`FsError`] (POSIX error name, errno, syscall, path as the guest sees it); syscall and path are chosen as Node's `fs.*Sync`
//! uses them ([`FsError::message`] builds Node's message):
//! - for two-path operations (rename, copyfile, link, symlink) `path` is the source and `dest` the target, which spells Node's `rename 'a' -> 'b'`;
//! - a `read` failure carries no path (Node: `EISDIR: illegal operation on a directory, read`);
//! - `rm` of a directory without `recursive` is `ERR_FS_EISDIR` (Node's SystemError: `Path is a directory: rm returned EISDIR …`).

use lith_core::platform::AtomicRename;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use super::{DirEntry, FileKind, FsError};

use super::ops::io_error;
use super::{err, resolve};

/// Length limit of an ArrayBuffer (as in ops::read_file).
const MAX_BUFFER: u64 = i32::MAX as u64;

/// A whole file (`readFileSync`).
pub fn read_file(path: &str) -> Result<Vec<u8>, FsError> {
    let p = resolve(path, "open")?;
    let mut f = fs::File::open(&p).map_err(|e| {
        if e.kind() == io::ErrorKind::PermissionDenied && fs::metadata(&p).is_ok_and(|m| m.is_dir()) {
            return err("EISDIR", crate::errno::posix::EISDIR, "read", "");
        }
        io_error(&e, "open", path)
    })?;
    let meta = f.metadata().map_err(|e| io_error(&e, "fstat", path))?;
    if meta.is_dir() {
        return Err(err("EISDIR", crate::errno::posix::EISDIR, "read", ""));
    }
    let too_large = || err("EFBIG", crate::errno::posix::EFBIG, "read", "");
    if meta.is_file() && meta.len() > MAX_BUFFER {
        return Err(too_large());
    }
    let mut data = Vec::with_capacity(if meta.is_file() { meta.len() as usize } else { 0 });
    (&mut f).take(MAX_BUFFER + 1).read_to_end(&mut data).map_err(|e| io_error(&e, "read", ""))?;
    if data.len() as u64 > MAX_BUFFER {
        return Err(too_large());
    }
    Ok(data)
}

/// Creates or truncates (appends with `append`) and writes (`writeFileSync` / `appendFileSync`).
pub fn write_file(path: &str, data: &[u8], append: bool, exclusive: bool, mode: u32) -> Result<(), FsError> {
    let p = resolve(path, "open")?;
    let mut oo = fs::OpenOptions::new();
    oo.write(true).create(true).create_new(exclusive);
    super::os::file_mode(&mut oo, mode);
    if append {
        oo.append(true);
    } else {
        oo.truncate(true);
    }
    let mut f = oo.open(&p).map_err(|e| io_error(&e, "open", path))?;
    f.write_all(data).map_err(|e| io_error(&e, "write", ""))
}

/// `existsSync`: true if it can be stat'ed (following symlinks); false for a path with NUL (as in Node).
pub fn exists(path: &str) -> bool {
    !path.contains('\0') && fs::metadata(path).is_ok()
}

/// Numeric fields of `fs.Stats` (millisecond times as in Node: seconds × 1000 + nanoseconds / 1e6).
#[derive(Debug, Clone, PartialEq)]
pub struct Stat {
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
    pub atime_ms: f64,
    pub mtime_ms: f64,
    pub ctime_ms: f64,
    pub birthtime_ms: f64,
}

impl Stat {
    pub fn is_file(&self) -> bool {
        self.mode as u32 & 0o170_000 == 0o100_000
    }
    pub fn is_directory(&self) -> bool {
        self.mode as u32 & 0o170_000 == 0o040_000
    }
}

fn no_entry(e: &io::Error) -> bool {
    matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory)
}

/// `statSync` / `lstatSync` (`follow` = false). With `throw_if_no_entry` false, ENOENT / ENOTDIR give `None` (as in Node).
pub fn stat(path: &str, follow: bool, throw_if_no_entry: bool) -> Result<Option<Stat>, FsError> {
    let syscall = if follow { "stat" } else { "lstat" };
    let p = resolve(path, syscall)?;
    let r = if follow { fs::metadata(&p) } else { fs::symlink_metadata(&p) };
    match r {
        Ok(m) => Ok(Some(super::os::stat_of(&m))),
        Err(e) if !throw_if_no_entry && no_entry(&e) => Ok(None),
        Err(e) => Err(io_error(&e, syscall, path)),
    }
}

/// `mkdirSync`. With `recursive` creates all missing parents, an existing directory is not an error, and returns the first directory created (spelled as a prefix of the given path;
/// `None` when nothing was created); otherwise `None`.
pub fn mkdir(path: &str, recursive: bool, mode: u32) -> Result<Option<String>, FsError> {
    let p = resolve(path, "mkdir")?;
    if !recursive {
        let mut b = fs::DirBuilder::new();
        super::os::dir_mode(&mut b, mode);
        return b.create(&p).map(|_| None).map_err(|e| io_error(&e, "mkdir", path));
    }
    // create_dir_all treats an empty path as success
    if path.is_empty() {
        return Err(err("ENOENT", crate::errno::posix::ENOENT, "mkdir", path));
    }
    // The first parent that does not exist (a prefix of the given path)
    let mut first: Option<&Path> = None;
    for a in p.ancestors() {
        if a.as_os_str().is_empty() {
            break;
        }
        match fs::symlink_metadata(a) {
            Ok(_) => {
                if a != p.as_path() && fs::metadata(a).is_ok_and(|m| !m.is_dir()) {
                    return Err(err("ENOTDIR", crate::errno::posix::ENOTDIR, "mkdir", path));
                }
                break;
            }
            Err(_) => first = Some(a),
        }
    }
    match fs::metadata(&p) {
        Ok(m) if m.is_dir() => return Ok(None),
        Ok(_) => return Err(err("EEXIST", crate::errno::posix::EEXIST, "mkdir", path)),
        Err(_) => {}
    }
    let mut b = fs::DirBuilder::new();
    b.recursive(true);
    super::os::dir_mode(&mut b, mode);
    b.create(&p).map_err(|e| io_error(&e, "mkdir", path))?;
    Ok(first.map(|a| a.to_string_lossy().into_owned()))
}

/// libuv sorts the names by their bytes, except on Windows, where the file system has an order of its own.
pub(super) fn sort_entries(entries: &mut [DirEntry]) {
    if !cfg!(windows) {
        entries.sort_unstable_by(|a, b| a.name.cmp(&b.name));
    }
}

/// `readdirSync`: names and types (symlinks not followed), sorted as Node does. Names that are not UTF-8 are converted lossily.
pub fn read_dir(path: &str) -> Result<Vec<DirEntry>, FsError> {
    let p = resolve(path, "scandir")?;
    let rd = fs::read_dir(&p).map_err(|e| io_error(&e, "scandir", path))?;
    let mut out = Vec::new();
    for entry in rd {
        let entry = entry.map_err(|e| io_error(&e, "scandir", path))?;
        let kind = match entry.file_type() {
            Ok(t) if t.is_symlink() => FileKind::Symlink,
            Ok(t) if t.is_dir() => FileKind::Dir,
            Ok(t) if t.is_file() => FileKind::File,
            _ => FileKind::Other,
        };
        out.push(DirEntry { name: entry.file_name().to_string_lossy().into_owned(), kind });
    }
    sort_entries(&mut out);
    Ok(out)
}

/// `rmSync`: files and symlinks are removed directly; directories need `recursive` (else `ERR_FS_EISDIR`). `force` ignores only ENOENT (as Node does:
/// ENOTDIR because a parent is a file is still reported).
pub fn rm(path: &str, recursive: bool, force: bool) -> Result<(), FsError> {
    let p = resolve(path, "rm")?;
    let meta = match fs::symlink_metadata(&p) {
        Ok(m) => m,
        Err(e) if force && e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(io_error(&e, "lstat", path)),
    };
    if meta.is_dir() {
        if !recursive {
            return Err(err("ERR_FS_EISDIR", crate::errno::posix::EISDIR, "rm", path));
        }
        return remove_tree(&p, path);
    }
    fs::remove_file(&p).map_err(|e| io_error(&e, "rm", path))
}

fn remove_tree(p: &Path, guest: &str) -> Result<(), FsError> {
    match fs::remove_dir_all(p) {
        Ok(()) => Ok(()),
        // Someone else removed it during deletion: same result
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io_error(&e, "rm", guest)),
    }
}

/// `rmdirSync`: removes an empty directory.
pub fn rmdir(path: &str) -> Result<(), FsError> {
    let p = resolve(path, "rmdir")?;
    fs::remove_dir(&p).map_err(|e| io_error(&e, "rmdir", path))
}

/// `unlinkSync`: removes a file (a directory is EISDIR, as in Node).
pub fn unlink(path: &str) -> Result<(), FsError> {
    let p = resolve(path, "unlink")?;
    match fs::remove_file(&p) {
        Ok(()) => Ok(()),
        Err(e) => {
            // unlink(2) reports EISDIR for a directory on Linux and EPERM on macOS; unify to what Node does on Linux
            if fs::symlink_metadata(&p).map(|m| m.is_dir()).unwrap_or(false) {
                return Err(err("EISDIR", crate::errno::posix::EISDIR, "unlink", path));
            }
            Err(io_error(&e, "unlink", path))
        }
    }
}

/// `linkSync`.
pub fn link(from: &str, to: &str) -> Result<(), FsError> {
    let (a, b) = (resolve(from, "link")?, resolve(to, "link")?);
    fs::hard_link(&a, &b).map_err(|e| io_error(&e, "link", from).to(to))
}

fn atomic_rename(from: &str, to: &str, syscall: &'static str, mode: AtomicRename) -> Result<(), FsError> {
    let (a, b) = (resolve(from, syscall)?, resolve(to, syscall)?);
    mode.apply(&a, &b).map_err(|e| io_error(&e, syscall, from).to(to))
}

pub fn exchange(a: &str, b: &str) -> Result<(), FsError> {
    atomic_rename(a, b, "exchange", AtomicRename::Exchange)
}

pub fn rename_no_replace(from: &str, to: &str) -> Result<(), FsError> {
    atomic_rename(from, to, "rename", AtomicRename::NoReplace)
}

/// `renameSync`.
pub fn rename(from: &str, to: &str) -> Result<(), FsError> {
    let (a, b) = (resolve(from, "rename")?, resolve(to, "rename")?);
    fs::rename(&a, &b).map_err(|e| io_error(&e, "rename", from).to(to))
}

/// `copyFileSync`: overwrites the target; copies content and permission bits only (as `fs::copy`). When both names are the same file the content is unchanged (as in Node).
pub fn copy_file(from: &str, to: &str, exclusive: bool, reflink: bool) -> Result<(), FsError> {
    let (a, b) = (resolve(from, "copyfile")?, resolve(to, "copyfile")?);
    let copied = if !cfg!(target_os = "linux") && !exclusive && super::os::same_file(&a, &b) {
        // `fs::copy` would truncate it before reading. The file must still be one this program may read and write.
        fs::OpenOptions::new().read(true).write(true).open(&b).map(|_| ())
    } else {
        copy_with_options(&a, &b, exclusive, reflink, || {})
    };
    copied.map_err(|e| io_error(&e, "copyfile", from).to(to))
}

fn copy_with_options(from: &Path, to: &Path, exclusive: bool, reflink: bool, after_open: impl FnOnce()) -> io::Result<()> {
    if !(exclusive || cfg!(target_os = "linux") || reflink && cfg!(target_os = "macos")) {
        return fs::copy(from, to).map(|_| ());
    }
    let mut source = fs::File::open(from)?;
    let meta = source.metadata()?;
    if !meta.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    after_open();
    #[cfg(target_os = "macos")]
    if reflink && lith_core::platform::clone_file(&source, to) {
        return Ok(());
    }
    // clonefile cannot overwrite. Keep the ordinary copy's handling of existing names and links.
    if !exclusive && !cfg!(target_os = "linux") {
        return fs::copy(from, to).map(|_| ());
    }
    // Keep the same descriptor through fallback so exclusive creation is never retried by name.
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).create_new(exclusive).truncate(false);
    #[cfg(unix)]
    super::os::file_mode(&mut options, 0o600);
    let mut destination = options.open(to)?;
    let dest = destination.metadata()?;
    if dest.is_file() {
        #[cfg(target_os = "linux")]
        if !exclusive {
            use std::os::unix::fs::MetadataExt;
            if (meta.dev(), meta.ino()) == (dest.dev(), dest.ino()) { return Ok(()); }
            destination.set_len(0)?;
        }
        destination.set_permissions(meta.permissions())?;
        #[cfg(target_os = "linux")]
        if reflink && lith_core::platform::clone_file(&source, &destination) {
            return Ok(());
        }
    }
    io::copy(&mut source, &mut destination).map(|_| ())
}

/// Lexical absolute path: a relative path is joined to the current directory, `.` is removed and `..` goes up one level (like Node's `path.resolve`).
fn lexical_absolute(p: &Path) -> io::Result<PathBuf> {
    let mut out = if p.is_absolute() { PathBuf::new() } else { std::env::current_dir()? };
    for c in p.components() {
        match c {
            Component::Prefix(pre) => out = PathBuf::from(pre.as_os_str()),
            Component::RootDir => out.push(c.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(s) => out.push(s),
        }
    }
    Ok(out)
}

/// `fs::canonicalize` returns Win32 verbatim paths on Windows (`\\?\C:\a`, `\\?\UNC\server\share`); Node returns `C:\a` and
/// `\\server\share`. Other verbatim forms (`\\?\Volume{…}`) have no short spelling. A POSIX path never has the prefix.
fn without_verbatim(path: &str) -> String {
    if let Some(share) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{share}");
    }
    match path.strip_prefix(r"\\?\") {
        Some(rest) if matches!(rest.as_bytes(), [drive, b':', b'\\', ..] if drive.is_ascii_alphabetic()) => rest.to_string(),
        _ => path.to_string(),
    }
}

/// `realpathSync`: the canonical absolute path (symlinks resolved). The failure message follows Node's JS implementation: lstat level by level from the root and report the first failing one
/// (`ENOENT: no such file or directory, lstat '/abs/missing'`). With `native` true, like `fs.promises.realpath` /
/// `realpathSync.native`: reports `realpath '<given path>'`.
pub fn realpath(path: &str, native: bool) -> Result<String, FsError> {
    let p = resolve(path, "realpath")?;
    if native {
        return fs::canonicalize(&p).map(|r| without_verbatim(&r.to_string_lossy())).map_err(|e| io_error(&e, "realpath", path));
    }
    // Node's JS implementation resolves lexically first (`a/x/..` is `a` whether x exists or not)
    let abs = lexical_absolute(&p).map_err(|e| io_error(&e, "realpath", path))?;
    match fs::canonicalize(&abs) {
        Ok(r) => Ok(without_verbatim(&r.to_string_lossy())),
        Err(e) => {
            let mut good = PathBuf::new();
            for c in abs.components() {
                match c {
                    Component::Prefix(_) | Component::RootDir => {
                        good.push(c.as_os_str());
                        continue;
                    }
                    _ => {}
                }
                let next = good.join(c);
                match fs::canonicalize(&next) {
                    Ok(r) => good = r,
                    Err(e) => return Err(io_error(&e, "lstat", &without_verbatim(&next.to_string_lossy()))),
                }
            }
            Err(io_error(&e, "realpath", path))
        }
    }
}

/// None: not a time the system can hold (NaN too).
fn time_of(seconds: f64) -> Option<SystemTime> {
    if !seconds.is_finite() || seconds < (i64::MIN as f64) + 1.0 || seconds > (i64::MAX as f64) {
        return None;
    }
    let distance = Duration::try_from_secs_f64(seconds.abs()).ok()?;
    if seconds >= 0.0 { UNIX_EPOCH.checked_add(distance) } else { UNIX_EPOCH.checked_sub(distance) }
}

/// Fields of `fs.StatFs`: capacity of the file system holding the path, in blocks of `bsize` bytes; `bavail` is what an unprivileged user can still use.
#[derive(Debug, Clone, PartialEq)]
pub struct StatFs {
    pub kind: f64,
    pub bsize: f64,
    pub blocks: f64,
    pub bfree: f64,
    pub bavail: f64,
    pub files: f64,
    pub ffree: f64,
}

/// `statfsSync`. Windows has no file system type or file counts: 0, as in libuv.
pub fn statfs(path: &str) -> Result<StatFs, FsError> {
    let p = resolve(path, "statfs")?;
    super::os::statfs_of(&p).map_err(|e| io_error(&e, "statfs", path))
}

/// `utimesSync`: access and modification times (seconds, may be fractional).
pub fn utimes(path: &str, atime: f64, mtime: f64) -> Result<(), FsError> {
    let p = resolve(path, "utime")?;
    let (Some(atime), Some(mtime)) = (time_of(atime), time_of(mtime)) else {
        return Err(err("EINVAL", crate::errno::posix::EINVAL, "utime", path));
    };
    #[cfg(unix)]
    {
        use nix::sys::{stat::{utimensat, UtimensatFlags}, time::TimeSpec};
        // By path: owning the file is enough (no read permission needed, and a pipe is not opened).
        let spec = |t: SystemTime| match t.duration_since(UNIX_EPOCH) {
            Ok(after) => TimeSpec::from_duration(after),
            Err(e) => -TimeSpec::from_duration(e.duration()),
        };
        utimensat(nix::fcntl::AT_FDCWD, &p, &spec(atime), &spec(mtime), UtimensatFlags::FollowSymlink)
            .map_err(|e| io_error(&e.into(), "utime", path))
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let mut oo = fs::OpenOptions::new();
        // Windows SetFileTime requires FILE_WRITE_ATTRIBUTES (0x0100).
        oo.access_mode(0x0100);
        let f = oo.open(&p).map_err(|e| io_error(&e, "utime", path))?;
        let times = fs::FileTimes::new().set_accessed(atime).set_modified(mtime);
        f.set_times(times).map_err(|e| io_error(&e, "utime", path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::os::{DIR_MODE, FILE_MODE};

    /// Code, syscall, and the paths as the message quotes them.
    fn code(r: FsError) -> (String, String, String) {
        let paths = if r.dest.is_empty() { r.path } else { two(&r.path, &r.dest) };
        (r.code.into(), r.syscall.into(), paths)
    }

    fn two(from: &str, to: &str) -> String {
        format!("{from}' -> '{to}")
    }

    #[test]
    #[cfg(unix)]
    fn a_failure_of_two_paths_keeps_them_apart() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().to_str().unwrap();
        let (from, to) = (format!("{d}/a' -> 'b"), format!("{d}/x"));
        for e in [rename(&from, &to), link(&from, &to), copy_file(&from, &to, false, false)] {
            let e = e.unwrap_err();
            assert_eq!((e.path.as_str(), e.dest.as_str()), (from.as_str(), to.as_str()));
        }
    }

    #[test]
    fn mkdir_of_an_empty_path_fails_like_node() {
        for recursive in [false, true] {
            let e = mkdir("", recursive, DIR_MODE).unwrap_err();
            assert_eq!(code(e), ("ENOENT".into(), "mkdir".into(), String::new()));
        }
    }

    #[test]
    #[cfg(unix)]
    fn an_atomic_write_takes_a_name_as_long_as_the_system_does() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().to_str().unwrap();
        for name in ["a".repeat(255), "中".repeat(85)] {
            let f = std::path::PathBuf::from(format!("{d}/{name}"));
            super::super::ops::replace_vectored_file(&f, "f", &[b"new"], FILE_MODE).unwrap();
            assert_eq!(fs::read(&f).unwrap(), b"new");
        }
        assert_eq!(fs::read_dir(d).unwrap().count(), 2);
    }

    #[test]
    #[cfg(unix)]
    fn exclusive_create() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().to_string_lossy();
        let f = format!("{d}/file");
        write_file(&f, b"first", false, true, FILE_MODE).unwrap();
        assert_eq!(code(write_file(&f, b"lost", false, true, FILE_MODE).unwrap_err()), ("EEXIST".into(), "open".into(), f.clone()));
        assert_eq!(read_file(&f).unwrap(), b"first");
        fs::remove_file(&f).unwrap();
        std::os::unix::fs::symlink("missing", &f).unwrap();
        assert_eq!(write_file(&f, b"lost", false, true, FILE_MODE).unwrap_err().code, "EEXIST");
        assert!(!exists(&format!("{d}/missing")));
    }

    #[test]
    #[cfg(any(target_os = "linux", target_os = "macos", windows))]
    fn atomic_renames_preserve_both_entries() {
        for directory in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let d = temp.path().to_str().unwrap();
            let (a, b, c) = (format!("{d}/a"), format!("{d}/b"), format!("{d}/c"));
            let data = |path: &str| if directory { format!("{path}/file") } else { path.to_owned() };
            if directory {
                fs::create_dir(&a).unwrap();
                fs::create_dir(&b).unwrap();
            }
            fs::write(data(&a), b"one").unwrap();
            if directory {
                // A plain rename could replace this empty directory.
                assert_eq!(rename_no_replace(&a, &b).unwrap_err().code, "EEXIST");
            }
            fs::write(data(&b), b"two").unwrap();
            let collision = rename_no_replace(&a, &b).unwrap_err();
            assert_eq!(code(collision), ("EEXIST".into(), "rename".into(), two(&a, &b)));
            assert_eq!(rename_no_replace(&c, &format!("{d}/new")).unwrap_err().code, "ENOENT");
            assert_eq!(fs::read(data(&a)).unwrap(), b"one");
            assert_eq!(fs::read(data(&b)).unwrap(), b"two");

            if cfg!(windows) {
                let e = exchange(&a, &b).unwrap_err();
                assert_eq!(e.code, "ENOTSUP");
                assert_eq!(e.message(), format!("ENOTSUP: operation not supported, exchange '{a}' -> '{b}'"));
                assert_eq!(exchange(&c, &b).unwrap_err().code, "ENOTSUP");
            } else {
                let missing = exchange(&c, &b).unwrap_err();
                assert_eq!(code(missing), ("ENOENT".into(), "exchange".into(), two(&c, &b)));
                assert_eq!(exchange(&a, &c).unwrap_err().code, "ENOENT");
                exchange(&a, &b).unwrap();
                assert_eq!(fs::read(data(&a)).unwrap(), b"two");
                assert_eq!(fs::read(data(&b)).unwrap(), b"one");
                exchange(&a, &b).unwrap();
            }
            rename_no_replace(&a, &c).unwrap();
            assert!(!exists(&a));
            assert_eq!(fs::read(data(&c)).unwrap(), b"one");
            assert_eq!(fs::read(data(&b)).unwrap(), b"two");
        }
    }

    #[test]
    fn files_round_trip() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().to_string_lossy();
        let f = format!("{d}/a.txt");
        write_file(&f, b"hello", false, false, FILE_MODE).unwrap();
        write_file(&f, b" world", true, false, FILE_MODE).unwrap();
        assert_eq!(read_file(&f).unwrap(), b"hello world");
        assert!(exists(&f));
        assert!(!exists(&format!("{d}/nope")));
        assert!(!exists("a\0b"));
        let s = stat(&f, true, true).unwrap().unwrap();
        assert_eq!(s.size, 11.0);
        assert_eq!(s.mode as u32 & 0o170000, 0o100000, "S_IFREG");
        assert_eq!(stat(&format!("{d}/nope"), true, false).unwrap(), None);
        assert_eq!(stat(&format!("{f}/x"), false, false).unwrap(), None);
        assert_eq!(code(stat(&format!("{d}/nope"), true, true).unwrap_err()), ("ENOENT".into(), "stat".into(), format!("{d}/nope")));
        assert_eq!(code(read_file(&d).unwrap_err()), ("EISDIR".into(), "read".into(), String::new()));
        let room = statfs(&d).unwrap();
        assert!(room.bsize >= 512.0 && room.blocks > 0.0 && room.bavail <= room.bfree && room.bfree <= room.blocks);
        assert_eq!(code(statfs(&format!("{d}/nope")).unwrap_err()), ("ENOENT".into(), "statfs".into(), format!("{d}/nope")));
        utimes(&f, 1000.5, 2000.25).unwrap();
        let s = stat(&f, true, true).unwrap().unwrap();
        assert_eq!((s.atime_ms, s.mtime_ms), (1000500.0, 2000250.0));
        for seconds in [1e300, -1e300, f64::MAX, f64::NAN, f64::INFINITY] {
            assert_eq!(utimes(&f, seconds, 1.0).unwrap_err().code, "EINVAL");
            assert_eq!(utimes(&f, 1.0, seconds).unwrap_err().code, "EINVAL");
        }
        assert_eq!(stat(&f, true, true).unwrap().unwrap().mtime_ms, 2000250.0);
        // setting times takes ownership, not permission to read
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&f, fs::Permissions::from_mode(0o200)).unwrap();
            utimes(&f, 1000.5, 2000.25).unwrap();
            fs::set_permissions(&f, fs::Permissions::from_mode(0o644)).unwrap();
        }
        copy_file(&f, &format!("{d}/b.txt"), false, false).unwrap();
        rename(&format!("{d}/b.txt"), &format!("{d}/c.txt")).unwrap();
        assert_eq!(read_file(&format!("{d}/c.txt")).unwrap(), b"hello world");
        let e = rename(&format!("{d}/b.txt"), &format!("{d}/x")).unwrap_err();
        assert_eq!(code(e), ("ENOENT".into(), "rename".into(), format!("{d}/b.txt' -> '{d}/x")));
    }

    /// Every name of one file: std truncates the destination before it reads, so copying a file onto itself would empty it.
    #[test]
    #[cfg(unix)]
    fn copying_a_file_onto_itself_keeps_it() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().to_string_lossy();
        let a = format!("{d}/a");
        write_file(&a, b"contents", false, false, 0o640).unwrap();
        link(&a, &format!("{d}/hard")).unwrap();
        std::os::unix::fs::symlink("a", format!("{d}/soft")).unwrap();
        for reflink in [false, true] {
            for name in ["a", "./a", "hard", "soft"] {
                let b = format!("{d}/{name}");
                copy_file(&a, &b, false, reflink).unwrap();
                assert_eq!(read_file(&a).unwrap(), b"contents", "{name}");
                copy_file(&b, &a, false, reflink).unwrap();
                assert_eq!(copy_file(&a, &b, true, reflink).unwrap_err().code, "EEXIST");
                assert_eq!(read_file(&a).unwrap(), b"contents", "{name}");
            }
            assert_eq!(code(copy_file(&d, &d, false, reflink).unwrap_err()).1, "copyfile", "a directory is not a file");
            let x = format!("{d}/x");
            assert_eq!(code(copy_file(&x, &x, false, reflink).unwrap_err()), ("ENOENT".into(), "copyfile".into(), format!("{d}/x' -> '{d}/x")));
        }
        std::os::unix::fs::symlink("missing", format!("{d}/dangling")).unwrap();
        assert_eq!(copy_file(&a, &format!("{d}/dangling"), true, true).unwrap_err().code, "EEXIST");
        assert!(!exists(&format!("{d}/missing")));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn exchange_between_copy_opens_keeps_the_source() {
        let temp = tempfile::tempdir().unwrap();
        let (a, b) = (temp.path().join("a"), temp.path().join("b"));
        for reflink in [false, true] {
            fs::write(&a, b"source").unwrap();
            fs::write(&b, b"other").unwrap();
            copy_with_options(&a, &b, false, reflink, || {
                AtomicRename::Exchange.apply(&a, &b).unwrap();
            }).unwrap();
            assert_eq!(fs::read(&b).unwrap(), b"source");
            assert_eq!(fs::read(&a).unwrap(), b"other");
        }
    }

    #[test]
    fn auto_copy_preserves_permissions_and_independent_contents() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().to_string_lossy();
        let (a, b) = (format!("{d}/a"), format!("{d}/b"));
        write_file(&a, b"source", false, false, 0o640).unwrap();
        for reflink in [false, true] {
            copy_file(&a, &b, true, reflink).unwrap();
            assert_eq!(read_file(&b).unwrap(), b"source");
            assert_eq!(fs::metadata(&a).unwrap().permissions(), fs::metadata(&b).unwrap().permissions());
            fs::write(&b, b"much longer").unwrap();
            assert_eq!(read_file(&a).unwrap(), b"source");
            assert_eq!(copy_file(&a, &b, true, reflink).unwrap_err().code, "EEXIST");
            assert_eq!(read_file(&b).unwrap(), b"much longer");
            copy_file(&a, &b, false, reflink).unwrap();
            assert_eq!(read_file(&b).unwrap(), b"source");
            fs::remove_file(&b).unwrap();
        }
    }

    #[test]
    fn directories() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().to_string_lossy();
        assert_eq!(mkdir(&format!("{d}/a/b/c"), true, DIR_MODE).unwrap(), Some(format!("{d}/a")));
        assert_eq!(mkdir(&format!("{d}/a/b/c"), true, DIR_MODE).unwrap(), None);
        assert_eq!(code(mkdir(&format!("{d}/a/b/c"), false, DIR_MODE).unwrap_err()).0, "EEXIST");
        write_file(&format!("{d}/a/f"), b"", false, false, FILE_MODE).unwrap();
        assert_eq!(code(mkdir(&format!("{d}/a/f"), true, DIR_MODE).unwrap_err()).0, "EEXIST");
        assert_eq!(code(mkdir(&format!("{d}/a/f/g"), true, DIR_MODE).unwrap_err()).0, "ENOTDIR");
        let mut names = read_dir(&format!("{d}/a")).unwrap();
        names.sort();
        assert_eq!(names, vec![DirEntry { name: "b".into(), kind: FileKind::Dir }, DirEntry { name: "f".into(), kind: FileKind::File }]);
        assert_eq!(code(rm(&format!("{d}/a"), false, true).unwrap_err()).0, "ERR_FS_EISDIR");
        assert_eq!(code(rm(&format!("{d}/nope"), false, false).unwrap_err()), ("ENOENT".into(), "lstat".into(), format!("{d}/nope")));
        rm(&format!("{d}/nope"), false, true).unwrap();
        assert_eq!(code(unlink(&format!("{d}/a")).unwrap_err()).0, "EISDIR");
        assert_eq!(code(rmdir(&format!("{d}/a")).unwrap_err()).0, "ENOTEMPTY");
        rm(&format!("{d}/a"), true, false).unwrap();
        assert!(!exists(&format!("{d}/a")));
        let real = realpath(&d, false).unwrap();
        assert_eq!(realpath(&format!("{d}/./x/.."), false).unwrap(), real);
        assert_eq!(realpath(&format!("{d}/."), true).unwrap(), real);
        let e = realpath(&format!("{d}/missing/deeper"), false).unwrap_err();
        let expected_missing = Path::new(&real).join("missing").to_string_lossy().into_owned();
        assert_eq!((e.code, e.syscall, e.path.clone()), ("ENOENT", "lstat", expected_missing));
        assert_eq!(code(realpath(&format!("{d}/missing"), true).unwrap_err()).1, "realpath");
    }

    /// A pure string rule, so it is checked on every host; what Windows itself returns is the next test.
    #[test]
    fn verbatim_prefixes_are_removed() {
        for (from, to) in [
            (r"\\?\C:\proj\a.ts", r"C:\proj\a.ts"),
            (r"\\?\c:\", r"c:\"),
            (r"\\?\UNC\server\share\a.ts", r"\\server\share\a.ts"),
            (r"\\?\Volume{0b5e}\a.ts", r"\\?\Volume{0b5e}\a.ts"),
            (r"\\?\C:", r"\\?\C:"),
            (r"\\.\pipe\x", r"\\.\pipe\x"),
            (r"C:\proj", r"C:\proj"),
            (r"\\server\share", r"\\server\share"),
            ("/proj/a.ts", "/proj/a.ts"),
            ("", ""),
        ] {
            assert_eq!(without_verbatim(from), to, "{from}");
        }
    }

    #[test]
    #[cfg(windows)]
    fn realpath_has_no_verbatim_prefix() {
        let temp = tempfile::tempdir().unwrap();
        let d = temp.path().to_string_lossy();
        for native in [false, true] {
            assert!(!realpath(&d, native).unwrap().starts_with(r"\\?\"));
        }
        assert!(!realpath(&format!("{d}/missing"), false).unwrap_err().path.starts_with(r"\\?\"));
    }
}
