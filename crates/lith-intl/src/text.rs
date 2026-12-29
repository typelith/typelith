//! Collator, ListFormat, DisplayNames, Segmenter, case mapping and the language tag operations of Intl.Locale (ICU4X).
//! Options are read and validated on the TS side per ECMA-402 (packages/std/src/intl/text.ts); this receives resolved values.
use crate::parts::Parts;
use crate::{locale, Intl, LocaleInfo};
use icu::casemap::CaseMapper;
use icu::collator::options::{AlternateHandling, CaseLevel, CollatorOptions, Strength};
use icu::collator::{Collator, CollatorPreferences};
use icu::list::options::{ListFormatterOptions, ListLength};
use icu::list::ListFormatter;
use icu::locale::extensions::unicode::{Key, Value};
use icu::locale::names::{
    DisplayNamesPreferences, LanguageDisplay, LanguageIdentifierDisplayName, LanguageIdentifierDisplayNameOptions,
    RegionDisplayName, ScriptDisplayName,
};
use icu::locale::preferences::extensions::unicode::keywords::{CollationCaseFirst, CollationNumericOrdering};
use icu::locale::subtags::{Language, Region, Script};
use icu::locale::{LanguageIdentifier, Locale};
use icu::normalizer::{ComposingNormalizer, DecomposingNormalizer};
use icu::segmenter::options::{SentenceBreakOptions, WordBreakOptions};
use icu::segmenter::{GraphemeClusterSegmenter, SentenceSegmenter, WordSegmenter};
use writeable::Writeable;

// ---- Collator -----------------------------------------------------------------------------------------------

pub struct CollatorFmt {
    pub locale: LocaleInfo,
    collator: Collator,
}

impl CollatorFmt {
    /// `usage` sort / search; `sensitivity` base / accent / case / variant; `case_first` upper / lower / false / "" (the language default)
    pub fn new(
        intl: &Intl,
        locale: LocaleInfo,
        usage: &str,
        sensitivity: &str,
        ignore_punctuation: bool,
        numeric: impl Into<Option<bool>>,
        case_first: &str,
    ) -> Result<Self, String> {
        // usage "search" is the root collation: ICU4C resolves <lang>-u-co-search to the root collation (plus the few languages whose CLDR
        // has a search tailoring, e.g. de), never to the language's "standard" tailoring (zh pinyin order, ar script order). icu_collator_data
        // 2.4 ships no "search" data at all, and ICU4X falls back to the standard tailoring when it is missing, so load the root locale's
        // data. Only the tailoring source changes: the collation preferences (-u-kn, -u-kf) still come from the requested locale.
        let mut prefs = CollatorPreferences::from(&locale.locale);
        if usage == "search" {
            let mut root = CollatorPreferences::from(&Locale::UNKNOWN);
            root.case_first = prefs.case_first;
            root.numeric_ordering = prefs.numeric_ordering;
            prefs = root;
        }
        if let Some(numeric) = numeric.into() {
            prefs.numeric_ordering = Some(if numeric { CollationNumericOrdering::True } else { CollationNumericOrdering::False });
        }
        prefs.case_first = match case_first {
            "upper" => Some(CollationCaseFirst::Upper),
            "lower" => Some(CollationCaseFirst::Lower),
            "false" => Some(CollationCaseFirst::False),
            _ => prefs.case_first,
        };
        let mut options = CollatorOptions::default();
        let (strength, case_level) = match sensitivity {
            "base" => (Strength::Primary, CaseLevel::Off),
            "accent" => (Strength::Secondary, CaseLevel::Off),
            "case" => (Strength::Primary, CaseLevel::On),
            _ => (Strength::Tertiary, CaseLevel::Off),
        };
        options.strength = Some(strength);
        options.case_level = Some(case_level);
        options.alternate_handling = Some(if ignore_punctuation { AlternateHandling::Shifted } else { AlternateHandling::NonIgnorable });
        let collator = Collator::try_new_unstable(&intl.provider(), prefs, options).map_err(|e| format!("Intl.Collator: {e}"))?;
        Ok(CollatorFmt { locale, collator })
    }

