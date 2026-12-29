//! Shared immutable bytes: a range of an `Arc<Vec<u8>>`. Cloning and slicing do not copy; stored entries of an in-memory zip are slices of the whole archive.
//! The backing is a `Vec`, not an `Arc<[u8]>`: `From<Vec<u8>>` does not copy, and [`Bytes::into_vec`] does not copy either when it owns the whole block.
use std::ops::{Deref, Range};
use std::sync::Arc;

#[derive(Clone)]
pub struct Bytes {
    buf: Arc<Vec<u8>>,
    start: usize,
    end: usize,
}

impl Bytes {
    /// Empty bytes.
    pub fn empty() -> Bytes {
        Bytes::from(Vec::new())
    }
    /// `range` within this slice (relative to it); `None` when out of bounds.
    pub fn slice(&self, range: Range<usize>) -> Option<Bytes> {
        if range.start > range.end || range.end > self.len() {
            return None;
        }
        Some(Bytes { buf: self.buf.clone(), start: self.start + range.start, end: self.start + range.end })
    }
    /// Hands out an owned `Vec`: no copy when there is no other holder (cache, slice) and this is exactly the whole backing, else only this range is copied.
    pub fn into_vec(self) -> Vec<u8> {
        let Bytes { buf, start, end } = self;
        match Arc::try_unwrap(buf) {
            Ok(v) if start == 0 && end == v.len() => v,
            Ok(v) => v[start..end].to_vec(),
            Err(shared) => shared[start..end].to_vec(),
        }
    }
    /// The whole backing storage (may be longer than this range).
    pub fn backing(&self) -> &Arc<Vec<u8>> {
        &self.buf
    }
}

impl Deref for Bytes {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        &self.buf[self.start..self.end]
    }
}

impl AsRef<[u8]> for Bytes {
    fn as_ref(&self) -> &[u8] {
        self
    }
}

impl From<Vec<u8>> for Bytes {
    fn from(v: Vec<u8>) -> Bytes {
        let end = v.len();
        Bytes { buf: Arc::new(v), start: 0, end }
    }
}

impl From<&[u8]> for Bytes {
    fn from(v: &[u8]) -> Bytes {
        Bytes::from(v.to_vec())
    }
}

impl<const N: usize> From<&[u8; N]> for Bytes {
    fn from(v: &[u8; N]) -> Bytes {
        Bytes::from(&v[..])
    }
}

impl From<&str> for Bytes {
    fn from(v: &str) -> Bytes {
        Bytes::from(v.as_bytes())
    }
}

impl PartialEq for Bytes {
    fn eq(&self, other: &Bytes) -> bool {
        **self == **other
    }
}
impl Eq for Bytes {}

impl PartialEq<[u8]> for Bytes {
    fn eq(&self, other: &[u8]) -> bool {
        **self == *other
    }
}

impl std::fmt::Debug for Bytes {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Bytes({} bytes)", self.len())
    }
}

#[cfg(test)]
mod tests {
    use super::Bytes;

    #[test]
    fn into_vec_moves_a_sole_whole_buffer_and_copies_otherwise() {
        let v: Vec<u8> = (0..100).collect();
        let at = v.as_ptr();
        let bytes = Bytes::from(v);
        let moved = bytes.into_vec();
        assert_eq!(moved.as_ptr(), at, "From<Vec> and into_vec must not copy");
        let shared = Bytes::from(vec![1u8, 2, 3, 4]);
        let keep = shared.clone();
        let copy = shared.into_vec();
        assert_eq!(copy, [1, 2, 3, 4]);
        assert_ne!(copy.as_ptr(), keep.as_ptr(), "a shared buffer is copied, never stolen");
        let window = Bytes::from(vec![1u8, 2, 3, 4]).slice(1..3).unwrap();
        assert_eq!(window.into_vec(), [2, 3]);
    }
}
