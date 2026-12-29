//! Windows loader for canonical addon paths.
use std::path::Path;
use windows_sys::Win32::System::LibraryLoader::{
    LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
};

pub(super) unsafe fn open(path: &Path) -> Result<libloading::Library, libloading::Error> {
    // Canonical paths allow loading sibling DLLs without searching PATH or CWD.
    let flags = LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS;
    libloading::os::windows::Library::load_with_flags(path, flags).map(Into::into)
}

/// Move the drive or UNC authority into the URL before percent-encoding the path.
pub(super) fn url_path(path: &Path, url: &mut String) -> String {
    let path = path.to_string_lossy().replace('\\', "/");
    if let Some(unc) = path.strip_prefix("//?/UNC/").or_else(|| path.strip_prefix("//").filter(|p| !p.starts_with("?/"))) {
        return unc.to_owned();
    }
    let local = path.strip_prefix("//?/").unwrap_or(&path);
    url.push('/');
    if local.as_bytes().get(1) == Some(&b':') {
        url.push_str(&local[..2]);
        return local[2..].to_owned();
    }
    local.to_owned()
}
