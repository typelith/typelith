//! The dedicated STA thread queue: `[Threading(STA)]` members of a projection, and the release of
//! objects created there, run as FIFO jobs on one thread that entered a single-threaded apartment
//! (`CoInitializeEx(COINIT_APARTMENTTHREADED)`, what `RoInitialize(RO_INIT_SINGLETHREADED)` does; windows-sys 0.61 has
//! no WinRT module). While it has no job it waits in `MsgWaitForMultipleObjectsEx` and dispatches the apartment's window
//! messages (COM's cross-apartment calls and pickers' modal UI arrive as messages, so an STA that does not pump
//! deadlocks). Off Windows the same queue waits on a condition variable (lith-core's unit tests).
//!
//! The JS thread never blocks on the queue: `post` only enqueues and signals; a job answers through the Port.
//! A panicking job is contained (the queue keeps running); `shutdown` runs the jobs already posted, then leaves the
//! apartment and joins the thread.
use std::collections::VecDeque;
use std::io;
use std::panic::{catch_unwind, AssertUnwindSafe};
use parking_lot::Mutex;
use std::sync::Arc;
use std::thread::JoinHandle;

pub type Job = Box<dyn FnOnce() + Send>;

/// `post` after `shutdown` began.
#[derive(Debug, PartialEq, Eq)]
pub struct Closed;

struct State {
    jobs: VecDeque<Job>,
    closed: bool,
}

struct Inner {
    state: Mutex<State>,
    wake: pump::Wake,
}

impl Inner {
    /// Runs the queued jobs one at a time (the lock is not held while a job runs); true once closed and empty.
    fn drain(&self) -> bool {
        loop {
            let job = {
                let mut s = self.state.lock();
                match s.jobs.pop_front() {
                    Some(j) => j,
                    None => return s.closed,
                }
            };
            let _ = catch_unwind(AssertUnwindSafe(job));
            // a queue that never runs dry still has its window messages dispatched
            pump::dispatch_messages();
        }
    }
}

