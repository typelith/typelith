//! Pictures from outside the interface (a camera) that a node shows: a producer puts its latest frame into a slot, the render worker draws it
//! in the nodes bound to the slot. (On Apple systems the pictures are Metal textures in native/external_texture.m, which reports each new one here.)
use crate::session::WindowHostEndpoint;
use parking_lot::Mutex;
use std::collections::BTreeMap;
use std::sync::{Arc, Weak};

#[cfg(target_os = "linux")]
pub mod av;
#[cfg(target_os = "macos")]
pub mod camera;
#[cfg(target_os = "macos")]
pub(crate) type Attach = Box<dyn FnOnce(*mut std::ffi::c_void) -> u32 + Send>;
#[cfg(target_os = "linux")]
pub mod pulse;
#[cfg(any(test, target_os = "android", target_os = "linux"))]
pub mod yuv;

pub struct Frame {
    pub width: u32,
    pub height: u32,
    /// Opaque RGBA, row by row
    pub rgba: Vec<u8>,
    /// Differs between any two frames of the process
    pub revision: u64,
}
#[derive(Default)]
struct Slot {
    #[cfg(target_os = "macos")]
    attach: Option<Attach>,
    /// Of the newest picture, 0 before the first one
    revision: u64,
    latest: Option<Arc<Frame>>,
    /// The memory of a frame nobody draws any more
    spare: Vec<u8>,
    sessions: Vec<Weak<WindowHostEndpoint>>,
}
struct Slots {
    next: u32,
    revision: u64,
    slots: BTreeMap<u32, Slot>,
}
static SLOTS: Mutex<Slots> = Mutex::new(Slots { next: 1, revision: 0, slots: BTreeMap::new() });

/// A new slot, never 0. Its nodes stay empty until the first frame.
pub fn create() -> u32 {
    let mut s = SLOTS.lock();
    let id = s.next;
    s.next += 1;
    s.slots.insert(id, Slot::default());
    id
}
pub fn release(slot: u32) {
    repaint(remove(slot));
}
fn remove(slot: u32) -> Vec<Weak<WindowHostEndpoint>> {
    let old = SLOTS.lock().slots.remove(&slot);
    old.map(|s| s.sessions).unwrap_or_default()
}
fn repaint(sessions: Vec<Weak<WindowHostEndpoint>>) {
    sessions.iter().filter_map(Weak::upgrade).for_each(|s| s.repaint());
}

/// The producer's next frame; `fill` writes all of its pixels. False once the slot is released.
pub fn submit(slot: u32, width: u32, height: u32, fill: impl FnOnce(&mut [u8])) -> bool {
    let mut rgba = match SLOTS.lock().slots.get_mut(&slot) {
        Some(s) => std::mem::take(&mut s.spare),
        None => return false,
    };
    rgba.resize(width as usize * height as usize * 4, 0);
    fill(&mut rgba);
    update(slot, |s| {
        let old = s.latest.replace(Arc::new(Frame { width, height, rgba, revision: s.revision }));
        s.spare = old.and_then(Arc::into_inner).map(|f| f.rgba).unwrap_or_default();
    })
}
/// The slot has a new picture that is kept elsewhere (a Metal texture). False once the slot is released.
pub fn changed(slot: u32) -> bool {
    update(slot, |_| {})
}
fn update(slot: u32, set: impl FnOnce(&mut Slot)) -> bool {
    let mut guard = SLOTS.lock();
    let all = &mut *guard;
    let Some(s) = all.slots.get_mut(&slot) else { return false };
    all.revision += 1;
    s.revision = all.revision;
    set(s);
    s.sessions.retain(|w| w.strong_count() > 0);
    let sessions = s.sessions.clone();
    drop(guard);
    repaint(sessions);
    true
}
/// Bindings can change after the first submit, including when a node is removed.
pub fn visible(slot: u32) -> bool {
    let Some(sessions) = SLOTS.lock().slots.get(&slot).map(|s| s.sessions.clone()) else { return false };
    sessions.iter().filter_map(Weak::upgrade).any(|s| s.slots.snapshot().external().any(|id| id == slot))
}
pub fn latest(slot: u32) -> Option<Arc<Frame>> {
    SLOTS.lock().slots.get(&slot)?.latest.clone()
}

/// Differs between any two pictures of a slot. None before the first one and after the release.
pub fn revision(slot: u32) -> Option<u64> {
    SLOTS.lock().slots.get(&slot).map(|s| s.revision).filter(|&r| r != 0)
}

#[cfg(target_vendor = "apple")]
mod apple {
    //! For native/external_texture.m.
    #[no_mangle]
    extern "C" fn lith_external_create() -> u32 {
        super::create()
    }
    #[no_mangle]
    extern "C" fn lith_external_changed(slot: u32) {
        super::changed(slot);
    }
    /// `shown`: the surface still exists, so its windows draw without the picture.
    #[no_mangle]
    extern "C" fn lith_external_release(slot: u32, shown: bool) {
        let sessions = super::remove(slot);
        if shown { super::repaint(sessions); }
    }
}

