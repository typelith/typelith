//! Unix file descriptor passing (`h`, `SCM_RIGHTS`, `NEGOTIATE_UNIX_FD`) against real services.
//! * `descriptors_between_two_connections` needs `dbus-daemon` on PATH: a private bus, a method call
//!   carrying the write end of a pipe, a reply carrying the read end of another, both through the real daemon.
//! * `the_trash_portal_takes_an_fd` (`#[ignore]`d) needs `xdg-desktop-portal` on PATH as well: the real portal frontend
//!   receives an `O_PATH` descriptor of a file in `Trash.TrashFile(h)` and trashes it (the file is gone afterwards).
#![cfg(target_os = "linux")]
use lith_dbus::client::Client;
use lith_dbus::conn::Connection;
use lith_dbus::wire::Value;
use lith_dbus::{Error, Fd, Message};
use std::io::{Read, Write};
use std::os::fd::OwnedFd;
use std::os::unix::fs::OpenOptionsExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

mod support;
use support::start_bus;

fn pipe() -> (std::io::PipeReader, std::io::PipeWriter) {
    std::io::pipe().unwrap()
}

#[test]
fn descriptors_between_two_connections() {
    let (bus, _) = start_bus("pipes");

    // the service: Fill(h) writes into the descriptor it was sent and answers with the read end of a pipe it filled
    let service = Client::open(&bus.addr).unwrap();
    let service_name = service.unique_name().to_owned();
    service.set_method_handler(Some(Box::new(|call: &Message| {
        if call.member.as_deref() != Some("Fill") || call.fds.len() != 1 || call.unix_fds != Some(1) {
            return Message::error(call, "org.example.Bad", "expected Fill(h) with one fd");
        }
        let mut sink = std::fs::File::from(call.fds[0].try_clone().unwrap());
        sink.write_all(b"written by the service").unwrap();
        let (r, mut w) = pipe();
        w.write_all(b"reply payload").unwrap();
        drop(w);
        Message::method_return(call).with_values(&[Value::Fd(0)]).unwrap().with_fds(vec![Fd::new(OwnedFd::from(r))])
    })));

    // a plain connection calls it (the daemon agreed to descriptors during SASL)
    let mut me = Connection::open(&bus.addr).unwrap();
    me.set_timeout(Some(Duration::from_secs(10))).unwrap();
    assert!(me.unix_fd, "the daemon must agree to unix fds");
    let (mut r, w) = pipe();
    let call = Message::method_call(Some(&service_name), "/o", Some("org.example.Fds"), "Fill")
        .with_values(&[Value::Fd(0)])
        .unwrap()
        .with_fds(vec![Fd::new(OwnedFd::from(w))]);
    let reply = me.call(call).unwrap();
    assert_eq!(reply.unix_fds, Some(1));
    assert_eq!(reply.signature, "h");
    assert_eq!(reply.values().unwrap(), vec![Value::Fd(0)]);
    let mut got = String::new();
    std::fs::File::from(reply.fds[0].try_clone().unwrap()).read_to_string(&mut got).unwrap();
    assert_eq!(got, "reply payload");
    // the write end went to the service and was closed there: the read end sees its bytes then end of stream
    let mut written = String::new();
    r.read_to_string(&mut written).unwrap();
    assert_eq!(written, "written by the service");

    // an h value that indexes no attached descriptor never leaves
    let lost = Message::method_call(Some(&service_name), "/o", Some("org.example.Fds"), "Fill").with_values(&[Value::Fd(0)]).unwrap();
    assert!(matches!(me.call(lost), Err(Error::Invalid(_) | Error::Wire(_))));

    // the threaded client sends them too, and a call whose reply is an error still works afterwards
    let me2 = Client::open(&bus.addr).unwrap();
    let (mut r2, w2) = pipe();
    let reply = me2
        .call(Message::method_call(Some(&service_name), "/o", Some("org.example.Fds"), "Fill").with_values(&[Value::Fd(0)]).unwrap().with_fds(vec![Fd::new(OwnedFd::from(w2))]))
        .wait()
        .unwrap();
    assert_eq!(reply.fds.len(), 1);
    let mut w = String::new();
    r2.read_to_string(&mut w).unwrap();
    assert_eq!(w, "written by the service");
    let bad = me2.call(Message::method_call(Some(&service_name), "/o", Some("org.example.Fds"), "Nope")).wait();
    assert!(matches!(bad, Err(Error::Remote { ref name, .. }) if name == "org.example.Bad"));
}

