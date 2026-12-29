//! Intl.NumberFormat: style (decimal / percent / currency / unit), notation (standard / scientific / engineering / compact),
//! ICU templates write directly into the output. Intercept the decimal field to
//! apply ECMA-402 precision and grouping without formatting and searching twice.
use crate::digits::magnitude;
use crate::parts::{decimal_part, Parts};
use crate::plural::decimal_of;
use crate::{Digits, Intl, LocaleInfo};
use fixed_decimal::{Decimal, Sign, SignDisplay};
use icu::decimal::options::{CompactDecimalFormatterOptions, DecimalFormatterOptions, GroupingStrategy};
use icu::decimal::{CompactDecimalFormatter, DecimalFormatter};
use icu::experimental::dimension::currency::formatter::CurrencyFormatter;
use icu::experimental::dimension::currency::options::{CurrencyFormatterOptions, CurrencyUsage};
use icu::experimental::dimension::currency::CurrencyType;
use icu::experimental::dimension::provider::percent::DecimalPercentV1;
use icu::experimental::dimension::provider::currency::fractions::{CurrencyFractionsV1, Rounding};
use icu::experimental::dimension::provider::units::categorized_display_names as un;
use icu::experimental::dimension::provider::units::display_names::UnitsDisplayNames;
use icu::locale::extensions::unicode::{key, Value};
use icu::locale::Locale;
use icu::plurals::{PluralRuleType, PluralRules};
use icu_provider::marker::ErasedMarker;
use icu_provider::prelude::*;
use writeable::Writeable;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notation {
    Standard,
    Scientific,
    Engineering,
    CompactShort,
    CompactLong,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CurrencyDisplay {
    Symbol,
    NarrowSymbol,
    Code,
    Name,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnitDisplay {
    Short,
    Narrow,
    Long,
}

/// Construction parameters (the TS side has read, validated and defaulted them per ECMA-402)
#[derive(Clone, Debug)]
pub struct Options {
    pub numbering_system: String,
    pub style: Style,
    pub notation: Notation,
    pub grouping: GroupingStrategy,
    pub sign_display: SignDisplay,
    pub digits: Digits,
}

#[derive(Clone, Debug)]
pub enum Style {
    Decimal,
    Percent,
    Currency { code: String, display: CurrencyDisplay, accounting: bool },
    Unit { unit: String, display: UnitDisplay },
}

enum StyleFmt {
    Decimal,
    Percent(DataPayload<DecimalPercentV1>),
    Currency(CurrencyFormatter<DecimalFormatter>),
    Unit { names: Option<DataPayload<ErasedMarker<UnitsDisplayNames<'static>>>>, rules: PluralRules, fallback: String },
}

pub struct NumberFormat {
    pub locale: LocaleInfo,
    pub numbering_system: String,
    pub options: Options,
    dec: DecimalFormatter,
    dec_default: DecimalFormatter,
    compact: Option<CompactDecimalFormatter>,
    style: StyleFmt,
    minus: String,
    plus: String,
}

/// Values of useGrouping (always / auto / min2 / false)
pub fn grouping(s: &str) -> GroupingStrategy {
    match s {
        "always" => GroupingStrategy::Always,
        "min2" => GroupingStrategy::Min2,
        "false" => GroupingStrategy::Never,
        _ => GroupingStrategy::Auto,
    }
}

/// Values of signDisplay (auto / never / always / exceptZero / negative)
pub fn sign_display(s: &str) -> SignDisplay {
    match s {
        "always" => SignDisplay::Always,
        "never" => SignDisplay::Never,
        "exceptZero" => SignDisplay::ExceptZero,
        "negative" => SignDisplay::Negative,
        _ => SignDisplay::Auto,
    }
}

/// Name of a numbering system (recognized by its zero glyph)
fn numbering_system_of(zero: char) -> &'static str {
    match zero {
        '0' => "latn",
        '\u{1E950}' => "adlm",
        '\u{11136}' => "cakm",
        '\u{07C0}' => "nkoo",
        '\u{1C50}' => "olck",
        '\u{A620}' => "vaii",
        '\u{0660}' => "arab",
        '\u{06F0}' => "arabext",
        '\u{09E6}' => "beng",
        '\u{0966}' => "deva",
        '\u{0E50}' => "thai",
        '\u{FF10}' => "fullwide",
        '\u{3007}' => "hanidec",
        '\u{0AE6}' => "gujr",
        '\u{0A66}' => "guru",
        '\u{0CE6}' => "knda",
        '\u{0D66}' => "mlym",
        '\u{0B66}' => "orya",
        '\u{0BE6}' => "tamldec",
        '\u{0C66}' => "telu",
        '\u{0ED0}' => "laoo",
        '\u{1040}' => "mymr",
        '\u{17E0}' => "khmr",
        '\u{0F20}' => "tibt",
        _ => "latn",
    }
}

/// Default fraction digits of a currency (ISO 4217, ICU4X CurrencyFractions)
pub fn currency_digits(intl: &Intl, code: &str) -> u32 {
    currency_fraction(intl, code).map(|(d, _)| d as u32).unwrap_or(2)
}

fn currency_type(code: &str) -> Option<CurrencyType> {
    CurrencyType::try_from_str(&code.to_ascii_lowercase()).ok()
}

fn currency_fraction(intl: &Intl, code: &str) -> Option<(u8, Rounding)> {
    let cur = currency_type(code)?;
    let p: DataResponse<CurrencyFractionsV1> = intl.provider().load(Default::default()).ok()?;
    let info = p.payload.get().resolve(cur);
    Some((info.digits, info.rounding))
}

fn load_units(intl: &Intl, locale: &Locale, attr: &str) -> Option<DataPayload<ErasedMarker<UnitsDisplayNames<'static>>>> {
    let attr = DataMarkerAttributes::try_from_str(attr).ok()?;
    let dl = DataLocale::from(locale);
    let req = DataRequest { id: DataIdentifierBorrowed::for_marker_attributes_and_locale(attr, &dl), ..Default::default() };
    let p = intl.provider();
    // A unit can move from Core to Extended between locales. A root
    // abbreviation in one marker must not mask a localized name in another.
    let mut fallback = None;
    macro_rules! try_marker {
        ($($m:ty),*) => {
            $(if let Ok(r) = DataProvider::<$m>::load(&p, req) {
                let resolved = r.metadata.locale.as_ref().unwrap_or(&dl);
                if resolved == &dl { return Some(r.payload.cast()); }
                if fallback.is_none() || resolved.language == dl.language {
                    fallback = Some(r.payload.cast());
                }
            })*
        };
    }
    try_marker!(
        un::UnitsNamesLengthCoreV1, un::UnitsNamesLengthExtendedV1, un::UnitsNamesLengthOutlierV1,
        un::UnitsNamesMassCoreV1, un::UnitsNamesMassExtendedV1, un::UnitsNamesMassOutlierV1,
        un::UnitsNamesDurationCoreV1, un::UnitsNamesDurationExtendedV1, un::UnitsNamesDurationOutlierV1,
        un::UnitsNamesVolumeCoreV1, un::UnitsNamesVolumeExtendedV1, un::UnitsNamesVolumeOutlierV1,
        un::UnitsNamesAreaCoreV1, un::UnitsNamesAreaExtendedV1, un::UnitsNamesAreaOutlierV1
    );
    fallback
}

// ICU4X DecimalFormatter only formats finite decimals. Supply the missing
// CLDR NaN symbols for the resolved locale (Node 26, ICU 78).
fn nan_symbol(locale: &Locale) -> &'static str {
    let id = &locale.id;
    let script = id.script.as_ref().map(|s| s.as_str());
    match id.language.as_str() {
        "zh" if script == Some("Hant") || (script.is_none() &&
            matches!(id.region.as_ref().map(|r| r.as_str()), Some("TW" | "HK" | "MO"))) => "非數值",
        "yue" if script == Some("Hans") => "非数值",
        "yue" => "非數值",
        "am" => "በቁጥር\u{a0}ሊገለጽ\u{a0}የማይችል",
        "ar" | "ars" => "ليس\u{a0}رقمًا",
        "ast" => "ND",
        "ce" => "Терхьаш\u{a0}дац",
        "cv" => "хисеп\u{a0}мар",
        "dz" => "ཨང་མད",
        "ee" => "mnn",
        "fa" => "ناعدد",
        "fi" => "epäluku",
        "ga" => "Nuimh",
        "hy" => "ՈչԹ",
        "ka" => "არ\u{a0}არის\u{a0}რიცხვი",
        "kk" => "сан\u{a0}емес",
        "ky" => "сан\u{a0}эмес",
        "lo" => "ບໍ່\u{200b}ແມ່ນ\u{200b}ໂຕ\u{200b}ເລກ",
        "lv" => "NS",
        "my" => "ဂဏန်းမဟုတ်သော",
        "os" => "НН",
        "ru" => "не\u{a0}число",
        "sah" => "чыыһыла\u{a0}буотах",
        "smn" => "epiloho",
        "so" => "MaL",
        "syr" => "ܠܝܬ\u{a0}ܡܢܝܢܐ",
        "tk" => "san\u{a0}däl",
        "to" => "TF",
        "uz" if script == Some("Cyrl") => "ҳақиқий\u{a0}сон\u{a0}эмас",
        "uz" => "son\u{a0}emas",
        _ => "NaN",
    }
}

