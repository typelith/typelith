//! Whole-page adoption, with no allocation point/collection during attachment.
//!
//! Same-program (and builtin-only) payloads attach their detached pages directly in O(pages).
//! Heterogeneous-program payloads (e.g. compiler ↔ MacroWorker isolates running
//! different `ProgramVtable`s) iteratively transcode built-ins, `STD_BRAND_*` std classes
//! (`SharedArrayBuffer`, `TypedArray`, `ArrayBuffer`, `DataView`, `Map`, `Set`, `Date`, `RegExp`),
//! and anonymous object literals (`TYPE_FLAG_ANONYMOUS` → `TYPE_RECORD`) into the target program's
//! `TypeId` space while sharing `BytesSource::Shared` (`Arc<SharedBlock>`) zero-copy.
use crate::{
    detached::{clone::{copy_bytes, transfer_bytes}, Detached, Error, Scope},
    gc::count::{self, Birth},
    heap::Heap,
    isolate::Isolate,
    object::{ext, slot, string, table},
    text::regex,
};
use core::{mem, ptr};
use std::{collections::BTreeMap, vec::Vec};
use lith_abi::*;

/// Attach pages already validated for `heap.program()` (or builtin-only) directly into `heap`.
unsafe fn attach(heap: &mut Heap, mut detached: Detached) -> Result<Value, Error> {
    // Admission is complete. Register the still-owned pages before splicing
    // their lists into the heap; neither accounting operation can collect.
    let pages = detached.pages.take().unwrap();
    for object in pages.objects() {
        if (*object).type_id() != TYPE_ARRAY_STORAGE {
            ext::note_adopted(heap, object);
            heap.account_object(object, true);
            count::zct_enter(heap, object);
        }
    }
    heap.allocator.attach(pages);
    // The root is a candidate even when cycles give it an internal count.
    // Existing ZCT entries may also become nonzero after retain; G checks counts.
    if detached.root.is_heap_ref() {
        let root = detached.root.0 as *mut ObjectHeader;
        if (*root).type_and_flags & (HF_STATIC | HF_IN_ZCT) == 0 {
            heap.gc.zct.push(root);
            (*root).type_and_flags |= HF_IN_ZCT;
        }
    }
    Ok(detached.root)
}

/// Branded std classes that may cross heterogeneous `ProgramInfo` boundaries by `(brand, name)`.
fn cloneable_brand(brand: u32) -> bool {
    matches!(
        brand,
        STD_BRAND_TYPED_ARRAY
            | STD_BRAND_DATE
            | STD_BRAND_REGEXP
            | STD_BRAND_ARRAY_BUFFER
            | STD_BRAND_MAP
            | STD_BRAND_SET
            | STD_BRAND_SHARED_ARRAY_BUFFER
            | STD_BRAND_DATA_VIEW
            | STD_BRAND_STD_STATE
    )
}

unsafe fn find_dst_branded(
    dst_program: *const ProgramInfo,
    brand: u32,
    src_ty: &TypeInfo,
) -> Option<(TypeId, *const TypeInfo)> {
    if dst_program.is_null() || src_ty.name.0.is_null() {
        return None;
    }
    let info = &*dst_program;
    if info.types.is_null() {
        return None;
    }
    for id in TYPE_FIRST_GENERATED.0..info.type_count {
        let ty = &*info.types.add(id as usize);
        if ty.kind != ObjectKind::Object || (ty.flags & TYPE_FLAG_ANONYMOUS) != 0 {
            continue;
        }
        let dst_brand = crate::object::std_brand(ty);
        if dst_brand == brand
            && ty.slot_count == src_ty.slot_count
            && !ty.name.0.is_null()
            && string::equals(ty.name.0.cast(), src_ty.name.0.cast())
        {
            return Some((TypeId(id), ty as *const TypeInfo));
        }
    }
    None
}

