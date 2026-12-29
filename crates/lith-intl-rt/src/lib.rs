//! Native Intl exports: the thin bindings of packages/std/src/intl/*.ts call here, and this calls lith_intl (ICU4X).
//! Fixed results use RecordOut, formatters retain their opaque handles.
//!
//! Each export states the data feature group it reads with `#[lith::export(intl = "<group>")]` (core, plural, number, datetime, relative, collator, list,
//! casemap, normalize, segmenter, display, the names of `GROUPS` / `markers` in crates/lith-intl-datagen). The manifest row carries `"intl"`, and the compiler prunes the linked data
//! by the groups of the entries a program uses. Function names are still prefixed by group (`intl_core_*`, `intl_plural_*` …) but the group is not read from the name.
#![forbid(unsafe_code)]

extern crate self as lith;
pub use lith_macros::{class, export_native as export, methods, record};
pub use lith_core::kernel::{__native, Any, Error, Managed, Opaque, OwnedBytes, Pinned, Result, Scope, SysError, ValueCodec};
use lith_core::kernel;
use lith_intl::number::{grouping, sign_display, CurrencyDisplay, NumberFormat, Notation, Options, Style, UnitDisplay};
use lith_intl::datetime::{DateTimeFmt, Options as DtOptions};
use lith_intl::plural::PluralRulesFmt;
use lith_intl::relative::RelativeFmt;
use lith_intl::text::{case_map, display_name, locale_info, locale_new, normalize, segment, CollatorFmt, ListFmt, LocaleOptions};
use lith_intl::{Digits, Intl as IntlData, Parts, RoundingType};
use std::sync::Arc;

fn intl() -> Result<&'static IntlData> {
    lith_intl::get(lith_core::kernel::intl_data).map_err(Error::Message)
}

// ---- core: languages ------------------------------------------------------------------------------------------

/// Canonicalizes a language tag; empty string when invalid (TS throws RangeError)
#[lith::export(intl = "core")]
fn intl_core_canonicalize(tag: String) -> Result<String> {
    Ok(intl()?.canonicalize(&tag).unwrap_or_default())
}

/// supportedLocalesOf: the supported ones among the canonicalized requests
#[lith::export(intl = "core")]
fn intl_core_supported(tags: Vec<String>) -> Result<Vec<String>> {
    let intl = intl()?;
    Ok(tags.into_iter().filter(|t| intl.supported(t)).collect())
}

/// ResolveLocale (lookup): returns the resolved tag (with the Unicode extensions kept by `keys`)
#[lith::export(intl = "core")]
fn intl_core_resolve(tags: Vec<String>, keys: Vec<String>) -> Result<String> {
    let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
    Ok(intl()?.resolve(&tags, &keys).tag)
}

// ---- Shared records -------------------------------------------------------------------------------------------

// BW-3a projects results only. Both constructors accept this shared
// configuration as scalar arguments in declaration order.
struct IntlDigitOptions {
    min_int: u32,
    min_frac: u32,
    max_frac: u32,
    min_sig: u32,
    max_sig: u32,
    rounding_type: String,
    increment: u32,
    mode: String,
    strip_if_integer: bool,
}

impl IntlDigitOptions {
    fn resolve(self) -> Result<Digits> {
        let Self { min_int, min_frac, max_frac, min_sig, max_sig, rounding_type, increment, mode, strip_if_integer } = self;
        let rounding_type = match rounding_type.as_str() {
            "fractionDigits" => RoundingType::FractionDigits,
            "significantDigits" => RoundingType::SignificantDigits,
            "morePrecision" => RoundingType::MorePrecision,
            "lessPrecision" => RoundingType::LessPrecision,
            other => return Err(Error::Message(format!("Intl: bad rounding type {other}"))),
        };
        let digit = |n: u32| u8::try_from(n).map_err(|_| Error::Message("Intl: bad digit options".into()));
        Ok(Digits {
            min_int: digit(min_int)?,
            min_frac: digit(min_frac)?,
            max_frac: digit(max_frac)?,
            min_sig: digit(min_sig)?,
            max_sig: digit(max_sig)?,
            rounding_type,
            increment,
            mode: lith_intl::rounding_mode(&mode).ok_or_else(|| Error::Message(format!("Intl: bad rounding mode {mode}")))?,
            strip_if_integer,
        })
    }
}

