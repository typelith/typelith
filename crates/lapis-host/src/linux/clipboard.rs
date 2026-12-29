//! Linux backend selection for `crate::clipboard`: `LITH_CLIPBOARD=x11|wayland|none` forces one; otherwise Wayland's
//! ext-data-control-v1 when the compositor offers it, else X11 (also under Xwayland), else none.
use crate::clipboard::Backend;
use std::sync::OnceLock;

pub(super) mod x11;
pub(super) mod wayland;
mod mime;

static SYSTEM: OnceLock<Option<Box<dyn Backend>>> = OnceLock::new();

pub(crate) fn system() -> Option<&'static dyn Backend> {
    SYSTEM.get_or_init(open).as_deref()
}

fn open() -> Option<Box<dyn Backend>> {
    let forced = std::env::var("LITH_CLIPBOARD").unwrap_or_default();
    let set = |k: &str| std::env::var_os(k).is_some_and(|v| !v.is_empty());
    let wayland = || wayland::open().map(|b| Box::new(b) as Box<dyn Backend>);
    let x11 = || x11::open().map(|b| Box::new(b) as Box<dyn Backend>);
    match forced.as_str() {
        "none" => None,
        "wayland" => wayland(),
        "x11" => x11(),
        _ => {
            if set("WAYLAND_DISPLAY") {
                if let Some(b) = wayland() {
                    return Some(b);
                }
            }
            if set("DISPLAY") { x11() } else { None }
        }
    }
}
