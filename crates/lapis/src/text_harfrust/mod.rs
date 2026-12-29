//! Pure-Rust cross-platform text backend (feature `text-harfrust`): the same interface as the CoreText backend (platform/text.rs),
//! connected through crate::systext to ui::platform_text::Backend and the compositor's glyph rasterization.
//!
//! - Font discovery and fallback: fontique (fontconfig on Linux, dlopen'ed at run time; CoreText enumeration on macOS; DirectWrite on Windows);
//!   when it finds no font (containers without libfontconfig), and on Android, the data-side discovery in sysfont/ is used (fonts.conf / font directories / fonts.xml).
//!   Han fallback picks simplified / traditional / Hong Kong / Japanese / Korean glyphs by the app's CJK language or the system language.
//!   If a Linux generic or fallback family has a regional sibling, Han and common characters take the face of the UI language together. Named families and app fonts are kept first.
//!   Font id = one request (family, weight, italic, numeric features); face id = one piece of font data actually used (file + collection index + synthesized variation / emboldening / slant).
//! - Shaping: harfrust (the Rust port of HarfBuzz). Faces are picked per code point (emoji look for a color font first) and runs of one face are shaped together;
//!   results are spread back over UTF-16 code units: a cluster's width is on its first unit, several glyphs on one unit add widths and keep the first glyph id (as apple_text.rs).
//! - Metrics and raster: read-fonts model interfaces (line height from hhea / OS/2, glyf / CFF outlines, sbix / CBDT bitmaps); zeno fills outlines to 8-bit coverage.
//!   No hinting, no stroke emboldening (level unused; same as FreeType's default grayscale antialiasing on Linux). Color glyphs: COLRv0 / v1 drawn to RGBA by colr.rs,
//!   otherwise the nearest sbix / CBDT strike, scaled.
//! - Threads: one global Mutex (UI worker shapes, compositor rasterizes), taken per call.
#![forbid(unsafe_code)]

mod colr;
mod script;
pub mod sysfont;
/// Test fonts (in crate::testfont, also used by the CoreText font asset tests; re-exported here under this path).
#[doc(hidden)]
pub use crate::testfont;
#[cfg(test)]
mod tests;

use crate::systext::{Bitmap, Shaped};
use fontique::{Attributes, Blob, Collection, CollectionOptions, FallbackKey, FamilyId, FontStyle, FontWeight, FontWidth, GenericFamily, Language, QueryFamily, QueryFont, QueryStatus, Script, SourceCache, SourceKind};
use sysfont::{Discovery, FaceRef, FontProbe, Platform};
use read_fonts::model::glyph::bitmap::Pixels;
use read_fonts::model::glyph::outline::{DrawMemory, DrawOptions, PathSink};
use read_fonts::model::Font;
use read_fonts::types::GlyphId;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use parking_lot::Mutex;

const NONE: u32 = u32::MAX;
/// The width of a tab, in spaces.
const TAB_SPACES: f32 = 4.0;

static GLOBAL: Mutex<Option<Engine>> = Mutex::new(None);

/// The process-wide instance (system fonts by default, scanned on first use).
pub fn global<T>(f: impl FnOnce(&mut Engine) -> T) -> T {
    f(GLOBAL.lock().get_or_insert_with(Engine::system))
}

/// Replace it with a given font set before first use (tests: Engine::with_fonts, independent of the machine's fonts); false (unchanged) once used.
pub fn install(e: Engine) -> bool {
    let mut slot = GLOBAL.lock();
    if slot.is_some() { false } else { *slot = Some(e); true }
}

fn glyph_locale<'a>(app: &'a str, system: &'a str) -> &'a str {
    let primary = app.split('-').next().unwrap_or_default();
    let cjk = ["zh", "ja", "ko"].iter().any(|s| primary.eq_ignore_ascii_case(s));
    let valid = |part: &str| (1..=8).contains(&part.len()) && part.bytes().all(|b| b.is_ascii_alphanumeric());
    if cjk && app.split('-').all(valid) && Language::parse(app).is_ok() { app } else if matches!(system, "C" | "POSIX") { "" } else { system }
}

/// A language change only updates an engine already in use.
pub fn set_locale(tag: &str) {
    if let Some(e) = GLOBAL.lock().as_mut() { e.apply_language(tag); }
}

/// Platform font matching (Android AFontMatcher): asked only when neither the main face nor the fallback chain has a code point. Arguments are the requested fallback family (as in
/// [`Engine::font`]: empty = system UI font, "ui-monospace" = system monospace), weight, italic and code point; returns the font file and collection index.
pub type Matcher = Box<dyn Fn(&str, u32, bool, u32) -> Option<(PathBuf, u32)> + Send>;

/// Install platform font matching (when the host opens a window or the system language changes); faces already chosen as fallback are dropped and looked up again at the next layout.
pub fn set_matcher(m: Matcher) {
    global(|e| e.set_matcher(Some(m)));
}

