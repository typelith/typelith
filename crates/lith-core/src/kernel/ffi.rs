//! `lith:ffi`: the native half of the
//! statically compiled C calls. The compiler (front end `packages/std/macros/ffi.ts`, back end `emit/runtime/m5-ffi.ts`) turns every
//! `dlopen(path, definitions)` with a compile-time definitions table into closures whose body is one LLVM `call ccc` with
//! the callee's own prototype (variadic tails promoted as C does); there is no call shape interpreted at run time here.
//! Like every cross-boundary FFI this lives only in lith-core; `ffi_exports.rs` exports the
//! library handle to std (`packages/std/src/lith/ffi.ts`), which checks the JS values (node:ffi's TypeErrors).
//!
//! What this module owns:
//! - [`Library`]: dlopen / dlsym / dlclose, the bound symbol table (by the compiler's function index), and the in-flight
//!   count that makes `close()` during a call (from an [`FfiCallback`](lith_ffi_callback_enter) the callee called) only
//!   mark the library closing: new calls throw "Library is closed" and the dlclose waits for the outermost call to return.
//! - The call scope (`ffi_scope.rs`: `lith_ffi_enter` / `lith_ffi_pointer` / `lith_ffi_leave`, a per-thread stack of frames): for the
//!   duration of a call it roots the library and every byte region a pointer argument names, keeps those regions pinned
//!   against detach / transfer (lith-runtime's `lithrt_bytes_pin`), owns the temporary UTF-8 copies of long strings, and
//!   holds the exception a callback threw until the C function returns (it is rethrown then; no unwind crosses C frames).
//! - The callback slots: every static callback signature has a pool of trampolines in the program's `.text`
//!   (`emit/runtime/m5-ffi.ts`); a slot is handed out once per process and never reused after close (no ABA: a stale C function
//!   pointer can never reach a newer closure).
//!
//! What the foreign function does with its arguments is its own contract, exactly as with node:ffi: a wrong signature or
//! a dangling address is the caller's bug.
use super::*;
use std::collections::HashMap;
use std::ffi::{c_char, CStr, CString};
#[cfg(unix)]
use std::ffi::c_int;
use parking_lot::Mutex;

fn c_string(text: &str, what: &str) -> Result<CString> {
    CString::new(text).map_err(|_| Error::Type { expected: "", actual: format!("{what} contains a NUL character") })
}

fn closed() -> Error {
    Error::Message("Library is closed".into())
}

/// An open shared library and the addresses of the functions the compiler bound from it. Closing it (or dropping it, when the
/// program has no address of it) unloads it; calls after that are errors, not calls into unmapped code.
pub struct Library {
    handle: Option<libloading::Library>,
    symbols: Vec<usize>,
    /// Calls of this library that have not returned yet (a callback can re-enter TS during one).
    in_flight: u32,
    /// `close()` ran while calls were in flight: no new call starts, the last returning one unloads.
    closing: bool,
    /// The program has addresses of it ([`Library::address`]), and may call them when it has forgotten the library.
    given: bool,
}
impl Drop for Library {
    fn drop(&mut self) {
        // only `close` says that they are not used any more
        if self.given { std::mem::forget(self.handle.take()); }
    }
}

