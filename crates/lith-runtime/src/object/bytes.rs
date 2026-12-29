//! ArrayBuffer is BytesObject. Every access reloads its current data/length;
//! transfer atomically leaves a detached, zero-length source object.
use super::*;
use std::alloc::{alloc_zeroed, dealloc};
use core::{alloc::Layout, ffi::c_void};

pub const INLINE_BYTES: usize = 128;
#[repr(C)]
struct Owned {
    data: *mut u8,
    capacity: usize,
}
unsafe extern "C" fn release_owned(owner: *mut c_void) {
    let p = owner.cast::<Owned>();
    let o = p.read();
    if o.capacity != 0 {
        dealloc(o.data, Layout::from_size_align_unchecked(o.capacity, 1));
    }
    dealloc(p.cast(), Layout::new::<Owned>());
}
/// Use a single exact-size external ownership contract for new out-of-line
/// buffers and inline transfers. GC-3 then accounts the same capacity on
/// allocation, transfer, adoption and release without a second charge.
unsafe fn allocate_external(length: usize) -> Option<ExternalBytes> {
    let owner = alloc_zeroed(Layout::new::<Owned>()).cast::<Owned>();
    if owner.is_null() {
        return None;
    }
    let data = if length == 0 {
        ptr::null_mut()
    } else {
        alloc_zeroed(Layout::from_size_align_unchecked(length, 1))
    };
    if length != 0 && data.is_null() {
        dealloc(owner.cast(), Layout::new::<Owned>());
        return None;
    }
    owner.write(Owned { data, capacity: length });
    Some(ExternalBytes { data, length, owner: owner.cast(), release: Some(release_owned) })
}

