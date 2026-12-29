//! The natives of `lith.lapis.LapisFrames`.
use lapis_host::external::{self, yuv::{Picture, Plane}};
use lith_core::jni::sys::{Env, JObject, NativeMethod};
use std::ffi::{c_void, CStr};

pub fn install() -> bool {
    let method = |name: &'static CStr, signature: &'static CStr, func: *mut c_void| NativeMethod { name: name.as_ptr(), signature: signature.as_ptr(), func };
    let methods = [
        method(c"createSlot", c"()I", create as *mut c_void),
        method(c"releaseSlot", c"(I)V", release as *mut c_void),
        method(c"visible", c"(I)Z", visible as *mut c_void),
        method(c"showFrame", c"(ILjava/nio/ByteBuffer;Ljava/nio/ByteBuffer;Ljava/nio/ByteBuffer;IIIIIIIZIZ)Z", show as *mut c_void),
    ];
    // SAFETY: each function has the ABI of its descriptor in LapisFrames.java.
    unsafe { lith_core::jni::register("lith/lapis/LapisFrames", &methods) }
}
extern "system" fn visible(_: *mut c_void, _: JObject, slot: i32) -> u8 {
    lapis_host::android::shows_external(slot as u32) as u8
}
extern "system" fn create(_: *mut c_void, _: JObject) -> i32 {
    external::create() as i32
}
extern "system" fn release(_: *mut c_void, _: JObject, slot: i32) {
    external::release(slot as u32);
}
#[allow(clippy::too_many_arguments)]
extern "system" fn show(env: *mut c_void, _: JObject, slot: i32, y: JObject, u: JObject, v: JObject, width: i32, height: i32,
    y_stride: i32, y_step: i32, color_stride: i32, color_step: i32, turns: i32, mirror: u8, matrix: i32, full: u8) -> u8 {
    let size = |n: i32| usize::try_from(n).unwrap_or(0);
    let plane = |buffer: JObject, stride: i32, step: i32| {
        // SAFETY: ART passes the calling thread's env and live references. Java keeps the image open until this returns.
        let data = unsafe { Env::from_raw(env).direct_buffer(buffer) }.unwrap_or(&[]);
        Plane { data, stride: size(stride), step: size(step) }
    };
    let p = Picture {
        width: size(width),
        height: size(height),
        y: plane(y, y_stride, y_step),
        u: plane(u, color_stride, color_step),
        v: plane(v, color_stride, color_step),
    };
    if !p.valid() { return 0; }
    let (w, h) = p.turned(turns as u32);
    external::submit(slot as u32, w, h, |out| p.draw(turns as u32, mirror != 0, matrix as u32, full != 0, out)) as u8
}
