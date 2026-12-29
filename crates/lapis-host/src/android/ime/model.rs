//! An Android `InputConnection` over the session's synchronous text input (`TextInputHandler`, lapis's
//! `MainEditState`), as pure functions: the IC edits and queries in UTF-16 offsets (Java's), the field's keyboard
//! traits as an `EditorInfo`, and what the View must tell the `InputMethodManager` after a change (selection,
//! composing region, restart / show / hide, `CursorAnchorInfo`). The firmware's `LapisInput` is a thin shell over it.
//!
//! Every function answers at once from T0's state (the handler's own lock, held for one call; T1 never holds it
//! while waiting), so an IC call on the UI thread never waits for the UI worker. Built and tested on the host.
#![forbid(unsafe_code)]

use crate::text_edit::{LithTextTraits, TextInputHandler, NOT_FOUND};
use lapis_edit::keymap::EditIntent;

/// `android.text.InputType`.
pub mod input_type {
    pub const CLASS_TEXT: i32 = 1;
    pub const CLASS_NUMBER: i32 = 2;
    pub const CLASS_PHONE: i32 = 3;
    pub const TEXT_VARIATION_URI: i32 = 0x10;
    pub const TEXT_VARIATION_EMAIL_ADDRESS: i32 = 0x20;
    pub const TEXT_VARIATION_PERSON_NAME: i32 = 0x60;
    pub const TEXT_VARIATION_POSTAL_ADDRESS: i32 = 0x70;
    pub const TEXT_VARIATION_PASSWORD: i32 = 0x80;
    pub const NUMBER_VARIATION_PASSWORD: i32 = 0x10;
    pub const NUMBER_FLAG_DECIMAL: i32 = 0x2000;
    pub const TEXT_FLAG_CAP_CHARACTERS: i32 = 0x1000;
    pub const TEXT_FLAG_CAP_WORDS: i32 = 0x2000;
    pub const TEXT_FLAG_CAP_SENTENCES: i32 = 0x4000;
    pub const TEXT_FLAG_AUTO_CORRECT: i32 = 0x8000;
    pub const TEXT_FLAG_MULTI_LINE: i32 = 0x20000;
    pub const TEXT_FLAG_NO_SUGGESTIONS: i32 = 0x80000;
}

/// `android.view.inputmethod.EditorInfo.IME_*`.
pub mod ime_options {
    pub const ACTION_UNSPECIFIED: i32 = 0;
    pub const ACTION_NONE: i32 = 1;
    pub const ACTION_GO: i32 = 2;
    pub const ACTION_SEARCH: i32 = 3;
    pub const ACTION_SEND: i32 = 4;
    pub const ACTION_NEXT: i32 = 5;
    pub const ACTION_DONE: i32 = 6;
    pub const ACTION_PREVIOUS: i32 = 7;
    pub const FLAG_NO_PERSONALIZED_LEARNING: i32 = 0x0100_0000;
    pub const FLAG_NO_FULLSCREEN: i32 = 0x0200_0000;
    pub const FLAG_NO_EXTRACT_UI: i32 = 0x1000_0000;
    pub const FLAG_NO_ENTER_ACTION: i32 = 0x4000_0000;
}

