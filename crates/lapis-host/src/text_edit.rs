//! Text input at the platform boundary. Snapshot the registered endpoint before
//! entering AppKit or UIKit, which can synchronously re-enter the handler.
use lapis_edit::core::ClauseStyle;
use crate::session::current;
use std::sync::Arc;
use parking_lot::Mutex;

/// AppKit's `NSNotFound`.
pub const NOT_FOUND: u64 = i64::MAX as u64;

/// Key attribute bits (`flags` of [`TextInputHandler::route`], read from `NSEvent` by the glue).
pub const KEY_PRINTABLE: u32 = 1;
pub const KEY_SHIFT: u32 = 2;
pub const MOD_NON_TEXT: u32 = 4;
pub const MOD_WORD: u32 = 8;
pub const MOD_SHORTCUT: u32 = 16;
pub const KEY_FN: u32 = 32;
pub const KEY_IME_SOURCE: u32 = 64;
pub const KEY_QUEUED: u32 = 128;

/// Routing result ([`TextInputHandler::route`]): 0 to TS, 1 input method, 2 ask TS first, [`ROUTE_COMMAND`] + k run [`COMMANDS`]`[k]`.
pub const ROUTE_TS: u32 = 0;
pub const ROUTE_IME: u32 = 1;
pub const ROUTE_ASK_TS: u32 = 2;
pub const ROUTE_COMMAND: u32 = 16;
pub use lapis_edit::keymap::EditIntent;
pub const COMMANDS: [EditIntent; 6] = [
    EditIntent::Copy, EditIntent::Cut, EditIntent::Paste, EditIntent::SelectAll, EditIntent::Undo, EditIntent::Redo,
];

