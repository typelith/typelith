use super::*;
use crate::{
    geometry::monospace,
    keymap::{Command, KeyFlavor},
    surface::NS_NOT_FOUND,
    utf16,
};
fn leaf(id: i64, text: &str) -> Leaf {
    Leaf {
        id,
        block: id,
        text: Some(utf16(text)),
        line_break: false,
    }
}
fn caret(leaf: i64, offset: u32) -> SurfaceSelection {
    let head = Point { leaf, offset };
    SurfaceSelection::Text { anchor: head, head }
}
fn open(leaves: Vec<Leaf>) -> (MainEditState, u64) {
    let mut t = MainEditState::new();
    let mut rules = Rules::default();
    rules.pairs.insert(utf16("「"), utf16("」"));
    let sid = t.open_surface(leaves, rules).unwrap();
    t.activate(sid);
    (t, sid)
}
fn poll(t: &mut MainEditState, sid: u64) -> SurfaceBatch {
    let (s, c) = t.editable(sid).unwrap();
    s.poll(c).unwrap()
}
fn key(t: &mut MainEditState, k: &str) {
    assert!(t.surface_key(k, k, 0, KeyFlavor::Apple))
}
#[test]
fn composition_and_pairs_before_poll() {
    let (mut t, id) = open(vec![leaf(1, ""), leaf(2, "ab")]);
    t.insert_text(&utf16("「"), NS_NOT_FOUND, 0);
    t.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
    assert_eq!(t.marked_range(), (1, 2));
    assert_eq!(t.selected_range(), (3, 0));
    assert_eq!(t.attributed_substring(0, 4).unwrap().0, utf16("「ni」"));
    let b = poll(&mut t, id);
    assert_eq!(b.rev, 2);
    assert_eq!(b.composing, Some((1, 1..3)));
    assert_eq!(b.mutations[0].insert, utf16("「」"));
    t.insert_text(&utf16("你"), NS_NOT_FOUND, 0);
    let b = poll(&mut t, id);
    assert_eq!(b.composing, None);
    assert_eq!(b.mutations[0].range, 1..3);
    assert_eq!(b.selection, caret(1, 2));
}
#[test]
fn a_key_types_into_a_marked_word_and_keeps_it() {
    let (mut t, id) = open(vec![leaf(1, "ab"), leaf(2, "hello")]);
    let (s, c) = t.editable(id).unwrap();
    assert!(s.select(c, 0, caret(2, 3)));
    for (key, text) in [("x", "helxlo"), ("y", "helxylo")] {
        let at = t.selected_range().0 as u32;
        assert!(t.mark_existing(3, 3 + text.len() as u32 - 1));
        assert!(t.key_edit(crate::keymap::EditIntent::InsertText, &utf16(key), true, None));
        assert_eq!(t.platform.core(id).unwrap().text_string(), format!("ab\n{text}"));
        assert_eq!((t.selected_range(), t.has_marked_text()), ((at as u64 + 1, 0), false));
    }
    let b = poll(&mut t, id);
    assert_eq!((b.composing, b.selection), (None, caret(2, 5)));
}
#[test]
fn reverse_structural_edits_do_not_echo() {
    let (mut t, id) = open(vec![leaf(1, "汉"), leaf(2, "abc")]);
    let (s, c) = t.editable(id).unwrap();
    let sel = SurfaceSelection::Text {
        anchor: Point { leaf: 2, offset: 2 },
        head: Point { leaf: 1, offset: 0 },
    };
    assert!(s.select(c, 0, sel));
    for k in ["Enter", "Backspace", "Delete"] {
        key(&mut t, k)
    }
    t.insert_text(&utf16("x"), NS_NOT_FOUND, 0);
    t.apply_command(Some(Command::Paste), None);
    for m in [8, 9] {
        assert!(t.surface_key("z", "KeyZ", m, KeyFlavor::Apple))
    }
    let b = poll(&mut t, id);
    assert_eq!(b.selection, sel);
    assert!(b.mutations.is_empty());
    assert_eq!(b.intents.len(), 7);
    assert!(matches!(&b.intents[6].1, Intent::Key { mods: 9, .. }));
    assert_eq!(t.platform.core(id).unwrap().text_string(), "汉\nabc");
}
#[test]
fn graphemes_atoms_and_boundary() {
    let (mut t, id) = open(vec![
        leaf(1, "e\u{301}👩‍💻😀"),
        Leaf {
            id: 3,
            block: 1,
            text: None,
            line_break: false,
        },
        Leaf {
            block: 1,
            ..leaf(2, "z")
        },
    ]);
    for _ in 0..3 {
        key(&mut t, "ArrowRight")
    }
    assert_eq!(poll(&mut t, id).selection, caret(1, 9));
    key(&mut t, "ArrowRight");
    assert_eq!(poll(&mut t, id).selection, SurfaceSelection::Node(3));
    key(&mut t, "Delete");
    assert!(poll(&mut t, id).mutations.is_empty());
    key(&mut t, "ArrowLeft");
    for _ in 0..4 {
        key(&mut t, "Backspace")
    }
    let b = poll(&mut t, id);
    assert_eq!(
        b.mutations
            .iter()
            .map(|m| m.range.len())
            .collect::<Vec<_>>(),
        [2, 5, 2]
    );
    assert_eq!(b.intents.len(), 1);
}
#[test]
fn commit_reorders_while_typing() {
    let (mut t, id) = open(vec![leaf(1, "abc"), leaf(2, "z")]);
    let (s, c) = t.editable(id).unwrap();
    s.select(c, 0, caret(1, 2));
    t.insert_text(&utf16("我"), NS_NOT_FOUND, 0);
    let (s, c) = t.editable(id).unwrap();
    assert!(!s.commit(c, 0, vec![leaf(1, "x")]));
    assert!(s.commit(c, 0, vec![leaf(2, "z"), leaf(1, "!abc")]));
    assert_eq!(c.text_string(), "z\n!ab我c");
    assert_eq!(s.selection(c), caret(1, 4));
    assert_eq!(s.poll(c).unwrap().mutations[0].range, 3..3);
    assert!(s.select(c, 0, caret(1, 3)));
    assert_eq!(s.selection(c), caret(1, 4));
    assert!(s.commit(c, 1, vec![leaf(2, "z"), leaf(1, "!ab我c")]));
    assert!(!s.commit(c, 0, vec![leaf(1, "abc")]));
}
#[test]
fn visual_movement_geometry_and_long_document() {
    let (mut t, id) = open(vec![
        leaf(1, "abc"),
        leaf(2, "def"),
        leaf(3, &"字".repeat(100000)),
    ]);
    let (s, c) = t.editable(id).unwrap();
    s.layout(c, monospace(&c.text(), 10., 20., &[]));
    s.select(c, 0, caret(1, 2));
    key(&mut t, "ArrowDown");
    assert_eq!(poll(&mut t, id).selection, caret(2, 2));
    let (s, c) = t.editable(id).unwrap();
    assert_eq!(s.leaf_rects(c, 2, 0..2)[0].w, 20.);
    assert_eq!(
        s.hit_test(c, 20., 25.),
        Some(Ok(Point { leaf: 2, offset: 2 }))
    );
    key(&mut t, "ArrowUp");
    assert_eq!(poll(&mut t, id).selection, caret(1, 2));
}

#[test]
fn inline_boundary_ownership_and_no_selection_feedback() {
    let (mut t, id) = open(vec![
        leaf(1, "ab"),
        Leaf {
            block: 1,
            ..leaf(2, "cd")
        },
    ]);
    let (s, c) = t.editable(id).unwrap();
    s.select(c, 0, caret(2, 0));
    s.poll(c).unwrap();
    assert!(s.select(c, 0, caret(2, 0)));
    assert!(s.poll(c).is_none());
    key(&mut t, "Backspace");
    let b = poll(&mut t, id);
    assert!(b.mutations.is_empty());
    assert_eq!(b.intents.len(), 1);
    key(&mut t, "Delete");
    let b = poll(&mut t, id);
    assert_eq!(b.mutations[0].leaf, 2);
    assert_eq!(b.mutations[0].range, 0..1);
    let (s, c) = t.editable(id).unwrap();
    assert!(!s.acknowledge(c, 1, &[(2, utf16("cd"))]));
    assert!(s.acknowledge(c, 1, &[(2, utf16("d"))]));
    let sel = SurfaceSelection::Text {
        anchor: Point { leaf: 2, offset: 0 },
        head: Point { leaf: 1, offset: 1 },
    };
    assert!(s.select(c, 1, sel));
    assert_eq!(s.selection(c), sel);
}

#[test]
fn selection_words_lines_and_history_are_independent_of_local_undo() {
    let (mut t, id) = open(vec![leaf(1, "one two"), leaf(2, "three")]);
    let (s, c) = t.editable(id).unwrap();
    s.layout(c, monospace(&c.text(), 10., 20., &[4]));
    t.surface_key("ArrowRight", "ArrowRight", 4, KeyFlavor::Apple);
    assert_eq!(poll(&mut t, id).selection, caret(1, 3));
    t.surface_key("ArrowRight", "ArrowRight", 8, KeyFlavor::Apple);
    assert_eq!(poll(&mut t, id).selection, caret(1, 4));
    t.surface_key("ArrowRight", "ArrowRight", 2, KeyFlavor::Other);
    assert_eq!(poll(&mut t, id).selection, caret(1, 7));
    t.surface_key("ArrowRight", "ArrowRight", 2, KeyFlavor::Other);
    assert_eq!(poll(&mut t, id).selection, caret(2, 5));
    let (s, c) = t.editable(id).unwrap();
    assert!(s.commit(c, 0, vec![leaf(1, "one two"), leaf(2, "")]));
    assert_eq!(c.text_string(), "one two\n");
    assert!(s.commit(c, 0, vec![leaf(1, "one two"), leaf(2, "three")]));
    assert_eq!(c.text_string(), "one two\nthree");
    assert!(s.poll(c).is_none());
}

