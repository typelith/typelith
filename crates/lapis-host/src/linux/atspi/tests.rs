//! The tree → AT-SPI2 mapping without a bus: queries go through `lith_dbus::server::dispatch` exactly as the reader
//! thread runs them, events are read off `Model::apply`.
use super::interfaces::{state, ACCESSIBLE, ACTION, CACHE, CACHE_PATH, COMPONENT, EDITABLE_TEXT, SELECTION, TEXT, VALUE};
use super::bounds::{segment_at, segments, Unit};
use super::tree::{Exported, Target};
use accesskit::{Action, ActionData, ActionRequest, Node, NodeId, Rect, Role, TextDirection, TextPosition, TextSelection, Toggled, TreeId, TreeInfo, TreeUpdate};
use lith_dbus::server::{dispatch, PROPERTIES};
use lith_dbus::sig::Sig;
use lith_dbus::{Message, MessageType, Value};
use std::sync::Arc;
use parking_lot::Mutex;

pub(super) fn sample(focus: u64) -> TreeUpdate {
    let mut root = Node::new(Role::Window);
    root.set_label("Demo");
    root.set_bounds(Rect::new(0.0, 0.0, 400.0, 300.0));
    root.set_children(vec![NodeId(2), NodeId(3), NodeId(4), NodeId(5), NodeId(6), NodeId(8)]);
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
    label.set_bounds(Rect::new(10.0, 90.0, 200.0, 110.0));
    let mut slider = Node::new(Role::Slider);
    slider.set_label("Volume");
    slider.set_numeric_value(3.0);
    slider.set_min_numeric_value(0.0);
    slider.set_max_numeric_value(10.0);
    slider.add_action(Action::SetValue);
    slider.add_action(Action::Focus);
    let mut group = Node::new(Role::GenericContainer);
    group.set_children(vec![NodeId(7)]);
    let mut input = Node::new(Role::TextInput);
    input.set_label("Name");
    input.set_value("abc");
    input.add_action(Action::Focus);
    let mut hidden = Node::new(Role::Button);
    hidden.set_label("Secret");
    hidden.set_hidden();
    let mut tree = TreeInfo::new(NodeId(1));
    tree.toolkit_name = Some("Lapis".into());
    TreeUpdate {
        nodes: vec![
            (NodeId(1), root),
            (NodeId(2), button),
            (NodeId(3), check),
            (NodeId(4), label),
            (NodeId(5), slider),
            (NodeId(6), group),
            (NodeId(7), input),
            (NodeId(8), hidden),
        ],
        tree: Some(tree),
        tree_id: TreeId::ROOT,
        focus: NodeId(focus),
    }
}

fn exported() -> (Arc<Exported>, Arc<Mutex<Vec<ActionRequest>>>) {
    let got = Arc::new(Mutex::new(Vec::new()));
    let sink = got.clone();
    let e = Arc::new(Exported::new(Box::new(move |r| sink.lock().push(r))));
    {
        let mut m = e.lock();
        m.bus_name = ":1.7".into();
        m.apply(sample(2));
    }
    (e, got)
}

fn call(e: &Exported, target: &str, iface: &str, member: &str, args: &[Value]) -> Vec<Value> {
    let path = if target == "root" { Target::Root.path() } else { Target::Node(NodeId(target.parse().unwrap())).path() };
    let mut m = Message::method_call(Some(":1.7"), &path, Some(iface), member).with_values(args).unwrap();
    m.serial = 1;
    let r = dispatch(e, &m);
    assert_eq!(r.kind, MessageType::MethodReturn, "{iface}.{member} on {target}: {:?} {:?}", r.error_name, r.first_string());
    r.values().unwrap()
}
fn prop(e: &Exported, target: &str, iface: &str, name: &str) -> Value {
    match call(e, target, PROPERTIES, "Get", &[Value::str(iface), Value::str(name)]).pop() {
        Some(Value::Variant(v)) => *v,
        other => panic!("{other:?}"),
    }
}
fn r(id: u64) -> Value {
    Value::Struct(vec![Value::str(":1.7"), Value::Path(Target::Node(NodeId(id)).path())])
}
fn refs(ids: &[u64]) -> Value {
    Value::Array(Sig::Struct(vec![Sig::Str, Sig::Path]), ids.iter().map(|i| r(*i)).collect())
}
fn state_bits(e: &Exported, target: &str) -> u64 {
    match call(e, target, ACCESSIBLE, "GetState", &[]).as_slice() {
        [Value::Array(_, w)] => match w.as_slice() {
            [Value::U32(a), Value::U32(b)] => *a as u64 | (*b as u64) << 32,
            _ => panic!(),
        },
        other => panic!("{other:?}"),
    }
}

#[test]
fn paths_name_one_object_each() {
    assert_eq!(Target::parse("/org/a11y/atspi/accessible/root"), Some(Target::Root));
    assert_eq!(Target::parse("/org/a11y/atspi/accessible/42"), Some(Target::Node(NodeId(42))));
    assert_eq!(Target::Node(NodeId(42)).path(), "/org/a11y/atspi/accessible/42");
    for bad in ["/org/a11y/atspi/accessible/042", "/org/a11y/atspi/accessible/", "/org/a11y/atspi/accessible/x1", "/x/1", "/org/a11y/atspi/accessible/99999999999999999999"] {
        assert_eq!(Target::parse(bad), None, "{bad}");
    }
}

