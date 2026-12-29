//! Ownership/Send boundary for ABI messages. External release and Detached free
//! must be callable on any thread. No managed heap reference crosses this queue.
use core::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use crossbeam_queue::SegQueue;
use lith_abi::*;

use crate::{
    detached::{Detached as Graph, Error},
    gc::count::Birth,
};

pub struct Envelope {
    message: Option<Message>,
}
unsafe impl Send for Envelope {}
impl Envelope {
    /// # Safety
    /// Payload ownership is transferred exactly once. Bytes and Detached are
    /// valid, exclusively owned and releasable on any thread; their callbacks
    /// cannot unwind. Detached owns its immutable program metadata.
    pub unsafe fn take(message: Message) -> Self {
        Self { message: Some(message) }
    }
    pub fn immediate(port: PortId, status: Status, value: Immediate) -> Self {
        Self {
            message: Some(Message {
                port,
                status,
                payload: Payload::Immediate(value),
            }),
        }
    }
    pub fn port(&self) -> PortId {
        self.message.as_ref().unwrap().port
    }
    pub fn status(&self) -> Status {
        self.message.as_ref().unwrap().status
    }
    /// A structured clone (`postMessage`): one that cannot be taken over is its listener's `messageerror`.
    pub(super) fn is_clone(&self) -> bool {
        matches!(self.message.as_ref().unwrap().payload, Payload::Detached(_))
    }
    pub(super) fn adopt(mut self, iso: &mut super::Isolate) -> Result<Value, Error> {
        // SAFETY: take() acquired exclusive ownership. Each arm consumes its payload even on failure.
        unsafe {
            match self.message.take().unwrap().payload {
                Payload::Immediate(value) => Ok(value.value()),
                Payload::Bytes(bytes) => {
                    let p = crate::object::bytes::from_external(&mut iso.heap, bytes, Birth::Normal);
                    if p.is_null() { Err(Error::OutOfMemory) } else { Ok(Value::from_ptr(p)) }
                }
                Payload::Detached(handle) if handle.0.is_null() => Err(Error::InvalidArgument),
                Payload::Detached(handle) => crate::gc::adopt::adopt(&mut iso.heap, Graph::from_handle(handle)),
            }
        }
    }
}
impl Drop for Envelope {
    fn drop(&mut self) {
        if let Some(message) = self.message.take() {
            unsafe {
                match message.payload {
                    Payload::Immediate(_) => {}
                    Payload::Bytes(bytes) => {
                        if let Some(release) = bytes.release {
                            release(bytes.owner);
                        }
                    }
                    Payload::Detached(handle) => crate::detached::lithrt_detached_free(handle),
                }
            }
        }
    }
}

