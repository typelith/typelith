//! Explicit api-tests integration uses real symbols without changing default features.
use crate::{
    isolate::scheduling::{ProgramVtable, Session},
    scheduler::run::Host,
};
use lith_core::kernel::{self as api, CallContext, Function, Immediate, Opaque, Port};
use parking_lot::Mutex;
use std::{
    cell::Cell,
    future::Future,
    pin::pin,
    ptr::NonNull,
    rc::Rc,
    sync::Arc,
    task::{Context, Poll, Waker},
    vec,
    vec::Vec,
};
pub(super) fn context() -> CallContext {
    unsafe { CallContext::from_runtime(NonNull::new(lith_abi::lithrt_isolate_current()).unwrap()) }
}
fn drain(session: &mut Session) {
    session.controls();
    while let Some(status) = session.macrotask(u64::MAX) {
        assert_eq!(status, lith_abi::STATUS_OK);
    }
    session.controls();
}
#[test]
fn opaque_real_heap_downcast_mutation_and_unique_drop() {
    struct Resource(Rc<Cell<u32>>);
    impl Drop for Resource {
        fn drop(&mut self) {
            self.0.set(self.0.get() + 1);
        }
    }
    let drops = Rc::new(Cell::new(0));
    let session = Session::new(0, vec![]).unwrap();
    let mut cx = context();
    let scope = cx.scope().unwrap();
    let value = Opaque::new(&scope, Resource(drops.clone())).unwrap();
    let alias = value.erase();
    assert!(matches!(
        alias.downcast::<Opaque<u64>>(),
        Err(api::Error::Type { .. })
    ));
    assert_eq!(value.get(&scope).unwrap().0.get(), 0);
    drop(scope);
    drop(value);
    assert_eq!(drops.get(), 0);
    drop(alias);
    drop(session);
    assert_eq!(drops.get(), 1);
    let _session = Session::new(0, vec![]).unwrap();
    let mut cx = context();
    let mut scope = cx.scope().unwrap();
    let value = Opaque::new(&scope, 40u32).unwrap();
    *value.get_mut(&mut scope).unwrap() += 2;
    assert_eq!(*value.get(&scope).unwrap(), 42);
}
#[test]
fn native_function_calls_and_panic_stays_inside_boundary() {
    let _session = Session::new(0, vec![]).unwrap();
    let mut context = context();
    let mut scope = context.scope().unwrap();
    let f = Function::<(f64, f64), f64>::new(&scope, |(a, b)| Ok(a + b)).unwrap();
    assert_eq!(f.call(&mut scope, (20., 22.)).unwrap(), 42.);
    assert!(f.erase().downcast::<Function<f64, f64>>().is_err());
    let text =
        Function::<(), std::string::String>::new(&scope, |()| Ok("real heap".into())).unwrap();
    assert_eq!(text.call(&mut scope, ()).unwrap(), "real heap");
    let panic = Function::<(), ()>::new(&scope, |()| panic!("contained")).unwrap();
    assert!(matches!(
        panic.call(&mut scope, ()),
        Err(api::Error::Exception(_))
    ));
    assert_eq!(f.call(&mut scope, (1., 2.)).unwrap(), 3.);
}
#[test]
fn thrown_undefined_survives_the_native_boundary() {
    use lith_abi::*;
    let _session = Session::new(0, vec![]).unwrap();
    let mut context = context();
    let mut scope = context.scope().unwrap();
    // Compiled code threw `undefined` and the native reports the bare exception status:
    // the boundary must keep that pending value, not mistake it for "no exception" and
    // replace it with a generic Error.
    let f = Function::<(), ()>::new(&scope, |()| {
        unsafe { lithrt_isolate_set_exception(lithrt_isolate_current(), VAL_UNDEFINED) };
        Err(api::Error::Status(STATUS_EXCEPTION))
    })
    .unwrap();
    let iso = unsafe { lithrt_isolate_current() };
    assert_eq!(unsafe { lithrt_isolate_exception(iso) }, VAL_HOLE);
    // Through the safe API the caught value is `undefined` and the slot is cleared.
    let Err(api::Error::Exception(error)) = f.call(&mut scope, ()) else {
        panic!("thrown undefined lost")
    };
    assert_eq!(error.get(&scope).unwrap().immediate().unwrap(), Some(api::Immediate::Undefined));
    assert_eq!(unsafe { lithrt_isolate_exception(iso) }, VAL_HOLE);
}
#[test]
fn original_exception_and_pin_shutdown() {
    let session = Session::new(0, vec![]).unwrap();
    let mut context = context();
    let mut scope = context.scope().unwrap();
    let marker = Opaque::new(&scope, 42u32).unwrap();
    let pin = marker.erase().pin().unwrap().into_send().unwrap();
    let pin2 = pin.clone();
    let fail = Function::<(), ()>::new(&scope, move |()| Err(api::Error::Exception(pin2.clone())))
        .unwrap();
    let Err(api::Error::Exception(e)) = fail.call(&mut scope, ()) else {
        panic!("missing exception")
    };
    assert_eq!(
        *e.get(&scope)
            .unwrap()
            .downcast::<Opaque<u32>>()
            .unwrap()
            .get(&scope)
            .unwrap(),
        42
    );
    drop(fail);
    drop(marker);
    drop(scope);
    drop(session);
    let _other = Session::new(0, vec![]).unwrap();
    let mut context = self::context();
    let scope = context.scope().unwrap();
    assert!(matches!(pin.get(&scope), Err(api::Error::ClosedScope)));
    std::thread::spawn(move || {
        drop(pin);
        drop(e);
    })
    .join()
    .unwrap();
}
#[test]
fn owned_once_drops_losers_before_drain_and_never_refills() {
    let mut session = Session::new(0, vec![]).unwrap();
    let calls = Rc::new(Cell::new(0));
    let seen = calls.clone();
    let port = {
        let mut ctx = context();
        let scope = ctx.scope().unwrap();
        Port::<Arc<u32>>::once_value(&scope, move |_, value, control| {
            assert_eq!(*value?, 7);
            seen.set(seen.get() + 1);
            let late = Arc::new(9);
            control.post(late.clone());
            assert_eq!(Arc::strong_count(&late), 1);
            Ok(())
        }).unwrap()
    };
    let loser = Arc::new(8);
    port.post(Arc::new(7));
    port.clone().post(loser.clone());
    assert_eq!(Arc::strong_count(&loser), 1);
    drain(&mut session);
    assert_eq!(calls.get(), 1);
}

