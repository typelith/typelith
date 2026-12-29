//! Stack bounds and explicit crash-handler installation.
//!
//! Library hosts should query bounds without installing handlers. Executable
//! startup may install one ProcessHandler and a ThreadGuard on each runtime
//! thread (including workers). Unix uses a guarded alternate signal stack;
//! Windows keeps the OS guard page and reserves exception-handling stack space.
//! The callback owns reporting / exit policy and any GC poison classification.
//! No global main-thread stack bounds or automatic process policy lives here.
#[cfg(unix)]
use super::memory::{self, Protection, Region};
use super::{last_error, Error, Result};
use core::{
    ffi::c_void,
    marker::PhantomData,
    sync::atomic::{AtomicPtr, Ordering},
};

pub const ALTERNATE_STACK_BYTES: usize = 64 * 1024;
pub const EXHAUSTION_MARGIN: usize = 1024 * 1024;

/// Half-open address interval. Bounds are the OS's usable stack reservation;
/// not all pages are necessarily committed (notably the main Linux stack).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bounds {
    pub lower: usize,
    pub upper: usize,
}
impl Bounds {
    pub fn contains(self, address: usize) -> bool {
        self.lower <= address && address < self.upper
    }
    /// Same conservative exhaustion classification as native/stack.ts. Do not
    /// use this expanded interval for scanning: it can include unmapped pages.
    pub fn is_exhaustion(self, address: usize) -> bool {
        self.lower.saturating_sub(EXHAUSTION_MARGIN) <= address && address <= self.upper
    }
}

pub fn current_bounds() -> Result<Bounds> {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    unsafe {
        let mut attributes = core::mem::MaybeUninit::uninit();
        let error = libc::pthread_getattr_np(libc::pthread_self(), attributes.as_mut_ptr());
        if error != 0 {
            return Err(Error::System(error as u32));
        }
        let mut attributes = attributes.assume_init();
        let mut address = core::ptr::null_mut();
        let mut size = 0;
        let error = libc::pthread_attr_getstack(&attributes, &mut address, &mut size);
        libc::pthread_attr_destroy(&mut attributes);
        if error != 0 {
            return Err(Error::System(error as u32));
        }
        bounds(address as usize, size)
    }
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    unsafe {
        let thread = libc::pthread_self();
        let upper = libc::pthread_get_stackaddr_np(thread) as usize;
        let size = libc::pthread_get_stacksize_np(thread);
        bounds(upper.checked_sub(size).ok_or(Error::InvalidInput)?, size)
    }
    #[cfg(windows)]
    unsafe {
        let mut lower = 0;
        let mut upper = 0;
        windows_sys::Win32::System::Threading::GetCurrentThreadStackLimits(&mut lower, &mut upper);
        bounds(lower, upper.checked_sub(lower).ok_or(Error::InvalidInput)?)
    }
}
fn bounds(lower: usize, size: usize) -> Result<Bounds> {
    if lower == 0 || size == 0 {
        return Err(Error::InvalidInput);
    }
    Ok(Bounds {
        lower,
        upper: lower.checked_add(size).ok_or(Error::InvalidInput)?,
    })
}

