//! `lith:process` (packages/std/src/lith/process.ts): the process's own facts and child processes. Leaves:
//! lith_io::process (std::process). Synchronous exports block the isolate thread on purpose (spawnSync, the piped
//! child's reads and writes); spawnAsync waits on the shared runtime's blocking pool and settles through a Port.
//! A finished child crosses as a [`ChildOutput`] record and an exit as a [`ChildExitStatus`]; stdio modes are Node's
//! strings.
#![forbid(unsafe_code)]

use crate::{Error, Pinned, Port, OwnedBytes, Promise, Result, Scope, SysError, View};
use lith_io::process::{output, ChildSpec, Exit, Mode, Output as Finished, Piped, Running, Spec, SpawnError};
use lith_io::pty::{Input, Output, Pty, PtySpec, Size, WholeCharacters};
use parking_lot::Mutex;
use lith_io::{Reader, Writer};

fn process_io(syscall: &'static str, e: &std::io::Error, message: String) -> crate::SysError {
    let errno = e.raw_os_error();
    let code = errno.map(lith_io::errno_name).unwrap_or("E_UNKNOWN");
    crate::SysError { code, syscall, message, path: None, dest: None, errno: errno.map(|n| -n) }
}

fn mode(name: &str) -> Result<Mode> {
    Mode::parse(name).ok_or_else(|| Error::Type { expected: "", actual: format!("invalid stdio mode {name:?} (expected \"pipe\", \"inherit\" or \"ignore\")") })
}

/// A child that inherits stdout or stderr writes to the same descriptors the isolate's line buffer is waiting to write to:
/// flush it before the child starts, so the partial line comes first, as with Node's synchronous stdout.
fn flush_before_inherit(scope: &Scope<'_>, s: &Spec) -> Result<()> {
    if [s.stdout, s.stderr].contains(&Mode::Inherit) { scope.flush_output() } else { Ok(()) }
}

fn spec(command: String, args: Vec<String>, cwd: Option<String>, env: Option<Vec<String>>, stdin: &str, stdout: &str, stderr: &str) -> Result<Spec> {
    Ok(Spec { command, args, cwd, env, stdin: mode(stdin)?, stdout: mode(stdout)?, stderr: mode(stderr)? })
}

/// How a child ended (Node's `status` and `signal`): an exit code, or the name of the signal that ended it.
#[lith::record]
pub struct ChildExitStatus {
    status: Option<f64>,
    signal: Option<String>,
}

impl From<Exit> for ChildExitStatus {
    fn from(exit: Exit) -> Self {
        match exit {
            Exit::Code(code) => Self { status: Some(code.into()), signal: None },
            Exit::Signal(signal) => Self { status: None, signal: Some(signal) },
        }
    }
}

#[lith::record]
pub struct ChildOutput {
    pid: u32,
    status: Option<f64>,
    signal: Option<String>,
    stdout: OwnedBytes,
    stderr: OwnedBytes,
}

impl From<Finished> for ChildOutput {
    fn from(o: Finished) -> Self {
        let ChildExitStatus { status, signal } = o.exit.into();
        Self { pid: o.pid, status, signal,
            stdout: OwnedBytes::from_vec(o.stdout), stderr: OwnedBytes::from_vec(o.stderr) }
    }
}

/// Node's message for a child that could not start: `spawnSync ls ENOENT` / `spawn ls ENOENT`.
fn spawn_error(syscall: &'static str, command: &str, e: SpawnError) -> Error {
    crate::SysError {
        code: e.code, syscall, path: Some(command.to_owned()), dest: None, errno: e.errno,
        message: format!("{syscall} {command} {}", e.code),
    }.into()
}

#[lith::record]
pub struct ClockTime {
    pub seconds: f64,
    pub nanoseconds: u32,
}

#[lith::record]
pub struct TerminalSize {
    pub columns: Option<u32>,
    pub rows: Option<u32>,
}

#[lith::class]
#[repr(C)]
pub struct PipedChildProcess {
    child: Piped,
}

