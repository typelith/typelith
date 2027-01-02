//! Objects, and values on their way.
use crate::failure;
use crate::types::ObjcType;
use lith::{Error, Managed, Pinned, Scope};
use lith_core::objc::runtime::Reference;
use lith_core::objc::{Fail, Value};
use std::collections::VecDeque;

/// A queue of values. An array takes its items from the end, where they were put last.
#[lith::class]
#[repr(C)]
#[derive(Default)]
pub struct ObjcValues {
    items: VecDeque<Value>,
    failed: u32,
}

impl ObjcValues {
    pub(crate) fn of(items: impl IntoIterator<Item = Value>) -> ObjcValues {
        ObjcValues { items: items.into_iter().collect(), failed: 0 }
    }
    pub(crate) fn take_all(&mut self) -> Vec<Value> {
        std::mem::take(&mut self.items).into()
    }
    /// The values of a call, or what Objective-C says of its failure.
    pub(crate) fn outcome(result: lith_core::objc::Result<Vec<Value>>) -> Result<ObjcValues, Error> {
        match result {
            Ok(v) => Ok(ObjcValues::of(v)),
            Err(Fail::Error(v)) => Ok(ObjcValues { failed: 1, ..ObjcValues::of([v]) }),
            Err(Fail::Exception(object, name, reason)) => Ok(ObjcValues { failed: 2, ..ObjcValues::of([Value::Object(object), Value::Text(name), Value::Text(reason)]) }),
            Err(e) => Err(failure(e)),
        }
    }
    pub(crate) fn one(&mut self) -> Result<Value, Error> {
        self.items.pop_front().ok_or_else(|| Error::Message("lith: objc: no value is left".into()))
    }
    fn next<T>(&mut self, pick: impl FnOnce(Value) -> Option<T>) -> Result<T, Error> {
        self.one().and_then(|v| pick(v).ok_or_else(|| Error::Message("lith: objc: the value is of another kind".into())))
    }
}

#[lith::methods]
impl ObjcValues {
    #[lith(constructor)]
    pub fn new() -> ObjcValues {
        ObjcValues::default()
    }
    #[lith::fast]
    pub fn put_null(&mut self) {
        self.items.push_back(Value::Null);
    }
    #[lith::fast]
    pub fn put_boolean(&mut self, value: bool) {
        self.items.push_back(Value::Boolean(value));
    }
    #[lith::fast]
    pub fn put_number(&mut self, value: f64) {
        self.items.push_back(Value::Number(value));
    }
    /// Of an integer without a sign, and of an address, the bits.
    pub fn put_long(&mut self, value: i64) {
        self.items.push_back(Value::Long(value));
    }
    pub fn put_unsigned(&mut self, value: u64) {
        self.items.push_back(Value::Unsigned(value));
    }
    pub fn put_text(&mut self, value: &[u16]) {
        self.items.push_back(Value::Text(value.to_vec()));
    }
    pub fn put_bytes(&mut self, value: &[u8]) {
        self.items.push_back(Value::Bytes(value.to_vec()));
    }
    #[lith(receiver)]
    pub fn put_object(this: Pinned<ObjcValues>, scope: &mut Scope<'_>, object: Pinned<ObjcObject>) -> lith::Result<()> {
        let object = object.get(scope)?.with(scope, ObjcObject::open)??;
        this.get(scope)?.with_mut(scope, |v| v.items.push_back(Value::Object(object)))
    }
    /// A list of the last `count` values.
    pub fn put_list(&mut self, count: u32) -> Result<(), Error> {
        let at = self.items.len().checked_sub(count as usize).ok_or_else(|| Error::Message(format!("lith: objc: {count} values are not there")))?;
        let items = self.items.split_off(at);
        self.items.push_back(Value::List(items.into()));
        Ok(())
    }

