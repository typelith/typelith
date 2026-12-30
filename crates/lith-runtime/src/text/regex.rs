//! Only immutable compiled patterns cross isolate boundaries. Match ranges
//! are UTF-16 offsets, including on the ASCII fast path.
use crate::object::string::Repr;
use regress::{backends, Flags, Match, Regex};
use parking_lot::Mutex;
use std::{
    cell::RefCell,
    collections::HashSet,
    sync::{Arc, LazyLock},
};

const FLAGS: &str = "dgimsuvy";
const INDICES: u16 = 1;
const ICASE: u16 = 4;
const UNICODE: u16 = 32;
const SETS: u16 = 64;
const STICKY: u16 = 128;

fn canonical(flags: &[u16]) -> Option<(String, u16)> {
    let mut bits = 0;
    for &unit in flags {
        let bit = 1 << FLAGS.find(char::from_u32(unit.into())?)?;
        if bits & bit != 0 {
            return None;
        }
        bits |= bit;
    }
    if bits & (UNICODE | SETS) == UNICODE | SETS {
        return None;
    }
    let flags = FLAGS
        .chars()
        .enumerate()
        .filter_map(|(i, c)| (bits & (1 << i) != 0).then_some(c))
        .collect();
    Some((flags, bits))
}

// Keep the original code units, including lone surrogates, in .source.
fn escape(pattern: &[u16]) -> Box<[u16]> {
    if pattern.is_empty() {
        return "(?:)".encode_utf16().collect();
    }
    let mut out = Vec::new();
    let (mut escaped, mut class) = (false, false);
    for &c in pattern {
        if !escaped {
            if c == 91 {
                class = true;
            }
            if c == 93 {
                class = false;
            }
            if (c == 47 && !class) || matches!(c, 10 | 13 | 0x2028 | 0x2029) {
                out.push(92);
            }
        }
        match c {
            10 => out.push(110),
            13 => out.push(114),
            0x2028 => out.extend("u2028".encode_utf16()),
            0x2029 => out.extend("u2029".encode_utf16()),
            _ => out.push(c),
        }
        escaped = !escaped && c == 92;
    }
    out.into()
}

struct CompiledRegExp {
    inner: Regex,
    sticky_probe: Option<Regex>,
    suffix_independent: bool,
    source: Box<[u16]>,
    flags: Box<str>,
    bits: u16,
    ascii_safe: bool,
    prefix: Option<u8>,
    capture_count: u32,
    group_names: Box<[Box<str>]>,
}

type Pool = lru::LruCache<(Box<[u16]>, u16), Arc<CompiledRegExp>>;
static POOL: LazyLock<Mutex<Pool>> = LazyLock::new(|| {
    Mutex::new(Pool::new(std::num::NonZeroUsize::new(512).unwrap()))
});

fn decode_group_name(slice: &[u32]) -> Option<String> {
    let (mut name, mut i) = (String::new(), 0);
    while i < slice.len() {
        if slice[i] == 92 && slice.get(i + 1) == Some(&117) {
            i += 2;
            let cp = if slice.get(i) == Some(&123) {
                let rel = slice[i + 1..].iter().position(|&v| v == 125)?;
                let v = fold::hex(&slice[i + 1..i + 1 + rel])?;
                i += rel + 2;
                v
            } else {
                let mut v = fold::hex(slice.get(i..i + 4)?)?;
                i += 4;
                if (0xd800..=0xdbff).contains(&v) && slice.get(i..i + 2) == Some(&[92, 117]) {
                    if let Some(lo) = slice.get(i + 2..i + 6).and_then(fold::hex).filter(|l| (0xdc00..=0xdfff).contains(l)) {
                        v = 0x10000 + ((v - 0xd800) << 10) + (lo - 0xdc00);
                        i += 6;
                    }
                }
                v
            };
            name.push(char::from_u32(cp)?);
        } else {
            name.push(char::from_u32(slice[i])?);
            i += 1;
        }
    }
    Some(name)
}

struct GroupInfo {
    names: Box<[Box<str>]>,
    inline_icase: bool,
}

fn after_class(codes: &[u32], mut i: usize, unicode_sets: bool) -> usize {
    let mut d = 1usize;
    i += 1;
    while i < codes.len() && d > 0 {
        match codes[i] {
            92 => i += 2,
            91 if unicode_sets => { d += 1; i += 1; }
            93 => { d -= 1; i += 1; }
            _ => i += 1,
        }
    }
    i
}

