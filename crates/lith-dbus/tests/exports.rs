//! `Exporter` against a real `dbus-daemon`: methods answered later from another thread (with and without a
//! descriptor in the reply), `Properties` Get / GetAll / Set served from pushed values with `PropertiesChanged`, a declared
//! signal, `Introspect`, and the errors for what is not exported. Each test starts its own private
//! daemon (`dbus-daemon` on PATH) and fails without one.
#![cfg(target_os = "linux")]
use lith_dbus::client::Client;
use lith_dbus::conn::{Connection, MatchRule};
use lith_dbus::exports::{Declaration, Event, Exporter};
use lith_dbus::wire::Value;
use lith_dbus::{Error, Fd, Message};
use std::io::{Read, Write};
use std::os::fd::OwnedFd;
use std::sync::mpsc;
use std::time::Duration;

mod support;
use support::start_bus;

fn player_decl() -> Declaration {
    Declaration {
        name: "org.example.Player".into(),
        methods: vec![
            ("Add".into(), "ii".into(), "i".into()),
            ("Open".into(), "s".into(), "h".into()), // answers with a descriptor
            ("Quit".into(), String::new(), String::new()),
        ],
        properties: vec![
            ("Volume".into(), "d".into(), true),
            ("Title".into(), "s".into(), false),
            ("Art".into(), "s".into(), false), // never set: GetAll goes without it
        ],
        signals: vec![("Played".into(), "s".into())],
    }
}