#[cfg(any(windows, target_os = "linux"))]
pub enum TsfEdit<'a> { Select, Preedit(&'a [u16]), Insert(&'a [u16]) }

/// The text input implementation on Main (registered by `crates/lapis`). Methods are all called on the platform main thread and must answer at once without waiting on other threads.
pub trait TextInputHandler: Send + Sync {
    /// 0 no session, 1 editable, 2 read-only
    fn active(&self) -> u32;
    fn has_marked_text(&self) -> bool;
    fn marked_range(&self) -> (u64, u64);
    fn selected_range(&self) -> (u64, u64);
    /// Total document length (UTF-16 code units); 0 without an active session.
    fn text_len(&self) -> u64 {
        self.substring(0, i64::MAX as u64).map_or(0, |(t, (loc, len))| (loc + len).max(t.len() as u64))
    }
    fn substring(&self, loc: u64, len: u64) -> Option<(Vec<u16>, (u64, u64))>;
    fn set_marked_text(&self, text: &[u16], sel: (u64, u64), repl: (u64, u64));
    fn insert_text(&self, text: &[u16], repl: (u64, u64));
    #[cfg(any(windows, target_os = "linux"))]
    fn tsf_write(&self, sid: u64, before: &[u16], a: u32, b: u32, edit: TsfEdit<'_>) -> bool {
        if self.active_session() != sid || self.text_len() != before.len() as u64 || self.substring(0, i32::MAX as u64).map(|s| s.0).unwrap_or_default() != before { return false; }
        match edit {
            TsfEdit::Select => return self.set_selected_range(a.into(), b.into()),
            TsfEdit::Preedit(text) => self.replace_preedit(a, b, text),
            TsfEdit::Insert(text) => self.insert_text(text, (a.into(), (b - a).into())),
        }
        true
    }
    fn unmark_text(&self);
    /// Ends composing, moving neither text nor selection (Android `finishComposingText`)
    fn finish_composing(&self) {
        self.unmark_text();
    }
    /// [`lapis_edit::surface::MainEditState::key_edit`], in one step: an input method on another thread cannot mark a word in
    /// between.
    fn key_edit(&self, intent: EditIntent, text: &[u16], in_text: bool) -> bool {
        let _ = in_text;
        if intent == EditIntent::InsertText {
            self.insert_text(text, (NOT_FOUND, 0));
            return true;
        }
        self.intent(Some(intent))
    }
    #[cfg(any(windows, target_os = "linux"))]
    fn replace_preedit(&self, start: u32, end: u32, text: &[u16]) {
        self.set_marked_text(text, (text.len() as u64, 0), (start as u64, (end - start) as u64));
    }
    #[cfg(windows)]
    fn resize_preedit(&self, start: u32, end: u32) -> bool {
        self.mark_existing(start as u64, (end - start) as u64)
    }
    #[cfg(windows)]
    fn style_preedit(&self, _clauses: &[(u32, u32, ClauseStyle)]) {}
    #[cfg(any(windows, target_os = "macos", test))]
    /// Composition with clause styles (IMM32 `GCS_COMPCLAUSE` / `GCS_COMPATTR`): (start, end, style) relative to the composition start; empty = one segment
    fn set_marked_clauses(&self, text: &[u16], sel: (u64, u64), repl: (u64, u64), clauses: &[(u32, u32, ClauseStyle)]) {
        let _ = clauses;
        self.set_marked_text(text, sel, repl);
    }
    /// The input method sets the selection (UTF-16 offsets; Android `setSelection`); false without a session
    fn set_selected_range(&self, _anchor: u64, _focus: u64) -> bool {
        false
    }
    /// Marks existing text [loc, loc + len) as the composition (Android `setComposingRegion`); false without a session
    fn mark_existing(&self, _loc: u64, _len: u64) -> bool {
        false
    }
    /// Deletes `before` UTF-16 units before and `after` behind the selection (Android `deleteSurroundingText`, commits first); false without a session
    fn delete_surrounding(&self, _before: u64, _after: u64) -> bool {
        false
    }
    /// `doCommandBySelector:` and menu actions; returns true if handled
    fn intent(&self, intent: Option<lapis_edit::keymap::EditIntent>) -> bool;
    /// Window coordinates (top-left origin, points) [x, y, w, h] and the actual range
    fn first_rect(&self, loc: u64, len: u64) -> Option<([f64; 4], (u64, u64))>;
    /// Window coordinates (top-left origin, points) → index or [`NOT_FOUND`]
    fn character_index(&self, x: f64, y: f64) -> u64;
    fn visible_rect(&self) -> Option<[f64; 4]>;
    fn caret_rect(&self) -> Option<[f64; 4]>;
    /// Whether `surface_binding` would claim this key when nothing is being composed.
    fn binds(&self, _id: u32, _mods: u32, _base: u32) -> bool { false }
    /// A rich root can claim a delegated binding before the default IME route.
    fn surface_binding(&self, _id: u32, _mods: u32, _base: u32) -> bool { false }
    /// The user pressed here (window points). True: on the text of a document, which keeps the place until it handles the
    /// press. `first`: it has handled every press before this one.
    fn press_at(&self, _x: f64, _y: f64, _first: bool) -> bool { false }
    /// Whether text typed since the last call is still on its way to a document that TS edits: the caret shows where it was before.
    fn take_typed(&self) -> bool { false }
    /// Whether input since the last call left work for TS that can move the caret or the focus (Enter in a document).
    fn take_unsettled(&self) -> bool { false }
    fn route(&self, flags: u32, base: u32, after_ts: bool) -> u32;
    fn begin_key(&self);
    /// 0 nothing done, 1 handled by the editing core, 2 handed back to TS
    fn end_key(&self) -> u32;
    fn menu_state(&self) -> u32;
    fn window_key(&self, key: bool);
    /// TS replies to "ask TS first" keys (token, handled)
    fn take_key_reply(&self) -> Option<(u64, bool)>;
    /// Keyboard traits of the active session (Android `EditorInfo`, derived by `Traits::from_attrs` as on iOS); None without a session
    fn traits(&self) -> Option<LithTextTraits> {
        None
    }
    /// The end that moves is the first one.
    #[cfg(any(windows, test))]
    fn selection_backward(&self) -> bool {
        false
    }
    #[cfg(any(windows, target_os = "android", test))]
    /// Text changes can leave both ends of the selection unchanged.
    fn text_revision(&self) -> u64 {
        0
    }
    /// Session that owns the keyboard (0: none; Android restarts input when the session changes)
    fn active_session(&self) -> u64 {
        0
    }
}

#[cfg(any(windows, target_os = "ios", target_os = "android", test))]
pub(crate) mod fields;

#[cfg(any(test, all(target_os = "ios", feature = "lapis-platform")))]
pub(crate) mod order_ios;

// The two platforms retain their own lock/effect ordering in read and write.
#[doc(hidden)]
#[macro_export]
macro_rules! edit_forward {
    ($name:ident($($arg:ident: $ty:ty),*) $(-> $ret:ty)? => $access:ident.$method:ident) => {
        fn $name(&self, $($arg: $ty),*) $(-> $ret)? {
            self.$access(|t| t.$method($($arg),*))
        }
    };
}

mod surface_input;
pub use surface_input::{change, host_traits, run_effects, system_command, SurfaceTextInput};

#[derive(Default)]
pub(crate) struct SurfaceTextContext {
    /// The newest input token TS has answered. Kept here, not with a field: a window without one has a keyboard too.
    answered: std::sync::atomic::AtomicU64,
    show_ticket: std::sync::atomic::AtomicU64,
    #[cfg(any(test, all(target_os = "ios", feature = "lapis-platform")))]
    ios_order: Mutex<order_ios::Order>,
    #[cfg(any(target_os = "android", all(test, target_os = "linux")))]
    pub(crate) android_adapter: Mutex<Option<Arc<crate::android::a11y::Adapter>>>,
    #[cfg(any(target_os = "android", all(test, target_os = "linux")))]
    pub(crate) android_ime: Mutex<std::sync::Weak<crate::android::ime::Ime>>,
    #[cfg(any(target_os = "android", all(test, target_os = "linux")))]
    pub(crate) fields_dirty: std::sync::atomic::AtomicBool,
    #[cfg(any(windows, target_os = "ios", target_os = "android", all(test, target_os = "linux")))]
    pub(crate) field_table: Mutex<fields::FieldTable>,
    handler: Mutex<Option<Arc<dyn TextInputHandler>>>,
    platform: Mutex<Option<Arc<dyn EditPlatform>>>,
    ios_handler: Mutex<Option<Arc<dyn IosTextInputHandler>>>,
    ios_platform: Mutex<Option<Arc<dyn IosPlatform>>>,
    slot: geometry::ActiveFieldGeometry,
}

/// Registers (or replaces) Main's implementation; `None` withdraws it.
pub fn set_handler(h: Option<Arc<dyn TextInputHandler>>) {
    let session = current();
    if h.is_none() {
        session.edit.show_ticket.store(0, std::sync::atomic::Ordering::Release);
    }
    *session.edit.handler.lock() = h;
}

#[cfg(any(test, target_os = "linux", target_os = "android", windows, all(target_os = "macos", feature = "lapis-platform")))]
pub(crate) fn handler() -> Option<Arc<dyn TextInputHandler>> {
    current().edit.handler.lock().clone()
}

/// Rust platform hooks. A headless build leaves this endpoint disconnected.
pub(crate) trait EditPlatform: Send + Sync {
    fn invalidate(&self) {}
    fn discard_marked(&self) {}
    fn pasteboard_has_text(&self) -> bool { false }
    fn pasteboard_read(&self) -> Option<Vec<u16>> { None }
    #[cfg(target_os = "linux")]
    fn paste_wait(&self) -> Option<(Arc<crate::edit_route::Router>, std::time::Duration)> { None }
    fn pasteboard_write(&self, text: &[u16]) -> bool;
    /// Milliseconds the caret is on and off. Never off: a steady caret.
    fn blink_period(&self) -> Option<(f64, f64)> {
        None
    }
    fn word_range(&self, text: &[u16], pos: usize) -> Option<(usize, usize)>;
    /// TS replied to asked keys (Linux: the router drains them on the replying thread).
    #[cfg(any(not(target_os = "macos"), test))]
    fn wake_replies(&self) {}
    /// Takes a pointer press or release, which can move the focus, and sends it on in order with the keys. Gives it back
    /// if it does not order them.
    fn pointer(&self, e: crate::input::Input) -> Option<crate::input::Input> { Some(e) }
}

/// TS has handled its input up to `token` (`IN_BARRIER`, an asked key).
pub fn answer(token: u64) {
    current().edit.answered.fetch_max(token, std::sync::atomic::Ordering::AcqRel);
    wake_key_replies();
}
#[cfg(any(test, target_os = "linux", target_os = "android", target_os = "ios", windows, all(target_os = "macos", feature = "lapis-platform")))]
pub(crate) fn answered() -> u64 {
    current().edit.answered.load(std::sync::atomic::Ordering::Acquire)
}

/// How long input that has to follow typed text waits for an app that does not put the text into its document.
pub(crate) const PATIENCE: std::time::Duration = std::time::Duration::from_secs(10);
/// Counts `token` as answered if TS has not done so after `patience`. One thread for the process, asleep while nothing waits.
pub(crate) fn watch(token: u64, patience: std::time::Duration) {
    after(patience, move || if answered() < token {
        eprintln!("lapis: the app did not take typed text for {} s; the input after it goes on without waiting", PATIENCE.as_secs());
        answer(token);
    });
}
pub(crate) fn after(patience: std::time::Duration, expired: impl FnOnce() + Send + 'static) {
    use parking_lot::Condvar;
    use std::sync::{OnceLock, Weak};
    use std::time::Instant;
    type Waiting = (Instant, Weak<crate::session::WindowHostEndpoint>, Box<dyn FnOnce() + Send>);
    static WATCH: (Mutex<Vec<Waiting>>, Condvar) = (Mutex::new(Vec::new()), Condvar::new());
    static THREAD: OnceLock<()> = OnceLock::new();
    WATCH.0.lock().push((Instant::now() + patience, Arc::downgrade(&current()), Box::new(expired)));
    WATCH.1.notify_one();
    THREAD.get_or_init(|| {
        let run = || loop {
            let mut waiting = WATCH.0.lock();
            let now = Instant::now();
            let due: Vec<_> = waiting.extract_if(.., |w| w.0 <= now).collect();
            if due.is_empty() {
                match waiting.iter().map(|w| w.0).min() {
                    Some(t) => { WATCH.1.wait_until(&mut waiting, t); }
                    None => WATCH.1.wait(&mut waiting),
                }
                continue;
            }
            drop(waiting);
            for (_, session, expired) in due {
                let Some(session) = session.upgrade() else { continue };
                crate::session::with(&session, expired);
            }
        };
        let _ = std::thread::Builder::new().name("lapis-input".into()).spawn(run);
    });
}

pub(crate) fn order_pointer(e: crate::input::Input) -> Option<crate::input::Input> {
    #[cfg(all(target_os = "ios", feature = "lapis-platform"))]
    if has_ios_platform() {
        current().input.push(e);
        order_ios::barrier();
        return None;
    }
    match platform() {
        Some(p) => p.pointer(e),
        None => Some(e),
    }
}

fn platform() -> Option<Arc<dyn EditPlatform>> {
    current().edit.platform.lock().clone()
}

#[cfg(any(test, target_os = "linux", target_os = "android", windows, all(feature = "lapis-platform", any(target_os = "macos", target_os = "ios"))))]
pub(crate) fn set_platform(platform: Option<Arc<dyn EditPlatform>>) {
    let session = current();
    // A new window counts its tokens from the start.
    session.edit.answered.store(0, std::sync::atomic::Ordering::Release);
    if platform.is_none() {
        session.edit.show_ticket.store(0, std::sync::atomic::Ordering::Release);
    }
    *session.edit.platform.lock() = platform;
}

// The unit tests play the platform on the calling thread, as `handoff` says: there is no Main to post to.
#[cfg(all(target_os="macos", not(test)))]
pub fn wake_key_replies() {
    if has_platform() {
        crate::launcher::post_main(crate::launcher::Turn::Inside, || unsafe {
            extern "C" { fn lith_mac_drain_replies(); }
            lith_mac_drain_replies();
        });
    }
}
#[cfg(any(not(target_os = "macos"), test))]
pub fn wake_key_replies() {
    #[cfg(target_os = "ios")]
    ios_schedule_pump();
    if let Some(p) = platform() {
        p.wake_replies();
    }
}

/// Unregisters `platform` if it is still the session's (a second window may have replaced it).
#[cfg(any(target_os = "linux", target_os = "android", windows, test))]
pub(crate) fn clear_platform(platform: &Arc<dyn EditPlatform>) {
    let session = current();
    let mut p = session.edit.platform.lock();
    if p.as_ref().is_some_and(|q| std::ptr::eq(Arc::as_ptr(q) as *const (), Arc::as_ptr(platform) as *const ())) {
        *p = None;
        session.edit.show_ticket.store(0, std::sync::atomic::Ordering::Release);
    }
}

/// Explicit request to raise the soft keyboard for the active editable session (focus or pointer press).
pub fn request_show() {
    let session = current();
    session.edit.show_ticket.fetch_add(1, std::sync::atomic::Ordering::AcqRel);
    if let Some(p) = platform() {
        p.invalidate();
    }
    #[cfg(any(target_os = "android", all(test, target_os = "linux")))]
    {
        let ime = session.edit.android_ime.lock().upgrade();
        if let Some(ime) = ime {
            crate::android::ime::wake(&ime);
        }
    }
}

pub fn show_ticket() -> u64 {
    current().edit.show_ticket.load(std::sync::atomic::Ordering::Acquire)
}

pub fn has_platform() -> bool {
    platform().is_some()
}
pub fn invalidate_character_coordinates() {
    if let Some(p) = platform() {
        p.invalidate();
    }
}
pub fn discard_marked_text() {
    if let Some(p) = platform() {
        p.discard_marked();
    }
}
pub fn pasteboard_has_text() -> bool {
    platform().is_some_and(|p| p.pasteboard_has_text())
}
pub fn pasteboard_read() -> Option<Vec<u16>> {
    platform()?.pasteboard_read()
}
#[cfg(target_os = "linux")]
pub fn paste(field: u64, apply: impl FnOnce(Option<Vec<u16>>) -> bool + Send + 'static) -> bool {
    let Some(p) = platform() else { return apply(None) };
    let Some((router, patience)) = p.paste_wait() else { return apply(p.pasteboard_read()) };
    router.paste(field, p, apply, patience);
    true
}
pub fn pasteboard_write(text: &[u16]) -> bool {
    platform().is_some_and(|p| p.pasteboard_write(text))
}
pub fn blink_period() -> Option<(f64, f64)> {
    platform()?.blink_period().filter(|&(on, off)| on > 0.0 && off >= 0.0)
}
pub fn platform_word_range(text: &[u16], pos: usize) -> Option<(usize, usize)> {
    platform()?.word_range(text, pos.min(text.len())).filter(|&(s, e)| s <= e && e <= text.len())
}

// ───────── iOS: UITextInput ─────────

/// Clamps `s` to at most `cap` UTF-16 code units without splitting a surrogate pair at the truncation boundary
/// when `truncated` (`s.len() > cap || cut_from_longer`), returning the actual copied length.
#[cfg(any(test, all(target_os = "macos", feature = "lapis-platform")))]
pub(crate) fn clamp_substring_len(s: &[u16], cap: usize, cut_from_longer: bool) -> usize {
    let mut n = s.len().min(cap);
    if (n < s.len() || cut_from_longer) && n > 0 && (0xD800..=0xDBFF).contains(&s[n - 1]) {
        // Only back off if this high surrogate was actually paired or cut at the buffer cap.
        let paired_in_s = s.get(n).is_some_and(|u| (0xDC00..=0xDFFF).contains(u));
        if paired_in_s || n == s.len() {
            n -= 1;
        }
    }
    n
}

/// UIKit supplies an NSString length. Edit offsets are u32, and neither
/// NSIntegerMax nor NSUIntegerMax is a length. Fail before any native copy.
#[cfg(any(test, all(feature = "lapis-platform", target_vendor = "apple")))]
pub(crate) fn paste_buffer(len: usize) -> Option<Vec<u16>> {
    u32::try_from(len).ok()?;
    let mut buf = Vec::new();
    buf.try_reserve_exact(len).ok()?;
    buf.resize(len, 0);
    Some(buf)
}

/// Invalid position (foreign `UITextPosition`, nil).
pub const IOS_POS_INVALID: i64 = -1;

/// Keyboard traits. Numbers are UIKit enum raw values; `content_type` is the lapis-edit `ios::content_type` number.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LithTextTraits {
    pub keyboard_type: u32,
    pub return_key: u32,
    pub autocapitalization: u32,
    pub autocorrection: u32,
    pub spell_checking: u32,
    pub smart_quotes: u32,
    pub smart_dashes: u32,
    pub smart_insert_delete: u32,
    pub content_type: u32,
    /// 1 secure entry, 2 multiline, 4 enablesReturnKeyAutomatically
    pub flags: u32,
}

