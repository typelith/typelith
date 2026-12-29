//! lith-core's own WinRT objects, passed where a method takes an interface the program has no object for:
//!
//! - [`Collection`]: a TypeScript array passed as `IIterable<T>` / `IVectorView<T>` / `IVector<T>`. One object with three
//!   static vtables (COM multiple-interface layout: the interface pointers are the three leading vtable fields, the
//!   identity is the first); it answers QueryInterface for `IUnknown`, `IInspectable`, `IAgileObject` and the three PIIDs
//!   the generator wrote (`impl`). `First` returns an [`Iter`] (`IIterator<T>`, its own PIID). It is a snapshot: `IVector`'s
//!   mutating methods answer `E_NOTIMPL`. `IndexOf` compares integer-like elements, strings and object pointers;
//!   for float, GUID and struct elements (passed in registers the static vtable cannot read) it answers `E_NOTIMPL`.
//! - [`Boxed`]: an `IReference<T>` argument whose `T` (an enum, a struct) `PropertyValue` has no factory for: `get_Value`
//!   copies the value.
//!
//! Elements are owned by the object ([`Items`]): plain values as bytes, strings as UTF-16 (a new HSTRING per hand-out:
//! the caller owns an `[out]` HSTRING), objects as one reference each (AddRef'd per hand-out). Reference counts are
//! atomic and the objects agile: WinRT may use them from any thread while they live.
use super::sys::{self, Api, Hstring};
use super::{Guid, Hresult, E_NOINTERFACE, E_POINTER, IID_IAGILE_OBJECT, IID_IUNKNOWN, S_OK};
use std::ffi::c_void;
use super::RefCount;
use std::sync::atomic::{AtomicUsize, Ordering};

pub const IID_IINSPECTABLE: Guid = Guid::from_u128(0xaf86e2e0_b12d_4c6a_9c5a_d7aa65101e90);
pub const E_NOTIMPL: Hresult = 0x8000_4001_u32 as i32;
pub const E_BOUNDS: Hresult = 0x8000_000b_u32 as i32;

/// Live objects of this module (tests: every reference was given back).
#[cfg(any(test, feature = "winrt-fake"))]
pub static LIVE: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(0);
fn born() {
    #[cfg(any(test, feature = "winrt-fake"))]
    LIVE.fetch_add(1, Ordering::SeqCst);
}
fn died() {
    #[cfg(any(test, feature = "winrt-fake"))]
    LIVE.fetch_sub(1, Ordering::SeqCst);
}

/// How an element is held and handed out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// `size` bytes copied as they are (scalars, enums, GUIDs, structs without strings); `word`: passed by value in an
    /// integer register (so `IndexOf` can read it).
    Plain { size: usize, word: bool },
    HString,
    Object,
}

/// The elements of a [`Collection`] or the value of a [`Boxed`].
pub struct Items {
    api: Api,
    kind: Kind,
    plain: Vec<u8>,
    strings: Vec<Vec<u16>>,
    /// One reference each, released on drop.
    objects: Vec<usize>,
}

impl Items {
    pub fn new(api: Api, kind: Kind) -> Items { Items { api, kind, plain: Vec::new(), strings: Vec::new(), objects: Vec::new() } }
    pub fn kind(&self) -> Kind { self.kind }
    pub fn push_plain(&mut self, bytes: &[u8]) { self.plain.extend_from_slice(bytes); }
    pub fn push_string(&mut self, units: Vec<u16>) { self.strings.push(units); }
    /// Takes over one reference of `p` (a live interface pointer).
    pub fn push_object(&mut self, p: *mut c_void) { self.objects.push(p as usize); }
    pub fn len(&self) -> usize {
        match self.kind {
            Kind::Plain { size, .. } => self.plain.len() / size.max(1),
            Kind::HString => self.strings.len(),
            Kind::Object => self.objects.len(),
        }
    }
    pub fn is_empty(&self) -> bool { self.len() == 0 }
    fn stride(&self) -> usize {
        match self.kind {
            Kind::Plain { size, .. } => size,
            _ => std::mem::size_of::<usize>(),
        }
    }