#[test]
fn an_object_answered_from_another_thread() {
    let (bus, _) = start_bus("exports");
    let service = Client::open(&bus.addr).unwrap();
    let name = service.unique_name().to_owned();
    let (tx, rx) = mpsc::channel::<Event>();
    let tx = parking_lot::Mutex::new(tx);
    let ex = Exporter::new(service.clone(), Box::new(move |e| tx.lock().send(e).unwrap()));
    let player = player_decl();
    ex.declare("/player", &player).unwrap();
    assert!(ex.declare("/player", &player).is_err(), "twice");
    assert!(ex.declare("bad path", &player).is_err());
    assert!(ex.declare("/x", &Declaration { name: "org.example.X".into(), methods: vec![("M".into(), "zz".into(), String::new())], ..Default::default() }).is_err());
    ex.set_property("/player", "org.example.Player", "Volume", Value::F64(0.5)).unwrap();
    ex.set_property("/player", "org.example.Player", "Title", Value::str("Song")).unwrap();
    assert!(ex.set_property("/player", "org.example.Player", "Volume", Value::str("loud")).is_err());
    assert!(ex.set_property("/player", "org.example.Player", "Nope", Value::U32(1)).is_err());

    // the owner answers on its own thread, later than the reader thread returned
    let ex2 = ex.clone();
    let worker = std::thread::spawn(move || {
        let mut sets = Vec::new();
        for _ in 0..4 {
            match rx.recv_timeout(Duration::from_secs(10)).unwrap() {
                Event::Call { id, call } => {
                    std::thread::sleep(Duration::from_millis(50));
                    match call.member.as_deref().unwrap() {
                        "Add" => {
                            let v = call.values().unwrap();
                            let (Value::I32(a), Value::I32(b)) = (&v[0], &v[1]) else { panic!() };
                            ex2.complete(id, Ok(vec![Value::I32(a + b)]), vec![]).unwrap();
                        }
                        "Open" => {
                            let (r, mut w) = std::io::pipe().unwrap();
                            w.write_all(b"from the exported object").unwrap();
                            drop(w);
                            ex2.complete(id, Ok(vec![Value::Fd(0)]), vec![Fd::new(OwnedFd::from(r))]).unwrap();
                        }
                        "Quit" => ex2.complete(id, Err(lith_dbus::server::MethodError::new("org.example.Error.Busy", "not now")), vec![]).unwrap(),
                        other => panic!("{other}"),
                    }
                }
                Event::Set { name, value, .. } => sets.push((name, value)),
                other => panic!("{other:?}"),
            }
        }
        // a second answer to the same call is refused
        assert!(ex2.complete(1, Ok(vec![]), vec![]).is_err());
        sets
    });

    let mut me = Connection::open(&bus.addr).unwrap();
    me.set_timeout(Some(Duration::from_secs(10))).unwrap();
    let call = |me: &mut Connection, iface: &str, member: &str, args: &[Value]| me.call(Message::method_call(Some(&name), "/player", Some(iface), member).with_values(args).unwrap());
    me.add_match(&MatchRule { interface: Some("org.freedesktop.DBus.Properties".into()), member: Some("PropertiesChanged".into()), ..Default::default() }).unwrap();
    me.add_match(&MatchRule { interface: Some("org.example.Player".into()), member: Some("Played".into()), ..Default::default() }).unwrap();

    assert_eq!(call(&mut me, "org.example.Player", "Add", &[Value::I32(2), Value::I32(40)]).unwrap().values().unwrap(), vec![Value::I32(42)]);
    let open = call(&mut me, "org.example.Player", "Open", &[Value::str("x")]).unwrap();
    let mut text = String::new();
    std::fs::File::from(open.fds[0].try_clone().unwrap()).read_to_string(&mut text).unwrap();
    assert_eq!(text, "from the exported object");
    assert!(matches!(call(&mut me, "org.example.Player", "Quit", &[]), Err(Error::Remote { ref name, ref message }) if name == "org.example.Error.Busy" && message == "not now"));

    // properties come from the pushed values, without involving the owner
    let p = "org.freedesktop.DBus.Properties";
    assert_eq!(call(&mut me, p, "Get", &[Value::str("org.example.Player"), Value::str("Volume")]).unwrap().values().unwrap(), vec![Value::variant(Value::F64(0.5))]);
    let all = call(&mut me, p, "GetAll", &[Value::str("org.example.Player")]).unwrap().values().unwrap();
    assert!(matches!(&all[..], [Value::Dict(_, _, d)] if d.len() == 2), "{all:?}");
    // "" names no interface
    assert_eq!(call(&mut me, p, "GetAll", &[Value::str("")]).unwrap().values().unwrap(), all);
    assert_eq!(call(&mut me, p, "Get", &[Value::str(""), Value::str("Title")]).unwrap().values().unwrap(), vec![Value::variant(Value::str("Song"))]);
    // Set: checked, stored, announced, handed to the owner
    call(&mut me, p, "Set", &[Value::str("org.example.Player"), Value::str("Volume"), Value::variant(Value::F64(0.9))]).unwrap();
    let changed = me.next_signal(&MatchRule { member: Some("PropertiesChanged".into()), ..Default::default() }).unwrap();
    assert_eq!(changed.path.as_deref(), Some("/player"));
    assert!(call(&mut me, p, "Set", &[Value::str("org.example.Player"), Value::str("Title"), Value::variant(Value::str("x"))]).is_err(), "read-only");
    assert!(call(&mut me, p, "Set", &[Value::str("org.example.Player"), Value::str("Volume"), Value::variant(Value::str("x"))]).is_err(), "wrong type");
    assert_eq!(call(&mut me, p, "Get", &[Value::str("org.example.Player"), Value::str("Volume")]).unwrap().values().unwrap(), vec![Value::variant(Value::F64(0.9))]);

    // a pushed value announces itself; a declared signal goes out, an undeclared / mistyped one does not
    ex.set_property("/player", "org.example.Player", "Title", Value::str("Next")).unwrap();
    let pc = me.next_signal(&MatchRule { member: Some("PropertiesChanged".into()), ..Default::default() }).unwrap();
    assert!(matches!(pc.values().unwrap().as_slice(), [Value::Str(i), Value::Dict(_, _, d), _] if i == "org.example.Player" && d.len() == 1));
    ex.emit("/player", "org.example.Player", "Played", &[Value::str("Next")], vec![]).unwrap();
    assert_eq!(me.next_signal(&MatchRule { member: Some("Played".into()), ..Default::default() }).unwrap().values().unwrap(), vec![Value::str("Next")]);
    assert!(ex.emit("/player", "org.example.Player", "Played", &[Value::U32(1)], vec![]).is_err());
    assert!(ex.emit("/player", "org.example.Player", "Nope", &[], vec![]).is_err());

    // introspection lists the declared interface; a missing object / interface / method / wrong arguments are errors
    let xml = call(&mut me, "org.freedesktop.DBus.Introspectable", "Introspect", &[]).unwrap().first_string().unwrap();
    assert!(xml.contains("org.example.Player") && xml.contains("<method name=\"Add\">") && xml.contains("name=\"Volume\" type=\"d\" access=\"readwrite\""), "{xml}");
    let root = me.call(Message::method_call(Some(&name), "/", Some("org.freedesktop.DBus.Introspectable"), "Introspect")).unwrap().first_string().unwrap();
    assert!(root.contains("<node name=\"player\"/>"), "{root}");
    assert!(matches!(me.call(Message::method_call(Some(&name), "/nowhere", Some("org.example.Player"), "Add")), Err(Error::Remote { ref name, .. }) if name.ends_with("UnknownObject")));
    assert!(matches!(call(&mut me, "org.example.Player", "Nope", &[]), Err(Error::Remote { ref name, .. }) if name.ends_with("UnknownMethod")));
    assert!(matches!(call(&mut me, "org.example.Player", "Add", &[Value::str("x")]), Err(Error::Remote { ref name, .. }) if name.ends_with("InvalidArgs")));

    let sets = worker.join().unwrap();
    assert_eq!(sets, vec![("Volume".to_owned(), Value::F64(0.9))]);
    ex.withdraw("/player", "org.example.Player");
    assert!(matches!(call(&mut me, "org.example.Player", "Add", &[Value::I32(1), Value::I32(2)]), Err(Error::Remote { ref name, .. }) if name.ends_with("UnknownObject")));
}

