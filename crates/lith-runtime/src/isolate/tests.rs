use super::*;
use crate::test_support::Program;
/// STRLEAK: every isolate collects from its first allocation, whatever entry allocates. A program whose allocations all go
/// through string concatenation (no lithrt_gc_alloc*, which used to install the collector lazily) never collected, so a
/// local `s += piece` loop kept every intermediate string. Here 200 loops of 1000 rounds keep ~100 MB when nothing is
/// collected, and at most a ZCT interval (<= ZCT_MAX births of <= 1 KB) when it is.
#[test]
fn string_concat_garbage_is_reclaimed_without_gc_alloc() {
    use crate::object::string;
    unsafe {
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        assert!(iso.heap.gc.initialized);
        let ap = &mut *iso as *mut Isolate;
        assert_eq!(enter(ap), STATUS_OK);
        let piece = string::from_ascii(&mut iso.heap, b"a", Birth::NoZct);
        count::immortal(piece.cast());
        let mut peak = 0;
        for _ in 0..200 {
            // The loop-carried string is pinned, as a counted root would be, so the conservative scan's view of this test's
            // frame does not matter; the overwritten one is unpinned (count 0, in the ZCT).
            let mut s = string::from_ascii(&mut iso.heap, b"", Birth::Normal);
            count::pin(Value(s as u64));
            for _ in 0..1000 {
                let next = string::concat(&mut iso.heap, s, piece, Birth::Normal);
                assert!(!next.is_null());
                count::pin(Value(next as u64));
                count::unpin(&mut iso.heap, Value(s as u64));
                s = next;
                peak = peak.max(iso.heap.allocator.live_bytes);
            }
            assert_eq!((*s).length, 1000);
            count::unpin(&mut iso.heap, Value(s as u64));
        }
        assert!(iso.heap.gc.policy.checkpoints > 0, "no collection ran");
        assert!(peak < 32 << 20, "peak live bytes {peak}");
        assert_eq!(leave(ap), STATUS_OK);
    }
}
#[test]
fn globals_stack_exception_and_no_nesting() {
    unsafe {
        let program = Program::new();
        let mut a = Isolate::new(&*program.info, 0).unwrap();
        let mut b = Isolate::new(&*program.info, 0).unwrap();
        assert!(current().is_null());
        assert_ne!(a.globals.0, b.globals.0);
        assert_eq!((*a.globals.0).ref_count, IMMORTAL_COUNT);
        assert_eq!(a.globals.0.add(1).cast::<Value>().read(), VAL_UNDEFINED);
        let ap = &mut *a as *mut Isolate;
        assert_eq!(enter(ap), STATUS_OK);
        assert_eq!(current(), ap);
        assert_eq!(enter(ap), STATUS_INVALID_ARGUMENT);
        assert_eq!(enter(&mut *b), STATUS_INVALID_ARGUMENT);
        assert_eq!(leave(&mut *b), STATUS_INVALID_ARGUMENT);
        // compiled code's entry check: frame address >= the ABI head's stack_limit
        assert_eq!((*(ap as *const lith_abi::Isolate)).stack_limit, a.stack_bounds.lower + STACK_RESERVE);
        assert!(stack::pointer() >= a.stack_limit && stack::pointer() < a.stack_bounds.upper);
        let p = count::allocate_slots(&mut a.heap, TYPE_CAPTURED_SCALAR, 1, Birth::NoZct);
        a.set_exception(Value(p as u64));
        assert_eq!((*p).ref_count, 1);
        a.set_exception(Value(p as u64)); // retain before release, no spurious ZCT
        assert!(a.heap.gc.zct.is_empty());
        a.set_exception(VAL_HOLE);
        assert_eq!(a.heap.gc.zct, [p]);
        assert_eq!(leave(ap), STATUS_OK);
        assert!(current().is_null());
        assert_eq!(leave(ap), STATUS_INVALID_ARGUMENT);
    }
}
#[test]
fn globals_slot_base_sits_at_the_abi_offset() {
    unsafe {
        let program = Program::new();
        let mut a = Isolate::new(&*program.info, 0).unwrap();
        let mut b = Isolate::new(&*program.info, 0).unwrap();
        let ra = (&mut *a as *mut Isolate).cast::<lith_abi::Isolate>();
        let rb = (&mut *b as *mut Isolate).cast::<lith_abi::Isolate>();
        // What compiled code does: load the word at the ABI offset, then index the slot.
        let base = |iso: *mut lith_abi::Isolate| {
            iso.cast::<u8>()
                .add(core::mem::offset_of!(lith_abi::Isolate, globals))
                .cast::<*mut Slot>()
                .read()
        };
        assert_eq!(base(ra), (*ra).globals);
        assert_eq!(base(ra), a.globals.0.add(1).cast::<Slot>());
        // compiled code takes the heap as `iso + offset_of!(lith_abi::Isolate, heap)` (one GEP, no call).
        assert_eq!(
            ra.cast::<u8>().add(core::mem::offset_of!(lith_abi::Isolate, heap)),
            core::ptr::addr_of_mut!(a.heap).cast::<u8>()
        );
        assert_ne!(base(ra), base(rb));
        // Program fixture: Globals row has [Value, Float64].
        base(ra).add(1).write(Slot { number: 2.5 });
        base(ra).write(Slot { value: VAL_TRUE });
        assert_eq!(a.globals.0.add(1).cast::<Value>().read(), VAL_TRUE);
        assert_eq!(a.globals.0.add(1).cast::<f64>().add(1).read(), 2.5);
        assert_eq!(b.globals.0.add(1).cast::<Value>().read(), VAL_UNDEFINED);
    }
}
#[test]
fn thrown_undefined_is_distinguishable_from_no_exception() {
    unsafe {
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let raw = (&mut *iso as *mut Isolate).cast::<lith_abi::Isolate>();
        assert_eq!(lithrt_isolate_exception(raw), VAL_HOLE);
        lithrt_isolate_set_exception(raw, VAL_UNDEFINED);
        assert_eq!(lithrt_isolate_exception(raw), VAL_UNDEFINED);
        assert_ne!(lithrt_isolate_exception(raw), VAL_HOLE);
        lithrt_isolate_set_exception(raw, VAL_HOLE);
        assert_eq!(iso.exception(), VAL_HOLE);
    }
}
#[test]
fn exception_slot_releases_once_across_zct_growth() {
    unsafe {
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let objects: Vec<_> = (0..8)
            .map(|_| count::allocate_slots(&mut iso.heap, TYPE_CAPTURED_SCALAR, 1, Birth::NoZct))
            .collect();
        let raw = (&mut *iso as *mut Isolate).cast::<lith_abi::Isolate>();
        assert_eq!(iso.heap.gc.zct.capacity(), 0);
        for &p in &objects {
            assert!(!p.is_null());
            let value = Value::from_ptr(p);
            lithrt_isolate_set_exception(raw, value);
            lithrt_isolate_set_exception(raw, value);
            assert_eq!(lithrt_isolate_exception(raw), value);
            assert_eq!((*p).ref_count, 1);
            assert_eq!((*p).type_and_flags & HF_IN_ZCT, 0);
        }
        lithrt_isolate_set_exception(raw, VAL_HOLE);
        assert_eq!(iso.heap.gc.zct, objects);
        assert!(iso.throw_trace.frames().is_empty());
        for p in objects {
            assert_eq!((*p).ref_count, 0);
            assert_ne!((*p).type_and_flags & HF_IN_ZCT, 0);
        }
    }
}
#[test]
fn two_threads_have_independent_tls_heaps_and_cannot_attach_foreign_isolate() {
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(2));
    let (tx, rx) = std::sync::mpsc::channel();
    let thread_barrier = barrier.clone();
    let t = std::thread::spawn(move || unsafe {
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let p = &mut *iso as *mut Isolate;
        assert_eq!(enter(p), STATUS_OK);
        tx.send(p as usize).unwrap();
        thread_barrier.wait();
        thread_barrier.wait();
        assert_eq!(current(), p);
        assert_eq!(iso.heap.allocator.objects().count(), 1);
        leave(p);
    });
    unsafe {
        let foreign = rx.recv().unwrap() as *mut Isolate;
        barrier.wait(); // foreign thread is parked while we inspect its identity
        assert!(current().is_null());
        assert_eq!(enter(foreign), STATUS_INVALID_ARGUMENT);
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        assert_ne!(iso.globals.0, (*foreign).globals.0);
        assert_eq!(enter(&mut *iso), STATUS_OK);
        crate::gc::debug::set_flags(&mut iso.heap, 0);
        for _ in 0..100 {
            count::allocate_slots(&mut iso.heap, TYPE_CAPTURED_SCALAR, 1, Birth::Normal);
        }
        assert_eq!(iso.heap.allocator.objects().count(), 101);
        barrier.wait();
        drop(iso); // destruction clears this thread's TLS only
        assert!(current().is_null());
    }
    t.join().unwrap();
}
#[test]
fn reference_outlives_isolate_and_crosses_threads() {
    unsafe {
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let p = lithrt_isolate_reference((&mut *iso as *mut Isolate).cast());
        let q = lithrt_isolate_reference_clone(p);
        let reference = Arc::clone(&iso.reference);
        drop(iso);
        assert!(!reference.alive.load(Ordering::Acquire));
        let address = q as usize;
        std::thread::spawn(move || {
            lithrt_isolate_request_exit(address as *mut IsolateReference, 17);
            lithrt_isolate_reference_release(address as *mut IsolateReference);
        })
        .join()
        .unwrap();
        assert!(reference.exit_requested.load(Ordering::Acquire));
        assert_eq!(reference.exit_code.load(Ordering::Acquire), 17);
        assert_eq!(reference.wake_sequence.load(Ordering::Acquire), 1);
        lithrt_isolate_reference_release(p);
        assert_eq!(Arc::strong_count(&reference), 1);
    }
}
#[test]
fn reference_scope_is_current_for_the_attached_isolate() {
    unsafe {
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let raw = (&mut *iso as *mut Isolate).cast::<lith_abi::Isolate>();
        assert_eq!(enter(&mut *iso), STATUS_OK);
        let reference = lithrt_isolate_reference(raw);
        assert_eq!(lithrt_isolate_reference_scope(reference, raw), lith_abi::REFERENCE_SCOPE_CURRENT);
        lithrt_isolate_reference_release(reference);
    }
}
#[test]
fn reference_scope_is_closed_once_the_owner_is_gone() {
    unsafe {
        let program = Program::new();
        let mut first = Isolate::new(&*program.info, 0).unwrap();
        let reference = lithrt_isolate_reference((&mut *first as *mut Isolate).cast());
        drop(first);
        let mut second = Isolate::new(&*program.info, 0).unwrap();
        let raw = (&mut *second as *mut Isolate).cast::<lith_abi::Isolate>();
        assert_eq!(enter(&mut *second), STATUS_OK);
        assert_eq!(lithrt_isolate_reference_scope(reference, raw), lith_abi::REFERENCE_SCOPE_CLOSED);
        lithrt_isolate_reference_release(reference);
    }
}
#[test]
fn reference_scope_is_foreign_for_another_live_isolate() {
    unsafe {
        let program = Program::new();
        let (send, recv) = std::sync::mpsc::channel::<usize>();
        let (done, wait) = std::sync::mpsc::channel::<()>();
        let owner = std::thread::spawn(move || {
            let program = Program::new();
            let mut iso = Isolate::new(&*program.info, 0).unwrap();
            let reference = lithrt_isolate_reference((&mut *iso as *mut Isolate).cast());
            send.send(reference as usize).unwrap();
            wait.recv().unwrap();
            lithrt_isolate_reference_release(reference);
        });
        let reference = recv.recv().unwrap() as *mut IsolateReference;
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let raw = (&mut *iso as *mut Isolate).cast::<lith_abi::Isolate>();
        assert_eq!(enter(&mut *iso), STATUS_OK);
        assert_eq!(lithrt_isolate_reference_scope(reference, raw), lith_abi::REFERENCE_SCOPE_FOREIGN);
        done.send(()).unwrap();
        owner.join().unwrap();
    }
}
#[test]
fn rejects_invalid_metadata_before_allocating_globals() {
    unsafe {
        let mut program = Program::new();
        // The same program is accepted first, so each refusal is the one changed fact.
        drop(Isolate::new(&*program.info, 0).unwrap());
        assert_eq!(Isolate::new(&*program.info, 1).err(), Some(STATUS_INVALID_ARGUMENT));
        program.info.layout_hash ^= 1;
        assert_eq!(Isolate::new(&*program.info, 0).err(), Some(STATUS_INVALID_ARGUMENT));
    }
}

