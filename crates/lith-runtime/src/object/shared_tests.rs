use super::*;
use crate::{
    detached::{clone::clone_value, Scope},
    heap::Mode,
};
use std::thread;

unsafe fn holders(p: *mut BytesObject) -> usize {
    let BytesSource::Shared(e) = &(*p).source else { panic!("not shared") };
    let block = Arc::from_raw(e.owner.cast::<SharedBlock>().cast_const());
    let n = Arc::strong_count(&block);
    core::mem::forget(block);
    n
}
unsafe fn raw(h: &mut Heap) -> *mut lith_abi::Heap {
    (h as *mut Heap).cast()
}
fn obj(p: *mut BytesObject) -> ObjectPtr<BytesObject> {
    ObjectPtr::from_header(p.cast())
}

#[test]
fn shared_block_is_zeroed_aligned_and_released_by_the_last_holder() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        for length in [0, 1, 129, 4096] {
            let p = new_shared(&mut h, length, Birth::Normal);
            assert!(!p.is_null());
            assert!(is_shared(p));
            assert_eq!((*p).length, length);
            assert_eq!((*p).data as usize % BLOCK_ALIGN, 0);
            for i in 0..length {
                assert_eq!(*(*p).data.add(i), 0);
            }
            assert_eq!(holders(p), 1);
            let BytesSource::Shared(e) = &(*p).source else { unreachable!() };
            let other = share(e);
            assert_eq!(holders(p), 2);
            other.release.unwrap()(other.owner);
            assert_eq!(holders(p), 1);
            bytes::dispose(p);
        }
        assert!(new_shared(&mut h, usize::MAX, Birth::Normal).is_null());
        let plain = bytes::new(&mut h, 8, Birth::Normal);
        assert!(!is_shared(plain));
        // An external block released through the same function is not shared (the variant decides, not the address)
        let p = new_shared(&mut h, 8, Birth::Normal);
        let BytesSource::Shared(e) = &(*p).source else { unreachable!() };
        let lookalike = bytes::from_external(&mut h, share(e), Birth::Normal);
        assert!(!is_shared(lookalike) && is_shared(p));
        assert_eq!(holders(p), 2);
        bytes::dispose(lookalike);
        assert_eq!(holders(p), 1);
        bytes::dispose(p);
    }
}

#[test]
fn shared_bytes_never_detach_or_transfer() {
    unsafe {
        let mut scope = Scope::with_program(core::ptr::null());
        let p = new_shared(&mut scope.heap, 16, Birth::NoZct);
        assert!(bytes::detach(&mut scope.heap,p).is_none());
        let mut out = core::mem::MaybeUninit::<ExternalBytes>::uninit();
        assert_eq!(
            bytes::lithrt_bytes_detach(raw(&mut scope.heap), obj(p), out.as_mut_ptr()),
            STATUS_INVALID_ARGUMENT
        );
        assert!(!matches!((*p).source, BytesSource::Detached));
        let transfer = [obj(p)];
        assert_eq!(
            clone_value(&mut scope.heap, Value::from_ptr(p), &transfer).err(),
            Some(crate::detached::Error::DataClone)
        );
        assert_eq!(holders(p), 1);
    }
}

#[test]
fn structured_clone_shares_the_block_instead_of_copying() {
    unsafe {
        let mut scope = Scope::with_program(core::ptr::null());
        let p = new_shared(&mut scope.heap, 64, Birth::NoZct);
        *(*p).data.add(3) = 42;
        let detached = clone_value(&mut scope.heap, Value::from_ptr(p), &[]).unwrap();
        let q = detached.root.as_ptr::<BytesObject>();
        assert_ne!(q, p);
        assert!(is_shared(q));
        assert_eq!((*q).data, (*p).data);
        assert_eq!((*q).length, 64);
        assert_eq!(holders(p), 2);
        // Writes through either holder are visible through the other; the block outlives the source heap.
        *(*q).data.add(5) = 7;
        assert_eq!(*(*p).data.add(5), 7);
        drop(scope);
        assert_eq!(*(*q).data.add(3), 42);
        assert_eq!(holders(q), 1);
        drop(detached);
    }
}

