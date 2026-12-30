//! Managed ABI. Inputs are borrowed for the call. Pin partially constructed
//! arrays, records and keys across allocations, then transfer to owning edges.
use super::*;
use crate::{
    gc::count::{self, Birth::Normal},
    heap::Heap as RuntimeHeap,
    object::{array, ext, native, string, table},
};
use lith_abi::*;
use crate::object::string::Repr;
use std::{mem, ptr};

type Str = ObjectPtr<StringHeader>;
#[repr(C)]
struct Handle {
    header: NativeObject,
    compiled: Arc<CompiledRegExp>,
}
unsafe extern "C" fn trace(_: *mut NativeObject, _: *mut std::ffi::c_void, _: NativeVisitFn) {}
unsafe extern "C" fn dispose(p: *mut NativeObject) {
    ptr::drop_in_place(ptr::addr_of_mut!((*p.cast::<Handle>()).compiled));
}
struct VTable(NativeVTable);
// All pointers target static data. The payload contains no GC edges.
unsafe impl Sync for VTable {}
static TABLE: VTable = VTable(NativeVTable {
    type_id: ptr::null(),
    type_name: b"RegExp".as_ptr(),
    type_name_length: 6,
    size: mem::size_of::<Handle>(),
    align: mem::align_of::<Handle>(),
    data_offset: mem::offset_of!(Handle, compiled),
    // The program is immutable and in an Arc.
    flags: NATIVE_SEND,
    trace,
    drop: dispose,
    call: None,
});

pub(crate) unsafe fn is_handle(object: *const ObjectHeader) -> bool {
    (*object).type_id() == TYPE_OPAQUE && ptr::eq((*object.cast::<Handle>()).header.vtable, &TABLE.0)
}

/// Another handle of the same immutable program, for a clone. Null when memory runs out.
pub(crate) unsafe fn share(heap: &mut RuntimeHeap, source: *const ObjectHeader) -> *mut ObjectHeader {
    debug_assert!(is_handle(source));
    let target = heap.allocate(TYPE_OPAQUE, mem::size_of::<Handle>(), count::Birth::NoZct);
    if !target.is_null() {
        let to = target.cast::<Handle>();
        ptr::addr_of_mut!((*to).header.vtable).write(&TABLE.0);
        ptr::addr_of_mut!((*to).compiled).write((*source.cast::<Handle>()).compiled.clone());
    }
    target
}

unsafe fn get<'a>(v: Value) -> Option<&'a Arc<CompiledRegExp>> {
    let p = v.as_ptr::<Handle>();
    if !v.is_heap_ref() || !is_handle(p.cast()) {
        return None;
    }
    Some(&(*p).compiled)
}

// Node's driver FFI borrows two UTF-16 buffers. No isolate or heap is required.
#[no_mangle]
pub unsafe extern "C" fn lithrt_regex_validate(
    pattern: *const u16,
    length: u32,
    flags: *const u16,
    count: u32,
) -> bool {
    unsafe fn units<'a>(p: *const u16, n: u32) -> &'a [u16] {
        if n == 0 {
            &[]
        } else {
            std::slice::from_raw_parts(p, n as usize)
        }
    }
    compile(units(pattern, length), units(flags, count)).is_some()
}
const _: LithrtRegexValidateFn = lithrt_regex_validate;

#[no_mangle]
pub unsafe extern "C" fn lithrt_regex_create(
    iso: *mut Isolate,
    heap: *mut Heap,
    pattern: Str,
    flags: Str,
    invalid: ObjectPtr<ClosureObject>,
    out: *mut Value,
) -> Status {
    let pattern: Vec<_> = string::units(pattern.0.cast()).collect();
    let flags: Vec<_> = string::units(flags.0.cast()).collect();
    let Some(compiled) = compile(&pattern, &flags) else {
        // Only std owns the SyntaxError class. Its throwing helper sets the
        // pending exception and lithrt_call propagates STATUS_EXCEPTION.
        return native::lithrt_call(iso, invalid, ptr::null(), 0, out);
    };
    let p = native::lithrt_native_new(heap, TYPE_OPAQUE, &TABLE.0);
    if p.0.is_null() {
        return STATUS_OUT_OF_MEMORY;
    }
    ptr::addr_of_mut!((*p.0.cast::<Handle>()).compiled).write(compiled);
    out.write(p.value());
    STATUS_OK
}
const _: LithrtRegexCreateFn = lithrt_regex_create;