// Capture group names in capture-ID order (regress 0.12 emit.rs:352 reverses names
// inside lookbehinds) + ECMA-262 duplicate-name disjointness across `|` branches.
fn scan_groups(codes: &[u32], unicode_sets: bool) -> Option<GroupInfo> {
    let mut inline_icase = false;
    let mut frames: Vec<(HashSet<String>, HashSet<String>, Option<String>)> = vec![Default::default()];
    let (mut names, mut has_named, mut i) = (Vec::<Box<str>>::new(), false, 0);
    while i < codes.len() {
        match codes[i] {
            92 => i += 2,
            91 => {
                i = after_class(codes, i, unicode_sets);
            }
            124 => { let top = frames.last_mut()?; top.0.extend(top.1.drain()); i += 1; }
            40 => {
                i += 1;
                if codes.get(i) == Some(&63) {
                    i += 1;
                    if codes.get(i) == Some(&60) && !matches!(codes.get(i + 1), Some(61 | 33)) {
                        i += 1;
                        let end = i + codes[i..].iter().position(|&v| v == 62)?;
                        let name = decode_group_name(&codes[i..end])?;
                        if frames.last()?.1.contains(&name) { return None; }
                        has_named = true;
                        names.push(name.clone().into_boxed_str());
                        frames.push((HashSet::new(), HashSet::new(), Some(name)));
                        i = end + 1;
                    } else {
                        // Only the enabling half of (?ims-ims:...) matters. Any scope
                        // enabling i rules out the ASCII executor for the whole pattern.
                        inline_icase |= codes[i..].iter()
                            .map_while(|&c| char::from_u32(c))
                            .take_while(|c| matches!(c, 'i' | 'm' | 's'))
                            .any(|c| c == 'i');
                        frames.push(Default::default());
                    }
                } else {
                    names.push(Box::from(""));
                    frames.push(Default::default());
                }
            }
            41 if frames.len() > 1 => {
                let (mut alt, cur, own) = frames.pop()?;
                alt.extend(cur);
                if let Some(g) = own {
                    if !alt.insert(g) { return None; }
                }
                let parent = frames.last_mut()?;
                if alt.into_iter().any(|n| !parent.1.insert(n)) { return None; }
                i += 1;
            }
            _ => i += 1,
        }
    }
    Some(GroupInfo {
        names: if has_named { names.into_boxed_slice() } else { Box::new([]) },
        inline_icase,
    })
}

// ECMA-262 §22.2.1 / Annex B.1.2: only atoms take quantifiers. With u or v no
// assertion does; without them only lookaheads do (QuantifiableAssertion).
// \b, \B, ^, $ and lookbehinds never do. Pure validation, the pattern is not changed.
fn quantified_assertion(codes: &[u32], unicode: bool, unicode_sets: bool) -> bool {
    #[derive(Clone, Copy, PartialEq)]
    enum Prev { None, Atom, Assertion, Lookahead, Lookbehind }
    let mut frames: Vec<Prev> = Vec::new();
    let (mut prev, mut i) = (Prev::None, 0);
    let digits = |mut j: usize| { let s = j; while codes.get(j).is_some_and(|c| (48..=57).contains(c)) { j += 1; } (j > s).then_some(j) };
    // `{n}`, `{n,}` or `{n,m}` starting at j; Some(end) past the `}`.
    let braces = |j: usize| -> Option<usize> {
        if codes.get(j) != Some(&123) { return None; }
        let mut k = digits(j + 1)?;
        if codes.get(k) == Some(&44) { k = digits(k + 1).unwrap_or(k + 1); }
        (codes.get(k) == Some(&125)).then_some(k + 1)
    };
    while i < codes.len() {
        let c = codes[i];
        let quantifier = match c {
            42 | 43 | 63 => Some(i + 1),
            123 => braces(i),
            _ => None,
        };
        if let Some(end) = quantifier {
            match prev {
                Prev::Assertion | Prev::Lookbehind => return true,
                Prev::Lookahead if unicode => return true,
                _ => {}
            }
            i = end;
            if codes.get(i) == Some(&63) { i += 1; }
            prev = Prev::Atom;
            continue;
        }
        match c {
            92 => {
                let e = codes.get(i + 1).copied().unwrap_or(0);
                i += 2;
                prev = if e == 98 || e == 66 { Prev::Assertion } else { Prev::Atom };
                // \p{..}, \P{..}, \u{..} (u/v) and \k<..>: the delimiters belong to the escape.
                if unicode && matches!(e, 112 | 80 | 117) && codes.get(i) == Some(&123) {
                    i += codes[i..].iter().position(|&v| v == 125).map_or(codes.len() - i, |p| p + 1);
                } else if e == 107 && codes.get(i) == Some(&60) {
                    if let Some(p) = codes[i..].iter().position(|&v| v == 62) { i += p + 1; }
                }
            }
            91 => {
                i = after_class(codes, i, unicode_sets);
                prev = Prev::Atom;
            }
            40 => {
                let kind = if codes.get(i + 1) != Some(&63) { Prev::Atom } else {
                    match (codes.get(i + 2), codes.get(i + 3)) {
                        (Some(61 | 33), _) => Prev::Lookahead,
                        (Some(60), Some(61 | 33)) => Prev::Lookbehind,
                        _ => Prev::Atom,
                    }
                };
                frames.push(kind);
                prev = Prev::None;
                i += 1;
            }
            41 => { prev = frames.pop().unwrap_or(Prev::Atom); i += 1; }
            124 => { prev = Prev::None; i += 1; }
            94 | 36 => { prev = Prev::Assertion; i += 1; }
            _ => { prev = Prev::Atom; i += 1; }
        }
    }
    false
}

