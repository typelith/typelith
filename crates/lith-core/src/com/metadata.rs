//! What Windows says of its own types, in the .winmd files that come with it: the same files that `lith bindgen winmd` reads. A method is
//! found by its name, and the declaration of the program is compared with it before anything is called.
//!
//! windows-metadata reads the files. They stay loaded, one for each part of Windows that the program uses.
use super::types::{short, Scalar, Signature, Type};
use super::{Fail, Kind, Result};
use crate::winrt::Guid;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::Arc;
use windows_core::{HRESULT, HSTRING};
use windows_metadata::reader::{Index, MethodDef, TypeCategory, TypeDef};
use windows_metadata::{HasAttributes, ParamAttributes, Type as Meta, TypeName, Value as Constant};

/// A method as an entry of a table.
pub(super) struct Found {
    pub id: Guid,
    pub slot: usize,
    pub parameters: Vec<(Arc<Type>, Pass)>,
    pub result: Arc<Type>,
    /// The constructor of a class that can be extended takes an object that extends it, and gives the one that it extends.
    pub composes: bool,
}
/// How a parameter goes, which its type does not say alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Pass {
    Value,
    /// The address of a value that the callee reads
    Reference,
    /// An array that the callee fills
    Fill,
    /// The address of a value, or of an array, that the callee makes
    Out,
}
/// Where the methods of a class that belong to no object are.
pub(super) enum Maker { Factory(Found), Activate }

#[derive(Default)]
struct Loaded { files: HashMap<String, &'static Index>, types: HashMap<String, Option<TypeDef<'static>>> }
static LOADED: Mutex<Option<Loaded>> = Mutex::new(None);

#[link(name = "api-ms-win-ro-typeresolution-l1-1-0", kind = "raw-dylib")]
unsafe extern "system" {
    fn RoGetMetaDataFile(name: *mut std::ffi::c_void, dispenser: *mut std::ffi::c_void, path: *mut HSTRING, import: *mut *mut std::ffi::c_void, token: *mut u32) -> HRESULT;
}
fn file_of(name: &str) -> Option<String> {
    let (name, mut path) = (HSTRING::from(name), HSTRING::new());
    // SAFETY: a live string, which is a pointer, and a place for another one; the rest may be null.
    let found = unsafe { RoGetMetaDataFile(std::mem::transmute_copy(&name), std::ptr::null_mut(), &mut path, std::ptr::null_mut(), std::ptr::null_mut()) };
    found.is_ok().then(|| path.to_string_lossy())
}
/// The type with this full name.
fn find(name: &str) -> Option<TypeDef<'static>> {
    let mut loaded = LOADED.lock();
    let loaded = loaded.get_or_insert_default();
    if let Some(known) = loaded.types.get(name) { return *known }
    let (space, own) = name.rsplit_once('.')?;
    // the search wants the number of the parameters of a generic type, which a program does not write
    let file = ["", "`1", "`2"].iter().find_map(|arity| file_of(&format!("{name}{arity}")));
    let found = file.and_then(|file| {
        let index = match loaded.files.get(&file) {
            Some(index) => *index,
            None => {
                let index: &'static Index = Index::read(&file)?.leak();
                loaded.files.insert(file, index);
                index
            }
        };
        index.get(space, own).next()
    });
    loaded.types.insert(name.to_owned(), found);
    found
}
fn known(name: &str) -> Result<TypeDef<'static>> {
    find(name).ok_or_else(|| Fail::Missing(format!("This version of Windows has no {name}. A type has its full name, such as Windows.Foundation.Uri")))
}
pub(super) fn exists(t: &Type) -> bool { matches!(t, Type::Named(n) | Type::Generic(n, _) if find(n).is_some()) }