#[test]
fn the_tree_walks_like_an_at_sees_it() {
    let (e, _) = exported();
    // the application: one frame, the Lapis toolkit
    assert_eq!(call(&e, "root", ACCESSIBLE, "GetChildren", &[]), vec![refs(&[1])]);
    assert_eq!(call(&e, "root", ACCESSIBLE, "GetRole", &[]), vec![Value::U32(75)]);
    assert_eq!(prop(&e, "root", "org.a11y.atspi.Application", "ToolkitName"), Value::str("Lapis"));
    assert_eq!(prop(&e, "root", ACCESSIBLE, "ChildCount"), Value::I32(1));
    // the frame's children skip the generic container (its text field moves up) and the hidden button
    assert_eq!(call(&e, "1", ACCESSIBLE, "GetChildren", &[]), vec![refs(&[2, 3, 4, 5, 7])]);
    assert_eq!(call(&e, "1", ACCESSIBLE, "GetChildAtIndex", &[Value::I32(4)]), vec![r(7)]);
    assert_eq!(call(&e, "7", ACCESSIBLE, "GetIndexInParent", &[]), vec![Value::I32(4)]);
    assert_eq!(prop(&e, "7", ACCESSIBLE, "Parent"), r(1));
    assert_eq!(prop(&e, "1", ACCESSIBLE, "Parent"), Value::Struct(vec![Value::str(":1.7"), Value::Path(Target::Root.path())]));
    let roles: Vec<_> = [1, 2, 3, 4, 5, 7].iter().map(|i| call(&e, &i.to_string(), ACCESSIBLE, "GetRole", &[]).remove(0)).collect();
    assert_eq!(roles, [23, 43, 7, 29, 51, 79].map(Value::U32).to_vec());
    assert_eq!(call(&e, "2", ACCESSIBLE, "GetRoleName", &[]), vec![Value::str("push button")]);
    assert_eq!(prop(&e, "2", ACCESSIBLE, "Name"), Value::str("OK"));
    assert_eq!(prop(&e, "4", ACCESSIBLE, "Name"), Value::str("Hello world"), "a label's name is its value");
    assert_eq!(prop(&e, "1", ACCESSIBLE, "Name"), Value::str("Demo"));
    // interfaces by capability
    let ifaces = |id: &str| match call(&e, id, ACCESSIBLE, "GetInterfaces", &[]).remove(0) {
        Value::Array(_, v) => v.into_iter().map(|x| if let Value::Str(s) = x { s } else { panic!() }).collect::<Vec<_>>(),
        _ => panic!(),
    };
    assert_eq!(ifaces("2"), [ACCESSIBLE, COMPONENT, ACTION]);
    assert_eq!(ifaces("4"), [ACCESSIBLE, COMPONENT, TEXT]);
    assert_eq!(ifaces("5"), [ACCESSIBLE, COMPONENT, VALUE]);
    assert_eq!(ifaces("7"), [ACCESSIBLE, COMPONENT, TEXT, EDITABLE_TEXT]);
    // a node that is not in the tree is gone
    let mut gone = Message::method_call(Some(":1.7"), &Target::Node(NodeId(99)).path(), Some(ACCESSIBLE), "GetRole");
    gone.serial = 1;
    assert_eq!(dispatch(&*e, &gone).error_name.as_deref(), Some("org.freedesktop.DBus.Error.UnknownObject"));
}

#[test]
fn states_follow_the_node() {
    let (e, _) = exported();
    let has = |bits: u64, s: u32| bits & (1 << s) != 0;
    let button = state_bits(&e, "2");
    for s in [state::ENABLED, state::SENSITIVE, state::VISIBLE, state::SHOWING, state::FOCUSABLE, state::FOCUSED] {
        assert!(has(button, s), "button lacks state {s}");
    }
    assert!(!has(button, state::CHECKABLE));
    let check = state_bits(&e, "3");
    assert!(has(check, state::CHECKABLE) && has(check, state::CHECKED) && !has(check, state::FOCUSED));
    let input = state_bits(&e, "7");
    assert!(has(input, state::EDITABLE) && has(input, state::SINGLE_LINE));
    assert!(has(state_bits(&e, "1"), state::ACTIVE), "the focused window's frame is active");
}