#[test]
fn stale_commit_during_composition_never_replays_over_marked_text() {
    let (mut t, id) = open(vec![leaf(1, "abc"), leaf(2, "d")]);
    let (s, c) = t.editable(id).unwrap();
    s.select(c, 0, caret(1, 1));
    t.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
    let (s, c) = t.editable(id).unwrap();
    assert!(!s.commit(c, 0, vec![leaf(1, "Z"), leaf(2, "d")]));
    assert!(!c.has_pending_rewrite());
    assert!(s.commit(c, 0, vec![leaf(1, "abc"), leaf(2, "dd")]));
    assert_eq!(t.marked_range(), (1, 2));
    t.insert_text(&utf16("你"), NS_NOT_FOUND, 0);
    assert_eq!(t.platform.core(id).unwrap().text_string(), "a你bc\ndd");
}

#[test]
fn a_commit_writes_over_a_word_that_is_only_marked() {
    let (mut t, id) = open(vec![leaf(1, "hello")]);
    assert!(t.mark_existing(0, 5));
    let (s, c) = t.editable(id).unwrap();
    assert!(s.commit(c, 0, vec![leaf(1, "")]));
    assert_eq!((c.text_string().as_str(), c.has_marked_text()), ("", false));

    let (mut t, id) = open(vec![leaf(1, "word")]);
    assert!(t.mark_existing(0, 4));
    let (s, c) = t.editable(id).unwrap();
    let rev = c.text_revision();
    assert!(s.commit(c, 0, vec![leaf(1, "wo"), inline(2, 1, "rd")]));
    assert_eq!((c.marked_range(), c.text_revision()), (None, rev));
    t.unmark_text();
    assert_eq!(text_of(&t, id), "word");
}

#[test]
fn a_commit_draws_other_blocks_around_a_composition() {
    let (mut t, id) = open(vec![leaf(1, "one"), leaf(2, "two"), leaf(3, "abc"), leaf(4, "four"), leaf(5, "five")]);
    let (s, c) = t.editable(id).unwrap();
    s.select(c, 0, caret(3, 1));
    t.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
    let (s, c) = t.editable(id).unwrap();
    // Scrolled: blocks go and come on both sides at once.
    assert!(s.commit(c, 0, vec![leaf(9, "nine"), leaf(2, "two"), leaf(3, "abc"), leaf(6, "six"), leaf(7, "ab")]));
    assert_eq!(c.text_string(), "nine\ntwo\nanibc\nsix\nab");
    assert_eq!(s.selection(c), caret(3, 3));
    let edit = s.poll(c).unwrap().mutations;
    assert_eq!((edit[0].leaf, edit[0].range.clone()), (3, 1..1));
    assert!(s.commit(c, 0, vec![leaf(3, "abc")]));
    assert_eq!(c.text_string(), "anibc");
    // Not when the text of the composition itself is another one, and then nothing changes.
    assert!(!s.commit(c, 0, vec![leaf(8, "x"), leaf(3, "abcd"), leaf(4, "y")]));
    assert_eq!(c.text_string(), "anibc");
    // Nor when that text is under another id.
    assert!(!s.commit(c, 0, vec![leaf(8, "x"), leaf(7, "abc"), leaf(4, "y")]));
    assert_eq!((c.text_string().as_str(), c.composed()), ("anibc", Some(1..3)));
    assert!(s.commit(c, 0, vec![leaf(8, "ab"), leaf(3, "abc"), leaf(4, "bc")]));
    t.set_marked_text(&utf16("nih"), 3, 0, NS_NOT_FOUND, 0);
    assert_eq!(t.platform.core(id).unwrap().text_string(), "ab\nanihbc\nbc");
    t.insert_text(&utf16("你"), NS_NOT_FOUND, 0);
    assert_eq!(t.platform.core(id).unwrap().text_string(), "ab\na你bc\nbc");
    let (s, c) = t.editable(id).unwrap();
    assert_eq!(s.selection(c), caret(3, 2));
}

#[test]
fn programmatic_offsets_survive_poll_geometry_and_rebase() {
    for cluster in ["e\u{301}", "😀", "👩‍💻"] {
        let text = format!("abc{cluster}z");
        for offset in 4..3 + utf16(cluster).len() as u32 {
            let (mut t, id) = open(vec![leaf(1, &text)]);
            let (s, c) = t.editable(id).unwrap();
            let reverse = |shift| SurfaceSelection::Text {
                anchor: Point {
                    leaf: 1,
                    offset: offset + shift,
                },
                head: Point {
                    leaf: 1,
                    offset: 1 + shift,
                },
            };
            assert!(s.select(c, 0, reverse(0)));
            assert_eq!(s.poll(c).unwrap().selection, reverse(0));
            assert!(s.select(c, 0, caret(1, offset)));
            s.layout(c, monospace(&c.text(), 10., 20., &[]));
            assert_eq!(c.caret_rect(offset).unwrap().x, 30.);
            assert_eq!(c.first_rect(offset..offset).unwrap().0.x, 30.);
            assert_eq!(s.selection(c), caret(1, offset));
            assert!(s.select(c, 0, caret(1, 0)));
            t.insert_text(&utf16("我"), NS_NOT_FOUND, 0);
            let (s, c) = t.editable(id).unwrap();
            assert!(s.select(c, 0, reverse(0)));
            assert_eq!(s.selection(c), reverse(1));
            assert!(s.commit(c, 0, vec![leaf(2, "字"), leaf(1, &format!("{text}!"))]));
            assert_eq!(s.poll(c).unwrap().selection, reverse(1));
        }
    }
}

#[test]
fn user_actions_respect_whole_graphemes_from_interior_offsets() {
    for cluster in ["e\u{301}", "😀", "👩‍💻"] {
        let end = 1 + utf16(cluster).len() as u32;
        for offset in 2..end {
            for action in ["ArrowLeft", "ArrowRight", "Backspace", "Delete", "字"] {
                let (mut t, id) = open(vec![leaf(1, &format!("a{cluster}z"))]);
                let (s, c) = t.editable(id).unwrap();
                assert!(s.select(c, 0, caret(1, offset)));
                s.layout(c, monospace(&c.text(), 10., 20., &[]));
                let x = c
                    .geometry()
                    .unwrap()
                    .caret_rect(offset, Affinity::Downstream)
                    .x;
                let hit = s.hit_test(c, x, 5.).unwrap().unwrap();
                assert!(
                    hit.offset == 1 || hit.offset == end,
                    "{cluster} {offset} {hit:?}"
                );
                key(&mut t, action);
                let b = poll(&mut t, id);
                match action {
                    "ArrowLeft" => assert_eq!(b.selection, caret(1, 1)),
                    "ArrowRight" => assert_eq!(b.selection, caret(1, end)),
                    "字" => assert_eq!(
                        t.platform.core(id).unwrap().text_string(),
                        format!("a字{cluster}z")
                    ),
                    _ => {
                        assert_eq!(b.mutations[0].range, 1..end);
                        assert_eq!(t.platform.core(id).unwrap().text_string(), "az");
                    }
                }
            }
        }
    }
}

#[test]
fn declarative_pairs_skip_delete_and_suppress_without_native_history() {
    let (mut main, id) = open(vec![leaf(1, "")]);
    main.insert_text(&utf16("「"), NS_NOT_FOUND, 0);
    assert_eq!(poll(&mut main, id).selection, caret(1, 1));
    main.insert_text(&utf16("」"), NS_NOT_FOUND, 0);
    let skipped = poll(&mut main, id);
    assert_eq!(skipped.selection, caret(1, 2));
    assert!(skipped.mutations.is_empty());
    key(&mut main, "ArrowLeft");
    key(&mut main, "Backspace");
    let removed = poll(&mut main, id);
    assert_eq!(removed.mutations[0].range, 0..2);
    main.editable(id).unwrap().0.rules.suppress_pairs = true;
    main.insert_text(&utf16("「"), NS_NOT_FOUND, 0);
    main.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
    main.insert_text(&utf16("你"), NS_NOT_FOUND, 0);
    let batch = poll(&mut main, id);
    assert_eq!(batch.mutations[0].insert, utf16("「"));
    assert_ne!(batch.mutations[1].composition & crate::COMP_START, 0);
    assert_ne!(batch.mutations[2].composition & crate::COMP_END, 0);
    let (_, core) = main.editable(id).unwrap();
    assert_eq!(core.text_string(), "「你");
    assert_eq!(core.undo_depth(), (0, 0));
}

