//! One UTF-16 IME document per root. Block breaks and object replacement
//! characters have positions, but no editable leaf owns them.
use crate::protocol::{min_diff, transform_pos, transform_range, Transformed};
use crate::surface::MainEditState;
use crate::{
    Affinity, EditCore, FieldConfig, Op, Origin, Rect, Rewrite, RewriteStatus, RunKind, RunMap,
    Selection, TextGeometry, COMP_APART, COMP_START,
};
use std::{collections::{HashMap, HashSet}, ops::Range, sync::Arc};
mod input;
#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Point {
    pub leaf: i64,
    pub offset: u32,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SurfaceSelection {
    Text { anchor: Point, head: Point },
    Node(i64),
}
#[derive(Debug, PartialEq, Eq)]
pub struct Mutation {
    pub seq: u32,
    pub composition: u32,
    pub leaf: i64,
    pub range: Range<u32>,
    pub insert: Vec<u16>,
}
#[derive(Debug, PartialEq, Eq)]
pub struct TransferItem {
    pub mime: String,
    pub data: String,
}
#[derive(Debug, PartialEq, Eq)]
pub enum Intent {
    BeforeInput {
        input_type: &'static str,
        data: Option<String>,
        range: Option<[Point; 2]>,
    },
    Key {
        key: String,
        code: String,
        mods: u32,
    },
    Paste(Vec<TransferItem>),
    Drop(Vec<TransferItem>),
}
#[derive(Debug)]
pub struct SurfaceBatch {
    pub rev: u64,
    pub mutations: Vec<Mutation>,
    pub selection: SurfaceSelection,
    pub composing: Option<(i64, Range<u32>)>,
    pub intents: Vec<(u32, Intent)>,
}
#[derive(Default, Debug)]
pub struct Rules {
    pub ssot: bool,
    pub keys: HashMap<(String, u32), bool>,
    pub pairs: HashMap<Vec<u16>, Vec<u16>>,
    pub suppress_pairs: bool,
}
impl Rules {
    /// What a key is bound to: `Some(false)` for the app. A shortcut's letter is bound in lower case; with Shift or Caps
    /// Lock the keyboard says it in upper case.
    pub fn key(&self, key: &str, mods: u32) -> Option<bool> {
        let shortcut = mods & (crate::keymap::CTRL | crate::keymap::META) != 0 && key.chars().count() == 1;
        self.keys.get(&(if shortcut { key.to_lowercase() } else { key.to_owned() }, mods)).copied()
    }
}
#[derive(Clone, Debug)]
pub struct Leaf {
    pub id: i64,
    pub block: i64,
    /// None: an atom.
    pub text: Option<Vec<u16>>,
    /// An atom that ends a line. The caret passes it like a character.
    pub line_break: bool,
}

