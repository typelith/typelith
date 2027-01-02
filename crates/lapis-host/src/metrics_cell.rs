//! All platforms share a single writer (OS Main) and the same sequentially
//! consistent generation protocol; every shared field is atomic, so a torn
//! read is a retry, never a data race. Unit-tested on every host.
use super::Raw;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering::SeqCst};

#[repr(C, align(64))]
#[derive(Default)]
struct Cell {
    seq: AtomicU64,
    words: [AtomicU32; 14],
}
const _: () = {
    assert!(std::mem::size_of::<Cell>() == 64);
    assert!(std::mem::align_of::<Cell>() == 64);
    assert!(std::mem::offset_of!(Cell, words) == 8);
};

#[repr(C)]
#[derive(Default)]
pub(crate) struct Store {
    cell: Cell,
    // Keyboard extension v1, guarded by the *same* generation.
    keyboard: [AtomicU32; 12],
}

impl Store {
    /// Three attempts at a whole snapshot; `None` when none was consistent
    /// (or nothing was ever written).
    pub(super) fn read(&self) -> Option<Raw> {
        for _ in 0..3 {
            let a = self.cell.seq.load(SeqCst);
            if a == 0 || a & 1 != 0 {
                continue;
            }
            let mut raw = Raw { seq: a, words: [0; 26] };
            for i in 0..14 {
                raw.words[i] = self.cell.words[i].load(SeqCst);
            }
            for i in 0..12 {
                raw.words[14 + i] = self.keyboard[i].load(SeqCst);
            }
            if self.cell.seq.load(SeqCst) == a {
                return Some(raw);
            }
        }
        None
    }

    /// One writer (OS Main). The odd generation marks a write in progress.
    pub(super) fn write(&self, words: &[u32; 26]) {
        let s = self.cell.seq.load(SeqCst);
        self.cell.seq.store(s + 1, SeqCst);
        for i in 0..14 {
            self.cell.words[i].store(words[i], SeqCst);
        }
        for i in 0..12 {
            self.keyboard[i].store(words[14 + i], SeqCst);
        }
        self.cell.seq.store(s + 2, SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    fn word(generation: u32, i: u32) -> u32 {
        let n = generation.wrapping_add(i.wrapping_mul(0x9e37_79b9));
        let n = (n ^ (n >> 16)).wrapping_mul(0x85eb_ca6b);
        n ^ (n >> 13)
    }

    #[test]
    fn seqlock_snapshots_are_whole_under_a_concurrent_writer() {
        let store = Store::default();
        assert_eq!(std::mem::align_of::<Store>(), 64);
        assert!(store.read().is_none(), "generation 0 is unpublished");
        let done = AtomicBool::new(false);
        std::thread::scope(|s| {
            for _ in 0..3 {
                s.spawn(|| {
                    let mut seen = 0u32;
                    while !done.load(SeqCst) || seen == 0 {
                        let Some(raw) = store.read() else { continue };
                        // Generation g is stored as word 25; every other word derives from it.
                        let g = raw.words[25];
                        for (i, &actual) in raw.words.iter().enumerate() {
                            let want = if i == 25 { g } else { word(g, i as u32) };
                            assert_eq!(actual, want, "torn snapshot at word {i}");
                        }
                        assert_eq!(raw.seq % 2, 0);
                        seen += 1;
                    }
                });
            }
            for g in 1..=20_000u32 {
                let mut words = [0u32; 26];
                for (i, w) in words.iter_mut().enumerate() {
                    *w = if i == 25 { g } else { word(g, i as u32) };
                }
                store.write(&words);
            }
            done.store(true, SeqCst);
        });
        let last = store.read().expect("a published snapshot");
        assert_eq!((last.seq, last.words[25]), (40_000, 20_000));
    }

    // Original Darwin stress workload, including the keyboard extension.
    #[test]
    fn four_readers_check_every_word_against_the_generation() {
        let store = Store::default();
        assert!(store.read().is_none());
        let ready = std::sync::Barrier::new(5);
        let done = AtomicBool::new(false);
        std::thread::scope(|scope| {
            for _ in 0..4 {
                scope.spawn(|| {
                    ready.wait();
                    let mut seen = false;
                    while !done.load(SeqCst) || !seen {
                        let Some(raw) = store.read() else { continue };
                        assert_ne!(raw.seq, 0);
                        assert_eq!(raw.seq % 2, 0);
                        assert_eq!(raw.words, std::array::from_fn(|i| word((raw.seq / 2) as u32, i as u32)));
                        seen = true;
                    }
                });
            }
            ready.wait();
            for g in 1..=200_000 {
                store.write(&std::array::from_fn(|i| word(g, i as u32)));
            }
            done.store(true, SeqCst);
        });
    }
}
