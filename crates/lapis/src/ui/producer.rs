//! Incremental UI tree -> compositor command transaction. State belongs to one UI session.
use super::{motion_state::*, motion_tracks, scene::*, style::*, tree::*};
use crate::{
    image::Upload,
    transport::{Result, Transaction},
    wire::*,
};

#[derive(Clone, Default)]
struct Row {
    handle: i64,
    parent: i64,
    sent: u64,
    visited: u64,
    hidden: bool,
    opacity: f32,
    transform: Option<[f32; 3]>,
    image: u32,
    anchor: Option<Box<AnchorRec>>,
    sticky: Option<[u32; 9]>,
    scroll: Option<(f32, f32, u32)>,
    animation: motion_tracks::State,
}
// Preparation shares untouched baseline pages. A sparse update only copies
// the pages it changes, even for a large mounted scene.
const PAGE_ROWS: usize = 64;
#[derive(Clone, Default)]
struct Rows {
    pages: Vec<std::sync::Arc<[Row; PAGE_ROWS]>>,
}
impl Rows {
    fn grow(&mut self, len: usize) {
        self.pages.resize_with(len.div_ceil(PAGE_ROWS), || {
            std::sync::Arc::new(std::array::from_fn(|_| Row::default()))
        });
    }
}
impl std::ops::Index<usize> for Rows {
    type Output = Row;
    fn index(&self, i: usize) -> &Row { &self.pages[i / PAGE_ROWS][i % PAGE_ROWS] }
}
impl std::ops::IndexMut<usize> for Rows {
    fn index_mut(&mut self, i: usize) -> &mut Row {
        &mut std::sync::Arc::make_mut(&mut self.pages[i / PAGE_ROWS])[i % PAGE_ROWS]
    }
}

/// What one generation produced, for tests and headless callers.
pub struct Frame {
    /// The commands in the order `tx` encoded them, hidden paint already cleared.
    pub commands: Vec<Command>,
    pub tx: Transaction,
}

