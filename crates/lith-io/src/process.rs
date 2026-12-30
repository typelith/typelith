//! Child processes (spawnSync / spawnAsync / spawnPiped of `lith:process`, packages/std/src/lith/process.ts): only `std::process`,
//! blocking calls; the async versions are run by `lith` on tokio's blocking pool.
//!
//! - [`Spec`]: command, arguments, directory, environment (when given it is the complete environment, like Node's `env` option) and the mode of each standard stream;
//! - [`output`]: run to completion and collect the piped output (`spawnSync`);
//! - [`Piped`]: a long-lived child with piped standard input / output, read and written synchronously (the message channel of the checker `--api`); standard output is drained continuously by a background thread,
//!   so a large write and an echoing child cannot deadlock each other.
//!
//! Failure (command not found, not executable) is [`SpawnError`]: a POSIX error name; `lith` builds Node's `spawnSync <cmd> ENOENT`.

use std::io::{self, Read, Write};
#[cfg(unix)]
use std::os::fd::AsRawFd;
#[cfg(unix)]
use std::os::unix::net::UnixStream as Channel;
// Windows has no socketpair-style duplex channel (`spawn_duplex` reports ENOSYS): this type is a placeholder and is never constructed
#[cfg(windows)]
use std::net::TcpStream as Channel;
use std::collections::VecDeque;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use parking_lot::{Condvar, Mutex, MutexGuard};
use std::sync::Arc;

use crate::errno_name;
use lith_core::kernel::SysError;

/// Destination of a standard stream (the three strings of Node's `stdio` option).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Pipe,
    Inherit,
    Ignore,
}

impl Mode {
    /// Node's `stdio` strings ("pipe" / "inherit" / "ignore"); others are rejected.
    pub fn parse(name: &str) -> Option<Mode> {
        match name {
            "pipe" => Some(Mode::Pipe),
            "inherit" => Some(Mode::Inherit),
            "ignore" => Some(Mode::Ignore),
            _ => None,
        }
    }
    fn stdio(self) -> Stdio {
        match self {
            Mode::Pipe => Stdio::piped(),
            Mode::Inherit => Stdio::inherit(),
            Mode::Ignore => Stdio::null(),
        }
    }
}

/// Everything needed to start a child process.
#[derive(Debug, Clone)]
pub struct Spec {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    /// With `Some` the child has only these variables ("K=V"); with `None` it inherits this process's environment.
    pub env: Option<Vec<String>>,
    pub stdin: Mode,
    pub stdout: Mode,
    pub stderr: Mode,
}

/// Could not start: POSIX error name (ENOENT, EACCES …).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SpawnError {
    pub code: &'static str,
    pub errno: Option<i32>,
}

impl SpawnError {
    pub(crate) fn of(e: &io::Error) -> SpawnError {
        let code = match e.raw_os_error() {
            Some(n) => errno_name(n),
            None => match e.kind() {
                io::ErrorKind::NotFound => "ENOENT",
                io::ErrorKind::PermissionDenied => "EACCES",
                io::ErrorKind::InvalidInput => "EINVAL",
                _ => "E_UNKNOWN",
            },
        };
        SpawnError { code, errno: e.raw_os_error().map(|n| -n) }
    }
}

pub(crate) fn command(spec: &Spec) -> Result<Command, SpawnError> {
    if spec.command.contains('\0') || spec.args.iter().any(|a| a.contains('\0')) {
        return Err(SpawnError { code: "EINVAL", errno: None });
    }
    let mut c = Command::new(&spec.command);
    c.args(&spec.args);
    if let Some(dir) = &spec.cwd {
        c.current_dir(dir);
    }
    if let Some(env) = &spec.env {
        c.env_clear();
        for kv in env {
            match kv.split_once('=') {
                Some((k, v)) if !k.is_empty() => c.env(k, v),
                _ => continue,
            };
        }
    } else {
        // Only the explicit dev target receives the endpoint and key.
        for &key in lith_core::hot_hook::DEV_ENV { c.env_remove(key); }
    }
    c.stdin(spec.stdin.stdio()).stdout(spec.stdout.stdio()).stderr(spec.stderr.stdio());
    #[cfg(unix)]
    lith_core::process::default_signals(&mut c);
    Ok(c)
}

/// How the child ended (Node's `status` and `signal`): a normal exit has an exit code, termination by signal has a signal name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Exit {
    Code(i32),
    Signal(String),
}

impl Exit {
    pub fn of(status: ExitStatus) -> Exit {
        if let Some(code) = status.code() {
            return Exit::Code(code);
        }
        #[cfg(unix)]
        if let Some(n) = std::os::unix::process::ExitStatusExt::signal(&status) {
            return Exit::Signal(signal_name(n));
        }
        Exit::Code(1)
    }
}

#[cfg(unix)]
pub use lith_core::process::SIGNALS;
/// Signal names Node knows on Windows (libuv's numbers). What they can do is in `lith_core::winproc`: `SIGTERM` / `SIGKILL` / `SIGINT` are
/// `TerminateProcess`; `onSignal` takes `SIGINT` / `SIGBREAK` / `SIGHUP` / `SIGTERM` (console control events); the rest report ENOSYS.
#[cfg(windows)]
pub use lith_core::winproc::SIGNALS;

/// A `lith_core::winproc` failure as lith-io's error: its POSIX name (errno from the MSVC CRT table), or a Win32 error
/// named through [`errno_name`].
#[cfg(windows)]
fn win_error(syscall: &'static str, e: lith_core::winproc::Error) -> SysError {
    use crate::errno::posix;
    use lith_core::winproc::Errno;
    let (code, errno) = match e.errno {
        Errno::Esrch => ("ESRCH", posix::ESRCH),
        Errno::Eperm => ("EPERM", posix::EPERM),
        Errno::Enosys => ("ENOSYS", posix::ENOSYS),
        Errno::Einval => ("EINVAL", posix::EINVAL),
        Errno::Os(n) => (errno_name(n as i32), n as i32),
    };
    let message = if e.message.starts_with(code) { e.message } else { format!("{code}: {}", e.message) };
    SysError { errno: Some(-errno), ..SysError::new(code, syscall, message) }
}

pub fn signal_name(n: i32) -> String {
    SIGNALS.iter().find(|&&(_, code)| code == n)
        .map(|&(name, _)| name.to_owned()).unwrap_or_else(|| format!("SIG{n}"))
}

pub fn signal_number(name: &str) -> Option<i32> {
    SIGNALS.iter().find(|&&(key, _)| key == name).map(|&(_, code)| code)
}

/// A finished child: pid, how it exited, and the standard output and error received through pipes (empty when not piped).
#[derive(Debug)]
pub struct Output {
    pub pid: u32,
    pub exit: Exit,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

/// Starts a child, writes `input` to its standard input (when piped; closed afterwards), waits for exit and collects output (Node's `spawnSync`).
/// Input is written on another thread, so large input and large output cannot deadlock.
pub fn output(spec: &Spec, input: &[u8]) -> Result<Output, SpawnError> {
    let mut child = command(spec)?.spawn().map_err(|e| SpawnError::of(&e))?;
    let pid = child.id();
    // Join before the caller releases its borrowed input window, even on wait errors.
    let out = std::thread::scope(|scope| {
        if let Some(mut stdin) = child.stdin.take() {
            scope.spawn(move || {
                // EPIPE when the child exits without reading: not an error, as in Node
                let _ = stdin.write_all(input);
            });
        }
        child.wait_with_output()
    }).map_err(|e| SpawnError::of(&e))?;
    Ok(Output { pid, exit: Exit::of(out.status), stdout: out.stdout, stderr: out.stderr })
}

/// A long-lived child with piped standard input / output (standard error as `Spec::stderr` says). Reads and writes block the calling thread.
///
/// A background thread drains standard output into [`Stdout`] and read calls take only from there (as the Node reference implementation keeps reading on its event loop). Otherwise
/// a child like cat that echoes while reading would wait on us, and we on it, once one write exceeds the capacity of the two pipes: it blocks on its full standard output and stops reading standard input,
/// we block on the full standard input and do not read its output (on Linux, after a user's pipe pages exceed `pipe-user-pages-soft` new pipes are only
/// 8 KiB, so a frame of a few dozen KiB would hang).
pub struct Piped {
    pid: u32,
    child: Mutex<Option<Child>>,
    stdin: Mutex<Option<ChildStdin>>,
    stdout: Arc<Stdout>,
}

/// Standard output read by the background thread and not yet taken.
struct Stdout {
    state: Mutex<Ahead>,
    ready: Condvar,
}

#[derive(Default)]
struct Ahead {
    bytes: VecDeque<u8>,
    /// The pipe reached end of file or reading failed (error in `error`): no more bytes will come.
    ended: bool,
    error: Option<SysError>,
    /// [`Piped`] was dropped: the background thread stops taking data and closes the pipe (further writes by the child get EPIPE).
    abandoned: bool,
}

impl Stdout {
    /// Waits until `ready(bytes present)` holds or no more bytes can come.
    fn wait_until(&self, ready: impl Fn(&Ahead) -> bool) -> MutexGuard<'_, Ahead> {
        let mut g = self.state.lock();
        while !ready(&g) && !g.ended {
            self.ready.wait(&mut g);
        }
        g
    }
}

