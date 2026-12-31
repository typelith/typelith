//! EditCore regression tests: input method composition sequences, rebase design examples, filtering under composition, deletion by grapheme, undo/redo, out-of-range offsets.

#[path = "support/mirror.rs"]
mod mirror;

use mirror::Mirror;
use lapis_edit::core::ClauseStyle;
use lapis_edit::core::{Direction, EditCore, FieldConfig, Granularity};
use lapis_edit::filter::FilterSet;
use lapis_edit::geometry::{monospace, Dir};
use lapis_edit::op::{InputType, Origin, COMP_END, COMP_START};
use lapis_edit::ios::{Traits, ViewKind};
use lapis_edit::platform::{Msg, VirtualPlatform};
use lapis_edit::surface::{MainEditState, NS_NOT_FOUND};
use lapis_edit::protocol::{Rewrite, RewriteStatus, SetSel};
use lapis_edit::selection::{Affinity, Selection};
use lapis_edit::utf16;
use std::sync::Arc;

fn u(s: &str) -> Vec<u16> {
    utf16(s)
}

fn typed(core: &mut EditCore, s: &str) {
    for c in s.chars() {
        core.insert(&u(&c.to_string()), None, Origin::Key);
    }
}

fn session(text: &str) -> EditCore {
    let mut c = EditCore::default();
    c.set_value(&u(text));
    c.begin_session(1);
    c
}

// ───────── Input methods ─────────

#[test]
fn reconversion_local_changes_and_attributes_share_one_undo() {
    let mut c = session("a👍🏽東京b");
    c.mark_existing(1..7);
    c.replace_preedit(5..6, &u("新宿"));
    assert_eq!(c.marked_range(), Some(1..8));
    assert_eq!(c.selection(), Selection::caret(7));
    let rev = c.rev();
    c.set_marked_clauses(vec![(0..4, ClauseStyle::Raw), (4..7, ClauseStyle::Converted)]);
    assert_eq!(c.rev(), rev);
    c.replace_preedit(7..8, &[]);
    assert_eq!(c.marked_range(), Some(1..7));
    c.resize_preedit(5..7);
    assert_eq!(c.undo_depth(), (0, 0));
    c.unmark();
    assert_eq!(c.text_string(), "a👍🏽新宿b");
    assert_eq!(c.undo_depth(), (1, 0));
    c.undo();
    assert_eq!(c.text_string(), "a👍🏽東京b");
    c.redo();
    assert_eq!(c.text_string(), "a👍🏽新宿b");
    c.mark_existing(5..7);
    c.replace_preedit(5..7, &[]);
    c.replace_preedit(5..5, &u("駅"));
    c.resize_preedit(1..6);
    let status = c.apply_rewrite(Rewrite { sid: 1, base_rev: c.rev(), range: 6..7, text: u("B"), sel: None, force: false });
    assert!(matches!(status, RewriteStatus::Applied(_)));
    c.discard_marked();
    assert_eq!(c.text_string(), "a👍🏽新宿B");
}

#[test]
fn rtl_geometry_maps_both_visual_edges_and_keeps_positive_extents() {
    use lapis_edit::keymap::{apply, Command};
    let mut c = session("אבג");
    c.set_selection(1, 1, Affinity::Downstream, Origin::Pointer);
    let mut clipboard = lapis_edit::clipboard::MemoryClipboard::default();
    for (selector, offset) in [("moveLeft:", 2), ("moveBackward:", 1), ("moveRight:", 0), ("moveForward:", 1)] {
        apply(&mut c, &Command::from_selector(selector).unwrap(), &mut clipboard);
        assert_eq!(c.selection().focus, offset, "{selector}");
    }
    let mixed = monospace(&u("aאבb"), 10., 20., &[]);
    assert_eq!(mixed.closest_position(11., 2.).0, 3);
    assert_eq!(mixed.closest_position(29., 2.).0, 1);
    assert_eq!(mixed.selection_rects(1..2)[0].rect.x, 20.);
    let g = monospace(&u("אבג"), 10., 20., &[]);
    assert_eq!(g.caret_rect(0, Affinity::Downstream).x, 30.);
    assert_eq!(g.closest_position(0., 2.).0, 3);
    assert_eq!(g.first_rect(1..3).0.w, 20.);
    assert_eq!(g.selection_rects(1..3)[0].rect.x, 0.);
}

/// U+1ACF is a combining mark since Unicode 17: it belongs to the run of its Hebrew letter, and a line that begins with
/// it takes its direction from the letter after it.
#[test]
fn a_newer_combining_mark_stays_in_the_run_of_its_letter() {
    let g = monospace(&u("\u{5D0}\u{1ACF}\u{5D1}"), 10., 20., &[]);
    let first: Vec<(f32, f32)> = g.selection_rects(0..2).iter().map(|r| (r.rect.x, r.rect.w)).collect();
    assert_eq!(first, [(10., 20.)], "one piece, each character 10 wide");
    assert_eq!(Dir::paragraph(&u("\u{1ACF}\u{5D0}")), Dir::Rtl);
}

#[test]
fn pinyin_composition_commits_through_insert_text_and_emits_composition_ops() {
    let mut c = session("");
    c.set_marked(&u("n"), 1..1, None);
    c.set_marked(&u("ni"), 2..2, None);
    assert_eq!(c.marked_range(), Some(0..2));
    assert_eq!(c.selection(), Selection::caret(2));
    c.insert(&u("你"), None, Origin::Ime);
    assert_eq!(c.text_string(), "你");
    assert_eq!(c.marked_range(), None);
    assert_eq!(c.selection(), Selection::caret(1));
    let b = c.take_batch();
    assert_eq!(b.ops.len(), 3);
    assert_eq!(b.ops[0].comp & COMP_START, COMP_START);
    assert!(b.ops.iter().all(|op| op.input_type == InputType::InsertCompositionText));
    assert_eq!(b.ops[2].comp & COMP_END, COMP_END);
    // One composition commit is one undo stack entry
    c.undo();
    assert_eq!(c.text_string(), "");
}

