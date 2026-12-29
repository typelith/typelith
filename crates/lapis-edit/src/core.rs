//! `EditCore`: the editing state and semantic operations of one input field.
//!
//! During a session it lives on Platform Main, and every input method call reads and writes it and is answered at once; without a session it
//! lives on the UI worker (T1). Every incoming offset is first clamped to the current text and aligned to a grapheme cluster boundary. Each
//! modification produces an [`Op`], sets `rev + 1`, is logged, and is filtered.

use crate::buffer::Utf16Buffer;
use crate::filter::{FilterOutcome, FilterSet};
use crate::geometry::{Rect, SelRect, TextGeometry};
use crate::op::{InputType, Op, Origin, COMP_APART, COMP_END, COMP_START, COMP_UPDATE};
use crate::protocol::{min_diff, transform_pos, transform_range, transform_sel, DeltaBatch, Rewrite, RewriteAck, RewriteStatus, SetSel, Transformed};
use crate::seg::{self, Bias};
use crate::selection::{Affinity, Selection};
use crate::undo::{EditKind, UndoEdit, UndoStack};
use std::collections::VecDeque;
use std::ops::Range;
use std::sync::Arc;

/// Message from T1 to Main.
#[derive(Clone, Debug)]
pub enum Msg {
    Rewrite(Rewrite),
    SetValue { sid: u64, text: Vec<u16> },
    SetSel(SetSel),
    Command { sid: u64, cmd: crate::keymap::Command },
    Ack { sid: u64, rev: u64 },
    Geometry { sid: u64, geometry: Arc<TextGeometry> },
}

impl EditCore {
    /// One session message. The caller owns scheduling, publication and platform notifications.
    pub(crate) fn deliver(&mut self, msg: Msg, clipboard: &mut dyn crate::clipboard::Clipboard) {
        match msg {
            Msg::SetValue { text, .. } => self.replace(0..self.len(), &text, Origin::A11y),
            Msg::Rewrite(r) => { self.apply_rewrite(r); }
            Msg::SetSel(s) => { self.apply_set_sel(s); }
            Msg::Command { cmd, .. } => { crate::keymap::apply(self, &cmd, clipboard); }
            Msg::Ack { rev, .. } => self.ack(rev),
            Msg::Geometry { geometry, .. } => self.set_geometry(geometry),
        }
    }
}

/// Log capacity (a ring of 256 entries).
pub const LOG_CAP: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    Backward,
    Forward,
    Up,
    Down,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Granularity {
    /// Grapheme cluster
    Character,
    Word,
    /// One displayed line (with geometry; without it, same as a hard line)
    SoftLine,
    /// Hard line / paragraph
    HardLine,
    Document,
    /// Page (PageUp / PageDown)
    Page,
}

/// Single/multi line, secure, read-only (`config`). Keyboard traits and autofill hints are read by the platform glue; here they are only stored.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct FieldConfig {
    pub multiline: bool,
    pub secure: bool,
    pub read_only: bool,
}

/// How the incoming operation interacts with the current IME transaction.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CompositionPolicy {
    Preserve,
    ReplaceMarked,
    Commit,
    Cancel,
}

/// IME underline semantics independent of the native attribute encoding.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ClauseStyle {
    Raw,
    Converted,
    TargetConverted,
}

/// Composition range (`marked`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Marked {
    pub range: Range<u32>,
    /// Selection inside the composition (relative to its start)
    pub sel: Range<u32>,
    /// Style clauses (relative to the composition start): (range, style)
    pub clauses: Vec<(Range<u32>, ClauseStyle)>,
    /// The platform asks to hide the caret while composing (e.g. Wayland zwp_text_input_v3 `cursor_begin = -1, cursor_end = -1`)
    pub hide_caret: bool,
    /// Selection when the composition started (restored on discard)
    original_sel: Selection,
    /// The revision the composition started at: a rewrite based on this or a later one answers it.
    rev: u64,
    /// Size of untouched edges around the transaction, even if the TIP
    /// subsequently narrows the visible marked range.
    prefix: u32,
    suffix: u32,
    /// The untouched text behind the place of the word, once everything in `apart` is back.
    after: u32,
    /// What the word replaces behind its own place, taken out until the composition ends: the text, and how much text was
    /// behind it when it went. The first is nearest to the word.
    apart: Vec<(u32, Vec<u16>)>,
    /// Full text before the composition (diffed on commit to form one undo entry)
    before: Vec<u16>,
}

#[derive(Clone, Debug)]
pub struct EditCore {
    text: Utf16Buffer,
    rich_surface: bool,
    sel: Selection,
    marked: Option<Marked>,
    rev: u64,
    text_rev: u64,
    log: VecDeque<Op>,
    /// The log starts after this rev (earlier entries are acknowledged or truncated)
    log_tail: u64,
    filters: FilterSet,
    undo: UndoStack,
    goal_x: Option<f32>,
    config: FieldConfig,
    sid: u64,
    pending: Vec<Op>,
    batch_from: u64,
    acks: Vec<RewriteAck>,
    pending_rewrite: Option<Rewrite>,
    geometry: Option<Arc<TextGeometry>>,
    now: f64,
    yank: Vec<u16>,
    clauses_dirty: bool,
}

impl Default for EditCore {
    fn default() -> Self {
        Self::new(FieldConfig::default())
    }
}

impl EditCore {
    pub fn new(config: FieldConfig) -> Self {
        EditCore {
            text: Utf16Buffer::new(),
            rich_surface: false,
            sel: Selection::caret(0),
            marked: None,
            rev: 0,
            text_rev: 0,
            log: VecDeque::new(),
            log_tail: 0,
            filters: FilterSet::default(),
            undo: UndoStack::default(),
            goal_x: None,
            config,
            sid: 0,
            pending: vec![],
            batch_from: 0,
            acks: vec![],
            pending_rewrite: None,
            geometry: None,
            now: 0.0,
            yank: vec![],
            clauses_dirty: false,
        }
    }

    pub(crate) fn rich_surface(config: FieldConfig) -> Self {
        Self { rich_surface: true, ..Self::new(config) }
    }

    // ───────── Reads ─────────

