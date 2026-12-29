//! App-provided fonts.
//!
//! - **Registration**: the theme's `fonts: { sans: [inter, interItalic], mono: [mono], brand: [x] }` (lapis-compiler reads family,
//!   weight (a range for variable fonts), italic and width of each face at build time) is handed to the host by the style module at startup (`registerFontFamilies`) and recorded here by font family id (fontFamily of style records:
//!   0 sans, 1 mono, 2.. other names of the theme). Unregistered ids use system fonts.
//! - **Matching**: CSS Fonts 4 §5.2: width first, then slope (italic → oblique → normal), then weight (between 400 and 500 go up to 500 first, then down,
//!   then up; < 400 goes down first; > 500 goes up first). A variable font whose range contains the wanted value matches exactly and sets the weight axis to it. Italic is synthesized without an italic face; bold is synthesized when ≥ 600 is wanted
//!   and the chosen face is < 600 (as browsers do).
//! - **Reading**: bytes are read from the static URI when a family is first used (during layout on the UI worker); WOFF2 (brotli) and WOFF (zlib)
//!   are decompressed here (pure Rust: wuff + lith_io::inflate), and results are cached in memory by path, never written to disk.
//! - **Loading**: decompressed bytes go to the text backend (crate::systext::font_data): CoreText uses `CTFontManagerCreateFontDescriptorsFromData` (no disk write,
//!   no global install), harfrust registers them in a fontique collection. Characters missing from the main face still fall back to system fonts (CJK, emoji).
//! - **Failure**: unreadable file, not a font, decompression failure or backend rejection: said once on stderr, and this request uses the system font (never blank).
//!
//! The reference renderer (embedded lith-sans / lith-mono, the test baseline) does not use these fonts: its metrics and glyphs do not depend on what the app ships.
#![forbid(unsafe_code)]

use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use parking_lot::Mutex;

/// Slope of a face (ITALIC / OBLIQUE bits of OS/2 fsSelection).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slope {
    Normal,
    Italic,
    Oblique,
}

/// One face of a family (metadata read at build time, one item of FontAsset.faces).
#[derive(Clone, Debug, PartialEq)]
pub struct Face {
    /// Static URI
    pub path: String,
    /// Index in a TTC (0 for other formats).
    pub index: u32,
    /// Weight [min, max] (equal for a static font; the wght axis range for a variable one).
    pub weight: [f32; 2],
    pub slope: Slope,
    /// Width [min, max] (percent, 100 = normal; OS/2 usWidthClass or the wdth axis).
    pub stretch: [f32; 2],
}

/// One family: faces (in declared order), and whether characters missing from the main face fall back to the system monospace font (mono) or the system UI font.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct Family {
    pub faces: Vec<Face>,
    pub mono: bool,
}

/// Result of matching: which face, the weight axis of a variable font, italic / bold to synthesize.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Choice {
    pub face: usize,
    pub wght: Option<f32>,
    pub synth_italic: bool,
    pub synth_bold: bool,
}

/// The value in the range nearest to `want` (itself when the range contains it).
fn nearest(range: [f32; 2], want: f32) -> f32 {
    want.clamp(range[0].min(range[1]), range[0].max(range[1]))
}

/// Weight rank (smaller is better): the font-weight rule of CSS Fonts 4 §5.2 step 4.
fn weight_rank(range: [f32; 2], want: f32) -> (u8, f32) {
    let v = nearest(range, want);
    if v == want {
        return (0, 0.0);
    }
    if (400.0..=500.0).contains(&want) {
        if v > want && v <= 500.0 {
            (1, v - want)
        } else if v < want {
            (2, want - v)
        } else {
            (3, v - want)
        }
    } else if want < 400.0 {
        if v < want {
            (1, want - v)
        } else {
            (2, v - want)
        }
    } else if v > want {
        (1, v - want)
    } else {
        (2, want - v)
    }
}

/// Width rank: at ≤ 100% narrower first, at > 100% wider first.
fn stretch_rank(range: [f32; 2], want: f32) -> (u8, f32) {
    let v = nearest(range, want);
    if v == want {
        (0, 0.0)
    } else if (want <= 100.0) == (v < want) {
        (1, (want - v).abs())
    } else {
        (2, (want - v).abs())
    }
}

