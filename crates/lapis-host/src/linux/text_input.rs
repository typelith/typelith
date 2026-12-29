//! Wayland IME: zwp_text_input_v3, which Fcitx5 and IBus serve
//! through the compositor. Enabled while the window has text-input focus and
//! the session has an editable field; we send the surrounding text and the
//! candidate rectangle, and apply each `done` batch to the synchronous input handler in the
//! protocol's order. Keys the IME does not consume still reach wl_keyboard.
use super::composition::{self, Composition};
use super::ime::{self, ImeClient};
use crate::session::{self, WindowHostEndpoint};
use crate::text_edit::{self, TextInputHandler, NOT_FOUND};
use std::sync::Arc;
use parking_lot::Mutex;
use wayland_client::Connection;
use wayland_protocols::wp::text_input::zv3::client::zwp_text_input_v3::{
    self, ChangeCause, ContentHint, ContentPurpose, ZwpTextInputV3,
};

/// The events of one `done` (zwp_text_input_v3 double-buffered state).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Pending {
    /// Text and cursor span in UTF-8 bytes (-1, -1: no cursor shown)
    pub preedit: Option<(String, i32, i32)>,
    pub commit: Option<String>,
    /// Bytes before the selection start and after its end
    pub delete: Option<(u32, u32)>,
}

/// What we last told the IME (resent only when it changes).
#[derive(Clone, Debug, Default, PartialEq)]
struct Sent {
    content: Option<(ContentHint, ContentPurpose)>,
    surrounding: Option<(String, i32, i32)>,
    rect: Option<[i32; 4]>,
}

/// Which field a `done` is about: its serial is the number of commits the compositor had seen when it sent the batch.
#[derive(Default)]
struct Commits {
    count: u32,
    /// The commit that announced the current field.
    field: u32,
    /// The one that ended the last composition for the input method.
    reset: u32,
}
impl Commits {
    fn add(&mut self, new_field: bool) {
        self.count = self.count.wrapping_add(1);
        if new_field { (self.field, self.reset) = (self.count, self.count); }
    }
    /// The window has the keyboard again, and the same field the focus. What is sent from before that is for nobody, but what
    /// had come already and waits for the app is still for this field: the user typed it here.
    fn back(&mut self) {
        self.count = self.count.wrapping_add(1);
        self.field = self.count;
    }
    /// A batch that is only behind on the same field still counts; one from before the field does not.
    fn current(&self, serial: u32) -> bool {
        !before(serial, self.field)
    }
}
fn before(serial: u32, commit: u32) -> bool {
    (serial.wrapping_sub(commit) as i32) < 0
}

struct State {
    /// The compositor gave our surface text-input focus
    entered: bool,
    enabled: bool,
    editor: u64,
    commits: Commits,
    text: Composition,
    /// The app ended a composition, and the input method does not know yet.
    over: bool,
    pending: Pending,
    sent: Sent,
    /// Where in the text `sent.rect` is.
    at: u64,
    /// How often the input method has drawn the composition that it has now; the app may not have shown it yet.
    draws: u32,
}
/// A press and a release of the first key: the next key is no space, and what is drawn is drawn again with it.
const FIRST_KEY: u32 = 2;
impl State {
    /// Track what the IME has drawn even when the app is still busy with earlier input.
    fn done(&mut self, serial: u32) -> Option<Pending> {
        let p = std::mem::take(&mut self.pending);
        if !self.enabled || !self.commits.current(serial) { return None; }
        // A batch from before a reset can still add text in take(), but cannot change the current composition.
        if !before(serial, self.commits.reset) {
            if p.commit.as_ref().is_some_and(|t| !t.is_empty()) { self.draws = 0; }
            self.draws = if p.preedit.as_ref().is_some_and(|t| !t.0.is_empty()) { self.draws.saturating_add(1) } else { 0 };
        }
        Some(p)
    }
    /// What the input method should know now. What it sends when a commit of ours reaches the compositor is dropped there
    /// (wlroots 0.20), and the space that ends a composition can come at any moment. So text that an app was slow to show moves
    /// nothing until then. Where the composition stays in the text and moves on the screen, the candidates go along.
    fn wanted(&self, h: &dyn TextInputHandler, content: (ContentHint, ContentPurpose)) -> (Sent, u64) {
        let marked = h.has_marked_text();
        let at = if marked { h.marked_range().0 } else { h.selected_range().0 };
        let quiet = self.draws > FIRST_KEY && self.sent.rect.is_some() && at != self.at;
        let sent = Sent {
            content: Some(content),
            // While composing the IME owns the text around the cursor: only the rectangle moves.
            surrounding: if marked || self.draws > 0 && self.sent.surrounding.is_some() { self.sent.surrounding.clone() } else { surrounding(h) },
            rect: if quiet { self.sent.rect } else { rect(h) },
        };
        (sent, if quiet { self.at } else { at })
    }
    /// What `p` still changes when its turn comes: the app can have ended the composition since it was sent.
    fn take(&mut self, h: &dyn TextInputHandler, serial: u32, mut p: Pending) -> Option<Pending> {
        self.over |= self.text.ended(Some(h), self.commits.count.wrapping_add(1), false);
        let draws = p.preedit.as_ref().is_some_and(|t| !t.0.is_empty());
        // Until the input method hears of it, all that it sends is from before.
        if !self.over && !before(serial, self.commits.reset) {
            self.text.changes(draws);
            return Some(p);
        }
        // Only what it commits, without the text that the app wrote itself.
        let text = self.text.commit(utf16(p.commit.as_deref().unwrap_or_default()), |_| true, |_| false);
        self.text.skip(!draws);
        p = Pending { commit: Some(String::from_utf16_lossy(&text)), ..Default::default() };
        (!text.is_empty()).then_some(p)
    }
}

