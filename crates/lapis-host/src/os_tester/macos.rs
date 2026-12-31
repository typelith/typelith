use super::*;

#[repr(C)]
struct Facts {
    ticks: u64,
    completed: u64,
    failed: u64,
    device: [u8; 64],
    error: [u8; 192],
}

extern "C" {
    fn tester_facts(out: *mut Facts);
    fn tester_now_ns() -> u64;
    fn tester_process_cpu_ns() -> u64;
    #[cfg(feature = "lapis-platform")]
    fn tester_has_windows() -> bool;
    #[cfg(feature = "lapis-platform")]
    fn tester_window(session: u64, out: *mut OsWindowInfo) -> bool;
    #[cfg(feature = "lapis-platform")]
    fn tester_occlude(session: u64, occluded: bool) -> i32;
    fn tester_counts() -> OsEventCounts;
    fn tester_gpu() -> GpuCounters;
    fn tester_input(session: u64, seq: u64, phase: u32);
    fn tester_events(out: *mut IngressRecord, capacity: usize, lost: *mut u64) -> usize;
    fn tester_frames(out: *mut GpuFrameRecord, capacity: usize, lost: *mut u64) -> usize;
    fn tester_reset();
    fn tester_preflight() -> bool;
    fn tester_screen_locked() -> bool;
    fn tester_presents() -> i32;
    fn tester_plain(blue: bool) -> u32;
    fn tester_pinch() -> f64;
    fn tester_mouse(
        pid: u32,
        win: u32,
        x: f64,
        y: f64,
        action: u32,
        button: u32,
        clicks: u32,
        mods: u32,
    ) -> u64;
    fn tester_scroll(
        pid: u32,
        win: u32,
        x: f64,
        y: f64,
        dx: i32,
        dy: i32,
        direct: u32,
        momentum: u32,
        mods: u32,
    ) -> u64;
    fn tester_magnify(pid: u32, win: u32, x: f64, y: f64, mag: f64, phase: u32, mods: u32) -> u64;
    fn tester_key(
        pid: u32,
        win: u32,
        key: u16,
        down: bool,
        mods: u32,
        units: *const u16,
        length: usize,
    ) -> u64;
}

#[no_mangle]
extern "C" fn tester_session() -> u64 {
    crate::session::current().id
}

pub(crate) fn record_input(input: &crate::input::Input) {
    unsafe {
        tester_input(
            tester_session(),
            input.input_seq,
            input.wheel.map_or(0, |w| w.phase),
        )
    }
}

pub fn now_ns() -> u64 {
    unsafe { tester_now_ns() }
}
pub fn process_cpu_ns() -> u64 {
    unsafe { tester_process_cpu_ns() }
}
pub fn current_pid() -> u32 {
    std::process::id()
}

#[cfg(feature = "lapis-platform")]
pub fn window_info(session_id: u64) -> Option<OsWindowInfo> {
    if !unsafe { tester_has_windows() } {
        return None;
    }
    crate::launcher::on_main(crate::launcher::Turn::Own, move || {
        let mut info = OsWindowInfo::default();
        unsafe { tester_window(session_id, &mut info) }.then_some(info)
    })
}

#[cfg(feature = "lapis-platform")]
pub fn set_window_occluded(session_id: u64, occluded: bool) -> Result<bool, String> {
    if !unsafe { tester_has_windows() } {
        return Err("no open window".into());
    }
    crate::launcher::on_main(
        crate::launcher::Turn::Own,
        move || match unsafe { tester_occlude(session_id, occluded) } {
            -1 => Err("unknown window session".into()),
            0 => Err("window occlusion did not change within one second".into()),
            _ => Ok(!occluded),
        },
    )
}
#[cfg(not(feature = "lapis-platform"))]
pub fn window_info(_: u64) -> Option<OsWindowInfo> {
    None
}
#[cfg(not(feature = "lapis-platform"))]
pub fn set_window_occluded(_: u64, _: bool) -> Result<bool, String> {
    Err("lapis-platform required".into())
}

pub fn event_counts() -> OsEventCounts {
    unsafe { tester_counts() }
}
pub fn gpu_counters() -> GpuCounters {
    unsafe { tester_gpu() }
}

pub fn presentation_facts() -> PresentationFacts {
    let mut f = Facts { ticks: 0, completed: 0, failed: 0, device: [0; 64], error: [0; 192] };
    // SAFETY: `f` has the layout of the native struct, which is copied into it as a whole.
    unsafe { tester_facts(&mut f) };
    let text = |b: &[u8]| std::ffi::CStr::from_bytes_until_nul(b).map_or_else(|_| String::new(), |s| s.to_string_lossy().into_owned());
    PresentationFacts { ticks: f.ticks, completed: f.completed, failed: f.failed, device: text(&f.device), error: text(&f.error) }
}

// Both native drains initialize at most Capacity consecutive repr(C) records.
unsafe fn drain<T>(
    out: &mut Vec<T>,
    read: unsafe extern "C" fn(*mut T, usize, *mut u64) -> usize,
) -> u64 {
    let mut lost = 0;
    let len = out.len();
    out.reserve(4096);
    unsafe {
        let n = read(out.as_mut_ptr().add(len), out.capacity() - len, &mut lost);
        out.set_len(len + n);
    }
    lost
}
pub fn drain_ingress_records(out: &mut Vec<IngressRecord>) -> u64 {
    unsafe { drain(out, tester_events) }
}
pub fn drain_gpu_records(out: &mut Vec<GpuFrameRecord>) -> u64 {
    unsafe { drain(out, tester_frames) }
}
pub fn reset_telemetry() {
    unsafe { tester_reset() }
}
pub fn preflight_access() -> bool {
    unsafe { tester_preflight() }
}
pub fn screen_locked() -> bool {
    unsafe { tester_screen_locked() }
}
/// Whether Metal gives the frames of a plain window a presented time; `None` when the system gives no answer. On the main thread.
pub fn presents() -> Option<bool> {
    // SAFETY: takes nothing; the window it opens belongs to the native side and is used on the thread that calls this alone.
    match unsafe { tester_presents() } {
        1 => Some(true),
        0 => Some(false),
        _ => None,
    }
}

