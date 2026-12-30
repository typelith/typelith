//! Views own one flat ASCII string. Only the newest appendable prefix can
//! extend its owner's initialized range. Published bytes never change.
use super::*;

pub(crate) const MIN: usize = 1024;

#[repr(C)]
pub(crate) struct View {
    prefix: StringHeader,
    pub(crate) owner: Value,
    start: u32,
    appendable: u32,
}

pub(super) unsafe fn bytes<'a>(s: StringPtr) -> &'a [u8] {
    let len = (*s).length as usize;
    let base = if (*s).header.type_and_flags & HF_SHARED_ASCII == 0 {
        s.add(1).cast()
    } else {
        let v = &*s.cast::<View>();
        let owner = v.owner.0 as StringPtr;
        debug_assert!(v.start as usize + len <= (*owner).length as usize);
        owner.add(1).cast::<u8>().add(v.start as usize)
    };
    slice::from_raw_parts(base, len)
}

// Keep the flat owner itself live across allocation, even if the input view dies.
unsafe fn view(heap: &mut Heap, owner: Value, start: u32, n: u32, appendable: u32, birth: Birth) -> StringPtr {
    let p = heap.allocate(TYPE_ASCII_STRING, mem::size_of::<View>(), birth).cast::<View>();
    if !p.is_null() {
        count::retain(owner);
        (*p).owner = owner;
        (*p).start = start;
        (*p).appendable = appendable;
        (*p).prefix.length = n;
        (*p).prefix.header.type_and_flags |= HF_SHARED_ASCII;
    }
    p.cast()
}

pub(super) unsafe fn substring(heap: &mut Heap, s: StringPtr, start: usize, n: usize, birth: Birth) -> Option<StringPtr> {
    if n < MIN || !heap.collects() || (*s).header.type_and_flags & HF_STATIC != 0 {
        return None;
    }
    let (owner, offset) = if (*s).header.type_and_flags & HF_SHARED_ASCII != 0 {
        let v = &*s.cast::<View>();
        (v.owner, v.start)
    } else {
        (Value::from_ptr(s), 0)
    };
    Some(view(heap, owner, offset + start as u32, n as u32, 0, birth))
}

#[inline]
unsafe fn copy(parts: &[StringPtr], mut out: *mut u8) {
    for &part in parts {
        let src = bytes(part);
        copy_part(src.as_ptr(), out, src.len());
        out = out.add(src.len());
    }
}

#[inline]
pub(super) unsafe fn join(heap: &mut Heap, parts: &[StringPtr], n: u32, birth: Birth) -> StringPtr {
    let first = parts[0];
    let len = (*first).length;
    if n as usize > MAX_LENGTH {
        return ptr::null_mut();
    }
    if (len as usize) < MIN || len < n / 2 || !heap.collects() {
        let p = copy_payload(heap, TYPE_ASCII_STRING, n as usize, n as usize, birth);
        if !p.is_null() {
            copy(parts, p.add(1).cast());
        }
        return p;
    }
    if (*first).header.type_and_flags & HF_SHARED_ASCII != 0 {
        let v = &*first.cast::<View>();
        let owner = v.owner.0 as StringPtr;
        if v.appendable != 0 && v.start + len == (*owner).length && n <= v.appendable - v.start {
            // Aliasing inputs end at or before the old watermark.
            copy(&parts[1..], owner.add(1).cast::<u8>().add((*owner).length as usize));
            (*owner).length = v.start + n;
            return view(heap, v.owner, v.start, n, v.appendable, birth);
        }
    }
    let cap = n.next_power_of_two().min(MAX_LENGTH as u32);
    let owner = new_ascii(heap, cap, Birth::NoZct);
    if owner.is_null() {
        return owner;
    }
    copy(parts, owner.add(1).cast());
    (*owner).length = n;
    // Hold the initial count until the view takes over, including the failure path.
    let value = Value::from_ptr(owner);
    count::retain(value);
    let result = view(heap, value, 0, n, cap, birth);
    count::release(heap, value);
    result
}

#[cfg(target_pointer_width = "64")]
#[test]
fn no_ascii_string_is_longer_than_the_limit() {
    // The longest one reaches the allocator, which fails before the copy, so only the headers of the inputs are needed.
    let header = |length| StringHeader {
        header: ObjectHeader { ref_count: IMMORTAL_COUNT, type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC },
        length,
        hash: 0,
    };
    unsafe {
        let mut heap = Heap::new(crate::heap::Mode::Isolate, ptr::null());
        let attempt = heap.allocator.allocation_requests + 1;
        heap.allocator.fail_at = Some(attempt);
        let rest = MAX_LENGTH as u32 - (1 << 28);
        assert!(concat(&mut heap, &mut header(1 << 28), &mut header(rest), Birth::Normal).is_null());
        assert_eq!(heap.allocator.allocation_requests, attempt);
        assert!(concat(&mut heap, &mut header(1 << 28), &mut header(rest + 1), Birth::Normal).is_null());
        assert!(concat_n(&mut heap, &[&mut header(1 << 28), &mut header(rest), &mut header(1)], Birth::Normal).is_null());
        assert_eq!(heap.allocator.allocation_requests, attempt);
    }
}

#[test]
fn prefix_branch_and_slice_survive_owner_retirement() {
    use crate::gc::{collect::{collect_with_roots, Strength}, roots::Roots, trace::CompiledTrace};
    use crate::heap::Mode;
    unsafe {
        let mut heap = Heap::new(Mode::Isolate, ptr::null());
        let trace = CompiledTrace::EMPTY;
        let birth = Birth::NoZct;
        let s = from_ascii(&mut heap, &[b'x'; 4096], birth);
        let a = from_ascii(&mut heap, b"a", birth);
        let b = from_ascii(&mut heap, b"b", birth);
        count::retain(Value::from_ptr(s));
        let left = slice(&mut heap, s, 1000, 3000, birth);
        let right = slice(&mut heap, s, 1001, 3001, birth);
        assert_eq!(bytes(left).as_ptr().add(1), bytes(right).as_ptr());
        assert_eq!(bytes(s).as_ptr().add(1000), bytes(left).as_ptr());
        count::release(&mut heap, Value::from_ptr(s));
        assert_eq!((*s).header.ref_count, 2);
        let p = concat(&mut heap, left, a, birth);
        let nested = slice(&mut heap, p, 5, 2001, birth);
        assert_eq!(bytes(nested).as_ptr(), bytes(p).as_ptr().add(5));
        assert_eq!((*nested.cast::<View>()).appendable, 0);
        let snapshot = bytes(p);
        let h = hash(p);
        let q = concat_n(&mut heap, &[p, b, a], birth);
        let branch = concat(&mut heap, p, a, birth);
        assert_eq!(snapshot.as_ptr(), bytes(q).as_ptr());
        assert_ne!(snapshot.as_ptr(), bytes(branch).as_ptr());
        assert_eq!(hash(p), h);
        assert_eq!(&snapshot[1999..], b"xa");
        assert_eq!(code_unit(q, 2001), b'b' as u32);
        assert_eq!(index_of(q, b, 0), 2001);
        assert_eq!(&bytes(branch)[1999..], b"xaa");
        assert!(equals(left, right));
        collect_with_roots(&mut heap, &trace, Strength::Full, Roots::default());
        assert_eq!((heap.allocator.live_bytes, heap.gc.pressure()), (0, 0));
    }
}