/// Encodes each command into the transaction as it is produced. A node's visibility is known before it paints, so its own
/// paint is hidden here and nowhere else.
struct Encoder<'a> {
    tx: &'a mut Transaction,
    /// The node that is painting, when it is invisible.
    hidden: Option<u32>,
    hidden_image: bool,
    error: Option<crate::transport::Error>,
    writes: Vec<(u32, f64, bool)>,
    topology: crate::transport::frame::Topology,
    /// [`Producer::generate`] keeps what was encoded.
    trace: Option<&'a mut Vec<Command>>,
}
impl<'a> Encoder<'a> {
    fn new(tx: &'a mut Transaction, reduced: bool) -> Self {
        tx.set_reduced_motion(reduced);
        Self { tx, hidden: None, hidden_image: false, error: None, writes: Vec::new(), topology: Default::default(), trace: None }
    }
    fn push(&mut self, mut command: Command) {
        if let Some(id) = self.hidden {
            self.hidden_image |= hide_own_paint(&mut command, id);
        }
        if let Command::ValueWrite { vid, value, smooth } = command {
            self.writes.push((vid, value, smooth));
        }
        if self.error.is_none() {
            self.error = super::submit::append(self.tx, &command).err();
        }
        if let Some(trace) = &mut self.trace {
            trace.push(command);
        }
    }
    fn upload(&mut self, upload: Upload) {
        if self.error.is_none() { self.error = self.tx.upload_image(upload).err(); }
    }
}
impl Extend<Command> for Encoder<'_> {
    fn extend<I: IntoIterator<Item = Command>>(&mut self, commands: I) {
        for command in commands { self.push(command); }
    }
}
#[derive(Clone, Default)]
pub struct Producer {
    #[cfg(feature = "inspect")]
    inspect: Option<std::sync::Arc<crate::inspect::Shared>>,
    #[cfg(feature = "inspect")]
    scene_seq: Option<u64>,
    platform_text: Option<super::platform_text::SharedText>,
    root: i64,
    root_sent: bool,
    uploads: std::collections::HashSet<u32>,
    frame: u64,
    prepared: (usize, usize, usize),
    prepared_epochs: (u64, u64),
    rows: Rows,
    pub motion: ReducedMotionPreference,
    pub scroll: super::scroll::ScrollState,
}
impl Producer {
    pub fn set_platform_text(
        &mut self,
        ui: &mut Ui,
        text: super::platform_text::SharedText,
    ) {
        ui.set_measure(Some(Box::new(text.clone())));
        self.platform_text = Some(text);
    }
    /// Call after Session::begin and before the first layout.
    pub fn configure_text(
        &mut self,
        ui: &mut Ui,
        session: &crate::bindings::compositor::Session,
    ) -> std::result::Result<(), String> {
        #[cfg(feature = "inspect")]
        {
            let _scope = session.enter();
            self.inspect = Some(crate::a11y::ui().inspect.clone());
        }
        let available = session.platform_text()?;
        #[cfg(lapis_text)]
        if available {
            self.set_platform_text(
                ui,
                super::platform_text::SharedText::new(super::platform_text::SystemFonts),
            );
            return Ok(());
        }
        let _ = available;
        self.platform_text = None;
        ui.set_measure(Some(Box::new(EmbeddedFont)));
        Ok(())
    }
    /// app.textWidth: the same text backend as layout (platform text when installed, else the embedded font)
    pub fn text_width(&self, units: &[u16], size: f64, weight: f64) -> f64 {
        match &self.platform_text {
            Some(text) => text.shape(units, size, weight as u32).prefix.last().copied().unwrap_or(0.0),
            None => super::text::width(units, size, weight),
        }
    }
    pub fn new(root: i64) -> Self {
        Self {
            root,
            ..Self::default()
        }
    }
    #[cfg_attr(not(feature = "rt"), allow(dead_code))]
    pub(crate) fn reset_root(&mut self, root: i64) {
        self.root = root;
        self.root_sent = false;
        self.uploads.clear();
        self.frame = 0;
        self.rows.pages.clear();
        self.scroll = Default::default();
    }
    pub fn generate(&mut self, ui: &mut Ui) -> Frame {
        self.generate_presented(ui, None)
    }
    pub fn generate_presented(
        &mut self,
        ui: &mut Ui,
        transport: Option<&crate::transport::Transport>,
    ) -> Frame {
        let (mut tx, mut commands) = (Transaction::new(), Vec::new());
        let mut out = Encoder::new(&mut tx, false);
        out.trace = Some(&mut commands);
        let (next, _) = self.prepare_into(ui, transport, out).expect("a generated frame encodes");
        next.commit_baseline(self, ui);
        Frame { commands, tx }
    }
    fn acknowledge(&mut self, ui: &mut Ui) {
        let (removed, releases, _) = self.prepared;
        let (removed_epoch, image_epoch) = self.prepared_epochs;
        if ui.images.reset_epoch() == image_epoch {
            ui.images.acknowledge(releases);
            for id in self.uploads.drain() {
                ui.images.commit_upload(id);
            }
        } else {
            self.uploads.clear();
        }
        let drain_removed = if ui.removed_epoch() == removed_epoch { removed } else { 0 };
        ui.acknowledge_dirty(drain_removed);
    }
    pub(crate) fn cancel_prepare(mut self, ui: &mut Ui) {
        for id in self.uploads.drain() {
            ui.images.cancel_upload(id);
        }
        ui.cancel_later_writes();
    }
    pub fn commit_baseline(mut self, base: &mut Self, ui: &mut Ui) {
        self.acknowledge(ui);
        #[cfg(feature = "inspect")]
        if let (Some(shared), Some(seq)) = (&self.inspect, self.scene_seq.take()) {
            shared.commit_images(seq, &ui.images);
        }
        self.scroll.take_later(&mut base.scroll, self.prepared.2);
        *base = self;
    }
    pub fn prepare(
        &self,
        ui: &mut Ui,
        transport: Option<&crate::transport::Transport>,
        tx: &mut Transaction,
        reduced: bool,
    ) -> Result<(Self, Vec<(u32, f64, bool)>)> {
        self.prepare_into(ui, transport, Encoder::new(tx, reduced))
    }
    fn prepare_into(
        &self,
        ui: &mut Ui,
        transport: Option<&crate::transport::Transport>,
        mut out: Encoder,
    ) -> Result<(Self, Vec<(u32, f64, bool)>)> {
        let mut next = self.clone();
        let checkpoint = out.tx.checkpoint();
        next.generate_into(ui, transport, &mut out);
        let Encoder { tx, error, writes, mut topology, .. } = out;
        match error {
            Some(e) => {
                for id in next.uploads.drain() {
                    ui.images.cancel_upload(id);
                }
                tx.rewind(checkpoint);
                Err(e)
            }
            None => {
                topology.start = checkpoint.0.0;
                tx.plan(topology);
                // One pending scene per producer. A nonempty segment consumes
                // exactly one sequence on success, including after RingFull retries.
                #[cfg(feature = "inspect")]
                if !tx.is_empty() {
                    next.scene_seq = transport.and_then(|t| t.sequence().checked_add(1));
                }
                ui.track_later_writes();
                Ok((next, writes))
            }
        }
    }
    fn generate_into(
        &mut self,
        ui: &mut Ui,
        transport: Option<&crate::transport::Transport>,
        out: &mut Encoder,
    ) {
        self.frame += 1;
        self.prepared = (ui.removed().len(), ui.images.releases().len(), self.scroll.request_count());
        self.prepared_epochs = (ui.removed_epoch(), ui.images.reset_epoch());
        self.rows.grow(ui.nodes.len());
        let dirty = ui.dirty().to_vec();
        let mut anchors_changed = !self.root_sent || !ui.removed().is_empty() || dirty.iter().any(|&h| {
            !ui.valid(h) || ui.dirty_flags(h) & !D_PAINT != 0
        });
        for removed in ui.removed() {
            let id = group_id(removed.handle as u32);
            if let Some(s) = &removed.style {
                if s.animation as u32 == ANIM_EXIT {
                    let i = (removed.handle as u32 & IDX_MASK) as usize;
                    let remaining = if self.rows[i].handle == removed.handle {
                        self.rows[i].animation.exit_ms(s)
                    } else {
                        motion_tracks::State::default().exit_ms(s)
                    };
                    let tracks = motion_tracks::enter_exit(
                        id,
                        s,
                        false,
                        removed.size,
                        ui.font_scale(),
                        motion_tracks::resolve(s, ANIM_EXIT),
                    );
                    if remaining > 0.0 && !tracks.is_empty() {
                        out.extend(tracks.into_iter().map(Command::Track));
                        remove_after_exit(
                            out,
                            removed.handle as u32,
                            remaining as f32,
                        );
                    } else {
                        remove(out, removed.handle as u32);
                    }
                } else if s.transition as u32 & T_OPACITY != 0 {
                    if let Some(motion) = style_motion(s) {
                        if s.mask3 & M_DELAY != 0 && s.delay > 0.0 {
                            out.push(Command::Delay { id, ms: s.delay });
                        }
                        out.push(Command::Remove {
                            id,
                            opacity: 0.0,
                            motion,
                        });
                    } else {
                        remove(out, removed.handle as u32);
                    }
                } else {
                    remove(out, removed.handle as u32);
                }
            } else {
                remove(out, removed.handle as u32);
            }
        }
        // Detach survivors before an obsolete ancestor can own their removal.
        for &h in &dirty {
            let i = ui.index(h);
            if i == 0 || ui.flags_of(i) & D_STRUCT == 0 { continue; }
            let row = &self.rows[i as usize];
            if row.handle == h && row.parent != 0 && row.parent != ui.parent(h) {
                out.topology.moved.push(group_id(h as u32));
            }
        }
        for &h in &dirty {
            let i = ui.index(h);
            if i != 0 && ui.flags_of(i) & D_NEW != 0 {
                // T0 would leave it out, and its neighbours with it
                if transport.is_some_and(|t| i >= t.max_slots()) { out.error = Some(crate::transport::Error::TooManyNodes); }
                self.rows[i as usize] = Row {
                    handle: h,
                    ..Row::default()
                };
                if h > u32::MAX as i64 {
                    out.topology.handles.push(crate::segments::NodeHandle::from_number(h as f64).unwrap());
                }
                out.push(Command::Create(group_id(h as u32)));
            }
        }
        if !self.root_sent && ui.valid(self.root) {
            out.push(Command::Root(group_id(self.root as u32)));
            self.root_sent = true;
        }
        for &h in &dirty {
            let i = ui.index(h);
            if i == 0 || ui.flags_of(i) & D_STRUCT == 0 || ui.kind_of(i) == K_TEXT {
                continue;
            }
            // Back to front over the paint order, so each `before` is already in place.
            let order = ui.paint_order(i);
            for (k, &c) in order.iter().enumerate().rev() {
                if ui.flags_of(c) & (D_STRUCT | D_NEW) != 0 {
                    self.rows[c as usize].parent = h;
                    let next = order.get(k + 1).copied().unwrap_or(0);
                    out.push(Command::Insert {
                        id: group_id(ui.handle_of(c) as u32),
                        parent: group_id(h as u32),
                        before: if next == 0 {
                            0
                        } else {
                            group_id(ui.handle_of(next) as u32)
                        },
                    });
                }
            }
        }
        for h in dirty {
            let i = ui.index(h);
            if i == 0 {
                continue;
            }
            let mut a = i;
            while a != 0 && ui.handle_of(a) != self.root {
                a = ui.link(0, a);
            }
            if a != 0 {
                self.emit(ui, i, out);
                if let Some(&ticket) = ui.exit_updates.get(&h) {
                    out.push(Command::ExitLease { id: group_id(h as u32), ticket });
                }
            }
        }
        let mut has_scroller = false;
        // Descendants can change content extents without dirtying their scroller.
        for i in 1..ui.nodes.len() as u32 {
            if matches!(ui.kind_of(i), K_FREE | K_MARKER) || self.rows[i as usize].sent == 0 {
                continue;
            }
            let h = ui.handle_of(i);
            let s = ui.style(h);
            let sticky = super::hit_test::sticky_record(ui, i);
            let sticky_key = sticky.as_ref().map(|r| [r.scroll, r.top.to_bits(), r.right.to_bits(), r.bottom.to_bits(), r.left.to_bits(), r.minX.to_bits(), r.minY.to_bits(), r.maxX.to_bits(), r.maxY.to_bits()]);
            if sticky_key != self.rows[i as usize].sticky {
                out.push(Command::Sticky(sticky.unwrap_or(StickyRec { id: group_id(h as u32), ..Default::default() })));
                self.rows[i as usize].sticky = sticky_key;
            }
            let old = self.rows[i as usize].scroll;
            let extent = if ui.kind_of(i) != K_TEXT && s.overflow_y == 1 {
                Some((
                    ui.extent(h)[0] as f32,
                    ui.extent(h)[1] as f32,
                    s.overflow_x as u32
                        | (s.overscroll_behavior_x as u32) << ScrollFlag::OverscrollX
                        | (s.overscroll_behavior_y as u32) << ScrollFlag::OverscrollY
                        | if self.scroll.quiet(h) { ScrollFlag::Quiet } else { 0 },
                ))
            } else {
                None
            };
            has_scroller |= extent.is_some();
            // End pinning also responds to the presented scroll position.
            anchors_changed |= extent != old || (extent.is_some() && s.overflow_anchor == 2);
            if let Some((w, h, flags)) = extent.filter(|_| extent != old) {
                out.push(Command::Scroll(ScrollRec {
                    id: group_id(ui.handle_of(i) as u32),
                    contentW: w,
                    contentH: h,
                    flags,
                    ..Default::default()
                }));
            }
            if extent.is_none() && old.is_some() {
                out.push(Command::Scroll(ScrollRec {
                    id: group_id(h as u32), flags: ScrollFlag::Disabled, ..Default::default()
                }));
            }
            if extent != old { self.rows[i as usize].scroll = extent; }
        }
        if anchors_changed {
            self.scroll.anchor_layout(ui, if has_scroller { self.root } else { 0 }, transport);
        }
        out.extend(self.scroll.flush(ui, self.root, transport, |h| {
                let i = ui.index(h) as usize;
                i != 0 && self.rows[i].handle == h && self.rows[i].sent != 0
            }));
        out.extend(
            ui.images
                .releases()
                .iter().copied()
                .map(Command::ReleaseImage),
        );
    }
    fn emit(&mut self, ui: &mut Ui, i: u32, out: &mut Encoder) {
        let idx = i as usize;
        if self.rows[idx].visited == self.frame {
            return;
        }
        self.rows[idx].visited = self.frame;
        let h = ui.handle_of(i);
        let id = group_id(h as u32);
        let mut s = ui.cs(i).clone();
        let first = self.rows[idx].sent == 0;
        let flags = if first {
            ui.flags_of(i) | D_ALL
        } else {
            ui.flags_of(i)
        };
        let text = ui.kind_of(i) == K_TEXT;
        // an inline component cut by line-clamp or the ellipsis is not painted, as display: none
        let hidden = ui.hidden_at(i) || ui.inline_clipped(i);
        let opacity = if text {
            1.0
        } else if hidden {
            0.0
        } else {
            s.opacity as f32
        };
        let parent = ui.link(0, i);
        let entering = first
            && !hidden
            && parent != 0
            && self.rows[parent as usize].sent != 0
            && self.rows[parent as usize].sent != self.frame;
        let mut a = parent;
        let mut appearing = entering;
        if first && !hidden && !text {
            while a != 0 {
                let sent = self.rows[a as usize].sent;
                if sent == 0 {
                    break;
                }
                if sent != self.frame {
                    appearing = true;
                    break;
                }
                a = ui.link(0, a);
            }
        }
        if first {
            self.rows[idx].sent = self.frame;
            self.rows[idx].handle = h;
        }
        // one ring is painted: the outline of a focused node over its `ring-*`
        if ui.state_of(i) & S_FOCUS != 0 && s.outline_w > 0.0 {
            s.ring_w = 0.0;
        }
        let input = BoxInput {
            id,
            rect: ui.layout_box(i),
            text,
            hidden,
            first: first || hidden != self.rows[idx].hidden,
            entering,
            avoidance: ui.avoidance(i),
            hit_flags: if flags & F_INERT != 0 {
                BoxFlag::Inert
            } else if flags & F_PASS != 0 || ui.invisible_at(i) || ui.pointer_none_at(i) || ui.path_pass(i) {
                BoxFlag::HitThrough
            } else {
                0
            } | if ui.wheel_listener_at(i) { BoxFlag::Wheel } else { 0 },
        };
        let starting = if appearing && !text {
            ui.starting_style(h)
        } else {
            None
        };
        if let Some(start) = &starting {
            emit_starting_box(out, input, start, &s);
        } else if flags & (D_BOX | D_NEW) != 0 || opacity != self.rows[idx].opacity {
            emit_box(out, input, &s);
        }
        self.rows[idx].opacity = opacity;
        self.rows[idx].hidden = hidden;
        // visibility: hidden keeps the box (above) but paints nothing of the node itself; its children decide for themselves.
        out.hidden = ui.invisible_at(i).then_some(id);
        if text {
            if flags & (D_NEW | D_TEXT | D_PAINT | D_BOX) != 0 {
                // a text node of a rich paragraph draws its pieces
                let rich = if let Some(text) = &self.platform_text {
                    super::inline::paint::emit_text_platform(text, ui, h, first)
                } else {
                    super::inline::paint::emit_text(ui, h, first)
                };
                out.extend(if let Some(rich) = rich {
                        rich
                    } else if let Some(text) = &self.platform_text {
                        super::platform_text::emit(text, ui, h, first)
                    } else {
                        super::text::emit(ui, h, first)
                    });
            }
        } else {
            // an inline span: its box is the paragraph's content box, so it has no SetPaint and no transform;
            // its backgrounds and decorations are a SetInlinePaint
            let span = ui.kind_of(i) == super::inline::K_TEXT_EL && ui.rich_owner(i) != 0;
            if span {
                if flags & (D_PAINT | D_NEW | D_BOX) != 0 {
                    out.extend(super::inline::paint::emit_inline_paint(ui, i, first));
                }
            } else if flags & (D_PAINT | D_NEW) != 0 {
                let color = text_color(ui, i);
                if let Some(start) = &starting {
                    emit_paint(out, id, start, true, color);
                }
                emit_paint(
                    out,
                    id,
                    &s,
                    first && starting.is_none(),
                    color,
                );
                self.keyframes(ui, id, idx, &s, first && !appearing, input.rect, out);
                if let Some(start) = &starting {
                    self.transform(id, idx, start, true, out);
                }
                if flags & D_REBIND != 0 && !first {
                    self.rows[idx].transform = Some([f32::NAN; 3]);
                }
                self.transform(
                    id,
                    idx,
                    &s,
                    first && starting.is_none(),
                    out,
                );
                let anchor = ui.anchor(h);
                let aid = if ui.valid(anchor.handle as i64) {
                    group_id(anchor.handle as u32)
                } else {
                    0
                };
                let record = AnchorRec {
                    id,
                    anchor: aid,
                    mode: anchor.placement,
                    gap: anchor.gap,
                    pad: anchor.padding,
                    rect: anchor.rect,
                };
                let sent = self.rows[idx].anchor.as_deref();
                if !(anchor.handle == 0 && sent.is_none()) && sent != Some(&record) {
                    out.push(Command::Anchor(record));
                    self.rows[idx].anchor = Some(Box::new(record));
                }
            } else if flags & D_BOX != 0 && s.animation as u32 > 4 {
                // keyframes relative to the width follow a new one
                self.keyframes(ui, id, idx, &s, first && !appearing, input.rect, out);
            }
            // a rich paragraph's owner: its decorations' SetInlinePaint and the ellipsis
            if !span && ui.kind_of(i) == super::inline::K_TEXT_EL && flags & (D_NEW | D_PAINT | D_BOX | D_TEXT) != 0 {
                out.extend(super::inline::paint::emit_inline_paint(ui, i, first));
                let text = self.platform_text.clone();
                out.extend(super::inline::paint::emit_ellipsis(text.as_ref(), ui, i, first));
            }
            if ui.kind_of(i) == K_ICON && flags & (D_NEW | D_PAINT | D_BOX) != 0 {
                self.icon(ui, i, &s, first, out);
            }
            if ui.kind_of(i) == K_IMAGE && flags & (D_NEW | D_PAINT | D_BOX) != 0 {
                self.image(ui, i, &s, out);
            }
        }
        out.hidden = None;
        if std::mem::take(&mut out.hidden_image) {
            self.rows[idx].image = 0;
        }
        if first {
            let mut c = ui.link(1, i);
            while c != 0 {
                self.emit(ui, c, out);
                c = ui.link(3, c);
            }
        }
    }
    fn transform(
        &mut self,
        id: u32,
        i: usize,
        s: &StyleProps,
        first: bool,
        out: &mut Encoder,
    ) {
        let previous = if first {
            [0.0, 1.0, 1.0]
        } else {
            self.rows[i].transform.unwrap_or([0.0, 1.0, 1.0])
        };
        let next = [s.rotate as f32, s.scale_x as f32, s.scale_y as f32];
        self.rows[i].transform = Some(next);
        let motion = if !first && s.transition as u32 & T_POSITION != 0 {
            style_motion(s)
        } else {
            None
        };
        for (k, prop) in [
            (0, Prop::Rotate),
            (1, Prop::ScaleX),
            (2, Prop::ScaleY),
        ] {
            if previous[k] != next[k] {
                out.push(Command::Animate(AnimateRec {
                    id,
                    prop,
                    target: next[k],
                    delay: if motion.is_some() && s.mask3 & M_DELAY != 0 {
                        s.delay
                    } else {
                        0.0
                    },
                    motion: motion.unwrap_or_default(),
                    ..Default::default()
                }));
            }
        }
    }
    #[allow(clippy::too_many_arguments)]
    fn keyframes(&mut self, ui: &Ui, id: u32, idx: usize, s: &StyleProps, instant: bool, rect: [f32; 4], out: &mut Encoder) {
        let table = keyframe_table(&ui.styles, s.animation as u32);
        let size = [rect[2].into(), rect[3].into()];
        if let Some(tracks) = self.rows[idx].animation.update(id, s, instant, size, ui.font_scale(), &table) {
            out.extend(tracks.into_iter().map(Command::Track));
        }
    }
    fn image(
        &mut self,
        ui: &mut Ui,
        i: u32,
        s: &StyleProps,
        out: &mut Encoder,
    ) {
        let h = ui.handle_of(i);
        let id = group_id(h as u32);
        let image = ui.image(h);
        let (nw, nh) = ui.images.natural(image);
        let [_, _, w, h] = ui.layout_box(i);
        let rect = image_rect(
            [w, h],
            [0, 1, 2, 3].map(|k| ui.pad_at(i, k) as f32),
            super::style::border_sides(s),
            [nw as f32, nh as f32],
            s.object_fit,
        );
        if image == 0 || rect.is_none() {
            if self.rows[i as usize].image != 0 {
                out.push(Command::Image(ImageRec {
                    id,
                    ..Default::default()
                }));
                self.rows[i as usize].image = 0;
            }
            return;
        }
        if ui.images.needs_upload(image) && self.uploads.insert(image) {
            if let Some(upload) = ui.images.prepare_upload(image) { out.upload(upload); }
        }
        let rect = rect.unwrap();
        let [dx, dy, dw, dh] = rect.dest;
        let [cx0, cy0, cx1, cy1] = rect.clip;
        out.push(Command::Image(ImageRec {
            id,
            image,
            dx,
            dy,
            dw,
            dh,
            cx0,
            cy0,
            cx1,
            cy1,
            ..Default::default()
        }));
        self.rows[i as usize].image = image;
    }
}
/// `visibility: hidden`: the node's own paint records become transparent (no background, border, shadow, ring; glyphs with
/// alpha 0; no image). Geometry, transforms and animation tracks stay. Returns whether an image was cleared.
fn hide_own_paint(command: &mut Command, id: u32) -> bool {
    match command {
        Command::Paint(p) if p.id == id => {
            p.background = 0;
            p.borderColor = 0;
            p.shadowColor = 0;
            p.ringColor = 0;
            p.ringOffsetColor = 0;
            p.anim = 0;
            p.motion = Default::default();
        }
        Command::Glyphs(g, _) if g.id == id => {
            g.color &= !0xff;
            g.motion = Default::default();
        }
        Command::TextRun(t, _) if t.id == id => {
            t.color &= !0xff;
            t.motion = Default::default();
        }
        Command::InlinePaint(r, shapes) if r.id == id => {
            shapes.clear();
            r.count = 0;
        }
        Command::Image(r) if r.id == id => {
            let image = r.image != 0;
            *r = ImageRec { id, ..Default::default() };
            return image;
        }
        _ => {}
    }
    false
}
fn text_color(ui: &Ui, i: u32) -> u32 {
    let mut p = ui.link(0, i);
    while p != 0 {
        let s = ui.cs(p);
        if s.mask & B_COLOR != 0 {
            return s.color;
        }
        p = ui.link(0, p);
    }
    0x000000ff
}
fn keyframe_table(styles: &UiStyle, a: u32) -> Vec<f64> {
    if a < KF_BASE {
        return vec![];
    }
    let start = styles.kf_start(a - KF_BASE);
    if start < 0 {
        return vec![];
    }
    let mut q = start as u32;
    let count = styles.kf_at(q) as u32;
    let mut out = vec![count as f64];
    q += 1;
    for _ in 0..count {
        let n = styles.kf_at(q + 2) as u32;
        for k in 0..3 + n * 7 {
            out.push(styles.kf_at(q + k));
        }
        q += 3 + n * 7;
    }
    out
}
impl Producer {
    fn icon(
        &self,
        ui: &Ui,
        i: u32,
        s: &StyleProps,
        first: bool,
        out: &mut Encoder,
    ) {
        let h = ui.handle_of(i);
        let id = group_id(h as u32);
        let icon = ui.icon(h);
        let [bt, br, bb, bl] = super::style::border_sides(s);
        let [pt, pr, pb, pl] = [0, 1, 2, 3].map(|k| ui.pad_at(i, k) as f32);
        let [_, _, w, h] = ui.layout_box(i);
        let cw = w - pl - pr - bl - br;
        let ch = h - pt - pb - bt - bb;
        let size = if cw < ch { cw } else { ch };
        let (color, motion, delay) = super::text::text_paint(ui, i, first);
        if delay > 0.0 {
            out.push(Command::Delay { id, ms: delay });
        }
        if icon == 0 || size <= 0.0 || size.is_nan() {
            if !first {
                out.push(Command::Glyphs(
                    GlyphsRec {
                        id,
                        color,
                        font: 2,
                        motion: motion.unwrap_or_default(),
                        ..Default::default()
                    },
                    vec![],
                ));
            }
            return;
        }
        out.push(Command::Glyphs(
            GlyphsRec {
                id,
                color,
                size,
                font: 2,
                count: 1,
                motion: motion.unwrap_or_default(),
            },
            vec![Glyph {
                glyph: icon - 1,
                x: pl + bl + (cw - size) / 2.0,
                y: pt + bt + (ch - size) / 2.0,
            }],
        ));
    }
}