pub(crate) struct TextInput {
    ti: ZwpTextInputV3,
    conn: Connection,
    session: Arc<WindowHostEndpoint>,
    router: std::sync::Weak<ime::Router>,
    state: Arc<Mutex<State>>,
}

/// UTF-16 units at most in the selection and on each side of it in the surrounding text.
const CONTEXT: u64 = 500;
/// What the protocol allows for all three, in UTF-8.
const CONTEXT_BYTES: usize = 4000;

// LithTextTraits uses the UIKeyboardType values shared with Android and iOS.
// Passwords disable the protocol entirely, including surrounding text.
fn content_type(keyboard: u32, flags: u32) -> (ContentHint, ContentPurpose) {
    let hint = if flags & 2 != 0 { ContentHint::Multiline } else { ContentHint::None };
    let purpose = match keyboard {
        3 => ContentPurpose::Url,
        4 | 11 => ContentPurpose::Digits,
        5 => ContentPurpose::Phone,
        7 => ContentPurpose::Email,
        8 => ContentPurpose::Number,
        _ => ContentPurpose::Normal,
    };
    (hint, purpose)
}

impl TextInput {
    pub(crate) fn new(ti: ZwpTextInputV3, conn: Connection, session: Arc<WindowHostEndpoint>, router: &Arc<ime::Router>) -> Self {
        TextInput {
            ti,
            conn,
            session,
            router: Arc::downgrade(router),
            state: Arc::new(Mutex::new(State {
                entered: false, enabled: false, editor: 0, commits: Commits::default(), text: Composition::default(), over: false,
                pending: Pending::default(), sent: Sent::default(), at: 0, draws: 0,
            })),
        }
    }
    /// Pump thread: one zwp_text_input_v3 event.
    pub(crate) fn event(&self, e: zwp_text_input_v3::Event) {
        use zwp_text_input_v3::Event as E;
        match e {
            E::Enter { .. } => {
                self.state.lock().entered = true;
                self.update();
            }
            E::Leave { .. } => {
                let mut s = self.state.lock();
                s.entered = false;
                s.pending = Pending::default();
                if s.enabled {
                    s.enabled = false;
                    s.sent = Sent::default();
                    self.ti.disable();
                    self.ti.commit();
                    s.commits.add(false);
                }
                drop(s);
                let _ = self.conn.flush();
                // The compositor has taken the composition from the input method.
                if let Some(router) = self.router.upgrade() {
                    let state = self.state.clone();
                    session::with(&self.session, || composition::keep(&router, move || state.lock().text.changes(false)));
                }
            }
            E::PreeditString { text, cursor_begin, cursor_end } => {
                self.state.lock().pending.preedit = text.map(|t| (t, cursor_begin, cursor_end));
            }
            E::CommitString { text } => self.state.lock().pending.commit = text,
            E::DeleteSurroundingText { before_length, after_length } => {
                self.state.lock().pending.delete = Some((before_length, after_length));
            }
            E::Done { serial } => {
                let (p, editor) = {
                    let mut s = self.state.lock();
                    let Some(p) = s.done(serial) else { return };
                    (p, s.editor)
                };
                if let Some(router) = self.router.upgrade() {
                    let put = |marks: bool, p: Pending| session::with(&self.session, || {
                        let state = self.state.clone();
                        router.ime_event(marks, move |h| {
                            if h.active() != 1 || h.active_session() != editor { return; }
                            let Some(p) = state.lock().take(h, serial, p) else { return };
                            let text = utf16(p.preedit.as_ref().map_or("", |t| &t.0));
                            let went_on = h.has_marked_text().then(|| (h.marked_range().0, text));
                            apply(h, p);
                            state.lock().text.draw(h, went_on);
                        });
                    });
                    // The next composition starts after the text of this one, which may still be on its way.
                    match p {
                        Pending { preedit: Some(next), commit: Some(text), delete } if !next.0.is_empty() => {
                            put(false, Pending { preedit: None, commit: Some(text), delete });
                            put(true, Pending { preedit: Some(next), ..Default::default() });
                        }
                        p => put(p.preedit.as_ref().is_some_and(|t| !t.0.is_empty()), p),
                    }
                }
                self.sync(session::with(&self.session, text_edit::handler), ChangeCause::InputMethod);
            }
            _ => {}
        }
    }
    /// Sends `want` to the IME (enable / disable, surrounding text, rectangle) and commits once.
    /// `cause`: who changed the text, if it changed.
    fn sync(&self, h: Option<Arc<dyn TextInputHandler>>, cause: ChangeCause) {
        let mut s = self.state.lock();
        let want = s.entered && ime::wants_ime(h.as_deref());
        let (mut dirty, mut new_field, mut back) = (false, false, false);
        let editor = h.as_ref().map_or(0, |h| h.active_session());
        // The app ended the composition: only leaving the text makes the input method forget it.
        let over = {
            let next = s.commits.count.wrapping_add(1);
            s.text.ended(h.as_deref().filter(|h| ime::wants_ime(Some(*h))), next, false) | std::mem::take(&mut s.over)
        };
        if want != s.enabled || (want && (over || editor != s.editor)) {
            // In a commit of its own: a compositor takes both in one for no change.
            if want && s.enabled {
                self.ti.disable();
                self.ti.commit();
                s.commits.add(false);
            }
            // What was sent before the end of a composition in the same field is still for that field: see `State::take`.
            (dirty, new_field) = (true, editor != s.editor || want != s.enabled);
            back = want && !s.enabled && editor == s.editor;
            s.editor = editor;
            s.enabled = want;
            if new_field { s.pending = Pending::default(); }
            (s.sent, s.draws) = (Sent::default(), 0);
            if want {
                self.ti.enable();
            } else {
                self.ti.disable();
            }
        }
        if let (true, Some(h)) = (want, h) {
            let content = h.traits().map_or_else(|| content_type(0, 0), |t| content_type(t.keyboard_type, t.flags));
            if s.sent.content != Some(content) {
                self.ti.set_content_type(content.0, content.1);
                dirty = true;
            }
            let (next, at) = s.wanted(&*h, content);
            if next.surrounding != s.sent.surrounding {
                if let Some((t, cursor, anchor)) = &next.surrounding {
                    self.ti.set_surrounding_text(t.clone(), *cursor, *anchor);
                    self.ti.set_text_change_cause(cause);
                }
                dirty = true;
            }
            if next.rect != s.sent.rect {
                if let Some([x, y, w, h]) = next.rect {
                    self.ti.set_cursor_rectangle(x, y, w, h);
                }
                dirty = true;
            }
            (s.sent, s.at) = (next, at);
        }
        if dirty {
            if back { s.commits.back() } else { s.commits.add(new_field) }
            if over { s.commits.reset = s.commits.count; }
            self.ti.commit();
        }
        drop(s);
        if dirty {
            let _ = self.conn.flush();
        }
    }
}

