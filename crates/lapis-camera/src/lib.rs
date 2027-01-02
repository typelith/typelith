//! Camera sessions on macOS and the shared Android frame sink.
mod macos;
#[cfg(target_os = "android")]
mod android;

lith::native_module!(name = "camera", owner = "@lapisui/camera");

#[cfg(target_os = "macos")]
lith::manifest!(
    r#"{"k":"link","os":"macos","framework":"AVFoundation"}"#,
    r#"{"k":"link","os":"macos","framework":"CoreMedia"}"#
);

/// Registers the shared frame sink. False on every system but Android.
#[lith::export]
pub fn install_camera() -> bool {
    #[cfg(target_os = "android")]
    return android::install();
    #[cfg(not(target_os = "android"))]
    false
}
