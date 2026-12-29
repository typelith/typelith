//! Typed arrays use the validated ABI window. No data pointer survives a call.
use super::*;
mod sealed {
    pub trait Element {}
}
/// Sealed to primitive numbers: every bit pattern is valid, no padding, and
/// `WIDTH == size_of::<Self>()` (checked below), so slices of them can be viewed
/// as their native-endian bytes for block copies.
pub trait ViewElement: sealed::Element + Copy + 'static {
    const NAME: &'static str;
    const WIDTH: usize;
    #[doc(hidden)]
    const ZERO: Self;
}
macro_rules! element {
    ($ty:ty, $name:literal, $width:literal) => {
        impl sealed::Element for $ty {}
        impl ViewElement for $ty {
            const NAME: &'static str = $name;
            const WIDTH: usize = $width;
            const ZERO: Self = 0 as $ty;
        }
    };
}
element!(i8, "Int8Array", 1);
element!(u8, "Uint8Array", 1);
element!(i16, "Int16Array", 2);
element!(u16, "Uint16Array", 2);
element!(i32, "Int32Array", 4);
element!(u32, "Uint32Array", 4);
element!(f32, "Float32Array", 4);
element!(f64, "Float64Array", 8);

fn as_bytes<T: ViewElement>(values: &[T]) -> &[u8] {
    const { assert!(core::mem::size_of::<T>() == T::WIDTH) };
    // SAFETY: T is a sealed primitive number (see ViewElement): no padding, so
    // its storage is `len * WIDTH` initialized bytes; u8 has alignment 1.
    unsafe { std::slice::from_raw_parts(values.as_ptr().cast::<u8>(), std::mem::size_of_val(values)) }
}
fn as_bytes_mut<T: ViewElement>(values: &mut [T]) -> &mut [u8] {
    const { assert!(core::mem::size_of::<T>() == T::WIDTH) };
    // SAFETY: as `as_bytes`; additionally any byte pattern is a valid T, so
    // writing arbitrary bytes through the view cannot create an invalid value.
    unsafe { std::slice::from_raw_parts_mut(values.as_mut_ptr().cast::<u8>(), std::mem::size_of_val(values)) }
}

