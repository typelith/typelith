//! The line breaker and intrinsic text sizes (UTF-16 indices).
use super::tree::*;

#[cfg(test)]
thread_local! {
    /// How many units `seg_end_fk` has passed.
    pub(super) static SEG_UNITS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    /// How often a grapheme was asked of the segmenter.
    pub(super) static SEG_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// What the lines of one text (at one `fk`) before this one found out, for the next: `next_line_by`.
#[derive(Default)]
pub(crate) struct LineCursor {
    /// The end of the hard line.
    newline: u32,
    /// The last word, up to where the line may break by itself.
    word: std::ops::Range<u32>,
}

/// Two of these next to each other are two graphemes: nothing in here combines, and it holds most text.
fn stands_alone(u: u16) -> bool {
    matches!(u, 9 | 0x20..0x300 | 0x370..0x483 | 0x48a..0x591 | 0x5d0..0x5eb | 0x620..0x64b | 0x904..0x93a | 0xe01..0xe31 | 0x3000..0x302a | 0x3030..0x3099 | 0x309b..0xa66f | 0xac00..0xd7a4 | 0xff00..0xff9e)
}

/// One laid line: `[start, end)` is `width` wide (trailing spaces hang); the next line starts at `next`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Line {
    pub end: u32,
    pub width: f64,
    pub next: u32,
}

#[inline]
pub(crate) fn is_newline(c: u16) -> bool {
    c == 10 || c == 13
}

/// Advance past a single line break (`\r\n`, `\n`, or `\r`) starting at `at`.
#[inline]
fn skip_newline(t: &[u16], at: u32) -> u32 {
    let i = at as usize;
    if i < t.len() && t[i] == 13 && t.get(i + 1) == Some(&10) {
        at + 2
    } else if i < t.len() && is_newline(t[i]) {
        at + 1
    } else {
        at
    }
}

impl Ui {
    /// Greedy line break from start; UTF-16 indices, trailing spaces hang (no width). Explicit `\n` / `\r\n` / `\r` break.
    /// Modes in fk: nowrap is one line; pre breaks only at newlines; pre-wrap / pre-line (text already collapsed by display_text) as normal;
    /// when a segment alone exceeds the width: overflow-wrap normal gives it its own line (overflow), break-word / anywhere cut by grapheme cluster; word-break is handled by seg_end_fk.
    pub fn next_line(
        &mut self,
        t: &[u16],
        start: u32,
        requested_w: f64,
        fs: f64,
        fk: f64,
    ) -> Line {
        let run = self.measure_run(t, fs, fk);
        self.next_line_by(t, &mut LineCursor::default(), start, requested_w, fk, &mut |ui: &mut Self, a, b| run.width(ui, t, a, b, fs, fk))
    }