    pub fn compare(&self, a: &str, b: &str) -> i32 {
        self.collator.as_borrowed().compare(a, b) as i32
    }
    /// Compares UTF-16 directly (TS string code units, not through UTF-8). ICU4X treats lone surrogates as U+FFFD: when equal, order by the code units
    pub fn compare_utf16(&self, a: &[u16], b: &[u16]) -> i32 {
        let lone = |s| char::decode_utf16(<[u16]>::iter(s).copied()).filter_map(|c| c.err().map(|e| e.unpaired_surrogate()));
        // by code units, unless both hold the same surrogates: canonical equivalents then stay equal
        let tie = || if lone(a).eq(lone(b)) { std::cmp::Ordering::Equal } else { a.cmp(b) };
        self.collator.as_borrowed().compare_utf16(a, b).then_with(tie) as i32
    }
}

// ---- ListFormat ---------------------------------------------------------------------------------------------

pub struct ListFmt {
    pub locale: LocaleInfo,
    formatter: ListFormatter,
}

impl ListFmt {
    /// `kind` conjunction / disjunction / unit; `style` long / short / narrow
    pub fn new(intl: &Intl, locale: LocaleInfo, kind: &str, style: &str) -> Result<Self, String> {
        let prefs = (&locale.locale).into();
        let options = ListFormatterOptions::default().with_length(match style {
            "short" => ListLength::Short,
            "narrow" => ListLength::Narrow,
            _ => ListLength::Wide,
        });
        let p = &intl.provider();
        let formatter = match kind {
            "disjunction" => ListFormatter::try_new_or_unstable(p, prefs, options),
            "unit" => ListFormatter::try_new_unit_unstable(p, prefs, options),
            _ => ListFormatter::try_new_and_unstable(p, prefs, options),
        }
        .map_err(|e| format!("Intl.ListFormat: {e}"))?;
        Ok(ListFmt { locale, formatter })
    }

    pub fn format(&self, items: &[String], parts: bool) -> Parts {
        fn kind(p: &writeable::Part) -> Option<&'static str> {
            if *p == icu::list::parts::ELEMENT {
                Some("element")
            } else if *p == icu::list::parts::LITERAL {
                Some("literal")
            } else {
                None
            }
        }
        let mut out = Parts::new(parts);
        let w = self.formatter.format(items.iter().map(String::as_str));
        if !parts {
            out.write(&w, kind);
            return out;
        }
        // Patterns without a separator (zh unit lists) emit adjacent elements with nothing in between: the part writer merges equal
        // neighbours, but each element is its own part (empty elements have no part, as in V8). Split a merged run back by item.
        let mut raw: Vec<(&'static str, String)> = Vec::new();
        crate::parts::collect(&w, kind, |ty, s| raw.push((ty, s.to_owned())));
        let mut next = 0;
        for (ty, s) in raw {
            if ty != "element" {
                out.push(ty, &s);
                continue;
            }
            let mut rest = s.as_str();
            while !rest.is_empty() {
                while next < items.len() && items[next].is_empty() {
                    next += 1;
                }
                match items.get(next).filter(|i| rest.starts_with(i.as_str())) {
                    Some(item) => {
                        out.push_distinct("element", item);
                        rest = &rest[item.len()..];
                        next += 1;
                    }
                    None => {
                        out.push_distinct("element", rest);
                        break;
                    }
                }
            }
        }
        out
    }
}

// ---- Case mapping -------------------------------------------------------------------------------------------

/// String#toLocaleUpperCase / toLocaleLowerCase: `lang` is the requested language tag (only the language subtag matters: tr, az, lt, el have special rules)
pub fn case_map(intl: &Intl, s: &[u16], lang: &str, upper: bool) -> Result<Vec<u16>, String> {
    let mapper = CaseMapper::try_new_unstable(&intl.provider()).map_err(|e| format!("Intl: {e}"))?;
    let id = locale::parse(lang).map(|l| LanguageIdentifier::from(l.id.language)).unwrap_or(LanguageIdentifier::UNKNOWN);
    let m = mapper.as_borrowed();
    Ok(between_lone_surrogates(s, |piece, out| {
        let text = String::from_utf16_lossy(piece); // no lone surrogate in a piece
        let mapped = if upper { m.uppercase_to_string(&text, &id) } else { m.lowercase_to_string(&text, &id) };
        out.extend(mapped.encode_utf16());
    }))
}

// ---- DisplayNames -------------------------------------------------------------------------------------------

/// Invalid code or locale tag error.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InvalidTag;