#[test]
fn port_posts_bytes_once_and_cancellation_on_owner() {
    let mut session = Session::new(0, vec![]).unwrap();
    let values = Arc::new(Mutex::new(vec![]));
    let copy = values.clone();
    let port = {
        let mut context = context();
        let scope = context.scope().unwrap();
        Port::<Vec<u8>>::once_value(&scope, move |_, data, _| {
            copy.lock().push(data?);
            Ok(())
        })
        .unwrap()
    };
    std::thread::spawn(move || {
        port.post(vec![0, 128, 255]);
        port.post(vec![9]);
    })
    .join()
    .unwrap();
    drain(&mut session);
    assert_eq!(*values.lock(), vec![vec![0, 128, 255]]);
    let status = Rc::new(Cell::new(lith_abi::STATUS_OK));
    let copy = status.clone();
    let mut context = context();
    let scope = context.scope().unwrap();
    let port = Port::<Immediate>::once_value(&scope, move |_, result, _| {
        let Err(api::Error::Status(status)) = result else { panic!("expected cancellation") };
        copy.set(status);
        Ok(())
    }).unwrap();
    port.cancel();
    drop(scope);
    drain(&mut session);
    assert_eq!(status.get(), lith_abi::STATUS_CANCELLED);
    drop(session);
    port.post(Immediate::Number(1.));
}
#[test]
fn async_dispatch_moves_detached_task_and_shutdown_resolves_receiver() {
    let mut session = Session::new(0, vec![]).unwrap();
    let f = {
        let mut context = context();
        let scope = context.scope().unwrap();
        Function::<f64, f64>::new(&scope, |n| Ok(n + 1.))
            .unwrap()
            .pin()
            .unwrap()
            .into_send()
            .unwrap()
    };
    let mut future = pin!(f.call_async(41.));
    let mut cx = Context::from_waker(Waker::noop());
    assert!(future.as_mut().poll(&mut cx).is_pending());
    drain(&mut session);
    assert!(matches!(
        future.as_mut().poll(&mut cx),
        Poll::Ready(Ok(42.))
    ));
    drop(session);
    let mut future = pin!(f.call_async(0.));
    assert!(matches!(
        future.as_mut().poll(&mut cx),
        Poll::Ready(Err(api::Error::ClosedScope))
    ));
}
#[test]
fn bytes_block_copies_cover_inline_owned_and_external_storage() {
    let _session = Session::new(0, vec![]).unwrap();
    let mut cx = context();
    let mut scope = cx.scope().unwrap();
    // 128 bytes stay inline in the object; 129+ and 1 MiB use owned blocks; from_vec is external.
    for n in [0usize, 1, 128, 129, 1 << 20] {
        let data: Vec<u8> = (0..n).map(|i| (i * 31 + 7) as u8).collect();
        let bytes = api::Bytes::new(&scope, &data).unwrap();
        assert_eq!(bytes.to_vec().unwrap(), data);
        let owned = data.clone();
        let address = owned.as_ptr();
        let external = api::Bytes::from_vec(&scope, owned).unwrap();
        assert_eq!(external.to_vec().unwrap(), data);
        let arg = api::BytesArg::decode(external.erase()).unwrap();
        assert_eq!(arg.len(), n);
        assert_eq!(arg.slice(&scope).unwrap(), &data[..]);
        if n != 0 {
            assert_ne!(arg.slice(&scope).unwrap().as_ptr(), address, "snapshot must be independent");
            arg.with_read(&scope, |window| assert_eq!(window.as_ptr(), address, "Vec storage was copied")).unwrap();
            let copied = arg.to_vec().unwrap();
            assert_ne!(copied.as_ptr(), address, "owned snapshot must not alias the slice");
        }
        assert_eq!(arg.to_vec().unwrap(), data);
        if n >= 4 {
            bytes.write(&mut scope, n - 4, &[1, 2, 3, 4]).unwrap();
            let mut tail = [0; 4];
            bytes.read(n - 4, &mut tail).unwrap();
            assert_eq!(tail, [1, 2, 3, 4]);
            assert_eq!(bytes.get(n - 1).unwrap(), Some(4));
        }
        // Out-of-range windows fail without touching memory.
        assert!(bytes.write(&mut scope, n, &[0]).is_err());
        assert!(bytes.read(n.saturating_sub(1), &mut [0; 2]).is_err());
        assert!(bytes.write(&mut scope, usize::MAX, &[0]).is_err());
        bytes.write(&mut scope, n, &[]).unwrap();
    }
}
#[lith::export]
fn native_add(a: u8, b: u8) -> u8 {
    a.saturating_add(b)
}
#[lith::export]
fn native_error() -> lith::Result<()> {
    Err(lith::Error::from("original message"))
}
#[test]
fn exported_symbols_call_real_kernel_and_validate_integer_inputs() {
    let _session = Session::new(0, vec![]).unwrap();
    let iso = unsafe { lith_abi::lithrt_isolate_current() };
    let mut out = lith_abi::VAL_UNDEFINED;
    unsafe {
        assert_eq!(
            __lith_native_native_add(
                iso,
                [lith_abi::Value::number(20.), lith_abi::Value::number(22.)].as_ptr(),
                2,
                &mut out
            ),
            lith_abi::STATUS_OK
        );
        assert_eq!(out.as_number(), 42.);
        assert_ne!(
            __lith_native_native_add(
                iso,
                [lith_abi::Value::number(256.), lith_abi::Value::number(0.)].as_ptr(),
                2,
                &mut out
            ),
            lith_abi::STATUS_OK
        );
        assert_ne!(
            __lith_native_native_add(
                iso,
                [lith_abi::Value::number(1.5), lith_abi::Value::number(0.)].as_ptr(),
                2,
                &mut out
            ),
            lith_abi::STATUS_OK
        );
        assert_eq!(
            __lith_native_native_add(iso, core::ptr::null(), 2, &mut out),
            lith_abi::STATUS_INVALID_ARGUMENT
        );
        assert_eq!(
            __lith_native_native_error(iso, core::ptr::null(), 0, &mut out),
            lith_abi::STATUS_EXCEPTION
        );
    }
}

