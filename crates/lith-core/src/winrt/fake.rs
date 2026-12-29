//! A fake combase and WinRT runtime (tests and feature `winrt-fake`): the real dispatcher (`bridge.rs`, `call.rs`) runs
//! against it on any host. It models the classes of the `storage` golden of `lith bindgen winmd`
//! (`tests/bindgen/winmd/golden/storage`: `FileOpenPicker` [STA], `StorageFile`, `IVector<String>`, the async
//! operations and their completion handlers, `IAsyncInfo`) by the slots and IIDs of its dispatch table, plus a test class
//! `Lith.Test.Widget` (floats, a float struct by value, `IMap`, `IIterable`, `IReference` through a fake
//! `PropertyValue`, a `TypedEventHandler` event, `E_ACCESSDENIED`, GUIDs). Unknown classes answer
//! `REGDB_E_CLASSNOTREG`. Every object is a set of interface views over one shared state; the counters let tests check
//! that every reference and HSTRING was given back. Async operations complete on another thread. Classic COM:
//! `fake_com.rs`.
#![allow(clippy::missing_safety_doc)]
use super::sta::StaQueue;
use super::sys::{Api, Hstring};
use super::{Guid, Hresult, E_ACCESSDENIED, E_FAIL, E_NOINTERFACE, E_POINTER, IID_IAGILE_OBJECT, IID_IUNKNOWN, REGDB_E_CLASSNOTREG, S_OK};
use crate::fake_support::{CallLog, Handles};
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::atomic::{AtomicIsize, AtomicU32, Ordering};
use parking_lot::Mutex;
use std::sync::{Arc, OnceLock};

pub const IID_IINSPECTABLE: Guid = Guid::from_u128(0xaf86e2e0_b12d_4c6a_9c5a_d7aa65101e90);
pub const IID_PICKER: Guid = Guid::from_u128(0x2ca8278a_12c5_4c5f_8977_94547793c241);
pub const IID_STORAGE_FILE: Guid = Guid::from_u128(0xfa3f6186_4214_428c_a64c_14c9ac7315ea);
pub const IID_STORAGE_ITEM: Guid = Guid::from_u128(0x4207a996_ca2f_42f7_bde8_8b10457a7f30);
pub const IID_FILE_STATICS: Guid = Guid::from_u128(0x5984c710_daf2_43c8_8bb4_a4d3eacfd03f);
pub const IID_VECTOR_STRING: Guid = Guid::from_u128(0x98b9acc1_4b56_532e_ac73_03d5291cca90);
pub const IID_OP_FILE: Guid = Guid::from_u128(0x5e52f8ce_aced_5a42_95b4_f674dd84885e);
pub const IID_OP_FILES: Guid = Guid::from_u128(0x03362e33_e413_5f29_97d0_48a4780935f9);
pub const IID_VIEW_FILES: Guid = Guid::from_u128(0x80646519_5e2a_595d_a8cd_2a24b4067f1b);
pub const IID_ACTION: Guid = Guid::from_u128(0x5a648006_843a_4da9_865b_9d26e5dfad7b);
pub const IID_ASYNC_INFO: Guid = super::bridge::IID_IASYNC_INFO;
pub const IID_PROPERTY_VALUE_STATICS: Guid = super::bridge::IID_IPROPERTY_VALUE_STATICS;
/// The test interfaces of `Lith.Test.Widget` (made-up IIDs; the test table names them).
pub const IID_WIDGET: Guid = Guid::from_u128(0x11111111_2222_3333_4444_555555555555);
pub const IID_MAP_STRING_I32: Guid = Guid::from_u128(0x11111111_2222_3333_4444_000000000001);
pub const IID_PAIRS_STRING_I32: Guid = Guid::from_u128(0x11111111_2222_3333_4444_000000000002);
pub const IID_ITERATOR_PAIRS: Guid = Guid::from_u128(0x11111111_2222_3333_4444_000000000003);
pub const IID_PAIR_STRING_I32: Guid = Guid::from_u128(0x11111111_2222_3333_4444_000000000004);
pub const IID_REFERENCE_I32: Guid = Guid::from_u128(0x11111111_2222_3333_4444_000000000005);
pub const IID_ITERABLE_STRING: Guid = Guid::from_u128(0x11111111_2222_3333_4444_000000000006);
pub const IID_ITERATOR_STRING: Guid = Guid::from_u128(0x11111111_2222_3333_4444_000000000007);

pub const RPC_E_WRONG_THREAD: Hresult = 0x8001_010e_u32 as i32;
const E_BOUNDS: Hresult = 0x8000_000b_u32 as i32;

