//! Byte windows for native entries. The compiler checks the std brand and
//! passes the token, offset and element count from lithrt_bytes_window.
//! Synchronous exports borrow private storage under a guard. Shared reads
//! use atomic snapshots. Ordinary byte results are Uint8Array views, while
//! OwnedBytes record fields expose the backing ArrayBuffer directly.
use super::*;
use std::borrow::Cow;

/// SAFETY: the caller bounds-checks the range, roots the storage and excludes
/// isolate reentry for the borrow. Shared blocks can still have other writers,
/// so never expose their storage as an immutable Rust slice.
#[inline]
pub(super) unsafe fn borrow_window(bytes: &abi::BytesObject, offset: usize, len: usize) -> Cow<'_, [u8]> {
    if len == 0 { return Cow::Borrowed(&[]); }
    let data = unsafe { bytes.data.add(offset) };
    if matches!(bytes.source, abi::BytesSource::Shared(_)) {
        let mut out = vec![0; len];
        unsafe { super::shared_bytes::snapshot(bytes.data, bytes.length, offset, &mut out) };
        Cow::Owned(out)
    } else {
        Cow::Borrowed(unsafe { std::slice::from_raw_parts(data, len) })
    }
}

// Isolate execution and detached heaps are thread-affine. A fresh CallContext
// can create another HeapState, so neither Rc identity nor view identity works.
// Shared storage is accessed atomically even when no local borrow exists.
struct Borrow {
    heap: *mut abi::Heap,
    backing: *mut u8,
    write: bool,
}
thread_local! {
    static ACTIVE: std::cell::RefCell<Vec<Borrow>> = const { std::cell::RefCell::new(Vec::new()) };
}
fn conflict() -> Error {
    Error::Type { expected: "available byte storage", actual: "conflicting synchronous borrow".into() }
}
pub(super) fn allow_reentry(heap: *mut abi::Heap) -> Result<()> {
    ACTIVE.with_borrow(|active| {
        if active.iter().any(|b| b.heap == heap) { Err(conflict()) } else { Ok(()) }
    })
}
fn backing(data: *mut u8, object: *mut abi::BytesObject) -> *mut u8 {
    if data.is_null() { object.cast() } else { data }
}
pub(super) fn check_access(data: *mut u8, object: *mut abi::BytesObject, write: bool) -> Result<()> {
    ACTIVE.with_borrow(|active| {
        if active.iter().any(|b| b.backing == backing(data, object) && (write || b.write)) {
            Err(conflict())
        } else {
            Ok(())
        }
    })
}
struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        ACTIVE.with_borrow_mut(|active| { active.pop(); });
    }
}

impl Managed<'_, Bytes> {
    fn borrow_window<R>(&self, scope: &Scope<'_>, offset: usize, len: usize, write: bool,
        f: impl FnOnce(*mut u8, usize, bool) -> Result<R>) -> Result<R> {
        let heap = scope.check_identity(self)?;
        let (data, size) = self.window(offset, len, write)?;
        let object = ptr::<abi::BytesObject>(self.root.value).0.cast::<abi::BytesObject>();
        // Entry arguments may be Local. Hold an explicit counted root until
        // after Guard releases the borrow, including on unwind.
        let _root = scope.wrap::<Bytes>(self.root.value);
        let backing = backing(unsafe { (*object).data }, object);
        ACTIVE.with_borrow_mut(|active| active.push(Borrow { heap, backing, write }));
        let _guard = Guard;
        f(data, size, self.shared())
    }

    pub(super) fn read_window<R>(&self, scope: &Scope<'_>, offset: usize, len: usize,
        f: impl FnOnce(&[u8]) -> R) -> Result<R> {
        self.borrow_window(scope, offset, len, false, |data, size, shared| {
            if shared {
                let mut snapshot = vec![0; len];
                unsafe { super::shared_bytes::snapshot(data, size, offset, &mut snapshot) };
                return Ok(f(&snapshot));
            }
            // SAFETY: checked, rooted, no JS reentry or conflicting access;
            // the callback's result cannot borrow its argument.
            Ok(f(if len == 0 { &[] } else { unsafe { std::slice::from_raw_parts(data.add(offset), len) } }))
        })
    }

    pub(super) fn write_window(&self, scope: &Scope<'_>, offset: usize, len: usize,
        f: impl FnOnce(&mut [u8]) -> Result<usize>) -> Result<usize> {
        self.borrow_window(scope, offset, len, true, |data, size, shared| {
            let mut scratch;
            let target = if shared {
                scratch = vec![0; len];
                scratch.as_mut_slice()
            } else if len == 0 {
                &mut []
            } else {
                // SAFETY: exclusive access to the rooted, writable private window.
                unsafe { std::slice::from_raw_parts_mut(data.add(offset), len) }
            };
            let n = f(target)?;
            let prefix = target.get(..n).ok_or(Error::Status(abi::STATUS_INVALID_ARGUMENT))?;
            if shared {
                // Only the successful prefix belongs to this writer.
                unsafe { super::shared_bytes::publish(data, size, offset, prefix) };
            }
            Ok(n)
        })
    }
}

