//! Selection of an input field: positions are UTF-16 offsets into the field text ([`Selection`]).

use std::cmp::Ordering;
use std::ops::Range;

/// Affinity at a line end / soft wrap: Upstream belongs to the previous line end, Downstream to the next line start (`caret_rect`).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Hash)]
pub enum Affinity {
    Upstream,
    #[default]
    Downstream,
}

impl Affinity {
    pub fn code(self) -> u32 {
        match self {
            Affinity::Upstream => 0,
            Affinity::Downstream => 1,
        }
    }
    pub fn from_code(c: u32) -> Self {
        if c == 0 {
            Affinity::Upstream
        } else {
            Affinity::Downstream
        }
    }
}

/// Selection of an input: anchor / focus (UTF-16); focus may precede anchor (backward selection).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default, Hash)]
pub struct Selection {
    pub anchor: u32,
    pub focus: u32,
    pub affinity: Affinity,
}

impl Selection {
    pub fn caret(p: u32) -> Self {
        Selection { anchor: p, focus: p, affinity: Affinity::Downstream }
    }
    pub fn new(anchor: u32, focus: u32) -> Self {
        Selection { anchor, focus, affinity: Affinity::Downstream }
    }
    pub fn start(&self) -> u32 {
        self.anchor.min(self.focus)
    }
    pub fn end(&self) -> u32 {
        self.anchor.max(self.focus)
    }
    pub fn range(&self) -> Range<u32> {
        self.start()..self.end()
    }
    pub fn is_collapsed(&self) -> bool {
        self.anchor == self.focus
    }
    /// The DOM selectionDirection: forward / backward / none.
    pub fn direction(&self) -> &'static str {
        match self.anchor.cmp(&self.focus) {
            Ordering::Less => "forward",
            Ordering::Greater => "backward",
            Ordering::Equal => "none",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tree_selection_orders_by_document_order() {
        assert_eq!(Selection::new(4, 1).direction(), "backward");
        assert_eq!(Selection::new(4, 1).range(), 1..4);
    }
}
