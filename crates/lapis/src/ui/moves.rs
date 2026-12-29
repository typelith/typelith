//! Nodes whose `translate` is bound to a value. The compositor moves them, so their layout box is not where they are; hit
//! testing adds what the bound values were in the last frame. A node has a row here only while it is bound or has a bound
//! node below it, and says so by `F_MOVES`: other nodes cost that one test.
use super::tree::{Ui, D_BOX, D_PAINT, D_REBIND, F_MOVES};
use crate::transport::Transport;

/// What the values bound to a node's `translate` were in the last frame. Their rows are written with that frame, also when the
/// node is not painted in it; a value without a row has moved nothing yet.
pub(crate) fn shift(transport: Option<&Transport>, by: [u32; 2]) -> [f64; 2] {
    by.map(|vid| transport.filter(|_| vid != 0)
        .and_then(|t| t.value_row(vid & 0xffffff))
        .filter(|row| row.vid == vid)
        .map_or(0.0, |row| row.value))
}

#[derive(Clone, Copy, Default, PartialEq)]
pub(crate) struct Moves {
    /// The values X and Y are bound to; 0: not bound.
    pub by: [u32; 2],
    /// How many nodes below are bound: one of them may be outside this node's box.
    pub below: u32,
}

impl Ui {
    pub(crate) fn moves(&self, i: u32) -> Option<Moves> {
        if self.flags_of(i) & F_MOVES == 0 { return None; }
        self.moves.get(&i).copied()
    }
    /// A value was taken off the node's opacity, scale, rotation or a color: the compositor still shows the last value, so the
    /// node is sent again as its style has it.
    pub(crate) fn unbound(&mut self, h: i64) {
        let i = self.index(h);
        if i != 0 { self.touch(i, D_BOX | D_PAINT | D_REBIND); }
    }
    /// The node's X (`axis` 0) or Y is bound to the value `vid`; 0 unbinds it.
    pub(crate) fn bind_move(&mut self, h: i64, axis: usize, vid: u32) {
        let i = self.index(h);
        if i == 0 { return; }
        let old = self.moves(i).unwrap_or_default();
        let mut new = old;
        new.by[axis] = vid;
        self.put_moves(i, new);
        let bound = |m: Moves| u32::from(m.by != [0; 2]);
        if bound(old) != bound(new) { self.move_below(self.link(0, i), bound(new), bound(old)); }
    }
    /// Child `i` comes under `parent`, or leaves it.
    pub(super) fn moves_linked(&mut self, i: u32, parent: u32, linked: bool) {
        let Some(m) = self.moves(i) else { return };
        let n = m.below + u32::from(m.by != [0; 2]);
        if linked { self.move_below(parent, n, 0) } else { self.move_below(parent, 0, n) }
    }
    fn move_below(&mut self, mut p: u32, more: u32, less: u32) {
        while p != 0 {
            let mut m = self.moves(p).unwrap_or_default();
            m.below = m.below + more - less;
            self.put_moves(p, m);
            p = self.link(0, p);
        }
    }
    fn put_moves(&mut self, i: u32, m: Moves) {
        let f = self.flags_of(i);
        if m == Moves::default() {
            self.moves.remove(&i);
            self.set_flags(i, f & !F_MOVES);
        } else {
            self.moves.insert(i, m);
            self.set_flags(i, f | F_MOVES);
        }
    }
}
