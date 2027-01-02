//! The InputConnecton mapping over a real `EditCore` (lapis-edit's T0, the same state lapis's `SurfaceTextInput`
//! serves), and the IC's natives exactly as ART would call them after `RegisterNatives`, against lith-core's fake
//! JavaVM / JNIEnv (`jni-fake`): edits and queries, `LapisInput.update` on the main Looper, the key route into the
//! host's input queue, and the firmware file kept in step.
use super::model::{self, ime_options as io, input_type as it, wire, State};
use super::{install, Ime, CLASS};
use crate::input::drain_inputs;
use crate::keys::{IN_KEYDOWN, IN_KEYUP, K_ENTER};
use crate::edit_t0_test::{host_traits, in_session, utf16, Real};
use crate::session;
use crate::text_edit::{self, TextInputHandler, NOT_FOUND};
use lapis_edit::ios::Traits;
use lapis_edit::rich::Intent;
use lith_core::jni::fake::{self, Obj, Ref};
use lith_core::jni::sys::{jboolean, jclass, jintArray, jobject, jobjectArray, jstring, jvalue, Env, JNIEnv};
use parking_lot::Mutex;

// ───────── the mapping over a real EditCore ─────────

#[test]
fn composing_then_committing_lands_in_the_edit_core() {
    let r = Real::new("ab", &[], false);
    in_session(&r, |_| {
        r.events();
        assert!(model::set_composing_text(&*r, &utf16("ni"), 1));
        assert_eq!((r.text().as_str(), r.sel()), ("abni", (4, 4)));
        assert_eq!(model::composing(&*r), Some((2, 4)));
        assert!(model::set_composing_text(&*r, &utf16("你"), 1));
        assert_eq!((r.text().as_str(), model::composing(&*r)), ("ab你", Some((2, 3))));
        let ev = r.events();
        assert_eq!(ev.first().map(String::as_str), Some("compositionstart"), "{ev:?}");
        assert!(ev.iter().any(|e| e.starts_with("beforeinput insertCompositionText")), "{ev:?}");
        // commitText replaces the composition and ends it; newCursorPosition 1 = after the text
        assert!(model::commit_text(&*r, &utf16("你好"), 1));
        assert_eq!((r.text().as_str(), r.sel(), model::composing(&*r)), ("ab你好", (4, 4), None));
        assert!(r.events().iter().any(|e| e.starts_with("compositionend")));
        // newCursorPosition 0 = before the committed text, -1 = one more to the left; past the end clamps
        assert!(model::commit_text(&*r, &utf16("xy"), 0));
        assert_eq!((r.text().as_str(), r.sel()), ("ab你好xy", (4, 4)));
        assert!(model::commit_text(&*r, &utf16("!"), -1));
        assert_eq!((r.text().as_str(), r.sel()), ("ab你好!xy", (3, 3)));
        assert!(model::commit_text(&*r, &utf16("?"), 99));
        assert_eq!((r.text().as_str(), r.sel()), ("ab你?好!xy", (8, 8)));
        // a composition on a selection replaces it; an empty composing text removes the composition
        assert!(model::set_selection(&*r, 0, 2));
        assert!(model::set_composing_text(&*r, &utf16("zz"), 1));
        assert_eq!(r.text(), "zz你?好!xy");
        assert!(model::set_composing_text(&*r, &[], 1));
        assert_eq!((r.text().as_str(), model::composing(&*r)), ("你?好!xy", None));
    });
}

#[test]
fn composing_region_marks_existing_text_without_an_edit() {
    let r = Real::new("hello world", &[], false);
    in_session(&r, |_| {
        r.events();
        assert!(model::set_composing_region(&*r, 11, 6), "an inverted range is normalised");
        assert_eq!((r.text().as_str(), model::composing(&*r), r.sel()), ("hello world", Some((6, 11)), (11, 11)));
        let ev = r.events();
        assert!(!ev.iter().any(|e| e.starts_with("beforeinput")), "marking changes no text: {ev:?}");
        assert!(model::set_composing_text(&*r, &utf16("there"), 1));
        assert_eq!(r.text(), "hello there");
        assert!(model::finish_composing(&*r));
        assert_eq!(model::composing(&*r), None);
        // finishing keeps the selection where it was (Android), not after the composition
        assert!(model::set_selection(&*r, 1, 2));
        assert!(model::set_composing_region(&*r, 6, 11));
        assert!(model::finish_composing(&*r));
        assert_eq!((model::composing(&*r), r.sel()), (None, (1, 2)));
        // an empty region finishes; out-of-range ends clamp
        assert!(model::set_composing_region(&*r, 0, 99));
        assert_eq!(model::composing(&*r), Some((0, 11)));
        assert!(model::set_composing_region(&*r, 3, 3));
        assert_eq!(model::composing(&*r), None);
    });
}

/// A word that is there already is taken back into a composition and written anew.
#[test]
fn a_committed_word_can_be_composed_again() {
    let r = Real::new("", &[], false);
    in_session(&r, |_| {
        for (text, end) in [("h", 1), ("he", 2)] {
            assert!(model::set_composing_text(&*r, &utf16(text), 1));
            assert_eq!((r.text().as_str(), model::composing(&*r), r.sel()), (text, Some((0, end)), (end as u32, end as u32)));
        }
        assert!(model::commit_text(&*r, &utf16("hello"), 1));
        assert_eq!((r.text().as_str(), model::composing(&*r), r.sel()), ("hello", None, (5, 5)));
        assert!(model::set_composing_region(&*r, 0, 5));
        assert_eq!((r.text().as_str(), model::composing(&*r)), ("hello", Some((0, 5))));
        assert!(model::set_composing_text(&*r, &utf16("howdy"), 1));
        assert!(model::finish_composing(&*r));
        assert_eq!((r.text().as_str(), model::composing(&*r), r.sel()), ("howdy", None, (5, 5)));
    });
}

/// One unit of an emoji takes all of it, also one of several code points.
#[test]
fn delete_surrounding_never_cuts_an_emoji() {
    let r = Real::new("", &[], false);
    in_session(&r, |_| {
        assert!(model::commit_text(&*r, &utf16("a😀b"), 1));
        assert!(model::set_selection(&*r, 3, 3));
        assert!(model::delete_surrounding(&*r, 1, 0, false));
        assert_eq!((r.text().as_str(), r.sel()), ("ab", (1, 1)));
        assert!(model::commit_text(&*r, &utf16("👍🏽"), 1));
        assert!(model::delete_surrounding(&*r, 0, 1, false));
        assert_eq!((r.text().as_str(), r.sel()), ("a👍🏽", (5, 5)));
        assert!(model::delete_surrounding(&*r, 1, 0, false));
        assert_eq!((r.text().as_str(), r.sel()), ("a", (1, 1)));
    });
}

#[test]
fn delete_surrounding_counts_units_or_code_points_around_the_selection() {
    let r = Real::new("ab😀cd😀ef", &[], false);
    in_session(&r, |_| {
        // caret after "ab😀c" (5 units)
        assert!(model::set_selection(&*r, 5, 5));
        assert!(model::delete_surrounding(&*r, 1, 1, false));
        assert_eq!((r.text().as_str(), r.sel()), ("ab😀😀ef", (4, 4)));
        // in code points one emoji is one: two before, one after
        assert!(model::delete_surrounding(&*r, 2, 1, true));
        assert_eq!((r.text().as_str(), r.sel()), ("aef", (1, 1)));
        // the selection itself stays; zero is a no-op that still succeeds
        assert!(model::set_selection(&*r, 1, 2));
        assert!(model::delete_surrounding(&*r, 5, 5, false));
        assert_eq!((r.text().as_str(), r.sel()), ("e", (0, 1)));
        assert!(model::delete_surrounding(&*r, 0, 0, true));
        assert!(!model::delete_surrounding(&*r, -1, 0, false));
    });
    // a selection made from its end to its start stays that way
    for (anchor, focus) in [(2, 4), (4, 2)] {
        let r = Real::new("abcdef", &[], false);
        in_session(&r, |_| {
            assert!(r.set_selected_range(anchor, focus));
            assert!(model::delete_surrounding(&*r, 1, 1, false));
            assert_eq!((r.text().as_str(), r.directed()), ("acdf", (anchor as u32 - 1, focus as u32 - 1)));
        });
    }
    // a composition is committed first (EditCore's delete_surrounding)
    let r = Real::new("ab", &[], false);
    in_session(&r, |_| {
        model::set_composing_text(&*r, &utf16("cd"), 1);
        assert!(model::delete_surrounding(&*r, 1, 0, false));
        assert_eq!((r.text().as_str(), model::composing(&*r)), ("abc", None));
    });
}