    /// The line breaker over a paragraph's text: `width(a, b)` is the width of `[a, b)` — one font's
    /// `run_width` for a single-font paragraph (exactly `next_line`), or the item-aware width of a rich paragraph
    /// (`inline::Para::width`: shaping runs with their own fonts plus the inline boxes' edges). `fk` holds only the
    /// paragraph-level bits (white-space, overflow-wrap, word-break).
    pub(crate) fn next_line_by(
        &mut self,
        t: &[u16],
        cursor: &mut LineCursor,
        start: u32,
        requested_w: f64,
        fk: f64,
        width: &mut dyn FnMut(&mut Self, u32, u32) -> f64,
    ) -> Line {
        let n = t.len() as u32;
        if fk_nowrap(fk) {
            return Line { end: n, width: width(self, start, n), next: n };
        }
        let mut hard_end = start.max(cursor.newline);
        while hard_end < n && !is_newline(t[hard_end as usize]) {
            hard_end += 1;
        }
        cursor.newline = hard_end;
        if hard_end == start {
            return Line { end: start, width: 0.0, next: skip_newline(t, hard_end) };
        }
        let at_para_start = start == 0 || is_newline(t[(start - 1) as usize]);
        if at_para_start || fk_pre(fk) == PRE_PRE {
            let full = width(self, start, hard_end);
            if fk_pre(fk) == PRE_PRE || requested_w.is_nan() || full <= requested_w {
                return Line { end: hard_end, width: full, next: skip_newline(t, hard_end) };
            }
        }
        let mut best: i64 = -1;
        let mut bw: f64 = 0.0;
        let mut e: u32 = start;
        loop {
            let mut j: u32 = e;
            while j < hard_end && t[j as usize] == 32 {
                j += 1;
            }
            if j >= hard_end {
                break;
            }
            if !cursor.word.contains(&j) {
                cursor.word = j..self.seg_end_fk(t, j, hard_end, fk);
            }
            let k = cursor.word.end;
            let w: f64 = width(self, start, k);
            if best != -1 && w > requested_w {
                break;
            }
            if best == -1 && w > requested_w && fk_owrap(fk) != 0 {
                // overflow-wrap: break-word / anywhere: the segment does not fit even on its own line, so cut by cluster to what fits (at least one).
                let mut cut = self.cp_end(t, j, k);
                let mut cw = width(self, start, cut);
                while cut < k {
                    let next = self.cp_end(t, cut, k);
                    let nw = width(self, start, next);
                    if nw > requested_w {
                        break;
                    }
                    cut = next;
                    cw = nw;
                }
                if cut < k {
                    return Line { end: cut, width: cw, next: cut };
                }
            }
            best = k as i64;
            bw = w;
            e = k;
            if w > requested_w {
                break;
            }
        }
        if best == -1 {
            return Line { end: hard_end, width: width(self, start, hard_end), next: skip_newline(t, hard_end) };
        }
        let mut next = best as u32;
        while next < hard_end && t[next as usize] == 32 {
            next += 1;
        }
        Line { end: best as u32, width: bw, next: if next == hard_end { skip_newline(t, hard_end) } else { next } }
    }

    /// End of the grapheme cluster starting at j (at most n)
    pub fn cp_end(&mut self, t: &[u16], j: u32, n: u32) -> u32 {
        if j + 1 >= n || (stands_alone(t[j as usize]) && stands_alone(t[j as usize + 1])) {
            return (j + 1).min(n);
        }
        let mut end = n.min(j + 8);
        loop {
            #[cfg(test)]
            SEG_CALLS.set(SEG_CALLS.get() + 1);
            let k = lapis_edit::seg::grapheme_end_in(t, j as usize, end as usize);
            // At the end of what was looked at, the rest of it (or of a surrogate pair) may follow.
            if end == n || k + 1 < end {
                return k;
            }
            end = n.min(end + (end - j));
        }
    }

    pub fn cjk(&mut self, c: u32) -> bool {
        if c < 0x2e80 {
            return false;
        }
        if c <= 0x2fdf {
            return true;
        }
        if (0x3000..=0x33ff).contains(&c) {
            return true;
        }
        if (0x3400..=0x4dbf).contains(&c) {
            return true;
        }
        if (0x4e00..=0x9fff).contains(&c) {
            return true;
        }
        if (0xac00..=0xd7af).contains(&c) {
            return true;
        }
        if (0xf900..=0xfaff).contains(&c) {
            return true;
        }
        if (0xfe30..=0xfe4f).contains(&c) {
            return true;
        }
        if (0xff01..=0xff60).contains(&c) {
            return true;
        }
        if (0xffe0..=0xffe6).contains(&c) {
            return true;
        }
        if (0x1b000..=0x1b16f).contains(&c) {
            return true;
        }
        if (0x1f200..=0x1f2ff).contains(&c) {
            return true;
        }
        (0x20000..=0x3ffff).contains(&c)
    }

    /// Characters a line may break between: CJK and emoji.
    fn wide(&mut self, c: u32) -> bool {
        self.cjk(c) || (0x1f300..=0x1faff).contains(&c)
    }

    pub fn no_start(&mut self, c: u32) -> bool {
        if (0x300..=0x36f).contains(&c)
            || (0xfe00..=0xfe0f).contains(&c)
            || (0xe0100..=0xe01ef).contains(&c)
        {
            return true;
        }
        match c {
            33 | 34 | 37 | 39 | 41 | 44 | 45 | 46 | 58 | 59 | 63 | 93 | 125 | 0x200d | 0x2019
            | 0x201d | 0x2025 | 0x2026 | 0x3001 | 0x3002 | 0x3005 | 0x3009 | 0x300b | 0x300d
            | 0x300f | 0x3011 | 0x3015 | 0x3017 | 0x3019 | 0x301b | 0x301c | 0x301e | 0x301f
            | 0x3099 | 0x309a | 0x309b | 0x309c | 0x309d | 0x309e | 0x30a0 | 0x30fb | 0x30fd
            | 0x30fe | 0xff01 | 0xff05 | 0xff09 | 0xff0c | 0xff0e | 0xff1a | 0xff1b | 0xff1f
            | 0xff3d | 0xff5d | 0xff60 | 0xff63 | 0xff65 => {
                return true;
            }
            _ => {}
        }
        false
    }