thread_local! {
    static ON_STA: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

pub struct StaQueue {
    inner: Arc<Inner>,
    thread: Option<JoinHandle<()>>,
}

impl StaQueue {
    /// Starts the STA thread; returns once it is in its apartment (an apartment that cannot be entered is the error).
    pub fn start(name: &str) -> io::Result<Self> {
        let inner = Arc::new(Inner { state: Mutex::new(State { jobs: VecDeque::new(), closed: false }), wake: pump::Wake::new()? });
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<io::Result<()>>();
        let run = inner.clone();
        let thread = std::thread::Builder::new().name(name.to_string()).spawn(move || {
            let _apartment = match pump::Apartment::enter() {
                Ok(a) => a,
                Err(e) => {
                    let _ = ready_tx.send(Err(e));
                    return;
                }
            };
            ON_STA.with(|f| f.set(true));
            let _ = ready_tx.send(Ok(()));
            while !run.drain() {
                run.wake.wait_pumping();
            }
        })?;
        match ready_rx.recv() {
            Ok(Ok(())) => Ok(Self { inner, thread: Some(thread) }),
            Ok(Err(e)) => {
                let _ = thread.join();
                Err(e)
            }
            Err(_) => Err(io::Error::other("the STA thread exited before entering its apartment")),
        }
    }

    /// Queues `job` (FIFO) on the STA thread.
    pub fn post(&self, job: Job) -> Result<(), Closed> {
        {
            let mut s = self.inner.state.lock();
            if s.closed {
                return Err(Closed);
            }
            s.jobs.push_back(job);
        }
        self.inner.wake.signal();
        Ok(())
    }

    /// Whether the calling thread is an STA queue's thread (a job may call the STA object directly).
    pub fn on_sta_thread() -> bool { ON_STA.with(|f| f.get()) }

    /// Refuses new jobs, runs the queued ones, leaves the apartment and joins the thread.
    pub fn shutdown(mut self) { self.stop(); }

    fn stop(&mut self) {
        self.inner.state.lock().closed = true;
        self.inner.wake.signal();
        if let Some(t) = self.thread.take() {
            if t.thread().id() != std::thread::current().id() {
                let _ = t.join();
            }
        }
    }
}

impl Drop for StaQueue {
    fn drop(&mut self) { self.stop(); }
}

#[cfg(windows)]
mod pump {
    use std::io;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
    use windows_sys::Win32::System::Threading::{CreateEventW, SetEvent, INFINITE};
    use windows_sys::Win32::UI::WindowsAndMessaging::{DispatchMessageW, MsgWaitForMultipleObjectsEx, PeekMessageW, TranslateMessage,
        MSG, MWMO_INPUTAVAILABLE, PM_REMOVE, QS_ALLINPUT};

    /// An auto-reset event: a signal before the wait is not lost.
    pub struct Wake(HANDLE);
    // SAFETY: an event handle may be signalled and waited on from any thread.
    unsafe impl Send for Wake {}
    unsafe impl Sync for Wake {}
    impl Wake {
        pub fn new() -> io::Result<Self> {
            // SAFETY: plain Win32 call; null attributes and name.
            let h = unsafe { CreateEventW(std::ptr::null(), 0, 0, std::ptr::null()) };
            if h.is_null() { Err(io::Error::last_os_error()) } else { Ok(Self(h)) }
        }
        pub fn signal(&self) {
            // SAFETY: a live event handle.
            unsafe { SetEvent(self.0) };
        }
        /// Waits for the event, dispatching the thread's messages meanwhile.
        pub fn wait_pumping(&self) {
            loop {
                // SAFETY: one live handle; the wait returns on the event or on input in the queue.
                let r = unsafe { MsgWaitForMultipleObjectsEx(1, &self.0, INFINITE, QS_ALLINPUT, MWMO_INPUTAVAILABLE) };
                if r == WAIT_OBJECT_0 {
                    return;
                }
                dispatch_messages();
                if r != WAIT_OBJECT_0 + 1 {
                    return; // WAIT_FAILED: drain again rather than spin
                }
            }
        }
    }
    pub fn dispatch_messages() {
        // SAFETY: MSG is plain data; PeekMessageW fills it.
        let mut msg: MSG = unsafe { std::mem::zeroed() };
        while unsafe { PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_REMOVE) } != 0 {
            unsafe {
                TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }
    impl Drop for Wake {
        fn drop(&mut self) {
            // SAFETY: the handle is owned and closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    /// The thread's single-threaded apartment (and its message queue, created by the first PeekMessageW).
    pub struct Apartment;
    impl Apartment {
        pub fn enter() -> io::Result<Self> {
            // SAFETY: called once on the queue's own thread.
            let hr = unsafe { CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32) };
            if hr < 0 {
                return Err(io::Error::other(format!("CoInitializeEx(COINIT_APARTMENTTHREADED) failed: 0x{:08x}", hr as u32)));
            }
            let mut msg: MSG = unsafe { std::mem::zeroed() };
            // SAFETY: creates the thread's message queue before anyone posts to it.
            unsafe { PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, 0) };
            Ok(Self)
        }
    }
    impl Drop for Apartment {
        fn drop(&mut self) {
            // SAFETY: balances the successful CoInitializeEx on the same thread.
            unsafe { CoUninitialize() };
        }
    }
}

#[cfg(not(windows))]
mod pump {
    use std::io;
    use parking_lot::{Condvar, Mutex};

    pub struct Wake {
        set: Mutex<bool>,
        cv: Condvar,
    }
    impl Wake {
        pub fn new() -> io::Result<Self> { Ok(Self { set: Mutex::new(false), cv: Condvar::new() }) }
        pub fn signal(&self) {
            *self.set.lock() = true;
            self.cv.notify_one();
        }
        pub fn wait_pumping(&self) {
            let mut set = self.set.lock();
            while !*set {
                self.cv.wait(&mut set);
            }
            *set = false;
        }
    }
    pub fn dispatch_messages() {}
    pub struct Apartment;
    impl Apartment {
        pub fn enter() -> io::Result<Self> { Ok(Self) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn jobs_run_in_order_on_one_thread_that_is_not_the_caller() {
        let q = StaQueue::start("lith-sta-test").unwrap();
        let (tx, rx) = mpsc::channel();
        for i in 0..100 {
            let tx = tx.clone();
            q.post(Box::new(move || tx.send((i, std::thread::current().id(), StaQueue::on_sta_thread())).unwrap())).unwrap();
        }
        let got: Vec<_> = (0..100).map(|_| rx.recv().unwrap()).collect();
        assert_eq!(got.iter().map(|g| g.0).collect::<Vec<_>>(), (0..100).collect::<Vec<_>>(), "FIFO");
        assert!(got.iter().all(|g| g.1 == got[0].1 && g.1 != std::thread::current().id() && g.2));
        assert!(!StaQueue::on_sta_thread());
        q.shutdown();
    }

    #[test]
    fn posts_from_many_threads_all_run_and_shutdown_drains_first() {
        let q = Arc::new(StaQueue::start("lith-sta-test").unwrap());
        let count = Arc::new(Mutex::new(0u32));
        let threads: Vec<_> = (0..4).map(|_| {
            let (q, count) = (q.clone(), count.clone());
            std::thread::spawn(move || for _ in 0..250 {
                let count = count.clone();
                q.post(Box::new(move || *count.lock() += 1)).unwrap();
            })
        }).collect();
        for t in threads {
            t.join().unwrap();
        }
        Arc::into_inner(q).unwrap().shutdown();
        assert_eq!(*count.lock(), 1000, "every posted job ran before the thread exited");
    }

    #[test]
    fn a_panicking_job_does_not_stop_the_queue_and_post_after_close_is_refused() {
        let q = StaQueue::start("lith-sta-test").unwrap();
        q.post(Box::new(|| panic!("job"))).unwrap();
        let (tx, rx) = mpsc::channel();
        q.post(Box::new(move || tx.send(7).unwrap())).unwrap();
        assert_eq!(rx.recv().unwrap(), 7);
        q.inner.state.lock().closed = true;
        assert_eq!(q.post(Box::new(|| {})), Err(Closed));
        drop(q); // Drop joins too
    }

    #[test]
    fn a_job_may_post_to_its_own_queue() {
        let q = Arc::new(StaQueue::start("lith-sta-test").unwrap());
        let (tx, rx) = mpsc::channel();
        let q2 = q.clone();
        q.post(Box::new(move || {
            let tx = tx.clone();
            q2.post(Box::new(move || tx.send("nested").unwrap())).unwrap();
        })).unwrap();
        assert_eq!(rx.recv().unwrap(), "nested");
        // the job's clone is gone once it ran
        while Arc::strong_count(&q) > 1 {
            std::thread::yield_now();
        }
        Arc::into_inner(q).unwrap().shutdown();
    }
}