/// Serialize only enqueue/close arbitration. Payload destructors run unlocked.
/// Unbounded: a sender that cannot allocate its payload throws before it gets here.
pub struct Mailbox {
    queue: SegQueue<Envelope>,
    unpins: SegQueue<Value>,
    gate: parking_lot::Mutex<()>,
    closed: AtomicBool,
    parked: AtomicBool,
}
impl Default for Mailbox {
    fn default() -> Self {
        Self {
            queue: SegQueue::new(),
            unpins: SegQueue::new(),
            gate: parking_lot::Mutex::new(()),
            closed: AtomicBool::new(false),
            parked: AtomicBool::new(false),
        }
    }
}
impl Mailbox {
    pub fn post(&self, message: Envelope, wake: &AtomicU32) -> bool {
        self.post_with(message, wake, false)
    }
    /// `local`: the caller is the receiving isolate's owner thread, which is
    /// awake by definition; bump the sequence but skip the wake syscall.
    pub fn post_with(&self, message: Envelope, wake: &AtomicU32, local: bool) -> bool {
        let guard = self.gate.lock();
        if self.closed.load(Ordering::Relaxed) {
            drop(guard);
            drop(message);
            return false;
        }
        self.queue.push(message);
        drop(guard);
        self.signal(wake, local);
        true
    }
    pub fn pop(&self) -> Option<Envelope> {
        self.queue.pop()
    }
    /// Linearizes idle shutdown with producers: accepted messages are either
    /// consumed by the loop or drained by explicit termination, never stranded.
    pub fn close_if_empty(&self) -> bool {
        let _guard = self.gate.lock();
        if !self.queue.is_empty() || !self.unpins.is_empty() {
            return false;
        }
        self.closed.store(true, Ordering::Release);
        true
    }
    pub fn close(&self) {
        {
            let _guard = self.gate.lock();
            self.closed.store(true, Ordering::Release);
        }
        while let Some(message) = self.pop() {
            drop(message);
        }
        // Closing the isolate destroys its entire heap, so queued pins no longer
        // need count operations. Never touch managed pointers on this thread.
        while self.unpins.pop().is_some() {}
    }
    /// No queued message (a snapshot; producers may race). Deferred unpins
    /// are not messages: the loop drains them without running a task.
    pub fn has_messages(&self) -> bool {
        !self.queue.is_empty()
    }
    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
    // Standalone words (worker startup, shutdown) have no registered mailbox waiter.
    pub fn wake(word: &AtomicU32) {
        word.fetch_add(1, Ordering::Release);
        Self::notify(word);
    }
    fn notify(word: &AtomicU32) {
        let _ = crate::platform::wait::wake_all(word);
    }
    pub(super) fn signal(&self, word: &AtomicU32, local: bool) {
        if local {
            word.fetch_add(1, Ordering::Release);
            return;
        }
        // In the SC order either the owner observes the changed sequence on
        // recheck, or the first racing producer claims its wake. Later signals
        // still advance the sequence, including between timeout and re-arm.
        word.fetch_add(1, Ordering::SeqCst);
        if self.parked.load(Ordering::SeqCst) && self.parked.swap(false, Ordering::SeqCst) {
            Self::notify(word);
        }
    }
    pub(super) fn wait(&self, word: &AtomicU32, sequence: u32, deadline: Option<u64>)
        -> Result<(), crate::scheduler::run::HostError> {
        self.parked.store(true, Ordering::SeqCst);
        let result = if word.load(Ordering::SeqCst) == sequence {
            crate::platform::wait::wait(word, sequence, deadline).map(|_| ())
                .map_err(|_| crate::scheduler::run::HostError)
        } else {
            Ok(())
        };
        self.parked.store(false, Ordering::SeqCst);
        result
    }
    /// # Safety
    /// value owns one pin in the receiving isolate; caller relinquishes it.
    pub unsafe fn defer_unpin(&self, value: Value, wake: &AtomicU32) {
        self.defer_unpin_with(value, wake, false)
    }
    /// # Safety
    /// As `defer_unpin`; `local` as in `post_with`.
    pub unsafe fn defer_unpin_with(&self, value: Value, wake: &AtomicU32, local: bool) {
        let guard = self.gate.lock();
        if !self.closed.load(Ordering::Relaxed) {
            self.unpins.push(value);
        }
        drop(guard);
        self.signal(wake, local);
    }
    pub(super) fn pop_unpin(&self) -> Option<Value> {
        self.unpins.pop()
    }
}
impl Drop for Mailbox {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn burst_claims_one_park_and_stale_snapshot_cannot_sleep() {
        let mailbox = Mailbox::default();
        let word = AtomicU32::new(0);
        mailbox.parked.store(true, Ordering::SeqCst);
        for _ in 0..1024 {
            mailbox.signal(&word, false);
            assert!(!mailbox.parked.load(Ordering::SeqCst));
        }
        assert_eq!(word.load(Ordering::Acquire), 1024);
        assert!(mailbox.wait(&word, 0, None).is_ok());
        assert!(!mailbox.parked.load(Ordering::SeqCst));
    }
}
