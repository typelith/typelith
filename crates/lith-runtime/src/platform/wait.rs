//! Process-private atomic wait/wake (not an interprocess primitive).
//!
//! `deadline` is an absolute `time::monotonic()` nanosecond value, or None for
//! unbounded waiting. EINTR retries against the same deadline. Timeouts return
//! TimedOut only after that clock reaches the deadline (coarse OS waits round up).
//! Woken includes spurious wakes and does NOT imply the value changed. Callers
//! must loop on their condition and use release stores / acquire loads to publish
//! data; wake does not change the word or create a memory-ordering edge itself.
//! A mismatched value wins over an already-expired deadline at entry. Changes
//! racing with a timeout may still return TimedOut; always recheck the condition.
//!
//! Implementation: the by-address parking lot of `parking_lot_core` (`park` / `unpark_one` / `unpark_all`, keyed by the word's address).
//! A waiter compares the word under the bucket lock (the `validate` callback) and sleeps only if it matches; a waker that changes the word and then unparks takes the same bucket lock, so no wakeup is lost; `wake_one`
//! wakes only one waiter on that address and does not affect other addresses in the same bucket (hash collisions). No futex, `os_sync_wait_on_address`,
//! `__ulock` (a private macOS interface), WaitOnAddress or dlsym.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Woken,
    ValueChanged,
    TimedOut,
}

pub use parked::{wait, wake_all, wake_one};

mod parked {
    use super::{super::{time, Result}, Outcome};
    use core::sync::atomic::{AtomicU32, Ordering};
    use parking_lot_core::{ParkResult, DEFAULT_PARK_TOKEN, DEFAULT_UNPARK_TOKEN};
    use std::time::{Duration, Instant};

    fn key(word: &AtomicU32) -> usize {
        word.as_ptr() as usize
    }

    pub fn wait(word: &AtomicU32, expected: u32, deadline: Option<u64>) -> Result<Outcome> {
        let timeout = match deadline {
            None => None,
            Some(end) => Some(Instant::now() + Duration::from_nanos(end.saturating_sub(time::monotonic()?))),
        };
        // SAFETY: `park` requires the callbacks not to panic and not to call back into parking_lot_core; `validate` is one atomic load,
        // the other two are empty. The key is only an address, never dereferenced.
        let result = unsafe {
            parking_lot_core::park(
                key(word),
                || word.load(Ordering::Acquire) == expected,
                || {},
                |_, _| {},
                DEFAULT_PARK_TOKEN,
                timeout,
            )
        };
        Ok(match result {
            ParkResult::Invalid => Outcome::ValueChanged,
            ParkResult::Unparked(_) => Outcome::Woken,
            // a timeout reported before the deadline (coarse rounding) is a spurious wake: the caller loops and rechecks
            ParkResult::TimedOut => match deadline {
                Some(end) if time::monotonic()? < end => Outcome::Woken,
                _ => Outcome::TimedOut,
            },
        })
    }

