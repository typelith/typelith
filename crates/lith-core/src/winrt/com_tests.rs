//! Win32 COM through the dispatcher against the fake ole32 / shell classes (`fake_com.rs`): the shell
//! golden's table (`tests/fixtures/winrt/shell.winrt.json`, `JSON.stringify` of `tests/bindgen/winmd/golden/shell/windows.winrt.gen.ts`,
//! kept in step by packages/bindgen-windows' loopback test).
use super::bridge::Bridge;
use super::fake::{self, LIVE_STRINGS, LIVE_VIEWS};
use super::fake_com::{LIVE_TASKMEM, TASKBAR_LOG};
use super::table::{Abi, Kind, Table};
use super::tests::{err, handle, handle_of, ok, settle, string, wait, SERIAL};
use super::wire::{Reader, Writer};
use std::sync::atomic::Ordering;
use std::sync::{mpsc, Arc};
use std::time::Duration;

const SHELL: &str = include_str!("../../tests/fixtures/winrt/shell.winrt.json");
const ODD: &str = r#"{"members":{
 "t:Nothing.create":{"kind":"cocreate","class":"{00000000-0000-0000-0000-00000000beef}","iid":"{d57c7288-d4ad-4768-be02-9d969532d960}","slot":0,"params":[],"result":{"object":"{d57c7288-d4ad-4768-be02-9d969532d960}"},"sta":true},
 "t:Dialog.wrongIid":{"kind":"cocreate","class":"{dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7}","iid":"{43826d1e-e718-42ee-bc55-a1e261c37bfe}","slot":0,"params":[],"result":{"object":"{43826d1e-e718-42ee-bc55-a1e261c37bfe}"},"sta":true}
},"structs":{},"enums":{}}"#;

fn bridge() -> Arc<Bridge> {
    let b = Bridge::new(fake::API);
    b.load(SHELL).unwrap();
    b.load(ODD).unwrap();
    b
}
fn sta(b: &Bridge, method: &str, w: Writer) -> Vec<u8> { wait(b, method, w.0, true) }
fn drained(b: &Bridge) {
    let (tx, rx) = mpsc::channel();
    b.batch(vec![0], true, Box::new(move |r| { let _ = tx.send(r); }));
    rx.recv_timeout(Duration::from_secs(10)).unwrap();
    settle();
}
fn name(b: &Bridge, item: u64, tag: u32) -> Vec<u8> { let mut w = handle(item); w.u32(tag); sta(b, "shell:IShellItem.getDisplayName", w) }

#[test]
fn table_reads_the_shell_golden() {
    let mut t = Table::default();
    t.load(SHELL).unwrap();
    let m = t.member("shell:FileOpenDialog.create").unwrap();
    assert_eq!(m.kind, Kind::CoCreate);
    assert_eq!(m.class, "{dc1c5a9c-e88a-4dde-a5a1-60f82a20aef7}");
    assert_eq!(t.member("shell:IShellItem.getDisplayName").unwrap().result, Abi::Pwstr);
    assert_eq!(t.member("shell:TaskbarList.markFullscreenWindow").unwrap().params[1], Abi::Bool32);
    assert_eq!(t.member("shell:TaskbarList.setThumbnailClip").unwrap().params[1], Abi::In(Box::new(Abi::Struct("RECT".into()))));
    assert_eq!(t.member("shell:TaskbarList.setThumbnailTooltip").unwrap().params[1], Abi::Optional(Box::new(Abi::Pwstr)));
    assert_eq!(t.member("shell:FileOpenDialog.setClientGuid").unwrap().params[0], Abi::In(Box::new(Abi::Guid)));
    assert_eq!(t.layout("COMDLG_FILTERSPEC").unwrap().size, 16);
    assert_eq!(t.size_align(&Abi::Bool32).unwrap(), (4, 4));
}

