//! The formats of the clipboard kinds on both display protocols (MIME names; X11 uses the same names as target atoms).
use crate::clipboard::{Content, Kind};

pub(super) const UTF8: &str = "text/plain;charset=utf-8";
pub(super) const UTF8_ATOM: &str = "UTF8_STRING";
pub(super) const PLAIN: &str = "text/plain";
pub(super) const STRING: &str = "STRING";
pub(super) const HTML: &str = "text/html";
pub(super) const PNG: &str = "image/png";
pub(super) const URI_LIST: &str = "text/uri-list";
/// KDE's (and KeePassXC's, GNOME's clipboard managers') convention for a secret selection: the target's value is "secret".
pub(super) const SECRET_HINT: &str = "x-kde-passwordManagerHint";

/// The names to try, best first, for `kind`.
pub(super) fn names(kind: Kind) -> &'static [&'static str] {
    match kind {
        Kind::Text => &[UTF8, UTF8_ATOM, PLAIN, STRING],
        Kind::Html => &[HTML],
        Kind::Png => &[PNG],
        Kind::Url => &[URI_LIST],
    }
}

/// What a write offers: (name, bytes) in preference order. A url is offered as a `text/uri-list` line (CRLF-terminated).
pub(super) fn offers(c: &Content) -> Vec<(&'static str, Vec<u8>)> {
    let mut out: Vec<(&'static str, Vec<u8>)> = Vec::new();
    if let Some(t) = &c.text {
        for n in [UTF8, UTF8_ATOM, PLAIN] {
            out.push((n, t.as_bytes().to_vec()));
        }
        out.push((STRING, latin1(t)));
    }
    if let Some(h) = &c.html {
        out.push((HTML, h.as_bytes().to_vec()));
    }
    if let Some(p) = &c.png {
        out.push((PNG, p.clone()));
    }
    if let Some(u) = &c.url {
        out.push((URI_LIST, format!("{u}\r\n").into_bytes()));
    }
    if c.sensitive {
        out.push((SECRET_HINT, b"secret".to_vec()));
    }
    out
}

/// STRING is ISO 8859-1: what does not fit becomes `?`.
fn latin1(s: &str) -> Vec<u8> {
    s.chars().map(|c| u8::try_from(u32::from(c)).unwrap_or(b'?')).collect()
}

/// `bytes` of the format `name` as UTF-8 text (STRING is Latin-1; HTML from some toolkits is UTF-16 with a BOM).
pub(super) fn to_utf8(name: &str, bytes: Vec<u8>) -> Vec<u8> {
    if name == STRING {
        return bytes.iter().map(|&b| char::from(b)).collect::<String>().into_bytes();
    }
    if name == HTML && bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] == 0xfe {
        let units: Vec<u16> = bytes[2..].as_chunks::<2>().0.iter().map(|p| u16::from_le_bytes(*p)).collect();
        return String::from_utf16_lossy(&units).into_bytes();
    }
    bytes
}

/// The `text/uri-list` payload's first non-comment line (the url a copy of a link offers).
pub(super) fn first_uri(bytes: Vec<u8>) -> Option<Vec<u8>> {
    let text = String::from_utf8_lossy(&bytes).into_owned();
    text.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with('#')).map(|l| l.as_bytes().to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offers_and_decoders() {
        let c = Content { text: Some("héllo ☃".into()), url: Some("https://a.b/".into()), sensitive: true, ..Content::default() };
        let o = offers(&c);
        assert_eq!(o[0].0, UTF8);
        assert_eq!(o[3].1, b"h\xe9llo ?", "STRING is Latin-1");
        assert!(o.iter().any(|(n, v)| *n == URI_LIST && v == b"https://a.b/\r\n"));
        assert!(o.iter().any(|(n, v)| *n == SECRET_HINT && v == b"secret"));
        assert_eq!(to_utf8(STRING, b"h\xe9".to_vec()), "hé".as_bytes());
        assert_eq!(to_utf8(HTML, vec![0xff, 0xfe, b'<', 0, b'p', 0, b'>', 0]), b"<p>");
        assert_eq!(first_uri(b"# c\r\nfile:///a\r\nfile:///b\r\n".to_vec()), Some(b"file:///a".to_vec()));
    }
}
