// DateTimeFormat and RelativeTimeFormat: samples compared with V8 (Node 26) output
mod common;

use lith_intl::datetime::{parse_offset, DateTimeFmt, Options};
use lith_intl::relative::RelativeFmt;

fn dtf(intl: &lith_intl::Intl, loc: &str, f: impl FnOnce(&mut Options)) -> DateTimeFmt {
    let mut o = Options::default();
    f(&mut o);
    let li = intl.resolve(&[loc.to_string()], &[]);
    DateTimeFmt::new(intl, li, &o).expect("new").expect("zone")
}

const T0: f64 = 1_710_083_045_123.0; // 2024-03-10T15:04:05.123Z

#[test]
fn styles_and_zones() {
    let intl = common::intl(&["en", "de", "ja"], &["datetime"]);
    let f = dtf(&intl, "en", |o| {
        o.date_style = "full".into();
        o.time_style = "long".into();
        o.time_zone = "America/New_York".into();
    });
    assert_eq!(f.time_zone, "America/New_York");
    assert_eq!(f.format(T0, false).text, "Sunday, March 10, 2024 at 11:04:05 AM EDT");
    let f = dtf(&intl, "de", |o| {
        o.month = "long".into();
        o.day = "numeric".into();
        o.time_zone = "Europe/Berlin".into();
    });
    assert_eq!(f.format(T0, false).text, "10. März");
    let f = dtf(&intl, "en", |o| {
        o.hour = "numeric".into();
        o.minute = "2-digit".into();
        o.time_zone = "+05:30".into();
    });
    assert_eq!(f.time_zone, "+05:30");
    assert_eq!(f.hour_cycle, "h12");
    assert_eq!(f.format(T0, false).text, "8:34 PM");
    let f = dtf(&intl, "ja", |o| {
        o.hour = "numeric".into();
        o.time_zone = "utc".into();
    });
    assert_eq!((f.time_zone.as_str(), f.hour_cycle), ("UTC", "h23"));
    // Minutes and seconds are always two digits; 2-digit pads only the requested field (ICU4X column alignment would pad other numeric fields too)
    let f = dtf(&intl, "en", |o| {
        o.hour = "numeric".into();
        o.minute = "numeric".into();
        o.second = "numeric".into();
        o.time_zone = "UTC".into();
    });
    assert_eq!(f.format(1_577_977_445_006.0, false).text, "3:04:05 PM"); // 2020-01-02T15:04:05Z
    let f = dtf(&intl, "en", |o| {
        o.month = "long".into();
        o.day = "numeric".into();
        o.hour = "2-digit".into();
        o.time_zone = "UTC".into();
    });
    assert_eq!(f.format(1_577_977_445_006.0, false).text, "January 2 at 03 PM");
    // Years outside the ICU4X constructor range (±9999)
    let f = dtf(&intl, "en", |o| {
        o.date_style = "medium".into();
        o.time_zone = "UTC".into();
    });
    assert_eq!(f.format(327_416_886_489_000.0, false).text, "Jun 6, 12345");
    assert_eq!(f.format(-62_324_985_600_000.0, false).text, "Jan 1, 6"); // -000005-01-01
    assert_eq!(parse_offset("-0800"), Some(-8 * 3600));
    assert_eq!(parse_offset("+8"), None);
}

/// hourCycle h24: the midnight hour is written 24 with unchanged width; other hours as h23
#[test]
fn hour_cycle_h24() {
    let intl = common::intl(&["en", "de"], &["datetime"]);
    let midnight = 1_577_925_030_000.0; // 2020-01-02T00:30:30Z
    let afternoon = 1_577_970_330_000.0; // 2020-01-02T13:05:30Z
    let f = dtf(&intl, "en", |o| {
        o.hour = "numeric".into();
        o.minute = "2-digit".into();
        o.hour_cycle = "h24".into();
        o.time_zone = "UTC".into();
    });
    assert_eq!(f.hour_cycle, "h24");
    assert_eq!(f.format(midnight, false).text, "24:30");
    assert_eq!(f.format(afternoon, false).text, "13:05");
    let f = dtf(&intl, "de", |o| {
        o.hour = "2-digit".into();
        o.hour_cycle = "h24".into();
        o.time_zone = "UTC".into();
    });
    assert_eq!(f.format(midnight, false).text, "24 Uhr");
    assert_eq!(f.format(afternoon, false).text, "13 Uhr");
    // h23 is unaffected
    let f = dtf(&intl, "en", |o| {
        o.time_style = "short".into();
        o.hour_cycle = "h23".into();
        o.time_zone = "UTC".into();
    });
    assert_eq!(f.format(midnight, false).text, "00:30");
}