    pub fn text(&self) -> Vec<u16> {
        self.text.to_vec()
    }
    pub fn text_string(&self) -> String {
        self.text.to_string_lossy()
    }
    pub fn len(&self) -> u32 {
        self.text.len()
    }
    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }
    pub fn selection(&self) -> Selection {
        self.sel
    }
    pub fn marked(&self) -> Option<&Marked> {
        self.marked.as_ref()
    }
    pub fn marked_range(&self) -> Option<Range<u32>> {
        self.marked.as_ref().map(|m| m.range.clone())
    }
    pub fn has_marked_text(&self) -> bool {
        self.marked.is_some()
    }
    pub fn rev(&self) -> u64 {
        self.rev
    }
    pub fn sid(&self) -> u64 {
        self.sid
    }
    pub fn config(&self) -> &FieldConfig {
        &self.config
    }
    pub fn filters(&self) -> &FilterSet {
        &self.filters
    }
    pub fn can_undo(&self) -> bool {
        !self.config.read_only && (self.marked.is_some() || self.undo.can_undo())
    }
    pub fn can_redo(&self) -> bool {
        !self.config.read_only && self.marked.is_none() && self.undo.can_redo()
    }
    pub(crate) fn take_clauses_dirty(&mut self) -> bool {
        std::mem::take(&mut self.clauses_dirty)
    }
    pub fn undo_depth(&self) -> (usize, usize) {
        self.undo.depth()
    }
    pub fn log_tail(&self) -> u64 {
        self.log_tail
    }
    pub fn log_len(&self) -> usize {
        self.log.len()
    }
    /// Where the text of the composition is now.
    pub(crate) fn composed(&self) -> Option<Range<u32>> {
        self.marked.as_ref().map(|m| m.prefix..self.len() - m.suffix)
    }
    pub(crate) fn touches_composition(&self, range: &Range<u32>) -> bool {
        self.marked.as_ref().is_some_and(|m| range.start < self.len() - m.suffix && m.prefix < range.end)
    }
    /// Behind everything that the composition has written or taken out.
    pub(crate) fn beyond_composition(&self, pos: u32) -> bool {
        self.marked.as_ref().is_none_or(|m| pos > self.len() - m.suffix)
    }
    pub fn has_pending_rewrite(&self) -> bool {
        self.pending_rewrite.is_some()
    }
    pub fn substring(&self, r: Range<u32>) -> Vec<u16> {
        let r = self.clamp_range(r);
        self.text.slice(r)
    }

    // ───────── Config and session ─────────

    pub fn set_config(&mut self, config: FieldConfig) {
        self.config = config;
    }
    pub fn set_filters(&mut self, filters: FilterSet) {
        self.filters = filters;
    }
    /// The time given by the platform layer (ms; undo merging uses it to judge the 1 s gap).
    pub fn set_time(&mut self, now_ms: f64) {
        self.now = now_ms;
    }
    pub fn set_geometry(&mut self, g: Arc<TextGeometry>) {
        self.geometry = Some(g);
    }
    pub fn geometry(&self) -> Option<&Arc<TextGeometry>> {
        self.geometry.as_ref()
    }
    /// Session open: new session id; delta batches from here on belong to it.
    pub fn begin_session(&mut self, sid: u64) {
        self.sid = sid;
        self.pending.clear();
        self.acks.clear();
        self.batch_from = self.rev;
        self.log.clear();
        self.log_tail = self.rev;
        self.pending_rewrite = None;
    }
    /// Session close: the composition is committed first (like browser blur) and pending rewrites are cleared; returns the last delta batch.
    pub fn end_session(&mut self) -> DeltaBatch {
        self.unmark();
        self.pending_rewrite = None;
        let b = self.take_batch();
        self.sid = 0;
        b
    }

    // ───────── Internal ─────────

    fn units(&self) -> Vec<u16> {
        self.text.to_vec()
    }
    /// UIKit checks bounds in UTF-16, then moves by whole extended grapheme clusters.
    pub(crate) fn offset_graphemes(&self, pos: u32, distance: i64) -> Option<u32> {
        let target = i64::from(pos).checked_add(distance)?;
        if !(0..=i64::from(self.len())).contains(&target) { return None; }
        if distance == 0 { return Some(pos); }
        let stops = seg::grapheme_boundaries(&self.units());
        let i = if distance < 0 {
            stops.partition_point(|&p| p < pos).saturating_sub(distance.unsigned_abs() as usize)
        } else {
            stops.partition_point(|&p| p <= pos).saturating_add(distance as usize - 1)
        };
        Some(stops.get(i).copied().unwrap_or(self.len()))
    }

    /// Capture platform-visible changes in the same borrow as the edit, before the batch is flushed.
    pub(crate) fn observe<T>(&mut self, f: impl FnOnce(&mut Self) -> T) -> EditChange<T> {
        let before = self.marked_range();
        let rev = self.rev();
        let result = f(self);
        let after = self.marked_range();
        EditChange { result, revised: rev != self.rev(), range_changed: before != after, composing_changed: before.is_some() != after.is_some() }
    }

    fn clamp(&self, p: u32) -> u32 {
        p.min(self.text.len())
    }
    fn clamp_range(&self, r: Range<u32>) -> Range<u32> {
        let s = self.clamp(r.start.min(r.end));
        let e = self.clamp(r.end.max(r.start));
        s..e
    }
    // DOM Selection stores UTF-16 offsets, even inside a surrogate pair.
    // Keep them through rewrites. Only user actions and geometry need boundaries.
    fn selection_for(&self, anchor: u32, focus: u32, affinity: Affinity, origin: Origin) -> Selection {
        if self.rich_surface && origin == Origin::Program {
            Selection { anchor: self.clamp(anchor), focus: self.clamp(focus), affinity }
        } else {
            self.aligned_sel(anchor, focus, affinity)
        }
    }
    fn surface_position(&self, pos: u32, bias: Bias) -> u32 {
        let pos = self.clamp(pos);
        if !self.rich_surface || pos == 0 || pos == self.len() {
            return pos;
        }
        let (start, end) = seg::window(self.len() as usize, pos as usize, |i| self.text.get(i as u32).unwrap());
        let start = start as u32;
        start + seg::align(&self.text.slice(start..end as u32), pos - start, bias)
    }
    pub(crate) fn insertion_range(&self) -> Range<u32> {
        if !self.rich_surface {
            return self.sel.range();
        }
        let start = self.surface_position(self.sel.start(), Bias::Backward);
        let end = if self.sel.is_collapsed() { start } else { self.surface_position(self.sel.end(), Bias::Forward) };
        start..end
    }
    /// Clamp, then align to grapheme boundaries (selection ends align outward, a caret aligns to the nearest).
    fn aligned_sel(&self, anchor: u32, focus: u32, affinity: Affinity) -> Selection {
        let r = Self::align_range_in(&self.units(), anchor.min(focus)..anchor.max(focus));
        if anchor <= focus {
            Selection { anchor: r.start, focus: r.end, affinity }
        } else {
            Selection { anchor: r.end, focus: r.start, affinity }
        }
    }
    fn aligned_range(&self, r: Range<u32>) -> Range<u32> {
        Self::align_range_in(&self.units(), self.clamp_range(r))
    }
    /// Clamp a UTF-16 range and widen it only as far as not to cut a surrogate pair.
    fn whole_pairs(&self, r: Range<u32>) -> Range<u32> {
        let mut r = self.clamp_range(r);
        let splits = |p: u32| {
            p > 0 && matches!(self.text.get(p - 1), Some(0xd800..=0xdbff)) && matches!(self.text.get(p), Some(0xdc00..=0xdfff))
        };
        if splits(r.end) {
            if r.is_empty() {
                r.end -= 1;
                r.start -= 1;
            } else {
                r.end += 1;
            }
        }
        if splits(r.start) {
            r.start -= 1;
        }
        r
    }
    /// Clamp a UTF-16 range and expand non-empty spans to whole graphemes.
    pub fn align_range_in(t: &[u16], r: Range<u32>) -> Range<u32> {
        let start = r.start.min(t.len() as u32);
        let end = r.end.min(t.len() as u32);
        if start >= end {
            let p = seg::align(t, start, Bias::Nearest);
            return p..p;
        }
        seg::align(t, start, Bias::Backward)..seg::align(t, end, Bias::Forward)
    }

    /// A UIKit position survives selection-only changes.
    pub fn text_revision(&self) -> u64 {
        self.text_rev
    }

    fn push_op(&mut self, op: Op) {
        if op.changes_text() {
            self.text_rev = op.rev;
        }
        self.log.push_back(op.clone());
        while self.log.len() > LOG_CAP {
            let old = self.log.pop_front().unwrap();
            self.log_tail = old.rev;
        }
        self.pending.push(op);
    }

    /// Applies one text modification and logs it (no filtering, no undo stack).
    fn commit(&mut self, range: Range<u32>, inserted: &[u16], origin: Origin, input_type: InputType, sel_after: Selection, comp: u32) -> u64 {
        self.text.replace(range.clone(), inserted);
        self.record(range, inserted.into(), origin, input_type, sel_after, comp);
        self.rev
    }

    fn record(&mut self, range: Range<u32>, inserted: Box<[u16]>, origin: Origin, input_type: InputType, sel_after: Selection, comp: u32) {
        self.sel = sel_after;
        self.rev += 1;
        self.push_op(Op { rev: self.rev, range, inserted, origin, input_type, sel_after, marked_after: self.marked_range(), comp });
    }

    /// Operation that only changes selection / composition state (no rev when the selection is unchanged and there is no composition phase).
    fn select_op(&mut self, sel: Selection, origin: Origin, comp: u32) -> bool {
        if sel == self.sel && comp == 0 {
            return false;
        }
        self.record(0..0, Box::new([]), origin, InputType::None, sel, comp);
        if comp == 0 {
            self.undo.break_group();
            self.goal_x = None;
        }
        true
    }

    fn user_edit_allowed(&self, origin: Origin) -> bool {
        !self.config.read_only || matches!(origin, Origin::Program)
    }

    /// User edit: filter, apply, push to the undo stack. Returns whether the text changed.
    fn user_edit(&mut self, range: Range<u32>, inserted: &[u16], origin: Origin, input_type: InputType, kind: EditKind, backward: bool) -> bool {
        if !self.user_edit_allowed(origin) {
            return false;
        }
        let range = self.clamp_range(range);
        let marked_len = self.marked.as_ref().map_or(0, |m| m.range.len() as u32);
        let Some(edit) = self.filters.apply_lazy(self.len(), || self.units(), range, inserted, marked_len, backward, &mut []) else {
            // Filtered out entirely: no text operation
            return false;
        };
        self.commit_filtered(edit, origin, input_type, kind);
        true
    }

    fn commit_filtered(&mut self, edit: crate::filter::Edit, origin: Origin, input_type: InputType, kind: EditKind) {
        let before = self.sel;
        let removed = (!self.rich_surface).then(|| self.text.slice(edit.range.clone()));
        let at = edit.range.start;
        self.goal_x = None;
        self.text.replace(edit.range.clone(), &edit.text);
        let caret_pos = if self.rich_surface && origin == Origin::Program {
            self.clamp(edit.caret)
        } else {
            seg::align(&self.units(), edit.caret, Bias::Forward)
        };
        let caret = Selection::caret(caret_pos);
        self.record(edit.range, edit.text.clone().into(), origin, input_type, caret, 0);
        let rev = self.rev;
        if let Some(removed) = removed {
            self.undo.record(UndoEdit { at, removed, inserted: edit.text }, kind, before, caret, rev, self.now);
        }
        self.after_composition_check();
    }

    fn after_composition_check(&mut self) {
        if self.marked.is_none() {
            if let Some(r) = self.pending_rewrite.take() {
                let status = self.apply_rewrite_inner(r.clone());
                self.acks.push(RewriteAck { base_rev: r.base_rev, status });
            }
        }
    }

    /// Commits a composition: replaces `range` with `committed` (filtered), ends composing and pushes one undo entry. The filter looks at the text
    /// from before the composition: if none of the committed text is accepted, the composition is void and the replaced text and selection return.
    fn commit_composition(&mut self, m: Marked, range: Range<u32>, committed: &[u16], origin: Origin) {
        let t = self.units();
        let input_type = if origin == Origin::Ime { InputType::InsertCompositionText } else { InputType::InsertText };
        // A field can become static during composition. Selection may still
        // end the marked range, but must never filter away its visible text.
        if !self.user_edit_allowed(origin) {
            self.select_op(self.sel, origin, COMP_END);
        } else {
            let len = t.len() as u32;
            // The TIP may have changed more than the range that it commits. Then there is no such text from before.
            let (base, over) = if range.start <= m.prefix && len - range.end <= m.suffix {
                (&m.before, range.start..m.before.len() as u32 - (len - range.end))
            } else {
                (&t, range.clone())
            };
            let (range, text, sel) = match self.filters.apply_outcome(base, over.clone(), committed, 0, false) {
                FilterOutcome::Changed(edit) if edit.range == over => (range, edit.text, Selection::caret(edit.caret)),
                FilterOutcome::Changed(edit) => {
                    let mut next = base[..edit.range.start as usize].to_vec();
                    next.extend_from_slice(&edit.text);
                    next.extend_from_slice(&base[edit.range.end as usize..]);
                    let (range, text) = min_diff(&t, &next);
                    (range, text, Selection::caret(edit.caret))
                }
                FilterOutcome::Unchanged(caret) => {
                    let (range, text) = min_diff(&t, base);
                    (range, text, Selection::caret(caret))
                }
                FilterOutcome::Rejected => {
                    let (range, text) = min_diff(&t, &m.before);
                    (range, text, m.original_sel)
                }
            };
            if range.is_empty() && text.is_empty() {
                self.select_op(sel, origin, COMP_END);
            } else {
                self.commit(range, &text, origin, input_type, sel, COMP_END);
            }
        }
        self.close_composition(&m);
        self.goal_x = None;
        self.after_composition_check();
    }

    /// What a composition did is one undo step; a rich surface's history is the editor's.
    fn close_composition(&mut self, m: &Marked) {
        if !self.rich_surface {
            let after = self.units();
            let (r, ins) = min_diff(&m.before, &after);
            if !r.is_empty() || !ins.is_empty() {
                let removed = m.before[r.start as usize..r.end as usize].to_vec();
                self.undo.record(UndoEdit { at: r.start, removed, inserted: ins }, EditKind::Standalone, m.original_sel, self.sel, self.rev, self.now);
            }
        }
        self.undo.answers(m.rev, self.rev);
    }

    // ───────── Composition ─────────

    /// Both Apple APIs report a selection relative to the incoming preedit.
    /// AppKit rejects clauses outside it, UIKit aligns them to the marked range.
    pub(crate) fn platform_preedit(&mut self, text: &[u16], (loc, len): (u64, u64), replacement: Option<Range<u32>>,
        clauses: &[(u32, u32, ClauseStyle)], clause_limit: u32) {
        let hide_caret = loc >= crate::surface::NS_NOT_FOUND && len == 0;
        let bound = text.len() as u64;
        let selection = loc.min(bound) as u32..loc.saturating_add(len).min(bound) as u32;
        self.set_marked(text, selection, replacement);
        if hide_caret {
            if let Some(m) = &mut self.marked {
                m.hide_caret = true;
            }
        }
        let styles: Vec<_> = clauses.iter().filter(|&&(a, b, _)| a < b && b <= clause_limit)
            .map(|&(a, b, style)| (a..b, style)).collect();
        if !styles.is_empty() {
            self.set_marked_clauses(styles);
        }
    }

    /// `setMarkedText`: replaces the composition with `text`; `sel_in_marked` is the selection inside it; `replacement` is a document range to
    /// replace (macOS press-and-hold accents, possibly without a composition). Empty text ends composing (like Chrome: compositionend with "").
    pub fn set_marked(&mut self, text: &[u16], sel_in_marked: Range<u32>, replacement: Option<Range<u32>>) {
        if self.config.read_only {
            return;
        }
        self.preedit(text, sel_in_marked, replacement, false);
    }

    /// TSF writes an ACP slice, including an empty slice during reconversion.
    /// Only EndComposition terminates this transaction.
    pub fn replace_preedit(&mut self, range: Range<u32>, text: &[u16]) {
        if !self.config.read_only {
            let n = text.len() as u32;
            self.preedit(text, n..n, Some(range), true);
        }
    }

    fn preedit(&mut self, text: &[u16], sel_in_marked: Range<u32>, replacement: Option<Range<u32>>, local: bool) {
        // A TIP's slice may replace one mark of a grapheme; only a surrogate pair stays whole.
        let align = |c: &Self, r| if local { c.whole_pairs(r) } else { c.aligned_range(r) };
        let mut replacement = replacement.map(|r| align(self, r));
        // The replacement range is outside the composition: commit the current one first, then start a new one on the replacement range
        if let (Some(m), Some(r)) = (&self.marked, &replacement) {
            if r.start < m.range.start || r.end > m.range.end {
                self.unmark();
                replacement = replacement.map(|r| align(self, r));
            }
        }
        let starting = self.marked.is_none();
        let range = match (&self.marked, replacement) {
            (_, Some(r)) => r,
            (Some(m), None) => m.range.clone(),
            (None, None) => self.insertion_range(),
        };
        if starting && text.is_empty() && (!local || range.is_empty()) {
            return;
        }
        // An empty full update cancels. TSF slice edits stay live until EndComposition.
        if text.is_empty() && !local && self.marked.as_ref().is_some_and(|m| range == m.range) {
            return self.discard_marked();
        }
        self.put_preedit(text, sel_in_marked, range);
    }

    /// Starts a composition that replaces `own` and, elsewhere behind it, `apart`. The word goes to `own`.
    pub(crate) fn open_preedit(&mut self, own: Range<u32>, apart: &[Range<u32>]) {
        let len = self.len();
        self.put_preedit(&[], 0..0, own);
        for r in apart {
            let gone = len - self.len();
            let range = r.start - gone..r.end - gone;
            let behind = self.len() - range.end;
            let text = self.text.slice(range.clone());
            let Some(m) = &mut self.marked else { return };
            m.suffix = behind;
            m.apart.push((behind, text));
            self.commit(range, &[], Origin::Ime, InputType::InsertCompositionText, self.sel, COMP_UPDATE | COMP_APART);
        }
    }

    fn put_preedit(&mut self, text: &[u16], sel_in_marked: Range<u32>, range: Range<u32>) {
        let starting = self.marked.is_none();
        let mut m = match self.composition(CompositionPolicy::ReplaceMarked) {
            Some(m) => m,
            None => Marked {
                range: range.clone(),
                sel: 0..0,
                clauses: vec![],
                hide_caret: false,
                prefix: range.start,
                suffix: self.len() - range.end,
                after: self.len() - range.end,
                apart: vec![],
                original_sel: self.sel,
                rev: self.rev,
                before: self.units(),
            },
        };
        let len = text.len() as u32;
        let Range { start: s, end: e } = Self::align_range_in(text, sel_in_marked);
        m.range.end = m.range.end - (range.end - range.start) + len;
        let offset = range.start - m.range.start;
        m.sel = offset + s..offset + e;
        let len = m.range.len() as u32;
        // Without platform attributes the entire preedit is the active clause.
        m.clauses = vec![(0..len, ClauseStyle::TargetConverted)];
        m.hide_caret = false;
        self.clauses_dirty = false;
        self.marked = Some(m);
        let sel = Selection::new(range.start + s, range.start + e);
        let comp = if starting { COMP_START | COMP_UPDATE } else { COMP_UPDATE };
        self.commit(range, text, Origin::Ime, InputType::InsertCompositionText, sel, comp);
    }

    /// Composition style clauses from the platform (macOS `NSMarkedClauseSegment`, Android underline spans): relative to the composition start, style given by `ClauseStyle`.
    pub fn set_marked_clauses(&mut self, clauses: Vec<(Range<u32>, ClauseStyle)>) {
        if self.config.read_only {
            return;
        }
        if let Some(m) = &mut self.marked {
            let text = self.text.slice(m.range.clone());
            let next: Vec<_> = clauses.into_iter().map(|(r, c)| (Self::align_range_in(&text, r), c)).collect();
            if m.clauses != next {
                m.clauses = next;
                self.clauses_dirty = true;
            }
        }
    }

    /// Consume the transaction only for terminal operations. Replacements
    /// take ownership of its undo baseline.
    fn composition(&mut self, policy: CompositionPolicy) -> Option<Marked> {
        match policy {
            CompositionPolicy::Preserve => return None,
            CompositionPolicy::ReplaceMarked => return self.marked.take(),
            CompositionPolicy::Commit => {
                let m = self.marked.take()?;
                self.clauses_dirty = false;
                let range = m.range.clone();
                let committed = self.text.slice(range.clone());
                self.commit_composition(m, range, &committed, Origin::Ime);
            }
            CompositionPolicy::Cancel => {
                let m = self.marked.take()?;
                self.clauses_dirty = false;
                for (behind, text) in m.apart.iter().rev() {
                    let at = self.len() - behind;
                    self.commit(at..at, text, Origin::Ime, InputType::InsertCompositionText, self.sel, COMP_UPDATE | COMP_APART);
                }
                // Only the place of the word: the same letters next to it belong to another leaf.
                let (start, after) = (m.prefix as usize, m.after as usize);
                let shown = self.text.slice(m.prefix..self.len() - m.after);
                let (range, original) = min_diff(&shown, &m.before[start..m.before.len() - after]);
                let range = m.prefix + range.start..m.prefix + range.end;
                self.text.replace(range.clone(), &original);
                let restored_sel = self.selection_for(m.original_sel.anchor, m.original_sel.focus, m.original_sel.affinity, Origin::Ime);
                self.record(range, original.into(), Origin::Ime, InputType::InsertCompositionText, restored_sel, COMP_UPDATE | COMP_END);
                self.undo.answers(m.rev, self.rev);
                self.goal_x = None;
                self.after_composition_check();
            }
        }
        None
    }

    pub fn unmark(&mut self) {
        self.composition(CompositionPolicy::Commit);
    }

    /// Ends the composition with its text as it is, unfiltered.
    pub(crate) fn end_mark(&mut self) {
        let m = self.marked.take();
        self.clauses_dirty = false;
        self.select_op(self.sel, Origin::Ime, COMP_END);
        if let Some(m) = m {
            self.close_composition(&m);
        }
    }

    /// Android `finishComposingText`: ends composing without moving text or selection (`unmark` puts the caret at the end of the composition).
    pub fn finish_composing(&mut self) {
        let sel = self.sel;
        self.unmark();
        if self.sel != sel {
            self.set_selection(sel.anchor, sel.focus, sel.affinity, Origin::Ime);
        }
    }
    /// The composition marks pre-existing text (`mark_existing`) that the input method has not changed yet.
    pub fn marks_existing(&self) -> bool {
        self.marked.as_ref().is_some_and(|m| !m.range.is_empty() && self.text.slice(0..self.len()) == m.before)
    }

    pub fn discard_marked(&mut self) {
        if self.config.read_only {
            return;
        }
        self.composition(CompositionPolicy::Cancel);
    }

    /// The TIP may move its marked extent without changing any document text.
    pub fn resize_preedit(&mut self, range: Range<u32>) {
        let r = self.aligned_range(range);
        let suffix = self.len() - r.end;
        let Some(m) = self.marked.as_mut() else {
            return self.mark_existing(r);
        };
        if r == m.range { return; }
        m.prefix = m.prefix.min(r.start);
        m.after = m.after.min(suffix + m.apart.iter().map(|(_, text)| text.len() as u32).sum::<u32>());
        m.suffix = m.suffix.min(suffix);
        m.range = r.clone();
        m.sel = self.sel.start().clamp(r.start, r.end) - r.start..self.sel.end().clamp(r.start, r.end) - r.start;
        m.clauses = vec![(0..r.len() as u32, ClauseStyle::TargetConverted)];
        self.select_op(self.sel, Origin::Ime, COMP_UPDATE);
    }

    /// Android `setComposingRegion`: marks existing text as the composition (text unchanged).
    pub fn mark_existing(&mut self, range: Range<u32>) {
        if self.config.read_only {
            return;
        }
        // Marking moves no caret, wherever the last marked word was.
        self.finish_composing();
        let r = self.aligned_range(range);
        if r.is_empty() {
            return;
        }
        let rel = self.sel.start().clamp(r.start, r.end) - r.start..self.sel.end().clamp(r.start, r.end) - r.start;
        self.marked = Some(Marked {
            range: r.clone(),
            sel: rel,
            clauses: vec![(0..r.len() as u32, ClauseStyle::TargetConverted)],
            hide_caret: false,
            prefix: r.start,
            suffix: self.len() - r.end,
            after: self.len() - r.end,
            apart: vec![],
            original_sel: self.sel,
            rev: self.rev,
            before: self.units(),
        });
        self.select_op(self.sel, Origin::Ime, COMP_START);
    }

    /// Android `deleteSurroundingText(before, after)`: deletes `before` code units before the selection and `after` behind it; the selection and its direction stay, and the ranges align outward to grapheme clusters (emoji and surrogate pairs are not split).
    pub fn delete_surrounding(&mut self, before: u32, after: u32) {
        if self.config.read_only {
            return;
        }
        self.unmark();
        let (before, after) = self.surrounding(before, after);
        for (range, input_type, backward) in
            [(after, InputType::DeleteContentForward, false), (before, InputType::DeleteContentBackward, true)]
        {
            if range.is_empty() { continue; }
            let mut sel = self.sel;
            let mut ends = [sel.anchor, sel.focus];
            let Some(edit) = self.filters.apply_lazy(self.len(), || self.units(), range, &[], 0, backward, &mut ends) else { continue };
            self.commit_filtered(edit, Origin::Ime, input_type, EditKind::delete(backward));
            if sel.is_collapsed() { continue; }
            // The edit left a caret. The selection is not what was deleted: a commit that follows replaces it.
            [sel.anchor, sel.focus] = ends;
            self.select_op(sel, Origin::Ime, 0);
        }
    }
    /// The text of that many units before and after the selection, up to whole graphemes.
    pub(crate) fn surrounding(&self, before: u32, after: u32) -> (Range<u32>, Range<u32>) {
        let t = self.units();
        let (s, e) = (self.sel.start(), self.sel.end());
        (seg::align(&t, s.saturating_sub(before), Bias::Backward)..s,
            e..seg::align(&t, e.saturating_add(after).min(t.len() as u32), Bias::Forward))
    }

    // ───────── Insert and replace ─────────

    /// `insertText`: with a composition, replaces the whole composition (commit, Flutter #59541); `replacement` serves macOS press-and-hold accents, the emoji panel and iOS autocorrect.
    pub fn insert(&mut self, text: &[u16], replacement: Option<Range<u32>>, origin: Origin) {
        if !self.user_edit_allowed(origin) {
            return;
        }
        if let Some(m) = self.composition(CompositionPolicy::ReplaceMarked) {
            let range = replacement.map(|r| self.aligned_range(r)).unwrap_or_else(|| m.range.clone());
            self.commit_composition(m, range, text, origin);
            return;
        }
        let (range, input_type) = match replacement {
            None if origin == Origin::Ime && text.is_empty() => return,
            Some(r) => (self.aligned_range(r), InputType::InsertReplacementText),
            None => {
                let it = if text == [10] && self.config.multiline { InputType::InsertLineBreak } else { InputType::InsertText };
                (self.insertion_range(), it)
            }
        };
        // Typing: a key or an input method, at the selection. TSF names that range, so its replacement is typing too.
        let typed = matches!(origin, Origin::Key | Origin::Ime) && input_type != InputType::InsertLineBreak && range == self.sel.range();
        let kind = if typed { EditKind::Insert } else { EditKind::Standalone };
        self.user_edit(range, text, origin, input_type, kind, false);
    }

    /// Generic replacement (autofill, accessibility, drag and drop).
    pub fn replace(&mut self, range: Range<u32>, text: &[u16], origin: Origin) {
        if !self.user_edit_allowed(origin) {
            return;
        }
        self.unmark();
        let range = self.aligned_range(range);
        let input_type = match origin {
            Origin::Drop => InputType::InsertFromDrop,
            Origin::Paste => InputType::InsertFromPaste,
            _ => InputType::InsertReplacementText,
        };
        self.user_edit(range, text, origin, input_type, EditKind::Standalone, false);
    }

    /// iOS `setText:` (one-time code autofill, Flutter #176872): replaces the whole text.
    pub fn set_text(&mut self, text: &[u16], origin: Origin) {
        if !self.user_edit_allowed(origin) {
            return;
        }
        self.unmark();
        let t = self.units();
        let (r, ins) = min_diff(&t, text);
        if r.is_empty() && ins.is_empty() {
            return;
        }
        self.user_edit(r, &ins, origin, InputType::InsertReplacementText, EditKind::Standalone, false);
    }

    /// Programmatic value change (called directly on T1 without a session): no filtering, no events, clears the undo stack.
    pub fn set_value(&mut self, text: &[u16]) {
        self.unmark();
        let t = self.units();
        let (r, ins) = min_diff(&t, text);
        self.undo.clear();
        if r.is_empty() && ins.is_empty() {
            return;
        }
        // The caret goes to the end after a programmatic set (like assigning input.value in a browser)
        let end = text.len() as u32;
        self.commit(r, &ins, Origin::Program, InputType::InsertReplacementText, Selection::caret(end), 0);
    }

    // ───────── Delete ─────────

    pub fn delete(&mut self, dir: Direction, gran: Granularity, origin: Origin) {
        if !self.user_edit_allowed(origin) {
            return;
        }
        let backward = matches!(dir, Direction::Backward | Direction::Up);
        let t = self.units();
        if let Some(m) = self.marked.clone() {
            // Delete while composing (soft keyboard backspace on iOS): delete inside the composition and keep composing; end it when empty
            let caret = self.sel.focus.clamp(m.range.start, m.range.end);
            let (a, b) = if !self.sel.is_collapsed() {
                (self.sel.start().max(m.range.start), self.sel.end().min(m.range.end))
            } else if backward {
                (seg::prev_grapheme(&t, caret).max(m.range.start), caret)
            } else {
                (caret, seg::next_grapheme(&t, caret).min(m.range.end))
            };
            if a >= b {
                return;
            }
            let len = m.range.len() as u32 - (b - a);
            if len == 0 {
                self.marked = None;
                self.commit_composition(m, a..b, &[], Origin::Ime);
            } else {
                let mut m = m;
                m.range = m.range.start..m.range.start + len;
                m.sel = (a - m.range.start)..(a - m.range.start);
                m.clauses = vec![(0..len, ClauseStyle::TargetConverted)];
                self.marked = Some(m);
                self.commit(a..b, &[], Origin::Ime, InputType::InsertCompositionText, Selection::caret(a), COMP_UPDATE);
            }
            return;
        }
        let (range, it) = self.deletion(&t, backward, gran, false);
        self.delete_span(range, it, gran, backward, origin);
    }

    pub(crate) fn deletion(&self, t: &[u16], backward: bool, gran: Granularity, whole_cluster: bool) -> (Range<u32>, InputType) {
        if !self.sel.is_collapsed() {
            (self.sel.range(), if backward { InputType::DeleteContentBackward } else { InputType::DeleteContentForward })
        } else {
            let p = self.sel.focus;
            match gran {
                Granularity::Character => {
                    if backward {
                        ((if whole_cluster { seg::prev_grapheme(t, p) } else { seg::backspace_start(t, p) })..p, InputType::DeleteContentBackward)
                    } else {
                        (p..seg::next_grapheme(t, p), InputType::DeleteContentForward)
                    }
                }
                Granularity::Word => {
                    if backward {
                        (seg::prev_word_start(t, p)..p, InputType::DeleteWordBackward)
                    } else {
                        (p..seg::next_word_end(t, p), InputType::DeleteWordForward)
                    }
                }
                Granularity::SoftLine => {
                    let r = self.soft_line(p);
                    let end = self.visual_line_end(p);
                    if backward {
                        (r.start..p, InputType::DeleteSoftLineBackward)
                    } else {
                        (p..end.max(p), InputType::DeleteSoftLineForward)
                    }
                }
                Granularity::HardLine | Granularity::Page => {
                    let (s, e) = seg::hard_line(t, p);
                    let mut r = if backward { s..p } else { p..e };
                    // At a line start / end, delete the newline itself (like Emacs Ctrl+K)
                    if r.is_empty() {
                        r = if backward { seg::prev_grapheme(t, p)..p } else { p..seg::next_grapheme(t, p) };
                    }
                    (r, if backward { InputType::DeleteHardLineBackward } else { InputType::DeleteHardLineForward })
                }
                Granularity::Document => (if backward { 0..p } else { p..t.len() as u32 }, if backward { InputType::DeleteHardLineBackward } else { InputType::DeleteHardLineForward }),
            }
        }
    }

    pub(crate) fn delete_span(&mut self, range: Range<u32>, it: InputType, gran: Granularity, backward: bool, origin: Origin) {
        if range.is_empty() {
            return;
        }
        let removed = self.text.slice(range.clone());
        let kind = if gran != Granularity::Character { EditKind::Standalone } else { EditKind::delete(backward) };
        if self.user_edit(range, &[], origin, it, kind, backward) && matches!(gran, Granularity::HardLine) && !backward {
            // Ctrl+K goes into the yank buffer
            self.yank = removed;
        }
    }

    // ───────── Selection and movement ─────────

    /// Sets the selection (pointer, program, accessibility). While composing, a selection outside the composition commits it first (like clicking elsewhere on macOS).
    pub fn set_selection(&mut self, anchor: u32, focus: u32, affinity: Affinity, origin: Origin) {
        let sel = self.selection_for(anchor, focus, affinity, origin);
        if let Some(m) = &self.marked {
            let policy = if sel.start() < m.range.start || sel.end() > m.range.end {
                CompositionPolicy::Commit
            } else {
                CompositionPolicy::Preserve
            };
            self.composition(policy);
            if policy == CompositionPolicy::Commit {
                let sel = self.selection_for(anchor, focus, affinity, origin);
                self.select_op(sel, origin, 0);
                return;
            } else {
                if let Some(m) = &mut self.marked {
                    let start = m.range.start;
                    m.sel = sel.start() - start..sel.end() - start;
                }
                self.select_op(sel, origin, COMP_UPDATE);
                return;
            }
        }
        self.select_op(sel, origin, 0);
    }

    pub fn select_all(&mut self) {
        self.unmark();
        let len = self.len();
        self.select_op(Selection::new(0, len), Origin::Key, 0);
    }

    /// Double-click word selection.
    pub fn select_word_at(&mut self, pos: u32, origin: Origin) {
        let t = self.units();
        let (a, b) = seg::word_at(&t, self.clamp(pos));
        self.set_selection(a, b, Affinity::Downstream, origin);
    }

    // The layout stamp can include selection changes since the last text mutation.
    pub(crate) fn forget_column(&mut self) {
        self.goal_x = None;
    }
    pub(crate) fn current_geometry(&self) -> Option<&TextGeometry> {
        self.geometry.as_deref().filter(|g| g.text_rev >= self.text_rev)
    }

    fn soft_line(&self, p: u32) -> Range<u32> {
        if let Some(g) = self.current_geometry() {
            return g.line_range(p, self.sel.affinity);
        }
        let (s, e) = seg::hard_line(&self.units(), p);
        s..e
    }
    fn visual_line_end(&self, p: u32) -> u32 {
        self.current_geometry().map_or_else(|| seg::hard_line(&self.units(), p).1, |g| g.line_visual_end(p, self.sel.affinity))
    }

    pub fn rtl_at(&self, pos: u32) -> bool {
        crate::geometry::Dir::at(&self.units(), pos) == crate::geometry::Dir::Rtl
    }

    /// Arrow keys (`move`): left/right by grapheme / word, up/down by geometry (sticky column), Home / End by line or document.
    pub fn move_caret(&mut self, dir: Direction, gran: Granularity, extend: bool) {
        self.unmark();
        let t = self.units();
        let len = t.len() as u32;
        let s = self.sel;
        // Up and down leave a selection from its start and its end, not from where it was drawn to.
        let from = match dir {
            Direction::Up if !extend => s.start(),
            Direction::Down if !extend => s.end(),
            _ => s.focus,
        };
        let mut affinity = Affinity::Downstream;
        let mut keep_goal = false;
        let target = match (dir, gran) {
            (Direction::Backward, Granularity::Character) if !extend && !s.is_collapsed() => s.start(),
            (Direction::Forward, Granularity::Character) if !extend && !s.is_collapsed() => s.end(),
            (Direction::Backward, Granularity::Character) => seg::prev_grapheme(&t, from),
            (Direction::Forward, Granularity::Character) => seg::next_grapheme(&t, from),
            (Direction::Backward, Granularity::Word) => seg::prev_word_start(&t, from),
            (Direction::Forward, Granularity::Word) => seg::next_word_end(&t, from),
            (Direction::Backward, Granularity::SoftLine) => self.soft_line(from).start,
            (Direction::Forward, Granularity::SoftLine) => {
                let e = self.visual_line_end(from);
                let r = self.soft_line(from);
                if e == r.end && r.end < seg::hard_line(&t, from).1 {
                    affinity = Affinity::Upstream;
                }
                e
            }
            (Direction::Backward, Granularity::HardLine) => {
                let (a, _) = seg::hard_line(&t, from);
                if a == from && a > 0 {
                    seg::hard_line(&t, seg::prev_grapheme(&t, a)).0
                } else {
                    a
                }
            }
            (Direction::Forward, Granularity::HardLine) => {
                let (_, b) = seg::hard_line(&t, from);
                if b == from && b < len {
                    seg::hard_line(&t, seg::next_grapheme(&t, b)).1
                } else {
                    b
                }
            }
            (Direction::Backward, Granularity::Document) | (Direction::Up, Granularity::Document) => 0,
            (Direction::Forward, Granularity::Document) | (Direction::Down, Granularity::Document) => len,
            (Direction::Up | Direction::Down, g) => {
                let lines = if g == Granularity::Page { 10 } else { 1 } * if dir == Direction::Up { -1 } else { 1 };
                match self.current_geometry() {
                    Some(geo) if self.config.multiline => {
                        let from = if self.rich_surface { seg::align(&t, from, Bias::Backward) } else { from };
                        let (p, aff, gx) = geo.vertical(from, s.affinity, self.goal_x, lines);
                        self.goal_x = Some(gx);
                        keep_goal = true;
                        affinity = aff;
                        p
                    }
                    _ if !self.config.multiline => {
                        if dir == Direction::Up {
                            0
                        } else {
                            len
                        }
                    }
                    _ => {
                        // No geometry: move by hard line and code unit column
                        let (ls, _) = seg::hard_line(&t, from);
                        let col = from - ls;
                        if dir == Direction::Up {
                            if ls == 0 {
                                0
                            } else {
                                let (ps, pe) = seg::hard_line(&t, seg::prev_grapheme(&t, ls));
                                seg::align(&t, (ps + col).min(pe), Bias::Backward)
                            }
                        } else {
                            let (_, le) = seg::hard_line(&t, from);
                            if le >= len {
                                len
                            } else {
                                let (ns, ne) = seg::hard_line(&t, seg::next_grapheme(&t, le));
                                seg::align(&t, (ns + col).min(ne), Bias::Backward)
                            }
                        }
                    }
                }
            }
            (Direction::Backward, Granularity::Page) => 0,
            (Direction::Forward, Granularity::Page) => len,
        };
        let target = if self.rich_surface {
            let bias = match dir {
                Direction::Backward => Bias::Backward,
                Direction::Forward => Bias::Forward,
                _ => Bias::Nearest,
            };
            seg::align(&t, target, bias)
        } else { target };
        let sel = if extend { Selection { anchor: s.anchor, focus: target, affinity } } else { Selection { anchor: target, focus: target, affinity } };
        let goal = self.goal_x;
        self.select_op(sel, Origin::Key, 0);
        if keep_goal {
            self.goal_x = goal;
        }
    }

    // ───────── Clipboard ─────────

    /// Text to copy (a password field cannot be copied, like browsers).
    pub fn copy_text(&self, range: Option<Range<u32>>) -> Vec<u16> {
        if self.config.secure {
            return vec![];
        }
        let r = range.unwrap_or_else(|| self.sel.range());
        let mut text = self.substring(r);
        if self.rich_surface {
            // Stands for an embedded node, which plain text cannot carry.
            text.retain(|&u| u != 0xfffc);
        }
        text
    }
    /// Cut: returns the removed text (the platform layer writes the clipboard).
    pub fn cut(&mut self) -> Vec<u16> {
        if self.config.secure || self.sel.is_collapsed() || self.config.read_only {
            return vec![];
        }
        let r = self.sel.range();
        if self.marked.is_some() {
            // Commit collapses the selection. If filtering or a pending rewrite changed the text, the old offsets cannot be used to cut.
            let before = self.units();
            self.unmark();
            if before != self.units() {
                return vec![];
            }
        }
        let removed = self.text.slice(r.clone());
        if self.user_edit(r, &[], Origin::Key, InputType::DeleteByCut, EditKind::Standalone, true) {
            removed
        } else {
            vec![]
        }
    }
    /// Paste (the platform layer reads the text at an entry point the system authorizes).
    pub fn paste(&mut self, text: &[u16]) {
        if self.config.read_only {
            return;
        }
        self.unmark();
        let r = self.sel.range();
        self.user_edit(r, text, Origin::Paste, InputType::InsertFromPaste, EditKind::Standalone, false);
    }
    /// Emacs Ctrl+Y: inserts the yank buffer.
    pub fn yank(&mut self) {
        if self.yank.is_empty() {
            return;
        }
        let y = self.yank.clone();
        self.unmark();
        let r = self.sel.range();
        self.user_edit(r, &y, Origin::Key, InputType::InsertFromYank, EditKind::Standalone, false);
    }
    /// Ctrl+T: swaps the grapheme clusters around the caret (at a line end, the two before it).
    pub fn transpose(&mut self) {
        if !self.sel.is_collapsed() || self.marked.is_some() {
            return;
        }
        let t = self.units();
        let len = t.len() as u32;
        let mut p = self.sel.focus;
        if p == 0 || !seg::is_grapheme_boundary(&t, p) {
            return;
        }
        if p == len {
            p = seg::prev_grapheme(&t, p);
        }
        let a = seg::prev_grapheme(&t, p);
        let b = seg::next_grapheme(&t, p);
        if a == p || p == b {
            return;
        }
        let mut swapped = t[p as usize..b as usize].to_vec();
        swapped.extend_from_slice(&t[a as usize..p as usize]);
        self.user_edit(a..b, &swapped, Origin::Key, InputType::InsertTranspose, EditKind::Standalone, false);
    }

    // ───────── Undo and redo ─────────

    /// Undo: while composing, only cancels the composition (like a macOS text field), without popping the undo stack.
    pub fn undo(&mut self) {
        if self.config.read_only {
            return;
        }
        if self.marked.is_some() {
            self.discard_marked();
            return;
        }
        if let Some(r) = self.undo.undo() {
            self.replay(r, Origin::Undo, InputType::HistoryUndo);
        }
    }
    pub fn redo(&mut self) {
        if self.config.read_only {
            return;
        }
        if self.marked.is_some() {
            return;
        }
        if let Some(r) = self.undo.redo() {
            self.replay(r, Origin::Redo, InputType::HistoryRedo);
        }
    }
    fn replay(&mut self, r: crate::undo::Replay, origin: Origin, it: InputType) {
        let from = self.rev;
        let n = r.edits.len();
        for (k, (range, text)) in r.edits.into_iter().enumerate() {
            let range = self.clamp_range(range);
            self.text.replace(range.clone(), &text);
            // The last one uses the selection recorded on the undo stack (clamped and aligned after applying)
            let sel = if k + 1 == n { self.aligned_sel(r.sel.anchor, r.sel.focus, r.sel.affinity) } else { Selection::caret(range.start + text.len() as u32) };
            self.record(range, text.into(), origin, it, sel, 0);
        }
        self.undo.answers(from, self.rev);
        self.goal_x = None;
    }

    // ───────── Sync ─────────

    /// The delta batch of this turn (Main calls it at the end of a runloop turn).
    pub fn take_batch(&mut self) -> DeltaBatch {
        let b = DeltaBatch {
            sid: self.sid,
            from_rev: self.batch_from,
            to_rev: self.rev,
            ops: std::mem::take(&mut self.pending),
            sel: self.sel,
            marked: self.marked_range(),
            acks: std::mem::take(&mut self.acks),
        };
        self.batch_from = self.rev;
        b
    }
    pub fn has_pending_batch(&self) -> bool {
        !self.pending.is_empty() || !self.acks.is_empty()
    }

    /// T1 confirms it has processed up to rev: truncate the log.
    pub fn ack(&mut self, rev: u64) {
        let rev = rev.min(self.rev);
        while self.log.front().is_some_and(|op| op.rev <= rev) {
            self.log.pop_front();
        }
        self.log_tail = self.log_tail.max(rev);
    }

    /// Applies a TS rewrite. The result is also recorded in the next batch's `acks` (except pending ones, which get a result after composing ends).
    pub fn apply_rewrite(&mut self, r: Rewrite) -> RewriteStatus {
        let status = self.apply_rewrite_inner(r.clone());
        if status != RewriteStatus::Pending {
            self.acks.push(RewriteAck { base_rev: r.base_rev, status });
        }
        status
    }

    fn apply_rewrite_inner(&mut self, r: Rewrite) -> RewriteStatus {
        if r.sid != self.sid {
            return RewriteStatus::Stale;
        }
        if r.base_rev < self.log_tail || r.base_rev > self.rev {
            return RewriteStatus::Resync;
        }
        let mut range = r.range.clone();
        let mut sel = r.sel;
        for op in self.log.iter().filter(|op| op.rev > r.base_rev) {
            match transform_range(&range, op) {
                Transformed::Ok(nr) => range = nr,
                Transformed::Conflict => return RewriteStatus::Dropped,
            }
            sel = sel.map(|s| transform_sel(s, op));
        }
        // T1 has seen everything before the rewrite's base rev: truncate the log
        let base = r.base_rev;
        // A program rewrite is located by minimal diff; it may replace a combining mark alone but must not split a surrogate pair.
        let range = self.whole_pairs(range);
        if self.marked.is_some() {
            // A TIP can shrink the displayed range while earlier replacements
            // still belong to the transaction. Protect both until it ends.
            let hits = self.touches_composition(&range);
            if hits {
                // A word that is only marked waits for nothing: the program writes over it as over any text.
                if !r.force && !self.marks_existing() {
                    self.pending_rewrite = Some(r);
                    return RewriteStatus::Pending;
                }
                // force: end composing first (text stays as is, unfiltered), then apply
                self.end_mark();
            }
        }
        let removed = (!self.rich_surface).then(|| self.text.slice(range.clone()));
        let probe = Op {
            rev: 0,
            range: range.clone(),
            inserted: r.text.clone().into(),
            origin: Origin::Program,
            input_type: InputType::InsertReplacementText,
            sel_after: self.sel,
            marked_after: None,
            comp: 0,
        };
        let mut new_sel = match sel {
            Some(s) => s,
            None => transform_sel(self.sel, &probe),
        };
        let mut at = range.start;
        // The composition is outside the rewritten range: shift its position
        let doc_len = self.len();
        if let Some(m) = &mut self.marked {
            // The saved pre-composition document uses the original length,
            // not the current marked length. Keep disjoint edits in that
            // document as well, so cancel/undo never undoes an unrelated edit.
            let before_mark = range.end <= m.prefix;
            let old_range = if before_mark {
                range.clone()
            } else {
                // Anchor the unchanged suffix at EOF even after resize_preedit.
                let Some(start) = (m.before.len() as u32).checked_sub(doc_len - range.start) else {
                    return RewriteStatus::Resync;
                };
                start..start + range.len() as u32
            };
            if old_range.end as usize > m.before.len() {
                return RewriteStatus::Resync;
            }
            let orig_end = m.before.len() as u32 - m.suffix;
            // The history is about the text from before the composition, and so is what a rewrite adds to it now.
            at = old_range.start;
            self.undo.answers(m.rev, self.rev);
            m.before.splice(old_range.start as usize..old_range.end as usize, r.text.iter().copied());
            let moved = |edge: &mut u32| *edge = *edge - range.len() as u32 + r.text.len() as u32;
            if before_mark {
                moved(&mut m.prefix);
            } else {
                moved(&mut m.suffix);
                moved(&mut m.after);
                m.apart.iter_mut().for_each(|(behind, _)| moved(behind));
            }
            let len = r.text.len() as u32;
            if before_mark {
                let old_probe = Op { range: old_range, ..probe.clone() };
                m.original_sel = transform_sel(m.original_sel, &old_probe);
                m.range = transform_pos(m.range.start, &range, len)..transform_pos(m.range.end, &range, len);
            } else {
                // Only endpoints strictly inside the suffix (> orig_end) move on suffix rewrites;
                // an insertion right at orig_end belongs to the suffix after the replaced span.
                let map_suffix = |p: u32| if p > orig_end { transform_pos(p, &old_range, len) } else { p };
                m.original_sel = Selection {
                    anchor: map_suffix(m.original_sel.anchor),
                    focus: map_suffix(m.original_sel.focus),
                    affinity: m.original_sel.affinity,
                };
                if sel.is_none() {
                    // An insertion exactly at the end belongs to the suffix.
                    new_sel = self.sel;
                }
            }
        }
        let rev = self.commit(range, &r.text, Origin::Program, InputType::InsertReplacementText, new_sel, 0);
        self.sel = self.selection_for(self.sel.anchor, self.sel.focus, self.sel.affinity, Origin::Program);
        if let Some(last) = self.log.back_mut() {
            last.sel_after = self.sel;
        }
        if let Some(last) = self.pending.last_mut() {
            last.sel_after = self.sel;
        }
        if let Some(removed) = removed {
            self.undo.record_rewrite(UndoEdit { at, removed, inserted: r.text }, base, self.sel, rev);
        }
        self.ack(base);
        RewriteStatus::Applied(rev)
    }

    /// TS sets the selection. A program request is dropped if the user changed the selection after baseRev (user wins); a pointer request is mapped through later edits, then applied.
    pub fn apply_set_sel(&mut self, s: SetSel) -> bool {
        // Older than the log: its positions cannot be brought up to date.
        if s.sid != self.sid || s.base_rev < self.log_tail {
            return false;
        }
        let after: Vec<&Op> = self.log.iter().filter(|op| op.rev > s.base_rev).collect();
        if s.origin == Origin::Program && after.iter().any(|op| op.origin != Origin::Program) {
            return false;
        }
        let mut sel = s.sel;
        for op in after {
            sel = transform_sel(sel, op);
        }
        self.set_selection(sel.anchor, sel.focus, sel.affinity, s.origin);
        true
    }

    // ───────── Geometry ─────────

    /// Maps a position in the current text back to the text the geometry was built from (when geometry lags): returns (old position, code units into newly inserted text).
    fn map_to_geometry(&self, pos: u32, g: &TextGeometry) -> (u32, u32) {
        if self.current_geometry().is_some() {
            return (pos.min(g.text_len()), 0);
        }
        let mut p = pos;
        let mut extra = 0;
        for op in self.log.iter().rev().filter(|op| op.rev > g.text_rev && op.changes_text()) {
            let a = op.range.start;
            let l = op.inserted.len() as u32;
            if p > a + l || (l == 0 && p > a) {
                p = p - l + op.range.len() as u32;
            } else if p > a {
                extra += p - a;
                p = a;
            }
        }
        (p.min(g.text_len()), extra)
    }

    /// Caret rect (field-local coordinates). When geometry is a frame behind, estimate: newly inserted text takes the line's average character width and does not wrap.
    pub fn caret_rect(&self, pos: u32) -> Option<Rect> {
        let g = self.geometry.as_ref()?;
        let (p, extra) = self.map_to_geometry(self.surface_position(pos, Bias::Backward), g);
        let mut r = g.caret_rect(p, self.sel.affinity);
        if extra > 0 {
            r.x += extra as f32 * g.avg_advance(p);
        }
        Some(r)
    }

    /// `firstRect` (field-local coordinates) and the actual range.
    pub fn first_rect(&self, range: Range<u32>) -> Option<(Rect, Range<u32>)> {
        let g = self.geometry.as_ref()?;
        let range = self.clamp_range(range);
        if self.rich_surface && range.is_empty() {
            return Some((self.caret_rect(range.start)?, range));
        }
        if self.current_geometry().is_some() {
            return Some(g.first_rect(range));
        }
        let start = self.caret_rect(range.start)?;
        let end = self.caret_rect(range.end)?;
        let w = if (end.y - start.y).abs() < 0.5 { (end.x - start.x).max(0.0) } else { 0.0 };
        Some((Rect::new(start.x, start.y, w, start.h), range))
    }

    /// Selection rects (field-local coordinates; when geometry matches the text version).
    pub fn selection_rects(&self, range: Range<u32>) -> Vec<SelRect> {
        self.current_geometry().map_or_else(Vec::new, |g| g.selection_rects(self.clamp_range(range)))
    }

    /// Hit testing (field-local coordinates).
    pub fn closest_position(&self, x: f32, y: f32) -> Option<(u32, Affinity)> {
        let g = self.geometry.as_ref()?;
        let (p, a) = g.closest_position(x, y);
        Some((self.surface_position(p, Bias::Nearest), a))
    }
}

