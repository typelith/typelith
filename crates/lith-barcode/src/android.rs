//! The natives of `lith.lapis.LapisScanner`.
use crate::read::{look, Luma, LOOKS};
use lith_core::jni::sys::{jclass, jobject, jstring, native_method, Env, JNIEnv};
use std::ffi::c_void;

pub fn install() -> bool {
    let methods = [native_method(c"read", c"(Ljava/nio/ByteBuffer;IIII)Ljava/lang/String;", read as *mut c_void)];
    // SAFETY: `read` has the ABI of its descriptor in LapisScanner.java.
    unsafe { lith_core::jni::register("lith/lapis/LapisScanner", &methods) }
}

/// `static native String read(ByteBuffer luma, int width, int height, int stride, int turn)`: a pair of looks for each frame, by turns.
extern "system" fn read(env: *mut JNIEnv, _class: jclass, luma: jobject, width: i32, height: i32, stride: i32, turn: i32) -> jstring {
    // SAFETY: ART passes the calling thread's env and a live reference. Java keeps the image open until this returns.
    let (env, data) = unsafe {
        let env = Env::from_raw(env);
        (env, env.direct_buffer(luma))
    };
    let size = |n: i32| usize::try_from(n).unwrap_or(0);
    let text = data.and_then(|d| Luma::new(d, size(width), size(height), size(stride))).and_then(|l| {
        LOOKS[turn as usize % LOOKS.len()].iter().find_map(|&k| look(&l, k))
    });
    text.map_or(std::ptr::null_mut(), |t| env.new_string(&t.encode_utf16().collect::<Vec<_>>()))
}
