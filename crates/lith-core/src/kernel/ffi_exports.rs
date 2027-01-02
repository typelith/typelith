//! `lith:ffi`'s entries for std (packages/std/src/lith/ffi.ts): the library
//! handle (dlopen, the symbol table the compiler's static calls index, close, getSymbol), the callback slots std wraps in
//! `FfiCallback`, and toString / toBuffer. The calls themselves are compiled code (`emit/runtime/m5-ffi.ts`) around the
//! `lith_ffi_*` call scope of [`super::ffi`]. They live here, in the one unsafe seam, because
//! the reads of caller-named memory are `unsafe fn`s: lith:ffi is a sanctioned escape hatch, the
//! caller asserts the pointer validity that node:ffi also leaves to the user. The expansion is lith-macros'
//! `#[export]` with the crate path pointed here; the manifest rows are module `lith:internal:system`, symbols
//! `lithapp_lith_ffi_*`.
//!
//! 64-bit addresses cross as two 32-bit words (`low`, `high`, or `out[0]` low and `out[1]` high): a pointer is a
//! bigint, which does not cross as a number.
use super::ffi::{self, Library};
use super::ffi_scope;
use super::{Bytes, Opaque, Pinned, Result, Scope, ViewMut};

fn address(low: u32, high: u32) -> u64 {
    u64::from(low) | (u64::from(high) << 32)
}

fn words(bits: u64) -> [u32; 2] {
    [bits as u32, (bits >> 32) as u32]
}

/// dlopen(path): RTLD_LOCAL, or RTLD_GLOBAL when `global` (lith:ffi's `{ global: true }` option).
#[lith_macros::export_native(krate = crate::kernel::export_glue, package = "lith")]
fn ffi_open(scope: &mut Scope<'_>, path: String, global: bool) -> Result<Pinned<Opaque<Library>>> {
    Opaque::new(scope, Library::open(&path, global)?)?.pin()
}

/// Binds `names` in order: the compiler's static calls of this library use their positions as function indices.
#[lith_macros::export_native(krate = crate::kernel::export_glue, package = "lith")]
fn ffi_bind(scope: &mut Scope<'_>, library: &Opaque<Library>, names: Vec<String>) -> Result<()> {
    library.get_mut(scope)?.bind(&names)
}

/// Unloads the library (once no call of it is in flight); its functions throw from then on.
#[lith_macros::export_native(krate = crate::kernel::export_glue, package = "lith")]
fn ffi_close(scope: &mut Scope<'_>, library: &Opaque<Library>) -> Result<()> {
    library.get_mut(scope)?.close()
}

/// The address of `name` into `out` (two words).
#[lith_macros::export_native(krate = crate::kernel::export_glue, package = "lith")]
fn ffi_symbol(scope: &mut Scope<'_>, library: &Opaque<Library>, name: String, out: ViewMut<u32>) -> Result<()> {
    let bits = library.get_mut(scope)?.address(&name)?;
    out.copy_from(scope, &words(bits))
}

/// The C function pointer of callback `id` into `out` (two words).
#[lith_macros::export_native(krate = crate::kernel::export_glue, package = "lith")]
fn ffi_callback_pointer(scope: &mut Scope<'_>, id: f64, out: ViewMut<u32>) -> Result<()> {
    out.copy_from(scope, &words(ffi::callback_pointer(id)?))
}

/// Closes callback `id` (its slot is never reused).
#[lith_macros::export_native(krate = crate::kernel::export_glue, package = "lith")]
fn ffi_callback_close(id: f64) -> Result<()> {
    ffi_scope::callback_close(id)
}

/// The NUL-terminated UTF-8 string at the address (toString).
#[lith_macros::export_native(krate = crate::kernel::export_glue, package = "lith")]
fn ffi_read_string(low: u32, high: u32) -> Result<String> {
    // SAFETY: the TS caller asserts the address is a live NUL-terminated C string (node:ffi's toString contract).
    unsafe { ffi::read_c_string(address(low, high)) }
}

/// A copy of `length` bytes at the address (toBuffer with copy).
#[lith_macros::export_native(krate = crate::kernel::export_glue, package = "lith")]
fn ffi_read_bytes(low: u32, high: u32, length: f64) -> Result<Vec<u8>> {
    // SAFETY: the TS caller asserts `length` readable bytes at the address (node:ffi's toBuffer contract).
    unsafe { ffi::read_bytes(address(low, high), length as usize) }
}

/// The `length` bytes at the address as a live view of foreign memory (toBuffer with copy = false).
#[lith_macros::export_native(krate = crate::kernel::export_glue, package = "lith")]
fn ffi_view_bytes(scope: &mut Scope<'_>, low: u32, high: u32, length: f64) -> Result<Pinned<Bytes>> {
    // SAFETY: the TS caller asserts `length` readable and writable bytes at the address for as long as it uses the
    // view (node:ffi's toBuffer(pointer, length, false) contract).
    let storage = unsafe { ffi::foreign_bytes(address(low, high), length as usize)? };
    Bytes::from_owned(scope, storage)?.pin()
}
