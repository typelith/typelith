//! One PulseAudio stream per player. Only the player thread calls this interface.
//! The Pulse thread runs the protocol. No Pulse callback enters the player.
use libloading::Library;
use std::{ffi::{c_char, c_void}, ptr::null_mut, time::{Duration, Instant}};

type P = *mut c_void;
type Success = Option<unsafe extern "C" fn(P, i32, P)>;
#[repr(C)]
struct Spec { format: i32, rate: u32, channels: u8 }
#[repr(C)]
struct Attr { max: u32, length: u32, prebuf: u32, minreq: u32, fragment: u32 }

macro_rules! pulse {
    ($($name:ident: ($($arg:ty),*) -> $out:ty),* $(,)?) => {
        struct Api { _lib: Library, $($name: unsafe extern "C" fn($($arg),*) -> $out),* }
        impl Api {
            // SAFETY: libpulse.so.0 public ABI, held until after the mainloop stops.
            unsafe fn load() -> Result<Self, libloading::Error> {
                let lib = Library::new("libpulse.so.0")?;
                Ok(Self { $($name: *lib.get(concat!("pa_", stringify!($name)).as_bytes())?,)* _lib: lib })
            }
        }
    }
}
pulse! {
    threaded_mainloop_new: () -> P, threaded_mainloop_start: (P) -> i32, threaded_mainloop_stop: (P) -> (),
    threaded_mainloop_free: (P) -> (), threaded_mainloop_get_api: (P) -> P,
    threaded_mainloop_lock: (P) -> (), threaded_mainloop_unlock: (P) -> (),
    context_new: (P, *const c_char) -> P, context_connect: (P, *const c_char, i32, P) -> i32,
    context_get_state: (P) -> i32, context_disconnect: (P) -> (), context_unref: (P) -> (),
    stream_new: (P, *const c_char, *const Spec, P) -> P, stream_get_sample_spec: (P) -> *const Spec,
    stream_connect_playback: (P, *const c_char, *const Attr, i32, P, P) -> i32,
    stream_get_state: (P) -> i32, stream_get_latency: (P, *mut u64, *mut i32) -> i32,
    stream_writable_size: (P) -> usize,
    stream_write: (P, *const c_void, usize, Option<unsafe extern "C" fn(P)>, i64, i32) -> i32,
    stream_cork: (P, i32, Success, P) -> P, stream_flush: (P, Success, P) -> P,
    operation_unref: (P) -> (), stream_disconnect: (P) -> i32, stream_unref: (P) -> (),
}
const LOST: &str = "HARDWARE_UNAVAILABLE:PulseAudio server unavailable";

pub struct Pulse { api: Api, main: P, running: bool, context: P, stream: P, pub rate: u32 }
impl Pulse {
    pub fn open(cancel: impl Fn() -> bool) -> Result<Self, String> {
        // SAFETY: construction precedes start. All subsequent calls hold the loop lock or follow stop.
        unsafe {
            let api = Api::load().map_err(|e| format!("HARDWARE_UNAVAILABLE:libpulse.so.0: {e}"))?;
            let main = (api.threaded_mainloop_new)();
            if main.is_null() { return Err(LOST.into()); }
            let mut p = Self { api, main, running: false, context: null_mut(), stream: null_mut(), rate: 48000 };
            p.context = (p.api.context_new)((p.api.threaded_mainloop_get_api)(main), c"Lapis".as_ptr());
            if p.context.is_null() || (p.api.context_connect)(p.context, null_mut(), 1, null_mut()) < 0
                || (p.api.threaded_mainloop_start)(main) < 0 { return Err(LOST.into()); }
            p.running = true;
            let until = Instant::now() + Duration::from_secs(3);
            loop {
                if cancel() || Instant::now() >= until { return Err(LOST.into()); }
                if p.locked(|p| p.prepare())? { return Ok(p); }
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    }
    fn locked<T>(&mut self, f: impl FnOnce(&mut Self) -> T) -> T {
        struct Unlock(P, unsafe extern "C" fn(P));
        impl Drop for Unlock { fn drop(&mut self) { unsafe { (self.1)(self.0) } } }
        unsafe { (self.api.threaded_mainloop_lock)(self.main) };
        let _unlock = Unlock(self.main, self.api.threaded_mainloop_unlock);
        f(self)
    }
    unsafe fn prepare(&mut self) -> Result<bool, String> {
        let a = &self.api;
        match (a.context_get_state)(self.context) {
            0..=3 => return Ok(false), 4 => (), _ => return Err(LOST.into()),
        }
        if self.stream.is_null() {
            let spec = Spec { format: 5, rate: self.rate, channels: 2 }; // FLOAT32LE
            self.stream = (a.stream_new)(self.context, c"Playback".as_ptr(), &spec, null_mut());
            // START_CORKED | INTERPOLATE_TIMING | AUTO_TIMING_UPDATE | FIX_RATE | ADJUST_LATENCY
            let flags = 1 | 2 | 8 | 128 | 8192;
            let attr = Attr { max: 96000, length: 38400, prebuf: 0, minreq: 3840, fragment: u32::MAX };
            if self.stream.is_null() || (a.stream_connect_playback)(self.stream, null_mut(), &attr, flags, null_mut(), null_mut()) < 0 {
                return Err(LOST.into());
            }
        }
        match (a.stream_get_state)(self.stream) {
            0 | 1 => Ok(false),
            2 => { self.rate = (*(a.stream_get_sample_spec)(self.stream)).rate; Ok(true) }
            _ => Err(LOST.into()),
        }
    }
    pub fn control(&mut self, paused: bool, flush: bool) -> Result<(), String> {
        self.locked(|p| unsafe {
            let op = if flush { (p.api.stream_flush)(p.stream, None, null_mut()) }
                else { (p.api.stream_cork)(p.stream, paused.into(), None, null_mut()) };
            if op.is_null() { return Err(LOST.into()); }
            (p.api.operation_unref)(op);
            Ok(())
        })
    }
    /// Returns (stereo frames accepted, total unplayed microseconds before the write).
    pub fn pump(&mut self, samples: &[f32]) -> Result<(usize, Option<i64>), String> {
        self.locked(|p| unsafe {
            let (a, s) = (&p.api, p.stream);
            if (a.context_get_state)(p.context) != 4 || (a.stream_get_state)(s) != 2 { return Err(LOST.into()); }
            let (mut latency, mut negative) = (0, 0);
            let delay = ((a.stream_get_latency)(s, &mut latency, &mut negative) == 0)
                .then_some(if negative != 0 { -(latency as i64) } else { latency as i64 });
            let writable = (a.stream_writable_size)(s);
            let frames = (writable / 8).min(samples.len() / 2);
            if writable == usize::MAX || (frames > 0 && (a.stream_write)(s, samples.as_ptr().cast(), frames * 8, None, 0, 0) < 0) {
                return Err(LOST.into());
            }
            Ok((frames, delay))
        })
    }
}
impl Drop for Pulse {
    fn drop(&mut self) {
        unsafe {
            let a = &self.api;
            if self.running { (a.threaded_mainloop_stop)(self.main); }
            if !self.stream.is_null() { (a.stream_disconnect)(self.stream); (a.stream_unref)(self.stream); }
            if !self.context.is_null() { (a.context_disconnect)(self.context); (a.context_unref)(self.context); }
            (a.threaded_mainloop_free)(self.main);
        }
    }
}
