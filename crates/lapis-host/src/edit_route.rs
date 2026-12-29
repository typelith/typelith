//! Key routing and the edit platform of the Rust kernels (Linux, Android and
//! Windows; Linux uses it through `linux::ime`). An open window registers [`EditHooks`] as the
//! session's edit platform, so lapis's synchronous input handler (the same `TextInputHandler`
//! macOS drives through `NSTextInputClient`) owns text input. [`Router`] is
//! macos.m's `keyDown` / `routeKey` / `drainKeyReplies` in Rust: each key is
//! routed to TS, asked of TS first, run as an editing command, or handed to
//! the IME step. That step is the protocol's IME when one takes keys (X11
//! XIM), else [`interpret`], a GTK-style key binding table (printable text →
//! `insertText`, named keys → typed edit intents; Ctrl is the command modifier).
//! The IME's own events (preedit, commit) go through [`Router::ime_event`].
//!
//! Input that can move the focus or the caret on the TS side (a shortcut, Tab, Enter, Escape, a pointer press) is
//! followed by a barrier record. Until TS has answered it, later keys and IME events wait here in the order they
//! came, and then go to whatever has the focus. Typed text sets no barrier, but in a document that TS edits a key or a press
//! that moves the caret from where it is shown waits until the text before it is there. TS answers a barrier when it has
//! seen the input, whatever became of it: text that is refused and a handler that fails hold nothing back. An app that
//! does not answer within [`text_edit::PATIENCE`] gets what waited for its text all the same, in order; a caret then moves
//! from where it is shown. What waits for text belongs to its document: when that no longer has the focus, it is dropped.
//! Shortcuts and presses also wait, for a
//! moment, for an input method that still owes an answer to a key.
use crate::input::push_input;
use crate::keys::{self as keymap, ALT, CONTROL, IN_BARRIER, IN_CLOSE, IN_KEYDOWN, IN_KEYUP, META, SHIFT};
use crate::text_edit::{
    self, EditIntent, EditPlatform, TextInputHandler, COMMANDS, MOD_WORD, MOD_SHORTCUT, MOD_NON_TEXT, KEY_IME_SOURCE, KEY_PRINTABLE,
    KEY_QUEUED, KEY_SHIFT, NOT_FOUND, ROUTE_ASK_TS, ROUTE_COMMAND, ROUTE_TS,
};
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
#[cfg(any(target_os = "linux", test))]
use std::time::Duration;
use std::time::Instant;
use parking_lot::Mutex;

/// Text-input flags above the modifier bits of a keydown record (macos.m, app.ts `I.KEY_*`).
pub(crate) const KEY_PLATFORM: u32 = 0x100;
pub(crate) const KEY_ASK: u32 = 0x200;
pub(crate) const KEY_COMPOSING: u32 = 0x400;
pub(crate) use crate::keys::KEY_DEFAULT_ONLY;

/// UTF-16 owned by the key, including during an asynchronous TS decision.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct KeyText {
    inline: [u16; 4],
    len: u8,
    overflow: Option<Box<[u16]>>,
}

impl From<&[u16]> for KeyText {
    fn from(text: &[u16]) -> Self {
        let mut key = Self::default();
        if text.len() <= key.inline.len() {
            key.inline[..text.len()].copy_from_slice(text);
            key.len = text.len() as u8;
        } else {
            key.overflow = Some(text.into());
        }
        key
    }
}

impl From<Option<char>> for KeyText {
    fn from(c: Option<char>) -> Self {
        let mut key = Self::default();
        if let Some(c) = c {
            key.len = c.encode_utf16(&mut key.inline).len() as u8;
        }
        key
    }
}

impl KeyText {
    pub(crate) fn units(&self) -> &[u16] {
        self.overflow.as_deref().unwrap_or(&self.inline[..self.len as usize])
    }
}

/// One key press as the protocol layer decoded it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Key {
    /// app.ts key id (a scalar, or `K_*`)
    pub id: u32,
    /// Lapis modifier bits
    pub mods: u32,
    /// The text the layout produces for this press (no control characters)
    pub text: KeyText,
    /// The unshifted, lower-case character of the key (command shortcuts)
    pub base: u32,
    /// X11: keycode, state and time, for forwarding to an XIM server
    pub x11: Option<(u8, u16, u32)>,
    /// The physical key, any number but 0 that its press and its release share; 0: not known
    pub code: u32,
}

impl Key {
    /// What the key bindings would do if the input method declined this key.
    pub(crate) fn intent(&self) -> Option<EditIntent> {
        binding(self.id, self.mods).or_else(|| {
            (!self.text.units().is_empty() && modifiers(self.mods) == 0).then_some(EditIntent::InsertText)
        })
    }
    /// A key decoded without a keymap: printable ids are their own text.
    pub(crate) fn plain(id: u32, mods: u32) -> Self {
        let text = char::from_u32(id).filter(|c| !c.is_control());
        let base = text.map_or(0, |c| c.to_lowercase().next().unwrap_or(c) as u32);
        Key { id, mods, text: text.into(), base, x11: None, code: 0 }
    }
}

/// The protocol's input method, as the router and the edit platform see it.
pub(crate) trait ImeClient: Send + Sync {
    /// The active session, its text or its coordinates changed (caret rectangle, surrounding text).
    fn update(&self);
    /// The composition was discarded on our side (blur with marked text).
    fn reset(&self);
    /// Offer a key; true = the IME took it (its result arrives as commit / preedit, or the key comes back
    /// through [`Router::unwanted`]).
    fn forward(&self, _key: &Key) -> bool {
        false
    }
    /// Makes the window's thread look again: [`Router::ime_wait`], or on Windows [`Router::drain_replies`]. Called on any
    /// thread.
    fn wake(&self) {}
    /// Its composition is text of the field, which it marks to work on (Android: also words typed long ago). A key ends the
    /// composition and acts at the caret; elsewhere a key's text replaces the preedit.
    fn composes_in_text(&self) -> bool {
        false
    }
    /// Keys ended such a composition, and have done what they do.
    fn ended(&self) {}
    /// It gets no keys from here, so what it does answers none: it is in order with those that the window gets. (Wayland gives
    /// them to it first; Android asks it before the window.)
    fn apart(&self) -> bool {
        false
    }
    /// Keys go to the IME before the app (macOS's composing input source): printable keys skip asking TS.
    fn takes_keys(&self) -> bool {
        false
    }
}

fn secure(h: &dyn TextInputHandler) -> bool {
    const SECURE: u32 = 1;
    h.traits().is_some_and(|t| t.flags & SECURE != 0)
}

#[cfg(any(target_os = "linux", windows, test))]
/// Whether the IME should be on: an editable session that is not a password field.
pub(crate) fn wants_ime(h: Option<&dyn TextInputHandler>) -> bool {
    h.is_some_and(|h| h.active() == 1 && !secure(h))
}

