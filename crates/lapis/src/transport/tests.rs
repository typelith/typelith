use super::*;
use crate::wire::*;
use std::sync::{
    atomic::{AtomicU32, Ordering},
    Arc,
};

fn config() -> Config {
    Config {
        width: 8,
        height: 8,
        max_slots: 8,
        ring_bytes: 256,
        event_capacity: 4,
        input_capacity: 4,
        ..Config::default()
    }
}
fn empty() -> Transport {
    Transport::new(config()).unwrap()
}
fn commands(side: &Side) -> Vec<(u32, u32, u64)> {
    let mut records = vec![];
    for frame in side.frames.lock().take() {
        assert_eq!(frame.base_seq + 1, frame.commit_seq);
        for words in frame.seg.trace() {
            records.push((words[0] as u16 as u32, words[1], frame.commit_seq));
        }
    }
    records
}
#[test]
fn coalescing_preserves_boundaries_across_u32_rollover() {
    for start in [0, 240, u32::MAX as u64 - 1] {
        let mut t = empty();
        let side = t.side();
        t.seq = start;
        let mut a = Transaction::new();
        a.insert(12, 3, 4).unwrap();
        let mut b = Transaction::new();
        b.create(13).unwrap();
        assert_eq!(t.commit(&mut a), Ok(start + 1));
        assert_eq!(t.commit(&mut b), Ok(start + 2));
        assert_eq!(t.coalesced(), 1);
        assert_eq!(commands(&side), [(Op::Insert, 12, start + 1), (Op::Create, 13, start + 2)]);
        assert!(commands(&side).is_empty());
    }
}
/// The request to close is one event among the others: more of them than the queue is made for drop or merge none.
#[test]
fn a_flood_of_events_keeps_the_last_one() {
    let t = empty();
    let side = t.side();
    for seq in 0..1000 {
        side.emit(lapis_host::IN_KEYDOWN, 0, 0, seq, 0., 0.);
        side.emit(CompositorEventKind::Frame, 0, seq, 0, 0., 0.);
    }
    side.emit(lapis_host::IN_CLOSE, 0, 0, 0, 0., 0.);
    side.emit(CompositorEventKind::Frame, 0, 1000, 0, 0., 0.);
    let kinds: Vec<u32> = std::iter::from_fn(|| t.events.pop(None)).map(|e| e.kind).collect();
    assert_eq!(kinds.iter().filter(|k| **k == lapis_host::IN_KEYDOWN).count(), 1000);
    assert_eq!(kinds[kinds.len() - 2..], [lapis_host::IN_CLOSE, CompositorEventKind::Frame]);
}
#[test]
fn full_commit_is_retryable_and_publishes_nothing_partial() {
    let mut t = empty();
    let side = t.side();
    let mut tx = Transaction::new();
    for id in 1..=30 {
        tx.create(id).unwrap();
    }
    t.commit(&mut tx).unwrap(); // exactly 256 bytes
    tx.create(31).unwrap();
    assert_eq!(t.commit(&mut tx), Err(Error::RingFull));
    assert_eq!(t.sequence(), 1);
    assert!(!tx.is_empty());
    assert_eq!(commands(&side), (1..=30).map(|id| (Op::Create, id, 1)).collect::<Vec<_>>());
    assert_eq!(t.commit(&mut tx), Ok(2));
    assert!(tx.is_empty());
    assert_eq!(commands(&side).last().unwrap().1, 31);
}
#[test]
fn one_frame_larger_than_the_queue_goes_when_nothing_waits() {
    let mut t = empty();
    let side = t.side();
    let mut tx = Transaction::new();
    tx.create(1).unwrap();
    t.commit(&mut tx).unwrap();
    for id in 2..=200 {
        tx.create(id).unwrap();
    }
    assert_eq!(t.commit(&mut tx), Err(Error::RingFull));
    assert_eq!(commands(&side).len(), 1);
    assert_eq!(t.commit(&mut tx), Ok(2));
    tx.create(201).unwrap();
    assert_eq!(t.commit(&mut tx), Err(Error::RingFull));
    assert_eq!(commands(&side).len(), 199);
    assert_eq!(t.commit(&mut tx), Ok(3));
}
#[test]
fn concurrent_consumer_preserves_every_transaction() {
    let mut t = empty();
    let side = t.side();
    let worker = std::thread::spawn(move || {
        let mut ids = Vec::new();
        while ids.len() < 2000 {
            for (op, id, _) in commands(&side) {
                if op == Op::Create {
                    ids.push(id);
                }
            }
            std::thread::yield_now();
        }
        ids
    });
    for id in 1..=2000 {
        let mut tx = Transaction::new();
        tx.create(id).unwrap();
        loop {
            match t.commit(&mut tx) {
                Ok(_) => break,
                Err(Error::RingFull) => std::thread::yield_now(),
                other => panic!("{other:?}"),
            }
        }
    }
    assert_eq!(worker.join().unwrap(), (1..=2000).collect::<Vec<_>>());
}
#[test]
fn event_and_input_overflow() {
    let mut t = empty();
    let side = t.side();
    for id in 0..6 {
        side.emit(CompositorEventKind::Scroll, id, 0, 0, id as f64, 0.);
        // Pointer moves beyond the input capacity coalesce away; events never drop.
        assert_eq!(t.input(Input { id, ..Default::default() }), id < 4);
    }
    assert_eq!(t.dropped_inputs(), 2);
    for id in 0..4 {
        assert_eq!(t.poll().unwrap().id, id);
        assert_eq!(side.next_input().unwrap().id, id);
    }
    assert_eq!(t.poll().unwrap().id, 4);
    assert_eq!(t.poll().unwrap().id, 5);
    assert!(t.poll().is_none());
    assert!(side.next_input().is_none());
    // The queue reopens once drained.
    assert!(t.input(Input { id: 9, ..Default::default() }));
    assert_eq!(side.next_input().unwrap().id, 9);
}
#[test]
fn event_batch_bounds_a_drain_while_producer_keeps_writing() {
    let mut transport = empty();
    let side = transport.side();
    side.emit(CompositorEventKind::Frame, 1, 1, 1, 16.0, 0.0);
    side.emit(CompositorEventKind::Frame, 2, 2, 2, 32.0, 0.0);
    let batch = transport.event_batch(1);
    side.emit(CompositorEventKind::Frame, 3, 3, 3, 48.0, 0.0);
    assert_eq!(transport.poll_batch(Some(batch)).unwrap().id, 1);
    assert!(transport.poll_batch(Some(batch)).is_none());
    let batch = transport.event_batch(u32::MAX);
    side.emit(CompositorEventKind::Frame, 4, 4, 4, 64.0, 0.0);
    assert_eq!(transport.poll_batch(Some(batch)).unwrap().id, 2);
    assert_eq!(transport.poll_batch(Some(batch)).unwrap().id, 3);
    assert!(transport.poll_batch(Some(batch)).is_none());
    assert_eq!(transport.poll().unwrap().id, 4);
}

