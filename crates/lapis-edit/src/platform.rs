//! Virtual platform: plays Main in headless runs and tests. It holds the `EditCore` of the active session; Main → T1 and T1 → Main messages each use a
//! queue with configurable per-frame latency to create version conflicts. [`Mirror`] is the reference implementation of the T1 mirror and controlled-value reconciliation (the TS implementation matches it point for point).

use crate::core::ClauseStyle;
use crate::clipboard::MemoryClipboard;
use crate::core::EditCore;
use crate::keymap::{self, Command, KeyFlavor, Outcome};
use crate::op::{InputType, Op, Origin, COMP_END, COMP_START};
use crate::protocol::{min_diff, DeltaBatch, Rewrite, RewriteStatus};
use crate::selection::Selection;
use std::collections::VecDeque;
use std::ops::Range;
use std::sync::Arc;

pub use crate::core::Msg;

/// Immutable read model published by Main at a batch boundary. It contains
/// neither an editable buffer, undo history nor the original IME document.
pub struct EditSnapshot {
    pub text: Arc<[u16]>,
    pub rev: u64,
    pub selection: Selection,
    pub marked: Option<(Range<u32>, Vec<(Range<u32>, ClauseStyle)>)>,
    pub hide_caret: bool,
    pub can_undo: bool,
    pub can_redo: bool,
    pub read_only: bool,
    text_rev: u64,
}

impl EditSnapshot {
    pub fn capture(core: &EditCore, previous: Option<&Self>) -> Self {
        let text_rev = core.text_revision();
        let text = match previous {
            Some(old) if old.text_rev == text_rev => old.text.clone(),
            _ => core.text().into(),
        };
        Self {
            text, text_rev, rev: core.rev(), selection: core.selection(),
            marked: core.marked().map(|m| (m.range.clone(), m.clauses.clone())),
            hide_caret: core.marked().is_some_and(|m| m.hide_caret),
            can_undo: core.can_undo(), can_redo: core.can_redo(), read_only: core.config().read_only,
        }
    }
}

#[derive(Default)]
pub struct VirtualPlatform {
    /// Main's one session table (cores, read models, rich surfaces, iOS views, traits).
    pub sessions: crate::session::EditSessionTable,
    frame: u64,
    /// Latency (frames)
    pub to_ts_latency: u64,
    pub to_platform_latency: u64,
    to_ts: VecDeque<(u64, DeltaBatch)>,
    to_platform: VecDeque<(u64, Msg)>,
    pub clipboard: MemoryClipboard,
    pub flavor: KeyFlavor,
    now: f64,
    /// When a real window's clock was last set: it only ticks with frames, and a window at rest draws none.
    ticked: Option<std::time::Instant>,
}

