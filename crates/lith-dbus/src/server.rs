//! The server side: exporting objects. An [`Objects`] implementation answers for every path a connection exports
//! (objects may come and go without registering each one, as an accessibility tree's do); each object has a list of
//! declared [`Interface`]s (method in / out signatures, properties, signals). [`dispatch`] turns one incoming method
//! call into its reply: it checks the call's body against the declared in-signature (`InvalidArgs`), answers
//! `org.freedesktop.DBus.Properties` (`Get` / `GetAll` / `Set`), `org.freedesktop.DBus.Introspectable` (XML generated
//! from the declarations) and, at any path, `org.freedesktop.DBus.Peer`, finds the interface of a call that names none, and checks
//! what the implementation returns against the declared out-signature. [`serve`] installs it as a [`Client`]'s method
//! handler, so it runs on the connection's reader thread: an implementation answers from its own state and never
//! waits for a reply on the same connection.
use crate::client::Client;
use crate::sig;
use crate::wire::Value;
use crate::{Message, MessageType, Result};
use std::sync::Arc;

pub const PROPERTIES: &str = "org.freedesktop.DBus.Properties";
pub const INTROSPECTABLE: &str = "org.freedesktop.DBus.Introspectable";
pub const PEER: &str = "org.freedesktop.DBus.Peer";

/// A method: its name and its in / out signatures (each a sequence of complete types, possibly empty).
#[derive(Debug)]
pub struct Method {
    pub name: &'static str,
    pub args: &'static str,
    pub out: &'static str,
}
/// A property: its name, its single complete type and whether `Set` may change it.
#[derive(Debug)]
pub struct Property {
    pub name: &'static str,
    pub sig: &'static str,
    pub write: bool,
}
/// A signal an interface emits.
#[derive(Debug)]
pub struct Signal {
    pub name: &'static str,
    pub sig: &'static str,
}
/// One declared interface.
#[derive(Debug)]
pub struct Interface {
    pub name: &'static str,
    pub methods: &'static [Method],
    pub properties: &'static [Property],
    pub signals: &'static [Signal],
}

impl Interface {
    pub fn method(&self, name: &str) -> Option<&'static Method> {
        self.methods.iter().find(|m| m.name == name)
    }
    pub fn property(&self, name: &str) -> Option<&'static Property> {
        self.properties.iter().find(|p| p.name == name)
    }
    pub fn signal(&self, name: &str) -> Option<&'static Signal> {
        self.signals.iter().find(|s| s.name == name)
    }
}

/// An error reply: its D-Bus error name and text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MethodError {
    pub name: String,
    pub message: String,
}

impl MethodError {
    pub fn new(name: &str, message: impl Into<String>) -> Self {
        MethodError { name: name.to_owned(), message: message.into() }
    }
    pub fn failed(message: impl Into<String>) -> Self {
        Self::new("org.freedesktop.DBus.Error.Failed", message)
    }
    pub fn invalid_args(message: impl Into<String>) -> Self {
        Self::new("org.freedesktop.DBus.Error.InvalidArgs", message)
    }
    pub fn unknown_object(path: &str) -> Self {
        Self::new("org.freedesktop.DBus.Error.UnknownObject", format!("no object at {path}"))
    }
    pub fn unknown_interface(path: &str, interface: &str) -> Self {
        Self::new("org.freedesktop.DBus.Error.UnknownInterface", format!("{path} has no interface {interface}"))
    }
    pub fn unknown_method(interface: &str, member: &str) -> Self {
        Self::new("org.freedesktop.DBus.Error.UnknownMethod", format!("no method {interface}.{member}"))
    }
    pub fn unknown_property(interface: &str, name: &str) -> Self {
        Self::new("org.freedesktop.DBus.Error.UnknownProperty", format!("no property {interface}.{name}"))
    }
    pub fn read_only(interface: &str, name: &str) -> Self {
        Self::new("org.freedesktop.DBus.Error.PropertyReadOnly", format!("{interface}.{name} is read-only"))
    }
}