/// A typed-array argument: the backing Bytes and the window (byte offset, element count). No data pointer is kept; every
/// use re-checks the window against the storage (detaching or shrinking makes it an error, never an out-of-bounds read).
pub struct View<T: ViewElement> {
    bytes: Pinned<Bytes>,
    offset: usize,
    count: usize,
    element: PhantomData<T>,
}
pub struct ViewMut<T: ViewElement>(View<T>);
impl<T: ViewElement> View<T> {
    /// An export argument as the native stub passes it: Bytes, byte offset, element count; the compiler
    /// has checked the declared element type, the stub read the window through the runtime's branded slots.
    pub fn from_args<'h>(values: &mut impl Iterator<Item = Managed<'h, Any>>) -> Result<Self> {
        let arg = BytesArg::from_args(values, T::WIDTH)?;
        let (bytes, offset, length) = arg.parts();
        Ok(Self { bytes: bytes.pin()?, offset, count: length / T::WIDTH, element: PhantomData })
    }
}
impl<T: ViewElement> ViewMut<T> {
    pub fn from_args<'h>(values: &mut impl Iterator<Item = Managed<'h, Any>>) -> Result<Self> {
        Ok(Self(View::from_args(values)?))
    }
}
impl<T: ViewElement> ValueCodec for View<T> {
    fn encode<'h>(self, _: &Scope<'h>) -> Result<Managed<'h, Any>> {
        Err(Error::Integration("a View is an argument only"))
    }
    /// A typed array reaching Rust without a native stub: validate its element type and window.
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        let name = class_name(&value)?;
        if name != T::NAME {
            return Err(Error::Type {
                expected: T::NAME,
                actual: name,
            });
        }
        let arg = BytesArg::window(value, T::WIDTH)?;
        let (bytes, offset, length) = arg.parts();
        Ok(Self { bytes: bytes.pin()?, offset, count: length / T::WIDTH, element: PhantomData })
    }
}
/// The reflected class name of a heap value ("" for immediates and unnamed types).
/// Exact names keep subclasses (whose getters could run arbitrary TS) out.
pub(super) fn class_name(value: &Managed<'_, Any>) -> Result<std::string::String> {
    value.root.state.heap()?;
    if !value.root.value.is_heap_ref() {
        return Ok(std::string::String::new());
    }
    let raw = unsafe { abi::lithrt_reflect_class_name(value.root.state.iso, value.root.value) };
    if raw.0.is_null() {
        return Ok(std::string::String::new());
    }
    let scope = Scope {
        state: value.root.state.clone(),
        _context: PhantomData,
    };
    Ok(scope.wrap::<String>(raw.value()).to_str()?.into_owned())
}
impl<T: ViewElement> ValueCodec for ViewMut<T> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        self.0.encode(scope)
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        Ok(Self(View::decode(value)?))
    }
}
impl<T: ViewElement> View<T> {
    fn window<'h>(&self, scope: &Scope<'h>) -> Result<(Managed<'h, Bytes>, usize, usize)> {
        let bytes = self.bytes.get(scope)?;
        match self.count.checked_mul(T::WIDTH).and_then(|n| self.offset.checked_add(n)) {
            Some(end) if end <= bytes.len()? => Ok((bytes, self.offset, self.count)),
            _ => Err(Error::Status(abi::STATUS_INVALID_ARGUMENT)),
        }
    }
    /// Borrow aligned private storage directly. The backing allocation can
    /// also come from an external byte owner with no alignment guarantee.
    pub fn with_read<R>(&self, scope: &Scope<'_>, f: impl FnOnce(&[T]) -> R) -> Result<R> {
        let (bytes, offset, count) = self.window(scope)?;
        bytes.read_window(scope, offset, count * T::WIDTH, |data| {
            if data.is_empty() { return f(&[]); }
            let ptr = data.as_ptr().cast::<T>();
            if ptr.is_aligned() {
                // SAFETY: ViewElement is sealed, with no invalid bit patterns.
                // The backing read guard covers exactly count elements.
                f(unsafe { std::slice::from_raw_parts(ptr, count) })
            } else {
                let mut aligned = vec![T::ZERO; count];
                as_bytes_mut(&mut aligned).copy_from_slice(data);
                f(&aligned)
            }
        })
    }
    /// One block copy of the window straight into the result (native endian, as
    /// the TypedArray stores it); no per-element decode.
    pub fn to_vec(&self, scope: &mut Scope<'_>) -> Result<Vec<T>> {
        let (buffer, offset, length) = self.window(scope)?;
        let mut out = vec![T::ZERO; length];
        buffer.read(offset, as_bytes_mut(&mut out))?;
        Ok(out)
    }
}
impl<T: ViewElement> ViewMut<T> {
    pub fn len(&self, scope: &mut Scope<'_>) -> Result<usize> {
        Ok(self.0.window(scope)?.2)
    }
    pub fn to_vec(&self, scope: &mut Scope<'_>) -> Result<Vec<T>> {
        self.0.to_vec(scope)
    }
    /// Writes the whole window in one block from the values' native bytes.
    pub fn copy_from(&self, scope: &mut Scope<'_>, values: &[T]) -> Result<()> {
        let (buffer, offset, length) = self.0.window(scope)?;
        if values.len() != length {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        let data = as_bytes(values);
        if buffer.shared() {
            // The caller already owns the full replacement. Publish directly.
            return buffer.write(scope, offset, data);
        }
        buffer.write_window(scope, offset, data.len(), |out| {
            out.copy_from_slice(data);
            Ok(out.len())
        })?;
        Ok(())
    }
}

impl ViewMut<u8> {
    pub fn with_write(&self, scope: &Scope<'_>, f: impl FnOnce(&mut [u8]) -> Result<usize>) -> Result<usize> {
        let (bytes, offset, count) = self.0.window(scope)?;
        bytes.write_window(scope, offset, count, f)
    }
}
