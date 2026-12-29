//! Editing commands: maps the commands decided by system key bindings to `EditCore` operations.
//!
//! On macOS commands come from `NSStandardKeyBindingResponding` selectors ([`Command::from_selector`], used by `doCommandBySelector:`);
//! headless and virtual platforms map DOM key + modifiers to the same commands by [`KeyFlavor`] ([`command_for_key`]).

use crate::clipboard::Clipboard;
use crate::core::{Direction, EditCore, Granularity};
use crate::op::Origin;

/// Modifier bits (same as lapis's Modifier).
pub const SHIFT: u32 = 1;
pub const CTRL: u32 = 2;
pub const ALT: u32 = 4;
pub const META: u32 = 8;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Command {
    Move { dir: Direction, gran: Granularity, extend: bool, visual: bool },
    Delete { dir: Direction, gran: Granularity },
    Insert(Vec<u16>),
    /// `insertNewline:`: `<TextArea>` inserts a newline; `<Input>` hands it to TS as the default Enter action (change and form submit)
    InsertNewline,
    /// `insertTab:`: inserts nothing; handed back to the focus system
    InsertTab,
    /// Shift+Tab: the editor steps back (outdent, previous cell); a plain field leaves it to focus navigation.
    InsertBacktab,
    /// `cancelOperation:` (Esc): cancels the composition while composing, otherwise handed to TS
    Cancel,
    SelectAll,
    Undo,
    Redo,
    Copy,
    Cut,
    Paste,
    Yank,
    Transpose,
}

/// Result of a command.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Handled by the editing core
    Handled,
    /// Not an editing command: handed back to TS (Tab, Enter on a single line, Esc without a composition)
    Unhandled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum KeyFlavor {
    /// macOS / iOS: Cmd is the command key, Option moves by word, Cmd+←/→ go to line start/end, Emacs-style Ctrl keys
    #[default]
    Apple,
    /// Hardware keyboards on Windows / Linux / Android: Ctrl for words and commands, Home / End
    Other,
}

impl Command {
    /// Asks for a change of the text; the others move, select, copy or cancel.
    pub(crate) fn edits(&self) -> bool {
        use Command::*;
        matches!(self, Delete { .. } | Insert(_) | InsertNewline | InsertTab | Cut | Paste | Undo | Redo | Yank | Transpose)
    }
    fn mv(dir: Direction, gran: Granularity, extend: bool) -> Command {
        Command::Move { dir, gran, extend, visual: false }
    }
    pub fn from_selector(sel: &str) -> Option<Command> {
        EditIntent::from_selector(sel)?.command()
    }
}

/// One-byte key binding. Text lives on the queued key, never in this tag.
/// Enumerate valid combinations only. The AppKit spelling is consumed at
/// the native boundary and never crosses the shared router.
macro_rules! intents {
    (moves { $( $plain:ident / $extend:ident => ($dir:ident, $gran:ident), )* }
     actions { $( $action:ident => $cmd:expr, )* }) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq)]
        #[repr(u8)]
        pub enum EditIntent {
            $( $plain, $extend, )*
            $( $action, )*
            InsertText,
        }

        impl EditIntent {
            pub fn command(self) -> Option<Command> {
                Some(match self {
                    $( Self::$plain => Command::mv(Direction::$dir, Granularity::$gran, false),
                       Self::$extend => Command::mv(Direction::$dir, Granularity::$gran, true), )*
                    $( Self::$action => $cmd, )*
                    Self::InsertText => return None,
                })
            }
        }
    };
}