std::thread_local! {
    static RESOLVED: Cell<f64> = const { Cell::new(-1.) };
    static REJECTED: std::cell::RefCell<std::string::String> = const { std::cell::RefCell::new(std::string::String::new()) };
}
#[lith::export]
fn make_resolve(scope: &mut lith::Scope<'_>) -> lith::Result<lith::Pinned<Function<f64, ()>>> {
    Function::new(scope, |value| {
        RESOLVED.set(value);
        Ok(())
    })?
    .pin()
}
#[lith::export]
fn make_reject(
    scope: &mut lith::Scope<'_>,
) -> lith::Result<lith::Pinned<Function<lith::Pinned<lith::Any>, ()>>> {
    Function::new_scoped(scope, |scope, value: lith::Pinned<lith::Any>| {
        let value = value.get(scope)?;
        let message = if let Ok(text) = value.downcast::<lith::String>() {
            text.to_str()?.into_owned()
        } else {
            let record = value.downcast::<lith::Table>()?;
            let name = record
                .get(scope, &lith::String::new(scope, "name")?)?
                .downcast::<lith::String>()?;
            assert!(["Error", "TypeError", "AbortError"].contains(&name.to_str()?.as_ref()));
            record
                .get(scope, &lith::String::new(scope, "message")?)?
                .downcast::<lith::String>()?
                .to_str()?
                .into_owned()
        };
        REJECTED.with(|out| *out.borrow_mut() = message);
        Ok(())
    })?
    .pin()
}
use lith_abi::{AsciiString, StringHeader, ObjectHeader, ObjectPtr, IMMORTAL_COUNT, TYPE_ASCII_STRING, HF_STATIC};

fn name<const N: usize>(bytes: [u8; N]) -> AsciiString<[u8; N]> {
    AsciiString {
        prefix: StringHeader {
            header: ObjectHeader {
                ref_count: IMMORTAL_COUNT,
                type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC,
            },
            length: N as u32,
            hash: 0,
        },
        bytes,
    }
}
fn strptr<const N: usize>(s: &AsciiString<[u8; N]>) -> ObjectPtr<StringHeader> {
    ObjectPtr::from_header(core::ptr::addr_of!(s.prefix.header).cast_mut())
}

// Keep the descriptor names alive for every session that uses this program.
fn with_buffer_program(run: impl FnOnce(&mut crate::test_support::Program)) {
    use crate::test_support::Program;
    use lith_abi::*;
    const V: SlotKind = SlotKind::Value;
    const F: SlotKind = SlotKind::Float64;
    const I: SlotKind = SlotKind::Int32;

    let backing = name(*b"BufferState");
    let buffer = name(*b"ArrayBuffer");
    let shared = name(*b"SharedArrayBuffer");
    let state = name(*b"TypedArrayState");
    let view = name(*b"Uint8Array");
    let mut program = Program::new();
    for (key, brand, kinds) in [
        (strptr(&backing), STD_BRAND_STD_STATE, &[V, V][..]),
        (strptr(&buffer), STD_BRAND_ARRAY_BUFFER, &[V, V]),
        (strptr(&shared), STD_BRAND_SHARED_ARRAY_BUFFER, &[V, V]),
        (strptr(&state), STD_BRAND_STD_STATE, &[V, V, V, F, F, F]),
        (strptr(&view), STD_BRAND_TYPED_ARRAY, &[V, V, V, I, I]),
    ] {
        let mut row = Program::new()._types.pop().unwrap();
        row.name = key;
        row.flags = brand << TYPE_STD_BRAND_SHIFT;
        row.slot_kinds = kinds.as_ptr();
        row.slot_count = kinds.len() as u32;
        program._types.push(row);
    }
    program.info.types = program._types.as_ptr();
    program.info.type_count = program._types.len() as u32;
    run(&mut program);
}

#[test]
fn value_codec_decodes_optional_and_direct_views() {
    use api::{ValueCodec, View};
    with_buffer_program(|program| {
        let _session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
        let mut cx = context();
        let mut scope = cx.scope().unwrap();
        let data = vec![0, 73, 255];
        let value = api::RawBytes(data.clone()).encode(&scope).unwrap();
        let optional = Option::<View<u8>>::decode(value.clone()).unwrap().unwrap();
        let direct = View::<u8>::decode(value).unwrap();
        assert_eq!(optional.to_vec(&mut scope).unwrap(), data);
        assert_eq!(direct.to_vec(&mut scope).unwrap(), data);
    });
}

#[test]
fn shared_byte_result_uses_the_checked_layout_and_aliases_the_block() {
    use api::{SharedBytes, ValueCodec};
    with_buffer_program(|program| {
        let shared = SharedBytes::new(16).unwrap();
        for valid in [true, false] {
            if !valid {
                let row = program._types.iter_mut().find(|ty|
                    ty.flags >> lith_abi::TYPE_STD_BRAND_SHIFT == lith_abi::STD_BRAND_SHARED_ARRAY_BUFFER
                ).unwrap();
                row.slot_count -= 1;
            }
            let _session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
            let mut cx = context();
            let scope = cx.scope().unwrap();
            let encoded = shared.clone().encode(&scope);
            if valid {
                let alias = SharedBytes::decode(encoded.unwrap()).unwrap();
                alias.write_atomic_bytes(3, &[1, 2, 3]).unwrap();
                let mut window = [0; 3];
                shared.read_snapshot(3, &mut window).unwrap();
                assert_eq!(window, [1, 2, 3]);
            } else {
                assert!(matches!(encoded, Err(api::Error::Integration(_))));
            }
        }
    });
}

#[test]
fn native_byte_result_keeps_the_vec_allocation_and_checks_layout() {
    with_buffer_program(|program| {
        for valid in [true, false] {
            if !valid {
                program._types.last_mut().unwrap().slot_count -= 1;
            }
            let _session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
            let mut cx = context();
            let scope = cx.scope().unwrap();
            let data = vec![73u8; 1 << 20];
            let ptr = data.as_ptr();
            let result = api::ValueCodec::encode(api::RawBytes(data), &scope);
            if valid {
                let arg = api::BytesArg::decode(result.unwrap()).unwrap();
                arg.with_read(&scope, |slice| {
                    assert_eq!(slice.len(), 1 << 20);
                    assert_eq!(slice.as_ptr(), ptr);
                    assert_eq!(slice[0], 73);
                }).unwrap();
            } else {
                assert!(matches!(result, Err(api::Error::Integration(_))));
            }
        }
    });
}