#[cfg(test)]
mod editing_boundaries {
    use super::*;
    use crate::utf16;

    #[test]
    fn cut_commits_composition_before_deleting_selection() {
        let mut c = EditCore::default();
        c.set_value(&utf16("ab"));
        c.set_marked(&utf16("中文"), 0..1, None);
        c.take_batch();
        assert_eq!(c.cut(), utf16("中"));
        assert_eq!(c.marked_range(), None);
        assert_eq!(c.text(), utf16("ab文"));
        let ops = c.take_batch().ops;
        assert_eq!(ops[0].comp, COMP_END);
        assert_eq!(ops[1].input_type, InputType::DeleteByCut);
        c.undo();
        assert_eq!(c.text(), utf16("ab中文"));
        c.undo();
        assert_eq!(c.text(), utf16("ab"));
    }

    #[test]
    fn static_ios_snapshot_preserves_marked_text_and_allows_selection() {
        use crate::ios::{Traits, ViewKind};
        let mut main = crate::surface::MainEditState::new();
        let mut core = EditCore::default();
        core.set_value(&utf16("a"));
        let sid = main.platform.open(core);
        main.ios_open(sid, ViewKind::Editable, Traits::default());
        main.ios_set_marked_text(sid, &utf16("中文"), 2, 0, &[]);
        main.platform.core_mut(sid).unwrap().set_config(FieldConfig { read_only: true, ..Default::default() });
        let before = main.ios_snapshot(sid).unwrap();
        assert_eq!(before.kind, Some(ViewKind::Static));
        main.ios_delete_backward(sid);
        main.ios_replace(sid, 0, 1, &utf16("x"));
        main.ios_set_text(sid, &utf16("autofill"));
        assert_eq!(main.ios_snapshot(sid).unwrap().revision, before.revision);
        assert_eq!(main.platform.core(sid).unwrap().marked_range(), Some(1..3));
        main.ios_set_selected_range(sid, 0, 1, Affinity::Downstream);
        let core = main.platform.core(sid).unwrap();
        assert_eq!(core.text_string(), "a中文");
        assert_eq!(core.selection().range(), 0..1);
        assert!(!core.has_marked_text());
    }

