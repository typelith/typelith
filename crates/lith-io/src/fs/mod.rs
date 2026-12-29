//! File operations (the leaves of lith:fs): paths go to the operating system as given (no sandbox), async ones run on tokio,
//! and failures return a structured [`FsError`] (POSIX error name, errno, syscall, guest path; [`FsError::message`] is Node's message); nothing is sorted.
//!

use std::path::PathBuf;

pub use error::{DirEntry, FileKind, FsError};

pub mod blocking;
#[cfg(feature = "rt")]
pub mod stream;
mod error;
pub mod ops;
pub mod os;
#[cfg(feature = "vfs")]
pub mod watch;
#[cfg(feature = "vfs")]
mod watcher;

pub use ops::errno_name;

pub fn err(code: &'static str, errno: i32, syscall: &'static str, path: &str) -> FsError {
    FsError { code, errno, syscall, path: path.to_string(), dest: String::new() }
}

/// The program's path → the path given to the operating system (no sandbox: a program uses its process's own permissions like any command line program): unchanged; relative paths are relative to the process's
/// current directory. A path containing NUL reports `E_INVALID_PATH` before the call (like Node's argument check). `syscall` is only for the error record.
pub fn resolve(path: &str, syscall: &'static str) -> Result<PathBuf, FsError> {
    if path.contains('\0') {
        return Err(err("E_INVALID_PATH", 0, syscall, path));
    }
    Ok(PathBuf::from(path))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// No sandbox. The path goes to the operating system as is: absolute paths, `..` leaving the current directory and symlinks pointing elsewhere work normally (readable if the process may read it);
    /// only a path containing NUL reports E_INVALID_PATH before the call.
    #[test]
    #[cfg(unix)]
    fn paths_go_to_the_os_unchanged() {
        assert_eq!(resolve("a/x.txt", "open").unwrap(), PathBuf::from("a/x.txt"));
        assert_eq!(resolve("../etc/passwd", "open").unwrap(), PathBuf::from("../etc/passwd"));
        assert_eq!(resolve("/data/a/../b", "open").unwrap(), PathBuf::from("/data/a/../b"));
        let e = resolve("a\0b", "open").unwrap_err();
        assert_eq!((e.code, e.errno, e.syscall, e.path.as_str()), ("E_INVALID_PATH", 0, "open", "a\0b"));
        // A file outside the current directory is readable by absolute path, by "..", and through a symlink pointing out
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let (outside, inside) = (base.join("outside"), base.join("inside"));
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(&inside).unwrap();
        std::fs::write(outside.join("f.txt"), b"out").unwrap();
        std::os::unix::fs::symlink(&outside, inside.join("escape")).unwrap();
        let rt = tokio::runtime::Builder::new_current_thread().build().unwrap();
        for p in [outside.join("f.txt"), inside.join("../outside/f.txt"), inside.join("escape/f.txt")] {
            let p = p.to_str().unwrap().to_string();
            assert_eq!(rt.block_on(ops::read_file(&resolve(&p, "open").unwrap(), &p)).unwrap(), b"out", "{p}");
        }
    }

    /// atomic of write_file_v: writes to a unique `O_EXCL` temporary file, `sync_all`, then renames; on failure the original is untouched and no temporary file is left.
    #[test]
    fn replace_writes_a_temp_file_and_renames_it() {
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        let f = base.join("s.json");
        let g = f.to_str().unwrap().to_string();
        std::fs::write(&f, b"old").unwrap();
        ops::replace_vectored_file(&f, &g, &[b"ne", b"w"], os::FILE_MODE).unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"new");
        let leftovers: Vec<_> = std::fs::read_dir(base)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
        ops::replace_vectored_file(&f, &g, &[b"newer"], os::FILE_MODE).unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"newer");
        // Missing parent directory: opening the unique temporary file fails and the original is unchanged
        let missing = base.join("missing/s.json");
        let missing_g = missing.to_str().unwrap().to_string();
        let e = ops::replace_vectored_file(&missing, &missing_g, &[b"x"], os::FILE_MODE).unwrap_err();
        assert_eq!((e.code, e.syscall, e.path.clone()), ("ENOENT", "open", format!("{missing_g}.tmp")));
        assert_eq!(std::fs::read(&f).unwrap(), b"newer");
    }

    #[cfg(unix)]
    #[test]
    fn replace_keeps_the_access_of_the_file_it_replaces() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let bits = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o7777;
        let put = |p: &std::path::Path, text: &[u8]| ops::replace_vectored_file(p, "g", &[text], os::FILE_MODE).unwrap();
        for mode in [0o600, 0o755, 0o666] {
            let f = temp.path().join(format!("{mode:o}"));
            std::fs::write(&f, b"old").unwrap();
            std::fs::set_permissions(&f, std::fs::Permissions::from_mode(mode)).unwrap();
            put(&f, b"new");
            assert_eq!((bits(&f), std::fs::read(&f).unwrap()), (mode, b"new".to_vec()));
        }
        // A new file is subject to umask like a plain write
        let (plain, made) = (temp.path().join("plain"), temp.path().join("made"));
        std::fs::write(&plain, b"x").unwrap();
        put(&made, b"x");
        assert_eq!(bits(&made), bits(&plain));
    }

    #[cfg(unix)]
    #[test]
    fn a_replaced_file_that_loses_its_owner_is_not_opened_wider() {
        assert_eq!(ops::kept_mode(0o6750, true, true), 0o6750);
        assert_eq!(ops::kept_mode(0o6770, false, false), 0o700);
        assert_eq!(ops::kept_mode(0o664, true, false), 0o644);
    }

    #[cfg(unix)]
    #[test]
    fn replace_writes_through_a_symlink() {
        use std::os::unix::fs::symlink;
        let temp = tempfile::tempdir().unwrap();
        let base = temp.path();
        std::fs::create_dir(base.join("real")).unwrap();
        std::fs::write(base.join("real/a"), b"old").unwrap();
        symlink("real/a", base.join("to-a")).unwrap();
        symlink("real/b", base.join("to-b")).unwrap();
        for (link, target) in [("to-a", "real/a"), ("to-b", "real/b")] {
            ops::replace_vectored_file(&base.join(link), "g", &[b"new"], os::FILE_MODE).unwrap();
            assert!(std::fs::symlink_metadata(base.join(link)).unwrap().is_symlink());
            assert_eq!(std::fs::read(base.join(target)).unwrap(), b"new");
        }
        symlink("loop", base.join("loop")).unwrap();
        let e = ops::replace_vectored_file(&base.join("loop"), "g", &[b"x"], os::FILE_MODE).unwrap_err();
        assert_eq!(e.code, "ELOOP");
    }
}