/// Mirror of LithEditSnapshot. Offsets are signed UTF-16 units. A text
/// revision excludes changes that only move the selection.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LithEditSnapshot {
    pub version: u32,
    pub size: u32,
    pub revision: u64,
    pub length: i64,
    pub selection_start: i64,
    pub selection_end: i64,
    pub marked_start: i64,
    pub marked_end: i64,
    pub affinity: i64,
    pub kind: i64,
    pub read_only: i64,
}

const _: () = assert!(std::mem::size_of::<LithEditSnapshot>() == 80);

/// Transfer editor ownership on Main. The caller must hold no locks.
/// Headless tests execute their virtual platform on the calling thread.
pub fn handoff<R: Send + 'static>(f: impl FnOnce() -> R + Send + 'static) -> R {
    #[cfg(all(target_os = "macos", feature = "lapis-platform", not(test)))]
    if has_platform() {
        return crate::launcher::on_main(crate::launcher::Turn::Inside, f);
    }
    #[cfg(all(target_os = "ios", feature = "lapis-platform"))]
    if has_ios_platform() {
        return ffi::ios::handoff(f);
    }
    f()
}

/// The iOS text input implementation on Main (registered by `crates/lapis`). All calls are on the UIKit main thread and answer at once.
pub trait IosTextInputHandler: Send + Sync {
    /// Session that owns the keyboard (0: none)
    fn active(&self) -> u64;
    fn snapshot(&self, sid: u64) -> Option<LithEditSnapshot>;
    fn text_in_range(&self, sid: u64, s: i64, e: i64) -> Option<Vec<u16>>;
    /// Like [`TextInputHandler::take_typed`].
    fn take_typed(&self, _sid: u64) -> bool { false }
    fn has_typed(&self, _sid: u64) -> bool { false }
    /// A document keeps the place of a range in its text until `select_kept`; false: it has none. `first`: no other range waits.
    fn keep_range(&self, _sid: u64, _s: i64, _e: i64, _first: bool) -> bool { false }
    fn select_kept(&self, _sid: u64, _affinity: u32) {}
    /// Like [`TextInputHandler::take_unsettled`].
    fn take_unsettled(&self, _sid: u64) -> bool { false }
    fn insert_text(&self, sid: u64, text: &[u16]);
    fn delete_backward(&self, sid: u64);
    fn replace(&self, sid: u64, s: i64, e: i64, text: &[u16]);
    fn set_selected_range(&self, sid: u64, s: i64, e: i64, affinity: u32);
    /// clauses: (start, end, style), relative to the composition start
    fn set_marked_text(&self, sid: u64, text: &[u16], sel_loc: u64, sel_len: u64, clauses: &[(u32, u32, ClauseStyle)]);
    fn unmark_text(&self, sid: u64);
    fn set_text(&self, sid: u64, text: &[u16]);
    fn navigation(&self, sid: u64, key: &str, mods: u32) -> bool;
    fn should_change_text(&self, sid: u64, text: &[u16]) -> bool;
    fn rtl(&self, _sid: u64, _pos: i64) -> bool { false }
    /// dir < 0: `position(from:offset:)`; otherwise the `UITextLayoutDirection` raw value. [`IOS_POS_INVALID`] when there is no result
    fn position(&self, sid: u64, pos: i64, dir: i64, offset: i64) -> i64;
    fn position_within(&self, sid: u64, s: i64, e: i64, dir: i64) -> i64;
    fn extend(&self, sid: u64, pos: i64, dir: i64) -> Option<(i64, i64)>;
    /// View coordinates [x, y, w, h]
    fn first_rect(&self, sid: u64, s: i64, e: i64) -> Option<[f64; 4]>;
    fn caret_rect(&self, sid: u64, pos: i64) -> Option<[f64; 4]>;
    /// Each piece [x, y, w, h, flags(1 containsStart, 2 containsEnd), writingDirection]
    fn selection_rects(&self, sid: u64, s: i64, e: i64) -> Vec<[f64; 6]>;
    /// (position, affinity)
    fn closest(&self, sid: u64, x: f64, y: f64, within: Option<(i64, i64)>) -> Option<(i64, u32)>;
    fn character_range_at(&self, sid: u64, x: f64, y: f64) -> Option<(i64, i64)>;
    /// True when view-local (x, y) belongs to `sid`'s editable text surface rather than an embedded control or atom.
    fn hit(&self, _sid: u64, _x: f64, _y: f64) -> bool { true }
    fn can_perform(&self, sid: u64, action: &str, has_strings: bool) -> bool;
    fn perform(&self, sid: u64, action: &str, paste: Option<Vec<u16>>) -> bool;
    fn can_become_first_responder(&self, sid: u64) -> bool;
    fn resigned(&self, sid: u64);
    fn traits(&self, sid: u64) -> Option<LithTextTraits>;
    fn password_rules(&self, sid: u64) -> Vec<u16>;
    /// Delivers T1's messages and view effects on the main thread
    fn pump(&self);
    /// T0 uses only the immutable frame geometry, never live editor state.
    fn layout(&self, slot: &LithEditSlot) -> Option<[f64; 13]>;
    /// Main revalidates the editor and adopts the matching layout.
    fn accept(&self, slot: &LithEditSlot) -> bool;
}