#[test]
fn japanese_conversion_with_clauses_and_no_duplicate_commit() {
    let mut selected = session("ab");
    selected.select_all();
    selected.insert(&[], None, Origin::Ime);
    assert_eq!(selected.text_string(), "ab");
    let mut c = session("x");
    for (s, n) in [("k", 1), ("か", 1), ("かn", 2), ("かん", 2), ("かんj", 3), ("かんじ", 3)] {
        c.set_marked(&u(s), n..n, None);
    }
    // Conversion: the whole composition selected, two clauses
    c.set_marked(&u("漢字"), 0..2, None);
    assert_eq!(c.marked().unwrap().clauses, vec![(0..2, ClauseStyle::TargetConverted)]);
    c.set_marked_clauses(vec![(0..1, ClauseStyle::TargetConverted), (1..2, ClauseStyle::Raw)]);
    assert_eq!(c.marked().unwrap().clauses.len(), 2);
    assert_eq!(c.selection(), Selection::new(1, 3));
    c.insert(&u("漢字"), None, Origin::Ime);
    // The Japanese input method sends another unmarkText after commit (Flutter macOS #149379): must not duplicate
    c.unmark();
    assert_eq!(c.text_string(), "x漢字");
    assert_eq!(c.selection(), Selection::caret(3));
}

#[test]
fn korean_composition_commits_before_arrow_keys_move() {
    let mut c = session("");
    c.set_marked(&u("ㅎ"), 1..1, None);
    c.set_marked(&u("하"), 1..1, None);
    c.set_marked(&u("한"), 1..1, None);
    // The next consonant cannot merge: commit the syllable and start a new composition
    c.insert(&u("한"), None, Origin::Ime);
    c.set_marked(&u("ㄱ"), 1..1, None);
    assert_eq!(c.text_string(), "한ㄱ");
    // Arrow key while composing: commit first, then move (the glued text of Flutter #98590)
    c.move_caret(Direction::Backward, Granularity::Character, false);
    assert_eq!(c.marked_range(), None);
    assert_eq!(c.text_string(), "한ㄱ");
    assert_eq!(c.selection(), Selection::caret(1));
    c.insert(&u("a"), None, Origin::Key);
    assert_eq!(c.text_string(), "한aㄱ");
}

#[test]
fn dead_keys_and_press_and_hold_replace_the_right_range() {
    let mut c = session("");
    // Dead key: Option+E gives a composing ´; pressing e replaces the whole composition via insertText (Flutter #59541)
    c.set_marked(&u("´"), 1..1, None);
    c.insert(&u("é"), None, Origin::Ime);
    assert_eq!(c.text_string(), "é");
    // Press-and-hold accent: no composition; replacementRange points at the a just typed
    typed(&mut c, "a");
    c.insert(&u("à"), Some(1..2), Origin::Ime);
    assert_eq!(c.text_string(), "éà");
    assert_eq!(c.selection(), Selection::caret(2));
}

#[test]
fn discard_restores_the_text_replaced_by_the_composition() {
    let mut c = session("hello");
    c.set_selection(1, 4, Affinity::Downstream, Origin::Pointer);
    c.set_marked(&u("x"), 1..1, None);
    assert_eq!(c.text_string(), "hxo");
    c.discard_marked();
    assert_eq!(c.text_string(), "hello");
    assert_eq!(c.selection(), Selection::new(1, 4));
    c.set_marked(&u("xy"), 2..2, None);
    c.set_marked(&[], 0..0, None);
    assert_eq!(c.text_string(), "hello");
    assert_eq!(c.selection(), Selection::new(1, 4));
    // Undo while composing: cancels the composition, does not pop the undo stack
    c.set_marked(&u("y"), 1..1, None);
    c.undo();
    assert_eq!(c.text_string(), "hello");
    assert!(!c.can_undo());
}

/// The mask takes a digit that is typed over itself, or committed: the next one goes after it and does not replace it.
#[test]
fn a_digit_over_the_same_digit_moves_the_caret() {
    for digit in ["2", "２"] {
        for composed in [false, true] {
            let mut c = session("123");
            c.set_filters(FilterSet::parse("mask\u{1f}###").unwrap());
            c.set_selection(1, 2, Affinity::Downstream, Origin::Pointer);
            if composed { c.set_marked(&u("n"), 1..1, None); }
            c.insert(&u(digit), None, if composed { Origin::Ime } else { Origin::Key });
            assert_eq!((c.text_string().as_str(), c.selection()), ("123", Selection::caret(2)), "{digit} {composed}");
            typed(&mut c, "9");
            assert_eq!(c.text_string(), "129");
        }
    }
}

#[test]
fn empty_marked_text_ends_the_composition() {
    let mut c = session("ab");
    c.set_marked(&u("k"), 1..1, None);
    c.set_marked(&[], 0..0, None);
    assert_eq!(c.text_string(), "ab");
    assert_eq!(c.marked_range(), None);
    let b = c.take_batch();
    assert_eq!(b.ops.last().unwrap().comp & COMP_END, COMP_END);
    c.select_all();
    c.set_marked(&[], 0..0, None);
    assert_eq!((c.text_string(), c.marked_range()), ("ab".into(), None));
}

// ───────── Filters and composition ─────────

