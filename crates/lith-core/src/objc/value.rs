//! Values between the program and Objective-C: into the memory of a call and out of it.
//!
//! Everything here runs inside [`super::runtime::protected`]: an exception ends the call, and what is autoreleased goes with it.
use super::abi::{bytes, bytes_mut, Memory, Passing};
use super::runtime::{counted, Class, Reference};
use super::types::{offsets, Object, Scalar, Signature, Type};
use super::{Fail, Result, Value};
use objc2::encode::{Encode, Encoding};
use objc2::runtime::{AnyClass, AnyObject, Sel};
use objc2::{ffi, msg_send};
use std::ffi::{c_char, c_void, CStr, CString};
use std::sync::Arc;

pub(super) type What<'a> = &'a dyn Fn() -> String;

#[derive(Clone, Copy)]
#[repr(C)]
struct NSRange { location: usize, length: usize }
// SAFETY: the two fields of `NSRange`.
unsafe impl Encode for NSRange {
    const ENCODING: Encoding = Encoding::Struct("_NSRange", &[usize::ENCODING, usize::ENCODING]);
}

/// A class of Foundation, which every caller here has loaded.
fn class(name: &CStr) -> &'static AnyClass {
    AnyClass::get(name).unwrap_or_else(|| panic!("lith: objc: Foundation has no {}", name.to_string_lossy()))
}
pub(super) fn is_kind_of(object: *mut AnyObject, class: &AnyClass) -> bool {
    // SAFETY: a live object, which has a class, and the class above it lives too.
    let mut own = unsafe { ffi::object_getClass(object).as_ref() };
    while let Some(c) = own {
        if std::ptr::eq(c, class) { return true }
        own = c.superclass();
    }
    // a proxy answers for another object
    // SAFETY: every object of NSObject and NSProxy has this method.
    unsafe { msg_send![object, isKindOfClass: class] }
}
/// The name is one of a class that is there.
pub(super) fn is_kind(object: *mut AnyObject, name: &str) -> bool {
    Class::find(name).is_ok_and(|c| is_kind_of(object, c.class))
}

/// The struct of Core Foundation that is the same as a class of Foundation.
pub(super) fn bridged(o: &Object) -> Option<&'static str> {
    Some(match o {
        Object::Text => "__CFString",
        Object::Number => "__CFNumber",
        Object::Data => "__CFData",
        Object::Fault => "__CFError",
        Object::List(_) => "__CFArray",
        Object::Set(_) => "__CFSet",
        Object::Map(..) => "__CFDictionary",
        _ => return None,
    })
}
fn class_of(o: &Object) -> Option<&str> {
    Some(match o {
        Object::Any(name) => return name.as_deref(),
        Object::Class | Object::Foundation => return None,
        Object::Text => "NSString",
        Object::Number => "NSNumber",
        Object::Data => "NSData",
        Object::Fault => "NSError",
        Object::List(_) => "NSArray",
        Object::Set(_) => "NSSet",
        Object::Map(..) => "NSDictionary",
    })
}

// ---- To Objective-C

/// What a call needs besides its arguments, until it returns.
#[derive(Default)]
pub(super) struct Frame {
    objects: Vec<Reference>,
    /// What the pointers among the arguments point to, in their order
    cells: Vec<Cell>,
    fault: Option<Box<[u64; 1]>>,
}
enum Cell { One(Arc<Type>, Memory), Bytes(Box<[u8]>) }

