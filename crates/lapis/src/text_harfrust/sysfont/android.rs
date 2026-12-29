//! Android: `$ANDROID_ROOT/etc/font_fallback.xml` (API 35+) or `fonts.xml` (API 21+) with `$ANDROID_ROOT/fonts`.
//!
//! - `<family name="sans-serif">`: a named family (and `<alias name to>`; aliases with weight are a quirk of the old API and are ignored),
//!   sans-serif / serif / monospace / cursive are also the corresponding generic families;
//! - `<family lang="…">`: the fallback chain, in document order; `index` is the index in a TTC (one Noto Sans CJK file has four faces: ja / ko / zh-Hans / zh-Hant);
//!   `fallbackFor="serif"` faces are for serif only and skipped here; `und-Zsye` is emoji.
//! The five Han keys (default, zh-TW, zh-HK / zh-MO, ja, ko) list the faces of their language first, then the other CJK faces (as chains.rs).

use super::{scan_dirs, xml, Discovery, FaceRef, FontProbe};
use fontique::GenericFamily;

/// One item of `lang` → fontique fallback keys.
fn lang_keys(lang: &str) -> Vec<([u8; 4], Option<&'static str>)> {
    if let Some(s) = lang.strip_prefix("und-") {
        let b = s.as_bytes();
        return if b.len() == 4 { vec![([b[0], b[1], b[2], b[3]], None)] } else { Vec::new() };
    }
    let mut parts = lang.split('-');
    let language = parts.next().unwrap_or("").to_ascii_lowercase();
    let (mut script, mut region) = (None, None);
    for p in parts {
        if p.len() == 4 && script.is_none() {
            script = Some(p.to_ascii_lowercase());
        } else if p.len() == 2 {
            region = Some(p.to_ascii_uppercase());
        }
    }
    match (language.as_str(), script.as_deref(), region.as_deref()) {
        ("zh", Some("bopo"), _) => vec![(*b"Bopo", None)],
        ("zh", _, Some("HK" | "MO")) => vec![(*b"Hani", Some("zh-HK")), (*b"Hani", Some("zh-MO"))],
        ("zh", Some("hant"), _) | ("zh", _, Some("TW")) => vec![(*b"Hani", Some("zh-TW")), (*b"Bopo", None)],
        ("zh", _, Some("SG")) => vec![(*b"Hani", Some("zh-SG"))],
        ("zh", _, _) => vec![(*b"Hani", None), (*b"Hani", Some("zh-SG"))],
        ("ja", _, _) => vec![(*b"Hani", Some("ja")), (*b"Hira", None), (*b"Kana", None)],
        ("ko", _, _) => vec![(*b"Hani", Some("ko")), (*b"Hang", None)],
        (_, Some(s), _) => {
            let b = s.as_bytes();
            vec![([b[0].to_ascii_uppercase(), b[1], b[2], b[3]], None)]
        }
        _ => Vec::new(),
    }
}

fn is_cjk(script: &[u8; 4]) -> bool {
    matches!(script, b"Hani" | b"Hira" | b"Kana" | b"Hang" | b"Bopo")
}

pub fn discover(probe: &dyn FontProbe) -> Discovery {
    let root = probe.env("ANDROID_ROOT").unwrap_or_else(|| "/system".to_string());
    let root = root.trim_end_matches('/');
    let fonts_dir = format!("{root}/fonts");
    let mut d = Discovery { files: scan_dirs(probe, &[fonts_dir.clone(), "/product/fonts".to_string()], '/'), ..Discovery::default() };
    let Some(doc) = ["font_fallback.xml", "fonts.xml"].iter().find_map(|f| xml::parse(&probe.read_text(&format!("{root}/etc/{f}"))?)) else {
        return d;
    };
    if doc.name != "familyset" {
        return d;
    }
    let file_ref = |font: &xml::Element| -> Option<FaceRef> {
        if font.attr("fallbackFor").is_some() || font.text.is_empty() {
            return None;
        }
        let index = font.attr("index").and_then(|i| i.parse().ok()).unwrap_or(0);
        let path = if font.text.starts_with('/') { font.text.clone() } else { format!("{fonts_dir}/{}", font.text) };
        Some(FaceRef::File { path: probe.real_path(&path), index })
    };
    let mut cjk_all: Vec<FaceRef> = Vec::new();
    for el in &doc.children {
        match el.name.as_str() {
            "family" => {
                let refs: Vec<FaceRef> = el.kids("font").filter_map(file_ref).collect();
                if refs.is_empty() {
                    continue;
                }
                if let Some(name) = el.attr("name") {
                    let generics: &[GenericFamily] = match name {
                        "sans-serif" => &[GenericFamily::SansSerif, GenericFamily::SystemUi],
                        "serif" => &[GenericFamily::Serif],
                        "monospace" => &[GenericFamily::Monospace, GenericFamily::UiMonospace],
                        "cursive" => &[GenericFamily::Cursive],
                        _ => &[],
                    };
                    for g in generics {
                        d.push_generic(*g, refs.clone());
                    }
                    d.named.push((name.to_string(), refs));
                } else if let Some(langs) = el.attr("lang") {
                    for lang in langs.split([',', ' ']).filter(|l| !l.is_empty()) {
                        if lang == "und-Zsye" {
                            d.push_generic(GenericFamily::Emoji, refs.clone());
                        }
                        for (script, locale) in lang_keys(lang) {
                            if is_cjk(&script) {
                                for r in &refs {
                                    if !cjk_all.contains(r) {
                                        cjk_all.push(r.clone());
                                    }
                                }
                            }
                            d.push_fallback(script, locale, refs.clone());
                        }
                    }
                }
            }
            "alias" => {
                let (Some(name), Some(to)) = (el.attr("name"), el.attr("to")) else { continue };
                if el.attr("weight").is_some() {
                    continue;
                }
                if let Some(refs) = d.named.iter().find(|(n, _)| n == to).map(|(_, r)| r.clone()) {
                    d.named.push((name.to_string(), refs));
                }
            }
            _ => {}
        }
    }
    // Each CJK key: the faces of its language, then the other CJK faces (document order).
    for (script, _, chain) in d.fallback.iter_mut() {
        if is_cjk(script) {
            for r in &cjk_all {
                if !chain.contains(r) {
                    chain.push(r.clone());
                }
            }
        }
    }
    d
}
