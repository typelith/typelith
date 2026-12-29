use super::*;
use parking_lot::Mutex;
use std::{cell::RefCell, sync::Arc};
use tokio::sync::oneshot;

mod codec { include!("codec.rs"); }
pub use codec::*;

impl<T: ValueCodec> ValueCodec for Vec<T> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        if std::any::TypeId::of::<T>() == std::any::TypeId::of::<u8>() {
            let bytes = (Box::new(self) as Box<dyn std::any::Any>).downcast::<Vec<u8>>().map_err(|_| Error::Integration("byte vector type"))?;
            // The runtime adopts the Vec allocation; no byte is copied.
            return super::bytes::uint8_array(scope, Bytes::from_vec(scope, *bytes)?);
        }
        let array = Array::new(scope, self.len())?;
        for (index, value) in self.into_iter().enumerate() {
            array.set(scope, index, &value.encode(scope)?)?;
        }
        Ok(array.erase())
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        if std::any::TypeId::of::<T>() == std::any::TypeId::of::<u8>() {
            let bytes = BytesArg::decode(value)?.to_vec()?;
            return (Box::new(bytes) as Box<dyn std::any::Any>).downcast::<Self>().map(|v| *v).map_err(|_| Error::Integration("byte vector type"));
        }
        let scope = Scope { state: value.root.state.clone(), _context: PhantomData };
        let array = value.downcast::<Array>()?;
        let n = array.len()?;
        let mut values = Vec::with_capacity(n);
        for i in 0..n {
            values.push(T::decode(array.get(&scope, i)?.ok_or(Error::ClosedScope)?)?);
        }
        Ok(values)
    }
}
impl<T: ValueCodec> Arguments for Vec<T> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Vec<Managed<'h, Any>>> { Ok(vec![ValueCodec::encode(self, scope)?]) }
    fn decode(mut values: Vec<Managed<'_, Any>>) -> Result<Self> {
        if values.len() != 1 { return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT)); }
        ValueCodec::decode(values.pop().unwrap())
    }
}

pub struct Function<A: 'static, R: 'static>(PhantomData<fn(A) -> R>);
type ScopedBody<A, R> = dyn FnMut(&mut Scope<'_>, A) -> Result<R>;
struct TypedFunction<A, R>(RefCell<Box<ScopedBody<A, R>>>);
impl<A: 'static, R: 'static> sealed::Sealed for Function<A, R> {}
impl<A: 'static, R: 'static> Object for Function<A, R> {
    fn is_function() -> bool {
        true
    }
    // Native signatures are additionally checked below; TYPE_OPAQUE is not sufficient.
    fn accepts(id: TypeId) -> bool {
        id == abi::TYPE_OPAQUE
    }
    fn native_type() -> Option<std::any::TypeId> {
        Some(std::any::TypeId::of::<TypedFunction<A, R>>())
    }
}
impl<A: Arguments, R: ValueCodec> Function<A, R> {
    pub fn new<'h>(
        scope: &Scope<'h>,
        mut f: impl FnMut(A) -> Result<R> + 'static,
    ) -> Result<Managed<'h, Self>> {
        Self::new_scoped(scope, move |_, args| f(args))
    }
    pub fn new_scoped<'h>(
        scope: &Scope<'h>,
        f: impl FnMut(&mut Scope<'_>, A) -> Result<R> + 'static,
    ) -> Result<Managed<'h, Self>> {
        let mut value = NativeValue::new(TypedFunction(RefCell::new(
            Box::new(f) as Box<ScopedBody<A, R>>
        )));
        value.invoke = Some(|native, scope, args| {
            let f = native.value.downcast_ref::<TypedFunction<A, R>>().unwrap();
            let args = A::decode(args.iter().map(|v| scope.wrap(*v)).collect())?;
            let result =
                (f.0.try_borrow_mut()
                    .map_err(|_| Error::Status(abi::STATUS_INVALID_ARGUMENT))?)(
                    scope, args
                )?;
            result.encode(scope)
        });
        let raw = unsafe {
            real::BRIDGE.allocate_native(scope.state.heap()?, value, true)?
        };
        Ok(scope.wrap(raw))
    }
}
impl<A: Arguments, R: ValueCodec> Managed<'_, Function<A, R>> {
    pub fn call(&self, scope: &mut Scope<'_>, args: A) -> Result<R> {
        R::decode(self.call_value(scope, args)?)
    }
    fn call_value<'h>(&self, scope: &mut Scope<'h>, args: A) -> Result<Managed<'h, Any>> {
        scope.check(self)?;
        let roots = args.encode(scope)?;
        let args: Vec<_> = roots.iter().map(|v| v.root.value).collect();
        let mut out = abi::VAL_UNDEFINED;
        let result = unsafe {
            abi::lithrt_call(
                scope.state.iso,
                ptr(self.root.value),
                args.as_ptr(),
                length(args.len())?,
                &mut out,
            )
        };
        if result == abi::STATUS_EXCEPTION {
            return Err(scope.take_exception());
        }
        status(result)?;
        Ok(scope.wrap(out))
    }
}
impl Scope<'_> {
    /// Take the in-flight exception after a call into compiled code returned
    /// `STATUS_EXCEPTION`, exactly as a TS `catch` handler does.
    ///
    /// The pending slot owns exactly one count: a TS
    /// `throw` and `raise` add none of their own. Rust pins the value (its own count)
    /// and then clears the slot (dropping the slot's), so the returned
    /// `Error::Exception` is its only owner: a swallowed exception is neither left in
    /// the slot for an unrelated later `catch` nor kept alive by a stray count
    /// that the cycle collector treats as an external root. Raising it again
    /// goes through `raise`, whose `set_exception` gives the slot its count back.
    pub(crate) fn take_exception(&self) -> Error {
        let iso = self.state.iso;
        let value = unsafe { abi::lithrt_isolate_exception(iso) };
        let pinned = match self.wrap::<Any>(value).pin().and_then(Pinned::into_send) {
            Ok(pinned) => pinned,
            Err(error) => return error,
        };
        // The pin above keeps the value alive across the slot's release.
        unsafe { abi::lithrt_isolate_set_exception(iso, abi::VAL_HOLE) };
        Error::Exception(pinned)
    }
}

