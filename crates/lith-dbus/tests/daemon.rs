//! Against a real `dbus-daemon` (a private bus started here from a minimal config; on PATH; without
//! one the tests fail). It covers SASL EXTERNAL over a path and an abstract socket, Hello, bus methods and their error replies, a method call
//! between two connections (serials and reply serials, a Bincode-LE body converted both ways), and AddMatch-selected
//! signals (one of ours and the bus's NameOwnerChanged); and the threaded [`Client`] (overlapping calls, signals on its
//! reader thread, the UnknownMethod answer to a call addressed to it, calls failing once it is closed); and an object exported through `server` (a method, `Properties.Get`, `Introspect`,
//! `Peer.Ping`, `InvalidArgs` / `UnknownObject` replies, a declared signal).
#![cfg(target_os = "linux")]
use lith_dbus::bincode::{body_from_bincode, body_to_bincode};
use lith_dbus::client::Client;
use lith_dbus::conn::{Connection, MatchRule, BUS_NAME, BUS_PATH};
use lith_dbus::wire::Value;
use lith_dbus::{Error, Message, MessageType};
use std::time::{Duration, Instant};

mod support;
use support::start_bus;

fn bus_call(c: &mut Connection, member: &str, args: &[Value]) -> lith_dbus::Result<Vec<Value>> {
    c.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), member).with_values(args)?)?.values()
}

#[test]
fn against_a_private_dbus_daemon() {
    let (bus, abstract_addr) = start_bus("conn");
    let mut client = Connection::open(&bus.addr).unwrap();
    client.set_timeout(Some(Duration::from_secs(10))).unwrap();
    let mut service = Connection::open(&abstract_addr).unwrap();
    service.set_timeout(Some(Duration::from_secs(10))).unwrap();
    let me = client.unique_name.clone().unwrap();
    assert!(me.starts_with(':'), "{me}");

    // bus methods
    match bus_call(&mut client, "GetId", &[]).unwrap().as_slice() {
        [Value::Str(id)] => assert!(id.len() == 32 && id.bytes().all(|c| c.is_ascii_hexdigit()), "{id}"),
        other => panic!("GetId: {other:?}"),
    }
    match bus_call(&mut client, "ListNames", &[]).unwrap().as_slice() {
        [Value::Array(_, names)] => {
            assert!(names.contains(&Value::Str(me.clone())));
            assert!(names.contains(&Value::Str(service.unique_name.clone().unwrap())), "both sockets reach one bus");
        }
        other => panic!("ListNames: {other:?}"),
    }
    let xml = client.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some("org.freedesktop.DBus.Introspectable"), "Introspect")).unwrap();
    assert!(xml.first_string().unwrap().contains("<interface name=\"org.freedesktop.DBus\">"));
    match bus_call(&mut client, "NoSuchMethod", &[]) {
        Err(Error::Remote { name, .. }) => assert_eq!(name, "org.freedesktop.DBus.Error.UnknownMethod"),
        other => panic!("expected an error reply: {other:?}"),
    }

    // NameOwnerChanged for a name the service takes
    let owner_changed = MatchRule { sender: Some(BUS_NAME.into()), interface: Some(BUS_NAME.into()), member: Some("NameOwnerChanged".into()), path: None };
    client.add_match(&owner_changed).unwrap();
    assert_eq!(service.request_name("org.example.LithTest", 0x4).unwrap(), 1);
    let sig = client.next_signal(&owner_changed).unwrap();
    let svc = service.unique_name.clone().unwrap();
    assert_eq!(sig.values().unwrap(), vec![Value::str("org.example.LithTest"), Value::str(""), Value::Str(svc.clone())]);

    // a call from client to service, the body converted from / to Bincode-LE as a generated .gen.ts writes / reads it
    let mut args = vec![5, 0, 0, 0, 0, 0, 0, 0];
    args.extend_from_slice(b"hello");
    args.extend_from_slice(&[1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, b'k', 5, 0, 0, 0, 42, 0, 0, 0]); // a{sv} {"k": <u 42>}
    let call = Message::method_call(Some("org.example.LithTest"), "/org/example/Obj", Some("org.example.Echo"), "Echo")
        .with_body("sa{sv}", body_from_bincode("sa{sv}", &args).unwrap())
        .unwrap();
    let serial = client.send(call).unwrap();
    let got = loop {
        let m = service.next_message().unwrap();
        if m.kind == MessageType::MethodCall && m.member.as_deref() == Some("Echo") {
            break m;
        }
    };
    assert_eq!(got.sender.as_deref(), Some(me.as_str()));
    assert_eq!(got.serial, serial);
    assert_eq!(body_to_bincode(&got.signature, &got.body, got.big_endian).unwrap(), args);
    let reply = Message::method_return(&got).with_body(&got.signature, got.body.clone()).unwrap();
    service.send(reply).unwrap();
    let back = client.reply_to(serial).unwrap();
    assert_eq!(body_to_bincode(&back.signature, &back.body, back.big_endian).unwrap(), args);

    // an error reply from the service
    let serial = client.send(Message::method_call(Some("org.example.LithTest"), "/org/example/Obj", Some("org.example.Echo"), "Fail")).unwrap();
    let got = loop {
        let m = service.next_message().unwrap();
        if m.member.as_deref() == Some("Fail") {
            break m;
        }
    };
    service.send(Message::error(&got, "org.example.Error.Nope", "no")).unwrap();
    assert_eq!(client.reply_to(serial), Err(Error::Remote { name: "org.example.Error.Nope".into(), message: "no".into() }));

    // a signal selected by AddMatch, then no longer delivered after RemoveMatch
    let rule = MatchRule { sender: None, interface: Some("org.example.Echo".into()), member: Some("Changed".into()), path: Some("/org/example/Obj".into()) };
    client.add_match(&rule).unwrap();
    service.send(Message::signal("/org/example/Obj", "org.example.Echo", "Changed").with_values(&[Value::U32(7)]).unwrap()).unwrap();
    let s = client.next_signal(&rule).unwrap();
    assert_eq!((s.sender.as_deref(), s.values().unwrap()), (Some(svc.as_str()), vec![Value::U32(7)]));
    client.remove_match(&rule).unwrap();
    service.send(Message::signal("/org/example/Obj", "org.example.Echo", "Changed").with_values(&[Value::U32(8)]).unwrap()).unwrap();
    // a round trip to the bus after the signal was sent: the bus delivers in order, so an unmatched signal would be queued by now
    bus_call(&mut client, "GetId", &[]).unwrap();
    client.set_timeout(Some(Duration::from_millis(300))).unwrap();
    assert!(client.next_signal(&rule).is_err(), "no signal after RemoveMatch");
}