/// The arrays the firmware and the natives exchange (LapisInput.java mirrors every value; the tests hold the two in
/// step, so a slot only Java reads is still named here).
#[cfg_attr(not(test), allow(dead_code))]
pub mod wire {
    /// `nativeEditor(int[] out)`: inputType, imeOptions, initialSelStart, initialSelEnd.
    pub const INPUT_TYPE: usize = 0;
    pub const IME_OPTIONS: usize = 1;
    pub const SEL_START: usize = 2;
    pub const SEL_END: usize = 3;
    pub const EDITOR_LEN: usize = 4;
    /// `update(int[] state, …)`: what to do, then the selection and composing region (-1: none).
    pub const OPS: usize = 0;
    pub const STATE_SEL_START: usize = 1;
    pub const STATE_SEL_END: usize = 2;
    pub const COMP_START: usize = 3;
    pub const COMP_END: usize = 4;
    pub const STATE_LEN: usize = 5;
    /// `OPS` bits, applied in this order: hide, restart, show, updateSelection, updateCursorAnchorInfo.
    pub const HIDE: i32 = 1;
    pub const RESTART: i32 = 2;
    pub const SHOW: i32 = 4;
    pub const SELECTION: i32 = 8;
    pub const ANCHOR: i32 = 16;
    /// `update(…, float[] anchor, …)` in window points: the insertion marker, then `count` character boxes
    /// (left, top, right, bottom) of the composing text from its start.
    pub const MARKER_X: usize = 0;
    pub const MARKER_TOP: usize = 1;
    pub const MARKER_BASELINE: usize = 2;
    pub const MARKER_BOTTOM: usize = 3;
    pub const MARKER_FLAGS: usize = 4;
    pub const BOUNDS_COUNT: usize = 5;
    pub const BOUNDS: usize = 6;
    /// `nativeExtracted(int[] out, int max)`: startOffset, selectionStart, selectionEnd (relative), flags.
    pub const X_START: usize = 0;
    pub const X_SEL_START: usize = 1;
    pub const X_SEL_END: usize = 2;
    pub const X_FLAGS: usize = 3;
    pub const EXTRACTED_LEN: usize = 4;
    /// `nativeText(int which, int n)`.
    pub const BEFORE: i32 = 0;
    pub const AFTER: i32 = 1;
    pub const SELECTED: i32 = 2;
    /// `nativeBatch(int op)`.
    pub const BATCH_BEGIN: i32 = 1;
    pub const BATCH_END: i32 = -1;
    /// `nativeCommand(int op)`: index into `text_edit::COMMANDS` (copy, cut, paste, selectAll, undo, redo).
    pub const COMMAND_COUNT: i32 = 6;
}

/// `CursorAnchorInfo.FLAG_HAS_VISIBLE_REGION`.
pub const FLAG_HAS_VISIBLE_REGION: i32 = 1;
/// `ExtractedText.FLAG_SINGLE_LINE`.
pub const EXTRACTED_SINGLE_LINE: i32 = 1;
/// `InputConnection.CURSOR_UPDATE_IMMEDIATE` / `CURSOR_UPDATE_MONITOR`.
pub const CURSOR_UPDATE_IMMEDIATE: i32 = 1;
pub const CURSOR_UPDATE_MONITOR: i32 = 2;
/// At most this many composing characters get a box in `CursorAnchorInfo`.
const MAX_BOUNDS: u64 = 64;
/// `getExtractedText` without a `hintMaxChars`: at most this many units around the selection.
const EXTRACT_DEFAULT: u64 = 10_000;

fn units(h: &dyn TextInputHandler, loc: u64, len: u64) -> Vec<u16> {
    if len == 0 {
        return Vec::new();
    }
    h.substring(loc, len).map(|(t, _)| t).unwrap_or_default()
}

/// The field's length in UTF-16 units.
pub fn text_len(h: &dyn TextInputHandler) -> u64 {
    h.text_len()
}

/// The selection as (start, end), `None` without an editable session.
pub fn selection(h: &dyn TextInputHandler) -> Option<(u64, u64)> {
    if h.active() == 0 {
        return None;
    }
    let (loc, len) = h.selected_range();
    (loc != NOT_FOUND).then_some((loc, loc + len))
}

/// The composing region as (start, end).
pub fn composing(h: &dyn TextInputHandler) -> Option<(u64, u64)> {
    if !h.has_marked_text() {
        return None;
    }
    let (loc, len) = h.marked_range();
    (loc != NOT_FOUND).then_some((loc, loc + len))
}

/// Android's `newCursorPosition` → the caret relative to the start of `len` new units (may fall outside them).
fn cursor_in(len: u64, new_cursor: i32) -> i64 {
    if new_cursor > 0 { len as i64 + new_cursor as i64 - 1 } else { new_cursor as i64 }
}