/// What a system key message does. A release does none of it.
#[cfg(any(windows, test))]
#[derive(Clone, Copy, Default)]
pub(crate) struct NativeKey {
    /// Moves the caret, or starts a composition at it.
    pub(crate) caret: bool,
    /// Is for the text that has the focus, and no shortcut.
    pub(crate) text: bool,
    /// Can move the focus.
    pub(crate) leaves: bool,
}
type ImeEvent = Box<dyn FnOnce(&dyn TextInputHandler) + Send>;
enum Held {
    Down(Key),
    Up(Key),
    Unwanted(Key),
    /// `marks`: it shows a composition.
    Ime { run: ImeEvent, marks: bool },
    /// A press, a release, or the request to close the window. `inside`: on the text of the document that has the focus.
    Pointer { e: crate::input::Input, inside: bool },
    /// A key message as the system sent it (Windows): its input method answers inside the call.
    #[cfg(any(windows, test))]
    Native { run: Box<dyn FnOnce() + Send>, key: NativeKey },
}
impl Held {
    /// Starts from the caret or the text as they are shown.
    fn moves_caret(&self) -> bool {
        match self {
            Held::Down(k) | Held::Unwanted(k) => moves_caret(k.id),
            Held::Pointer { e, .. } => e.kind == crate::IN_DOWN,
            Held::Ime { marks, .. } => *marks && text_edit::handler().is_some_and(|h| !h.has_marked_text()),
            #[cfg(any(windows, test))]
            Held::Native { key, .. } => key.caret,
            _ => false,
        }
    }
    /// Does not pass through the input method, so it could overtake keys that do.
    fn passes_ime(&self) -> bool {
        match self {
            Held::Pointer { .. } => true,
            // A document's own key (Shift+Enter) goes to TS at once.
            Held::Down(k) => k.mods & (CONTROL | ALT | META) != 0 || text_edit::handler().is_some_and(|h| h.binds(k.id, k.mods, k.base)),
            _ => false,
        }
    }
    /// It is for the document it was made in, and for no other.
    fn for_text(&self) -> bool {
        match self {
            Held::Down(k) => k.mods & (CONTROL | ALT | META) == 0,
            Held::Unwanted(_) | Held::Ime { .. } => true,
            Held::Pointer { e, inside } => *inside && e.kind == crate::IN_DOWN,
            #[cfg(any(windows, test))]
            Held::Native { key, .. } => key.text,
            Held::Up(_) => false,
        }
    }
    /// What comes after it may be for something else.
    fn leaves(&self) -> bool {
        match self {
            Held::Down(k) | Held::Unwanted(k) => moves_focus(k),
            Held::Pointer { e, .. } => e.kind == crate::IN_DOWN,
            #[cfg(any(windows, test))]
            Held::Native { key, .. } => key.leaves,
            _ => false,
        }
    }
}
/// `field`: the only one it may go to.
struct Queued {
    e: Held,
    field: Option<u64>,
}
/// How long a shortcut or a press waits for the input method, once the window's thread has read all it sent.
#[cfg(any(target_os = "linux", test))]
const IME_ANSWER: Duration = Duration::from_millis(150);
/// Input waiting for TS, the clipboard or the input method.
#[derive(Default)]
struct Hold {
    /// A paste whose text another thread reads, and its field: all but a request to close waits for it.
    paste: Option<(u64, u64)>,
    queue: VecDeque<Queued>,
    /// What the input method made of keys that were sent before anything in `queue`.
    answers: VecDeque<Queued>,
    /// The barrier that typed text set, and its field, while what comes now is for that field.
    typed: Option<(u64, u64)>,
    /// The newest unanswered barrier: everything after it waits.
    focus: Option<u64>,
    /// The newest of those that a key or an edit set. A press waits for it: the app may move the focus a little later
    /// than its handler, and the press must come after that. Presses do not wait for each other.
    keys: Option<u64>,
    /// The newest unanswered key that went to TS while no text had the focus. It can give a field the focus, so keys wait
    /// only once a field has it.
    plain: Option<u64>,
    /// A thread is handing out the queue: what arrives meanwhile goes to its end.
    draining: bool,
    /// A held native key message runs: what it routes happens now.
    native: bool,
    /// Keys the input method has not answered, and since when the window's thread has had nothing from it to read.
    ime: Option<(u32, Option<Instant>)>,
}
impl Hold {
    fn idle(&self) -> bool {
        !self.draining && self.queue.is_empty() && self.answers.is_empty()
    }
    fn waits_for(&self, e: &Held) -> bool {
        let waits = match e {
            Held::Pointer { .. } => self.keys.is_some(),
            // Goes to TS's own queue, behind what the barrier waits for.
            Held::Up(_) => false,
            _ => self.waits(),
        };
        self.paste.is_some() || waits || (self.ime.is_some() && e.passes_ime())
    }
    /// An event that waits. After typed text it is meant for the same field, until something in between may move the focus.
    fn queued(&mut self, e: Held) -> Queued {
        let field = self.typed.filter(|(t, _)| self.focus == Some(*t) && e.for_text()).map(|(_, f)| f);
        if e.leaves() { self.typed = None; }
        Queued { e, field }
    }
    /// `token` waits for what was typed into `field`: so does all that is in the queue already.
    fn behind(&mut self, token: u64, field: u64) {
        self.typed = Some((token, field));
        for q in self.answers.iter_mut().chain(&mut self.queue) {
            if q.e.for_text() { q.field = Some(field); }
            if q.e.leaves() {
                self.typed = None;
                break;
            }
        }
    }
    /// The next event goes out as soon as the input method has answered, or has had its time.
    fn waits_for_ime(&self) -> bool {
        self.ime.is_some() && self.answers.is_empty() && self.queue.front().is_some_and(|q| q.e.passes_ime())
    }
    fn waits(&self) -> bool {
        self.paste.is_some() || self.focus.is_some() || (self.plain.is_some() && has_field())
    }
}
fn has_field() -> bool {
    text_edit::handler().is_some_and(|h| h.active() != 0)
}
/// Whether TS usually moves the focus for this key.
fn moves_focus(k: &Key) -> bool {
    use keymap::*;
    k.mods & (CONTROL | ALT | META) != 0 && !is_modifier(k.id) || matches!(k.id, K_TAB | K_ENTER | K_ESCAPE)
}
/// Whether the edit core moves the caret for this key, from the geometry it has.
pub(crate) fn moves_caret(id: u32) -> bool {
    use keymap::*;
    matches!(id, K_LEFT | K_RIGHT | K_UP | K_DOWN | K_HOME | K_END | K_PAGEUP | K_PAGEDOWN)
}
fn is_modifier(id: u32) -> bool {
    use keymap::*;
    matches!(id, K_SHIFT | K_CONTROL | K_ALT | K_META)
}

/// macos.m's key routing over the session's synchronous input handler.
#[derive(Default)]
pub(crate) struct Router {
    // Keep the field's privacy mode across TS callbacks that may move focus.
    asked: Mutex<VecDeque<(u64, Key, bool)>>,
    /// A key ended a composition in the text, which the input method hears once no key waits for TS: the caret may tell it.
    /// The field it was in: another one has its own connection by then.
    ended: AtomicU64,
    /// The last token. No lock: an answer takes the next one on the thread that gives it.
    seq: AtomicU64,
    hold: Mutex<Hold>,
    ime: Mutex<Option<Arc<dyn ImeClient>>>,
}

fn push(down: bool, k: &Key, flags: u32, token: u64) {
    let kind = if down { IN_KEYDOWN } else { IN_KEYUP };
    push_input(kind, k.id.into(), k.mods | flags, token as f64, k.code.into());
}

