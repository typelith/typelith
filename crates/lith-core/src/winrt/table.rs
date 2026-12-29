//! The dispatch table of `lith bindgen winmd` (`<name>.winrt.gen.ts`: `WINRT_MEMBERS`, `WINRT_STRUCTS`, `WINRT_ENUMS`), as
//! the TS `WinRtTransport` hands it over once: `JSON.stringify({ members, structs, enums })`. Read with lith-core's JSON
//! tape (`crate::json`); every string of the table is plain ASCII (ids, GUIDs, metadata names), including after JSON unescaping.
use super::wire::{Fail, Result};
use super::own::CollectionIids;
use super::Guid;
use crate::wire_meta::{parse_json, Json as J};
use std::collections::HashMap;

fn bad(what: impl Into<String>) -> Fail { Fail::internal(format!("winrt table: {}", what.into())) }

impl J {
    fn string_field(&self, key: &str) -> Result<&str> {
        match self.get(key) {
            Some(J::Str(s)) => Ok(s),
            _ => Err(bad(format!("no string \"{key}\""))),
        }
    }
    fn num(&self, key: &str) -> Result<f64> {
        match self.get(key) {
            Some(J::Num(n)) => Ok(*n),
            _ => Err(bad(format!("no number \"{key}\""))),
        }
    }
    fn guid(&self, key: &str) -> Result<Guid> {
        let s = self.string_field(key)?;
        Guid::parse(s).ok_or_else(|| bad(format!("bad GUID {s}")))
    }
    fn array_field(&self, key: &str) -> Result<&[J]> {
        match self.get(key) {
            Some(J::Arr(a)) => Ok(a),
            _ => Err(bad(format!("no array \"{key}\""))),
        }
    }
}

/// A scalar ABI type (its Bincode-LE width is its ABI width).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scalar { Bool, I8, U8, I16, U16, Char16, I32, U32, I64, U64, F32, F64 }