#[test]
fn ffi_gc_alloc_rejects_invalid_allocations() {
    unsafe {
        use crate::gc::count::lithrt_gc_alloc;
        let program = Program::new();
        let mut iso = Isolate::new(&*program.info, 0).unwrap();
        let raw = (&mut *iso as *mut Isolate).cast();
        let p = lithrt_gc_alloc(raw, TYPE_CAPTURED_SCALAR, 1, 1);
        assert!(!p.0.is_null());
        assert_eq!((*p.0).type_id(), TYPE_CAPTURED_SCALAR);
        assert!(lithrt_gc_alloc(raw, TYPE_CAPTURED_SCALAR, 1, 4).0.is_null());
        assert!(lithrt_gc_alloc(raw, TYPE_NONE, 1, 1).0.is_null());
        assert_eq!(iso.heap.allocator.objects().count(), 2);
    }
}
mod native_closure {
    use super::*;
    use crate::object::native::{lithrt_native_closure_entry, lithrt_native_function_new, lithrt_native_new};
    use core::cell::Cell;
    std::thread_local! { static RESULT: Cell<Status> = const { Cell::new(STATUS_OK) }; }
    unsafe extern "C" fn trace(_: *mut NativeObject, _: *mut core::ffi::c_void, _: NativeVisitFn) {}
    unsafe extern "C" fn drop(_: *mut NativeObject) {}
    /// Adds its two number arguments; RESULT forces a failure path instead.
    unsafe extern "C" fn add(
        iso: *mut lith_abi::Isolate,
        _: *mut NativeObject,
        args: *const Value,
        argc: u32,
        out: *mut Value,
    ) -> Status {
        let status = RESULT.with(Cell::get);
        if status == STATUS_EXCEPTION {
            (*iso.cast::<Isolate>()).set_exception(VAL_UNDEFINED);
        }
        if status != STATUS_OK {
            return status;
        }
        assert_eq!(argc, 2);
        out.write(Value::number((*args).as_number() + (*args.add(1)).as_number()));
        STATUS_OK
    }
    struct Table(NativeVTable);
    unsafe impl Sync for Table {}
    static VTABLE: Table = Table(NativeVTable {
        type_id: ptr::null(),
        type_name: ptr::null(),
        type_name_length: 0,
        size: 16,
        align: 8,
        data_offset: 16,
        flags: 0,
        trace,
        drop,
        call: Some(add),
    });
    #[test]
    fn rust_function_code_is_the_shared_trampoline_and_maps_failures_to_exceptions() {
        unsafe {
            let program = Program::new();
            let mut iso = Isolate::new(&*program.info, 0).unwrap();
            let raw = (&mut *iso as *mut Isolate).cast::<lith_abi::Isolate>();
            assert_eq!(enter(raw.cast()), STATUS_OK);
            let heap = ptr::addr_of_mut!(iso.heap).cast::<lith_abi::Heap>();
            let native = lithrt_native_new(heap, TYPE_OPAQUE, &VTABLE.0);
            let closure = lithrt_native_function_new(heap, native);
            assert!(!closure.0.is_null());
            count::retain(closure.value());
            let object = closure.0.cast::<ClosureObject<[Slot; 1]>>();
            assert!(core::ptr::fn_addr_eq((*object).code, lithrt_native_closure_entry as ClosureEntryFn));
            assert_eq!((*object).slots[0].value, native.value());
            let args = [Value::number(40.), Value::number(2.)];
            // Compiled code jumps straight to `code`; a Rust function has no `this`, so the
            // trampoline ignores whatever receiver the caller passes.
            assert_eq!(((*object).code)(raw, closure, VAL_UNDEFINED, args.as_ptr(), 2), Value::number(42.));
            assert_eq!(((*object).code)(raw, closure, native.value(), args.as_ptr(), 2), Value::number(42.));
            let mut out = VAL_HOLE;
            assert_eq!(lithrt_call(raw, closure, args.as_ptr(), 2, &mut out), STATUS_OK);
            assert_eq!(out, Value::number(42.));
            // An exception keeps the native's pending value (here a thrown undefined).
            RESULT.with(|r| r.set(STATUS_EXCEPTION));
            assert_eq!(((*object).code)(raw, closure, VAL_UNDEFINED, args.as_ptr(), 2), VAL_EXCEPTION);
            assert_eq!(iso.exception(), VAL_UNDEFINED);
            iso.set_exception(VAL_HOLE);
            // Rust callers of lithrt_call keep the native's exact non-exception status.
            for status in [STATUS_CANCELLED, STATUS_CLOSED, STATUS_INVALID_ARGUMENT] {
                RESULT.with(|r| r.set(status));
                out = VAL_HOLE;
                assert_eq!(lithrt_call(raw, closure, args.as_ptr(), 2, &mut out), status);
                assert_eq!(out, VAL_HOLE);
                assert_eq!(iso.exception(), VAL_HOLE);
            }
            // Compiled code (jumping to `code`) sees a bare failure status as a catchable
            // message, never "no exception".
            RESULT.with(|r| r.set(STATUS_CANCELLED));
            assert_eq!(((*object).code)(raw, closure, VAL_UNDEFINED, args.as_ptr(), 2), VAL_EXCEPTION);
            let message = iso.exception();
            assert!(crate::object::value::is_string(message));
            iso.set_exception(VAL_HOLE);
            RESULT.with(|r| r.set(STATUS_OK));
            count::release(&mut iso.heap, closure.value());
            assert_eq!(leave(raw.cast()), STATUS_OK);
        }
    }
}
mod closure_receiver {
    use super::*;
    use crate::object::native::lithrt_call;
    use core::cell::Cell;
    std::thread_local! { static SEEN: Cell<(Value, Value, u32)> = const { Cell::new((VAL_HOLE, VAL_HOLE, 0)) }; }
    /// Stands in for a compiled `@lith_cthunk.*` that reads its receiver: records `this_val`, the closure and argc,
    /// and returns the receiver.
    unsafe extern "C" fn entry(
        _: *mut lith_abi::Isolate,
        closure: ObjectPtr<ClosureObject>,
        this_val: Value,
        _: *const Value,
        argc: u32,
    ) -> Value {
        SEEN.with(|s| s.set((this_val, closure.value(), argc)));
        this_val
    }
    const _: ClosureEntryFn = entry;
    #[test]
    fn closure_entry_receives_the_this_val_it_is_passed() {
        unsafe {
            let mut program = Program::new();
            program._types[22].kind = ObjectKind::Closure;
            let mut iso = Isolate::new(&*program.info, 0).unwrap();
            let raw = (&mut *iso as *mut Isolate).cast::<lith_abi::Isolate>();
            assert_eq!(enter(raw.cast()), STATUS_OK);
            let p = count::allocate_slots(&mut iso.heap, TypeId(22), 2, count::Birth::Normal);
            assert!(!p.is_null());
            ptr::addr_of_mut!((*p.cast::<ClosureObject<[Slot; 0]>>()).code).write(entry);
            let closure = ObjectPtr::<ClosureObject>::from_header(p);
            count::retain(closure.value());
            let code = (*p.cast::<ClosureObject<[Slot; 0]>>()).code;
            let args = [Value::number(1.)];
            // A member call `o.f(x)` / `f.call(recv, x)` passes the boxed receiver through unchanged.
            let receiver = iso.globals.value();
            assert_eq!(code(raw, closure, receiver, args.as_ptr(), 1), receiver);
            assert_eq!(SEEN.with(Cell::get), (receiver, closure.value(), 1));
            assert_eq!(code(raw, closure, Value::number(7.), args.as_ptr(), 1), Value::number(7.));
            assert_eq!(SEEN.with(Cell::get).0, Value::number(7.));
            // A Rust caller (lithrt_call) makes a plain call: the receiver is undefined.
            let mut out = VAL_HOLE;
            assert_eq!(lithrt_call(raw, closure, args.as_ptr(), 1, &mut out), STATUS_OK);
            assert_eq!(out, VAL_UNDEFINED);
            assert_eq!(SEEN.with(Cell::get), (VAL_UNDEFINED, closure.value(), 1));
            count::release(&mut iso.heap, closure.value());
            assert_eq!(leave(raw.cast()), STATUS_OK);
        }
    }
}

