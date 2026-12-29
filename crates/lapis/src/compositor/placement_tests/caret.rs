use super::*;
use crate::backend::FrameOutcome::{Dropped, Idle, Submitted};

fn blinking() -> EditLayerRec {
    EditLayerRec {
        flags: EditLayerFlag::Focused | EditLayerFlag::Caret | EditLayerFlag::Blink,
        caretColor: 0xff0000ff, caretW: 1., caretH: 16., blinkOn: 500., blinkOff: 500.,
        ..Default::default()
    }
}

fn empty_field(layer: EditLayerRec) -> (Transport, Comp) {
    let (mut t, mut c) = scene();
    let mut tx = Transaction::new();
    node(&mut tx, 1, 0, [0., 0., 180., 24.]);
    tx.set_root(1).unwrap();
    tx.edit_layer(1, layer, &[]).unwrap();
    t.commit(&mut tx).unwrap();
    assert_eq!(c.frame_with(0., true, |_| true), Submitted);
    (t, c)
}

fn caret_visible(c: &mut Comp) -> bool {
    crate::pixel(c, 0, 5) != crate::pixel(c, 1, 5)
}

#[test]
fn only_a_caret_flip_submits_a_frame_at_rest() {
    for flags in [0, EditLayerFlag::Session] {
        let mut layer = blinking();
        layer.flags |= flags;
        let (_t, mut c) = empty_field(layer);
        let mut submitted = 1usize;
        let mut on = true;
        assert!(caret_visible(&mut c));
        for _ in 0..600 {
            let outcome = c.frame_with(1000. / 60., true, |_| true);
            let next = c.now % 1000. < 500.;
            assert_eq!(outcome, if on == next { Idle } else { Submitted }, "at {}", c.now);
            assert_eq!(caret_visible(&mut c), next);
            submitted += usize::from(outcome == Submitted);
            on = next;
        }
        assert!(submitted <= 21);
    }
}

#[test]
fn refresh_rate_and_sleeping_until_the_flip_give_the_same_blink_count() {
    for hz in [60, 120, 0] {
        let (_t, mut c) = empty_field(blinking());
        let mut flips = 0;
        // End exactly at 10 s even when a sum of fractional display periods falls just short.
        let ticks = if hz == 0 { 20 } else { 10 * hz };
        for i in 1..=ticks {
            let dt = if hz == 0 { c.next_blink().unwrap() } else { i as f64 * 1000. / hz as f64 - c.now };
            let outcome = c.frame_with(dt, true, |_| true);
            if outcome == Submitted { flips += 1; } else { assert_eq!(outcome, Idle); }
        }
        assert_eq!((c.now, flips), (10000., 20), "{hz} Hz");
    }
}

#[test]
fn repeated_timeouts_and_short_wakes_advance_only_by_the_elapsed_gap() {
    let (_t, mut c) = empty_field(blinking());
    for flip in 1..=20 {
        let gap = c.next_blink().unwrap();
        let dt = c.pass(gap, 0.);
        assert_eq!(c.frame_with(dt, true, |_| true), Submitted);
        assert_eq!(c.now, flip as f64 * 500.);
        let dt = c.pass(2., 1000. / 60.);
        assert_eq!(c.frame_with(dt, true, |_| true), Idle);
        assert_eq!(c.now, flip as f64 * 500. + 2.);
    }
}

#[test]
fn no_focus_a_system_caret_and_a_steady_caret_need_no_frames() {
    for layer in [
        EditLayerRec::default(),
        EditLayerRec { flags: EditLayerFlag::Session | EditLayerFlag::Focused, ..blinking() },
        EditLayerRec { blinkOff: 0., ..blinking() },
    ] {
        let (_t, mut c) = empty_field(layer);
        for _ in 0..600 { assert_eq!(c.frame_with(1000. / 60., true, |_| true), Idle); }
        assert_eq!(caret_visible(&mut c), layer.flags & EditLayerFlag::Caret != 0);
        assert_eq!(c.next_blink(), None);
    }
}

#[test]
fn window_focus_repaints_once_and_hidden_windows_have_no_deadline() {
    let session = std::sync::Arc::new(lapis_host::session::WindowHostEndpoint::default());
    let _scope = lapis_host::session::enter(session.clone());
    let (_t, mut c) = empty_field(blinking());
    session.set_window_key(false);
    assert_eq!(c.frame_with(0., true, |_| true), Submitted);
    assert!(!caret_visible(&mut c));
    assert_eq!(c.next_blink(), None);
    for _ in 0..600 { assert_eq!(c.frame_with(10., true, |_| true), Idle); }
    session.set_window_key(true);
    assert_eq!(c.frame_with(0., true, |_| true), Submitted);
    assert!(caret_visible(&mut c));
    c.hidden = true;
    assert_eq!(c.next_blink(), None);
    for _ in 0..20 {
        assert_ne!(c.frame_with(500., true, |_| panic!("presented")), Submitted);
    }
}

#[test]
fn a_dropped_flip_retries_and_a_new_record_lights_the_caret_for_a_full_phase() {
    let (mut t, mut c) = empty_field(blinking());
    assert_eq!(c.frame_with(500., true, |_| false), Dropped);
    assert!(c.edit.caret_changed(c.now), "the last submitted caret is still on");
    assert_eq!(c.frame_with(16., true, |_| true), Submitted);
    assert!(!caret_visible(&mut c));
    let mut tx = Transaction::new();
    tx.edit_layer(1, blinking(), &[]).unwrap();
    t.commit(&mut tx).unwrap();
    assert_eq!(c.frame_with(100., true, |_| true), Submitted);
    assert!(caret_visible(&mut c));
    assert_eq!(c.next_blink(), Some(500.));
    assert_eq!(c.frame_with(499., true, |_| true), Idle);
    assert_eq!(c.frame_with(1., true, |_| true), Submitted);
    assert!(!caret_visible(&mut c));
}

#[test]
fn a_camera_frame_between_two_flips_is_drawn_at_once_and_does_not_move_the_blink() {
    use lapis_host::{external, session};
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    let host = std::sync::Arc::new(session::WindowHostEndpoint::default());
    let _scope = session::enter(host.clone());
    let (_t, mut c) = empty_field(blinking());
    let wakes = std::sync::Arc::new(AtomicUsize::new(0));
    let seen = wakes.clone();
    host.set_wake(Some(std::sync::Arc::new(move || { seen.fetch_add(1, SeqCst); })));
    let slot = external::create();
    assert!(external::bind(&host, 1, Some(slot)));
    assert_eq!(c.frame_with(0., true, |_| true), Submitted);
    for i in 1..=5 {
        let before = wakes.load(SeqCst);
        assert!(external::submit(slot, 1, 1, |p| p.copy_from_slice(&[0, 255, 0, 255])));
        assert_eq!(wakes.load(SeqCst), before + 1, "the sleeping window is woken");
        assert_eq!(c.frame_with(33., true, |_| true), Submitted);
        assert_eq!(c.next_blink(), Some(500. - 33. * i as f64));
        assert_eq!(c.frame_with(0., true, |_| true), Idle);
    }
    external::release(slot);
}
