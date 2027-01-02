//! The tree → AccessibilityNodeInfo mapping (pure), and the provider's natives exactly as ART would call them after
//! `RegisterNatives`, against lith-core's fake JavaVM / JNIEnv (`jni-fake`): node arrays, actions into the host
//! queue, events through `LapisAccessibility.deliver`, and the UI worker's wake over the main-Looper hop.
use super::model::{action, event, flag, granularity, slot, string, Event, Model, EVENT_STRIDE, HOST_VIEW_ID, NO_ID};
use super::{install, Adapter, Owner, CLASS};
use accesskit::{Action, ActionData, ActionRequest, Live, Node, NodeId, Rect, Role, TextDirection, TextPosition, TextSelection, Toggled, TreeId, TreeInfo, TreeUpdate};
use lith_core::jni::fake::{self, Obj, Ref};
use lith_core::jni::sys::{jboolean, jclass, jintArray, jobject, jobjectArray, jstring, jvalue, Env, JNIEnv};
use std::sync::Arc;
use parking_lot::Mutex;

fn run(value: &str, y: f64) -> Node {
    let n = value.chars().count();
    let mut r = Node::new(Role::TextRun);
    r.set_value(value);
    r.set_bounds(Rect::new(10.0, y, 10.0 + 10.0 * n as f64, y + 16.0));
    r.set_character_lengths(value.chars().map(|c| c.len_utf8() as u8).collect::<Vec<_>>());
    r.set_character_positions((0..n).map(|i| i as f32 * 10.0).collect::<Vec<_>>());
    r.set_character_widths(vec![10.0; n]);
    r.set_word_starts(vec![0]);
    r.set_text_direction(TextDirection::LeftToRight);
    r
}

/// A window: OK button (2), checked check box (3), label (4), slider (5), a generic group (6) holding a wrapped
/// two-line input (7: runs 100 "ab " / 101 `second`, selection `sel`), a hidden button (8) and a list (9: 10, 11).
fn sample(focus: u64, second: &str, sel: ((u64, usize), (u64, usize))) -> TreeUpdate {
    let mut root = Node::new(Role::Window);
    root.set_label("Demo");
    root.set_bounds(Rect::new(0.0, 0.0, 400.0, 300.0));
    root.set_children(vec![NodeId(2), NodeId(3), NodeId(4), NodeId(5), NodeId(6), NodeId(8), NodeId(9)]);
    let mut button = Node::new(Role::Button);
    button.set_label("OK");
    button.set_bounds(Rect::new(10.0, 20.0, 110.0, 50.0));
    button.add_action(Action::Click);
    button.add_action(Action::Focus);
    let mut check = Node::new(Role::CheckBox);
    check.set_label("Auto save");
    check.set_toggled(Toggled::True);
    check.add_action(Action::Click);
    check.add_action(Action::Focus);
    check.set_bounds(Rect::new(10.0, 60.0, 110.0, 80.0));
    let mut label = Node::new(Role::Label);
    label.set_value("Hello world");
    label.set_live(Live::Polite);
    label.set_bounds(Rect::new(10.0, 90.0, 200.0, 110.0));
    let mut slider = Node::new(Role::Slider);
    slider.set_label("Volume");
    slider.set_numeric_value(3.0);
    slider.set_min_numeric_value(0.0);
    slider.set_max_numeric_value(10.0);
    slider.add_action(Action::Increment);
    slider.add_action(Action::Decrement);
    slider.add_action(Action::Focus);
    slider.set_bounds(Rect::new(10.0, 120.0, 210.0, 140.0));
    let mut group = Node::new(Role::GenericContainer);
    group.set_children(vec![NodeId(7)]);
    group.set_bounds(Rect::new(0.0, 150.0, 400.0, 230.0));
    let mut input = Node::new(Role::MultilineTextInput);
    input.set_label("Note");
    input.set_value(format!("ab {second}"));
    input.set_bounds(Rect::new(10.0, 160.0, 210.0, 220.0));
    input.add_action(Action::Focus);
    input.add_action(Action::SetValue);
    input.add_action(Action::SetTextSelection);
    input.set_children(vec![NodeId(100), NodeId(101)]);
    input.set_text_selection(TextSelection {
        anchor: TextPosition { node: NodeId(sel.0 .0), character_index: sel.0 .1 },
        focus: TextPosition { node: NodeId(sel.1 .0), character_index: sel.1 .1 },
    });
    let mut hidden = Node::new(Role::Button);
    hidden.set_label("Secret");
    hidden.set_hidden();
    let mut list = Node::new(Role::ListBox);
    list.set_label("Fruit");
    list.set_bounds(Rect::new(220.0, 20.0, 390.0, 100.0));
    list.add_action(Action::ScrollDown);
    list.set_children(vec![NodeId(10), NodeId(11)]);
    let option = |label: &str, sel: bool, y: f64| {
        let mut o = Node::new(Role::ListBoxOption);
        o.set_label(label);
        o.set_selected(sel);
        o.add_action(Action::Click);
        o.set_bounds(Rect::new(220.0, y, 390.0, y + 20.0));
        o
    };
    TreeUpdate {
        nodes: vec![
            (NodeId(1), root),
            (NodeId(2), button),
            (NodeId(3), check),
            (NodeId(4), label),
            (NodeId(5), slider),
            (NodeId(6), group),
            (NodeId(7), input),
            (NodeId(100), run("ab ", 160.0)),
            (NodeId(101), run(second, 176.0)),
            (NodeId(8), hidden),
            (NodeId(9), list),
            (NodeId(10), option("Apple", true, 20.0)),
            (NodeId(11), option("Pear", false, 40.0)),
        ],
        tree: Some(TreeInfo::new(NodeId(1))),
        tree_id: TreeId::ROOT,
        focus: NodeId(focus),
    }
}