fn compile(pattern: &[u16], flags: &[u16]) -> Option<Arc<CompiledRegExp>> {
    let (flags, bits) = canonical(flags)?;
    let mut pool = POOL.lock();
    let key = (pattern.into(), bits);
    if let Some(r) = pool.get(&key) {
        return Some(r.clone());
    }
    let mut options = Flags::from(flags.as_str());
    options.unicode |= options.unicode_sets;
    // Use the same three upstream stages as Regex::from_unicode. The emitted
    // object exposes names in capture order before conversion to opaque Regex.
    let mut codes: Vec<u32> = if options.unicode {
        char::decode_utf16(pattern.iter().copied())
            .map(|c| c.map(u32::from).unwrap_or_else(|e| e.unpaired_surrogate() as u32))
            .collect()
    } else {
        pattern.iter().copied().map(u32::from).collect()
    };
    // Reject duplicate named capturing groups in the same sequence (regress 0.12
    // allows duplicates across lookarounds / sequential groups).
    let GroupInfo { names: scanned_names, inline_icase } = scan_groups(&codes, options.unicode_sets)?;
    if quantified_assertion(&codes, options.unicode, options.unicode_sets) {
        return None;
    }
    if !options.unicode && codes.contains(&92) {
        fold::legacy_escapes(&mut codes, !scanned_names.is_empty());
    }
    if options.unicode_sets {
        codes = sets::escape_lone_punctuators(&codes);
    }
    let parse = |p: &[u32]| backends::try_parse(p.iter().copied(), options).ok();
    let mut ir = parse(&codes)?;
    if options.unicode_sets {
        if let Some(normalized) = sets::normalize(&codes, options.icase) {
            codes = normalized;
            ir = parse(&codes)?;
        }
    }
    // 0.12.0 does not expose match_at. A final empty alternative stops
    // find_from at the requested position, preserving lookbehind and anchors.
    // On an empty result, distinguish success from failure with a consuming
    // fallback (at EOF it fails). Neither branch adds a capture, which would
    // silently turn legacy decimal escapes into backreferences.
    let sticky_probe = if bits & STICKY != 0 {
        codes.push('|' as u32);
        ir = parse(&codes)?;
        codes.extend(r"[\s\S]".chars().map(u32::from));
        Some(Regex::from_unicode(codes.into_iter(), options).ok()?)
    } else {
        None
    };
    backends::optimize(&mut ir);
    let emitted = backends::emit(&ir);
    let capture_count = emitted.groups;
    let group_names = if !scanned_names.is_empty() && scanned_names.len() == capture_count as usize
    {
        scanned_names
    } else {
        emitted.group_names.clone()
    };
    let inner = Regex::from(emitted);
    // regress disables its prefix search under cfg(feature="utf16"). Only
    // skip to a first byte when the entire pattern is literal ASCII.
    let ascii_safe = bits & ICASE == 0 && !inline_icase;
    let prefix = if ascii_safe
        && pattern
            .iter()
            .all(|&c| c < 128 && !br"\^$.*+?()[]{}|".contains(&(c as u8)))
    {
        pattern.first().map(|&c| c as u8)
    } else {
        None
    };
    let r = Arc::new(CompiledRegExp {
        inner,
        sticky_probe,
        // Only lookbehind can inspect more than one preceding ASCII
        // character. Conservatively exclude named captures as well.
        suffix_independent: !pattern.windows(3).any(|w| w == [40, 63, 60]),
        source: escape(pattern),
        flags: flags.into(),
        bits,
        ascii_safe,
        prefix,
        capture_count,
        group_names,
    });
    pool.put(key, r.clone());
    Some(r)
}