/// Replaces the composing region, else the selection. The edit core takes empty text without a range as nothing to do
/// (AppKit's meaning), so a selection that goes away is named. Without one there is nothing to tell a document's editor.
fn replace(h: &dyn TextInputHandler, text: &[u16]) {
    let range = match selection(h) {
        Some((s, e)) if text.is_empty() && !h.has_marked_text() => {
            if s == e {
                return;
            }
            (s, e - s)
        }
        _ => (NOT_FOUND, 0),
    };
    // Return on a soft keyboard comes as the text of a line break. A control character alone is left to TS, so the field
    // takes it as the Enter command.
    if text == [10] && !h.has_marked_text() {
        h.key_edit(EditIntent::InsertNewline, &[], false);
        return;
    }
    h.insert_text(text, range);
}

/// `setComposingText`: replaces the composing region (else the selection) and keeps it composing. The caret stays
/// inside the composition (the edit core commits a composition the caret leaves).
pub fn set_composing_text(h: &dyn TextInputHandler, text: &[u16], new_cursor: i32) -> bool {
    if h.active() != 1 {
        return false;
    }
    if text.is_empty() {
        replace(h, &[]);
        return true;
    }
    let n = text.len() as u64;
    let caret = cursor_in(n, new_cursor).clamp(0, n as i64) as u64;
    h.set_marked_text(text, (caret, 0), (NOT_FOUND, 0));
    true
}

/// `commitText`: replaces the composing region (else the selection), ends composing, then places the caret.
pub fn commit_text(h: &dyn TextInputHandler, text: &[u16], new_cursor: i32) -> bool {
    if h.active() != 1 {
        return false;
    }
    let Some((s, _)) = composing(h).or_else(|| selection(h)) else { return false };
    replace(h, text);
    if new_cursor != 1 {
        let to = (s as i64 + cursor_in(text.len() as u64, new_cursor)).clamp(0, text_len(h) as i64) as u64;
        h.set_selected_range(to, to);
    }
    true
}

/// `setComposingRegion`: marks existing text as the composition without changing it (an empty range finishes it).
pub fn set_composing_region(h: &dyn TextInputHandler, start: i32, end: i32) -> bool {
    if h.active() != 1 {
        return false;
    }
    let len = text_len(h);
    let (a, b) = ((start.min(end).max(0) as u64).min(len), (start.max(end).max(0) as u64).min(len));
    if a == b {
        return finish_composing(h);
    }
    h.mark_existing(a, b - a)
}

/// `finishComposingText`: commits the composition as it is. The selection stays where it was.
pub fn finish_composing(h: &dyn TextInputHandler) -> bool {
    if h.active() == 0 {
        return false;
    }
    if h.has_marked_text() {
        h.finish_composing();
    }
    true
}

/// UTF-16 units of the first `n` code points of `t` (a lone surrogate counts as one).
fn code_points_forward(t: &[u16], n: u64) -> u64 {
    let (mut i, mut k) = (0usize, 0u64);
    while i < t.len() && k < n {
        let pair = (0xD800..0xDC00).contains(&t[i]) && t.get(i + 1).is_some_and(|u| (0xDC00..0xE000).contains(u));
        i += if pair { 2 } else { 1 };
        k += 1;
    }
    i as u64
}

/// UTF-16 units of the last `n` code points of `t`.
fn code_points_back(t: &[u16], n: u64) -> u64 {
    let (mut i, mut k) = (t.len(), 0u64);
    while i > 0 && k < n {
        let pair = i >= 2 && (0xDC00..0xE000).contains(&t[i - 1]) && (0xD800..0xDC00).contains(&t[i - 2]);
        i -= if pair { 2 } else { 1 };
        k += 1;
    }
    (t.len() - i) as u64
}

/// `deleteSurroundingText` (`code_points`: `…InCodePoints`): deletes `before` before the selection start and
/// `after` after its end, never the selection itself; the edit core commits a composition first and widens the ranges
/// to grapheme clusters.
pub fn delete_surrounding(h: &dyn TextInputHandler, before: i32, after: i32, code_points: bool) -> bool {
    if h.active() != 1 || before < 0 || after < 0 {
        return false;
    }
    finish_composing(h);
    let Some((s, e)) = selection(h) else { return false };
    let (mut before, mut after) = (before as u64, after as u64);
    if code_points {
        after = code_points_forward(&units(h, e, after.saturating_mul(2)), after);
        let from = s.saturating_sub(before.saturating_mul(2));
        before = code_points_back(&units(h, from, s - from), before);
    }
    h.delete_surrounding(before, after);
    true
}