/// `TZ=CST-8` has an offset and no IANA name, `TZ=UTC0` is UTC all the same. The system zone is read once, so each
/// takes a process of its own.
#[cfg(unix)]
#[test]
fn a_system_zone_without_a_name_keeps_its_offset() {
    let zones = [("CST-8", "+08:00", "11:04 PM"), ("UTC0", "UTC", "3:04 PM")];
    let tz = std::env::var("TZ").unwrap_or_default();
    let Some((_, name, time)) = zones.into_iter().find(|(zone, ..)| *zone == tz) else {
        for (zone, ..) in zones {
            let child = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "a_system_zone_without_a_name_keeps_its_offset"]).env("TZ", zone).output().unwrap();
            assert!(child.status.success(), "{zone}: {}", String::from_utf8_lossy(&child.stdout));
        }
        return;
    };
    let intl = common::intl(&["en"], &["datetime"]);
    let f = dtf(&intl, "en", |o| {
        o.hour = "numeric".into();
        o.minute = "2-digit".into();
    });
    assert_eq!(f.time_zone, name);
    assert_eq!(f.format(T0, false).text, time);
    assert_eq!(lith_intl::datetime::zone_id(&intl, "").unwrap().as_deref(), Some(name));
}

#[test]
fn relative() {
    let intl = common::intl(&["en", "fr"], &["relative"]);
    let en = intl.resolve(&["en".to_string()], &[]);
    let auto = RelativeFmt::new(en.clone(), "long", true);
    assert_eq!(auto.format(&intl, -1.0, "day", false).unwrap().text, "yesterday");
    assert_eq!(auto.format(&intl, -0.0, "second", false).unwrap().text, "now");
    assert_eq!(auto.format(&intl, 1234.5678, "minute", false).unwrap().text, "in 1,234.568 minutes");
    let fr = RelativeFmt::new(intl.resolve(&["fr".to_string()], &[]), "short", false);
    assert_eq!(fr.format(&intl, -2.0, "month", false).unwrap().text, "il y a 2 m.");
}

// a standalone minute / second is never padded (Node 26: "3" / "4", also for "2-digit"); a minute next to an hour or second
// and a second next to a minute are two digits. Fixtures from Node v26.12.1, 2024-03-10T06:03:04Z.
#[test]
fn standalone_minute_second_unpadded() {
    let intl = common::intl(&["en", "ja"], &["datetime"]);
    let t = 1_710_050_584_000.0;
    let run = |loc: &str, h: &str, m: &str, s: &str, extra: &str, frac: u8| {
        let f = dtf(&intl, loc, |o| {
            o.hour = h.into();
            o.minute = m.into();
            o.second = s.into();
            o.fractional_second_digits = frac;
            if extra == "day" {
                o.day = "numeric".into();
            }
            if extra == "tz" {
                o.time_zone_name = "short".into();
            }
            o.time_zone = "UTC".into();
        });
        f.format(t, false).text
    };
    // (locale, hour, minute, second, extra, fractionalSecondDigits, Node output); every mismatch is reported together
    let cases: &[(&str, &str, &str, &str, &str, u8, &str)] = &[
        ("", "", "numeric", "", "", 0, "3"),
        ("", "", "2-digit", "", "", 0, "3"),
        ("", "", "", "numeric", "", 0, "4"),
        ("", "", "", "2-digit", "", 0, "4"),
        ("", "", "numeric", "numeric", "", 0, "03:04"),
        ("", "", "2-digit", "2-digit", "", 0, "03:04"),
        ("", "", "numeric", "", "tz", 0, "3 UTC"),
        ("", "", "", "numeric", "tz", 0, "4 UTC"),
        ("", "", "", "numeric", "", 1, "4.0"),
        ("", "", "numeric", "numeric", "", 3, "03:04.000"),
        ("en", "numeric", "numeric", "", "", 0, "6:03 AM"),
        ("en", "numeric", "numeric", "numeric", "", 0, "6:03:04 AM"),
        ("en", "", "numeric", "", "day", 0, "10, 3"),
        ("en", "", "", "numeric", "day", 0, "10, 4"),
        ("ja", "numeric", "numeric", "numeric", "", 0, "6:03:04"),
    ];
    let mut bad = Vec::new();
    for (l, h, m, s, x, fr, want) in cases {
        for loc in if l.is_empty() { vec!["en", "ja"] } else { vec![*l] } {
            let got = run(loc, h, m, s, x, *fr);
            if got != *want {
                bad.push(format!("{loc} h={h} m={m} s={s} x={x} f={fr}: got {got:?}, Node {want:?}"));
            }
        }
    }
    assert!(bad.is_empty(), "{} divergences:\n{}", bad.len(), bad.join("\n"));
}