#[test]
fn queries_answer_from_t0_at_once() {
    let r = Real::new("hello world", &[], false);
    in_session(&r, |_| {
        model::set_selection(&*r, 3, 7);
        let s = |v: Option<Vec<u16>>| v.map(|v| String::from_utf16_lossy(&v));
        assert_eq!(s(model::text(&*r, wire::BEFORE, 2)).as_deref(), Some("el"));
        assert_eq!(s(model::text(&*r, wire::BEFORE, 99)).as_deref(), Some("hel"));
        assert_eq!(s(model::text(&*r, wire::AFTER, 3)).as_deref(), Some("orl"));
        assert_eq!(s(model::text(&*r, wire::SELECTED, 0)).as_deref(), Some("lo w"));
        model::set_selection(&*r, 7, 7);
        assert_eq!(model::text(&*r, wire::SELECTED, 0), None, "no selection: null");
        let (t, x) = model::extracted(&*r, 0).unwrap();
        assert_eq!((String::from_utf16_lossy(&t).as_str(), x), ("hello world", [0, 7, 7, model::EXTRACTED_SINGLE_LINE]));
        // a window of hintMaxChars around the selection
        let (t, x) = model::extracted(&*r, 4).unwrap();
        assert_eq!((String::from_utf16_lossy(&t).as_str(), x), (" wor", [5, 2, 2, model::EXTRACTED_SINGLE_LINE]));
        // the composition reads back in the same call sequence
        model::set_composing_text(&*r, &utf16("XY"), 1);
        assert_eq!(s(model::text(&*r, wire::BEFORE, 4)).as_deref(), Some(" wXY"));
    });
    let area = Real::new("a\nb", &[], true);
    in_session(&area, |_| assert_eq!(model::extracted(&*area, 0).unwrap().1[wire::X_FLAGS], 0));
}

#[test]
fn a_read_only_session_is_no_text_editor() {
    let r = Real::new("fixed", &[], false);
    r.set_read_only();
    in_session(&r, |_| {
        assert_eq!(r.active(), 2);
        assert_eq!(model::editor_info(&*r), None);
        assert!(!model::set_composing_text(&*r, &utf16("x"), 1));
        assert!(!model::commit_text(&*r, &utf16("x"), 1));
        assert!(!model::delete_surrounding(&*r, 1, 0, false));
        assert_eq!(r.text(), "fixed");
        assert!(!model::state(Some(&*r)).editable);
    });
}

fn info(attrs: &[(&str, &str)], multiline: bool) -> (i32, i32) {
    model::editor_fields(&host_traits(&Traits::from_attrs(attrs, multiline)))
}

#[test]
fn editor_info_follows_the_field_kind() {
    const UI: i32 = io::FLAG_NO_EXTRACT_UI | io::FLAG_NO_FULLSCREEN;
    assert_eq!(info(&[], false), (it::CLASS_TEXT | it::TEXT_FLAG_CAP_SENTENCES, io::ACTION_DONE | UI));
    assert_eq!(info(&[("type", "password")], false), (it::CLASS_TEXT | it::TEXT_VARIATION_PASSWORD, io::ACTION_DONE | UI | io::FLAG_NO_PERSONALIZED_LEARNING));
    assert_eq!(info(&[("autoComplete", "current-password")], false).0, it::CLASS_TEXT | it::TEXT_VARIATION_PASSWORD);
    assert_eq!(info(&[("type", "number")], false).0, it::CLASS_NUMBER | it::NUMBER_FLAG_DECIMAL);
    assert_eq!(info(&[("inputMode", "numeric")], false).0, it::CLASS_NUMBER);
    assert_eq!(info(&[("inputMode", "numeric"), ("type", "password")], false).0, it::CLASS_NUMBER | it::NUMBER_VARIATION_PASSWORD);
    assert_eq!(info(&[("autoComplete", "one-time-code")], false).0, it::CLASS_NUMBER);
    assert_eq!(info(&[("type", "email"), ("enterKeyHint", "next")], false), (it::CLASS_TEXT | it::TEXT_VARIATION_EMAIL_ADDRESS | it::TEXT_FLAG_NO_SUGGESTIONS, io::ACTION_NEXT | UI));
    assert_eq!(info(&[("type", "tel")], false).0, it::CLASS_PHONE);
    assert_eq!(info(&[("type", "url"), ("enterKeyHint", "go")], false), (it::CLASS_TEXT | it::TEXT_VARIATION_URI | it::TEXT_FLAG_NO_SUGGESTIONS, io::ACTION_GO | UI));
    assert_eq!(info(&[("type", "search")], false).1, io::ACTION_SEARCH | UI);
    assert_eq!(info(&[("enterKeyHint", "send")], false).1, io::ACTION_SEND | UI);
    assert_eq!(info(&[("autoComplete", "name"), ("autoCapitalize", "words")], false).0, it::CLASS_TEXT | it::TEXT_VARIATION_PERSON_NAME | it::TEXT_FLAG_CAP_WORDS);
    assert_eq!(info(&[("autoComplete", "street-address"), ("autoCorrect", "on")], false).0, it::CLASS_TEXT | it::TEXT_VARIATION_POSTAL_ADDRESS | it::TEXT_FLAG_CAP_SENTENCES | it::TEXT_FLAG_AUTO_CORRECT);
    // a text area: Enter is a newline, not an action
    assert_eq!(info(&[], true), (it::CLASS_TEXT | it::TEXT_FLAG_CAP_SENTENCES | it::TEXT_FLAG_MULTI_LINE, io::ACTION_NONE | io::FLAG_NO_ENTER_ACTION | UI));
    // the session's own EditorInfo carries the selection
    let r = Real::new("abc", &[("type", "email")], false);
    in_session(&r, |_| {
        model::set_selection(&*r, 1, 2);
        let e = model::editor_info(&*r).unwrap();
        assert_eq!((e[wire::INPUT_TYPE] & 0xfff, e[wire::SEL_START], e[wire::SEL_END]), (it::CLASS_TEXT | it::TEXT_VARIATION_EMAIL_ADDRESS, 1, 2));
    });
}

#[test]
fn the_plan_says_what_the_input_method_must_hear() {
    let none = State::default();
    let on = State { editable: true, session: 1, show_ticket: 1, sel: (2, 2), comp: (-1, -1), ..State::default() };
    let p = |a: &State, b: &State, f, an| model::plan(a, b, f, an).map(|s| s[wire::OPS]);
    assert_eq!(p(&none, &on, false, false), Some(wire::RESTART | wire::SHOW | wire::SELECTION));
    assert_eq!(p(&on, &none, false, false), Some(wire::HIDE | wire::RESTART));
    assert_eq!(p(&on, &on, false, false), None);
    assert_eq!(p(&on, &on, true, false), Some(wire::RESTART | wire::SELECTION), "our side dropped a composition");
    let retapped = State { show_ticket: 2, ..on.clone() };
    assert_eq!(model::plan(&on, &retapped, false, false), Some([wire::SHOW, 2, 2, -1, -1]), "retapping an already-focused field re-shows a dismissed keyboard");
    let tapped_moved = State { show_ticket: 2, sel: (4, 4), ..on.clone() };
    assert_eq!(model::plan(&on, &tapped_moved, false, false), Some([wire::SHOW | wire::SELECTION, 4, 4, -1, -1]));
    let other = State { session: 2, ..on.clone() };
    assert_eq!(p(&on, &other, false, false), Some(wire::RESTART | wire::SHOW | wire::SELECTION), "another field");
    let moved = State { sel: (3, 3), comp: (1, 3), ..on.clone() };
    assert_eq!(model::plan(&on, &moved, false, false), Some([wire::SELECTION, 3, 3, 1, 3]));
    let drawn = State { anchor: vec![1.0; wire::BOUNDS], ..on.clone() };
    assert_eq!(p(&on, &drawn, false, false), None, "geometry alone: only for a monitoring IME");
    assert_eq!(p(&on, &drawn, false, true), Some(wire::ANCHOR));
    assert_eq!(p(&none, &none, true, true), None);
}

#[test]
fn replacement_at_same_caret_refreshes_extracted_text() {
    let r = Real::new("ab", &[], false);
    let before = model::state(Some(&*r));
    r.insert_text(&utf16("cd"), (0, 2));
    let after = model::state(Some(&*r));
    assert_eq!(before.sel, after.sel);
    assert!(model::plan(&before, &after, false, false).is_some());
}

#[test]
fn the_anchor_has_the_caret_and_the_composing_boxes() {
    let r = Real::new("abc", &[], false);
    in_session(&r, |_| {
        model::set_composing_text(&*r, &utf16("de"), 1);
        r.layout();
        let s = model::state(Some(&*r));
        assert_eq!((s.sel, s.comp), ((5, 5), (3, 5)));
        let a = &s.anchor;
        assert_eq!((a[wire::MARKER_X], a[wire::MARKER_TOP], a[wire::MARKER_BOTTOM], a[wire::MARKER_FLAGS]), (50.0, 0.0, 20.0, model::FLAG_HAS_VISIBLE_REGION as f32));
        assert_eq!(a[wire::BOUNDS_COUNT], 2.0);
        assert_eq!(&a[wire::BOUNDS..], &[30.0, 0.0, 40.0, 20.0, 40.0, 0.0, 50.0, 20.0]);
    });
}

// ───────── the natives through the fake JVM ─────────

type Update = (Vec<i32>, Vec<f32>, Option<String>);
static UPDATES: Mutex<Vec<Update>> = Mutex::new(Vec::new());