impl Frame {
    /// Adds the arguments of `signature` to `memory`.
    pub(super) fn fill(&mut self, signature: &Signature, values: &[Value], memory: &mut Vec<Memory>, label: &str) -> Result<()> {
        let wanted = signature.arguments.iter().filter(|a| !matches!(***a, Type::Error)).count();
        if values.len() != wanted {
            return Err(Fail::Type(format!("{label} takes {wanted} values, not {}", values.len())));
        }
        let mut values = values.iter().enumerate();
        for t in &signature.arguments {
            if matches!(**t, Type::Error) {
                let cell = self.fault.insert(Box::new([0]));
                memory.push(vec![cell.as_ptr() as u64]);
                continue;
            }
            let (i, v) = values.next().expect("counted above");
            memory.push(self.write(t, v, &|| format!("Argument {} of {label}", i + 1))?);
        }
        Ok(())
    }
    /// A value of its own, where an integer is extended to a word.
    pub(super) fn write(&mut self, t: &Type, v: &Value, what: What) -> Result<Memory> {
        let mut out = vec![0; t.size().div_ceil(8).max(1)];
        self.put(t, v, bytes_mut(&mut out), what)?;
        Ok(out)
    }
    fn put(&mut self, t: &Type, v: &Value, out: &mut [u8], what: What) -> Result<()> {
        let wrong = || Err(Fail::Type(format!("{} must be {t}", what())));
        let word = match (t, v) {
            (Type::Void, _) => return Ok(()),
            (Type::Struct(fields), Value::List(items)) if items.len() == fields.len() => {
                for ((at, field), item) in offsets(fields).zip(items) {
                    self.put(field, item, &mut out[at..at + field.size()], what)?;
                }
                return Ok(());
            }
            (Type::Scalar(s), v) => match scalar(*s, v) { Some(word) => word, None => return wrong() },
            (Type::Selector, Value::Text(name)) => {
                let Ok(name) = CString::new(String::from_utf16_lossy(name)) else { return wrong() };
                // SAFETY: a selector is a pointer.
                unsafe { std::mem::transmute::<Sel, *const c_void>(Sel::register(&name)) as u64 }
            }
            (Type::Selector | Type::Pointer | Type::Block(_) | Type::Out(_), Value::Null) => 0,
            (Type::Pointer, Value::Long(address)) => *address as u64,
            (Type::Pointer, Value::Bytes(b)) => {
                let mut copy: Box<[u8]> = b.as_slice().into();
                let address = copy.as_mut_ptr() as u64;
                self.cells.push(Cell::Bytes(copy));
                address
            }
            (Type::Object(o), v) => match object_for(o, v, what)? {
                Some(r) => self.hold(r),
                None => 0,
            },
            (Type::Block(_), Value::Object(r)) if is_kind(r.raw(), "NSBlock") => self.hold(r.clone()),
            (Type::Out(of), Value::List(items)) if items.len() <= 1 => {
                let mut cell = match items.first() {
                    Some(v) => self.write(of, v, what)?,
                    None => vec![0; of.size().div_ceil(8).max(1)],
                };
                let address = cell.as_mut_ptr() as u64;
                self.cells.push(Cell::One(of.clone(), cell));
                address
            }
            _ => return wrong(),
        };
        let size = out.len().min(8);
        out[..size].copy_from_slice(&word.to_le_bytes()[..size]);
        Ok(())
    }
    fn hold(&mut self, r: Reference) -> u64 {
        let address = r.address();
        self.objects.push(r);
        address
    }

