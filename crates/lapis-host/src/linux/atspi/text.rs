//! `Text` and `EditableText` over AccessKit's text ranges — the fields `accesskit_macos` reads too: a
//! text input's `TextRun` lines (`character_lengths` / `positions` / `widths`, `word_starts`) and its
//! `text_selection`, which Lapis builds from `EditCore` and the laid-out glyph clusters. AT-SPI offsets count
//! characters (Unicode scalar values), AccessKit's global USV index. A node without runs (a label, an input before
//! its first layout) falls back to its value text with no caret, and its own box stands for every character.
//!
//! Edits never touch the editor here, they become actions (the host queue, kind 22 → TS → the session's
//! `origin = A11y` replacement, the same `EditCore` entry the IME's commits reach): `InsertText` / `DeleteText` the
//! range edit AccessKit spells as `SetTextSelection(range)` + `ReplaceSelectedText(text)` (one undo step each, the
//! caret ends after the edit; an input without lines yet falls back to a whole-value `SetValue`),
//! `SetTextContents` a whole-value `SetValue`, `SetCaretOffset` / `SetSelection` a `SetTextSelection`.
use super::interfaces::{self as ifc};
use super::bounds::{self, segment_at};
use super::tree::Model;
use accesskit::{Action, ActionData, NodeId, Rect, Role};
use accesskit_consumer::NodeRef;
use lith_dbus::server::{MethodError, MethodResult};
use lith_dbus::Value;

/// Whether the `Text` interface applies, without copying the text.
pub fn has_text(n: &NodeRef) -> bool {
    n.supports_text_ranges() || n.role() == Role::Label || n.is_text_input()
}

/// The text the `Text` interface exposes: an input's document text (from its runs) or value, a label's text.
pub fn text(n: &NodeRef) -> Option<String> {
    has_text(n).then(|| if n.supports_text_ranges() { n.document_range().text() } else { n.value().unwrap_or_default() })
}

/// Whether `EditableText` applies: an editable text input (a password takes only whole replacements).
pub fn editable(n: &NodeRef) -> bool {
    n.is_text_input() && !n.is_read_only() && !n.is_disabled()
}

/// The caret as a character offset (-1 without a caret).
pub fn caret(n: &NodeRef) -> i32 {
    n.text_selection_focus().map_or(-1, |p| p.to_global_usv_index() as i32)
}

/// The selection as `(start, end)` character offsets when it is not empty.
pub fn selection(n: &NodeRef) -> Option<(i32, i32)> {
    let r = n.text_selection()?;
    (!r.is_degenerate()).then(|| (r.start().to_global_usv_index() as i32, r.end().to_global_usv_index() as i32))
}

/// The visual line around `offset` (a wrapped paragraph is several lines): `(text, start, end)`.
fn line_at(n: &NodeRef, offset: i32) -> Option<(String, i32, i32)> {
    let p = n.text_position_from_global_usv_index(usize::try_from(offset).ok()?)?;
    let start = if p.is_line_start() { p } else { p.backward_to_line_start() };
    let end = if p.is_document_end() { p } else { start.forward_to_line_end() };
    let mut r = start.to_degenerate_range();
    r.set_end(end);
    Some((r.text(), start.to_global_usv_index() as i32, end.to_global_usv_index() as i32))
}

/// The boxes of characters `[start, end)` in window space (device pixels), from the glyph clusters.
fn range_boxes(n: &NodeRef, start: i32, end: i32) -> Option<Rect> {
    let a = n.text_position_from_global_usv_index(usize::try_from(start).ok()?)?;
    let b = n.text_position_from_global_usv_index(usize::try_from(end.max(start)).ok()?)?;
    let mut r = a.to_degenerate_range();
    r.set_end(if end <= start { a.forward_to_character_end() } else { b });
    r.bounding_boxes().into_iter().reduce(|x, y| x.union(y))
}

