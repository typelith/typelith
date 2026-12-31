//! Vulkan swapchain lifecycle and on-screen golden frames. The surface is VK_EXT_headless_surface (no window system; lavapipe has it);
//! real windows of the kernels (Wayland / X11 / Win32 / Android) are covered by their window tests.
//!
//! The on-screen frame (the swapchain image read back before present) must be bit-identical to `read_back` of the offscreen main target, which tests/gpu.rs already compares with the CPU reference
//! within a tolerance, and the CPU reference checksum is a pinned golden value.
//!
//! Without Vulkan or a headless surface these do not run and each prints `NOT-RUN environment <test name>`; with `LITH_UI_TEST_REQUIRE_GPU=1` they fail instead.
#![cfg(feature = "vulkan")]

use ash::vk;
#[path = "common/demo.rs"]
mod demo;
#[path = "common/not_run.rs"]
mod not_run;
use demo::SCENES;
use lapis_gpu::surface::{Phase, SurfaceControl};
use lapis_gpu::swapchain::SkipReason;
use lapis_gpu::vulkan::swapchain::{Outcome, RawWindow, WindowKind};
use lapis_gpu::vulkan::VulkanBackend;
use lapis_gpu::*;

fn opts(w: u32, h: u32) -> BackendOptions {
    BackendOptions { width: w, height: h, mono_atlas: 256, poly_atlas: 64, path_atlas: 128, ..BackendOptions::default() }
}

fn unavailable(why: &str) -> Option<VulkanBackend> {
    if std::env::var("LITH_UI_TEST_REQUIRE_GPU").map(|v| v == "1").unwrap_or(false) {
        panic!("LITH_UI_TEST_REQUIRE_GPU=1 but a headless Vulkan swapchain is unavailable: {why}");
    }
    not_run::not_run(format_args!("no Vulkan device with a headless swapchain ({why})"));
    None
}

fn headless(w: u32, h: u32) -> Option<VulkanBackend> {
    let mut b = match VulkanBackend::with_windows(&opts(w, h), &[WindowKind::Headless]) {
        Ok(b) => b,
        Err(Error::Unavailable(why)) => return unavailable(&why),
        Err(e) => panic!("vulkan backend: {e}"),
    };
    match b.set_window(Some(RawWindow::Headless)) {
        Ok(()) => {}
        Err(Error::Unavailable(why)) => return unavailable(&why),
        Err(e) => panic!("set_window: {e}"),
    }
    demo::upload_textures(&mut b).unwrap();
    Some(b)
}

/// Bytes in swapchain format → RGBA
fn to_rgba(format: vk::Format, mut px: Vec<u8>) -> Vec<u8> {
    match format {
        vk::Format::R8G8B8A8_UNORM => {}
        vk::Format::B8G8R8A8_UNORM => px.as_chunks_mut::<4>().0.iter_mut().for_each(|p| p.swap(0, 2)),
        f => panic!("unexpected swapchain format {}", f.as_raw()),
    }
    px
}

/// Crops the top-left w × h (row width stride_w pixels)
fn crop(px: &[u8], stride_w: u32, w: u32, h: u32) -> Vec<u8> {
    (0..h as usize).flat_map(|y| px[y * stride_w as usize * 4..][..w as usize * 4].iter().copied()).collect()
}

fn present_captured(vk: &mut VulkanBackend, c: &SurfaceControl, window: (u32, u32), scene: &Scene) -> (Outcome, Vec<u8>) {
    vk.capture_next_present();
    let out = vk.present_frame(c.load(), window, scene).unwrap();
    let (_, extent, format, _) = vk.swapchain_info().expect("swapchain");
    assert_eq!(extent, window, "headless surfaces take the window size");
    (out, to_rgba(format, vk.take_captured().expect("headless swapchain images support TRANSFER_SRC on lavapipe")))
}

#[test]
fn swapchain_frames_equal_the_offscreen_golden() {
    let Some(mut vk) = headless(64, 64) else { return };
    let c = SurfaceControl::new();
    c.attach();
    c.set_phase(Phase::Active).unwrap();
    let mut generation = 0;
    // Two passes: RGBA swapchain (vkCmdCopyImage) and BGRA (vkCmdBlitImage swaps the order); without BGRA on the surface the second is still RGBA
    for (pass, (name, f)) in SCENES.iter().chain(SCENES.iter()).enumerate() {
        if pass == SCENES.len() {
            vk.prefer_bgra(true);
        }
        let scene = f(Order::Reorder);
        let window = (scene.width, scene.height);
        let (out, shown) = present_captured(&mut vk, &c, window, &scene);
        let Outcome::Presented { generation: g, .. } = out else { panic!("{name}: {out:?}") };
        assert!(g == generation || g == generation + 1, "{name}: one recreate per size change");
        generation = g;
        assert!(shown == vk.read_back().unwrap(), "{name}: the presented image differs from the offscreen frame");
        eprintln!("{name}: {}×{} presented by {} (swapchain generation {g}, format {})", window.0, window.1, vk.device_name(), vk.swapchain_info().unwrap().2.as_raw());
    }
}

