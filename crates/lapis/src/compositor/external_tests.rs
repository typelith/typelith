//! A camera's frames in a node: they fill it, cropped to its shape, and the compositor draws again when one comes.
use super::*;
use crate::backend::FrameOutcome::{Idle, Submitted};
use crate::transport::{Config, Transaction, Transport};
use lapis_host::{external, session};
use std::cell::Cell;
use std::sync::Arc;

const GREEN: [u8; 4] = [0, 255, 0, 255];
const RED: [u8; 4] = [255, 0, 0, 255];
const BLUE: [u8; 4] = [0, 0, 255, 255];

fn bands(width: usize, colors: [[u8; 4]; 3]) -> impl FnOnce(&mut [u8]) {
    move |p| {
        for (i, pixel) in p.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            *pixel = colors[[0, 1, 1, 2][i % width / (width / 4)]];
        }
    }
}

pub(super) fn scene(boxes: &[(f32, f32)]) -> (Transport, Comp) {
    let mut t = Transport::new(Config { width: 40, height: 40, max_slots: 16, ..Config::default() }).unwrap();
    let mut c = Comp::new(t.side(), Box::new(Backend::cpu(40, 40)));
    let mut tx = Transaction::new();
    for (id, &(x, w)) in (1..).zip(boxes) {
        tx.create(id).unwrap();
        if id != 1 { tx.insert(id, 1, 0).unwrap(); }
        tx.set_box(id, BoxRec { x, w, h: 40., opacity: 1., ..Default::default() }).unwrap();
    }
    tx.set_root(1).unwrap();
    t.commit(&mut tx).unwrap();
    c.frame(16.);
    (t, c)
}

fn pixel(c: &mut Comp, x: usize, y: usize) -> [u8; 4] {
    c.backend.read_back()[y * 40 + x].to_le_bytes()
}

#[test]
fn a_node_shows_the_latest_frame_of_its_slot() {
    let host = Arc::new(session::WindowHostEndpoint::default());
    let _entered = session::enter(host.clone());
    let (_t, mut c) = scene(&[(10., 20.)]);
    let slot = external::create();
    assert!(external::bind(&host, 1, Some(slot)));
    c.frame(16.);
    let empty = pixel(&mut c, 20, 20);

    // Twice as wide as the node's shape allows: red | green | blue, of which the middle stays.
    c.dirty = false;
    assert!(external::submit(slot, 40, 40, bands(40, [RED, GREEN, BLUE])));
    assert!(matches!(c.frame_with(16., true, |_| true), crate::backend::FrameOutcome::Submitted));
    for (x, y) in [(11, 1), (20, 20), (28, 38)] {
        assert_eq!(pixel(&mut c, x, y), GREEN, "{x}, {y}");
    }
    assert_eq!(pixel(&mut c, 5, 20), empty, "outside the node");

    assert!(matches!(c.frame_with(16., true, |_| true), crate::backend::FrameOutcome::Idle), "no new frame");
    assert!(external::submit(slot, 40, 40, bands(40, [RED, BLUE, GREEN])));
    c.frame_with(16., true, |_| true);
    assert_eq!(pixel(&mut c, 20, 20), BLUE);

    external::release(slot);
    c.frame_with(16., true, |_| true);
    assert_eq!(pixel(&mut c, 20, 20), empty, "the camera is closed");
}

/// Metal keeps its pictures itself and only reports that a slot has a new one.
#[test]
fn a_picture_kept_elsewhere_is_drawn_once_when_it_changes() {
    let host = Arc::new(session::WindowHostEndpoint::default());
    let _entered = session::enter(host.clone());
    let (_t, mut c) = scene(&[(10., 20.)]);
    let slot = external::create();
    assert!(external::bind(&host, 1, Some(slot)));
    c.frame(16.);
    for _ in 0..3 {
        assert_eq!(c.frame_with(16., true, |_| true), Idle);
        assert!(external::changed(slot));
        assert_eq!(c.frame_with(16., true, |_| true), Submitted);
    }
    external::release(slot);
    assert_eq!(c.frame_with(16., true, |_| true), Submitted, "the released picture goes");
    assert_eq!(c.frame_with(16., true, |_| true), Idle);
}

#[test]
fn moving_a_still_picture_redraws_both_nodes_once() {
    let host = Arc::new(session::WindowHostEndpoint::default());
    let _entered = session::enter(host.clone());
    let (_t, mut c) = scene(&[(0., 40.), (0., 20.), (20., 20.)]);
    let empty = pixel(&mut c, 10, 20);
    assert_ne!(empty, GREEN);
    let slot = external::create();
    assert!(external::bind(&host, 2, Some(slot)));
    assert!(external::submit(slot, 40, 40, bands(40, [GREEN; 3])));
    assert_eq!(c.frame_with(16., true, |_| true), Submitted);
    assert_eq!(pixel(&mut c, 10, 20), GREEN);
    assert_eq!(pixel(&mut c, 30, 20), empty);

    assert!(external::bind(&host, 2, None));
    assert!(external::bind(&host, 3, Some(slot)));
    assert_eq!(c.frame_with(16., true, |_| true), Submitted);
    assert_eq!(pixel(&mut c, 10, 20), empty);
    assert_eq!(pixel(&mut c, 30, 20), GREEN);
    assert!(external::bind(&host, 3, Some(slot)));
    assert_eq!(c.frame_with(16., true, |_| true), Idle);
    external::release(slot);
}

thread_local! {
    static RESIZE: Cell<Option<u32>> = const { Cell::new(None) };
}

pub(super) fn before_upload() {
    if let Some(slot) = RESIZE.take() {
        assert!(external::submit(slot, 80, 40, bands(80, [RED, GREEN, BLUE])));
    }
}

#[test]
fn crop_and_upload_use_the_same_camera_frame() {
    let host = Arc::new(session::WindowHostEndpoint::default());
    let _entered = session::enter(host.clone());
    let (_t, mut c) = scene(&[(0., 40.)]);
    let slot = external::create();
    assert!(external::bind(&host, 1, Some(slot)));
    assert!(external::submit(slot, 40, 40, bands(40, [GREEN; 3])));
    let first = slots::external_revision();
    let picture = Arc::downgrade(&external::latest(slot).unwrap());
    RESIZE.set(Some(slot));
    let check_green = |c: &mut Comp| {
        assert_eq!(c.frame_with(16., true, |_| true), Submitted);
        for y in 1..39 {
            for x in 1..39 {
                assert_eq!(pixel(c, x, y), GREEN, "{x}, {y}");
            }
        }
    };
    check_green(&mut c);
    assert_eq!(c.external, first);
    assert!(picture.upgrade().is_none());
    let second = slots::external_revision();
    assert_ne!(second, first);
    check_green(&mut c);
    assert_eq!(c.external, second);
    assert_eq!(Arc::strong_count(&external::latest(slot).unwrap()), 2);
    assert_eq!(c.frame_with(16., true, |_| true), Idle);
    external::release(slot);
}