pub struct Opaque<T: 'static>(PhantomData<T>);
impl<T: 'static> sealed::Sealed for Opaque<T> {}
impl<T: 'static> Object for Opaque<T> {
    fn accepts(id: TypeId) -> bool {
        id == abi::TYPE_OPAQUE
    }
    fn native_type() -> Option<std::any::TypeId> {
        Some(std::any::TypeId::of::<T>())
    }
}
impl<T: 'static> Opaque<T> {
    pub fn type_name() -> &'static str {
        std::any::type_name::<T>()
    }
    pub fn rust_type_id() -> std::any::TypeId {
        std::any::TypeId::of::<T>()
    }
    pub fn new<'h>(scope: &Scope<'h>, value: T) -> Result<Managed<'h, Self>> {
        let raw = unsafe {
            real::BRIDGE.allocate_native(
                scope.state.heap()?,
                NativeValue::new(value),
                false,
            )?
        };
        Ok(scope.wrap(raw))
    }
}
impl<T: 'static> Managed<'_, Opaque<T>> {
    pub fn get<'s>(&'s self, scope: &'s Scope<'_>) -> Result<&'s T> {
        scope.check(self)?;
        let native = unsafe { &*real::BRIDGE.native(self.root.value)? };
        native.value.downcast_ref().ok_or_else(|| Error::Type {
            expected: Opaque::<T>::type_name(),
            actual: native.name.into(),
        })
    }
    pub fn get_mut<'s>(&'s self, scope: &'s mut Scope<'_>) -> Result<&'s mut T> {
        scope.check(self)?;
        let native = unsafe { &mut *real::BRIDGE.native(self.root.value)? };
        native.value.downcast_mut().ok_or_else(|| Error::Type {
            expected: Opaque::<T>::type_name(),
            actual: native.name.into(),
        })
    }
    pub fn cloned(&self, scope: &Scope<'_>) -> Result<T>
    where
        T: Clone + Send,
    {
        Ok(self.get(scope)?.clone())
    }
}

// Both then callbacks and a synchronous throw can race to settle the same call.
// Taking the sender elects one winner. Wake and drop user data outside the lock.
struct Sender<R>(Mutex<Option<oneshot::Sender<Result<R>>>>);
impl<R> Sender<R> {
    fn finish(&self, result: Result<R>) {
        let sender = self.0.lock().take();
        if let Some(sender) = sender {
            let _ = sender.send(result);
        }
    }
}

impl<A: Arguments + Send, R: ValueCodec + Send> SendPinned<Function<A, R>> {
    pub async fn call_async(&self, args: A) -> Result<R> {
        let (tx, receiver) = oneshot::channel();
        let sender = Arc::new(Sender(Mutex::new(Some(tx))));
        let function = self.clone();
        self.lease.dispatch(Box::new(move |context| {
            if sender.0.lock().as_ref().is_none_or(oneshot::Sender::is_closed) {
                return;
            }
            let result = (|| {
                let mut scope = context.scope()?;
                let value = function.get(&scope)?.call_value(&mut scope, args)?;
                if !R::await_return()
                    || value.immediate()?.is_some()
                    || !scope.has(&value, "then")?
                {
                    sender.finish(R::decode(value));
                    return Ok(());
                }
                let resolve_sender = sender.clone();
                let resolve =
                    Function::<Pinned<Any>, ()>::new_scoped(&scope, move |scope, value| {
                        resolve_sender.finish(R::decode(value.get(scope)?));
                        Ok(())
                    })?;
                let reject_sender = sender.clone();
                let reject = Function::<SendPinned<Any>, ()>::new(&scope, move |error| {
                    reject_sender.finish(Err(Error::Exception(error)));
                    Ok(())
                })?;
                scope.call_method(&value, "then", &[resolve.erase(), reject.erase()])?;
                Ok(())
            })();
            if let Err(error) = result {
                sender.finish(Err(error));
            }
        }))?;
        receiver.await.map_err(|_| Error::ClosedScope)?
    }
}

