//! The fake Win32 COM half of the fake runtime (`fake.rs`; tests and feature `winrt-fake`): ole32's
//! `CoCreateInstance` / `CoTaskMemAlloc` / `CoTaskMemFree` and the classic COM classes of the `shell` golden of
//! `lith bindgen winmd` (`tests/bindgen/winmd/golden/shell`, a Win32Metadata subset of `Windows.Win32.UI.Shell`) by the
//! slots and IIDs of its dispatch table: the Common Item Dialog `FileOpenDialog` (IFileOpenDialog ⊃ IFileDialog ⊃
//! IModalWindow; `Show` answers `HRESULT_FROM_WIN32(ERROR_CANCELLED)` when the title is "cancel", picks two files with
//! FOS_ALLOWMULTISELECT, else one named after the file name and the first filter's extension), `IShellItem`,
//! `IShellItemArray` and `TaskbarList` (ITaskbarList3 ⊃ 2 ⊃ 1, its calls logged in [`TASKBAR_LOG`]). Vtables are
//! IUnknown's three slots, then the interface's. Every object lives on the STA (the fake refuses any other thread with
//! `RPC_E_WRONG_THREAD`); [`LIVE_TASKMEM`] counts the strings handed to the caller and not yet freed.
#![allow(clippy::missing_safety_doc)]
use super::fake::{add_ref, obj_of, qi, release, view, Obj, V, RPC_E_WRONG_THREAD};
use super::sta::StaQueue;
use super::{Guid, Hresult, E_NOINTERFACE, E_POINTER, HRESULT_ERROR_CANCELLED, REGDB_E_CLASSNOTREG, S_OK};
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicIsize, Ordering};
use parking_lot::Mutex;
use std::sync::Arc;

// IIDs and CLSIDs as published in um/ShObjIdl_core.h (Windows SDK 10.0.22621), as the shell golden's table carries them.
pub const IID_MODAL_WINDOW: Guid = Guid::from_u128(0xb4db1657_70d7_485e_8e3e_6fcb5a5c1802);
pub const IID_FILE_DIALOG: Guid = Guid::from_u128(0x42f85136_db7e_439c_85f1_e4075d135fc8);
pub const IID_FILE_OPEN_DIALOG: Guid = Guid::from_u128(0xd57c7288_d4ad_4768_be02_9d969532d960);
pub const IID_SHELL_ITEM: Guid = Guid::from_u128(0x43826d1e_e718_42ee_bc55_a1e261c37bfe);
pub const IID_SHELL_ITEM_ARRAY: Guid = Guid::from_u128(0xb63ea76d_1f85_456f_a19c_48159efa858b);
pub const IID_TASKBAR_LIST: Guid = Guid::from_u128(0x56fdf342_fd6d_11d0_958a_006097c9a090);
pub const IID_TASKBAR_LIST2: Guid = Guid::from_u128(0x602d4995_b13a_429b_a66e_1935e44f4317);
pub const IID_TASKBAR_LIST3: Guid = Guid::from_u128(0xea1afb91_9e28_4b86_90e9_9e9f8a5eefaf);
pub const CLSID_FILE_OPEN_DIALOG: Guid = Guid::from_u128(0xdc1c5a9c_e88a_4dde_a5a1_60f82a20aef7);
pub const CLSID_TASKBAR_LIST: Guid = Guid::from_u128(0x56fdf344_fd6d_11d0_958a_006097c9a090);

const E_UNEXPECTED: Hresult = 0x8000_ffff_u32 as i32;
const E_INVALIDARG: Hresult = 0x8007_0057_u32 as i32;
const CLASS_E_NOAGGREGATION: Hresult = 0x8004_0110_u32 as i32;
/// FILEOPENDIALOGOPTIONS.FOS_ALLOWMULTISELECT.
const FOS_ALLOWMULTISELECT: u32 = 0x200;
const SIGDN_NORMALDISPLAY: i32 = 0;
const SIGDN_FILESYSPATH: i32 = 0x8005_8000_u32 as i32;