/// `setSelection` (clamped to the text; the edit core commits a composition the selection leaves).
pub fn set_selection(h: &dyn TextInputHandler, start: i32, end: i32) -> bool {
    if h.active() == 0 {
        return false;
    }
    let len = text_len(h) as i64;
    let (a, b) = ((start as i64).clamp(0, len) as u64, (end as i64).clamp(0, len) as u64);
    h.set_selected_range(a, b)
}

/// `getTextBeforeCursor` / `getTextAfterCursor` / `getSelectedText` (`None`: Java null).
pub fn text(h: &dyn TextInputHandler, which: i32, n: i32) -> Option<Vec<u16>> {
    let (s, e) = selection(h)?;
    let n = n.max(0) as u64;
    match which {
        wire::BEFORE => {
            let from = s.saturating_sub(n);
            Some(units(h, from, s - from))
        }
        wire::AFTER => Some(units(h, e, n)),
        wire::SELECTED if e > s => Some(units(h, s, e - s)),
        _ => None,
    }
}

/// `getExtractedText`: the text (or a window of at most `max` units around the selection) and its offsets.
pub fn extracted(h: &dyn TextInputHandler, max: i32) -> Option<(Vec<u16>, [i32; wire::EXTRACTED_LEN])> {
    let (s, e) = selection(h)?;
    let len = text_len(h);
    let max = if max > 0 { max as u64 } else { EXTRACT_DEFAULT };
    let (start, t) = if len <= max {
        (0, units(h, 0, len))
    } else {
        let sel_len = e.saturating_sub(s);
        let raw_start = if sel_len <= max {
            s.saturating_sub((max - sel_len) / 2).min(len - max)
        } else {
            s.min(len - max)
        };
        let raw_end = (raw_start + max).min(len);
        let fetch_start = raw_start.saturating_sub(1);
        let fetch_end = (raw_end + 1).min(len);
        let buf = units(h, fetch_start, fetch_end - fetch_start);
        let splits_pair = |idx: usize| -> bool {
            idx > 0
                && idx < buf.len()
                && (0xD800..=0xDBFF).contains(&buf[idx - 1])
                && (0xDC00..=0xDFFF).contains(&buf[idx])
        };
        let mut i0 = (raw_start - fetch_start) as usize;
        let mut i1 = ((raw_end - fetch_start) as usize).min(buf.len());
        if splits_pair(i0) {
            i0 = (i0 + 1).min(i1);
        }
        if splits_pair(i1) {
            i1 = i1.saturating_sub(1).max(i0);
        }
        (fetch_start + i0 as u64, buf[i0..i1].to_vec())
    };
    let single = h.traits().is_none_or(|t| t.flags & 2 == 0);
    let flags = if single { EXTRACTED_SINGLE_LINE } else { 0 };
    let n = t.len() as u64;
    let rel = |p: u64| p.saturating_sub(start).min(n) as i32;
    Some((t, [start as i32, rel(s), rel(e), flags]))
}

