//! The general pasteboard of macOS as a `clipboard::Backend` (native/clipboard_macos.m). The pasteboard server keeps the
//! content, so it outlives the program.
use crate::clipboard::{Backend, Content, Error, Kind, LARGEST};
use parking_lot::Mutex;
use std::ffi::{c_int, c_long, c_void};

extern "C" {
    fn lith_mac_clipboard_has(kind: c_int) -> c_int;
    fn lith_mac_clipboard_read(kind: c_int, len: *mut usize) -> *mut u8;
    fn lith_mac_clipboard_changes() -> c_long;
    fn lith_mac_clipboard_write(parts: *const *const u8, lens: *const usize, sensitive: c_int) -> c_long;
    fn free(p: *mut c_void);
}

/// The change count of this process's last write. The lock also keeps the calls apart: AppKit does not say that they may overlap.
struct Pasteboard(Mutex<Option<c_long>>);

pub(crate) fn system() -> &'static dyn Backend {
    static PASTEBOARD: Pasteboard = Pasteboard(Mutex::new(None));
    &PASTEBOARD
}

fn number(kind: Kind) -> c_int {
    match kind {
        Kind::Text => 0,
        Kind::Html => 1,
        Kind::Png => 2,
        Kind::Url => 3,
    }
}

impl Backend for Pasteboard {
    fn name(&self) -> &'static str {
        "macos"
    }
    fn has(&self, kind: Kind) -> Result<bool, Error> {
        let _one = self.0.lock();
        // SAFETY: takes a number and returns one.
        Ok(unsafe { lith_mac_clipboard_has(number(kind)) } != 0)
    }
    fn read(&self, kind: Kind) -> Result<Option<Vec<u8>>, Error> {
        let _one = self.0.lock();
        let mut len = 0;
        // SAFETY: `len` is written before a pointer to that many malloc'ed bytes is returned; they are ours until free.
        unsafe {
            let bytes = lith_mac_clipboard_read(number(kind), &mut len);
            if bytes.is_null() {
                return Ok(None);
            }
            let read = (len <= LARGEST).then(|| std::slice::from_raw_parts(bytes, len).to_vec());
            free(bytes.cast());
            read.map(Some).ok_or_else(|| Error::Failed("the content is too large".into()))
        }
    }
    fn write(&self, content: &Content) -> Result<(), Error> {
        let mut last = self.0.lock();
        let parts = [content.text.as_ref().map(|s| s.as_bytes()), content.html.as_ref().map(|s| s.as_bytes()), content.png.as_deref(), content.url.as_ref().map(|s| s.as_bytes())];
        let pointers = parts.map(|p| p.map_or(std::ptr::null(), <[u8]>::as_ptr));
        let lens = parts.map(|p| p.map_or(0, <[u8]>::len));
        // SAFETY: four pointers with their lengths, alive for the call, which copies.
        let count = unsafe { lith_mac_clipboard_write(pointers.as_ptr(), lens.as_ptr(), content.sensitive.into()) };
        if count < 0 {
            return Err(Error::Failed("the pasteboard took nothing".into()));
        }
        *last = Some(count);
        Ok(())
    }
    fn owns(&self) -> bool {
        // SAFETY: no arguments.
        *self.0.lock() == Some(unsafe { lith_mac_clipboard_changes() })
    }
    fn clear(&self) -> Result<(), Error> {
        self.write(&Content::default())?;
        *self.0.lock() = None;
        Ok(())
    }
}
