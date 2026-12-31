//! Failures and directory entries of fs: plain Rust types. Across the boundary [`FsError::message`] is the whole message TS sees
//! (the text of Node's UVException / SystemError); `crates/lith/src/rt/fs.rs` turns it into an Error (a path containing NUL is a TypeError).

use crate::errno::errno_text;

/// fs failure: `code` is a POSIX error name (ENOENT…) or `E_INVALID_PATH` / `E_UNKNOWN` / `ERR_FS_EISDIR`; `errno` 0 means there is no OS
/// error number; `path` is the guest's path (empty for reads and writes of an open file); for two-path operations it is the source and `dest` the target.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FsError {
    pub code: &'static str,
    pub errno: i32,
    pub syscall: &'static str,
    pub path: String,
    pub dest: String,
}

impl FsError {
    /// Whether the error carries a path. Reads and writes of an open file do not; an empty path opens nothing (ENOENT) and carries `''`, as in Node.
    pub fn has_path(&self) -> bool {
        !self.path.is_empty() || self.code == "ENOENT"
    }

    /// The error of `path` where none was named.
    pub fn of(mut self, path: &str) -> Self {
        if self.path.is_empty() {
            self.path = path.to_owned();
        }
        self
    }

    /// The target of a two-path operation.
    pub fn to(mut self, dest: &str) -> Self {
        self.dest = dest.to_owned();
        self
    }

    /// The message TS sees, as in Node: `ENOENT: no such file or directory, open 'x'`.
    pub fn message(&self) -> String {
        let quoted = match (self.has_path(), self.dest.as_str()) {
            (false, _) => self.syscall.to_owned(),
            (true, "") => format!("{} '{}'", self.syscall, self.path),
            (true, dest) => format!("{} '{}' -> '{dest}'", self.syscall, self.path),
        };
        match self.code {
            "E_INVALID_PATH" => nul_path_message(&self.path),
            "E_UNKNOWN" => format!("UNKNOWN: unknown error, {quoted}"),
            "ENOTSUP" => format!("ENOTSUP: operation not supported, {quoted}"),
            "ERR_METHOD_NOT_IMPLEMENTED" => format!("The {} method is not implemented", self.syscall),
            // rm of a directory without recursive: the text of Node's SystemError
            "ERR_FS_EISDIR" => format!("Path is a directory: {} returned EISDIR (is a directory) {}", self.syscall, self.path),
            code => format!("{code}: {}, {quoted}", errno_text(code)),
        }
    }
}

impl std::fmt::Display for FsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}
impl std::error::Error for FsError {}

/// Type of a directory entry (Dirent isFile / isDirectory / isSymbolicLink; symlinks not followed).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum FileKind {
    File,
    Dir,
    Symlink,
    Other,
}

/// A directory entry (without `.` and `..`; non-UTF-8 names are converted lossily).
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct DirEntry {
    pub name: String,
    pub kind: FileKind,
}

/// Node's `util.inspect(path)`: chooses the quote (', then " if it contains ', then ` if it also contains "), escapes control characters; truncates above 128 code points with `...`.
fn inspect(s: &str) -> String {
    let q = if !s.contains('\'') {
        '\''
    } else if !s.contains('"') {
        '"'
    } else if !s.contains('`') && !s.contains("${") {
        '`'
    } else {
        '\''
    };
    let mut r = String::with_capacity(s.len() + 2);
    r.push(q);
    for c in s.chars() {
        match c {
            '\u{8}' => r.push_str("\\b"),
            '\t' => r.push_str("\\t"),
            '\n' => r.push_str("\\n"),
            '\u{c}' => r.push_str("\\f"),
            '\r' => r.push_str("\\r"),
            '\\' => r.push_str("\\\\"),
            _ if c == q => {
                r.push('\\');
                r.push(c);
            }
            _ if (c as u32) < 0x20 || c as u32 == 0x7f => r.push_str(&format!("\\x{:02X}", c as u32)),
            _ => r.push(c),
        }
    }
    r.push(q);
    r
}

fn nul_path_message(path: &str) -> String {
    let mut inspected = inspect(path);
    if let Some((cut, _)) = inspected.char_indices().nth(128) {
        inspected.truncate(cut);
        inspected.push_str("...");
    }
    format!("The argument 'path' must be a string, Uint8Array, or URL without null bytes. Received {inspected}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn e(code: &'static str, syscall: &'static str, path: &str) -> FsError {
        FsError { code, errno: 0, syscall, path: path.into(), dest: String::new() }
    }

    #[test]
    fn messages_follow_node() {
        assert_eq!(e("ENOENT", "open", "x/y").message(), "ENOENT: no such file or directory, open 'x/y'");
        assert_eq!(e("EISDIR", "read", "").message(), "EISDIR: illegal operation on a directory, read");
        assert_eq!(e("ENOENT", "rename", "a").to("b").message(), "ENOENT: no such file or directory, rename 'a' -> 'b'");
        assert_eq!(e("E_UNKNOWN", "open", "p").message(), "UNKNOWN: unknown error, open 'p'");
        assert_eq!(e("EWHAT", "open", "p").message(), "EWHAT: unknown error, open 'p'");
        assert_eq!(e("ERR_FS_EISDIR", "rm", "d").message(), "Path is a directory: rm returned EISDIR (is a directory) d");
        assert_eq!(e("ENOENT", "mkdir", "").message(), "ENOENT: no such file or directory, mkdir ''");
    }

    #[test]
    fn nul_paths_are_inspected_like_node() {
        let bad = e("E_INVALID_PATH", "open", "a\0b");
        assert_eq!(bad.code, "E_INVALID_PATH");
        let prefix = "The argument 'path' must be a string, Uint8Array, or URL without null bytes. Received ";
        assert_eq!(bad.message(), format!("{prefix}'a\\x00b'"));
        assert_eq!(e("E_INVALID_PATH", "open", "it's\0").message(), format!("{prefix}\"it's\\x00\""));
        assert_eq!(e("E_INVALID_PATH", "open", "'\"\0").message(), format!("{prefix}`'\"\\x00`"));
        assert_eq!(e("E_INVALID_PATH", "open", "'\"`\0").message(), format!("{prefix}'\\'\"`\\x00'"));
        assert_eq!(e("E_INVALID_PATH", "open", "\t\n\\\u{7f}\0").message(), format!("{prefix}'\\t\\n\\\\\\x7F\\x00'"));
        // 128 code points of the inspected string (with its opening quote), then "..."
        let long = format!("{}\0", "😀".repeat(200));
        assert_eq!(e("E_INVALID_PATH", "open", &long).message(), format!("{prefix}'{}...", "😀".repeat(127)));
    }
}
