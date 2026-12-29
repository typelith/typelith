//! Undo stack.
//!
//! - Consecutive typing merges into one group; it breaks after 1 s without input, on caret movement, non-space after space, alternating delete and insert, paste, and composition commit.
//! - Composing does not enter the stack; one composition commit is its own group.
//! - TS rewrites: a reaction to something the user did (`baseRev` within any step in history, or within a just-replayed undo / redo or composition) merges into the top group, even if late;
//!   any other programmatic value change clears the undo stack.

use crate::selection::Selection;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UndoEdit {
    pub at: u32,
    pub removed: Vec<u16>,
    pub inserted: Vec<u16>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum EditKind {
    Insert,
    DeleteBackward,
    DeleteForward,
    /// Paste, composition commit, cut, rewrite after undo, etc.: a group of its own
    Standalone,
}

impl EditKind {
    pub fn delete(backward: bool) -> Self {
        if backward { EditKind::DeleteBackward } else { EditKind::DeleteForward }
    }
}

#[derive(Clone, Debug)]
pub struct Group {
    pub edits: Vec<UndoEdit>,
    pub sel_before: Selection,
    pub sel_after: Selection,
    pub first_rev: u64,
    pub last_rev: u64,
    kind: EditKind,
    last_time: f64,
    closed: bool,
}

/// The edits to apply for undo / redo (in order) and the selection after them.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Replay {
    pub edits: Vec<(std::ops::Range<u32>, Vec<u16>)>,
    pub sel: Selection,
}

#[derive(Clone, Debug, Default)]
pub struct UndoStack {
    undo: Vec<Group>,
    redo: Vec<Group>,
    /// Revisions that are no step of their own, a replay or a composition, whose rewrites still answer the user.
    answered: Option<(u64, u64)>,
}

const MERGE_MS: f64 = 1000.0;
const LIMIT: usize = 500;

fn is_space(u: u16) -> bool {
    matches!(u, 0x20 | 0x09 | 0x0a | 0x0d | 0x3000 | 0xa0)
}

impl UndoStack {
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }
    pub fn depth(&self) -> (usize, usize) {
        (self.undo.len(), self.redo.len())
    }
    pub fn clear(&mut self) {
        self.undo.clear();
        self.redo.clear();
        self.answered = None;
    }
    pub fn answers(&mut self, from: u64, to: u64) {
        self.answered = Some((from, to));
    }
    /// Breaks the current group (caret moved, etc.).
    pub fn break_group(&mut self) {
        if let Some(g) = self.undo.last_mut() {
            g.closed = true;
        }
    }
    /// Records one user edit.
    #[allow(clippy::too_many_arguments)]
    pub fn record(&mut self, edit: UndoEdit, kind: EditKind, sel_before: Selection, sel_after: Selection, rev: u64, now: f64) {
        self.redo.clear();
        if let Some(g) = self.undo.last_mut() {
            let mergeable = !g.closed
                && kind != EditKind::Standalone
                && g.kind == kind
                && now - g.last_time <= MERGE_MS
                && Self::merge_into(g, &edit, kind);
            if mergeable {
                g.sel_after = sel_after;
                g.last_rev = rev;
                g.last_time = now;
                return;
            }
        }
        let closed = kind == EditKind::Standalone;
        self.undo.push(Group { edits: vec![edit], sel_before, sel_after, first_rev: rev, last_rev: rev, kind, last_time: now, closed });
        if self.undo.len() > LIMIT {
            self.undo.remove(0);
        }
    }
    /// Adds `e` to the group if it goes on from the caret the group left (a rewrite may have changed text elsewhere).
    fn merge_into(g: &mut Group, e: &UndoEdit, kind: EditKind) -> bool {
        let caret = g.sel_after.focus;
        let Some(last) = g.edits.last_mut() else { return false };
        match kind {
            EditKind::Insert => {
                // Continued typing; a non-space after whitespace starts a new group (undo by word)
                let prev_space = last.inserted.last().is_some_and(|&u| is_space(u));
                let next_space = e.inserted.first().is_some_and(|&u| is_space(u));
                if !e.removed.is_empty() || e.at != caret || (prev_space && !next_space) {
                    return false;
                }
                if e.at == last.at + last.inserted.len() as u32 {
                    last.inserted.extend_from_slice(&e.inserted);
                    return true;
                }
            }
            EditKind::DeleteBackward | EditKind::DeleteForward => {
                let end = if kind == EditKind::DeleteBackward { e.at + e.removed.len() as u32 } else { e.at };
                if !e.inserted.is_empty() || end != caret {
                    return false;
                }
                if last.inserted.is_empty() && kind == EditKind::DeleteForward && e.at == last.at {
                    last.removed.extend_from_slice(&e.removed);
                    return true;
                }
                if last.inserted.is_empty() && kind == EditKind::DeleteBackward && end == last.at {
                    last.removed.splice(0..0, e.removed.iter().copied());
                    last.at = e.at;
                    return true;
                }
            }
            EditKind::Standalone => return false,
        }
        g.edits.push(e.clone());
        true
    }
    /// TS rewrite: a reaction to something the user did merges into the top group (undone together, and further typing does not start a new group); otherwise clears the undo stack and returns false.
    pub fn record_rewrite(&mut self, edit: UndoEdit, base_rev: u64, sel_after: Selection, rev: u64) -> bool {
        let steps = self.undo.first().zip(self.undo.last()).map(|(a, b)| (a.first_rev, b.last_rev));
        if !steps.into_iter().chain(self.answered).any(|(a, b)| a <= base_rev && base_rev <= b) {
            self.clear();
            return false;
        }
        self.redo.clear();
        if let Some(g) = self.undo.last_mut() {
            g.edits.push(edit);
            g.sel_after = sel_after;
            g.last_rev = rev;
        } else if let Some(answered) = &mut self.answered {
            // Nothing to undo; the answer to this answer is one too.
            answered.1 = rev;
        }
        true
    }
    pub fn undo(&mut self) -> Option<Replay> {
        let g = self.undo.pop()?;
        let edits = g
            .edits
            .iter()
            .rev()
            .map(|e| (e.at..e.at + e.inserted.len() as u32, e.removed.clone()))
            .collect();
        let sel = g.sel_before;
        let mut g = g;
        g.closed = true;
        self.redo.push(g);
        // What comes next is a new step, not more of the one before.
        self.break_group();
        Some(Replay { edits, sel })
    }
    pub fn redo(&mut self) -> Option<Replay> {
        let g = self.redo.pop()?;
        let edits = g.edits.iter().map(|e| (e.at..e.at + e.removed.len() as u32, e.inserted.clone())).collect();
        let sel = g.sel_after;
        self.undo.push(g);
        Some(Replay { edits, sel })
    }
}
