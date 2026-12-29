//! The frame queue and the native input handler share a per-window Main.
//! Copy changed runs under the edit lock. Shaping and GPU work never hold it.
use super::*;
use crate::ui::{scene::group_id, text, tree};
use lapis_edit::{
    geometry::TextGeometry, ios::EditPresentation, rich::SurfaceSelection, surface::MainEditState,
    Affinity, Rect, RunKind,
};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use parking_lot::Mutex;

pub(crate) type PaintSource = Arc<Mutex<Surfaces>>;
#[derive(Default)]
pub(crate) struct Surfaces {
    pub main: Option<Arc<Mutex<MainEditState>>>,
    pub roots: HashMap<u64, Root>,
    pub cleared: Vec<u32>,
    pub counters: Counters,
}
#[derive(Default)]
pub(crate) struct Counters {
    pub polls: u64,
    pub full_commits: u64,
    pub glyph_runs: u64,
    pub frames: u64,
    /// Shaping contexts T0 built (one per thread, never one per key)
    pub shapers: u64,
}
#[derive(Clone, Copy)]
pub(crate) struct Fragment {
    pub font: [f64; 3],
    pub width: f64,
    pub x: f64,
    pub y: f32,
    pub platform: bool,
}
/// One inline item of a paragraph as T1 last laid it out, in document order.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Item {
    pub node: i64,
    /// The top of its line (root coordinates): items flow only along one line
    pub line: f32,
    pub kind: ItemKind,
}
#[derive(Clone, Copy, Debug)]
pub(crate) enum ItemKind {
    /// A text run; `advance` is its width when it sits on one line (a wrapped run reflows on the next T1 layout)
    Text { advance: Option<f64> },
    /// An inline atom (U+FFFC) and its box x in its parent
    Atom { x: f32 },
}
/// A block of text as T1 last laid it out, or a part of it with a background of its own. Its part of the selection is painted in its own
/// group: over its background, under its text.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Block {
    pub group: u32,
    /// Its first unit in the text of the surface. It goes on to the start of the next one.
    pub start: u32,
    pub end: u32,
    /// Where the group is, in root coordinates.
    pub origin: [f32; 2],
}
#[derive(Default)]
pub(crate) struct Root {
    pub group: u32,
    pub layer: EditLayerRec,
    pub fragments: HashMap<i64, Fragment>,
    /// The paragraphs' inline items
    pub paragraphs: Vec<Vec<Item>>,
    /// The blocks of text, in document order.
    pub blocks: Vec<Block>,
    pub last: Option<(u64, bool, u64, bool)>,
    /// A hint stands where the text of the empty line with the caret begins: the revision of the document it was shown for. With the
    /// next key the caret is in the text again, before T1 has taken the hint away.
    pub hint: Option<u64>,
}
/// One item of a dirty paragraph copied out under the lock; T0 re-flows the paragraph outside it.
pub(crate) enum Run {
    Text { id: u32, fragment: Fragment, units: Vec<u16>, edited: bool, advance: Option<f64>, line: f32 },
    Atom { id: u32, x: f32, line: f32 },
}
pub(crate) struct StaleCaret {
    pub id: u32,
    pub offset: usize,
    pub origin: Rect,
    pub gap: f32,
}
pub(crate) struct StaleMark {
    pub id: u32,
    pub range: std::ops::Range<usize>,
    pub origin: Rect,
}
pub(crate) struct StaleMetrics {
    pub caret: Option<StaleCaret>,
    pub mark: Option<StaleMark>,
    /// Dirty paragraphs needed to measure caret/mark when `Paint::paragraphs` was skipped.
    pub measure_only: Vec<Vec<Run>>,
}
pub(crate) struct Paint {
    group: u32,
    pub layer: EditLayerRec,
    pub rects: Vec<EditRect>,
    /// The selection of the blocks, in coordinates of their groups. What is of no block is in `rects`.
    pub blocks: Vec<(u32, Vec<EditRect>)>,
    pub paragraphs: Vec<Vec<Run>>,
    pub stale: Option<StaleMetrics>,
}
fn leaf_origin(g: &TextGeometry, leaf: i64) -> Option<Rect> {
    let run = g.runs.iter().find(|r| matches!(r.kind, RunKind::Text { node, .. } if node == leaf))?;
    Some(g.caret_rect(run.para_off, Affinity::Downstream))
}
fn build_runs(
    items: &[Item],
    pending: &HashSet<i64>,
    root: &Root,
    surface: &lapis_edit::rich::Editable,
    c: &lapis_edit::EditCore,
) -> Vec<Run> {
    let mut runs = vec![];
    for it in items {
        let id = group_id(it.node as u32);
        match it.kind {
            ItemKind::Text { advance } => {
                if let (Some(&fragment), Some(units)) = (root.fragments.get(&it.node), surface.leaf_text(c, it.node)) {
                    let edited = pending.contains(&it.node);
                    runs.push(Run::Text { id, fragment, units, edited, advance, line: it.line });
                }
            }
            ItemKind::Atom { x } => runs.push(Run::Atom { id, x, line: it.line }),
        }
    }
    runs
}
/// The parts of a selection: those of the blocks, and what is between them (a picture, a rule).
fn split(blocks: &[Block], range: std::ops::Range<u32>) -> Vec<(Option<Block>, std::ops::Range<u32>)> {
    let mut out = vec![];
    let mut at = range.start;
    let first = blocks.partition_point(|b| b.end <= range.start);
    for b in blocks[first..].iter().take_while(|b| b.start < range.end) {
        if b.start > at { out.push((None, at..b.start)); }
        let end = b.end.min(range.end);
        out.push((Some(*b), at.max(b.start)..end));
        at = end;
    }
    if at < range.end { out.push((None, at..range.end)); }
    out
}
fn rect(r: Rect) -> EditRect {
    EditRect {
        x: r.x,
        y: r.y,
        w: r.w,
        h: r.h,
    }
}
/// How far the caret keeps from a hint, in its own widths: one and a device pixel, or it covers the first letter.
pub(crate) const CARET_GAP: f32 = 1.5;

