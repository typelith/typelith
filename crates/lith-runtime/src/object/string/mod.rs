//! Immutable UTF-16 semantics over three physical representations. UTF-8 is
//! validated WTF-8. Read-only literals never receive hash/cache writes.
//!
//! Representation invariant: a string whose code units are all ASCII is an AsciiString. A Utf16String, a Utf8String
//! and a Utf8String's UTF-16 cache always hold at least one unit >= 0x80. Every constructor keeps it: `from_utf16`
//! and `from_utf8` narrow all-ASCII input, `concat` / `slice` / `casing` / `from_codes` pick the representation from
//! the units they produce, and the compiler emits a literal as UTF-16 only when it has a non-ASCII unit.
//! Hence an ASCII string never equals a non-ASCII one, an ASCII haystack
//! never contains a non-ASCII needle, a concatenation with a non-ASCII side is non-ASCII, and `is_ascii` is O(1).
//! Checked by `debug_assert`s here and by the differential tests (object/string_reference.rs).
//!
//! Hot operations dispatch on [`Repr`] and work on slices; the unit iterator [`Units`] is only for WTF-8 payloads
//! without a cache (and callers outside this module).
use super::*;
use crate::text::{case, encoding};
use std::{vec, vec::Vec};
use core::cmp::Ordering;
use core::slice;

