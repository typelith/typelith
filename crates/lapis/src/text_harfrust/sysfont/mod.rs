//! System font discovery and script / language fallback chains for Linux, Windows and Android.
//!
//! fontique's system backends are still preferred (Linux via fontconfig, dlopen'ed at run time; Windows via DirectWrite enumeration); this is a data-side layer:
//! - Linux: when fontique finds no font (desktop-less containers without libfontconfig), scan font files by `<dir>` / `<include>` of fonts.conf and the XDG directories;
//! - Windows: scan `%WINDIR%\Fonts` and the user font directory when DirectWrite is unavailable;
//! - Android: read `/system/etc/font_fallback.xml` (API 35+) or `fonts.xml`; named families (sans-serif etc.), `lang` fallback chains and TTC
//!   `index` follow it (fontique's Android backend ignores them). The NDK `AFontMatcher` belongs to the Android kernel; only the data-side chains are here.
//!
//! All platform probing goes through [`FontProbe`] (environment, reading text, listing directories, probe path → real path used for loading), so tests inject a fake system root.
//! The result is a [`Discovery`]: font files to scan, generic families and fallback chains (family name or "file + collection index"), registered in fontique by text_harfrust::Engine.
#![forbid(unsafe_code)]

mod android;
mod chains;
mod linux;
mod windows;
pub mod xml;

use fontique::GenericFamily;
use std::path::PathBuf;

/// Linux generic family table (also used when the system configuration defines no generics).
pub(crate) const LINUX_GENERICS: &[(GenericFamily, &[&str])] = chains::LINUX.generic;

/// Target platform of the probe (decides which configuration and family table are used).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Platform {
    Linux,
    Windows,
    Android,
}

impl Platform {
    /// The platform of this build; None for others (Apple, wasm: CoreText has its own enumeration and fallback).
    pub fn host() -> Option<Platform> {
        if cfg!(target_os = "android") {
            Some(Platform::Android)
        } else if cfg!(target_os = "windows") {
            Some(Platform::Windows)
        } else if cfg!(any(target_os = "linux", target_os = "freebsd")) {
            Some(Platform::Linux)
        } else {
            None
        }
    }
}

/// Platform probing: paths are written as on the probed system (`/usr/share/fonts` on Linux / Android, `C:\Windows\Fonts` on Windows).
pub trait FontProbe {
    /// Environment variable
    fn env(&self, key: &str) -> Option<String>;
    /// Read a text file (configuration).
    fn read_text(&self, path: &str) -> Option<String>;
    /// List a directory: (name, is directory); empty if unreadable.
    fn list(&self, path: &str) -> Vec<(String, bool)>;
    /// Probe path → the real path opened when loading a font (identity on a real system; under the fake root in tests).
    fn real_path(&self, path: &str) -> PathBuf;
}

/// This machine: std::env and std::fs.
pub struct OsProbe;

impl FontProbe for OsProbe {
    fn env(&self, key: &str) -> Option<String> {
        std::env::var(key).ok().filter(|v| !v.is_empty())
    }
    fn read_text(&self, path: &str) -> Option<String> {
        std::fs::read_to_string(path).ok()
    }
    fn list(&self, path: &str) -> Vec<(String, bool)> {
        let Ok(rd) = std::fs::read_dir(path) else { return Vec::new() };
        rd.filter_map(|e| {
            let e = e.ok()?;
            // Follow symlinks (distributions often link font directories elsewhere).
            let dir = std::fs::metadata(e.path()).ok()?.is_dir();
            Some((e.file_name().into_string().ok()?, dir))
        })
        .collect()
    }
    fn real_path(&self, path: &str) -> PathBuf {
        PathBuf::from(path)
    }
}

/// One item of a fallback chain.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FaceRef {
    /// By family name (the name in the font's name table).
    Family(String),
    /// A specific face: real path + index in a collection (TTC) (how Android fonts.xml writes it).
    File { path: PathBuf, index: u32 },
}

/// Result of discovery.
#[derive(Default, Debug)]
pub struct Discovery {
    /// Font files to scan (real paths, deduplicated, sorted).
    pub files: Vec<PathBuf>,
    /// Generic family → candidates (by priority).
    pub generic: Vec<(GenericFamily, Vec<FaceRef>)>,
    /// (script, language) → candidates (by priority). Language is BCP 47 (fontique's FallbackKey normalization: zh-CN is the Han default; zh-TW / zh-HK / ja / ko each have one).
    pub fallback: Vec<([u8; 4], Option<String>, Vec<FaceRef>)>,
    /// Named families (Android `<family name>` and `<alias>`): name → candidates; looked up first by name.
    pub named: Vec<(String, Vec<FaceRef>)>,
}