    /// Writes element `i` to `out` as an `[out]` value the caller owns.
    ///
    /// # Safety
    /// `out` points at writable memory for one element.
    unsafe fn put(&self, i: usize, out: *mut u8) -> Hresult {
        if out.is_null() {
            return E_POINTER;
        }
        // SAFETY: the caller's promise; `i` is in bounds (callers check).
        unsafe {
            match self.kind {
                Kind::Plain { size, .. } => std::ptr::copy_nonoverlapping(self.plain.as_ptr().add(i * size), out, size),
                Kind::HString => {
                    let units = &self.strings[i];
                    let mut h: Hstring = std::ptr::null_mut();
                    let hr = (self.api.create_string)(units.as_ptr(), units.len() as u32, &mut h);
                    if hr < 0 {
                        return hr;
                    }
                    out.cast::<Hstring>().write_unaligned(h);
                }
                Kind::Object => {
                    let p = self.objects[i] as *mut c_void;
                    sys::add_ref(p);
                    out.cast::<*mut c_void>().write_unaligned(p);
                }
            }
        }
        S_OK
    }

    /// The index of the element equal to `word` (an argument passed in an integer register).
    fn index_of(&self, word: usize) -> Result<Option<usize>, Hresult> {
        Ok(match self.kind {
            Kind::Plain { word: false, .. } => return Err(E_NOTIMPL),
            Kind::Plain { size, .. } => {
                let want = &(word as u64).to_le_bytes()[..size];
                self.plain.chunks_exact(size).position(|c| c == want)
            }
            Kind::HString => {
                // SAFETY: a borrowed HSTRING argument of the call.
                let s = unsafe { self.api.units(word as Hstring) };
                self.strings.iter().position(|x| x.as_slice() == s)
            }
            Kind::Object => self.objects.iter().position(|&p| p == word),
        })
    }

    /// `GetMany`: up to `capacity` elements from `start` into `items`; the count written.
    ///
    /// # Safety
    /// `items` has room for `capacity` elements.
    unsafe fn get_many(&self, start: usize, capacity: usize, items: *mut u8) -> Result<usize, Hresult> {
        let n = capacity.min(self.len().saturating_sub(start));
        if n > 0 && items.is_null() {
            return Err(E_POINTER);
        }
        for k in 0..n {
            // SAFETY: the caller's promise.
            let hr = unsafe { self.put(start + k, items.add(k * self.stride())) };
            if hr < 0 {
                return Err(hr);
            }
        }
        Ok(n)
    }
}

impl Drop for Items {
    fn drop(&mut self) {
        for &p in &self.objects {
            // SAFETY: one reference each, taken over by push_object.
            unsafe { sys::release(p as *mut c_void) };
        }
    }
}

type Qi = unsafe extern "system" fn(*mut c_void, *const Guid, *mut *mut c_void) -> Hresult;
type Count = unsafe extern "system" fn(*mut c_void) -> u32;
type Out<T> = unsafe extern "system" fn(*mut c_void, *mut T) -> Hresult;

/// `IUnknown` + `IInspectable`.
#[repr(C)]
pub struct Base {
    query_interface: Qi,
    add_ref: Count,
    release: Count,
    get_iids: unsafe extern "system" fn(*mut c_void, *mut u32, *mut *mut Guid) -> Hresult,
    get_runtime_class_name: Out<Hstring>,
    get_trust_level: Out<i32>,
}

unsafe extern "system" fn get_iids(_: *mut c_void, count: *mut u32, iids: *mut *mut Guid) -> Hresult {
    if count.is_null() || iids.is_null() {
        return E_POINTER;
    }
    // SAFETY: checked out pointers. No IIDs are listed (a caller-freed CoTaskMem array is not needed for an empty one).
    unsafe {
        *count = 0;
        *iids = std::ptr::null_mut();
    }
    S_OK
}
unsafe extern "system" fn get_runtime_class_name(_: *mut c_void, out: *mut Hstring) -> Hresult {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: a checked out pointer; the null HSTRING is the empty name.
    unsafe { *out = std::ptr::null_mut() };
    S_OK
}
unsafe extern "system" fn get_trust_level(_: *mut c_void, out: *mut i32) -> Hresult {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: a checked out pointer (BaseTrust).
    unsafe { *out = 0 };
    S_OK
}