fn prims<T: Copy>(f: &fake::Fake, o: Ref, kind: u8, read: impl Fn(&[u8; 4]) -> T) -> Vec<T> {
    match f.obj(o) {
        Obj::Prims(k, b) if *k == kind => b.as_chunks::<4>().0.iter().map(read).collect(),
        other => panic!("not a primitive array of {}: {other:?}", kind as char),
    }
}

fn start_fake() {
    fake::start(|f| {
        crate::android::jni::test_main::setup(f);
        f.class(CLASS, &[]);
        f.method(CLASS, "update", "(Landroid/view/View;[I[FLjava/lang/String;)V", |f, _, a| {
            // SAFETY of the union reads: update's view and three payload arguments
            let (s, an, c) = unsafe { (a[1].l as Ref, a[2].l as Ref, a[3].l as Ref) };
            let got = (
                prims(f, s, b'I', |c| i32::from_le_bytes(*c)),
                prims(f, an, b'F', |c| f32::from_le_bytes(*c)),
                (c != 0).then(|| f.string_of(c)),
            );
            UPDATES.lock().push(got);
            Ok(jvalue { j: 0 })
        });
    });
    crate::android::jni::test_main::install();
    UPDATES.lock().clear();
    // the env JNI_OnLoad gets
    let env = unsafe { Env::from_raw(fake::env_ptr()) };
    assert!(fake::as_java_thread(|| install(env)), "install registers the natives");
}

fn unload_fake() {
    // JNI_OnLoad owns this reference for exactly one VM.
    crate::android::jni::test_main::uninstall();
    let java = super::JAVA.lock().take().unwrap();
    unsafe { Env::from_raw(fake::env_ptr()).delete_global(java.class as jobject) };
}

fn updates() -> Vec<Update> {
    std::mem::take(&mut *UPDATES.lock())
}
fn ops() -> Vec<i32> {
    updates().iter().map(|u| u.0[wire::OPS]).collect()
}

fn native(name: &str) -> usize {
    fake::native_fn(&format!("{CLASS}.{name}"))
}
fn class_obj() -> jclass {
    fake::with(|f| f.class_obj(CLASS)) as jclass
}
fn jstr(s: &str) -> jstring {
    fake::with(|f| f.str(s)) as jstring
}
fn ints(n: usize) -> Ref {
    fake::with(|f| f.alloc(Obj::Prims(b'I', vec![0; n * 4])))
}
fn read_ints(o: Ref) -> Vec<i32> {
    fake::with(|f| prims(f, o, b'I', |c| i32::from_le_bytes([c[0], c[1], c[2], c[3]])))
}

fn attach(binding: &mut super::Binding) -> i64 {
    fake::as_java_thread(|| {
        let obj = fake::with(|f| f.inst("android/view/View")) as jobject;
        let view = unsafe { super::View::retain(Env::from_raw(fake::env_ptr()), obj) }.unwrap();
        binding.attach(view)
    })
}

fn release(ptr: i64) {
    fake::as_java_thread(|| unsafe { super::View::release(Env::from_raw(fake::env_ptr()), ptr) });
}

// The registered natives, called with the JNI calling convention on a Java thread.
fn editor(ptr: i64, out: Ref) -> bool {
    let f: extern "system" fn(*mut JNIEnv, jclass, i64, jintArray) -> jboolean = unsafe { std::mem::transmute(native("nativeEditor(J[I)Z")) };
    fake::as_java_thread(|| f(fake::env_ptr(), class_obj(), ptr, out as jintArray))
}
fn compose(ptr: i64, text: &str, cursor: i32, commit: bool) -> bool {
    let t = jstr(text);
    let f: extern "system" fn(*mut JNIEnv, jclass, i64, jstring, i32, jboolean) -> jboolean = unsafe { std::mem::transmute(native("nativeCompose(JLjava/lang/String;IZ)Z")) };
    fake::as_java_thread(|| f(fake::env_ptr(), class_obj(), ptr, t, cursor, commit))
}
fn two(ptr: i64, name: &str, a: i32, b: i32) -> bool {
    let f: extern "system" fn(*mut JNIEnv, jclass, i64, i32, i32) -> jboolean = unsafe { std::mem::transmute(native(name)) };
    fake::as_java_thread(|| f(fake::env_ptr(), class_obj(), ptr, a, b))
}
fn one(ptr: i64, name: &str, a: i32) -> bool {
    let f: extern "system" fn(*mut JNIEnv, jclass, i64, i32) -> jboolean = unsafe { std::mem::transmute(native(name)) };
    fake::as_java_thread(|| f(fake::env_ptr(), class_obj(), ptr, a))
}
fn finish(ptr: i64) -> bool {
    let f: extern "system" fn(*mut JNIEnv, jclass, i64) -> jboolean = unsafe { std::mem::transmute(native("nativeFinish(J)Z")) };
    fake::as_java_thread(|| f(fake::env_ptr(), class_obj(), ptr))
}
fn delete(ptr: i64, before: i32, after: i32, cp: bool) -> bool {
    let f: extern "system" fn(*mut JNIEnv, jclass, i64, i32, i32, jboolean) -> jboolean = unsafe { std::mem::transmute(native("nativeDelete(JIIZ)Z")) };
    fake::as_java_thread(|| f(fake::env_ptr(), class_obj(), ptr, before, after, cp))
}
fn text(ptr: i64, which: i32, n: i32) -> Option<String> {
    let f: extern "system" fn(*mut JNIEnv, jclass, i64, i32, i32) -> jstring = unsafe { std::mem::transmute(native("nativeText(JII)Ljava/lang/String;")) };
    let o = fake::as_java_thread(|| f(fake::env_ptr(), class_obj(), ptr, which, n)) as Ref;
    (o != 0).then(|| fake::with(|f| f.string_of(o)))
}
fn extracted(ptr: i64, max: i32) -> Option<(String, Vec<i32>)> {
    let out = ints(wire::EXTRACTED_LEN);
    let f: extern "system" fn(*mut JNIEnv, jclass, i64, jintArray, i32) -> jstring = unsafe { std::mem::transmute(native("nativeExtracted(J[II)Ljava/lang/String;")) };
    let o = fake::as_java_thread(|| f(fake::env_ptr(), class_obj(), ptr, out as jintArray, max)) as Ref;
    (o != 0).then(|| (fake::with(|f| f.string_of(o)), read_ints(out)))
}

/// T0's per-frame check, on its own thread (as the render worker calls it).
fn frame_on_t0(i: &std::sync::Arc<Ime>) {
    let ime = i.clone();
    std::thread::spawn(move || {
        super::frame(&ime);
        fake::detach_current();
    })
    .join()
    .unwrap();
}

