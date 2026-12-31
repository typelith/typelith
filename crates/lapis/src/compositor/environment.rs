//! Layout geometry is admitted with its scene. Keyboard presentation can
//! advance independently while T1 is busy, using the same monotonic clock.
use super::*;
use crate::transport::tx::GeometryStamp;
use lapis_host::metrics::{KeyboardTransition, MetricsSnapshot};

#[derive(Default)]
pub(super) struct CompositorViewport {
    pub stamp: GeometryStamp,
    pub width: f64,
    pub height: f64,
    safe: [f32; 4],
    keyboard: KeyboardTransition,
    /// A size could not be taken, and that has been said.
    refused: bool,
    #[cfg(target_os = "ios")]
    view_revision: u64,
    pub(super) bottom: f64,
    pub dock: f64,
}

impl CompositorViewport {
    pub fn new(width: u32, height: u32) -> Self {
        Self { width: width.into(), height: height.into(), ..Default::default() }
    }
}

impl Node {
    pub(super) fn overlap(&self) -> f64 {
        self.scroll.as_ref().map_or(0., |s| s.overlap)
    }
}

impl Comp {
    pub(super) fn resize_surface(&mut self, w: f64, h: f64, scale: f64) -> lapis_gpu::Result<()> {
        let target = ((w * scale).round() as i32, (h * scale).round() as i32);
        if target != self.backend.size() {
            self.backend.resize(target.0, target.1)?;
        }
        self.environment.width = w;
        self.environment.height = h;
        if self.scale != scale {
            let old = self.scale;
            self.init_scale(scale);
            self.atlas_reset();
            #[cfg(lapis_text)]
            self.atlas.color.reset();
            self.emit(CompositorEventKind::DeviceScale, 0, scale, old);
        }
        Ok(())
    }

    fn stage(&mut self, m: MetricsSnapshot) -> lapis_gpu::Result<()> {
        if m.seq <= self.environment.stamp.layout_epoch { return Ok(()); }
        self.resize_surface(m.width.into(), m.height.into(), m.scale.into())?;
        let env = &mut self.environment;
        env.safe = m.safe_area;
        env.stamp.layout_epoch = m.seq;
        if m.seq >= env.stamp.presentation_epoch {
            env.keyboard = m.keyboard;
            env.stamp.presentation_epoch = m.seq;
        }
        Ok(())
    }

    pub(super) fn apply_pending(&mut self) -> bool {
        // Never hold the producer lock during allocation. If a newer layout
        // arrives it can supersede the failed dimensions without losing deltas.
        let (through, layout) = self.side.frames.lock().latest_layout();
        if let Some(m) = layout {
            if let Err(e) = self.stage(m) {
                // The transactions wait for a size that can be taken: said once, or nothing tells why the window stands still.
                if !std::mem::replace(&mut self.environment.refused, true) {
                    eprintln!("lith: lapis: cannot take a {}×{} window: {e}", m.width, m.height);
                }
                return false;
            }
            self.environment.refused = false;
            self.dirty = true;
        }
        let commits = self.side.frames.lock().take_through(through);
        if !commits.is_empty() { self.dirty = true; }
        for commit in commits { self.apply(commit); }
        true
    }

    pub(super) fn sample_environment(&mut self, windowed: bool) {
        let env = &mut self.environment;
        let prev_bottom = env.bottom;
        let mut changed = false;
        if windowed {
            // UIKit may rebind a native view without a scene commit. Its new hit geometry needs a presentation.
            #[cfg(target_os = "ios")]
            {
                let revision = lapis_host::session::current().slots.snapshot().view_revision();
                changed = std::mem::replace(&mut env.view_revision, revision) != revision;
            }
            if let Some(m) = lapis_host::session::current().metrics() {
                if m.seq > env.stamp.presentation_epoch {
                    env.keyboard = m.keyboard;
                    env.stamp.presentation_epoch = m.seq;
                    changed = true;
                }
            }
        }
        let k = env.keyboard.current_bottom();
        env.bottom = k.into();
        env.dock = (env.bottom - f64::from(env.safe[2])).max(0.);
        if changed || env.keyboard.active() || env.bottom != prev_bottom {
            self.dirty = true;
        }
        self.values.publish_environment(env.safe, k);
    }

