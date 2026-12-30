//! POSIX calls for child processes and signals (feature `process`, Unix): the system calls lith-io's long-lived child processes
//! (`spawn` / `kill` / `alive` / `onSignal` of `lith:process`) need and std has no safe interface for. This is their only
//! `unsafe` (lith-core is the only seam that isolates unsafe); everything public is a safe function:
//!
//! - [`kill`] / [`alive`]: `kill(2)` (`alive` is `kill(pid, 0)`: only ESRCH counts as gone);
//! - [`prepare_child`]: adds a `pre_exec` to a `std::process::Command`: maps a set of this process's fds to the child's 3, 4, …, and optionally `setsid`
//!   (Node's `detached`: new session and process group);
//! - [`on_signal`]: registers a callback for a signal. The handler only writes one byte to a self-pipe (async-signal safe); a background thread reads it and calls the callback
//!   on an ordinary thread (as in Node, a registered signal no longer takes its default action).

use std::io::{self, Read};
use std::os::fd::{AsRawFd, RawFd};
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::process::Command;
use std::sync::atomic::{AtomicI32, Ordering};
use parking_lot::Mutex;
use std::sync::{Arc, OnceLock};

mod group_watch;
pub use group_watch::GroupWatch;

/// Node exposes aliases in addition to POSIX's primary names. Keep the primary
/// name first so a child's exit status reports SIGABRT, never SIGIOT.
pub const SIGNALS: &[(&str, i32)] = &[
    ("SIGHUP", libc::SIGHUP),
    ("SIGINT", libc::SIGINT),
    ("SIGQUIT", libc::SIGQUIT),
    ("SIGILL", libc::SIGILL),
    ("SIGTRAP", libc::SIGTRAP),
    ("SIGABRT", libc::SIGABRT),
    ("SIGIOT", libc::SIGABRT),
    ("SIGBUS", libc::SIGBUS),
    ("SIGFPE", libc::SIGFPE),
    ("SIGKILL", libc::SIGKILL),
    ("SIGUSR1", libc::SIGUSR1),
    ("SIGSEGV", libc::SIGSEGV),
    ("SIGUSR2", libc::SIGUSR2),
    ("SIGPIPE", libc::SIGPIPE),
    ("SIGALRM", libc::SIGALRM),
    ("SIGTERM", libc::SIGTERM),
    ("SIGCHLD", libc::SIGCHLD),
    #[cfg(any(target_os = "linux", target_os = "android"))]
    ("SIGSTKFLT", libc::SIGSTKFLT),
    ("SIGCONT", libc::SIGCONT),
    ("SIGSTOP", libc::SIGSTOP),
    ("SIGTSTP", libc::SIGTSTP),
    ("SIGTTIN", libc::SIGTTIN),
    ("SIGTTOU", libc::SIGTTOU),
    ("SIGURG", libc::SIGURG),
    ("SIGXCPU", libc::SIGXCPU),
    ("SIGXFSZ", libc::SIGXFSZ),
    ("SIGVTALRM", libc::SIGVTALRM),
    ("SIGPROF", libc::SIGPROF),
    ("SIGWINCH", libc::SIGWINCH),
    ("SIGIO", libc::SIGIO),
    #[cfg(any(target_os = "linux", target_os = "android"))]
    ("SIGPOLL", libc::SIGIO),
    #[cfg(any(target_os = "linux", target_os = "android"))]
    ("SIGPWR", libc::SIGPWR),
    #[cfg(target_vendor = "apple")]
    ("SIGINFO", libc::SIGINFO),
    ("SIGSYS", libc::SIGSYS),
];

/// Sends signal `signal` to process `pid` (`kill(2)`).
pub fn kill(pid: i32, signal: i32) -> io::Result<()> {
    if pid <= 0 {
        // 0 and negative numbers are process groups: not part of this interface
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    }
    // SAFETY: kill reads only two integers; pid > 0 names a single process
    let r = unsafe { libc::kill(pid, signal) };
    if r == 0 { Ok(()) } else { Err(io::Error::last_os_error()) }
}