/// What GetExtents says is where Contains and GetAccessibleAtPoint find the node, in every coordinate space.
#[test]
fn extents_and_hits_use_the_same_coordinates() {
    let (e, got) = exported();
    let node = |role, rect: [f64; 4], children: &[u64]| {
        let mut n = Node::new(role);
        n.set_bounds(Rect::new(rect[0], rect[1], rect[2], rect[3]));
        n.set_children(children.iter().map(|i| NodeId(*i)).collect::<Vec<_>>());
        n
    };
    let mut panel = node(Role::Group, [100., 100., 300., 200.], &[3]);
    panel.set_label("Panel");
    let mut button = node(Role::Button, [110., 110., 130., 130.], &[]);
    button.set_label("OK");
    button.add_action(Action::ScrollToPoint);
    {
        let mut m = e.lock();
        m.apply(TreeUpdate {
            nodes: vec![
                (NodeId(1), node(Role::Window, [0., 0., 400., 300.], &[2])),
                (NodeId(2), panel),
                (NodeId(3), node(Role::GenericContainer, [105., 105., 200., 200.], &[4])), // no AT sees it
                (NodeId(4), button),
            ],
            tree: None,
            tree_id: TreeId::ROOT,
            focus: NodeId(1),
        });
        m.origin = (1000., 2000.);
    }
    assert_eq!(prop(&e, "4", ACCESSIBLE, "Parent"), r(2));
    for (coord, at) in [(0u32, [1110, 2110]), (1, [110, 110]), (2, [10, 10])] {
        assert_eq!(call(&e, "4", COMPONENT, "GetExtents", &[Value::U32(coord)]), vec![Value::Struct([at[0], at[1], 20, 20].map(Value::I32).to_vec())]);
        let point = |d: i32| [Value::I32(at[0] + d), Value::I32(at[1] + d), Value::U32(coord)];
        assert_eq!(call(&e, "4", COMPONENT, "Contains", &point(10)), vec![Value::Bool(true)], "{coord}");
        assert_eq!(call(&e, "4", COMPONENT, "Contains", &point(-1)), vec![Value::Bool(false)], "{coord}");
        assert_eq!(call(&e, "4", COMPONENT, "GetAccessibleAtPoint", &point(10)), vec![r(4)], "{coord}");
        call(&e, "4", COMPONENT, "ScrollToPoint", &[Value::U32(coord), Value::I32(at[0]), Value::I32(at[1])]);
        let asked = got.lock().pop().and_then(|r| r.data);
        assert_eq!(asked, Some(ActionData::ScrollToPoint(accesskit::Point::new(110., 110.))), "{coord}");
    }
}

#[test]
fn components_actions_text_and_value() {
    let (e, got) = exported();
    assert_eq!(call(&e, "2", COMPONENT, "GetExtents", &[Value::U32(1)]), vec![Value::Struct([10, 20, 100, 30].map(Value::I32).to_vec())]);
    e.lock().origin = (100.0, 200.0);
    assert_eq!(call(&e, "2", COMPONENT, "GetExtents", &[Value::U32(0)]), vec![Value::Struct([110, 220, 100, 30].map(Value::I32).to_vec())]);
    assert_eq!(call(&e, "2", COMPONENT, "GetSize", &[]), vec![Value::I32(100), Value::I32(30)]);
    assert_eq!(call(&e, "1", COMPONENT, "GetAccessibleAtPoint", &[Value::I32(50), Value::I32(30), Value::U32(1)]), vec![r(2)]);
    assert_eq!(call(&e, "1", COMPONENT, "GetAccessibleAtPoint", &[Value::I32(150), Value::I32(230), Value::U32(0)]), vec![r(2)]);
    assert_eq!(call(&e, "2", COMPONENT, "Contains", &[Value::I32(5), Value::I32(5), Value::U32(1)]), vec![Value::Bool(false)]);

    assert_eq!(prop(&e, "2", ACTION, "NActions"), Value::I32(1));
    assert_eq!(call(&e, "2", ACTION, "GetName", &[Value::I32(0)]), vec![Value::str("click")]);
    assert_eq!(call(&e, "2", ACTION, "DoAction", &[Value::I32(0)]), vec![Value::Bool(true)]);
    assert_eq!(call(&e, "2", ACTION, "DoAction", &[Value::I32(5)]), vec![Value::Bool(false)]);
    assert_eq!(call(&e, "3", COMPONENT, "GrabFocus", &[]), vec![Value::Bool(true)]);
    let set = Message::method_call(Some(":1.7"), &Target::Node(NodeId(5)).path(), Some(PROPERTIES), "Set")
        .with_values(&[Value::str(VALUE), Value::str("CurrentValue"), Value::variant(Value::F64(7.5))])
        .unwrap();
    assert_eq!(dispatch(&*e, &set).kind, MessageType::MethodReturn);
    let got: Vec<_> = got.lock().iter().map(|r| (r.action, r.target_node, r.data.clone())).collect();
    assert_eq!(
        got,
        vec![(Action::Click, NodeId(2), None), (Action::Focus, NodeId(3), None), (Action::SetValue, NodeId(5), Some(ActionData::NumericValue(7.5)))]
    );

    assert_eq!(prop(&e, "4", TEXT, "CharacterCount"), Value::I32(11));
    assert_eq!(call(&e, "4", TEXT, "GetText", &[Value::I32(0), Value::I32(-1)]), vec![Value::str("Hello world")]);
    assert_eq!(call(&e, "4", TEXT, "GetText", &[Value::I32(6), Value::I32(8)]), vec![Value::str("wo")]);
    assert_eq!(call(&e, "4", TEXT, "GetTextAtOffset", &[Value::I32(7), Value::U32(1)]), vec![Value::str("world"), Value::I32(6), Value::I32(11)]);
    assert_eq!(call(&e, "4", TEXT, "GetTextBeforeOffset", &[Value::I32(7), Value::U32(1)]), vec![Value::str("Hello "), Value::I32(0), Value::I32(6)]);
    assert_eq!(call(&e, "4", TEXT, "GetStringAtOffset", &[Value::I32(1), Value::U32(0)]), vec![Value::str("e"), Value::I32(1), Value::I32(2)]);
    assert_eq!(call(&e, "4", TEXT, "GetCharacterAtOffset", &[Value::I32(4)]), vec![Value::I32('o' as i32)]);
    assert_eq!(call(&e, "7", TEXT, "GetText", &[Value::I32(0), Value::I32(-1)]), vec![Value::str("abc")]);

    assert_eq!(prop(&e, "5", VALUE, "CurrentValue"), Value::F64(3.0));
    assert_eq!(prop(&e, "5", VALUE, "MaximumValue"), Value::F64(10.0));
}

