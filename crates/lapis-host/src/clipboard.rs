//! The desktop session's system clipboard (`@lapisui/clipboard`): one process-wide backend picked on first use. It runs
//! on its own connection and thread, so it works with or without a Lapis window, and the window's text fields use the same
//! one for copy / paste (`edit_route::EditHooks`). Linux: X11 (the CLIPBOARD selection, ICCCM incl. INCR) and
//! Wayland (ext- or wlr-data-control, which needs no keyboard focus). macOS: the general pasteboard. Everywhere else, and on a headless box, there is none and
//! `system()` is `None` (the caller keeps its in-process fallback or reports the capability as unsupported).

/// What a read or a `has` asks for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Text,
    Html,
    Png,
    Url,
}

/// Everything one write offers at once (a copy of a web page offers text and html together). `None` fields are not offered.
#[derive(Clone, Debug, Default)]
pub struct Content {
    pub text: Option<String>,
    pub html: Option<String>,
    pub png: Option<Vec<u8>>,
    pub url: Option<String>,
    /// Marks the selection as a secret (password managers do the same): clipboard managers should not record it.
    pub sensitive: bool,
}

#[derive(Debug)]
pub enum Error {
    /// The display server went away or never answered in time.
    Failed(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Error::Failed(why) = self;
        write!(f, "clipboard: {why}")
    }
}

pub trait Backend: Send + Sync {
    /// `"x11"`, `"wayland"` or `"macos"`.
    fn name(&self) -> &'static str;
    /// Whether the current selection offers `kind`.
    fn has(&self, kind: Kind) -> Result<bool, Error>;
    /// The bytes of `kind` (UTF-8 for text, html and url; PNG file bytes for images), `None` when not offered.
    fn read(&self, kind: Kind) -> Result<Option<Vec<u8>>, Error>;
    /// Becomes the owner of the selection with `content`.
    fn write(&self, content: &Content) -> Result<(), Error>;
    /// Whether the selection is still what this process wrote last. It goes with the process: a program that ends may want
    /// to hand it to another first.
    fn owns(&self) -> bool;
    /// Leaves the selection empty.
    fn clear(&self) -> Result<(), Error>;
}

/// The most a read takes in: a program that never stops sending must not fill the memory.
pub const LARGEST: usize = 256 << 20;

/// The system clipboard of this session, or `None` (no display, no usable protocol, or another system).
pub fn system() -> Option<&'static dyn Backend> {
    #[cfg(target_os = "linux")]
    {
        crate::linux::clipboard::system()
    }
    #[cfg(target_os = "macos")]
    {
        Some(crate::macos_clipboard::system())
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        None
    }
}
