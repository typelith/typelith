//! The platform boundary of lapis-camera/native/camera.h. Each queued operation
//! owns a single completion. No isolate value goes onto a capture queue.
use lith_core::bincode::{envelope_err, Fail, Writer};
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::Arc;

type Handle = *mut c_void;
type Reply = extern "C" fn(Handle, *const c_char, *const c_char, *const u8, usize);
type Done = Box<dyn FnOnce(Vec<u8>) + Send>;

extern "C" {
    fn lapis_camera_declared() -> bool;
    fn lapis_camera_create() -> Handle;
    fn lapis_camera_drop(camera: Handle);
    fn lapis_camera_start(camera: Handle, user: bool, token: Handle, reply: Reply);
    fn lapis_camera_close(camera: Handle, token: Handle, reply: Reply);
    fn lapis_camera_capture(camera: Handle, token: Handle, reply: Reply);
    fn lapis_camera_read(camera: Handle, types: *const *const c_char, n: usize, token: Handle, reply: Reply);
    fn lapis_camera_stop(camera: Handle);
    fn lapis_camera_failed(camera: Handle) -> bool;
    fn lapis_camera_formats(camera: Handle, context: Handle, add: extern "C" fn(Handle, *const c_char));
    fn lapis_camera_attach(camera: Handle, ticket: u32, layer: Handle) -> u32;
    fn lapis_camera_detach(camera: Handle, ticket: u32);
}

fn token(done: Done) -> Handle { Box::into_raw(Box::new(done)).cast() }

extern "C" fn reply(token: Handle, error: *const c_char, format: *const c_char, bytes: *const u8, size: usize) {
    // SAFETY: camera.h returns this Box once. The strings and NSData storage
    // belong to the caller until this function returns, including on failure.
    let done = unsafe { Box::from_raw(token.cast::<Done>()) };
    if !error.is_null() {
        // SAFETY: the native errors are NUL-terminated string literals.
        let code = unsafe { CStr::from_ptr(error) }.to_str().unwrap_or("INTERNAL");
        return done(envelope_err(&Fail::new(code, "camera operation failed")));
    }
    let mut w = Writer::ok();
    // SAFETY: the caller passes size bytes or a zero count for empty and absent data.
    let data = if size == 0 { &[] } else { unsafe { std::slice::from_raw_parts(bytes, size) } };
    if !format.is_null() {
        // SAFETY: UTF8String is borrowed from the metadata object for the call.
        w.bytes(unsafe { CStr::from_ptr(format) }.to_bytes());
        w.bytes(data);
    } else if !data.is_empty() {
        w.bytes(data);
    }
    done(w.0);
}

// Only the optional camera archive can reference the producer symbols. Inline
// the direct calls into its crate and carry the two calls made by host callbacks.
pub struct Camera {
    raw: Handle,
    attach: unsafe extern "C" fn(Handle, u32, Handle) -> u32,
    release: unsafe extern "C" fn(Handle),
}
// SAFETY: the pointer holds a retain until Drop. The session queue owns AVFoundation,
// the previews are synchronized and the remaining shared properties are atomic.
unsafe impl Send for Camera {}
// SAFETY: simultaneous callers only queue work or access synchronized state.
unsafe impl Sync for Camera {}

impl Camera {
    #[inline(always)]
    pub fn declared() -> bool {
        // SAFETY: reads the main bundle without borrowing any caller memory.
        unsafe { lapis_camera_declared() }
    }
    #[inline(always)]
    pub fn create() -> Arc<Self> {
        // SAFETY: create transfers one retain to the new owner.
        Arc::new(Self { raw: unsafe { lapis_camera_create() }, attach: lapis_camera_attach, release: lapis_camera_drop })
    }
    #[inline(always)]
    pub fn start(&self, user: bool, done: Done) {
        // SAFETY: the block retains the live camera and returns the token once.
        unsafe { lapis_camera_start(self.raw, user, token(done), reply) }
    }
    #[inline(always)]
    pub fn close(&self, done: Done) {
        // SAFETY: the block retains the live camera and returns the token once.
        unsafe { lapis_camera_close(self.raw, token(done), reply) }
    }
    #[inline(always)]
    pub fn capture(&self, done: Done) {
        // SAFETY: capture retains the completion through the final delegate call or close.
        unsafe { lapis_camera_capture(self.raw, token(done), reply) }
    }
    #[inline(always)]
    pub fn read(&self, formats: Vec<String>, done: Done) {
        let Ok(types) = formats.into_iter().map(CString::new).collect::<Result<Vec<_>, _>>() else {
            return done(envelope_err(&Fail::unsupported("invalid barcode format")));
        };
        let pointers: Vec<_> = types.iter().map(|s| s.as_ptr()).collect();
        // SAFETY: the call copies the strings before returning. Stop and close also settle the token.
        unsafe { lapis_camera_read(self.raw, pointers.as_ptr(), pointers.len(), token(done), reply) }
    }
    #[inline(always)]
    pub fn stop(&self) {
        // SAFETY: the block retains the live camera.
        unsafe { lapis_camera_stop(self.raw) }
    }
    #[inline(always)]
    pub fn failed(&self) -> bool {
        // SAFETY: the property read is atomic and self owns the camera.
        unsafe { lapis_camera_failed(self.raw) }
    }
    #[inline(always)]
    pub fn formats(&self) -> Vec<String> {
        extern "C" fn add(context: Handle, name: *const c_char) {
            // SAFETY: only this synchronous callback accesses the vector. The
            // framework identifier is a NUL-terminated string valid for the call.
            unsafe { (*context.cast::<Vec<String>>()).push(CStr::from_ptr(name).to_string_lossy().into_owned()) }
        }
        let mut names = Vec::new();
        // SAFETY: the callback and its context do not escape the enumeration.
        unsafe { lapis_camera_formats(self.raw, std::ptr::from_mut(&mut names).cast(), add) };
        names
    }
    pub fn preview(self: &Arc<Self>) -> u32 {
        let ticket = super::create();
        let owner = Arc::downgrade(self);
        let make = Box::new(move |layer| {
            let Some(camera) = owner.upgrade() else { return 0 };
            // SAFETY: apple_window::attach lends the layer on Main. The preview retains it.
            unsafe { (camera.attach)(camera.raw, ticket, layer) }
        });
        super::SLOTS.lock().slots.get_mut(&ticket).unwrap().attach = Some(make);
        ticket
    }
    #[inline(always)]
    pub fn detach(&self, ticket: u32) {
        // SAFETY: the camera owns the registry and serializes access to its bindings.
        unsafe { lapis_camera_detach(self.raw, ticket) };
        // Binding consumes its ticket. Only a failure before bind leaves it here.
        let mut all = super::SLOTS.lock();
        if all.slots.get(&ticket).is_some_and(|s| s.attach.is_some()) { all.slots.remove(&ticket); }
    }
}
impl Drop for Camera {
    fn drop(&mut self) {
        // SAFETY: exactly one owner consumes the retain transferred by create.
        unsafe { (self.release)(self.raw) }
    }
}
