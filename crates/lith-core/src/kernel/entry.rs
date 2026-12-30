//! Generated entry boundary. Macros supply safe conversion/call closures; all
//! raw pointer validation and unwinding containment stay inside lith-core.
use super::*;
#[doc(hidden)]
pub use lith_abi as raw;
/// # Safety
/// The isolate is current; args are live Values in it, out is writable. The
/// compiler roots arguments for the call (a stack array the conservative scan
/// sees until the entry returns) and checks the returned status. Arguments are
/// therefore borrowed, not pinned: see [`Args`].
pub unsafe fn invoke<R: ValueCodec>(
    iso: *mut abi::Isolate,
    args: *const abi::Value,
    argc: u32,
    out: *mut abi::Value,
    expected: usize,
    f: impl for<'h> FnOnce(&mut Scope<'h>, Args<'h>) -> Result<R>,
) -> Status {
    if iso.is_null() || out.is_null() || argc as usize != expected || (argc > 0 && args.is_null()) {
        return abi::STATUS_INVALID_ARGUMENT;
    }
    if unsafe { abi::lithrt_isolate_current() } != iso {
        return abi::STATUS_INVALID_ARGUMENT;
    }
    super::real::boundary(iso, out, |scope| {
        let args = if argc == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(args, argc as usize) }
        };
        let roots = Args { values: args.iter(), state: scope.state.clone() };
        let result = f(scope, roots)?;
        result.encode(scope)
    })
}
/// Expansion is intentionally defined in the unsafe kernel, not in user code.
#[doc(hidden)]
#[macro_export]
macro_rules! native_entry {
    ($name:ident, $symbol:literal, $argc:expr, $result:ty, $body:expr) => {
        #[doc(hidden)]
        #[allow(non_snake_case)]
        #[export_name = $symbol]
        pub unsafe extern "C" fn $name(
            iso: *mut $crate::kernel::entry::raw::Isolate,
            args: *const $crate::kernel::entry::raw::Value,
            argc: u32,
            out: *mut $crate::kernel::entry::raw::Value,
        ) -> $crate::kernel::Status {
            unsafe { $crate::kernel::entry::invoke::<$result>(iso, args, argc, out, $argc, $body) }
        }
    };
}
/// The `"abi": "scalar"` entry of a `#[lith::fast]` method: C registers, including
/// one rooted Value per borrowed byte slice. The first argument is the caller's failure flag; an instance entry then receives the class's data pointer
/// (`NativeObject` + `dataOffset`, computed by the compiler from the manifest's class row) and borrows the instance for
/// the call. `$body` evaluates to `Result<$ret>`.
///
/// Safety contract (the compiler's side, emit/runtime/m5-native-app.ts): `failed` is a writable byte the caller checks after the
/// call; `data` is the data area of a live instance of `$class` (the call's static type is the native class, as for a
/// native field read); a fast method neither re-enters TS nor allocates managed objects, so the object can neither be
/// collected nor reached by another borrow during the call. An `Err` or a panic leaves the isolate's pending exception
/// set and the flag at 1 ([`fast_failed`]); the result is then the type's default and is not read.
#[doc(hidden)]
#[macro_export]
macro_rules! native_fast_entry {
    // the static arm first: a `ty` fragment cannot back out of a parenthesised argument list
    ($(#[$attr:meta])* $name:ident, $symbol:literal, ($($arg:ident: $ty:ty),*) -> $ret:ty $body:block) => {
        $(#[$attr])*
        #[doc(hidden)]
        #[allow(non_snake_case)]
        #[export_name = $symbol]
        pub unsafe extern "C" fn $name(failed: *mut u8, $($arg: $ty),*) -> $ret {
            let result = ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(|| -> $crate::kernel::Result<$ret> { $body }));
            match result {
                Ok(Ok(value)) => value,
                other => unsafe { $crate::kernel::entry::fast_failed(failed, other) },
            }
        }
    };
    ($(#[$attr:meta])* $name:ident, $symbol:literal, $class:ty, |$this:ident| ($($arg:ident: $ty:ty),*) -> $ret:ty $body:block) => {
        $(#[$attr])*
        #[doc(hidden)]
        #[allow(non_snake_case)]
        #[export_name = $symbol]
        pub unsafe extern "C" fn $name(failed: *mut u8, data: ::core::ptr::NonNull<$class>, $($arg: $ty),*) -> $ret {
            let $this = unsafe { &mut *data.as_ptr() };
            let result = ::std::panic::catch_unwind(::std::panic::AssertUnwindSafe(|| -> $crate::kernel::Result<$ret> { $body }));
            match result {
                Ok(Ok(value)) => value,
                other => unsafe { $crate::kernel::entry::fast_failed(failed, other) },
            }
        }
    };
}
/// One register holding a live JS byte argument. Only the generated unsafe
/// entry receives this type. The safe callee borrows a slice for the call.
#[doc(hidden)]
#[repr(transparent)]
pub struct FastBytes(abi::Value, PhantomData<Rc<()>>);

impl FastBytes {
    #[inline(always)]
    pub fn slice(&self) -> Result<std::borrow::Cow<'_, [u8]>> {
        // SAFETY: fast entries run on the calling isolate with rooted arguments
        // and cannot reenter TS. bytes_window checks the brand, storage and bounds.
        unsafe {
            let heap = abi::lithrt_isolate_heap(abi::lithrt_isolate_current());
            let mut raw = [abi::VAL_UNDEFINED; 3];
            if !abi::lithrt_bytes_window(heap, self.0, 1, raw.as_mut_ptr()) {
                return Err(Error::Type { expected: "", actual: "Invalid or detached byte window".into() });
            }
            let length = raw[2].as_number() as usize;
            let bytes = &*ptr::<abi::BytesObject>(raw[0]).0.cast::<abi::BytesObject>();
            Ok(super::bytes::borrow_window(bytes, raw[1].as_number() as usize, length))
        }
    }
}

/// The failure path of a scalar entry. Raise the pending exception and set the caller's flag.
///
/// # Safety
/// The flag is writable and the thread owns the current isolate.
#[cold]
#[inline(never)]
pub unsafe fn fast_failed<T: Default>(failed: *mut u8, outcome: std::thread::Result<Result<T>>) -> T {
    let error = match outcome {
        Ok(Ok(value)) => return value,
        Ok(Err(error)) => error,
        Err(_) => Error::Message("Rust panic at lith boundary".into()),
    };
    unsafe {
        let _ = super::real::raise(abi::lithrt_isolate_current(), error);
        failed.write(1);
    }
    T::default()
}
#[doc(hidden)]
#[macro_export]
macro_rules! native_manifest {
    ($elf:literal, $macho:literal, $coff:literal $(, $arg:ident = $value:expr)* $(,)?) => {
        #[cfg(not(any(target_os = "macos", target_os = "ios", windows)))]
        ::core::arch::global_asm!($elf $(, $arg = const $value)*);
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        ::core::arch::global_asm!($macho $(, $arg = const $value)*);
        #[cfg(windows)]
        ::core::arch::global_asm!($coff $(, $arg = const $value)*);
    };
}
