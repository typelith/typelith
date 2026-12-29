//! The desktop's light or dark setting and how its carets blink, from the desktop portal's Settings interface. One connection
//! serves every window of the process. Without a session bus or a portal the setting stays light and the blinking unknown.
use crate::session::WindowHostEndpoint;
use lith_dbus::client::Client;
use lith_dbus::conn::{BUS_NAME, BUS_PATH};
use lith_dbus::{Error, Message, Value};
use parking_lot::{Condvar, Mutex, MutexGuard};
use std::sync::{Arc, OnceLock, Weak};
use std::time::{Duration, Instant};

const PORTAL: &str = "org.freedesktop.portal.Desktop";
const PATH: &str = "/org/freedesktop/portal/desktop";
const SETTINGS: &str = "org.freedesktop.portal.Settings";
const KEY: [&str; 2] = ["org.freedesktop.appearance", "color-scheme"];
/// GNOME's, which other desktops keep in step for GTK programs.
const BLINK: [[&str; 2]; 2] = [["org.gnome.desktop.interface", "cursor-blink"], ["org.gnome.desktop.interface", "cursor-blink-time"]];
/// Counted from the question. After that windows open light and change once the answer is there: the portal may have to be
/// started first.
const FIRST_ANSWER: Duration = Duration::from_millis(100);

static DESKTOP: OnceLock<Arc<Scheme>> = OnceLock::new();

#[doc(hidden)]
pub struct Scheme {
    asked: Instant,
    state: Mutex<State>,
    answered: Condvar,
    /// One question about the caret at a time: the last one asked is the last one kept.
    blinking: Mutex<()>,
}
#[derive(Default)]
pub(super) struct State {
    pub(super) dark: bool,
    /// The setting is known, or there is nobody to ask.
    answered: bool,
    /// How often the portal has told a change by itself.
    changes: u64,
    /// Milliseconds the caret is on and off
    blink: Option<(f64, f64)>,
    windows: Vec<Weak<WindowHostEndpoint>>,
    client: Option<Client>,
}

/// Asks the desktop; does not wait. Only for a process that is about to open a window.
pub(super) fn ask() -> &'static Arc<Scheme> {
    DESKTOP.get_or_init(|| Scheme::watch(None))
}
pub(super) fn follow(session: &Arc<WindowHostEndpoint>) {
    let windows = &mut ask().state.lock().windows;
    windows.retain(|w| w.strong_count() > 0 && !std::ptr::eq(w.as_ptr(), &**session));
    windows.push(Arc::downgrade(session));
}
/// `None`: the desktop has not told. A field asks again whenever its caret changes.
pub(crate) fn blink_period() -> Option<(f64, f64)> {
    DESKTOP.get()?.blink_period()
}
/// Held while a window publishes its metrics: the setting changes on another thread, and neither may undo what the other wrote.
/// The first metrics wait for the answer, so that a window does not open light on a dark desktop.
pub(super) fn current() -> Option<MutexGuard<'static, State>> {
    DESKTOP.get().map(|s| s.known())
}

