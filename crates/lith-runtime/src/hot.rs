//! Main-isolate idle scheduling. FFI invocation lives in lith-core::hot_hook.
#![forbid(unsafe_code)]
use crate::isolate::Reference;
use std::sync::{Arc, Weak};
use core::sync::atomic::{AtomicU32, Ordering};
use lith_abi::IdleContext;

/// Embedders can restart main. Its observer must not keep a retired mailbox alive.
static MAIN: parking_lot::Mutex<Option<Weak<Reference>>> = parking_lot::Mutex::new(None);
/// The isolates inside `entry::execute` (the main isolate and workers)
static LIVE: AtomicU32 = AtomicU32::new(0);

fn main_reference() -> Option<Arc<Reference>> {
    MAIN.lock().as_ref()?.upgrade()
}

/// Installed only by the generated dev main; release has no reference to this module.
pub(crate) fn register(hook: Option<lith_abi::IdleHook>, data: *const u8) {
    let _ = crate::scheduler::OBSERVER.set(observe);
    lith_core::hot_hook::register(hook, data);
}

#[cfg(test)]
std::thread_local! { pub(crate) static LEFT: core::cell::Cell<bool> = const { core::cell::Cell::new(false) }; }

pub(crate) fn observe(event: crate::scheduler::Event<'_>) {
    use crate::scheduler::Event;
    match event {
        Event::Main(reference) => *MAIN.lock() = Some(Arc::downgrade(&reference)),
        Event::Enter => { LIVE.fetch_add(1, Ordering::AcqRel); }
        Event::Leave => {
            #[cfg(test)]
            LEFT.with(|left| left.set(true));
            LIVE.fetch_sub(1, Ordering::AcqRel);
        }
        Event::Idle(reference) => {
            if main_reference().is_some_and(|main| Arc::ptr_eq(reference, &main)) {
                lith_core::hot_hook::idle(&IdleContext { wake: wake_main, isolates: live_isolates });
            }
        }
    }
}

/// Wakes the main isolate (blocked in a wait, its next round's controls calls the hook); nothing before it started
extern "C" fn wake_main() {
    if let Some(reference) = main_reference() {
        crate::isolate::messaging::Mailbox::wake(&reference.wake_sequence);
    }
}

pub(crate) extern "C" fn live_isolates() -> u32 {
    LIVE.load(Ordering::Acquire)
}

