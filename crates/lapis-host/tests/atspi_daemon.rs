//! The AT-SPI adapter against a real `dbus-daemon` (on PATH; without one the tests fail). One private bus plays both the session bus and the accessibility bus. The test exports a fake
//! `org.a11y.Bus` (`GetAddress`, `org.a11y.Status.IsEnabled`) and a fake registry (`org.a11y.atspi.Socket.Embed`),
//! starts the adapter the way a window does (session-bus discovery), pushes a Lapis-shaped tree, and walks it from a
//! separate connection the way Orca does: the registry's plug → application → frame → children, with roles, names,
//! states, extents, actions, text and value; then listens for the events tree changes raise, and turns `IsEnabled`
//! off to see the adapter leave the bus.
#![cfg(target_os = "linux")]
use accesskit::{Action, ActionRequest, Node, NodeId, Rect, Role, Toggled, TreeId, TreeInfo, TreeUpdate};
use lapis_host::linux::atspi::{Adapter, Config, Owner, ROOT_PATH};
use lith_dbus::client::Client;
use lith_dbus::conn::{Connection, MatchRule, BUS_NAME, BUS_PATH};
use lith_dbus::server::{serve, Interface, Method, MethodError, MethodResult, Objects, Property, Signal};
use lith_dbus::sig::Sig;
use lith_dbus::{Message, Value};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use parking_lot::Mutex;
use std::time::{Duration, Instant};

#[path = "../../lith-dbus/tests/support/mod.rs"]
mod bus;
use bus::start_bus;

// ───────── the fake at-spi2 services ─────────

static A11Y_BUS: Interface = Interface { name: "org.a11y.Bus", methods: &[Method { name: "GetAddress", args: "", out: "s" }], properties: &[], signals: &[] };
static STATUS: Interface = Interface {
    name: "org.a11y.Status",
    methods: &[],
    properties: &[Property { name: "IsEnabled", sig: "b", write: true }, Property { name: "ScreenReaderEnabled", sig: "b", write: true }],
    signals: &[],
};
static SOCKET: Interface = Interface {
    name: "org.a11y.atspi.Socket",
    methods: &[Method { name: "Embed", args: "(so)", out: "(so)" }],
    properties: &[],
    signals: &[Signal { name: "Available", sig: "(so)" }],
};

static REGISTRY: Interface = Interface {
    name: "org.a11y.atspi.Registry",
    methods: &[Method { name: "GetRegisteredEvents", args: "", out: "a(ss)" }],
    properties: &[],
    signals: &[Signal { name: "EventListenerRegistered", sig: "ssas" }, Signal { name: "EventListenerDeregistered", sig: "ss" }],
};

struct Services {
    address: String,
    me: Mutex<String>,
    plugs: Sender<(String, String)>,
    /// The registry's event listeners (`None`: an old registry without `GetRegisteredEvents`)
    registered: Option<Vec<&'static str>>,
}
impl Objects for Services {
    fn interfaces(&self, path: &str) -> Option<Vec<&'static Interface>> {
        match path {
            "/org/a11y/bus" => Some(vec![&A11Y_BUS, &STATUS]),
            ROOT_PATH => Some(vec![&SOCKET]),
            "/org/a11y/atspi/registry" if self.registered.is_some() => Some(vec![&REGISTRY]),
            _ => None,
        }
    }
    fn call(&self, _: &str, _: &'static Interface, method: &'static Method, args: Vec<Value>, _: &Message) -> MethodResult {
        match method.name {
            "GetAddress" => Ok(vec![Value::Str(self.address.clone())]),
            "GetRegisteredEvents" => Ok(vec![Value::Array(
                Sig::Struct(vec![Sig::Str, Sig::Str]),
                self.registered.iter().flatten().map(|e| Value::Struct(vec![Value::str(":1.99"), Value::str(e)])).collect(),
            )]),
            _ => {
                let [Value::Struct(plug)] = args.as_slice() else { return Err(MethodError::invalid_args("(so)")) };
                if let [Value::Str(name), Value::Path(path)] = plug.as_slice() {
                    let _ = self.plugs.send((name.clone(), path.clone()));
                }
                Ok(vec![Value::Struct(vec![Value::Str(self.me.lock().clone()), Value::Path(ROOT_PATH.into())])])
            }
        }
    }
    fn get(&self, _: &str, _: &'static Interface, _: &'static Property) -> Result<Value, MethodError> {
        Ok(Value::Bool(true))
    }
}