impl Library {
    /// The dlopen flags: always `RTLD_NOW` (a missing symbol fails at open, not at a later call), and `RTLD_LOCAL`
    /// unless the caller asks for `global` (the library's symbols then join the process-wide namespace). The scope is
    /// always spelled out: on macOS a dlopen without RTLD_LOCAL is global.
    #[cfg(unix)]
    pub fn flags(global: bool) -> c_int {
        libc::RTLD_NOW | if global { libc::RTLD_GLOBAL } else { libc::RTLD_LOCAL }
    }
    /// dlopen(path, [`Library::flags`]`(global)`). `global` is for a library that others loaded later must bind
    /// against through the global namespace, e.g. libLLVM on macOS, whose weak-definition exports dyld coalesces only
    /// across globally loaded images (the ORC remote shim binds to them that way).
    pub fn open(path: &str, global: bool) -> Result<Self> {
        if path.contains('\0') {
            return Err(Error::Type { expected: "", actual: "The library path contains a NUL character".into() });
        }
        // SAFETY: the caller selects a native library and accepts its constructors.
        #[cfg(unix)]
        let handle = unsafe { libloading::os::unix::Library::open(Some(path), Self::flags(global)) };
        #[cfg(windows)]
        let handle = {
            use windows_sys::Win32::System::LibraryLoader::{
                LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR,
            };
            let _ = global;
            // Never search CWD. Only absolute paths may add the DLL's directory.
            let mut flags = LOAD_LIBRARY_SEARCH_DEFAULT_DIRS;
            let path = if std::path::Path::new(path).is_absolute() {
                flags |= LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR;
                std::borrow::Cow::Owned(path.replace('/', "\\"))
            } else {
                std::borrow::Cow::Borrowed(path)
            };
            unsafe { libloading::os::windows::Library::load_with_flags(path.as_ref(), flags) }
        };
        let handle = handle.map_err(|e| Error::Message(format!("dlopen failed: {e}")))?;
        Ok(Self { handle: Some(handle.into()), symbols: Vec::new(), in_flight: 0, closing: false, given: false })
    }
    fn handle(&self) -> Result<&libloading::Library> {
        self.handle.as_ref().filter(|_| !self.closing).ok_or_else(closed)
    }
    /// Closed, or closing while a call is still in flight.
    pub fn is_closed(&self) -> bool {
        self.handle.is_none() || self.closing
    }
    /// Unloads the library; closing a closed library is an error, as in node:ffi. During a call (a callback closing
    /// the library that is calling it) the unload waits until the outermost call returned.
    pub fn close(&mut self) -> Result<()> {
        self.handle()?;
        if self.in_flight > 0 {
            self.closing = true;
            return Ok(());
        }
        self.unload()
    }
    fn unload(&mut self) -> Result<()> {
        self.symbols.clear();
        self.closing = false;
        self.handle.take().ok_or_else(closed)?.close()
            .map_err(|e| Error::Message(format!("dlclose failed: {e}")))
    }
    /// The address of `name` (dlsym).
    pub fn symbol(&self, name: &str) -> Result<u64> {
        let handle = self.handle()?;
        let name = c_string(name, "The symbol name")?;
        // SAFETY: only obtain the address. The compiled caller owns the ABI.
        let symbol = unsafe { handle.get::<*mut std::ffi::c_void>(name.as_bytes_with_nul()) }
            .map_err(|e| Error::Message(format!("dlsym failed: {e}")))?;
        if symbol.is_null() {
            return Err(Error::Message("dlsym failed: null symbol".into()));
        }
        Ok(*symbol as usize as u64)
    }
    /// The same for the program, which can call it without the library: it stays loaded until `close`.
    pub fn address(&mut self, name: &str) -> Result<u64> {
        let address = self.symbol(name)?;
        self.given = true;
        Ok(address)
    }
    /// Binds `names` (the compiler's function indices are their positions); a missing one fails the whole bind.
    pub fn bind(&mut self, names: &[std::string::String]) -> Result<()> {
        let symbols = names.iter().map(|name| self.symbol(name).map(|a| a as usize)).collect::<Result<Vec<_>>>()?;
        self.symbols = symbols;
        Ok(())
    }
    /// A call of bound function `index` starts: its address.
    pub fn enter(&mut self, index: u32) -> Result<usize> {
        self.handle()?;
        let address = *self.symbols.get(index as usize).ok_or(Error::Status(abi::STATUS_INVALID_ARGUMENT))?;
        self.in_flight += 1;
        Ok(address)
    }
    /// A call returned; the last one of a closing library unloads it.
    pub fn leave(&mut self) -> Result<()> {
        self.in_flight = self.in_flight.saturating_sub(1);
        if self.closing && self.in_flight == 0 {
            return self.unload();
        }
        Ok(())
    }
}

/// Pins (`pin`) or releases one pin of byte storage a call's pointer argument uses, so that detach and transfer refuse
/// it until the call returned (lith-runtime's pinned-bytes table); false when the storage is already detached (pin) or
/// was not pinned (release).
///
/// # Safety
/// `heap` is the live heap of the current isolate and `bytes` a live BytesObject on it.
#[cfg_attr(test, allow(dead_code))] // used by ffi_scope.rs, which lith-core's unit tests do not build
pub(super) unsafe fn pin_bytes(heap: *mut abi::Heap, bytes: abi::ObjectPtr<abi::BytesObject>, pin: bool) -> bool {
    unsafe { abi::lithrt_bytes_pin(heap, bytes, pin) }
}

// ---- Static callback slots ----

