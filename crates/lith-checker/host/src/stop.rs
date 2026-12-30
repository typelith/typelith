//! How `lith` ends. A signal is answered on the thread that takes it: the main thread of the compiler is busy for many seconds at a time, and
//! until it is free the children would live on and the user would wait. The driver says here what it started and what it made.
use lith::Scope;
use lith_io::process::{exit_now as end, on_signal, signal_number, started, Followed};
use parking_lot::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

/// What a program or a tool of the build gets of the signal before SIGKILL. `lith` ends within two seconds.
const GRACE: Duration = Duration::from_millis(1500);
/// How long `lith` waits for what it has killed. A process that the kernel holds is not worth more.
const REAPING: Duration = Duration::from_millis(500);

struct Child {
    id: (i32, String),
    process: Followed,
    /// Ctrl-C reached it with `lith`, and a second one would run its handler again.
    in_terminal: bool,
}

struct Live {
    children: Vec<Child>,
    dirs: Vec<String>,
    armed: bool,
    /// How many children and directories are being made and are not in the lists yet.
    held: u32,
    /// The signal that ends this process, once there is one.
    signal: Option<i32>,
    /// A second signal has come: what is left gets no more time.
    at_once: bool,
}

static LIVE: Mutex<Live> = Mutex::new(Live { children: Vec::new(), dirs: Vec::new(), armed: false, held: 0, signal: None, at_once: false });

fn live() -> MutexGuard<'static, Live> {
    LIVE.lock()
}

impl Child {
    fn signal(&mut self, signal: i32) {
        if !(self.in_terminal && signal_number("SIGINT") == Some(signal)) {
            self.process.signal(signal);
        }
    }

    /// Nothing of it is left, not even an entry in the process table: a thread of the runtime waits for each child and reaps it. Until then
    /// a killed process can still have its ports and its files. On Windows an open handle keeps the entry, and what has ended has let go.
    fn gone(&self) -> bool {
        !self.process.lives() && (cfg!(windows) || started(self.id.0).as_deref() != Some(&self.id.1))
    }
}

/// Called on the thread that takes the signals. It has to be free for a second one, which ends the wait of the first.
fn interrupted(name: &str) {
    let signal = signal_number(name).unwrap_or(0);
    let mut live = live();
    if live.signal.is_some() {
        live.at_once = true;
        return;
    }
    live.signal = Some(signal);
    for child in &mut live.children {
        child.signal(signal);
    }
    drop(live);
    if std::thread::Builder::new().name("lith-stop".into()).spawn(move || stop(signal)).is_err() {
        stop(signal);
    }
}

fn stop(signal: i32) -> ! {
    let until = Instant::now() + GRACE;
    while Instant::now() < until && {
        let live = live();
        !live.at_once && (live.held > 0 || live.children.iter().any(|c| c.process.lives()))
    } {
        std::thread::sleep(Duration::from_millis(10));
    }
    // Kept to the end: nothing more is started or made
    let mut live = live();
    for child in &mut live.children {
        child.process.signal(signal_number("SIGKILL").unwrap_or(9));
    }
    let until = Instant::now() + REAPING;
    while Instant::now() < until && !live.children.iter().all(Child::gone) {
        std::thread::sleep(Duration::from_millis(2));
    }
    for dir in &live.dirs {
        // A thread of the compiler can still write into it
        for _ in 0..5 {
            match std::fs::remove_dir_all(dir) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => {}
                _ => break,
            }
        }
    }
    end(128 + signal)
}

/// After a signal the driver has nothing more to do or to say: the thread of the signal ends the process.
fn wait_for_the_end(live: MutexGuard<'static, Live>) -> ! {
    drop(live);
    loop {
        std::thread::park();
    }
}

fn arm(live: &mut Live) -> Result<(), String> {
    if !live.armed {
        for name in ["SIGINT", "SIGTERM", "SIGHUP"] {
            on_signal(name, move || interrupted(name)).map_err(|e| e.message)?;
        }
        live.armed = true;
    }
    Ok(())
}

/// Before a child is started or a directory made: until `release`, a signal does not end the process without them.
#[lith::export]
pub fn hold() -> Result<(), String> {
    let mut live = live();
    arm(&mut live)?;
    if live.signal.is_some() {
        wait_for_the_end(live);
    }
    live.held += 1;
    Ok(())
}

#[lith::export]
pub fn release() {
    live().held -= 1;
}

/// A child that ends with `lith`; `started` is its identity beside the pid, `tree` says that it leads a group.
#[lith::export]
pub fn track_child(pid: i32, started: &str, tree: bool, in_terminal: bool) -> Result<(), String> {
    let mut live = live();
    arm(&mut live)?;
    let mut child = Child { id: (pid, started.into()), process: Followed::new(pid, started, tree), in_terminal };
    if let Some(signal) = live.signal {
        child.signal(signal);
    }
    live.children.push(child);
    Ok(())
}

/// The child has ended. After a signal it stays: what is left of its tree is killed at the end.
#[lith::export]
pub fn forget_child(pid: i32, started: &str) {
    let mut live = live();
    if live.signal.is_none() {
        live.children.retain(|c| c.id.0 != pid || c.id.1 != started);
    }
}

/// A directory that is removed when a signal ends `lith`.
#[lith::export]
pub fn track_dir(path: String) -> Result<(), String> {
    let mut live = live();
    arm(&mut live)?;
    live.dirs.push(path);
    Ok(())
}

#[lith::export]
pub fn forget_dir(path: &str) {
    live().dirs.retain(|dir| dir != path);
}

/// Whether a signal is ending this process.
#[lith::export]
pub fn stopping() -> bool {
    live().signal.is_some()
}

/// Ends `lith` with `code`, or as the signal says when there was one. Without the exit handlers of the process: those of LLVM take apart
/// what its other threads still use.
#[lith::export]
pub fn exit_now(scope: &mut Scope<'_>, code: i32) -> Result<(), String> {
    let _ = scope.flush_output();
    let live = live();
    if live.signal.is_some() {
        wait_for_the_end(live);
    }
    end(code)
}