#[derive(Default)]
struct Recorder {
    activated: Mutex<Option<Sender<()>>>,
    actions: Mutex<Vec<ActionRequest>>,
}
impl Owner for Recorder {
    fn activate(&self) {
        if let Some(tx) = self.activated.lock().as_ref() {
            let _ = tx.send(());
        }
    }
    fn action(&self, request: ActionRequest) {
        self.actions.lock().push(request);
    }
}

fn tree(button_label: &str, focus: u64, extra: bool) -> TreeUpdate {
    let mut root = Node::new(Role::Window);
    root.set_label("Lapis demo");
    root.set_bounds(Rect::new(0.0, 0.0, 640.0, 480.0));
    root.set_children(if extra { vec![NodeId(2), NodeId(3), NodeId(4), NodeId(5), NodeId(6)] } else { vec![NodeId(2), NodeId(3), NodeId(4), NodeId(5)] });
    let mut button = Node::new(Role::Button);
    button.set_label(button_label);
    button.set_bounds(Rect::new(16.0, 16.0, 136.0, 48.0));
    button.add_action(Action::Click);
    button.add_action(Action::Focus);
    let mut check = Node::new(Role::CheckBox);
    check.set_label("自动保存");
    check.set_toggled(Toggled::False);
    check.add_action(Action::Click);
    check.add_action(Action::Focus);
    check.set_bounds(Rect::new(16.0, 64.0, 200.0, 88.0));
    let mut label = Node::new(Role::Label);
    label.set_value("已保存 0 次");
    label.set_bounds(Rect::new(16.0, 100.0, 300.0, 120.0));
    let mut slider = Node::new(Role::Slider);
    slider.set_label("Volume");
    slider.set_numeric_value(30.0);
    slider.set_min_numeric_value(0.0);
    slider.set_max_numeric_value(100.0);
    slider.add_action(Action::SetValue);
    let mut nodes = vec![(NodeId(1), root), (NodeId(2), button), (NodeId(3), check), (NodeId(4), label), (NodeId(5), slider)];
    if extra {
        let mut link = Node::new(Role::Link);
        link.set_label("Help");
        link.add_action(Action::Click);
        nodes.push((NodeId(6), link));
    }
    TreeUpdate { nodes, tree: Some(TreeInfo::new(NodeId(1))), tree_id: TreeId::ROOT, focus: NodeId(focus) }
}

/// The screen-reader side: a plain blocking connection.
struct At(Connection);
impl At {
    fn call(&mut self, dest: &str, path: &str, iface: &str, member: &str, args: &[Value]) -> Vec<Value> {
        let m = Message::method_call(Some(dest), path, Some(iface), member).with_values(args).unwrap();
        self.0.call(m).unwrap_or_else(|e| panic!("{iface}.{member} on {path}: {e}")).values().unwrap()
    }
    fn get(&mut self, (dest, path): &(String, String), iface: &str, name: &str) -> Value {
        match self.call(dest, path, "org.freedesktop.DBus.Properties", "Get", &[Value::str(iface), Value::str(name)]).pop() {
            Some(Value::Variant(v)) => *v,
            other => panic!("{other:?}"),
        }
    }
    fn acc(&mut self, (dest, path): &(String, String), member: &str, args: &[Value]) -> Vec<Value> {
        self.call(dest, path, "org.a11y.atspi.Accessible", member, args)
    }
    fn children(&mut self, obj: &(String, String)) -> Vec<(String, String)> {
        match self.acc(obj, "GetChildren", &[]).pop() {
            Some(Value::Array(_, kids)) => kids.into_iter().map(obj_ref).collect(),
            other => panic!("{other:?}"),
        }
    }
}
fn obj_ref(v: Value) -> (String, String) {
    match v {
        Value::Struct(s) => match <[Value; 2]>::try_from(s) {
            Ok([Value::Str(a), Value::Path(b)]) => (a, b),
            other => panic!("{other:?}"),
        },
        other => panic!("{other:?}"),
    }
}

fn recv<T>(rx: &Receiver<T>, what: &str) -> T {
    rx.recv_timeout(Duration::from_secs(10)).unwrap_or_else(|_| panic!("timed out waiting for {what}"))
}

