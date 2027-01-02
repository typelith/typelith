//! Pseudo terminals (`lith:process`'s `openPty`): a program on a terminal of its own, whose screen we read and whose keyboard we
//! write. Unix: a pty pair, the program leading a session. Windows: a pseudo console with the program in a job object.
//!
//! Output is only read when the consumer asks: an unread terminal fills up and its program waits. A read never ends inside a
//! UTF-8 character, however the program or the kernel cut its output.
use crate::process::{Exit, SpawnError};
use lith_core::kernel::SysError;
use std::io;
use std::pin::Pin;
#[cfg(unix)]
use std::task::ready;
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, ReadBuf};

#[cfg(unix)]
pub use lith_core::pty::Size;
#[cfg(windows)]
pub use lith_core::winproc::console::Size;

/// A program to run on a terminal. `env` is its whole environment ("K=V").
#[derive(Debug, Clone)]
pub struct PtySpec {
    pub command: String,
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: Vec<String>,
    pub size: Size,
}

/// Bytes at the end of `data` that begin a UTF-8 character without finishing it (0 to 3).
fn unfinished(data: &[u8]) -> usize {
    for back in 1..=data.len().min(3) {
        let need = match data[data.len() - back] {
            0x80..=0xbf => continue,
            0xc2..=0xdf => 2,
            0xe0..=0xef => 3,
            0xf0..=0xf4 => 4,
            _ => 1,
        };
        return if need > back { back } else { 0 };
    }
    0
}

/// Keeps the beginning of a character back until its end has been read.
pub struct WholeCharacters<R> {
    inner: R,
    held: [u8; 3],
    len: usize,
}

impl<R> WholeCharacters<R> {
    fn new(inner: R) -> Self { Self { inner, held: [0; 3], len: 0 } }
}

impl<R: AsyncRead + Unpin> AsyncRead for WholeCharacters<R> {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        let this = &mut *self;
        if buf.remaining() < 4 {
            // No room for a whole character: plain bytes.
            if this.len == 0 {
                return Pin::new(&mut this.inner).poll_read(cx, buf);
            }
            let n = this.len.min(buf.remaining());
            buf.put_slice(&this.held[..n]);
            this.held.copy_within(n.., 0);
            this.len -= n;
            return Poll::Ready(Ok(()));
        }
        let start = buf.filled().len();
        loop {
            buf.put_slice(&this.held[..this.len]);
            let read = Pin::new(&mut this.inner).poll_read(cx, buf);
            let end = buf.filled().len();
            if !matches!(read, Poll::Ready(Ok(()))) {
                buf.set_filled(start);
                return read;
            }
            if end == start + this.len {
                // The end: what is held never gets finished.
                this.len = 0;
                return Poll::Ready(Ok(()));
            }
            let hold = unfinished(&buf.filled()[start..]);
            this.held[..hold].copy_from_slice(&buf.filled()[end - hold..]);
            this.len = hold;
            buf.set_filled(end - hold);
            if end - hold > start {
                return Poll::Ready(Ok(()));
            }
        }
    }
}

#[cfg(unix)]
mod sys {
    use super::*;
    use crate::process::{command, Mode, Running, Spec};
    use parking_lot::Mutex;
    use std::fs::File;
    use std::io::{Read, Write};
    use std::os::fd::AsFd;
    use std::process::Stdio;
    use std::sync::Arc;
    use std::task::Waker;
    use tokio::io::unix::AsyncFd;

    /// Our side of the terminal. It closes once: when the program's side is gone, on `close`, or with its last user.
    #[derive(Default)]
    struct Terminal {
        file: Option<AsyncFd<File>>,
        reader: Option<Waker>,
        writer: Option<Waker>,
    }

    impl Terminal {
        fn close(&mut self) {
            self.file = None;
            for waker in [self.reader.take(), self.writer.take()].into_iter().flatten() {
                waker.wake();
            }
        }
    }

    type Shared = Arc<Mutex<Terminal>>;

    pub struct Output(Shared);

