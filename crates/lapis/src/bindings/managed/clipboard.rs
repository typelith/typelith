//! The system clipboard of the desktop session for `@lapisui/clipboard`: the host's backend (`lapis_host::clipboard`:
//! X11 CLIPBOARD, Wayland ext-data-control) as compositor methods. Kinds are numbers: 0 text, 1 html, 2 png, 3 url. The
//! window's text fields reach the same backend through lapis-host's edit hooks (`pasteboard_*`).
use super::LapisCompositor;
use lapis_host::clipboard::{self, Backend, Content, Kind};

fn kind_of(kind: f64) -> lith::Result<Kind> {
    match kind as i64 {
        0 => Ok(Kind::Text),
        1 => Ok(Kind::Html),
        2 => Ok(Kind::Png),
        3 => Ok(Kind::Url),
        _ => Err(lith::Error::Message(format!("lapis: unknown clipboard kind {kind}"))),
    }
}

fn backend() -> lith::Result<&'static dyn Backend> {
    clipboard::system().ok_or_else(|| lith::Error::Message("lapis: no system clipboard in this session".into()))
}

fn failed(e: clipboard::Error) -> lith::Error {
    lith::Error::Message(format!("lapis: {e}"))
}

/// Asks the program that owns the selection, which may take its time: on a thread of its own, never on the caller's.
async fn ask<T: Send + 'static>(run: impl FnOnce(&'static dyn Backend) -> Result<T, clipboard::Error> + Send + 'static) -> lith::Result<T> {
    let done = lith_core::exec::shared_runtime().spawn_blocking(move || backend().and_then(|b| run(b).map_err(failed))).await;
    done.unwrap_or_else(|e| Err(lith::Error::Message(format!("lapis: clipboard: {e}"))))
}

/// Whether the selection offers `kind`.
#[lith::export]
pub async fn clipboard_offers(kind: f64) -> lith::Result<bool> {
    let kind = kind_of(kind)?;
    ask(move |b| b.has(kind)).await
}

/// The selection's bytes of `kind` (UTF-8 for text, html and url; PNG file bytes), none when not offered.
#[lith::export]
pub async fn clipboard_read_kind(kind: f64) -> lith::Result<Option<Vec<u8>>> {
    let kind = kind_of(kind)?;
    ask(move |b| b.read(kind)).await
}

/// `clipboard_write_all` flag bits.
const SENSITIVE: i64 = 1;
const HAS_TEXT: i64 = 2;
const HAS_HTML: i64 = 4;
const HAS_PNG: i64 = 8;
const HAS_URL: i64 = 16;

#[cfg_attr(feature = "rt", lith::methods)]
impl LapisCompositor {
    /// The backend serving this session ("x11" or "wayland"); empty when there is no system clipboard (headless, no protocol).
    pub fn clipboard_backend(&mut self) -> String {
        clipboard::system().map(|b| b.name().to_string()).unwrap_or_default()
    }

    /// Whether the selection is still what this process wrote last.
    pub fn clipboard_owned(&mut self) -> bool {
        clipboard::system().is_some_and(Backend::owns)
    }
    /// Owns the selection with everything the flags say is present (text / html / url from the strings, png from the bytes).
    pub fn clipboard_write_all(&mut self, text: &str, html: &str, png: Vec<u8>, url: &str, flags: f64) -> lith::Result<()> {
        let flags = flags as i64;
        let has = |bit: i64| flags & bit != 0;
        let content = Content {
            text: has(HAS_TEXT).then(|| text.to_string()),
            html: has(HAS_HTML).then(|| html.to_string()),
            png: has(HAS_PNG).then_some(png),
            url: has(HAS_URL).then(|| url.to_string()),
            sensitive: has(SENSITIVE),
        };
        backend()?.write(&content).map_err(failed)
    }
    /// Leaves the selection empty.
    pub fn clipboard_clear(&mut self) -> lith::Result<()> {
        backend()?.clear().map_err(failed)
    }
}