impl VirtualPlatform {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn frame(&self) -> u64 {
        self.frame
    }
    pub fn set_latency(&mut self, to_ts: u64, to_platform: u64) {
        self.to_ts_latency = to_ts;
        self.to_platform_latency = to_platform;
    }
    pub fn set_clock(&mut self, now_ms: f64) {
        // A key press brings the last frame's time again, older than the clock by now: it never goes back.
        self.now = now_ms.max(self.time());
        self.ticked = Some(std::time::Instant::now());
    }
    fn time(&self) -> f64 {
        self.now + self.ticked.map_or(0., |at| at.elapsed().as_secs_f64() * 1e3)
    }
    pub fn set_time(&mut self, now_ms: f64) {
        self.now = now_ms;
        for s in self.sessions.values_mut() {
            s.core.set_time(now_ms);
        }
    }
    /// Opens a session: the EditCore is handed over from T1 (ownership transfer).
    pub fn open(&mut self, mut core: EditCore) -> u64 {
        core.set_time(self.time());
        let sid = self.sessions.insert(core);
        self.sessions.get_mut(sid).unwrap().core.begin_session(sid);
        sid
    }
    /// The native editor owns mutation. Virtual/script sessions avoid the
    /// expense of publishing a second read model.
    pub fn open_main(&mut self, core: EditCore) -> u64 {
        let sid = self.open(core);
        let s = self.sessions.get_mut(sid).unwrap();
        s.snapshot = Some(Arc::new(EditSnapshot::capture(&s.core, None)));
        sid
    }
    pub fn open_field(&mut self, core: EditCore, block: i64, leaf: i64) -> u64 {
        let sid = self.open_main(core);
        self.sessions.get_mut(sid).unwrap().surface = crate::session::EditableSurface::Field { block, leaf };
        sid
    }
    pub fn snapshot(&self, sid: u64) -> Option<Arc<EditSnapshot>> {
        self.sessions.get(sid)?.snapshot.clone()
    }
    pub fn publish_snapshot(&mut self, sid: u64) {
        if let Some(s) = self.sessions.get_mut(sid) {
            s.core.take_clauses_dirty();
            if let Some(old) = &s.snapshot {
                s.snapshot = Some(Arc::new(EditSnapshot::capture(&s.core, Some(old))));
            }
        }
    }
    pub fn session(&self, sid: u64) -> Option<&crate::session::EditSession> {
        self.sessions.get(sid)
    }
    pub fn session_mut(&mut self, sid: u64) -> Option<&mut crate::session::EditSession> {
        let now = self.time();
        let s = self.sessions.get_mut(sid)?;
        s.core.set_time(now);
        Some(s)
    }
    /// Closes a session: the composition is committed; the last delta batch and the EditCore move back to T1. Queued messages of the old session are later dropped as stale.
    pub fn close(&mut self, sid: u64) -> Option<(EditCore, Vec<DeltaBatch>)> {
        let mut core = self.sessions.remove(sid)?.core;
        let last = core.end_session();
        let mut batches: Vec<DeltaBatch> = vec![];
        // Queued but undelivered batches of this session are delivered with the close (order kept)
        let mut keep = VecDeque::new();
        for (due, b) in self.to_ts.drain(..) {
            if b.sid == sid {
                batches.push(b);
            } else {
                keep.push_back((due, b));
            }
        }
        self.to_ts = keep;
        if !last.is_empty() {
            batches.push(last);
        }
        self.to_platform.retain(|(_, m)| msg_sid(m) != sid);
        Some((core, batches))
    }
    pub fn is_open(&self, sid: u64) -> bool {
        self.sessions.get(sid).is_some()
    }
    pub fn core(&self, sid: u64) -> Option<&EditCore> {
        self.sessions.get(sid).map(|s| &s.core)
    }
    /// Direct access without a message (geometry snapshots are published through ArcSwap and produce no batch).
    pub fn core_mut(&mut self, sid: u64) -> Option<&mut EditCore> {
        self.session_mut(sid).map(|s| &mut s.core)
    }
    /// Platform callback: does one thing on the session's core, then batches at "the end of this runloop turn".
    pub fn with<T>(&mut self, sid: u64, f: impl FnOnce(&mut EditCore) -> T) -> Option<T> {
        let core = self.core_mut(sid)?;
        let out = f(core);
        self.flush(sid);
        Some(out)
    }
    /// After any change to a session: a rich surface takes its batch as leaf mutations (on every platform),
    /// a plain field's batch is queued to T1.
    fn flush(&mut self, sid: u64) {
        let (batch, snap) = match self.sessions.get_mut(sid) {
            Some(s) => {
                if s.settle() {
                    (Some(s.core.take_batch()), true)
                } else {
                    (None, s.core.take_clauses_dirty())
                }
            }
            None => (None, false),
        };
        if snap {
            self.publish_snapshot(sid);
        }
        if let Some(b) = batch {
            self.to_ts.push_back((self.frame + self.to_ts_latency, b));
        }
    }
    /// Hardware keyboard / editing command. Unhandled ones go back to TS.
    pub fn key(&mut self, sid: u64, key: &str, mods: u32) -> Outcome {
        let Some(cmd) = keymap::command_for_key(key, mods, self.flavor) else {
            return Outcome::Unhandled;
        };
        self.command(sid, &cmd)
    }
    /// Native command delivery uses the session clock and publishes one batch before returning.
    pub fn command_with(&mut self, sid: u64, cmd: &Command, clipboard: &mut dyn crate::clipboard::Clipboard) -> Outcome {
        self.with(sid, |core| keymap::apply(core, cmd, clipboard)).unwrap_or(Outcome::Unhandled)
    }
    pub fn command(&mut self, sid: u64, cmd: &Command) -> Outcome {
        let Some(s) = self.sessions.get_mut(sid) else {
            return Outcome::Unhandled;
        };
        let out = keymap::apply(&mut s.core, cmd, &mut self.clipboard);
        self.flush(sid);
        out
    }
    /// T1 → Main: messages are delivered after the latency (processed at once when it is 0).
    pub fn send(&mut self, msg: Msg) {
        if self.to_platform_latency == 0 {
            self.deliver(msg);
        } else {
            self.to_platform.push_back((self.frame + self.to_platform_latency, msg));
        }
    }
    fn deliver(&mut self, msg: Msg) {
        let sid = msg_sid(&msg);
        let now = self.time();
        let Some(s) = self.sessions.get_mut(sid) else {
            return;
        };
        s.core.set_time(now);
        s.core.deliver(msg, &mut self.clipboard);
        self.flush(sid);
    }
    /// Advances one frame: delivers the T1 → Main messages that are due.
    pub fn tick(&mut self) {
        self.frame += 1;
        while self.to_platform.front().is_some_and(|(due, _)| *due <= self.frame) {
            let (_, m) = self.to_platform.pop_front().unwrap();
            self.deliver(m);
        }
    }
    /// A due Main → T1 batch (one at a time).
    pub fn poll(&mut self) -> Option<DeltaBatch> {
        if self.to_ts.front().is_some_and(|(due, _)| *due <= self.frame) {
            return self.to_ts.pop_front().map(|(_, b)| b);
        }
        None
    }
    /// How many batches wait for TS.
    pub(crate) fn unread(&self) -> usize {
        self.to_ts.len()
    }
    /// Undelivered messages remain in the queues.
    pub fn busy(&self) -> bool {
        !self.to_ts.is_empty() || !self.to_platform.is_empty()
    }
}