/// The Han fallback key distinguishes languages; an explicit Hant also covers languages and regions not listed in the fallback table.
fn han_regions(locale: Option<&Language>, tag: &str) -> &'static [&'static str] {
    const SC: &[&str] = &["SC", "CN"];
    let Some(locale) = locale else { return SC };
    let han = Script::from_bytes(*b"Hani");
    let key = FallbackKey::new(han, Some(locale));
    let is = |s| key == FallbackKey::new(han, Language::parse(s).ok().as_ref());
    let mut parts = tag.split('-').skip(1);
    let hant = parts.next().is_some_and(|s| s.eq_ignore_ascii_case("Hant"));
    let hk = hant && parts.next().is_some_and(|s| s.eq_ignore_ascii_case("HK") || s.eq_ignore_ascii_case("MO"));
    if hk || is("zh-HK") || is("zh-MO") {
        &["HK", "HC", "TC", "TW"]
    } else if hant || is("zh-TW") {
        &["TC", "TW"]
    } else if is("ja") {
        &["JP"]
    } else if is("ko") {
        &["KR"]
    } else {
        SC
    }
}

struct Request {
    /// Requested family; an app font (font_data) uses a key that cannot collide with family names.
    family: String,
    /// Where characters missing from the main face are looked up: the same family; for app fonts the system UI font ("") or system monospace ("ui-monospace").
    fallback: String,
    weight: u32,
    italic: bool,
    numeric: u32,
    /// Main face (the one picked in the family by weight / italic).
    primary: u32,
    /// Family id of the main face; app font data given directly has no queried family.
    primary_family: Option<FamilyId>,
    /// A family named and found; other faces of the same family are kept too.
    explicit: Option<FamilyId>,
    /// Code point → face (including fallback results; NONE = no font has it, draw the main face's .notdef).
    map: HashMap<u32, u32>,
}

struct Face {
    font: Font,
    upem: f64,
    /// Synthetic italic (when the family has none): x += skew × y.
    skew: f64,
    /// Synthetic bold: emboldened horizontally after raster.
    embolden: bool,
    color: bool,
}

pub struct Engine {
    collection: Collection,
    cache: SourceCache,
    fonts: Vec<Request>,
    faces: Vec<Face>,
    face_ids: HashMap<(u64, u32, u32, bool), u32>,
    /// App font data: data address → Blob registered in the fontique collection (the same data registered once).
    blobs: HashMap<usize, Blob<u8>>,
    /// UI language used for fallback.
    locale: Option<Language>,
    /// Region suffixes of the UI language; an empty list keeps the platform's choice.
    regions: &'static [&'static str],
    /// Named families (sans-serif and aliases of Android fonts.xml etc.): looked up first by name.
    named: HashMap<String, Vec<FamilyId>>,
    /// Platform font matching ([`set_matcher`]) and the files it has given → face id (None = unreadable).
    matcher: Option<Matcher>,
    matched: HashMap<(PathBuf, u32), Option<u32>>,
}

impl Engine {
    /// System fonts: fontique's platform backend; when it finds none (Linux without libfontconfig, Windows without DirectWrite) and on Android, sysfont discovery.
    pub fn system() -> Engine {
        let probe = sysfont::OsProbe;
        let mut e = match Platform::host() {
            Some(Platform::Android) => Engine::discovered(&probe, Platform::Android),
            Some(p) => {
                let mut c = Collection::new(CollectionOptions { shared: false, system_fonts: true });
                if c.family_names().next().is_none() {
                    Engine::discovered(&probe, p)
                } else {
                    if p == Platform::Linux {
                        Engine::name_generics(&mut c, sysfont::LINUX_GENERICS);
                    }
                    Engine::with_collection(c)
                }
            }
            None => Engine::with_collection(Collection::new(CollectionOptions { shared: false, system_fonts: true })),
        };
        if Platform::host() != Some(Platform::Linux) {
            e.regions = &[];
        }
        e.apply_language(&lapis_host::language::system());
        e
    }

    fn apply_language(&mut self, system: &str) {
        let fallback = if matches!(system, "C" | "POSIX") { sysfont::locale_from_env(&sysfont::OsProbe) } else { None };
        self.set_locale(glyph_locale(&lapis_host::language::current(), fallback.as_deref().unwrap_or(system)));
    }

    /// When fonts.conf defines no generic families (a configuration listing only directories: containers, virtual displays), fontconfig answers sans-serif, serif and monospace with the same
    /// arbitrary font (the first in its list, often a serif): pick by the family table instead. If the three answers differ, the configuration has spoken and is followed.
    pub(crate) fn name_generics(c: &mut Collection, table: &[(GenericFamily, &[&str])]) {
        let first = |c: &mut Collection, g| c.generic_families(g).next();
        let sans = first(c, GenericFamily::SansSerif);
        if sans != first(c, GenericFamily::Serif) || sans != first(c, GenericFamily::Monospace) {
            return;
        }
        for (g, names) in table {
            let ids: Vec<FamilyId> = names.iter().filter_map(|n| c.family_id(n)).collect();
            if !ids.is_empty() {
                c.set_generic_families(*g, ids.into_iter());
            }
        }
    }

    /// Discover fonts by platform rules (tests inject a fake system root; see sysfont).
    pub fn discovered(probe: &dyn FontProbe, platform: Platform) -> Engine {
        Engine::from_discovery(&sysfont::discover(probe, platform))
    }