/// Where callback `id` lives: its pool (the trampoline table's address), its slot and the slot's code address.
#[derive(Clone, Copy)]
#[cfg_attr(test, allow(dead_code))] // pool / index are read by ffi_scope.rs, which the unit tests do not build
pub(super) struct Slot {
    pub(super) pool: usize,
    pub(super) index: u32,
    pub(super) code: usize,
}

/// Per pool, the next slot never handed out (slots are consumed monotonically for the whole process), and every slot
/// ever handed out by its callback id.
pub(super) struct Pools {
    next: HashMap<usize, u32>,
    slots: Vec<Slot>,
}

static POOLS: Mutex<Option<Pools>> = Mutex::new(None);

pub(super) fn with_pools<R>(f: impl FnOnce(&mut Pools) -> R) -> R {
    let mut pools = POOLS.lock();
    f(pools.get_or_insert_with(|| Pools { next: HashMap::new(), slots: Vec::new() }))
}

/// The next never handed out slot of `pool` (`count` slots, `code(index)` their addresses): its index and callback id;
/// None when the pool is exhausted. Slots are consumed monotonically for the whole process.
pub(super) fn take_slot(pool: usize, count: u32, code: impl FnOnce(u32) -> usize) -> Option<(u32, usize)> {
    with_pools(|pools| {
        let next = pools.next.entry(pool).or_insert(0);
        if *next >= count {
            return None;
        }
        let index = *next;
        *next += 1;
        pools.slots.push(Slot { pool, index, code: code(index) });
        Some((index, pools.slots.len() - 1))
    })
}

pub(super) fn slot(id: f64) -> Result<Slot> {
    let bad = || Error::Status(abi::STATUS_INVALID_ARGUMENT);
    if !(id >= 0.0 && id.fract() == 0.0) {
        return Err(bad());
    }
    with_pools(|pools| pools.slots.get(id as usize).copied()).ok_or_else(bad)
}

/// The C function pointer of callback `id`.
pub fn callback_pointer(id: f64) -> Result<u64> {
    Ok(slot(id)?.code as u64)
}

// ---- Reads of caller-named memory (toString / toBuffer) ----

fn null_pointer(what: &str) -> Error {
    Error::Type { expected: "", actual: format!("{what}: the pointer is null") }
}

/// The NUL-terminated string at `address`, decoded as UTF-8 (malformed sequences as U+FFFD, as node:ffi's toString).
///
/// # Safety
/// `address` is 0 or a live NUL-terminated string (node:ffi's toString leaves that to the user too).
pub unsafe fn read_c_string(address: u64) -> Result<std::string::String> {
    if address == 0 {
        return Err(null_pointer("toString"));
    }
    // SAFETY: this function's contract.
    let text = unsafe { CStr::from_ptr(address as usize as *const c_char) };
    Ok(text.to_string_lossy().into_owned())
}

/// A copy of the `length` bytes at `address`.
///
/// # Safety
/// `address` is 0 or valid for `length` reads (node:ffi's toBuffer leaves that to the user too).
pub unsafe fn read_bytes(address: u64, length: usize) -> Result<Vec<u8>> {
    if length == 0 {
        return Ok(Vec::new());
    }
    if address == 0 {
        return Err(null_pointer("toBuffer"));
    }
    // SAFETY: this function's contract.
    Ok(unsafe { std::slice::from_raw_parts(address as usize as *const u8, length) }.to_vec())
}

