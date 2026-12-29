//! UTF-16 text buffer: a gap buffer, so consecutive input only moves the gap.

use std::ops::Range;

#[derive(Clone, Default)]
pub struct Utf16Buffer {
    data: Vec<u16>,
    gap: Range<usize>,
}

impl std::fmt::Debug for Utf16Buffer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?}", String::from_utf16_lossy(&self.to_vec()))
    }
}

impl Utf16Buffer {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn from_units(units: &[u16]) -> Self {
        let mut data = units.to_vec();
        let len = data.len();
        data.reserve(16);
        Self { data, gap: len..len }
    }
    pub fn len(&self) -> u32 {
        (self.data.len() - self.gap.len()) as u32
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    /// The i-th code unit (None when out of range).
    pub fn get(&self, i: u32) -> Option<u16> {
        let i = i as usize;
        if i < self.gap.start {
            self.data.get(i).copied()
        } else {
            self.data.get(i + self.gap.len()).copied()
        }
    }
    /// The code units of [r.start, r.end) (the caller ensures r is in range).
    pub fn slice(&self, r: Range<u32>) -> Vec<u16> {
        let (s, e) = (r.start as usize, r.end as usize);
        let mut out = Vec::with_capacity(e.saturating_sub(s));
        let g = self.gap.clone();
        let gl = g.len();
        if s < g.start {
            out.extend_from_slice(&self.data[s..e.min(g.start)]);
        }
        if e > g.start {
            out.extend_from_slice(&self.data[s.max(g.start) + gl..e + gl]);
        }
        out
    }
    pub fn to_vec(&self) -> Vec<u16> {
        self.slice(0..self.len())
    }
    pub fn to_string_lossy(&self) -> String {
        String::from_utf16_lossy(&self.to_vec())
    }
    fn move_gap(&mut self, at: usize) {
        let g = self.gap.clone();
        if at < g.start {
            let n = g.start - at;
            self.data.copy_within(at..g.start, g.end - n);
            self.gap = at..g.end - n;
        } else if at > g.start {
            let n = at - g.start;
            self.data.copy_within(g.end..g.end + n, g.start);
            self.gap = g.start + n..g.end + n;
        }
    }
    fn ensure_gap(&mut self, need: usize) {
        if self.gap.len() >= need {
            return;
        }
        let grow = need.max(self.data.len() / 2).max(64);
        let tail = self.data.len() - self.gap.end;
        let old_end = self.gap.end;
        self.data.resize(self.data.len() + grow, 0);
        let new_end = old_end + grow;
        self.data.copy_within(old_end..old_end + tail, new_end);
        self.gap = self.gap.start..new_end;
    }
    /// Replaces r with units (the caller ensures r is in range).
    pub fn replace(&mut self, r: Range<u32>, units: &[u16]) {
        let (s, e) = (r.start as usize, r.end as usize);
        self.move_gap(e);
        // Delete: the gap swallows [s, e) forward.
        self.gap.start = s;
        self.ensure_gap(units.len());
        let at = self.gap.start;
        self.data[at..at + units.len()].copy_from_slice(units);
        self.gap.start += units.len();
    }
    pub fn set(&mut self, units: &[u16]) {
        *self = Self::from_units(units);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::utf16;
    #[test]
    fn gap_buffer_edits_match_a_plain_vec() {
        let mut b = Utf16Buffer::from_units(&utf16("hello"));
        let mut v = utf16("hello");
        let mut seed = 7u64;
        for _ in 0..2000 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            let len = v.len() as u64;
            let s = if len == 0 { 0 } else { seed % (len + 1) } as usize;
            let e = s + ((seed >> 8) % ((len - s as u64) + 1)) as usize;
            let ins: Vec<u16> = (0..(seed >> 20) % 4).map(|k| 97 + ((seed >> (k * 3)) % 26) as u16).collect();
            b.replace(s as u32..e as u32, &ins);
            v.splice(s..e, ins.iter().copied());
            assert_eq!(b.to_vec(), v);
            assert_eq!(b.len() as usize, v.len());
            if !v.is_empty() {
                let i = (seed % v.len() as u64) as u32;
                assert_eq!(b.get(i), Some(v[i as usize]));
                assert_eq!(b.slice(0..i), v[..i as usize].to_vec());
            }
        }
    }
}