/// Slope rank: italic wanted: italic → oblique → normal; upright wanted: normal → oblique → italic.
fn slope_rank(slope: Slope, italic: bool) -> (u8, f32) {
    let r = match (slope, italic) {
        (Slope::Italic, true) | (Slope::Normal, false) => 0,
        (Slope::Oblique, _) => 1,
        _ => 2,
    };
    (r, 0.0)
}

/// Keep the candidates with the smallest `rank`.
fn keep_best(cands: &mut Vec<usize>, rank: impl Fn(usize) -> (u8, f32)) {
    let best = cands.iter().map(|&i| rank(i)).min_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    if let Some(best) = best {
        cands.retain(|&i| rank(i) == best);
    }
}

/// CSS-like matching (module doc): `weight` 100..900, `stretch` percent. Among equally good faces the first declared wins. None without faces.
pub fn choose(faces: &[Face], weight: f32, italic: bool, stretch: f32) -> Option<Choice> {
    let mut cands: Vec<usize> = (0..faces.len()).collect();
    keep_best(&mut cands, |i| stretch_rank(faces[i].stretch, stretch));
    keep_best(&mut cands, |i| slope_rank(faces[i].slope, italic));
    keep_best(&mut cands, |i| weight_rank(faces[i].weight, weight));
    let &face = cands.first()?;
    let f = &faces[face];
    let w = nearest(f.weight, weight);
    Some(Choice {
        face,
        wght: (f.weight[0] != f.weight[1]).then_some(w),
        synth_italic: italic && f.slope == Slope::Normal,
        synth_bold: weight >= 600.0 && w < 600.0,
    })
}

/// Font file bytes → an sfnt the backend reads (TTF / OTF / TTC as is; WOFF2 decompressed with wuff, WOFF's zlib with lith_io::inflate).
pub fn decode(bytes: &[u8]) -> Result<Vec<u8>, String> {
    match bytes.get(..4) {
        Some(b"wOF2") => wuff::decompress_woff2(bytes).map_err(|e| format!("cannot decompress the WOFF2 font ({e:?})")),
        Some(b"wOFF") => wuff::decompress_woff1_with_custom_z(bytes, &mut |data, len| {
            lith_io::inflate::zlib(data, len).map_err(|e| Box::new(e) as Box<dyn std::error::Error>)
        })
        .map_err(|e| format!("cannot decompress the WOFF font ({e:?})")),
        Some([0, 1, 0, 0]) | Some(b"OTTO") | Some(b"true") | Some(b"ttcf") => Ok(bytes.to_vec()),
        _ => Err("not a TrueType / OpenType / WOFF / WOFF2 font".into()),
    }
}

/// Parse a registration (JSON from the style module): `[{ "id": family id, "mono": bool, "faces": [{ "path", "index", "weight": [a, b], "style":
/// "normal" | "italic" | "oblique", "stretch": [a, b] }] }]`
pub fn parse_families(text: &str) -> Result<Vec<(u32, Family)>, String> {
    let v: Value = serde_json::from_str(text).map_err(|e| e.to_string())?;
    let list = v.as_array().ok_or("font families: expected an array")?;
    let mut out = Vec::new();
    for fam in list {
        let id = fam.get("id").and_then(Value::as_f64).filter(|n| (0.0..64.0).contains(n) && n.fract() == 0.0).ok_or("font families: id must be an integer 0..63")? as u32;
        let mono = fam.get("mono").and_then(Value::as_bool).unwrap_or(false);
        let mut faces = Vec::new();
        for f in fam.get("faces").and_then(Value::as_array).ok_or("font families: faces must be an array")? {
            let path = f.get("path").and_then(Value::as_str).ok_or("font families: a face needs a path")?.to_string();
            let pair = |key: &str, default: f32| -> Result<[f32; 2], String> {
                match f.get(key) {
                    None => Ok([default, default]),
                    Some(Value::Number(n)) => {
                        let n = n.as_f64().ok_or("number")? as f32;
                        Ok([n, n])
                    }
                    Some(v) => match v.as_array().map(Vec::as_slice) {
                        Some([a, b]) => Ok([a.as_f64().ok_or("number")? as f32, b.as_f64().ok_or("number")? as f32]),
                        _ => Err(format!("font families: {key} of {path} must be a number or [min, max]")),
                    },
                }
            };
            let slope = match f.get("style").and_then(Value::as_str).unwrap_or("normal") {
                "normal" => Slope::Normal,
                "italic" => Slope::Italic,
                "oblique" => Slope::Oblique,
                s => return Err(format!("font families: unknown style {s:?} of {path}")),
            };
            let index = f.get("index").and_then(Value::as_f64).unwrap_or(0.0) as u32;
            faces.push(Face { index, weight: pair("weight", 400.0)?, slope, stretch: pair("stretch", 100.0)?, path });
        }
        out.push((id, Family { faces, mono }));
    }
    Ok(out)
}

