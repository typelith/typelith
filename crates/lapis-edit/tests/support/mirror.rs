//! The reference implementation of the T1 mirror and controlled-value reconciliation (the TS implementation matches it point for point), and
//! of the DOM events it dispatches.
#![allow(dead_code)] // each test binary uses a part

use lapis_edit::core::EditCore;
use lapis_edit::op::{InputType, Op, Origin, COMP_END, COMP_START};
use lapis_edit::protocol::{min_diff, DeltaBatch, Rewrite, RewriteStatus};
use lapis_edit::selection::Selection;
use std::ops::Range;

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
