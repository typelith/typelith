//! A window's frame and its picture change size together. The thread that owns the window publishes the new size and waits for the
//! picture of it, at most [`LIMIT`]; then the platform shows both at once. A picture that is late is shown when it comes.
//!
//! The thread that lays the picture out may need the owner meanwhile (on macOS every change of an editor runs on Main). It holds an
//! [`owner_wanted`] while it waits for the answer, and the owner answers from inside its wait, or ends it if it cannot.
use crate::session::WindowHostEndpoint;
use parking_lot::{Condvar, Mutex, MutexGuard};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::{AcqRel, Acquire, Release}};
use std::time::{Duration, Instant};

/// The frame goes on without its picture after this.
pub const LIMIT: Duration = Duration::from_millis(50);
/// So many late pictures in a row, and the owner waits no more until the size settles.
pub(crate) const PATIENCE: u32 = 3;

/// How many threads wait for an owner. Everything a wait depends on changes under this lock.
static WANTED: Mutex<usize> = Mutex::new(0);
static CHANGED: Condvar = Condvar::new();

#[derive(Default)]
pub struct SizeSync {
    /// The metrics that brought the newest size, and the newest ones shown.
    published: AtomicU64,
    drawn: AtomicU64,
    awaited: AtomicBool,
    late: AtomicU32,
    closed: AtomicBool,
    /// A finished picture was not shown: the same one is wanted again.
    lost: AtomicBool,
    #[cfg(target_os = "linux")]
    scene: Mutex<Option<Scene>>,
}

/// The size a picture is laid out for, in points, and the metrics it comes from. The window may have another one already.
#[cfg(target_os = "linux")]
#[derive(Clone, Copy, Debug)]
pub struct Scene {
    pub seq: u64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Drawn,
    Late,
    /// The window closes, or another thread waits for the owner, which cannot answer here.
    Ended,
}

/// What an owner does for other threads while it waits.
pub struct Serve<'a> {
    /// How often, besides when an [`owner_wanted`] is held.
    pub every: Option<Duration>,
    /// False: it could not answer those.
    pub run: &'a mut dyn FnMut() -> bool,
}

#[must_use]
pub struct OwnerWanted(());
/// Held for as long as the calling thread waits for a thread that owns a window.
pub fn owner_wanted() -> OwnerWanted {
    *WANTED.lock() += 1;
    CHANGED.notify_all();
    OwnerWanted(())
}
impl OwnerWanted {
    /// The request is where the owner finds it.
    pub fn asked(&self) {
        drop(WANTED.lock());
        CHANGED.notify_all();
    }
}
impl Drop for OwnerWanted {
    fn drop(&mut self) {
        *WANTED.lock() -= 1;
    }
}