#[derive(Default)]
struct Registry {
    families: HashMap<u32, Family>,
    /// Static URI → decompressed bytes (None: unreadable, already reported).
    data: HashMap<String, Option<Arc<Vec<u8>>>>,
    /// (family id, weight, italic, numeric features) → backend font id (None: use the system font).
    fonts: HashMap<(u32, u32, bool, u32), Option<u32>>,
}

/// Bumped whenever a family or its bytes change: shape caches keyed by face (ui::platform_text) start over.
static EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn epoch() -> u64 {
    EPOCH.load(std::sync::atomic::Ordering::Acquire)
}

/// Text shaped before may get other fonts now.
#[cfg_attr(not(all(target_os = "android", feature = "text-harfrust")), allow(dead_code))]
pub(crate) fn changed() {
    EPOCH.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
}

fn registry() -> parking_lot::MutexGuard<'static, Registry> {
    static REG: OnceLock<Mutex<Registry>> = OnceLock::new();
    REG.get_or_init(Default::default).lock()
}

/// Register (or replace) a family.
pub fn define(id: u32, family: Family) {
    let mut r = registry();
    r.fonts.retain(|k, _| k.0 != id);
    r.families.insert(id, family);
    EPOCH.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
}

/// Register a memory-backed font for a host-supplied family.
pub fn register_bytes(uri: &str, bytes: &[u8]) -> Result<(), String> {
    let data = decode(bytes)?;
    let mut r = registry();
    r.data.insert(uri.to_owned(), Some(Arc::new(data)));
    r.fonts.clear();
    EPOCH.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    Ok(())
}

/// Whether this family id has an app-provided font.
pub fn has(id: u32) -> bool {
    registry().families.get(&id).is_some_and(|f| !f.faces.is_empty())
}

/// Characters missing from the main face fall back to the system monospace font.
pub fn is_mono(id: u32) -> bool {
    registry().families.get(&id).is_some_and(|f| f.mono)
}

/// Backend font id of family `id` at `weight`, `italic`, `numeric`; None when not registered or unreadable (already reported on stderr): use the system font.
#[cfg(lapis_text)]
pub fn font(id: u32, weight: u32, italic: bool, numeric: u32) -> Option<u32> {
    let mut r = registry();
    let key = (id, weight, italic, numeric);
    if let Some(&hit) = r.fonts.get(&key) {
        return hit;
    }
    let family = r.families.get(&id)?.clone();
    let got = (|| {
        let choice = choose(&family.faces, weight as f32, italic, 100.0)?;
        let face = &family.faces[choice.face];
        let data = load(&mut r, &face.path)?;
        let f = crate::systext::font_data(&data, face.index, choice.wght, choice.synth_italic, choice.synth_bold, weight, italic, numeric, family.mono);
        if f == 0 {
            eprintln!("lapis: the text backend ({}) cannot use the font {} (face {}); using the system font", crate::systext::name(), face.path, face.index);
            return None;
        }
        Some(f)
    })();
    r.fonts.insert(key, got);
    got
}

/// Read and decompress `path` (cached by path; failure reported once).
#[cfg(lapis_text)]
fn load(r: &mut Registry, path: &str) -> Option<Arc<Vec<u8>>> {
    if let Some(hit) = r.data.get(path) {
        return hit.clone();
    }
    let got = match lith_core::assets::read(path, 1.0, false) {
        Ok(bytes) => decode(&bytes).map(Arc::new),
        Err(e) => Err(e.to_string()),
    };
    let got = match got {
        Ok(d) => Some(d),
        Err(e) => {
            eprintln!("lapis: the font {path} cannot be used ({e}); using the system font");
            None
        }
    };
    r.data.insert(path.to_string(), got.clone());
    got
}

#[cfg(test)]
mod tests;
