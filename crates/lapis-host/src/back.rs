//! Main reads one coherent byte even while the UI worker changes stacks.
//! An accepted gesture owns its terminal event even if the binding changes.
use std::sync::atomic::{AtomicU8, Ordering};

#[derive(Default)]
pub struct BackBinding {
    // 0 delegates to the OS, 1 discrete, 2 horizontal interactive.
    state: AtomicU8,
    // Main is the only gesture producer. 0 idle, 1 left, 2 right.
    edge: AtomicU8,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum BackEvent {
    Begin,
    Progress(f64),
    Cancel,
    Commit,
    Invoke,
}

impl BackBinding {
    pub fn publish(&self, can_consume: bool, horizontal: bool) {
        let state = if can_consume { 1 + horizontal as u8 } else { 0 };
        if self.state.swap(state, Ordering::AcqRel) != state {
            #[cfg(target_os = "android")]
            crate::android::jni::notify_window();
        }
    }

    pub fn can_consume(&self) -> bool { self.state.load(Ordering::Acquire) != 0 }
    pub fn interactive(&self) -> bool { self.state.load(Ordering::Acquire) == 2 }

    fn accept(&self, event: BackEvent, right: bool) -> Option<(u32, u32, f64)> {
        use BackEvent::*;
        let edge = self.edge.load(Ordering::Relaxed);
        match event {
            Begin if edge == 0 && self.can_consume() => {
                self.edge.store(1 + right as u8, Ordering::Relaxed);
                Some((24, right as u32, 0.))
            }
            Progress(p) if edge != 0 && p.is_finite() =>
                Some((25, u32::from(edge - 1), p.clamp(0., 1.))),
            Cancel | Commit if edge != 0 => {
                self.edge.store(0, Ordering::Relaxed);
                Some((if event == Cancel { 26 } else { 27 }, u32::from(edge - 1), 0.))
            }
            Invoke if edge == 0 && self.can_consume() => Some((28, 0, 0.)),
            _ => None,
        }
    }
}

pub(crate) fn send(event: BackEvent, right: bool) -> bool {
    let Some((kind, edge, progress)) = crate::session::current().back.accept(event, right) else { return false };
    crate::input::push_input(kind, 0, edge, progress, 0.);
    true
}

// Android 34 and UIKit both send begin, samples, then one terminal.
// API 33 and legacy back presses have no begin.
#[no_mangle]
pub(crate) extern "C" fn lith_back(phase: i32, progress: f64, right: bool) -> bool {
    use BackEvent::*;
    let event = match phase {
        0 => return crate::session::current().back.interactive(),
        1 => Begin,
        2 => Progress(progress),
        3 => Cancel,
        4 => Commit,
        5 => Invoke,
        _ => return false,
    };
    send(event, right)
}

#[no_mangle]
pub(crate) extern "C" fn lith_back_key(key: u32, mods: u32) -> bool {
    ((key == crate::keys::K_LEFT && mods == crate::keys::ALT)
        || (key == b'[' as u32 && mods == crate::keys::META))
        && send(BackEvent::Invoke, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{input::{drain_inputs, push_input}, session};

    #[test]
    fn android_predictive_cancel_commit_and_legacy_delegate() {
        let _scope = session::enter(Default::default());
        let back = &session::current().back;
        assert!(!lith_back(5, 0., false));
        back.publish(true, false);
        assert!(lith_back(5, 0., false));
        assert!(lith_back(1, 0., true));
        assert!(!lith_back(1, 0., false));
        assert!(!lith_back(2, f64::NAN, false));
        assert!(lith_back(2, 1.5, false));
        assert!(lith_back(3, 0., false));
        assert!(!lith_back(4, 0., false));
        assert!(lith_back(1, 0., false));
        assert!(lith_back(4, 0., false));
        assert_eq!(drain_inputs().iter().map(|e| (e.kind,e.seq,e.a)).collect::<Vec<_>>(),
            [(28,0,0.),(24,1,0.),(25,1,1.),(26,1,0.),(24,0,0.),(27,0,0.)]);
    }

    #[test]
    fn ios_edge_is_surface_local_and_finishes_after_unbind() {
        let _scope = session::enter(Default::default());
        let s = session::current();
        s.back.publish(true, false);
        assert!(!lith_back(0, 0., false));
        s.back.publish(true, true);
        assert!(lith_back(0, 0., false));
        assert!(lith_back(1, 0., false));
        session::with(&Default::default(), || assert!(!lith_back(0, 0., false)));
        s.back.publish(false, false);
        assert!(lith_back(2, -0.2, false));
        assert!(lith_back(4, 0., false));
        assert_eq!(drain_inputs().iter().map(|e| e.kind).collect::<Vec<_>>(), [24,25,27]);
    }

    fn desktop(key: u32, mods: u32, button: u64) {
        let _scope = session::enter(Default::default());
        assert!(!lith_back_key(key, mods));
        session::current().back.publish(true, true);
        assert!(!lith_back_key(key, mods | 1));
        assert!(lith_back_key(key, mods));
        push_input(17, button, 0, 0., 0.);
        push_input(18, button, 0, 0., 0.);
        assert_eq!(drain_inputs().iter().map(|e| e.kind).collect::<Vec<_>>(), [28,28]);
    }
    #[test] fn mac_command_bracket() { desktop(91, 8, 3); }
    #[test] fn linux_alt_left() { desktop(crate::keys::K_LEFT, 4, 4); }
    #[test] fn windows_alt_left() { desktop(crate::keys::K_LEFT, 4, 3); }
}