// ---- Collection: IIterable<T> (vtable 0), IVectorView<T> (1), IVector<T> (2) ----

/// The PIIDs a [`Collection`] answers for (`impl` of the table's collection parameter).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CollectionIids {
    pub iterable: Guid,
    pub iterator: Guid,
    pub vector_view: Guid,
    pub vector: Guid,
}

#[repr(C)]
pub struct Collection {
    vtables: [*const c_void; 3],
    refs: RefCount,
    iids: CollectionIids,
    items: Items,
}

#[repr(C)]
struct IterableVt {
    base: Base,
    first: Out<*mut c_void>,
}
#[repr(C)]
struct ViewVt {
    base: Base,
    get_at: unsafe extern "system" fn(*mut c_void, u32, *mut u8) -> Hresult,
    get_size: Out<u32>,
    index_of: unsafe extern "system" fn(*mut c_void, usize, *mut u32, *mut u8) -> Hresult,
    get_many: unsafe extern "system" fn(*mut c_void, u32, u32, *mut u8, *mut u32) -> Hresult,
}
#[repr(C)]
struct VectorVt {
    base: Base,
    get_at: unsafe extern "system" fn(*mut c_void, u32, *mut u8) -> Hresult,
    get_size: Out<u32>,
    get_view: Out<*mut c_void>,
    index_of: unsafe extern "system" fn(*mut c_void, usize, *mut u32, *mut u8) -> Hresult,
    set_at: unsafe extern "system" fn(*mut c_void, u32, usize) -> Hresult,
    insert_at: unsafe extern "system" fn(*mut c_void, u32, usize) -> Hresult,
    remove_at: unsafe extern "system" fn(*mut c_void, u32) -> Hresult,
    append: unsafe extern "system" fn(*mut c_void, usize) -> Hresult,
    remove_at_end: unsafe extern "system" fn(*mut c_void) -> Hresult,
    clear: unsafe extern "system" fn(*mut c_void) -> Hresult,
    get_many: unsafe extern "system" fn(*mut c_void, u32, u32, *mut u8, *mut u32) -> Hresult,
    replace_all: unsafe extern "system" fn(*mut c_void, u32, *const u8) -> Hresult,
}

const fn base<const I: usize>() -> Base {
    Base { query_interface: c_qi::<I>, add_ref: c_add_ref::<I>, release: c_release::<I>, get_iids, get_runtime_class_name, get_trust_level }
}
static ITERABLE_VT: IterableVt = IterableVt { base: base::<0>(), first: c_first::<0> };
static VIEW_VT: ViewVt = ViewVt { base: base::<1>(), get_at: c_get_at::<1>, get_size: c_size::<1>, index_of: c_index_of::<1>, get_many: c_get_many::<1> };
static VECTOR_VT: VectorVt = VectorVt {
    base: base::<2>(), get_at: c_get_at::<2>, get_size: c_size::<2>, get_view: c_get_view::<2>, index_of: c_index_of::<2>,
    set_at: not_impl_2, insert_at: not_impl_2, remove_at: not_impl_1, append: not_impl_1w, remove_at_end: not_impl_0, clear: not_impl_0,
    get_many: c_get_many::<2>, replace_all: not_impl_replace,
};

unsafe extern "system" fn not_impl_0(_: *mut c_void) -> Hresult { E_NOTIMPL }
unsafe extern "system" fn not_impl_1(_: *mut c_void, _: u32) -> Hresult { E_NOTIMPL }
unsafe extern "system" fn not_impl_1w(_: *mut c_void, _: usize) -> Hresult { E_NOTIMPL }
unsafe extern "system" fn not_impl_2(_: *mut c_void, _: u32, _: usize) -> Hresult { E_NOTIMPL }
unsafe extern "system" fn not_impl_replace(_: *mut c_void, _: u32, _: *const u8) -> Hresult { E_NOTIMPL }

