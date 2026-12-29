use lith_core::kernel::*;
use lith_core::kernel::probe;
use lith_abi as abi;
use std::ptr::NonNull;
use std::{cell::{Cell, RefCell}, rc::Rc};
use lith_runtime::{isolate::{self as runtime_isolate, Isolate, scheduling::Session}, scheduler::run::Host};
use std::{sync::{Arc, atomic::{AtomicUsize, Ordering}}};

use lith_core_test_program as _;

fn count(value: abi::Value) -> u32 {
    unsafe { (*probe::object_ptr::<abi::ObjectHeader>(value).0).ref_count }
}

struct TestIsolate {
    session: Session,
    raw: *mut abi::Isolate,
    previous: *mut abi::Isolate,
}
impl TestIsolate {
    fn new() -> Self {
        let previous = unsafe { abi::lithrt_isolate_current() };
        if !previous.is_null() {
            assert_eq!(unsafe { runtime_isolate::leave(previous.cast()) }, abi::STATUS_OK);
        }
        let session = Session::new(0, vec![]).unwrap();
        let raw = unsafe { abi::lithrt_isolate_current() };
        Self { session, raw, previous }
    }
    fn context(&self) -> CallContext {
        unsafe { CallContext::from_runtime(NonNull::new(self.raw).unwrap()) }
    }
    fn drain(&mut self) {
        self.session.controls();
        while let Some(status) = self.session.macrotask(u64::MAX) {
            assert_eq!(status, abi::STATUS_OK);
        }
        self.session.controls();
    }
}
impl Drop for TestIsolate {
    fn drop(&mut self) {
        assert_eq!(unsafe { runtime_isolate::leave(self.raw.cast()) }, abi::STATUS_OK);
        if !self.previous.is_null() {
            assert_eq!(unsafe { runtime_isolate::enter(self.previous.cast()) }, abi::STATUS_OK);
        }
    }
}