#[cfg(test)]
mod placement_tests {
    use super::*;
    use crate::{compositor::Comp, transport::{Config, Transport}, ui::{extras::Anchor, hit_test::UiHitTree}};

    fn frame(ui: &mut Ui, producer: &mut Producer, transport: &mut Transport, comp: &mut Comp, root: i64) {
        ui.layout(root, 200., 200.);
        let mut tx = producer.generate_presented(ui, Some(transport)).tx;
        transport.commit(&mut tx).unwrap(); comp.frame(0.);
    }

    #[test]
    fn an_image_detached_before_upload_acknowledgement_is_released() {
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let image = ui.create_element(K_IMAGE as i32);
        ui.insert(root, image, 0);
        let id = ui.images.add(crate::image::Decoded { width: 1, height: 1, pixels: vec![u32::MAX] }).unwrap();
        let pixels = std::sync::Arc::downgrade(&ui.images.prepare_upload(id).unwrap().image);
        ui.set_image(image, id, 2);
        ui.layout(root, 200., 200.);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        let mut tx = Transaction::new();
        let (next, _) = p.prepare(&mut ui, Some(&t), &mut tx, false).unwrap();
        ui.set_image(image, 0, 0);
        assert!(ui.images.releases().is_empty());
        t.commit(&mut tx).unwrap();
        next.commit_baseline(&mut p, &mut ui);
        comp.frame(0.);
        assert!(pixels.upgrade().is_some());
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        assert!(pixels.upgrade().is_none());
    }

