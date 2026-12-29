//! The client side of SASL `EXTERNAL` (spec "Authentication Protocol"): a NUL byte, `AUTH EXTERNAL <hex(uid)>`, `OK
//! <guid>`, `BEGIN`. With no uid to offer (`None`) it sends `AUTH EXTERNAL` alone and answers the server's `DATA`
//! challenge with an empty `DATA` (the server then uses the socket's credentials). Lines are read a byte at a time so
//! nothing past `OK` is consumed: the first message follows `BEGIN` on the same stream.
use crate::{Error, Result};
use std::io::{Read, Write};

const MAX_LINE: usize = 16 * 1024;

/// `uid` as the hex of its decimal digits (`1000` → `31303030`).
pub fn hex_uid(uid: u32) -> String {
    uid.to_string().bytes().map(|b| format!("{b:02x}")).collect()
}

fn read_line(s: &mut impl Read) -> Result<String> {
    let mut line = Vec::new();
    let mut b = [0u8; 1];
    loop {
        if s.read(&mut b)? == 0 {
            return Err(Error::Auth("the server closed the connection".into()));
        }
        line.push(b[0]);
        if line.ends_with(b"\r\n") {
            line.truncate(line.len() - 2);
            return String::from_utf8(line).map_err(|_| Error::Auth("a non-UTF-8 line".into()));
        }
        if line.len() > MAX_LINE {
            return Err(Error::Auth("an overlong line".into()));
        }
    }
}

/// Authenticates as `uid`; returns the server's guid.
pub fn external(s: &mut (impl Read + Write), uid: Option<u32>) -> Result<String> {
    external_negotiate(s, uid, false).map(|(guid, _)| guid)
}

/// [`external`], and with `fds` also asks to pass unix file descriptors (`NEGOTIATE_UNIX_FD`, answered `AGREE_UNIX_FD`
/// or `ERROR` by a server that cannot): returns the guid and whether they were agreed.
pub fn external_negotiate(s: &mut (impl Read + Write), uid: Option<u32>, fds: bool) -> Result<(String, bool)> {
    match uid {
        Some(u) => s.write_all(format!("\0AUTH EXTERNAL {}\r\n", hex_uid(u)).as_bytes())?,
        None => s.write_all(b"\0AUTH EXTERNAL\r\n")?,
    }
    let mut answered = false;
    loop {
        let line = read_line(s)?;
        let (cmd, rest) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        match cmd {
            "OK" => {
                let guid = rest.trim();
                if guid.len() != 32 || !guid.bytes().all(|c| c.is_ascii_hexdigit()) {
                    return Err(Error::Auth(format!("a malformed guid \"{guid}\"")));
                }
                let mut agreed = false;
                if fds {
                    s.write_all(b"NEGOTIATE_UNIX_FD\r\n")?;
                    let answer = read_line(s)?;
                    match answer.split_once(' ').map_or(answer.as_str(), |(c, _)| c) {
                        "AGREE_UNIX_FD" => agreed = true,
                        "ERROR" => {}
                        _ => {
                            s.write_all(b"CANCEL\r\n")?;
                            return Err(Error::Auth(format!("unexpected \"{answer}\" to NEGOTIATE_UNIX_FD")));
                        }
                    }
                }
                s.write_all(b"BEGIN\r\n")?;
                return Ok((guid.to_owned(), agreed));
            }
            "DATA" if !answered => {
                answered = true;
                s.write_all(b"DATA\r\n")?;
            }
            "REJECTED" => return Err(Error::Auth(format!("EXTERNAL rejected (the server offers: {rest})"))),
            "ERROR" => return Err(Error::Auth(format!("the server reports an error: {rest}"))),
            _ => {
                s.write_all(b"CANCEL\r\n")?;
                return Err(Error::Auth(format!("unexpected \"{line}\"")));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    /// A scripted server: what it answers, and everything the client wrote.
    struct Script {
        input: Cursor<Vec<u8>>,
        output: Vec<u8>,
    }
    impl Read for Script {
        fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
            self.input.read(b)
        }
    }
    impl Write for Script {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            self.output.extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    fn script(server: &str) -> Script {
        Script { input: Cursor::new(server.as_bytes().to_vec()), output: Vec::new() }
    }
    const GUID: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn external_with_a_uid() {
        assert_eq!(hex_uid(1000), "31303030");
        assert_eq!(hex_uid(0), "30");
        let mut s = script(&format!("OK {GUID}\r\nleftover"));
        assert_eq!(external(&mut s, Some(1000)).unwrap(), GUID);
        assert_eq!(s.output, b"\0AUTH EXTERNAL 31303030\r\nBEGIN\r\n");
        // the bytes after OK's line are not consumed
        let mut rest = String::new();
        s.input.read_to_string(&mut rest).unwrap();
        assert_eq!(rest, "leftover");
    }

    #[test]
    fn negotiating_unix_fds() {
        let mut s = script(&format!("OK {GUID}\r\nAGREE_UNIX_FD\r\n"));
        assert_eq!(external_negotiate(&mut s, Some(1000), true).unwrap(), (GUID.to_owned(), true));
        assert_eq!(s.output, b"\0AUTH EXTERNAL 31303030\r\nNEGOTIATE_UNIX_FD\r\nBEGIN\r\n");
        let mut s = script(&format!("OK {GUID}\r\nERROR \"no fds\"\r\n"));
        assert_eq!(external_negotiate(&mut s, Some(1000), true).unwrap(), (GUID.to_owned(), false));
        assert!(external_negotiate(&mut script(&format!("OK {GUID}\r\nWAT\r\n")), Some(1000), true).is_err());
    }

    #[test]
    fn external_answering_the_data_challenge() {
        let mut s = script(&format!("DATA\r\nOK {GUID}\r\n"));
        assert_eq!(external(&mut s, None).unwrap(), GUID);
        assert_eq!(s.output, b"\0AUTH EXTERNAL\r\nDATA\r\nBEGIN\r\n");
    }

    #[test]
    fn rejections_and_garbage() {
        assert!(matches!(external(&mut script("REJECTED DBUS_COOKIE_SHA1\r\n"), Some(1)), Err(Error::Auth(m)) if m.contains("DBUS_COOKIE_SHA1")));
        assert!(external(&mut script("OK nothex\r\n"), Some(1)).is_err());
        assert!(external(&mut script("WAT\r\n"), Some(1)).is_err());
        assert!(external(&mut script("OK 0123"), Some(1)).is_err());
        assert!(external(&mut script("DATA\r\nDATA\r\n"), None).is_err());
    }
}