    #[test]
    fn read_only_undo_preserves_composition_and_history() {
        let mut c = EditCore::default();
        c.paste(&utf16("a"));
        c.set_marked(&utf16("字"), 1..1, None);
        c.set_config(FieldConfig { read_only: true, ..Default::default() });
        c.take_batch();
        c.undo();
        assert_eq!(c.marked_range(), Some(1..2));
        assert!(!c.has_pending_batch());
        c.set_config(FieldConfig::default());
        c.undo();
        c.set_config(FieldConfig { read_only: true, ..Default::default() });
        c.undo();
        assert_eq!(c.text(), utf16("a"));
        assert_eq!(c.undo_depth(), (1, 0));
    }

    #[test]
    fn read_only_redo_keeps_the_entry_for_later() {
        let mut c = EditCore::default();
        c.paste(&utf16("a"));
        c.undo();
        c.set_config(FieldConfig { read_only: true, ..Default::default() });
        c.take_batch();
        c.redo();
        assert!(!c.has_pending_batch());
        assert_eq!(c.undo_depth(), (0, 1));
        c.set_config(FieldConfig::default());
        c.redo();
        assert_eq!(c.text(), utf16("a"));
    }

    #[test]
    fn collapsed_replacement_snaps_without_deleting_the_pair() {
        let mut c = EditCore::default();
        c.set_value(&utf16("a😀"));
        c.replace(2..2, &utf16("x"), Origin::Ime);
        assert_eq!(c.text(), utf16("ax😀"));
        c.undo();
        assert_eq!(c.text(), utf16("a😀"));
    }

