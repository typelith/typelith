//! The Win32 calls of `winproc` (Windows only): process handles, `TerminateProcess`, console control events.
use super::{ctrl_ends_process, deliver, handle_check, kill_action, open_error, terminate_error, Action, Callback, Children, Errno, Error, Listeners};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use parking_lot::Mutex;
use std::sync::{Arc, OnceLock};
use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{GetLastError, FILETIME, HANDLE, STILL_ACTIVE};
use windows_sys::Win32::System::Console::{GenerateConsoleCtrlEvent, SetConsoleCtrlHandler, CTRL_BREAK_EVENT};
use windows_sys::Win32::System::Threading::{GetExitCodeProcess, GetProcessTimes, OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE};

fn children() -> &'static Mutex<Children<OwnedHandle>> {
    static C: OnceLock<Mutex<Children<OwnedHandle>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(Children::default()))
}

pub(super) fn last_error() -> u32 {
    // SAFETY: reads the calling thread's last-error value.
    unsafe { GetLastError() }
}

/// Records a child lith-io spawned: `handle` is a duplicate of its process handle (std's `Child` keeps its own for
/// `wait`); `console_group`: it was created with `CREATE_NEW_PROCESS_GROUP` and without `DETACHED_PROCESS`.
pub fn register_child(pid: u32, handle: OwnedHandle, console_group: bool) {
    children().lock().insert(pid, handle, console_group);
}

/// The child was reaped: its handle is closed (from then on its pid may name another process).
pub fn forget_child(pid: u32) {
    children().lock().remove(pid);
}

/// Whether the process behind `h` is still running.
fn running(h: HANDLE) -> Result<bool, Errno> {
    let mut code = 0u32;
    // SAFETY: `h` is a live process handle with query rights; `code` is a valid out pointer.
    if unsafe { GetExitCodeProcess(h, &mut code) } == 0 {
        return Err(Errno::Os(last_error()));
    }
    Ok(code == STILL_ACTIVE as u32)
}

fn perform(h: HANDLE, pid: u32, action: Action) -> Result<(), Error> {
    match action {
        Action::Probe => match running(h) {
            Ok(true) => Ok(()),
            Ok(false) => Err(Error::new(Errno::Esrch, format!("ESRCH: process {pid} has exited"))),
            Err(e) => Err(Error::new(e, "GetExitCodeProcess failed")),
        },
        Action::Terminate => {
            // SAFETY: a live process handle with PROCESS_TERMINATE.
            if unsafe { TerminateProcess(h, 1) } != 0 {
                return Ok(());
            }
            let err = last_error();
            let exited = matches!(running(h), Ok(false));
            let errno = terminate_error(err, exited);
            Err(Error::new(errno, format!("TerminateProcess({pid}) failed (Win32 error {err})")))
        }
        Action::CtrlBreak => {
            // SAFETY: plain call; `pid` leads a process group attached to our console.
            if unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid) } != 0 {
                return Ok(());
            }
            let err = last_error();
            Err(Error::new(Errno::Os(err), format!("GenerateConsoleCtrlEvent({pid}) failed (Win32 error {err})")))
        }
    }
}

/// `kill` on a child lith-io spawned, through its recorded handle; a child no longer recorded was reaped: `Ok` (Node's
/// `subprocess.kill` on an exited child), never a signal to whatever now has its pid.
pub fn kill_child(pid: u32, signal: i32) -> Result<(), Error> {
    let Some(child) = children().lock().get(pid) else { return Ok(()) };
    let action = kill_action(signal, child.console_group)?;
    match perform(child.handle.as_raw_handle(), pid, action) {
        Err(e) if e.errno == Errno::Esrch && action != Action::Probe => Ok(()),
        r => r,
    }
}

/// `kill(pid, signal)` for any process (Node's `process.kill`): a child of ours by its recorded handle, another by
/// `OpenProcess`.
pub fn kill(pid: i32, signal: i32) -> Result<(), Error> {
    if pid <= 0 {
        return Err(Error::new(Errno::Einval, "EINVAL: process groups are not supported (pid <= 0)"));
    }
    let pid = pid as u32;
    if let Some(child) = children().lock().get(pid) {
        let action = kill_action(signal, child.console_group)?;
        return perform(child.handle.as_raw_handle(), pid, action);
    }
    let action = kill_action(signal, false)?;
    perform(open(pid, action)?.as_raw_handle(), pid, action)
}