impl Collection {
    /// A new collection over `items` (one reference, the caller's); `as_kind`: 0 IIterable, 1 IVectorView, 2 IVector — the
    /// interface pointer returned.
    pub fn into_raw(iids: CollectionIids, items: Items, as_kind: usize) -> *mut c_void {
        let vtables = [
            (&ITERABLE_VT as *const IterableVt).cast::<c_void>(),
            (&VIEW_VT as *const ViewVt).cast::<c_void>(),
            (&VECTOR_VT as *const VectorVt).cast::<c_void>(),
        ];
        born();
        let p = Box::into_raw(Box::new(Collection { vtables, refs: RefCount::new(), iids, items }));
        // SAFETY: `p` is live; the interface pointer is the address of its vtable field.
        unsafe { (&raw mut (*p).vtables[as_kind.min(2)]).cast() }
    }
}

/// The collection behind interface pointer `this` of vtable `I`.
///
/// # Safety
/// `this` is interface `I` of a live [`Collection`].
unsafe fn coll<'a, const I: usize>(this: *mut c_void) -> &'a Collection {
    // SAFETY: the vtable fields are the first fields of a repr(C) Collection, one pointer each.
    unsafe { &*this.cast::<*const c_void>().sub(I).cast::<Collection>() }
}
fn interface(c: &Collection, i: usize) -> *mut c_void { (&c.vtables[i] as *const *const c_void).cast_mut().cast() }