#[test]
fn primitives_exclude_internal_values() {
    for value in [
        Immediate::Null,
        Immediate::Undefined,
        Immediate::Boolean(true),
        Immediate::Boolean(false),
        Immediate::Number(-0.0),
        Immediate::Number(f64::INFINITY),
    ] {
        assert_eq!(probe::decode(probe::raw(value)), Some(value));
    }
    assert!(probe::decode(abi::VAL_EXCEPTION).is_none());
    assert!(probe::decode(abi::VAL_HOLE).is_none());
    assert!(probe::decode(abi::Value(4096)).is_none());
    assert!(
        matches!(probe::decode(probe::raw(Immediate::Number(f64::NAN))), Some(Immediate::Number(n)) if n.is_nan())
    );
}
#[test]
fn unicode_and_type_checks() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let s = context.scope().unwrap();
    let text = String::new(&s, "a\0中😀").unwrap();
    assert_eq!(text.to_str().unwrap(), "a\0中😀");
    assert!(text.erase().downcast::<String>().is_ok());
    assert!(matches!(
        text.erase().downcast::<Bytes>(),
        Err(Error::Type { .. })
    ));
    assert!(s.immediate(Immediate::Null).downcast::<String>().is_err());
    assert!(text.erase().downcast::<Opaque<u8>>().is_err());
}
#[test]
fn array_and_table_keep_values_typed() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let s = context.scope().unwrap();
    let a = Array::new(&s, 2).unwrap();
    let n = s.immediate(Immediate::Number(42.0));
    a.set(&s, 1, &n).unwrap();
    assert_eq!(
        a.get(&s, 0).unwrap().unwrap().immediate().unwrap(),
        Some(Immediate::Undefined)
    );
    assert_eq!(
        a.get(&s, 1).unwrap().unwrap().immediate().unwrap(),
        Some(Immediate::Number(42.0))
    );
    assert!(a.get(&s, 2).unwrap().is_none());
    assert!(a.set(&s, usize::MAX, &n).is_err());
    let t = Table::new(&s).unwrap();
    t.set(&s, &n, &a).unwrap();
    assert_eq!(t.len().unwrap(), 1);
    assert_eq!(
        t.get(&s, &n)
            .unwrap()
            .downcast::<Array>()
            .unwrap()
            .len()
            .unwrap(),
        2
    );
}
#[test]
fn cross_heap_values_are_rejected() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let s = context.scope().unwrap();
    let a = Array::new(&s, 1).unwrap();
    let other_iso = TestIsolate::new();
    let mut other_context = other_iso.context();
    let other = other_context.scope().unwrap();
    let n = other.immediate(Immediate::Null);
    assert!(matches!(a.set(&s, 0, &n), Err(Error::WrongScope)));
    assert!(matches!(a.get(&other, 0), Err(Error::WrongScope)));
}
#[test]
fn bytes_move_in_blocks_and_borrow_under_a_shared_scope() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let mut s = context.scope().unwrap();
    let data: Vec<u8> = (0..4096u32).map(|i| (i * 13) as u8).collect();
    let b = Bytes::new(&s, &data).unwrap();
    assert_eq!(b.to_vec().unwrap(), data);
    b.write(&mut s, 10, &[1, 2, 3]).unwrap();
    let mut out = [0; 5];
    b.read(9, &mut out).unwrap();
    assert_eq!(out, [data[9], 1, 2, 3, data[13]]);
    assert!(b.write(&mut s, 4094, &[0; 3]).is_err());
    assert!(b.read(4095, &mut [0; 2]).is_err());
    assert!(b.read(usize::MAX, &mut [0; 2]).is_err());
    b.set(&mut s, 0, 9).unwrap();
    assert_eq!(b.get(0).unwrap(), Some(9));
    let arg = BytesArg::decode(b.erase()).unwrap();
    assert_eq!(arg.len(), 4096);
    assert_eq!(arg.slice(&s).unwrap()[..4], [9, data[1], data[2], data[3]]);
    assert_eq!(arg.to_vec().unwrap(), b.to_vec().unwrap());
    let empty = BytesArg::decode(Bytes::new(&s, &[]).unwrap().erase()).unwrap();
    assert!(empty.is_empty());
    assert_eq!(empty.slice(&s).unwrap(), &[] as &[u8]);
    // Only bytes decode; another scope cannot borrow them.
    assert!(BytesArg::decode(String::new(&s, "x").unwrap().erase()).is_err());
    let mut other_context = iso.context();
    let other = other_context.scope().unwrap();
    assert!(matches!(arg.slice(&other), Err(Error::WrongScope)));
    assert!(arg.into_whole().is_ok());
}
/// An export's window argument (Bytes, byte offset, element count) and a synchronous bytes result returned as a Uint8Array.
#[test]
fn window_arguments_and_raw_byte_results() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let s = context.scope().unwrap();
    let b = Bytes::new(&s, &[1, 2, 3, 4, 5, 6, 7, 8]).unwrap();
    let args = |offset: f64, count: f64| {
        vec![b.erase(), s.immediate(Immediate::Number(offset)), s.immediate(Immediate::Number(count))].into_iter()
    };
    let arg = BytesArg::from_args(&mut args(2., 3.), 1).unwrap();
    assert_eq!(arg.slice(&s).unwrap(), &[3, 4, 5]);
    assert!(arg.into_whole().is_err());
    let view = View::<u16>::from_args(&mut args(2., 3.)).unwrap();
    let octets = View::<u8>::from_args(&mut args(2., 3.)).unwrap();
    {
        // Views pin their buffer across scopes on the same isolate. A different heap must reject it.
        let other = TestIsolate::new();
        let mut other_context = other.context();
        let mut scope = other_context.scope().unwrap();
        assert!(view.to_vec(&mut scope).is_err(), "another heap's bytes");
        assert!(octets.with_read(&scope, |_| panic!("window from another heap")).is_err());
    }
    let view = View::<u16>::from_args(&mut args(4., 2.)).unwrap();
    let mut same = probe::share(&s);
    octets.with_read(&same, |window| assert_eq!(window, &[3, 4, 5])).unwrap();
    assert_eq!(view.to_vec(&mut same).unwrap(), [u16::from_ne_bytes([5, 6]), u16::from_ne_bytes([7, 8])]);
    for (offset, count) in [(1., 1.), (8., 1.), (0., 5.), (-1., 1.), (0.5, 1.), (0., f64::INFINITY)] {
        assert!(View::<u16>::from_args(&mut args(offset, count)).is_err(), "{offset} {count}");
    }
    assert!(BytesArg::from_args(&mut vec![b.erase()].into_iter(), 1).is_err(), "three Values or none");
    assert!(BytesArg::from_args(&mut args(0., 9.), 1).is_err());
    let raw = RawBytes(vec![9u8, 8]).encode(&s).unwrap();
    assert_eq!(BytesArg::decode(raw).unwrap().to_vec().unwrap(), [9, 8]);
}
#[test]
fn byte_vectors_round_trip_through_the_codec() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let s = context.scope().unwrap();
    let value = ValueCodec::encode(vec![1u8, 2, 3], &s).unwrap();
    assert_eq!(<Vec<u8> as ValueCodec>::decode(value.clone()).unwrap(), [1, 2, 3]);
    let raw = BytesArg::decode(value).unwrap().into_whole().unwrap();
    let pinned = <Pinned<Bytes> as ValueCodec>::decode(raw.erase()).unwrap();
    assert_eq!(pinned.get(&s).unwrap().to_vec().unwrap(), [1, 2, 3]);
    assert!(<Vec<u8> as ValueCodec>::decode(s.immediate(Immediate::Number(1.))).is_err());
}
#[test]
fn managed_string_preserves_utf16_code_units() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let scope = context.scope().unwrap();
    let units = [0x41, 0xd800, 0x42, 0xdc00, 0xd83d, 0xde00];
    let string = String::from_utf16(&scope, &units).unwrap();
    assert_eq!(string.to_utf16().unwrap(), units);
    assert_eq!(string.to_str().unwrap(), "A�B�😀");
}

#[test]
fn opaque_identity_is_rust_type_identity() {
    assert_ne!(Opaque::<u8>::rust_type_id(), Opaque::<i8>::rust_type_id());
    assert_eq!(Opaque::<u8>::type_name(), "u8");
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let s = context.scope().unwrap();
    assert_eq!(Opaque::new(&s, 1u8).unwrap().cloned(&s).unwrap(), 1);
}