#[derive(Default, Debug)]
struct Index {
    runs: Vec<RunMap>,
    ids: HashMap<i64, usize>,
    breaks: HashSet<i64>,
}
impl Index {
    fn build(leaves: &[Leaf]) -> Option<(Self, Vec<u16>)> {
        let mut index = Self::default();
        let mut text = vec![];
        for (i, l) in leaves.iter().enumerate() {
            if l.id <= 0 || index.ids.insert(l.id, i).is_some() {
                return None;
            }
            if i > 0 && l.block != leaves[i - 1].block {
                text.push(10)
            }
            let start = text.len() as u32;
            let kind = if let Some(units) = &l.text {
                text.extend(units);
                RunKind::Text {
                    node: l.id,
                    node_off: 0,
                }
            } else {
                if l.line_break {
                    index.breaks.insert(l.id);
                }
                text.push(if l.line_break { 10 } else { 0xfffc });
                RunKind::Atomic { node: l.id }
            };
            index.runs.push(RunMap {
                para: 0,
                para_off: start,
                len: text.len() as u32 - start,
                kind,
            });
        }
        (!leaves.is_empty()).then_some((index, text))
    }
    fn run(&self, id: i64) -> Option<&RunMap> {
        self.runs.get(*self.ids.get(&id)?)
    }
    fn pos(&self, p: Point) -> Option<u32> {
        let r = self.run(p.leaf)?;
        matches!(r.kind, RunKind::Text { .. }).then_some(r.para_off + p.offset.min(r.len))
    }
    fn point(&self, pos: u32, prefer: i64) -> Option<Point> {
        let at = |r: &RunMap| match r.kind {
            RunKind::Text { node, .. } if (r.para_off..=r.para_off + r.len).contains(&pos) => {
                Some(Point {
                    leaf: node,
                    offset: pos - r.para_off,
                })
            }
            _ => None,
        };
        self.run(prefer).and_then(at).or_else(|| {
            let i = self.runs.partition_point(|r| r.para_off + r.len < pos);
            self.runs[i..]
                .iter()
                .take_while(|r| r.para_off <= pos)
                .find_map(at)
        })
    }
    fn local(&self, range: Range<u32>, prefer: i64) -> Option<(i64, Range<u32>)> {
        if range.is_empty() {
            let p = self.point(range.start, prefer)?;
            return Some((p.leaf, p.offset..p.offset));
        }
        // Nonempty ranges are owned by their first code unit. At an inline
        // boundary this is the right leaf, regardless of caret affinity.
        let i = self
            .runs
            .partition_point(|r| r.para_off + r.len <= range.start);
        let r = self.runs.get(i)?;
        let RunKind::Text { node, .. } = r.kind else {
            return None;
        };
        if range.start < r.para_off || range.end > r.para_off + r.len {
            return None;
        }
        Some((node, range.start - r.para_off..range.end - r.para_off))
    }
    fn selection(&self, s: Selection, anchor_id: i64, prefer: i64) -> SurfaceSelection {
        if let (Some(anchor), Some(head)) =
            (self.point(s.anchor, anchor_id), self.point(s.focus, prefer))
        {
            return SurfaceSelection::Text { anchor, head };
        }
        let i = self.runs.partition_point(|r| r.para_off + r.len < s.focus);
        let run = &self.runs[i.min(self.runs.len() - 1)];
        SurfaceSelection::Node(match run.kind {
            RunKind::Atomic { node } | RunKind::Text { node, .. } => node,
        })
    }
    fn resize(&mut self, id: i64, delta: i64) {
        let i = self.ids[&id];
        let run = &mut self.runs[i];
        run.len = (run.len as i64 + delta) as u32;
        for r in &mut self.runs[i + 1..] {
            r.para_off = (r.para_off as i64 + delta) as u32
        }
    }
}
#[derive(Debug)]
struct Local {
    rev: u64,
    leaf: i64,
    op: Op,
}
#[derive(Clone, Copy, Debug)]
struct Press {
    at: (f32, f32),
    place: Point,
    affinity: Affinity,
    /// The character under it.
    hit: Option<Point>,
}
/// Text that an input method's word replaces in more than one leaf. The word is in the first.
#[derive(Debug)]
struct Apart {
    own: i64,
    /// The others in their order, and how many of them have given up their text.
    rest: Vec<i64>,
    out: usize,
    /// `anchor_id` and `prefer` of the selection that it replaces.
    ends: (i64, i64),
}
#[derive(Debug)]
pub struct Editable {
    index: Index,
    base: Vec<Leaf>,
    acknowledged: u64,
    pending: Vec<Local>,
    rev: u64,
    dirty: bool,
    prefer: i64,
    anchor_id: i64,
    pub(crate) node: Option<i64>,
    mutations: Vec<Mutation>,
    intents: Vec<(u32, Intent)>,
    /// An intent was queued that can move the caret to another leaf, or the focus elsewhere. The platform holds later
    /// input until the renderer has handled it.
    unsettled: bool,
    /// Presses that the document has not handled, oldest first.
    presses: Vec<Press>,
    /// Ranges that the platform selected and that wait for typed text, oldest first.
    kept: Vec<[Point; 2]>,
    /// The press that `select_at` is for.
    press: Option<Press>,
    /// Typed text went to the document, which has not answered with its selection.
    typed: bool,
    /// There was marked text at the last `capture`.
    composing: bool,
    /// The composition replaces text of several leaves.
    apart: Option<Apart>,
    /// An edit went to the document: the caret it answers with starts a new column for moves by lines.
    edited: bool,
    next_seq: u32,
    pointer_anchor: Option<Range<u32>>,
    pointer_granularity: u8,
    pub can_undo: bool,
    pub can_redo: bool,
    pub rules: Rules,
}
impl Editable {
    pub fn pending_leaves(&self) -> impl Iterator<Item = i64> + '_ {
        self.pending.iter().map(|local| local.leaf)
    }
    pub fn marked_local(&self, c: &EditCore) -> Option<(i64, Range<u32>)> {
        c.marked_range().and_then(|r| self.index.local(r, self.prefer))
    }
    pub fn rev(&self) -> u64 {
        self.rev
    }
    /// What the next `poll` has for the renderer, apart from the text and the selection.
    pub(crate) fn queued(&self) -> (bool, usize) {
        (self.dirty, self.intents.len())
    }
    pub fn selection(&self, c: &EditCore) -> SurfaceSelection {
        self.node.map(SurfaceSelection::Node).unwrap_or_else(|| {
            self.index
                .selection(c.selection(), self.anchor_id, self.prefer)
        })
    }
    pub fn caret_rect(&self, c: &EditCore, p: Point) -> Option<Rect> {
        c.caret_rect(self.index.pos(p)?)
    }
    pub fn leaf_rects(&self, c: &EditCore, leaf: i64, range: Range<u32>) -> Vec<Rect> {
        let Some(r) = self.index.run(leaf) else {
            return vec![];
        };
        c.selection_rects(r.para_off + range.start.min(r.len)..r.para_off + range.end.min(r.len))
            .into_iter()
            .map(|s| s.rect)
            .collect()
    }
    fn atom_at(&self, pos: u32) -> Option<i64> {
        let i = self
            .index
            .runs
            .partition_point(|r| r.para_off + r.len <= pos);
        let run = self.index.runs.get(i)?;
        match run.kind {
            RunKind::Atomic { node } if run.para_off == pos && !self.index.breaks.contains(&node) => Some(node),
            _ => None,
        }
    }
    pub fn hit_test(&self, c: &EditCore, x: f32, y: f32) -> Option<Result<Point, i64>> {
        if let Some(id) = c
            .geometry()?
            .character_range_at(x, y)
            .and_then(|r| self.atom_at(r.start))
        {
            return Some(Err(id));
        }
        let p = c.closest_position(x, y)?.0;
        self.index.point(p, 0).map(Ok)
    }
    pub fn select_at(
        &mut self,
        c: &mut EditCore,
        x: f32,
        y: f32,
        granularity: u8,
        extend: bool,
    ) -> bool {
        let seen = self.press.take().and_then(|p| {
            let hit = match p.hit { Some(h) => Some(self.index.pos(h)?), None => None };
            Some((self.index.pos(p.place)?, p.affinity, hit.map(|h| h..h)))
        });
        let (pos, affinity, hit) = match seen {
            Some(seen) => seen,
            None => {
                let Some((pos, affinity)) = c.closest_position(x, y) else {
                    return false;
                };
                (pos, affinity, c.current_geometry().and_then(|g| g.character_range_at(x, y)))
            }
        };
        if !extend || self.pointer_anchor.is_none() {
            self.pointer_granularity = granularity;
        }
        let at = hit.as_ref().map_or(pos, |r| r.start);
        let (start, end) = match self.pointer_granularity {
            2 => crate::seg::word_at(&c.text(), at),
            3 => crate::seg::hard_line(&c.text(), at),
            _ => (pos, pos),
        };
        if !extend {
            self.pointer_anchor = Some(start..end);
            if self.pointer_granularity == 1 {
                if let Some(id) = hit.and_then(|r| self.atom_at(r.start)) {
                    self.pointer_anchor = Some(at..at + 1);
                    return self.select(c, self.rev, SurfaceSelection::Node(id));
                }
            }
        }
        let anchor = self.pointer_anchor.get_or_insert_with(|| {
            let a = c.selection().anchor;
            a..a
        });
        let (a, b) = if start < anchor.start {
            (anchor.end, start)
        } else {
            (anchor.start, end.max(anchor.end))
        };
        let was_node = self.node.take().is_some();
        c.set_selection(a, b, affinity, Origin::Pointer);
        self.capture(c);
        self.dirty |= was_node;
        true
    }
    pub fn take_typed(&mut self) -> bool {
        std::mem::take(&mut self.typed)
    }
    pub fn has_typed(&self) -> bool {
        self.typed
    }
    pub fn take_unsettled(&mut self) -> bool {
        std::mem::take(&mut self.unsettled)
    }
    pub fn leaf_text(&self, c: &EditCore, id: i64) -> Option<Vec<u16>> {
        let r = self.index.run(id)?;
        Some(c.substring(r.para_off..r.para_off + r.len))
    }
    fn sequence(&mut self) -> u32 {
        let seq = self.next_seq;
        self.next_seq += 1;
        seq
    }
    fn push_intent(&mut self, intent: Intent) {
        // Typed text keeps its place through `commit`, which maps the queued ranges; everything else may move the caret.
        self.unsettled |= !matches!(&intent, Intent::BeforeInput { input_type: "insertText", range: Some([a, b]), .. } if a.leaf == b.leaf);
        self.typed = true;
        self.edited = true;
        let seq = self.sequence();
        self.intents.push((seq, intent));
    }
    pub fn transfer(&mut self, drop: bool, items: Vec<TransferItem>) {
        self.push_intent(if drop {
            Intent::Drop(items)
        } else {
            Intent::Paste(items)
        });
    }
    pub(crate) fn capture(&mut self, c: &mut EditCore) {
        // A word that an input method commits is typed text: until the renderer has it, it still sends the caret before it.
        let was = std::mem::replace(&mut self.composing, c.has_marked_text());
        self.typed |= was && !self.composing;
        let batch = c.take_batch();
        let mut cancelled = false;
        for op in batch.ops {
            self.dirty = true;
            self.node = None;
            if op.comp & COMP_APART != 0 {
                let Some(apart) = &mut self.apart else { continue };
                // They come back in the reverse order.
                cancelled = apart.out == apart.rest.len();
                let i = if cancelled { apart.rest.len() - 1 } else { apart.out };
                let leaf = apart.rest[i];
                if cancelled { apart.rest.pop(); }
                apart.out = if cancelled { i } else { i + 1 };
                let start = self.index.run(leaf).map_or(0, |r| r.para_off);
                let range = op.range.start - start..op.range.end - start;
                self.push_edit(leaf, range, op);
                continue;
            }
            if op.sel_after.is_collapsed() {
                self.anchor_id = self.prefer;
            }
            // The renderer learns the first leaf before the others, also when nothing is taken out of it.
            let opens = self.apart.is_some() && op.comp & COMP_START != 0;
            if !op.changes_text() && !opens {
                continue;
            }
            let (leaf, range) = self
                .index
                .local(op.range.clone(), self.prefer)
                .expect("only in-leaf operations reach EditCore");
            self.prefer = leaf;
            self.anchor_id = leaf;
            self.push_edit(leaf, range, op);
        }
        if !self.composing {
            if let Some(apart) = self.apart.take().filter(|_| cancelled || !c.selection().is_collapsed()) {
                (self.anchor_id, self.prefer) = apart.ends;
            }
        }
    }
    fn push_edit(&mut self, leaf: i64, range: Range<u32>, mut op: Op) {
        self.index.resize(leaf, op.delta());
        self.rev += 1;
        let seq = self.sequence();
        self.mutations.push(Mutation {
            seq,
            composition: op.comp,
            leaf,
            range: range.clone(),
            insert: op.inserted.to_vec(),
        });
        op.range = range;
        self.pending.push(Local {
            rev: self.rev,
            leaf,
            op,
        });
    }
    /// Makes room for a preedit over `target`, which not one leaf has: the word goes to the first leaf of it, and the others
    /// show the rest of their text until the word is typed or cancelled. The line breaks between blocks stay.
    /// False: a preedit cannot be shown there.
    pub(crate) fn open_across(&mut self, c: &mut EditCore, target: Range<u32>) -> bool {
        if self.node.is_some() || target.is_empty() {
            return false;
        }
        let ends = (self.anchor_id, self.prefer);
        let sel = c.selection();
        let (first, last) = if sel.anchor <= sel.focus { ends } else { (ends.1, ends.0) };
        // The run that has the first and the last unit, or the text next to it.
        let run = |unit: u32, edge: u32, prefer: i64| {
            let i = self.index.runs.partition_point(|r| r.para_off + r.len <= unit);
            match self.index.runs.get(i) {
                Some(r) if r.para_off <= unit && matches!(r.kind, RunKind::Text { .. }) => Some(i),
                _ => self.index.point(edge, prefer).map(|p| self.index.ids[&p.leaf]),
            }
        };
        let (Some(i), Some(j)) = (run(target.start, target.start, first), run(target.end - 1, target.end, last)) else {
            return false;
        };
        let mut parts = self.index.runs[i..=j.max(i)].iter().filter_map(|r| match r.kind {
            RunKind::Text { node, .. } => Some((node, target.start.max(r.para_off)..target.end.min(r.para_off + r.len))),
            _ => None,
        });
        let Some((own, range)) = parts.next() else { return false };
        let (rest, ranges): (Vec<i64>, Vec<Range<u32>>) = parts.unzip();
        self.apart = Some(Apart { own, rest, out: 0, ends });
        self.prefer = own;
        c.open_preedit(range, &ranges);
        self.capture(c);
        true
    }
    pub fn poll(&mut self, c: &EditCore) -> Option<SurfaceBatch> {
        if !self.dirty && self.intents.is_empty() {
            return None;
        }
        self.dirty = false;
        self.next_seq = 0;
        Some(SurfaceBatch {
            rev: self.rev,
            selection: self.selection(c),
            composing: self.marked_local(c),
            mutations: std::mem::take(&mut self.mutations),
            intents: std::mem::take(&mut self.intents),
        })
    }
    pub fn select(&mut self, c: &mut EditCore, base: u64, s: SurfaceSelection) -> bool {
        if base < self.acknowledged || base > self.rev {
            return false;
        }
        let map = |mut p: Point| {
            for local in self
                .pending
                .iter()
                .filter(|l| l.rev > base && l.leaf == p.leaf)
            {
                p.offset = transform_pos(p.offset, &local.op.range, local.op.inserted.len() as u32);
            }
            self.index.pos(p)
        };
        let (a, b, node, prefer) = match s {
            SurfaceSelection::Node(id) => {
                let Some(r) = self.index.run(id) else {
                    return false;
                };
                (r.para_off, r.para_off + r.len, Some(id), id)
            }
            SurfaceSelection::Text { anchor, head } => {
                let (Some(a), Some(b)) = (map(anchor), map(head)) else {
                    return false;
                };
                (a, b, None, head.leaf)
            }
        };
        let previous = self.selection(c);
        if std::mem::take(&mut self.edited) { c.forget_column(); }
        if c.selection().anchor != a || c.selection().focus != b {
            c.set_selection(a, b, Affinity::Downstream, Origin::Program);
        }
        self.capture(c);
        self.node = node;
        self.prefer = prefer;
        self.anchor_id = match s {
            SurfaceSelection::Text { anchor, .. } => anchor.leaf,
            _ => prefer,
        };
        self.dirty |= previous != self.selection(c);
        self.typed &= !self.intents.is_empty() || base < self.rev;
        true
    }
    /// Common echo acknowledgement. Validate every affected leaf before
    /// advancing the base. Disjoint edits and structural renders use commit.
    pub fn acknowledge(&mut self, c: &mut EditCore, base: u64, changed: &[(i64, Vec<u16>)]) -> bool {
        if base != self.rev {
            return false;
        }
        // TS-owned keys produce intents, not local mutations. The rendered leaf
        // is authoritative once the intent has been drained. Leave structural
        // edits and races with new input to commit's general rebase.
        if self.pending.is_empty() {
            let [(id, text)] = changed else { return false };
            if !self.rules.ssot || !self.intents.is_empty() || c.has_marked_text() {
                return false;
            }
            let Some(&i) = self.index.ids.get(id) else { return false };
            let Some(old) = &self.base[i].text else { return false };
            let (span, insert) = min_diff(old, text);
            if span.is_empty() && insert.is_empty() {
                return true;
            }
            let (moved, inserted) = (span.clone(), insert.len() as u32);
            let offset = self.index.runs[i].para_off;
            let delta = text.len() as i64 - old.len() as i64;
            let status = c.apply_rewrite(Rewrite {
                sid: c.sid(),
                base_rev: c.rev(),
                range: offset + span.start..offset + span.end,
                text: insert,
                sel: None,
                force: false,
            });
            c.take_batch();
            if !matches!(status, RewriteStatus::Applied(_)) {
                return false;
            }
            self.index.resize(*id, delta);
            self.base[i].text = Some(text.clone());
            let presses = self.presses.iter_mut().flat_map(|p| std::iter::once(&mut p.place).chain(&mut p.hit));
            for at in presses.chain(self.kept.as_flattened_mut()).filter(|at| at.leaf == *id) {
                at.offset = transform_pos(at.offset, &moved, inserted);
            }
            return true;
        }
        if changed.is_empty() {
            return false;
        }
        let mut ids = std::collections::HashSet::new();
        for (id, text) in changed {
            if self.leaf_text(c, *id).as_ref() != Some(text) {
                return false;
            }
            ids.insert(*id);
        }
        if self.pending.iter().any(|l| !ids.contains(&l.leaf)) {
            return false;
        }
        for (id, text) in changed {
            self.base[self.index.ids[id]].text = Some(text.clone());
        }
        self.pending.clear();
        self.acknowledged = base;
        true
    }
    pub fn layout(&self, c: &mut EditCore, mut geometry: TextGeometry) {
        geometry.text_rev = c.rev();
        geometry.runs = self.index.runs.clone().into();
        c.set_geometry(Arc::new(geometry));
    }
}
impl MainEditState {
    /// The user pressed at (x, y) of the window. The document handles it later, and may have changed what is shown there.
    /// `first`: it has handled every press before this one. False: that is not on its text.
    pub fn press_at(&mut self, x: f32, y: f32, first: bool) -> bool {
        let clip = &self.surface.transform.clip;
        let inside = x >= clip.x && y >= clip.y && x <= clip.right() && y <= clip.bottom();
        let local = self.surface.transform.to_local(x, y).filter(|_| inside);
        let sid = self.surface.active;
        let (Some((lx, ly)), Some((s, c))) = (local, self.editable(sid)) else { return false };
        if first { s.presses.clear(); }
        let Some((pos, affinity)) = c.closest_position(lx, ly) else { return false };
        let hit = c.current_geometry().and_then(|g| g.character_range_at(lx, ly));
        let Some(place) = s.index.point(pos, 0) else { return false };
        let hit = hit.and_then(|r| s.index.point(r.start, 0));
        s.presses.push(Press { at: (x, y), place, affinity, hit });
        true
    }
    /// The document handles a press or a drag at (x, y) now.
    pub fn press_comes(&mut self, sid: u64, x: f32, y: f32) {
        let Some((s, _)) = self.editable(sid) else { return };
        s.press = s.presses.iter().position(|p| p.at == (x, y)).map(|i| {
            let p = s.presses[i];
            s.presses.drain(..=i);
            p
        });
    }
    /// UIKit selects a range by its offsets into the text that is shown, and it waits for text typed before it.
    /// `first`: no other range waits.
    pub fn keep_range(&mut self, sid: u64, s: i64, e: i64, first: bool) -> bool {
        let Some((d, c)) = self.editable(sid) else { return false };
        if first { d.kept.clear(); }
        let at = |p: i64| u32::try_from(p).ok().filter(|p| *p <= c.len()).and_then(|p| d.index.point(p, 0));
        let (Some(a), Some(b)) = (at(s), at(e)) else { return false };
        d.kept.push([a, b]);
        true
    }
    pub fn select_kept(&mut self, sid: u64, affinity: Affinity) {
        let Some((d, _)) = self.editable(sid) else { return };
        if d.kept.is_empty() { return; }
        let [a, b] = d.kept.remove(0);
        if let (Some(a), Some(b)) = (d.index.pos(a), d.index.pos(b)) {
            self.ios_set_selected_range(sid, a.into(), b.into(), affinity);
        }
    }
    pub fn open_surface(&mut self, leaves: Vec<Leaf>, rules: Rules) -> Option<u64> {
        let (index, text) = Index::build(&leaves)?;
        let mut c = EditCore::rich_surface(FieldConfig {
            multiline: true,
            ..Default::default()
        });
        c.set_value(&text);
        c.set_selection(0, 0, Affinity::Downstream, Origin::Program);
        let sid = self.platform.open(c);
        self.platform.sessions.get_mut(sid)?.surface = crate::session::EditableSurface::Document(Box::new(
            Editable {
                index,
                base: leaves,
                acknowledged: 0,
                pending: vec![],
                rev: 0,
                dirty: false,
                prefer: 0,
                anchor_id: 0,
                node: None,
                mutations: vec![],
                intents: vec![],
                unsettled: false,
                typed: false,
                composing: false,
                apart: None,
                edited: false,
                presses: vec![],
                kept: vec![],
                press: None,
                next_seq: 0,
                pointer_anchor: None,
                pointer_granularity: 1,
                can_undo: false,
                can_redo: false,
                rules,
            },
        ));
        Some(sid)
    }
    pub fn close_surface(&mut self, sid: u64) {
        if self.is_surface(sid) {
            self.deactivate(sid);
            self.ios_close(sid, false);
            self.platform.close(sid);
        }
    }
    pub fn is_surface(&self, sid: u64) -> bool {
        self.platform.session(sid).is_some_and(|s| s.surface.document().is_some())
    }
    pub fn editable(&mut self, sid: u64) -> Option<(&mut Editable, &mut EditCore)> {
        let s = self.platform.session_mut(sid)?;
        Some((s.surface.document_mut()?, &mut s.core))
    }
}

