//! Types as they are in memory, and methods as entries of a table.
use super::callee::Machine;
use super::metadata::{self, Found, Pass};
use super::types::{Scalar, Signature, Type};
use super::{Entry, Fail, Result};
use super::call::Leaf;
use super::abi::Guid;
use std::sync::Arc;

pub(super) enum Shape {
    Scalar(Scalar),
    Enum { unsigned: bool },
    Text,
    Guid,
    Bool32,
    Hresult,
    Wide { owned: bool },
    Bstr,
    Pointer,
    Variant,
    PropVariant,
    /// An object of any kind, for which a string or a boolean can be given
    Any,
    Object { id: Guid, name: Arc<str> },
    /// `IReference`: a value, or null
    Reference { of: Arc<Shape>, get: Guid, t: Type },
    /// A collection. `live`: what comes is the object itself, because its owner sees what is changed in it.
    Items { id: Guid, iterable: Guid, of: Arc<Shape>, live: bool, t: Type },
    Pair { id: Guid, t: Type },
    Delegate { id: Guid, t: Type },
    Struct { size: usize, align: usize, fields: Vec<(Arc<str>, usize, Arc<Shape>)> },
}
impl Shape {
    pub fn size(&self) -> usize {
        match self {
            Shape::Scalar(s) => s.size(),
            Shape::Enum { .. } | Shape::Bool32 | Shape::Hresult => 4,
            Shape::Guid => 16,
            Shape::Variant | Shape::PropVariant => 24,
            Shape::Struct { size, .. } => *size,
            _ => 8,
        }
    }
    fn align(&self) -> usize {
        match self {
            Shape::Guid => 4,
            Shape::Variant | Shape::PropVariant => 8,
            Shape::Struct { align, .. } => *align,
            _ => self.size(),
        }
    }
    fn leaves(&self, at: usize, all: &mut Vec<Leaf>) {
        match self {
            Shape::Struct { fields, .. } => fields.iter().for_each(|(_, offset, of)| of.leaves(at + offset, all)),
            _ => all.push(Leaf { offset: at, width: self.size(), float: matches!(self, Shape::Scalar(s) if s.is_float()) }),
        }
    }
    /// The argument that a value of this type is.
    pub fn machine(&self) -> Machine {
        match self {
            Shape::Scalar(s) if s.is_float() => Machine::Float,
            Shape::Struct { .. } | Shape::Guid | Shape::Variant | Shape::PropVariant => {
                let mut leaves = Vec::new();
                self.leaves(0, &mut leaves);
                Machine::Struct(self.size(), leaves)
            }
            _ => Machine::Word,
        }
    }
}

pub(super) const COLLECTIONS: &str = "Windows.Foundation.Collections.";
pub(super) fn generic(space: &str, name: &str, of: &[Arc<Type>]) -> Type { Type::Generic(format!("{space}{name}").into(), of.to_vec()) }

