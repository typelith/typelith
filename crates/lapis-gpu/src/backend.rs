//! Backend interface. The compositor thread (crates/lapis) draws only through it: after creation it uploads atlas regions and images, then submits one [`Scene`] per frame.
//! Implementations: [`crate::cpu::CpuBackend`] (CPU reference with the same formulas, all platforms; also the on-screen fallback without Vulkan) and `crate::metal::MetalBackend` (macOS / iOS).
//! The Vulkan backend is enabled by the vulkan feature.

use crate::scene::Scene;
use std::fmt;

/// Atlas kind: mono (R8, coverage of glyphs and icons) and color (BGRA8, premultiplied; color icons / emoji and other small images).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum AtlasKind {
    Mono,
    Poly,
}

impl AtlasKind {
    pub fn bytes_per_pixel(self) -> usize {
        match self {
            AtlasKind::Mono => 1,
            AtlasKind::Poly => 4,
        }
    }
}

/// A region of an atlas (texels).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AtlasRect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

#[derive(Clone, Debug)]
pub struct BackendOptions {
    pub width: u32,
    pub height: u32,
    /// Side length of the two atlases (square, zeroed at creation)
    pub mono_atlas: u32,
    pub poly_atlas: u32,
    /// Initial side length of the path mask atlas (R8); the backend grows it when a scene uses more ([`crate::Scene::path_atlas_extent`])
    pub path_atlas: u32,
    /// Vulkan: the validation layer, where it is installed
    pub validation: bool,
    /// macOS: say on stderr when a frame was shown (1), and the red of its middle pixel (2)
    pub present: u32,
}