#[test]
fn isolate_ids_are_monotonic_and_teardown_hooks_run_once_before_close() {
    use core::cell::RefCell;
    std::thread_local! {
        static TEARDOWNS: RefCell<std::vec::Vec<(u64, bool)>> = const { RefCell::new(std::vec::Vec::new()) };
        static WATCHED_REF: RefCell<Option<Arc<Reference>>> = const { RefCell::new(None) };
    }
    unsafe extern "C" fn record_teardown(id: u64) {
        let alive = WATCHED_REF.with(|r| {
            r.borrow()
                .as_ref()
                .is_some_and(|reference| reference.alive.load(Ordering::Acquire) && !reference.mailbox.is_closed())
        });
        TEARDOWNS.with(|t| t.borrow_mut().push((id, alive)));
    }
    unsafe {
        assert_eq!(lith_isolate_id(ptr::null_mut()), 0);
        let program = Program::new();
        let mut first = Isolate::new(&*program.info, 0).unwrap();
        let raw_first = (&mut *first as *mut Isolate).cast::<lith_abi::Isolate>();
        let id1 = lith_isolate_id(raw_first);
        assert!(id1 >= 1);
        WATCHED_REF.with(|r| *r.borrow_mut() = Some(Arc::clone(&first.reference)));
        lithrt_isolate_on_teardown(raw_first, record_teardown);
        lithrt_isolate_on_teardown(raw_first, record_teardown);
        drop(first);

        let mut second = Isolate::new(&*program.info, 0).unwrap();
        let raw_second = (&mut *second as *mut Isolate).cast::<lith_abi::Isolate>();
        let id2 = lith_isolate_id(raw_second);
        assert!(id2 > id1, "isolate_id must increase monotonically across sequential drops");
        WATCHED_REF.with(|r| *r.borrow_mut() = Some(Arc::clone(&second.reference)));
        lithrt_isolate_on_teardown(raw_second, record_teardown);
        drop(second);
        WATCHED_REF.with(|r| *r.borrow_mut() = None);

        let seen = TEARDOWNS.with(|t| core::mem::take(&mut *t.borrow_mut()));
        assert_eq!(seen, std::vec![(id1, true), (id2, true)]);
    }
}