/// Background thread: reads the child's standard output into `out` until end of file, a read error, or [`Piped`] is dropped.
fn pump(mut pipe: ChildStdout, out: Arc<Stdout>) {
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let r = pipe.read(&mut buf);
        let mut g = out.state.lock();
        match r {
            Ok(0) => g.ended = true,
            Ok(_) if g.abandoned => return,
            Ok(n) => g.bytes.extend(&buf[..n]),
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => {
                g.error = Some(pipe_error("read", &e));
                g.ended = true;
            }
        }
        let ended = g.ended;
        drop(g);
        out.ready.notify_all();
        if ended {
            return;
        }
    }
}

/// Takes `n` bytes from the front (`n` does not exceed what is there): the ring buffer has at most two segments, copied once each (not byte by byte through `drain().collect()`).
fn take_front(bytes: &mut VecDeque<u8>, n: usize) -> Vec<u8> {
    let (head, tail) = bytes.as_slices();
    let first = n.min(head.len());
    let mut out = Vec::with_capacity(n);
    out.extend_from_slice(&head[..first]);
    out.extend_from_slice(&tail[..n - first]);
    bytes.drain(..n);
    out
}

pub(crate) fn pipe_error(syscall: &'static str, e: &io::Error) -> SysError {
    let cause = SpawnError::of(e);
    SysError { errno: cause.errno, ..SysError::new(cause.code, syscall, format!("{}: {e}", cause.code)) }
}

impl Piped {
    pub fn spawn(spec: &Spec) -> Result<Piped, SpawnError> {
        let spec = Spec { stdin: Mode::Pipe, stdout: Mode::Pipe, ..spec.clone() };
        let mut child = command(&spec)?.spawn().map_err(|e| SpawnError::of(&e))?;
        let (stdin, pipe) = (child.stdin.take(), child.stdout.take());
        let stdout = Arc::new(Stdout { state: Mutex::new(Ahead::default()), ready: Condvar::new() });
        match pipe {
            Some(pipe) => {
                let out = stdout.clone();
                let thread = std::thread::Builder::new().name("lith-piped-stdout".into()).stack_size(128 * 1024);
                let started = thread.spawn(move || pump(pipe, out));
                if let Err(e) = started {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(SpawnError::of(&e));
                }
            }
            None => stdout.state.lock().ended = true,
        }
        Ok(Piped { pid: child.id(), child: Mutex::new(Some(child)), stdin: Mutex::new(stdin), stdout })
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// Writes all bytes. Fails when standard input is closed.
    pub fn write(&self, data: &[u8]) -> Result<(), SysError> {
        let mut g = self.stdin.lock();
        let w = g.as_mut().ok_or_else(|| SysError::new("EPIPE", "write", "EPIPE: the child's stdin is closed"))?;
        w.write_all(data).and_then(|_| w.flush()).map_err(|e| pipe_error("write", &e))
    }

    /// Closes the child's standard input (it reads end of file). Closing again is not an error.
    pub fn close_stdin(&self) {
        self.stdin.lock().take();
    }

    /// At most `max` bytes, waiting for at least 1; empty means end of file (the child closed standard output or exited).
    pub fn read(&self, max: usize) -> Result<Vec<u8>, SysError> {
        let mut g = self.stdout.wait_until(|a| !a.bytes.is_empty());
        if g.bytes.is_empty() {
            return match &g.error {
                Some(e) => Err(e.clone()),
                None => Ok(Vec::new()),
            };
        }
        let n = max.max(1).min(g.bytes.len());
        Ok(take_front(&mut g.bytes, n))
    }

    /// Exactly `n` bytes; fails if end of file comes first (a message frame cut in half; the bytes present are left for later reads).
    pub fn read_exact(&self, n: usize) -> Result<Vec<u8>, SysError> {
        let mut g = self.stdout.wait_until(|a| a.bytes.len() >= n);
        if g.bytes.len() < n {
            return Err(match &g.error {
                Some(e) => e.clone(),
                None => SysError::new("EOF", "read", format!("EOF: the child's stdout ended before {n} bytes")),
            });
        }
        Ok(take_front(&mut g.bytes, n))
    }

    /// Closes standard input and waits for the child to exit (no reads afterwards); returns how it ended ([`Exit`]).
    pub fn wait(&self) -> Result<Exit, SysError> {
        self.close_stdin();
        let mut g = self.child.lock();
        let child = g.as_mut().ok_or_else(|| SysError::new("ECHILD", "wait", "ECHILD: the child was already reaped"))?;
        let status = child.wait().map_err(|e| pipe_error("wait", &e))?;
        Ok(Exit::of(status))
    }

    /// Force kill (SIGKILL; an already exited child is not an error).
    pub fn kill(&self) -> Result<(), SysError> {
        let mut g = self.child.lock();
        let Some(child) = g.as_mut() else { return Ok(()) };
        match child.kill() {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == io::ErrorKind::InvalidInput => Ok(()),
            Err(e) => Err(pipe_error("kill", &e)),
        }
    }
}

impl Drop for Piped {
    /// A child without wait: close standard input, stop taking standard output (the background thread closes the pipe on the next chunk) and reap it, leaving no zombie (it exits
    /// by itself on end of file or EPIPE).
    fn drop(&mut self) {
        self.stdin.get_mut().take();
        {
            let mut g = self.stdout.state.lock();
            g.abandoned = true;
            g.bytes = VecDeque::new();
        }
        let Some(mut child) = self.child.get_mut().take() else { return };
        if let Ok(None) = child.try_wait() {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
    }
}

// ---- Long-lived children, signals, small things of this process (spawn / alive / onSignal / sleepSync of lith:process) ----

/// Whether process `pid` exists (`kill(pid, 0)`: only "no such process" means no; a process we may not signal exists too).
/// Windows: `OpenProcess` + `GetExitCodeProcess` (children started by this process use their registered handle).
pub fn alive(pid: i32) -> bool {
    #[cfg(unix)]
    return pid > 0 && lith_core::process::alive(pid);
    #[cfg(windows)]
    return pid > 0 && lith_core::winproc::alive(pid);
}

/// Sends `signal` to process `pid` (Node's `process.kill(pid, signal)`). For Windows see `lith_core::winproc`: children of this process use the registered
/// handle, others `OpenProcess`; no such process is ESRCH, no permission EPERM, an unsupported signal ENOSYS.
pub fn send_signal(pid: i32, signal: i32) -> Result<(), SysError> {
    #[cfg(unix)]
    return lith_core::process::kill(pid, signal).map_err(|e| {
        let cause = SpawnError::of(&e);
        SysError { errno: cause.errno, ..SysError::new(cause.code, "kill", e.to_string()) }
    });
    #[cfg(windows)]
    return lith_core::winproc::kill(pid, signal).map_err(|e| win_error("kill", e));
}

pub(crate) fn duration_from_ms(ms: f64) -> std::time::Duration {
    if ms > 0. && ms.is_finite() {
        std::time::Duration::try_from_secs_f64(ms / 1000.).unwrap_or(std::time::Duration::MAX)
    } else {
        std::time::Duration::ZERO
    }
}

/// Suspends this thread for `ms` milliseconds (negative and NaN count as 0).
pub fn sleep_ms(ms: f64) {
    let d = duration_from_ms(ms);
    if !d.is_zero() {
        std::thread::sleep(d);
    }
}

/// Calls `f` on a background thread when signal `name` ("SIGINT" …) arrives (the signal then no longer takes its default action). Fails for an unknown name or when no handler can be installed
/// (SIGKILL, SIGSTOP).
pub fn on_signal(name: &str, f: impl Fn() + Send + Sync + 'static) -> Result<(), SysError> {
    let n = signal_number(name).ok_or_else(|| SysError::new("EINVAL", "signal", format!("unknown signal {name:?}")))?;
    #[cfg(unix)]
    return lith_core::process::on_signal(n, f).map_err(|e| SysError { message: format!("cannot handle {name}: {e}"), ..pipe_error("signal", &e) });
    #[cfg(windows)]
    return lith_core::winproc::on_signal(n, f).map_err(|e| win_error("signal", e));
}

use crate::blocking;

/// The worker can lend its executor slot while a pipe is blocked. No intermediary
/// queue or read-ahead thread: the stream consumer applies backpressure directly.
pub struct PipeReader<R>(pub R);

impl<R: Read + Unpin> tokio::io::AsyncRead for PipeReader<R> {
    fn poll_read(mut self: Pin<&mut Self>, _: &mut Context<'_>, buf: &mut tokio::io::ReadBuf<'_>) -> Poll<io::Result<()>> {
        let n = blocking(|| self.0.read(buf.initialize_unfilled()))?;
        buf.advance(n);
        Poll::Ready(Ok(()))
    }
}

/// The standard input as a stream that waits for data before it reads: a read cancelled while nothing has arrived takes
/// nothing, so what comes next is the next reader's. (Windows has no readiness for a console or a pipe: [`PipeReader`].)
#[cfg(unix)]
pub struct Input<F = std::io::Stdin> {
    source: F,
    watch: Option<tokio::io::unix::AsyncFd<std::os::fd::OwnedFd>>,
    /// The wait before looking again at a source that has no readiness events.
    nap: Option<Pin<Box<tokio::time::Sleep>>>,
}

#[cfg(unix)]
enum Ready {
    Now,
    /// Readiness events will tell when.
    Watch,
    /// macOS serves a device node such as `/dev/tty` with neither poll nor kqueue (both refuse it), only with select.
    Look,
}

#[cfg(unix)]
impl<F: std::os::fd::AsFd> Input<F> {
    pub fn new(source: F) -> Self {
        Self { source, watch: None, nap: None }
    }
    /// Whether data, or the end of it, is there to read.
    fn ready(&self) -> io::Result<Ready> {
        use nix::poll::{poll, PollFd, PollFlags, PollTimeout};
        use nix::sys::{select::{select, FdSet}, time::TimeVal};
        let fd = self.source.as_fd();
        let mut polled = [PollFd::new(fd, PollFlags::POLLIN)];
        let events = poll(&mut polled, PollTimeout::ZERO)?;
        // an invalid request on an open descriptor is a device poll cannot serve; a closed one reads as ended
        if polled[0].revents().is_some_and(|r| r.contains(PollFlags::POLLNVAL))
            && nix::fcntl::fcntl(fd, nix::fcntl::FcntlArg::F_GETFD).is_ok()
        {
            let mut set = FdSet::new();
            set.insert(fd);
            let found = select(None, &mut set, None, None, &mut TimeVal::new(0, 0))?;
            return Ok(if found > 0 { Ready::Now } else { Ready::Look });
        }
        Ok(if events > 0 { Ready::Now } else { Ready::Watch })
    }
}

#[cfg(unix)]
impl<F: std::os::fd::AsFd + Unpin> tokio::io::AsyncRead for Input<F> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut tokio::io::ReadBuf<'_>) -> Poll<io::Result<()>> {
        loop {
            match self.ready()? {
                Ready::Now => {
                    let read = blocking(|| {
                        // readPassword holds this lock while it reads: look again once it is our turn
                        let _turn = io::stdin().lock();
                        if !matches!(self.ready()?, Ready::Now) { return Ok(None); }
                        match nix::unistd::read(self.source.as_fd(), buf.initialize_unfilled()) {
                            // a closed standard input reads as ended, as `std::io::stdin` has it
                            Err(nix::errno::Errno::EBADF) => Ok(Some(0)),
                            Err(nix::errno::Errno::EAGAIN | nix::errno::Errno::EINTR) => Ok(None),
                            read => read.map(Some).map_err(io::Error::from),
                        }
                    })?;
                    if let Some(n) = read {
                        buf.advance(n);
                        return Poll::Ready(Ok(()));
                    }
                }
                Ready::Watch => {
                    // only a source that can be empty is registered (epoll refuses regular files)
                    if self.watch.is_none() {
                        let fd = self.source.as_fd().try_clone_to_owned()?;
                        self.watch = Some(lith_core::process::watch_readable(fd)?);
                    }
                    std::task::ready!(self.watch.as_ref().expect("just registered").poll_read_ready(cx))?.clear_ready();
                }
                Ready::Look => {
                    let nap = self.nap.get_or_insert_with(|| Box::pin(tokio::time::sleep(std::time::Duration::from_millis(50))));
                    std::task::ready!(std::future::Future::poll(nap.as_mut(), cx));
                    self.nap = None;
                }
            }
        }
    }
}

