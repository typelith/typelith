//! Patch completion belongs to the entered isolate. Notify only after publication and module initialization.
use super::current;
use lith_abi::LithrtFireHotReloadFn;

/// Install a single host notification for the lifetime of this isolate.
/// A repeated prelude must not accumulate ports or deliver the same edit twice.
pub fn register_hot_reload(notify: impl Fn() + 'static) -> bool {
    // SAFETY: only the owner thread enters an isolate. No borrow survives registration.
    let Some(iso) = (unsafe { current().as_mut() }) else { return false };
    if iso.hot_reload.is_some() {
        return false;
    }
    iso.hot_reload = Some(std::rc::Rc::new(notify));
    true
}

/// Runs the refresh callback of `iso` (the isolate the patch was applied on); no callback, nothing happens.
#[no_mangle]
pub extern "C" fn lithrt_fire_hot_reload(iso: *mut lith_abi::Isolate) {
    // SAFETY: the patch apply function passes the isolate it runs on, which is current and entered.
    let callback = if super::is_current(iso) { unsafe { (*iso.cast::<super::Isolate>()).hot_reload.clone() } } else { None };
    if let Some(callback) = callback {
        callback();
    }
}

const _: LithrtFireHotReloadFn = lithrt_fire_hot_reload;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::isolate::{enter, leave, Isolate};
    use crate::test_support::Program;
    use core::sync::atomic::{AtomicUsize, Ordering};

    static FIRED: AtomicUsize = AtomicUsize::new(0);
    fn refresh() {
        assert!(!current().is_null());
        FIRED.fetch_add(1, Ordering::Relaxed);
    }

    /// The callback belongs to the isolate that registered it: another isolate (even on the same thread, later) sees none.
    #[test]
    fn the_refresh_callback_is_per_isolate() {
        unsafe {
            let program = Program::new();
            let mut a = Isolate::new(&*program.info, 0).unwrap();
            let mut b = Isolate::new(&*program.info, 0).unwrap();
            let (ra, rb) = ((&mut *a as *mut Isolate).cast::<lith_abi::Isolate>(), (&mut *b as *mut Isolate).cast::<lith_abi::Isolate>());
            let before = FIRED.load(Ordering::Relaxed);
            assert_eq!(enter(ra.cast()), lith_abi::STATUS_OK);
            lithrt_fire_hot_reload(ra);
            assert_eq!(FIRED.load(Ordering::Relaxed), before, "nothing registered");
            assert!(register_hot_reload(refresh));
            assert!(!register_hot_reload(refresh));
            lithrt_fire_hot_reload(ra);
            assert_eq!(FIRED.load(Ordering::Relaxed), before + 1);
            lithrt_fire_hot_reload(rb);
            assert_eq!(FIRED.load(Ordering::Relaxed), before + 1, "not the current isolate");
            assert_eq!(leave(ra.cast()), lith_abi::STATUS_OK);
            assert_eq!(enter(rb.cast()), lith_abi::STATUS_OK);
            lithrt_fire_hot_reload(rb);
            assert_eq!(FIRED.load(Ordering::Relaxed), before + 1, "b registered none");
            assert_eq!(leave(rb.cast()), lith_abi::STATUS_OK);
        }
    }
}
