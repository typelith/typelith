//! Exported objects whose methods are answered later, from any thread: what `@typelith/bindgen-dbus` offers a TS
//! program that must *be* a D-Bus service (portal-less callbacks such as MPRIS players, a StatusNotifierItem and its
//! dbusmenu, a BlueZ agent, an `org.freedesktop.Secret.Prompt` listener).
//!
//! An [`Exporter`] owns the objects of one [`Client`]: `register` declares an interface at a path (a small text format,
//! [`parse_interface`]), after which `Introspectable`, `Peer` and `Properties` are answered right here from the declaration
//! and the property values the owner pushed with [`Exporter::set_property`] (which also emits `PropertiesChanged`), and a
//! call of a declared method becomes an [`Event::Call`] on the sink (the reader thread must not wait): the owner answers it
//! whenever it likes with [`Exporter::complete`]. A remote `Properties.Set` of a writable property is checked, stored,
//! announced with `PropertiesChanged` and handed to the sink as [`Event::Set`]. Signals go out with [`Exporter::emit`],
//! checked against the declaration. The process keeps one `'static` interface per distinct valid declaration text.
use crate::client::{Client, Responder};
use crate::server::{self, Interface, Method, MethodError, MethodResult, Objects, Property, Routed, Signal};
use crate::sig;
use crate::wire::Value;
use crate::{Error, Fd, Message, Result};
use std::collections::{BTreeSet, HashMap};
use parking_lot::Mutex;
use std::sync::{Arc, LazyLock};

/// What the owner of an [`Exporter`] is told.
#[derive(Debug)]
pub enum Event {
    /// A call of a declared method; answer it with [`Exporter::complete`] under `id`. The whole message is here (its
    /// body signature already equals the declared in-signature; `fds` are the descriptors that came with it), with the
    /// interface it was routed to also when the caller named none.
    Call { id: u64, call: Message },
    /// A remote `Properties.Set` that was accepted.
    Set { path: String, interface: String, name: String, value: Value, fds: Vec<Fd> },
    /// The connection ended: nothing here is reachable any more.
    Closed,
}

pub type Sink = Box<dyn Fn(Event) + Send + Sync>;

fn leak(s: &str) -> &'static str {
    Box::leak(s.to_owned().into_boxed_str())
}

/// An interface to export. A property says whether others may write it.
#[derive(Clone, Default, PartialEq, Eq, Hash)]
pub struct Declaration {
    pub name: String,
    /// Name, in-signature, out-signature
    pub methods: Vec<(String, String, String)>,
    pub properties: Vec<(String, String, bool)>,
    pub signals: Vec<(String, String)>,
}

impl Declaration {
    fn check(&self) -> Result<()> {
        if !crate::wire::valid_interface(&self.name) {
            return Err(Error::Invalid(format!("\"{}\" is not an interface name", self.name)));
        }
        let members = self.methods.iter().map(|m| &m.0).chain(self.properties.iter().map(|p| &p.0)).chain(self.signals.iter().map(|s| &s.0));
        for member in members {
            if !crate::wire::valid_member(member) {
                return Err(Error::Invalid(format!("\"{member}\" is not a member name")));
            }
        }
        for s in self.methods.iter().flat_map(|m| [&m.1, &m.2]).chain(self.signals.iter().map(|s| &s.1)) {
            sig::parse(s)?;
        }
        self.properties.iter().try_for_each(|p| sig::Sig::parse_single(&p.1).map(drop))
    }

    /// The `'static` form that the server works with: one for each distinct declaration, for the life of the process.
    fn interface(&self) -> Result<&'static Interface> {
        static INTERFACES: LazyLock<Mutex<HashMap<Declaration, &'static Interface>>> = LazyLock::new(Default::default);
        let mut interfaces = INTERFACES.lock();
        if let Some(&interface) = interfaces.get(self) {
            return Ok(interface);
        }
        self.check()?;
        let methods = self.methods.iter().map(|(n, i, o)| Method { name: leak(n), args: leak(i), out: leak(o) });
        let properties = self.properties.iter().map(|(n, s, write)| Property { name: leak(n), sig: leak(s), write: *write });
        let signals = self.signals.iter().map(|(n, s)| Signal { name: leak(n), sig: leak(s) });
        let interface: &'static Interface = Box::leak(Box::new(Interface {
            name: leak(&self.name),
            methods: Box::leak(methods.collect::<Box<[_]>>()),
            properties: Box::leak(properties.collect::<Box<[_]>>()),
            signals: Box::leak(signals.collect::<Box<[_]>>()),
        }));
        interfaces.insert(self.clone(), interface);
        Ok(interface)
    }
}