    #[test]
    fn retained_slot_moves_once_before_old_parent_removal() {
        let mut ui = Ui::default();
        let [root, old, new, page, anchor] = std::array::from_fn(|_| ui.create_element(1));
        for (parent, child) in [(root, old), (root, new), (old, page), (new, anchor)] {
            ui.insert(parent, child, 0);
        }
        let mut producer = Producer::new(root);
        ui.layout(root, 200., 200.);
        producer.generate(&mut ui);
        ui.insert(new, page, anchor);
        ui.remove(old);
        ui.layout(root, 200., 200.);
        let frame = producer.generate(&mut ui);
        let id = group_id(page as u32);
        assert_eq!(frame.tx.moved(), [id]);
        assert_eq!(ui.parent(page), new);
        assert_eq!(frame.commands.iter().filter_map(|c| match c {
            Command::Insert { id: child, before, .. } if *child == id => Some(*before),
            _ => None,
        }).collect::<Vec<_>>(), [group_id(anchor as u32)]);
        assert!(!frame.tx.is_empty());
    }

    #[test]
    fn reversible_exit_preserves_geometry_and_settles_once() {
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let child = ui.create_element(1);
        ui.insert(root, child, 0);
        ui.set_style_value(child, 0, 1, 33.);
        ui.set_style_value(child, 1, 1, 17.);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        frame(&mut ui, &mut p, &mut t, &mut c, root);
        let rect = ui.node_box(child);
        for ticket in [1, 0, 2] {
            ui.set_exit_lease(child, ticket, true);
        }
        frame(&mut ui, &mut p, &mut t, &mut c, root);
        assert_eq!(ui.node_box(child), rect);
        let settled: Vec<_> = std::iter::from_fn(|| t.poll())
            .filter(|e| e.kind == crate::wire::CompositorEventKind::ExitSettled)
            .map(|e| (e.id, e.a)).collect();
        assert_eq!(settled, [(child as u32, 2.)]);
        // A lease for a removed node is refused by the UiCommit reader (segments/channel.rs stale_lease_and_palette_are_refused).
    }