impl Router {
    pub(crate) fn set_ime(&self, ime: Option<Arc<dyn ImeClient>>) {
        *self.ime.lock() = ime;
    }
    pub(crate) fn ime(&self) -> Option<Arc<dyn ImeClient>> {
        self.ime.lock().clone()
    }
    fn flags(&self, k: &Key, queued: bool) -> u32 {
        let mut f = 0;
        if !k.text.units().is_empty() {
            f |= KEY_PRINTABLE;
        }
        if k.mods & SHIFT != 0 {
            f |= KEY_SHIFT;
        }
        f |= modifiers(k.mods);
        if self.ime().is_some_and(|i| i.takes_keys()) {
            f |= KEY_IME_SOURCE;
        }
        if queued {
            f |= KEY_QUEUED;
        }
        f
    }
    fn in_text(&self) -> bool {
        self.ime().is_some_and(|i| i.composes_in_text())
    }
    fn token(&self) -> u64 {
        self.seq.fetch_add(1, Relaxed) + 1
    }
    /// An answer lets keys go at once, on the thread that gives it. A thread that has one of these locks then would wait for
    /// itself for ever. Nobody has them for longer than a moment.
    #[cfg(debug_assertions)]
    fn assert_unlocked(&self) {
        const MOMENT: std::time::Duration = std::time::Duration::from_secs(5);
        let free = [self.hold.try_lock_for(MOMENT).is_some(), self.asked.try_lock_for(MOMENT).is_some(), self.ime.try_lock_for(MOMENT).is_some()];
        assert_eq!(free, [true; 3], "lapis: a lock of the router (hold, asked, ime) is held while its keys are answered");
    }
    /// Later input waits until TS has handled what it was sent so far.
    fn barrier(&self, focus: bool) -> u64 {
        let token = self.token();
        {
            let mut hold = self.hold.lock();
            if focus {
                (hold.focus, hold.keys) = (Some(token), Some(token));
            } else {
                hold.plain = Some(token);
            }
        }
        push_input(IN_BARRIER, 0, 0, token as f64, 0.);
        token
    }
    /// A pointer press or release, or the request to close the window, on its way to TS.
    pub(crate) fn pointer(&self, e: crate::input::Input) {
        // What is under it now is what the user pressed, wherever that is when its turn comes.
        let inside = e.kind == crate::IN_DOWN && text_edit::handler().is_some_and(|h| {
            let first = { let hold = self.hold.lock(); hold.idle() && hold.focus.is_none() && hold.paste.is_none() };
            h.press_at(e.a, e.b, first)
        });
        if let Some(e) = self.hold(Held::Pointer { e, inside }) {
            self.now(e);
        }
    }
    fn ime_took(&self) {
        let mut hold = self.hold.lock();
        let n = hold.ime.map_or(0, |(n, _)| n);
        hold.ime = Some((n + 1, None));
    }
    /// The window's thread has handled everything that came before `now`: how long it may sleep until it asks again
    /// (None: until the next event). An input method that never answers must not keep the shortcut.
    #[cfg(any(target_os = "linux", test))]
    pub(crate) fn ime_wait(&self, now: Instant) -> Option<Duration> {
        {
            let mut hold = self.hold.lock();
            let since = *hold.ime.as_mut()?.1.get_or_insert(now);
            if !hold.waits_for_ime() { return None; }
            let left = IME_ANSWER.saturating_sub(now.saturating_duration_since(since));
            if !left.is_zero() { return Some(left); }
            hold.ime = None;
        }
        self.release();
        self.ime_wait(now)
    }
    /// The next event of the window's thread. `now` is read before `poll`: a thread that was held up for longer than
    /// the input method has finds its answers first.
    #[cfg(any(target_os = "linux", test))]
    pub(crate) fn next_event<E, R>(
        &self,
        now: impl Fn() -> Instant,
        poll: impl Fn() -> Result<Option<E>, R>,
        sleep: impl Fn(Option<Duration>) -> Result<Option<E>, R>,
    ) -> Result<E, R> {
        loop {
            let at = now();
            if let Some(e) = poll()? { return Ok(e); }
            if let Some(e) = sleep(self.ime_wait(at))? { return Ok(e); }
        }
    }
    /// Queues the event if input has to wait; gives it back otherwise.
    fn hold(&self, e: Held) -> Option<Held> {
        let mut hold = self.hold.lock();
        let cancel = matches!(&e, Held::Pointer { e, .. } if e.kind == IN_CLOSE) && hold.paste.take().is_some();
        if hold.native || (hold.idle() && !hold.waits_for(&e)) {
            return Some(e);
        }
        // A key held down repeats while TS is busy: one press of it waits, not hundreds.
        if let Held::Down(k) = &e {
            // Only directly after itself: a release can carry another id (Shift went up first). Unknown keys all have id 0.
            if k.id != 0 && matches!(hold.queue.back(), Some(Queued { e: Held::Down(q), .. }) if (q.id, q.mods) == (k.id, k.mods)) {
                return None;
            }
        }
        let e = hold.queued(e);
        hold.queue.push_back(e);
        drop(hold);
        if cancel { self.release(); }
        None
    }
    /// Whether a key that comes now has to wait.
    #[cfg(any(target_os = "android", windows, test))]
    pub(crate) fn waiting(&self) -> bool {
        let hold = self.hold.lock();
        !hold.native && (!hold.idle() || hold.waits())
    }
    /// Runs a native key message when its turn comes. Only for a platform that drains on its window thread.
    #[cfg(any(windows, test))]
    pub(crate) fn later(&self, key: NativeKey, f: impl FnOnce() + Send + 'static) {
        if let Some(e) = self.hold(Held::Native { run: Box::new(f), key }) {
            self.now(e);
        }
    }
    /// Hands out what waited, until something makes the rest wait again.
    fn release(&self) {
        let mut dropped = 0;
        if std::mem::replace(&mut self.hold.lock().draining, true) {
            return;
        }
        loop {
            let (next, ime) = {
                let mut hold = self.hold.lock();
                let stop = if hold.answers.is_empty() { hold.queue.front().is_none_or(|q| hold.waits_for(&q.e)) } else { hold.waits() };
                let next = if stop { None } else { hold.answers.pop_front().or_else(|| hold.queue.pop_front()) };
                hold.draining = next.is_some();
                (next, stop && hold.waits_for_ime())
            };
            // TS's thread may have sent the input method its last key.
            if let Some(i) = self.ime().filter(|_| ime) { i.wake(); }
            let Some(Queued { e, field }) = next else { break };
            if field.is_some_and(|f| text_edit::handler().is_none_or(|h| h.active_session() != f)) {
                dropped += 1;
                continue;
            }
            if !has_field() && matches!(&e, Held::Ime { .. }) || matches!(&e, Held::Down(k) if !k.text.units().is_empty() && !moves_focus(k) && !has_field()) {
                dropped += 1;
            }
            self.now(e);
        }
        if dropped > 0 && cfg!(debug_assertions) {
            eprintln!("lapis: {dropped} events waited for the app, and then the text field they were for did not have the focus");
        }
    }
    /// The window is gone: nobody will answer, and nothing takes the input.
    pub(crate) fn clear(&self) {
        if std::mem::take(&mut *self.hold.lock()).paste.is_some() { eprintln!("lapis: paste dropped because the window closed"); }
        self.asked.lock().clear();
        self.ended.store(0, Relaxed);
    }
    /// Reads the clipboard on another thread, since the program that has it can take its time, and then has `apply` paste what
    /// came. It is false if `field` does not have the focus any more.
    #[cfg(target_os = "linux")]
    pub(crate) fn paste(self: &Arc<Self>, field: u64, platform: Arc<dyn EditPlatform>,
        apply: impl FnOnce(Option<Vec<u16>>) -> bool + Send + 'static, patience: Duration) {
        let id = (self.token(), field);
        {
            let mut hold = self.hold.lock();
            if hold.queue.iter().any(|q| matches!(&q.e, Held::Pointer { e, .. } if e.kind == IN_CLOSE)) { return; }
            hold.paste = Some(id);
        }
        let router = Arc::downgrade(self);
        let session = Arc::downgrade(&crate::session::current());
        let deadline = Instant::now() + patience;
        text_edit::after(patience, move || if let Some(r) = router.upgrade() { r.finish_paste(id, Err("timed out")); });
        let router = Arc::downgrade(self);
        let read = move || {
            let text = platform.pasteboard_read();
            let (Some(r), Some(s)) = (router.upgrade(), session.upgrade()) else { return };
            let run: ImeEvent = Box::new(move |_| {
                if !apply(text) { eprintln!("lapis: paste dropped because the field lost focus"); }
            });
            crate::session::with(&s, || r.finish_paste(id, if Instant::now() < deadline { Ok(run) } else { Err("timed out") }));
        };
        if std::thread::Builder::new().name("lapis-paste".into()).spawn(read).is_err() { self.finish_paste(id, Err("has no thread to read in")); }
    }
    #[cfg(target_os = "linux")]
    fn finish_paste(&self, id: (u64, u64), result: Result<ImeEvent, &str>) {
        let mut hold = self.hold.lock();
        if hold.paste != Some(id) { return; }
        hold.paste = None;
        match result {
            Ok(run) => hold.answers.push_front(Queued { e: Held::Ime { run, marks: false }, field: None }),
            Err(why) => eprintln!("lapis: paste dropped because it {why}"),
        }
        drop(hold);
        self.release();
    }
    /// Input that moves the caret came right after typed text: from here on everything waits for the text.
    pub(crate) fn behind(&self) -> bool {
        let Some(h) = text_edit::handler().filter(|h| h.take_typed()) else { return false };
        let token = self.barrier(true);
        self.hold.lock().behind(token, h.active_session());
        text_edit::watch(token, text_edit::PATIENCE);
        true
    }
    fn now(&self, e: Held) {
        if matches!(&e, Held::Down(k) if !is_modifier(k.id)) && self.in_text() {
            // The app and the route see a key of its own, not one of the composition.
            if let Some(h) = text_edit::handler().filter(|h| h.has_marked_text()) {
                h.finish_composing();
                self.ended.store(h.active_session(), Relaxed);
                self.settle(&*h);
                let mut hold = self.hold.lock();
                if hold.waits_for(&e) {
                    let e = hold.queued(e);
                    hold.queue.push_front(e);
                    return;
                }
            }
        }
        // After that: a word that was being composed counts as typed text only now.
        if e.moves_caret() && self.behind() {
            let mut hold = self.hold.lock();
            // What the input method gave back is older than the keys that wait.
            let answer = matches!(e, Held::Unwanted(_) | Held::Ime { .. });
            let e = hold.queued(e);
            if answer { hold.answers.push_front(e) } else { hold.queue.push_front(e) }
            drop(hold);
            self.release(); // TS may already have answered the barrier.
            return;
        }
        match e {
            Held::Down(k) => {
                self.press(k);
                self.tell_ended();
            }
            Held::Up(k) => push(false, &k, 0, 0),
            Held::Unwanted(k) => self.give_back(k),
            // The text of an asked key comes only with TS's answer to it. None comes once the barrier after the key is answered.
            Held::Pointer { e, .. } if e.kind == IN_CLOSE && self.asked.lock().back().is_some_and(|(t, ..)| *t > text_edit::answered()) => {
                {
                    let mut hold = self.hold.lock();
                    let e = hold.queued(Held::Pointer { e, inside: false });
                    hold.queue.push_front(e);
                }
                self.barrier(true);
            }
            Held::Pointer { e, .. } if e.kind == IN_CLOSE => crate::session::current().input.push(e),
            Held::Pointer { e, .. } => {
                crate::session::current().input.push(e);
                let token = self.token();
                self.hold.lock().focus = Some(token);
                push_input(IN_BARRIER, 0, 0, token as f64, 0.);
            }
            #[cfg(any(windows, test))]
            Held::Native { run, .. } => {
                self.hold.lock().native = true;
                run();
                self.hold.lock().native = false;
            }
            Held::Ime { run, .. } => {
                if let Some(h) = text_edit::handler() {
                    run(&*h);
                    self.settle(&*h);
                }
            }
        }
    }
    /// An edit that TS has to finish (a new paragraph, a command) moves the caret or the focus.
    pub(crate) fn settle(&self, h: &dyn TextInputHandler) {
        // What the input method did may be no input event, and a window at rest looks for nothing by itself.
        crate::session::current().wake();
        if h.take_unsettled() {
            self.barrier(true);
        }
    }
    /// What the IME did to the text (preedit, commit), in order with the keys. `marks`: `f` shows a composition, whose
    /// place is the caret that is shown.
    #[cfg_attr(any(target_os = "android", windows), allow(dead_code))]
    pub(crate) fn ime_event(&self, marks: bool, f: impl FnOnce(&dyn TextInputHandler) + Send + 'static) {
        self.answer(Held::Ime { run: Box::new(f), marks }, 1);
    }
    /// The same for something that may be a part of the last answer, and no answer to a key of its own.
    #[cfg(any(target_os = "linux", test))]
    pub(crate) fn ime_more(&self, marks: bool, f: impl FnOnce(&dyn TextInputHandler) + Send + 'static) {
        self.answer(Held::Ime { run: Box::new(f), marks }, 0);
    }
    /// `keys`: how many keys it answers.
    fn answer(&self, e: Held, keys: u32) {
        // This answers none of the keys that wait.
        let apart = self.ime().is_some_and(|i| i.apart());
        let e = {
            let mut hold = self.hold.lock();
            hold.ime = hold.ime.filter(|(n, _)| *n > keys).map(|(n, _)| (n - keys, None));
            if hold.draining || !hold.answers.is_empty() || hold.waits() || (apart && !hold.queue.is_empty()) {
                let e = hold.queued(e);
                if apart { hold.queue.push_back(e) } else { hold.answers.push_back(e) }
                None
            } else {
                Some(e)
            }
        };
        if let Some(e) = e { self.now(e); }
        self.release();
    }
    /// A key release: never routed (macos.m `keyUp:`).
    pub(crate) fn key_up(&self, k: Key) {
        if let Some(e) = self.hold(Held::Up(k)) {
            self.now(e);
        }
    }
    /// A key press (or an autorepeat) from the pump.
    pub(crate) fn key_down(&self, k: Key) {
        if let Some(e) = self.hold(Held::Down(k)) {
            self.now(e);
        }
    }
    fn press(&self, k: Key) {
        // A key the app does not know, for the input method only.
        if k.id == 0 {
            if self.ime().is_some_and(|i| i.forward(&k)) { self.ime_took(); }
            return;
        }
        if crate::back::lith_back_key(k.id, k.mods) { return; }
        let h = text_edit::handler().filter(|h| h.active() != 0);
        let Some(h) = h else {
            push(true, &k, 0, 0);
            if !is_modifier(k.id) { self.barrier(moves_focus(&k)); }
            return;
        };
        if h.surface_binding(k.id, k.mods, k.base) {
            push(true, &k, KEY_PLATFORM, 0);
            h.take_unsettled();
            self.barrier(true);
            return;
        }
        let queued = !self.asked.lock().is_empty();
        let r = h.route(self.flags(&k, queued), k.base, false);
        self.route(&*h, &k, r, false);
    }
    fn tell_ended(&self) {
        if !self.asked.lock().is_empty() { return; }
        let field = self.ended.swap(0, Relaxed);
        if field != 0 && text_edit::handler().is_some_and(|h| h.active_session() == field) {
            if let Some(i) = self.ime() { i.ended(); }
        }
    }
    /// TS answered asked keys (`editKeyReply`): the unhandled ones go on to the text input.
    pub(crate) fn drain_replies(&self) {
        #[cfg(debug_assertions)]
        self.assert_unlocked();
        {
            // TS answers in order: the newest answer settles every barrier before it.
            let done = text_edit::answered();
            let mut hold = self.hold.lock();
            hold.focus = hold.focus.filter(|t| *t > done);
            hold.keys = hold.keys.filter(|t| *t > done);
            hold.plain = hold.plain.filter(|t| *t > done);
        }
        self.drain_asked();
        self.release();
    }
    fn drain_asked(&self) {
        let Some(h) = text_edit::handler() else { return };
        while let Some((token, handled)) = h.take_key_reply() {
            let key = {
                let mut q = self.asked.lock();
                q.iter().position(|(t, ..)| *t == token).and_then(|i| q.remove(i))
            };
            let Some((_, k, was_secure)) = key else { continue };
            if handled || was_secure != secure(&*h) {
                continue;
            }
            let r = if h.active() != 0 { h.route(self.flags(&k, false), k.base, true) } else { ROUTE_TS };
            self.route(&*h, &k, r, true);
        }
        self.tell_ended();
    }
    /// The IME handed back a key it did not want (XIM forward-event from the server): the key binding table.
    #[cfg_attr(any(target_os = "android", windows), allow(dead_code))] // the Linux IME clients (XIM, text-input-v3, IBus)
    pub(crate) fn unwanted(&self, k: Key) {
        self.answer(Held::Unwanted(k), 1);
    }
    fn give_back(&self, k: Key) {
        let Some(h) = text_edit::handler().filter(|h| h.active() != 0) else {
            return;
        };
        h.begin_key();
        let consumed = interpret(&*h, &k, self.in_text());
        let res = h.end_key();
        if !(res == 1 || (res == 0 && consumed)) {
            // TS already has this keydown (as a platform key); only its default action is left.
            push(true, &k, KEY_DEFAULT_ONLY, 0);
            self.barrier(true);
        }
        self.settle(&*h);
    }
    fn route(&self, h: &dyn TextInputHandler, k: &Key, r: u32, replay: bool) {
        if r == ROUTE_TS {
            push(true, k, if replay { KEY_DEFAULT_ONLY } else { 0 }, 0);
            if moves_focus(k) { self.barrier(true); }
            return;
        }
        if r == ROUTE_ASK_TS {
            let token = self.token();
            let was_secure = secure(h);
            self.asked.lock().push_back((token, k.clone(), was_secure));
            let composing = if h.has_marked_text() { KEY_COMPOSING } else { 0 };
            push(true, k, KEY_ASK | composing, token);
            if moves_focus(k) { self.barrier(true); }
            return;
        }
        let mut composing = h.has_marked_text();
        h.begin_key();
        let consumed = if (ROUTE_COMMAND..ROUTE_COMMAND + COMMANDS.len() as u32).contains(&r) {
            h.key_edit(COMMANDS[(r - ROUTE_COMMAND) as usize], &[], self.in_text())
        } else {
            match self.ime() {
                Some(ime) if !secure(h) && ime.forward(k) => {
                    self.ime_took();
                    true
                }
                _ => interpret(h, k, self.in_text()),
            }
        };
        let res = h.end_key();
        // 1: the edit core handled it; 0 with a consumed key: the IME took it; else TS's ordinary keydown.
        let platform = res == 1 || (res == 0 && consumed);
        let marked = h.has_marked_text();
        if composing && !marked && self.in_text() { self.ended.store(h.active_session(), Relaxed); }
        composing = composing || marked;
        if platform {
            if !replay {
                push(true, k, KEY_PLATFORM | if composing { KEY_COMPOSING } else { 0 }, 0);
            }
        } else {
            push(true, k, if replay { KEY_DEFAULT_ONLY } else { 0 }, 0);
            if !is_modifier(k.id) { self.barrier(true); }
        }
        self.settle(h);
    }
}