fn caret(at: (u64, usize)) -> ((u64, usize), (u64, usize)) {
    (at, at)
}

fn model() -> Model {
    let mut m = Model::default();
    m.apply(sample(2, "cd", caret((101, 1))));
    m
}

fn vid(m: &mut Model, id: u64) -> i32 {
    m.virtual_id(NodeId(id))
}

#[test]
fn root_is_the_host_view_and_filtered_children_get_virtual_ids() {
    let mut m = model();
    let root = m.node_info(HOST_VIEW_ID, (0, 0)).unwrap();
    assert_eq!(root.parent, NO_ID);
    assert_eq!(vid(&mut m, 1), HOST_VIEW_ID);
    // the generic group is skipped (its input is the window's child), the hidden button excluded
    let expect: Vec<i32> = [2, 3, 4, 5, 7, 9].iter().map(|&i| vid(&mut m, i)).collect();
    assert_eq!(root.children, expect);
    assert!(expect.iter().all(|&v| v > 0));
    let (input, apple, list, hidden, run) = (vid(&mut m, 7), vid(&mut m, 10), vid(&mut m, 9), vid(&mut m, 8), vid(&mut m, 100));
    assert_eq!(m.node_info(input, (0, 0)).unwrap().parent, HOST_VIEW_ID);
    assert_eq!(m.node_info(apple, (0, 0)).unwrap().parent, list);
    assert!(m.node_info(hidden, (0, 0)).is_none(), "hidden");
    assert!(m.node_info(run, (0, 0)).is_none(), "text runs are not nodes");
    assert!(m.node_info(4242, (0, 0)).is_none());
}

#[test]
fn node_fields_class_names_bounds_and_states() {
    let mut m = model();
    let b = vid(&mut m, 2);
    let n = m.node_info(b, (5, 100)).unwrap();
    assert_eq!(n.class_name, "android.widget.Button");
    assert_eq!(n.text.as_deref(), Some("OK"));
    assert_eq!(n.screen, [15, 120, 115, 150], "window box + the View's screen origin");
    assert_eq!(n.in_parent, [10, 20, 110, 50]);
    assert_eq!(n.flags & (flag::CLICKABLE | flag::FOCUSABLE | flag::FOCUSED | flag::ENABLED | flag::VISIBLE), flag::CLICKABLE | flag::FOCUSABLE | flag::FOCUSED | flag::ENABLED | flag::VISIBLE);
    assert_eq!(n.actions & (action::CLICK | action::ACCESSIBILITY_FOCUS | action::FOCUS), action::CLICK | action::ACCESSIBILITY_FOCUS, "already input-focused");

    let c = vid(&mut m, 3);
    let n = m.node_info(c, (0, 0)).unwrap();
    assert_eq!(n.class_name, "android.widget.CheckBox");
    assert_eq!(n.flags & (flag::CHECKABLE | flag::CHECKED), flag::CHECKABLE | flag::CHECKED);
    assert_ne!(n.actions & action::FOCUS, 0);

    let l = vid(&mut m, 4);
    let n = m.node_info(l, (0, 0)).unwrap();
    assert_eq!((n.class_name, n.text.as_deref(), n.live), ("android.widget.TextView", Some("Hello world"), 1));
    assert_eq!(n.actions & action::CLICK, 0);

    let s = vid(&mut m, 5);
    let n = m.node_info(s, (0, 0)).unwrap();
    assert_eq!(n.class_name, "android.widget.SeekBar");
    assert_eq!(n.range, Some((1, 0.0, 10.0, 3.0)));
    assert_eq!(n.actions & (action::SCROLL_FORWARD | action::SCROLL_BACKWARD), action::SCROLL_FORWARD | action::SCROLL_BACKWARD);
    let ints = n.ints();
    assert_eq!(f32::from_bits(ints[slot::RANGE_MAX] as u32), 10.0);

    let list = vid(&mut m, 9);
    let n = m.node_info(list, (0, 0)).unwrap();
    assert_eq!((n.class_name, n.collection_rows), ("android.widget.ListView", 2));
    assert_ne!(n.flags & flag::SCROLLABLE, 0);
    let pear = vid(&mut m, 11);
    let apple = vid(&mut m, 10);
    assert_eq!(m.node_info(pear, (0, 0)).unwrap().item_index, 1);
    assert_ne!(m.node_info(apple, (0, 0)).unwrap().flags & flag::SELECTED, 0);
}

#[test]
fn text_input_exposes_text_hint_selection_and_text_actions() {
    let mut m = Model::default();
    m.apply(sample(7, "cd", ((100, 1), (101, 1))));
    let i = vid(&mut m, 7);
    let n = m.node_info(i, (0, 0)).unwrap();
    assert_eq!(n.class_name, "android.widget.EditText");
    assert_eq!(n.text.as_deref(), Some("ab cd"));
    assert_eq!(n.hint.as_deref(), Some("Note"), "the label is the hint, never the content description");
    assert_eq!(n.content_description, None);
    assert_eq!(n.selection, Some((1, 4)), "UTF-16 anchor / focus over the runs");
    assert_eq!(n.input_type, 0x1 | 0x20000);
    assert_eq!(n.flags & (flag::EDITABLE | flag::MULTILINE | flag::FOCUSED), flag::EDITABLE | flag::MULTILINE | flag::FOCUSED);
    let want = action::SET_TEXT | action::SET_SELECTION | action::NEXT_AT_MOVEMENT_GRANULARITY | action::PREVIOUS_AT_MOVEMENT_GRANULARITY;
    assert_eq!(n.actions & want, want);
    assert_eq!(n.granularities, granularity::CHARACTER | granularity::WORD | granularity::LINE);
    let ints = n.ints();
    assert_eq!((ints[slot::VERSION], ints[slot::SEL_START], ints[slot::SEL_END]), (slot::VERSION_1, 1, 4));
    assert_eq!(ints[slot::CHILD_COUNT], 0);
    assert_eq!(n.strings()[string::CLASS].as_deref(), Some("android.widget.EditText"));
}

