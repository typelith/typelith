//! Values in memory: as an argument or a result wants them, and back.
use super::runtime::{entry, exact, fixed, Reference};
use super::shape::{generic, Shape};
use super::types::{short, Scalar, Type};
use super::{implement, variant, Fail, Result, Value};
use crate::winrt::call::Arg;
use crate::winrt::Guid;
use std::ffi::c_void;
use std::mem::ManuallyDrop;
use std::sync::Arc;
use windows_core::{Interface, IUnknown, BSTR, HSTRING};
use windows_sys::Win32::System::Com::{CoTaskMemAlloc, CoTaskMemFree};

/// Memory that whoever gets it frees.
pub(super) struct Block(*mut c_void);
impl Block {
    pub fn of(bytes: &[u8]) -> Result<Block> {
        // SAFETY: any size is allowed, and null is looked at.
        let memory = unsafe { CoTaskMemAlloc(bytes.len().max(1)) };
        if memory.is_null() { return Err(Fail::Missing("There is no memory left".into())) }
        // SAFETY: new memory of at least this size.
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), memory.cast(), bytes.len()) };
        Ok(Block(memory))
    }
    /// # Safety
    /// The memory must be from CoTaskMemAlloc, or null, and nobody else's.
    pub unsafe fn taken(memory: *mut c_void) -> Block { Block(memory) }
}
impl Drop for Block {
    fn drop(&mut self) {
        // SAFETY: ours; null is allowed.
        unsafe { CoTaskMemFree(self.0) }
    }
}

/// What the values of a call are made of, for as long as the callee uses them.
#[derive(Default)]
pub(super) struct Frame { texts: Vec<HSTRING>, strings: Vec<BSTR>, blocks: Vec<Block>, objects: Vec<IUnknown> }
impl Frame {
    /// All of it belongs to the caller now, who got the values as results.
    pub fn give(self) {
        let all = ManuallyDrop::new(self);
        // SAFETY: each is moved out once, and `all` is not used after. The lists themselves are freed, and what was in them is not.
        unsafe {
            std::ptr::read(&raw const all.texts).into_iter().for_each(std::mem::forget);
            std::ptr::read(&raw const all.strings).into_iter().for_each(std::mem::forget);
            std::ptr::read(&raw const all.blocks).into_iter().for_each(std::mem::forget);
            std::ptr::read(&raw const all.objects).into_iter().for_each(std::mem::forget);
        }
    }
    fn object(&mut self, object: IUnknown) -> u64 {
        let address = object.as_raw() as u64;
        self.objects.push(object);
        address
    }
    pub fn block(&mut self, bytes: &[u8]) -> Result<u64> {
        let block = Block::of(bytes)?;
        let address = block.0 as u64;
        self.blocks.push(block);
        Ok(address)
    }
    pub fn string(&mut self, units: &[u16]) -> u64 {
        let text = BSTR::from_wide(units);
        let address = text.as_ptr() as u64;
        self.strings.push(text);
        address
    }
    pub fn wide(&mut self, units: &[u16], what: &dyn Fn() -> String) -> Result<u64> {
        if units.contains(&0) { return Err(Fail::Type(format!("{} has a zero in it, which ends such a string", what()))) }
        let bytes: Vec<u8> = units.iter().chain([&0]).flat_map(|u| u.to_le_bytes()).collect();
        self.block(&bytes)
    }
    pub fn query(&mut self, object: &Reference, id: &Guid, name: &str, what: &dyn Fn() -> String) -> Result<u64> {
        let found = object.query(id)?.ok_or_else(|| Fail::Type(format!("{} is no {name}", what())))?;
        Ok(self.object(found))
    }

