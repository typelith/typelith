//! The IMM32 mapping against a fake input context and a real `EditCore` (lapis-edit's T0, the state lapis's
//! `SurfaceTextInput` serves): composition updates with clauses and the caret, commit, cancel, the candidate window,
//! reconversion and character positions, surrogate pairs, the IME off in password fields, and keys through the
//! shared router into the host's input queue.
use super::*;
use crate::edit_route::{EditHooks, NativeKey, Router, KEY_PLATFORM};
use crate::edit_t0_test::{in_session, utf16, Real};
use crate::input::drain_inputs;
use crate::keys::{IN_KEYDOWN, K_BACKSPACE, SHIFT};
use std::cell::{Cell, RefCell};

/// An input context: what the IME would answer, and what the window asked of it.
#[derive(Default)]
struct Fake {
    comp: RefCell<Vec<u16>>,
    result: RefCell<Vec<u16>>,
    attrs: RefCell<Vec<u8>>,
    bounds: RefCell<Vec<u32>>,
    cursor: Cell<i32>,
    log: RefCell<Vec<String>>,
}

impl Fake {
    fn compose(&self, s: &str, cursor: i32) -> u32 {
        *self.comp.borrow_mut() = utf16(s);
        self.cursor.set(cursor);
        GCS_COMPSTR | GCS_CURSORPOS
    }
    fn commit(&self, s: &str) -> u32 {
        *self.result.borrow_mut() = utf16(s);
        GCS_RESULTSTR
    }
    fn take_log(&self) -> Vec<String> {
        std::mem::take(&mut *self.log.borrow_mut())
    }
}

impl Imm for Fake {
    fn string(&self, which: u32) -> Vec<u16> {
        match which {
            GCS_COMPSTR => self.comp.borrow().clone(),
            GCS_RESULTSTR => self.result.borrow().clone(),
            _ => Vec::new(),
        }
    }
    fn attributes(&self) -> Vec<u8> {
        self.attrs.borrow().clone()
    }
    fn clauses(&self) -> Vec<u32> {
        self.bounds.borrow().clone()
    }
    fn cursor(&self) -> i32 {
        self.cursor.get()
    }
    fn place(&self, r: [i32; 4]) {
        self.log.borrow_mut().push(format!("place {r:?}"));
    }
    fn enable(&self, on: bool) {
        self.log.borrow_mut().push(format!("enable {on}"));
    }
    fn cancel(&self) {
        self.log.borrow_mut().push("cancel".into());
    }
}

fn marked_clauses(r: &Real) -> Option<Vec<(std::ops::Range<u32>, ClauseStyle)>> {
    r.read(|t| t.platform.core(t.surface.active).and_then(|c| c.marked()).map(|m| m.clauses.clone()))
}

fn handler_of(r: &Arc<Real>) -> Option<&dyn TextInputHandler> {
    Some(&**r)
}

#[test]
fn composition_updates_then_commit_land_in_the_edit_core() {
    let r = Real::new("ab", &[], false);
    let imm = Fake::default();
    in_session(&r, |_| {
        r.events();
        assert!(start(&imm, handler_of(&r), 1.));
        let f = imm.compose("ni", 2);
        assert!(composition(&imm, handler_of(&r), f, 1.));
        assert_eq!((r.text().as_str(), r.sel(), r.marked_range()), ("abni", (4, 4), (2, 2)));
        // The IME moves its caret inside the composition.
        let f = imm.compose("nihao", 2);
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!((r.text().as_str(), r.sel()), ("abnihao", (4, 4)));
        let f = imm.compose("你好", 2);
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!((r.text().as_str(), r.marked_range()), ("ab你好", (2, 2)));
        let ev = r.events();
        assert_eq!(ev.first().map(String::as_str), Some("compositionstart"), "{ev:?}");
        assert!(ev.iter().any(|e| e.starts_with("beforeinput insertCompositionText")), "{ev:?}");
        // The result replaces the composition and ends it.
        let f = imm.commit("你好");
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!((r.text().as_str(), r.sel(), r.has_marked_text()), ("ab你好", (4, 4), false));
        assert!(r.events().iter().any(|e| e.starts_with("compositionend")));
        // Japanese: a result for the first clause and the rest still composing, in one message.
        let f = imm.compose("にほんご", 4);
        composition(&imm, handler_of(&r), f, 1.);
        let f = imm.commit("日本") | imm.compose("ご", 1);
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!((r.text().as_str(), r.marked_range(), r.sel()), ("ab你好日本ご", (6, 1), (7, 7)));
        end(handler_of(&r));
        assert_eq!((r.text().as_str(), r.has_marked_text()), ("ab你好日本", false), "Esc: the composition goes");
    });
}