#[test]
fn an_at_walks_the_tree_over_a_private_bus() {
    let bus = start_bus("atspi").0;
    // the fake org.a11y.Bus + registry
    let svc = Client::open(&bus.addr).unwrap();
    let (plug_tx, plugs) = channel();
    serve(&svc, Arc::new(Services { address: bus.addr.clone(), me: Mutex::new(svc.unique_name().to_owned()), plugs: plug_tx, registered: None }));
    for name in ["org.a11y.Bus", "org.a11y.atspi.Registry"] {
        let m = Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "RequestName").with_values(&[Value::str(name), Value::U32(4)]).unwrap();
        assert_eq!(svc.call(m).wait().unwrap().values().unwrap(), vec![Value::U32(1)]);
    }

    // the adapter, as Window::open starts it (session-bus discovery)
    let owner = Arc::new(Recorder::default());
    let (act_tx, activated) = channel();
    *owner.activated.lock() = Some(act_tx);
    let adapter: Arc<Adapter> = Adapter::start(Config { bus: None, session: Some(bus.addr.clone()) }, owner.clone());
    recv(&activated, "activation");
    let (app_name, app_path) = recv(&plugs, "Embed");
    assert_eq!(app_path, ROOT_PATH);
    assert!(adapter.connected());
    adapter.apply(tree("保存", 2, false), true);
    // at-spi2-core pings each application at "/" every 30 seconds, and one whose answer is an error is no longer listed
    let ping = Message::method_call(Some(&app_name), "/", Some("org.freedesktop.DBus.Peer"), "Ping");
    assert!(svc.call(ping).wait().is_ok(), "the registry forgets the application");

    let mut at = At(Connection::open(&bus.addr).unwrap());
    at.0.set_timeout(Some(Duration::from_secs(10))).unwrap();
    let app = (app_name.clone(), app_path);
    // the application object
    assert_eq!(at.acc(&app, "GetRole", &[]), vec![Value::U32(75)]);
    assert_eq!(at.get(&app, "org.a11y.atspi.Application", "ToolkitName"), Value::str("Lapis"));
    assert_eq!(obj_ref(at.get(&app, "org.a11y.atspi.Accessible", "Parent")), (svc.unique_name().to_owned(), ROOT_PATH.to_owned()), "the registry's desktop is the parent");
    // the registry sets the application's Id
    at.call(&app.0, &app.1, "org.freedesktop.DBus.Properties", "Set", &[Value::str("org.a11y.atspi.Application"), Value::str("Id"), Value::variant(Value::I32(42))]);
    assert_eq!(at.get(&app, "org.a11y.atspi.Application", "Id"), Value::I32(42));
    // frame → children, the way Orca's first flat review walks it
    let frames = at.children(&app);
    assert_eq!(frames.len(), 1);
    let frame = frames[0].clone();
    assert_eq!(at.acc(&frame, "GetRole", &[]), vec![Value::U32(23)]);
    assert_eq!(at.get(&frame, "org.a11y.atspi.Accessible", "Name"), Value::str("Lapis demo"));
    let kids = at.children(&frame);
    let mut walk = Vec::new();
    for k in &kids {
        let role = at.acc(k, "GetRoleName", &[]).remove(0);
        let name = at.get(k, "org.a11y.atspi.Accessible", "Name");
        walk.push(format!("{role:?} {name:?}"));
    }
    assert_eq!(
        walk,
        [r#"Str("push button") Str("保存")"#, r#"Str("check box") Str("自动保存")"#, r#"Str("label") Str("已保存 0 次")"#, r#"Str("slider") Str("Volume")"#]
    );
    let button = kids[0].clone();
    assert_eq!(at.call(&button.0, &button.1, "org.a11y.atspi.Component", "GetExtents", &[Value::U32(1)]), vec![Value::Struct([16, 16, 120, 32].map(Value::I32).to_vec())]);
    let words = at.acc(&button, "GetState", &[]);
    let Some(Value::Array(_, w)) = words.first() else { panic!() };
    let Value::U32(lo) = w[0] else { panic!() };
    assert!(lo & (1 << 12) != 0 && lo & (1 << 11) != 0, "focused + focusable: {lo:#x}");
    let ifaces = at.acc(&button, "GetInterfaces", &[]);
    assert!(format!("{ifaces:?}").contains("org.a11y.atspi.Action"), "{ifaces:?}");
    let xml = at.call(&button.0, &button.1, "org.freedesktop.DBus.Introspectable", "Introspect", &[]);
    assert!(format!("{xml:?}").contains("<method name=\\\"DoAction\\\">"), "{xml:?}");
    let actions = at.call(&button.0, &button.1, "org.a11y.atspi.Action", "GetActions", &[]);
    assert_eq!(actions, vec![Value::Array(Sig::Struct(vec![Sig::Str, Sig::Str, Sig::Str]), vec![Value::Struct(vec![Value::str("click"), Value::str("Activates the element"), Value::str("")])])]);
    assert_eq!(at.call(&button.0, &button.1, "org.a11y.atspi.Action", "DoAction", &[Value::I32(0)]), vec![Value::Bool(true)]);
    let label = kids[2].clone();
    assert_eq!(at.call(&label.0, &label.1, "org.a11y.atspi.Text", "GetText", &[Value::I32(0), Value::I32(-1)]), vec![Value::str("已保存 0 次")]);
    assert_eq!(at.get(&label, "org.a11y.atspi.Text", "CharacterCount"), Value::I32(7));
    assert_eq!(at.get(&kids[3], "org.a11y.atspi.Value", "CurrentValue"), Value::F64(30.0));
    {
        let got = owner.actions.lock();
        assert_eq!(got.iter().map(|r| (r.action, r.target_node)).collect::<Vec<_>>(), [(Action::Click, NodeId(2))]);
    }

    // events: rename the button, move the focus, add a link
    let rule = MatchRule { sender: Some(app_name.clone()), interface: Some("org.a11y.atspi.Event.Object".into()), member: None, path: None };
    at.0.add_match(&rule).unwrap();
    let mut update = tree("已保存", 3, true);
    update.tree = None;
    adapter.apply(update, true);
    let mut seen = Vec::new();
    while seen.len() < 4 {
        let s = at.0.next_signal(&rule).unwrap();
        let v = s.values().unwrap();
        let (Value::Str(kind), Value::I32(d1), Value::Variant(data)) = (&v[0], &v[1], &v[3]) else { panic!("{v:?}") };
        let data = match &**data {
            Value::Str(s) => s.clone(),
            Value::Struct(r) => format!("{:?}", r.get(1)),
            other => format!("{other:?}"),
        };
        seen.push(format!("{} {} {kind} {d1} {data}", s.path.unwrap().rsplit('/').next().unwrap(), s.member.unwrap()));
    }
    seen.sort();
    assert_eq!(
        seen,
        [
            "1 ChildrenChanged add 4 Some(Path(\"/org/a11y/atspi/accessible/6\"))",
            "2 PropertyChange accessible-name 0 已保存",
            "2 StateChanged focused 0 I32(0)",
            "3 StateChanged focused 1 I32(0)",
        ]
    );

    // IsEnabled turning off (the AT quit): the adapter leaves the a11y bus
    let changed = Message::signal("/org/a11y/bus", "org.freedesktop.DBus.Properties", "PropertiesChanged")
        .with_values(&[
            Value::str("org.a11y.Status"),
            Value::Dict(Sig::Str, Sig::Variant, vec![(Value::str("IsEnabled"), Value::variant(Value::Bool(false)))]),
            Value::Array(Sig::Str, vec![]),
        ])
        .unwrap();
    svc.emit(changed).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while adapter.connected() {
        assert!(Instant::now() < deadline, "the adapter stayed on the bus after IsEnabled went false");
        std::thread::sleep(Duration::from_millis(20));
    }
    adapter.close();
    svc.close();
}