#[lith::class]
#[repr(C)]
pub struct ChildProcess {
    running: Running,
    exits: Port<ChildExitStatus>,
}

#[lith::class]
#[repr(C)]
pub struct PseudoTerminal {
    pty: Pty,
    output: Option<WholeCharacters<Output>>,
    input: Option<Input>,
}

lith_core::native_by_value!(PipedChildProcess, ChildProcess, PseudoTerminal);

#[lith::methods]
impl PipedChildProcess {
    pub fn process_id(&self) -> u32 {
        self.child.pid()
    }

    #[lith(receiver)]
    pub fn write_input(this: Pinned<PipedChildProcess>, scope: &mut Scope<'_>, data: View<u8>) -> Result<()> {
        this.get(scope)?.with(scope, |s| data.with_read(scope, |bytes| s.child.write(bytes)))??.map_err(Error::from)
    }

    pub fn read_output(&self, max: u32) -> Result<Vec<u8>> {
        self.child.read(max as usize).map_err(Error::from)
    }

    pub fn read_exact_output(&self, length: u32) -> Result<Vec<u8>> {
        self.child.read_exact(length as usize).map_err(Error::from)
    }

    pub fn close_input(&self) {
        self.child.close_stdin();
    }

    #[lith(record)]
    pub fn wait_for_exit(&self) -> Result<ChildExitStatus> {
        let exit = self.child.wait().map_err(Error::from)?;
        Ok(ChildExitStatus::from(exit))
    }

    pub fn terminate(&self) -> Result<()> {
        self.child.kill().map_err(Error::from)
    }
}

#[lith::methods]
impl ChildProcess {
    pub fn process_id(&self) -> u32 {
        self.running.pid()
    }

    /// `tree`: with everything descended from it (only a child started with `group`).
    pub fn send_signal(&self, signal: String, tree: bool) -> Result<()> {
        if tree { self.running.kill_tree(&signal) } else { self.running.kill(&signal) }.map_err(Error::from)
    }

    /// `Process.started_at` of this child, also once it has exited.
    pub fn started_at(&self) -> Option<String> {
        self.running.started().map(str::to_owned)
    }

    pub fn read_channel(&self, length: u32, timeout_ms: u32) -> Result<Vec<u8>> {
        let timeout = (timeout_ms > 0).then(|| std::time::Duration::from_millis(u64::from(timeout_ms)));
        self.running.channel_read(length as usize, timeout).map_err(Error::from)
    }

    #[lith(receiver)]
    pub fn write_channel(this: Pinned<ChildProcess>, scope: &mut Scope<'_>, data: View<u8>) -> Result<()> {
        this.get(scope)?.with(scope, |s| data.with_read(scope, |bytes| s.running.channel_write(bytes)))??.map_err(Error::from)
    }

    pub fn take_standard_input(&mut self) -> Result<Writer> {
        self.running.take_input().map(Writer::new).ok_or_else(|| no_pipe("stdin"))
    }

    pub fn take_standard_output(&mut self) -> Result<Reader> {
        self.running.take_output().map(Reader::new).ok_or_else(|| no_pipe("stdout"))
    }

    pub fn take_standard_error(&mut self) -> Result<Reader> {
        self.running.take_error().map(Reader::new).ok_or_else(|| no_pipe("stderr"))
    }

    #[lith(receiver)]
    pub fn release_exit_reference(this: Pinned<ChildProcess>, scope: &mut Scope<'_>) -> Result<()> {
        let exits = this.get(scope)?.with(scope, |s| s.exits.clone())?;
        exits.unref(scope)
    }
}

#[lith::methods]
impl PseudoTerminal {
    pub fn process_id(&self) -> u32 {
        self.pty.pid()
    }

    pub fn started_at(&self) -> Option<String> {
        self.pty.started().map(str::to_owned)
    }

    pub fn resize(&self, columns: u32, rows: u32) -> Result<()> {
        self.pty.resize(size(columns, rows)?).map_err(Error::from)
    }

