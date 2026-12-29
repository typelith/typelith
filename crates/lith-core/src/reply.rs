//! A reply envelope delivered later (on a platform thread or the calling one) as a future: what every `lith bindgen`
//! export crate (`lith-jni`, `lith-winrt`, `lith-swift`) awaits.
use crate::bincode::{envelope_err, Fail};
use std::future::Future;

/// The future of a reply and the completion that answers it. A completion dropped unanswered answers an INTERNAL error
/// envelope with `lost`, so the promise never hangs.
pub fn channel(lost: &'static str) -> (impl Future<Output = Vec<u8>> + Send, Box<dyn FnOnce(Vec<u8>) + Send>) {
    let (tx, rx) = tokio::sync::oneshot::channel::<Vec<u8>>();
    let done: Box<dyn FnOnce(Vec<u8>) + Send> = Box::new(move |reply| { let _ = tx.send(reply); });
    (async move { rx.await.unwrap_or_else(|_| envelope_err(&Fail::internal(lost))) }, done)
}

#[cfg(test)]
mod tests {
    use std::{future::Future, pin::pin, task::{Context, Poll, Waker}};

    #[test]
    fn answers_once_or_with_an_error_when_dropped() {
        let mut cx = Context::from_waker(Waker::noop());
        let (reply, done) = super::channel("lost");
        let mut reply = pin!(reply);
        assert!(reply.as_mut().poll(&mut cx).is_pending());
        std::thread::spawn(move || done(vec![0, 7])).join().unwrap();
        assert_eq!(reply.poll(&mut cx), Poll::Ready(vec![0, 7]));
        let (reply, done) = super::channel("lost");
        drop(done);
        assert!(matches!(pin!(reply).poll(&mut cx), Poll::Ready(v) if v.first() == Some(&1)));
    }
}
