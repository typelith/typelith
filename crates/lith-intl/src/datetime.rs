//! Intl.DateTimeFormat: Gregorian calendar, ICU4X semantic field sets (FieldSetBuilder for dateStyle / timeStyle, DateTimeFieldBag for component options, which is
//! the mapping of the ECMA-402 option bag). Time zone rules (UTC offsets, DST) come from the OS zoneinfo through jiff,
//! time zone names from ICU4X's CLDR data.
use crate::parts::Parts;
use crate::{Intl, LocaleInfo};
use icu::calendar::types::RataDie;
use icu::calendar::{Date, Gregorian};
use icu::datetime::fieldbag::field;
use icu::datetime::fieldbag::DateTimeFieldBag;
use icu::datetime::fieldsets::builder::{DateFields, FieldSetBuilder, ZoneStyle};
use icu::datetime::fieldsets::enums::CompositeFieldSet;
use icu::datetime::pattern::{DateTimePattern, FixedCalendarDateTimeNames};
use icu::datetime::options::{Length, TimePrecision, YearStyle};
use icu::datetime::{DateTimeFormatterPreferences, FixedCalendarDateTimeFormatter};
use fixed_decimal::Decimal;
use icu::decimal::options::{DecimalFormatterOptions, GroupingStrategy};
use icu::decimal::DecimalFormatter;
use icu::locale::preferences::extensions::unicode::keywords::{CalendarAlgorithm, HourCycle};
use icu::time::zone::{UtcOffset, ZoneNameTimestamp};
use icu::time::{Time, TimeZone, TimeZoneInfo, ZonedDateTime};
use writeable::Part;
use icu::datetime::provider::pattern::GenericPatternItem;
use icu::datetime::provider::semantic_skeletons::{DatetimePatternsGlueV1, marker_attrs};
use icu_provider::prelude::*;

/// Options (read and validated by the TS side per ECMA-402; an empty string means not given)
#[derive(Default, Clone)]
pub struct Options {
    pub date_style: String,
    pub time_style: String,
    pub weekday: String,
    pub era: String,
    pub year: String,
    pub month: String,
    pub day: String,
    pub hour: String,
    pub minute: String,
    pub second: String,
    pub fractional_second_digits: u8,
    pub time_zone_name: String,
    /// h11 / h12 / h23 / h24, or empty (by language)
    pub hour_cycle: String,
    /// IANA name, offset (+05:30), or empty (local time zone)
    pub time_zone: String,
}

/// A resolved time zone
pub enum Zone {
    /// IANA time zone: rules from zoneinfo, names from ICU4X
    Iana { tz: jiff::tz::TimeZone, icu: TimeZone },
    /// Fixed offset (seconds)
    Fixed(i32),
}

/// What a `{ minute / second }` format without an hour asked for.
#[derive(Clone, Copy)]
struct HourlessTime {
    minute: bool,
    second: bool,
}

pub struct DateTimeFmt {
    pub locale: LocaleInfo,
    /// resolvedOptions().timeZone
    pub time_zone: String,
    /// resolvedOptions().hourCycle (when there is an hour field), else empty
    pub hour_cycle: &'static str,
    /// month, day, hour that must be padded to two digits
    pad: (bool, bool, bool),
    /// year must be written with two digits (year: "2-digit", or the dateStyle short pattern is yy): ICU4X years are only "full year / two digits within a window", with no per-field two-digit request
    year2: bool,
    /// Write "GMT" as the short zone name at offset 0
    gmt_short: bool,
    zh_zone_hour: bool,
    /// No `hour` field but a `minute` and / or `second` one (not a style): ICU4X only has hh:mm[:ss] time fields, so the hour (and the
    /// minute / day period it was not asked for) is cut out of its output after the fact.
    hourless: Option<HourlessTime>,
    /// hourCycle h24 (ICU4X has no h24: format as h23 and then change the midnight hour 0 / 00 to 24 in local digits)
    h24: bool,
    /// The numbering system's digits 0..9, from the decimal formatter of the same preferences ICU4X formats the fields with:
    /// 2-digit fields pad with `digits[0]` (never an ASCII "0" next to Arabic-Indic / Bengali / Han digits).
    digits: [char; 10],
    zone: Zone,
    /// The name of the era in the width that `era` asks for. The patterns of ICU4X only have the abbreviated one.
    era: Option<(DateTimePattern, Box<Names>)>,
    fmt: DateFormat,
}

type Names = FixedCalendarDateTimeNames<Gregorian>;
type LocalFormat = FixedCalendarDateTimeFormatter<Gregorian, CompositeFieldSet>;
enum DateFormat {
    Local(Box<LocalFormat>),
    Iso(DateTimePattern, Box<Names>, Option<Box<(LocalFormat, DataPayload<DatetimePatternsGlueV1>)>>),
}