pub static LIVE_STRINGS: AtomicIsize = AtomicIsize::new(0);
pub static LIVE_VIEWS: AtomicIsize = AtomicIsize::new(0);
/// The live views of each class, and the pickers whose last reference went away off the STA.
static LIVE_OF: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());
pub fn live_of(class: &str) -> usize { LIVE_OF.lock().iter().filter(|c| **c == class).count() }
pub static PICKERS_FREED_OFF_STA: AtomicIsize = AtomicIsize::new(0);
/// Run once by the next QueryInterface before it touches the object: what another thread does between the bridge taking an
/// object and using it. False: the object is gone (the query then fails instead of reading freed memory).
pub static ON_QUERY: Mutex<Option<Box<dyn FnOnce() -> bool + Send>>> = Mutex::new(None);
/// The next async operation completes only once this is answered (or its sender is gone).
pub static COMPLETE_AFTER: Mutex<Option<std::sync::mpsc::Receiver<()>>> = Mutex::new(None);
/// `RoGetActivationFactory` calls (the bridge caches agile factories).
static FACTORY_CALLS: Mutex<CallLog> = Mutex::new(CallLog::new());
pub fn factory_calls() -> usize { FACTORY_CALLS.lock().entries().len() }
/// The `error` of a fake operation that ends `AsyncStatus.Canceled`.
const CANCELED: i32 = 2;

// ---- HSTRING ----

unsafe extern "system" fn create_string(src: *const u16, len: u32, out: *mut Hstring) -> Hresult {
    if out.is_null() { return E_POINTER; }
    unsafe {
        *out = if len == 0 { std::ptr::null_mut() } else {
            LIVE_STRINGS.fetch_add(1, Ordering::SeqCst);
            Box::into_raw(Box::new(std::slice::from_raw_parts(src, len as usize).to_vec())).cast()
        };
    }
    S_OK
}
unsafe extern "system" fn delete_string(s: Hstring) -> Hresult {
    if !s.is_null() {
        LIVE_STRINGS.fetch_sub(1, Ordering::SeqCst);
        drop(unsafe { Box::from_raw(s.cast::<Vec<u16>>()) });
    }
    S_OK
}
unsafe extern "system" fn string_buffer(s: Hstring, len: *mut u32) -> *const u16 {
    if s.is_null() {
        if !len.is_null() { unsafe { *len = 0 }; }
        return [0u16].as_ptr();
    }
    let v = unsafe { &*s.cast::<Vec<u16>>() };
    if !len.is_null() { unsafe { *len = v.len() as u32 }; }
    v.as_ptr()
}
fn text(s: Hstring) -> String { let mut n = 0; let p = unsafe { string_buffer(s, &mut n) }; String::from_utf16_lossy(unsafe { std::slice::from_raw_parts(p, n as usize) }) }
fn hstring(s: &str) -> Hstring { let u: Vec<u16> = s.encode_utf16().collect(); let mut h = std::ptr::null_mut(); unsafe { create_string(u.as_ptr(), u.len() as u32, &mut h) }; h }

// ---- objects ----

/// One value of an object's state.
#[derive(Clone)]
pub enum V {
    Str(String),
    I32(i32),
    U32(u32),
    I64(i64),
    Strs(Vec<String>),
    Pairs(Vec<(String, i32)>),
    Obj(Arc<Obj>),
    Objs(Vec<Arc<Obj>>),
    Null,
}

pub struct Obj {
    pub class: &'static str,
    pub state: Mutex<HashMap<&'static str, V>>,
    handlers: Mutex<Handles<usize>>,
}
impl Obj {
    pub fn new(class: &'static str, state: Vec<(&'static str, V)>) -> Arc<Obj> { Arc::new(Obj { class, state: Mutex::new(state.into_iter().collect()), handlers: Mutex::default() }) }
    pub fn get(&self, k: &str) -> V { self.state.lock().get(k).cloned().unwrap_or(V::Null) }
    pub fn set(&self, k: &'static str, v: V) { self.state.lock().insert(k, v); }
    fn str(&self, k: &str) -> String { match self.get(k) { V::Str(s) => s, _ => String::new() } }
}

/// The interfaces a class answers QueryInterface for.
fn interfaces(class: &str) -> &'static [Guid] {
    match class {
        "Windows.Storage.Pickers.FileOpenPicker" => &[IID_PICKER],
        "Windows.Storage.StorageFile" => &[IID_STORAGE_FILE, IID_STORAGE_ITEM],
        "Vector<String>" => &[IID_VECTOR_STRING],
        "VectorView<StorageFile>" => &[IID_VIEW_FILES],
        "Op<StorageFile>" => &[IID_OP_FILE, IID_ASYNC_INFO],
        "Op<VectorView<StorageFile>>" => &[IID_OP_FILES, IID_ASYNC_INFO],
        "Action" => &[IID_ACTION, IID_ASYNC_INFO],
        "Lith.Test.Widget" => &[IID_WIDGET],
        "Map<String,Int32>" => &[IID_MAP_STRING_I32, IID_PAIRS_STRING_I32],
        "Iterator<Pair>" => &[IID_ITERATOR_PAIRS],
        "Pair<String,Int32>" => &[IID_PAIR_STRING_I32],
        "Reference<Int32>" => &[IID_REFERENCE_I32],
        "Iterable<String>" => &[IID_ITERABLE_STRING],
        "Iterator<String>" => &[IID_ITERATOR_STRING],
        "StorageFile.statics" => &[IID_FILE_STATICS],
        // an agile factory (the bridge caches it)
        "PropertyValue.statics" => &[IID_PROPERTY_VALUE_STATICS, IID_IAGILE_OBJECT],
        _ => super::fake_com::interfaces(class),
    }
}