/// Parses one interface declaration, a line per member (blank lines and `#` comments are skipped):
/// ```text
/// interface org.mpris.MediaPlayer2.Player
/// method Seek x -          # name, in-signature, out-signature ("-" = none)
/// property Volume d rw     # name, type, "r" / "rw"
/// signal Seeked x          # name, signature ("-" = none)
/// ```
pub fn parse_interface(text: &str) -> Result<&'static Interface> {
    let signature = |s: &str| if s == "-" { String::new() } else { s.to_owned() };
    let mut d = Declaration::default();
    for line in text.lines().map(|l| l.split('#').next().unwrap_or("").trim()).filter(|l| !l.is_empty()) {
        let t: Vec<&str> = line.split_whitespace().collect();
        match t[..] {
            ["interface", n] if d.name.is_empty() => d.name = n.to_owned(),
            ["method", n, i, o] => d.methods.push((n.to_owned(), signature(i), signature(o))),
            ["property", n, s, access] if matches!(access, "r" | "rw") => d.properties.push((n.to_owned(), s.to_owned(), access == "rw")),
            ["signal", n, s] => d.signals.push((n.to_owned(), signature(s))),
            _ => return Err(Error::Invalid(format!("interface declaration: unknown or malformed line: \"{line}\""))),
        }
    }
    d.interface()
}

struct Pending {
    call: Message,
    interface: &'static Interface,
    method: &'static Method,
    responder: Responder,
}

struct Registration {
    id: u64,
    interface: &'static Interface,
}

#[derive(Default)]
struct State {
    objects: HashMap<String, Vec<Registration>>,
    last_registration: u64,
    props: HashMap<(String, String, String), (Value, Vec<Fd>)>,
    /// None: its object went away first, so it is answered already
    pending: HashMap<u64, Option<Pending>>,
    next: u32,
}

struct Registry {
    state: Mutex<State>,
    client: Client,
    calls: u64,
    sink: Sink,
}

impl Drop for Registry {
    /// Calls go to the exporter before this one again, or nowhere; the ones still waiting are answered by their responders.
    fn drop(&mut self) {
        self.client.remove_call_handler(self.calls);
    }
}

/// Held by the call handler, which the client drops when the connection ends.
struct Link(std::sync::Weak<Registry>);

impl Drop for Link {
    fn drop(&mut self) {
        if let Some(reg) = self.0.upgrade() {
            (reg.sink)(Event::Closed);
        }
    }
}

fn remap_value_fds(value: &mut Value, msg_fds: &[Fd], out_fds: &mut Vec<Fd>) -> std::result::Result<(), MethodError> {
    match value {
        Value::Fd(i) => {
            let fd = msg_fds.get(*i as usize).ok_or_else(|| MethodError::invalid_args(format!("fd index {i} out of range")))?;
            let new_idx = out_fds.len() as u32;
            out_fds.push(fd.clone());
            *i = new_idx;
        }
        Value::Array(_, items) | Value::Struct(items) => {
            for item in items {
                remap_value_fds(item, msg_fds, out_fds)?;
            }
        }
        Value::Dict(_, _, entries) => {
            for (k, v) in entries {
                remap_value_fds(k, msg_fds, out_fds)?;
                remap_value_fds(v, msg_fds, out_fds)?;
            }
        }
        Value::Variant(inner) => remap_value_fds(inner, msg_fds, out_fds)?,
        _ => {}
    }
    Ok(())
}