pub struct PipeWriter<W = ChildStdin>(Option<W>);

impl<W> PipeWriter<W> {
    pub(crate) fn new(pipe: W) -> Self { Self(Some(pipe)) }
}

impl<W: Write + Unpin> tokio::io::AsyncWrite for PipeWriter<W> {
    fn poll_write(mut self: Pin<&mut Self>, _: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        let pipe = self.0.as_mut().ok_or(io::ErrorKind::BrokenPipe)?;
        Poll::Ready(blocking(|| pipe.write(buf)))
    }

    fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        // The pipe is unbuffered.
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.0.take();
        Poll::Ready(Ok(()))
    }
}

/// Options of [`Running`]: command and the three standard streams, extra fds, detached.
#[derive(Debug, Clone)]
pub struct ChildSpec {
    pub spec: Spec,
    /// Explicitly passed descriptors follow the child's three standard streams in order.
    pub fds: Vec<i32>,
    /// New session and process group (Node's `detached`: this process may exit first; the terminal's Ctrl-C is not sent to it)
    pub detached: bool,
    /// The child leads a process tree [`Running::kill_tree`] can end. Unix: its own process group. Windows: a job object, which
    /// also ends the whole tree when this program ends, however that happens.
    pub group: bool,
    /// End the group even if this process dies without running cleanup.
    pub kill_on_parent_exit: bool,
}

/// What `kill` and the waiter share on Unix.
#[cfg(unix)]
#[derive(Default)]
struct Leader {
    /// Reaped: the pid may name another process from now on.
    reaped: bool,
    /// It has exited but is kept unreaped while its group still has processes, so its pid (their group's id) stays theirs.
    held: Option<Child>,
    /// Nobody can signal the tree any more.
    released: bool,
    /// Processes of the tree outside its group.
    known: Vec<crate::process_tree::Known>,
}

#[cfg(unix)]
impl Leader {
    fn reap(&mut self, mut child: Child) {
        let _ = child.wait();
        self.reaped = true;
    }
}

/// A started long-lived child (part of Node's `ChildProcess`: pid, kill, exit notification). A background thread waits for its exit and calls the callback.
pub struct Running {
    input: Option<ChildStdin>,
    output: Option<ChildStdout>,
    error: Option<ChildStderr>,
    pid: u32,
    group: bool,
    started: Option<String>,
    channel: Option<Mutex<Channel>>,
    #[cfg(unix)]
    leader: Arc<Mutex<Leader>>,
    /// Already reaped (no more signals to this pid: it may be another process by now)
    #[cfg(windows)]
    reaped: Arc<Mutex<bool>>,
    #[cfg(windows)]
    job: Option<Arc<lith_core::winproc::Job>>,
    /// Windows: the signal `kill` ended it with (like libuv's `exit_signal`: the exit reports this signal rather than exit code 1); 0 = none
    #[cfg(windows)]
    signaled: Arc<std::sync::atomic::AtomicI32>,
}

fn channel_timeout() -> SysError {
    SysError::new("ETIMEDOUT", "read", "ETIMEDOUT: child channel read timed out")
}

fn time_left(limit: std::time::Duration, elapsed: std::time::Duration) -> Result<std::time::Duration, SysError> {
    if elapsed >= limit { return Err(channel_timeout()); }
    Ok(limit - elapsed)
}

