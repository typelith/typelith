//! lith-intl: the base of native `Intl`.
//!
//! - Data: the data package linked into the program (`lith_intl_data`; the compiler generates it with lith-intl-datagen from `lith.locales` of package.json and the Intl features the program uses,
//!   format in lith-intl-datagen). This only reads the ICU4X postcard blob and looks up by ICU4X language fallback at run time.
//! - Languages: `lith.locales` is the only configuration. A requested language is supported if, after likely subtag expansion, its language + script equal a configured one's (and the region too when the
//!   configuration states one). The default language comes from the OS (`LC_ALL` / `LC_MESSAGES` / `LANG`), else the first configured one.
//! - This crate does not depend on lith: pure Rust, `forbid(unsafe_code)`; `crates/lith-intl-rt/src/lib.rs` exports it as `intl*` of `lith:internal:system`.
#![forbid(unsafe_code)]

pub mod datetime;
mod digits;
mod locale;
pub mod number;
mod parts;
pub mod plural;
pub mod relative;
pub mod text;

pub use digits::{rounding_mode, Digits, RoundingType};
pub use locale::LocaleInfo;
pub use parts::Parts;

use icu::locale::fallback::LocaleFallbacker;
use icu::locale::LocaleExpander;
use icu::time::zone::iana::{IanaParser, IanaParserExtended};
use icu_provider::buf::{AsDeserializingBufferProvider, DeserializingBufferProvider};
use icu_provider_adapters::fallback::LocaleFallbackProvider;
use icu_provider_blob::BlobDataProvider;
use parking_lot::Mutex;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::OnceLock;

/// Magic and version of the data package (as in lith-intl-datagen)
pub const MAGIC: &[u8; 8] = b"LITHINTL";
pub const VERSION: u32 = 1;

pub(crate) type Provider = LocaleFallbackProvider<BlobDataProvider>;

/// The Intl data and language configuration of a program
pub struct Intl {
    provider: Provider,
    pub(crate) locales: locale::Locales,
    /// The languages [`Self::unbundled`] has reported
    reported: Mutex<Vec<String>>,
    /// The IANA time zone table: loading it checks every name in it, so it is loaded once, on first use
    iana: OnceLock<Result<IanaParserExtended<IanaParser>, String>>,
    iana_loads: AtomicUsize,
}

impl Intl {
    /// Parses a data package (`bytes` is the output of lith-intl-datagen)
    pub fn from_static(bytes: &'static [u8]) -> Result<Intl, String> {
        if bytes.is_empty() {
            return Err("Intl: this program was linked without Intl data (the build had no lith-intl-datagen)".into());
        }
        if bytes.len() < 16 || &bytes[..8] != MAGIC {
            return Err("Intl: the linked data is not a lith-intl data package".into());
        }
        let version = u32::from_le_bytes(bytes[8..12].try_into().unwrap());
        if version != VERSION {
            return Err(format!("Intl: data package version {version}, this runtime wants {VERSION} (rebuild the program)"));
        }
        let n = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
        let header = bytes.get(16..16 + n).ok_or("Intl: truncated data package")?;
        let header = std::str::from_utf8(header).map_err(|_| "Intl: bad data package header")?;
        let blob = BlobDataProvider::try_new_from_static_blob(&bytes[16 + n..]).map_err(|e| format!("Intl: {e}"))?;
        let fallbacker = LocaleFallbacker::try_new_unstable(&blob.as_deserializing()).map_err(|e| format!("Intl: {e}"))?;
        let expander = LocaleExpander::try_new_common_unstable(&blob.as_deserializing()).map_err(|e| format!("Intl: {e}"))?;
        let provider = LocaleFallbackProvider::new(blob, fallbacker);
        let configured: Vec<&str> = header.split(',').filter(|s| !s.is_empty()).collect();
        let locales = locale::Locales::new(&configured, expander, os_locale())?;
        Ok(Intl { provider, locales, reported: Mutex::default(), iana: OnceLock::new(), iana_loads: AtomicUsize::new(0) })
    }