/// Strings allocated with the fake `CoTaskMemAlloc` and not yet given back.
pub static LIVE_TASKMEM: AtomicIsize = AtomicIsize::new(0);
/// What the fake TaskbarList was told, in order.
pub static TASKBAR_LOG: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn taskmem() -> &'static Mutex<HashMap<usize, Box<[u16]>>> {
    static M: std::sync::OnceLock<Mutex<HashMap<usize, Box<[u16]>>>> = std::sync::OnceLock::new();
    M.get_or_init(|| Mutex::new(HashMap::new()))
}
/// A NUL-terminated copy of `s` the caller frees with `CoTaskMemFree`.
fn task_string(s: &str) -> *mut u16 {
    let b: Box<[u16]> = s.encode_utf16().chain(std::iter::once(0)).collect();
    let p = b.as_ptr() as usize;
    taskmem().lock().insert(p, b);
    LIVE_TASKMEM.fetch_add(1, Ordering::SeqCst);
    p as *mut u16
}
unsafe extern "system" fn co_task_mem_free(p: *const c_void) {
    if p.is_null() { return; }
    assert!(taskmem().lock().remove(&(p as usize)).is_some(), "CoTaskMemFree of memory the fake never allocated (or twice)");
    LIVE_TASKMEM.fetch_sub(1, Ordering::SeqCst);
}
fn wide(p: *const u16) -> Option<String> {
    if p.is_null() { return None; }
    let mut n = 0;
    while unsafe { *p.add(n) } != 0 { n += 1; }
    Some(String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p, n) }))
}

/// The interfaces a fake COM class answers QueryInterface for (the first is its IUnknown).
pub fn interfaces(class: &str) -> &'static [Guid] {
    match class {
        "FileOpenDialog" => &[IID_FILE_OPEN_DIALOG, IID_FILE_DIALOG, IID_MODAL_WINDOW],
        "ShellItem" => &[IID_SHELL_ITEM],
        "ShellItemArray" => &[IID_SHELL_ITEM_ARRAY],
        "TaskbarList" => &[IID_TASKBAR_LIST3, IID_TASKBAR_LIST2, IID_TASKBAR_LIST],
        _ => &[],
    }
}

macro_rules! sta { () => { if !StaQueue::on_sta_thread() { return RPC_E_WRONG_THREAD; } }; }
macro_rules! out { ($o:expr, $v:expr) => {{ if $o.is_null() { return E_POINTER; } unsafe { *$o = $v; } S_OK }}; }
fn s(o: &Obj, k: &str) -> String { match o.get(k) { V::Str(s) => s, _ => String::new() } }
fn u(o: &Obj, k: &str) -> u32 { match o.get(k) { V::U32(v) => v, _ => 0 } }