    pub(super) fn avoid_keyboard(&mut self) {
        let keyboard_top = (self.environment.height - self.environment.bottom) * self.scale;
        let focus = self.edit.focused_caret();
        let mut moved = false;
        for j in 0..self.busy.len() {
            let n = self.busy[j];
            let i = n as usize;
            let node = &self.nodes[i];
            if node.flags & (LIVE | SCROLL) != LIVE | SCROLL { continue; }
            if node.flags & AVOID_SCROLL == 0 && node.overlap() == 0. { continue; }
            let g = self.screen_box(n, 0).map(f64::from);
            let h = node.fh().max(0.);
            let overlap = if self.environment.bottom > 0. && node.flags & AVOID_SCROLL != 0 && g[5] > 0. {
                (h - (keyboard_top - g[1]) / g[5]).clamp(0., h)
            } else { 0. };
            let caret = focus.and_then(|(field, rect)| {
                let mut p = field;
                while p != n {
                    let a = self.nodes.get(p as usize)?;
                    if p == 0 || a.flags & (LIVE | FIXED | EXITING) != LIVE { return None; }
                    p = a.parent;
                }
                let f = self.screen_box(field, 0).map(f64::from);
                let top = (f[1] + f[5] * f64::from(rect[1]) - g[1]) / g[5];
                Some((self.nodes[field as usize].id, top, top + f[5] * f64::from(rect[3]) / g[5]))
            });
            let node = &mut self.nodes[i];
            let scroll = node.scroll.as_mut().unwrap();
            let key = caret.map(|(id, _, _)| (self.environment.keyboard.transition_id, id));
            if scroll.reveal != key {
                scroll.reveal = key;
                scroll.manual = false;
            }
            scroll.overlap = overlap;
            let manual = scroll.manual;
            // What the user holds or what springs back is theirs; this comes again once it is let go.
            if node.gripped(1) { continue; }
            let y = node.value(Prop::ScrollY);
            let mut target = y;
            if overlap > 0. && !manual {
                if let Some((_, top, bottom)) = caret {
                    let low = bottom + 4. - (h - overlap);
                    target += if low > 0. { low } else { (top - 4.).min(0.) };
                }
            }
            let target = node.clamp_axis(1, target);
            if target != y {
                node.rest(&mut self.anim_pool, Prop::ScrollY, target);
                // The app is told of it as of a scroll by the user: its event, and the value the scroller is bound to.
                let (id, x) = (node.id, node.value(Prop::ScrollX));
                let quiet = node.scroll.as_ref().unwrap().lock & ScrollFlag::Quiet != 0;
                let vid = self.values.bound_vid(n, Prop::ScrollY);
                if vid != 0 && self.values.user_begin(vid, n) {
                    self.values.user_write(vid, n, target);
                    self.values.user_release(vid, n);
                }
                if !quiet { self.emit(CompositorEventKind::Scroll, id, x, target); }
                moved = true;
            }
        }
        if moved {
            self.dirty = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::external_tests::scene;
    use super::*;
    use crate::backend::FrameOutcome::{Dropped, Idle, Submitted};
    use crate::transport::Transaction;

    /// The window's owner holds the new frame until its picture is there, so nothing of the old size goes out before it, and
    /// the picture itself does not wait for the display's next tick.
    #[test]
    fn the_picture_an_owner_waits_for_goes_out_first_and_at_once() {
        let (mut t, mut c) = scene(&[(10., 20.)]);
        assert_eq!(c.frame_with(16., true, |_| true), Idle);
        c.defer_present = true;
        c.awaited = Some(2);
        c.dirty = true;
        assert_eq!(c.frame_with(16., true, |_| panic!("the old size is shown")), Dropped);
        let mut tx = Transaction::new();
        tx.layout = Some(MetricsSnapshot { seq: 3, width: 60., height: 30., scale: 1., ..Default::default() });
        t.commit(&mut tx).unwrap();
        assert_eq!(c.frame_with(16., true, |_| true), Submitted);
        assert_eq!(c.backend.size(), (60, 30));
        c.awaited = None;
        c.dirty = true;
        assert_eq!(c.frame_with(16., true, |_| true), Dropped, "deferred as before");
    }
}