#[test]
fn replacement_after_poll_retargets_pending_and_unpolled_edits() {
    let (mut t, id) = open(vec![leaf(1, "")]);
    t.insert_text(&utf16("a"), NS_NOT_FOUND, 0);
    let first = poll(&mut t, id);
    assert_eq!((first.rev, first.mutations[0].seq), (1, 0));
    t.editable(id).unwrap().0.transfer(false, vec![]);
    t.insert_text(&utf16("b"), NS_NOT_FOUND, 0);
    let (s, c) = t.editable(id).unwrap();
    s.transfer(true, vec![]);
    assert!(s.commit(c, 1, vec![leaf(2, "a")]));
    assert_eq!(c.text_string(), "ab");
    assert_eq!(s.pending_leaves().collect::<Vec<_>>(), [2]);
    assert_eq!(s.selection(c), caret(2, 2));
    let b = s.poll(c).unwrap();
    assert_eq!(b.rev, 2);
    assert_eq!(
        (b.intents[0].0, b.mutations[0].seq, b.intents[1].0),
        (0, 1, 2)
    );
    assert_eq!(b.mutations[0].leaf, 2);
    assert_eq!(b.mutations[0].range, 1..1);
    assert!(s.commit(c, 2, vec![leaf(2, "ab")]));
}

#[test]
fn replacement_replays_multiple_edits_and_rejects_atomic_target() {
    let (mut t, id) = open(vec![leaf(1, "x")]);
    for ch in ["a", "b"] {
        t.insert_text(&utf16(ch), NS_NOT_FOUND, 0);
    }
    let (s, c) = t.editable(id).unwrap();
    assert!(!s.commit(
        c,
        0,
        vec![Leaf {
            id: 2,
            block: 2,
            text: None,
            line_break: false,
        }]
    ));
    assert!(s.commit(c, 0, vec![leaf(3, "!x")]));
    assert_eq!(c.text_string(), "!abx");
    let b = s.poll(c).unwrap();
    assert_eq!(b.mutations[1].range, 2..2);
    assert_eq!(b.mutations[1].leaf, 3);
}

#[test]
fn replacement_cannot_split_a_pending_deletion_across_leaves() {
    let (mut t, id) = open(vec![leaf(1, "abcd")]);
    let (s, c) = t.editable(id).unwrap();
    assert!(s.select(
        c,
        0,
        SurfaceSelection::Text {
            anchor: Point { leaf: 1, offset: 1 },
            head: Point { leaf: 1, offset: 3 }
        }
    ));
    key(&mut t, "Backspace");
    let (s, c) = t.editable(id).unwrap();
    assert!(!s.commit(
        c,
        0,
        vec![
            leaf(2, "ab"),
            Leaf {
                block: 2,
                ..leaf(3, "cd")
            }
        ]
    ));
    assert_eq!(c.text_string(), "ad");
    assert_eq!(s.pending_leaves().collect::<Vec<_>>(), [1]);
    assert_eq!(s.poll(c).unwrap().mutations[0].leaf, 1);
}

#[test]
fn pointer_keeps_affinity_and_extends_by_initial_unit() {
    let (mut t, id) = open(vec![leaf(1, "one two"), leaf(2, "three")]);
    let (s, c) = t.editable(id).unwrap();
    s.layout(c, monospace(&c.text(), 10., 20., &[4]));
    assert!(s.select_at(c, 80., 5., 1, false));
    assert_eq!(
        (c.selection().focus, c.selection().affinity),
        (4, Affinity::Upstream)
    );
    assert!(s.select_at(c, 0., 61., 1, false));
    assert_eq!(
        (c.selection().focus, c.selection().affinity),
        (13, Affinity::Upstream)
    );
    assert!(s.select_at(c, 12., 25., 2, false));
    assert_eq!(c.selection().range(), 4..7);
    assert!(s.select_at(c, 8., 5., 1, true));
    assert_eq!((c.selection().anchor, c.selection().focus), (7, 0));
    assert!(s.select_at(c, 8., 5., 3, false));
    assert_eq!(c.selection().range(), 0..7);
    assert!(s.select_at(c, 8., 45., 3, true));
    assert_eq!(c.selection().range(), 0..13);
}

#[test]
fn pointer_drag_crosses_inline_objects_and_menu_uses_surface_history() {
    use crate::surface::{MENU_REDO, MENU_UNDO};
    let (mut t, id) = open(vec![
        leaf(1, "a"),
        Leaf {
            id: 2,
            block: 1,
            text: None,
            line_break: false,
        },
        Leaf {
            block: 1,
            ..leaf(3, "b")
        },
    ]);
    let (s, c) = t.editable(id).unwrap();
    s.layout(c, monospace(&c.text(), 10., 20., &[]));
    assert!(s.select_at(c, 12., 5., 1, false));
    assert_eq!(s.selection(c), SurfaceSelection::Node(2));
    assert!(s.select_at(c, 0., 5., 1, false));
    assert!(s.select_at(c, 19., 5., 1, true));
    assert_eq!(c.selection().range(), 0..2);
    assert!(matches!(s.selection(c), SurfaceSelection::Text { .. }));
    s.can_undo = true;
    assert_eq!(t.menu_state(false) & (MENU_UNDO | MENU_REDO), MENU_UNDO);
    let (s, _) = t.editable(id).unwrap();
    s.can_undo = false;
    s.can_redo = true;
    assert_eq!(t.menu_state(false) & (MENU_UNDO | MENU_REDO), MENU_REDO);
}

#[test]
fn commit_rebases_queued_beforeinput_intents_when_multi_run_leaves_replace() {
    let (mut t, id) = open(vec![
        Leaf { block: 1, ..leaf(1, "pre ") },
        Leaf { block: 1, ..leaf(2, "hello") },
        Leaf { block: 1, ..leaf(3, " post") },
    ]);
    {
        let (s, c) = t.editable(id).unwrap();
        let end = Point { leaf: 3, offset: 5 };
        assert!(s.select(c, 0, SurfaceSelection::Text { anchor: end, head: end }));
        let _ = s.poll(c);
    }
    key(&mut t, "Enter");
    let (s, c) = t.editable(id).unwrap();
    assert!(s.commit(
        c,
        0,
        vec![
            Leaf { block: 1, ..leaf(4, "pre ") },
            Leaf { block: 1, ..leaf(5, "hello") },
            Leaf { block: 1, ..leaf(6, " post") },
        ],
    ));
    let batch = s.poll(c).expect("queued Enter intent survives commit");
    assert_eq!(
        batch.selection,
        SurfaceSelection::Text {
            anchor: Point { leaf: 6, offset: 5 },
            head: Point { leaf: 6, offset: 5 },
        }
    );
    assert_eq!(
        batch.intents,
        vec![(
            0,
            Intent::BeforeInput {
                input_type: "insertParagraph",
                data: None,
                range: Some([Point { leaf: 6, offset: 5 }, Point { leaf: 6, offset: 5 }]),
            }
        )]
    );
}

#[test]
fn ssot_waits_for_commit() {
    let (mut t, id) = open(vec![leaf(1, "ab")]);
    let (s, c) = t.editable(id).unwrap();
    s.rules.ssot = true;
    assert!(s.select(c, 0, caret(1, 1)));
    t.insert_text(&utf16("「"), NS_NOT_FOUND, 0);
    key(&mut t, "Backspace");
    key(&mut t, "Delete");
    t.insert_text(&utf16("你好"), 0, 1);
    let b = poll(&mut t, id);
    assert!(b.mutations.is_empty());
    assert_eq!(b.intents.len(), 4);
    assert!(b.intents.windows(2).all(|w| w[0].0 < w[1].0));
    let expected = [
        ("insertText", Some("「")),
        ("deleteContentBackward", None),
        ("deleteContentForward", None),
        ("insertReplacementText", Some("你好")),
    ];
    for ((_, intent), pair) in b.intents.iter().zip(expected) {
        let Intent::BeforeInput { input_type, data, .. } = intent else { panic!() };
        assert_eq!((*input_type, data.as_deref()), pair);
    }
    // What the system replaces is the first letter, and not where the caret is.
    let Intent::BeforeInput { range, .. } = &b.intents[3].1 else { panic!() };
    assert_eq!(*range, Some([Point { leaf: 1, offset: 0 }, Point { leaf: 1, offset: 1 }]));
    let (s, c) = t.editable(id).unwrap();
    assert!(s.pending.is_empty());
    assert_eq!(c.text_string(), "ab");
    assert!(s.commit(c, b.rev, vec![leaf(1, "你好b")]));
    assert_eq!(c.text_string(), "你好b");
}

#[test]
fn ssot_composition_stays_local() {
    let (mut t, id) = open(vec![leaf(1, "")]);
    t.editable(id).unwrap().0.rules.ssot = true;
    t.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
    assert_eq!(t.marked_range(), (0, 2));
    assert_eq!(t.attributed_substring(0, 2).unwrap().0, utf16("ni"));
    let b = poll(&mut t, id);
    assert!(b.intents.is_empty());
    assert_eq!(b.composing, Some((1, 0..2)));
    t.insert_text(&utf16("你"), NS_NOT_FOUND, 0);
    let b = poll(&mut t, id);
    assert!(b.intents.is_empty());
    assert_eq!(b.composing, None);
    assert_eq!(b.mutations[0].insert, utf16("你"));
}

#[test]
fn ssot_select_all_command_forwards_key_intent() {
    let (mut t, id) = open(vec![leaf(1, "hello")]);
    t.editable(id).unwrap().0.rules.ssot = true;
    t.do_command("selectAll:", None);
    t.do_command("copy:", None);
    t.do_command("cut:", None);
    let b = poll(&mut t, id);
    assert!(b.mutations.is_empty());
    assert_eq!(b.intents.len(), 3);
    assert!(matches!(
        &b.intents[0].1,
        Intent::Key { key, code, mods: 8 } if key == "a" && code == "KeyA"
    ));
    assert!(matches!(
        &b.intents[1].1,
        Intent::Key { key, code, mods: 8 } if key == "c" && code == "KeyC"
    ));
    assert!(matches!(
        &b.intents[2].1,
        Intent::BeforeInput { input_type: "deleteByCut", .. }
    ));
}