#[test]
fn async_uses_static_completion_and_once_mailbox_port() {
    use crate::{gc::count, isolate::Isolate, test_support::Program};
    use lith_abi::*;
    unsafe extern "C" fn settle(
        iso: *mut lith_abi::Isolate, promise: Value, value: Value, reject: Value,
    ) -> Value {
        if promise == VAL_UNDEFINED {
            return *(*iso.cast::<Isolate>()).globals.0.add(1).cast::<Value>();
        }
        let slots = promise.as_ptr::<ObjectHeader>().add(1).cast::<Value>();
        let callback = *slots.add(if reject == VAL_TRUE { 2 } else { 1 });
        let mut out = VAL_UNDEFINED;
        if lithrt_call(iso, ObjectPtr::from_header(callback.as_ptr::<ObjectHeader>()),
            &value, 1, &mut out) == STATUS_OK { out } else { VAL_EXCEPTION }
    }
    let kinds = [SlotKind::Value; 3];
    let mut program = Program::new();
    program._types[22].slot_count = 3;
    program._types[22].slot_kinds = kinds.as_ptr();
    for mode in 0..3 {
        RESOLVED.set(-1.);
        REJECTED.with(|v| v.borrow_mut().clear());
        let mut session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
        let iso = unsafe { lithrt_isolate_current() };
        unsafe {
            let cap = count::allocate_slots(
                &mut (*iso.cast::<Isolate>()).heap,
                TypeId(22),
                3,
                count::Birth::Normal,
            );
            let slots = cap.add(1).cast::<Value>();
            slots.write(Value::from_ptr(cap));
            count::retain(Value::from_ptr(cap));
            let mut resolve = VAL_UNDEFINED;
            let mut reject = VAL_UNDEFINED;
            assert_eq!(
                __lith_native_make_resolve(iso, core::ptr::null(), 0, &mut resolve),
                STATUS_OK
            );
            count::retain(resolve);
            slots.add(1).write(resolve);
            assert_eq!(
                __lith_native_make_reject(iso, core::ptr::null(), 0, &mut reject),
                STATUS_OK
            );
            count::retain(reject);
            slots.add(2).write(reject);
            count::retain(Value::from_ptr(cap));
            (*iso.cast::<Isolate>())
                .globals
                .0
                .add(1)
                .cast::<Value>()
                .write(Value::from_ptr(cap));
        }
        {
            let mut context = context();
            let mut scope = context.scope().unwrap();
            let completion = unsafe { api::StaticCompletion::new(settle, None) };
            let function = Function::<f64, f64>::new_async(&scope, completion, move |n| async move {
                match mode {
                    0 => Ok(n + 1.),
                    1 => Err(api::Error::Message("rejected".into())),
                    _ => panic!("future panic"),
                }
            })
            .unwrap();
            let promise = function.call(&mut scope, 41.).unwrap();
            assert!(promise.get(&scope).is_ok());
        }
        assert_eq!(crate::scheduler::run::run(&mut session), 0);
        if mode == 0 {
            assert_eq!(RESOLVED.get(), 42.);
        } else {
            REJECTED.with(|v| {
                assert!(v
                    .borrow()
                    .contains(if mode == 1 { "rejected" } else { "panic" }))
            });
        }
    }
}

#[test]
fn persistent_port_repeats_unref_and_close_discards_late_messages() {
    let mut session = Session::new(0, vec![]).unwrap();
    let count = Rc::new(Cell::new(0));
    let target = count.clone();
    let mut context = context();
    let scope = context.scope().unwrap();
    let port = Port::<Immediate>::values(&scope, move |_, value, _| {
        value?;
        target.set(target.get() + 1);
        Ok(())
    }).unwrap();
    port.unref(&scope).unwrap();
    port.post(Immediate::Number(1.));
    port.post(Immediate::Number(2.));
    drain(&mut session);
    assert_eq!(count.get(), 2);
    port.close(&scope).unwrap();
    port.post(Immediate::Number(3.));
    drain(&mut session);
    assert_eq!(count.get(), 2);
}

