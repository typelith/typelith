//! Client-side key autorepeat for Wayland: wl_keyboard.repeat_info gives the
//! delay and rate, the client repeats (X11 servers repeat by themselves).
//! A dedicated thread so the pump never waits on a timer.
use super::ime::{Key, Router};
use super::keymap::modifier_bit;
use crate::session::{self, WindowHostEndpoint};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use parking_lot::{Condvar, Mutex};
use std::time::{Duration, Instant};

pub(crate) struct Repeat {
    state: Mutex<State>,
    wake: Condvar,
    session: Arc<WindowHostEndpoint>,
    router: Arc<Router>,
}
struct State {
    /// The held key and its evdev code.
    key: Option<(u32, Key)>,
    since: Instant,
    sent: u32,
    rate: i32,
    delay: i32,
    stopped: bool,
}

/// Repeats due `elapsed` after the press: none before `delay_ms`, then one
/// every 1/rate s starting at the delay. A rate of 0 disables repeat.
pub(crate) fn due(delay_ms: i32, rate: i32, elapsed: Duration) -> u32 {
    let delay = Duration::from_millis(delay_ms.max(0) as u64);
    if rate <= 0 || elapsed < delay {
        return 0;
    }
    1 + ((elapsed - delay).as_secs_f64() * rate as f64) as u32
}

/// Owned by the pump, including during setup before dispatch starts.
pub(crate) struct RepeatGuard(Arc<Repeat>);

impl std::ops::Deref for RepeatGuard {
    type Target = Arc<Repeat>;
    fn deref(&self) -> &Self::Target { &self.0 }
}

impl Drop for RepeatGuard {
    fn drop(&mut self) { self.stop(); }
}