fn to_text_selection(n: &NodeRef, anchor: i32, focus: i32) -> Option<accesskit::TextSelection> {
    let len = text(n)?.chars().count() as i32;
    let pos = |o: i32| n.text_position_from_global_usv_index(o.clamp(0, len) as usize);
    let (lo, hi) = (pos(anchor.min(focus))?, pos(anchor.max(focus))?);
    let mut r = lo.to_degenerate_range();
    r.set_end(hi);
    let mut sel = r.to_text_selection();
    // the range is ordered; keep the AT's direction (the anchor stays put)
    if focus < anchor {
        std::mem::swap(&mut sel.anchor, &mut sel.focus);
    }
    Some(sel)
}

fn chars(s: &str) -> Vec<char> {
    s.chars().collect()
}

/// An `InsertText` / `DeleteText` as `(start, end, text)` in characters (clamped), `None` for anything else. ATK's
/// insert length counts bytes of the UTF-8 text (-1: all of it).
fn edit_range(len: i32, method: &str, args: &[Value]) -> Option<(i32, i32, String)> {
    let int = |k: usize| match args.get(k) {
        Some(Value::I32(v)) => *v,
        _ => 0,
    };
    match (method, args.get(1)) {
        ("InsertText", Some(Value::Str(s))) => {
            let at = int(0).clamp(0, len);
            let bytes = usize::try_from(int(2)).unwrap_or(usize::MAX);
            let cut = s.char_indices().map(|(i, c)| i + c.len_utf8()).take_while(|e| *e <= bytes).last().unwrap_or(0);
            Some((at, at, s[..cut].to_owned()))
        }
        ("DeleteText", _) => {
            let a = int(0).clamp(0, len);
            let b = if int(1) < 0 { len } else { int(1).clamp(0, len) };
            Some((a.min(b), a.max(b), String::new()))
        }
        _ => None,
    }
}

/// The actions an `EditableText` call becomes, or `None` when it does not apply (a password's visible text is
/// bullets: only whole replacements make sense there).
fn edit(n: &NodeRef, method: &str, args: &[Value]) -> Option<Vec<(Action, Option<ActionData>)>> {
    let set_value = |v: String| vec![(Action::SetValue, Some(ActionData::Value(v.into())))];
    if method == "SetTextContents" {
        return match args.first() {
            Some(Value::Str(v)) => Some(set_value(v.clone())),
            _ => None,
        };
    }
    if n.role() == Role::PasswordInput {
        return None;
    }
    let cur = chars(&text(n)?);
    let (a, b, ins) = edit_range(cur.len() as i32, method, args)?;
    if n.supports_text_ranges() {
        let sel = to_text_selection(n, a, b)?;
        return Some(vec![(Action::SetTextSelection, Some(ActionData::SetTextSelection(sel))), (Action::ReplaceSelectedText, Some(ActionData::Value(ins.into())))]);
    }
    // no lines yet (before the first layout): the new value as a whole
    let (a, b) = (a as usize, b as usize);
    Some(set_value(cur[..a].iter().collect::<String>() + &ins + &cur[b..].iter().collect::<String>()))
}

/// Converts a window-space box to `coord`, like `Component.GetExtents`.
fn in_coord(m: &Model, n: &NodeRef, r: Rect, coord: u32) -> [i32; 4] {
    super::tree::rect4(r - m.zero(n, coord))
}

/// The actions a query asks for, queued in order by the caller once the model lock is released.
pub type Request = Vec<(Action, Option<ActionData>)>;

/// `org.a11y.atspi.Text` and `org.a11y.atspi.EditableText` on node `id`.
pub fn call(m: &Model, id: NodeId, n: &NodeRef, iface: &str, method: &str, args: &[Value]) -> (MethodResult, Request) {
    match answer(m, id, n, iface, method, args) {
        Ok((r, req)) => (Ok(r), req),
        Err(e) => (Err(e), Vec::new()),
    }
}

