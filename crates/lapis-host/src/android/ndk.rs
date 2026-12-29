//! The NDK seam: one `dlopen("libandroid.so")` symbol table (API 29+), so the
//! kernel needs no NDK at link time and carries no C glue. Every `unsafe` NDK
//! call of the Android kernel is in this file.
use std::cell::Cell;
use std::ffi::{c_char, c_int, c_void, CStr, CString};
use std::sync::atomic::{AtomicPtr, AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

extern "C" {
    fn dlopen(name: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
    fn dladdr(addr: *const c_void, info: *mut DlInfo) -> c_int;
}
// bionic <dlfcn.h>
const RTLD_NOW: c_int = 2;
const RTLD_NOLOAD: c_int = 4;

#[repr(C)]
struct DlInfo {
    fname: *const c_char,
    fbase: *mut c_void,
    sname: *const c_char,
    saddr: *mut c_void,
}

/// `ANativeWindow_Buffer` (<android/native_window.h>).
#[repr(C)]
pub(crate) struct Buffer {
    pub width: i32,
    pub height: i32,
    /// In pixels.
    pub stride: i32,
    pub format: i32,
    pub bits: *mut c_void,
    reserved: [u32; 6],
}

/// `AHARDWAREBUFFER_FORMAT_R8G8B8A8_UNORM` = `WINDOW_FORMAT_RGBA_8888`.
pub(crate) const FORMAT_RGBA_8888: i32 = 1;
pub(crate) const FORMAT_RGBX_8888: i32 = 2;
const ALOOPER_PREPARE_ALLOW_NON_CALLBACKS: c_int = 1;
const ALOOPER_POLL_WAKE: c_int = -1;
const ALOOPER_POLL_ERROR: c_int = -4;

type FrameCallback64 = unsafe extern "C" fn(frame_time_nanos: i64, data: *mut c_void);

macro_rules! ndk_table {
    ($($name:ident: fn($($arg:ty),*) $(-> $ret:ty)?;)*) => {
        #[allow(non_snake_case)]
        pub(crate) struct Ndk { $($name: unsafe extern "C" fn($($arg),*) $(-> $ret)?,)* }
        impl Ndk {
            fn load() -> Result<Self, &'static str> {
                let lib = unsafe { dlopen(c"libandroid.so".as_ptr(), RTLD_NOW) };
                if lib.is_null() {
                    return Err("libandroid.so did not load");
                }
                Ok(Self { $($name: {
                    let p = unsafe { dlsym(lib, concat!(stringify!($name), "\0").as_ptr().cast()) };
                    if p.is_null() {
                        return Err(concat!("libandroid.so lacks ", stringify!($name), " (API 29+ required)"));
                    }
                    // A symbol of libandroid's stable NDK ABI with this C signature.
                    unsafe { std::mem::transmute::<*mut c_void, unsafe extern "C" fn($($arg),*) $(-> $ret)?>(p) }
                },)* })
            }
        }
    };
}

ndk_table! {
    ANativeWindow_fromSurface: fn(*mut c_void, *mut c_void) -> *mut c_void;
    ANativeWindow_release: fn(*mut c_void);
    ANativeWindow_getWidth: fn(*mut c_void) -> i32;
    ANativeWindow_getHeight: fn(*mut c_void) -> i32;
    ANativeWindow_setBuffersGeometry: fn(*mut c_void, i32, i32, i32) -> i32;
    ANativeWindow_lock: fn(*mut c_void, *mut Buffer, *mut c_void) -> i32;
    ANativeWindow_unlockAndPost: fn(*mut c_void) -> i32;
    ALooper_prepare: fn(c_int) -> *mut c_void;
    ALooper_acquire: fn(*mut c_void);
    ALooper_release: fn(*mut c_void);
    ALooper_pollOnce: fn(c_int, *mut c_int, *mut c_int, *mut *mut c_void) -> c_int;
    ALooper_wake: fn(*mut c_void);
    AChoreographer_getInstance: fn() -> *mut c_void;
    AChoreographer_postFrameCallback64: fn(*mut c_void, FrameCallback64, *mut c_void);
    AFontMatcher_create: fn() -> *mut c_void;
    AFontMatcher_destroy: fn(*mut c_void);
    AFontMatcher_setStyle: fn(*mut c_void, u16, bool);
    AFontMatcher_setLocales: fn(*mut c_void, *const c_char);
    AFontMatcher_match: fn(*mut c_void, *const c_char, *const u16, u32, *mut u32) -> *mut c_void;
    AFont_getFontFilePath: fn(*const c_void) -> *const c_char;
    AFont_getCollectionIndex: fn(*const c_void) -> usize;
    AFont_close: fn(*mut c_void);
}

pub(crate) fn ndk() -> Result<&'static Ndk, &'static str> {
    static NDK: OnceLock<Result<Ndk, &'static str>> = OnceLock::new();
    NDK.get_or_init(Ndk::load).as_ref().map_err(|e| *e)
}

/// One `ANativeWindow*` reference. The last clone of its `Arc` releases it,
/// on whichever thread (ANativeWindow reference counting is thread-safe).
pub(crate) struct NativeWindow {
    ptr: *mut c_void,
    /// `width << 32 | height` last passed to setBuffersGeometry (0 = none).
    geometry: AtomicU64,
}
// The pointer is a counted reference to a thread-safe NDK object.
unsafe impl Send for NativeWindow {}
unsafe impl Sync for NativeWindow {}
impl NativeWindow {
    /// `env` / `surface`: the JNIEnv* and android.view.Surface of a native call.
    pub(crate) fn from_surface(env: *mut c_void, surface: *mut c_void) -> Option<Self> {
        let ndk = ndk().ok()?;
        if surface.is_null() {
            return None;
        }
        // Valid JNI arguments of the current native call; returns a +1 reference.
        let ptr = unsafe { (ndk.ANativeWindow_fromSurface)(env, surface) };
        (!ptr.is_null()).then_some(Self { ptr, geometry: AtomicU64::new(0) })
    }
    pub(crate) fn raw(&self) -> *mut c_void {
        self.ptr
    }
    pub(crate) fn size(&self) -> (i32, i32) {
        let Ok(ndk) = ndk() else { return (0, 0) };
        // A live reference.
        unsafe { ((ndk.ANativeWindow_getWidth)(self.ptr), (ndk.ANativeWindow_getHeight)(self.ptr)) }
    }
    /// Locks a `w` x `h` RGBA_8888 buffer (the compositor scales it to the
    /// view). The caller must `unlock_and_post` exactly once after a success.
    pub(crate) fn lock(&self, w: i32, h: i32) -> Option<Buffer> {
        let ndk = ndk().ok()?;
        let want = ((w as u64) << 32) | h as u64;
        if self.geometry.swap(want, Ordering::AcqRel) != want {
            // A live reference; geometry changes take effect at the next lock.
            if unsafe { (ndk.ANativeWindow_setBuffersGeometry)(self.ptr, w, h, FORMAT_RGBA_8888) } != 0 {
                self.geometry.store(0, Ordering::Release);
                return None;
            }
        }
        let mut b = Buffer { width: 0, height: 0, stride: 0, format: 0, bits: std::ptr::null_mut(), reserved: [0; 6] };
        // A live reference and a private out-parameter; no dirty rect (whole frame).
        let ok = unsafe { (ndk.ANativeWindow_lock)(self.ptr, &mut b, std::ptr::null_mut()) } == 0;
        (ok && !b.bits.is_null() && b.width > 0 && b.height > 0 && b.stride >= b.width).then_some(b)
    }
    pub(crate) fn unlock_and_post(&self) -> bool {
        let Ok(ndk) = ndk() else { return false };
        // Paired with a successful lock on this reference.
        unsafe { (ndk.ANativeWindow_unlockAndPost)(self.ptr) == 0 }
    }
}
impl Drop for NativeWindow {
    fn drop(&mut self) {
        if let Ok(ndk) = ndk() {
            // The +1 reference taken by fromSurface.
            unsafe { (ndk.ANativeWindow_release)(self.ptr) }
        }
    }
}

/// The locked bits of a [`Buffer`] as bytes (`stride * 4 * height`).
pub(crate) fn buffer_bytes(b: &mut Buffer) -> &mut [u8] {
    let len = b.stride as usize * 4 * b.height as usize;
    // ANativeWindow_lock returned this many writable bytes; the borrow of `b`
    // bounds the slice to the lock, which outlives it (unlock takes the window).
    unsafe { std::slice::from_raw_parts_mut(b.bits.cast::<u8>(), len) }
}

/// T0's looper, published so OS Main can wake a blocked `wait_vsync`.
static T0_LOOPER: AtomicPtr<c_void> = AtomicPtr::new(std::ptr::null_mut());

/// Wakes T0 out of `ALooper_pollOnce` (surface destroyed, window closed).
pub fn wake_t0() {
    let looper = T0_LOOPER.load(Ordering::Acquire);
    if let (false, Ok(ndk)) = (looper.is_null(), ndk()) {
        // Published with an ALooper_acquire reference that is never released
        // while the process lives (T0 is one long-lived thread).
        unsafe { (ndk.ALooper_wake)(looper) }
    }
}

/// Per-thread vsync state of the rendering thread (T0).
struct Vsync {
    choreographer: *mut c_void,
    pending: Cell<bool>,
    frames: Cell<u64>,
    last_frame_ns: Cell<i64>,
    last_wake: Cell<Option<Instant>>,
}

unsafe extern "C" fn on_frame(frame_time_nanos: i64, data: *mut c_void) {
    // `data` is the address of this thread's Vsync, which lives as long as the
    // thread; callbacks are dispatched only by this thread's ALooper_pollOnce.
    let v = unsafe { &*data.cast::<Vsync>() };
    v.pending.set(false);
    v.frames.set(v.frames.get() + 1);
    v.last_frame_ns.set(frame_time_nanos);
}

thread_local! {
    static VSYNC: Option<Vsync> = {
        let ndk = ndk().ok();
        ndk.and_then(|ndk| {
            // Gives this thread a looper (idempotent) and its choreographer.
            let looper = unsafe { (ndk.ALooper_prepare)(ALOOPER_PREPARE_ALLOW_NON_CALLBACKS) };
            if looper.is_null() {
                return None;
            }
            let choreographer = unsafe { (ndk.AChoreographer_getInstance)() };
            if choreographer.is_null() {
                return None;
            }
            unsafe { (ndk.ALooper_acquire)(looper) };
            let old = T0_LOOPER.swap(looper, Ordering::AcqRel);
            if !old.is_null() {
                // A previous rendering thread's reference (that thread has ended).
                unsafe { (ndk.ALooper_release)(old) };
            }
            Some(Vsync {
                choreographer,
                pending: Cell::new(false),
                frames: Cell::new(0),
                last_frame_ns: Cell::new(0),
                last_wake: Cell::new(None),
            })
        })
    };
}

/// T0: waits for the next AChoreographer frame, at most one `period` (plus a
/// millisecond); `ALooper_wake` cuts it short. Returns ms since the previous
/// wake. Without a choreographer it sleeps one period.
pub(crate) fn wait_vsync(period: Duration) -> f64 {
    let fallback = || {
        std::thread::sleep(period);
        period.as_secs_f64() * 1e3
    };
    let Ok(ndk) = ndk() else { return fallback() };
    VSYNC.with(|v| {
        let Some(v) = v else { return fallback() };
        let seen = v.frames.get();
        if !v.pending.get() {
            v.pending.set(true);
            // The callback's data is this thread's Vsync (see on_frame).
            unsafe { (ndk.AChoreographer_postFrameCallback64)(v.choreographer, on_frame, (v as *const Vsync).cast_mut().cast()) };
        }
        let deadline = Instant::now() + period + Duration::from_millis(1);
        while v.frames.get() == seen {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            let ms = left.as_millis().clamp(1, i32::MAX as u128) as c_int;
            // Runs this thread's callbacks (on_frame) for at most `ms`.
            let r = unsafe { (ndk.ALooper_pollOnce)(ms, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut()) };
            if r == ALOOPER_POLL_WAKE {
                break;
            }
            if r == ALOOPER_POLL_ERROR {
                // Never spin on a broken looper: keep the period by sleeping.
                std::thread::sleep(deadline.saturating_duration_since(Instant::now()));
                break;
            }
        }
        let now = Instant::now();
        let dt = v.last_wake.get().map_or(period, |t| now - t);
        v.last_wake.set(Some(now));
        dt.as_secs_f64() * 1e3
    })
}

/// AFontMatcher (API 29): the system font file and collection index for
/// `family` / `weight` / `italic` covering the start of `text` in `locales`
/// (a comma-separated BCP 47 list). The run length is how many UTF-16 units
/// of `text` the font covers.
pub(crate) fn font_match(family: &str, weight: u16, italic: bool, locales: &str, text: &str) -> Option<(String, u32, usize)> {
    let ndk = ndk().ok()?;
    let family = CString::new(family).ok()?;
    let locales = CString::new(locales).ok()?;
    let utf16: Vec<u16> = text.encode_utf16().collect();
    if utf16.is_empty() {
        return None;
    }
    // Every pointer is a live local for the duration of the calls; the matcher
    // and the font are destroyed / closed before returning.
    unsafe {
        let m = (ndk.AFontMatcher_create)();
        if m.is_null() {
            return None;
        }
        (ndk.AFontMatcher_setStyle)(m, weight.clamp(1, 1000), italic);
        (ndk.AFontMatcher_setLocales)(m, locales.as_ptr());
        let mut run = 0u32;
        let font = (ndk.AFontMatcher_match)(m, family.as_ptr(), utf16.as_ptr(), utf16.len() as u32, &mut run);
        (ndk.AFontMatcher_destroy)(m);
        if font.is_null() {
            return None;
        }
        let path = (ndk.AFont_getFontFilePath)(font);
        let found = (!path.is_null()).then(|| {
            (CStr::from_ptr(path).to_string_lossy().into_owned(), (ndk.AFont_getCollectionIndex)(font) as u32, run as usize)
        });
        (ndk.AFont_close)(font);
        found
    }
}

pub(crate) type Entry = extern "C" fn(i32, *const *const u8) -> i32;

/// The linked program's exports live in the shared object containing this
/// kernel. A program without named roots has no entry table.
fn program_symbol(name: &CStr) -> Option<*mut c_void> {
    let mut info = DlInfo { fname: std::ptr::null(), fbase: std::ptr::null_mut(), sname: std::ptr::null(), saddr: std::ptr::null_mut() };
    // Our own code address and a private out-parameter.
    if unsafe { dladdr(ts_main as *const c_void, &mut info) } == 0 || info.fname.is_null() {
        return None;
    }
    // RTLD_NOLOAD: a new reference to the already loaded object (never loads).
    let lib = unsafe { dlopen(info.fname, RTLD_NOW | RTLD_NOLOAD) };
    if lib.is_null() {
        return None;
    }
    let p = unsafe { dlsym(lib, name.as_ptr()) };
    (!p.is_null()).then_some(p)
}

pub(crate) fn ts_main() -> Option<Entry> {
    let p = program_symbol(c"lith_ts_main")?;
    // The compiler defines lith_ts_main as `i32 (i32, ptr)`.
    Some(unsafe { std::mem::transmute::<*mut c_void, Entry>(p) })
}

/// The row number is also the isolate's entry index. Session::initialize
/// calls lithprog_init with that index, exactly as the row's thunk would.
pub(crate) fn task(name: &str) -> i32 {
    #[repr(C)]
    struct Row { name: *const c_char, init: *const c_void }
    extern "C" { fn lith_android_task(entry: u32) -> i32; }
    let Some(table) = program_symbol(c"LithEntryTable") else { return 1 };
    // SAFETY: m5-program-units emits immutable C string/function pairs followed
    // by a null row. The defining image stays loaded for the process lifetime.
    unsafe {
        let mut row = table.cast::<Row>();
        let mut index = 0;
        while !(*row).name.is_null() {
            if CStr::from_ptr((*row).name).to_bytes() == name.as_bytes() {
                return lith_android_task(index);
            }
            index += 1;
            row = row.add(1);
        }
    }
    1
}
