//! The Linux accessibility adapter — AT-SPI2 over the built-in D-Bus core (`lith-dbus`), not
//! `accesskit_unix` (which brings zbus and an async runtime). The macOS adapter's contract holds: queries are
//! answered on the connection's reader thread from the AccessKit mirror ([`tree::Exported`]), never waiting for the
//! UI thread or calling TS; actions only enter the Lapis host's queue.
//!
//! Registration follows libatspi: `AT_SPI_BUS_ADDRESS`, else the session bus's `org.a11y.Bus` — when its
//! `org.a11y.Status.IsEnabled` is true, `GetAddress`, connect, export the objects and
//! `org.a11y.atspi.Socket.Embed` the application root at the registry; `IsEnabled` turning on later (an AT
//! starting) connects then, turning off disconnects. `LITH_ATSPI=0` keeps the adapter off.
#![forbid(unsafe_code)]

pub mod bounds;
pub mod interfaces;
pub mod listeners;
pub mod selection;
pub mod text;
pub mod tree;
#[cfg(test)]
mod tests;

use accesskit::{ActionRequest, TreeUpdate};
use lith_dbus::client::Client;
use lith_dbus::conn::MatchRule;
use lith_dbus::server::serve;
use lith_dbus::{Error, Message, Value};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Weak};
use parking_lot::{Condvar, Mutex};
use std::time::{Duration, Instant};
pub use tree::{Event, Exported, Model, Target, ROOT_PATH};

pub const A11Y_BUS: &str = "org.a11y.Bus";
pub const A11Y_BUS_PATH: &str = "/org/a11y/bus";
pub const REGISTRY: &str = "org.a11y.atspi.Registry";
pub const SOCKET: &str = "org.a11y.atspi.Socket";

/// How the adapter finds the accessibility bus.
#[derive(Clone, Debug, Default)]
pub struct Config {
    /// The accessibility bus address itself (`AT_SPI_BUS_ADDRESS`).
    pub bus: Option<String>,
    /// The session bus whose `org.a11y.Bus` gives the address (default: `DBUS_SESSION_BUS_ADDRESS`).
    pub session: Option<String>,
}

impl Config {
    pub fn from_env() -> Option<Config> {
        if std::env::var_os("LITH_ATSPI").is_some_and(|v| v == "0") {
            return None;
        }
        Some(Config { bus: std::env::var("AT_SPI_BUS_ADDRESS").ok().filter(|a| !a.is_empty()), session: None })
    }
}


/// What the adapter tells its owner (the Lapis host glue in `crate::a11y`).
pub trait Owner: Send + Sync {
    /// The bus is up and the application embedded: the UI should send a full tree.
    fn activate(&self);
    /// An AT asked for an action.
    fn action(&self, request: ActionRequest);
}

pub struct Adapter {
    me: Weak<Adapter>,
    exported: Arc<Exported>,
    /// Which events ATs listen to (from the registry)
    listeners: Arc<listeners::Listeners>,
    bus: Mutex<Option<Client>>,
    status: Mutex<Option<Client>>,
    /// Held while joining: the first look at `IsEnabled` and its signal can both say yes. A second connection would write
    /// its name and its handlers over those of the first, even when it then gives up.
    joining: Mutex<()>,
    owner: Arc<dyn Owner>,
    /// Bumped by every connect / disconnect so a slow connect that lost the race drops its connection.
    generation: AtomicU64,
    closed: AtomicBool,
    /// Notified (with the mirror's lock) whenever an update reached the mirror: `connect` waits for the first tree
    tree_ready: Condvar,
}

/// Held by the bus's signal handler, which goes with the connection: a bus that comes back is joined again.
struct Link(Weak<Adapter>);

impl Drop for Link {
    fn drop(&mut self) {
        if let Some(a) = self.0.upgrade() {
            a.left();
        }
    }
}

fn properties_get(dest: &str, path: &str, iface: &str, prop: &str) -> lith_dbus::Result<Message> {
    Message::method_call(Some(dest), path, Some("org.freedesktop.DBus.Properties"), "Get").with_values(&[Value::str(iface), Value::str(prop)])
}

impl Adapter {
    /// Starts the adapter: finds and joins the accessibility bus on a background thread (connecting never blocks
    /// the caller). Without any bus the adapter stays inert.
    pub fn start(config: Config, owner: Arc<dyn Owner>) -> Arc<Adapter> {
        let actions_owner = owner.clone();
        let adapter = Arc::new_cyclic(|me| Adapter {
            me: me.clone(),
            exported: Arc::new(Exported::new(Box::new(move |req| actions_owner.action(req)))),
            listeners: Arc::default(),
            bus: Mutex::new(None),
            status: Mutex::new(None),
            joining: Mutex::new(()),
            owner,
            generation: AtomicU64::new(0),
            closed: AtomicBool::new(false),
            tree_ready: Condvar::new(),
        });
        let weak = Arc::downgrade(&adapter);
        let _ = std::thread::Builder::new().name("lith-atspi".into()).spawn(move || {
            let result = match config.bus {
                Some(address) => weak.upgrade().map_or(Ok(()), |a| a.connect(&address, 0)),
                None => Adapter::watch(&weak, config.session),
            };
            if let Err(e) = result {
                if std::env::var_os("LITH_ATSPI_DEBUG").is_some() {
                    eprintln!("lith: atspi: {e}");
                }
            }
        });
        adapter
    }

