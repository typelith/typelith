//! The one Tokio runtime shared in the repository (by `lith` and `lith-io`).

use std::future::Future;
use std::sync::OnceLock;

static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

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

/// Spawns a background task on the shared Tokio runtime.
pub fn spawn<F: Future<Output = ()> + Send + 'static>(f: F) {
    shared_runtime().spawn(f);
}