#[test]
fn natives_edit_query_and_drive_the_input_method_through_the_fake_jvm() {
    let _g = fake::lock();
    start_fake();
    let r = Real::new("ab", &[("type", "email")], false);
    in_session(&r, |session| {
        let ime = Ime::attach(session.clone());
        let mut binding = super::Binding::default();
        binding.open(&ime);
        let ptr = attach(&mut binding);
        assert!(text_edit::has_platform(), "the open window is the session's edit platform");

        // onCheckIsTextEditor / onCreateInputConnection
        assert!(editor(ptr, 0));
        let out = ints(wire::EDITOR_LEN);
        assert!(editor(ptr, out));
        let e = read_ints(out);
        assert_eq!((e[wire::INPUT_TYPE], e[wire::SEL_START], e[wire::SEL_END]), (it::CLASS_TEXT | it::TEXT_VARIATION_EMAIL_ADDRESS | it::TEXT_FLAG_NO_SUGGESTIONS, 2, 2));
        assert_eq!(e[wire::IME_OPTIONS] & 0xff, io::ACTION_DONE);

        // the session is editable: T0's frame check raises one sync on the main Looper → restart, show, selection
        frame_on_t0(&ime);
        assert!(updates().is_empty(), "nothing runs before the main Looper does");
        assert_eq!(crate::android::jni::test_main::pump(), 1);
        assert_eq!(updates(), vec![(vec![wire::RESTART | wire::SHOW | wire::SELECTION, 2, 2, -1, -1], model::state(Some(&*r)).anchor, None)]);
        frame_on_t0(&ime);
        assert_eq!(crate::android::jni::test_main::pump(), 0, "an unchanged frame posts nothing");

        // an IC edit syncs at once, on the calling (UI) thread
        r.events();
        assert!(compose(ptr, "ni", 1, false));
        assert_eq!(updates().iter().map(|u| u.0.clone()).collect::<Vec<_>>(), vec![vec![wire::SELECTION, 4, 4, 2, 4]]);
        assert_eq!(text(ptr, wire::BEFORE, 3).as_deref(), Some("bni"));
        assert!(r.events().iter().any(|e| e == "compositionstart"), "the edit is queued for TS");

        // a batch: every edit reads back inside it, one update at its end
        assert!(one(ptr, "nativeBatch(JI)Z", wire::BATCH_BEGIN));
        assert!(one(ptr, "nativeBatch(JI)Z", wire::BATCH_BEGIN), "nested");
        assert!(compose(ptr, "你好", 1, true));
        assert_eq!(text(ptr, wire::BEFORE, 2).as_deref(), Some("你好"));
        assert!(two(ptr, "nativeSelect(JII)Z", 1, 3));
        assert_eq!(text(ptr, wire::SELECTED, 0).as_deref(), Some("b你"));
        assert!(updates().is_empty());
        assert!(one(ptr, "nativeBatch(JI)Z", wire::BATCH_END));
        assert!(updates().is_empty(), "still inside the outer batch");
        assert!(!one(ptr, "nativeBatch(JI)Z", wire::BATCH_END));
        assert_eq!(updates().iter().map(|u| u.0.clone()).collect::<Vec<_>>(), vec![vec![wire::SELECTION, 1, 3, -1, -1]]);
        assert_eq!(r.text(), "ab你好");

        // setComposingRegion / finishComposingText / deleteSurroundingText(InCodePoints)
        assert!(two(ptr, "nativeRegion(JII)Z", 2, 4));
        assert_eq!(updates()[0].0, vec![wire::SELECTION, 1, 3, 2, 4]);
        assert!(finish(ptr));
        assert_eq!(updates()[0].0, vec![wire::SELECTION, 1, 3, -1, -1]);
        assert!(two(ptr, "nativeSelect(JII)Z", 4, 4));
        assert!(delete(ptr, 1, 0, true));
        assert_eq!((r.text().as_str(), r.sel()), ("ab你", (3, 3)));
        assert!(delete(ptr, 0, 0, false));
        assert_eq!(extracted(ptr, 0), Some(("ab你".to_string(), vec![0, 3, 3, model::EXTRACTED_SINGLE_LINE])));
        updates();

        // requestCursorUpdates: IMMEDIATE sends the anchor (with the composing text) now, MONITOR on later moves
        assert!(compose(ptr, "de", 1, false));
        r.layout();
        updates();
        assert!(one(ptr, "nativeCursorUpdates(JI)Z", model::CURSOR_UPDATE_IMMEDIATE | model::CURSOR_UPDATE_MONITOR));
        let u = updates();
        assert_eq!(u.len(), 1);
        assert_eq!((u[0].0[wire::OPS], u[0].2.as_deref()), (wire::ANCHOR, Some("de")));
        assert_eq!(u[0].1[wire::BOUNDS_COUNT], 2.0);
        assert!(compose(ptr, "def", 1, false));
        assert_eq!(updates()[0].0[wire::OPS], wire::SELECTION | wire::ANCHOR);
        assert!(compose(ptr, "def", 1, true));
        updates();

        // performContextMenuAction: selectAll, copy into the edit platform's clipboard
        assert!(one(ptr, "nativeCommand(JI)Z", 3));
        assert_eq!(r.sel(), (0, 6));
        assert!(!one(ptr, "nativeCommand(JI)Z", 99));
        updates();

        // performEditorAction: Enter through the key router into the host's input queue (TS commits the field)
        drain_inputs();
        assert!(one(ptr, "nativeAction(JI)Z", io::ACTION_DONE));
        let (barriers, keys): (Vec<_>, Vec<_>) = drain_inputs().into_iter().partition(|i| i.kind == crate::keys::IN_BARRIER);
        let keys: Vec<(u32, u64)> = keys.into_iter().map(|i| (i.kind, i.id)).collect();
        assert_eq!(keys, vec![(IN_KEYDOWN, K_ENTER as u64), (IN_KEYUP, K_ENTER as u64)]);
        // TS has handled Enter: later keys go on.
        let done = barriers.last().unwrap().a as u64;
        crate::text_edit::answer(done);

        // hardware keys and sendKeyEvent: the same route — 'x' (keyCode 52) edits the session as a platform key
        assert!(two(ptr, "nativeSelect(JII)Z", 6, 6));
        assert_eq!(super::key(ptr, 0, 52, 'x' as i32, 0), Some(true));
        assert_eq!(super::key(ptr, 1, 52, 'x' as i32, 0), Some(true));
        assert_eq!(r.text(), "ab你def x".replace(' ', ""));
        let k = drain_inputs();
        assert_eq!((k[0].kind, k[0].id, k[0].seq & crate::edit_route::KEY_PLATFORM), (IN_KEYDOWN, 'x' as u64, crate::edit_route::KEY_PLATFORM));
        assert_eq!(super::key(ptr, 0, 0, 0, 0), Some(false), "an unmapped key");

        // the IME marked the word for its suggestions: a hardware key types after it, it does not replace it (NEW-2)
        assert!(two(ptr, "nativeRegion(JII)Z", 3, 7));
        assert_eq!(super::key(ptr, 0, 59, 0, 1), Some(true));
        assert_eq!(model::composing(&*r), Some((3, 7)), "Shift alone leaves the composition");
        assert_eq!(super::key(ptr, 0, 53, 'Y' as i32, 1), Some(true));
        assert_eq!((r.text().as_str(), r.sel(), model::composing(&*r)), ("ab你defxY", (8, 8), None));
        assert!(two(ptr, "nativeRegion(JII)Z", 3, 8));
        assert_eq!(super::key(ptr, 0, 67, 0, 0), Some(true));
        assert_eq!(r.text(), "ab你defx", "Backspace deletes one character of the word");
        drain_inputs();
        updates();

        // a change from elsewhere (a tap moved the caret on T1's side): the next frame tells the IME
        r.write(|t| {
            let sid = t.surface.active;
            t.platform.with(sid, |c| c.set_selection(1, 1, lapis_edit::Affinity::Downstream, lapis_edit::op::Origin::Pointer));
        });
        frame_on_t0(&ime);
        crate::android::jni::test_main::pump();
        assert_eq!(updates().iter().map(|u| u.0.clone()).collect::<Vec<_>>(), vec![vec![wire::SELECTION | wire::ANCHOR, 1, 1, -1, -1]]);
        // T1 ended a composition (discardMarkedText through the edit platform): the IME restarts
        text_edit::discard_marked_text();
        crate::android::jni::test_main::pump();
        assert_eq!(ops(), vec![wire::RESTART | wire::SELECTION | wire::ANCHOR]);

        // T1 explicitly requests soft-keyboard show on an already-focused field (e.g. tap after Back hid the keyboard)
        text_edit::request_show();
        crate::android::jni::test_main::pump();
        assert_eq!(ops(), vec![wire::SHOW]);

        // the session goes away (blur): hide and restart
        let sid = r.read(|t| t.surface.active);
        r.write(|t| t.deactivate(sid));
        assert!(!editor(ptr, 0));
        frame_on_t0(&ime);
        crate::android::jni::test_main::pump();
        assert_eq!(ops(), vec![wire::HIDE | wire::RESTART]);
        assert!(!compose(ptr, "z", 1, true), "no session: the IC edits nothing");

        // the window closes: the edit platform is gone, the natives answer nothing
        r.write(|t| t.activate(sid));
        frame_on_t0(&ime);
        crate::android::jni::test_main::pump();
        assert_eq!(ops(), vec![wire::RESTART | wire::SHOW | wire::SELECTION | wire::ANCHOR], "focus back: the keyboard comes back (and the monitor still runs)");
        std::thread::spawn(move || {
            let s = ime.session().clone();
            session::with(&s, || Ime::detach(&ime));
            fake::detach_current();
        })
        .join()
        .unwrap();
        crate::android::jni::test_main::pump();
        assert_eq!(ops(), vec![wire::HIDE | wire::RESTART]);
        assert!(!text_edit::has_platform());
        assert!(!editor(ptr, 0));
        assert_eq!(super::key(ptr, 0, 52, 'x' as i32, 0), None, "keys go back to the plain path");
        release(ptr);
    });
    assert_eq!(fake::with(|f| f.frames), 0, "every local frame popped");
    unload_fake();
}

#[test]
fn a_commit_waits_for_the_backspace_after_an_editor_action() {
    hearing_app("a", |r, ptr| {
        r.write(|t| t.surface.ts_keydown = false);
        assert!(one(ptr, "nativeAction(JI)Z", io::ACTION_DONE));
        let token = drain_inputs().into_iter().rfind(|i| i.kind == crate::keys::IN_BARRIER).unwrap().a as u64;
        assert_eq!(super::key(ptr, 0, 67, 0, 0), Some(true));
        assert!(compose(ptr, "b", 1, true));
        assert_eq!(r.text(), "a");
        text_edit::answer(token);
        assert_eq!(r.text(), "b");
    });
}