pub(super) fn shape(t: &Type) -> Result<Arc<Shape>> {
    let object = || Ok(Shape::Object { id: metadata::id(t)?, name: t.to_string().into() });
    Ok(Arc::new(match t {
        Type::Scalar(s) => Shape::Scalar(*s),
        Type::Enum(name) => Shape::Enum { unsigned: metadata::is_unsigned(name)? },
        Type::Text => Shape::Text,
        Type::Guid => Shape::Guid,
        Type::Bool32 => Shape::Bool32,
        Type::Hresult => Shape::Hresult,
        Type::Wide { owned } => Shape::Wide { owned: *owned },
        Type::Bstr => Shape::Bstr,
        Type::Pointer => Shape::Pointer,
        Type::Variant => Shape::Variant,
        Type::PropVariant => Shape::PropVariant,
        Type::Any => Shape::Any,
        Type::Delegate(..) => Shape::Delegate { id: metadata::id(t)?, t: t.clone() },
        Type::Named(_) | Type::Interface(..) | Type::Unknown => object()?,
        Type::Generic(name, of) => {
            let items = |element: &Type, live| -> Result<Shape> {
                let iterable = metadata::id(&generic(COLLECTIONS, "IIterable", &[Arc::new(element.clone())]))?;
                Ok(Shape::Items { id: metadata::id(t)?, iterable, of: shape(element)?, live, t: t.clone() })
            };
            match (name.strip_prefix(COLLECTIONS), &of[..]) {
                (Some("IIterable" | "IVectorView"), [of]) => items(of, false)?,
                (Some("IVector"), [of]) => items(of, true)?,
                (Some("IMapView"), _) => items(&generic(COLLECTIONS, "IKeyValuePair", of), false)?,
                (Some("IMap"), _) => items(&generic(COLLECTIONS, "IKeyValuePair", of), true)?,
                (Some("IKeyValuePair"), _) => Shape::Pair { id: metadata::id(t)?, t: t.clone() },
                (None, [of]) if &**name == "Windows.Foundation.IReference" => Shape::Reference { of: shape(of)?, get: metadata::id(t)?, t: t.clone() },
                _ => object()?,
            }
        }
        Type::Struct(_, fields) => {
            let (mut end, mut align, mut all) = (0usize, 1, Vec::new());
            for (name, t) in fields {
                let of = shape(t)?;
                let at = end.next_multiple_of(of.align());
                end = at + of.size();
                align = align.max(of.align());
                all.push((name.clone(), at, of));
            }
            Shape::Struct { size: end.next_multiple_of(align), align, fields: all }
        }
        Type::Void | Type::Array(_) | Type::In(..) | Type::Out(..) => return Err(Fail::Type(format!("{t} is not the type of a value"))),
    }))
}

/// How an argument goes.
pub(super) enum Way {
    Value,
    /// A pointer to one value that the callee reads
    Reference,
    /// A pointer to one value that the callee writes
    Out,
    /// The number of items, and a pointer to them. `fill`: the callee writes them.
    Array { fill: bool },
    /// Pointers to both, which the callee writes: it makes the array.
    Made,
    /// A pointer to items, whose number another argument has. Without one the callee knows it from elsewhere.
    Items { fill: bool, count: Option<usize> },
}
pub(super) struct Argument { pub shape: Arc<Shape>, pub way: Way }
pub(super) enum Given {
    Nothing,
    /// Written through the last argument
    Value(Arc<Shape>),
    Array(Arc<Shape>),
    /// In the register
    Direct(Arc<Shape>),
}
pub(super) struct Method {
    pub label: Arc<str>,
    pub id: Guid,
    pub slot: usize,
    pub arguments: Vec<Argument>,
    pub result: Given,
}
impl Method {
    /// The arguments in the order of the machine, without `this`.
    pub fn machine(&self) -> Vec<Machine> {
        let mut all: Vec<_> = self.arguments.iter().flat_map(|a| match a.way {
            Way::Value => vec![a.shape.machine()],
            Way::Array { .. } | Way::Made => vec![Machine::Word; 2],
            _ => vec![Machine::Word],
        }).collect();
        match self.result {
            Given::Value(_) => all.push(Machine::Word),
            Given::Array(_) => all.extend([Machine::Word, Machine::Word]),
            _ => {}
        }
        all
    }