#[no_mangle]
pub unsafe extern "C" fn lithrt_regex_bits(handle: Value) -> u32 {
    get(handle).map_or(0, |r| r.bits as u32)
}
const _: LithrtRegexBitsFn = lithrt_regex_bits;

#[no_mangle]
pub unsafe extern "C" fn lithrt_regex_source(heap: *mut Heap, handle: Value) -> Str {
    let Some(r) = get(handle) else {
        return Str::null();
    };
    Str::from_header(string::from_utf16(&mut *heap.cast(), &r.source, Normal).cast())
}
const _: LithrtRegexSourceFn = lithrt_regex_source;

#[no_mangle]
pub unsafe extern "C" fn lithrt_regex_flags(heap: *mut Heap, handle: Value) -> Str {
    let Some(r) = get(handle) else {
        return Str::null();
    };
    Str::from_header(string::from_ascii(&mut *heap.cast(), r.flags.as_bytes(), Normal).cast())
}
const _: LithrtRegexFlagsFn = lithrt_regex_flags;

// Validators often see the same short subject repeatedly. Cache only
// offsets. captures() always constructs fresh JS values for the real input.
// Weak identity prevents ABA without pinning compiled programs in the heap.
type MatchKey = (usize, usize, Box<str>);
type CachedMatch = (std::sync::Weak<CompiledRegExp>, Option<Match>);
pub(crate) struct AsciiMatches(lru::LruCache<MatchKey, CachedMatch>);

impl Default for AsciiMatches {
    fn default() -> Self {
        Self(lru::LruCache::new(std::num::NonZeroUsize::new(16).unwrap()))
    }
}

impl AsciiMatches {
    fn find(&mut self, re: &Arc<CompiledRegExp>, text: &str, start: usize) -> Option<Match> {
        if start > text.len() { return None; }
        let sticky = re.bits & STICKY != 0;
        // Keep one byte for ^, multiline and word boundaries. Match the
        // original string on misses, including all lookbehind context.
        let base = if sticky && re.suffix_independent { start.saturating_sub(1) } else { 0 };
        let key = &text[base..];
        // Every miss copies and hashes the key: a lexer stepping /y along a long subject must not pay for the rest of it.
        if key.len() > 256 || re.capture_count > 16 {
            return re.run_pike_str(text, start, true);
        }
        let offset = start - base;
        let key = (Arc::as_ptr(re) as usize, offset, key.into());
        if let Some((_, result)) = self.0.get(&key) {
            let mut m = result.clone()?;
            for span in std::iter::once(&mut m.range).chain(m.captures.iter_mut().flatten()) {
                span.start += base;
                span.end += base;
            }
            return Some(m);
        }
        let result = re.run_pike_str(text, start, true);
        let mut relative = result.clone();
        if let Some(m) = &mut relative {
            for span in std::iter::once(&mut m.range).chain(m.captures.iter_mut().flatten()) {
                span.start -= base;
                span.end -= base;
            }
        }
        self.0.put(key, (Arc::downgrade(re), relative));
        result
    }
}

unsafe fn find(heap: &mut RuntimeHeap, r: &Arc<CompiledRegExp>, text: Str, start: u32) -> Option<Match> {
    let flat = string::flat(heap, text.0.cast());
    if flat.is_null() {
        return None;
    }
    match string::repr(flat) {
        Repr::Ascii(bytes) => {
            // SAFETY: repr(flat) reads TYPE_ASCII_STRING, whose immutable
            // payload contains only bytes below 128 (object/string/mod.rs).
            // Borrow only during matching. Match owns offsets, not input.
            debug_assert!(bytes.is_ascii());
            let subject = unsafe { std::str::from_utf8_unchecked(bytes) };
            heap.regex_matches.find(r, subject, start as usize)
        }
        Repr::Wide(units) if units.len() >= WIDE_CACHE_MIN && heap.collects() => find_wide(heap, r, text, units, start as usize),
        repr => r.find(repr, start as usize),
    }
}

/// A long wide string is transcoded to UTF-8 once and kept (retained) for the next call on the same string, so a /y or /g
/// loop over it costs O(delta) per exec instead of O(N). Short strings keep the per-call transcode.
const WIDE_CACHE_MIN: usize = 256;