/// Registers (or replaces) the iOS Main implementation; `None` withdraws it.
pub fn set_ios_handler(h: Option<Arc<dyn IosTextInputHandler>>) {
    *current().edit.ios_handler.lock() = h;
}

#[cfg(any(test, all(target_os = "ios", feature = "lapis-platform")))]
pub(crate) fn ios_handler() -> Option<Arc<dyn IosTextInputHandler>> {
    current().edit.ios_handler.lock().clone()
}

/// UIKit work runs after releasing the registration lock. Only scheduling may cross threads.
pub(crate) trait IosPlatform: Send + Sync {
    fn notify(&self, sid: u64, what: u32);
    fn effect(&self, sid: u64, op: u32, arg: u32);
    fn schedule_pump(&self);
}


fn ios_platform() -> Option<Arc<dyn IosPlatform>> {
    current().edit.ios_platform.lock().clone()
}

#[cfg(any(test, all(target_os = "ios", feature = "lapis-platform")))]
pub(crate) fn set_ios_platform(platform: Option<Arc<dyn IosPlatform>>) {
    let session = current();
    session.edit.answered.store(0, std::sync::atomic::Ordering::Release);
    *session.edit.ios_order.lock() = Default::default();
    *session.edit.ios_platform.lock() = platform;
}

