#![forbid(unsafe_code)]

pub use {lapis, lapis_camera, lapis_host};
#[cfg(target_os = "android")]
pub use lith_jni;
#[cfg(windows)]
pub use lith_winrt;

// Library builds must extract these provider objects from the static archive even when
// only the embedding native app calls them.
lith::manifest!(
    r#"{"k":"link","os":"macos","export":"lith_darwin_register_main"}"#,
    r#"{"k":"link","os":"macos","export":"lith_mac_mount"}"#,
    r#"{"k":"link","os":"macos","export":"lith_mac_unmount"}"#,
    r#"{"k":"link","os":"macos","export":"lith_surface_create_external_texture"}"#,
    r#"{"k":"link","os":"macos","export":"lith_surface_update_pixel_buffer"}"#,
    r#"{"k":"link","os":"macos","export":"lith_surface_update_iosurface"}"#,
    r#"{"k":"link","os":"macos","export":"lith_surface_release_external_texture"}"#,
    r#"{"k":"link","os":"ios","export":"lith_surface_create_external_texture"}"#,
    r#"{"k":"link","os":"ios","export":"lith_surface_update_pixel_buffer"}"#,
    r#"{"k":"link","os":"ios","export":"lith_surface_update_iosurface"}"#,
    r#"{"k":"link","os":"ios","export":"lith_surface_release_external_texture"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_surface_root"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_surface_layer"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_platform_view"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_external_texture"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_register_view"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_with_view"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_update_view"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_push_pointer"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_push_scroll"}"#,
    r#"{"k":"link","os":"ios","export":"lith_ios_push_key"}"#,
    // System.loadLibrary registers lith.lapis.LapisNative through it.
    r#"{"k":"link","os":"android","export":"JNI_OnLoad"}"#,
);

// Read by inspected programs alone. It is in every build, so that the shard is the same with and without the inspector.
lith::manifest!(r#"{"k":"feature","name":"gui"}"#);

// Platform shard owns the system libraries required by its objects.
lith::manifest!(
    r#"{"k":"link","os":"macos","framework":"AppKit"}"#,
    r#"{"k":"link","os":"macos","framework":"Carbon"}"#,
    r#"{"k":"link","os":"macos","framework":"Metal"}"#,
    r#"{"k":"link","os":"macos","framework":"QuartzCore"}"#,
    r#"{"k":"link","os":"macos","framework":"CoreFoundation"}"#,
    r#"{"k":"link","os":"macos","framework":"CoreText"}"#,
    r#"{"k":"link","os":"macos","framework":"CoreGraphics"}"#,
    r#"{"k":"link","os":"macos","framework":"Foundation"}"#,
    r#"{"k":"link","os":"macos","framework":"CoreVideo"}"#,
    r#"{"k":"link","os":"macos","framework":"IOSurface"}"#,
    r#"{"k":"link","os":"macos","lib":"objc"}"#,
    r#"{"k":"link","os":"ios","framework":"UIKit"}"#,
    r#"{"k":"link","os":"ios","framework":"GameController"}"#,
    r#"{"k":"link","os":"ios","framework":"Metal"}"#,
    r#"{"k":"link","os":"ios","framework":"QuartzCore"}"#,
    r#"{"k":"link","os":"ios","framework":"CoreFoundation"}"#,
    r#"{"k":"link","os":"ios","framework":"CoreText"}"#,
    r#"{"k":"link","os":"ios","framework":"CoreGraphics"}"#,
    r#"{"k":"link","os":"ios","framework":"Foundation"}"#,
    r#"{"k":"link","os":"ios","framework":"CoreVideo"}"#,
    r#"{"k":"link","os":"ios","framework":"IOSurface"}"#,
    r#"{"k":"link","os":"ios","lib":"objc"}"#
);
