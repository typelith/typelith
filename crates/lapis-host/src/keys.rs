//! Input kinds and key ids shared by the Rust kernels (Linux, Android) with
//! the Darwin hosts and app.ts's platformKey: a Unicode scalar for printable
//! keys, 0x110000 + n for named keys (macos.m `K_*`). Modifier bits: Shift 1,
//! Control 2, Alt 4, Meta 8.
#![allow(dead_code)] // each kernel uses its own subset

include!("key_ids.rs");
include!("keys_wire.gen.rs");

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