#[test]
fn clauses_and_the_caret_come_from_the_attributes() {
    use ClauseStyle::*;
    // Boundaries 0, 2, 4 with the second clause the conversion target.
    assert_eq!(clauses(&[0, 2, 4], &[2, 2, 1, 1], 4), vec![(0, 2, Converted), (2, 4, TargetConverted)]);
    // No clause list: runs of equal attributes; one plain clause is no styling.
    assert_eq!(clauses(&[], &[0, 0, 3, 3, 0], 5), vec![(0, 2, Raw), (2, 4, TargetConverted), (4, 5, Raw)]);
    assert_eq!(clauses(&[], &[0, 0, 0], 3), vec![]);
    assert_eq!(clauses(&[0, 3], &[1, 1, 1], 3), vec![(0, 3, TargetConverted)]);
    assert_eq!(clauses(&[0, 9], &[], 3), vec![], "bounds past the end clamp");
    let c = [(0, 2, Raw), (2, 4, TargetConverted)];
    assert_eq!(marked_selection(GCS_CURSORPOS, Some(1), &c, 4), 1);
    assert_eq!(marked_selection(GCS_CURSORPOS, Some(9), &c, 4), 4);
    assert_eq!(marked_selection(0, None, &c, 4), 4, "no caret: the end of the current clause");
    assert_eq!(marked_selection(0, None, &[(0, 2, TargetConverted), (2, 4, Raw)], 4), 2);
    assert_eq!(marked_selection(CS_NOMOVECARET | GCS_CURSORPOS, Some(3), &c, 4), 0);
    assert_eq!(marked_selection(0, Some(-1), &[], 4), 4);

    let r = Real::new("", &[], false);
    let imm = Fake::default();
    in_session(&r, |_| {
        *imm.attrs.borrow_mut() = vec![2, 2, 1, 1];
        *imm.bounds.borrow_mut() = vec![0, 2, 4];
        let f = imm.compose("東京都庁", 4) | GCS_COMPATTR | GCS_COMPCLAUSE;
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!(marked_clauses(&r), Some(vec![(0..2, Converted), (2..4, TargetConverted)]));
        assert_eq!(r.sel(), (4, 4));
        // Without attributes the composition is one clause again.
        let f = imm.compose("とうきょう", 5);
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!(marked_clauses(&r), Some(vec![(0..5, TargetConverted)]));
    });
}