impl WindowHostEndpoint {
    pub(crate) fn size_published(&self, seq: u64) {
        self.size.published.store(seq, Release);
    }
    /// The size to wait for, if waiting makes sense: a window that has shown nothing yet opens without a picture.
    pub fn size_due(&self) -> Option<u64> {
        let s = &self.size;
        let (seq, drawn) = (s.published.load(Acquire), s.drawn.load(Acquire));
        let due = drawn != 0 && drawn < seq && s.late.load(Acquire) < PATIENCE && !s.closed.load(Acquire);
        due.then_some(seq)
    }
    /// The owner of the window, after it published a size. A size that it publishes from `serve` is the one waited for
    /// from then on, and a wait inside the wait ends at once.
    pub fn await_size(&self, limit: Duration, mut serve: Option<Serve>) -> Outcome {
        let s = &self.size;
        if s.awaited.swap(true, AcqRel) { return Outcome::Ended; }
        let deadline = Instant::now() + limit;
        self.wake();
        let mut wanted = WANTED.lock();
        let outcome = loop {
            if s.drawn.load(Acquire) >= s.published.load(Acquire) { break Outcome::Drawn; }
            if s.closed.load(Acquire) { break Outcome::Ended; }
            if Instant::now() >= deadline { break Outcome::Late; }
            let mut nap = None;
            if let Some(serve) = &mut serve {
                nap = serve.every;
                if *wanted != 0 || nap.is_some() {
                    let answered = MutexGuard::unlocked(&mut wanted, || (serve.run)());
                    if *wanted != 0 && !answered { break Outcome::Ended; }
                }
            } else if *wanted != 0 {
                break Outcome::Ended;
            }
            // Whoever waits for the owner may ask only now, or go on a moment later.
            if *wanted != 0 { nap = Some(Duration::from_millis(1)); }
            CHANGED.wait_until(&mut wanted, nap.map_or(deadline, |nap| deadline.min(Instant::now() + nap)));
        };
        s.awaited.store(false, Release);
        match outcome {
            Outcome::Drawn => s.late.store(0, Release),
            Outcome::Late => { s.late.fetch_add(1, AcqRel); }
            Outcome::Ended => {}
        }
        outcome
    }
    /// The size the owner waits for now. Its picture goes out at once, and no other before it.
    pub fn awaited_size(&self) -> Option<u64> {
        let s = &self.size;
        let seq = s.published.load(Acquire);
        (s.awaited.load(Acquire) && s.drawn.load(Acquire) < seq).then_some(seq)
    }
    /// A picture laid out for the metrics `seq` can be shown.
    pub fn size_drawn(&self, seq: u64) {
        if self.size.drawn.fetch_max(seq, AcqRel) < seq {
            drop(WANTED.lock());
            CHANGED.notify_all();
        }
    }
    /// The size changes no more for now: the next change is waited for again.
    pub fn size_settled(&self) {
        self.size.late.store(0, Release);
    }
    /// On Linux the display server waits, not the owner (linux/answer.rs): the picture is wanted at once all the same.
    #[cfg(target_os = "linux")]
    pub(crate) fn expect_size(&self) {
        self.size.awaited.store(true, Release);
        self.wake();
    }
    #[cfg(target_os = "linux")]
    pub(crate) fn size_given_up(&self) {
        self.size.awaited.store(false, Release);
    }
    #[cfg(target_os = "linux")]
    pub(crate) fn size_seq(&self) -> u64 {
        self.size.published.load(Acquire)
    }
    /// T0: what it presents next.
    #[cfg(target_os = "linux")]
    pub fn set_scene(&self, scene: Scene) {
        *self.size.scene.lock() = Some(scene);
    }
    #[cfg(target_os = "linux")]
    pub(crate) fn scene(&self) -> Option<Scene> {
        *self.size.scene.lock()
    }
    pub(crate) fn size_closed(&self) {
        self.size.closed.store(true, Release);
        drop(WANTED.lock());
        CHANGED.notify_all();
    }
    pub fn picture_lost(&self) {
        self.size.lost.store(true, Release);
        self.repaint();
    }
    pub fn take_picture_lost(&self) -> bool {
        self.size.lost.swap(false, AcqRel)
    }
}