#[test]
fn atomic_operations_follow_element_width_and_sign() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let p = new_shared(&mut h, 16, Birth::Normal);
        let r = raw(&mut h);
        let mut out = 0.0;
        // Uint16: store 70000 keeps the low 16 bits (4464); add -5 returns the old value (Node: 70000 4464 4464 4459).
        assert_eq!(lithrt_bytes_atomic_rmw(r, obj(p), 2, 2, false, ATOMIC_STORE, 70000, &mut out), STATUS_OK);
        assert_eq!(out, 4464.0);
        assert_eq!(lithrt_bytes_atomic_rmw(r, obj(p), 2, 2, false, ATOMIC_ADD, -5, &mut out), STATUS_OK);
        assert_eq!(out, 4464.0);
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), 2, 2, false, &mut out), STATUS_OK);
        assert_eq!(out, 4459.0);
        // Int8 wraps and reads back signed.
        assert_eq!(lithrt_bytes_atomic_rmw(r, obj(p), 0, 1, true, ATOMIC_STORE, 200, &mut out), STATUS_OK);
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), 0, 1, true, &mut out), STATUS_OK);
        assert_eq!(out, -56.0);
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), 0, 1, false, &mut out), STATUS_OK);
        assert_eq!(out, 200.0);
        // Int32 / Uint32: the full sequence of Node's probe.
        let i = 8;
        let seq: [(u32, i32, f64); 6] = [
            (ATOMIC_STORE, 9, 9.0),
            (ATOMIC_SUB, 1, 9.0),
            (ATOMIC_AND, 12, 8.0),
            (ATOMIC_OR, 1, 8.0),
            (ATOMIC_XOR, 3, 9.0),
            (ATOMIC_EXCHANGE, -1, 10.0),
        ];
        for (op, v, old) in seq {
            assert_eq!(lithrt_bytes_atomic_rmw(r, obj(p), i, 4, true, op, v, &mut out), STATUS_OK);
            assert_eq!(out, old, "op {op}");
        }
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), i, 4, true, &mut out), STATUS_OK);
        assert_eq!(out, -1.0);
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), i, 4, false, &mut out), STATUS_OK);
        assert_eq!(out, 4294967295.0);
        assert_eq!(lithrt_bytes_atomic_cas(r, obj(p), i, 4, true, 3, 5, &mut out), STATUS_OK);
        assert_eq!(out, -1.0);
        assert_eq!(lithrt_bytes_atomic_cas(r, obj(p), i, 4, true, -1, 5, &mut out), STATUS_OK);
        assert_eq!(out, -1.0);
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), i, 4, true, &mut out), STATUS_OK);
        assert_eq!(out, 5.0);
        // Out of range, misaligned, bad width or op.
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), 16, 1, true, &mut out), STATUS_INVALID_ARGUMENT);
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), 13, 4, true, &mut out), STATUS_INVALID_ARGUMENT);
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), 1, 2, true, &mut out), STATUS_INVALID_ARGUMENT);
        assert_eq!(lithrt_bytes_atomic_load(r, obj(p), 0, 8, true, &mut out), STATUS_INVALID_ARGUMENT);
        assert_eq!(lithrt_bytes_atomic_rmw(r, obj(p), 0, 4, true, 7, 1, &mut out), STATUS_INVALID_ARGUMENT);
        // Non-shared bytes take the same operations.
        let plain = bytes::new(&mut h, 8, Birth::Normal);
        assert_eq!(lithrt_bytes_atomic_rmw(r, obj(plain), 4, 4, true, ATOMIC_ADD, 5, &mut out), STATUS_OK);
        assert_eq!(lithrt_bytes_atomic_load(r, obj(plain), 4, 4, true, &mut out), STATUS_OK);
        assert_eq!(out, 5.0);
    }
}