fn req(m: &mut Model, id: u64, act: i32, a0: i32, a1: i32, text: Option<&str>) -> (bool, Option<ActionRequest>, Vec<Event>) {
    let v = vid(m, id);
    let o = m.perform(v, act, a0, a1, text.map(str::to_owned));
    (o.handled, o.request, o.events)
}

#[test]
fn actions_become_accesskit_requests() {
    let mut m = model();
    let (ok, r, ev) = req(&mut m, 2, action::CLICK, 0, 0, None);
    assert!(ok);
    assert_eq!(r.unwrap().action, Action::Click);
    assert_eq!(ev[0].kind, event::VIEW_CLICKED);
    assert_eq!(req(&mut m, 3, action::FOCUS, 0, 0, None).1.unwrap().action, Action::Focus);
    assert_eq!(req(&mut m, 5, action::SCROLL_FORWARD, 0, 0, None).1.unwrap().action, Action::Increment);
    assert_eq!(req(&mut m, 5, action::SCROLL_BACKWARD, 0, 0, None).1.unwrap().action, Action::Decrement);
    assert_eq!(req(&mut m, 9, action::SCROLL_FORWARD, 0, 0, None).1.unwrap().action, Action::ScrollDown);
    assert!(!req(&mut m, 9, action::SCROLL_BACKWARD, 0, 0, None).0, "the list cannot scroll up");
    assert!(!req(&mut m, 4, action::CLICK, 0, 0, None).0, "a label is not clickable");
    assert_eq!(req(&mut m, 4, action::SHOW_ON_SCREEN, 0, 0, None).1.unwrap().action, Action::ScrollIntoView);

    let (ok, r, _) = req(&mut m, 7, action::SET_TEXT, 0, 0, Some("hello"));
    let r = r.unwrap();
    assert!(ok);
    assert_eq!((r.action, r.target_node), (Action::SetValue, NodeId(7)));
    assert!(matches!(r.data, Some(ActionData::Value(ref v)) if &**v == "hello"));

    // "ab cd": UTF-16 4..1 is run 101 index 1 → run 100 index 1, the anchor kept
    let r = req(&mut m, 7, action::SET_SELECTION, 4, 1, None).1.unwrap();
    let Some(ActionData::SetTextSelection(sel)) = r.data else { panic!("{r:?}") };
    assert_eq!(sel.anchor, TextPosition { node: NodeId(101), character_index: 1 });
    assert_eq!(sel.focus, TextPosition { node: NodeId(100), character_index: 1 });
}

#[test]
fn granularity_moves_the_caret_and_reports_the_traversed_text() {
    let mut m = Model::default();
    m.apply(sample(7, "cd", caret((100, 0))));
    let (ok, r, ev) = req(&mut m, 7, action::NEXT_AT_MOVEMENT_GRANULARITY, granularity::CHARACTER, 0, None);
    assert!(ok);
    let Some(ActionData::SetTextSelection(sel)) = r.unwrap().data else { panic!() };
    assert_eq!(sel.focus, sel.anchor);
    assert_eq!(ev[0].kind, event::VIEW_TEXT_TRAVERSED_AT_MOVEMENT_GRANULARITY);
    assert_eq!(ev[0].i, [0, 1, granularity::CHARACTER, action::NEXT_AT_MOVEMENT_GRANULARITY]);
    assert_eq!(ev[0].text.as_deref(), Some("a"));
    // at the start, previous has nowhere to go; at the end, next has none
    assert!(!req(&mut m, 7, action::PREVIOUS_AT_MOVEMENT_GRANULARITY, granularity::CHARACTER, 0, None).0);
    let mut end = Model::default();
    end.apply(sample(7, "cd", caret((101, 2))));
    assert!(!req(&mut end, 7, action::NEXT_AT_MOVEMENT_GRANULARITY, granularity::WORD, 0, None).0);
    // a word back from the end, extending the selection: the anchor stays at the end
    let (ok, r, ev) = req(&mut end, 7, action::PREVIOUS_AT_MOVEMENT_GRANULARITY, granularity::WORD, 1, None);
    assert!(ok);
    let Some(ActionData::SetTextSelection(sel)) = r.unwrap().data else { panic!() };
    assert_eq!(sel.anchor, TextPosition { node: NodeId(101), character_index: 2 });
    assert_eq!(sel.focus.node, NodeId(101));
    assert_eq!(ev[0].text.as_deref(), Some("cd"));
}

#[test]
fn accessibility_focus_and_hover_live_in_the_provider() {
    let mut m = model();
    let (b, c) = (vid(&mut m, 2), vid(&mut m, 3));
    let (ok, r, ev) = req(&mut m, 2, action::ACCESSIBILITY_FOCUS, 0, 0, None);
    assert!(ok && r.is_none());
    assert_eq!(ev.iter().map(|e| (e.kind, e.id)).collect::<Vec<_>>(), vec![(event::VIEW_ACCESSIBILITY_FOCUSED, b)]);
    assert_eq!(m.find_focus(2), b);
    assert_ne!(m.node_info(b, (0, 0)).unwrap().flags & flag::ACCESSIBILITY_FOCUSED, 0);
    assert_ne!(m.node_info(b, (0, 0)).unwrap().actions & action::CLEAR_ACCESSIBILITY_FOCUS, 0);
    let (_, _, ev) = req(&mut m, 3, action::ACCESSIBILITY_FOCUS, 0, 0, None);
    assert_eq!(ev.iter().map(|e| (e.kind, e.id)).collect::<Vec<_>>(), vec![(event::VIEW_ACCESSIBILITY_FOCUS_CLEARED, b), (event::VIEW_ACCESSIBILITY_FOCUSED, c)]);
    assert_eq!(m.find_focus(1), b, "input focus is the tree's");

    let (hit, ev) = m.hover(9, 50.0, 70.0);
    assert!(hit);
    assert_eq!(ev.iter().map(|e| (e.kind, e.id)).collect::<Vec<_>>(), vec![(event::VIEW_HOVER_ENTER, c)]);
    assert!(m.hover(7, 51.0, 71.0).1.is_empty(), "same node: no new events");
    let (_, ev) = m.hover(7, 50.0, 30.0);
    assert_eq!(ev.iter().map(|e| (e.kind, e.id)).collect::<Vec<_>>(), vec![(event::VIEW_HOVER_EXIT, c), (event::VIEW_HOVER_ENTER, b)]);
    let (hit, ev) = m.hover(10, 0.0, 0.0);
    assert!(!hit);
    assert_eq!(ev[0].kind, event::VIEW_HOVER_EXIT);
}

