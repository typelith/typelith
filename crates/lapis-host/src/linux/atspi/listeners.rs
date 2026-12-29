//! Only the events someone listens to: the registry (`org.a11y.atspi.Registry`) knows which event
//! types ATs registered (`GetRegisteredEvents`, then `EventListenerRegistered` / `EventListenerDeregistered`), as
//! libatspi's `class:major:minor` strings (`object:state-changed:focused`, `object:text-changed`, `focus:`,
//! `object:`); an empty part matches anything. Until the list is known (no registry, an old one) every event goes out.
//! `Cache.AddAccessible` / `RemoveAccessible` are not event types: they go out while anyone listens at all.
use super::tree::Event;
use lith_dbus::Value;
use parking_lot::Mutex;

/// The registered listeners: `None` while unknown.
#[derive(Default)]
pub struct Listeners(Mutex<Option<Vec<(String, String)>>>);

/// `StateChanged` / `state-changed` → `state-changed` (libatspi accepts both spellings).
fn dashed(s: &str) -> String {
    let mut out = String::new();
    for (i, c) in s.chars().enumerate() {
        if c.is_ascii_uppercase() {
            if i > 0 && !out.ends_with('-') {
                out.push('-');
            }
            out.push(c.to_ascii_lowercase());
        } else {
            out.push(c);
        }
    }
    out
}

/// An event's `(class, major, minor)`.
pub fn event_type(e: &Event) -> (String, String, String) {
    let class = e.interface.name.rsplit('.').next().unwrap_or_default();
    (dashed(class), dashed(e.member), e.kind.clone())
}

/// Whether listener pattern `pattern` covers an event of type `t`.
pub fn covers(pattern: &str, t: &(String, String, String)) -> bool {
    let mut parts = pattern.splitn(3, ':').map(dashed);
    let ok = |p: Option<String>, v: &str| p.is_none_or(|p| p.is_empty() || p == v);
    ok(parts.next(), &t.0) && ok(parts.next(), &t.1) && ok(parts.next(), &t.2)
}


impl Listeners {
    /// The answer of `GetRegisteredEvents` (`a(ss)`: bus name, event type).
    pub fn reset(&self, reply: &[Value]) {
        let list = match reply.first() {
            Some(Value::Array(_, items)) => items
                .iter()
                .filter_map(|v| match v {
                    Value::Struct(f) => match f.as_slice() {
                        [Value::Str(bus), Value::Str(event), ..] => Some((bus.clone(), event.clone())),
                        _ => None,
                    },
                    _ => None,
                })
                .collect(),
            _ => return,
        };
        *self.0.lock() = Some(list);
    }
    /// `EventListenerRegistered` / `EventListenerDeregistered` (`ss`, newer registries add an `as`).
    pub fn signal(&self, member: &str, body: &[Value]) {
        let [Value::Str(bus), Value::Str(event), ..] = body else { return };
        let mut l = self.0.lock();
        let Some(list) = l.as_mut() else { return };
        match member {
            "EventListenerRegistered" => list.push((bus.clone(), event.clone())),
            "EventListenerDeregistered" => {
                if let Some(i) = list.iter().position(|(b, e)| b == bus && e == event) {
                    list.remove(i);
                }
            }
            _ => {}
        }
    }
    /// Unknown again (left the bus).
    pub fn forget(&self) {
        *self.0.lock() = None;
    }
    /// Whether anyone listens to `e`.
    pub fn wanted(&self, e: &Event) -> bool {
        match &*self.0.lock() {
            None => true,
            // `Cache` signals keep an AT's object cache current whatever it listens to: at-spi2-atk sends them once
            // any listener is registered (`events_initialized`), so do we
            Some(list) if e.is_cache() => !list.is_empty(),
            Some(list) => {
                let t = event_type(e);
                list.iter().any(|(_, p)| covers(p, &t))
            }
        }
    }
}
