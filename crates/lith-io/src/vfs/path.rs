//! Path rules (as Node's `node:vfs`): `/` separated, case sensitive; relative paths start at the root, repeated `/` are merged, `.` removed, `..` folded
//! literally and stopping at the root (cannot leave it); NUL reports `E_INVALID_PATH`.

use super::VfsError;

/// Path → normalized relative path ("" is the root).
pub(crate) fn normalize(path: &str) -> Result<String, VfsError> {
    if path.contains('\0') {
        return Err(VfsError::new("E_INVALID_PATH", 0));
    }
    let mut out: Vec<&str> = Vec::new();
    for c in path.split('/') {
        match c {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            c => out.push(c),
        }
    }
    Ok(out.join("/"))
}

/// An entry name in an archive (or a read path of `lith:archive`): like [`normalize`], but any `..` gives None (not allowed in archives).
pub(crate) fn entry(name: &str) -> Option<String> {
    if name.split('/').any(|c| c == "..") {
        return None;
    }
    normalize(name).ok()
}

/// Parent directory and last component of a relative path ("a/b/c" → ("a/b", "c"), "c" → ("", "c")).
pub(crate) fn split_last(rel: &str) -> (&str, &str) {
    rel.rsplit_once('/').unwrap_or(("", rel))
}