#[test]
fn wait_checks_the_value_times_out_and_refuses_unshared_memory() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let p = new_shared(&mut h, 8, Birth::Normal);
        let r = raw(&mut h);
        let mut out = 99;
        assert_eq!(lithrt_bytes_atomic_wait(ptr::null_mut(), obj(p), 0, 1, 0.0, &mut out), STATUS_OK);
        assert_eq!(out, WAIT_NOT_EQUAL);
        assert_eq!(lithrt_bytes_atomic_wait(ptr::null_mut(), obj(p), 0, 0, 0.0, &mut out), STATUS_OK);
        assert_eq!(out, WAIT_TIMED_OUT);
        assert_eq!(lithrt_bytes_atomic_wait(ptr::null_mut(), obj(p), 4, 0, 5.0, &mut out), STATUS_OK);
        assert_eq!(out, WAIT_TIMED_OUT);
        // A timed-out waiter has left the list: nobody to notify.
        assert_eq!(lithrt_bytes_atomic_notify(r, obj(p), 0, f64::INFINITY, &mut out), STATUS_OK);
        assert_eq!(out, 0);
        let plain = bytes::new(&mut h, 8, Birth::Normal);
        assert_eq!(lithrt_bytes_atomic_wait(ptr::null_mut(), obj(plain), 0, 0, 0.0, &mut out), STATUS_INVALID_ARGUMENT);
        assert_eq!(lithrt_bytes_atomic_notify(r, obj(plain), 0, 1.0, &mut out), STATUS_OK);
        assert_eq!(out, 0);
        assert_eq!(lithrt_bytes_atomic_notify(r, obj(plain), 6, 1.0, &mut out), STATUS_INVALID_ARGUMENT);
    }
}

#[test]
fn blocking_timeout_observes_deadline_and_unlinks_at_the_waited_offset() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let p = new_shared(&mut h, 8, Birth::Normal);
        let key = location(p, 4).unwrap().0;
        let limit = Duration::from_millis(10);
        let start = std::time::Instant::now();
        assert_eq!(wait(p, 4, 0, Some(limit), None), Some(WAIT_TIMED_OUT));
        assert!(start.elapsed() >= limit);
        assert!(!WAITERS.lock().contains_key(&key));
        assert_eq!(notify(p, 4, 1), Some(0));
    }
}

#[test]
fn notify_count_skips_cancelled_head_and_preserves_fifo() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let p = new_shared(&mut h, 4, Birth::Normal);
        let key = location(p, 0).unwrap().0;
        let enqueue = || Waiter::enqueue(&mut WAITERS.lock(), p, key, Wake::Blocking(Mutex::new(()), Condvar::new()));
        let cancelled = enqueue();
        let first = enqueue();
        let second = enqueue();
        // Interrupt has claimed the head, but its sleeping thread has yet to unlink it.
        cancelled.interrupt();
        assert_eq!(notify(p, 0, 0), Some(0));
        assert_eq!(notify(p, 0, 1), Some(1));
        assert_eq!(cancelled.state.load(Ordering::Acquire), CANCELLED);
        assert_eq!(first.state.load(Ordering::Acquire), NOTIFIED);
        assert_eq!(second.state.load(Ordering::Acquire), QUEUED);
        assert_eq!(notify(p, 0, u32::MAX), Some(1));
        assert_eq!(second.state.load(Ordering::Acquire), NOTIFIED);
        assert!(!WAITERS.lock().contains_key(&key));
    }
}

/// A shared block address as seen by another thread (the test's stand-in for another isolate's BytesObject).
#[derive(Clone, Copy)]
struct Remote(usize);
unsafe impl Send for Remote {}