#[test]
fn ic_edits_that_waited_leave_another_field_alone_and_the_input_method_hears_of_them() {
    let _g = fake::lock();
    start_fake();
    let r = Real::new("old text", &[], false);
    in_session(&r, |session| {
        let ime = Ime::attach(session.clone());
        let mut binding = super::Binding::default();
        binding.open(&ime);
        let ptr = attach(&mut binding);
        frame_on_t0(&ime);
        crate::android::jni::test_main::pump();
        updates();
        // An Enter that TS has not handled yet.
        let busy = || {
            drain_inputs();
            assert!(one(ptr, "nativeAction(JI)Z", io::ACTION_DONE));
            drain_inputs().into_iter().rfind(|i| i.kind == crate::keys::IN_BARRIER).unwrap().a as u64
        };
        let edits = || {
            assert!(two(ptr, "nativeSelect(JII)Z", 1, 3));
            assert!(delete(ptr, 1, 1, false));
            assert!(one(ptr, "nativeCommand(JI)Z", 3), "select all");
            assert!(two(ptr, "nativeRegion(JII)Z", 0, 2));
            assert!(finish(ptr));
        };

        // The field stays: everything is done in it, and only then does the input method hear of it.
        let token = busy();
        assert!(two(ptr, "nativeSelect(JII)Z", 3, 3));
        assert!(delete(ptr, 3, 1, false));
        assert!(compose(ptr, "ni", 1, false));
        assert_eq!(r.text(), "old text");
        crate::android::jni::test_main::pump();
        assert!(updates().is_empty(), "nothing happened yet");
        text_edit::answer(token);
        assert_eq!((r.text().as_str(), r.sel(), model::composing(&*r)), ("nitext", (2, 2), Some((0, 2))));
        assert_eq!(crate::android::jni::test_main::pump(), 1);
        assert_eq!(updates().iter().map(|u| u.0.clone()).collect::<Vec<_>>(), vec![vec![wire::SELECTION, 2, 2, 0, 2]]);
        assert!(finish(ptr));
        updates();
        // Also when only the caret moves.
        let token = busy();
        assert!(two(ptr, "nativeSelect(JII)Z", 4, 4));
        text_edit::answer(token);
        crate::android::jni::test_main::pump();
        assert_eq!(updates().iter().map(|u| u.0.clone()).collect::<Vec<_>>(), vec![vec![wire::SELECTION, 4, 4, -1, -1]]);

        // Another field takes the focus: offsets and deletions were meant for the first one, text goes along.
        let first = r.read(|t| t.surface.active);
        let token = busy();
        edits();
        assert!(compose(ptr, "z", 1, true));
        r.write(|t| {
            let mut core = lapis_edit::EditCore::new(lapis_edit::FieldConfig::default());
            core.set_value(&utf16("other"));
            let sid = t.platform.open(core);
            t.activate(sid);
        });
        text_edit::answer(token);
        assert_eq!((r.text().as_str(), r.sel(), model::composing(&*r)), ("otherz", (6, 6), None));
        r.write(|t| t.activate(first));
        assert_eq!(r.text(), "nitext");
        std::thread::spawn(move || {
            let s = ime.session().clone();
            session::with(&s, || Ime::detach(&ime));
            fake::detach_current();
        })
        .join()
        .unwrap();
        crate::android::jni::test_main::pump();
        release(ptr);
    });
    unload_fake();
}

/// A field whose app listens to keys, with the input method attached.
fn hearing_app(text: &str, f: impl FnOnce(&std::sync::Arc<Real>, i64)) {
    let _g = fake::lock();
    start_fake();
    let r = Real::new(text, &[], false);
    in_session(&r, |session| {
        let ime = Ime::attach(session.clone());
        let mut binding = super::Binding::default();
        binding.open(&ime);
        let ptr = attach(&mut binding);
        frame_on_t0(&ime);
        crate::android::jni::test_main::pump();
        updates();
        r.write(|t| t.surface.ts_keydown = true);
        drain_inputs();
        f(&r, ptr);
        std::thread::spawn(move || {
            let s = ime.session().clone();
            session::with(&s, || Ime::detach(&ime));
            fake::detach_current();
        })
        .join()
        .unwrap();
        crate::android::jni::test_main::pump();
        release(ptr);
    });
    unload_fake();
}
/// The hardware key goes to the app, which has not answered it yet: the token of its question.
fn ask(ptr: i64, code: i32, unicode: i32, meta: i32) -> u64 {
    assert_eq!(super::key(ptr, 0, code, unicode, meta), Some(true));
    super::key(ptr, 1, code, unicode, meta);
    let asked = drain_inputs().into_iter().find(|i| i.kind == IN_KEYDOWN).unwrap();
    assert_eq!(asked.seq & (crate::edit_route::KEY_ASK | crate::edit_route::KEY_COMPOSING), crate::edit_route::KEY_ASK);
    asked.a as u64
}
/// The app does not want the key: it goes on to the text. What the app gets to see of that.
fn unhandled(r: &Real, token: u64) -> Vec<crate::input::Input> {
    r.write(|t| t.surface.replies.push_back((token, false)));
    text_edit::wake_key_replies();
    let inputs = drain_inputs();
    // The app has handled everything it was sent: the barrier of the question is the token after it.
    text_edit::answer(inputs.iter().rfind(|i| i.kind == crate::keys::IN_BARRIER).map_or(token + 1, |i| i.a as u64));
    inputs
}
/// What LatinIME does after each change: it marks the word that ends at the caret.
fn mark_word(r: &Real, ptr: i64) {
    let (t, end) = (utf16(&r.text()), r.sel().1 as usize);
    let start = t[..end].iter().rposition(|&u| !char::from_u32(u as u32).is_some_and(char::is_alphanumeric)).map_or(0, |i| i + 1);
    two(ptr, "nativeRegion(JII)Z", start as i32, end as i32);
}

#[test]
fn a_word_marked_while_the_app_thinks_about_a_key_is_kept() {
    const LINE: &str = "example-link://pair?host=box.example.net:8443&code=493817 混合ab文字cd";
    hearing_app("", |r, ptr| {
        for c in LINE.chars() {
            let token = ask(ptr, 0, c as i32, 0);
            mark_word(r, ptr);
            unhandled(r, token);
        }
        assert_eq!(r.text(), LINE);
        // The app is slow: several keys wait for it, the word is marked again before each answer.
        r.write(|t| t.set_selected_range(0, u32::MAX));
        let mut tokens = std::collections::VecDeque::new();
        for (n, c) in LINE.chars().enumerate() {
            tokens.push_back(ask(ptr, 0, c as i32, 0));
            if n % 5 == 4 {
                while let Some(token) = tokens.pop_front() {
                    unhandled(r, token);
                    mark_word(r, ptr);
                }
            }
        }
        for token in tokens { unhandled(r, token); }
        assert_eq!(r.text(), LINE);
    });
}

#[test]
fn every_key_acts_after_a_word_that_was_marked_late() {
    hearing_app("hello word", |r, ptr| {
        let late = |code: i32, unicode: i32, meta: i32| {
            let token = ask(ptr, code, unicode, meta);
            let len = r.text().len() as u32;
            r.write(|t| t.mark_existing(6, len));
            assert!(r.has_marked_text());
            unhandled(r, token);
            assert!(!r.has_marked_text(), "keyCode {code} ends the composition");
        };
        late(67, 0, 0); // Backspace: one character
        assert_eq!((r.text().as_str(), r.sel()), ("hello wor", (9, 9)));
        late(21, 0, 0); // Left: from the caret
        assert_eq!((r.text().as_str(), r.sel()), ("hello wor", (8, 8)));
        late(0, 'x' as i32, 0); // in the middle of the word
        assert_eq!((r.text().as_str(), r.sel()), ("hello woxr", (9, 9)));
        late(21, 0, 1); // Shift+Left
        assert_eq!(r.sel(), (8, 9));
        late(0, 'y' as i32, 0); // a real selection is replaced, the rest of the marked word is not
        assert_eq!((r.text().as_str(), r.sel()), ("hello woyr", (9, 9)));
        late(29, 'a' as i32, 0x1000); // Ctrl+A
        assert_eq!((r.text().as_str(), r.sel()), ("hello woyr", (0, 10)));
        assert!(two(ptr, "nativeSelect(JII)Z", 10, 10));
        // Enter ends no composition in a field of one line: the app gets its default action.
        let token = ask(ptr, 66, 0, 0);
        assert!(!r.has_marked_text());
        r.write(|t| t.mark_existing(6, 10));
        let inputs = unhandled(r, token);
        assert_eq!(r.text(), "hello woyr");
        assert!(inputs.iter().any(|i| i.kind == IN_KEYDOWN && i.id == K_ENTER as u64 && i.seq & crate::edit_route::KEY_DEFAULT_ONLY != 0));
        // The input method's own edits still take the word it marked: a correction, a suggestion.
        mark_word(r, ptr);
        assert!(compose(ptr, "world", 1, true));
        assert_eq!((r.text().as_str(), r.sel()), ("hello world", (11, 11)));
        assert!(compose(ptr, "s", 1, false));
        assert!(compose(ptr, "sh", 1, false));
        assert_eq!(r.text(), "hello worldsh");
        // A hardware key while the soft keyboard composes: the letters stay.
        let token = ask(ptr, 0, 'i' as i32, 0);
        unhandled(r, token);
        assert_eq!((r.text().as_str(), model::composing(&**r)), ("hello worldshi", None));
        // The arrow ends the composition and moves from its caret; the next letter goes there.
        assert!(compose(ptr, "ni", 1, false));
        for (code, unicode) in [(21, 0), (0, 'x' as i32)] {
            let token = ask(ptr, code, unicode, 0);
            unhandled(r, token);
        }
        assert_eq!((r.text().as_str(), r.sel()), ("hello worldshinxi", (16, 16)));
    });
}

