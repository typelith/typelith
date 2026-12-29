//! ICU runs are appended to one string. Only formatToParts records UTF-16 offsets.
use std::fmt;
use writeable::{Part, PartsWrite, Writeable};

// Stable byte tags shared with intl/options.ts.
const TYPES: &[&str] = &["literal", "integer", "group", "decimal", "fraction", "minusSign", "plusSign", "nan", "infinity", "percentSign", "currency", "unit", "compact", "exponentSeparator", "exponentMinusSign", "exponentInteger", "era", "year", "relatedYear", "yearName", "month", "day", "weekday", "dayPeriod", "hour", "minute", "second", "timeZoneName", "element"];

#[derive(Debug, Default)]
pub struct Parts {
    pub text: String,
    pub types: Vec<u8>,
    pub bounds: Vec<u32>,
}

impl Parts {
    pub fn new(parts: bool) -> Self {
        Self { bounds: if parts { vec![0] } else { Vec::new() }, ..Self::default() }
    }

    pub fn iter(&self) -> impl Iterator<Item = (&'static str, &str)> {
        let mut rest = self.text.as_str();
        self.types.iter().zip(self.bounds.windows(2)).map(move |(&tag, b)| {
            let mut chars = rest.chars();
            let mut units = b[1] - b[0];
            while units > 0 {
                units -= chars.next().unwrap().len_utf16() as u32;
            }
            let value = &rest[..rest.len() - chars.as_str().len()];
            rest = chars.as_str();
            (TYPES[tag as usize], value)
        })
    }

    pub fn push(&mut self, ty: &'static str, s: &str) {
        if s.is_empty() {
            return;
        }
        // Direction marks carried by signs (U+200E, U+061C in ar) are listed separately as literal, as in V8
        if !self.bounds.is_empty() && ty != "literal" {
            let bidi = |c: char| matches!(c, '\u{200e}' | '\u{200f}' | '\u{061c}');
            let start = s.find(|c: char| !bidi(c)).unwrap_or(s.len());
            let end = s.rfind(|c: char| !bidi(c)).map(|i| i + s[i..].chars().next().unwrap().len_utf8()).unwrap_or(start).max(start);
            if start > 0 || end < s.len() {
                self.push("literal", &s[..start]);
                if end > start {
                    self.push_raw(ty, &s[start..end]);
                }
                self.push("literal", &s[end..]);
                return;
            }
        }
        self.push_raw(ty, s);
    }

    /// A part that is never merged into its predecessor (ListFormat elements with no literal between them).
    pub fn push_distinct(&mut self, ty: &'static str, s: &str) {
        if !s.is_empty() {
            self.push_with(ty, s, false);
        }
    }

    fn push_raw(&mut self, ty: &'static str, s: &str) {
        self.push_with(ty, s, true);
    }

    fn push_with(&mut self, ty: &'static str, s: &str, merge: bool) {
        self.text.push_str(s);
        if let Some(end) = self.bounds.last_mut() {
            let next = *end + s.encode_utf16().count() as u32;
            if merge && self.types.last().is_some_and(|&tag| TYPES[tag as usize] == ty) {
                *end = next;
            } else {
                self.types.push(TYPES.iter().position(|&t| t == ty).expect("Intl part type") as u8);
                self.bounds.push(next);
            }
        }
    }

    pub fn write(&mut self, w: &impl Writeable, map: fn(&Part) -> Option<&'static str>) {
        if self.bounds.is_empty() {
            w.write_to(&mut self.text).unwrap();
        } else {
            collect(w, map, |ty, s| self.push(ty, s));
        }
    }

