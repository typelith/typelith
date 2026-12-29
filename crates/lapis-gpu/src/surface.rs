//! Admission control word of the on-screen surface: the `PresentationSurface(epoch)` of a lock-free two-phase shutdown (`SurfaceControl`).
//!
//! One `AtomicU64`: `(epoch << 8) | phase`. The platform kernel (OS main thread of Android / Linux / Windows / Darwin) advances it with [`SurfaceControl::attach`],
//! [`set_phase`](SurfaceControl::set_phase), [`advance`](SurfaceControl::advance) and [`invalidate`](SurfaceControl::invalidate);
//! the compositor thread (T0) does a [`load`](SurfaceControl::load) at every GPU entry (atlas / image upload, offscreen layer, readback, swapchain image acquire, present)
//! and continues only if `phase ∈ { Active, Resizing }` and the epoch equals that of the surface it holds; otherwise it skips the whole frame.
//!
//! Shutdown (window close, `surfaceDestroyed`, `WM_DESTROY`, Wayland `xdg_toplevel.close`): the main thread calls [`invalidate`](SurfaceControl::invalidate),
//! which increments the epoch and sets `Invalidating`, then wakes T0 (the kernel does the wake: eventfd / `ALooper_wake` / `PostThreadMessage`). **The main thread holds no lock and does not join.**
//! When T0 sees the invalidation it releases the swapchain and surface and sets `Drained` with [`ack_drained`](SurfaceControl::ack_drained). Platforms that need synchronous release (Android
//! must drop the `ANativeWindow` before `surfaceDestroyed` returns) wait boundedly with [`wait_drained`](SurfaceControl::wait_drained): it only reads the atomic and backs off,
//! and returns false on timeout so the kernel decides (T0 still releases on its own once it sees the epoch mismatch).
#![forbid(unsafe_code)]

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant};

/// The nine phases (low 8 bits).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum Phase {
    /// The kernel has created the native surface (`ANativeWindow` / `wl_surface` / `HWND`); no frames yet
    Attached = 0,
    Active = 1,
    /// The window is resizing: still producing frames (T0 changes the framebuffer size only on a commit with a new `layout_epoch`)
    Resizing = 2,
    Inactive = 3,
    /// Fully occluded (Wayland stops returning `wl_surface.frame`, minimized): stop frames to save power
    Occluded = 4,
    Backgrounded = 5,
    /// The main thread asks T0 to release the surface (epoch already incremented)
    Invalidating = 6,
    /// T0 has released this epoch's swapchain and surface
    Drained = 7,
    /// No surface (initial state, or after the main thread destroyed it)
    Destroyed = 8,
}

impl Phase {
    const ALL: [Phase; 9] = [
        Phase::Attached,
        Phase::Active,
        Phase::Resizing,
        Phase::Inactive,
        Phase::Occluded,
        Phase::Backgrounded,
        Phase::Invalidating,
        Phase::Drained,
        Phase::Destroyed,
    ];

    fn from_bits(b: u8) -> Phase {
        Phase::ALL.get(b as usize).copied().unwrap_or(Phase::Destroyed)
    }

    /// The surface still exists, whether frames are paused or running (the main thread may switch among these with [`SurfaceControl::set_phase`])
    pub fn is_live(self) -> bool {
        matches!(self, Phase::Attached | Phase::Active | Phase::Resizing | Phase::Inactive | Phase::Occluded | Phase::Backgrounded)
    }

    /// Phases that admit GPU entries
    pub fn admits_gpu(self) -> bool {
        matches!(self, Phase::Active | Phase::Resizing)
    }

    /// Phases in which T0 must release the surface
    pub fn must_release(self) -> bool {
        matches!(self, Phase::Invalidating | Phase::Drained | Phase::Destroyed)
    }
}

/// The control word at one instant (T0 reads it once at the start of a frame and decides the whole frame by it).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Stamp {
    pub epoch: u64,
    pub phase: Phase,
}

impl Stamp {
    fn pack(self) -> u64 {
        (self.epoch << 8) | self.phase as u64
    }

    fn unpack(v: u64) -> Stamp {
        Stamp { epoch: v >> 8, phase: Phase::from_bits(v as u8) }
    }

    pub fn admits_gpu(self) -> bool {
        self.phase.admits_gpu()
    }
}

/// An illegal advance by the main thread (holds the old state and target so the kernel can log it).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BadTransition {
    pub from: Stamp,
    pub to: Phase,
}

pub struct SurfaceControl {
    state: AtomicU64,
}

impl Default for SurfaceControl {
    fn default() -> Self {
        Self::new()
    }
}

impl SurfaceControl {
    /// Epoch 0, `Destroyed` (no surface yet).
    pub const fn new() -> SurfaceControl {
        SurfaceControl { state: AtomicU64::new(Phase::Destroyed as u64) }
    }

    pub fn load(&self) -> Stamp {
        Stamp::unpack(self.state.load(Ordering::Acquire))
    }