fn modifiers(mods: u32) -> u32 {
    let mut flags = 0;
    if mods & CONTROL != 0 {
        flags |= MOD_SHORTCUT | MOD_WORD;
    }
    if mods & (ALT | META) != 0 {
        flags |= MOD_NON_TEXT;
    }
    flags
}

/// GTK-style key bindings. Text stays in KeyText during asynchronous replay.
pub(crate) fn binding(id: u32, mods: u32) -> Option<EditIntent> {
    use keymap::*;
    let flags = modifiers(mods);
    let (shift, word) = (mods & SHIFT != 0, flags & MOD_WORD != 0);
    if flags & MOD_NON_TEXT != 0 {
        return None;
    }
    let pick = |plain, extend| Some(if shift { extend } else { plain });
    match (id, word) {
        (K_BACKSPACE, false) => Some(EditIntent::DeleteBackward),
        (K_BACKSPACE, true) => Some(EditIntent::DeleteWordBackward),
        (K_DELETE, false) => Some(EditIntent::DeleteForward),
        (K_DELETE, true) => Some(EditIntent::DeleteWordForward),
        (K_LEFT, false) => pick(EditIntent::MoveLeft, EditIntent::ExtendLeft),
        (K_LEFT, true) => pick(EditIntent::MoveWordLeft, EditIntent::ExtendWordLeft),
        (K_RIGHT, false) => pick(EditIntent::MoveRight, EditIntent::ExtendRight),
        (K_RIGHT, true) => pick(EditIntent::MoveWordRight, EditIntent::ExtendWordRight),
        (K_UP, false) => pick(EditIntent::MoveUp, EditIntent::ExtendUp),
        (K_UP, true) => pick(EditIntent::MoveToBeginningOfParagraph, EditIntent::ExtendToBeginningOfParagraph),
        (K_DOWN, false) => pick(EditIntent::MoveDown, EditIntent::ExtendDown),
        (K_DOWN, true) => pick(EditIntent::MoveToEndOfParagraph, EditIntent::ExtendToEndOfParagraph),
        (K_HOME, false) => pick(EditIntent::MoveToBeginningOfLine, EditIntent::ExtendToBeginningOfLine),
        (K_HOME, true) => pick(EditIntent::MoveToBeginningOfDocument, EditIntent::ExtendToBeginningOfDocument),
        (K_END, false) => pick(EditIntent::MoveToEndOfLine, EditIntent::ExtendToEndOfLine),
        (K_END, true) => pick(EditIntent::MoveToEndOfDocument, EditIntent::ExtendToEndOfDocument),
        (K_PAGEUP, false) => pick(EditIntent::PageUp, EditIntent::ExtendPageUp),
        (K_PAGEDOWN, false) => pick(EditIntent::PageDown, EditIntent::ExtendPageDown),
        (K_ENTER, false) => Some(EditIntent::InsertNewline),
        (K_TAB, false) => pick(EditIntent::InsertTab, EditIntent::InsertBacktab),
        (K_ESCAPE, false) => Some(EditIntent::Cancel),
        _ => None,
    }
}