unsafe extern "system" fn c_qi<const I: usize>(this: *mut c_void, iid: *const Guid, out: *mut *mut c_void) -> Hresult {
    if out.is_null() || iid.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live collection (the caller holds a reference) and checked pointers.
    unsafe {
        let c = coll::<I>(this);
        let iid = *iid;
        let at = if iid == IID_IUNKNOWN || iid == IID_IINSPECTABLE || iid == IID_IAGILE_OBJECT || iid == c.iids.iterable {
            0
        } else if iid == c.iids.vector_view {
            1
        } else if iid == c.iids.vector {
            2
        } else {
            *out = std::ptr::null_mut();
            return E_NOINTERFACE;
        };
        c.refs.retain();
        *out = interface(c, at);
    }
    S_OK
}
unsafe extern "system" fn c_add_ref<const I: usize>(this: *mut c_void) -> u32 {
    // SAFETY: a live collection.
    unsafe { coll::<I>(this).refs.retain() }
}
unsafe extern "system" fn c_release<const I: usize>(this: *mut c_void) -> u32 {
    // SAFETY: a live collection; the last reference frees it (Release / Acquire as Arc).
    unsafe {
        let c = coll::<I>(this);
        let left = c.refs.release();
        if left == 0 {
            drop(Box::from_raw((c as *const Collection).cast_mut()));
            died();
        }
        left
    }
}
unsafe extern "system" fn c_first<const I: usize>(this: *mut c_void, out: *mut *mut c_void) -> Hresult {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live collection; the iterator keeps it alive with its own reference.
    unsafe {
        let c = coll::<I>(this);
        c.refs.retain();
        *out = Iter::into_raw(c);
    }
    S_OK
}
unsafe extern "system" fn c_get_at<const I: usize>(this: *mut c_void, index: u32, out: *mut u8) -> Hresult {
    // SAFETY: a live collection; `out` is the caller's element-sized out pointer.
    unsafe {
        let c = coll::<I>(this);
        if index as usize >= c.items.len() {
            return E_BOUNDS;
        }
        c.items.put(index as usize, out)
    }
}
unsafe extern "system" fn c_size<const I: usize>(this: *mut c_void, out: *mut u32) -> Hresult {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live collection and a checked out pointer.
    unsafe { *out = coll::<I>(this).items.len() as u32 };
    S_OK
}
unsafe extern "system" fn c_get_view<const I: usize>(this: *mut c_void, out: *mut *mut c_void) -> Hresult {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live collection: its own IVectorView (a snapshot is its own view).
    unsafe {
        let c = coll::<I>(this);
        c.refs.retain();
        *out = interface(c, 1);
    }
    S_OK
}
unsafe extern "system" fn c_index_of<const I: usize>(this: *mut c_void, value: usize, index: *mut u32, found: *mut u8) -> Hresult {
    if index.is_null() || found.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live collection and checked out pointers.
    unsafe {
        match coll::<I>(this).items.index_of(value) {
            Err(hr) => hr,
            Ok(at) => {
                *found = at.is_some() as u8;
                *index = at.unwrap_or(0) as u32;
                S_OK
            }
        }
    }
}
unsafe extern "system" fn c_get_many<const I: usize>(this: *mut c_void, start: u32, capacity: u32, items: *mut u8, actual: *mut u32) -> Hresult {
    if actual.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live collection; `items` has room for `capacity` elements (the caller's buffer).
    unsafe {
        let c = coll::<I>(this);
        if start as usize > c.items.len() {
            return E_BOUNDS;
        }
        match c.items.get_many(start as usize, capacity as usize, items) {
            Ok(n) => {
                *actual = n as u32;
                S_OK
            }
            Err(hr) => hr,
        }
    }
}

// ---- IIterator<T> over a collection ----

#[repr(C)]
pub struct Iter {
    vtbl: &'static IteratorVt,
    refs: RefCount,
    at: AtomicUsize,
    /// One reference to the collection.
    owner: *const Collection,
}

#[repr(C)]
struct IteratorVt {
    base: Base,
    get_current: unsafe extern "system" fn(*mut c_void, *mut u8) -> Hresult,
    get_has_current: Out<u8>,
    move_next: Out<u8>,
    get_many: unsafe extern "system" fn(*mut c_void, u32, *mut u8, *mut u32) -> Hresult,
}
static ITERATOR_VT: IteratorVt = IteratorVt {
    base: Base { query_interface: i_qi, add_ref: i_add_ref, release: i_release, get_iids, get_runtime_class_name, get_trust_level },
    get_current: i_current, get_has_current: i_has_current, move_next: i_move_next, get_many: i_get_many,
};

impl Iter {
    fn into_raw(owner: &Collection) -> *mut c_void {
        born();
        Box::into_raw(Box::new(Iter { vtbl: &ITERATOR_VT, refs: RefCount::new(), at: AtomicUsize::new(0), owner })).cast()
    }
}
/// # Safety
/// `this` is a live [`Iter`].
unsafe fn iter<'a>(this: *mut c_void) -> (&'a Iter, &'a Items) {
    // SAFETY: the caller's promise; the iterator holds a reference to its collection.
    unsafe {
        let i = &*this.cast::<Iter>();
        (i, &(*i.owner).items)
    }
}
unsafe extern "system" fn i_qi(this: *mut c_void, iid: *const Guid, out: *mut *mut c_void) -> Hresult {
    if out.is_null() || iid.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live iterator and checked pointers.
    unsafe {
        let (i, _) = iter(this);
        let iid = *iid;
        if iid == IID_IUNKNOWN || iid == IID_IINSPECTABLE || iid == IID_IAGILE_OBJECT || iid == (*i.owner).iids.iterator {
            i.refs.retain();
            *out = this;
            return S_OK;
        }
        *out = std::ptr::null_mut();
    }
    E_NOINTERFACE
}
unsafe extern "system" fn i_add_ref(this: *mut c_void) -> u32 {
    // SAFETY: a live iterator.
    unsafe { iter(this).0.refs.retain() }
}
unsafe extern "system" fn i_release(this: *mut c_void) -> u32 {
    // SAFETY: a live iterator; the last reference frees it and gives back its collection reference.
    unsafe {
        let (i, _) = iter(this);
        let left = i.refs.release();
        if left == 0 {
            let owner = i.owner;
            drop(Box::from_raw(this.cast::<Iter>()));
            died();
            c_release::<0>(interface(&*owner, 0));
        }
        left
    }
}
unsafe extern "system" fn i_current(this: *mut c_void, out: *mut u8) -> Hresult {
    // SAFETY: a live iterator and the caller's element-sized out pointer.
    unsafe {
        let (i, items) = iter(this);
        let at = i.at.load(Ordering::Acquire);
        if at >= items.len() {
            return E_BOUNDS;
        }
        items.put(at, out)
    }
}
unsafe extern "system" fn i_has_current(this: *mut c_void, out: *mut u8) -> Hresult {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live iterator and a checked out pointer.
    unsafe {
        let (i, items) = iter(this);
        *out = (i.at.load(Ordering::Acquire) < items.len()) as u8;
    }
    S_OK
}
unsafe extern "system" fn i_move_next(this: *mut c_void, out: *mut u8) -> Hresult {
    if out.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live iterator and a checked out pointer.
    unsafe {
        let (i, items) = iter(this);
        let len = items.len();
        // An iterator is used by one caller at a time (IIterator is not a concurrent cursor).
        let at = (i.at.load(Ordering::Acquire) + 1).min(len);
        i.at.store(at, Ordering::Release);
        *out = (at < len) as u8;
    }
    S_OK
}
unsafe extern "system" fn i_get_many(this: *mut c_void, capacity: u32, items_out: *mut u8, actual: *mut u32) -> Hresult {
    if actual.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live iterator; `items_out` has room for `capacity` elements.
    unsafe {
        let (i, items) = iter(this);
        let at = i.at.load(Ordering::Acquire);
        match items.get_many(at, capacity as usize, items_out) {
            Ok(n) => {
                i.at.store(at + n, Ordering::Release);
                *actual = n as u32;
                S_OK
            }
            Err(hr) => hr,
        }
    }
}