#[test]
fn runtime_context_roots_are_balanced_and_ports_transfer_ownership() {
    let mut iso = TestIsolate::new();
    {
        let mut context = iso.context();
        let scope = context.scope().unwrap();
        let text = String::new(&scope, "root").unwrap();
        let value = probe::root_value(&text);
        // Keep an independent count so the header remains live after the last alias drops.
        unsafe { abi::lithrt_gc_pin(iso.raw, probe::object_ptr(value)) };
        let alias = text.clone();
        assert_eq!(count(value), 2);
        drop(text);
        assert_eq!(count(value), 2);
        drop(alias);
        assert_eq!(count(value), 1);
        unsafe { abi::lithrt_gc_unpin(iso.raw, probe::object_ptr(value)) };
        let reference = scope.isolate_reference().unwrap();
        let port: Port<Vec<u8>> = unsafe { Port::from_runtime(reference, PortId(64)) };
        std::thread::spawn(move || port.clone().post(vec![1, 2, 3]))
            .join()
            .unwrap();
    }
    iso.drain();
}

#[test]
fn opaque_checks_type_mutates_and_drops_once() {
    struct Count(Rc<Cell<usize>>);
    impl Drop for Count {
        fn drop(&mut self) {
            self.0.set(self.0.get() + 1);
        }
    }
    let drops = Rc::new(Cell::new(0));
    {
        let iso = TestIsolate::new();
        let mut context = iso.context();
        let mut scope = context.scope().unwrap();
        let native = Opaque::new(&scope, Count(drops.clone())).unwrap();
        assert!(native.erase().downcast::<Opaque<Count>>().is_ok());
        match native.erase().downcast::<Opaque<u8>>() {
            Err(Error::Type { expected, actual }) => {
                assert!(expected.contains("u8"));
                assert!(actual.contains("Count"));
            }
            _ => panic!("wrong Rust type must fail"),
        }
        assert!(native.erase().downcast::<Function<(), ()>>().is_err());
        assert_eq!(native.get(&scope).unwrap().0.get(), 0);
        let number = Opaque::new(&scope, 7u8).unwrap();
        *number.get_mut(&mut scope).unwrap() = 8;
        assert_eq!(number.cloned(&scope).unwrap(), 8);
    }
    assert_eq!(drops.get(), 1);
}

#[test]
fn function_signatures_arguments_results_and_panics() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let mut scope = context.scope().unwrap();
    let f = Function::new(&scope, |(a, b): (f64, f64)| Ok(a + b)).unwrap();
    assert_eq!(f.call(&mut scope, (2.0, 3.0)).unwrap(), 5.0);
    assert!(f.erase().downcast::<Function<(f64, f64), f64>>().is_ok());
    assert!(f.erase().downcast::<Function<bool, f64>>().is_err());
    assert!(f.erase().downcast::<Opaque<u8>>().is_err());
    let text = Function::new(&scope, |s: std::string::String| Ok(format!("{s}😀"))).unwrap();
    assert_eq!(text.call(&mut scope, "中".into()).unwrap(), "中😀");
    let bytes = Function::new(&scope, |mut b: Vec<u8>| {
        b.push(255);
        Ok(b)
    })
    .unwrap();
    assert_eq!(bytes.call(&mut scope, vec![0, 1]).unwrap(), vec![0, 1, 255]);
    let panic = Function::<(), ()>::new(&scope, |()| panic!("native panic")).unwrap();
    assert!(panic.call(&mut scope, ()).is_err());
    let other = TestIsolate::new();
    let mut context2 = other.context();
    assert!(matches!(
        f.call(&mut context2.scope().unwrap(), (1.0, 1.0)),
        Err(Error::WrongScope)
    ));
}

#[test]
fn function_exception_keeps_original_object() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let mut scope = context.scope().unwrap();
    let exception = String::new(&scope, "original exception").unwrap().erase();
    let root = exception.pin().unwrap().into_send().unwrap();
    let f = Function::<(), ()>::new(&scope, move |()| Err(Error::Exception(root.clone()))).unwrap();
    let Error::Exception(error) = f.call(&mut scope, ()).unwrap_err() else {
        panic!("exception lost")
    };
    assert_eq!(probe::root_value(&error.get(&scope).unwrap()), probe::root_value(&exception));
    assert_eq!(
        error
            .get(&scope)
            .unwrap()
            .downcast::<String>()
            .unwrap()
            .to_str()
            .unwrap(),
        "original exception"
    );
}

