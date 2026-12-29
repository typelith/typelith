//! GPU side of the compositor thread.
//!
//! - [`prim`]: primitives (GPUI style, instanced, `#[repr(C)]`, byte-identical to the shaders' std430 structs).
//! - [`scene`]: scene building (draw order, offscreen layers, batching and optional reordering).
//! - [`backend`]: the backend interface.
//! - [`cpu`]: CPU reference backend with the same formulas (deterministic; the golden reference GPU backends are compared with).
//! - [`math`]: formulas shared by the backends (SDF, erf shadow, sampling).
//! - [`image`]: mip chain and level selection.
//! - [`path_atlas`]: allocation in the path mask atlas.
//! - [`surface`] / [`swapchain`]: generation control word of the on-screen surface and swapchain lifecycle (independent of platform and Vulkan);
//!   `vulkan::swapchain` creates / recreates / presents by it, and [`cpu::present`] presents a CPU framebuffer when there is no Vulkan.

#![deny(unsafe_code)]

#[cfg(all(feature = "metal", target_vendor = "apple"))]
#[allow(unsafe_code)]
mod apple_metal;
pub mod backend;
pub mod cpu;
pub mod num;
pub mod image;
pub mod layer_pool;
pub mod math;
pub mod path_atlas;
#[cfg(all(feature = "metal", any(target_os = "macos", target_os = "ios")))]
#[allow(unsafe_code)]
pub mod metal;
#[allow(unsafe_code)]
pub mod prim;
#[cfg(any(feature = "vulkan", test))]
mod retained;
pub mod scene;
pub mod surface;
pub mod swapchain;
#[cfg(feature = "vulkan")]
#[allow(unsafe_code)]
pub mod vulkan;

pub use backend::{AtlasKind, AtlasRect, Backend, BackendOptions, Error, FrameStats, Result};
pub use prim::*;
pub use path_atlas::PathAtlas;
pub use scene::{Batch, LayerDesc, Order, Pass, PathCover, Scene, SceneBuilder, Target, TextureId};

/// FNV-1a of a framebuffer (same checksum as in the compositor tests).
pub fn fnv1a(bytes: &[u8]) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for b in bytes {
        h = (h ^ *b as u32).wrapping_mul(16777619);
    }
    h
}