    #[test]
    fn marked_selection_cannot_cut_half_a_pair() {
        let mut c = EditCore::default();
        c.set_marked(&utf16("😀a"), 1..2, None);
        assert_eq!(c.marked().unwrap().sel, 0..2);
        assert_eq!(c.cut(), utf16("😀"));
        assert_eq!(c.text(), utf16("a"));
    }

    #[test]
    fn rewrite_expands_partial_pair() {
        let mut c = EditCore::default();
        c.set_value(&utf16("a😀b"));
        c.apply_rewrite(Rewrite { sid: c.sid(), base_rev: c.rev(), range: 1..2, text: utf16("x"), sel: None, force: false });
        assert_eq!(c.text(), utf16("axb"));
    }

    #[test]
    fn mask_delta_contains_the_whole_pair() {
        let mut c = EditCore::default();
        c.set_value(&utf16("😀"));
        c.set_filters(FilterSet::new(vec![crate::filter::Filter::Mask(vec!['*'])]));
        c.take_batch();
        c.replace(0..2, &utf16("😁"), Origin::Ime);
        let op = &c.take_batch().ops[0];
        assert_eq!(op.range, 0..2);
        assert_eq!(&*op.inserted, utf16("😁"));
    }

    /// Text deleted around a selection leaves it, with its direction, for the commit that follows.
    #[test]
    fn deleting_around_a_selection_leaves_it() {
        for (anchor, focus) in [(2, 5), (5, 2)] {
            for (before, after, text, gone) in [(1, 1, "x中😀y", 1), (1, 0, "x中😀cy", 1), (0, 1, "xa中😀y", 0), (9, 9, "中😀", 2)] {
                let mut c = EditCore::default();
                c.set_value(&utf16("xa中😀cy"));
                c.set_selection(anchor, focus, Affinity::Downstream, Origin::Ime);
                c.delete_surrounding(before, after);
                assert_eq!(c.text_string(), text);
                assert_eq!((c.selection().anchor, c.selection().focus), (anchor - gone, focus - gone), "{before} {after}");
                c.insert(&utf16("X"), None, Origin::Ime);
                assert_eq!(c.text_string(), text.replace("中😀", "X"));
            }
        }
    }