    /// Pattern text (the affixes around the number): signs (the strings in `signs`) are listed as minusSign / plusSign; whitespace, direction marks and parentheses at both ends are literal,
    /// the middle is `ty` (percentSign, currency, unit, compact)
    pub fn affix(&mut self, s: &str, ty: &'static str, signs: &[(&str, &'static str)]) -> bool {
        let mut rest = s;
        let mut found = false;
        while !rest.is_empty() {
            // Find the earliest sign
            let mut next: Option<(usize, usize, &'static str)> = None;
            for (sym, sty) in signs {
                if sym.is_empty() || found {
                    continue;
                }
                if let Some(i) = rest.find(sym) {
                    if next.is_none_or(|(j, _, _)| i < j) {
                        next = Some((i, sym.len(), sty));
                    }
                }
            }
            let (run, after) = match next {
                Some((i, _, _)) => (&rest[..i], Some(i)),
                None => (rest, None),
            };
            self.run(run, ty);
            match (next, after) {
                (Some((i, n, sty)), Some(_)) => {
                    self.push(sty, &rest[i..i + n]);
                    rest = &rest[i + n..];
                    found = true;
                }
                _ => break,
            }
        }
        found
    }

    fn run(&mut self, s: &str, ty: &'static str) {
        let lit = |c: char| c.is_whitespace() || matches!(c, '\u{200e}' | '\u{200f}' | '\u{061c}' | '(' | ')');
        let start = s.find(|c: char| !lit(c)).unwrap_or(s.len());
        let end = s.rfind(|c: char| !lit(c)).map(|i| i + s[i..].chars().next().unwrap().len_utf8()).unwrap_or(start);
        self.push("literal", &s[..start]);
        if end > start {
            self.push(ty, &s[start..end]);
        }
        self.push("literal", &s[end.max(start)..]);
    }
}

pub(crate) fn collect_pattern(w: &impl writeable::TryWriteable<Error: std::fmt::Debug>, map: fn(&Part) -> Option<&'static str>, push: &mut dyn FnMut(&'static str, &str)) {
    let mut c = Collector { push, kind: "literal", map };
    w.try_write_to_parts(&mut c).unwrap().expect("preloaded date pattern");
}

pub fn collect(w: &impl Writeable, map: fn(&Part) -> Option<&'static str>, mut push: impl FnMut(&'static str, &str)) {
    let mut c = Collector { push: &mut push, kind: "literal", map };
    w.write_to_parts(&mut c).unwrap();
}

struct Collector<'a> {
    push: &'a mut dyn FnMut(&'static str, &str),
    kind: &'static str,
    map: fn(&Part) -> Option<&'static str>,
}

impl fmt::Write for Collector<'_> {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        (self.push)(self.kind, s);
        Ok(())
    }
}

impl PartsWrite for Collector<'_> {
    type SubPartsWrite = Self;
    fn with_part(&mut self, part: Part, mut f: impl FnMut(&mut Self) -> fmt::Result) -> fmt::Result {
        let old = self.kind;
        self.kind = (self.map)(&part).unwrap_or(old);
        let result = f(self);
        self.kind = old;
        result
    }
}

/// The parts of icu_decimal
pub fn decimal_part(p: &Part) -> Option<&'static str> {
    use icu::decimal::parts as d;
    Some(if *p == d::INTEGER {
        "integer"
    } else if *p == d::FRACTION {
        "fraction"
    } else if *p == d::GROUP {
        "group"
    } else if *p == d::DECIMAL {
        "decimal"
    } else if *p == d::MINUS_SIGN {
        "minusSign"
    } else if *p == d::PLUS_SIGN {
        "plusSign"
    } else {
        return None;
    })
}

#[test]
fn columns_follow_utf16_runs_only_in_parts_mode() {
    for enabled in [false, true] {
        let mut out = Parts::new(enabled);
        out.push("element", "🌱");
        out.push("element", "e\u{301}");
        out.push("literal", " ");
        out.push("minusSign", "\u{061c}-");
        out.push("integer", "1");
        out.push("integer", "2");
        assert_eq!(out.text, "🌱e\u{301} \u{061c}-12");
        if enabled {
            assert_eq!(out.bounds, [0, 4, 6, 7, 9]);
            assert_eq!(out.iter().collect::<Vec<_>>(), [
                ("element", "🌱e\u{301}"), ("literal", " \u{061c}"), ("minusSign", "-"), ("integer", "12"),
            ]);
        } else {
            assert!(out.bounds.is_empty() && out.types.is_empty());
        }
    }
}