#[test]
fn caught_exception_is_taken_out_of_pending_slot() {
    // Reading an exception thrown by a call must work like a TS `catch`:
    // the pending slot is cleared, so the Rust pin is the only owner left whether Rust
    // swallows or re-raises it. 1-count protocol: the slot's count moves into the
    // pin; nothing else is released (an extra release was a use-after-free for a TS throw).
    let mut iso = TestIsolate::new();
    let mut context = iso.context();
    let mut scope = context.scope().unwrap();
    let exception = String::new(&scope, "swallowed").unwrap().erase();
    let root = exception.pin().unwrap().into_send().unwrap();
    let f = Function::<(), ()>::new(&scope, move |()| Err(Error::Exception(root.clone()))).unwrap();
    let before_call = count(probe::root_value(&exception));
    let Error::Exception(error) = f.call(&mut scope, ()).unwrap_err() else {
        panic!("exception lost")
    };
    assert_eq!(unsafe { abi::lithrt_isolate_exception(iso.raw) }, abi::VAL_HOLE, "pending slot still holds the caught value");
    assert_eq!(count(probe::root_value(&exception)), before_call + 1);
    assert_eq!(probe::root_value(&error.get(&scope).unwrap()), probe::root_value(&exception));
    drop(error);
    // A call that returns normally afterwards leaves nothing behind either.
    let ok = Function::<(), ()>::new(&scope, |()| Ok(())).unwrap();
    ok.call(&mut scope, ()).unwrap();
    assert_eq!(unsafe { abi::lithrt_isolate_exception(iso.raw) }, abi::VAL_HOLE);
    iso.drain();
    assert_eq!(count(probe::root_value(&exception)), before_call);
}

#[test]
fn status_errors_have_readable_messages() {
    // A bare status is raised into TS as an Error whose message is this text, never
    // the Debug form `Status(Status(1))`.
    assert_eq!(
        Error::Status(abi::STATUS_EXCEPTION).to_string(),
        "runtime operation failed with an exception"
    );
    assert_eq!(Error::Status(abi::STATUS_CLOSED).to_string(), "isolate or port is closed");
    assert_eq!(Error::Status(abi::Status(99)).to_string(), "unknown runtime status");
    for code in 0..8 {
        assert!(!Error::Status(abi::Status(code)).to_string().contains("Status("));
    }
}

#[test]
fn pin_from_another_live_isolate_reports_wrong_scope() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let scope = context.scope().unwrap();
    let pin = String::new(&scope, "foreign").unwrap().pin().unwrap().into_send().unwrap();
    let other = TestIsolate::new();
    let mut other_context = other.context();
    let other_scope = other_context.scope().unwrap();
    assert!(matches!(pin.get(&other_scope), Err(Error::WrongScope)));
}

#[test]
fn isolate_pins_outlive_context_and_release_on_owner() {
    let mut iso = TestIsolate::new();
    let pin = {
        let mut context = iso.context();
        let scope = context.scope().unwrap();
        String::new(&scope, "durable").unwrap().pin().unwrap()
    };
    let mut context = iso.context();
    let scope = context.scope().unwrap();
    assert_eq!(pin.get(&scope).unwrap().to_str().unwrap(), "durable");
    let guard = pin.get(&scope).unwrap();
    let raw = probe::root_value(&guard);
    let send = pin.into_send().unwrap();
    drop(scope);
    std::thread::spawn(move || drop(send.clone()))
        .join()
        .unwrap();
    assert_eq!(count(raw), 2);
    iso.drain();
    assert_eq!(count(raw), 1);
    drop(guard);
    let stale = {
        let mut context = iso.context();
        let scope = context.scope().unwrap();
        String::new(&scope, "shutdown")
            .unwrap()
            .pin()
            .unwrap()
            .into_send()
            .unwrap()
    };
    drop(iso);
    let other = TestIsolate::new();
    let mut other_context = other.context();
    assert!(matches!(
        stale.get(&other_context.scope().unwrap()),
        Err(Error::ClosedScope)
    ));
    std::thread::spawn(move || drop(stale)).join().unwrap();
}

#[test]
fn port_once_unref_cancel_and_late_post() {
    let mut iso = TestIsolate::new();
    let received = Rc::new(RefCell::new(vec![]));
    let port = {
        let mut context = iso.context();
        let scope = context.scope().unwrap();
        let out = received.clone();
        let port = Port::<Vec<u8>>::once_value(&scope, move |_, bytes, _| {
            out.borrow_mut().push(bytes?);
            Ok(())
        })
        .unwrap();
        port.unref(&scope).unwrap();
        assert_eq!(unsafe { (*iso.raw.cast::<Isolate>()).scheduler.ports.keep_alive() }, 0);
        port
    };
    let other = TestIsolate::new();
    let mut context = other.context();
    assert!(matches!(
        port.unref(&context.scope().unwrap()),
        Err(Error::WrongScope)
    ));
    drop(other);
    let cloned = port.clone();
    std::thread::spawn(move || {
        cloned.post(vec![1, 2]);
        cloned.post(vec![3]);
    })
    .join()
    .unwrap();
    iso.drain();
    assert_eq!(*received.borrow(), vec![vec![1, 2]]);
    let cancelled = Rc::new(Cell::new(false));
    {
        let mut context = iso.context();
        let scope = context.scope().unwrap();
        let flag = cancelled.clone();
        let p = Port::<Immediate>::once_value(&scope, move |_, result, _| {
            flag.set(matches!(result, Err(Error::Status(abi::STATUS_CANCELLED))));
            Ok(())
        })
        .unwrap();
        p.cancel();
    }
    iso.drain();
    assert!(cancelled.get());
    drop(iso);
    port.post(vec![9]); // Closed runtime still consumes the payload.
}