    #[test]
    fn deleting_around_a_selection_follows_the_mask_slots() {
        for (spec, text, anchor, focus, before, after, result, selection) in [
            ("mask\u{1f}##-#", "12-3", 1, 2, 1, 0, "23", (0, 1)),
            ("mask\u{1f}##-#", "12-3", 2, 1, 1, 0, "23", (1, 0)),
            ("mask\u{1f}##-#", "12-3", 1, 3, 0, 1, "12", (1, 2)),
            ("mask\u{1f}##-##", "12-34", 3, 4, 0, 1, "12-3", (3, 4)),
            ("mask\u{1f}##-##", "12-34", 3, 4, 1, 0, "13-4", (1, 2)),
            ("maxLength\u{1f}4\u{1e}transform\u{1f}upper", "abcd", 3, 1, 1, 1, "bc", (2, 0)),
        ] {
            let mut c = EditCore::default();
            c.set_value(&utf16(text));
            c.set_filters(FilterSet::parse(spec).unwrap());
            c.set_selection(anchor, focus, Affinity::Upstream, Origin::Ime);
            c.delete_surrounding(before, after);
            assert_eq!(c.text_string(), result);
            assert_eq!(c.selection(), Selection { anchor: selection.0, focus: selection.1, affinity: Affinity::Upstream });
        }
    }