/// Whether process `pid` exists (`kill(pid, 0)`: success or EPERM means yes; only ESRCH means no).
pub fn alive(pid: i32) -> bool {
    match kill(pid, 0) {
        Ok(()) => true,
        Err(e) => e.raw_os_error() != Some(libc::ESRCH) && e.raw_os_error() != Some(libc::EINVAL),
    }
}

/// Adds the child-side preparation to `command` (`pre_exec`, run after std sets up the standard streams and before exec): `fds[i]` becomes the child's fd `3 + i`
/// (close-on-exec fds in this process are fine: the mapped one does not have the flag); `setsid` when `new_session`. The fds in `fds` must be open at spawn
/// time (the caller ensures it; a closed fd stops the child and spawn reports EBADF).
pub fn prepare_child(command: &mut Command, fds: &[RawFd], new_session: bool) {
    if fds.is_empty() && !new_session {
        return;
    }
    let fds: Vec<RawFd> = fds.to_vec();
    // First duplicate every source above all target numbers (close-on-exec temporaries), then dup2 to the targets, so a source overlapping another target is not overwritten early
    let floor = 3 + fds.len() as RawFd;
    let mut temps: Vec<RawFd> = vec![-1; fds.len()];
    let child = move || -> io::Result<()> {
        if new_session {
            // SAFETY: setsid takes no arguments and is async-signal safe in the forked child
            if unsafe { libc::setsid() } < 0 {
                return Err(io::Error::last_os_error());
            }
        }
        for (i, &fd) in fds.iter().enumerate() {
            // SAFETY: fcntl(F_DUPFD_CLOEXEC) only duplicates an fd; async-signal safe
            let t = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, floor) };
            if t < 0 {
                return Err(io::Error::last_os_error());
            }
            temps[i] = t;
        }
        for (i, &t) in temps.iter().enumerate() {
            // SAFETY: dup2 puts the temporary copy at the target number (closing what was there); the new fd is not close-on-exec; async-signal safe
            if unsafe { libc::dup2(t, 3 + i as RawFd) } < 0 {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(())
    };
    // SAFETY: the closure calls only async-signal safe system calls (setsid, fcntl, dup2) and allocates nothing (`temps` is preallocated and only written by index)
    unsafe {
        command.pre_exec(child);
    }
}

/// The program that `command` starts has no signal blocked or ignored, whatever started this one, as with Node: `nohup` ignores SIGHUP,
/// and a server of remote shells may block SIGTERM for all that runs under it.
pub fn default_signals(command: &mut Command) {
    // SAFETY: both calls only read into the structures given.
    let usual = unsafe {
        let mut blocked = std::mem::zeroed();
        libc::pthread_sigmask(libc::SIG_SETMASK, std::ptr::null(), &mut blocked);
        (1..32).all(|n| {
            let mut action: libc::sigaction = std::mem::zeroed();
            // std gives SIGPIPE its default itself
            let ignored = n != libc::SIGPIPE && libc::sigaction(n, std::ptr::null(), &mut action) == 0 && action.sa_sigaction == libc::SIG_IGN;
            libc::sigismember(&blocked, n) != 1 && !ignored
        })
    };
    // without a step of its own before exec, std can start the program without a fork
    if !usual {
        // SAFETY: `reset_signals` is async-signal-safe and allocates nothing.
        unsafe { command.pre_exec(|| { reset_signals(); Ok(()) }) };
    }
}

/// For the child between fork and exec.
///
/// # Safety
/// Drops every handler and the mask of the calling process.
pub(crate) unsafe fn reset_signals() {
    // SAFETY: signal, sigemptyset and sigprocmask are async-signal-safe.
    unsafe {
        for n in 1..32 {
            libc::signal(n, libc::SIG_DFL); // refused for SIGKILL and SIGSTOP, which are never ignored
        }
        let mut none = std::mem::zeroed();
        libc::sigemptyset(&mut none);
        libc::sigprocmask(libc::SIG_SETMASK, &none, std::ptr::null_mut());
    }
}