impl Surfaces {
    pub(crate) fn sample(&mut self, seq: u64) -> Vec<Paint> {
        let mut paints = self
            .cleared
            .drain(..)
            .map(|group| Paint {
                group,
                layer: Default::default(),
                rects: vec![],
                blocks: vec![],
                paragraphs: vec![],
                stale: None,
            })
            .collect::<Vec<_>>();
        let Some(main) = &self.main else {
            return paints;
        };
        let state = &mut *main.lock();
        for (&sid, root) in &mut self.roots {
            let Some((surface, c)) = state.platform.session(sid).and_then(|s| Some((s.surface.document()?, &s.core))) else {
                continue;
            };
            let focused = state.surface.active == sid;
            let hint = root.hint == Some(c.rev());
            // An unrelated frame commit must not restart the blink epoch.
            let stamp = (
                c.rev(),
                focused,
                if surface.pending_leaves().next().is_some() {
                    seq
                } else {
                    0
                },
                hint,
            );
            if root.last == Some(stamp) {
                continue;
            }
            let stale_geom = c.geometry().is_some_and(|g| g.text_rev < c.text_revision());
            let pending: HashSet<i64> = if stale_geom
                || root.last.is_none_or(|(rev, _, old, _)| rev < c.text_revision() || old != seq)
            {
                surface.pending_leaves().collect()
            } else {
                HashSet::new()
            };
            let mut paragraphs = vec![];
            if root
                .last
                .is_none_or(|(rev, _, old, _)| rev < c.text_revision() || old != seq)
            {
                // A pending leaf dirties its whole paragraph, so the spans and atoms after it move with it
                for items in root.paragraphs.iter().filter(|p| p.iter().any(|i| pending.contains(&i.node))) {
                    paragraphs.push(build_runs(items, &pending, root, surface, c));
                }
            }
            let mut layer = root.layer;
            layer.id = root.group;
            let sel = c.selection();
            // iOS: the system's view has the caret, the selection and its handles.
            let system_draws = focused && state.ios_view(sid).is_some();
            let (mut rects, mut blocks) = (vec![], vec![]);
            if !system_draws && !sel.is_collapsed() {
                for (block, range) in split(&root.blocks, sel.range()) {
                    let part = c.selection_rects(range).into_iter().map(|s| s.rect);
                    match block {
                        Some(b) => blocks.push((b.group, part.map(|r| rect(Rect::new(r.x - b.origin[0], r.y - b.origin[1], r.w, r.h))).collect())),
                        None => rects.extend(part.map(rect)),
                    }
                }
            }
            layer.nsel = rects.len() as u32;
            if let Some(m) = c.marked_range() {
                // Main may own a newer preedit than the last layout. Use
                // The firstRect estimate until the next shaped snapshot.
                let marks = c.selection_rects(m.clone());
                if marks.is_empty() && !m.is_empty() {
                    if let Some((r, _)) = c.first_rect(m) {
                        rects.push(rect(Rect::new(r.x, r.bottom() - 1., r.w, 1.)))
                    }
                }
                for s in marks {
                    let r = s.rect;
                    rects.push(rect(Rect::new(r.x, r.bottom() - 1., r.w, 1.)))
                }
            }
            layer.nmark = rects.len() as u32 - layer.nsel;
            if focused {
                layer.flags |= EditLayerFlag::Focused;
                if let Some(r) = c.caret_rect(sel.focus).filter(|_| system_draws || sel.is_collapsed()) {
                    if !system_draws {
                        layer.flags |= EditLayerFlag::Caret | EditLayerFlag::Blink;
                    }
                    layer.caretX = r.x - if hint && !system_draws { layer.caretW * CARET_GAP } else { 0. };
                    layer.caretY = r.y;
                    layer.caretH = r.h;
                }
            }
            if system_draws {
                // A selection has a revision of its own. The layout is that of the text, which it did not change.
                let current = c.geometry().filter(|g| g.text_rev >= c.text_revision()).map(|g| {
                    Arc::new(TextGeometry { text_rev: c.rev(), ..(**g).clone() })
                });
                layer.session(sid, c.rev(), current.as_deref());
                if let Some(geometry) = current {
                    state.ios.prepared = Some(EditPresentation { sid, group: root.group, geometry });
                }
            }
            let mut stale_caret = None;
            let mut stale_mark = None;
            if stale_geom && !pending.is_empty() {
                if let Some(geom) = c.geometry() {
                    if focused && (system_draws || sel.is_collapsed()) && c.caret_rect(sel.focus).is_some() {
                        if let SurfaceSelection::Text { head, .. } = surface.selection(c) {
                            if let Some(origin) = leaf_origin(geom, head.leaf) {
                                let gap = if hint && !system_draws { layer.caretW * CARET_GAP } else { 0. };
                                stale_caret = Some(StaleCaret {
                                    id: group_id(head.leaf as u32),
                                    offset: head.offset as usize,
                                    origin,
                                    gap,
                                });
                            }
                        }
                    }
                    if c.marked_range().is_some_and(|m| !m.is_empty()) {
                        if let Some((leaf, range)) = surface.marked_local(c) {
                            if let Some(origin) = leaf_origin(geom, leaf) {
                                stale_mark = Some(StaleMark {
                                    id: group_id(leaf as u32),
                                    range: range.start as usize..range.end as usize,
                                    origin,
                                });
                            }
                        }
                    }
                }
            }
            let stale = if stale_caret.is_some() || stale_mark.is_some() {
                let mut measure_only = vec![];
                if paragraphs.is_empty() {
                    let targets = [stale_caret.as_ref().map(|c| c.id), stale_mark.as_ref().map(|m| m.id)];
                    for items in root.paragraphs.iter().filter(|p| {
                        p.iter().any(|i| pending.contains(&i.node))
                            && p.iter().any(|i| targets.contains(&Some(group_id(i.node as u32))))
                    }) {
                        measure_only.push(build_runs(items, &pending, root, surface, c));
                    }
                }
                Some(StaleMetrics { caret: stale_caret, mark: stale_mark, measure_only })
            } else {
                None
            };
            root.last = Some(stamp);
            paints.push(Paint {
                group: root.group,
                layer,
                rects,
                blocks,
                paragraphs,
                stale,
            });
        }
        paints
    }
}
impl Comp {
    pub(super) fn paint_editable(&mut self) {
        let Some(source) = self.side.frames.lock().editable.clone() else {
            return;
        };
        let paints = source.lock().sample(self.applied_seq);
        if paints.is_empty() {
            return;
        }
        let (mut count, mut shapers) = (0, 0);
        SHAPER.with_borrow_mut(|shaper| {
            let shaper = shaper.get_or_insert_with(|| {
                shapers += 1;
                Shaper::new()
            });
            for mut paint in paints {
                let n = self.lookup(paint.group);
                if n == 0 {
                    continue;
                }
                self.dirty = true;
                count += self.reflow_paint(shaper, &mut paint);
                let blocks = paint.blocks.iter().map(|(group, rects)| (self.lookup(*group), rects.as_slice())).filter(|(n, _)| *n != 0);
                let blocks: Vec<_> = blocks.collect();
                self.edit.set_surface(n, &paint.layer, &paint.rects, &blocks, self.now);
            }
        });
        let mut source = source.lock();
        source.counters.frames += 1;
        source.counters.glyph_runs += count;
        source.counters.shapers += shapers;
    }
    fn reflow_paint(&mut self, shaper: &mut Shaper, paint: &mut Paint) -> u64 {
        let mut count = 0;
        let stale = paint.stale.take();
        let paragraphs = std::mem::take(&mut paint.paragraphs);
        for runs in &paragraphs {
            reflow_with_metrics(
                runs,
                shaper,
                stale.as_ref(),
                &mut paint.layer,
                &mut paint.rects,
                |id, step, shaper| {
                    let n = self.lookup(id);
                    if n == 0 {
                        return None;
                    }
                    let res = match step {
                        MetricStep::Text(fragment, units, query) => {
                            let block = self.nodes[n as usize].text.as_mut()?;
                            count += 1;
                            Some(fragment.shape_into(shaper, units, Some(block), query))
                        }
                        MetricStep::Atom(x) => {
                            self.nodes[n as usize].x = x;
                            None
                        }
                    };
                    self.mark(n);
                    res
                },
            );
        }
        if paragraphs.is_empty() {
            if let Some(stale) = &stale {
                for runs in &stale.measure_only {
                    reflow_with_metrics(
                        runs,
                        shaper,
                        Some(stale),
                        &mut paint.layer,
                        &mut paint.rects,
                        |_id, step, shaper| match step {
                            MetricStep::Text(fragment, units, query) => {
                                Some(fragment.shape_into(shaper, units, None, query))
                            }
                            MetricStep::Atom(_) => None,
                        },
                    );
                }
            }
        }
        count
    }
}