/// session.h, for the presenter of macOS.
#[cfg(target_os = "macos")]
mod ffi {
    use super::*;
    #[no_mangle]
    unsafe extern "C" fn lith_size_due(s: *const WindowHostEndpoint) -> u64 {
        s.as_ref().and_then(WindowHostEndpoint::size_due).unwrap_or(0)
    }
    #[no_mangle]
    unsafe extern "C" fn lith_size_await(s: *const WindowHostEndpoint) {
        extern "C" { fn lith_mac_serve() -> bool; }
        if let Some(s) = s.as_ref() { s.await_size(LIMIT, Some(Serve { every: None, run: &mut || lith_mac_serve() })); }
    }
    #[no_mangle]
    unsafe extern "C" fn lith_size_drawn(s: *const WindowHostEndpoint, seq: u64) {
        if let Some(s) = s.as_ref() { s.size_drawn(seq); }
    }
    #[no_mangle]
    unsafe extern "C" fn lith_size_settled(s: *const WindowHostEndpoint) {
        if let Some(s) = s.as_ref() { s.size_settled(); }
    }
    #[no_mangle]
    unsafe extern "C" fn lith_picture_lost(s: *const WindowHostEndpoint) {
        if let Some(s) = s.as_ref() { s.picture_lost(); }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    /// Far longer than anything here takes: a wait that reaches it hangs.
    const LONG: Duration = Duration::from_secs(60);
    /// The threads that want an owner end the waits of every session, so of every test.
    static ONE: Mutex<()> = Mutex::new(());

    fn shown() -> Arc<WindowHostEndpoint> {
        let s = Arc::new(WindowHostEndpoint::default());
        s.size_published(1);
        s.size_drawn(1);
        s.size_published(2);
        s
    }
    /// What a thread does as soon as the owner waits.
    fn meanwhile(s: &Arc<WindowHostEndpoint>, f: impl FnOnce(&WindowHostEndpoint) + Send + 'static) -> std::thread::JoinHandle<()> {
        let s = s.clone();
        std::thread::spawn(move || {
            while s.awaited_size().is_none() { std::thread::yield_now(); }
            f(&s);
        })
    }

    #[test]
    fn the_owner_waits_for_the_picture_of_the_newest_size() {
        let _one = ONE.lock();
        let s = shown();
        assert_eq!(s.size_due(), Some(2));
        let t = meanwhile(&s, |s| {
            assert_eq!(s.awaited_size(), Some(2));
            assert!(s.take_frame_request(), "the UI is asked for the size at once");
            s.size_drawn(1);
            assert_eq!(s.awaited_size(), Some(2), "a picture of the old size is not what it waits for");
            s.size_drawn(3);
        });
        assert_eq!(s.await_size(LONG, None), Outcome::Drawn);
        t.join().unwrap();
        assert_eq!((s.size_due(), s.awaited_size()), (None, None));
    }

    #[test]
    fn a_window_opens_without_waiting() {
        let _one = ONE.lock();
        let s = WindowHostEndpoint::default();
        s.size_published(1);
        assert_eq!(s.size_due(), None);
    }

    #[test]
    fn late_pictures_end_the_waiting_until_the_size_settles() {
        let _one = ONE.lock();
        let s = shown();
        for _ in 0..PATIENCE {
            assert!(s.size_due().is_some());
            assert_eq!(s.await_size(Duration::ZERO, None), Outcome::Late);
            assert_eq!(s.awaited_size(), None, "nobody hurries for a picture that is late");
        }
        s.size_published(3);
        assert_eq!(s.size_due(), None);
        s.size_drawn(2);
        assert_eq!(s.size_due(), None);
        s.size_settled();
        assert_eq!(s.size_due(), Some(3));
    }

    /// The UI thread waits for the owner while the owner waits for the UI thread's picture.
    #[test]
    fn an_owner_answers_who_waits_for_it_and_goes_on_waiting() {
        let _one = ONE.lock();
        let s = shown();
        let (ask, asked) = std::sync::mpsc::channel::<std::sync::mpsc::Sender<u32>>();
        let t = meanwhile(&s, move |s| {
            for n in 0..3 {
                let wanted = owner_wanted();
                let (answer, answered) = std::sync::mpsc::channel();
                ask.send(answer).unwrap();
                wanted.asked();
                assert_eq!(answered.recv(), Ok(n));
            }
            s.size_drawn(2);
        });
        let mut n = 0;
        let mut run = || {
            for answer in asked.try_iter() {
                answer.send(n).unwrap();
                n += 1;
            }
            true
        };
        assert_eq!(s.await_size(LONG, Some(Serve { every: None, run: &mut run })), Outcome::Drawn);
        t.join().unwrap();
        assert_eq!(n, 3);
    }

    #[test]
    fn an_owner_that_cannot_answer_ends_its_wait() {
        let _one = ONE.lock();
        for mut serve in [None, Some(|| false)] {
            let s = shown();
            let (ran, done) = std::sync::mpsc::channel::<()>();
            let t = meanwhile(&s, move |_| {
                let _wanted = owner_wanted();
                done.recv().unwrap();
            });
            assert_eq!(s.await_size(LONG, serve.as_mut().map(|run| Serve { every: None, run })), Outcome::Ended);
            ran.send(()).unwrap();
            t.join().unwrap();
            assert_eq!(s.size_due(), Some(2), "it was no late picture");
        }
    }

    #[test]
    fn a_size_that_comes_while_the_owner_waits_is_the_one_it_waits_for() {
        let _one = ONE.lock();
        let s = shown();
        let mut served = 0;
        let mut run = || {
            served += 1;
            match served {
                // A message of the window brings one more size.
                1 => {
                    s.size_published(3);
                    assert_eq!(s.await_size(LONG, None), Outcome::Ended);
                    assert_eq!(s.awaited_size(), Some(3));
                }
                2 => s.size_drawn(2),
                _ => s.size_drawn(3),
            }
            true
        };
        let serve = Serve { every: Some(Duration::from_millis(1)), run: &mut run };
        assert_eq!(s.await_size(LONG, Some(serve)), Outcome::Drawn);
        assert_eq!(served, 3, "the picture of the first size does not end the wait");
    }

    #[test]
    fn closing_ends_the_wait() {
        let _one = ONE.lock();
        let s = shown();
        let t = meanwhile(&s, |s| s.finish_close());
        assert_eq!(s.await_size(LONG, None), Outcome::Ended);
        t.join().unwrap();
        assert_eq!(s.size_due(), None);
    }
}
