use super::*;

/// Owned conversions used by the native function adapter; no raw Values escape.
pub trait ValueCodec: Sized + 'static {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>>;
    fn decode(value: Managed<'_, Any>) -> Result<Self>;
    #[doc(hidden)]
    fn await_return() -> bool {
        true
    }
}

/// A record that Rust makes and TS reads: a `#[lith::class]` whose value, made off the isolate (in an async export,
/// a stream item, a `Vec` of them), becomes its managed object when it crosses. Its d.ts is generated like any class;
/// there are no positional arrays or byte records at the boundary.
#[doc(hidden)]
#[doc(hidden)]
#[macro_export]
macro_rules! native_by_value {
    ($($class:ty),+ $(,)?) => {$(
        impl $crate::kernel::ValueCodec for $class {
            fn encode<'h>(self, scope: &$crate::kernel::Scope<'h>) -> $crate::kernel::Result<$crate::kernel::Managed<'h, $crate::kernel::Any>> {
                Ok(self.into_managed(scope)?.erase())
            }
            fn decode(_: $crate::kernel::Managed<'_, $crate::kernel::Any>) -> $crate::kernel::Result<Self> {
                Err($crate::kernel::Error::Type { expected: stringify!($class), actual: "a value from TS".into() })
            }
        }
    )+};
}

impl ValueCodec for Immediate {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        Ok(scope.immediate(self))
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        value.immediate()?.ok_or_else(|| Error::Type {
            expected: "Immediate",
            actual: "object".into(),
        })
    }
}
impl ValueCodec for () {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        ValueCodec::encode(Immediate::Undefined, scope)
    }
    fn decode(_: Managed<'_, Any>) -> Result<Self> {
        Ok(())
    }
}
macro_rules! primitive {
    ($t:ty, $variant:ident) => {
        impl ValueCodec for $t {
            fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
                ValueCodec::encode(Immediate::$variant(self), scope)
            }
            fn decode(value: Managed<'_, Any>) -> Result<Self> {
                match <Immediate as ValueCodec>::decode(value)? {
                    Immediate::$variant(v) => Ok(v),
                    v => Err(Error::Type {
                        expected: stringify!($t),
                        actual: format!("{v:?}"),
                    }),
                }
            }
        }
    };
}
primitive!(f64, Number);
primitive!(bool, Boolean);
impl ValueCodec for std::string::String {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Managed<'h, Any>> {
        Ok(String::new(scope, &self)?.erase())
    }
    fn decode(value: Managed<'_, Any>) -> Result<Self> {
        Ok(value.downcast::<String>()?.to_str()?.into_owned())
    }
}
pub trait Arguments: Sized + 'static {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Vec<Managed<'h, Any>>>;
    fn decode(values: Vec<Managed<'_, Any>>) -> Result<Self>;
}
impl Arguments for () {
    fn encode<'h>(self, _: &Scope<'h>) -> Result<Vec<Managed<'h, Any>>> {
        Ok(vec![])
    }
    fn decode(values: Vec<Managed<'_, Any>>) -> Result<Self> {
        if values.is_empty() {
            Ok(())
        } else {
            Err(Error::Status(abi::STATUS_INVALID_ARGUMENT))
        }
    }
}
macro_rules! single_arg {
    ($($t:ty),*) => { $(impl Arguments for $t {
        fn encode<'h>(self, scope: &Scope<'h>) -> Result<Vec<Managed<'h, Any>>> { Ok(vec![ValueCodec::encode(self, scope)?]) }
        fn decode(mut values: Vec<Managed<'_, Any>>) -> Result<Self> {
            if values.len() != 1 { return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT)); }
            ValueCodec::decode(values.pop().unwrap())
        }
    })* };
}
single_arg!(Immediate, f64, bool, i64, u64, std::string::String);
impl<X: ValueCodec, Y: ValueCodec> Arguments for (X, Y) {
    fn encode<'h>(self, scope: &Scope<'h>) -> Result<Vec<Managed<'h, Any>>> {
        Ok(vec![self.0.encode(scope)?, self.1.encode(scope)?])
    }
    fn decode(mut values: Vec<Managed<'_, Any>>) -> Result<Self> {
        if values.len() != 2 {
            return Err(Error::Status(abi::STATUS_INVALID_ARGUMENT));
        }
        let y = Y::decode(values.pop().unwrap())?;
        Ok((X::decode(values.pop().unwrap())?, y))
    }
}