impl Objects for Registry {
    fn interfaces(&self, path: &str) -> Option<Vec<&'static Interface>> {
        self.state.lock().objects.get(path).map(|list| list.iter().map(|r| r.interface).collect())
    }
    fn children(&self, path: &str) -> Vec<String> {
        let prefix = if path == "/" { "/".to_owned() } else { format!("{path}/") };
        let s = self.state.lock();
        let names: BTreeSet<String> =
            s.objects.keys().filter_map(|p| p.strip_prefix(prefix.as_str())).filter_map(|rest| rest.split('/').next()).filter(|n| !n.is_empty()).map(str::to_owned).collect();
        names.into_iter().collect()
    }
    fn call(&self, _: &str, interface: &'static Interface, method: &'static Method, _: Vec<Value>, _: &Message) -> MethodResult {
        // unreachable through `route` (an exported method is handed to the sink); refuse rather than guess
        Err(MethodError::failed(format!("{}.{} is answered asynchronously", interface.name, method.name)))
    }
    fn get(&self, path: &str, interface: &'static Interface, property: &'static Property) -> std::result::Result<Value, MethodError> {
        self.state.lock()
            .props
            .get(&(path.to_owned(), interface.name.to_owned(), property.name.to_owned()))
            .map(|(v, _)| v.clone())
            .ok_or_else(|| MethodError::failed(format!("{}.{} has no value yet", interface.name, property.name)))
    }
    fn set(&self, path: &str, interface: &'static Interface, property: &'static Property, value: Value) -> std::result::Result<(), MethodError> {
        self.set_with_fds(path, interface, property, value, &[])
    }
    fn set_with_fds(&self, path: &str, interface: &'static Interface, property: &'static Property, mut value: Value, fds: &[Fd]) -> std::result::Result<(), MethodError> {
        let mut owned_fds = Vec::new();
        remap_value_fds(&mut value, fds, &mut owned_fds)?;
        self.state.lock().props.insert((path.to_owned(), interface.name.to_owned(), property.name.to_owned()), (value.clone(), owned_fds.clone()));
        self.changed(path, interface.name, property.name, &value, &owned_fds);
        (self.sink)(Event::Set { path: path.to_owned(), interface: interface.name.to_owned(), name: property.name.to_owned(), value, fds: owned_fds });
        Ok(())
    }
}

impl Registry {
    fn route(&self, call: &Message) -> (u64, Routed) {
        // A later registration can reuse the very same interface pointer.
        let last_registration = self.state.lock().last_registration;
        (last_registration, server::route(self, call))
    }
    fn answer(&self, mut m: Message, responder: Responder) {
        let (last_registration, routed) = self.route(&m);
        match routed {
            Routed::Reply(r) => _ = responder.reply(r),
            Routed::Call { interface, method, .. } => {
                if let Some(id) = self.pend(&m, last_registration, interface, method, responder) {
                    m.interface = Some(interface.name.to_owned());
                    (self.sink)(Event::Call { id, call: m });
                }
            }
        }
    }
    /// None: the object went away since the call was routed (one registered again is another), and `responder` says so.
    fn pend(&self, call: &Message, last_registration: u64, interface: &'static Interface, method: &'static Method, responder: Responder) -> Option<u64> {
        let mut s = self.state.lock();
        let there = call.path.as_ref().and_then(|p| s.objects.get(p))
            .is_some_and(|list| list.iter().any(|r| r.id <= last_registration && std::ptr::eq(r.interface, interface)));
        if !there {
            drop(s);
            drop(responder);
            return None;
        }
        let mut id = 0u64;
        for _ in 0..u32::MAX {
            s.next = s.next.wrapping_add(1).max(1);
            let candidate = u64::from(s.next);
            if !s.pending.contains_key(&candidate) {
                id = candidate;
                break;
            }
        }
        if id == 0 {
            drop(s);
            drop(responder);
            return None;
        }
        s.pending.insert(id, Some(Pending { call: call.clone(), interface, method, responder }));
        Some(id)
    }
    fn changed(&self, path: &str, interface: &str, name: &str, value: &Value, fds: &[Fd]) {
        let body = [Value::str(interface), Value::Dict(sig::Sig::Str, sig::Sig::Variant, vec![(Value::str(name), Value::variant(value.clone()))]), Value::Array(sig::Sig::Str, vec![])];
        if let Ok(m) = Message::signal(path, server::PROPERTIES, "PropertiesChanged").with_values(&body) {
            let _ = self.client.emit(if fds.is_empty() { m } else { m.with_fds(fds.to_vec()) });
        }
    }
}

/// The objects of one connection (see the module docs). Cheap to clone.
#[derive(Clone)]
pub struct Exporter {
    reg: Arc<Registry>,
}

impl Exporter {
    /// Takes over the method calls addressed to `client`: they are answered from the registered objects until the last
    /// clone is dropped.
    pub fn new(client: Client, sink: Sink) -> Exporter {
        let reg = Arc::new_cyclic(|weak| {
            let link = Link(weak.clone());
            let calls = client.add_call_handler(Arc::new(move |m, responder| {
                if let Some(reg) = link.0.upgrade() { reg.answer(m, responder); }
            }));
            Registry { state: Mutex::default(), client, calls, sink }
        });
        if reg.client.closed() {
            (reg.sink)(Event::Closed);
        }
        Exporter { reg }
    }