struct WakeCount(AtomicUsize);
impl std::task::Wake for WakeCount {
    fn wake(self: Arc<Self>) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}
fn poll<F: std::future::Future>(
    future: std::pin::Pin<&mut F>,
    wake: &Arc<WakeCount>,
) -> std::task::Poll<F::Output> {
    let waker = std::task::Waker::from(wake.clone());
    future.poll(&mut std::task::Context::from_waker(&waker))
}
#[test]
fn async_function_port_adapter_wakes_cancels_and_closes() {
    let mut iso = TestIsolate::new();
    let calls = Rc::new(Cell::new(0));
    let function = {
        let mut context = iso.context();
        let scope = context.scope().unwrap();
        let calls = calls.clone();
        Function::new(&scope, move |v: f64| {
            calls.set(calls.get() + 1);
            Ok(v * 2.0)
        })
        .unwrap()
        .pin()
        .unwrap()
        .into_send()
        .unwrap()
    };
    let wake = Arc::new(WakeCount(AtomicUsize::new(0)));
    let send = function.clone();
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (resume_tx, resume_rx) = std::sync::mpsc::channel();
    let wake2 = wake.clone();
    let worker = std::thread::spawn(move || {
        let mut future = Box::pin(send.call_async(21.0));
        assert!(poll(future.as_mut(), &wake2).is_pending());
        started_tx.send(()).unwrap();
        resume_rx.recv().unwrap();
        assert!(matches!(
            poll(future.as_mut(), &wake2),
            std::task::Poll::Ready(Ok(42.0))
        ));
    });
    started_rx.recv().unwrap();
    assert_eq!(calls.get(), 0);
    iso.drain();
    assert_eq!(calls.get(), 1);
    assert_eq!(wake.0.load(Ordering::SeqCst), 1);
    resume_tx.send(()).unwrap();
    worker.join().unwrap();
    let mut cancelled = Box::pin(function.call_async(1.0));
    assert!(poll(cancelled.as_mut(), &wake).is_pending());
    drop(cancelled);
    iso.drain();
    assert_eq!(calls.get(), 1);
    let mut pending = Box::pin(function.call_async(9.0));
    assert!(poll(pending.as_mut(), &wake).is_pending());
    drop(iso);
    assert!(matches!(
        poll(pending.as_mut(), &wake),
        std::task::Poll::Ready(Err(Error::ClosedScope))
    ));
    let mut closed = Box::pin(function.call_async(8.0));
    assert!(matches!(
        poll(closed.as_mut(), &wake),
        std::task::Poll::Ready(Err(Error::ClosedScope))
    ));
}

#[test]
fn async_exception_preserves_identity_across_threads() {
    let mut iso = TestIsolate::new();
    let (function, original) = {
        let mut context = iso.context();
        let scope = context.scope().unwrap();
        let exception = String::new(&scope, "async exception").unwrap().erase();
        let original = probe::root_value(&exception);
        let error = exception.pin().unwrap().into_send().unwrap();
        let function =
            Function::<(), ()>::new(&scope, move |()| Err(Error::Exception(error.clone())))
                .unwrap()
                .pin()
                .unwrap()
                .into_send()
                .unwrap();
        (function, original)
    };
    let wake = Arc::new(WakeCount(AtomicUsize::new(0)));
    let mut future = Box::pin(function.call_async(()));
    assert!(poll(future.as_mut(), &wake).is_pending());
    iso.drain();
    let std::task::Poll::Ready(Err(Error::Exception(error))) = poll(future.as_mut(), &wake) else {
        panic!("async exception must retain its original object")
    };
    let error = std::thread::spawn(move || error).join().unwrap();
    let mut context = iso.context();
    let scope = context.scope().unwrap();
    assert_eq!(probe::root_value(&error.get(&scope).unwrap()), original);
}

