//! Typed UI mutations and bounded, atomic ownership transfer.
#![forbid(unsafe_code)]
use super::{frame::{FrameOp, FrameSeg}, Error, Result, Transport};
use crate::wire::*;
use std::sync::Arc;
use parking_lot::Mutex;

pub(crate) enum FrameResource {
    Image(crate::image::Upload),
    Icons(Arc<crate::icons::IconData>),
    Font(Arc<crate::fonts::FontData>),
    Path(Arc<lapis_path::PathData>),
    Gradient(Option<Arc<lapis_path::paint::Gradient>>),
    Program(Option<crate::vm::Program>),
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct GeometryStamp {
    pub layout_epoch: u64,
    pub presentation_epoch: u64,
}

pub(crate) struct FrameCommit {
    pub layout: Option<lapis_host::metrics::MetricsSnapshot>,
    cost: usize,
    pub base_seq: u64,
    pub commit_seq: u64,
    pub seg: FrameSeg,
    pub resources: Vec<FrameResource>,
}

#[derive(Default)]
pub(crate) struct FrameQueue {
    pub(crate) editable: Option<crate::compositor::editable::PaintSource>,
    pending: Vec<FrameCommit>,
    used: usize,
}
pub(crate) type Frames = Arc<Mutex<FrameQueue>>;

impl FrameQueue {
    pub(crate) fn latest_layout(&self) -> (usize, Option<lapis_host::metrics::MetricsSnapshot>) {
        (self.pending.len(), self.pending.iter().rev().find_map(|f| f.layout))
    }

    pub(crate) fn take_through(&mut self, count: usize) -> Vec<FrameCommit> {
        if count == self.pending.len() { return self.take(); }
        let commits: Vec<_> = self.pending.drain(..count).collect();
        self.used -= commits.iter().map(|c| c.cost).sum::<usize>();
        commits
    }

    pub(crate) fn take(&mut self) -> Vec<FrameCommit> {
        self.used = 0;
        std::mem::take(&mut self.pending)
    }
    pub(crate) fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }
}

#[derive(Default)]
pub struct Transaction {
    pub(crate) layout: Option<lapis_host::metrics::MetricsSnapshot>,
    seg: FrameSeg,
    resources: Vec<FrameResource>,
    reduced: bool,
}