// ───────── text caret / selection / edits, screen coordinates, registered events ─────────

/// A window with a two-line input ("ab " + `second`, 10 px per character), caret at `caret` of the second line.
fn text_tree(second: &str, caret: usize, name: &str) -> TreeUpdate {
    use accesskit::{TextDirection, TextPosition, TextSelection};
    let mut root = Node::new(Role::Window);
    root.set_label("Lapis demo");
    root.set_bounds(Rect::new(0.0, 0.0, 640.0, 480.0));
    root.set_children(vec![NodeId(2)]);
    let mut input = Node::new(Role::MultilineTextInput);
    input.set_label(name);
    input.set_value(format!("ab {second}"));
    input.set_bounds(Rect::new(10.0, 20.0, 210.0, 80.0));
    input.add_action(Action::Focus);
    input.add_action(Action::SetValue);
    input.set_children(vec![NodeId(100), NodeId(101)]);
    let at = TextPosition { node: NodeId(101), character_index: caret };
    input.set_text_selection(TextSelection { anchor: at, focus: at });
    let run = |value: &str, y: f64| {
        let n = value.chars().count();
        let mut r = Node::new(Role::TextRun);
        r.set_value(value);
        r.set_bounds(Rect::new(10.0, y, 10.0 + 10.0 * n as f64, y + 16.0));
        r.set_character_lengths(value.chars().map(|c| c.len_utf8() as u8).collect::<Vec<_>>());
        r.set_character_positions((0..n).map(|i| i as f32 * 10.0).collect::<Vec<_>>());
        r.set_character_widths(vec![10.0; n]);
        r.set_text_direction(TextDirection::LeftToRight);
        r
    };
    TreeUpdate {
        nodes: vec![(NodeId(1), root), (NodeId(2), input), (NodeId(100), run("ab ", 20.0)), (NodeId(101), run(second, 36.0))],
        tree: Some(TreeInfo::new(NodeId(1))),
        tree_id: TreeId::ROOT,
        focus: NodeId(2),
    }
}