/// A page of other controls: as a whole tree (`full`), or as a change of the old one.
fn page(ids: &[u64], hidden: bool, full: bool) -> TreeUpdate {
    let mut root = Node::new(Role::Window);
    root.set_bounds(Rect::new(0.0, 0.0, 400.0, 300.0));
    root.set_children(ids.iter().map(|i| NodeId(*i)).collect::<Vec<_>>());
    let mut nodes = vec![(NodeId(1), root)];
    for (k, i) in ids.iter().enumerate() {
        let mut n = Node::new(Role::Button);
        n.set_label(format!("button {i}"));
        n.add_action(Action::Click);
        n.set_bounds(Rect::new(0.0, 40.0 * k as f64, 100.0, 40.0 * k as f64 + 40.0));
        if hidden { n.set_hidden(); }
        nodes.push((NodeId(*i), n));
    }
    TreeUpdate { nodes, tree: full.then(|| TreeInfo::new(NodeId(1))), tree_id: TreeId::ROOT, focus: NodeId(1) }
}

#[test]
fn the_accessibility_focus_never_names_a_control_that_is_gone() {
    // Another page as a whole tree, the control hidden, the control removed.
    for (what, next) in [("replaced", page(&[21], false, true)), ("hidden", page(&[20], true, false)), ("removed", page(&[21], false, false))] {
        let mut m = Model::default();
        m.apply(page(&[20], false, true));
        let v = vid(&mut m, 20);
        req(&mut m, 20, action::ACCESSIBILITY_FOCUS, 0, 0, None);
        m.hover(9, 10.0, 10.0);
        assert_eq!(m.find_focus(2), v);
        m.apply(next);
        assert_eq!(m.find_focus(2), NO_ID, "{what}");
        assert!(m.node_info(v, (0, 0)).is_none(), "{what}");
        // It comes back without the focus, and under the finger only once the finger moves again.
        m.apply(page(&[20], false, true));
        assert_eq!(m.find_focus(2), NO_ID, "{what}");
        assert_eq!(m.hover(7, 10.0, 10.0).1.len(), 1, "{what}: enters again, leaves nothing");
    }
    // The same controls in a whole new tree keep their ids and the focus.
    let mut m = Model::default();
    m.apply(page(&[20, 21], false, true));
    let v = vid(&mut m, 21);
    req(&mut m, 21, action::ACCESSIBILITY_FOCUS, 0, 0, None);
    m.apply(page(&[21, 22], false, true));
    assert_eq!((m.find_focus(2), vid(&mut m, 21)), (v, v));
    // Ids of pages that are gone are not kept.
    for i in 0..50 {
        m.apply(page(&[100 + i], false, true));
        m.node_info(HOST_VIEW_ID, (0, 0));
    }
    assert_eq!(m.known_ids(), 1);
}

#[test]
fn a_hidden_control_ignores_actions_on_its_saved_id() {
    let mut m = Model::default();
    m.apply(page(&[20], false, true));
    let v = vid(&mut m, 20);
    assert!(m.perform(v, action::ACCESSIBILITY_FOCUS, 0, 0, None).handled);
    m.apply(page(&[20], true, false));
    assert_eq!(m.find_focus(2), NO_ID);
    for act in [action::ACCESSIBILITY_FOCUS, action::CLICK, action::CLEAR_ACCESSIBILITY_FOCUS] {
        let out = m.perform(v, act, 0, 0, None);
        assert!(!out.handled && out.request.is_none() && out.events.is_empty());
        assert_eq!(m.find_focus(2), NO_ID);
    }
}