    pub fn send_signal(&self, signal: String) -> Result<()> {
        self.pty.kill(&signal).map_err(Error::from)
    }

    /// Kills what still runs on the terminal and closes it.
    pub fn close(&self) -> Result<()> {
        self.pty.close().map_err(Error::from)
    }

    pub fn take_output(&mut self) -> Result<Reader> {
        self.output.take().map(Reader::new).ok_or_else(|| no_pipe("output"))
    }

    pub fn take_input(&mut self) -> Result<Writer> {
        self.input.take().map(Writer::new).ok_or_else(|| no_pipe("input"))
    }
}

/// 32767 is the most a Windows console takes.
fn size(columns: u32, rows: u32) -> Result<Size> {
    let side = |n: u32| u16::try_from(n).ok().filter(|n| (1..=32767).contains(n));
    match (side(columns), side(rows)) {
        (Some(columns), Some(rows)) => Ok(Size { columns, rows }),
        _ => Err(SysError::new("EINVAL", "resize", format!("EINVAL: a terminal of {columns} x {rows} cells (each side is 1 to 32767)")).into()),
    }
}

fn no_pipe(stream: &'static str) -> Error {
    SysError::new("EBADF", "pipe", format!("{stream} is not piped")).into()
}

#[lith::class]
#[repr(C)]
pub struct Os {}

#[lith::methods]
impl Os {
    /// Node's `os.availableParallelism()`: at least 1.
    pub fn available_parallelism() -> u32 {
        std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1)
    }

    /// Rust's target OS name ("linux" / "macos" …); process.ts maps it to Node's `process.platform`.
    pub fn platform() -> String {
        std::env::consts::OS.to_string()
    }

    /// Rust's target architecture name ("x86_64" / "aarch64" …); process.ts maps it to Node's `process.arch`.
    pub fn architecture() -> String {
        std::env::consts::ARCH.to_string()
    }

    pub fn signal_names() -> Vec<String> {
        lith_io::process::SIGNALS.iter().map(|&(name, _)| name.to_owned()).collect()
    }

    pub fn signal_number(name: String) -> Option<i32> {
        lith_io::process::signal_number(&name)
    }

    pub fn home_directory() -> std::result::Result<String, SysError> {
        std::env::home_dir().map(|p| p.to_string_lossy().into_owned())
            .ok_or_else(|| SysError::new("ENOENT", "homedir", "home directory unavailable"))
    }

    pub fn host_name() -> std::result::Result<String, SysError> {
        lith_core::process::host_name().map_err(|e| process_io("gethostname", &e, e.to_string()))
    }

    pub fn total_memory() -> std::result::Result<f64, SysError> {
        lith_core::process::memory_bytes(false).map_err(|e| process_io("memory", &e, e.to_string()))
    }

    pub fn free_memory() -> std::result::Result<f64, SysError> {
        lith_core::process::memory_bytes(true).map_err(|e| process_io("memory", &e, e.to_string()))
    }

    pub fn uptime() -> std::result::Result<f64, SysError> {
        lith_core::process::clock(true).map(|d| d.as_secs_f64()).map_err(|e| process_io("clock_gettime", &e, e.to_string()))
    }
}

#[lith::class]
#[repr(C)]
pub struct Process {}

#[lith::methods]
impl Process {
    /// The current directory (Node's `process.cwd()`).
    pub fn current_directory() -> std::result::Result<String, SysError> {
        std::env::current_dir()
            .map(|p| p.to_string_lossy().into_owned())
            .map_err(|e| process_io("getcwd", &e, format!("process.cwd failed: {e}")))
    }

    /// The absolute path of the running executable (Node's `process.execPath`).
    pub fn executable_path() -> std::result::Result<String, SysError> {
        std::env::current_exe()
            .map(|p| p.to_string_lossy().into_owned())
            .map_err(|e| process_io("execPath", &e, format!("process.execPath failed: {e}")))
    }