/// The field's traits (UIKit raw values, lapis-edit `ios::Traits::from_attrs`) as `EditorInfo.inputType` /
/// `imeOptions`.
pub fn editor_fields(t: &LithTextTraits) -> (i32, i32) {
    use input_type::*;
    // lapis-edit `ios::keyboard_type` / `return_key` / `content_type`
    let (secure, multiline) = (t.flags & 1 != 0, t.flags & 2 != 0);
    let mut ty = match t.keyboard_type {
        3 => CLASS_TEXT | TEXT_VARIATION_URI,
        4 | 11 => CLASS_NUMBER,
        5 => CLASS_PHONE,
        7 => CLASS_TEXT | TEXT_VARIATION_EMAIL_ADDRESS,
        8 => CLASS_NUMBER | NUMBER_FLAG_DECIMAL,
        _ => CLASS_TEXT,
    };
    if ty == CLASS_TEXT {
        ty |= match t.content_type {
            5 => TEXT_VARIATION_EMAIL_ADDRESS,
            8 => TEXT_VARIATION_URI,
            7 | 12 | 13 | 17 => TEXT_VARIATION_PERSON_NAME,
            9 | 10 | 14 | 15 => TEXT_VARIATION_POSTAL_ADDRESS,
            _ => 0,
        };
    }
    if secure {
        ty = if ty & 0xf == CLASS_NUMBER { CLASS_NUMBER | NUMBER_VARIATION_PASSWORD } else { CLASS_TEXT | TEXT_VARIATION_PASSWORD };
    }
    if ty & 0xf == CLASS_TEXT {
        ty |= match t.autocapitalization {
            1 => TEXT_FLAG_CAP_WORDS,
            2 => TEXT_FLAG_CAP_SENTENCES,
            3 => TEXT_FLAG_CAP_CHARACTERS,
            _ => 0,
        };
        ty |= match t.autocorrection {
            1 if !secure => TEXT_FLAG_NO_SUGGESTIONS,
            2 => TEXT_FLAG_AUTO_CORRECT,
            _ => 0,
        };
        if multiline {
            ty |= TEXT_FLAG_MULTI_LINE;
        }
    }
    use ime_options::*;
    let action = match t.return_key {
        1 => ACTION_GO,
        4 => ACTION_NEXT,
        6 => ACTION_SEARCH,
        7 => ACTION_SEND,
        9 => ACTION_DONE,
        _ if multiline => ACTION_NONE | FLAG_NO_ENTER_ACTION,
        _ => ACTION_UNSPECIFIED,
    };
    // The surface is no TextView an extract UI could mirror: keep the app visible above the keyboard.
    let mut opts = action | FLAG_NO_EXTRACT_UI | FLAG_NO_FULLSCREEN;
    if secure {
        opts |= FLAG_NO_PERSONALIZED_LEARNING;
    }
    (ty, opts)
}

/// `onCreateInputConnection`'s `EditorInfo`, `None` without an editable session (the View is then no text editor).
pub fn editor_info(h: &dyn TextInputHandler) -> Option<[i32; wire::EDITOR_LEN]> {
    if h.active() != 1 {
        return None;
    }
    let (ty, opts) = editor_fields(&h.traits().unwrap_or_default());
    let (s, e) = selection(h).unwrap_or((0, 0));
    Some([ty, opts, s as i32, e as i32])
}

/// What the View last told (or must tell) the input method.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct State {
    /// An editable session (the keyboard is up for it)
    pub editable: bool,
    /// The session (a change while editable restarts the input)
    pub session: u64,
    /// Monotonic ticket bumped by explicit focus / pointer-press show requests
    pub show_ticket: u64,
    pub revision: u64,
    pub traits: Option<LithTextTraits>,
    pub sel: (i32, i32),
    /// -1, -1: no composition
    pub comp: (i32, i32),
    /// The insertion marker and the composing characters' boxes (`wire::MARKER_X …`), window points
    pub anchor: Vec<f32>,
}

/// The session's state now (`h`: the session's handler, if any).
pub fn state(h: Option<&dyn TextInputHandler>) -> State {
    let Some(h) = h.filter(|h| h.active() == 1) else { return State::default() };
    let (s, e) = selection(h).unwrap_or((0, 0));
    let (cs, ce) = composing(h).map_or((-1, -1), |(a, b)| (a as i32, b as i32));
    State {
        editable: true,
        session: h.active_session(),
        show_ticket: crate::text_edit::show_ticket(),
        revision: h.text_revision(),
        traits: h.traits(),
        sel: (s as i32, e as i32),
        comp: (cs, ce),
        anchor: anchor(h),
    }
}