#[test]
fn tree_changes_raise_android_events() {
    let mut m = Model::default();
    let first = m.apply(sample(2, "cd", caret((101, 2))));
    assert_eq!(first[0].kind, event::WINDOW_CONTENT_CHANGED);
    assert_eq!((first[0].id, first[0].i[0]), (HOST_VIEW_ID, event::CHANGE_SUBTREE));
    let b = vid(&mut m, 2);
    assert!(first.iter().any(|e| e.kind == event::VIEW_FOCUSED && e.id == b));

    // focus to the input, its text grows and the caret moves to the end
    let mut up = sample(7, "cde", caret((101, 3)));
    up.tree = None;
    let ev = m.apply(up);
    let i = vid(&mut m, 7);
    let kinds: Vec<(i32, i32)> = ev.iter().map(|e| (e.kind, e.id)).collect();
    assert!(kinds.contains(&(event::VIEW_FOCUSED, i)), "{kinds:?}");
    let t = ev.iter().find(|e| e.kind == event::VIEW_TEXT_CHANGED).expect("text changed");
    assert_eq!((t.id, t.i[0], t.i[1], t.i[2]), (i, 5, 1, 0));
    assert_eq!((t.text.as_deref(), t.before.as_deref()), (Some("ab cde"), Some("ab cd")));
    let s = ev.iter().find(|e| e.kind == event::VIEW_TEXT_SELECTION_CHANGED).expect("selection changed");
    assert_eq!((s.i[0], s.i[1], s.i[2]), (6, 6, 6));
    let c = ev.iter().find(|e| e.kind == event::WINDOW_CONTENT_CHANGED && e.id == i).expect("content changed");
    assert_ne!(c.i[0] & event::CHANGE_TEXT, 0);
    assert_eq!(t.class_name, "android.widget.EditText");

    // the pear option goes away: its list's subtree changed, and its id is forgotten
    let pear = vid(&mut m, 11);
    let mut up = sample(7, "cde", caret((101, 3)));
    up.tree = None;
    let mut list = Node::new(Role::ListBox);
    list.set_label("Fruit");
    list.set_bounds(Rect::new(220.0, 20.0, 390.0, 100.0));
    list.add_action(Action::ScrollDown);
    list.set_children(vec![NodeId(10)]);
    up.nodes.retain(|(id, _)| *id != NodeId(9) && *id != NodeId(11));
    up.nodes.push((NodeId(9), list));
    let ev = m.apply(up);
    let l = vid(&mut m, 9);
    let c = ev.iter().find(|e| e.kind == event::WINDOW_CONTENT_CHANGED && e.id == l).expect("subtree change");
    assert_ne!(c.i[0] & event::CHANGE_SUBTREE, 0);
    assert!(m.node_info(pear, (0, 0)).is_none());

    let a = m.announce("Saved");
    assert_eq!((a.kind, a.id, a.text.as_deref()), (event::ANNOUNCEMENT, HOST_VIEW_ID, Some("Saved")));
}

#[test]
fn event_encoding_has_a_fixed_stride() {
    let mut m = model();
    let mut e = m.announce("x");
    e.before = Some("y".into());
    let (_, _, mut ev) = req(&mut m, 2, action::CLICK, 0, 0, None);
    ev.insert(0, e);
    let (ints, strings) = Event::encode(&ev);
    assert_eq!(ints.len(), 2 * EVENT_STRIDE);
    assert_eq!(&ints[..2], &[event::ANNOUNCEMENT, HOST_VIEW_ID]);
    assert_eq!(&ints[6..9], &[0, 1, 2]);
    assert_eq!(&ints[EVENT_STRIDE + 6..], &[-1, -1, 3]);
    assert_eq!(strings, vec!["x", "y", "android.view.View", "android.widget.Button"]);
}

// ───────── the JNI seam over lith-core's fake env ─────────

/// What `LapisAccessibility.deliver` received: (ints, strings) per call.
static DELIVERED: Mutex<Vec<(Vec<i32>, Vec<Option<String>>)>> = Mutex::new(Vec::new());

fn ints_of(f: &fake::Fake, o: Ref) -> Vec<i32> {
    match f.obj(o) {
        Obj::Prims(b'I', b) => b.as_chunks::<4>().0.iter().map(|c| i32::from_le_bytes(*c)).collect(),
        other => panic!("not an int[]: {other:?}"),
    }
}
fn strings_of(f: &fake::Fake, o: Ref) -> Vec<Option<String>> {
    match f.obj(o) {
        Obj::Objs(_, items) => items.iter().map(|&s| (s != 0).then(|| f.string_of(s))).collect(),
        other => panic!("not an Object[]: {other:?}"),
    }
}

fn start_fake() {
    fake::start(|f| {
        crate::android::jni::test_main::setup(f);
        f.class(CLASS, &[]);
        f.class("android/view/View", &[]);
        f.method(CLASS, "deliver", "(Landroid/view/View;[I[Ljava/lang/String;)V", |f, _, a| {
            // SAFETY of the union reads: deliver's two object arguments
            let (i, s) = unsafe { (a[1].l as Ref, a[2].l as Ref) };
            let got = (ints_of(f, i), strings_of(f, s));
            DELIVERED.lock().push(got);
            Ok(jvalue { j: 0 })
        });
    });
    crate::android::jni::test_main::install();
    DELIVERED.lock().clear();
    // the env JNI_OnLoad gets
    let env = unsafe { Env::from_raw(fake::env_ptr()) };
    assert!(fake::as_java_thread(|| install(env)), "install registers the natives");
}

// Each fake::start creates a fresh VM. Release this VM's global refs
// before an InputConnection test can attach a surface without TalkBack.
fn unload_fake() {
    crate::android::jni::test_main::uninstall();
    let java = super::JAVA.lock().take().unwrap();
    fake::as_java_thread(|| unsafe {
        let env = Env::from_raw(fake::env_ptr());
        env.delete_global(java.class as jobject);
        env.delete_global(java.string as jobject);
    });
}

/// A stand-in for the Lapis host: records activation and actions; `drain` applies what the test queued.
#[derive(Default)]
struct Host {
    activated: Mutex<u32>,
    actions: Mutex<Vec<ActionRequest>>,
    mailbox: Mutex<Vec<TreeUpdate>>,
    announce: Mutex<Vec<String>>,
}
struct TestOwner(Arc<Host>);
impl Owner for TestOwner {
    fn activate(&self) {
        *self.0.activated.lock() += 1;
    }
    fn action(&self, r: ActionRequest) {
        self.0.actions.lock().push(r);
    }
    fn drain(&self) {
        let a = Adapter::of(&crate::session::current()).expect("adapter");
        for u in self.0.mailbox.lock().drain(..) {
            a.apply(u);
        }
        for t in self.0.announce.lock().drain(..) {
            a.announce(&t);
        }
    }
}

use crate::android::ime::{Ime, View, Binding};

fn surface() -> (Arc<Ime>, i64) {
    let ime = Ime::attach(Arc::default());
    let mut binding = Binding::default();
    binding.open(&ime);
    let ptr = fake::as_java_thread(|| {
        let obj = fake::with(|f| f.inst("android/view/View")) as jobject;
        binding.attach(unsafe { View::retain(Env::from_raw(fake::env_ptr()), obj) }.unwrap())
    });
    (ime, ptr)
}