/// Invalid code (`usa`, `en_US`): Err; not in the data: Ok(None)
pub fn display_name(intl: &Intl, locale: &LocaleInfo, kind: &str, code: &str, style: &str, standard: bool) -> Result<Option<String>, InvalidTag> {
    let prefs = DisplayNamesPreferences::from(&locale.locale);
    let p = &intl.provider();
    let short = style != "long";
    let s = match kind {
        "region" => {
            let r = Region::try_from_str(code).map_err(|_| InvalidTag)?;
            let n = if short { RegionDisplayName::try_new_short_light_unstable(p, prefs, r) } else { RegionDisplayName::try_new_light_unstable(p, prefs, r) };
            n.ok().map(|n| n.as_borrowed().write_to_string().into_owned())
        }
        "script" => {
            let sc = Script::try_from_str(code).map_err(|_| InvalidTag)?;
            // few scripts have a short name, and the pack holds no other "heavy" data to fall back on
            let short_name = short.then(|| ScriptDisplayName::try_new_short_heavy_unstable(p, prefs, sc).ok()).flatten();
            let n = short_name.map_or_else(|| ScriptDisplayName::try_new_light_unstable(p, prefs, sc), Ok);
            n.ok().map(|n| n.as_borrowed().write_to_string().into_owned())
        }
        "language" => {
            // ECMA-402: unicode_language_id, without extensions
            let id = LanguageIdentifier::try_from_str(code).map_err(|_| InvalidTag)?;
            if id.language == Language::UNKNOWN && !code.eq_ignore_ascii_case("und") {
                return Err(InvalidTag);
            }
            let mut o = LanguageIdentifierDisplayNameOptions::default();
            o.language_display = Some(if standard { LanguageDisplay::Standard } else { LanguageDisplay::Dialect });
            let n = if short {
                LanguageIdentifierDisplayName::try_new_short_light_unstable(p, prefs, id, o)
            } else {
                LanguageIdentifierDisplayName::try_new_light_unstable(p, prefs, id, o)
            };
            n.ok().map(|n| n.as_borrowed().write_to_string().into_owned())
        }
        _ => None,
    };
    Ok(s)
}

// ---- Segmenter ----------------------------------------------------------------------------------------------

/// Result of [`segment`].
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Segmentation {
    /// Segment boundaries: UTF-16 offsets including 0 and the length (n + 1 for n segments)
    pub boundaries: Vec<u32>,
    /// At word granularity whether each segment is word-like (empty for other granularities)
    pub word_like_bits: Vec<u8>,
}