    /// Register discovery results in fontique: scan font files (reading only names and other metadata; data is mapped on use); candidate families present on the machine become generics and fallback chains, in order.
    pub fn from_discovery(d: &Discovery) -> Engine {
        let mut c = Collection::new(CollectionOptions { shared: false, system_fonts: false });
        c.load_fonts_from_paths(&d.files);
        let mut by_file: HashMap<(PathBuf, u32), FamilyId> = HashMap::new();
        let ids: Vec<FamilyId> = c.family_ids().collect();
        for id in ids {
            let Some(info) = c.family(id) else { continue };
            for f in info.fonts() {
                if let SourceKind::Path(p) = f.source().kind() {
                    by_file.entry((p.to_path_buf(), f.index())).or_insert(id);
                }
            }
        }
        let resolve = |c: &mut Collection, refs: &[FaceRef]| -> Vec<FamilyId> {
            let mut out: Vec<FamilyId> = Vec::new();
            for r in refs {
                let id = match r {
                    FaceRef::Family(name) => c.family_id(name),
                    FaceRef::File { path, index } => by_file.get(&(path.clone(), *index)).copied(),
                };
                if let Some(id) = id.filter(|id| !out.contains(id)) {
                    out.push(id);
                }
            }
            out
        };
        for (g, refs) in &d.generic {
            let ids = resolve(&mut c, refs);
            if !ids.is_empty() {
                c.set_generic_families(*g, ids.into_iter());
            }
        }
        // Without the UI font, try the default simplified Chinese family, then pick Sans by name, finally anything.
        for g in [GenericFamily::SansSerif, GenericFamily::SystemUi] {
            if c.generic_families(g).next().is_none() {
                if let Some(id) = d.regional_ui().find_map(|name| c.family_id(name)) {
                    c.set_generic_families(g, [id].into_iter());
                    continue;
                }
                let mut names: Vec<String> = c.family_names().map(str::to_string).collect();
                names.sort();
                let pick = names.iter().find(|n| n.contains("Sans") && !n.contains("Mono")).or(names.first()).cloned();
                if let Some(id) = pick.and_then(|n| c.family_id(&n)) {
                    c.set_generic_families(g, [id].into_iter());
                }
            }
        }
        for (script, locale, refs) in &d.fallback {
            let ids = resolve(&mut c, refs);
            if ids.is_empty() {
                continue;
            }
            let lang = locale.as_deref().and_then(|l| Language::parse(l).ok());
            c.set_fallbacks(FallbackKey::new(Script::from_bytes(*script), lang.as_ref()), ids.into_iter());
        }
        let mut named = HashMap::new();
        for (name, refs) in &d.named {
            let ids = resolve(&mut c, refs);
            if !ids.is_empty() {
                named.insert(name.clone(), ids);
            }
        }
        let mut e = Engine::with_collection(c);
        if d.regional_ui().next().is_none() {
            e.regions = &[];
        }
        e.named = named;
        e
    }

    /// UI language (BCP 47); an unrecognized tag means no language. On change the chosen fallbacks are dropped.
    pub fn set_locale(&mut self, tag: &str) {
        let l = Language::parse(tag).ok();
        if l != self.locale {
            if !self.regions.is_empty() {
                self.regions = han_regions(l.as_ref(), tag);
            }
            self.locale = l;
            for r in &mut self.fonts {
                r.map.clear();
            }
        }
    }

    /// Platform font matching (None = none). It picks by the system's language order, so earlier choices are dropped and looked up again.
    pub fn set_matcher(&mut self, m: Option<Matcher>) {
        self.matcher = m;
        for r in &mut self.fonts {
            r.map.clear();
        }
    }

    /// A face given by platform matching (each path and index is read once); None when it lacks the code point.
    fn matched_face(&mut self, family: &str, weight: u32, italic: bool, cp: u32) -> Option<u32> {
        let (path, index) = (self.matcher.as_ref()?)(family, weight, italic, cp)?;
        let face = match self.matched.get(&(path.clone(), index)) {
            Some(&f) => f,
            None => {
                let font = std::fs::read(&path).ok().and_then(|data| Font::new(read_fonts::model::Blob::from(Arc::new(data) as Arc<dyn AsRef<[u8]> + Send + Sync>), index));
                let f = font.filter(|font| font.units_per_em() > 0).map(|font| {
                    let (upem, color) = (font.units_per_em() as f64, is_color(&font));
                    self.faces.push(Face { font, upem, skew: 0.0, embolden: false, color });
                    self.faces.len() as u32 - 1
                });
                self.matched.insert((path, index), f);
                f
            }
        }?;
        self.covers(face, cp).then_some(face)
    }

