//! Windows: `%WINDIR%\Fonts` and per-user `%LOCALAPPDATA%\Microsoft\Windows\Fonts`; family tables are in chains.rs.
//! Normally fontique's DirectWrite enumeration is used; this is the fallback when DirectWrite is unavailable (Server Core, slim images), and for tests.

use super::{chains, scan_dirs, Discovery, FontProbe};

pub fn font_dirs(probe: &dyn FontProbe) -> Vec<String> {
    let windir = probe.env("WINDIR").or_else(|| probe.env("SystemRoot")).unwrap_or_else(|| r"C:\Windows".to_string());
    let mut dirs = vec![format!(r"{}\Fonts", windir.trim_end_matches('\\'))];
    if let Some(local) = probe.env("LOCALAPPDATA") {
        dirs.push(format!(r"{}\Microsoft\Windows\Fonts", local.trim_end_matches('\\')));
    }
    dirs
}

pub fn discover(probe: &dyn FontProbe) -> Discovery {
    let mut d = Discovery { files: scan_dirs(probe, &font_dirs(probe), '\\'), ..Discovery::default() };
    chains::apply(&mut d, &chains::WINDOWS);
    d
}