#[repr(C)]
pub struct View {
    vtbl: *const usize,
    refs: AtomicU32,
    pub obj: Arc<Obj>,
    iid: Guid,
}

/// A new view (one reference) of `obj` as interface `iid` (IUnknown / IInspectable: its first interface).
pub fn view(obj: Arc<Obj>, iid: Guid) -> *mut c_void {
    let vt = vtables().get(&iid).expect("a fake interface");
    LIVE_VIEWS.fetch_add(1, Ordering::SeqCst);
    LIVE_OF.lock().push(obj.class);
    Box::into_raw(Box::new(View { vtbl: vt.as_ptr(), refs: AtomicU32::new(1), obj, iid })).cast()
}
pub fn obj_of(p: *mut c_void) -> Arc<Obj> { unsafe { (*p.cast::<View>()).obj.clone() } }
fn this(p: *mut c_void) -> &'static View { unsafe { &*p.cast::<View>() } }

pub(super) unsafe extern "system" fn qi(p: *mut c_void, iid: *const Guid, out: *mut *mut c_void) -> Hresult {
    if out.is_null() || iid.is_null() { return E_POINTER; }
    let hook = ON_QUERY.lock().take();
    if hook.is_some_and(|hook| !hook()) {
        unsafe { *out = std::ptr::null_mut() };
        return E_FAIL;
    }
    let v = this(p);
    let iid = unsafe { *iid };
    let ifaces = interfaces(v.obj.class);
    let target = if iid == IID_IUNKNOWN || iid == IID_IINSPECTABLE { ifaces[0] } else { iid };
    if !ifaces.contains(&target) {
        unsafe { *out = std::ptr::null_mut() };
        return E_NOINTERFACE;
    }
    unsafe { *out = view(v.obj.clone(), target) };
    S_OK
}
pub(super) unsafe extern "system" fn add_ref(p: *mut c_void) -> u32 { this(p).refs.fetch_add(1, Ordering::SeqCst) + 1 }
pub(super) unsafe extern "system" fn release(p: *mut c_void) -> u32 {
    let left = this(p).refs.fetch_sub(1, Ordering::SeqCst) - 1;
    if left == 0 {
        LIVE_VIEWS.fetch_sub(1, Ordering::SeqCst);
        let class = this(p).obj.class;
        let mut live = LIVE_OF.lock();
        let at = live.iter().position(|c| *c == class).expect("a live view");
        live.swap_remove(at);
        drop(live);
        if class == "Windows.Storage.Pickers.FileOpenPicker" && !StaQueue::on_sta_thread() { PICKERS_FREED_OFF_STA.fetch_add(1, Ordering::SeqCst); }
        drop(unsafe { Box::from_raw(p.cast::<View>()) });
    }
    left
}
unsafe extern "system" fn not_impl(_: *mut c_void) -> Hresult { E_FAIL }

macro_rules! out { ($o:expr, $v:expr) => {{ if $o.is_null() { return E_POINTER; } unsafe { *$o = $v; } S_OK }}; }

fn sta_only() -> Option<Hresult> { if StaQueue::on_sta_thread() { None } else { Some(RPC_E_WRONG_THREAD) } }