impl ImeClient for TextInput {
    fn apart(&self) -> bool {
        true
    }
    fn update(&self) {
        self.sync(session::with(&self.session, text_edit::handler), ChangeCause::Other);
    }
    fn reset(&self) {
        let h = session::with(&self.session, text_edit::handler);
        // A composition that began since then stays.
        if h.as_ref().is_none_or(|h| !h.has_marked_text()) { self.state.lock().over = true; }
        self.sync(h, ChangeCause::Other);
    }
}

impl Drop for TextInput {
    fn drop(&mut self) {
        self.ti.destroy();
    }
}

fn units(h: &dyn TextInputHandler, loc: u64, len: u64) -> String {
    h.substring(loc, len).map_or_else(String::new, |(t, _)| String::from_utf16_lossy(&t))
}

/// The text around the selection as UTF-8 with the cursor (selection end) and anchor (start) byte offsets.
fn surrounding(h: &dyn TextInputHandler) -> Option<(String, i32, i32)> {
    if !ime::wants_ime(Some(h)) { return None; }
    let (loc, len) = h.selected_range();
    if loc == NOT_FOUND {
        return None;
    }
    // A long selection: only its end, collapsed (the IME needs the cursor, not the selection).
    let (loc, len) = if len > CONTEXT { (loc + len, 0) } else { (loc, len) };
    let start = loc.saturating_sub(CONTEXT);
    let selected = units(h, loc, len);
    // A unit is at most 3 bytes, so the selection leaves room on both sides.
    let side = (CONTEXT_BYTES - selected.len()) / 2;
    let before = units(h, start, loc - start);
    let before = &before[before.ceil_char_boundary(before.len().saturating_sub(side))..];
    let after = units(h, loc + len, CONTEXT);
    let after = &after[..after.floor_char_boundary(side)];
    let anchor = before.len() as i32;
    let cursor = anchor + selected.len() as i32;
    Some(([before, &selected, after].concat(), cursor, anchor))
}