enum Pending {
    CapturedValue {
        src: *mut CapturedValueObject,
        dst: *mut CapturedValueObject,
    },
    Array {
        src: *mut ArrayObject<Value>,
        dst: *mut ArrayObject<Value>,
    },
    Table {
        src: *mut TableObject,
        dst: *mut TableObject,
    },
    Slots {
        src: *mut ObjectHeader,
        dst: *mut ObjectHeader,
        src_ty: *const TypeInfo,
        dst_ty: *const TypeInfo,
    },
    AnonToRecord {
        src: *mut ObjectHeader,
        dst: *mut TableObject,
        src_ty: *const TypeInfo,
    },
}

struct Transcoder {
    src_program: *const ProgramInfo,
    dst_program: *const ProgramInfo,
    scope: Scope,
    memo: BTreeMap<usize, Value>,
    // Both programs are fixed for this transaction. Only cache validated
    // mappings for concrete source types actually reached by the graph.
    brands: BTreeMap<u32, (TypeId, *const TypeInfo)>,
    pending: Vec<Pending>,
}

impl Transcoder {
    unsafe fn value(&mut self, value: Value) -> Result<Value, Error> {
        if !value.is_heap_ref() {
            return Ok(value);
        }
        let src = value.0 as *mut ObjectHeader;
        if let Some(&mapped) = self.memo.get(&(src as usize)) {
            return Ok(mapped);
        }
        let id = (*src).type_id();
        let target: *mut ObjectHeader = match id {
            TYPE_ASCII_STRING => {
                let s = &*src.cast::<AsciiString<[u8; 0]>>();
                let size = mem::size_of::<AsciiString<[u8; 0]>>() + s.prefix.length as usize;
                let alloc = size.next_multiple_of(mem::align_of::<Utf8String<[u8; 0]>>());
                if (*src).type_and_flags & HF_SHARED_ASCII == 0 {
                    self.copy_leaf(src, id, size, alloc)?
                } else {
                    let dst = self.copy_leaf(src, id, mem::size_of::<StringHeader>(), alloc)?;
                    let string::Repr::Ascii(bytes) = string::repr(src.cast()) else { unreachable!() };
                    ptr::copy_nonoverlapping(bytes.as_ptr(), dst.cast::<StringHeader>().add(1).cast(), bytes.len());
                    dst
                }
            }
            TYPE_UTF16_STRING => {
                let s = &*src.cast::<Utf16String<[u16; 0]>>();
                let size = mem::size_of::<Utf16String<[u16; 0]>>() + s.prefix.length as usize * 2;
                let alloc = size.next_multiple_of(mem::align_of::<Utf8String<[u8; 0]>>());
                self.copy_leaf(src, id, size, alloc)?
            }
            TYPE_UTF8_STRING => {
                let s = &*src.cast::<Utf8String<[u8; 0]>>();
                let size = mem::size_of::<Utf8String<[u8; 0]>>() + s.byte_length as usize;
                let alloc = size.next_multiple_of(mem::align_of::<Utf8String<[u8; 0]>>());
                let dst = self.copy_leaf(src, id, size, alloc)?;
                // Drop any cached utf16 pointer into the source heap/static image; re-materialized on demand.
                (*dst.cast::<Utf8String<[u8; 0]>>()).utf16 = ObjectPtr::null();
                dst
            }
            TYPE_BIGINT => {
                let b = &*src.cast::<BigIntObject<[u64; 0]>>();
                let size = mem::size_of::<BigIntObject<[u64; 0]>>() + b.length as usize * 8;
                self.copy_leaf(src, id, size, size)?
            }
            TYPE_BOXED_I32 => {
                let size = mem::size_of::<ObjectHeader>() + mem::size_of::<i32>();
                self.copy_leaf(src, id, size, size)?
            }
            TYPE_CAPTURED_SCALAR => {
                // Header 14 also backs TYPE_BOXED_I64, whose payload is always 8 bytes on 32-bit and 64-bit targets.
                let size = mem::size_of::<ObjectHeader>() + mem::size_of::<u64>();
                self.copy_leaf(src, id, size, size)?
            }
            TYPE_CAPTURED_VALUE => {
                let dst = self
                    .scope
                    .heap
                    .allocate(id, mem::size_of::<CapturedValueObject>(), Birth::NoZct);
                if dst.is_null() {
                    return Err(Error::OutOfMemory);
                }
                (*dst.cast::<CapturedValueObject>()).value = VAL_NULL;
                self.pending.push(Pending::CapturedValue {
                    src: src.cast(),
                    dst: dst.cast(),
                });
                dst
            }
            TYPE_NUMBER_ARRAY | TYPE_VALUE_ARRAY => {
                let from = &*src.cast::<ArrayObject<Value>>();
                let dst = count::allocate_array_prefix(
                    &mut self.scope.heap, id, from.length, from.length.min(from.capacity), Birth::NoZct,
                );
                if dst.is_null() {
                    return Err(Error::OutOfMemory);
                }
                let to = dst.cast::<ArrayObject<Value>>();
                if id == TYPE_NUMBER_ARRAY {
                    ptr::copy_nonoverlapping(from.data, (*to).data, from.length as usize);
                }
                if id == TYPE_VALUE_ARRAY || from.ext != VAL_NULL {
                    self.pending.push(Pending::Array { src: src.cast(), dst: to });
                }
                dst
            }
            TYPE_BYTES => {
                // Foreign adoption consumes the detached graph even on failure.
                let bytes = src.cast::<BytesObject>();
                let movable = (*src).type_and_flags & HF_STATIC == 0
                    && matches!((*bytes).source, BytesSource::External(_) | BytesSource::Owned { .. });
                let dst = copy_bytes(&mut self.scope.heap, bytes, movable)?;
                if movable {
                    transfer_bytes(&mut *bytes, &mut *dst.cast());
                }
                dst
            }
            TYPE_MAP | TYPE_SET | TYPE_RECORD => {
                let dst = table::new(&mut self.scope.heap, id, Birth::NoZct);
                if dst.is_null() {
                    return Err(Error::OutOfMemory);
                }
                self.pending.push(Pending::Table {
                    src: src.cast(),
                    dst,
                });
                dst.cast()
            }
            TYPE_OPAQUE if regex::is_handle(src) => {
                let dst = regex::share(&mut self.scope.heap, src);
                if dst.is_null() {
                    return Err(Error::OutOfMemory);
                }
                dst
            }
            _ if id.0 >= TYPE_FIRST_GENERATED.0 => {
                if self.src_program.is_null() || id.0 >= (*self.src_program).type_count {
                    return Err(Error::InvalidArgument);
                }
                let src_ty = &*(*self.src_program).types.add(id.0 as usize);
                if src_ty.kind != ObjectKind::Object {
                    return Err(Error::DataClone);
                }
                let brand = crate::object::std_brand(src_ty);
                if brand != 0 {
                    if !cloneable_brand(brand) {
                        return Err(Error::InvalidArgument);
                    }
                    let (dst_tid, dst_ty) = match self.brands.entry(id.0) {
                        std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
                        std::collections::btree_map::Entry::Vacant(entry) => {
                            let pair = find_dst_branded(self.dst_program, brand, src_ty)
                                .ok_or(Error::InvalidArgument)?;
                            *entry.insert(pair)
                        }
                    };
                    let dst = slot::new(&mut self.scope.heap, dst_tid, Birth::NoZct);
                    if dst.is_null() {
                        return Err(Error::OutOfMemory);
                    }
                    self.pending.push(Pending::Slots {
                        src,
                        dst,
                        src_ty: src_ty as *const TypeInfo,
                        dst_ty,
                    });
                    dst
                } else if (src_ty.flags & TYPE_FLAG_ANONYMOUS) != 0 {
                    // Anonymous object literal shape: cross-program structured clone produces a plain TYPE_RECORD.
                    let dst = table::new(&mut self.scope.heap, TYPE_RECORD, Birth::NoZct);
                    if dst.is_null() {
                        return Err(Error::OutOfMemory);
                    }
                    self.pending.push(Pending::AnonToRecord {
                        src,
                        dst,
                        src_ty: src_ty as *const TypeInfo,
                    });
                    dst.cast()
                } else {
                    return Err(Error::InvalidArgument);
                }
            }
            _ => return Err(Error::DataClone),
        };
        let mapped = Value(target as u64);
        self.memo.insert(src as usize, mapped);
        Ok(mapped)
    }

