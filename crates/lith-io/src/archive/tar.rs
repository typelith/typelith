//! Stream each file directly to/from the archive. Files, directories and symbolic links are packed (a link as itself,
//! never followed). Extraction creates a link only if it stays inside the destination, and writes through none.
use std::io::{self, Read, Write};
use std::path::{Component, Path};
use flate2::{Compression, write::GzEncoder};
use crate::compress::Members;

type Include<'a> = &'a mut dyn FnMut(String) -> io::Result<bool>;

/// Exactly the bytes the header promises: a file cut while it is read fails instead of shifting every later entry.
struct Whole<R> {
    input: R,
    left: u64,
}
impl<R: Read> Read for Whole<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        let limit = self.left.min(out.len() as u64) as usize;
        let n = self.input.read(&mut out[..limit])?;
        if n == 0 && limit != 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "a file shrank while it was packed"));
        }
        self.left -= n as u64;
        Ok(n)
    }
}

fn directory<W: Write>(out: W, root: &Path, mut include: Option<Include<'_>>) -> io::Result<W> {
    let mut builder = tar::Builder::new(out);
    // The synthetic "." header (including its mode) stays out of the predicate.
    builder.append_dir(".", root)?;
    // a link is stored as itself; set after the root, which may be a link itself
    builder.follow_symlinks(false);
    let mut stack = vec![std::fs::read_dir(root)?];
    while let Some(dir) = stack.last_mut() {
        let Some(entry) = dir.next() else {
            stack.pop();
            continue;
        };
        let path = entry?.path();
        let relative = path.strip_prefix(root).map_err(io::Error::other)?;
        if let Some(include) = include.as_mut() {
            let name = relative.to_string_lossy();
            #[cfg(windows)]
            let name = name.replace('\\', "/");
            #[cfg(not(windows))]
            let name = name.into_owned();
            if !include(name)? {
                continue;
            }
        }
        let kind = std::fs::symlink_metadata(&path)?.file_type();
        let entry_name = Path::new(".").join(relative);
        if kind.is_dir() {
            builder.append_dir(entry_name, &path)?;
            stack.push(std::fs::read_dir(path)?);
        } else if kind.is_symlink() {
            builder.append_path_with_name(&path, entry_name)?;
        } else if kind.is_file() {
            let file = std::fs::File::open(&path)?;
            let meta = file.metadata()?;
            let mut header = tar::Header::new_gnu();
            header.set_metadata(&meta);
            builder.append_data(&mut header, entry_name, Whole { input: file, left: meta.len() })?;
        } else {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("cannot pack a special file: {}", path.display())));
        }
    }
    builder.into_inner()
}

pub fn pack(out: impl Write, root: &Path, gzip: bool) -> io::Result<()> {
    pack_with(out, root, gzip, None)
}

fn pack_with(out: impl Write, root: &Path, gzip: bool, include: Option<Include<'_>>) -> io::Result<()> {
    if gzip {
        directory(GzEncoder::new(out, Compression::default()), root, include)?.finish()?;
    } else {
        directory(out, root, include)?;
    }
    Ok(())
}

/// Whether the link `at` (a path inside the root) pointing to `to` resolves inside the root. `..` may only lead: it then
/// climbs real directories, while after a name it could climb out of wherever another link leads.
fn stays_inside(at: &Path, to: &Path) -> bool {
    let mut depth = at.components().filter(|c| matches!(c, Component::Normal(_))).count().saturating_sub(1);
    let mut named = false;
    to.components().all(|part| match part {
        Component::CurDir => true,
        Component::ParentDir if !named && depth > 0 => {
            depth -= 1;
            true
        }
        Component::Normal(_) => {
            named = true;
            true
        }
        _ => false,
    })
}

/// Whether writing `path` under `root` would go through, or onto, a symbolic link.
fn through_link(root: &Path, path: &Path) -> bool {
    let mut at = root.to_path_buf();
    path.components().filter(|c| matches!(c, Component::Normal(_))).any(|part| {
        at.push(part);
        std::fs::symlink_metadata(&at).is_ok_and(|m| m.is_symlink())
    })
}

