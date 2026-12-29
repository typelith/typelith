// PluralRules compared with Node (V8 + ICU); expected values were computed with Node 26 (new Intl.PluralRules(l, { type }).select(v)).
mod common;
use lith_intl::plural::PluralRulesFmt;
use lith_intl::Digits;

const VALUES: [f64; 12] = [0.0, 1.0, 2.0, 3.0, 5.0, 11.0, 21.0, 22.0, 101.0, 1.5, 0.1, 1000000.0];
const CASES: &[(&str, bool, &str, &str)] = &[
    ("en", false, "other one other other other other other other other other other other", "one other"),
    ("en", true, "other one two few other other one two one other other other", "one two few other"),
    ("fr", false, "one one other other other other other other other one one many", "one many other"),
    ("fr", true, "other one other other other other other other other other other other", "one other"),
    ("ru", false, "many one few few many many one few one other other many", "one few many other"),
    ("ru", true, "other other other other other other other other other other other other", "other"),
    ("ar", false, "zero one two few few many many many other other other other", "zero one two few many other"),
    ("ja", false, "other other other other other other other other other other other other", "other"),
    ("zh-Hans", false, "other other other other other other other other other other other other", "other"),
    ("de", false, "other one other other other other other other other other other other", "one other"),
];

#[test]
fn select_matches_v8() {
    let intl = common::intl(&["en", "fr", "ru", "ar", "ja", "zh-Hans", "de"], &["plural"]);
    for (loc, ordinal, want, cats) in CASES {
        let pr = PluralRulesFmt::new(&intl, intl.resolve(&[loc.to_string()], &[]), *ordinal, Digits::default()).unwrap();
        let got: Vec<&str> = VALUES.iter().map(|v| pr.select(*v)).collect();
        assert_eq!(got.join(" "), *want, "{loc} ordinal={ordinal}");
        assert_eq!(pr.categories().join(" "), *cats, "{loc} categories");
    }
}

#[test]
fn digits_and_ranges() {
    let intl = common::intl(&["en", "ru"], &["plural"]);
    // ECMA-402 ResolvePlural: format by the digit options first (1 → "1.0", v = 1, which is other in English)
    let digits = Digits { min_frac: 1, ..Digits::default() };
    let pr = PluralRulesFmt::new(&intl, intl.resolve(&["en".into()], &[]), false, digits).unwrap();
    assert_eq!(pr.select(1.0), "other");
    assert_eq!(pr.select(f64::NAN), "other");
    let ru = PluralRulesFmt::new(&intl, intl.resolve(&["ru".into()], &[]), false, Digits::default()).unwrap();
    assert_eq!(ru.select_range(1.0, 5.0), "many");
    assert_eq!(ru.select_range(1.0, 2.0), "few");
}

#[test]
fn locale_negotiation() {
    let intl = common::intl(&["en", "zh-Hans"], &["plural"]);
    assert!(intl.supported("en-GB"));
    assert!(intl.supported("zh-CN"));
    assert!(intl.supported("zh"));
    assert!(!intl.supported("zh-TW"));
    assert!(!intl.supported("fr"));
    assert_eq!(intl.resolve(&["fr".into(), "zh-CN-u-nu-hanidec-ca-chinese".into()], &["nu"]).tag, "zh-CN-u-nu-hanidec");
    assert_eq!(intl.canonicalize("EN-us").as_deref(), Some("en-US"));
    assert_eq!(intl.canonicalize("en_US"), None);
}

#[test]
fn a_language_that_is_not_linked_is_reported_once() {
    let intl = common::intl(&["en", "zh-Hans"], &["plural"]);
    let warning = intl.unbundled(&["de-DE".into(), "fr".into()]).unwrap();
    assert!(warning.contains("\"de-DE\"") && warning.contains("(now: en, zh-Hans)") && warning.contains("package.json"), "{warning}");
    assert_eq!(intl.unbundled(&["de-AT".into()]), None);
    assert_eq!(intl.unbundled(&[]), None);
    assert!(intl.unbundled(&["fr".into()]).is_some());
}