#[test]
fn notify_wakes_waiters_on_other_threads_oldest_first_and_counts_them() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let p = new_shared(&mut h, 16, Birth::Normal);
        let remote = Remote(p as usize);
        let started = Arc::new(AtomicU32::new(0));
        let mut threads = std::vec::Vec::new();
        for _ in 0..3 {
            let started = started.clone();
            threads.push(thread::spawn(move || {
                let r = remote;
                started.fetch_add(1, Ordering::SeqCst);
                wait(r.0 as *mut BytesObject, 8, 0, Some(Duration::from_secs(30)), None).unwrap()
            }));
        }
        // Wait until all three are queued (each enqueues before it blocks).
        let key = location(p, 8).unwrap().0;
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while WAITERS.lock().get(&key).map_or(0, VecDeque::len) < 3 {
            assert!(std::time::Instant::now() < deadline, "waiters never queued");
            thread::yield_now();
        }
        assert_eq!(notify(p, 8, 2), Some(2));
        assert_eq!(notify(p, 4, 5), Some(0));
        assert_eq!(notify(p, 8, 5), Some(1));
        for t in threads {
            assert_eq!(t.join().unwrap(), WAIT_OK);
        }
        assert!(WAITERS.lock().get(&key).is_none());
        assert_eq!(started.load(Ordering::SeqCst), 3);
    }
}

/// Worker.terminate() (request_exit) interrupts an Atomics.wait with no timeout; the wait reports "timed-out" and
/// leaves the waiter list. An exit requested before the wait returns at once.
#[test]
fn exit_request_interrupts_an_infinite_wait() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let p = new_shared(&mut h, 16, Birth::Normal);
        let remote = Remote(p as usize);
        let reference = Arc::new(crate::isolate::Reference::new());
        let waiting = reference.clone();
        let t = thread::spawn(move || {
            let r = remote;
            wait(r.0 as *mut BytesObject, 4, 0, None, Some(&waiting)).unwrap()
        });
        let key = location(p, 4).unwrap().0;
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        while reference.blocked.lock().is_none() {
            assert!(std::time::Instant::now() < deadline, "the waiter never blocked");
            thread::yield_now();
        }
        reference.request_exit(3);
        assert_eq!(t.join().unwrap(), WAIT_TIMED_OUT);
        assert!(WAITERS.lock().get(&key).is_none());
        assert!(reference.blocked.lock().is_none());
        assert_eq!(wait(p, 4, 0, None, Some(&reference)), Some(WAIT_TIMED_OUT));
        assert_eq!(notify(p, 4, 1), Some(0));
    }
}

/// The wait entry takes the waiting isolate as an argument (no thread-local read in `object/`); an exit
/// already requested on that isolate's reference ends an infinite (NaN timeout) wait at once.
#[test]
fn wait_entry_registers_the_passed_isolate() {
    unsafe {
        let program = crate::test_support::Program::new();
        let mut iso = crate::isolate::Isolate::new(&*program.info, 0).unwrap();
        let p = new_shared(&mut iso.heap, 8, Birth::Normal);
        iso.reference.request_exit(3);
        let raw_iso = (&mut *iso as *mut crate::isolate::Isolate).cast::<lith_abi::Isolate>();
        let mut out = 99;
        assert_eq!(lithrt_bytes_atomic_wait(raw_iso, obj(p), 0, 0, f64::NAN, &mut out), STATUS_OK);
        assert_eq!(out, WAIT_TIMED_OUT);
    }
}