    /// Use only the given font data (tests: independent of installed fonts). The first is sans-serif / system-ui, mono is monospace, the rest are fallbacks by script.
    pub fn with_fonts(sans: Vec<u8>, mono: Option<Vec<u8>>, fallbacks: &[(&[u8; 4], Vec<u8>)]) -> Engine {
        let mut c = Collection::new(CollectionOptions { shared: false, system_fonts: false });
        let reg = |c: &mut Collection, data: Vec<u8>| -> Vec<fontique::FamilyId> {
            c.register_fonts(Blob::new(Arc::new(data)), None).into_iter().map(|(id, _)| id).collect()
        };
        let sans = reg(&mut c, sans);
        c.set_generic_families(GenericFamily::SansSerif, sans.iter().copied());
        c.set_generic_families(GenericFamily::SystemUi, sans.iter().copied());
        if let Some(m) = mono {
            let mono = reg(&mut c, m);
            c.set_generic_families(GenericFamily::Monospace, mono.iter().copied());
        }
        for (script, data) in fallbacks {
            let ids = reg(&mut c, data.clone());
            c.set_fallbacks(FallbackKey::new(Script::from_bytes(**script), None), ids.iter().copied());
        }
        Engine::with_collection(c)
    }

    fn with_collection(collection: Collection) -> Engine {
        Engine { collection, cache: SourceCache::default(), fonts: Vec::new(), faces: Vec::new(), face_ids: HashMap::new(), blobs: HashMap::new(), locale: None, regions: han_regions(None, ""), named: HashMap::new(), matcher: None, matched: HashMap::new() }
    }