    #[test]
    fn filtered_composition_cut_does_not_delete_the_suffix() {
        let mut c = EditCore::default();
        c.set_value(&utf16("ab"));
        c.set_filters(FilterSet::new(vec![crate::filter::Filter::MaxLength(2)]));
        c.set_marked(&utf16("x"), 0..1, Some(1..1));
        assert!(c.cut().is_empty());
        assert_eq!(c.text(), utf16("ab"));
        assert!(!c.has_marked_text());
    }

    /// The text that a composition replaced comes back when the filters take nothing of what is committed.
    #[test]
    fn a_commit_that_is_filtered_away_keeps_the_selected_text() {
        use crate::filter::Filter;
        let digits = || vec![Filter::Charset(crate::filter::Charset::parse("digits").unwrap())];
        for (filters, text, marked, commit, want) in [
            (vec![Filter::MaxLength(4)], "abcd", "x", "😀", ("abcd", 1, 2)),
            (digits(), "1234", "ni", "你", ("1234", 1, 2)),
            (digits(), "1234", "ni", "", ("134", 1, 1)),
            (digits(), "1234", "ni", "9", ("1934", 2, 2)),
            (vec![Filter::MaxLength(4)], "abcd", "ni", "你好", ("a你cd", 2, 2)),
            // A mask, and a commit that is what the preedit shows already.
            (vec![Filter::Mask("##-##".chars().collect())], "12-34", "x", "x", ("12-34", 1, 2)),
            (vec![Filter::Mask("##-##".chars().collect())], "12-34", "9", "9", ("19-34", 2, 2)),
        ] {
            let mut c = EditCore::default();
            c.set_value(&utf16(text));
            c.set_filters(FilterSet::new(filters));
            c.set_selection(1, 2, Affinity::Downstream, Origin::Pointer);
            c.set_marked(&utf16(marked), 0..1, None);
            c.insert(&utf16(commit), None, Origin::Ime);
            assert_eq!((c.text_string().as_str(), c.selection().start(), c.selection().end()), want, "{marked} {commit}");
            assert!(!c.has_marked_text());
            c.undo();
            assert_eq!(c.text_string(), text);
        }
    }
}

#[test]
fn transpose_requires_two_complete_graphemes() {
    let mut editor = EditCore::new(FieldConfig::default());
    for text in ["😀", "e\u{301}", "👩‍💻", "🇨🇦"] {
        editor.set_value(&text.encode_utf16().collect::<Vec<_>>());
        let before = (editor.rev(), editor.selection(), editor.undo_depth());
        editor.transpose();
        assert_eq!(editor.text_string(), text);
        assert_eq!((editor.rev(), editor.selection(), editor.undo_depth()), before);
    }
    editor.set_value(&"a👩‍💻".encode_utf16().collect::<Vec<_>>());
    editor.transpose();
    assert_eq!(editor.text_string(), "👩‍💻a");
    editor.undo();
    assert_eq!(editor.text_string(), "a👩‍💻");
}

pub(crate) struct EditChange<T> {
    pub result: T,
    pub revised: bool,
    pub range_changed: bool,
    pub composing_changed: bool,
}
