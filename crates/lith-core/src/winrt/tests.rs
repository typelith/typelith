//! The WinRT dispatcher against the fake combase / runtime (`fake.rs`): the storage golden's table
//! (`tests/fixtures/winrt/storage.winrt.json`, `JSON.stringify` of `tests/bindgen/winmd/golden/storage/windows.winrt.gen.ts`, kept
//! in step by packages/bindgen-windows' loopback test) and a test table for what that golden lacks.
use super::bridge::{Bridge, Sink};
use super::call::{self, Arg, Flavor};
use super::fake::{self, LIVE_STRINGS, LIVE_VIEWS};
use super::table::{Abi, Seq};
use super::wire::{Reader, Writer};
use std::sync::atomic::Ordering;
use parking_lot::Mutex;
use std::sync::{mpsc, Arc};
use std::time::Duration;

const STORAGE: &str = include_str!("../../tests/fixtures/winrt/storage.winrt.json");
const WIDGET: &str = r#"{"members":{
 "t:Widget.create":{"kind":"activate","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":0,"params":[],"result":{"object":"{11111111-2222-3333-4444-555555555555}"}},
 "t:Missing.create":{"kind":"activate","class":"Lith.Test.Missing","iid":"{11111111-2222-3333-4444-555555555555}","slot":0,"params":[],"result":{"object":"{11111111-2222-3333-4444-555555555555}"}},
 "t:Widget.scale":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":6,"params":["f64","f32","i32"],"result":"f64"},
 "t:Widget.shift":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":7,"params":[{"struct":"Point"},"f32"],"result":{"struct":"Point"}},
 "t:Widget.getProps":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":8,"params":[],"result":{"map":"{11111111-2222-3333-4444-000000000001}","key":"hstring","value":"i32","pairs":"{11111111-2222-3333-4444-000000000002}"}},
 "t:Widget.setProps":{"kind":"map-replace","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":8,"params":[{"map":"{11111111-2222-3333-4444-000000000001}","key":"hstring","value":"i32"}],"result":"void","collection":"{11111111-2222-3333-4444-000000000001}"},
 "t:Widget.getLimit":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":9,"params":[],"result":{"reference":"{11111111-2222-3333-4444-000000000005}","of":"i32"}},
 "t:Widget.setLimit":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":10,"params":[{"reference":"{11111111-2222-3333-4444-000000000005}","of":"i32"}],"result":"void"},
 "t:Widget.onChanged":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":11,"params":[{"delegate":"{11111111-2222-3333-4444-0000000000de}","invoke":[{"object":"{11111111-2222-3333-4444-555555555555}"},"inspectable"]}],"result":{"struct":"EventRegistrationToken"}},
 "t:Widget.offChanged":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":12,"params":[{"struct":"EventRegistrationToken"}],"result":"void"},
 "t:Widget.poke":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":13,"params":["i32"],"result":"void"},
 "t:Widget.secret":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":14,"params":[],"result":"hstring"},
 "t:Widget.id":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":15,"params":[],"result":"guid"},
 "t:Widget.same":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":16,"params":["guid"],"result":"bool"},
 "t:Widget.tags":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":17,"params":[],"result":{"iterable":"{11111111-2222-3333-4444-000000000006}","of":"hstring"}},
 "t:Widget.find":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":18,"params":["hstring"],"result":{"object":"{11111111-2222-3333-4444-555555555555}","nullable":true}},
 "t:Widget.join":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":19,"params":[{"iterable":"{11111111-2222-3333-4444-000000000006}","of":"hstring","impl":{"iterable":"{11111111-2222-3333-4444-000000000006}","iterator":"{11111111-2222-3333-4444-000000000007}","vectorView":"{11111111-2222-3333-4444-000000000010}","vector":"{11111111-2222-3333-4444-000000000011}"}}],"result":"hstring"},
 "t:Widget.sum":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":20,"params":[{"vectorView":"{11111111-2222-3333-4444-000000000012}","of":"i32","impl":{"iterable":"{11111111-2222-3333-4444-000000000013}","iterator":"{11111111-2222-3333-4444-000000000014}","vectorView":"{11111111-2222-3333-4444-000000000012}","vector":"{11111111-2222-3333-4444-000000000015}"}}],"result":"i32"},
 "t:Widget.sumMap":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":20,"params":[{"vectorView":"{11111111-2222-3333-4444-000000000012}","of":"i32"}],"result":"i32"},
 "t:Widget.setMode":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":21,"params":[{"reference":"{11111111-2222-3333-4444-000000000016}","of":{"enum":"Mode"}}],"result":"void"},
 "t:Widget.mode":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":22,"params":[],"result":{"enum":"Mode"}},
 "t:Widget.setFlags":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":21,"params":[{"reference":"{11111111-2222-3333-4444-000000000016}","of":"u32"}],"result":"void"}
},"structs":{
 "Point":{"winrt":"Windows.Foundation.Point","size":8,"align":4,"fields":[{"name":"x","offset":0,"abi":"f32"},{"name":"y","offset":4,"abi":"f32"}]},
 "EventRegistrationToken":{"winrt":"Windows.Foundation.EventRegistrationToken","size":8,"align":8,"fields":[{"name":"value","offset":0,"abi":"i64"}]}
},"enums":{
 "Mode":{"winrt":"Lith.Test.Mode","underlying":"i32","values":[0,5,9]}
}}"#;

// Tests share the fake's leak counters, so they run one at a time.
pub(super) static SERIAL: Mutex<()> = Mutex::new(());

fn bridge() -> Arc<Bridge> {
    let b = Bridge::new(fake::API);
    b.load(STORAGE).unwrap();
    b.load(WIDGET).unwrap();
    b
}

pub(super) fn handle(h: u64) -> Writer { let mut w = Writer::default(); w.u8(0); w.u64(h); w }

/// The result bytes of an ok envelope (panics on an error envelope).
pub(super) fn ok(reply: Vec<u8>) -> Vec<u8> {
    assert_eq!(reply[0], 0, "error reply: {:?}", err(&reply));
    reply[1..].to_vec()
}
pub(super) fn err(reply: &[u8]) -> (String, String) {
    assert_eq!(reply[0], 1, "not an error reply");
    let mut r = Reader::new(&reply[1..]);
    (r.str().unwrap().to_owned(), r.str().unwrap().to_owned())
}
/// The value of an optional result that is there.
fn some(reply: Vec<u8>) -> Vec<u8> {
    assert_eq!(reply[0], 1, "an absent optional result");
    reply[1..].to_vec()
}
pub(super) fn handle_of(bytes: &[u8]) -> u64 { assert_eq!(bytes[0], 0); u64::from_le_bytes(bytes[1..9].try_into().unwrap()) }
pub(super) fn string(bytes: &[u8]) -> String { Reader::new(bytes).str().unwrap().to_owned() }

pub(super) fn wait(b: &Bridge, method: &str, req: Vec<u8>, main: bool) -> Vec<u8> {
    let (tx, rx) = mpsc::channel();
    b.call_async(method.to_owned(), req, main, Box::new(move |r| { let _ = tx.send(r); }));
    rx.recv_timeout(Duration::from_secs(10)).expect("the async call answered")
}

