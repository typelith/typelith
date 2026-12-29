//! Local time where the C library has no time zone database (Windows): the zone's rules come from the database lith-intl
//! ships there, so `Date`, `Intl` and Temporal agree. The other platforms ask `localtime_r` (platform/time.rs). Built with
//! the tests on every host.

use jiff::{tz::TimeZone, Timestamp};

/// The calendar and the weekdays repeat after 400 years.
const CYCLE_MS: i64 = 146_097 * 86_400_000;

pub struct Zone(TimeZone);

impl Zone {
    /// The zone of an IANA name, or of a POSIX rule (`TZ=CST-8`); any other name is UTC, as in the C library.
    pub fn named(name: &str) -> Zone {
        Zone(TimeZone::get(name).or_else(|_| TimeZone::posix(name)).unwrap_or(TimeZone::UTC))
    }

    /// The offset of local time from UTC at `t_ms`, in milliseconds, and whether it is daylight time.
    pub fn local(&self, t_ms: f64) -> (f64, bool) {
        if !t_ms.is_finite() {
            return (0.0, false);
        }
        // the database ends in the year 9999 and a Date in 275760: a later year has the rules of the same year of an earlier cycle
        let (mut t, last) = (libm::floor(t_ms) as i64, Timestamp::MAX.as_millisecond());
        if t > last {
            t -= ((t - last) / CYCLE_MS + 1) * CYCLE_MS;
        }
        let at = Timestamp::from_millisecond(t).unwrap_or(Timestamp::MIN);
        let info = self.0.to_offset_info(at);
        (f64::from(info.offset().seconds()) * 1000.0, info.dst().is_dst())
    }
}

#[cfg(test)]
mod tests {
    use super::Zone;

    const HOUR: f64 = 3_600_000.0;

    fn local(zone: &str, t_ms: f64) -> (f64, bool) {
        Zone::named(zone).local(t_ms)
    }

    #[track_caller]
    fn at(zone: &str, t_ms: f64, hours: f64, dst: bool) {
        assert_eq!(local(zone, t_ms), (hours * HOUR, dst), "{zone} at {t_ms}");
    }

    #[test]
    fn offsets_follow_the_zone_and_its_daylight_time() {
        at("UTC", 1_704_067_200_000.0, 0.0, false);
        // 2024-01-01T00:00Z; Shanghai had daylight time from 1986 to 1991 (1988-07-01T00:00Z)
        at("Asia/Shanghai", 1_704_067_200_000.0, 8.0, false);
        at("Asia/Shanghai", 583_718_400_000.0, 9.0, true);
        // 2024-01-15 and 2024-07-15, north and south
        at("America/New_York", 1_705_276_800_000.0, -5.0, false);
        at("America/New_York", 1_721_001_600_000.0, -4.0, true);
        at("Australia/Sydney", 1_705_276_800_000.0, 11.0, true);
        at("Australia/Sydney", 1_721_001_600_000.0, 10.0, false);
        // half an hour of daylight time
        at("Australia/Lord_Howe", 1_705_276_800_000.0, 11.0, true);
        at("Australia/Lord_Howe", 1_721_001_600_000.0, 10.5, false);
        // the rule before 2007: 2006-03-20 was still standard time, 2007-03-20 no longer
        at("America/New_York", 1_142_812_800_000.0, -5.0, false);
        at("America/New_York", 1_174_348_800_000.0, -4.0, true);
    }

    #[test]
    fn an_offset_changes_at_the_millisecond_of_the_transition() {
        // New York 2024: 03-10T07:00Z forward, 11-03T06:00Z back
        for (change, before, after) in [(1_710_054_000_000.0, (-5.0, false), (-4.0, true)), (1_730_613_600_000.0, (-4.0, true), (-5.0, false))] {
            at("America/New_York", change - 1.0, before.0, before.1);
            at("America/New_York", change - 0.5, before.0, before.1);
            at("America/New_York", change, after.0, after.1);
        }
    }

    #[test]
    fn dates_outside_the_database_keep_the_first_offset_and_the_last_rule() {
        // Berlin before its first transition: local mean time, +0:53:28, back to the first Date
        for t in [-5_364_662_400_000.0, -8.64e15] {
            assert_eq!(local("Europe/Berlin", t), (3_208_000.0, false));
        }
        // 12000-01-15 and 12000-07-15, and 1200 years (three calendar cycles) later
        for t in [316_517_414_400_000.0, 316_517_414_400_000.0 + 3.0 * 146_097.0 * 86_400_000.0] {
            at("Europe/Berlin", t, 1.0, false);
            at("Europe/Berlin", t + 182.0 * 86_400_000.0, 2.0, true);
        }
        assert_eq!(local("Europe/Berlin", 8.64e15).0 % HOUR, 0.0);
    }

    #[test]
    fn no_time_and_an_unknown_zone_are_utc_and_a_posix_rule_is_read() {
        assert_eq!(local("Asia/Shanghai", f64::NAN), (0.0, false));
        assert_eq!(local("Asia/Shanghai", f64::INFINITY), (0.0, false));
        at("Nowhere/Land", 1_704_067_200_000.0, 0.0, false);
        at("CST-8", 1_704_067_200_000.0, 8.0, false);
    }
}
