// Samples of Collator, ListFormat, case mapping, DisplayNames, Segmenter and Intl.Locale compared with V8 (Node 26)
mod common;

fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

use lith_intl::text::{case_map, display_name, locale_info, locale_new, normalize, segment, CollatorFmt, ListFmt, LocaleOptions};

#[test]
fn collator_and_list() {
    let intl = common::intl(&["en", "de", "zh-Hans"], &["collator", "list", "casemap"]);
    let en = intl.resolve(&["en".to_string()], &[]);
    let c = CollatorFmt::new(&intl, en.clone(), "sort", "variant", false, false, "").unwrap();
    let mut v = vec!["Zebra", "äpfel", "apple", "zebra", "Apfel"];
    v.sort_by(|a, b| c.compare(a, b).cmp(&0));
    assert_eq!(v, ["Apfel", "äpfel", "apple", "zebra", "Zebra"]);
    let base = CollatorFmt::new(&intl, en.clone(), "sort", "base", false, false, "").unwrap();
    assert_eq!((base.compare("a", "A"), base.compare("a", "á"), base.compare("a", "b")), (0, 0, -1));
    let num = CollatorFmt::new(&intl, en.clone(), "sort", "variant", false, true, "").unwrap();
    assert_eq!(num.compare("item10", "item2"), 1);
    let zh = CollatorFmt::new(&intl, intl.resolve(&["zh-Hans".to_string()], &[]), "sort", "variant", false, false, "").unwrap();
    assert_eq!(zh.compare("北京", "上海"), -1); // pinyin bei < shang
    let l = ListFmt::new(&intl, en, "conjunction", "long").unwrap();
    assert_eq!(l.format(&["a".into(), "b".into(), "c".into()], false).text, "a, b, and c");
    assert_eq!(case_map(&intl, &utf16("istanbul"), "tr", true).unwrap(), utf16("İSTANBUL"));
    assert_eq!(case_map(&intl, &utf16("İSTANBUL"), "en", false).unwrap(), utf16("i\u{307}stanbul"));
}

#[test]
fn display_segment_locale() {
    let intl = common::intl(&["en", "de"], &["display", "segmenter"]);
    let de = intl.resolve(&["de".to_string()], &[]);
    assert_eq!(display_name(&intl, &de, "region", "US", "long", false), Ok(Some("Vereinigte Staaten".into())));
    assert_eq!(display_name(&intl, &de, "language", "fr-CA", "long", false), Ok(Some("Französisch (Kanada)".into())));
    assert!(display_name(&intl, &de, "region", "usa", "long", false).is_err());
    let en = intl.resolve(&["en".to_string()], &[]);
    assert_eq!(display_name(&intl, &en, "script", "Cans", "short", false), Ok(Some("UCAS".into())));
    assert_eq!(display_name(&intl, &en, "script", "Latn", "short", false), Ok(Some("Latin".into())));
    let en = intl.resolve(&["en".to_string()], &[]);
    let seg = segment(&intl, &en, "word", &"Hi, 👍 you".encode_utf16().collect::<Vec<_>>()).unwrap();
    assert_eq!(seg.boundaries, [0, 2, 3, 4, 6, 7, 10]);
    assert_eq!(seg.word_like_bits, [0b100001]);
    assert!(segment(&intl, &en, "grapheme", &"ab".encode_utf16().collect::<Vec<_>>()).unwrap().word_like_bits.is_empty());
    let gb = LocaleOptions { region: "GB".into(), hour_cycle: "h12".into(), ..LocaleOptions::default() };
    assert_eq!(locale_new("en", &gb), Ok("en-GB-u-hc-h12".into()));
    let de = locale_info("de-DE-u-co-phonebk-kn").unwrap();
    assert!(de.numeric);
    assert_eq!((de.base_name.as_str(), de.language.as_str(), de.region.as_str(), de.collation.as_str()), ("de-DE", "de", "DE", "phonebk"));
    assert!(!locale_info("de-u-kn-false").unwrap().numeric);
    assert_eq!(intl.locale_expand("zh-TW", true).as_deref(), Some("zh-Hant-TW"));
    assert_eq!(intl.locale_expand("en-Latn-US", false).as_deref(), Some("en"));
}