/// Segmentation: boundaries as UTF-16 offsets, plus at word granularity whether each segment is word-like
pub fn segment(intl: &Intl, locale: &LocaleInfo, granularity: &str, s: &[u16]) -> Result<Segmentation, String> {
    let p = &intl.provider();
    let err = |e: icu_provider::DataError| format!("Intl.Segmenter: {e}");
    let lang = locale.locale.id.clone();
    let mut boundaries = Vec::new();
    let mut word_like_bits = Vec::new();
    match granularity {
        "word" => {
            let g = GraphemeClusterSegmenter::try_new_unstable(p).map_err(err)?;
            let mut o = WordBreakOptions::default();
            o.content_locale = Some(&lang);
            let seg = WordSegmenter::try_new_for_non_complex_scripts_unstable(p, o).map_err(err)?;
            // ICU4C's word rules give Hangul its own class that joins Hangul only (Hangul followed by "hello" is two words, "Mr." before Hangul has no MidNumLet
            // join); the UAX#29 default in ICU4X makes Hangul an ALetter. Segment a copy whose Hangul code units are Katakana, which has
            // exactly that joining behaviour (same UTF-16 length, so the boundaries carry over; word-likeness is judged on the original).
            let is_hangul = |u: u16| matches!(u, 0xAC00..=0xD7A3); // syllables only: jamo are ordinary letters
            let katakana: Vec<u16>;
            let has_hangul = s.iter().any(|&u| is_hangul(u));
            let src: &[u16] = if has_hangul {
                katakana = s.iter().map(|&u| if is_hangul(u) { 0x30A2 } else { u }).collect();
                &katakana
            } else {
                s
            };
            // The substitute must not glue a syllable to a *real* Katakana or to "_" next to it (a syllable before Katakana and one before "_" are two words in V8, one
            // in the substituted text): cut wherever a Hangul grapheme cluster meets such a one (Extend / ZWJ ride on the cluster they follow, WB4).
            let mut cuts: Vec<usize> = Vec::new();
            let glues = |u: u16| katakana_unit(u) || extend_num_let(char::from_u32(u32::from(u)).unwrap_or_default());
            if has_hangul && s.iter().any(|&u| glues(u)) {
                let mut prev: Option<(usize, bool)> = None; // (cluster start, is Hangul)
                let mut start = 0;
                for end in g.as_borrowed().segment_utf16(s).skip(1) {
                    let u = s[start];
                    let class = if is_hangul(u) { Some(true) } else if glues(u) { Some(false) } else { None };
                    match (prev, class) {
                        (Some((_, was)), Some(now)) if was != now => cuts.push(start),
                        _ => {}
                    }
                    prev = class.map(|c| (start, c));
                    start = end;
                }
            }
            // isWordLike is ICU's rule status for the segment: a segment is word-like when it holds a code point of a word class (UAX #29
            // ALetter / Hebrew_Letter / Numeric / Katakana / ExtendNumLet, ideographs): "²" / "½" / "①" are not (General_Category No),
            // "٫" / "Ⅻ" / "__" are. The status ICU4X reports at a boundary is the property of the last code point before it, which is wrong
            // after an absorbed Extend / ZWJ ("b👍🏽" reports the "b"), so ask ICU4X for each code point's own class instead: segmenting the
            // code point alone gives exactly that status. ICU4C (V8) gives a lone ExtendNumLet ("_", "_\u{301}") no word status.
            let is_mark = |c: char| {
                // Thai and Lao sara am join a grapheme cluster but are letters to the word rules
                if c < '\u{300}' || matches!(c, '\u{E33}' | '\u{EB3}') {
                    return false;
                }
                let mut one = [u16::from(b'a'), 0, 0];
                let len = 1 + c.encode_utf16(&mut one[1..]).len();
                let breaks = g.as_borrowed().segment_utf16(&one[..len]).nth(1);
                breaks == Some(len)
            };
            let word = seg.as_borrowed();
            let mut ascii = [0u8; 128];
            let mut word_class = |c: char| {
                let probe = || {
                    let mut buf = [0u16; 2];
                    let mut one = word.segment_utf16(c.encode_utf16(&mut buf));
                    one.next();
                    one.next();
                    one.is_word_like()
                };
                match ascii.get_mut(c as usize) {
                    Some(0) => {
                        let w = probe();
                        ascii[c as usize] = 1 + w as u8;
                        w
                    }
                    Some(v) => *v == 2,
                    None => probe(),
                }
            };
            let mut raw: Vec<usize> = word.segment_utf16(src).collect();
            if !cuts.is_empty() {
                raw.extend(cuts);
                raw.sort_unstable();
                raw.dedup();
            }
            // WB4: never a break before a combining mark. ICU4X breaks before the marks of South-East Asian scripts when no dictionary is
            // loaded; a mark is what stays in one grapheme cluster with a letter before it.
            let at = |b: usize| char::decode_utf16(s[b..].iter().copied()).next().and_then(Result::ok);
            raw.retain(|&b| {
                b == 0 || b == s.len() || matches!(s[b - 1], 0x0A..=0x0D | 0x85 | 0x2028 | 0x2029) || !at(b).is_some_and(is_mark)
            });
            for b in raw {
                if let Some(&a) = boundaries.last() {
                    let i = boundaries.len() - 1;
                    if i % 8 == 0 {
                        word_like_bits.push(0);
                    }
                    let chars = char::decode_utf16(s[a as usize..b].iter().copied()).map(|c| c.unwrap_or(char::REPLACEMENT_CHARACTER));
                    let mut cs = chars.filter(|&c| !is_mark(c)); // a mark takes the status of what it follows (WB4)
                    let first = cs.next();
                    let word_like = match first {
                        Some(c) if extend_num_let(c) => cs.any(&mut word_class),
                        // Ⓜ is a letter that is also a pictograph, which ICU4X ranks first
                        Some(c) => c == '\u{24C2}' || word_class(c) || cs.any(&mut word_class),
                        None => false,
                    };
                    if word_like {
                        word_like_bits[i / 8] |= 1 << (i % 8);
                    }
                }
                boundaries.push(b as u32);
            }
        }
        "sentence" => {
            let mut o = SentenceBreakOptions::default();
            o.content_locale = Some(&lang);
            let seg = SentenceSegmenter::try_new_unstable(p, o).map_err(err)?;
            boundaries.extend(seg.as_borrowed().segment_utf16(s).map(|b| b as u32));
        }
        _ => {
            let seg = GraphemeClusterSegmenter::try_new_unstable(p).map_err(err)?;
            boundaries.extend(seg.as_borrowed().segment_utf16(s).map(|b| b as u32));
        }
    }
    Ok(Segmentation { boundaries, word_like_bits })
}