#[test]
fn variant_referencing_absent_descriptor_is_refused() {
    let mut signal = Message::signal("/o", "a.b", "Changed").with_values(&[Value::variant(Value::Fd(0))]).unwrap();
    signal.serial = 1;
    assert!(signal.encode().is_err(), "variant references an absent descriptor");
}

#[test]
#[ignore = "NOT RUN: no xdg-desktop-portal on the gate hosts (it must be on PATH; run with --include-ignored)"]
fn the_trash_portal_takes_an_fd() {
    let (bus, _) = start_bus("portal");
    let runtime = bus.dir.join("run");
    let data = bus.dir.join("data");
    std::fs::create_dir_all(&runtime).unwrap();
    std::fs::create_dir_all(&data).unwrap();
    // the real portal frontend on the private bus; its own state goes under the test directory
    let mut portal = Command::new("xdg-desktop-portal")
        .env("DBUS_SESSION_BUS_ADDRESS", &bus.addr)
        .env("XDG_RUNTIME_DIR", &runtime)
        .env("XDG_DATA_HOME", &data)
        .env("XDG_CURRENT_DESKTOP", "lith-test")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let result = std::panic::catch_unwind(|| {
        let mut c = Connection::open(&bus.addr).unwrap();
        c.set_timeout(Some(Duration::from_secs(30))).unwrap();
        // wait for the portal to own its name
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let owned = c
                .call(Message::method_call(Some("org.freedesktop.DBus"), "/org/freedesktop/DBus", Some("org.freedesktop.DBus"), "NameHasOwner").with_values(&[Value::str("org.freedesktop.portal.Desktop")]).unwrap())
                .unwrap()
                .values()
                .unwrap();
            if owned == vec![Value::Bool(true)] {
                break;
            }
            assert!(Instant::now() < deadline, "the portal never took org.freedesktop.portal.Desktop");
            std::thread::sleep(Duration::from_millis(100));
        }
        let file = bus.dir.join("doomed.txt");
        std::fs::write(&file, b"trash me").unwrap();
        // an O_PATH descriptor, as the portal's Trash interface requires (0o10000000 = O_PATH)
        let fd = std::fs::OpenOptions::new().read(true).custom_flags(0o10000000).open(&file).unwrap();
        let call = Message::method_call(Some("org.freedesktop.portal.Desktop"), "/org/freedesktop/portal/desktop", Some("org.freedesktop.portal.Trash"), "TrashFile")
            .with_values(&[Value::Fd(0)])
            .unwrap()
            .with_fds(vec![Fd::new(OwnedFd::from(fd))]);
        let reply = c.call(call).unwrap();
        assert_eq!(reply.values().unwrap(), vec![Value::U32(1)], "TrashFile: 1 = trashed");
        assert!(!file.exists(), "the portal moved the file it was handed by descriptor to the trash");
        // the same call without the descriptor is the portal's own InvalidArgs-style refusal, not a hang
        let none = Message::method_call(Some("org.freedesktop.portal.Desktop"), "/org/freedesktop/portal/desktop", Some("org.freedesktop.portal.Trash"), "TrashFile").with_values(&[Value::U32(0)]).unwrap();
        assert!(c.call(none).is_err());
    });
    let _ = portal.kill();
    let _ = portal.wait();
    if let Err(e) = result {
        std::panic::resume_unwind(e);
    }
}
