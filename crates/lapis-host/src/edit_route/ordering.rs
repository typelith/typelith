//! Typing while TS is busy: every numbered character ends in the document, and at the place, where the user typed it.
//! The model runs the platform thread, an asynchronous input method and TS as steps of one seeded schedule.
use super::*;
use crate::keys::{K_DOWN, K_ENTER, K_ESCAPE, K_LEFT, K_RIGHT, K_SHIFT, K_TAB};
use crate::session::{self, WindowHostEndpoint};
use crate::text_edit::{ROUTE_IME, ROUTE_TS};
use crate::{IN_DOWN, IN_UP};
use std::sync::atomic::{AtomicU32, Ordering::Relaxed};

#[derive(Clone, Default, PartialEq, Debug)]
struct Doc {
    text: Vec<u16>,
    caret: usize,
}
impl Doc {
    fn put(&mut self, text: &[u16]) {
        self.text.splice(self.caret..self.caret, text.iter().copied());
        self.caret += text.len();
    }
}
#[derive(Clone, PartialEq, Debug)]
enum Work {
    Text { doc: usize, text: Vec<u16> },
    Back { doc: usize },
    Enter { doc: usize, at: usize },
    Nothing,
}
#[derive(Default)]
struct State {
    docs: Vec<Doc>,
    /// 1-based; 0: nothing has the focus.
    active: usize,
    marked: Option<(usize, usize)>,
    /// Commands the document queued for TS.
    work: Vec<Work>,
    unsettled: bool,
    /// TS puts typed text into the document, as in an editor.
    remote: bool,
    typed: bool,
    handled: bool,
    refused: bool,
    replies: VecDeque<(u64, bool)>,
}
impl State {
    fn blur(&mut self) {
        // The composition ends with the text that shows.
        self.marked = None;
        self.active = 0;
    }
}
#[derive(Default)]
struct Model(Mutex<State>);
impl TextInputHandler for Model {
    fn active(&self) -> u32 { u32::from(self.0.lock().active != 0) }
    fn active_session(&self) -> u64 { self.0.lock().active as u64 }
    fn has_marked_text(&self) -> bool { self.0.lock().marked.is_some() }
    fn marked_range(&self) -> (u64, u64) { self.0.lock().marked.map_or((NOT_FOUND, 0), |(a, b)| (a as u64, (b - a) as u64)) }
    fn selected_range(&self) -> (u64, u64) { (0, 0) }
    fn substring(&self, _: u64, _: u64) -> Option<(Vec<u16>, (u64, u64))> { None }
    fn set_marked_text(&self, text: &[u16], _: (u64, u64), _: (u64, u64)) {
        let mut s = self.0.lock();
        let Some(i) = s.active.checked_sub(1) else { return };
        let (a, b) = s.marked.unwrap_or((s.docs[i].caret, s.docs[i].caret));
        s.docs[i].text.splice(a..b, text.iter().copied());
        s.docs[i].caret = a + text.len();
        s.marked = (!text.is_empty()).then_some((a, a + text.len()));
        s.handled = true;
    }
    fn insert_text(&self, text: &[u16], repl: (u64, u64)) {
        if self.has_marked_text() { self.set_marked_text(&[], (0, 0), repl); }
        let mut s = self.0.lock();
        let Some(i) = s.active.checked_sub(1) else { return };
        if s.remote && repl.0 == NOT_FOUND {
            s.work.push(Work::Text { doc: i, text: text.to_vec() });
            (s.typed, s.handled) = (true, true);
            return;
        }
        if repl.0 != NOT_FOUND {
            let at = repl.0 as usize;
            s.docs[i].text.drain(at..at + repl.1 as usize);
            s.docs[i].caret = at;
        }
        s.docs[i].put(text);
        s.handled = true;
    }
    fn unmark_text(&self) { self.0.lock().marked = None; }
    fn intent(&self, intent: Option<EditIntent>) -> bool {
        let mut s = self.0.lock();
        let Some(i) = s.active.checked_sub(1) else { return false };
        s.handled = match intent {
            Some(EditIntent::InsertNewline) => {
                let at = s.docs[i].caret;
                let enter = if s.remote { Work::Text { doc: i, text: vec![10] } } else { Work::Enter { doc: i, at } };
                s.work.push(enter);
                s.unsettled = true;
                true
            }
            Some(EditIntent::MoveLeft) => {
                s.docs[i].caret = s.docs[i].caret.saturating_sub(1);
                true
            }
            Some(EditIntent::MoveRight) => {
                s.docs[i].caret = (s.docs[i].caret + 1).min(s.docs[i].text.len());
                true
            }
            Some(EditIntent::DeleteBackward) => {
                s.work.push(Work::Back { doc: i });
                s.unsettled = true;
                true
            }
            _ => false,
        };
        s.refused = !s.handled;
        s.handled
    }
    fn first_rect(&self, _: u64, _: u64) -> Option<([f64; 4], (u64, u64))> { None }
    fn character_index(&self, _: f64, _: f64) -> u64 { NOT_FOUND }
    fn visible_rect(&self) -> Option<[f64; 4]> { None }
    fn caret_rect(&self) -> Option<[f64; 4]> { None }
    fn press_at(&self, _: f64, _: f64, _: bool) -> bool { true }
    fn binds(&self, id: u32, mods: u32, _: u32) -> bool { matches!((id, mods), (110 | 98, CONTROL) | (K_ENTER, SHIFT)) }
    fn surface_binding(&self, id: u32, mods: u32, _: u32) -> bool {
        if self.has_marked_text() { return false; }
        match (id, mods) {
            // The document's own key: a line break.
            (K_ENTER, SHIFT) => {
                let mut s = self.0.lock();
                let Some(doc) = s.active.checked_sub(1) else { return false };
                s.work.push(Work::Text { doc, text: vec![10] });
                true
            }
            // An application shortcut: TS makes the new document.
            (110, CONTROL) => true,
            (98, CONTROL) => {
                self.0.lock().work.push(Work::Nothing);
                true
            }
            _ => false,
        }
    }
    fn take_typed(&self) -> bool { std::mem::take(&mut self.0.lock().typed) }
    fn take_unsettled(&self) -> bool { std::mem::take(&mut self.0.lock().unsettled) }
    fn route(&self, _: u32, _: u32, _: bool) -> u32 { if self.active() == 0 { ROUTE_TS } else { ROUTE_IME } }
    fn begin_key(&self) {
        let mut s = self.0.lock();
        (s.handled, s.refused) = (false, false);
    }
    fn end_key(&self) -> u32 {
        let s = self.0.lock();
        if s.handled { 1 } else if s.refused { 2 } else { 0 }
    }
    fn menu_state(&self) -> u32 { 0 }
    fn window_key(&self, _: bool) {}
    fn take_key_reply(&self) -> Option<(u64, bool)> { self.0.lock().replies.pop_front() }
}