// hour-less minute / second output against Node 26 across locales (tests/hourless-cases.txt, tests/gen-hourless.mjs).
// Text and part types must match; the only tolerated difference is Node's own "fractionalSecond" part type, which lith types "second".
#[test]
fn hourless_time_matches_v8() {
    let locales = ["en", "de", "fr", "ja", "ar", "ru", "zh-Hans", "fi", "he", "hi"];
    let intl = common::intl(&locales, &["datetime"]);
    let (mut ok, mut known, mut bad) = (0, 0, Vec::new());
    let mut rows = include_str!("hourless-cases.txt").lines();
    let inputs: Vec<_> = rows.next().unwrap().split('\t').collect();
    assert_eq!(inputs.len(), 4);
    for line in rows {
        let f: Vec<_> = line.split('\t').collect();
        assert_eq!(f.len(), inputs.len() + 2);
        let (loc, spec) = (f[0], f[1]);
        for (&input, &want) in inputs.iter().zip(&f[2..]) {
            let t = input.parse::<f64>().unwrap();
            let has = |k: &str| spec.contains(&format!("\"{k}\":"));
            let val = |k: &str| {
                let i = spec.find(&format!("\"{k}\":")).map(|i| i + k.len() + 3);
                i.map(|i| spec[i..].trim_start_matches('"').split(['"', ',', '}']).next().unwrap().to_string()).unwrap_or_default()
            };
            let fmt = dtf(&intl, loc, |o| {
                o.minute = val("minute");
                o.second = val("second");
                o.day = val("day");
                o.time_zone_name = val("timeZoneName");
                o.fractional_second_digits = if has("fractionalSecondDigits") { val("fractionalSecondDigits").parse().unwrap() } else { 0 };
                o.time_zone = "UTC".into();
            });
            let parts = fmt.format(t, true);
            assert_eq!(parts.text, fmt.format(t, false).text);
            // Exact rows (minute / second only) compare every part. Rows with a day or a zone name differ from V8 in CLDR data (the date-time
            // glue ", " vs " ", zone names "TU" / "التوقيت العالمي"): there only the minute / second parts must be equal and nothing of the
            // hour may be left. fractionalSecondDigits: V8 splits "second . fractionalSecond", lith keeps one "second" part with the text.
            let loose = has("day") || has("timeZoneName");
            let keep = |ty: &str| !loose || ty == "minute" || ty == "second";
            let mut got: Vec<String> = parts.iter().filter(|(ty, _)| keep(ty)).map(|(ty, v)| format!("{ty}:{v}")).collect();
            let mut want_norm: Vec<String> = want.split('\u{1}').filter(|p| keep(p.split(':').next().unwrap())).map(String::from).collect();
            if has("fractionalSecondDigits") {
                let join = |v: &mut Vec<String>| {
                    if let Some(i) = v.iter().position(|p| p.starts_with("second:")) {
                        let tail: String = v.drain(i + 1..).map(|p| p.split_once(':').unwrap().1.to_string()).collect();
                        v[i].push_str(&tail);
                    }
                };
                join(&mut got);
                join(&mut want_norm);
            }
            let (got, want_norm) = (got.join("\u{1}"), want_norm.join("\u{1}"));
            if got == want_norm {
                ok += 1;
            } else if loc == "fi" && has("minute") && has("second") && got.replace("minute:03", "minute:3").replace("minute:00", "minute:0") == want_norm {
                // known CLDR data difference: fi's minute-second pattern is "m.ss" in V8 (CLDR 48) and "mm.ss" in ICU4X (CLDR 49)
                known += 1;
            } else {
                bad.push(format!("{loc} {spec} {t}\n   want {:?}\n   got  {:?}", want_norm.replace('\u{1}', " | "), got.replace('\u{1}', " | ")));
            }
        }
    }
    assert_eq!(ok + known + bad.len(), 440);
    assert!(bad.is_empty(), "{} of {} diverge:\n{}", bad.len(), ok + bad.len(), bad.join("\n"));
    assert!(ok + known == 440 && known == 6, "{ok} equal + {known} known fi of 440 cases");
}