#[test]
fn text_segments() {
    let c: Vec<char> = "ab cd\nef".chars().collect();
    assert_eq!(segments(&c, Unit::WordStart), vec![(0, 3), (3, 6), (6, 8)]);
    assert_eq!(segments(&c, Unit::WordEnd), vec![(0, 2), (2, 5), (5, 8)]);
    assert_eq!(segments(&c, Unit::LineStart), vec![(0, 6), (6, 8)]);
    assert_eq!(segments(&c, Unit::LineEnd), vec![(0, 5), (5, 8)]);
    assert_eq!(segment_at("ab cd\nef", 8, Unit::LineStart, 0), ("ef".into(), 6, 8), "the end offset belongs to the last segment");
    assert_eq!(segment_at("ab cd\nef", 1, Unit::WordStart, 1), ("cd\n".into(), 3, 6));
    assert_eq!(segment_at("ab", 0, Unit::WordStart, -1), (String::new(), 0, 0));
    assert_eq!(segment_at("你好", 1, Unit::Char, 0), ("好".into(), 1, 2), "offsets count characters, not bytes");
    // UAX #29: punctuation is not part of a word, an apostrophe inside one is; Chinese without a dictionary goes per character
    let t = "Don't stop, (we) can.";
    assert_eq!(segment_at(t, 2, Unit::Word, 0), ("Don't".into(), 0, 5));
    assert_eq!(segment_at(t, 10, Unit::Word, 0), ("stop".into(), 6, 10), "after a word: that word");
    assert_eq!(segment_at(t, 12, Unit::Word, 0), ("stop".into(), 6, 10), "between words: the word before");
    assert_eq!(segment_at(t, 13, Unit::WordStart, 0), ("we) ".into(), 13, 17));
    assert_eq!(segment_at(t, 13, Unit::WordEnd, 0), (", (we".into(), 10, 15));
    assert_eq!(segment_at("我爱北京", 2, Unit::Word, 0), ("北".into(), 2, 3));
    // offsets after an astral character stay character offsets
    assert_eq!(segment_at("😀 ok go", 3, Unit::Word, 0), ("ok".into(), 2, 4));
    // sentences: with their trailing spaces (START), or the spaces before them (END), or bare (granularity)
    let t = "Hi there. How are you?  Fine.";
    assert_eq!(segment_at(t, 12, Unit::SentenceStart, 0), ("How are you?  ".into(), 10, 24));
    assert_eq!(segment_at(t, 12, Unit::SentenceEnd, 0), (" How are you?".into(), 9, 22));
    assert_eq!(segment_at(t, 12, Unit::Sentence, 0), ("How are you?".into(), 10, 22));
    assert_eq!(segment_at(t, 23, Unit::Sentence, 0), ("How are you?".into(), 10, 22));
    assert_eq!(segment_at(t, 12, Unit::SentenceStart, 1), ("Fine.".into(), 24, 29));
    assert_eq!(segment_at(t, 3, Unit::SentenceEnd, -1), (String::new(), 0, 0));
}

#[test]
fn tree_changes_raise_events() {
    let (e, _) = exported();
    let at = |ev: &super::Event| if ev.is_cache() { "cache".to_owned() } else { ev.target.path().rsplit('/').next().unwrap().to_owned() };
    let summary = |events: Vec<super::Event>| events.iter().map(|ev| format!("{} {} {} {}", at(ev), ev.member, ev.kind, ev.detail1)).collect::<Vec<_>>();
    let mut m = e.lock();
    // rename, move the focus, untoggle, add a child
    let mut u = sample(3);
    u.tree = None;
    let (_, button) = u.nodes.iter_mut().find(|(id, _)| *id == NodeId(2)).unwrap();
    button.set_label("Save");
    let (_, check) = u.nodes.iter_mut().find(|(id, _)| *id == NodeId(3)).unwrap();
    check.set_toggled(Toggled::False);
    let (_, root) = u.nodes.iter_mut().find(|(id, _)| *id == NodeId(1)).unwrap();
    root.set_children(vec![NodeId(2), NodeId(3), NodeId(4), NodeId(5), NodeId(6), NodeId(8), NodeId(9)]);
    let mut extra = Node::new(Role::Link);
    extra.set_label("More");
    u.nodes.push((NodeId(9), extra));
    let mut got = summary(m.apply(u));
    got.sort();
    assert_eq!(
        got,
        [
            "1 ChildrenChanged add 5",
            "2 PropertyChange accessible-name 0",
            "2 StateChanged focused 0",
            "3 Focus  0",
            "3 StateChanged checked 0",
            "3 StateChanged focused 1",
            "cache AddAccessible  0",
        ]
    );
    // the any_data of the name change and the added child
    let mut u = sample(3);
    u.tree = None;
    let (_, button) = u.nodes.iter_mut().find(|(id, _)| *id == NodeId(2)).unwrap();
    button.set_label("Done");
    let ev = m.apply(u);
    let name = ev.iter().find(|x| x.member == "PropertyChange").unwrap();
    assert_eq!(name.data, Value::str("Done"));
    let msg = name.message().unwrap();
    assert_eq!((msg.interface.as_deref(), msg.member.as_deref(), msg.signature.as_str()), (Some("org.a11y.atspi.Event.Object"), Some("PropertyChange"), "siiva{sv}"));
    let removed = ev.iter().find(|x| x.member == "ChildrenChanged").unwrap();
    assert_eq!((removed.kind.as_str(), removed.target, removed.data.clone()), ("remove", Target::Node(NodeId(1)), r(9)));
    // the cache follows: RemoveAccessible with the reference, on the cache object
    let gone = ev.iter().find(|x| x.is_cache()).unwrap();
    assert_eq!((gone.member, gone.data.clone()), ("RemoveAccessible", r(9)));
    let msg = gone.message().unwrap();
    assert_eq!((msg.path.as_deref(), msg.interface.as_deref(), msg.signature.as_str()), (Some(CACHE_PATH), Some(CACHE), "(so)"));
    // the window losing the focus deactivates the frame
    assert_eq!(summary(m.set_host_focused(false)), ["3 StateChanged focused 0", "1 StateChanged active 0"]);
}

