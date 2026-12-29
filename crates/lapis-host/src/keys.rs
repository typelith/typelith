//! Input kinds and key ids shared by the Rust kernels (Linux, Android) with
//! the Darwin hosts and app.ts's platformKey: a Unicode scalar for printable
//! keys, 0x110000 + n for named keys (macos.m `K_*`). Modifier bits: Shift 1,
//! Control 2, Alt 4, Meta 8.
#![allow(dead_code)] // each kernel uses its own subset

/// Input kinds shared with the Darwin hosts (macos.m `IN_*`).
pub const IN_MOVE: u32 = 16;
pub const IN_DOWN: u32 = 17;
pub const IN_UP: u32 = 18;
pub const IN_WHEEL: u32 = 19;
pub const IN_KEYDOWN: u32 = 20;
pub const IN_KEYUP: u32 = 21;
pub const IN_CANCEL: u32 = 23;
/// No input itself: TS answers it once it has handled everything before it (`edit_route::Router`). `a` is the token.
pub const IN_BARRIER: u32 = 29;
/// The user asked the window to close (`WindowHostEndpoint::request_close`), after everything before it. TS then asks the app.
pub const IN_CLOSE: u32 = 31;

include!("key_ids.rs");

pub(crate) const SHIFT: u32 = 1;
pub(crate) const CONTROL: u32 = 2;
pub(crate) const ALT: u32 = 4;
pub(crate) const META: u32 = 8;
/// A keydown that only runs the default action of a press that TS has seen (edit_route, macos.m).
pub(crate) const KEY_DEFAULT_ONLY: u32 = 0x800;
/// A release made up for a key that was down when the window lost the keyboard: it activates nothing (input.ts).
pub(crate) const KEY_LET_GO: u32 = 0x1000;

/// The character that command shortcuts match: the layout's own, or, where it gives no Latin one (Russian, Greek, ...),
/// the US letter at the key's place (`physical`, 0 for a key that is no letter). The key's id and text stay the layout's.
pub(crate) fn command_base(layout: u32, physical: u32) -> u32 {
    let letter = char::from_u32(physical).is_some_and(|c| c.is_ascii_lowercase());
    if letter && (layout == 0 || layout >= 128) { physical } else { layout }
}

/// Modifier bit of a modifier key id, 0 for other keys.
pub(crate) fn modifier_bit(key: u32) -> u32 {
    match key {
        K_SHIFT => SHIFT,
        K_CONTROL => CONTROL,
        K_ALT => ALT,
        K_META => META,
        _ => 0,
    }
}

