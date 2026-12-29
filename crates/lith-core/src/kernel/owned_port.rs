//! Typed Rust-owned messages. A value waits in the port's side queue and the
//! mailbox carries only an immediate wake-up, so a message builds no heap (a
//! detached heap per message would be adopted as a whole 64 KiB page that is
//! never returned). Decoding and user callbacks run on the isolate thread.
use super::*;
use parking_lot::Mutex;
use std::{
    cell::RefCell,
    collections::VecDeque,
    sync::Arc,
};
pub(super) type OwnedQueue<T> = Mutex<Inbox<T>>;

pub(super) enum Inbox<T> {
    Pending,
    Ready(T),
    Closed,
    Stream(VecDeque<T>),
}
impl<T> Default for Inbox<T> {
    fn default() -> Self { Self::Stream(VecDeque::new()) }
}
impl<T> Inbox<T> {
    // Return a losing producer's payload for destruction outside the lock.
    pub(super) fn push(&mut self, value: T) -> std::result::Result<(), T> {
        match self {
            Self::Pending => *self = Self::Ready(value),
            Self::Stream(queue) => queue.push_back(value),
            Self::Ready(_) | Self::Closed => return Err(value),
        }
        Ok(())
    }
    pub(super) fn pop_front(&mut self) -> Option<T> {
        if let Self::Stream(queue) = self {
            return queue.pop_front();
        }
        match std::mem::replace(self, Self::Closed) {
            Self::Ready(value) => Some(value),
            _ => None,
        }
    }
}
struct Adapter<T> {
    id: Cell<PortId>,
    queue: Arc<OwnedQueue<T>>,
    callback: RefCell<Box<dyn FnMut(&mut Scope<'_>, Result<T>, &Port<T>) -> Result<()>>>,
}
#[doc(hidden)]
pub fn owned_port<T: Send + 'static>(
    scope: &Scope<'_>,
    once: bool,
    callback: impl FnMut(&mut Scope<'_>, Result<T>, &Port<T>) -> Result<()> + 'static,
) -> Result<Port<T>> {
    let reference = scope.isolate_reference()?;
    let queue = Arc::new(OwnedQueue::<T>::new(if once { Inbox::Pending } else { Inbox::default() }));
    let mut native = NativeValue::new(Adapter {
        id: Cell::new(PortId(0)),
        queue: queue.clone(),
        callback: RefCell::new(
            Box::new(callback) as Box<dyn FnMut(&mut Scope<'_>, Result<T>, &Port<T>) -> Result<()>>
        ),
    });
    native.invoke = Some(|native, scope, args| {
        if args.len() != 2 {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        let adapter = native.value.downcast_ref::<Adapter<T>>().unwrap();
        let result = match Immediate::decode(args[0]) {
            Some(Immediate::Number(n))
                if n == abi::STATUS_OK.0 as f64
                    && matches!(Immediate::decode(args[1]), Some(Immediate::Undefined)) =>
            {
                adapter
                    .queue
                    .lock()
                    .pop_front()
                    .ok_or(Error::Status(abi::STATUS_INVALID_ARGUMENT))
            }
            Some(Immediate::Number(n)) if n == abi::STATUS_OK.0 as f64 => Err(Error::Status(abi::STATUS_INVALID_ARGUMENT)),
            Some(Immediate::Number(n)) => {
                // Cancellation can win before an already queued wake.
                let mut inbox = adapter.queue.lock();
                if !matches!(*inbox, Inbox::Stream(_)) {
                    let discarded = inbox.pop_front();
                    drop(inbox);
                    drop(discarded);
                }
                Err(Error::Status(Status(n as u32)))
            }
            _ => Err(Error::Status(abi::STATUS_INVALID_ARGUMENT)),
        };
        let control = Port {
            reference: scope.isolate_reference()?,
            id: adapter.id.get(),
            encode: None,
            queue: Some(Arc::downgrade(&adapter.queue)),
            _args: PhantomData,
        };
        (adapter
            .callback
            .try_borrow_mut()
            .map_err(|_| Error::Status(abi::STATUS_INVALID_ARGUMENT))?)(
            scope, result, &control
        )?;
        Ok(scope.immediate(Immediate::Undefined))
    });
    let closure = unsafe {
        real::BRIDGE.allocate_native(scope.state.heap()?, native, true)?
    };
    let id = unsafe {
        abi::lithrt_port_open(
            scope.state.iso,
            ptr(closure),
            abi::PORT_KEEP_ALIVE | if once { abi::PORT_ONCE } else { 0 },
        )
    };
    if id.0 == 0 {
        return Err(Error::ClosedScope);
    }
    unsafe {
        (*real::BRIDGE.native(closure)?)
            .value
            .downcast_ref::<Adapter<T>>()
            .unwrap()
            .id
            .set(id);
    }
    Ok(Port {
        reference,
        id,
        encode: None,
        queue: Some(Arc::downgrade(&queue)),
        _args: PhantomData,
    })
}
impl<T: Send + 'static> Port<T> {
    /// Sends an owned message to a port created by owned_port. This internal API
    /// is also used by IO producers; no EventSource or Queue is involved.
    #[doc(hidden)]
    pub fn post_owned(&self, value: T) -> Result<()> {
        real::post_owned(self, value)
    }
}

impl<A: ValueCodec + Send> ValueCodec for Port<A> {
    fn encode<'h>(self, _: &Scope<'h>) -> Result<Managed<'h, Any>> {
        Err(Error::Integration(
            "ports are callback parameters, not return values",
        ))
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        Self::decode_with(value, A::encode)
    }
}

impl<A: Send + 'static> Port<A> {
    pub(super) fn decode_with(value: Managed<'_, Any>, encode: impl for<'h> Fn(A, &Scope<'h>) -> Result<Managed<'h, Any>> + 'static) -> Result<Self> {
        let scope = Scope {
            state: value.root.state.clone(),
            _context: PhantomData,
        };
        if !unsafe { abi::lithrt_value_is_function(scope.state.heap()?, value.root.value) } {
            return Err(Error::Type {
                expected: "Function",
                actual: "port argument is not callable".into(),
            });
        }
        let function = value.pin()?;
        owned_port(
            &scope,
            false,
            move |scope, result: Result<A>, control| {
                match result {
                    Ok(value) => {
                        let value = encode(value, scope)?;
                        scope.invoke_value(&function.get(scope)?, &[value])?;
                    }
                    Err(_) => control.close(scope)?,
                }
                Ok(())
            },
        )
    }
}

impl<T: Send + 'static> Port<T> {
    pub fn once_value(
        scope: &Scope<'_>,
        callback: impl FnMut(&mut Scope<'_>, Result<T>, &Port<T>) -> Result<()> + 'static,
    ) -> Result<Self> {
        owned_port(scope, true, callback)
    }
    pub fn values(
        scope: &Scope<'_>,
        callback: impl FnMut(&mut Scope<'_>, Result<T>, &Port<T>) -> Result<()> + 'static,
    ) -> Result<Self> {
        owned_port(scope, false, callback)
    }
}