    fn families<'a>(&self, family: &'a str) -> Vec<QueryFamily<'a>> {
        match family {
            "" => vec![QueryFamily::Generic(GenericFamily::SystemUi), QueryFamily::Generic(GenericFamily::SansSerif)],
            // Without a system monospace font use the UI font: widths are uneven but text is visible (otherwise blank).
            "ui-monospace" => vec![QueryFamily::Generic(GenericFamily::UiMonospace), QueryFamily::Generic(GenericFamily::Monospace), QueryFamily::Generic(GenericFamily::SystemUi), QueryFamily::Generic(GenericFamily::SansSerif)],
            f => {
                let mut v: Vec<QueryFamily<'a>> = self.named.get(f).map(|ids| ids.iter().map(|&id| QueryFamily::Id(id)).collect()).unwrap_or_default();
                v.push(QueryFamily::Named(f));
                v.push(QueryFamily::Generic(GenericFamily::SansSerif));
                v
            }
        }
    }

    fn attributes(weight: u32, italic: bool) -> Attributes {
        Attributes::new(FontWidth::NORMAL, if italic { FontStyle::Italic } else { FontStyle::Normal }, FontWeight::new(weight as f32))
    }

    fn first_font<'a>(&mut self, families: impl IntoIterator<Item = QueryFamily<'a>>, weight: u32, italic: bool) -> Option<QueryFont> {
        let mut q = self.collection.query(&mut self.cache);
        q.set_families(families);
        q.set_attributes(Self::attributes(weight, italic));
        q.first_available_font()
    }

    /// Font id (from 1); 0 = no usable font. Empty family = system UI font, "ui-monospace" = system monospace.
    pub fn font(&mut self, family: &str, weight: u32, italic: bool, numeric: u32) -> u32 {
        if let Some(i) = self.fonts.iter().position(|r| r.family == family && r.weight == weight && r.italic == italic && r.numeric == numeric) {
            return i as u32 + 1;
        }
        let Some(found) = self.first_font(self.families(family), weight, italic) else { return 0 };
        let Some(primary) = self.face_of(&found, weight, italic) else { return 0 };
        let id = found.family.0;
        let explicit = match family {
            "" | "ui-monospace" => None,
            _ if self.named.get(family).is_some_and(|ids| ids.contains(&id)) => Some(id),
            _ => self.collection.family_id(family),
        };
        self.fonts.push(Request { family: family.to_string(), fallback: family.to_string(), weight, italic, numeric, primary, primary_family: Some(id), explicit, map: HashMap::new() });
        self.fonts.len() as u32
    }

    /// App font (called by crate::font_assets): face `index` in the file bytes (TTF / OTF / TTC; WOFF / WOFF2 already decompressed) →
    /// font id (from 1; 0 = unreadable). The data is registered in the fontique collection (so it is found by family name too); the main face is this face (already chosen by CSS matching),
    /// `wght` sets the weight axis of a variable font, `synth_italic` / `synth_bold` synthesize italic (14° shear) / bold (horizontal emboldening). Characters missing from the main face fall back to
    /// the system monospace font when `mono`, else the system UI font (the font id's `weight` / `italic` pick faces of fallback fonts).
    #[allow(clippy::too_many_arguments)]
    pub fn font_data(&mut self, data: &Arc<Vec<u8>>, index: u32, wght: Option<f32>, synth_italic: bool, synth_bold: bool, weight: u32, italic: bool, numeric: u32, mono: bool) -> u32 {
        let addr = Arc::as_ptr(data) as usize;
        let blob = match self.blobs.get(&addr) {
            Some(b) => b.clone(),
            None => {
                let blob = Blob::new(data.clone() as Arc<dyn AsRef<[u8]> + Send + Sync>);
                self.collection.register_fonts(blob.clone(), None);
                self.blobs.insert(addr, blob.clone());
                blob
            }
        };
        let family = format!("\u{1}data:{}:{index}:{}:{synth_italic}:{synth_bold}", blob.id(), wght.map_or(-1.0, f32::from));
        if let Some(i) = self.fonts.iter().position(|r| r.family == family && r.weight == weight && r.italic == italic && r.numeric == numeric) {
            return i as u32 + 1;
        }
        let key = (blob.id(), index, wght.map_or(u32::MAX, f32::to_bits) ^ u32::from(synth_bold) << 31, synth_italic);
        let primary = match self.face_ids.get(&key) {
            Some(&f) => f,
            None => {
                let Some(mut font) = Font::new(read_fonts::model::Blob::from(data.clone() as Arc<dyn AsRef<[u8]> + Send + Sync>), index) else { return 0 };
                if let Some(w) = wght {
                    font = font.instance_builder().variations([(read_fonts::types::Tag::new(b"wght"), w)]).build();
                }
                let upem = font.units_per_em() as f64;
                let color = is_color(&font);
                let skew = if synth_italic { 14f64.to_radians().tan() } else { 0.0 };
                self.faces.push(Face { font, upem, skew, embolden: synth_bold, color });
                let id = self.faces.len() as u32 - 1;
                self.face_ids.insert(key, id);
                id
            }
        };
        if self.faces[primary as usize].upem <= 0.0 {
            return 0;
        }
        let fallback = if mono { "ui-monospace" } else { "" };
        self.fonts.push(Request { family, fallback: fallback.to_string(), weight, italic, numeric, primary, primary_family: None, explicit: None, map: HashMap::new() });
        self.fonts.len() as u32
    }

    /// Query result → face id (the same data with the same synthesis is registered once).
    fn face_of(&mut self, q: &QueryFont, weight: u32, italic: bool) -> Option<u32> {
        let synth = q.synthesis.any();
        let key = (q.blob.id(), q.index, if synth { weight } else { 0 }, synth && italic);
        if let Some(&f) = self.face_ids.get(&key) {
            return Some(f);
        }
        let data: Arc<dyn AsRef<[u8]> + Send + Sync> = Arc::new(q.blob.clone());
        let mut font = Font::new(read_fonts::model::Blob::from(data), q.index)?;
        let vars = q.synthesis.variation_settings();
        if !vars.is_empty() {
            font = font.instance_builder().variations(vars.iter().copied()).build();
        }
        let upem = font.units_per_em() as f64;
        let color = is_color(&font);
        // Synthetic italic: the angle (degrees) fontique gives; about 14° as in browsers.
        let skew = q.synthesis.skew().map_or(0.0, |deg| (deg as f64).to_radians().tan());
        let face = Face { font, upem, skew, embolden: q.synthesis.embolden(), color };
        self.faces.push(face);
        let id = self.faces.len() as u32 - 1;
        self.face_ids.insert(key, id);
        Some(id)
    }

    fn covers(&self, face: u32, cp: u32) -> bool {
        self.faces[face as usize].font.charmap().map_unicode(cp).is_some()
    }

    /// When a generic or fallback hits a regional font, pick the face of the same series for the UI language that has this character; Han may also use that language's fallback font.
    fn sibling(&mut self, font: usize, id: FamilyId, cp: u32) -> Option<u32> {
        let (base, region) = self.collection.family_name(id)?.rsplit_once(' ')?;
        if !matches!(region, "SC" | "CN" | "TC" | "TW" | "HK" | "HC" | "JP" | "KR") || region == *self.regions.first()? {
            return None;
        }
        let base = base.to_owned();
        let (weight, italic) = (self.fonts[font].weight, self.fonts[font].italic);
        for tag in self.regions {
            let Some(sibling) = self.collection.family_id(&format!("{base} {tag}")) else { continue };
            if sibling == id {
                return None;
            }
            let found = self.first_font([QueryFamily::Id(sibling)], weight, italic);
            if let Some(f) = found.filter(|f| f.family.0 == sibling && f.charmap().and_then(|m| m.map(cp)).is_some()) {
                return self.face_of(&f, weight, italic);
            }
        }
        // The series has no face for this language installed (common when only one monospace CJK is): full-width characters are equally wide, so use that language's fallback font.
        let script = script::script_of(cp).filter(|s| s == b"Hani")?;
        let hit = {
            let mut q = self.collection.query(&mut self.cache);
            q.set_families(std::iter::empty::<QueryFamily>());
            q.set_attributes(Self::attributes(weight, italic));
            q.set_fallbacks(FallbackKey::new(Script::from_bytes(script), self.locale.as_ref()));
            let mut hit = None;
            q.matches_with(|f| {
                if f.charmap().and_then(|m| m.map(cp)).is_none() {
                    return QueryStatus::Continue;
                }
                hit = Some(f.clone());
                QueryStatus::Stop
            });
            hit?
        };
        let (_, region) = self.collection.family_name(hit.family.0)?.rsplit_once(' ')?;
        if !self.regions.contains(&region) {
            return None;
        }
        self.face_of(&hit, weight, italic)
    }

    /// Main face → family list → script fallback → platform matching (emoji look for emoji families first).
    /// Han and common characters take the regional face of the UI language in generics and fallbacks; a named or app main face keeps characters it has.
    fn face_for(&mut self, font: usize, cp: u32, selector: bool) -> u32 {
        // U+FE0F makes an emoji of a character that is text by itself, cached apart from that text form.
        let asked = selector && !script::is_emoji(cp);
        let key = if asked { cp | 1 << 31 } else { cp };
        if let Some(&f) = self.fonts[font].map.get(&key) {
            return f;
        }
        let primary = self.fonts[font].primary;
        let emoji = asked || script::is_emoji(cp);
        let script = script::script_of(cp);
        let (f, family_id) = if !emoji && self.covers(primary, cp) {
            (primary, self.fonts[font].primary_family)
        } else {
            let (weight, italic) = (self.fonts[font].weight, self.fonts[font].italic);
            let family = self.fonts[font].fallback.clone();
            let found = {
                let mut fams = self.families(&family);
                if emoji {
                    fams.insert(0, QueryFamily::Generic(GenericFamily::Emoji));
                }
                // Common characters such as curly quotes and dashes also use the Han fallback when the main font lacks them.
                let key = script.or((!self.regions.is_empty()).then_some(*b"Hani")).map(|s| FallbackKey::new(Script::from_bytes(s), self.locale.as_ref()));
                let mut q = self.collection.query(&mut self.cache);
                q.set_families(fams);
                q.set_attributes(Self::attributes(weight, italic));
                if let Some(key) = key {
                    q.set_fallbacks(key);
                }
                let mut hit = None;
                q.matches_with(|f| {
                    if f.charmap().and_then(|m| m.map(cp)).is_some() {
                        hit = Some(f.clone());
                        QueryStatus::Stop
                    } else {
                        QueryStatus::Continue
                    }
                });
                hit
            };
            match found.and_then(|q| self.face_of(&q, weight, italic).map(|f| (f, q.family.0))) {
                Some((f, id)) => (f, Some(id)),
                None => match self.matched_face(&family, weight, italic, cp) {
                    Some(f) => (f, None),
                    None if self.covers(primary, cp) => (primary, None),
                    None => (NONE, None),
                },
            }
        };
        let f = if !emoji && !self.regions.is_empty() && family_id != self.fonts[font].explicit && (script.is_none() || script == Some(*b"Hani")) {
            family_id.and_then(|id| self.sibling(font, id, cp)).unwrap_or(f)
        } else {
            f
        };
        self.fonts[font].map.insert(key, f);
        f
    }

    /// UTF-16 shaping (as lith_text_shape): width < 0 means a wrong font id.
    pub fn shape(&mut self, font: u32, size: f64, units: &[u16]) -> Shaped {
        let n = units.len();
        let mut out = Shaped { width: 0.0, adv: vec![0.0; n], glyph: vec![NONE; n], face: vec![NONE; n] };
        if font == 0 || font as usize > self.fonts.len() {
            out.width = -1.0;
            return out;
        }
        let fi = font as usize - 1;
        let primary = self.fonts[fi].primary;
        // Code points with their UTF-16 indices; lone surrogates count as U+FFFD.
        let mut cps: Vec<(u32, u32)> = Vec::with_capacity(n);
        let mut i = 0;
        while i < n {
            let u = units[i] as u32;
            if (0xd800..0xdc00).contains(&u) && i + 1 < n && (0xdc00..0xe000).contains(&(units[i + 1] as u32)) {
                cps.push((0x10000 + ((u - 0xd800) << 10) + (units[i + 1] as u32 - 0xdc00), i as u32));
                i += 2;
            } else {
                // A tab has no glyph: it is shown as blank.
                cps.push((match u { 0xd800..0xe000 => 0xfffd, 9 => 0x20, _ => u }, i as u32));
                i += 1;
            }
        }
        // Pick faces per code point; combining marks join the previous character.
        let mut faces = Vec::with_capacity(cps.len());
        for (k, &(cp, _)) in cps.iter().enumerate() {
            let f = if k > 0 && script::extends(cp) && faces[k - 1] != NONE && (self.covers(faces[k - 1], cp) || cp == 0x200d || (0xfe00..=0xfe0f).contains(&cp)) {
                faces[k - 1]
            } else {
                self.face_for(fi, cp, cps.get(k + 1).is_some_and(|&(next, _)| next == 0xfe0f))
            };
            faces.push(f);
        }
        let numeric = self.fonts[fi].numeric;
        let features: Vec<harfrust::Feature> = match numeric {
            1 => Some(*b"tnum"),
            2 => Some(*b"pnum"),
            3 => Some(*b"lnum"),
            4 => Some(*b"onum"),
            5 => Some(*b"zero"),
            _ => None,
        }
        .map(|t| harfrust::Feature::new(harfrust::Tag::new(&t), 1, ..))
        .into_iter()
        .collect();
        let mut start = 0;
        while start < cps.len() {
            let mut end = start + 1;
            // One face and one writing system: the shaper takes its rules and direction from one of them.
            let mut writing = script::run_script(cps[start].0);
            while end < cps.len() && faces[end] == faces[start] {
                let next = script::run_script(cps[end].0);
                if writing.is_some() && next.is_some() && next != writing {
                    break;
                }
                writing = writing.or(next);
                end += 1;
            }
            // A character no font has: .notdef of the main face (a box).
            let fid = if faces[start] == NONE { primary } else { faces[start] };
            self.shape_run(fid, size, &cps[start..end], &features, &mut out);
            start = end;
        }
        for (adv, _) in out.adv.iter_mut().zip(units).filter(|(_, u)| **u == 9) { *adv *= TAB_SPACES; }
        out.width = out.adv.iter().map(|&a| a as f64).sum();
        out
    }

    fn shape_run(&self, fid: u32, size: f64, run: &[(u32, u32)], features: &[harfrust::Feature], out: &mut Shaped) {
        let face = &self.faces[fid as usize];
        let sf = harfrust::ShaperFont::new(&face.font);
        let mut buf = harfrust::Buffer::new();
        for &(cp, at) in run {
            buf.push(cp, at);
        }
        buf.set_cluster_level(harfrust::ClusterLevel::MonotoneCharacters);
        buf.guess_segment_properties();
        let k = size / face.upem;
        if harfrust::shape(&sf, &mut buf, harfrust::ShapeOptions::new().features(features)).is_err() {
            // Cannot shape (broken font): .notdef width per code point.
            for &(_, at) in run {
                out.adv[at as usize] = (face.font.glyph_metrics().h_advance(GlyphId::new(0)) as f64 * k) as f32;
                out.glyph[at as usize] = 0;
                out.face[at as usize] = fid;
            }
            return;
        }
        for (info, pos) in buf.glyph_infos().iter().zip(buf.glyph_positions()) {
            let u = info.cluster as usize;
            if u >= out.adv.len() {
                continue;
            }
            out.adv[u] += (pos.x_advance as f64 * k) as f32;
            if out.glyph[u] == NONE {
                out.glyph[u] = info.glyph_id;
                out.face[u] = fid;
            }
        }
    }

    /// [ascent, descent, leading] (points, descent positive): hhea (OS/2 typo when the font asks).
    pub fn metrics(&mut self, font: u32, size: f64) -> Option<[f64; 3]> {
        let r = self.fonts.get((font as usize).checked_sub(1)?)?;
        let face = &self.faces[r.primary as usize];
        let m = face.font.metrics();
        let line = if m.use_typo_metrics { m.typo_line.or(m.hhea_line) } else { m.hhea_line.or(m.typo_line) }?;
        let k = size / face.upem;
        Some([line.ascender.to_f64() * k, -line.descender.to_f64() * k, line.line_gap.to_f64() * k])
    }

    pub fn face_is_color(&mut self, face: u32) -> bool {
        self.faces.get(face as usize).is_some_and(|f| f.color)
    }

    /// Mono glyph (as lith_text_raster2): 8-bit coverage, device pixels. level (stroke emboldening) is unused.
    pub fn raster(&mut self, face: u32, glyph: u32, size: f64, scale: f64, sub: u32, level: u32) -> Option<Bitmap> {
        let _ = level;
        let f = self.faces.get(face as usize)?;
        let scale = if scale > 0.0 { scale } else { 1.0 };
        let ppem = size * scale;
        let empty = || Some(Bitmap { w: 0, h: 0, left: 0, top: 0, px: Vec::new() });
        let outlines = f.font.outline_glyphs();
        let Some(outline) = outlines.get(GlyphId::new(glyph)) else { return empty() };
        let mut sink = Sink { cmds: Vec::new(), skew: f.skew, shift: (sub & 3) as f64 / 4.0 };
        if outline.draw(&DrawOptions::new().with_ppem(Some(ppem as f32)), DrawMemory::Scratch, &mut sink).is_err() || sink.cmds.is_empty() {
            return empty();
        }
        let (mut px, p) = zeno::Mask::new(&sink.cmds[..]).render();
        let (mut w, h) = (p.width as i32, p.height as i32);
        if w <= 0 || h <= 0 {
            return empty();
        }
        if f.embolden {
            // Synthetic bold: horizontal max dilation (as bold_offset of the embedded font: size / 24, at least 1 pixel).
            let d = ((ppem / 24.0 + 0.5).floor() as i32).max(1);
            let nw = w + d;
            let mut out = vec![0u8; (nw * h) as usize];
            for y in 0..h {
                for x in 0..nw {
                    let mut v = 0u8;
                    for k in 0..=d {
                        let sx = x - k;
                        if (0..w).contains(&sx) {
                            v = v.max(px[(y * w + sx) as usize]);
                        }
                    }
                    out[(y * nw + x) as usize] = v;
                }
            }
            px = out;
            w = nw;
        }
        Some(Bitmap { w, h, left: p.left, top: -p.top, px })
    }

    /// Color glyph: COLRv0 / v1 (colr.rs), otherwise the best sbix / CBDT strike scaled to size × scale; premultiplied RGBA8.
    /// A non-color glyph in a COLR font (e.g. digits of an emoji font) is drawn as an opaque black outline.
    pub fn raster_color(&mut self, face: u32, glyph: u32, size: f64, scale: f64) -> Option<Bitmap> {
        let f = self.faces.get(face as usize)?;
        let scale = if scale > 0.0 { scale } else { 1.0 };
        let ppem = size * scale;
        if let Some(b) = colr::raster(&f.font, glyph, ppem, f.upem) {
            return Some(b);
        }
        let strikes = f.font.bitmap_strikes();
        let empty = Some(Bitmap { w: 0, h: 0, left: 0, top: 0, px: Vec::new() });
        let Some(bg) = strikes.select_bitmap(GlyphId::new(glyph), Some(ppem as f32)) else {
            if f.font.color_glyphs().is_empty() {
                return empty;
            }
            let b = self.raster(face, glyph, size, scale, 0, 0)?;
            let px = b.px.iter().flat_map(|&a| [0, 0, 0, a]).collect();
            return Some(Bitmap { px, ..b });
        };
        let (sw, sh, src) = match bg.pixels() {
            Pixels::Png(data) => {
                let Ok(d) = crate::image::decode(data) else { return empty };
                // 0xAABBGGRR (premultiplied) → R G B A
                (d.width as i32, d.height as i32, d.pixels.iter().flat_map(|p| p.to_le_bytes()).collect::<Vec<u8>>())
            }
            Pixels::Bgra(b) => (b.width() as i32, b.height() as i32, b.data().as_chunks::<4>().0.iter().flat_map(|p| [p[2], p[1], p[0], p[3]]).collect()),
            Pixels::Mask(_) => return empty,
        };
        if sw <= 0 || sh <= 0 || src.len() < (sw * sh * 4) as usize {
            return empty;
        }
        let k = ppem / f.upem;
        let e = bg.extents();
        let left = ((bg.x_bearing() as f64 + e.x_bearing as f64) * k).round() as i32;
        let top = ((bg.y_bearing() as f64 + e.y_bearing as f64) * k).round() as i32;
        let w = ((e.width as f64 * k).round() as i32).max(1);
        let h = ((e.height as f64 * k).round() as i32).max(1);
        Some(Bitmap { w, h, left, top, px: resample(&src, sw, sh, w, h) })
    }
}