// FileOpenPicker [STA]
unsafe extern "system" fn picker_get_i32_view(p: *mut c_void, o: *mut i32) -> Hresult { if let Some(e) = sta_only() { return e; } out!(o, match this(p).obj.get("viewMode") { V::I32(v) => v, _ => 0 }) }
unsafe extern "system" fn picker_put_view(p: *mut c_void, v: i32) -> Hresult { if let Some(e) = sta_only() { return e; } this(p).obj.set("viewMode", V::I32(v)); S_OK }
unsafe extern "system" fn picker_get_location(p: *mut c_void, o: *mut i32) -> Hresult { if let Some(e) = sta_only() { return e; } out!(o, match this(p).obj.get("location") { V::I32(v) => v, _ => 0 }) }
unsafe extern "system" fn picker_put_location(p: *mut c_void, v: i32) -> Hresult { if let Some(e) = sta_only() { return e; } this(p).obj.set("location", V::I32(v)); S_OK }
unsafe extern "system" fn picker_get_commit(p: *mut c_void, o: *mut Hstring) -> Hresult { if let Some(e) = sta_only() { return e; } out!(o, hstring(&this(p).obj.str("commit"))) }
unsafe extern "system" fn picker_put_commit(p: *mut c_void, v: Hstring) -> Hresult { if let Some(e) = sta_only() { return e; } this(p).obj.set("commit", V::Str(text(v))); S_OK }
unsafe extern "system" fn picker_get_filter(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    if let Some(e) = sta_only() { return e; }
    let V::Obj(v) = this(p).obj.get("filter") else { return E_FAIL };
    out!(o, view(v, IID_VECTOR_STRING))
}
fn file(path: &str) -> Arc<Obj> {
    let name = path.rsplit('/').next().unwrap_or(path).to_owned();
    let ext = name.rfind('.').map(|i| name[i..].to_owned()).unwrap_or_default();
    Obj::new("Windows.Storage.StorageFile", vec![("name", V::Str(name)), ("path", V::Str(path.to_owned())), ("type", V::Str(ext)),
        ("content", V::Str("text/plain".into())), ("attributes", V::U32(32)), ("created", V::I64(132_000_000_000_000_000))])
}
/// An async operation that completes on another thread with `result` (or `error`).
fn op(class: &'static str, result: V, error: Hresult) -> Arc<Obj> {
    Obj::new(class, vec![("result", result), ("error", V::I32(error)), ("status", V::I32(0))])
}
unsafe extern "system" fn picker_pick_single(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    if let Some(e) = sta_only() { return e; }
    let cancel = this(p).obj.str("commit") == "cancel";
    out!(o, view(op("Op<StorageFile>", if cancel { V::Null } else { V::Obj(file("C:/Users/me/picked.txt")) }, 0), IID_OP_FILE))
}
unsafe extern "system" fn picker_pick_multiple(_p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    if let Some(e) = sta_only() { return e; }
    let files = Obj::new("VectorView<StorageFile>", vec![("items", V::Objs(vec![file("C:/a.md"), file("C:/b.png")]))]);
    out!(o, view(op("Op<VectorView<StorageFile>>", V::Obj(files), 0), IID_OP_FILES))
}

// StorageFile
unsafe extern "system" fn file_type(p: *mut c_void, o: *mut Hstring) -> Hresult { out!(o, hstring(&this(p).obj.str("type"))) }
unsafe extern "system" fn file_content(p: *mut c_void, o: *mut Hstring) -> Hresult { out!(o, hstring(&this(p).obj.str("content"))) }
unsafe extern "system" fn file_name(p: *mut c_void, o: *mut Hstring) -> Hresult { out!(o, hstring(&this(p).obj.str("name"))) }
unsafe extern "system" fn file_path(p: *mut c_void, o: *mut Hstring) -> Hresult { out!(o, hstring(&this(p).obj.str("path"))) }
unsafe extern "system" fn file_attributes(p: *mut c_void, o: *mut u32) -> Hresult { out!(o, match this(p).obj.get("attributes") { V::U32(v) => v, _ => 0 }) }
unsafe extern "system" fn file_created(p: *mut c_void, o: *mut i64) -> Hresult { out!(o, match this(p).obj.get("created") { V::I64(v) => v, _ => 0 }) }
unsafe extern "system" fn file_delete(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    let gone = matches!(this(p).obj.get("deleted"), V::I32(1));
    this(p).obj.set("deleted", V::I32(1));
    out!(o, view(op("Action", V::Null, if gone { E_FAIL } else { 0 }), IID_ACTION))
}
unsafe extern "system" fn file_from_path(_p: *mut c_void, path: Hstring, o: *mut *mut c_void) -> Hresult {
    let path = text(path);
    let (result, error) = match path.as_str() {
        p if p.starts_with("C:/Windows/") => (V::Null, E_ACCESSDENIED),
        "C:/cancel" => (V::Null, CANCELED),
        "C:/cancelled-error" => (V::Null, super::HRESULT_ERROR_CANCELLED),
        _ => (V::Obj(file(&path)), 0),
    };
    out!(o, view(op("Op<StorageFile>", result, error), IID_OP_FILE))
}

// IVector<String> / IVectorView<StorageFile>
unsafe extern "system" fn vec_size(p: *mut c_void, o: *mut u32) -> Hresult {
    out!(o, match this(p).obj.get("items") { V::Strs(v) => v.len() as u32, V::Objs(v) => v.len() as u32, _ => 0 })
}
unsafe extern "system" fn vec_get_many(p: *mut c_void, start: u32, cap: u32, items: *mut usize, o: *mut u32) -> Hresult {
    let words: Vec<usize> = match this(p).obj.get("items") {
        V::Strs(v) => v.iter().skip(start as usize).take(cap as usize).map(|s| hstring(s) as usize).collect(),
        V::Objs(v) => v.iter().skip(start as usize).take(cap as usize).map(|x| view(x.clone(), interfaces(x.class)[0]) as usize).collect(),
        _ => Vec::new(),
    };
    for (i, w) in words.iter().enumerate() { unsafe { *items.add(i) = *w }; }
    out!(o, words.len() as u32)
}
unsafe extern "system" fn vec_replace_all(p: *mut c_void, n: u32, items: *const Hstring) -> Hresult {
    let v = (0..n as usize).map(|i| text(unsafe { *items.add(i) })).collect();
    this(p).obj.set("items", V::Strs(v));
    S_OK
}