#[test]
fn a_caret_or_a_clause_alone_does_not_cancel_the_composition() {
    use ClauseStyle::*;
    let r = Real::new("ab", &[], false);
    let imm = Fake::default();
    in_session(&r, |_| {
        *imm.attrs.borrow_mut() = vec![1, 1, 2, 2];
        *imm.bounds.borrow_mut() = vec![0, 2, 4];
        let f = imm.compose("東京都庁", 4) | GCS_COMPATTR | GCS_COMPCLAUSE;
        composition(&imm, handler_of(&r), f, 1.);
        // The caret moves inside the composition: only GCS_CURSORPOS.
        imm.cursor.set(1);
        assert!(composition(&imm, handler_of(&r), GCS_CURSORPOS, 1.));
        assert_eq!((r.text().as_str(), r.marked_range(), r.sel()), ("ab東京都庁", (2, 4), (3, 3)));
        assert_eq!(marked_clauses(&r), Some(vec![(0..2, TargetConverted), (2..4, Converted)]));
        // The next clause is the one to convert: only GCS_COMPATTR.
        *imm.attrs.borrow_mut() = vec![2, 2, 1, 1];
        composition(&imm, handler_of(&r), GCS_COMPATTR, 1.);
        assert_eq!((r.text().as_str(), r.sel()), ("ab東京都庁", (3, 3)));
        assert_eq!(marked_clauses(&r), Some(vec![(0..2, Converted), (2..4, TargetConverted)]));
        // The reading changed (GCS_COMPREADSTR): nothing that shows.
        composition(&imm, handler_of(&r), 0x0001, 1.);
        assert_eq!((r.text().as_str(), r.marked_range()), ("ab東京都庁", (2, 4)));
        // Without a composition of ours there is nothing to update.
        composition(&imm, handler_of(&r), 0, 1.);
        assert_eq!((r.text().as_str(), r.has_marked_text()), ("ab", false));
        composition(&imm, handler_of(&r), GCS_CURSORPOS, 1.);
        assert_eq!((r.text().as_str(), r.has_marked_text()), ("ab", false));
    });
}

#[test]
fn a_cancelled_composition_leaves_the_text_as_it_was() {
    let r = Real::new("ab", &[], false);
    let imm = Fake::default();
    in_session(&r, |_| {
        let f = imm.compose("ka", 2);
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!(r.text(), "abka");
        // An emptied composition string.
        let f = imm.compose("", 0);
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!((r.text().as_str(), r.has_marked_text()), ("ab", false));
        // lParam 0 (Korean IMEs) and an empty result clear it too.
        let f = imm.compose("ㅎ", 1);
        composition(&imm, handler_of(&r), f, 1.);
        composition(&imm, handler_of(&r), 0, 1.);
        assert_eq!((r.text().as_str(), r.has_marked_text()), ("ab", false));
        let f = imm.compose("x", 1);
        composition(&imm, handler_of(&r), f, 1.);
        composition(&imm, handler_of(&r), imm.commit(""), 1.);
        assert_eq!((r.text().as_str(), r.has_marked_text()), ("ab", false));
    });
    imm.take_log();
    // Our side dropped the composition (blur): the pump tells the IME to cancel its own.
    let woke = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let w = woke.clone();
    let client = Client::new(Box::new(move || {
        w.fetch_add(1, Ordering::Relaxed);
    }));
    client.reset();
    assert_eq!(woke.load(Ordering::Relaxed), 1);
    let mut applied = Some(false);
    sync(&imm, client.take_cancel(), &mut applied, 1.);
    assert_eq!(imm.take_log(), vec!["cancel"]);
    sync(&imm, client.take_cancel(), &mut applied, 1.);
    assert_eq!(imm.take_log(), Vec::<String>::new(), "a cancel is sent once");
}

#[test]
fn without_an_editable_session_the_default_ime_behaviour_stays() {
    let r = Real::new("fixed", &[], false);
    r.set_read_only();
    let imm = Fake::default();
    in_session(&r, |_| {
        assert!(!start(&imm, handler_of(&r), 1.));
        let f = imm.compose("x", 1);
        assert!(!composition(&imm, handler_of(&r), f, 1.));
        assert_eq!(r.text(), "fixed");
        assert_eq!(context_flags(handler_of(&r), -1), -1);
        assert_eq!(char_position(&*r, 0, 1.), None);
        assert!(reconvert(&*r, false).is_none());
    });
    assert!(!start(&imm, None, 1.));
    assert_eq!(context_flags(None, 0xC000_000F), 0xC000_000F);
    let r = Real::new("", &[], false);
    in_session(&r, |_| {
        // Lapis draws the composition: no system composition window.
        assert_eq!(context_flags(handler_of(&r), 0xC000_000F), 0x4000_000F);
    });
}

