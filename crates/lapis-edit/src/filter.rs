//! Declarative filter rules: run synchronously before an edit commits, on non-composing text.
//!
//! TS writes the rules as data (`filter={[…]}`) sent with the session config; see [`FilterSet::parse`] for the FFI encoding.
//! Order: single line → charset → case → mask → maxLength. An insertion filtered out entirely produces no edit (returns `None`).

use crate::seg;
use std::ops::Range;

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Charset {
    Digits,
    Decimal,
    Hex,
    Ascii,
    /// Single-character class `[…]`: range table; `negated` is `[^…]`
    Class { ranges: Vec<(u32, u32)>, negated: bool },
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Case {
    Upper,
    Lower,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub enum Filter {
    /// Count of UTF-16 code units (like the DOM), excluding the composition
    MaxLength(u32),
    Charset(Charset),
    /// Implied by `<Input>`: newlines become spaces
    SingleLine,
    /// `#` digit, `A` letter, `*` any; the rest are literals
    Mask(Vec<char>),
    Transform(Case),
}

/// A filtered edit: replace `range` with `text`; the caret lands at `caret`.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Edit {
    pub range: Range<u32>,
    pub text: Vec<u16>,
    pub caret: u32,
}

#[derive(Clone, PartialEq, Eq, Debug, Default)]
pub struct FilterSet {
    pub rules: Vec<Filter>,
}

/// CJK keyboards often give full-width digits and symbols: map them to half-width (NFKC) before `digits` / `decimal` checks.
fn fold_fullwidth(c: char) -> char {
    match c as u32 {
        0xff10..=0xff19 => char::from_u32(c as u32 - 0xff10 + 0x30).unwrap(),
        0xff0e => '.',
        0xff0c => ',',
        0xff0d => '-',
        0xff0b => '+',
        _ => c,
    }
}

impl Charset {
    pub fn parse(spec: &str) -> Result<Charset, String> {
        match spec {
            "digits" => return Ok(Charset::Digits),
            "decimal" => return Ok(Charset::Decimal),
            "hex" => return Ok(Charset::Hex),
            "ascii" => return Ok(Charset::Ascii),
            _ => {}
        }
        let inner = spec
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .ok_or_else(|| format!("lapis: charset: expected digits, decimal, hex, ascii or a [class], got {spec:?}"))?;
        let (negated, inner) = match inner.strip_prefix('^') {
            Some(rest) => (true, rest),
            None => (false, inner),
        };
        let mut chars = vec![];
        let mut it = inner.chars();
        while let Some(c) = it.next() {
            if c == '\\' {
                chars.push((it.next().ok_or("lapis: charset: dangling escape")?, true));
            } else {
                chars.push((c, false));
            }
        }
        let mut ranges = vec![];
        let mut i = 0;
        while i < chars.len() {
            let (c, _) = chars[i];
            if i + 2 < chars.len() && chars[i + 1] == ('-', false) {
                let (d, _) = chars[i + 2];
                if (d as u32) < (c as u32) {
                    return Err(format!("lapis: charset: reversed range {c}-{d}"));
                }
                ranges.push((c as u32, d as u32));
                i += 3;
            } else {
                ranges.push((c as u32, c as u32));
                i += 1;
            }
        }
        Ok(Charset::Class { ranges, negated })
    }
    pub fn allows(&self, c: char) -> bool {
        match self {
            Charset::Digits => c.is_ascii_digit(),
            Charset::Decimal => c.is_ascii_digit() || matches!(c, '.' | ',' | '-'),
            Charset::Hex => c.is_ascii_hexdigit(),
            Charset::Ascii => (' '..='~').contains(&c),
            Charset::Class { ranges, negated } => {
                let hit = ranges.iter().any(|&(a, b)| (a..=b).contains(&(c as u32)));
                hit != *negated
            }
        }
    }
    fn folds(&self) -> bool {
        matches!(self, Charset::Digits | Charset::Decimal)
    }
}

fn is_slot(p: char) -> bool {
    matches!(p, '#' | 'A' | '*')
}

fn fits(p: char, c: char) -> bool {
    match p {
        '#' => c.is_ascii_digit(),
        'A' => c.is_alphabetic(),
        '*' => !c.is_control(),
        _ => false,
    }
}

fn to_units(s: &[char]) -> Vec<u16> {
    let mut out = vec![];
    let mut buf = [0u16; 2];
    for c in s {
        out.extend_from_slice(c.encode_utf16(&mut buf));
    }
    out
}

fn to_chars(u: &[u16]) -> Vec<char> {
    char::decode_utf16(u.iter().copied()).map(|r| r.unwrap_or('\u{fffd}')).collect()
}

/// Result of running [`FilterSet::apply_outcome`] on a proposed edit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FilterOutcome {
    /// Non-empty insertion was completely rejected by charset, mask, or length rules.
    Rejected,
    /// Input is valid under the active filters and produces no text diff against `text` (carries resulting caret).
    Unchanged(u32),
    /// Input produces a concrete replacement diff and resulting caret.
    Changed(Edit),
}