/// Answers later. Small letters compose, a space commits them as one character, everything else is not wanted.
#[derive(Default)]
struct Pinyin {
    keys: Mutex<VecDeque<(u64, Key)>>,
    letters: Mutex<String>,
    editor: Mutex<Option<Arc<Model>>>,
    woken: AtomicU32,
}
impl ImeClient for Pinyin {
    fn update(&self) {}
    fn reset(&self) {}
    fn forward(&self, k: &Key) -> bool {
        let editor = self.editor.lock().as_ref().unwrap().active_session();
        self.keys.lock().push_back((editor, k.clone()));
        true
    }
    fn takes_keys(&self) -> bool { true }
    fn wake(&self) { self.woken.fetch_add(1, Relaxed); }
}
fn units(s: &str) -> Vec<u16> { s.encode_utf16().collect() }

struct App {
    model: Arc<Model>,
    /// What the documents held each time the app was asked to close.
    closed: Mutex<Vec<Vec<String>>>,
    router: Arc<Router>,
    ime: Option<Arc<Pinyin>>,
}
impl App {
    /// The input method handles one key. False: it has none.
    fn ime_step(&self, word: &str) -> bool {
        let Some(ime) = &self.ime else { return false };
        let Some((editor, k)) = ime.keys.lock().pop_front() else { return false };
        let c = char::from_u32(k.id).unwrap_or('\0');
        let mut letters = ime.letters.lock();
        let to = move |f: Box<dyn FnOnce(&dyn TextInputHandler) + Send>| move |h: &dyn TextInputHandler| if h.active_session() == editor { f(h) };
        if c.is_ascii_lowercase() {
            letters.push(c);
            let shown = units(&letters);
            self.router.ime_event(true, to(Box::new(move |h| h.set_marked_text(&shown, (0, 0), (NOT_FOUND, 0)))));
        } else if c == ' ' && !letters.is_empty() {
            letters.clear();
            let word = units(word);
            self.router.ime_event(false, to(Box::new(move |h| h.insert_text(&word, (NOT_FOUND, 0)))));
        } else {
            self.router.unwanted(k);
        }
        true
    }
    /// One TS frame: the input so far, then the answers.
    fn ts_step(&self) {
        let mut barriers = vec![];
        // A new document gets the focus in a microtask, after every handler of the batch.
        let mut focus = None;
        for e in crate::input::drain_inputs() {
            self.work();
            if e.kind == IN_CLOSE { self.closed.lock().push(self.texts()); }
            let mut s = self.model.0.lock();
            match e.kind {
                IN_DOWN => {
                    s.blur();
                    s.active = (e.a as usize).min(s.docs.len());
                }
                IN_BARRIER => barriers.push(e.a as u64),
                IN_KEYDOWN if e.id == 110 && e.seq & CONTROL != 0 => {
                    s.docs.push(Doc::default());
                    focus = Some(s.docs.len());
                }
                _ => {}
            }
        }
        self.work();
        if let Some(new) = focus {
            let mut s = self.model.0.lock();
            s.blur();
            s.active = new;
        }
        for t in barriers { text_edit::answer(t); }
        text_edit::wake_key_replies();
    }
    fn work(&self) {
        let mut s = self.model.0.lock();
        s.typed = false;
        for w in std::mem::take(&mut s.work) {
            match w {
                Work::Enter { doc, at } => {
                    s.docs[doc].text.insert(at, 10);
                    s.docs[doc].caret = at + 1;
                }
                Work::Text { doc, text } => s.docs[doc].put(&text),
                Work::Back { doc } => {
                    let d = &mut s.docs[doc];
                    if let Some(at) = d.caret.checked_sub(1) {
                        d.text.remove(at);
                        d.caret = at;
                    }
                }
                Work::Nothing => {}
            }
        }
    }
    fn finish(&self) {
        for _ in 0..10_000 {
            self.ime_step("词");
            self.ts_step();
            // What the barrier let go may be with the input method now.
            let more = self.ime.as_ref().is_some_and(|i| !i.keys.lock().is_empty()) || !self.model.0.lock().work.is_empty();
            let hold = self.router.hold.lock();
            if !more && hold.idle() && !hold.waits() { return; }
        }
        panic!("input is stuck");
    }
    fn texts(&self) -> Vec<String> {
        self.model.0.lock().docs.iter().map(|d| String::from_utf16_lossy(&d.text)).collect()
    }
}
#[track_caller]
fn app<R>(ime: bool, f: impl FnOnce(&App) -> R) -> R {
    let _limit = tests::Limit::new();
    let model = Arc::new(Model::default());
    {
        let mut s = model.0.lock();
        s.docs.push(Doc::default());
        s.active = 1;
    }
    let router = Arc::new(Router::default());
    let ime = ime.then(|| Arc::new(Pinyin { editor: Mutex::new(Some(model.clone())), ..Default::default() }));
    if let Some(i) = &ime { router.set_ime(Some(i.clone())); }
    session::with(&Arc::new(WindowHostEndpoint::default()), || {
        text_edit::set_handler(Some(model.clone()));
        text_edit::set_platform(Some(Arc::new(EditHooks::new(router.clone()))));
        f(&App { model, router, ime, closed: Default::default() })
    })
}
fn tap(r: &Router, id: u32, mods: u32) {
    r.key_down(Key::plain(id, mods));
    r.key_up(Key::plain(id, mods));
}
fn click(doc: usize) {
    push_input(IN_DOWN, 0, 0, doc as f64, 0.);
    push_input(IN_UP, 0, 0, doc as f64, 0.);
}
fn type_text(r: &Router, s: &str) {
    for c in s.chars() { tap(r, c as u32, 0); }
}

