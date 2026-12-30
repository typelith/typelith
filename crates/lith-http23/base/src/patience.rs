//! What a listener does about an error that passes by itself, such as no file descriptor left: it says so once, waits a
//! little longer each time, and goes on. Byte stream listeners and the QUIC server's socket both listen through this.
use std::{future::Future, io::{self, Write}, pin::Pin, sync::{mpsc, LazyLock}, task::{ready, Context, Poll}, time::Duration};
use tokio::time::{sleep, Sleep};

const FIRST: Duration = Duration::from_millis(10);
const LONGEST: Duration = Duration::from_secs(1);

pub struct Patience {
    address: String,
    /// The latest pause; zero while all is well.
    pause: Duration,
    waiting: Option<Pin<Box<Sleep>>>,
}

impl Patience {
    pub fn new(address: String) -> Self {
        Self { address: if address.is_empty() { "the listener".into() } else { address }, pause: Duration::ZERO, waiting: None }
    }

    pub fn address(&self) -> &str {
        &self.address
    }

    /// `attempt`, again and again while its errors are of the passing kind. Dropping the caller ends a pause at once.
    pub fn poll<T>(&mut self, cx: &mut Context<'_>, mut attempt: impl FnMut(&mut Context<'_>) -> Poll<io::Result<T>>) -> Poll<io::Result<T>> {
        loop {
            if let Some(waiting) = &mut self.waiting {
                ready!(waiting.as_mut().poll(cx));
                self.waiting = None;
            }
            match ready!(attempt(cx)) {
                Ok(value) => {
                    if !self.pause.is_zero() {
                        self.pause = Duration::ZERO;
                        self.say("accepts again");
                    }
                    return Poll::Ready(Ok(value));
                }
                Err(error) if passes(&error) => {
                    if self.pause.is_zero() {
                        self.say(&format!("cannot accept: {error}; trying again"));
                    }
                    self.pause = (self.pause * 2).clamp(FIRST, LONGEST);
                    self.waiting = Some(Box::pin(sleep(self.pause)));
                }
                Err(error) => return Poll::Ready(Err(error)),
            }
        }
    }

    fn say(&self, what: &str) {
        // A full stderr pipe must never block a transport worker. Drop excess diagnostics.
        static LINES: LazyLock<mpsc::SyncSender<String>> = LazyLock::new(|| {
            let (tx, rx) = mpsc::sync_channel::<String>(32);
            let _ = std::thread::Builder::new().name("http23-log".into()).spawn(move || {
                for line in rx {
                    let _ = writeln!(io::stderr(), "{line}");
                }
            });
            tx
        });
        let _ = LINES.try_send(format!("@typelith/http: {} {what}", self.address));
    }
}

/// The process or the system is short of something that others give back.
fn passes(error: &io::Error) -> bool {
    #[cfg(unix)]
    let short = {
        use nix::errno::Errno::{EMFILE, ENFILE, ENOBUFS, ENOMEM};
        [EMFILE as i32, ENFILE as i32, ENOBUFS as i32, ENOMEM as i32]
    };
    // ERROR_TOO_MANY_OPEN_FILES, _NOT_ENOUGH_MEMORY, _OUTOFMEMORY, _NO_SYSTEM_RESOURCES, _NOT_ENOUGH_QUOTA; WSAEMFILE, WSAENOBUFS
    #[cfg(windows)]
    let short = [4, 8, 14, 1450, 1816, 10024, 10055];
    error.raw_os_error().is_some_and(|code| short.contains(&code))
}