pub(super) fn settle() {
    // async completions release on their own threads
    for _ in 0..200 {
        if LIVE_VIEWS.load(Ordering::SeqCst) == 0 && LIVE_STRINGS.load(Ordering::SeqCst) == 0 { return; }
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn table_reads_the_storage_golden() {
    let b = bridge();
    let _ = b;
    let mut t = super::table::Table::default();
    t.load(STORAGE).unwrap();
    let m = t.member("storage:FileOpenPicker.pickSingleFileAsync").unwrap();
    assert_eq!(m.slot, 13);
    assert!(matches!(m.result, super::table::Abi::Async { operation: true, progress: false, .. }));
    assert_eq!(t.enumeration("PickerLocationId").unwrap().values, vec![0, 1, 2, 3, 999]);
    assert_eq!(t.layout("DateTime").unwrap().size, 8);
    assert!(t.member("storage:Nope.nothing").is_err());
    assert!(super::table::Table::default().load("{\"members\":{\"x\":{\"kind\":\"bogus\"}}}").is_err());
}

#[test]
fn storage_picker_runs_on_the_sta_and_converts_enums_strings_and_vectors() {
    let _g = SERIAL.lock();
    let b = bridge();
    // the picker refuses any thread but the STA (the fake answers RPC_E_WRONG_THREAD): main = false fails
    let (code, msg) = err(&wait(&b, "storage:FileOpenPicker.create", Vec::new(), false));
    assert_eq!(code, "INTERNAL");
    assert!(msg.contains("0x8001010e"), "{msg}");
    let picker = handle_of(&ok(wait(&b, "storage:FileOpenPicker.create", Vec::new(), true)));
    // enum ABI 999 is the case tag 4 (unspecified)
    assert_eq!(ok(wait(&b, "storage:FileOpenPicker.getSuggestedStartLocation", handle(picker).0, true)), 4u32.to_le_bytes());
    let mut w = handle(picker); w.u32(4);
    ok(wait(&b, "storage:FileOpenPicker.setSuggestedStartLocation", w.0, true));
    let mut w = handle(picker); w.u32(1);
    ok(wait(&b, "storage:FileOpenPicker.setViewMode", w.0, true));
    assert_eq!(ok(wait(&b, "storage:FileOpenPicker.getViewMode", handle(picker).0, true)), 1u32.to_le_bytes());
    let mut w = handle(picker); w.str("Open «this»");
    ok(wait(&b, "storage:FileOpenPicker.setCommitButtonText", w.0, true));
    assert_eq!(string(&ok(wait(&b, "storage:FileOpenPicker.getCommitButtonText", handle(picker).0, true))), "Open «this»");
    // vector-replace (ReplaceAll) and the vector result (Size + GetMany)
    let mut w = handle(picker); w.u64(3); for s in [".md", ".png", ""] { w.str(s); }
    ok(wait(&b, "storage:FileOpenPicker.setFileTypeFilter", w.0, true));
    let v = ok(wait(&b, "storage:FileOpenPicker.getFileTypeFilter", handle(picker).0, true));
    let mut r = Reader::new(&v);
    assert_eq!(r.u64().unwrap(), 3);
    assert_eq!([r.str().unwrap(), r.str().unwrap(), r.str().unwrap()], [".md", ".png", ""]);
    // an async operation of a vector view of objects
    let v = ok(wait(&b, "storage:FileOpenPicker.pickMultipleFilesAsync", handle(picker).0, true));
    let mut r = Reader::new(&v);
    assert_eq!(r.u64().unwrap(), 2);
    let files: Vec<u64> = (0..2).map(|_| { assert_eq!((r.u8().unwrap(), r.u8().unwrap()), (1, 0)); r.u64().unwrap() }).collect();
    assert_eq!(string(&ok(b.call("storage:StorageFile.getName", handle(files[1]).0))), "b.png");
    // a null object result of an async operation is USER_CANCELLED
    let mut w = handle(picker); w.str("cancel");
    ok(wait(&b, "storage:FileOpenPicker.setCommitButtonText", w.0, true));
    assert_eq!(err(&wait(&b, "storage:FileOpenPicker.pickSingleFileAsync", handle(picker).0, true)).0, "USER_CANCELLED");
    for h in [picker, files[0], files[1]] {
        b.release(h, true);
    }
    assert_eq!(b.handle_count(), 0);
    // the STA releases are queued: wait until they ran
    let (tx, rx) = mpsc::channel();
    b.batch(vec![0], true, Box::new(move |r| { let _ = tx.send(r); }));
    rx.recv_timeout(Duration::from_secs(10)).unwrap();
    settle();
    assert_eq!(LIVE_VIEWS.load(Ordering::SeqCst), 0, "every reference was released");
    assert_eq!(LIVE_STRINGS.load(Ordering::SeqCst), 0, "every HSTRING was deleted");
}

#[test]
fn storage_file_statics_async_structs_errors_and_batches() {
    let _g = SERIAL.lock();
    let b = bridge();
    let mut w = Writer::default(); w.str("C:/docs/notes.txt");
    let f = handle_of(&some(ok(wait(&b, "storage:StorageFile.getFileFromPathAsync", w.0, false))));
    assert_eq!(string(&ok(b.call("storage:StorageFile.getPath", handle(f).0))), "C:/docs/notes.txt");
    assert_eq!(string(&ok(b.call("storage:StorageFile.getFileType", handle(f).0))), ".txt");
    assert_eq!(ok(b.call("storage:StorageFile.getAttributes", handle(f).0)), 32u32.to_le_bytes());
    assert_eq!(ok(b.call("storage:StorageFile.getDateCreated", handle(f).0)), 132_000_000_000_000_000i64.to_le_bytes());
    // an async action, then its failure through IAsyncInfo.ErrorCode
    assert_eq!(ok(wait(&b, "storage:StorageFile.deleteAsync", handle(f).0, false)), Vec::<u8>::new());
    let (code, msg) = err(&wait(&b, "storage:StorageFile.deleteAsync", handle(f).0, false));
    assert_eq!(code, "INTERNAL");
    assert!(msg.contains("0x80004005"), "{msg}");
    // E_ACCESSDENIED → PERMISSION_DENIED
    let mut w = Writer::default(); w.str("C:/Windows/system.ini");
    assert_eq!(err(&wait(&b, "storage:StorageFile.getFileFromPathAsync", w.0, false)).0, "PERMISSION_DENIED");
    // an async member called synchronously, a closed handle, an unknown method
    assert_eq!(err(&b.call("storage:StorageFile.deleteAsync", handle(f).0)).0, "INTERNAL");
    assert_eq!(err(&b.call("storage:StorageFile.getName", handle(999).0)).0, "INTERNAL");
    assert_eq!(err(&b.call("storage:StorageFile.nope", Vec::new())).0, "UNSUPPORTED_OS");
    // a batch: the slot of an earlier object result as a later handle argument
    let mut p = Writer::default();
    p.u8(1); p.str("storage:FileOpenPicker.create");
    p.u8(1); p.str("storage:FileOpenPicker.getFileTypeFilter"); p.u8(1); p.u32(0);
    p.u8(1); p.str("storage:FileOpenPicker.getViewMode"); p.u8(1); p.u32(0);
    p.u8(0);
    let (tx, rx) = mpsc::channel();
    b.batch(p.0.clone(), true, Box::new(move |r| { let _ = tx.send(r); }));
    let v = ok(rx.recv_timeout(Duration::from_secs(10)).unwrap());
    let mut r = Reader::new(&v);
    assert_eq!(r.u8().unwrap(), 0);
    let picker = r.u64().unwrap();
    assert_eq!(r.u64().unwrap(), 0);
    assert_eq!(r.u32().unwrap(), 0);
    r.end().unwrap();
    // an asynchronous operation: nothing of the batch runs
    let mut p = Writer::default();
    p.u8(1); p.str("storage:FileOpenPicker.setViewMode"); p.u8(0); p.u64(picker); p.u32(1);
    p.u8(1); p.str("storage:FileOpenPicker.pickSingleFileAsync"); p.u8(0); p.u64(picker);
    p.u8(0);
    let (tx, rx) = mpsc::channel();
    b.batch(p.0, true, Box::new(move |r| { let _ = tx.send(r); }));
    assert_eq!(err(&rx.recv_timeout(Duration::from_secs(10)).unwrap()).0, "UNSUPPORTED_OPTION");
    assert_eq!(ok(wait(&b, "storage:FileOpenPicker.getViewMode", handle(picker).0, true)), 0u32.to_le_bytes());
    // a failing batch delivers nothing and releases what it made
    let before = b.handle_count();
    let mut p = Writer::default();
    p.u8(1); p.str("storage:FileOpenPicker.create");
    p.u8(1); p.str("storage:FileOpenPicker.getViewMode"); p.u8(1); p.u32(9);
    p.u8(0);
    let (tx, rx) = mpsc::channel();
    b.batch(p.0, true, Box::new(move |r| { let _ = tx.send(r); }));
    err(&rx.recv_timeout(Duration::from_secs(10)).unwrap());
    assert_eq!(b.handle_count(), before);
    b.release(f, false);
    b.release(picker, true);
    let (tx, rx) = mpsc::channel();
    b.batch(vec![0], true, Box::new(move |r| { let _ = tx.send(r); }));
    rx.recv_timeout(Duration::from_secs(10)).unwrap();
    settle();
    assert_eq!(LIVE_VIEWS.load(Ordering::SeqCst), 0);
    assert_eq!(LIVE_STRINGS.load(Ordering::SeqCst), 0);
}

struct Events(Mutex<Vec<(u64, Vec<u8>)>>, Mutex<Vec<u64>>);
impl Sink for Events {
    fn callback(&self, id: u64, args: Vec<u8>) { self.0.lock().push((id, args)); }
    fn dropped(&self, id: u64) { self.1.lock().push(id); }
}

#[test]
fn widget_floats_structs_maps_iterables_references_guids_events_and_errors() {
    let _g = SERIAL.lock();
    let b = bridge();
    assert_eq!(err(&b.call("t:Missing.create", Vec::new())).0, "UNSUPPORTED_OS");
    let wid = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
    let h = || handle(wid);
    // f64, f32, i32 interleaved
    let mut w = h(); w.u64(2.5f64.to_bits()); w.u32(4.0f32.to_bits()); w.u32(-3i32 as u32);
    assert_eq!(f64::from_le_bytes(ok(b.call("t:Widget.scale", w.0)).try_into().unwrap()), 7.0);
    // a float struct by value (an HFA on AAPCS64, one XMM eightbyte on SysV, one integer on Win64) and as a result
    let mut w = h(); w.u32(1.5f32.to_bits()); w.u32(10.0f32.to_bits()); w.u32(0.5f32.to_bits());
    let v = ok(b.call("t:Widget.shift", w.0));
    assert_eq!((f32::from_le_bytes(v[0..4].try_into().unwrap()), f32::from_le_bytes(v[4..8].try_into().unwrap())), (2.0, 9.5));
    // IMap result through IIterable<IKeyValuePair>, then map-replace (Clear + Insert)
    let read_map = |v: Vec<u8>| { let mut r = Reader::new(&v); let n = r.u64().unwrap(); (0..n).map(|_| (r.str().unwrap().to_owned(), r.u32().unwrap() as i32)).collect::<Vec<_>>() };
    assert_eq!(read_map(ok(b.call("t:Widget.getProps", h().0))), vec![("a".to_owned(), 1), ("b".to_owned(), 2)]);
    let mut w = h(); w.u64(2); w.str("x"); w.u32(7); w.str("y"); w.u32(-1i32 as u32);
    ok(b.call("t:Widget.setProps", w.0));
    assert_eq!(read_map(ok(b.call("t:Widget.getProps", h().0))), vec![("x".to_owned(), 7), ("y".to_owned(), -1)]);
    // IIterable<String> through IIterator.GetMany in chunks (70 items)
    let v = ok(b.call("t:Widget.tags", h().0));
    let mut r = Reader::new(&v);
    assert_eq!(r.u64().unwrap(), 70);
    let tags: Vec<String> = (0..70).map(|_| r.str().unwrap().to_owned()).collect();
    assert_eq!((tags[0].as_str(), tags[69].as_str()), ("t0", "t69"));
    // IReference: null, then boxed through PropertyValue.CreateInt32
    assert_eq!(ok(b.call("t:Widget.getLimit", h().0)), vec![0]);
    let mut w = h(); w.u8(1); w.u32(42);
    ok(b.call("t:Widget.setLimit", w.0));
    let mut want = vec![1]; want.extend_from_slice(&42u32.to_le_bytes());
    assert_eq!(ok(b.call("t:Widget.getLimit", h().0)), want);
    let mut w = h(); w.u8(0);
    ok(b.call("t:Widget.setLimit", w.0));
    assert_eq!(ok(b.call("t:Widget.getLimit", h().0)), vec![0]);
    // GUIDs as strings both ways (a 16-byte struct argument)
    assert_eq!(string(&ok(b.call("t:Widget.id", h().0))), "{11111111-2222-3333-4444-555555555555}");
    let mut w = h(); w.str("{11111111-2222-3333-4444-555555555555}");
    assert_eq!(ok(b.call("t:Widget.same", w.0)), vec![1]);
    let mut w = h(); w.str("not a guid");
    assert_eq!(err(&b.call("t:Widget.same", w.0)).0, "UNSUPPORTED_OPTION");
    // E_ACCESSDENIED → PERMISSION_DENIED
    let (code, msg) = err(&b.call("t:Widget.secret", h().0));
    assert_eq!(code, "PERMISSION_DENIED");
    assert!(msg.contains("0x80070005"), "{msg}");
    // an event: the delegate's calls reach the sink with the sender as a new handle; removing it drops the id
    let events = Arc::new(Events(Mutex::new(Vec::new()), Mutex::new(Vec::new())));
    b.set_sink(events.clone());
    let mut w = h(); w.u64(77);
    let token = ok(b.call("t:Widget.onChanged", w.0));
    let mut w = h(); w.u32(5);
    ok(b.call("t:Widget.poke", w.0));
    {
        let got = events.0.lock();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].0, 77);
        let sender = handle_of(&got[0].1);
        assert_eq!(got[0].1.len(), 9, "the untyped IInspectable argument is not delivered");
        assert_eq!(f64::from_le_bytes({ let mut w = handle(sender); w.u64(1f64.to_bits()); w.u32(1f32.to_bits()); w.u32(0); ok(b.call("t:Widget.scale", w.0)) }.try_into().unwrap()), 1.0);
        b.release(sender, false);
    }
    assert!(events.1.lock().is_empty());
    let mut w = h(); w.0.extend_from_slice(&token);
    ok(b.call("t:Widget.offChanged", w.0));
    assert_eq!(*events.1.lock(), vec![77], "the last Release of the delegate drops the callback");
    let next = Arc::new(Events(Mutex::new(Vec::new()), Mutex::new(Vec::new())));
    b.set_sink(next.clone());
    assert_eq!(*events.1.lock(), vec![77, 0], "replacement retires the previous listener");
    b.clear_sink(&(events.clone() as Arc<dyn Sink>));
    assert!(next.1.lock().is_empty());
    b.set_sink(events.clone());
    assert_eq!(*next.1.lock(), vec![0], "closing a retired listener preserves its successor");
    b.release(wid, false);
    // the agile PropertyValue factory is cached by the bridge until it goes
    drop(b);
    settle();
    assert_eq!(LIVE_VIEWS.load(Ordering::SeqCst), 0);
    assert_eq!(LIVE_STRINGS.load(Ordering::SeqCst), 0);
}