#[test]
fn a_shortcut_or_a_click_takes_the_keys_after_it_along() {
    app(false, |a| {
        type_text(&a.router, "AB");
        tap(&a.router, 110, CONTROL);
        type_text(&a.router, "CD");
        tap(&a.router, K_ENTER, 0);
        type_text(&a.router, "E");
        click(1);
        type_text(&a.router, "FG");
        assert_eq!(a.texts(), ["AB"], "nothing typed for the new document goes to the old one");
        a.finish();
        assert_eq!(a.texts(), ["ABFG", "CD\nE"]);
    });
}

#[test]
fn a_window_closes_after_what_was_typed_before() {
    for ime in [false, true] {
        app(ime, |a| {
            let close = || push_input(IN_CLOSE, 0, 0, 0., 0.);
            type_text(&a.router, if ime { "ni " } else { "A" });
            tap(&a.router, K_ENTER, 0);
            type_text(&a.router, "BC");
            close();
            while a.ime_step("你") {}
            assert_eq!(a.closed.lock().len(), 0);
            a.finish();
            a.ts_step();
            let text = if ime { "你\nBC" } else { "A\nBC" };
            assert_eq!(*a.closed.lock(), [[text]]);
            // A press before it is answered, or nothing at all: nothing to wait for.
            click(1);
            a.ts_step();
            close();
            a.ts_step();
            assert_eq!(*a.closed.lock(), [[text], [text]]);
        });
    }
}

