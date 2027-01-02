//! The types of a signature, which TypeScript builds from its literals.
use lith::{Error, Pinned, Scope};
use lith_core::com::types::{Scalar, Signature, Type};
use lith_core::com::Interface;
use lith_core::winrt::Guid;
use std::sync::Arc;

/// An interface of classic COM.
#[lith::class]
#[repr(C)]
pub struct ComInterface {
    pub(crate) interface: Interface,
}
#[lith::methods]
impl ComInterface {
    pub fn of(name: String, id: String) -> Result<ComInterface, Error> {
        let id = Guid::parse(&id).ok_or_else(|| Error::Type { expected: "", actual: format!("\"{id}\" is no identifier of an interface, such as \"000214F9-0000-0000-C000-000000000046\"") })?;
        Ok(ComInterface { interface: Interface { name: name.into(), ids: vec![id] } })
    }
    /// It extends this one as well.
    #[lith(receiver)]
    pub fn extends(this: Pinned<ComInterface>, scope: &mut Scope<'_>, other: Pinned<ComInterface>) -> lith::Result<()> {
        let ids = other.get(scope)?.with(scope, |o| o.interface.ids.clone())?;
        this.get(scope)?.with_mut(scope, |i| i.interface.ids.extend(ids))
    }
}
impl ComInterface {
    pub(crate) fn of_program(scope: &mut Scope<'_>, interface: &Pinned<ComInterface>) -> lith::Result<Interface> {
        interface.get(scope)?.with(scope, |i| i.interface.clone())
    }
}

#[lith::class]
#[repr(C)]
pub struct ComType {
    of: Arc<Type>,
}
impl ComType {
    fn new(of: Type) -> ComType {
        ComType { of: Arc::new(of) }
    }
    pub(crate) fn get(scope: &mut Scope<'_>, t: &Pinned<ComType>) -> lith::Result<Arc<Type>> {
        t.get(scope)?.with(scope, |t| t.of.clone())
    }
}
fn unknown<T>(number: u32) -> Result<T, Error> {
    Err(Error::Message(format!("lith: com: there is no type {number}")))
}
#[lith::methods]
impl ComType {
    /// The number of a `Scalar`.
    pub fn scalar(number: u32) -> Result<ComType, Error> {
        Scalar::of(number).map_or_else(|| unknown(number), |s| Ok(ComType::new(Type::Scalar(s))))
    }
    /// The numbers are those of `plainOf` in windows.ts.
    pub fn plain(number: u32) -> Result<ComType, Error> {
        Ok(ComType::new(match number {
            0 => Type::Void,
            1 => Type::Text,
            2 => Type::Guid,
            3 => Type::Any,
            4 => Type::Unknown,
            5 => Type::Bool32,
            6 => Type::Hresult,
            7 => Type::Wide { owned: true },
            8 => Type::Wide { owned: false },
            9 => Type::Bstr,
            10 => Type::Pointer,
            11 => Type::Variant,
            12 => Type::PropVariant,
            _ => return unknown(number),
        }))
    }
    /// A class, an interface or a delegate of the Windows Runtime, by its full name.
    pub fn named(name: String) -> ComType {
        ComType::new(Type::Named(name.into()))
    }
    pub fn generic(scope: &mut Scope<'_>, name: String, of: Pinned<ComTypes>) -> lith::Result<ComType> {
        let of = of.get(scope)?.with(scope, |o| o.types.iter().map(|t| t.1.clone()).collect())?;
        Ok(ComType::new(Type::Generic(name.into(), of)))
    }
    pub fn enumeration(name: String) -> ComType {
        ComType::new(Type::Enum(name.into()))
    }
    pub fn structure(scope: &mut Scope<'_>, name: String, fields: Pinned<ComTypes>) -> lith::Result<ComType> {
        let fields = fields.get(scope)?.with(scope, |f| f.types.clone())?;
        Ok(ComType::new(Type::Struct(name.into(), fields)))
    }
    pub fn delegate(scope: &mut Scope<'_>, of: Pinned<ComType>, parameters: Pinned<ComTypes>, result: Pinned<ComType>) -> lith::Result<ComType> {
        Ok(ComType::new(Type::Delegate(ComType::get(scope, &of)?, Arc::new(signature(scope, &parameters, &result)?))))
    }
    pub fn array(scope: &mut Scope<'_>, of: Pinned<ComType>) -> lith::Result<ComType> {
        Ok(ComType::new(Type::Array(ComType::get(scope, &of)?)))
    }
    /// A pointer to a value. `size`: the argument with the number of the items of an array, or -1.
    pub fn pointer(scope: &mut Scope<'_>, of: Pinned<ComType>, out: bool, size: i32) -> lith::Result<ComType> {
        let (of, size) = (ComType::get(scope, &of)?, usize::try_from(size).ok());
        Ok(ComType::new(if out { Type::Out(of, size) } else { Type::In(of, size) }))
    }
    pub fn interface(scope: &mut Scope<'_>, of: Pinned<ComInterface>) -> lith::Result<ComType> {
        let of = ComInterface::of_program(scope, &of)?;
        Ok(ComType::new(of.ids.first().map_or(Type::Unknown, |id| Type::Interface(of.name.clone(), *id))))
    }
    /// Whether this version of Windows has it.
    pub fn exists(&self) -> bool {
        lith_core::com::runtime::exists(&self.of)
    }
}

/// Types, and the names of those that are fields.
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct ComTypes {
    types: Vec<(Arc<str>, Arc<Type>)>,
}
#[lith::methods]
impl ComTypes {
    #[lith(constructor)]
    pub fn new() -> ComTypes {
        ComTypes::default()
    }
    #[lith(receiver)]
    pub fn add(this: Pinned<ComTypes>, scope: &mut Scope<'_>, name: String, of: Pinned<ComType>) -> lith::Result<()> {
        let of = ComType::get(scope, &of)?;
        this.get(scope)?.with_mut(scope, |t| t.types.push((name.into(), of)))
    }
}
pub(crate) fn signature(scope: &mut Scope<'_>, arguments: &Pinned<ComTypes>, result: &Pinned<ComType>) -> lith::Result<Signature> {
    let arguments = arguments.get(scope)?.with(scope, |t| t.types.iter().map(|t| t.1.clone()).collect())?;
    Ok(Signature { arguments, result: ComType::get(scope, result)? })
}
