//! Per-session cache directory. Static URIs are resolved by lith_core::assets.
use std::path::{Path, PathBuf};

#[derive(Default)]
pub struct Assets {
    cache_dir: Option<PathBuf>,
    #[cfg(feature = "rt")]
    pub(crate) decoders: crate::image::workers::Decoders,
}

impl Assets {
    /// Use `dir` (`run({ cacheDir })`; relative to the current directory).
    pub fn set_cache_dir(&mut self, dir: impl Into<PathBuf>) {
        self.cache_dir = Some(dir.into());
    }
    /// Back to the default (when the host stops: the next `run` without options uses the default).
    pub fn reset(&mut self) {
        *self = Assets::default();
    }
    /// The cache directory (the default when none was given; not created).
    pub fn cache_dir(&mut self) -> &Path {
        self.cache_dir.get_or_insert_with(default_cache_dir)
    }
}

/// Application id (one level of the cache directory): the executable name without extension, keeping letters, digits and `.-_`, others become `_`.
pub fn app_id(exe: Option<&Path>) -> String {
    let stem = exe.and_then(Path::file_stem).and_then(|s| s.to_str()).unwrap_or("");
    let id: String = stem.chars().map(|c| if c.is_ascii_alphanumeric() || "._-".contains(c) { c } else { '_' }).collect();
    if id.is_empty() || id.chars().all(|c| c == '.') {
        "lith-app".into()
    } else {
        id
    }
}

/// Default cache directory: `<system cache dir>/<app id>/lith-assets`. System cache dir: `~/Library/Caches` on macOS, `%LOCALAPPDATA%` on Windows,
/// elsewhere `$XDG_CACHE_HOME`, or `~/.cache`; the system temp directory when none is available.
pub fn default_cache_dir() -> PathBuf {
    let exe = std::env::current_exe().ok();
    cache_dir_for(&app_id(exe.as_deref()), |k| std::env::var_os(k))
}

/// The computation of [`default_cache_dir`] (environment variables come from `env`, for testing).
pub fn cache_dir_for(id: &str, env: impl Fn(&str) -> Option<std::ffi::OsString>) -> PathBuf {
    let set = |k: &str| env(k).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = if cfg!(target_os = "macos") {
        set("HOME").map(|h| h.join("Library").join("Caches"))
    } else if cfg!(windows) {
        set("LOCALAPPDATA")
    } else {
        set("XDG_CACHE_HOME").or_else(|| set("HOME").map(|h| h.join(".cache")))
    };
    base.unwrap_or_else(std::env::temp_dir).join(id).join("lith-assets")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    #[test]
    fn default_cache_dir_per_platform() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |k: &str| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| OsString::from(v))
        };
        let got = cache_dir_for("demo", env(&[("HOME", "/home/u"), ("XDG_CACHE_HOME", "/xdg"), ("LOCALAPPDATA", "C:/L")]));
        if cfg!(target_os = "macos") {
            assert_eq!(got, PathBuf::from("/home/u/Library/Caches/demo/lith-assets"));
        } else if cfg!(windows) {
            assert_eq!(got, PathBuf::from("C:/L").join("demo").join("lith-assets"));
        } else {
            assert_eq!(got, PathBuf::from("/xdg/demo/lith-assets"));
            assert_eq!(cache_dir_for("demo", env(&[("HOME", "/home/u")])), PathBuf::from("/home/u/.cache/demo/lith-assets"));
        }
        assert_eq!(cache_dir_for("demo", env(&[])), std::env::temp_dir().join("demo").join("lith-assets"));
        assert_eq!(app_id(Some(Path::new("/x/my app.exe"))), "my_app");
        assert_eq!(app_id(None), "lith-app");
        let mut a = Assets::default();
        a.set_cache_dir("/tmp/explicit");
        assert_eq!(a.cache_dir(), Path::new("/tmp/explicit"));
    }
}