#[test]
fn an_input_method_that_never_answers_does_not_keep_the_window() {
    app(true, |a| {
        tap(&a.router, 'x' as u32, 0);
        a.ime.as_ref().unwrap().keys.lock().clear();
        push_input(IN_CLOSE, 0, 0, 0., 0.);
        a.ts_step();
        let t = Instant::now();
        assert_eq!(a.router.ime_wait(t), Some(IME_ANSWER));
        a.ts_step();
        assert_eq!(a.closed.lock().len(), 0);
        assert_eq!(a.router.ime_wait(t + IME_ANSWER), None);
        a.ts_step();
        assert_eq!(a.closed.lock().len(), 1);
    });
}

#[test]
fn typed_text_never_waits() {
    app(false, |a| {
        type_text(&a.router, "abc");
        assert_eq!(a.texts(), ["abc"]);
        assert!(crate::input::drain_inputs().iter().all(|e| e.kind != IN_BARRIER));
        tap(&a.router, K_SHIFT, 0);
        type_text(&a.router, "D");
        assert_eq!(a.texts(), ["abcD"]);
    });
}

#[test]
fn a_composition_after_enter_starts_in_the_new_paragraph() {
    app(true, |a| {
        type_text(&a.router, "A");
        while a.ime_step("") {}
        tap(&a.router, K_ENTER, 0);
        // Forwarded before the input method handed Enter back.
        tap(&a.router, 'n' as u32, 0);
        while a.ime_step("") {}
        assert_eq!(a.texts(), ["A"], "the composition waits for the new paragraph");
        a.ts_step();
        assert_eq!(a.texts(), ["A\nn"]);
        tap(&a.router, 'i' as u32, 0);
        tap(&a.router, ' ' as u32, 0);
        while a.ime_step("你") {}
        assert_eq!(a.texts(), ["A\n你"]);
        // A replacement commit after Enter: its range is asked for when it is applied.
        tap(&a.router, K_ENTER, 0);
        while a.ime_step("") {}
        a.router.ime_event(false, |h| h.insert_text(&units("好"), (3, 0)));
        a.finish();
        assert_eq!(a.texts(), ["A\n你好\n"], "the caller's range is kept");
    });
}

#[test]
fn arrows_and_clicks_after_enter_start_from_the_new_caret() {
    app(false, |a| {
        type_text(&a.router, "AB");
        tap(&a.router, K_ENTER, 0);
        tap(&a.router, K_LEFT, 0);
        type_text(&a.router, "C");
        a.finish();
        assert_eq!(a.texts(), ["ABC\n"]);
        tap(&a.router, K_ENTER, 0);
        click(1);
        type_text(&a.router, "D");
        a.finish();
        assert_eq!(a.texts(), ["ABC\nD\n"]);
    });
}

/// The arrows move the caret that is shown; text typed before them may still be on its way to the document.
#[test]
fn an_arrow_after_typed_text_waits_for_it() {
    for ime in [false, true] {
        app(ime, |a| {
            a.model.0.lock().remote = true;
            type_text(&a.router, "TWO");
            tap(&a.router, K_LEFT, 0);
            type_text(&a.router, "X");
            a.finish();
            assert_eq!(a.texts(), ["TWXO"]);
            // Text alone never waits, nor does an arrow once the text is there.
            type_text(&a.router, "Y");
            a.finish();
            tap(&a.router, K_LEFT, 0);
            while a.ime_step("") {}
            assert!(!a.router.waiting());
        });
    }
}

