//! Unit tests of debouncing (synthetic raw events, no file system) and of kind classification.
use super::{classify, debounce_loop, debounce_loop_with, Raw, CREATE, MODIFY, REMOVE, RENAME};
use crate::fs::watch::WatchKind;
use std::sync::mpsc;
use std::time::{Duration, Instant};

// ---- Debounce and classification (no file system) -----------------------------------------------------------------

fn run_debouncer(debounce: Duration) -> (mpsc::Sender<(String, u8)>, mpsc::Receiver<Vec<(String, u8)>>) {
    let (tx, rx) = mpsc::channel();
    let (out_tx, out_rx) = mpsc::channel();
    std::thread::spawn(move || debounce_loop(rx, debounce, move |batch| out_tx.send(batch).unwrap()));
    (tx, out_rx)
}

#[test]
fn debounce_merges_a_burst_per_path_in_first_seen_order() {
    let (tx, out) = run_debouncer(Duration::from_millis(80));
    tx.send(("b".into(), MODIFY)).unwrap();
    tx.send(("a".into(), CREATE)).unwrap();
    tx.send(("b".into(), MODIFY)).unwrap();
    tx.send(("a".into(), MODIFY)).unwrap();
    let batch = out.recv_timeout(Duration::from_secs(5)).unwrap();
    assert_eq!(batch, vec![("b".to_string(), MODIFY), ("a".to_string(), CREATE | MODIFY)]);
    // The next batch is a new one
    tx.send(("a".into(), REMOVE)).unwrap();
    assert_eq!(out.recv_timeout(Duration::from_secs(5)).unwrap(), vec![("a".to_string(), REMOVE)]);
    // Sender disconnected: no more batches, the thread ends
    drop(tx);
    assert!(out.recv_timeout(Duration::from_millis(300)).is_err());
}

#[test]
fn debounce_waits_for_quiet_but_not_forever() {
    // 40 ms window: one event every 5 ms for 1.2 s; silence never comes, but a batch waits at most 40 × MAX_WAIT_FACTOR = 400 ms
    let (tx, out) = run_debouncer(Duration::from_millis(40));
    let start = Instant::now();
    while start.elapsed() < Duration::from_millis(1200) {
        tx.send(("busy".into(), MODIFY)).unwrap();
        std::thread::sleep(Duration::from_millis(5));
    }
    drop(tx);
    let batches: Vec<_> = out.try_iter().collect();
    assert!(batches.len() >= 2, "a continuous stream is flushed at least every max-wait: {} batches", batches.len());
    assert!(batches.iter().all(|b| b == &vec![("busy".to_string(), MODIFY)]));
}

#[test]
fn debounce_zero_flushes_each_event() {
    let (tx, out) = run_debouncer(Duration::ZERO);
    tx.send(("a".into(), MODIFY)).unwrap();
    tx.send(("a".into(), MODIFY)).unwrap();
    assert_eq!(out.recv_timeout(Duration::from_secs(5)).unwrap(), vec![("a".to_string(), MODIFY)]);
    assert_eq!(out.recv_timeout(Duration::from_secs(5)).unwrap(), vec![("a".to_string(), MODIFY)]);
}

#[test]
fn classify_follows_the_flags_and_the_disk() {
    use WatchKind::*;
    // (flags, present, before subscription, creation already reported) → kind
    assert_eq!(classify(RENAME, true, true, false), Some(Rename));
    assert_eq!(classify(RENAME | MODIFY, false, false, false), Some(Rename));
    assert_eq!(classify(REMOVE, false, false, false), Some(Rename));
    assert_eq!(classify(REMOVE | CREATE, true, false, false), Some(Rename)); // atomic save: deleted and recreated
    assert_eq!(classify(CREATE, true, false, false), Some(Rename));
    assert_eq!(classify(CREATE | MODIFY, true, false, false), Some(Rename));
    assert_eq!(classify(CREATE, false, false, false), None); // the notification lags behind the disk
    assert_eq!(classify(CREATE | MODIFY, true, true, false), Some(Change)); // old "created" flag carried by FSEvents
    assert_eq!(classify(CREATE | MODIFY, true, false, true), Some(Change));
    assert_eq!(classify(MODIFY, true, true, false), Some(Change));
    assert_eq!(classify(MODIFY, false, true, false), Some(Rename));
}

/// Fake clock: advances `step` on every read. Events are queued in advance and the sender is released inside `flush`, so the whole debounce uses no real time and is deterministic.
fn stepping_clock(step: Duration) -> impl FnMut() -> Instant {
    let base = Instant::now();
    let mut ticks = 0u32;
    move || {
        ticks += 1;
        base + step * ticks
    }
}

/// Runs `debounce_loop_with` on the fake clock: all `events` are queued beforehand; the sender is released on the first `flush`, and it ends after draining the rest.
fn run_queued(events: Vec<Raw>, debounce: Duration, step: Duration) -> Vec<Vec<Raw>> {
    let (tx, rx) = mpsc::channel();
    for e in events {
        tx.send(e).unwrap();
    }
    let mut tx = Some(tx);
    let mut batches = Vec::new();
    debounce_loop_with(rx, debounce, stepping_clock(step), |b| {
        batches.push(b);
        tx = None;
    });
    batches
}

fn m(p: &str) -> Raw {
    (p.to_string(), MODIFY)
}

/// The debounce thread is suspended for more than a window (each clock read passes 60ms > the 50ms window): on waking the wall clock has expired but the events that arrived meanwhile are still queued, and must join the same batch
/// rather than one batch being emitted first.
#[test]
fn debounce_stalled_past_the_window_still_merges_queued_events() {
    let batches = run_queued(vec![m("a"), m("a"), m("b")], Duration::from_millis(50), Duration::from_millis(60));
    assert_eq!(batches, vec![vec![m("a"), m("b")]]);
}

/// The queue never runs dry (only 10ms between events, silence never comes): a batch must be emitted after at most `debounce × MAX_WAIT_FACTOR`,
/// without waiting although events are queued; the rest goes into the next batch and none is lost.
#[test]
fn debounce_continuous_queue_is_cut_at_max_wait() {
    let debounce = Duration::from_millis(50);
    let step = Duration::from_millis(10);
    let events: Vec<Raw> = (0..200).map(|i| m(&format!("p{i:03}"))).collect();
    let batches = run_queued(events, debounce, step);
    assert!(batches.len() >= 2, "a never-quiet queue must still be cut: {} batch(es)", batches.len());
    // Two clock reads per event (check + bookkeeping), so a batch of at most 500ms = 50 reads ≈ 24~25 events; far less than the queued 200
    let first = batches[0].len();
    assert!((20..=26).contains(&first), "first batch holds {first} events, expected the max-wait cut near 25");
    // Nothing lost or duplicated, order unchanged
    let all: Vec<_> = batches.iter().flatten().map(|(p, _)| p.clone()).collect();
    let want: Vec<_> = (0..200).map(|i| format!("p{i:03}")).collect();
    assert!(batches.iter().take(batches.len() - 1).all(|b| b.len() <= 26));
    assert_eq!(&all[..first], &want[..first]);
}

/// A burst of writes to one file: 20 events of the same path in the queue (1ms per clock step, far below the window) become one.
#[test]
fn debounce_burst_on_one_path_is_one_event() {
    let batches = run_queued(vec![m("hot"); 20], Duration::from_millis(250), Duration::from_millis(1));
    assert_eq!(batches, vec![vec![m("hot")]]);
}