    /// The session bus side: read `IsEnabled`, connect when it is (or becomes) true.
    fn watch(weak: &Weak<Adapter>, session: Option<String>) -> lith_dbus::Result<()> {
        let address = match session {
            Some(a) => a,
            None => lith_dbus::conn::session_address()?,
        };
        let status = Client::open(&address)?;
        let rule = MatchRule { sender: None, interface: Some("org.freedesktop.DBus.Properties".into()), member: Some("PropertiesChanged".into()), path: Some(A11Y_BUS_PATH.into()) };
        let w = weak.clone();
        let addr = address.clone();
        status.set_signal_handler(Some(Box::new(move |m: Message| {
            let Ok(values) = m.values() else { return };
            let [Value::Str(iface), Value::Dict(_, _, changed), ..] = values.as_slice() else { return };
            if iface != "org.a11y.Status" {
                return;
            }
            let enabled = changed.iter().find_map(|(k, v)| match (k, v) {
                (Value::Str(k), Value::Variant(v)) if k == "IsEnabled" => match **v {
                    Value::Bool(b) => Some(b),
                    _ => None,
                },
                _ => None,
            });
            let (Some(enabled), Some(a)) = (enabled, w.upgrade()) else { return };
            if enabled {
                // on the reader thread of `status`: never wait on it here
                let addr = addr.clone();
                let _ = std::thread::Builder::new().name("lith-atspi".into()).spawn(move || {
                    let _ = a.enable(&addr);
                });
            } else {
                a.disconnect();
            }
        })));
        status.add_match(&rule)?.wait()?;
        let Some(a) = weak.upgrade() else {
            status.close();
            return Ok(());
        };
        *a.status.lock() = Some(status.clone());
        let enabled = status.call(properties_get(A11Y_BUS, A11Y_BUS_PATH, "org.a11y.Status", "IsEnabled")?).wait();
        if matches!(enabled.as_ref().map(|m| m.values()), Ok(Ok(v)) if v.first() == Some(&Value::variant(Value::Bool(true)))) {
            a.enable(&address)?;
        }
        enabled.map(|_| ())
    }

    /// `org.a11y.Bus.GetAddress` on the session bus, then connect.
    fn enable(&self, session: &str) -> lith_dbus::Result<()> {
        let _joining = self.joining.lock();
        if self.bus.lock().is_some() || self.closed.load(Ordering::Acquire) {
            return Ok(());
        }
        let generation = self.generation.load(Ordering::Acquire);
        let client = self.status.lock().clone();
        let client = match client {
            Some(c) => c,
            None => Client::open(session)?,
        };
        let reply = client.call(Message::method_call(Some(A11Y_BUS), A11Y_BUS_PATH, Some(A11Y_BUS), "GetAddress")).wait()?;
        let Some(address) = reply.first_string() else { return Err(Error::Wire("GetAddress did not answer a string".into())) };
        self.connect(&address, generation)
    }

    /// Joins the accessibility bus at `address`: export, ask the owner for a full tree and give it a bounded moment to
    /// reach the mirror, then `Embed` (the AT that learns about the application finds the tree).
    pub fn connect(&self, address: &str, generation: u64) -> lith_dbus::Result<()> {
        let client = Client::open(address)?;
        self.exported.model.lock().bus_name = client.unique_name().to_owned();
        serve(&client, self.exported.clone());
        // only the events someone listens to: the registry's list, kept current by its signals
        let l = self.listeners.clone();
        let link = Link(self.me.clone());
        client.set_signal_handler(Some(Box::new(move |m: Message| {
            let _ = &link;
            if m.interface.as_deref() == Some(interfaces::REGISTRY_IFACE) {
                if let (Some(member), Ok(body)) = (m.member.as_deref(), m.values()) {
                    l.signal(member, &body);
                }
            }
        })));
        let rule = MatchRule { sender: None, interface: Some(interfaces::REGISTRY_IFACE.into()), member: None, path: Some(interfaces::REGISTRY_PATH.into()) };
        if client.add_match(&rule).and_then(|r| r.wait()).is_ok() {
            let ask = Message::method_call(Some(REGISTRY), interfaces::REGISTRY_PATH, Some(interfaces::REGISTRY_IFACE), "GetRegisteredEvents");
            if let Ok(Ok(events)) = client.call(ask).wait().map(|r| r.values()) {
                self.listeners.reset(&events);
            }
        }
        // this background thread waits, nobody else: the UI (T1) picks the activation up on its next frame
        self.owner.activate();
        self.wait_for_tree(crate::a11y::FIRST_TREE_WAIT);
        {
            // the bus is known before `Embed`, so a tree later than the wait still raises its events
            let mut bus = self.bus.lock();
            if self.closed.load(Ordering::Acquire) || self.generation.load(Ordering::Acquire) != generation || bus.is_some() {
                client.close();
                return Ok(());
            }
            *bus = Some(client.clone());
        }
        self.left();
        let plug = Value::Struct(vec![Value::Str(client.unique_name().to_owned()), Value::Path(ROOT_PATH.into())]);
        let embed = Message::method_call(Some(REGISTRY), ROOT_PATH, Some(SOCKET), "Embed").with_values(&[plug])?;
        let parent = client.call(embed).wait().and_then(|r| r.values());
        if let Ok([Value::Struct(s)]) = parent.as_deref() {
            if let [Value::Str(bus), Value::Path(path)] = s.as_slice() {
                self.exported.model.lock().parent = (bus.clone(), path.clone());
            }
        }
        parent.map(|_| ())
    }

