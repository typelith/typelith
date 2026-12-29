//! Linux: `<dir>` / `<include>` of fonts.conf (fontconfig's own configuration, without libfontconfig) plus the standard XDG font directories; family tables are in chains.rs.
//! Used only when fontique's fontconfig backend finds no font (desktop-less containers often lack libfontconfig.so but still have fonts under /usr/share/fonts).

use super::{chains, scan_dirs, xml, Discovery, FontProbe};

/// fontconfig's `~/` and `prefix="xdg"` (`<dir>` relative to XDG_DATA_HOME, `<include>` to XDG_CONFIG_HOME) / `prefix="relative"`.
fn expand(probe: &dyn FontProbe, el: &xml::Element, base_dir: &str) -> Option<String> {
    let t = el.text.trim();
    if t.is_empty() {
        return None;
    }
    let home = probe.env("HOME");
    let p = match el.attr("prefix") {
        Some("xdg") if el.name == "include" => {
            let config = probe.env("XDG_CONFIG_HOME").or_else(|| home.as_ref().map(|h| format!("{h}/.config")))?;
            format!("{config}/{t}")
        }
        Some("xdg") => {
            let data = probe.env("XDG_DATA_HOME").or_else(|| home.as_ref().map(|h| format!("{h}/.local/share")))?;
            format!("{data}/{t}")
        }
        Some("relative") if !t.starts_with('/') => format!("{base_dir}/{t}"),
        _ => match t.strip_prefix("~/") {
            Some(rest) => format!("{}/{rest}", home?),
            None if t == "~" => home?,
            None => t.to_string(),
        },
    };
    Some(p)
}

/// Read one configuration (and what it includes), collecting `<dir>`; depth limits include nesting.
fn read_conf(probe: &dyn FontProbe, path: &str, depth: u32, dirs: &mut Vec<String>) {
    if depth > 4 {
        return;
    }
    let base_dir = path.rsplit_once('/').map_or("/", |(d, _)| if d.is_empty() { "/" } else { d }).to_string();
    let Some(root) = probe.read_text(path).and_then(|s| xml::parse(&s)) else {
        // Maybe a directory (conf.d): read its *.conf sorted by name (fontconfig's rule).
        let mut files: Vec<String> = probe.list(path).into_iter().filter(|(n, d)| !d && n.ends_with(".conf")).map(|(n, _)| n).collect();
        files.sort();
        for f in files {
            read_conf(probe, &format!("{path}/{f}"), depth + 1, dirs);
        }
        return;
    };
    if root.name != "fontconfig" {
        return;
    }
    for el in &root.children {
        match el.name.as_str() {
            "dir" => {
                if let Some(d) = expand(probe, el, &base_dir) {
                    dirs.push(d);
                }
            }
            "include" => {
                if let Some(p) = expand(probe, el, &base_dir) {
                    let p = if p.starts_with('/') { p } else { format!("{base_dir}/{p}") };
                    read_conf(probe, &p, depth + 1, dirs);
                }
            }
            _ => {}
        }
    }
}

/// Directories to scan: those in fonts.conf plus the standard XDG locations (fonts are found even if the configuration cannot be read).
pub fn font_dirs(probe: &dyn FontProbe) -> Vec<String> {
    let mut dirs = Vec::new();
    let conf = probe.env("FONTCONFIG_FILE").unwrap_or_else(|| "/etc/fonts/fonts.conf".to_string());
    let conf = if conf.starts_with('/') { conf } else { format!("{}/{conf}", probe.env("FONTCONFIG_PATH").unwrap_or_else(|| "/etc/fonts".into())) };
    read_conf(probe, &conf, 0, &mut dirs);
    let home = probe.env("HOME");
    let data_home = probe.env("XDG_DATA_HOME").or_else(|| home.as_ref().map(|h| format!("{h}/.local/share")));
    if let Some(d) = data_home {
        dirs.push(format!("{d}/fonts"));
    }
    if let Some(h) = &home {
        dirs.push(format!("{h}/.fonts"));
    }
    let data_dirs = probe.env("XDG_DATA_DIRS").unwrap_or_else(|| "/usr/local/share:/usr/share".into());
    for d in data_dirs.split(':').filter(|d| !d.is_empty()) {
        dirs.push(format!("{}/fonts", d.trim_end_matches('/')));
    }
    let mut seen = Vec::new();
    dirs.retain(|d| {
        let d = d.trim_end_matches('/').to_string();
        if seen.contains(&d) {
            false
        } else {
            seen.push(d);
            true
        }
    });
    dirs
}

pub fn discover(probe: &dyn FontProbe) -> Discovery {
    let mut d = Discovery { files: scan_dirs(probe, &font_dirs(probe), '/'), ..Discovery::default() };
    chains::apply(&mut d, &chains::LINUX);
    d
}
