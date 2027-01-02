//! What the camera of lapis-host (`external/camera.rs`) answers, and later than it is asked: a byte that is 0, or 1 for an error,
//! then parts, each after its length as a little-endian u64. An error has two, its code and its message.
//! `packages/camera/src/host/macos-reply.ts` reads it.

fn with_parts(status: u8, parts: &[&[u8]]) -> Vec<u8> {
    let mut out = vec![status];
    for part in parts {
        out.extend_from_slice(&(part.len() as u64).to_le_bytes());
        out.extend_from_slice(part);
    }
    out
}

pub fn ok(parts: &[&[u8]]) -> Vec<u8> { with_parts(0, parts) }

pub fn error(code: &str, message: &str) -> Vec<u8> { with_parts(1, &[code.as_bytes(), message.as_bytes()]) }

/// The future of an answer and what completes it. Dropped without an answer, that gives an INTERNAL error with `lost`, so the
/// promise never hangs.
#[cfg(any(feature = "rt", feature = "tokio"))]
pub fn channel(lost: &'static str) -> (impl std::future::Future<Output = Vec<u8>> + Send, Box<dyn FnOnce(Vec<u8>) + Send>) {
    let (tx, rx) = tokio::sync::oneshot::channel::<Vec<u8>>();
    let done: Box<dyn FnOnce(Vec<u8>) + Send> = Box::new(move |reply| { let _ = tx.send(reply); });
    (async move { rx.await.unwrap_or_else(|_| error("INTERNAL", lost)) }, done)
}

#[cfg(test)]
mod tests {
    use std::{future::Future, pin::pin, task::{Context, Poll, Waker}};

    #[test]
    fn a_part_follows_its_length() {
        assert_eq!(super::ok(&[]), [0]);
        assert_eq!(super::ok(&[b"qr", b""]), [0, 2, 0, 0, 0, 0, 0, 0, 0, b'q', b'r', 0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(super::error("E", "m"), [1, 1, 0, 0, 0, 0, 0, 0, 0, b'E', 1, 0, 0, 0, 0, 0, 0, 0, b'm']);
    }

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
        assert_eq!(pin!(reply).poll(&mut cx), Poll::Ready(super::error("INTERNAL", "lost")));
    }
}
