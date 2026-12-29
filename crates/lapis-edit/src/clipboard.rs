//! Minimal plain-text clipboard interface. The system backends (macOS `NSPasteboard`, iOS `UIPasteboard`, Android `ClipboardManager`)
//! are implemented by the platform glue; headless and test hosts use the in-process [`MemoryClipboard`]. Rich text (HTML / RTF) is not supported.

pub trait Clipboard {
    /// Reads plain text (None when there is no text). Call only from a paste entry point the system authorizes.
    fn read_text(&mut self) -> Option<Vec<u16>>;
    /// A refused write must leave the selection intact.
    fn write_text(&mut self, text: &[u16]) -> bool;
}

/// In-process fake clipboard.
#[derive(Clone, Debug, Default)]
pub struct MemoryClipboard {
    text: Option<Vec<u16>>,
    /// Number of writes (for test assertions)
    pub writes: u32,
}

impl Clipboard for MemoryClipboard {
    fn read_text(&mut self) -> Option<Vec<u16>> {
        self.text.clone()
    }
    fn write_text(&mut self, text: &[u16]) -> bool {
        self.text = Some(text.to_vec());
        self.writes += 1;
        true
    }
}