impl Scalar {
    pub fn size(self) -> usize {
        match self {
            Scalar::Bool | Scalar::I8 | Scalar::U8 => 1,
            Scalar::I16 | Scalar::U16 | Scalar::Char16 => 2,
            Scalar::I32 | Scalar::U32 | Scalar::F32 => 4,
            Scalar::I64 | Scalar::U64 | Scalar::F64 => 8,
        }
    }
    pub fn is_float(self) -> bool { matches!(self, Scalar::F32 | Scalar::F64) }
    pub fn signed(self) -> bool { matches!(self, Scalar::I8 | Scalar::I16 | Scalar::I32 | Scalar::I64) }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Seq { Vector, VectorView, Iterable }

/// One ABI type of the table (`WinRtAbi`).
#[derive(Debug, Clone, PartialEq)]
pub enum Abi {
    Void,
    Scalar(Scalar),
    HString,
    Guid,
    /// An untyped `IInspectable` (a delegate's sender): not delivered.
    Inspectable,
    Enum(String),
    Struct(String),
    Object(Guid),
    /// A synchronous object result that may be null (`opt` in the projection: u8 0, or u8 1 then the handle).
    Nullable(Box<Abi>),
    /// `own`: the PIIDs of lith-core's own collection object, when the collection is a parameter (`impl`).
    Seq { kind: Seq, iid: Guid, of: Box<Abi>, own: Option<CollectionIids> },
    Map { view: bool, iid: Guid, key: Box<Abi>, value: Box<Abi>, pairs: Option<Guid> },
    Reference { iid: Guid, of: Box<Abi> },
    Array(Box<Abi>),
    Delegate { iid: Guid, invoke: Vec<Abi> },
    Async { operation: bool, progress: bool, iid: Guid, handler: Guid, of: Box<Abi> },
    /// Win32 COM: a NUL-terminated UTF-16 `PWSTR` / `PCWSTR` (an argument the call borrows; a result the callee
    /// allocated with `CoTaskMemAlloc`, freed here).
    Pwstr,
    /// A result `PCWSTR*`: read as `Pwstr` but never freed (the callee keeps it).
    Pcwstr,
    /// Win32 `BOOL` (4 bytes, nonzero is true).
    Bool32,
    /// `[In] T*`: a pointer to a value the call reads.
    In(Box<Abi>),
    /// An `[Optional]` pointer (a string or an object): u8 0 = null, u8 1 + the value.
    Optional(Box<Abi>),
}

impl Abi {
    /// Whether a delegate receives it as one integer register (`Invoke(this, word, word)`).
    fn is_word(&self) -> bool {
        match self {
            Abi::Scalar(s) => !s.is_float(),
            Abi::Guid | Abi::Struct(_) | Abi::Array(_) | Abi::Void => false,
            _ => true,
        }
    }
    /// `tag` goes after every enum and struct name (`Table::load`).
    fn parse(j: &J, tag: &str) -> Result<Abi> {
        if let J::Str(s) = j {
            return Ok(match s.as_str() {
                "void" => Abi::Void,
                "bool" => Abi::Scalar(Scalar::Bool),
                "i8" => Abi::Scalar(Scalar::I8),
                "u8" => Abi::Scalar(Scalar::U8),
                "i16" => Abi::Scalar(Scalar::I16),
                "u16" => Abi::Scalar(Scalar::U16),
                "char16" => Abi::Scalar(Scalar::Char16),
                "i32" => Abi::Scalar(Scalar::I32),
                "u32" => Abi::Scalar(Scalar::U32),
                "i64" => Abi::Scalar(Scalar::I64),
                "u64" => Abi::Scalar(Scalar::U64),
                "f32" => Abi::Scalar(Scalar::F32),
                "f64" => Abi::Scalar(Scalar::F64),
                "hstring" => Abi::HString,
                "guid" => Abi::Guid,
                "inspectable" => Abi::Inspectable,
                "pwstr" => Abi::Pwstr,
                "pcwstr" => Abi::Pcwstr,
                "bool32" => Abi::Bool32,
                other => return Err(bad(format!("unknown ABI type {other}"))),
            });
        }
        let of = |k: &str| -> Result<Box<Abi>> { Ok(Box::new(Abi::parse(j.get(k).ok_or_else(|| bad(format!("no \"{k}\"")))?, tag)?)) };
        let own = || -> Result<Option<CollectionIids>> {
            let Some(i) = j.get("impl") else { return Ok(None) };
            Ok(Some(CollectionIids { iterable: i.guid("iterable")?, iterator: i.guid("iterator")?, vector_view: i.guid("vectorView")?, vector: i.guid("vector")? }))
        };
        let seq = |kind: Seq, k: &str| -> Result<Abi> { Ok(Abi::Seq { kind, iid: j.guid(k)?, of: of("of")?, own: own()? }) };
        if j.get("in").is_some() {
            Ok(Abi::In(of("in")?))
        } else if j.get("optional").is_some() {
            Ok(Abi::Optional(of("optional")?))
        } else if j.get("enum").is_some() {
            Ok(Abi::Enum(j.string_field("enum")?.to_owned() + tag))
        } else if j.get("struct").is_some() {
            Ok(Abi::Struct(j.string_field("struct")?.to_owned() + tag))
        } else if j.get("object").is_some() {
            let o = Abi::Object(j.guid("object")?);
            Ok(if matches!(j.get("nullable"), Some(J::Bool(true))) { Abi::Nullable(Box::new(o)) } else { o })
        } else if j.get("vector").is_some() {
            seq(Seq::Vector, "vector")
        } else if j.get("vectorView").is_some() {
            seq(Seq::VectorView, "vectorView")
        } else if j.get("iterable").is_some() {
            seq(Seq::Iterable, "iterable")
        } else if j.get("map").is_some() || j.get("mapView").is_some() {
            let view = j.get("mapView").is_some();
            let pairs = match j.get("pairs") { Some(_) => Some(j.guid("pairs")?), None => None };
            Ok(Abi::Map { view, iid: j.guid(if view { "mapView" } else { "map" })?, key: of("key")?, value: of("value")?, pairs })
        } else if j.get("reference").is_some() {
            Ok(Abi::Reference { iid: j.guid("reference")?, of: of("of")? })
        } else if j.get("array").is_some() {
            Ok(Abi::Array(of("array")?))
        } else if j.get("delegate").is_some() {
            let iid = j.guid("delegate")?;
            let invoke = j.array_field("invoke")?.iter().map(|a| Abi::parse(a, tag)).collect::<Result<Vec<_>>>()?;
            // `GenericWinRtDelegate` has the one Invoke(this, word, word) and posts its call: nothing answers the caller
            let is = |key: &str, served: &str| j.get(key).is_none() || matches!(j.get(key), Some(J::Str(s)) if s == served);
            if !is("mode", "async") || !is("returns", "void") || invoke.len() > 2 || !invoke.iter().all(Abi::is_word) {
                return Err(bad(format!("the delegate {iid} is not an event of at most two integer / pointer arguments (re-run lith bindgen winmd)")));
            }
            Ok(Abi::Delegate { iid, invoke })
        } else if j.get("async").is_some() {
            Ok(Abi::Async { operation: j.string_field("async")? == "operation", progress: matches!(j.get("progress"), Some(J::Bool(true))),
                iid: j.guid("iid")?, handler: j.guid("handler")?, of: of("of")? })
        } else {
            Err(bad("an unknown ABI shape"))
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind { Activate, Factory, Static, Instance, VectorReplace, MapReplace, CoCreate }

#[derive(Debug, Clone, PartialEq)]
pub struct Member {
    pub kind: Kind,
    pub class: String,
    pub iid: Guid,
    pub slot: usize,
    pub params: Vec<Abi>,
    pub result: Abi,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Field { pub offset: usize, pub abi: Abi }

#[derive(Debug, Clone, PartialEq)]
pub struct Struct { pub winrt: String, pub size: usize, pub align: usize, pub fields: Vec<Field> }

#[derive(Debug, Clone, PartialEq)]
pub struct Enum { pub unsigned: bool, pub values: Vec<i64> }

#[derive(Debug, Default, Clone, PartialEq)]
pub struct Table {
    pub members: HashMap<String, Member>,
    pub structs: HashMap<String, Struct>,
    pub enums: HashMap<String, Enum>,
}

impl Table {
    /// Adds the members, structs and enums of one table text, or nothing when it is refused. Several modules share the
    /// dispatcher, and each names its types alone: where a name has another definition here, all of the text's types take a
    /// tag. Every isolate loads its tables again, which finds the same definitions.
    pub fn load(&mut self, text: &str) -> Result<()> {
        fn agree<T: PartialEq>(old: &HashMap<String, T>, new: &HashMap<String, T>) -> bool {
            new.iter().all(|(name, def)| old.get(name).is_none_or(|o| o == def))
        }
        let root = parse_json(text).map_err(bad)?;
        let mut new = Table::parse(&root, "")?;
        let mut n = 0;
        while !agree(&self.structs, &new.structs) || !agree(&self.enums, &new.enums) {
            n += 1;
            new = Table::parse(&root, &format!("#{n}"))?;
        }
        if let Some(id) = new.members.iter().find_map(|(id, m)| self.members.get(id).filter(|o| *o != m).map(|_| id)) {
            return Err(bad(format!("{id} is loaded with another definition (two modules of one name, or of two SDKs)")));
        }
        self.members.extend(new.members);
        self.structs.extend(new.structs);
        self.enums.extend(new.enums);
        Ok(())
    }

    fn parse(root: &J, tag: &str) -> Result<Table> {
        let mut table = Table::default();
        let section = |k: &str| -> Result<Vec<(String, J)>> {
            match root.get(k) {
                Some(J::Obj(f)) => Ok(f.clone()),
                None => Ok(Vec::new()),
                _ => Err(bad(format!("\"{k}\" is not an object"))),
            }
        };
        for (id, m) in section("members")? {
            let kind = match m.string_field("kind")? {
                "activate" => Kind::Activate,
                "factory" => Kind::Factory,
                "static" => Kind::Static,
                "instance" => Kind::Instance,
                "vector-replace" => Kind::VectorReplace,
                "map-replace" => Kind::MapReplace,
                "cocreate" => Kind::CoCreate,
                k => return Err(bad(format!("{id}: unknown kind {k}"))),
            };
            let member = Member {
                kind,
                class: m.string_field("class")?.to_owned(),
                iid: m.guid("iid")?,
                slot: m.num("slot")? as usize,
                params: m.array_field("params")?.iter().map(|a| Abi::parse(a, tag)).collect::<Result<_>>()?,
                result: Abi::parse(m.get("result").ok_or_else(|| bad(format!("{id}: no result")))?, tag)?,
            };
            table.members.insert(id, member);
        }
        for (name, s) in section("structs")? {
            let fields = s.array_field("fields")?.iter()
                .map(|f| Ok(Field { offset: f.num("offset")? as usize, abi: Abi::parse(f.get("abi").ok_or_else(|| bad("a field without abi"))?, tag)? }))
                .collect::<Result<_>>()?;
            table.structs.insert(name + tag, Struct { winrt: s.string_field("winrt")?.to_owned(), size: s.num("size")? as usize, align: s.num("align")? as usize, fields });
        }
        for (name, e) in section("enums")? {
            let values = e.array_field("values")?.iter().map(|v| match v { J::Num(n) => Ok(*n as i64), _ => Err(bad("an enum value")) }).collect::<Result<_>>()?;
            table.enums.insert(name + tag, Enum { unsigned: e.string_field("underlying")? == "u32", values });
        }
        Ok(table)
    }

    pub fn member(&self, id: &str) -> Result<&Member> {
        self.members.get(id).ok_or_else(|| Fail::new("UNSUPPORTED_OS", format!("winrt: no member {id} in the loaded tables")))
    }
    pub fn layout(&self, name: &str) -> Result<&Struct> {
        self.structs.get(name).ok_or_else(|| bad(format!("no struct {name}")))
    }
    pub fn enumeration(&self, name: &str) -> Result<&Enum> {
        self.enums.get(name).ok_or_else(|| bad(format!("no enum {name}")))
    }

    /// Size and alignment of a value of `abi` in memory (an out-parameter, a struct field, an array element).
    pub fn size_align(&self, abi: &Abi) -> Result<(usize, usize)> {
        Ok(match abi {
            Abi::Scalar(s) => (s.size(), s.size()),
            Abi::Enum(_) | Abi::Bool32 => (4, 4),
            Abi::Guid => (16, 4),
            Abi::Struct(n) => { let s = self.layout(n)?; (s.size, s.align.max(1)) }
            Abi::Void => (0, 1),
            Abi::Array(_) => return Err(Fail::unsupported("winrt: an array is not a value")),
            _ => (std::mem::size_of::<usize>(), std::mem::align_of::<usize>()),
        })
    }
}
