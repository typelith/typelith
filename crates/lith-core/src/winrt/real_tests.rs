//! The dispatcher against the REAL combase / WinRT runtime (Windows only): the generated `Clipboard` /
//! `DataPackage` / `DataPackageView` table (`tests/fixtures/winrt/clipboard.winrt.json`, sliced from `lith bindgen winmd`
//! run over the system's `C:\Windows\System32\WinMetadata\Windows.ApplicationModel.winmd`) drives the real
//! `Windows.ApplicationModel.DataTransfer.Clipboard`.
//!
//! The clipboard belongs to the interactive desktop: run this from a logged-on console session
//! (tools/platform-env/winvm-interactive.ps1), not from a bare SSH session. `LITH_CLIP_MODE`:
//! `roundtrip` (default; set, then read back through the same dispatcher), `set` (set `LITH_CLIP_TEXT`, leave it on the
//! clipboard for an outside reader such as PowerShell `Get-Clipboard`), `get` (read it and require `LITH_CLIP_TEXT`,
//! set from outside, e.g. by PowerShell `Set-Clipboard`).
use super::bridge::Bridge;
use super::sys;
use super::tests::{handle, handle_of, ok, string, wait};

const CLIP: &str = include_str!("../../tests/fixtures/winrt/clipboard.winrt.json");

fn set(b: &Bridge, text: &str) {
    let dp = handle_of(&ok(wait(b, "clipboard:DataPackage.create", Vec::new(), true)));
    let mut w = handle(dp);
    w.str(text);
    ok(wait(b, "clipboard:DataPackage.setText", w.0, true));
    ok(wait(b, "clipboard:Clipboard.setContent", handle(dp).0, true));
    ok(wait(b, "clipboard:Clipboard.flush", Vec::new(), true));
    b.release(dp, true);
}

fn get(b: &Bridge) -> String {
    // an optional object result: tag 1 (present), then the handle as any object result (tag 0 + u64)
    let reply = ok(wait(b, "clipboard:Clipboard.getContent", Vec::new(), true));
    assert_eq!(reply[0], 1, "the clipboard has a DataPackageView");
    assert_eq!(reply[1], 0);
    let view = u64::from_le_bytes(reply[2..10].try_into().unwrap());
    let mut w = handle(view);
    w.str("Text");
    assert_eq!(ok(wait(b, "clipboard:DataPackageView.contains", w.0, true)), [1], "the clipboard holds text");
    let text = string(&ok(wait(b, "clipboard:DataPackageView.getTextAsync", handle(view).0, true)));
    b.release(view, true);
    text
}

#[test]
fn clipboard_text_on_the_real_winrt_runtime() {
    let b = Bridge::new(sys::SYSTEM);
    b.load(CLIP).unwrap();
    let text = std::env::var("LITH_CLIP_TEXT").unwrap_or_else(|_| "lith real WinRT clipboard \u{2713} \u{526a}\u{8d34}\u{677f}".to_owned());
    let mode = std::env::var("LITH_CLIP_MODE").unwrap_or_else(|_| "roundtrip".to_owned());
    match mode.as_str() {
        "roundtrip" => {
            set(&b, &text);
            assert_eq!(get(&b), text);
        }
        "set" => set(&b, &text),
        "get" => assert_eq!(get(&b), text),
        other => panic!("LITH_CLIP_MODE={other}"),
    }
}
