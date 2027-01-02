//! What a signature can say, as TypeScript declares it: the types of the Windows Runtime and those of classic COM.
use crate::winrt::Guid;
use std::fmt;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Scalar { Boolean, Int8, UInt8, Int16, UInt16, Int32, UInt32, Int64, UInt64, Single, Double, Char16 }
impl Scalar {
    const ALL: [(Scalar, &'static str, usize); 12] = [
        (Scalar::Boolean, "Boolean", 1), (Scalar::Int8, "Int8", 1), (Scalar::UInt8, "UInt8", 1), (Scalar::Int16, "Int16", 2), (Scalar::UInt16, "UInt16", 2), (Scalar::Int32, "Int32", 4),
        (Scalar::UInt32, "UInt32", 4), (Scalar::Int64, "Int64", 8), (Scalar::UInt64, "UInt64", 8), (Scalar::Single, "Single", 4), (Scalar::Double, "Double", 8), (Scalar::Char16, "Char16", 2),
    ];
    /// The number is that of `scalarOf` in windows.ts.
    pub fn of(number: u32) -> Option<Scalar> { Scalar::ALL.get(number as usize).map(|s| s.0) }
    pub fn name(self) -> &'static str { Scalar::ALL[self as usize].1 }
    pub fn size(self) -> usize { Scalar::ALL[self as usize].2 }
    pub fn is_float(self) -> bool { matches!(self, Scalar::Single | Scalar::Double) }
}

/// A type as it was declared. Names are full ones, without the number of parameters that metadata adds to a generic one.
#[derive(Clone, Debug, PartialEq)]
pub enum Type {
    Void,
    Scalar(Scalar),
    /// An HSTRING
    Text,
    Guid,
    /// `Object`, which is IInspectable
    Any,
    /// A class, an interface or a delegate
    Named(Arc<str>),
    Generic(Arc<str>, Vec<Arc<Type>>),
    Enum(Arc<str>),
    Struct(Arc<str>, Vec<(Arc<str>, Arc<Type>)>),
    /// A delegate with the signature of its one method
    Delegate(Arc<Type>, Arc<Signature>),
    Array(Arc<Type>),
    /// A pointer to a value that the callee reads. For an array: the argument that has the number of its items.
    In(Arc<Type>, Option<usize>),
    /// A pointer to a value that the callee writes.
    Out(Arc<Type>, Option<usize>),

    // ---- of classic COM
    Interface(Arc<str>, Guid),
    /// IUnknown
    Unknown,
    Bool32,
    Hresult,
    /// UTF-16 with a zero at the end. Who gets a `PWSTR` frees it, and nobody a `PCWSTR`.
    Wide { owned: bool },
    Bstr,
    Pointer,
    Variant,
    PropVariant,
}

impl fmt::Display for Type {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fn list(f: &mut fmt::Formatter<'_>, types: &[Arc<Type>]) -> fmt::Result {
            types.iter().enumerate().try_for_each(|(i, t)| write!(f, "{}{t}", if i > 0 { ", " } else { "" }))
        }
        match self {
            Type::Void => f.write_str("void"),
            Type::Scalar(s) => f.write_str(s.name()),
            Type::Text => f.write_str("String"),
            Type::Guid => f.write_str("Guid"),
            Type::Any => f.write_str("Object"),
            Type::Named(name) | Type::Interface(name, _) => f.write_str(short(name)),
            Type::Generic(name, of) => {
                write!(f, "{}<", short(name))?;
                list(f, of)?;
                f.write_str(">")
            }
            Type::Enum(name) => write!(f, "enum {name}"),
            Type::Struct(name, _) => write!(f, "struct {}", short(name)),
            Type::Delegate(name, _) => name.fmt(f),
            Type::Array(of) => write!(f, "{of}[]"),
            Type::In(of, _) => write!(f, "in {of}"),
            Type::Out(of, _) => write!(f, "out {of}"),
            Type::Unknown => f.write_str("IUnknown"),
            Type::Bool32 => f.write_str("BOOL"),
            Type::Hresult => f.write_str("HRESULT"),
            Type::Wide { owned } => f.write_str(if *owned { "PWSTR" } else { "PCWSTR" }),
            Type::Bstr => f.write_str("BSTR"),
            Type::Pointer => f.write_str("pointer"),
            Type::Variant => f.write_str("VARIANT"),
            Type::PropVariant => f.write_str("PROPVARIANT"),
        }
    }
}
/// What TypeScript writes short: `fullName` in windows.ts has the same names.
const SHORT: [(&str, &[&str]); 2] = [
    ("Windows.Foundation.Collections.", &["IIterable", "IIterator", "IVector", "IVectorView", "IMap", "IMapView", "IKeyValuePair", "IObservableVector", "IObservableMap",
        "IVectorChangedEventArgs", "IMapChangedEventArgs", "VectorChangedEventHandler", "MapChangedEventHandler"]),
    ("Windows.Foundation.", &["IReference", "IReferenceArray", "IAsyncAction", "IAsyncActionWithProgress", "IAsyncOperation", "IAsyncOperationWithProgress", "TypedEventHandler", "EventHandler",
        "DateTime", "TimeSpan", "EventRegistrationToken", "HResult", "Point", "Size", "Rect"]),
];
pub(crate) fn short(name: &str) -> &str {
    SHORT.iter().find_map(|(space, names)| name.strip_prefix(space).filter(|n| names.contains(n))).unwrap_or(name)
}

#[derive(Clone, Debug, PartialEq)]
pub struct Signature { pub arguments: Vec<Arc<Type>>, pub result: Arc<Type> }
impl fmt::Display for Signature {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "(")?;
        for (i, t) in self.arguments.iter().enumerate() { write!(f, "{}{t}", if i > 0 { ", " } else { "" })?; }
        write!(f, ") returns {}", self.result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_type_is_printed_as_it_is_written() {
        let uri = Arc::new(Type::Named("Windows.Foundation.Uri".into()));
        let list = Arc::new(Type::Generic("Windows.Foundation.Collections.IVectorView".into(), vec![uri.clone()]));
        let signature = Signature { arguments: vec![Type::Out(Arc::new(Type::Scalar(Scalar::Int32)), None).into(), Type::Array(Arc::new(Type::Scalar(Scalar::UInt8))).into()], result: list };
        assert_eq!(signature.to_string(), "(out Int32, UInt8[]) returns IVectorView<Windows.Foundation.Uri>");
        for (i, (scalar, ..)) in Scalar::ALL.iter().enumerate() { assert_eq!(*scalar as usize, i); }
    }
}
