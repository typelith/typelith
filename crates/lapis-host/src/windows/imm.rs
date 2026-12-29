//! IMM32 (phase one; TSF is phase two) as edits of the session's synchronous text input, the same
//! `TextInputHandler` macOS, Linux and Android drive. Pure and generic over [`Imm`], so the mapping runs on every
//! host against a fake input context; `ime.rs` is the `windows-sys` seam that implements [`Imm`] for the pump's
//! window and decodes the messages.
//!
//! - `WM_IME_COMPOSITION`: `GCS_COMPSTR` → marked text (clauses from `GCS_COMPCLAUSE` / `GCS_COMPATTR`, the caret
//!   from `GCS_CURSORPOS`), `GCS_RESULTSTR` → `insertText`, an empty composition → no marked text.
//! - The candidate and composition windows follow the marked text's first rectangle, else the caret.
//! - `WM_IME_REQUEST`: reconversion (`IMR_RECONVERTSTRING` / `IMR_CONFIRMRECONVERTSTRING`), `IMR_DOCUMENTFEED`
//!   and `IMR_QUERYCHARPOSITION` answer from the focused field's text, selection and geometry.
//! - The IME is on only for an editable, non-password session ([`Client`] posts the pump when that changes).
//! - Keys: a `WM_KEYDOWN` and the `WM_CHAR`s it produced become one [`Key`] for the shared `Router`.
#![forbid(unsafe_code)]
#![cfg_attr(not(windows), allow(dead_code))] // the request numbers and `editable` serve the seam
use lapis_edit::core::ClauseStyle;
use crate::edit_route::{cursor_rect, wants_ime, ImeClient, Key};
use crate::keys::{ALT, CONTROL};
use crate::text_edit::{handler, TextInputHandler, NOT_FOUND};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use parking_lot::Mutex;

#[cfg(windows)]
use super::keymap::caret_px;
#[cfg(not(windows))]
use crate::windows_keymap::caret_px;

// imm.h
pub(crate) const GCS_COMPSTR: u32 = 0x0008;
pub(crate) const GCS_COMPATTR: u32 = 0x0010;
pub(crate) const GCS_COMPCLAUSE: u32 = 0x0020;
pub(crate) const GCS_CURSORPOS: u32 = 0x0080;
pub(crate) const GCS_RESULTSTR: u32 = 0x0800;
/// Every `GCS_*` bit. The rest of the lParam says how to show the composition (`CS_*`).
const GCS_ANY: u32 = 0x1fbf;
pub(crate) const CS_NOMOVECARET: u32 = 0x4000;
pub(crate) const ATTR_TARGET_CONVERTED: u8 = 0x01;
pub(crate) const ATTR_TARGET_NOTCONVERTED: u8 = 0x03;
pub(crate) const IMR_RECONVERTSTRING: usize = 0x0004;
pub(crate) const IMR_CONFIRMRECONVERTSTRING: usize = 0x0005;
pub(crate) const IMR_QUERYCHARPOSITION: usize = 0x0006;
pub(crate) const IMR_DOCUMENTFEED: usize = 0x0007;
pub(crate) const ISC_SHOWUICOMPOSITIONWINDOW: u32 = 0x8000_0000;
/// `sizeof(RECONVERTSTRING)`: eight DWORDs, the string follows.
pub(crate) const RECONVERT_HEADER: usize = 32;
/// UTF-16 units of context on each side of the selection a reconversion string carries.
pub(crate) const RECONVERT_CONTEXT: u64 = 256;

/// One IMM32 input context of the pump's window, as the mapping sees it.
pub(crate) trait Imm {
    /// `ImmGetCompositionStringW` of `GCS_COMPSTR` or `GCS_RESULTSTR`.
    fn string(&self, which: u32) -> Vec<u16>;
    /// `GCS_COMPATTR`: one `ATTR_*` byte per unit of the composition.
    fn attributes(&self) -> Vec<u8>;
    /// `GCS_COMPCLAUSE`: clause boundaries in units (0, …, length).
    fn clauses(&self) -> Vec<u32>;
    /// `GCS_CURSORPOS`.
    fn cursor(&self) -> i32;
    /// `ImmSetCandidateWindow` (excluding `rect`) and `ImmSetCompositionWindow` (at its top-left); client pixels
    /// `[left, top, right, bottom]`.
    fn place(&self, rect: [i32; 4]);
    /// `ImmAssociateContextEx`: the window's default input context (true) or none (the IME is off).
    fn enable(&self, on: bool);
    /// `ImmNotifyIME(NI_COMPOSITIONSTR, CPS_CANCEL)`: the IME drops its composition.
    fn cancel(&self);
}