#[test]
fn function_downcast_accepts_js_closures_and_balances_call_pins() {
    let mut iso = TestIsolate::new();
    let mut context = iso.context();
    let mut scope = context.scope().unwrap();
    unsafe extern "C" fn add(
        _: *mut abi::Isolate, _: abi::ObjectPtr<abi::ClosureObject>, _: abi::Value,
        args: *const abi::Value, argc: u32,
    ) -> abi::Value {
        if argc != 2 { return abi::VAL_UNDEFINED; }
        let [Some(Immediate::Number(a)), Some(Immediate::Number(b))] =
            [probe::decode(unsafe { *args }), probe::decode(unsafe { *args.add(1) })]
        else { return abi::VAL_UNDEFINED };
        abi::Value::number(a + b)
    }
    let raw_js = unsafe {
        use lith_runtime::gc::count::{allocate_slots, Birth};
        let raw = allocate_slots(&mut (*iso.raw.cast::<Isolate>()).heap, abi::TypeId(22), 1, Birth::NoZct);
        assert!(!raw.is_null());
        std::ptr::addr_of_mut!((*raw.cast::<abi::ClosureObject<[abi::Slot; 0]>>()).code).write(add);
        abi::ObjectPtr::<abi::ClosureObject>::from_header(raw)
    };
    let js_closure: Managed<'_, Any> = probe::wrap(&scope, raw_js.value());
    let add = js_closure.downcast::<Function<(f64, f64), f64>>().unwrap();
    assert_eq!(add.call(&mut scope, (20., 22.)).unwrap(), 42.);
    assert!(js_closure.downcast::<Opaque<u8>>().is_err());

    let make_text = Function::new(&scope, |s: std::string::String| Ok(format!("{s}!"))).unwrap();
    let argument = String::new(&scope, "hello").unwrap();
    let value = probe::root_value(&argument);
    let echo = Function::<Pinned<String>, Pinned<String>>::new(&scope, Ok).unwrap();
    let before = count(value);
    let result = echo.call(&mut scope, argument.pin().unwrap()).unwrap();
    assert_eq!(probe::root_value(&result.get(&scope).unwrap()), value);
    drop(result);
    iso.drain();
    assert_eq!(count(value), before);
    assert_eq!(make_text.call(&mut scope, "hello".into()).unwrap(), "hello!");
}

#[test]
fn entry_arguments_are_borrowed_without_pins_or_allocation() {
    // Entry arguments are rooted by the compiled caller's argument array, so
    // decoding them must take no GC pin; only an explicit pin() takes a lease.
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let scope = context.scope().unwrap();
    let text = String::new(&scope, "argument").unwrap();
    let raw = [probe::root_value(&text), probe::raw(Immediate::Number(7.))];
    let before = count(probe::root_value(&text));
    {
        let mut args = probe::args(&raw, &scope);
        assert_eq!(args.len(), 2);
        let first = args.next().unwrap();
        assert!(probe::is_local(&first));
        let alias = first.clone();
        assert!(probe::is_local(&alias));
        assert_eq!(alias.downcast::<String>().unwrap().to_str().unwrap(), "argument");
        assert_eq!(<f64 as ValueCodec>::decode(args.next().unwrap()).unwrap(), 7.);
        assert!(args.next().is_none());
        // Borrowed handles are checked against the entry scope like any other.
        probe::check(&scope, &first).unwrap();
        // A durable pin of a borrowed argument is a runtime lease, not the borrow.
        assert_eq!(count(probe::root_value(&text)), before, "no per-argument pin");
        let durable = first.downcast::<String>().unwrap().pin().unwrap();
        drop((first, alias));
        assert_eq!(count(probe::root_value(&text)), before + 1);
        // Resolving the lease later gives an ordinary pinned handle.
        assert_eq!(durable.get(&scope).unwrap().to_str().unwrap(), "argument");
    }
    // Immediates never pin and never allocate a shared root; heap results still do.
    assert!(probe::is_local(&scope.immediate(Immediate::Boolean(true))));
    assert!(probe::is_shared(&text));
}

#[test]
fn utf16_arguments_copy_inline_or_to_the_heap() {
    let iso = TestIsolate::new();
    let mut context = iso.context();
    let scope = context.scope().unwrap();
    for text in ["", "a", "é😀\u{0}", &"x".repeat(64), &"yz".repeat(40)] {
        let units: Vec<u16> = text.encode_utf16().collect();
        let value = String::from_utf16(&scope, &units).unwrap().erase();
        let arg = Utf16Arg::decode(value).unwrap();
        assert_eq!(arg.units(), &units[..], "{text:?}");
    }
    assert!(matches!(
        Utf16Arg::decode(scope.immediate(Immediate::Number(1.))),
        Err(Error::Type { .. })
    ));
    // In-place decoding: one argument reused long -> short -> error -> short.
    let mut arg = Utf16Arg::new();
    assert!(arg.units().is_empty());
    let long: Vec<u16> = "long".repeat(30).encode_utf16().collect();
    arg.decode_into(String::from_utf16(&scope, &long).unwrap().erase()).unwrap();
    assert_eq!(arg.units(), &long[..]);
    arg.decode_into(String::new(&scope, "ab").unwrap().erase()).unwrap();
    assert_eq!(arg.units(), &[97, 98]);
    assert!(arg.decode_into(scope.immediate(Immediate::Null)).is_err());
    assert!(arg.units().is_empty(), "a failed decode leaves the argument empty");
    arg.decode_into(String::new(&scope, "z").unwrap().erase()).unwrap();
    assert_eq!(arg.units(), &[122]);
}