fn anchor(h: &dyn TextInputHandler) -> Vec<f32> {
    let mut a = vec![0f32; wire::BOUNDS];
    if let Some([x, y, _, ht]) = h.caret_rect() {
        let (x, y, ht) = (x as f32, y as f32, ht as f32);
        a[wire::MARKER_X] = x;
        a[wire::MARKER_TOP] = y;
        a[wire::MARKER_BASELINE] = y + ht;
        a[wire::MARKER_BOTTOM] = y + ht;
        a[wire::MARKER_FLAGS] = FLAG_HAS_VISIBLE_REGION as f32;
    }
    if let Some((cs, ce)) = composing(h) {
        let n = (ce - cs).min(MAX_BOUNDS);
        for i in 0..n {
            let Some(([x, y, w, ht], _)) = h.first_rect(cs + i, 1) else { break };
            a.extend([x as f32, y as f32, (x + w) as f32, (y + ht) as f32]);
        }
        a[wire::BOUNDS_COUNT] = ((a.len() - wire::BOUNDS) / 4) as f32;
    }
    a
}

/// The `update` to send to move the input method from `sent` to `now`: `force_restart` after our side dropped a
/// composition, `anchor` when the IME monitors the cursor (or asked once). `None`: nothing to say.
pub fn plan(sent: &State, now: &State, force_restart: bool, anchor: bool) -> Option<[i32; wire::STATE_LEN]> {
    let mut ops = 0;
    match (sent.editable, now.editable) {
        (false, true) => ops |= wire::RESTART | wire::SHOW | wire::SELECTION,
        (true, false) => ops |= wire::HIDE | wire::RESTART,
        (true, true) => {
            if sent.session != now.session || sent.traits != now.traits || force_restart {
                ops |= wire::RESTART | wire::SELECTION;
            } else if sent.sel != now.sel || sent.comp != now.comp || sent.revision != now.revision {
                ops |= wire::SELECTION;
            }
            if sent.session != now.session || sent.show_ticket != now.show_ticket {
                ops |= wire::SHOW;
            }
        }
        (false, false) => {}
    }
    if now.editable && anchor && (ops & wire::SELECTION != 0 || sent.anchor != now.anchor) {
        ops |= wire::ANCHOR;
    }
    (ops != 0).then_some([ops, now.sel.0, now.sel.1, now.comp.0, now.comp.1])
}

#[cfg(test)]
mod model_tests {
    use super::*;

    #[test]
    fn show_ticket_and_session_switch_wake_soft_keyboard() {
        let none = State::default();
        let on = State { editable: true, session: 1, show_ticket: 1, sel: (2, 2), comp: (-1, -1), ..State::default() };
        assert_eq!(plan(&none, &on, false, false), Some([wire::RESTART | wire::SHOW | wire::SELECTION, 2, 2, -1, -1]));
        assert_eq!(plan(&on, &on, false, false), None);

        // Tapping the same caret position after Back hid the keyboard increments show_ticket alone.
        let retapped = State { show_ticket: 2, ..on.clone() };
        assert_eq!(plan(&on, &retapped, false, false), Some([wire::SHOW, 2, 2, -1, -1]));

        // Tapping a different caret position in the same field emits both SHOW and SELECTION.
        let tapped_elsewhere = State { show_ticket: 2, sel: (4, 4), ..on.clone() };
        assert_eq!(plan(&on, &tapped_elsewhere, false, false), Some([wire::SHOW | wire::SELECTION, 4, 4, -1, -1]));

        // Switching from one editable session to another (e.g. Title <TextArea> -> Body SurfaceSession) emits RESTART | SHOW | SELECTION.
        let other_session = State { session: 2, ..on.clone() };
        assert_eq!(plan(&on, &other_session, false, false), Some([wire::RESTART | wire::SHOW | wire::SELECTION, 2, 2, -1, -1]));

        // Trait changes or composition-drop restarts without a new show_ticket do not force SHOW.
        let changed_traits = State { traits: Some(LithTextTraits { keyboard_type: 7, ..Default::default() }), ..on.clone() };
        assert_eq!(plan(&on, &changed_traits, false, false), Some([wire::RESTART | wire::SELECTION, 2, 2, -1, -1]));
        assert_eq!(plan(&on, &on, true, false), Some([wire::RESTART | wire::SELECTION, 2, 2, -1, -1]));
    }
}