/// The session's handler when it is editable.
pub(crate) fn editable() -> Option<Arc<dyn TextInputHandler>> {
    handler().filter(|h| h.active() == 1)
}

/// `WM_IME_SETCONTEXT`: the lParam to pass on (no system composition window while Lapis draws the marked text).
pub(crate) fn context_flags(h: Option<&dyn TextInputHandler>, lp: isize) -> isize {
    if h.is_some_and(|h| h.active() == 1) {
        lp & !(ISC_SHOWUICOMPOSITIONWINDOW as isize)
    } else {
        lp
    }
}

/// Drops the marked text (a cancelled or emptied composition).
fn clear_marked(h: &dyn TextInputHandler) {
    if h.has_marked_text() {
        h.set_marked_text(&[], (0, 0), (NOT_FOUND, 0));
        h.unmark_text();
    }
}

/// Points the candidate and composition windows at the marked text, else the caret.
pub(crate) fn place(imm: &dyn Imm, h: &dyn TextInputHandler, scale: f64) {
    if let Some(r) = cursor_rect(h) {
        imm.place(caret_px(r, scale));
    }
}

/// `WM_IME_STARTCOMPOSITION`; true = handled (no default composition window).
fn start(imm: &dyn Imm, h: Option<&dyn TextInputHandler>, scale: f64) -> bool {
    let Some(h) = h.filter(|h| h.active() == 1) else { return false };
    place(imm, h, scale);
    true
}

/// The composition's clauses `(start, end, current)` from the boundaries and the attributes; the current clause
/// is the one whose first unit is a conversion target. One raw clause covering everything is no styling (empty).
pub(crate) fn clauses(bounds: &[u32], attrs: &[u8], len: u32) -> Vec<(u32, u32, ClauseStyle)> {
    const ATTR_CONVERTED: u8 = 0x02;
    let style = |i: u32| match attrs.get(i as usize).copied() {
        Some(ATTR_TARGET_CONVERTED | ATTR_TARGET_NOTCONVERTED) => ClauseStyle::TargetConverted,
        Some(ATTR_CONVERTED) => ClauseStyle::Converted,
        _ => ClauseStyle::Raw,
    };
    let mut out = Vec::new();
    if bounds.len() >= 2 {
        for w in bounds.windows(2) {
            let (a, b) = (w[0].min(len), w[1].min(len));
            if a < b {
                out.push((a, b, style(a)));
            }
        }
    } else if !attrs.is_empty() {
        // No clause list: runs of equal attributes.
        let mut a = 0;
        for i in 1..=len {
            if i == len || attrs.get(i as usize) != attrs.get(a as usize) {
                out.push((a, i, style(a)));
                a = i;
            }
        }
    }
    if out.len() == 1 && out[0].2 == ClauseStyle::Raw {
        out.clear();
    }
    out
}

/// The selection inside the marked text: the IME's caret unless it asks not to move it (then the composition's
/// start); without a caret, the end of the current clause, else the end.
pub(crate) fn marked_selection(flags: u32, cursor: Option<i32>, clauses: &[(u32, u32, ClauseStyle)], len: u32) -> u64 {
    if flags & CS_NOMOVECARET != 0 {
        return 0;
    }
    match cursor {
        Some(c) if c >= 0 => (c as u32).min(len) as u64,
        _ => clauses.iter().find(|c| c.2 == ClauseStyle::TargetConverted).map_or(len, |c| c.1) as u64,
    }
}