/// The IME step without an input method: true when it called into the handler (macOS's `handleEvent:` result).
pub(crate) fn interpret(h: &dyn TextInputHandler, k: &Key, in_text: bool) -> bool {
    let Some(intent) = k.intent() else { return false };
    h.key_edit(intent, k.text.units(), in_text);
    true
}

/// The session's edit platform while a Linux, Android or Windows kernel window is open.
pub(crate) struct EditHooks {
    pub(crate) router: Arc<Router>,
    /// The window whose own thread must run what waited (Windows: held key messages). None: the replying thread does.
    #[cfg_attr(target_os = "macos", allow(dead_code))]
    window: Option<Arc<dyn ImeClient>>,
    /// In-process clipboard text: the fallback where the session has no system clipboard (headless, no usable protocol).
    clipboard: Mutex<Option<Vec<u16>>>,
}

impl EditHooks {
    pub(crate) fn new(router: Arc<Router>) -> Self {
        EditHooks { router, window: None, clipboard: Mutex::new(None) }
    }
    fn write_clipboard(&self, system: Option<&dyn crate::clipboard::Backend>, text: &[u16]) -> bool {
        if let Some(c) = system {
            let content = crate::clipboard::Content { text: Some(String::from_utf16_lossy(text)), ..Default::default() };
            return c.write(&content).is_ok();
        }
        *self.clipboard.lock() = Some(text.to_vec());
        true
    }
    /// TS's answers wake `window`, whose thread then calls [`Router::drain_replies`].
    #[cfg(any(windows, test))]
    pub(crate) fn on_window_thread(router: Arc<Router>, window: Arc<dyn ImeClient>) -> Self {
        EditHooks { window: Some(window), ..Self::new(router) }
    }
}

impl EditPlatform for EditHooks {
    fn invalidate(&self) {
        #[cfg(target_os = "linux")]
        let paste = self.router.hold.lock().paste;
        #[cfg(target_os = "linux")]
        if let Some(id) = paste.filter(|&(_, field)| text_edit::handler().is_none_or(|h| h.active_session() != field)) {
            self.router.finish_paste(id, Err("lost focus"));
        }
        if let Some(i) = self.router.ime() {
            i.update();
        }
    }
    fn discard_marked(&self) {
        if let Some(i) = self.router.ime() {
            i.reset();
        }
    }
    // The session's system clipboard when there is one (lapis-host `clipboard`: X11 CLIPBOARD, Wayland ext-data-control); a headless
    // or protocol-less process keeps the in-process text.
    fn pasteboard_has_text(&self) -> bool {
        match crate::clipboard::system() {
            Some(c) => c.has(crate::clipboard::Kind::Text).unwrap_or(false),
            None => self.clipboard.lock().is_some(),
        }
    }
    fn pasteboard_read(&self) -> Option<Vec<u16>> {
        match crate::clipboard::system() {
            Some(c) => c.read(crate::clipboard::Kind::Text).ok().flatten().map(|b| String::from_utf8_lossy(&b).encode_utf16().collect()),
            None => self.clipboard.lock().clone(),
        }
    }
    #[cfg(target_os = "linux")]
    fn paste_wait(&self) -> Option<(Arc<Router>, Duration)> {
        crate::clipboard::system().map(|_| (self.router.clone(), text_edit::PATIENCE))
    }
    fn pasteboard_write(&self, text: &[u16]) -> bool {
        self.write_clipboard(crate::clipboard::system(), text)
    }
    fn word_range(&self, _text: &[u16], _pos: usize) -> Option<(usize, usize)> {
        None
    }
    fn blink_period(&self) -> Option<(f64, f64)> {
        #[cfg(target_os = "linux")]
        let system = crate::linux::blink_period();
        #[cfg(windows)]
        // SAFETY: no arguments, no state of ours.
        let system = inverted_every(unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCaretBlinkTime() });
        // Android's own fields blink at this rate; it has no setting.
        #[cfg(not(any(target_os = "linux", windows)))]
        let system = None;
        system.or(Some((500., 500.)))
    }
    #[cfg(any(not(target_os = "macos"), test))]
    fn wake_replies(&self) {
        match &self.window {
            // The answer is already published ([`text_edit::answer`]), and every one wakes: whether input waits for it is the
            // window thread's to know. What the input method shows may not have changed at all.
            Some(w) => w.wake(),
            None => self.router.drain_replies(),
        }
    }
    fn pointer(&self, e: crate::input::Input) -> Option<crate::input::Input> {
        self.router.pointer(e);
        None
    }
}

/// Windows tells how long the caret stays on or off: 0 it cannot tell, INFINITE never changes.
#[cfg(any(windows, test))]
fn inverted_every(ms: u32) -> Option<(f64, f64)> {
    match ms {
        0 => None,
        u32::MAX => Some((500., 0.)),
        ms => Some((ms.into(), ms.into())),
    }
}

/// UTF-8 byte offset into `s` (a protocol's cursor / length) → UTF-16 units; clamped to char boundaries.
#[cfg_attr(any(target_os = "android", windows), allow(dead_code))] // the Linux IME clients (XIM, text-input-v3, IBus)
pub(crate) fn utf8_to_utf16(s: &str, bytes: usize) -> usize {
    s.char_indices().take_while(|(i, _)| *i < bytes).map(|(_, c)| c.len_utf16()).sum()
}

/// Where the candidate window goes, in window points (top-left origin): the marked text's first rectangle,
/// else the caret.
#[cfg_attr(target_os = "android", allow(dead_code))] // the Linux IME clients and Windows IMM32
pub(crate) fn cursor_rect(h: &dyn TextInputHandler) -> Option<[f64; 4]> {
    if h.has_marked_text() {
        let (loc, len) = h.marked_range();
        if let Some((r, _)) = h.first_rect(loc, len) {
            return Some(r);
        }
    }
    h.caret_rect().or_else(|| h.first_rect(NOT_FOUND, 0).map(|(r, _)| r))
}