    unsafe fn copy_leaf(
        &mut self,
        src: *mut ObjectHeader,
        id: TypeId,
        copy_size: usize,
        alloc_size: usize,
    ) -> Result<*mut ObjectHeader, Error> {
        let dst = self.scope.heap.allocate(id, alloc_size, Birth::NoZct);
        if dst.is_null() {
            return Err(Error::OutOfMemory);
        }
        let alloc_flags = (*dst).type_and_flags & HF_LARGE_BLOCK;
        ptr::copy_nonoverlapping(src.cast::<u8>(), dst.cast::<u8>(), copy_size);
        // Never carry HF_STATIC across programs: the copy is owned by the destination heap.
        (*dst).type_and_flags = id.0 | alloc_flags;
        (*dst).ref_count = 0;
        Ok(dst)
    }

    unsafe fn drain(&mut self) -> Result<(), Error> {
        while let Some(item) = self.pending.pop() {
            match item {
                Pending::CapturedValue { src, dst } => {
                    let v = self.value((*src).value)?;
                    (*dst).value = v;
                    count::retain(v);
                }
                Pending::Array { src, dst } => {
                    if (*src).ext != VAL_NULL {
                        let ext = self.value((*src).ext)?;
                        (*dst).ext = ext;
                        count::retain(ext);
                    }
                    if (*src).header.type_id() == TYPE_NUMBER_ARRAY {
                        continue;
                    }
                    for i in 0..(*src).length.min((*src).capacity) as usize {
                        let v = self.value(*(*src).data.add(i))?;
                        (*dst).data.add(i).write(v);
                        count::retain(v);
                    }
                }
                Pending::Table { src, dst } => {
                    for i in 0..(*src).length {
                        if !table::live(src, i) {
                            continue;
                        }
                        let e = *(*src).entries.add(i as usize);
                        let k = self.value(e.key)?;
                        let v = self.value(e.value)?;
                        if table::set(&mut self.scope.heap, dst, k, v) != STATUS_OK {
                            return Err(Error::OutOfMemory);
                        }
                    }
                }
                Pending::Slots {
                    src,
                    dst,
                    src_ty,
                    dst_ty,
                } => {
                    let st = &*src_ty;
                    let dt = &*dst_ty;
                    if st.slot_count == 0 || st.slot_kinds.is_null() || dt.slot_kinds.is_null() {
                        return Err(Error::InvalidArgument);
                    }
                    // only the extension table has a stable index. Narrow storage moves
                    // scalar fields behind references, independently in each program.
                    let mut copy = |from, to| {
                        let v = self.value(ext::read(st, src, from))?;
                        if !ext::write(&mut self.scope.heap, dt, dst, to, v) {
                            return Err(Error::InvalidArgument);
                        }
                        Ok(())
                    };
                    copy(OBJECT_EXT_SLOT, OBJECT_EXT_SLOT)?;
                    let mut copied = 1;
                    for m in ext::rows(st).iter().filter(|m| ext::is_slot(st, m)) {
                        if m.name.0.is_null() {
                            return Err(Error::InvalidArgument);
                        }
                        let target = ext::rows(dt).iter().find(|d| {
                            ext::is_slot(dt, d) && !d.name.0.is_null()
                                && string::equals(m.name.0.cast(), d.name.0.cast())
                        }).ok_or(Error::InvalidArgument)?;
                        copy(m.slot, target.slot)?;
                        copied += 1;
                    }
                    if copied != st.slot_count {
                        return Err(Error::InvalidArgument);
                    }
                }
                Pending::AnonToRecord { src, dst, src_ty } => {
                    let st = &*src_ty;
                    if st.slot_count != 0 && st.slot_kinds.is_null() {
                        return Err(Error::InvalidArgument);
                    }
                    let mut dynamic = Vec::new();
                    if st.slot_count > OBJECT_EXT_SLOT
                        && !st.slot_kinds.is_null()
                        && *st.slot_kinds.add(OBJECT_EXT_SLOT as usize) == SlotKind::Value
                    {
                        let ext_val = (*src.add(1).cast::<Slot>().add(OBJECT_EXT_SLOT as usize)).value;
                        if ext_val.is_heap_ref() && (*(ext_val.0 as *const ObjectHeader)).type_id() == TYPE_RECORD {
                            let ext_tbl = ext_val.0 as *mut TableObject;
                            for i in 0..(*ext_tbl).length {
                                if !table::live(ext_tbl, i) {
                                    continue;
                                }
                                let pos = *(*ext_tbl).positions.add(i as usize);
                                let e = *(*ext_tbl).entries.add(i as usize);
                                dynamic.push((pos, e.key, e.value));
                            }
                            if !dynamic.is_sorted_by_key(|&(pos, _, _)| pos) {
                                dynamic.sort_by_key(|&(pos, _, _)| pos);
                            }
                        }
                    }
                    let mut dyn_idx = 0;
                    let mut before = 0u64;
                    for m in ext::rows(st) {
                        if m.flags & (MEMBER_METHOD | MEMBER_GETTER | MEMBER_SETTER | MEMBER_HIDDEN | MEMBER_NON_ENUMERABLE) != 0
                            || m.getter.is_some()
                            || m.name.0.is_null()
                            || m.slot == OBJECT_EXT_SLOT
                            || m.slot >= st.slot_count
                        {
                            continue;
                        }
                        while dyn_idx < dynamic.len() && (dynamic[dyn_idx].0 >> 32) <= before {
                            let (_, dk, dv) = dynamic[dyn_idx];
                            dyn_idx += 1;
                            let k = self.value(dk)?;
                            let v = self.value(dv)?;
                            if table::set(&mut self.scope.heap, dst, k, v) != STATUS_OK {
                                return Err(Error::OutOfMemory);
                            }
                        }
                        let v = ext::read(st, src, m.slot);
                        if v != VAL_HOLE {
                            let k = self.value(m.name.value())?;
                            let v = self.value(v)?;
                            if table::set(&mut self.scope.heap, dst, k, v) != STATUS_OK {
                                return Err(Error::OutOfMemory);
                            }
                        }
                        if ext::rank(m.name.value()) == u64::MAX {
                            before += 1;
                        }
                    }
                    while dyn_idx < dynamic.len() {
                        let (_, dk, dv) = dynamic[dyn_idx];
                        dyn_idx += 1;
                        let k = self.value(dk)?;
                        let v = self.value(dv)?;
                        if table::set(&mut self.scope.heap, dst, k, v) != STATUS_OK {
                            return Err(Error::OutOfMemory);
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

unsafe fn adopt_foreign(heap: &mut Heap, detached: Detached) -> Result<Value, Error> {
    let mut transcoder = Transcoder {
        src_program: detached.program.info(),
        dst_program: heap.program(),
        scope: Scope::with_handle(super::trace::CompiledTrace::new(heap)),
        memo: BTreeMap::new(),
        brands: BTreeMap::new(),
        pending: Vec::new(),
    };
    let root = transcoder.value(detached.root)?;
    transcoder.drain()?;
    let remapped = transcoder.scope.detach(root)?;
    drop(detached);
    attach(heap, remapped)
}

/// # Safety
/// Destination belongs to the current thread; metadata must match or be transcodable across programs.
/// The returned value is an uncounted stack root, exactly like an ordinary allocation result.
pub unsafe fn adopt(heap: &mut Heap, detached: Detached) -> Result<Value, Error> {
    if !heap.collects() {
        return Err(Error::InvalidArgument);
    }
    if detached.program.is_null() || detached.program.is_layout_prefix_of(&super::trace::CompiledTrace::new(heap)) {
        attach(heap, detached)
    } else {
        adopt_foreign(heap, detached)
    }
}

/// Use the standard Error factory when available. Static fallback messages
/// keep the pending exception meaningful even if allocation fails again.
#[cold]
pub(crate) unsafe fn raise_adoption_error(iso: *mut lith_abi::Isolate, error: Error) {
    use crate::isolate::reflection::{lithrt_reflect_call, lithrt_reflect_global};
    macro_rules! literal {
        ($bytes:literal) => {{
            #[repr(align(8))]
            struct Literal(AsciiString<[u8; $bytes.len()]>);
            static TEXT: Literal = Literal(AsciiString {
                prefix: StringHeader {
                    header: ObjectHeader {
                        ref_count: IMMORTAL_COUNT,
                        type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC | HF_READ_ONLY,
                    },
                    length: $bytes.len() as u32,
                    hash: 0,
                },
                bytes: *$bytes,
            });
            ObjectPtr::<StringHeader>::from_header(ptr::addr_of!(TEXT.0.prefix.header).cast_mut())
        }};
    }
    let (name, fallback) = match error {
        Error::OutOfMemory => (literal!(b"RangeError"), literal!(b"RangeError: Detached allocation failed")),
        _ => (literal!(b"DataCloneError"), literal!(b"DataCloneError: Detached value adoption failed")),
    };
    let factory = lithrt_reflect_global(iso, literal!(b"Error"));
    let args = [literal!(b"Detached value adoption failed").value(), name.value(), VAL_UNDEFINED];
    let mut out = VAL_HOLE;
    let exception = if factory.is_heap_ref() && lithrt_reflect_call(
        iso, factory, literal!(b"@\x02fromNative"), args.as_ptr(), 3, &mut out,
    ) == STATUS_OK && out.is_heap_ref() { out } else { fallback.value() };
    (*iso.cast::<Isolate>()).set_exception(exception);
}

#[no_mangle]
pub unsafe extern "C" fn lithrt_detached_adopt(
    iso: *mut lith_abi::Isolate,
    handle: DetachedHandle,
) -> Value {
    let detached = (!handle.0.is_null()).then(|| Detached::from_handle(handle));
    let Some(state) = iso.cast::<Isolate>().as_mut() else { return VAL_NULL };
    match detached.ok_or(Error::InvalidArgument).and_then(|data| adopt(&mut state.heap, data)) {
        Ok(value) => value,
        Err(error) => {
            raise_adoption_error(iso, error);
            VAL_EXCEPTION
        }
    }
}
const _: LithrtDetachedAdoptFn = lithrt_detached_adopt;

#[test]
fn rejected_adoption_sets_a_pending_exception() {
    unsafe {
        let program = crate::test_support::Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let raw = (&raw mut *iso).cast();
        assert_eq!(lithrt_detached_adopt(raw, DetachedHandle(ptr::null_mut())), VAL_EXCEPTION);
        assert_ne!(iso.exception(), VAL_HOLE);
        let string::Repr::Ascii(message) = string::repr(iso.exception().as_ptr()) else { panic!("expected ASCII error") };
        assert!(message.starts_with(b"DataCloneError:"));
        raise_adoption_error(raw, Error::OutOfMemory);
        let string::Repr::Ascii(message) = string::repr(iso.exception().as_ptr()) else { panic!("expected ASCII error") };
        assert!(message.starts_with(b"RangeError:"));
    }
}
