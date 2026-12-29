use super::{transport_error, word, LapisCompositor};
use crate::{
    ui::{hit_test, hit_test::UiHitTree, scene},
    wire::{Input, InputKind, WheelPhase},
};

pub(super) struct PendingScene {
    producer: crate::ui::producer::Producer,
    paths: crate::ui::path::PathDelta,
    layers: usize,
    values: (usize, usize),
    writes: Vec<(u32, f64, bool)>,
}

impl LapisCompositor {
    pub(super) fn acknowledge_scene(&mut self, next: PendingScene, seq: u32) {
        self.ui.paths.acknowledge(next.paths);
        let layers = next.layers.min(self.edit.layers.len());
        self.edit.layers.drain(..layers);
        self.acknowledge_values(next.values, next.writes, seq);
        next.producer.commit_baseline(&mut self.scene, &mut self.ui);
        if !self.ui.images.releases().is_empty() {
            self.host.wake();
        }
    }

    /// A scroll asked for outside a frame marks no node: wake the session for it, once per frame.
    fn wake_for_scroll(&self, waiting: bool) {
        if !waiting && self.scene.scroll.waiting() { self.request_frame(); }
    }

    fn anchored_origin(&self, node: f64) -> [f64; 2] {
        let tree = self.hit_tree(self.root);
        tree.in_frame(|| tree.absolute_position(self.ui.index(node as i64), 0))
    }

    pub(super) fn hit_tree(&self, root: i64) -> UiHitTree<'_> {
        UiHitTree {
            ui: &self.ui,
            transport: self.transport(),
            root,
        }
    }
}

#[cfg_attr(feature = "rt", lith::methods)]
impl LapisCompositor {
    pub fn begin_scene(&mut self, root: f64) -> Result<(), String> {
        if self.pending_scene.is_some() {
            return Err("lapis: frame awaiting publication".into());
        }
        self.root = root as i64;
        self.ui.images.reset();
        self.scene.reset_root(self.root);
        let session = self
            .session
            .as_ref()
            .ok_or_else(|| "lapis: the compositor is stopped".to_owned())?;
        self.scene.configure_text(&mut self.ui, session)
    }
    pub fn generate_scene(&mut self) -> Result<(), String> {
        let transport = self
            .session
            .as_ref()
            .and_then(|session| session.read_transport().ok());
        if self.pending_scene.is_some() { return Err("lapis: frame awaiting publication".into()); }
        // Keep topology plans and resource indices private until all columns validate.
        let mut tx = crate::transport::Transaction::new();
        tx.set_reduced_motion(self.reduced);
        let (producer, writes) = self.scene.prepare(&mut self.ui, transport, &mut tx, self.reduced)
            .map_err(transport_error)?;
        let rest = (|| -> Result<(crate::ui::path::PathDelta, (usize, usize)), String> {
            for (gid, rec, rects) in &self.edit.layers {
                tx.edit_layer(*gid, *rec, rects).map_err(transport_error)?;
            }
            let paths = self.ui.paths.prepare(&mut tx, &self.ui.path_inputs(), &self.ui.clip_inputs())
                .map_err(transport_error)?;
            let values = self.prepare_value_binds(&mut tx)?;
            Ok((paths, values))
        })();
        let (paths, values) = match rest {
            Ok(v) => v,
            Err(e) => {
                producer.cancel_prepare(&mut self.ui);
                return Err(e);
            }
        };
        self.tx.append(tx);
        if let Some(m) = self.surface {
            if m.seq != self.sent_epoch && (self.ui.vp_w, self.ui.vp_h) == (m.width as f64, m.height as f64) {
                self.tx.layout = Some(m);
            }
        }
        self.pending_scene = Some(PendingScene {
            producer, paths, layers: self.edit.layers.len(), values, writes,
        }); #[cfg(feature = "inspect")] self.inspect_publish();
        Ok(())
    }
    pub fn format_tx(&self) -> String {
        self.tx.format_debug()
    }
    #[lith::fast]
    pub fn scene_hit_test(&self, root: f64, x: f64, y: f64) -> f64 {
        self.hit_tree(root as i64).pick(x, y) as f64
    }
    /// What a finger hits at (x, y): `touch-target`s are larger than their boxes for it.
    #[lith::fast]
    pub fn scene_touch_test(&self, root: f64, x: f64, y: f64) -> f64 {
        self.hit_tree(root as i64).touch(x, y) as f64
    }
    #[lith::fast]
    pub fn anchored_at(&self, node: f64, field: f64) -> f64 {
        self.anchored_origin(node)[usize::from(field as i32 != 0)]
    }
    /// Both coordinates from one pinned presentation.
    pub fn anchored_position(&self, node: f64) -> Vec<f64> {
        self.anchored_origin(node).to_vec()
    }
    /// The side an overlay is placed on by the current layout (0 below, 1 above, 2 right, 3 left); -1 without a target.
    #[lith::fast]
    pub fn anchored_side(&self, node: f64) -> f64 {
        self.hit_tree(self.root).side(self.ui.index(node as i64)).map_or(-1.0, f64::from)
    }
    /// After a layout (`first`: the frame's first one): limit a `fit` overlay to the room at its target. True when the limit
    /// changed, so the layout must run again. A limit that waits for the target to stop asks for another frame.
    pub fn fit_anchor(&mut self, node: f64, first: bool) -> bool {
        let id = self.ui.index(node as i64);
        let Some((rooms, limit)) = self.hit_tree(self.root).fit(id) else { return false };
        let changed = self.ui.fit(id, rooms, limit, first);
        if self.ui.fit_held(id) { self.request_frame(); }
        changed
    }