    pub fn no_end(&mut self, c: u32) -> bool {
        match c {
            36 | 40 | 91 | 123 | 0x200d | 0x2018 | 0x201c | 0x3008 | 0x300a | 0x300c | 0x300e
            | 0x3010 | 0x3014 | 0x3016 | 0x3018 | 0x301a | 0x301d | 0xff04 | 0xff08 | 0xff3b
            | 0xff5b | 0xff5f | 0xff62 | 0xffe1 | 0xffe5 => {
                return true;
            }
            _ => {}
        }
        false
    }

    pub fn cp_at(&mut self, t: &[u16], k: u32, n: u32) -> u32 {
        let c: u32 = t[k as usize] as u32;
        if (0xd800..=0xdbff).contains(&c) && ((k + 1) < n) {
            let d: u32 = t[(k + 1) as usize] as u32;
            if (0xdc00..=0xdfff).contains(&d) {
                return (0x10000 + ((c - 0xd800) << 10)) + (d - 0xdc00);
            }
        }
        c
    }

    pub fn cp_before(&mut self, t: &[u16], k: u32) -> u32 {
        let c: u32 = t[(k - 1) as usize] as u32;
        if (0xdc00..=0xdfff).contains(&c) && (k >= 2) {
            let h: u32 = t[(k - 2) as usize] as u32;
            if (0xd800..=0xdbff).contains(&h) {
                return (0x10000 + ((h - 0xd800) << 10)) + (c - 0xdc00);
            }
        }
        c
    }

    /// Simplified CJK line breaking: keeps surrogate pairs, forbidden line start / end punctuation, combining marks and ZWJ.
    pub fn can_break(&mut self, t: &[u16], k: u32, n: u32) -> bool {
        let c: u32 = t[k as usize] as u32;
        if (0xdc00..=0xdfff).contains(&c) {
            return false;
        }
        let a: u32 = self.cp_before(t, k);
        let b: u32 = self.cp_at(t, k, n);
        // after a tab or a zero-width space, and after a hyphen that joins two words
        let hyphen = (a == 0x2d || a == 0xad) && k >= 2 && t[k as usize - 2] != 32 && !(0x30..=0x39).contains(&b);
        // an inline component (U+FFFC: UAX #14 class CB as Chrome breaks it): a break before and after it,
        // unless next to a no-start / no-end mark
        if !(a == 9 || a == 0x200b || hyphen || self.wide(a) || self.wide(b) || a == 0xfffc || b == 0xfffc) {
            return false;
        }
        !self.no_start(b) && !self.no_end(a)
    }

    pub fn seg_end(&mut self, t: &[u16], j: u32, n: u32) -> u32 {
        self.seg_end_fk(t, j, n, 0.0)
    }

    /// A segment from j (without spaces or newlines): with word-break: break-all it is one cluster; with keep-all no break between CJK.
    pub fn seg_end_fk(&mut self, t: &[u16], j: u32, n: u32, fk: f64) -> u32 {
        let wb = fk_wbreak(fk);
        if wb == WB_BREAK_ALL {
            return self.cp_end(t, j, n);
        }
        let mut k = self.cp_end(t, j, n);
        while k < n
            && t[k as usize] != 32
            && !is_newline(t[k as usize])
            && ((wb == WB_KEEP_ALL && self.joined(t, k, n)) || !self.can_break(t, k, n))
        {
            k = self.cp_end(t, k, n);
        }
        #[cfg(test)]
        SEG_UNITS.set(SEG_UNITS.get() + (k - j) as usize);
        k
    }