#[test]
fn shared_handle_round_trip_requires_the_actual_full_sab() {
    static KINDS: [SlotKind; 5] = [
        SlotKind::Value, SlotKind::Value, SlotKind::Value, SlotKind::Int32, SlotKind::Int32,
    ];
    for brand in [STD_BRAND_SHARED_ARRAY_BUFFER, STD_BRAND_ARRAY_BUFFER, STD_BRAND_TYPED_ARRAY, STD_BRAND_DATA_VIEW] {
        let mut program = crate::test_support::Program::new();
        for (id, tag) in [(21, STD_BRAND_STD_STATE), (22, brand)] {
            let ty = &mut program._types[id];
            ty.kind = ObjectKind::Object;
            ty.flags = tag << TYPE_STD_BRAND_SHIFT;
            ty.slot_count = if tag == STD_BRAND_TYPED_ARRAY { 5 } else { 2 };
            ty.slot_kinds = KINDS.as_ptr();
        }
        unsafe {
            let mut h = Heap::new(Mode::Detached, &*program.info);
            let mut data = ptr::null_mut();
            assert!(lithrt_shared_new(MAX_BYTE_LENGTH + 1, &mut data).0.is_null());
            let handle = lithrt_shared_new(16, &mut data);
            let token = lithrt_bytes_from_shared(raw(&mut h), handle.borrowed(), BIRTH_REGISTER_ZCT);
            let p = token.0.cast::<BytesObject>();
            assert_eq!((*p).data, data);
            let state = slot::new(&mut h, TypeId(21), Birth::Normal);
            let buffer = slot::new(&mut h, TypeId(22), Birth::Normal);
            let fields = buffer.add(1).cast::<Slot>();
            let backing = state.add(1).cast::<Slot>().add(STD_BUFFER_STATE_TOKEN_SLOT);
            (*fields.add(STD_BUFFER_STATE_SLOT)).value = Value::from_ptr(state);
            let mut acquired = ptr::null_mut();
            let mut len = 0;
            let mut acquire = |v| lithrt_shared_acquire(raw(&mut h), v, &mut acquired, &mut len);
            assert!(acquire(token.value()).0.is_null());
            assert!(acquire(Value::from_ptr(buffer)).0.is_null());
            (*backing).value = token.value();
            if brand == STD_BRAND_TYPED_ARRAY {
                (*fields.add(STD_TYPED_ARRAY_BUFFER_SLOT)).value = token.value();
                (*fields.add(STD_TYPED_ARRAY_OFFSET_SLOT)).int32 = 4;
                (*fields.add(STD_TYPED_ARRAY_LENGTH_SLOT)).int32 = 8;
                assert!(acquire(Value::from_ptr(buffer)).0.is_null());
                (*fields.add(STD_TYPED_ARRAY_OFFSET_SLOT)).int32 = 0;
                (*fields.add(STD_TYPED_ARRAY_LENGTH_SLOT)).int32 = 16;
            }
            let other = acquire(Value::from_ptr(buffer));
            if brand == STD_BRAND_SHARED_ARRAY_BUFFER {
                assert!(!other.0.is_null());
                assert_eq!((acquired, len), (data, 16));
                assert_eq!(holders(p), 3);
                lithrt_shared_release(other);
                (*backing).value = Value::from_ptr(bytes::new(&mut h, 16, Birth::Normal));
                assert!(lithrt_shared_acquire(raw(&mut h), Value::from_ptr(buffer), &mut acquired, &mut len).0.is_null());
            } else {
                assert!(other.0.is_null());
            }
            lithrt_shared_release(handle);
            assert_eq!(holders(p), 1);
        }
    }
}

#[test]
fn shared_shells_charge_per_heap_until_last_collection() {
    use crate::gc::{collect::{collect_with_roots, Strength}, roots::RootSnapshot, trace::CompiledTrace};
    unsafe {
        let mut data = ptr::null_mut();
        let block = lithrt_shared_new(128, &mut data);
        for _ in 0..2 {
            let mut h = Heap::new(Mode::Isolate, ptr::null());
            assert!(lithrt_bytes_from_shared(raw(&mut h), block.borrowed(), BIRTH_SKIP_ZCT).0.is_null());
            let a = lithrt_bytes_from_shared(raw(&mut h), block.borrowed(), BIRTH_REGISTER_ZCT);
            let b = lithrt_bytes_from_shared(raw(&mut h), block.borrowed(), BIRTH_REGISTER_ZCT);
            assert_ne!(a.0, b.0);
            assert_ne!((*a.0).type_and_flags & HF_IN_ZCT, 0);
            assert_eq!(h.gc.external_bytes, 128);
            let trace = CompiledTrace::new(&h);
            count::pin(a.value());
            collect_with_roots(&mut h, &trace, Strength::Full, RootSnapshot::default());
            assert_eq!(h.gc.external_bytes, 128);
            assert_eq!(holders(a.0.cast()), 2);
            count::unpin(&mut h, a.value());
            collect_with_roots(&mut h, &trace, Strength::Full, RootSnapshot::default());
            assert_eq!(h.gc.external_bytes, 0);
        }
        lithrt_shared_release(block);
    }
}

