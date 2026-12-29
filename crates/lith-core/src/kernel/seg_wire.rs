//! SPSC slots reserve one cache line for state. Only the private snapshot is
//! parsed. The caller supplies the schema, never the shared directory.
use super::{Result, SharedBytes};
use crate::sab::{slot::{self, CONTROL, FREE, READING, READY, WRITING}, SectionKind};
use super::shared_bytes::invalid;


fn word(bytes: &[u8], at: usize) -> Result<usize> {
    let raw = bytes.get(at..at + 4).ok_or_else(invalid)?;
    Ok(u32::from_le_bytes(raw.try_into().unwrap()) as usize)
}

/// SegWire uses the section-wire.ts header, with section count at byte 24.
fn verify(bytes: &[u8], magic: u32, version: u32, schema: &[(u32, SectionKind)]) -> Result<()> {
    if word(bytes, 0)? != magic as usize || word(bytes, 4)? != version as usize || word(bytes, 24)? != schema.len() {
        return Err(invalid());
    }
    let mut end = schema.len().checked_mul(16).and_then(|n| n.checked_add(32)).ok_or_else(invalid)?;
    if end > bytes.len() { return Err(invalid()); }
    let mut prev = 0;
    for (i, (id, kind)) in schema.iter().enumerate() {
        let dir = 32 + i * 16;
        let count = word(bytes, dir + 4)?;
        let start = word(bytes, dir + 8)?;
        let len = word(bytes, dir + 12)?;
        if *id <= prev || word(bytes, dir)? != *id as usize || start % 8 != 0 || start < end {
            return Err(invalid());
        }
        prev = *id;
        end = start.checked_add(len).ok_or_else(invalid)?;
        let data = bytes.get(start..end).ok_or_else(invalid)?;
        match kind {
            SectionKind::Fixed(stride) => {
                if *stride == 0 || count > len / stride { return Err(invalid()); }
            }
            SectionKind::Offsets => {
                if count >= len / 4 || word(data, 0)? != 0 { return Err(invalid()); }
                let mut last = 0;
                for j in 1..=count {
                    let next = word(data, j * 4)?;
                    if next < last { return Err(invalid()); }
                    last = next;
                }
                if last != len - (count + 1) * 4 { return Err(invalid()); }
            }
        }
    }
    Ok(())
}

impl SharedBytes {
    fn claim_slot(&self, base: usize, len: usize, old: u32, new: u32) -> Result<()> {
        if base > self.len() || self.len() - base < CONTROL || len > self.len() - base - CONTROL {
            return Err(invalid());
        }
        if slot::claim(self, base, old, new)? { Ok(()) } else { Err(invalid()) }
    }

    pub fn publish_segment(&self, base: usize, bytes: &[u8]) -> Result<()> {
        self.claim_slot(base, bytes.len(), FREE, WRITING)?;
        self.write_atomic_bytes(base + CONTROL, bytes)?;
        Ok(slot::hand_over(self, base, READY)?)
    }

    /// The slot's fixed payload length and layout are agreed out of band.
    /// `len` is only the slot capacity; the packet's own `total_bytes` (header
    /// byte 28) decides how much is read.
    pub fn snapshot_segment(&self, base: usize, len: usize, magic: u32, version: u32,
        schema: &[(u32, SectionKind)]) -> Result<Vec<u8>> {
        self.consume_segment(base, len, magic, version, schema, false)
    }

    /// As snapshot_segment, but clear the consumed bytes before releasing the
    /// slot: exactly `total_bytes` for a valid packet, the whole slot capacity
    /// when validation fails (so no invalid directory or tail survives).
    pub fn snapshot_segment_scrubbed(&self, base: usize, len: usize, magic: u32, version: u32,
        schema: &[(u32, SectionKind)]) -> Result<Vec<u8>> {
        self.consume_segment(base, len, magic, version, schema, true)
    }

    /// Snapshot the fixed header, validate it and `header_len <= total_bytes <=
    /// len`, then allocate and read only `total_bytes`. Cost is O(total_bytes).
    fn consume_segment(&self, base: usize, len: usize, magic: u32, version: u32,
        schema: &[(u32, SectionKind)], scrub: bool) -> Result<Vec<u8>> {
        self.claim_slot(base, len, READY, READING)?;
        let mut cleared = len;
        let result = self.read_packet(base + CONTROL, len, magic, version, schema).inspect(|bytes| {
            cleared = bytes.len();
        });
        if scrub {
            const ZERO: [u8; 4096] = [0; 4096];
            for offset in (0..cleared).step_by(ZERO.len()) {
                self.write_atomic_bytes(base + CONTROL + offset, &ZERO[..ZERO.len().min(cleared - offset)])?;
                touched(ZERO.len().min(cleared - offset));
            }
        }
        slot::hand_over(self, base, FREE)?;
        result
    }

    fn read_packet(&self, at: usize, len: usize, magic: u32, version: u32,
        schema: &[(u32, SectionKind)]) -> Result<Vec<u8>> {
        const MAX_HEADER: usize = 32 + 16 * 16;
        let header_len = schema.len().checked_mul(16).and_then(|n| n.checked_add(32)).ok_or_else(invalid)?;
        if header_len > MAX_HEADER || header_len > len { return Err(invalid()); }
        let mut header = [0u8; MAX_HEADER];
        self.read_snapshot(at, &mut header[..header_len])?;
        touched(header_len);
        if word(&header, 0)? != magic as usize || word(&header, 4)? != version as usize
            || word(&header, 24)? != schema.len() { return Err(invalid()); }
        let total = word(&header, 28)?;
        if total < header_len || total > len { return Err(invalid()); }
        let mut bytes = vec![0; total];
        bytes[..header_len].copy_from_slice(&header[..header_len]);
        self.read_snapshot(at + header_len, &mut bytes[header_len..])?;
        touched(total - header_len);
        verify(&bytes, magic, version, schema)?;
        Ok(bytes)
    }
}

// Test probe: compiled only with the `test-probes` feature, so production has no counter code.
#[cfg(feature = "test-probes")]
thread_local!(static TOUCHED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) });
#[cfg(feature = "test-probes")]
fn touched(n: usize) { TOUCHED.with(|t| t.set(t.get() + n)); }
#[cfg(not(feature = "test-probes"))]
#[inline(always)]
fn touched(_n: usize) {}
/// Bytes this thread's segment consumes have atomically read or cleared since the last call.
#[cfg(feature = "test-probes")]
#[doc(hidden)]
pub fn seg_wire_touched_take() -> usize { TOUCHED.with(|t| t.replace(0)) }