/// Sogou, Baidu and Xiaomi send DEL instead of deleteSurroundingText (Flutter #121115).
#[test]
fn an_input_method_deletes_with_keys() {
    hearing_app("", |r, ptr| {
        assert!(compose(ptr, "abc", 1, true));
        let press = |code: i32| { let token = ask(ptr, code, 0, 0); unhandled(r, token); };
        press(67); // DEL
        press(67);
        assert_eq!((r.text().as_str(), r.sel()), ("a", (1, 1)));
        press(21); // DPAD_LEFT
        press(112); // FORWARD_DEL
        assert_eq!((r.text().as_str(), r.sel()), ("", (0, 0)));
    });
}

#[test]
fn the_input_method_and_a_key_agree_on_the_word_being_composed() {
    hearing_app("", |r, ptr| {
        // The app keeps the key (Enter sends): its new text does not wait for the word, and the input method starts over.
        assert!(compose(ptr, "hel", 1, false));
        crate::android::jni::test_main::pump();
        updates();
        let token = ask(ptr, 66, 0, 0);
        crate::android::jni::test_main::pump();
        assert!(ops().iter().all(|o| o & wire::RESTART == 0), "the key may still move the caret");
        r.write(|t| t.surface.replies.push_back((token, true)));
        text_edit::answer(token + 1);
        assert_eq!((r.text().as_str(), model::composing(&**r)), ("hel", None));
        crate::android::jni::test_main::pump();
        assert_eq!(ops(), vec![wire::RESTART | wire::SELECTION]);
        assert!(compose(ptr, "lo", 1, false));
        crate::android::jni::test_main::pump();
        updates();
        // The key types: the moved caret tells the input method.
        let token = ask(ptr, 0, '!' as i32, 0);
        unhandled(r, token);
        crate::android::jni::test_main::pump();
        assert_eq!(ops(), vec![wire::SELECTION]);
        // The key ends the composition and the caret stays (Ctrl+C, asked or not): it has to start over.
        for asks in [true, false] {
            r.write(|t| t.surface.ts_keydown = asks);
            assert!(compose(ptr, "wor", 1, false));
            crate::android::jni::test_main::pump();
            updates();
            if asks {
                let token = ask(ptr, 31, 'c' as i32, 0x1000);
                unhandled(r, token);
            } else {
                assert_eq!(super::key(ptr, 0, 31, 'c' as i32, 0x1000), Some(true));
                drain_inputs();
            }
            assert_eq!(model::composing(&**r), None);
            crate::android::jni::test_main::pump();
            assert_eq!(ops(), vec![wire::RESTART | wire::SELECTION]);
            // What it finishes itself it knows.
            assert!(compose(ptr, "ld", 1, false));
            updates();
            assert!(finish(ptr));
            crate::android::jni::test_main::pump();
            assert_eq!(ops(), vec![wire::SELECTION]);
        }
        assert_eq!(r.text(), "hello!worldworld");
    });
}

#[test]
fn an_edit_of_the_input_method_asks_an_idle_window_for_a_frame() {
    hearing_app("", |_, ptr| {
        let asked = || session::current().take_frame_request();
        asked();
        assert!(!asked());
        assert!(compose(ptr, "hel", 1, false));
        assert!(asked(), "nothing else brings the text to TS");
        assert!(finish(ptr));
        assert!(asked());
    });
}

#[test]
fn an_arrow_during_a_composition_waits_until_the_word_is_in_the_document() {
    hearing_app("", |r, ptr| {
        let leaf = lapis_edit::rich::Leaf { id: 1, block: 1, text: Some(vec![]), line_break: false };
        let sid = r.write(|t| t.open_surface(vec![leaf], Default::default()).unwrap());
        r.write(|t| {
            t.activate(sid);
            t.editable(sid).unwrap().0.rules.ssot = true;
        });
        assert!(compose(ptr, "ni", 1, false));
        r.layout();
        drain_inputs();
        assert_eq!(super::key(ptr, 0, 21, 0, 0), Some(true));
        assert_eq!(super::key(ptr, 0, 0, 'x' as i32, 0), Some(true));
        assert_eq!((r.text().as_str(), r.sel(), r.has_marked_text()), ("ni", (2, 2), false), "Left waits");
        let sent = drain_inputs();
        assert!(sent.iter().all(|i| i.kind != IN_KEYDOWN), "and so does the letter");
        r.write(|t| { let (s, c) = t.editable(sid).unwrap(); s.poll(c) });
        text_edit::answer(sent.iter().rfind(|i| i.kind == crate::keys::IN_BARRIER).unwrap().a as u64);
        assert_eq!(r.sel(), (1, 1), "Left");
        let typed = r.write(|t| { let (s, c) = t.editable(sid).unwrap(); s.poll(c) }).unwrap().intents;
        assert!(matches!(typed.last(), Some((_, lapis_edit::rich::Intent::BeforeInput { input_type: "insertText", data: Some(d), range: Some([a, _]) })) if d == "x" && a.offset == 1), "{typed:?}");
    });
}

#[test]
fn an_arrow_waits_for_the_letter_before_it_also_when_a_word_is_marked() {
    use lapis_edit::rich::{Leaf, Point, SurfaceSelection};
    let leaf = |t: &str| Leaf { id: 1, block: 1, text: Some(utf16(t)), line_break: false };
    let at = |offset| SurfaceSelection::Text { anchor: Point { leaf: 1, offset }, head: Point { leaf: 1, offset } };
    hearing_app("", |r, ptr| {
        let sid = r.write(|t| t.open_surface(vec![leaf("ab")], Default::default()).unwrap());
        r.write(|t| {
            t.activate(sid);
            let (s, c) = t.editable(sid).unwrap();
            s.rules.ssot = true;
            s.select(c, 0, at(2))
        });
        r.layout();
        drain_inputs();
        assert_eq!(super::key(ptr, 0, 0, 'c' as i32, 0), Some(true));
        assert!(two(ptr, "nativeRegion(JII)Z", 0, 2), "the input method marks the word before the letter is in the document");
        assert_eq!(super::key(ptr, 0, 21, 0, 0), Some(true));
        assert_eq!(super::key(ptr, 0, 0, 'x' as i32, 0), Some(true));
        assert_eq!((r.text().as_str(), r.sel()), ("ab", (2, 2)), "Left waits for the letter");
        let sent = drain_inputs();
        r.write(|t| {
            let (s, c) = t.editable(sid).unwrap();
            let b = s.poll(c).unwrap();
            assert_eq!(b.intents.len(), 1, "and so does the letter after it: {:?}", b.intents);
            assert!(s.commit(c, b.rev, vec![leaf("abc")]));
            assert!(s.select(c, b.rev, at(3)));
        });
        r.layout();
        // The app answers everything it is sent.
        let mut sent = sent;
        while let Some(token) = sent.iter().rfind(|i| i.kind == crate::keys::IN_BARRIER).map(|i| i.a as u64) {
            text_edit::answer(token);
            sent = drain_inputs();
        }
        assert_eq!((r.text().as_str(), r.sel(), r.has_marked_text()), ("abc", (2, 2), false), "Left");
        let typed = r.write(|t| { let (s, c) = t.editable(sid).unwrap(); s.poll(c) }).unwrap().intents;
        assert!(matches!(typed.last(), Some((_, lapis_edit::rich::Intent::BeforeInput { input_type: "insertText", data: Some(d), range: Some([a, _]) })) if d == "x" && a.offset == 2), "{typed:?}");
    });
}

#[test]
fn another_field_hears_nothing_of_the_word_a_key_ended_in_the_last_one() {
    hearing_app("", |r, ptr| {
        assert!(compose(ptr, "hel", 1, false));
        let token = ask(ptr, 66, 0, 0);
        // The app goes on to the next field before it answers.
        r.write(|t| {
            let sid = t.platform.open(lapis_edit::core::EditCore::default());
            t.activate(sid);
            t.set_traits(sid, Traits::from_attrs(&[], false));
        });
        text_edit::invalidate_character_coordinates();
        crate::android::jni::test_main::pump();
        assert!(ops().iter().any(|o| o & wire::RESTART != 0), "its own connection");
        r.write(|t| t.surface.replies.push_back((token, true)));
        text_edit::answer(token + 1);
        crate::android::jni::test_main::pump();
        assert_eq!(ops(), Vec::<i32>::new(), "and no second one");
    });
}

#[test]
fn a_word_marked_from_another_thread_never_gets_between_a_key_and_its_text() {
    hearing_app("", |r, ptr| {
        let (stop, session) = (std::sync::atomic::AtomicBool::new(false), session::current());
        let typed: String = (b'a'..=b'z').cycle().take(3000).map(char::from).collect();
        std::thread::scope(|s| {
            s.spawn(|| session::with(&session, || while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                let end = r.sel().1;
                r.write(|t| t.mark_existing(end.saturating_sub(8), end));
            }));
            for c in typed.chars() {
                let k = crate::edit_route::Key::plain(c as u32, 0);
                crate::edit_route::interpret(&**r, &k, true);
            }
            stop.store(true, std::sync::atomic::Ordering::Relaxed);
        });
        assert_eq!(r.text(), typed);
        let _ = ptr;
    });
}

