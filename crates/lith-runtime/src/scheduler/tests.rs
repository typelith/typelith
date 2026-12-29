use super::*;
use crate::isolate::messaging::Envelope;
use lith_abi::*;
fn message(port: PortId) -> Envelope {
    Envelope::immediate(port, STATUS_OK, Immediate::new(VAL_TRUE).unwrap())
}
#[test]
fn interval_requeues_before_callback_and_cancel_invalidates_only_that_generation() {
    let mut timers = timer::Timers::default();
    let id = timers.arm("tick", 10, 5);
    assert_eq!(timers.due(13), Some(("tick", false)));
    assert_eq!(timers.deadline(), Some(18));
    // The callback schedules an equal-deadline timeout. The interval is already first.
    timers.arm("timeout", 18, 0);
    assert_eq!(timers.due(18), Some(("tick", false)));
    assert_eq!(timers.disarm(id), Some("tick"));
    let replacement = timers.arm("replacement", 24, 0);
    assert_ne!(replacement, id);
    assert_eq!(timers.disarm(id), None);
    assert_eq!(timers.due(18), Some(("timeout", true)));
    assert_eq!(timers.due(23), None);
    assert_eq!(timers.due(24), Some(("replacement", true)));
    assert!(timers.is_empty());
}

#[test]
fn timer_order_interval_cancel_and_slot_reuse() {
    let mut timers = timer::Timers::default();
    let old = timers.arm(10, 10, 0);
    assert_eq!(timers.disarm(old), Some(10));
    let new = timers.arm(20, 20, 5);
    assert_ne!(old, new);
    assert_eq!(timers.disarm(old), None);
    timers.arm(1, 1, 0);
    assert_eq!(timers.deadline(), Some(1));
    assert_eq!(timers.due(0), None);
    assert_eq!(timers.due(1), Some((1, true)));
    assert_eq!(timers.due(20), Some((20, false)));
    assert_eq!(timers.deadline(), Some(25));
    assert_eq!(timers.due(100), Some((20, false)));
    assert_eq!(timers.deadline(), Some(105)); // missed ticks do not burst
    assert_eq!(timers.disarm(new), Some(20));
    assert_eq!(timers.deadline(), None);
    assert!(timers.is_empty());
}
#[test]
fn equal_deadline_fifo_survives_cancellation() {
    let mut timers = timer::Timers::default();
    let id = timers.arm(0, 0, 0);
    timers.arm(1, 0, 0);
    timers.arm(2, 0, 0);
    assert_eq!(timers.disarm(id), Some(0));
    assert_eq!(timers.due(0), Some((1, true)));
    assert_eq!(timers.due(0), Some((2, true)));
    assert_eq!(timers.due(0), None);
    assert!(timers.is_empty());
    for _ in 0..1000 {
        let id = timers.arm(3, u64::MAX, 0);
        timers.disarm(id);
    }
    assert_eq!(timers.deadline(), None);
}
#[test]
fn ports_once_generations_and_keep_alive() {
    let mut ports = port::Ports::default();
    let old = ports.open(10, PORT_ONCE | PORT_KEEP_ALIVE);
    assert_eq!(ports.keep_alive(), 1);
    assert_eq!(ports.delivery(old), Some((10, true)));
    assert_eq!(ports.keep_alive(), 0);
    let new = ports.open(20, PORT_KEEP_ALIVE);
    assert_ne!(old, new);
    assert_eq!(ports.close(old), None);
    assert!(!ports.set_keep_alive(old, true));
    assert_eq!(ports.delivery(new), Some((20, false)));
    assert!(ports.set_keep_alive(new, false));
    assert_eq!(ports.keep_alive(), 0);
    assert!(ports.set_keep_alive(new, true));
    assert_eq!(ports.close(new), Some(20));
    assert_eq!(ports.keep_alive(), 0);
    assert_eq!(ports.bind(MESSAGE_PORT, 30, PORT_KEEP_ALIVE), None);
    assert_eq!(ports.bind(MESSAGE_PORT, 40, PORT_ONCE), Some(30));
    assert_eq!(ports.keep_alive(), 0);
    assert_eq!(ports.delivery(MESSAGE_PORT), Some((40, true)));
    assert_eq!(ports.delivery(MESSAGE_PORT), None);
}
#[test]
fn timers_and_mailbox_take_turns() {
    let mut state = State::default();
    let queue = crate::isolate::messaging::Mailbox::default();
    let word = core::sync::atomic::AtomicU32::new(0);
    state.timers.arm(VAL_NULL, 0, 1);
    state.timers.arm(VAL_TRUE, 0, 0);
    queue.post(message(MESSAGE_PORT), &word);
    assert!(matches!(
        state.next(0, &queue),
        Some(Task::Call {
            closure: VAL_NULL,
            ..
        })
    ));
    assert!(matches!(state.next(1, &queue), Some(Task::Message(_))));
    assert!(matches!(
        state.next(2, &queue),
        Some(Task::Call {
            closure: VAL_TRUE,
            ..
        })
    ));
}