#[test]
fn a_composition_after_typed_text_starts_behind_it() {
    app(true, |a| {
        a.model.0.lock().remote = true;
        type_text(&a.router, "A");
        a.ime_step("");
        type_text(&a.router, "ni");
        while a.ime_step("") {}
        a.finish();
        assert_eq!(a.texts(), ["Ani"]);
        type_text(&a.router, " ");
        while a.ime_step("你") {}
        a.finish();
        assert_eq!(a.texts(), ["A你"]);
    });
}

#[test]
fn a_native_arrow_message_waits_for_typed_text() {
    app(false, |a| {
        a.model.0.lock().remote = true;
        for id in ['A' as u32, 'B' as u32, K_LEFT, 'C' as u32] {
            let r = a.router.clone();
            a.router.later(NativeKey { caret: moves_caret(id), text: true, leaves: false }, move || tap(&r, id, 0));
        }
        a.finish();
        assert_eq!(a.texts(), ["ACB"]);
    });
}

/// A key that commits a word also ends the composition: two messages, one answer.
#[test]
fn what_ends_a_composition_is_no_answer_to_the_next_key() {
    app(true, |a| {
        a.model.0.lock().remote = true;
        type_text(&a.router, " ,");
        a.ime.as_ref().unwrap().keys.lock().clear();
        tap(&a.router, K_ENTER, SHIFT);
        a.router.ime_event(false, |h| h.insert_text(&units("你"), (NOT_FOUND, 0)));
        a.router.ime_more(true, |h| h.set_marked_text(&[], (0, 0), (NOT_FOUND, 0)));
        a.router.ime_more(false, |_| ());
        a.ts_step();
        a.router.ime_event(false, |h| h.insert_text(&units("，"), (NOT_FOUND, 0)));
        a.finish();
        assert_eq!(a.texts(), ["你，\n"]);
    });
}

/// What was pressed may lie over the document and take the focus: a search field.
#[test]
fn text_after_a_press_goes_to_what_the_press_gave_the_focus_to() {
    app(false, |a| {
        {
            let mut s = a.model.0.lock();
            s.remote = true;
            s.docs.push(Doc::default());
        }
        type_text(&a.router, "A");
        click(2);
        type_text(&a.router, "B");
        a.finish();
        assert_eq!(a.texts(), ["A", "B"]);
        // A press on the document that goes away meanwhile is not for the next one.
        type_text(&a.router, "C");
        click(1);
        a.model.0.lock().active = 0;
        a.finish();
        assert_eq!((a.texts(), a.model.0.lock().active), (vec!["A".into(), "BC".into()], 0));
    });
}

/// Shift+Enter does not go through the input method, which may still hold the word before it.
#[test]
fn a_line_break_after_a_committed_word_waits_for_the_word() {
    app(true, |a| {
        a.model.0.lock().remote = true;
        type_text(&a.router, "ni ");
        tap(&a.router, K_ENTER, SHIFT);
        type_text(&a.router, "hao ");
        while a.ime_step("字") {}
        a.finish();
        while a.ime_step("字") {}
        a.finish();
        assert_eq!(a.texts(), ["字\n词"]);
    });
}

/// A stop to the wait: nothing is lost, and what follows is in order.
#[test]
fn an_app_that_does_not_answer_gets_the_keys_after_a_while() {
    app(false, |a| {
        a.model.0.lock().remote = true;
        type_text(&a.router, "TWO");
        tap(&a.router, K_LEFT, 0);
        type_text(&a.router, "XY");
        assert_eq!(a.model.0.lock().work.len(), 3);
        text_edit::watch(a.router.seq.load(Relaxed), 20 * MS);
        let start = Instant::now();
        while a.router.waiting() {
            assert!(start.elapsed() < 20_000 * MS, "the keys are held for good");
            std::thread::sleep(MS);
        }
        assert_eq!(a.model.0.lock().work.len(), 5, "the app gets the text when it comes back");
        a.finish();
        assert_eq!(a.texts(), ["TWOXY"]);
    });
}

#[test]
fn text_that_is_refused_holds_nothing_back() {
    app(false, |a| {
        a.model.0.lock().remote = true;
        type_text(&a.router, "AB");
        a.finish();
        type_text(&a.router, "C");
        tap(&a.router, K_LEFT, 0);
        type_text(&a.router, "D");
        a.model.0.lock().work.clear();
        a.finish();
        assert_eq!(a.texts(), ["ADB"]);
    });
}