#[test]
fn text_edits_screen_coordinates_and_registered_events_over_a_private_bus() {
    let bus = start_bus("atspi").0;
    let svc = Client::open(&bus.addr).unwrap();
    let (plug_tx, plugs) = channel();
    let registered = Some(vec!["object:text-changed", "object:text-caret-moved"]);
    serve(&svc, Arc::new(Services { address: bus.addr.clone(), me: Mutex::new(svc.unique_name().to_owned()), plugs: plug_tx, registered }));
    let m = Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "RequestName").with_values(&[Value::str("org.a11y.atspi.Registry"), Value::U32(4)]).unwrap();
    assert_eq!(svc.call(m).wait().unwrap().values().unwrap(), vec![Value::U32(1)]);

    // AT_SPI_BUS_ADDRESS-style start, then the X11 origin and a tree with an input
    let owner = Arc::new(Recorder::default());
    let (act_tx, activated) = channel();
    *owner.activated.lock() = Some(act_tx);
    let adapter: Arc<Adapter> = Adapter::start(Config { bus: Some(bus.addr.clone()), session: None }, owner.clone());
    recv(&activated, "activation");
    let (app_name, app_path) = recv(&plugs, "Embed");
    adapter.set_origin(100.0, 50.0);
    adapter.apply(text_tree("cd", 1, "Note"), true);

    let mut at = At(Connection::open(&bus.addr).unwrap());
    at.0.set_timeout(Some(Duration::from_secs(10))).unwrap();
    let app = (app_name.clone(), app_path);
    let frame = at.children(&app)[0].clone();
    let input = at.children(&frame)[0].clone();
    let text = "org.a11y.atspi.Text";
    let call = |at: &mut At, iface: &str, member: &str, args: &[Value]| at.call(&input.0, &input.1, iface, member, args);
    assert_eq!(call(&mut at, text, "GetText", &[Value::I32(0), Value::I32(-1)]), vec![Value::str("ab cd")]);
    assert_eq!(at.get(&input, text, "CaretOffset"), Value::I32(4));
    assert_eq!(call(&mut at, text, "GetNSelections", &[]), vec![Value::I32(0)]);
    // "d" (offset 4): its glyph box, in window and in screen coordinates (window origin 100, 50)
    assert_eq!(call(&mut at, text, "GetCharacterExtents", &[Value::I32(4), Value::U32(1)]), [20, 36, 10, 16].map(Value::I32).to_vec());
    assert_eq!(call(&mut at, text, "GetCharacterExtents", &[Value::I32(4), Value::U32(0)]), [120, 86, 10, 16].map(Value::I32).to_vec());
    assert_eq!(at.call(&input.0, &input.1, "org.a11y.atspi.Component", "GetExtents", &[Value::U32(0)]), vec![Value::Struct([110, 70, 200, 60].map(Value::I32).to_vec())]);
    // caret / selection / edits go to the host as actions
    assert_eq!(call(&mut at, text, "SetSelection", &[Value::I32(0), Value::I32(1), Value::I32(4)]), vec![Value::Bool(true)]);
    assert_eq!(call(&mut at, "org.a11y.atspi.EditableText", "InsertText", &[Value::I32(5), Value::str("e"), Value::I32(1)]), vec![Value::Bool(true)]);
    {
        let got = owner.actions.lock();
        // the insert is a range edit: the caret to offset 5, then the text replacing the (empty) selection
        let kinds: Vec<_> = got.iter().map(|r| (r.action, r.target_node)).collect();
        assert_eq!(kinds, [(Action::SetTextSelection, NodeId(2)), (Action::SetTextSelection, NodeId(2)), (Action::ReplaceSelectedText, NodeId(2))]);
        match &got[1].data {
            Some(accesskit::ActionData::SetTextSelection(sel)) => assert_eq!((sel.anchor.node, sel.anchor.character_index, sel.focus.character_index), (NodeId(101), 2, 2)),
            other => panic!("{other:?}"),
        }
        match &got[2].data {
            Some(accesskit::ActionData::Value(v)) => assert_eq!(&**v, "e"),
            other => panic!("{other:?}"),
        }
    }

    // the edit comes back from the UI: only the registered text events go out (the renamed input's
    // PropertyChange does not), until an AT registers for property changes
    let rule = MatchRule { sender: Some(app_name.clone()), interface: Some("org.a11y.atspi.Event.Object".into()), member: None, path: None };
    at.0.add_match(&rule).unwrap();
    let mut next = text_tree("cde", 3, "Notes");
    next.tree = None;
    adapter.apply(next, true);
    let mut seen = Vec::new();
    for _ in 0..2 {
        let s = at.0.next_signal(&rule).unwrap();
        let v = s.values().unwrap();
        seen.push(format!("{} {:?} {:?} {:?}", s.member.unwrap(), v[0], v[1], v[3]));
    }
    assert_eq!(seen, [r#"TextChanged Str("insert") I32(5) Variant(Str("e"))"#, r#"TextCaretMoved Str("") I32(6) Variant(I32(0))"#]);
    let reg = Message::signal("/org/a11y/atspi/registry", "org.a11y.atspi.Registry", "EventListenerRegistered")
        .with_values(&[Value::str(":1.99"), Value::str("object:property-change:accessible-name"), Value::Array(Sig::Str, vec![])])
        .unwrap();
    svc.emit(reg).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    let mut next = text_tree("cde", 3, "Notes 2");
    next.tree = None;
    adapter.apply(next, true);
    let s = at.0.next_signal(&rule).unwrap();
    assert_eq!((s.member.as_deref(), s.values().unwrap()[0].clone()), (Some("PropertyChange"), Value::str("accessible-name")));

    // a node appears — AddAccessible on the cache object (someone listens, so the cache signals go out)
    let cache = MatchRule { sender: Some(app_name.clone()), interface: Some("org.a11y.atspi.Cache".into()), member: None, path: None };
    at.0.add_match(&cache).unwrap();
    let mut next = text_tree("cde", 3, "Notes 2");
    next.tree = None;
    next.nodes.retain(|(id, _)| id.0 == 1);
    next.nodes[0].1.set_children(vec![NodeId(2), NodeId(3)]);
    let mut ok = Node::new(Role::Button);
    ok.set_label("OK");
    next.nodes.push((NodeId(3), ok));
    adapter.apply(next, true);
    let s = at.0.next_signal(&cache).unwrap();
    assert_eq!((s.path.as_deref(), s.member.as_deref(), s.signature.as_str()), (Some("/org/a11y/atspi/cache"), Some("AddAccessible"), "((so)(so)(so)iiassusau)"));
    let Value::Struct(item) = s.values().unwrap().remove(0) else { panic!() };
    assert_eq!(item[0], Value::Struct(vec![Value::Str(app_name.clone()), Value::Path("/org/a11y/atspi/accessible/3".into())]));
    assert_eq!(item[6], Value::str("OK"));
    adapter.close();
    svc.close();
}

// ───────── an idle window, activated ─────────

/// The UI side of the shared path: `need_full` and a mailbox, as `crates/lapis`'s host keeps them.
#[derive(Default)]
struct IdleHost {
    need_full: Mutex<bool>,
    activated_at: Mutex<Option<Instant>>,
    mailbox: Mutex<Vec<lapis_host::a11y::Delivery>>,
}
impl lapis_host::a11y::A11yHost for IdleHost {
    fn activate(&self) {
        *self.need_full.lock() = true;
        self.activated_at.lock().get_or_insert_with(Instant::now);
    }
    fn action(&self, _: ActionRequest) {}
    fn take(&self, _: f64) -> Vec<lapis_host::a11y::Delivery> {
        std::mem::take(&mut *self.mailbox.lock())
    }
}

/// An idle window: the UI thread (T1) only runs its frame on the compositor's tick (60 Hz, as every kernel clock
/// ticks even with nothing on screen changing), assembles the tree only because the activation asked for it, and
/// nothing else happens — no input, no repaint. Activating AT-SPI must still put the full tree in front of the AT's
/// very first query, within the bound.
#[test]
fn activating_an_idle_window_delivers_the_full_tree_to_the_first_query() {
    use lapis_host::session::{enter, WindowHostEndpoint};
    let bus = start_bus("atspi").0;
    let svc = Client::open(&bus.addr).unwrap();
    let (plug_tx, plugs) = channel();
    serve(&svc, Arc::new(Services { address: bus.addr.clone(), me: Mutex::new(svc.unique_name().to_owned()), plugs: plug_tx, registered: None }));
    for name in ["org.a11y.Bus", "org.a11y.atspi.Registry"] {
        let m = Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "RequestName").with_values(&[Value::str(name), Value::U32(4)]).unwrap();
        assert_eq!(svc.call(m).wait().unwrap().values().unwrap(), vec![Value::U32(1)]);
    }

    let session = Arc::new(WindowHostEndpoint::default());
    let _scope = enter(session.clone());
    let host = Arc::new(IdleHost::default());
    lapis_host::a11y::set_host(Some(host.clone()));
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let delivered_at = Arc::new(Mutex::new(None::<Instant>));
    let t1 = {
        let (session, host, stop, delivered_at) = (session.clone(), host.clone(), stop.clone(), delivered_at.clone());
        std::thread::spawn(move || {
            let _scope = enter(session);
            let tick = Duration::from_nanos(16_666_667);
            while !stop.load(std::sync::atomic::Ordering::Acquire) {
                std::thread::sleep(tick);
                // a frame: TS asks whether the semantics are wanted (a11yWanted), and commits only when asked to
                lapis_host::a11y::check_not_in_callback("a11yWanted");
                if std::mem::take(&mut *host.need_full.lock()) {
                    host.mailbox.lock().push(lapis_host::a11y::Delivery::Update(tree("保存", 2, false)));
                    delivered_at.lock().get_or_insert_with(Instant::now);
                    lapis_host::a11y::wake();
                }
            }
        })
    };

    // the window opens: the adapter discovers the bus through the session bus (IsEnabled is true)
    lapis_host::a11y::attach_linux(Some(Config { bus: None, session: Some(bus.addr.clone()) }));
    let (app_name, app_path) = recv(&plugs, "Embed");
    let embedded = Instant::now();
    let activated = host.activated_at.lock().expect("the adapter activated the host");
    let delivered = delivered_at.lock().expect("T1 delivered the full tree before Embed");
    // the AT's very first walk, right after Embed: the full tree, not a placeholder
    let mut at = At(Connection::open(&bus.addr).unwrap());
    at.0.set_timeout(Some(Duration::from_secs(10))).unwrap();
    let frames = at.children(&(app_name, app_path));
    assert_eq!(frames.len(), 1, "the window frame is there at the first query");
    let kids = at.children(&frames[0]);
    let names: Vec<Value> = kids.iter().map(|k| at.get(k, "org.a11y.atspi.Accessible", "Name")).collect();
    assert_eq!(names, [Value::str("保存"), Value::str("自动保存"), Value::str("已保存 0 次"), Value::str("Volume")]);
    let latency = delivered - activated;
    eprintln!("activation → full tree in the mirror: {latency:?}; activation → Embed: {:?}", embedded - activated);
    assert!(latency < lapis_host::a11y::FIRST_TREE_WAIT, "the tree came within the bound ({latency:?})");
    assert!(embedded - activated < Duration::from_secs(2), "Embed waited only for the tree");

    stop.store(true, std::sync::atomic::Ordering::Release);
    t1.join().unwrap();
    lapis_host::a11y::detach_linux();
    lapis_host::a11y::set_host(None);
    svc.close();
}

