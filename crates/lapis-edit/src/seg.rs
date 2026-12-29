//! Grapheme cluster and word boundaries.
//!
//! Grapheme clusters follow ICU4X extended grapheme cluster rules (UAX #29); words follow ICU4X rule segmentation (without CJK or Thai dictionaries, so headless and reference results are deterministic; platform dictionary
//! segmentation is for the platform glue). Grapheme clusters do not cross newlines (GB4 / GB5), so only the paragraph holding the position (between two newlines) is segmented, and each query costs in proportion to paragraph length.

use icu_segmenter::options::{SentenceBreakInvariantOptions, WordBreakInvariantOptions};
use icu_segmenter::{GraphemeClusterSegmenter, SentenceSegmenter, WordSegmenter};

fn is_nl(c: u16) -> bool {
    c == 10 || c == 13
}

/// [start, end) of the "window" holding pos (between two newlines, including the newlines at both ends so CR LF is not split).
pub(crate) fn window(len: usize, pos: usize, get: impl Fn(usize) -> u16) -> (usize, usize) {
    let mut s = pos.min(len);
    while s > 0 && !is_nl(get(s - 1)) {
        s -= 1;
    }
    // Include the preceding newline (both of CR LF)
    let mut s2 = s;
    let mut k = 0;
    while s2 > 0 && is_nl(get(s2 - 1)) && k < 2 {
        s2 -= 1;
        k += 1;
    }
    let mut e = pos.min(len);
    while e < len && !is_nl(get(e)) {
        e += 1;
    }
    let mut k = 0;
    while e < len && is_nl(get(e)) && k < 2 {
        e += 1;
        k += 1;
    }
    (s2, e)
}

/// Grapheme boundaries in [s, e) (absolute indices, including s and e).
pub fn grapheme_boundaries_in(t: &[u16], s: usize, e: usize) -> Vec<u32> {
    let seg = GraphemeClusterSegmenter::new();
    seg.segment_utf16(&t[s..e]).map(|b| (b + s) as u32).collect()
}

/// End of the grapheme cluster starting at s, looking no further than e. Finds only this boundary and does not allocate: line breaking calls it per character.
pub fn grapheme_end_in(t: &[u16], s: usize, e: usize) -> u32 {
    GraphemeClusterSegmenter::new().segment_utf16(&t[s..e]).nth(1).map_or(e, |b| b + s) as u32
}

/// Grapheme boundaries of the window around pos.
fn boundaries_near(t: &[u16], pos: usize) -> Vec<u32> {
    let (s, e) = window(t.len(), pos, |i| t[i]);
    grapheme_boundaries_in(t, s, e)
}

/// Grapheme boundaries of the whole text (including 0 and len).
pub fn grapheme_boundaries(t: &[u16]) -> Vec<u32> {
    grapheme_boundaries_in(t, 0, t.len())
}

pub fn is_grapheme_boundary(t: &[u16], pos: u32) -> bool {
    let p = pos as usize;
    if p == 0 || p >= t.len() {
        return p <= t.len();
    }
    boundaries_near(t, p).binary_search(&pos).is_ok()
}

/// Nearest grapheme boundary before pos (pos itself excluded; 0 returns 0).
pub fn prev_grapheme(t: &[u16], pos: u32) -> u32 {
    let pos = pos.min(t.len() as u32);
    if pos == 0 {
        return 0;
    }
    // The window is taken at pos - 1: when pos is right after a newline, the previous cluster is in the previous paragraph
    let b = boundaries_near(t, pos as usize - 1);
    b.iter().rev().copied().find(|&x| x < pos).unwrap_or(0)
}

/// Nearest grapheme boundary after pos.
pub fn next_grapheme(t: &[u16], pos: u32) -> u32 {
    let len = t.len() as u32;
    let pos = pos.min(len);
    if pos >= len {
        return len;
    }
    let b = boundaries_near(t, pos as usize);
    b.iter().copied().find(|&x| x > pos).unwrap_or(len)
}

/// Alignment: selection ends align outward, a caret aligns to the nearest.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Bias {
    Backward,
    Forward,
    Nearest,
}

/// Clamps to [0, len] and aligns to a grapheme boundary.
pub fn align(t: &[u16], pos: u32, bias: Bias) -> u32 {
    let len = t.len() as u32;
    let pos = pos.min(len);
    if pos == 0 || pos == len || is_grapheme_boundary(t, pos) {
        return pos;
    }
    let p = prev_grapheme(t, pos);
    let n = next_grapheme(t, pos);
    match bias {
        Bias::Backward => p,
        Bias::Forward => n,
        Bias::Nearest => {
            if pos - p <= n - pos {
                p
            } else {
                n
            }
        }
    }
}