intents! {
    moves {
        MoveBackward / ExtendBackward => (Backward, Character),
        MoveForward / ExtendForward => (Forward, Character),
        MoveWordBackward / ExtendWordBackward => (Backward, Word),
        MoveWordForward / ExtendWordForward => (Forward, Word),
        MoveUp / ExtendUp => (Up, SoftLine),
        MoveDown / ExtendDown => (Down, SoftLine),
        MoveToBeginningOfLine / ExtendToBeginningOfLine => (Backward, SoftLine),
        MoveToEndOfLine / ExtendToEndOfLine => (Forward, SoftLine),
        MoveToBeginningOfParagraph / ExtendToBeginningOfParagraph => (Backward, HardLine),
        MoveToEndOfParagraph / ExtendToEndOfParagraph => (Forward, HardLine),
        MoveToBeginningOfDocument / ExtendToBeginningOfDocument => (Backward, Document),
        MoveToEndOfDocument / ExtendToEndOfDocument => (Forward, Document),
        PageUp / ExtendPageUp => (Up, Page),
        PageDown / ExtendPageDown => (Down, Page),
    }
    actions {
        MoveLeft => Command::Move { dir: Direction::Backward, gran: Granularity::Character, extend: false, visual: true },
        ExtendLeft => Command::Move { dir: Direction::Backward, gran: Granularity::Character, extend: true, visual: true },
        MoveRight => Command::Move { dir: Direction::Forward, gran: Granularity::Character, extend: false, visual: true },
        ExtendRight => Command::Move { dir: Direction::Forward, gran: Granularity::Character, extend: true, visual: true },
        MoveWordLeft => Command::Move { dir: Direction::Backward, gran: Granularity::Word, extend: false, visual: true },
        ExtendWordLeft => Command::Move { dir: Direction::Backward, gran: Granularity::Word, extend: true, visual: true },
        MoveWordRight => Command::Move { dir: Direction::Forward, gran: Granularity::Word, extend: false, visual: true },
        ExtendWordRight => Command::Move { dir: Direction::Forward, gran: Granularity::Word, extend: true, visual: true },
        DeleteBackward => Command::Delete { dir: Direction::Backward, gran: Granularity::Character },
        DeleteForward => Command::Delete { dir: Direction::Forward, gran: Granularity::Character },
        DeleteWordBackward => Command::Delete { dir: Direction::Backward, gran: Granularity::Word },
        DeleteWordForward => Command::Delete { dir: Direction::Forward, gran: Granularity::Word },
        DeleteToBeginningOfLine => Command::Delete { dir: Direction::Backward, gran: Granularity::SoftLine },
        DeleteToEndOfLine => Command::Delete { dir: Direction::Forward, gran: Granularity::SoftLine },
        DeleteToBeginningOfParagraph => Command::Delete { dir: Direction::Backward, gran: Granularity::HardLine },
        DeleteToEndOfParagraph => Command::Delete { dir: Direction::Forward, gran: Granularity::HardLine },
        InsertNewline => Command::InsertNewline,
        InsertTab => Command::InsertTab,
        InsertBacktab => Command::InsertBacktab,
        Cancel => Command::Cancel,
        SelectAll => Command::SelectAll,
        Undo => Command::Undo,
        Redo => Command::Redo,
        Copy => Command::Copy,
        Cut => Command::Cut,
        Paste => Command::Paste,
        Yank => Command::Yank,
        Transpose => Command::Transpose,
    }
}