#[lith::record]
pub struct IntlParts {
    types: OwnedBytes,
    utf16_bounds: OwnedBytes,
    text: String,
}

fn bounds(values: &[u32]) -> OwnedBytes {
    let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_ne_bytes()).collect();
    OwnedBytes::copy_from_slice(&bytes)
}

fn parts(p: Parts) -> IntlParts {
    IntlParts { types: OwnedBytes::copy_from_slice(&p.types), utf16_bounds: bounds(&p.bounds), text: p.text }
}

#[lith::record]
pub struct IntlSegments {
    utf16_bounds: OwnedBytes,
    word_like_bits: OwnedBytes,
}

#[lith::record]
pub struct IntlLocaleInfo {
    base_name: String,
    language: String,
    script: Option<String>,
    region: Option<String>,
    calendar: Option<String>,
    collation: Option<String>,
    hour_cycle: Option<String>,
    case_first: Option<String>,
    numbering_system: Option<String>,
    numeric: bool,
}

// ---- PluralRules ----------------------------------------------------------------------------------------------

#[lith::export(intl = "plural")]
#[allow(clippy::too_many_arguments)]
fn intl_plural_new(
    scope: &mut Scope<'_>,
    locale: String,
    ordinal: bool,
    min_int: u32,
    min_frac: u32,
    max_frac: u32,
    min_sig: u32,
    max_sig: u32,
    rounding_type: String,
    increment: u32,
    mode: String,
    strip_if_integer: bool,
) -> Result<Pinned<Opaque<Arc<PluralRulesFmt>>>> {
    let digits = IntlDigitOptions { min_int, min_frac, max_frac, min_sig, max_sig, rounding_type, increment, mode, strip_if_integer }.resolve()?;
    let intl = intl()?;
    let li = intl.resolve(&[locale], &[]);
    let pr = PluralRulesFmt::new(intl, li, ordinal, digits).map_err(Error::Message)?;
    Opaque::new(scope, Arc::new(pr))?.pin()
}

#[lith::export(intl = "plural")]
fn intl_plural_select(scope: &mut Scope<'_>, pr: &Opaque<Arc<PluralRulesFmt>>, x: f64) -> Result<String> {
    Ok(pr.get(scope)?.select(x).to_string())
}

#[lith::export(intl = "plural")]
fn intl_plural_select_range(scope: &mut Scope<'_>, pr: &Opaque<Arc<PluralRulesFmt>>, x: f64, y: f64) -> Result<String> {
    Ok(pr.get(scope)?.select_range(x, y).to_string())
}

#[lith::export(intl = "plural")]
fn intl_plural_categories(scope: &mut Scope<'_>, pr: &Opaque<Arc<PluralRulesFmt>>) -> Result<Vec<String>> {
    Ok(pr.get(scope)?.categories())
}

// ---- NumberFormat ---------------------------------------------------------------------------------------------

/// Options are resolvedOptions values (useGrouping "false" means no grouping); for digit options see [`IntlDigitOptions`]
#[lith::export(intl = "number")]
#[allow(clippy::too_many_arguments)]
fn intl_number_new(
    scope: &mut Scope<'_>,
    locale: String,
    numbering_system: String,
    style: String,
    currency: String,
    currency_display: String,
    currency_sign: String,
    unit: String,
    unit_display: String,
    notation: String,
    compact_display: String,
    use_grouping: String,
    sign: String,
    min_int: u32,
    min_frac: u32,
    max_frac: u32,
    min_sig: u32,
    max_sig: u32,
    rounding_type: String,
    increment: u32,
    mode: String,
    strip_if_integer: bool,
) -> Result<Pinned<Opaque<Arc<NumberFormat>>>> {
    let digits = IntlDigitOptions { min_int, min_frac, max_frac, min_sig, max_sig, rounding_type, increment, mode, strip_if_integer }.resolve()?;
    let intl = intl()?;
    let style = match style.as_str() {
        "percent" => Style::Percent,
        "currency" => Style::Currency {
            code: currency,
            display: match currency_display.as_str() {
                "code" => CurrencyDisplay::Code,
                "name" => CurrencyDisplay::Name,
                "narrowSymbol" => CurrencyDisplay::NarrowSymbol,
                _ => CurrencyDisplay::Symbol,
            },
            accounting: currency_sign == "accounting",
        },
        "unit" => Style::Unit {
            unit,
            display: match unit_display.as_str() {
                "long" => UnitDisplay::Long,
                "narrow" => UnitDisplay::Narrow,
                _ => UnitDisplay::Short,
            },
        },
        _ => Style::Decimal,
    };
    let notation = match (notation.as_str(), compact_display.as_str()) {
        ("scientific", _) => Notation::Scientific,
        ("engineering", _) => Notation::Engineering,
        ("compact", "long") => Notation::CompactLong,
        ("compact", _) => Notation::CompactShort,
        _ => Notation::Standard,
    };
    let options = Options {
        numbering_system,
        style,
        notation,
        grouping: grouping(&use_grouping),
        sign_display: sign_display(&sign),
        digits,
    };
    let li = intl.resolve(&[locale], &["nu"]);
    let nf = NumberFormat::new(intl, li, options).map_err(Error::Message)?;
    Opaque::new(scope, Arc::new(nf))?.pin()
}