/// Two listeners around an object, and a listener of a class that refuses the MTA.
const LISTENERS: &str = r#"{"members":{
 "t:Widget.both":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":11,"params":[{"delegate":"{11111111-2222-3333-4444-0000000000de}","invoke":[]},{"object":"{11111111-2222-3333-4444-555555555555}"},{"delegate":"{11111111-2222-3333-4444-0000000000de}","invoke":[]}],"result":"void"},
 "t:Apartment.onChanged":{"kind":"static","class":"Lith.Test.Apartment","iid":"{11111111-2222-3333-4444-555555555555}","slot":11,"params":[{"delegate":"{11111111-2222-3333-4444-0000000000de}","invoke":[]}],"result":{"struct":"EventRegistrationToken"}}
}}"#;

/// Only the freed delegate drops a callback, so a request that fails before the delegate exists must report the drop.
#[test]
fn a_request_that_fails_before_its_delegate_exists_drops_the_callback() {
    let _g = SERIAL.lock();
    let b = bridge();
    b.load(LISTENERS).unwrap();
    let events = Arc::new(Events(Mutex::new(Vec::new()), Mutex::new(Vec::new())));
    b.set_sink(events.clone());
    let dropped = || std::mem::take(&mut *events.1.lock());
    let open = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
    let closed = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
    b.release(closed, false);
    let listen = |h: u64, id: u64| { let mut w = handle(h); w.u64(id); w.0 };
    // the object before it: synchronous, asynchronous, on the STA
    assert!(err(&b.call("t:Widget.onChanged", listen(closed, 1))).1.contains("no live object"));
    assert_eq!(dropped(), [1]);
    for (main, id) in [(false, 2), (true, 3)] {
        assert!(err(&wait(&b, "t:Widget.onChanged", listen(closed, id), main)).1.contains("no live object"));
        assert_eq!(dropped(), [id]);
    }
    // the delegate made before the failure drops its own id, once
    let mut w = Writer(listen(open, 4)); w.0.extend_from_slice(&handle(closed).0); w.u64(5);
    assert!(err(&b.call("t:Widget.both", w.0)).1.contains("no live object"));
    assert_eq!(dropped(), [4, 5]);
    // a batch: the first operation's listener goes too (its caller got no registration it could close), and the ones after the
    // failure are dropped, past arguments of every shape
    let program = |ops: &[(&str, Vec<u8>)]| {
        let mut w = Writer::default();
        for (method, args) in ops { w.u8(1); w.str(method); w.0.extend_from_slice(args); }
        w.u8(0);
        w.0
    };
    let with = |f: &dyn Fn(&mut Writer)| { let mut w = handle(open); f(&mut w); w.0 };
    let ops = program(&[
        ("t:Widget.onChanged", listen(open, 6)),
        ("t:Widget.secret", handle(open).0),
        ("t:Widget.setLimit", with(&|w| { w.u8(1); w.u32(1); })),
        ("t:Widget.setLimit", with(&|w| w.u8(0))),
        ("t:Widget.setMode", with(&|w| { w.u8(1); w.u32(2); })),
        ("t:Widget.shift", with(&|w| { w.u32(1); w.u32(2); w.u32(3); })),
        ("t:Widget.same", with(&|w| w.str("guid"))),
        ("t:Widget.join", with(&|w| { w.u64(2); w.str("a"); w.str("bc"); })),
        ("t:Widget.setProps", with(&|w| { w.u64(1); w.str("k"); w.u32(1); })),
        ("t:Widget.both", { let mut w = Writer(listen(open, 7)); w.u8(1); w.u32(0); w.u64(8); w.0 }),
    ]);
    for main in [false, true] {
        let (tx, rx) = mpsc::channel();
        b.batch(ops.clone(), main, Box::new(move |r| { let _ = tx.send(r); }));
        assert_eq!(err(&rx.recv_timeout(Duration::from_secs(10)).unwrap()).0, "PERMISSION_DENIED");
        assert_eq!(dropped(), [6, 7, 8]);
        // the widget still has the delegate: it calls nobody
        ok(b.call("t:Widget.poke", with(&|w| w.u32(1))));
        assert_eq!(events.0.lock().len(), 0);
    }
    // refused in the MTA, then repeated on the STA thread: the same callback, still live
    let mut w = Writer::default(); w.u64(9);
    ok(b.call("t:Apartment.onChanged", w.0));
    assert_eq!(dropped(), []);
    b.release(open, false);
    drop(b);
    settle();
    assert_eq!(dropped(), [], "each once");
    assert_eq!(LIVE_VIEWS.load(Ordering::SeqCst), 0);
    assert_eq!(LIVE_STRINGS.load(Ordering::SeqCst), 0);
}

