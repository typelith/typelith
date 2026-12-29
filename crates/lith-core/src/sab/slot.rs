//! A slot is one 64-byte control line (the state word, alone on its cache line) followed by its payload. Ownership of
//! the payload moves with the state word: the writer owns it between `begin` and `publish`, the reader between
//! `acquire` and `release`. Each transition that hands the payload over is a Release store matched by an Acquire
//! compare-exchange on the other side, so every payload byte written before `publish` is visible after `acquire`.
use super::{Invalid, Result, Words};
use std::sync::atomic::Ordering::{self, Acquire, Relaxed, Release};

pub const FREE: u32 = 0;
pub const WRITING: u32 = 1;
pub const READY: u32 = 2;
pub const READING: u32 = 3;
/// Bytes of the control line before a slot's payload.
pub const CONTROL: usize = 64;

/// Move the slot at `base` from `from` to `to`, taking ownership (Acquire). `Ok(false)`: it was not in `from`.
pub fn claim(words: &(impl Words + ?Sized), base: usize, from: u32, to: u32) -> Result<bool> {
    if !base.is_multiple_of(CONTROL) { return Err(Invalid); }
    Ok(words.exchange(base, from, to, Acquire, Relaxed)?.is_ok())
}

/// Hand the slot over in state `to` after its payload was written or consumed (Release).
pub fn hand_over(words: &(impl Words + ?Sized), base: usize, to: u32) -> Result<()> {
    hand_over_with(words, base, to, Release)
}

// The loom negative canary weakens this one ordering and must fail.
pub(super) fn hand_over_with(words: &(impl Words + ?Sized), base: usize, to: u32, order: Ordering) -> Result<()> {
    if !base.is_multiple_of(CONTROL) { return Err(Invalid); }
    words.store(base, to, order)
}

/// An ordered single-producer / single-consumer ring of `slots` slots of `stride` bytes (control line included).
/// Each side keeps its own cursor; slots are written and read strictly in turn, so order is never lost and a full ring
/// makes `begin` return `None` instead of overwriting.
pub struct Ring {
    slots: usize,
    stride: usize,
    next: usize,
}

impl Ring {
    pub fn new(words_len: usize, slots: usize, stride: usize) -> Result<Self> {
        if slots == 0 || stride <= CONTROL || !stride.is_multiple_of(CONTROL)
            || slots.checked_mul(stride).is_none_or(|n| n > words_len) {
            return Err(Invalid);
        }
        Ok(Self { slots, stride, next: 0 })
    }
    fn base(&self) -> usize { self.next * self.stride }
    fn advance(&mut self) { self.next = (self.next + 1) % self.slots; }

    /// Producer: the payload offset of the next slot once it is free, now owned until [`Ring::publish`].
    pub fn begin(&self, words: &(impl Words + ?Sized)) -> Result<Option<usize>> {
        Ok(claim(words, self.base(), FREE, WRITING)?.then(|| self.base() + CONTROL))
    }
    pub fn publish(&mut self, words: &(impl Words + ?Sized)) -> Result<()> {
        hand_over(words, self.base(), READY)?;
        self.advance();
        Ok(())
    }
    /// Consumer: the payload offset of the next slot once it is ready, now owned until [`Ring::release`].
    pub fn acquire(&self, words: &(impl Words + ?Sized)) -> Result<Option<usize>> {
        Ok(claim(words, self.base(), READY, READING)?.then(|| self.base() + CONTROL))
    }
    pub fn release(&mut self, words: &(impl Words + ?Sized)) -> Result<()> {
        hand_over(words, self.base(), FREE)?;
        self.advance();
        Ok(())
    }
    #[cfg(all(test, lith_loom))]
    pub(super) fn publish_with(&mut self, words: &(impl Words + ?Sized), order: Ordering) -> Result<()> {
        hand_over_with(words, self.base(), READY, order)?;
        self.advance();
        Ok(())
    }
}
