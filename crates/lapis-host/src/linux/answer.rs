//! What a display server is owed after a new size: Wayland's `ack_configure`, X11's `_NET_WM_SYNC_REQUEST` counter. Either one lets it
//! show the new frame of the window, so it is given with the picture of that size: Wayland's before the commit, X11's after the present.
//!
//! The answer is given in any case: at once where no picture comes (the window is not seen, or has shown nothing yet), after
//! [`LIMIT`] where one is late, and without waiting again after several late ones, until the pictures have caught up.
use crate::session::WindowHostEndpoint;
use crate::size_sync::{LIMIT, PATIENCE};
use parking_lot::Mutex;
use std::collections::VecDeque;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub(crate) struct Answers<T> {
    session: Arc<WindowHostEndpoint>,
    state: Mutex<State<T>>,
}
struct State<T> {
    /// Oldest first: the metrics that brought the size, when, and what to answer. An answer covers all before it.
    owed: VecDeque<(u64, Instant, T)>,
    /// The newest metrics in a picture.
    drawn: u64,
    late: u32,
}

impl<T: Copy> Answers<T> {
    pub fn new(session: Arc<WindowHostEndpoint>) -> Self {
        Self { session, state: Mutex::new(State { owed: VecDeque::new(), drawn: 0, late: 0 }) }
    }
    /// The event thread, once it has published the size. `send` runs under the lock, so the answers go out in their order.
    pub fn owe(&self, now: Instant, answer: T, send: impl FnOnce(T)) {
        let seq = self.session.size_seq();
        let mut s = self.state.lock();
        if s.drawn == 0 || s.drawn >= seq || s.late >= PATIENCE {
            s.owed.clear();
            send(answer);
            return;
        }
        s.owed.push_back((seq, now, answer));
        drop(s);
        self.session.expect_size();
    }
    /// The event thread: changes what the pictures still to come will answer. False when none is waited for.
    pub fn revise(&self, change: impl Fn(&mut T)) -> bool {
        let mut s = self.state.lock();
        s.owed.iter_mut().for_each(|(_, _, answer)| change(answer));
        !s.owed.is_empty()
    }
    /// A size is still without its picture.
    pub fn owing(&self) -> bool {
        !self.state.lock().owed.is_empty()
    }
    /// T0: a picture laid out for the metrics `seq`.
    pub fn drawn(&self, seq: u64, send: impl FnOnce(T)) {
        let mut s = self.state.lock();
        s.drawn = s.drawn.max(seq);
        if seq >= self.session.size_seq() { s.late = 0; }
        s.answer(send, |(owed, ..)| *owed <= seq);
    }
    /// T0, whenever it wakes: answers what waits for too long, or all of it if no picture will come. How long until the next is late.
    pub fn overdue(&self, now: Instant, drawing: bool, send: impl FnOnce(T)) -> Option<Duration> {
        let mut s = self.state.lock();
        if s.answer(send, |(_, since, _)| !drawing || now.duration_since(*since) >= LIMIT) {
            if drawing { s.late += 1; }
            if s.owed.is_empty() || s.late >= PATIENCE { self.session.size_given_up(); }
        }
        s.owed.front().map(|(_, since, _)| LIMIT.saturating_sub(now.duration_since(*since)))
    }
}
impl<T: Copy> State<T> {
    fn answer(&mut self, send: impl FnOnce(T), due: impl Fn(&(u64, Instant, T)) -> bool) -> bool {
        let n = self.owed.iter().take_while(|o| due(o)).count();
        let Some((_, _, answer)) = self.owed.drain(..n).next_back() else { return false };
        send(answer);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;

    struct Window {
        answers: Answers<u32>,
        sent: RefCell<Vec<u32>>,
        start: Instant,
    }
    impl Window {
        /// Shows its first picture.
        fn new() -> Self {
            let w = Self { answers: Answers::new(Arc::default()), sent: RefCell::default(), start: Instant::now() };
            w.size(1, 0);
            assert_eq!(w.sent(), [1], "a window opens without waiting");
            w.drawn(1);
            w
        }
        fn sent(&self) -> Vec<u32> {
            self.sent.take()
        }
        fn at(&self, ms: u64) -> Instant {
            self.start + Duration::from_millis(ms)
        }
        fn size(&self, seq: u64, ms: u64) {
            self.answers.session.size_published(seq);
            self.answers.owe(self.at(ms), seq as u32, |a| self.sent.borrow_mut().push(a));
        }
        fn drawn(&self, seq: u64) {
            self.answers.drawn(seq, |a| self.sent.borrow_mut().push(a));
            self.answers.session.size_drawn(seq);
        }
        fn wake(&self, ms: u64, drawing: bool) -> Option<Duration> {
            self.answers.overdue(self.at(ms), drawing, |a| self.sent.borrow_mut().push(a))
        }
    }

    #[test]
    fn a_size_is_answered_with_its_picture() {
        let w = Window::new();
        for seq in 2..=4 { w.size(seq, 0); }
        assert_eq!(w.answers.session.awaited_size(), Some(4));
        w.drawn(1);
        assert!(w.sent().is_empty(), "the picture has the old size");
        w.drawn(3);
        assert_eq!(w.sent(), [3], "one answer covers those before it");
        w.drawn(4);
        assert_eq!(w.sent(), [4]);
        // focus or a move: the size on the screen
        w.answers.owe(w.at(0), 5, |a| w.sent.borrow_mut().push(a));
        assert_eq!(w.sent(), [5]);
    }

    #[test]
    fn a_late_picture_does_not_keep_the_answer() {
        let w = Window::new();
        w.size(2, 0);
        w.size(3, 20);
        assert_eq!(w.wake(49, true), Some(Duration::from_millis(1)));
        assert!(w.sent().is_empty());
        assert_eq!(w.wake(50, true), Some(Duration::from_millis(20)));
        assert_eq!(w.sent(), [2]);
        assert_eq!(w.wake(70, true), None);
        assert_eq!(w.sent(), [3]);
        assert_eq!(w.answers.session.awaited_size(), None);
        w.size(4, 80);
        w.wake(130, true);
        assert_eq!(w.sent(), [4]);
        w.size(5, 140);
        assert_eq!(w.sent(), [5], "after three late pictures no answer waits");
        w.drawn(5);
        w.size(6, 150);
        assert!(w.sent().is_empty(), "the pictures caught up");
    }

    #[test]
    fn an_unseen_window_answers_at_once() {
        let w = Window::new();
        w.size(2, 0);
        w.size(3, 0);
        assert_eq!(w.wake(0, false), None);
        assert_eq!(w.sent(), [3]);
        w.size(4, 0);
        assert!(w.sent().is_empty(), "it was not late");
    }
}