impl EditIntent {
    pub fn from_selector(sel: &str) -> Option<Self> {
        let name = sel.strip_suffix(':')?;
        let base = name.strip_suffix("AndModifySelection");
        let extend = base.is_some();
        Some(match base.unwrap_or(name) {
            "moveBackward" => if extend { Self::ExtendBackward } else { Self::MoveBackward },
            "moveLeft" => if extend { Self::ExtendLeft } else { Self::MoveLeft },
            "moveForward" => if extend { Self::ExtendForward } else { Self::MoveForward },
            "moveRight" => if extend { Self::ExtendRight } else { Self::MoveRight },
            "moveWordBackward" => if extend { Self::ExtendWordBackward } else { Self::MoveWordBackward },
            "moveWordLeft" => if extend { Self::ExtendWordLeft } else { Self::MoveWordLeft },
            "moveWordForward" => if extend { Self::ExtendWordForward } else { Self::MoveWordForward },
            "moveWordRight" => if extend { Self::ExtendWordRight } else { Self::MoveWordRight },
            "moveUp" => if extend { Self::ExtendUp } else { Self::MoveUp },
            "moveDown" => if extend { Self::ExtendDown } else { Self::MoveDown },
            "moveToBeginningOfLine" | "moveToLeftEndOfLine" => if extend { Self::ExtendToBeginningOfLine } else { Self::MoveToBeginningOfLine },
            "moveToEndOfLine" | "moveToRightEndOfLine" => if extend { Self::ExtendToEndOfLine } else { Self::MoveToEndOfLine },
            "moveToBeginningOfParagraph" | "moveParagraphBackward" => if extend { Self::ExtendToBeginningOfParagraph } else { Self::MoveToBeginningOfParagraph },
            "moveToEndOfParagraph" | "moveParagraphForward" => if extend { Self::ExtendToEndOfParagraph } else { Self::MoveToEndOfParagraph },
            "scrollToBeginningOfDocument" | "moveToBeginningOfDocument" => if extend { Self::ExtendToBeginningOfDocument } else { Self::MoveToBeginningOfDocument },
            "scrollToEndOfDocument" | "moveToEndOfDocument" => if extend { Self::ExtendToEndOfDocument } else { Self::MoveToEndOfDocument },
            "pageUp" | "scrollPageUp" => if extend { Self::ExtendPageUp } else { Self::PageUp },
            "pageDown" | "scrollPageDown" => if extend { Self::ExtendPageDown } else { Self::PageDown },
            "deleteBackward" | "deleteBackwardByDecomposingPreviousCharacter" => Self::DeleteBackward,
            "deleteForward" => Self::DeleteForward,
            "deleteWordBackward" => Self::DeleteWordBackward,
            "deleteWordForward" => Self::DeleteWordForward,
            "deleteToBeginningOfLine" => Self::DeleteToBeginningOfLine,
            "deleteToEndOfLine" => Self::DeleteToEndOfLine,
            "deleteToBeginningOfParagraph" => Self::DeleteToBeginningOfParagraph,
            "deleteToEndOfParagraph" => Self::DeleteToEndOfParagraph,
            "insertNewline" | "insertLineBreak" | "insertNewlineIgnoringFieldEditor" => Self::InsertNewline,
            "insertTab" => Self::InsertTab,
            "insertBacktab" => Self::InsertBacktab,
            "cancelOperation" => Self::Cancel,
            "selectAll" => Self::SelectAll,
            "undo" => Self::Undo,
            "redo" => Self::Redo,
            "copy" => Self::Copy,
            "cut" => Self::Cut,
            "paste" => Self::Paste,
            "yank" => Self::Yank,
            "transpose" => Self::Transpose,
            _ => return None,
        })
    }
}

/// The name that a shortcut matches: with Ctrl or Meta, a letter of a layout that is not Latin (`с`) counts as the letter of
/// its key (`code` "KeyC"), as in browsers' own shortcuts. The key that is reported stays the layout's.
pub fn latin_key<'a>(key: &'a str, code: &str, mods: u32) -> &'a str {
    const LETTERS: &str = "abcdefghijklmnopqrstuvwxyz";
    let foreign = mods & (CTRL | META) != 0 && key.chars().count() == 1 && !key.is_ascii();
    match code.strip_prefix("Key").map(str::as_bytes) {
        Some(&[c @ b'A'..=b'Z']) if foreign => &LETTERS[usize::from(c - b'A')..=usize::from(c - b'A')],
        _ => key,
    }
}

