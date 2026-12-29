//! Private X11 display for the Linux integration tests.
use rustix::event::{poll, PollFd, PollFlags, Timespec};
use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};

pub struct Xvfb(Child);
impl Drop for Xvfb {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

pub fn start() -> (Xvfb, String) {
    std::env::remove_var("AT_SPI_BUS_ADDRESS");
    std::env::set_var("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent/lith-no-user-session");
    // An automatic -displayfd choice can replace a desktop socket across network namespaces.
    // Only our own child's readiness pipe can confirm that it won the bind.
    for offset in 0..5 {
        let n = 10_000 + (std::process::id() + offset) % 40_000;
        if std::fs::exists(format!("/tmp/.X11-unix/X{n}")).unwrap() || std::fs::exists(format!("/tmp/.X{n}-lock")).unwrap() {
            continue;
        }
        let display = format!(":{n}");
        let mut server = Xvfb(Command::new("setpriv")
            .args(["--pdeathsig", "TERM", "--", "Xvfb", &display, "-displayfd", "1"])
            .args(["-screen", "0", "320x240x24", "-nolisten", "tcp", "-noreset"])
            .stdout(Stdio::piped())
            .spawn()
            .expect("setpriv and Xvfb are required by this test"));
        let pipe = server.0.stdout.take().unwrap();
        let timeout = Timespec { tv_sec: 10, tv_nsec: 0 };
        if poll(&mut [PollFd::new(&pipe, PollFlags::IN)], Some(&timeout)).unwrap() == 0 {
            panic!("Xvfb {display} did not start");
        }
        let mut ready = String::new();
        BufReader::new(pipe).read_line(&mut ready).unwrap();
        if ready == format!("{n}\n") && server.0.try_wait().unwrap().is_none() {
            return (server, display);
        }
    }
    panic!("Xvfb could not start on a private display");
}
