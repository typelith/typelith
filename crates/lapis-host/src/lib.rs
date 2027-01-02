//! The GUI boundary. Applications select the launcher at their staticlib root.
pub mod a11y;
pub mod clipboard;
pub mod debug;
#[cfg(any(target_vendor = "apple", target_os = "linux", windows, target_os = "android", test))]
pub mod back;
#[cfg(target_vendor = "apple")]
pub mod apple_text;
#[cfg(target_vendor = "apple")]
pub mod apple_window;
#[cfg(any(target_os = "android", test))]
pub mod android;
// Linux's key router and edit platform, shared with the Android kernel (and Windows).
#[cfg(any(target_os = "linux", target_os = "android", windows, test))]
mod edit_route;
// A real lapis-edit T0 behind `TextInputHandler` for the Android and Windows IME tests.
#[cfg(all(test, any(windows, target_os = "linux", target_os = "android")))]
mod edit_t0_test;
#[cfg(any(target_vendor = "apple", target_os = "linux", windows, target_os = "android", test))]
pub mod input;
#[cfg(any(target_os = "linux", windows, test))]
mod edges;
pub mod external;
mod key_codes;
mod keys;
pub mod language;
pub use keys::{NAMED_KEYS, IN_BARRIER, IN_CANCEL, IN_CLOSE, IN_DOWN, IN_KEYDOWN, IN_KEYUP, IN_MOVE, IN_UP, IN_WHEEL};
#[cfg(target_os = "linux")]
pub mod linux;
#[cfg(any(target_vendor = "apple", target_os = "linux", windows, target_os = "android", test))]
pub mod menu;
pub mod metrics;
pub mod platform_view;
mod pixels;
pub mod session;
pub mod size_sync;
/// What an app that draws its own title bar asks of the window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TitleBar {
    /// The held pointer moves the window from here on.
    Move,
    /// The desktop's menu of the window, where the pointer is.
    Menu,
}
impl TitleBar {
    pub fn from_index(i: u32) -> Option<Self> {
        [Self::Move, Self::Menu].get(i as usize).copied()
    }
}

/// What asking a window clock to pause returned.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum PauseResult {
    /// The clock sleeps until the next wake.
    Paused,
    /// A wake arrived since the compositor last drained: render now.
    WokenConcurrently,
    /// This clock cannot pause; keep waiting on it as usual.
    Unsupported,
}
pub mod text_edit;
#[cfg(windows)]
pub mod windows;
// the Windows kernel's pure mappings are unit-tested on every host.
#[cfg(all(test, not(windows)))]
#[path = "windows/keymap.rs"]
mod windows_keymap;
// the UI Automation endpoint's lifecycle, tested against a fake adapter on every host.
#[cfg(all(test, not(windows)))]
#[path = "windows/uia.rs"]
mod windows_uia;
// the IMM32 message → edit mapping, tested against a fake IMM backend and a real EditCore on every host.
#[cfg(all(test, not(windows)))]
#[path = "windows/imm.rs"]
mod windows_imm;
#[cfg(any(windows, target_os = "android", test, all(target_os = "ios", feature = "lapis-platform")))]
#[cfg_attr(any(target_os = "ios", target_os = "android"), allow(dead_code))] // iOS only follows a range, Android only computes deltas
mod acp;
// the Precision Touchpad's DirectManipulation / contact translation, tested on every host.
#[cfg(all(test, not(windows)))]
#[path = "windows/touchpad.rs"]
mod windows_touchpad;
#[cfg(target_vendor = "apple")]
pub mod text_font;

/// The `main` of an iOS program: UIKit takes the main thread (native/ios.m). On other systems the runtime owns the symbol.
#[cfg(all(feature = "launcher", target_os = "ios"))]
#[no_mangle]
pub unsafe extern "C" fn lith_host_main(argc: i32, argv: *const *const u8, entry: extern "C" fn(i32, *const *const u8) -> i32) -> i32 {
    extern "C" {
        fn lith_darwin_main(argc: i32, argv: *const *const u8, entry: extern "C" fn(i32, *const *const u8) -> i32) -> i32;
    }
    lith_darwin_main(argc, argv, entry)
}

// native/launcher.m calls lith-core's main_thread.m, and no Rust code of this crate names lith-core on macOS: cargo links a
// dependency for its native code only when the crate is named.
#[cfg(target_os = "macos")]
use lith_core as _;
#[cfg(target_os = "macos")]
mod launcher;
#[cfg(target_os = "macos")]
mod macos_clipboard;

#[cfg(feature = "os-tester")]
pub mod os_tester;