/// The screen reader runs already and the window's first frame is late: the adapter asks for the tree before there is anyone to ask.
#[test]
fn a_host_that_registers_after_the_activation_is_activated() {
    use lapis_host::session::{enter, WindowHostEndpoint};
    let bus = start_bus("atspi").0;
    let _scope = enter(Arc::new(WindowHostEndpoint::default()));
    lapis_host::a11y::attach_linux(Some(Config { bus: Some(bus.addr.clone()), session: None }));
    let adapter = lapis_host::a11y::linux_adapter().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while !adapter.connected() {
        assert!(Instant::now() < deadline, "the adapter did not connect");
        std::thread::sleep(Duration::from_millis(10));
    }
    let host = Arc::new(IdleHost::default());
    lapis_host::a11y::set_host(Some(host.clone()));
    assert!(*host.need_full.lock(), "the host was asked for the tree");
    // Without a screen reader nobody asks.
    lapis_host::a11y::detach_linux();
    let idle = Arc::new(IdleHost::default());
    lapis_host::a11y::set_host(Some(idle.clone()));
    assert!(!*idle.need_full.lock());
    lapis_host::a11y::set_host(None);
}

/// LX-29: a bus that ended is left, so the next `IsEnabled` joins the new one.
#[test]
fn a_bus_that_ends_is_left() {
    let bus = start_bus("atspi").0;
    let adapter = Adapter::start(Config { bus: Some(bus.addr.clone()), session: None }, Arc::new(Recorder::default()));
    let until = |connected: bool| {
        let deadline = Instant::now() + Duration::from_secs(10);
        while adapter.connected() != connected {
            assert!(Instant::now() < deadline, "connected() never became {connected}");
            std::thread::sleep(Duration::from_millis(10));
        }
    };
    until(true);
    drop(bus);
    until(false);
}