enum MetricStep<'a> {
    Text(Fragment, &'a [u16], &'a RunQuery),
    Atom(f32),
}
#[derive(Default)]
struct RunQuery {
    caret: Option<usize>,
    mark: Option<std::ops::Range<usize>>,
}
#[derive(Default)]
struct ShapedRun {
    advance: f64,
    caret: Option<(f64, f32)>,
    marks: Vec<(f64, f32, f64)>,
}
fn reflow_with_metrics(
    runs: &[Run],
    shaper: &mut Shaper,
    stale: Option<&StaleMetrics>,
    layer: &mut EditLayerRec,
    rects: &mut Vec<EditRect>,
    mut apply: impl FnMut(u32, MetricStep, &mut Shaper) -> Option<ShapedRun>,
) {
    let (mut line, mut shift) = (f32::NAN, 0.0);
    for run in runs {
        let at = match run { Run::Text { line, .. } | Run::Atom { line, .. } => *line };
        if at != line {
            (line, shift) = (at, 0.0);
        }
        match run {
            Run::Text { id, fragment, units, edited, advance, .. } if *edited || shift != 0.0 => {
                let query = RunQuery {
                    caret: stale.and_then(|s| s.caret.as_ref()).filter(|c| c.id == *id).map(|c| c.offset),
                    mark: stale.and_then(|s| s.mark.as_ref()).filter(|m| m.id == *id).map(|m| m.range.clone()),
                };
                let shifted = Fragment { x: fragment.x + shift, ..*fragment };
                let shaped = apply(*id, MetricStep::Text(shifted, units, &query), shaper).or_else(|| {
                    (query.caret.is_some() || query.mark.is_some() || (*edited && advance.is_some()))
                        .then(|| shifted.shape_into(shaper, units, None, &query))
                });
                let Some(shaped) = shaped else { continue };
                if let (Some(sc), Some((dx, dy))) = (stale.and_then(|s| s.caret.as_ref()).filter(|c| c.id == *id), shaped.caret) {
                    layer.caretX = sc.origin.x + shift as f32 + dx as f32 - sc.gap;
                    layer.caretY = sc.origin.y + dy;
                    layer.caretH = sc.origin.h;
                }
                if let Some(sm) = stale.and_then(|s| s.mark.as_ref()).filter(|m| m.id == *id) {
                    if !shaped.marks.is_empty() {
                        rects.truncate(layer.nsel as usize);
                        for (dx, dy, w) in shaped.marks {
                            rects.push(EditRect {
                                x: sm.origin.x + shift as f32 + dx as f32,
                                y: sm.origin.y + dy + sm.origin.h - 1.,
                                w: w as f32,
                                h: 1.,
                            });
                        }
                        layer.nmark = rects.len() as u32 - layer.nsel;
                    }
                }
                if let (true, Some(old)) = (*edited, *advance) {
                    shift += shaped.advance - old;
                }
            }
            Run::Atom { id, x, .. } if shift != 0.0 => {
                apply(*id, MetricStep::Atom(*x + shift as f32), shaper);
            }
            Run::Text { .. } | Run::Atom { .. } => {}
        }
    }
}
#[cfg(test)]
impl Paint {
    /// Resolves stale-geometry caret and marked-range metrics using T0's shaper.
    pub(crate) fn resolve_stale(&mut self, shaper: &mut Shaper) {
        let Some(stale) = self.stale.take() else { return };
        let source = if !self.paragraphs.is_empty() { &self.paragraphs } else { &stale.measure_only };
        for runs in source {
            reflow_with_metrics(
                runs,
                shaper,
                Some(&stale),
                &mut self.layer,
                &mut self.rects,
                |_id, step, shaper| match step {
                    MetricStep::Text(fragment, units, query) => {
                        Some(fragment.shape_into(shaper, units, None, query))
                    }
                    MetricStep::Atom(_) => None,
                },
            );
        }
    }
}

