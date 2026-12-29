//! Native heap layout and the shared TS/Rust call boundary. User callbacks must
//! contain panics and may reenter; no borrowed Heap/Isolate survives the call.
use super::*;

entry!(
    LithrtNativeTypeFn,
    fn lithrt_native_type(h: *mut lith_abi::Heap, name: *const u8, length: u32) -> TypeId {
        if h.is_null() || (length != 0 && name.is_null()) {
            return TypeId(0);
        }
        let heap = heap(h);
        let program = heap.program();
        if program.is_null() {
            return TypeId(0);
        }
        let names = heap.native_names.get_or_insert_with(|| {
            let mut names = std::collections::HashMap::new();
            for id in TYPE_FIRST_GENERATED.0..(*program).type_count {
                let info = &*(*program).types.add(id as usize);
                let brand = crate::object::std_brand(info);
                let name = match info.kind {
                    ObjectKind::Native => info.native_name,
                    ObjectKind::Object if matches!(brand, STD_BRAND_ARRAY_BUFFER | STD_BRAND_SHARED_ARRAY_BUFFER | STD_BRAND_TYPED_ARRAY | STD_BRAND_STD_STATE) => info.name,
                    _ => continue,
                };
                if name.0.is_null() { continue; }
                let string = name.0.cast::<StringHeader>();
                let key: Option<Vec<u8>> = (0..(*string).length)
                    .map(|i| u8::try_from(super::string::code_unit(string, i)).ok())
                    .collect();
                let Some(mut key) = key else { continue };
                if info.kind == ObjectKind::Object {
                    // Validate all stores before lith-core can allocate a byte result.
                    use SlotKind as K;
                    if info.slot_kinds.is_null() { continue; }
                    let kinds = core::slice::from_raw_parts(info.slot_kinds, info.slot_count as usize);
                    let valid = match (brand, key.as_slice()) {
                        (STD_BRAND_ARRAY_BUFFER, b"ArrayBuffer")
                        | (STD_BRAND_SHARED_ARRAY_BUFFER, b"SharedArrayBuffer")
                        | (STD_BRAND_STD_STATE, b"BufferState") =>
                            kinds == [K::Value, K::Value],
                        (STD_BRAND_TYPED_ARRAY, b"Uint8Array") =>
                            kinds == [K::Value, K::Value, K::Value, K::Int32, K::Int32],
                        (STD_BRAND_STD_STATE, b"TypedArrayState") =>
                            kinds == [K::Value, K::Value, K::Value, K::Float64, K::Float64, K::Float64],
                        _ => false,
                    };
                    if !valid { continue; }
                    key.splice(..0, b"std:".iter().copied());
                }
                names.entry(key).or_insert(TypeId(id));
            }
            names
        });
        let key = if length == 0 { &[] } else { std::slice::from_raw_parts(name, length as usize) };
        names.get(key).copied().unwrap_or(TypeId(0))
    }
);
entry!(
    LithrtNativeNewFn,
    fn lithrt_native_new(
        h: *mut lith_abi::Heap,
        id: TypeId,
        vtable: *const NativeVTable,
    ) -> ObjectPtr<NativeObject> {
        if h.is_null() || vtable.is_null() {
            return ObjectPtr::null();
        }
        let v = &*vtable;
        if v.align == 0
            || !v.align.is_power_of_two()
            || v.align > 16
            || v.data_offset < mem::size_of::<NativeObject>()
            || v.size < v.data_offset
            || !(id == TYPE_OPAQUE
                || type_info(heap(h).program(), id).is_some_and(|t| t.kind == ObjectKind::Native))
        {
            return ObjectPtr::null();
        }
        let p = heap(h)
            .allocate(id, v.size, Birth::Normal)
            .cast::<NativeObject>();
        if !p.is_null() {
            ptr::addr_of_mut!((*p).vtable).write(vtable);
        }
        ObjectPtr::from_header(p.cast())
    }
);
// The vtable of a native object (an ObjectKind::Native row or TYPE_OPAQUE), else null: lith-core proves a value is
// its Rust type T by comparing it with T's own vtable (one call, no lookup by name).
entry!(
    inline LithrtNativeVtableFn,
    fn lithrt_native_vtable(h: *mut lith_abi::Heap, value: Value) -> *const NativeVTable {
        if h.is_null() || !value.is_heap_ref() {
            return ptr::null();
        }
        let id = (*value.as_ptr::<ObjectHeader>()).type_id();
        if id == TYPE_OPAQUE || type_info(heap(h).program(), id).is_some_and(|t| t.kind == ObjectKind::Native) {
            (*value.as_ptr::<NativeObject>()).vtable
        } else {
            ptr::null()
        }
    }
);
/// A Rust function closure: `{ header (TYPE_NATIVE_FUNCTION), code: lithrt_native_closure_entry, ext, slots: [native] }`.
pub type NativeClosure = ClosureObject<[Slot; 1]>;
/// The `NativeObject` a Rust function closure wraps (an owning edge).
#[inline(always)]
/// The Rust type name of an opaque handle as a new string on `heap` (the caller's isolate heap, passed in: `object/`
/// never reads the thread-local isolate); null when `value` is not an opaque handle or the string cannot be made.
pub unsafe fn opaque_type_name(heap: &mut Heap, value: Value) -> ObjectPtr<StringHeader> {
    if !value.is_heap_ref() || (*value.as_ptr::<ObjectHeader>()).type_id() != TYPE_OPAQUE {
        return ObjectPtr::null();
    }
    let table = &*(*value.as_ptr::<NativeObject>()).vtable;
    super::string::lithrt_string_from_utf8((heap as *mut Heap).cast(), table.type_name, table.type_name_length as u32, BIRTH_REGISTER_ZCT)
}
pub unsafe fn native_of(closure: *mut ObjectHeader) -> *mut NativeObject {
    (*closure.cast::<NativeClosure>()).slots[0].value.as_ptr::<NativeObject>()
}
entry!(
    LithrtNativeFunctionNewFn,
    fn lithrt_native_function_new(
        h: *mut lith_abi::Heap,
        native: ObjectPtr<NativeObject>,
    ) -> ObjectPtr<ClosureObject> {
        if h.is_null()
            || native.0.is_null()
            || (*(*native.0.cast::<NativeObject>()).vtable).call.is_none()
        {
            return ObjectPtr::null();
        }
        // Root the backing object across the allocation point.
        count::retain(native.value());
        let p = heap(h).allocate(
            TYPE_NATIVE_FUNCTION,
            mem::size_of::<NativeClosure>(),
            Birth::Normal,
        );
        if p.is_null() {
            count::release(heap(h), native.value());
            return ObjectPtr::null();
        }
        let closure = p.cast::<NativeClosure>();
        ptr::addr_of_mut!((*closure).code).write(lithrt_native_closure_entry);
        ptr::addr_of_mut!((*closure).ext).write(VAL_NULL);
        ptr::addr_of_mut!((*closure).slots).write([Slot {
            value: native.value(),
        }]);
        ObjectPtr::from_header(p)
    }
);
entry!(
    LithrtNativeClosureEntryFn,
    fn lithrt_native_closure_entry(
        iso: *mut lith_abi::Isolate,
        closure: ObjectPtr<ClosureObject>,
        // A Rust function has no `this` (NativeCallFn takes none): like a compiled closure without a `this`
        // parameter, the trampoline ignores the receiver.
        _this_val: Value,
        args: *const Value,
        argc: u32,
    ) -> Value {
        let object = native_of(closure.0);
        let call = if object.is_null() {
            None
        } else {
            (*(*object).vtable).call
        };
        let mut out = VAL_UNDEFINED;
        let status = match call {
            Some(call) => call(iso, object, args, argc, &mut out),
            None => STATUS_INVALID_ARGUMENT,
        };
        if status == STATUS_OK {
            return out;
        }
        let isolate = &mut *iso.cast::<crate::isolate::Isolate>();
        if status != STATUS_EXCEPTION || isolate.exception() == VAL_HOLE {
            // Callers of `code` only understand a pending exception: a bare failure status
            // (or an exception status without a value) becomes a catchable message.
            native_failure(isolate, status);
        }
        VAL_EXCEPTION
    }
);
#[cold]
unsafe fn native_failure(isolate: &mut crate::isolate::Isolate, status: Status) {
    let text = match status {
        STATUS_EXCEPTION => "native function failed with an exception but no value",
        STATUS_DONE => "native function failed: operation already completed",
        STATUS_CANCELLED => "native function failed: operation cancelled",
        STATUS_OVERFLOW => "native function failed: maximum call stack size exceeded",
        STATUS_CLOSED => "native function failed: isolate or port is closed",
        STATUS_INVALID_ARGUMENT => "native function failed: invalid argument",
        STATUS_OUT_OF_MEMORY => "native function failed: out of memory",
        STATUS_DATA_CLONE_ERROR => "native function failed: value cannot be cloned",
        _ => "native function failed: unknown runtime status",
    };
    let message = super::string::from_utf8(&mut isolate.heap, text.as_bytes(), Birth::Normal);
    // Out of memory for the message itself: `null` is still a pending, catchable value.
    let value = if message.is_null() {
        VAL_NULL
    } else {
        Value::from_ptr(message)
    };
    isolate.set_exception(value);
}
entry!(
    LithrtCallFn,
    fn lithrt_call(
        iso: *mut lith_abi::Isolate,
        closure: ObjectPtr<ClosureObject>,
        args: *const Value,
        argc: u32,
        out: *mut Value,
    ) -> Status {
        if iso.is_null()
            || !crate::isolate::is_current(iso)
            || closure.0.is_null()
            || out.is_null()
            || (argc != 0 && args.is_null())
        {
            return STATUS_INVALID_ARGUMENT;
        }
        let header = closure.0;
        let id = (*header).type_id();
        if id == TYPE_NATIVE_FUNCTION {
            // Rust to Rust: call the vtable directly so the caller keeps the native's exact
            // status (CANCELLED, CLOSED, ...). Only compiled code, which jumps to `code`,
            // goes through lithrt_native_closure_entry and its status-to-exception mapping.
            let object = native_of(header);
            if object.is_null() {
                return STATUS_INVALID_ARGUMENT;
            }
            return match (*(*object).vtable).call {
                Some(call) => call(iso, object, args, argc, out),
                None => STATUS_INVALID_ARGUMENT,
            };
        }
        {
            let program = &*(*iso.cast::<crate::isolate::Isolate>()).heap.program();
            if id.0 >= program.type_count {
                return STATUS_INVALID_ARGUMENT;
            }
            // Slot 0 of a closure row is the code word.
            let ty = &*program.types.add(id.0 as usize);
            if ty.kind != ObjectKind::Closure || ty.slot_count == 0 {
                return STATUS_INVALID_ARGUMENT;
            }
        }
        // Read as Option: a zeroed (never initialized) code word is rejected, not called.
        let code = ptr::addr_of!((*header.cast::<ClosureObject<[Slot; 0]>>()).code)
            .cast::<Option<ClosureEntryFn>>()
            .read();
        let Some(code) = code else {
            return STATUS_INVALID_ARGUMENT;
        };
        // Rust callers invoke this-less callbacks: the receiver is `undefined` (entries.rs).
        let value = code(iso, closure, VAL_UNDEFINED, args, argc);
        if value == VAL_EXCEPTION {
            return STATUS_EXCEPTION;
        }
        out.write(value);
        STATUS_OK
    }
);