#[test]
fn the_candidate_window_follows_the_marked_text_then_the_caret() {
    let r = Real::new("abcd", &[], false);
    let imm = Fake::default();
    in_session(&r, |_| {
        r.layout();
        // The caret after "abcd": 10 points per unit, 20-point lines, at scale 1.5.
        assert!(start(&imm, handler_of(&r), 1.5));
        let caret = caret_px(r.caret_rect().unwrap(), 1.5);
        assert_eq!(caret[0], 60);
        assert_eq!(imm.take_log(), vec![format!("place {caret:?}")]);
        let f = imm.compose("ni", 2);
        composition(&imm, handler_of(&r), f, 1.5);
        r.layout();
        let mut client_log = Vec::new();
        // Re-placed against the laid-out marked text: its first rectangle, not the caret.
        place(&imm, &*r, 1.5);
        client_log.extend(imm.take_log());
        assert_eq!(client_log.last().unwrap(), &format!("place {:?}", [60, 0, 90, 30]));
    });
}

#[test]
fn reconversion_hands_out_the_selection_and_takes_back_the_ime_range() {
    let r = Real::new("hello world", &[], false);
    let imm = Fake::default();
    in_session(&r, |_| {
        assert!(r.set_selected_range(6, 11));
        let (rc, base) = reconvert(&*r, false).unwrap();
        assert_eq!((String::from_utf16_lossy(&rc.text).as_str(), rc.comp, rc.target, base), ("hello world", (6, 5), (6, 5), 0));
        let bytes = rc.to_bytes();
        let word = |i: usize| u32::from_le_bytes(bytes[i * 4..i * 4 + 4].try_into().unwrap());
        // dwSize, dwVersion, dwStrLen, dwStrOffset, dwCompStrLen, dwCompStrOffset (bytes), dwTargetStr…
        assert_eq!((0..8).map(word).collect::<Vec<_>>(), vec![32 + 22, 0, 11, 32, 5, 12, 5, 12]);
        assert_eq!(Reconvert::from_bytes(&bytes).as_ref(), Some(&rc));
        // The IME settles on "wor": selected, and its composition replaces it.
        let mut adjusted = rc.clone();
        adjusted.comp = (6, 3);
        assert!(confirm(&*r, &Reconvert::from_bytes(&adjusted.to_bytes()).unwrap(), base));
        assert_eq!(r.sel(), (6, 9));
        let f = imm.compose("WOR", 3);
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!(r.text(), "hello WORld");
        // No reconversion while composing; the document feed reports the composition.
        assert!(reconvert(&*r, false).is_none());
        let (feed, _) = reconvert(&*r, true).unwrap();
        assert_eq!((String::from_utf16_lossy(&feed.text).as_str(), feed.comp), ("hello WORld", (6, 3)));
        assert!(!confirm(&*r, &adjusted, base), "no confirmation while composing");
        composition(&imm, handler_of(&r), imm.commit("WOR"), 1.);
        // A caret alone reconverts too (the IME picks the clause around it); changed text refuses the confirm.
        assert!(r.set_selected_range(2, 2));
        let (rc, base) = reconvert(&*r, false).unwrap();
        assert_eq!(rc.comp, (2, 0));
        r.insert_text(&utf16("!"), (NOT_FOUND, 0));
        assert!(!confirm(&*r, &rc, base));
    });
    // A long field: a bounded window of context around the selection.
    let long: String = (0..1000).map(|i| char::from(b'a' + (i % 26) as u8)).collect();
    let r = Real::new(&long, &[], false);
    in_session(&r, |_| {
        assert!(r.set_selected_range(600, 604));
        let (rc, base) = reconvert(&*r, false).unwrap();
        assert_eq!((base, rc.text.len() as u64, rc.comp), (600 - RECONVERT_CONTEXT, 2 * RECONVERT_CONTEXT + 4, (256, 4)));
        assert_eq!(rc.text[..], utf16(&long)[344..860]);
        assert!(confirm(&*r, &rc, base));
        assert_eq!(r.sel(), (600, 604));
    });
    let empty = Real::new("", &[], false);
    in_session(&empty, |_| assert!(reconvert(&*empty, false).is_none(), "nothing to reconvert"));
}