/// A wide string's UTF-8 transcode (None when it holds a lone surrogate the engine's UTF-8 path cannot represent) plus a
/// (UTF-16, UTF-8) cursor pair that moves by the delta between consecutive lookups.
pub struct WideText {
    utf8: Option<String>,
    cursor: Cursor,
    unicode: bool,
    len: usize,
}
#[derive(Default, Clone, Copy)]
struct Cursor { u16: usize, u8: usize }
impl Cursor {
    fn advance_u8(&mut self, s: &str, target: usize) -> usize {
        while self.u16 < target {
            let Some(ch) = s[self.u8..].chars().next() else { break };
            self.u8 += ch.len_utf8();
            self.u16 += ch.len_utf16();
        }
        while self.u16 > target {
            let Some(ch) = s[..self.u8].chars().next_back() else { break };
            self.u8 -= ch.len_utf8();
            self.u16 -= ch.len_utf16();
        }
        self.u8
    }
    fn advance_u16(&mut self, s: &str, target: usize) -> usize {
        while self.u8 < target {
            let Some(ch) = s[self.u8..].chars().next() else { break };
            self.u8 += ch.len_utf8();
            self.u16 += ch.len_utf16();
        }
        while self.u8 > target {
            let Some(ch) = s[..self.u8].chars().next_back() else { break };
            self.u8 -= ch.len_utf8();
            self.u16 -= ch.len_utf16();
        }
        self.u16
    }
}
impl WideText {
    pub(crate) fn new(units: &[u16], unicode: bool, mut buf: String) -> Self {
        buf.clear();
        let ok = if unicode {
            char::decode_utf16(units.iter().copied()).all(|d| d.map(|ch| buf.push(ch)).is_ok())
        } else {
            units.iter().all(|&u| char::from_u32(u32::from(u)).map(|ch| buf.push(ch)).is_some())
        };
        Self { utf8: ok.then_some(buf), cursor: Cursor::default(), unicode, len: units.len() }
    }
    pub(crate) fn matches(&self, units: &[u16], unicode: bool) -> bool {
        self.len == units.len() && self.unicode == unicode
    }
    fn parts(&mut self) -> Option<(&str, &mut Cursor)> {
        Some((self.utf8.as_deref()?, &mut self.cursor))
    }
    fn into_buffer(self) -> String { self.utf8.unwrap_or_default() }
}

impl CompiledRegExp {
    /// `find` over a wide string whose transcode the caller keeps in `text`.
    pub(crate) fn find_wide(&self, units: &[u16], from: usize, text: &mut WideText) -> Option<Match> {
        self.wide_in(units, from, text)
    }
    pub(crate) fn is_unicode(&self) -> bool { self.bits & (UNICODE | SETS) != 0 }

    fn run_pike_str(&self, text: &str, from: usize, ascii: bool) -> Option<Match> {
        if from > text.len() { return None; }
        let sticky = self.bits & STICKY != 0;
        let start = if !sticky && ascii {
            match self.prefix { Some(b) => from + memchr::memchr(b, text.as_bytes().get(from..)?)?, None => from }
        } else { from };
        let run = |re: &Regex| {
            if ascii && self.ascii_safe {
                backends::find_ascii::<backends::PikeVMExecutor>(re, text, start).next()
            } else {
                backends::find::<backends::PikeVMExecutor>(re, text, start).next()
            }
        };
        let m = run(&self.inner)?;
        if sticky && m.start() != start { return None; }
        if m.start() == m.end() {
            if let Some(probe) = &self.sticky_probe {
                if run(probe)?.range() != (start..start) { return None; }
            }
        }
        Some(m)
    }

    fn find(&self, input: Repr, from: usize) -> Option<Match> {
        match input {
            Repr::Ascii(bytes) => self.run_pike_str(std::str::from_utf8(bytes).ok()?, from, true),
            Repr::Wide(units) => self.wide(units, from),
            Repr::Wtf8(_) => unreachable!("flattened by string::flat"),
        }
    }