// ---- Boxed: IReference<T> ----

#[repr(C)]
pub struct Boxed {
    vtbl: &'static ReferenceVt,
    refs: RefCount,
    iid: Guid,
    value: Items,
}

#[repr(C)]
struct ReferenceVt {
    base: Base,
    get_value: unsafe extern "system" fn(*mut c_void, *mut u8) -> Hresult,
}
static REFERENCE_VT: ReferenceVt = ReferenceVt {
    base: Base { query_interface: b_qi, add_ref: b_add_ref, release: b_release, get_iids, get_runtime_class_name, get_trust_level },
    get_value: b_get_value,
};

impl Boxed {
    /// A new `IReference<T>` (PIID `iid`) holding the one element of `value` (one reference, the caller's).
    pub fn into_raw(iid: Guid, value: Items) -> *mut c_void {
        born();
        Box::into_raw(Box::new(Boxed { vtbl: &REFERENCE_VT, refs: RefCount::new(), iid, value })).cast()
    }
}
/// # Safety
/// `this` is a live [`Boxed`].
unsafe fn boxed<'a>(this: *mut c_void) -> &'a Boxed {
    // SAFETY: the caller's promise (the vtable pointer is the first field of a repr(C) Boxed).
    unsafe { &*this.cast::<Boxed>() }
}
unsafe extern "system" fn b_qi(this: *mut c_void, iid: *const Guid, out: *mut *mut c_void) -> Hresult {
    if out.is_null() || iid.is_null() {
        return E_POINTER;
    }
    // SAFETY: a live box and checked pointers.
    unsafe {
        let b = boxed(this);
        let iid = *iid;
        if iid == IID_IUNKNOWN || iid == IID_IINSPECTABLE || iid == IID_IAGILE_OBJECT || iid == b.iid {
            b.refs.retain();
            *out = this;
            return S_OK;
        }
        *out = std::ptr::null_mut();
    }
    E_NOINTERFACE
}
unsafe extern "system" fn b_add_ref(this: *mut c_void) -> u32 {
    // SAFETY: a live box.
    unsafe { boxed(this).refs.retain() }
}
unsafe extern "system" fn b_release(this: *mut c_void) -> u32 {
    // SAFETY: a live box; the last reference frees it.
    unsafe {
        let left = boxed(this).refs.release();
        if left == 0 {
            drop(Box::from_raw(this.cast::<Boxed>()));
            died();
        }
        left
    }
}
unsafe extern "system" fn b_get_value(this: *mut c_void, out: *mut u8) -> Hresult {
    // SAFETY: a live box and the caller's value-sized out pointer.
    unsafe {
        let b = boxed(this);
        if b.value.is_empty() {
            return E_BOUNDS;
        }
        b.value.put(0, out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::winrt::fake;

    const IIDS: CollectionIids = CollectionIids {
        iterable: Guid::from_u128(0xe2fcc7c1_3bfc_5a0b_b2b0_72e769d1cb7e),
        iterator: Guid::from_u128(0x1),
        vector_view: Guid::from_u128(0x2f13c006_a03a_5f69_b090_75a43e33423e),
        vector: Guid::from_u128(0x98b9acc1_4b56_532e_ac73_03d5291cca90),
    };

    /// Vtable slot `n` of `p` as a function type.
    unsafe fn slot<F: Copy>(p: *mut c_void, n: usize) -> F {
        // SAFETY: the test names the slot's signature.
        unsafe { std::mem::transmute_copy(&crate::winrt::call::slot(p, n)) }
    }

    #[test]
    fn collection_identity_interfaces_and_lifetime() {
        let _g = crate::winrt::tests::SERIAL.lock();
        let mut items = Items::new(fake::API, Kind::Plain { size: 4, word: true });
        for v in [5i32, -1, 7] {
            items.push_plain(&v.to_le_bytes());
        }
        let it = Collection::into_raw(IIDS, items, 0);
        unsafe {
            let qi: Qi = slot(it, 0);
            let mut view = std::ptr::null_mut();
            assert_eq!(qi(it, &IIDS.vector_view, &mut view), S_OK);
            let mut unk = std::ptr::null_mut();
            let qi_view: Qi = slot(view, 0);
            assert_eq!(qi_view(view, &IID_IUNKNOWN, &mut unk), S_OK);
            assert_eq!(unk, it, "IUnknown is the identity from every interface");
            let mut none = it;
            assert_eq!(qi(it, &Guid::from_u128(9), &mut none), E_NOINTERFACE);
            assert!(none.is_null());
            let size: Out<u32> = slot(view, 7);
            let mut n = 0;
            assert_eq!(size(view, &mut n), S_OK);
            assert_eq!(n, 3);
            let index_of: unsafe extern "system" fn(*mut c_void, usize, *mut u32, *mut u8) -> Hresult = slot(view, 8);
            let (mut at, mut found) = (9u32, 9u8);
            assert_eq!(index_of(view, (-1i32) as u32 as usize, &mut at, &mut found), S_OK);
            assert_eq!((at, found), (1, 1));
            let get_at: unsafe extern "system" fn(*mut c_void, u32, *mut u8) -> Hresult = slot(view, 6);
            let mut v = 0i32;
            assert_eq!(get_at(view, 3, (&mut v as *mut i32).cast()), E_BOUNDS);
            // the iterator keeps the collection alive after every other reference is gone
            let first: Out<*mut c_void> = slot(it, 6);
            let mut iter = std::ptr::null_mut();
            assert_eq!(first(it, &mut iter), S_OK);
            for p in [unk, view, it] {
                let release: Count = slot(p, 2);
                release(p);
            }
            let get_many: unsafe extern "system" fn(*mut c_void, u32, *mut u8, *mut u32) -> Hresult = slot(iter, 9);
            let mut buf = [0i32; 2];
            let mut got = 0;
            assert_eq!(get_many(iter, 2, buf.as_mut_ptr().cast(), &mut got), S_OK);
            assert_eq!((got, buf), (2, [5, -1]));
            let current: unsafe extern "system" fn(*mut c_void, *mut u8) -> Hresult = slot(iter, 6);
            assert_eq!(current(iter, (&mut v as *mut i32).cast()), S_OK);
            assert_eq!(v, 7);
            let move_next: Out<u8> = slot(iter, 8);
            let mut more = 1;
            assert_eq!(move_next(iter, &mut more), S_OK);
            assert_eq!(more, 0);
            assert_eq!(current(iter, (&mut v as *mut i32).cast()), E_BOUNDS);
            let release: Count = slot(iter, 2);
            assert_eq!(release(iter), 0);
        }
    }

    #[test]
    fn vector_is_a_snapshot_and_floats_have_no_index_of() {
        let _g = crate::winrt::tests::SERIAL.lock();
        let mut items = Items::new(fake::API, Kind::Plain { size: 8, word: false });
        items.push_plain(&1.5f64.to_le_bytes());
        let v = Collection::into_raw(IIDS, items, 2);
        unsafe {
            let append: unsafe extern "system" fn(*mut c_void, usize) -> Hresult = slot(v, 13);
            assert_eq!(append(v, 0), E_NOTIMPL);
            let index_of: unsafe extern "system" fn(*mut c_void, usize, *mut u32, *mut u8) -> Hresult = slot(v, 9);
            let (mut at, mut found) = (0u32, 0u8);
            assert_eq!(index_of(v, 0, &mut at, &mut found), E_NOTIMPL);
            let release: Count = slot(v, 2);
            assert_eq!(release(v), 0);
        }
    }
}
