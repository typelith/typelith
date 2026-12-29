//! Language tags: canonicalization, support test, ResolveLocale (lookup) and the default language.
use icu::locale::extensions::unicode::{Key, Keywords};
use icu::locale::subtags::{Language, Region, Script};
use icu::locale::{Locale, LocaleExpander};

/// A resolved language: `tag` is resolvedOptions().locale (with the kept Unicode extensions), `locale` selects data for the formatter
#[derive(Clone, Debug)]
pub struct LocaleInfo {
    pub tag: String,
    pub locale: Locale,
}

pub(crate) fn parse(tag: &str) -> Option<Locale> {
    // Private use (x-…) and grandfathered tags do not count (ICU4X rejects them too)
    Locale::try_from_str(tag).ok()
}

pub(crate) fn canonicalize(tag: &str) -> Option<String> {
    parse(tag).map(|l| l.to_string())
}

/// POSIX `ll_CC.charset@modifier` → BCP 47; "C" / "POSIX" → en-US (like ICU uloc_getDefault)
pub(crate) fn from_posix(v: &str) -> String {
    let base = v.split(['.', '@']).next().unwrap_or("");
    if base.is_empty() || base == "C" || base == "POSIX" {
        return "en-US".into();
    }
    let tag = base.replace('_', "-");
    let script = match v.split_once('@') {
        Some((_, "latin")) => Some("Latn"),
        Some((_, "cyrillic")) => Some("Cyrl"),
        _ => None,
    };
    match parse(&tag) {
        Some(mut l) => {
            if let Some(script) = script {
                l.id.script = Script::try_from_str(script).ok();
            }
            l.to_string()
        }
        None => "en-US".into(),
    }
}

struct Key3 {
    language: Language,
    script: Option<Script>,
    region: Option<Region>,
}

pub(crate) struct Locales {
    configured: Vec<Locale>,
    keys: Vec<Key3>,
    pub(crate) expander: LocaleExpander,
    default: LocaleInfo,
}

impl Locales {
    pub(crate) fn new(configured: &[&str], expander: LocaleExpander, os: Option<String>) -> Result<Self, String> {
        let mut locs = Vec::new();
        for c in configured {
            locs.push(parse(c).ok_or_else(|| format!("Intl: invalid configured locale {c:?}"))?);
        }
        if locs.is_empty() {
            return Err("Intl: no configured locales".into());
        }
        let mut me = Locales {
            keys: Vec::new(),
            configured: locs,
            expander,
            default: LocaleInfo { tag: String::new(), locale: Locale::UNKNOWN },
        };
        me.keys = me
            .configured
            .iter()
            .map(|l| {
                let (language, script, _) = me.maximize(l);
                Key3 { language, script, region: l.id.region }
            })
            .collect();
        let os_loc = os.and_then(|t| parse(&t)).map(|mut l| {
            l.extensions = Default::default();
            l
        });
        let def = match os_loc {
            Some(l) if me.supported(&l) => l,
            _ => me.configured[0].clone(),
        };
        me.default = LocaleInfo { tag: def.to_string(), locale: def };
        Ok(me)
    }

    pub(crate) fn configured(&self) -> Vec<String> {
        self.configured.iter().map(|l| l.to_string()).collect()
    }

    pub(crate) fn default_locale(&self) -> &str {
        &self.default.tag
    }

    fn maximize(&self, l: &Locale) -> (Language, Option<Script>, Option<Region>) {
        let mut id = l.id.clone();
        self.expander.maximize(&mut id);
        (id.language, id.script, id.region)
    }

    pub(crate) fn supported(&self, l: &Locale) -> bool {
        let (language, script, region) = self.maximize(l);
        self.keys
            .iter()
            .any(|k| k.language == language && k.script == script && (k.region.is_none() || k.region == region))
    }

    pub(crate) fn default_info(&self) -> LocaleInfo {
        self.default.clone()
    }

    /// The first supported request; None when there is none
    pub(crate) fn resolve(&self, requested: &[String], keys: &[&str]) -> Option<LocaleInfo> {
        for tag in requested {
            let Some(full) = parse(tag) else { continue };
            let mut base = full.clone();
            base.extensions = Default::default();
            if !self.supported(&base) {
                continue;
            }
            // Keep the Unicode extensions this formatter knows (-u-nu-…), drop the rest (like relevantExtensionKeys of ECMA-402 ResolveLocale)
            let mut kept = Keywords::new();
            for k in keys {
                if let Ok(key) = Key::try_from_str(k) {
                    if let Some(v) = full.extensions.unicode.keywords.get(&key) {
                        kept.set(key, v.clone());
                    }
                }
            }
            base.extensions.unicode.keywords = kept;
            return Some(LocaleInfo { tag: base.to_string(), locale: base });
        }
        None
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_posix_modifier_names_the_script() {
        for (posix, tag) in [("sr_RS.UTF-8@latin", "sr-Latn-RS"), ("uz_UZ@cyrillic", "uz-Cyrl-UZ"), ("de_DE.UTF-8@euro", "de-DE")] {
            assert_eq!(super::from_posix(posix), tag);
        }
    }
}