#[test]
fn install_without_the_firmware_class_registers_nothing() {
    let _g = fake::lock();
    fake::start(|_| {});
    let env = unsafe { Env::from_raw(fake::env_ptr()) };
    assert!(!fake::as_java_thread(|| install(env)));
    assert!(!fake::as_java_thread(|| Env::exception_check(env)), "the NoClassDefFoundError is cleared");
}

// ───────── the firmware class stays in step (javac cannot check it here: no android.jar) ─────────

const JAVA: &str = include_str!("../../../android/lith/lapis/LapisInput.java");

/// `NAME = 12` / `NAME = -1` declarations of the Java file.
fn java_constants() -> std::collections::HashMap<String, i64> {
    let mut out = std::collections::HashMap::new();
    for part in JAVA.split([',', ';', '\n']) {
        let Some((name, value)) = part.split_once('=') else { continue };
        let name = name.split_whitespace().last().unwrap_or_default().to_owned();
        if let (Ok(v), true) = (value.trim().parse::<i64>(), !name.is_empty() && name.chars().all(|c| c.is_ascii_uppercase() || c == '_')) {
            out.insert(name, v);
        }
    }
    out
}

#[test]
fn firmware_constants_match_the_mapping() {
    let c = java_constants();
    let want: &[(&str, i64)] = &[
        ("INPUT_TYPE", wire::INPUT_TYPE as i64), ("IME_OPTIONS", wire::IME_OPTIONS as i64), ("SEL_START", wire::SEL_START as i64),
        ("SEL_END", wire::SEL_END as i64), ("EDITOR_LEN", wire::EDITOR_LEN as i64),
        ("OPS", wire::OPS as i64), ("STATE_SEL_START", wire::STATE_SEL_START as i64), ("STATE_SEL_END", wire::STATE_SEL_END as i64),
        ("COMP_START", wire::COMP_START as i64), ("COMP_END", wire::COMP_END as i64),
        ("HIDE", wire::HIDE as i64), ("RESTART", wire::RESTART as i64), ("SHOW", wire::SHOW as i64), ("SELECTION", wire::SELECTION as i64), ("ANCHOR", wire::ANCHOR as i64),
        ("MARKER_X", wire::MARKER_X as i64), ("MARKER_TOP", wire::MARKER_TOP as i64), ("MARKER_BASELINE", wire::MARKER_BASELINE as i64),
        ("MARKER_BOTTOM", wire::MARKER_BOTTOM as i64), ("MARKER_FLAGS", wire::MARKER_FLAGS as i64), ("BOUNDS_COUNT", wire::BOUNDS_COUNT as i64), ("BOUNDS", wire::BOUNDS as i64),
        ("X_START", wire::X_START as i64), ("X_SEL_START", wire::X_SEL_START as i64), ("X_SEL_END", wire::X_SEL_END as i64), ("X_FLAGS", wire::X_FLAGS as i64),
        ("EXTRACTED_LEN", wire::EXTRACTED_LEN as i64),
        ("BEFORE", wire::BEFORE as i64), ("AFTER", wire::AFTER as i64), ("SELECTED", wire::SELECTED as i64),
        ("BATCH_BEGIN", wire::BATCH_BEGIN as i64), ("BATCH_END", wire::BATCH_END as i64),
    ];
    for (name, v) in want {
        assert_eq!(c.get(*name), Some(v), "LapisInput.java {name}");
    }
    // nativeCommand's ops index text_edit::COMMANDS
    for (name, sel) in [("COPY", "copy:"), ("CUT", "cut:"), ("PASTE", "paste:"), ("SELECT_ALL", "selectAll:"), ("UNDO", "undo:"), ("REDO", "redo:")] {
        assert_eq!(c.get(name).map(|&k| text_edit::COMMANDS[k as usize]), text_edit::EditIntent::from_selector(sel), "LapisInput.java {name}");
    }
    assert_eq!(text_edit::COMMANDS.len() as i32, wire::COMMAND_COUNT);
    assert_eq!(NOT_FOUND, i64::MAX as u64);
}

#[test]
fn firmware_natives_match_the_registered_table() {
    crate::android::check_natives(JAVA, &super::natives::table());
    assert!(JAVA.contains("static void update(View owner, int[] s, float[] a, String composing)"), "the upcall's descriptor is (Landroid/view/View;[I[FLjava/lang/String;)V");
    // sendKeyEvent goes the way of the hardware keys
    assert!(JAVA.contains("LapisNative.key(handle(), e)"));
}

#[test]
fn view_handles_isolate_two_windows_and_reject_retired_connections() {
    let _g = fake::lock();
    start_fake();
    // Warm the bridge's process-lifetime Looper, Handler and class refs
    // before measuring exactly what the two surfaces retain and release.
    assert!(crate::android::jni::on_main(Box::new(|_| {})));
    assert_eq!(crate::android::jni::test_main::pump(), 1);
    let baseline = fake::with(|f| f.global_count());
    let a = Real::new("", &[], false);
    let b = Real::new("", &[("type", "password")], false);
    let mut first = super::Binding::default();
    let mut second = super::Binding::default();
    let pa = attach(&mut first);
    assert_eq!(fake::with(|f| f.global_count()), baseline + 1);
    assert!(!editor(pa, 0));
    let ia = in_session(&a, |s| Ime::attach(s.clone()));
    let ib = in_session(&b, |s| Ime::attach(s.clone()));
    first.open(&ia);
    second.open(&ib);
    let pb = attach(&mut second);
    assert_eq!(fake::with(|f| f.global_count()), baseline + 2);
    assert!(compose(pa, "nihao", 1, false));
    assert!(compose(pb, "secret", 1, true));
    assert_eq!(a.marked_range(), (0, 5));
    assert_eq!(b.text(), "secret");
    assert!(!b.has_marked_text());
    let next = attach(&mut first);
    assert!(!compose(pa, "stale", 1, true));
    release(pa);
    assert!(compose(next, "你好", 1, true));
    Ime::detach(&ia);
    assert!(!editor(next, 0));
    assert!(editor(pb, 0));
    assert_eq!(a.text(), "你好");
    assert_eq!(b.text(), "secret");
    Ime::detach(&ib);
    release(next);
    release(pb);
    crate::android::jni::test_main::pump();
    assert_eq!(fake::with(|f| f.global_count()), baseline);
    unload_fake();
}

#[test]
fn virtual_login_form_fills_siblings_without_exposing_passwords() {
    use crate::android::a11y::{Adapter, Owner};
    use accesskit::{Action, ActionData, ActionRequest, Node, NodeId, Rect, Role, TreeId, TreeInfo, TreeUpdate};
    use std::sync::Arc;

    #[derive(Default)]
    struct Form(Mutex<Vec<ActionRequest>>);
    impl Owner for Form {
        fn activate(&self) {}
        fn action(&self, r: ActionRequest) { self.0.lock().push(r); }
        fn drain(&self) {}
    }
    let _g = fake::lock();
    start_fake();
    let real = Real::new("alice", &[("autoComplete", "username")], false);
    let i = in_session(&real, |s| Ime::attach(s.clone()));
    let mut binding = super::Binding::default();
    binding.open(&i);
    let ptr = attach(&mut binding);
    let owner = Arc::new(Form::default());
    let adapter = Adapter::attach(owner.clone(), &i.session);
    let mut root = Node::new(Role::Window);
    root.set_bounds(Rect::new(0., 0., 120., 120.));
    let ids = [NodeId(2), NodeId((1 << 32) + 2)];
    root.set_children(ids.to_vec());
    let input = |role, y, value: &str| {
        let mut node = Node::new(role);
        node.add_action(Action::SetValue);
        node.set_bounds(Rect::new(10., y, 110., y + 20.));
        node.set_value(value);
        node
    };
    adapter.apply(TreeUpdate {
        nodes: vec![(NodeId(1), root), (ids[0], input(Role::TextInput, 10., "alice")),
                    (ids[1], input(Role::PasswordInput, 50., "secret"))],
        tree: Some(TreeInfo::new(NodeId(1))), tree_id: TreeId::ROOT, focus: ids[0],
    });
    let fields = adapter.model().fields(real.traits());
    *i.session.edit.field_table.lock() = fields;

    // Same calling convention as the other registered firmware methods above.
    let list: extern "system" fn(*mut JNIEnv, jclass, i64) -> jintArray = unsafe { std::mem::transmute(native("nativeFields(J)[I")) };
    let describe: extern "system" fn(*mut JNIEnv, jclass, i64, i32, jobjectArray) -> jintArray =
        unsafe { std::mem::transmute(native("nativeDescribe(JI[Ljava/lang/String;)[I")) };
    let fill: extern "system" fn(*mut JNIEnv, jclass, i64, i32, jstring) -> jboolean =
        unsafe { std::mem::transmute(native("nativeFill(JILjava/lang/String;)Z")) };
    fake::as_java_thread(|| {
        let (env, class) = (fake::env_ptr(), class_obj());
        let children = read_ints(list(env, class, ptr) as Ref);
        assert_eq!(children.len(), 2);
        assert_ne!(children[0], children[1]);
        for (n, id) in children.into_iter().enumerate() {
            let strings = fake::with(|f| f.alloc(Obj::Objs("java/lang/String".into(), vec![0; 2])));
            let row = read_ints(describe(env, class, ptr, id, strings as jobjectArray) as Ref);
            assert_eq!(row[6], i32::from(n == 0));
            fake::with(|f| {
                let Obj::Objs(_, items) = f.obj(strings) else { panic!("missing strings") };
                if n == 0 { assert_eq!(f.string_of(items[0]), "alice"); }
                else { assert_eq!(items[0], 0); }
            });
            assert!(fill(env, class, ptr, id, jstr(["bob", "new😀"][n])));
        }
        assert!(!fill(env, class, 0, 1, jstr("stale")));
    });
    let actions = owner.0.lock();
    assert_eq!(actions.len(), 2);
    for (n, request) in actions.iter().enumerate() {
        assert_eq!((request.target_node, request.action), (ids[n], Action::SetValue));
        assert!(matches!(&request.data, Some(ActionData::Value(s)) if &**s == ["bob", "new😀"][n]));
    }
    drop(actions);
    Adapter::detach(&adapter);
    Ime::detach(&i);
    release(ptr);
    crate::android::jni::test_main::pump();
    unload_fake();
}