#[lith::class]
#[repr(C)]
struct NativeCounter {
    pub count: u32,
    pub target: lith::Pinned<lith::Any>,
    drops: Rc<Cell<u32>>,
}
impl Drop for NativeCounter {
    fn drop(&mut self) {
        self.drops.set(self.drops.get() + 1);
    }
}
#[lith::methods]
impl NativeCounter {
    #[lith(constructor)]
    pub fn new(count: u32, target: lith::Pinned<lith::Any>) -> Self {
        Self {
            count,
            target,
            drops: Rc::new(Cell::new(0)),
        }
    }
    pub fn add(&mut self, amount: u32) -> u32 {
        self.count += amount;
        self.count
    }
    pub fn read(&self) -> u32 {
        self.count
    }
}
fn native_class_name() -> lith_abi::AsciiString<[u8; 38]> {
    use lith_abi::*;
    AsciiString {
        prefix: StringHeader {
            header: ObjectHeader {
                ref_count: IMMORTAL_COUNT,
                type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC,
            },
            length: 38,
            hash: 0,
        },
        bytes: *b"lith:native:lith-runtime.NativeCounter",
    }
}
#[test]
fn class_fields_methods_setter_and_gc_cycle_are_real_native_objects() {
    use crate::{
        gc::{
            collect::{self, Strength},
            trace::CompiledTrace,
        },
        isolate::Isolate,
        test_support::Program,
    };
    use lith_abi::*;
    let name = native_class_name();
    let mut program = Program::new();
    program._types[22].kind = ObjectKind::Native;
    program._types[22].native_name =
        ObjectPtr::from_header(core::ptr::addr_of!(name.prefix.header).cast_mut());
    let mut session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
    let iso = unsafe { lithrt_isolate_current() };
    let drops = Rc::new(Cell::new(0));
    {
        let mut context = context();
        let scope = context.scope().unwrap();
        let target = lith::String::new(&scope, "kept")
            .unwrap()
            .erase()
            .pin()
            .unwrap();
        let counter = NativeCounter {
            count: 40,
            target,
            drops: drops.clone(),
        }
        .into_managed(&scope)
        .unwrap();
        assert_eq!(counter.with(&scope, |c| c.count).unwrap(), 40);
        let escaped = counter.with(&scope, |c| c.target.clone()).unwrap();
        assert_eq!(
            escaped
                .get(&scope)
                .unwrap()
                .downcast::<lith::String>()
                .unwrap()
                .to_str()
                .unwrap(),
            "kept"
        );
        let root = counter.pin().unwrap();
        // Exported methods receive the actual object, without encoding or a handle table.
        let raw = root.get(&scope).unwrap();
        let mut value = VAL_UNDEFINED;
        // Encode via a real generated export, avoiding access to private kernel representations.
        let mut counter_raw = VAL_UNDEFINED;
        CLASS_VALUE.with(|slot| *slot.borrow_mut() = Some(root.clone()));
        unsafe {
            assert_eq!(
                __lith_native_class_value(iso, core::ptr::null(), 0, &mut counter_raw),
                STATUS_OK
            );
            assert_eq!(
                __lith_native___lith_method_NativeCounter_add(
                    iso,
                    [counter_raw, Value::number(2.)].as_ptr(),
                    2,
                    &mut value
                ),
                STATUS_OK
            );
        }
        assert_eq!(value.as_number(), 42.);
        assert_eq!(counter.with(&scope, |c| c.count).unwrap(), 42);
        unsafe {
            let field = counter_raw.as_ptr::<u8>()
                .add(
                    lith_core::kernel::class::data_offset::<NativeCounter>()
                        + core::mem::offset_of!(NativeCounter, count),
                )
                .cast::<u32>();
            assert_eq!(field.read(), 42);
            field.write(43);
            assert_eq!(
                __lith_NativeCounter_set_target(
                    iso,
                    [counter_raw, counter_raw].as_ptr(),
                    2,
                    &mut value
                ),
                STATUS_OK
            );
            let mut made = VAL_UNDEFINED;
            assert_eq!(
                __lith_native___lith_method_NativeCounter_new(
                    iso,
                    [Value::number(5.), counter_raw].as_ptr(),
                    2,
                    &mut made
                ),
                STATUS_OK
            );
            assert_eq!(
                __lith_native___lith_method_NativeCounter_read(iso, [made].as_ptr(), 1, &mut value),
                STATUS_OK
            );
            assert_eq!(value.as_number(), 5.);
            // A globals object must fail before treating its first slot as a vtable.
            let globals = (*iso.cast::<Isolate>()).globals.value();
            assert_eq!(
                __lith_native___lith_method_NativeCounter_read(
                    iso,
                    [globals].as_ptr(),
                    1,
                    &mut value
                ),
                STATUS_EXCEPTION
            );
            lithrt_isolate_set_exception(iso, VAL_HOLE);
        }
        assert_eq!(counter.with(&scope, |c| c.count).unwrap(), 43);
        // Field is an owning edge, not a permanently pinned root.
        assert!(counter
            .with(&scope, |c| c.target.clone())
            .unwrap()
            .get(&scope)
            .unwrap()
            .downcast::<NativeCounter>()
            .is_ok());
        CLASS_VALUE.with(|slot| slot.borrow_mut().take());
        drop(raw);
        drop(root);
        drop(escaped);
        drop(counter);
    }
    drain(&mut session);
    unsafe {
        let heap = &mut (*iso.cast::<Isolate>()).heap;
        let trace = CompiledTrace::root(&*program.info);
        collect::collect_with_roots(
            heap,
            &trace,
            Strength::Full,
            crate::gc::roots::Roots::default(),
        );
    }
    assert_eq!(
        drops.get(),
        1,
        "self cycle must be reclaimed while isolate is still alive"
    );
}
/// `with_mut` keeps the fields embedded (no per-call lease), re-embeds only a field the closure replaced, and an
/// embedded field moved out of the object releases its count when dropped; a native class downcast compares vtables.
#[test]
fn class_with_mut_reembeds_replaced_fields_and_released_ones_are_collected() {
    use crate::{
        gc::{
            collect::{self, Strength},
            trace::CompiledTrace,
        },
        isolate::Isolate,
        test_support::Program,
    };
    use lith_abi::*;
    let name = native_class_name();
    let mut program = Program::new();
    program._types[22].kind = ObjectKind::Native;
    program._types[22].native_name =
        ObjectPtr::from_header(core::ptr::addr_of!(name.prefix.header).cast_mut());
    let mut session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
    let iso = unsafe { lithrt_isolate_current() };
    let collect_all = || unsafe {
        let heap = &mut (*iso.cast::<Isolate>()).heap;
        let trace = CompiledTrace::root(&*program.info);
        collect::collect_with_roots(heap, &trace, Strength::Full, crate::gc::roots::Roots::default());
    };
    let (first, second, outer) = (Rc::new(Cell::new(0)), Rc::new(Cell::new(0)), Rc::new(Cell::new(0)));
    {
        let mut context = context();
        let mut scope = context.scope().unwrap();
        let text = lith::String::new(&scope, "x").unwrap().erase().pin().unwrap();
        fn make<'h>(scope: &lith::Scope<'h>, drops: &Rc<Cell<u32>>, target: lith::Pinned<lith::Any>) -> lith::Managed<'h, NativeCounter> {
            NativeCounter { count: 0, target, drops: drops.clone() }.into_managed(scope).unwrap()
        }
        let a = make(&scope, &first, text.clone());
        let b = make(&scope, &second, text.clone());
        let a_pin = a.erase().pin().unwrap();
        let b_pin = b.erase().pin().unwrap();
        let holder = make(&scope, &outer, a_pin.clone());
        // vtable identity: the counter is a NativeCounter, a string is not
        assert!(holder.erase().downcast::<NativeCounter>().is_ok());
        assert!(text.get(&scope).unwrap().downcast::<NativeCounter>().is_err());
        assert_eq!(holder.with_mut(&mut scope, |c| c.add(2)).unwrap(), 2);
        // replace the field: `a` is only referenced by our handles now; the new field is embedded afterwards
        holder.with_mut(&mut scope, |c| c.target = b_pin.clone()).unwrap();
        drop((a, a_pin));
        // move an embedded field out: it keeps its count until dropped
        let moved = holder.with_mut(&mut scope, |c| std::mem::replace(&mut c.target, text.clone())).unwrap();
        drop((b, b_pin));
        // handle leases are released through the mailbox: run it before collecting
        drain(&mut session);
        collect_all();
        assert_eq!((first.get(), second.get()), (1, 0), "the replaced field was released, the moved-out one is held");
        assert!(moved.get(&scope).unwrap().downcast::<NativeCounter>().is_ok());
        drop(moved);
        drain(&mut session);
        collect_all();
        assert_eq!(second.get(), 1, "dropping the moved-out embedded field releases its count");
        assert_eq!(outer.get(), 0);
        assert_eq!(holder.with(&scope, |c| c.count).unwrap(), 2);
    }
    drain(&mut session);
    collect_all();
    assert_eq!(outer.get(), 1);
}
std::thread_local! { static CLASS_VALUE: std::cell::RefCell<Option<lith::Pinned<NativeCounter>>> = const { std::cell::RefCell::new(None) }; }
#[lith::export]
fn class_value() -> lith::Pinned<NativeCounter> {
    CLASS_VALUE.with(|slot| slot.borrow().as_ref().unwrap().clone())
}

