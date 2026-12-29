//! Main → T0. Only the endpoint owner touches its cursor. No lock is shared
//! between endpoints. Control grows in segments on stalls (never drops).
//! A new contact publishes its own bounded move history once, so even a slot
//! reused before the next frame cannot evict its predecessor's samples.
use crossbeam_queue::{ArrayQueue, SegQueue};
use std::sync::{atomic::{AtomicU64, Ordering}, Arc};
use parking_lot::Mutex;

#[derive(Clone, Copy, Debug, Default)]
#[repr(C)]
pub struct LithPointerSample {
    pub surface_epoch: u64,
    pub input_seq: u64,
    pub timestamp_ns: u64,
    pub pointer_id: u32,
    pub press_seq: u32,
    pub x_pt: f32,
    pub y_pt: f32,
    pub pressure: f32,
    pub radius_pt: f32,
    pub buttons: u32,
    pub modifiers: u32,
    pub phase: u16,
    pub device: u8,
    pub flags: u8,
    pub reserved: u32,
}
/// `LithPointerSample::device` (pointer.h): mouse, direct touch, stylus, indirect pointer.
pub const DEVICE_MOUSE: u8 = 0;
pub const DEVICE_DIRECT: u8 = 1;
pub const DEVICE_STYLUS: u8 = 2;
pub const DEVICE_INDIRECT: u8 = 3;

impl LithPointerSample {
    pub fn is_primary(&self) -> bool {
        self.flags & 1 != 0
    }
}
const _: () = {
    assert!(std::mem::size_of::<LithPointerSample>() == 64);
    assert!(std::mem::offset_of!(LithPointerSample, pointer_id) == 24);
    assert!(std::mem::offset_of!(LithPointerSample, x_pt) == 32);
    assert!(std::mem::offset_of!(LithPointerSample, phase) == 56);
};

/// One sample of a trackpad gesture stream (`lith_platform_gesture`), in the same ordered queue as pointers and
/// wheels. Magnify and rotate are independent streams (AppKit sends both during one pinch).
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[repr(C)]
pub struct LithPlatformGesture {
    /// 1 magnify, 2 rotate
    pub kind: u8,
    /// 1 begin, 2 update, 3 end, 4 cancel
    pub phase: u8,
    pub reserved: u16,
    pub modifiers: u32,
    pub x_pt: f32,
    pub y_pt: f32,
    /// Magnify: the linear step m (scale *= 1 + m). Rotate: clockwise degrees.
    pub delta: f32,
    pub reserved2: u32,
    pub timestamp_ns: u64,
}
const _: () = assert!(std::mem::size_of::<LithPlatformGesture>() == 32);
/// `LithPlatformGesture::kind` / `phase` (pointer.h).
pub const GESTURE_MAGNIFY: u8 = 1;
pub const GESTURE_ROTATE: u8 = 2;
pub const GESTURE_BEGIN: u8 = 1;
pub const GESTURE_UPDATE: u8 = 2;
pub const GESTURE_END: u8 = 3;
pub const GESTURE_CANCEL: u8 = 4;

/// Touch and stylus contacts: 16 slots, `pointer_id = generation << 4 | slot` (ios.m's model), so a slot reused before T0
/// drains keeps a distinct id. The hosts that get contacts by the system's ids (Android, Wayland) share it.
#[cfg(any(target_os = "linux", target_os = "android", test))]
#[derive(Default)]
pub(crate) struct Touches {
    slots: [Option<i32>; 16],
    last: [LithPointerSample; 16],
    press: u32,
}

