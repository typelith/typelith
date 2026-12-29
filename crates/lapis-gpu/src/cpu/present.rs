//! Presenting a CPU framebuffer, the on-screen fallback without Vulkan: on headless CI machines, basic remote desktop, very old drivers or after Vulkan device loss,
//! the CPU reference with the same formulas ([`super::CpuBackend`]) draws, and its premultiplied RGBA8 is written in the platform bitmap's pixel order. There is no second GLES / DX12 pipeline.
//!
//! The platform kernels implement [`FrameSink`]:
//! - Linux: Wayland `wl_shm` double buffering (`ARGB8888` = little-endian BGRA, premultiplied → [`PixelLayout::Bgra8`]; `XRGB8888` → `Bgrx8`),
//!   X11 MIT-SHM / `PutImage` (24-bit ZPixmap → `Bgrx8`);
//! - Windows: `CreateDIBSection` (32-bit `BI_RGB`, top-down) + `BitBlt` → `Bgrx8` (premultiplied for `UpdateLayeredWindow` → `Bgra8`);
//! - Android: `ANativeWindow_lock` / `unlockAndPost` (`WINDOW_FORMAT_RGBA_8888` → `Rgba8`, `RGBX_8888` → `Rgbx8`).
//!
//! Admission is the same as for the Vulkan swapchain: the same [`crate::surface::SurfaceControl`] control word; if the phase does not admit, the whole frame is skipped.
#![forbid(unsafe_code)]

use super::CpuBackend;
use crate::backend::{Backend, BackendOptions, Error, Result};
use crate::scene::Scene;
use crate::surface::Stamp;
use crate::swapchain::SkipReason;

/// Pixel order of a platform bitmap (4 bytes per pixel). With A it is premultiplied; the X byte is written as 0xff (dropping alpha from a premultiplied color is compositing over black).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PixelLayout {
    Rgba8,
    Bgra8,
    Rgbx8,
    Bgrx8,
}

impl PixelLayout {
    pub const ALL: [PixelLayout; 4] = [PixelLayout::Rgba8, PixelLayout::Bgra8, PixelLayout::Rgbx8, PixelLayout::Bgrx8];

    fn swaps_rb(self) -> bool {
        matches!(self, PixelLayout::Bgra8 | PixelLayout::Bgrx8)
    }

    fn opaque(self) -> bool {
        matches!(self, PixelLayout::Rgbx8 | PixelLayout::Bgrx8)
    }
}

/// A writable bitmap lent by the kernel: `height` rows of `stride` bytes (≥ width × 4).
pub struct SinkBuffer<'a> {
    pub bytes: &'a mut [u8],
    pub stride: usize,
}

pub trait FrameSink {
    /// Current device pixel size of the window (0 = minimized)
    fn size(&self) -> (u32, u32);
    fn layout(&self) -> PixelLayout;
    /// Borrows a `width × height` bitmap. `Ok(None)`: none is free this frame (e.g. both `wl_shm` buffers are still held by the compositor); skip the frame.
    fn lock(&mut self, width: u32, height: u32) -> Result<Option<SinkBuffer<'_>>>;
    /// Hands in the bitmap just written and presents it (`unlockAndPost` / `attach + damage + commit` / `BitBlt` / `PutImage`); the whole frame is damaged.
    fn present(&mut self) -> Result<()>;
}

