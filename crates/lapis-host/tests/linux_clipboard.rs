//! The system clipboard on X11 against a real X server (Xvfb) with xclip as the independent counterparty: what the
//! backend writes is what `xclip -o` reads (text, STRING, html, url, the password-manager hint, a PNG big enough for INCR),
//! what xclip owns is what the backend reads (also through INCR), and `clear` leaves nothing to read. Needs `Xvfb` and
//! `xclip` on PATH: `cargo test -p lapis-host --test linux_clipboard -- --ignored`.
#![cfg(target_os = "linux")]
use lapis_host::clipboard::{self, Content, Kind};
use std::io::Write;
use std::process::{Command, Stdio};
use std::time::Duration;

#[path = "support/xvfb.rs"]
mod xvfb;

fn xclip(display: &str, args: &[&str]) -> Vec<u8> {
    let out = Command::new("xclip").env("DISPLAY", display).args(["-selection", "clipboard"]).args(args).output().expect("xclip");
    out.stdout
}

/// `xclip -i` forks into the background to own the selection: the data goes in through stdin, then it is the owner.
fn xclip_set(display: &str, target: &str, data: &[u8]) {
    let mut child = Command::new("xclip")
        .env("DISPLAY", display)
        .args(["-selection", "clipboard", "-t", target, "-i"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("xclip");
    child.stdin.take().unwrap().write_all(data).unwrap();
    child.wait().unwrap();
    std::thread::sleep(Duration::from_millis(200));
}

fn pattern(n: usize) -> Vec<u8> {
    (0..n).map(|i| (i * 31 % 251) as u8).collect()
}

#[test]
#[ignore = "NOT RUN: no Xvfb and xclip on the gate hosts"]
fn x11_clipboard_against_xclip() {
    let (_server, display) = xvfb::start();
    std::env::set_var("DISPLAY", &display);
    std::env::set_var("LITH_CLIPBOARD", "x11");
    std::env::remove_var("WAYLAND_DISPLAY");

    let cb = clipboard::system().expect("an X11 clipboard backend");
    assert_eq!(cb.name(), "x11");
    assert!(!cb.has(Kind::Text).unwrap(), "nobody owns the selection yet");
    assert_eq!(cb.read(Kind::Text).unwrap(), None);

    // backend → xclip
    cb.write(&Content {
        text: Some("héllo ☃ lith".into()),
        html: Some("<b>bold</b>".into()),
        url: Some("https://example.org/a b".into()),
        sensitive: true,
        ..Content::default()
    })
    .unwrap();
    assert_eq!(xclip(&display, &["-o", "-t", "UTF8_STRING"]), "héllo ☃ lith".as_bytes());
    assert_eq!(xclip(&display, &["-o", "-t", "text/plain;charset=utf-8"]), "héllo ☃ lith".as_bytes());
    assert_eq!(xclip(&display, &["-o", "-t", "STRING"]), b"h\xe9llo ? lith", "STRING is ISO 8859-1");
    assert_eq!(xclip(&display, &["-o", "-t", "text/html"]), b"<b>bold</b>");
    assert_eq!(xclip(&display, &["-o", "-t", "text/uri-list"]), b"https://example.org/a b\r\n");
    assert_eq!(xclip(&display, &["-o", "-t", "x-kde-passwordManagerHint"]), b"secret");
    let targets = String::from_utf8(xclip(&display, &["-o", "-t", "TARGETS"])).unwrap();
    assert!(targets.contains("UTF8_STRING") && targets.contains("text/html") && !targets.contains("image/png"), "{targets}");
    // and our own reads of what we own go through the server and come back the same
    assert_eq!(cb.read(Kind::Text).unwrap().as_deref(), Some("héllo ☃ lith".as_bytes()));
    assert_eq!(cb.read(Kind::Html).unwrap().as_deref(), Some(&b"<b>bold</b>"[..]));
    assert_eq!(cb.read(Kind::Url).unwrap().as_deref(), Some(&b"https://example.org/a b"[..]));
    assert!(cb.has(Kind::Url).unwrap() && !cb.has(Kind::Png).unwrap());

    // a PNG-sized payload goes through INCR in both directions
    let big = pattern(1 << 20);
    cb.write(&Content { png: Some(big.clone()), ..Content::default() }).unwrap();
    assert_eq!(xclip(&display, &["-o", "-t", "image/png"]), big, "INCR to xclip");
    assert!(!cb.has(Kind::Text).unwrap(), "a new write replaces the old formats");

    // xclip → backend
    xclip_set(&display, "UTF8_STRING", "from xclip ✓".as_bytes());
    assert_eq!(cb.read(Kind::Text).unwrap().as_deref(), Some("from xclip ✓".as_bytes()));
    assert!(!cb.has(Kind::Html).unwrap());
    assert_eq!(cb.read(Kind::Html).unwrap(), None);
    let huge = pattern(3 << 20);
    xclip_set(&display, "image/png", &huge);
    assert_eq!(cb.read(Kind::Png).unwrap().as_deref(), Some(&huge[..]), "INCR from xclip");

    // clear
    cb.write(&Content { text: Some("x".into()), ..Content::default() }).unwrap();
    cb.clear().unwrap();
    assert!(!cb.has(Kind::Text).unwrap());
    assert_eq!(cb.read(Kind::Text).unwrap(), None);
}