#[cfg(any(target_os = "linux", target_os = "android", test))]
impl Touches {
    fn slot(&self, id: i32) -> Option<usize> {
        self.slots.iter().position(|s| *s == Some(id))
    }
    fn begin(&mut self, id: i32, device: u8) -> Option<usize> {
        if self.slot(id).is_some() {
            return None; // a repeated DOWN for a live contact
        }
        let primary = self.slots.iter().all(Option::is_none);
        let i = (0..16).find(|&i| self.slots[i].is_none() && (self.last[i].pointer_id >> 4) < 0x0fff_ffff)?;
        let generation = (self.last[i].pointer_id >> 4) + 1;
        self.press = self.press.wrapping_add(1).max(1);
        self.slots[i] = Some(id);
        self.last[i] = LithPointerSample {
            pointer_id: (generation << 4) | i as u32,
            press_seq: self.press,
            device,
            flags: u8::from(primary),
            ..Default::default()
        };
        Some(i)
    }
    /// The last sample of a contact that is down.
    #[cfg(any(target_os = "android", test))]
    pub(crate) fn last(&self, id: i32) -> Option<&LithPointerSample> {
        self.slot(id).map(|i| &self.last[i])
    }
    /// The sample of the system's contact `id` in phase `kind` (`IN_*`); `set` writes what the event says. None for a
    /// contact that is not down, and for a second DOWN of one that is.
    pub(crate) fn sample(&mut self, id: i32, kind: u32, device: u8, set: impl FnOnce(&mut LithPointerSample)) -> Option<LithPointerSample> {
        let i = if kind == crate::IN_DOWN { self.begin(id, device) } else { self.slot(id) }?;
        let p = &mut self.last[i];
        set(p);
        p.buttons = u32::from(kind == crate::IN_DOWN || kind == crate::IN_MOVE);
        p.phase = kind as u16;
        let p = *p;
        if kind == crate::IN_UP || kind == crate::IN_CANCEL {
            self.slots[i] = None;
        }
        Some(p)
    }
    /// Ends every live contact as cancelled.
    pub(crate) fn cancel_all(&mut self, time_ns: u64) -> Vec<LithPointerSample> {
        let ids: Vec<i32> = self.slots.iter().flatten().copied().collect();
        ids.into_iter()
            .filter_map(|id| self.sample(id, crate::IN_CANCEL, 0, |p| p.timestamp_ns = p.timestamp_ns.max(time_ns)))
            .collect()
    }
}

#[derive(Debug, Copy, Clone)]
pub struct Wheel {
    pub x: f64,
    pub y: f64,
    pub phase: u32,
    pub precise: bool,
}

#[derive(Debug, Default)]
pub struct Input {
    pub kind: u32,
    pub id: u64,
    pub seq: u32,
    pub a: f64,
    pub b: f64,
    pub pointer: Option<LithPointerSample>,
    pub wheel: Option<Wheel>,
    pub gesture: Option<LithPlatformGesture>,
    pub input_seq: u64,
}

type History = Arc<ArrayQueue<Input>>;
enum Control {
    Boundary(Input),
    History(History),
}
#[derive(Default)]
struct Render {
    histories: Vec<History>,
    pending: Vec<Input>,
}

#[derive(Default)]
pub(crate) struct Inputs {
    back_buttons: AtomicU64,
    /// What the press of each physical key that went down read.
    pressed: Mutex<std::collections::HashMap<u32, u64>>,
    main: Mutex<[Option<(u64, History)>; 16]>,
    control: SegQueue<Control>,
    published: AtomicU64,
    render: Mutex<Render>,
}
impl Inputs {
    /// The keyboard went elsewhere, and the releases of the keys that are down with it: the app hears them now.
    /// True if there were any.
    pub(crate) fn release_pressed(&self) -> bool {
        let held = std::mem::take(&mut *self.pressed.lock());
        let any = !held.is_empty();
        for (code, id) in held {
            self.push_inner(Input { kind: crate::IN_KEYUP, id, seq: crate::keys::KEY_LET_GO, b: dom_code(code), ..Input::default() });
        }
        any
    }
    pub(crate) fn push(&self, e: Input) {
        self.push_inner(e);
        crate::session::current().wake();
    }
    pub(crate) fn push_inner(&self, mut e: Input) {
        let mut main = self.main.lock();
        let seq = self.published.load(Ordering::Relaxed) + 1;
        e.input_seq = seq;
        #[cfg(all(feature = "os-tester", target_os = "macos"))]
        crate::os_tester::record_input(&e);
        if let Some(p) = &mut e.pointer {
            p.input_seq = seq;
        }
        let slot = &mut main[(e.id & 15) as usize];
        if e.kind == 16 {
            if slot.as_ref().is_none_or(|(id, _)| *id != e.id) {
                let history = Arc::new(ArrayQueue::new(20));
                self.control.push(Control::History(history.clone()));
                *slot = Some((e.id, history));
            }
            // force_push transfers ownership of the oldest sample before
            // reuse. Neither endpoint mutates a published record.
            slot.as_ref().unwrap().1.force_push(e);
        } else {
            if matches!(e.kind, 17 | 18 | 23) {
                *slot = None;
            }
            self.control.push(Control::Boundary(e));
        }
        self.published.store(seq, Ordering::Release);
    }

