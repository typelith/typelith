//! TSF positions count UTF-16 code units. Reads may stop between surrogate
//! halves, but a write must not split a scalar in the edit buffer.
use std::ops::Range;

pub(crate) fn range(text: &[u16], start: i32, end: i32, write: bool) -> Option<Range<usize>> {
    let start = usize::try_from(start).ok()?;
    let end = if !write && end == -1 {
        text.len()
    } else {
        usize::try_from(end).ok()?
    };
    if start > end || end > text.len() {
        return None;
    }
    if write
        && [start, end].into_iter().any(|i| {
            i > 0
                && i < text.len()
                && (0xd800..=0xdbff).contains(&text[i - 1])
                && (0xdc00..=0xdfff).contains(&text[i])
        })
    {
        return None;
    }
    Some(start..end)
}

fn prefix(old: &[u16], new: &[u16]) -> usize {
    let mut start = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    if start > 0 && (0xd800..=0xdbff).contains(&old[start - 1]) {
        start -= 1;
    }
    start
}

fn suffix(old: &[u16], new: &[u16]) -> usize {
    let mut tail = old.iter().rev().zip(new.iter().rev()).take_while(|(a, b)| a == b).count();
    if tail > 0 && (0xdc00..=0xdfff).contains(&old[old.len() - tail]) {
        tail -= 1;
    }
    tail
}

/// Exact replacement interval for edits made outside the TSF lock.
pub(crate) fn delta(old: &[u16], new: &[u16]) -> Option<(i32, i32, i32)> {
    if old == new { return None; }
    let start = prefix(old, new);
    let tail = suffix(&old[start..], &new[start..]);
    Some((
        start as i32,
        (old.len() - tail) as i32,
        (new.len() - tail) as i32,
    ))
}

/// Where a range of `from` is in `to`, a later or an earlier state of the same text. None: it is not there as it was.
pub(crate) fn follow(from: &[u16], to: &[u16], r: Range<usize>) -> Option<Range<usize>> {
    let Some((start, old, new)) = delta(from, to) else { return Some(r) };
    let (start, old, new) = (start as usize, old as usize, new as usize);
    if r.end <= start {
        Some(r)
    } else if r.start >= old {
        Some(r.start - old + new..r.end - old + new)
    } else {
        None
    }
}

/// The selection of `now` as the input method would find it in `held`. One that is not there compares unequal to any.
pub(crate) fn selection(now: &[u16], held: &[u16], (at, len): (u64, u64)) -> (u64, u64) {
    let end = at.checked_add(len).filter(|end| *end <= now.len() as u64);
    let r = end.and_then(|end| follow(now, held, at as usize..end as usize));
    r.map_or((u64::MAX, 0), |r| (r.start as u64, r.len() as u64))
}