/// DOM key + modifiers → command (virtual platform and hardware keyboards). A printable character (without Cmd / Ctrl) is an insertion.
pub fn command_for_key(key: &str, mods: u32, flavor: KeyFlavor) -> Option<Command> {
    use Direction::*;
    use Granularity::*;
    let shift = mods & SHIFT != 0;
    let ctrl = mods & CTRL != 0;
    let alt = mods & ALT != 0;
    let meta = mods & META != 0;
    let mv = |d, g| Some(Command::mv(d, g, shift));
    let (word, cmd) = match flavor {
        KeyFlavor::Apple => (alt, meta),
        KeyFlavor::Other => (ctrl, ctrl),
    };
    match key {
        "ArrowLeft" if flavor == KeyFlavor::Apple && meta => return mv(Backward, SoftLine),
        "ArrowRight" if flavor == KeyFlavor::Apple && meta => return mv(Forward, SoftLine),
        "ArrowUp" if flavor == KeyFlavor::Apple && meta => return mv(Backward, Document),
        "ArrowDown" if flavor == KeyFlavor::Apple && meta => return mv(Forward, Document),
        "ArrowUp" if flavor == KeyFlavor::Apple && alt => return mv(Backward, HardLine),
        "ArrowDown" if flavor == KeyFlavor::Apple && alt => return mv(Forward, HardLine),
        "ArrowLeft" => return Some(Command::Move { dir: Backward, gran: if word { Word } else { Character }, extend: shift, visual: true }),
        "ArrowRight" => return Some(Command::Move { dir: Forward, gran: if word { Word } else { Character }, extend: shift, visual: true }),
        "ArrowUp" => return mv(Up, SoftLine),
        "ArrowDown" => return mv(Down, SoftLine),
        "Home" => return mv(Backward, if flavor == KeyFlavor::Other && ctrl || flavor == KeyFlavor::Apple { Document } else { SoftLine }),
        "End" => return mv(Forward, if flavor == KeyFlavor::Other && ctrl || flavor == KeyFlavor::Apple { Document } else { SoftLine }),
        "PageUp" => return mv(Up, Page),
        "PageDown" => return mv(Down, Page),
        "Backspace" => {
            return Some(Command::Delete {
                dir: Backward,
                gran: if flavor == KeyFlavor::Apple && meta { SoftLine } else if word { Word } else { Character },
            })
        }
        "Delete" => {
            return Some(Command::Delete {
                dir: Forward,
                gran: if flavor == KeyFlavor::Apple && meta { SoftLine } else if word { Word } else { Character },
            })
        }
        "Enter" => return Some(Command::InsertNewline),
        "Tab" => return Some(if mods & SHIFT != 0 { Command::InsertBacktab } else { Command::InsertTab }),
        "Escape" => return Some(Command::Cancel),
        _ => {}
    }
    if cmd {
        return match key.to_ascii_lowercase().as_str() {
            "a" => Some(Command::SelectAll),
            "z" if shift => Some(Command::Redo),
            "z" => Some(Command::Undo),
            "y" if flavor == KeyFlavor::Other => Some(Command::Redo),
            "c" => Some(Command::Copy),
            "x" => Some(Command::Cut),
            "v" => Some(Command::Paste),
            _ => None,
        };
    }
    // Emacs style (the standard macOS key bindings)
    if flavor == KeyFlavor::Apple && ctrl && !alt {
        return match key {
            "a" => mv(Backward, HardLine),
            "e" => mv(Forward, HardLine),
            "b" => mv(Backward, Character),
            "f" => mv(Forward, Character),
            "p" => mv(Up, SoftLine),
            "n" => mv(Down, SoftLine),
            "h" => Some(Command::Delete { dir: Backward, gran: Character }),
            "d" => Some(Command::Delete { dir: Forward, gran: Character }),
            "k" => Some(Command::Delete { dir: Forward, gran: HardLine }),
            "y" => Some(Command::Yank),
            "t" => Some(Command::Transpose),
            _ => None,
        };
    }
    // Ctrl / Alt plus a printable key is not text input (menu accelerators on Windows / Linux; the alternate character Option produces on macOS is reported by the platform as the key itself)
    if ctrl || alt {
        return None;
    }
    // Printable: one grapheme cluster
    let n = key.chars().count();
    if n >= 1 && !key.chars().any(|c| c.is_control()) && (n == 1 || crate::seg::grapheme_boundaries(&crate::utf16(key)).len() == 2) {
        return Some(Command::Insert(crate::utf16(key)));
    }
    None
}

