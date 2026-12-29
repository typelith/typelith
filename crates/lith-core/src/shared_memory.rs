//! The one byte-access contract for SharedArrayBuffer storage. Every Rust bulk read or
//! write of a shared block goes through here: `lith-core`'s `SharedBytes` and the runtime's `BytesSource::Shared`
//! buffers (TypedArray / DataView copies, TextEncoder / TextDecoder, sort, the inspector).
//!
//! - **Width.** A byte inside the block's last whole 4-byte word is accessed only through its aligned `AtomicU32`. A
//!   whole aligned word is one load or store, so an aligned `u32` written here is never observed torn by
//!   `Atomics.load` / `Atomics.wait` (which use the same word). A partial word is merged with a compare-exchange loop
//!   on that word, so a concurrent writer of the neighbouring bytes never loses its write.
//! - **Tail.** The last `size % 4` bytes have no whole word inside the allocation; each is one `AtomicU8`.
//! - **Order.** Everything here is `Relaxed`. Ordering comes from the protocol's own control word (a Release store
//!   after the payload, an Acquire load before it: `lith_core::sab`) or from the program's `Atomics.*` (SeqCst).
//! - **Tearing.** A multi-word read is a snapshot per word: it can tear between words. Callers parse only the private
//!   copy, never the live block.
//! - **Wait / notify.** `Atomics.wait` / `notify` act on an aligned 4-byte cell (object/shared.rs `location`), keyed by
//!   (block, byte index): the same word width this module uses.
//!
//! No slice or reference into the block is ever formed (JS may write it at any time).
use core::sync::atomic::{AtomicU32, AtomicU8, Ordering::Relaxed};

/// Visit every byte of `[offset, offset + n)` that lies in a whole word of the block, word by word. Returns how many
/// leading bytes were visited; the rest lie in the tail.
///
/// # Safety
/// `base` is 4-byte aligned and `[base, base + size)` is a live shared block containing `[offset, offset + n)`.
unsafe fn words(base: *mut u8, size: usize, offset: usize, n: usize, mut visit: impl FnMut(&AtomicU32, usize, usize, usize)) -> usize {
    debug_assert!((base as usize).is_multiple_of(4) && offset <= size && n <= size - offset);
    let whole = size & !3;
    let mut i = 0;
    while i < n && offset + i < whole {
        let start = (offset + i) % 4;
        let take = (4 - start).min(n - i);
        visit(AtomicU32::from_ptr(base.add(offset + i - start).cast()), i, start, take);
        i += take;
    }
    i
}

/// Copy `[offset, offset + out.len())` of the block into `out`.
///
/// # Safety
/// As [`words`]: `base` 4-byte aligned, the window inside the live block of `size` bytes.
pub unsafe fn read(base: *const u8, size: usize, offset: usize, out: &mut [u8]) {
    let base = base.cast_mut();
    let tail = words(base, size, offset, out.len(), |word, i, start, n| {
        let bytes = word.load(Relaxed).to_ne_bytes();
        out[i..i + n].copy_from_slice(&bytes[start..start + n]);
    });
    for (i, byte) in out.iter_mut().enumerate().skip(tail) {
        *byte = AtomicU8::from_ptr(base.add(offset + i)).load(Relaxed);
    }
}

/// Copy `src` into `[offset, offset + src.len())` of the block.
///
/// # Safety
/// As [`read`].
pub unsafe fn write(base: *mut u8, size: usize, offset: usize, src: &[u8]) {
    let tail = words(base, size, offset, src.len(), |word, i, start, n| {
        let input = &src[i..i + n];
        if n == 4 {
            word.store(u32::from_ne_bytes(input.try_into().unwrap()), Relaxed);
            return;
        }
        let mut current = word.load(Relaxed);
        loop {
            let mut bytes = current.to_ne_bytes();
            bytes[start..start + n].copy_from_slice(input);
            match word.compare_exchange_weak(current, u32::from_ne_bytes(bytes), Relaxed, Relaxed) {
                Ok(_) => break,
                Err(next) => current = next,
            }
        }
    });
    for (i, &byte) in src.iter().enumerate().skip(tail) {
        AtomicU8::from_ptr(base.add(offset + i)).store(byte, Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[repr(align(64))]
    struct Block([u8; 64]);

    #[test]
    fn unaligned_windows_and_tail_bytes_round_trip() {
        for size in [0, 1, 3, 4, 5, 7, 8, 13, 64] {
            for offset in 0..=size {
                for n in 0..=size - offset {
                    let mut block = Block([0xee; 64]);
                    let base = block.0.as_mut_ptr();
                    let src: Vec<u8> = (0..n as u8).map(|b| b + 1).collect();
                    let mut back = vec![0; n];
                    unsafe {
                        write(base, size, offset, &src);
                        read(base, size, offset, &mut back);
                    }
                    assert_eq!(back, src, "size {size} offset {offset} n {n}");
                    for (i, &b) in block.0.iter().enumerate() {
                        if i < offset || i >= offset + n { assert_eq!(b, 0xee, "byte {i} outside the window changed"); }
                    }
                }
            }
        }
    }

    #[test]
    fn partial_word_writes_keep_a_concurrent_neighbour() {
        let mut block = Block([0; 64]);
        let base = block.0.as_mut_ptr() as usize;
        std::thread::scope(|scope| {
            scope.spawn(move || {
                for i in 0..20_000u32 {
                    unsafe { write(base as *mut u8, 64, 1, &[(i % 251) as u8 + 1, 0x5a]) };
                }
            });
            let neighbour = unsafe { AtomicU8::from_ptr((base as *mut u8).add(3)) };
            for i in 0..20_000u32 {
                neighbour.store((i % 200) as u8 + 1, Relaxed);
                assert_eq!(neighbour.load(Relaxed), (i % 200) as u8 + 1, "a partial-word merge lost the neighbour");
            }
        });
    }

    #[test]
    fn an_aligned_word_is_one_store() {
        let mut block = Block([0; 64]);
        let base = block.0.as_mut_ptr() as usize;
        std::thread::scope(|scope| {
            scope.spawn(move || {
                for i in 0..200_000u32 {
                    let v = if i % 2 == 0 { [0u8; 4] } else { [0xff; 4] };
                    unsafe { write(base as *mut u8, 64, 8, &v) };
                }
            });
            let word = unsafe { AtomicU32::from_ptr((base as *mut u8).add(8).cast()) };
            for _ in 0..200_000 {
                assert!(matches!(word.load(Relaxed), 0 | u32::MAX), "torn aligned word");
            }
        });
    }
}