#[test]
fn the_threaded_client() {
    let (bus, abstract_addr) = start_bus("client");
    let client = Client::open(&bus.addr).unwrap();
    let me = client.unique_name().to_owned();
    assert!(me.starts_with(':'), "{me}");
    let (tx, rx) = std::sync::mpsc::channel();
    client.set_signal_handler(Some(Box::new(move |m: Message| { let _ = tx.send(m); })));

    // overlapping calls: both replies reach their callers whatever order they are waited in
    let id = client.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "GetId"));
    let names = client.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "ListNames"));
    match names.wait().unwrap().values().unwrap().as_slice() {
        [Value::Array(_, names)] => assert!(names.contains(&Value::Str(me.clone()))),
        other => panic!("ListNames: {other:?}"),
    }
    match id.wait().unwrap().values().unwrap().as_slice() {
        [Value::Str(id)] => assert_eq!(id.len(), 32),
        other => panic!("GetId: {other:?}"),
    }
    let missing = client.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "GetNameOwner").with_values(&[Value::str("org.example.Nobody")]).unwrap());
    assert!(matches!(missing.wait(), Err(Error::Remote { name, .. }) if name == "org.freedesktop.DBus.Error.NameHasNoOwner"));

    // a signal arrives on the reader thread while nothing waits
    let rule = MatchRule { sender: Some(BUS_NAME.into()), interface: Some(BUS_NAME.into()), member: Some("NameOwnerChanged".into()), path: None };
    client.add_match(&rule).unwrap().wait().unwrap();
    let mut other = Connection::open(&abstract_addr).unwrap();
    other.set_timeout(Some(Duration::from_secs(10))).unwrap();
    assert_eq!(other.request_name("org.example.LithClient", 0x4).unwrap(), 1);
    let deadline = Instant::now() + Duration::from_secs(10);
    let sig = loop {
        let m = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).expect("NameOwnerChanged");
        if m.values().unwrap().first() == Some(&Value::str("org.example.LithClient")) {
            break m;
        }
    };
    assert_eq!(sig.values().unwrap()[2], Value::Str(other.unique_name.clone().unwrap()));

    // a call addressed to the client is answered with UnknownMethod (it exports nothing)
    let err = other.call(Message::method_call(Some(&me), "/x", Some("org.example.Nope"), "Hi"));
    assert!(matches!(&err, Err(Error::Remote { name, .. }) if name == "org.freedesktop.DBus.Error.UnknownMethod"), "{err:?}");

    // closed: a waiting call and later calls fail
    let pending = client.call(Message::method_call(Some("org.example.LithClient"), "/x", Some("org.example.Nope"), "NeverAnswered"));
    client.close();
    assert!(matches!(pending.wait(), Err(Error::Io(_))));
    let start = Instant::now();
    loop {
        match client.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "GetId")).wait() {
            Err(_) => break,
            Ok(_) => assert!(start.elapsed() < Duration::from_secs(5), "calls still succeed after close"),
        }
    }
}