#[test]
fn seqlock_never_returns_torn_rows_or_wrong_generation() {
    let t = empty();
    let side = t.side();
    let done = Arc::new(AtomicU32::new(0));
    let finish = done.clone();
    let worker = std::thread::spawn(move || {
        for n in 1..=20000 {
            side.begin_publish();
            side.publish_row(
                1,
                &Presented {
                    id: 0x1000001,
                    x: n as f32,
                    y: -(n as f32),
                    w: (n * 2) as f32,
                    ..Default::default()
                },
            );
            side.end_publish(n as u64);
        }
        finish.store(1, Ordering::Release);
    });
    loop {
        if let Some(r) = t.presented(0x1000001) {
            assert_eq!(r.x, -r.y);
            assert_eq!(r.w, r.x * 2.);
        }
        assert!(t.presented(1).is_none());
        if done.load(Ordering::Acquire) != 0 {
            break;
        }
    }
    worker.join().unwrap();
    assert_eq!(t.presented(0x1000001).unwrap().x, 20000.);
    assert!(t.presented(0).is_none());
    assert!(t.presented(8).is_none());
}
/// Render completes a frame between two reads that belong together, and is in the middle of the next.
#[test]
fn reads_that_belong_together_come_from_one_frame() {
    let t = empty();
    let side = t.side();
    let frame = |x: f32| {
        side.begin_publish();
        for id in [1, 2] { side.publish_row(id, &Presented { id, x, ..Default::default() }); }
    };
    frame(1.);
    side.end_publish(1);
    let runs = std::cell::Cell::new(0);
    let x = |id| t.presented(id).unwrap().x;
    let pair = t.in_frame(|| {
        let first = x(1);
        runs.set(runs.get() + 1);
        if runs.get() == 1 {
            frame(2.);
            // Still the frame of the first read.
            assert_eq!((first, x(2)), (1., 1.));
            side.end_publish(2);
            frame(3.);
        }
        (first, t.in_frame(|| x(2)))
    });
    assert_eq!((pair, runs.get()), ((2., 2.), 2));
    side.end_publish(3);
    // A read as long as a frame ends too.
    runs.set(3);
    t.in_frame(|| { x(1); runs.set(runs.get() + 1); frame(runs.get() as f32); side.end_publish(runs.get()); x(2) });
    assert_eq!((runs.get(), x(1)), (8, 8.));
}
#[test]
fn every_exit_ticket_survives_a_full_event_ring() {
    let mut t = empty();
    let side = t.side();
    for i in 0..5000 {
        side.emit(CompositorEventKind::GestureStart, i, 0, i, 0., 0.);
        side.emit(CompositorEventKind::ExitSettled, 7, 0, i, i as f64, 0.);
    }
    let tickets: Vec<_> = std::iter::from_fn(|| t.poll())
        .filter(|e| e.kind == CompositorEventKind::ExitSettled)
        .map(|e| e.a as u32).collect();
    assert_eq!(tickets, (0..5000).collect::<Vec<_>>());
}