impl NumberFormat {
    pub fn new(intl: &Intl, locale: LocaleInfo, options: Options) -> Result<Self, String> {
        let err = |e: DataError| format!("Intl.NumberFormat: {e}");
        let mut data_locale = locale.locale.clone();
        if !options.numbering_system.is_empty() {
            if let Ok(v) = Value::try_from_str(&options.numbering_system) {
                data_locale.extensions.unicode.keywords.set(key!("nu"), v);
            }
        }
        let p = intl.provider();
        let prefs = (&data_locale).into();
        let mut dopts = DecimalFormatterOptions::default();
        dopts.grouping_strategy = Some(options.grouping);
        let dec = DecimalFormatter::try_new_unstable(&p, prefs, dopts).map_err(err)?;
        let dec_default = DecimalFormatter::try_new_unstable(&p, prefs, Default::default()).map_err(err)?;
        let compact = match options.notation {
            Notation::CompactShort | Notation::CompactLong => {
                let mut copts = CompactDecimalFormatterOptions::default();
                copts.grouping_strategy = Some(GroupingStrategy::Auto);
                Some(if options.notation == Notation::CompactShort {
                    CompactDecimalFormatter::try_new_short_unstable(&p, (&data_locale).into(), copts).map_err(err)?
                } else {
                    CompactDecimalFormatter::try_new_long_unstable(&p, (&data_locale).into(), copts).map_err(err)?
                })
            }
            _ => None,
        };
        let style = match &options.style {
            Style::Decimal => StyleFmt::Decimal,
            Style::Percent => {
                // FormattedPercent implements only write_to, which erases all part
                // annotations. Interpolate its CLDR pattern with a typed decimal.
                let locale = DataLocale::from(&data_locale);
                let req = DataRequest { id: DataIdentifierBorrowed::for_locale(&locale), ..Default::default() };
                StyleFmt::Percent(p.load(req).map_err(err)?.payload)
            },
            Style::Currency { code, display, accounting } => {
                let cur = currency_type(code).ok_or_else(|| format!("Invalid currency code : {code}"))?;
                let cprefs = (&data_locale).into();
                let usage = if *accounting { CurrencyUsage::Accounting } else { CurrencyUsage::Standard };
                let copts = CurrencyFormatterOptions::from(usage);
                let fmt = match display {
                    CurrencyDisplay::Symbol => CurrencyFormatter::try_new_symbol_unstable(&p, cprefs, cur, copts),
                    CurrencyDisplay::NarrowSymbol => CurrencyFormatter::try_new_symbol_narrow_unstable(&p, cprefs, cur, copts),
                    CurrencyDisplay::Code => CurrencyFormatter::try_new_code_unstable(&p, cprefs, cur, copts),
                    CurrencyDisplay::Name => CurrencyFormatter::try_new_name_unstable(&p, cprefs, cur),
                }
                .map_err(err)?;
                StyleFmt::Currency(fmt)
            }
            Style::Unit { unit, display } => {
                let width = match display {
                    UnitDisplay::Short => "short-",
                    UnitDisplay::Narrow => "narrow-",
                    UnitDisplay::Long => "long-",
                };
                let names = load_units(intl, &data_locale, &format!("{width}{unit}"));
                let rules = PluralRules::try_new_unstable(&p, (&data_locale).into(), PluralRuleType::Cardinal.into()).map_err(err)?;
                StyleFmt::Unit { names, rules, fallback: unit.clone() }
            }
        };
        // The locale's plus and minus signs (parts of formatting ±1 with DecimalFormatter)
        let mut minus = String::new();
        let mut plus = String::new();
        for (d, out) in [("-1", &mut minus), ("+1", &mut plus)] {
            let mut ps = Parts::new(true);
            ps.write(&dec_default.format(&d.parse::<Decimal>().unwrap()), decimal_part);
            for (t, v) in ps.iter() {
                if t == "minusSign" || t == "plusSign" {
                    *out = v.to_string();
                }
            }
        }
        let zero = dec_default.format_to_string(&Decimal::from(0)).chars().next().unwrap_or('0');
        let numbering_system = numbering_system_of(zero).to_string();
        Ok(NumberFormat { locale, numbering_system, options, dec, dec_default, compact, style, minus, plus })
    }