    pub fn of(found: &Found, mine: Option<&Signature>, label: Arc<str>) -> Result<Method> {
        let declared = |i: usize| mine.map(|m| match &*m.arguments[i] { Type::Out(of, _) => of, _ => &m.arguments[i] });
        let arguments = found.parameters.iter().enumerate().map(|(i, (t, pass))| {
            // a delegate of the program has its signature with it
            let t = declared(i).unwrap_or(t);
            let (t, way) = match (&**t, pass) {
                (Type::Array(of), Pass::Out) => (of, Way::Made),
                (Type::Array(of), pass) => (of, Way::Array { fill: *pass == Pass::Fill }),
                (_, Pass::Out) => (t, Way::Out),
                (_, Pass::Reference) => (t, Way::Reference),
                _ => (t, Way::Value),
            };
            Ok(Argument { shape: shape(t)?, way })
        }).collect::<Result<_>>()?;
        let result = match &**mine.map_or(&found.result, |m| &m.result) {
            Type::Void => Given::Nothing,
            Type::Array(of) => Given::Array(shape(of)?),
            t => Given::Value(shape(t)?),
        };
        Ok(Method { label, id: found.id, slot: found.slot, arguments, result })
    }
    /// An entry of classic COM, where the declaration is all that is known.
    pub fn entry(e: &Entry, label: Arc<str>) -> Result<Method> {
        if e.slot < 3 { return Err(Fail::Type(format!("{label}: the first three entries are those of IUnknown, which are not for programs"))) }
        let wrong = |i: usize, why: &str| Fail::Type(format!("{label}: argument {} {why}", i + 1));
        let all = &e.signature.arguments;
        let arguments = all.iter().enumerate().map(|(i, t)| {
            let (t, way) = match &**t {
                Type::In(of, count) | Type::Out(of, count) => {
                    let out = matches!(**t, Type::Out(..));
                    match &**of {
                        Type::Array(of) => {
                            if out && count.is_none() { return Err(wrong(i, "is an array that is written, so it needs `size`, the number of the argument that has its length")) }
                            (of, Way::Items { fill: out, count: *count })
                        }
                        _ => (of, if out { Way::Out } else { Way::Reference }),
                    }
                }
                Type::Array(_) => return Err(wrong(i, "is an array, which COM passes as a pointer: { in: … } or { out: … }")),
                _ => (t, Way::Value),
            };
            if let Way::Items { count: Some(n), .. } = way {
                if !matches!(all.get(n).map(|t| &**t), Some(Type::Scalar(s)) if !s.is_float() && !matches!(s, Scalar::Boolean | Scalar::Char16)) {
                    return Err(wrong(i, "has a `size` that is not the number of an argument with a length"));
                }
            }
            Ok(Argument { shape: shape(t)?, way })
        }).collect::<Result<_>>()?;
        let result = match (&*e.signature.result, e.direct) {
            (Type::Void, false) => Given::Nothing,
            (t, false) => Given::Value(shape(t)?),
            (Type::Void, true) => Given::Direct(Arc::new(Shape::Struct { size: 0, align: 1, fields: Vec::new() })),
            (t, true) => {
                let shape = shape(t)?;
                if !matches!(shape.machine(), Machine::Word) { return Err(Fail::Type(format!("{label} returns {t}, which is not supported for a method that returns no HRESULT"))) }
                Given::Direct(shape)
            }
        };
        let id = *e.interface.ids.first().ok_or_else(|| Fail::Type(format!("{label} has no interface")))?;
        Ok(Method { label, id, slot: e.slot, arguments, result })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::call::tests::{aggregates, Field};

    fn declared(of: &Field) -> Type {
        match of {
            Field::Single => Type::Scalar(Scalar::Single),
            Field::Double => Type::Scalar(Scalar::Double),
            Field::Int32 => Type::Scalar(Scalar::Int32),
            Field::Struct(of) => Type::Struct("Probe".into(), of.iter().map(|f| ("field".into(), declared(f).into())).collect()),
        }
    }

    /// The tests of `winrt::call` go on from these places.
    #[test]
    fn a_struct_has_its_fields_where_c_has_them() {
        for (row, of) in aggregates() {
            let mut want = Vec::new();
            let size = of.leaves(0, &mut want);
            let Machine::Struct(found, leaves) = shape(&declared(&of)).unwrap().machine() else { panic!("{row:?}") };
            let places = |all: &[Leaf]| all.iter().map(|l| (l.offset, l.width, l.float)).collect::<Vec<_>>();
            assert_eq!((found, places(&leaves)), (size, places(&want)), "{row:?}");
        }
    }
}