impl Running {
    /// The owned duplex endpoint is inherited after explicitly supplied descriptors.
    pub fn spawn_duplex(spec: &ChildSpec, on_exit: impl FnOnce(Exit) + Send + 'static) -> Result<Running, SpawnError> {
        Self::spawn_streamed(spec, true, on_exit)
    }

    pub fn spawn_streamed(spec: &ChildSpec, duplex: bool, on_exit: impl FnOnce(Exit) + Send + 'static) -> Result<Running, SpawnError> {
        if !duplex {
            return Self::start(spec, on_exit);
        }
        #[cfg(unix)]
        {
            let (parent, child) = Channel::pair().map_err(|e| SpawnError::of(&e))?;
            let mut spec = spec.clone();
            spec.fds.push(child.as_raw_fd());
            let mut running = Self::start(&spec, on_exit)?;
            running.channel = Some(Mutex::new(parent));
            Ok(running)
        }
        #[cfg(windows)]
        {
            let _ = on_exit;
            Err(SpawnError { code: "ENOSYS", errno: None })
        }
    }

    /// Read exactly `length` bytes. With a `timeout`, give up with an `ETIMEDOUT` error once
    /// no complete message arrived in time; bytes read so far are lost, so the caller must
    /// stop using the channel.
    pub fn channel_read(&self, length: usize, timeout: Option<std::time::Duration>) -> Result<Vec<u8>, SysError> {
        let channel = self.channel.as_ref().ok_or_else(|| SysError::new("EBADF", "read", "child has no duplex channel"))?;
        let mut stream = channel.lock();
        // one deadline for the whole message, however many pieces it comes in
        let started = std::time::Instant::now();
        let mut bytes = vec![0; length];
        let mut filled = 0;
        while filled < length {
            let left = timeout.map(|limit| time_left(limit, started.elapsed())).transpose()?;
            stream.set_read_timeout(left).map_err(|e| pipe_error("setsockopt", &e))?;
            match stream.read(&mut bytes[filled..]) {
                Ok(0) => return Err(pipe_error("read", &io::Error::new(io::ErrorKind::UnexpectedEof, "failed to fill whole buffer"))),
                Ok(n) => filled += n,
                Err(e) => match e.kind() {
                    io::ErrorKind::Interrupted => {}
                    io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut => return Err(channel_timeout()),
                    _ => return Err(pipe_error("read", &e)),
                },
            }
        }
        Ok(bytes)
    }

    pub fn channel_write(&self, bytes: &[u8]) -> Result<(), SysError> {
        let channel = self.channel.as_ref().ok_or_else(|| SysError::new("EBADF", "write", "child has no duplex channel"))?;
        channel.lock().write_all(bytes).map_err(|e| pipe_error("write", &e))
    }

    /// Starts `spec`; `on_exit` is called on a background thread when it ends (exactly once). A start failure reports [`SpawnError`] (`on_exit` is not called).
    pub fn spawn(spec: &ChildSpec, on_exit: impl FnOnce(Exit) + Send + 'static) -> Result<Running, SpawnError> {
        let s = &spec.spec;
        if [s.stdin, s.stdout, s.stderr].contains(&Mode::Pipe) {
            return Err(SpawnError { code: "EINVAL", errno: None });
        }
        Self::start(spec, on_exit)
    }

    pub fn take_input(&mut self) -> Option<PipeWriter> {
        self.input.take().map(PipeWriter::new)
    }

    pub fn take_output(&mut self) -> Option<PipeReader<ChildStdout>> {
        self.output.take().map(PipeReader)
    }

    pub fn take_error(&mut self) -> Option<PipeReader<ChildStderr>> {
        self.error.take().map(PipeReader)
    }

