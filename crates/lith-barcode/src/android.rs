//! The natives of `lith.lapis.LapisScanner`.
use crate::read::{look, Luma, LOOKS};
use lith_core::jni::sys::{Env, JObject, NativeMethod};
use std::ffi::c_void;

pub fn install() -> bool {
    let methods = [NativeMethod {
        name: c"read".as_ptr(),
        signature: c"(Ljava/nio/ByteBuffer;IIII)Ljava/lang/String;".as_ptr(),
        func: read as *mut c_void,
    }];
    // SAFETY: `read` has the ABI of its descriptor in LapisScanner.java.
    unsafe { lith_core::jni::register("lith/lapis/LapisScanner", &methods) }
}

/// `static native String read(ByteBuffer luma, int width, int height, int stride, int turn)`: a pair of looks for each frame, by turns.
extern "system" fn read(env: *mut c_void, _class: JObject, luma: JObject, width: i32, height: i32, stride: i32, turn: i32) -> JObject {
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