#[test]
fn filters_skip_the_composition_and_apply_on_commit() {
    let mut c = session("ab");
    c.set_filters(FilterSet::parse("maxLength\u{1f}3").unwrap());
    // The composition does not count toward length: shown even when over the limit
    c.set_marked(&u("cde"), 3..3, None);
    assert_eq!(c.text_string(), "abcde");
    // Commit truncates the committed text (Flutter #35106, Chrome's compositionend handling)
    c.unmark();
    assert_eq!(c.text_string(), "abc");
    assert_eq!(c.selection(), Selection::caret(3));
    // Typing when full produces no rev
    let rev = c.rev();
    c.insert(&u("z"), None, Origin::Key);
    assert_eq!((c.text_string().as_str(), c.rev()), ("abc", rev));

    let mut c = session("");
    c.set_filters(FilterSet::parse("charset\u{1f}digits").unwrap());
    // Full-width digits of CJK keyboards: not filtered while composing, NFKC-mapped after commit
    c.set_marked(&u("１２a"), 3..3, None);
    assert_eq!(c.text_string(), "１２a");
    c.insert(&u("１２a"), None, Origin::Ime);
    assert_eq!(c.text_string(), "12");

    let mut c = session("");
    c.set_filters(FilterSet::parse("transform\u{1f}upper\u{1e}singleLine").unwrap());
    c.paste(&u("ab\ncd"));
    assert_eq!(c.text_string(), "AB CD");
}

#[test]
fn mask_applies_after_commit_and_backspace_skips_literals() {
    let mut c = session("");
    c.set_filters(FilterSet::parse("mask\u{1f}###-####").unwrap());
    typed(&mut c, "12345");
    assert_eq!(c.text_string(), "123-45");
    c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    assert_eq!(c.text_string(), "123");
    c.set_marked(&u("９"), 1..1, None);
    assert_eq!(c.text_string(), "123９", "the composition is not masked");
    c.unmark();
    assert_eq!(c.text_string(), "123-9", "a fullwidth digit fills a # slot after commit");
    c.set_marked(&u("x"), 1..1, None);
    c.unmark();
    assert_eq!(c.text_string(), "123-9", "a letter does not fit and is dropped");
}

// ───────── Grapheme clusters ─────────

#[test]
fn deletion_and_movement_respect_grapheme_clusters() {
    let mut c = session("a👨‍👩‍👧🇨🇳e\u{301}");
    let len = c.len();
    c.set_selection(len, len, Affinity::Downstream, Origin::Pointer);
    c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    assert_eq!(c.text_string(), "a👨‍👩‍👧🇨🇳");
    c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    assert_eq!(c.text_string(), "a👨‍👩‍👧");
    c.move_caret(Direction::Backward, Granularity::Character, false);
    assert_eq!(c.selection(), Selection::caret(1));
    c.delete(Direction::Forward, Granularity::Character, Origin::Key);
    assert_eq!(c.text_string(), "a");
    // Hindi: backspace deletes only the last vowel sign
    let mut c = session("कि");
    c.set_selection(2, 2, Affinity::Downstream, Origin::Pointer);
    c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    assert_eq!(c.text_string(), "क");
}

#[test]
fn out_of_range_and_mid_cluster_indices_are_clamped_and_aligned() {
    let mut c = session("x😀y");
    c.set_selection(99, 99, Affinity::Downstream, Origin::Program);
    assert_eq!(c.selection(), Selection::caret(4));
    // Inside a surrogate pair: a caret aligns to the nearest boundary, selection ends align outward
    c.set_selection(2, 2, Affinity::Downstream, Origin::Program);
    assert!(matches!(c.selection().focus, 1 | 3));
    c.set_selection(2, 4, Affinity::Downstream, Origin::Program);
    assert_eq!(c.selection(), Selection::new(1, 4));
    // Out-of-range composition offsets (Flutter #141557)
    c.set_marked(&u("ab"), 7..9, Some(50..60));
    assert_eq!(c.marked_range(), Some(4..6));
    assert_eq!(c.selection(), Selection::caret(6));
    c.unmark();
    c.insert(&u("z"), Some(100..200), Origin::Ime);
    assert_eq!(c.text_string(), "x😀yabz");
    assert_eq!(c.first_rect(50..90), None, "no geometry yet");
    let mut g = monospace(&c.text(), 10.0, 20.0, &[]);
    g.text_rev = c.rev();
    c.set_geometry(Arc::new(g));
    let (_, actual) = c.first_rect(50..90).unwrap();
    assert_eq!(actual, 7..7);
    c.select_all();
    assert_eq!(c.selection_rects(0..7).len(), 1);
}

// ───────── Undo and redo ─────────

#[test]
fn undo_groups_follow_the_merge_rules() {
    let mut c = session("");
    c.set_time(0.0);
    typed(&mut c, "hello");
    typed(&mut c, " world");
    // A non-space after whitespace: break
    c.undo();
    assert_eq!(c.text_string(), "hello ");
    c.undo();
    assert_eq!(c.text_string(), "");
    c.redo();
    c.redo();
    assert_eq!(c.text_string(), "hello world");
    // More than 1 s: break
    c.set_time(5000.0);
    typed(&mut c, "!");
    c.undo();
    assert_eq!(c.text_string(), "hello world");
    // Alternating delete and insert: break; consecutive backspaces are one group
    c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    typed(&mut c, "LD");
    c.undo();
    assert_eq!(c.text_string(), "hello wor");
    c.undo();
    assert_eq!(c.text_string(), "hello world");
    // Caret movement: break
    typed(&mut c, "x");
    c.move_caret(Direction::Backward, Granularity::Character, false);
    typed(&mut c, "y");
    c.undo();
    assert_eq!(c.text_string(), "hello worldx");
    // A paste is its own group
    c.paste(&u("PP"));
    c.undo();
    assert_eq!(c.text_string(), "hello worldx");
    // Undo itself produces historyUndo operations as usual
    let b = c.take_batch();
    assert!(b.ops.iter().any(|op| op.input_type == InputType::HistoryUndo));
}

