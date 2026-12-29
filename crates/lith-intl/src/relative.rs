//! Intl.RelativeTimeFormat: icu_experimental's RelativeTimeFormatter, 8 units × long / short / narrow,
//! numeric always / auto. The number is rounded with NumberFormat's default digits (at most 3 decimals) before being handed over.
use crate::parts::{decimal_part, Parts};
use crate::plural::decimal_of;
use crate::{Digits, Intl, LocaleInfo};
use icu::experimental::relativetime::options::Numeric;
use icu::experimental::relativetime::{RelativeTimeFormatter, RelativeTimeFormatterOptions};
use std::collections::HashMap;
use parking_lot::Mutex;

pub const UNITS: [&str; 8] = ["year", "quarter", "month", "week", "day", "hour", "minute", "second"];

pub struct RelativeFmt {
    pub locale: LocaleInfo,
    /// 0 long, 1 short, 2 narrow
    style: u8,
    auto: bool,
    /// One formatter per unit, built on first use
    cache: Mutex<HashMap<&'static str, std::sync::Arc<RelativeTimeFormatter>>>,
}

macro_rules! ctor {
    ($intl:expr, $prefs:expr, $opts:expr, $unit:expr, $style:expr, $( ($u:literal, $l:ident, $s:ident, $n:ident) ),* ) => {
        match ($unit, $style) {
            $(
                ($u, 0) => RelativeTimeFormatter::$l(&$intl.provider(), $prefs, $opts),
                ($u, 1) => RelativeTimeFormatter::$s(&$intl.provider(), $prefs, $opts),
                ($u, _) => RelativeTimeFormatter::$n(&$intl.provider(), $prefs, $opts),
            )*
            _ => unreachable!(),
        }
    };
}

impl RelativeFmt {
    pub fn new(locale: LocaleInfo, style: &str, auto: bool) -> Self {
        let style = match style {
            "short" => 1,
            "narrow" => 2,
            _ => 0,
        };
        RelativeFmt { locale, style, auto, cache: Mutex::new(HashMap::new()) }
    }

    fn formatter(&self, intl: &Intl, unit: &'static str) -> Result<std::sync::Arc<RelativeTimeFormatter>, String> {
        let mut cache = self.cache.lock();
        if let Some(f) = cache.get(unit) {
            return Ok(f.clone());
        }
        let prefs = (&self.locale.locale).into();
        let mut opts = RelativeTimeFormatterOptions::default();
        opts.numeric = Some(if self.auto { Numeric::Auto } else { Numeric::Always });
        let f = ctor!(intl, prefs, opts, unit, self.style,
            ("year", try_new_long_year_unstable, try_new_short_year_unstable, try_new_narrow_year_unstable),
            ("quarter", try_new_long_quarter_unstable, try_new_short_quarter_unstable, try_new_narrow_quarter_unstable),
            ("month", try_new_long_month_unstable, try_new_short_month_unstable, try_new_narrow_month_unstable),
            ("week", try_new_long_week_unstable, try_new_short_week_unstable, try_new_narrow_week_unstable),
            ("day", try_new_long_day_unstable, try_new_short_day_unstable, try_new_narrow_day_unstable),
            ("hour", try_new_long_hour_unstable, try_new_short_hour_unstable, try_new_narrow_hour_unstable),
            ("minute", try_new_long_minute_unstable, try_new_short_minute_unstable, try_new_narrow_minute_unstable),
            ("second", try_new_long_second_unstable, try_new_short_second_unstable, try_new_narrow_second_unstable)
        )
        .map_err(|e| format!("Intl.RelativeTimeFormat: {e}"))?;
        let f = std::sync::Arc::new(f);
        cache.insert(unit, f.clone());
        Ok(f)
    }

    /// value is finite, unit is a singular unit name (TS has validated it and removed the plural s)
    pub fn format(&self, intl: &Intl, value: f64, unit: &str, parts: bool) -> Result<Parts, String> {
        let unit = UNITS.iter().copied().find(|u| *u == unit).ok_or_else(|| format!("Intl.RelativeTimeFormat: bad unit {unit}"))?;
        let f = self.formatter(intl, unit)?;
        // V8: with numeric auto, -0 is like 0 ("now" / "today")
        let v = if self.auto && value == 0.0 { 0.0 } else { value };
        let mut d = decimal_of(v.abs()).unwrap_or_default();
        d = Digits::default().apply(&d);
        if v.is_sign_negative() {
            d.sign = fixed_decimal::Sign::Negative;
        }
        let mut out = Parts::new(parts);
        out.write(&f.format(d), decimal_part);
        Ok(out)
    }
}