/// "+05:30" / "-0800" / "+08" → seconds; None when not an offset string
pub fn parse_offset(s: &str) -> Option<i32> {
    let b = s.as_bytes();
    let sign = match b.first()? {
        b'+' => 1,
        b'-' => -1,
        _ => return None,
    };
    let digits = |x: &[u8]| -> Option<i32> {
        if x.len() == 2 && x.iter().all(u8::is_ascii_digit) {
            Some(((x[0] - b'0') * 10 + (x[1] - b'0')) as i32)
        } else {
            None
        }
    };
    let (h, m) = match b.len() {
        3 => (digits(&b[1..3])?, 0),
        5 => (digits(&b[1..3])?, digits(&b[3..5])?),
        6 if b[3] == b':' => (digits(&b[1..3])?, digits(&b[4..6])?),
        _ => return None,
    };
    if h > 23 || m > 59 {
        return None;
    }
    Some(sign * (h * 3600 + m * 60))
}

fn offset_name(secs: i32) -> String {
    let a = secs.abs();
    format!("{}{:02}:{:02}", if secs < 0 { '-' } else { '+' }, a / 3600, a % 3600 / 60)
}

/// The system zone's IANA name; one without a name that is at offset 0 for good (a copied UTC file, TZ=UTC0) is UTC.
fn system_name(tz: &jiff::tz::TimeZone) -> Option<String> {
    if let Some(name) = tz.iana_name() {
        return Some(name.to_string());
    }
    let now = jiff::Timestamp::now();
    (tz.to_offset(now).seconds() == 0 && tz.preceding(now).next().is_none() && tz.following(now).next().is_none()).then(|| "UTC".into())
}

/// What a system zone without an IANA name (a copied /etc/localtime, TZ=CST-8) is called: its offset now.
fn current_offset(tz: &jiff::tz::TimeZone) -> String {
    offset_name(tz.to_offset(jiff::Timestamp::now()).seconds())
}

/// ECMA-402's UTC family (CanonicalizeTimeZoneName gives "UTC" for all of them)
fn is_utc(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "utc" | "etc/utc" | "etc/gmt" | "gmt" | "etc/uct" | "uct" | "etc/universal" | "universal" | "etc/zulu" | "zulu"
            | "etc/greenwich" | "greenwich" | "etc/gmt0" | "gmt0" | "etc/gmt+0" | "gmt+0" | "etc/gmt-0" | "gmt-0"
    )
}

/// Resolves a time zone: returns (resolvedOptions().timeZone, Zone); None when unknown (TS throws RangeError)
pub fn resolve_zone(intl: &Intl, name: &str) -> Result<Option<(String, Zone)>, String> {
    if let Some(secs) = parse_offset(name) {
        return Ok(Some((offset_name(secs), Zone::Fixed(secs))));
    }
    let parser = intl.iana().map_err(|e| format!("Intl.DateTimeFormat: {e}"))?;
    let parser = parser.as_borrowed();
    let (lookup, system) = if name.is_empty() {
        let tz = jiff::tz::TimeZone::system();
        match system_name(&tz) {
            Some(lookup) => (lookup, Some(tz)),
            // the zone keeps its rules; only its name is made up
            None => return Ok(Some((current_offset(&tz), Zone::Iana { tz, icu: TimeZone::UNKNOWN }))),
        }
    } else {
        (name.to_string(), None)
    };
    let parsed = parser.parse(&lookup);
    if is_utc(&lookup) {
        let tz = jiff::tz::TimeZone::UTC;
        return Ok(Some(("UTC".into(), Zone::Iana { tz, icu: parser.parse("Etc/UTC").time_zone })));
    }
    let known = parsed.time_zone != TimeZone::UNKNOWN;
    let tz = match system {
        Some(tz) => tz,
        None => {
            if !known {
                return Ok(None);
            }
            // zoneinfo may have only the canonical name or only an alias: try it as is, then canonical
            match jiff::tz::TimeZone::get(parsed.normalized).or_else(|_| jiff::tz::TimeZone::get(parsed.canonical)) {
                Ok(tz) => tz,
                Err(_) => return Ok(None),
            }
        }
    };
    let resolved = if known {
        if is_utc(parsed.canonical) { "UTC".to_string() } else { parsed.canonical.to_string() }
    } else {
        lookup
    };
    Ok(Some((resolved, Zone::Iana { tz, icu: parsed.time_zone })))
}