/// On iOS a rich surface is a session view over the same session: UIKit's insert, marked text and delete go
/// through the shared rich operations (leaf mutations, pairs), not a plain field's batch to T1.
#[test]
fn ios_uitextinput_edits_a_rich_surface_through_the_shared_session() {
    use crate::ios::{Traits, ViewKind};
    let (mut t, id) = open(vec![leaf(1, ""), leaf(2, "ab")]);
    t.ios_open(id, ViewKind::Editable, Traits::default());
    assert!(t.ios_can_become_first_responder(id));
    t.ios_insert_text(id, &utf16("「"));
    t.ios_set_marked_text(id, &utf16("ni"), 2, 0, &[]);
    assert_eq!(t.ios_snapshot(id).unwrap().marked, Some((1, 3)));
    t.ios_insert_text(id, &utf16("你"));
    t.ios_delete_backward(id);
    let b = poll(&mut t, id);
    assert_eq!(b.composing, None);
    // the pair rule held and every edit is a mutation of leaf 1
    assert!(b.mutations.iter().all(|m| m.leaf == 1), "{:?}", b.mutations);
    assert_eq!(t.editable(id).map(|(s, c)| s.leaf_text(c, 1)).unwrap(), Some(utf16("「」")));
    assert!(t.platform.poll().is_none(), "no plain-field batch for T1");
    assert!(t.ios.take_effects().iter().any(|e| matches!(e, crate::ios::IosEffect::MarkedChanged { sid } if *sid == id)));
    t.close_surface(id);
    assert!(t.ios_view(id).is_none());
}

/// AP-01: the system edit menu on a selection that spans two blocks. The edit belongs to the editor (an intent), it must
/// not reach `EditCore`, whose batches are in-leaf only (`capture` panicked inside UIKit's callback).
#[test]
fn ios_edit_menu_sends_cross_block_edits_to_the_editor() {
    use crate::{clipboard::{Clipboard, MemoryClipboard}, ios::{Traits, ViewKind}};
    for ssot in [false, true] {
        for (action, input_type) in [("cut:", "deleteByCut"), ("delete:", "deleteContentBackward"), ("paste:", "")] {
            let (mut t, id) = open(vec![leaf(1, "ab"), leaf(2, "cd")]);
            t.editable(id).unwrap().0.rules.ssot = ssot;
            t.ios_open(id, ViewKind::Editable, Traits::default());
            t.ios_set_selected_range(id, 1, 4, Affinity::Downstream);
            let mut clipboard = MemoryClipboard::default();
            clipboard.write_text(&utf16("x\ny"));
            assert!(t.ios_can_perform(id, action, true), "{action}");
            assert!(t.ios_perform(id, action, &mut clipboard), "{action}");
            let b = poll(&mut t, id);
            assert!(b.mutations.is_empty(), "{action}: {:?}", b.mutations);
            assert_eq!(b.intents.len(), 1, "{action}");
            match &b.intents[0].1 {
                Intent::BeforeInput { input_type: it, range, .. } => {
                    assert_eq!(*it, input_type);
                    assert_eq!(*range, Some([Point { leaf: 1, offset: 1 }, Point { leaf: 2, offset: 1 }]));
                }
                Intent::Paste(items) => {
                    assert_eq!(action, "paste:");
                    assert_eq!(items[0].data, "x\ny");
                }
                other => panic!("{action}: {other:?}"),
            }
            assert_eq!(t.platform.core(id).unwrap().text_string(), "ab\ncd");
        }
    }
}

/// AP-01: undo and redo in the iOS menu are the editor's history, not `EditCore`'s own stack.
#[test]
fn ios_edit_menu_undo_follows_the_editor_history() {
    use crate::{clipboard::MemoryClipboard, ios::{Traits, ViewKind}};
    let (mut t, id) = open(vec![leaf(1, "ab"), leaf(2, "cd")]);
    t.ios_open(id, ViewKind::Editable, Traits::default());
    let mut clipboard = MemoryClipboard::default();
    // a local edit fills EditCore's stack; the editor reports no history yet
    t.ios_insert_text(id, &utf16("k"));
    poll(&mut t, id);
    assert!(!t.ios_can_perform(id, "undo:", true));
    assert!(!t.ios_perform(id, "undo:", &mut clipboard));
    let s = t.editable(id).unwrap().0;
    (s.can_undo, s.can_redo) = (true, true);
    for (action, input_type) in [("undo:", "historyUndo"), ("redo:", "historyRedo")] {
        assert!(t.ios_can_perform(id, action, true), "{action}");
        assert!(t.ios_perform(id, action, &mut clipboard), "{action}");
        let b = poll(&mut t, id);
        assert!(b.mutations.is_empty(), "{action}");
        assert!(matches!(&b.intents[..], [(_, Intent::BeforeInput { input_type: it, .. })] if *it == input_type), "{action}");
    }
    assert_eq!(t.platform.core(id).unwrap().text_string(), "kab\ncd");
    // the selection items keep iOS's rules: a caret offers "select", a full selection no longer offers "select all"
    assert!(t.ios_can_perform(id, "select:", true) && !t.ios_can_perform(id, "copy:", true));
    assert!(t.ios_perform(id, "select:", &mut clipboard));
    let sel = t.platform.core(id).unwrap().selection();
    assert_eq!((sel.start(), sel.end()), (0, 3));
    assert!(t.ios_can_perform(id, "copy:", true) && t.ios_can_perform(id, "selectAll:", true));
    t.ios_set_selected_range(id, 0, 6, Affinity::Downstream);
    assert!(!t.ios_can_perform(id, "selectAll:", true));
}

#[test]
fn ssot_intent_commits_one_leaf_without_a_local_echo() {
    let (mut t, id) = open(vec![leaf(1, "ab"), leaf(2, "cd")]);
    let (s, c) = t.editable(id).unwrap();
    s.rules.ssot = true;
    assert!(s.select(c, 0, caret(1, 1)));
    t.insert_text(&utf16("k"), NS_NOT_FOUND, 0);
    let b = poll(&mut t, id);
    assert_eq!(b.intents.len(), 1);
    assert!(b.mutations.is_empty());
    let (s, c) = t.editable(id).unwrap();
    assert!(s.acknowledge(c, b.rev, &[(1, utf16("akb"))]));
    assert_eq!(s.selection(c), caret(1, 2));
    assert_eq!(s.leaf_text(c, 2), Some(utf16("cd")));
    assert!(s.poll(c).is_none());
    assert!(s.acknowledge(c, b.rev, &[(1, utf16("ab"))]));
    assert_eq!(c.text_string(), "ab\ncd");
    assert_eq!(s.selection(c), caret(1, 1));
}
#[test]
fn shift_tab_reaches_the_editor_as_a_backward_tab() {
    let (mut t, id) = open(vec![leaf(1, "a")]);
    // The platform's selector and a key event both keep the direction.
    t.apply_command(crate::keymap::EditIntent::InsertBacktab.command(), None);
    assert!(t.surface_key("Tab", "Tab", crate::keymap::SHIFT, KeyFlavor::Other));
    let b = poll(&mut t, id);
    assert_eq!(b.intents.len(), 2);
    for (_, i) in &b.intents {
        assert!(matches!(i, Intent::Key { key, mods: crate::keymap::SHIFT, .. } if key == "Tab"), "{i:?}");
    }
    assert_eq!(t.platform.core(id).unwrap().text_string(), "a");
}
#[test]
fn the_caret_passes_a_line_break_like_a_character() {
    let at = |id, text| Leaf { block: 1, ..leaf(id, text) };
    let (mut t, id) = open(vec![
        at(1, "ab"),
        Leaf { id: 2, block: 1, text: None, line_break: true },
        at(3, ""),
        Leaf { id: 4, block: 1, text: None, line_break: true },
        at(5, "cd"),
    ]);
    let seen: Vec<_> = (0..5).map(|_| { key(&mut t, "ArrowRight"); poll(&mut t, id).selection }).collect();
    assert_eq!(seen, [caret(1, 1), caret(1, 2), caret(3, 0), caret(5, 0), caret(5, 1)]);
    key(&mut t, "ArrowLeft");
    key(&mut t, "ArrowLeft");
    assert_eq!(poll(&mut t, id).selection, caret(3, 0));
    key(&mut t, "Backspace");
    let b = poll(&mut t, id);
    assert!(b.mutations.is_empty());
    assert!(matches!(b.intents[0].1, Intent::BeforeInput { input_type: "deleteContentBackward", .. }));
}

#[test]
fn moves_to_the_ends_of_the_document_go_to_its_owner() {
    let (mut t, id) = open(vec![leaf(1, "hello")]);
    t.editable(id).unwrap().0.rules.ssot = true;
    t.do_command("moveToEndOfDocument:", None);
    t.do_command("moveToBeginningOfDocumentAndModifySelection:", None);
    assert!(t.editable(id).unwrap().0.take_typed());
    let b = poll(&mut t, id);
    let keys: Vec<_> = b.intents.iter().map(|(_, i)| match i {
        Intent::Key { key, mods, .. } => (key.as_str(), *mods),
        _ => panic!("{i:?}"),
    }).collect();
    assert_eq!(keys, [("End", 2), ("Home", 3)]);
}