/// Wayland: the compositor gives the input method the keys first, and the window only those that it does not want.
#[derive(Default)]
struct Direct;
impl ImeClient for Direct {
    fn update(&self) {}
    fn reset(&self) {}
    fn apart(&self) -> bool { true }
}
/// What comes of such an input method is in order with the keys, and no answer to one that waits.
#[test]
fn an_input_method_that_gets_its_keys_elsewhere_does_not_overtake_a_key() {
    app(false, |a| {
        a.router.set_ime(Some(Arc::new(Direct)));
        let put = |t: &str, marks: bool| {
            let t = units(t);
            a.router.ime_event(marks, move |h| if marks { h.set_marked_text(&t, (0, 0), (NOT_FOUND, 0)) } else { h.insert_text(&t, (NOT_FOUND, 0)) });
        };
        // The app is busy with this one.
        tap(&a.router, 98, CONTROL);
        for _ in 0..2 {
            type_text(&a.router, "7");
            put("ce shi", true);
            put("词", false);
        }
        type_text(&a.router, "7");
        put("ce", true);
        assert_eq!(a.texts(), [""]);
        a.finish();
        assert_eq!(a.texts(), ["7词7词7ce"]);
        assert!(a.model.has_marked_text());
    });
}

/// The window loses the keyboard while what the input method drew last still waits: that text stays as well.
#[cfg(target_os = "linux")]
#[test]
fn a_composition_that_waits_when_the_window_leaves_stays() {
    app(false, |a| {
        let draw = |t: &str| {
            let t: Vec<u16> = t.encode_utf16().collect();
            a.router.ime_event(true, move |h| h.set_marked_text(&t, (0, 0), (NOT_FOUND, 0)));
        };
        // A shortcut can move the focus: what comes after it waits for the app.
        tap(&a.router, 98, CONTROL);
        draw("ce shi");
        assert_eq!(a.texts(), [""]);
        crate::linux::keep_composition(&a.router, || ());
        a.finish();
        draw("s");
        assert_eq!(a.texts(), ["ce shis"]);
    });
}

/// While it waits, the app shows another document, takes the focus away, or closes the window.
#[test]
fn what_waits_for_text_is_for_its_document_only() {
    for to in [2, 0] {
        app(false, |a| {
            {
                let mut s = a.model.0.lock();
                s.remote = true;
                s.docs.push(Doc::default());
            }
            type_text(&a.router, "A");
            tap(&a.router, K_LEFT, 0);
            type_text(&a.router, "B");
            a.model.0.lock().active = to;
            a.finish();
            assert_eq!(a.texts(), ["A", ""]);
            // A key for the new one is not held back by what went.
            a.model.0.lock().active = 2;
            type_text(&a.router, "C");
            a.finish();
            assert_eq!(a.texts(), ["A", "C"]);
        });
    }
    app(false, |a| {
        a.model.0.lock().remote = true;
        type_text(&a.router, "A");
        tap(&a.router, K_LEFT, 0);
        type_text(&a.router, "B");
        a.router.clear();
        a.finish();
        assert_eq!(a.texts(), ["A"]);
    });
    // A shortcut in between opens the other document: what follows is meant for that.
    app(false, |a| {
        a.model.0.lock().remote = true;
        type_text(&a.router, "A");
        tap(&a.router, K_LEFT, 0);
        tap(&a.router, 110, CONTROL);
        type_text(&a.router, "B");
        a.finish();
        assert_eq!(a.texts(), ["A", "B"]);
    });
}

/// A full stop that was just committed, and then a composition.
#[test]
fn a_composition_after_committed_punctuation_starts_behind_it() {
    app(true, |a| {
        a.model.0.lock().remote = true;
        a.router.ime_event(false, |h| h.insert_text(&units("。"), (NOT_FOUND, 0)));
        type_text(&a.router, "ni");
        while a.ime_step("") {}
        a.finish();
        assert_eq!(a.texts(), ["。ni"]);
        type_text(&a.router, " ");
        while a.ime_step("你") {}
        a.finish();
        assert_eq!(a.texts(), ["。你"]);
    });
}

