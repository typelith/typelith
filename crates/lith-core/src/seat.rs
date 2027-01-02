//! The calls to a foreign runtime that a thread of the program is in. A foreign thread that waits for the program in vain can say then
//! what the program is doing.
use parking_lot::Mutex;
use std::sync::Arc;

/// One for each thread.
#[derive(Default)]
pub(crate) struct Seat(Mutex<Vec<Arc<str>>>);
thread_local! {
    static SEAT: Arc<Seat> = Arc::default();
}
impl Seat {
    pub(crate) fn current() -> Arc<Seat> {
        SEAT.with(Arc::clone)
    }
    pub(crate) fn is_current(&self) -> bool {
        SEAT.with(|s| std::ptr::eq(&**s, self))
    }
    /// The innermost call that the thread is in.
    pub(crate) fn call(&self) -> Option<Arc<str>> {
        self.0.lock().last().cloned()
    }
}

pub(crate) struct Inside(Arc<Seat>);
/// This thread is in the call `label` until the result is dropped.
pub(crate) fn inside(label: &Arc<str>) -> Inside {
    let seat = Seat::current();
    seat.0.lock().push(label.clone());
    Inside(seat)
}
impl Drop for Inside {
    fn drop(&mut self) {
        self.0 .0.lock().pop();
    }
}