    fn wide(&self, units: &[u16], from: usize) -> Option<Match> {
        thread_local! { static UTF8: RefCell<String> = const { RefCell::new(String::new()) }; }
        let mut text = WideText::new(units, self.bits & (UNICODE | SETS) != 0, UTF8.take());
        let m = self.wide_in(units, from, &mut text);
        UTF8.set(text.into_buffer());
        m
    }

    /// `units` are `text`'s UTF-16 units (it was built from them). The UTF-8 transcode and the offset cursor live in `text`
    /// so a caller can keep them across calls: a /y or /g loop over one long string transcodes it once, and every match
    /// maps its offsets from the previous position instead of re-scanning from 0 (adapter plumbing only; the pattern and
    /// the engine are untouched).
    fn wide_in(&self, units: &[u16], mut from: usize, text: &mut WideText) -> Option<Match> {
        if from > units.len() { return None; }
        let unicode = self.bits & (UNICODE | SETS) != 0;
        if unicode && from > 0 && matches!(units.get(from), Some(0xdc00..=0xdfff)) && matches!(units[from - 1], 0xd800..=0xdbff) {
            from -= 1;
        }
        // Prefer PikeVM on valid UTF-8 to avoid regress 0.12 #219 ClassicalBacktrack
        // infinite loops on nested counting loops.
        if let Some((buf, cursor)) = text.parts() {
            let utf8_from = cursor.advance_u8(buf, from);
            let mut m = self.run_pike_str(buf, utf8_from, false)?;
            m.range = cursor.advance_u16(buf, m.range.start)..cursor.advance_u16(buf, m.range.end);
            for cap in m.captures.iter_mut().flatten() { *cap = cursor.advance_u16(buf, cap.start)..cursor.advance_u16(buf, cap.end); }
            return Some(m);
        }
        let run = |re: &Regex| {
            if unicode {
                re.find_from_utf16(units, from).next()
            } else {
                re.find_from_ucs2(units, from).next()
            }
        };
        let m = run(&self.inner)?;
        // The fallback anchors both searches without slicing away lookbehind.
        // Never accept an advanced match, including a later empty match.
        if self.bits & STICKY != 0 && m.start() != from {
            return None;
        }
        if m.start() == m.end() {
            if let Some(probe) = &self.sticky_probe {
                if run(probe)?.range() != (from..from) {
                    return None;
                }
            }
        }
        Some(m)
    }
}

mod bindings;
pub(crate) use bindings::{is_handle, share, AsciiMatches};
mod sets;
mod fold;