#[cfg(test)]
mod ordering;

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write as _;
    use crate::session::{self, WindowHostEndpoint};
    use crate::text_edit::{ROUTE_IME, MOD_SHORTCUT};

    #[test]
    fn a_present_but_finished_clipboard_cannot_fall_back_to_private_text() {
        use crate::clipboard::{Backend, Content, Error, Kind};
        struct Finished;
        impl Backend for Finished {
            fn name(&self) -> &'static str { "wayland" }
            fn has(&self, _: Kind) -> Result<bool, Error> { Err(Error::Failed("finished".into())) }
            fn read(&self, _: Kind) -> Result<Option<Vec<u8>>, Error> { Err(Error::Failed("finished".into())) }
            fn write(&self, _: &Content) -> Result<(), Error> { Err(Error::Failed("finished".into())) }
            fn owns(&self) -> bool { false }
            fn clear(&self) -> Result<(), Error> { Err(Error::Failed("finished".into())) }
        }
        let hooks = EditHooks::new(Arc::new(Router::default()));
        assert!(hooks.write_clipboard(None, &[65]));
        assert!(!hooks.write_clipboard(Some(&Finished), &[66]));
        assert_eq!(*hooks.clipboard.lock(), Some(vec![65]));
    }

    #[test]
    fn a_caret_blinks_where_the_system_tells_nothing() {
        let hooks = EditHooks::new(Arc::new(Router::default()));
        assert!(hooks.blink_period().is_some_and(|(on, off)| on > 0. && off >= 0.));
        #[cfg(target_os = "linux")]
        assert_eq!(hooks.blink_period(), Some((500., 500.)), "no window has asked the desktop");
        assert_eq!([0, 530, u32::MAX].map(inverted_every), [None, Some((530., 530.)), Some((500., 0.))]);
    }

    /// A T0 stand-in: one field of text with a caret, marked text, the AppKit key protocol.
    #[derive(Default)]
    pub(crate) struct Fake {
        pub(crate) s: Mutex<FakeState>,
    }
    #[derive(Default)]
    pub(crate) struct FakeState {
        field: u64,
        pub(crate) active: u32,
        pub(crate) text: Vec<u16>,
        pub(crate) caret: usize,
        pub(crate) marked: Option<(usize, usize)>,
        pub(crate) ask: bool,
        answer_barrier: Option<Arc<Router>>,
        secure: bool,
        pub(crate) log: Vec<String>,
        pub(crate) replies: VecDeque<(u64, bool)>,
        handled: bool,
        unhandled: bool,
    }
    impl Fake {
        pub(crate) fn text(&self) -> String {
            String::from_utf16_lossy(&self.s.lock().text)
        }
    }
    impl TextInputHandler for Fake {
        fn traits(&self) -> Option<text_edit::LithTextTraits> {
            Some(text_edit::LithTextTraits {
                flags: u32::from(self.s.lock().secure),
                ..Default::default()
            })
        }
        fn active(&self) -> u32 {
            self.s.lock().active
        }
        fn active_session(&self) -> u64 { self.s.lock().field }
        fn take_typed(&self) -> bool {
            let Some(router) = self.s.lock().answer_barrier.take() else { return false };
            // Publishing the barrier wakes TS before the arrow enters the queue.
            session::current().set_wake(Some(Arc::new(move || {
                session::current().set_wake(None);
                let barrier = crate::input::drain_inputs().into_iter().find(|e| e.kind == IN_BARRIER).unwrap();
                text_edit::answer(barrier.a as u64);
                router.drain_replies();
            })));
            true
        }
        fn has_marked_text(&self) -> bool {
            self.s.lock().marked.is_some()
        }
        fn marked_range(&self) -> (u64, u64) {
            self.s.lock().marked.map_or((NOT_FOUND, 0), |(a, b)| (a as u64, (b - a) as u64))
        }
        fn selected_range(&self) -> (u64, u64) {
            (self.s.lock().caret as u64, 0)
        }
        fn substring(&self, loc: u64, len: u64) -> Option<(Vec<u16>, (u64, u64))> {
            let s = self.s.lock();
            let a = (loc as usize).min(s.text.len());
            let b = (a + len as usize).min(s.text.len());
            Some((s.text[a..b].to_vec(), (a as u64, (b - a) as u64)))
        }
        fn set_marked_text(&self, text: &[u16], sel: (u64, u64), repl: (u64, u64)) {
            let mut s = self.s.lock();
            let (a, b) = match (s.marked, repl.0) {
                (_, l) if l != NOT_FOUND => (l as usize, (l + repl.1) as usize),
                (Some(m), _) => m,
                (None, _) => (s.caret, s.caret),
            };
            s.text.splice(a..b, text.iter().copied());
            s.marked = (!text.is_empty()).then_some((a, a + text.len()));
            s.caret = a + (sel.0 as usize).min(text.len());
            s.log.push(format!("mark {} {}", String::from_utf16_lossy(text), sel.0));
            s.handled = true;
        }
        fn insert_text(&self, text: &[u16], repl: (u64, u64)) {
            let mut s = self.s.lock();
            let (a, b) = match (s.marked.take(), repl.0) {
                (_, l) if l != NOT_FOUND => (l as usize, (l + repl.1) as usize),
                (Some(m), _) => m,
                (None, _) => (s.caret, s.caret),
            };
            s.text.splice(a..b, text.iter().copied());
            s.caret = a + text.len();
            s.log.push(format!("insert {}", String::from_utf16_lossy(text)));
            s.handled = true;
        }
        fn unmark_text(&self) {
            self.s.lock().marked = None;
        }
        fn intent(&self, intent: Option<lapis_edit::keymap::EditIntent>) -> bool {
            #[cfg(target_os = "linux")]
            if intent == Some(EditIntent::Paste) {
                let field = self.active_session();
                return text_edit::paste(field, move |text| {
                    let h = text_edit::handler().unwrap();
                    if h.active_session() != field { return false; }
                    if let Some(text) = text { h.insert_text(&text, (NOT_FOUND, 0)); }
                    true
                });
            }
            let mut s = self.s.lock();
            s.log.push(format!("{intent:?}"));
            let ok = match intent {
                Some(EditIntent::DeleteBackward) if s.caret > 0 => {
                    let c = s.caret;
                    s.text.remove(c - 1);
                    s.caret -= 1;
                    true
                }
                Some(EditIntent::MoveLeft) => {
                    s.caret = s.caret.saturating_sub(1);
                    true
                }
                Some(EditIntent::Copy | EditIntent::SelectAll) => true,
                _ => false,
            };
            if ok {
                s.handled = true;
            } else {
                s.unhandled = true;
            }
            ok
        }
        fn first_rect(&self, loc: u64, len: u64) -> Option<([f64; 4], (u64, u64))> {
            Some(([10. + loc as f64 * 8., 20., len as f64 * 8., 16.], (loc, len)))
        }
        fn character_index(&self, _: f64, _: f64) -> u64 {
            NOT_FOUND
        }
        fn visible_rect(&self) -> Option<[f64; 4]> {
            None
        }
        fn caret_rect(&self) -> Option<[f64; 4]> {
            Some([10. + self.s.lock().caret as f64 * 8., 20., 1., 16.])
        }
        fn route(&self, flags: u32, base: u32, after_ts: bool) -> u32 {
            let s = self.s.lock();
            if s.active == 0 {
                return ROUTE_TS;
            }
            if s.marked.is_some() || (flags & KEY_IME_SOURCE != 0 && flags & KEY_PRINTABLE != 0 && flags & MOD_SHORTCUT == 0) {
                return ROUTE_IME;
            }
            if !after_ts && (s.ask || flags & KEY_QUEUED != 0) {
                return ROUTE_ASK_TS;
            }
            if flags & MOD_SHORTCUT != 0 {
                return match char::from_u32(base) {
                    Some('c') => ROUTE_COMMAND,
                    Some('v') => ROUTE_COMMAND + 2,
                    Some('a') => ROUTE_COMMAND + 3,
                    _ if flags & KEY_PRINTABLE == 0 => ROUTE_IME,
                    _ => ROUTE_TS,
                };
            }
            ROUTE_IME
        }
        fn begin_key(&self) {
            let mut s = self.s.lock();
            (s.handled, s.unhandled) = (false, false);
        }
        fn end_key(&self) -> u32 {
            let s = self.s.lock();
            if s.unhandled && !s.handled {
                2
            } else {
                u32::from(s.handled)
            }
        }
        fn menu_state(&self) -> u32 {
            0
        }
        fn window_key(&self, _: bool) {}
        fn take_key_reply(&self) -> Option<(u64, bool)> {
            self.s.lock().replies.pop_front()
        }
    }

    /// Ends the process when the test that has it takes a minute: one that waits for ever says nothing, and holds up the rest.
    pub(crate) struct Limit(#[allow(dead_code)] std::sync::mpsc::Sender<()>);
    impl Limit {
        #[track_caller]
        pub(crate) fn new() -> Self {
            let (alive, ended) = std::sync::mpsc::channel::<()>();
            let at = std::panic::Location::caller();
            let test = std::thread::current().name().unwrap_or_default().to_owned();
            std::thread::spawn(move || {
                if ended.recv_timeout(Duration::from_secs(60)) != Err(std::sync::mpsc::RecvTimeoutError::Timeout) { return; }
                // eprintln! writes to the captured output, which an abort loses
                let _ = writeln!(std::io::stderr(), "{test} ({at}) has not ended after 60 s. Its threads:\n{}", threads());
                std::process::abort();
            });
            Self(alive)
        }
    }
    /// Name, state, kernel function and system call (with its first arguments: the address of a lock) of each thread.
    fn threads() -> String {
        let mut out = String::new();
        for task in std::fs::read_dir("/proc/self/task").into_iter().flatten().flatten() {
            let read = |file: &str| std::fs::read_to_string(task.path().join(file)).unwrap_or_default().trim().to_owned();
            let state = read("status").lines().find(|l| l.starts_with("State:")).unwrap_or_default().to_owned();
            let call: Vec<_> = read("syscall").split(' ').take(4).map(str::to_owned).collect();
            out += &format!("  {:16} {state}  {}  {}\n", read("comm"), read("wchan"), call.join(" "));
        }
        out
    }

    #[track_caller]
    pub(crate) fn with_fake<R>(f: impl FnOnce(&Arc<Fake>, &Arc<WindowHostEndpoint>) -> R) -> R {
        let _limit = Limit::new();
        let session = Arc::new(WindowHostEndpoint::default());
        let fake = Arc::new(Fake::default());
        fake.s.lock().active = 1;
        session::with(&session, || {
            text_edit::set_handler(Some(fake.clone()));
            f(&fake, &session)
        })
    }

    fn keys() -> Vec<(u32, u64, u32, f64)> {
        crate::input::drain_inputs().into_iter().filter(|e| e.kind != IN_BARRIER).map(|e| (e.kind, e.id, e.seq, e.a)).collect()
    }

    #[cfg(target_os = "linux")]
    mod paste {
        use super::*;
        use crate::clipboard::{Backend, Content, Error, Kind};
        use std::sync::mpsc::{channel, Receiver, Sender};

        const LIMIT: Duration = Duration::from_secs(3);
        struct Slow {
            hooks: EditHooks,
            patience: Duration,
            entered: Sender<()>,
            read: Mutex<Receiver<()>>,
            finished: Sender<()>,
        }
        impl Drop for Slow {
            fn drop(&mut self) { let _ = self.finished.send(()); }
        }
        impl EditPlatform for Slow {
            fn paste_wait(&self) -> Option<(Arc<Router>, Duration)> { Some((self.hooks.router.clone(), self.patience)) }
            fn pasteboard_read(&self) -> Option<Vec<u16>> {
                self.read(Kind::Text).unwrap().map(|bytes| bytes.into_iter().map(u16::from).collect())
            }
            fn pasteboard_write(&self, _: &[u16]) -> bool { unreachable!() }
            fn word_range(&self, _: &[u16], _: usize) -> Option<(usize, usize)> { None }
            fn invalidate(&self) { self.hooks.invalidate(); }
            fn pointer(&self, e: crate::input::Input) -> Option<crate::input::Input> { self.hooks.pointer(e) }
            fn wake_replies(&self) { self.hooks.wake_replies(); }
        }
        impl Backend for Slow {
            fn name(&self) -> &'static str { "x11" }
            fn has(&self, _: Kind) -> Result<bool, Error> { Ok(true) }
            fn owns(&self) -> bool { false }
            fn read(&self, kind: Kind) -> Result<Option<Vec<u8>>, Error> {
                assert_eq!(kind, Kind::Text);
                #[cfg(debug_assertions)]
                self.hooks.router.assert_unlocked();
                self.entered.send(()).unwrap();
                self.read.lock().recv_timeout(2 * LIMIT).unwrap();
                Ok(Some(b"abc".to_vec()))
            }
            fn write(&self, _: &Content) -> Result<(), Error> { unreachable!() }
            fn clear(&self) -> Result<(), Error> { unreachable!() }
        }

        fn waiting(patience: Duration, during: impl FnOnce(&Fake, &Router), after: impl FnOnce(&Fake)) {
            with_fake(|fake, session| {
                let router = Arc::new(Router::default());
                let (entered, reading) = channel();
                let (release, read) = channel();
                let (finished, done) = channel();
                let hooks = EditHooks::new(router.clone());
                text_edit::set_platform(Some(Arc::new(Slow { hooks, patience, entered, read: Mutex::new(read), finished })));
                fake.s.lock().field = 1;
                let (returned, keys) = channel();
                let (s, r) = (session.clone(), router.clone());
                std::thread::spawn(move || session::with(&s, || {
                    r.key_down(Key::plain('v' as u32, CONTROL));
                    r.key_down(Key::plain('x' as u32, 0));
                    returned.send(()).unwrap();
                }));
                reading.recv_timeout(LIMIT).expect("the clipboard was asked");
                keys.recv_timeout(LIMIT).expect("both keys returned while the read waited");
                settled(fake, &router);
                if patience == text_edit::PATIENCE { assert_eq!(fake.text(), ""); }
                during(fake, &router);
                // The worker holds the last reference until it delivers or drops the result.
                text_edit::set_platform(None);
                release.send(()).unwrap();
                done.recv_timeout(LIMIT).unwrap();
                after(fake);
            });
        }

        #[test]
        fn close_cancels_a_paste_after_earlier_keys() {
            waiting(text_edit::PATIENCE, |fake, r| {
                r.key_down(Key::plain('v' as u32, CONTROL));
                push_input(IN_CLOSE, 0, 0, 0., 0.);
                assert_eq!(fake.text(), "x");
                assert_eq!(keys().last().unwrap().0, IN_CLOSE);
            }, |fake| assert_eq!(fake.text(), "x"));
        }

        #[test]
        fn paste_then_type_then_backspace() {
            waiting(text_edit::PATIENCE, |fake, r| {
                r.key_down(Key::plain(keymap::K_BACKSPACE, 0));
                assert!(fake.s.lock().log.is_empty());
            }, |fake| {
                assert_eq!(fake.text(), "abc");
                assert_eq!(fake.s.lock().log, ["insert abc", "insert x", "Some(DeleteBackward)"]);
            });
        }

        #[test]
        fn a_paste_loses_focus_but_keys_go_on() {
            waiting(text_edit::PATIENCE, |fake, _| {
                fake.s.lock().field = 2;
                text_edit::invalidate_character_coordinates();
                assert_eq!(fake.text(), "x");
            }, |fake| assert_eq!(fake.text(), "x"));
        }

        #[test]
        fn an_expired_paste_ignores_a_late_answer() {
            waiting(Duration::from_millis(20), |fake, _| {
                let (wake, woken) = channel();
                session::current().set_wake(Some(Arc::new(move || { let _ = wake.send(()); })));
                if fake.text().is_empty() { woken.recv_timeout(LIMIT).unwrap(); }
                assert_eq!(fake.text(), "x");
            }, |fake| assert_eq!(fake.text(), "x"));
        }

        #[test]
        fn a_closed_window_drops_the_paste_and_queue() {
            waiting(text_edit::PATIENCE, |_, r| r.clear(), |fake| assert_eq!(fake.text(), ""));
        }
    }

    /// TS has handled everything sent so far.
    fn settled(fake: &Fake, r: &Router) {
        text_edit::answer(r.seq.load(Relaxed));
        let _ = fake;
        r.drain_replies();
    }

    /// Its text can come long after the key, when the window rests again.
    #[test]
    fn text_from_the_input_method_wakes_the_window() {
        with_fake(|fake, session| {
            let wakes = Arc::new(std::sync::atomic::AtomicU32::new(0));
            let n = wakes.clone();
            session.set_wake(Some(Arc::new(move || { n.fetch_add(1, std::sync::atomic::Ordering::Relaxed); })));
            Router::default().ime_event(false, |h| h.insert_text(&[0x4f60], (text_edit::NOT_FOUND, 0)));
            assert_eq!(fake.text(), "你");
            assert_eq!(wakes.load(std::sync::atomic::Ordering::Relaxed), 1);
        });
    }

    #[test]
    fn printable_and_named_keys_edit_the_session_and_reach_ts_as_platform_keys() {
        with_fake(|fake, _| {
            let r = Router::default();
            r.key_down(Key::plain('a' as u32, 0));
            r.key_down(Key::plain('中' as u32, 0));
            r.key_down(Key::plain(keymap::K_BACKSPACE, 0));
            r.key_up(Key::plain('a' as u32, 0));
            assert_eq!(fake.text(), "a");
            assert_eq!(
                keys(),
                vec![
                    (IN_KEYDOWN, 'a' as u64, KEY_PLATFORM, 0.),
                    (IN_KEYDOWN, '中' as u64, KEY_PLATFORM, 0.),
                    (IN_KEYDOWN, keymap::K_BACKSPACE as u64, KEY_PLATFORM, 0.),
                    (IN_KEYUP, 'a' as u64, 0, 0.),
                ]
            );
            // Unhandled intent (single-line Enter): TS's ordinary keydown. Ctrl+C: the copy command.
            r.key_down(Key::plain(keymap::K_ENTER, 0));
            settled(fake, &r);
            r.key_down(Key::plain('c' as u32, CONTROL));
            // Ctrl+B: an app shortcut, not text.
            r.key_down(Key::plain('b' as u32, CONTROL));
            assert_eq!(fake.text(), "a");
            assert_eq!(
                keys(),
                vec![
                    (IN_KEYDOWN, keymap::K_ENTER as u64, 0, 0.),
                    (IN_KEYDOWN, 'c' as u64, CONTROL | KEY_PLATFORM, 0.),
                    (IN_KEYDOWN, 'b' as u64, CONTROL, 0.),
                ]
            );
            assert!(fake.s.lock().log.contains(&"Some(Copy)".into()));
            // No active session: plain keydowns.
            settled(fake, &r);
            fake.s.lock().active = 0;
            r.key_down(Key::plain('x' as u32, SHIFT));
            assert_eq!(keys(), vec![(IN_KEYDOWN, 'x' as u64, SHIFT, 0.)]);
        });
    }

    #[test]
    fn an_arrow_runs_when_its_barrier_is_answered_before_queueing() {
        with_fake(|fake, _| {
            let r = Arc::new(Router::default());
            r.key_down(Key::plain('a' as u32, 0));
            fake.s.lock().answer_barrier = Some(r.clone());
            r.key_down(Key::plain(keymap::K_LEFT, 0));
            assert_eq!(text_edit::answered(), 1);
            assert_eq!(fake.selected_range(), (0, 0));
            r.key_down(Key::plain('b' as u32, 0));
            assert_eq!(fake.text(), "ba");
        });
    }

    #[test]
    fn asked_keys_wait_for_the_ts_reply_and_queue_behind_each_other() {
        with_fake(|fake, _| {
            let r = Router::default();
            fake.s.lock().ask = true;
            r.key_down(Key::plain('a' as u32, 0));
            fake.s.lock().ask = false;
            // Queued behind the first: asked too.
            r.key_down(Key::plain('b' as u32, 0));
            assert_eq!(keys(), vec![(IN_KEYDOWN, 'a' as u64, KEY_ASK, 1.), (IN_KEYDOWN, 'b' as u64, KEY_ASK, 2.)]);
            assert_eq!(fake.text(), "");
            // TS prevented 'a', not 'b'; Enter after TS: default only.
            fake.s.lock().replies.extend([(1, true), (2, false)]);
            r.drain_replies();
            assert_eq!(fake.text(), "b");
            assert!(keys().is_empty(), "a handled replay sends nothing");
            fake.s.lock().ask = true;
            r.key_down(Key::plain(keymap::K_ENTER, 0));
            fake.s.lock().replies.push_back((3, false));
            r.drain_replies();
            assert_eq!(keys(), vec![(IN_KEYDOWN, keymap::K_ENTER as u64, KEY_ASK, 3.), (IN_KEYDOWN, keymap::K_ENTER as u64, KEY_DEFAULT_ONLY, 0.)]);
        });
    }

    #[cfg(debug_assertions)]
    #[test]
    fn an_answer_under_a_lock_of_the_router_is_reported() {
        with_fake(|_, _| {
            let r = Arc::new(Router::default());
            text_edit::set_platform(Some(Arc::new(EditHooks::new(r.clone()))));
            let held = r.asked.lock();
            let answered = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| text_edit::answer(1)));
            drop(held);
            let message = answered.expect_err("it says so");
            assert!(message.downcast_ref::<String>().unwrap().contains("a lock of the router"));
            text_edit::answer(1);
        });
    }

    /// TS has the key but not its text yet.
    #[test]
    fn the_window_closes_after_the_text_of_asked_keys() {
        with_fake(|fake, _| {
            let r = Arc::new(Router::default());
            text_edit::set_platform(Some(Arc::new(EditHooks::new(r.clone()))));
            let close = || push_input(IN_CLOSE, 0, 0, 0., 0.);
            let closes = || crate::input::drain_inputs().iter().filter(|e| e.kind == IN_CLOSE).count();
            fake.s.lock().ask = true;
            r.key_down(Key::plain('a' as u32, 0));
            close();
            assert_eq!(closes(), 0);
            fake.s.lock().replies.push_back((1, false));
            settled(fake, &r);
            assert_eq!((fake.text().as_str(), closes()), ("a", 1));
            close();
            assert_eq!(closes(), 1, "nothing is asked");
            // The key waits for a press itself, and is asked only then.
            push_input(crate::IN_DOWN, 0, 0, 0., 0.);
            r.key_down(Key::plain('b' as u32, 0));
            close();
            settled(fake, &r);
            assert_eq!((fake.text().as_str(), closes()), ("a", 0));
            let token = r.asked.lock()[0].0;
            fake.s.lock().replies.push_back((token, false));
            settled(fake, &r);
            assert_eq!((fake.text().as_str(), closes()), ("ab", 1));
            // A key that is never answered.
            r.key_down(Key::plain('c' as u32, 0));
            close();
            assert_eq!(closes(), 0);
            settled(fake, &r);
            assert_eq!((fake.text().as_str(), closes()), ("ab", 1));
        });
    }

    #[test]
    fn a_password_key_cannot_be_replayed_into_a_public_field() {
        with_fake(|fake, _| {
            let router = Router::default();
            fake.s.lock().ask = true;
            fake.s.lock().secure = true;
            router.key_down(Key::plain('x' as u32, 0));
            assert_eq!(keys(), vec![(IN_KEYDOWN, 'x' as u64, KEY_ASK, 1.)]);
            fake.s.lock().secure = false;
            let ime = Arc::new(TakeAll(Mutex::default()));
            router.set_ime(Some(ime.clone()));
            fake.s.lock().replies.push_back((1, false));
            router.drain_replies();
            assert!(ime.0.lock().is_empty());
            assert_eq!(fake.text(), "");
        });
    }

    struct TakeAll(Mutex<Vec<Key>>);
    impl ImeClient for TakeAll {
        fn update(&self) {}
        fn reset(&self) {}
        fn forward(&self, k: &Key) -> bool {
            self.0.lock().push(k.clone());
            true
        }
        fn takes_keys(&self) -> bool {
            true
        }
    }

    #[test]
    fn stale_window_cannot_clear_new_edit_hooks() {
        with_fake(|_, _| {
            let hooks = || Arc::new(EditHooks::new(Arc::new(Router::default()))) as Arc<dyn EditPlatform>;
            let old = hooks();
            let new = hooks();
            text_edit::set_platform(Some(old.clone()));
            text_edit::set_platform(Some(new.clone()));
            text_edit::clear_platform(&old);
            assert!(text_edit::has_platform());
            text_edit::clear_platform(&new);
            assert!(!text_edit::has_platform());
        });
    }

    #[test]
    fn an_ime_that_takes_keys_gets_them_before_the_bindings() {
        with_fake(|fake, _| {
            let r = Router::default();
            let ime = Arc::new(TakeAll(Mutex::new(Vec::new())));
            r.set_ime(Some(ime.clone()));
            fake.s.lock().ask = true;
            // Printable with an IME source: straight to the IME even with key listeners (macOS rule 1).
            r.key_down(Key::plain('n' as u32, 0));
            assert_eq!(keys(), vec![(IN_KEYDOWN, 'n' as u64, KEY_PLATFORM, 0.)]);
            assert_eq!(ime.0.lock().len(), 1);
            // The IME hands back Backspace: the binding runs; TS already had the keydown.
            r.unwanted(Key::plain(keymap::K_BACKSPACE, 0));
            settled(fake, &r);
            fake.s.lock().text = "x".encode_utf16().collect();
            fake.s.lock().caret = 1;
            r.unwanted(Key::plain(keymap::K_BACKSPACE, 0));
            assert_eq!(fake.text(), "");
            r.unwanted(Key::plain(keymap::K_ESCAPE, 0));
            assert_eq!(
                keys(),
                vec![(IN_KEYDOWN, keymap::K_BACKSPACE as u64, KEY_DEFAULT_ONLY, 0.), (IN_KEYDOWN, keymap::K_ESCAPE as u64, KEY_DEFAULT_ONLY, 0.)]
            );
        });
    }

    #[test]
    fn bindings_follow_gtk() {
        assert_eq!(std::mem::size_of::<EditIntent>(), 1);
        assert_eq!(modifiers(CONTROL), MOD_SHORTCUT | MOD_WORD);
        assert_eq!(modifiers(META), MOD_NON_TEXT);
        use keymap::*;
        assert_eq!(binding(K_LEFT, SHIFT | CONTROL), Some(EditIntent::ExtendWordLeft));
        assert_eq!(binding(K_HOME, CONTROL), Some(EditIntent::MoveToBeginningOfDocument));
        assert_eq!(binding(K_BACKSPACE, CONTROL), Some(EditIntent::DeleteWordBackward));
        assert_eq!(binding(K_TAB, SHIFT), Some(EditIntent::InsertBacktab));
        assert_eq!(binding(K_LEFT, ALT), None);
        assert_eq!(binding('a' as u32, 0), None);
        assert_eq!(utf8_to_utf16("中a", 3), 1);
        assert_eq!(utf8_to_utf16("中a", 4), 2);
        assert_eq!(utf8_to_utf16("😀", 4), 2);
        assert_eq!(utf8_to_utf16("😀", 2), 2, "a cut inside a char counts the char");
    }

    #[test]
    fn the_candidate_rect_follows_marked_text_then_the_caret() {
        with_fake(|fake, _| {
            let h: &dyn TextInputHandler = &**fake;
            assert_eq!(cursor_rect(h), Some([10., 20., 1., 16.]));
            h.set_marked_text(&"ni".encode_utf16().collect::<Vec<_>>(), (2, 0), (NOT_FOUND, 0));
            assert_eq!(cursor_rect(h), Some([10., 20., 16., 16.]));
        });
    }

    #[test]
    fn wake_replies_posts_directly_without_deduplication_and_failed_system_clipboard_does_not_fallback() {
        use crate::clipboard::{Backend as ClipBackend, Content, Error as ClipError, Kind as ClipKind};
        use std::sync::atomic::AtomicUsize;

        struct WakeRecorder {
            updates: AtomicUsize,
            wakes: AtomicUsize,
        }
        impl ImeClient for WakeRecorder {
            fn update(&self) {
                self.updates.fetch_add(1, Relaxed);
            }
            fn wake(&self) {
                self.wakes.fetch_add(1, Relaxed);
            }
            fn reset(&self) {}
        }

        struct FailingClipboard;
        impl ClipBackend for FailingClipboard {
            fn name(&self) -> &'static str { "failing" }
            fn has(&self, _: ClipKind) -> Result<bool, ClipError> { Ok(false) }
            fn read(&self, _: ClipKind) -> Result<Option<Vec<u8>>, ClipError> { Ok(None) }
            fn write(&self, _: &Content) -> Result<(), ClipError> { Err(ClipError::Failed("rejected".into())) }
            fn clear(&self) -> Result<(), ClipError> { Ok(()) }
            fn owns(&self) -> bool { false }
        }

        let rec = Arc::new(WakeRecorder { updates: AtomicUsize::new(0), wakes: AtomicUsize::new(0) });
        let hooks = Arc::new(EditHooks::on_window_thread(Arc::new(Router::default()), rec.clone()));
        let sample: Vec<u16> = "hi".encode_utf16().collect();
        assert!(!hooks.write_clipboard(Some(&FailingClipboard), &sample));
        assert!(hooks.clipboard.lock().is_none(), "failed system write must not populate unread local fallback");
        assert!(hooks.write_clipboard(None, &sample));
        assert_eq!(hooks.clipboard.lock().as_deref(), Some(sample.as_slice()));

        let s = Arc::new(crate::session::WindowHostEndpoint::default());
        crate::session::with(&s, || {
            let platform: Arc<dyn EditPlatform> = hooks.clone();
            text_edit::set_platform(Some(platform.clone()));
            text_edit::answer(1);
            text_edit::answer(2);
            assert_eq!(rec.wakes.load(Relaxed), 2);
            assert_eq!(rec.updates.load(Relaxed), 0);
            text_edit::clear_platform(&platform);
        });
    }
}
