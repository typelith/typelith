//! Owned OS mappings, crash handling and host queries shared by runtime clients.
#[cfg(windows)]
pub mod disk;
pub mod image;
pub mod memory;
mod rename;
pub use rename::AtomicRename;
pub mod stack;
pub mod thread;
#[cfg(unix)]
pub mod time;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    System(u32),
    InvalidInput,
    AddressOutOfRange,
}

pub type Result<T> = core::result::Result<T, Error>;

fn last_error() -> Error {
    Error::System(
        std::io::Error::last_os_error()
            .raw_os_error()
            .expect("OS error code") as u32,
    )
}

pub fn near_trap() {
    #[cfg(unix)]
    let _ = nix::sys::signal::raise(nix::sys::signal::Signal::SIGTRAP);
    #[cfg(windows)]
    unsafe {
        windows_sys::Win32::System::Diagnostics::Debug::DebugBreak()
    }
}

#[cfg(windows)]
pub fn restore_console() {
    // ExitProcess bypasses CRT atexit callbacks and Rust destructors.
    #[cfg(feature = "process")]
    let _ = crate::password::restore();
}

/// Standalone runtime exits, including traps and a lost development host.
pub fn exit(code: i32) -> ! {
    #[cfg(windows)]
    restore_console();
    std::process::exit(code)
}

/// Ends the process at once: no exit handler of any library runs, so threads that still use one are not disturbed. The caller has written
/// out what it has to say.
pub fn exit_now(code: i32) -> ! {
    #[cfg(feature = "process")]
    let _ = crate::password::restore();
    // SAFETY: _exit takes any code and does not return.
    #[cfg(unix)]
    unsafe { libc::_exit(code) }
    // SAFETY: the pseudo handle of this process is always valid. The libraries get no detach calls.
    #[cfg(windows)]
    unsafe { windows_sys::Win32::System::Threading::TerminateProcess(windows_sys::Win32::System::Threading::GetCurrentProcess(), code as u32) };
    #[cfg(windows)]
    std::process::abort()
}

#[cfg(windows)]
pub fn harden_dll_search_order() {
    use std::sync::Once;
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        // Restrict default DLL resolution to application dir, System32, and AddDllDirectory
        // entries so relative/bare loads never search CWD or PATH (DLL hijacking defense).
        // SAFETY: process-wide Win32 loader setting with a documented constant flag.
        unsafe {
            windows_sys::Win32::System::LibraryLoader::SetDefaultDllDirectories(
                windows_sys::Win32::System::LibraryLoader::LOAD_LIBRARY_SEARCH_DEFAULT_DIRS,
            );
        }
    });
}

/// Whether [`ignore_broken_pipes`] ran: only then is SIGPIPE this program's to raise.
#[cfg(unix)]
static BROKEN_PIPES_IGNORED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// For the generated standalone `main`, which skips the Rust std startup that does this: a write to a pipe whose reader
/// is gone fails with EPIPE instead of killing the process. std's `Command` gives children the default action back.
#[cfg(unix)]
pub fn ignore_broken_pipes() {
    // SAFETY: SIG_IGN is a valid disposition for SIGPIPE; no handler code is installed.
    unsafe { libc::signal(libc::SIGPIPE, libc::SIG_IGN) };
    BROKEN_PIPES_IGNORED.store(true, std::sync::atomic::Ordering::Relaxed);
}

/// Blocks until `fd`, a non-blocking descriptor that is full, takes more bytes or has failed (the next write tells).
#[cfg(unix)]
pub fn wait_writable(fd: std::os::fd::RawFd) {
    let mut poll = libc::pollfd { fd, events: libc::POLLOUT, revents: 0 };
    // SAFETY: one pollfd, exclusively borrowed for the call.
    unsafe { libc::poll(&mut poll, 1, -1) };
}

/// A program that owns its process hears every signal, whatever started it, as with Node: what blocks a signal blocks it for all that it starts
/// (a server of remote shells, SIGTERM). Call it before the program has other threads. One that is ignored stays so: `nohup` means it.
#[cfg(unix)]
pub fn unblock_signals() {
    // SAFETY: fills and reads one signal set.
    unsafe {
        let mut none = core::mem::zeroed();
        libc::sigemptyset(&mut none);
        libc::pthread_sigmask(libc::SIG_SETMASK, &none, core::ptr::null_mut());
    }
}

/// The console's reader is gone (`prog | head`): end quietly by SIGPIPE as every filter does, since console writes
/// report no error and a producer loop would never stop. A program that handles SIGPIPE itself, or a library in
/// someone else's process, only gets the failed write.
#[cfg(unix)]
pub fn console_reader_gone() {
    if !BROKEN_PIPES_IGNORED.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    // SAFETY: sigaction with a null new action only reads into the zeroed struct; the rest takes scalars.
    unsafe {
        let mut current: libc::sigaction = core::mem::zeroed();
        if libc::sigaction(libc::SIGPIPE, core::ptr::null(), &mut current) == 0 && current.sa_sigaction == libc::SIG_IGN {
            libc::signal(libc::SIGPIPE, libc::SIG_DFL);
            libc::raise(libc::SIGPIPE);
        }
    }
}