// ───────── text ranges, edits, Selection, Cache ─────────

/// A window with a wrapped two-line input ("ab " + "cd", runs 100 / 101 at 10 px per character) and a
/// multi-selectable list box (option 4 selected, 5 not).
fn text_tree(anchor: (u64, usize), focus: (u64, usize), second: &str) -> TreeUpdate {
    let mut root = Node::new(Role::Window);
    root.set_bounds(Rect::new(0.0, 0.0, 400.0, 300.0));
    root.set_children(vec![NodeId(2), NodeId(3)]);
    let mut input = Node::new(Role::MultilineTextInput);
    input.set_label("Note");
    input.set_value(format!("ab {second}"));
    input.set_bounds(Rect::new(10.0, 20.0, 210.0, 80.0));
    input.add_action(Action::Focus);
    input.add_action(Action::SetValue);
    input.set_children(vec![NodeId(100), NodeId(101)]);
    input.set_text_selection(TextSelection {
        anchor: TextPosition { node: NodeId(anchor.0), character_index: anchor.1 },
        focus: TextPosition { node: NodeId(focus.0), character_index: focus.1 },
    });
    let run = |value: &str, y: f64| {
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
    };
    let mut list = Node::new(Role::ListBox);
    list.set_label("Fruit");
    list.set_multiselectable();
    list.set_children(vec![NodeId(4), NodeId(5)]);
    let option = |label: &str, sel: bool| {
        let mut o = Node::new(Role::ListBoxOption);
        o.set_label(label);
        o.set_selected(sel);
        o.add_action(Action::Click);
        o
    };
    TreeUpdate {
        nodes: vec![
            (NodeId(1), root),
            (NodeId(2), input),
            (NodeId(100), run("ab ", 20.0)),
            (NodeId(101), run(second, 36.0)),
            (NodeId(3), list),
            (NodeId(4), option("Apple", true)),
            (NodeId(5), option("Pear", false)),
        ],
        tree: Some(TreeInfo::new(NodeId(1))),
        tree_id: TreeId::ROOT,
        focus: NodeId(2),
    }
}

fn text_exported(update: TreeUpdate) -> (Arc<Exported>, Arc<Mutex<Vec<ActionRequest>>>) {
    let got = Arc::new(Mutex::new(Vec::new()));
    let sink = got.clone();
    let e = Arc::new(Exported::new(Box::new(move |r| sink.lock().push(r))));
    {
        let mut m = e.lock();
        m.bus_name = ":1.7".into();
        m.origin = (100.0, 50.0);
        m.apply(update);
    }
    (e, got)
}

fn ints(v: Vec<Value>) -> Vec<i32> {
    v.into_iter().map(|x| if let Value::I32(i) = x { i } else { panic!("{x:?}") }).collect()
}

#[test]
fn text_caret_selection_and_glyph_boxes() {
    // caret after "a", selection "b c" (anchor 1, focus 4)
    let (e, got) = text_exported(text_tree((100, 1), (101, 1), "cd"));
    assert_eq!(call(&e, "2", TEXT, "GetText", &[Value::I32(0), Value::I32(-1)]), vec![Value::str("ab cd")]);
    assert_eq!(prop(&e, "2", TEXT, "CharacterCount"), Value::I32(5));
    assert_eq!(prop(&e, "2", TEXT, "CaretOffset"), Value::I32(4));
    assert_eq!(ints(call(&e, "2", TEXT, "GetNSelections", &[])), [1]);
    assert_eq!(ints(call(&e, "2", TEXT, "GetSelection", &[Value::I32(0)])), [1, 4]);
    // glyph boxes: "c" is the first character of the second line; SCREEN adds the window origin
    assert_eq!(ints(call(&e, "2", TEXT, "GetCharacterExtents", &[Value::I32(3), Value::U32(1)])), [10, 36, 10, 16]);
    assert_eq!(ints(call(&e, "2", TEXT, "GetCharacterExtents", &[Value::I32(3), Value::U32(0)])), [110, 86, 10, 16]);
    assert_eq!(ints(call(&e, "2", TEXT, "GetRangeExtents", &[Value::I32(0), Value::I32(2), Value::U32(1)])), [10, 20, 20, 16]);
    assert_eq!(ints(call(&e, "2", TEXT, "GetOffsetAtPoint", &[Value::I32(22), Value::I32(40), Value::U32(1)])), [4]);
    assert_eq!(ints(call(&e, "2", TEXT, "GetOffsetAtPoint", &[Value::I32(122), Value::I32(90), Value::U32(0)])), [4]);
    // the visual line around an offset, not the paragraph
    assert_eq!(call(&e, "2", TEXT, "GetStringAtOffset", &[Value::I32(4), Value::U32(3)]), vec![Value::str("cd"), Value::I32(3), Value::I32(5)]);
    // setting the caret / a selection is a SetTextSelection on the input, in AccessKit text positions
    assert_eq!(call(&e, "2", TEXT, "SetCaretOffset", &[Value::I32(2)]), vec![Value::Bool(true)]);
    assert_eq!(call(&e, "2", TEXT, "SetSelection", &[Value::I32(0), Value::I32(4), Value::I32(0)]), vec![Value::Bool(true)]);
    assert_eq!(call(&e, "2", TEXT, "AddSelection", &[Value::I32(0), Value::I32(1)]), vec![Value::Bool(false)], "one selection only");
    assert_eq!(call(&e, "2", TEXT, "RemoveSelection", &[Value::I32(0)]), vec![Value::Bool(true)]);
    let pos = |node: u64, character_index: usize| TextPosition { node: NodeId(node), character_index };
    let sels: Vec<_> = got
        .lock()
        .drain(..)
        .map(|r| {
            assert_eq!((r.action, r.target_node), (Action::SetTextSelection, NodeId(2)));
            match r.data {
                Some(ActionData::SetTextSelection(s)) => (s.anchor, s.focus),
                other => panic!("{other:?}"),
            }
        })
        .collect();
    assert_eq!(sels[0], (pos(100, 2), pos(100, 2)));
    assert_eq!(sels[1].0, pos(101, 1), "the anchor stays where the AT put it (offset 4)");
    assert_eq!(sels[1].1, pos(100, 0));
    assert_eq!(sels[2], (pos(101, 1), pos(101, 1)), "removing the selection leaves the caret");
}