fn close(ime: Arc<Ime>, ptr: i64) {
    Ime::detach(&ime);
    fake::as_java_thread(|| unsafe { View::release(Env::from_raw(fake::env_ptr()), ptr) });
}

fn native(name: &str) -> usize {
    fake::native_fn(&format!("{CLASS}.{name}"))
}
fn class_obj() -> jclass {
    fake::with(|f| f.class_obj(CLASS)) as jclass
}

/// Calls `nativeNode` as ART would; (ints, strings) or None for null.
fn node(ptr: i64, id: i32, ox: i32, oy: i32) -> Option<(Vec<i32>, Vec<Option<String>>)> {
    let strings = fake::with(|f| f.alloc(Obj::Objs("java/lang/String".into(), vec![0; string::COUNT])));
    // the registered nativeNode, called with the JNI calling convention
    let func: extern "system" fn(*mut JNIEnv, jclass, i64, i32, i32, i32, jobjectArray) -> jintArray = unsafe { std::mem::transmute(native("nativeNode(JIII[Ljava/lang/String;)[I")) };
    let r = fake::as_java_thread(|| func(fake::env_ptr(), class_obj(), ptr, id, ox, oy, strings as jobjectArray)) as Ref;
    (r != 0).then(|| fake::with(|f| (ints_of(f, r), strings_of(f, strings))))
}
fn perform(ptr: i64, id: i32, act: i32, a0: i32, a1: i32, text: Option<&str>) -> bool {
    let t = text.map_or(0, |t| fake::with(|f| f.str(t)));
    // the registered nativePerform
    let func: extern "system" fn(*mut JNIEnv, jclass, i64, i32, i32, i32, i32, jstring) -> jboolean = unsafe { std::mem::transmute(native("nativePerform(JIIIILjava/lang/String;)Z")) };
    fake::as_java_thread(|| func(fake::env_ptr(), class_obj(), ptr, id, act, a0, a1, t as jstring))
}
fn find_focus(ptr: i64, kind: i32) -> i32 {
    // the registered nativeFindFocus
    let func: extern "system" fn(*mut JNIEnv, jclass, i64, i32) -> i32 = unsafe { std::mem::transmute(native("nativeFindFocus(JI)I")) };
    fake::as_java_thread(|| func(fake::env_ptr(), class_obj(), ptr, kind))
}
fn hover(ptr: i64, action: i32, x: f32, y: f32) -> bool {
    // the registered nativeHover
    let func: extern "system" fn(*mut JNIEnv, jclass, i64, i32, f32, f32) -> jboolean = unsafe { std::mem::transmute(native("nativeHover(JIFF)Z")) };
    fake::as_java_thread(|| func(fake::env_ptr(), class_obj(), ptr, action, x, y))
}

fn delivered() -> Vec<(i32, i32, Vec<i32>, Vec<Option<String>>)> {
    let mut out = Vec::new();
    for (ints, strings) in DELIVERED.lock().drain(..) {
        for e in ints.as_chunks::<EVENT_STRIDE>().0 {
            let s = |k: i32| (k >= 0).then(|| strings[k as usize].clone().unwrap());
            out.push((e[0], e[1], e[2..6].to_vec(), vec![s(e[6]), s(e[7]), s(e[8])]));
        }
    }
    out
}

