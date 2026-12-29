//! Shared storage has no heap affinity. Only the managed shell belongs to a Scope.
use super::*;
use crate::shared_memory;
// kernel/{mod,bytes}.rs copy managed shared views through the same contract.
pub(super) use crate::shared_memory::{read as snapshot, write as publish};
use std::sync::atomic::{AtomicU32, Ordering};

/// A fixed-size shared block. No slice or pointer into the block escapes.
pub struct SharedBytes {
    block: abi::SharedBlockHandle,
    data: *mut u8,
    len: usize,
}

// SAFETY: the Arc keeps the allocation stable, all accesses are atomic and
// neither retain nor release reads the creating heap.
unsafe impl Send for SharedBytes {}
unsafe impl Sync for SharedBytes {}

impl Clone for SharedBytes {
    fn clone(&self) -> Self {
        let block = unsafe { abi::lithrt_shared_retain(self.block.borrowed()) };
        Self { block, data: self.data, len: self.len }
    }
}
impl Drop for SharedBytes {
    fn drop(&mut self) {
        let block = std::mem::replace(&mut self.block, abi::SharedBlockHandle(std::ptr::null()));
        unsafe { abi::lithrt_shared_release(block) }
    }
}

pub(super) fn invalid() -> Error {
    Error::Status(abi::STATUS_INVALID_ARGUMENT)
}

impl SharedBytes {
    pub fn new(len: usize) -> Result<Self> {
        if len > i32::MAX as usize { return Err(invalid()); }
        let mut data = std::ptr::null_mut();
        let block = unsafe { abi::lithrt_shared_new(len, &mut data) };
        if block.0.is_null() { return Err(Error::Status(abi::STATUS_OUT_OF_MEMORY)); }
        Ok(Self { block, data, len })
    }
    pub fn len(&self) -> usize { self.len }
    pub fn is_empty(&self) -> bool { self.len == 0 }

    fn window(&self, offset: usize, n: usize) -> Result<*mut u8> {
        if offset > self.len || n > self.len - offset { return Err(invalid()); }
        Ok(self.data.wrapping_add(offset))
    }
    fn word(&self, offset: usize) -> Result<&AtomicU32> {
        if !offset.is_multiple_of(4) { return Err(invalid()); }
        // SAFETY: the base is 64-byte aligned and self keeps the block live.
        Ok(unsafe { AtomicU32::from_ptr(self.window(offset, 4)?.cast()) })
    }
    pub fn atomic_load_u32(&self, offset: usize, order: Ordering) -> Result<u32> {
        if matches!(order, Ordering::Release | Ordering::AcqRel) { return Err(invalid()); }
        Ok(self.word(offset)?.load(order))
    }
    pub fn atomic_store_u32(&self, offset: usize, value: u32, order: Ordering) -> Result<()> {
        if matches!(order, Ordering::Acquire | Ordering::AcqRel) { return Err(invalid()); }
        self.word(offset)?.store(value, order);
        Ok(())
    }
    pub fn atomic_cas_u32(&self, offset: usize, current: u32, new: u32, success: Ordering, failure: Ordering)
        -> Result<std::result::Result<u32, u32>>
    {
        if matches!(failure, Ordering::Release | Ordering::AcqRel) { return Err(invalid()); }
        Ok(self.word(offset)?.compare_exchange(current, new, success, failure))
    }

    /// Atomic per aligned word, then per trailing byte (`shared_memory`). The whole snapshot can tear.
    pub fn read_snapshot(&self, offset: usize, out: &mut [u8]) -> Result<()> {
        self.window(offset, out.len())?;
        // SAFETY: the window is checked, the block is 64-byte aligned and self keeps it live.
        unsafe { shared_memory::read(self.data, self.len, offset, out) };
        Ok(())
    }
    pub fn write_atomic_bytes(&self, offset: usize, src: &[u8]) -> Result<()> {
        self.window(offset, src.len())?;
        // SAFETY: as read_snapshot.
        unsafe { shared_memory::write(self.data, self.len, offset, src) };
        Ok(())
    }
    pub fn read_pod_atomic<T: bytemuck::Pod>(&self, offset: usize, out: &mut [T]) -> Result<()> {
        self.read_snapshot(offset, bytemuck::cast_slice_mut(out))
    }
    pub fn write_pod_atomic<T: bytemuck::NoUninit>(&self, offset: usize, src: &[T]) -> Result<()> {
        self.write_atomic_bytes(offset, bytemuck::cast_slice(src))
    }
}

impl ValueCodec for SharedBytes {
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        let heap = value.root.state.heap()?;
        let mut data = std::ptr::null_mut();
        let mut len = 0;
        let block = unsafe { abi::lithrt_shared_acquire(heap, value.root.value, &mut data, &mut len) };
        if block.0.is_null() {
            return Err(Error::Type { expected: "SharedArrayBuffer", actual: "invalid shared buffer".into() });
        }
        Ok(Self { block, data, len })
    }

    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        let heap = scope.state.heap()?;
        let object = unsafe { abi::lithrt_bytes_from_shared(heap, self.block.borrowed(), abi::BIRTH_REGISTER_ZCT) };
        // Like ArrayBuffer, the shared shell holds a BufferState pointing to the pinned token.
        let bytes = scope.allocated::<Bytes, _>(object)?;
        bytes::encode_bytes(scope, bytes, bytes::ByteResult::SharedArrayBuffer)
    }
}

impl From<crate::sab::Invalid> for Error {
    fn from(_: crate::sab::Invalid) -> Self { invalid() }
}

impl crate::sab::Words for SharedBytes {
    fn load(&self, offset: usize, order: Ordering) -> crate::sab::Result<u32> {
        self.atomic_load_u32(offset, order).map_err(|_| crate::sab::Invalid)
    }
    fn store(&self, offset: usize, value: u32, order: Ordering) -> crate::sab::Result<()> {
        self.atomic_store_u32(offset, value, order).map_err(|_| crate::sab::Invalid)
    }
    fn exchange(&self, offset: usize, current: u32, new: u32, success: Ordering, failure: Ordering)
        -> crate::sab::Result<std::result::Result<u32, u32>> {
        self.atomic_cas_u32(offset, current, new, success, failure).map_err(|_| crate::sab::Invalid)
    }
}