impl Scheme {
    /// Follows the setting on the bus at `address`, else on the session bus.
    pub fn watch(address: Option<String>) -> Arc<Scheme> {
        let scheme = Arc::new(Scheme { asked: Instant::now(), state: Mutex::default(), answered: Condvar::new(), blinking: Mutex::default() });
        let me = scheme.clone();
        let asked = address.map_or_else(lith_dbus::conn::session_address, Ok).is_ok_and(|address| {
            me.clone().aside(move |me| if me.connect(&address).is_err() { me.settle(None, 0); })
        });
        if !asked { me.settle(None, 0); }
        scheme
    }
    pub fn dark(&self) -> bool {
        self.known().dark
    }
    pub fn blink_period(&self) -> Option<(f64, f64)> {
        self.state.lock().blink
    }
    fn known(&self) -> MutexGuard<'_, State> {
        let mut state = self.state.lock();
        while !state.answered && !self.answered.wait_until(&mut state, self.asked + FIRST_ANSWER).timed_out() {}
        state
    }
    /// The thread that reads the connection must not wait for an answer on it.
    fn aside(self: Arc<Self>, f: impl FnOnce(&Arc<Self>) + Send + 'static) -> bool {
        std::thread::Builder::new().name("lith-scheme".into()).spawn(move || f(&self)).is_ok()
    }

    fn connect(self: &Arc<Self>, address: &str) -> lith_dbus::Result<()> {
        let client = Client::open(address)?;
        self.state.lock().client = Some(client.clone());
        let me = Arc::downgrade(self);
        client.set_signal_handler(Some(Box::new(move |m: Message| {
            let (Ok(values), Some(me)) = (m.values(), me.upgrade()) else { return };
            match (m.member.as_deref(), values.as_slice()) {
                (Some("SettingChanged"), [Value::Str(space), Value::Str(key), value]) if [space.as_str(), key] == KEY => {
                    let changes = { let mut s = me.state.lock(); s.changes += 1; s.changes };
                    me.settle(dark(value), changes);
                }
                (Some("SettingChanged"), [Value::Str(space), Value::Str(key), _]) if BLINK.contains(&[space.as_str(), key]) => {
                    me.aside(|me| me.read_blink());
                }
                // The portal was started, perhaps again: what changed meanwhile it did not tell.
                (Some("NameOwnerChanged"), [_, _, Value::Str(owner)]) if !owner.is_empty() => {
                    me.aside(|me| { let _ = me.read(); });
                }
                _ => {}
            }
        })));
        // Before the question: a change in between must not be missed.
        let changed = |space: &str| format!("type='signal',sender='{PORTAL}',path='{PATH}',interface='{SETTINGS}',member='SettingChanged',arg0='{space}'");
        for rule in [
            changed(KEY[0]),
            changed(BLINK[0][0]),
            format!("type='signal',sender='{BUS_NAME}',path='{BUS_PATH}',interface='{BUS_NAME}',member='NameOwnerChanged',arg0='{PORTAL}'"),
        ] {
            client.call(Message::method_call(Some(BUS_NAME), BUS_PATH, Some(BUS_NAME), "AddMatch").with_values(&[Value::Str(rule)])?).wait()?;
        }
        self.read()
    }
    fn read(&self) -> lith_dbus::Result<()> {
        let changes = self.state.lock().changes;
        let value = self.ask(KEY)?;
        self.settle(value.as_ref().and_then(dark), changes);
        // Windows do not wait for this one.
        self.read_blink();
        Ok(())
    }
    fn read_blink(&self) {
        let _one = self.blinking.lock();
        let [on, period] = BLINK.map(|key| self.ask(key).ok().flatten());
        self.state.lock().blink = blink(on.as_ref(), period.as_ref());
    }
    fn ask(&self, key: [&str; 2]) -> lith_dbus::Result<Option<Value>> {
        let Some(client) = self.state.lock().client.clone() else { return Ok(None) };
        let read = |member| {
            let m = Message::method_call(Some(PORTAL), PATH, Some(SETTINGS), member).with_values(&key.map(Value::str))?;
            client.call(m).wait()
        };
        let reply = match read("ReadOne") {
            // a portal from before 2023
            Err(Error::Remote { name, .. }) if name == "org.freedesktop.DBus.Error.UnknownMethod" => read("Read"),
            reply => reply,
        }?;
        Ok(reply.values()?.into_iter().next())
    }

    /// `dark`: `None` if nobody knows. `changes`: those told before the question; one told since is newer than the answer.
    fn settle(&self, dark: Option<bool>, changes: u64) {
        let mut state = self.state.lock();
        let dark = dark.filter(|_| state.changes == changes).unwrap_or(state.dark);
        let mut windows = Vec::new();
        if std::mem::replace(&mut state.dark, dark) != dark {
            windows.extend(state.windows.iter().filter_map(Weak::upgrade));
            windows.iter().for_each(|w| crate::metrics::publish_dark(w, dark));
        }
        state.answered = true;
        drop(state);
        self.answered.notify_all();
        windows.iter().for_each(|w| w.wake());
    }
}

/// `Read` wraps the value twice.
fn plain(mut value: &Value) -> &Value {
    while let Value::Variant(inner) = value { value = inner; }
    value
}
/// GTK's shares of the whole period: two thirds on, one third off.
fn blink(on: Option<&Value>, period: Option<&Value>) -> Option<(f64, f64)> {
    match (on.map(plain), period.map(plain)) {
        (Some(Value::Bool(false)), _) => Some((500., 0.)),
        (_, Some(&Value::I32(ms))) if ms > 0 => Some((ms as f64 * 2. / 3., ms as f64 / 3.)),
        _ => None,
    }
}
/// 1 is dark; 0 (no preference), 2 (light) and what is not known yet are light.
fn dark(value: &Value) -> Option<bool> {
    match plain(value) {
        Value::U32(n) => Some(*n == 1),
        _ => None,
    }
}