    /// The environment as the OS gives it, "KEY=value" entries in its order (execve's envp form; not UTF-8: converted
    /// lossily). Kept in that form on purpose: it is the OS's own representation, and process.env keeps the OS order.
    pub fn environment() -> Vec<String> {
        // lith:process also uses this snapshot for default child environments.
        // A driver can supply a bind address alone. Only a launched target has a key.
        let session = std::env::var_os("LITH_DEV_KEY").is_some();
        std::env::vars_os()
            .filter(|(key, _)| !session || !lith_core::hot_hook::DEV_ENV.iter().any(|name| key == *name))
            .map(|(k, v)| format!("{}={}", k.to_string_lossy(), v.to_string_lossy()))
            .collect()
    }

    pub fn process_id() -> u32 {
        std::process::id()
    }

    pub fn parent_process_id() -> i32 {
        lith_core::process::parent_id()
    }

    pub fn change_directory(path: String) -> std::result::Result<(), SysError> {
        std::env::set_current_dir(&path).map_err(|e| SysError {
            path: Some(path.clone()), ..process_io("chdir", &e, format!("chdir '{path}': {e}"))
        })
    }

    pub fn send_signal(pid: i32, signal: i32) -> std::result::Result<(), SysError> {
        lith_io::process::send_signal(pid, signal)
    }

    #[lith(record)]
    pub fn monotonic_time() -> std::result::Result<ClockTime, SysError> {
        let d = lith_core::process::clock(false).map_err(|e| process_io("clock_gettime", &e, e.to_string()))?;
        Ok(ClockTime { seconds: d.as_secs() as f64, nanoseconds: d.subsec_nanos() })
    }