// ---- Signals --------------------------------------------------------------------------------------------------------

/// Write end of the self-pipe (written by the signal handler); -1: not created yet.
static WRITE_FD: AtomicI32 = AtomicI32::new(-1);

type Callback = Arc<dyn Fn() + Send + Sync>;

struct Registry {
    /// Signals with a handler installed
    installed: Vec<i32>,
    callbacks: Vec<(i32, Callback)>,
    /// Both ends of the self-pipe (kept open)
    _pipe: Option<(UnixStream, UnixStream)>,
}

fn registry() -> &'static Mutex<Registry> {
    static R: OnceLock<Mutex<Registry>> = OnceLock::new();
    R.get_or_init(|| Mutex::new(Registry { installed: Vec::new(), callbacks: Vec::new(), _pipe: None }))
}

extern "C" fn handler(signal: libc::c_int) {
    if let Some(i) = PASSWORD_SIGNALS.iter().position(|&n| n == signal) {
        // All bits are already set while inactive.
        if PENDING.fetch_or(1 << i, Ordering::Relaxed) != -1 { return; }
    }
    let fd = WRITE_FD.load(Ordering::Relaxed);
    if fd < 0 {
        return;
    }
    let byte = signal as u8;
    // SAFETY: reading and restoring errno and write(2) are async-signal safe; the write end is non-blocking, and a full pipe drops this wake-up (the reader thread still reads the earlier ones)
    unsafe {
        let saved = *errno();
        libc::write(fd, (&byte as *const u8).cast(), 1);
        *errno() = saved;
    }
}

// Defer termination (or an onSignal callback) until the terminal is restored.
// -1 = inactive. Otherwise each bit records a signal during this read.
const PASSWORD_SIGNALS: [i32; 4] = [libc::SIGINT, libc::SIGTERM, libc::SIGHUP, libc::SIGQUIT];
static PENDING: AtomicI32 = AtomicI32::new(-1);

pub(crate) struct PasswordSignals(Vec<(i32, libc::sigaction)>);

impl PasswordSignals {
    pub fn install() -> io::Result<Self> {
        let mut guard = Self(Vec::with_capacity(PASSWORD_SIGNALS.len()));
        let r = registry().lock();
        PENDING.store(0, Ordering::Relaxed);
        for n in PASSWORD_SIGNALS {
            if !r.installed.contains(&n) {
                guard.0.push((n, install_handler(n)?));
            }
        }
        Ok(guard)
    }

    pub fn interrupted(&self) -> bool { PENDING.load(Ordering::Relaxed) > 0 }
}

impl Drop for PasswordSignals {
    fn drop(&mut self) {
        let r = registry().lock();
        for (n, old) in &self.0 {
            // An onSignal registered during the read must keep its handler.
            if !r.installed.contains(n) {
                // SAFETY: the action came from sigaction for this same signal.
                unsafe { libc::sigaction(*n, old, std::ptr::null_mut()); }
            }
        }
        let pending = PENDING.swap(-1, Ordering::Relaxed);
        drop(r);
        for (i, signal) in PASSWORD_SIGNALS.into_iter().enumerate() {
            if pending & (1 << i) != 0 {
                let _ = kill(std::process::id() as i32, signal);
            }
        }
    }
}