/// A color font: has COLR, or sbix / CBDT strikes.
fn is_color(font: &Font) -> bool {
    let strikes = font.bitmap_strikes();
    !font.color_glyphs().is_empty() || (!strikes.is_empty() && matches!(strikes.source(), Some(read_fonts::model::glyph::bitmap::BitmapSource::Sbix | read_fonts::model::glyph::bitmap::BitmapSource::Cbdt)))
}

/// Area-average scaling of premultiplied RGBA (scaling down, each target pixel averages the source pixels it covers; scaling up is nearest neighbor).
fn resample(src: &[u8], sw: i32, sh: i32, w: i32, h: i32) -> Vec<u8> {
    let mut out = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        let y0 = (y as i64 * sh as i64 / h as i64) as i32;
        let y1 = (((y + 1) as i64 * sh as i64 / h as i64) as i32).max(y0 + 1).min(sh);
        for x in 0..w {
            let x0 = (x as i64 * sw as i64 / w as i64) as i32;
            let x1 = (((x + 1) as i64 * sw as i64 / w as i64) as i32).max(x0 + 1).min(sw);
            let mut acc = [0u32; 4];
            for sy in y0..y1 {
                for sx in x0..x1 {
                    let at = ((sy * sw + sx) * 4) as usize;
                    for c in 0..4 {
                        acc[c] += src[at + c] as u32;
                    }
                }
            }
            let n = ((y1 - y0) * (x1 - x0)) as u32;
            let at = ((y * w + x) * 4) as usize;
            for c in 0..4 {
                out[at + c] = ((acc[c] + n / 2) / n) as u8;
            }
        }
    }
    out
}