pub unsafe fn new(heap: &mut Heap, length: usize, birth: Birth) -> *mut BytesObject {
    if length > isize::MAX as usize - mem::size_of::<BytesObject>() {
        return ptr::null_mut();
    }
    if length > INLINE_BYTES {
        let Some(block) = allocate_external(length) else { return ptr::null_mut() };
        return from_external(heap, block, birth);
    }
    let p = heap.allocate(TYPE_BYTES, mem::size_of::<BytesObject>() + length, birth).cast::<BytesObject>();
    if !p.is_null() {
        (*p).data = p.add(1).cast();
        (*p).length = length;
        ptr::addr_of_mut!((*p).source).write(BytesSource::Inline);
    }
    p
}
/// On failure the external ownership is returned to its release callback, once.
pub unsafe fn from_external(heap: &mut Heap, external: ExternalBytes, birth: Birth) -> *mut BytesObject {
    from_source(heap, external, false, birth)
}
/// `from_external`, or (`shared`) one holder of a shared block (object/shared.rs): `BytesSource::Shared`.
pub(super) unsafe fn from_source(
    heap: &mut Heap,
    external: ExternalBytes,
    shared: bool,
    birth: Birth,
) -> *mut BytesObject {
    if (external.length != 0 && external.data.is_null()) || external.length > isize::MAX as usize {
        if let Some(f) = external.release {
            f(external.owner);
        }
        return ptr::null_mut();
    }
    let p = heap
        .allocate(TYPE_BYTES, mem::size_of::<BytesObject>(), birth)
        .cast::<BytesObject>();
    if p.is_null() {
        if let Some(f) = external.release {
            f(external.owner);
        }
        return p;
    }
    (*p).data = external.data;
    (*p).length = external.length;
    ptr::addr_of_mut!((*p).source).write(if shared { BytesSource::Shared(external) } else { BytesSource::External(external) });
    heap.account_object(p.cast(), true);
    p
}
/// Returns None on allocation failure or repeated detach, preserving the source.
/// Shared bytes (object/shared.rs) never detach: other isolates hold the same block.
/// Storage an in-flight lith:ffi call pinned: it cannot be detached or transferred until the call returns.
pub fn is_pinned(heap: &Heap, p: *const BytesObject) -> bool {
    heap.pinned_bytes.iter().any(|&(q, _)| q.cast_const() == p)
}
pub unsafe fn detach(heap:&mut Heap,p: *mut BytesObject) -> Option<ExternalBytes> {
    if !writable(p.cast()) || matches!((*p).source, BytesSource::Detached) || super::shared::is_shared(p) || is_pinned(heap, p) {
        return None;
    }
    let out = match &(*p).source {
        BytesSource::External(_) => {
            heap.account_object(p.cast(), false);
            match ptr::addr_of_mut!((*p).source).replace(BytesSource::Detached) {
                BytesSource::External(e) => e,
                _ => unreachable!(),
            }
        }
        BytesSource::Inline => {
            let block = allocate_external((*p).length)?;
            if block.length != 0 {
                ptr::copy_nonoverlapping((*p).data, block.data, block.length);
            }
            block
        }
        BytesSource::Owned { capacity } => {
            let owner = alloc_zeroed(Layout::new::<Owned>()).cast::<Owned>();
            if owner.is_null() {
                return None;
            }
            let data = (*p).data;
            owner.write(Owned { data, capacity: *capacity });
            heap.account_object(p.cast(), false);
            ExternalBytes { data, length: (*p).length, owner: owner.cast(), release: Some(release_owned) }
        }
        BytesSource::Detached | BytesSource::Shared(_) => return None,
    };
    (*p).source = BytesSource::Detached;
    (*p).data = ptr::null_mut();
    (*p).length = 0;
    Some(out)
}
/// Private resource disposal only; no child references in BytesObject.
pub unsafe fn dispose(p: *mut BytesObject) {
    match ptr::addr_of_mut!((*p).source).replace(BytesSource::Detached) {
        BytesSource::Owned { capacity } => {
            if capacity != 0 {
                dealloc((*p).data, Layout::from_size_align_unchecked(capacity, 1));
            }
        }
        BytesSource::External(e) | BytesSource::Shared(e) => {
            if let Some(f) = e.release {
                f(e.owner);
            }
        }
        _ => (),
    }
    (*p).data = ptr::null_mut();
    (*p).length = 0;
}
#[inline]
pub(crate) unsafe fn range(p: *mut BytesObject, i: usize, n: usize) -> bool {
    (*p).header.type_id() == TYPE_BYTES
        && !matches!((*p).source, BytesSource::Detached)
        && i <= (*p).length
        && n <= (*p).length - i
}
/// The caller has checked the window and keeps its shell alive. Shared data
/// must never become a borrowed slice, even for a synchronous output sink.
pub(crate) unsafe fn write_window(
    bytes: *mut BytesObject,
    offset: usize,
    length: usize,
    mut write: impl FnMut(&[u8]) -> Status,
) -> Status {
    if length == 0 {
        return write(&[]);
    }
    if !shared::is_shared(bytes) {
        return write(core::slice::from_raw_parts((*bytes).data.add(offset), length));
    }
    let mut buffer = [0; 4096];
    let mut start = 0;
    while start < length {
        let n = buffer.len().min(length - start);
        shared::snapshot(bytes, offset + start, &mut buffer[..n]);
        let status = write(&buffer[..n]);
        if status != STATUS_OK {
            return status;
        }
        start += n;
    }
    STATUS_OK
}
// Byte arrays can come from unaligned external buffers. Chunk into byte
// arrays rather than borrowing a typed slice with a stronger alignment.
fn sort_numeric(data: &mut [u8], width: usize, signed: bool, float: bool) {
    macro_rules! integers {
        ($width:literal, $ty:ty) => {
            data.as_chunks_mut::<$width>().0.sort_unstable_by_key(|x| <$ty>::from_le_bytes(*x))
        };
    }
    macro_rules! floats {
        ($width:literal, $ty:ty) => {
            data.as_chunks_mut::<$width>().0.sort_by(|a, b| {
                let (x, y) = (<$ty>::from_le_bytes(*a), <$ty>::from_le_bytes(*b));
                // Both signs of NaN follow all numbers, retaining payload order.
                if x.is_nan() || y.is_nan() { x.is_nan().cmp(&y.is_nan()) } else { x.total_cmp(&y) }
            })
        };
    }
    match (width, signed, float) {
        (1, _, false) => {
            let bias = if signed { 128 } else { 0 };
            let mut counts = [0usize; 256];
            for &v in data.iter() { counts[(v ^ bias) as usize] += 1; }
            let mut start = 0;
            for (i, n) in counts.into_iter().enumerate() {
                data[start..start + n].fill(i as u8 ^ bias);
                start += n;
            }
        }
        (2, true, false) => integers!(2, i16),
        (2, false, false) => integers!(2, u16),
        (4, true, false) => integers!(4, i32),
        (4, false, false) => integers!(4, u32),
        (4, _, true) => floats!(4, f32),
        (8, _, true) => floats!(8, f64),
        _ => unreachable!(),
    }
}

/// Shared bytes are searched in copies of this many: another thread may write them meanwhile.
const FIND_BLOCK: usize = 4096;