fn install_handler(signal: i32) -> io::Result<libc::sigaction> {
    // SAFETY: the handler only uses signal-safe operations. Use the alternate
    // stack where available (e.g. Go threads may have very small stacks).
    unsafe {
        let mut old = std::mem::zeroed();
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = handler as *const () as usize;
        action.sa_flags = libc::SA_RESTART | libc::SA_ONSTACK;
        libc::sigemptyset(&mut action.sa_mask);
        if libc::sigaction(signal, &action, &mut old) != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(old)
    }
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
unsafe fn errno() -> *mut libc::c_int {
    unsafe { libc::__error() }
}

#[cfg(target_os = "android")]
unsafe fn errno() -> *mut libc::c_int {
    unsafe { libc::__errno() }
}

#[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
unsafe fn errno() -> *mut libc::c_int {
    unsafe { libc::__errno_location() }
}

fn dispatch(mut read: UnixStream) {
    let mut buf = [0u8; 64];
    loop {
        let n = match read.read(&mut buf) {
            Ok(0) => return,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return,
        };
        for &b in &buf[..n] {
            let signal = i32::from(b);
            let callbacks: Vec<Callback> = registry()
                .lock()
                .callbacks
                .iter()
                .filter(|(s, _)| *s == signal)
                .map(|(_, f)| f.clone())
                .collect();
            for f in callbacks {
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f()));
            }
        }
    }
}

/// Registers callback `f` for `signal` (called on a background thread; several may be registered for one signal and are called in order). The first registration installs the handler:
/// the signal then no longer takes its default action (SIGINT no longer ends the process). Signals that cannot be caught, such as SIGKILL / SIGSTOP, are an error.
pub fn on_signal(signal: i32, f: impl Fn() + Send + Sync + 'static) -> io::Result<()> {
    if !(1..=255).contains(&signal) {
        return Err(io::Error::from_raw_os_error(libc::EINVAL));
    }
    let mut r = registry().lock();
    if r._pipe.is_none() {
        let (read, write) = UnixStream::pair()?;
        write.set_nonblocking(true)?;
        let reader = read.try_clone()?;
        std::thread::Builder::new().name("lith-signals".into()).spawn(move || dispatch(reader))?;
        WRITE_FD.store(write.as_raw_fd(), Ordering::Relaxed);
        r._pipe = Some((read, write));
    }
    if !r.installed.contains(&signal) {
        install_handler(signal)?;
        r.installed.push(signal);
    }
    r.callbacks.push((signal, Arc::new(f)));
    Ok(())
}

pub fn parent_id() -> i32 {
    // SAFETY: getppid takes no arguments.
    unsafe { libc::getppid() }
}

pub fn host_name() -> io::Result<String> {
    Ok(gethostname::gethostname().to_string_lossy().into_owned())
}

pub fn terminal_size(fd: i32) -> Option<(u32, u32)> {
    let mut size = std::mem::MaybeUninit::<libc::winsize>::uninit();
    // SAFETY: on success TIOCGWINSZ initializes the supplied winsize.
    unsafe {
        if libc::ioctl(fd, libc::TIOCGWINSZ, size.as_mut_ptr()) < 0 {
            return None;
        }
        let size = size.assume_init();
        Some((size.ws_col.into(), size.ws_row.into()))
    }
}

pub fn clock(include_suspend: bool) -> io::Result<std::time::Duration> {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    let id = if include_suspend { libc::CLOCK_BOOTTIME } else { libc::CLOCK_MONOTONIC };
    #[cfg(target_vendor = "apple")]
    let id = if include_suspend { libc::CLOCK_MONOTONIC } else { libc::CLOCK_UPTIME_RAW };
    #[cfg(not(any(target_os = "linux", target_os = "android", target_vendor = "apple")))]
    let id = libc::CLOCK_MONOTONIC;
    let mut t = std::mem::MaybeUninit::<libc::timespec>::uninit();
    // SAFETY: clock_gettime initializes t on success.
    let t = unsafe {
        if libc::clock_gettime(id, t.as_mut_ptr()) != 0 {
            return Err(io::Error::last_os_error());
        }
        t.assume_init()
    };
    Ok(std::time::Duration::new(t.tv_sec as u64, t.tv_nsec as u32))
}

#[cfg(any(target_os = "linux", target_os = "android"))]
pub fn memory_bytes(free: bool) -> io::Result<f64> {
    let mut info = std::mem::MaybeUninit::<libc::sysinfo>::uninit();
    // SAFETY: sysinfo fills the provided struct on success.
    let info = unsafe {
        if libc::sysinfo(info.as_mut_ptr()) != 0 {
            return Err(io::Error::last_os_error());
        }
        info.assume_init()
    };
    let pages = if free { info.freeram } else { info.totalram };
    Ok(pages as f64 * info.mem_unit as f64)
}

