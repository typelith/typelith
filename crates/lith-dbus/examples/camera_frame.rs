//! Invoked by packages/camera/test/linux.test.mjs inside its private bus, portal and PipeWire graph.
#[cfg(not(target_os = "linux"))]
fn main() {
    panic!("requires Linux");
}

#[cfg(target_os = "linux")]
fn main() {
    use lith_dbus::{Message, conn::Connection};
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    let mut child = Command::new("timeout")
        .args(["20", &std::env::var("LITH_CAMERA_PROGRAM").unwrap()])
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    assert_eq!(lines.next().unwrap().unwrap(), "granted");
    let name = lines.next().unwrap().unwrap();
    let mut bus = Connection::open(&std::env::var("DBUS_SESSION_BUS_ADDRESS").unwrap()).unwrap();
    let call =
        |member| Message::method_call(Some(&name), "/camera", Some("org.lapis.TestCamera"), member);
    let reply = bus.call(call("Remote")).unwrap();
    assert_eq!(reply.signature, "h");
    assert_eq!(reply.fds.len(), 1);
    let remote = reply.fds[0].try_clone().unwrap();
    // FD 3 is a duplicate of the negotiated remote. A bogus default prevents fallback to a local socket.
    let frame = Command::new("timeout").args(["12", "sh", "-c",
        "exec gst-launch-1.0 -v pipewiresrc fd=3 target-object=lith-camera num-buffers=1 ! video/x-raw,format=RGB,width=320,height=240,framerate=25/1 ! fakesink silent=false 3<&0"])
        .env("PIPEWIRE_REMOTE", "no-default-remote")
        .stdin(Stdio::from(remote)).output().unwrap();
    let log = String::from_utf8_lossy(&frame.stdout);
    println!("{log}{}", String::from_utf8_lossy(&frame.stderr));
    let _ = bus.call(call("Done"));
    assert!(child.wait().unwrap().success());
    assert!(frame.status.success());
    assert!(log.contains("video/x-raw") && log.contains("width=") && log.contains("height="));
    assert!(log.contains("chain") && log.contains("230400 bytes") && log.contains("EOS"));
}
