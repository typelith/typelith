// The ASCII fast path of packages/std/src/intl/text.ts (ASCII_ROOT_ORDER, ASCII_ROOT_LANGS, asciiCompare) checked against ICU4X's
// Collator (default options: sort, variant, punctuation not ignored, not numeric, caseFirst false) language by language: all single character pairs, two-string pairs and random strings.
mod common;

use lith_intl::text::CollatorFmt;

const SOURCE: &str = include_str!("../../../packages/std/src/intl/text.ts");

/// Takes the string literal of `const NAME = "…";` (only the escapes \t \n \f \r \uXXXX \" \\)
fn literal(name: &str) -> String {
    let head = format!("const {name} = \"");
    let at = SOURCE.find(&head).unwrap_or_else(|| panic!("{name} not found")) + head.len();
    let mut out = String::new();
    let mut it = SOURCE[at..].chars();
    while let Some(c) = it.next() {
        match c {
            '"' => return out,
            '\\' => match it.next().unwrap() {
                't' => out.push('\t'),
                'n' => out.push('\n'),
                'f' => out.push('\u{c}'),
                'r' => out.push('\r'),
                'u' => {
                    let hex: String = (0..4).map(|_| it.next().unwrap()).collect();
                    out.push(char::from_u32(u32::from_str_radix(&hex, 16).unwrap()).unwrap());
                }
                c @ ('"' | '\\' | '\'') => out.push(c),
                c => panic!("unexpected escape \\{c}"),
            },
            c => out.push(c),
        }
    }
    panic!("{name}: unterminated literal")
}

/// Same algorithm as asciiRanks / asciiCompare in intl/text.ts
struct Fast {
    rank: [u32; 128],
}

impl Fast {
    fn new() -> Self {
        let order = literal("ASCII_ROOT_ORDER");
        let mut rank = [0u32; 128];
        for (i, c) in order.chars().enumerate() {
            rank[c as usize] = i as u32 + 1;
        }
        for c in b'A'..=b'Z' {
            rank[c as usize] = rank[c as usize + 32];
        }
        Fast { rank }
    }

    fn compare(&self, a: &[u8], b: &[u8]) -> i32 {
        let (mut i, mut j, mut tertiary) = (0, 0, 0);
        loop {
            let (mut ra, mut ua) = (0, false);
            while i < a.len() && ra == 0 {
                let c = a[i];
                i += 1;
                ra = self.rank[c as usize];
                ua = c.is_ascii_uppercase();
            }
            let (mut rb, mut ub) = (0, false);
            while j < b.len() && rb == 0 {
                let c = b[j];
                j += 1;
                rb = self.rank[c as usize];
                ub = c.is_ascii_uppercase();
            }
            if ra == 0 {
                return if rb == 0 { tertiary } else { -1 };
            }
            if rb == 0 {
                return 1;
            }
            if ra != rb {
                return if ra < rb { -1 } else { 1 };
            }
            if tertiary == 0 && ua != ub {
                tertiary = if ua { 1 } else { -1 };
            }
        }
    }
}

#[test]
fn ascii_fast_path_matches_icu4x() {
    let langs: Vec<String> = literal("ASCII_ROOT_LANGS").split(' ').map(str::to_string).collect();
    let refs: Vec<&str> = langs.iter().map(String::as_str).collect();
    let intl = common::intl(&refs, &["collator"]);
    let fast = Fast::new();
    // Every printable character is in the table; only control characters are outside
    for c in 0u8..128 {
        assert_eq!(fast.rank[c as usize] == 0, c < 9 || (14..32).contains(&c) || c == 127, "rank of {c}");
    }
    let alphabet: Vec<u8> = (0u8..128).collect();
    let mut pairs: Vec<(Vec<u8>, Vec<u8>)> = Vec::new();
    for &x in &alphabet {
        for &y in &alphabet {
            pairs.push((vec![x], vec![y]));
        }
    }
    // Two strings: combinations of case, punctuation, ignorable characters and lengths
    let small: &[u8] = b"aAbB-_ 1\t\x00\x7f.Zz";
    for &a in small {
        for &b in small {
            for &c in small {
                for &d in small {
                    pairs.push((vec![a, b], vec![c, d]));
                }
            }
        }
    }
    let mut seed: u64 = 0x5eed;
    fn next(seed: &mut u64) -> usize {
        *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (*seed >> 33) as usize
    }
    fn word(seed: &mut u64, n: usize, alphabet: &[u8], small: &[u8]) -> Vec<u8> {
        (0..n)
            .map(|_| if next(seed).is_multiple_of(4) { alphabet[next(seed) % 128] } else { small[next(seed) % small.len()] })
            .collect()
    }
    for _ in 0..20000 {
        let (la, lb) = (next(&mut seed) % 7, next(&mut seed) % 7);
        let a = word(&mut seed, la, &alphabet, small);
        let mut b = if next(&mut seed).is_multiple_of(3) { a.clone() } else { word(&mut seed, lb, &alphabet, small) };
        if next(&mut seed).is_multiple_of(2) && !b.is_empty() {
            let k = next(&mut seed) % b.len();
            b[k] = b[k].to_ascii_uppercase();
        }
        pairs.push((a, b));
    }
    for lang in &langs {
        let li = intl.resolve(std::slice::from_ref(lang), &[]);
        assert!(li.tag.starts_with(lang.as_str()), "{lang} resolved to {}", li.tag);
        let c = CollatorFmt::new(&intl, li, "sort", "variant", false, false, "false").unwrap();
        for (a, b) in &pairs {
            let (sa, sb) = (std::str::from_utf8(a).unwrap(), std::str::from_utf8(b).unwrap());
            assert_eq!(fast.compare(a, b), c.compare(sa, sb), "{lang}: {sa:?} vs {sb:?}");
        }
    }
}