    #[test]
    fn anchor_gap_padding_updates_are_emitted_and_hit_uses_same_placement() {
        let mut ui = Ui::default();
        let root = ui.create_element(1); let target = ui.create_element(1); let overlay = ui.create_element(1);
        ui.insert(root, target, 0); ui.insert(root, overlay, 0);
        for h in [target, overlay] { ui.set_style_value(h, 0, 1, 20.); ui.set_style_value(h, 1, 1, 10.); }
        ui.set_style_value(overlay, 9, 1, 2.);
        ui.set_anchor(overlay, Anchor { handle: target as u64, placement: 32, gap: 3., padding: 2., ..Anchor::default() }).unwrap();
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        frame(&mut ui, &mut p, &mut t, &mut c, root);
        let a = t.presented(group_id(overlay as u32)).unwrap();
        assert_eq!([a.x, a.y], [2., 13.]);
        ui.set_anchor(overlay, Anchor { handle: target as u64, placement: 32, gap: 9., padding: 7., ..Anchor::default() }).unwrap();
        frame(&mut ui, &mut p, &mut t, &mut c, root);
        let a = t.presented(group_id(overlay as u32)).unwrap();
        assert_eq!([a.x, a.y], [7., 19.]);
        let hit = UiHitTree { ui: &ui, transport: Some(&t), root };
        assert_eq!(hit.absolute_position(ui.index(overlay), 0), [7., 19.]);
        assert_eq!(hit.pick(8., 20.), overlay);
    }
    #[test]
    fn sticky_producer_and_hit_testing_follow_presented_scroll_without_layout() {
        let mut ui = Ui::default();
        let root = ui.create_element(1); let scroller = ui.create_element(1); let sticky = ui.create_element(1); let content = ui.create_element(1);
        ui.insert(root, scroller, 0); ui.insert(scroller, sticky, 0); ui.insert(scroller, content, 0);
        ui.set_style_value(scroller, 0, 1, 100.); ui.set_style_value(scroller, 1, 1, 100.); ui.set_style_value(scroller, 35, 1, 1.);
        ui.set_style_value(sticky, 0, 1, 100.); ui.set_style_value(sticky, 1, 1, 20.); ui.set_style_value(sticky, 9, 1, 3.); ui.set_style_value(sticky, 3, 1, 5.);
        ui.set_style_value(content, 1, 1, 300.);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        frame(&mut ui, &mut p, &mut t, &mut c, root);
        let mut tx = Transaction::new();
        tx.animate(group_id(scroller as u32), AnimateRec { prop: Prop::ScrollY, target: 60., ..Default::default() }).unwrap();
        t.commit(&mut tx).unwrap(); c.frame(0.);
        let a = t.presented(group_id(sticky as u32)).unwrap();
        assert_eq!([a.x, a.y], [0., 5.]);
        let hit = UiHitTree { ui: &ui, transport: Some(&t), root };
        assert_eq!(hit.absolute_position(ui.index(sticky), 0), [0., 5.]);
        assert_eq!(hit.pick(10., 10.), sticky);
        ui.set_style_value(scroller, 35, 1, 0.);
        frame(&mut ui, &mut p, &mut t, &mut c, root);
        let a = t.presented(group_id(sticky as u32)).unwrap();
        assert_eq!([a.x, a.y], [0., 0.]);
        assert_eq!(t.presented(group_id(scroller as u32)).unwrap().scrollY, 0.);
        let hit = UiHitTree { ui: &ui, transport: Some(&t), root };
        assert_eq!(hit.absolute_position(ui.index(sticky), 0), [0., 0.]);
        assert_eq!(hit.pick(10., 1.), sticky);
    }
    #[test]
    fn hidden_overflow_establishes_nearest_sticky_scrollport() {
        let mut ui = Ui::default();
        let root = ui.create_element(1); let clip = ui.create_element(1); let sticky = ui.create_element(1); let content = ui.create_element(1);
        ui.insert(root, clip, 0); ui.insert(clip, sticky, 0); ui.insert(root, content, 0);
        ui.set_style_value(root, 35, 1, 1.);
        ui.set_style_value(clip, 1, 1, 80.);
        ui.set_style_value(clip, 34, 1, 2.); ui.set_style_value(clip, 35, 1, 2.);
        ui.set_style_value(sticky, 1, 1, 20.); ui.set_style_value(sticky, 9, 1, 3.); ui.set_style_value(sticky, 3, 1, 5.);
        ui.set_style_value(content, 1, 1, 300.);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut c = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        frame(&mut ui, &mut p, &mut t, &mut c, root);
        let mut tx = Transaction::new();
        tx.animate(group_id(root as u32), AnimateRec { prop: Prop::ScrollY, target: 20., ..Default::default() }).unwrap();
        t.commit(&mut tx).unwrap(); c.frame(0.);
        let a = t.presented(group_id(sticky as u32)).unwrap();
        assert_eq!(a.y, -15.);
        let hit = UiHitTree { ui: &ui, transport: Some(&t), root };
        assert_eq!(hit.absolute_position(ui.index(sticky), 0), [0., -15.]);
        assert_eq!(hit.pick(10., 2.), sticky);
    }

    #[test]
    fn z_index_orders_paint_inserts_and_both_hit_testers() {
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let [a, b, c] = [ui.create_element(1), ui.create_element(1), ui.create_element(1)];
        for h in [a, b, c] {
            ui.insert(root, h, 0);
            ui.set_style_value(h, 9, 1, 2.);
            for prop in [0, 1] { ui.set_style_value(h, prop, 1, 50.); }
        }
        let flow = ui.create_element(1);
        ui.insert(root, flow, 0);
        for prop in [0, 1] { ui.set_style_value(flow, prop, 1, 50.); }
        ui.set_style_value(a, SV_ZINDEX, 1, 5.);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        let order = |ui: &Ui| ui.paint_order(ui.index(root)).into_iter().map(|i| ui.handle_of(i)).collect::<Vec<_>>();
        assert_eq!(order(&ui), [flow, b, c, a]);
        assert_eq!(ui.hit_test(root, 10., 10.), a);
        assert_eq!(UiHitTree { ui: &ui, transport: Some(&t), root }.pick(10., 10.), a);
        // Negative z goes below the flow; only the restacked child is re-inserted.
        ui.set_style_value(a, SV_ZINDEX, 1, -1.);
        ui.layout(root, 200., 200.);
        let commands = p.generate_presented(&mut ui, Some(&t)).commands;
        let inserts: Vec<_> = commands.iter().filter_map(|c| match c { Command::Insert { id, before, .. } => Some((*id, *before)), _ => None }).collect();
        assert_eq!(inserts, [(group_id(a as u32), group_id(flow as u32))]);
        assert_eq!(order(&ui), [a, flow, b, c]);
        assert_eq!(ui.hit_test(root, 10., 10.), c);
        ui.set_style_value(c, 9, 1, 0.);
        assert_eq!(order(&ui), [a, c, flow, b]);
        // Removing the inline value restores tree order among positioned siblings.
        ui.set_style_value(a, SV_ZINDEX, 0, 0.);
        assert_eq!(order(&ui), [c, flow, a, b]);
        assert_eq!(ui.hit_test(root, 10., 10.), b);
    }

    #[test]
    fn a_sticky_box_stays_inside_its_parents_content_box() {
        let mut ui = Ui::default();
        let [root, section, sticky] = [0; 3].map(|_| ui.create_element(1));
        ui.insert(root, section, 0);
        ui.insert(section, sticky, 0);
        for (h, key, v) in [(root, 35, 1.), (section, 1, 100.), (section, 17, 10.), (section, 19, 40.), (sticky, 1, 20.), (sticky, 9, 3.), (sticky, 3, 0.)] {
            ui.set_style_value(h, key, 1, v);
        }
        ui.layout(root, 200., 200.);
        let rec = super::super::hit_test::sticky_record(&ui, ui.index(sticky)).unwrap();
        assert_eq!([rec.minY, rec.maxY], [10., 60.]);
    }

    #[test]
    fn z_index_orders_flex_items_that_are_not_positioned() {
        let mut ui = Ui::default();
        let root = ui.create_element(1);
        let [a, b] = [ui.create_element(1), ui.create_element(1)];
        for h in [a, b] {
            ui.insert(root, h, 0);
        }
        ui.set_style_value(a, SV_ZINDEX, 1, 1.);
        let order = |ui: &Ui| ui.paint_order(ui.index(root)).into_iter().map(|i| ui.handle_of(i)).collect::<Vec<_>>();
        assert_eq!(order(&ui), [a, b]);
        ui.set_style_value(root, 27, 1, 1.); // display: flex
        assert_eq!(order(&ui), [b, a]);
    }

    /// A class table with one unconditional record per style (StyleId k + 1 is `rows[k]`).
    fn class_table(rows: &[StyleProps]) -> Vec<f64> {
        let mut data = vec![-2.0, (rows.len() + 1) as f64, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 0.0];
        data.extend(std::iter::repeat_n(1.0, rows.len()));
        for props in rows {
            data.extend([0.0; 7]);
            data.extend(props.fields());
        }
        data
    }

    #[test]
    fn overscroll_class_and_inline_override_update_scroll_flags_without_resizing() {
        let mut ui = Ui::default();
        let contain = StyleProps {
            mask4: T_OVERSCROLLBEHAVIORX | T_OVERSCROLLBEHAVIORY,
            overscroll_behavior_x: 1, overscroll_behavior_y: 1, ..Default::default()
        };
        ui.register_styles(&class_table(&[contain])).unwrap();
        let root = ui.create_element(1);
        ui.set_style(root, 1);
        ui.set_style_value(root, SV_OVERFLOWY, 1, 1.);
        let mut producer = Producer::new(root);
        for (mode, value, expected) in [(1, 2., 2), (1, 0., 0), (0, 0., 1)] {
            ui.set_style_value(root, SV_OVERSCROLL_BEHAVIOR_Y, mode, value);
            ui.layout(root, 200., 200.);
            let frame = producer.generate_presented(&mut ui, None);
            let flags = frame.commands.iter().find_map(|command| match command {
                Command::Scroll(r) => Some(r.flags),
                _ => None,
            }).expect("changed policy must reach the compositor");
            assert_eq!(ScrollFlag::overscroll(flags, 0), 1);
            assert_eq!(ScrollFlag::overscroll(flags, 1), expected);
        }
    }