    #[lith(record)]
    pub fn wall_time() -> ClockTime {
        match std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH) {
            Ok(after) => ClockTime { seconds: after.as_secs() as f64, nanoseconds: after.subsec_nanos() },
            Err(before) => {
                let d = before.duration();
                let ns = d.subsec_nanos();
                if ns == 0 {
                    ClockTime { seconds: -(d.as_secs() as f64), nanoseconds: 0 }
                } else {
                    ClockTime { seconds: -((d.as_secs() + 1) as f64), nanoseconds: 1_000_000_000 - ns }
                }
            }
        }
    }

    #[lith(record)]
    pub fn terminal_size(descriptor: i32) -> TerminalSize {
        lith_core::process::terminal_size(descriptor).map_or(TerminalSize { columns: None, rows: None }, |(columns, rows)| TerminalSize { columns: Some(columns), rows: Some(rows) })
    }

    pub fn standard_input() -> Reader {
        #[cfg(unix)]
        let input = lith_io::process::Input::new(std::io::stdin());
        #[cfg(windows)]
        let input = lith_io::process::PipeReader(std::io::stdin());
        Reader::new(input)
    }

    pub fn read_password(scope: &mut Scope<'_>, prompt: String, completion: crate::__native::StaticCompletion) -> Result<Promise<String>> {
        let owner = scope.isolate_reference()?;
        completion.scalar(scope, async move {
            lith_core::exec::shared_runtime()
                .spawn_blocking(move || lith_core::password::read(&prompt, || owner.is_closed()))
                .await
                .map_err(|e| SysError::new("E_IO", "readPassword", e.to_string()))?
                .map_err(|e| process_io("readPassword", &e, format!("readPassword: {e}")).into())
        })
    }

    /// Writes the isolate's line-buffered console output out now, so that it precedes whatever a child writes to the
    /// descriptors it inherits (`spawnAsync` calls this from TS: its export has no scope). Also after each write to stdout().
    pub fn flush_output(scope: &mut Scope<'_>) -> Result<()> {
        scope.flush_output()
    }

    /// Run to completion (Node's spawnSync).
    #[allow(clippy::too_many_arguments)]
    #[lith(record)]
    pub fn spawn_sync(
        scope: &mut Scope<'_>,
        command: String,
        args: Vec<String>,
        cwd: Option<String>,
        env: Option<Vec<String>>,
        stdin: String,
        stdout: String,
        stderr: String,
        input: View<u8>,
    ) -> Result<ChildOutput> {
        let s = spec(command, args, cwd, env, &stdin, &stdout, &stderr)?;
        flush_before_inherit(scope, &s)?;
        input.with_read(scope, |bytes| output(&s, bytes))?
            .map(ChildOutput::from).map_err(|e| spawn_error("spawnSync", &s.command, e))
    }

    /// The same, without blocking the isolate: the child runs and is waited for on the blocking pool.
    #[allow(clippy::too_many_arguments)]
    #[lith(record)]
    pub async fn spawn_async(
        command: String,
        args: Vec<String>,
        cwd: Option<String>,
        env: Option<Vec<String>>,
        stdin: String,
        stdout: String,
        stderr: String,
        input: Vec<u8>,
    ) -> Result<ChildOutput> {
        let s = spec(command, args, cwd, env, &stdin, &stdout, &stderr)?;
            lith_core::exec::shared_runtime()
                .spawn_blocking(move || output(&s, &input).map(ChildOutput::from).map_err(|e| spawn_error("spawn", &s.command, e)))
                .await
                .map_err(|error| SysError::new("E_IO", "spawn", error.to_string()))?
    }

    /// A long-lived child with piped stdin and stdout (stderr per `stderr`: "pipe", "inherit" or "ignore").
    pub fn spawn_piped(
        scope: &mut Scope<'_>,
        command: String,
        args: Vec<String>,
        cwd: Option<String>,
        env: Option<Vec<String>>,
        stderr: String,
    ) -> Result<PipedChildProcess> {
        let s = spec(command, args, cwd, env, "pipe", "pipe", &stderr)?;
        flush_before_inherit(scope, &s)?;
        let child = Piped::spawn(&s).map_err(|e| spawn_error("spawn", &s.command, e))?;
        Ok(PipedChildProcess { child })
    }

    /// Starts `command` with independently selected streams,
    /// this process's descriptors `fds` as the child's fd 3, 4, … and, `detached`, in its own session and process group;
    /// `group` lets `send_signal` reach its whole tree.
    /// Its end goes to `exits` once (a [`ChildExitStatus`]), then the Port closes; the Port keeps the program running until then
    /// (ChildProcess.release_exit_reference lets it exit first, Node's `unref`). A child that cannot start throws `spawn <cmd> ENOENT`.
    #[allow(clippy::too_many_arguments)]
    #[lith(record_port)]
    pub fn spawn_child(
        scope: &mut Scope<'_>,
        command: String,
        args: Vec<String>,
        cwd: Option<String>,
        env: Option<Vec<String>>,
        stdin: String,
        stdout: String,
        stderr: String,
        fds: Vec<i32>,
        detached: bool,
        group: bool,
        kill_on_parent_exit: bool,
        duplex: bool,
        exits: Port<ChildExitStatus>,
    ) -> Result<ChildProcess> {
        let s = match spec(command, args, cwd, env, &stdin, &stdout, &stderr) {
            Ok(s) => s,
            Err(e) => {
                exits.close(scope)?;
                return Err(e);
            }
        };
        if let Err(e) = flush_before_inherit(scope, &s) {
            exits.close(scope)?;
            return Err(e);
        }
        let poster = exits.clone();
        let on_exit = move |exit| {
            poster.post(ChildExitStatus::from(exit));
            poster.done();
        };
        let child_spec = ChildSpec { spec: s.clone(), fds, detached, group, kill_on_parent_exit };
        let started = Running::spawn_streamed(&child_spec, duplex, on_exit);
        let running = match started {
            Ok(r) => r,
            Err(e) => {
                exits.close(scope)?;
                return Err(spawn_error("spawn", &s.command, e));
            }
        };
        Ok(ChildProcess { running, exits })
    }

    /// Starts `command` on a new terminal of `columns` x `rows`; its end goes to `exits` once, as for `spawn_child`.
    #[allow(clippy::too_many_arguments)]
    #[lith(record_port)]
    pub fn open_terminal(
        scope: &mut Scope<'_>,
        command: String,
        args: Vec<String>,
        cwd: Option<String>,
        env: Vec<String>,
        columns: u32,
        rows: u32,
        exits: Port<ChildExitStatus>,
    ) -> Result<PseudoTerminal> {
        let poster = exits.clone();
        let started = size(columns, rows).and_then(|size| {
            let spec = PtySpec { command, args, cwd, env, size };
            lith_io::pty::spawn(&spec, move |exit| {
                poster.post(ChildExitStatus::from(exit));
                poster.done();
            })
            .map_err(|e| spawn_error("spawn", &spec.command, e))
        });
        match started {
            Ok((pty, output, input)) => Ok(PseudoTerminal { pty, output: Some(output), input: Some(input) }),
            Err(e) => {
                exits.close(scope)?;
                Err(e)
            }
        }
    }

    /// When process `pid` started, as text that no later process with the same pid shares; `None` when there is none.
    pub fn started_at(pid: i32) -> Option<String> {
        lith_io::process::started(pid)
    }

    /// Signals the process `pid` that started at `started`, `tree` with its descendants; `false` when that one is gone.
    pub fn send_signal_to(pid: i32, started: String, signal: i32, tree: bool) -> std::result::Result<bool, SysError> {
        lith_io::process::signal_marked(pid, &started, signal, tree)
    }

    /// Whether process `pid` exists (`kill(pid, 0)`: only "no such process" is false).
    pub fn is_alive(pid: f64) -> bool {
        pid.fract() == 0. && pid > 0. && pid <= f64::from(i32::MAX) && lith_io::process::alive(pid as i32)
    }

    /// Blocks this thread for `ms` milliseconds.
    pub fn sleep_sync(ms: f64) {
        lith_io::process::sleep_ms(ms)
    }

    /// Calls `events` with the signal's name each time this process receives `signal` ("SIGINT" …); from then on the signal
    /// no longer has its default action. The Port does not keep the program running (Node's signal listeners do not either).
    /// An unknown name, or a signal that cannot be caught (SIGKILL, SIGSTOP), throws.
    pub fn on_signal(scope: &mut Scope<'_>, signal: String, events: Port<String>) -> Result<()> {
        let poster = Mutex::new(events.clone());
        let name = signal.clone();
        if let Err(e) = lith_io::process::on_signal(&signal, move || {
            poster.lock().post(name.clone());
        }) {
            events.close(scope)?;
            return Err(e.into());
        }
        events.unref(scope)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stdio_modes_are_node_strings() {
        let s = spec("x".into(), vec![], None, None, "pipe", "inherit", "ignore").unwrap();
        assert_eq!((s.stdin, s.stdout, s.stderr), (Mode::Pipe, Mode::Inherit, Mode::Ignore));
        assert!(matches!(spec("x".into(), vec![], None, None, "1", "pipe", "pipe"), Err(Error::Type { expected: "", .. })));
    }

    #[test]
    fn exits_are_named() {
        let code = ChildExitStatus::from(Exit::Code(3));
        assert_eq!((code.status, code.signal), (Some(3.), None));
        let signal = ChildExitStatus::from(Exit::Signal("SIGKILL".into()));
        assert_eq!((signal.status, signal.signal), (None, Some("SIGKILL".to_string())));
        let o = ChildOutput::from(Finished { pid: 7, exit: Exit::Code(0), stdout: b"ab".to_vec(), stderr: b"c".to_vec() });
        assert_eq!((o.pid, o.status, o.signal), (7, Some(0.), None));
        let (stdout, stderr) = (o.stdout, o.stderr);
        assert_eq!(stdout.as_slice(), b"ab");
        assert_eq!(stderr.as_slice(), b"c");
    }
}