impl Editable {
    /// What a render changed after the leaves of the composition and before them, in the order to apply it.
    fn beside_composition(&self, c: &EditCore, index: &Index, text: &[u16], edit: (Range<u32>, Vec<u16>)) -> Option<Vec<(Range<u32>, Vec<u16>)>> {
        let marked = c.composed()?;
        let owner = self.index.point(marked.start, self.apart.as_ref().map_or(self.prefer, |a| a.own))?.leaf;
        let first = self.index.ids[&owner];
        let last = first + self.index.runs[first..].iter().position(|r| marked.end <= r.para_off + r.len)?;
        // Empty leaves still receive their text on cancel.
        let last = self.apart.as_ref().and_then(|a| a.rest.last()).map_or(last, |id| last.max(self.index.ids[id]));
        let from = *index.ids.get(&owner)?;
        let (was, now) = (&self.index.runs[first..=last], index.runs.get(from..=from + last - first)?);
        let touches = c.touches_composition(&edit.0);
        let shift = if touches {
            i64::from(now[0].para_off) - i64::from(was[0].para_off)
        } else if edit.0.end <= marked.start { text.len() as i64 - i64::from(c.len()) } else { 0 };
        // An edit on one side can move the outer edge of the first or last leaf.
        for (i, (w, n)) in was.iter().zip(now).enumerate() {
            let moved = i64::from(w.para_off) + shift;
            if w.kind != n.kind || ((touches || i > 0) && moved != i64::from(n.para_off))
                || ((touches || first + i < last) && moved + i64::from(w.len) != i64::from(n.para_off + n.len)) {
                return None;
            }
        }
        if !touches { return Some(vec![edit]); }
        let ends = |runs: &[RunMap]| (runs[0].para_off as usize, runs.last().map_or(0, |r| r.para_off + r.len) as usize);
        let before = c.text();
        let ((a, b), (x, y)) = (ends(was), ends(now));
        if before[a..b] != text[x..y] {
            return None;
        }
        let (tail, tail_text) = min_diff(&before[b..], &text[y..]);
        let (head, head_text) = min_diff(&before[..a], &text[..x]);
        let b = b as u32;
        Some(vec![(tail.start + b..tail.end + b, tail_text), (head, head_text)])
    }
    /// A render is atomic. Replay only operations newer than the renderer's
    /// snapshot, in leaf coordinates so moving a block does not move its edits.
    pub fn commit(&mut self, c: &mut EditCore, base: u64, leaves: Vec<Leaf>) -> bool {
        if base < self.acknowledged || base > self.rev {
            return false;
        }
        let Some((new_index, _)) = Index::build(&leaves) else {
            return false;
        };
        let mut before = self.base.clone();
        let old = Index::build(&before).unwrap().0;
        for l in self.pending.iter().take_while(|l| l.rev <= base) {
            let t = before[old.ids[&l.leaf]].text.as_mut().unwrap();
            t.splice(
                l.op.range.start as usize..l.op.range.end as usize,
                l.op.inserted.iter().copied(),
            );
        }
        let mut merged = leaves.clone();
        let mut patches = HashMap::new();
        let mut ranges = vec![];
        let pending = &self.pending[self.pending.partition_point(|l| l.rev <= base)..];
        let replacing = pending.iter().any(|l| !new_index.ids.contains_key(&l.leaf));
        for l in pending {
            let source = old.ids[&l.leaf];
            let (target, span) = if let Some(&i) = new_index.ids.get(&l.leaf) {
                let Some(t) = merged[i].text.as_mut() else {
                    return false;
                };
                let patch = patches
                    .entry(l.leaf)
                    .or_insert_with(|| min_diff(before[source].text.as_ref().unwrap(), t));
                let mut span = l.op.range.clone();
                if !patch.0.is_empty() || !patch.1.is_empty() {
                    let Transformed::Ok(next) = transform_range(&patch.0, &l.op) else {
                        return false;
                    };
                    if patch.0.end <= span.start && l.op.range.end > patch.0.start {
                        let shift = patch.1.len() as i64 - patch.0.len() as i64;
                        span = (span.start as i64 + shift) as u32..(span.end as i64 + shift) as u32;
                    }
                    patch.0 = next;
                }
                (l.leaf, span)
            } else {
                // These snapshots include earlier replayed edits, since each
                // local range addresses the document immediately before it.
                let (src, from) = Index::build(&before).unwrap();
                let (dst, to) = Index::build(&merged).unwrap();
                let (diff, inserted) = min_diff(&from, &to);
                let map =
                    |p| transform_pos(src.runs[source].para_off + p, &diff, inserted.len() as u32);
                let Some(mapped) = dst.local(map(l.op.range.start)..map(l.op.range.end), 0) else {
                    return false;
                };
                // A merged leaf may itself have pending edits. Recompute its
                // local diff on next use after changing it via another ID.
                patches.remove(&mapped.0);
                mapped
            };
            if replacing {
                before[source].text.as_mut().unwrap().splice(
                    l.op.range.start as usize..l.op.range.end as usize,
                    l.op.inserted.iter().copied(),
                );
            }
            let t = merged[new_index.ids[&target]].text.as_mut().unwrap();
            t.splice(
                span.start as usize..span.end as usize,
                l.op.inserted.iter().copied(),
            );
            ranges.push((target, span));
        }
        let (index, text) = Index::build(&merged).unwrap();
        let (range, insert) = min_diff(&c.text(), &text);
        // Preserve the logical leaf across moves. Global min_diff alone
        // collapses a selection inside a reordered block to the end of the patch.
        // When a leaf is replaced by new leaf IDs (e.g. re-rendering a multi-run
        // paragraph), fall back to mapping its old global offset.
        let remap = |point: Point| -> Option<u32> {
            if let Some(run) = index.run(point.leaf) {
                let old = self.leaf_text(c, point.leaf)?;
                let new = merged[index.ids[&point.leaf]].text.as_ref()?;
                let (lrange, linsert) = min_diff(&old, new);
                return Some(run.para_off + transform_pos(point.offset, &lrange, linsert.len() as u32));
            }
            let old_pos = self.index.pos(point)?;
            Some(transform_pos(old_pos, &range, insert.len() as u32))
        };
        let remap_point = |p: Point| -> Option<Point> {
            let pos = remap(p)?;
            let prefer = if index.ids.contains_key(&p.leaf) { p.leaf } else { 0 };
            index.point(pos, prefer)
        };
        let intent_ranges: Vec<Option<[Point; 2]>> = self
            .intents
            .iter()
            .map(|(_, intent)| match intent {
                Intent::BeforeInput {
                    range: Some([a, b]),
                    ..
                } => remap_point(*a).zip(remap_point(*b)).map(|(na, nb)| [na, nb]),
                _ => None,
            })
            .collect();
        let presses = self
            .presses
            .iter()
            .filter_map(|p| Some(Press { place: remap_point(p.place)?, hit: p.hit.and_then(remap_point), ..*p }))
            .collect();
        // A range whose text is gone still takes its turn, at the start.
        let kept = self
            .kept
            .iter()
            .map(|r| r.map(|p| remap_point(p).or_else(|| index.point(0, 0)).unwrap_or(p)))
            .collect();
        let selection = match self.selection(c) {
            SurfaceSelection::Text { anchor, head } => remap(anchor)
                .zip(remap(head))
                .map(|(a, b)| Selection::new(a, b)),
            SurfaceSelection::Node(id) => index
                .run(id)
                .map(|r| Selection::new(r.para_off, r.para_off + r.len)),
        };
        let changed = !range.is_empty() || !insert.is_empty();
        let edits = if self.apart.is_some() || (c.touches_composition(&range) && !c.marks_existing()) {
            let Some(edits) = self.beside_composition(c, &index, &text, (range, insert)) else { return false };
            edits
        } else {
            vec![(range, insert)]
        };
        // Stage rewrites of a live composition until its new range has a leaf.
        let mut staged = (changed && c.has_marked_text()).then(|| c.clone());
        let live = c;
        let c = staged.as_mut().unwrap_or(live);
        if changed {
            let last = edits.len() - 1;
            for (i, (range, text)) in edits.into_iter().enumerate() {
                let status = c.apply_rewrite(Rewrite {
                    sid: c.sid(),
                    base_rev: c.rev(),
                    range,
                    text,
                    sel: selection.filter(|_| i == last),
                    force: false,
                });
                if !matches!(status, RewriteStatus::Applied(_)) {
                    return false;
                }
            }
            c.take_batch();
        }
        if c.marked_range().is_some_and(|r| !r.is_empty() && index.local(r, self.prefer).is_none()) {
            if self.apart.is_some() || !c.marks_existing() { return false; }
            c.end_mark();
            c.take_batch();
        }
        if let Some(sel) =
            selection.filter(|s| !changed && (s.anchor != c.selection().anchor || s.focus != c.selection().focus))
        {
            c.set_selection(sel.anchor, sel.focus, sel.affinity, Origin::Program);
            c.take_batch();
        }
        if !c.has_marked_text() {
            self.composing = false;
            self.apart = None;
        }
        for ((_, intent), next_range) in self.intents.iter_mut().zip(intent_ranges) {
            if let Intent::BeforeInput {
                range: r @ Some(_),
                ..
            } = intent
            {
                *r = next_range;
            }
        }
        // A render can arrive between the native edit and its first poll.
        // The next batch must address the renderer's new leaf coordinates.
        for (mutation, (target, span)) in self.mutations.iter_mut().rev().zip(ranges.iter().rev()) {
            mutation.leaf = *target;
            mutation.range = span.clone();
        }
        self.pending.retain(|l| l.rev > base);
        for (local, (target, r)) in self.pending.iter_mut().zip(ranges) {
            if self.prefer == local.leaf {
                self.prefer = target;
            }
            if self.anchor_id == local.leaf {
                self.anchor_id = target;
            }
            local.leaf = target;
            local.op.range = r
        }
        self.presses = presses;
        self.kept = kept;
        self.acknowledged = base;
        self.base = leaves;
        self.index = index;
        self.node = self.node.filter(|id| self.index.ids.contains_key(id));
        if !self.index.ids.contains_key(&self.prefer) {
            self.prefer = self
                .index
                .point(c.selection().focus, 0)
                .map_or(0, |p| p.leaf);
        }
        if !self.index.ids.contains_key(&self.anchor_id) {
            self.anchor_id = self
                .index
                .point(c.selection().anchor, 0)
                .map_or(0, |p| p.leaf);
        }
        if let Some(next) = staged { *live = next; }
        true
    }
}
