//! Record carriers are managed Values, never Rust container layouts. Keep
//! counted roots during construction. Successful publication transfers them
//! to the caller's scanned stack until M4 installs the object's counts.
use super::*;

pub trait Record: Sized + Send + 'static {
    const SIZE: usize;
    fn write(self, out: &mut RecordOut<'_, '_>) -> Result<()>;
}
pub struct RecordOut<'a, 'h> {
    scope: &'a Scope<'h>,
    data: &'a mut [u8],
    roots: Vec<Managed<'h, Any>>,
}
impl<'a, 'h> RecordOut<'a, 'h> {
    pub fn store<const N: usize>(&mut self, offset: usize, value: [u8; N]) {
        self.data[offset..offset + N].copy_from_slice(&value);
    }
    pub fn integer(&self, value: i64) -> Result<[u8; 8]> {
        if value.unsigned_abs() >= 1 << 53 {
            return Err(Error::Message("record integer exceeds Number safe range".into()));
        }
        Ok(value.to_ne_bytes())
    }
    fn root(&mut self, value: Managed<'h, Any>) -> [u8; 8] {
        let bits = value.root.value.0.to_ne_bytes();
        self.roots.push(value);
        bits
    }
    pub fn string(&mut self, value: std::string::String) -> Result<[u8; 8]> {
        Ok(self.root(ValueCodec::encode(value, self.scope)?))
    }
    pub fn bytes(&mut self, value: OwnedBytes) -> Result<[u8; 8]> {
        Ok(self.root(Bytes::from_owned(self.scope, value)?.into_array_buffer(self.scope)?))
    }
}

/// # Safety
/// Same contract as entry::invoke. The caller supplies R::SIZE writable bytes.
pub unsafe fn invoke<R: Record>(
    iso: *mut abi::Isolate, args: *const abi::Value, argc: u32, out: *mut u8, expected: usize,
    f: impl for<'h> FnOnce(&mut Scope<'h>, Args<'h>) -> Result<R>,
) -> Status {
    if out.is_null() { return abi::STATUS_INVALID_ARGUMENT; }
    let mut ignored = abi::VAL_UNDEFINED;
    unsafe {
        let status = entry::invoke(iso, args, argc, &mut ignored, expected, |scope, args| {
            let result = f(scope, args)?;
            out.write_bytes(0, R::SIZE);
            let data = std::slice::from_raw_parts_mut(out, R::SIZE);
            result.write(&mut RecordOut { scope, data, roots: Vec::new() })
        });
        // A failed conversion (including panic) dropped all managed roots.
        // Do not keep any stale words in the conservatively scanned caller.
        if status != abi::STATUS_OK { out.write_bytes(0, R::SIZE); }
        status
    }
}

pub(super) fn project<'h, R: Record>(
    value: R, scope: &Scope<'h>, project: abi::NativeProjection,
) -> Result<Managed<'h, Any>> {
    // Receiver-local only. Aligned even for a record containing a single bool.
    let mut words = vec![0u64; R::SIZE.div_ceil(8)];
    let data = unsafe { std::slice::from_raw_parts_mut(words.as_mut_ptr().cast(), R::SIZE) };
    let mut out = RecordOut { scope, data, roots: Vec::new() };
    value.write(&mut out)?;
    let result = unsafe { project(scope.state.iso, out.data.as_ptr()) };
    if result == abi::VAL_EXCEPTION { return Err(scope.take_exception()); }
    Ok(scope.wrap(result))
}

#[doc(hidden)]
#[macro_export]
macro_rules! native_record_entry {
    ($name:ident, $symbol:literal, $argc:expr, $result:ty, $body:expr) => {
        #[doc(hidden)]
        #[allow(non_snake_case)]
        #[export_name = $symbol]
        pub unsafe extern "C" fn $name(
            iso: *mut $crate::kernel::entry::raw::Isolate,
            args: *const $crate::kernel::entry::raw::Value,
            argc: u32, out: *mut u8,
        ) -> $crate::kernel::Status {
            unsafe { $crate::kernel::record::invoke::<$result>(iso, args, argc, out, $argc, $body) }
        }
    };
}

/// Only generated synchronous entries can supply a program-local receiver.
pub struct Projection(abi::NativeProjection);
impl Projection {
    /// # Safety
    /// The receiver must match the declared record and remain live for the port.
    pub unsafe fn new(receiver: abi::NativeProjection) -> Self { Self(receiver) }
    pub fn port<T: Record>(self, function: Managed<'_, Any>) -> Result<Port<T>> {
        Port::decode_with(function, move |value, scope| project(value, scope, self.0))
    }
}

#[doc(hidden)]
#[macro_export]
macro_rules! native_record_port_entry {
    ($name:ident, $symbol:literal, $argc:expr, $result:ty, |$cb:ident| $body:expr) => {
        #[doc(hidden)]
        #[allow(non_snake_case)]
        #[export_name = $symbol]
        pub unsafe extern "C" fn $name(
            iso: *mut $crate::kernel::entry::raw::Isolate,
            args: *const $crate::kernel::entry::raw::Value,
            argc: u32, out: *mut $crate::kernel::entry::raw::Value,
            project: $crate::kernel::entry::raw::NativeProjection,
        ) -> $crate::kernel::Status {
            let $cb = unsafe { $crate::kernel::record::Projection::new(project) };
            unsafe { $crate::kernel::entry::invoke::<$result>(iso, args, argc, out, $argc, $body) }
        }
    };
}