#[lith::export]
fn post_strings(port: lith::Port<std::string::String>) {
    std::thread::spawn(move || {
        port.post("first".into());
        port.post("second".into());
        port.cancel();
    });
}
#[test]
fn export_port_parameter_posts_owned_values_from_another_thread() {
    use lith_abi::*;
    REJECTED.with(|out| out.borrow_mut().clear());
    let mut session = Session::new(0, vec![]).unwrap();
    let iso = unsafe { lithrt_isolate_current() };
    unsafe {
        let mut callback = VAL_UNDEFINED;
        let mut out = VAL_UNDEFINED;
        assert_eq!(
            __lith_native_make_reject(iso, core::ptr::null(), 0, &mut callback),
            STATUS_OK
        );
        assert_eq!(
            __lith_native_post_strings(iso, [callback].as_ptr(), 1, &mut out),
            STATUS_OK
        );
    }
    assert_eq!(crate::scheduler::run::run(&mut session), 0);
    REJECTED.with(|out| assert_eq!(&*out.borrow(), "second"));
}

std::thread_local! {
    static AWAIT_OBJECT: std::cell::RefCell<Option<lith::Pinned<lith::Any>>> = const { std::cell::RefCell::new(None) };
    static AWAIT_REJECT: Cell<bool> = const { Cell::new(false) };
}
struct AwaitNumber(f64);
impl lith::ValueCodec for AwaitNumber {
    fn encode<'h>(self, scope: &lith::Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
        AWAIT_OBJECT.with(|slot| slot.borrow().as_ref().unwrap().get(scope))
    }
    fn decode(value: lith::Managed<'_, lith::Any>) -> lith::Result<Self> {
        Ok(Self(<f64 as lith::ValueCodec>::decode(value)?))
    }
}
#[lith::export]
fn capture_await_object(value: lith::Pinned<lith::Any>) {
    AWAIT_OBJECT.with(|slot| *slot.borrow_mut() = Some(value));
}
#[lith::export]
fn call_ts_closure(
    scope: &mut lith::Scope<'_>,
    function: lith::Pinned<Function<(), ()>>,
) -> lith::Result<()> {
    function.get(scope)?.call(scope, ())
}
#[test]
fn rust_async_call_waits_for_reflected_then_and_keeps_rejection_value() {
    use crate::{gc::count, isolate::Isolate, test_support::Program};
    use lith_abi::*;
    let then = AsciiString {
        prefix: StringHeader {
            header: ObjectHeader {
                ref_count: IMMORTAL_COUNT,
                type_and_flags: TYPE_ASCII_STRING.0 | HF_STATIC,
            },
            length: 4,
            hash: 0,
        },
        bytes: *b"then",
    };
    unsafe extern "C" fn settle(
        iso: *mut lith_abi::Isolate,
        _: Value,
        args: *const Value,
        argc: u32,
        out: *mut Value,
    ) -> Status {
        assert_eq!(argc, 2);
        let callback = *args.add(if AWAIT_REJECT.get() { 1 } else { 0 });
        let status = lithrt_call(
            iso,
            ObjectPtr::from_header(callback.as_ptr::<ObjectHeader>()),
            [Value::number(42.)].as_ptr(),
            1,
            out,
        );
        if status == STATUS_OK {
            out.write(VAL_UNDEFINED);
        }
        status
    }
    let method = MethodInfo { invoke: settle };
    let members = [MemberInfo {
        accepts: None, value: Value(0), getter: None, setter: None,
        name: ObjectPtr::from_header(core::ptr::addr_of!(then.prefix.header).cast_mut()),
        slot: 0,
        flags: MEMBER_METHOD | MEMBER_REFLECT,
        method: &method,
    }];
    let mut program = Program::new();
    program._types[22].members = members.as_ptr();
    program._types[22].member_count = 1;
    for reject in [false, true] {
        AWAIT_REJECT.set(reject);
        let mut session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
        let iso = unsafe { lithrt_isolate_current() };
        unsafe {
            let p = count::allocate_slots(
                &mut (*iso.cast::<Isolate>()).heap,
                TypeId(22),
                2,
                count::Birth::Normal,
            );
            p.add(1).cast::<Value>().write(VAL_UNDEFINED);
            let mut out = VAL_UNDEFINED;
            assert_eq!(
                __lith_native_capture_await_object(iso, [Value::from_ptr(p)].as_ptr(), 1, &mut out),
                STATUS_OK
            );
        }
        let function = {
            let mut context = context();
            let scope = context.scope().unwrap();
            Function::<(), AwaitNumber>::new(&scope, |()| Ok(AwaitNumber(0.)))
                .unwrap()
                .pin()
                .unwrap()
                .into_send()
                .unwrap()
        };
        let mut future = pin!(function.call_async(()));
        let mut cx = Context::from_waker(Waker::noop());
        assert!(future.as_mut().poll(&mut cx).is_pending());
        drain(&mut session);
        match future.as_mut().poll(&mut cx) {
            Poll::Ready(Ok(AwaitNumber(n))) if !reject => assert_eq!(n, 42.),
            Poll::Ready(Err(api::Error::Exception(value))) if reject => {
                let mut context = context();
                let scope = context.scope().unwrap();
                assert_eq!(
                    value.get(&scope).unwrap().immediate().unwrap(),
                    Some(api::Immediate::Number(42.))
                );
            }
            Poll::Pending => panic!("then pending, reject={reject}"),
            Poll::Ready(Err(api::Error::Exception(value))) => {
                let mut context = context();
                let scope = context.scope().unwrap();
                let text = value
                    .get(&scope)
                    .unwrap()
                    .downcast::<api::String>()
                    .unwrap();
                panic!(
                    "then exception: {}, reject={reject}",
                    text.to_str().unwrap()
                );
            }
            Poll::Ready(Err(error)) => panic!("then failed: {error:?}, reject={reject}"),
            Poll::Ready(Ok(value)) => panic!("then unexpected value {}, reject={reject}", value.0),
        }
        AWAIT_OBJECT.with(|slot| slot.borrow_mut().take());
    }
}
#[test]
fn a_compiler_closure_is_not_downcast_as_a_rust_native_payload() {
    use crate::{gc::count, isolate::Isolate, test_support::Program};
    use lith_abi::*;
    let mut program = Program::new();
    program._types[22].kind = ObjectKind::Closure;
    let _session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
    let iso = unsafe { lithrt_isolate_current() };
    unsafe {
        let p = count::allocate_slots(
            &mut (*iso.cast::<Isolate>()).heap,
            TypeId(22),
            2,
            count::Birth::Normal,
        );
        unsafe extern "C" fn compiled(
            _: *mut lith_abi::Isolate,
            _: ObjectPtr<ClosureObject>,
            _: Value,
            _: *const Value,
            _: u32,
        ) -> Value {
            VAL_UNDEFINED
        }
        core::ptr::addr_of_mut!((*p.cast::<ClosureObject<[Slot; 0]>>()).code).write(compiled);
        let mut out = VAL_UNDEFINED;
        assert_eq!(
            __lith_native_call_ts_closure(iso, [Value::from_ptr(p)].as_ptr(), 1, &mut out),
            STATUS_OK
        );
    }
}