    /// Calls `function` and reads what it gave. `owned`: the result comes with a reference for the program.
    ///
    /// # Safety
    /// The function must have the signature, and `memory` the hidden arguments and then those that `fill` made.
    pub(super) unsafe fn call(self, signature: &Signature, passing: &Passing, function: *const c_void, memory: &[Memory], owned: bool, label: &str) -> Result<Vec<Value>> {
        // SAFETY: by the caller.
        let returned = passing.result(&unsafe { passing.call(function, memory) });
        let (t, at) = (&*signature.result, bytes(&returned));
        // first of all, so that nothing below can lose it
        let object = if owned { unsafe { Reference::owned(pointer(at).cast()) } } else { None };
        if let Some(fault) = self.fault.as_ref().map(|f| f[0] as *mut AnyObject).filter(|f| !f.is_null()) {
            // Cocoa says by the result whether there is an error; one that has no such result says it by the error alone
            let failed = match t {
                Type::Scalar(Scalar::Bool) => at[0] == 0,
                Type::Object(_) => pointer(at).is_null(),
                _ => true,
            };
            if failed {
                // SAFETY: a live object, which the callee autoreleased.
                let fault = unsafe { Reference::retained(fault) };
                return Err(Fail::Error(read_object(&Type::Object(Object::Fault), fault, &|| format!("The error of {label}"))?));
            }
        }
        let what = || format!("The result of {label}");
        let mut out = vec![if owned { read_object(t, object, &what)? } else {
            // SAFETY: by the caller, it is a value of this type.
            unsafe { read(t, at, &what)? }
        }];
        for cell in &self.cells {
            out.push(match cell {
                // SAFETY: it was a value of this type before the call, and the callee writes only such.
                Cell::One(of, memory) => unsafe { read(of, bytes(memory), &|| format!("The value behind a pointer of {label}"))? },
                Cell::Bytes(b) => Value::Bytes(b.to_vec()),
            });
        }
        Ok(out)
    }
    /// The references that the values need as long as somebody uses them.
    pub(super) fn into_objects(self) -> Vec<Reference> {
        self.objects
    }
}
/// The bits of a number, extended to a word.
fn scalar(s: Scalar, v: &Value) -> Option<u64> {
    Some(match (s, v) {
        (Scalar::Bool, Value::Boolean(v)) => u64::from(*v),
        (Scalar::F32, Value::Number(v)) => u64::from((*v as f32).to_bits()),
        (Scalar::F64, Value::Number(v)) => v.to_bits(),
        (Scalar::I64 | Scalar::U64, Value::Long(v)) => *v as u64,
        (Scalar::I8, Value::Number(v)) => exact(*v, i8::MIN.into(), i8::MAX.into())?,
        (Scalar::U8, Value::Number(v)) => exact(*v, 0., u8::MAX.into())?,
        (Scalar::I16, Value::Number(v)) => exact(*v, i16::MIN.into(), i16::MAX.into())?,
        (Scalar::U16, Value::Number(v)) => exact(*v, 0., u16::MAX.into())?,
        (Scalar::I32, Value::Number(v)) => exact(*v, i32::MIN.into(), i32::MAX.into())?,
        (Scalar::U32, Value::Number(v)) => exact(*v, 0., u32::MAX.into())?,
        _ => return None,
    })
}
fn exact(v: f64, least: f64, most: f64) -> Option<u64> {
    (v.fract() == 0. && v >= least && v <= most).then_some(v as i64 as u64)
}