/// The press is where the user saw it, whatever the document shows there by the time it handles the press.
#[test]
fn a_press_keeps_its_place_while_the_document_changes() {
    let (mut t, id) = open(vec![leaf(1, "ab"), leaf(2, "cdef")]);
    let to_window = crate::Affine2::translate(100., 50.);
    let clip = crate::geometry::Rect::new(100., 50., 200., 200.);
    t.set_transform(id, crate::FieldTransform { to_window, clip, visible: true, ..Default::default() });
    let show = |t: &mut MainEditState| {
        let (s, c) = t.editable(id).unwrap();
        s.layout(c, monospace(&c.text(), 10., 20., &[]));
    };
    show(&mut t);
    assert!(!t.press_at(90., 75., true), "outside");
    assert!(t.press_at(121., 75., true));
    assert!(t.press_at(131., 75., false));
    assert!(t.keep_range(id, 1, 5, true));
    let (s, c) = t.editable(id).unwrap();
    assert!(s.commit(c, 0, vec![leaf(3, "new"), leaf(1, "ab"), leaf(2, "XYcdef")]));
    show(&mut t);
    for offset in [4, 5] {
        t.press_comes(id, if offset == 4 { 121. } else { 131. }, 75.);
        let (s, c) = t.editable(id).unwrap();
        assert!(s.select_at(c, 21., 25., 1, false));
        assert_eq!(s.selection(c), caret(2, offset));
    }
    t.ios_open(id, crate::ios::ViewKind::Editable, Default::default());
    t.select_kept(id, Affinity::Downstream);
    let (s, c) = t.editable(id).unwrap();
    let (anchor, head) = (Point { leaf: 1, offset: 1 }, Point { leaf: 2, offset: 4 });
    assert_eq!(s.selection(c), SurfaceSelection::Text { anchor, head });
    // One that nobody kept is where it is now.
    t.press_comes(id, 121., 75.);
    let (s, c) = t.editable(id).unwrap();
    assert!(s.select_at(c, 21., 25., 1, false));
    assert_eq!(s.selection(c), caret(1, 2));
    // A press that something else took is forgotten.
    assert!(t.press_at(121., 75., true) && t.press_at(121., 95., true));
    t.press_comes(id, 121., 75.);
    assert!(t.editable(id).unwrap().0.press.is_none());
}

/// Until the renderer has a word that the input method committed, the caret it sends is from before the keys after it.
#[test]
fn a_committed_word_counts_as_typed_text() {
    let (mut s, id) = open(vec![leaf(1, "ab")]);
    s.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
    assert!(!s.editable(id).unwrap().0.has_typed());
    s.insert_text(&utf16("你"), NS_NOT_FOUND, 0);
    assert!(s.editable(id).unwrap().0.has_typed());
}

/// Up, then text that the document takes, then Down: Down keeps to where the text ended, not to where Up was.
#[test]
fn text_that_the_document_takes_starts_a_new_column() {
    let (mut t, sid) = open(vec![leaf(1, "ab"), leaf(2, "abcdef")]);
    let show = |t: &mut MainEditState, first: &str, at: SurfaceSelection| {
        let (s, c) = t.editable(sid).unwrap();
        let rev = s.rev();
        assert!(s.commit(c, rev, vec![leaf(1, first), leaf(2, "abcdef")]));
        assert!(s.select(c, rev, at));
        s.layout(c, monospace(&c.text(), 10., 20., &[]));
    };
    show(&mut t, "ab", caret(2, 2));
    key(&mut t, "ArrowUp");
    let (s, _) = t.editable(sid).unwrap();
    s.rules.ssot = true;
    t.insert_text(&utf16("cd"), NS_NOT_FOUND, 0);
    let batch = poll(&mut t, sid);
    assert_eq!(batch.intents.len(), 1);
    show(&mut t, "abcd", caret(1, 4));
    key(&mut t, "ArrowDown");
    let (s, c) = t.editable(sid).unwrap();
    assert_eq!(s.selection(c), caret(2, 4));
}

/// The intents of the next batch: input type, text and range (leaf and offset of both ends).
fn before_inputs(t: &mut MainEditState, id: u64) -> Vec<(&'static str, Option<String>, [(i64, u32); 2])> {
    let b = poll(t, id);
    assert!(b.mutations.is_empty(), "{:?}", b.mutations);
    b.intents
        .into_iter()
        .map(|(_, i)| match i {
            Intent::BeforeInput { input_type, data, range: Some(r) } => (input_type, data, r.map(|p| (p.leaf, p.offset))),
            other => panic!("{other:?}"),
        })
        .collect()
}

/// ED-01: the system says which text it corrects. That range reaches the editor whatever is selected.
#[test]
fn a_replacement_keeps_its_own_range() {
    use crate::ios::{Traits, ViewKind};
    let at = |id, text| Leaf { block: 1, ..leaf(id, text) };
    // "teh" is one leaf, or has a style of its own from the second letter; "😀" is two units, and half of it is not a range.
    for (leaves, at, want) in [
        (vec![at(1, "teh cat")], 0..3u32, [(1, 0), (1, 3)]),
        (vec![at(1, "t"), at(2, "eh"), at(3, " cat")], 0..3, [(1, 0), (2, 2)]),
        (vec![at(1, "x😀 cat")], 2..3, [(1, 1), (1, 3)]),
        (vec![at(1, "teh cat"), leaf(2, "dog")], 5..9, [(1, 5), (2, 1)]),
    ] {
        for ios in [false, true] {
            for selection in [4..7, 7..7] {
                let (mut t, id) = open(leaves.clone());
                t.editable(id).unwrap().0.rules.ssot = true;
                if ios {
                    t.ios_open(id, ViewKind::Editable, Traits::default());
                }
                t.set_selected_range(selection.start, selection.end);
                for text in ["the", ""] {
                    if ios {
                        t.ios_replace(id, at.start.into(), at.end.into(), &utf16(text));
                    } else {
                        t.insert_text(&utf16(text), at.start.into(), (at.end - at.start).into());
                    }
                    assert_eq!(before_inputs(&mut t, id), [("insertReplacementText", Some(text.to_owned()), want)]);
                }
            }
        }
    }
    // Text for the selection is typed text, also when the system names the range.
    let (mut t, id) = open(vec![leaf(1, "teh cat")]);
    t.editable(id).unwrap().0.rules.ssot = true;
    t.set_selected_range(4, 7);
    t.insert_text(&utf16("dog"), 4, 3);
    assert_eq!(before_inputs(&mut t, id), [("insertText", Some("dog".into()), [(1, 4), (1, 7)])]);
}

/// A range at an image that no text is beside cannot be told to the editor: refused, and not the selection instead.
#[test]
fn a_replacement_without_text_around_it_is_refused() {
    let (mut t, id) = open(vec![Leaf { id: 1, block: 1, text: None, line_break: false }, leaf(2, "ab")]);
    t.editable(id).unwrap().0.rules.ssot = true;
    t.set_selected_range(3, 3);
    t.begin_key();
    t.insert_text(&utf16("x"), 0, 1);
    assert_eq!(t.end_key(), 1, "the key is not typed as well");
    assert!(t.editable(id).unwrap().0.intents.is_empty());
}

/// ED-02: deleting to an end of the line says which text that is. The line is as the text is laid out, or up to the line break.
#[test]
fn a_line_deletion_has_the_range_of_the_line() {
    let at = |id, text| Leaf { block: 1, ..leaf(id, text) };
    let code = || vec![at(1, "abc\nd"), at(2, "ef\nghi")];
    let broken = || vec![at(1, "ab"), Leaf { id: 2, block: 1, text: None, line_break: true }, at(3, "cd")];
    let (back, fwd) = ("deleteToBeginningOfLine:", "deleteToEndOfLine:");
    let (hard_back, hard_fwd) = ("deleteToBeginningOfParagraph:", "deleteToEndOfParagraph:");
    for (leaves, breaks, caret, selector, input_type, want) in [
        // the middle, the start and the end of a line; a line of two styles
        (code(), vec![4, 8], 6, back, "deleteSoftLineBackward", [(1, 4), (2, 1)]),
        (code(), vec![4, 8], 6, fwd, "deleteSoftLineForward", [(2, 1), (2, 2)]),
        (code(), vec![4, 8], 4, back, "deleteSoftLineBackward", [(1, 4), (1, 4)]),
        (code(), vec![4, 8], 7, fwd, "deleteSoftLineForward", [(2, 2), (2, 2)]),
        (code(), vec![4, 8], 6, hard_back, "deleteHardLineBackward", [(1, 4), (2, 1)]),
        (code(), vec![4, 8], 6, hard_fwd, "deleteHardLineForward", [(2, 1), (2, 2)]),
        // at an end of the line the paragraph commands take the line break itself
        (code(), vec![4, 8], 4, hard_back, "deleteHardLineBackward", [(1, 3), (1, 4)]),
        (code(), vec![4, 8], 7, hard_fwd, "deleteHardLineForward", [(2, 2), (2, 3)]),
        // wrapped after "one "
        (vec![leaf(1, "one two")], vec![4], 6, back, "deleteSoftLineBackward", [(1, 4), (1, 6)]),
        (vec![leaf(1, "one two")], vec![4], 2, fwd, "deleteSoftLineForward", [(1, 2), (1, 4)]),
        (vec![leaf(1, "one two")], vec![4], 6, hard_back, "deleteHardLineBackward", [(1, 0), (1, 6)]),
        // a line break of the paragraph ends the line in both ways
        (broken(), vec![3], 4, back, "deleteSoftLineBackward", [(3, 0), (3, 1)]),
        (broken(), vec![3], 1, fwd, "deleteSoftLineForward", [(1, 1), (1, 2)]),
        (broken(), vec![3], 4, hard_back, "deleteHardLineBackward", [(3, 0), (3, 1)]),
        (broken(), vec![3], 1, hard_fwd, "deleteHardLineForward", [(1, 1), (1, 2)]),
        // the end of a block
        (vec![leaf(1, "ab"), leaf(2, "cd")], vec![3], 3, hard_back, "deleteHardLineBackward", [(1, 2), (2, 0)]),
    ] {
        let (mut t, id) = open(leaves);
        let (s, c) = t.editable(id).unwrap();
        s.rules.ssot = true;
        s.layout(c, monospace(&c.text(), 10., 20., &breaks));
        t.set_selected_range(caret, caret);
        assert!(t.do_command(selector, None));
        assert_eq!(before_inputs(&mut t, id), [(input_type, None, want)], "{selector} at {caret}");
    }
    // With a selection it is the selection that goes, in both directions.
    for (a, b) in [(1, 6), (6, 1)] {
        let (mut t, id) = open(code());
        t.editable(id).unwrap().0.rules.ssot = true;
        t.set_selected_range(a, b);
        t.do_command(back, None);
        let p = |at| if at == 1 { (1, 1) } else { (2, 1) };
        assert_eq!(before_inputs(&mut t, id), [("deleteContentBackward", None, [p(a), p(b)])]);
    }
}

