//! Android camera and video frames in a node. Only producers import this shard.
#[cfg(target_os = "android")]
mod android;

lith::native_module!(name = "camera", owner = "@lapisui/camera");

/// Registers the shared frame sink. False on every system but Android.
#[lith::export]
pub fn install_camera() -> bool {
    #[cfg(target_os = "android")]
    return android::install();
    #[cfg(not(target_os = "android"))]
    false
}