/// A decoded byte argument: the backing Bytes and the window the TS value named.
/// No data pointer is kept; [`BytesArg::slice`] reloads it and rechecks bounds.
pub struct BytesArg<'h> {
    bytes: Managed<'h, Bytes>,
    offset: usize,
    length: usize,
    snapshot: std::cell::OnceCell<Vec<u8>>,
}
impl<'h> BytesArg<'h> {
    /// Accepts a runtime Bytes, a std `ArrayBuffer` or a std typed array (any
    /// byteOffset/length window of its buffer).
    pub fn decode(value: Managed<'h, Any>) -> Result<Self> {
        if let Ok(bytes) = value.downcast::<Bytes>() {
            let length = bytes.len()?;
            return Ok(Self { bytes, offset: 0, length, snapshot: Default::default() });
        }
        let name = super::view::class_name(&value)?;
        if name == "ArrayBuffer" || name == "Uint8Array" {
            return Self::window(value, 1);
        }
        Err(Error::Type {
            expected: "ArrayBuffer | Uint8Array",
            actual: if name.is_empty() { "non-byte value".into() } else { name },
        })
    }
    pub(super) fn window(value: Managed<'h, Any>, width: usize) -> Result<Self> {
        let scope = value.decode_scope();
        let heap = scope.state.heap()?;
        let mut raw = [abi::VAL_UNDEFINED; 3];
        // SAFETY: value roots the view through this call. The runtime writes three
        // borrowed Values on success. Pin the backing token before dropping value.
        if !unsafe { abi::lithrt_bytes_window(heap, value.root.value, width as u32, raw.as_mut_ptr()) } {
            return Err(Error::Type { expected: "a live buffer or typed array", actual: "invalid byte window".into() });
        }
        Self::from_args(&mut raw.into_iter().map(|v| scope.wrap(v)), width)
    }
    /// An export argument as the native stub passes it: the runtime Bytes, the window's byte offset and its length in
    /// elements of `width` bytes, three Values taken from `values`. The window is checked against the storage here and
    /// again at every use.
    pub fn from_args(values: &mut impl Iterator<Item = Managed<'h, Any>>, width: usize) -> Result<Self> {
        let mut next = || values.next().ok_or(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        let bytes = next()?.downcast::<Bytes>()?;
        let offset = window_number(next()?)?;
        let count = window_number(next()?)?;
        let length = count.checked_mul(width).ok_or(Error::Status(abi::STATUS_INVALID_ARGUMENT))?;
        match offset.checked_add(length) {
            Some(end) if end <= bytes.len()? && width != 0 && offset % width == 0 => Ok(Self { bytes, offset, length, snapshot: Default::default() }),
            _ => Err(Error::Status(abi::STATUS_INVALID_ARGUMENT)),
        }
    }
    pub fn len(&self) -> usize {
        self.length
    }
    pub fn is_empty(&self) -> bool {
        self.length == 0
    }
    /// The backing Bytes when the window is the whole buffer (shared, not copied).
    pub fn into_whole(self) -> Result<Managed<'h, Bytes>> {
        if self.offset == 0 && self.length == self.bytes.len()? {
            Ok(self.bytes)
        } else {
            Err(Error::Type {
                expected: "a whole ArrayBuffer (use &[u8], Vec<u8> or View<u8> for a sub-view)",
                actual: "Uint8Array sub-view".into(),
            })
        }
    }
    pub fn with_read<R>(&self, scope: &Scope<'_>, f: impl FnOnce(&[u8]) -> R) -> Result<R> {
        self.bytes.read_window(scope, self.offset, self.length, f)
    }
    /// Fill a prefix and return its length. Shared windows receive private
    /// scratch space and publish only that prefix on success.
    pub fn with_write(&self, scope: &Scope<'_>, f: impl FnOnce(&mut [u8]) -> Result<usize>) -> Result<usize> {
        self.bytes.write_window(scope, self.offset, self.length, f)
    }
    /// One block copy of the window.
    pub fn to_vec(&self) -> Result<Vec<u8>> {
        let mut out = vec![0; self.length];
        self.bytes.read(self.offset, &mut out)?;
        Ok(out)
    }
    /// A scope can be recreated during a call. Keep the slice on this argument,
    /// independent of the storage even if a nested call writes or detaches it.
    /// Repeated borrows of this argument see the same input snapshot.
    pub fn slice(&self, scope: &Scope<'_>) -> Result<&[u8]> {
        scope.check(&self.bytes)?;
        self.bytes.window(self.offset, self.length, false)?;
        if self.snapshot.get().is_none() {
            let _ = self.snapshot.set(self.to_vec()?);
        }
        Ok(self.snapshot.get().unwrap())
    }
    /// A stream may outlive both the argument and the isolate.
    pub fn snapshot(&self, scope: &Scope<'_>) -> Result<super::OwnedBytes> {
        scope.check(&self.bytes)?;
        Ok(super::OwnedBytes::from_vec(self.to_vec()?))
    }
    /// Detach the whole backing buffer: (storage, byteOffset, length) of the window.
    pub fn take_storage(&self, scope: &mut Scope<'_>) -> Result<(super::OwnedBytes, usize, usize)> {
        Ok((self.bytes.take_storage(scope)?, self.offset, self.length))
    }
    /// The backing Bytes object and the window `(byteOffset, length)`.
    pub fn parts(&self) -> (&Managed<'h, Bytes>, usize, usize) {
        (&self.bytes, self.offset, self.length)
    }
}