#[test]
fn swapchain_lifecycle() {
    let Some(mut vk) = headless(64, 64) else { return };
    let scene = demo::scene_quads(Order::Painter);
    let window = (scene.width, scene.height);
    let c = SurfaceControl::new();
    let e = c.attach();
    // Attached: no frames yet
    assert_eq!(vk.present_frame(c.load(), window, &scene).unwrap(), Outcome::Skipped(SkipReason::NotAdmitted));
    assert!(vk.swapchain_info().is_none());
    c.set_phase(Phase::Active).unwrap();
    for _ in 0..4 {
        assert!(matches!(vk.present_frame(c.load(), window, &scene).unwrap(), Outcome::Presented { generation: 1, .. }));
    }
    // Resize: recreate (generation 2); the scene is still the old size (a transition frame): copy the overlap, fill the rest with the scene background, no stretch
    c.set_phase(Phase::Resizing).unwrap();
    let wide = (window.0 + 24, window.1 + 8);
    let (out, shown) = present_captured(&mut vk, &c, wide, &scene);
    assert!(matches!(out, Outcome::Presented { generation: 2, .. }), "{out:?}");
    let frame = vk.read_back().unwrap();
    assert!(crop(&shown, wide.0, window.0, window.1) == frame);
    let clear = 0xf3f4f6ff_u32.to_be_bytes(); // demo.rs, BG
    assert!(shown.as_chunks::<4>().0.iter().enumerate().all(|(i, p)| (i as u32 % wide.0) < window.0 && (i as u32 / wide.0) < window.1 || p == &clear));
    c.set_phase(Phase::Active).unwrap();
    // Size returns: recreate once more; minimized: no recreate, no present
    assert!(matches!(vk.present_frame(c.load(), window, &scene).unwrap(), Outcome::Presented { generation: 3, .. }));
    assert_eq!(vk.present_frame(c.load(), (0, 0), &scene).unwrap(), Outcome::Skipped(SkipReason::Minimized));
    assert!(matches!(vk.present_frame(c.load(), window, &scene).unwrap(), Outcome::Presented { generation: 3, .. }));
    // Occluded / background: the swapchain stays, no frames
    c.set_phase(Phase::Occluded).unwrap();
    assert_eq!(vk.present_frame(c.load(), window, &scene).unwrap(), Outcome::Skipped(SkipReason::NotAdmitted));
    assert_eq!(vk.swapchain_info().unwrap().0, 3);
    c.set_phase(Phase::Active).unwrap();
    // Two-phase shutdown: the main thread invalidates (no join); T0 releases swapchain and surface in this frame and acknowledges
    let gone = c.invalidate();
    assert_eq!(vk.present_frame(c.load(), window, &scene).unwrap(), Outcome::Skipped(SkipReason::Retired));
    assert!(vk.swapchain_info().is_none());
    assert!(c.ack_drained(gone));
    assert!(c.wait_drained(gone, std::time::Duration::ZERO));
    c.destroy();
    assert_eq!(vk.present_frame(c.load(), window, &scene).unwrap(), Outcome::Skipped(SkipReason::Retired));
    // New native surface (new epoch): new VkSurfaceKHR + new swapchain
    let e2 = c.attach();
    assert!(e2 > gone && gone > e);
    c.set_phase(Phase::Active).unwrap();
    let (out, shown) = present_captured(&mut vk, &c, window, &scene);
    assert!(matches!(out, Outcome::Presented { generation: 4, .. }), "{out:?}");
    assert!(shown == vk.read_back().unwrap());
    // Release works with no frame to draw; repeated calls are harmless and a new epoch still creates
    let gone = c.invalidate();
    vk.retire();
    vk.retire();
    assert!(vk.swapchain_info().is_none());
    assert!(c.ack_drained(gone));
    c.attach();
    c.set_phase(Phase::Active).unwrap();
    assert!(matches!(vk.present_frame(c.load(), window, &scene).unwrap(), Outcome::Presented { generation: 5, .. }));
    // Offscreen rendering is unaffected by the swapchain
    vk.render(&scene).unwrap();
    vk.set_window(None).unwrap();
    assert!(vk.swapchain_info().is_none());
    assert!(matches!(vk.present_frame(c.load(), window, &scene), Err(Error::Invalid(_))));
}

#[test]
fn offscreen_backend_has_no_surfaces() {
    let mut vk = match VulkanBackend::new(&opts(8, 8)) {
        Ok(b) => b,
        Err(Error::Unavailable(why)) => {
            unavailable(&why);
            return;
        }
        Err(e) => panic!("{e}"),
    };
    assert!(matches!(vk.set_window(Some(RawWindow::Headless)), Err(Error::Unavailable(_))));
    let c = SurfaceControl::new();
    let scene = SceneBuilder::new(8, 8, Rgba::from_u32(0xff), Order::Painter).finish();
    assert!(matches!(vk.present_frame(c.load(), (8, 8), &scene), Err(Error::Invalid(_))));
}