const FILES: &str = r#"{"members":{
 "t:Widget.files":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":18,"params":["hstring"],"result":VIEW}
}}"#;

/// The caller of a failed request learns no handle, so what the request made is closed for it (IA-09).
#[test]
fn a_failed_request_closes_the_handles_it_made() {
    let _g = SERIAL.lock();
    let b = bridge();
    let at = STORAGE.find("{\"vectorView\"").expect("a view of files");
    let end = at + STORAGE[at..].find("}}").unwrap() + 2;
    b.load(&FILES.replace("VIEW", &STORAGE[at..end])).unwrap();
    let open = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
    let live = || (b.handle_count(), LIVE_VIEWS.load(Ordering::SeqCst));
    let before = live();
    let find = |name: &str| { let mut w = handle(open); w.str(name); w.0 };
    // trailing bytes are found after the call ran
    for (method, args) in [("t:Widget.create", vec![7]), ("t:Widget.files", [find("files"), vec![7]].concat())] {
        err(&b.call(method, args.clone()));
        assert_eq!(live(), before, "{method}");
        for main in [false, true] {
            err(&wait(&b, method, args.clone(), main));
            assert_eq!(live(), before, "{method}");
        }
    }
    // a batch: those of the operations before the one that failed, wherever they are in a reply; its error stays
    for (last, main) in [("t:Widget.secret", false), ("t:Widget.secret", true), ("t:Widget.id", true)] {
        let mut w = Writer::default();
        for (method, args) in [("t:Widget.create", vec![]), ("t:Widget.files", find("files")), (last, handle(open).0)] {
            w.u8(1); w.str(method); w.0.extend_from_slice(&args);
        }
        w.u8(0);
        let (tx, rx) = mpsc::channel();
        b.batch(w.0, main, Box::new(move |r| { let _ = tx.send(r); }));
        let reply = rx.recv_timeout(Duration::from_secs(10)).unwrap();
        if last == "t:Widget.secret" {
            assert_eq!(err(&reply).0, "PERMISSION_DENIED");
            assert_eq!(live(), before);
        } else {
            let bytes = ok(reply);
            assert_eq!(live(), (before.0 + 3, before.1 + 3), "a batch that ends well hands its handles over");
            // the widget, then the count of the view and its files, each behind its presence byte
            for at in [0, 18, 28] { b.release(handle_of(&bytes[at..]), false); }
        }
    }
    b.release(open, false);
}