    /// Exports the interface that `declaration` describes ([`parse_interface`]) at `path`.
    pub fn register(&self, path: &str, declaration: &str) -> Result<&'static Interface> {
        self.add(path, parse_interface(declaration)?)
    }

    /// Exports an interface at `path`.
    pub fn declare(&self, path: &str, declaration: &Declaration) -> Result<&'static Interface> {
        self.add(path, declaration.interface()?)
    }

    /// An object may have several interfaces, each once.
    fn add(&self, path: &str, interface: &'static Interface) -> Result<&'static Interface> {
        if !crate::wire::valid_path(path) {
            return Err(Error::Invalid(format!("\"{path}\" is not an object path")));
        }
        let mut s = self.reg.state.lock();
        let id = s.last_registration + 1;
        let list = s.objects.entry(path.to_owned()).or_default();
        if list.iter().any(|r| r.interface.name == interface.name) {
            return Err(Error::Invalid(format!("{path} already exports {}", interface.name)));
        }
        list.push(Registration { id, interface });
        s.last_registration = id;
        Ok(interface)
    }

    /// Removes every interface of `path` (its property values are dropped, calls still waiting are answered `UnknownMethod`).
    pub fn unregister(&self, path: &str) {
        self.remove(path, |_| true);
    }

    /// Removes one interface of `path`, as [`Exporter::unregister`] does all.
    pub fn withdraw(&self, path: &str, interface: &str) {
        self.remove(path, |name| name == interface);
    }

    fn remove(&self, path: &str, gone: impl Fn(&str) -> bool) {
        let mut s = self.reg.state.lock();
        if let Some(list) = s.objects.get_mut(path) {
            list.retain(|r| !gone(r.interface.name));
            if list.is_empty() {
                s.objects.remove(path);
            }
        }
        s.props.retain(|(p, i, _), _| p != path || !gone(i));
        let of_it = |p: &mut Option<Pending>| p.take_if(|p| p.call.path.as_deref() == Some(path) && gone(p.interface.name));
        let unanswered: Vec<Pending> = s.pending.values_mut().filter_map(of_it).collect();
        drop(s);
        drop(unanswered);
    }

    fn find(&self, path: &str, interface: &str) -> Result<&'static Interface> {
        self.reg.state.lock()
            .objects
            .get(path)
            .and_then(|l| l.iter().map(|r| r.interface).find(|i| i.name == interface))
            .ok_or_else(|| Error::Invalid(format!("{path} does not export {interface}")))
    }

    /// Sets a declared property's value (its type must be the declared one) and emits `PropertiesChanged`.
    pub fn set_property(&self, path: &str, interface: &str, name: &str, value: Value) -> Result<()> {
        self.set_property_with_fds(path, interface, name, value, Vec::new())
    }

    /// Sets a declared property's value (carrying any descriptors referenced by `value`) and emits `PropertiesChanged`.
    pub fn set_property_with_fds(&self, path: &str, interface: &str, name: &str, value: Value, fds: Vec<Fd>) -> Result<()> {
        self.store(path, interface, name, value.clone(), fds.clone())?;
        self.reg.changed(path, interface, name, &value, &fds);
        Ok(())
    }

    /// Sets a declared property's value and tells nobody: for the value an object starts with.
    pub fn store(&self, path: &str, interface: &str, name: &str, value: Value, fds: Vec<Fd>) -> Result<()> {
        let i = self.find(path, interface)?;
        let p = i.property(name).ok_or_else(|| Error::Invalid(format!("{interface} declares no property {name}")))?;
        let got = sig::print(&[value.sig()]);
        if got != p.sig {
            return Err(Error::Invalid(format!("{interface}.{name} is {}, got {got}", p.sig)));
        }
        self.reg.state.lock().props.insert((path.to_owned(), interface.to_owned(), name.to_owned()), (value, fds));
        Ok(())
    }

    /// Emits a declared signal.
    pub fn emit(&self, path: &str, interface: &str, name: &str, values: &[Value], fds: Vec<Fd>) -> Result<()> {
        let i = self.find(path, interface)?;
        self.reg.client.emit(server::signal(path, i, name, values)?.with_fds(fds))
    }

    /// Answers the call `id` of an [`Event::Call`] (`fds` are what its `h` values index). An id that is unknown or
    /// answered already is an error; one whose object went away meanwhile is not.
    pub fn complete(&self, id: u64, result: MethodResult, fds: Vec<Fd>) -> Result<()> {
        let p = self.reg.state.lock().pending.remove(&id).ok_or_else(|| Error::Invalid(format!("no call {id} is waiting for an answer")))?;
        let Some(p) = p else { return Ok(()) };
        p.responder.reply(server::finish(&p.call, p.interface, p.method, result).with_fds(fds))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conn::FrameState;

    #[test]
    fn valid_interfaces_are_shared_by_declaration_text() {
        let text = "interface org.example.X\nmethod Wait - -";
        let first = parse_interface(text).unwrap();
        assert!(std::ptr::eq(first, parse_interface(text).unwrap()));
        assert!(!std::ptr::eq(first, parse_interface("interface org.example.X\nmethod Wait s -").unwrap()));
        for member in ["method Get-Item - -", "signal a\"b -", "property 1st s r"] {
            assert!(parse_interface(&format!("interface org.example.X\n{member}")).is_err(), "{member}");
        }
        let invalid = "interface org.example.X\nmethod Wait - -\nproperty Count ii r";
        for _ in 0..2 {
            assert!(parse_interface(invalid).is_err());
        }
    }

    #[test]
    fn a_call_whose_object_goes_away_while_it_is_routed_is_answered_at_once() {
        let (client, far) = crate::client::tests::pair();
        let ex = Exporter::new(client.clone(), Box::new(|e| if matches!(e, Event::Call { .. }) { panic!("{e:?}") }));
        for again in [false, true] {
            ex.register("/x", "interface org.example.X\nmethod Wait - -").unwrap();
            let mut call = Message::method_call(None, "/x", Some("org.example.X"), "Wait");
            call.serial = 7;
            let (last_registration, Routed::Call { interface, method, .. }) = ex.reg.route(&call) else { panic!("not routed") };
            ex.unregister("/x");
            if again {
                ex.register("/x", "interface org.example.X\nmethod Wait - -").unwrap();
            }
            assert_eq!(ex.reg.pend(&call, last_registration, interface, method, crate::client::tests::responder(&client, &call)), None);
            assert!(ex.reg.state.lock().pending.is_empty());
            let answer = FrameState::default().read(&far).unwrap();
            assert_eq!((answer.reply_serial, answer.error_name.as_deref()), (Some(7), Some("org.freedesktop.DBus.Error.UnknownMethod")));
        }
    }

    #[test]
    fn a_call_without_an_interface_arrives_with_the_one_it_was_routed_to() {
        let (client, mut far) = crate::client::tests::pair();
        let (tx, rx) = std::sync::mpsc::channel();
        let tx = Mutex::new(tx);
        let ex = Exporter::new(client, Box::new(move |e| _ = tx.lock().send(e)));
        ex.register("/x", "interface org.example.X\nmethod Read - i").unwrap();
        let mut call = Message::method_call(None, "/x", None, "Read");
        call.serial = 7;
        std::io::Write::write_all(&mut far, &call.encode().unwrap()).unwrap();
        let Event::Call { id, call } = rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap() else { panic!("no call") };
        assert_eq!(call.interface.as_deref(), Some("org.example.X"));
        ex.complete(id, Ok(vec![Value::I32(5)]), vec![]).unwrap();
        assert_eq!(FrameState::default().read(&far).unwrap().values().unwrap(), [Value::I32(5)]);
    }

    #[test]
    fn call_ids_wrap_within_nonzero_u32_without_colliding_with_pending_calls() {
        let (client, _far) = crate::client::tests::pair();
        let ex = Exporter::new(client.clone(), Box::new(|_| {}));
        let iface = ex.register("/x", "interface org.example.X\nmethod Wait - -").unwrap();
        let method = iface.method("Wait").unwrap();
        let mut call = Message::method_call(None, "/x", Some("org.example.X"), "Wait");
        call.serial = 1;
        {
            let mut s = ex.reg.state.lock();
            s.next = u32::MAX - 1;
        }
        let last_reg = ex.reg.state.lock().last_registration;
        let id1 = ex.reg.pend(&call, last_reg, iface, method, crate::client::tests::responder(&client, &call)).unwrap();
        assert_eq!(id1, u64::from(u32::MAX));
        // Pretend id 1 is already occupied by a long-running in-flight call.
        let id_wrap = {
            ex.reg.state.lock().pending.insert(1, None);
            ex.reg.pend(&call, last_reg, iface, method, crate::client::tests::responder(&client, &call)).unwrap()
        };
        assert_eq!(id_wrap, 2, "must wrap past 0 and skip occupied id 1");
        ex.complete(id1, Ok(vec![]), vec![]).unwrap();
        ex.complete(id_wrap, Ok(vec![]), vec![]).unwrap();
    }
}