// IModalWindow / IFileDialog / IFileOpenDialog
unsafe extern "system" fn d_show(p: *mut c_void, _owner: usize) -> Hresult {
    sta!();
    let d = obj_of(p);
    if s(&d, "title") == "cancel" { return HRESULT_ERROR_CANCELLED; }
    let items = if u(&d, "options") & FOS_ALLOWMULTISELECT != 0 {
        vec![item("C:\\Users\\me\\a.md"), item("C:\\Users\\me\\b.png")]
    } else {
        let ext = match d.get("types") { V::Strs(t) => t.first().and_then(|t| t.split('|').nth(1)).and_then(|spec| spec.split(';').next()).and_then(|x| x.strip_prefix('*')).unwrap_or("").to_owned(), _ => String::new() };
        let name = match s(&d, "fileName") { n if n.is_empty() => "picked".to_owned(), n => n };
        vec![item(&format!("C:\\Users\\me\\{name}{}", if ext.is_empty() { ".txt" } else { &ext }))]
    };
    d.set("results", V::Objs(items));
    S_OK
}
#[repr(C)]
struct FilterSpec { name: *const u16, spec: *const u16 }
unsafe extern "system" fn d_set_file_types(p: *mut c_void, n: u32, specs: *const FilterSpec) -> Hresult {
    sta!();
    if n > 0 && specs.is_null() { return E_POINTER; }
    let v = (0..n as usize).map(|i| { let f = unsafe { &*specs.add(i) }; format!("{}|{}", wide(f.name).unwrap_or_default(), wide(f.spec).unwrap_or_default()) }).collect();
    obj_of(p).set("types", V::Strs(v));
    S_OK
}
unsafe extern "system" fn d_set_options(p: *mut c_void, v: u32) -> Hresult { sta!(); obj_of(p).set("options", V::U32(v)); S_OK }
unsafe extern "system" fn d_get_options(p: *mut c_void, o: *mut u32) -> Hresult { sta!(); out!(o, u(&obj_of(p), "options")) }
unsafe extern "system" fn d_set_file_name(p: *mut c_void, v: *const u16) -> Hresult { sta!(); obj_of(p).set("fileName", V::Str(wide(v).unwrap_or_default())); S_OK }
unsafe extern "system" fn d_get_file_name(p: *mut c_void, o: *mut *mut u16) -> Hresult { sta!(); out!(o, task_string(&s(&obj_of(p), "fileName"))) }
unsafe extern "system" fn d_set_title(p: *mut c_void, v: *const u16) -> Hresult { sta!(); obj_of(p).set("title", V::Str(wide(v).unwrap_or_default())); S_OK }
unsafe extern "system" fn d_get_result(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    sta!();
    let V::Objs(items) = obj_of(p).get("results") else { return E_UNEXPECTED };
    out!(o, view(items[0].clone(), IID_SHELL_ITEM))
}
unsafe extern "system" fn d_set_client_guid(p: *mut c_void, g: *const Guid) -> Hresult {
    sta!();
    if g.is_null() { return E_POINTER; }
    obj_of(p).set("client", V::Str(unsafe { *g }.to_string()));
    S_OK
}
unsafe extern "system" fn d_get_results(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    sta!();
    let V::Objs(items) = obj_of(p).get("results") else { return E_UNEXPECTED };
    out!(o, view(Obj::new("ShellItemArray", vec![("items", V::Objs(items))]), IID_SHELL_ITEM_ARRAY))
}

// IShellItem / IShellItemArray
fn item(path: &str) -> Arc<Obj> { Obj::new("ShellItem", vec![("path", V::Str(path.to_owned()))]) }
unsafe extern "system" fn i_display_name(p: *mut c_void, sigdn: i32, o: *mut *mut u16) -> Hresult {
    sta!();
    let path = s(&obj_of(p), "path");
    match sigdn {
        SIGDN_FILESYSPATH => out!(o, task_string(&path)),
        SIGDN_NORMALDISPLAY => out!(o, task_string(path.rsplit('\\').next().unwrap_or(&path))),
        _ => E_INVALIDARG,
    }
}
unsafe extern "system" fn a_count(p: *mut c_void, o: *mut u32) -> Hresult {
    sta!();
    out!(o, match obj_of(p).get("items") { V::Objs(v) => v.len() as u32, _ => 0 })
}
unsafe extern "system" fn a_item_at(p: *mut c_void, i: u32, o: *mut *mut c_void) -> Hresult {
    sta!();
    let V::Objs(v) = obj_of(p).get("items") else { return E_UNEXPECTED };
    let Some(x) = v.get(i as usize) else { return E_INVALIDARG };
    out!(o, view(x.clone(), IID_SHELL_ITEM))
}

// ITaskbarList / 2 / 3
fn log(p: *mut c_void, what: String) -> Hresult {
    if !matches!(obj_of(p).get("init"), V::U32(1)) { return E_UNEXPECTED; }
    TASKBAR_LOG.lock().push(what);
    S_OK
}
unsafe extern "system" fn t_init(p: *mut c_void) -> Hresult { sta!(); obj_of(p).set("init", V::U32(1)); S_OK }
unsafe extern "system" fn t_fullscreen(p: *mut c_void, hwnd: usize, on: i32) -> Hresult { sta!(); log(p, format!("fullscreen {hwnd} {on}")) }
unsafe extern "system" fn t_progress(p: *mut c_void, hwnd: usize, done: u64, total: u64) -> Hresult { sta!(); log(p, format!("progress {hwnd} {done}/{total}")) }
unsafe extern "system" fn t_tooltip(p: *mut c_void, hwnd: usize, tip: *const u16) -> Hresult { sta!(); log(p, format!("tooltip {hwnd} {}", wide(tip).unwrap_or_else(|| "(null)".into()))) }
#[repr(C)]
struct Rect { left: i32, top: i32, right: i32, bottom: i32 }
unsafe extern "system" fn t_clip(p: *mut c_void, hwnd: usize, r: *const Rect) -> Hresult {
    sta!();
    if r.is_null() { return E_POINTER; }
    let r = unsafe { &*r };
    log(p, format!("clip {hwnd} {},{},{},{}", r.left, r.top, r.right, r.bottom))
}
unsafe extern "system" fn not_impl(_: *mut c_void) -> Hresult { E_INVALIDARG }