/// Runs a command on the core. Copy / cut / paste read and write `clipboard` (paste reads the clipboard only here: an entry point the system authorizes).
pub fn apply(core: &mut EditCore, cmd: &Command, clipboard: &mut dyn Clipboard) -> Outcome {
    match cmd {
        Command::Move { dir, gran, extend, visual } => {
            let mut direction = *dir;
            if *visual && core.rtl_at(core.selection().focus) {
                direction = match direction {
                    Direction::Backward => Direction::Forward,
                    Direction::Forward => Direction::Backward,
                    vertical => vertical,
                };
            }
            core.move_caret(direction, *gran, *extend);
        }
        Command::Delete { dir, gran } => {
            if core.config().read_only {
                return Outcome::Handled;
            }
            core.delete(*dir, *gran, Origin::Key)
        }
        Command::Insert(t) => {
            if core.config().read_only {
                return Outcome::Handled;
            }
            core.insert(t, None, Origin::Key)
        }
        Command::InsertNewline => {
            if core.has_marked_text() {
                core.unmark();
                return Outcome::Handled;
            }
            if !core.config().multiline {
                return Outcome::Unhandled;
            }
            core.insert(&[10], None, Origin::Key)
        }
        Command::InsertTab | Command::InsertBacktab => return Outcome::Unhandled,
        Command::Cancel => {
            if core.has_marked_text() {
                core.discard_marked();
            } else {
                return Outcome::Unhandled;
            }
        }
        Command::SelectAll => core.select_all(),
        Command::Undo => core.undo(),
        Command::Redo => core.redo(),
        Command::Copy => {
            let t = core.copy_text(None);
            if !t.is_empty() {
                clipboard.write_text(&t);
            }
        }
        Command::Cut => {
            if !core.config().read_only {
                let t = core.copy_text(None);
                if !t.is_empty() && clipboard.write_text(&t) {
                    core.cut();
                }
            }
        }
        // The system may ask or tell the user when the clipboard is read.
        Command::Paste if core.config().read_only => {}
        Command::Paste => {
            if let Some(t) = clipboard.read_text() {
                core.paste(&t);
            }
        }
        Command::Yank => core.yank(),
        Command::Transpose => core.transpose(),
    }
    Outcome::Handled
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selectors_and_keys_map_to_the_same_commands() {
        assert_eq!(Command::from_selector("moveWordLeftAndModifySelection:"), command_for_key("ArrowLeft", ALT | SHIFT, KeyFlavor::Apple));
        assert_eq!(Command::from_selector("deleteWordBackward:"), command_for_key("Backspace", CTRL, KeyFlavor::Other));
        assert_eq!(Command::from_selector("moveToBeginningOfLine:"), command_for_key("ArrowLeft", META, KeyFlavor::Apple));
        assert_eq!(command_for_key("z", META | SHIFT, KeyFlavor::Apple), Some(Command::Redo));
        assert_eq!(command_for_key("k", CTRL, KeyFlavor::Apple), Some(Command::Delete { dir: Direction::Forward, gran: Granularity::HardLine }));
        assert_eq!(command_for_key("👍🏽", 0, KeyFlavor::Apple), Some(Command::Insert(crate::utf16("👍🏽"))));
        assert_eq!(command_for_key("F5", 0, KeyFlavor::Apple), None);
        assert_eq!(command_for_key("q", ALT, KeyFlavor::Apple), None);
        assert_eq!(command_for_key("œ", 0, KeyFlavor::Apple), Some(Command::Insert(crate::utf16("œ"))));
        for side in ["Beginning", "End"] {
            let cmd = Command::from_selector(&format!("scrollTo{side}OfDocument:"));
            assert!(cmd.is_some());
            assert_eq!(cmd, Command::from_selector(&format!("moveTo{side}OfDocument:")));
        }
        assert_eq!(Command::from_selector("noop:"), None);
        assert_eq!(command_for_key("V", CTRL, KeyFlavor::Other), Some(Command::Paste), "Caps Lock");
    }
}