pub(crate) mod shared;
pub type StringPtr = *mut StringHeader;
#[inline]
fn allocation_size(prefix: usize, payload: usize) -> usize {
    // Borrowed repr(C) DSTs include trailing padding. The large allocator keeps
    // the exact requested size, unlike small size classes which round to 16.
    (prefix + payload).next_multiple_of(mem::align_of::<Utf8String<[u8; 0]>>())
}
/// The borrowed header keeps the variant view from outliving its owner. The
/// caller must not mutate caches or free the object while the view is borrowed.
/// Shared ASCII views have no inline DST. Use repr for general string input.
pub unsafe fn variant(s: &StringHeader) -> Option<StringVariant<'_>> {
    let p = s as *const StringHeader;
    Some(match s.header.type_id() {
        TYPE_ASCII_STRING if s.header.type_and_flags & HF_SHARED_ASCII != 0 => return None,
        TYPE_ASCII_STRING => StringVariant::Ascii(
            &*(ptr::slice_from_raw_parts(p.cast::<u8>(), s.length as usize) as *const AsciiString),
        ),
        TYPE_UTF16_STRING => StringVariant::Utf16(
            &*(ptr::slice_from_raw_parts(p.cast::<u16>(), s.length as usize) as *const Utf16String),
        ),
        TYPE_UTF8_STRING => {
            let n = (*p.cast::<Utf8String<[u8; 0]>>()).byte_length;
            StringVariant::Utf8(
                &*(ptr::slice_from_raw_parts(p.cast::<u8>(), n as usize) as *const Utf8String),
            )
        }
        _ => return None,
    })
}
/// The payload of a string as a slice: its bytes (ASCII), its code units (UTF-16, also a Utf8String's UTF-16 cache)
/// or its WTF-8 bytes (a Utf8String without a cache). Borrowed like `variant`: the string must stay alive and its
/// cache must not be replaced while the slice is used (objects never move; a cache is never freed before its owner).
#[derive(Clone, Copy)]
pub enum Repr<'a> {
    Ascii(&'a [u8]),
    Wide(&'a [u16]),
    Wtf8(&'a [u8]),
}
#[inline(always)]
pub unsafe fn repr<'a>(s: StringPtr) -> Repr<'a> {
    let n = (*s).length as usize;
    match (*s).header.type_id() {
        TYPE_ASCII_STRING => Repr::Ascii(shared::bytes(s)),
        TYPE_UTF16_STRING => Repr::Wide(slice::from_raw_parts(s.add(1).cast(), n)),
        ty => {
            debug_assert!(ty == TYPE_UTF8_STRING, "string type required");
            let p = s.cast::<Utf8String<[u8; 0]>>();
            let cached = (*p).utf16.0;
            if cached.is_null() {
                Repr::Wtf8(slice::from_raw_parts(p.add(1).cast(), (*p).byte_length as usize))
            } else {
                Repr::Wide(slice::from_raw_parts(cached.cast::<StringHeader>().add(1).cast(), n))
            }
        }
    }
}
/// `repr`, with an uncached, non-static Utf8String first given its UTF-16 cache (`flat`): for operations whose cost
/// would otherwise be a decode per call.
#[inline]
unsafe fn flat_repr<'a>(heap: &mut Heap, s: StringPtr) -> Repr<'a> {
    let r = repr(s);
    if matches!(r, Repr::Wtf8(_)) && (*s).header.type_and_flags & HF_STATIC == 0 {
        let f = flat(heap, s);
        if !f.is_null() {
            return repr(f);
        }
    }
    r
}
/// `s`, or its UTF-16 cache (built here) when it is an uncached, non-static Utf8String.
#[inline]
unsafe fn flat_or_self(heap: &mut Heap, s: StringPtr) -> StringPtr {
    if (*s).header.type_id() != TYPE_UTF8_STRING || (*s).header.type_and_flags & HF_STATIC != 0 {
        return s;
    }
    let f = flat(heap, s);
    if f.is_null() {
        s
    } else {
        f
    }
}
#[derive(Clone)]
pub struct Units<'a> {
    bytes: &'a [u8],
    wide: &'a [u16],
    at: usize,
    pending: Option<u16>,
    ascii: bool,
}
impl Iterator for Units<'_> {
    type Item = u16;
    fn next(&mut self) -> Option<u16> {
        if let Some(x) = self.pending.take() {
            return Some(x);
        }
        if !self.wide.is_empty() {
            let x = self.wide.get(self.at).copied();
            self.at += usize::from(x.is_some());
            return x;
        }
        if self.ascii {
            let x = self.bytes.get(self.at).copied();
            self.at += usize::from(x.is_some());
            return x.map(u16::from);
        }
        let (cp, n) = encoding::read_utf8(self.bytes.get(self.at..)?)?;
        self.at += n;
        if cp < 0x10000 {
            Some(cp as u16)
        } else {
            let cp = cp - 0x10000;
            self.pending = Some(0xdc00 + (cp & 1023) as u16);
            Some(0xd800 + (cp >> 10) as u16)
        }
    }
    /// ASCII and UTF-16 payloads seek in O(1): `skip(start)` (slice, index_of) and `nth` were linear in the position,
    /// which made a scanner that slices as it goes (JSON.parse's strings) quadratic in the text's length.
    fn nth(&mut self, n: usize) -> Option<u16> {
        if self.pending.is_none() && (self.ascii || !self.wide.is_empty()) {
            self.at = self.at.saturating_add(n);
            return self.next();
        }
        for _ in 0..n {
            self.next()?;
        }
        self.next()
    }
    fn size_hint(&self) -> (usize, Option<usize>) {
        let pending = usize::from(self.pending.is_some());
        if !self.wide.is_empty() {
            let n = self.wide.len().saturating_sub(self.at);
            return (n, Some(n));
        }
        let rest = self.bytes.len().saturating_sub(self.at);
        if self.ascii {
            return (rest, Some(rest));
        }
        // a WTF-8 code point takes 1..=3 bytes per unit (4 bytes make 2 units)
        (rest.div_ceil(3) + pending, Some(rest + pending))
    }
}
#[inline]
fn wtf8_units(bytes: &[u8]) -> Units<'_> {
    Units {
        bytes,
        wide: &[],
        at: 0,
        pending: None,
        ascii: false,
    }
}
#[inline]
fn repr_units<'a>(r: Repr<'a>) -> Units<'a> {
    match r {
        Repr::Ascii(bytes) => Units {
            bytes,
            wide: &[],
            at: 0,
            pending: None,
            ascii: true,
        },
        Repr::Wide(wide) => Units {
            bytes: &[],
            wide,
            at: 0,
            pending: None,
            ascii: false,
        },
        Repr::Wtf8(bytes) => wtf8_units(bytes),
    }
}
/// The units of a WTF-8 payload from unit `start` on (a pair split by `start` yields its low half first).
#[inline]
fn wtf8_units_from(bytes: &[u8], start: usize) -> Units<'_> {
    let mut it = wtf8_units(bytes);
    if start > 0 {
        it.nth(start - 1);
    }
    it
}
pub unsafe fn units<'a>(s: StringPtr) -> Units<'a> {
    repr_units(repr(s))
}
/// Every unit < 0x80; blocks of 16 are OR-reduced (vectorized) instead of tested one by one.
#[inline]
pub fn ascii16(d: &[u16]) -> bool {
    let (blocks, rest) = d.as_chunks::<16>();
    for b in blocks {
        let mut o = 0u16;
        for &x in b {
            o |= x;
        }
        if o >= 0x80 {
            return false;
        }
    }
    rest.iter().fold(0u16, |a, &x| a | x) < 0x80
}
#[inline]
fn widen(from: &[u8], to: &mut [u16]) {
    for (o, &b) in to.iter_mut().zip(from) {
        *o = u16::from(b);
    }
}
/// Whether `start..start + count` lies in a string of `length` units and fits `capacity` (a non-empty range needs a
/// destination).
#[inline]
fn range_ok(length: u32, start: u32, count: u32, capacity: u32, dest_null: bool) -> bool {
    start <= length && count <= length - start && count <= capacity && !(count > 0 && dest_null)
}
/// Stores the units of `r` (exactly `n` of them) at `out`.
#[inline]
unsafe fn write_units(r: Repr<'_>, out: *mut u16, n: usize) {
    match r {
        Repr::Ascii(b) => widen(b, slice::from_raw_parts_mut(out, b.len())),
        Repr::Wide(w) => ptr::copy_nonoverlapping(w.as_ptr(), out, w.len()),
        Repr::Wtf8(b) => {
            let done = encoding::utf8_to_utf16(b, slice::from_raw_parts_mut(out, n));
            debug_assert_eq!(done, Ok(n));
        }
    }
}
const FNV_OFFSET: u32 = 2166136261;
const FNV_PRIME: u32 = 16777619;
/// The string hash of a sequence of code units: FNV-1a over the units (not the physical bytes, so all three
/// representations of a string hash alike), 0 mapped to 1 (0 marks "not computed" in the header). The compiler
/// precomputes the same for literals (emit/ir/m5-support.ts of the compiler; `literal_hash_vectors` pins both).
const fn fnv_finish(h: u32) -> u32 {
    if h == 0 {
        1
    } else {
        h
    }
}
#[inline]
fn hash_bytes(b: &[u8]) -> u32 {
    let mut h = FNV_OFFSET;
    for &x in b {
        h = (h ^ x as u32).wrapping_mul(FNV_PRIME);
    }
    fnv_finish(h)
}
#[inline]
fn hash_units(it: impl Iterator<Item = u16>) -> u32 {
    let mut h = FNV_OFFSET;
    for x in it {
        h = (h ^ x as u32).wrapping_mul(FNV_PRIME);
    }
    fnv_finish(h)
}
/// The resident strings "" and the 128 one-unit ASCII strings (static: immortal, read-only, hash precomputed).
/// One-unit results (charAt, s[i], fromCharCode, short slices) return these instead of allocating.
#[repr(C, align(16))]
struct Resident(AsciiString<[u8; 4]>);
const fn resident(length: u32, c: u8) -> Resident {
    let mut h = FNV_OFFSET;
    if length == 1 {
        h = (h ^ c as u32).wrapping_mul(FNV_PRIME);
    }
    Resident(AsciiString {
        prefix: StringHeader {
            header: ObjectHeader {
                ref_count: IMMORTAL_COUNT,
                type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC | HF_READ_ONLY,
            },
            length,
            hash: fnv_finish(h),
        },
        bytes: [c, 0, 0, 0],
    })
}
static RESIDENT: [Resident; 129] = {
    let mut t = [const { resident(0, 0) }; 129];
    let mut c = 0;
    while c < 128 {
        t[c] = resident(1, c as u8);
        c += 1;
    }
    t
};
/// The resident string of `bytes` (at most one byte, < 0x80).
#[inline(always)]
fn resident_of(bytes: &[u8]) -> StringPtr {
    debug_assert!(bytes.len() <= 1 && bytes.is_ascii());
    let i = match bytes.first() {
        Some(&c) => (c & 0x7f) as usize,
        None => 128,
    };
    ptr::addr_of!(RESIDENT[i].0.prefix).cast_mut()
}
/// The caller must fill the writable ASCII payload before the next collection point.
pub(crate) unsafe fn new_ascii(heap: &mut Heap, length: u32, birth: Birth) -> StringPtr {
    payload(heap, TYPE_ASCII_STRING, length as usize, length as usize, birth, false)
}
/// The caller must fill the writable UTF-16 payload before the next collection point.
unsafe fn new_wide(heap: &mut Heap, length: u32, birth: Birth) -> StringPtr {
    payload(heap, TYPE_UTF16_STRING, length as usize, length as usize * 2, birth, false)
}
unsafe fn copy_payload(heap: &mut Heap, kind: TypeId, length: usize, bytes: usize, birth: Birth) -> StringPtr {
    payload(heap, kind, length, bytes, birth, true)
}
/// The longest string in UTF-16 units, as in V8. Every string gets its storage here or from `shared::view`, which only
/// names part of one.
pub(crate) const MAX_LENGTH: usize = (1 << 29) - 24;
unsafe fn payload(heap: &mut Heap, kind: TypeId, length: usize, bytes: usize, birth: Birth, copy: bool) -> StringPtr {
    if length > MAX_LENGTH {
        return ptr::null_mut();
    }
    let prefix = if kind == TYPE_UTF8_STRING { mem::size_of::<Utf8String<[u8; 0]>>() } else { mem::size_of::<StringHeader>() };
    let overwrite = if copy { prefix..prefix + bytes } else { 0..0 };
    let p = heap.allocate_for_copy(kind, allocation_size(prefix, bytes), birth, overwrite).cast::<StringHeader>();
    if !p.is_null() {
        (*p).length = length as u32;
        if kind == TYPE_ASCII_STRING && length >= shared::MIN {
            heap.account_object(p.cast(), true);
        }
    }
    p
}
/// An ASCII string of `data` (all < 0x80, at most u32::MAX bytes, not checked); a resident string when short.
#[inline]
pub(super) unsafe fn ascii_copy(heap: &mut Heap, data: &[u8], birth: Birth) -> StringPtr {
    if data.len() <= 1 {
        return resident_of(data);
    }
    let p = copy_payload(heap, TYPE_ASCII_STRING, data.len(), data.len(), birth);
    if !p.is_null() {
        ptr::copy_nonoverlapping(data.as_ptr(), p.add(1).cast(), data.len());
    }
    p
}
pub unsafe fn from_ascii(heap: &mut Heap, data: &[u8], birth: Birth) -> StringPtr {
    if !data.is_ascii() || data.len() > u32::MAX as usize {
        return ptr::null_mut();
    }
    ascii_copy(heap, data, birth)
}
#[inline(always)]
pub unsafe fn from_utf16(heap: &mut Heap, data: &[u16], birth: Birth) -> StringPtr {
    // Keep the resident cases in the caller, outside the allocating path.
    match data {
        [] => resident_of(&[]),
        [c] if *c < 0x80 => resident_of(&[*c as u8]),
        _ => copy_utf16(heap, data, birth),
    }
}
unsafe fn copy_utf16(heap: &mut Heap, data: &[u16], birth: Birth) -> StringPtr {
    if data.len() > u32::MAX as usize {
        return ptr::null_mut();
    }
    if ascii16(data) {
        // narrowed straight into the new string (no intermediate byte vector)
        let p = copy_payload(heap, TYPE_ASCII_STRING, data.len(), data.len(), birth);
        if !p.is_null() {
            let out = p.add(1).cast::<u8>();
            for (i, &x) in data.iter().enumerate() {
                *out.add(i) = x as u8;
            }
        }
        return p;
    }
    let p = copy_payload(heap, TYPE_UTF16_STRING, data.len(), data.len() * 2, birth);
    if !p.is_null() {
        ptr::copy_nonoverlapping(data.as_ptr(), p.add(1).cast(), data.len());
    }
    p
}
pub unsafe fn from_utf8(heap: &mut Heap, data: &[u8], birth: Birth) -> StringPtr {
    if data.is_ascii() {
        return from_ascii(heap, data, birth);
    }
    let Ok(n) = encoding::utf16_len(data) else {
        return ptr::null_mut();
    };
    from_utf8_units(heap, data, n, birth)
}
/// A Utf8String of `data`, validated WTF-8 with at least one byte >= 0x80 and `n` UTF-16 units (not checked); null when
/// too long or out of memory. For callers that validated and counted already (object/text_codec.rs).
pub(crate) unsafe fn from_utf8_units(heap: &mut Heap, data: &[u8], n: usize, birth: Birth) -> StringPtr {
    debug_assert!(!data.is_ascii() && encoding::utf16_len(data) == Ok(n));
    if data.len() > u32::MAX as usize || n > u32::MAX as usize {
        return ptr::null_mut();
    }
    let p = copy_payload(heap, TYPE_UTF8_STRING, n, data.len(), birth).cast::<Utf8String<[u8; 0]>>();
    if !p.is_null() {
        (*p).byte_length = data.len() as u32;
        ptr::copy_nonoverlapping(data.as_ptr(), p.add(1).cast(), data.len());
    }
    p.cast()
}
pub unsafe fn flat(heap: &mut Heap, s: StringPtr) -> StringPtr {
    if (*s).header.type_id() != TYPE_UTF8_STRING {
        return s;
    }
    let p = s.cast::<Utf8String<[u8; 0]>>();
    if !(*p).utf16.0.is_null() {
        return (*p).utf16.0.cast();
    }
    let n = (*s).length;
    let q = if (*s).header.type_and_flags & HF_STATIC != 0 {
        new_wide(heap, n, Birth::Normal)
    } else {
        // Quiet allocation: mutating an existing object's cache is not a GC point.
        let q = heap
            .allocator
            .allocate(allocation_size(16, n as usize * 2))
            .cast::<StringHeader>();
        if !q.is_null() {
            (*q).header.type_and_flags |= TYPE_UTF16_STRING.0;
            (*q).length = n;
        }
        q
    };
    if q.is_null() {
        return q;
    }
    // decoded straight into the new string (re-read the payload: `new_wide` may have collected, objects do not move)
    let bytes = slice::from_raw_parts(p.add(1).cast::<u8>(), (*p).byte_length as usize);
    write_units(Repr::Wtf8(bytes), q.add(1).cast(), n as usize);
    debug_assert!(!ascii16(slice::from_raw_parts(q.add(1).cast::<u16>(), n as usize)));
    if (*s).header.type_and_flags & HF_STATIC != 0 {
        return q;
    }
    count::retain(Value::from_ptr(q));
    (*p).utf16 = ObjectPtr::from_header(q.cast());
    q
}
/// Indexed reads past this many units build the UTF-16 cache of a Utf8String
/// (`flat`) instead of decoding from the start each time: a loop that reads
/// every unit of a UTF-8 string was O(n^2) (scanners over file text, JSON).
const INDEXED_FLAT_FROM: u32 = 32;
/// The string to read unit `index` of: `s`, or its UTF-16 cache when `s` is an
/// uncached, non-static Utf8String read past INDEXED_FLAT_FROM. Static strings
/// get no cache (`flat` would allocate a copy per call), so they keep the scan.
pub unsafe fn indexed(heap: &mut Heap, s: StringPtr, index: u32) -> StringPtr {
    if index < INDEXED_FLAT_FROM
        || index >= (*s).length
        || (*s).header.type_id() != TYPE_UTF8_STRING
        || (*s).header.type_and_flags & HF_STATIC != 0
    {
        return s;
    }
    let f = flat(heap, s);
    if f.is_null() {
        s
    } else {
        f
    }
}
#[inline]
pub unsafe fn code_unit(s: StringPtr, index: u32) -> u32 {
    if index >= (*s).length {
        return u32::MAX;
    }
    match (*s).header.type_id() {
        TYPE_ASCII_STRING => *shared::bytes(s).get_unchecked(index as usize) as u32,
        TYPE_UTF16_STRING => *s.add(1).cast::<u16>().add(index as usize) as u32,
        TYPE_UTF8_STRING => {
            let cached = (*s.cast::<Utf8String<[u8; 0]>>()).utf16.0;
            if !cached.is_null() {
                code_unit(cached.cast(), index)
            } else {
                units(s).nth(index as usize).map_or(u32::MAX, u32::from)
            }
        }
        _ => unreachable!("string type required"),
    }
}
/// WTF-8 here may spell a surrogate pair as two 3-byte surrogates (validated input allows it) as well as one 4-byte
/// sequence; without a surrogate lead byte pattern (0xED 0xA0..=0xBF) the bytes are the canonical form of their units.
#[inline]
fn wtf8_canonical(b: &[u8]) -> bool {
    find_one(b, 0xed).is_none()
}
#[inline]
pub unsafe fn equals(a: StringPtr, b: StringPtr) -> bool {
    if a == b {
        return true;
    }
    if (*a).length != (*b).length {
        return false;
    }
    let (ha, hb) = ((*a).hash, (*b).hash);
    if ha != 0 && hb != 0 && ha != hb {
        return false;
    }
    match (repr(a), repr(b)) {
        (Repr::Ascii(x), Repr::Ascii(y)) => x == y,
        (Repr::Wide(x), Repr::Wide(y)) => x == y,
        // the invariant: a non-ASCII string never equals an ASCII one
        (Repr::Ascii(_), _) | (_, Repr::Ascii(_)) => false,
        (Repr::Wtf8(x), Repr::Wtf8(y)) if x == y => true,
        (Repr::Wtf8(x), Repr::Wtf8(y)) if wtf8_canonical(x) && wtf8_canonical(y) => false,
        (x, y) => repr_units(x).eq(repr_units(y)),
    }
}
/// Code unit order of two payloads of either width (bytes widen to units; same-width slices order alike).
#[inline]
fn cmp_slices<A: Unit, B: Unit>(a: &[A], b: &[B]) -> Ordering {
    for (&x, &y) in a.iter().zip(b) {
        if x.unit() != y.unit() {
            return x.unit().cmp(&y.unit());
        }
    }
    a.len().cmp(&b.len())
}
pub unsafe fn compare(a: StringPtr, b: StringPtr) -> i32 {
    let order = if a == b {
        Ordering::Equal
    } else {
        match (repr(a), repr(b)) {
            (Repr::Ascii(x), Repr::Ascii(y)) => x.cmp(y),
            (Repr::Wide(x), Repr::Wide(y)) => x.cmp(y),
            (Repr::Ascii(x), Repr::Wide(y)) => cmp_slices(x, y),
            (Repr::Wide(x), Repr::Ascii(y)) => cmp_slices(x, y),
            (x, y) => repr_units(x).cmp(repr_units(y)),
        }
    };
    order as i32
}
pub unsafe fn hash(s: StringPtr) -> u32 {
    if (*s).hash != 0 {
        return (*s).hash;
    }
    // Hash code units, not physical bytes: equal strings in all three forms hash alike.
    let h = match repr(s) {
        Repr::Ascii(b) => hash_bytes(b),
        Repr::Wide(w) => hash_units(w.iter().copied()),
        Repr::Wtf8(b) => hash_units(wtf8_units(b)),
    };
    if (*s).header.type_and_flags & HF_STATIC == 0 {
        (*s).hash = h;
    }
    h
}
/// The hash `hash` computes for these code units (the compiler's literal hashes are checked against it).
pub fn hash_of_units(units: &[u16]) -> u32 {
    hash_units(units.iter().copied())
}
/// Copy a part into a fresh ASCII result. Single-unit pieces (including
/// separators) need only a load and store, with no variable-size memcpy.
#[inline(always)]
unsafe fn copy_part(src: *const u8, out: *mut u8, len: usize) {
    if len == 1 {
        out.write(src.read());
    } else {
        ptr::copy_nonoverlapping(src, out, len);
    }
}
/// A concatenation is ASCII exactly when both sides are (the invariant): two block copies, or one UTF-16 string the
/// sides are written into (an ASCII side widened, a WTF-8 side decoded in place). No intermediate vector, no scan.
/// An empty side returns the other string itself (strings are immutable; like `flat`'s cache, the result is not new).
pub unsafe fn concat(heap: &mut Heap, a: StringPtr, b: StringPtr, birth: Birth) -> StringPtr {
    let (la, lb) = ((*a).length, (*b).length);
    let Some(n) = la.checked_add(lb) else {
        return ptr::null_mut();
    };
    if la == 0 {
        return b;
    }
    if lb == 0 {
        return a;
    }
    if (*a).header.type_id() == TYPE_ASCII_STRING && (*b).header.type_id() == TYPE_ASCII_STRING {
        return shared::join(heap, &[a, b], n, birth);
    }
    let p = copy_payload(heap, TYPE_UTF16_STRING, n as usize, n as usize * 2, birth);
    if !p.is_null() {
        // the payloads are read after the allocation (a collection may run there; the caller holds both operands)
        let out = p.add(1).cast::<u16>();
        write_units(repr(a), out, la as usize);
        write_units(repr(b), out.add(la as usize), lb as usize);
    }
    p
}
/// `parts[0] + parts[1] + …` in one allocation (the compiler fuses a chain of `+` on strings into one call).
/// The result is exactly what the chain of binary `concat`s would give: ASCII when every non-empty part is ASCII,
/// otherwise UTF-16; when at most one part is non-empty that part itself (all empty: the last part), as `concat` returns
/// the other side of an empty one. Null when the result is too long or the allocation fails, like `concat`.
pub unsafe fn concat_n(heap: &mut Heap, parts: &[StringPtr], birth: Birth) -> StringPtr {
    if let &[a, b] = parts {
        return concat(heap, a, b, birth);
    }
    let Some(&last) = parts.last() else {
        return ptr::null_mut();
    };
    let mut n: u32 = 0;
    let mut ascii = true;
    let mut nonempty = 0usize;
    let mut only = last;
    for &p in parts {
        let l = (*p).length;
        if l == 0 {
            continue;
        }
        let Some(m) = n.checked_add(l) else {
            return ptr::null_mut();
        };
        n = m;
        nonempty += 1;
        only = p;
        if (*p).header.type_id() != TYPE_ASCII_STRING {
            ascii = false;
        }
    }
    if nonempty <= 1 {
        return only;
    }
    // the payloads are read after the allocation (a collection may run there; the caller holds every part)
    if ascii {
        return shared::join(heap, parts, n, birth);
    }
    let r = copy_payload(heap, TYPE_UTF16_STRING, n as usize, n as usize * 2, birth);
    if !r.is_null() {
        let mut out = r.add(1).cast::<u16>();
        for &p in parts {
            let l = (*p).length as usize;
            if l != 0 {
                write_units(repr(p), out, l);
                out = out.add(l);
            }
        }
    }
    r
}
pub unsafe fn slice(
    heap: &mut Heap,
    s: StringPtr,
    start: u32,
    end: u32,
    birth: Birth,
) -> StringPtr {
    if start > end || end > (*s).length {
        return ptr::null_mut();
    }
    if start == 0 && end == (*s).length {
        // the whole string: it is immutable, so the string itself
        return s;
    }
    // A short copy can hold just the payload pointer across allocation. Its flat owner is a conservative root.
    let (from, n) = (start as usize, (end - start) as usize);
    match repr(s) {
        Repr::Ascii(b) => shared::substring(heap, s, from, n, birth)
            .unwrap_or_else(|| ascii_copy(heap, &b[from..from + n], birth)),
        Repr::Wide(w) => from_utf16(heap, &w[from..from + n], birth),
        Repr::Wtf8(bytes) => {
            if start >= INDEXED_FLAT_FROM && (*s).header.type_and_flags & HF_STATIC == 0 {
                // seeking from the start per call would make a scanner quadratic: decode once into the cache
                let f = flat(heap, s);
                if !f.is_null() {
                    return slice(heap, f, start, end, birth);
                }
            }
            let it = wtf8_units_from(bytes, from);
            let ascii = it.clone().take(n).all(|u| u < 0x80);
            if ascii && n <= 1 {
                return resident_of(&[it.clone().next().unwrap_or(0) as u8][..n]);
            }
            let p = if ascii {
                new_ascii(heap, n as u32, birth)
            } else {
                new_wide(heap, n as u32, birth)
            };
            if p.is_null() {
                return p;
            }
            // the payload stays where it is across the allocation (the caller holds `s`; objects never move)
            if ascii {
                let out = p.add(1).cast::<u8>();
                for (i, u) in it.take(n).enumerate() {
                    *out.add(i) = u as u8;
                }
            } else {
                let out = p.add(1).cast::<u16>();
                for (i, u) in it.take(n).enumerate() {
                    *out.add(i) = u;
                }
            }
            p
        }
    }
}
/// Upper / lower case. ASCII maps byte by byte (and a string already in that case is returned itself); other strings
/// map their units in place (a Utf8String through its cache). The result can be ASCII even for a non-ASCII input
/// (U+0131 upper is "I"), so it goes through `from_utf16`'s narrowing.
unsafe fn casing(heap: &mut Heap, s: StringPtr, upper: bool, birth: Birth) -> StringPtr {
    let decoded: Vec<u16>;
    let input: &[u16] = match flat_repr(heap, s) {
        Repr::Ascii(b) => {
            let changes = |c: &u8| {
                if upper {
                    c.is_ascii_lowercase()
                } else {
                    c.is_ascii_uppercase()
                }
            };
            let Some(first) = b.iter().position(changes) else {
                return s;
            };
            let map = |c: u8| {
                if upper {
                    c.to_ascii_uppercase()
                } else {
                    c.to_ascii_lowercase()
                }
            };
            if b.len() == 1 {
                return resident_of(&[map(b[0])]);
            }
            let p = new_ascii(heap, b.len() as u32, birth);
            if !p.is_null() {
                let out = slice::from_raw_parts_mut(p.add(1).cast::<u8>(), b.len());
                out[..first].copy_from_slice(&b[..first]);
                for (o, &c) in out[first..].iter_mut().zip(&b[first..]) {
                    *o = map(c);
                }
            }
            return p;
        }
        Repr::Wide(w) => w,
        Repr::Wtf8(b) => {
            decoded = wtf8_units(b).collect();
            &decoded
        }
    };
    let n = if upper {
        case::upper_len(input)
    } else {
        case::lower_len(input)
    };
    let mut out = vec![0; n];
    if upper {
        case::to_upper(input, &mut out);
    } else {
        case::to_lower(input, &mut out);
    }
    from_utf16(heap, &out, birth)
}
macro_rules! string_from_slice {
    ($abi:ident, fn $name:ident($op:ident, $unit:ty)) => {
        entry!(
            $abi,
            fn $name(
                h: *mut lith_abi::Heap,
                data: *const $unit,
                length: u32,
                birth: u32,
            ) -> ObjectPtr<StringHeader> {
                let Some(b) = Birth::from_raw(birth) else {
                    return ObjectPtr::null();
                };
                if data.is_null() && length != 0 {
                    return ObjectPtr::null();
                }
                let input = if length == 0 {
                    &[]
                } else {
                    slice::from_raw_parts(data, length as usize)
                };
                ObjectPtr::from_header($op(heap(h), input, b).cast())
            }
        );
    };
}
string_from_slice!(LithrtStringFromAsciiFn, fn lithrt_string_from_ascii(from_ascii, u8));
string_from_slice!(LithrtStringFromUtf8Fn, fn lithrt_string_from_utf8(from_utf8, u8));
string_from_slice!(LithrtStringFromUtf16Fn, fn lithrt_string_from_utf16(from_utf16, u16));
entry!(
    inline LithrtStringLengthFn,
    fn lithrt_string_length(_h: *mut lith_abi::Heap, s: ObjectPtr<StringHeader>) -> u32 {
        (*s.0.cast::<StringHeader>()).length
    }
);
entry!(
    inline LithrtStringCodeUnitFn,
    fn lithrt_string_code_unit(
        h: *mut lith_abi::Heap,
        s: ObjectPtr<StringHeader>,
        index: u32,
    ) -> u32 {
        code_unit(indexed(heap(h), s.0.cast(), index), index)
    }
);
entry!(
    inline LithrtStringEqualsFn,
    fn lithrt_string_equals(
        _h: *mut lith_abi::Heap,
        a: ObjectPtr<StringHeader>,
        b: ObjectPtr<StringHeader>,
    ) -> bool {
        equals(a.0.cast(), b.0.cast())
    }
);
entry!(
    inline LithrtStringCompareFn,
    fn lithrt_string_compare(
        _h: *mut lith_abi::Heap,
        a: ObjectPtr<StringHeader>,
        b: ObjectPtr<StringHeader>,
    ) -> i32 {
        compare(a.0.cast(), b.0.cast())
    }
);
entry!(
    inline LithrtStringConcatFn,
    fn lithrt_string_concat(
        h: *mut lith_abi::Heap,
        a: ObjectPtr<StringHeader>,
        b: ObjectPtr<StringHeader>,
        birth: u32,
    ) -> ObjectPtr<StringHeader> {
        let Some(p) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(concat(heap(h), a.0.cast(), b.0.cast(), p).cast())
    }
);
entry!(
    LithrtStringConcatNFn,
    fn lithrt_string_concat_n(
        h: *mut lith_abi::Heap,
        parts: *const ObjectPtr<StringHeader>,
        count: u32,
        birth: u32,
    ) -> ObjectPtr<StringHeader> {
        let Some(p) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        if parts.is_null() || count == 0 {
            return ObjectPtr::null();
        }
        // ObjectPtr<StringHeader> is a transparent pointer (the compiler stores the parts as i64 words on its stack)
        let parts = slice::from_raw_parts(parts.cast::<StringPtr>(), count as usize);
        ObjectPtr::from_header(concat_n(heap(h), parts, p).cast())
    }
);
entry!(
    inline LithrtStringSliceFn,
    fn lithrt_string_slice(
        h: *mut lith_abi::Heap,
        s: ObjectPtr<StringHeader>,
        start: u32,
        end: u32,
        birth: u32,
    ) -> ObjectPtr<StringHeader> {
        let Some(p) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(slice(heap(h), s.0.cast(), start, end, p).cast())
    }
);
entry!(
    LithrtStringIndexOfFn,
    fn lithrt_string_index_of(
        h: *mut lith_abi::Heap,
        s: ObjectPtr<StringHeader>,
        n: ObjectPtr<StringHeader>,
        start: u32,
    ) -> i32 {
        let (s, n): (StringPtr, StringPtr) = (s.0.cast(), n.0.cast());
        let len = (*s).length;
        let m = (*n).length;
        if m == 0 || m > len.saturating_sub(start) {
            return index_of(s, n, start);
        }
        // A bounded byte search can answer an early ASCII hit. Count UTF-16
        // units only up to that hit, never interpret a byte index as a JS index.
        if start == 0 && m <= 32 {
            if let (Repr::Wtf8(hay), Repr::Ascii(needle)) = (repr(s), repr(n)) {
                let prefix = &hay[..hay.len().min(512)];
                if let Some(i) = search::find(prefix, needle) {
                    return encoding::utf16_len(&prefix[..i]).unwrap() as i32;
                }
                if prefix.len() == hay.len() { return -1; }
            }
        }
        if h.is_null() {
            return index_of(s, n, start);
        }
        // a WTF-8 payload is searched through its UTF-16 cache (a scanner's repeated searches decode once)
        let heap = heap(h);
        index_of(flat_or_self(heap, s), flat_or_self(heap, n), start)
    }
);
entry!(
    inline LithrtStringIsAsciiFn,
    fn lithrt_string_is_ascii(_h: *mut lith_abi::Heap, s: ObjectPtr<StringHeader>) -> bool {
        let s: StringPtr = s.0.cast();
        // O(1) by the representation invariant (module comment): only an AsciiString is all ASCII
        let ascii = (*s).header.type_id() == TYPE_ASCII_STRING;
        debug_assert_eq!(ascii, units(s).all(|x| x < 0x80));
        ascii
    }
);
// The string as UTF-8 with each lone surrogate as U+FFFD (TextEncoder's bytes, so `lithrt_string_utf8_length` is the
// size): always well-formed UTF-8, what Rust's `String::from_utf16_lossy` makes of the units (lith-core reads string
// arguments with it). Writes only when `capacity` holds the whole result; returns the byte length either way.
entry!(
    LithrtStringToUtf8Fn,
    fn lithrt_string_to_utf8(
        _h: *mut lith_abi::Heap,
        s: ObjectPtr<StringHeader>,
        out: *mut u8,
        capacity: usize,
    ) -> usize {
        let s: StringPtr = s.0.cast();
        // Three bytes per UTF-16 code unit covers even unpaired surrogates.
        // Smaller buffers retain the ABI's all-or-nothing write contract.
        let width = if (*s).header.type_id() == TYPE_ASCII_STRING { 1 } else { 3 };
        let limit = (*s).length as usize * width;
        let n = if capacity >= limit && !out.is_null() {
            limit
        } else {
            let required = super::text_codec::utf8_length(s);
            if capacity < required || out.is_null() { return required; }
            required
        };
        if n == 0 { return 0; }
        super::text_codec::encode_utf8(s, slice::from_raw_parts_mut(out, n))
    }
);
entry!(
    LithrtStringToUpperFn,
    fn lithrt_string_to_upper(
        h: *mut lith_abi::Heap,
        s: ObjectPtr<StringHeader>,
        birth: u32,
    ) -> ObjectPtr<StringHeader> {
        let Some(p) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(casing(heap(h), s.0.cast(), true, p).cast())
    }
);
entry!(
    LithrtStringToLowerFn,
    fn lithrt_string_to_lower(
        h: *mut lith_abi::Heap,
        s: ObjectPtr<StringHeader>,
        birth: u32,
    ) -> ObjectPtr<StringHeader> {
        let Some(p) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(casing(heap(h), s.0.cast(), false, p).cast())
    }
);
entry!(
    inline LithrtStringCopyUnitsFn,
    fn lithrt_string_copy_units(
        h: *mut lith_abi::Heap,
        s: ObjectPtr<StringHeader>,
        start: u32,
        count: u32,
        dest: *mut u16,
        capacity: u32,
    ) -> Status {
        if !range_ok((*s.0.cast::<StringHeader>()).length, start, count, capacity, dest.is_null()) {
            return STATUS_INVALID_ARGUMENT;
        }
        if count == 0 {
            return STATUS_OK;
        }
        let (start, count) = (start as usize, count as usize);
        // Flat UTF-16 and ASCII payloads are indexed by code unit: block copy / widen
        // instead of the per-unit iterator (native `&[u16]` arguments).
        match source_repr(h, s.0.cast(), start) {
            Repr::Wide(w) => ptr::copy_nonoverlapping(w.as_ptr().add(start), dest, count),
            Repr::Ascii(b) => widen(&b[start..start + count], slice::from_raw_parts_mut(dest, count)),
            Repr::Wtf8(b) => {
                for (i, x) in wtf8_units_from(b, start).take(count).enumerate() {
                    dest.add(i).write(x);
                }
            }
        }
        STATUS_OK
    }
);
entry!(
    LithrtStringAllocAsciiFn,
    fn lithrt_string_alloc_ascii(h: *mut lith_abi::Heap, length: u32, birth: u32) -> ObjectPtr<StringHeader> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(new_ascii(heap(h), length, b).cast())
    }
);
entry!(
    LithrtStringAllocUnitsFn,
    fn lithrt_string_alloc_units(h: *mut lith_abi::Heap, length: u32, birth: u32) -> ObjectPtr<StringHeader> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        ObjectPtr::from_header(new_wide(heap(h), length, b).cast())
    }
);
entry!(
    inline LithrtStringCopyAsciiFn,
    fn lithrt_string_copy_ascii(
        h: *mut lith_abi::Heap,
        s: ObjectPtr<StringHeader>,
        start: u32,
        count: u32,
        dest: *mut u8,
        capacity: u32,
    ) -> Status {
        if !range_ok((*s.0.cast::<StringHeader>()).length, start, count, capacity, dest.is_null()) {
            return STATUS_INVALID_ARGUMENT;
        }
        // Checked before anything is written: a non-ASCII range leaves `dest` as it was (std's `str.tryCopyAscii`
        // falls back to code units on that status).
        let (start, count) = (start as usize, count as usize);
        match source_repr(h, s.0.cast(), start) {
            Repr::Ascii(b) => {
                ptr::copy_nonoverlapping(b.as_ptr().add(start), dest, count);
            }
            Repr::Wide(w) => {
                let w = &w[start..start + count];
                if !ascii16(w) {
                    return STATUS_INVALID_ARGUMENT;
                }
                for (i, &x) in w.iter().enumerate() {
                    dest.add(i).write(x as u8);
                }
            }
            Repr::Wtf8(b) => {
                let it = wtf8_units_from(b, start).take(count);
                if it.clone().any(|x| x >= 0x80) {
                    return STATUS_INVALID_ARGUMENT;
                }
                for (i, x) in it.enumerate() {
                    dest.add(i).write(x as u8);
                }
            }
        }
        STATUS_OK
    }
);
/// The payload a range copy from unit `start` reads: a Utf8String read past INDEXED_FLAT_FROM through its UTF-16 cache
/// (built here when there is a heap; a builder copying runs of a long text would seek from the start each time).
#[inline]
unsafe fn source_repr<'a>(h: *mut lith_abi::Heap, s: StringPtr, start: usize) -> Repr<'a> {
    if !h.is_null() && start >= INDEXED_FLAT_FROM as usize {
        return flat_repr(heap(h), s);
    }
    repr(s)
}
entry!(
    LithrtStringFromCodesFn,
    fn lithrt_string_from_codes(
        h: *mut lith_abi::Heap,
        codes: ObjectPtr<ObjectHeader>,
        start: u32,
        end: u32,
        birth: u32,
    ) -> ObjectPtr<StringHeader> {
        let Some(b) = Birth::from_raw(birth) else {
            return ObjectPtr::null();
        };
        if !super::array::is_kind((*codes.0).type_id())
            || start > end
            || end > (*codes.0.cast::<ArrayObject<Value>>()).length
        {
            return ObjectPtr::null();
        }
        let unit = |i: u32| -> Option<u16> {
            let v = super::array::get_boxed(codes.0, i).unwrap();
            let n = if v.is_number() {
                v.as_number()
            } else if matches!(v, VAL_TRUE) {
                1.0
            } else if matches!(v, VAL_FALSE | VAL_NULL | VAL_UNDEFINED) {
                0.0
            } else {
                return None;
            };
            // Conversion truncates toward zero. Outside i32 the saturating
            // Rust cast would lose low bits, so retain the modulo path there.
            Some(if n >= i32::MIN as f64 && n <= i32::MAX as f64 {
                n as i32 as u16
            } else if n.is_finite() {
                let x = libm::trunc(n) % 65536.0;
                if x < 0.0 {
                    (x + 65536.0) as u16
                } else {
                    x as u16
                }
            } else {
                0
            })
        };
        // The units are read before the allocation (a collection point: nothing may be read from `codes` after it);
        // short runs (fromCharCode's arguments) stay on the stack, longer ones take one vector.
        let n = (end - start) as usize;
        if n == 1 {
            let Some(u) = unit(start) else {
                return ObjectPtr::null();
            };
            return ObjectPtr::from_header(from_utf16(heap(h), &[u], b).cast());
        }
        let mut small = [0u16; 64];
        let mut large: Vec<u16> = Vec::new();
        let data: &mut [u16] = if n <= small.len() {
            &mut small[..n]
        } else {
            large.resize(n, 0);
            &mut large
        };
        for (k, i) in (start..end).enumerate() {
            let Some(u) = unit(i) else {
                return ObjectPtr::null();
            };
            data[k] = u;
        }
        let p = from_utf16(heap(h), data, b);
        ObjectPtr::from_header(p.cast())
    }
);
mod search;
pub use search::{index_of, scan};
use search::{find_one, Unit};
#[cfg(test)]
mod tests;