/// A non-negative integer of a window (the stub's offset / length Values).
fn window_number(value: Managed<'_, Any>) -> Result<usize> {
    let n = <f64 as ValueCodec>::decode(value)?;
    if n >= 0.0 && n <= isize::MAX as f64 && n.fract() == 0.0 {
        Ok(n as usize)
    } else {
        Err(Error::Status(abi::STATUS_INVALID_ARGUMENT))
    }
}

/// Synchronous exports and nested results share the native byte encoder.
#[doc(hidden)]
pub struct RawBytes<T>(pub T);
impl ValueCodec for RawBytes<Vec<u8>> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        uint8_array(scope, Bytes::from_vec(scope, self.0)?)
    }
    fn decode(_: Managed<'_, Any>) -> Result<Self> {
        Err(Error::Integration("RawBytes is a result only"))
    }
}
impl ValueCodec for RawBytes<Pinned<Bytes>> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        uint8_array(scope, self.0.get(scope)?)
    }
    fn decode(_: Managed<'_, Any>) -> Result<Self> {
        Err(Error::Integration("RawBytes is a result only"))
    }
}

/// Build the std object graph in the receiving isolate. Each intermediate
/// object remains pinned while allocating the next one.
pub(super) fn uint8_array<'h>(scope: &Scope<'h>, bytes: Managed<'h, Bytes>) -> Result<Managed<'h, Any>> {
    encode_bytes(scope, bytes, ByteResult::Uint8Array)
}

impl<'h> Managed<'h, Bytes> {
    pub(super) fn into_array_buffer(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        encode_bytes(scope, self, ByteResult::ArrayBuffer)
    }
}

pub(super) enum ByteResult { ArrayBuffer, SharedArrayBuffer, Uint8Array }