#[test]
fn isolate_scope_state_is_recycled_only_when_unreferenced() {
    let iso = TestIsolate::new();
    let first = {
        let mut context = iso.context();
        let scope = context.scope().unwrap();
        probe::state_id(&scope)
    };
    // The released state is reused, with every field reset, by the next call scope.
    let mut kept_context = iso.context();
    let kept = {
        let scope = kept_context.scope().unwrap();
        assert_eq!(probe::state_id(&scope), first);
        String::new(&scope, "kept").unwrap()
    };
    // A handle still refers to the previous state: the next scope must be distinct,
    // so that the handle stays a foreign-scope value.
    let mut context = iso.context();
    let scope = context.scope().unwrap();
    assert_ne!(probe::state_id(&scope), first);
    assert!(matches!(probe::check(&scope, &kept), Err(Error::WrongScope)));
    // Nested scopes (TS -> native -> TS -> native) never share one state.
    let mut inner_context = iso.context();
    let inner = inner_context.scope().unwrap();
    assert!(!probe::same_state(&inner, &scope));
    let inner_id = probe::state_id(&inner);
    drop(inner);
    let mut next_context = iso.context();
    let next = next_context.scope().unwrap();
    assert_eq!(probe::state_id(&next), inner_id);
}

#[test]
fn shared_bytes_outlive_scope_and_last_release_runs_on_another_thread() {
    use lith::SharedBytes;
    let shared = SharedBytes::new(16).unwrap();
    {
        let iso = TestIsolate::new();
        let mut context = iso.context();
        let scope = context.scope().unwrap();
        // The minimal test host has no SharedArrayBuffer layout. The pin must
        // unwind on this error, leaving only the independently owned handle.
        assert!(matches!(shared.clone().encode(&scope), Err(Error::Integration(_))));
    }
    let other = shared.clone();
    shared.atomic_store_u32(0, 12, Ordering::Release).unwrap();
    assert_eq!(other.atomic_cas_u32(0, 0, 1, Ordering::SeqCst, Ordering::Acquire).unwrap(), Err(12));
    assert_eq!(other.atomic_cas_u32(0, 12, 42, Ordering::AcqRel, Ordering::Acquire).unwrap(), Ok(12));
    assert_eq!(shared.atomic_load_u32(0, Ordering::Acquire).unwrap(), 42);
    shared.write_pod_atomic(5, &[17u16, 21]).unwrap();
    let mut out = [0u16; 2];
    other.read_pod_atomic(5, &mut out).unwrap();
    assert_eq!(out, [17, 21]);
    drop(shared);
    std::thread::spawn(move || {
        assert_eq!(other.atomic_load_u32(0, Ordering::Acquire).unwrap(), 42);
        let mut bytes = [1; 6];
        other.read_snapshot(4, &mut bytes).unwrap();
        assert_eq!((bytes[0], bytes[5]), (0, 0));
    }).join().unwrap();
}

#[test]
fn shared_bytes_reject_invalid_windows_and_orderings_without_partial_writes() {
    use lith::SharedBytes;
    assert!(SharedBytes::new(usize::MAX).is_err());
    let empty = SharedBytes::new(0).unwrap();
    assert!(empty.is_empty());
    empty.read_snapshot(0, &mut []).unwrap();
    assert!(empty.atomic_load_u32(0, Ordering::Relaxed).is_err());
    let b = SharedBytes::new(8).unwrap();
    assert!(b.atomic_load_u32(1, Ordering::Acquire).is_err());
    assert!(b.atomic_load_u32(0, Ordering::Release).is_err());
    assert!(b.atomic_store_u32(4, 1, Ordering::Acquire).is_err());
    assert!(b.atomic_cas_u32(4, 0, 1, Ordering::SeqCst, Ordering::Release).is_err());
    assert!(b.write_atomic_bytes(7, &[1, 2]).is_err());
    assert!(b.read_snapshot(usize::MAX, &mut [0]).is_err());
    assert_eq!(b.atomic_load_u32(4, Ordering::SeqCst).unwrap(), 0);
}

#[test]
fn seg_wire_claim_snapshot_verify_and_reuse() {
    let slot = SharedBytes::new(128).unwrap();
    let mut data = [0_u8; 64];
    let words = [42_u32, 1, 0, 0, 0, 0, 1, 64, 3, 2, 48, 16, 0, 1, 4, 0];
    for (i, word) in words.iter().enumerate() {
        data[i * 4..i * 4 + 4].copy_from_slice(&word.to_le_bytes());
    }
    let read = |kind| slot.snapshot_segment(0, 64, 42, 1, &[(3, kind)]);
    assert!(read(SectionKind::Offsets).is_err());
    assert!(slot.publish_segment(1, &data).is_err());
    slot.publish_segment(0, &data).unwrap();
    assert!(slot.publish_segment(0, &data).is_err());
    let private = read(SectionKind::Offsets).unwrap();
    slot.publish_segment(0, &data).unwrap();
    assert!(read(SectionKind::Fixed(usize::MAX)).is_err());
    data[52] = 5;
    slot.publish_segment(0, &data).unwrap();
    assert!(read(SectionKind::Offsets).is_err());
    assert_eq!(private[52], 1);
    assert_eq!(slot.atomic_load_u32(0, Ordering::Acquire).unwrap(), 0);
}

