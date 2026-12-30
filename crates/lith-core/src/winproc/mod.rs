//! Windows process control for lith-io (`lith:process`'s `kill` / `alive` / `onSignal` and a child's `kill`):
//! the Windows counterpart of `process.rs` (POSIX). Win32 calls are in `sys.rs` (Windows only, lith-core being the one
//! `unsafe` seam); what to do for which signal, which Win32 error is which errno, the children's handle table and the
//! console-control listeners are plain logic here, compiled and tested on every host.
//!
//! Signals follow libuv (Node on Windows) with one extension:
//! - `kill(pid, sig)`: `SIGTERM` / `SIGKILL` / `SIGINT` → `TerminateProcess(handle, 1)` (a child killed so reports the
//!   signal, as libuv's `exit_signal`); `0` → is it alive (`ESRCH` if it exited); a process that already exited →
//!   `ESRCH`; `OpenProcess` failing with `ERROR_INVALID_PARAMETER` (no such pid) → `ESRCH`, `ERROR_ACCESS_DENIED` →
//!   `EPERM`. Extension: `SIGBREAK` to a child we spawned that leads its own process group on our console →
//!   `GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid)` (`CTRL_C_EVENT` cannot target a process group, so `SIGINT`
//!   terminates, as in libuv). Every other signal of [`SIGNALS`] (`SIGHUP`, `SIGILL`, `SIGFPE`, `SIGSEGV`, `SIGABRT`,
//!   `SIGWINCH`, `SIGBREAK` to anything else) → `ENOSYS`; names outside the table (`SIGUSR1`, `SIGQUIT`, `SIGPIPE` …)
//!   are unknown signals (`EINVAL`), as Node's `ERR_UNKNOWN_SIGNAL`.
//! - `onSignal(name)`: one `SetConsoleCtrlHandler` routine: `CTRL_C_EVENT` → `SIGINT`, `CTRL_BREAK_EVENT` →
//!   `SIGBREAK`, `CTRL_CLOSE_EVENT` / `CTRL_LOGOFF_EVENT` → `SIGHUP` (Node: the console window closed), and, beyond
//!   Node, `CTRL_SHUTDOWN_EVENT` → `SIGTERM`. With a listener, Ctrl-C / Ctrl-Break no longer end the process; for the
//!   close / logoff / shutdown events Windows ends it once the routine returns, so the routine holds its thread (as
//!   libuv) and the listeners have until Windows' timeout. `SIGKILL` cannot be handled (`EINVAL`); the other signals
//!   of the table (`SIGILL`, `SIGFPE`, `SIGSEGV`, `SIGABRT`, `SIGWINCH`) → `ENOSYS`.
#[cfg(windows)]
pub mod pipe;
#[cfg(windows)]
mod sys;
pub mod command;
#[cfg(windows)]
pub mod console;
#[cfg(windows)]
mod job;
#[cfg(windows)]
pub use job::{keep_job, Job};
#[cfg(windows)]
pub use sys::{alive, exit_now, forget_child, kill, kill_child, kill_marked, on_signal, register_child, started};

use std::collections::HashMap;
use std::sync::Arc;

pub const SIGHUP: i32 = 1;
pub const SIGINT: i32 = 2;
pub const SIGILL: i32 = 4;
pub const SIGFPE: i32 = 8;
pub const SIGKILL: i32 = 9;
pub const SIGSEGV: i32 = 11;
pub const SIGTERM: i32 = 15;
pub const SIGBREAK: i32 = 21;
pub const SIGABRT: i32 = 22;
pub const SIGWINCH: i32 = 28;

/// Node's `os.constants.signals` on Windows (libuv's numbers), in Node's order.
pub const SIGNALS: &[(&str, i32)] = &[
    ("SIGHUP", SIGHUP), ("SIGINT", SIGINT), ("SIGILL", SIGILL), ("SIGABRT", SIGABRT), ("SIGFPE", SIGFPE), ("SIGKILL", SIGKILL),
    ("SIGSEGV", SIGSEGV), ("SIGTERM", SIGTERM), ("SIGBREAK", SIGBREAK), ("SIGWINCH", SIGWINCH),
];