// IAsyncOperation<T> / IAsyncAction / IAsyncInfo
unsafe extern "system" fn op_put_completed(p: *mut c_void, handler: *mut c_void) -> Hresult {
    unsafe { super::sys::add_ref(handler) };
    let obj = this(p).obj.clone();
    let me = view(obj.clone(), this(p).iid) as usize;
    let gate = COMPLETE_AFTER.lock().take();
    let handler = handler as usize;
    std::thread::spawn(move || {
        if let Some(gate) = gate { let _ = gate.recv(); }
        let status = match obj.get("error") { V::I32(CANCELED) => 2, V::I32(e) if e < 0 => 3, _ => 1 };
        obj.set("status", V::I32(status));
        let h = handler as *mut c_void;
        let invoke: unsafe extern "system" fn(*mut c_void, usize, usize) -> Hresult = unsafe { std::mem::transmute(super::call::slot(h, 3)) };
        unsafe { invoke(h, me, status as usize) };
        unsafe { super::sys::release(h) };
        unsafe { release(me as *mut c_void) };
    });
    S_OK
}
unsafe extern "system" fn op_get_results(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    let obj = &this(p).obj;
    if let V::I32(e) = obj.get("error") { if e < 0 { return e; } }
    out!(o, match obj.get("result") { V::Obj(x) => view(x.clone(), interfaces(x.class)[0]), _ => std::ptr::null_mut() })
}
unsafe extern "system" fn action_get_results(p: *mut c_void) -> Hresult { match this(p).obj.get("error") { V::I32(e) if e < 0 => e, _ => S_OK } }
unsafe extern "system" fn info_error(p: *mut c_void, o: *mut Hresult) -> Hresult { out!(o, match this(p).obj.get("error") { V::I32(e) => e, _ => 0 }) }

