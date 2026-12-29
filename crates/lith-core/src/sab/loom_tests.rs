//! Loom models of the slot ring and the seqlock mirror (`RUSTFLAGS="--cfg lith_loom" cargo test -p lith-core
//! --release --lib sab::loom`). The cfg is `lith_loom`, not `loom`: a global `--cfg loom` would switch tokio (a
//! lith-core dependency) to its own loom build. Each model has a negative canary: weakening the one Release that hands
//! data over to Relaxed must make loom find a stale read.
use super::{mirror, slot::Ring, Result, Words};
use loom::sync::{atomic::AtomicU32, Arc};
use std::sync::atomic::Ordering::{self, Acquire, Relaxed, Release};

struct Memory(Vec<AtomicU32>);

impl Memory {
    fn new(bytes: usize) -> Arc<Self> { Arc::new(Self((0..bytes / 4).map(|_| AtomicU32::new(0)).collect())) }
}

impl Words for Memory {
    fn load(&self, offset: usize, order: Ordering) -> Result<u32> { Ok(self.0[offset / 4].load(order)) }
    fn store(&self, offset: usize, value: u32, order: Ordering) -> Result<()> {
        self.0[offset / 4].store(value, order);
        Ok(())
    }
    fn exchange(&self, offset: usize, current: u32, new: u32, success: Ordering, failure: Ordering)
        -> Result<std::result::Result<u32, u32>> {
        Ok(self.0[offset / 4].compare_exchange(current, new, success, failure))
    }
}

const STRIDE: usize = 128;

/// Spin loops (a full ring, an empty ring) make the exhaustive search large; a preemption bound of 3 still covers every
/// interleaving of the two hand-overs these models check.
fn model(f: impl Fn() + Sync + Send + 'static) { bounded(3, f) }

fn bounded(preemptions: usize, f: impl Fn() + Sync + Send + 'static) {
    let mut builder = loom::model::Builder::new();
    builder.preemption_bound = Some(preemptions);
    builder.check(f);
}

/// Producer writes messages 1 and 2 into a 1-slot ring (the second reuses the slot after the consumer released it);
/// the consumer must read them in order, each with its full payload.
fn ring(publish: Ordering) {
    model(move || {
        let memory = Memory::new(STRIDE);
        let producer = {
            let memory = memory.clone();
            loom::thread::spawn(move || {
                let mut ring = Ring::new(STRIDE, 1, STRIDE).unwrap();
                let mut sent = 1;
                while sent <= 2 {
                    match ring.begin(&*memory).unwrap() {
                        Some(at) => {
                            memory.store(at, sent, Relaxed).unwrap();
                            memory.store(at + 4, sent * 10, Relaxed).unwrap();
                            ring.publish_with(&*memory, publish).unwrap();
                            sent += 1;
                        }
                        None => loom::thread::yield_now(),
                    }
                }
            })
        };
        let mut ring = Ring::new(STRIDE, 1, STRIDE).unwrap();
        let mut expected = 1;
        while expected <= 2 {
            match ring.acquire(&*memory).unwrap() {
                Some(at) => {
                    assert_eq!(memory.load(at, Relaxed).unwrap(), expected, "message out of order or stale");
                    assert_eq!(memory.load(at + 4, Relaxed).unwrap(), expected * 10, "payload not visible");
                    memory.store(at, 0, Relaxed).unwrap();
                    ring.release(&*memory).unwrap();
                    expected += 1;
                }
                None => loom::thread::yield_now(),
            }
        }
        producer.join().unwrap();
    });
}

/// One writer publishes (n, n) for n = 1, 2 while a reader reads: an accepted read is never torn, and once the writer
/// is done a read sees the last publication.
fn seqlock(publish: Ordering) {
    model(move || {
        let memory = Memory::new(16);
        let writer = {
            let memory = memory.clone();
            loom::thread::spawn(move || {
                for n in 1..=2 {
                    mirror::publish_with(&*memory, 0, &[n, n], publish).unwrap();
                }
            })
        };
        let mut out = [0; 2];
        if mirror::read(&*memory, 0, &mut out).unwrap() {
            assert_eq!(out[0], out[1], "torn read");
        }
        writer.join().unwrap();
        // After the writer is done, a read must see the last publication.
        assert!(mirror::read(&*memory, 0, &mut out).unwrap());
        assert_eq!(out, [2, 2]);
    });
}

/// A reader that observes the even version of publication n must see the data of publication n.
fn seqlock_handover(publish: Ordering) {
    model(move || {
        let memory = Memory::new(16);
        let writer = {
            let memory = memory.clone();
            loom::thread::spawn(move || mirror::publish_with(&*memory, 0, &[7, 7], publish).unwrap())
        };
        let mut out = [0; 2];
        let version = memory.load(0, Acquire).unwrap();
        if version == 2 && mirror::read(&*memory, 0, &mut out).unwrap() {
            assert_eq!(out, [7, 7], "version 2 published before its data");
        }
        writer.join().unwrap();
    });
}

/// A page whose reader counts its attempts.
struct Counted<'a>(&'a Memory, &'a std::cell::Cell<u32>);

impl Words for Counted<'_> {
    fn load(&self, offset: usize, order: Ordering) -> Result<u32> {
        if offset == 0 && order == Acquire { self.1.set(self.1.get() + 1); }
        self.0.load(offset, order)
    }
    fn store(&self, offset: usize, value: u32, order: Ordering) -> Result<()> { self.0.store(offset, value, order) }
    fn exchange(&self, offset: usize, current: u32, new: u32, success: Ordering, failure: Ordering)
        -> Result<std::result::Result<u32, u32>> {
        self.0.exchange(offset, current, new, success, failure)
    }
}