    fn drain(&self) -> Vec<Input> {
        let mut render = self.render.lock();
        // Take a finite cut. Even if Main races the drain, no Move can
        // overtake an earlier Down or an earlier sample of a sibling.
        let cut = self.published.load(Ordering::Acquire);
        let mut events = std::mem::take(&mut render.pending);
        for _ in 0..self.control.len() {
            match self.control.pop() {
                Some(Control::Boundary(e)) => events.push(e),
                Some(Control::History(h)) => render.histories.push(h),
                None => break,
            }
        }
        render.histories.retain_mut(|h| {
            // A retired stream has no producer. Check ownership *before*
            // reading its remaining length so the last Move cannot be lost.
            let live = Arc::get_mut(h).is_none();
            for _ in 0..h.len() {
                if let Some(e) = h.pop() {
                    events.push(e);
                }
            }
            live
        });
        events.sort_unstable_by_key(|e| e.input_seq);
        let next = events.partition_point(|e| e.input_seq <= cut);
        if next < events.len() {
            render.pending = events.split_off(next);
        }
        events
    }
}

/// Presses, releases and the request to close stay in order with keys that wait (`edit_route::Router`); moves and wheels never wait.
fn send(e: Input) {
    let e = if matches!(e.kind, crate::IN_DOWN | crate::IN_UP | crate::IN_CANCEL | crate::IN_CLOSE) { crate::text_edit::order_pointer(e) } else { Some(e) };
    if let Some(e) = e {
        crate::session::current().push_input(e);
    }
}

#[no_mangle]
pub extern "C" fn lith_platform_pointer(mut p: LithPointerSample) {
    let session = crate::session::current();
    p.surface_epoch = session.id;
    send(Input {
        kind: p.phase.into(),
        id: p.pointer_id.into(),
        seq: p.modifiers,
        a: p.x_pt.into(),
        b: p.y_pt.into(),
        pointer: Some(p),
        ..Default::default()
    });
}

#[no_mangle]
pub(crate) extern "C" fn lith_platform_wheel(
    x: f64,
    y: f64,
    a: f64,
    b: f64,
    phase: u32,
    precise: u32,
    seq: u32,
) {
    crate::session::current().push_input(Input {
        kind: 19,
        seq,
        a,
        b,
        wheel: Some(Wheel {
            x,
            y,
            phase,
            precise: precise != 0,
        }),
        ..Default::default()
    });
}

/// The input kind of a trackpad gesture sample (16..=23 are pointer / key kinds, 24..=28 the back gesture).
pub const IN_GESTURE: u32 = 30;

/// A trackpad magnify / rotate sample (macOS magnifyWithEvent: / rotateWithEvent:, Wayland pointer gestures).
/// SAFETY: `g` points to one valid `LithPlatformGesture` for the duration of the call (NULL is ignored).
#[no_mangle]
pub unsafe extern "C" fn lith_platform_gesture(g: *const LithPlatformGesture) {
    if let Some(g) = unsafe { g.as_ref() } {
        push_gesture(*g);
    }
}
pub fn push_gesture(g: LithPlatformGesture) {
    crate::session::current().push_input(Input {
        kind: IN_GESTURE,
        seq: g.modifiers,
        a: g.x_pt.into(),
        b: g.y_pt.into(),
        gesture: Some(g),
        ..Default::default()
    });
}