#[test]
fn programmatic_set_clears_undo_but_reactive_rewrites_join_the_group() {
    // A programmatic value change clears the undo stack
    let mut c = session("");
    typed(&mut c, "abc");
    assert!(c.can_undo());
    c.set_value(&u("zzz"));
    assert!(!c.can_undo());
    assert_eq!(c.selection(), Selection::caret(3));
    // A reaction to the input just made (base falls in the top group) merges into it and is undone with it
    let mut c = session("");
    typed(&mut c, "a");
    let base = c.rev();
    let st = c.apply_rewrite(Rewrite { sid: 1, base_rev: base, range: 0..1, text: u("A"), sel: None, force: false });
    assert!(matches!(st, RewriteStatus::Applied(_)));
    assert_eq!(c.text_string(), "A");
    c.undo();
    assert_eq!(c.text_string(), "");
    // A rewrite unrelated to user input (the group it reacts to is not in the stack): clear
    let mut c2 = session("q");
    let st = c2.apply_rewrite(Rewrite { sid: 1, base_rev: c2.rev(), range: 0..1, text: u("w"), sel: None, force: false });
    assert!(matches!(st, RewriteStatus::Applied(_)));
    assert!(!c2.can_undo());
}

// ───────── rebase (three examples) ─────────

/// Example 1: uppercase transform, no rewrite conflict. T1 sets value = uppercase in onInput; the user types b before the rewrite arrives.
#[test]
fn example_1_uppercase_rewrite_does_not_conflict() {
    let mut p = VirtualPlatform::new();
    let sid = p.open(EditCore::default());
    let mut m = Mirror::new(sid, p.core(sid).unwrap());
    // 1: type a (rev 1)
    p.key(sid, "a", 0);
    // 2: type b (rev 2); T1 receives 0→1, onInput sets A, reconciliation sends R{base 1, [0,1), "A"}
    let b1 = p.poll().unwrap();
    p.key(sid, "b", 0);
    assert!(m.apply(&b1));
    assert_eq!(m.text_string(), "a");
    let r = m.reconcile(&u("A")).unwrap();
    assert_eq!((r.base_rev, r.range.clone(), r.text.clone()), (1, 0..1, u("A")));
    // 3: R transformed over op2 (insert b at 1, op.a = 1 ≥ R.e = 1, unchanged) → applied: rev 3 = Ab, caret still 2
    p.send(Msg::Rewrite(r));
    assert_eq!(p.core(sid).unwrap().text_string(), "Ab");
    assert_eq!(p.core(sid).unwrap().selection(), Selection::caret(2));
    assert_eq!(p.core(sid).unwrap().rev(), 3);
    // T1 receives 1→2: mirror ab, onInput sets AB; inflight not cleared, nothing sent
    let b2 = p.poll().unwrap();
    assert!(m.apply(&b2));
    assert_eq!(m.text_string(), "ab");
    assert!(m.reconcile(&u("AB")).is_none());
    // 4: receives 2→3 (echo, no input event): mirror Ab, inflight cleared; reconcile AB ≠ Ab → R{base 3, [1,2), "B"}
    let b3 = p.poll().unwrap();
    m.events.clear();
    assert!(m.apply(&b3));
    assert!(!m.events.iter().any(|e| e.starts_with("input")));
    assert_eq!((m.text_string().as_str(), m.inflight), ("Ab", None));
    let r = m.reconcile(&u("AB")).unwrap();
    assert_eq!((r.base_rev, r.range.clone()), (3, 1..2));
    p.send(Msg::Rewrite(r));
    // 5: rev 4 = AB
    let b4 = p.poll().unwrap();
    assert!(m.apply(&b4));
    assert_eq!(p.core(sid).unwrap().text_string(), "AB");
    assert_eq!(m.text_string(), "AB");
    assert!(m.reconcile(&u("AB")).is_none());
    assert_eq!(p.core(sid).unwrap().rev(), 4);
}

/// Example 2: the rewrite overlaps a user edit: dropped; reconciliation converges to TS's new value.
#[test]
fn example_2_overlapping_rewrite_is_dropped_and_reconciled() {
    let mut p = VirtualPlatform::new();
    let mut core = EditCore::default();
    core.set_value(&u("hello"));
    let sid = p.open(core);
    let mut m = Mirror::new(sid, p.core(sid).unwrap());
    let base = m.rev;
    // The user deletes one character at 3 (op [3,4) → "")
    p.with(sid, |c| {
        c.set_selection(4, 4, Affinity::Downstream, Origin::Pointer);
        c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    });
    // Meanwhile a TS timer replaces the whole text with bye
    m.inflight = Some(base);
    p.send(Msg::Rewrite(Rewrite { sid, base_rev: base, range: 0..5, text: u("bye"), sel: None, force: false }));
    assert_eq!(p.core(sid).unwrap().text_string(), "helo", "R conflicts and is dropped");
    while let Some(b) = p.poll() {
        assert!(m.apply(&b));
    }
    assert_eq!((m.text_string().as_str(), m.inflight), ("helo", None));
    let r = m.reconcile(&u("bye")).unwrap();
    assert_eq!(r.range, 0..4);
    p.send(Msg::Rewrite(r));
    while let Some(b) = p.poll() {
        assert!(m.apply(&b));
    }
    assert_eq!(p.core(sid).unwrap().text_string(), "bye");
    assert_eq!(m.text_string(), "bye");
}