#[test]
fn async_notify_timeout_and_teardown_have_one_winner() {
    unsafe {
        let mut heap = Heap::new(Mode::Isolate, ptr::null());
        let p = new_shared(&mut heap, 8, Birth::Normal);
        let key = location(p, 4).unwrap().0;
        for round in 0..64 {
            let owner = Arc::new(Reference::new());
            let mut pending = AsyncWaiters::default();
            for n in 1..=64 {
                let port = PortId((1 << 32) + n + 64);
                let wake = Wake::Async(owner.clone(), port);
                let waiter = Waiter::enqueue(&mut WAITERS.lock(), p, key, wake);
                pending.insert(port, waiter, (n % 2 == 0).then_some(10));
            }
            assert_eq!(holders(p), 65);
            assert_eq!(pending.deadline(), Some(10));
            let remote = Remote(p as usize);
            let notifier = thread::spawn(move || {
                let r = remote;
                notify(r.0 as *mut BytesObject, 4, 64).unwrap()
            });
            pending.expire(10);
            if round % 2 == 0 {
                owner.request_exit(1);
                drop(pending);
                let n = notifier.join().unwrap();
                let mut seen = std::collections::BTreeSet::new();
                while let Some(message) = owner.mailbox.pop() {
                    assert!(seen.insert(message.port().0));
                }
                assert!(seen.len() >= n as usize && seen.len() <= 64);
            } else {
                let n = notifier.join().unwrap();
                assert_eq!(notify(p, 4, 64), Some(0));
                let mut notified = 0;
                while let Some(message) = owner.mailbox.pop() {
                    let port = message.port();
                    let state = pending.active[&port.0].0.state.load(Ordering::Acquire);
                    assert!(matches!(state, NOTIFIED | TIMED_OUT));
                    notified += u32::from(state == NOTIFIED);
                    pending.delivered(port);
                }
                assert_eq!(notified, n);
                assert!(pending.active.is_empty());
                assert_eq!(pending.deadline(), None);
            }
            assert_eq!(holders(p), 1);
            assert!(!WAITERS.lock().contains_key(&key));
        }
    }
}

// runtime bulk copies use lith_core::shared_memory, so an aligned 4-byte value written by a DataView /
// TypedArray.set / TextEncoder copy is one word store. `Atomics.load` and `Atomics.wait` on that word never see half of
// it (a per-byte copy could expose 0x0000ffff between 0 and 0xffffffff).
#[test]
fn bulk_writes_of_an_aligned_word_are_never_torn_for_atomics() {
    unsafe {
        let mut h = Heap::new(Mode::Isolate, ptr::null());
        let p = new_shared(&mut h, 15, Birth::Normal);
        let at = p as usize;
        thread::scope(|scope| {
            scope.spawn(move || {
                for i in 0..200_000u32 {
                    publish(at as *const BytesObject, 8, &if i % 2 == 0 { [0; 4] } else { [0xff; 4] });
                }
            });
            for _ in 0..200_000 {
                let v = load(at as *mut BytesObject, 8, 4).unwrap();
                assert!(v == 0 || v == u32::MAX, "torn word {v:#x}");
            }
        });
        publish(p, 8, &[7, 0, 0, 0]);
        assert_eq!(wait(p, 8, 0, Some(Duration::ZERO), None), Some(WAIT_NOT_EQUAL));
        assert_eq!(wait(p, 8, 7, Some(Duration::ZERO), None), Some(WAIT_TIMED_OUT));
        // The 3 tail bytes (12..15) have no whole word in the block: byte access only, the neighbours are kept.
        publish(p, 11, &[1, 2, 3, 4]);
        let mut out = [0; 5];
        snapshot(p, 10, &mut out);
        assert_eq!(out, [0, 1, 2, 3, 4]);
        bytes::dispose(p);
    }
}
