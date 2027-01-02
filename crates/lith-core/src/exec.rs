//! `lith` and `lith-io` share this runtime. Each separately compiled native module has its own copy.

use std::future::Future;
use std::sync::OnceLock;

static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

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

/// Spawns a background task on the shared Tokio runtime.
pub fn spawn<F: Future<Output = ()> + Send + 'static>(f: F) {
    shared_runtime().spawn(f);
}