/// Fills the window of `presents` with red or blue and gives its number, where a picture can show it. On the main thread.
pub fn plain_window(blue: bool) -> Option<u32> {
    // SAFETY: as for `presents`; without its window nothing is drawn and the number is 0.
    Some(unsafe { tester_plain(blue) }).filter(|&n| n != 0)
}
/// The amount with which a posted pinch arrives in the window of `presents`, -1 for none. On the main thread.
pub fn pinch_amount() -> f64 {
    // SAFETY: as for `presents`; the events go to this process alone.
    unsafe { tester_pinch() }
}

fn posted(ns: u64) -> Result<u64, String> {
    if ns == 0 {
        Err("invalid event or CoreGraphics creation failed".into())
    } else {
        Ok(ns)
    }
}

pub fn post_mouse(
    pid: u32,
    window_number: u32,
    screen_x: f64,
    screen_y: f64,
    action: MouseAction,
    button: u32,
    click_count: u32,
    modifiers: u32,
) -> Result<u64, String> {
    posted(unsafe {
        tester_mouse(
            pid,
            window_number,
            screen_x,
            screen_y,
            action as u32,
            button,
            click_count,
            modifiers,
        )
    })
}
pub fn post_scroll_pixel(
    pid: u32,
    window_number: u32,
    screen_x: f64,
    screen_y: f64,
    dx: i32,
    dy: i32,
    direct_phase: u32,
    momentum_phase: u32,
    modifiers: u32,
) -> Result<u64, String> {
    posted(unsafe {
        tester_scroll(
            pid,
            window_number,
            screen_x,
            screen_y,
            dx,
            dy,
            direct_phase,
            momentum_phase,
            modifiers,
        )
    })
}
pub fn post_magnify(
    pid: u32,
    window_number: u32,
    screen_x: f64,
    screen_y: f64,
    magnification: f64,
    phase: u32,
    modifiers: u32,
) -> Result<u64, String> {
    posted(unsafe {
        tester_magnify(
            pid,
            window_number,
            screen_x,
            screen_y,
            magnification,
            phase,
            modifiers,
        )
    })
}
pub fn post_key(
    pid: u32,
    window_number: u32,
    key_code: u16,
    down: bool,
    modifiers: u32,
) -> Result<u64, String> {
    posted(unsafe {
        tester_key(
            pid,
            window_number,
            key_code,
            down,
            modifiers,
            std::ptr::null(),
            0,
        )
    })
}

pub fn post_unicode(
    pid: u32,
    window: u32,
    units: &[u16],
    down: bool,
    modifiers: u32,
) -> Result<u64, String> {
    // CoreGraphics copies the UTF-16 string before the call returns.
    posted(unsafe { tester_key(pid, window, 0, down, modifiers, units.as_ptr(), units.len()) })
}

#[cfg(test)]
mod tests {
    use super::*;

    extern "C" {
        fn tester_drawable_begin();
        fn tester_drawable_end(acquired: bool);
        fn tester_frame(id: u32, ticket: u64) -> GpuFrameRecord;
        fn tester_reserve() -> u64;
        fn tester_submit(token: u64);
        fn tester_presented(frame: GpuFrameRecord, token: u64, seconds: f64);
    }

    #[test]
    fn presentation_wrap_reset_and_late_callback() {
        reset_telemetry();
        let mut records = Vec::new();
        let start = now_ns();
        let cpu = process_cpu_ns();
        // Exercise the packet ABI and the real callback ring without a display.
        unsafe {
            tester_drawable_begin();
            tester_drawable_end(false);
            for n in 1..=4098 {
                tester_drawable_begin();
                tester_drawable_end(true);
                let frame = tester_frame(n, u64::from(n) + 10);
                let token = tester_reserve();
                tester_submit(token);
                tester_presented(frame, token, if n == 4098 { 0. } else { 1.25 });
            }
        }
        assert_eq!(
            gpu_counters(),
            GpuCounters {
                drawable_attempts: 4099,
                drawables_acquired: 4098,
                frames_presented: 4097,
                frames_dropped: 1,
                // The two frames the ring lost are what `drain_gpu_records` gives.
                overflow_count: 0,
            }
        );
        assert_eq!(drain_gpu_records(&mut records), 2);
        assert_eq!(records.len(), 4096);
        let first = records[0];
        assert_eq!(
            (first.frame_id, first.ticket, first.presented_ns),
            (3, 13, 1_250_000_000)
        );
        assert!(
            start <= first.drawable_start_ns && first.drawable_start_ns <= first.drawable_end_ns
        );
        assert!(first.drawable_end_ns <= first.submit_ns && first.submit_ns <= now_ns());
        assert!(records.last().unwrap().dropped);
        assert!(process_cpu_ns() >= cpu);
        reset_telemetry();
        unsafe {
            tester_presented(first, 1, 1.5);
        }
        assert_eq!(gpu_counters(), GpuCounters::default());
        records.clear();
        assert_eq!(drain_gpu_records(&mut records), 0);
        assert!(records.is_empty());
    }
}
