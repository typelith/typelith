//! Annex B escape handling for non-Unicode patterns. Keep the cache key, captures and .source intact.
//! No case-fold rewriting here: regress #216 is upstream-pending.

pub(super) fn hex(s: &[u32]) -> Option<u32> {
    if s.is_empty() { return None; }
    s.iter().try_fold(0u32, |v, &c| v.checked_mul(16)?.checked_add(char::from_u32(c)?.to_digit(16)?))
}

// Annex B: without u/v, \u{61} means 61 copies of u. Preserve escaped backslashes
// and \u{...} inside group names (?<...>) and \k<...>; \k is a name only when the
// pattern has named groups.
// Without u/v \uD83D\uDE00 is two code units, but regress 0.12 (parse.rs:1796)
// joins them. A surrogate escape is replaced by the code unit itself.
pub(super) fn legacy_escapes(p: &mut Vec<u32>, named: bool) {
    let (mut read, mut write, mut in_class, mut in_name) = (0, 0, false, false);
    while read < p.len() {
        let c = p[read];
        if in_name {
            in_name = c != 62;
            p[write] = c; write += 1; read += 1;
            continue;
        }
        if !in_class {
            if (c == 40 && p.get(read + 1) == Some(&63) && p.get(read + 2) == Some(&60) && !matches!(p.get(read + 3), Some(61 | 33)))
                || (named && c == 92 && p.get(read + 1) == Some(&107) && p.get(read + 2) == Some(&60))
            {
                in_name = true;
            } else if c == 91 { in_class = true; }
        } else if c == 93 { in_class = false; }
        if c == 92 && p.get(read + 1) == Some(&117) {
            if let Some(unit) = p.get(read + 2..read + 6).and_then(hex).filter(|v| (0xd800..=0xdfff).contains(v)) {
                p[write] = unit; write += 1; read += 6;
                continue;
            }
        }
        if c == 92 && read + 1 < p.len() {
            if !p[read..].starts_with(&[92, 117, 123]) { p[write] = 92; write += 1; }
            read += 1;
        }
        p[write] = p[read]; write += 1; read += 1;
    }
    p.truncate(write);
}
