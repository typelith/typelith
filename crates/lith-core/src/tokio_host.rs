//! Carries the Tokio of native modules on the shared runtime. A module is linked with a Tokio of its own, whose tasks, timers and sockets
//! the runtime of the program cannot see. With the patch that `lith init --rust` applies, that Tokio starts no threads: it hands its woken
//! tasks, its blocking jobs and its driver over this table (`tokio::runtime::hosted` has the other side).

use lith_abi::{TokioHost, TokioJob, TokioPump, TOKIO_HOST_VERSION};

use crate::exec::{shared_runtime, WORKERS};

/// A job that is dropped before it ran says so.
struct Once(Option<TokioJob>);
// SAFETY: the module makes a job for any thread; both words belong to it alone.
unsafe impl Send for Once {}

impl Once {
    fn new(job: TokioJob) -> Self {
        Self(Some(job))
    }
    fn end(&mut self, run: bool) {
        if let Some(TokioJob { a, b, call }) = self.0.take() {
            // SAFETY: the words of this job, and `take` lets it be called only once.
            unsafe { call(a, b, run) }
        }
    }
}

impl Drop for Once {
    fn drop(&mut self) {
        self.end(false);
    }
}

extern "C" fn run(job: TokioJob, later: bool) {
    let mut job = Once::new(job);
    shared_runtime().spawn(async move {
        if later {
            tokio::task::yield_now().await;
        }
        job.end(true);
    });
}

extern "C" fn run_blocking(job: TokioJob) {
    let mut job = Once::new(job);
    shared_runtime().spawn_blocking(move || job.end(true));
}

extern "C" fn block_in_place(job: TokioJob) {
    let mut job = Once::new(job);
    tokio::task::block_in_place(|| job.end(true));
}

/// `false`: the module turns its driver on a thread of its own. There is no descriptor to wait for on Windows.
#[cfg(not(unix))]
extern "C" fn drive(_: i32, _: TokioPump) -> bool {
    false
}

#[cfg(unix)]
extern "C" fn drive(fd: i32, pump: TokioPump) -> bool {
    use lith_abi::{TOKIO_TURN_NEVER as NEVER, TOKIO_TURN_STOP as STOP};
    use std::time::Duration;
    use tokio::io::{unix::AsyncFd, Interest};
    use tokio::time::{sleep_until, Instant};

    struct Pumping(TokioPump);
    // SAFETY: the module lets any thread turn its driver, one at a time.
    unsafe impl Send for Pumping {}
    impl Pumping {
        fn turn(&self) -> u64 {
            // SAFETY: `data` lives until `release`.
            unsafe { (self.0.turn)(self.0.data) }
        }
    }
    impl Drop for Pumping {
        fn drop(&mut self) {
            // SAFETY: once, and after the last turn.
            unsafe { (self.0.release)(self.0.data) }
        }
    }

    let _enter = shared_runtime().enter();
    // SAFETY: the module keeps the descriptor open until `release`, which comes after the end of the watch.
    let Ok(watch) = (unsafe { AsyncFd::register_with_interest(fd, Interest::READABLE) }) else {
        return false;
    };
    let pump = Pumping(pump);
    shared_runtime().spawn(async move {
        // In this order: the descriptor is closed by `release`, and has to be watched no more by then.
        let (pump, watch) = (pump, watch);
        let sleep = sleep_until(Instant::now());
        tokio::pin!(sleep);
        // The readiness is cleared before the turn: an event during it makes the descriptor ready again.
        loop {
            match pump.turn() {
                STOP => return,
                0 => tokio::task::yield_now().await,
                NEVER => {
                    if let Ok(mut ready) = watch.readable().await {
                        ready.clear_ready();
                    }
                }
                wait => {
                    sleep.as_mut().reset(Instant::now() + Duration::from_nanos(wait));
                    tokio::select! {
                        biased;
                        ready = watch.readable() => if let Ok(mut ready) = ready { ready.clear_ready() },
                        () = &mut sleep => {}
                    }
                }
            }
        }
    });
    true
}

static HOST: TokioHost = TokioHost { version: TOKIO_HOST_VERSION, workers: WORKERS as u32, run, run_blocking, block_in_place, drive };

#[no_mangle]
pub extern "C" fn lithrt_tokio_host() -> *const TokioHost {
    &HOST
}
const _: lith_abi::LithrtTokioHostFn = lithrt_tokio_host;