/// ED-04: Windows makes the composition larger than one leaf. It is refused before the text or the composition changes.
#[test]
fn a_composition_does_not_grow_over_two_leaves() {
    for ssot in [false, true] {
        let (mut t, id) = open(vec![leaf(1, "ab"), Leaf { block: 1, ..leaf(2, "cd") }]);
        t.editable(id).unwrap().0.rules.ssot = ssot;
        assert!(t.mark_existing(0, 2));
        assert!(!t.resize_preedit(0, 4));
        assert_eq!(t.marked_range(), (0, 2));
        assert!(t.resize_preedit(1, 2));
        assert_eq!(t.marked_range(), (1, 1));
        t.unmark_text();
        assert_eq!(t.platform.core(id).unwrap().text_string(), "abcd");
        // The next composition is as before.
        t.set_selected_range(1, 1);
        t.set_marked_text(&utf16("x"), 1, 0, NS_NOT_FOUND, 0);
        t.insert_text(&utf16("好"), NS_NOT_FOUND, 0);
        assert_eq!(t.platform.core(id).unwrap().text_string(), "a好bcd");
        assert!(poll(&mut t, id).mutations.iter().all(|m| m.leaf == 1));
    }
}

/// ED-04: `setText:` of iOS is for a field that is filled in; a document stays.
#[test]
fn setting_all_the_text_leaves_a_document_alone() {
    use crate::ios::{Traits, ViewKind};
    for ssot in [false, true] {
        let (mut t, id) = open(vec![leaf(1, "ab"), leaf(2, "cd")]);
        t.editable(id).unwrap().0.rules.ssot = ssot;
        t.ios_open(id, ViewKind::Editable, Traits::default());
        t.ios_set_text(id, &utf16("X"));
        assert_eq!(t.platform.core(id).unwrap().text_string(), "ab\ncd");
        let (s, c) = t.editable(id).unwrap();
        assert!(s.poll(c).is_none_or(|b| b.mutations.is_empty() && b.intents.is_empty()));
    }
}

/// Android deletes around the caret, over the end of a leaf: each side has its range, and the selection is not deleted instead.
#[test]
fn deleting_around_the_selection_has_the_ranges_of_both_sides() {
    let at = |id, text| Leaf { block: 1, ..leaf(id, text) };
    for (leaves, selection, (before, after), want) in [
        (vec![at(1, "ab"), at(2, "cd")], 3..3, (2, 0), vec![[(1, 1), (2, 1)]]),
        (vec![at(1, "ab"), at(2, "cd")], 1..1, (0, 2), vec![[(1, 1), (2, 1)]]),
        (vec![at(1, "ab"), at(2, "cd")], 2..3, (1, 1), vec![[(2, 1), (2, 2)], [(1, 1), (1, 2)]]),
        // the end of a block, and a grapheme of two units
        (vec![leaf(1, "ab"), leaf(2, "cd")], 3..3, (1, 0), vec![[(1, 2), (2, 0)]]),
        (vec![at(1, "a😀"), at(2, "cd")], 4..4, (2, 0), vec![[(1, 1), (2, 1)]]),
    ] {
        let (mut t, id) = open(leaves);
        t.editable(id).unwrap().0.rules.ssot = true;
        t.set_selected_range(selection.start, selection.end);
        assert!(t.delete_surrounding(before, after));
        let want: Vec<_> = want.into_iter().map(|r| ("deleteSurroundingText", None, r)).collect();
        assert_eq!(before_inputs(&mut t, id), want);
    }
    // The selection stays, with its direction: in one leaf, and when the editor does it.
    for leaves in [vec![at(1, "abcdef")], vec![at(1, "ab"), at(2, "cdef")]] {
        for (anchor, focus) in [(2, 4), (4, 2)] {
            let (mut t, id) = open(leaves.clone());
            t.editable(id).unwrap().0.rules.ssot = true;
            t.set_selected_range(anchor, focus);
            assert!(t.delete_surrounding(1, 1));
            let gone = if leaves.len() == 1 { 1 } else { 0 };
            let sel = t.platform.core(id).unwrap().selection();
            assert_eq!((sel.anchor, sel.focus), (anchor - gone, focus - gone));
        }
    }
}

/// Text that the system puts in the place of other text, nothing as well, takes the caret with it. In a field and in a document.
#[test]
fn a_replacement_takes_the_caret_to_its_place() {
    for text in ["the", ""] {
        for (anchor, focus) in [(4, 7), (7, 4), (7, 7)] {
            let mut t = MainEditState::new();
            let mut core = EditCore::default();
            core.set_value(&utf16("teh cat"));
            let field = t.platform.open(core);
            t.activate(field);
            t.set_selected_range(anchor, focus);
            t.insert_text(&utf16(text), 0, 3);
            let c = t.platform.core(field).unwrap();
            assert_eq!(c.text_string(), format!("{text} cat"));
            assert_eq!(c.selection().range(), text.len() as u32..text.len() as u32);

            // The editor has the same rule for this input type: "a replacement changes its own range" in engine.test.mjs.
            let (mut t, id) = open(vec![leaf(1, "teh cat")]);
            t.editable(id).unwrap().0.rules.ssot = true;
            t.set_selected_range(anchor, focus);
            t.insert_text(&utf16(text), 0, 3);
            assert_eq!(before_inputs(&mut t, id), [("insertReplacementText", Some(text.to_owned()), [(1, 0), (1, 3)])]);
        }
    }
}

/// ED-18: Return on the keyboard of iOS is `insertText("\n")`. It makes a paragraph, as the key of a keyboard does.
#[test]
fn a_line_break_that_is_typed_is_a_new_paragraph() {
    use crate::ios::{Traits, ViewKind};
    for ssot in [false, true] {
        for text in ["\n", "\r"] {
            let (mut t, id) = open(vec![leaf(1, "ab")]);
            t.editable(id).unwrap().0.rules.ssot = ssot;
            t.ios_open(id, ViewKind::Editable, Traits::default());
            t.set_selected_range(1, 1);
            t.ios_insert_text(id, &utf16(text));
            assert_eq!(before_inputs(&mut t, id), [("insertParagraph", Some(text.into()), [(1, 1), (1, 1)])]);
        }
    }
}

