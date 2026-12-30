//! The native backend. Only lith-abi is linked here; lith-runtime owns every GC
//! allocation. Rust resources are disposed by the allocator which created them.
use super::*;
use parking_lot::RwLock;
use std::{
    mem,
    panic::{catch_unwind, AssertUnwindSafe},
    collections::HashMap,
    sync::Arc,
};

pub(super) struct Bridge;
pub(super) static BRIDGE: Bridge = Bridge;
#[repr(C)]
struct Storage {
    prefix: abi::NativeObject,
    value: NativeValue,
}
unsafe extern "C" fn trace(
    _: *mut abi::NativeObject,
    _: *mut std::ffi::c_void,
    _: abi::NativeVisitFn,
) {
}
unsafe extern "C" fn dispose(object: *mut abi::NativeObject) {
    // A destructor may panic too. Never unwind through the runtime/collector.
    if catch_unwind(AssertUnwindSafe(|| unsafe {
        std::ptr::drop_in_place(std::ptr::addr_of_mut!((*object.cast::<Storage>()).value));
    }))
    .is_err()
    {
        std::process::abort();
    }
}
const LOCAL: abi::NativeVTable = abi::NativeVTable {
    type_id: std::ptr::null(),
    type_name: b"native callback".as_ptr(),
    type_name_length: 15,
    size: mem::size_of::<Storage>(),
    align: mem::align_of::<Storage>(),
    data_offset: mem::offset_of!(Storage, value),
    flags: 0,
    trace,
    drop: dispose,
    call: Some(invoke),
};
/// The process-wide vtable of native payload type `id` (leaked once per type: native objects of any isolate point at
/// it for the life of the process). Every native allocation looks it up, from any thread, and only the first of a type
/// writes: the hit path takes a shared read lock, the write lock is taken once per distinct type.
fn vtable_for(id: std::any::TypeId, make: impl FnOnce() -> abi::NativeVTable) -> &'static abi::NativeVTable {
    static TABLES: RwLock<Option<HashMap<std::any::TypeId, usize>>> = RwLock::new(None);
    let hit = TABLES.read().as_ref().and_then(|t| t.get(&id).copied());
    let address = hit.unwrap_or_else(|| {
        #[cfg(test)]
        VTABLE_WRITES.with(|c| c.set(c.get() + 1));
        let mut tables = TABLES.write();
        // Another thread may have published this type between the two locks: keep its vtable.
        *tables.get_or_insert_with(HashMap::new).entry(id).or_insert_with(|| Box::into_raw(Box::new(make())) as usize)
    });
    // SAFETY: the address is a leaked Box<NativeVTable>, never freed or written after publication.
    unsafe { &*(address as *const abi::NativeVTable) }
}
#[cfg(test)]
std::thread_local! { static VTABLE_WRITES: std::cell::Cell<usize> = const { std::cell::Cell::new(0) }; }
unsafe fn allocate(
    heap: *mut abi::Heap,
    value: NativeValue,
) -> Result<abi::Value> {
    let (id, name) = (value.value.as_ref().type_id(), value.name);
    let table = vtable_for(id, || abi::NativeVTable {
        type_id: Box::into_raw(Box::new(id)).cast(), type_name: name.as_ptr(), type_name_length: name.len(), ..LOCAL
    });
    let object = unsafe { abi::lithrt_native_new(heap, abi::TYPE_OPAQUE, table) };
    if object.0.is_null() {
        return Err(Error::Status(abi::STATUS_OUT_OF_MEMORY));
    }
    unsafe {
        std::ptr::addr_of_mut!((*object.0.cast::<Storage>()).value).write(value);
    }
    Ok(object.value())
}
unsafe extern "C" fn invoke(
    iso: *mut abi::Isolate,
    object: *mut abi::NativeObject,
    args: *const abi::Value,
    argc: u32,
    out: *mut abi::Value,
) -> Status {
    boundary(iso, out, |scope| {
        let args = if argc == 0 {
            &[]
        } else {
            unsafe { std::slice::from_raw_parts(args, argc as usize) }
        };
        unsafe { (*object.cast::<Storage>()).value.invoke(scope, args) }
    })
}
/// The only unwinding boundary. Errors carrying TS objects preserve identity.
pub(super) fn boundary(
    iso: *mut abi::Isolate,
    out: *mut abi::Value,
    f: impl for<'h> FnOnce(&mut Scope<'h>) -> Result<Managed<'h, Any>>,
) -> Status {
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<()> {
        let mut context =
            unsafe { CallContext::from_runtime(NonNull::new(iso).ok_or(Error::ClosedScope)?) };
        let mut scope = context.scope()?;
        let value = f(&mut scope)?;
        // Write *out while the returned Managed pin is still live on the Rust stack.
        unsafe {
            out.write(value.root.value);
        }
        Ok(())
    }));
    match result {
        Ok(Ok(())) => abi::STATUS_OK,
        Ok(Err(error)) => unsafe { raise(iso, error) },
        Err(_) => unsafe { raise(iso, Error::Message("Rust panic at lith boundary".into())) },
    }
}
/// Report `error` to compiled code that called into Rust: a status code, or
/// `STATUS_EXCEPTION` with the pending slot holding the value to `catch`.
///
/// Same counts as a TS `throw`: the pending slot owns
/// exactly one count, taken by `lithrt_isolate_set_exception` itself; the thrower adds
/// none. A `catch` reads the slot and clears it (releasing that count); a Rust caller
/// moves it into a pin instead (`Scope::take_exception`). Setting the value that is
/// already pending is a no-op for its count.
///
/// A bare `Error::Status(STATUS_EXCEPTION)` (runtime operations that return the
/// exception sentinel, such as `Table::get`) carries no value of its own; unless an
/// exception is genuinely in flight it is raised as an `Error`, so that a `catch`
/// never receives `undefined` or an older value.
///
/// # Safety
/// `iso` is the live isolate of the current native call, attached on this thread.
pub unsafe fn raise(iso: *mut abi::Isolate, error: Error) -> Status {
    let error = match error {
        Error::Exception(value) => {
            return match unsafe { value.lease.resolve(iso) } {
                Ok(value) => {
                    unsafe { abi::lithrt_isolate_set_exception(iso, value) };
                    abi::STATUS_EXCEPTION
                }
                Err(_) => abi::STATUS_INVALID_ARGUMENT,
            };
        }
        Error::Status(abi::STATUS_EXCEPTION)
            if !iso.is_null() && unsafe { abi::lithrt_isolate_exception(iso) } != abi::VAL_HOLE =>
        {
            return abi::STATUS_EXCEPTION;
        }
        Error::Status(s) if s != abi::STATUS_EXCEPTION => return s,
        error => error,
    };
    let converted = catch_unwind(AssertUnwindSafe(|| -> Result<()> {
        let mut context = unsafe { CallContext::from_runtime(NonNull::new(iso).ok_or(Error::ClosedScope)?) };
        let mut scope = context.scope()?;
        let error = error.into_value(&mut scope)?;
        unsafe { abi::lithrt_isolate_set_exception(iso, error.root.value) };
        Ok(())
    }));
    if !matches!(converted, Ok(Ok(()))) { return abi::STATUS_INVALID_ARGUMENT; }
    abi::STATUS_EXCEPTION
}
/// Whether this build of the crate made the native function `value`: only then is there a [`Storage`] behind it.
/// # Safety
/// `value` is a live TYPE_NATIVE_FUNCTION.
pub(super) unsafe fn made_here(value: abi::Value) -> bool {
    // A Rust function closure keeps its native object in its only slot (lith-abi ClosureObject).
    let object = unsafe { (*(value.0 as *const abi::ClosureObject<[abi::Slot; 1]>)).slots[0].value };
    let vtable = unsafe { (*(object.0 as *const abi::NativeObject)).vtable };
    unsafe { std::ptr::fn_addr_eq((*vtable).drop, dispose as abi::NativeDropFn) }
}
unsafe impl RuntimeBridge for Bridge {
    unsafe fn allocate_native(
        &self,
        heap: *mut abi::Heap,
        value: NativeValue,
        function: bool,
    ) -> Result<abi::Value> {
        let raw = unsafe { allocate(heap, value)? };
        if !function {
            return Ok(raw);
        }
        let closure = unsafe { abi::lithrt_native_function_new(heap, ptr(raw)) };
        if closure.0.is_null() {
            Err(Error::Status(abi::STATUS_OUT_OF_MEMORY))
        } else {
            Ok(closure.value())
        }
    }
    unsafe fn native(&self, mut value: abi::Value) -> Result<*mut NativeValue> {
        if !value.is_heap_ref() {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        if unsafe { abi::lithrt_value_type(value) } == abi::TYPE_NATIVE_FUNCTION {
            // A Rust function closure keeps its native object in its only slot (lith-abi ClosureObject).
            value = unsafe { (*(value.0 as *const abi::ClosureObject<[abi::Slot; 1]>)).slots[0].value };
        }
        if unsafe { abi::lithrt_value_type(value) } != abi::TYPE_OPAQUE {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        let storage = value.0 as *mut Storage;
        let vtable = unsafe { (*storage).prefix.vtable };
        if unsafe { !std::ptr::fn_addr_eq((*vtable).drop, dispose as abi::NativeDropFn) } {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        // The kernel payload is allowed only when its identity agrees with the
        // published vtable. Downcast subsequently compares this identity to T.
        if unsafe { (*vtable).type_id.is_null() ||
            *(*vtable).type_id.cast::<std::any::TypeId>() != (*storage).value.value.as_ref().type_id() } {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        Ok(unsafe { std::ptr::addr_of_mut!((*storage).value) })
    }
    unsafe fn pin(
        &self,
        iso: *mut abi::Isolate,
        value: abi::Value,
        dispatch: bool,
    ) -> Result<Arc<dyn PinLease>> {
        let reference = IsolateReference {
            raw: NonNull::new(unsafe { abi::lithrt_isolate_reference(iso) })
                .ok_or(Error::ClosedScope)?,
        };
        let port = if dispatch {
            Some(unsafe { self.dispatch_port(iso)? })
        } else {
            None
        };
        if value.is_heap_ref() {
            unsafe { abi::lithrt_gc_pin(iso, ptr(value)) };
        }
        Ok(Arc::new(Lease { reference, value, port }))
    }
}
impl Bridge {
    // Only SendPinned<Function> can dispatch work back to the isolate. Plain
    // object roots need the count and isolate identity, but no scheduler entry.
    unsafe fn dispatch_port(&self, iso: *mut abi::Isolate) -> Result<Dispatch> {
        let id = Rc::new(Cell::new(PortId(0)));
        let tasks = Arc::new(super::owned_port::OwnedQueue::<Task>::default());
        let mut adapter = NativeValue::new((id.clone(), tasks.clone()));
        adapter.invoke = Some(|native, scope, args| {
            let (id, tasks) = native.value.downcast_ref::<(Rc<Cell<PortId>>, Arc<super::owned_port::OwnedQueue<Task>>)>().unwrap();
            let id = id.get();
            if args.first().copied().and_then(Immediate::decode)
                == Some(Immediate::Number(abi::STATUS_CANCELLED.0 as f64))
            {
                unsafe {
                    abi::lithrt_port_close(scope.state.iso, id);
                }
            } else {
                let task = tasks.lock().pop_front();
                if let Some(task) = task {
                    let mut context = unsafe {
                        CallContext::from_runtime(NonNull::new(scope.state.iso).unwrap())
                    };
                    task(&mut context);
                }
            }
            Ok(scope.immediate(Immediate::Undefined))
        });
        let closure =
            unsafe { self.allocate_native(abi::lithrt_isolate_heap(iso), adapter, true)? };
        let port = unsafe { abi::lithrt_port_open(iso, ptr(closure), 0) };
        if port.0 == 0 {
            return Err(Error::ClosedScope);
        }
        id.set(port);
        Ok(Dispatch { id: port, tasks: Arc::downgrade(&tasks) })
    }
}
/// Maps the runtime's reference-scope status to the public error contract: a closed owner is `ClosedScope`, a live
/// but different isolate is `WrongScope`.
pub(super) unsafe fn reference_scope(
    reference: *mut abi::IsolateReference,
    iso: *mut abi::Isolate,
) -> Result<()> {
    match unsafe { abi::lithrt_isolate_reference_scope(reference, iso) } {
        abi::REFERENCE_SCOPE_CURRENT => Ok(()),
        abi::REFERENCE_SCOPE_CLOSED => Err(Error::ClosedScope),
        _ => Err(Error::WrongScope),
    }
}
type Task = Box<dyn FnOnce(&mut CallContext) + Send>;
struct Dispatch {
    id: PortId,
    tasks: std::sync::Weak<super::owned_port::OwnedQueue<Task>>,
}
struct Lease {
    reference: IsolateReference,
    value: abi::Value,
    port: Option<Dispatch>,
}
unsafe impl PinLease for Lease {
    unsafe fn resolve(&self, iso: *mut abi::Isolate) -> Result<abi::Value> {
        unsafe { reference_scope(self.reference.raw.as_ptr(), iso)? };
        Ok(self.value)
    }
    fn dispatch(&self, task: Task) -> Result<()> {
        let port = self.port.as_ref().ok_or(Error::ClosedScope)?;
        enqueue(&self.reference, port.id, &port.tasks, task)
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        unsafe {
            if let Some(port) = &self.port {
                crate::lith_post(
                    self.reference.raw.as_ptr(),
                    abi::Message {
                        port: port.id,
                        status: abi::STATUS_CANCELLED,
                        payload: abi::Payload::Immediate(
                            abi::Immediate::new(abi::VAL_UNDEFINED).unwrap(),
                        ),
                    },
                );
            }
            if self.value.is_heap_ref() {
                abi::lithrt_isolate_defer_unpin(self.reference.raw.as_ptr(), self.value);
            }
        }
    }
}

/// Only the receiving adapter holds a strong reference to the typed queue.
pub(super) fn post_owned<T: Send + 'static>(port: &Port<T>, value: T) -> Result<()> {
    let queue = port.queue.as_ref().ok_or(Error::Status(abi::STATUS_INVALID_ARGUMENT))?;
    enqueue(&port.reference, port.id, queue, value)
}

impl IsolateReference {
    pub fn is_closed(&self) -> bool {
        // SAFETY: the reference stays live. A null isolate only checks its owner.
        unsafe { abi::lithrt_isolate_reference_scope(self.raw.as_ptr(), std::ptr::null_mut()) == abi::REFERENCE_SCOPE_CLOSED }
    }
}

fn enqueue<T>(reference: &IsolateReference, port: PortId,
    queue: &std::sync::Weak<super::owned_port::OwnedQueue<T>>, value: T) -> Result<()> {
    // Only the receiving adapter owns the queue. Late senders cannot keep
    // tasks or their reply handles alive after isolate teardown.
    let queue = queue.upgrade().ok_or(Error::ClosedScope)?;
    if reference.is_closed() {
        return Err(Error::ClosedScope);
    }
    let posted = queue.lock().push(value);
    if posted.is_err() {
        // A duplicate ONCE post is consumed without another wake. In
        // particular, Port::post must not send a racing cancellation.
        return Ok(());
    }
    unsafe {
        crate::lith_post(reference.raw.as_ptr(), abi::Message {
            port,
            status: abi::STATUS_OK,
            payload: abi::Payload::Immediate(abi::Immediate::new(abi::VAL_UNDEFINED).unwrap()),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// the native vtable table is read-mostly. Repeated allocations of one payload type reuse its vtable through
    /// the read lock; the write lock is taken once per distinct type, never per allocation.
    #[test]
    fn native_vtables_are_published_once_per_type() {
        struct A;
        struct B;
        // The production template (LOCAL) points at runtime entries lith-core's unit tests do not link.
        unsafe extern "C" fn no_trace(_: *mut abi::NativeObject, _: *mut std::ffi::c_void, _: abi::NativeVisitFn) {}
        unsafe extern "C" fn no_drop(_: *mut abi::NativeObject) {}
        fn of<T: 'static>(name: &'static str) -> &'static abi::NativeVTable {
            let id = std::any::TypeId::of::<T>();
            vtable_for(id, || abi::NativeVTable {
                type_id: Box::into_raw(Box::new(id)).cast(), type_name: name.as_ptr(), type_name_length: name.len(),
                size: 0, align: 1, data_offset: 0, flags: 0, trace: no_trace, drop: no_drop, call: None,
            })
        }
        let writes = || VTABLE_WRITES.with(std::cell::Cell::get);
        let start = writes();
        let a = of::<A>("A");
        let b = of::<B>("B");
        assert_eq!(writes() - start, 2);
        for _ in 0..1000 {
            assert!(std::ptr::eq(of::<A>("A"), a));
            assert!(std::ptr::eq(of::<B>("B"), b));
        }
        assert_eq!(writes() - start, 2, "a hit took the write lock");
        assert!(!std::ptr::eq(a, b));
        // SAFETY: published vtables carry a leaked TypeId.
        unsafe { assert_eq!(*a.type_id.cast::<std::any::TypeId>(), std::any::TypeId::of::<A>()) };
        assert_eq!(a.type_name_length, 1);
        // Other threads see the same published vtable.
        let shared = std::thread::spawn(|| of::<A>("A") as *const abi::NativeVTable as usize)
            .join()
            .unwrap();
        assert_eq!(shared, a as *const abi::NativeVTable as usize);
    }
}