/// A word that is only marked is no composition of the user's: the program writes over it at once.
#[test]
fn a_rewrite_does_not_wait_for_a_word_that_is_only_marked() {
    let mut c = EditCore::default();
    c.set_value(&u("say hello"));
    c.set_selection(9, 9, Affinity::Downstream, Origin::Pointer);
    c.mark_existing(4..9);
    let r = Rewrite { sid: c.sid(), base_rev: c.rev(), range: 0..9, text: vec![], sel: None, force: false };
    assert!(matches!(c.apply_rewrite(r), RewriteStatus::Applied(_)));
    assert_eq!((c.text_string().as_str(), c.has_marked_text()), ("", false));
}

/// Example 3: the rewrite hits the composition: held until composing ends; force ends composing first, then applies.
#[test]
fn example_3_rewrite_touching_the_composition_waits_unless_forced() {
    let mut p = VirtualPlatform::new();
    let mut core = EditCore::default();
    core.set_value(&u("ab"));
    let sid = p.open(core);
    let mut m = Mirror::new(sid, p.core(sid).unwrap());
    p.with(sid, |c| c.set_marked(&u("ni"), 2..2, None));
    while let Some(b) = p.poll() {
        m.apply(&b);
    }
    assert_eq!(m.marked, Some(2..4));
    // TS clears the input after submit: R{base, [0,4), ""}, no force → held
    let r = m.reconcile(&[]).unwrap();
    assert_eq!(r.range, 0..4);
    p.send(Msg::Rewrite(r));
    assert!(p.core(sid).unwrap().has_pending_rewrite());
    assert_eq!(p.core(sid).unwrap().text_string(), "abni");
    // The user picked a candidate: composing ends and the held rewrite is transformed again. It overlaps the commit, is dropped, and reconciliation resends.
    p.with(sid, |c| c.insert(&u("你"), None, Origin::Ime));
    while let Some(b) = p.poll() {
        m.apply(&b);
    }
    assert_eq!(m.inflight, None);
    assert_eq!(m.text_string(), "ab你");
    if let Some(r) = m.reconcile(&[]) {
        p.send(Msg::Rewrite(r));
    }
    while let Some(b) = p.poll() {
        m.apply(&b);
    }
    assert_eq!(p.core(sid).unwrap().text_string(), "");
    assert_eq!(m.text_string(), "");

    // force: the route changes and the text must be cleared at once
    p.with(sid, |c| c.set_marked(&u("ka"), 2..2, None));
    while let Some(b) = p.poll() {
        m.apply(&b);
    }
    let st = p.with(sid, |c| {
        let base = c.rev();
        c.apply_rewrite(Rewrite { sid, base_rev: base, range: 0..2, text: vec![], sel: None, force: true })
    });
    assert!(matches!(st, Some(RewriteStatus::Applied(_))));
    let core = p.core(sid).unwrap();
    assert_eq!((core.text_string().as_str(), core.marked_range()), ("", None));
}

#[test]
fn stale_sessions_resync_and_program_selection_yields_to_the_user() {
    let mut c = session("abc");
    assert_eq!(c.apply_rewrite(Rewrite { sid: 9, base_rev: c.rev(), range: 0..1, text: vec![], sel: None, force: false }), RewriteStatus::Stale);
    // A base from before log truncation: Resync
    typed(&mut c, "d");
    c.ack(c.rev());
    assert_eq!(c.apply_rewrite(Rewrite { sid: 1, base_rev: 0, range: 0..1, text: vec![], sel: None, force: false }), RewriteStatus::Resync);
    // Program sets selection: the user changed the selection after base → user wins
    let base = c.rev();
    c.move_caret(Direction::Backward, Granularity::Character, false);
    assert!(!c.apply_set_sel(SetSel { sid: 1, base_rev: base, sel: Selection::caret(0), origin: Origin::Program }));
    assert_eq!(c.selection(), Selection::caret(3));
    // Pointer origin: the position is mapped through later edits, then applied
    let base = c.rev();
    c.insert(&u("XY"), Some(0..0), Origin::Key);
    assert!(c.apply_set_sel(SetSel { sid: 1, base_rev: base, sel: Selection::caret(1), origin: Origin::Pointer }));
    assert_eq!(c.selection(), Selection::caret(3));
}

/// Property test: randomly interleaved user operations and TS rewrites (two queues, random latency). Invariants: after reconciliation the text = TS's desired; rev is monotonic;
/// offsets stay in range and never split surrogate pairs; the log can be truncated.
#[test]
fn randomized_interleavings_converge_to_the_desired_value() {
    let mut seed = 0x9e3779b97f4a7c15u64;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed
    };
    let alphabet = ["a", "b", "😀", " ", "é", "中"];
    for round in 0..200 {
        let mut p = VirtualPlatform::new();
        p.set_latency(next() % 3, next() % 3);
        let sid = p.open(EditCore::default());
        let mut m = Mirror::new(sid, p.core(sid).unwrap());
        // TS's desired value: the mirror with spaces removed, uppercased (a controlled transform that depends on input)
        let desired = |s: &str| s.replace(' ', "").to_uppercase();
        let mut last_rev = 0;
        for _ in 0..40 {
            match next() % 7 {
                0..=2 => {
                    let k = alphabet[(next() % alphabet.len() as u64) as usize];
                    p.key(sid, k, 0);
                }
                3 => {
                    p.key(sid, "Backspace", 0);
                }
                4 => {
                    let len = p.core(sid).unwrap().len();
                    let (a, f) = ((next() % (len as u64 + 3)) as u32, (next() % (len as u64 + 3)) as u32);
                    p.with(sid, |c| c.set_selection(a, f, Affinity::Downstream, Origin::Pointer));
                }
                5 => {
                    p.with(sid, |c| c.set_marked(&u("ka"), 2..2, None));
                    if next() % 2 == 0 {
                        p.with(sid, |c| c.insert(&u("カ"), None, Origin::Ime));
                    }
                }
                _ => p.tick(),
            }
            let core = p.core(sid).unwrap();
            assert!(core.rev() >= last_rev);
            last_rev = core.rev();
            let t = core.text();
            let s = core.selection();
            assert!(s.anchor <= t.len() as u32 && s.focus <= t.len() as u32);
            for pos in [s.anchor, s.focus] {
                if (pos as usize) < t.len() {
                    assert!(!(0xdc00..=0xdfff).contains(&t[pos as usize]), "round {round}: selection splits a surrogate pair");
                }
            }
            while let Some(b) = p.poll() {
                assert!(m.apply(&b), "round {round}: dropped batch");
                p.send(Msg::Ack { sid, rev: m.rev });
                if let Some(r) = m.reconcile(&u(&desired(&m.text_string()))) {
                    p.send(Msg::Rewrite(r));
                }
            }
        }
        // The user stops: end composing and drain both queues
        p.with(sid, |c| c.unmark());
        for _ in 0..50 {
            p.tick();
            while let Some(b) = p.poll() {
                assert!(m.apply(&b));
                p.send(Msg::Ack { sid, rev: m.rev });
                if let Some(r) = m.reconcile(&u(&desired(&m.text_string()))) {
                    p.send(Msg::Rewrite(r));
                }
            }
        }
        let core = p.core(sid).unwrap();
        assert_eq!(core.text_string(), m.text_string(), "round {round}: mirror diverged");
        assert_eq!(core.text_string(), desired(&core.text_string()), "round {round}: did not converge");
        assert!(core.log_len() <= lapis_edit::core::LOG_CAP);
    }
}