#[no_mangle]
extern "C" fn lith_platform_input(kind: u32, id: u64, seq: u32, a: f64, b: f64) {
    push_input(kind, id, seq, a, b)
}
/// What TS knows physical key `code` by: 1 + its place in `domCodes`, 0 for one the DOM does not name. `code` is the platform's number:
/// the XKB key code on Linux, the scan code on Windows, the key code on Android, and the key code + 1 on macOS.
fn dom_code(code: u32) -> f64 {
    let column = if cfg!(windows) { 1 } else if cfg!(target_os = "macos") { 2 } else if cfg!(target_os = "android") { 3 } else { 0 };
    let number = i64::from(code) - [8, 0, 1, 0][column];
    crate::key_codes::CODES.iter().position(|row| i64::from(row[column]) == number).map_or(0., |i| (i + 1) as f64)
}
pub fn push_input(kind: u32, mut id: u64, seq: u32, a: f64, mut b: f64) {
    let session = crate::session::current();
    // A key's `b` is its physical key (0: not known), and TS gets its DOM code. Its release says what its press said: the modifier that chose the
    // character may have gone up in between, and the app would hear the release of another key and hold this one for good.
    // A repeat that reads differently is another key going down: the one before is let go first.
    if matches!(kind, crate::IN_KEYDOWN | crate::IN_KEYUP) && b != 0. {
        let (code, mut pressed) = (b as u32, session.input.pressed.lock());
        b = dom_code(code);
        if kind == crate::IN_KEYUP {
            id = pressed.remove(&code).unwrap_or(id);
        } else if seq & crate::keys::KEY_DEFAULT_ONLY == 0 {
            // (a default action that TS was asked about runs a press that is already noted)
            if let Some(old) = pressed.insert(code, id).filter(|old| *old != id) {
                drop(pressed);
                let seq = seq & (crate::keys::SHIFT | crate::keys::CONTROL | crate::keys::ALT | crate::keys::META);
                send(Input { kind: crate::IN_KEYUP, id: old, seq, b, ..Input::default() });
            }
        }
    }
    if matches!(id, 3 | 4) {
        let bit = 1 << id;
        if kind == 17 && crate::back::send(crate::back::BackEvent::Invoke, false) {
            session.input.back_buttons.fetch_or(bit, Ordering::Relaxed);
            return;
        }
        if kind == 18 && session.input.back_buttons.fetch_and(!bit, Ordering::Relaxed) & bit != 0 { return; }
    }
    send(Input {
        kind,
        id,
        seq,
        a,
        b,
        ..Default::default()
    });
}
/// The buttons of the mouse that are down (bit n: DOM button n), for the hosts that can lose a release: a window that no longer
/// gets the mouse, or a stream the system cancels.
#[cfg(any(windows, target_os = "android", test))]
#[derive(Default)]
pub(crate) struct MouseButtons {
    down: u32,
    at: (f64, f64),
}
#[cfg(any(windows, target_os = "android", test))]
impl MouseButtons {
    pub(crate) fn moved(&mut self, x: f64, y: f64) {
        self.at = (x, y);
    }
    /// False: a release nobody waits for, because the press was cancelled.
    pub(crate) fn change(&mut self, button: u32, down: bool) -> bool {
        let was = self.down & 1 << button != 0;
        self.down = self.down & !(1 << button) | u32::from(down) << button;
        down || was
    }
    /// Ends every press as (kind, button, x, y): the primary one as cancelled, since its release would be a click. The others make no
    /// click, and the UI cancels only the primary one.
    pub(crate) fn cancel(&mut self) -> Vec<(u32, u64, f64, f64)> {
        let (down, (x, y)) = (std::mem::take(&mut self.down), self.at);
        (0..5).filter(|b| down & 1 << b != 0).map(|b| (if b == 0 { crate::IN_CANCEL } else { crate::IN_UP }, b, x, y)).collect()
    }
}