impl FilterSet {
    pub fn new(rules: Vec<Filter>) -> Self {
        FilterSet { rules }
    }
    pub fn is_empty(&self) -> bool {
        self.rules.is_empty()
    }
    pub fn max_length(&self) -> Option<u32> {
        self.rules.iter().filter_map(|r| if let Filter::MaxLength(n) = r { Some(*n) } else { None }).min()
    }
    fn mask(&self) -> Option<&[char]> {
        self.rules.iter().find_map(|r| if let Filter::Mask(p) = r { Some(p.as_slice()) } else { None })
    }

    /// FFI encoding: rules separated by U+001E, kind and argument by U+001F: `maxLength␟8`, `charset␟[0-9a-f]`, `singleLine`,
    /// `mask␟###-####`, `transform␟upper`.
    pub fn parse(spec: &str) -> Result<FilterSet, String> {
        let mut rules = vec![];
        for item in spec.split('\u{1e}').filter(|s| !s.is_empty()) {
            rules.push(Self::parse_rule(item)?);
        }
        Ok(FilterSet { rules })
    }

    pub fn parse_rule(item: &str) -> Result<Filter, String> {
        let (kind, arg) = item.split_once('\u{1f}').unwrap_or((item, ""));
        Ok(match kind {
            "maxLength" => Filter::MaxLength(arg.parse().map_err(|_| format!("lapis: maxLength: bad value {arg:?}"))?),
            "charset" => Filter::Charset(Charset::parse(arg)?),
            "singleLine" => Filter::SingleLine,
            "mask" => {
                if arg.is_empty() {
                    return Err("lapis: mask: empty pattern".into());
                }
                Filter::Mask(arg.chars().collect())
            }
            "transform" => Filter::Transform(match arg {
                "upper" => Case::Upper,
                "lower" => Case::Lower,
                _ => return Err(format!("lapis: transform: expected upper or lower, got {arg:?}")),
            }),
            _ => return Err(format!("lapis: unknown filter {kind:?}")),
        })
    }

    /// Rules that look only at the inserted text (single line, charset, case).
    pub fn filter_inserted(&self, s: &[u16]) -> Vec<u16> {
        let mut chars = to_chars(s);
        for rule in &self.rules {
            match rule {
                Filter::SingleLine => {
                    let mut out = Vec::with_capacity(chars.len());
                    let mut i = 0;
                    while i < chars.len() {
                        if chars[i] == '\r' && chars.get(i + 1) == Some(&'\n') {
                            out.push(' ');
                            i += 2;
                            continue;
                        }
                        out.push(if chars[i] == '\n' || chars[i] == '\r' { ' ' } else { chars[i] });
                        i += 1;
                    }
                    chars = out;
                }
                Filter::Charset(cs) => {
                    chars = chars
                        .into_iter()
                        .map(|c| if cs.folds() { fold_fullwidth(c) } else { c })
                        .filter(|&c| cs.allows(c))
                        .collect();
                }
                Filter::Transform(case) => {
                    let s: String = chars.iter().collect();
                    let t = match case {
                        Case::Upper => s.to_uppercase(),
                        Case::Lower => s.to_lowercase(),
                    };
                    chars = t.chars().collect();
                }
                _ => {}
            }
        }
        to_units(&chars)
    }