pub(super) fn encode_bytes<'h>(scope: &Scope<'h>, bytes: Managed<'h, Bytes>, result: ByteResult) -> Result<Managed<'h, Any>> {
    let len = i32::try_from(bytes.len()?).map_err(|_| Error::Message("Invalid typed array length".into()))?;
    let backing = std_slots(scope, b"std:BufferState")?;
    let buffer = std_slots(scope, match result {
        ByteResult::SharedArrayBuffer => b"std:SharedArrayBuffer",
        ByteResult::ArrayBuffer | ByteResult::Uint8Array => b"std:ArrayBuffer",
    })?;
    // SAFETY: these are fresh SlotObjects with the validated layouts above. Value
    // slots initially hold undefined, so initialization releases no old count.
    unsafe {
        edge(&backing, abi::STD_BUFFER_STATE_TOKEN_SLOT, bytes.root.value);
        edge(&buffer, abi::STD_BUFFER_STATE_SLOT, backing.root.value);
    }
    if !matches!(result, ByteResult::Uint8Array) { return Ok(buffer); }
    uint8_view(scope, &bytes, &buffer, 0, len)
}

/// A fresh std object of the native layout `name` (validated by the runtime: brand, slot count, storage kinds).
fn std_slots<'h>(scope: &Scope<'h>, name: &[u8]) -> Result<Managed<'h, Any>> {
    let heap = scope.state.heap()?;
    // SAFETY: native_type validates the brand, slot count and storage kinds on this heap.
    let id = unsafe { abi::lithrt_native_type(heap, name.as_ptr(), length(name.len())?) };
    if id.0 < abi::TYPE_FIRST_GENERATED.0 {
        return Err(Error::Integration("missing or incompatible std byte layout"));
    }
    scope.allocated(unsafe { abi::lithrt_slot_new(heap, id, 0) })
}
/// # Safety
/// The caller holds a live, validated std slot object for the entire access.
pub unsafe fn slot_data(value: abi::Value) -> *mut abi::Slot {
    unsafe { ptr::<abi::ObjectHeader>(value).0.add(1).cast() }
}

fn slots(obj: &Managed<'_, Any>) -> *mut abi::Slot {
    unsafe { slot_data(obj.root.value) }
}
/// # Safety
/// `obj` is a fresh SlotObject whose value slot `index` still holds its initial undefined.
unsafe fn edge(obj: &Managed<'_, Any>, index: usize, value: abi::Value) {
    unsafe {
        abi::lithrt_gc_retain(value);
        slots(obj).add(index).write(abi::Slot { value });
    }
}

// TypedArrayState and view fields shared with the Node-API reader.
pub const VIEW_STATE: usize = 2;
pub const STATE_BUFFER: usize = 1;
pub const STATE_KIND: usize = 5;

/// A std Uint8Array over bytes `start .. start + count` of `buffer` (an ArrayBuffer whose storage is `bytes`); the
/// caller has checked the window against the storage.
pub(super) fn uint8_view<'h>(scope: &Scope<'h>, bytes: &Managed<'h, Bytes>, buffer: &Managed<'h, Any>, start: i32, count: i32) -> Result<Managed<'h, Any>> {
    let state = std_slots(scope, b"std:TypedArrayState")?;
    let view = std_slots(scope, b"std:Uint8Array")?;
    // SAFETY: fresh SlotObjects with the validated layouts (std_slots).
    unsafe {
        // TypedArrayState: buffer, token, start, count, kind (Uint8).
        edge(&state, STATE_BUFFER, buffer.root.value);
        edge(&state, 2, bytes.root.value);
        (*slots(&state).add(3)).number = f64::from(start);
        (*slots(&state).add(4)).number = f64::from(count);
        (*slots(&state).add(STATE_KIND)).number = 0.;
        edge(&view, abi::STD_TYPED_ARRAY_BUFFER_SLOT, bytes.root.value);
        edge(&view, VIEW_STATE, state.root.value);
        (*slots(&view).add(abi::STD_TYPED_ARRAY_OFFSET_SLOT)).int32 = start;
        (*slots(&view).add(abi::STD_TYPED_ARRAY_LENGTH_SLOT)).int32 = count;
    }
    Ok(view)
}
