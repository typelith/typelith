//! Secret Service session negotiation against a real provider: `gnome-keyring-daemon` (on PATH) on a private `dbus-daemon`, with its own keyring directory
//! (nothing of the user's keyring is touched). `#[ignore]`d (needs both binaries): run with
//! `cargo test -p lith-dbus --test secret -- --include-ignored`.
//!
//! Both algorithms: open a session, store a secret through `CreateItem` (sealed for the session), read it back through
//! `GetSecret` and open it; the DH run also shows the service stored what *we* sent (a second session of the other
//! algorithm reads the same bytes), and that a Secret of another session or a tampered one is refused.
#![cfg(target_os = "linux")]
use lith_dbus::client::Client;
use lith_dbus_export::secret::{SecretSession, DH, PLAIN};
use lith_dbus::wire::Value;
use lith_dbus::{Error, Message};
use std::future::Future;
use std::path::Path;
use std::pin::pin;
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::task::{Context, Poll, Wake};
use std::time::{Duration, Instant};

#[path = "../../lith-dbus/tests/support/mod.rs"]
mod support;
use support::{start_bus_in, Bus};

const NAME: &str = "org.freedesktop.secrets";
const ITEM: &str = "org.freedesktop.Secret.Item";

struct Rig {
    /// Held for its Drop.
    _bus: Bus,
    keyrings: Vec<Child>,
    address: String,
}
impl Drop for Rig {
    fn drop(&mut self) {
        for k in &mut self.keyrings {
            let _ = k.kill();
            let _ = k.wait();
        }
    }
}

fn start() -> Rig {
    let keyring = "gnome-keyring-daemon";
    // under /tmp: the keyring's own sockets live below it
    let (bus, _) = start_bus_in(Path::new("/tmp"), "gk");
    let dir = bus.dir.clone();
    for d in ["run", "data", "home"] {
        std::fs::create_dir_all(dir.join(d)).unwrap();
    }
    let address = bus.addr.clone();
    let mut rig = Rig { _bus: bus, keyrings: Vec::new(), address: address.clone() };
    let spawn = |args: &[&str]| {
        Command::new(keyring)
            .args(args)
            .env("DBUS_SESSION_BUS_ADDRESS", &address)
            .env("XDG_RUNTIME_DIR", dir.join("run"))
            .env("XDG_DATA_HOME", dir.join("data"))
            .env("HOME", dir.join("home"))
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap_or_else(|e| panic!("NOT RUN: cannot start {keyring}: {e}"))
    };
    // what D-Bus activation of org.freedesktop.secrets runs
    rig.keyrings.push(spawn(&["--start", "--foreground", "--components=secrets"]));
    let probe = Client::open(&address).unwrap();
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let owned = probe
            .call(Message::method_call(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "NameHasOwner").with_values(&[Value::str(NAME)]).unwrap())
            .wait()
            .unwrap()
            .values()
            .unwrap();
        if owned == vec![Value::Bool(true)] {
            break;
        }
        assert!(Instant::now() < deadline, "gnome-keyring never took {NAME}");
        std::thread::sleep(Duration::from_millis(100));
    }
    probe.close();
    rig
}

/// Runs a future on this thread; the connection's reader wakes it.
fn wait<T>(future: impl Future<Output = T>) -> T {
    struct Unpark(std::thread::Thread);
    impl Wake for Unpark {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }
    let waker = Arc::new(Unpark(std::thread::current())).into();
    let mut future = pin!(future);
    loop {
        if let Poll::Ready(value) = future.as_mut().poll(&mut Context::from_waker(&waker)) {
            return value;
        }
        std::thread::park();
    }
}

fn call(c: &Client, path: &str, iface: &str, member: &str, args: &[Value]) -> lith_dbus::Result<Vec<Value>> {
    c.call(Message::method_call(Some(NAME), path, Some(iface), member).with_values(args)?).wait()?.values()
}

