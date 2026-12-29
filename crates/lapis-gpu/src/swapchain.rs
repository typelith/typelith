//! Swapchain lifecycle: a state machine independent of platform and Vulkan, shared by Android (`ANativeWindow`), Linux (Wayland / X11)
//! and Windows (`HWND`). `vulkan::swapchain` (vulkan feature) creates, recreates, acquires, presents and releases by its decisions; it touches no device itself,
//! so it can be unit tested without a GPU.
//!
//! Each frame [`Lifecycle::begin_frame`] takes the [`Stamp`] (this frame's [`crate::surface::SurfaceControl`] word) and the window's current device pixel size
//! and returns a [`Plan`]:
//! - `Retire`: the surface is going away (`Invalidating` / `Drained` / `Destroyed`); release the swapchain and `VkSurfaceKHR`, then [`Lifecycle::retired`],
//!   then `SurfaceControl::ack_drained`;
//! - `Create`: no swapchain yet, or the kernel attached a native surface of a new epoch (the old one is replaced together with its `VkSurfaceKHR`);
//! - `Recreate`: same surface, but the size changed or the last acquire / present reported `SUBOPTIMAL` / `OUT_OF_DATE` (the old swapchain is `oldSwapchain`);
//! - `Acquire`: acquire an image as usual;
//! - `Skip`: this frame is not presented (phase does not admit, minimized to size 0, surface or device lost).
//!
//! For result classes see [`Status`]: a `SUBOPTIMAL` acquire still draws this frame and recreates after present; `OUT_OF_DATE` drops the frame and recreates next frame;
//! `SURFACE_LOST` waits for the kernel to attach a new surface (new epoch); `DEVICE_LOST` is terminal, and the caller switches to CPU presentation ([`crate::cpu::present`]) or rebuilds the backend.
#![forbid(unsafe_code)]

use crate::surface::Stamp;