/// Converts premultiplied RGBA8 (tightly packed) to `layout` into `dst` with row pitch `stride`.
pub fn write_pixels(src: &[u8], width: u32, height: u32, layout: PixelLayout, dst: &mut [u8], stride: usize) -> Result<()> {
    let row = width as usize * 4;
    if src.len() != row * height as usize {
        return Err(Error::Invalid(format!("source {} bytes for {width}×{height}", src.len())));
    }
    if stride < row || (height > 0 && dst.len() < stride * (height as usize - 1) + row) {
        return Err(Error::Invalid(format!("sink buffer {} bytes, stride {stride} for {width}×{height}", dst.len())));
    }
    let (swap, opaque) = (layout.swaps_rb(), layout.opaque());
    for (y, s) in src.chunks_exact(row.max(1)).take(height as usize).enumerate() {
        let d = &mut dst[y * stride..y * stride + row];
        if !swap && !opaque {
            d.copy_from_slice(s);
            continue;
        }
        for (dp, sp) in d.as_chunks_mut::<4>().0.iter_mut().zip(s.as_chunks::<4>().0) {
            let (r, b) = if swap { (sp[2], sp[0]) } else { (sp[0], sp[2]) };
            dp[0] = r;
            dp[1] = sp[1];
            dp[2] = b;
            dp[3] = if opaque { 0xff } else { sp[3] };
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Presented,
    Skipped(SkipReason),
}

/// CPU presenter: a [`CpuBackend`] that draws at the scene size and hands the result to the kernel bitmap.
pub struct CpuPresenter {
    backend: CpuBackend,
}

impl CpuPresenter {
    pub fn new(opts: &BackendOptions) -> CpuPresenter {
        CpuPresenter { backend: CpuBackend::new(opts) }
    }

    /// Atlas and image uploads go through [`Backend`] as usual (same as Vulkan / Metal).
    pub fn backend(&mut self) -> &mut CpuBackend {
        &mut self.backend
    }

    /// Draws and presents one frame. `stamp` is the control word read at the start of the frame: when the surface must be released, returns `Skipped(Retired)` (the CPU side has no device objects to release;
    /// the caller still calls `ack_drained`). The compositor thread decides the scene size (during a resize, transition frames keep the old size); if it differs from the window, the kernel bitmap crops or stretches.
    pub fn present(&mut self, stamp: Stamp, scene: &Scene, sink: &mut dyn FrameSink) -> Result<Outcome> {
        if stamp.phase.must_release() {
            return Ok(Outcome::Skipped(SkipReason::Retired));
        }
        if !stamp.admits_gpu() {
            return Ok(Outcome::Skipped(SkipReason::NotAdmitted));
        }
        let (ww, wh) = sink.size();
        if ww == 0 || wh == 0 || scene.width == 0 || scene.height == 0 {
            return Ok(Outcome::Skipped(SkipReason::Minimized));
        }
        if self.backend.size() != (scene.width, scene.height) {
            self.backend.resize(scene.width, scene.height)?;
        }
        self.backend.render(scene)?;
        let layout = sink.layout();
        let Some(buf) = sink.lock(scene.width, scene.height)? else {
            return Ok(Outcome::Skipped(SkipReason::NoBuffer));
        };
        write_pixels(self.backend.pixels(), scene.width, scene.height, layout, buf.bytes, buf.stride)?;
        sink.present()?;
        Ok(Outcome::Presented)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn swizzles_with_stride_and_forces_opaque() {
        // 2×2: premultiplied half-transparent red, opaque green, fully transparent, opaque blue
        let src = [128, 0, 0, 128, 0, 255, 0, 255, 0, 0, 0, 0, 0, 0, 255, 255];
        let stride = 2 * 4 + 3;
        let mut dst = vec![0xaa; stride * 2];
        write_pixels(&src, 2, 2, PixelLayout::Bgra8, &mut dst, stride).unwrap();
        assert_eq!(&dst[..8], &[0, 0, 128, 128, 0, 255, 0, 255]);
        assert_eq!(&dst[8..11], &[0xaa; 3], "row padding untouched");
        assert_eq!(&dst[11..19], &[0, 0, 0, 0, 255, 0, 0, 255]);
        write_pixels(&src, 2, 2, PixelLayout::Rgbx8, &mut dst, stride).unwrap();
        assert_eq!(&dst[..8], &[128, 0, 0, 255, 0, 255, 0, 255]);
        assert_eq!(&dst[11..19], &[0, 0, 0, 255, 0, 0, 255, 255]);
        write_pixels(&src, 2, 2, PixelLayout::Bgrx8, &mut dst, stride).unwrap();
        assert_eq!(&dst[..4], &[0, 0, 128, 255]);
        write_pixels(&src, 2, 2, PixelLayout::Rgba8, &mut dst, stride).unwrap();
        assert_eq!(&dst[..8], &src[..8]);
        assert_eq!(&dst[11..19], &src[8..]);
        // Buffer too small, stride too small, source size mismatch: argument errors
        assert!(write_pixels(&src, 2, 2, PixelLayout::Rgba8, &mut dst[..stride + 7], stride).is_err());
        assert!(write_pixels(&src, 2, 2, PixelLayout::Rgba8, &mut dst, 7).is_err());
        assert!(write_pixels(&src[..12], 2, 2, PixelLayout::Rgba8, &mut dst, stride).is_err());
        // The last row needs no padding
        let mut tight = vec![0; stride + 8];
        write_pixels(&src, 2, 2, PixelLayout::Rgba8, &mut tight, stride).unwrap();
    }
}
