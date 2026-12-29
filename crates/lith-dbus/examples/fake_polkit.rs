//! A stand-in `org.freedesktop.PolicyKit1` authority for the capability tests that run a real system daemon (fprintd,
//! iio-sensor-proxy) on a private system bus: it owns the name and answers `Authority.CheckAuthorization` with "authorized"
//! for every subject and action (and empty properties), so the daemon's own polkit gate lets the test client through. It is
//! the authorization gate only, not a service under test. Prints `ready` once it owns the name. Usage: `fake_polkit <bus address>`.
#[cfg(unix)]
fn main() {
    use lith_dbus::conn::Connection;
    use lith_dbus::sig::Sig;
    use lith_dbus::wire::Value;
    use lith_dbus::{Message, MessageType};
    use std::io::Write;

    let address = std::env::args().nth(1).expect("bus address");
    let mut bus = Connection::open(&address).expect("connect");
    assert_eq!(bus.request_name("org.freedesktop.PolicyKit1", 0x4).expect("RequestName"), 1, "the name is taken");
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
        let reply = match (iface, member) {
            ("org.freedesktop.PolicyKit1.Authority", "CheckAuthorization") => {
                // (bba{ss}): is_authorized, is_challenge, details
                Message::method_return(&m).with_values(&[Value::Struct(vec![Value::Bool(true), Value::Bool(false), Value::Dict(Sig::Str, Sig::Str, vec![])])]).unwrap()
            }
            ("org.freedesktop.DBus.Properties", "GetAll") => Message::method_return(&m).with_values(&[Value::Dict(Sig::Str, Sig::Variant, vec![])]).unwrap(),
            ("org.freedesktop.DBus.Peer", "Ping") => Message::method_return(&m),
            _ => Message::error(&m, "org.freedesktop.DBus.Error.UnknownMethod", &format!("fake polkit: no {iface}.{member}")),
        };
        bus.send(reply).unwrap();
    }
}

#[cfg(not(unix))]
fn main() {}