/// UTF-16 units in the last `bytes` UTF-8 bytes of `s` (a cut inside a char counts the char).
fn utf16_back(s: &str, bytes: usize) -> u64 {
    let from = s.len().saturating_sub(bytes);
    s.char_indices().filter(|(i, c)| i + c.len_utf8() > from).map(|(_, c)| c.len_utf16() as u64).sum()
}

fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

/// One `done`: replace the preedit, delete around the selection, insert the commit, show the new preedit.
pub(crate) fn apply(h: &dyn TextInputHandler, p: Pending) {
    if !ime::wants_ime(Some(h)) { return; }
    let preedit = p.preedit.filter(|(t, _, _)| !t.is_empty());
    if h.has_marked_text() && (p.delete.is_some() || (p.commit.is_none() && preedit.is_none())) {
        h.set_marked_text(&[], (0, 0), (NOT_FOUND, 0));
    }
    if let Some((before, after)) = p.delete {
        let (loc, len) = h.selected_range();
        if loc != NOT_FOUND {
            let fwd = ime::utf8_to_utf16(&units(h, loc + len, after as u64), after as usize) as u64;
            let start = loc.saturating_sub(before as u64);
            let back = utf16_back(&units(h, start, loc - start), before as usize).min(loc);
            // The selection is not part of what is deleted: the commit replaces it.
            h.delete_surrounding(back, fwd);
        }
    }
    if let Some(c) = p.commit {
        h.insert_text(&utf16(&c), (NOT_FOUND, 0));
    }
    if let Some((t, b, e)) = preedit {
        let text = utf16(&t);
        let sel = if b < 0 || e < 0 {
            (NOT_FOUND, 0)
        } else {
            let (b, e) = (b as usize, (e.max(b)) as usize);
            let s = ime::utf8_to_utf16(&t, b) as u64;
            let e = ime::utf8_to_utf16(&t, e) as u64;
            (s, e - s)
        };
        h.set_marked_text(&text, sel, (NOT_FOUND, 0));
    }
}