    /// Formats a number (a JS Number)
    pub fn format_f64(&self, x: f64, parts: bool) -> Parts {
        // -0 keeps its sign: ECMA-402 formats it "-0" (signDisplay auto / always / negative-aware rules live in apply_sign_display)
        match decimal_of(x) {
            Some(d) => self.format_decimal(d, parts),
            None => self.non_finite(x, parts),
        }
    }

    /// Formats a decimal string (ES2023: exact decimal, not through Number); None when not a valid number
    pub fn format_str(&self, s: &str, parts: bool) -> Option<Parts> {
        let t = s.trim();
        match t {
            "Infinity" | "+Infinity" => return Some(self.non_finite(f64::INFINITY, parts)),
            "-Infinity" => return Some(self.non_finite(f64::NEG_INFINITY, parts)),
            _ => {}
        }
        let d = Decimal::try_from_str(t).ok()?;
        Some(self.format_decimal(d, parts))
    }

    fn signs(&self) -> [(&str, &'static str); 2] {
        [(self.minus.as_str(), "minusSign"), (self.plus.as_str(), "plusSign")]
    }

    fn non_finite(&self, x: f64, parts: bool) -> Parts {
        let mut out = Parts::new(parts);
        let mut sign = if x.is_nan() {
            Sign::None
        } else if x < 0.0 {
            Sign::Negative
        } else {
            Sign::None
        };
        sign = match (self.options.sign_display, sign) {
            (SignDisplay::Never, _) => Sign::None,
            // V8: with always, NaN carries + too (+NaN); with exceptZero it does not
            (SignDisplay::Always, Sign::None) => Sign::Positive,
            (SignDisplay::ExceptZero, Sign::None) if !x.is_nan() => Sign::Positive,
            (_, s) => s,
        };
        let core = if x.is_nan() { ("nan", nan_symbol(&self.locale.locale)) } else { ("infinity", "∞") };
        // Only the sign and affixes come from this placeholder. Non-finite
        // operands select the default unit pattern in every locale.
        let placeholder = Decimal::from(2).with_sign(sign);
        self.style_wrap(&placeholder, false, &mut out, |out| out.push(core.0, core.1));
        out
    }

    pub fn format_decimal(&self, mut x: Decimal, parts: bool) -> Parts {
        if matches!(self.options.style, Style::Percent) {
            x.multiply_pow10(2);
        }
        let digits = &self.options.digits;
        let mut out = Parts::new(parts);
        match self.options.notation {
            Notation::Standard => {
                let mut r = digits.apply(&x);
                r.apply_sign_display(self.options.sign_display);
                if matches!(self.style, StyleFmt::Decimal) {
                    out.write(&self.dec.format(&r), decimal_part);
                } else {
                    self.style_wrap(&r, true, &mut out, |out| self.core(&r, out));
                }
            }
            Notation::CompactShort | Notation::CompactLong => {
                let cf = self.compact.as_ref().unwrap();
                let (sig, exp) = self.scaled(&x, |m| cf.compact_exponent_for_magnitude(m) as i16);
                let mut r = sig.clone();
                r.apply_sign_display(self.options.sign_display);
                self.style_wrap(&r, true, &mut out, |out| {
                    let abs = r.clone().with_sign(Sign::None);
                    if exp != 0 {
                        if let Ok(w) = cf.format_with_exponent(&abs, exp as u8) {
                            // Some patterns (French “mille”) omit the number.
                            template(&w, "compact", &[], out, |out| self.core(&r, out));
                            return;
                        }
                    }
                    self.core(&r, out);
                });
            }
            Notation::Scientific | Notation::Engineering => {
                let eng = self.options.notation == Notation::Engineering;
                let (sig, exp) = self.scaled(&x, |m| if eng { m.div_euclid(3) * 3 } else { m });
                let mut r = sig;
                r.apply_sign_display(self.options.sign_display);
                self.style_wrap(&r, true, &mut out, |out| {
                    self.core(&r, out);
                    out.push("exponentSeparator", "E");
                    if exp < 0 {
                        out.push("exponentMinusSign", &self.minus);
                    }
                    out.write(&self.dec_default.format(&Decimal::from(exp.unsigned_abs() as u32)), |_| Some("exponentInteger"));
                });
            }
        }
        out
    }

    /// Compact / scientific: chooses the exponent by magnitude, scales, rounds; rechooses when rounding carries into the next magnitude (ECMA-402 ComputeExponent)
    fn scaled(&self, x: &Decimal, exponent_for: impl Fn(i16) -> i16) -> (Decimal, i16) {
        if x.absolute.is_zero() {
            return (self.options.digits.apply(x), 0);
        }
        let m = magnitude(x);
        let mut exp = exponent_for(m);
        let mut r = self.options.digits.apply(&pow10(x, -exp));
        if magnitude(&r) + exp > m {
            let e2 = exponent_for(m + 1);
            if e2 != exp {
                exp = e2;
                r = self.options.digits.apply(&pow10(x, -exp));
            }
        }
        (r, exp)
    }

    /// Parts of the number itself (without the sign)
    fn core(&self, r: &Decimal, out: &mut Parts) {
        out.write(&self.dec.format(&r.clone().with_sign(Sign::None)), decimal_part);
    }

    fn style_wrap(&self, signed: &Decimal, finite: bool, out: &mut Parts, body: impl FnOnce(&mut Parts)) {
        let all = self.signs();
        let signs: &[(&str, &'static str)] = if signed.sign == Sign::None { &[] } else { &all };
        match &self.style {
            StyleFmt::Decimal => template(&self.dec.format(signed), "literal", signs, out, body),
            StyleFmt::Currency(fmt) => template(&fmt.format_fixed_decimal(signed), "currency", signs, out, body),
            StyleFmt::Percent(data) => {
                let pat = data.get();
                let abs = signed.clone().with_sign(Sign::None);
                let value = self.dec.format(&abs);
                match signed.sign {
                    Sign::None => template(&pat.unsigned_pattern.interpolate([value]), "percentSign", signs, out, body),
                    sign => {
                        let symbol = if sign == Sign::Negative { &pat.minus_sign } else { &pat.plus_sign };
                        template(&pat.signed_pattern.interpolate((value, symbol)), "percentSign", signs, out, body);
                    }
                }
            }
            StyleFmt::Unit { names, rules, fallback } => {
                template(&self.dec.format(signed), "literal", signs, out, |out| {
                    if let Some(n) = names {
                        let abs = signed.clone().with_sign(Sign::None);
                        let pat = if finite { n.get().get((&abs).into(), rules) } else { n.get().elements.get_default().1 };
                        template(&pat.interpolate((self.dec.format(&abs),)), "unit", &[], out, body);
                    } else {
                        body(out);
                        out.push("literal", " ");
                        out.push("unit", fallback);
                    }
                });
            }
        }
    }
}

use std::fmt;
use writeable::{Part, PartsWrite};

// Replace the entire decimal (including nested grouping, decimal point and
// fraction) at its first field. Surrounding literals retain ICU's write order.
struct Template<'a, F> {
    out: &'a mut Parts,
    kind: &'static str,
    signs: &'a [(&'a str, &'static str)],
    body: Option<F>,
}

impl<F> fmt::Write for Template<'_, F> {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        if self.out.bounds.is_empty() {
            self.out.text.push_str(s);
        } else if self.out.affix(s, self.kind, self.signs) {
            self.signs = &[];
        }
        Ok(())
    }
}

impl<F: FnOnce(&mut Parts)> PartsWrite for Template<'_, F> {
    type SubPartsWrite = Self;
    fn with_part(&mut self, part: Part, mut f: impl FnMut(&mut Self) -> fmt::Result) -> fmt::Result {
        match decimal_part(&part) {
            Some("integer" | "decimal" | "fraction" | "group") => {
                if let Some(body) = self.body.take() {
                    body(self.out);
                }
                Ok(())
            }
            _ => f(self),
        }
    }
}

fn template(w: &impl Writeable, kind: &'static str, signs: &[(&str, &'static str)], out: &mut Parts, body: impl FnOnce(&mut Parts)) {
    w.write_to_parts(&mut Template { out, kind, signs, body: Some(body) }).unwrap();
}

fn pow10(x: &Decimal, e: i16) -> Decimal {
    let mut y = x.clone();
    y.absolute.multiply_pow10(e);
    y
}