    /// Runs the rules before `range` of text is replaced with `inserted`. `marked_len` is the composition length excluded from the length (0 on commit);
    /// `backward` gives the delete direction (used by the mask to skip literals). `None`: the insertion was filtered out entirely and the edit is void.
    pub fn apply(&self, text: &[u16], range: Range<u32>, inserted: &[u16], marked_len: u32, backward: bool) -> Option<Edit> {
        self.apply_lazy(text.len() as u32, || text, range, inserted, marked_len, backward, &mut [])
    }

    pub fn apply_outcome(&self, text: &[u16], range: Range<u32>, inserted: &[u16], marked_len: u32, backward: bool) -> FilterOutcome {
        self.apply_outcome_lazy(text.len() as u32, || text, range, inserted, marked_len, backward, &mut [])
    }

    pub(crate) fn apply_lazy<T: AsRef<[u16]>>(&self, len: u32, text: impl FnOnce() -> T,
        range: Range<u32>, inserted: &[u16], marked_len: u32, backward: bool, ends: &mut [u32]) -> Option<Edit> {
        match self.apply_outcome_lazy(len, text, range, inserted, marked_len, backward, ends) {
            FilterOutcome::Changed(edit) => Some(edit),
            FilterOutcome::Unchanged(_) | FilterOutcome::Rejected => None,
        }
    }

    pub(crate) fn apply_outcome_lazy<T: AsRef<[u16]>>(&self, len: u32, text: impl FnOnce() -> T,
        range: Range<u32>, inserted: &[u16], marked_len: u32, backward: bool, ends: &mut [u32]) -> FilterOutcome {
        let (a, b) = (range.start.min(len), range.end.min(len).max(range.start.min(len)));
        let filtered = self.filter_inserted(inserted);
        if !inserted.is_empty() && filtered.is_empty() {
            return FilterOutcome::Rejected;
        }
        let room = |edit: &Range<u32>| self.max_length().map(|max| {
            max.saturating_sub(len.saturating_sub(edit.len() as u32).saturating_sub(marked_len))
        });
        if let Some(p) = self.mask() {
            let text = text();
            let mut typed = filtered;
            loop {
                let mut moved = ends.to_vec();
                let Some(edit) = self.apply_mask(p, text.as_ref(), a, b, &typed, backward, &mut moved) else {
                    return FilterOutcome::Rejected;
                };
                // Over the limit, less of what was typed goes in; the mask may have moved old characters, which all stay.
                if typed.is_empty() || room(&edit.range).is_none_or(|room| edit.text.len() as u32 <= room) {
                    ends.copy_from_slice(&moved);
                    return if edit.range.is_empty() && edit.text.is_empty() {
                        FilterOutcome::Unchanged(edit.caret)
                    } else {
                        FilterOutcome::Changed(edit)
                    };
                }
                let bounds = seg::grapheme_boundaries(&typed);
                typed.truncate(bounds.iter().rev().copied().find(|&x| (x as usize) < typed.len()).unwrap_or(0) as usize);
                if typed.is_empty() {
                    return FilterOutcome::Rejected;
                }
            }
        }
        for p in ends.iter_mut() { *p = crate::protocol::transform_pos(*p, &(a..b), filtered.len() as u32); }
        let mut edit = Edit { range: a..b, caret: a + filtered.len() as u32, text: filtered };
        if let Some(room) = room(&edit.range) {
            if edit.text.len() as u32 > room {
                // Truncate the inserted text at grapheme cluster boundaries
                let bounds = seg::grapheme_boundaries(&edit.text);
                let cut = bounds.iter().rev().copied().find(|&x| x <= room).unwrap_or(0);
                if cut == 0 && !inserted.is_empty() {
                    return FilterOutcome::Rejected;
                }
                let lost = edit.text.len() as u32 - cut;
                let trimmed = edit.range.start + cut..edit.range.start + cut + lost;
                for p in ends { *p = crate::protocol::transform_pos(*p, &trimmed, 0); }
                edit.text.truncate(cut as usize);
                edit.caret = edit.caret.saturating_sub(lost).max(edit.range.start).min(edit.range.start + cut);
            }
        }
        if edit.range.is_empty() && edit.text.is_empty() {
            return FilterOutcome::Unchanged(edit.caret);
        }
        FilterOutcome::Changed(edit)
    }