#[test]
fn struct_arguments_follow_each_abi() {
    use super::{bridge::scalar_arg, table::Scalar::*};
    for (ty, bits, expected) in [(I8, 0x80, -128i64), (I16, 0x8000, -32768), (U8, 0x1ff, 255), (U16, 0x1ffff, 65535)] {
        assert_eq!(scalar_arg(ty, bits), Arg::Int(expected as u64));
    }
    let mut keep = Vec::new();
    let pair = [0, 4].map(|offset| call::Leaf { offset, width: 4, float: true });
    let eight = [1u8, 0, 0, 0, 2, 0, 0, 0];
    assert_eq!(call::struct_args(Flavor::Win64, &eight, &pair, &mut keep).unwrap(), vec![Arg::Int(0x0000_0002_0000_0001)]);
    assert_eq!(call::struct_args(Flavor::Aapcs64, &eight, &pair, &mut keep).unwrap(), vec![Arg::Float(1), Arg::Float(2)]);
    assert_eq!(call::struct_args(Flavor::SysV, &eight, &pair, &mut keep).unwrap(), vec![Arg::Float(0x0000_0002_0000_0001)]);
    let sixteen = [7u8; 16];
    assert!(keep.is_empty());
    let a = call::struct_args(Flavor::Win64, &sixteen, &[], &mut keep).unwrap();
    assert_eq!(keep.len(), 1, "Win64 passes a 16-byte struct by a pointer to a copy");
    assert_eq!(a, vec![Arg::Int(keep[0].as_ptr() as u64)]);
    assert_eq!(call::struct_args(Flavor::Aapcs64, &sixteen, &[], &mut keep).unwrap().len(), 2);
    assert_eq!(call::struct_args(Flavor::Aapcs64, &[0u8; 24], &[], &mut keep).unwrap().len(), 1);
    assert!(call::struct_args(Flavor::SysV, &[0u8; 24], &[], &mut keep).is_err());
}

#[cfg(target_arch = "x86_64")]
#[test]
fn win64_shapes_put_each_position_in_its_own_class() {
    use std::ffi::c_void;
    static SEEN: Mutex<Vec<String>> = Mutex::new(Vec::new());
    unsafe extern "win64" fn f(this: *mut c_void, a: f64, b: u64, c: f32, d: u64, e: f64, g: u32) -> i32 {
        SEEN.lock().push(format!("{} {a} {b} {c} {d} {e} {g}", this as usize));
        -7
    }
    unsafe extern "win64" fn g(this: *mut c_void, a: u64, b: f64, c: u64) -> i32 {
        SEEN.lock().push(format!("{} {a} {b} {c}", this as usize));
        0
    }
    let args = [Arg::Float(1.5f64.to_bits()), Arg::Int(2), Arg::Float(3.25f32.to_bits() as u64), Arg::Int(4), Arg::Float(5.5f64.to_bits()), Arg::Int(6)];
    assert_eq!(unsafe { call::call_win64(f as *const () as usize, 9 as *mut c_void, &args) }.unwrap() as i32, -7);
    assert_eq!(unsafe { call::call_win64(g as *const () as usize, 8 as *mut c_void, &[Arg::Int(1), Arg::Float(2.5f64.to_bits()), Arg::Int(3)]) }.unwrap(), 0);
    assert_eq!(*SEEN.lock(), vec!["9 1.5 2 3.25 4 5.5 6".to_owned(), "8 1 2.5 3".to_owned()]);
}

// call_classed lays arguments out by the SysV / AAPCS64 classes: `extern "C"` on Windows x86-64 is Win64, which has its own shapes (above)
#[cfg(not(all(windows, target_arch = "x86_64")))]
#[test]
fn classed_shape_spills_integers_to_the_stack() {
    use std::ffi::c_void;
    static SEEN: Mutex<Vec<u64>> = Mutex::new(Vec::new());
    #[allow(clippy::too_many_arguments)]
    unsafe extern "C" fn f(_this: *mut c_void, a: u64, x: f64, b: u64, c: u64, d: u64, e: u64, g: u64, h: u64, i: u64, y: f32, j: u64) -> i32 {
        SEEN.lock().extend([a, b, c, d, e, g, h, i, j, x as u64, y as u64]);
        0
    }
    let mut args = vec![Arg::Int(1), Arg::Float(100f64.to_bits())];
    args.extend((2..=8).map(Arg::Int));
    args.push(Arg::Float(200f32.to_bits() as u64));
    args.push(Arg::Int(9));
    assert_eq!(unsafe { call::call_classed(f as *const () as usize, std::ptr::null_mut(), &args) }.unwrap(), 0);
    assert_eq!(*SEEN.lock(), vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 100, 200]);
}

#[test]
fn optional_results_own_collections_and_boxes_cancel_and_the_factory_cache() {
    let _g = SERIAL.lock();
    let b = bridge();
    let wid = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
    let h = || handle(wid);
    // a nullable object result: none, then some(handle)
    let mut w = h(); w.str("nobody");
    assert_eq!(ok(b.call("t:Widget.find", w.0)), vec![0]);
    let mut w = h(); w.str("me");
    let v = ok(b.call("t:Widget.find", w.0));
    assert_eq!((v.len(), v[0]), (10, 1));
    b.release(handle_of(&v[1..]), false);
    // in a batch, a some(handle) result is a slot later operations may name
    let mut p = Writer::default();
    p.u8(1); p.str("t:Widget.find"); p.0.extend_from_slice(&h().0); p.str("me");
    p.u8(1); p.str("t:Widget.mode"); p.u8(1); p.u32(0);
    p.u8(0);
    let (tx, rx) = mpsc::channel();
    b.batch(p.0, false, Box::new(move |r| { let _ = tx.send(r); }));
    let v = ok(rx.recv_timeout(Duration::from_secs(10)).unwrap());
    let mut r = Reader::new(&v);
    assert_eq!((r.u8().unwrap(), r.u8().unwrap()), (1, 0));
    let found = r.u64().unwrap();
    assert_eq!(r.u32().unwrap(), 0);
    r.end().unwrap();
    b.release(found, false);
    // an IIterable<String> argument: lith-core's own collection, walked by the callee through its own iterator
    let mut w = h(); w.u64(3); for s in ["a", "«b»", ""] { w.str(s); }
    assert_eq!(string(&ok(b.call("t:Widget.join", w.0))), "a,«b»,");
    let mut w = h(); w.u64(0);
    assert_eq!(string(&ok(b.call("t:Widget.join", w.0))), "");
    // an IVectorView<Int32> argument: Size / GetAt / IndexOf
    let mut w = h(); w.u64(4); for x in [3i32, -2, 7, 7] { w.u32(x as u32); }
    assert_eq!(ok(b.call("t:Widget.sum", w.0)), 15i32.to_le_bytes());
    // a table without the `impl` PIIDs refuses the collection argument
    let mut w = h(); w.u64(0);
    assert_eq!(err(&b.call("t:Widget.sumMap", w.0)).0, "UNSUPPORTED_OPTION");
    // IReference<enum>: lith-core's own box (PropertyValue has no enum factory); the case tag 2 is the ABI value 9
    let mut w = h(); w.u8(1); w.u32(2);
    ok(b.call("t:Widget.setMode", w.0));
    assert_eq!(ok(b.call("t:Widget.mode", h().0)), 2u32.to_le_bytes());
    // AsyncStatus.Canceled and HRESULT_FROM_WIN32(ERROR_CANCELLED) → USER_CANCELLED
    let mut w = Writer::default(); w.str("C:/cancel");
    assert_eq!(err(&wait(&b, "storage:StorageFile.getFileFromPathAsync", w.0, false)).0, "USER_CANCELLED");
    let mut w = Writer::default(); w.str("C:/cancelled-error");
    assert_eq!(err(&wait(&b, "storage:StorageFile.getFileFromPathAsync", w.0, false)).0, "USER_CANCELLED");
    // the agile PropertyValue factory is fetched once; the StorageFile statics (not agile here) each call
    let before = fake::factory_calls();
    for v in [1u32, 2] {
        let mut w = h(); w.u8(1); w.u32(v);
        ok(b.call("t:Widget.setLimit", w.0));
    }
    let after_first = fake::factory_calls();
    assert!(after_first - before <= 1, "{before} → {after_first}");
    let mut w = h(); w.u8(1); w.u32(3);
    ok(b.call("t:Widget.setLimit", w.0));
    assert_eq!(fake::factory_calls(), after_first, "a cached factory");
    let mut w = Writer::default(); w.str("C:/x.txt");
    let f = handle_of(&some(ok(wait(&b, "storage:StorageFile.getFileFromPathAsync", w.0, false))));
    let mut w = Writer::default(); w.str("C:/y.txt");
    let g = handle_of(&some(ok(wait(&b, "storage:StorageFile.getFileFromPathAsync", w.0, false))));
    assert_eq!(fake::factory_calls(), after_first + 2);
    for x in [f, g, wid] { b.release(x, false); }
    drop(b);
    settle();
    assert_eq!(LIVE_VIEWS.load(Ordering::SeqCst), 0);
    assert_eq!(LIVE_STRINGS.load(Ordering::SeqCst), 0);
    assert_eq!(super::own::LIVE.load(Ordering::SeqCst), 0, "every own collection, iterator and box was released");
}