    impl AsyncRead for Output {
        fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
            let mut terminal = self.0.lock();
            terminal.reader = Some(cx.waker().clone());
            loop {
                let Some(file) = &terminal.file else { return Poll::Ready(Ok(())) };
                let mut guard = ready!(file.poll_read_ready(cx))?;
                match guard.try_io(|file| file.get_ref().read(buf.initialize_unfilled())) {
                    Ok(Ok(n)) if n > 0 => {
                        buf.advance(n);
                        return Poll::Ready(Ok(()));
                    }
                    Ok(Err(e)) if e.kind() == io::ErrorKind::Interrupted => {}
                    // Linux reports the end, when no program has the terminal open any more, as EIO.
                    Ok(Err(e)) if e.raw_os_error() != Some(crate::errno::posix::EIO) => return Poll::Ready(Err(e)),
                    Ok(_) => {
                        terminal.close();
                        return Poll::Ready(Ok(()));
                    }
                    Err(_would_block) => {}
                }
            }
        }
    }

    pub struct Input(Shared);

    impl tokio::io::AsyncWrite for Input {
        fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, data: &[u8]) -> Poll<io::Result<usize>> {
            let mut terminal = self.0.lock();
            terminal.writer = Some(cx.waker().clone());
            loop {
                let Some(file) = &terminal.file else { return Poll::Ready(Err(io::ErrorKind::BrokenPipe.into())) };
                let mut guard = ready!(file.poll_write_ready(cx))?;
                match guard.try_io(|file| file.get_ref().write(data)) {
                    Ok(Err(e)) if e.kind() == io::ErrorKind::Interrupted => {}
                    Ok(r) => return Poll::Ready(r),
                    Err(_would_block) => {}
                }
            }
        }
        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> { Poll::Ready(Ok(())) }
        fn poll_shutdown(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<io::Result<()>> { Poll::Ready(Ok(())) }
    }

    pub struct Pty {
        running: Running,
        terminal: Shared,
    }

    impl Pty {
        pub fn spawn(spec: &PtySpec, on_exit: impl FnOnce(Exit) + Send + 'static) -> Result<(Pty, Output, Input), SpawnError> {
            let failed = |e: io::Error| SpawnError::of(&e);
            let _reactor = lith_core::exec::shared_runtime().enter();
            let (ours, theirs) = lith_core::pty::open(spec.size).map_err(failed)?;
            let terminal = Terminal { file: Some(ours), ..Terminal::default() };
            let mut c = command(&Spec {
                command: spec.command.clone(), args: spec.args.clone(), cwd: spec.cwd.clone(), env: Some(spec.env.clone()),
                stdin: Mode::Ignore, stdout: Mode::Ignore, stderr: Mode::Ignore,
            })?;
            c.stdin(Stdio::from(theirs.try_clone().map_err(failed)?));
            c.stdout(Stdio::from(theirs.try_clone().map_err(failed)?));
            c.stderr(Stdio::from(theirs));
            lith_core::pty::control(&mut c);
            // It leads its session, so also its group: the tree is all of that.
            let running = Running::launch(c, true, None, on_exit)?;
            let terminal = Arc::new(Mutex::new(terminal));
            Ok((Pty { running, terminal: terminal.clone() }, Output(terminal.clone()), Input(terminal)))
        }
        pub fn pid(&self) -> u32 { self.running.pid() }
        pub fn started(&self) -> Option<&str> { self.running.started() }
        pub fn resize(&self, size: Size) -> Result<(), SysError> {
            match &self.terminal.lock().file {
                Some(file) => lith_core::pty::resize(file.get_ref().as_fd(), size).map_err(|e| crate::process::pipe_error("resize", &e)),
                None => Ok(()),
            }
        }
        pub fn kill(&self, signal: &str) -> Result<(), SysError> { self.running.kill_tree(signal) }
        /// Kills what is left of the tree and closes the terminal, whatever may still hold its other side.
        pub fn close(&self) -> Result<(), SysError> {
            let killed = self.kill("SIGKILL");
            self.terminal.lock().close();
            killed
        }
    }
}