pub fn has_ios_platform() -> bool {
    ios_platform().is_some()
}

pub fn ios_notify(sid: u64, what: u32) {
    if let Some(p) = ios_platform() {
        p.notify(sid, what);
    }
}

pub fn ios_effect(sid: u64, op: u32, arg: u32) {
    if let Some(p) = ios_platform() {
        p.effect(sid, op, arg);
    }
}

pub fn ios_schedule_pump() {
    if let Some(p) = ios_platform() {
        p.schedule_pump();
    }
}

// ───────── T0 text slot ─────────

/// This frame's transform of the field with a session (window coordinates, points). The compositor thread publishes it; Main reads it inside the `CATransaction` that presents the same frame.
#[repr(C)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct LithEditSlot {
    pub sid: u64,
    pub revision: u64,
    pub layout_seq: u64,
    pub extent: [f64; 4],
    pub seq: u64,
    /// Group owning the geometry's coordinate space
    pub group: u32,
    pub visible: u32,
    /// Field-local → window: x' = a·x + tx, y' = d·y + ty
    pub a: f64,
    pub d: f64,
    pub tx: f64,
    pub ty: f64,
    pub clip: [f64; 4],
    pub caret: [f64; 4],
}


// A candidate belongs to one render thread and one session. The iOS
// encoder can snapshot it before commit, while readers on Main still see
// the last submitted slot. Unwinding discards the candidate.
struct FrameCandidate {
    session: u64,
    edit: LithEditSlot,
    geometry: Option<Arc<FrameGeometry>>,
}

// The host retains the payload without interpreting UI wire rows. T0 also
// owns it until publication. The final release can occur on either thread.
struct FrameGeometry {
    _session: u64,
    _edit: LithEditSlot,
    _frame: u32,
    _layout_epoch: u64,
    _viewport: [f64; 3],
    _hits: Arc<dyn Send + Sync>,
    _routing: Option<Arc<crate::platform_view::HitSnapshot>>,
    _revision: u64,
}
thread_local! {
    static CANDIDATE: std::cell::RefCell<Option<FrameCandidate>> = const { std::cell::RefCell::new(None) };
}
pub struct Candidate(std::marker::PhantomData<std::rc::Rc<()>>);
impl Candidate {
    pub fn begin() -> Self {
        let session = current();
        let edit = session.edit.slot.read();
        CANDIDATE.with_borrow_mut(|slot| {
            assert!(slot.is_none());
            *slot = Some(FrameCandidate { session: session.id, edit, geometry: None });
        });
        Self(std::marker::PhantomData)
    }
    pub fn retain_geometry(&self, frame: u32, layout_epoch: u64, hits: Arc<dyn Send + Sync>, viewport: [f64; 3], revision: u64, routing: Option<Arc<crate::platform_view::HitSnapshot>>) {
        CANDIDATE.with_borrow_mut(|slot| {
            let candidate = slot.as_mut().unwrap();
            candidate.geometry = Some(Arc::new(FrameGeometry {
                _session: candidate.session, _edit: candidate.edit, _frame: frame,
                _layout_epoch: layout_epoch, _hits: hits, _viewport: viewport,
                _revision: revision, _routing: routing,
            }));
        });
    }
    pub fn submit(self) {
        if let Some(candidate) = CANDIDATE.take() {
            assert_eq!(candidate.session, current().id);
            publish_slot(candidate.edit);
        }
    }
}
impl Drop for Candidate {
    fn drop(&mut self) { CANDIDATE.take(); }
}

#[cfg(all(target_vendor = "apple", feature = "lapis-platform"))]
#[no_mangle]
unsafe extern "C" fn lith_frame_geometry(frame: *mut u32, epoch: *mut u64, viewport: *mut [f64; 3]) -> *const FrameGeometry {
    CANDIDATE.with_borrow(|candidate| {
        let Some(geometry) = candidate.as_ref().and_then(|c| c.geometry.as_ref()) else {
            return std::ptr::null();
        };
        // PresentationPacket supplies three live, disjoint output fields.
        unsafe { *frame = geometry._frame; *epoch = geometry._layout_epoch; *viewport = geometry._viewport; }
        Arc::into_raw(geometry.clone())
    })
}
#[cfg(all(target_vendor = "apple", feature = "lapis-platform"))]
#[no_mangle]
unsafe extern "C" fn lith_frame_geometry_release(lease: *const FrameGeometry) {
    // Each native packet owns exactly one reference from lith_frame_geometry.
    unsafe { drop(Arc::from_raw(lease)); }
}

#[cfg(target_os = "ios")]
mod platform {
    use super::*;
    use crate::platform_view::{Geometry, HitSnapshot};

    #[no_mangle]
    extern "C" fn lith_slot_external(node: u64, slot: u32) -> bool {
        crate::external::bind(&current(), node, (slot != 0).then_some(slot))
    }
    #[no_mangle]
    extern "C" fn lith_slot_bind(node: u64, attach: bool) -> u64 {
        let session = current();
        if session.slots.bind_view(node, attach) { session.slots.snapshot().revision } else { 0 }
    }
    #[no_mangle]
    unsafe extern "C" fn lith_slot_revision(frame: *const FrameGeometry) -> u64 {
        // Borrow only while PresentationPacket owns the frame.
        unsafe { frame.as_ref() }.map_or(0, |frame| frame._revision)
    }
    // Main borrows a live packet. On success it owns the routing Arc until
    // the next accepted presentation or detach. The rows borrow that Arc.
    #[no_mangle]
    unsafe extern "C" fn lith_slot_acquire(frame: *const FrameGeometry, revision: u64,
        slots: *mut *const Geometry, count: *mut usize) -> *const HitSnapshot {
        let Some(frame) = (unsafe { frame.as_ref() }) else { return std::ptr::null() };
        let Some(hits) = &frame._routing else { return std::ptr::null() };
        if frame._revision != revision || frame._session != current().id { return std::ptr::null(); }
        unsafe { *slots = hits.slots.as_ptr(); *count = hits.slots.len(); }
        Arc::into_raw(hits.clone())
    }
    #[no_mangle]
    unsafe extern "C" fn lith_slot_release(hits: *const HitSnapshot) {
        if !hits.is_null() { unsafe { drop(Arc::from_raw(hits)); } }
    }
    #[no_mangle]
    unsafe extern "C" fn lith_slot_hit(hits: *const HitSnapshot, x:f64, y:f64) -> u64 {
        unsafe { hits.as_ref() }.map_or(0, |s| s.hit(x,y))
    }
}