pub(crate) fn msg_sid(m: &Msg) -> u64 {
    match m {
        Msg::Rewrite(r) => r.sid,
        Msg::SetSel(s) => s.sid,
        Msg::SetValue { sid, .. } | Msg::Command { sid, .. } | Msg::Ack { sid, .. } | Msg::Geometry { sid, .. } => *sid,
    }
}

/// The DOM events T1 dispatches for one operation (in DOM order: compositionstart → (beforeinput → compositionupdate → input)* → compositionend).
/// `marked_text` is the composition text before the operation (compositionend uses it on a commit that changes no text). Program origins (echo of a rewrite) dispatch no beforeinput / input.
pub fn dom_events(op: &Op, marked_text: &str) -> Vec<String> {
    let mut out = vec![];
    if op.comp & COMP_START != 0 {
        out.push("compositionstart".to_string());
    }
    let data = String::from_utf16_lossy(&op.inserted);
    if op.changes_text() && op.origin != Origin::Program {
        let shown = if op.input_type.is_delete() { "null".to_string() } else { format!("{data:?}") };
        out.push(format!("beforeinput {} {}", op.input_type.name(), shown));
        if op.input_type == InputType::InsertCompositionText {
            out.push(format!("compositionupdate {data:?}"));
        }
        out.push(format!("input {}", op.input_type.name()));
    }
    if op.comp & COMP_END != 0 {
        let d = if op.changes_text() { data } else { marked_text.to_string() };
        out.push(format!("compositionend {d:?}"));
    }
    out
}

/// T1's session mirror: `{ text, sel, marked, rev, inflight }`.
#[derive(Clone, Debug, Default)]
pub struct Mirror {
    pub sid: u64,
    pub text: Vec<u16>,
    pub sel: Selection,
    pub marked: Option<Range<u32>>,
    pub rev: u64,
    /// baseRev of the rewrite in flight
    pub inflight: Option<u64>,
    /// Dispatched events (for test assertions)
    pub events: Vec<String>,
    pub resyncs: u32,
}

impl Mirror {
    pub fn new(sid: u64, core: &EditCore) -> Self {
        Mirror { sid, text: core.text(), sel: core.selection(), marked: core.marked_range(), rev: core.rev(), ..Default::default() }
    }
    /// Receives a batch: applies the operations in order and dispatches events. A lost batch (fromRev ≠ mirror.rev) returns false and needs a Resync.
    pub fn apply(&mut self, b: &DeltaBatch) -> bool {
        if b.sid != self.sid {
            return true;
        }
        if b.from_rev != self.rev {
            self.resyncs += 1;
            return false;
        }
        let sel_before = self.sel;
        for op in &b.ops {
            let marked_text = self.marked.as_ref().map(|m| String::from_utf16_lossy(&self.text[m.start as usize..m.end as usize])).unwrap_or_default();
            self.events.extend(dom_events(op, &marked_text));
            if op.changes_text() {
                self.text.splice(op.range.start as usize..op.range.end as usize, op.inserted.iter().copied());
            }
            self.sel = op.sel_after;
            self.marked = op.marked_after.clone();
            self.rev = op.rev;
        }
        self.rev = b.to_rev;
        self.sel = b.sel;
        self.marked = b.marked.clone();
        if self.sel != sel_before {
            self.events.push("selectionchange".into());
        }
        for a in &b.acks {
            if Some(a.base_rev) == self.inflight && a.status != RewriteStatus::Pending {
                self.inflight = None;
            }
            if a.status == RewriteStatus::Resync {
                self.resyncs += 1;
            }
        }
        true
    }
    /// Controlled value reconciliation: when desired ≠ mirror and no rewrite is in flight, sends a minimal-diff rewrite.
    pub fn reconcile(&mut self, desired: &[u16]) -> Option<Rewrite> {
        if self.inflight.is_some() || desired == self.text.as_slice() {
            return None;
        }
        let (range, text) = min_diff(&self.text, desired);
        self.inflight = Some(self.rev);
        Some(Rewrite { sid: self.sid, base_rev: self.rev, range, text, sel: None, force: false })
    }
    pub fn text_string(&self) -> String {
        String::from_utf16_lossy(&self.text)
    }
}