fn cp_before(t: &[u16], k: usize) -> (u32, usize) {
    let c = t[k - 1] as u32;
    if (0xdc00..=0xdfff).contains(&c) && k >= 2 {
        let h = t[k - 2] as u32;
        if (0xd800..=0xdbff).contains(&h) {
            return (0x10000 + ((h - 0xd800) << 10) + (c - 0xdc00), 2);
        }
    }
    (c, 1)
}

/// Start of a backspace: normally deletes one grapheme cluster; combining characters of Thai, Hindi and similar scripts lose only the last code point, as UIKit / AppKit do
/// (the cluster has more than one code point and the last is in those scripts' blocks). Emoji ZWJ sequences, flags, Hangul syllables and Latin letters with combining marks are deleted whole.
pub fn backspace_start(t: &[u16], pos: u32) -> u32 {
    let start = prev_grapheme(t, pos);
    if pos as usize > t.len() || pos == 0 {
        return start;
    }
    let (last, n) = cp_before(t, pos as usize);
    let cluster_cps = String::from_utf16_lossy(&t[start as usize..pos as usize]).chars().count();
    let complex = matches!(last, 0x0900..=0x0DFF | 0x0E00..=0x0EFF | 0x0F00..=0x0FFF | 0x1000..=0x109F | 0x1780..=0x17FF | 0xA980..=0xA9DF);
    if cluster_cps > 1 && complex {
        pos - n as u32
    } else {
        start
    }
}

/// Word segments: (start, end, word-like). The whole text is segmented by ICU4X rules (each Han character / kana is one segment in CJK).
pub fn word_segments(t: &[u16]) -> Vec<(u32, u32, bool)> {
    let seg = WordSegmenter::new_for_non_complex_scripts(WordBreakInvariantOptions::default());
    let mut out = vec![];
    let mut it = seg.segment_utf16(t);
    let mut prev = 0u32;
    // The first boundary is 0
    let _ = it.next();
    while let Some(b) = it.next() {
        let like = it.is_word_like();
        let b = b as u32;
        // Without a dictionary a whole CJK or Thai run is one segment: split it by grapheme cluster (rule segmentation treats CJK per character)
        let seg = &t[prev as usize..b as usize];
        if b - prev > 1 && String::from_utf16_lossy(seg).chars().all(is_complex) {
            let bounds = grapheme_boundaries(seg);
            for w in bounds.windows(2) {
                out.push((prev + w[0], prev + w[1], true));
            }
        } else {
            out.push((prev, b, like));
        }
        prev = b;
    }
    out
}

/// Sentence segments (UAX #29 sentence rules, for screen readers reading by sentence): [start, end) over the whole text; trailing whitespace and newlines belong to the sentence.
pub fn sentence_segments(t: &[u16]) -> Vec<(u32, u32)> {
    let b: Vec<u32> = SentenceSegmenter::new(SentenceBreakInvariantOptions::default()).segment_utf16(t).map(|x| x as u32).collect();
    b.windows(2).map(|w| (w[0], w[1])).collect()
}

/// Scripts that rule segmentation does not split (CJK, Thai, Lao, Myanmar, Khmer): handled per character.
fn is_complex(c: char) -> bool {
    matches!(c as u32, 0x2E80..=0x2FDF | 0x3005..=0x3007 | 0x3021..=0x3029 | 0x3040..=0x30FF | 0x31F0..=0x31FF | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0xFF66..=0xFF9F | 0x20000..=0x3FFFF | 0x0E00..=0x0EFF | 0x1000..=0x109F | 0x1780..=0x17FF)
}

/// Word segments of the paragraph holding pos (absolute indices).
fn words_near(t: &[u16], pos: u32) -> Vec<(u32, u32, bool)> {
    let (s, e) = window(t.len(), pos as usize, |i| t[i]);
    word_segments(&t[s..e]).into_iter().map(|(a, b, w)| (a + s as u32, b + s as u32, w)).collect()
}

/// Double-click word selection: the segment holding pos; at a word end it takes the preceding word (like macOS).
pub fn word_at(t: &[u16], pos: u32) -> (u32, u32) {
    let len = t.len() as u32;
    let pos = pos.min(len);
    let segs = words_near(t, pos);
    if segs.is_empty() {
        return (pos, pos);
    }
    let mut found = None;
    for &(a, b, w) in &segs {
        if a <= pos && pos < b {
            found = Some((a, b, w));
            break;
        }
    }
    match found {
        Some((a, b, true)) => (a, b),
        Some((a, b, false)) => {
            // On whitespace or punctuation: select the word right before if there is one (caret at a word end), otherwise this segment
            if let Some(&(pa, pb, true)) = segs.iter().find(|s| s.1 == a) {
                if pa < pb && a == pos {
                    return (pa, pb);
                }
            }
            (a, b)
        }
        None => segs.iter().rev().find(|s| s.2).map(|s| (s.0, s.1)).unwrap_or((pos, pos)),
    }
}