fn update_slot(cur: &mut LithEditSlot, mut next: LithEditSlot) -> bool {
    next.seq = cur.seq;
    if *cur == next { return false; }
    next.seq += 1;
    *cur = next;
    true
}

/// The compositor thread publishes this frame's slot: increments seq only when the content changed (returns true).
pub fn publish_slot(s: LithEditSlot) -> bool {
    let session = current();
    CANDIDATE.with_borrow_mut(|slot| match slot.as_mut() {
        Some(c) if c.session == session.id => update_slot(&mut c.edit, s),
        _ => session.edit.slot.publish(s),
    })
}

/// The last published slot.
pub fn slot() -> LithEditSlot {
    let session = current();
    CANDIDATE.with_borrow(|slot| match slot {
        Some(c) if c.session == session.id => c.edit,
        _ => session.edit.slot.read(),
    })
}

#[cfg(all(target_vendor = "apple", feature = "lapis-platform"))]
#[path = "edit_ffi.rs"]
mod ffi;

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[cfg(all(target_vendor = "apple", feature = "lapis-platform"))]
    #[test]
    fn presentation_packet_retains_the_exact_candidate_after_revocation() {
        let hits = Arc::new(vec![12, 34]);
        let weak = Arc::downgrade(&hits);
        let candidate = Candidate::begin();
        let (mut frame, mut epoch) = (0, 0);
        candidate.retain_geometry(31, 100, hits, [390., 844., 3.], 0, None);
        let mut viewport = [0.; 3];
        let lease = unsafe { lith_frame_geometry(&mut frame, &mut epoch, &mut viewport) };
        assert_eq!(viewport, [390., 844., 3.]);
        assert!(!lease.is_null());
        drop(candidate);
        assert_eq!((frame, epoch), (31, 100));
        assert_eq!(weak.upgrade().unwrap().as_slice(), &[12, 34]);
        unsafe { lith_frame_geometry_release(lease) }
        assert!(weak.upgrade().is_none());
    }

    struct Fake {
        text: Mutex<Vec<u16>>,
    }
    impl TextInputHandler for Fake {
        fn active(&self) -> u32 {
            1
        }
        fn has_marked_text(&self) -> bool {
            false
        }
        fn marked_range(&self) -> (u64, u64) {
            (NOT_FOUND, 0)
        }
        fn selected_range(&self) -> (u64, u64) {
            (self.text.lock().len() as u64, 0)
        }
        fn text_len(&self) -> u64 {
            self.text.lock().len() as u64
        }
        fn substring(&self, loc: u64, len: u64) -> Option<(Vec<u16>, (u64, u64))> {
            let t = self.text.lock();
            let s = (loc as usize).min(t.len());
            let e = (s + len as usize).min(t.len());
            Some((t[s..e].to_vec(), (s as u64, (e - s) as u64)))
        }
        fn set_marked_text(&self, _: &[u16], _: (u64, u64), _: (u64, u64)) {}
        fn insert_text(&self, text: &[u16], _: (u64, u64)) {
            // Re-entry: the implementation calls platform functions (AppKit may call back synchronously); the registration lock is released, so no deadlock
            invalidate_character_coordinates();
            assert_eq!(handler().unwrap().active(), 1);
            self.text.lock().extend_from_slice(text);
        }
        fn unmark_text(&self) {}
        fn intent(&self, intent: Option<lapis_edit::keymap::EditIntent>) -> bool {
            intent == Some(EditIntent::SelectAll)
        }
        fn first_rect(&self, loc: u64, len: u64) -> Option<([f64; 4], (u64, u64))> {
            Some(([1.0, 2.0, 3.0, 4.0], (loc, len)))
        }
        fn character_index(&self, x: f64, _: f64) -> u64 {
            x as u64
        }
        fn visible_rect(&self) -> Option<[f64; 4]> {
            None
        }
        fn caret_rect(&self) -> Option<[f64; 4]> {
            None
        }
        fn route(&self, flags: u32, _: u32, _: bool) -> u32 {
            if flags & MOD_SHORTCUT != 0 {
                ROUTE_COMMAND
            } else {
                ROUTE_IME
            }
        }
        fn begin_key(&self) {}
        fn end_key(&self) -> u32 {
            1
        }
        fn menu_state(&self) -> u32 {
            0
        }
        fn window_key(&self, _: bool) {}
        fn take_key_reply(&self) -> Option<(u64, bool)> {
            Some((7, true))
        }
    }

    static INVALIDATED: AtomicUsize = AtomicUsize::new(0);
    struct Platform;
    impl EditPlatform for Platform {
        fn invalidate(&self) {
            INVALIDATED.fetch_add(1, Ordering::SeqCst);
        }
        fn pasteboard_read(&self) -> Option<Vec<u16>> {
            Some("剪贴板".encode_utf16().collect())
        }
        fn pasteboard_write(&self, _: &[u16]) -> bool {
            false
        }
        fn word_range(&self, _: &[u16], _: usize) -> Option<(usize, usize)> {
            None
        }
    }

    #[test]
    fn round_trips_through_the_registered_handler_and_platform() {
        assert!(!has_platform());
        assert_eq!(handler().map_or(0, |h| h.active()), 0);
        assert_eq!(handler().map_or((NOT_FOUND, 0), |h| h.selected_range()), (NOT_FOUND, 0));
        assert_eq!(pasteboard_read(), None);
        set_platform(Some(Arc::new(Platform)));
        assert!(has_platform());
        assert_eq!(pasteboard_read(), Some("剪贴板".encode_utf16().collect()));
        assert!(!pasteboard_write(&[1]));
        assert_eq!(platform_word_range(&[1, 2], 0), None);
        assert_eq!(blink_period(), None);

        set_handler(Some(Arc::new(Fake { text: Mutex::new(vec![]) })));
        let h = handler().unwrap();
        h.insert_text(&"ab".encode_utf16().collect::<Vec<_>>(), (NOT_FOUND, 0));
        h.insert_text(&[], (NOT_FOUND, 0));
        assert_eq!(INVALIDATED.load(Ordering::SeqCst), 2);
        assert_eq!(h.selected_range(), (2, 0));
        assert_eq!(h.substring(1, 5), Some((vec![b'b' as u16], (1, 1))));
        assert!(h.intent(EditIntent::from_selector("selectAll:")));
        assert!(!h.intent(EditIntent::from_selector("noop:")));
        assert!(!h.intent(EditIntent::from_selector("")));
        assert_eq!(h.first_rect(3, 1), Some(([1.0, 2.0, 3.0, 4.0], (3, 1))));
        assert_eq!(h.character_index(42.0, 0.0), 42);
        assert_eq!(h.visible_rect(), None);
        assert_eq!(h.route(MOD_SHORTCUT, 'c' as u32, false), ROUTE_COMMAND);
        assert_eq!(h.take_key_reply(), Some((7, true)));

        set_handler(None);
        set_platform(None);
        assert!(!has_platform());
        assert_eq!(handler().map_or(0, |h| h.active()), 0);
    }

    struct IosFake {
        text: Mutex<Vec<u16>>,
        marked: Mutex<Vec<(u32, u32, ClauseStyle)>>,
    }
    impl IosTextInputHandler for IosFake {
        fn active(&self) -> u64 {
            5
        }
        fn snapshot(&self, sid: u64) -> Option<LithEditSnapshot> {
            (sid == 5).then(|| LithEditSnapshot {
                version: 1, size: 80, length: self.text.lock().len() as i64,
                marked_start: -1, marked_end: -1, affinity: 1, kind: 1, ..Default::default()
            })
        }
        fn text_in_range(&self, _: u64, s: i64, e: i64) -> Option<Vec<u16>> {
            (s >= 0 && e >= 0).then(|| self.text.lock()[s as usize..e as usize].to_vec())
        }
        fn insert_text(&self, _: u64, text: &[u16]) {
            // The implementation calls the platform (the pump notifies UIKit); the registration lock is released, so no deadlock
            ios_notify(5, 1);
            assert_eq!(ios_handler().map_or(0, |h| h.active()), 5);
            self.text.lock().extend_from_slice(text);
        }
        fn delete_backward(&self, _: u64) {
            self.text.lock().pop();
        }
        fn replace(&self, _: u64, _: i64, _: i64, _: &[u16]) {}
        fn set_selected_range(&self, _: u64, _: i64, _: i64, _: u32) {}
        fn set_marked_text(&self, _: u64, _: &[u16], _: u64, _: u64, clauses: &[(u32, u32, ClauseStyle)]) {
            *self.marked.lock() = clauses.to_vec();
        }
        fn unmark_text(&self, _: u64) {}
        fn set_text(&self, _: u64, text: &[u16]) {
            *self.text.lock() = text.to_vec();
        }
        fn navigation(&self, _: u64, _: &str, _: u32) -> bool { false }
        fn should_change_text(&self, _: u64, text: &[u16]) -> bool {
            text != [10]
        }
        fn position(&self, _: u64, pos: i64, _: i64, offset: i64) -> i64 {
            if pos < 0 {
                IOS_POS_INVALID
            } else {
                pos + offset
            }
        }
        fn position_within(&self, _: u64, s: i64, _: i64, _: i64) -> i64 {
            s
        }
        fn extend(&self, _: u64, pos: i64, _: i64) -> Option<(i64, i64)> {
            Some((pos, pos + 1))
        }
        fn first_rect(&self, _: u64, _: i64, _: i64) -> Option<[f64; 4]> {
            Some([1.0, 2.0, 3.0, 4.0])
        }
        fn caret_rect(&self, _: u64, _: i64) -> Option<[f64; 4]> {
            None
        }
        fn selection_rects(&self, _: u64, _: i64, _: i64) -> Vec<[f64; 6]> {
            vec![[0.0, 0.0, 10.0, 20.0, 1.0, 0.0], [0.0, 20.0, 5.0, 20.0, 2.0, 0.0]]
        }
        fn closest(&self, _: u64, x: f64, _: f64, within: Option<(i64, i64)>) -> Option<(i64, u32)> {
            Some((within.map_or(x as i64, |w| w.0), 1))
        }
        fn character_range_at(&self, _: u64, _: f64, _: f64) -> Option<(i64, i64)> {
            None
        }
        fn can_perform(&self, _: u64, action: &str, _: bool) -> bool {
            action == "copy:"
        }
        fn perform(&self, _: u64, action: &str, _: Option<Vec<u16>>) -> bool {
            action == "copy:"
        }
        fn can_become_first_responder(&self, sid: u64) -> bool {
            sid == 5
        }
        fn resigned(&self, _: u64) {}
        fn traits(&self, _: u64) -> Option<LithTextTraits> {
            Some(LithTextTraits {
                keyboard_type: 7,
                flags: 1,
                ..Default::default()
            })
        }
        fn password_rules(&self, _: u64) -> Vec<u16> {
            "minlength: 8;".encode_utf16().collect()
        }
        fn pump(&self) {
            ios_effect(5, 2, 0);
        }
        fn layout(&self, s: &LithEditSlot) -> Option<[f64; 13]> {
            (s.visible != 0).then_some([s.tx, s.ty, 0.0, 0.0, 0.0, 0.0, 10.0, 20.0, 0.0, 0.0, 1.0, 1.0, 0.0])
        }
        fn accept(&self, s: &LithEditSlot) -> bool {
            s.sid == 5
        }
    }

    static NOTIFIED: AtomicUsize = AtomicUsize::new(0);
    static EFFECTS: AtomicUsize = AtomicUsize::new(0);
    struct TestPlatform;
    impl IosPlatform for TestPlatform {
        fn notify(&self, _: u64, what: u32) {
            NOTIFIED.fetch_add(what as usize, Ordering::SeqCst);
        }
        fn effect(&self, sid: u64, op: u32, _: u32) {
            assert_eq!((sid, op), (5, 2));
            EFFECTS.fetch_add(1, Ordering::SeqCst);
        }
        fn schedule_pump(&self) {
            assert!(has_ios_platform());
        }
    }

    #[test]
    fn paste_lengths_reject_signed_and_unsigned_sentinels_but_preserve_empty() {
        assert_eq!(paste_buffer(isize::MAX as usize), None);
        assert_eq!(paste_buffer(usize::MAX), None);
        assert_eq!(paste_buffer(0), Some(vec![]));
        assert_eq!(paste_buffer(2), Some(vec![0, 0]));
    }

    #[test]
    fn ios_round_trips_through_the_registered_handler_and_slot() {
        assert!(!has_ios_platform());
        assert_eq!(ios_handler().map_or(0, |h| h.active()), 0);
        assert_eq!(ios_handler().and_then(|h| h.snapshot(5)), None);
        assert_eq!(ios_handler().map_or(IOS_POS_INVALID, |h| h.position(5, 0, -1, 1)), IOS_POS_INVALID);

        set_ios_platform(Some(Arc::new(TestPlatform)));
        assert!(has_ios_platform());
        ios_schedule_pump();
        let fake = Arc::new(IosFake {
            text: Mutex::new(vec![]),
            marked: Mutex::new(vec![]),
        });
        set_ios_handler(Some(fake.clone()));
        let h = ios_handler().unwrap();
        let s: Vec<u16> = "ab".encode_utf16().collect();
        h.insert_text(5, &s);
        h.insert_text(5, &[]);
        assert_eq!(NOTIFIED.load(Ordering::SeqCst), 2);
        assert_eq!(h.snapshot(5), Some(LithEditSnapshot { version: 1, size: 80, length: 2, marked_start: -1, marked_end: -1, affinity: 1, kind: 1, ..Default::default() }));
        assert_eq!(h.text_in_range(5, 0, 2), Some(s.clone()));
        assert_eq!(h.text_in_range(5, IOS_POS_INVALID, 2), None);
        let clauses = [(0, 1, ClauseStyle::TargetConverted), (1, 2, ClauseStyle::Raw)];
        h.set_marked_text(5, &s, 2, 0, &clauses);
        assert_eq!(*fake.marked.lock(), clauses);
        assert!(!h.should_change_text(5, &[10]));
        assert_eq!(h.position(5, 1, 2, 1), 2);
        assert_eq!(h.extend(5, 1, 2), Some((1, 2)));
        assert_eq!(h.first_rect(5, 0, 1), Some([1.0, 2.0, 3.0, 4.0]));
        assert_eq!(h.caret_rect(5, 0), None);
        assert_eq!(h.selection_rects(5, 0, 2), [[0.0, 0.0, 10.0, 20.0, 1.0, 0.0], [0.0, 20.0, 5.0, 20.0, 2.0, 0.0]]);
        assert_eq!(h.closest(5, 3.0, 0.0, None), Some((3, 1)));
        assert_eq!(h.closest(5, 3.0, 0.0, Some((1, 2))), Some((1, 1)));
        assert!(h.can_perform(5, "copy:", false));
        assert!(!h.perform(5, "", None));
        assert!(!h.can_become_first_responder(4));
        let tr = h.traits(5).unwrap();
        assert_eq!((tr.keyboard_type, tr.flags), (7, 1));
        assert_eq!(h.password_rules(5), "minlength: 8;".encode_utf16().collect::<Vec<_>>());
        h.pump();
        assert_eq!(EFFECTS.load(Ordering::SeqCst), 1);

        let seq0 = slot().seq;
        let s1 = LithEditSlot {
            sid: 5,
            group: 3,
            visible: 1,
            a: 1.0,
            d: 1.0,
            tx: 10.0,
            ty: 20.0,
            ..Default::default()
        };
        assert!(publish_slot(s1));
        assert!(!publish_slot(s1));
        assert_eq!(slot().seq, seq0 + 1);
        let frame = slot();
        let lay = h.layout(&frame).unwrap();
        assert!(h.accept(&frame));
        assert_eq!((frame.sid, lay[0], lay[1]), (5, 10.0, 20.0));

        set_ios_handler(None);
        set_ios_platform(None);
        assert!(!has_ios_platform());
        assert_eq!(ios_handler().and_then(|h| h.layout(&frame)), None);
    }

    #[test]
    fn request_show_increments_ticket_invalidates_platform_and_resets_on_close() {
        struct ShowPlatform(AtomicUsize);
        impl EditPlatform for ShowPlatform {
            fn invalidate(&self) {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
            fn pasteboard_write(&self, _: &[u16]) -> bool {
                false
            }
            fn word_range(&self, _: &[u16], _: usize) -> Option<(usize, usize)> {
                None
            }
        }
        let s = Arc::new(crate::session::WindowHostEndpoint::default());
        crate::session::with(&s, || {
            let calls = Arc::new(ShowPlatform(AtomicUsize::new(0)));
            let platform: Arc<dyn EditPlatform> = calls.clone();
            set_platform(Some(platform.clone()));
            assert_eq!(show_ticket(), 0);
            request_show();
            assert_eq!(show_ticket(), 1);
            assert_eq!(calls.0.load(Ordering::SeqCst), 1);
            request_show();
            assert_eq!(show_ticket(), 2);
            assert_eq!(calls.0.load(Ordering::SeqCst), 2);
            clear_platform(&platform);
            assert_eq!(show_ticket(), 0);
        });
    }

    #[test]
    fn clamp_substring_len_avoids_splitting_surrogate_pairs_and_matches_actual_range() {
        let s: Vec<u16> = "a😀b".encode_utf16().collect();
        // Full capacity keeps all 4 units.
        assert_eq!(clamp_substring_len(&s, 4, false), 4);
        // Cap 2 lands between high surrogate (s[1]) and low surrogate (s[2]): backs off to 1 ('a').
        assert_eq!(clamp_substring_len(&s, 2, false), 1);
        // If caller pre-clamped substring request to cap=2 (`s[..2]`, `cut_from_longer = true`), also backs off to 1.
        assert_eq!(clamp_substring_len(&s[..2], 2, true), 1);
        // Cap 3 includes the whole surrogate pair ('a' + '😀').
        assert_eq!(clamp_substring_len(&s, 3, false), 3);
    }

    #[cfg(all(target_os = "macos", feature = "lapis-platform"))]
    #[test]
    fn macos_edit_and_clipboard_serialize_pasteboard_reads() {
        let platform = ffi::LithEditPlatform {
            version: 3,
            invalidate: None,
            discard_marked: None,
            pasteboard_read: None,
            pasteboard_write: None,
            word_range: None,
            blink_period: None,
            pasteboard_has_text: None,
        };
        let backend = crate::clipboard::system().expect("macOS clipboard backend");
        let barrier = std::sync::Barrier::new(4);
        std::thread::scope(|s| {
            for t in 0..4 {
                let b = &barrier;
                let p = &platform;
                s.spawn(move || {
                    b.wait();
                    for _ in 0..50 {
                        if t % 2 == 0 {
                            let _ = p.pasteboard_has_text();
                            let _ = p.pasteboard_read();
                        } else {
                            let _ = backend.has(crate::clipboard::Kind::Text);
                            let _ = backend.read(crate::clipboard::Kind::Text);
                            let _ = backend.owns();
                        }
                    }
                });
            }
        });
    }
}
mod geometry;
