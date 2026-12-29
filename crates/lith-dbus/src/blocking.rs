//! Run blocking descriptor operations on short-lived threads without an executor.
use std::{future::Future, pin::Pin, task::{Context, Poll}};
use tokio::sync::oneshot;

pub struct Blocking<T>(oneshot::Receiver<std::thread::Result<T>>);

pub fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Blocking<T> {
    let (tx, rx) = oneshot::channel();
    std::thread::spawn(move || {
        let _ = tx.send(std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)));
    });
    Blocking(rx)
}

impl<T> Future for Blocking<T> {
    type Output = T;
    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<T> {
        Pin::new(&mut self.0).poll(cx).map(|result| match result.expect("worker exited without a result") {
            Ok(value) => value,
            Err(panic) => std::panic::resume_unwind(panic),
        })
    }
}

#[test]
fn runs_on_a_dedicated_thread_without_a_runtime() {
    let work = blocking(|| std::thread::current().id());
    assert_ne!(work.0.blocking_recv().unwrap().unwrap(), std::thread::current().id());
}