    fn start(spec: &ChildSpec, on_exit: impl FnOnce(Exit) + Send + 'static) -> Result<Running, SpawnError> {
        let s = &spec.spec;
        if spec.kill_on_parent_exit && (!spec.group || spec.detached) {
            return Err(SpawnError { code: "EINVAL", errno: None });
        }
        if spec.fds.iter().any(|&fd| fd < 0) {
            return Err(SpawnError { code: "EBADF", errno: None });
        }
        let mut c = command(s)?;
        #[cfg(unix)]
        let watch = {
            if spec.group && !spec.detached {
                std::os::unix::process::CommandExt::process_group(&mut c, 0);
            }
            let watch = spec.kill_on_parent_exit.then(|| lith_core::process::GroupWatch::install(&mut c))
                .transpose().map_err(|e| SpawnError::of(&e))?;
            lith_core::process::prepare_child(&mut c, &spec.fds, spec.detached);
            watch
        };
        // Windows: a process group only for detached (as libuv: new process group, not attached to this console); only a child that is its own group on this console can receive
        // a CTRL_BREAK sent to it alone (`lith_core::winproc`), which neither present way of starting produces (recorded in the handle table for later ways of starting)
        #[cfg(windows)]
        let console_group = {
            // Extra fds cannot be passed
            if !spec.fds.is_empty() {
                return Err(SpawnError { code: "ENOSYS", errno: None });
            }
            const DETACHED_PROCESS: u32 = 0x0000_0008;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
            const CREATE_SUSPENDED: u32 = 0x0000_0004;
            let mut flags = if spec.detached { DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP } else { 0 };
            if spec.group {
                // It joins its job before it runs, so nothing it starts can be outside.
                flags |= CREATE_SUSPENDED;
            }
            if flags != 0 {
                std::os::windows::process::CommandExt::creation_flags(&mut c, flags);
            }
            flags & CREATE_NEW_PROCESS_GROUP != 0 && flags & DETACHED_PROCESS == 0
        };
        Self::launch(c, spec.group, #[cfg(unix)] watch, #[cfg(windows)] console_group, on_exit)
    }

    /// Runs the prepared command. `group`: on Unix it makes the child lead a process group.
    pub(crate) fn launch(
        mut c: Command, group: bool, #[cfg(unix)] watch: Option<lith_core::process::GroupWatch>,
        #[cfg(windows)] console_group: bool, on_exit: impl FnOnce(Exit) + Send + 'static,
    ) -> Result<Running, SpawnError> {
        #[cfg(windows)]
        let job = match group.then(lith_core::winproc::Job::new).transpose() {
            Ok(job) => job.map(Arc::new),
            Err(e) => return Err(SpawnError::of(&e)),
        };
        let mut child = c.spawn().map_err(|e| SpawnError::of(&e))?;
        let pid = child.id();
        #[cfg(windows)]
        if let Some(job) = &job {
            use std::os::windows::io::AsHandle;
            if let Err(e) = job.adopt_suspended(child.as_handle(), pid) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(SpawnError::of(&e));
            }
        }
        // Read before the waiter can reap it.
        let started = started(pid as i32);
        // Windows: a duplicate of the handle goes into lith-core's handle table (used by kill / alive; removed on reaping); std's Child keeps the original for wait
        #[cfg(windows)]
        {
            use std::os::windows::io::AsHandle;
            match child.as_handle().try_clone_to_owned() {
                Ok(h) => lith_core::winproc::register_child(pid, h, console_group),
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(SpawnError::of(&e));
                }
            }
        }
        #[cfg(windows)]
        let signaled = Arc::new(std::sync::atomic::AtomicI32::new(0));
        #[cfg(windows)]
        let by_signal = signaled.clone();
        let input = child.stdin.take();
        let output = child.stdout.take();
        let error = child.stderr.take();
        #[cfg(unix)]
        let leader = Arc::new(Mutex::new(Leader::default()));
        #[cfg(unix)]
        let shared = leader.clone();
        #[cfg(windows)]
        let (reaped, tree) = (Arc::new(Mutex::new(false)), job.clone());
        #[cfg(windows)]
        let mark = reaped.clone();
        // the child goes to the thread once it runs: a thread that cannot start leaves it here, to be killed and reaped
        let (give, taken) = std::sync::mpsc::sync_channel::<std::process::Child>(1);
        let waiter = std::thread::Builder::new().name("lith-child-wait".into()).stack_size(128 * 1024).spawn(move || {
            let Ok(child) = taken.recv() else { return };
            #[cfg(unix)]
            let (exit, remaining) = {
                let status = lith_core::process_table::wait_exited(pid as i32);
                let mut leader = shared.lock();
                let remaining = group && (!leader.released || watch.is_some())
                    && crate::process_tree::lingers(pid as i32, watch.as_ref().map(|w| w.pid()));
                if remaining && !leader.released {
                    leader.held = Some(child);
                } else {
                    leader.reap(child);
                }
                (status.map_or(Exit::Code(-1), Exit::of), remaining)
            };
            #[cfg(windows)]
            let exit = match { child }.wait() {
                Ok(status) => Exit::of(status),
                Err(_) => Exit::Code(-1),
            };
            #[cfg(windows)]
            let exit = match by_signal.load(std::sync::atomic::Ordering::SeqCst) {
                0 => exit,
                n => Exit::Signal(signal_name(n)),
            };
            #[cfg(windows)]
            {
                *mark.lock() = true;
                lith_core::winproc::forget_child(pid);
                if let Some(job) = tree {
                    lith_core::winproc::keep_job(job);
                }
            }
            #[cfg(unix)]
            let watch = watch.filter(|_| remaining);
            on_exit(exit);
            // The handle may be unreferenced or collected. Keep the watcher
            // until the group empties, independently of both it and the leader.
            #[cfg(unix)]
            if let Some(watch) = watch {
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(250));
                    if !crate::process_tree::lingers(pid as i32, Some(watch.pid())) { break; }
                }
                drop(watch);
                let mut leader = shared.lock();
                if let Some(child) = leader.held.take() { leader.reap(child); }
            }
        });
        if let Err(e) = waiter {
            let _ = child.kill();
            let _ = child.wait();
            #[cfg(windows)]
            lith_core::winproc::forget_child(pid);
            return Err(SpawnError::of(&e));
        }
        let _ = give.send(child);
        Ok(Running {
            pid,
            group,
            started,
            #[cfg(unix)]
            leader,
            #[cfg(windows)]
            reaped,
            #[cfg(windows)]
            job,
            channel: None,
            input,
            output,
            error,
            #[cfg(windows)]
            signaled,
        })
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// When it started ([`started`]); `None` where the system does not tell.
    pub fn started(&self) -> Option<&str> {
        self.started.as_deref()
    }

    /// Sends `signal` to the child and everything descended from it, also after the child itself has exited. Only for a child
    /// started with `group`. Windows ends the job for the signals that end a process there; others are ENOSYS.
    pub fn kill_tree(&self, signal: &str) -> Result<(), SysError> {
        let n = signal_number(signal).ok_or_else(|| SysError::new("EINVAL", "kill", format!("Unknown signal: {signal}")))?;
        if !self.group {
            return Err(SysError::new("EINVAL", "kill", "EINVAL: only a child started with { group: true } can be killed with its tree"));
        }
        #[cfg(unix)]
        {
            let mut leader = self.leader.lock();
            let pid = self.pid as i32;
            let root = (!leader.reaped).then_some(pid);
            let sent = crate::process_tree::signal(root, &mut leader.known, n);
            if leader.held.is_some() && !crate::process_tree::lingers(pid, None) {
                if let Some(child) = leader.held.take() { leader.reap(child); }
            }
            sent.map_err(|e| pipe_error("kill", &e))
        }
        #[cfg(windows)]
        {
            use lith_core::winproc::{kill_action, Action};
            use std::sync::atomic::Ordering;
            match kill_action(n, false).map_err(|e| win_error("kill", e))? {
                Action::Terminate => {
                    let reaped = self.reaped.lock();
                    let before = if *reaped { 0 } else { self.signaled.swap(n, Ordering::SeqCst) };
                    self.job.as_ref().map_or(Ok(()), |job| job.terminate()).map_err(|e| {
                        self.signaled.store(before, Ordering::SeqCst);
                        pipe_error("kill", &e)
                    })
                }
                Action::Probe | Action::CtrlBreak => self.kill(signal),
            }
        }
    }

    /// Sends `signal` ("SIGTERM", "SIGKILL" …). A child that has ended is not an error (like Node's `kill` on an exited child).
    pub fn kill(&self, signal: &str) -> Result<(), SysError> {
        let n = signal_number(signal).ok_or_else(|| SysError::new("EINVAL", "kill", format!("Unknown signal: {signal}")))?;
        #[cfg(unix)]
        {
            let leader = self.leader.lock();
            if leader.reaped {
                return Ok(());
            }
            match lith_core::process::kill(self.pid as i32, n) {
                Ok(()) => Ok(()),
                Err(e) if e.raw_os_error() == Some(crate::errno::posix::ESRCH) => Ok(()),
                Err(e) => Err(pipe_error("kill", &e)),
            }
        }
        #[cfg(windows)]
        {
            use std::sync::atomic::Ordering;
            let reaped = self.reaped.lock();
            if *reaped {
                return Ok(());
            }
            // recorded before the process can end, so the waiter sees it; taken back if the kill failed
            let terminates = matches!(lith_core::winproc::kill_action(n, false), Ok(lith_core::winproc::Action::Terminate));
            let before = if terminates { self.signaled.swap(n, Ordering::SeqCst) } else { self.signaled.load(Ordering::SeqCst) };
            lith_core::winproc::kill_child(self.pid, n).map_err(|e| {
                self.signaled.store(before, Ordering::SeqCst);
                win_error("kill", e)
            })
        }
    }
}

#[cfg(unix)]
impl Drop for Running {
    fn drop(&mut self) {
        let mut leader = self.leader.lock();
        leader.released = true;
        if let Some(child) = leader.held.take() { leader.reap(child); }
    }
}

/// When process `pid` started: text that together with the pid names this process and no later one, also for another run of
/// this program. `None` when there is no such process or the system does not tell.
pub fn started(pid: i32) -> Option<String> {
    #[cfg(unix)]
    return crate::process_tree::started(pid).ok().flatten();
    #[cfg(windows)]
    return lith_core::winproc::started(pid as u32).map(|t| t.to_string());
}

pub use lith_core::platform::exit_now;

/// A child that is followed by its pid and the time it started at, for a thread that does not have its handle.
pub struct Followed {
    pid: i32,
    started: String,
    tree: bool,
    #[cfg(unix)]
    known: Vec<crate::process_tree::Known>,
}