    #[test]
    fn pointer_events_none_is_inherited_skipped_by_both_hit_testers_and_auto_restores() {
        let mut ui = Ui::default();
        let none = StyleProps { mask3: M_POINTEREVENTS, pointer_events: 1, ..StyleProps::default() };
        let auto = StyleProps { mask3: M_POINTEREVENTS, pointer_events: 0, ..StyleProps::default() };
        ui.register_styles(&class_table(&[none, auto])).unwrap();
        let root = ui.create_element(1);
        let under = ui.create_element(1);
        let veil = ui.create_element(1);
        let deco = ui.create_element(1);
        let live = ui.create_element(1);
        ui.insert(root, under, 0); ui.insert(root, veil, 0); ui.insert(veil, deco, 0); ui.insert(veil, live, 0);
        for h in [under, veil] { ui.set_style_value(h, 9, 1, 2.); }
        for (h, w) in [(under, 100.), (veil, 100.), (deco, 20.), (live, 20.)] { ui.set_style_value(h, 0, 1, w); ui.set_style_value(h, 1, 1, w); }
        // top 0 as well: with top auto an absolute box takes its CSS static position (below `deco`).
        ui.set_style_value(live, 9, 1, 2.); ui.set_style_value(live, 2, 1, 50.); ui.set_style_value(live, 3, 1, 0.);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        let picks = |ui: &mut Ui, t: &Transport| [(5., 5.), (30., 30.), (55., 5.)]
            .map(|(x, y)| (ui.hit_test(root, x, y), UiHitTree { ui: &*ui, transport: Some(t), root }.pick(x, y)));
        // Without pointer-events the veil and its children are on top.
        assert_eq!(picks(&mut ui, &t), [(deco, deco), (veil, veil), (live, live)]);
        // none on the veil: the veil and deco (inheriting none) pass through to `under`.
        ui.set_style(veil, 1);
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        assert_eq!(picks(&mut ui, &t), [(under, under), (under, under), (under, under)]);
        // A child with pointer-events-auto is hit again inside the none subtree.
        ui.set_style(live, 2);
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        assert_eq!(picks(&mut ui, &t), [(under, under), (under, under), (live, live)]);
        // Back to unset: everything hits as before.
        ui.set_style(veil, 0);
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        assert_eq!(picks(&mut ui, &t), [(deco, deco), (veil, veil), (live, live)]);
    }

    /// A list of 400 points of content at `rect` under `parent`.
    fn list(ui: &mut Ui, parent: i64, rect: [f64; 4]) -> i64 {
        let n = at(ui, parent, rect);
        ui.set_style_value(n, 35, 1, 1.);
        let content = ui.create_element(1);
        ui.insert(n, content, 0);
        ui.set_style_value(content, 1, 1, 400.);
        n
    }
    fn at(ui: &mut Ui, parent: i64, [x, y, w, h]: [f64; 4]) -> i64 {
        let n = ui.create_element(1);
        ui.insert(parent, n, 0);
        for (prop, v) in [(9, 2.), (2, x), (3, y), (0, w), (1, h)] { ui.set_style_value(n, prop, 1, v); }
        n
    }

    /// 13-01, 13-02: what lets a pointer through in the UI's hit test lets a wheel through in the compositor.
    #[test]
    fn a_wheel_goes_through_what_lets_a_pointer_through() {
        let mut ui = Ui::default();
        let none = StyleProps { mask3: M_POINTEREVENTS, pointer_events: 1, ..StyleProps::default() };
        let hidden = StyleProps { mask3: M_VISIBILITY, visibility: 1, ..StyleProps::default() };
        ui.register_styles(&class_table(&[none, hidden])).unwrap();
        let root = ui.create_element(1);
        list(&mut ui, root, [0., 0., 100., 100.]);
        let veil = at(&mut ui, root, [0., 0., 100., 100.]);
        at(&mut ui, veil, [0., 0., 50., 50.]);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        for (class, through) in [(0, false), (1, true), (0, false), (2, true), (0, false)] {
            ui.set_style(veil, class);
            frame(&mut ui, &mut p, &mut t, &mut comp, root);
            assert_eq!(comp.wheel_at(5., 5., 0., 10.) != 0, through, "class {class}");
        }
    }

    /// 13-21: a focused node with both a ring and an outline shows the outline.
    #[test]
    fn a_focused_node_shows_its_outline_over_its_ring() {
        for (state, want) in [(0, 1.), (S_FOCUS, 4.)] {
            let mut ui = Ui::default();
            let root = ui.create_element(1);
            let n = at(&mut ui, root, [0., 0., 10., 10.]);
            ui.set_style_value(n, 46, 1, 1.);
            ui.set_style_value(n, 50, 1, 4.);
            ui.set_state_bits(n, S_FOCUS, state);
            ui.layout(root, 200., 200.);
            let frame = Producer::new(root).generate_presented(&mut ui, None);
            let ring = frame.commands.iter().find_map(|c| match c { Command::Paint(r) if r.id == group_id(n as u32) => Some(r.ringWidth), _ => None });
            assert_eq!(ring, Some(want));
        }
    }

    /// 13-42: both hit testers see a box through its `rotate` and `scale`.
    #[test]
    fn rotate_and_scale_are_hit_where_they_are_drawn() {
        type Case = ([f64; 4], &'static [(u32, f64)], &'static [(f64, f64, bool)]);
        let cases: [Case; 3] = [
            ([0., 90., 200., 20.], &[(53, -90.)], &[(100., 10., true), (100., 190., true), (10., 100., false)]),
            ([80., 80., 40., 40.], &[(54, 1.5), (55, 1.5)], &[(75., 100., true), (65., 100., false)]),
            ([80., 80., 40., 40.], &[(54, 0.), (55, 0.)], &[(100., 100., false)]),
        ];
        for (rect, values, points) in cases {
            let mut ui = Ui::default();
            let root = ui.create_element(1);
            let n = list(&mut ui, root, rect);
            for &(prop, v) in values { ui.set_style_value(n, prop, 1, v); }
            let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
            let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
            let mut p = Producer::new(root);
            frame(&mut ui, &mut p, &mut t, &mut comp, root);
            for &(x, y, hit) in points {
                let picked = UiHitTree { ui: &ui, transport: Some(&t), root }.pick(x, y);
                assert_eq!((picked != root, comp.wheel_at(x, y, 0., 10.) != 0), (hit, hit), "{values:?} at {x} {y}");
            }
        }
    }