fn bag_of(o: &Options) -> DateTimeFieldBag {
    let mut b = DateTimeFieldBag::default();
    b.weekday = match o.weekday.as_str() {
        "long" => Some(field::Weekday::Long),
        "short" => Some(field::Weekday::Short),
        "narrow" => Some(field::Weekday::Narrow),
        _ => None,
    };
    b.era = match o.era.as_str() {
        "long" => Some(field::Era::Long),
        "short" => Some(field::Era::Short),
        "narrow" => Some(field::Era::Narrow),
        _ => None,
    };
    b.year = match o.year.as_str() {
        "numeric" => Some(field::Year::Numeric),
        "2-digit" => Some(field::Year::TwoDigit),
        _ => None,
    };
    b.month = match o.month.as_str() {
        "numeric" => Some(field::Month::Numeric),
        "2-digit" => Some(field::Month::Numeric),
        "long" => Some(field::Month::Long),
        "short" => Some(field::Month::Short),
        "narrow" => Some(field::Month::Narrow),
        _ => None,
    };
    b.day = match o.day.as_str() {
        "numeric" => Some(field::Day::Numeric),
        "2-digit" => Some(field::Day::Numeric),
        _ => None,
    };
    b.hour = match o.hour.as_str() {
        "numeric" => Some(field::Hour::Numeric),
        "2-digit" => Some(field::Hour::Numeric),
        _ => None,
    };
    b.minute = match o.minute.as_str() {
        "numeric" => Some(field::Minute::Numeric),
        "2-digit" => Some(field::Minute::TwoDigit),
        _ => None,
    };
    b.second = match o.second.as_str() {
        "numeric" => Some(field::Second::Numeric),
        "2-digit" => Some(field::Second::TwoDigit),
        _ => None,
    };
    b.fractional_second_digits = match o.fractional_second_digits {
        1 => Some(field::FractionalSecondDigits::F1),
        2 => Some(field::FractionalSecondDigits::F2),
        3 => Some(field::FractionalSecondDigits::F3),
        _ => None,
    };
    b.time_zone_name = match o.time_zone_name.as_str() {
        "short" => Some(field::TimeZoneName::ShortSpecific),
        "long" => Some(field::TimeZoneName::LongSpecific),
        "shortOffset" => Some(field::TimeZoneName::ShortOffset),
        "longOffset" => Some(field::TimeZoneName::LongOffset),
        "shortGeneric" => Some(field::TimeZoneName::ShortGeneric),
        "longGeneric" => Some(field::TimeZoneName::LongGeneric),
        _ => None,
    };
    if b.hour.is_some() {
        b.hour_kind = match o.hour_cycle.as_str() {
            "h11" | "h12" => Some(field::HourKind::Clock12),
            "h23" | "h24" => Some(field::HourKind::Clock24),
            _ => None,
        };
    }
    b
}

fn styles_of(o: &Options, include_date: bool) -> Result<CompositeFieldSet, String> {
    let mut b = FieldSetBuilder::new();
    let len = |s: &str| match s {
        "full" | "long" => Length::Long,
        "medium" => Length::Medium,
        _ => Length::Short,
    };
    if include_date && !o.date_style.is_empty() {
        b.length = Some(len(&o.date_style));
        b.date_fields = Some(if o.date_style == "full" { DateFields::YMDE } else { DateFields::YMD });
    }
    if !o.time_style.is_empty() {
        if b.length.is_none() {
            b.length = Some(len(&o.time_style));
        }
        b.time_precision = Some(if o.time_style == "short" { TimePrecision::Minute } else { TimePrecision::Second });
        b.zone_style = match o.time_style.as_str() {
            "full" => Some(ZoneStyle::SpecificLong),
            "long" => Some(ZoneStyle::SpecificShort),
            _ => None,
        };
    }
    if b.date_fields.is_some() {
        b.year_style = Some(YearStyle::NoEra);
    }
    b.build_composite().map_err(|e| format!("Intl.DateTimeFormat: {e:?}"))
}



/// The seconds that a time after `end` has to go back to come before it: whole cycles of 400 years, after which the
/// calendar repeats, weekdays included. jiff ends with the year 9999, and the yearly rules of a zone go on after it.
fn cycles_after(secs: i64, end: i64) -> i64 {
    const CYCLE: i64 = 146_097 * 86_400;
    if secs > end { (secs - end + CYCLE - 1) / CYCLE * CYCLE } else { 0 }
}

/// Offset of a time value (ms), at most 8.64e15 from the epoch. No zone has a rule before the first year of jiff.
fn offset_at(tz: &jiff::tz::TimeZone, ms: f64) -> i32 {
    let m = ms as i64;
    let m = m - cycles_after(m.div_euclid(1000), jiff::Timestamp::MAX.as_second() - 1) * 1000;
    let ts = jiff::Timestamp::from_millisecond(m.max(jiff::Timestamp::MIN.as_millisecond())).unwrap_or(jiff::Timestamp::UNIX_EPOCH);
    tz.to_offset(ts).seconds()
}

/// `pattern`, and the names of the locale that it needs.
fn named_pattern(intl: &Intl, prefs: DateTimeFormatterPreferences, pattern: &str) -> Result<(DateTimePattern, Box<Names>), String> {
    let pattern = DateTimePattern::try_from_pattern_str(pattern).map_err(|e| format!("Intl.DateTimeFormat: {e}"))?;
    let mut names = Names::try_new_unstable(&intl.provider(), prefs).map_err(|e| format!("Intl.DateTimeFormat: {e}"))?;
    names.load_for_pattern(&intl.provider(), &pattern).map_err(|e| format!("Intl.DateTimeFormat: {e}"))?;
    Ok((pattern, Box::new(names)))
}

/// The digits 0..9 of the numbering system the date-time preferences select (-u-nu, or the locale's default): ICU4X formats the
/// numeric fields with a decimal formatter built from these same preferences.
fn local_digits(intl: &Intl, prefs: &DateTimeFormatterPreferences) -> Result<[char; 10], String> {
    let mut o = DecimalFormatterOptions::default();
    o.grouping_strategy = Some(GroupingStrategy::Never);
    let dec = DecimalFormatter::try_new_unstable(&intl.provider(), prefs.into(), o).map_err(|e| format!("Intl.DateTimeFormat: {e}"))?;
    let mut digits = ['0'; 10];
    for (d, slot) in digits.iter_mut().enumerate() {
        *slot = dec.format_to_string(&Decimal::from(d as u32)).chars().next().unwrap_or('0');
    }
    Ok(digits)
}