/// `WM_IME_COMPOSITION`; true = handled, which also keeps `DefWindowProc` from turning the result into
/// `WM_IME_CHAR` / `WM_CHAR` a second time.
fn composition(imm: &dyn Imm, h: Option<&dyn TextInputHandler>, flags: u32, scale: f64) -> bool {
    let Some(h) = h.filter(|h| h.active() == 1) else { return false };
    if flags & GCS_RESULTSTR != 0 {
        let text = imm.string(GCS_RESULTSTR);
        if text.is_empty() {
            clear_marked(h);
        } else {
            h.insert_text(&text, (NOT_FOUND, 0));
        }
    }
    // An IME may send only what changed: the caret, or the clause being converted. The context still has the rest.
    let part = flags & (GCS_COMPSTR | GCS_RESULTSTR) == 0
        && flags & (GCS_COMPATTR | GCS_COMPCLAUSE | GCS_CURSORPOS) != 0
        && h.has_marked_text();
    let flags = if part { flags | GCS_COMPSTR | GCS_COMPATTR | GCS_COMPCLAUSE | GCS_CURSORPOS } else { flags };
    if flags & GCS_COMPSTR != 0 {
        let text = imm.string(GCS_COMPSTR);
        if text.is_empty() {
            clear_marked(h);
        } else {
            let len = text.len() as u32;
            let attrs = if flags & GCS_COMPATTR != 0 { imm.attributes() } else { Vec::new() };
            let bounds = if flags & GCS_COMPCLAUSE != 0 { imm.clauses() } else { Vec::new() };
            let clauses = clauses(&bounds, &attrs, len);
            let cursor = (flags & GCS_CURSORPOS != 0).then(|| imm.cursor());
            let at = marked_selection(flags, cursor, &clauses, len);
            h.set_marked_clauses(&text, (at, 0), (NOT_FOUND, 0), &clauses);
        }
    } else if flags & GCS_ANY == 0 {
        // Nothing changed to anything: the composition string was cleared (Korean IMEs, a cancel).
        clear_marked(h);
    }
    place(imm, h, scale);
    true
}

/// `WM_IME_ENDCOMPOSITION`: a composition that ends without a result (Esc) leaves no marked text behind.
fn end(h: Option<&dyn TextInputHandler>) {
    if let Some(h) = h.filter(|h| h.active() == 1) {
        clear_marked(h);
    }
}

/// A `RECONVERTSTRING` as the IME reads it (`dwStrOffset` = the header; composition and target offsets in bytes
/// from the string).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Reconvert {
    pub text: Vec<u16>,
    pub comp: (u32, u32),
    pub target: (u32, u32),
}

impl Reconvert {
    pub(crate) fn to_bytes(&self) -> Vec<u8> {
        let size = RECONVERT_HEADER + self.text.len() * 2;
        let words = [
            size as u32,
            0,
            self.text.len() as u32,
            RECONVERT_HEADER as u32,
            self.comp.1,
            self.comp.0 * 2,
            self.target.1,
            self.target.0 * 2,
        ];
        let mut out = Vec::with_capacity(size);
        words.iter().for_each(|w| out.extend_from_slice(&w.to_le_bytes()));
        self.text.iter().for_each(|u| out.extend_from_slice(&u.to_le_bytes()));
        out
    }
    /// The IME's (possibly adjusted) buffer; `None` when its fields do not fit inside it.
    pub(crate) fn from_bytes(b: &[u8]) -> Option<Self> {
        let word = |i: usize| b.get(i * 4..i * 4 + 4).map(|w| u32::from_le_bytes([w[0], w[1], w[2], w[3]]));
        let (size, len, off) = (word(0)? as usize, word(2)? as usize, word(3)? as usize);
        let end = off.checked_add(len.checked_mul(2)?)?;
        if size > b.len() || end > size || off < RECONVERT_HEADER {
            return None;
        }
        let text = b[off..end].as_chunks::<2>().0.iter().map(|u| u16::from_le_bytes(*u)).collect();
        let range = |l: u32, o: u32| -> Option<(u32, u32)> {
            (o.is_multiple_of(2) && (o / 2) as usize + l as usize <= len).then_some((o / 2, l))
        };
        Some(Reconvert { text, comp: range(word(4)?, word(5)?)?, target: range(word(6)?, word(7)?)? })
    }
}