#[test]
fn reconvert_buffers_from_the_ime_are_checked() {
    let rc = Reconvert { text: utf16("abc"), comp: (1, 2), target: (1, 1) };
    let b = rc.to_bytes();
    assert_eq!(Reconvert::from_bytes(&b[..b.len() - 1]), None, "dwSize past the buffer");
    let mut odd = b.clone();
    odd[20..24].copy_from_slice(&3u32.to_le_bytes());
    assert_eq!(Reconvert::from_bytes(&odd), None, "an odd byte offset");
    let mut past = b.clone();
    past[16..20].copy_from_slice(&3u32.to_le_bytes());
    assert_eq!(Reconvert::from_bytes(&past), None, "a composition past the string");
    let mut header = b.clone();
    header[12..16].copy_from_slice(&8u32.to_le_bytes());
    assert_eq!(Reconvert::from_bytes(&header), None, "a string inside the header");
    assert_eq!(Reconvert::from_bytes(&[0; 8]), None);
}

#[test]
fn character_positions_answer_from_the_geometry() {
    let r = Real::new("ab", &[], false);
    let imm = Fake::default();
    in_session(&r, |_| {
        r.layout();
        // No composition: the caret for character 0, nothing further.
        let p = char_position(&*r, 0, 2.).unwrap();
        assert_eq!((p.pt, p.line_height), ([40, 0], 40));
        let f = imm.compose("nihao", 5);
        composition(&imm, handler_of(&r), f, 1.);
        r.layout();
        let p = char_position(&*r, 2, 1.).unwrap();
        assert_eq!((p.pt, p.line_height), ([40, 0], 20), "the third unit of the composition (at 2 + 2)");
        assert_eq!(char_position(&*r, 5, 1.), None);
    });
}

#[test]
fn surrogate_pairs_stay_whole() {
    // WM_CHAR halves arrive as two units: one key, one character.
    let k = key('a' as u32, 0, 0x41, &[0xD83D, 0xDE00]);
    assert_eq!(k.text.units(), utf16("😀"));
    let r = Real::new("", &[], false);
    let imm = Fake::default();
    in_session(&r, |_| {
        let router = Router::default();
        let client = Arc::new(Client::new(Box::new(|| {})));
        router.set_ime(Some(client.clone()));
        router.key_down(k);
        assert_eq!(r.text(), "😀");
        // A ligature key (two characters): the router inserts both.
        let text = utf16("ﻻx");
        router.key_down(key('l' as u32, 0, 0x4C, &text));
        assert_eq!((r.text().as_str(), r.sel()), ("😀ﻻx", (4, 4)));
        // A composition caret counts units.
        let f = imm.compose("😀ka", 2);
        composition(&imm, handler_of(&r), f, 1.);
        assert_eq!((r.marked_range(), r.sel()), ((4, 4), (6, 6)));
        composition(&imm, handler_of(&r), imm.commit("😀"), 1.);
        assert_eq!((r.text().as_str(), r.sel()), ("😀ﻻx😀", (6, 6)));
    });
}