#[test]
fn only_the_first_callback_settles_a_call() {
    let (tx, rx) = oneshot::channel();
    let sender = Sender(Mutex::new(Some(tx)));
    sender.finish(Ok(42));
    sender.finish(Err(Error::Cancelled));
    assert_eq!(rx.blocking_recv().unwrap().unwrap(), 42);
}

macro_rules! integer_codec {
    ($($ty:ty),*) => { $(
        impl ValueCodec for $ty {
            fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
                let n = self as f64;
                if n.abs() > 9_007_199_254_740_991.0 { return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT)); }
                <f64 as ValueCodec>::encode(n, scope)
            }
            fn decode(value: Managed<'_, Any>) -> Result<Self> {
                let n = <f64 as ValueCodec>::decode(value)?;
                if !n.is_finite() || n.fract() != 0.0 || n.abs() > 9_007_199_254_740_991.0
                    || n < <$ty>::MIN as f64 || n > <$ty>::MAX as f64 {
                    return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
                }
                Ok(n as $ty)
            }
        }
    )* };
}
integer_codec!(i8, u8, i16, u16, i32, u32, isize, usize);
impl ValueCodec for u64 {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        let raw = unsafe { abi::lithrt_bigint_box(scope.state.iso, self, 0) };
        if raw == abi::VAL_EXCEPTION {
            return Err(scope.take_exception());
        }
        Ok(scope.wrap(raw))
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        if !unsafe { abi::lithrt_value_is_bigint(value.root.value) } {
            return Err(Error::Type { expected: "bigint", actual: "non-bigint".into() });
        }
        let mut reg = [0u64; 2];
        status(unsafe { abi::lithrt_bigint_reg(value.root.value, reg.as_mut_ptr()) })?;
        if reg[1] != 0 {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        Ok(reg[0])
    }
}
impl ValueCodec for i64 {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        let lo = self as u64;
        let hi = (self >> 63) as u64;
        let raw = unsafe { abi::lithrt_bigint_box(scope.state.iso, lo, hi) };
        if raw == abi::VAL_EXCEPTION {
            return Err(scope.take_exception());
        }
        Ok(scope.wrap(raw))
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        if !unsafe { abi::lithrt_value_is_bigint(value.root.value) } {
            return Err(Error::Type { expected: "bigint", actual: "non-bigint".into() });
        }
        let mut reg = [0u64; 2];
        status(unsafe { abi::lithrt_bigint_reg(value.root.value, reg.as_mut_ptr()) })?;
        let signed = reg[0] as i64;
        if reg[1] != (signed >> 63) as u64 {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        Ok(signed)
    }
}
impl ValueCodec for f32 {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        <f64 as ValueCodec>::encode(self as f64, scope)
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        Ok(<f64 as ValueCodec>::decode(value)? as f32)
    }
}
impl<T: ValueCodec> ValueCodec for Option<T> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        match self {
            Some(value) => value.encode(scope),
            None => Ok(scope.immediate(Immediate::Undefined)),
        }
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        if value.immediate()? == Some(Immediate::Undefined) {
            Ok(None)
        } else {
            T::decode(value).map(Some)
        }
    }
}
/// `Pinned<Bytes>` crosses as a std Uint8Array sharing the same storage; a
/// Uint8Array is accepted only when it spans its whole buffer.
fn boundary_object<'h, T: Object>(value: Managed<'h, Any>) -> Result<Managed<'h, T>> {
    if std::any::TypeId::of::<T>() == std::any::TypeId::of::<Bytes>() {
        return BytesArg::decode(value)?.into_whole()?.erase().downcast::<T>();
    }
    value.downcast::<T>()
}
fn boundary_value<'h, T: Object>(scope: &Scope<'h>, value: Managed<'h, T>) -> Result<Managed<'h, Any>> {
    if std::any::TypeId::of::<T>() == std::any::TypeId::of::<Bytes>() {
        return super::bytes::uint8_array(scope, value.erase().downcast::<Bytes>()?);
    }
    Ok(value.erase())
}
impl<T: Object> ValueCodec for Pinned<T> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        boundary_value(scope, self.get(scope)?)
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        boundary_object::<T>(value)?.pin()
    }
}
impl<T: Object> ValueCodec for SendPinned<T> {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        boundary_value(scope, self.get(scope)?)
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        boundary_object::<T>(value)?.pin()?.into_send()
    }
}

macro_rules! pinned_argument {
    ($pin:ident) => {
        impl<T: Object> Arguments for $pin<T> {
            fn encode<'h>(self, scope: &Scope<'h>) -> Result<Vec<Managed<'h, Any>>> {
                Ok(vec![ValueCodec::encode(self, scope)?])
            }
            fn decode(mut values: Vec<Managed<'_, Any>>) -> Result<Self> {
                if values.len() != 1 {
                    return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
                }
                ValueCodec::decode(values.pop().unwrap())
            }
        }
    };
}
pinned_argument!(Pinned);
pinned_argument!(SendPinned);