#[cfg(test)]
mod tests {
    use super::*;
    fn re(p: &str, f: &str) -> Arc<CompiledRegExp> {
        compile(
            &p.encode_utf16().collect::<Vec<_>>(),
            &f.encode_utf16().collect::<Vec<_>>(),
        )
        .unwrap()
    }
    #[test]
    fn scoped_icase_backend() {
        for p in [r"(?i:[\u017f])", "(?i:k)", "(?msi:k)", "(?m:(?si-m:k))", "(?<=a)(?i:k)"] {
            assert!(!re(p, "u").ascii_safe, "{p}");
        }
        for p in [r"\(?i:k\)", "[(?i:)]", "(?-i:k)", "(?ms-i:k)", "(?:i:k)"] {
            assert!(re(p, "u").ascii_safe, "{p}");
        }
        assert!(!re("(?-i:k)", "iu").ascii_safe);
    }
    #[test]
    fn validation_and_interning() {
        for bad in ["z", "gg", "uv", "vu", "𝒊"] {
            assert!(canonical(&bad.encode_utf16().collect::<Vec<_>>()).is_none());
        }
        assert!(compile(&[91], &[]).is_none());
        let a = re("a", "ysmgidv");
        assert_eq!(&*a.flags, "dgimsvy");
        assert!(Arc::ptr_eq(&a, &re("a", "dgimsvy")));
        assert!(!Arc::ptr_eq(&a, &re("a", "i")));
    }
    #[test]
    fn quantified_assertions() {
        let ok = |p: &str, f: &str| compile(&p.encode_utf16().collect::<Vec<_>>(), &f.encode_utf16().collect::<Vec<_>>()).is_some();
        for f in ["", "u", "v"] {
            for bad in [r"\b*", r"\B+", r"^?", r"$*?", r"\b{2}", r"a\B{1,3}", r"(?<=a)*", r"(?<!a){0,2}", r"(?:a|^+)"] {
                assert!(!ok(bad, f), "{bad} /{f} must be a SyntaxError");
            }
            for good in [r"\\b*", r"[\b]*", r"(\b)*", r"(?:^)?", r"\p{L}+", r"a{2}?", r"\k<n>?(?<n>a)", r"[\]*]+"] {
                assert!(ok(good, f), "{good} /{f} must compile");
            }
        }
        assert!(ok(r"\b{a}", "") && ok(r"^{,2}", ""));
        assert!(ok(r"(?=a)*", "") && ok(r"(?!a){2}", ""));
        assert!(!ok(r"(?=a)*", "u") && !ok(r"(?!a){2}", "v"));
    }
    #[test]
    fn eviction_does_not_invalidate_handles() {
        let _turnover = super::TURNOVER.lock();
        let original = re("keep", "");
        for i in 0..513 {
            re(&format!("pattern{i}"), "g");
        }
        assert!(!Arc::ptr_eq(&original, &re("keep", "")));
        assert!(original.find(Repr::Ascii(b"keep"), 0).is_some());
    }
    #[test]
    fn unicode_sets() {
        let s = Repr::Wide(&[0x017f, 0xdf, 0x1e9e]);
        let m = re(r"([\p{Ll}--[a-z]]+)", "iv").find(s, 0).unwrap();
        assert_eq!(m.captures, [Some(1..3)]);
        assert_eq!(re(r"[\p{Ll}&&[a-z]]", "iv").find(s, 0).unwrap().range(), 0..1);
        assert_eq!(re(r"[^\p{Ll}--[a-z]]", "iv").find(s, 0).unwrap().range(), 0..1);
        assert!(re(r"[\p{Ll}--[a-z]]", "ivy").find(s, 0).is_none());
        assert!(re(r"[\q{ab|a}--\q{a}]", "iv").find(Repr::Ascii(b"ab"), 0).is_some());
        let emoji: Vec<_> = "👍🏽".encode_utf16().collect();
        let re = re(r"\p{RGI_Emoji}", "v");
        assert_eq!(re.find(Repr::Wide(&emoji), 0).unwrap().range(), 0..4);
        assert_eq!(String::from_utf16(&re.source).unwrap(), r"\p{RGI_Emoji}");
    }
    #[test]
    fn dispatch() {
        let a = Repr::Ascii(b"ababc");
        assert_eq!(re("bc", "").find(a, 0).unwrap().range(), 3..5);
        assert_eq!(re("B", "i").find(a, 2).unwrap().range(), 3..4);
        assert!(re("bc", "y").find(a, 1).is_none());
        assert_eq!(re("(?<=a)(b)", "y").find(a, 3).unwrap().captures, [Some(3..4)]);
        assert!(re(r"\1", "y").find(a, 0).is_none());
        assert_eq!(re("(?:)", "y").find(a, 5).unwrap().range(), 5..5);
        assert_eq!(re("a*", "y").find(a, 1).unwrap().range(), 1..1);
        assert!(re("x", "y").find(a, 5).is_none());
        let w = Repr::Wide(&[0xd83d, 0xde00, 0xdc01]);
        for f in ["u", "v", "uy", "vy"] {
            assert_eq!(re(".", f).find(w, 0).unwrap().range(), 0..2);
            assert_eq!(re(".", f).find(w, 2).unwrap().range(), 2..3);
        }
        assert_eq!(re(".", "y").find(w, 0).unwrap().range(), 0..1);
    }