#[test]
fn open_dialog_picks_a_path_cancels_and_frees_every_string() {
    let _g = SERIAL.lock();
    let b = bridge();
    // CoCreateInstance off the STA: the fake answers RPC_E_WRONG_THREAD
    let (code, msg) = err(&wait(&b, "shell:FileOpenDialog.create", Vec::new(), false));
    assert_eq!(code, "INTERNAL");
    assert!(msg.contains("0x8001010e"), "{msg}");
    assert_eq!(err(&wait(&b, "t:Nothing.create", Vec::new(), true)).0, "UNSUPPORTED_OS", "REGDB_E_CLASSNOTREG");
    assert!(err(&wait(&b, "t:Dialog.wrongIid", Vec::new(), true)).1.contains("0x80004002"), "E_NOINTERFACE");
    let d = handle_of(&ok(wait(&b, "shell:FileOpenDialog.create", Vec::new(), true)));
    // no result before Show (E_UNEXPECTED)
    assert!(err(&sta(&b, "shell:FileOpenDialog.getResult", handle(d))).1.contains("0x8000ffff"));
    // an array of structs of PWSTRs (SetFileTypes(count, specs)), PWSTR in and out, [In] GUID*, flags as u32
    let mut w = handle(d); w.u64(2);
    for s in ["Markdown", "*.md;*.markdown", "Everything «all»", "*.*"] { w.str(s); }
    ok(sta(&b, "shell:FileOpenDialog.setFileTypes", w));
    let mut w = handle(d); w.str("report");
    ok(sta(&b, "shell:FileOpenDialog.setFileName", w));
    assert_eq!(string(&ok(sta(&b, "shell:FileOpenDialog.getFileName", handle(d)))), "report");
    assert_eq!(LIVE_TASKMEM.load(Ordering::SeqCst), 0, "the returned PWSTR was CoTaskMemFree'd");
    let mut w = handle(d); w.str("{01234567-89ab-cdef-0123-456789abcdef}");
    ok(sta(&b, "shell:FileOpenDialog.setClientGuid", w));
    let mut w = handle(d); w.u32(0x1000);
    ok(sta(&b, "shell:FileOpenDialog.setOptions", w));
    assert_eq!(ok(sta(&b, "shell:FileOpenDialog.getOptions", handle(d))), 0x1000u32.to_le_bytes());
    // IModalWindow.Show (a QueryInterface of the handle's IFileOpenDialog), then IFileDialog.GetResult
    let mut w = handle(d); w.u64(0);
    ok(sta(&b, "shell:FileOpenDialog.show", w));
    let item = handle_of(&ok(sta(&b, "shell:FileOpenDialog.getResult", handle(d))));
    assert_eq!(string(&ok(name(&b, item, 5))), "C:\\Users\\me\\report.md", "SIGDN_FILESYSPATH (ABI 0x80058000) is case tag 5");
    assert_eq!(string(&ok(name(&b, item, 0))), "report.md");
    assert!(err(&name(&b, item, 6)).1.contains("0x80070057"), "SIGDN_URL: E_INVALIDARG");
    // multiselect: IFileOpenDialog.GetResults → IShellItemArray
    let mut w = handle(d); w.u32(0x1200);
    ok(sta(&b, "shell:FileOpenDialog.setOptions", w));
    let mut w = handle(d); w.u64(0);
    ok(sta(&b, "shell:FileOpenDialog.show", w));
    let arr = handle_of(&ok(sta(&b, "shell:FileOpenDialog.getResults", handle(d))));
    assert_eq!(ok(sta(&b, "shell:IShellItemArray.getCount", handle(arr))), 2u32.to_le_bytes());
    let mut w = handle(arr); w.u32(1);
    let second = handle_of(&ok(sta(&b, "shell:IShellItemArray.getItemAt", w)));
    assert_eq!(string(&ok(name(&b, second, 5))), "C:\\Users\\me\\b.png");
    let mut w = handle(arr); w.u32(7);
    assert_eq!(err(&sta(&b, "shell:IShellItemArray.getItemAt", w)).0, "INTERNAL");
    // the user cancels: HRESULT_FROM_WIN32(ERROR_CANCELLED) is USER_CANCELLED
    let mut w = handle(d); w.str("cancel");
    ok(sta(&b, "shell:FileOpenDialog.setTitle", w));
    let mut w = handle(d); w.u64(0);
    let (code, msg) = err(&sta(&b, "shell:FileOpenDialog.show", w));
    assert_eq!(code, "USER_CANCELLED");
    assert!(msg.contains("0x800704c7"), "{msg}");
    for h in [d, item, arr, second] {
        b.release(h, true);
    }
    assert_eq!(b.handle_count(), 0);
    drained(&b);
    assert_eq!(LIVE_VIEWS.load(Ordering::SeqCst), 0, "every reference was released");
    assert_eq!(LIVE_TASKMEM.load(Ordering::SeqCst), 0, "every returned string was freed");
    assert_eq!(LIVE_STRINGS.load(Ordering::SeqCst), 0);
}

#[test]
fn taskbar_list_takes_bool_optional_strings_and_in_structs() {
    let _g = SERIAL.lock();
    TASKBAR_LOG.lock().clear();
    let b = bridge();
    let t = handle_of(&ok(wait(&b, "shell:TaskbarList.create", Vec::new(), true)));
    let full = |on: u8| { let mut w = handle(t); w.u64(42); w.u8(on); w };
    // before HrInit the fake answers E_UNEXPECTED
    assert!(err(&sta(&b, "shell:TaskbarList.markFullscreenWindow", full(1))).1.contains("0x8000ffff"));
    ok(sta(&b, "shell:TaskbarList.hrInit", handle(t)));
    ok(sta(&b, "shell:TaskbarList.markFullscreenWindow", full(1)));
    ok(sta(&b, "shell:TaskbarList.markFullscreenWindow", full(0)));
    let mut w = handle(t); w.u64(42); w.u64(3); w.u64(10);
    ok(sta(&b, "shell:TaskbarList.setProgressValue", w));
    let mut w = handle(t); w.u64(42); w.u8(1); w.str("½ done");
    ok(sta(&b, "shell:TaskbarList.setThumbnailTooltip", w));
    let mut w = handle(t); w.u64(42); w.u8(0);
    ok(sta(&b, "shell:TaskbarList.setThumbnailTooltip", w));
    let mut w = handle(t); w.u64(42); for v in [1i32, 2, -3, 4] { w.fixed(v as u32 as u64, 4); }
    ok(sta(&b, "shell:TaskbarList.setThumbnailClip", w));
    assert_eq!(*TASKBAR_LOG.lock(), ["fullscreen 42 1", "fullscreen 42 0", "progress 42 3/10", "tooltip 42 ½ done", "tooltip 42 (null)", "clip 42 1,2,-3,4"]);
    let mut w = handle(t); w.u64(42); w.u8(2);
    assert_eq!(err(&sta(&b, "shell:TaskbarList.setThumbnailTooltip", w)).0, "INTERNAL", "a bad option tag");
    b.release(t, true);
    drained(&b);
    assert_eq!(LIVE_VIEWS.load(Ordering::SeqCst), 0);
    let _ = Reader::new(&[]);
}