#[cfg(all(test, feature = "api-tests"))]
#[path = "native_tests.rs"]
mod tests;
#[cfg(all(test, feature = "api-tests"))]
#[path = "exception_tests.rs"]
mod exception_tests;

#[cfg(all(test, feature = "api-tests"))]
mod window_tests {
    use lith_core::kernel::{probe, Bytes, BytesArg, Error};
    use crate::isolate::scheduling::Session;

    #[test]
    fn aliases_share_the_lock_even_through_a_recreated_scope() {
        let _session = Session::new(0, vec![]).unwrap();
        let mut context = super::tests::context();
        let scope = context.scope().unwrap();
        let bytes = Bytes::new(&scope, &[1, 2, 3]).unwrap();
        let value = bytes.erase();
        let mut nested = value.decode_scope();
        let a = BytesArg::decode(value.clone()).unwrap();
        let b = BytesArg::decode(value).unwrap();
        a.with_read(&scope, |data| {
            assert_eq!(data.as_ptr() as usize, bytes.storage_address().unwrap());
            b.with_read(&nested, |other| assert_eq!(data, other)).unwrap();
            assert!(matches!(b.with_write(&nested, |_| Ok(0)), Err(Error::Type { .. })));
            assert!(matches!(bytes.take_storage(&mut nested), Err(Error::Type { .. })));
            assert!(matches!(bytes.set(&mut nested, 0, 9), Err(Error::Type { .. })));
            assert!(matches!(nested.invoke_value(&bytes.erase(), &[]), Err(Error::Type { .. })));
        }).unwrap();
        a.with_write(&scope, |out| {
            assert!(matches!(b.with_read(&nested, |_| ()), Err(Error::Type { .. })));
            assert!(matches!(b.with_write(&nested, |_| Ok(0)), Err(Error::Type { .. })));
            assert!(matches!(bytes.get(0), Err(Error::Type { .. })));
            out[0] = 4;
            Ok(1)
        }).unwrap();
        assert!(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _ = a.with_read(&scope, |_| panic!("unwind"));
        })).is_err());
        assert_eq!(bytes.take_storage(&mut nested).unwrap().as_slice(), &[4, 2, 3]);
        assert!(a.with_read(&scope, |_| ()).is_err());
    }

    #[test]
    fn shared_short_write_publishes_only_the_successful_prefix() {
        let _session = Session::new(0, vec![]).unwrap();
        let mut context = super::tests::context();
        let scope = context.scope().unwrap();
        let marker = Bytes::new(&scope, &[]).unwrap();
        let heap = probe::check(&scope, &marker).unwrap();
        let raw = unsafe { lith_abi::lithrt_bytes_new_shared(heap, 128, 0) };
        assert!(!raw.0.is_null());
        let bytes = probe::wrap::<Bytes>(&scope, raw.value());
        let arg = BytesArg::decode(bytes.erase()).unwrap();
        let address = bytes.storage_address().unwrap();
        arg.with_read(&scope, |snapshot| assert_ne!(snapshot.as_ptr() as usize, address)).unwrap();
        arg.with_write(&scope, |out| {
            out.fill(8);
            // Another agent publishes a byte beyond the short read.
            std::thread::spawn(move || unsafe {
                std::sync::atomic::AtomicU8::from_ptr((address as *mut u8).add(100))
                    .store(42, std::sync::atomic::Ordering::Relaxed);
            }).join().unwrap();
            Ok(7)
        }).unwrap();
        assert_eq!(bytes.get(6).unwrap(), Some(8));
        assert_eq!(bytes.get(7).unwrap(), Some(0));
        assert_eq!(bytes.get(100).unwrap(), Some(42));
        assert!(arg.with_write(&scope, |_| Ok(129)).is_err());
        assert!(arg.with_write(&scope, |_| Err(Error::Cancelled)).is_err());
        assert_eq!(bytes.get(100).unwrap(), Some(42));
    }
}