#[test]
fn editable_text_becomes_range_edits() {
    let (e, got) = text_exported(text_tree((101, 2), (101, 2), "cd"));
    assert_eq!(call(&e, "2", EDITABLE_TEXT, "InsertText", &[Value::I32(3), Value::str("XY"), Value::I32(-1)]), vec![Value::Bool(true)]);
    // the length counts UTF-8 bytes (ATK): 3 bytes of "éZz" are "éZ"
    assert_eq!(call(&e, "2", EDITABLE_TEXT, "InsertText", &[Value::I32(99), Value::str("éZz"), Value::I32(3)]), vec![Value::Bool(true)]);
    assert_eq!(call(&e, "2", EDITABLE_TEXT, "DeleteText", &[Value::I32(4), Value::I32(1)]), vec![Value::Bool(true)]);
    assert_eq!(call(&e, "2", EDITABLE_TEXT, "SetTextContents", &[Value::str("new")]), vec![Value::Bool(true)]);
    assert_eq!(call(&e, "2", EDITABLE_TEXT, "PasteText", &[Value::I32(0)]), vec![Value::Bool(false)]);
    let edits: Vec<String> = got
        .lock()
        .drain(..)
        .map(|r| match (r.action, r.data) {
            (Action::SetTextSelection, Some(ActionData::SetTextSelection(s))) => format!("select {:?}-{:?}", (s.anchor.node.0, s.anchor.character_index), (s.focus.node.0, s.focus.character_index)),
            (Action::ReplaceSelectedText, Some(ActionData::Value(v))) => format!("replace {v:?}"),
            (Action::SetValue, Some(ActionData::Value(v))) => format!("value {v:?}"),
            other => panic!("{other:?}"),
        })
        .collect();
    assert_eq!(
        edits,
        [
            "select (101, 0)-(101, 0)",
            "replace \"XY\"",
            "select (101, 2)-(101, 2)",
            "replace \"éZ\"",
            "select (100, 1)-(101, 1)",
            "replace \"\"",
            "value \"new\"",
        ]
    );
    // without lines (a value-only input) the edit is the new whole value
    let (e, got) = exported();
    assert_eq!(call(&e, "7", EDITABLE_TEXT, "InsertText", &[Value::I32(1), Value::str("-"), Value::I32(-1)]), vec![Value::Bool(true)]);
    assert!(matches!(got.lock().pop(), Some(ActionRequest { action: Action::SetValue, data: Some(ActionData::Value(v)), .. }) if &*v == "a-bc"));
    // a label has Text but no EditableText
    let mut m = Message::method_call(Some(":1.7"), &Target::Node(NodeId(4)).path(), Some(EDITABLE_TEXT), "SetTextContents").with_values(&[Value::str("x")]).unwrap();
    m.serial = 1;
    assert_eq!(dispatch(&*e, &m).kind, MessageType::Error);
}

#[test]
fn text_edits_and_caret_moves_raise_text_events() {
    let (e, _) = text_exported(text_tree((101, 2), (101, 2), "cd"));
    // type "e" at the end: the run grows, the caret moves
    let mut next = text_tree((101, 3), (101, 3), "cde");
    next.tree = None;
    let events = e.lock().apply(next);
    let text: Vec<_> = events.iter().filter(|ev| ev.member.starts_with("Text")).map(|ev| (ev.member, ev.kind.as_str(), ev.detail1, ev.detail2, ev.data.clone())).collect();
    assert_eq!(text, [("TextChanged", "insert", 5, 1, Value::str("e")), ("TextCaretMoved", "", 6, 0, Value::I32(0))]);
    // select backwards over "de"
    let mut next = text_tree((101, 3), (101, 1), "cde");
    next.tree = None;
    let events = e.lock().apply(next);
    let members: Vec<_> = events.iter().map(|ev| ev.member).collect();
    assert_eq!(members, ["TextCaretMoved", "TextSelectionChanged"]);
}