/// Result of acquire / present (classified from VkResult).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Ok,
    Suboptimal,
    OutOfDate,
    /// Timeout or `NOT_READY`: no image this frame, not an error
    NotReady,
    SurfaceLost,
    DeviceLost,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SkipReason {
    /// The phase does not admit (`Attached` / `Inactive` / `Occluded` / `Backgrounded`)
    NotAdmitted,
    /// Window of size 0 (minimized): do not recreate; wait for the size to return
    Minimized,
    /// After `VK_ERROR_SURFACE_LOST_KHR` and before the kernel attaches a new epoch
    SurfaceLost,
    /// Device lost: switch to CPU presentation or rebuild the backend
    DeviceLost,
    /// The surface is released; waiting for a new epoch
    Retired,
    /// No free bitmap this frame (CPU presentation: all `wl_shm` buffers are still held by the compositor)
    NoBuffer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Plan {
    Skip(SkipReason),
    Retire,
    Create { epoch: u64, extent: (u32, u32) },
    Recreate { extent: (u32, u32) },
    Acquire,
}

/// After acquire: draw this frame, or drop it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AfterAcquire {
    Render,
    Drop,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum State {
    /// No swapchain (initial, or after release)
    Empty,
    Live,
    /// Has a swapchain, but it must be recreated before the next frame
    Stale,
    SurfaceLost,
    DeviceLost,
}

/// Swapchain generation: incremented on every create or recreate (a replaced swapchain is released after the fence of its last frame).
#[derive(Clone, Debug)]
pub struct Lifecycle {
    state: State,
    /// Surface epoch the swapchain belongs to (the epoch of `SurfaceControl`)
    epoch: u64,
    extent: (u32, u32),
    generation: u64,
    /// A SUBOPTIMAL acquire: draw, present, then recreate
    stale_after_present: bool,
}

impl Default for Lifecycle {
    fn default() -> Self {
        Lifecycle::new()
    }
}

impl Lifecycle {
    pub fn new() -> Lifecycle {
        Lifecycle { state: State::Empty, epoch: 0, extent: (0, 0), generation: 0, stale_after_present: false }
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    pub fn extent(&self) -> (u32, u32) {
        self.extent
    }

    /// Currently holds a swapchain (something to release on `Retire`)
    pub fn holds_swapchain(&self) -> bool {
        matches!(self.state, State::Live | State::Stale)
    }

    pub fn device_lost(&self) -> bool {
        self.state == State::DeviceLost
    }

    pub fn begin_frame(&mut self, stamp: Stamp, window: (u32, u32)) -> Plan {
        if self.state == State::DeviceLost {
            return Plan::Skip(SkipReason::DeviceLost);
        }
        if stamp.phase.must_release() {
            // Swapchain and VkSurfaceKHR belong to the old native surface: with a lost surface only the VkSurfaceKHR remains to release
            return if self.state == State::Empty { Plan::Skip(SkipReason::Retired) } else { Plan::Retire };
        }
        let new_surface = self.state == State::Empty || stamp.epoch != self.epoch;
        if self.state == State::SurfaceLost && !new_surface {
            return Plan::Skip(SkipReason::SurfaceLost);
        }
        if !stamp.admits_gpu() {
            return Plan::Skip(SkipReason::NotAdmitted);
        }
        if window.0 == 0 || window.1 == 0 {
            return Plan::Skip(SkipReason::Minimized);
        }
        if new_surface {
            // Create releases the previous surface even if the build fails.
            self.state = State::Empty;
            self.epoch = stamp.epoch;
            return Plan::Create { epoch: stamp.epoch, extent: window };
        }
        if self.state == State::Stale || self.extent != window {
            return Plan::Recreate { extent: window };
        }
        Plan::Acquire
    }

    /// After a successful create (`Create`) or recreate (`Recreate`). `window` is the window size in that `Plan` (not the clamped, rotated image size):
    /// the next frame compares window sizes, so a surface giving a fixed `currentExtent` is not recreated every frame.
    pub fn created(&mut self, epoch: u64, window: (u32, u32)) {
        self.state = State::Live;
        self.epoch = epoch;
        self.extent = window;
        self.generation += 1;
        self.stale_after_present = false;
    }

    /// Create or recreate failed (e.g. `VK_ERROR_SURFACE_LOST_KHR` or a device error).
    pub fn create_failed(&mut self, status: Status) {
        self.mark_stale();
        self.on_present(status);
    }

    /// A setting changed (e.g. the format preference): recreate next frame if there is a swapchain.
    pub fn mark_stale(&mut self) {
        if self.state == State::Live {
            self.state = State::Stale;
        }
    }

    /// Swapchain and surface are released.
    pub fn retired(&mut self) {
        if self.state != State::DeviceLost {
            self.state = State::Empty;
        }
        self.stale_after_present = false;
    }

    pub fn on_acquire(&mut self, status: Status) -> AfterAcquire {
        match status {
            Status::Ok | Status::Suboptimal => {
                self.stale_after_present = status == Status::Suboptimal;
                AfterAcquire::Render
            }
            _ => {
                self.on_present(status);
                AfterAcquire::Drop
            }
        }
    }

    pub fn on_present(&mut self, status: Status) {
        match status {
            Status::Ok | Status::NotReady => {}
            Status::Suboptimal | Status::OutOfDate => self.mark_stale(),
            Status::SurfaceLost => self.state = State::SurfaceLost,
            Status::DeviceLost => self.state = State::DeviceLost,
        }
        if std::mem::take(&mut self.stale_after_present) && self.state == State::Live {
            self.state = State::Stale;
        }
    }

}

/// Surface rotation (the four rotations of `VkSurfaceTransformFlagBitsKHR`; mirrored ones are unused).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rotation {
    Identity,
    Rotate90,
    Rotate180,
    Rotate270,
}

impl Rotation {
    /// Swapchain image size: width and height swap at 90 / 270 degrees (Android hardware pre-rotation).
    pub fn image_extent(self, window: (u32, u32)) -> (u32, u32) {
        match self {
            Rotation::Rotate90 | Rotation::Rotate270 => (window.1, window.0),
            _ => window,
        }
    }
}

/// Chooses `preTransform`: `current` is `currentTransform`. Presentation blits the main target into the swapchain image (see vulkan::swapchain);
/// a blit can do 180 degrees (flip both axes) but not transpose, so at 90 / 270 it uses `Identity` (the system compositor rotates: slower but correct) or `Rotate180`;
/// returns `None` when neither `Identity` nor `Rotate180` is supported (the backend treats the surface as unsupported and uses CPU presentation).
pub fn choose_rotation(current: Rotation, supported: &[Rotation]) -> Option<Rotation> {
    match current {
        Rotation::Identity | Rotation::Rotate180 if supported.contains(&current) => Some(current),
        _ if supported.contains(&Rotation::Identity) => Some(Rotation::Identity),
        _ if supported.contains(&Rotation::Rotate180) => Some(Rotation::Rotate180),
        _ => None,
    }
}

/// Swapchain image size: the surface's fixed value when given (`currentExtent` not 0xFFFFFFFF), else the window size clamped to `[min, max]`.
pub fn choose_extent(current: (u32, u32), min: (u32, u32), max: (u32, u32), window: (u32, u32)) -> (u32, u32) {
    if current.0 != u32::MAX && current.1 != u32::MAX {
        return current;
    }
    (window.0.clamp(min.0, max.0.max(min.0)), window.1.clamp(min.1, max.1.max(min.1)))
}

/// Image count: `min + 1` (with FIFO one is shown, one queued, one being drawn), not above `max` (0 = unlimited).
pub fn choose_image_count(min: u32, max: u32) -> u32 {
    let want = min.max(1) + 1;
    if max == 0 {
        want
    } else {
        want.min(max)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::surface::{Phase, SurfaceControl};

    fn st(epoch: u64, phase: Phase) -> Stamp {
        Stamp { epoch, phase }
    }

    #[test]
    fn create_acquire_resize_and_minimize() {
        let mut l = Lifecycle::new();
        assert_eq!(l.begin_frame(st(0, Phase::Destroyed), (100, 50)), Plan::Skip(SkipReason::Retired));
        assert_eq!(l.begin_frame(st(1, Phase::Attached), (100, 50)), Plan::Skip(SkipReason::NotAdmitted));
        assert_eq!(l.begin_frame(st(1, Phase::Active), (100, 50)), Plan::Create { epoch: 1, extent: (100, 50) });
        l.created(1, (100, 50));
        assert_eq!(l.generation(), 1);
        assert_eq!(l.begin_frame(st(1, Phase::Active), (100, 50)), Plan::Acquire);
        assert_eq!(l.on_acquire(Status::Ok), AfterAcquire::Render);
        l.on_present(Status::Ok);
        assert_eq!(l.begin_frame(st(1, Phase::Resizing), (120, 50)), Plan::Recreate { extent: (120, 50) });
        l.created(1, (120, 50));
        assert_eq!(l.generation(), 2);
        assert_eq!(l.begin_frame(st(1, Phase::Active), (0, 50)), Plan::Skip(SkipReason::Minimized));
        assert_eq!(l.begin_frame(st(1, Phase::Active), (120, 50)), Plan::Acquire, "restoring the same size needs no recreate");
        // The surface gives a fixed size: not recreated every frame
        assert_eq!(l.begin_frame(st(1, Phase::Active), (121, 50)), Plan::Recreate { extent: (121, 50) });
        l.created(1, (121, 50));
        assert_eq!(l.begin_frame(st(1, Phase::Active), (121, 50)), Plan::Acquire);
    }

    #[test]
    fn suboptimal_renders_then_recreates_and_out_of_date_drops() {
        let mut l = Lifecycle::new();
        l.created(1, (10, 10));
        assert_eq!(l.begin_frame(st(1, Phase::Active), (10, 10)), Plan::Acquire);
        assert_eq!(l.on_acquire(Status::Suboptimal), AfterAcquire::Render);
        assert_eq!(l.begin_frame(st(1, Phase::Active), (10, 10)), Plan::Acquire, "still live until the frame is presented");
        l.on_present(Status::Ok);
        assert_eq!(l.begin_frame(st(1, Phase::Active), (10, 10)), Plan::Recreate { extent: (10, 10) });
        l.created(1, (10, 10));
        assert_eq!(l.on_acquire(Status::OutOfDate), AfterAcquire::Drop);
        assert_eq!(l.begin_frame(st(1, Phase::Active), (10, 10)), Plan::Recreate { extent: (10, 10) });
        l.created(1, (10, 10));
        assert_eq!(l.on_acquire(Status::NotReady), AfterAcquire::Drop);
        assert_eq!(l.begin_frame(st(1, Phase::Active), (10, 10)), Plan::Acquire, "a timeout is not an error");
        l.on_acquire(Status::Ok);
        l.on_present(Status::Suboptimal);
        assert_eq!(l.begin_frame(st(1, Phase::Active), (10, 10)), Plan::Recreate { extent: (10, 10) });
        l.created(1, (10, 10));
        l.on_acquire(Status::Ok);
        l.on_present(Status::OutOfDate);
        assert_eq!(l.begin_frame(st(1, Phase::Active), (10, 10)), Plan::Recreate { extent: (10, 10) });
        // Recreation failed (non-fatal): still recreate
        l.create_failed(Status::OutOfDate);
        assert_eq!(l.begin_frame(st(1, Phase::Active), (10, 10)), Plan::Recreate { extent: (10, 10) });
        assert_eq!(l.generation(), 4);
    }

    #[test]
    fn generation_stop_retires_and_new_epoch_creates() {
        let c = SurfaceControl::new();
        let mut l = Lifecycle::new();
        let e = c.attach();
        c.set_phase(Phase::Active).unwrap();
        assert_eq!(l.begin_frame(c.load(), (8, 8)), Plan::Create { epoch: e, extent: (8, 8) });
        l.created(e, (8, 8));
        // Paused phases keep the swapchain
        c.set_phase(Phase::Backgrounded).unwrap();
        assert_eq!(l.begin_frame(c.load(), (8, 8)), Plan::Skip(SkipReason::NotAdmitted));
        assert!(l.holds_swapchain());
        let gone = c.invalidate();
        assert_eq!(l.begin_frame(c.load(), (8, 8)), Plan::Retire);
        l.retired();
        assert!(c.ack_drained(gone));
        assert_eq!(l.begin_frame(c.load(), (8, 8)), Plan::Skip(SkipReason::Retired));
        c.destroy();
        assert_eq!(l.begin_frame(c.load(), (8, 8)), Plan::Skip(SkipReason::Retired));
        // New native surface: new epoch, create again
        let e2 = c.attach();
        c.set_phase(Phase::Active).unwrap();
        assert_eq!(l.begin_frame(c.load(), (8, 8)), Plan::Create { epoch: e2, extent: (8, 8) });
        l.created(e2, (8, 8));
        // The main thread attaches a new surface without the shutdown (the system took the old one): replaced entirely on epoch mismatch
        let e3 = c.attach();
        c.set_phase(Phase::Active).unwrap();
        assert_eq!(l.begin_frame(c.load(), (8, 8)), Plan::Create { epoch: e3, extent: (8, 8) });
    }

    #[test]
    fn surface_and_device_loss() {
        let mut l = Lifecycle::new();
        l.created(3, (4, 4));
        assert_eq!(l.on_acquire(Status::SurfaceLost), AfterAcquire::Drop);
        assert_eq!(l.begin_frame(st(3, Phase::Active), (4, 4)), Plan::Skip(SkipReason::SurfaceLost));
        // When invalidated, only the VkSurfaceKHR remains to release
        assert_eq!(l.begin_frame(st(4, Phase::Invalidating), (4, 4)), Plan::Retire);
        assert_eq!(l.begin_frame(st(5, Phase::Active), (4, 4)), Plan::Create { epoch: 5, extent: (4, 4) });
        l.created(5, (4, 4));
        l.on_acquire(Status::Ok);
        l.on_present(Status::DeviceLost);
        assert!(l.device_lost());
        assert_eq!(l.begin_frame(st(5, Phase::Active), (4, 4)), Plan::Skip(SkipReason::DeviceLost));
        assert_eq!(l.begin_frame(st(6, Phase::Invalidating), (4, 4)), Plan::Skip(SkipReason::DeviceLost));
        l.retired();
        assert!(l.device_lost(), "device loss is terminal for this lifecycle");
        let mut m = Lifecycle::new();
        m.create_failed(Status::SurfaceLost);
        assert_eq!(m.begin_frame(st(0, Phase::Active), (4, 4)), Plan::Skip(SkipReason::SurfaceLost));
        assert_eq!(m.begin_frame(st(1, Phase::Active), (4, 4)), Plan::Create { epoch: 1, extent: (4, 4) });
        m.create_failed(Status::SurfaceLost);
        assert_eq!(m.begin_frame(st(1, Phase::Active), (4, 4)), Plan::Skip(SkipReason::SurfaceLost));
    }

    #[test]
    fn choosers() {
        use Rotation::*;
        assert_eq!(choose_rotation(Identity, &[Identity]), Some(Identity));
        assert_eq!(choose_rotation(Rotate180, &[Identity, Rotate180]), Some(Rotate180));
        assert_eq!(choose_rotation(Rotate90, &[Identity, Rotate90, Rotate180, Rotate270]), Some(Identity));
        assert_eq!(choose_rotation(Rotate90, &[Rotate180, Rotate270]), Some(Rotate180));
        assert_eq!(choose_rotation(Rotate270, &[Rotate270]), None);
        assert_eq!(choose_rotation(Rotate90, &[Rotate90, Rotate270]), None);
        assert_eq!(Rotate90.image_extent((1080, 2400)), (2400, 1080));
        assert_eq!(Rotate180.image_extent((1080, 2400)), (1080, 2400));
        assert_eq!(choose_extent((640, 480), (1, 1), (4096, 4096), (800, 600)), (640, 480));
        assert_eq!(choose_extent((u32::MAX, u32::MAX), (1, 1), (4096, 4096), (800, 600)), (800, 600));
        assert_eq!(choose_extent((u32::MAX, u32::MAX), (16, 16), (512, 512), (800, 2)), (512, 16));
        assert_eq!(choose_image_count(2, 0), 3);
        assert_eq!(choose_image_count(2, 2), 2);
        assert_eq!(choose_image_count(0, 8), 2);
    }
}
