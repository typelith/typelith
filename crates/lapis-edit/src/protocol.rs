//! Revisions and rebasing: delta batches Main → T1; rewrites and selection sets T1 → Main.

use crate::op::{Op, Origin};
use crate::selection::Selection;
use std::ops::Range;

/// Main → T1: the changes batched within one runloop turn (deltas only, never the full text).
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct DeltaBatch {
    pub sid: u64,
    pub from_rev: u64,
    pub to_rev: u64,
    pub ops: Vec<Op>,
    pub sel: Selection,
    pub marked: Option<Range<u32>>,
    /// TS rewrites / selection sets handled in this batch (lets T1 clear `inflight`)
    pub acks: Vec<RewriteAck>,
}

impl DeltaBatch {
    pub fn is_empty(&self) -> bool {
        self.ops.is_empty() && self.acks.is_empty()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RewriteAck {
    pub base_rev: u64,
    pub status: RewriteStatus,
}

/// Result of a rewrite.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RewriteStatus {
    /// Applied; the echo is the operation at this rev
    Applied(u64),
    /// Hit the composition; held until composing ends
    Pending,
    /// Overlaps a user edit after baseRev; dropped (T1's reconciliation converges)
    Dropped,
    /// baseRev is older than the log tail; dropped; T1 should resync everything
    Resync,
    /// Wrong session id (message of an old session); dropped
    Stale,
}

impl RewriteStatus {
    pub fn code(self) -> u32 {
        match self {
            RewriteStatus::Applied(_) => 0,
            RewriteStatus::Pending => 1,
            RewriteStatus::Dropped => 2,
            RewriteStatus::Resync => 3,
            RewriteStatus::Stale => 4,
        }
    }
}

pub type RewriteResult = RewriteStatus;

/// T1 → Main: replace `range` of the text as of rev = base_rev with `text`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rewrite {
    pub sid: u64,
    pub base_rev: u64,
    pub range: Range<u32>,
    pub text: Vec<u16>,
    pub sel: Option<Selection>,
    /// When it hits the composition, end composing first and apply (default: hold)
    pub force: bool,
}

/// T1 → Main: program or pointer sets the selection.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SetSel {
    pub sid: u64,
    pub base_rev: u64,
    pub sel: Selection,
    pub origin: Origin,
}

/// Result of transforming a rewrite over one operation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Transformed {
    Ok(Range<u32>),
    Conflict,
}

/// `transform(R, op)`: op replaced [a, b) with length L, Δ = L − (b − a).
/// - op.b ≤ R.s → R shifts by Δ (a pure insertion exactly at R.s counts as before R; when R is also a pure insertion, TS's goes after the user's)
/// - op.a ≥ R.e → R unchanged (a pure insertion exactly at R.e counts as after R)
/// - otherwise conflict
pub fn transform_range(r: &Range<u32>, op: &Op) -> Transformed {
    if !op.changes_text() {
        return Transformed::Ok(r.clone());
    }
    let (a, b) = (op.range.start, op.range.end);
    if b <= r.start {
        let d = op.delta();
        Transformed::Ok(shift(r.start, d)..shift(r.end, d))
    } else if a >= r.end {
        Transformed::Ok(r.clone())
    } else {
        Transformed::Conflict
    }
}

fn shift(p: u32, d: i64) -> u32 {
    (p as i64 + d).max(0) as u32
}

/// Position transform: add Δ after op.b; inside [a, b] it lands at a + L (after the insertion); exactly at the start of a deleted range it stays.
pub fn transform_pos(p: u32, range: &Range<u32>, inserted_len: u32) -> u32 {
    let (a, b) = (range.start, range.end);
    if p < a || (p == a && a < b) {
        p
    } else if p > b {
        shift(p, inserted_len as i64 - (b - a) as i64)
    } else {
        a + inserted_len
    }
}

pub fn transform_sel(s: Selection, op: &Op) -> Selection {
    if !op.changes_text() {
        return s;
    }
    let l = op.inserted.len() as u32;
    Selection { anchor: transform_pos(s.anchor, &op.range, l), focus: transform_pos(s.focus, &op.range, l), affinity: s.affinity }
}

/// Minimal diff: the part between the common prefix and common suffix. Returns (range in old, replacement).
pub fn min_diff(old: &[u16], new: &[u16]) -> (Range<u32>, Vec<u16>) {
    let mut p = 0;
    while p < old.len() && p < new.len() && old[p] == new[p] {
        p += 1;
    }
    // Do not split a surrogate pair
    if p > 0 && p < old.len() && (0xdc00..=0xdfff).contains(&old[p]) {
        p -= 1;
    }
    let mut s = 0;
    while s < old.len() - p && s < new.len() - p && old[old.len() - 1 - s] == new[new.len() - 1 - s] {
        s += 1;
    }
    if s > 0 && old.len() - s > p && (0xdc00..=0xdfff).contains(&old[old.len() - s]) {
        s -= 1;
    }
    ((p as u32)..(old.len() - s) as u32, new[p..new.len() - s].to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::op::InputType;
    use crate::utf16;

    fn op(a: u32, b: u32, ins: &str) -> Op {
        Op {
            rev: 1,
            range: a..b,
            inserted: utf16(ins).into(),
            origin: Origin::Key,
            input_type: InputType::InsertText,
            sel_after: Selection::caret(0),
            marked_after: None,
            comp: 0,
        }
    }

    #[test]
    fn transform_follows_the_design_rules() {
        // Case 1: R [0,1), the user inserts b at 1: unchanged
        assert_eq!(transform_range(&(0..1), &op(1, 1, "b")), Transformed::Ok(0..1));
        // Insertion before: shift back
        assert_eq!(transform_range(&(2..4), &op(0, 0, "xy")), Transformed::Ok(4..6));
        // A pure insertion exactly at R.s: counts as before R
        assert_eq!(transform_range(&(2..4), &op(2, 2, "x")), Transformed::Ok(3..5));
        // Both pure insertions at one point: TS's goes after the user's
        assert_eq!(transform_range(&(2..2), &op(2, 2, "x")), Transformed::Ok(3..3));
        // A pure insertion exactly at R.e: counts as after R
        assert_eq!(transform_range(&(2..4), &op(4, 4, "x")), Transformed::Ok(2..4));
        // Case 2: overlap → conflict
        assert_eq!(transform_range(&(0..5), &op(3, 4, "")), Transformed::Conflict);
        // Deletion before: shift forward
        assert_eq!(transform_range(&(5..6), &op(0, 2, "")), Transformed::Ok(3..4));
    }

    #[test]
    fn positions_and_min_diff() {
        assert_eq!(transform_pos(2, &(1..1), 1), 2 + 1);
        assert_eq!(transform_pos(1, &(1..1), 1), 2);
        assert_eq!(transform_pos(0, &(1..1), 1), 0);
        assert_eq!(transform_pos(5, &(1..3), 0), 3);
        assert_eq!(transform_pos(2, &(1..3), 4), 5);
        assert_eq!(transform_pos(1, &(1..3), 4), 1);
        assert_eq!(min_diff(&utf16("Ab"), &utf16("AB")), (1..2, utf16("B")));
        assert_eq!(min_diff(&utf16("helo"), &utf16("bye")), (0..4, utf16("bye")));
        assert_eq!(min_diff(&utf16("abc"), &utf16("abc")), (3..3, vec![]));
        // Surrogate pairs are not split: 😀 and 😁 share the high surrogate
        let (r, t) = min_diff(&utf16("x😀"), &utf16("x😁"));
        assert_eq!(r, 1..3);
        assert_eq!(t, utf16("😁"));
    }
}