/// `IMR_RECONVERTSTRING` (`feed` false: only without marked text, around the selection) or `IMR_DOCUMENTFEED`
/// (around the marked text, else the selection): the string and its document offset.
pub(crate) fn reconvert(h: &dyn TextInputHandler, feed: bool) -> Option<(Reconvert, u64)> {
    if h.active() != 1 || (!feed && h.has_marked_text()) {
        return None;
    }
    let (loc, len) = if feed && h.has_marked_text() { h.marked_range() } else { h.selected_range() };
    if loc == NOT_FOUND {
        return None;
    }
    let start = loc.saturating_sub(RECONVERT_CONTEXT);
    let want = (loc - start).saturating_add(len).saturating_add(RECONVERT_CONTEXT);
    let (text, (base, got)) = h.substring(start, want)?;
    if text.is_empty() || base > loc || loc + len > base + got {
        return None;
    }
    let at = ((loc - base) as u32, len as u32);
    Some((Reconvert { text, comp: at, target: at }, base))
}

/// `IMR_CONFIRMRECONVERTSTRING`: the text is still what we sent at `base`; select the range the IME settled on
/// (its composition replaces the selection next).
pub(crate) fn confirm(h: &dyn TextInputHandler, r: &Reconvert, base: u64) -> bool {
    if h.active() != 1 || h.has_marked_text() {
        return false;
    }
    match h.substring(base, r.text.len() as u64) {
        Some((now, (at, _))) if at == base && now == r.text => {}
        _ => return false,
    }
    let a = base + r.comp.0 as u64;
    h.set_selected_range(a, a + r.comp.1 as u64)
}

/// An `IMECHARPOSITION` answer in client pixels: the character's top-left, its line height, the document rect.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct CharPos {
    pub pt: [i32; 2],
    pub line_height: i32,
    pub document: [i32; 4],
}

/// `IMR_QUERYCHARPOSITION`: the `n`th unit of the marked text (without one, of the selection; `n` 0 is the caret,
/// as RichEdit answers).
pub(crate) fn char_position(h: &dyn TextInputHandler, n: u32, scale: f64) -> Option<CharPos> {
    if h.active() != 1 {
        return None;
    }
    let rect = if h.has_marked_text() {
        let (loc, len) = h.marked_range();
        if n as u64 >= len.max(1) {
            return None;
        }
        h.first_rect(loc + n as u64, 1)?.0
    } else if n == 0 {
        h.caret_rect().or_else(|| h.first_rect(NOT_FOUND, 0).map(|r| r.0))?
    } else {
        let (loc, _) = h.selected_range();
        h.first_rect(loc.checked_add(n as u64)?, 1)?.0
    };
    let [l, t, _, b] = caret_px(rect, scale);
    let document = h.visible_rect().map(|v| caret_px(v, scale)).unwrap_or([l, t, l + 1, b]);
    Some(CharPos { pt: [l, t], line_height: b - t, document })
}

/// A `WM_KEYDOWN` as the shared `Router` sees it: `id` from the keymap, `text` the `WM_CHAR`s it produced. A key
/// that gives text with Ctrl+Alt down is AltGr and routes as text (Linux's ISO_Level3 is no Ctrl+Alt); `base` is
/// the Latin letter or digit of a VK so Ctrl shortcuts work on any layout.
pub(crate) fn key(id: u32, mods: u32, vk: u32, text: &[u16]) -> Key {
    let ch = char::decode_utf16(text.iter().copied()).next().and_then(Result::ok).filter(|c| !c.is_control());
    let mods = if ch.is_some() && mods & (CONTROL | ALT) == CONTROL | ALT { mods & !(CONTROL | ALT) } else { mods };
    let base = match vk {
        0x30..=0x39 | 0x41..=0x5A => (vk as u8).to_ascii_lowercase() as u32,
        _ => char::from_u32(id).filter(|c| !c.is_control()).map_or(0, |c| c.to_lowercase().next().unwrap_or(c) as u32),
    };
    Key { id, mods, text: if ch.is_some() { text.into() } else { Default::default() }, base, x11: None, code: 0 }
}

/// The IME on, and what TSF and the candidate window show of the field: they are told when any of it changes.
#[derive(PartialEq)]
struct Wanted {
    on: bool,
    sid: u64,
    /// Replacing a letter by another leaves the selection where it was.
    revision: u64,
    selection: ((u64, u64), bool),
    /// Where the marked text is (points), if any.
    at: Option<[u64; 4]>,
}