    #[lith::fast]
    pub fn scroll_into_view(&mut self, node: f64, block: f64, inline: f64, smooth: bool) {
        if self.running() {
            let waiting = self.scene.scroll.waiting();
            self.scene.scroll.scroll_into_view(
                &self.ui,
                node as i64,
                block as i32 as u32,
                inline as i32 as u32,
                smooth,
            );
            self.wake_for_scroll(waiting);
        }
    }
    #[lith::fast]
    pub fn scroll_limit(&self, node: f64, axis: f64) -> f64 {
        let h = node as i64;
        if !self.ui.valid(h) { return 0.; }
        crate::ui::scroll::limit(&self.ui, h, usize::from(axis != 0.), self.transport())
    }
    #[lith::fast]
    pub fn scroll_pos(&self, node: f64, field: f64) -> f64 {
        self.transport()
            .and_then(|transport| transport.presented_node(node as i64))
            .map_or(0.0, |row| {
                if field as i32 == 0 {
                    row.scrollX as f64
                } else {
                    row.scrollY as f64
                }
            })
    }
    #[lith::fast]
    pub fn scroll_target(&self, node: f64) -> f64 {
        let slot = hit_test::scroll_target(&self.hit_tree(self.root), self.ui.index(node as i64));
        if slot == 0 {
            0.0
        } else {
            self.ui.handle_of(slot) as f64
        }
    }
    #[lith::fast]
    pub fn scroll_to(
        &mut self,
        node: f64,
        x: f64,
        y: f64,
        axes: f64,
        relative: bool,
        smooth: bool,
    ) {
        let waiting = self.scene.scroll.waiting();
        if let Some(transport) = self
            .session
            .as_ref()
            .and_then(|session| session.read_transport().ok())
        {
            self.scene.scroll.scroll_to(
                &self.ui,
                Some(transport),
                node as i64,
                [x, y],
                axes as i32 as u32,
                relative,
                smooth,
            );
            self.wake_for_scroll(waiting);
        }
    }
    #[lith::fast]
    #[lith::inlinable]
    pub fn scroll_value(&self, node: f64, field: f64) -> f64 {
        self.scene
            .scroll
            .current(node as i64, field as i32 as usize, self.transport())
    }
    pub fn scene_wheel(&mut self, node: f64, dx: f64, dy: f64, time: f64) -> Result<(), String> {
        self.scene_wheel_phase(node, dx, dy, f64::from(WheelPhase::Discrete), time)
    }
    /// Wheel with phase (WheelPhase: 0 notch, 1 trackpad begin, 2 move, 3 release): tests and platform hosts feed trackpad gestures by phase
    /// (exclusive while held, momentum after release).
    pub fn scene_wheel_phase(&mut self, node: f64, dx: f64, dy: f64, phase: f64, time: f64) -> Result<(), String> {
        if self.running() {
            let sample = Input {
                kind: InputKind::Wheel,
                id: scene::group_id(node as i64 as u32),
                phase: phase as i32 as u32,
                time,
                dx,
                dy,
                ..Input::default()
            };
            if !self.transport_mut()?.input(sample) {
                return Err("lapis: the input ring dropped a wheel sample".into());
            }
        }
        Ok(())
    }

    /// One pointer sample for the compositor's gesture recognition (headless tests and hosts without platform input; in a window platform::drain_input delivers the mouse directly).
    /// phase: PointerPhase (| PointerFlag.Touch); pointer: pointer id; press: sequence number of this press; x / y: window position (points).
    pub fn scene_pointer(&mut self, phase: f64, x: f64, y: f64, pointer: f64, press: f64, time: f64) -> Result<(), String> {
        if self.running() {
            self.transport_mut()?.input(Input {
                kind: InputKind::Pointer,
                id: word(pointer),
                phase: word(phase),
                press: word(press),
                time,
                dx: x,
                dy: y,
            });
        }
        Ok(())
    }

    #[lith::fast]
    pub fn set_motion_user(&mut self, on: bool) -> bool {
        self.scene.motion.set_user(on)
    }
}

#[cfg(feature = "inspect")]
impl LapisCompositor {
    /// Tell the inspector that there is a new scene and where to read it (inspect shard only).
    fn inspect_publish(&mut self) {
        let host = self.inspect_host();
        let source: std::ptr::NonNull<dyn crate::inspect::Source> = std::ptr::NonNull::from(&mut *self);
        self.inspect.publish(&host, &self.ui, source);
    }
}
#[cfg(feature = "inspect")]
impl crate::inspect::Source for LapisCompositor {
    fn scene(&self) -> crate::inspect::Scene<'_> {
        crate::inspect::Scene {
            ui: &self.ui,
            root: self.root,
            semantics: self.a11y.sem.as_ref(),
            geometry: self.transport().map(crate::transport::Transport::inspect_geometry),
            inspect: &self.inspect,
        }
    }
}
