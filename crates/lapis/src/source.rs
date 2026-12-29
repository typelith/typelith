//! Frame notifications are edge-triggered: at most one wake is queued until the
//! isolate acknowledges it. Event data remains in the bounded transport queue.

use parking_lot::Mutex;

pub(crate) trait Wake: Send + Sync {
    fn post(&self);
    fn close(&self) {}
}

#[derive(Default)]
struct State {
    pending: bool,
    closed: bool,
    target: Option<Box<dyn Wake>>,
}
#[derive(Default)]
pub(crate) struct Notifications(Mutex<State>);
impl Notifications {
    #[cfg(any(feature = "rt", test))]
    pub(crate) fn attach(&self, target: Box<dyn Wake>) -> bool {
        let mut s = self.0.lock();
        if s.target.is_some() || s.closed {
            return false;
        }
        s.target = Some(target);
        true
    }
    pub(crate) fn publish(&self) {
        let mut s = self.0.lock();
        if !s.closed && !s.pending {
            s.pending = true;
            if let Some(target) = &s.target {
                target.post();
            }
        }
    }
    // Acknowledge BEFORE draining the event queue: a concurrent new frame then
    // either appears in this drain or schedules the next wake (never gets lost).
    pub(crate) fn acknowledge(&self) {
        self.0.lock().pending = false;
    }
    pub(crate) fn close(&self) {
        let mut s = self.0.lock();
        s.closed = true;
        let target = s.target.take();
        drop(s);
        if let Some(target) = target {
            target.close();
        }
    }
}

#[cfg(feature = "rt")]
impl Wake for lith::Port<f64> {
    fn post(&self) {
        self.post(0.0);
    }
    // Drop can run without an isolate Scope. The persistent adapter closes on
    // cancellation. Explicit stop also closes it synchronously.
    fn close(&self) {
        self.cancel();
    }
}