pub fn signal_name(n: i32) -> Option<&'static str> { SIGNALS.iter().find(|&&(_, s)| s == n).map(|&(name, _)| name) }

/// Win32 error codes the mapping reads.
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_INVALID_PARAMETER: u32 = 87;

/// Why a call failed: a POSIX name lith-io reports, or a Win32 error it names through its errno table.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Errno {
    Esrch,
    Eperm,
    Enosys,
    Einval,
    Os(u32),
}

impl Errno {
    /// The POSIX name, or `None` for a Win32 error (lith-io's `errno_name` names those).
    pub fn name(self) -> Option<&'static str> {
        match self {
            Errno::Esrch => Some("ESRCH"),
            Errno::Eperm => Some("EPERM"),
            Errno::Enosys => Some("ENOSYS"),
            Errno::Einval => Some("EINVAL"),
            Errno::Os(_) => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub errno: Errno,
    pub message: String,
}

impl Error {
    pub fn new(errno: Errno, message: impl Into<String>) -> Error { Error { errno, message: message.into() } }
}

fn unsupported(what: &str, signal: i32) -> Error {
    let name = signal_name(signal).map(str::to_owned).unwrap_or_else(|| format!("signal {signal}"));
    Error::new(Errno::Enosys, format!("ENOSYS: {what} {name} is not supported on Windows"))
}

/// What `kill` does to a process.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// Signal 0: report whether it is alive.
    Probe,
    /// `TerminateProcess(handle, 1)`.
    Terminate,
    /// `GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, pid)`.
    CtrlBreak,
}

/// The action for `signal`; `console_group`: the target is a child we spawned that leads its own process group on our
/// console (only such a process can be sent a console control event alone).
pub fn kill_action(signal: i32, console_group: bool) -> Result<Action, Error> {
    match signal {
        0 => Ok(Action::Probe),
        SIGTERM | SIGKILL | SIGINT => Ok(Action::Terminate),
        SIGBREAK if console_group => Ok(Action::CtrlBreak),
        SIGBREAK => Err(Error::new(Errno::Enosys,
            "ENOSYS: SIGBREAK reaches only a child that leads its own process group on this console on Windows")),
        s if signal_name(s).is_some() => Err(unsupported("sending", s)),
        s => Err(Error::new(Errno::Einval, format!("EINVAL: unknown signal {s}"))),
    }
}

/// `OpenProcess` failed with `win32`.
pub fn open_error(win32: u32) -> Errno {
    match win32 {
        ERROR_INVALID_PARAMETER => Errno::Esrch,
        ERROR_ACCESS_DENIED => Errno::Eperm,
        n => Errno::Os(n),
    }
}

/// `TerminateProcess` failed with `win32`; `exited`: `GetExitCodeProcess` says the process is no longer running (Windows
/// answers ERROR_ACCESS_DENIED for a process that exited before the call).
pub fn terminate_error(win32: u32, exited: bool) -> Errno {
    match win32 {
        ERROR_ACCESS_DENIED if exited => Errno::Esrch,
        ERROR_ACCESS_DENIED => Errno::Eperm,
        n => Errno::Os(n),
    }
}

/// `CTRL_*_EVENT` values of `SetConsoleCtrlHandler`'s routine.
pub const CTRL_C_EVENT: u32 = 0;
pub const CTRL_BREAK_EVENT: u32 = 1;
pub const CTRL_CLOSE_EVENT: u32 = 2;
pub const CTRL_LOGOFF_EVENT: u32 = 5;
pub const CTRL_SHUTDOWN_EVENT: u32 = 6;

/// The signal a console control event delivers.
pub fn ctrl_signal(ctrl: u32) -> Option<i32> {
    match ctrl {
        CTRL_C_EVENT => Some(SIGINT),
        CTRL_BREAK_EVENT => Some(SIGBREAK),
        CTRL_CLOSE_EVENT | CTRL_LOGOFF_EVENT => Some(SIGHUP),
        CTRL_SHUTDOWN_EVENT => Some(SIGTERM),
        _ => None,
    }
}

/// Windows ends the process once the routine returns from this event, handled or not: the routine holds its thread so
/// the listeners get Windows' grace period.
pub fn ctrl_ends_process(ctrl: u32) -> bool { matches!(ctrl, CTRL_CLOSE_EVENT | CTRL_LOGOFF_EVENT | CTRL_SHUTDOWN_EVENT) }