#[test]
fn the_ime_is_off_in_password_fields_and_without_a_session() {
    let pw = Real::new("", &[("type", "password")], false);
    let text = Real::new("", &[], false);
    assert!(!wants_ime(None));
    let imm = Fake::default();
    let woke = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let w = woke.clone();
    let client = Client::new(Box::new(move || {
        w.fetch_add(1, Ordering::Relaxed);
    }));
    let mut applied = None;
    in_session(&pw, |_| {
        assert!(!wants_ime(handler_of(&pw)));
        client.update();
        client.update();
        assert_eq!(woke.load(Ordering::Relaxed), 1, "posted once per change");
        sync(&imm, client.take_cancel(), &mut applied, 1.);
        assert_eq!(imm.take_log(), vec!["enable false"]);
    });
    in_session(&text, |_| {
        assert!(wants_ime(handler_of(&text)));
        client.update();
        assert_eq!(woke.load(Ordering::Relaxed), 2);
        sync(&imm, client.take_cancel(), &mut applied, 1.);
        sync(&imm, client.take_cancel(), &mut applied, 1.);
        assert_eq!(imm.take_log(), vec!["enable true"], "applied once");
        // Composing: the candidate window moves with the marked text.
        let f = imm.compose("ni", 2);
        composition(&imm, handler_of(&text), f, 1.);
        imm.take_log();
        client.update();
        assert_eq!(woke.load(Ordering::Relaxed), 3);
        sync(&imm, client.take_cancel(), &mut applied, 1.);
        assert!(imm.take_log()[0].starts_with("place"));
    });
    let read_only = Real::new("x", &[], false);
    read_only.set_read_only();
    in_session(&read_only, |_| {
        assert!(!wants_ime(handler_of(&read_only)));
        sync(&imm, client.take_cancel(), &mut applied, 1.);
        assert_eq!(imm.take_log(), vec!["enable false"]);
    });
}

#[test]
fn keys_take_the_shared_router_into_the_host_queue() {
    let r = Real::new("", &[], false);
    in_session(&r, |_| {
        let router = Arc::new(Router::default());
        let client = Arc::new(Client::new(Box::new(|| {})));
        router.set_ime(Some(client.clone()));
        let hooks: Arc<dyn crate::text_edit::EditPlatform> = Arc::new(EditHooks::new(router.clone()));
        crate::text_edit::set_platform(Some(hooks.clone()));
        drain_inputs();
        router.key_down(key('a' as u32, 0, 0x41, &utf16("a")));
        router.key_down(key('A' as u32, SHIFT, 0x41, &utf16("A")));
        assert_eq!(r.text(), "aA");
        // AltGr+Q on a German layout: Ctrl+Alt with text is text.
        router.key_down(key('q' as u32, CONTROL | ALT, 0x51, &utf16("@")));
        assert_eq!(r.text(), "aA@");
        router.key_down(key(K_BACKSPACE, 0, 0x08, &[]));
        assert_eq!(r.text(), "aA");
        let keys: Vec<(u32, u64, u32)> = drain_inputs().into_iter().map(|e| (e.kind, e.id, e.seq)).collect();
        assert_eq!(
            keys,
            vec![
                (IN_KEYDOWN, 'a' as u64, KEY_PLATFORM),
                (IN_KEYDOWN, 'A' as u64, SHIFT | KEY_PLATFORM),
                (IN_KEYDOWN, 'q' as u64, KEY_PLATFORM),
                (IN_KEYDOWN, K_BACKSPACE as u64, KEY_PLATFORM),
            ]
        );
        // Ctrl+A, Ctrl+C on a Russian layout (key id 'ф' / 'с', VK_A / VK_C, a control WM_CHAR): commands.
        let all = key('ф' as u32, CONTROL, 0x41, &[]);
        assert_eq!((all.base, all.text.units()), ('a' as u32, &[][..]));
        router.key_down(all);
        assert_eq!(r.sel(), (0, 2));
        router.key_down(key('с' as u32, CONTROL, 0x43, &[]));
        let keys: Vec<(u64, u32)> = drain_inputs().into_iter().map(|e| (e.id, e.seq)).collect();
        // Both ran as editing commands (selectAll:, copy:), so TS gets platform keydowns.
        assert_eq!(keys, vec![('ф' as u64, CONTROL | KEY_PLATFORM), ('с' as u64, CONTROL | KEY_PLATFORM)]);
        assert_eq!(r.text(), "aA");
        crate::text_edit::clear_platform(&hooks);
    });
}