    fn apply_mask(&self, pat: &[char], text: &[u16], a: u32, b: u32, ins: &[u16], backward: bool, ends: &mut [u32]) -> Option<Edit> {
        let tc = to_chars(text);
        // Code unit index → char index (the mask aligns by char)
        let unit_to_char = |u: u32| -> usize { String::from_utf16_lossy(&text[..u as usize]).chars().count() };
        let (mut ca, mut cb) = (unit_to_char(a), unit_to_char(b));
        // Where each character of the field stands in the mask: is it one of its literals, and after how many of them. A
        // character that found no slot leaves a gap, so a literal is not always at the index it has in the mask.
        let mut places = Vec::with_capacity(tc.len());
        let (mut j, mut literals) = (0usize, 0usize);
        for &ch in &tc {
            while j < pat.len() && !is_slot(pat[j]) && pat[j] != ch {
                j += 1;
                literals += 1;
            }
            let mut literal = j < pat.len() && !is_slot(pat[j]);
            if !literal && j < pat.len() && !fits(pat[j], ch) {
                if let Some(k) = (j..pat.len()).find(|&k| !is_slot(pat[k])).filter(|&k| pat[k] == ch) {
                    literals += pat[j..k].iter().filter(|&&p| !is_slot(p)).count();
                    (j, literal) = (k, true);
                }
            }
            places.push((literal, literals));
            literals += usize::from(literal);
            j += 1;
        }
        let literal_at = |i: usize| -> bool { places.get(i).is_some_and(|p| p.0) };
        // The deletion touches only literals: skip them and delete up to the next (or previous) real character
        if ins.is_empty() && ca < cb && (ca..cb).all(literal_at) {
            if backward {
                while ca > 0 && literal_at(ca - 1) {
                    ca -= 1;
                }
                ca = ca.saturating_sub(1);
            } else {
                while cb < tc.len() && literal_at(cb) {
                    cb += 1;
                }
                cb = (cb + 1).min(tc.len());
            }
        }
        // Each with the group it stands in: the characters typed now have none to go back to.
        let old = |i: usize| (!literal_at(i)).then(|| (tc[i], places[i].1));
        let mut raw: Vec<(char, usize)> = (0..ca).filter_map(old).collect();
        // Full-width digits (CJK keyboards) enter the slots as half-width
        let ic: Vec<char> = to_chars(ins).into_iter().map(fold_fullwidth).collect();
        let caret_raw = raw.len() + ic.len();
        raw.extend(ic.iter().map(|&c| (c, 0)));
        raw.extend((cb..tc.len()).filter_map(old));
        // Apply: a literal is auto-filled only when more characters follow. Old characters that do not fit the current slot stay in their original group.
        let mut out: Vec<char> = vec![];
        let mut literal_out: Vec<bool> = vec![];
        let mut group = 0;
        let mut caret_after = vec![0usize; raw.len() + 1];
        let (mut j, mut r) = (0usize, 0usize);
        while j < pat.len() && r < raw.len() {
            if !is_slot(pat[j]) {
                out.push(pat[j]);
                literal_out.push(true);
                j += 1;
                group += 1;
                continue;
            }
            let (ch, from) = raw[r];
            if fits(pat[j], ch) {
                out.push(ch);
                literal_out.push(false);
                j += 1;
            } else if from > group {
                while j < pat.len() && is_slot(pat[j]) {
                    j += 1;
                }
                continue;
            }
            r += 1;
            caret_after[r] = out.len();
        }
        // Keep trailing literals only when a character really filled a slot after them
        let mut keep = out.len();
        while keep > 0 && literal_out[keep - 1] {
            keep -= 1;
        }
        out.truncate(keep);
        literal_out.truncate(keep);
        caret_after[r + 1..=raw.len()].fill(out.len());
        for c in caret_after.iter_mut() {
            *c = (*c).min(out.len());
        }
        let caret_chars = caret_after[caret_raw.min(raw.len())];
        if !ins.is_empty() {
            // None of the inserted characters fit: void
            let before = caret_after[caret_raw - ic.len()];
            let placed = (caret_raw - ic.len()..caret_raw).any(|k| caret_after[k + 1] > caret_after[k]);
            if !placed && before == caret_chars {
                return None;
            }
        }
        // Minimal difference from the original
        let new_units = to_units(&out);
        let caret = to_units(&out[..caret_chars]).len() as u32;
        // The selection follows its slots. A new separator before the first slot stays outside.
        let start = ends.iter().copied().min();
        for p in ends {
            let i = unit_to_char(*p);
            let kept = (0..i).filter(|&k| !(ca..cb).contains(&k) && !literal_at(k)).count();
            let mut at = caret_after[kept];
            let leading = Some(*p) == start && !literal_at(i);
            let limit = if leading { out.len() } else if (at..i).all(literal_at) { i.min(out.len()) } else { at };
            while at < limit && literal_out[at] { at += 1; }
            *p = out[..at].iter().map(|c| c.len_utf16() as u32).sum();
        }
        if !ins.is_empty() && new_units == text {
            // The same characters again: they were taken, though nothing looks different. The edit restates them, so that it is not a refusal.
            let range = a.min(caret)..b.max(caret);
            return Some(Edit { text: text[range.start as usize..range.end as usize].to_vec(), range, caret });
        }
        let (range, text) = crate::protocol::min_diff(text, &new_units);
        Some(Edit { range, text, caret })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utf16;

    fn run(f: &FilterSet, text: &str, a: u32, b: u32, ins: &str) -> Option<(String, u32)> {
        let t = utf16(text);
        f.apply(&t, a..b, &utf16(ins), 0, true).map(|e| {
            let mut v = t.clone();
            v.splice(e.range.start as usize..e.range.end as usize, e.text.iter().copied());
            (String::from_utf16(&v).unwrap(), e.caret)
        })
    }

    #[test]
    fn max_length_counts_utf16_units_and_cuts_at_grapheme_boundaries() {
        let f = FilterSet::new(vec![Filter::MaxLength(4)]);
        assert_eq!(run(&f, "ab", 2, 2, "cde"), Some(("abcd".into(), 4)));
        assert_eq!(run(&f, "abcd", 4, 4, "x"), None);
        // An emoji takes two code units: with room for only one, drop it entirely
        assert_eq!(run(&f, "abc", 3, 3, "😀"), None);
        // Replace a selection
        assert_eq!(run(&f, "abcd", 1, 3, "xyz"), Some(("axyd".into(), 3)));
        // The selection is replaced by a grapheme that does not fit at all: give up entirely and keep the selection; delete still works
        assert_eq!(run(&f, "abcd", 1, 2, "😀"), None);
        assert_eq!(run(&f, "abcd", 1, 3, "👩‍👩‍👧"), None);
        assert_eq!(run(&f, "abcd", 1, 3, "e\u{301}xy"), Some(("ae\u{301}d".into(), 3)));
        assert_eq!(run(&f, "abcd", 1, 2, ""), Some(("acd".into(), 1)));
    }

    /// The TypeScript side runs the same cases (packages/lapis/test/ui/text-input-filters.test.mjs).
    #[test]
    fn what_a_slot_of_a_mask_takes() {
        for line in include_str!("../../../packages/lapis/test/fixtures/mask-cases.tsv").lines() {
            let [slot, code, takes] = line.split('\t').collect::<Vec<_>>()[..] else { panic!("{line}") };
            let c = char::from_u32(u32::from_str_radix(code, 16).unwrap()).unwrap().to_string();
            let f = FilterSet::new(vec![Filter::Mask(slot.chars().collect())]);
            assert_eq!(run(&f, "", 0, 0, &c).map(|r| r.0), (takes == "1").then_some(c), "{line}");
        }
    }

    /// The TypeScript side runs the same cases (text-input-filters.test.mjs).
    #[test]
    fn what_a_named_charset_keeps_of_signs_and_separators() {
        let cases = include_str!("../../../packages/lapis/test/fixtures/charset-cases.tsv");
        assert!(cases.lines().count() > 8);
        for line in cases.lines() {
            let [spec, typed, kept] = line.split('\t').collect::<Vec<_>>()[..] else { panic!("{line}") };
            let f = FilterSet::new(vec![Filter::Charset(Charset::parse(spec).unwrap())]);
            assert_eq!(run(&f, "", 0, 0, typed).map(|r| r.0).as_deref(), Some(kept), "{line}");
        }
    }

    #[test]
    fn charset_folds_fullwidth_digits_for_digits_and_decimal() {
        let f = FilterSet::parse("charset\u{1f}digits").unwrap();
        assert_eq!(run(&f, "", 0, 0, "１２a3"), Some(("123".into(), 3)));
        assert_eq!(run(&f, "1", 1, 1, "x"), None);
        let f = FilterSet::parse("charset\u{1f}[0-9a-fA-F]\u{1e}transform\u{1f}upper").unwrap();
        assert_eq!(run(&f, "", 0, 0, "c0ffee!z"), Some(("C0FFEE".into(), 6)));
        let f = FilterSet::parse("charset\u{1f}[^ ]").unwrap();
        assert_eq!(run(&f, "", 0, 0, "a b"), Some(("ab".into(), 2)));
    }

    #[test]
    fn single_line_maps_line_breaks_to_spaces() {
        let f = FilterSet::new(vec![Filter::SingleLine]);
        assert_eq!(run(&f, "", 0, 0, "a\r\nb\nc\rd"), Some(("a b c d".into(), 7)));
    }

    #[test]
    fn a_mask_takes_the_same_character_again() {
        let f = FilterSet::new(vec![Filter::Mask("###".chars().collect())]);
        for ins in ["2", "２"] {
            assert_eq!(run(&f, "123", 1, 2, ins), Some(("123".into(), 2)));
            assert_eq!(run(&f, "222", 1, 1, ins), Some(("222".into(), 2)));
        }
        assert_eq!(run(&f, "123", 1, 2, "你"), None);
        assert_eq!(run(&f, "123", 3, 3, "3"), None);
    }

    #[test]
    fn mask_fills_literals_and_skips_them_on_delete() {
        let f = FilterSet::parse("mask\u{1f}###-####").unwrap();
        assert_eq!(run(&f, "", 0, 0, "1234567"), Some(("123-4567".into(), 8)));
        assert_eq!(run(&f, "123", 3, 3, "4"), Some(("123-4".into(), 5)));
        // Literals are not filled in early
        assert_eq!(run(&f, "12", 2, 2, "3"), Some(("123".into(), 3)));
        // Backspace onto a literal: skip it and delete the digit before it
        assert_eq!(run(&f, "123-4", 3, 4, ""), Some(("124".into(), 2)));
        // Characters that do not match the slot are dropped
        assert_eq!(run(&f, "12", 2, 2, "x"), None);
        // Insert in the middle: later characters shift along
        assert_eq!(run(&f, "123-4567", 1, 1, "9"), Some(("192-3456".into(), 2)));
    }

    /// The TypeScript side runs the same cases (text-input-filters.test.mjs).
    #[test]
    fn a_mask_keeps_what_is_still_legal_where_it_is() {
        let text = include_str!("../../../packages/lapis/test/fixtures/mask-edits.tsv");
        for line in text.lines() {
            let [spec, max, before, a, b, ins, after] = line.split('\t').collect::<Vec<_>>()[..] else { panic!("{line}") };
            let mut rules = vec![Filter::Mask(spec.chars().collect())];
            if !max.is_empty() {
                rules.push(Filter::MaxLength(max.parse().unwrap()));
            }
            let got = run(&FilterSet::new(rules), before, a.parse().unwrap(), b.parse().unwrap(), ins);
            assert_eq!(got.map_or("refused".into(), |r| r.0), after, "{line}");
        }
    }

    #[test]
    fn bad_specs_are_rejected() {
        for (spec, reason) in [
            ("charset\u{1f}letters", "charset: expected digits"),
            ("transform\u{1f}title", "transform: expected upper or lower"),
            ("bogus", "unknown filter"),
            ("charset\u{1f}[z-a]", "charset: reversed range z-a"),
            ("mask\u{1f}", "mask: empty pattern"),
        ] {
            let error = FilterSet::parse(spec).err().unwrap();
            assert!(error.contains(reason), "{error}");
        }
    }
}