fn part_name(p: &Part) -> Option<&'static str> {
    use icu::datetime::parts as dp;
    Some(match *p {
        dp::ERA => "era",
        dp::YEAR | dp::EXTENDED_YEAR => "year",
        dp::RELATED_YEAR => "relatedYear",
        dp::YEAR_NAME => "yearName",
        dp::MONTH => "month",
        dp::DAY => "day",
        dp::WEEKDAY => "weekday",
        dp::DAY_PERIOD => "dayPeriod",
        dp::HOUR => "hour",
        dp::MINUTE => "minute",
        dp::SECOND => "second",
        dp::TIME_ZONE_NAME => "timeZoneName",
        _ => return None,
    })
}

impl DateTimeFmt {
    pub fn new(intl: &Intl, locale: LocaleInfo, options: &Options) -> Result<Option<Self>, String> {
        let Some((time_zone, zone)) = resolve_zone(intl, &options.time_zone)? else {
            return Ok(None);
        };
        let styles = !options.date_style.is_empty() || !options.time_style.is_empty();
        let mut prefs = DateTimeFormatterPreferences::from(&locale.locale);
        // ICU4X has no h24: format as h23, and format() changes the midnight hour to 24
        prefs.hour_cycle = match options.hour_cycle.as_str() {
            "h11" => Some(HourCycle::H11),
            "h12" => Some(HourCycle::H12),
            "h23" | "h24" => Some(HourCycle::H23),
            _ => prefs.hour_cycle,
        };
        // ICU4X resolves ca-iso8601 to the regional calendar. ISO shares Gregorian
        // civil fields, but uses the CLDR root ISO date patterns in every locale.
        let iso = prefs.calendar_algorithm == Some(CalendarAlgorithm::Iso8601)
            && !options.date_style.is_empty();
        let fmt = if iso {
            let (pattern, names) = named_pattern(intl, prefs, match options.date_style.as_str() {
                "full" => "y MMMM d, EEEE",
                "long" => "y MMMM d",
                "medium" => "y MMM d",
                _ => "y-MM-dd",
            })?;
            // CLDR combines {1} (date) and {0} (time) using the date length.
            // Keep the locale's time/zone and connector even for an ISO date.
            let time = if options.time_style.is_empty() {
                None
            } else {
                use marker_attrs::{GlueType, PatternLength, pattern_marker_attr_for_glue};
                let length = match options.date_style.as_str() {
                    "short" => PatternLength::Short,
                    "medium" => PatternLength::Medium,
                    _ => PatternLength::Long,
                };
                let attr = pattern_marker_attr_for_glue(length, GlueType::DateTime);
                let dl = DataLocale::from(&locale.locale);
                let id = DataIdentifierBorrowed::for_marker_attributes_and_locale(attr, &dl);
                let glue = DataProvider::<DatetimePatternsGlueV1>::load(&intl.provider(), DataRequest { id, ..Default::default() })
                    .map_err(|e| format!("Intl.DateTimeFormat: {e}"))?.payload;
                let time = LocalFormat::try_new_unstable(&intl.provider(), prefs, styles_of(options, false)?)
                    .map_err(|e| format!("Intl.DateTimeFormat: {e}"))?;
                Some((time, glue))
            };
            DateFormat::Iso(pattern, names, time.map(Box::new))
        } else {
            let fset = if styles { styles_of(options, true)? } else { bag_of(options).to_composite_field_set() };
            DateFormat::Local(Box::new(FixedCalendarDateTimeFormatter::try_new_unstable(&intl.provider(), prefs, fset)
                .map_err(|e| format!("Intl.DateTimeFormat: {e}"))?))
        };
        // ICU4X field sets align only as a whole: if any of month / day / hour is 2-digit the other numeric fields are zero-padded too ("January 02"); V8 pads each field
        // by its own width. So 2-digit is given to ICU4X as numeric (numeric fields use the CLDR widths) and the 2-digit fields are padded after formatting
        let pad = (
            !styles && options.month == "2-digit",
            !styles && options.day == "2-digit",
            // ISO time patterns use two digits even in a 12-hour locale.
            iso || (!styles && options.hour == "2-digit"),
        );
        let zh = locale.locale.id.language.as_str() == "zh";
        let zh_zone_hour = !styles
            && zh
            && !options.hour.is_empty()
            && options.minute.is_empty()
            && !options.time_zone_name.is_empty();
        let gmt_short = !zh && (options.time_zone_name == "short" || (styles && options.time_style == "long"));
        let digits = local_digits(intl, &prefs)?;
        let hourless = (!styles && options.hour.is_empty() && (!options.minute.is_empty() || !options.second.is_empty()))
            .then_some(HourlessTime { minute: !options.minute.is_empty(), second: !options.second.is_empty() });
        let era = match options.era.as_str() {
            "long" => Some(named_pattern(intl, prefs, "GGGG")?),
            "narrow" => Some(named_pattern(intl, prefs, "GGGGG")?),
            _ => None,
        };
        let mut me = DateTimeFmt { locale, time_zone, hour_cycle: "", pad, year2: !styles && options.year == "2-digit", gmt_short, zh_zone_hour, hourless, h24: false, digits, zone, era, fmt };
        // dateStyle short: ICU4C always writes the pattern's yy as two digits; ICU4X writes the full year outside its two-digit window.
        // Probe a year inside the window: when the short pattern is yy there, it is yy for every year.
        if !iso && options.date_style == "short" {
            let p = me.parts_at(946_728_000_000.0, true, true);
            me.year2 = p.iter().find(|(t, _)| *t == "year").is_some_and(|(_, v)| v.chars().count() == 2);
        }
        let has_hour = !options.hour.is_empty() || (!options.time_style.is_empty());
        if has_hour {
            me.hour_cycle = me.probe_hour_cycle(options);
            if me.hour_cycle == "h24" {
                // The hour of 00:30 formatted as h23 is 0 / 00 in local digits
                let midnight = me.hour_at(0.0);
                me.h24 = !midnight.is_empty() && midnight.chars().all(|c| c == me.digits[0]);
            }
        }
        Ok(Some(me))
    }