    /// Letters or ideographs on both sides of `k`, which `word-break: keep-all` keeps together (punctuation it does not).
    fn joined(&mut self, t: &[u16], k: u32, n: u32) -> bool {
        let letter = |c| char::from_u32(c).is_some_and(char::is_alphanumeric);
        letter(self.cp_before(t, k)) && letter(self.cp_at(t, k, n))
    }

    /// `[lines, widest line]` of `t` wrapped at `requested_w`.
    pub fn text_lines(&mut self, t: &[u16], requested_w: f64, fs: f64, fk: f64) -> [f64; 2] {
        let run = self.measure_run(t, fs, fk);
        self.text_lines_by(t, requested_w, fk, &mut |ui: &mut Self, a, b| run.width(ui, t, a, b, fs, fk))
    }

    /// `text_lines` with a paragraph width function (`next_line_by`).
    pub(crate) fn text_lines_by(&mut self, t: &[u16], requested_w: f64, fk: f64, width: &mut dyn FnMut(&mut Self, u32, u32) -> f64) -> [f64; 2] {
        let n: u32 = t.len() as u32;
        let mut count: f64 = 0.0;
        let mut maxw: f64 = 0.0;
        let mut s: u32 = 0;
        // line-clamp: lay out only the first clamp lines; the rest take no height and no width.
        let clamp = if fk_nowrap(fk) { 0 } else { fk_clamp(fk) };
        let mut cursor = LineCursor::default();
        loop {
            let line = self.next_line_by(t, &mut cursor, s, requested_w, fk, width);
            s = line.next;
            count += 1.0;
            maxw = self.fmax(maxw, line.width);
            if !(s < n) || count as u32 == clamp {
                break;
            }
        }
        if !fk_nowrap(fk) && n > 0 && is_newline(t[(n - 1) as usize]) && count as u32 != clamp {
            count += 1.0;
        }
        [count, maxw]
    }

    pub fn text_min_content(&mut self, t: &[u16], fs: f64, fk: f64) -> f64 {
        let run = self.measure_run(t, fs, fk);
        self.text_min_content_by(t, fk, &mut |ui: &mut Self, a, b| run.width(ui, t, a, b, fs, fk))
    }

    /// `text_min_content` with a paragraph width function (`next_line_by`).
    pub(crate) fn text_min_content_by(&mut self, t: &[u16], fk: f64, width: &mut dyn FnMut(&mut Self, u32, u32) -> f64) -> f64 {
        let n: u32 = t.len() as u32;
        if fk_nowrap(fk) {
            return width(self, 0, n);
        }
        let mut m: f64 = 0.0;
        if fk_pre(fk) == PRE_PRE {
            // pre: the longest line
            let mut start = 0;
            loop {
                let mut end = start;
                while end < n && !is_newline(t[end as usize]) {
                    end += 1;
                }
                let w = width(self, start, end);
                m = self.fmax(m, w);
                if end >= n {
                    return m;
                }
                start = skip_newline(t, end);
            }
        }
        // Soft wrap opportunities of overflow-wrap: anywhere count in min-content (break-word's do not, CSS Text 3).
        let anywhere = fk_owrap(fk) == OW_ANYWHERE;
        let mut j: u32 = 0;
        loop {
            while j < n && (t[j as usize] == 32 || is_newline(t[j as usize])) {
                j += 1;
            }
            if j >= n {
                break;
            }
            let k: u32 = if anywhere { self.cp_end(t, j, n) } else { self.seg_end_fk(t, j, n, fk) };
            let w = width(self, j, k);
            m = self.fmax(m, w);
            j = k;
        }
        m
    }
}

#[cfg(test)]
#[test]
fn what_stands_alone_is_a_grapheme_of_its_own() {
    // Greek, Cyrillic, Armenian, Hebrew and Arabic letters: asking the segmenter for each made a Russian text 40 times as slow.
    for c in ['λ', 'б', 'ա', 'א', 'ب'] {
        assert!(stands_alone(c as u16), "{c}");
    }
    let a = u16::from(b'a');
    for u in (0..=u16::MAX).filter(|&u| stands_alone(u)) {
        for pair in [[u, u], [u, a], [a, u]] {
            assert_eq!(lapis_edit::seg::grapheme_boundaries(&pair), [0, 1, 2], "{u:#06x}");
        }
    }
}