// Lith.Test.Widget
unsafe extern "system" fn w_scale(_p: *mut c_void, x: f64, y: f32, z: i32, o: *mut f64) -> Hresult { out!(o, x * y as f64 + z as f64) }
#[repr(C)]
#[derive(Clone, Copy)]
pub struct Point { pub x: f32, pub y: f32 }
unsafe extern "system" fn w_shift(_p: *mut c_void, pt: Point, by: f32, o: *mut Point) -> Hresult { out!(o, Point { x: pt.x + by, y: pt.y - by }) }
unsafe extern "system" fn w_props(p: *mut c_void, o: *mut *mut c_void) -> Hresult { let V::Obj(m) = this(p).obj.get("props") else { return E_FAIL }; out!(o, view(m, IID_MAP_STRING_I32)) }
unsafe extern "system" fn w_limit(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    out!(o, match this(p).obj.get("limit") { V::I32(v) => view(Obj::new("Reference<Int32>", vec![("value", V::I32(v))]), IID_REFERENCE_I32), _ => std::ptr::null_mut() })
}
unsafe extern "system" fn w_put_limit(p: *mut c_void, r: *mut c_void) -> Hresult {
    let v = if r.is_null() { V::Null } else { obj_of(r).get("value") };
    this(p).obj.set("limit", v);
    S_OK
}
unsafe extern "system" fn w_add_changed(p: *mut c_void, h: *mut c_void, o: *mut i64) -> Hresult {
    unsafe { super::sys::add_ref(h) };
    let obj = &this(p).obj;
    let token = obj.handlers.lock().insert(h as usize);
    out!(o, token as i64)
}
unsafe extern "system" fn w_remove_changed(p: *mut c_void, token: i64) -> Hresult {
    let handler = this(p).obj.handlers.lock().remove(token as usize);
    if let Some(h) = handler { unsafe { super::sys::release(h as *mut c_void) }; }
    S_OK
}
/// Raises `Changed(sender = this widget, args = null)` with `code` stored for the handler to read.
unsafe extern "system" fn w_poke(p: *mut c_void, code: i32) -> Hresult {
    let obj = this(p).obj.clone();
    obj.set("code", V::I32(code));
    // A callback may revoke itself or another handler during dispatch.
    let handlers: Vec<_> = obj.handlers.lock().iter().map(|&h| {
        let h = h as *mut c_void;
        unsafe { super::sys::add_ref(h) };
        h
    }).collect();
    for h in handlers {
        let invoke: unsafe extern "system" fn(*mut c_void, usize, usize) -> Hresult = unsafe { std::mem::transmute(super::call::slot(h, 3)) };
        let sender = view(obj.clone(), IID_WIDGET);
        unsafe { invoke(h, sender as usize, 0) };
        unsafe { release(sender); super::sys::release(h); }
    }
    S_OK
}
unsafe extern "system" fn w_secret(_p: *mut c_void, _o: *mut Hstring) -> Hresult { E_ACCESSDENIED }
unsafe extern "system" fn w_id(_p: *mut c_void, o: *mut Guid) -> Hresult { out!(o, IID_WIDGET) }
unsafe extern "system" fn w_same(_p: *mut c_void, g: Guid, o: *mut u8) -> Hresult { out!(o, (g == IID_WIDGET) as u8) }
unsafe extern "system" fn w_tags(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    let tags = match this(p).obj.get("tags") { V::Strs(v) => v, _ => Vec::new() };
    out!(o, view(Obj::new("Iterable<String>", vec![("items", V::Strs(tags))]), IID_ITERABLE_STRING))
}
/// `"me"`: this widget; `"files"`: a view of two files; anything else: a null object (an optional result).
unsafe extern "system" fn w_find(p: *mut c_void, name: Hstring, o: *mut *mut c_void) -> Hresult {
    if text(name) == "files" {
        let files = Obj::new("VectorView<StorageFile>", vec![("items", V::Objs(vec![file("C:/a.md"), file("C:/b.png")]))]);
        return out!(o, view(files, IID_VIEW_FILES));
    }
    out!(o, if text(name) == "me" { view(this(p).obj.clone(), IID_WIDGET) } else { std::ptr::null_mut() })
}
unsafe fn at_slot<F: Copy>(p: *mut c_void, n: usize) -> F { std::mem::transmute_copy(&super::call::slot(p, n)) }
/// Joins an `IIterable<String>` (lith-core's own collection) with "," through `First` / `HasCurrent` / `Current` /
/// `MoveNext`, as WinRT code walks one.
unsafe extern "system" fn w_join(_p: *mut c_void, items: *mut c_void, o: *mut Hstring) -> Hresult {
    let parts = unsafe {
        let first: unsafe extern "system" fn(*mut c_void, *mut *mut c_void) -> Hresult = at_slot(items, 6);
        let mut it = std::ptr::null_mut();
        let hr = first(items, &mut it);
        if hr < 0 { return hr; }
        let current: unsafe extern "system" fn(*mut c_void, *mut Hstring) -> Hresult = at_slot(it, 6);
        let has: unsafe extern "system" fn(*mut c_void, *mut u8) -> Hresult = at_slot(it, 7);
        let next: unsafe extern "system" fn(*mut c_void, *mut u8) -> Hresult = at_slot(it, 8);
        let mut parts = Vec::new();
        let mut more = 0u8;
        has(it, &mut more);
        while more != 0 {
            let mut h = std::ptr::null_mut();
            current(it, &mut h);
            parts.push(text(h));
            delete_string(h);
            next(it, &mut more);
        }
        super::sys::release(it);
        parts
    };
    out!(o, hstring(&parts.join(",")))
}
/// Sums an `IVectorView<Int32>` by `Size` / `GetAt`, and records `IndexOf(7)`.
unsafe extern "system" fn w_sum(p: *mut c_void, v: *mut c_void, o: *mut i32) -> Hresult {
    let sum = unsafe {
        let get_at: unsafe extern "system" fn(*mut c_void, u32, *mut i32) -> Hresult = at_slot(v, 6);
        let size: unsafe extern "system" fn(*mut c_void, *mut u32) -> Hresult = at_slot(v, 7);
        let index_of: unsafe extern "system" fn(*mut c_void, i32, *mut u32, *mut u8) -> Hresult = at_slot(v, 8);
        let mut n = 0;
        size(v, &mut n);
        let mut sum = 0;
        for i in 0..n {
            let mut x = 0;
            get_at(v, i, &mut x);
            sum += x;
        }
        let (mut at, mut found) = (0u32, 0u8);
        index_of(v, 7, &mut at, &mut found);
        this(p).obj.set("index7", if found != 0 { V::U32(at) } else { V::Null });
        sum
    };
    out!(o, sum)
}
/// `put_Mode(IReference<Mode>)`: reads the box's value (lith-core's own `IReference<enum>`).
unsafe extern "system" fn w_put_mode(p: *mut c_void, r: *mut c_void) -> Hresult {
    let v = if r.is_null() { V::Null } else {
        let get: unsafe extern "system" fn(*mut c_void, *mut i32) -> Hresult = unsafe { at_slot(r, 6) };
        let mut x = 0;
        let hr = unsafe { get(r, &mut x) };
        if hr < 0 { return hr; }
        V::I32(x)
    };
    this(p).obj.set("mode", v);
    S_OK
}
unsafe extern "system" fn w_mode(p: *mut c_void, o: *mut i32) -> Hresult { out!(o, match this(p).obj.get("mode") { V::I32(v) => v, _ => 0 }) }
// IMap<String, Int32> / IIterable<IKeyValuePair> / IIterator / IKeyValuePair
unsafe extern "system" fn map_clear(p: *mut c_void) -> Hresult { this(p).obj.set("pairs", V::Pairs(Vec::new())); S_OK }
unsafe extern "system" fn map_insert(p: *mut c_void, k: Hstring, v: i32, o: *mut u8) -> Hresult {
    let obj = &this(p).obj;
    let mut ps = match obj.get("pairs") { V::Pairs(v) => v, _ => Vec::new() };
    let k = text(k);
    let had = ps.iter().any(|x| x.0 == k);
    ps.retain(|x| x.0 != k);
    ps.push((k, v));
    obj.set("pairs", V::Pairs(ps));
    out!(o, had as u8)
}
unsafe extern "system" fn map_first(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    let ps = this(p).obj.get("pairs");
    out!(o, view(Obj::new("Iterator<Pair>", vec![("pairs", ps), ("at", V::U32(0))]), IID_ITERATOR_PAIRS))
}
fn at(o: &Obj) -> usize { match o.get("at") { V::U32(v) => v as usize, _ => 0 } }
unsafe extern "system" fn pairs_current(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    let obj = &this(p).obj;
    let V::Pairs(ps) = obj.get("pairs") else { return E_BOUNDS };
    let Some((k, v)) = ps.get(at(obj)).cloned() else { return E_BOUNDS };
    out!(o, view(Obj::new("Pair<String,Int32>", vec![("key", V::Str(k)), ("value", V::I32(v))]), IID_PAIR_STRING_I32))
}
unsafe extern "system" fn pairs_has(p: *mut c_void, o: *mut u8) -> Hresult {
    let obj = &this(p).obj;
    out!(o, matches!(obj.get("pairs"), V::Pairs(ps) if at(obj) < ps.len()) as u8)
}
unsafe extern "system" fn pairs_next(p: *mut c_void, o: *mut u8) -> Hresult {
    let obj = &this(p).obj;
    obj.set("at", V::U32(at(obj) as u32 + 1));
    unsafe { pairs_has(p, o) }
}
unsafe extern "system" fn pair_key(p: *mut c_void, o: *mut Hstring) -> Hresult { out!(o, hstring(&this(p).obj.str("key"))) }
unsafe extern "system" fn pair_value(p: *mut c_void, o: *mut i32) -> Hresult { out!(o, match this(p).obj.get("value") { V::I32(v) => v, _ => 0 }) }
unsafe extern "system" fn ref_value(p: *mut c_void, o: *mut i32) -> Hresult { out!(o, match this(p).obj.get("value") { V::I32(v) => v, _ => 0 }) }
// IIterable<String> / IIterator<String>.GetMany
unsafe extern "system" fn strings_first(p: *mut c_void, o: *mut *mut c_void) -> Hresult {
    let items = this(p).obj.get("items");
    out!(o, view(Obj::new("Iterator<String>", vec![("items", items), ("at", V::U32(0))]), IID_ITERATOR_STRING))
}
unsafe extern "system" fn strings_get_many(p: *mut c_void, cap: u32, items: *mut Hstring, o: *mut u32) -> Hresult {
    let obj = &this(p).obj;
    let V::Strs(all) = obj.get("items") else { return E_FAIL };
    let from = at(obj);
    let take: Vec<_> = all.iter().skip(from).take(cap as usize).collect();
    for (i, s) in take.iter().enumerate() { unsafe { *items.add(i) = hstring(s) }; }
    obj.set("at", V::U32((from + take.len()) as u32));
    out!(o, take.len() as u32)
}
// PropertyValue statics: CreateInt32 (slot 10)
unsafe extern "system" fn pv_create_i32(_p: *mut c_void, v: i32, o: *mut *mut c_void) -> Hresult {
    out!(o, view(Obj::new("Reference<Int32>", vec![("value", V::I32(v))]), IID_REFERENCE_I32))
}

