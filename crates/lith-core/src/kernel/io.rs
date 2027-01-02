//! Stream payloads own their storage independently of the sending isolate.
use super::*;

/// Unique, initialized storage. Immutable shared frames must copy their visible window.
pub struct OwnedBytes(abi::ExternalBytes);
// SAFETY: the block is exclusively owned (no managed object refers to it any more)
// and its release callback is thread-agnostic (the runtime allocator or a Box<Vec>).
unsafe impl Send for OwnedBytes {}
impl OwnedBytes {
    /// Copy only the visible range. Frozen backing storage never enters the mutable ABI.
    pub fn copy_from_slice(data: &[u8]) -> Self {
        Self::from_vec(data.to_vec())
    }
    /// Exact-capacity external buffer whose release callback volatile-zeroes the bytes before freeing.
    pub fn copy_zeroizing(data: &[u8]) -> Self {
        Self(messaging::zeroizing_external_bytes(data))
    }
    pub fn from_vec(data: Vec<u8>) -> Self {
        // ExternalBytes carries a length but no spare-capacity field.
        Self(messaging::external_bytes(data.into_boxed_slice().into_vec()))
    }

    /// Foreign memory the runtime neither owns nor releases (lith:ffi's `toBuffer(pointer, length, false)`).
    ///
    /// # Safety
    /// `data` is valid for `length` reads and writes for as long as any view of the resulting Bytes is used.
    #[cfg(all(feature = "ffi", any(unix, windows)))]
    pub(super) unsafe fn foreign(data: *mut u8, length: usize) -> Self {
        let data = if length == 0 { std::ptr::null_mut() } else { data };
        Self(abi::ExternalBytes { data, length, owner: std::ptr::null_mut(), release: None })
    }
    pub fn len(&self) -> usize {
        self.0.length
    }
    pub fn is_empty(&self) -> bool {
        self.0.length == 0
    }
    pub fn as_slice(&self) -> &[u8] {
        if self.0.length == 0 {
            return &[];
        }
        // SAFETY: exclusively owned live block of `length` bytes.
        unsafe { std::slice::from_raw_parts(self.0.data, self.0.length) }
    }
    pub fn as_mut_slice(&mut self) -> &mut [u8] {
        if self.0.length == 0 {
            return &mut [];
        }
        // SAFETY: exclusively owned live block of `length` bytes.
        unsafe { std::slice::from_raw_parts_mut(self.0.data, self.0.length) }
    }
    /// The address of the first byte (zero-copy diagnostics and tests).
    pub fn address(&self) -> usize {
        self.0.data as usize
    }
    fn into_raw(self) -> abi::ExternalBytes {
        let raw = abi::ExternalBytes { data: self.0.data, length: self.0.length, owner: self.0.owner, release: self.0.release };
        std::mem::forget(self);
        raw
    }
}
impl Drop for OwnedBytes {
    fn drop(&mut self) {
        if let Some(release) = self.0.release {
            // SAFETY: the owner/release pair came from one detach and is released once.
            unsafe { release(self.0.owner) }
        }
    }
}

impl Bytes {
    /// A new Bytes adopting detached storage, without a copy.
    pub fn from_owned<'s>(scope: &Scope<'s>, storage: OwnedBytes) -> Result<Managed<'s, Self>> {
        let heap = scope.state.heap()?;
        // The runtime calls the release callback even if allocation fails.
        let object = unsafe { abi::lithrt_bytes_from_external(heap, storage.into_raw(), 0) };
        scope.allocated(object)
    }
}
impl Managed<'_, Bytes> {
    /// Detach the storage (ArrayBuffer transfer): the object becomes a detached,
    /// zero-length buffer and Rust owns the bytes. Inline (≤128 byte) storage is
    /// moved to a heap block; larger storage moves without a copy.
    pub fn take_storage(&self, scope: &mut Scope<'_>) -> Result<OwnedBytes> {
        let heap = scope.check(self)?;
        let mut out = abi::ExternalBytes { data: std::ptr::null_mut(), length: 0, owner: std::ptr::null_mut(), release: None };
        status(unsafe { abi::lithrt_bytes_detach(heap, ptr(self.root.value), &mut out) })?;
        Ok(OwnedBytes(out))
    }
    /// The address of the current storage (zero-copy diagnostics and tests; never dereferenced).
    #[doc(hidden)]
    pub fn storage_address(&self) -> Result<usize> {
        Ok(self.storage(false)?.0 as usize)
    }
}

impl<'h> Managed<'h, Any> {
    /// A scope over this value's isolate, for ValueCodec adapters that must open a
    /// port while decoding an argument (as Port's decode does).
    #[doc(hidden)]
    pub fn decode_scope(&self) -> Scope<'h> {
        Scope { state: self.root.state.clone(), _context: PhantomData }
    }
}

impl Scope<'_> {
    /// Flush this isolate's runtime stdout buffer before handing output to a child.
    pub fn flush_output(&self) -> Result<()> {
        self.state.heap()?;
        // SAFETY: the scope checked its live isolate on the owner thread above.
        status(unsafe { abi::lithrt_output_flush(self.state.iso) })
    }
}