/// format: x is a Number
#[lith::export(intl = "number")]
fn intl_number_format(scope: &mut Scope<'_>, nf: &Opaque<Arc<NumberFormat>>, x: f64) -> Result<String> {
    Ok(nf.get(scope)?.format_f64(x, false).text)
}

/// formatToParts
#[lith::export(intl = "number", record = true)]
fn intl_number_parts(scope: &mut Scope<'_>, nf: &Opaque<Arc<NumberFormat>>, x: f64) -> Result<IntlParts> {
    Ok(parts(nf.get(scope)?.format_f64(x, true)))
}

/// Decimal string (ES2023 exact formatting); None when not a valid number
#[lith::export(intl = "number")]
fn intl_number_format_string(scope: &mut Scope<'_>, nf: &Opaque<Arc<NumberFormat>>, s: String) -> Result<Option<String>> {
    Ok(nf.get(scope)?.format_str(&s, false).map(|p| p.text))
}

/// formatToParts of a decimal string; None when not a valid number
#[lith::export(intl = "number", record = true)]
fn intl_number_parts_string(scope: &mut Scope<'_>, nf: &Opaque<Arc<NumberFormat>>, s: String) -> Result<IntlParts> {
    Ok(nf.get(scope)?.format_str(&s, true).map(parts).unwrap_or_else(|| parts(Parts::default())))
}

/// resolvedOptions().locale
#[lith::export(intl = "number")]
fn intl_number_locale(scope: &mut Scope<'_>, nf: &Opaque<Arc<NumberFormat>>) -> Result<String> {
    Ok(nf.get(scope)?.locale.tag.clone())
}

/// resolvedOptions().numberingSystem
#[lith::export(intl = "number")]
fn intl_number_numbering_system(scope: &mut Scope<'_>, nf: &Opaque<Arc<NumberFormat>>) -> Result<String> {
    Ok(nf.get(scope)?.numbering_system.clone())
}

/// Default fraction digits of a currency (ISO 4217)
#[lith::export(intl = "number")]
fn intl_number_currency_digits(code: String) -> Result<u32> {
    Ok(lith_intl::number::currency_digits(intl()?, &code))
}

// ---- DateTimeFormat -------------------------------------------------------------------------------------------

/// Options are resolved strings (empty = not given); fsd is fractionalSecondDigits (0 = not given). None for an unknown time zone (TS throws RangeError)
#[lith::export(intl = "datetime")]
#[allow(clippy::too_many_arguments)]
fn intl_datetime_new(
    scope: &mut Scope<'_>,
    locale: String,
    date_style: String,
    time_style: String,
    weekday: String,
    era: String,
    year: String,
    month: String,
    day: String,
    hour: String,
    minute: String,
    second: String,
    time_zone_name: String,
    hour_cycle: String,
    time_zone: String,
    fsd: u32,
) -> Result<Option<Pinned<Opaque<Arc<DateTimeFmt>>>>> {
    let intl = intl()?;
    let o = DtOptions {
        date_style,
        time_style,
        weekday,
        era,
        year,
        month,
        day,
        hour,
        minute,
        second,
        time_zone_name,
        hour_cycle,
        time_zone,
        fractional_second_digits: u8::try_from(fsd).map_err(|_| Error::Message("Intl.DateTimeFormat: bad fractionalSecondDigits".into()))?,
    };
    let li = intl.resolve(&[locale], &["ca", "nu", "hc"]);
    match DateTimeFmt::new(intl, li, &o).map_err(Error::Message)? {
        Some(f) => Ok(Some(Opaque::new(scope, Arc::new(f))?.pin()?)),
        None => Ok(None),
    }
}