/// A document that is only read takes the selection and gives the copy; the editor is asked for no edit, by key, input method or command.
#[test]
fn a_read_only_document_asks_for_no_edit() {
    for ssot in [false, true] {
        let (mut t, id) = open(vec![leaf(1, "abc"), leaf(2, "文")]);
        t.editable(id).unwrap().0.rules.ssot = ssot;
        assert_eq!(t.active(), 1);
        t.platform.core_mut(id).unwrap().set_config(FieldConfig { multiline: true, read_only: true, ..Default::default() });
        assert_eq!(t.active(), 2);
        t.set_selected_range(1, 5);
        t.insert_text(&utf16("x"), NS_NOT_FOUND, 0);
        t.insert_text(&utf16("\n"), NS_NOT_FOUND, 0);
        t.insert_text(&utf16("é"), 0, 1);
        t.set_marked_text(&utf16("ni"), 2, 0, NS_NOT_FOUND, 0);
        assert!(!t.has_marked_text());
        t.delete_surrounding(1, 0);
        for cmd in [Command::InsertNewline, Command::Cut, Command::Paste, Command::Undo, Command::Redo, Command::Yank, Command::Transpose] {
            t.apply_command(Some(cmd), None);
        }
        key(&mut t, "Backspace");
        let b = poll(&mut t, id);
        assert!(b.mutations.is_empty() && b.intents.is_empty(), "{:?}", b.intents);
        assert_eq!(b.selection, SurfaceSelection::Text { anchor: Point { leaf: 1, offset: 1 }, head: Point { leaf: 2, offset: 1 } });
        // The program still changes it.
        let (s, c) = t.editable(id).unwrap();
        assert!(s.commit(c, 0, vec![leaf(1, "abcd"), leaf(2, "文")]));
        assert_eq!(c.text_string(), "abcd\n文");
    }
}
/// A document that belongs to its editor, with a selection from `anchor` to `head`.
fn selected(leaves: Vec<Leaf>, anchor: (i64, u32), head: (i64, u32)) -> (MainEditState, u64) {
    let (mut t, id) = open(leaves);
    let (s, c) = t.editable(id).unwrap();
    s.rules.ssot = true;
    assert!(s.select(c, 0, across(anchor, head)));
    s.poll(c);
    (t, id)
}
fn across(anchor: (i64, u32), head: (i64, u32)) -> SurfaceSelection {
    let at = |(leaf, offset)| Point { leaf, offset };
    SurfaceSelection::Text { anchor: at(anchor), head: at(head) }
}
fn inline(id: i64, block: i64, text: &str) -> Leaf {
    Leaf { block, ..leaf(id, text) }
}
fn mark(t: &mut MainEditState, text: &str) {
    t.set_marked_text(&utf16(text), text.len() as u64, 0, NS_NOT_FOUND, 0);
}
fn text_of(t: &MainEditState, id: u64) -> String {
    t.platform.core(id).unwrap().text_string()
}
/// What the mutations make of the leaves that the renderer has.
fn played(mut leaves: Vec<Leaf>, mutations: &[Mutation]) -> Vec<Leaf> {
    for m in mutations {
        let text = leaves.iter_mut().find(|l| l.id == m.leaf).unwrap().text.as_mut().unwrap();
        text.splice(m.range.start as usize..m.range.end as usize, m.insert.iter().copied());
    }
    leaves
}
type Case = (Vec<Leaf>, (i64, u32), (i64, u32), &'static str);
fn across_leaves() -> Vec<Case> {
    let atom = |id, block| Leaf { id, block, text: None, line_break: false };
    vec![
        // Bold next to plain text; from its end on; all of three leaves.
        (vec![inline(1, 1, "abc"), inline(2, 1, "def")], (1, 1), (2, 2), "aNIf"),
        (vec![inline(1, 1, "abc"), inline(2, 1, "def")], (1, 3), (2, 2), "abcNIf"),
        (vec![inline(1, 1, "ab"), inline(2, 1, "cd"), inline(3, 1, "ef")], (1, 0), (3, 2), "NI"),
        // Two paragraphs, and one between them.
        (vec![leaf(1, "abc"), leaf(2, "def")], (1, 1), (2, 2), "aNI\nf"),
        (vec![leaf(1, "abc"), leaf(2, "mid"), leaf(3, "def")], (1, 3), (3, 0), "abcNI\n\ndef"),
        // The word begins like what comes after it.
        (vec![inline(1, 1, "abN"), inline(2, 1, "NIx")], (1, 2), (2, 0), "abNINIx"),
        (vec![inline(1, 1, "ab"), atom(9, 1), inline(2, 1, "cd")], (1, 1), (2, 1), "aNI\u{fffc}d"),
    ]
}
#[test]
fn a_preedit_over_several_leaves_is_no_typed_text() {
    for (leaves, from, to, shown) in across_leaves() {
        for (anchor, head) in [(from, to), (to, from)] {
            for polled in [false, true] {
                let (mut t, id) = selected(leaves.clone(), anchor, head);
                let whole = text_of(&t, id);
                let mut sent = vec![];
                let mut step = |t: &mut MainEditState, all: bool| {
                    if !all && !polled { return None; }
                    let b = poll(t, id);
                    assert!(b.intents.is_empty(), "nothing is typed: {:?}", b.intents);
                    sent.extend(b.mutations);
                    let now = played(leaves.clone(), &sent);
                    let (s, c) = t.editable(id).unwrap();
                    for l in now.iter().filter(|l| l.text.is_some()) {
                        assert_eq!(s.leaf_text(c, l.id), l.text, "the renderer shows what the host has");
                    }
                    Some((b.selection, b.composing))
                };
                mark(&mut t, "N");
                step(&mut t, false);
                mark(&mut t, "NI");
                assert!(t.has_marked_text());
                assert_eq!(text_of(&t, id), shown);
                let (_, composing) = step(&mut t, true).unwrap();
                assert_eq!(composing.map(|(_, r)| r.len()), Some(2));
                // Cancelled: the text and both ends of the selection are back.
                mark(&mut t, "");
                assert!(!t.has_marked_text());
                assert_eq!(text_of(&t, id), whole);
                assert_eq!(step(&mut t, true).unwrap(), (across(anchor, head), None));
                assert_eq!(played(leaves.clone(), &sent).iter().map(|l| l.text.clone()).collect::<Vec<_>>(),
                    leaves.iter().map(|l| l.text.clone()).collect::<Vec<_>>());
            }
        }
    }
}
#[test]
fn a_render_cannot_split_a_live_word() {
    let (mut t, id) = selected(vec![leaf(1, "ab"), inline(2, 1, "cd")], (1, 0), (2, 2));
    mark(&mut t, "XY");
    let b = poll(&mut t, id);
    let (s, c) = t.editable(id).unwrap();
    let before = (c.rev(), c.marked().cloned(), s.selection(c), s.acknowledged, s.pending.len());
    assert!(!s.commit(c, b.rev, vec![leaf(1, "X"), inline(2, 1, "Y")]));
    assert_eq!((c.rev(), c.marked().cloned(), s.selection(c), s.acknowledged, s.pending.len()), before);
    assert_eq!(s.leaf_text(c, 1), Some(utf16("XY")));
    assert_eq!(s.leaf_text(c, 2), Some(vec![]));
    assert!(s.poll(c).is_none());
    let field = t.platform.open(EditCore::default());
    t.activate(field);
    assert!(!t.platform.core(id).unwrap().has_marked_text());

    let (mut t, id) = selected(vec![leaf(1, "ab")], (1, 0), (1, 2));
    mark(&mut t, "XY");
    let b = poll(&mut t, id);
    let (s, c) = t.editable(id).unwrap();
    assert!(!s.commit(c, b.rev, vec![leaf(1, "!X"), inline(2, 1, "Y")]));
    assert_eq!((c.text_string().as_str(), c.marked_range()), ("XY", Some(0..2)));
    assert!(s.commit(c, b.rev, vec![leaf(1, "!"), inline(2, 1, "XY")]));
    assert_eq!(c.marked_range(), Some(1..3));
}
#[test]
fn empty_leaves_keep_their_place_until_cancel() {
    for after in [false, true] {
        let leaves = vec![leaf(1, "ab"), inline(2, 1, "cd")];
        let (mut t, id) = selected(leaves.clone(), (1, 0), (2, 2));
        mark(&mut t, "Z");
        let b = poll(&mut t, id);
        let mut shown = played(leaves, &b.mutations);
        let mut render = shown.clone();
        render.insert(if after { 2 } else { 1 }, inline(3, 1, "!"));
        let (s, c) = t.editable(id).unwrap();
        assert_eq!(s.commit(c, b.rev, render.clone()), after);
        if after {
            shown = render;
        } else {
            render.insert(0, inline(4, 1, "?"));
            assert!(!s.commit(c, b.rev, render));
        }
        mark(&mut t, "");
        assert_eq!(text_of(&t, id), if after { "abcd!" } else { "abcd" });
        let cancel = poll(&mut t, id);
        assert_eq!(cancel.selection, across((1, 0), (2, 2)));
        let restored = played(shown, &cancel.mutations);
        assert_eq!(restored[0].text, Some(utf16("ab")));
        assert_eq!(restored[1].text, Some(utf16("cd")));
    }
}
/// The word is what the leaves had, but all of it is in the first now.
#[test]
fn a_word_like_the_text_it_replaces_keeps_its_leaves() {
    let (mut t, id) = selected(vec![leaf(1, "ab"), inline(2, 1, "cd")], (1, 0), (2, 2));
    mark(&mut t, "abcd");
    let b = poll(&mut t, id);
    let (s, c) = t.editable(id).unwrap();
    for render in [vec![leaf(1, "abcd")], vec![leaf(1, "ab"), inline(2, 1, "cd")]] {
        assert!(!s.commit(c, b.rev, render));
    }
    mark(&mut t, "");
    assert_eq!(text_of(&t, id), "abcd");
    let cancel = poll(&mut t, id);
    let restored = played(vec![leaf(1, "abcd"), inline(2, 1, "")], &cancel.mutations);
    assert_eq!([&restored[0], &restored[1]].map(|l| l.text.clone().unwrap()), [utf16("ab"), utf16("cd")]);
}
#[test]
fn a_preedit_across_leaves_replaces_whole_graphemes() {
    let (mut t, id) = open(vec![leaf(1, "😀"), inline(2, 1, "bc")]);
    t.set_marked_text(&utf16("X"), 1, 0, 1, 2);
    assert_eq!(String::from_utf16(&t.platform.core(id).unwrap().text()).unwrap(), "Xc");
}
#[test]
fn a_render_waits_for_a_preedit_over_several_leaves() {
    let leaves = vec![inline(1, 1, "abc"), inline(2, 1, "def"), leaf(3, "ghi"), leaf(4, "end")];
    let (mut t, id) = selected(leaves.clone(), (1, 1), (3, 1));
    mark(&mut t, "ni");
    let b = poll(&mut t, id);
    let shown = played(leaves, &b.mutations);
    let (s, c) = t.editable(id).unwrap();
    assert!(s.commit(c, b.rev, shown.clone()), "what the renderer echoes");
    for changed in [leaf(2, "x"), leaf(8, "")] {
        let mut other = shown.clone();
        other[1] = Leaf { block: 1, ..changed };
        assert!(!s.commit(c, b.rev, other));
        assert_eq!(c.text_string(), "ani\nhi\nend");
    }
    // After it: the text that comes back is unharmed.
    let mut later = shown;
    later[3] = leaf(4, "the end");
    assert!(s.commit(c, b.rev, later));
    mark(&mut t, "");
    assert_eq!(text_of(&t, id), "abcdef\nghi\nthe end");
    let (s, c) = t.editable(id).unwrap();
    assert_eq!(s.selection(c), across((1, 1), (3, 1)));
}
#[test]
fn a_range_that_no_preedit_can_be_shown_in_is_left_alone() {
    let atom = Leaf { id: 9, block: 9, text: None, line_break: false };
    let (mut t, id) = selected(vec![leaf(1, "abc"), atom], (1, 1), (1, 3));
    let (s, c) = t.editable(id).unwrap();
    assert!(s.select(c, 0, SurfaceSelection::Node(9)));
    s.poll(c);
    mark(&mut t, "ni");
    assert!(!t.has_marked_text());
    let (s, c) = t.editable(id).unwrap();
    assert!(s.poll(c).is_none(), "nothing is typed");
    // The word itself is typed over the node.
    t.insert_text(&utf16("你"), NS_NOT_FOUND, 0);
    let b = poll(&mut t, id);
    assert!(matches!(&b.intents[..], [(_, Intent::BeforeInput { input_type: "insertText", data: Some(d), .. })] if d == "你"));
}
/// TSF writes over the range that it wrote before. What stays between the paragraphs is in it.
#[test]
fn a_text_service_writes_over_several_leaves() {
    let (mut t, id) = selected(vec![leaf(1, "abc"), leaf(2, "def")], (1, 1), (2, 2));
    t.replace_preedit(1, 6, &utf16("n"));
    assert_eq!(text_of(&t, id), "an\nf");
    t.replace_preedit(1, 3, &utf16("ni"));
    assert_eq!((text_of(&t, id).as_str(), t.marked_range()), ("ani\nf", (1, 2)));
    let b = poll(&mut t, id);
    let (s, c) = t.editable(id).unwrap();
    assert!(s.commit(c, b.rev, vec![leaf(1, "ani"), leaf(2, "f")]));
    assert_eq!(c.composed(), Some(1..4));
    t.insert_text(&utf16("你"), 1, 3);
    assert_eq!((text_of(&t, id).as_str(), t.has_marked_text()), ("a你\nf", false));
}
/// What another source changes around the composition stays, and the text that comes back finds its place.
#[test]
fn changes_around_a_preedit_over_several_leaves_stay() {
    let leaves = vec![leaf(1, "one"), leaf(2, "abc"), leaf(3, "mid"), leaf(4, "def"), leaf(5, "end")];
    for cancel in [true, false] {
        let (mut t, id) = selected(leaves.clone(), (4, 1), (2, 1));
        mark(&mut t, "ni");
        let b = poll(&mut t, id);
        let mut now = played(leaves.clone(), &b.mutations);
        for (i, text) in [(0, "ONE one"), (4, "END"), (3, "ef and more")] {
            now[i].text = Some(utf16(text));
            let (s, c) = t.editable(id).unwrap();
            assert!(s.commit(c, b.rev, now.clone()), "{text}");
        }
        assert_eq!(text_of(&t, id), "ONE one\nani\n\nef and more\nEND");
        // A block that is gone takes its text with it: that render waits.
        let mut gone = now.clone();
        gone.remove(2);
        let (s, c) = t.editable(id).unwrap();
        assert!(!s.commit(c, b.rev, gone));
        if cancel {
            mark(&mut t, "");
            assert_eq!(text_of(&t, id), "ONE one\nabc\nmid\ndef and more\nEND");
            let (s, c) = t.editable(id).unwrap();
            assert_eq!(s.selection(c), across((4, 1), (2, 1)));
        } else {
            t.insert_text(&utf16("你"), NS_NOT_FOUND, 0);
            assert_eq!(text_of(&t, id), "ONE one\na你\n\nef and more\nEND");
        }
    }
}
/// A render with changes on both sides of a composition over several leaves, and with another block in the middle of it.
#[test]
fn a_render_around_a_preedit_over_several_leaves_leaves_it_where_it_is() {
    let leaves = vec![leaf(1, "one"), leaf(2, "abc"), leaf(3, "mid"), leaf(4, "def"), leaf(5, "end")];
    for (anchor, head) in [((2, 1), (4, 1)), ((4, 1), (2, 1))] {
        let (mut t, id) = selected(leaves.clone(), anchor, head);
        mark(&mut t, "ni");
        let b = poll(&mut t, id);
        let shown = played(leaves.clone(), &b.mutations);
        let composing = b.composing.clone();
        assert_eq!(composing.as_ref().map(|(l, r)| (*l, r.clone())), Some((2, 1..3)));
        // The blocks before it and after it come from elsewhere now, both at once.
        let mut both = shown.clone();
        both[0] = leaf(11, "another one");
        both[4] = leaf(15, "tail");
        both.push(leaf(16, "more"));
        // The middle one is drawn again: under another id, with other text, or not at all. Its text could not come back.
        for middle in [vec![leaf(13, "")], vec![leaf(3, "x")], vec![leaf(13, "mid")], vec![]] {
            let mut other = both.clone();
            other.splice(2..3, middle.clone());
            let (s, c) = t.editable(id).unwrap();
            let before = (c.text_string(), c.composed(), s.selection(c));
            assert!(!s.commit(c, b.rev, other), "{middle:?}");
            assert_eq!((c.text_string(), c.composed(), s.selection(c)), before, "{middle:?}");
        }
        let (s, c) = t.editable(id).unwrap();
        assert!(s.commit(c, b.rev, both));
        assert_eq!(c.text_string(), "another one\nani\n\nef\ntail\nmore");
        assert_eq!(c.composed(), Some(13..17));
        mark(&mut t, "nih");
        let now = poll(&mut t, id);
        assert_eq!(now.composing, Some((2, 1..4)));
        mark(&mut t, "");
        assert_eq!(text_of(&t, id), "another one\nabc\nmid\ndef\ntail\nmore");
        let (s, c) = t.editable(id).unwrap();
        assert_eq!((s.selection(c), c.composed()), (across(anchor, head), None));
    }
}
/// The composition is all of its paragraph, so what comes before it and after it touches it on both ends.
#[test]
fn a_render_touches_a_composition_at_both_ends() {
    let (mut t, id) = selected(vec![leaf(1, "one"), leaf(2, ""), leaf(3, "end")], (2, 0), (2, 0));
    mark(&mut t, "ni");
    let b = poll(&mut t, id);
    let (s, c) = t.editable(id).unwrap();
    for (head, text) in [(vec![leaf(1, "one"), leaf(8, "new")], "one\nnew\nni\nlast"), (vec![], "ni\nlast"), (vec![leaf(7, "")], "\nni\nlast")] {
        let render = [head, vec![leaf(2, "ni"), leaf(9, "last")]].concat();
        assert!(s.commit(c, b.rev, render), "{text:?}");
        let at = text.find("ni").unwrap() as u32;
        assert_eq!((c.text_string().as_str(), c.composed()), (text, Some(at..at + 2)));
        assert_eq!(s.selection(c), caret(2, 2));
    }
    mark(&mut t, "");
    assert_eq!(text_of(&t, id), "\n\nlast");
}

#[test]
fn a_copy_leaves_out_what_stands_for_an_embedded_node() {
    use crate::clipboard::{Clipboard, MemoryClipboard};
    let atom = Leaf { id: 3, block: 1, text: None, line_break: false };
    let (mut t, id) = open(vec![leaf(1, "ab"), atom, Leaf { block: 1, ..leaf(2, "cd") }]);
    t.apply_command(Some(Command::SelectAll), None);
    let mut clipboard = MemoryClipboard::default();
    assert!(t.apply_command(Some(Command::Copy), Some(&mut clipboard)));
    assert!(t.platform.core(id).unwrap().text_string().contains('\u{fffc}'));
    assert_eq!(clipboard.read_text(), Some(utf16("abcd")));
}

#[test]
fn delete_forward_between_a_pair_takes_only_what_follows() {
    let (mut t, id) = open(vec![leaf(1, "「」")]);
    let (s, c) = t.editable(id).unwrap();
    assert!(s.select(c, 0, caret(1, 1)));
    key(&mut t, "Delete");
    assert_eq!(t.platform.core(id).unwrap().text_string(), "「");
}

/// A field view that lost the keyboard may still hear from UIKit; its document is the editor's.
#[test]
fn ios_inactive_document_view_edits_nothing() {
    use crate::ios::{Traits, ViewKind};
    let (mut t, id) = open(vec![leaf(1, "ab"), leaf(2, "cd")]);
    t.ios_open(id, ViewKind::Editable, Traits::default());
    t.ios_set_selected_range(id, 1, 4, Affinity::Downstream);
    let other = t.platform.open(EditCore::default());
    t.activate(other);
    t.ios_insert_text(id, &utf16("x"));
    t.ios_delete_backward(id);
    t.ios_replace(id, 0, 5, &utf16("y"));
    t.ios_set_marked_text(id, &utf16("ni"), 2, 0, &[]);
    assert_eq!(t.platform.core(id).unwrap().text_string(), "ab\ncd");
}