#[test]
fn completion_queue_survives_pressure_without_clock_guesses() {
    let mut t = empty();
    let side = t.side();
    for i in 0..5000 {
        side.emit(CompositorEventKind::GestureStart, i, 0, i, 0., 0.);
        side.emit(CompositorEventKind::ValueEnd, 7, 0, i, i as f64, 0.);
        side.emit(CompositorEventKind::GestureEnd, i, 0, i, 0., 0.);
    }
    side.emit(CompositorEventKind::Frame, 0, 1, 0, 20., 0.);
    side.emit(CompositorEventKind::Frame, 0, 2, 1, 169., 0.);
    side.emit(CompositorEventKind::Frame, 0, 3, 2, 6000., 0.);
    let batch = t.event_batch(u32::MAX);
    side.emit(CompositorEventKind::Removed, 7, 4, 2, 0., 0.);
    side.emit(CompositorEventKind::AnimationEnd, 7, 4, 2, Prop::Opacity as f64, 0.);
    for i in 0..5000 {
        for kind in [CompositorEventKind::GestureStart, CompositorEventKind::ValueEnd, CompositorEventKind::GestureEnd] {
            let event = t.poll_batch(Some(batch)).unwrap();
            assert_eq!((event.kind, event.seq), (kind, i));
            assert_eq!(event.id, if kind == CompositorEventKind::ValueEnd { 7 } else { i });
        }
    }
    for frame in 1..=3 {
        assert_eq!(t.poll_batch(Some(batch)).unwrap().frame, frame);
    }
    assert!(t.poll_batch(Some(batch)).is_none());
    let e = t.poll().unwrap();
    assert_eq!((e.kind, e.id, e.seq, e.frame, e.b), (CompositorEventKind::Removed, 7, 2, 4, 0.));
    let e = t.poll().unwrap();
    assert_eq!((e.kind, e.id, e.seq, e.frame, e.b), (CompositorEventKind::AnimationEnd, 7, 2, 4, 0.));
    assert!(t.poll().is_none());
}