/// Where the candidates go. It is as wide as a caret, for a composition too, and so it stays the same while that grows: what
/// the input method has sent when a commit of ours reaches the compositor is dropped there (wlroots 0.20), also a word.
fn rect(h: &dyn TextInputHandler) -> Option<[i32; 4]> {
    ime::cursor_rect(h).map(|r| [r[0].round() as i32, r[1].round() as i32, 1, r[3].ceil().max(1.) as i32])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_place_of_the_candidates_stays_while_a_composition_grows() {
        with_fake(|fake, _| {
            let caret = rect(&**fake);
            for text in ["n", "ni h"] {
                fake.set_marked_text(&utf16(text), (0, 0), (NOT_FOUND, 0));
                assert_eq!(rect(&**fake), caret, "{text}");
            }
        });
    }

    /// The app shows what was typed before only now, and the user is about to press the space.
    #[test]
    fn a_slow_app_does_not_disturb_a_composition() {
        with_fake(|fake, _| {
            let h: &dyn TextInputHandler = &**fake;
            let content = content_type(0, 0);
            h.insert_text(&utf16("a"), (NOT_FOUND, 0));
            let real = crate::edit_t0_test::Real::new("", &[], false);
            let mut s = composing(&real, "c");
            s.draws = 0;
            (s.sent, s.at) = s.wanted(h, content);
            assert_eq!((s.sent.surrounding.clone(), s.sent.rect), (surrounding(h), rect(h)));
            h.insert_text(&utf16("7"), (NOT_FOUND, 0));
            // With its first key the candidates go to the right place.
            s.draws = FIRST_KEY;
            let (first, at) = s.wanted(h, content);
            assert_eq!((first.surrounding, first.rect, at), (s.sent.surrounding.clone(), rect(h), 2));
            assert_ne!(first.rect, s.sent.rect);
            s.draws = FIRST_KEY + 1;
            assert_eq!(s.wanted(h, content), (s.sent.clone(), s.at));
            // The window got another size: the same place in the text is elsewhere.
            (s.at, s.sent.rect) = (2, Some([0, 0, 1, 1]));
            assert_eq!(s.wanted(h, content).0.rect, rect(h));
            // It has ended.
            (s.at, s.draws) = (1, 0);
            assert_eq!(s.wanted(h, content).0, Sent { content: Some(content), surrounding: surrounding(h), rect: rect(h) });
        });
    }

    #[test]
    fn a_batch_sent_before_the_field_changed_is_not_for_the_new_field() {
        let mut c = Commits { count: u32::MAX - 1, ..Default::default() };
        c.add(true); // field A
        let a = c.count;
        c.add(false); // its caret moved
        assert!(c.current(a) && c.current(c.count), "a batch may be behind on the same field");
        c.add(true); // field B
        assert!(!c.current(a) && !c.current(a.wrapping_add(1)));
        assert!(c.current(c.count));
        c.add(false);
        assert!(c.current(c.count.wrapping_sub(1)));
    }
    use crate::linux::ime::tests::with_fake;

    fn pre(t: &str, b: i32, e: i32) -> Option<(String, i32, i32)> {
        Some((t.into(), b, e))
    }

    /// The state as it is after an input method drew `text` into `h`.
    fn composing(h: &crate::edit_t0_test::Real, text: &str) -> State {
        let mut s = State {
            entered: true, enabled: true, editor: h.active_session(), commits: Commits::default(), text: Composition::default(), over: false,
            pending: Pending::default(), sent: Sent::default(), at: 0, draws: 0,
        };
        s.commits.add(true);
        s.pending.preedit = pre(text, -1, -1);
        let p = s.done(1).unwrap();
        apply(h, s.take(h, 1, p).unwrap());
        s.text.draw(h, None);
        s
    }

    #[test]
    fn a_commit_with_another_preedit_moves_the_candidates() {
        let h = crate::edit_t0_test::Real::new("", &[], false);
        let mut s = composing(&h, "a");
        let content = content_type(0, 0);
        h.layout();
        (s.sent, s.at) = s.wanted(&*h, content);
        for (commit, next) in [(None, "ab"), (Some("甲"), "c")] {
            s.pending = Pending { preedit: pre(next, -1, -1), commit: commit.map(Into::into), delete: None };
            let p = s.done(1).unwrap();
            apply(&*h, s.take(&*h, 1, p).unwrap());
            s.text.draw(&*h, None);
        }
        h.layout();
        let (sent, at) = s.wanted(&*h, content);
        assert_eq!((s.draws, at, sent.rect), (1, 1, rect(&*h)));
        assert_ne!(sent.rect, s.sent.rect);
    }

    #[test]
    fn a_discarded_preedit_does_not_freeze_surrounding_text() {
        let h = crate::edit_t0_test::Real::new("", &[], false);
        let mut s = composing(&h, "a");
        h.unmark_text();
        assert!(s.text.ended(Some(&*h), 2, false));
        s.commits.add(false);
        s.commits.add(false);
        s.commits.reset = s.commits.count;
        s.draws = 0;
        let content = content_type(0, 0);
        (s.sent, s.at) = s.wanted(&*h, content);
        s.pending.preedit = pre("ab", -1, -1);
        let p = s.done(1).unwrap();
        assert!(s.take(&*h, 1, p).is_none());
        h.insert_text(&utf16("paste"), (NOT_FOUND, 0));
        assert_ne!(s.sent.surrounding, surrounding(&*h));
        assert_eq!(s.wanted(&*h, content).0.surrounding, surrounding(&*h));
    }

    #[test]
    fn a_composition_that_ends_while_it_is_drawn_has_ended() {
        let h = crate::edit_t0_test::Real::new("", &[], false);
        let mut s = composing(&h, "测试");
        h.unmark_text();
        s.text = Composition::default();
        s.text.draw(&*h, None);
        assert!(!s.text.ended(Some(&*h), 2, false), "it never was one");
        s.text.draw(&*h, Some((0, utf16("测试"))));
        assert!(s.text.ended(Some(&*h), 2, false));
    }

    /// The app was busy for as long as the window was away: what was typed before waits until after that.
    #[test]
    fn a_composition_that_waits_until_the_window_is_back_is_in_the_text() {
        let h = crate::edit_t0_test::Real::new("", &[], false);
        let mut s = composing(&h, "c");
        let draw = |s: &mut State, serial: u32, text: &str| {
            let p = s.take(&*h, serial, Pending { preedit: pre(text, -1, -1), ..Default::default() });
            apply(&*h, p.expect(text));
            s.text.draw(&*h, None);
        };
        s.commits.add(false); // it left
        s.commits.back();
        assert!(!s.commits.current(1), "what comes only now is for nobody");
        draw(&mut s, 1, "ce shi");
        // The end of it, as in `composition::keep`. The input method knows: what it draws next is a new one.
        s.text.changes(false);
        h.unmark_text();
        draw(&mut s, 3, "s");
        assert_eq!((h.text().as_str(), h.has_marked_text(), s.over), ("ce shis", true, false));
        // Another field got the focus: nothing that was sent before is for that.
        s.commits.add(true);
        assert!(s.take(&*h, 3, Pending { preedit: pre("sh", -1, -1), ..Default::default() }).is_none());
    }

    /// "7" went to the app before "ce shi" was composed, and the app was busy.
    #[test]
    fn a_composition_that_the_app_moves_or_takes_out_for_a_moment() {
        let h = crate::edit_t0_test::Real::new("", &[], false);
        let mut s = composing(&h, "ce shi");
        h.unmark_text();
        h.write(|t| { t.set_selected_range(0, 0); });
        h.insert_text(&utf16("7"), (NOT_FOUND, 0));
        h.write(|t| { t.set_selected_range(7, 7); });
        // It is in the text, one further: what the input method commits of it is there already.
        let p = Pending { commit: Some("ce shi".into()), ..Default::default() };
        assert!(s.take(&*h, 1, p).is_none());
        assert_eq!((h.text().as_str(), s.over), ("7ce shi", true));

        let h = crate::edit_t0_test::Real::new("", &[], false);
        let mut s = composing(&h, "ce shi");
        h.set_marked_text(&[], (0, 0), (NOT_FOUND, 0));
        assert_eq!(h.text(), "");
        assert!(!s.text.ended(Some(&*h), 2, false), "the input method draws it again");
        apply(&*h, s.take(&*h, 1, Pending { preedit: pre("ce shi s", -1, -1), ..Default::default() }).unwrap());
        assert_eq!((h.text().as_str(), h.has_marked_text(), s.over), ("ce shi s", true, false));
    }

    /// The input method draws or clears once more in a batch of its own, and commits in the next one.
    #[test]
    fn a_commit_that_comes_after_another_batch_is_not_there_twice() {
        for first in [pre("ni", -1, -1), pre("", 0, 0), None] {
            for (commit, text) in [("ni", "ni"), ("ni,", "ni,"), ("你", "ni")] {
                let h = crate::edit_t0_test::Real::new("", &[], false);
                let mut s = composing(&h, "ni");
                h.unmark_text(); // the user pressed elsewhere
                for p in [Pending { preedit: first.clone(), ..Default::default() }, Pending { commit: Some(commit.into()), ..Default::default() }] {
                    if let Some(p) = s.take(&*h, 1, p) { apply(&*h, p); }
                }
                assert_eq!((h.text().as_str(), h.has_marked_text()), (text, false), "{first:?} {commit}");
                // Only one: the next word is another composition.
                let p = s.take(&*h, 1, Pending { commit: Some("ni".into()), ..Default::default() });
                assert_eq!(p.and_then(|p| p.commit).as_deref(), Some("ni"), "{first:?} {commit}");
            }
        }
    }

    #[test]
    fn a_batch_from_before_the_app_ended_the_composition_adds_only_what_is_new() {
        for (batch, text) in [
            (Pending { commit: Some("测试".into()), ..Default::default() }, "测试"), // the space was on its way
            (Pending { commit: Some("测试，".into()), ..Default::default() }, "测试，"),
            (Pending { preedit: pre("测试是", -1, -1), ..Default::default() }, "测试"),
            (Pending::default(), "测试"),
        ] {
            let h = crate::edit_t0_test::Real::new("", &[], false);
            let mut s = composing(&h, "测试");
            h.unmark_text(); // the user pressed elsewhere
            if let Some(p) = s.take(&*h, 1, batch.clone()) { apply(&*h, p); }
            assert_eq!((h.text().as_str(), h.has_marked_text(), s.over), (text, false, true), "{batch:?}");
            // The input method has left and entered the text again: the same word is a new one.
            s.over = false;
            s.commits.add(false);
            s.commits.add(false);
            s.commits.reset = s.commits.count;
            // One that comes late is the end of the same composition, if that had none yet: the app has written it.
            let late = s.take(&*h, 1, Pending { commit: Some("好".into()), ..Default::default() }).and_then(|p| p.commit);
            assert_eq!(late.as_deref(), batch.commit.is_some().then_some("好"));
            apply(&*h, s.take(&*h, 3, Pending { commit: Some("测试".into()), ..Default::default() }).unwrap());
            assert_eq!(h.text(), format!("{text}测试"));
        }
    }

    #[test]
    fn pinyin_preedit_then_commit_lands_in_the_session() {
        with_fake(|fake, _| {
            let h: &dyn TextInputHandler = &**fake;
            h.insert_text(&utf16("ab"), (NOT_FOUND, 0));
            apply(h, Pending { preedit: pre("n", 1, 1), ..Default::default() });
            apply(h, Pending { preedit: pre("ni h", 4, 4), ..Default::default() });
            assert_eq!(fake.text(), "abni h");
            assert_eq!(fake.s.lock().marked, Some((2, 6)));
            // Candidate chosen: commit replaces the preedit; no new preedit.
            apply(h, Pending { commit: Some("你好".into()), ..Default::default() });
            assert_eq!(fake.text(), "ab你好");
            assert_eq!(fake.s.lock().marked, None);
            assert_eq!(fake.s.lock().caret, 4);
            // Preedit with a cursor in UTF-8 bytes: two ideographs, cursor after the first (3 bytes) → 1 unit.
            apply(h, Pending { preedit: pre("中文", 3, 3), ..Default::default() });
            assert_eq!(fake.s.lock().log.last().unwrap(), "mark 中文 1");
            // Cancelled (Esc): an empty done clears the preedit.
            apply(h, Pending::default());
            assert_eq!(fake.text(), "ab你好");
            assert_eq!(fake.s.lock().marked, None);
            apply(h, Pending { preedit: pre("n", 1, 1), ..Default::default() });
            apply(h, Pending { commit: Some(String::new()), ..Default::default() });
            assert_eq!(fake.text(), "ab你好");
        });
    }

    #[test]
    fn a_preedit_over_paragraphs_is_not_typed_until_its_commit() {
        for (anchor, focus) in [(1, 5), (5, 1)] {
            let h = crate::edit_t0_test::Real::paragraphs(&["abc", "def"]);
            h.write(|t| t.set_selected_range(anchor, focus));
            apply(&*h, Pending { preedit: pre("n", 1, 1), ..Default::default() });
            apply(&*h, Pending { preedit: pre("ni", 2, 2), ..Default::default() });
            assert_eq!((h.text().as_str(), h.sel(), h.intents().len()), ("ani\nef", (3, 3), 0));
            apply(&*h, Pending::default());
            assert_eq!((h.text().as_str(), h.directed(), h.intents().len()), ("abc\ndef", (anchor, focus), 0));
            apply(&*h, Pending { preedit: pre("ni", 2, 2), ..Default::default() });
            // A word and the start of the next one.
            apply(&*h, Pending { commit: Some("你".into()), preedit: pre("h", 1, 1), ..Default::default() });
            assert_eq!((h.text().as_str(), h.marked_range(), h.intents().len()), ("a你h\nef", (2, 1), 0));
        }
    }
    #[test]
    fn delete_surrounding_counts_utf8_bytes_around_the_cursor() {
        let h = crate::edit_t0_test::Real::new("x中😀yz", &[], false);
        h.set_selected_range(4, 4); // after 😀
        // 4 bytes back = 😀 (2 units), 1 byte forward = y; then commit "!".
        apply(&*h, Pending { delete: Some((4, 1)), commit: Some("!".into()), ..Default::default() });
        assert_eq!(h.text(), "x中!z");
        assert_eq!(utf16_back("a中", 2), 1, "a cut inside 中 deletes it");
        assert_eq!(utf16_back("ab", 9), 2);
    }

    #[test]
    fn delete_surrounding_keeps_the_selection_for_the_commit() {
        for (delete, commit, text, sel) in [
            ((1, 1), Some("X"), "xXy", (2, 2)),
            ((1, 1), None, "x中😀y", (1, 4)),
            ((1, 0), None, "x中😀cy", (1, 4)),
            ((0, 1), None, "xa中😀y", (2, 5)),
        ] {
            // selected from its start and from its end
            for reversed in [false, true] {
                let (anchor, focus) = if reversed { (5, 2) } else { (2, 5) };
                let h = crate::edit_t0_test::Real::new("xa中😀cy", &[], false);
                h.set_selected_range(anchor, focus);
                apply(&*h, Pending { delete: Some(delete), commit: commit.map(Into::into), ..Default::default() });
                assert_eq!((h.text().as_str(), h.directed()), (text, if reversed { (sel.1, sel.0) } else { sel }), "{delete:?} {commit:?} {reversed}");
            }
        }
    }

    #[test]
    fn surrounding_text_fits_the_protocol_with_a_selection_too() {
        let h = crate::edit_t0_test::Real::new(&"中".repeat(1500), &[], false);
        h.set_selected_range(500, 1000);
        let (t, cursor, anchor) = surrounding(&*h).unwrap();
        assert!(t.len() <= CONTEXT_BYTES, "{}", t.len());
        assert_eq!(cursor - anchor, 1500);
        assert_eq!(t, "中".repeat(t.len() / 3), "cut between characters");
        assert_eq!(anchor % 3, 0);
        assert!(anchor > 1000 && t.len() as i32 - cursor > 1000, "context on both sides");
    }

    #[test]
    fn surrounding_text_is_utf8_with_byte_cursor() {
        with_fake(|fake, _| {
            let h: &dyn TextInputHandler = &**fake;
            h.insert_text(&utf16("你好a"), (NOT_FOUND, 0));
            fake.s.lock().caret = 2;
            assert_eq!(surrounding(h), Some(("你好a".into(), 6, 6)));
            let long: String = "x".repeat(2000);
            h.insert_text(&utf16(&long), (NOT_FOUND, 0));
            let (t, c, a) = surrounding(h).unwrap();
            assert!(t.len() <= 4000 && c == a && c as usize == CONTEXT as usize, "{} {c}", t.len());
        });
    }
}

