//! The Wayland clipboard (ext-data-control-v1) against a real compositor with wl-clipboard as the independent counterparty.
//! The compositor is `sway` (wlroots, `WLR_BACKENDS=headless`; it speaks
//! ext-data-control-v1); a compositor that does not (cage 0.3.1, Weston) makes the backend `None`, and then the test reports NOT RUN (it
//! fails only when the backend is there and wrong). Needs `sway` and `wl-copy` / `wl-paste` on PATH: `cargo test -p lapis-host --test linux_clipboard_wayland -- --ignored --nocapture`.
#![cfg(target_os = "linux")]
use lapis_host::clipboard::{self, Content, Kind};
use std::io::Write;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

struct Compositor(Child, std::path::PathBuf);
impl Drop for Compositor {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
        let _ = std::fs::remove_dir_all(&self.1);
    }
}

fn wl(dir: &std::path::Path, display: &str, tool: &str, args: &[&str], input: Option<&[u8]>) -> Vec<u8> {
    let mut child = Command::new(tool)
        .env("XDG_RUNTIME_DIR", dir)
        .env("WAYLAND_DISPLAY", display)
        .args(args)
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap_or_else(|e| panic!("{tool}: {e}"));
    if let Some(data) = input {
        child.stdin.take().unwrap().write_all(data).unwrap();
    }
    child.wait_with_output().unwrap().stdout
}

#[test]
#[ignore = "NOT RUN: no sway and wl-clipboard on the gate hosts"]
fn wayland_clipboard_against_wl_clipboard() {
    let dir = std::path::PathBuf::from(format!("/tmp/lith-cb-wl-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o700)).unwrap();
    let config = dir.join("sway.conf");
    std::fs::write(&config, "").unwrap();
    let _compositor = Compositor(
        Command::new("sway")
            .env("XDG_RUNTIME_DIR", &dir)
            .env("WLR_BACKENDS", "headless")
            .env("WLR_LIBINPUT_NO_DEVICES", "1")
            .env("WLR_RENDERER", "pixman")
            .args(["-c", config.to_str().unwrap()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("a wlroots compositor (sway) is required by this test"),
        dir.clone(),
    );
    let deadline = Instant::now() + Duration::from_secs(10);
    // the compositor picks the first free wayland-N (sway may be 0 or 1)
    let display = loop {
        let found = std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned())
            .find(|n| n.starts_with("wayland-") && !n.ends_with(".lock"));
        if let Some(n) = found {
            break n;
        }
        assert!(Instant::now() < deadline, "the compositor did not create its socket");
        std::thread::sleep(Duration::from_millis(50));
    };
    std::env::set_var("XDG_RUNTIME_DIR", &dir);
    std::env::set_var("WAYLAND_DISPLAY", &display);
    std::env::set_var("LITH_CLIPBOARD", "wayland");
    // The sway of this test offers ext-data-control-v1, so no backend is a failure.
    let cb = clipboard::system().expect("the Wayland clipboard");
    assert_eq!(cb.name(), "wayland");
    assert!(!cb.has(Kind::Text).unwrap());
    cb.write(&Content { text: Some("héllo ☃ wl".into()), html: Some("<i>x</i>".into()), sensitive: true, ..Content::default() }).unwrap();
    assert_eq!(wl(&dir, &display, "wl-paste", &["--no-newline", "--type", "text/plain;charset=utf-8"], None), "héllo ☃ wl".as_bytes());
    assert_eq!(wl(&dir, &display, "wl-paste", &["--no-newline", "--type", "text/html"], None), b"<i>x</i>");
    assert_eq!(wl(&dir, &display, "wl-paste", &["--no-newline", "--type", "x-kde-passwordManagerHint"], None), b"secret");
    wl(&dir, &display, "wl-copy", &["--type", "text/plain;charset=utf-8"], Some("from wl-copy".as_bytes()));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(cb.read(Kind::Text).unwrap().as_deref(), Some(&b"from wl-copy"[..]));
    // a payload far over a pipe's buffer, both ways
    let big: Vec<u8> = (0..3 << 20).map(|i| (i * 31 % 251) as u8).collect();
    cb.write(&Content { png: Some(big.clone()), ..Content::default() }).unwrap();
    assert_eq!(wl(&dir, &display, "wl-paste", &["--no-newline", "--type", "image/png"], None), big);
    wl(&dir, &display, "wl-copy", &["--type", "image/png"], Some(&big));
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(cb.read(Kind::Png).unwrap().as_deref(), Some(&big[..]));
    // LX-16: the compositor cancels the source of the first copy while the second one is already offered
    for i in 0..20 {
        for text in [format!("first {i}"), format!("second {i}")] {
            cb.write(&Content { text: Some(text), ..Content::default() }).unwrap();
        }
        let pasted = wl(&dir, &display, "wl-paste", &["--no-newline", "--type", "text/plain;charset=utf-8"], None);
        assert_eq!(String::from_utf8_lossy(&pasted), format!("second {i}"));
    }
    cb.clear().unwrap();
    assert!(!cb.has(Kind::Text).unwrap());
}