    /// Writes the value into `to`, which has the size of the type.
    pub fn write(&mut self, shape: &Shape, value: &Value, to: &mut [u8], what: &dyn Fn() -> String) -> Result<()> {
        let wrong = || Fail::Type(format!("{} is of another type", what()));
        let word: u64 = match (shape, value) {
            (Shape::Scalar(s), _) => return scalar(*s, value, to).ok_or_else(wrong),
            (Shape::Enum { .. } | Shape::Hresult, Value::Number(n)) => *n as i64 as u64,
            (Shape::Bool32, Value::Boolean(b)) => (*b).into(),
            (Shape::Guid, Value::Text(units)) => {
                let id = guid(units).ok_or_else(|| Fail::Type(format!("{} is no GUID, such as \"9e365e57-48b2-4160-956f-c7385120bbfc\"", what())))?;
                to.copy_from_slice(&bytes(&id));
                return Ok(());
            }
            (Shape::Text, Value::Text(units)) => {
                let text = HSTRING::from_wide(units);
                // SAFETY: a string is a pointer, which is null for the empty one.
                let address = unsafe { std::mem::transmute_copy::<HSTRING, u64>(&text) };
                self.texts.push(text);
                address
            }
            (Shape::Wide { .. }, Value::Text(units)) => self.wide(units, what)?,
            (Shape::Bstr, Value::Text(units)) => self.string(units),
            (Shape::Pointer, Value::Long(address)) => *address as u64,
            (Shape::Variant | Shape::PropVariant, Value::List(of)) => return variant::write(self, matches!(shape, Shape::PropVariant), of, to, what),
            (Shape::Struct { fields, .. }, Value::List(values)) if values.len() == fields.len() => {
                for ((name, at, of), v) in fields.iter().zip(values) {
                    self.write(of, v, &mut to[*at..at + of.size()], &|| format!("{}, {name},", what()))?;
                }
                return Ok(());
            }
            (Shape::Any | Shape::Object { .. } | Shape::Reference { .. } | Shape::Items { .. } | Shape::Pair { .. } | Shape::Delegate { .. } | Shape::Wide { .. } | Shape::Bstr, Value::Null) => 0,
            (Shape::Any, Value::Object(o)) => self.query(o, &crate::winrt::own::IID_IINSPECTABLE, "Object of the Windows Runtime", what)?,
            (Shape::Any, Value::Text(_)) => self.boxed(&Type::Text, value)?,
            (Shape::Any, Value::Boolean(_)) => self.boxed(&Type::Scalar(Scalar::Boolean), value)?,
            (Shape::Object { id, name }, Value::Object(o)) => self.query(o, id, name, what)?,
            (Shape::Reference { get: id, t, .. } | Shape::Items { id, t, .. } | Shape::Pair { id, t, .. } | Shape::Delegate { id, t }, Value::Object(o)) => self.query(o, id, &t.to_string(), what)?,
            (Shape::Reference { get, t: Type::Generic(_, of), .. }, _) => {
                let object = boxed(&of[0], value)?;
                self.query(&object, get, "value", what)?
            }
            (Shape::Items { id, t, .. }, Value::List(items)) => {
                let object = implement::collection(t, items.clone())?;
                self.query(&object, id, "collection", what)?
            }
            (Shape::Pair { id, t, .. }, Value::List(of)) => {
                let object = implement::pair(t, of.clone())?;
                self.query(&object, id, "pair", what)?
            }
            _ => return Err(wrong()),
        };
        to.copy_from_slice(&word.to_le_bytes()[..to.len()]);
        Ok(())
    }
    fn boxed(&mut self, t: &Type, value: &Value) -> Result<u64> {
        let object = boxed(t, value)?;
        self.query(&object, &crate::winrt::own::IID_IINSPECTABLE, "value", &|| "The value".into())
    }
}

/// An object that stands for a value: one of Windows where it has one, which more of its methods accept, and else one of ours.
pub(super) fn boxed(t: &Type, value: &Value) -> Result<Reference> {
    let name = match t {
        Type::Scalar(Scalar::Int8) => None,
        Type::Scalar(s) => Some(s.name()),
        Type::Text => Some("String"),
        Type::Guid => Some("Guid"),
        Type::Struct(name, _) => Some(short(name)).filter(|n| matches!(*n, "DateTime" | "TimeSpan" | "Point" | "Size" | "Rect")),
        _ => None,
    };
    let Some(name) = name else { return implement::reference(&generic("Windows.Foundation.", "IReference", &[Arc::new(t.clone())]), value.clone()) };
    match fixed("Windows.Foundation.PropertyValue", &format!("Create{name}"), std::slice::from_ref(value))?.pop() {
        Some(Value::Object(o)) => Ok(o),
        _ => Err(Fail::Missing(format!("Windows gave no object for a value of the type {t}"))),
    }
}