/// A UTF-16 unit of a Word_Break=Katakana character in the BMP (UAX #29: U+3031..3035, 309B..309C, 30A0..30FA, 30FC..30FF, 31F0..31FF,
/// 32D0..32FE, 3300..3357, FF66..FF9F); the combining U+3099 / U+309A are Extend.
fn katakana_unit(u: u16) -> bool {
    matches!(u, 0x3031..=0x3035 | 0x309B..=0x309C | 0x30A0..=0x30FA | 0x30FC..=0x30FF | 0x31F0..=0x31FF | 0x32D0..=0x32FE | 0x3300..=0x3357 | 0xFF66..=0xFF9F)
}

/// Word_Break ExtendNumLet (UAX #29): U+005F, U+202F, U+203F, U+2040, U+2054, U+FE33, U+FE34, U+FE4D..U+FE4F, U+FF3F. Alone (or with only
/// Extend / Format after it) it is not word-like; WB13a / WB13b join it to a letter, digit, Katakana or a second ExtendNumLet, which are.
fn extend_num_let(c: char) -> bool {
    matches!(c, '\u{5F}' | '\u{202F}' | '\u{203F}' | '\u{2040}' | '\u{2054}' | '\u{FE33}' | '\u{FE34}' | '\u{FE4D}'..='\u{FE4F}' | '\u{FF3F}')
}

// ---- Intl.Locale --------------------------------------------------------------------------------------------

/// Options of `new Intl.Locale(tag, options)`; an empty string means not given.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocaleOptions {
    pub language: String,
    pub script: String,
    pub region: String,
    pub calendar: String,
    pub collation: String,
    pub hour_cycle: String,
    pub case_first: String,
    /// "true" / "false"
    pub numeric: String,
    pub numbering_system: String,
}

/// `new Intl.Locale(tag, options)`: the canonical tag. Err when invalid (TS throws RangeError)
pub fn locale_new(tag: &str, o: &LocaleOptions) -> Result<String, InvalidTag> {
    let mut l = Locale::try_from_str(tag).map_err(|_| InvalidTag)?;
    if !o.language.is_empty() {
        let lang = Language::try_from_str(&o.language).map_err(|_| InvalidTag)?;
        // unicode_language_subtag is only 2–3 or 5–8 letters
        if !(2..=3).contains(&o.language.len()) && !(5..=8).contains(&o.language.len()) {
            return Err(InvalidTag);
        }
        l.id.language = lang;
    }
    if !o.script.is_empty() {
        l.id.script = Some(Script::try_from_str(&o.script).map_err(|_| InvalidTag)?);
    }
    if !o.region.is_empty() {
        l.id.region = Some(Region::try_from_str(&o.region).map_err(|_| InvalidTag)?);
    }
    for (key, v) in [("ca", &o.calendar), ("co", &o.collation), ("hc", &o.hour_cycle), ("kf", &o.case_first), ("kn", &o.numeric), ("nu", &o.numbering_system)] {
        if v.is_empty() {
            continue;
        }
        let key = Key::try_from_str(key).map_err(|_| InvalidTag)?;
        let value = Value::try_from_str(v).map_err(|_| InvalidTag)?;
        l.extensions.unicode.keywords.set(key, value);
    }
    Ok(l.to_string())
}

/// The parts of a language tag (getters of Intl.Locale); missing ones are empty strings.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct LocaleFields {
    pub base_name: String,
    pub language: String,
    pub script: String,
    pub region: String,
    pub calendar: String,
    pub collation: String,
    pub hour_cycle: String,
    pub case_first: String,
    /// -u-kn is given and true (no value counts)
    pub numeric: bool,
    pub numbering_system: String,
}