pub type MethodResult = std::result::Result<Vec<Value>, MethodError>;

/// The objects one connection exports, looked up by path on every call.
pub trait Objects: Send + Sync {
    /// The interfaces of the object at `path`, in the order `Introspect` lists them; `None`: no object there.
    fn interfaces(&self, path: &str) -> Option<Vec<&'static Interface>>;
    /// The child node names `Introspect` lists under `path` (a path with children but no object introspects too).
    fn children(&self, _path: &str) -> Vec<String> {
        Vec::new()
    }
    /// A method call whose interface the object has and whose body matched `method.args`.
    fn call(&self, path: &str, interface: &'static Interface, method: &'static Method, args: Vec<Value>, call: &Message) -> MethodResult;
    /// A declared property's value (its type must be `property.sig`).
    fn get(&self, path: &str, interface: &'static Interface, property: &'static Property) -> std::result::Result<Value, MethodError>;
    /// Sets a declared writable property (`value` already has its type).
    fn set(&self, _path: &str, interface: &'static Interface, property: &'static Property, _value: Value) -> std::result::Result<(), MethodError> {
        Err(MethodError::read_only(interface.name, property.name))
    }
    /// Sets a declared writable property, carrying any descriptors attached to the `Properties.Set` call.
    fn set_with_fds(&self, path: &str, interface: &'static Interface, property: &'static Property, value: Value, _fds: &[crate::Fd]) -> std::result::Result<(), MethodError> {
        self.set(path, interface, property, value)
    }
}

static STANDARD: [Interface; 3] = [
    Interface {
        name: PROPERTIES,
        methods: &[
            Method { name: "Get", args: "ss", out: "v" },
            Method { name: "GetAll", args: "s", out: "a{sv}" },
            Method { name: "Set", args: "ssv", out: "" },
        ],
        properties: &[],
        signals: &[Signal { name: "PropertiesChanged", sig: "sa{sv}as" }],
    },
    Interface { name: INTROSPECTABLE, methods: &[Method { name: "Introspect", args: "", out: "s" }], properties: &[], signals: &[] },
    Interface {
        name: PEER,
        methods: &[Method { name: "Ping", args: "", out: "" }, Method { name: "GetMachineId", args: "", out: "s" }],
        properties: &[],
        signals: &[],
    },
];

fn sig_of(values: &[Value]) -> String {
    sig::print(&values.iter().map(Value::sig).collect::<Vec<_>>())
}

fn reply(call: &Message, result: MethodResult) -> Message {
    match result {
        Ok(values) => match Message::method_return(call).with_values(&values) {
            Ok(m) => m,
            Err(e) => Message::error(call, "org.freedesktop.DBus.Error.Failed", &e.to_string()),
        },
        Err(e) => Message::error(call, &e.name, &e.message),
    }
}

fn escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn args_xml(out: &mut String, signature: &str, direction: Option<&str>) {
    for t in sig::parse(signature).unwrap_or_default() {
        let t = sig::print(&[t]);
        match direction {
            Some(d) => out.push_str(&format!("      <arg type=\"{}\" direction=\"{d}\"/>\n", escape(&t))),
            None => out.push_str(&format!("      <arg type=\"{}\"/>\n", escape(&t))),
        }
    }
}

