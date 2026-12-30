//! Convert the host and path components of file URLs. The WHATWG parser in std
//! handles URL syntax, authority canonicalisation and the URL path encode set.
#![forbid(unsafe_code)]
use crate::SysError;

#[lith::class]
#[repr(C)]
pub struct Path {}

fn invalid_path(message: &'static str) -> SysError {
    SysError::new("ERR_INVALID_FILE_URL_PATH", "fileURLToPath", message)
}

#[lith::methods]
impl Path {
    /// Only literal path separators may change component boundaries. Decode
    /// exactly once, so "%252F" denotes a file named "%2F".
    pub fn file_url_to_path(host: String, pathname: String, windows: bool) -> Result<String, SysError> {
        if !windows && !host.is_empty() {
            return Err(SysError::new("ERR_INVALID_FILE_URL_HOST", "fileURLToPath", "File URL host must be empty or localhost"));
        }
        let mut bytes = Vec::with_capacity(pathname.len());
        let mut input = pathname.bytes();
        while let Some(byte) = input.next() {
            match byte {
                b'%' => {
                    let mut digit = || input.next().and_then(|n| char::from(n).to_digit(16))
                        .ok_or_else(|| invalid_path("Invalid percent escape"));
                    let decoded = (digit()? * 16 + digit()?) as u8;
                    if decoded == b'/' || (windows && decoded == b'\\') {
                        return Err(invalid_path("File URL path must not include encoded separators"));
                    }
                    bytes.push(decoded);
                }
                b'/' if windows => bytes.push(b'\\'),
                other => bytes.push(other),
            }
        }
        let path = String::from_utf8(bytes).map_err(|_| invalid_path("Invalid UTF-8 in file URL"))?;
        if !windows {
            return Ok(path);
        }
        if !host.is_empty() {
            return Ok(format!(r"\\{host}{path}"));
        }
        match path.as_bytes() {
            [b'\\', drive, b':', ..] if drive.is_ascii_alphabetic() => Ok(path[1..].to_owned()),
            _ => Err(invalid_path("File URL path must be absolute")),
        }
    }

    /// Escape the characters of a file name as Node does: those that would end the path in the URL parser, and those that
    /// the parser leaves alone. It escapes what is not ASCII.
    pub fn path_to_file_url(path: String, windows: bool) -> Result<String, SysError> {
        use std::fmt::Write;
        let path = if windows { path.replace('\\', "/") } else { path };
        let mut url = String::from("file://");
        let tail = if windows && path.starts_with("//") {
            let Some((host, tail)) = path[2..].split_once('/') else {
                return Err(SysError::new("ERR_INVALID_ARG_VALUE", "pathToFileURL", "Missing UNC share"));
            };
            if host.is_empty() || host.contains(['@', '#', '?', '%']) {
                return Err(SysError::new("ERR_INVALID_ARG_VALUE", "pathToFileURL", "Invalid UNC host"));
            }
            url.push_str(host);
            url.push('/');
            tail
        } else {
            if !path.starts_with('/') { url.push('/'); }
            &path
        };
        for ch in tail.chars() {
            match ch {
                '\0'..=' ' | '"' | '#' | '%' | '<' | '>' | '?' | '['..='^' | '`' | '{'..='\x7f' => write!(url, "%{:02X}", ch as u8).unwrap(),
                _ => url.push(ch),
            }
        }
        Ok(url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn separators_are_not_decoded_into_path_boundaries() {
        for bad in ["/%2f", "/%2F", "/%FF", "/%", "/%c3%28"] {
            assert_eq!(Path::file_url_to_path(String::new(), bad.into(), false).unwrap_err().code, "ERR_INVALID_FILE_URL_PATH");
        }
        assert!(Path::file_url_to_path(String::new(), "/c:/%5c".into(), true).is_err());
        assert_eq!(Path::file_url_to_path(String::new(), "/%252F/%5C".into(), false).unwrap(), "/%2F/\\");
    }

    #[test]
    fn drives_and_shares_are_independent_of_the_build_host() {
        assert_eq!(Path::file_url_to_path("host".into(), "/share/%C3%A9".into(), true).unwrap(), r"\\host\share\é");
        assert_eq!(Path::path_to_file_url(r"\\host\share\a#b?".into(), true).unwrap(), "file://host/share/a%23b%3F");
        assert_eq!(Path::path_to_file_url(r"C:\%\a".into(), true).unwrap(), "file:///C:/%25/a");
        assert_eq!(Path::path_to_file_url("/~ \"<>[]^`{|}\x7f!$&'()*+,;=@_".into(), false).unwrap(),
            "file:///%7E%20%22%3C%3E%5B%5D%5E%60%7B%7C%7D%7F!$&'()*+,;=@_");
        assert_eq!(Path::file_url_to_path("host".into(), "/share".into(), false).unwrap_err().code, "ERR_INVALID_FILE_URL_HOST");
    }
}