impl Transaction {
    pub fn new() -> Self { Self::default() }
    pub fn set_reduced_motion(&mut self, on: bool) { self.reduced = on; }
    pub fn debug_records(&self) -> impl Iterator<Item = Vec<u32>> + '_ {
        self.seg.trace()
    }
    pub fn format_debug(&self) -> String {
        super::dump::format_debug(&self.seg)
    }
    pub fn is_empty(&self) -> bool { self.layout.is_none() && self.seg.mark().0 == 0 }
    pub(crate) fn checkpoint(&self) -> ((usize, usize), usize) {
        (self.seg.mark(), self.resources.len())
    }
    pub(crate) fn rewind(&mut self, checkpoint: ((usize, usize), usize)) {
        self.seg.rewind(checkpoint.0);
        self.resources.truncate(checkpoint.1);
    }
    #[cfg_attr(not(feature = "rt"), allow(dead_code))]
    pub(crate) fn append(&mut self, mut other: Self) {
        self.seg.append(other.seg);
        self.resources.append(&mut other.resources);
    }
    pub fn sticky(&mut self, id: u32, rec: StickyRec) -> Result<()> {
        self.seg.push(FrameOp::Sticky(StickyRec { id, ..rec }))
    }
    pub fn create(&mut self, id: u32) -> Result<()> {
        self.seg.push(FrameOp::Create(id))
    }
    pub fn set_root(&mut self, id: u32) -> Result<()> {
        self.seg.push(FrameOp::SetRoot(id))
    }
    pub fn insert(&mut self, id: u32, parent: u32, before: u32) -> Result<()> {
        self.seg.push(FrameOp::Insert(id, parent, before))
    }
    #[cfg(test)]
    pub(crate) fn moved(&self) -> Vec<u32> {
        self.seg.plans.iter().flat_map(|p| p.moved.iter().copied()).collect()
    }
    pub(crate) fn plan(&mut self, plan: super::frame::Topology) {
        self.seg.plan(plan)
    }
    pub fn remove(&mut self, id: u32, mut r: RemoveRec) -> Result<()> {
        if self.reduced {
            r.dx = 0.;
            r.dy = 0.;
            r.scale = 1.;
        }
        self.seg.push(FrameOp::Remove(RemoveRec { id, ..r }))
    }
    pub fn set_box(&mut self, id: u32, mut r: BoxRec) -> Result<()> {
        if self.reduced && r.motion.kind != MotionKind::None {
            r.flags |= BoxFlag::NoMove | BoxFlag::InstantSize;
        }
        self.seg.push(FrameOp::SetBox(BoxRec { id, ..r }))
    }
    pub fn set_paint(&mut self, id: u32, r: PaintRec) -> Result<()> {
        self.seg.push(FrameOp::SetPaint(PaintRec { id, ..r }))
    }
    pub fn glyphs(&mut self, id: u32, mut r: GlyphsRec, glyphs: &[Glyph]) -> Result<()> {
        r.count = u32::try_from(glyphs.len()).map_err(|_| Error::RecordTooLarge)?;
        self.seg.push(FrameOp::SetGlyphs(GlyphsRec { id, ..r }, glyphs))
    }
    pub fn text_run(&mut self, id: u32, mut r: TextRunRec, glyphs: &[TextGlyph]) -> Result<()> {
        r.count = u32::try_from(glyphs.len()).map_err(|_| Error::RecordTooLarge)?;
        self.seg.push(FrameOp::SetTextRun(TextRunRec { id, ..r }, glyphs))
    }
    fn transform(&self, prop: u32) -> bool {
        // Trim and dash offset count like opacity: they still play under reduced motion.
        self.reduced && prop != Prop::Opacity && prop < Prop::StrokeStart
    }
    pub fn animate(&mut self, id: u32, mut r: AnimateRec) -> Result<()> {
        if self.transform(r.prop) {
            if r.motion.kind == MotionKind::Decay {
                r.flags |= AnimFlag::HasVelocity;
                r.velocity = 0.;
            } else {
                r.motion = Motion::default();
            }
        }
        r.delay = if r.delay > 0. { r.delay } else { 0. };
        self.seg.push(FrameOp::Animate(AnimateRec { id, ..r }))
    }
    pub fn animate_color(&mut self, id: u32, mut r: AnimColorRec) -> Result<()> {
        r.delay = if r.delay > 0. { r.delay } else { 0. };
        self.seg.push(FrameOp::AnimateColor(AnimColorRec { id, ..r }))
    }
    pub(crate) fn exit_lease(&mut self, id: u32, ticket: u32) -> Result<()> {
        self.seg.push(FrameOp::ExitLease(ExitLeaseRec { id, ticket }))
    }
    pub fn delay(&mut self, id: u32, delay: f32) -> Result<()> {
        if delay > 0. {
            self.seg.push(FrameOp::Delay(DelayRec { id,
                    delay,
                    ..Default::default()
                }))
        } else {
            Ok(())
        }
    }
    pub fn loop_track(&mut self, id: u32, mut r: LoopRec, keys: &[LoopKey]) -> Result<()> {
        let keys = if self.transform(r.prop) {
            &[][..]
        } else {
            keys
        };
        r.count = u32::try_from(keys.len()).map_err(|_| Error::RecordTooLarge)?;
        if keys.is_empty() {
            r.flags = 0;
            r.period = 0.;
        }
        self.seg.push(FrameOp::Loop(LoopRec { id, ..r }, keys))
    }
    pub fn keyframes(&mut self, id: u32, mut r: KeyframesRec, keys: &[LoopKey]) -> Result<()> {
        let keys = if self.transform(r.prop) && !keys.is_empty() {
            if r.iterations > 0. {
                r.period = 0.001;
                keys
            } else {
                r = KeyframesRec {
                    prop: r.prop,
                    ..Default::default()
                };
                &[][..]
            }
        } else {
            keys
        };
        r.count = u32::try_from(keys.len()).map_err(|_| Error::RecordTooLarge)?;
        r.delay = if r.delay > 0. { r.delay } else { 0. };
        self.seg.push(FrameOp::Keyframes(KeyframesRec { id, ..r }, keys))
    }
    pub fn anchor(&mut self, id: u32, r: AnchorRec) -> Result<()> {
        self.seg.push(FrameOp::Anchor(AnchorRec { id, ..r }))
    }
    pub fn scrollable(&mut self, id: u32, r: ScrollRec) -> Result<()> {
        self.seg.push(FrameOp::Scrollable(ScrollRec { id, ..r }))
    }
    /// Overlay layer of an input / static text block (selection, caret, composition underline).
    pub fn edit_layer(&mut self, id: u32, mut r: EditLayerRec, rects: &[EditRect]) -> Result<()> {
        r.nsel = r.nsel.min(rects.len() as u32);
        r.nmark = (rects.len() as u32) - r.nsel;
        self.seg.push(FrameOp::EditLayer(EditLayerRec { id, ..r }, rects))
    }
    /// Painting of inline spans (background, decoration lines, focus ring); removed when there are no shapes.
    pub fn inline_paint(&mut self, id: u32, mut r: InlinePaintRec, shapes: &[InlineShape]) -> Result<()> {
        r.count = shapes.len() as u32;
        self.seg.push(FrameOp::InlinePaint(InlinePaintRec { id, ..r }, shapes))
    }
    pub fn set_image(&mut self, id: u32, r: ImageRec) -> Result<()> {
        self.seg.push(FrameOp::SetImage(ImageRec { id, ..r }))
    }
    /// Register a path.
    pub fn upload_path(&mut self, id: u32, verbs: &[u8], points: &[f32]) -> Result<()> {
        if !points.len().is_multiple_of(2) {
            return Err(Error::RecordTooLarge);
        }
        let path = lapis_path::PathData::from_raw(verbs, points).ok_or(Error::InvalidResource)?;
        self.upload_path_data(id, Arc::new(path))
    }
    pub(crate) fn upload_path_data(&mut self, id: u32, path: Arc<lapis_path::PathData>) -> Result<()> {
        let nverbs = u32::try_from(path.verbs.len()).map_err(|_| Error::RecordTooLarge)?;
        let npoints = u32::try_from(path.points.len()).map_err(|_| Error::RecordTooLarge)?;
        self.seg.push(FrameOp::UploadPath(PathRec { id, nverbs, npoints, ..Default::default() }))?;
        self.resources.push(FrameResource::Path(path));
        Ok(())
    }
    /// The UI worker no longer uses this path.
    pub fn release_path(&mut self, id: u32) -> Result<()> {
        self.seg.push(FrameOp::ReleasePath(id))
    }
    /// The group draws one path (dashes follow the record).
    pub fn set_path(&mut self, id: u32, mut r: SetPathRec, dash: &[f32]) -> Result<()> {
        r.dashCount = u32::try_from(dash.len()).map_err(|_| Error::RecordTooLarge)?;
        self.seg.push(FrameOp::SetPath(SetPathRec { id, ..r }, dash))
    }
    /// Register a gradient (stops follow the record: offset as f32 bits, color).
    pub fn upload_gradient(&mut self, id: u32, mut r: GradientRec, stops: &[u32]) -> Result<()> {
        r.count = u32::try_from(stops.len() / 2).map_err(|_| Error::RecordTooLarge)?;
        r.count = r.count.min(lapis_path::paint::MAX_STOPS as u32);
        let gradient = crate::path_node::decode_gradient(&r, &stops[..r.count as usize * 2]).map(Arc::new);
        self.seg.push(FrameOp::UploadGradient(GradientRec { id, ..r }, stops))?;
        self.resources.push(FrameResource::Gradient(gradient));
        Ok(())
    }
    /// The UI worker no longer uses this gradient.
    pub fn release_gradient(&mut self, id: u32) -> Result<()> {
        self.seg.push(FrameOp::ReleaseGradient(id))
    }
    /// The group's clip path (path 0 = remove).
    pub fn set_clip(&mut self, id: u32, r: ClipRec) -> Result<()> {
        self.seg.push(FrameOp::SetClip(ClipRec { id, ..r }))
    }
    pub fn release_image(&mut self, id: u32) -> Result<()> {
        self.seg.push(FrameOp::ReleaseImage(id))
    }
    pub fn upload_image(&mut self, upload: crate::image::Upload) -> Result<()> {
        let i = &upload.image;
        if upload.id & 0xffff == 0
            || i.width == 0
            || i.height == 0
            || i.width > crate::image::MAX_DIM
            || i.height > crate::image::MAX_DIM
            || i.width as usize * i.height as usize != i.pixels.len()
        {
            return Err(Error::InvalidResource);
        }
        self.seg.push(FrameOp::UploadImage(UploadRec { id: upload.id,
                w: i.width,
                h: i.height,
            }))?;
        self.resources.push(FrameResource::Image(upload));
        Ok(())
    }
    pub fn upload_icons(&mut self, icons: Arc<crate::icons::IconData>) -> Result<()> {
        if icons.offsets.is_empty()
            || icons.offsets[0] != 0
            || *icons.offsets.last().unwrap() as usize != icons.data.len()
            || icons.offsets.windows(2).any(|w| w[0] > w[1])
        {
            return Err(Error::InvalidResource);
        }
        self.seg.push(FrameOp::UploadIcons(IconsRec { id: 0,
                count: (icons.offsets.len() - 1) as u32,
                ..Default::default()
            }))?;
        self.resources.push(FrameResource::Icons(icons));
        Ok(())
    }
    // ───── Value table ─────
    pub(crate) fn register_value(&mut self, h: crate::segments::ValueHandle) {
        if h.raw() > u32::MAX as u64 { self.seg.values.push(h); }
    }
    pub fn value_create(&mut self, vid: u32, flags: u32, value: f64) -> Result<()> {
        self.seg.push(FrameOp::ValueCreate(ValueRec { id: vid, flags, value, ..Default::default() }))
    }
    pub fn value_set(&mut self, vid: u32, flags: u32, value: f64) -> Result<()> {
        self.seg.push(FrameOp::ValueSet(ValueRec { id: vid, flags, value, ..Default::default() }))
    }
    pub fn value_subscribe(&mut self, vid: u32, on: bool) -> Result<()> {
        self.seg.push(FrameOp::ValueSubscribe(ValueRec { id: vid, flags: on as u32, ..Default::default() }))
    }
    pub fn value_animate(&mut self, vid: u32, mut r: ValueAnimRec) -> Result<()> {
        r.delay = if r.delay > 0. { r.delay } else { 0. };
        self.seg.push(FrameOp::ValueAnimate(ValueAnimRec { id: vid, ..r }))
    }
    pub fn value_keyframes(&mut self, vid: u32, mut r: KeyframesRec, keys: &[LoopKey]) -> Result<()> {
        r.count = u32::try_from(keys.len()).map_err(|_| Error::RecordTooLarge)?;
        r.delay = if r.delay > 0. { r.delay } else { 0. };
        self.seg.push(FrameOp::ValueKeyframes(KeyframesRec { id: vid, ..r }, keys))
    }
    pub fn value_stop(&mut self, vid: u32) -> Result<()> {
        self.seg.push(FrameOp::ValueStop(vid))
    }
    pub fn value_release(&mut self, vid: u32) -> Result<()> {
        self.seg.push(FrameOp::ValueRelease(vid))
    }
    pub fn value_bind(&mut self, group: u32, prop: u32, vid: u32) -> Result<()> {
        self.seg.push(FrameOp::ValueBind(BindRec { id: group, prop, vid, ..Default::default() }))
    }
    /// Gesture binding (snaps are snap points).
    pub fn bind_gesture(&mut self, group: u32, mut r: GestureRec, snaps: &[f32]) -> Result<()> {
        r.nSnap = u32::try_from(snaps.len()).map_err(|_| Error::RecordTooLarge)?;
        self.seg.push(FrameOp::BindGesture(GestureRec { id: group, ..r }, snaps))
    }
    pub fn gesture_ctl(&mut self, group: u32, action: u32, press: u32) -> Result<()> {
        self.seg.push(FrameOp::GestureCtl(GestureCtlRec { id: group, action, press }))
    }
    /// Program: data holds constants then instructions; the caller computes the hash (vm::fnv64).
    pub fn upload_program(&mut self, id: u32, mut r: ProgramRec, data: &[u64]) -> Result<()> {
        r.nConst = r.nConst.min(data.len() as u32);
        let program = crate::vm::Program::load(r.nIn, r.nOut, r.nRegs, r.nConst, r.nCode, r.hash, data).ok();
        self.seg.push(FrameOp::UploadProgram(ProgramRec { id, ..r }))?;
        self.resources.push(FrameResource::Program(program));
        Ok(())
    }
    pub fn value_derive(&mut self, prog: u32, n_in: u32, n_out: u32, ids: &[u32]) -> Result<()> {
        let first = ids.get(n_in as usize).copied().unwrap_or(0);
        self.seg.push(FrameOp::ValueDerive(DeriveRec { id: first, prog, nIn: n_in, nOut: n_out }, ids))
    }
    pub fn value_builtin(&mut self, vid: u32, r: BuiltinRec) -> Result<()> {
        self.seg.push(FrameOp::ValueBuiltin(BuiltinRec { id: vid, ..r }))
    }
    /// lith-mono, registered on demand.
    pub fn upload_font(&mut self, font: Arc<crate::fonts::FontData>) -> Result<()> {
        if font.first_contour.len() < 2 {
            return Err(Error::InvalidResource);
        }
        self.seg.push(FrameOp::UploadFont(FontRec { id: 0,
                count: (font.first_contour.len() - 1) as u32,
                ..Default::default()
            }))?;
        self.resources.push(FrameResource::Font(font));
        Ok(())
    }
}