/// format: t is a finite time value
#[lith::export(intl = "datetime")]
fn intl_datetime_format(scope: &mut Scope<'_>, f: &Opaque<Arc<DateTimeFmt>>, t: f64) -> Result<String> {
    Ok(f.get(scope)?.format(t, false).text)
}

/// formatToParts
#[lith::export(intl = "datetime", record = true)]
fn intl_datetime_parts(scope: &mut Scope<'_>, f: &Opaque<Arc<DateTimeFmt>>, t: f64) -> Result<IntlParts> {
    Ok(parts(f.get(scope)?.format(t, true)))
}

/// resolvedOptions().locale
#[lith::export(intl = "datetime")]
fn intl_datetime_locale(scope: &mut Scope<'_>, f: &Opaque<Arc<DateTimeFmt>>) -> Result<String> {
    Ok(f.get(scope)?.locale.tag.clone())
}

/// resolvedOptions().timeZone
#[lith::export(intl = "datetime")]
fn intl_datetime_time_zone(scope: &mut Scope<'_>, f: &Opaque<Arc<DateTimeFmt>>) -> Result<String> {
    Ok(f.get(scope)?.time_zone.clone())
}

/// resolvedOptions().hourCycle (empty when there is no hour field)
#[lith::export(intl = "datetime")]
fn intl_datetime_hour_cycle(scope: &mut Scope<'_>, f: &Opaque<Arc<DateTimeFmt>>) -> Result<String> {
    Ok(f.get(scope)?.hour_cycle.to_string())
}

// ---- RelativeTimeFormat ---------------------------------------------------------------------------------------

#[lith::export(intl = "relative")]
fn intl_relative_new(scope: &mut Scope<'_>, locale: String, style: String, auto: bool) -> Result<Pinned<Opaque<Arc<RelativeFmt>>>> {
    let li = intl()?.resolve(&[locale], &["nu"]);
    Opaque::new(scope, Arc::new(RelativeFmt::new(li, &style, auto)))?.pin()
}

/// format / formatToParts: value is finite, unit is a singular unit name
#[lith::export(intl = "relative")]
fn intl_relative_format(scope: &mut Scope<'_>, f: &Opaque<Arc<RelativeFmt>>, value: f64, unit: String) -> Result<String> {
    Ok(f.get(scope)?.format(intl()?, value, &unit, false).map_err(Error::Message)?.text)
}

#[lith::export(intl = "relative", record = true)]
fn intl_relative_parts(scope: &mut Scope<'_>, f: &Opaque<Arc<RelativeFmt>>, value: f64, unit: String) -> Result<IntlParts> {
    Ok(parts(f.get(scope)?.format(intl()?, value, &unit, true).map_err(Error::Message)?))
}

#[lith::export(intl = "relative")]
fn intl_relative_locale(scope: &mut Scope<'_>, f: &Opaque<Arc<RelativeFmt>>) -> Result<String> {
    Ok(f.get(scope)?.locale.tag.clone())
}

// ---- Collator -------------------------------------------------------------------------------------------------

/// locales is the result of CanonicalizeLocaleList; keeps -u-co / -kn / -kf
#[lith::export(intl = "collator")]
fn intl_collator_new(
    scope: &mut Scope<'_>,
    locales: Vec<String>,
    usage: String,
    sensitivity: String,
    ignore_punctuation: bool,
    numeric: Option<bool>,
    case_first: String,
) -> Result<Pinned<Opaque<Arc<CollatorFmt>>>> {
    let intl = intl()?;
    let li = intl.resolve(&locales, &["co", "kn", "kf"]);
    let c = CollatorFmt::new(intl, li, &usage, &sensitivity, ignore_punctuation, numeric, &case_first).map_err(Error::Message)?;
    Opaque::new(scope, Arc::new(c))?.pin()
}

/// Both strings are borrowed as UTF-16 code units (one runtime call copies into a stack buffer; no String is allocated)
#[lith::export(intl = "collator")]
fn intl_collator_compare(scope: &mut Scope<'_>, c: &Opaque<Arc<CollatorFmt>>, a: &[u16], b: &[u16]) -> Result<f64> {
    Ok(f64::from(c.get(scope)?.compare_utf16(a, b)))
}