    /// Boxes at absolute places, `touch-target` of 44 on those asked: which box a finger hits and which the mouse.
    #[test]
    fn a_finger_hits_the_nearest_touch_target_on_a_background_and_never_takes_the_box_of_a_neighbour() {
        let mut ui = Ui::default();
        let target = StyleProps { mask4: T_TOUCHMIN, touch_min: 44., ..StyleProps::default() };
        let through = StyleProps { mask3: M_POINTEREVENTS, pointer_events: 1, ..StyleProps::default() };
        ui.register_styles(&class_table(&[target, through])).unwrap();
        let root = ui.create_element(1);
        let add = |ui: &mut Ui, parent: i64, class: i32, [x, y, w, h]: [f64; 4]| {
            let n = ui.create_element(1);
            ui.insert(parent, n, 0);
            ui.set_style(n, class);
            for (prop, v) in [(9, 2.), (2, x), (3, y), (0, w), (1, h)] { ui.set_style_value(n, prop, 1, v); }
            n
        };
        // Two targets of 20 with 10 between them, in a box that is no larger than they are; a plain box close below the first.
        let row = add(&mut ui, root, 0, [40., 40., 50., 20.]);
        let first = add(&mut ui, row, 1, [0., 0., 20., 20.]);
        let second = add(&mut ui, row, 1, [30., 0., 20., 20.]);
        let plain = add(&mut ui, root, 0, [40., 65., 50., 20.]);
        // A target in a box that clips; one that is passed through; a large one.
        let clip = add(&mut ui, root, 0, [140., 40., 24., 24.]);
        ui.set_style_value(clip, 34, 1, 2.); ui.set_style_value(clip, 35, 1, 2.);
        let cut = add(&mut ui, clip, 1, [2., 2., 20., 20.]);
        let veiled = add(&mut ui, root, 2, [140., 100., 20., 20.]);
        let under = add(&mut ui, veiled, 1, [0., 0., 20., 20.]);
        let large = add(&mut ui, root, 1, [20., 120., 60., 60.]);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        let at = |ui: &Ui, x, y| { let tree = UiHitTree { ui, transport: Some(&t), root }; (tree.touch(x, y), tree.pick(x, y)) };
        for (x, y, finger, mouse, what) in [
            (50., 50., first, first, "in its box"),
            (29., 50., first, root, "left of it, outside its parent"),
            (27., 50., root, root, "more than 12 away"),
            (50., 29., first, root, "above"),
            (64., 50., first, row, "between the two, nearer to the first"),
            (66., 50., second, row, "between the two, nearer to the second"),
            (65., 50., second, row, "in the middle: the later one"),
            (71., 50., second, second, "the box of the second, in the enlarged box of the first"),
            (50., 66., plain, plain, "the box of a neighbour"),
            (50., 63., first, root, "before that box"),
            (163., 50., cut, clip, "in the box that clips"),
            (166., 50., root, root, "cut off by it"),
            (139., 110., root, root, "one that lets pointers through"),
            (81., 150., root, root, "one that is large enough"),
            (79., 150., large, large, "its box"),
        ] { assert_eq!(at(&ui, x, y), (finger, mouse), "{what}"); }
        assert_ne!(under, 0);
        // The class goes, the enlarged box with it; it comes with a subtree that is inserted later.
        ui.set_style(first, 0);
        assert_eq!(at(&ui, 29., 50.).0, root);
        let late = ui.create_element(1);
        let inner = ui.create_element(1);
        ui.insert(late, inner, 0);
        ui.set_style(inner, 1);
        for (n, x) in [(late, 100.), (inner, 0.)] { for (prop, v) in [(9, 2.), (2, x), (3, 0.), (0, 20.), (1, 20.)] { ui.set_style_value(n, prop, 1, v); } }
        ui.insert(root, late, 0);
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        let tree = UiHitTree { ui: &ui, transport: Some(&t), root };
        assert_eq!((tree.touch(125., 10.), tree.pick(125., 10.)), (inner, root));
    }

    #[test]
    fn cursor_is_inherited_text_takes_its_parent_hover_variants_and_combined_classes_carry_it() {
        use crate::ui::style::{CURSOR_DEFAULT, CURSOR_NOT_ALLOWED, CURSOR_POINTER, CURSOR_TEXT, M_CURSOR, S_HOVER};
        let cursor = |c: u32| StyleProps { mask3: M_CURSOR, cursor: c as u8, ..StyleProps::default() };
        let (pointer, default, text, not_allowed) = (cursor(CURSOR_POINTER), cursor(CURSOR_DEFAULT), cursor(CURSOR_TEXT), cursor(CURSOR_NOT_ALLOWED));
        let plain = StyleProps::default();
        // Styles 1–4: one unconditional record each; style 5: pointer, and default under hover:
        let mut data = vec![-2.0, 6.0, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 0.0, 1.0, 1.0, 1.0, 1.0, 2.0];
        for props in [&pointer, &text, &not_allowed, &plain] {
            data.extend([0.0; 7]);
            data.extend(props.fields());
        }
        data.extend([0.0; 7]);
        data.extend(pointer.fields());
        data.extend([S_HOVER as f64, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0]);
        data.extend(default.fields());
        let mut ui = Ui::default();
        ui.register_styles(&data).unwrap();
        let root = ui.create_element(1);
        let card = ui.create_element(1);
        let label = ui.create_element(1);
        let words = ui.create_text(vec![b'h' as u16, b'i' as u16]);
        let field = ui.create_element(1);
        ui.insert(root, card, 0); ui.insert(card, label, 0); ui.insert(label, words, 0); ui.insert(card, field, 0);
        // Nothing set: auto everywhere; an invalid handle is auto too.
        assert_eq!([root, card, label, words, field, 0, 9999].map(|h| ui.cursor(h)), [0; 7]);
        // pointer on the card: inherited by the label, its text and the field.
        ui.set_style(card, 1);
        assert_eq!([root, card, label, words, field].map(|h| ui.cursor(h)), [0, 2, 2, 2, 2]);
        // A child's own value wins over the inherited one; the text node takes its parent's.
        ui.set_style(field, 2);
        ui.set_style(label, 3);
        assert_eq!([card, label, words, field].map(|h| ui.cursor(h)), [2, 7, 7, 3]);
        // A label without cursor (style 4) inherits again.
        ui.set_style(label, 4);
        assert_eq!(ui.cursor(words), 2);
        // hover:cursor-default replaces pointer while hovered, and back.
        ui.set_style(card, 5);
        assert_eq!(ui.cursor(label), 2);
        ui.set_hover(card, true);
        assert_eq!([card, label].map(|h| ui.cursor(h)), [1, 1]);
        ui.set_hover(card, false);
        assert_eq!(ui.cursor(card), 2);
        // Combined classes (a class array): the later class's cursor wins, a class without one keeps the earlier one's.
        let both = ui.combine_styles(&[1, 3]).unwrap();
        ui.set_style(card, both as i32);
        assert_eq!(ui.cursor(card), 7);
        let keep = ui.combine_styles(&[2, 4]).unwrap();
        ui.set_style(card, keep as i32);
        assert_eq!(ui.cursor(card), 3);
    }

    #[test]
    fn user_select_and_caret_color_are_inherited_with_field_defaults() {
        use crate::ui::style::{M_CARETCOLOR, M_USERSELECT};
        // select-* (0 auto, 1 none, 2 text, 3 all) and caret-* (0xRRGGBBAA) inherit as in CSS.
        let none = StyleProps { mask3: M_USERSELECT, user_select: 1, ..StyleProps::default() };
        let text = StyleProps { mask3: M_USERSELECT, user_select: 2, ..StyleProps::default() };
        let red = StyleProps { mask3: M_CARETCOLOR, caret_color: 0xff0000ff, ..StyleProps::default() };
        let mut data = vec![-2.0, 4.0, 640.0, 768.0, 1024.0, 1280.0, 1536.0, 0.0, 0.0, 1.0, 1.0, 1.0];
        for props in [&none, &text, &red] {
            data.extend([0.0; 7]);
            data.extend(props.fields());
        }
        let mut ui = Ui::default();
        ui.register_styles(&data).unwrap();
        let root = ui.create_element(1);
        let card = ui.create_element(1);
        let words = ui.create_text(vec![b'h' as u16]);
        // The button is a view with role button (the built-in kind 3 is retired), so it has no UA select-none
        let button = ui.create_element(1);
        let label = ui.create_text(vec![b'b' as u16]);
        let field = ui.create_element(7);
        ui.insert(root, card, 0); ui.insert(card, words, 0); ui.insert(card, button, 0); ui.insert(button, label, 0); ui.insert(card, field, 0);
        // auto: text and buttons auto (selectable), inputs text (their own selection)
        assert_eq!([root, card, words, button, label, field, 0].map(|h| ui.user_select(h)), [0, 0, 0, 0, 0, 2, 0]);
        // select-none inherits; select-text on a button overrides the UA default.
        ui.set_style(card, 1);
        assert_eq!([card, words].map(|h| ui.user_select(h)), [1, 1]);
        ui.set_style(button, 2);
        assert_eq!(ui.user_select(label), 2);
        // caret-color: unset is 0 (auto); set on an ancestor it inherits.
        assert_eq!(ui.caret_color(field), None);
        ui.set_style(root, 3);
        assert_eq!([field, card].map(|h| ui.caret_color(h)), [Some(0xff0000ff), Some(0xff0000ff)]);
    }

