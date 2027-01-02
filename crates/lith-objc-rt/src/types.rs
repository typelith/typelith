//! The types of a signature, which TypeScript builds from its literals.
use lith::{Error, Pinned, Scope};
use lith_core::objc::types::{Object, Scalar, Signature, Type};
use std::sync::Arc;

#[lith::class]
#[repr(C)]
pub struct ObjcType {
    of: Arc<Type>,
}
impl ObjcType {
    fn new(of: Type) -> ObjcType {
        ObjcType { of: Arc::new(of) }
    }
    pub(crate) fn of(scope: &mut Scope<'_>, t: &Pinned<ObjcType>) -> lith::Result<Arc<Type>> {
        t.get(scope)?.with(scope, |t| t.of.clone())
    }
}
fn unknown<T>(number: u32) -> Result<T, Error> {
    Err(Error::Message(format!("lith: objc: there is no type {number}")))
}
#[lith::methods]
impl ObjcType {
    /// The number of a `Scalar`.
    pub fn scalar(number: u32) -> Result<ObjcType, Error> {
        Scalar::of(number).map_or_else(|| unknown(number), |s| Ok(ObjcType::new(Type::Scalar(s))))
    }
    /// The numbers are those of `plainOf` in objc.ts.
    pub fn plain(number: u32) -> Result<ObjcType, Error> {
        Ok(ObjcType::new(match number {
            0 => Type::Void,
            1 => Type::Selector,
            2 => Type::Pointer,
            3 => Type::Error,
            4 => Type::Object(Object::Any(None)),
            5 => Type::Object(Object::Class),
            6 => Type::Object(Object::Foundation),
            7 => Type::Object(Object::Text),
            8 => Type::Object(Object::Number),
            9 => Type::Object(Object::Data),
            10 => Type::Object(Object::Fault),
            _ => return unknown(number),
        }))
    }
    /// An object of a class, or of `id<Protocol>`.
    pub fn object(name: String) -> ObjcType {
        ObjcType::new(Type::Object(Object::Any(Some(name))))
    }
    pub fn array(scope: &mut Scope<'_>, of: Pinned<ObjcType>) -> lith::Result<ObjcType> {
        Ok(ObjcType::new(Type::Object(Object::List(ObjcType::of(scope, &of)?))))
    }
    pub fn set(scope: &mut Scope<'_>, of: Pinned<ObjcType>) -> lith::Result<ObjcType> {
        Ok(ObjcType::new(Type::Object(Object::Set(ObjcType::of(scope, &of)?))))
    }
    pub fn dictionary(scope: &mut Scope<'_>, key: Pinned<ObjcType>, value: Pinned<ObjcType>) -> lith::Result<ObjcType> {
        Ok(ObjcType::new(Type::Object(Object::Map(ObjcType::of(scope, &key)?, ObjcType::of(scope, &value)?))))
    }
    /// A pointer to one value.
    pub fn out(scope: &mut Scope<'_>, of: Pinned<ObjcType>) -> lith::Result<ObjcType> {
        Ok(ObjcType::new(Type::Out(ObjcType::of(scope, &of)?)))
    }
    pub fn structure(scope: &mut Scope<'_>, fields: Pinned<ObjcTypes>) -> lith::Result<ObjcType> {
        Ok(ObjcType::new(Type::Struct(fields.get(scope)?.with(scope, |f| f.types.clone())?)))
    }
    pub fn block(scope: &mut Scope<'_>, parameters: Pinned<ObjcTypes>, result: Pinned<ObjcType>) -> lith::Result<ObjcType> {
        Ok(ObjcType::new(Type::Block(Arc::new(signature(scope, &parameters, &result)?))))
    }
}

#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct ObjcTypes {
    types: Vec<Arc<Type>>,
}
#[lith::methods]
impl ObjcTypes {
    #[lith(constructor)]
    pub fn new() -> ObjcTypes {
        ObjcTypes::default()
    }
    #[lith(receiver)]
    pub fn add(this: Pinned<ObjcTypes>, scope: &mut Scope<'_>, of: Pinned<ObjcType>) -> lith::Result<()> {
        let of = ObjcType::of(scope, &of)?;
        this.get(scope)?.with_mut(scope, |t| t.types.push(of))
    }
}
pub(crate) fn signature(scope: &mut Scope<'_>, arguments: &Pinned<ObjcTypes>, result: &Pinned<ObjcType>) -> lith::Result<Signature> {
    Ok(Signature { arguments: arguments.get(scope)?.with(scope, |t| t.types.clone())?, result: ObjcType::of(scope, result)? })
}