/// The archived modes of the directories, applied when the extraction ends (whether it finished or failed).
#[derive(Default)]
struct Modes(Vec<(std::path::PathBuf, u32)>);
impl Modes {
    /// Deepest first, so a parent that loses its search bit is still reachable while its children are fixed up. The sort
    /// is stable: of two entries for one directory the later one wins.
    fn apply(&mut self) -> io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut outcome = Ok(());
            self.0.sort_by_key(|(p, _)| std::cmp::Reverse(p.components().count()));
            for (path, mode) in self.0.drain(..) {
                outcome = outcome.and(std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)));
            }
            outcome
        }
        #[cfg(not(unix))]
        Ok(())
    }
}
impl Drop for Modes {
    fn drop(&mut self) {
        // only reached with modes left when the extraction failed, and its error is the one to report
        let _ = self.apply();
    }
}

fn extract(input: impl Read, root: &Path) -> io::Result<()> {
    std::fs::create_dir_all(root)?;
    let mut archive = tar::Archive::new(input);
    archive.set_overwrite(false);
    archive.set_preserve_mtime(false);
    // Like GNU tar, a directory's own mode is applied only after every entry is extracted: a 0555 (or no-search 0644)
    // directory entry must not block the entries inside it. The tar crate sets the mode while creating the directory, so
    // widen it to owner-rwx right away and remember the archived mode for the end. mtimes are not preserved (above).
    let mut modes = Modes::default();
    for item in archive.entries()? {
        let mut entry = item?;
        let kind = entry.header().entry_type();
        // A PAX global header (`git archive` writes one with the commit id) describes the archive, not an entry: nothing to
        // extract. The local `x` header is applied to its entry (path, size) by the reader and never surfaces here.
        if kind.is_pax_global_extensions() {
            continue;
        }
        let path = entry.path()?.into_owned();
        let known = kind.is_file() || kind.is_dir() || kind.is_gnu_sparse() ||
            (kind.is_symlink() && entry.link_name()?.is_some_and(|to| stays_inside(&path, &to)));
        if !known || path.components().any(|p| !matches!(p, Component::Normal(_) | Component::CurDir)) ||
            through_link(root, &path) || !entry.unpack_in(root)? {
            return Err(io::Error::new(io::ErrorKind::InvalidData, format!("unsafe tar entry: {}", path.display())));
        }
        #[cfg(unix)]
        if kind.is_dir() {
            use std::os::unix::fs::PermissionsExt;
            // every component is Normal/CurDir (checked above), so this is the directory `unpack_in` just made under root
            let path = root.join(&path);
            let mode = entry.header().mode().unwrap_or(0o755) & 0o777;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode | 0o700))?;
            modes.0.push((path, mode));
        }
    }
    modes.apply()?;
    // Consume the gzip trailer and verify its checksum even after the tar EOF.
    io::copy(&mut archive.into_inner(), &mut io::sink())?;
    Ok(())
}