impl Followed {
    pub fn new(pid: i32, started: &str, tree: bool) -> Self {
        Self { pid, started: started.into(), tree, #[cfg(unix)] known: Vec::new() }
    }

    /// One that is gone, or that may not be signalled, is left alone. With `tree` also what descends from it, after it has ended too.
    pub fn signal(&mut self, signal: i32) {
        #[cfg(unix)]
        if self.tree {
            let _ = crate::process_tree::signal(crate::process_tree::leader(self.pid, &self.started), &mut self.known, signal);
            return;
        }
        let _ = signal_marked(self.pid, &self.started, signal, self.tree);
    }

    pub fn lives(&self) -> bool {
        #[cfg(unix)]
        return crate::process_tree::lives(self.pid, &self.started, self.tree, &self.known);
        #[cfg(windows)]
        return alive(self.pid) && started(self.pid).as_deref() == Some(&self.started);
    }
}

/// Sends `signal` to the process `pid` that started at `started`; `false`, and nothing is signalled, when it is gone, even if
/// another process has its pid now. `tree`: with its descendants (Unix; a Windows tree ended with the program that started it).
pub fn signal_marked(pid: i32, started: &str, signal: i32, tree: bool) -> Result<bool, SysError> {
    #[cfg(unix)]
    return crate::process_tree::signal_marked(pid, started, signal, tree).map_err(|e| pipe_error("kill", &e));
    #[cfg(windows)]
    {
        let mark = started.parse().unwrap_or(0);
        if tree && lith_core::winproc::started(pid as u32) == Some(mark) {
            return Err(SysError::new("ENOSYS", "kill", "ENOSYS: on Windows a process tree can only be killed by the program that started it"));
        }
        lith_core::winproc::kill_marked(pid as u32, mark, signal).map_err(|e| win_error("kill", e))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn spec(cmd: &str, args: &[&str]) -> Spec {
        Spec {
            command: cmd.into(),
            args: args.iter().map(|s| s.to_string()).collect(),
            cwd: None,
            env: None,
            stdin: Mode::Pipe,
            stdout: Mode::Pipe,
            stderr: Mode::Pipe,
        }
    }

    /// A child that inherits the environment never sees the dev executor's credentials; an explicit
    /// environment (the driver's own spawn of the dev program) is passed through as given.
    #[test]
    fn inherited_environment_drops_the_hot_channel_variable() {
        use std::ffi::OsStr;
        let inherited = command(&spec("true", &[])).unwrap();
        for &key in lith_core::hot_hook::DEV_ENV {
            assert!(inherited.get_envs().any(|(k, v)| k == OsStr::new(key) && v.is_none()), "inheriting spawn must remove {key}");
            let mut explicit = spec("true", &[]);
            explicit.env = Some(vec![format!("{key}=3")]);
            let explicit = command(&explicit).unwrap();
            assert!(explicit.get_envs().any(|(k, v)| k == OsStr::new(key) && v == Some(OsStr::new("3"))));
        }
    }

    #[test]
    fn duplex_child_round_trip_eof_and_timeout() {
        let mut s = spec("sh", &["-c", "read -r line <&3; printf '%s' \"$line\" >&3"]);
        s.stdin = Mode::Ignore;
        s.stdout = Mode::Ignore;
        s.stderr = Mode::Inherit;
        let (tx, rx) = std::sync::mpsc::channel();
        let child = Running::spawn_duplex(&ChildSpec { spec: s, fds: vec![], detached: false, group: false, kill_on_parent_exit: false }, move |exit| {
            let _ = tx.send(exit);
        })
        .unwrap();
        child.channel_write(b"duplex\n").unwrap();
        assert_eq!(child.channel_read(6, Some(std::time::Duration::from_secs(5))).unwrap(), b"duplex");
        assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap(), Exit::Code(0));
        assert!(child.channel_read(1, None).is_err());
        child.kill("SIGTERM").unwrap();

        // The child cannot send before the request or finish the message before another request.
        let mut drip = spec("sh", &["-c", "read -r line <&3; printf x >&3; read -r line <&3; printf y >&3"]);
        drip.stdin = Mode::Ignore;
        drip.stdout = Mode::Ignore;
        drip.stderr = Mode::Ignore;
        let drip_child = Running::spawn_duplex(&ChildSpec { spec: drip, fds: vec![], detached: false, group: false, kill_on_parent_exit: false }, |_| {}).unwrap();
        drip_child.channel_write(b"go\n").unwrap();
        let err = drip_child.channel_read(2, Some(std::time::Duration::from_millis(50))).unwrap_err();
        assert!(err.code == "ETIMEDOUT" && err.message.starts_with("ETIMEDOUT"), "expected ETIMEDOUT, got {err:?}");
        drip_child.kill("SIGKILL").unwrap();

        // Elapsed time since the first read, even after progress.
        use std::time::Duration;
        let limit = Duration::from_millis(500);
        assert_eq!(time_left(limit, Duration::from_millis(400)).unwrap(), Duration::from_millis(100));
        assert_eq!(time_left(limit, limit).unwrap_err().code, "ETIMEDOUT");
        assert_eq!(time_left(limit, Duration::from_secs(1)).unwrap_err().code, "ETIMEDOUT");
    }

    #[test]
    fn output_collects_status_and_streams() {
        let o = output(&spec("sh", &["-c", "cat; echo err >&2; exit 3"]), b"in\n").unwrap();
        assert_eq!((&o.exit, &o.stdout[..], &o.stderr[..]), (&Exit::Code(3), &b"in\n"[..], &b"err\n"[..]));
        let o = output(&spec("sh", &["-c", "kill -KILL $$"]), &[]).unwrap();
        assert_eq!(o.exit, Exit::Signal("SIGKILL".into()));
        let mut s = spec("sh", &["-c", "echo $FOO; pwd"]);
        s.env = Some(vec!["FOO=bar=baz".into(), "PATH=/usr/bin:/bin".into()]);
        s.cwd = Some("/".into());
        assert_eq!(output(&s, &[]).unwrap().stdout, b"bar=baz\n/\n");
        assert_eq!(output(&spec("/no/such/command", &[]), &[]).unwrap_err().code, "ENOENT");
        assert_eq!(Mode::parse("pipe"), Some(Mode::Pipe));
        assert_eq!(Mode::parse("inherit"), Some(Mode::Inherit));
        assert_eq!(Mode::parse("ignore"), Some(Mode::Ignore));
        assert_eq!(Mode::parse("2"), None);
    }

    #[test]
    fn output_borrows_a_window_larger_than_the_pipe() {
        let input = vec![0x5a; 1 << 20];
        let window = &input[1..input.len() - 2];
        let o = output(&spec("cat", &[]), window).unwrap();
        assert_eq!(o.exit, Exit::Code(0));
        assert_eq!(o.stdout, window);
    }

    #[test]
    fn piped_round_trip() {
        let p = Piped::spawn(&spec("cat", &[])).unwrap();
        assert!(p.pid() > 0);
        p.write(b"hello").unwrap();
        assert_eq!(p.read_exact(5).unwrap(), b"hello");
        p.write(b"x").unwrap();
        assert_eq!(p.read(100).unwrap(), b"x");
        p.close_stdin();
        assert_eq!(p.read(100).unwrap(), b"");
        assert!(p.write(b"late").is_err());
        assert_eq!(p.wait().unwrap(), Exit::Code(0));
        let p = Piped::spawn(&spec("sh", &["-c", "head -c 2; exit 5"])).unwrap();
        p.write(b"abc").unwrap();
        assert!(p.read_exact(3).unwrap_err().message.starts_with("EOF"));
        assert_eq!(p.wait().unwrap(), Exit::Code(5));
        let p = Piped::spawn(&spec("sleep", &["10"])).unwrap();
        p.kill().unwrap();
        assert_eq!(p.wait().unwrap(), Exit::Signal("SIGKILL".into()));
        drop(Piped::spawn(&spec("cat", &[])).unwrap());
    }

    /// Runs `f` on another thread and fails if it has not finished within `secs` seconds (a hang must be reported, not stall the test).
    fn within(secs: u64, what: &str, f: impl FnOnce() + Send + 'static) {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            f();
            let _ = tx.send(());
        });
        let limit = std::time::Duration::from_secs(secs);
        rx.recv_timeout(limit).unwrap_or_else(|_| panic!("{what}: did not finish (deadlock?)"));
    }

    fn pattern(n: usize, seed: usize) -> Vec<u8> {
        (0..n).map(|i| (i * 31 + seed) as u8).collect()
    }

    #[test]
    fn take_front_copies_across_the_ring_wrap() {
        // A ring buffer that wraps around: push 6 within capacity, take 4, push 6 more.
        let mut q: VecDeque<u8> = VecDeque::with_capacity(8);
        q.extend(&[0u8, 1, 2, 3, 4, 5]);
        assert_eq!(take_front(&mut q, 4), [0, 1, 2, 3]);
        q.extend(&[6u8, 7, 8, 9, 10, 11]);
        let (head, tail) = q.as_slices();
        assert!(!tail.is_empty(), "test setup must wrap ({head:?} / {tail:?})");
        assert_eq!(take_front(&mut q, 1), [4]);
        assert_eq!(take_front(&mut q, 5), [5, 6, 7, 8, 9]);
        assert_eq!(take_front(&mut q, 0), [] as [u8; 0]);
        assert_eq!(take_front(&mut q, 2), [10, 11]);
        assert!(q.is_empty());
    }

    fn drain(p: &Piped) -> Vec<u8> {
        let mut all = Vec::new();
        loop {
            let chunk = p.read(65536).unwrap();
            if chunk.is_empty() {
                return all;
            }
            all.extend(chunk);
        }
    }

    /// One write larger than both pipes together: the echoing cat does not deadlock with us (standard output is drained in the background during the write).
    #[test]
    fn piped_large_write_through_cat_does_not_deadlock() {
        within(60, "4 MiB through cat", || {
            let p = Piped::spawn(&spec("cat", &[])).unwrap();
            let big = pattern(4 << 20, 7);
            p.write(&big).unwrap();
            assert!(p.read_exact(big.len()).unwrap() == big);
            // Write several frames in a row, then read them together
            for i in 0..8 {
                p.write(&pattern(300_000, i)).unwrap();
            }
            for i in 0..8 {
                assert!(p.read_exact(300_000).unwrap() == pattern(300_000, i));
            }
            p.close_stdin();
            assert_eq!(p.read(10).unwrap(), b"");
            assert_eq!(p.wait().unwrap(), Exit::Code(0));
        });
    }

    /// Several children open at once: closing one's standard input gives it end of file at once (the write end did not leak into siblings); close them one by one in open order.
    #[test]
    fn piped_eof_reaches_each_of_several_children() {
        within(60, "several children", || {
            let kids: Vec<Piped> = (0..4).map(|_| Piped::spawn(&spec("cat", &[])).unwrap()).collect();
            let counters: Vec<Piped> = (0..2).map(|_| Piped::spawn(&spec("wc", &["-c"])).unwrap()).collect();
            for (i, k) in kids.iter().enumerate() {
                k.write(&pattern(100_000, i)).unwrap();
            }
            for (i, c) in counters.iter().enumerate() {
                c.write(&pattern(70_000 + i, i)).unwrap();
            }
            for (i, k) in kids.iter().enumerate() {
                k.close_stdin();
                assert!(drain(k) == pattern(100_000, i), "child {i}");
                assert_eq!(k.wait().unwrap(), Exit::Code(0));
            }
            for (i, c) in counters.iter().enumerate() {
                c.close_stdin();
                let out = String::from_utf8(drain(c)).unwrap();
                assert_eq!(out.trim(), (70_000 + i).to_string());
                assert_eq!(c.wait().unwrap(), Exit::Code(0));
            }
        });
    }

    /// End of file before a full frame: EOF is reported and the bytes present remain for later reads (as the Node reference implementation does); dropping a child still writing does not hang.
    #[test]
    fn piped_short_frame_and_drop() {
        within(60, "short frame", || {
            let p = Piped::spawn(&spec("sh", &["-c", "printf ab"])).unwrap();
            assert!(p.read_exact(3).unwrap_err().message.starts_with("EOF"));
            assert_eq!(p.read(10).unwrap(), b"ab");
            assert_eq!(p.read(10).unwrap(), b"");
            assert_eq!(p.wait().unwrap(), Exit::Code(0));
            let p = Piped::spawn(&spec("yes", &[])).unwrap();
            assert_eq!(p.read_exact(4).unwrap(), b"y\ny\n");
            drop(p);
        });
    }

    fn child(cmd: &str, args: &[&str], fds: Vec<i32>, detached: bool) -> (Running, std::sync::mpsc::Receiver<Exit>) {
        let (tx, rx) = std::sync::mpsc::channel();
        let mut s = spec(cmd, args);
        (s.stdin, s.stdout, s.stderr) = (Mode::Ignore, Mode::Inherit, Mode::Inherit);
        let c = Running::spawn(&ChildSpec { spec: s, fds, detached, group: false, kill_on_parent_exit: false }, move |e| {
            let _ = tx.send(e);
        })
        .unwrap();
        (c, rx)
    }

    /// `nohup` ignores a signal and a server of remote shells may block some: neither goes on to what this program starts.
    #[test]
    fn a_signal_blocked_or_ignored_here_still_ends_a_child() {
        std::thread::spawn(|| {
            let ends = |n: &str| Piped::spawn(&spec("sh", &["-c", &format!("kill -{n} $$; exit 3")])).unwrap().wait().unwrap();
            use nix::sys::signal::{signal, SigHandler, SigSet, Signal};
            // the mask is that of this thread
            let mut one = SigSet::empty();
            one.add(Signal::SIGUSR2);
            one.thread_block().unwrap();
            let blocked = ends("USR2");
            // SAFETY: no handler; nothing in the tests uses SIGVTALRM, and it gets its setting back.
            let old = unsafe { signal(Signal::SIGVTALRM, SigHandler::SigIgn) }.unwrap();
            let ignored = ends("VTALRM");
            // SAFETY: as above.
            unsafe { signal(Signal::SIGVTALRM, old) }.unwrap();
            assert_eq!((blocked, ignored), (Exit::Signal("SIGUSR2".into()), Exit::Signal("SIGVTALRM".into())));
        }).join().unwrap();
    }

    #[test]
    fn long_lived_child_exit_kill_fds() {
        use std::os::fd::AsRawFd;
        let t = std::time::Duration::from_secs(10);
        let (_, rx) = child("sh", &["-c", "exit 5"], vec![], false);
        assert_eq!(rx.recv_timeout(t).unwrap(), Exit::Code(5));
        let (c, rx) = child("sleep", &["30"], vec![], false);
        assert!(alive(c.pid() as i32));
        c.kill("SIGTERM").unwrap();
        assert_eq!(rx.recv_timeout(t).unwrap(), Exit::Signal("SIGTERM".into()));
        c.kill("SIGKILL").unwrap(); // already ended: fine
        assert!(c.kill("SIGNOPE").is_err());
        let (ours, theirs) = std::os::unix::net::UnixStream::pair().unwrap();
        let (_, rx) = child("sh", &["-c", "echo via3 >&3; test \"$(ps -o pgid= -p $$ | tr -d ' ')\" = $$"], vec![theirs.as_raw_fd()], true);
        assert_eq!(rx.recv_timeout(t).unwrap(), Exit::Code(0), "detached: its own process group");
        drop(theirs);
        let mut got = String::new();
        (&ours).read_to_string(&mut got).unwrap();
        assert_eq!(got, "via3\n");
        let mut piped = spec("true", &[]);
        piped.stdout = Mode::Pipe;
        assert_eq!(Running::spawn(&ChildSpec { spec: piped, fds: vec![], detached: false, group: false, kill_on_parent_exit: false }, |_| {}).err().unwrap().code, "EINVAL");
        let mut missing = spec("/no/such/command", &[]);
        (missing.stdin, missing.stdout, missing.stderr) = (Mode::Ignore, Mode::Ignore, Mode::Ignore);
        assert_eq!(Running::spawn(&ChildSpec { spec: missing, fds: vec![], detached: false, group: false, kill_on_parent_exit: false }, |_| {}).err().unwrap().code, "ENOENT");
    }

    /// macOS has no such command.
    const SETSID: &str = if cfg!(target_vendor = "apple") { "perl -MPOSIX -e 'POSIX::setsid(); exec @ARGV'" } else { "setsid" };

    /// A `group` child that runs `script`, and the pids it prints (one per line, `count` of them).
    fn tree(script: &str, count: usize) -> (Running, Vec<i32>, std::sync::mpsc::Receiver<Exit>) {
        use std::io::BufRead;
        let (tx, rx) = std::sync::mpsc::channel();
        let mut s = spec("bash", &["-c", script]);
        (s.stdin, s.stderr) = (Mode::Ignore, Mode::Inherit);
        let mut c = Running::spawn_streamed(&ChildSpec { spec: s, fds: vec![], detached: false, group: true, kill_on_parent_exit: false }, false, move |e| {
            let _ = tx.send(e);
        })
        .unwrap();
        let mut out = io::BufReader::new(c.output.take().unwrap());
        let pids = (0..count)
            .map(|_| {
                let mut line = String::new();
                out.read_line(&mut line).unwrap();
                line.trim().parse().unwrap()
            })
            .collect();
        (c, pids, rx)
    }

    fn running(pid: i32) -> bool {
        lith_core::process_table::entry(pid).unwrap().is_some_and(|e| !e.zombie)
    }

    fn ends(pid: i32) {
        let start = std::time::Instant::now();
        while running(pid) {
            assert!(start.elapsed().as_secs() < 10, "{pid} is still running");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    const T: std::time::Duration = std::time::Duration::from_secs(10);

    #[test]
    fn guarded_spawn_checks_options_cleans_up_and_keeps_duplex() {
        let mut s = ChildSpec {
            spec: spec("sh", &["-c", "read -r line <&3; printf '%s' \"$line\" >&3"]),
            fds: vec![], detached: false, group: false, kill_on_parent_exit: true,
        };
        assert_eq!(Running::spawn_duplex(&s, |_| {}).err().unwrap().code, "EINVAL");
        s.group = true;
        within(10, "guarded child", move || {
            let (tx, rx) = std::sync::mpsc::channel();
            let child = Running::spawn_duplex(&s, move |e| tx.send(e).unwrap()).unwrap();
            let group = child.pid() as i32;
            let watcher = lith_core::process_table::table().unwrap().into_iter()
                .find(|e| e.group == group && e.pid != group && e.parent == std::process::id() as i32).unwrap();
            child.channel_write(b"ok\n").unwrap();
            assert_eq!(child.channel_read(2, Some(T)).unwrap(), b"ok");
            assert_eq!(rx.recv_timeout(T).unwrap(), Exit::Code(0));
            while lith_core::process_table::entry(watcher.pid).unwrap().is_some_and(|e| e.started == watcher.started) {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            s.spec.command = "/no/such/program".into();
            assert_eq!(Running::spawn_duplex(&s, |_| {}).err().unwrap().code, "ENOENT");
        });
    }

    #[test]
    fn stopped_watcher_does_not_block_leader_exit() {
        within(15, "stopped watcher", || {
            let mut s = spec("sleep", &["60"]);
            (s.stdin, s.stdout, s.stderr) = (Mode::Ignore, Mode::Ignore, Mode::Ignore);
            let (tx, rx) = std::sync::mpsc::channel();
            let child = Running::spawn(&ChildSpec {
                spec: s, fds: vec![], detached: false, group: true, kill_on_parent_exit: true,
            }, move |e| { let _ = tx.send(e); }).unwrap();
            let group = child.pid() as i32;
            let watcher = lith_core::process_table::table().unwrap().into_iter()
                .find(|e| e.group == group && e.pid != group && e.parent == std::process::id() as i32).unwrap();
            child.kill_tree("SIGSTOP").unwrap();
            let start = std::time::Instant::now();
            let stopped = loop {
                let ps = std::process::Command::new("ps").args(["-o", "stat=", "-p"])
                    .arg(format!("{group},{}", watcher.pid)).output().unwrap();
                if String::from_utf8_lossy(&ps.stdout).split_whitespace().filter(|s| s.starts_with('T')).count() == 2 {
                    break true;
                }
                if start.elapsed().as_secs() >= 3 { break false; }
                std::thread::sleep(std::time::Duration::from_millis(10));
            };
            child.kill("SIGKILL").unwrap();
            let exit = rx.recv_timeout(T);
            if exit.is_err() && lith_core::process_table::entry(watcher.pid).unwrap() == Some(watcher) {
                let _ = send_signal(watcher.pid, signal_number("SIGCONT").unwrap());
            }
            assert!(stopped, "leader and watcher did not both stop");
            assert_eq!(exit.unwrap(), Exit::Signal("SIGKILL".into()));
        });
    }

    #[test]
    fn a_tree_ends_with_its_grandchildren_and_their_sessions() {
        // a grandchild in the group, and one in a session of its own
        let (c, pids, rx) = tree(&format!("sleep 60 & echo $!; {SETSID} bash -c 'echo $$; exec sleep 60' & wait"), 2);
        assert!(pids.iter().all(|&p| running(p)));
        c.kill_tree("SIGTERM").unwrap();
        assert_eq!(rx.recv_timeout(T).unwrap(), Exit::Signal("SIGTERM".into()));
        pids.into_iter().for_each(ends);
        c.kill_tree("SIGKILL").unwrap(); // nothing left: fine
        assert!(running(std::process::id() as i32));
    }

    #[test]
    fn a_plain_kill_leaves_descendants_and_the_tree_can_still_be_ended() {
        let (c, pids, rx) = tree("sleep 60 & echo $!; wait", 1);
        c.kill("SIGKILL").unwrap();
        assert_eq!(rx.recv_timeout(T).unwrap(), Exit::Signal("SIGKILL".into()));
        // the leader has exited; its pid stays taken while the group lives, so the group signal cannot hit a stranger
        let leader = c.pid() as i32;
        assert!(running(pids[0]));
        assert!(lith_core::process_table::entry(leader).unwrap().unwrap().zombie);
        c.kill("SIGKILL").unwrap();
        assert!(running(pids[0]));
        c.kill_tree("SIGTERM").unwrap();
        ends(pids[0]);
        drop(c);
        assert_eq!(lith_core::process_table::entry(leader).unwrap(), None, "reaped with its handle");
    }

    #[test]
    fn processes_ignoring_sigterm_are_still_known_to_a_later_sigkill() {
        // the session's process ignores SIGTERM and loses its parent to it
        let (c, pids, rx) = tree(&format!("{SETSID} bash -c 'trap \"\" TERM; echo $$; while :; do sleep 1; done' & wait"), 1);
        c.kill_tree("SIGTERM").unwrap();
        assert_eq!(rx.recv_timeout(T).unwrap(), Exit::Signal("SIGTERM".into()));
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(running(pids[0]), "it ignores SIGTERM");
        c.kill_tree("SIGKILL").unwrap();
        ends(pids[0]);
    }

    #[test]
    fn an_exited_child_without_descendants_is_reaped_and_never_signalled() {
        let (c, _, rx) = tree("exit 3", 0);
        assert_eq!(rx.recv_timeout(T).unwrap(), Exit::Code(3));
        assert_eq!(lith_core::process_table::entry(c.pid() as i32).unwrap(), None);
        c.kill_tree("SIGKILL").unwrap();
        c.kill("SIGKILL").unwrap();
        let (plain, rx) = child("sleep", &["60"], vec![], false);
        assert_eq!(plain.kill_tree("SIGKILL").unwrap_err().code, "EINVAL");
        assert!(rx.try_recv().is_err(), "it was not killed");
        plain.kill("SIGKILL").unwrap();
    }

    #[test]
    fn a_leftover_tree_is_recognised_by_pid_and_start_time() {
        let (c, pids, rx) = tree("sleep 60 & echo $!; wait", 1);
        let (pid, mark) = (c.pid() as i32, c.started().unwrap().to_owned());
        assert_eq!(started(pid).as_deref(), Some(&mark[..]));
        assert!(!signal_marked(pid, "0", 9, true).unwrap());
        assert!(running(pid) && running(pids[0]));
        assert!(signal_marked(pid, &mark, 9, true).unwrap());
        ends(pids[0]);
        assert_eq!(rx.recv_timeout(T).unwrap(), Exit::Signal("SIGKILL".into()));
        assert!(!signal_marked(pid, &mark, 9, true).unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn a_followed_tree_is_signalled_as_a_whole_and_never_another_process() {
        use std::os::unix::process::CommandExt;
        // The leader ends on SIGTERM, what it started ignores it
        let mut leader = std::process::Command::new("sh").args(["-c", "(trap '' TERM; while :; do sleep 0.05; done) & wait"]).process_group(0).spawn().unwrap();
        let pid = leader.id() as i32;
        std::thread::sleep(std::time::Duration::from_millis(300));
        let mark = started(pid).unwrap();
        let mut other = Followed::new(pid, "another start", true);
        other.signal(signal_number("SIGKILL").unwrap());
        assert!(!other.lives());
        let mut tree = Followed::new(pid, &mark, true);
        assert!(tree.lives() && leader.try_wait().unwrap().is_none());
        tree.signal(signal_number("SIGTERM").unwrap());
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(tree.lives(), "what ignores the signal still runs");
        tree.signal(signal_number("SIGKILL").unwrap());
        for _ in 0..100 {
            if !tree.lives() { break; }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(!tree.lives());
        leader.wait().unwrap();
    }

    #[test]
    fn signal_names_and_alive() {
        assert_eq!(signal_number("SIGINT"), Some(nix::sys::signal::Signal::SIGINT as i32));
        assert_eq!(signal_number("SIGUSR2"), Some(nix::sys::signal::Signal::SIGUSR2 as i32));
        assert_eq!(signal_number("INT"), None);
        assert_eq!(signal_name(signal_number("SIGTERM").unwrap()), "SIGTERM");
        assert!(alive(std::process::id() as i32));
        assert!(!alive(0));
        assert!(!alive(-1));
        let t0 = std::time::Instant::now();
        sleep_ms(30.);
        assert!(t0.elapsed() >= std::time::Duration::from_millis(30));
        sleep_ms(f64::NAN);
        assert_eq!(duration_from_ms(1e300), std::time::Duration::MAX);
        assert_eq!(duration_from_ms(-5.0), std::time::Duration::ZERO);
        assert_eq!(duration_from_ms(f64::INFINITY), std::time::Duration::ZERO);
    }
}

#[cfg(test)]
mod pipe_tests {
    use super::*;
    fn read() {
        use tokio::io::{AsyncRead, ReadBuf};
        let mut pipe = PipeReader(&b"x"[..]);
        let mut buf = [0];
        let mut output = ReadBuf::new(&mut buf);
        let mut cx = Context::from_waker(std::task::Waker::noop());
        assert!(matches!(Pin::new(&mut pipe).poll_read(&mut cx, &mut output), Poll::Ready(Ok(()))));
        assert_eq!(output.filled(), b"x");
    }

    #[test]
    fn outside_tokio() { read(); }
    #[tokio::test]
    async fn current_thread() { read(); }
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn multi_thread() { read(); }
}