impl Repeat {
    /// Repeats go through `router` like the press itself (Backspace held deletes).
    pub(crate) fn start(session: Arc<WindowHostEndpoint>, router: Arc<Router>) -> std::io::Result<RepeatGuard> {
        let repeat = Arc::new(Self {
            state: Mutex::new(State {
                key: None,
                since: Instant::now(),
                sent: 0,
                // wl_keyboard defaults until repeat_info arrives.
                rate: 25,
                delay: 600,
                stopped: false,
            }),
            wake: Condvar::new(),
            session: session.clone(),
            router,
        });
        let r = repeat.clone();
        std::thread::Builder::new().name("lith-key-repeat".into()).spawn(move || {
            let _scope = session::enter(session);
            r.run();
        })?;
        Ok(RepeatGuard(repeat))
    }
    pub(crate) fn configure(&self, rate: i32, delay: i32) {
        let mut s = self.state.lock();
        (s.rate, s.delay) = (rate, delay);
        drop(s);
        self.wake.notify_all();
    }
    /// What repeats after a key event. The code tells which key went up: without AltGr the same key gives another character.
    pub(crate) fn key(&self, code: u32, down: bool, key: Key, repeats: bool) {
        if modifier_bit(key.id) != 0 {
            // A held named key (an arrow) goes on with the new modifiers; a character would now be another one.
            let mut s = self.state.lock();
            match &mut s.key {
                Some((_, held)) if held.id >= 0x11_0000 => held.mods = key.mods,
                _ => s.key = None,
            }
        } else if !down && self.state.lock().key.as_ref().is_some_and(|(held, _)| *held == code) {
            self.set(None);
        } else if down && repeats && key.id != 0 {
            self.set(Some((code, key)));
        }
    }
    /// The held key with its code; `None` stops repeating.
    pub(crate) fn set(&self, key: Option<(u32, Key)>) {
        let mut s = self.state.lock();
        (s.key, s.since, s.sent) = (key, Instant::now(), 0);
        drop(s);
        self.wake.notify_all();
    }
    fn stop(&self) {
        self.state.lock().stopped = true;
        self.wake.notify_all();
    }
    fn run(&self) {
        let mut s = self.state.lock();
        loop {
            if s.stopped {
                return;
            }
            let Some((_, key)) = s.key.clone().filter(|_| s.rate > 0) else {
                self.wake.wait(&mut s);
                continue;
            };
            let elapsed = s.since.elapsed();
            let n = due(s.delay, s.rate, elapsed);
            if n > s.sent {
                // After a stall, send one repeat rather than a burst; never repeat after focus loss.
                if !self.session.window_key.load(Ordering::Relaxed) {
                    s.key = None;
                    continue;
                }
                s.sent = n;
                drop(s);
                self.router.key_down(key);
                s = self.state.lock();
                continue;
            }
            let step = Duration::try_from_secs_f64(s.sent as f64 / (s.rate.max(1) as f64)).unwrap_or(Duration::MAX);
            let next = Duration::from_millis(s.delay.max(0) as u64).saturating_add(step);
            let wait = next.saturating_sub(elapsed).max(Duration::from_millis(1));
            self.wake.wait_for(&mut s, wait);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeat_schedule_follows_delay_and_rate() {
        let ms = Duration::from_millis;
        assert_eq!(due(600, 25, ms(599)), 0);
        assert_eq!(due(600, 25, ms(600)), 1);
        assert_eq!(due(600, 25, ms(639)), 1);
        assert_eq!(due(600, 25, ms(640)), 2);
        assert_eq!(due(600, 25, ms(1600)), 26);
        assert_eq!(due(600, 0, ms(5000)), 0);
        let owner = Repeat::start(Arc::default(), Arc::default()).unwrap();
        let worker = Arc::clone(&owner);
        drop(owner);
        assert!(worker.state.lock().stopped);
    }

    #[test]
    fn repeat_thread_emits_until_released() {
        let session = Arc::new(WindowHostEndpoint::default());
        let r = Repeat::start(session.clone(), Arc::default()).unwrap();
        r.configure(200, 20);
        r.set(Some((45, Key::plain('x' as u32, 1))));
        std::thread::sleep(Duration::from_millis(120));
        r.set(None);
        std::thread::sleep(Duration::from_millis(30));
        let drain = || session::with(&session, crate::input::drain_inputs);
        let first = drain();
        assert!(first.len() >= 3, "{}", first.len());
        // TS settles every key sent without a field (`edit_route`): its own records.
        let first: Vec<_> = first.into_iter().filter(|e| e.kind != crate::keys::IN_BARRIER).collect();
        assert!(first.iter().all(|e| e.kind == crate::keys::IN_KEYDOWN && e.id == 'x' as u64 && e.seq == 1));
        std::thread::sleep(Duration::from_millis(60));
        assert!(drain().is_empty());
        r.stop();
    }

    #[test]
    fn a_release_stops_its_key_whatever_character_it_has_by_then() {
        let r = Repeat::start(Arc::default(), Arc::default()).unwrap();
        r.configure(0, 0); // only what is held, no repeats
        let held = || r.state.lock().key.as_ref().map(|(_, k)| k.id);
        let key = |code, down, c: char| r.key(code, down, Key::plain(c as u32, 0), true);
        let alt_gr = |down| r.key(100, down, Key::default(), false);
        // German: AltGr and Q give @. AltGr goes up first, so the release of Q reads as q.
        alt_gr(true);
        key(16, true, '@');
        alt_gr(false);
        assert_eq!(held(), Some('@' as u32));
        key(16, false, 'q');
        assert_eq!(held(), None);
        // A release that gives no key at all.
        key(16, true, '@');
        r.key(16, false, Key::default(), false);
        assert_eq!(held(), None);
        // The next key takes over, and the first one's release does not stop it, though both type the same.
        key(2, true, '1');
        key(79, true, '1');
        key(2, false, '1');
        assert_eq!(held(), Some('1' as u32));
        r.key(42, true, Key::plain(crate::keys::K_SHIFT, 0), false);
        assert_eq!(held(), None);
        // Shift pressed while an arrow is held: it goes on, now extending the selection.
        r.key(105, true, Key::plain(crate::keys::K_LEFT, 0), true);
        r.key(42, true, Key::plain(crate::keys::K_SHIFT, 1), false);
        assert_eq!(r.state.lock().key.as_ref().map(|(_, k)| (k.id, k.mods)), Some((crate::keys::K_LEFT, 1)));
    }

    #[test]
    fn repeat_thread_stops_when_window_loses_focus() {
        let session = Arc::new(WindowHostEndpoint::default());
        session.set_window_key(false);
        let r = Repeat::start(session.clone(), Arc::default()).unwrap();
        r.configure(200, 10);
        r.set(Some((37, Key::plain('k' as u32, crate::keys::CONTROL))));
        std::thread::sleep(Duration::from_millis(60));
        let seen = session::with(&session, crate::input::drain_inputs);
        assert!(seen.is_empty(), "unfocused window must not emit key repeats: {seen:?}");
        r.stop();
    }
}
