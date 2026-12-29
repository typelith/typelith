#![forbid(unsafe_code)]

mod a11y;
mod clipboard;
mod compositor;
// The two platforms retain their own lock/effect ordering in read and write.
macro_rules! edit_forward {
    ($name:ident($($arg:ident: $ty:ty),*) $(-> $ret:ty)? => $access:ident.$method:ident) => {
        fn $name(&self, $($arg: $ty),*) $(-> $ret)? {
            self.$access(|t| t.$method($($arg),*))
        }
    };
}

mod edit;
mod editable;
mod edit_ios;
mod path;
mod resources;
mod scene;
mod segments;
mod ui;
mod values;
#[cfg(test)]
mod frame_tests;

#[cfg(target_os = "macos")]
#[doc(hidden)]
pub use edit::{mac_text_protocol, mac_editable_window};

pub use clipboard::{clipboard_offers, clipboard_read_kind};
pub use compositor::{create_lapis_host, LapisCompositor};

/// Preserve the original f64 → saturating i64 → low u32 conversion for
/// protocol values. Node handles do not use it: `NodeHandle::from_number` keeps their full generation and slot.
pub(super) fn word(value: f64) -> u32 {
    value as i64 as u32
}

fn transport_error(error: crate::transport::Error) -> String {
    format!("lapis: {error:?}")
}

/// Queue the refresh on the owning isolate, outside the patch transaction.
/// An idle subscription must never keep a step-mode application running.
#[cfg(feature = "runtime")]
#[lith::export]
pub fn on_hot_reload(scope: &mut lith::Scope<'_>, notify: lith::Port<f64>) -> lith::Result<()> {
    notify.unref(scope)?;
    let port = notify.clone();
    if !lith::runtime::isolate::register_hot_reload(move || port.post(0.0)) {
        notify.close(scope)?;
    }
    Ok(())
}