pub fn locale_info(tag: &str) -> Option<LocaleFields> {
    let l = Locale::try_from_str(tag).ok()?;
    let kw = |k: &str| -> Option<String> {
        let key = Key::try_from_str(k).ok()?;
        l.extensions.unicode.keywords.get(&key).map(|v| v.to_string())
    };
    let numeric = matches!(kw("kn"), Some(v) if v.is_empty() || v == "true");
    Some(LocaleFields {
        base_name: l.id.to_string(),
        language: l.id.language.to_string(),
        script: l.id.script.map(|s| s.to_string()).unwrap_or_default(),
        region: l.id.region.map(|s| s.to_string()).unwrap_or_default(),
        calendar: kw("ca").unwrap_or_default(),
        collation: kw("co").unwrap_or_default(),
        hour_cycle: kw("hc").unwrap_or_default(),
        case_first: kw("kf").map(|v| if v.is_empty() { "true".into() } else { v }).unwrap_or_default(),
        numeric,
        numbering_system: kw("nu").unwrap_or_default(),
    })
}

impl Intl {
    /// Intl.Locale#maximize / minimize (likely subtags; extensions kept)
    pub fn locale_expand(&self, tag: &str, maximize: bool) -> Option<String> {
        let mut l = Locale::try_from_str(tag).ok()?;
        if maximize {
            // CLDR's und → en-Latn-US (ICU4X maximize does not change a tag that is only und)
            if l.id.language.is_unknown() && l.id.script.is_none() && l.id.region.is_none() {
                l.id.language = icu::locale::subtags::language!("en");
            }
            self.locales.expander.maximize(&mut l.id);
        } else {
            if l.id.language.is_unknown() && l.id.script.is_none() && l.id.region.is_none() {
                l.id.language = icu::locale::subtags::language!("en");
            }
            self.locales.expander.minimize(&mut l.id);
        }
        Some(l.to_string())
    }
}

/// supportedValuesOf("timeZone"): ICU4X's canonical IANA names (sorted)
pub fn time_zones(intl: &Intl) -> Result<Vec<String>, String> {
    let parser = icu::time::zone::iana::IanaParserExtended::try_new_unstable(&intl.provider()).map_err(|e| format!("Intl: {e}"))?;
    let mut v: Vec<String> = parser.as_borrowed().iter().map(|t| t.canonical.to_string()).filter(|z| !z.starts_with("Etc/") || z == "Etc/UTC").collect();
    v.sort();
    v.dedup();
    Ok(v)
}

// ---- Normalization ------------------------------------------------------------------------------------------

/// One form of String.prototype.normalize.
enum Normalizer {
    Compose(ComposingNormalizer),
    Decompose(DecomposingNormalizer),
}

impl Normalizer {
    fn new(intl: &Intl, form: &str) -> Result<Self, String> {
        let p = &intl.provider();
        match form {
            "NFC" => ComposingNormalizer::try_new_nfc_unstable(p).map(Self::Compose),
            "NFKC" => ComposingNormalizer::try_new_nfkc_unstable(p).map(Self::Compose),
            "NFD" => DecomposingNormalizer::try_new_nfd_unstable(p).map(Self::Decompose),
            "NFKD" => DecomposingNormalizer::try_new_nfkd_unstable(p).map(Self::Decompose),
            _ => return Err(format!("String.prototype.normalize: unknown form {form}")),
        }
        .map_err(|e| format!("String.prototype.normalize: {e}"))
    }

    fn append(&self, text: &[u16], out: &mut Vec<u16>) {
        out.extend_from_slice(&match self {
            Self::Compose(n) => n.as_borrowed().normalize_utf16(text),
            Self::Decompose(n) => n.as_borrowed().normalize_utf16(text),
        });
    }
}

/// ICU4X writes U+FFFD for an unpaired surrogate, JS keeps it. `each` gets the well-formed text between such surrogates, which
/// are copied as they are. A lone surrogate neither combines with its neighbours nor is cased or case-ignorable, so no rule looks
/// past it and each piece can be converted on its own.
fn between_lone_surrogates(s: &[u16], mut each: impl FnMut(&[u16], &mut Vec<u16>)) -> Vec<u16> {
    let mut out = Vec::with_capacity(s.len());
    let (mut start, mut at) = (0, 0);
    for c in char::decode_utf16(s.iter().copied()) {
        if let Ok(c) = c {
            at += c.len_utf16();
            continue;
        }
        each(&s[start..at], &mut out);
        out.push(s[at]);
        at += 1;
        start = at;
    }
    each(&s[start..], &mut out);
    out
}

/// `form` is NFC / NFD / NFKC / NFKD (the caller checks it).
pub fn normalize(intl: &Intl, s: &[u16], form: &str) -> Result<Vec<u16>, String> {
    let normalizer = Normalizer::new(intl, form)?;
    Ok(between_lone_surrogates(s, |piece, out| normalizer.append(piece, out)))
}