    /// The hour cycle actually used: format 00:30 and 13:30 and look at the hour field
    fn probe_hour_cycle(&self, options: &Options) -> &'static str {
        let midnight = self.hour_at(0.0);
        let afternoon = self.hour_at(13.0);
        let twelve = afternoon.trim_start_matches(self.digits[0]).chars().eq([self.digits[1]]);
        let r = match (twelve, midnight.trim_start_matches(self.digits[0])) {
            (true, "") => "h11",
            (true, _) => "h12",
            (false, "24") => "h24",
            _ => "h23",
        };
        if options.hour_cycle == "h24" && r == "h23" {
            "h24"
        } else {
            r
        }
    }

    /// The hour part of h:30 UTC formatted
    fn hour_at(&self, h: f64) -> String {
        let p = self.parts_at(h * 3_600_000.0 + 1_800_000.0, true, true);
        let hour = p.iter().find(|(t, _)| *t == "hour").map(|(_, v)| v.to_string());
        hour.unwrap_or_default()
    }

    fn input(&self, ms: f64, utc: bool) -> ZonedDateTime<Gregorian, TimeZoneInfo<icu::time::zone::models::AtTime>> {
        let (off, icu_zone) = if utc {
            (0, TimeZone::UNKNOWN)
        } else {
            match &self.zone {
                Zone::Iana { tz, icu } => (offset_at(tz, ms), *icu),
                Zone::Fixed(s) => (*s, TimeZone::UNKNOWN),
            }
        };
        let local = ms as i64 + i64::from(off) * 1000;
        let days = local.div_euclid(86_400_000);
        let rem = local.rem_euclid(86_400_000);
        // 1970-01-01 is RD 719163; Date::from_rata_die covers ±999999 years (JS time values reach only ±275760)
        let date = Date::from_rata_die(RataDie::new(days + 719_163), Gregorian);
        let time = Time::try_new(
            (rem / 3_600_000) as u8,
            (rem / 60_000 % 60) as u8,
            (rem / 1000 % 60) as u8,
            (rem % 1000) as u32 * 1_000_000,
        )
        .unwrap_or(Time::start_of_day());
        let zone = icu_zone
            .with_offset(UtcOffset::try_from_seconds(off).ok())
            .with_zone_name_timestamp(ZoneNameTimestamp::from_epoch_seconds((ms / 1000.0).floor() as i64));
        ZonedDateTime { date, time, zone }
    }

    /// format / formatToParts: ms is a finite time value (TS does TimeClip and the NaN check first)
    pub fn format(&self, ms: f64, parts: bool) -> Parts {
        self.parts_at(ms, false, parts)
    }

    fn parts_at(&self, ms: f64, utc: bool, parts: bool) -> Parts {
        let input = self.input(ms, utc);
        // ICU can issue multiple writes for one field. Reuse one scratch buffer for
        // padding and zone normalization before committing the UTF-16 boundary.
        let mut run = String::new();
        let mut kind = "literal";
        let mut previous = "";
        let mut runs: Vec<(&'static str, String)> = Vec::new();
        let mut push = |ty, s: &str| {
            if ty != kind {
                if !(self.zh_zone_hour && previous == "timeZoneName" && kind == "literal" && run == " " && ty == "hour") {
                    self.flush(&mut runs, kind, &mut run);
                }
                previous = kind;
                kind = ty;
                run.clear();
            }
            run.extend(s.chars().map(|c| if c == '\u{202f}' { ' ' } else { c }));
        };
        match &self.fmt {
            DateFormat::Local(fmt) => crate::parts::collect(&fmt.format(&input), part_name, &mut push),
            DateFormat::Iso(pattern, names, time) => {
                let date = names.with_pattern_unchecked(pattern);
                let date = date.format(&input);
                if let Some((time, glue)) = time.as_deref() {
                    for item in glue.get().pattern.items.iter() {
                        match item {
                            GenericPatternItem::Placeholder(0) => crate::parts::collect(&time.format(&input), part_name, &mut push),
                            GenericPatternItem::Placeholder(1) => crate::parts::collect_pattern(&date, part_name, &mut push),
                            GenericPatternItem::Literal(c) => push("literal", c.encode_utf8(&mut [0; 4])),
                            _ => unreachable!("CLDR date/time placeholder"),
                        }
                    }
                } else {
                    crate::parts::collect_pattern(&date, part_name, &mut push);
                }
            }
        }
        self.flush(&mut runs, kind, &mut run);
        if let Some(h) = self.hourless {
            drop_hour(&mut runs, h);
        }
        if let Some((pattern, names)) = &self.era {
            for (_, name) in runs.iter_mut().filter(|(t, _)| *t == "era") {
                name.clear();
                let date = names.with_pattern_unchecked(pattern);
                crate::parts::collect_pattern(&date.format(&input), part_name, &mut |_, s| name.push_str(s));
            }
        }
        let mut out = Parts::new(parts);
        for (t, v) in &runs {
            out.push(t, v);
        }
        out
    }

    fn flush(&self, out: &mut Vec<(&'static str, String)>, t: &'static str, v: &mut String) {
        // one digit of the numbering system (counted in chars: "٣" is two UTF-8 bytes)
        let one_digit = |v: &str| {
            let mut cs = v.chars();
            cs.next().is_some_and(|c| self.digits.contains(&c)) && cs.next().is_none()
        };
        let zero = self.digits[0];
        match t {
            // V8 minutes and seconds are always two digits ("3:04:05 PM", also with minute: "numeric")
            // Without an hour a minute is two digits only next to a second, a second only next to a minute ("03:04", but "3" / "4" alone,
            // also for "2-digit": V8 does not pad them); ICU4X always writes hh:mm:ss digits, so the unwanted zero comes off
            "minute" | "second" if self.hourless.is_some() => {
                let h = self.hourless.unwrap();
                let wide = if t == "minute" { h.second } else { h.minute };
                let mut cs = v.chars();
                if !wide && cs.next() == Some(zero) && cs.next().is_some_and(|c| self.digits.contains(&c)) {
                    v.remove(0);
                }
            }
            "minute" | "second" if one_digit(v) => v.insert(0, zero),
            // year: "2-digit" is the last two digits of the (era) year, whatever the pattern ICU4X picked
            "year" if self.year2 && v.chars().count() != 2 && v.chars().all(|c| self.digits.contains(&c)) => {
                let n = v.chars().count();
                *v = v.chars().skip(n.saturating_sub(2)).collect();
                if v.chars().count() == 1 {
                    v.insert(0, zero);
                }
            }
            "month" if self.pad.0 && one_digit(v) => v.insert(0, zero),
            "day" if self.pad.1 && one_digit(v) => v.insert(0, zero),
            // h24: write the midnight hour (0 / 00) as 24, like V8 ("24:30", also "24" with 2-digit)
            // (from the digit table: 24 in hanidec digits is not zero + 2, zero + 4)
            "hour" if self.h24 && !v.is_empty() && v.chars().all(|c| c == zero) => *v = [self.digits[2], self.digits[4]].iter().collect(),
            "hour" if self.pad.2 && one_digit(v) => v.insert(0, zero),
            // Short zone name at offset 0 (timeZoneName: "short", timeStyle: "long"): V8 gives "GMT" (the GMT metazone short name of en and others,
            // fixed offset +00:00 counts as Etc/GMT too); ICU4X data has no such short name and falls back to "GMT+0"; zh is "GMT+0" anyway. shortOffset is "GMT+0" in both
            "timeZoneName" if self.gmt_short => {
                for zero in ["+00:00", "+0"] {
                    if let Some(head) = v.strip_suffix(zero) {
                        if head.chars().last().is_some_and(|c| c.is_alphabetic()) {
                            v.truncate(head.len());
                        }
                        break;
                    }
                }
            }
            _ => {}
        }
        out.push((t, std::mem::take(v)));
    }
}

/// Cuts the hour (and the minute / day period that was not asked for) out of ICU4X's hh:mm[:ss] output, with the literals that glued
/// them to what stays: "6:03 AM UTC" with only a minute becomes "3 UTC".
fn drop_hour(runs: &mut Vec<(&'static str, String)>, h: HourlessTime) {
    let time = |t: &str| matches!(t, "hour" | "minute" | "second");
    let mut gone = vec![false; runs.len()];
    for i in 0..runs.len() {
        let t = runs[i].0;
        let remove = match t {
            "hour" | "dayPeriod" => true,
            "minute" => !h.minute,
            "second" => !h.second,
            _ => false,
        };
        if !remove {
            continue;
        }
        gone[i] = true;
        if t == "dayPeriod" {
            if i >= 2 && runs[i - 1].0 == "literal" && time(runs[i - 2].0) {
                gone[i - 1] = true; // "3 AM": the space before it
            } else if i + 1 < runs.len() && runs[i + 1].0 == "literal" {
                gone[i + 1] = true; // "AM 3" / "午前3": the glue after it
            }
        } else if i + 2 < runs.len() && runs[i + 1].0 == "literal" && time(runs[i + 2].0) {
            gone[i + 1] = true; // the separator up to the next time field
        }
    }
    let mut i = 0;
    runs.retain(|_| {
        i += 1;
        !gone[i - 1]
    });
}

/// Temporal timeZoneId: accepts IANA names (case-normalized, preserving link names like Etc/UTC or US/Eastern)
/// and fixed offsets (+HH, +HHMM, +HH:MM, normalizing -00:00 to +00:00). Empty string resolves the system zone.
pub fn zone_id(intl: &Intl, name: &str) -> Result<Option<String>, String> {
    if !name.is_empty() {
        if let Some(secs) = parse_offset(name) {
            return Ok(Some(offset_name(secs)));
        }
    }
    let parser = intl.iana().map_err(|e| format!("Temporal: {e}"))?;
    let parser = parser.as_borrowed();
    let (lookup, is_system) = if name.is_empty() {
        let tz = jiff::tz::TimeZone::system();
        match system_name(&tz) {
            Some(lookup) => (lookup, true),
            None => return Ok(Some(current_offset(&tz))),
        }
    } else {
        (name.to_string(), false)
    };
    let parsed = parser.parse(&lookup);
    if parsed.time_zone == TimeZone::UNKNOWN {
        return Ok(if is_system { Some("UTC".into()) } else { None });
    }
    if !is_system
        && jiff::tz::TimeZone::get(parsed.normalized)
            .or_else(|_| jiff::tz::TimeZone::get(parsed.canonical))
            .is_err()
    {
        return Ok(None);
    }
    Ok(Some(parsed.normalized.to_string()))
}

/// Temporal uses the same zone resolver and transition data as DateTimeFormat.
pub fn zone_offset(intl: &Intl, name: &str, millis: f64) -> Result<Option<i32>, String> {
    Ok(resolve_zone(intl, name)?.map(|(_, zone)| match zone {
        Zone::Fixed(seconds) => seconds,
        Zone::Iana { tz, .. } => offset_at(&tz, millis),
    }))
}

/// Next (`next = true`) or previous (`next = false`) UTC offset transition strictly after/before
/// `(epoch_secs, subsec_ns)`. Returns the transition timestamp in exact integer epoch seconds.
pub fn zone_transition(
    intl: &Intl,
    name: &str,
    epoch_secs: f64,
    subsec_ns: i32,
    next: bool,
) -> Result<Option<f64>, String> {
    let Some((_, zone)) = resolve_zone(intl, name)? else {
        return Ok(None);
    };
    let Zone::Iana { tz, .. } = zone else {
        return Ok(None);
    };
    if !epoch_secs.is_finite() {
        return Ok(None);
    }
    const TEMPORAL_MAX_SECS: i64 = 8_640_000_000_000;
    // A zone with yearly rules has a transition within this time on either side.
    const TWO_YEARS: i64 = 2 * 366 * 86_400;
    let min_ns = jiff::Timestamp::MIN.as_nanosecond();
    let shift = cycles_after(epoch_secs as i64, jiff::Timestamp::MAX.as_second() - TWO_YEARS);
    let secs = epoch_secs as i64 - shift;
    let total_ns = i128::from(secs)
        .saturating_mul(1_000_000_000)
        .saturating_add(i128::from(subsec_ns));
    let check = |tr: &jiff::tz::TimeZoneTransition<'_>| -> bool {
        let t = tr.timestamp();
        if let Ok(before) = t.checked_sub(jiff::SignedDuration::from_nanos(1)) {
            tz.to_offset(before) != tr.offset()
        } else {
            true
        }
    };
    if next {
        let ts = if total_ns <= min_ns {
            jiff::Timestamp::MIN
        } else {
            jiff::Timestamp::from_nanosecond(total_ns).unwrap_or(jiff::Timestamp::MIN)
        };
        for tr in tz.following(ts) {
            let s = tr.timestamp().as_second() + shift;
            if s > TEMPORAL_MAX_SECS {
                break;
            }
            if s >= -TEMPORAL_MAX_SECS && check(&tr) {
                return Ok(Some(s as f64));
            }
        }
        Ok(None)
    } else {
        if total_ns <= min_ns {
            return Ok(None);
        }
        let ts = jiff::Timestamp::from_nanosecond(total_ns).unwrap_or(jiff::Timestamp::MAX);
        for tr in tz.preceding(ts) {
            let s = tr.timestamp().as_second();
            // The last transition of a zone without yearly rules is where it was.
            let s = if s < secs - TWO_YEARS { s } else { s + shift };
            if s < -TEMPORAL_MAX_SECS {
                break;
            }
            if s <= TEMPORAL_MAX_SECS && check(&tr) {
                return Ok(Some(s as f64));
            }
        }
        Ok(None)
    }
}

pub struct CalendarDate {
    pub era: Option<String>,
    pub era_year: Option<i32>,
    pub month_code: String,
    pub year: i32,
    pub month: u8,
    pub day: u8,
    pub day_of_year: u16,
    pub days_in_month: u8,
    pub days_in_year: u16,
    pub months_in_year: u8,
    pub leap: bool,
}

fn any_calendar(id: &str) -> Option<icu::calendar::AnyCalendar> {
    use icu::calendar::{AnyCalendar, AnyCalendarKind, preferences::CalendarAlgorithm};
    use icu_provider_adapters::empty::EmptyDataProvider;
    let value = id.parse::<icu::locale::extensions::unicode::Value>().ok()?;
    let algorithm = CalendarAlgorithm::try_from(&value).ok()?;
    let kind = AnyCalendarKind::try_from(algorithm).ok()?;
    // ICU4X includes the modern Japanese eras through Reiwa in its default
    // calendar. Only a future era requires a new data marker.
    if kind == AnyCalendarKind::Japanese {
        Some(AnyCalendar::Japanese(Default::default()))
    } else {
        AnyCalendar::try_new_unstable(&EmptyDataProvider::new(), kind).ok()
    }
}

fn calendar_day(id: &str, days: i32) -> Option<Date<icu::calendar::AnyCalendar>> {
    let calendar = any_calendar(id)?;
    Some(Date::from_rata_die(RataDie::new(i64::from(days) + 719_163), calendar))
}

pub fn calendar_shift(id: &str, days: i32, years: i32, months: i32, reject: bool) -> Option<i32> {
    use icu::calendar::options::{DateAddOptions, Overflow};
    use icu::calendar::types::DateDuration;
    let mut date = calendar_day(id, days)?;
    let delta = DateDuration {
        is_negative: years < 0 || months < 0,
        years: years.unsigned_abs(),
        months: months.unsigned_abs(),
        ..Default::default()
    };
    let mut opts = DateAddOptions::default();
    opts.overflow = Some(if reject { Overflow::Reject } else { Overflow::Constrain });
    date.try_add_with_options(delta, opts).ok()?;
    (date.to_rata_die().to_i64_date() - 719_163).try_into().ok()
}

#[allow(clippy::too_many_arguments)]
pub fn calendar_from_fields(
    id: &str,
    has_year: bool,
    year: i32,
    era: &str,
    has_era_year: bool,
    era_year: i32,
    has_month: bool,
    month: i32,
    month_code: &str,
    has_day: bool,
    day: i32,
    reject: bool,
) -> Option<i32> {
    use icu::calendar::options::{DateFromFieldsOptions, MissingFieldsStrategy, Overflow};
    use icu::calendar::types::DateFields;
    let calendar = any_calendar(id)?;
    let mut fields = DateFields::default();
    if has_year {
        fields.extended_year = Some(year);
    }
    if !era.is_empty() {
        fields.era = Some(era.as_bytes());
    }
    if has_era_year {
        fields.era_year = Some(era_year);
    }
    if has_month {
        if month < 1 || (reject && month > u8::MAX as i32) {
            return None;
        }
        fields.ordinal_month = Some(month.min(u8::MAX as i32) as u8);
    }
    if !month_code.is_empty() {
        fields.month_code = Some(month_code.as_bytes());
    }
    if has_day {
        if day < 1 || (reject && day > u8::MAX as i32) {
            return None;
        }
        fields.day = Some(day.min(u8::MAX as i32) as u8);
    }
    let mut opts = DateFromFieldsOptions::default();
    opts.overflow = Some(if reject { Overflow::Reject } else { Overflow::Constrain });
    // A month code and a day without a year (a PlainMonthDay) get the reference year of ECMA-262.
    opts.missing_fields_strategy = Some(MissingFieldsStrategy::Ecma);
    let date = Date::try_from_fields(fields, opts, calendar).ok()?;
    (date.to_rata_die().to_i64_date() - 719_163).try_into().ok()
}

/// Calendar date difference (`days2 - days1`): `largest_unit` is 0=years, 1=months, 2=weeks, 3=days.
/// Returns signed `[years, months, weeks, days]`.
pub fn calendar_diff(id: &str, days1: i32, days2: i32, largest_unit: u32) -> Option<[i32; 4]> {
    use icu::calendar::options::{DateDifferenceOptions, DateDurationUnit};
    let d1 = calendar_day(id, days1)?;
    let d2 = calendar_day(id, days2)?;
    let mut opts = DateDifferenceOptions::default();
    opts.largest_unit = Some(match largest_unit {
        0 => DateDurationUnit::Years,
        1 => DateDurationUnit::Months,
        2 => DateDurationUnit::Weeks,
        _ => DateDurationUnit::Days,
    });
    let diff = d1.try_until_with_options(&d2, opts).ok()?;
    let sign = if diff.is_negative { -1i32 } else { 1i32 };
    Some([
        sign.checked_mul(i32::try_from(diff.years).ok()?)?,
        sign.checked_mul(i32::try_from(diff.months).ok()?)?,
        sign.checked_mul(i32::try_from(diff.weeks).ok()?)?,
        sign.checked_mul(i32::try_from(diff.days).ok()?)?,
    ])
}

pub fn calendar_date(id: &str, days: i32) -> Option<CalendarDate> {
    let date = calendar_day(id, days)?;
    let era = date.year().era();
    Some(CalendarDate {
        era: era.map(|e| e.era.to_string()),
        era_year: era.map(|e| e.year),
        month_code: date.month().to_input().code().0.to_string(),
        year: date.year().extended_year(),
        month: date.month().ordinal,
        day: date.day_of_month().0,
        day_of_year: date.day_of_year().0,
        days_in_month: date.days_in_month(),
        days_in_year: date.days_in_year(),
        months_in_year: date.months_in_year(),
        leap: date.is_in_leap_year(),
    })
}