    /// A /y (or /g) loop over one long non-ASCII string: the cached transcode must give exactly the uncached answers.
    #[test]
    fn wide_cache_matches_uncached() {
        let text: Vec<u16> = "aé😀b ".repeat(40).encode_utf16().chain([0xd800, 0x61]).collect();
        let lone: Vec<u16> = "ab".repeat(200).encode_utf16().chain([0xd800]).collect();
        for (p, f) in [(".", "y"), (".", "uy"), ("[a-z]|.", "vy"), ("(?<=é)(.)", "y"), ("(?<=é)(.)", "uy"), (r"\\b\\w", "y"), ("(.)(😀)?", "uy"), ("$", "y"), ("", "uy")] {
            let r = re(p, f);
            for units in [&text, &lone] {
                let mut cached = WideText::new(units, r.is_unicode(), String::new());
                for from in (0..=units.len()).chain((0..=units.len()).rev().step_by(7)) {
                    let a = r.find(Repr::Wide(units), from).map(|m| (m.range(), m.captures.clone()));
                    let b = r.find_wide(units, from, &mut cached).map(|m| (m.range(), m.captures.clone()));
                    assert_eq!(a, b, "/{p}/{f} at {from}");
                }
            }
        }
    }
    /// Consecutive sticky execs on one long wide string cost O(delta), so 4x the string is ~4x the time
    /// (the per-exec full re-transcode this replaces is ~16x).
    #[test]
    fn wide_sticky_loop_is_linear() {
        fn run(n: usize) -> std::time::Duration {
            let units: Vec<u16> = "é ab😀".repeat(n / 6).encode_utf16().collect();
            let r = re("[^ ]+| ", "uy");
            let mut cached = WideText::new(&units, true, String::new());
            let t = std::time::Instant::now();
            let (mut at, mut tokens) = (0, 0);
            while let Some(m) = r.find_wide(&units, at, &mut cached) {
                at = m.end();
                tokens += 1;
            }
            assert_eq!(at, units.len());
            assert!(tokens > n / 8);
            t.elapsed()
        }
        run(1 << 13); // warm
        let small = (0..3).map(|_| run(1 << 15)).min().unwrap();
        let large = (0..3).map(|_| run(1 << 17)).min().unwrap();
        let ratio = large.as_secs_f64() / small.as_secs_f64().max(1e-9);
        assert!(ratio < 9.0, "4x input took {ratio:.1}x ({small:?} -> {large:?}); linear is ~4x, quadratic ~16x");
    }

    /// ECMA-262 §22.2.7.2: RegExpBuiltinExec advances failed /u matches via AdvanceStringIndex
    /// (skipping surrogate pairs instead of matching inside them), and
    /// lookbehind captures/backrefs follow right-to-left semantics.
    #[test]
    fn lookbehind_backref_and_surrogate_advance() {
        let seed213 = re(r"(?<!\d$|([\s\S]??[abc]{2}){1,3}\w{1,3}?\1?)", "giu");
        let units: Vec<u16> = "a_1xébcb😀".encode_utf16().collect();
        // Index 8 is the high surrogate of 😀 (preceded by "bcb", so lookbehind fails);
        // AdvanceStringIndex advances over the surrogate pair to 10 (never matching interior 9).
        assert_eq!(seed213.find(Repr::Wide(&units), 8).unwrap().range(), 10..10);
        assert_eq!(seed213.find(Repr::Wide(&units), 8).unwrap().captures, [None]);
        // Negative lookbehind on simple surrogate pair: [0, 3], never 2.
        let simple = re(r"(?<!b)", "gu");
        let b_emoji: Vec<u16> = "b😀".encode_utf16().collect();
        assert_eq!(simple.find(Repr::Wide(&b_emoji), 1).unwrap().range(), 3..3);
        // Right-to-left backref inside positive lookbehind + capture reset per iteration.
        let m = re(r"(?<=\1(\w))d", "iu").find(Repr::Ascii(b"abcCd"), 0).unwrap();
        assert_eq!((m.range(), m.captures), (4..5, vec![Some(3..4)]));
        let m = re(r"(?<=(\w){1,3})def", "").find(Repr::Ascii(b"abcdef"), 0).unwrap();
        assert_eq!((m.range(), m.captures), (3..6, vec![Some(0..1)]));
        let m = re(r"(?<!(a))b\1", "").find(Repr::Ascii(b"xb"), 0).unwrap();
        assert_eq!((m.range(), m.captures), (1..2, vec![None]));
    }
}

/// Held by the tests that turn the whole pool over: one evicts what the other expects to stay.
#[cfg(test)]
static TURNOVER: Mutex<()> = Mutex::new(());

#[test]
fn regression_hot_patterns_survive_cache_turnover() {
    let _turnover = TURNOVER.lock();
    let hot = [b'x' as u16];
    let first = compile(&hot, &[]).unwrap();
    for i in 0..600 {
        let pattern: Vec<_> = format!("cold{i}").encode_utf16().collect();
        compile(&pattern, &[]).unwrap();
        assert!(Arc::ptr_eq(&first, &compile(&hot, &[]).unwrap()));
    }
}