#[test]
fn geometry_lagging_behind_text_is_estimated_from_the_op_log() {
    let mut c = session("abc");
    let mut g = monospace(&c.text(), 10.0, 20.0, &[]);
    g.text_rev = c.rev();
    c.set_geometry(Arc::new(g));
    c.set_selection(3, 3, Affinity::Downstream, Origin::Pointer);
    assert_eq!(c.caret_rect(3).unwrap().x, 30.0);
    // Two characters just typed and T1 has not re-laid out: estimated by the line's average character width, no wrap
    c.insert(&u("de"), None, Origin::Key);
    assert_eq!(c.caret_rect(5).unwrap().x, 50.0);
    let (r, _) = c.first_rect(3..5).unwrap();
    assert_eq!((r.x, r.w), (30.0, 20.0));
}

#[test]
fn read_only_and_secure_fields() {
    let mut c = EditCore::new(FieldConfig { multiline: false, secure: true, read_only: false });
    c.set_value(&u("pw"));
    c.select_all();
    assert!(c.copy_text(None).is_empty(), "password fields are not copyable");
    assert!(c.cut().is_empty());
    let mut c = EditCore::new(FieldConfig { multiline: false, secure: false, read_only: true });
    c.set_value(&u("ro"));
    c.insert(&u("x"), None, Origin::Key);
    c.set_marked(&u("y"), 1..1, None);
    c.paste(&u("z"));
    assert_eq!(c.text_string(), "ro");
    c.select_all();
    assert_eq!(c.copy_text(None), u("ro"));
}

#[test]
fn marking_another_word_leaves_the_caret() {
    let mut c = session("one two!");
    c.mark_existing(4..7);
    c.mark_existing(0..3);
    assert_eq!((c.selection(), c.marked_range()), (Selection::caret(8), Some(0..3)));
}

// ───────── Typing merge: origin marks of real platforms ─────────

fn main_state(text: &str) -> (MainEditState, u64) {
    let mut t = MainEditState::new();
    let mut c = EditCore::new(FieldConfig { multiline: true, ..Default::default() });
    c.set_value(&u(text));
    let sid = t.platform.open_main(c);
    t.activate(sid);
    (t, sid)
}

#[test]
fn typing_on_every_platform_path_is_one_undo_step() {
    type Type = fn(&mut MainEditState, u64, &str);
    let paths: [(&str, Type); 3] = [
        // AppKit, IMM32, XIM / text-input, Android commitText
        ("insertText", |t, _, s| t.insert_text(&u(s), NS_NOT_FOUND, 0)),
        // TSF writes the range of the caret
        ("tsf", |t, _, s| {
            let (at, len) = t.selected_range();
            t.insert_text(&u(s), at, len)
        }),
        ("uikit", |t, sid, s| t.ios_insert_text(sid, &u(s))),
    ];
    for (name, type_in) in paths {
        let (mut t, sid) = main_state("");
        if name == "uikit" {
            t.ios_open(sid, ViewKind::Editable, Traits { multiline: true, ..Default::default() });
        }
        for s in ["h", "e", "l", "l", "o"] {
            type_in(&mut t, sid, s);
        }
        let c = t.platform.core_mut(sid).unwrap();
        assert_eq!(c.undo_depth(), (1, 0), "{name}");
        c.undo();
        assert_eq!(c.text_string(), "", "{name}");
    }
}

#[test]
fn typing_breaks_at_a_pause_a_new_line_a_paste_and_a_change_of_direction() {
    let mut c = session("");
    let ime = |c: &mut EditCore, s: &str| c.insert(&u(s), None, Origin::Ime);
    let back = |c: &mut EditCore, d| c.delete(d, Granularity::Character, Origin::Key);
    ime(&mut c, "a");
    ime(&mut c, "b");
    c.set_time(5000.0);
    ime(&mut c, "c");
    assert_eq!(c.undo_depth(), (2, 0), "pause");
    c.paste(&u("P"));
    ime(&mut c, "d");
    assert_eq!(c.undo_depth(), (4, 0), "paste");
    back(&mut c, Direction::Backward);
    back(&mut c, Direction::Backward);
    assert_eq!(c.undo_depth(), (5, 0), "backspaces are one step");
    c.set_selection(1, 1, Affinity::Downstream, Origin::Pointer);
    back(&mut c, Direction::Backward);
    back(&mut c, Direction::Forward);
    assert_eq!(c.undo_depth(), (7, 0), "the other direction is a new step");
}