#[test]
fn typing_mixed_with_arrows_while_ts_is_busy_is_as_typed_slowly() {
    for seed in 1..=300u64 {
        app(seed % 2 == 0, |a| {
            a.model.0.lock().remote = true;
            let mut s = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
            let mut dice = move |n: u64| {
                s ^= s << 13;
                s ^= s >> 7;
                s ^= s << 17;
                s % n
            };
            let mut want = Doc::default();
            for i in 0..80u32 {
                match dice(10) {
                    0 | 1 => { tap(&a.router, K_LEFT, 0); want.caret = want.caret.saturating_sub(1); }
                    2 => { tap(&a.router, K_RIGHT, 0); want.caret = (want.caret + 1).min(want.text.len()); }
                    3 => {
                        tap(&a.router, crate::keys::K_BACKSPACE, 0);
                        if let Some(at) = want.caret.checked_sub(1) { want.text.remove(at); want.caret = at; }
                    }
                    4 => { tap(&a.router, K_ENTER, 0); want.put(&[10]); }
                    _ => { let c = 'A' as u32 + i % 26; tap(&a.router, c, 0); want.put(&[c as u16]); }
                }
                if dice(12) == 0 { a.ts_step(); }
                if dice(3) == 0 { a.ime_step(""); }
            }
            a.finish();
            assert_eq!(a.model.0.lock().docs[0], want, "seed {seed}");
        });
    }
}

#[test]
fn a_shortcut_and_a_click_wait_for_the_input_method() {
    app(true, |a| {
        for switch in [true, false] {
            type_text(&a.router, "ni ");
            if switch { tap(&a.router, 110, CONTROL) } else { click(1) }
            type_text(&a.router, "Z");
            a.ts_step();
            while a.ime_step("你") {}
            a.finish();
        }
        assert_eq!(a.texts(), ["你Z", "Z你"]);
    });
}

const MS: Duration = Duration::from_millis(1);

#[test]
fn an_input_method_that_never_answers_holds_a_shortcut_for_a_moment_only() {
    app(true, |a| {
        let t = Instant::now();
        tap(&a.router, 'x' as u32, 0);
        a.ime.as_ref().unwrap().keys.lock().clear();
        // Its time starts when the window's thread has nothing left to read, not when the key was sent.
        tap(&a.router, 110, CONTROL);
        let start = t + 500 * MS;
        assert_eq!(a.router.ime_wait(start), Some(IME_ANSWER));
        assert_eq!(a.router.ime_wait(start + IME_ANSWER - MS), Some(MS));
        a.ts_step();
        assert_eq!(a.texts().len(), 1);
        assert_eq!(a.router.ime_wait(start + IME_ANSWER), None);
        a.ts_step();
        assert_eq!(a.texts().len(), 2);
        // The next one does not wait again for the same lost answer.
        tap(&a.router, 110, CONTROL);
        a.ts_step();
        assert_eq!(a.texts().len(), 3);
    });
}

/// The window's thread hangs for half a second, before it sleeps and while it does. The answers came long ago.
#[test]
fn a_window_that_hangs_handles_the_answers_before_it_gives_up() {
    app(true, |a| {
        let now = std::cell::Cell::new(Instant::now());
        let slept = std::cell::Cell::new(None);
        let hang = || now.set(now.get() + 500 * MS);
        let waiting = || Ok::<_, ()>((!a.ime.as_ref().unwrap().keys.lock().is_empty()).then_some(()));
        let next = |answered: bool| a.router.next_event(|| now.get(), || if answered { waiting() } else { Ok(None) }, |left| {
            slept.set(left);
            hang();
            Ok(Some(()))
        });
        for doc in [2, 3] {
            type_text(&a.router, "ni ");
            tap(&a.router, 110, CONTROL);
            type_text(&a.router, "Z");
            hang();
            if doc == 3 {
                next(false).unwrap();
                assert_eq!(slept.get(), Some(IME_ANSWER));
            }
            while a.router.hold.lock().waits_for_ime() {
                slept.set(None);
                next(true).unwrap();
                assert_eq!(slept.get(), None, "there are answers to read");
                assert!(a.ime_step("你"));
            }
            a.finish();
        }
        assert_eq!(a.texts(), ["你", "Z你", "Z"]);
    });
}

/// TS's thread sends the held key to the input method; the window's thread must hear that something waits for it.
#[test]
fn the_window_wakes_for_what_the_app_let_go() {
    app(true, |a| {
        tap(&a.router, 98, CONTROL);
        tap(&a.router, 'x' as u32, 0);
        tap(&a.router, 98, CONTROL);
        let ime = a.ime.as_ref().unwrap();
        assert_eq!((ime.woken.load(Relaxed), a.router.ime_wait(Instant::now())), (0, None));
        a.ts_step();
        assert!(ime.woken.load(Relaxed) > 0);
        assert_eq!(a.router.ime_wait(Instant::now()), Some(IME_ANSWER));
    });
}