#[lith::export]
fn double_view(scope: &mut lith::Scope<'_>, view: lith::ViewMut<u16>) -> lith::Result<Vec<u16>> {
    let values: Vec<u16> = view.to_vec(scope)?.into_iter().map(|n| n * 2).collect();
    view.copy_from(scope, &values)?;
    Ok(values)
}

/// A `view` argument is three Values (the runtime Bytes, the byte offset, the element count) that the
/// compiler's stub reads through std; the entry checks alignment and bounds against the storage, writes go to the bytes.
#[test]
fn view_arguments_are_bytes_offset_and_count_checked_against_the_storage() {
    use crate::{gc::count, isolate::Isolate};
    use lith_abi::*;
    let _session = Session::new(0, vec![]).unwrap();
    unsafe {
        let iso = lithrt_isolate_current();
        let heap = (&mut (*iso.cast::<Isolate>()).heap as *mut crate::heap::Heap).cast();
        let bytes = lithrt_bytes_new(heap, 8, 0);
        count::retain(bytes.value());
        let little = cfg!(target_endian = "little");
        assert_eq!(super::bytes::set::<u16>(bytes.0.cast(), 2, little, 12), STATUS_OK);
        assert_eq!(super::bytes::set::<u16>(bytes.0.cast(), 4, little, 21), STATUS_OK);
        let mut out = VAL_UNDEFINED;
        let call = |offset: f64, count: f64, out: &mut Value| {
            __lith_native_double_view(iso, [bytes.value(), Value::number(offset), Value::number(count)].as_ptr(), 3, out)
        };
        assert_eq!(call(2., 2., &mut out), STATUS_OK);
        let mut value = 0;
        assert_eq!(super::bytes::get::<u16>(bytes.0.cast(), 2, little, &mut value), STATUS_OK);
        assert_eq!(value, 24);
        assert_eq!(super::bytes::get::<u16>(bytes.0.cast(), 4, little, &mut value), STATUS_OK);
        assert_eq!(value, 42);
        // misaligned, past the end, absurd: refused before anything is read or written
        for (offset, length) in [(1., 2.), (8., 1.), (2., 1e100), (-2., 1.), (2.5, 1.)] {
            assert_ne!(call(offset, length, &mut out), STATUS_OK);
            lithrt_isolate_set_exception(iso, VAL_HOLE);
            let mut value = 0;
            assert_eq!(super::bytes::get::<u16>(bytes.0.cast(), 2, little, &mut value), STATUS_OK);
            assert_eq!(value, 24);
        }
        // one Value where the entry takes three; a number where the Bytes go
        assert_eq!(__lith_native_double_view(iso, [bytes.value()].as_ptr(), 1, &mut out), STATUS_INVALID_ARGUMENT);
        assert_ne!(
            __lith_native_double_view(iso, [Value::number(1.), Value::number(0.), Value::number(1.)].as_ptr(), 3, &mut out),
            STATUS_OK
        );
        lithrt_isolate_set_exception(iso, VAL_HOLE);
        count::release(&mut (*iso.cast::<Isolate>()).heap, bytes.value());
    }
}

#[test]
fn collection_codecs_roundtrip_vec_and_optional_numeric_array() {
    use crate::isolate::Isolate;
    use api::ValueCodec;
    use lith_abi::*;
    let _session = Session::new(0, vec![]).unwrap();
    let mut context = context();
    let mut scope = context.scope().unwrap();
    let callback = Function::<Vec<f64>, Vec<f64>>::new(&scope, |mut xs| { xs.reverse(); Ok(xs) }).unwrap();
    assert_eq!(callback.call(&mut scope, vec![1., 2., 3.]).unwrap(), vec![3., 2., 1.]);
    unsafe {
        let iso = lithrt_isolate_current();
        let heap = (&mut (*iso.cast::<Isolate>()).heap as *mut crate::heap::Heap).cast();
        let array = lithrt_array_new(heap, TYPE_VALUE_ARRAY, 3, 0);
        crate::gc::count::retain(array.value());
        assert_eq!(
            lithrt_array_set_value(
                heap,
                ObjectPtr::from_header(array.0),
                0,
                Value::number(42.)
            ),
            STATUS_OK
        );
        assert_eq!(
            lithrt_array_set_value(
                heap,
                ObjectPtr::from_header(array.0),
                1,
                VAL_UNDEFINED
            ),
            STATUS_OK
        );
        assert_eq!(
            lithrt_array_set_value(
                heap,
                ObjectPtr::from_header(array.0),
                2,
                VAL_NULL
            ),
            STATUS_OK
        );
        let mut out = VAL_UNDEFINED;
        assert_eq!(
            api::entry::invoke::<()>(
                iso,
                [array.value()].as_ptr(),
                1,
                &mut out,
                1,
                |_, mut values| {
                    let array = values.next().unwrap();
                    assert_eq!(
                        Vec::<api::Immediate>::decode(array.erase())?,
                        vec![
                            api::Immediate::Number(42.),
                            api::Immediate::Undefined,
                            api::Immediate::Null
                        ]
                    );
                    // Option<T> advertises T | undefined, so null remains a type error.
                    assert!(Vec::<Option<f64>>::decode(array).is_err());
                    Ok(())
                }
            ),
            STATUS_OK
        );
        crate::gc::count::release(&mut (*iso.cast::<Isolate>()).heap, array.value());
    }
}