#[test]
fn shared_bytes_partial_words_and_tails_preserve_adjacent_bytes() {
    for len in 0..=13 {
        let b = lith::SharedBytes::new(len).unwrap();
        for start in 0..=len {
            for end in start..=len {
                let mut expected = (0..len as u8).collect::<Vec<_>>();
                b.write_atomic_bytes(0, &expected).unwrap();
                expected[start..end].fill(99);
                b.write_atomic_bytes(start, &expected[start..end]).unwrap();
                let mut actual = vec![0; len];
                b.read_snapshot(0, &mut actual).unwrap();
                assert_eq!(actual, expected);
                actual.fill(0);
                b.read_snapshot(start, &mut actual[start..end]).unwrap();
                assert_eq!(&actual[start..end], &expected[start..end]);
            }
        }
    }
    let a = lith::SharedBytes::new(4).unwrap();
    let b = a.clone();
    let writer = std::thread::spawn(move || {
        for i in 0..10000 {
            b.atomic_store_u32(0, if i % 2 == 0 { u32::MAX } else { 0 }, Ordering::Relaxed).unwrap();
        }
    });
    for _ in 0..10000 {
        let mut snapshot = [0; 4];
        a.read_snapshot(0, &mut snapshot).unwrap();
        assert!(snapshot == [0; 4] || snapshot == [255; 4]);
    }
    writer.join().unwrap();
}



const SW_SCHEMA: [(u32, SectionKind); 1] = [(3, SectionKind::Fixed(4))];

/// header(48) + 4-byte section at 48, total = 56 unless padded further.
fn sw_packet(total: usize) -> Vec<u8> {
    let mut d = vec![0u8; total];
    let words = [42_u32, 1, 0, 0, 0, 0, 1, total as u32, 3, 1, 48, 4];
    for (i, w) in words.iter().enumerate() { d[i * 4..i * 4 + 4].copy_from_slice(&w.to_le_bytes()); }
    d
}
fn sw_read(slot: &SharedBytes, len: usize, scrub: bool) -> (Option<Vec<u8>>, usize) {
    seg_wire_touched_take();
    let r = if scrub { slot.snapshot_segment_scrubbed(0, len, 42, 1, &SW_SCHEMA).ok() }
        else { slot.snapshot_segment(0, len, 42, 1, &SW_SCHEMA).ok() };
    (r, seg_wire_touched_take())
}
fn sw_dump(slot: &SharedBytes, n: usize) -> Vec<u8> {
    let mut v = vec![0; n];
    slot.read_snapshot(64, &mut v).unwrap();
    v
}

#[test]
fn small_commit_in_large_slot_touches_only_total_bytes() {
    let slot = SharedBytes::new(64 + 65536).unwrap();
    let mut p = sw_packet(200);
    p[199] = 7;
    slot.publish_segment(0, &p).unwrap();
    slot.write_atomic_bytes(64 + 200, &[0xAA; 64]).unwrap();
    let (r, bytes) = sw_read(&slot, 65536, true);
    let got = r.unwrap();
    assert_eq!(got, p);
    assert_eq!(got.capacity(), 200);
    // 200 B read (header + payload) + 200 B scrubbed; never 64 KiB.
    assert_eq!(bytes, 400);
    let after = sw_dump(&slot, 264);
    assert!(after[..200].iter().all(|b| *b == 0));
    assert!(after[200..].iter().all(|b| *b == 0xAA), "scrub must not reach past total_bytes");
}

#[test]
fn corrupt_or_oversized_total_is_rejected_and_slot_scrubbed() {
    for total in [0_usize, 47, 65537, usize::MAX >> 33] {
        let slot = SharedBytes::new(64 + 65536).unwrap();
        let mut p = sw_packet(200);
        p[28..32].copy_from_slice(&(total as u32).to_le_bytes());
        slot.publish_segment(0, &p).unwrap();
        slot.write_atomic_bytes(64 + 60000, &[0xAA; 16]).unwrap();
        let (r, bytes) = sw_read(&slot, 65536, true);
        assert!(r.is_none(), "total {total}");
        assert!(bytes <= 48 + 65536);
        assert!(sw_dump(&slot, 65536).iter().all(|b| *b == 0), "total {total}");
        assert_eq!(slot.atomic_load_u32(0, Ordering::Acquire).unwrap(), 0);
    }
}

#[test]
fn corrupt_body_with_valid_total_is_rejected_and_scrubbed() {
    let slot = SharedBytes::new(64 + 4096).unwrap();
    let mut p = sw_packet(200);
    p[40..44].copy_from_slice(&1_u32.to_le_bytes()); // section start < header end
    slot.publish_segment(0, &p).unwrap();
    assert!(sw_read(&slot, 4096, true).0.is_none());
    assert!(sw_dump(&slot, 4096).iter().all(|b| *b == 0));
}

#[test]
fn multi_chunk_packets_each_keep_their_own_size() {
    let slot = SharedBytes::new(64 + 8192).unwrap();
    let mut pending = Vec::new();
    for total in [56_usize, 5000, 200] {
        let p = sw_packet(total);
        slot.publish_segment(0, &p).unwrap();
        let (r, bytes) = sw_read(&slot, 8192, true);
        let got = r.unwrap();
        assert_eq!(bytes, 2 * total);
        assert_eq!((got.capacity(), got.len()), (total, total));
        pending.push((p, got));
        assert!(sw_dump(&slot, 8192).iter().all(|b| *b == 0));
    }
    assert!(pending.iter().all(|(p, g)| p == g));
}