#[test]
fn aggregate_classes_match_clang_table() {
    use super::table::{Abi, Table};
    let abi = Abi::Struct("Probe".into());
    for row in include_str!("../../tests/fixtures/winrt/aggregate-abi.tsv").lines().skip(1) {
        let cols: Vec<_> = row.split('\t').collect();
        let [_, _, sysv, win, arm, layout] = cols[..] else { panic!("{row}") };
        let mut table = Table::default();
        table.load(WIDGET).unwrap();
        // WinMD has no SIMD field encoding. It must not become a scalar HFA.
        if layout == "vector" {
            assert!(table.load(r#"{"structs":{"V":{"winrt":"V","size":16,"align":16,"fields":[{"offset":0,"abi":"vector"}]}}}"#).is_err());
            continue;
        }
        table.load(&format!(r#"{{"structs":{{"Probe":{{"winrt":"Probe",{}}}}}"#, &layout[1..])).unwrap();
        let (size, leaves) = call::aggregate(&table, &abi).unwrap();
        let bytes: Vec<_> = (1..=size as u8).collect();
        for (flavor, ir) in [(Flavor::SysV, sysv), (Flavor::Win64, win), (Flavor::Aapcs64, arm)] {
            let mut keep = Vec::new();
            let group = call::struct_args(flavor, &bytes, &leaves, &mut keep);
            if ir == "byval" {
                assert!(group.is_err(), "unsupported large fake-host record {row}");
                continue;
            }
            let args = group.unwrap();
            if ir == "ptr" {
                assert_eq!(&*keep[0], &bytes[..]);
                assert_eq!(args, [Arg::Int(keep[0].as_ptr() as u64)]);
                continue;
            }
            let types = if ir.starts_with('[') {
                let (n, ty) = ir[1..ir.len()-1].split_once(" x ").unwrap();
                vec![ty; n.parse().unwrap()]
            } else { ir.split(", ").collect() };
            let width = if flavor == Flavor::Aapcs64 && types[0] == "float" { 4 } else { 8 };
            assert_eq!(args.len(), types.len(), "{row}");
            for (i, ty) in types.iter().enumerate() {
                let mut bits = [0; 8];
                let part = &bytes[i * width..size.min((i + 1) * width)];
                bits[..part.len()].copy_from_slice(part);
                let v = u64::from_le_bytes(bits);
                assert_eq!(args[i], if ty.starts_with('i') { Arg::Int(v) } else { Arg::Float(v) }, "{row}");
            }
        }
    }
}

#[test]
fn group_spill_preserves_stack_packing_and_register_bank_state() {
    let words = [1u32, 2, 3, 4].map(u32::to_le_bytes).concat();
    let mut args = vec![Arg::Float(0); 6];
    call::assign(Flavor::Aapcs64, &mut args, vec![Arg::Float(1); 4], &words);
    assert_eq!(args[..8], [Arg::Float(0); 8]);
    assert_eq!(args[8..], [Arg::Stack(1 | 2 << 32), Arg::Stack(3 | 4 << 32)]);
    let mut gp = vec![Arg::Int(9); 6]; // plus this, only X7 remains
    call::assign(Flavor::Aapcs64, &mut gp, vec![Arg::Int(1); 2], &words);
    assert_eq!(gp[6], Arg::Int(0));
    assert_eq!(gp[7..], args[8..]);
    let mut sysv = vec![Arg::Int(0); 5]; // plus this, no GP left
    call::assign(Flavor::SysV, &mut sysv, vec![Arg::Float(1), Arg::Int(2)], &words);
    assert_eq!(sysv[5..], args[8..]);
    call::assign(Flavor::SysV, &mut sysv, vec![Arg::Float(7); 2], &words);
    assert_eq!(sysv[7..], [Arg::Float(7); 2]);
}

#[cfg(all(not(windows), any(target_arch = "x86_64", target_arch = "aarch64")))]
#[test]
fn nested_points_cross_the_real_classed_call_after_seven_floats() {
    use super::table::{Abi, Table};
    #[repr(C)]
    struct Point(f32, f32);
    #[repr(C)]
    struct Bounds(Point, Point);
    unsafe extern "C" fn probe(_: usize, _: f64, _: f64, _: f64, _: f64, _: f64, _: f64, _: f64,
        b: Bounds, tail: f64) -> i32 {
        i32::from([b.0.0, b.0.1, b.1.0, b.1.1] == [1., 2., 3., 4.] && tail == 9.)
    }
    let mut table = Table::default();
    table.load(WIDGET).unwrap();
    table.load(r#"{"structs":{"Bounds":{"winrt":"Bounds","size":16,"align":4,"fields":[
        {"offset":0,"abi":{"struct":"Point"}},{"offset":8,"abi":{"struct":"Point"}}]}}}"#).unwrap();
    let (_, leaves) = call::aggregate(&table, &Abi::Struct("Bounds".into())).unwrap();
    let bytes = [1f32, 2., 3., 4.].map(f32::to_le_bytes).concat();
    let mut args = vec![Arg::Float(0); 7];
    let group = call::struct_args(call::HOST, &bytes, &leaves, &mut Vec::new()).unwrap();
    call::assign(call::HOST, &mut args, group, &bytes);
    args.push(Arg::Float(9f64.to_bits()));
    // SAFETY: the C probe takes the receiver, seven doubles, Bounds and one double.
    assert_eq!(unsafe { call::call_classed(probe as *const () as usize, std::ptr::null_mut(), &args) }.unwrap(), 1);
}

// ---- a handle closed while a call on its object is out (IA-02): the call keeps the object, a later call is refused ----

const PICKER: &str = "Windows.Storage.Pickers.FileOpenPicker";
const FILE: &str = "Windows.Storage.StorageFile";

fn answer(b: &Bridge, send: impl FnOnce(&Bridge, super::Done)) -> mpsc::Receiver<Vec<u8>> {
    let (tx, rx) = mpsc::channel();
    send(b, Box::new(move |r| { let _ = tx.send(r); }));
    rx
}
fn taken(rx: &mpsc::Receiver<Vec<u8>>) -> Vec<u8> { rx.recv_timeout(Duration::from_secs(10)).expect("the call answered") }
/// Waits until every job posted to the STA so far ran.
fn drain_sta(b: &Bridge) { taken(&answer(b, |b, done| b.batch(vec![0], true, done))); }

#[test]
fn a_handle_closed_while_its_call_is_queued_is_released_after_the_call() {
    let _g = SERIAL.lock();
    let b = bridge();
    let picker = handle_of(&ok(wait(&b, "storage:FileOpenPicker.create", Vec::new(), true)));
    let off_sta = fake::PICKERS_FREED_OFF_STA.load(Ordering::SeqCst);
    // the STA is busy, so the calls are still queued when the handle is closed
    let (open, gate) = mpsc::channel::<()>();
    b.batch(vec![0], true, Box::new(move |_| { let _ = gate.recv(); }));
    let call = answer(&b, |b, done| b.call_async("storage:FileOpenPicker.getViewMode".into(), handle(picker).0, true, done));
    let mut p = Writer::default();
    p.u8(1); p.str("storage:FileOpenPicker.getViewMode"); p.u8(0); p.u64(picker); p.u8(0);
    let batch = answer(&b, |b, done| b.batch(p.0, true, done));
    b.release(picker, true);
    assert_eq!(b.handle_count(), 0);
    let late = answer(&b, |b, done| b.call_async("storage:FileOpenPicker.getViewMode".into(), handle(picker).0, true, done));
    open.send(()).unwrap();
    assert_eq!(ok(taken(&call)), 0u32.to_le_bytes());
    assert_eq!(ok(taken(&batch)), 0u32.to_le_bytes());
    assert!(err(&taken(&late)).1.contains("no live object"), "a call after the close is refused");
    drain_sta(&b);
    assert_eq!(fake::live_of(PICKER), 0);
    assert_eq!(fake::PICKERS_FREED_OFF_STA.load(Ordering::SeqCst), off_sta);
}

#[test]
fn a_handle_closed_between_the_lookup_and_the_query_is_released_after_the_call() {
    let _g = SERIAL.lock();
    let b = bridge();
    let mut w = Writer::default(); w.str("C:/docs/notes.txt");
    let f = handle_of(&some(ok(wait(&b, "storage:StorageFile.getFileFromPathAsync", w.0, false))));
    for _ in 0..200 {
        // the completed operation is let go on its own thread
        if fake::live_of(FILE) == 1 && fake::live_of("Op<StorageFile>") == 0 { break; }
        std::thread::sleep(Duration::from_millis(5));
    }
    let closer = b.clone();
    *fake::ON_QUERY.lock() = Some(Box::new(move || {
        std::thread::spawn(move || closer.release(f, false)).join().unwrap();
        fake::live_of(FILE) != 0
    }));
    assert_eq!(string(&ok(b.call("storage:StorageFile.getName", handle(f).0))), "notes.txt");
    assert!(fake::ON_QUERY.lock().is_none(), "the close ran inside the call");
    assert_eq!(fake::live_of(FILE), 0);
}

#[test]
fn a_handle_closed_while_its_operation_runs_is_released_in_its_apartment_when_it_completes() {
    let _g = SERIAL.lock();
    let b = bridge();
    let picker = handle_of(&ok(wait(&b, "storage:FileOpenPicker.create", Vec::new(), true)));
    let off_sta = fake::PICKERS_FREED_OFF_STA.load(Ordering::SeqCst);
    let (complete, gate) = mpsc::channel::<()>();
    *fake::COMPLETE_AFTER.lock() = Some(gate);
    let call = answer(&b, |b, done| b.call_async("storage:FileOpenPicker.pickSingleFileAsync".into(), handle(picker).0, true, done));
    drain_sta(&b);
    b.release(picker, true);
    drain_sta(&b);
    assert!(call.try_recv().is_err());
    assert_eq!(fake::live_of(PICKER), 1, "the running operation holds the picker");
    complete.send(()).unwrap();
    let file = handle_of(&ok(taken(&call)));
    // the operation completed on a thread of its own: the picker still goes back to the STA
    drain_sta(&b);
    assert_eq!(fake::live_of(PICKER), 0);
    assert_eq!(fake::PICKERS_FREED_OFF_STA.load(Ordering::SeqCst), off_sta);
    b.release(file, false);
}

/// What `lith:native:winrt` does: the call is issued on the JS thread and run by the executor some time later.
#[test]
fn a_handle_closed_between_issuing_a_call_and_running_it_is_released_after_the_call() {
    let _g = SERIAL.lock();
    let b = bridge();
    let wid = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
    let mut p = Writer::default();
    p.u8(1); p.str("t:Widget.id"); p.u8(0); p.u64(wid); p.u8(0);
    let calls = [b.issue("t:Widget.id".into(), handle(wid).0, false), b.issue_batch(p.0, false)];
    b.release(wid, false);
    assert_eq!(fake::live_of("Lith.Test.Widget"), 1);
    for call in calls {
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || call.run(Box::new(move |r| { let _ = tx.send(r); }))).join().unwrap();
        assert_eq!(string(&ok(taken(&rx))), "{11111111-2222-3333-4444-555555555555}");
    }
    assert_eq!(fake::live_of("Lith.Test.Widget"), 0);
    assert!(err(&b.call("t:Widget.id", handle(wid).0)).1.contains("no live object"));
}