#[test]
fn line_only_changes_raise_text_changed_on_the_input() {
    let (e, _) = text_exported(text_tree((100, 0), (100, 0), "cd"));
    // only the second line's run changes (the input node, its value and selection stay the same)
    let mut next = text_tree((100, 0), (100, 0), "cXd");
    next.tree = None;
    next.nodes.retain(|(id, _)| id.0 == 101);
    let events = e.lock().apply(next);
    let text: Vec<_> = events.iter().map(|ev| (ev.target, ev.member, ev.kind.as_str(), ev.detail1, ev.detail2, ev.data.clone())).collect();
    assert_eq!(text, [(Target::Node(NodeId(2)), "TextChanged", "insert", 4, 1, Value::str("X"))], "the minimal change, on the input, once");
    // a line going away (the input's children change too): one delete for the whole line's text
    let mut next = text_tree((100, 0), (100, 0), "cXd");
    next.tree = None;
    let (_, input) = next.nodes.iter_mut().find(|(id, _)| id.0 == 2).unwrap();
    input.set_children(vec![NodeId(100)]);
    next.nodes.retain(|(id, _)| id.0 == 2);
    let events = e.lock().apply(next);
    let text: Vec<_> = events.iter().filter(|ev| ev.member == "TextChanged").map(|ev| (ev.kind.as_str(), ev.detail1, ev.detail2, ev.data.clone())).collect();
    assert_eq!(text, [("delete", 3, 3, Value::str("cXd"))]);
}

#[test]
fn cache_signals_follow_the_tree() {
    let (e, _) = text_exported(text_tree((100, 0), (100, 0), "cd"));
    // a new option appears: AddAccessible with the same item GetItems gives
    let mut next = text_tree((100, 0), (100, 0), "cd");
    next.tree = None;
    next.nodes.retain(|(id, _)| id.0 == 3);
    next.nodes[0].1.set_children(vec![NodeId(4), NodeId(5), NodeId(6)]);
    let mut kiwi = Node::new(Role::ListBoxOption);
    kiwi.set_label("Kiwi");
    kiwi.set_selected(false);
    next.nodes.push((NodeId(6), kiwi));
    let events = e.lock().apply(next);
    let add: Vec<_> = events.iter().filter(|ev| ev.is_cache()).collect();
    assert_eq!(add.len(), 1);
    assert_eq!(add[0].member, "AddAccessible");
    let Value::Struct(item) = &add[0].data else { panic!("{:?}", add[0].data) };
    assert_eq!((&item[0], &item[2], &item[3], &item[6]), (&r(6), &r(3), &Value::I32(2), &Value::str("Kiwi")));
    let msg = add[0].message().unwrap();
    assert_eq!((msg.path.as_deref(), msg.member.as_deref(), msg.signature.as_str()), (Some(CACHE_PATH), Some("AddAccessible"), "((so)(so)(so)iiassusau)"));
    // text runs are not objects: a new line adds no cache item
    let mut next = text_tree((100, 0), (100, 0), "cd");
    next.tree = None;
    next.nodes.retain(|(id, _)| id.0 == 2);
    next.nodes[0].1.set_children(vec![NodeId(100), NodeId(101), NodeId(102)]);
    let mut run = Node::new(Role::TextRun);
    run.set_value("z");
    run.set_character_lengths(vec![1u8]);
    next.nodes.push((NodeId(102), run));
    assert!(!e.lock().apply(next).iter().any(|ev| ev.is_cache()));
    // a full tree replaces every item
    let events = e.lock().apply(text_tree((100, 0), (100, 0), "cd"));
    let members: Vec<_> = events.iter().filter(|ev| ev.is_cache()).map(|ev| ev.member).collect();
    assert_eq!(members.iter().filter(|m| **m == "RemoveAccessible").count(), 6);
    assert_eq!(members.iter().filter(|m| **m == "AddAccessible").count(), 5);
    // listeners: cache signals go out while anyone listens at all
    let l = super::listeners::Listeners::default();
    let empty = Value::Array(Sig::Struct(vec![Sig::Str, Sig::Str]), vec![]);
    l.reset(std::slice::from_ref(&empty));
    assert!(!l.wanted(add[0]));
    l.signal("EventListenerRegistered", &[Value::str(":1.9"), Value::str("focus:")]);
    assert!(l.wanted(add[0]));
}