/// One dirty paragraph in the same frame: an edited span is re-shaped (`Step::Shape` answers its advance), and
/// every span and atom after it on its line moves by how much the edited spans grew (`Step::Place`). T1's next
/// layout re-wraps; until then a line stays one line.
#[cfg(test)]
pub(crate) enum Step<'a> {
    /// Re-shape the span at this fragment; the answer is its new advance
    Shape(Fragment, &'a [u16]),
    /// Move the atom to this x in its parent
    Place(f32),
}
#[cfg(test)]
pub(crate) fn reflow(runs: Vec<Run>, mut apply: impl FnMut(u32, Step) -> Option<f64>) {
    let (mut line, mut shift) = (f32::NAN, 0.0);
    for run in runs {
        let at = match &run { Run::Text { line, .. } | Run::Atom { line, .. } => *line };
        if at != line {
            (line, shift) = (at, 0.0);
        }
        match run {
            Run::Text { id, fragment, units, edited, advance, .. } if edited || shift != 0.0 => {
                let Some(width) = apply(id, Step::Shape(Fragment { x: fragment.x + shift, ..fragment }, &units)) else { continue };
                if let (true, Some(old)) = (edited, advance) {
                    shift += width - old;
                }
            }
            Run::Atom { id, x, .. } if shift != 0.0 => {
                apply(id, Step::Place(x + shift as f32));
            }
            Run::Text { .. } | Run::Atom { .. } => {}
        }
    }
}