    /// Waits at most `bound` for the mirror to hold a tree; true when it does.
    pub fn wait_for_tree(&self, bound: Duration) -> bool {
        let deadline = Instant::now() + bound;
        let mut m = self.exported.lock();
        while m.tree.is_none() {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() || self.closed.load(Ordering::Acquire) {
                return false;
            }
            self.tree_ready.wait_for(&mut m, left);
        }
        true
    }

    /// Leaves the accessibility bus (the mirror is kept: a later connect announces it again).
    pub fn disconnect(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        self.listeners.forget();
        // the last clone's drop drops the handlers, which come back here for the lock
        let client = self.bus.lock().take();
        if let Some(c) = client {
            c.close();
        }
    }

    /// Forgets a connection that ended by itself.
    fn left(&self) {
        let gone = self.bus.lock().take_if(|c| c.closed());
        if gone.is_some() {
            self.listeners.forget();
        }
    }

    /// Connected to the accessibility bus and embedded.
    pub fn connected(&self) -> bool {
        self.bus.lock().is_some()
    }

    /// The objects the connection answers from (tests read the mirror through it).
    pub fn exported(&self) -> &Arc<Exported> {
        &self.exported
    }

    fn emit(&self, events: Vec<Event>) {
        if events.is_empty() {
            return;
        }
        let Some(client) = self.bus.lock().clone() else { return };
        for e in events {
            if !self.listeners.wanted(&e) {
                continue;
            }
            if let Ok(m) = e.message() {
                let _ = client.emit(m);
            }
        }
    }

    /// Applies one update to the mirror and emits the events it raises (any thread; the lock is not held while
    /// sending).
    pub fn apply(&self, update: TreeUpdate, host_focused: bool) {
        let events = {
            let mut m = self.exported.lock();
            let mut events = m.set_host_focused(host_focused);
            events.extend(m.apply(update));
            events
        };
        self.tree_ready.notify_all();
        self.emit(events);
    }

    pub(crate) fn popup(&self, popup: Option<tree::PopupTree>) {
        let events = self.exported.lock().popup(popup);
        self.emit(events);
    }

    /// An announcement (`Event.Object.Announcement` on the window, AT-SPI 2.46+): detail1 is the politeness
    /// (1 polite, 2 assertive).
    pub fn announce(&self, text: &str, assertive: bool) {
        let target = {
            let m = self.exported.lock();
            match &m.tree {
                Some(t) => Target::Node(t.state().root().locate().0),
                None => return,
            }
        };
        self.emit(vec![Event {
            target,
            interface: &interfaces::EVENT_OBJECT,
            member: "Announcement",
            kind: String::new(),
            detail1: if assertive { 2 } else { 1 },
            detail2: 0,
            data: Value::str(text),
        }]);
    }

    /// The window content's screen origin in pixels (X11 knows it; Wayland never tells).
    pub fn set_origin(&self, x: f64, y: f64) {
        self.exported.lock().origin = (x, y);
    }

    /// A node's `Component.GetExtents` box `[x, y, w, h]` in `coord` space (what an AT reads; tests check it).
    pub fn extents_of(&self, node: u64, coord: u32) -> Option<[i32; 4]> {
        self.exported.lock().extents_of(accesskit::NodeId(node), coord)
    }

    pub fn close(&self) {
        self.closed.store(true, Ordering::Release);
        self.tree_ready.notify_all();
        self.disconnect();
        if let Some(s) = self.status.lock().take() {
            s.close();
        }
    }
}

impl Drop for Adapter {
    fn drop(&mut self) {
        self.close();
    }
}