/// Must be destroyed on its installing thread, after all nested guards. Windows
/// cannot shrink a stack guarantee, so its reservation lasts until thread exit.
pub struct ThreadGuard {
    pub bounds: Bounds,
    #[cfg(unix)]
    previous: libc::stack_t,
    #[cfg(unix)]
    region: core::mem::ManuallyDrop<Region>,
    thread_only: PhantomData<*mut ()>,
}
impl ThreadGuard {
    /// Install an alternate signal stack / Windows stack guarantee.
    ///
    /// # Safety
    /// Do not change this thread's alternate stack until this guard is dropped;
    /// destroy nested guards in reverse installation order, outside a handler.
    pub unsafe fn install() -> Result<Self> {
        let bounds = current_bounds()?;
        #[cfg(unix)]
        {
            let region = memory::map(3 * ALTERNATE_STACK_BYTES)?;
            region.protect(0, ALTERNATE_STACK_BYTES, Protection::None)?;
            region.protect(
                2 * ALTERNATE_STACK_BYTES,
                ALTERNATE_STACK_BYTES,
                Protection::None,
            )?;
            let alternate = libc::stack_t {
                ss_sp: region.as_ptr().add(ALTERNATE_STACK_BYTES).cast(),
                ss_flags: 0,
                ss_size: ALTERNATE_STACK_BYTES,
            };
            let mut previous = core::mem::zeroed();
            if libc::sigaltstack(&alternate, &mut previous) != 0 {
                return Err(last_error());
            }
            Ok(Self {
                bounds,
                previous,
                region: core::mem::ManuallyDrop::new(region),
                thread_only: PhantomData,
            })
        }
        #[cfg(windows)]
        {
            let mut size = ALTERNATE_STACK_BYTES as u32;
            if windows_sys::Win32::System::Threading::SetThreadStackGuarantee(&mut size) == 0 {
                return Err(last_error());
            }
            Ok(Self {
                bounds,
                thread_only: PhantomData,
            })
        }
    }
}
#[cfg(unix)]
impl Drop for ThreadGuard {
    fn drop(&mut self) {
        unsafe {
            // If restoration fails, leak the still-registered mapping rather
            // than leave the kernel pointing into freed memory.
            if libc::sigaltstack(&self.previous, core::ptr::null_mut()) == 0 {
                core::mem::ManuallyDrop::drop(&mut self.region);
            }
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct Fault {
    pub address: usize,
    /// Set by Windows for STATUS_STACK_OVERFLOW. Unix callers classify the fault
    /// address using their thread's saved Bounds and is_exhaustion().
    pub stack_overflow: bool,
}
/// Must be async-signal-safe, must not unwind, and must terminate the process.
pub type FaultHandler = unsafe extern "C" fn(Fault) -> !;
static HANDLER: AtomicPtr<c_void> = AtomicPtr::new(core::ptr::null_mut());

/// Process-wide registration, independent of per-thread alternate stacks.
pub struct ProcessHandler {
    #[cfg(unix)]
    previous_segv: libc::sigaction,
    #[cfg(unix)]
    previous_bus: libc::sigaction,
    #[cfg(windows)]
    handle: *mut c_void,
    thread_only: PhantomData<*mut ()>,
}
impl ProcessHandler {
    /// Install the process crash callback; a second active registration fails.
    ///
    /// # Safety
    /// Own the process fault policy: do not race installation/restoration with
    /// other registrations or active fault callbacks. All threads which may
    /// exhaust their stack must first install a ThreadGuard. The callback must
    /// obey FaultHandler's contract. Library entry must not call this implicitly.
    pub unsafe fn install(handler: FaultHandler) -> Result<Self> {
        HANDLER
            .compare_exchange(
                core::ptr::null_mut(),
                handler as *mut c_void,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .map_err(|_| Error::InvalidInput)?;
        #[cfg(unix)]
        {
            let mut action: libc::sigaction = core::mem::zeroed();
            action.sa_sigaction = on_signal as *const () as usize;
            action.sa_flags = libc::SA_SIGINFO | libc::SA_ONSTACK;
            libc::sigemptyset(&mut action.sa_mask);
            let mut previous_segv = core::mem::zeroed();
            let mut previous_bus = core::mem::zeroed();
            if libc::sigaction(libc::SIGSEGV, &action, &mut previous_segv) != 0 {
                let error = last_error();
                HANDLER.store(core::ptr::null_mut(), Ordering::Release);
                return Err(error);
            }
            if libc::sigaction(libc::SIGBUS, &action, &mut previous_bus) != 0 {
                let error = last_error();
                libc::sigaction(libc::SIGSEGV, &previous_segv, core::ptr::null_mut());
                HANDLER.store(core::ptr::null_mut(), Ordering::Release);
                return Err(error);
            }
            Ok(Self {
                previous_segv,
                previous_bus,
                thread_only: PhantomData,
            })
        }
        #[cfg(windows)]
        {
            let handle =
                windows_sys::Win32::System::Diagnostics::Debug::AddVectoredExceptionHandler(
                    1,
                    Some(on_exception),
                );
            if handle.is_null() {
                let error = last_error();
                HANDLER.store(core::ptr::null_mut(), Ordering::Release);
                return Err(error);
            }
            Ok(Self {
                handle,
                thread_only: PhantomData,
            })
        }
    }
}
impl Drop for ProcessHandler {
    fn drop(&mut self) {
        unsafe {
            #[cfg(unix)]
            let restored = {
                let segv =
                    libc::sigaction(libc::SIGSEGV, &self.previous_segv, core::ptr::null_mut());
                let bus = libc::sigaction(libc::SIGBUS, &self.previous_bus, core::ptr::null_mut());
                segv == 0 && bus == 0
            };
            #[cfg(windows)]
            let restored =
                windows_sys::Win32::System::Diagnostics::Debug::RemoveVectoredExceptionHandler(
                    self.handle,
                ) != 0;
            // Retain a callable handler if the OS could not remove its adapter.
            if restored {
                HANDLER.store(core::ptr::null_mut(), Ordering::Release);
            }
        }
    }
}

#[cfg(unix)]
extern "C" fn on_signal(_signal: i32, info: *mut libc::siginfo_t, _context: *mut c_void) {
    unsafe {
        let pointer = HANDLER.load(Ordering::Acquire);
        if pointer.is_null() {
            libc::_exit(127);
        }
        let handler = core::mem::transmute::<*mut c_void, FaultHandler>(pointer);
        handler(Fault {
            address: (*info).si_addr() as usize,
            stack_overflow: false,
        });
    }
}
#[cfg(windows)]
unsafe extern "system" fn on_exception(
    info: *mut windows_sys::Win32::System::Diagnostics::Debug::EXCEPTION_POINTERS,
) -> i32 {
    use windows_sys::Win32::{
        Foundation::{EXCEPTION_ACCESS_VIOLATION, EXCEPTION_STACK_OVERFLOW},
        System::Diagnostics::Debug::EXCEPTION_CONTINUE_SEARCH,
    };
    let record = &*(*info).ExceptionRecord;
    let overflow = record.ExceptionCode == EXCEPTION_STACK_OVERFLOW;
    if !overflow && record.ExceptionCode != EXCEPTION_ACCESS_VIOLATION {
        return EXCEPTION_CONTINUE_SEARCH;
    }
    let pointer = HANDLER.load(Ordering::Acquire);
    if pointer.is_null() {
        return EXCEPTION_CONTINUE_SEARCH;
    }
    let handler = core::mem::transmute::<*mut c_void, FaultHandler>(pointer);
    let address = if !overflow && record.NumberParameters >= 2 {
        record.ExceptionInformation[1]
    } else {
        record.ExceptionAddress as usize
    };
    handler(Fault {
        address,
        stack_overflow: overflow,
    });
}

/// Address in the current stack frame. Inlining places the marker in the caller
/// frame, so recursive checks follow stack consumption without a depth counter.
/// Use a stack slot rather than inline asm: the compiler's in-process LLVM path
/// deliberately does not load a target assembly parser.
#[inline(always)]
pub fn pointer() -> usize {
    let marker = 0u8;
    core::ptr::addr_of!(marker) as usize
}
