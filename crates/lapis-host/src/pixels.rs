//! Pixel words shared by the CPU presenters (Wayland / X11 shm, Win32 DIB).

/// Premultiplied RGBA8 (memory R, G, B, A) to the little-endian `0xAARRGGBB` word that
/// `WL_SHM_FORMAT_ARGB8888`, 24/32-bit TrueColor X visuals and a 32-bit `BI_RGB` DIB read (memory B, G, R, A).
#[cfg_attr(not(any(target_os = "linux", windows)), allow(dead_code))]
pub(crate) fn to_bgra(v: u32) -> u32 {
    (v & 0xff00_ff00) | ((v & 0xff) << 16) | ((v >> 16) & 0xff)
}

#[cfg(test)]
mod tests {
    #[test]
    fn rgba_swizzles_to_bgra_memory_order() {
        let rgba = u32::from_le_bytes([0x11, 0x22, 0x33, 0x44]);
        assert_eq!(super::to_bgra(rgba).to_le_bytes(), [0x33, 0x22, 0x11, 0x44]);
    }
}