fn vtables() -> &'static HashMap<Guid, Vec<usize>> {
    static VT: OnceLock<HashMap<Guid, Vec<usize>>> = OnceLock::new();
    VT.get_or_init(|| {
        let base = |slots: &[usize]| -> Vec<usize> {
            let mut v = vec![qi as *const () as usize, add_ref as *const () as usize, release as *const () as usize, not_impl as *const () as usize, not_impl as *const () as usize, not_impl as *const () as usize];
            v.extend_from_slice(slots);
            v.resize(v.len().max(20), not_impl as *const () as usize);
            v
        };
        let n = not_impl as *const () as usize;
        let mut m = HashMap::new();
        m.insert(IID_PICKER, base(&[picker_get_i32_view as *const () as usize, picker_put_view as *const () as usize, picker_get_location as *const () as usize, picker_put_location as *const () as usize,
            picker_get_commit as *const () as usize, picker_put_commit as *const () as usize, picker_get_filter as *const () as usize, picker_pick_single as *const () as usize, picker_pick_multiple as *const () as usize]));
        m.insert(IID_STORAGE_FILE, base(&[file_type as *const () as usize, file_content as *const () as usize]));
        m.insert(IID_STORAGE_ITEM, base(&[file_name as *const () as usize, file_path as *const () as usize, file_attributes as *const () as usize, file_created as *const () as usize, file_delete as *const () as usize]));
        m.insert(IID_FILE_STATICS, base(&[file_from_path as *const () as usize]));
        m.insert(IID_VECTOR_STRING, base(&[n, vec_size as *const () as usize, n, n, n, n, n, n, n, n, vec_get_many as *const () as usize, vec_replace_all as *const () as usize]));
        m.insert(IID_VIEW_FILES, base(&[n, vec_size as *const () as usize, n, vec_get_many as *const () as usize]));
        for iid in [IID_OP_FILE, IID_OP_FILES] {
            m.insert(iid, base(&[op_put_completed as *const () as usize, n, op_get_results as *const () as usize]));
        }
        m.insert(IID_ACTION, base(&[op_put_completed as *const () as usize, n, action_get_results as *const () as usize]));
        m.insert(IID_ASYNC_INFO, base(&[n, n, info_error as *const () as usize]));
        m.insert(IID_WIDGET, base(&[w_scale as *const () as usize, w_shift as *const () as usize, w_props as *const () as usize, w_limit as *const () as usize, w_put_limit as *const () as usize,
            w_add_changed as *const () as usize, w_remove_changed as *const () as usize, w_poke as *const () as usize, w_secret as *const () as usize, w_id as *const () as usize, w_same as *const () as usize, w_tags as *const () as usize,
            w_find as *const () as usize, w_join as *const () as usize, w_sum as *const () as usize, w_put_mode as *const () as usize, w_mode as *const () as usize]));
        m.insert(IID_IAGILE_OBJECT, base(&[]));
        m.insert(IID_MAP_STRING_I32, base(&[n, n, n, n, map_insert as *const () as usize, n, map_clear as *const () as usize]));
        m.insert(IID_PAIRS_STRING_I32, base(&[map_first as *const () as usize]));
        m.insert(IID_ITERATOR_PAIRS, base(&[pairs_current as *const () as usize, pairs_has as *const () as usize, pairs_next as *const () as usize]));
        m.insert(IID_PAIR_STRING_I32, base(&[pair_key as *const () as usize, pair_value as *const () as usize]));
        m.insert(IID_REFERENCE_I32, base(&[ref_value as *const () as usize]));
        m.insert(IID_ITERABLE_STRING, base(&[strings_first as *const () as usize]));
        m.insert(IID_ITERATOR_STRING, base(&[n, n, n, strings_get_many as *const () as usize]));
        m.insert(IID_PROPERTY_VALUE_STATICS, base(&[n, n, n, n, pv_create_i32 as *const () as usize]));
        super::fake_com::vtables(&mut m);
        m
    })
}