    /// T0: whether the GPU may be touched now with a surface belonging to `epoch`.
    pub fn admits(&self, epoch: u64) -> bool {
        let s = self.load();
        s.epoch == epoch && s.admits_gpu()
    }

    fn update(&self, f: impl Fn(Stamp) -> Option<Stamp>) -> Result<Stamp, Stamp> {
        self.state
            .try_update(Ordering::AcqRel, Ordering::Acquire, |v| f(Stamp::unpack(v)).map(Stamp::pack))
            .map(|old| f(Stamp::unpack(old)).expect("try_update accepted"))
            .map_err(Stamp::unpack)
    }

    /// Main thread: a new native surface (new epoch, `Attached`). Allowed from any phase (no need to wait for the old epoch to drain before re-attaching: T0 releases the old one on epoch mismatch).
    pub fn attach(&self) -> u64 {
        self.update(|s| Some(Stamp { epoch: s.epoch.wrapping_add(1) & (u64::MAX >> 8), phase: Phase::Attached })).unwrap().epoch
    }

    /// Main thread: switches the live phase within one epoch (`Active` / `Resizing` / `Inactive` / `Occluded` / `Backgrounded`).
    pub fn set_phase(&self, to: Phase) -> Result<Stamp, BadTransition> {
        if !to.is_live() || to == Phase::Attached {
            return Err(BadTransition { from: self.load(), to });
        }
        self.update(|s| s.phase.is_live().then_some(Stamp { epoch: s.epoch, phase: to })).map_err(|from| BadTransition { from, to })
    }

    /// Main thread, or a thread that is opening the window: the phase follows `shown` (`Active` / `Backgrounded`). Another thread may be changing `shown` and calling this too:
    /// ask again after writing, so the later writer always finishes with the newest answer.
    pub fn follow(&self, shown: impl Fn() -> bool) {
        loop {
            let now = shown();
            let _ = self.set_phase(if now { Phase::Active } else { Phase::Backgrounded });
            if shown() == now {
                return;
            }
        }
    }

    /// Main thread: like [`set_phase`](Self::set_phase) but increments the epoch (`sceneWillResignActive`: packets queued earlier and late images are dropped by epoch mismatch).
    pub fn advance(&self, to: Phase) -> Result<Stamp, BadTransition> {
        if !to.is_live() || to == Phase::Attached {
            return Err(BadTransition { from: self.load(), to });
        }
        self.update(|s| s.phase.is_live().then_some(Stamp { epoch: s.epoch.wrapping_add(1) & (u64::MAX >> 8), phase: to }))
            .map_err(|from| BadTransition { from, to })
    }

    /// Main thread: shutdown phase one. Increments the epoch and sets `Invalidating`; returns the new epoch (for [`wait_drained`](Self::wait_drained)). The kernel then wakes T0.
    /// With no surface (`Destroyed`) nothing changes and the current epoch is returned.
    pub fn invalidate(&self) -> u64 {
        match self.update(|s| (s.phase != Phase::Destroyed).then_some(Stamp { epoch: s.epoch.wrapping_add(1) & (u64::MAX >> 8), phase: Phase::Invalidating })) {
            Ok(s) | Err(s) => s.epoch,
        }
    }

    /// T0: the surface is released. Takes effect only while the word is still `Invalidating(epoch)` (does nothing if the main thread already attached a newer surface).
    pub fn ack_drained(&self, epoch: u64) -> bool {
        self.update(|s| (s == Stamp { epoch, phase: Phase::Invalidating }).then_some(Stamp { epoch, phase: Phase::Drained })).is_ok()
    }

    /// Main thread: shutdown phase two; the native surface may be destroyed (after `Invalidating` times out or `Drained`).
    pub fn destroy(&self) {
        let _ = self.update(|s| Some(Stamp { epoch: s.epoch, phase: Phase::Destroyed }));
    }