/// The clock of a real window only ticks with its frames, and a window at rest draws none.
#[test]
fn a_pause_without_frames_breaks_typing() {
    let (mut t, sid) = main_state("");
    t.platform.set_clock(10.0);
    t.insert_text(&u("a"), NS_NOT_FOUND, 0);
    std::thread::sleep(std::time::Duration::from_millis(1050));
    // TS hands the last frame's time again with the key press, before the text goes in.
    t.platform.set_clock(10.0);
    t.insert_text(&u("b"), NS_NOT_FOUND, 0);
    assert_eq!(t.platform.core(sid).unwrap().undo_depth(), (2, 0));
    // A frame time behind the time already reached does not take the clock back before "b".
    std::thread::sleep(std::time::Duration::from_millis(1050));
    t.platform.set_clock(500.0);
    t.insert_text(&u("c"), NS_NOT_FOUND, 0);
    assert_eq!(t.platform.core(sid).unwrap().undo_depth(), (3, 0));
}

// ───────── Rewrites and history ─────────

fn rewrite(c: &mut EditCore, base_rev: u64, range: std::ops::Range<u32>, text: &str) {
    let st = c.apply_rewrite(Rewrite { sid: 1, base_rev, range, text: u(text), sel: None, force: false });
    assert!(matches!(st, RewriteStatus::Applied(_) | RewriteStatus::Pending), "{st:?}");
}

#[test]
fn a_controlled_field_keeps_one_step_and_its_history_when_rewrites_come_late() {
    // Every letter is upper-cased, the answer arrives with the next letter already typed.
    let mut c = session("");
    for (i, s) in ["a", "b", "c"].into_iter().enumerate() {
        c.insert(&u(s), None, Origin::Ime);
        let base = c.rev();
        rewrite(&mut c, base, i as u32..i as u32 + 1, &s.to_uppercase());
    }
    assert_eq!((c.text_string().as_str(), c.undo_depth()), ("ABC", (1, 0)));
    // The answer to the first word arrives when the second step has begun.
    c.insert(&u(" "), None, Origin::Ime);
    let old = c.rev();
    c.insert(&u("d"), None, Origin::Ime);
    rewrite(&mut c, old, 0..1, "_");
    assert_eq!(c.text_string(), "_BC d");
    assert_eq!(c.undo_depth(), (2, 0), "late");
    c.undo();
    c.undo();
    assert_eq!(c.text_string(), "");
}

#[test]
fn a_rewrite_that_answers_undo_keeps_the_history() {
    let mut c = session("");
    c.insert(&u("one"), None, Origin::Paste);
    c.insert(&u(" two"), None, Origin::Paste);
    c.undo();
    let base = c.rev();
    rewrite(&mut c, base, 0..1, "O!");
    assert_eq!((c.text_string().as_str(), c.undo_depth()), ("O!ne", (1, 0)));
    c.undo();
    assert_eq!(c.text_string(), "");
}

#[test]
fn rewrites_during_and_after_a_composition_keep_the_history() {
    // beside the composition (applied at once), and over it (waits for the commit)
    for over in [false, true] {
        for typed_before in [false, true] {
            let mut c = session("xy ");
            if typed_before {
                c.insert(&u("z"), None, Origin::Paste);
            }
            let at = c.len();
            c.set_marked(&u("ni"), 2..2, None);
            let base = c.rev();
            if over {
                rewrite(&mut c, base, at..at + 2, "NI");
            } else {
                rewrite(&mut c, base, 0..1, "XX");
            }
            c.unmark();
            let n = 1 + usize::from(typed_before);
            assert_eq!(c.undo_depth(), (n, 0), "over {over} typed {typed_before}");
            while c.can_undo() {
                c.undo();
            }
            // What the program wrote beside the composition stays unless a step holds it.
            let want = if over || typed_before { "xy " } else { "XXy " };
            assert_eq!(c.text_string(), want, "over {over} typed {typed_before}");
        }
    }
}

// ───────── Composition ─────────

#[test]
fn a_composition_deleted_to_nothing_leaves_an_undo_step_for_what_it_replaced() {
    let mut c = session("hello");
    c.select_all();
    c.set_marked(&u("n"), 1..1, None);
    c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    assert_eq!((c.text_string().as_str(), c.marked_range()), ("", None));
    c.undo();
    assert_eq!(c.text_string(), "hello");
}

#[test]
fn a_forced_rewrite_leaves_the_composed_text_undoable() {
    let mut c = session("ab");
    c.set_marked(&u("ni"), 2..2, None);
    let base = c.rev();
    let st = c.apply_rewrite(Rewrite { sid: 1, base_rev: base, range: 2..4, text: u("NI"), sel: None, force: true });
    assert!(matches!(st, RewriteStatus::Applied(_)));
    assert_eq!(c.text_string(), "abNI");
    c.undo();
    assert_eq!(c.text_string(), "ab");
}

#[test]
fn a_local_preedit_edit_replaces_only_the_mark_it_names() {
    for (marked, range, ins, want) in [("का", 1..2, "ी", "की"), ("e\u{301}", 1..2, "\u{300}", "e\u{300}")] {
        let mut c = session("");
        c.set_marked(&u(marked), 2..2, None);
        c.replace_preedit(range, &u(ins));
        assert_eq!(c.text_string(), want);
    }
}

// ───────── Other ─────────