unsafe fn find_shared(p: *mut BytesObject, offset: usize, length: usize, value: u8, last: bool) -> Option<usize> {
    let mut block = [0; FIND_BLOCK];
    let mut done = 0;
    while done < length {
        let n = FIND_BLOCK.min(length - done);
        let from = if last { length - done - n } else { done };
        shared::snapshot(p, offset + from, &mut block[..n]);
        let hit = if last { memchr::memrchr(value, &block[..n]) } else { memchr::memchr(value, &block[..n]) };
        if let Some(i) = hit {
            return Some(from + i);
        }
        done += n;
    }
    None
}
entry!(
    LithrtBytesFindFn,
    fn lithrt_bytes_find(bytes: ObjectPtr<BytesObject>, offset: usize, length: usize, value: u32, last: bool) -> i32 {
        let p = bytes.0.cast::<BytesObject>();
        let Ok(value) = u8::try_from(value) else { return -1 };
        if p.is_null() || length == 0 || !range(p, offset, length) {
            return -1;
        }
        let found = if shared::is_shared(p) {
            find_shared(p, offset, length, value, last)
        } else {
            let data = core::slice::from_raw_parts((*p).data.add(offset), length);
            if last { memchr::memrchr(value, data) } else { memchr::memchr(value, data) }
        };
        found.and_then(|i| i32::try_from(i).ok()).unwrap_or(-1)
    }
);

entry!(
    LithrtBytesSortNumericFn,
    fn lithrt_bytes_sort_numeric(
        bytes: ObjectPtr<BytesObject>, offset: usize, count: usize, width: usize, signed: bool, float: bool,
    ) -> Status {
        let p = bytes.0.cast::<BytesObject>();
        let Some(n) = count.checked_mul(width) else { return STATUS_OVERFLOW };
        if !matches!((float, width), (false, 1 | 2 | 4) | (true, 4 | 8))
            || !range(p, offset, n) || !writable(p.cast()) {
            return STATUS_INVALID_ARGUMENT;
        }
        if count < 2 { return STATUS_OK; }
        if shared::is_shared(p) {
            let mut copy = vec![0; n];
            shared::snapshot(p, offset, &mut copy);
            sort_numeric(&mut copy, width, signed, float);
            shared::publish(p, offset, &copy);
        } else {
            sort_numeric(core::slice::from_raw_parts_mut((*p).data.add(offset), n), width, signed, float);
        }
        STATUS_OK
    }
);

#[cfg(test)]
mod test_access {
    use super::*;
    pub unsafe fn copy(
        d: *mut BytesObject,
        di: usize,
        s: *mut BytesObject,
        si: usize,
        n: usize,
    ) -> Status {
        if !writable(d.cast()) || !range(d, di, n) || !range(s, si, n) {
            return STATUS_INVALID_ARGUMENT;
        }
        if n != 0 {
            let src = (*s).data.add(si);
            let dst = (*d).data.add(di);
            match (shared::is_shared(s), shared::is_shared(d)) {
                (false, false) => ptr::copy(src, dst, n),
                (true, false) => shared::snapshot(s, si, core::slice::from_raw_parts_mut(dst, n)),
                (false, true) => shared::publish(d, di, core::slice::from_raw_parts(src, n)),
                (true, true) => {
                    // Distinct shells may refer to the same block. Copy in memmove
                    // order without allocating an unbounded second SAB.
                    let (BytesSource::Shared(a), BytesSource::Shared(b)) = (&(*s).source, &(*d).source) else {
                        unreachable!()
                    };
                    let backward = shared::SharedBlockId::of(a) == shared::SharedBlockId::of(b)
                        && di > si && di - si < n;
                    for step in 0..n {
                        let i = if backward { n - 1 - step } else { step };
                        let mut byte = [0];
                        shared::snapshot(s, si + i, &mut byte);
                        shared::publish(d, di + i, &byte);
                    }
                }
            }
        }
        STATUS_OK
    }
    pub trait Element: Copy {
        const SIZE: usize;
        unsafe fn read(p: *const u8, little: bool) -> Self;
        unsafe fn write(self, p: *mut u8, little: bool);
    }
    macro_rules! element {
        ($ty:ty,$n:expr) => {
            impl Element for $ty {
                const SIZE: usize = $n;
                unsafe fn read(p: *const u8, little: bool) -> Self {
                    let b = p.cast::<[u8; $n]>().read_unaligned();
                    if little {
                        Self::from_le_bytes(b)
                    } else {
                        Self::from_be_bytes(b)
                    }
                }
                unsafe fn write(self, p: *mut u8, little: bool) {
                    p.cast::<[u8; $n]>().write_unaligned(if little {
                        self.to_le_bytes()
                    } else {
                        self.to_be_bytes()
                    });
                }
            }
        };
    }
    element!(u8, 1);
    element!(i8, 1);
    element!(u16, 2);
    element!(i16, 2);
    element!(u32, 4);
    element!(i32, 4);
    element!(f32, 4);
    element!(f64, 8);
    #[inline]
    pub unsafe fn get<T: Element>(p: *mut BytesObject, i: usize, little: bool, out: *mut T) -> Status {
        if !range(p, i, T::SIZE) || out.is_null() {
            return STATUS_INVALID_ARGUMENT;
        }
        if shared::is_shared(p) {
            let mut tmp = [0; 8];
            shared::snapshot(p, i, &mut tmp[..T::SIZE]);
            out.write(T::read(tmp.as_ptr(), little));
        } else {
            out.write(T::read((*p).data.add(i), little));
        }
        STATUS_OK
    }
    #[inline]
    pub unsafe fn set<T: Element>(p: *mut BytesObject, i: usize, little: bool, x: T) -> Status {
        if !writable(p.cast()) || !range(p, i, T::SIZE) {
            return STATUS_INVALID_ARGUMENT;
        }
        if shared::is_shared(p) {
            let mut tmp = [0; 8];
            x.write(tmp.as_mut_ptr(), little);
            shared::publish(p, i, &tmp[..T::SIZE]);
        } else {
            x.write((*p).data.add(i), little);
        }
        STATUS_OK
    }
}
#[cfg(test)]
pub use test_access::*;
entry!(
    LithrtBytesNewFn,
    fn lithrt_bytes_new(
        h: *mut lith_abi::Heap,
        length: usize,
        birth: u32,
    ) -> ObjectPtr<BytesObject> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(new(heap(h), length, b).cast())
    }
);
/// The caller has resolved the object's metadata on its own heap.
pub(crate) unsafe fn typed_window(info: &TypeInfo, v: Value) -> Option<(Value, usize, usize)> {
    if super::std_brand(info) != STD_BRAND_TYPED_ARRAY || info.slot_count as usize <= STD_TYPED_ARRAY_LENGTH_SLOT {
        return None;
    }
    let slots = v.as_ptr::<ObjectHeader>().add(1).cast::<Slot>();
    let offset = usize::try_from((*slots.add(STD_TYPED_ARRAY_OFFSET_SLOT)).int32).ok()?;
    let count = usize::try_from((*slots.add(STD_TYPED_ARRAY_LENGTH_SLOT)).int32).ok()?;
    Some(((*slots.add(STD_TYPED_ARRAY_BUFFER_SLOT)).value, offset, count))
}