fn scalar(s: Scalar, value: &Value, to: &mut [u8]) -> Option<()> {
    let word = match (s, value) {
        (Scalar::Boolean, Value::Boolean(b)) => (*b).into(),
        (Scalar::Single, Value::Number(n)) => (*n as f32).to_bits().into(),
        (Scalar::Double, Value::Number(n)) => n.to_bits(),
        (Scalar::Char16, Value::Text(units)) if units.len() == 1 => units[0].into(),
        (Scalar::Int64 | Scalar::UInt64, Value::Long(n)) => *n as u64,
        (Scalar::Int8 | Scalar::UInt8 | Scalar::Int16 | Scalar::UInt16 | Scalar::Int32 | Scalar::UInt32, Value::Number(n)) => *n as i64 as u64,
        _ => return None,
    };
    to.copy_from_slice(&word.to_le_bytes()[..to.len()]);
    Some(())
}
pub(super) fn guid(units: &[u16]) -> Option<Guid> { String::from_utf16(units).ok().and_then(|t| Guid::parse(&t)) }
pub(super) fn bytes(id: &Guid) -> [u8; 16] {
    let mut out = [0; 16];
    out[..4].copy_from_slice(&id.data1.to_le_bytes());
    out[4..6].copy_from_slice(&id.data2.to_le_bytes());
    out[6..8].copy_from_slice(&id.data3.to_le_bytes());
    out[8..].copy_from_slice(&id.data4);
    out
}
pub(super) fn guid_text(b: &[u8]) -> Value {
    let id = Guid { data1: word(&b[..4]) as u32, data2: word(&b[4..6]) as u16, data3: word(&b[6..8]) as u16, data4: std::array::from_fn(|i| b[8 + i]) };
    Value::Text(id.to_string().trim_matches(['{', '}']).encode_utf16().collect())
}
pub(super) fn word(b: &[u8]) -> u64 {
    let mut w = [0; 8];
    w[..b.len()].copy_from_slice(b);
    u64::from_le_bytes(w)
}

/// # Safety
/// `text` is null or ends with a zero.
pub(super) unsafe fn units(text: *const u16) -> Vec<u16> {
    let mut out = Vec::new();
    // SAFETY: by the caller.
    while let Some(u) = unsafe { text.add(out.len()).as_ref() }.filter(|u| **u != 0) { out.push(*u) }
    out
}
/// # Safety
/// `p` is null or an object. With `take` the reference is ours.
pub(super) unsafe fn object(p: u64, take: bool) -> Option<IUnknown> {
    let p = p as *mut c_void;
    // SAFETY: by the caller.
    unsafe { if take { (!p.is_null()).then(|| IUnknown::from_raw(p)) } else { IUnknown::from_raw_borrowed(&p).cloned() } }
}