fn unsupported(what: impl std::fmt::Debug) -> Fail { Fail::Type(format!("The type {what:?} is not supported")) }
fn full(name: &TypeName) -> String { format!("{}.{}", name.namespace, windows_metadata::trim_tick(&name.name)) }
fn own(t: &TypeDef<'_>) -> String { format!("{}.{}", t.namespace(), windows_metadata::trim_tick(t.name())) }

/// A type of the metadata as a program declares it. A delegate has only its name.
fn declared(t: &Meta) -> Result<Type> {
    Ok(match t {
        Meta::Void => Type::Void,
        Meta::Bool => Type::Scalar(Scalar::Boolean),
        Meta::Char => Type::Scalar(Scalar::Char16),
        Meta::I8 => Type::Scalar(Scalar::Int8),
        Meta::U8 => Type::Scalar(Scalar::UInt8),
        Meta::I16 => Type::Scalar(Scalar::Int16),
        Meta::U16 => Type::Scalar(Scalar::UInt16),
        Meta::I32 => Type::Scalar(Scalar::Int32),
        Meta::U32 => Type::Scalar(Scalar::UInt32),
        Meta::I64 => Type::Scalar(Scalar::Int64),
        Meta::U64 => Type::Scalar(Scalar::UInt64),
        Meta::F32 => Type::Scalar(Scalar::Single),
        Meta::F64 => Type::Scalar(Scalar::Double),
        Meta::String => Type::Text,
        Meta::Object => Type::Any,
        Meta::Array(of) => Type::Array(declared(of)?.into()),
        Meta::ClassName(n) | Meta::ValueName(n) => {
            let name = full(n);
            if name == "System.Guid" { return Ok(Type::Guid) }
            let t = known(&name)?;
            match t.category() {
                TypeCategory::Enum => Type::Enum(name.into()),
                TypeCategory::Struct => Type::Struct(name.into(), t.fields().map(|f| Ok((f.name().into(), declared(&f.ty())?.into()))).collect::<Result<_>>()?),
                _ if n.generics.is_empty() => Type::Named(name.into()),
                _ => Type::Generic(name.into(), n.generics.iter().map(|g| declared(g).map(Arc::new)).collect::<Result<_>>()?),
            }
        }
        other => return Err(unsupported(other)),
    })
}
/// The other way round, for the parameters of a generic type.
fn meta(t: &Type) -> Result<Meta> {
    let name = |name: &str, of: &[Arc<Type>]| -> Result<TypeName> {
        let (space, own) = name.rsplit_once('.').ok_or_else(|| unsupported(name))?;
        Ok(TypeName { generics: of.iter().map(|t| meta(t)).collect::<Result<_>>()?, ..TypeName::named(space, own) })
    };
    Ok(match t {
        Type::Scalar(s) => match s {
            Scalar::Boolean => Meta::Bool,
            Scalar::Char16 => Meta::Char,
            Scalar::Int8 => Meta::I8,
            Scalar::UInt8 => Meta::U8,
            Scalar::Int16 => Meta::I16,
            Scalar::UInt16 => Meta::U16,
            Scalar::Int32 => Meta::I32,
            Scalar::UInt32 => Meta::U32,
            Scalar::Int64 => Meta::I64,
            Scalar::UInt64 => Meta::U64,
            Scalar::Single => Meta::F32,
            Scalar::Double => Meta::F64,
        },
        Type::Text => Meta::String,
        Type::Any => Meta::Object,
        Type::Guid => Meta::ValueName(TypeName::named("System", "Guid")),
        Type::Enum(n) | Type::Struct(n, _) => Meta::ValueName(name(n, &[])?),
        Type::Named(n) => Meta::ClassName(name(n, &[])?),
        Type::Generic(n, of) => Meta::ClassName(name(n, of)?),
        Type::Delegate(n, _) => meta(n)?,
        other => return Err(Fail::Type(format!("{other} cannot be in a generic type"))),
    })
}

/// Why the program's type is not the one that the metadata has.
fn compare(mine: &Type, theirs: &Type) -> Result<()> {
    let differ = || Err(Fail::Type(format!("is {theirs}, and is declared as {mine}{}", match theirs {
        Type::Enum(_) | Type::Struct(..) if matches!(mine, Type::Named(_)) => ": the type has to say what it is",
        _ => "",
    })));
    match (mine, theirs) {
        (Type::Delegate(name, signature), _) => {
            compare(name, theirs)?;
            let invoke = invoke(name)?;
            fits(signature, &invoke, false).map_err(|why| Fail::Type(format!("is {name}, which has another signature: {why}")))?;
        }
        (Type::Generic(a, mine), Type::Generic(b, theirs)) if a == b && mine.len() == theirs.len() => {
            for (a, b) in mine.iter().zip(theirs) { if compare(a, b).is_err() { return differ() } }
        }
        (Type::Struct(a, mine), Type::Struct(b, theirs)) if a == b => {
            let same = mine.len() == theirs.len() && mine.iter().zip(theirs).all(|((a, t), (b, u))| a == b && compare(t, u).is_ok());
            if !same {
                let fields = theirs.iter().map(|(name, t)| format!("{name}: {t}")).collect::<Vec<_>>().join(", ");
                return Err(Fail::Type(format!("is the struct {}, whose fields are {{ {fields} }}", short(b))));
            }
        }
        (Type::Interface(_, mine), Type::Named(_)) if id(theirs)? == *mine => {}
        (Type::Array(a), Type::Array(b)) => return compare(a, b).or_else(|_| differ()),
        _ if mine == theirs => {}
        _ => return differ(),
    }
    Ok(())
}

/// A method of the metadata, with what its generic interface was made for.
struct Method { interface: Type, slot: usize, name: String, parameters: Vec<(Arc<Type>, Pass)>, result: Arc<Type> }
impl Method {
    fn signature(&self) -> Signature {
        let arguments = self.parameters.iter().map(|(t, pass)| if *pass == Pass::Out { Arc::new(Type::Out(t.clone(), None)) } else { t.clone() }).collect();
        Signature { arguments, result: self.result.clone() }
    }
}
fn method(m: &MethodDef<'_>, interface: &Type, slot: usize, generics: &[Meta]) -> Result<Method> {
    let signature = m.signature(generics);
    let map = m.params_by_sequence(signature.types.len()).map_err(|e| Fail::Type(e.to_string()))?;
    let parameters = signature.types.iter().zip(map.params()).map(|(t, p)| {
        let out = p.is_some_and(|p| p.flags().contains(ParamAttributes::Out));
        let (t, pass) = match t {
            Meta::RefMut(of) => (&**of, Pass::Out),
            Meta::RefConst(of) => (&**of, Pass::Reference),
            Meta::Array(_) if out => (t, Pass::Fill),
            _ => (t, Pass::Value),
        };
        Ok((Arc::new(declared(t)?), pass))
    }).collect::<Result<_>>()?;
    let result = match &signature.return_type { Meta::RefMut(of) | Meta::RefConst(of) => declared(of)?, t => declared(t)? };
    Ok(Method { interface: interface.clone(), slot, name: m.name().to_owned(), parameters, result: result.into() })
}
/// `called`: the program calls it. Then the result can also be declared as an interface that its class has, such as that of an operation.
fn fits(mine: &Signature, theirs: &Method, called: bool) -> std::result::Result<(), String> {
    if mine.arguments.len() != theirs.parameters.len() {
        return Err(format!("it takes {} arguments, and is declared with {}", theirs.parameters.len(), mine.arguments.len()));
    }
    let said = |fail| match fail { Fail::Type(text) | Fail::Missing(text) | Fail::Result(_, text) => text };
    for (i, (a, (b, pass))) in mine.arguments.iter().zip(&theirs.parameters).enumerate() {
        let inner = match (&**a, pass) {
            (Type::Out(of, None), Pass::Out) => of,
            (Type::Out(..) | Type::In(..), _) | (_, Pass::Out) => {
                let out = if *pass == Pass::Out { "out " } else { "" };
                return Err(format!("argument {} is {out}{b}, and is declared as {a}", i + 1));
            }
            _ => a,
        };
        compare(inner, b).map_err(|e| format!("argument {} {}", i + 1, said(e)))?;
    }
    let mut all = Vec::new();
    if called && matches!(*theirs.result, Type::Named(_)) && interfaces(&theirs.result, &mut all).is_ok() && all.contains(&mine.result) { return Ok(()) }
    compare(&mine.result, &theirs.result).map_err(|e| format!("the result {}", said(e)))
}

/// The interface `t` and those that it requires, or those of a class and of the ones that it extends.
fn interfaces(t: &Type, all: &mut Vec<Type>) -> Result<()> {
    let (name, generics) = match t {
        Type::Named(n) => (n, Vec::new()),
        Type::Generic(n, of) => (n, of.iter().map(|t| meta(t)).collect::<Result<Vec<_>>>()?),
        other => return Err(Fail::Type(format!("{other} has no methods"))),
    };
    if all.contains(t) { return Ok(()) }
    let def = known(name)?;
    match def.category() {
        TypeCategory::Interface => all.push(t.clone()),
        TypeCategory::Class => {}
        _ => return Err(Fail::Type(format!("{t} has no methods"))),
    }
    for i in def.interface_impls() { interfaces(&declared(&i.interface(&generics))?, all)?; }
    if let Some(parent) = def.extends().filter(|p| p.namespace() != "System") {
        interfaces(&Type::Named(format!("{}.{}", parent.namespace(), parent.name()).into()), all)?;
    }
    Ok(())
}
/// The methods of one interface, in the order of its table.
fn methods(interface: &Type) -> Result<Vec<Method>> {
    let (Type::Named(name) | Type::Generic(name, _)) = interface else { return Err(unsupported(interface)) };
    let generics = if let Type::Generic(_, of) = interface { of.iter().map(|t| meta(t)).collect::<Result<Vec<_>>>()? } else { Vec::new() };
    // the first six belong to IInspectable
    known(name)?.methods().enumerate().map(|(i, m)| method(&m, interface, 6 + i, &generics)).collect()
}
/// The one method of a delegate.
fn invoke(delegate: &Type) -> Result<Method> {
    if let Type::Delegate(name, _) = delegate { return invoke(name) }
    let (Type::Named(name) | Type::Generic(name, _)) = delegate else { return Err(Fail::Type(format!("{delegate} is no delegate"))) };
    let generics = if let Type::Generic(_, of) = delegate { of.iter().map(|t| meta(t)).collect::<Result<Vec<_>>>()? } else { Vec::new() };
    let def = known(name)?;
    let invoke = (def.category() == TypeCategory::Delegate).then(|| def.methods().find(|m| m.name() == "Invoke")).flatten();
    method(&invoke.ok_or_else(|| Fail::Type(format!("{delegate} is no delegate")))?, delegate, 3, &generics)
}
/// The interfaces that an attribute of a class names, and whether one names none.
fn named_by(class: &TypeDef<'_>, attribute: &str) -> (Vec<Type>, bool) {
    let mut plain = false;
    let all = class.attributes().filter(|a| a.name() == attribute && a.namespace() == "Windows.Foundation.Metadata").filter_map(|a| match a.value().first() {
        Some((_, Constant::TypeName(n))) => Some(Type::Named(full(n).into())),
        // older files have the name as it is
        Some((_, Constant::Utf8(n))) => Some(Type::Named(n.as_str().into())),
        _ => {
            plain = true;
            None
        }
    }).collect();
    (all, plain)
}

fn take(m: Method, composes: bool) -> Result<Found> {
    Ok(Found { id: id(&m.interface)?, slot: m.slot, parameters: m.parameters, result: m.result, composes })
}
/// The one of `all` that the program declared, or an error that says what there is.
fn choose(label: &str, all: Vec<Method>, mine: &Signature) -> Result<Method> {
    let mut why = Vec::new();
    for m in all {
        match fits(mine, &m, true) {
            Ok(()) => return Ok(m),
            Err(text) => why.push((m.signature(), text)),
        }
    }
    Err(Fail::Type(match &why[..] {
        [(_, text)] => format!("{label}: {text}"),
        _ => format!("{label} is declared as {mine}, and there are {}", why.iter().map(|(s, _)| s.to_string()).collect::<Vec<_>>().join("; ")),
    }))
}
/// A method of the objects of `owner`, or of an interface.
pub(super) fn of_object(owner: &Type, name: &str, mine: &Signature, label: &str) -> Result<Found> {
    let mut all = Vec::new();
    interfaces(owner, &mut all)?;
    let mut named = Vec::new();
    for i in &all { named.extend(methods(i)?.into_iter().filter(|m| m.name == name)); }
    if named.is_empty() {
        let fixed = matches!(owner, Type::Named(n) if statics(n).is_ok_and(|s| s.iter().any(|m| m.name == name)));
        return Err(Fail::Type(format!("{owner} has no {name}{}", if fixed { " for its objects, only one of the class itself" } else { "" })));
    }
    take(choose(label, named, mine)?, false)
}
fn statics(class: &str) -> Result<Vec<Method>> {
    let mut all = Vec::new();
    for i in named_by(&known(class)?, "StaticAttribute").0 { all.extend(methods(&i)?); }
    Ok(all)
}
/// A method of the class itself, or a constructor, which has no name.
pub(super) fn of_class(class: &str, name: &str, mine: &Signature, kind: Kind, label: &str) -> Result<Maker> {
    if kind == Kind::Static {
        let named: Vec<_> = statics(class)?.into_iter().filter(|m| m.name == name).collect();
        if named.is_empty() { return Err(Fail::Type(format!("{class} has no {name} of the class itself"))) }
        return Ok(Maker::Factory(take(choose(label, named, mine)?, false)?));
    }
    let def = known(class)?;
    let (factories, plain) = named_by(&def, "ActivatableAttribute");
    if mine.arguments.is_empty() && plain { return Ok(Maker::Activate) }
    let mut all = Vec::new();
    for i in factories { all.extend(methods(&i)?.into_iter().map(|m| (m, false))); }
    for i in named_by(&def, "ComposableAttribute").0 {
        all.extend(methods(&i)?.into_iter().map(|mut m| {
            m.parameters.truncate(m.parameters.len().saturating_sub(2));
            (m, true)
        }));
    }
    if all.is_empty() && !plain { return Err(Fail::Type(format!("{class} has no constructor"))) }
    let composing: Vec<_> = all.iter().filter(|(_, c)| *c).map(|(m, _)| (m.slot, m.interface.clone())).collect();
    if plain { all.push((Method { interface: Type::Any, slot: 0, name: String::new(), parameters: Vec::new(), result: mine.result.clone() }, false)); }
    let m = choose(label, all.into_iter().map(|(m, _)| m).collect(), mine)?;
    let composes = composing.contains(&(m.slot, m.interface.clone()));
    Ok(Maker::Factory(take(m, composes)?))
}
/// The method of a delegate that the program declared.
pub(super) fn of_delegate(name: &Type, mine: &Signature, called: bool) -> Result<Found> {
    let m = invoke(name)?;
    fits(mine, &m, called).map_err(|why| Fail::Type(format!("{name}: {why}")))?;
    take(m, false)
}
/// The method of a delegate with the types that the metadata has.
pub(super) fn exactly_delegate(name: &Type) -> Result<Found> { take(invoke(name)?, false) }
/// A method with the types that the metadata has, for a name that is in every version of Windows.
pub(super) fn exactly(owner: &Type, name: &str) -> Result<Found> {
    let m = methods(owner)?.into_iter().find(|m| m.name == name).ok_or_else(|| Fail::Type(format!("{owner} has no {name}")))?;
    take(m, false)
}
/// A method of a class itself whose name only one has.
pub(super) fn only_static(class: &str, name: &str) -> Result<Found> {
    let m = statics(class)?.into_iter().find(|m| m.name == name).ok_or_else(|| Fail::Type(format!("{class} has no {name}")))?;
    take(m, false)
}
/// Each interface that an object of this type has to have, with its methods in their order.
pub(super) fn tables(t: &Type) -> Result<Vec<(Type, Vec<(String, Found)>)>> {
    let mut all = Vec::new();
    interfaces(t, &mut all)?;
    all.into_iter().map(|i| {
        let methods = methods(&i)?.into_iter().map(|m| Ok((m.name.clone(), take(m, false)?))).collect::<Result<_>>()?;
        Ok((i, methods))
    }).collect()
}
/// Whether the method has this signature.
pub(super) fn is_of(found: &Found, mine: &Signature) -> std::result::Result<(), String> {
    fits(mine, &Method { interface: Type::Unknown, slot: found.slot, name: String::new(), parameters: found.parameters.clone(), result: found.result.clone() }, false)
}
pub(super) fn is_unsigned(name: &str) -> Result<bool> { Ok(known(name)?.underlying_type() == Some(Meta::U32)) }

// ---- Identifiers

/// The identifier of an interface or a delegate, and for a class that of its default interface.
pub(super) fn id(t: &Type) -> Result<Guid> {
    static KNOWN: Mutex<Option<HashMap<String, Guid>>> = Mutex::new(None);
    let key = match t {
        Type::Any => return Ok(crate::winrt::own::IID_IINSPECTABLE),
        Type::Unknown => return Ok(crate::winrt::IID_IUNKNOWN),
        Type::Interface(_, id) => return Ok(*id),
        _ => t.to_string(),
    };
    if let Some(known) = KNOWN.lock().as_ref().and_then(|k| k.get(&key)) { return Ok(*known) }
    let id = match t {
        Type::Delegate(name, _) => id(name)?,
        Type::Named(name) => match default_of(&known(name)?)? {
            Some(default) => id(&default)?,
            None => written(name)?,
        },
        // UUID version 5 in the namespace of the Windows Runtime
        Type::Generic(..) => {
            let mut text = 0x11f47ad5_7b73_42c0_abae_878b1e16adee_u128.to_be_bytes().to_vec();
            text.extend(signature(t)?.into_bytes());
            let mut hash: [u8; 16] = sha1(&text)?[..16].try_into().expect("sixteen bytes");
            hash[6] = hash[6] & 0x0f | 0x50;
            hash[8] = hash[8] & 0x3f | 0x80;
            Guid::from_u128(u128::from_be_bytes(hash))
        }
        _ => return Err(Fail::Type(format!("{t} is no interface"))),
    };
    KNOWN.lock().get_or_insert_default().insert(key, id);
    Ok(id)
}
fn default_of(class: &TypeDef<'_>) -> Result<Option<Type>> {
    if class.category() != TypeCategory::Class { return Ok(None) }
    let default = class.interface_impls().find(|i| i.has_attribute("DefaultAttribute")).ok_or_else(|| Fail::Type(format!("There are no objects of {}", own(class))))?;
    declared(&default.interface(&[])).map(Some)
}
fn written(name: &str) -> Result<Guid> {
    let values = known(name)?.attributes().find(|a| a.name() == "GuidAttribute").map(|a| a.value()).unwrap_or_default();
    let all: Vec<u32> = values.iter().filter_map(|(_, v)| match v { Constant::U32(v) => Some(*v), Constant::U16(v) => Some((*v).into()), Constant::U8(v) => Some((*v).into()), _ => None }).collect();
    let [a, b, c, rest @ ..] = &all[..] else { return Err(Fail::Type(format!("{name} has no identifier"))) };
    let data4: Vec<u8> = rest.iter().map(|b| *b as u8).collect();
    let data4 = data4.try_into().map_err(|_| Fail::Type(format!("{name} has no identifier")))?;
    Ok(Guid { data1: *a, data2: *b as u16, data3: *c as u16, data4 })
}
/// The text that the identifier of a generic interface is computed from, as the type system of the Windows Runtime defines it.
fn signature(t: &Type) -> Result<String> {
    let list = |of: &[Arc<Type>]| of.iter().map(|t| signature(t)).collect::<Result<Vec<_>>>().map(|all| all.join(";"));
    Ok(match t {
        Type::Scalar(s) => match s {
            Scalar::Boolean => "b1",
            Scalar::Int8 => "i1",
            Scalar::UInt8 => "u1",
            Scalar::Int16 => "i2",
            Scalar::UInt16 => "u2",
            Scalar::Int32 => "i4",
            Scalar::UInt32 => "u4",
            Scalar::Int64 => "i8",
            Scalar::UInt64 => "u8",
            Scalar::Single => "f4",
            Scalar::Double => "f8",
            Scalar::Char16 => "c2",
        }.into(),
        Type::Text => "string".into(),
        Type::Guid => "g16".into(),
        Type::Any => "cinterface(IInspectable)".into(),
        Type::Enum(name) => format!("enum({name};{})", if is_unsigned(name)? { "u4" } else { "i4" }),
        Type::Struct(name, fields) => format!("struct({name};{})", list(&fields.iter().map(|f| f.1.clone()).collect::<Vec<_>>())?),
        Type::Delegate(name, _) => signature(name)?,
        Type::Named(name) => {
            let def = known(name)?;
            match def.category() {
                TypeCategory::Class => format!("rc({name};{})", signature(&default_of(&def)?.ok_or_else(|| unsupported(t))?)?),
                TypeCategory::Delegate => format!("delegate({})", written(name)?),
                _ => written(name)?.to_string(),
            }
        }
        Type::Generic(name, of) => format!("pinterface({};{})", written(name)?, list(of)?),
        other => return Err(Fail::Type(format!("{other} cannot be in a generic type"))),
    })
}
fn sha1(text: &[u8]) -> Result<[u8; 20]> {
    use windows_sys::Win32::Security::Cryptography::{BCryptHash, BCRYPT_SHA1_ALG_HANDLE};
    let mut out = [0; 20];
    // SAFETY: both buffers with their sizes, and a handle that is always there.
    let status = unsafe { BCryptHash(BCRYPT_SHA1_ALG_HANDLE, std::ptr::null(), 0, text.as_ptr(), text.len() as u32, out.as_mut_ptr(), 20) };
    if status < 0 { return Err(Fail::Missing(format!("Windows cannot compute a SHA-1: {status:#x}"))) }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn generic(name: &str, of: Vec<Type>) -> Type { Type::Generic(name.into(), of.into_iter().map(Arc::new).collect()) }

    #[test]
    fn generic_identifiers_are_those_of_the_headers() {
        // windows.foundation.h, windows.foundation.collections.h, windows.storage.h and windows.ui.notifications.h of the SDK
        let named = |name: &str| Type::Named(name.into());
        let (file, toast) = (named("Windows.Storage.StorageFile"), named("Windows.UI.Notifications.ToastNotification"));
        let time = Type::Struct("Windows.Foundation.DateTime".into(), vec![("UniversalTime".into(), Type::Scalar(Scalar::Int64).into())].into());
        for (name, of, expected) in [
            ("IAsyncOperation", vec![Type::Text], 0x3e1fe603_f897_5263_b328_0806426b8a79),
            ("IAsyncOperation", vec![Type::Scalar(Scalar::Boolean)], 0xcdb5efb3_5788_509d_9be1_71ccb8a3362a),
            ("IAsyncOperation", vec![file.clone()], 0x5e52f8ce_aced_5a42_95b4_f674dd84885e),
            ("AsyncOperationCompletedHandler", vec![file.clone()], 0xe521c894_2c26_5946_9e61_2b5e188d01ed),
            ("Collections.IIterable", vec![Type::Text], 0xe2fcc7c1_3bfc_5a0b_b2b0_72e769d1cb7e),
            ("Collections.IVector", vec![Type::Text], 0x98b9acc1_4b56_532e_ac73_03d5291cca90),
            ("Collections.IVectorView", vec![Type::Text], 0x2f13c006_a03a_5f69_b090_75a43e33423e),
            ("Collections.IVectorView", vec![file], 0x80646519_5e2a_595d_a8cd_2a24b4067f1b),
            ("Collections.IMap", vec![Type::Text, Type::Text], 0xf6d1f700_49c2_52ae_8154_826f9908773c),
            ("Collections.IMap", vec![Type::Text, Type::Any], 0x1b0d3570_0877_5ec2_8a2c_3b9539506aca),
            ("IReference", vec![time], 0x5541d8a7_497c_5aa4_86fc_7713adbf2a2c),
            ("TypedEventHandler", vec![toast.clone(), named("Windows.UI.Notifications.ToastDismissedEventArgs")], 0x61c2402f_0ed0_5a18_ab69_59f4aa99a368),
            ("TypedEventHandler", vec![toast, Type::Any], 0xab54de2d_97d9_5528_b6ad_105afe156530),
        ] {
            let t = generic(&format!("Windows.Foundation.{name}"), of);
            assert_eq!(id(&t).unwrap(), Guid::from_u128(expected), "{t}");
        }
    }

    #[test]
    fn a_wrong_declaration_says_what_there_is() {
        let uri = Type::Named("Windows.Foundation.Uri".into());
        let text = |arguments: Vec<Type>, result: Type, name: &str| {
            let mine = Signature { arguments: arguments.into_iter().map(Arc::new).collect(), result: result.into() };
            match of_object(&uri, name, &mine, &format!("Windows.Foundation.Uri.{name}")) { Ok(f) => format!("{} {}", f.id, f.slot), Err(Fail::Type(text)) => text, Err(e) => format!("{e:?}") }
        };
        assert_eq!(text(vec![], Type::Text, "get_Host"), "{9e365e57-48b2-4160-956f-c7385120bbfc} 11");
        assert_eq!(text(vec![], Type::Scalar(Scalar::Int32), "get_Host"), "Windows.Foundation.Uri.get_Host: the result is String, and is declared as Int32");
        assert_eq!(text(vec![], Type::Text, "GetHost"), "Windows.Foundation.Uri has no GetHost");
        assert_eq!(text(vec![Type::Any], Type::Text, "CombineUri"), "Windows.Foundation.Uri.CombineUri: argument 1 is String, and is declared as Object");
    }
}