    /// 1: the call ended with an `NSError`, and the value is that error; 2: with an exception, and the values are those of the exception.
    #[lith::fast]
    pub fn failed(&self) -> u32 {
        self.failed
    }
    /// What the next value is: 0 nothing or null, 1 a boolean, 2 a number, 3 a long, 4 an unsigned, 5 another one.
    #[lith::fast]
    pub fn kind(&self) -> u32 {
        match self.items.front() {
            None | Some(Value::Null) => 0,
            Some(Value::Boolean(_)) => 1,
            Some(Value::Number(_)) => 2,
            Some(Value::Long(_)) => 3,
            Some(Value::Unsigned(_)) => 4,
            Some(_) => 5,
        }
    }
    /// Takes the next value if it is null.
    #[lith::fast]
    pub fn take_null(&mut self) -> bool {
        let null = matches!(self.items.front(), Some(Value::Null));
        if null {
            self.items.pop_front();
        }
        null
    }
    #[lith::fast]
    pub fn boolean(&mut self) -> Result<bool, Error> {
        self.next(|v| if let Value::Boolean(v) = v { Some(v) } else { None })
    }
    #[lith::fast]
    pub fn number(&mut self) -> Result<f64, Error> {
        self.next(|v| if let Value::Number(v) = v { Some(v) } else { None })
    }
    pub fn long(&mut self) -> Result<i64, Error> {
        self.next(|v| if let Value::Long(v) = v { Some(v) } else { None })
    }
    pub fn unsigned(&mut self) -> Result<u64, Error> {
        self.next(|v| if let Value::Unsigned(v) = v { Some(v) } else { None })
    }
    #[lith(receiver)]
    pub fn text(this: Pinned<ObjcValues>, scope: &mut Scope<'_>) -> lith::Result<Pinned<lith_core::kernel::String>> {
        let units = this.get(scope)?.with_mut(scope, |v| v.next(|v| if let Value::Text(v) = v { Some(v) } else { None }))??;
        let text: Managed<'_, _> = lith_core::kernel::String::from_utf16(scope, &units)?;
        text.pin()
    }
    pub fn bytes(&mut self) -> Result<Vec<u8>, Error> {
        self.next(|v| if let Value::Bytes(v) = v { Some(v) } else { None })
    }
    pub fn object(&mut self) -> Result<ObjcObject, Error> {
        self.next(|v| if let Value::Object(v) = v { Some(ObjcObject::new(v)) } else { None })
    }
    /// How many items the list has, which are the next values.
    pub fn list(&mut self) -> Result<u32, Error> {
        let items = self.next(|v| if let Value::List(v) = v { Some(v) } else { None })?;
        let count = items.len() as u32;
        for item in items.into_iter().rev() {
            self.items.push_front(item);
        }
        Ok(count)
    }
}

/// An object of Objective-C, which the program holds until `close`, or until this one is collected.
#[lith::class]
#[repr(C)]
pub struct ObjcObject {
    reference: Option<Reference>,
}
impl ObjcObject {
    pub(crate) fn new(reference: Reference) -> ObjcObject {
        ObjcObject { reference: Some(reference) }
    }
    pub(crate) fn open(&self) -> Result<Reference, Error> {
        self.reference.clone().ok_or_else(|| Error::Type { expected: "", actual: "The object of Objective-C is closed".into() })
    }
}
#[lith::methods]
impl ObjcObject {
    /// The object for the one value, of a type.
    pub fn make(scope: &mut Scope<'_>, values: Pinned<ObjcValues>, of: Pinned<ObjcType>) -> lith::Result<ObjcObject> {
        let (value, of) = (values.get(scope)?.with_mut(scope, ObjcValues::one)??, ObjcType::of(scope, &of)?);
        Reference::make(&of, &value).map(ObjcObject::new).map_err(failure)
    }
    /// The object at an address that a C function gave, or nothing for 0.
    pub fn at(address: u64, owned: bool) -> Option<ObjcObject> {
        Reference::at(address, owned).map(ObjcObject::new)
    }
    /// The object as a value of a type.
    #[lith(receiver)]
    pub fn convert(this: Pinned<ObjcObject>, scope: &mut Scope<'_>, of: Pinned<ObjcType>) -> lith::Result<ObjcValues> {
        let (object, of) = (this.get(scope)?.with(scope, ObjcObject::open)??, ObjcType::of(scope, &of)?);
        object.convert(&of).map(|v| ObjcValues::of([v])).map_err(failure)
    }
    #[lith(receiver)]
    pub fn is_same(this: Pinned<ObjcObject>, scope: &mut Scope<'_>, other: Pinned<ObjcObject>) -> lith::Result<bool> {
        let (a, b) = (this.get(scope)?.with(scope, ObjcObject::open)??, other.get(scope)?.with(scope, ObjcObject::open)??);
        Ok(a.is_same(&b))
    }
    pub fn address(&self) -> Result<u64, Error> {
        self.open().map(|o| o.address())
    }
    pub fn class_name(&self) -> Result<String, Error> {
        self.open().map(|o| o.class_name())
    }
    pub fn responds(&self, selector: String) -> Result<bool, Error> {
        self.open()?.responds(&selector).map_err(failure)
    }
    pub fn description(&self) -> Result<ObjcValues, Error> {
        self.open()?.description().map(|t| ObjcValues::of([Value::Text(t)])).map_err(failure)
    }
    pub fn close(&mut self) {
        self.reference = None;
    }
}