#[test]
#[ignore = "NOT RUN: no gnome-keyring-daemon on the gate hosts (run with --include-ignored)"]
fn both_algorithms_against_gnome_keyring() {
    let rig = start();
    let c = Client::open(&rig.address).unwrap();

    let dh = wait(SecretSession::open(&c, NAME, DH)).unwrap();
    let plain = wait(SecretSession::open(&c, NAME, PLAIN)).unwrap();
    assert_eq!((dh.algorithm(), plain.algorithm()), (DH, PLAIN));
    assert_ne!(dh.path(), plain.path());
    assert!(dh.path().starts_with("/org/freedesktop/secrets/session/"), "{}", dh.path());
    assert!(matches!(wait(SecretSession::open(&c, NAME, "rot13")), Err(Error::Unsupported(_))));

    // store through the DH session (sealed: the service decrypts with the key only the two of us hold)
    let secret = b"hunter2 \x00 binary \xff secret";
    let props = |label: &str| {
        Value::Dict(
            lith_dbus::sig::Sig::Str,
            lith_dbus::sig::Sig::Variant,
            vec![
                (Value::str("org.freedesktop.Secret.Item.Label"), Value::variant(Value::str(label))),
                (
                    Value::str("org.freedesktop.Secret.Item.Attributes"),
                    Value::variant(Value::Dict(lith_dbus::sig::Sig::Str, lith_dbus::sig::Sig::Str, vec![(Value::str("lith-test"), Value::str("infral1"))])),
                ),
            ],
        )
    };
    // gnome-keyring's in-memory "session" collection: always there, unlocked, never written to disk (the login keyring would
    // need a password prompt to create)
    let default = "/org/freedesktop/secrets/collection/session";
    let made = call(&c, default, "org.freedesktop.Secret.Collection", "CreateItem", &[props("lith dh"), dh.seal(secret, "application/octet-stream").unwrap(), Value::Bool(true)]).unwrap();
    let [Value::Path(item), Value::Path(prompt)] = made.as_slice() else { panic!("{made:?}") };
    assert_eq!(prompt, "/", "no prompt: the keyring was unlocked at start");
    assert!(item.starts_with("/org/freedesktop/secrets/collection/"), "{item}");

    // read it back through each session: the service re-encrypts for the session it is asked with
    let back_dh = call(&c, item, ITEM, "GetSecret", &[Value::Path(dh.path().to_owned())]).unwrap();
    assert_eq!(&dh.open_secret(&back_dh[0]).unwrap()[..], secret);
    let back_plain = call(&c, item, ITEM, "GetSecret", &[Value::Path(plain.path().to_owned())]).unwrap();
    let Value::Struct(f) = &back_plain[0] else { panic!() };
    assert!(matches!(&f[1], Value::Array(_, p) if p.is_empty()), "plain has no parameters");
    assert_eq!(&plain.open_secret(&back_plain[0]).unwrap()[..], secret);
    // what the DH session returned is not the plaintext on the wire
    let Value::Struct(g) = &back_dh[0] else { panic!() };
    assert!(matches!(&g[2], Value::Array(_, d) if d.len() >= 16 && d.len() % 16 == 0 && d.iter().map(|v| if let Value::Byte(b) = v { *b } else { 0 }).collect::<Vec<_>>() != secret));

    // store through the plain session as well
    let made2 = call(&c, default, "org.freedesktop.Secret.Collection", "CreateItem", &[props("lith plain"), plain.seal(b"second", "text/plain").unwrap(), Value::Bool(false)]).unwrap();
    let [Value::Path(item2), _] = made2.as_slice() else { panic!() };
    let back = call(&c, item2, ITEM, "GetSecret", &[Value::Path(dh.path().to_owned())]).unwrap();
    assert_eq!(&dh.open_secret(&back[0]).unwrap()[..], b"second");

    // a Secret of the other session, a flipped ciphertext bit and a short IV are all refused
    assert!(dh.open_secret(&back_plain[0]).is_err(), "belongs to the plain session");
    let Value::Struct(mut tampered) = back_dh[0].clone() else { panic!() };
    if let Value::Array(_, d) = &mut tampered[2] {
        if let Value::Byte(b) = &mut d[0] {
            *b ^= 1;
        }
    }
    let t = dh.open_secret(&Value::Struct(tampered));
    assert!(t.is_err() || &t.unwrap()[..] != secret, "a flipped bit never decrypts to the secret");
    assert!(dh.decrypt(&[0; 8], &[0; 16]).is_err());

    // clean up and close the sessions
    call(&c, item, ITEM, "Delete", &[]).unwrap();
    call(&c, item2, ITEM, "Delete", &[]).unwrap();
    dh.close(&c, NAME);
    plain.close(&c, NAME);
}