/// The one delegate vtable is `Invoke(this, word, word)` and posts its call (IA-05): a table whose delegate wants another
/// signature, an answer or another mode (from a bindgen that generated them) does not load.
#[test]
fn a_table_with_a_delegate_the_vtable_cannot_serve_is_refused() {
    let table = |delegate: &str| {
        let text = r#"{"members":{"t:W.on":{"kind":"instance","class":"W","iid":"{11111111-2222-3333-4444-555555555555}","slot":6,"params":[{"delegate":"{00000001-0000-0000-0000-000000000001}",DELEGATE}],"result":"void"}}}"#;
        super::table::Table::default().load(&text.replace("DELEGATE", delegate)).map_err(|f| f.message)
    };
    for served in [r#""invoke":[]"#, r#""invoke":["inspectable",{"object":"{11111111-2222-3333-4444-555555555555}"}]"#, r#""invoke":["i32","hstring"],"mode":"async","returns":"void""#] {
        table(served).unwrap();
    }
    for refused in [
        r#""invoke":["i32"],"mode":"native-sync","returns":"i32""#,
        r#""invoke":["i32"],"returns":"i32""#,
        r#""invoke":["i32"],"mode":"deferred","returns":"void""#,
        r#""invoke":["f64","f64"]"#,
        r#""invoke":["inspectable","f32"]"#,
        r#""invoke":["guid"]"#,
        r#""invoke":[{"struct":"Point"}]"#,
        r#""invoke":[{"array":"i32"}]"#,
        r#""invoke":["i32","i32","i32"]"#,
    ] {
        let why = table(refused).expect_err(refused);
        assert!(why.contains("delegate"), "{refused}: {why}");
    }
}

