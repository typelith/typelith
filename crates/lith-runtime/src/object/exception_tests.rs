//! Pending-exception counts across the TS / Rust boundary.
//!
//! One protocol on both sides: the pending slot owns exactly one count (taken by
//! `lithrt_isolate_set_exception`), a thrower adds none, and whoever takes the value
//! clears the slot. Compiled code is stood in for by its exact call sequences
//!  `T_THROW` = `set_exception(v)` + return `VAL_EXCEPTION`; a
//! landing pad = `exception()` then `set_exception(VAL_HOLE)`. Rust pins drop their
//! count at the next safepoint (`lithrt_isolate_defer_unpin`), so counts are read
//! after `Host::controls` drains the deferred unpins.
use crate::{
    gc::count::{self, Birth},
    isolate::{
        scheduling::{ProgramVtable, Session},
        Isolate,
    },
    object::string,
    scheduler::run::Host,
    test_support::Program,
};
use lith_abi::*;
use lith_core::kernel::{self as api, Function};
use std::{cell::RefCell, vec};

unsafe fn rc(value: Value) -> u32 {
    (*value.as_ptr::<ObjectHeader>()).ref_count
}
unsafe fn in_zct(value: Value) -> bool {
    (*value.as_ptr::<ObjectHeader>()).type_and_flags & HF_IN_ZCT != 0
}
/// The landing pad of a compiled `catch` (m5-function.ts `lp<b>`).
unsafe fn ts_catch(iso: *mut lith_abi::Isolate) -> Value {
    let value = lithrt_isolate_exception(iso);
    lithrt_isolate_set_exception(iso, VAL_HOLE);
    value
}
unsafe fn fresh_string(iso: *mut lith_abi::Isolate, text: &str) -> Value {
    let p = string::from_utf8(&mut (*iso.cast::<Isolate>()).heap, text.as_bytes(), Birth::Normal);
    assert!(!p.is_null());
    Value::from_ptr(p)
}

#[lith::export]
fn throw_converted_error() -> lith::Result<()> {
    Err(lith::Error::from("native boom"))
}
#[lith::export]
fn throw_given_value(value: lith::Pinned<lith::Any>) -> lith::Result<()> {
    Err(lith::Error::Exception(value.into_send()?))
}

#[test]
fn ts_catch_of_a_native_throw_leaks_nothing() {
    let mut session = Session::new(0, vec![]).unwrap();
    let iso = unsafe { lithrt_isolate_current() };
    let mut out = VAL_UNDEFINED;
    unsafe {
        // A value the TS caller already holds (uncounted), thrown back by Rust
        // through `Error::Exception`: the slot's count is its only one.
        let value = fresh_string(iso, "given");
        assert_eq!(rc(value), 0);
        assert_eq!(
            __lith_native_throw_given_value(iso, [value].as_ptr(), 1, &mut out),
            STATUS_EXCEPTION
        );
        session.controls();
        assert_eq!(lithrt_isolate_exception(iso), value);
        assert_eq!(rc(value), 1, "pending slot must own exactly one count");
        assert_eq!(ts_catch(iso), value);
        assert_eq!(rc(value), 0, "a TS catch of a native throw leaked a count");
        assert!(in_zct(value), "an uncounted caught value must be left to the ZCT");
        assert_eq!(lithrt_isolate_exception(iso), VAL_HOLE);

        // An `Error` the boundary converts from a Rust error: born in Rust, owned by the slot alone.
        assert_eq!(
            __lith_native_throw_converted_error(iso, core::ptr::null(), 0, &mut out),
            STATUS_EXCEPTION
        );
        session.controls();
        let error = lithrt_isolate_exception(iso);
        assert!(error.is_heap_ref());
        assert_eq!(rc(error), 1, "pending slot must own exactly one count");
        assert_eq!(ts_catch(iso), error);
        assert_eq!(rc(error), 0, "a TS catch of a converted native error leaked a count");
        assert!(in_zct(error));
    }
}

std::thread_local! {
    static THROWN: RefCell<Option<Value>> = const { RefCell::new(None) };
    static TAKEN: RefCell<Option<api::SendPinned<api::Any>>> = const { RefCell::new(None) };
}
/// Stands in for a compiled TS closure `() => { throw "ts" }`: `T_THROW` hands the
/// slot an uncounted value and returns the sentinel.
unsafe extern "C" fn ts_throws(
    iso: *mut lith_abi::Isolate,
    _: ObjectPtr<ClosureObject>,
    _: Value,
    _: *const Value,
    _: u32,
) -> Value {
    let value = fresh_string(iso, "thrown by ts");
    THROWN.with(|t| *t.borrow_mut() = Some(value));
    lithrt_isolate_set_exception(iso, value);
    VAL_EXCEPTION
}
#[lith::export]
fn take_ts_throw(
    scope: &mut lith::Scope<'_>,
    function: lith::Pinned<Function<(), ()>>,
) -> lith::Result<()> {
    match function.get(scope)?.call(scope, ()) {
        Err(lith::Error::Exception(value)) => {
            TAKEN.with(|t| *t.borrow_mut() = Some(value));
            Ok(())
        }
        other => panic!("TS throw not surfaced as Error::Exception: {other:?}"),
    }
}

#[test]
fn rust_call_receiving_a_ts_throw_owns_exactly_the_slot_count() {
    let mut program = Program::new();
    program._types[22].kind = ObjectKind::Closure;
    let mut session = unsafe { Session::with_program(ProgramVtable::with_info(&*program.info), 0, vec![]).unwrap() };
    let iso = unsafe { lithrt_isolate_current() };
    unsafe {
        let p = count::allocate_slots(&mut (*iso.cast::<Isolate>()).heap, TypeId(22), 1, Birth::Normal);
        core::ptr::addr_of_mut!((*p.cast::<ClosureObject<[Slot; 0]>>()).code).write(ts_throws);
        let mut out = VAL_UNDEFINED;
        assert_eq!(
            __lith_native_take_ts_throw(iso, [Value::from_ptr(p)].as_ptr(), 1, &mut out),
            STATUS_OK
        );
        session.controls();
        assert_eq!(lithrt_isolate_exception(iso), VAL_HOLE, "Rust left the TS throw pending");
        let thrown = THROWN.with(|t| t.borrow_mut().take()).unwrap();
        // The slot's one count moved into the Rust pin: the value is alive and owned once.
        assert_eq!(rc(thrown), 1, "take_exception must hand the slot's count to the pin");
        let taken = TAKEN.with(|t| t.borrow_mut().take()).unwrap();
        {
            let mut context = api::CallContext::from_runtime(core::ptr::NonNull::new(iso).unwrap());
            let scope = context.scope().unwrap();
            let text = taken.get(&scope).unwrap().downcast::<api::String>().unwrap();
            assert_eq!(text.to_str().unwrap(), "thrown by ts");
        }
        session.controls();
        assert_eq!(rc(thrown), 1);
        drop(taken);
        session.controls();
        assert_eq!(rc(thrown), 0, "dropping the taken exception must release its only count");
        assert!(in_zct(thrown));
    }
}