pub(crate) unsafe fn buffer_token(program: *const ProgramInfo, v: Value) -> Option<Value> {
    let slots = v.as_ptr::<ObjectHeader>().add(1).cast::<Slot>();
    let state = (*slots.add(STD_BUFFER_STATE_SLOT)).value;
    if !state.is_heap_ref() { return None; }
    let info = type_info(program, value::type_of(state))?;
    let brand = crate::object::std_brand(info);
    if brand != STD_BRAND_STD_STATE { return None; }
    let fields = state.as_ptr::<ObjectHeader>().add(1).cast::<Slot>();
    Some((*fields.add(STD_BUFFER_STATE_TOKEN_SLOT)).value)
}

// The compiler gives these brands only to the corresponding std classes and their
// subclasses. Object slot zero is the extension table. The emitter layout test
// pins the inherited field ordinals and their storage representations.
entry!(
    LithrtBytesWindowFn,
    fn lithrt_bytes_window(h: *mut lith_abi::Heap, v: Value, width: u32, out: *mut Value) -> bool {
        if !v.is_heap_ref() { return false; }
        let program = heap(h).program();
        let Some(info) = type_info(program, value::type_of(v)) else { return false };
        let brand = crate::object::std_brand(info);
        let (token, window) = match brand {
            STD_BRAND_TYPED_ARRAY => {
                let Some((token, start, count)) = typed_window(info, v) else { return false };
                (token, Some((start, count)))
            }
            STD_BRAND_ARRAY_BUFFER | STD_BRAND_SHARED_ARRAY_BUFFER => {
                let Some(token) = buffer_token(program, v) else { return false };
                (token, None)
            }
            _ => return false,
        };
        if value::type_of(token) != TYPE_BYTES || !matches!(width, 1 | 2 | 4 | 8) { return false; }
        let bytes = &*token.as_ptr::<BytesObject>();
        if matches!(bytes.source, BytesSource::Detached) { return false; }
        let width = width as usize;
        let (offset, count) = window.unwrap_or((0, bytes.length / width));
        if offset > bytes.length || offset % width != 0 || count > (bytes.length - offset) / width { return false; }
        out.write(token);
        out.add(1).write(Value::from_f64(offset as f64));
        out.add(2).write(Value::from_f64(count as f64));
        true
    }
);
entry!(
    LithrtBytesPinFn,
    fn lithrt_bytes_pin(h: *mut lith_abi::Heap, p: ObjectPtr<BytesObject>, pin: bool) -> bool {
        let heap = heap(h);
        let p = p.0.cast::<BytesObject>();
        let at = heap.pinned_bytes.iter().position(|&(q, _)| q == p);
        match (pin, at) {
            (true, _) if matches!((*p).source, BytesSource::Detached) => false,
            (true, Some(i)) => { heap.pinned_bytes[i].1 += 1; true }
            (true, None) => { heap.pinned_bytes.push((p, 1)); true }
            (false, Some(i)) => {
                heap.pinned_bytes[i].1 -= 1;
                if heap.pinned_bytes[i].1 == 0 { heap.pinned_bytes.swap_remove(i); }
                true
            }
            (false, None) => false,
        }
    }
);
entry!(
    LithrtBytesDetachFn,
    fn lithrt_bytes_detach(
        h: *mut lith_abi::Heap,
        p: ObjectPtr<BytesObject>,
        out: *mut ExternalBytes,
    ) -> Status {
        if out.is_null()
            || !writable(p.0)
            || matches!((*p.0.cast::<BytesObject>()).source, BytesSource::Detached)
            || super::shared::is_shared(p.0.cast())
            || is_pinned(heap(h), p.0.cast())
        {
            return STATUS_INVALID_ARGUMENT;
        }
        let Some(e) = detach(heap(h),p.0.cast()) else {
            return STATUS_OUT_OF_MEMORY;
        };
        out.write(e);
        STATUS_OK
    }
);
entry!(
    LithrtBytesFromExternalFn,
    fn lithrt_bytes_from_external(
        h: *mut lith_abi::Heap,
        e: ExternalBytes,
        birth: u32,
    ) -> ObjectPtr<BytesObject> {
        let Some(b) = Birth::from_raw(birth) else {
            if let Some(f) = e.release {
                f(e.owner);
            }
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(from_external(heap(h), e, b).cast())
    }
);
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn find_is_inside_the_range_also_in_shared_bytes() {
        unsafe {
            let mut h = Heap::detached();
            const N: usize = 3 * FIND_BLOCK + 5;
            let owned = new(&mut h, N, Birth::Normal);
            let common = shared::new_shared(&mut h, N, Birth::Normal);
            let mut data = std::vec![0u8; N];
            for i in [3, FIND_BLOCK - 1, FIND_BLOCK, 2 * FIND_BLOCK + 7, N - 1] {
                data[i] = 200;
            }
            (*owned).data.copy_from_nonoverlapping(data.as_ptr(), N);
            shared::publish(common, 0, &data);
            for p in [owned, common] {
                let find = |at, n, value, last| lithrt_bytes_find(ObjectPtr::from_header(p.cast()), at, n, value, last);
                for (at, n) in [(0, N), (4, N - 4), (3, 1), (4, 10), (FIND_BLOCK - 2, 4), (N - 1, 1), (N, 0), (5, 2 * FIND_BLOCK)] {
                    let range = &data[at..at + n];
                    let first = range.iter().position(|&b| b == 200).map_or(-1, |i| i as i32);
                    let last = range.iter().rposition(|&b| b == 200).map_or(-1, |i| i as i32);
                    assert_eq!((find(at, n, 200, false), find(at, n, 200, true)), (first, last), "{at} {n}");
                    assert_eq!(find(at, n, 7, false), -1);
                }
                assert_eq!(find(0, N, 256 + 200, false), -1);
                assert_eq!(find(1, N, 200, false), -1);
            }
            dispose(owned);
            dispose(common);
        }
    }
    #[cfg(feature = "api-tests")]
    #[test]
    fn stream_snapshot_survives_mutation_reentrant_detach_and_isolate_drop() {
        use crate::isolate::scheduling::Session;
        use lith_core::kernel::{Bytes, BytesArg, CallContext, OwnedBytes};
        let (tx, rx) = std::sync::mpsc::channel();
        let reader = std::thread::spawn(move || {
            let chunk: OwnedBytes = rx.recv().unwrap();
            assert_eq!(chunk.as_slice(), &[7; 512]);
        });
        let chunk = {
            let _session = Session::new(0, std::vec![]).unwrap();
            let mut context = unsafe {
                CallContext::from_runtime(ptr::NonNull::new(lithrt_isolate_current()).unwrap())
            };
            let scope = context.scope().unwrap();
            let b = Bytes::new(&scope, &[7; 512]).unwrap();
            let value = b.erase();
            let arg = BytesArg::decode(value.clone()).unwrap();
            let chunk = arg.snapshot(&scope).unwrap();
            assert_ne!(chunk.address(), b.storage_address().unwrap());
            let borrowed = arg.slice(&scope).unwrap();
            let mut nested = value.decode_scope();
            b.set(&mut nested, 0, 8).unwrap();
            assert_eq!(b.get(0).unwrap(), Some(8));
            drop(b.take_storage(&mut nested).unwrap());
            assert!(arg.snapshot(&scope).is_err());
            assert_eq!(borrowed, &[7; 512]);
            chunk
        };
        tx.send(chunk).unwrap();
        reader.join().unwrap();
    }

    #[cfg(feature = "api-tests")]
    #[test]
    fn frozen_windows_publish_independent_writable_bytes() {
        use crate::isolate::scheduling::Session;
        use lith_core::kernel::{Bytes, CallContext, OwnedBytes};
        let _session = Session::new(0, vec![]).unwrap();
        let mut context = unsafe {
            CallContext::from_runtime(ptr::NonNull::new(lithrt_isolate_current()).unwrap())
        };
        let mut scope = context.scope().unwrap();
        let frozen = std::sync::Arc::new([99, 1, 2, 3, 99]);
        let publish = || Bytes::from_owned(&scope, OwnedBytes::copy_from_slice(&frozen[1..4])).unwrap();
        let a = publish();
        let b = publish();
        a.set(&mut scope, 0, 0).unwrap();
        assert_eq!(a.to_vec().unwrap(), [0, 2, 3]);
        assert_eq!(b.to_vec().unwrap(), [1, 2, 3]);
        assert_eq!(*frozen, [99, 1, 2, 3, 99]);
    }

    #[cfg(feature = "api-tests")]
    #[test]
    fn closed_mailbox_drops_pending_and_rejected_payloads_once() {
        use crate::isolate::scheduling::Session;
        use lith_core::kernel::{owned_port, CallContext};
        use std::sync::{Arc, atomic::{AtomicUsize, Ordering}};
        struct Payload(Arc<AtomicUsize>);
        impl Drop for Payload {
            fn drop(&mut self) { self.0.fetch_add(1, Ordering::Relaxed); }
        }
        let drops = Arc::new(AtomicUsize::new(0));
        let port = {
            let _session = Session::new(0, std::vec![]).unwrap();
            let mut context = unsafe {
                CallContext::from_runtime(ptr::NonNull::new(lithrt_isolate_current()).unwrap())
            };
            let scope = context.scope().unwrap();
            let port = owned_port(&scope, false, |_, _, _| Ok(())).unwrap();
            port.post_owned(Payload(drops.clone())).unwrap();
            assert_eq!(drops.load(Ordering::Relaxed), 0);
            port
        };
        assert_eq!(drops.load(Ordering::Relaxed), 1);
        assert!(port.post_owned(Payload(drops.clone())).is_err());
        assert_eq!(drops.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn bytes_window_checks_brand_bounds_and_detachment() {
        unsafe {
            let mut program = crate::test_support::Program::new();
            static KINDS: [SlotKind; 5] = [SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Int32, SlotKind::Int32];
            let ty = &mut program._types[22];
            ty.flags = STD_BRAND_TYPED_ARRAY << TYPE_STD_BRAND_SHIFT;
            ty.slot_count = 5;
            ty.slot_kinds = KINDS.as_ptr();
            let mut h = Heap::new(crate::heap::Mode::Detached, &*program.info);
            let bytes = new(&mut h, 12, Birth::Normal);
            let view = slot::new(&mut h, TypeId(22), Birth::Normal);
            let fields = view.add(1).cast::<Slot>();
            (*fields.add(STD_TYPED_ARRAY_BUFFER_SLOT)).value = Value::from_ptr(bytes);
            (*fields.add(STD_TYPED_ARRAY_OFFSET_SLOT)).int32 = 4;
            (*fields.add(STD_TYPED_ARRAY_LENGTH_SLOT)).int32 = 2;
            let heap = (&mut h as *mut Heap).cast();
            let mut out = [VAL_UNDEFINED; 3];
            assert!(!lithrt_bytes_window(heap, VAL_NULL, 4, out.as_mut_ptr()));
            assert!(lithrt_bytes_window(heap, Value::from_ptr(view), 4, out.as_mut_ptr()));
            assert_eq!(out, [Value::from_ptr(bytes), Value::number(4.), Value::number(2.)]);
            (*fields.add(STD_TYPED_ARRAY_LENGTH_SLOT)).int32 = 3;
            assert!(!lithrt_bytes_window(heap, Value::from_ptr(view), 4, out.as_mut_ptr()));
            (*fields.add(STD_TYPED_ARRAY_LENGTH_SLOT)).int32 = 0;
            (*bytes).source = BytesSource::Detached;
            assert!(!lithrt_bytes_window(heap, Value::from_ptr(view), 4, out.as_mut_ptr()));
        }
    }

    #[test]
    fn bytes_window_follows_array_buffer_and_shared_array_buffer_state() {
        static KINDS: [SlotKind; 2] = [SlotKind::Value; 2];
        for brand in [STD_BRAND_ARRAY_BUFFER, STD_BRAND_SHARED_ARRAY_BUFFER] {
            let mut program = crate::test_support::Program::new();
            for (id, tag) in [(21, STD_BRAND_STD_STATE), (22, brand)] {
                let ty = &mut program._types[id];
                ty.kind = ObjectKind::Object;
                ty.flags = tag << TYPE_STD_BRAND_SHIFT;
                ty.slot_kinds = KINDS.as_ptr();
            }
            unsafe {
                let mut h = Heap::new(crate::heap::Mode::Detached, &*program.info);
                let bytes = new(&mut h, 12, Birth::Normal);
                let state = slot::new(&mut h, TypeId(21), Birth::Normal);
                let buffer = slot::new(&mut h, TypeId(22), Birth::Normal);
                let heap = (&mut h as *mut Heap).cast();
                let mut out = [VAL_UNDEFINED; 3];
                assert!(!lithrt_bytes_window(heap, Value::from_ptr(buffer), 4, out.as_mut_ptr()));
                (*state.add(1).cast::<Slot>().add(STD_BUFFER_STATE_TOKEN_SLOT)).value = Value::from_ptr(bytes);
                (*buffer.add(1).cast::<Slot>().add(STD_BUFFER_STATE_SLOT)).value = Value::from_ptr(state);
                assert!(lithrt_bytes_window(heap, Value::from_ptr(buffer), 4, out.as_mut_ptr()));
                assert_eq!(out, [Value::from_ptr(bytes), Value::number(0.), Value::number(3.)]);
            }
        }
    }

    #[test]
    fn sab_distinct_shells_preserve_overlap_in_both_directions() {
        unsafe {
            let mut h = Heap::detached();
            let p = shared::new_shared(&mut h, 8, Birth::Normal);
            let BytesSource::Shared(e) = &(*p).source else { unreachable!() };
            let q = from_source(&mut h, shared::share(e), true, Birth::Normal);
            let plain = new(&mut h, 8, Birth::Normal);
            assert_eq!(set(plain, 0, false, 0x12345678u32), STATUS_OK);
            assert_eq!(copy(q, 0, plain, 0, 4), STATUS_OK);
            assert_eq!(copy(q, 1, p, 0, 4), STATUS_OK);
            let mut x = 0u32;
            assert_eq!(get(q, 1, false, &mut x), STATUS_OK);
            assert_eq!(x, 0x12345678);
            assert_eq!(copy(p, 0, q, 1, 4), STATUS_OK);
            assert_eq!(copy(plain, 0, q, 0, 4), STATUS_OK);
            assert_eq!(get(plain, 0, true, &mut x), STATUS_OK);
            assert_eq!(x, 0x78563412);
            assert_eq!(set(q, 1, true, x), STATUS_OK);
            assert_eq!(set(q, 5, true, x), STATUS_INVALID_ARGUMENT);
            assert_eq!(copy(q, 5, plain, 0, 4), STATUS_INVALID_ARGUMENT);
            dispose(p);
            dispose(q);
        }
    }

    #[test]
    fn fixed_u16_buffer() {
        unsafe {
            let mut heap = Heap::detached();
            for n in [8, INLINE_BYTES + 8] {
                let p = new(&mut heap, n, Birth::Normal);
                let mut value = 1u16;
                assert_eq!(get(p, 0, true, &mut value), STATUS_OK);
                assert_eq!(value, 0);
                assert_eq!(set(p, 2, true, u16::MAX), STATUS_OK);
                assert_eq!(copy(p, 4, p, 2, 2), STATUS_OK);
                assert_eq!(get(p, 4, true, &mut value), STATUS_OK);
                assert_eq!(value, u16::MAX);
                assert_eq!(get(p, n, true, &mut value), STATUS_INVALID_ARGUMENT);
                assert_eq!(value, u16::MAX);
                dispose(p);
            }
        }
    }

    #[test]
    fn endian_bounds_overlap_transfer() {
        unsafe {
            for n in [16, 512] {
                let mut h = Heap::detached();
                let p = new(&mut h, n, Birth::Normal);
                assert_eq!(set(p, 1, true, 0x12345678u32), STATUS_OK);
                let mut x = 0u32;
                assert_eq!(get(p, 1, false, &mut x), STATUS_OK);
                assert_eq!(x, 0x78563412);
                assert_eq!(get(p, usize::MAX, true, &mut x), STATUS_INVALID_ARGUMENT);
                assert_eq!(x, 0x78563412);
                assert_eq!(copy(p, 2, p, 1, 4), STATUS_OK);
                assert_eq!(get(p, 2, true, &mut x), STATUS_OK);
                assert_eq!(x, 0x12345678);
                let e = detach(&mut h,p).unwrap();
                assert!(detach(&mut h,p).is_none());
                assert_eq!(get(p, 0, true, &mut x), STATUS_INVALID_ARGUMENT);
                let q = from_external(&mut h, e, Birth::Normal);
                assert_eq!(get(q, 2, true, &mut x), STATUS_OK);
                assert_eq!(x, 0x12345678);
                dispose(q);
                dispose(p);
            }
        }
    }
    #[test]
    fn bytecore_dedup_probe() {
        use crate::gc::{adopt, collect::{collect_with_roots, Strength}, roots::RootSnapshot, trace::CompiledTrace};
        unsafe {
            let mut source = crate::detached::Scope::with_program(core::ptr::null());
            let mut target = Heap::new(crate::heap::Mode::Isolate, ptr::null());
            let p = shared::new_shared(&mut source.heap, 4096, Birth::Normal);
            let mut roots = RootSnapshot::default();
            for i in 0..2 {
                let d = crate::detached::clone::clone_value(&mut source.heap, Value::from_ptr(p), &[]).unwrap();
                let q = adopt::adopt(&mut target, d).unwrap();
                assert_eq!(target.gc.external_bytes, 4096);
                if i == 0 {
                    roots.mark(q.as_ptr::<ObjectHeader>());
                }
            }
            // Equal lengths do not imply identical blocks.
            shared::new_shared(&mut target, 4096, Birth::Normal);
            assert_eq!(target.gc.external_bytes, 8192);
            let trace = CompiledTrace::new(&target);
            collect_with_roots(&mut target, &trace, Strength::Full, roots);
            assert_eq!(target.gc.external_bytes, 4096);
            collect_with_roots(&mut target, &trace, Strength::Full, RootSnapshot::default());
            assert_eq!(target.gc.external_bytes, 0);
            assert_eq!(source.heap.gc.external_bytes, 4096);
        }
    }

    #[test]
    fn exclusive_capacity_follows_detach_readoption_and_disposal() {
        unsafe {
            let mut h = Heap::detached();
            for n in [0, INLINE_BYTES, INLINE_BYTES + 1, 4096] {
                let p = new(&mut h, n, Birth::Normal);
                assert_eq!(h.gc.external_bytes, if n > INLINE_BYTES { n } else { 0 });
                let storage = detach(&mut h, p).unwrap();
                assert_eq!(h.gc.external_bytes, 0);
                let q = from_external(&mut h, storage, Birth::Normal);
                assert_eq!(h.gc.external_bytes, n);
                assert_eq!(h.gc.cyclic_live_bytes, 0);
                h.account_object(q.cast(), false);
                dispose(q);
                assert_eq!(h.gc.external_bytes, 0);
            }
        }
    }

    #[test]
    fn external_released_once() {
        unsafe {
            unsafe extern "C" fn release(p: *mut c_void) {
                *(p as *mut u32) += 1;
            }
            let mut h = Heap::detached();
            let mut calls = 0u32;
            let mut data = [7u8; 8];
            let p = from_external(
                &mut h,
                ExternalBytes {
                    data: data.as_mut_ptr(),
                    length: 8,
                    owner: ptr::addr_of_mut!(calls).cast(),
                    release: Some(release),
                },
                Birth::Normal,
            );
            let e = detach(&mut h,p).unwrap();
            dispose(p);
            assert_eq!(calls, 0);
            let q = from_external(&mut h, e, Birth::Normal);
            dispose(q);
            dispose(q);
            assert_eq!(calls, 1);
        }
    }
}

#[test]
fn numeric_sort_handles_unaligned_float_payloads_and_signed_bytes() {
    let mut bytes = [0, 255, 1, 128, 127];
    sort_numeric(&mut bytes, 1, true, false);
    assert_eq!(bytes, [128, 255, 0, 1, 127]);
    let nan1 = f64::from_bits(0xfff8_0000_0000_0001);
    let nan2 = f64::from_bits(0x7ff8_0000_0000_0002);
    let mut unaligned = vec![42];
    for x in [nan1, 0.0, -1.0, nan2, -0.0, 1.0] {
        unaligned.extend_from_slice(&x.to_le_bytes());
    }
    sort_numeric(&mut unaligned[1..], 8, false, true);
    assert_eq!(unaligned[0], 42);
    for (bytes, expected) in unaligned[1..].as_chunks::<8>().0.iter().zip([-1.0, -0.0, 0.0, 1.0, nan1, nan2]) {
        assert_eq!(*bytes, expected.to_le_bytes());
    }
}