pub fn drain_inputs() -> Vec<Input> {
    crate::session::current().input.drain()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lost_mouse_ends_each_press_once() {
        use crate::{IN_CANCEL, IN_UP};
        let mut m = MouseButtons::default();
        m.moved(3., 4.);
        assert!(m.cancel().is_empty(), "nothing is down");
        assert!(m.change(0, true) && m.change(2, true) && m.change(1, true) && m.change(1, false));
        assert_eq!(m.cancel(), [(IN_CANCEL, 0, 3., 4.), (IN_UP, 2, 3., 4.)]);
        assert!(m.cancel().is_empty());
        assert!(!m.change(0, false), "the release that comes later belongs to no press");
        assert!(m.change(0, true) && m.change(0, false));
    }

    #[test]
    fn a_flood_keeps_each_request_to_close() {
        for i in 0..5000 {
            push_input(16, 0, 0, i as f64, 0.);
            push_input(crate::IN_KEYDOWN, 97, 0, 0., 0.);
        }
        push_input(crate::IN_CLOSE, 0, 0, 0., 0.);
        push_input(crate::IN_CLOSE, 0, 0, 0., 0.);
        let last: Vec<u32> = drain_inputs().iter().rev().take(3).map(|e| e.kind).collect();
        assert_eq!(last, [crate::IN_CLOSE, crate::IN_CLOSE, crate::IN_KEYDOWN]);
    }

    /// Shift+1 reads '!'; with Shift let go first the 1 key's release reads '1' on every platform.
    #[test]
    fn a_release_says_what_its_press_said() {
        drain_inputs();
        let (bang, one) = ('!' as u64, '1' as u64);
        push_input(crate::IN_KEYDOWN, bang, 0, 0., 10.);
        push_input(crate::IN_KEYUP, one, 0, 0., 10.);
        // the press is used up, and a key that is not known keeps what it reads
        push_input(crate::IN_KEYUP, one, 0, 0., 10.);
        push_input(crate::IN_KEYUP, one, 0, 0., 0.);
        let seen: Vec<_> = drain_inputs().iter().map(|e| (e.id, e.b)).collect();
        // TS gets 1 + the place in `domCodes` of the key with this number: on Linux XKB key code 10, the 1 key, is the 27th.
        let digit1 = if cfg!(windows) { 35. } else if cfg!(target_os = "macos") { 22. } else if cfg!(target_os = "android") { 29. } else { 27. };
        assert_eq!(seen, [(bang, digit1), (bang, digit1), (one, digit1), (one, 0.)]);
    }

    #[test]
    fn a_repeat_that_reads_differently_lets_the_key_before_go() {
        drain_inputs();
        let (bang, one) = ('!' as u64, '1' as u64);
        // Shift+1 held, Shift let go: the system's repeats read '1'
        for (kind, id) in [(crate::IN_KEYDOWN, bang), (crate::IN_KEYDOWN, one), (crate::IN_KEYDOWN, one), (crate::IN_KEYUP, one)] {
            push_input(kind, id, 0, 0., 11.);
        }
        let seen: Vec<_> = drain_inputs().iter().map(|e| (e.kind, e.id)).collect();
        let (down, up) = (crate::IN_KEYDOWN, crate::IN_KEYUP);
        assert_eq!(seen, [(down, bang), (up, bang), (down, one), (down, one), (up, one)]);
    }

    /// The release of a key held while the window loses the keyboard goes elsewhere.
    #[test]
    fn a_window_that_loses_the_keyboard_lets_go_of_what_was_down() {
        drain_inputs();
        let session = crate::session::current();
        session.set_window_key(true);
        push_input(crate::IN_KEYDOWN, '!' as u64, 0, 0., 12.);
        session.set_window_key(false);
        let seen: Vec<_> = drain_inputs().iter().map(|e| (e.kind, e.id, e.seq)).collect();
        assert_eq!(seen, [(crate::IN_KEYDOWN, '!' as u64, 0), (crate::IN_KEYUP, '!' as u64, crate::keys::KEY_LET_GO)]);
        session.set_window_key(true);
        push_input(crate::IN_KEYUP, '1' as u64, 0, 0., 12.);
        assert_eq!(drain_inputs().last().map(|e| e.id), Some('1' as u64));
    }

    #[test]
    fn move_flood_preserves_history_and_ordered_terminals() {
        push_input(17, 16, 0, 0., 0.);
        push_input(17, 17, 0, 0., 0.);
        for n in 0..1000 {
            push_input(16, 16, 0, n as f64, 0.);
            push_input(16, 17, 0, n as f64, 0.);
        }
        push_input(23, 16, 0, 999., 0.);
        push_input(20, 13, 0, 0., 0.);
        push_input(18, 17, 0, 999., 0.);
        let events = drain_inputs();
        assert_eq!(events.len(), 45);
        assert_eq!(events[2].a, 980.);
        assert_eq!(events[41].a, 999.);
        assert_eq!(
            events
                .iter()
                .filter(|e| e.kind != 16)
                .map(|e| (e.kind, e.id))
                .collect::<Vec<_>>(),
            [(17, 16), (17, 17), (23, 16), (20, 13), (18, 17)]
        );
    }

    #[test]
    fn recycled_slots_have_distinct_histories_and_stamps() {
        for generation in 1..=2 {
            for phase in [17, 16, 23] {
                lith_platform_pointer(LithPointerSample {
                    phase,
                    pointer_id: generation << 4,
                    press_seq: generation,
                    flags: 1,
                    device: 1,
                    timestamp_ns: 123,
                    ..Default::default()
                });
            }
        }
        lith_platform_wheel(3., 4., 0., 0., 6, 1, 8);
        let rotate = LithPlatformGesture { kind: 2, phase: 2, modifiers: 4, x_pt: 5., y_pt: 6., delta: 15., ..Default::default() };
        unsafe { lith_platform_gesture(&rotate) };
        let events = drain_inputs();
        assert_eq!(events.len(), 8);
        assert_eq!((events[7].kind, events[7].gesture, events[7].seq), (IN_GESTURE, Some(rotate), 4), "gestures keep their place in the queue");
        for (n, e) in events[..6].iter().enumerate() {
            let p = e.pointer.unwrap();
            assert_eq!(p.surface_epoch, crate::session::current().id);
            assert_eq!(p.input_seq, n as u64 + 1);
            assert_eq!(p.pointer_id, ((n / 3 + 1) << 4) as u32);
            assert!(p.is_primary());
        }
        let wheel = events[6].wheel.unwrap();
        assert_eq!(
            (wheel.x, wheel.y, wheel.phase, wheel.precise),
            (3., 4., 6, true)
        );
        assert_eq!(events[6].seq, 8);
        assert_eq!(events[6].b, 0.);
    }

    #[test]
    fn concurrent_drains_never_reorder_boundaries_or_last_move() {
        let q = Inputs::default();
        let mut events = Vec::new();
        std::thread::scope(|s| {
            let main = s.spawn(|| {
                for id in 1..=1000 {
                    for kind in [17, 16, 16, 18] {
                        q.push(Input {
                            kind,
                            id,
                            ..Default::default()
                        });
                    }
                }
            });
            while !main.is_finished() {
                events.extend(q.drain());
                std::thread::yield_now();
            }
            main.join().unwrap();
        });
        events.extend(q.drain());
        assert_eq!(events.len(), 4000);
        for (i, e) in events.iter().enumerate() {
            assert_eq!(e.input_seq, i as u64 + 1);
        }
    }
}