/// Shows `slot` in a node of the session; None shows nothing again. False for a node that shows a platform view.
pub fn bind(session: &Arc<WindowHostEndpoint>, node: u64, slot: Option<u32>) -> bool {
    // A producer can start before there is a surface. Only the first bind knows
    // which layer must own its Metal textures. Creating them takes the slot lock again.
    #[cfg(target_os = "macos")]
    let slot = {
        let attach = slot.and_then(|id| {
            let mut all = SLOTS.lock();
            let make = all.slots.get_mut(&id)?.attach.take()?;
            all.slots.remove(&id);
            Some(make)
        });
        if let Some(make) = attach {
            let real = crate::apple_window::attach(session, make);
            if real == 0 { return false; }
            Some(real)
        } else { slot }
    };
    let mut all = SLOTS.lock();
    let old = session.slots.snapshot().get(node);
    if !session.slots.bind_external(node, slot) {
        return false;
    }
    let same = |w: &Weak<WindowHostEndpoint>| std::ptr::eq(w.as_ptr(), Arc::as_ptr(session));
    if let Some(crate::platform_view::Binding::External(id)) = old {
        if let Some(s) = all.slots.get_mut(&id) {
            s.sessions.retain(|w| !same(w) || session.slots.snapshot().external().any(|slot| slot == id));
        }
    }
    if let Some(s) = all.slots.get_mut(&slot.unwrap_or(0)) {
        if !s.sessions.iter().any(same) {
            s.sessions.push(Arc::downgrade(session));
        }
    }
    drop(all);
    session.repaint();
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn window() -> (Arc<WindowHostEndpoint>, Arc<AtomicUsize>) {
        let session = Arc::new(WindowHostEndpoint::default());
        let painted = Arc::new(AtomicUsize::new(0));
        let seen = painted.clone();
        session.set_wake(Some(Arc::new(move || {
            seen.fetch_add(1, Ordering::SeqCst);
        })));
        (session, painted)
    }

    #[test]
    fn frames_reach_only_sessions_still_showing_the_slot() {
        let (a, first) = window();
        let (b, second) = window();
        let (slot, other) = (create(), create());
        let frame = |id| {
            first.store(0, Ordering::SeqCst);
            second.store(0, Ordering::SeqCst);
            assert!(submit(id, 1, 1, |p| p.fill(1)));
            (first.load(Ordering::SeqCst), second.load(Ordering::SeqCst))
        };
        assert!(bind(&a, 7, Some(slot)));
        assert!(bind(&a, 8, Some(slot)));
        assert!(bind(&b, 7, Some(slot)));
        assert!(bind(&a, 7, None));
        assert_eq!(frame(slot), (1, 1));
        assert!(bind(&a, 8, None));
        assert_eq!(frame(slot), (0, 1));
        assert!(bind(&a, 7, Some(slot)));
        assert!(bind(&a, 7, Some(other)));
        assert_eq!(frame(slot), (0, 1));
        assert_eq!(frame(other), (1, 0));
        release(slot);
        release(other);
    }

    #[test]
    fn a_picture_kept_elsewhere_wakes_the_sessions_showing_its_slot() {
        let (session, painted) = window();
        let (_other, unbound) = window();
        let slot = create();
        assert!(bind(&session, 7, Some(slot)));
        assert_eq!(revision(slot), None);
        painted.store(0, Ordering::SeqCst);
        assert!(changed(slot));
        let first = revision(slot);
        assert!(first.is_some());
        assert!(changed(slot));
        assert!(revision(slot) > first);
        assert_eq!((painted.load(Ordering::SeqCst), unbound.load(Ordering::SeqCst)), (2, 0));
        release(slot);
        assert_eq!((painted.load(Ordering::SeqCst), revision(slot)), (3, None));
        assert!(!changed(slot));
        assert_eq!(painted.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn frames_reach_the_bound_session_until_the_slot_is_released() {
        let (session, painted) = window();
        let slot = create();
        assert!(latest(slot).is_none());
        assert!(!visible(slot));
        assert!(bind(&session, 7, Some(slot)));
        assert!(visible(slot));
        assert!(submit(slot, 2, 1, |p| p.copy_from_slice(&[1, 2, 3, 255, 4, 5, 6, 255])));
        let first = latest(slot).unwrap();
        assert_eq!((first.width, first.height, &first.rgba[..]), (2, 1, &[1, 2, 3, 255, 4, 5, 6, 255][..]));
        // the first frame is still being drawn: the next one does not write into it
        assert!(submit(slot, 1, 1, |p| p.fill(9)));
        assert_eq!(first.rgba[0], 1);
        assert!(latest(slot).unwrap().revision > first.revision);
        assert_eq!(painted.load(Ordering::SeqCst), 3);
        assert!(!session.take_frame_request(), "a camera frame does not wake the UI thread");
        release(slot);
        assert!(latest(slot).is_none());
        assert!(!submit(slot, 1, 1, |_| panic!("released")));
        assert_eq!(painted.load(Ordering::SeqCst), 4);
        assert!(!visible(slot));
        let slot = create();
        assert!(bind(&session, 7, Some(slot)));
        assert!(bind(&session, 7, None));
        assert!(!visible(slot));
        release(slot);
    }
}