#[test]
fn an_exported_object() {
    use lith_dbus::server::{serve, Interface, Method, MethodError, MethodResult, Objects, Property, Signal};
    static COUNTER: Interface = Interface {
        name: "org.example.Counter",
        methods: &[Method { name: "Add", args: "u", out: "u" }],
        properties: &[Property { name: "Value", sig: "u", write: false }],
        signals: &[Signal { name: "Changed", sig: "u" }],
    };
    struct Counter(parking_lot::Mutex<u32>);
    impl Objects for Counter {
        fn interfaces(&self, path: &str) -> Option<Vec<&'static Interface>> {
            (path == "/org/example/Counter").then(|| vec![&COUNTER])
        }
        fn children(&self, path: &str) -> Vec<String> {
            if path == "/org/example" { vec!["Counter".into()] } else { vec![] }
        }
        fn call(&self, _: &str, _: &'static Interface, _: &'static Method, args: Vec<Value>, _: &Message) -> MethodResult {
            let [Value::U32(n)] = args.as_slice() else { return Err(MethodError::invalid_args("u")) };
            let mut v = self.0.lock();
            *v += n;
            Ok(vec![Value::U32(*v)])
        }
        fn get(&self, _: &str, _: &'static Interface, _: &'static Property) -> Result<Value, MethodError> {
            Ok(Value::U32(*self.0.lock()))
        }
    }
    let (bus, _) = start_bus("server");
    let service = Client::open(&bus.addr).unwrap();
    serve(&service, std::sync::Arc::new(Counter(parking_lot::Mutex::new(1))));
    let name = service.unique_name().to_owned();
    let mut peer = Connection::open(&bus.addr).unwrap();
    peer.set_timeout(Some(Duration::from_secs(10))).unwrap();
    let call = |peer: &mut Connection, path: &str, iface: &str, member: &str, args: &[Value]| {
        peer.call(Message::method_call(Some(&name), path, Some(iface), member).with_values(args).unwrap())
    };
    assert_eq!(call(&mut peer, "/org/example/Counter", "org.example.Counter", "Add", &[Value::U32(4)]).unwrap().values().unwrap(), vec![Value::U32(5)]);
    let got = call(&mut peer, "/org/example/Counter", "org.freedesktop.DBus.Properties", "Get", &[Value::str("org.example.Counter"), Value::str("Value")]);
    assert_eq!(got.unwrap().values().unwrap(), vec![Value::variant(Value::U32(5))]);
    let xml = call(&mut peer, "/org/example", "org.freedesktop.DBus.Introspectable", "Introspect", &[]).unwrap().first_string().unwrap();
    assert!(xml.contains("<node name=\"Counter\"/>"), "{xml}");
    let bad = call(&mut peer, "/org/example/Counter", "org.example.Counter", "Add", &[Value::str("x")]);
    assert!(matches!(&bad, Err(Error::Remote { name, .. }) if name == "org.freedesktop.DBus.Error.InvalidArgs"), "{bad:?}");
    let gone = call(&mut peer, "/nowhere", "org.example.Counter", "Add", &[Value::U32(1)]);
    assert!(matches!(&gone, Err(Error::Remote { name, .. }) if name == "org.freedesktop.DBus.Error.UnknownObject"), "{gone:?}");
    for path in ["/", "/org/example/Counter", "/no/such/object"] {
        let pong = call(&mut peer, path, "org.freedesktop.DBus.Peer", "Ping", &[]);
        assert!(matches!(&pong, Ok(m) if m.signature.is_empty()), "{path}: {pong:?}");
    }
    // a declared signal reaches a matching peer
    let rule = MatchRule { sender: Some(name.clone()), interface: Some("org.example.Counter".into()), member: Some("Changed".into()), path: None };
    peer.add_match(&rule).unwrap();
    service.emit(lith_dbus::server::signal("/org/example/Counter", &COUNTER, "Changed", &[Value::U32(5)]).unwrap()).unwrap();
    assert_eq!(peer.next_signal(&rule).unwrap().values().unwrap(), vec![Value::U32(5)]);
    service.close();
}