/// Minimal parser of the JSON strings gen-hangul.mjs writes (`\uXXXX` escapes, no surrogate pairs in the token set).
fn json_str(s: &str) -> String {
    let inner = &s[1..s.len() - 1];
    let mut out = String::new();
    let mut it = inner.chars();
    while let Some(c) = it.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match it.next().unwrap() {
            'u' => {
                let hex: String = it.by_ref().take(4).collect();
                out.push(char::from_u32(u32::from_str_radix(&hex, 16).unwrap()).unwrap());
            }
            '"' => out.push('"'),
            '\\' => out.push('\\'),
            other => panic!("escape {other}"),
        }
    }
    out
}

// Hangul is segmented as its own class (it joins only Hangul), also next to real Katakana: a syllable before Katakana is two words.
// tests/hangul-cases.txt holds Node's segmentation of every 1..3 token string over Hangul, Katakana and their neighbours.
#[test]
fn hangul_never_glues_to_katakana() {
    let intl = common::intl(&["en"], &["segmenter"]);
    let en = intl.resolve(&["en".to_string()], &[]);
    let (mut ok, mut bad) = (0, Vec::new());
    let (rows, patterns) = include_str!("hangul-cases.txt").lines().partition::<Vec<_>, _>(|l| l.contains('"'));
    assert_eq!(patterns.len(), 18);
    for line in rows.iter().flat_map(|row| row.split('\t')) {
        let (id, js) = line.split_once(':').unwrap();
        let s = json_str(js);
        let u: Vec<u16> = s.encode_utf16().collect();
        let mut cuts = patterns[id.parse::<usize>().unwrap()].split(',').map(|p| {
            let (i, word) = p.split_once(':').unwrap();
            (i.parse::<usize>().unwrap(), word)
        }).peekable();
        let mut expected = Vec::new();
        while let Some((i, word)) = cuts.next() {
            let end = cuts.peek().map_or(u.len(), |p| p.0);
            expected.push(format!("{i}:{}:{word}", String::from_utf16(&u[i..end]).unwrap()));
        }
        let want = expected.join("\u{1}");
        let seg = segment(&intl, &en, "word", &u).unwrap();
        let got: Vec<String> = seg
            .boundaries
            .windows(2)
            .enumerate()
            .map(|(i, w)| format!("{}:{}:{}", w[0], String::from_utf16_lossy(&u[w[0] as usize..w[1] as usize]), (seg.word_like_bits[i / 8] >> (i % 8)) & 1))
            .collect();
        // V8 reports a Hangul segment that ends in Extend / ZWJ as not word-like: for those rows only the boundaries are pinned
        let bounds_only = s.contains(['\u{301}', '\u{200d}']);
        let cut = |x: &str| if bounds_only { x.split('\u{1}').map(|p| p.rsplit_once(':').unwrap().0.to_string()).collect::<Vec<_>>().join("\u{1}") } else { x.to_string() };
        let got = got.join("\u{1}");
        if cut(&got) == cut(&want) {
            ok += 1;
        } else {
            bad.push(format!("{js}\n   want {:?}\n   got  {:?}", want.replace('\u{1}', " | "), got.replace('\u{1}', " | ")));
        }
    }
    assert!(bad.is_empty(), "{} of {} diverge:\n{}", bad.len(), ok + bad.len(), bad.iter().take(60).cloned().collect::<Vec<_>>().join("\n"));
    assert_eq!(ok,     1908);
}

#[test]
fn normalize_forms() {
    let intl = common::intl(&["en"], &["normalize"]);
    let units = |s: &str| s.encode_utf16().collect::<Vec<u16>>();
    for (form, want) in [("NFC", "\u{1e69}\u{fb01}\u{ac01}"), ("NFD", "s\u{323}\u{307}\u{fb01}\u{1100}\u{1161}\u{11a8}"), ("NFKC", "\u{1e69}fi\u{ac01}"), ("NFKD", "s\u{323}\u{307}fi\u{1100}\u{1161}\u{11a8}")] {
        assert_eq!(normalize(&intl, &units("s\u{307}\u{323}\u{fb01}\u{ac01}"), form).unwrap(), units(want), "{form}");
    }
    // an unpaired surrogate stays, and keeps the mark after it from the letter before it
    assert_eq!(normalize(&intl, &[0xd800, 0x65, 0x301, 0xdc00, 0x301, 0xd800], "NFC").unwrap(), [0xd800, 0xe9, 0xdc00, 0x301, 0xd800]);
}