/// Whether `onSignal(signal)` can be honoured.
pub fn handle_check(signal: i32) -> Result<(), Error> {
    match signal {
        SIGINT | SIGBREAK | SIGHUP | SIGTERM => Ok(()),
        SIGKILL => Err(Error::new(Errno::Einval, "EINVAL: SIGKILL cannot be handled")),
        s if signal_name(s).is_some() => Err(unsupported("handling", s)),
        s => Err(Error::new(Errno::Einval, format!("EINVAL: unknown signal {s}"))),
    }
}

/// One child lith-io spawned: its process handle (held until it is reaped, so its pid is not reused meanwhile).
#[derive(Debug)]
pub struct Child<H> {
    pub handle: H,
    pub console_group: bool,
}

/// The children by pid.
#[derive(Debug)]
pub struct Children<H>(HashMap<u32, Arc<Child<H>>>);

impl<H> Default for Children<H> {
    fn default() -> Self { Children(HashMap::new()) }
}

impl<H> Children<H> {
    /// Records a child (a pid recorded again replaces the old entry: that process was reaped, Windows reused its pid).
    pub fn insert(&mut self, pid: u32, handle: H, console_group: bool) { self.0.insert(pid, Arc::new(Child { handle, console_group })); }
    pub fn remove(&mut self, pid: u32) -> bool { self.0.remove(&pid).is_some() }
    /// The child (shared: a kill in flight keeps the handle open while the waiter forgets the pid).
    pub fn get(&self, pid: u32) -> Option<Arc<Child<H>>> { self.0.get(&pid).cloned() }
    pub fn len(&self) -> usize { self.0.len() }
    pub fn is_empty(&self) -> bool { self.0.is_empty() }
}

pub type Callback = Arc<dyn Fn() + Send + Sync>;

/// The `onSignal` listeners.
#[derive(Default)]
pub struct Listeners(Vec<(i32, Callback)>);

impl Listeners {
    pub fn add(&mut self, signal: i32, f: Callback) { self.0.push((signal, f)); }
    /// The listeners of `signal`, in registration order.
    pub fn of(&self, signal: i32) -> Vec<Callback> { self.0.iter().filter(|(s, _)| *s == signal).map(|(_, f)| f.clone()).collect() }
    pub fn is_empty(&self) -> bool { self.0.is_empty() }
}

