//! Domain packets are owned TC-A0 trees. Borrowed frame leaves are copied
//! only when a packet must outlive the authenticated receive buffer.
use crate::dev::Value as V;
pub type Value = V<'static>;

pub trait Fields<'a> {
    fn get(&self, key: &str) -> Option<&V<'a>>;
    fn field(&self, key: &str) -> &V<'a> {
        self.get(key).unwrap_or(&V::Null)
    }
    fn at(&self, index: usize) -> &V<'a>;
    fn slot(&mut self, key: &'static str) -> &mut V<'a>;
    fn as_array(&self) -> Option<&[V<'a>]>;
    fn as_str(&self) -> Option<&str>;
    fn as_bool(&self) -> Option<bool>;
    fn as_u64(&self) -> Option<u64>;
    fn as_i64(&self) -> Option<i64>;
    fn as_f64(&self) -> Option<f64>;
    fn is_null(&self) -> bool;
}
impl<'a> Fields<'a> for V<'a> {
    fn get(&self, key: &str) -> Option<&V<'a>> {
        let V::Map(m) = self else { return None };
        m.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }
    fn at(&self, index: usize) -> &V<'a> {
        self.as_array()
            .and_then(|a| a.get(index))
            .unwrap_or(&V::Null)
    }
    fn slot(&mut self, key: &'static str) -> &mut V<'a> {
        let V::Map(m) = self else {
            panic!("expected domain map")
        };
        if let Some(i) = m.iter().position(|(k, _)| k == key) {
            return &mut m[i].1;
        }
        m.push((key.into(), V::Null));
        &mut m.last_mut().unwrap().1
    }
    fn as_array(&self) -> Option<&[V<'a>]> {
        if let V::Array(a) = self {
            Some(a)
        } else {
            None
        }
    }
    fn as_str(&self) -> Option<&str> {
        if let V::Text(s) = self {
            Some(s)
        } else {
            None
        }
    }
    fn as_bool(&self) -> Option<bool> {
        if let V::Bool(b) = self {
            Some(*b)
        } else {
            None
        }
    }
    fn as_u64(&self) -> Option<u64> {
        if let V::Uint(u) = self {
            Some(*u)
        } else {
            None
        }
    }
    fn as_i64(&self) -> Option<i64> {
        match self {
            V::Uint(u) => i64::try_from(*u).ok(),
            V::Negative(n) => Some(!i64::try_from(*n).ok()?),
            _ => None,
        }
    }
    fn as_f64(&self) -> Option<f64> {
        match self {
            V::Uint(u) => Some(*u as f64),
            V::Negative(n) => Some(-1. - *n as f64),
            V::Float(f) => Some(*f),
            _ => None,
        }
    }
    fn is_null(&self) -> bool {
        matches!(self, V::Null)
    }
}

pub trait ToValue {
    fn to_value(&self) -> Value;
}
impl ToValue for V<'_> {
    fn to_value(&self) -> Value {
        match self {
            V::Null => V::Null,
            V::Bool(b) => V::Bool(*b),
            V::Uint(u) => V::Uint(*u),
            V::Negative(n) => V::Negative(*n),
            V::Float(f) => V::Float(*f),
            V::Text(s) => V::Text(s.to_string().into()),
            V::Bytes(b) => V::Bytes(b.to_vec().into()),
            V::Array(a) => a.to_value(),
            V::Map(m) => V::Map(
                m.iter()
                    .map(|(k, v)| (k.to_string().into(), v.to_value()))
                    .collect(),
            ),
            _ => unreachable!("unsupported TC-A0 value"),
        }
    }
}
impl<T: ToValue + ?Sized> ToValue for &T {
    fn to_value(&self) -> Value {
        (**self).to_value()
    }
}
impl<T: ToValue> ToValue for Option<T> {
    fn to_value(&self) -> Value {
        self.as_ref().map_or(V::Null, ToValue::to_value)
    }
}
impl<T: ToValue> ToValue for [T] {
    fn to_value(&self) -> Value {
        V::Array(self.iter().map(ToValue::to_value).collect())
    }
}
impl ToValue for String {
    fn to_value(&self) -> Value {
        self.as_str().to_value()
    }
}
impl<T: ToValue, const N: usize> ToValue for [T; N] {
    fn to_value(&self) -> Value {
        self.as_slice().to_value()
    }
}
impl ToValue for str {
    fn to_value(&self) -> Value {
        V::Text(self.to_owned().into())
    }
}
impl ToValue for bool {
    fn to_value(&self) -> Value {
        V::Bool(*self)
    }
}
macro_rules! numbers {
    ($($t:ty),*) => {$(impl ToValue for $t {fn to_value(&self)->Value {
        let n = *self as i128;
        if n < 0 { V::Negative(!n as u64) } else { V::Uint(n as u64) }
    }})*}
}
numbers!(u8, u16, u32, u64, usize, i8, i16, i32, i64, isize);
impl ToValue for f64 {
    fn to_value(&self) -> Value {
        if self.is_finite() {
            V::Float(*self)
        } else {
            V::Null
        }
    }
}
impl ToValue for f32 {
    fn to_value(&self) -> Value {
        f64::from(*self).to_value()
    }
}

/// Construct a TC-A0 tree without a serialization round trip.
#[macro_export]
macro_rules! value {
    ({}) => { $crate::Value::Map(Vec::new()) };
    ({$($items:tt)*}) => {{ let mut entries = Vec::new(); $crate::value!(@map entries $($items)* ,); $crate::Value::Map(entries) }};
    (@map $m:ident $(,)*) => {};
    (@map $m:ident $k:literal : {$($v:tt)*}, $($rest:tt)*) => {{
        $m.push(($k.into(), $crate::value!({$($v)*}))); $crate::value!(@map $m $($rest)*);
    }};
    (@map $m:ident $k:literal : [$($v:tt)*], $($rest:tt)*) => {{
        $m.push(($k.into(), $crate::value!([$($v)*]))); $crate::value!(@map $m $($rest)*);
    }};
    (@map $m:ident $k:literal : null, $($rest:tt)*) => {{
        $m.push(($k.into(), $crate::Value::Null)); $crate::value!(@map $m $($rest)*);
    }};
    (@map $m:ident $k:literal : $v:expr, $($rest:tt)*) => {{
        $m.push(($k.into(), $crate::value!($v))); $crate::value!(@map $m $($rest)*);
    }};
    ([$({$($item:tt)*}),+ $(,)?]) => { $crate::Value::Array(vec![$($crate::value!({$($item)*})),+]) };
    ([$($item:expr),* $(,)?]) => { $crate::Value::Array(vec![$($crate::value!($item)),*]) };
    ($v:expr) => {{ use $crate::ToValue as _; ($v).to_value() }};
}