fn answer(m: &Model, id: NodeId, n: &NodeRef, iface: &str, method: &str, args: &[Value]) -> Result<(Vec<Value>, Request), MethodError> {
    let arg_i = |k: usize| match args.get(k) {
        Some(Value::I32(v)) => *v,
        _ => 0,
    };
    let arg_u = |k: usize| match args.get(k) {
        Some(Value::U32(v)) => *v,
        _ => 0,
    };
    let b = |v: bool| vec![Value::Bool(v)];
    let ok = |v: Vec<Value>| Ok((v, Vec::new()));
    let t = text(n).unwrap_or_default();
    let len = t.chars().count() as i32;
    let ranges = n.supports_text_ranges();
    if iface == ifc::EDITABLE_TEXT {
        let next = if editable(n) { edit(n, method, args) } else { None };
        return match (method, next) {
            ("CopyText", _) => ok(vec![]),
            (_, Some(actions)) => Ok((b(true), actions)),
            // CutText / PasteText: the clipboard is the editor's, not an AT's
            _ => ok(b(false)),
        };
    }
    let triple = |(s, a, z): (String, i32, i32)| ok(vec![Value::Str(s), Value::I32(a), Value::I32(z)]);
    let coord = |k: usize| arg_u(k);
    match method {
        "GetText" => ok(vec![Value::Str(super::tree::substring(&t, arg_i(0), arg_i(1)))]),
        // an input's lines are its visual lines (a wrapped paragraph is several)
        "GetStringAtOffset" if ranges && arg_u(1) == 3 => triple(line_at(n, arg_i(0)).unwrap_or_default()),
        "GetTextAtOffset" | "GetTextBeforeOffset" | "GetTextAfterOffset" if ranges && matches!(arg_u(1), 5 | 6) => {
            let here = line_at(n, arg_i(0)).unwrap_or_default();
            let line = match method {
                "GetTextBeforeOffset" if here.1 > 0 => line_at(n, here.1 - 1),
                "GetTextAfterOffset" if here.2 < len => line_at(n, here.2),
                "GetTextAtOffset" => Some(here),
                _ => None,
            };
            triple(line.unwrap_or_default())
        }
        "GetStringAtOffset" => triple(segment_at(&t, arg_i(0), bounds::granularity(arg_u(1)), 0)),
        "GetTextAtOffset" => triple(segment_at(&t, arg_i(0), bounds::boundary(arg_u(1)), 0)),
        "GetTextBeforeOffset" => triple(segment_at(&t, arg_i(0), bounds::boundary(arg_u(1)), -1)),
        "GetTextAfterOffset" => triple(segment_at(&t, arg_i(0), bounds::boundary(arg_u(1)), 1)),
        "GetCharacterAtOffset" => ok(vec![Value::I32(t.chars().nth(arg_i(0).max(0) as usize).filter(|_| arg_i(0) >= 0).map_or(0, |c| c as i32))]),
        "GetAttributeValue" => ok(vec![Value::str("")]),
        "GetAttributes" => ok(vec![super::tree::attrs(vec![]), Value::I32(0), Value::I32(len)]),
        "GetDefaultAttributes" | "GetDefaultAttributeSet" => ok(vec![super::tree::attrs(vec![])]),
        "GetCharacterExtents" | "GetRangeExtents" => {
            let (start, end, c) = if method == "GetCharacterExtents" { (arg_i(0), arg_i(0), coord(1)) } else { (arg_i(0), arg_i(1), coord(2)) };
            let r = if ranges { range_boxes(n, start, end) } else { None };
            // without glyph geometry the element's own box stands for every character
            let out = match r {
                Some(r) => in_coord(m, n, r, c),
                None => m.extents_of(id, c).unwrap_or_default(),
            };
            ok(out.map(Value::I32).to_vec())
        }
        "GetOffsetAtPoint" => {
            if !ranges {
                return ok(vec![Value::I32(-1)]);
            }
            let local = n.transform().inverse() * m.to_window(n, arg_i(0), arg_i(1), coord(2));
            ok(vec![Value::I32(n.text_position_at_point(local).to_global_usv_index() as i32)])
        }
        "GetNSelections" => ok(vec![Value::I32(i32::from(selection(n).is_some()))]),
        "GetSelection" => {
            let (a, z) = selection(n).filter(|_| arg_i(0) == 0).unwrap_or((0, 0));
            ok(vec![Value::I32(a), Value::I32(z)])
        }
        "SetCaretOffset" | "SetSelection" | "AddSelection" | "RemoveSelection" => {
            if !ranges || !n.is_text_input() {
                return ok(b(false));
            }
            let sel = match method {
                "SetCaretOffset" => to_text_selection(n, arg_i(0), arg_i(0)),
                // one selection only: SetSelection(0, …) replaces it, AddSelection only when there is none
                "SetSelection" if arg_i(0) == 0 => to_text_selection(n, arg_i(1), arg_i(2)),
                "AddSelection" if selection(n).is_none() => to_text_selection(n, arg_i(0), arg_i(1)),
                "RemoveSelection" if arg_i(0) == 0 && selection(n).is_some() => {
                    let c = caret(n);
                    to_text_selection(n, c, c)
                }
                _ => None,
            };
            match sel {
                Some(sel) => Ok((b(true), vec![(Action::SetTextSelection, Some(ActionData::SetTextSelection(sel)))])),
                None => ok(b(false)),
            }
        }
        _ => Err(MethodError::unknown_method(iface, method)),
    }
}