/// LX-15: a caller never waits for an object that went away.
#[test]
fn a_call_to_an_object_that_went_away_is_answered() {
    let (bus, _) = start_bus("exports-gone");
    let service = Client::open(&bus.addr).unwrap();
    let name = service.unique_name().to_owned();
    let exporter = || {
        let (tx, rx) = mpsc::channel::<Event>();
        let tx = parking_lot::Mutex::new(tx);
        let ex = Exporter::new(service.clone(), Box::new(move |e| _ = tx.lock().send(e)));
        ex.declare("/player", &player_decl()).unwrap();
        (ex, rx)
    };
    let quit = || {
        let (tx, rx) = mpsc::channel();
        let (address, name) = (bus.addr.clone(), name.clone());
        std::thread::spawn(move || {
            let mut me = Connection::open(&address).unwrap();
            let _ = tx.send(me.call(Message::method_call(Some(&name), "/player", Some("org.example.Player"), "Quit")));
        });
        rx
    };
    let wait = Duration::from_secs(5);
    let unknown = |answer: mpsc::Receiver<lith_dbus::Result<Message>>, what: &str| match answer.recv_timeout(wait) {
        Ok(Err(Error::Remote { name, .. })) => assert!(name.ends_with("UnknownMethod"), "{what}: {name}"),
        other => panic!("{what}: {other:?}"),
    };

    // its object is unregistered while the call waits; the owner's late answer is no error
    let (first, calls) = exporter();
    let answer = quit();
    let Event::Call { id, .. } = calls.recv_timeout(wait).unwrap() else { panic!() };
    first.withdraw("/player", "org.example.Player");
    unknown(answer, "unregistered");
    first.complete(id, Ok(vec![]), vec![]).unwrap();
    first.declare("/player", &player_decl()).unwrap();

    // a second exporter goes away with a call waiting: the first gets the calls again
    let (second, second_calls) = exporter();
    let answer = quit();
    second_calls.recv_timeout(wait).unwrap();
    drop(second);
    unknown(answer, "dropped");
    let answer = quit();
    let Event::Call { id, .. } = calls.recv_timeout(wait).expect("the first exporter answers again") else { panic!() };
    first.complete(id, Ok(vec![]), vec![]).unwrap();
    assert!(answer.recv_timeout(wait).unwrap().is_ok());

    drop(first);
    unknown(quit(), "no exporter");

    // the service leaves the bus with a call waiting: the caller hears it at once
    let (third, third_calls) = exporter();
    let answer = quit();
    third_calls.recv_timeout(wait).unwrap();
    service.close();
    match answer.recv_timeout(wait) {
        Ok(Err(Error::Remote { name, .. })) => assert!(name.ends_with("NoReply"), "{name}"),
        other => panic!("the service is gone: {other:?}"),
    }
    drop(third);
}

/// LX-14: whoever waits for signals or calls hears that the bus is gone.
#[test]
fn losing_the_bus_reaches_the_handlers() {
    let (bus, _) = start_bus("exports-lost");
    let client = Client::open(&bus.addr).unwrap();
    let (tx, signals) = mpsc::channel::<Message>();
    client.set_signal_handler(Some(Box::new(move |m| _ = tx.send(m))));
    let (tx, events) = mpsc::channel::<Event>();
    let tx = parking_lot::Mutex::new(tx);
    let _ex = Exporter::new(client.clone(), Box::new(move |e| _ = tx.lock().send(e)));
    drop(bus);
    let wait = Duration::from_secs(5);
    // the bus greets a client with NameAcquired
    let end = loop {
        if let Err(e) = signals.recv_timeout(wait) { break e; }
    };
    assert_eq!(end, mpsc::RecvTimeoutError::Disconnected);
    events.recv_timeout(wait).expect("the exporter's owner is told");
}