/// The introspection XML of `path`: the standard interfaces, the object's own and its child nodes; `None` when there
/// is neither an object nor a child there.
pub fn introspect(objects: &dyn Objects, path: &str) -> Option<String> {
    let interfaces = objects.interfaces(path);
    let children = objects.children(path);
    if interfaces.is_none() && children.is_empty() {
        return None;
    }
    let mut out = String::from(
        "<!DOCTYPE node PUBLIC \"-//freedesktop//DTD D-BUS Object Introspection 1.0//EN\"\n \"http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd\">\n<node>\n",
    );
    let all: Vec<&Interface> = match &interfaces {
        Some(own) => STANDARD.iter().chain(own.iter().copied()).collect(),
        None => vec![&STANDARD[1]],
    };
    for i in all {
        out.push_str(&format!("  <interface name=\"{}\">\n", i.name));
        for m in i.methods {
            out.push_str(&format!("    <method name=\"{}\">\n", m.name));
            args_xml(&mut out, m.args, Some("in"));
            args_xml(&mut out, m.out, Some("out"));
            out.push_str("    </method>\n");
        }
        for s in i.signals {
            out.push_str(&format!("    <signal name=\"{}\">\n", s.name));
            args_xml(&mut out, s.sig, None);
            out.push_str("    </signal>\n");
        }
        for p in i.properties {
            let access = if p.write { "readwrite" } else { "read" };
            out.push_str(&format!("    <property name=\"{}\" type=\"{}\" access=\"{access}\"/>\n", p.name, escape(p.sig)));
        }
        out.push_str("  </interface>\n");
    }
    for c in children {
        out.push_str(&format!("  <node name=\"{}\"/>\n", escape(&c)));
    }
    out.push_str("</node>\n");
    Some(out)
}

