//! A private session bus for one test, of lith-dbus and of lapis-host.
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{Duration, Instant};

pub struct Bus {
    child: Child,
    pub dir: PathBuf,
    pub addr: String,
}
impl Drop for Bus {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// The bus, listening in a directory of its own under the temporary one, and the abstract address it listens on too.
#[allow(dead_code)]
pub fn start_bus(tag: &str) -> (Bus, String) {
    start_bus_in(&std::env::temp_dir(), tag)
}

/// `start_bus` with the directory under `base`: a socket's path has to be short.
pub fn start_bus_in(base: &Path, tag: &str) -> (Bus, String) {
    let daemon = "dbus-daemon";
    // the tests of a program run in parallel in one process
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let name = format!("lith-dbus-test-{tag}-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed));
    let dir = base.join(&name);
    std::fs::create_dir_all(&dir).unwrap();
    let sock = dir.join("bus");
    let config = format!(
        r#"<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig><type>session</type><listen>unix:path={}</listen><listen>unix:abstract={name}</listen><auth>EXTERNAL</auth>
<policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>"#,
        sock.display()
    );
    let conf = dir.join("bus.conf");
    std::fs::write(&conf, config).unwrap();
    let child = Command::new(&daemon).arg("--nofork").arg(format!("--config-file={}", conf.display())).spawn().unwrap_or_else(|e| panic!("NOT RUN: cannot start {daemon}: {e}"));
    let bus = Bus { child, dir, addr: format!("unix:path={}", sock.display()) };
    // the socket's file is there a moment before the daemon listens on it
    let deadline = Instant::now() + Duration::from_secs(20);
    while UnixStream::connect(&sock).is_err() {
        assert!(Instant::now() < deadline, "dbus-daemon does not listen on {}", sock.display());
        std::thread::sleep(Duration::from_millis(20));
    }
    (bus, format!("unix:abstract={name}"))
}