unsafe fn find_wide(heap: &mut RuntimeHeap, r: &CompiledRegExp, text: Str, units: &[u16], start: usize) -> Option<Match> {
    let key = text.value();
    let unicode = r.is_unicode();
    if let Some(i) = heap.regex_wide.iter().position(|slot|
        matches!(slot, Some((k, t)) if k.0 == key.0 && t.matches(units, unicode))) {
        heap.regex_wide.swap(0, i);
    } else {
        let mut built = Box::new(WideText::new(units, unicode, String::new()));
        // Bound retained UTF-8 capacity and input units to 8 MiB per way.
        if built.utf8.as_ref().map_or(0, String::capacity) + units.len() * 2 > 8 << 20 {
            return r.find_wide(units, start, &mut built);
        }
        count::retain(key);
        heap.regex_wide.swap(0, 1);
        if let Some((old, _)) = heap.regex_wide[0].replace((key, built)) {
            count::release(heap, old);
        }
    }
    let (_, cache) = heap.regex_wide[0].as_mut()?;
    r.find_wide(units, start, cache)
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_regex_find(
    heap: *mut Heap,
    handle: Value,
    text: Str,
    start: u32,
    end: bool,
) -> i32 {
    let Some(r) = get(handle) else {
        return -1;
    };
    find(&mut *heap.cast(), r, text, start).map_or(-1, |m| (if end { m.end() } else { m.start() }) as i32)
}
const _: LithrtRegexFindFn = lithrt_regex_find;

unsafe fn pinned<T>(
    heap: &mut RuntimeHeap,
    v: Value,
    f: impl FnOnce(&mut RuntimeHeap) -> Option<T>,
) -> Option<T> {
    count::pin(v);
    let result = f(heap);
    count::unpin(heap, v);
    result
}

unsafe fn put(heap: &mut RuntimeHeap, obj: Value, key: &str, val: Value) -> Option<()> {
    pinned(heap, val, |heap| {
        let k = Str::from_header(string::from_utf8(heap, key.as_bytes(), Normal).cast());
        if k.0.is_null() {
            return None;
        }
        pinned(heap, k.value(), |heap| {
            ext::ext_set(heap, obj, k, val).then_some(())
        })
    })
}

unsafe fn captures(
    heap: &mut RuntimeHeap,
    r: &CompiledRegExp,
    text: Str,
    m: &Match,
    indices: bool,
) -> Option<Value> {
    let a = array::new(heap, TYPE_VALUE_ARRAY, r.capture_count + 1, Normal);
    if a.is_null() {
        return None;
    }
    let out = Value::from_ptr(a);
    pinned(heap, out, |heap| {
        if !indices {
            put(heap, out, "index", Value::from_f64(m.start() as f64))?;
            put(heap, out, "input", text.value())?;
        }
        let groups = if r.group_names.is_empty() {
            VAL_UNDEFINED
        } else {
            let p = table::new(heap, TYPE_RECORD, Normal);
            if p.is_null() {
                return None;
            }
            Value::from_ptr(p)
        };
        put(heap, out, "groups", groups)?;
        for (i, range) in m.groups().enumerate() {
            let v = match range {
                None => VAL_UNDEFINED,
                Some(span) if indices => {
                    let pair = array::new(heap, TYPE_VALUE_ARRAY, 2, Normal);
                    if pair.is_null() {
                        return None;
                    }
                    array::set(heap, pair.cast(), 0, Value::from_f64(span.start as f64));
                    array::set(heap, pair.cast(), 1, Value::from_f64(span.end as f64));
                    Value::from_ptr(pair)
                }
                Some(span) => {
                    let s = string::slice(heap, text.0.cast(), span.start as u32, span.end as u32, Normal);
                    if s.is_null() {
                        return None;
                    }
                    Value::from_ptr(s)
                }
            };
            if array::set(heap, a.cast(), i as u32, v) != STATUS_OK {
                return None;
            }
            if i != 0 && !r.group_names.is_empty() {
                let name = &r.group_names[i - 1];
                if !name.is_empty() && (v != VAL_UNDEFINED || !r.group_names[..i - 1].contains(name)) {
                    put(heap, groups, name, v)?;
                }
            }
        }
        if !indices && r.bits & INDICES != 0 {
            let spans = captures(heap, r, text, m, true)?;
            put(heap, out, "indices", spans)?;
        }
        Some(out)
    })
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_regex_exec(
    heap: *mut Heap,
    handle: Value,
    text: Str,
    start: u32,
    out: *mut Value,
) -> Status {
    let Some(r) = get(handle) else {
        return STATUS_INVALID_ARGUMENT;
    };
    let heap = &mut *heap.cast();
    let result = match find(heap, r, text, start) {
        Some(m) => captures(heap, r, text, &m, false),
        None => Some(VAL_NULL),
    };
    let Some(v) = result else {
        return STATUS_OUT_OF_MEMORY;
    };
    out.write(v);
    STATUS_OK
}
const _: LithrtRegexExecFn = lithrt_regex_exec;

#[test]
fn ascii_borrow_preserves_lookbehind_across_distinct_subjects() {
    let mut heap = RuntimeHeap::detached();
    let re = compile(&"(?<=a)b".encode_utf16().collect::<Vec<_>>(), &[b'y' as u16]).unwrap();
    unsafe {
        let mut bytes = b"ab".repeat(4096);
        let a = Str::from_header(string::from_ascii(&mut heap, &bytes, Normal).cast());
        assert_eq!(find(&mut heap, &re, a, 8191).unwrap().range(), 8191..8192);
        assert_eq!(find(&mut heap, &re, a, 1).unwrap().range(), 1..2);
        assert!(find(&mut heap, &re, a, 0).is_none());
        bytes[0] = b'c';
        let b = Str::from_header(string::from_ascii(&mut heap, &bytes, Normal).cast());
        assert!(find(&mut heap, &re, b, 1).is_none());
        assert_eq!(find(&mut heap, &re, a, 1).unwrap().range(), 1..2);
    }
}

#[test]
fn cached_offsets_rebase_and_respect_context() {
    let mut cache = AsciiMatches::default();
    let sticky = |p: &str| compile(&p.encode_utf16().collect::<Vec<_>>(), &[b'y' as u16]).unwrap();
    let word = sticky(r"\b(a)(b)?");
    for (text, at) in [(" ab", 1), ("long ab", 5), (" ab", 1)] {
        let m = cache.find(&word, text, at).unwrap();
        assert_eq!(m.range, at..at + 2);
        assert_eq!(m.captures, vec![Some(at..at + 1), Some(at + 1..at + 2)]);
    }
    assert!(cache.find(&word, "xab", 1).is_none());
    let behind = sticky("(?<=ax)b");
    assert!(cache.find(&behind, "axb", 2).is_some());
    assert!(cache.find(&behind, "bxb", 2).is_none());
    assert!(cache.find(&sticky("^b"), "xb", 1).is_none());
    let entries = cache.0.len();
    assert!(cache.find(&word, &" ab".repeat(100), 1).is_some());
    assert_eq!(cache.0.len(), entries, "a long suffix is not copied");
}

#[test]
fn detached_wide_search_does_not_retain_subject() {
    unsafe {
        let re = compile(&[0x400], &[]).unwrap();
        for mode in [crate::heap::Mode::Detached, crate::heap::Mode::Isolate] {
            let mut heap = RuntimeHeap::new(mode, ptr::null());
            let p = string::from_utf16(&mut heap, &[0x400; WIDE_CACHE_MIN], Normal);
            let before = (*p).header.ref_count;
            for i in 0..2 {
                assert_eq!(find(&mut heap, &re, Str::from_header(p.cast()), i).unwrap().range(), i as usize..i as usize + 1);
            }
            assert_eq!((*p).header.ref_count, before + u32::from(heap.collects()));
        }
    }
}

#[test]
fn a_clone_shares_the_compiled_program() {
    use crate::{detached::clone::clone_value, gc::adopt::adopt, heap::Mode};
    let _turnover = super::TURNOVER.lock(); // the pool holds one of the counted references
    unsafe {
        let re = compile(&"a(b)".encode_utf16().collect::<Vec<_>>(), &[b'g' as u16]).unwrap();
        let before = Arc::strong_count(&re);
        let mut source = RuntimeHeap::new(Mode::Isolate, ptr::null());
        let handle = native::lithrt_native_new((&mut source as *mut RuntimeHeap).cast(), TYPE_OPAQUE, &TABLE.0);
        ptr::addr_of_mut!((*handle.0.cast::<Handle>()).compiled).write(re.clone());
        let payload = clone_value(&mut source, handle.value(), &[]).unwrap();
        assert_eq!(Arc::strong_count(&re), before + 2);
        std::thread::spawn(move || {
            let mut receiver = RuntimeHeap::new(Mode::Isolate, ptr::null());
            let copy = adopt(&mut receiver, payload).unwrap();
            assert_eq!(get(copy).unwrap().flags.as_ref(), "g");
            count::dispose(&mut receiver, copy.0 as *mut ObjectHeader, &crate::gc::trace::CompiledTrace::EMPTY,
                &crate::gc::roots::RootSnapshot::default());
            assert_eq!(receiver.allocator.live_bytes, 0);
        }).join().unwrap();
        assert_eq!(Arc::strong_count(&re), before + 1);
    }
}
