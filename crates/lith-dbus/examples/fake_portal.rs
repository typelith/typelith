//! A fake `org.freedesktop.portal.Desktop` for the D-Bus Transport end-to-end test (packages/bindgen-dbus/test/e2e.test.mjs):
//! `FileChooser.OpenFile` answers with the request object path the portal spec derives from the caller's unique name and
//! the `handle_token` option, then emits `org.freedesktop.portal.Request.Response` on that path (response 0, `uris` =
//! the URI given as the first argument). Prints `ready` once it owns the name. Usage: `fake_portal <bus address> <uri>`.
#[cfg(unix)]
fn main() {
    use lith_dbus::conn::Connection;
    use lith_dbus::sig::Sig;
    use lith_dbus::wire::Value;
    use lith_dbus::{Message, MessageType};
    use std::io::Write;

    let mut args = std::env::args().skip(1);
    let (address, uri) = (args.next().expect("bus address"), args.next().expect("uri"));
    let mut bus = Connection::open(&address).expect("connect");
    assert_eq!(bus.request_name("org.freedesktop.portal.Desktop", 0x4).expect("RequestName"), 1, "the name is taken");
    println!("ready");
    std::io::stdout().flush().unwrap();
    loop {
        let m = match bus.next_message() {
            Ok(m) => m,
            Err(_) => return, // the bus went away
        };
        if m.kind != MessageType::MethodCall {
            continue;
        }
        let iface = m.interface.as_deref().unwrap_or("");
        let member = m.member.as_deref().unwrap_or("");
        if iface != "org.freedesktop.portal.FileChooser" || member != "OpenFile" || m.signature != "ssa{sv}" {
            bus.send(Message::error(&m, "org.freedesktop.DBus.Error.UnknownMethod", &format!("fake portal: no {iface}.{member}"))).unwrap();
            continue;
        }
        let values = m.values().expect("OpenFile's arguments");
        let token = match values.get(2) {
            Some(Value::Dict(_, _, entries)) => entries.iter().find_map(|(k, v)| match (k, v) {
                (Value::Str(k), Value::Variant(v)) if k == "handle_token" => match v.as_ref() {
                    Value::Str(t) => Some(t.clone()),
                    _ => None,
                },
                _ => None,
            }),
            _ => None,
        };
        let sender = m.sender.clone().unwrap_or_default();
        let token = token.unwrap_or_else(|| format!("t{}", m.serial));
        let path = format!("/org/freedesktop/portal/desktop/request/{}/{token}", sender.trim_start_matches(':').replace('.', "_"));
        bus.send(Message::method_return(&m).with_values(&[Value::Path(path.clone())]).unwrap()).unwrap();
        let title = match values.get(1) {
            Some(Value::Str(t)) => t.clone(),
            _ => String::new(),
        };
        let results = Value::Dict(Sig::Str, Sig::Variant, vec![
            (Value::str("uris"), Value::variant(Value::Array(Sig::Str, vec![Value::Str(uri.clone())]))),
            (Value::str("title"), Value::variant(Value::Str(title))),
        ]);
        bus.send(Message::signal(&path, "org.freedesktop.portal.Request", "Response").with_values(&[Value::U32(0), results]).unwrap()).unwrap();
    }
}

#[cfg(not(unix))]
fn main() {}