/// The object for a value, or None for null.
pub(super) fn object_for(o: &Object, v: &Value, what: What) -> Result<Option<Reference>> {
    let (any, t) = (matches!(o, Object::Any(_)), || Type::Object(o.clone()));
    // SAFETY: the methods belong to these classes and take these arguments; what they return is nil or a live object.
    let made = unsafe {
        match v {
            Value::Null => return Ok(None),
            Value::Object(r) => Some(r.clone()),
            Value::Text(units) if any || matches!(o, Object::Text) =>
                Reference::retained(msg_send![class(c"NSString"), stringWithCharacters: units.as_ptr(), length: units.len()]),
            Value::Bytes(b) if any || matches!(o, Object::Data) => Reference::retained(msg_send![class(c"NSData"), dataWithBytes: b.as_ptr().cast::<c_void>(), length: b.len()]),
            Value::Boolean(v) if any || matches!(o, Object::Number) => Reference::retained(msg_send![class(c"NSNumber"), numberWithBool: *v]),
            Value::Long(v) if any || matches!(o, Object::Number) => Reference::retained(msg_send![class(c"NSNumber"), numberWithLongLong: *v]),
            Value::Unsigned(v) if any || matches!(o, Object::Number) => Reference::retained(msg_send![class(c"NSNumber"), numberWithUnsignedLongLong: *v]),
            Value::Number(v) if any || matches!(o, Object::Number) => {
                // an integer stays one, as in a literal of Objective-C; -0 is none
                let integer = v.fract() == 0. && v.abs() < (1u64 << 53) as f64 && !(*v == 0. && v.is_sign_negative());
                Reference::retained(if integer { msg_send![class(c"NSNumber"), numberWithLongLong: *v as i64] } else { msg_send![class(c"NSNumber"), numberWithDouble: *v] })
            }
            Value::List(items) => match (o, items.as_slice()) {
                (Object::List(of), items) => {
                    let (_objects, pointers) = all(items.iter().map(|i| (&**of, i)), what)?;
                    Reference::retained(msg_send![class(c"NSArray"), arrayWithObjects: pointers.as_ptr(), count: pointers.len()])
                }
                (Object::Set(of), items) => {
                    let (_objects, pointers) = all(items.iter().map(|i| (&**of, i)), what)?;
                    Reference::retained(msg_send![class(c"NSSet"), setWithObjects: pointers.as_ptr(), count: pointers.len()])
                }
                (Object::Map(k, v), items) if items.len() % 2 == 0 => {
                    let (_keys, keys) = all(items.iter().step_by(2).map(|i| (&**k, i)), what)?;
                    let (_values, values) = all(items.iter().skip(1).step_by(2).map(|i| (&**v, i)), what)?;
                    Reference::retained(msg_send![class(c"NSDictionary"), dictionaryWithObjects: values.as_ptr(), forKeys: keys.as_ptr(), count: keys.len()])
                }
                (Object::Fault, [Value::Text(_), Value::Long(code), Value::Text(_)]) => {
                    let text = |i: usize| object_for(&Object::Text, &items[i], what).map(|t| t.expect("a string is no nil"));
                    let (domain, message) = (text(0)?, text(2)?);
                    let key: Vec<u16> = "NSLocalizedDescription".encode_utf16().collect();
                    let info = Value::List(vec![Value::Text(key), Value::Object(message)]);
                    let string = Arc::new(Type::Object(Object::Text));
                    let info = object_for(&Object::Map(string.clone(), string), &info, what)?.expect("a dictionary is no nil");
                    Reference::retained(msg_send![class(c"NSError"), errorWithDomain: domain.raw(), code: *code as isize, userInfo: info.raw()])
                }
                _ => None,
            },
            _ => None,
        }
    };
    let Some(made) = made else { return Err(Fail::Type(format!("{} must be {}", what(), t()))) };
    expect_class(o, &made, what)?;
    Ok(Some(made))
}
fn all<'v>(items: impl Iterator<Item = (&'v Type, &'v Value)>, what: What) -> Result<(Vec<Reference>, Vec<*mut AnyObject>)> {
    let mut objects = Vec::new();
    for (i, (t, v)) in items.enumerate() {
        let item = || format!("Element {} of {}", i, lower(&what()));
        let Type::Object(o) = t else { return Err(Fail::Type(format!("{} cannot be {t}, which is no object", item()))) };
        objects.push(object_for(o, v, &item)?.ok_or_else(|| Fail::Type(format!("{} must be {t}, and not null", item())))?);
    }
    let pointers = objects.iter().map(Reference::raw).collect();
    Ok((objects, pointers))
}
fn lower(text: &str) -> String {
    let mut c = text.chars();
    c.next().map_or_else(String::new, |first| first.to_lowercase().chain(c).collect())
}
fn expect_class(o: &Object, r: &Reference, what: What) -> Result<()> {
    let fits = match o {
        // SAFETY: a live object.
        Object::Class => unsafe { ffi::object_isClass(r.raw()) }.as_bool(),
        // a protocol is no class, and not every object says which protocols it has
        Object::Any(Some(name)) if name.contains('<') => true,
        _ => match class_of(o) {
            Some(name) => is_kind_of(r.raw(), Class::find(name)?.class),
            None => true,
        },
    };
    if fits { Ok(()) } else { Err(Fail::Type(format!("{} must be {}, not {}", what(), Type::Object(o.clone()), r.class_name()))) }
}

// ---- From Objective-C