// ───────── text events ─────────

/// The node whose `Text` a change of `n` touches: a `TextRun`'s input, or `n` itself when it has text.
pub fn owner<'a>(n: &NodeRef<'a>) -> Option<NodeRef<'a>> {
    if n.role() == Role::TextRun {
        return n.parent().filter(has_text);
    }
    has_text(n).then_some(*n)
}

/// A node's text state, taken before an update and compared after it.
#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    text: Vec<char>,
    caret: i32,
    selection: Option<(i32, i32)>,
    masked: bool,
}

impl Snapshot {
    pub fn of(n: &NodeRef) -> Option<Snapshot> {
        Some(Snapshot { text: chars(&text(n)?), caret: caret(n), selection: selection(n), masked: n.role() == Role::PasswordInput })
    }

    /// What changed: `TextChanged:delete` / `:insert` (the common prefix and suffix trimmed; offsets and lengths
    /// in characters, like every AT-SPI text offset), `TextCaretMoved`, `TextSelectionChanged`, as
    /// `(member, kind, detail1, detail2, any_data)`.
    pub fn changes(&self, new: &Snapshot) -> Vec<(&'static str, &'static str, i32, i32, Value)> {
        let mut out = Vec::new();
        let (x, y) = (&self.text, &new.text);
        if x != y {
            let pre = x.iter().zip(y).take_while(|(p, q)| p == q).count();
            let suf = x[pre..].iter().rev().zip(y[pre..].iter().rev()).take_while(|(p, q)| p == q).count();
            let (gone, came) = (&x[pre..x.len() - suf], &y[pre..y.len() - suf]);
            // a password's runs are bullets: the change is reported by position and length, never its characters
            let shown = |s: &[char]| if new.masked { "\u{2022}".repeat(s.len()) } else { s.iter().collect() };
            if !gone.is_empty() {
                out.push(("TextChanged", "delete", pre as i32, gone.len() as i32, Value::Str(shown(gone))));
            }
            if !came.is_empty() {
                out.push(("TextChanged", "insert", pre as i32, came.len() as i32, Value::Str(shown(came))));
            }
        }
        if new.caret >= 0 && self.caret != new.caret {
            out.push(("TextCaretMoved", "", new.caret, 0, Value::I32(0)));
        }
        if self.selection != new.selection {
            out.push(("TextSelectionChanged", "", 0, 0, Value::I32(0)));
        }
        out
    }
}