#[test]
fn entry_arguments_are_borrowed_and_survive_collection_inside_the_call() {
    // An entry decodes its arguments without a GC pin. The caller's argument
    // array (scanned conservatively) is what keeps them alive, even after code run
    // from inside the call drops the last counted reference and a full collection runs.
    use crate::isolate::Isolate;
    use lith_abi::*;
    let _session = Session::new(0, vec![]).unwrap();
    unsafe {
        let iso = lithrt_isolate_current();
        let heap = (&mut (*iso.cast::<Isolate>()).heap as *mut crate::heap::Heap).cast();
        let text = lithrt_string_from_utf8(heap, b"argument".as_ptr(), 8, 0);
        let header = text.0.cast::<ObjectHeader>();
        // One counted reference, as if a TS field held the string.
        crate::gc::count::retain(text.value());
        let args = [text.value(), Value::number(2.)];
        let mut out = VAL_UNDEFINED;
        let status = api::entry::invoke::<f64>(iso, args.as_ptr(), 2, &mut out, 2, |scope, mut values| {
            let text = values.next().unwrap().downcast::<api::String>()?;
            let alias = text.clone();
            let factor = <f64 as api::ValueCodec>::decode(values.next().unwrap())?;
            assert_eq!((*header).ref_count, 1, "borrowed arguments take no external count");
            // TS drops its reference (count 0, ZCT) and the heap collects.
            crate::gc::count::release(&mut (*iso.cast::<Isolate>()).heap, args[0]);
            let heap = &mut (*iso.cast::<Isolate>()).heap;
            crate::gc::collect::install(heap);
            crate::gc::collect::collect_stack(heap, crate::gc::collect::Strength::Full);
            assert_eq!((*header).type_id(), TYPE_ASCII_STRING);
            let pinned = alias.pin()?;
            let length = text.len()? as f64 * factor;
            assert_eq!(pinned.get(scope)?.to_str()?, "argument");
            Ok(length)
        });
        assert_eq!(status, STATUS_OK);
        assert_eq!(out, Value::number(16.));
    }
}

#[test]
fn opaque_downcast_rejects_foreign_values_and_round_trips_on_an_isolate_scope() {
    // The downcast guarding
    // `&Opaque` arguments rejects wrong payload types, strings and native functions.
    let _session = Session::new(0, vec![]).unwrap();
    let mut context = context();
    let mut scope = context.scope().unwrap();
    let counter = Opaque::new(&scope, 40u32).unwrap().erase();
    let text = api::String::new(&scope, "not opaque").unwrap().erase();
    let callback = Function::<f64, f64>::new(&scope, Ok).unwrap().erase();
    assert!(matches!(counter.downcast::<Opaque<u64>>(), Err(api::Error::Type { .. })));
    assert!(text.downcast::<Opaque<u32>>().is_err());
    assert!(callback.downcast::<Opaque<u32>>().is_err(), "a native function is not an opaque");
    let counter = counter.downcast::<Opaque<u32>>().unwrap();
    *counter.get_mut(&mut scope).unwrap() += 2;
    assert_eq!(*counter.get(&scope).unwrap(), 42);
    // Through a pin and back (the lease path) the payload stays the same object.
    let pinned = counter.pin().unwrap();
    *pinned.get(&scope).unwrap().get_mut(&mut scope).unwrap() += 1;
    assert_eq!(*counter.get(&scope).unwrap(), 43);
}

#[test]
fn native_name_index_is_private_to_each_program() {
    use crate::{heap::{Heap, Mode}, test_support::Program};
    use lith_abi::{ObjectKind, ObjectPtr, TypeId, lithrt_native_type};
    let name = native_class_name();
    let mut one = Program::new();
    let mut two = Program::new();
    for (program, id) in [(&mut one, 21), (&mut two, 22)] {
        program._types[id].kind = ObjectKind::Native;
        program._types[id].native_name =
            ObjectPtr::from_header(core::ptr::addr_of!(name.prefix.header).cast_mut());
    }
    let mut a = Heap::new(Mode::Detached, &*one.info);
    let mut b = Heap::new(Mode::Detached, &*two.info);
    for (heap, id) in [(&mut a, 21), (&mut b, 22)] {
        for _ in 0..2 {
            let raw = (heap as *mut Heap).cast();
            assert_eq!(unsafe { lithrt_native_type(raw, name.bytes.as_ptr(), name.prefix.length) }, TypeId(id));
            assert_eq!(unsafe { lithrt_native_type(raw, name.bytes.as_ptr(), name.prefix.length - 1) }, TypeId(0));
        }
    }
}

#[test]
fn failed_record_releases_partial_roots_and_scrubs_stack() {
    use api::record::{Record, RecordOut, invoke};
    use lith_abi::*;
    struct Partial {
        observer: Arc<Mutex<Vec<Value>>>,
        panic: bool,
    }
    impl Record for Partial {
        const SIZE: usize = 16;
        fn write(self, out: &mut RecordOut<'_, '_>) -> api::Result<()> {
            let text = out.string("owned".into())?;
            let bytes = out.bytes(api::OwnedBytes::copy_from_slice(b"owned"))?;
            out.store(0, text);
            out.store(8, bytes);
            for word in [text, bytes] {
                let value = Value(u64::from_ne_bytes(word));
                // Keep one independent observer count across the exception.
                unsafe { lithrt_gc_retain(value) };
                self.observer.lock().push(value);
            }
            if self.panic { panic!("record panic"); }
            Err(api::Error::Message("record failure".into()))
        }
    }
    with_buffer_program(|program| {
        let _session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
        for panic in [false, true] {
            let observer = Arc::new(Mutex::new(Vec::new()));
            let mut out = [u64::MAX; 2];
            unsafe {
                let iso = lithrt_isolate_current();
                let status = invoke(iso, core::ptr::null(), 0, out.as_mut_ptr().cast(), 0,
                    |_, _| Ok(Partial { observer: observer.clone(), panic }));
                assert_eq!(status, STATUS_EXCEPTION);
                assert_eq!(out, [0; 2]);
                lithrt_isolate_set_exception(iso, VAL_HOLE);
                let values = observer.lock();
                assert_eq!(values.len(), 2);
                for &value in values.iter() {
                    assert!(value.is_heap_ref());
                    assert_eq!((*value.as_ptr::<ObjectHeader>()).ref_count, 1);
                    lithrt_gc_release(iso, value);
                }
            }
        }
    });
}