#[test]
fn selection_containers_and_the_cache() {
    let (e, got) = text_exported(text_tree((100, 0), (100, 0), "cd"));
    let ifaces = match call(&e, "3", ACCESSIBLE, "GetInterfaces", &[]).remove(0) {
        Value::Array(_, v) => v,
        _ => panic!(),
    };
    assert!(ifaces.contains(&Value::str(SELECTION)));
    assert_eq!(prop(&e, "3", SELECTION, "NSelectedChildren"), Value::I32(1));
    assert_eq!(call(&e, "3", SELECTION, "GetSelectedChild", &[Value::I32(0)]), vec![r(4)]);
    assert_eq!(call(&e, "3", SELECTION, "IsChildSelected", &[Value::I32(1)]), vec![Value::Bool(false)]);
    assert_eq!(call(&e, "3", SELECTION, "SelectChild", &[Value::I32(1)]), vec![Value::Bool(true)]);
    assert_eq!(call(&e, "3", SELECTION, "ClearSelection", &[]), vec![Value::Bool(true)]);
    assert_eq!(call(&e, "3", SELECTION, "SelectAll", &[]), vec![Value::Bool(true)]);
    let clicks: Vec<_> = got.lock().drain(..).map(|r| (r.action, r.target_node.0)).collect();
    assert_eq!(clicks, [(Action::Click, 5), (Action::Click, 4), (Action::Click, 5)]);
    // a selected-state change raises SelectionChanged on the container
    let mut next = text_tree((100, 0), (100, 0), "cd");
    next.tree = None;
    next.nodes.retain(|(id, _)| id.0 == 5);
    next.nodes[0].1.set_selected(true);
    let events = e.lock().apply(next);
    assert!(events.iter().any(|ev| ev.member == "SelectionChanged" && ev.target == Target::Node(NodeId(3))), "{events:?}");
    // Cache.GetItems: every object an AT sees (window, input, list box, two options; text runs are not objects)
    let mut m = Message::method_call(Some(":1.7"), CACHE_PATH, Some(CACHE), "GetItems");
    m.serial = 1;
    let reply = dispatch(&*e, &m);
    assert_eq!(reply.kind, MessageType::MethodReturn, "{:?}", reply.error_name);
    let items = match reply.values().unwrap().remove(0) {
        Value::Array(_, v) => v,
        other => panic!("{other:?}"),
    };
    assert_eq!(items.len(), 5);
    let Value::Struct(first) = &items[1] else { panic!() };
    assert_eq!(first[0], r(2));
    assert_eq!(first[2], r(1), "the parent");
    assert_eq!((&first[3], &first[4], &first[6]), (&Value::I32(0), &Value::I32(0), &Value::str("Note")));
}

#[test]
fn only_registered_events_go_out() {
    use super::listeners::{covers, event_type, Listeners};
    use super::tree::Event;
    let ev = |iface: &'static lith_dbus::server::Interface, member: &'static str, kind: &str| Event {
        target: Target::Root,
        interface: iface,
        member,
        kind: kind.into(),
        detail1: 0,
        detail2: 0,
        data: Value::I32(0),
    };
    let focused = ev(&super::interfaces::EVENT_OBJECT, "StateChanged", "focused");
    let checked = ev(&super::interfaces::EVENT_OBJECT, "StateChanged", "checked");
    let caret = ev(&super::interfaces::EVENT_OBJECT, "TextCaretMoved", "");
    let focus = ev(&super::interfaces::EVENT_FOCUS, "Focus", "");
    assert_eq!(event_type(&focused), ("object".into(), "state-changed".into(), "focused".into()));
    assert!(covers("object:state-changed:focused", &event_type(&focused)));
    assert!(covers("Object:StateChanged:", &event_type(&checked)));
    assert!(covers("object:", &event_type(&caret)));
    assert!(!covers("object:state-changed:focused", &event_type(&checked)));
    assert!(covers("focus:", &event_type(&focus)));
    let l = Listeners::default();
    assert!(l.wanted(&checked), "unknown list: everything goes out");
    let list = Value::Array(
        Sig::Struct(vec![Sig::Str, Sig::Str]),
        vec![Value::Struct(vec![Value::str(":1.9"), Value::str("object:state-changed:focused")])],
    );
    l.reset(&[list]);
    assert!(l.wanted(&focused) && !l.wanted(&checked) && !l.wanted(&caret));
    l.signal("EventListenerRegistered", &[Value::str(":1.9"), Value::str("object:text-caret-moved"), Value::Array(Sig::Str, vec![])]);
    assert!(l.wanted(&caret));
    l.signal("EventListenerDeregistered", &[Value::str(":1.9"), Value::str("object:text-caret-moved")]);
    assert!(!l.wanted(&caret));
    l.forget();
    assert!(l.wanted(&checked));
}

#[test]
fn popup_routes_click_and_restores_latest_app_focus() {
    let (e, app) = exported();
    let mut root = Node::new(Role::Menu);
    root.push_child(NodeId(99));
    let mut item = Node::new(Role::MenuItem);
    item.set_label("Open");
    item.add_action(Action::Click);
    let actions = Arc::new(Mutex::new(Vec::new()));
    let sink = actions.clone();
    e.lock().popup(Some(super::tree::PopupTree {
        nodes: vec![(NodeId(100), root), (NodeId(99), item)],
        focus: NodeId(99),
        action: Arc::new(move |id, click| sink.lock().push((id, click))),
    }));
    e.lock().apply(sample(3));
    assert_eq!(call(&e, "100", ACCESSIBLE, "GetRoleName", &[]), [Value::str("menu")]);
    assert_eq!(
        call(&e, "99", ACCESSIBLE, "GetRoleName", &[]),
        [Value::str("menu item")]
    );
    assert_eq!(
        call(&e, "99", ACTION, "DoAction", &[Value::I32(0)]),
        [Value::Bool(true)]
    );
    assert_eq!(*actions.lock(), [(1, true)]);
    assert!(app.lock().is_empty());
    e.lock().popup(None);
    let m = e.lock();
    let state = m.tree.as_ref().unwrap().state();
    assert_eq!(state.focus().unwrap().locate().0, NodeId(3));
    assert!(state.node_by_tree_local_id(NodeId(99), TreeId::ROOT).is_none());
}
