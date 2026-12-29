//! OS thread ownership only. Startup does not install an isolate or signal guard.
//! Dropping a Thread detaches it; join consumes it and synchronizes with exit.
//!
//! `spawn_owned` uses `std::thread::Builder`: on macOS worker threads get the same stack size as the main thread, other platforms use the system default;
//! join returns an unwind of the entry as a thread error.
pub use hosted::*;

mod hosted {
    use super::super::{Error, Result};

    /// A worker thread (std::thread); dropping it detaches the thread.
    #[derive(Debug)]
    pub struct Thread {
        handle: std::thread::JoinHandle<()>,
    }

    impl Thread {
        pub fn is_finished(&self) -> bool {
            self.handle.is_finished()
        }
        pub fn join(self) -> Result<()> {
            self.handle.join().map_err(|_| Error::InvalidInput)
        }
    }

    use lith_core::platform::thread::default_stack_size;

    // Only the launching test thread can arm its next spawn. The child
    // pauses before any user of spawn_owned can run its first instruction.
    #[cfg(test)]
    std::thread_local! {
        pub(crate) static BEFORE_ENTRY: std::cell::Cell<Option<Box<dyn FnOnce() + Send>>> =
            const { std::cell::Cell::new(None) };
    }

    /// Safe ownership-transfer wrapper. Recoverable panics are observed at join.
    pub fn spawn_owned<F: FnOnce() + Send + 'static>(entry: F) -> Result<Thread> {
        let mut builder = std::thread::Builder::new();
        // Darwin's 512 KiB pthread stack overflows compiling JSX. Match the 8 MiB main stack.
        let stack = if cfg!(target_os = "macos") { Some(8 * 1024 * 1024) } else { default_stack_size() };
        if let Some(size) = stack {
            builder = builder.stack_size(size);
        }
        #[cfg(test)]
        let pause = BEFORE_ENTRY.take();
        let run = move || {
            #[cfg(test)]
            if let Some(pause) = pause { pause(); }
            entry();
        };
        match builder.spawn(run) {
            Ok(handle) => Ok(Thread { handle }),
            Err(error) => Err(error
                .raw_os_error()
                .map_or(Error::InvalidInput, |code| Error::System(code as u32))),
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
#[test]
fn macos_worker_stack_budget() {
    let (tx, rx) = std::sync::mpsc::channel();
    let worker = spawn_owned(move || {
        let bounds = lith_core::platform::stack::current_bounds();
        let _ = tx.send(bounds.map(|b| b.upper - b.lower));
    })
    .unwrap();
    worker.join().unwrap();
    assert!(rx.recv().unwrap().unwrap() >= 8 * 1024 * 1024);
}