#[cfg(test)]
mod test_sync {
    use parking_lot::{Condvar, Mutex};
    /// Tests that start isolates share the process-wide `LIVE` count; one that asserts on it holds the gate exclusively.
    /// `state.0` counts the guards of running isolates (a Worker's guard lives on its thread until it exits); `state.1`
    /// is set only while the exclusive test runs. The exclusive request takes the gate only at an instant when no guard
    /// is held and does NOT block entrants while it waits: a running test (or its Worker) that starts another Worker
    /// must always be able to enter, or the exclusive request and that test wait for each other forever.
    pub(crate) struct Gate {
        state: Mutex<(usize, bool)>,
        cv: Condvar,
    }
    pub(crate) struct LiveTestGuard<'a>(&'a Gate);
    pub(crate) struct ExclusiveLiveGuard<'a>(&'a Gate);
    impl Gate {
        pub(crate) const fn new() -> Self {
            Gate { state: Mutex::new((0, false)), cv: Condvar::new() }
        }
        pub(crate) fn enter(&self) -> LiveTestGuard<'_> {
            let mut s = self.state.lock();
            while s.1 {
                self.cv.wait(&mut s);
            }
            s.0 += 1;
            LiveTestGuard(self)
        }
        pub(crate) fn lock_exclusive(&self) -> ExclusiveLiveGuard<'_> {
            let mut s = self.state.lock();
            while s.1 || s.0 > 0 {
                self.cv.wait(&mut s);
            }
            s.1 = true;
            ExclusiveLiveGuard(self)
        }
    }
    impl Drop for LiveTestGuard<'_> {
        fn drop(&mut self) {
            let mut s = self.0.state.lock();
            s.0 -= 1;
            if s.0 == 0 {
                self.0.cv.notify_all();
            }
        }
    }
    impl Drop for ExclusiveLiveGuard<'_> {
        fn drop(&mut self) {
            let mut s = self.0.state.lock();
            s.1 = false;
            self.0.cv.notify_all();
        }
    }
    static GATE: Gate = Gate::new();
    pub(crate) fn enter_live_test() -> LiveTestGuard<'static> {
        GATE.enter()
    }
    pub(crate) fn lock_live_exclusive() -> ExclusiveLiveGuard<'static> {
        GATE.lock_exclusive()
    }

    /// Regression (the cargo-test hang under CPU contention): a running isolate's thread starts a second Worker while an
    /// exclusive request is pending. Entering must not wait for the exclusive request, which waits for the first guard.
    #[test]
    fn a_pending_exclusive_request_does_not_block_a_running_test_from_entering() {
        use std::sync::mpsc::{channel, RecvTimeoutError};
        use std::time::Duration;
        static LOCAL: Gate = Gate::new();
        let first = LOCAL.enter();
        let (queued_tx, queued_rx) = channel();
        let (done_tx, done_rx) = channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                queued_tx.send(()).unwrap();
                let _exclusive = LOCAL.lock_exclusive(); // waits for `first`
                done_tx.send(()).unwrap();
            });
            queued_rx.recv().unwrap();
            // Let the exclusive thread reach its wait (arriving late would only weaken, never falsify, the check).
            std::thread::sleep(Duration::from_millis(100));
            let (entered_tx, entered_rx) = channel();
            let second = std::thread::spawn(move || {
                let _g = LOCAL.enter();
                entered_tx.send(()).unwrap();
            });
            assert_eq!(
                entered_rx.recv_timeout(Duration::from_secs(10)),
                Ok(()),
                "a running test's second Worker must be able to enter while an exclusive request waits"
            );
            second.join().unwrap();
            assert_eq!(done_rx.recv_timeout(Duration::from_millis(50)), Err(RecvTimeoutError::Timeout));
            drop(first);
            assert_eq!(done_rx.recv_timeout(Duration::from_secs(10)), Ok(()));
        });
    }
}
#[cfg(test)]
pub(crate) use test_sync::enter_live_test;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scheduler::{observe, Event, Execution};
    static CALLS: AtomicU32 = AtomicU32::new(0);
    extern "C" fn callback(data: *const u8, context: &IdleContext) {
        assert_eq!(data as usize, 42);
        assert_eq!((context.isolates)(), if CALLS.load(Ordering::Relaxed) == 1 { 2 } else { 1 });
        (context.wake)();
        CALLS.fetch_add(1, Ordering::Relaxed);
    }
    /// The receiver refuses a patch for more than one isolate: a Worker counts before its thread has run anything.
    #[test]
    fn a_worker_is_counted_before_its_entry() {
        use crate::platform::thread::BEFORE_ENTRY;
        use std::{sync::mpsc, time::Duration};
        let _guard = super::enter_live_test();
        let _ = crate::scheduler::OBSERVER.set(super::observe);
        let _main = Execution::enter();
        let (ready, paused) = mpsc::channel();
        let (release, resume) = mpsc::channel();
        let parent = std::thread::spawn(move || {
            BEFORE_ENTRY.set(Some(Box::new(move || {
                ready.send(()).unwrap();
                let _ = resume.recv();
            })));
            let worker = crate::worker::Worker::spawn(1).unwrap();
            worker.reference.request_exit(0);
            worker.join().unwrap();
        });
        paused.recv_timeout(Duration::from_secs(10)).unwrap();
        // Spawning takes the shared test gate, so this test cannot exclude the others: theirs can only add to the count.
        assert!(live_isolates() >= 2, "Worker not counted before entry");
        release.send(()).unwrap();
        parent.join().unwrap();
    }
    #[test]
    fn hot_observer_main_only_between_turns_with_live_workers() {
        let _exclusive = test_sync::lock_live_exclusive();
        let main = Arc::new(Reference::new());
        let worker = Arc::new(Reference::new());
        register(Some(callback), 42usize as *const u8);
        observe(Event::Main(main.clone()));
        let execution = Execution::enter();
        observe(Event::Idle(&worker));
        assert_eq!(CALLS.load(Ordering::Relaxed), 0);
        observe(Event::Idle(&main));
        assert_eq!(CALLS.load(Ordering::Relaxed), 1);
        let second = Execution::enter();
        observe(Event::Idle(&worker));
        assert_eq!(CALLS.load(Ordering::Relaxed), 1);
        observe(Event::Idle(&main));
        assert_eq!(CALLS.load(Ordering::Relaxed), 2);
        drop(second);
        observe(Event::Idle(&main));
        assert_eq!(CALLS.load(Ordering::Relaxed), 3);
        register(None, std::ptr::null());
        observe(Event::Idle(&main));
        assert_eq!(CALLS.load(Ordering::Relaxed), 3);
        drop(execution);
        assert_eq!(live_isolates(), 0);
        let retired = Arc::downgrade(&main);
        drop(main);
        assert!(retired.upgrade().is_none());
    }
}
