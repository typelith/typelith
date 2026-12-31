//! The one Tokio runtime shared across the repository and bridged across native archives via `stabby`.

use crate::handoff::bridge::ForeignAbortDyn as _;
use parking_lot::{Condvar, Mutex};
use std::future::Future;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

/// In `runtime.a` this is `true`, so `shared_runtime()` publishes `TokioService` into `lithrt_bridge_set`.
/// In the standalone `typelith` crate (`tools/build/crates.mjs`), this is rewritten to `false` so external native
/// modules route tasks onto the host's `TokioService` without starting a second Tokio thread pool.
pub(crate) const BESIDE_RUNTIME: bool = true;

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

/// Enters the local Tokio runtime context if one was started in this archive (never forces a second runtime in an external archive
/// when the host `TokioService` bridge is already active).
pub(crate) fn enter_maker_runtime() -> Option<tokio::runtime::EnterGuard<'static>> {
    if !BESIDE_RUNTIME && RT.get().is_none() && crate::handoff::bridge::tokio_bridge().is_some() {
        return None;
    }
    Some(shared_runtime().enter())
}

/// Returns the shared multi-threaded Tokio runtime (initialized on first use).
pub fn shared_runtime() -> &'static tokio::runtime::Runtime {
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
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

/// Abort handle for a task spawned on either the host `TokioService` bridge or the local Tokio runtime.
pub enum TaskAbort {
    Bridge(crate::handoff::bridge::GivenAbort),
    Local(tokio::task::AbortHandle),
}

impl TaskAbort {
    pub fn abort(&self) {
        match self {
            Self::Bridge(handle) => handle.abort(),
            Self::Local(handle) => handle.abort(),
        }
    }
}

/// Spawns an abortable task onto the host `TokioService` bridge when running in an external native module, or onto
/// [`shared_runtime`] directly inside the host runtime.
pub fn spawn_abortable<F: Future<Output = ()> + Send + 'static>(f: F) -> TaskAbort {
    let f = if !BESIDE_RUNTIME {
        match crate::handoff::bridge::spawn_on_bridge(f) {
            Ok(abort) => return TaskAbort::Bridge(abort),
            Err(f) => f,
        }
    } else {
        f
    };
    TaskAbort::Local(shared_runtime().spawn(f).abort_handle())
}

/// Spawns a background task on the shared Tokio runtime (or across `TokioService` from an external archive).
pub fn spawn<F: Future<Output = ()> + Send + 'static>(f: F) {
    let guard = TaskGuard::enter();
    let _ = spawn_abortable(async move {
        let _guard = guard;
        f.await;
    });
}

/// Waits for background tasks submitted by [`spawn`], at most `timeout`; returns `true` when all drained.
pub fn flush(timeout: Duration) -> bool {
    if RT.get().is_none() && *ACTIVE.lock() == 0 {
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

        let again = Arc::new(AtomicBool::new(false));
        let flag2 = again.clone();
        spawn(async move {
            flag2.store(true, Ordering::SeqCst);
        });
        assert!(flush(Duration::from_secs(2)));
        assert!(again.load(Ordering::SeqCst));
    }
}
