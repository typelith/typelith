//! An operation that is not agile: it can be asked only in the apartment where it was made.
use super::*;
use crate::com::abi::{E_ILLEGAL_METHOD_CALL, E_NOINTERFACE};
use std::sync::mpsc;
use std::thread::{current, ThreadId};
use std::time::Duration;

const OPERATION: &str = "Windows.Foundation.IAsyncActionWithProgress";

/// One table for IAsyncActionWithProgress and IAsyncInfo, which do not use the same entry here. Nobody frees it.
#[repr(C)]
struct Operation { table: &'static [usize; 11], ids: [Guid; 2], calls: Mutex<Vec<(&'static str, ThreadId)>> }
unsafe extern "system" fn find(this: *const Operation, id: *const Guid, out: *mut *const Operation) -> i32 {
    // SAFETY: the tests and the code under test call it with an object of this kind and two valid addresses.
    unsafe {
        let known = *id == crate::com::abi::IID_IUNKNOWN || (*this).ids.contains(&*id);
        *out = if known { this } else { std::ptr::null() };
        if known { 0 } else { E_NOINTERFACE }
    }
}
unsafe extern "system" fn count(_: *const Operation) -> u32 { 2 }
// SAFETY: the code under test calls it with one of these objects.
unsafe extern "system" fn set_progress(this: *const Operation, _: *mut c_void) -> i32 { unsafe { called(this, "progress", 0) } }
// SAFETY: the code under test calls it with one of these objects.
unsafe extern "system" fn set_completed(this: *const Operation, _: *mut c_void) -> i32 { unsafe { called(this, "completed", E_ILLEGAL_METHOD_CALL) } }
// SAFETY: the code under test calls it with one of these objects.
unsafe extern "system" fn cancel_it(this: *const Operation) -> i32 { unsafe { called(this, "cancel", 0) } }
/// # Safety
/// `this` is one of these objects.
unsafe fn called(this: *const Operation, name: &'static str, code: i32) -> i32 {
    // SAFETY: by the caller.
    unsafe { (*this).calls.lock().push((name, current().id())) };
    code
}
static TABLE: std::sync::LazyLock<[usize; 11]> = std::sync::LazyLock::new(|| {
    let mut t = [0; 11];
    (t[0], t[1], t[2]) = (find as *const () as usize, count as *const () as usize, count as *const () as usize);
    (t[6], t[8], t[9]) = (set_progress as *const () as usize, set_completed as *const () as usize, cancel_it as *const () as usize);
    t
});

fn on_main_for<T: Send + 'static>(run: impl FnOnce() -> T + Send + 'static) -> T {
    let (say, said) = mpsc::channel();
    on_main(move || say.send(run()).unwrap()).unwrap();
    said.recv_timeout(Duration::from_secs(10)).unwrap()
}
fn answer(ask: impl FnOnce(Done)) -> Result<Vec<Value>> {
    let (say, said) = mpsc::channel();
    ask(Box::new(move |r| say.send(r).unwrap()));
    said.recv_timeout(Duration::from_secs(10)).expect("an answer")
}

#[test]
fn an_operation_is_asked_in_its_own_apartment() {
    let t = Arc::new(Type::Generic(OPERATION.into(), vec![Arc::new(Type::Scalar(crate::com::types::Scalar::Int32))]));
    ready().unwrap();
    let info = Type::Named("Windows.Foundation.IAsyncInfo".into());
    let object: &'static Operation = Box::leak(Box::new(Operation { table: &TABLE, ids: [metadata::id(&t).unwrap(), metadata::id(&info).unwrap()], calls: Mutex::default() }));
    let address = std::ptr::from_ref(object) as u64;
    let made = { let t = t.clone(); move || Reference::at(address, false, &t).unwrap().unwrap() };
    let handler = implement::delegate(&Type::Generic("Windows.Foundation.AsyncActionProgressHandler".into(), vec![Arc::new(Type::Scalar(crate::com::types::Scalar::Int32))]), |_| Ok(Vec::new())).unwrap();

    // that of the thread with the message loop
    let (operation, main) = (on_main_for(made.clone()), on_main_for(|| current().id()));
    assert!(operation.here().is_err(), "it is not agile");
    answer(|done| progress(&operation, &t, handler.clone(), true, done)).unwrap();
    answer(|done| cancel(&operation, true, done)).unwrap();
    // why it cannot be waited for is what the caller hears
    assert!(matches!(answer(|done| finish(&operation, &t, true, done)), Err(Fail::Result(E_ILLEGAL_METHOD_CALL, _))));
    assert_eq!(*object.calls.lock(), [("progress", main), ("cancel", main), ("completed", main)]);

    // that of all other threads, asked by one of the former
    object.calls.lock().clear();
    let operation = made();
    let (o, own) = (operation.clone(), t.clone());
    let (say, said) = mpsc::channel();
    on_main_for(move || cancel(&o, false, Box::new(move |r| say.send(r).unwrap())));
    said.recv_timeout(Duration::from_secs(10)).unwrap().unwrap();
    assert_ne!(object.calls.lock()[0].1, main);
    assert!(matches!(answer(|done| finish(&operation, &own, false, done)), Err(Fail::Result(E_ILLEGAL_METHOD_CALL, _))));
}