#[test]
fn queued_ligatures_survive_unhandled_ts_replies() {
    crate::edit_route::tests::with_fake(|fake, _| {
        let router = Router::default();
        fake.s.lock().ask = true;
        for s in ["´x", "😀abc", "skip"] {
            router.key_down(key(120, 0, 0x58, &utf16(s)));
        }
        assert_eq!(fake.text(), "");
        fake.s.lock().replies.extend([(1, false), (2, false), (3, true)]);
        router.drain_replies();
        assert_eq!(fake.text(), "´x😀abc");
    });
}

/// The pump: its message queue is a channel, and only this thread hands out held key messages.
struct PumpThread {
    client: Arc<Client>,
    router: Arc<Router>,
    queue: std::sync::mpsc::Receiver<()>,
}
impl PumpThread {
    fn open() -> Self {
        let (post, queue) = std::sync::mpsc::channel();
        let client = Arc::new(Client::new(Box::new(move || {
            let _ = post.send(());
        })));
        let router = Arc::new(Router::default());
        router.set_ime(Some(client.clone()));
        crate::text_edit::set_platform(Some(Arc::new(EditHooks::on_window_thread(router.clone(), client.clone()))));
        client.update();
        let pump = PumpThread { client, router, queue };
        assert_eq!(pump.run(), 1);
        pump
    }
    /// Handles the messages posted so far (`WM_LITH_IME`); returns how many there were.
    fn run(&self) -> usize {
        self.queue.try_iter().inspect(|()| {
            self.client.take_cancel();
            self.router.drain_replies();
        }).count()
    }
    /// `Pump::key_message` and `deliver`.
    fn press(&self, k: Key) {
        if !self.router.waiting() {
            return self.router.key_down(k);
        }
        let router = self.router.clone();
        let held = NativeKey { text: k.mods & CONTROL == 0, ..NativeKey::default() };
        self.router.later(held, move || router.key_down(k));
    }
    /// TS reads its input and answers the newest barrier on its own thread. The frame's `update` finds nothing new.
    fn ts(&self) -> Vec<u64> {
        let session = crate::session::current();
        let client = self.client.clone();
        std::thread::spawn(move || crate::session::with(&session, || {
            let events = drain_inputs();
            if let Some(b) = events.iter().rfind(|e| e.kind == crate::keys::IN_BARRIER) {
                crate::text_edit::answer(b.a as u64);
            }
            client.update();
            events.into_iter().filter(|e| e.kind == IN_KEYDOWN).map(|e| e.id).collect()
        })).join().unwrap()
    }
}
/// The user presses another field, or none, and the input method finishes the composition before the pump cancels it.
#[test]
fn a_composition_does_not_go_on_in_another_field() {
    let commit = |imm: &Fake| imm.commit("你");
    let next = |imm: &Fake| imm.compose("nih", 3);
    for document in [false, true] {
        for (field, then) in [(true, commit as fn(&Fake) -> u32), (true, next), (false, commit)] {
            let r = if document { Real::document("") } else { Real::new("", &[], false) };
            in_session(&r, |_| {
                let (client, imm) = (Client::new(Box::new(|| ())), Fake::default());
                assert!(client.start(&imm, handler_of(&r), 1.));
                let f = imm.compose("ni", 2);
                assert!(client.composition(&imm, handler_of(&r), f, 1.));
                assert_eq!(r.text(), "ni");
                r.write(|t| {
                    let core = lapis_edit::core::EditCore::new(lapis_edit::core::FieldConfig { multiline: false, secure: false, read_only: false });
                    let (a, b) = (t.surface.active, t.platform.open(core));
                    if field { t.activate(b) } else { t.deactivate(a) }
                });
                let f = then(&imm);
                assert!(client.composition(&imm, handler_of(&r), f, 1.), "the system makes no text of it either");
                assert_eq!((r.text().as_str(), r.has_marked_text()), ("", false));
                // The pump cancels: that clears it, and the end follows.
                *imm.comp.borrow_mut() = vec![];
                assert!(client.composition(&imm, handler_of(&r), 0, 1.));
                client.end(handler_of(&r));
                client.sync(&imm, true, &mut None, 1.);
                if !field { return; }
                assert!(client.start(&imm, handler_of(&r), 1.));
                let f = imm.compose("ni", 2);
                client.composition(&imm, handler_of(&r), f, 1.);
                let f = imm.commit("你");
                client.composition(&imm, handler_of(&r), f, 1.);
                client.end(handler_of(&r));
                assert_eq!((r.text().as_str(), r.has_marked_text()), ("你", false));
                // A text without a composition.
                let f = imm.commit("，");
                client.composition(&imm, handler_of(&r), f, 1.);
                assert_eq!(r.text(), "你，");
            });
        }
    }
}
fn click_nothing() {
    crate::input::push_input(crate::IN_DOWN, 0, 0, 5., 5.);
    crate::input::push_input(crate::IN_UP, 0, 0, 5., 5.);
}