fn pointer(at: &[u8]) -> *mut c_void {
    word(at) as *mut c_void
}
fn word(at: &[u8]) -> u64 {
    at.get(..8).map_or(0, |b| u64::from_le_bytes(b.try_into().expect("eight bytes")))
}
/// The value of a type in memory.
///
/// # Safety
/// `at` must have a value of this type: what is a pointer to an object, a text or a value is null or leads to one.
pub(super) unsafe fn read(t: &Type, at: &[u8], what: What) -> Result<Value> {
    // SAFETY: by the caller.
    unsafe {
        Ok(match t {
            Type::Void => Value::Null,
            Type::Scalar(s) => {
                let mut b = [0; 8];
                b[..s.size()].copy_from_slice(&at[..s.size()]);
                let v = u64::from_le_bytes(b);
                match s {
                    Scalar::Bool => Value::Boolean(v != 0),
                    Scalar::I8 => Value::Number((v as i8).into()),
                    Scalar::U8 => Value::Number((v as u8).into()),
                    Scalar::I16 => Value::Number((v as i16).into()),
                    Scalar::U16 => Value::Number((v as u16).into()),
                    Scalar::I32 => Value::Number((v as i32).into()),
                    Scalar::U32 => Value::Number((v as u32).into()),
                    Scalar::I64 | Scalar::U64 => Value::Long(v as i64),
                    Scalar::F32 => Value::Number(f32::from_bits(v as u32).into()),
                    Scalar::F64 => Value::Number(f64::from_bits(v)),
                }
            }
            Type::Selector => {
                let selector = std::mem::transmute::<*mut c_void, Option<Sel>>(pointer(at));
                selector.map_or(Value::Null, |s| Value::Text(s.name().to_string_lossy().encode_utf16().collect()))
            }
            Type::Pointer | Type::Error => Value::Long(word(at) as i64),
            Type::Object(_) => read_object(t, Reference::retained(pointer(at).cast()), what)?,
            Type::Block(_) => Reference::block(pointer(at).cast()).map_or(Value::Null, Value::Object),
            Type::Struct(fields) => Value::List(offsets(fields).map(|(offset, field)| read(field, &at[offset..offset + field.size()], what)).collect::<Result<_>>()?),
            // what an uninitialized variable of the caller holds is no value, unless it is a number
            Type::Out(of) if pointer(at).is_null() || counted(of) => if pointer(at).is_null() { Value::Null } else { Value::List(Vec::new()) },
            Type::Out(of) => Value::List(vec![read(of, std::slice::from_raw_parts(pointer(at).cast(), of.size()), what)?]),
        })
    }
}
/// The value that an object stands for, or the object.
pub(super) fn read_object(t: &Type, r: Option<Reference>, what: What) -> Result<Value> {
    let Some(r) = r else { return Ok(Value::Null) };
    let Type::Object(o) = t else { return Ok(Value::Object(r)) };
    expect_class(o, &r, what)?;
    // SAFETY: the object is of the class that `o` stands for, as was just checked, and the class has these methods.
    unsafe {
        Ok(match o {
            Object::Any(_) | Object::Class | Object::Foundation => Value::Object(r),
            Object::Text => Value::Text(units(&r)),
            Object::Data => {
                let (at, length): (*const c_void, usize) = (msg_send![r.raw(), bytes], msg_send![r.raw(), length]);
                Value::Bytes(if length == 0 { Vec::new() } else { std::slice::from_raw_parts(at.cast::<u8>(), length).to_vec() })
            }
            Object::Number => number(&r, what)?,
            Object::Fault => fault(&r, 0)?,
            Object::List(of) => Value::List(items(&r, of, what)?),
            Object::Set(of) => {
                let list: *mut AnyObject = msg_send![r.raw(), allObjects];
                Value::List(items(&Reference::retained(list).expect("a list is no nil"), of, what)?)
            }
            Object::Map(k, v) => {
                let list: *mut AnyObject = msg_send![r.raw(), allKeys];
                let keys = Reference::retained(list).expect("a list is no nil");
                let count: usize = msg_send![keys.raw(), count];
                let mut out = Vec::with_capacity(count * 2);
                for i in 0..count {
                    let key: *mut AnyObject = msg_send![keys.raw(), objectAtIndex: i];
                    let value: *mut AnyObject = msg_send![r.raw(), objectForKey: key];
                    out.push(read_object(k, Reference::retained(key), &|| format!("A key of {}", lower(&what())))?);
                    out.push(read_object(v, Reference::retained(value), &|| format!("A value of {}", lower(&what())))?);
                }
                Value::List(out)
            }
        })
    }
}
/// # Safety
/// `r` must be an NSArray.
unsafe fn items(r: &Reference, of: &Type, what: What) -> Result<Vec<Value>> {
    // SAFETY: by the caller.
    unsafe {
        let count: usize = msg_send![r.raw(), count];
        (0..count).map(|i| {
            let item: *mut AnyObject = msg_send![r.raw(), objectAtIndex: i];
            read_object(of, Reference::retained(item), &|| format!("Element {i} of {}", lower(&what())))
        }).collect()
    }
}
/// The text of an NSString.
pub(super) fn units(r: &Reference) -> Vec<u16> {
    // SAFETY: an NSString has these methods, and there is room for as many characters.
    unsafe {
        let length: usize = msg_send![r.raw(), length];
        let mut out = vec![0u16; length];
        let _: () = msg_send![r.raw(), getCharacters: out.as_mut_ptr(), range: NSRange { location: 0, length }];
        out
    }
}
fn number(r: &Reference, what: What) -> Result<Value> {
    if is_kind(r.raw(), "NSDecimalNumber") {
        return Err(Fail::Type(format!("{} is NSDecimalNumber, which can have more digits than a number: declare it as that, and read its stringValue", what())));
    }
    // SAFETY: an NSNumber has these methods.
    unsafe {
        let truth: *mut AnyObject = msg_send![class(c"NSNumber"), numberWithBool: true];
        let untruth: *mut AnyObject = msg_send![class(c"NSNumber"), numberWithBool: false];
        if r.raw() == truth || r.raw() == untruth {
            return Ok(Value::Boolean(r.raw() == truth));
        }
        let code: *const c_char = msg_send![r.raw(), objCType];
        Ok(match *code.cast::<u8>() {
            b'f' | b'd' => Value::Number(msg_send![r.raw(), doubleValue]),
            b'Q' => {
                let v: u64 = msg_send![r.raw(), unsignedLongLongValue];
                i64::try_from(v).map_or(Value::Unsigned(v), integer)
            }
            _ => integer(msg_send![r.raw(), longLongValue]),
        })
    }
}
fn integer(v: i64) -> Value {
    if v.unsigned_abs() < 1 << 53 { Value::Number(v as f64) } else { Value::Long(v) }
}
fn fault(r: &Reference, depth: u32) -> Result<Value> {
    // SAFETY: an NSError has these methods, and its `userInfo` is a dictionary.
    unsafe {
        let text = |t: *mut AnyObject| Reference::retained(t).map_or_else(Vec::new, |t| units(&t));
        let (domain, message) = (text(msg_send![r.raw(), domain]), text(msg_send![r.raw(), localizedDescription]));
        let code: isize = msg_send![r.raw(), code];
        let info: *mut AnyObject = msg_send![r.raw(), userInfo];
        let key = object_for(&Object::Text, &Value::Text("NSUnderlyingError".encode_utf16().collect()), &String::new)?.expect("a string is no nil");
        let below: *mut AnyObject = msg_send![info, objectForKey: key.raw()];
        let below = Reference::retained(below).filter(|b| depth < 8 && is_kind(b.raw(), "NSError"));
        let below = below.map_or(Ok(Value::Null), |b| fault(&b, depth + 1))?;
        Ok(Value::List(vec![Value::Object(r.clone()), Value::Text(domain), Value::Long(code as i64), Value::Text(message), below]))
    }
}

/// Writes a value to where a pointer of the caller leads. An object there is not retained, as Cocoa has it.
///
/// # Safety
/// The address must be that of a variable of the type.
pub(super) unsafe fn store(frame: &mut Frame, address: u64, t: &Type, v: &Value, what: What) -> Result<()> {
    let memory = frame.write(t, v, what)?;
    // SAFETY: by the caller.
    unsafe { std::ptr::copy_nonoverlapping(memory.as_ptr().cast::<u8>(), address as *mut u8, t.size()) };
    Ok(())
}