impl Default for BackendOptions {
    fn default() -> Self {
        BackendOptions { width: 800, height: 600, mono_atlas: 1024, poly_atlas: 512, path_atlas: 2048, validation: false, present: 0 }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct FrameStats {
    pub passes: u32,
    pub batches: u32,
    pub instances: u32,
    /// Wall time of recording + submit + waiting for the GPU (CPU reference: rasterizing)
    pub micros: u64,
}

#[derive(Debug)]
pub enum Error {
    /// No usable implementation on this machine (no libvulkan, no device...): tests skip on this
    Unavailable(String),
    /// Invalid call arguments (atlas region out of range, pixels of the wrong size)
    Invalid(String),
    /// Device errors (VkResult and the like)
    Device(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Unavailable(s) => write!(f, "unavailable: {s}"),
            Error::Invalid(s) => write!(f, "invalid: {s}"),
            Error::Device(s) => write!(f, "device: {s}"),
        }
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

/// Reserve an RGBA8 target without changing the last frame. Windowed Metal
/// only initializes this memory when a readback is requested.
pub fn reserve_frame(pixels: &mut Vec<u32>, width: i32, height: i32) -> Result<usize> {
    if width <= 0 || height <= 0 {
        return Err(Error::Invalid(format!("target size {width}×{height}")));
    }
    reserve_storage(pixels, width as u32, height as u32, 1)
}

pub(crate) fn reserve_storage<T>(pixels: &mut Vec<T>, width: u32, height: u32, channels: usize) -> Result<usize> {
    // Match the surface and Metal extent bounds before multiplying. The
    // reference raster uses signed 32-bit pixel indices.
    if !(1..=16384).contains(&width) || !(1..=16384).contains(&height) {
        return Err(Error::Invalid(format!("target size {width}×{height}")));
    }
    let len = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(channels))
        .ok_or_else(|| Error::Invalid(format!("target size {width}×{height}")))?;
    pixels.try_reserve_exact(len.saturating_sub(pixels.len()))
        .map_err(|e| Error::Device(format!("frame allocation: {e}")))?;
    Ok(len)
}

pub trait Backend {
    fn name(&self) -> String;
    /// New size of the main target (device pixels). On failure the old target and its pixels are kept.
    fn resize(&mut self, width: u32, height: u32) -> Result<()>;
    fn size(&self) -> (u32, u32);
    /// Updates a region of an atlas: `bytes` row by row, tightly packed (R8 1 byte per texel; color atlas 4 bytes per texel, **BGRA** order, premultiplied).
    fn update_atlas(&mut self, kind: AtlasKind, rect: AtlasRect, bytes: &[u8]) -> Result<()>;
    /// Uploads an image (premultiplied RGBA8, row by row); the same id again replaces it. The mip chain is built on the CPU by [`crate::image::mip_chain`] (same for both backends).
    fn upload_image(&mut self, id: u32, width: u32, height: u32, rgba: &[u8]) -> Result<()>;
    fn release_image(&mut self, id: u32);
    /// The picture of [`TextureId::External`](crate::TextureId::External) `slot`: opaque RGBA8, replaced as a whole many times a second, so without
    /// mip levels. (Metal draws its own external textures.)
    fn upload_external(&mut self, slot: u32, width: u32, height: u32, rgba: &[u8]) -> Result<()>;
    fn release_external(&mut self, slot: u32);
    /// Draws one frame into the main target (offscreen). Presenting goes through each backend's own path: Vulkan `present_frame` (swapchain, `vulkan::swapchain`), Metal `render_to`, CPU `cpu::present`.
    fn render(&mut self, scene: &Scene) -> Result<FrameStats>;
    /// Reads the main target back: premultiplied RGBA8, row by row, tightly packed (for tests and golden frames).
    fn read_back(&mut self) -> Result<Vec<u8>>;
}

pub(crate) fn checked_byte_len(width: u32, height: u32, bpp: usize) -> Option<usize> {
    if width == 0 || height == 0 {
        return None;
    }
    (width as usize).checked_mul(height as usize)?.checked_mul(bpp)
}

pub(crate) fn check_image_bytes(id: u32, width: u32, height: u32, rgba: &[u8]) -> Result<usize> {
    let Some(want) = checked_byte_len(width, height, 4) else {
        return Err(Error::Invalid(format!("image {id}: {} bytes for {width}×{height}", rgba.len())));
    };
    if rgba.len() != want {
        return Err(Error::Invalid(format!("image {id}: {} bytes for {width}×{height}", rgba.len())));
    }
    Ok(want)
}

pub(crate) fn check_atlas(kind: AtlasKind, size: u32, rect: AtlasRect, bytes: &[u8]) -> Result<()> {
    if rect.x.checked_add(rect.w).is_none_or(|r| r > size) || rect.y.checked_add(rect.h).is_none_or(|b| b > size) {
        return Err(Error::Invalid(format!("atlas rect {rect:?} outside {size}²")));
    }
    let Some(want) = (rect.w as usize).checked_mul(rect.h as usize).and_then(|px| px.checked_mul(kind.bytes_per_pixel())) else {
        return Err(Error::Invalid(format!("atlas bytes {} for {rect:?}", bytes.len())));
    };
    if bytes.len() != want {
        return Err(Error::Invalid(format!("atlas bytes {} for {rect:?}", bytes.len())));
    }
    Ok(())
}

pub(crate) fn check_external(slot: u32, width: u32, height: u32, rgba: &[u8]) -> Result<()> {
    let Some(want) = checked_byte_len(width, height, 4) else {
        return Err(Error::Invalid(format!("external {slot}: {} bytes for {width}×{height}", rgba.len())));
    };
    if rgba.len() != want {
        return Err(Error::Invalid(format!("external {slot}: {} bytes for {width}×{height}", rgba.len())));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checked_dimension_validations_reject_overflowing_u32_extents() {
        assert!(matches!(check_image_bytes(1, 65536, 65536, &[]), Err(Error::Invalid(_))));
        assert!(matches!(check_image_bytes(1, u32::MAX, 2, &[0; 8]), Err(Error::Invalid(_))));
        assert!(matches!(check_external(0, 65536, 65536, &[]), Err(Error::Invalid(_))));
        assert!(matches!(
            check_atlas(AtlasKind::Poly, u32::MAX, AtlasRect { x: 0, y: 0, w: 65536, h: 65536 }, &[]),
            Err(Error::Invalid(_))
        ));
        assert!(matches!(
            check_atlas(AtlasKind::Mono, 1024, AtlasRect { x: u32::MAX, y: 0, w: 2, h: 1 }, &[0, 0]),
            Err(Error::Invalid(_))
        ));
        let mut fb = Vec::new();
        assert!(matches!(reserve_frame(&mut fb, -4, 4), Err(Error::Invalid(_))));
    }
}