/// The router's view of IMM32 for the open window. `post` posts `WM_LITH_IME` to the pump, which runs [`sync`]
/// and hands out the keys TS has answered for.
pub(crate) struct Client {
    /// What the pump was last asked for.
    wanted: Mutex<Option<Wanted>>,
    cancel: AtomicBool,
    /// The session that the input context's composition is for. The focus can go to another one before the pump cancels it.
    owner: Mutex<Option<u64>>,
    post: Box<dyn Fn() + Send + Sync>,
}

impl Client {
    pub(crate) fn new(post: Box<dyn Fn() + Send + Sync>) -> Self {
        Client { wanted: Mutex::default(), cancel: AtomicBool::new(false), owner: Mutex::new(None), post }
    }
    /// Whether the composition is another session's: its text is there already, as ordinary text, and none of it is for `h`.
    fn foreign(&self, h: Option<&dyn TextInputHandler>) -> bool {
        self.owner.lock().is_some_and(|o| o != h.map_or(0, |h| h.active_session()))
    }
    /// `WM_IME_STARTCOMPOSITION`: see [`start`].
    pub(crate) fn start(&self, imm: &dyn Imm, h: Option<&dyn TextInputHandler>, scale: f64) -> bool {
        *self.owner.lock() = h.filter(|h| h.active() == 1).map(|h| h.active_session());
        start(imm, h, scale)
    }
    /// `WM_IME_COMPOSITION`: see [`composition`].
    pub(crate) fn composition(&self, imm: &dyn Imm, h: Option<&dyn TextInputHandler>, flags: u32, scale: f64) -> bool {
        self.foreign(h) || composition(imm, h, flags, scale)
    }
    /// `WM_IME_ENDCOMPOSITION`: see [`end`].
    pub(crate) fn end(&self, h: Option<&dyn TextInputHandler>) {
        if !self.foreign(h) { end(h); }
        *self.owner.lock() = None;
    }
    /// [`sync`], with the cancel request that the pump took. The cancel sends the last messages of the composition.
    pub(crate) fn sync(&self, imm: &dyn Imm, cancel: bool, applied: &mut Option<bool>, scale: f64) {
        sync(imm, cancel, applied, scale);
        if cancel { *self.owner.lock() = None; }
    }
    /// Takes the cancel request (the pump, before re-syncing).
    pub(crate) fn take_cancel(&self) -> bool {
        self.cancel.swap(false, Ordering::AcqRel)
    }
}

impl ImeClient for Client {
    /// Focus, the session or its geometry changed (and once per frame): post the pump when what it should apply did.
    fn update(&self) {
        let h = handler();
        let on = wants_ime(h.as_deref());
        let (sid, revision, selection) = h.as_ref().map_or_else(Default::default, |h| {
            (h.active_session(), h.text_revision(), (h.selected_range(), h.selection_backward()))
        });
        let at = h.filter(|h| on && h.has_marked_text()).and_then(|h| cursor_rect(&*h)).map(|r| r.map(f64::to_bits));
        let new = Some(Wanted { on, sid, revision, selection, at });
        let mut w = self.wanted.lock();
        if *w != new {
            *w = new;
            drop(w);
            self.wake();
        }
    }
    /// Our side dropped the composition (blur, a forced rewrite): the IME drops its own.
    /// The pump does it later. A commit of the same composition that comes before that goes in, and the text has it twice:
    /// IMM has no number to tell it by, as XIM and text-input-v3 have.
    fn reset(&self) {
        self.cancel.store(true, Ordering::Release);
        self.wake();
    }
    /// Everything the pump has to look at comes through here. The message stays in its queue until it does.
    fn wake(&self) {
        (self.post)();
    }
}

/// `WM_LITH_IME` on the pump: cancel a composition our side dropped, switch the IME for the focused field, and
/// move the candidate window with the marked text. `applied` is the pump's last `enable`.
fn sync(imm: &dyn Imm, cancel: bool, applied: &mut Option<bool>, scale: f64) {
    if cancel {
        imm.cancel();
    }
    let h = handler();
    let on = wants_ime(h.as_deref());
    if *applied != Some(on) {
        imm.enable(on);
        *applied = Some(on);
    }
    if let Some(h) = h.filter(|h| on && h.has_marked_text()) {
        place(imm, &*h, scale);
    }
}

#[cfg(all(test, target_os = "linux"))]
#[path = "imm_tests.rs"]
mod tests;