#[cfg(target_vendor = "apple")]
// libc points to the mach2 crate for the two Mach calls; they are stable and not worth a dependency.
#[allow(deprecated)]
pub fn memory_bytes(free: bool) -> io::Result<f64> {
    // SAFETY: both queries provide an output of the requested size, with no new value.
    unsafe {
        if free {
            unsafe extern "C" {
                fn mach_port_deallocate(task: libc::mach_port_t, name: libc::mach_port_t) -> libc::kern_return_t;
            }
            // Older kernels may fill only the leading revision of the structure.
            let mut stats = std::mem::MaybeUninit::<libc::vm_statistics_data_t>::zeroed();
            let mut count = (std::mem::size_of_val(&stats) / std::mem::size_of::<libc::integer_t>()) as u32;
            let host = libc::mach_host_self();
            let status = libc::host_statistics(host, libc::HOST_VM_INFO, stats.as_mut_ptr().cast(), &mut count);
            // mach_host_self grants a send right on each call, including failed queries.
            mach_port_deallocate(libc::mach_task_self(), host);
            if status != 0 {
                return Err(io::Error::other("host_statistics failed"));
            }
            let page_size = libc::sysconf(libc::_SC_PAGESIZE);
            if page_size < 0 { return Err(io::Error::last_os_error()); }
            return Ok(stats.assume_init().free_count as f64 * page_size as f64);
        }
        let mut bytes = 0u64;
        let mut size = std::mem::size_of_val(&bytes);
        if libc::sysctlbyname(c"hw.memsize".as_ptr(), (&mut bytes as *mut u64).cast(), &mut size, std::ptr::null_mut(), 0) != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(bytes as f64)
    }
}

