//! Live session-bus probe. No collection access or stored secrets required.
#[cfg(target_os = "linux")]
fn main() {
    use lith_dbus_export::secret_service::{Handshake, ALGORITHM};
    use lith_dbus::{conn::Connection, Message, Sig, Value};
    let service = Some("org.freedesktop.secrets");
    let mut bus = Connection::session().unwrap();
    let (handshake, public) = Handshake::start().unwrap();
    let input = Value::Array(Sig::Byte, public.into_iter().map(Value::Byte).collect());
    let open = Message::method_call(service, "/org/freedesktop/secrets", Some("org.freedesktop.Secret.Service"), "OpenSession")
        .with_values(&[Value::Str(ALGORITHM.into()), Value::Variant(Box::new(input))]).unwrap();
    let values = bus.call(open).unwrap().values().unwrap();
    let [Value::Variant(reply), Value::Path(path)] = values.as_slice() else { panic!("expected vo") };
    assert_ne!(path, "/");
    let Value::Array(Sig::Byte, bytes) = reply.as_ref() else { panic!("expected ay") };
    let peer: Vec<_> = bytes.iter().map(|v| match v { Value::Byte(b) => *b, _ => unreachable!() }).collect();
    let session = handshake.finish(&peer).unwrap();
    let (iv, value) = session.encrypt(b"probe").unwrap();
    assert_eq!(&session.decrypt(&iv, &value).unwrap()[..], b"probe");
    bus.call(Message::method_call(service, path, Some("org.freedesktop.Secret.Session"), "Close")).unwrap();
}

#[cfg(not(target_os = "linux"))]
fn main() { panic!("requires Linux Secret Service"); }