#[test]
fn a_repeating_key_does_not_pile_up() {
    app(false, |a| {
        tap(&a.router, 98, CONTROL);
        for _ in 0..500 { a.router.key_down(Key::plain(K_DOWN, 0)); }
        assert_eq!(a.router.hold.lock().queue.iter().filter(|e| matches!(e, Queued { e: Held::Down(_), .. })).count(), 1);
        a.router.key_up(Key::plain(K_DOWN, 0));
        // Two presses of the same letter are two letters.
        type_text(&a.router, "AA");
        // Shift goes up before the letter does: the release has the small letter's id.
        for _ in 0..2 {
            a.router.key_down(Key::plain('L' as u32, SHIFT));
            a.router.key_up(Key::plain('l' as u32, 0));
        }
        a.finish();
        assert_eq!(a.texts(), ["AALL"]);
    });
}

#[test]
fn a_native_key_message_waits_whole_and_routes_its_own_key() {
    app(false, |a| {
        let native = |c: char| {
            let r = a.router.clone();
            a.router.later(NativeKey::default(), move || tap(&r, c as u32, 0));
        };
        native('A');
        assert_eq!(a.texts(), ["A"]);
        tap(&a.router, 110, CONTROL);
        native('B');
        click(1);
        native('C');
        assert!(a.router.waiting());
        a.finish();
        assert_eq!(a.texts(), ["AC", "B"]);
        assert!(!a.router.waiting());
    });
}

#[test]
fn a_window_without_a_field_keeps_its_shortcuts() {
    app(false, |a| {
        text_edit::set_handler(None);
        click(1);
        a.ts_step();
        crate::input::drain_inputs();
        tap(&a.router, 98, CONTROL);
        assert!(crate::input::drain_inputs().iter().any(|e| e.kind == IN_KEYDOWN && e.id == 98));
    });
}

#[test]
fn nothing_keeps_the_keyboard_waiting() {
    app(false, |a| {
        // The focus went nowhere: the keys reach TS as plain keys, and nothing waits.
        click(0);
        type_text(&a.router, "A");
        a.finish();
        assert_eq!(a.texts(), [""]);
        // The window closed with keys waiting.
        a.model.0.lock().active = 1;
        for id in [K_TAB, K_ESCAPE] { tap(&a.router, id, 0); }
        type_text(&a.router, "B");
        assert!(!a.router.hold.lock().queue.is_empty());
        a.router.clear();
        type_text(&a.router, "C");
        assert_eq!(a.texts(), ["C"]);
    });
}

/// Runs the same operations on a model without delays: what the user meant.
#[test]
fn random_schedules_keep_every_character() {
    for seed in 1..=400u64 {
        let mut x = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15);
        let mut dice = move |n: u64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x % n
        };
        app(seed % 2 == 0, |a| {
            let mut meant = vec![Doc::default()];
            let (mut at, mut next) = (0, 0x4e00u32);
            // How rarely TS runs in this round: up to one frame in 40 steps.
            let busy = 1 + dice(40);
            for _ in 0..60 {
                match dice(20) {
                    0 | 1 => {
                        tap(&a.router, 110, CONTROL);
                        meant.push(Doc::default());
                        at = meant.len() - 1;
                    }
                    2 | 3 => {
                        at = dice(meant.len() as u64) as usize;
                        click(at + 1);
                    }
                    4..=6 => {
                        tap(&a.router, K_ENTER, 0);
                        meant[at].put(&[10]);
                    }
                    7 | 8 => {
                        tap(&a.router, K_LEFT, 0);
                        meant[at].caret = meant[at].caret.saturating_sub(1);
                    }
                    9..=12 if a.ime.is_some() => {
                        for c in ['n', 'i', ' '] {
                            tap(&a.router, c as u32, 0);
                            if dice(3) == 0 { a.ime_step("词"); }
                            if dice(busy) == 0 { a.ts_step(); }
                        }
                        meant[at].put(&units("词"));
                    }
                    _ => {
                        let c = char::from_u32(next).unwrap();
                        next += 1;
                        tap(&a.router, c as u32, 0);
                        meant[at].put(&units(&c.to_string()));
                    }
                }
                if dice(2) == 0 { a.ime_step("词"); }
                if dice(busy) == 0 { a.ts_step(); }
            }
            a.finish();
            let want: Vec<_> = meant.iter().map(|d| String::from_utf16_lossy(&d.text)).collect();
            assert_eq!(a.texts(), want, "seed {seed}");
        });
    }
}