#[lith::export(intl = "collator")]
fn intl_collator_locale(scope: &mut Scope<'_>, c: &Opaque<Arc<CollatorFmt>>) -> Result<String> {
    Ok(c.get(scope)?.locale.tag.clone())
}

// ---- ListFormat ------------------------------------------------------------------------------------------------

#[lith::export(intl = "list")]
fn intl_list_new(scope: &mut Scope<'_>, locales: Vec<String>, kind: String, style: String) -> Result<Pinned<Opaque<Arc<ListFmt>>>> {
    let intl = intl()?;
    let li = intl.resolve(&locales, &[]);
    Opaque::new(scope, Arc::new(ListFmt::new(intl, li, &kind, &style).map_err(Error::Message)?))?.pin()
}

/// format / formatToParts
#[lith::export(intl = "list", record = true)]
fn intl_list_parts(scope: &mut Scope<'_>, f: &Opaque<Arc<ListFmt>>, items: Vec<String>) -> Result<IntlParts> {
    Ok(parts(f.get(scope)?.format(&items, true)))
}

#[lith::export(intl = "list")]
fn intl_list_locale(scope: &mut Scope<'_>, f: &Opaque<Arc<ListFmt>>) -> Result<String> {
    Ok(f.get(scope)?.locale.tag.clone())
}

// ---- Case mapping ---------------------------------------------------------------------------------------------

/// String#toLocaleUpperCase / toLocaleLowerCase; lang is the first requested language (canonicalized), empty = default language
#[lith::export(intl = "casemap")]
fn intl_casemap_convert(scope: &mut Scope<'_>, s: &[u16], lang: String, upper: bool) -> Result<Pinned<kernel::String>> {
    let intl = intl()?;
    let lang = if lang.is_empty() { intl.default_locale() } else { lang };
    let units = case_map(intl, s, &lang, upper).map_err(Error::Message)?;
    kernel::String::from_utf16(scope, &units)?.pin()
}

/// String.prototype.normalize
#[lith::export(intl = "normalize")]
fn intl_normalize_text(scope: &mut Scope<'_>, s: &[u16], form: String) -> Result<Pinned<kernel::String>> {
    let units = normalize(intl()?, s, &form).map_err(Error::Message)?;
    kernel::String::from_utf16(scope, &units)?.pin()
}

// ---- DisplayNames ----------------------------------------------------------------------------------------------

#[lith::export(intl = "display")]
fn intl_display_locale(locales: Vec<String>) -> Result<String> {
    Ok(intl()?.resolve(&locales, &[]).tag)
}

/// Invalid codes are errors. Missing names use the requested TS fallback.
#[lith::export(intl = "display")]
fn intl_display_of(locale: String, kind: String, code: String, style: String, standard: bool) -> Result<Option<String>> {
    let intl = intl()?;
    let li = intl.resolve(&[locale], &[]);
    display_name(intl, &li, &kind, &code, &style, standard)
        .map_err(|_| crate::SysError::new("ERR_INTL_CODE", "intl", "invalid_argument").into())
}

// ---- Segmenter -------------------------------------------------------------------------------------------------

#[lith::export(intl = "segmenter")]
fn intl_segmenter_locale(locales: Vec<String>) -> Result<String> {
    Ok(intl()?.resolve(&locales, &[]).tag)
}

#[lith::export(intl = "segmenter", record = true)]
fn intl_segmenter_segment(locale: String, granularity: String, s: &[u16]) -> Result<IntlSegments> {
    let intl = intl()?;
    let li = intl.resolve(&[locale], &[]);
    let seg = segment(intl, &li, &granularity, s).map_err(Error::Message)?;
    Ok(IntlSegments { utf16_bounds: bounds(&seg.boundaries), word_like_bits: OwnedBytes::copy_from_slice(&seg.word_like_bits) })
}

// ---- Intl.Locale (core group) ---------------------------------------------------------------------------------