#[test]
fn a_click_that_changes_nothing_leaves_the_keyboard_alive() {
    // No field at all: a shortcut after the click.
    in_session(&Real::new("", &[], false), |_| {
        crate::text_edit::set_handler(None);
        let pump = PumpThread::open();
        for _ in 0..3 {
            click_nothing();
            assert_eq!(pump.ts(), []);
            pump.run();
            assert!(!pump.router.waiting(), "TS answered the click");
            pump.press(key('s' as u32, CONTROL, 0x53, &[]));
            assert_eq!(pump.ts(), ['s' as u64]);
            pump.run();
        }
    });
    // The same field and caret as before, and the key came before the answer.
    let r = Real::new("", &[], false);
    in_session(&r, |_| {
        let pump = PumpThread::open();
        click_nothing();
        pump.press(key('a' as u32, 0, 0x41, &utf16("a")));
        assert_eq!(r.text(), "", "waits for the click");
        pump.ts();
        assert_eq!(r.text(), "", "TS's thread does not run the window's messages");
        pump.run();
        assert_eq!(r.text(), "a");
    });
}

#[test]
fn a_key_the_app_did_not_want_is_typed_without_another_event() {
    crate::edit_route::tests::with_fake(|fake, _| {
        let pump = PumpThread::open();
        fake.s.lock().ask = true;
        pump.press(key('x' as u32, 0, 0x58, &utf16("x")));
        fake.s.lock().replies.push_back((1, false));
        crate::text_edit::wake_key_replies();
        assert_eq!(fake.text(), "");
        assert_eq!(pump.run(), 1);
        assert_eq!(fake.text(), "x");
    });
}

#[test]
fn a_text_change_that_keeps_the_selection_is_told_once() {
    let r = Real::new("abc", &[], false);
    in_session(&r, |_| {
        let woke = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let w = woke.clone();
        let client = Client::new(Box::new(move || {
            w.fetch_add(1, Ordering::Relaxed);
        }));
        let told = || {
            client.update();
            client.update();
            woke.swap(0, Ordering::Relaxed)
        };
        let h = handler().unwrap();
        h.set_selected_range(3, 3);
        assert_eq!(told(), 1);
        h.insert_text(&utf16("x"), (0, 1));
        h.set_selected_range(3, 3);
        assert_eq!((r.text().as_str(), r.sel()), ("xbc", (3, 3)));
        assert_eq!(told(), 1, "the text is another one");
        h.set_selected_range(1, 3);
        assert_eq!(told(), 1);
        h.set_selected_range(3, 1);
        assert_eq!(told(), 1, "the other end moves now");
        assert_eq!(told(), 0);
    });
}