#[cfg(not(any(target_os = "linux", target_os = "android", target_vendor = "apple")))]
pub fn memory_bytes(_free: bool) -> io::Result<f64> {
    Err(io::Error::from(io::ErrorKind::Unsupported))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::process::ExitStatusExt;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn kill_and_alive() {
        assert!(alive(std::process::id() as i32));
        let mut c = Command::new("sleep");
        default_signals(&mut c);
        let mut child = c.arg("10").spawn().unwrap();
        let pid = child.id() as i32;
        assert!(alive(pid));
        kill(pid, libc::SIGTERM).unwrap();
        let status = child.wait().unwrap();
        assert_eq!(status.signal(), Some(libc::SIGTERM));
        assert!(!alive(pid));
        assert!(kill(0, libc::SIGTERM).is_err());
    }

    #[test]
    fn a_program_hears_the_signals_that_what_started_it_blocked() {
        std::thread::spawn(|| // SAFETY: signal sets on this stack; the mask is that of this thread.
            unsafe {
                let (mut one, mut now) = (std::mem::zeroed(), std::mem::zeroed());
                libc::sigemptyset(&mut one);
                libc::sigaddset(&mut one, libc::SIGTERM);
                libc::pthread_sigmask(libc::SIG_BLOCK, &one, std::ptr::null_mut());
                crate::platform::unblock_signals();
                libc::pthread_sigmask(libc::SIG_SETMASK, std::ptr::null(), &mut now);
                assert_eq!(libc::sigismember(&now, libc::SIGTERM), 0);
            }).join().unwrap();
    }

    #[test]
    fn fds_become_3_and_up_and_setsid() {
        let (a, mut a_peer) = UnixStream::pair().unwrap();
        let (b, mut b_peer) = UnixStream::pair().unwrap();
        let mut c = Command::new("sh");
        c.args(["-c", "echo three >&3; echo four >&4; ps -o pgid= -p $$ | tr -d ' ' >&3; echo $$ >&3"]);
        prepare_child(&mut c, &[b.as_raw_fd(), a.as_raw_fd()], true);
        let mut child = c.spawn().unwrap();
        drop((a, b));
        assert!(child.wait().unwrap().success());
        let (mut three, mut four) = (String::new(), String::new());
        b_peer.read_to_string(&mut three).unwrap();
        a_peer.read_to_string(&mut four).unwrap();
        let lines: Vec<&str> = three.lines().collect();
        assert_eq!(lines[0], "three");
        assert_eq!(lines[1], lines[2], "the child leads its own process group");
        assert_eq!(four, "four\n");
    }

    #[test]
    fn password_replays_each_pending_signal_once() {
        let (tx, rx) = mpsc::channel();
        for signal in [libc::SIGINT, libc::SIGTERM] {
            let tx = tx.clone();
            on_signal(signal, move || { let _ = tx.send(signal); }).unwrap();
        }
        let guard = PasswordSignals::install().unwrap();
        handler(libc::SIGINT);
        handler(libc::SIGTERM);
        handler(libc::SIGINT);
        assert!(guard.interrupted());
        assert!(rx.try_recv().is_err());
        drop(guard);
        let mut got = [(); 2].map(|_| rx.recv_timeout(Duration::from_secs(5)).unwrap());
        got.sort();
        assert_eq!(got, [libc::SIGINT, libc::SIGTERM]);
        assert!(rx.recv_timeout(Duration::from_millis(100)).is_err());
    }

    #[test]
    fn signals_reach_callbacks() {
        let (tx, rx) = mpsc::channel();
        let tx = Mutex::new(tx);
        on_signal(libc::SIGUSR2, move || {
            let _ = tx.lock().send(());
        })
        .unwrap();
        kill(std::process::id() as i32, libc::SIGUSR2).unwrap();
        rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert!(on_signal(libc::SIGKILL, || {}).is_err());
    }

    #[test]
    fn a_handler_leaves_the_stack_of_the_thread_alone() {
        const UNUSED: u8 = 0xa5;
        on_signal(libc::SIGUSR1, || {}).unwrap();
        let used = std::thread::spawn(|| {
            let mut stack = vec![UNUSED; 64 << 10];
            let alternate = libc::stack_t { ss_sp: stack.as_mut_ptr().cast(), ss_flags: 0, ss_size: stack.len() };
            // SAFETY: the stack outlives its registration, which ends before anything else reads it.
            unsafe {
                let mut previous: libc::stack_t = std::mem::zeroed();
                assert_eq!(libc::sigaltstack(&alternate, &mut previous), 0);
                assert_eq!(libc::raise(libc::SIGUSR1), 0);
                assert_eq!(libc::sigaltstack(&previous, std::ptr::null_mut()), 0);
            }
            stack.iter().any(|b| *b != UNUSED)
        });
        assert!(used.join().unwrap(), "the handler ran on the thread's own stack");
    }
}

#[test]
fn dispatch_survives_panicking_listener() {
    use std::io::Write;
    let (read, mut write) = UnixStream::pair().unwrap();
    let calls = Arc::new(AtomicI32::new(0));
    let counter = calls.clone();
    fn panicking_listener() { panic!("listener") }
    // Zero cannot be registered through on_signal.
    registry().lock().callbacks.extend([
        (0, Arc::new(panicking_listener) as Callback),
        (0, Arc::new(move || { counter.fetch_add(1, Ordering::Relaxed); }) as Callback),
    ]);
    write.write_all(&[0, 0]).unwrap();
    drop(write);
    dispatch(read);
    registry().lock().callbacks.retain(|(s, _)| *s != 0);
    assert_eq!(calls.load(Ordering::Relaxed), 2);
}

/// Readiness of a descriptor that can be empty (a pipe, a terminal, a socket): epoll refuses regular files.
pub fn watch_readable(fd: std::os::fd::OwnedFd) -> std::io::Result<tokio::io::unix::AsyncFd<std::os::fd::OwnedFd>> {
    // SAFETY: the AsyncFd owns the descriptor, so it stays open while registered; the caller only waits on it.
    Ok(unsafe { tokio::io::unix::AsyncFd::register(fd) }?)
}