pub fn unpack(input: impl Read, root: &Path, gzip: bool) -> io::Result<()> {
    if gzip { extract(Members::new(io::BufReader::new(input)), root) } else { extract(input, root) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tar_directory_streams() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let source = root.join("src");
        std::fs::create_dir(&source).unwrap();
        std::fs::write(source.join("hello"), b"world").unwrap();
        for gzip in [false,true] {
            let mut archive = vec![];
            pack(&mut archive, &source, gzip).unwrap();
            let dst = root.join(gzip.to_string());
            unpack(&archive[..], &dst, gzip).unwrap();
            assert_eq!(std::fs::read(dst.join("hello")).unwrap(), b"world");
        }
    }

    #[test]
    fn filter_prunes_directories_and_propagates_failure() {
        let temp = tempfile::tempdir().unwrap();
        let src = temp.path().join("src");
        std::fs::create_dir_all(src.join("keep")).unwrap();
        std::fs::create_dir(src.join("omit")).unwrap();
        std::fs::write(src.join("keep/data"), b"ok").unwrap();
        std::fs::write(src.join("omit/hidden"), b"no").unwrap();
        let mut names = vec![];
        let mut archive = vec![];
        pack_with(&mut archive, &src, true, Some(&mut |name| {
            let keep = name != "omit";
            names.push(name);
            Ok(keep)
        })).unwrap();
        names.sort();
        assert_eq!(names, ["keep", "keep/data", "omit"]);
        let dst = temp.path().join("dst");
        unpack(&archive[..], &dst, true).unwrap();
        assert_eq!(std::fs::read(dst.join("keep/data")).unwrap(), b"ok");
        assert!(!dst.join("omit").exists());

        let error = pack_with(io::sink(), &src, false, Some(&mut |_| Err(io::Error::other("stop")))).unwrap_err();
        assert_eq!(error.to_string(), "stop");
    }

    /// One PAX record: `<len> <key>=<value>\n`, where `len` counts the whole record including itself.
    fn record(key: &str, value: &str) -> Vec<u8> {
        let body = format!(" {key}={value}\n");
        let mut len = body.len() + 1;
        while format!("{len}{body}").len() != len { len += 1; }
        format!("{len}{body}").into_bytes()
    }

    fn header(name: &str, kind: tar::EntryType, size: u64) -> tar::Header {
        let mode = if kind == tar::EntryType::Directory { 0o755 } else { 0o644 };
        header_mode(name, kind, size, mode)
    }

    fn header_mode(name: &str, kind: tar::EntryType, size: u64, mode: u32) -> tar::Header {
        let mut h = tar::Header::new_ustar();
        h.set_path(name).unwrap();
        h.set_entry_type(kind);
        h.set_size(size);
        h.set_mode(mode);
        h.set_cksum();
        h
    }

    fn put(out: &mut Vec<u8>, header: &tar::Header, data: &[u8]) {
        out.extend_from_slice(header.as_bytes());
        out.extend_from_slice(data);
        out.resize(out.len().div_ceil(512) * 512, 0);
    }

    // GNU tar defers a directory's mode until every entry is extracted, so a read-only or no-search directory still unpacks.
    #[cfg(unix)]
    #[test]
    fn directory_mode_is_applied_after_its_children() {
        use std::os::unix::fs::PermissionsExt;
        for (tag, mode) in [("ro", 0o555u32), ("nox", 0o644)] {
            let mut archive = vec![];
            put(&mut archive, &header_mode("dir/", tar::EntryType::Directory, 0, mode), b"");
            put(&mut archive, &header_mode("dir/sub/", tar::EntryType::Directory, 0, mode), b"");
            put(&mut archive, &header_mode("dir/sub/b.txt", tar::EntryType::Regular, 2, 0o644), b"hi");
            put(&mut archive, &header_mode("dir/a.txt", tar::EntryType::Regular, 5, 0o644), b"hello");
            archive.extend(std::iter::repeat_n(0, 1024));
            let temp = tempfile::tempdir().unwrap();
            let root = temp.path().join(tag);
            unpack(&archive[..], &root, false).unwrap();
            let mode_of = |p: &str| std::fs::metadata(root.join(p)).unwrap().permissions().mode() & 0o777;
            // a no-search directory hides its children, so read each mode then restore it before descending
            let open = |p: &str| std::fs::set_permissions(root.join(p), std::fs::Permissions::from_mode(0o755)).unwrap();
            assert_eq!(mode_of("dir"), mode);
            open("dir");
            assert_eq!(mode_of("dir/sub"), mode);
            open("dir/sub");
            assert_eq!(std::fs::read(root.join("dir/a.txt")).unwrap(), b"hello");
            assert_eq!(std::fs::read(root.join("dir/sub/b.txt")).unwrap(), b"hi");
        }
    }

    /// What `pack` writes, `unpack` takes: a file with a hole comes back whole, also from an archive that stores the hole
    /// as such (GNU sparse).
    #[cfg(unix)]
    #[test]
    fn a_file_with_a_hole_round_trips() {
        let temp = tempfile::tempdir().unwrap();
        let src = temp.path().join("src");
        std::fs::create_dir(&src).unwrap();
        std::fs::File::create(src.join("hole")).unwrap().set_len(1 << 20).unwrap();
        let mut ours = vec![];
        pack(&mut ours, &src, false).unwrap();
        let mut gnu = tar::Builder::new(vec![]);
        gnu.append_path_with_name(src.join("hole"), "hole").unwrap();
        for (tag, archive) in [("ours", ours), ("gnu", gnu.into_inner().unwrap())] {
            let dst = temp.path().join(tag);
            unpack(&archive[..], &dst, false).unwrap_or_else(|e| panic!("{tag}: {e}"));
            assert_eq!(std::fs::read(dst.join("hole")).unwrap(), vec![0; 1 << 20], "{tag}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn links_round_trip_and_stay_inside() {
        let temp = tempfile::tempdir().unwrap();
        let src = temp.path().join("src");
        std::fs::create_dir_all(src.join("pkg")).unwrap();
        std::fs::create_dir(src.join("bin")).unwrap();
        std::fs::write(src.join("pkg/run"), b"x").unwrap();
        std::os::unix::fs::symlink("../pkg/run", src.join("bin/run")).unwrap();
        let mut archive = vec![];
        pack(&mut archive, &src, false).unwrap();
        let dst = temp.path().join("dst");
        unpack(&archive[..], &dst, false).unwrap();
        assert_eq!(std::fs::read_link(dst.join("bin/run")).unwrap(), Path::new("../pkg/run"));
        // a link out of the directory is packed as a link: nothing of what it points to
        std::fs::write(temp.path().join("outside"), b"secret").unwrap();
        std::os::unix::fs::symlink(temp.path().join("outside"), src.join("leak")).unwrap();
        let mut leaking = vec![];
        pack(&mut leaking, &src, false).unwrap();
        assert!(!leaking.windows(6).any(|w| w == b"secret"));
        assert!(unpack(&leaking[..], &temp.path().join("refused"), false).is_err());

        let link = |name: &str, to: &str| {
            let mut header = header(name, tar::EntryType::Symlink, 0);
            header.set_link_name(to).unwrap();
            header.set_cksum();
            header
        };
        let file = header("here/out", tar::EntryType::Regular, 0);
        for (tag, entries) in [
            ("absolute", vec![link("a", "/etc")]),
            ("above", vec![link("a", "..")]),
            ("above-from-below", vec![link("d/a", "../..")]),
            // `here` is the root itself, so `here/..` is above it
            ("through", vec![link("here", "."), link("a", "here/..")]),
            ("written-through", vec![link("here", "."), file.clone()]),
            ("over", vec![link("here/x", "y")]),
            ("onto", vec![link("a", "b"), header("a", tar::EntryType::Regular, 0)]),
        ] {
            let mut archive = vec![];
            for entry in &entries {
                put(&mut archive, entry, b"");
            }
            let dst = temp.path().join(tag);
            std::fs::create_dir(&dst).unwrap();
            if tag == "over" {
                std::os::unix::fs::symlink("..", dst.join("here")).unwrap();
            }
            assert!(unpack(&archive[..], &dst, false).is_err(), "{tag}");
        }
        assert!(!temp.path().join("y").exists() && !temp.path().join("x").is_symlink());
    }

    /// Bytes that are not there fail the pack.
    #[cfg(target_os = "linux")]
    #[test]
    fn pack_refuses_what_it_cannot_store() {
        // sysfs states 4096 bytes and holds a few: the same as a file cut while it is read
        let e = pack_with(io::sink(), Path::new("/sys/kernel/mm/transparent_hugepage"), false, Some(&mut |name| Ok(name == "enabled"))).unwrap_err();
        assert!(e.to_string().contains("shrank"), "{e}");
    }

    #[cfg(unix)]
    #[test]
    fn a_failed_unpack_still_applies_directory_modes() {
        use std::os::unix::fs::PermissionsExt;
        let mut archive = vec![];
        put(&mut archive, &header_mode("dir/", tar::EntryType::Directory, 0, 0o500), b"");
        put(&mut archive, &header("dir/link", tar::EntryType::Symlink, 0), b"");
        let temp = tempfile::tempdir().unwrap();
        assert!(unpack(&archive[..], temp.path(), false).is_err());
        let mode = std::fs::metadata(temp.path().join("dir")).unwrap().permissions().mode() & 0o777;
        std::fs::set_permissions(temp.path().join("dir"), std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(mode, 0o500);
    }

    // `tar -r` appends a directory again: its later mode is the one that stays.
    #[cfg(unix)]
    #[test]
    fn a_directory_listed_twice_takes_the_later_mode() {
        use std::os::unix::fs::PermissionsExt;
        let mut archive = vec![];
        put(&mut archive, &header_mode("dir/", tar::EntryType::Directory, 0, 0o700), b"");
        put(&mut archive, &header_mode("dir/", tar::EntryType::Directory, 0, 0o750), b"");
        let temp = tempfile::tempdir().unwrap();
        unpack(&archive[..], temp.path(), false).unwrap();
        assert_eq!(std::fs::metadata(temp.path().join("dir")).unwrap().permissions().mode() & 0o777, 0o750);
    }

    // `git archive` shape: a global header first (comment=<commit>, and keys that must NOT apply to any entry), then entries.
    #[test]
    fn pax_global_header_is_skipped() {
        let mut global = record("comment", "0123456789abcdef0123456789abcdef01234567");
        global.extend(record("path", "global/must/not/apply"));
        global.extend(record("size", "999"));
        let mut archive = vec![];
        put(&mut archive, &header("pax_global_header", tar::EntryType::XGlobalHeader, global.len() as u64), &global);
        put(&mut archive, &header("dir/", tar::EntryType::Directory, 0), b"");
        put(&mut archive, &header("dir/a.txt", tar::EntryType::Regular, 5), b"hello");
        archive.extend(std::iter::repeat_n(0, 1024));
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("g");
        unpack(&archive[..], &root, false).unwrap();
        assert_eq!(std::fs::read(root.join("dir/a.txt")).unwrap(), b"hello");
        assert!(!root.join("pax_global_header").exists());
    }

    // A local `x` header overrides the next entry's path (longer than ustar's 100 bytes) and size (past the 8 GiB octal limit
    // is not needed: a size that differs from the ustar field proves the override is used for the data length).
    #[test]
    fn pax_local_header_overrides_path_and_size() {
        let long = format!("{}/{}", "d".repeat(90), "f".repeat(120));
        let mut ext = record("path", &long);
        ext.extend(record("size", "11"));
        ext.extend(record("mtime", "1700000000.5"));
        let mut archive = vec![];
        put(&mut archive, &header("PaxHeaders/ignored", tar::EntryType::XHeader, ext.len() as u64), &ext);
        // the ustar header carries a short path and a wrong size of 0: the extension is what makes this 11 bytes
        put(&mut archive, &header("short", tar::EntryType::Regular, 0), b"hello world");
        put(&mut archive, &header("after.txt", tar::EntryType::Regular, 2), b"ok");
        archive.extend(std::iter::repeat_n(0, 1024));
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("x");
        unpack(&archive[..], &root, false).unwrap();
        assert_eq!(std::fs::read(root.join(&long)).unwrap(), b"hello world");
        assert!(!root.join("short").exists());
        assert_eq!(std::fs::read(root.join("after.txt")).unwrap(), b"ok");
    }

    // The override must not let an entry escape the root.
    #[test]
    fn pax_path_cannot_escape() {
        let ext = record("path", "../escape.txt");
        let mut archive = vec![];
        put(&mut archive, &header("PaxHeaders/x", tar::EntryType::XHeader, ext.len() as u64), &ext);
        put(&mut archive, &header("safe", tar::EntryType::Regular, 1), b"x");
        archive.extend(std::iter::repeat_n(0, 1024));
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("e");
        assert!(unpack(&archive[..], &root, false).is_err());
        assert!(!root.parent().unwrap().join("escape.txt").exists());
    }
}

#[cfg(feature = "rt")]
pub use endpoint::{pack_filtered_stream, pack_stream, unpack_stream};

#[cfg(feature = "rt")]
mod endpoint {
    use super::{pack, unpack};
    use crate::{Reader, Writer, stream::DEFAULT_CHUNK};
    use std::{future::Future, io, path::Path, pin::Pin, task::{Context, Poll, ready}};
    use tokio::io::{AsyncRead, AsyncWrite, DuplexStream, ReadBuf, duplex};
    use tokio::task::JoinHandle;
    use tokio_util::io::SyncIoBridge;

    // Only the blocking codec owns the far end. Dropping the kernel endpoint
    // wakes a blocked read/write. EOF and close must also observe worker errors.
    struct Endpoint {
        pipe: DuplexStream,
        worker: JoinHandle<io::Result<()>>,
    }

    impl Endpoint {
        fn start(run: impl FnOnce(SyncIoBridge<DuplexStream>) -> io::Result<()> + Send + 'static) -> Self {
            let (pipe, peer) = duplex(DEFAULT_CHUNK);
            let worker = lith_core::exec::shared_runtime().spawn_blocking(move || {
                run(SyncIoBridge::new(peer))
            });
            Self { pipe, worker }
        }

        fn finish(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
            Poll::Ready(ready!(Pin::new(&mut self.worker).poll(cx)).map_err(io::Error::other)?)
        }
    }

    impl AsyncRead for Endpoint {
        fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
            let before = buf.remaining();
            ready!(Pin::new(&mut self.pipe).poll_read(cx, buf))?;
            if before > 0 && before == buf.remaining() {
                return self.finish(cx);
            }
            Poll::Ready(Ok(()))
        }
    }

    impl AsyncWrite for Endpoint {
        fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
            let result = ready!(Pin::new(&mut self.pipe).poll_write(cx, data));
            if result.is_err() {
                // Prefer the extraction error over a generic broken pipe.
                ready!(self.finish(cx))?;
            }
            Poll::Ready(result)
        }
        fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
            Pin::new(&mut self.pipe).poll_flush(cx)
        }
        fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
            ready!(Pin::new(&mut self.pipe).poll_shutdown(cx))?;
            self.finish(cx)
        }
    }

    pub fn pack_stream(path: String, gzip: bool) -> Reader {
        Reader::new(Endpoint::start(move |out| pack(out, Path::new(&path), gzip)))
    }

    /// Only one name is outstanding. Dropping the reply sender also wakes a worker waiting on a cancelled pipe.
    pub fn pack_filtered_stream(path: String, gzip: bool, entries: lith_core::kernel::Port<String>) -> (Reader, std::sync::mpsc::Sender<bool>) {
        let (send, decisions) = std::sync::mpsc::channel();
        let reader = Reader::new(Endpoint::start(move |out| {
            let mut include = |name| -> io::Result<bool> {
                entries.post_owned(name).map_err(|_| io::ErrorKind::BrokenPipe)?;
                decisions.recv().map_err(|_| io::ErrorKind::BrokenPipe.into())
            };
            let result = super::pack_with(out, Path::new(&path), gzip, Some(&mut include));
            entries.done();
            result
        }));
        (reader, send)
    }

    pub fn unpack_stream(path: String, gzip: bool) -> Writer {
        Writer::new(Endpoint::start(move |input| unpack(input, Path::new(&path), gzip)))
    }
}