/// The editor can expand `r` to whole graphemes. Only matching neighbours belong to the same edit in `held`.
pub(crate) fn wrote(held: &mut Vec<u16>, at: Range<usize>, now: &[u16], after: &[u16], r: Range<usize>) -> (i32, i32, i32) {
    let start = prefix(&now[..r.start], after);
    let tail = suffix(&now[r.end..], &after[start..]);
    let new = &after[start..after.len() - tail];
    let a = at.start - suffix(&now[start..r.start], &held[..at.start]);
    let b = at.end + prefix(&now[r.end..now.len() - tail], &held[at.end..]);
    held.splice(a..b, new.iter().copied());
    (a as i32, b as i32, (a + new.len()) as i32)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn units(s: &str) -> Vec<u16> {
        s.encode_utf16().collect()
    }
    #[test]
    fn read_chunks_and_reconversion_use_utf16() {
        let t = units("字😀a");
        assert_eq!(range(&t, 1, -1, false), Some(1..4));
        assert_eq!(range(&t, 2, 3, false), Some(2..3));
        assert_eq!(range(&t, 2, 3, true), None);
        assert_eq!(range(&t, 1, 3, true), Some(1..3));
        for (a, b) in [(-1, 1), (1, -1), (3, 2), (2, 5)] {
            assert_eq!(range(&t, a, b, true), None);
        }
    }
    /// LH-47: another thread puts an x in front between the input method's read and its write.
    #[test]
    fn a_write_lands_on_the_text_that_was_read() {
        let (mut held, now) = (units("abc"), units("xabc"));
        let r = follow(&held, &now, 1..2).unwrap();
        assert_eq!(r, 2..3);
        let after = units("xaBBc");
        assert_eq!(wrote(&mut held, 1..2, &now, &after, r), (1, 2, 3));
        assert_eq!(held, units("aBBc"), "it is told of the x afterwards, and only of that");
        assert_eq!(delta(&held, &after), Some((0, 0, 1)));
        assert_eq!(follow(&after, &held, 4..4), Some(3..3));
        // The caret has the number it had, but no longer the place: it went from after the x to before the a.
        assert_eq!(selection(&units("xabc"), &units("abc"), (1, 0)), (0, 0));
        assert_eq!(selection(&units("abc"), &units("abc"), (1, 2)), (1, 2));
        assert_eq!(selection(&units("aZZc"), &units("abc"), (2, 0)), (u64::MAX, 0));
        // No field: the text is of any length.
        for (now, held) in [("abc", "abc"), ("xabc", "abc"), ("abc", "xabc"), ("", "abc")] {
            for none in [(crate::text_edit::NOT_FOUND, 0), (u64::MAX, 1)] {
                assert_eq!(selection(&units(now), &units(held), none), (u64::MAX, 0));
            }
        }
        // What the other thread changed itself is not overwritten.
        assert_eq!(follow(&units("abc"), &units("aZc"), 1..2), None);
        assert_eq!(follow(&units("abc"), &units("aZc"), 0..1), Some(0..1));
        // A one-line field drops the line break.
        let mut held = units("ab");
        assert_eq!(wrote(&mut held, 1..1, &units("ab"), &units("ab"), 1..1), (1, 1, 1));
        assert_eq!(held, units("ab"));
    }
    #[test]
    fn a_write_includes_only_shared_parts_of_the_grapheme() {
        for (read, now, at, after, expected, change) in [
            ("a\u{301}b", "a\u{301}b", 1..2, "xb", "xb", (0, 2, 1)),
            ("a\u{301}b", "za\u{301}b", 1..2, "zxb", "xb", (0, 2, 1)),
            ("a\u{301}b", "z\u{301}b", 1..2, "xb", "axb", (1, 2, 2)),
            ("a\u{301}\u{302}b", "z\u{301}\u{302}b", 2..3, "xb", "axb", (1, 3, 2)),
            ("a\u{301}b", "a\u{301}b", 0..1, "xb", "xb", (0, 2, 1)),
            ("a\u{300}b", "a\u{301}b", 0..1, "xb", "x\u{300}b", (0, 1, 1)),
            ("aa", "aa", 0..1, "a", "a", (0, 1, 0)),
            ("aa", "aa", 0..1, "aaa", "aaa", (0, 1, 2)),
            ("aa", "aa", 1..2, "aa", "aa", (1, 2, 2)),
        ] {
            let (mut held, now) = (units(read), units(now));
            let r = follow(&held, &now, at.clone()).unwrap();
            assert_eq!(wrote(&mut held, at, &now, &units(after), r), change);
            assert_eq!(held, units(expected));
        }
    }
    #[test]
    fn notifications_include_both_halves() {
        assert_eq!(delta(&units("a😀b"), &units("a😁b")), Some((1, 3, 3)));
        assert_eq!(delta(&units("ab"), &units("a😀b")), Some((1, 1, 3)));
        assert_eq!(delta(&units("😀"), &[]), Some((0, 2, 0)));
        assert_eq!(delta(&[], &[]), None);
    }
}
