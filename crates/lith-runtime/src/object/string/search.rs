//! Substring search (SWAR / KMP over narrow and wide payloads) and the unit-set scan.
use super::*;
use core::slice;
/// A searched element: a byte of an ASCII payload or a UTF-16 code unit, compared as a code unit.
pub(super) trait Unit: Copy + Eq {
    fn unit(self) -> u16;
    /// `x` as an element (for a byte, `x` < 0x100: only ASCII needles are searched in bytes).
    fn of(x: u16) -> Self;
}
impl Unit for u8 {
    #[inline(always)]
    fn unit(self) -> u16 {
        u16::from(self)
    }
    #[inline(always)]
    fn of(x: u16) -> u8 {
        x as u8
    }
}
impl Unit for u16 {
    #[inline(always)]
    fn unit(self) -> u16 {
        self
    }
    #[inline(always)]
    fn of(x: u16) -> u16 {
        x
    }
}
/// Elements per step of the block scans: one compare mask per block (vectorized), then its set bits are visited.
const FIND_BLOCK: usize = 32;
/// The first index of the unit `x` in `h`.
#[inline]
pub(super) fn find_one<H: Unit>(h: &[H], x: u16) -> Option<usize> {
    let x = H::of(x);
    let (blocks, rest) = h.as_chunks::<FIND_BLOCK>();
    for (k, b) in blocks.iter().enumerate() {
        let mut mask = 0u32;
        for (i, &c) in b.iter().enumerate() {
            mask |= u32::from(c == x) << i;
        }
        if mask != 0 {
            return Some(k * FIND_BLOCK + mask.trailing_zeros() as usize);
        }
    }
    rest.iter().position(|&c| c == x).map(|i| blocks.len() * FIND_BLOCK + i)
}
/// The first index of the needle `n` (at least 2 units) in `h`, by code unit (JS matches either half of a surrogate
/// pair). Candidates are the positions whose first and last units match, found a block at a time; each is then
/// compared. Past a budget of compared units proportional to the haystack (a repetitive text and needle) the search
/// continues with KMP, so it stays linear.
#[inline]
fn find_many<H: Unit, N: Unit>(h: &[H], n: &[N]) -> Option<usize> {
    let m = n.len();
    debug_assert!(m >= 2);
    if m > h.len() {
        return None;
    }
    let (first, last) = (H::of(n[0].unit()), H::of(n[m - 1].unit()));
    let end = h.len() - m + 1; // candidate starts are [0, end)
    let budget = h.len() * 2 + 256;
    let mut work = 0usize;
    let matches = |i: usize| h[i + 1..i + m - 1].iter().zip(&n[1..m - 1]).all(|(&a, &b)| a.unit() == b.unit());
    let mut i = 0;
    while i + FIND_BLOCK <= end {
        let a = h[i..].first_chunk::<FIND_BLOCK>().unwrap();
        let b = h[i + m - 1..].first_chunk::<FIND_BLOCK>().unwrap();
        let mut mask = 0u32;
        for k in 0..FIND_BLOCK {
            mask |= u32::from((a[k] == first) & (b[k] == last)) << k;
        }
        while mask != 0 {
            let at = i + mask.trailing_zeros() as usize;
            if matches(at) {
                return Some(at);
            }
            work += m;
            if work > budget {
                return kmp(h, n, at + 1);
            }
            mask &= mask - 1;
        }
        i += FIND_BLOCK;
    }
    while i < end {
        if h[i] == first && h[i + m - 1] == last {
            if matches(i) {
                return Some(i);
            }
            work += m;
            if work > budget {
                return kmp(h, n, i + 1);
            }
        }
        i += 1;
    }
    None
}
/// The first index of `n` (non-empty) in `h`.
#[inline]
pub(super) fn find<H: Unit, N: Unit>(h: &[H], n: &[N]) -> Option<usize> {
    if n.len() == 1 {
        find_one(h, n[0].unit())
    } else {
        find_many(h, n)
    }
}
/// KMP from `from` on (prevents quadratic searches on repetitive strings).
#[cold]
fn kmp<H: Unit, N: Unit>(h: &[H], n: &[N], from: usize) -> Option<usize> {
    let n: Vec<u16> = n.iter().map(|x| x.unit()).collect();
    let mut fail = vec![0; n.len()];
    let mut j = 0;
    for i in 1..n.len() {
        while j > 0 && n[i] != n[j] {
            j = fail[j - 1];
        }
        if n[i] == n[j] {
            j += 1;
        }
        fail[i] = j;
    }
    j = 0;
    for (i, u) in h.iter().map(|x| x.unit()).enumerate().skip(from) {
        while j > 0 && u != n[j] {
            j = fail[j - 1];
        }
        if u == n[j] {
            j += 1;
        }
        if j == n.len() {
            return Some(i + 1 - j);
        }
    }
    None
}
/// The first position >= `start` of `needle` in `s`; `start` (clamped to the length) for an empty needle; -1 when there
/// is none. Searches the payloads in place (block scans, `find`); nothing is allocated except for a WTF-8 payload without a
/// cache (callers with a heap pass the cache instead, `lithrt_string_index_of`).
pub unsafe fn index_of(s: StringPtr, needle: StringPtr, start: u32) -> i32 {
    let len = (*s).length as usize;
    let start = (start as usize).min(len);
    let m = (*needle).length as usize;
    if m == 0 {
        return start as i32;
    }
    if m > len - start {
        return -1;
    }
    let found = match (repr(s), repr(needle)) {
        (Repr::Ascii(h), Repr::Ascii(n)) => find(&h[start..], n),
        // the invariant: a non-ASCII needle is not in an ASCII text
        (Repr::Ascii(_), _) => None,
        (Repr::Wide(h), Repr::Ascii(n)) => find(&h[start..], n),
        (Repr::Wide(h), Repr::Wide(n)) => find(&h[start..], n),
        (x, y) => {
            let h: Vec<u16> = repr_units(x).collect();
            let n: Vec<u16> = repr_units(y).collect();
            find(&h[start..], &n)
        }
    };
    found.map_or(-1, |i| (start + i) as i32)
}
/// Sets of at most this many code units take the word-parallel path of `scan`; larger sets take the unit loop.
const SCAN_SET_WORD: usize = 4;
/// `scan`'s word-parallel test (SWAR: lanes of one u64, little-endian, so lane 0 is the lowest unit). For each lane
/// the high bit of the result is set when the lane is zero after `x ^ member` (an equal member) or below `below`.
/// The classic `(t - 1) & !t` zero test can only report false lanes *above* a true hit (through the borrow), so the
/// lowest reported lane is always exact; so is the `x - below` test (a lane >= the top bit has `!x`'s top bit clear).
#[derive(Clone, Copy)]
struct ScanWord {
    members: [u64; SCAN_SET_WORD],
    below: u64,
    ones: u64,
    high: u64,
    shift: u32,
}
impl ScanWord {
    #[inline(always)]
    fn new(set: [u16; SCAN_SET_WORD], below: u16, lane_bits: u32) -> ScanWord {
        let ones = if lane_bits == 8 {
            0x0101_0101_0101_0101
        } else {
            0x0001_0001_0001_0001
        };
        let high = ones << (lane_bits - 1);
        ScanWord {
            members: set.map(|m| u64::from(m) * ones),
            below: u64::from(below) * ones,
            ones,
            high,
            shift: lane_bits.trailing_zeros(),
        }
    }
    #[inline(always)]
    fn hits(&self, x: u64) -> u64 {
        let zero = |t: u64| t.wrapping_sub(self.ones) & !t;
        (zero(x ^ self.members[0])
            | zero(x ^ self.members[1])
            | zero(x ^ self.members[2])
            | zero(x ^ self.members[3])
            | (x.wrapping_sub(self.below) & !x))
            & self.high
    }
    /// The lane of the lowest hit in `mask` (non-zero).
    #[inline(always)]
    fn lane(&self, mask: u64) -> usize {
        (mask.trailing_zeros() >> self.shift) as usize
    }
}
/// The first index of `data` whose unit hits `word`; `data.len()` when none. `LANES` units make one u64; two words
/// are tested per step; the last partial word is padded with `filler` (a unit that does not hit).
#[inline(always)]
fn scan_swar<T: Copy, const LANES: usize>(
    data: &[T],
    word: ScanWord,
    filler: T,
    load: impl Fn(&[T; LANES]) -> u64,
) -> usize {
    let (words, rest) = data.as_chunks::<LANES>();
    let mut i = 0;
    while i + 1 < words.len() {
        let (a, b) = (word.hits(load(&words[i])), word.hits(load(&words[i + 1])));
        if a | b != 0 {
            return if a != 0 {
                i * LANES + word.lane(a)
            } else {
                (i + 1) * LANES + word.lane(b)
            };
        }
        i += 2;
    }
    if i < words.len() {
        let a = word.hits(load(&words[i]));
        if a != 0 {
            return i * LANES + word.lane(a);
        }
    }
    if !rest.is_empty() {
        let mut last = [filler; LANES];
        last[..rest.len()].copy_from_slice(rest);
        let a = word.hits(load(&last));
        if a != 0 {
            return words.len() * LANES + word.lane(a);
        }
    }
    data.len()
}
/// Units per block of `scan_words`' vector pass.
const SCAN_BLOCK: usize = 32;
/// `scan_swar` over `data`, with long data first tested in blocks of SCAN_BLOCK units: a block's test is a
/// branch-free reduction over a fixed-size array (vectorized: one compare per member per vector), and only the block
/// with a hit, and the units after the last whole block, are located word by word.
#[inline(always)]
fn scan_words<T: Copy + PartialOrd, const LANES: usize>(
    data: &[T],
    word: ScanWord,
    set: [T; SCAN_SET_WORD],
    below: T,
    filler: T,
    load: impl Fn(&[T; LANES]) -> u64,
) -> usize {
    let (blocks, rest) = data.as_chunks::<SCAN_BLOCK>();
    for (k, block) in blocks.iter().enumerate() {
        let mut any = 0u8;
        for &c in block {
            any |=
                ((c < below) | (c == set[0]) | (c == set[1]) | (c == set[2]) | (c == set[3])) as u8;
        }
        if any != 0 {
            return k * SCAN_BLOCK + scan_swar(block, word, filler, &load);
        }
    }
    blocks.len() * SCAN_BLOCK + scan_swar(rest, word, filler, &load)
}
/// The first position at or after `start` whose code unit is in `set` (any code units, by UTF-16 code unit) or, when
/// `controls`, below 0x20; the length of `s` when there is none (also when `start` is past the end). The scanners of
/// std (JSON's strings) find their next special unit with one call instead of a loop of `code_unit` reads. ASCII and
/// UTF-16 payloads (a Utf8String through its UTF-16 cache, built here like `indexed` does) are tested a word (8 bytes
/// or 4 units) at a time; a set of more than SCAN_SET_WORD units, and a static Utf8String (no cache), take the unit
/// loop.
pub unsafe fn scan(
    heap: &mut Heap,
    s: StringPtr,
    start: u32,
    set: StringPtr,
    controls: bool,
) -> u32 {
    let len = (*s).length;
    if start >= len {
        return len;
    }
    let mut src = s;
    if (*s).header.type_id() == TYPE_UTF8_STRING {
        let cached = (*s.cast::<Utf8String<[u8; 0]>>()).utf16.0;
        if !cached.is_null() {
            src = cached.cast();
        } else if (*s).header.type_and_flags & HF_STATIC == 0 {
            let f = flat(heap, s);
            if !f.is_null() {
                src = f;
            }
        }
    }
    let below: u16 = if controls { 0x20 } else { 0 };
    let n = (*set).length as usize;
    let at = start as usize;
    let ty = (*src).header.type_id();
    if n > SCAN_SET_WORD || (ty != TYPE_ASCII_STRING && ty != TYPE_UTF16_STRING) {
        // a large set: ASCII members as a bitmap, other members by search of the set's payload (no vector)
        let set_r = repr(set);
        let mut ascii = [false; 128];
        let mut wide: &[u16] = &[];
        let mut other: Option<Vec<u16>> = None;
        match set_r {
            Repr::Ascii(b) => b.iter().for_each(|&c| ascii[c as usize] = true),
            Repr::Wide(w) => {
                w.iter().filter(|&&u| u < 0x80).for_each(|&u| ascii[u as usize] = true);
                wide = w;
            }
            Repr::Wtf8(b) => other = Some(wtf8_units(b).collect()),
        }
        if let Some(v) = &other {
            v.iter().filter(|&&u| u < 0x80).for_each(|&u| ascii[u as usize] = true);
            wide = v;
        }
        let hit = |u: u16| u < below || if u < 0x80 { ascii[u as usize] } else { wide.contains(&u) };
        let found = match repr(src) {
            Repr::Ascii(b) => b[at..].iter().position(|&c| hit(u16::from(c))),
            Repr::Wide(w) => w[at..].iter().position(|&u| hit(u)),
            Repr::Wtf8(b) => wtf8_units_from(b, at).position(hit),
        };
        return found.map_or(len, |k| start + k as u32);
    }
    let mut members = [0u16; SCAN_SET_WORD];
    let mut used = 0;
    for i in 0..n {
        let m = code_unit(set, i as u32) as u16;
        // only members below 0x100 can equal a byte of an ASCII payload
        if ty == TYPE_UTF16_STRING || m <= 0xff {
            members[used] = m;
            used += 1;
        }
    }
    if used == 0 && !controls {
        return len;
    }
    // Unused slots repeat a member (no new hits); with no member they hold 0, which only `controls` can match.
    for i in used..SCAN_SET_WORD {
        members[i] = members[0];
    }
    // the padding of the last word: a unit >= 0x20 that is not a member (5 candidates, at most 4 members)
    let filler = (0x41u16..0x46)
        .find(|c| !members.contains(c))
        .unwrap_or(0x41);
    let rest = (len - start) as usize;
    if ty == TYPE_ASCII_STRING {
        let bytes = &shared::bytes(src)[at..at + rest];
        let word = ScanWord::new(members, below, 8);
        let narrow = members.map(|m| m as u8);
        let load = |w: &[u8; 8]| u64::from_le_bytes(*w);
        return start + scan_words(bytes, word, narrow, below as u8, filler as u8, load) as u32;
    }
    let wide = slice::from_raw_parts(src.add(1).cast::<u16>().add(at), rest);
    let word = ScanWord::new(members, below, 16);
    let load = |w: &[u16; 4]| {
        u64::from(w[0]) | u64::from(w[1]) << 16 | u64::from(w[2]) << 32 | u64::from(w[3]) << 48
    };
    start + scan_words(wide, word, members, below, filler, load) as u32
}