    /// Main thread: bounded wait for T0 to drain `epoch` (the value returned by [`invalidate`](Self::invalidate)). Holds no lock: reads the atomic, spins, then yields, then sleeps at most 1 ms.
    /// Returns true when drained or when the word has left that epoch (a new surface was attached elsewhere); false on timeout.
    pub fn wait_drained(&self, epoch: u64, timeout: Duration) -> bool {
        let start = Instant::now();
        let mut spins = 0u32;
        loop {
            let s = self.load();
            if s.epoch != epoch || s.phase != Phase::Invalidating {
                return true;
            }
            if start.elapsed() >= timeout {
                return false;
            }
            spins += 1;
            if spins < 64 {
                std::hint::spin_loop();
            } else if spins < 128 {
                std::thread::yield_now();
            } else {
                std::thread::sleep(Duration::from_micros(((spins - 127) as u64 * 50).min(1000)));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn starts_without_a_surface_and_admits_only_active_or_resizing() {
        let c = SurfaceControl::new();
        assert_eq!(c.load(), Stamp { epoch: 0, phase: Phase::Destroyed });
        assert!(!c.admits(0));
        let e = c.attach();
        assert_eq!(e, 1);
        assert!(!c.admits(e), "Attached is not yet presenting");
        for (p, ok) in [
            (Phase::Active, true),
            (Phase::Resizing, true),
            (Phase::Inactive, false),
            (Phase::Occluded, false),
            (Phase::Backgrounded, false),
            (Phase::Active, true),
        ] {
            assert_eq!(c.set_phase(p).unwrap(), Stamp { epoch: e, phase: p });
            assert_eq!(c.admits(e), ok, "{p:?}");
            assert!(!c.admits(e + 1), "another epoch is never admitted");
        }
    }

    #[test]
    fn follow_ends_with_the_latest_answer() {
        let c = SurfaceControl::new();
        c.follow(|| true);
        assert_eq!(c.load().phase, Phase::Destroyed, "no surface: nothing to follow");
        c.attach();
        for shown in [true, false, true] {
            c.follow(|| shown);
            assert_eq!(c.load().admits_gpu(), shown);
        }
        // The window opens while the Activity stops: Main has written its phase between the question and our write.
        let asked = std::cell::Cell::new(0);
        c.follow(|| {
            asked.set(asked.get() + 1);
            if asked.get() == 1 {
                c.set_phase(Phase::Backgrounded).unwrap();
            }
            asked.get() == 1
        });
        assert_eq!(c.load().phase, Phase::Backgrounded);
    }

    #[test]
    fn main_thread_cannot_fake_invalidating_drained_or_attached() {
        let c = SurfaceControl::new();
        assert!(c.set_phase(Phase::Active).is_err(), "no surface yet");
        c.attach();
        for p in [Phase::Invalidating, Phase::Drained, Phase::Destroyed, Phase::Attached] {
            assert!(c.set_phase(p).is_err(), "{p:?}");
            assert!(c.advance(p).is_err(), "{p:?}");
        }
        let e = c.invalidate();
        assert!(c.set_phase(Phase::Active).is_err(), "an invalidated surface does not come back without attach");
        assert_eq!(c.load().phase, Phase::Invalidating);
        assert_eq!(c.load().epoch, e);
    }

    #[test]
    fn advance_bumps_the_epoch_so_late_work_is_dropped() {
        let c = SurfaceControl::new();
        let e = c.attach();
        c.set_phase(Phase::Active).unwrap();
        let s = c.advance(Phase::Inactive).unwrap();
        assert_eq!(s, Stamp { epoch: e + 1, phase: Phase::Inactive });
        c.set_phase(Phase::Active).unwrap();
        assert!(!c.admits(e) && c.admits(e + 1));
    }

    #[test]
    fn two_phase_stop_without_join() {
        let c = Arc::new(SurfaceControl::new());
        let e = c.attach();
        c.set_phase(Phase::Active).unwrap();
        let t0 = {
            let c = c.clone();
            std::thread::spawn(move || {
                // T0: reads the control word each frame; when it must release, it does (only recorded here) and acknowledges
                let mut frames = 0u32;
                loop {
                    let s = c.load();
                    if s.phase.must_release() {
                        assert!(c.ack_drained(s.epoch));
                        return frames;
                    }
                    if s.epoch == e && s.admits_gpu() {
                        frames += 1;
                    }
                    std::thread::yield_now();
                }
            })
        };
        std::thread::sleep(Duration::from_millis(5));
        let gone = c.invalidate();
        assert_eq!(gone, e + 1);
        assert!(c.wait_drained(gone, Duration::from_secs(10)));
        assert_eq!(c.load(), Stamp { epoch: gone, phase: Phase::Drained });
        c.destroy();
        assert_eq!(c.load().phase, Phase::Destroyed);
        t0.join().unwrap();
    }

    #[test]
    fn bounded_wait_times_out_and_stale_acks_are_ignored() {
        let c = SurfaceControl::new();
        let e = c.attach();
        let gone = c.invalidate();
        let t = Instant::now();
        assert!(!c.wait_drained(gone, Duration::from_millis(20)), "nobody drains");
        assert!(t.elapsed() >= Duration::from_millis(20));
        // The main thread times out, destroys and attaches a new surface; a late T0 acknowledging with the old epoch has no effect
        c.destroy();
        let e2 = c.attach();
        assert!(e2 > gone && gone > e);
        assert!(!c.ack_drained(gone));
        assert_eq!(c.load(), Stamp { epoch: e2, phase: Phase::Attached });
        // The awaited epoch was replaced by a new surface: returns true at once
        assert!(c.wait_drained(gone, Duration::ZERO));
        // invalidate without a surface changes nothing
        let d = SurfaceControl::new();
        assert_eq!(d.invalidate(), 0);
        assert_eq!(d.load().phase, Phase::Destroyed);
    }
}
