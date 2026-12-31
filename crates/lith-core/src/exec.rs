//! The one Tokio runtime shared in the repository (by `lith` and `lith-io`).

use std::future::Future;
use parking_lot::{Condvar, Mutex};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
static ACTIVE: Mutex<usize> = Mutex::new(0);
static DRAINED: Condvar = Condvar::new();

struct TaskGuard;

impl TaskGuard {
    fn enter() -> Self {
        let mut count = ACTIVE.lock();
        *count += 1;
        Self
    }
}

impl Drop for TaskGuard {
    fn drop(&mut self) {
        let mut count = ACTIVE.lock();
        *count = count.saturating_sub(1);
        if *count == 0 {
            DRAINED.notify_all();
        }
    }
}

/// How many threads poll tasks.
pub(crate) const WORKERS: usize = 2;

/// In a native module with a patched Tokio: from here on, the runtimes it builds have no threads, those of the program carry them.
#[cfg(typelith_hosted)]
fn before_start() {
    // SAFETY: a static of the runtime. The build script compared the versions of the two declarations of this type.
    tokio::runtime::hosted::install(unsafe { &*lith_abi::lithrt_tokio_host().cast() });
}
#[cfg(not(typelith_hosted))]
fn before_start() {}

/// Returns the shared multi-threaded Tokio runtime (initialized on first use).
pub fn shared_runtime() -> &'static tokio::runtime::Runtime {
    RT.get_or_init(|| {
        before_start();
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(WORKERS)
            .thread_name("lith-runtime")
            .enable_all()
            .build()
            .expect("lith: cannot start the shared tokio runtime")
    })
}

/// Returns the shared runtime if initialized, else `None` (does not initialize it).
pub fn try_shared_runtime() -> Option<&'static tokio::runtime::Runtime> {
    RT.get()
}

/// Spawns a background task on the shared Tokio runtime.
pub fn spawn<F: Future<Output = ()> + Send + 'static>(f: F) {
    let guard = TaskGuard::enter();
    shared_runtime().spawn(async move {
        let _guard = guard;
        f.await;
    });
}

/// Waits for background tasks submitted by [`spawn`], at most `timeout`; returns `true` when all drained.
pub fn flush(timeout: Duration) -> bool {
    if RT.get().is_none() {
        return true;
    }
    let deadline = Instant::now() + timeout;
    let mut count = ACTIVE.lock();
    while *count > 0 {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return false;
        }
        let wait = DRAINED.wait_for(&mut count, remaining);
        if wait.timed_out() && *count > 0 {
            return false;
        }
    }
    true
}

/// Explicit shutdown / drain hook: keeps the `'static` lifetime of [`shared_runtime`] intact and waits for background tasks to drain.
pub fn shutdown(timeout: Duration) -> bool {
    flush(timeout)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    #[test]
    fn flush_waits_for_spawned_tasks_and_keeps_runtime_usable() {
        let done = Arc::new(AtomicBool::new(false));
        let flag = done.clone();
        spawn(async move {
            tokio::time::sleep(Duration::from_millis(20)).await;
            flag.store(true, Ordering::SeqCst);
        });
        assert!(shutdown(Duration::from_secs(2)));
        assert!(done.load(Ordering::SeqCst));
        assert!(try_shared_runtime().is_some());

        // Subsequent spawns on shared_runtime continue working after shutdown/flush.
        let again = Arc::new(AtomicBool::new(false));
        let flag2 = again.clone();
        spawn(async move {
            flag2.store(true, Ordering::SeqCst);
        });
        assert!(flush(Duration::from_secs(2)));
        assert!(again.load(Ordering::SeqCst));
    }
}