/// Runs the listeners of a console control event; `true` if there were any (the routine then reports it handled).
pub fn deliver(listeners: &parking_lot::Mutex<Listeners>, ctrl: u32) -> bool {
    let Some(signal) = ctrl_signal(ctrl) else { return false };
    let fs = listeners.lock().of(signal);
    for f in &fs {
        f();
    }
    !fs.is_empty()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use parking_lot::Mutex;

    #[test]
    fn signals_are_nodes_windows_table() {
        let names: Vec<_> = SIGNALS.iter().map(|s| s.0).collect();
        assert_eq!(names, ["SIGHUP", "SIGINT", "SIGILL", "SIGABRT", "SIGFPE", "SIGKILL", "SIGSEGV", "SIGTERM", "SIGBREAK", "SIGWINCH"]);
        assert_eq!(signal_name(21), Some("SIGBREAK"));
        assert_eq!(signal_name(10), None, "SIGUSR1 is not a Windows signal");
    }

    #[test]
    fn kill_follows_libuv_plus_ctrl_break_to_console_groups() {
        assert_eq!(kill_action(0, false), Ok(Action::Probe));
        for s in [SIGTERM, SIGKILL, SIGINT] {
            assert_eq!(kill_action(s, false), Ok(Action::Terminate));
            assert_eq!(kill_action(s, true), Ok(Action::Terminate), "CTRL_C_EVENT cannot target a group: SIGINT terminates");
        }
        assert_eq!(kill_action(SIGBREAK, true), Ok(Action::CtrlBreak));
        let e = kill_action(SIGBREAK, false).unwrap_err();
        assert_eq!(e.errno, Errno::Enosys);
        assert!(e.message.starts_with("ENOSYS: SIGBREAK"));
        for s in [SIGHUP, SIGILL, SIGFPE, SIGSEGV, SIGABRT, SIGWINCH] {
            let e = kill_action(s, true).unwrap_err();
            assert_eq!(e.errno, Errno::Enosys, "{s}");
            assert_eq!(e.message, format!("ENOSYS: sending {} is not supported on Windows", signal_name(s).unwrap()));
        }
        for s in [10, 3, 13, 64] {
            assert_eq!(kill_action(s, false).unwrap_err().errno, Errno::Einval, "{s}");
        }
    }

    #[test]
    fn win32_errors_map_to_esrch_and_eperm() {
        assert_eq!(open_error(ERROR_INVALID_PARAMETER), Errno::Esrch);
        assert_eq!(open_error(ERROR_ACCESS_DENIED), Errno::Eperm);
        assert_eq!(open_error(6), Errno::Os(6));
        assert_eq!(terminate_error(ERROR_ACCESS_DENIED, true), Errno::Esrch);
        assert_eq!(terminate_error(ERROR_ACCESS_DENIED, false), Errno::Eperm);
        assert_eq!(terminate_error(6, true), Errno::Os(6));
        assert_eq!(Errno::Os(6).name(), None);
        assert_eq!(Errno::Esrch.name(), Some("ESRCH"));
    }

    #[test]
    fn console_events_and_handled_signals() {
        assert_eq!(ctrl_signal(CTRL_C_EVENT), Some(SIGINT));
        assert_eq!(ctrl_signal(CTRL_BREAK_EVENT), Some(SIGBREAK));
        assert_eq!(ctrl_signal(CTRL_CLOSE_EVENT), Some(SIGHUP));
        assert_eq!(ctrl_signal(CTRL_LOGOFF_EVENT), Some(SIGHUP));
        assert_eq!(ctrl_signal(CTRL_SHUTDOWN_EVENT), Some(SIGTERM));
        assert_eq!(ctrl_signal(3), None);
        assert!(!ctrl_ends_process(CTRL_C_EVENT) && !ctrl_ends_process(CTRL_BREAK_EVENT));
        assert!(ctrl_ends_process(CTRL_CLOSE_EVENT) && ctrl_ends_process(CTRL_SHUTDOWN_EVENT));
        for s in [SIGINT, SIGBREAK, SIGHUP, SIGTERM] {
            assert_eq!(handle_check(s), Ok(()));
        }
        assert_eq!(handle_check(SIGKILL).unwrap_err().errno, Errno::Einval);
        let e = handle_check(SIGWINCH).unwrap_err();
        assert_eq!((e.errno, e.message.as_str()), (Errno::Enosys, "ENOSYS: handling SIGWINCH is not supported on Windows"));
        assert_eq!(handle_check(10).unwrap_err().errno, Errno::Einval);
    }

    #[test]
    fn children_hold_their_handle_until_forgotten() {
        let mut c: Children<&'static str> = Children::default();
        c.insert(40, "h40", false);
        c.insert(41, "h41", true);
        let held = c.get(41).unwrap();
        assert!(c.remove(41));
        assert!(!c.remove(41));
        assert_eq!((held.handle, held.console_group), ("h41", true), "a kill in flight keeps its handle");
        assert!(c.get(41).is_none());
        c.insert(40, "h40-reused", false);
        assert_eq!(c.get(40).unwrap().handle, "h40-reused");
        assert_eq!(c.len(), 1);
    }

    #[test]
    fn listeners_run_in_order_and_report_whether_handled() {
        let hits = Arc::new(AtomicUsize::new(0));
        let l = Mutex::new(Listeners::default());
        assert!(!deliver(&l, CTRL_C_EVENT), "no listener: Windows' default (end the process)");
        for k in 1..=2 {
            let h = hits.clone();
            l.lock().add(SIGINT, Arc::new(move || { h.fetch_add(k, Ordering::SeqCst); }));
        }
        assert!(deliver(&l, CTRL_C_EVENT));
        assert_eq!(hits.load(Ordering::SeqCst), 3);
        assert!(!deliver(&l, CTRL_BREAK_EVENT));
        assert!(!deliver(&l, 3));
    }
}