/// What the reader does after its first read. One model for each: the search multiplies with every read.
#[derive(Clone, Copy)]
enum Then { Wait, SameVersion, Newest }

/// The writer publishes (n, n) for n = 1, 2 on one page and then on the other. A read is never missing, torn or older
/// than the one before it, takes a bounded number of rounds, and a second read of the same version is the same publication.
fn pair(publish: Ordering, then: Then) {
    // With 3 preemptions the two that read twice pass too, in four and five minutes.
    bounded(if matches!(then, Then::Wait) { 3 } else { 2 }, move || {
        let pages = [Memory::new(16), Memory::new(16)];
        let writer = {
            let pages = pages.clone();
            loom::thread::spawn(move || {
                for n in 1..=2 {
                    for page in &pages { mirror::publish_with(&**page, 0, &[n, n], publish).unwrap(); }
                }
            })
        };
        let attempts = std::cell::Cell::new(0);
        let read = |version| {
            let counted = [Counted(&pages[0], &attempts), Counted(&pages[1], &attempts)];
            attempts.set(0);
            mirror::read_pair([&counted[0], &counted[1]], version, |i| Ok([pages[i].load(8, Relaxed)?, pages[i].load(12, Relaxed)?])).unwrap()
        };
        let (version, first) = read(None).unwrap();
        assert!(attempts.get() <= 6, "{} attempts for two publications", attempts.get());
        assert_eq!([version, version], first.map(|n| 2 * n), "a torn read, or not the publication of its version");
        match then {
            Then::Wait => {
                writer.join().unwrap();
                assert_eq!(read(None).unwrap(), (4, [2, 2]));
            }
            Then::SameVersion => if let Some((_, again)) = read(Some(version)) {
                assert_eq!(again, first, "one version, two publications");
            },
            Then::Newest => {
                let (_, next) = read(None).unwrap();
                assert!(next[0] == next[1] && next[0] >= first[0], "{next:?} after {first:?}");
            }
        }
    });
}

#[test]
fn loom_pair_always_has_a_complete_page() { pair(Release, Then::Wait) }

#[test]
fn loom_pair_reads_one_publication_twice() { pair(Release, Then::SameVersion) }

#[test]
fn loom_pair_never_goes_back() { pair(Release, Then::Newest) }

#[test]
fn loom_canary_relaxed_pair_publish_is_caught() {
    assert!(fails(|order| pair(order, Then::Wait)), "loom accepted a pair published without its Releases");
}

#[test]
fn loom_ring_is_ordered_and_lossless() { ring(Release) }

#[test]
fn loom_seqlock_never_tears() { seqlock(Release) }

#[test]
fn loom_seqlock_version_implies_data() { seqlock_handover(Release) }

fn fails(model: fn(Ordering)) -> bool {
    std::panic::catch_unwind(|| model(Relaxed)).is_err()
}

#[test]
fn loom_canary_relaxed_ring_publish_is_caught() {
    assert!(fails(ring), "loom accepted a Relaxed slot publication");
}

#[test]
fn loom_canary_relaxed_seqlock_publish_is_caught() {
    // Loom approximates a release fence followed by a Relaxed store as a release of everything before that store, so
    // weakening only the final store is invisible to it; weakening both Releases (fence and store) must tear.
    assert!(fails(seqlock), "loom accepted a seqlock publication without its Releases");
}