/// Outline → zeno path: y flipped down, synthetic italic shear, subpixel step added to x.
struct Sink {
    cmds: Vec<zeno::Command>,
    skew: f64,
    shift: f64,
}

impl Sink {
    fn pt(&self, x: f32, y: f32) -> zeno::Point {
        zeno::Point::new((x as f64 + self.skew * y as f64 + self.shift) as f32, -y)
    }
}

impl PathSink for Sink {
    fn move_to(&mut self, x: f32, y: f32) {
        let p = self.pt(x, y);
        self.cmds.push(zeno::Command::MoveTo(p));
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let p = self.pt(x, y);
        self.cmds.push(zeno::Command::LineTo(p));
    }
    fn quad_to(&mut self, cx0: f32, cy0: f32, x: f32, y: f32) {
        let (c, p) = (self.pt(cx0, cy0), self.pt(x, y));
        self.cmds.push(zeno::Command::QuadTo(c, p));
    }
    fn curve_to(&mut self, cx0: f32, cy0: f32, cx1: f32, cy1: f32, x: f32, y: f32) {
        let (c0, c1, p) = (self.pt(cx0, cy0), self.pt(cx1, cy1), self.pt(x, y));
        self.cmds.push(zeno::Command::CurveTo(c0, c1, p));
    }
    fn close(&mut self) {
        self.cmds.push(zeno::Command::Close);
    }
}