/// new Intl.Locale(tag, options): the canonical tag; empty when invalid (TS throws RangeError). An empty option string means not given (numeric is "true" / "false")
#[lith::export(intl = "core")]
#[allow(clippy::too_many_arguments)]
fn intl_core_locale_new(
    tag: String,
    language: String,
    script: String,
    region: String,
    calendar: String,
    collation: String,
    hour_cycle: String,
    case_first: String,
    numeric: String,
    numbering_system: String,
) -> Result<String> {
    let o = LocaleOptions { language, script, region, calendar, collation, hour_cycle, case_first, numeric, numbering_system };
    Ok(locale_new(&tag, &o).unwrap_or_default())
}

#[lith::export(intl = "core", record = true)]
fn intl_core_locale_info(tag: String) -> Result<IntlLocaleInfo> {
    let fields = locale_info(&tag).unwrap_or_default();
    let some = |s: String| (!s.is_empty()).then_some(s);
    Ok(IntlLocaleInfo {
        base_name: fields.base_name,
        language: fields.language,
        script: some(fields.script),
        region: some(fields.region),
        calendar: some(fields.calendar),
        collation: some(fields.collation),
        hour_cycle: some(fields.hour_cycle),
        case_first: some(fields.case_first),
        numbering_system: some(fields.numbering_system),
        numeric: fields.numeric,
    })
}

#[lith::export(intl = "core")]
fn intl_core_locale_expand(tag: String, maximize: bool) -> Result<String> {
    Ok(intl()?.locale_expand(&tag, maximize).unwrap_or(tag))
}

/// supportedValuesOf("timeZone")
#[lith::export(intl = "datetime")]
fn intl_datetime_zones() -> Result<Vec<String>> {
    lith_intl::text::time_zones(intl()?).map_err(Error::Message)
}

#[lith::export(intl = "datetime")]
fn intl_datetime_zone_id(name: String) -> Result<Option<String>> {
    lith_intl::datetime::zone_id(intl()?, &name).map_err(Error::Message)
}

#[lith::export(intl = "datetime")]
fn intl_datetime_zone_offset(name: String, millis: f64) -> Result<Option<i32>> {
    lith_intl::datetime::zone_offset(intl()?, &name, millis).map_err(Error::Message)
}

#[lith::export(intl = "datetime")]
fn intl_datetime_zone_transition(name: String, epoch_secs: f64, subsec_ns: i32, next: bool) -> Result<Option<f64>> {
    lith_intl::datetime::zone_transition(intl()?, &name, epoch_secs, subsec_ns, next).map_err(Error::Message)
}

#[lith::class]
#[repr(C)]
pub struct Intl {}

#[lith::record]
#[derive(Default)]
pub struct CalendarDate {
    valid: bool,
    era: Option<String>,
    era_year: Option<f64>,
    month_code: String,
    year: f64,
    month: u32,
    day: u32,
    day_of_year: u32,
    days_in_month: u32,
    days_in_year: u32,
    months_in_year: u32,
    leap: bool,
}

#[lith::methods]
impl Intl {
    pub fn calendar_shift(id: String, days: i32, years: i32, months: i32, reject: bool) -> Option<i32> {
        lith_intl::datetime::calendar_shift(&id, days, years, months, reject)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn calendar_from_fields(
        id: String,
        has_year: bool,
        year: i32,
        era: String,
        has_era_year: bool,
        era_year: i32,
        has_month: bool,
        month: i32,
        month_code: String,
        has_day: bool,
        day: i32,
        reject: bool,
    ) -> Option<i32> {
        lith_intl::datetime::calendar_from_fields(
            &id, has_year, year, &era, has_era_year, era_year, has_month, month, &month_code, has_day, day, reject,
        )
    }

    pub fn calendar_diff(id: String, days1: i32, days2: i32, largest_unit: u32) -> Option<Vec<i32>> {
        lith_intl::datetime::calendar_diff(&id, days1, days2, largest_unit).map(|a| a.to_vec())
    }

    #[lith(record)]
    pub fn calendar_date(id: String, days: i32) -> CalendarDate {
        lith_intl::datetime::calendar_date(&id, days).map(|d| CalendarDate {
            valid: true,
            era: d.era,
            era_year: d.era_year.map(f64::from),
            month_code: d.month_code,
            year: d.year.into(),
            month: d.month.into(),
            day: d.day.into(),
            day_of_year: d.day_of_year.into(),
            days_in_month: d.days_in_month.into(),
            days_in_year: d.days_in_year.into(),
            months_in_year: d.months_in_year.into(),
            leap: d.leap,
        }).unwrap_or_default()
    }
}
