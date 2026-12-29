//! Operations (`Op`) and DOM `inputType`.

use crate::selection::Selection;
use std::ops::Range;

/// Origin of an operation.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub enum Origin {
    Ime,
    Key,
    Pointer,
    Paste,
    Drop,
    Undo,
    Redo,
    Program,
    A11y,
    Autofill,
}

impl Origin {
    pub const ALL: [Origin; 10] = [
        Origin::Ime,
        Origin::Key,
        Origin::Pointer,
        Origin::Paste,
        Origin::Drop,
        Origin::Undo,
        Origin::Redo,
        Origin::Program,
        Origin::A11y,
        Origin::Autofill,
    ];
    pub fn code(self) -> u32 {
        Origin::ALL.iter().position(|o| *o == self).unwrap() as u32
    }
    pub fn from_code(c: u32) -> Origin {
        Origin::ALL.get(c as usize).copied().unwrap_or(Origin::Program)
    }
    pub fn name(self) -> &'static str {
        match self {
            Origin::Ime => "ime",
            Origin::Key => "key",
            Origin::Pointer => "pointer",
            Origin::Paste => "paste",
            Origin::Drop => "drop",
            Origin::Undo => "undo",
            Origin::Redo => "redo",
            Origin::Program => "program",
            Origin::A11y => "a11y",
            Origin::Autofill => "autofill",
        }
    }
}

/// Subset of Input Events Level 2. `None` is an operation that only changes selection / composition state (no beforeinput / input dispatched).
#[derive(Clone, Copy, PartialEq, Eq, Debug, Hash)]
pub enum InputType {
    None,
    InsertText,
    InsertReplacementText,
    InsertLineBreak,
    InsertCompositionText,
    InsertFromPaste,
    InsertFromDrop,
    InsertFromYank,
    InsertTranspose,
    DeleteContentBackward,
    DeleteContentForward,
    DeleteWordBackward,
    DeleteWordForward,
    DeleteSoftLineBackward,
    DeleteSoftLineForward,
    DeleteHardLineBackward,
    DeleteHardLineForward,
    DeleteByCut,
    DeleteByDrag,
    HistoryUndo,
    HistoryRedo,
}

impl InputType {
    pub const ALL: [InputType; 21] = [
        InputType::None,
        InputType::InsertText,
        InputType::InsertReplacementText,
        InputType::InsertLineBreak,
        InputType::InsertCompositionText,
        InputType::InsertFromPaste,
        InputType::InsertFromDrop,
        InputType::InsertFromYank,
        InputType::InsertTranspose,
        InputType::DeleteContentBackward,
        InputType::DeleteContentForward,
        InputType::DeleteWordBackward,
        InputType::DeleteWordForward,
        InputType::DeleteSoftLineBackward,
        InputType::DeleteSoftLineForward,
        InputType::DeleteHardLineBackward,
        InputType::DeleteHardLineForward,
        InputType::DeleteByCut,
        InputType::DeleteByDrag,
        InputType::HistoryUndo,
        InputType::HistoryRedo,
    ];
    pub fn code(self) -> u32 {
        InputType::ALL.iter().position(|o| *o == self).unwrap() as u32
    }
    pub fn from_code(c: u32) -> InputType {
        InputType::ALL.get(c as usize).copied().unwrap_or(InputType::None)
    }
    /// The DOM name (`None` is the empty string).
    pub fn name(self) -> &'static str {
        match self {
            InputType::None => "",
            InputType::InsertText => "insertText",
            InputType::InsertReplacementText => "insertReplacementText",
            InputType::InsertLineBreak => "insertLineBreak",
            InputType::InsertCompositionText => "insertCompositionText",
            InputType::InsertFromPaste => "insertFromPaste",
            InputType::InsertFromDrop => "insertFromDrop",
            InputType::InsertFromYank => "insertFromYank",
            InputType::InsertTranspose => "insertTranspose",
            InputType::DeleteContentBackward => "deleteContentBackward",
            InputType::DeleteContentForward => "deleteContentForward",
            InputType::DeleteWordBackward => "deleteWordBackward",
            InputType::DeleteWordForward => "deleteWordForward",
            InputType::DeleteSoftLineBackward => "deleteSoftLineBackward",
            InputType::DeleteSoftLineForward => "deleteSoftLineForward",
            InputType::DeleteHardLineBackward => "deleteHardLineBackward",
            InputType::DeleteHardLineForward => "deleteHardLineForward",
            InputType::DeleteByCut => "deleteByCut",
            InputType::DeleteByDrag => "deleteByDrag",
            InputType::HistoryUndo => "historyUndo",
            InputType::HistoryRedo => "historyRedo",
        }
    }
    pub fn is_delete(self) -> bool {
        self.name().starts_with("delete")
    }
}

/// Composition phase bits: the operation started a composition (compositionstart), was inside one (compositionupdate), ended one (compositionend).
pub const COMP_START: u32 = 1;
pub const COMP_UPDATE: u32 = 2;
pub const COMP_END: u32 = 4;
/// The composition took this text out of a leaf behind its own one, or puts it back.
pub const COMP_APART: u32 = 8;

/// One modification: replaces `range` of the pre-apply text with `inserted`. An operation that only changes selection / composition has an empty `range` and `inserted`.
#[derive(Clone, PartialEq, Eq, Debug)]
pub struct Op {
    pub rev: u64,
    pub range: Range<u32>,
    pub inserted: Box<[u16]>,
    pub origin: Origin,
    pub input_type: InputType,
    pub sel_after: Selection,
    pub marked_after: Option<Range<u32>>,
    /// COMP_* bits
    pub comp: u32,
}

impl Op {
    /// Changed the text (otherwise only selection or composition state).
    pub fn changes_text(&self) -> bool {
        !self.range.is_empty() || !self.inserted.is_empty()
    }
    /// Inserted length minus replaced length.
    pub fn delta(&self) -> i64 {
        self.inserted.len() as i64 - self.range.len() as i64
    }
}