// ---- two tables in one dispatcher (IA-07): a name means what the table that uses it says ----

/// Another module's view of the widget: its own `Mode` and `Point`, under names WIDGET uses too.
const OTHER: &str = r#"{"members":{
 "u:Widget.setMode":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":21,"params":[{"reference":"{11111111-2222-3333-4444-000000000016}","of":{"enum":"Mode"}}],"result":"void"},
 "u:Widget.mode":{"kind":"instance","class":"Lith.Test.Widget","iid":"{11111111-2222-3333-4444-555555555555}","slot":22,"params":[],"result":{"enum":"Mode"}}
},"structs":{
 "Point":{"winrt":"Lith.Other.Point","size":16,"align":8,"fields":[{"name":"x","offset":0,"abi":"f64"},{"name":"y","offset":8,"abi":"f64"}]}
},"enums":{
 "Mode":{"winrt":"Lith.Other.Mode","underlying":"i32","values":[9,0]}
}}"#;

#[test]
fn tables_that_share_names_keep_their_own_definitions() {
    let _g = SERIAL.lock();
    for tables in [[WIDGET, OTHER], [OTHER, WIDGET]] {
        let b = Bridge::new(fake::API);
        // every isolate loads its tables again
        for table in tables.into_iter().chain(tables) { b.load(table).unwrap(); }
        let w = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
        let set = |id: &str, tag: u32| { let mut r = handle(w); r.u8(1); r.u32(tag); ok(b.call(id, r.0)); };
        let mode = |id: &str| u32::from_le_bytes(ok(b.call(id, handle(w).0)).try_into().unwrap());
        set("t:Widget.setMode", 2); // 9
        assert_eq!((mode("t:Widget.mode"), mode("u:Widget.mode")), (2, 0));
        set("u:Widget.setMode", 1); // 0
        assert_eq!((mode("t:Widget.mode"), mode("u:Widget.mode")), (0, 1));
        let mut r = handle(w);
        for v in [1f32, 2., 0.5] { r.u32(v.to_bits()); }
        assert_eq!(ok(b.call("t:Widget.shift", r.0)).len(), 8, "two f32");
        b.release(w, false);
    }
}

#[test]
fn a_table_that_is_refused_changes_nothing() {
    let _g = SERIAL.lock();
    let b = bridge();
    let w = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
    // the last enum of the table is not one
    let torn = OTHER.replace("\"values\":[9,0]}", "\"values\":[9,0]},\n \"Torn\":{\"winrt\":\"Lith.Other.Torn\",\"underlying\":\"i32\"}");
    assert!(b.load(&torn).is_err());
    assert_eq!(err(&b.call("u:Widget.mode", handle(w).0)).0, "UNSUPPORTED_OS");
    // the same id with another meaning
    let clash = WIDGET.replace("\"slot\":22,", "\"slot\":21,");
    assert!(b.load(&clash).unwrap_err().message.contains("t:Widget.mode"));
    let mut r = handle(w); r.u8(1); r.u32(2);
    ok(b.call("t:Widget.setMode", r.0));
    assert_eq!(ok(b.call("t:Widget.mode", handle(w).0)), 2u32.to_le_bytes());
    b.release(w, false);
}

/// Two Workers number their callbacks alike: each hears its own handler only, also when the STA registers it, and one that
/// ends leaves the other alone (IA-06).
#[test]
fn handlers_of_two_threads_with_one_id_stay_apart() {
    let _g = SERIAL.lock();
    let b = bridge();
    let worker = |main: bool| {
        let b = b.clone();
        std::thread::spawn(move || {
            let events = Arc::new(Events(Mutex::new(Vec::new()), Mutex::new(Vec::new())));
            b.set_sink(events.clone());
            let widget = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
            let mut w = handle(widget); w.u64(1);
            let token = ok(wait(&b, "t:Widget.onChanged", w.0, main));
            (events, widget, token)
        })
        .join()
        .unwrap()
    };
    let ((one, first, _), (two, second, token)) = (worker(false), worker(true));
    assert!(one.1.lock().is_empty(), "a second thread that listens does not retire the first");
    let poke = |h: u64| { let mut w = handle(h); w.u32(5); ok(b.call("t:Widget.poke", w.0)); };
    let heard = |e: &Events| std::mem::take(&mut *e.0.lock()).into_iter().map(|(id, args)| { b.release(handle_of(&args), false); id }).collect::<Vec<_>>();
    poke(first);
    assert_eq!((heard(&one), heard(&two)), (vec![1], vec![]));
    poke(second);
    assert_eq!((heard(&one), heard(&two)), (vec![], vec![1]));
    b.clear_sink(&(one.clone() as Arc<dyn Sink>));
    drop(one);
    poke(first);
    b.release(first, false);
    poke(second);
    assert_eq!(heard(&two), [1]);
    assert!(two.1.lock().is_empty(), "the other thread's handler is not this one's");
    let mut w = handle(second); w.0.extend_from_slice(&token);
    ok(b.call("t:Widget.offChanged", w.0));
    assert_eq!(*two.1.lock(), [1]);
    b.release(second, false);
}

#[test]
fn enum_values_past_the_table_flag_references_and_a_bad_map_entry() {
    let _g = SERIAL.lock();
    let b = bridge();
    let wid = handle_of(&ok(b.call("t:Widget.create", Vec::new())));
    let h = || handle(wid);
    // a value the table does not list: the case after the last, with the value, and it goes back the same way
    let mut w = h(); w.u8(1); w.u32(3); w.u32(7);
    ok(b.call("t:Widget.setMode", w.0));
    let mut want = 3u32.to_le_bytes().to_vec();
    want.extend_from_slice(&7u32.to_le_bytes());
    assert_eq!(ok(b.call("t:Widget.mode", h().0)), want);
    // IReference<[Flags] enum> is not PropertyValue's IReference<UInt32>
    let mut w = h(); w.u8(1); w.u32(6);
    ok(b.call("t:Widget.setFlags", w.0));
    assert_eq!(ok(b.call("t:Widget.mode", h().0)), [3u32.to_le_bytes(), 6u32.to_le_bytes()].concat());
    // the second key is not UTF-8: the map keeps what it had
    let before = ok(b.call("t:Widget.getProps", h().0));
    let mut w = h(); w.u64(2); w.str("x"); w.u32(7); w.u64(1); w.u8(0xff); w.u32(1);
    err(&b.call("t:Widget.setProps", w.0));
    assert_eq!(ok(b.call("t:Widget.getProps", h().0)), before);
    b.release(wid, false);
    drop(b);
    settle();
}

#[test]
fn a_collection_an_event_hands_over_stays_the_sources() {
    let _g = SERIAL.lock();
    let b = bridge();
    let live = LIVE_VIEWS.load(Ordering::SeqCst);
    let source = fake::view(fake::Obj::new("VectorView<StorageFile>", vec![("items", fake::V::Objs(Vec::new()))]), fake::IID_VIEW_FILES);
    let abi = Abi::Seq { kind: Seq::VectorView, iid: fake::IID_VIEW_FILES, of: Box::new(Abi::HString), own: None };
    for _ in 0..2 {
        let mut w = b.reply(Writer::default());
        b.event_arg(&abi, source as usize, &mut w).unwrap();
        assert_eq!(LIVE_VIEWS.load(Ordering::SeqCst), live + 1, "the event source still holds its reference");
    }
    // SAFETY: the reference `view` made.
    unsafe { fake::release(source) };
}