    #[test]
    fn fixed_is_placed_against_the_window_in_window_coordinates_and_hit_outside_clipping_ancestors() {
        // The containing block is the window, whatever the positioned / clipping ancestors; the box is in window coordinates.
        let mut ui = Ui::default();
        let sized = |w: f64, h: f64| StyleProps { mask: B_W | B_H, w_mode: 1, w, h_mode: 1, h, ..StyleProps::default() };
        let clipper = StyleProps {
            mask: B_W | B_H | B_OVERFLOWY | B_PADL | B_PADT, w_mode: 1, w: 50.0, h_mode: 1, h: 50.0, overflow_y: 2, pad_l: 5.0, pad_t: 7.0,
            mask2: C_POSITION, position: POS_RELATIVE as u8, ..StyleProps::default()
        };
        let corner = StyleProps {
            mask2: C_POSITION | C_INSETT | C_INSETR, position: POS_FIXED as u8, inset_t_mode: 1, inset_t: 10.0, inset_r_mode: 1, inset_r: 20.0,
            ..sized(40.0, 30.0)
        };
        let auto = StyleProps { mask2: C_POSITION, position: POS_FIXED as u8, ..sized(10.0, 10.0) };
        let cover = StyleProps {
            mask2: C_POSITION | C_INSETT | C_INSETR | C_INSETB | C_INSETL, position: POS_FIXED as u8,
            inset_t_mode: 1, inset_r_mode: 1, inset_b_mode: 1, inset_l_mode: 1, ..StyleProps::default()
        };
        ui.register_styles(&class_table(&[sized(300.0, 30.0), clipper, corner, auto, cover])).unwrap();
        let root = ui.create_element(1);
        let spacer = ui.create_element(1);
        let clip = ui.create_element(1);
        let fixed = ui.create_element(1);
        let stat = ui.create_element(1);
        ui.insert(root, spacer, 0); ui.insert(root, clip, 0); ui.insert(clip, fixed, 0); ui.insert(clip, stat, 0);
        ui.set_style(spacer, 1); ui.set_style(clip, 2); ui.set_style(fixed, 3); ui.set_style(stat, 4);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        // insets against the 200 × 200 window, not the relative clipper at (0, 30); out of flow (the clipper keeps its size)
        assert_eq!(ui.node_box(fixed), [200.0 - 20.0 - 40.0, 10.0, 40.0, 30.0]);
        assert_eq!(ui.node_box(clip), [0.0, 30.0, 50.0, 50.0]);
        // all insets auto: the static position (the parent's content start) in window coordinates
        assert_eq!(ui.node_box(stat)[..2], [5.0, 37.0]);
        // both hit testers find the fixed node outside its overflow-hidden ancestor
        let picks = |ui: &mut Ui, t: &Transport| [(150., 20.), (20., 40.), (190., 190.)]
            .map(|(x, y)| (ui.hit_test(root, x, y), UiHitTree { ui: &*ui, transport: Some(t), root }.pick(x, y)));
        assert_eq!(picks(&mut ui, &t), [(fixed, fixed), (clip, clip), (root, root)]);
        // inset-0: the whole window
        ui.set_style(stat, 5);
        frame(&mut ui, &mut p, &mut t, &mut comp, root);
        assert_eq!(ui.node_box(stat), [0.0, 0.0, 200.0, 200.0]);
        assert_eq!(picks(&mut ui, &t), [(stat, stat), (stat, stat), (stat, stat)]);
    }

    #[test]
    fn hidden_paint_is_encoded_transparent() {
        let paint = |visibility| {
            let mut ui = Ui::default();
            let style = StyleProps {
                mask: B_BG | B_W | B_H,
                bg: 0xff0000ff,
                w_mode: 1,
                w: 60.0,
                h_mode: 1,
                h: 60.0,
                mask3: M_VISIBILITY,
                visibility,
                ..StyleProps::default()
            };
            ui.register_styles(&class_table(&[style])).unwrap();
            let root = ui.create_element(1);
            let card = ui.create_element(1);
            ui.insert(root, card, 0);
            ui.set_style(card, 1);
            ui.layout(root, 100.0, 100.0);
            let mut tx = Transaction::new();
            Producer::new(root).prepare(&mut ui, None, &mut tx, false).unwrap();
            let record = tx.debug_records().find(|r| r[0] & 0xffff == Op::SetPaint && r[1] == group_id(card as u32));
            record.unwrap()[2]
        };
        assert_eq!([paint(0), paint(1)], [0xff0000ff, 0]);
    }

    #[test]
    fn invisible_keeps_layout_paints_nothing_of_its_own_is_not_hit_and_visible_children_still_are() {
        let mut ui = Ui::default();
        let red = StyleProps { mask: B_BG | B_W | B_H, bg: 0xff0000ff, w_mode: 1, w: 60.0, h_mode: 1, h: 60.0, ..StyleProps::default() };
        let invisible = StyleProps { mask3: M_VISIBILITY, visibility: 1, ..red.clone() };
        let blue = StyleProps { mask: B_BG | B_W | B_H, bg: 0x0000ffff, w_mode: 1, w: 20.0, h_mode: 1, h: 20.0, ..StyleProps::default() };
        let visible = StyleProps { mask3: M_VISIBILITY, visibility: 0, ..blue.clone() };
        ui.register_styles(&class_table(&[red, invisible, blue, visible])).unwrap();
        let root = ui.create_element(1);
        let card = ui.create_element(1);
        let plain = ui.create_element(1);
        let shown = ui.create_element(1);
        let after = ui.create_element(1);
        ui.insert(root, card, 0); ui.insert(card, plain, 0); ui.insert(card, shown, 0); ui.insert(root, after, 0);
        ui.set_style(card, 2); ui.set_style(plain, 3); ui.set_style(shown, 3); ui.set_style(after, 3);
        let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
        let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
        let mut p = Producer::new(root);
        let backgrounds = |ui: &mut Ui, p: &mut Producer, t: &mut Transport, comp: &mut Comp| {
            ui.layout(root, 200., 200.);
            let frame = p.generate_presented(ui, Some(t));
            let bg = |h: i64| frame.commands.iter().rev().find_map(|c| match c { Command::Paint(r) if r.id == group_id(h as u32) => Some(r.background), _ => None });
            let out = [bg(card), bg(plain), bg(shown)];
            let mut tx = frame.tx;
            t.commit(&mut tx).unwrap();
            comp.frame(0.);
            out
        };
        let picks = |ui: &mut Ui, t: &Transport| [(50., 50.), (5., 5.), (5., 25.)]
            .map(|(x, y)| (ui.hit_test(root, x, y), UiHitTree { ui: &*ui, transport: Some(t), root }.pick(x, y)));
        // card invisible: transparent paint, children inherit it; layout keeps the 60px box (after is below it).
        assert_eq!(backgrounds(&mut ui, &mut p, &mut t, &mut comp), [Some(0), Some(0), Some(0)]);
        assert_eq!(ui.node_box(card), [0., 0., 60., 60.]);
        assert_eq!(ui.node_box(after)[1], 60.);
        assert_eq!(picks(&mut ui, &t), [(root, root), (root, root), (root, root)]);
        // A child with `visible` paints and hits again.
        ui.set_style(shown, 4);
        assert_eq!(backgrounds(&mut ui, &mut p, &mut t, &mut comp), [None, None, Some(0x0000ffff)]);
        assert_eq!(picks(&mut ui, &t), [(root, root), (root, root), (shown, shown)]);
        // Back to visible: the whole subtree repaints.
        ui.set_style(card, 1);
        assert_eq!(backgrounds(&mut ui, &mut p, &mut t, &mut comp), [Some(0xff0000ff), Some(0x0000ffff), Some(0x0000ffff)]);
        assert_eq!(picks(&mut ui, &t), [(card, card), (plain, plain), (shown, shown)]);
        assert_eq!(ui.node_box(after)[1], 60.);
    }

    #[test]
    fn textarea_multiline_renders_separate_lines_with_embedded_font() {
        let render_bands = |value: &str, bands: &[(usize, usize)]| {
            let mut ui = Ui::default();
            ui.set_measure(Some(Box::new(EmbeddedFont)));
            let root = ui.create_element(1);
            let area = ui.create_element(K_TEXTAREA as i32);
            let units: Vec<u16> = value.encode_utf16().collect();
            let label = ui.create_text(units.clone());
            ui.insert(root, area, 0);
            ui.insert(area, label, 0);
            ui.set_field_text(area, units).unwrap();
            ui.set_style_value(area, 0, 1, 200.0);
            let mut t = Transport::new(Config { width: 200, height: 200, ..Config::default() }).unwrap();
            let mut comp = Comp::new(t.side(), Box::new(crate::backend::Backend::cpu(200, 200)));
            let mut p = Producer::new(root);
            frame(&mut ui, &mut p, &mut t, &mut comp, root);
            let pixels = comp.backend.read_back();
            let bg = pixels[199 * 200 + 199];
            bands
                .iter()
                .map(|&(y0, y1)| (y0..y1).any(|y| (0..40).any(|x| pixels[y * 200 + x] != bg)))
                .collect::<Vec<_>>()
        };
        assert_eq!(render_bands("AB\nCD", &[(0, 24), (24, 48), (48, 72)]), vec![true, true, false]);
        assert_eq!(render_bands("A\n\nB", &[(0, 24), (24, 48), (48, 72)]), vec![true, false, true]);
        assert_eq!(render_bands("A\r\nB\r\nC", &[(0, 24), (24, 48), (48, 72)]), vec![true, true, true]);
    }
}