#[test]
fn saturated_frame_coalescing_cannot_overwrite_frozen_rows() {
    let mut t = empty();
    let side = t.side();
    for frame in 1..=4 {
        side.emit(CompositorEventKind::Frame, 0, frame, 1, 0., 0.);
    }
    let batch = t.event_batch(4);
    for frame in 5..=20 {
        side.emit(CompositorEventKind::Frame, 0, frame, 1, 0., 0.);
    }
    for frame in 1..=4 {
        assert_eq!(t.poll_batch(Some(batch)).unwrap().frame, frame);
    }
    assert!(t.poll_batch(Some(batch)).is_none());
    assert_eq!(t.poll().unwrap().frame, 20);
    assert!(t.poll().is_none());
}
#[test]
fn abandoned_and_unconsumed_uploads_release_owners() {
    let mut icons = crate::icons::Icons::default();
    let owner = icons.register("M0 0t").unwrap();
    let base = Arc::strong_count(&owner);
    {
        let mut tx = Transaction::new();
        tx.upload_icons(owner.clone()).unwrap();
        assert_eq!(Arc::strong_count(&owner), base + 1);
    }
    assert_eq!(Arc::strong_count(&owner), base);
    {
        let mut t = empty();
        let mut tx = Transaction::new();
        tx.upload_icons(owner.clone()).unwrap();
        t.commit(&mut tx).unwrap();
        assert_eq!(Arc::strong_count(&owner), base + 1);
    }
    assert_eq!(Arc::strong_count(&owner), base);
}
struct CountWake(Arc<AtomicU32>);
impl crate::source::Wake for CountWake {
    fn post(&self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
    fn close(&self) {
        self.0.fetch_add(1000, Ordering::SeqCst);
    }
}
#[test]
fn notifications_coalesce_and_reject_late_posts() {
    let n = Arc::new(Notifications::default());
    let count = Arc::new(AtomicU32::new(0));
    n.attach(Box::new(CountWake(count.clone())));
    for _ in 0..100 {
        n.publish();
    }
    assert_eq!(count.load(Ordering::SeqCst), 1);
    n.acknowledge();
    n.publish();
    assert_eq!(count.load(Ordering::SeqCst), 2);
    n.close();
    n.close();
    let late = n.clone();
    std::thread::spawn(move || {
        for _ in 0..100 {
            late.acknowledge();
            late.publish();
        }
    })
    .join()
    .unwrap();
    assert_eq!(count.load(Ordering::SeqCst), 1002);
}
#[test]
fn invalid_config() {
    for c in [
        Config {
            ring_bytes: 65,
            ..config()
        },
        Config {
            event_capacity: 0,
            ..config()
        },
        Config {
            max_slots: 0,
            ..config()
        },
    ] {
        assert!(matches!(Transport::new(c), Err(Error::InvalidConfig)));
    }
}
/// The glyphs of one text are one record, and a long text has more of them than the queue has room for.
#[test]
fn one_record_of_any_size_goes_when_nothing_waits() {
    let mut t = empty();
    let side = t.side();
    // 256 bytes is the queue: a quarter of it, more than a quarter, more than all of it
    for (seq, count) in [(1, 1), (2, 5), (3, 20), (4, 4000)] {
        let mut tx = Transaction::new();
        tx.glyphs(1, GlyphsRec::default(), &vec![Glyph::default(); count]).unwrap();
        assert_eq!(t.commit(&mut tx), Ok(seq), "{count} glyphs");
        assert_eq!(side.frames.lock().take().len(), 1);
        let mut run = Transaction::new();
        run.text_run(1, TextRunRec::default(), &vec![TextGlyph::default(); count]).unwrap();
        assert!(t.commit(&mut run).is_ok());
        t.seq = seq;
        side.frames.lock().take();
    }
    let mut tx = Transaction::new();
    tx.create(2).unwrap();
    assert_eq!(t.commit(&mut tx), Ok(5));
}

#[test]
fn region_nonnull_bounds_helpers_and_shared_refs() {
    let region = region::Region::new(config()).unwrap();
    // Input slots and presented pages are accessible through shared references.
    assert!(region.input(Input { id: 42, ..Default::default() }));
    assert!(region.presented_sab.node_row(0, config().max_slots).is_none());
    assert!(region.presented_sab.node_row(config().max_slots, config().max_slots).is_none());
    assert!(region.presented_sab.page(false, 4096).is_none());
    assert!(region.presented_sab.page(true, 4096).is_none());
}

#[test]
fn publication_schedules_moves_before_replacing_a_dead_parent() {
    use crate::ui::{producer::Producer, tree::Ui};
    let mut ui = Ui::new();
    let root = ui.create_element(1);
    let old = ui.create_element(1);
    let child = ui.create_element(1);
    ui.insert(root, old, 0);
    ui.insert(old, child, 0);
    let mut p = Producer::new(root);
    let mut t = Transport::new(Default::default()).unwrap();
    let side = t.side();
    let mut tx = Transaction::new();
    let (next, _) = p.prepare(&mut ui, None, &mut tx, false).unwrap();
    t.commit(&mut tx).unwrap();
    next.commit_baseline(&mut p, &mut ui);
    commands(&side);
    ui.insert(root, child, 0);
    ui.remove(old);
    let replacement = ui.create_element(1);
    ui.insert(root, replacement, child);
    tx.create(42).unwrap(); // unrelated prefix must not move
    let (next, _) = p.prepare(&mut ui, None, &mut tx, false).unwrap();
    let seq = t.commit(&mut tx).unwrap();
    next.commit_baseline(&mut p, &mut ui);
    assert_eq!(&commands(&side)[..6], &[
        (Op::Create, 42, seq),
        (Op::Detach, child as u32, seq),
        // The survivor is detached first, then the dead parent is removed before any create, since a
        // slot reused after 256 generations carries the removed node's low word.
        (Op::Remove, old as u32, seq),
        (Op::Create, replacement as u32, seq),
        (Op::Insert, child as u32, seq),
        (Op::Insert, replacement as u32, seq),
    ]);
}

#[test]
fn pointer_boundaries_survive_a_full_ring_in_order() {
    let mut t = empty();
    let side = t.side();
    let send = |t: &mut Transport, phase, id| t.input(Input {
        kind: InputKind::Pointer, id, phase: phase | PointerFlag::Touch, ..Default::default()
    });
    for id in 0..4 { assert!(send(&mut t, PointerPhase::Move, id)); }
    assert!(send(&mut t, PointerPhase::Cancel, 4));
    assert!(send(&mut t, PointerPhase::Down, 5));
    assert_eq!(side.next_input().unwrap().id, 0);
    assert!(send(&mut t, PointerPhase::Move, 6));
    assert!(send(&mut t, PointerPhase::Up, 7));
    for id in 1..=7 {
        assert_eq!(side.next_input().unwrap().id, id);
    }
    assert!(side.next_input().is_none());
    assert_eq!(t.dropped_inputs(), 0);
}

/// A wheel sample is a boundary too; a full ring must not drop it (it may carry the only copy of a scroll).
#[test]
fn wheel_samples_survive_a_full_ring_in_order() {
    let mut t = empty();
    let side = t.side();
    let moves = |t: &mut Transport, id| t.input(Input { kind: InputKind::Pointer, id, phase: PointerPhase::Move, ..Default::default() });
    for id in 0..4 { assert!(moves(&mut t, id)); }
    assert!(t.input(Input { kind: InputKind::Wheel, id: 4, dy: -20., ..Default::default() }), "wheel on a full ring");
    for id in 0..=4 {
        assert_eq!(side.next_input().unwrap().id, id);
    }
    assert_eq!(t.dropped_inputs(), 0);
}

#[test]
fn menu_results_keep_their_place_between_input_events() {
    let mut t = empty();
    let side = t.side();
    for request in 1..=5000 {
        side.emit(20, 7, 0, 0, 0., 0.);
        side.emit(CompositorEventKind::MenuResult, request, 0, 0, (request % 2) as f64, 0.);
        side.emit(21, 7, 0, 0, 0., 0.);
    }
    for request in 1..=5000 {
        assert_eq!(t.poll().unwrap().kind, 20);
        let e = t.poll().unwrap();
        assert_eq!(
            (e.kind, e.id, e.a),
            (CompositorEventKind::MenuResult, request, (request % 2) as f64)
        );
        assert_eq!(t.poll().unwrap().kind, 21);
    }
    assert!(t.poll().is_none());
}

/// Stress: T1 produces while T0 drains. Every boundary arrives, everything arrives in order, and only samples
/// are ever dropped (received + dropped == sent).
#[test]
fn concurrent_input_keeps_order_and_every_boundary() {
    let mut t = empty();
    let side = t.side();
    const N: u32 = 200_000;
    let consumer = std::thread::spawn(move || {
        let (mut last, mut boundaries, mut received) = (None, 0u32, 0u32);
        // The last input (id N - 1) is a wheel sample, so the run ends with the last boundary.
        while boundaries < N / 8 {
            let Some(input) = side.next_input() else { std::thread::yield_now(); continue };
            assert!(last.is_none_or(|l| input.id > l), "out of order");
            last = Some(input.id);
            received += 1;
            if input.kind == InputKind::Wheel { boundaries += 1; }
        }
        assert!(side.next_input().is_none());
        received
    });
    for id in 0..N {
        let kind = if id % 8 == 7 { InputKind::Wheel } else { InputKind::Pointer };
        t.input(Input { kind, id, phase: PointerPhase::Move, ..Default::default() });
    }
    let received = consumer.join().unwrap();
    assert_eq!(received + t.dropped_inputs(), N);
}