#[test]
fn iso_date_styles_use_locale_names_and_local_date() {
    let intl = common::intl(&["en", "de", "zh"], &["datetime"]);
    for (locale, style, expected) in [
        ("en", "long", "2024 March 10"),
        ("de", "full", "2024 März 10, Sonntag"),
        ("zh", "medium", "2024 3月 10"),
        ("en", "short", "2024-03-10"),
    ] {
        let li = intl.resolve(&[format!("{locale}-u-ca-iso8601")], &["ca"]);
        let o = Options { date_style: style.into(), time_zone: "UTC".into(), ..Options::default() };
        let f = DateTimeFmt::new(&intl, li, &o).unwrap().unwrap();
        assert_eq!(f.format(T0, false).text, expected);
        assert_eq!(f.format(T0, true).text, expected);
    }
    let li = intl.resolve(&["en-u-ca-iso8601".into()], &["ca"]);
    let o = Options { date_style: "short".into(), time_zone: "-08:00".into(), ..Options::default() };
    let f = DateTimeFmt::new(&intl, li, &o).unwrap().unwrap();
    assert_eq!(f.format(0.0, true).iter().collect::<Vec<_>>(), [
        ("year", "1969"), ("literal", "-"), ("month", "12"), ("literal", "-"), ("day", "31"),
    ]);
}

#[test]
fn iso_combined_styles_preserve_cldr_connectors_and_digits() {
    let intl = common::intl(&["en", "de"], &["datetime"]);
    for (tag, date, time, cycle, expected) in [
        ("en-u-ca-iso8601", "long", "short", "h12", "2024 March 10 at 03:04 PM"),
        ("de-u-ca-iso8601", "short", "medium", "h23", "2024-03-10, 15:04:05"),
        ("en-u-ca-iso8601-nu-arab", "full", "short", "h12", "٢٠٢٤ March ١٠, Sunday at ٠٣:٠٤ PM"),
    ] {
        let li = intl.resolve(&[tag.into()], &["ca", "nu"]);
        let o = Options { date_style: date.into(), time_style: time.into(), time_zone: "UTC".into(), ..Options::default() };
        let f = DateTimeFmt::new(&intl, li, &o).unwrap().unwrap();
        assert_eq!(f.hour_cycle, cycle);
        assert_eq!(f.format(T0, false).text, expected);
        assert_eq!(f.format(T0, true).text, expected);
    }
}

// Loading the table checks every IANA name: once per data package, however many formatters are made.
#[test]
fn the_time_zone_table_is_loaded_once() {
    let intl = common::intl(&["en"], &["datetime"]);
    for zone in ["Asia/Shanghai", "Europe/Berlin", ""] {
        dtf(&intl, "en", |o| o.time_zone = zone.into());
        lith_intl::datetime::zone_id(&intl, zone).expect("zone");
    }
    assert_eq!(intl.time_zone_table_loads(), 1);
}

#[test]
fn zone_transition_handles_pre_1970_negative_seconds_with_positive_subsec_nanos() {
    let intl = common::intl(&["en"], &["datetime"]);
    // 1969-10-26T06:00:00.500Z is 0.5s AFTER the -5_767_200 DST transition (floor secs = -5_767_200, subsec_ns = +500_000_000).
    let prev = lith_intl::datetime::zone_transition(&intl, "America/New_York", -5_767_200.0, 500_000_000, false).unwrap();
    let next = lith_intl::datetime::zone_transition(&intl, "America/New_York", -5_767_200.0, 500_000_000, true).unwrap();
    assert_eq!(prev, Some(-5_767_200.0));
    assert_eq!(next, Some(9_961_200.0));
}

/// The yearly rules go on after the year 9999, and a zone without them keeps its last offset.
#[test]
fn zones_after_the_last_year_of_jiff() {
    use lith_intl::datetime::{zone_offset, zone_transition};
    let intl = common::intl(&["en"], &["datetime"]);
    const Y100000: f64 = 3_093_527_980_800.0; // +100000-01-01T00:00Z
    let offset = |zone: &str, secs: f64| zone_offset(&intl, zone, secs * 1000.0).unwrap().unwrap();
    assert_eq!(offset("Asia/Kathmandu", Y100000), 20_700);
    assert_eq!(offset("Europe/London", Y100000), 0);
    assert_eq!(offset("Europe/London", Y100000 + 182.0 * 86_400.0), 3600);
    assert_eq!(offset("Europe/London", -3_217_846_694_400.0), -75);
    let near = |zone: &str, next: bool| zone_transition(&intl, zone, Y100000, 0, next).unwrap();
    assert_eq!(near("Asia/Kathmandu", true), None);
    assert_eq!(near("Asia/Kathmandu", false), Some(504_901_800.0));
    assert_eq!(near("Europe/London", true), Some(Y100000 + 85.0 * 86_400.0 + 3600.0));
    assert_eq!(near("Europe/London", false), Some(Y100000 - 62.0 * 86_400.0 + 3600.0));
}