/// The `length` bytes at `address` as foreign storage the runtime neither owns nor frees (node:ffi's
/// `toBuffer(pointer, length, false)`: a live, writable view).
///
/// # Safety
/// `address` is 0 or valid for `length` reads and writes for as long as the view is used (the caller's contract, as in
/// node:ffi).
pub unsafe fn foreign_bytes(address: u64, length: usize) -> Result<OwnedBytes> {
    if address == 0 && length != 0 {
        return Err(null_pointer("toBuffer"));
    }
    Ok(unsafe { OwnedBytes::foreign(address as usize as *mut u8, length) })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(list: &[&str]) -> Vec<std::string::String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    fn libc_path() -> &'static str {
        if cfg!(windows) { "ucrtbase.dll" } else if cfg!(target_os = "macos") { "/usr/lib/libSystem.B.dylib" } else { "libc.so.6" }
    }

    /// What `lith bindgen` writes keeps the addresses and not the library.
    #[cfg(windows)]
    #[test]
    fn a_library_stays_for_the_addresses_that_the_program_has() {
        use windows_sys::Win32::System::LibraryLoader::GetModuleHandleA;
        // SAFETY: a string with a zero at its end.
        let loaded = || !unsafe { GetModuleHandleA(c"avicap32.dll".as_ptr().cast()) }.is_null();
        let open = || Library::open("avicap32.dll", false).unwrap();
        open().bind(&names(&["capGetDriverDescriptionW"])).unwrap();
        assert!(!loaded(), "nothing can call it any more");
        let mut library = open();
        library.address("capGetDriverDescriptionW").unwrap();
        drop(library);
        assert!(loaded());
        let mut library = open();
        library.address("capGetDriverDescriptionW").unwrap();
        library.close().unwrap();
        drop(library);
        assert!(loaded(), "the one that was dropped is still there");
    }

    #[test]
    fn libc_by_dlopen() {
        let mut lib = Library::open(libc_path(), false).unwrap();
        lib.bind(&names(&["strlen", "abs"])).unwrap();
        let strlen = lib.enter(0).unwrap();
        // SAFETY: strlen's real prototype.
        let f: unsafe extern "C" fn(*const c_char) -> usize = unsafe { std::mem::transmute(strlen) };
        assert_eq!(unsafe { f(c"hello".as_ptr()) }, 5);
        lib.leave().unwrap();
        assert!(lib.enter(2).is_err());
        assert!(lib.symbol("lith_no_such_symbol").is_err());
        assert!(lib.bind(&names(&["strlen", "lith_no_such_symbol"])).is_err());
        let text = b"hello\0";
        // SAFETY: `text` is a live NUL-terminated buffer of 6 bytes.
        unsafe {
            assert_eq!(read_c_string(text.as_ptr() as u64).unwrap(), "hello");
            assert_eq!(read_bytes(text.as_ptr() as u64, 3).unwrap(), b"hel");
            assert!(read_c_string(0).is_err());
            assert_eq!(read_bytes(0, 0).unwrap(), b"");
            assert!(foreign_bytes(0, 1).is_err());
        }
        lib.close().unwrap();
        assert!(lib.close().is_err());
        assert!(lib.enter(0).is_err());
        assert!(Library::open("/lith/no/such/library.so", false).is_err());
    }

    /// Close() during an in-flight call only marks the library closing; the last call out unloads it.
    #[test]
    fn close_during_a_call_waits_for_the_outermost_call() {
        let mut lib = Library::open(libc_path(), false).unwrap();
        lib.bind(&names(&["abs"])).unwrap();
        lib.enter(0).unwrap();
        lib.enter(0).unwrap();
        lib.close().unwrap();
        assert!(lib.is_closed());
        assert!(lib.handle.is_some(), "still mapped while calls are in flight");
        assert_eq!(lib.enter(0).unwrap_err().to_string(), "Library is closed");
        assert!(lib.close().is_err());
        lib.leave().unwrap();
        assert!(lib.handle.is_some());
        lib.leave().unwrap();
        assert!(lib.handle.is_none(), "unloaded by the outermost return");
    }

    /// The default scope is RTLD_LOCAL on every platform (macOS treats a dlopen without RTLD_LOCAL as global);
    /// only an explicit `global` open uses RTLD_GLOBAL.
    #[cfg(unix)]
    #[test]
    fn dlopen_scope_is_local_unless_asked() {
        assert_eq!(Library::flags(false), libc::RTLD_NOW | libc::RTLD_LOCAL);
        assert_eq!(Library::flags(true), libc::RTLD_NOW | libc::RTLD_GLOBAL);
    }

    /// Callback slots are handed out once per process and pool, in order; ids address them for good.
    #[test]
    fn callback_slots_are_never_reused() {
        static CODE: [usize; 2] = [0x1000, 0x2000];
        let key = CODE.as_ptr() as usize;
        let take = || take_slot(key, 2, |k| CODE[k as usize]);
        let (a_index, a) = take().unwrap();
        let (b_index, b) = take().unwrap();
        assert_eq!((a_index, b_index), (0, 1));
        assert_eq!(take(), None, "exhausted");
        assert_eq!(callback_pointer(a as f64).unwrap(), 0x1000);
        assert_eq!(callback_pointer(b as f64).unwrap(), 0x2000);
        assert_eq!(take(), None, "still exhausted: slots are never handed out again");
        assert!(callback_pointer(-1.0).is_err());
        assert!(callback_pointer(0.5).is_err());
    }
}