    /// Wakes exactly one waiter parked on this address (if any).
    pub fn wake_one(word: &AtomicU32) -> Result<()> {
        // SAFETY: the callback neither panics nor calls parking_lot_core.
        unsafe { parking_lot_core::unpark_one(key(word), |_| DEFAULT_UNPARK_TOKEN) };
        Ok(())
    }
    pub fn wake_all(word: &AtomicU32) -> Result<()> {
        // SAFETY: no callbacks.
        unsafe { parking_lot_core::unpark_all(key(word), DEFAULT_UNPARK_TOKEN) };
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::{sync::Arc, vec::Vec};

        #[test]
        fn value_changed_and_timeout() {
            let word = AtomicU32::new(5);
            assert_eq!(wait(&word, 6, None).unwrap(), Outcome::ValueChanged);
            let start = time::monotonic().unwrap();
            assert_eq!(wait(&word, 5, Some(start)).unwrap(), Outcome::TimedOut);
            let end = start + 20_000_000;
            while wait(&word, 5, Some(end)).unwrap() != Outcome::TimedOut {}
            assert!(time::monotonic().unwrap() >= end);
            // no waiters: still fine
            wake_one(&word).unwrap();
            wake_all(&word).unwrap();
        }

        /// Many waiters on words that share buckets: every one returns once its word changes and is woken.
        #[test]
        fn wakes_are_not_lost() {
            for _ in 0..20 {
                let words: Arc<Vec<AtomicU32>> = Arc::new((0..200).map(|_| AtomicU32::new(0)).collect());
                let children: Vec<_> = (0..words.len())
                    .map(|i| {
                        let words = words.clone();
                        std::thread::spawn(move || {
                            while words[i].load(Ordering::Acquire) == 0 {
                                wait(&words[i], 0, None).unwrap();
                            }
                        })
                    })
                    .collect();
                for word in words.iter() {
                    word.store(1, Ordering::Release);
                    wake_one(word).unwrap();
                }
                for child in children {
                    child.join().unwrap();
                }
            }
        }

        /// Parked count on `word`, observed by unparking nothing: poll until `n` waiters have entered `wait`.
        fn wait_until_parked(entered: &AtomicU32, n: u32) {
            while entered.load(Ordering::Acquire) < n {
                std::thread::yield_now();
            }
            // entered is bumped just before `wait`; give the last one time to actually park
            std::thread::sleep(Duration::from_millis(100));
        }

        /// Several waiters on one address: each `wake_one` releases exactly one of them.
        #[test]
        fn wake_one_wakes_exactly_one_waiter() {
            const N: u32 = 4;
            let word = Arc::new(AtomicU32::new(0));
            let entered = Arc::new(AtomicU32::new(0));
            let woken = Arc::new(AtomicU32::new(0));
            let children: Vec<_> = (0..N)
                .map(|_| {
                    let (word, entered, woken) = (word.clone(), entered.clone(), woken.clone());
                    std::thread::spawn(move || {
                        entered.fetch_add(1, Ordering::AcqRel);
                        assert_eq!(wait(&word, 0, None).unwrap(), Outcome::Woken);
                        woken.fetch_add(1, Ordering::AcqRel);
                    })
                })
                .collect();
            wait_until_parked(&entered, N);
            for round in 1..=N {
                wake_one(&word).unwrap();
                std::thread::sleep(Duration::from_millis(100));
                assert_eq!(woken.load(Ordering::Acquire), round);
            }
            for child in children {
                child.join().unwrap();
            }
        }

        /// Two different words that landed in one bucket of the old 64-bucket table: waking one never wakes the other.
        #[test]
        fn colliding_addresses_do_not_cross_wake() {
            fn old_bucket(word: &AtomicU32) -> u64 {
                ((word.as_ptr() as usize as u64 >> 2).wrapping_mul(0x9E37_79B9_7F4A_7C15)) >> 58
            }
            let words: Arc<Vec<AtomicU32>> = Arc::new((0..256).map(|_| AtomicU32::new(0)).collect());
            let (a, b) = (0..words.len())
                .find_map(|i| (i + 1..words.len()).find(|&j| old_bucket(&words[i]) == old_bucket(&words[j])).map(|j| (i, j)))
                .expect("256 words in 64 buckets must collide");
            let entered = Arc::new(AtomicU32::new(0));
            // how many times each waiter returned from `wait`
            let returns = Arc::new([AtomicU32::new(0), AtomicU32::new(0)]);
            let spawn_waiter = |index: usize, slot: usize| {
                let (words, entered, returns) = (words.clone(), entered.clone(), returns.clone());
                std::thread::spawn(move || {
                    entered.fetch_add(1, Ordering::AcqRel);
                    while words[index].load(Ordering::Acquire) == 0 {
                        wait(&words[index], 0, None).unwrap();
                        returns[slot].fetch_add(1, Ordering::AcqRel);
                    }
                })
            };
            let (child_a, child_b) = (spawn_waiter(a, 0), spawn_waiter(b, 1));
            wait_until_parked(&entered, 2);
            words[a].store(1, Ordering::Release);
            wake_all(&words[a]).unwrap();
            child_a.join().unwrap();
            // b's waiter was not disturbed: it has not returned from `wait` at all (the old bucket table woke it spuriously)
            std::thread::sleep(Duration::from_millis(100));
            assert_eq!(returns[1].load(Ordering::Acquire), 0);
            words[b].store(1, Ordering::Release);
            wake_one(&words[b]).unwrap();
            child_b.join().unwrap();
            assert_eq!(returns[1].load(Ordering::Acquire), 1);
        }
    }
}