/// Reads a value from memory of the size of its type. With `take` the program gets what it is made of, and else the caller keeps that.
///
/// # Safety
/// `from` must have a value of this type.
pub(super) unsafe fn read(shape: &Shape, from: &[u8], take: bool) -> Result<Value> {
    let w = word(&from[..shape.size().min(8)]);
    // SAFETY: by the caller, in every case.
    unsafe {
        let held = |take| object(w, take);
        Ok(match shape {
            Shape::Scalar(s) => match s {
                Scalar::Boolean => Value::Boolean(w & 0xff != 0),
                Scalar::Int8 => Value::Number((w as i8).into()),
                Scalar::Int16 => Value::Number((w as i16).into()),
                Scalar::Int32 => Value::Number((w as i32).into()),
                Scalar::UInt8 | Scalar::UInt16 | Scalar::UInt32 => Value::Number(w as f64),
                Scalar::Int64 | Scalar::UInt64 => Value::Long(w as i64),
                Scalar::Single => Value::Number(f32::from_bits(w as u32).into()),
                Scalar::Double => Value::Number(f64::from_bits(w)),
                Scalar::Char16 => Value::Text(vec![w as u16]),
            },
            Shape::Enum { unsigned: true } => Value::Number((w as u32).into()),
            Shape::Enum { .. } | Shape::Hresult => Value::Number((w as i32).into()),
            Shape::Bool32 => Value::Boolean(w as u32 != 0),
            Shape::Guid => guid_text(from),
            Shape::Text => {
                let text = ManuallyDrop::new(std::mem::transmute::<u64, HSTRING>(w));
                let units = text.to_vec();
                if take { drop(ManuallyDrop::into_inner(text)) }
                Value::Text(units)
            }
            Shape::Wide { owned } => {
                let text = w as *const u16;
                let value = if text.is_null() { Value::Null } else { Value::Text(units(text)) };
                if take && *owned { drop(Block::taken(w as *mut c_void)) }
                value
            }
            Shape::Bstr => {
                let text = ManuallyDrop::new(BSTR::from_raw(w as *const u16));
                let value = if w == 0 { Value::Null } else { Value::Text(text.to_vec()) };
                if take { drop(ManuallyDrop::into_inner(text)) }
                value
            }
            Shape::Pointer => Value::Long(w as i64),
            Shape::Variant | Shape::PropVariant => variant::read(matches!(shape, Shape::PropVariant), from, take)?,
            Shape::Struct { fields, .. } => {
                let all: Vec<_> = fields.iter().map(|(_, at, of)| read(of, &from[*at..at + of.size()], take)).collect();
                // every field is read before the first failure ends it, so that nothing leaks
                Value::List(all.into_iter().collect::<Result<_>>()?)
            }
            Shape::Any | Shape::Object { .. } | Shape::Delegate { .. } | Shape::Items { live: true, .. } => match held(take) {
                Some(o) => Value::Object(Reference::new(o)?),
                None => Value::Null,
            },
            Shape::Reference { .. } | Shape::Items { .. } | Shape::Pair { .. } => match held(take) {
                Some(o) => convert(shape, &Reference::new(o)?)?,
                None => Value::Null,
            },
        })
    }
}
/// The value that an object stands for.
pub(super) fn convert(shape: &Shape, object: &Reference) -> Result<Value> {
    let query = |id: &Guid, name: &dyn std::fmt::Display| object.query(id)?.ok_or_else(|| Fail::Type(format!("The object is no {name}")));
    Ok(match shape {
        Shape::Any => Value::Object(object.clone()),
        Shape::Object { id, name } => Value::Object(Reference::new(query(id, name)?)?),
        Shape::Delegate { id, t } => Value::Object(Reference::new(query(id, t)?)?),
        Shape::Reference { of, get, t } => {
            let (mut to, from) = (vec![0; of.size()], query(get, t)?);
            // SAFETY: get_Value, with a place for a value of its type, which is ours then.
            unsafe {
                entry(&from, 6, &[Arg::Int(to.as_mut_ptr() as u64)])?;
                read(of, &to, true)?
            }
        }
        Shape::Pair { t, .. } => {
            let (key, value) = (exact(t, "get_Key", object, &[])?.pop(), exact(t, "get_Value", object, &[])?.pop());
            Value::List(vec![key.unwrap_or(Value::Null), value.unwrap_or(Value::Null)])
        }
        Shape::Items { iterable, of, t, .. } => {
            let (mut all, mut iterator) = (Vec::new(), 0u64);
            // SAFETY: First of IIterable; then get_HasCurrent, get_Current and MoveNext of IIterator, each with a place for its result.
            unsafe {
                entry(&query(iterable, t)?, 6, &[Arg::Int(&raw mut iterator as u64)])?;
                let iterator = object_or(iterator)?;
                let mut more = 0u8;
                entry(&iterator, 7, &[Arg::Int(&raw mut more as u64)])?;
                while more != 0 {
                    let mut to = vec![0; of.size()];
                    entry(&iterator, 6, &[Arg::Int(to.as_mut_ptr() as u64)])?;
                    all.push(read(of, &to, true)?);
                    entry(&iterator, 8, &[Arg::Int(&raw mut more as u64)])?;
                }
            }
            Value::List(all)
        }
        _ => return Err(Fail::Type("The object cannot be read as such a value".into())),
    })
}
/// # Safety
/// As [`object`], with a reference that is ours.
unsafe fn object_or(p: u64) -> Result<IUnknown> {
    // SAFETY: by the caller.
    unsafe { object(p, true) }.ok_or_else(|| Fail::Missing("A collection has no iterator".into()))
}

/// The items of an array in memory. Bytes are one value.
pub(super) fn write_items(frame: &mut Frame, of: &Shape, value: &Value, what: &dyn Fn() -> String) -> Result<(usize, Vec<u8>)> {
    match value {
        Value::Bytes(b) if of.size() == 1 => Ok((b.len(), b.clone())),
        Value::List(items) => {
            let mut out = vec![0; items.len() * of.size()];
            for (i, (v, to)) in items.iter().zip(out.chunks_exact_mut(of.size())).enumerate() { frame.write(of, v, to, &|| format!("Element {i} of {}", what()))?; }
            Ok((items.len(), out))
        }
        _ => Err(Fail::Type(format!("{} is no array", what()))),
    }
}
/// # Safety
/// `from` must have `count` values of this type, or count is 0.
pub(super) unsafe fn read_items(of: &Shape, from: *const u8, count: usize, take: bool) -> Result<Value> {
    // SAFETY: by the caller.
    let bytes = if count == 0 { &[] } else { unsafe { std::slice::from_raw_parts(from, count * of.size()) } };
    if matches!(of, Shape::Scalar(Scalar::UInt8)) { return Ok(Value::Bytes(bytes.to_vec())) }
    // SAFETY: by the caller.
    let all: Vec<_> = bytes.chunks_exact(of.size()).map(|b| unsafe { read(of, b, take) }).collect();
    all.into_iter().collect::<Result<_>>().map(Value::List)
}