    pub(crate) fn iana(&self) -> Result<&IanaParserExtended<IanaParser>, &str> {
        let load = || {
            self.iana_loads.fetch_add(1, Ordering::Relaxed);
            IanaParserExtended::try_new_unstable(&self.provider()).map_err(|e| e.to_string())
        };
        self.iana.get_or_init(load).as_ref().map_err(String::as_str)
    }

    /// How often the time zone table has been loaded (for the test that it is once).
    #[doc(hidden)]
    pub fn time_zone_table_loads(&self) -> usize {
        self.iana_loads.load(Ordering::Relaxed)
    }

    pub(crate) fn provider(&self) -> DeserializingBufferProvider<'_, Provider> {
        self.provider.as_deserializing()
    }

    /// Configured languages (lith.locales)
    pub fn configured(&self) -> Vec<String> {
        self.locales.configured()
    }

    /// Default language (ECMA-402 DefaultLocale)
    pub fn default_locale(&self) -> String {
        self.locales.default_locale().to_string()
    }

    /// Canonicalizes a language tag; None when not a valid BCP 47 tag (the caller throws RangeError)
    pub fn canonicalize(&self, tag: &str) -> Option<String> {
        locale::canonicalize(tag)
    }

    /// Whether supported (see the crate docs)
    pub fn supported(&self, tag: &str) -> bool {
        locale::parse(tag).is_some_and(|l| self.locales.supported(&l))
    }

    /// ECMA-402 ResolveLocale (lookup): the first supported requested language, else the default. `keys` are the Unicode extension keys this formatter knows (e.g. `nu`).
    /// When none of the requested languages was linked into the program the result does not show the fallback, so it warns on stderr (once per language).
    pub fn resolve(&self, requested: &[String], keys: &[&str]) -> LocaleInfo {
        self.locales.resolve(requested, keys).unwrap_or_else(|| {
            if let Some(warning) = self.unbundled(requested) {
                let _ = writeln!(std::io::stderr(), "{warning}");
            }
            self.locales.default_info()
        })
    }

    /// The warning for a request no linked language serves; None without a request, and for a language already reported.
    pub fn unbundled(&self, requested: &[String]) -> Option<String> {
        let first = requested.first()?;
        let language = first.split('-').next()?;
        let mut reported = self.reported.lock();
        // a server can be asked for any language: stop after a few
        if reported.len() == 16 || reported.iter().any(|l| l == language) {
            return None;
        }
        reported.push(language.into());
        Some(format!(
            "lith: Intl has no data for locale \"{first}\" in this program and uses \"{}\"; add it to \"lith\": {{ \"locales\": [...] }} in package.json (now: {})",
            self.default_locale(),
            self.configured().join(", ")
        ))
    }
}

static INTL: OnceLock<Result<Intl, String>> = OnceLock::new();

/// The one Intl of a program (the data package is parsed on first use)
///
/// Monomorphic and never inlined, so the reference to `INTL` stays in this crate's objects (the intl
/// shard). A generic `get` was instantiated inside the caller's crate, wherever its codegen units put it:
/// it landed in core's fs / process / net / archive unit, and every program extracting that member linked
/// intl.a (the link closure, packages/compiler/src/driver/project/prefix.ts linkShards).
#[inline(never)]
pub fn get(bytes: fn() -> &'static [u8]) -> Result<&'static Intl, String> {
    INTL.get_or_init(|| Intl::from_static(bytes())).as_ref().map_err(Clone::clone)
}

/// The OS language (POSIX environment variables; "C" / "POSIX" count as en-US as in ICU). None when unset
fn os_locale() -> Option<String> {
    for var in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(v) = std::env::var(var) {
            if !v.is_empty() {
                return Some(locale::from_posix(&v));
            }
        }
    }
    None
}