#[test]
fn natives_answer_nodes_actions_and_events_through_the_fake_jvm() {
    let _g = fake::lock();
    start_fake();
    let host = Arc::new(Host::default());
    let (ime, ptr) = surface();
    let a = Adapter::attach(Arc::new(TestOwner(host.clone())), ime.session());
    // before any tree: the host View alone answers null (the firmware then builds the View's own info)
    assert!(node(ptr, HOST_VIEW_ID, 0, 0).is_none());
    assert_eq!(*host.activated.lock(), 1, "the first query activates once");
    assert_eq!(find_focus(ptr, 1), NO_ID);
    assert_eq!(*host.activated.lock(), 1);

    host.mailbox.lock().push(sample(2, "cd", caret((101, 2))));
    // the UI worker's wake: over LapisNative's main-Looper hop (LapisNative.post -> nativeRun)
    let t = std::thread::spawn({ let a = a.clone(); move || super::wake(&a) });
    assert!(t.join().unwrap(), "lith-core's bridge is installed");
    assert!(delivered().is_empty(), "nothing runs before the main Looper does");
    assert_eq!(crate::android::jni::test_main::pump(), 1);
    let ev = delivered();
    assert_eq!((ev[0].0, ev[0].1, ev[0].2[0]), (event::WINDOW_CONTENT_CHANGED, HOST_VIEW_ID, event::CHANGE_SUBTREE));
    let b = a.model().virtual_id(NodeId(2));
    assert!(ev.iter().any(|e| e.0 == event::VIEW_FOCUSED && e.1 == b && e.3[2].as_deref() == Some("android.widget.Button")), "{ev:?}");

    let (root, _) = node(ptr, HOST_VIEW_ID, 0, 0).expect("root");
    assert_eq!(root[slot::PARENT], NO_ID);
    let n = root[slot::CHILD_COUNT] as usize;
    assert_eq!(root.len(), slot::CHILDREN + n);
    assert_eq!(root[slot::CHILDREN], b);
    let (ints, strings) = node(ptr, b, 3, 4).expect("button");
    assert_eq!(&ints[slot::SCREEN..slot::SCREEN + 4], &[13, 24, 113, 54]);
    assert_eq!(ints[slot::PARENT], HOST_VIEW_ID);
    assert_ne!(ints[slot::ACTIONS] & action::CLICK, 0);
    assert_eq!(strings[string::CLASS].as_deref(), Some("android.widget.Button"));
    assert_eq!(strings[string::TEXT].as_deref(), Some("OK"));
    assert_eq!(strings[string::CONTENT_DESCRIPTION], None);
    assert_eq!(find_focus(ptr, 1), b);

    // TalkBack actions: into the host queue; accessibility focus answered here with its event
    assert!(perform(ptr, b, action::CLICK, 0, 0, None));
    let input = a.model().virtual_id(NodeId(7));
    assert!(perform(ptr, input, action::SET_TEXT, 0, 0, Some("héllo")));
    {
        let got = host.actions.lock();
        assert_eq!(got.iter().map(|r| (r.action, r.target_node)).collect::<Vec<_>>(), vec![(Action::Click, NodeId(2)), (Action::SetValue, NodeId(7))]);
        assert!(matches!(got[1].data, Some(ActionData::Value(ref v)) if &**v == "héllo"));
    }
    assert_eq!(delivered().iter().map(|e| e.0).collect::<Vec<_>>(), vec![event::VIEW_CLICKED]);
    assert!(perform(ptr, b, action::ACCESSIBILITY_FOCUS, 0, 0, None));
    assert_eq!(delivered().iter().map(|e| (e.0, e.1)).collect::<Vec<_>>(), vec![(event::VIEW_ACCESSIBILITY_FOCUSED, b)]);
    assert_eq!(find_focus(ptr, 2), b);
    assert!(!perform(ptr, 4242, action::CLICK, 0, 0, None));

    // touch exploration
    let check = a.model().virtual_id(NodeId(3));
    assert!(hover(ptr, 9, 20.0, 70.0));
    assert_eq!(delivered().iter().map(|e| (e.0, e.1)).collect::<Vec<_>>(), vec![(event::VIEW_HOVER_ENTER, check)]);

    // an increment and an announcement, in order, through the next wake
    let mut up = sample(7, "cd", caret((101, 2)));
    up.tree = None;
    host.mailbox.lock().push(up);
    host.announce.lock().push("Saved".into());
    assert!(std::thread::spawn({ let a = a.clone(); move || super::wake(&a) }).join().unwrap());
    crate::android::jni::test_main::pump();
    let ev = delivered();
    assert!(ev.iter().any(|e| e.0 == event::VIEW_FOCUSED && e.1 == input));
    let last = ev.last().unwrap();
    assert_eq!((last.0, last.3[0].as_deref()), (event::ANNOUNCEMENT, Some("Saved")));

    let (other, second) = surface();
    let other_host = Arc::new(Host::default());
    let other_adapter = Adapter::attach(Arc::new(TestOwner(other_host.clone())), other.session());
    assert!(node(second, HOST_VIEW_ID, 0, 0).is_none());
    assert_eq!(*other_host.activated.lock(), 1);
    assert!(node(ptr, HOST_VIEW_ID, 0, 0).is_some());
    other_adapter.apply(sample(2, "other", caret((101, 2))));
    // the window closes: the View is told its virtual nodes are gone, the natives answer nothing
    let gone = std::thread::spawn(move || Adapter::detach(&a));
    gone.join().unwrap();
    crate::android::jni::test_main::pump();
    assert_eq!(delivered().iter().map(|e| (e.0, e.1, e.2[0])).collect::<Vec<_>>(), vec![(event::WINDOW_CONTENT_CHANGED, HOST_VIEW_ID, event::CHANGE_SUBTREE)]);
    assert!(node(ptr, b, 0, 0).is_none());
    assert!(!perform(ptr, b, action::CLICK, 0, 0, None));
    assert!(node(second, HOST_VIEW_ID, 0, 0).is_some());
    Adapter::detach(&other_adapter);
    crate::android::jni::test_main::pump();
    close(other, second);
    assert_eq!(fake::with(|f| f.frames), 0, "every local frame popped");
    close(ime, ptr);
    unload_fake();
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

const JAVA: &str = include_str!("../../../android/lith/lapis/LapisAccessibility.java");

/// `NAME = 12` / `NAME = 1 << 3` declarations of the Java file.
fn java_constants() -> std::collections::HashMap<String, i64> {
    let mut out = std::collections::HashMap::new();
    for part in JAVA.split([',', ';', '\n']) {
        let Some((name, value)) = part.split_once('=') else { continue };
        let name = name.split_whitespace().last().unwrap_or_default().to_owned();
        let value = value.trim();
        let v = match value.split_once("<<") {
            Some((a, b)) => a.trim().parse::<i64>().ok().zip(b.trim().parse::<u32>().ok()).map(|(a, b)| a << b),
            None => value.parse::<i64>().ok(),
        };
        if let (Some(v), true) = (v, name.chars().all(|c| c.is_ascii_uppercase() || c == '_')) {
            out.insert(name, v);
        }
    }
    out
}

#[test]
fn firmware_constants_match_the_mapping() {
    let c = java_constants();
    let want: &[(&str, i64)] = &[
        ("VERSION", slot::VERSION as i64), ("PARENT", slot::PARENT as i64), ("FLAGS", slot::FLAGS as i64), ("ACTIONS", slot::ACTIONS as i64),
        ("SCREEN", slot::SCREEN as i64), ("IN_PARENT", slot::IN_PARENT as i64), ("SEL_START", slot::SEL_START as i64), ("SEL_END", slot::SEL_END as i64),
        ("INPUT_TYPE", slot::INPUT_TYPE as i64), ("LIVE", slot::LIVE as i64), ("GRANULARITIES", slot::GRANULARITIES as i64),
        ("RANGE_TYPE", slot::RANGE_TYPE as i64), ("RANGE_MIN", slot::RANGE_MIN as i64), ("RANGE_MAX", slot::RANGE_MAX as i64),
        ("RANGE_CURRENT", slot::RANGE_CURRENT as i64), ("COLLECTION_ROWS", slot::COLLECTION_ROWS as i64), ("ITEM_INDEX", slot::ITEM_INDEX as i64),
        ("CHILD_COUNT", slot::CHILD_COUNT as i64), ("CHILDREN", slot::CHILDREN as i64),
        ("CLASS", string::CLASS as i64), ("TEXT", string::TEXT as i64), ("DESCRIPTION", string::CONTENT_DESCRIPTION as i64), ("HINT", string::HINT as i64),
        ("STATE", string::STATE as i64), ("PANE_TITLE", string::PANE_TITLE as i64), ("TOOLTIP", string::TOOLTIP as i64), ("STRINGS", string::COUNT as i64),
        ("CHECKABLE", flag::CHECKABLE as i64), ("CHECKED", flag::CHECKED as i64), ("CLICKABLE", flag::CLICKABLE as i64), ("ENABLED", flag::ENABLED as i64),
        ("FOCUSABLE", flag::FOCUSABLE as i64), ("FOCUSED", flag::FOCUSED as i64), ("ACCESSIBILITY_FOCUSED", flag::ACCESSIBILITY_FOCUSED as i64),
        ("SELECTED", flag::SELECTED as i64), ("PASSWORD", flag::PASSWORD as i64), ("EDITABLE", flag::EDITABLE as i64), ("SCROLLABLE", flag::SCROLLABLE as i64),
        ("MULTILINE", flag::MULTILINE as i64), ("VISIBLE", flag::VISIBLE as i64), ("HEADING", flag::HEADING as i64),
        ("EVENT_STRIDE", EVENT_STRIDE as i64),
    ];
    for (name, v) in want {
        assert_eq!(c.get(*name), Some(v), "LapisAccessibility.java {name}");
    }
    assert_eq!(slot::VERSION_1, 1, "valid() in the Java file checks version 1");
    assert!(JAVA.contains("NO_ID = Integer.MIN_VALUE") && NO_ID == i32::MIN);
}

#[test]
fn firmware_natives_match_the_registered_table() {
    crate::android::check_natives(JAVA, &super::natives::table());
    assert!(JAVA.contains("static void deliver(View view, int[] events, String[] text)"), "the upcall's descriptor is (Landroid/view/View;[I[Ljava/lang/String;)V");
}

/// The first query waits (bounded, in the glue) for the host's first full tree, so TalkBack's very
/// first `nativeNode` already sees the window's children; the events it raised go out with the next flush.
#[test]
fn the_first_query_answers_from_the_full_tree_the_activation_brought() {
    struct Waiting(Arc<Host>, Mutex<Option<TreeUpdate>>);
    impl Owner for Waiting {
        fn activate(&self) {
            *self.0.activated.lock() += 1;
        }
        fn initial_tree(&self) -> Option<TreeUpdate> {
            self.activate();
            self.1.lock().take()
        }
        fn action(&self, r: ActionRequest) {
            self.0.actions.lock().push(r);
        }
        fn drain(&self) {}
    }
    let _g = fake::lock();
    start_fake();
    let host = Arc::new(Host::default());
    let (ime, ptr) = surface();
    let a = Adapter::attach(Arc::new(Waiting(host.clone(), Mutex::new(Some(sample(2, "cd", caret((101, 2))))))), ime.session());
    let (root, _) = node(ptr, HOST_VIEW_ID, 0, 0).expect("the root answers from the full tree at the first query");
    assert_eq!(*host.activated.lock(), 1);
    assert!(root[slot::CHILD_COUNT] > 0, "{root:?}");
    assert_eq!(root[slot::CHILDREN], a.model().virtual_id(NodeId(2)));
    assert_eq!(find_focus(ptr, 1), a.model().virtual_id(NodeId(2)));
    assert_eq!(*host.activated.lock(), 1, "activated once");
    // the full tree's events: out with the next flush (the UI worker's wake), not inside the query
    assert!(delivered().is_empty());
    let t = std::thread::spawn({ let a = a.clone(); move || super::wake(&a) });
    assert!(t.join().unwrap());
    assert_eq!(crate::android::jni::test_main::pump(), 1);
    let ev = delivered();
    assert!(ev.iter().any(|e| e.0 == event::WINDOW_CONTENT_CHANGED && e.1 == HOST_VIEW_ID), "{ev:?}");
    Adapter::detach(&a);
    crate::android::jni::test_main::pump();
    delivered();
    close(ime, ptr);
    unload_fake();
}

#[test]
fn form_and_talkback_share_live_ids_across_focus_changes() {
    let mut m = model();
    let id = vid(&mut m, 7);
    let fields = m.fields(None);
    assert_eq!(fields.0.len(), 1);
    assert_eq!(m.field_id(id), Some(fields.0[0].id));
    assert_eq!(m.virtual_id(fields.0[0].id), id);
    assert_eq!(m.field_id(0), None);
    let out = m.perform(id, action::SET_TEXT, 0, 0, Some("A😀".into()));
    let r = out.request.unwrap();
    assert_eq!(r.target_node, NodeId(7));
    assert_eq!(r.action, Action::SetValue);
    assert!(matches!(r.data, Some(ActionData::Value(v)) if &*v == "A😀"));
    let root = Node::new(Role::Window);
    m.apply(TreeUpdate { nodes: vec![(NodeId(1), root)], tree: None, tree_id: TreeId::ROOT, focus: NodeId(1) });
    assert!(m.fields(None).0.is_empty());
    assert_eq!(m.field_id(id), None);
}

#[test]
fn text_changed_event_does_not_split_shared_high_surrogate() {
    let mut m = Model::default();
    m.apply(sample(7, "😀z", caret((101, 2))));
    let mut up = sample(7, "😁z", caret((101, 2)));
    up.tree = None;
    let ev = m.apply(up);
    let t = ev.iter().find(|e| e.kind == event::VIEW_TEXT_CHANGED).expect("text changed");
    assert_eq!((t.i[0], t.i[1], t.i[2]), (3, 2, 2));
}