#[cfg(windows)]
mod sys {
    use super::*;
    use crate::process::{pipe_error, signal_name, signal_number, PipeReader, PipeWriter};
    use lith_core::winproc::{console, Job};
    use std::fs::File;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicI32, Ordering};
    use std::sync::Arc;

    pub type Output = PipeReader<File>;
    pub type Input = PipeWriter<File>;

    pub struct Pty {
        pid: u32,
        started: Option<String>,
        console: Arc<console::Console>,
        job: Arc<Job>,
        /// The signal `kill` ended it with (0: none), reported as its exit as libuv does.
        signaled: Arc<AtomicI32>,
    }

    /// The executable `command` names: as given when it has a directory, else from the PATH the program will get.
    fn find(command: &str, env: &[String]) -> Result<PathBuf, SpawnError> {
        let missing = SpawnError { code: "ENOENT", errno: None };
        // `python3.11` has a dot and no extension: only a program's own extensions count
        let runs = Path::new(command).extension().is_some_and(|e| ["exe", "com", "bat", "cmd"].iter().any(|x| e.eq_ignore_ascii_case(x)));
        let name = if runs { command.to_owned() } else { format!("{command}.exe") };
        // CreateProcessW hands batch files to cmd.exe, whose quoting rules the argument list does not follow.
        if [".bat", ".cmd"].iter().any(|e| name.to_ascii_lowercase().ends_with(e)) || name.contains(['"', '\0']) {
            return Err(SpawnError { code: "EINVAL", errno: None });
        }
        if command.contains(['/', '\\']) {
            return Some(PathBuf::from(name)).filter(|p| p.is_file()).ok_or(missing);
        }
        let path = env.iter().filter_map(|e| e.split_once('=')).rfind(|(k, _)| k.eq_ignore_ascii_case("PATH")).map_or("", |(_, v)| v);
        std::env::split_paths(path).map(|dir| dir.join(&name)).find(|p| p.is_file()).ok_or(missing)
    }

    impl Pty {
        pub fn spawn(spec: &PtySpec, on_exit: impl FnOnce(Exit) + Send + 'static) -> Result<(Pty, Output, Input), SpawnError> {
            let failed = |e: io::Error| SpawnError::of(&e);
            if spec.args.iter().chain(&spec.cwd).chain(&spec.env).any(|a| a.contains('\0')) {
                return Err(SpawnError { code: "EINVAL", errno: None });
            }
            let program = find(&spec.command, &spec.env)?;
            let program = program.to_str().ok_or(SpawnError { code: "EINVAL", errno: None })?;
            let job = Arc::new(Job::new().map_err(failed)?);
            let launch = console::Launch { program, args: &spec.args, cwd: spec.cwd.as_deref(), env: &spec.env, size: spec.size };
            let console::Started { console, process, pid, input, output } = console::start(&launch, &job).map_err(failed)?;
            let (console, signaled) = (Arc::new(console), Arc::new(AtomicI32::new(0)));
            let pty = Pty { pid, started: crate::process::started(pid as i32), console: console.clone(), job: job.clone(), signaled: signaled.clone() };
            let waiter = std::thread::Builder::new().name("lith-pty-wait".into()).stack_size(128 * 1024).spawn(move || {
                let code = console::wait(&process);
                on_exit(match (signaled.load(Ordering::SeqCst), code) {
                    (0, Ok(code)) => Exit::Code(code),
                    (0, Err(_)) => Exit::Code(-1),
                    (n, _) => Exit::Signal(signal_name(n)),
                });
                // Lets the reader come to an end; other programs on the console are closed with it, as with its window.
                console.close();
                lith_core::winproc::keep_job(job);
            });
            waiter.map_err(failed)?;
            Ok((pty, PipeReader(output), PipeWriter::new(input)))
        }
        pub fn pid(&self) -> u32 { self.pid }
        pub fn started(&self) -> Option<&str> { self.started.as_deref() }
        pub fn resize(&self, size: Size) -> Result<(), SysError> { self.console.resize(size).map_err(|e| pipe_error("resize", &e)) }
        /// Every signal that ends a program there ends the job, SIGHUP included: it closes the terminal's window.
        pub fn kill(&self, signal: &str) -> Result<(), SysError> {
            let n = signal_number(signal).ok_or_else(|| SysError::new("EINVAL", "kill", format!("Unknown signal: {signal}")))?;
            if !["SIGHUP", "SIGINT", "SIGTERM", "SIGKILL"].contains(&signal) {
                return Err(SysError::new("ENOSYS", "kill", format!("ENOSYS: {signal} cannot be sent to a terminal on Windows")));
            }
            let _ = self.signaled.compare_exchange(0, n, Ordering::SeqCst, Ordering::SeqCst);
            self.job.terminate().map_err(|e| pipe_error("kill", &e))
        }
        pub fn close(&self) -> Result<(), SysError> { self.kill("SIGKILL") }
    }
}