// ---- combase ----

unsafe extern "system" fn activate_instance(class: Hstring, out: *mut *mut c_void) -> Hresult {
    let obj = match text(class).as_str() {
        "Windows.Storage.Pickers.FileOpenPicker" => {
            if let Some(e) = sta_only() { return e; }
            Obj::new("Windows.Storage.Pickers.FileOpenPicker", vec![("viewMode", V::I32(0)), ("location", V::I32(999)),
                ("filter", V::Obj(Obj::new("Vector<String>", vec![("items", V::Strs(vec![]))])))])
        }
        "Lith.Test.Widget" => Obj::new("Lith.Test.Widget", vec![
            ("props", V::Obj(Obj::new("Map<String,Int32>", vec![("pairs", V::Pairs(vec![("a".into(), 1), ("b".into(), 2)]))]))),
            ("tags", V::Strs((0..70).map(|i| format!("t{i}")).collect())),
        ]),
        _ => return REGDB_E_CLASSNOTREG,
    };
    out!(out, view(obj.clone(), interfaces(obj.class)[0]))
}

unsafe extern "system" fn get_activation_factory(class: Hstring, iid: *const Guid, out: *mut *mut c_void) -> Hresult {
    let iid = unsafe { *iid };
    let name = text(class);
    FACTORY_CALLS.lock().record(name.clone());
    let (class, ok) = match name.as_str() {
        "Windows.Storage.StorageFile" => ("StorageFile.statics", iid == IID_FILE_STATICS),
        "Windows.Foundation.PropertyValue" => ("PropertyValue.statics", iid == IID_PROPERTY_VALUE_STATICS),
        // like the clipboard: CO_E_NOT_SUPPORTED_IN_MTA away from the STA
        "Lith.Test.Apartment" if sta_only().is_some() => return 0x8000_001D_u32 as i32,
        "Lith.Test.Apartment" => ("Lith.Test.Widget", iid == IID_WIDGET),
        _ => return REGDB_E_CLASSNOTREG,
    };
    if !ok { return E_NOINTERFACE; }
    out!(out, view(Obj::new(class, vec![]), iid))
}

fn enter_mta() -> super::wire::Result<()> { Ok(()) }

/// The fake combase.
pub const API: Api = Api {
    activate_instance, get_activation_factory, create_string, delete_string, string_buffer, enter_mta,
    co_create_instance: super::fake_com::CO_CREATE_INSTANCE, co_task_mem_free: super::fake_com::CO_TASK_MEM_FREE,
};