/// Backward by word (Option+←): start of the previous word.
pub fn prev_word_start(t: &[u16], pos: u32) -> u32 {
    let mut p = pos.min(t.len() as u32);
    loop {
        if p == 0 {
            return 0;
        }
        let segs = words_near(t, p - 1);
        if let Some(&(a, _, _)) = segs.iter().rev().find(|s| s.2 && s.0 < p) {
            return a;
        }
        // No word before in this paragraph: cross the newline at its start and keep looking
        let first = segs.first().map(|s| s.0).unwrap_or(0);
        if first == 0 {
            return 0;
        }
        p = first;
    }
}

/// Forward by word (Option+→): end of the next word.
pub fn next_word_end(t: &[u16], pos: u32) -> u32 {
    let len = t.len() as u32;
    let mut p = pos.min(len);
    loop {
        if p >= len {
            return len;
        }
        let segs = words_near(t, p);
        if let Some(&(_, b, _)) = segs.iter().find(|s| s.2 && s.1 > p) {
            return b;
        }
        let last = segs.last().map(|s| s.1).unwrap_or(len);
        if last >= len {
            return len;
        }
        p = last;
    }
}

/// [start, end) of a hard line (paragraph): end excludes the newline.
pub fn hard_line(t: &[u16], pos: u32) -> (u32, u32) {
    let mut s = pos.min(t.len() as u32) as usize;
    while s > 0 && !is_nl(t[s - 1]) {
        s -= 1;
    }
    let mut e = pos.min(t.len() as u32) as usize;
    while e < t.len() && !is_nl(t[e]) {
        e += 1;
    }
    (s as u32, e as u32)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utf16;

    #[test]
    fn emoji_zwj_and_flags_are_one_cluster() {
        let t = utf16("a👨‍👩‍👧b🇨🇳");
        let b = grapheme_boundaries(&t);
        // a | family (8 units) | b | flag (4 units)
        assert_eq!(b, vec![0, 1, 9, 10, 14]);
        assert_eq!(prev_grapheme(&t, 9), 1);
        assert_eq!(next_grapheme(&t, 1), 9);
        assert_eq!(align(&t, 4, Bias::Nearest), 1);
        assert_eq!(align(&t, 6, Bias::Forward), 9);
        assert_eq!(align(&t, 12, Bias::Backward), 10);
    }

    #[test]
    fn crlf_is_not_split_and_windows_cross_lines() {
        let t = utf16("ab\r\ncd");
        assert_eq!(next_grapheme(&t, 2), 4);
        assert_eq!(prev_grapheme(&t, 4), 2);
        assert_eq!(align(&t, 3, Bias::Nearest), 2);
        assert_eq!(prev_grapheme(&t, 5), 4);
    }

    #[test]
    fn backspace_deletes_last_code_point_of_indic_and_thai_clusters_only() {
        // Hindi "कि" (क + ि): backspace deletes only the vowel sign
        let t = utf16("कि");
        assert_eq!(backspace_start(&t, 2), 1);
        // Thai "กี"
        let t = utf16("กี");
        assert_eq!(backspace_start(&t, 2), 1);
        // Latin e + combining acute: the whole cluster
        let t = utf16("e\u{301}");
        assert_eq!(backspace_start(&t, 2), 0);
        // Emoji ZWJ: the whole cluster
        let t = utf16("👩‍💻");
        assert_eq!(backspace_start(&t, t.len() as u32), 0);
    }

    #[test]
    fn words() {
        let t = utf16("hello, world  foo");
        assert_eq!(word_at(&t, 2), (0, 5));
        assert_eq!(word_at(&t, 8), (7, 12));
        assert_eq!(prev_word_start(&t, 12), 7);
        assert_eq!(prev_word_start(&t, 7), 0);
        assert_eq!(next_word_end(&t, 0), 5);
        assert_eq!(next_word_end(&t, 5), 12);
        assert_eq!(next_word_end(&t, 12), 17);
        // Chinese by rules: one segment per character (headless uses the rules)
        let t = utf16("你好世界");
        assert_eq!(word_at(&t, 1), (1, 2));
    }

    #[test]
    fn sentences() {
        let t = utf16("Hi there. How are you?  Fine.");
        assert_eq!(sentence_segments(&t), [(0, 10), (10, 24), (24, 29)]);
        assert!(sentence_segments(&[]).is_empty());
    }
}
