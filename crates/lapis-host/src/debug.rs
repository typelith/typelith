//! `LITH_UI_DEBUG`: what a developer wants to see of a program.
use lith_core::words::Words;
use std::sync::OnceLock;

pub fn words() -> &'static Words {
    static WORDS: OnceLock<Words> = OnceLock::new();
    WORDS.get_or_init(|| Words::read("LITH_UI_DEBUG", &[
        "perf", "backend", "present", "present=", "dump=", "dump-frame=", "a11y-dump=", "layout-verify", "vk-validation", "memory", "atspi",
    ]))
}

/// For native/macos.m.
#[cfg(target_os = "macos")]
#[no_mangle]
extern "C" fn lith_ui_debug_backend() -> bool {
    words().has("backend")
}

/// macOS. 0: say nothing when a frame is shown. 1: say when. 2 (`present=pixel`): and the red of its middle pixel.
#[cfg_attr(target_os = "macos", no_mangle)]
pub extern "C" fn lith_ui_debug_present() -> u32 {
    match words().value("present=") {
        Some("pixel") => 2,
        Some(other) => {
            eprintln!("lith: LITH_UI_DEBUG: present={other} is neither present nor present=pixel");
            0
        }
        None => words().has("present").into(),
    }
}