/// The advance T0 gives a span (tests compare it with T1's layout).
#[cfg(test)]
pub(crate) fn advance(shaper: &mut Shaper, fragment: Fragment, units: &[u16]) -> f64 {
    let mut block = TextBlock { glyphs: vec![], #[cfg(lapis_text)] runs: vec![], font: 0, font_size: 0. };
    fragment.shape(shaper, units, &mut block)
}

/// T0's shaping context, built once per thread (no `Ui::default()` or 1024-bucket `SharedText` per key).
pub(crate) struct Shaper {
    layout: tree::Ui,
    #[cfg(lapis_text)]
    platform: Option<crate::ui::platform_text::SharedText>,
}
impl Shaper {
    pub(crate) fn new() -> Self {
        Self { layout: tree::Ui::default(), #[cfg(lapis_text)] platform: None }
    }
}
thread_local! {
    static SHAPER: std::cell::RefCell<Option<Shaper>> = const { std::cell::RefCell::new(None) };
}
impl Fragment {
    /// Shapes the run into its block and returns its advance (the width of its text on one line).
    #[cfg(test)]
    pub(super) fn shape(self, shaper: &mut Shaper, units: &[u16], block: &mut TextBlock) -> f64 {
        self.shape_into(shaper, units, Some(block), &RunQuery::default()).advance
    }
    fn shape_into(
        self,
        shaper: &mut Shaper,
        units: &[u16],
        mut block: Option<&mut TextBlock>,
        query: &RunQuery,
    ) -> ShapedRun {
        let [size, lh, fk] = self.font;
        let wt = tree::fk_face(fk);
        let tracking = tree::fk_tracking(fk) * size;
        let layout = &mut shaper.layout;
        if let Some(b) = block.as_deref_mut() {
            b.glyphs.clear();
        }
        let mut out = ShapedRun::default();
        let record_line = |line: &text::PositionedLine,
                           base: f64,
                           width: &dyn Fn(usize, usize) -> f64,
                           last_line: &mut Option<(usize, usize, f64, f32)>,
                           out: &mut ShapedRun| {
            let dy = line.y - base as f32;
            let lx = if line.start == 0 { 0.0 } else { line.x };
            if let Some(off) = query.caret {
                if out.caret.is_none() {
                    if off >= line.start && off <= line.end {
                        out.caret = Some((lx + width(line.start, off), dy));
                    } else if off < line.start {
                        if let Some((ps, _, px, pdy)) = *last_line {
                            out.caret = Some((px + width(ps, off), pdy));
                        }
                    }
                }
            }
            if let Some(mr) = &query.mark {
                let s = mr.start.max(line.start);
                let e = mr.end.min(line.end);
                if s < e {
                    let x0 = lx + width(line.start, s);
                    let x1 = lx + width(line.start, e);
                    out.marks.push((x0, dy, (x1 - x0).max(0.0)));
                }
            }
            *last_line = Some((line.start, line.end, lx, dy));
        };
        let finalize = |units: &[u16],
                        width: &dyn Fn(usize, usize) -> f64,
                        last_line: Option<(usize, usize, f64, f32)>,
                        out: &mut ShapedRun| {
            if let Some(off) = query.caret {
                if out.caret.is_none() {
                    out.caret = Some(match last_line {
                        Some((ls, _, lx, ldy)) if off >= ls => (lx + width(ls, off.min(units.len())), ldy),
                        _ => (0.0, 0.0),
                    });
                }
            }
            if let Some(mr) = &query.mark {
                if out.marks.is_empty() && mr.start < mr.end {
                    if let Some((ls, _, lx, ldy)) = last_line {
                        let s = mr.start.min(units.len()).max(ls);
                        let e = mr.end.min(units.len()).max(s);
                        if s < e {
                            let x0 = lx + width(ls, s);
                            let x1 = lx + width(ls, e);
                            out.marks.push((x0, ldy, (x1 - x0).max(0.0)));
                        }
                    }
                }
            }
        };
        #[cfg(lapis_text)]
        {
            use crate::ui::platform_text::{write, SharedText, SystemFonts, NO_GLYPH};
            if let Some(b) = block.as_deref_mut() {
                b.runs.clear();
            }
            if self.platform {
                let fonts = shaper.platform.get_or_insert_with(|| SharedText::new(SystemFonts)).clone();
                layout.set_measure(Some(Box::new(fonts.clone())));
                let shape = fonts.shape(units, size, wt);
                let base = fonts.baseline(size, lh, wt);
                let measure = |a: usize, b: usize| {
                    shape.prefix[b] - shape.prefix[a]
                        + tracking * tree::code_points(&units[a..b]) as f64
                };
                let mut last_line = None;
                text::position_fragment(
                    layout,
                    self.width,
                    false,
                    units,
                    0..units.len(),
                    self.font,
                    base,
                    false,
                    measure,
                    || 0.,
                    |i| shape.glyphs[i] == NO_GLYPH,
                    |line| {
                        record_line(&line, base, &measure, &mut last_line, &mut out);
                        if let Some(b) = block.as_deref_mut() {
                            write(
                                &mut b.runs,
                                &shape,
                                line.start,
                                line.end,
                                line.y + self.y,
                                line.x + self.x,
                                tracking,
                            );
                        }
                    },
                );
                finalize(units, &measure, last_line, &mut out);
                out.advance = shape.prefix[units.len()] + tracking * tree::code_points(units) as f64;
                return out;
            }
        }
        let _ = self.platform;
        layout.set_measure(Some(Box::new(tree::EmbeddedFont)));
        let face = text::face_of(wt);
        let weight = tree::fk_weight(fk) as f64;
        let base = text::baseline_face(face, size, lh);
        let measure = |a: usize, b: usize| text::spaced_width(face, &units[a..b], size, weight, tracking);
        let mut last_line = None;
        text::position_fragment(
            layout,
            self.width,
            false,
            units,
            0..units.len(),
            self.font,
            base,
            false,
            measure,
            || 0.,
            |i| (0xdc00..=0xdfff).contains(&units[i]),
            |line| {
                record_line(&line, base, &measure, &mut last_line, &mut out);
                if let Some(b) = block.as_deref_mut() {
                    b.glyphs.extend(
                        text::run_spaced(
                            face,
                            &units[line.start..line.end],
                            line.x + self.x,
                            line.y + self.y,
                            size,
                            text::extra(size, weight),
                            tracking,
                        ),
                    );
                }
            },
        );
        finalize(units, &measure, last_line, &mut out);
        out.advance = text::spaced_width(face, units, size, weight, tracking);
        out
    }
}

#[cfg(test)]
#[test]
fn reverse_selection_paints_both_blocks_and_caret_blinks_without_a_poll() {
    use crate::{edit_layer::EditLayers, scene::FrameBuilder};
    use lapis_edit::{
        geometry::monospace,
        rich::{Leaf, Point, SurfaceSelection},
        utf16,
    };
    let mut m = MainEditState::new();
    let leaves = [1, 2]
        .into_iter()
        .map(|id| Leaf {
            id,
            block: id,
            text: Some(utf16("ab")),
            line_break: false,
        })
        .collect();
    let sid = m.open_surface(leaves, Default::default()).unwrap();
    m.activate(sid);
    let (s, c) = m.editable(sid).unwrap();
    s.layout(c, monospace(&c.text(), 8., 20., &[]));
    let anchor = Point { leaf: 2, offset: 1 };
    let head = Point { leaf: 1, offset: 1 };
    assert!(s.select(c, 0, SurfaceSelection::Text { anchor, head }));
    let main = Arc::new(Mutex::new(m));
    let mut source = Surfaces {
        main: Some(main.clone()),
        ..Default::default()
    };
    source.roots.insert(
        sid,
        Root {
            group: 1,
            layer: EditLayerRec {
                selColor: 255,
                caretColor: 255,
                caretW: 1.,
                blinkOn: 500.,
                blinkOff: 500.,
                ..Default::default()
            },
            ..Default::default()
        },
    );
    let mut layers = EditLayers::default();
    let paint = source.sample(1).pop().unwrap();
    assert_eq!(paint.layer.nsel, 2);
    assert!(paint.rects[0].y < paint.rects[1].y);
    layers.set(1, &paint.layer, &paint.rects, 0.);
    let mut out = FrameBuilder::default();
    out.begin(1024, 1024);
    layers.under(1, 0., 0., 1., 1., 1., &mut out);
    assert_eq!(out.finish(0).primitive_count(), 2);
    {
        let mut m = main.lock();
        let (s, c) = m.editable(sid).unwrap();
        assert!(s.select(c, 0, SurfaceSelection::Text { anchor: head, head }));
    }
    let paint = source.sample(2).pop().unwrap();
    layers.set(1, &paint.layer, &paint.rects, 10.);
    assert!(source.sample(3).is_empty());
    let owner = Arc::new(lapis_host::session::WindowHostEndpoint::default());
    owner.set_window_key(true);
    lapis_host::session::with(&owner, || {
        for (time, expected) in [(10., 1), (510., 0), (1010., 1)] {
            let mut out = FrameBuilder::default();
    out.begin(1024, 1024);
            layers.over(1, 0., 0., 1., 1., 1., time, &mut out);
            assert_eq!(out.finish(0).primitive_count(), expected);
        }
    });
    assert_eq!(source.counters.polls, 0);
}

#[cfg(test)]
#[test]
fn a_selection_is_split_at_the_blocks_of_text() {
    let block = |group, start, end| Block { group, start, end, origin: [0., 0.] };
    // A picture between the two is one unit and the end of its line.
    let blocks = [block(1, 0, 4), block(2, 6, 9)];
    let parts = |range| split(&blocks, range).into_iter().map(|(b, r)| (b.map_or(0, |b| b.group), r)).collect::<Vec<_>>();
    assert_eq!(parts(1..3), [(1, 1..3)]);
    assert_eq!(parts(2..8), [(1, 2..4), (0, 4..6), (2, 6..8)]);
    assert_eq!(parts(4..6), [(0, 4..6)]);
    assert_eq!(parts(8..12), [(2, 8..9), (0, 9..12)]);
}

#[cfg(test)]
#[test]
fn stale_ime_preedit_pinyin_on_cjk_line_uses_shaped_caret_and_mark_width() {
    use lapis_edit::{
        geometry::monospace,
        rich::{Leaf, Point, SurfaceSelection},
        utf16,
    };
    let mut shaper = Shaper::new();
    let frag = Fragment { font: [16., 24., 400.], width: 400., x: 0., y: 0., platform: false };
    let base_text = utf16("中文");
    let cjk_w = advance(&mut shaper, frag, &base_text);
    // Monospace geometry with 16px per CJK char so avg_advance == 16.0 (much wider than ASCII pinyin).
    let mut m = MainEditState::new();
    let sid = m
        .open_surface(
            vec![Leaf { id: 1, block: 1, text: Some(base_text.clone()), line_break: false }],
            Default::default(),
        )
        .unwrap();
    m.activate(sid);
    {
        let (s, c) = m.editable(sid).unwrap();
        s.layout(c, monospace(&c.text(), (cjk_w / 2.0) as f32, 24., &[]));
        assert!(s.select(
            c,
            0,
            SurfaceSelection::Text {
                anchor: Point { leaf: 1, offset: 2 },
                head: Point { leaf: 1, offset: 2 },
            },
        ));
    }
    // IME preedit: ASCII pinyin "nihao" inserted at end of CJK line, before T1 layout arrives.
    m.set_marked_text(&utf16("nihao"), 5, 0, u64::MAX, 0);
    let main = Arc::new(Mutex::new(m));
    let mut source = Surfaces { main: Some(main), ..Default::default() };
    let mut root = Root {
        group: 10,
        layer: EditLayerRec { caretW: 2., ..Default::default() },
        ..Default::default()
    };
    root.fragments.insert(1, frag);
    root.paragraphs.push(vec![Item {
        node: 1,
        line: 0.,
        kind: ItemKind::Text { advance: Some(cjk_w) },
    }]);
    source.roots.insert(sid, root);

    let mut paint = source.sample(1).pop().unwrap();
    let naive_caret_x = paint.layer.caretX;
    let shaped_full = advance(&mut shaper, frag, &utf16("中文nihao"));
    let shaped_mark = shaped_full - cjk_w;
    // Sanity check: the stale avg_advance fallback really differs from shaped ASCII pinyin width.
    assert!(
        (naive_caret_x as f64 - shaped_full).abs() > 10.0,
        "expected avg_advance fallback {naive_caret_x} to differ significantly from shaped {shaped_full}"
    );

    paint.resolve_stale(&mut shaper);
    assert!(
        (paint.layer.caretX as f64 - shaped_full).abs() < 0.05,
        "T0 caretX {} should match shaped advance {shaped_full}",
        paint.layer.caretX
    );
    assert_eq!(paint.layer.nmark, 1);
    let mark = paint.rects[paint.layer.nsel as usize];
    assert!(
        (mark.x as f64 - cjk_w).abs() < 0.05,
        "mark.x {} should start at CJK prefix {cjk_w}",
        mark.x
    );
    assert!(
        (mark.w as f64 - shaped_mark).abs() < 0.05,
        "mark.w {} should match shaped pinyin width {shaped_mark}",
        mark.w
    );
    assert!(
        ((mark.x + mark.w) - paint.layer.caretX).abs() < 0.05,
        "mark right edge {} should meet caretX {}",
        mark.x + mark.w,
        paint.layer.caretX
    );
}

#[cfg(test)]
#[test]
fn stale_cjk_insert_on_ascii_and_empty_line_uses_shaped_caret() {
    use lapis_edit::{
        geometry::monospace,
        rich::{Leaf, Point, SurfaceSelection},
        utf16,
    };
    let mut shaper = Shaper::new();
    let frag = Fragment { font: [16., 24., 400.], width: 400., x: 0., y: 0., platform: false };
    let ascii = utf16("ii");
    let ascii_w = advance(&mut shaper, frag, &ascii);
    let mut m = MainEditState::new();
    let sid = m
        .open_surface(
            vec![
                Leaf { id: 1, block: 1, text: Some(ascii.clone()), line_break: false },
                Leaf { id: 2, block: 2, text: Some(vec![]), line_break: false },
            ],
            Default::default(),
        )
        .unwrap();
    m.activate(sid);
    {
        let (s, c) = m.editable(sid).unwrap();
        // Narrow avg_advance matching ASCII "ii"
        s.layout(c, monospace(&c.text(), (ascii_w / 2.0) as f32, 24., &[]));
        assert!(s.select(
            c,
            0,
            SurfaceSelection::Text {
                anchor: Point { leaf: 1, offset: 2 },
                head: Point { leaf: 1, offset: 2 },
            },
        ));
    }
    // Commit two CJK characters onto the narrow ASCII line without a UI worker (T1) layout.
    m.insert_text(&utf16("中文"), u64::MAX, 0);
    let main = Arc::new(Mutex::new(m));
    let mut source = Surfaces { main: Some(main.clone()), ..Default::default() };
    let mut root = Root {
        group: 10,
        layer: EditLayerRec { caretW: 2., ..Default::default() },
        ..Default::default()
    };
    root.fragments.insert(1, frag);
    root.fragments.insert(2, Fragment { y: 24., ..frag });
    root.paragraphs.push(vec![Item { node: 1, line: 0., kind: ItemKind::Text { advance: Some(ascii_w) } }]);
    root.paragraphs.push(vec![Item { node: 2, line: 24., kind: ItemKind::Text { advance: Some(0.) } }]);
    source.roots.insert(sid, root);

    let mut paint = source.sample(1).pop().unwrap();
    let naive_x = paint.layer.caretX;
    let shaped_ascii_cjk = advance(&mut shaper, frag, &utf16("ii中文"));
    assert!(
        (naive_x as f64 - shaped_ascii_cjk).abs() > 8.0,
        "expected avg_advance fallback {naive_x} to under-estimate CJK width {shaped_ascii_cjk}"
    );
    paint.resolve_stale(&mut shaper);
    assert!(
        (paint.layer.caretX as f64 - shaped_ascii_cjk).abs() < 0.05,
        "T0 caretX {} should match shaped advance {shaped_ascii_cjk}",
        paint.layer.caretX
    );

    // Now type CJK on the empty second paragraph while geometry is still stale.
    {
        let mut m = main.lock();
        let rev = m.editable(sid).unwrap().0.rev();
        let (s, c) = m.editable(sid).unwrap();
        assert!(s.select(
            c,
            rev,
            SurfaceSelection::Text {
                anchor: Point { leaf: 2, offset: 0 },
                head: Point { leaf: 2, offset: 0 },
            },
        ));
        m.set_marked_text(&utf16("中"), 1, 0, u64::MAX, 0);
    }
    let mut paint2 = source.sample(1).pop().unwrap();
    paint2.resolve_stale(&mut shaper);
    let shaped_cjk = advance(&mut shaper, frag, &utf16("中"));
    assert!(
        (paint2.layer.caretX as f64 - shaped_cjk).abs() < 0.05,
        "empty-paragraph caretX {} should match shaped CJK advance {shaped_cjk}",
        paint2.layer.caretX
    );
    assert!((paint2.layer.caretY - 24.).abs() < 0.05);
}

#[cfg(test)]
#[test]
fn stale_multi_span_paragraph_shifts_caret_in_later_span() {
    use lapis_edit::{
        geometry::monospace,
        rich::{Leaf, Point, SurfaceSelection},
        utf16,
    };
    let mut shaper = Shaper::new();
    let frag = Fragment { font: [16., 24., 400.], width: 400., x: 0., y: 0., platform: false };
    let span1 = utf16("aa");
    let span2 = utf16("bb");
    let w1 = advance(&mut shaper, frag, &span1);
    let w2 = advance(&mut shaper, frag, &span2);
    let mut m = MainEditState::new();
    let sid = m
        .open_surface(
            vec![
                Leaf { id: 1, block: 1, text: Some(span1), line_break: false },
                Leaf { id: 2, block: 1, text: Some(span2), line_break: false },
            ],
            Default::default(),
        )
        .unwrap();
    m.activate(sid);
    {
        let (s, c) = m.editable(sid).unwrap();
        s.layout(c, monospace(&c.text(), (w1 / 2.0) as f32, 24., &[]));
        assert!(s.select(
            c,
            0,
            SurfaceSelection::Text {
                anchor: Point { leaf: 1, offset: 2 },
                head: Point { leaf: 1, offset: 2 },
            },
        ));
    }
    // Edit earlier span 1, then move caret into span 2 without a T1 layout.
    m.insert_text(&utf16("中文"), u64::MAX, 0);
    let main = Arc::new(Mutex::new(m));
    let mut source = Surfaces { main: Some(main.clone()), ..Default::default() };
    let mut root = Root {
        group: 10,
        layer: EditLayerRec { caretW: 2., ..Default::default() },
        ..Default::default()
    };
    root.fragments.insert(1, frag);
    root.fragments.insert(2, Fragment { x: w1, ..frag });
    root.paragraphs.push(vec![
        Item { node: 1, line: 0., kind: ItemKind::Text { advance: Some(w1) } },
        Item { node: 2, line: 0., kind: ItemKind::Text { advance: Some(w2) } },
    ]);
    source.roots.insert(sid, root);

    // First sample consumes the text edit at seq=1.
    let _ = source.sample(1);
    // Now move caret into span 2 at offset 1 while seq is still 1 (tests measure_only + shift).
    {
        let mut m = main.lock();
        let rev = m.editable(sid).unwrap().0.rev();
        let (s, c) = m.editable(sid).unwrap();
        assert!(s.select(
            c,
            rev,
            SurfaceSelection::Text {
                anchor: Point { leaf: 2, offset: 1 },
                head: Point { leaf: 2, offset: 1 },
            },
        ));
    }
    let mut paint = source.sample(1).pop().unwrap();
    assert!(paint.paragraphs.is_empty(), "selection-only move at same seq should not re-upload glyphs");
    paint.resolve_stale(&mut shaper);
    let expected = advance(&mut shaper, frag, &utf16("aa中文")) + advance(&mut shaper, frag, &utf16("b"));
    assert!(
        (paint.layer.caretX as f64 - expected).abs() < 0.05,
        "shifted span-2 caretX {} should match {expected}",
        paint.layer.caretX
    );
}