#[cfg(unix)]
pub mod fdpass;
mod execution;
pub use execution::ExecutionKind;

/// FICLONE takes the destination descriptor first.
#[cfg(target_os = "linux")]
pub fn clone_file(source: &std::fs::File, destination: &std::fs::File) -> bool {
    rustix::fs::ioctl_ficlone(destination, source).is_ok()
}

/// clonefile creates a new name atomically. Clone the opened file even when the source path is a symlink.
/// A link at the destination is a name that is taken: without `NOFOLLOW` a dangling one is written through.
#[cfg(target_os = "macos")]
pub fn clone_file(source: &std::fs::File, destination: &std::path::Path) -> bool {
    use rustix::fs::{fclonefileat, CloneFlags, CWD};
    fclonefileat(source, CWD, destination, CloneFlags::NOOWNERCOPY | CloneFlags::NOFOLLOW).is_ok()
}

/// Update existing files too. SQLite's VFS open flags cover newly created files.
#[cfg(target_os = "ios")]
pub fn protect_until_first_unlock(path: &str) -> std::io::Result<()> {
    extern "C" {
        fn lith_protect_until_first_unlock(path: *const std::ffi::c_char) -> i32;
    }
    let path = std::ffi::CString::new(path)?;
    // SAFETY: the synchronous Foundation call borrows the NUL-terminated path only during this call.
    if unsafe { lith_protect_until_first_unlock(path.as_ptr()) } == 0 {
        return Err(std::io::Error::other("could not set file protection until first unlock"));
    }
    Ok(())
}

/// Whether the main thread is in its run loop, so that what is sent to it will run. For any other thread than that one.
#[cfg(target_vendor = "apple")]
pub(crate) fn main_loop_runs() -> bool {
    use std::ffi::{c_void, CStr};
    type GetMain = unsafe extern "C" fn() -> *mut c_void;
    type CurrentMode = unsafe extern "C" fn(*mut c_void) -> *const c_void;
    type Release = unsafe extern "C" fn(*const c_void);
    // by name: a program without a run loop may not be linked with CoreFoundation
    // SAFETY: a NUL-terminated name; RTLD_DEFAULT searches what is loaded.
    let symbol = |name: &CStr| unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
    let (main, mode, release) = (symbol(c"CFRunLoopGetMain"), symbol(c"CFRunLoopCopyCurrentMode"), symbol(c"CFRelease"));
    if main.is_null() || mode.is_null() || release.is_null() {
        return false;
    }
    // SAFETY: the CoreFoundation functions of these names and signatures; the mode is owned (Copy) and released.
    unsafe {
        let main = std::mem::transmute::<*mut c_void, GetMain>(main)();
        let mode = std::mem::transmute::<*mut c_void, CurrentMode>(mode);
        let release = std::mem::transmute::<*mut c_void, Release>(release);
        // a host starts the program's thread just before it enters its loop
        for _ in 0..40 {
            let m = mode(main);
            if !m.is_null() {
                release(m);
                return true;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }
    false
}

/// The TS entry, as the program's C `main` names it.
#[cfg(target_os = "macos")]
pub type Entry = extern "C" fn(i32, *const *const u8) -> i32;

/// Runs a program on a second thread while the main thread runs its run loop (main_thread.m); off the main thread it is a
/// plain call.
///
/// # Safety
/// `argc` and `argv` are what the C `main` of the program got.
#[cfg(target_os = "macos")]
pub unsafe fn main_thread(argc: i32, argv: *const *const u8, entry: Entry) -> i32 {
    unsafe extern "C" {
        fn lith_main_thread(argc: i32, argv: *const *const u8, entry: Entry) -> i32;
    }
    // SAFETY: by the contract above `argv` is valid; it is only handed on to `entry`.
    unsafe { lith_main_thread(argc, argv, entry) }
}

/// A GUI program (a release build with windows of its own) started from a terminal attaches to it, so what it prints
/// shows there. Windows fills the standard handles that are not redirected.
#[cfg(windows)]
pub fn parent_console() {
    use windows_sys::Win32::System::{Console::{AttachConsole, ATTACH_PARENT_PROCESS}, LibraryLoader::GetModuleHandleW};
    const IMAGE_SUBSYSTEM_WINDOWS_GUI: u16 = 2;
    // SAFETY: the headers of this image, which stays mapped: e_lfanew at 0x3c, Subsystem at 0x5c of the NT headers.
    unsafe {
        let base = GetModuleHandleW(std::ptr::null()) as *const u8;
        let nt = base.add(base.add(0x3c).cast::<u32>().read() as usize);
        if nt.add(0x5c).cast::<u16>().read() == IMAGE_SUBSYSTEM_WINDOWS_GUI {
            AttachConsole(ATTACH_PARENT_PROCESS);
        }
    }
}