impl Discovery {
    /// Linux simplified Chinese candidates of the default Han chain. Android picks faces by file index, and Windows has its own family table.
    pub(super) fn regional_ui(&self) -> impl Iterator<Item = &str> {
        self.chain(b"Hani", None).unwrap_or_default().iter().filter_map(|r| match r {
            FaceRef::Family(name) if chains::LINUX.sc.contains(&name.as_str()) => Some(name.as_str()),
            _ => None,
        })
    }

    fn push_fallback(&mut self, script: [u8; 4], locale: Option<&str>, refs: Vec<FaceRef>) {
        if refs.is_empty() {
            return;
        }
        match self.fallback.iter_mut().find(|(s, l, _)| *s == script && l.as_deref() == locale) {
            Some((_, _, v)) => {
                for r in refs {
                    if !v.contains(&r) {
                        v.push(r);
                    }
                }
            }
            None => self.fallback.push((script, locale.map(str::to_string), refs)),
        }
    }

    fn push_generic(&mut self, g: GenericFamily, refs: Vec<FaceRef>) {
        match self.generic.iter_mut().find(|(k, _)| *k == g) {
            Some((_, v)) => {
                for r in refs {
                    if !v.contains(&r) {
                        v.push(r);
                    }
                }
            }
            None => self.generic.push((g, refs)),
        }
    }

    /// Candidates of one key (tests and diagnostics).
    pub fn chain(&self, script: &[u8; 4], locale: Option<&str>) -> Option<&[FaceRef]> {
        self.fallback.iter().find(|(s, l, _)| s == script && l.as_deref() == locale).map(|(_, _, v)| v.as_slice())
    }
}

/// Font file extensions.
fn is_font_file(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    [".ttf", ".otf", ".ttc", ".otc"].iter().any(|e| lower.ends_with(e))
}

/// Collect font files in a directory recursively (depth-limited against directory loops); sep is the probed system's path separator.
fn collect_fonts(probe: &dyn FontProbe, dir: &str, sep: char, depth: u32, out: &mut Vec<String>) {
    if depth > 8 {
        return;
    }
    let mut entries = probe.list(dir);
    entries.sort();
    for (name, is_dir) in entries {
        if name.starts_with('.') {
            continue;
        }
        let path = if dir.ends_with(sep) { format!("{dir}{name}") } else { format!("{dir}{sep}{name}") };
        if is_dir {
            collect_fonts(probe, &path, sep, depth + 1, out);
        } else if is_font_file(&name) {
            out.push(path);
        }
    }
}

/// Scan a set of directories → real paths (deduplicated, sorted by probe path, independent of listing order).
fn scan_dirs(probe: &dyn FontProbe, dirs: &[String], sep: char) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for d in dirs {
        collect_fonts(probe, d, sep, 0, &mut found);
    }
    found.sort();
    found.dedup();
    found.iter().map(|p| probe.real_path(p)).collect()
}

/// Discover one platform's system fonts (reads configuration and directories only, opens no font file).
pub fn discover(probe: &dyn FontProbe, platform: Platform) -> Discovery {
    match platform {
        Platform::Linux => linux::discover(probe),
        Platform::Windows => windows::discover(probe),
        Platform::Android => android::discover(probe),
    }
}

/// UI language (BCP 47): POSIX LC_ALL / LC_MESSAGES / LANG (`zh_TW.UTF-8@x` → `zh-TW`); C / POSIX do not count.
/// On Windows and Android the host reads it from the system and sets it; no guessing here.
pub fn locale_from_env(probe: &dyn FontProbe) -> Option<String> {
    ["LC_ALL", "LC_MESSAGES", "LANG"].iter().find_map(|k| posix_locale(&probe.env(k)?))
}

/// `zh_CN.UTF-8@euro` → `zh-CN`
pub fn posix_locale(v: &str) -> Option<String> {
    let base = v.split(['.', '@']).next()?.trim();
    if base.is_empty() || base == "C" || base == "POSIX" {
        return None;
    }
    Some(base.replace('_', "-"))
}

#[cfg(test)]
mod tests;
