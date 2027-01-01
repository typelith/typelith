//! macOS process Main coordination. The isolate is created on T1 and never
//! migrates. Every scheduled closure owns both its input and its session.
use crate::session;
use std::ffi::c_void;

extern "C" {
    fn pthread_main_np() -> i32;
    fn lith_mac_editable_window() -> i32;
    fn lith_mac_post(perform: extern "C" fn(*mut c_void), payload: *mut c_void, inside: bool) -> i32;
    fn lith_mac_a11y_selftest(stage: i32, out: *mut u8, cap: i32) -> i32;
    #[cfg(feature = "test-probes")]
    fn lith_mac_window_selftest(out: *mut u8, cap: i32) -> i32;
    fn lith_mac_text_input_selftest(out: *mut u8, cap: i32) -> i32;
}

/// Where Main may run a request.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Turn {
    /// Also while it waits for the picture of a new size, inside a callback of AppKit (size_sync.rs).
    Inside,
    /// Only from its run loop: a window opens or closes.
    Own,
}

fn schedule<F: FnOnce() + Send + 'static>(turn: Turn, work: F) -> bool {
    extern "C" fn perform<F: FnOnce()>(ptr: *mut c_void) {
        // The native block consumes this payload exactly once on Main.
        let work = unsafe { Box::from_raw(ptr.cast::<F>()) };
        if std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)).is_err() {
            eprintln!("lith: panic in Main callback");
        }
    }
    let ptr = Box::into_raw(Box::new(work));
    if unsafe { lith_mac_post(perform::<F>, ptr.cast(), turn == Turn::Inside) } == 0 {
        drop(unsafe { Box::from_raw(ptr) });
        return false;
    }
    true
}

pub(crate) fn post_main(turn: Turn, f: impl FnOnce() + Send + 'static) {
    let session = session::current();
    if unsafe { pthread_main_np() } != 0 {
        f();
        return;
    }
    assert!(
        schedule(turn, move || session::with(&session, f)),
        "window lifecycle requires the main thread"
    );
}

pub(crate) fn on_main<R: Send + 'static>(turn: Turn, f: impl FnOnce() -> R + Send + 'static) -> R {
    if unsafe { pthread_main_np() } != 0 {
        return f();
    }
    // Main may be waiting for a picture that this thread has to lay out.
    let wanted = crate::size_sync::owner_wanted();
    let (send, recv) = std::sync::mpsc::channel();
    post_main(turn, move || {
        let _ = send.send(std::panic::catch_unwind(std::panic::AssertUnwindSafe(f)));
    });
    wanted.asked();
    recv.recv()
        .expect("Main stopped during window creation")
        .unwrap_or_else(|p| std::panic::resume_unwind(p))
}

fn probe(f: impl FnOnce(*mut u8, i32) -> i32) -> String {
    let mut bytes = vec![0u8; 16384];
    let n = f(bytes.as_mut_ptr(), bytes.len() as i32);
    assert!(
        (0..bytes.len() as i32).contains(&n),
        "AppKit probe rejected or truncated"
    );
    bytes.truncate(n as usize);
    String::from_utf8(bytes).expect("invalid probe output")
}
pub fn a11y_selftest(stage: i32) -> String {
    probe(|buf, n| unsafe { lith_mac_a11y_selftest(stage, buf, n) })
}
#[cfg(feature = "test-probes")]
pub fn window_selftest() -> String {
    // SAFETY: the probe writes at most n bytes to this live buffer and rejects calls off Main.
    probe(|buf, n| unsafe { lith_mac_window_selftest(buf, n) })
}
pub fn text_input_selftest() -> String {
    probe(|buf, n| unsafe { lith_mac_text_input_selftest(buf, n) })
}

pub fn editable_window() -> bool {
    unsafe { lith_mac_editable_window() != 0 }
}
