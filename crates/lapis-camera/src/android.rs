//! The natives of `lith.lapis.LapisFrames`.
use lapis_host::external::{self, yuv::{Picture, Plane}};
use lith_core::jni::sys::{jboolean, jclass, jobject, native_method, Env, JNIEnv};
use std::ffi::c_void;

pub fn install() -> bool {
    let methods = [
        native_method(c"createSlot", c"()I", create as *mut c_void),
        native_method(c"releaseSlot", c"(I)V", release as *mut c_void),
        native_method(c"visible", c"(I)Z", visible as *mut c_void),
        native_method(c"showFrame", c"(ILjava/nio/ByteBuffer;Ljava/nio/ByteBuffer;Ljava/nio/ByteBuffer;IIIIIIIZIZ)Z", show as *mut c_void),
    ];
    // SAFETY: each function has the ABI of its descriptor in LapisFrames.java.
    unsafe { lith_core::jni::register("lith/lapis/LapisFrames", &methods) }
}
extern "system" fn visible(_: *mut JNIEnv, _: jclass, slot: i32) -> jboolean {
    lapis_host::android::shows_external(slot as u32)
}
extern "system" fn create(_: *mut JNIEnv, _: jclass) -> i32 {
    external::create() as i32
}
extern "system" fn release(_: *mut JNIEnv, _: jclass, slot: i32) {
    external::release(slot as u32);
}
#[allow(clippy::too_many_arguments)]
extern "system" fn show(env: *mut JNIEnv, _: jclass, slot: i32, y: jobject, u: jobject, v: jobject, width: i32, height: i32,
    y_stride: i32, y_step: i32, color_stride: i32, color_step: i32, turns: i32, mirror: jboolean, matrix: i32, full: jboolean) -> jboolean {
    let size = |n: i32| usize::try_from(n).unwrap_or(0);
    let plane = |buffer: jobject, stride: i32, step: i32| {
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
    if !p.valid() { return false; }
    let (w, h) = p.turned(turns as u32);
    external::submit(slot as u32, w, h, |out| p.draw(turns as u32, mirror, matrix as u32, full, out))
}