pub use sys::{Input, Output, Pty};

/// Starts `spec` on a new terminal; `on_exit` is called once, on another thread, when the program ends (its output may end later).
pub fn spawn(spec: &PtySpec, on_exit: impl FnOnce(Exit) + Send + 'static) -> Result<(Pty, WholeCharacters<Output>, Input), SpawnError> {
    let (pty, output, input) = Pty::spawn(spec, on_exit)?;
    Ok((pty, WholeCharacters::new(output), input))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;

    #[test]
    fn unfinished_characters() {
        for (data, n) in [("", 0), ("ab", 0), ("é", 0), ("中", 0), ("😀", 0)] {
            assert_eq!(unfinished(data.as_bytes()), n, "{data}");
        }
        assert_eq!([unfinished(&"é".as_bytes()[..1]), unfinished(&"a中".as_bytes()[..3]), unfinished(&"😀".as_bytes()[..3])], [1, 2, 3]);
        // not UTF-8 at all: nothing to wait for
        assert_eq!([unfinished(&[0xff]), unfinished(&[0x80, 0x80, 0x80, 0x80])], [0, 0]);
    }

    /// Whatever the pieces the source comes in, every read is whole characters and nothing is lost.
    #[tokio::test]
    async fn reads_end_between_characters() {
        let text = "a中文é😀 宽字符\r\n".repeat(20);
        for piece in 1..=7 {
            let mut source = pieces(text.as_bytes(), piece);
            let (mut all, mut buf) = (Vec::new(), [0u8; 16]);
            loop {
                let n = source.read(&mut buf).await.unwrap();
                if n == 0 { break }
                std::str::from_utf8(&buf[..n]).unwrap_or_else(|_| panic!("a read of {piece}-byte pieces ends inside a character"));
                all.extend_from_slice(&buf[..n]);
            }
            assert_eq!(all, text.as_bytes());
            // a view too small for a character still gets every byte
            let (mut source, mut all, mut byte) = (pieces(text.as_bytes(), piece), Vec::new(), [0u8; 1]);
            while source.read(&mut byte).await.unwrap() == 1 { all.push(byte[0]) }
            assert_eq!(all, text.as_bytes());
        }
        // a character the source never finishes is passed on at the end
        let mut all = Vec::new();
        pieces(&"中".as_bytes()[..2], 1).read_to_end(&mut all).await.unwrap();
        assert_eq!(all, &"中".as_bytes()[..2]);
    }

    struct Pieces<'a>(&'a [u8], usize);
    impl AsyncRead for Pieces<'_> {
        fn poll_read(mut self: Pin<&mut Self>, _: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
            let n = self.1.min(self.0.len()).min(buf.remaining());
            let (now, later) = self.0.split_at(n);
            buf.put_slice(now);
            self.0 = later;
            Poll::Ready(Ok(()))
        }
    }
    fn pieces(data: &[u8], piece: usize) -> WholeCharacters<Pieces<'_>> { WholeCharacters::new(Pieces(data, piece)) }

    #[cfg(unix)]
    mod unix {
        use super::*;
        use std::time::Duration;
        use tokio::io::AsyncWriteExt;
        use tokio::sync::oneshot;

        const T: Duration = Duration::from_secs(20);

        struct Session {
            pty: Pty,
            output: WholeCharacters<Output>,
            input: Input,
            exit: oneshot::Receiver<Exit>,
            seen: String,
        }

        fn open(command: &str, args: &[&str]) -> Session {
            let (tx, exit) = oneshot::channel();
            let env = std::env::vars().filter(|(k, _)| k == "PATH").map(|(k, v)| format!("{k}={v}"))
                .chain(["TERM=xterm-256color".into(), "LC_ALL=C.UTF-8".into(), "PS1=$ ".into()]).collect();
            let spec = PtySpec { command: command.into(), args: args.iter().map(|a| a.to_string()).collect(), cwd: None, env, size: Size { columns: 80, rows: 24 } };
            let (pty, output, input) = spawn(&spec, move |e| { let _ = tx.send(e); }).unwrap();
            Session { pty, output, input, exit, seen: String::new() }
        }

        impl Session {
            async fn until(&mut self, what: &str) {
                let found = tokio::time::timeout(T, async {
                    let mut buf = [0u8; 4096];
                    while !self.seen.contains(what) {
                        match self.output.read(&mut buf).await.unwrap() {
                            0 => return false,
                            n => self.seen.push_str(std::str::from_utf8(&buf[..n]).unwrap()),
                        }
                    }
                    true
                }).await;
                assert_eq!(found, Ok(true), "{what:?} not in {:?}", self.seen);
                let at = self.seen.find(what).unwrap() + what.len();
                self.seen.drain(..at);
            }
            async fn type_in(&mut self, text: &str) { self.input.write_all(text.as_bytes()).await.unwrap() }
            async fn end(&mut self) -> String {
                let mut rest = Vec::new();
                tokio::time::timeout(T, self.output.read_to_end(&mut rest)).await.expect("the output never ended").unwrap();
                String::from_utf8(rest).unwrap()
            }
            async fn exited(&mut self) -> Exit { tokio::time::timeout(T, &mut self.exit).await.expect("still running").unwrap() }
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_shell_has_a_terminal_a_size_and_an_exit_code() {
            let mut s = open("bash", &["--norc", "--noediting", "-i"]);
            s.type_in("test -t 0 && test -t 1 && echo tty=$((40+2)); stty size\n").await;
            s.until("tty=42\r\n24 80\r\n").await;
            s.type_in("trap 'echo resized $(stty size)' WINCH; echo set=$((1+1))\n").await;
            s.until("set=2\r\n").await;
            s.pty.resize(Size { columns: 132, rows: 50 }).unwrap();
            s.type_in("\n").await;
            s.until("resized 50 132\r\n").await;
            // the prompt must not come between the bytes of a character that the terminal echoes
            s.type_in("echo ready=$((1+1))\n").await;
            s.until("ready=2\r\n$ ").await;
            s.type_in("printf '%s\\n' 中文宽字符😀 | rev\n").await;
            s.until("😀符字宽文中\r\n").await;
            // Ctrl-C reaches the job in the foreground, not the shell
            s.type_in("sleep 60\n").await;
            s.until("sleep 60\r\n").await;
            tokio::time::sleep(Duration::from_millis(200)).await;
            s.type_in("\x03").await;
            s.type_in("echo after=$?\n").await;
            s.until("after=130\r\n").await;
            s.type_in("exit 7\n").await;
            // macOS holds the exit until the terminal has been read to its end.
            s.end().await;
            assert_eq!(s.exited().await, Exit::Code(7));
            s.pty.resize(Size { columns: 10, rows: 10 }).unwrap(); // ended: nothing to resize
            assert_eq!(s.input.write_all(b"x").await.unwrap_err().kind(), io::ErrorKind::BrokenPipe);
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn line_editing_erases_a_whole_character() {
            let mut s = open("sh", &["-c", "stty -echo; echo ready; read -r line; printf '<%s>' \"$line\""]);
            s.until("ready\r\n").await;
            s.type_in("中文\x7f\n").await;
            assert_eq!(s.end().await, "<中>");
            assert_eq!(s.exited().await, Exit::Code(0));
        }

        #[tokio::test(flavor = "multi_thread")]
        #[cfg_attr(target_vendor = "apple", ignore = "requires Linux: macOS has no watch(1)")]
        async fn a_full_screen_program_runs_and_is_left_with_its_screen_restored() {
            let mut s = open("watch", &["-n1", "echo 宽字符"]);
            s.until("\x1b[?1049h").await; // the alternate screen
            s.until("宽字符").await;
            s.type_in("\x03").await;
            assert!(s.end().await.contains("\x1b[?1049l"));
            assert_eq!(s.exited().await, Exit::Code(0));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn an_unread_terminal_holds_its_program_back() {
            let mut s = open("sh", &["-c", "i=0; while [ $i -lt 40000 ]; do echo 中$i; i=$((i+1)); done; echo end"]);
            tokio::time::sleep(Duration::from_millis(500)).await;
            assert!(s.exit.try_recv().is_err(), "it finished though nobody read its 400 KB");
            let all = s.end().await;
            let lines: Vec<&str> = all.lines().collect();
            assert_eq!((lines.len(), lines[0], lines[39_999], lines[40_000]), (40_001, "中0", "中39999", "end"));
            assert_eq!(s.exited().await, Exit::Code(0));
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn closing_ends_every_job_of_the_shell() {
            let mut s = open("bash", &["--norc", "--noediting", "-i"]);
            // a job in its own group that ignores the hangup, and one in a new session
            s.type_in("(trap '' HUP TERM; sh -c 'echo a=$PPID'; while :; do sleep 1; done) &\n").await;
            // macOS has no setsid(1)
            let new_session = if cfg!(target_vendor = "apple") { "perl -MPOSIX -e 'if ($p = fork) { waitpid $p, 0; exit } POSIX::setsid(); exec @ARGV'" } else { "setsid -w" };
            s.type_in(&format!("{new_session} bash -c 'echo b=$$; exec sleep 60' &\n")).await;
            let mut buf = [0u8; 4096];
            let pid = |seen: &str, key: &str| seen.split(key).skip(1).find_map(|t| t.split_once('\r')?.0.parse::<i32>().ok());
            let pids = tokio::time::timeout(T, async {
                loop {
                    let n = s.output.read(&mut buf).await.unwrap();
                    s.seen.push_str(std::str::from_utf8(&buf[..n]).unwrap());
                    if let (Some(a), Some(b)) = (pid(&s.seen, "a="), pid(&s.seen, "b=")) { return [a, b] }
                }
            }).await.unwrap();
            assert!(pids.iter().all(|&p| crate::process::alive(p)));
            // a read that is waiting ends too
            let reader = tokio::spawn(async move { s.output.read_to_end(&mut Vec::new()).await });
            s.pty.close().unwrap();
            tokio::time::timeout(T, reader).await.expect("the reader still waits").unwrap().unwrap();
            assert_eq!(tokio::time::timeout(T, s.exit).await.unwrap().unwrap(), Exit::Signal("SIGKILL".into()));
            for p in pids {
                let start = std::time::Instant::now();
                while lith_core::process_table::entry(p).unwrap().is_some_and(|e| !e.zombie) {
                    assert!(start.elapsed() < T, "{p} is still running");
                    std::thread::sleep(Duration::from_millis(5));
                }
            }
        }

        #[tokio::test(flavor = "multi_thread")]
        async fn a_hangup_is_the_exit_signal_and_a_missing_program_is_an_error() {
            let mut s = open("sleep", &["60"]);
            s.pty.kill("SIGHUP").unwrap();
            assert_eq!(s.exited().await, Exit::Signal("SIGHUP".into()));
            assert_eq!(s.end().await, "");

            let spec = PtySpec { command: "/no/such/program".into(), args: vec![], cwd: None, env: vec![], size: Size { columns: 80, rows: 24 } };
            assert_eq!(spawn(&spec, |_| {}).err().unwrap().code, "ENOENT");
        }
    }
}