#[test]
fn yank_during_a_composition_that_fills_a_limited_field() {
    let mut c = session("ab");
    c.set_filters(FilterSet::parse("maxLength\u{1f}4").unwrap());
    c.set_selection(1, 1, Affinity::Downstream, Origin::Pointer);
    c.delete(Direction::Forward, Granularity::HardLine, Origin::Key);
    c.set_value(&[]);
    c.set_marked(&u("abcd"), 0..4, None);
    c.yank();
    assert_eq!((c.text_string().as_str(), c.marked_range()), ("abcd", None));
}

#[test]
fn a_selection_older_than_the_log_is_not_applied() {
    let mut c = session("abc");
    let base = c.rev();
    c.insert(&u("x"), Some(0..0), Origin::Paste);
    c.ack(c.rev());
    let before = c.selection();
    let sel = Selection::caret(3);
    assert!(!c.apply_set_sel(SetSel { sid: 1, base_rev: base, sel, origin: Origin::Pointer }));
    assert_eq!(c.selection(), before);
}

#[test]
fn vertical_moves_without_geometry() {
    // (text, anchor, focus, direction, the caret afterwards)
    for (text, anchor, focus, dir, want) in [
        ("ab\r\ncd", 1, 1, Direction::Down, 5),
        ("ab\r\ncd", 5, 5, Direction::Up, 1),
        ("ab\r\n\r\ncd", 1, 1, Direction::Down, 4),
        ("ab\r\n\r\ncd", 4, 4, Direction::Down, 6),
        ("ab\r\n\r\ncd", 7, 7, Direction::Up, 4),
        ("ab\r\n\r\ncd", 4, 4, Direction::Up, 0),
        // a selection moves on from its end, and back from its start, whichever way it was drawn
        ("ab\ncd\nef", 4, 1, Direction::Down, 7),
        ("ab\ncd\nef", 4, 7, Direction::Up, 1),
    ] {
        let mut c = EditCore::new(FieldConfig { multiline: true, ..Default::default() });
        c.set_value(&u(text));
        c.set_selection(anchor, focus, Affinity::Downstream, Origin::Pointer);
        c.move_caret(dir, Granularity::Character, false);
        assert_eq!(c.selection(), Selection::caret(want), "{text:?} {dir:?}");
    }
}

#[test]
fn suffix_rewrite_transforms_saved_selection_on_composition_cancel() {
    let mut c = session("ab");
    c.set_selection(2, 2, Affinity::Downstream, Origin::Pointer);
    c.mark_existing(0..1);
    let st = c.apply_rewrite(Rewrite { sid: 1, base_rev: c.rev(), range: 1..2, text: vec![], sel: None, force: false });
    assert!(matches!(st, RewriteStatus::Applied(_)));
    c.discard_marked();
    assert_eq!(c.text_string(), "a");
    assert_eq!(c.selection(), Selection::caret(1));
    c.delete(Direction::Backward, Granularity::Character, Origin::Key);
    assert_eq!(c.text_string(), "");
}

#[test]
fn mask_and_unchanged_composition_commits_keep_visible_text() {
    use lapis_edit::filter::Filter;
    let mut c = session("");
    c.set_filters(FilterSet::new(vec![Filter::Mask("#".chars().collect())]));
    c.set_marked(&u("1"), 1..1, None);
    c.unmark();
    assert_eq!(c.text_string(), "1");
    assert_eq!(c.selection(), Selection::caret(1));

    // TSF reconversion narrowed to an empty marked slice after replacing text under a mask.
    c.mark_existing(0..1);
    c.replace_preedit(0..1, &u("9"));
    c.resize_preedit(1..1);
    c.unmark();
    assert_eq!(c.text_string(), "9");
    assert_eq!(c.selection(), Selection::caret(1));
}

#[test]
fn user_edit_aligns_caret_when_combining_graphemes_or_crlf_form() {
    let mut c = session("\u{0301}b");
    c.set_selection(0, 0, Affinity::Downstream, Origin::Pointer);
    c.insert(&u("e"), None, Origin::Key);
    assert_eq!(c.text_string(), "e\u{0301}b");
    assert_eq!(c.selection(), Selection::caret(2));
    c.undo();
    assert_eq!(c.text_string(), "\u{0301}b");
    assert_eq!(c.selection(), Selection::caret(0));

    let mut nl = EditCore::new(FieldConfig { multiline: true, ..Default::default() });
    nl.set_value(&u("\nx"));
    nl.set_selection(0, 0, Affinity::Downstream, Origin::Pointer);
    nl.insert(&u("\r"), None, Origin::Key);
    assert_eq!(nl.text_string(), "\r\nx");
    assert_eq!(nl.selection(), Selection::caret(2));
}

#[test]
fn clause_style_updates_publish_snapshot_and_undo_redo_capabilities_match_composition() {
    let mut p = VirtualPlatform::new();
    let sid = p.open_main(EditCore::default());
    assert_eq!((p.core(sid).unwrap().can_undo(), p.core(sid).unwrap().can_redo()), (false, false));

    p.with(sid, |c| c.insert(&u("a"), None, Origin::Key));
    p.with(sid, |c| c.undo());
    assert_eq!((p.core(sid).unwrap().can_undo(), p.core(sid).unwrap().can_redo()), (false, true));

    p.with(sid, |c| c.set_marked(&u("中文"), 2..2, None));
    let snap0 = p.snapshot(sid).unwrap();
    assert!(snap0.can_undo);
    assert!(!snap0.can_redo);
    assert_eq!(snap0.marked.as_ref().unwrap().1, vec![(0..2, ClauseStyle::TargetConverted)]);

    p.with(sid, |c| c.set_marked_clauses(vec![(0..1, ClauseStyle::Converted), (1..2, ClauseStyle::Raw)]));
    let snap1 = p.snapshot(sid).unwrap();
    assert_eq!(snap1.marked.as_ref().unwrap().1, vec![(0..1, ClauseStyle::Converted), (1..2, ClauseStyle::Raw)]);
}