/// The fake COM vtables by IID (IUnknown's three slots first).
pub fn vtables(m: &mut HashMap<Guid, Vec<usize>>) {
    let n = not_impl as *const () as usize;
    let com = |slots: &[(usize, usize)], len: usize| -> Vec<usize> {
        let mut v = vec![qi as *const () as usize, add_ref as *const () as usize, release as *const () as usize];
        v.resize(len, n);
        for &(i, f) in slots { v[i] = f; }
        v
    };
    let dialog = com(&[(3, d_show as *const () as usize), (4, d_set_file_types as *const () as usize), (9, d_set_options as *const () as usize),
        (10, d_get_options as *const () as usize), (15, d_set_file_name as *const () as usize), (16, d_get_file_name as *const () as usize),
        (17, d_set_title as *const () as usize), (20, d_get_result as *const () as usize), (24, d_set_client_guid as *const () as usize),
        (27, d_get_results as *const () as usize)], 29);
    // IFileOpenDialog extends IFileDialog extends IModalWindow: one vtable serves all three
    for iid in [IID_FILE_OPEN_DIALOG, IID_FILE_DIALOG, IID_MODAL_WINDOW] { m.insert(iid, dialog.clone()); }
    m.insert(IID_SHELL_ITEM, com(&[(5, i_display_name as *const () as usize)], 8));
    m.insert(IID_SHELL_ITEM_ARRAY, com(&[(7, a_count as *const () as usize), (8, a_item_at as *const () as usize)], 10));
    let taskbar = com(&[(3, t_init as *const () as usize), (8, t_fullscreen as *const () as usize), (9, t_progress as *const () as usize),
        (19, t_tooltip as *const () as usize), (20, t_clip as *const () as usize)], 21);
    for iid in [IID_TASKBAR_LIST3, IID_TASKBAR_LIST2, IID_TASKBAR_LIST] { m.insert(iid, taskbar.clone()); }
}

// ---- ole32 ----

unsafe extern "system" fn co_create_instance(clsid: *const Guid, outer: *mut c_void, context: u32, iid: *const Guid, out: *mut *mut c_void) -> Hresult {
    if clsid.is_null() || iid.is_null() || out.is_null() { return E_POINTER; }
    unsafe { *out = std::ptr::null_mut() };
    if !outer.is_null() { return CLASS_E_NOAGGREGATION; }
    sta!();
    let (clsid, iid) = unsafe { (*clsid, *iid) };
    let obj = match clsid {
        CLSID_FILE_OPEN_DIALOG if context & 1 != 0 => Obj::new("FileOpenDialog", vec![]),
        CLSID_TASKBAR_LIST if context & 1 != 0 => Obj::new("TaskbarList", vec![]),
        _ => return REGDB_E_CLASSNOTREG,
    };
    if !interfaces(obj.class).contains(&iid) { return E_NOINTERFACE; }
    out!(out, view(obj, iid))
}

/// The fake ole32 entries of [`super::fake::API`].
pub const CO_CREATE_INSTANCE: unsafe extern "system" fn(*const Guid, *mut c_void, u32, *const Guid, *mut *mut c_void) -> Hresult = co_create_instance;
pub const CO_TASK_MEM_FREE: unsafe extern "system" fn(*const c_void) = co_task_mem_free;