#[test]
fn equal_deadlines_follow_registration_order_after_slot_reuse() {
    let mut timers = timer::Timers::default();
    let old = timers.arm(0, 100, 0);
    timers.disarm(old);
    timers.arm(1, 100, 0); // generation 2 in reused slot
    timers.arm(2, 100, 0); // generation 1, but registered later
    assert_eq!(timers.due(100), Some((1, true)));
    assert_eq!(timers.due(100), Some((2, true)));
}
#[test]
fn shutdown_delivers_messages_but_skips_unreferenced_timers() {
    let mut state = State::default();
    let queue = crate::isolate::messaging::Mailbox::default();
    let timer = state.timers.arm(VAL_NULL, 0, 0);
    assert!(state.timers.set_keep_alive(timer, false));
    queue.post(message(MESSAGE_PORT), &core::sync::atomic::AtomicU32::new(0));
    assert!(matches!(state.next(0, &queue), Some(Task::Message(_))));
    assert!(state.next(0, &queue).is_none());
    state.ports.open(VAL_TRUE, PORT_KEEP_ALIVE);
    assert!(matches!(state.next(0, &queue), Some(Task::Call { closure: VAL_NULL, .. })));
}
#[test]
fn a_timer_that_does_not_keep_the_loop_alive_is_still_due() {
    let queue = crate::isolate::messaging::Mailbox::default();
    let mut state = State::default();
    let quiet = state.timers.arm(VAL_NULL, 10, 0);
    assert!(state.active());
    assert!(state.timers.set_keep_alive(quiet, false));
    assert!(state.timers.set_keep_alive(quiet, false), "twice counts once");
    assert!(!state.active());
    let other = state.timers.arm(VAL_TRUE, 20, 0);
    assert!(state.active());
    assert_eq!(state.timers.deadline(), Some(10));
    assert!(state.next(9, &queue).is_none());
    assert!(matches!(state.next(10, &queue), Some(Task::Call { closure: VAL_NULL, removed: true })));
    assert!(state.active());
    assert!(!state.timers.set_keep_alive(quiet, true), "the timer has fired");
    assert_eq!(state.timers.disarm(other), Some(VAL_TRUE));
    assert!(!state.active());
    // a reused slot starts as an ordinary timer; an interval keeps its setting when it is queued again
    let tick = state.timers.arm(VAL_TRUE, 30, 5);
    assert_eq!(tick as u32, other as u32);
    assert!(state.active());
    state.timers.set_keep_alive(tick, false);
    assert_eq!(state.timers.due(30), Some((VAL_TRUE, false)));
    assert!(!state.active());
    state.timers.set_keep_alive(tick, true);
    assert!(state.active());
    assert_eq!(state.timers.disarm(tick), Some(VAL_TRUE));
    assert!(!state.active());
}