/// `IsEnabled` is true at the first look, and its signal says so again while that connection is being made.
#[test]
fn enabled_twice_at_once_joins_once() {
    let bus = start_bus("atspi").0;
    let svc = Client::open(&bus.addr).unwrap();
    let (plug_tx, plugs) = channel();
    serve(&svc, Arc::new(Services { address: bus.addr.clone(), me: Mutex::new(svc.unique_name().to_owned()), plugs: plug_tx, registered: Some(vec![]) }));
    for name in ["org.a11y.Bus", "org.a11y.atspi.Registry"] {
        let m = Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "RequestName").with_values(&[Value::str(name), Value::U32(4)]).unwrap();
        assert_eq!(svc.call(m).wait().unwrap().values().unwrap(), vec![Value::U32(1)]);
    }
    /// Holds the first connection until a second one is as far, or half a second; the second one comes in last.
    #[derive(Default)]
    struct Slow {
        first: Mutex<Option<Sender<()>>>,
        calls: Mutex<u32>,
        second: parking_lot::Condvar,
    }
    impl Owner for Slow {
        fn activate(&self) {
            let mut calls = self.calls.lock();
            *calls += 1;
            if *calls == 1 {
                let _ = self.first.lock().take().unwrap().send(());
                self.second.wait_for(&mut calls, Duration::from_millis(500));
            } else {
                self.second.notify_all();
                drop(calls);
                std::thread::sleep(Duration::from_millis(500));
            }
        }
        fn action(&self, _: ActionRequest) {}
    }
    let owner = Arc::new(Slow::default());
    let (tx, first) = channel();
    *owner.first.lock() = Some(tx);
    let adapter = Adapter::start(Config { bus: None, session: Some(bus.addr.clone()) }, owner.clone());
    adapter.apply(tree("保存", 2, false), true);
    recv(&first, "the first connection");
    let changed = Message::signal("/org/a11y/bus", "org.freedesktop.DBus.Properties", "PropertiesChanged")
        .with_values(&[
            Value::str("org.a11y.Status"),
            Value::Dict(Sig::Str, Sig::Variant, vec![(Value::str("IsEnabled"), Value::variant(Value::Bool(true)))]),
            Value::Array(Sig::Str, vec![]),
        ])
        .unwrap();
    svc.emit(changed).unwrap();
    let app = recv(&plugs, "Embed");
    std::thread::sleep(Duration::from_millis(700));
    assert_eq!(*owner.calls.lock(), 1, "one connection at a time");
    let mut at = At(Connection::open(&bus.addr).unwrap());
    at.0.set_timeout(Some(Duration::from_secs(10))).unwrap();
    for frame in at.children(&app) {
        assert_eq!(frame.0, app.0, "children are named on the connection that stayed");
        assert_eq!(at.children(&frame).len(), 4);
    }
    adapter.close();
    svc.close();
}
