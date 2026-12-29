//! Text boundaries for `GetTextAtOffset` / `GetTextBeforeOffset` / `GetTextAfterOffset` (`AtspiTextBoundaryType`)
//! and `GetStringAtOffset` (`AtspiTextGranularity`), words and sentences by Unicode segmentation
//! (UAX #29, the ICU4X rules `lapis_edit::seg` already uses for the IME and double-click selection; Chinese and
//! Japanese without a dictionary split per character, as there), lines and paragraphs at hard newlines (an input's
//! visual lines are answered from its `TextRun`s in `text.rs`). Offsets count characters, like every AT-SPI text
//! offset; the segmenter's UTF-16 boundaries are converted here.
use lapis_edit::seg;

/// What a query cuts the text into.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unit {
    Char,
    /// `WORD_START`: a word and the spaces after it (text before the first word is a segment of its own)
    WordStart,
    /// `WORD_END`: the spaces before a word and the word
    WordEnd,
    /// `SENTENCE_START`: a sentence and the spaces after it
    SentenceStart,
    /// `SENTENCE_END`: the spaces before a sentence and the sentence
    SentenceEnd,
    /// `LINE_START`: a line with its newline
    LineStart,
    /// `LINE_END`: the newline before a line and the line
    LineEnd,
    /// Granularity `WORD`: the word itself (between words: the word before)
    Word,
    /// Granularity `SENTENCE`: the sentence without its trailing spaces (between sentences: the one before)
    Sentence,
}

/// `AtspiTextBoundaryType` → unit.
pub fn boundary(b: u32) -> Unit {
    match b {
        0 => Unit::Char,
        1 => Unit::WordStart,
        2 => Unit::WordEnd,
        3 => Unit::SentenceStart,
        4 => Unit::SentenceEnd,
        6 => Unit::LineEnd,
        _ => Unit::LineStart,
    }
}

/// `AtspiTextGranularity` → unit (`LINE` and `PARAGRAPH` are hard lines here).
pub fn granularity(g: u32) -> Unit {
    match g {
        0 => Unit::Char,
        1 => Unit::Word,
        2 => Unit::Sentence,
        _ => Unit::LineStart,
    }
}

/// UTF-16 offset → character offset, for every UTF-16 offset of `chars` (inside a surrogate pair: the character).
fn utf16_to_chars(chars: &[char]) -> (Vec<u16>, Vec<usize>) {
    let mut units = Vec::new();
    let mut map = Vec::new();
    for (i, c) in chars.iter().enumerate() {
        let mut buf = [0u16; 2];
        for u in c.encode_utf16(&mut buf) {
            units.push(*u);
            map.push(i);
        }
    }
    map.push(chars.len());
    (units, map)
}

fn is_space(c: char) -> bool {
    c.is_whitespace()
}

/// The pieces of `chars` a unit gives, as character ranges: a partition for the boundary units, the words or
/// sentences themselves for the granularities.
pub fn segments(chars: &[char], unit: Unit) -> Vec<(usize, usize)> {
    let n = chars.len();
    let cut = |cuts: Vec<usize>| -> Vec<(usize, usize)> {
        let mut c: Vec<usize> = cuts.into_iter().filter(|&x| x > 0 && x < n).collect();
        c.sort_unstable();
        c.dedup();
        let mut out = Vec::with_capacity(c.len() + 1);
        let mut at = 0;
        for x in c {
            out.push((at, x));
            at = x;
        }
        out.push((at, n));
        out
    };
    let words = || {
        let (units, map) = utf16_to_chars(chars);
        seg::word_segments(&units).into_iter().filter(|w| w.2).map(|(a, b, _)| (map[a as usize], map[b as usize])).collect::<Vec<_>>()
    };
    let sentences = || {
        let (units, map) = utf16_to_chars(chars);
        seg::sentence_segments(&units)
            .into_iter()
            .map(|(a, b)| {
                let (a, mut b) = (map[a as usize], map[b as usize]);
                while b > a && is_space(chars[b - 1]) {
                    b -= 1;
                }
                (a, b)
            })
            .filter(|(a, b)| a < b)
            .collect::<Vec<_>>()
    };
    match unit {
        Unit::Char => (0..n).map(|i| (i, i + 1)).collect(),
        Unit::WordStart => cut(words().into_iter().map(|w| w.0).collect()),
        Unit::WordEnd => cut(words().into_iter().map(|w| w.1).collect()),
        Unit::SentenceStart => cut(sentences().into_iter().map(|s| s.0).collect()),
        Unit::SentenceEnd => cut(sentences().into_iter().map(|s| s.1).collect()),
        Unit::LineStart => cut((1..n).filter(|&i| chars[i - 1] == '\n').collect()),
        Unit::LineEnd => cut((1..n).filter(|&i| chars[i] == '\n').collect()),
        Unit::Word => words(),
        Unit::Sentence => sentences(),
    }
}

/// The segment at / before / after `offset` (`rel` -1, 0, 1) as `(text, start, end)`; an empty string at 0, 0
/// when there is none. The end offset belongs to the last segment; for a granularity, an offset between pieces
/// takes the piece before it.
pub fn segment_at(text: &str, offset: i32, unit: Unit, rel: i32) -> (String, i32, i32) {
    let chars: Vec<char> = text.chars().collect();
    let len = chars.len();
    let Ok(at) = usize::try_from(offset) else { return (String::new(), 0, 0) };
    if len == 0 || at > len {
        return (String::new(), 0, 0);
    }
    let segs = segments(&chars, unit);
    let found = match unit {
        Unit::Word | Unit::Sentence => segs.iter().position(|&(s, e)| s <= at && at < e).or_else(|| segs.iter().rposition(|&(_, e)| e <= at)),
        _ => segs.iter().position(|&(s, e)| at < e || (e == len && s <= at)),
    };
    let Some(i) = found.map(|i| i as i64 + i64::from(rel)) else { return (String::new(), 0, 0) };
    if i < 0 || i as usize >= segs.len() {
        return (String::new(), 0, 0);
    }
    let (s, e) = segs[i as usize];
    (chars[s..e].iter().collect(), s as i32, e as i32)
}