#[test]
fn passwords_have_no_surrounding_context() {
    let h = crate::edit_t0_test::Real::new("secret", &[("type", "password")], false);
    assert!(!ime::wants_ime(Some(&*h)));
    assert_eq!(surrounding(&*h), None);
    apply(&*h, Pending { commit: Some("late".into()), ..Default::default() });
    assert_eq!(h.text(), "secret");
}

#[test]
fn keyboard_traits_select_wayland_purpose() {
    use ContentPurpose::*;
    for (k, purpose) in [(0, Normal), (3, Url), (4, Digits), (5, Phone), (7, Email), (8, Number), (11, Digits)] {
        assert_eq!(content_type(k, 2), (ContentHint::Multiline, purpose));
        assert_eq!(content_type(k, 0), (ContentHint::None, purpose));
    }
}

#[test]
fn wayland_hidden_preedit_cursor_is_preserved_as_hide_caret() {
    let h = crate::edit_t0_test::Real::new("ab", &[], false);
    h.set_selected_range(2, 2);
    apply(&*h, Pending { preedit: Some(("中文".into(), -1, -1)), ..Default::default() });
    let hide = h.read(|t| {
        let sid = t.surface.active;
        t.platform.core(sid).unwrap().marked().unwrap().hide_caret
    });
    assert!(hide, "(-1, -1) preedit cursor must mark hide_caret on composition");

    apply(&*h, Pending { preedit: Some(("中文".into(), 3, 3)), ..Default::default() });
    let (hide_after, sel) = h.read(|t| {
        let sid = t.surface.active;
        let core = t.platform.core(sid).unwrap();
        (core.marked().unwrap().hide_caret, core.selection().focus)
    });
    assert!(!hide_after);
    assert_eq!(sel, 3);
}