impl Transport {
    /// The limit is on what waits. One frame may be larger, as the first with a very long list: it would never fit.
    fn room(&self, queue: &FrameQueue, cost: usize) -> bool {
        queue.pending.is_empty() || queue.pending.len() < 256 && queue.used + cost <= self.region.config.ring_bytes as usize
    }
    /// `commit` would find room for `tx`. Only this thread fills the queue, so the answer stays true until it does.
    #[cfg_attr(not(feature = "rt"), allow(dead_code))]
    pub(crate) fn admits(&self, tx: &Transaction) -> bool {
        tx.is_empty() || self.room(&self.frames.lock(), tx.seg.cost())
    }
    pub fn commit(&mut self, tx: &mut Transaction) -> Result<u64> {
        if tx.is_empty() { return Ok(self.seq); }
        let cost = tx.seg.cost();
        let seq = self.seq.checked_add(1).ok_or(Error::Stopped)?;
        let mut queue = self.frames.lock();
        if !self.room(&queue, cost) { return Err(Error::RingFull); }
        queue.pending.try_reserve(1).map_err(|_| Error::RingFull)?;
        tx.seg.schedule()?;
        if !queue.is_empty() {
            self.coalesced = self.coalesced.wrapping_add(1);
        }
        queue.pending.push(FrameCommit {
            cost,
            layout: tx.layout.take(),
            base_seq: self.seq,
            commit_seq: seq,
            seg: std::mem::take(&mut tx.seg),
            resources: std::mem::take(&mut tx.resources),
        });
        queue.used += cost;
        self.seq = seq;
        drop(queue);
        Ok(seq)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn appended_columns_keep_order_ids_and_payloads_after_reuse() {
        let mut tx = Transaction::new();
        tx.create(1).unwrap();
        tx.delay(1, 0.25).unwrap();
        let mut tail = Transaction::new();
        tail.insert(2, 1, 0).unwrap();
        tail.delay(2, 0.5).unwrap();
        tx.append(tail);
        let records: Vec<_> = tx.debug_records().collect();
        assert_eq!(records.len(), 4);
        assert_eq!(records[0], [Op::Create | (1 << 16), 1]);
        assert_eq!(records[2], [Op::Insert | (2 << 16), 2, 1, 0]);
        assert_eq!(records[3][2], 0.5f32.to_bits());
        let mut t = Transport::new(super::super::Config { width: 8, height: 8, ..Default::default() }).unwrap();
        t.commit(&mut tx).unwrap();
        assert!(tx.is_empty());
        assert!(tx.resources.is_empty());
        tx.create(3).unwrap();
        assert_eq!(t.frames.lock().take()[0].seg.trace().collect::<Vec<_>>(), records);
    }
}