/// LH-25: a keyboard that deletes the selection does so with empty text.
#[test]
fn empty_text_deletes_the_selection() {
    for commit in [true, false] {
        let r = Real::new("abc", &[], false);
        in_session(&r, |_| {
            let empty = || if commit { model::commit_text(&*r, &[], 1) } else { model::set_composing_text(&*r, &[], 1) };
            assert!(model::set_selection(&*r, 1, 2));
            r.events();
            assert!(empty());
            assert_eq!((r.text().as_str(), r.sel(), model::composing(&*r)), ("ac", (1, 1), None));
            let ev = r.events();
            assert_eq!(ev.iter().filter(|e| e.starts_with("input ")).count(), 1, "{ev:?}");
            // Nothing selected: nothing happens.
            assert!(empty());
            assert_eq!((r.text().as_str(), r.sel()), ("ac", (1, 1)));
            assert!(r.events().iter().all(|e| !e.starts_with("input ")));
            // A composition goes, and not what was selected before it.
            assert!(model::set_composing_text(&*r, &utf16("x"), 1));
            assert!(empty());
            assert_eq!((r.text().as_str(), model::composing(&*r)), ("ac", None));
        });
    }
}

/// The same in a document: its editor hears of the deletion once, and of nothing when nothing is selected.
#[test]
fn empty_text_in_a_document_tells_its_editor_of_the_selection_only() {
    for commit in [true, false] {
        let r = Real::document("abc");
        in_session(&r, |_| {
            let empty = || if commit { model::commit_text(&*r, &[], 1) } else { model::set_composing_text(&*r, &[], 1) };
            assert!(model::set_selection(&*r, 1, 1));
            assert!(empty());
            let none = r.intents();
            assert!(none.is_empty(), "{none:?}");
            assert!(model::set_selection(&*r, 1, 2));
            assert!(empty());
            let all = r.intents();
            let [Intent::BeforeInput { input_type: "insertText", data: Some(text), range: Some([a, b]) }] = all.as_slice() else {
                panic!("{all:?}")
            };
            assert_eq!((text.as_str(), a.offset, b.offset), ("", 1, 2));
        });
    }
}

/// A preedit over two paragraphs is no edit until the word is there. `setComposingText("")` takes the selection away, as in
/// Android's own fields.
#[test]
fn composing_over_paragraphs_is_one_edit() {
    let r = Real::paragraphs(&["abc", "def"]);
    in_session(&r, |_| {
        assert!(model::set_selection(&*r, 1, 5));
        assert!(model::set_composing_text(&*r, &utf16("n"), 1));
        assert!(model::set_composing_text(&*r, &utf16("ni"), 1));
        assert_eq!((r.text().as_str(), r.sel(), model::composing(&*r)), ("ani\nef", (3, 3), Some((1, 3))));
        assert!(r.intents().is_empty());
        assert!(model::commit_text(&*r, &utf16("你"), 1));
        assert_eq!((r.text().as_str(), r.sel(), model::composing(&*r)), ("a你\nef", (2, 2), None));
        assert!(r.intents().is_empty());
        // Finishing keeps what is shown, and the caret.
        let r = Real::paragraphs(&["abc", "def"]);
        assert!(model::set_selection(&*r, 1, 5));
        assert!(model::set_composing_text(&*r, &utf16("ni"), 0));
        assert!(model::finish_composing(&*r));
        assert_eq!((r.text().as_str(), r.sel(), model::composing(&*r)), ("ani\nef", (1, 1), None));
    });
}

#[test]
fn return_on_a_soft_keyboard_breaks_the_line_of_a_multiline_field() {
    let area = Real::new("ab", &[], true);
    in_session(&area, |_| {
        area.events();
        // AOSP LatinIME: the word it was composing, then the line break as text of its own.
        assert!(model::set_composing_text(&*area, &utf16("c"), 1));
        assert!(model::commit_text(&*area, &utf16("c"), 1));
        assert!(model::commit_text(&*area, &utf16("\n"), 1));
        assert_eq!((area.text().as_str(), area.sel()), ("abc\n", (4, 4)));
        let ev = area.events();
        assert!(ev.iter().any(|e| e.starts_with("beforeinput insertLineBreak")), "{ev:?}");
    });
    let one_line = Real::new("ab", &[], false);
    in_session(&one_line, |_| {
        model::commit_text(&*one_line, &utf16("\n"), 1);
        assert_eq!(one_line.text(), "ab");
    });
}

#[test]
fn stale_view_detach_preserves_new_binding_owner() {
    let _g = fake::lock();
    start_fake();
    let mut binding = super::Binding::default();
    let old_ptr = attach(&mut binding);
    let new_ptr = attach(&mut binding);
    assert!(!binding.owns(old_ptr));
    assert!(binding.owns(new_ptr));
    assert!(!binding.detach(old_ptr), "stale surfaceDestroyed from old view must not clear active view");
    assert!(binding.owns(new_ptr));
    assert_eq!(binding.current_ptr(), new_ptr);
    assert!(binding.detach(new_ptr));
    assert_eq!(binding.current_ptr(), 0);
    release(old_ptr);
    release(new_ptr);
    unload_fake();
}

#[test]
fn frame_retries_when_emit_aborts_before_firmware_is_ready() {
    let _g = fake::lock();
    start_fake();
    let r = Real::new("ab", &[], false);
    in_session(&r, |session| {
        let ime = Ime::attach(session.clone());
        let mut binding = super::Binding::default();
        binding.open(&ime);
        let ptr = attach(&mut binding);
        let saved = super::JAVA.lock().take();
        frame_on_t0(&ime);
        assert_eq!(crate::android::jni::test_main::pump(), 1);
        assert!(updates().is_empty(), "emit fails while JAVA is absent");
        *super::JAVA.lock() = saved;
        frame_on_t0(&ime);
        assert_eq!(crate::android::jni::test_main::pump(), 1);
        assert_eq!(ops(), vec![wire::RESTART | wire::SHOW | wire::SELECTION]);
        std::thread::spawn({
            let ime = ime.clone();
            move || {
                let s = ime.session().clone();
                session::with(&s, || Ime::detach(&ime));
                fake::detach_current();
            }
        })
        .join()
        .unwrap();
        crate::android::jni::test_main::pump();
        release(ptr);
    });
    unload_fake();
}

#[test]
fn extracted_keeps_full_selection_and_snaps_off_surrogate_midpoints() {
    let long = "0123456789".repeat(10);
    let r = Real::new(&long, &[], false);
    in_session(&r, |_| {
        assert_eq!(model::text_len(&*r), 100);
        assert!(model::set_selection(&*r, 40, 48));
        let (t, info) = model::extracted(&*r, 10).unwrap();
        assert_eq!(t.len(), 10);
        assert_eq!(info[wire::X_START], 39);
        assert_eq!((info[wire::X_SEL_START], info[wire::X_SEL_END]), (1, 9));
    });

    let emoji = Real::new("a😀b😀c", &[], false);
    in_session(&emoji, |_| {
        assert_eq!(model::text_len(&*emoji), 7);
        assert!(model::set_selection(&*emoji, 3, 4));
        let (t, info) = model::extracted(&*emoji, 3).unwrap();
        assert_eq!(String::from_utf16(&t).unwrap(), "b");
        assert_eq!((info[wire::X_START], info[wire::X_SEL_START], info[wire::X_SEL_END]), (3, 0, 1));
    });
}