fn open(pid: u32, action: Action) -> Result<OwnedHandle, Error> {
    let rights = match action {
        Action::Probe => PROCESS_QUERY_LIMITED_INFORMATION,
        _ => PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
    };
    // SAFETY: plain call; the handle it returns is owned below.
    let h = unsafe { OpenProcess(rights, 0, pid) };
    if h.is_null() {
        let err = last_error();
        return Err(Error::new(open_error(err), format!("OpenProcess({pid}) failed (Win32 error {err})")));
    }
    // SAFETY: a new handle this call owns.
    Ok(unsafe { OwnedHandle::from_raw_handle(h) })
}

/// When the running process behind `h` was created (100 ns units since 1601).
fn created(h: HANDLE) -> Option<u64> {
    let mut times = [FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 }; 4];
    let [creation, exit, kernel, user] = &mut times;
    // SAFETY: a live process handle with query rights and four valid out pointers.
    if !matches!(running(h), Ok(true)) || unsafe { GetProcessTimes(h, creation, exit, kernel, user) } == 0 {
        return None;
    }
    Some(u64::from(creation.dwHighDateTime) << 32 | u64::from(creation.dwLowDateTime))
}

/// When process `pid` was created; `None` when there is no such running process.
pub fn started(pid: u32) -> Option<u64> {
    created(open(pid, Action::Probe).ok()?.as_raw_handle())
}

/// `kill` on the process that was created at `mark`; `false` when it is gone. Checked and ended through one handle, which
/// keeps naming the same process.
pub fn kill_marked(pid: u32, mark: u64, signal: i32) -> Result<bool, Error> {
    let action = kill_action(signal, false)?;
    let h = match open(pid, action) {
        Err(e) if e.errno == Errno::Esrch || started(pid) != Some(mark) => return Ok(false),
        h => h?,
    };
    if created(h.as_raw_handle()) != Some(mark) {
        return Ok(false);
    }
    match perform(h.as_raw_handle(), pid, action) {
        Err(e) if e.errno == Errno::Esrch => Ok(false),
        r => r.map(|()| true),
    }
}

/// Ends this process at once, without the detach calls of the loaded libraries.
pub fn exit_now(code: i32) -> ! {
    // SAFETY: the pseudo handle of this process is always valid.
    unsafe { TerminateProcess(windows_sys::Win32::System::Threading::GetCurrentProcess(), code as u32) };
    std::process::abort()
}

/// Whether process `pid` exists (a process we may not query exists too).
pub fn alive(pid: i32) -> bool {
    match kill(pid, 0) {
        Ok(()) => true,
        Err(e) => e.errno == Errno::Eperm,
    }
}

fn listeners() -> &'static Mutex<Listeners> {
    static L: OnceLock<Mutex<Listeners>> = OnceLock::new();
    L.get_or_init(|| Mutex::new(Listeners::default()))
}

unsafe extern "system" fn routine(ctrl: u32) -> BOOL {
    // Windows runs the routine on a thread of its own; a panicking listener must not unwind into it.
    let handled = std::panic::catch_unwind(|| deliver(listeners(), ctrl)).unwrap_or(true);
    if handled && ctrl_ends_process(ctrl) {
        // Windows ends the process when the routine returns: hold this thread so the listeners' work gets the grace period.
        loop {
            std::thread::park();
        }
    }
    handled as BOOL
}

/// Registers `f` for `signal` (a background thread of Windows' runs it); the first registration installs the console
/// control routine.
pub fn on_signal(signal: i32, f: impl Fn() + Send + Sync + 'static) -> Result<(), Error> {
    handle_check(signal)?;
    static INSTALLED: OnceLock<Result<(), u32>> = OnceLock::new();
    let installed = INSTALLED.get_or_init(|| {
        // SAFETY: registers a routine that lives for the whole process.
        if unsafe { SetConsoleCtrlHandler(Some(routine), 1) } != 0 { Ok(()) } else { Err(last_error()) }
    });
    if let Err(err) = installed {
        return Err(Error::new(Errno::Os(*err), format!("SetConsoleCtrlHandler failed (Win32 error {err})")));
    }
    let f: Callback = Arc::new(f);
    listeners().lock().add(signal, f);
    Ok(())
}