fn machine_id(files: &[&str]) -> std::result::Result<String, MethodError> {
    files
        .iter()
        .filter_map(|p| std::fs::read_to_string(p).ok())
        .map(|s| s.trim().to_owned())
        // an image that has not booted yet says "uninitialized"
        .find(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or_else(|| MethodError::failed("this machine has no id"))
}

/// `Peer` is of the connection, not of an object: it answers at every path, also one with nothing there. The AT-SPI registry pings `/`
/// every 30 seconds and forgets an application that has no answer.
fn peer(m: &Message, member: &str) -> MethodResult {
    let method = STANDARD[2].method(member).ok_or_else(|| MethodError::unknown_method(PEER, member))?;
    if m.signature != method.args {
        return Err(MethodError::invalid_args(format!("{PEER}.{member} takes ({}), got ({})", method.args, m.signature)));
    }
    m.values().map_err(|e| MethodError::invalid_args(e.to_string()))?;
    if member == "Ping" { return Ok(vec![]); }
    Ok(vec![Value::Str(machine_id(&["/etc/machine-id", "/var/lib/dbus/machine-id"])?)])
}

fn get_checked(objects: &dyn Objects, path: &str, i: &'static Interface, p: &'static Property) -> std::result::Result<Value, MethodError> {
    let v = objects.get(path, i, p)?;
    if sig::print(&[v.sig()]) != p.sig {
        return Err(MethodError::failed(format!("{}.{} is {}, declared {}", i.name, p.name, sig::print(&[v.sig()]), p.sig)));
    }
    Ok(v)
}

fn properties(objects: &dyn Objects, path: &str, own: &[&'static Interface], member: &str, args: Vec<Value>, fds: &[crate::Fd]) -> MethodResult {
    let find = |name: &str| own.iter().copied().find(|i| i.name == name);
    let mut args = args.into_iter();
    let Some(Value::Str(iname)) = args.next() else { return Err(MethodError::invalid_args("no interface name")) };
    if member == "GetAll" {
        // an interface without properties (or a standard one) has none: an empty dict, as GDBus answers
        let mut out = Vec::new();
        // "" names no interface: the properties of all of them
        if !iname.is_empty() && find(&iname).is_none() && !STANDARD.iter().any(|s| s.name == iname) {
            return Err(MethodError::unknown_interface(path, &iname));
        }
        for &i in own.iter().filter(|i| iname.is_empty() || i.name == iname) {
            for p in i.properties {
                // one that cannot be read (no value yet) is left out, as GDBus does, not the whole answer
                if objects.get(path, i, p).is_ok() {
                    out.push((Value::Str(p.name.into()), Value::variant(get_checked(objects, path, i, p)?)));
                }
            }
        }
        return Ok(vec![Value::Dict(sig::Sig::Str, sig::Sig::Variant, out)]);
    }
    let Some(Value::Str(pname)) = args.next() else { return Err(MethodError::invalid_args("no property name")) };
    let i = if iname.is_empty() { own.iter().copied().find(|i| i.property(&pname).is_some()).or_else(|| own.first().copied()) } else { find(&iname) };
    let i = i.ok_or_else(|| MethodError::unknown_interface(path, &iname))?;
    let p = i.property(&pname).ok_or_else(|| MethodError::unknown_property(i.name, &pname))?;
    if member == "Get" {
        return Ok(vec![Value::variant(get_checked(objects, path, i, p)?)]);
    }
    let Some(Value::Variant(v)) = args.next() else { return Err(MethodError::invalid_args("no value")) };
    if !p.write {
        return Err(MethodError::read_only(i.name, p.name));
    }
    if sig::print(&[v.sig()]) != p.sig {
        return Err(MethodError::invalid_args(format!("{}.{} is {}, not {}", i.name, p.name, p.sig, sig::print(&[v.sig()]))));
    }
    objects.set_with_fds(path, i, p, *v, fds)?;
    Ok(vec![])
}

/// What [`route`] made of one method call.
pub enum Routed {
    /// Answered here (the standard interfaces, every failure).
    Reply(Message),
    /// A call of a declared method with its arguments checked: the implementation answers (now, or later through [`finish`]).
    Call { interface: &'static Interface, method: &'static Method, args: Vec<Value> },
}

/// The reply to one method call addressed to `objects` (an error message for every failure).
pub fn dispatch(objects: &dyn Objects, m: &Message) -> Message {
    match route(objects, m) {
        Routed::Reply(r) => r,
        Routed::Call { interface, method, args } => finish(m, interface, method, objects.call(m.path.as_deref().unwrap_or("/"), interface, method, args, m)),
    }
}

/// The reply to `call` from what the implementation of `method` returned: its values must match the declared out-signature.
pub fn finish(call: &Message, interface: &'static Interface, method: &'static Method, result: MethodResult) -> Message {
    reply(
        call,
        result.and_then(|values| {
            let got = sig_of(&values);
            if got == method.out {
                Ok(values)
            } else {
                Err(MethodError::failed(format!("{}.{} answered ({got}), declared ({})", interface.name, method.name, method.out)))
            }
        }),
    )
}

/// [`dispatch`] without calling the implementation: the standard interfaces are answered, a declared method is handed back.
pub fn route(objects: &dyn Objects, m: &Message) -> Routed {
    let reply = |m: &Message, r: MethodResult| Routed::Reply(reply(m, r));
    let path = m.path.as_deref().unwrap_or("/");
    let member = m.member.as_deref().unwrap_or("");
    if m.interface.as_deref() == Some(PEER) || (m.interface.is_none() && STANDARD[2].method(member).is_some()) {
        return reply(m, peer(m, member));
    }
    let own = objects.interfaces(path);
    if own.is_none() && !(m.interface.as_deref() == Some(INTROSPECTABLE) || (m.interface.is_none() && member == "Introspect")) {
        return reply(m, Err(MethodError::unknown_object(path)));
    }
    let own = own.unwrap_or_default();
    let candidates: Vec<&'static Interface> = STANDARD.iter().chain(own.iter().copied()).collect();
    let interface = match m.interface.as_deref() {
        Some(name) => match candidates.iter().find(|i| i.name == name) {
            Some(i) => *i,
            None => return reply(m, Err(MethodError::unknown_interface(path, name))),
        },
        // no interface: the first that has the member (the spec leaves the choice to the implementation)
        None => match candidates.iter().find(|i| i.method(member).is_some()) {
            Some(i) => *i,
            None => return reply(m, Err(MethodError::unknown_method("", member))),
        },
    };
    let Some(method) = interface.method(member) else {
        return reply(m, Err(MethodError::unknown_method(interface.name, member)));
    };
    if m.signature != method.args {
        return reply(m, Err(MethodError::invalid_args(format!("{}.{} takes ({}), got ({})", interface.name, member, method.args, m.signature))));
    }
    let args = match m.values() {
        Ok(a) => a,
        Err(e) => return reply(m, Err(MethodError::invalid_args(e.to_string()))),
    };
    let result = match interface.name {
        PROPERTIES => properties(objects, path, &own, member, args, &m.fds),
        INTROSPECTABLE => introspect(objects, path).map(|x| vec![Value::Str(x)]).ok_or_else(|| MethodError::unknown_object(path)),
        _ => return Routed::Call { interface, method, args },
    };
    reply(m, result)
}

/// Answers every method call addressed to `client` from `objects` (on its reader thread).
pub fn serve(client: &Client, objects: Arc<dyn Objects>) {
    client.set_method_handler(Some(Box::new(move |m: &Message| dispatch(&*objects, m))));
}

/// A signal of a declared interface, its body checked against the declaration.
pub fn signal(path: &str, interface: &'static Interface, name: &str, values: &[Value]) -> Result<Message> {
    let s = interface.signal(name).ok_or_else(|| crate::Error::Invalid(format!("{} declares no signal {name}", interface.name)))?;
    let got = sig_of(values);
    if got != s.sig {
        return Err(crate::Error::Invalid(format!("{}.{name} is ({}), got ({got})", interface.name, s.sig)));
    }
    let m = Message::signal(path, interface.name, name).with_values(values)?;
    debug_assert_eq!(m.kind, MessageType::Signal);
    Ok(m)
}

#[cfg(test)]
mod tests {
    use super::*;

    static THING: Interface = Interface {
        name: "org.example.Thing",
        methods: &[Method { name: "Add", args: "ii", out: "i" }, Method { name: "Bad", args: "", out: "s" }],
        properties: &[Property { name: "Name", sig: "s", write: true }, Property { name: "Count", sig: "u", write: false }],
        signals: &[Signal { name: "Changed", sig: "s" }],
    };

    struct One(parking_lot::Mutex<String>);
    impl Objects for One {
        fn interfaces(&self, path: &str) -> Option<Vec<&'static Interface>> {
            (path == "/a/thing").then(|| vec![&THING])
        }
        fn children(&self, path: &str) -> Vec<String> {
            if path == "/a" { vec!["thing".into()] } else { vec![] }
        }
        fn call(&self, _: &str, _: &'static Interface, method: &'static Method, args: Vec<Value>, _: &Message) -> MethodResult {
            match (method.name, args.as_slice()) {
                ("Add", [Value::I32(a), Value::I32(b)]) => Ok(vec![Value::I32(a + b)]),
                _ => Ok(vec![Value::U32(1)]), // the wrong out type on purpose
            }
        }
        fn get(&self, _: &str, _: &'static Interface, p: &'static Property) -> std::result::Result<Value, MethodError> {
            Ok(match p.name {
                "Name" => Value::Str(self.0.lock().clone()),
                _ => Value::U32(7),
            })
        }
        fn set(&self, _: &str, _: &'static Interface, _: &'static Property, v: Value) -> std::result::Result<(), MethodError> {
            if let Value::Str(s) = v {
                *self.0.lock() = s;
            }
            Ok(())
        }
    }

    fn call(path: &str, iface: Option<&str>, member: &str, args: &[Value]) -> Message {
        let mut m = Message::method_call(Some(":1.1"), path, iface, member).with_values(args).unwrap();
        m.serial = 9;
        m.sender = Some(":1.2".into());
        m
    }
    fn error_name(m: &Message) -> Option<&str> {
        (m.kind == MessageType::Error).then(|| m.error_name.as_deref().unwrap())
    }

    #[test]
    fn dispatches_methods_properties_and_errors() {
        let o = One(parking_lot::Mutex::new("x".into()));
        let r = dispatch(&o, &call("/a/thing", Some("org.example.Thing"), "Add", &[Value::I32(2), Value::I32(3)]));
        assert_eq!((r.kind, r.reply_serial, r.destination.as_deref()), (MessageType::MethodReturn, Some(9), Some(":1.2")));
        assert_eq!(r.values().unwrap(), vec![Value::I32(5)]);
        // no interface named: found by member
        assert_eq!(dispatch(&o, &call("/a/thing", None, "Add", &[Value::I32(1), Value::I32(1)])).values().unwrap(), vec![Value::I32(2)]);
        assert_eq!(error_name(&dispatch(&o, &call("/a/thing", Some("org.example.Thing"), "Add", &[Value::I32(1)]))), Some("org.freedesktop.DBus.Error.InvalidArgs"));
        assert_eq!(error_name(&dispatch(&o, &call("/a/thing", Some("org.example.Thing"), "Bad", &[]))), Some("org.freedesktop.DBus.Error.Failed"));
        assert_eq!(error_name(&dispatch(&o, &call("/a/thing", Some("org.example.Thing"), "Nope", &[]))), Some("org.freedesktop.DBus.Error.UnknownMethod"));
        assert_eq!(error_name(&dispatch(&o, &call("/a/thing", Some("org.example.Other"), "Add", &[]))), Some("org.freedesktop.DBus.Error.UnknownInterface"));
        assert_eq!(error_name(&dispatch(&o, &call("/b", Some("org.example.Thing"), "Add", &[]))), Some("org.freedesktop.DBus.Error.UnknownObject"));

        let get = |name: &str| dispatch(&o, &call("/a/thing", Some(PROPERTIES), "Get", &[Value::str("org.example.Thing"), Value::str(name)]));
        assert_eq!(get("Count").values().unwrap(), vec![Value::variant(Value::U32(7))]);
        assert_eq!(error_name(&get("Nope")), Some("org.freedesktop.DBus.Error.UnknownProperty"));
        let set = |name: &str, v: Value| dispatch(&o, &call("/a/thing", Some(PROPERTIES), "Set", &[Value::str("org.example.Thing"), Value::str(name), Value::variant(v)]));
        assert_eq!(set("Name", Value::str("y")).kind, MessageType::MethodReturn);
        assert_eq!(error_name(&set("Name", Value::U32(1))), Some("org.freedesktop.DBus.Error.InvalidArgs"));
        assert_eq!(error_name(&set("Count", Value::U32(1))), Some("org.freedesktop.DBus.Error.PropertyReadOnly"));
        let all = dispatch(&o, &call("/a/thing", Some(PROPERTIES), "GetAll", &[Value::str("org.example.Thing")]));
        assert_eq!(
            all.values().unwrap(),
            vec![Value::Dict(
                sig::Sig::Str,
                sig::Sig::Variant,
                vec![(Value::str("Name"), Value::variant(Value::str("y"))), (Value::str("Count"), Value::variant(Value::U32(7)))]
            )]
        );
        let none = dispatch(&o, &call("/a/thing", Some(PROPERTIES), "GetAll", &[Value::str(PEER)]));
        assert_eq!(none.values().unwrap(), vec![Value::Dict(sig::Sig::Str, sig::Sig::Variant, vec![])]);
        assert_eq!(dispatch(&o, &call("/a/thing", Some(PEER), "Ping", &[])).kind, MessageType::MethodReturn);
    }

    #[test]
    fn the_peer_answers_at_every_path() {
        let o = One(parking_lot::Mutex::new(String::new()));
        for member in ["Ping", "GetMachineId"] {
            let malformed = call("/", Some(PEER), member, &[]).with_body("", vec![1]).unwrap();
            assert_eq!(error_name(&dispatch(&o, &malformed)), Some("org.freedesktop.DBus.Error.InvalidArgs"));
        }
        for path in ["/", "/a/thing", "/no/such/object/anywhere"] {
            for interface in [Some(PEER), None] {
                let pong = dispatch(&o, &call(path, interface, "Ping", &[]));
                assert_eq!((pong.kind, pong.signature.as_str(), pong.reply_serial), (MessageType::MethodReturn, "", Some(9)), "{path}: {pong:?}");
            }
            let id = dispatch(&o, &call(path, Some(PEER), "GetMachineId", &[]));
            match machine_id(&["/etc/machine-id", "/var/lib/dbus/machine-id"]) {
                Ok(expected) => assert_eq!(id.values().unwrap(), vec![Value::Str(expected)], "{path}"),
                Err(e) => assert_eq!(error_name(&id), Some(e.name.as_str()), "{path}"),
            }
            assert_eq!(error_name(&dispatch(&o, &call(path, Some(PEER), "Nope", &[]))), Some("org.freedesktop.DBus.Error.UnknownMethod"), "{path}");
            assert_eq!(error_name(&dispatch(&o, &call(path, Some(PEER), "Ping", &[Value::U32(1)]))), Some("org.freedesktop.DBus.Error.InvalidArgs"), "{path}");
        }
        assert_eq!(error_name(&dispatch(&o, &call("/", Some(PROPERTIES), "GetAll", &[Value::str(PEER)]))), Some("org.freedesktop.DBus.Error.UnknownObject"));
    }

    #[test]
    fn a_machine_without_an_id_says_so() {
        let dir = std::env::temp_dir().join(format!("lith-machine-id-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, text: &str| {
            let path = dir.join(name);
            std::fs::write(&path, text).unwrap();
            path.to_str().unwrap().to_owned()
        };
        let (empty, unborn, good) = (file("empty", ""), file("unborn", "uninitialized\n"), file("good", "0123456789abcdef0123456789abcdef\n"));
        assert!(machine_id(&["/no/such/file", &empty, &unborn]).is_err());
        assert_eq!(machine_id(&["/no/such/file", &empty, &good]).unwrap(), "0123456789abcdef0123456789abcdef");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn introspects_objects_and_inner_nodes() {
        let o = One(parking_lot::Mutex::new(String::new()));
        let x = introspect(&o, "/a/thing").unwrap();
        assert!(x.contains("<interface name=\"org.example.Thing\">"), "{x}");
        assert!(x.contains("<method name=\"Add\">\n      <arg type=\"i\" direction=\"in\"/>\n      <arg type=\"i\" direction=\"in\"/>\n      <arg type=\"i\" direction=\"out\"/>"), "{x}");
        assert!(x.contains("<property name=\"Name\" type=\"s\" access=\"readwrite\"/>"), "{x}");
        assert!(x.contains("<signal name=\"PropertiesChanged\">\n      <arg type=\"s\"/>\n      <arg type=\"a{sv}\"/>\n      <arg type=\"as\"/>"), "{x}");
        let inner = dispatch(&o, &call("/a", Some(INTROSPECTABLE), "Introspect", &[]));
        let Some(Value::Str(inner)) = inner.values().unwrap().pop() else { panic!() };
        assert!(inner.contains("<node name=\"thing\"/>") && !inner.contains("org.example.Thing"), "{inner}");
        assert_eq!(introspect(&o, "/zzz"), None);
    }

    #[test]
    fn signals_are_checked_against_the_declaration() {
        let s = signal("/a/thing", &THING, "Changed", &[Value::str("n")]).unwrap();
        assert_eq!((s.interface.as_deref(), s.member.as_deref(), s.signature.as_str()), (Some("org.example.Thing"), Some("Changed"), "s"));
        assert!(signal("/a/thing", &THING, "Changed", &[Value::U32(1)]).is_err());
        assert!(signal("/a/thing", &THING, "Gone", &[]).is_err());
    }
}
