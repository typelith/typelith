//! `&[u16]` arguments of native exports: the TS string's UTF-16 code units, copied with one runtime call into an
//! inline buffer (short strings, no allocation) or a vector. The manifest kind is `string`, so TS declarations do not
//! change; it is for hot entries such as `Intl.Collator#compare` that work on UTF-16 directly.
//!
//! The export macro declares the argument in the entry closure's frame (`Utf16Arg::new`) and fills it there
//! (`decode_into`), so the ~160-byte buffer is never moved through a `Result`.
use super::*;

const INLINE: usize = 64;

pub struct Utf16Arg {
    /// Only `inline[..length]` is initialized, and only when `length <= INLINE`.
    inline: [std::mem::MaybeUninit<u16>; INLINE],
    length: usize,
    heap: Vec<u16>,
}
impl Default for Utf16Arg {
    fn default() -> Self {
        Self::new()
    }
}
impl Utf16Arg {
    /// An empty argument; nothing is written to the inline buffer.
    #[inline(always)]
    pub fn new() -> Self {
        Self { inline: [std::mem::MaybeUninit::uninit(); INLINE], length: 0, heap: Vec::new() }
    }
    pub fn decode(value: Managed<'_, Any>) -> Result<Self> {
        let mut arg = Self::new();
        arg.decode_into(value)?;
        Ok(arg)
    }
    /// Replaces the contents with `value`'s code units, in place. On error the
    /// argument is left empty.
    #[inline(never)]
    pub fn decode_into(&mut self, value: Managed<'_, Any>) -> Result<()> {
        self.length = 0;
        self.heap.clear();
        let string = value.downcast::<String>()?;
        let n = string.len()?;
        // Not zero-filled: the runtime writes exactly `n` units or fails.
        if n <= INLINE {
            string.copy_utf16_raw(self.inline.as_mut_ptr().cast(), n)?;
        } else {
            string.copy_utf16(&mut self.heap)?;
        }
        self.length = n;
        Ok(())
    }
    pub fn units(&self) -> &[u16] {
        if self.length <= INLINE {
            // SAFETY: decode_into initialized the first `length` units before setting it.
            unsafe { std::slice::from_raw_parts(self.inline.as_ptr().cast(), self.length) }
        } else {
            &self.heap
        }
    }
}
