//! The calls to a foreign runtime that a thread of the program is in. A foreign thread that waits for the program in vain can say then
//! what the program is doing.
use parking_lot::Mutex;
use std::cell::Cell;
use std::sync::Arc;

/// One for each thread.
#[derive(Default)]
pub(crate) struct Seat(Mutex<Vec<Arc<str>>>);
thread_local! {
    static SEAT: Arc<Seat> = Arc::default();
    /// The foreign runtime has functions of this thread to call. Before that nobody waits for it, and asks what it is doing.
    static CALLED: Cell<bool> = const { Cell::new(false) };
}
/// Whether the foreign runtime can call the program on this thread: it has functions.
pub fn can_call() -> bool {
    CALLED.get()
}
impl Seat {
    /// That of this thread, for functions which the foreign runtime gets.
    pub(crate) fn of_functions() -> Arc<Seat> {
        CALLED.set(true);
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

pub(crate) struct Inside(());
/// This thread is in the call `label` until the result is dropped.
pub(crate) fn inside(label: &Arc<str>) -> Option<Inside> {
    can_call().then(|| {
        SEAT.with(|s| s.0.lock().push(label.clone()));
        Inside(())
    })
}
impl Drop for Inside {
    fn drop(&mut self) {
        SEAT.with(|s| s.0.lock().pop());
    }
}
